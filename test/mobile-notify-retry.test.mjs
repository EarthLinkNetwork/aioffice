// 通知 API の鍵の再試行（plugins/mobile/src/notify-client.mjs・設計 §4.2・§7 T3a/b/c）の模擬テスト。
// 相手（通知 API）は別 repo のため fetch を偽物にして検証する【模擬】。実物との突合は通知 API 側 staging で別途実測する。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNotifyClient, NotifyError } from '../plugins/mobile/src/notify-client.mjs';

// 偽の通知 API。responses に [status, bodyObj] を並べ、呼ばれた順に返す。送られたヘッダを記録する。
function fakeApi(responses) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, headers: init.headers, method: init.method });
    const [status, body] = responses[Math.min(calls.length - 1, responses.length - 1)];
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body ?? {}) };
  };
  return { fetch, calls };
}

test('T3a: 401 を 1 回返す → 解き直して再送 → 2 回目は新しい鍵で成功', async () => {
  const api = fakeApi([[401, { code: 'stale-key' }], [200, { ok: true }]]);
  let gen = 0;
  let forgot = 0;
  const client = createNotifyClient({
    baseUrl: 'https://notify.example',
    // forget が呼ばれると次の解決で keyId が進む（新しい鍵になった体）
    getKey: () => ({ keyId: `k${gen}`, value: `secret-${gen}` }),
    onAuthReject: () => { forgot++; gen++; },
    fetch: api.fetch,
  });
  const r = await client.bindingState('b1');
  assert.deepEqual(r, { ok: true });
  assert.equal(api.calls.length, 2, '1 回再送している');
  assert.equal(forgot, 1, '解き直しは 1 回だけ');
  assert.equal(api.calls[0].headers['x-notify-key-id'], 'k0', '1 回目は旧 keyId');
  assert.equal(api.calls[1].headers['x-notify-key-id'], 'k1', '再送は新 keyId');
});

test('T3b: 401 が連続しても解き直し・再送は 1 回だけ（無限再取得しない）', async () => {
  const api = fakeApi([[401, { code: 'stale-key' }]]); // ずっと 401
  let forgot = 0;
  const client = createNotifyClient({
    baseUrl: 'https://notify.example',
    getKey: () => ({ keyId: 'k', value: 'secret' }),
    onAuthReject: () => { forgot++; },
    fetch: api.fetch,
  });
  await assert.rejects(() => client.bindingState('b1'), (e) => e instanceof NotifyError && e.status === 401);
  assert.equal(api.calls.length, 2, '最初 + 再送の 2 回で止まる（ループしない）');
  assert.equal(forgot, 1, '解き直しは 1 回だけ');
});

test('T3c: 403（権限）は解き直さず・再送せず、そのまま権限エラー', async () => {
  const api = fakeApi([[403, { code: 'forbidden' }]]);
  let forgot = 0;
  const client = createNotifyClient({
    baseUrl: 'https://notify.example',
    getKey: () => ({ keyId: 'k', value: 'secret' }),
    onAuthReject: () => { forgot++; },
    fetch: api.fetch,
  });
  await assert.rejects(() => client.bindingState('b1'), (e) => e instanceof NotifyError && e.status === 403);
  assert.equal(api.calls.length, 1, '403 は再送しない');
  assert.equal(forgot, 0, '403 では解き直さない（鍵の差し替えでは直らない）');
});

test('文字列の getKey（現行の形）でも動く・keyId ヘッダは付かない', async () => {
  const api = fakeApi([[200, { ok: true }]]);
  const client = createNotifyClient({ baseUrl: 'https://notify.example', getKey: () => 'plain-secret', fetch: api.fetch });
  const r = await client.bindingState('b1');
  assert.deepEqual(r, { ok: true });
  assert.ok(!('x-notify-key-id' in api.calls[0].headers), 'keyId が無ければヘッダは付かない');
  assert.equal(api.calls[0].headers.authorization, 'Bearer plain-secret');
});

test('onAuthReject 未指定なら 401 は再送しない（後方互換）', async () => {
  const api = fakeApi([[401, { code: 'stale' }]]);
  const client = createNotifyClient({ baseUrl: 'https://notify.example', getKey: () => 'k', fetch: api.fetch });
  await assert.rejects(() => client.bindingState('b1'), (e) => e.status === 401);
  assert.equal(api.calls.length, 1);
});
