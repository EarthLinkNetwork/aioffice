// アプリの plugin の画面の口（apps/mobile/src/notify/http.ts の listScreens・screenAction と fake）。
// 仕様: docs/design/2026-11-29-mobile-plugin-screens.md の 2-2・2-5。口がまだ無い 404 は「使えない」（タブを出さない）で、ほかの失敗と分ける。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpClient } from '../apps/mobile/src/notify/http.ts';
import { createFakeClient } from '../apps/mobile/src/notify/fake.ts';
import { parseDoc } from '../apps/mobile/src/plugin-ui/doc.ts';
import { SAMPLE_PLUGIN_KEY } from '../apps/mobile/src/plugin-ui/sample.ts';

const BASE = 'https://notify.example.test';
function setup(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method} ${u.pathname}`;
    calls.push({ key, body: init.body ? JSON.parse(init.body) : undefined });
    const r = routes[key] ?? { status: 404, body: {} };
    return { status: r.status, json: async () => r.body };
  };
  const store = { t: 'tok', async get() { return this.t; }, async set(v) { this.t = v; }, async clear() { this.t = null; } };
  return { client: createHttpClient({ baseUrl: BASE, store, fetch, openAuth: async () => null }), calls };
}
const ACT = { screen: 'stock', actionId: 'stock.move', params: { rowId: 's1', value: 'lent' }, docVersion: 'v1', rowVersion: '1', clientActionId: 'c1' };

test('一覧: 口が無い 404 は null・形の合わない文書は捨てる', async () => {
  assert.equal(await setup({}).client.listScreens('b1'), null);
  const { client, calls } = setup({ 'GET /api/v1/app/bindings/b1/screens': { status: 200, body: { at: 't', docs: [
    { pluginKey: 'a.b', version: 'h1', doc: { screens: [] } }, { pluginKey: '', version: 'h' }, { version: 'h' }, null,
  ] } } });
  assert.deepEqual(await client.listScreens('b1'), { at: 't', docs: [{ pluginKey: 'a.b', version: 'h1', doc: { screens: [] } }] });
  assert.equal(calls[0].key, 'GET /api/v1/app/bindings/b1/screens');
  await assert.rejects(setup({ 'GET /api/v1/app/bindings/b1/screens': { status: 500, body: {} } }).client.listScreens('b1'));
});

test('操作: 宛先の path と送る中身・結果の写し', async () => {
  const ok = setup({ 'POST /api/v1/app/bindings/b1/screens/sample.screen/actions': { status: 202, body: { toast: '送りました' } } });
  assert.deepEqual(await ok.client.screenAction('b1', 'sample.screen', ACT), { ok: true, applied: false, toast: '送りました' });
  assert.deepEqual(ok.calls[0].body, ACT);
  const conflict = setup({ 'POST /api/v1/app/bindings/b1/screens/sample.screen/actions': { status: 409, body: {} } });
  assert.deepEqual(await conflict.client.screenAction('b1', 'sample.screen', ACT), { ok: false, conflict: true, message: 'ほかで変わりました。読み直してからもう一度' });
  assert.deepEqual(await setup({}).client.screenAction('b1', 'sample.screen', ACT), { ok: false, message: 'この画面の操作はまだ使えません' });
});

test('fake: 試しの plugin の画面が読め、操作で行が動き、二重の送信と古い版を断る', async () => {
  const f = createFakeClient();
  const p = await f.listScreens('b1');
  assert.equal(p.docs[0].pluginKey, SAMPLE_PLUGIN_KEY);
  const parsed = parseDoc(p.docs[0].doc, p.docs[0].pluginKey);
  assert.ok(parsed.ok);
  assert.equal(parsed.doc.tab.label, '備品');
  assert.deepEqual(await f.screenAction('b1', SAMPLE_PLUGIN_KEY, ACT), { ok: true, applied: true, toast: '変えました' });
  assert.deepEqual(await f.screenAction('b1', SAMPLE_PLUGIN_KEY, ACT), { ok: true, applied: true }); // 同じ clientActionId
  const again = await f.screenAction('b1', SAMPLE_PLUGIN_KEY, { ...ACT, clientActionId: 'c2' });
  assert.equal(again.ok, false); assert.equal(again.conflict, true); // 行の版が上がった
  const p2 = await f.listScreens('b1');
  assert.notEqual(p2.docs[0].version, p.docs[0].version);
  assert.equal(p2.docs[0].doc.screens[0].components[0].rows.find(r => r.id === 's1').state, 'lent');
  assert.equal(await createFakeClient({ screens: false }).listScreens('b1'), null);
});
