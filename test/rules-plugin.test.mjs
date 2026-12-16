// 業務ルールの記録の plugin（aioffice.rules）の口の試験。偽の state（遅れて返す）で回す
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleStore, keyedSerial, STORE_KEYS } from '../plugins/rules/src/store.mjs';
import manifest from '../plugins/rules/src/manifest.mjs';
import { ROUTES, gateRoute } from '../plugins/owner-gate.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tick = () => new Promise(r => setImmediate(r));
function fakeState() {
  const m = new Map();
  const k = s => `${s.scopeKind}/${s.scopeId}/${s.stateKey}`;
  return { m, get: async s => { await tick(); return m.has(k(s)) ? structuredClone(m.get(k(s))) : null; }, set: async (s, v) => { await tick(); m.set(k(s), structuredClone(v)); } };
}
const deps = () => ({ state: fakeState(), serial: keyedSerial() });
const get = (d, key, companyId = 'c1') => handleStore(d, { routeKey: 'store-get', companyId, query: { key } });
const set = (d, key, body, companyId = 'c1') => handleStore(d, { routeKey: 'store-set', companyId, query: { key }, body });

test('無い key は値 null・版 0 で返り、書くたびに版が 1 増える', async () => {
  const d = deps();
  assert.deepEqual((await get(d, 'record')).body, { key: 'record', value: null, version: 0 });
  assert.deepEqual((await set(d, 'record', { value: { a: 1 }, ifVersion: 0 })).body, { key: 'record', version: 1 });
  assert.deepEqual((await get(d, 'record')).body, { key: 'record', value: { a: 1 }, version: 1 });
  assert.equal((await set(d, 'heartbeat', { value: 5 })).status, 200, 'ifVersion の無い書き込みは版を照らさない');
});

test('版が違う書き込みは 409 で断り、中身を変えない（人の保存を古い記録で消さない）', async () => {
  const d = deps();
  await set(d, 'record', { value: 'human', ifVersion: 0 });
  const r = await set(d, 'record', { value: 'stale', ifVersion: 0 });
  assert.equal(r.status, 409);
  assert.equal(r.body.version, 1);
  assert.equal((await get(d, 'record')).body.value, 'human');
});

test('同じ会社・同じ key の読む・比べる・書くは順に 1 本ずつ（同じ版を照らした 2 つが両方は通らない）', async () => {
  const d = deps();
  const rs = await Promise.all([set(d, 'lock', { value: 'a', ifVersion: 0 }), set(d, 'lock', { value: 'b', ifVersion: 0 })]);
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409]);
  assert.equal(d.serial.size, 0, '終わった列は残さない');
  // 会社が違えば別の列
  const rs2 = await Promise.all([set(d, 'lock', { value: 'a', ifVersion: 0 }, 'c2'), set(d, 'lock', { value: 'b', ifVersion: 0 }, 'c3')]);
  assert.deepEqual(rs2.map(r => r.status), [200, 200]);
});

test('知らない key・形の違う版・値の無い書き込みは断る', async () => {
  const d = deps();
  assert.equal((await get(d, 'other')).status, 400);
  assert.equal((await set(d, 'record', { value: 1, ifVersion: -1 })).status, 400);
  assert.equal((await set(d, 'record', { value: 1, ifVersion: '0' })).status, 400);
  assert.equal((await set(d, 'record', { ifVersion: 0 })).status, 400);
  assert.equal((await handleStore(d, { routeKey: 'store-get', companyId: '', query: { key: 'record' } })).status, 400);
  assert.deepEqual([...STORE_KEYS], ['record', 'lock', 'quarantine', 'heartbeat']);
});

test('口は持ち主だけ（表と manifest が合う・設定の無い会社は断る・worker が gateRoute を通す）', async () => {
  const t = ROUTES['aioffice.rules'];
  assert.deepEqual(t, { member: [], agent: [], owner: ['store-get', 'store-set'] });
  assert.deepEqual(manifest.apiRoutes.map(r => [r.routeKey, r.method, r.path, r.auth]), [['store-get', 'GET', '/store', 'board'], ['store-set', 'PATCH', '/store', 'board']]);
  assert.ok(manifest.instanceConfigSchema.properties.ownerUserIds);
  assert.ok(!manifest.jobs?.length && !manifest.webhooks?.length);
  const cfg = c => (c === 'c1' ? { ownerUserIds: ['own'] } : {});
  assert.deepEqual(await gateRoute('aioffice.rules', { routeKey: 'store-get', companyId: 'c1', actor: { userId: 'own' } }, cfg), { owner: true });
  assert.equal((await gateRoute('aioffice.rules', { routeKey: 'store-set', companyId: 'c1', actor: { userId: 'm1' } }, cfg)).deny.status, 403);
  assert.equal((await gateRoute('aioffice.rules', { routeKey: 'store-get', companyId: 'c2', actor: { userId: 'own' } }, cfg)).deny.status, 403);
  const w = fs.readFileSync(path.join(root, 'plugins/rules/src/worker.mjs'), 'utf8');
  assert.match(w, /gateRoute\('aioffice\.rules'/);
});
