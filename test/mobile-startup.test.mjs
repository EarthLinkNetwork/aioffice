import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHttpClient } from '../apps/mobile/src/notify/http.ts';
const startup = () => import('../apps/mobile/src/notify/startup.ts');
const source = (file) => readFileSync(new URL('../apps/mobile/' + file, import.meta.url), 'utf8');
const fixture = (fetch, token = 'saved') => {
  const store = {
    async get() {
      return token;
    },
    async clear() {
      token = null;
    },
  };
  return { client: createHttpClient({ baseUrl: 'https://notify.example.test', store, fetch }), store };
};
test('フォント失敗や本人確認中でもロゴとデモを表示できる', () => {
  const app = source('App.tsx'),
    login = source('src/screens/Login.tsx');
  assert.doesNotMatch(app, /if \(!(fontsLoaded|me)\) return null|if \(me === undefined\) return null/);
  assert.doesNotMatch(app, /Promise\.all\(\[client\.me/);
  assert.match(source('src/ui.tsx'), /useContext\(FontsReady\)/);
  assert.match(app, /if \(me == null\) return/);
  for (const label of ['Brand', '確認しています', 'もう一度試す', 'デモを試す'])
    assert.ok(login.includes(label));
});
test('通信不調・不正な応答はサインアウトと区別し、端末の情報を保持する', async () => {
  for (const fetch of [
    async () => {
      throw Error('offline');
    },
    async () => ({ status: 503, json: async () => ({}) }),
    async () => ({ status: 200, json: async () => ({}) }),
  ]) {
    const { client, store } = fixture(fetch);
    await assert.rejects(client.me({ signal: new AbortController().signal }));
    assert.equal(await store.get(), 'saved');
  }
});
test('本人確認済みなら認証サービス名の応答を待たない', async () => {
  const { runStartup } = await startup();
  const result = await new Promise((done) => runStartup(async () => 'verified', done));
  assert.deepEqual(result, { ok: true, value: 'verified' });
  assert.match(source('App.tsx'), /if \(me !== null\) return;/);
});
test('タイムアウトと再試行後に古い応答が来ても上書きせず、401で再接続後の情報を消さない', async () => {
  const { runStartup } = await startup();
  const request = Promise.withResolvers();
  const { client, store } = fixture(() => request.promise);
  const seen = [];
  await new Promise((done) =>
    runStartup(
      (signal) => client.me({ signal }),
      (r) => {
        seen.push(r);
        done();
      },
      10,
    ),
  );
  await new Promise((done) =>
    runStartup(
      async () => 'new',
      (r) => {
        seen.push(r);
        done();
      },
    ),
  );
  request.resolve({ status: 401, json: async () => ({}) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, [{ ok: false }, { ok: true, value: 'new' }]);
  assert.equal(await store.get(), 'saved');
});
test('デモへ移ると本人確認を中断する。中断後の失敗は表示しない', async () => {
  const { runStartup } = await startup();
  let cancelled = false;
  const received = [];
  const cancel = runStartup(
    (signal) =>
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => {
          cancelled = true;
          reject(Error());
        }),
      ),
    (r) => received.push(r),
  );
  await Promise.resolve();
  cancel();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true);
  assert.deepEqual(received, []);
});
test('認証先への通信失敗では再試行を返す', async () => {
  const { runStartup } = await startup();
  assert.deepEqual(
    await new Promise((done) =>
      runStartup(async () => {
        throw Error('offline');
      }, done),
    ),
    { ok: false },
  );
});
test('保存情報を読めない時も再試行でき、読み直した本人だけを返す', async () => {
  const { runStartup } = await startup();
  const { client, store } = fixture(async () => ({
    status: 200,
    json: async () => ({ email: 'demo@example.org', provider: 'test' }),
  }));
  const read = store.get;
  store.get = async () => {
    throw Error('unavailable');
  };
  const check = () => new Promise((done) => runStartup((signal) => client.me({ signal }), done));
  assert.deepEqual(await check(), { ok: false });
  store.get = read;
  assert.deepEqual(await check(), { ok: true, value: { email: 'demo@example.org', provider: 'test' } });
});
test('サービス名の欠落、障害応答、本人未登録を区別し、認証情報を送らない', async () => {
  for (const [status, name, expected] of [
    [200, ' ID ', 'ID'],
    [200, null, ''],
    [500, 'bad', ''],
  ]) {
    let sent;
    const { client } = fixture(async (url, opts) => {
      sent = opts;
      return { status, json: async () => ({ name }) };
    }, null);
    const { signal } = new AbortController();
    assert.equal(await client.me({ signal }), null);
    assert.equal(sent, undefined);
    assert.equal(await client.authProvider(signal), expected);
    assert.equal(sent.signal, signal);
    assert.equal(sent.headers.authorization, undefined);
  }
});
for (const status of [200, 401]) {
  test('本人確認の途中で接続が変わったら古い応答を採用しない ' + status, async () => {
    let current = 'original';
    const { client, store } = fixture(async () => {
      current = 'reconnected';
      return { status, json: async () => ({ email: 'old@example.org', provider: 'demo' }) };
    });
    store.get = async () => current;
    store.clear = async () => {
      current = null;
    };
    await assert.rejects(client.me({ signal: new AbortController().signal }));
    assert.equal(current, 'reconnected');
  });
}
test('古い削除が遅くても再接続で保存した値が残る。書込失敗後も再試行できる', async () => {
  const { sessionStore } = await import('../apps/mobile/src/notify/session-store.ts');
  let value = 'original';
  const started = Promise.withResolvers(),
    finish = Promise.withResolvers();
  const store = sessionStore({
    async get() {
      return value;
    },
    async set(v) {
      if (!v) throw Error('locked');
      value = v;
    },
    async clear() {
      started.resolve();
      await finish.promise;
      value = null;
    },
  });
  const cleared = store.clearIfCurrent('original');
  await started.promise;
  const saved = store.set('reconnected');
  finish.resolve();
  await Promise.all([cleared, saved]);
  assert.equal(await store.get(), 'reconnected');
  assert.equal(await store.clearIfCurrent('original'), false);
  await assert.rejects(store.set(''));
  await store.set('new');
  assert.equal(await store.get(), 'new');
});
test('本人確認の401による削除中にデモに移り再接続しても、新しい保存値と表示を保持する', async () => {
  const { runStartup } = await startup();
  const { sessionStore } = await import('../apps/mobile/src/notify/session-store.ts');
  let current = 'previous';
  const started = Promise.withResolvers(), done = Promise.withResolvers();
  const store = sessionStore({
    async get() { return current; },
    async set(token) { current = token; },
    async clear() { started.resolve(); await done.promise; current = null; },
  });
  const client = createHttpClient({
    store, baseUrl: 'https://notify.example.test',
    fetch: async () => ({ status: 401, json: async () => ({}) }),
  });
  const results = [];
  const cancel = runStartup(signal => client.me({ signal }), value => results.push(value));
  await started.promise;
  cancel();
  const saved = store.set('reconnected');
  done.resolve();
  await saved;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await store.get(), 'reconnected');
  assert.deepEqual(results, []);
});
