// 独自発行 API（packages/library-mcp/keys.mjs）の実測テスト。
// 隔離試験鍵 = この試験の中だけで発行し外のサービスに登録しない鍵。実運用・顧客の鍵は使わない。
// プロセス内の実認証（実 crypto・実ハッシュ照合）。模擬なし。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyIssuer, KeyError } from '../packages/library-mcp/keys.mjs';

const ALICE = { holder: 'alice' };
const BOB = { holder: 'bob' };
const ADMIN = { admin: true };

// holder の鍵を 1 本 current にして返す補助（prepare→verify→commit の実経路を通す）
function issueCurrent(issuer, caller, { requestId, kind = 'notify-project', scopes = ['notify.plugin'], holder }) {
  const p = issuer.prepare(caller, { requestId, kind, scopes, holder });
  assert.ok(p.secret, 'prepare は secret を 1 回返す');
  assert.equal(issuer.verify(caller, p.prepareId, { secret: p.secret }).ok, true);
  const c = issuer.commit(caller, p.prepareId, { requestId: `${requestId}-c` });
  return { prepareId: p.prepareId, secret: p.secret, keyId: c.keyId };
}

test('capabilities は発行できる種類を値なしで返す', () => {
  const issuer = createKeyIssuer();
  const caps = issuer.capabilities();
  assert.ok(caps.kinds.some((k) => k.kind === 'notify-project'));
  for (const k of caps.kinds) assert.ok(Array.isArray(k.scopes) && typeof k.ttl === 'number');
});

