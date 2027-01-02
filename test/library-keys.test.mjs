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
