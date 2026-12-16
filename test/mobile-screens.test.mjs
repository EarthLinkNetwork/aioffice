// アプリの画面の口の仲立ち（plugins/mobile/src/screens.mjs・仕様 docs/design/2026-11-29-mobile-plugin-screens.md の 2-1・2-5）。
// 出どころの id は本体が付けた出来事の種類と出し手から取り、会社ごとの設定 screens.sources に無い出どころ・別の会社の画面は置かないこと、
// 操作は画面を出した plugin にだけ渡し、その plugin が返した結果だけを返すことを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenPutOf, needsPut, sentKey, sourcesOf, actionEventOf, actionResultOf, reservedTab, DOC_MAX_BYTES, SCREEN_EVENTS } from '../plugins/mobile/src/screens.mjs';

const SOURCES = sourcesOf({ screens: { sources: { 'co-a': ['sample.screen', 'aioffice.board', 'aioffice.rules'], 'co-b': ['other.plugin'], 'co-c': 'bad' } } });
const DOC = { tab: { label: '備品' }, screens: [{ id: 'stock', title: '備品', components: [] }] };
const ev = (id, name, payload, extra = {}) => ({ eventType: `plugin.${id}.${name}`, actorType: 'plugin', actorId: id, companyId: 'co-a', payload, ...extra });

test('設定の形: 会社ごとの出どころだけを読み、業務ルールとこの plugin 自身は出どころにしない', () => {
  assert.deepEqual([...SOURCES.keys()], ['co-a', 'co-b']);
  assert.deepEqual([...SOURCES.get('co-a')], ['sample.screen', 'aioffice.board']);
  assert.equal(sourcesOf(null).size, 0);
  assert.equal(sourcesOf({ screens: { sources: [] } }).size, 0);
});

test('画面の出来事: 出し手の id を pluginKey にし、文書の中の自称は捨てる', () => {
  const r = screenPutOf(ev('sample.screen', 'screens', { v: 1, doc: { ...DOC, pluginKey: 'aioffice.board' } }), SOURCES);
  assert.equal(r.ok, true);
  assert.equal(r.op, 'put');
  assert.equal(r.pluginKey, 'sample.screen');
  assert.equal(r.companyId, 'co-a');
  assert.equal('pluginKey' in r.doc, false);
  assert.match(r.hash, /^[0-9a-f]{64}$/);
});

test('画面の出来事: 名乗り・設定に無い出どころ・別の会社・業務ルールは置かない', () => {
  // 種類と出し手が食い違う（別の plugin を名乗る）
  assert.equal(screenPutOf({ ...ev('sample.screen', 'screens', { v: 1, doc: DOC }), actorId: 'evil.plugin' }, SOURCES).reason, 'spoofed');
  // co-a の設定に無い plugin
  assert.equal(screenPutOf(ev('other.plugin', 'screens', { v: 1, doc: DOC }), SOURCES).reason, 'not-allowed');
  // co-b では許された plugin でも、出来事の会社が co-a なら置かない（同じ instance の別の会社）
  assert.equal(screenPutOf(ev('sample.screen', 'screens', { v: 1, doc: DOC }, { companyId: 'co-b' }), SOURCES).reason, 'not-allowed');
  assert.equal(screenPutOf(ev('aioffice.rules', 'screens', { v: 1, doc: DOC }), SOURCES).reason, 'not-allowed');
  assert.equal(screenPutOf(ev('sample.screen', 'screens', { v: 1, doc: DOC }, { companyId: '' }), SOURCES).reason, 'no-company');
  assert.equal(screenPutOf(ev('sample.screen', 'questions', { v: 1, doc: DOC }), SOURCES).reason, 'not-screens');
});

test('画面の出来事: 壊れた文書・大きすぎる文書・中核のタブ名は置かない・doc が null なら消す', () => {
  assert.equal(screenPutOf(ev('sample.screen', 'screens', { v: 2, doc: DOC }), SOURCES).reason, 'bad-doc');
  assert.equal(screenPutOf(ev('sample.screen', 'screens', { v: 1, doc: { screens: 'x' } }), SOURCES).reason, 'bad-doc');
  assert.equal(screenPutOf(ev('sample.screen', 'screens', { v: 1, doc: { ...DOC, tab: { label: '会社の設定' } } }), SOURCES).reason, 'reserved-tab');
  const big = { screens: [{ id: 's', title: 'x'.repeat(DOC_MAX_BYTES), components: [] }] };
  assert.equal(screenPutOf(ev('sample.screen', 'screens', { v: 1, doc: big }), SOURCES).reason, 'too-large');
  assert.deepEqual(screenPutOf(ev('sample.screen', 'screens', { v: 1, doc: null }), SOURCES), { ok: true, op: 'delete', companyId: 'co-a', pluginKey: 'sample.screen' });
  assert.equal(reservedTab('受信箱'), true);
  assert.equal(reservedTab('在庫'), false);
});

