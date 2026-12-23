import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindLinkOf } from '../plugins/mobile/src/bind-link.mjs';
import { parseBindLink, parseDeviceLink } from '../apps/mobile/src/notify/bind-link.ts';
import { createHttpClient } from '../apps/mobile/src/notify/http.ts';
import { sessionStore } from '../apps/mobile/src/notify/session-store.ts';
const deviceCode = '0f'.repeat(32);
const ready = {
  bindingId: 'b',
  projectId: 'p',
  company: 'Office',
  comparison: '003611',
  expiresAt: new Date(Date.now() + 60000).toISOString(),
};
const yes = { token: 'sample', me: { email: '端末 003611', provider: 'QR' } };
function setup(queue) {
  let saved = null;
  const requests = [];
  const store = sessionStore({
    get: async () => saved,
    set: async (v) => {
      saved = v;
    },
    clear: async () => {
      saved = null;
    },
  });
  const client = createHttpClient({
    baseUrl: 'https://relay.invalid',
    store,
    openAuth: async () => assert.fail('browser'),
    fetch: async (url, opt) => {
      assert.equal(url, 'https://relay.invalid/api/v1/app/auth/device');
      assert.equal(opt.method, 'POST');
      assert.ok(!opt.headers.authorization);
      requests.push(JSON.parse(opt.body));
      const [status, body] = queue.shift();
      return { status, json: async () => body };
    },
  });
  return { client, store, requests };
}
test('発行元の QR だけ。短い旧コード単体・外部の接続先・重複引数を受けない', () => {
  const link = bindLinkOf('ABCD234567', deviceCode);
  assert.equal(parseDeviceLink(link), deviceCode);
  assert.equal(parseBindLink(link), 'ABCD234567');
  for (const url of [
    bindLinkOf('ABCD234567'),
    link + '&device=' + deviceCode,
    link + '&server=bad',
    link.replace('aioffice', 'https'),
    link.slice(0, -1),
  ])
    assert.equal(parseDeviceLink(url), null);
});
test('PC承認まで端末を登録しない。端末の秘密は交換時にだけ送る', async () => {
  const { client, requests, store } = setup([
    [201, ready],
    [202, {}],
    [200, yes],
  ]);
  const ctl = new AbortController();
  const attempt = await client.pairDevice(deviceCode, ctl.signal);
  assert.equal(attempt.comparison, '003611');
  assert.equal(await attempt.check(), null);
  assert.equal(await store.get(), null);
  assert.deepEqual(await attempt.check(), yes.me);
  assert.equal(await store.get(), 'sample');
  assert.equal(requests[0].deviceCode, deviceCode);
  assert.equal(requests[0].verifier, undefined);
  assert.notEqual(requests[0].challenge, requests[1].verifier);
  assert.equal(requests[1].deviceCode, undefined);
  assert.equal(requests[1].verifier, requests[2].verifier);
  await assert.rejects(attempt.check());
  assert.equal(requests.length, 3);
});
test('拒否・期限切れ・破損時は保存せず、再送もしない', async () => {
  for (const result of [
    [410, {}],
    [403, {}],
    [200, {}],
    [200, { ...yes, me: {} }],
  ]) {
    const { client, store } = setup([[201, ready], result]);
    const a = await client.pairDevice(deviceCode, new AbortController().signal);
    await assert.rejects(a.check());
    assert.equal(await store.get(), null);
  }
});
test('保存済みのサインインを置き換えない。キャンセル時も接続を作らない', async () => {
  for (const why of ['cancel', 'old', 'during']) {
    const { client, store, requests } = setup([
      [201, ready],
      [200, yes],
    ]);
    const c = new AbortController();
    if (why === 'old') {
      await store.set('old');
      await assert.rejects(client.pairDevice(deviceCode, c.signal));
      assert.equal(requests.length, 0);
      continue;
    }
    const a = await client.pairDevice(deviceCode, c.signal);
    if (why === 'cancel') c.abort();
    else await store.set('old');
    await assert.rejects(a.check());
    assert.equal(await store.get(), why === 'cancel' ? null : 'old');
  }
});

test('通常のサインインの返事が遅れても先に保存した端末の接続を上書きしない', async () => {
  let saved = null;
  const store = sessionStore({
    get: async () => saved,
    set: async (v) => {
      saved = v;
    },
    clear: async () => {
      saved = null;
    },
  });
  const client = createHttpClient({
    baseUrl: 'https://relay.invalid',
    store,
    openAuth: async () => 'aioffice://auth?code=sample',
    fetch: async () => {
      await store.set('first');
      return { status: 200, json: async () => yes };
    },
  });
  assert.equal(await client.signIn(), null);
  assert.equal(await store.get(), 'first');
});
