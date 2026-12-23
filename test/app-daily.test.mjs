import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDailyReader, webEdition } from '../apps/mobile/src/chat/daily.ts';
import { createHttpClient } from '../apps/mobile/src/notify/http.ts';

const paper = { edition: '12/23', url: 'https://news.example.org/', today: Array(70).fill('確認事項'.repeat(15)), news: [], events: [] };
const full = { whole: {}, dailyTimes: paper };
const pending = () => new Promise(() => {});

test('初回から読み込みを表示。無応答は失敗、再試行で長い号を読める', async () => {
  let read = pending;
  const r = createDailyReader(() => read(), 10);
  assert.equal(r.snapshot().phase, 'loading');
  await r.reload();
  assert.deepEqual(r.snapshot(), { phase: 'failed', edition: null });
  read = async () => full;
  await r.reload();
  assert.deepEqual(r.snapshot(), { phase: 'ready', edition: paper });
});

test('通信失敗は直前の号を残し、未発行の応答は消す。形式の崩れは未発行にしない', async () => {
  let value = full;
  const r = createDailyReader(async () => value);
  await r.reload();
  for (value of [{}, { dailyTimes: { ...paper, today: [null] } }, { dailyTimes: { ...paper, edition: 0 } }, { dailyTimes: { ...paper, news: {} } }]) {
    const update = r.reload();
    assert.deepEqual(r.snapshot(), { phase: 'loading', edition: paper });
    await update;
    assert.deepEqual(r.snapshot(), { phase: 'failed', edition: paper });
  }
  for (value of [null, { dailyTimes: null }]) {
    await r.reload();
    assert.deepEqual(r.snapshot(), { phase: 'empty', edition: null });
  }
});

test('再試行前・画面を離れる前の応答は反映しない。別の読み手と共有しない', async () => {
  const old = Promise.withResolvers();
  let read = () => old.promise;
  const r = createDailyReader(() => read());
  const first = r.reload();
  read = async () => full;
  await r.reload();
  old.resolve(null);
  await first;
  assert.equal(r.snapshot().edition, paper);
  assert.equal(createDailyReader(read).snapshot().edition, null);
  read = async () => null;
  const next = r.reload();
  r.cancel();
  await next;
  assert.equal(r.snapshot().edition, paper);
});

test('実際の HTTP client で通信障害と権限喪失を区別する', async () => {
  let status = 200;
  const client = createHttpClient({ actTimeoutMs: 100, baseUrl: 'https://example.org', store: { get: async () => 'test', clear: async () => {} },
    fetch: async () => ({ status, json: async () => status === 200 ? full : { code: 'binding-not-active' } }) });
  const r = createDailyReader(deny => client.overview('a', deny));
  for (const denied of [403, 404, 401]) {
    status = 200;
    await r.reload();
    status = 503;
    await r.reload();
    assert.deepEqual(r.snapshot(), { phase: 'failed', edition: paper });
    status = denied;
    await r.reload();
    assert.deepEqual(r.snapshot(), { phase: 'failed', edition: null });
  }
});

test('紙面から開くのは有効な HTTPS のリンクだけ', () => {
  assert.equal(webEdition(paper.url), paper.url);
  for (const url of ['', 'https://', 'file:///x', 'custom://test', 'javascript:alert(1)']) assert.equal(webEdition(url), null);
});

test('401 は端末登録の解除を待たずに紙面を消す', async () => {
  let refused = false, signedOut = false;
  const client = createHttpClient({ actTimeoutMs: 100, signOutWaitMs: 5, baseUrl: 'https://example.org', store: { get: async () => 'test', clear: async () => {} },
    fetch: async (_, { method }) => method === 'DELETE' ? pending() : { status: refused ? 401 : 200, json: async () => full } });
  client.onUnauthorized(() => { signedOut = true; });
  await client.registerDevice('sample', 'sandbox', 'test');
  const r = createDailyReader(deny => client.overview('a', deny), 30);
  await r.reload();
  assert.equal(r.snapshot().edition, paper);
  refused = true;
  const next = r.reload();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(r.snapshot().edition, null);
  await next;
  assert.equal(r.snapshot().phase, 'failed');
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(signedOut, true);
});

test('タブを離れた後の権限失効も反映する。新しい成功応答は消さない', async () => {
  for (const renewed of [false, true]) {
    const late = Promise.withResolvers();
    let reply = { status: 200, json: async () => full };
    const client = createHttpClient({ actTimeoutMs: 100, baseUrl: 'https://example.org', store: { get: async () => 'test' }, fetch: async () => reply });
    const r = createDailyReader(deny => client.overview('a', deny));
    await r.reload();
    reply = late.promise;
    const old = r.reload();
    await new Promise(resolve => setImmediate(resolve));
    r.cancel();
    reply = { status: renewed ? 200 : 503, json: async () => full };
    await r.reload();
    late.resolve({ status: 403, json: async () => ({}) });
    await old;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(r.snapshot().edition, renewed ? paper : null);
  }
});
