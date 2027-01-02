// 独自発行 API（設計 docs/design/2027-01-02-key-ledger-and-rotation.md §5）。
// この repo 内の発行体（現状は図書室 MCP、今後増える発行体も同じ契約）に共通の 7 つの口を
// 冪等・同権限・認可限定で備える。鍵の「値」はこのモジュールの中だけに持ち、prepare の応答で
// 発行を頼んだ holder に 1 回だけ返す。describe / status / commit は値もハッシュも返さない。
//
// 認可限定: 口を呼べるのは、その鍵の holder 本人（自分の鍵のみ）と設置の管理者（admin = owner-gate）だけ。
//           クライアント（アプリ・画面）には出さない。呼び出し側は { holder, admin } の caller を渡す。
// 同権限:   commit で current になる鍵の scopes は prepare の指定のまま。rotation の時は取り替え対象の
//           鍵と同じ scopes でしか prepare できない（権限の釣り上げを拒否）。
// 冪等:     prepare / commit / revoke は requestId で冪等。同じ requestId の再送は同じ結果・二重副作用なし。
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

const digest = (s) => createHash('sha256').update(String(s)).digest('hex');
const newId = (p) => `${p}_${randomBytes(9).toString('base64url')}`;
const newSecret = () => randomBytes(32).toString('base64url');

export class KeyError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'KeyError';
    this.code = code; // 'unauthorized' | 'not_found' | 'scope_mismatch' | 'bad_request' | 'gone'
  }
}