test('T1: 新旧併用中の認証失敗 0 件（current と retiring が両方通る）', () => {
  const issuer = createKeyIssuer();
  const v1 = issueCurrent(issuer, ALICE, { requestId: 'r1', holder: 'alice' });
  // 取り替え: v1 を rotates 指定で新しい鍵を用意 → commit で v1 が retiring に
  const p2 = issuer.prepare(ALICE, { requestId: 'r2', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice', rotates: v1.keyId });
  issuer.verify(ALICE, p2.prepareId, { secret: p2.secret });
  const c2 = issuer.commit(ALICE, p2.prepareId, { requestId: 'r2-c' });
  // 新旧併用中: 新 secret も旧 secret も両方通る（失敗 0）
  assert.equal(issuer.authenticate(p2.secret).keyId, c2.keyId, '新鍵は current で通る');
  assert.equal(issuer.authenticate(p2.secret).state, 'current');
  assert.equal(issuer.authenticate(v1.secret).state, 'retiring', '旧鍵は retiring で通る');
  assert.equal(issuer.describe(ALICE, v1.keyId).state, 'retiring');
  assert.equal(issuer.describe(ALICE, c2.keyId).state, 'current');
});

test('T2: 切替後の旧鍵拒否（revoke した鍵は authenticate が null）', () => {
  const issuer = createKeyIssuer();
  const v1 = issueCurrent(issuer, ALICE, { requestId: 'r1', holder: 'alice' });
  assert.ok(issuer.authenticate(v1.secret), '失効前は通る');
  const r = issuer.revoke(ALICE, v1.keyId, { requestId: 'rev1', reason: 'rotation done' });
  assert.equal(r.ok, true);
  assert.equal(issuer.authenticate(v1.secret), null, '失効後は拒否');
  assert.equal(issuer.describe(ALICE, v1.keyId).state, 'revoked');
});

test('T5: 冪等性 — prepare/commit/revoke の同一 requestId 再送で副作用が増えない', () => {
  const issuer = createKeyIssuer();
  // prepare 冪等: 同じ requestId は同じ prepareId（2 回目は secret を返さない）
  const p1 = issuer.prepare(ALICE, { requestId: 'p', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  const p2 = issuer.prepare(ALICE, { requestId: 'p', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  assert.equal(p1.prepareId, p2.prepareId);
  assert.ok(p1.secret && p2.secret === undefined, '再送は secret を返さない');
  issuer.verify(ALICE, p1.prepareId, { secret: p1.secret });
  // commit 冪等: 同じ requestId は同じ keyId・鍵は 1 本だけ
  const c1 = issuer.commit(ALICE, p1.prepareId, { requestId: 'c' });
  const c2 = issuer.commit(ALICE, p1.prepareId, { requestId: 'c' });
  assert.equal(c1.keyId, c2.keyId);
  assert.equal(issuer.status(ADMIN).keys.filter((k) => k.state !== 'revoked').length, 1, '鍵は 1 本だけ');
  // revoke 冪等: 失効済みへの同一 requestId 再送も ok
  assert.equal(issuer.revoke(ALICE, c1.keyId, { requestId: 'x', reason: 'r' }).ok, true);
  assert.equal(issuer.revoke(ALICE, c1.keyId, { requestId: 'x', reason: 'r' }).ok, true);
});

test('T6: 認可境界 — holder でない呼び出しは一貫拒否（存在も漏らさない）', () => {
  const issuer = createKeyIssuer();
  const v = issueCurrent(issuer, ALICE, { requestId: 'r', holder: 'alice' });
  // 別 holder(bob) が alice の鍵を describe / revoke → unauthorized
  assert.throws(() => issuer.describe(BOB, v.keyId), (e) => e instanceof KeyError && e.code === 'unauthorized');
  assert.throws(() => issuer.revoke(BOB, v.keyId, { requestId: 'q' }), (e) => e.code === 'unauthorized');
  // 存在しない keyId も同じ unauthorized（存在を漏らさない）
  assert.throws(() => issuer.describe(BOB, 'key_does_not_exist'), (e) => e.code === 'unauthorized');
  // caller 無し（クライアント相当）は status も拒否
  assert.throws(() => issuer.status(null), (e) => e.code === 'unauthorized');
  // admin は全件見える
  assert.equal(issuer.describe(ADMIN, v.keyId).state, 'current');
});

test('確定修正1: rotation は同権限でしか prepare できない（釣り上げ拒否）', () => {
  const issuer = createKeyIssuer();
  // library-oauth の read だけの鍵を作る
  const p = issuer.prepare(ALICE, { requestId: 'r1', kind: 'library-oauth', scopes: ['library.read'], holder: 'alice' });
  issuer.verify(ALICE, p.prepareId, { secret: p.secret });
  const c = issuer.commit(ALICE, p.prepareId, { requestId: 'r1-c' });
  // rotation で write を足そうとする（釣り上げ）→ scope_mismatch
  assert.throws(
    () => issuer.prepare(ALICE, { requestId: 'r2', kind: 'library-oauth', scopes: ['library.read', 'library.write'], holder: 'alice', rotates: c.keyId }),
    (e) => e instanceof KeyError && e.code === 'scope_mismatch',
  );
});

test('確定修正1: rotation は取り替え対象の holder 本人でないと拒否', () => {
  const issuer = createKeyIssuer();
  const v = issueCurrent(issuer, ALICE, { requestId: 'r', holder: 'alice' });
  // bob が alice の鍵を rotates 指定 → unauthorized（存在を漏らさない gate）
  assert.throws(
    () => issuer.prepare(BOB, { requestId: 'r2', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'bob', rotates: v.keyId }),
    (e) => e instanceof KeyError && e.code === 'unauthorized',
  );
});

test('確定修正2: secret は prepare の応答 1 回だけ・再取得不可（取りこぼしは新 requestId で prepare し直す）', () => {
  const issuer = createKeyIssuer();
  const p = issuer.prepare(ALICE, { requestId: 'r1', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  assert.ok(p.secret);
  // describe は値もハッシュも返さない
  issuer.verify(ALICE, p.prepareId, { secret: p.secret });
  const c = issuer.commit(ALICE, p.prepareId, { requestId: 'r1-c' });
  const d = issuer.describe(ALICE, c.keyId);
  assert.ok(!('secret' in d) && !('secretHash' in d) && !('value' in d), 'describe は secret/hash/value を返さない');
  // status も値を返さない
  for (const k of issuer.status(ADMIN).keys) assert.ok(!('secret' in k) && !('secretHash' in k));
  // 再取得の口は無い: 同じ requestId の prepare 再送は secret を返さない（取りこぼしたら新 requestId で）
  const again = issuer.prepare(ALICE, { requestId: 'r1', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  assert.equal(again.secret, undefined);
});

test('verify 前の commit は拒否（疎通の確認を強制）', () => {
  const issuer = createKeyIssuer();
  const p = issuer.prepare(ALICE, { requestId: 'r', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  assert.throws(() => issuer.commit(ALICE, p.prepareId, { requestId: 'r-c' }), (e) => e.code === 'bad_request');
});

test('T4: 判断 key の入替の状態機械（staged は通らない→current→retiring→revoked・失効列の再試行）', () => {
  const issuer = createKeyIssuer();
  // staged: prepare しただけの段階では照合で通らない（まだ有効化していない）
  const p1 = issuer.prepare(ALICE, { requestId: 'r1', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  assert.equal(issuer.authenticate(p1.secret), null, 'staged（未 commit）は authenticate で通らない');
  issuer.verify(ALICE, p1.prepareId, { secret: p1.secret });
  const c1 = issuer.commit(ALICE, p1.prepareId, { requestId: 'r1-c' });
  assert.equal(issuer.authenticate(p1.secret).state, 'current', 'commit 後は current で通る');
  // 入替: 新しい鍵を rotates で用意 → 新旧併用（両方通る）
  const p2 = issuer.prepare(ALICE, { requestId: 'r2', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice', rotates: c1.keyId });
  assert.equal(issuer.authenticate(p2.secret), null, '入替の staged も未 commit では通らない');
  issuer.verify(ALICE, p2.prepareId, { secret: p2.secret });
  const c2 = issuer.commit(ALICE, p2.prepareId, { requestId: 'r2-c' });
  assert.equal(issuer.authenticate(c1.keyId && p1.secret).state, 'retiring', '旧鍵は retiring で当分通る（新旧併用）');
  assert.equal(issuer.authenticate(p2.secret).state, 'current', '新鍵が current');
  // 失効列の処理: 旧鍵を revoke → 旧は通らず新だけ通る（再試行は新 keyId で成功）
  assert.equal(issuer.revoke(ALICE, c1.keyId, { requestId: 'rev-old', reason: 'rotation settled' }).ok, true);
  assert.equal(issuer.authenticate(p1.secret), null, '失効列に入れた旧鍵は通らない');
  assert.equal(issuer.authenticate(p2.secret).keyId, c2.keyId, '新鍵だけ通る（再試行は新 key で成功）');
});

test('レビュー指摘#2修正: revoke は requestId を別 keyId に使い回せない（偽成功・未認可素通りを防ぐ）', () => {
  const issuer = createKeyIssuer();
  const a = issueCurrent(issuer, ALICE, { requestId: 'ra', holder: 'alice' });
  const b = issueCurrent(issuer, ALICE, { requestId: 'rb', holder: 'alice' });
  assert.equal(issuer.revoke(ALICE, a.keyId, { requestId: 'R' }).ok, true);
  // 同じ R を別の keyId に使い回す → bad_request（偽の ok:true を返さない）
  assert.throws(
    () => issuer.revoke(ALICE, b.keyId, { requestId: 'R' }),
    (e) => e instanceof KeyError && e.code === 'bad_request',
  );
  assert.equal(issuer.describe(ALICE, b.keyId).state, 'current', 'b は失効していない（偽成功でなく拒否された）');
  // 未認可 caller が R を使い回しても、冪等短絡より前の gate で unauthorized
  assert.throws(() => issuer.revoke(BOB, b.keyId, { requestId: 'R' }), (e) => e instanceof KeyError && e.code === 'unauthorized');
  // 同じ keyId への再送は従来どおり冪等
  assert.equal(issuer.revoke(ALICE, a.keyId, { requestId: 'R' }).ok, true);
});

test('レビュー指摘#2修正: commit は requestId を別 prepare に使い回せない（他鍵の誤返却を防ぐ）', () => {
  const issuer = createKeyIssuer();
  const pa = issuer.prepare(ALICE, { requestId: 'pa', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  issuer.verify(ALICE, pa.prepareId, { secret: pa.secret });
  const ca = issuer.commit(ALICE, pa.prepareId, { requestId: 'SHARED' });
  const pb = issuer.prepare(ALICE, { requestId: 'pb', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  issuer.verify(ALICE, pb.prepareId, { secret: pb.secret });
  // SHARED を別の prepare に使い回す → bad_request（ca.keyId を誤返却しない）
  assert.throws(
    () => issuer.commit(ALICE, pb.prepareId, { requestId: 'SHARED' }),
    (e) => e instanceof KeyError && e.code === 'bad_request',
  );
  assert.equal(issuer.authenticate(pb.secret), null, 'pb は commit されていない（偽成功でなく拒否された）');
  // 同じ prepare + 同じ requestId の再送は従来どおり冪等
  assert.equal(issuer.commit(ALICE, pa.prepareId, { requestId: 'SHARED' }).keyId, ca.keyId);
});

test('レビュー指摘#3修正: prepare の冪等短絡も認可を通す（他人の requestId 再送で prepareId・存在を漏らさない）', () => {
  const issuer = createKeyIssuer();
  // alice が requestId 'R' で prepare（live・未 commit）
  const pa = issuer.prepare(ALICE, { requestId: 'R', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  // bob（非 holder・非 admin）が同じ 'R' を、holder を alice と偽って再送 → unauthorized（prepareId も存在も漏らさない）
  assert.throws(
    () => issuer.prepare(BOB, { requestId: 'R', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' }),
    (e) => e instanceof KeyError && e.code === 'unauthorized',
  );
  // bob が holder を自分にしても、'R' は alice のものなので unauthorized（gate が先・bad_request の引数オラクルにもしない）
  assert.throws(
    () => issuer.prepare(BOB, { requestId: 'R', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'bob' }),
    (e) => e instanceof KeyError && e.code === 'unauthorized',
  );
  // 正規の holder(alice) の再送は従来どおり冪等（同じ prepareId・secret は返さない）
  const again = issuer.prepare(ALICE, { requestId: 'R', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  assert.equal(again.prepareId, pa.prepareId);
  assert.equal(again.secret, undefined);
  // admin は冪等短絡でも通る
  const byAdmin = issuer.prepare(ADMIN, { requestId: 'R', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  assert.equal(byAdmin.prepareId, pa.prepareId);
});

test('レビュー指摘#rotates修正: 同一 requestId を別の rotates で再送したら bad_request（旧鍵残留を防ぐ）', () => {
  const issuer = createKeyIssuer();
  // 取り替え対象になる current 鍵を 2 本用意（alice 所有・同権限）
  const a = issueCurrent(issuer, ALICE, { requestId: 'ra', holder: 'alice' });
  const b = issueCurrent(issuer, ALICE, { requestId: 'rb', holder: 'alice' });
  // requestId 'R' で a を rotates 指定して prepare（staged・未 commit）
  const p1 = issuer.prepare(ALICE, { requestId: 'R', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice', rotates: a.keyId });
  assert.ok(p1.secret);
  // 同じ 'R' を別の rotates(b) で再送 → 黙って p1 を返さず bad_request（意図と違う鍵の retiring 化を防ぐ）
  assert.throws(
    () => issuer.prepare(ALICE, { requestId: 'R', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice', rotates: b.keyId }),
    (e) => e instanceof KeyError && e.code === 'bad_request',
  );
  // rotates を外した（無回転）再送も引数違いとして bad_request
  assert.throws(
    () => issuer.prepare(ALICE, { requestId: 'R', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' }),
    (e) => e instanceof KeyError && e.code === 'bad_request',
  );
  // 同じ rotates(a) の再送は従来どおり冪等（同じ prepareId・secret は返さない）
  const again = issuer.prepare(ALICE, { requestId: 'R', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice', rotates: a.keyId });
  assert.equal(again.prepareId, p1.prepareId);
  assert.equal(again.secret, undefined);
  // commit まで通すと、取り替え対象は最初に指定した a だけが retiring（b は current のまま）
  issuer.verify(ALICE, p1.prepareId, { secret: p1.secret });
  issuer.commit(ALICE, p1.prepareId, { requestId: 'R-c' });
  assert.equal(issuer.describe(ALICE, a.keyId).state, 'retiring', '指定した a が retiring');
  assert.equal(issuer.describe(ALICE, b.keyId).state, 'current', 'b は取り替え対象でないので current のまま');
});

test('認可の一貫性: verify / commit も holder でない呼び出しは拒否（存在を漏らさない）', () => {
  const issuer = createKeyIssuer();
  const pa = issuer.prepare(ALICE, { requestId: 'r', kind: 'notify-project', scopes: ['notify.plugin'], holder: 'alice' });
  // bob は alice の prepareId に対して verify / commit できない
  assert.throws(() => issuer.verify(BOB, pa.prepareId, { secret: pa.secret }), (e) => e.code === 'unauthorized');
  assert.throws(() => issuer.commit(BOB, pa.prepareId, { requestId: 'r-c' }), (e) => e.code === 'unauthorized');
  // 正規の holder は verify→commit できる（認可は holder を妨げない）
  assert.equal(issuer.verify(ALICE, pa.prepareId, { secret: pa.secret }).ok, true);
  assert.equal(issuer.commit(ALICE, pa.prepareId, { requestId: 'r-c' }).keyId.startsWith('key_'), true);
});

test('§3 規則1-3 の静的検査: クライアントが秘密を持てる口が無い・値は prepare の 1 回だけ', () => {
  const issuer = createKeyIssuer();
  // 規則: 再取得の口（getSecret/reveal/export 等）が API 面に存在しない
  const surface = Object.keys(issuer);
  assert.deepEqual(
    surface.sort(),
    ['authenticate', 'capabilities', 'commit', 'describe', 'prepare', 'revoke', 'status', 'verify'].sort(),
    'API 面は 7 口 + 照合側 authenticate のみ（秘密を取り直す口は無い）',
  );
  for (const bad of ['getSecret', 'reveal', 'exportSecret', 'fetchSecret', 'secret']) {
    assert.equal(typeof issuer[bad], 'undefined', `再取得の口 ${bad} は無い`);
  }
  // 規則: capabilities は誰でも読めるが、値・ハッシュを一切返さない
  const caps = issuer.capabilities();
  const capsStr = JSON.stringify(caps);
  assert.ok(!/secret|secretHash|value/i.test(capsStr), 'capabilities に secret/hash/value が無い');
  // 規則: クライアント相当（caller 無し）は status / describe を呼べない（秘密を持たせない）
  const v = issueCurrent(issuer, ALICE, { requestId: 'r', holder: 'alice' });
  assert.throws(() => issuer.status(null), (e) => e instanceof KeyError && e.code === 'unauthorized');
  assert.throws(() => issuer.status(undefined), (e) => e.code === 'unauthorized');
  assert.throws(() => issuer.describe(null, v.keyId), (e) => e.code === 'unauthorized');
  // 規則: describe / status / commit / capabilities は値もハッシュも返さない（再取得不可）
  const d = issuer.describe(ALICE, v.keyId);
  assert.ok(!('secret' in d) && !('secretHash' in d) && !('value' in d));
  for (const k of issuer.status(ADMIN).keys) assert.ok(!('secret' in k) && !('secretHash' in k) && !('value' in k));
});