test('同じ中身は置き直さない・消すのは置いた物だけ', () => {
  const put = screenPutOf(ev('sample.screen', 'screens', { v: 1, doc: DOC }), SOURCES);
  const sent = {};
  assert.equal(needsPut(put, sent), true);
  sent[sentKey(put.companyId, put.pluginKey)] = put.hash;
  assert.equal(needsPut(put, sent), false);
  const del = screenPutOf(ev('sample.screen', 'screens', { v: 1, doc: null }), SOURCES);
  assert.equal(needsPut(del, sent), true);
  assert.equal(needsPut(del, {}), false);
});

const ROW = { id: 'act-1', kind: 'screen', pluginKey: 'sample.screen', companyId: 'co-a', screen: 'stock', actionId: 'stock.move', params: { rowId: 'p1', value: 'lent' }, input: { note: 'メモ', n: 3 }, rowVersion: 4, userId: 'user-1' };

test('操作の行: 画面を出した plugin への出来事にする・業務ルールと設定に無い plugin は渡さない', () => {
  const r = actionEventOf(ROW, SOURCES);
  assert.equal(r.ok, true);
  assert.equal(r.event, SCREEN_EVENTS.action);
  assert.deepEqual(r.payload, { v: 1, pluginKey: 'sample.screen', requestId: 'act-1', screen: 'stock', actionId: 'stock.move', params: { rowId: 'p1', value: 'lent' }, input: { note: 'メモ' }, rowVersion: '4', userId: 'user-1' });
  assert.equal(actionEventOf({ ...ROW, kind: 'card' }, SOURCES).reason, 'not-screen');
  assert.equal(actionEventOf({ ...ROW, pluginKey: 'aioffice.rules' }, SOURCES).reason, 'rules');
  assert.equal(actionEventOf({ ...ROW, companyId: 'co-b' }, SOURCES).reason, 'unknown-source');
  assert.equal(actionEventOf({ ...ROW, actionId: '' }, SOURCES).reason, 'bad-row');
});

test('操作の結果: 渡した plugin の結果だけを返し、別の plugin の結果・知らない requestId は捨てる', () => {
  const pending = { 'act-1': 'sample.screen' };
  const ok = actionResultOf(ev('sample.screen', 'screen-action-result', { v: 1, requestId: 'act-1', result: { status: 'applied', toast: '変えました', navigate: { screen: 'detail' }, replaceScreen: { pluginKey: 'aioffice.board', screen: 'board' } } }), pending);
  assert.deepEqual(ok, { ok: true, requestId: 'act-1', pluginKey: 'sample.screen', result: { status: 'applied', toast: '変えました', navigate: { screen: 'detail' } } });
  assert.equal(actionResultOf(ev('other.plugin', 'screen-action-result', { v: 1, requestId: 'act-1', result: { status: 'applied' } }), pending).reason, 'spoofed');
  assert.equal(actionResultOf(ev('sample.screen', 'screen-action-result', { v: 1, requestId: 'act-9', result: { status: 'applied' } }), pending).reason, 'unknown-request');
  assert.equal(actionResultOf({ ...ev('sample.screen', 'screen-action-result', { v: 1, requestId: 'act-1' }), actorId: 'other.plugin' }, pending).reason, 'not-result');
  const conflict = actionResultOf(ev('sample.screen', 'screen-action-result', { v: 1, requestId: 'act-1', result: { status: 'conflict', fieldErrors: { note: '長すぎます', x: 1 } } }), pending);
  assert.deepEqual(conflict.result, { status: 'conflict', fieldErrors: { note: '長すぎます' }, conflict: true });
  assert.equal(actionResultOf(ev('sample.screen', 'screen-action-result', { v: 1, requestId: 'act-1', result: { status: 'weird' } }), pending).result.status, 'unavailable');
});

test('操作の行: params は文字・数・真偽だけ・大きすぎれば渡さない・中核の名前は 2 文字以上を含む時だけ断る', () => {
  const r = actionEventOf({ ...ROW, params: { rowId: 'p1', n: 2, ok: true, obj: { a: 1 }, arr: [1] } }, SOURCES);
  assert.deepEqual(r.payload.params, { rowId: 'p1', n: 2, ok: true });
  assert.equal(actionEventOf({ ...ROW, params: { big: 'x'.repeat(6000) } }, SOURCES).reason, 'bad-row');
  assert.equal(reservedTab('番号表'), false);
  assert.equal(reservedTab('号'), true);
});