// 存在を漏らさない: holder でない呼び出しには not_found と unauthorized を同じ応答に畳む（設計 Q3 の方針を
// 「存在も権限も 1 つの拒否で返す」に固定）。admin は実在すれば見える。
function hashEq(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

const KINDS = {
  'library-oauth': { ops: ['read', 'write'], ttl: 3600, scopes: ['library.read', 'library.write'] },
  'notify-project': { ops: ['call'], ttl: 86400, scopes: ['notify.plugin'] },
};

export function createKeyIssuer({ now = () => Date.now(), kinds = KINDS, prepareTtlMs = 300_000 } = {}) {
  const keys = new Map(); // keyId -> { keyId, kind, scopes, holder, state, expiresAt, secretHash }
  const prepares = new Map(); // prepareId -> { prepareId, requestId, kind, scopes, holder, rotates, secretHash, expiresAt, verified, committedKeyId? }
  const byPrepareReq = new Map(); // requestId -> prepareId
  const byCommitReq = new Map(); // requestId -> keyId
  const revokedReq = new Map(); // requestId -> keyId

  const alive = (k) => k && k.expiresAt > now() && k.state !== 'revoked';
  // holder 本人か admin だけ。存在の有無も権限で畳む（存在を漏らさない）。
  function gate(caller, holder) {
    if (!caller || (!caller.admin && !caller.holder)) throw new KeyError('unauthorized');
    if (caller.admin) return;
    if (!hashEq(caller.holder, holder)) throw new KeyError('unauthorized');
  }
  function mustKey(caller, keyId) {
    const k = keys.get(keyId);
    // holder でない・存在しない、どちらも同じ unauthorized（存在を漏らさない）
    if (!k) throw new KeyError('unauthorized');
    gate(caller, k.holder);
    return k;
  }
  function expirePrepares() {
    // 期限切れ（未 commit）の prepare は prepares と byPrepareReq の両方から消す。
    // byPrepareReq に残すと、失効した requestId の再送で「かつて存在した」ことが認可前に漏れる（gone オラクル）。
    for (const [id, p] of prepares)
      if (!p.committedKeyId && p.expiresAt <= now()) { prepares.delete(id); byPrepareReq.delete(p.requestId); }
  }

  return {
    // GET /keys/capabilities — 発行できる鍵の種類と上限（読むだけ・誰でも）
    capabilities() {
      return {
        kinds: Object.entries(kinds).map(([kind, v]) => ({ kind, ops: v.ops, ttl: v.ttl, scopes: v.scopes })),
      };
    },

    // GET /keys/{keyId} — 1 つの鍵の状態（値もハッシュも返さない・holder/admin のみ）
    describe(caller, keyId) {
      const k = mustKey(caller, keyId);
      return { keyId: k.keyId, kind: k.kind, scopes: [...k.scopes], state: k.state, expiresAt: k.expiresAt, holder: k.holder };
    },

    // POST /keys/prepare — 発行の下準備（staged）。値はまだ有効にしない。
    // 確定済み修正1: rotates（取り替える keyId）・同権限・holder 確認。
    // 確定済み修正2: 応答に secret を 1 回だけ返す。再取得は不可（取りこぼしたら当該 prepare の expire=prepareTtlMs 待ち → 新 requestId で prepare し直す。未 commit prepare の取消口は無い・staged secret は authenticate を通らない）。
    prepare(caller, { requestId, kind, scopes, holder, rotates } = {}) {
      expirePrepares();
      if (!requestId || !kind || !Array.isArray(scopes) || !scopes.length || !holder)
        throw new KeyError('bad_request', 'requestId/kind/scopes/holder required');
      const spec = kinds[kind];
      if (!spec) throw new KeyError('bad_request', 'unknown kind');
      if (scopes.some((s) => !spec.scopes.includes(s))) throw new KeyError('scope_mismatch', 'scope not allowed for kind');

      // 冪等: 同じ requestId は同じ prepareId を返す（secret は最初の 1 回だけ。再送では secret を返さない）。
      // 認可: 冪等短絡でも、返す前・存在を漏らす前に必ず gate を通す（revoke/commit と同型・追随漏れ修正）。
      // 非 holder/非 admin が他人の requestId を再送しても prepareId も存在も漏らさない。
      const existingId = byPrepareReq.get(requestId);
      if (existingId) {
        const p = prepares.get(existingId);
        if (!p) throw new KeyError('gone', 'prepare expired; use a new requestId'); // 通常は expirePrepares で掃除済み
        gate(caller, p.holder); // ← 認可を冪等短絡より前に（未認可の requestId 使い回しを拒否・存在非開示）
        if (!p.committedKeyId && p.expiresAt <= now()) throw new KeyError('gone', 'prepare expired; use a new requestId');
        // rotates も引数の一部。取り替え対象が違う再送を黙って元の prepare で返すと、commit 時に意図と違う鍵が
        // retiring になり（または無回転になり）、取り替えたかった旧鍵が current のまま残る（レビュー指摘#rotates）。
        if (
          p.holder !== holder || p.kind !== kind || (rotates ?? null) !== p.rotates ||
          [...p.scopes].sort().join() !== [...scopes].sort().join()
        )
          throw new KeyError('bad_request', 'requestId reused with different args');
        return { prepareId: p.prepareId, expiresAt: p.expiresAt }; // 再送には secret を返さない
      }

      // rotation: 取り替え対象の holder 確認 + 同権限
      if (rotates !== undefined && rotates !== null) {
        const target = keys.get(rotates);
        if (!target) throw new KeyError('unauthorized'); // 存在を漏らさない
        gate(caller, target.holder); // 取り替え対象の holder 本人 or admin
        if (target.holder !== holder) throw new KeyError('bad_request', 'holder must match the rotated key');
        if ([...target.scopes].sort().join() !== [...scopes].sort().join())
          throw new KeyError('scope_mismatch', 'rotation must keep the same scopes');
      } else {
        // 新規発行も holder 本人 or admin だけが頼める
        gate(caller, holder);
      }

      const secret = newSecret();
      const prepareId = newId('prep');
      const expiresAt = now() + prepareTtlMs;
      prepares.set(prepareId, {
        prepareId, requestId, kind, scopes: [...scopes], holder, rotates: rotates ?? null,
        secretHash: digest(secret), expiresAt, verified: false, committedKeyId: null,
      });
      byPrepareReq.set(requestId, prepareId);
      return { prepareId, secret, expiresAt }; // secret はここで 1 回だけ
    },

    // POST /keys/{prepareId}/verify — 新しい鍵が届いて使えることの確認（疎通）。何度呼んでも状態を変えない。
    verify(caller, prepareId, { secret } = {}) {
      const p = prepares.get(prepareId);
      if (!p || p.expiresAt <= now()) throw new KeyError('gone', 'prepare not found or expired');
      gate(caller, p.holder);
      const ok = secret !== undefined && hashEq(digest(secret), p.secretHash);
      if (ok) p.verified = true; // 冪等: 複数回呼んでも true のまま
      return ok ? { ok: true } : { ok: false, reason: 'secret mismatch' };
    },

    // POST /keys/{prepareId}/commit — 新しい鍵を current にし、rotates 対象を retiring にする。
    // 冪等: 同じ requestId の再送は同じ keyId を返し、二重に切り替えない。
    commit(caller, prepareId, { requestId } = {}) {
      expirePrepares();
      if (!requestId) throw new KeyError('bad_request', 'requestId required');
      const p = prepares.get(prepareId);
      if (!p) throw new KeyError('gone', 'prepare not found or expired');
      gate(caller, p.holder);
      if (!p.verified) throw new KeyError('bad_request', 'verify before commit');

      if (p.committedKeyId) {
        // 冪等: 既に commit 済み。requestId が違う再 commit は拒否（二重切り替え防止）。
        if (byCommitReq.get(requestId) !== p.committedKeyId) throw new KeyError('bad_request', 'prepare already committed');
        const k = keys.get(p.committedKeyId);
        return { keyId: k.keyId, expiresAt: k.expiresAt };
      }
      // p.committedKeyId が null なのに byCommitReq に requestId がある = 別 prepare での使い回し。
      // （byCommitReq は下の確定時に p.committedKeyId と同時にしか書かれないため、同一 prepare の再送なら上の分岐で返る）
      if (byCommitReq.has(requestId)) throw new KeyError('bad_request', 'requestId reused with a different prepare');

      const keyId = newId('key');
      const expiresAt = now() + kinds[p.kind].ttl * 1000;
      keys.set(keyId, { keyId, kind: p.kind, scopes: [...p.scopes], holder: p.holder, state: 'current', expiresAt, secretHash: p.secretHash });
      if (p.rotates && keys.has(p.rotates)) {
        const old = keys.get(p.rotates);
        if (old.state === 'current') old.state = 'retiring'; // 新旧併用: 旧鍵は retiring として当分は通る
      }
      p.committedKeyId = keyId;
      byCommitReq.set(requestId, keyId);
      return { keyId, expiresAt };
    },

    // POST /keys/{keyId}/revoke — 失効。失効済みへの再送も { ok: true }（エラーにしない）。
    revoke(caller, keyId, { requestId, reason } = {}) {
      if (!requestId) throw new KeyError('bad_request', 'requestId required');
      const k = keys.get(keyId);
      if (!k) throw new KeyError('unauthorized'); // 存在を漏らさない
      gate(caller, k.holder); // 冪等短絡より前に必ず認可（未認可の requestId 使い回しを拒否）
      const prior = revokedReq.get(requestId);
      if (prior !== undefined) {
        // 冪等は「同じ requestId で同じ keyId」の時だけ。別 keyId への使い回しは偽成功を返さず拒否する。
        if (prior !== keyId) throw new KeyError('bad_request', 'requestId reused with a different keyId');
        return { ok: true };
      }
      k.state = 'revoked';
      k.revokedReason = reason ? String(reason).slice(0, 200) : null;
      revokedReq.set(requestId, keyId);
      return { ok: true };
    },

    // GET /keys/status — 発行体の全鍵の段階（値なし）。admin は全件、holder は自分の鍵だけ。
    status(caller) {
      if (!caller || (!caller.admin && !caller.holder)) throw new KeyError('unauthorized');
      const list = [];
      for (const k of keys.values()) {
        if (!caller.admin && !hashEq(caller.holder, k.holder)) continue;
        list.push({ keyId: k.keyId, state: k.state, expiresAt: k.expiresAt });
      }
      return { keys: list };
    },

    // 照合する側（verifier）。current と retiring の鍵だけ通す（新旧併用）。revoked / 期限切れ / staged は拒否。
    // 設計 §7 T1（新旧併用）・T2（切替後の旧鍵拒否）の実測に使う。
    authenticate(secret) {
      if (secret === undefined || secret === null) return null;
      const h = digest(secret);
      for (const k of keys.values()) {
        if ((k.state === 'current' || k.state === 'retiring') && alive(k) && hashEq(h, k.secretHash))
          return { keyId: k.keyId, kind: k.kind, scopes: [...k.scopes], holder: k.holder, state: k.state };
      }
      return null;
    },
  };
}
