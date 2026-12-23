import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRoute } from '../plugins/library/src/worker.mjs';
import { memoryStore } from '../plugins/library/src/memory.mjs';

function fixture() {
  const records = new Map();
  const memory = {
    latest: async (c, u, id) => records.get([c, u, id].join('/'))?.at(-1),
    insert: async (c, u, row) => {
      const key = [c, u, row.id].join('/');
      const list = records.get(key) || [];
      if (list.length !== row.revision - 1) return false;
      list.push(row);
      records.set(key, list);
      return true;
    },
    candidates: async (c, u) =>
      [...records.entries()].filter(([key]) => key.startsWith(c + '/' + u + '/')).map(([, v]) => v.at(-1)),
    shared: async () => [],
  };
  return (body, userId = 'one', companyId = 'company') =>
    handleRoute(
      { memory, now: Date.now, cfgOf: async () => ({}) },
      { routeKey: 'memory', actor: { userId }, companyId, headers: { 'content-type': 'application/json' }, body },
    );
}
const write = {
  op: 'remember',
  key: 'case1',
  title: '会場予約',
  text: '紫陽花ホール',
  source: '会議議事録',
  client: 'dot',
};
test('本人の２接続で共有し、再送は一度だけ、競合は拒否。別会社・別人には出さない', async () => {
  const call = fixture();
  const a = await call(write);
  assert.equal(a.status, 200);
  const { id, revision } = a.body;
  assert.equal(revision, 1);
  assert.equal((await call(write)).body.revision, 1);
  assert.equal((await call({ ...write, text: '変更' })).status, 409);
  const fetch = { op: 'fetch', id };
  assert.equal((await call(fetch)).body.client, 'dot');
  for (const args of [['two'], ['one', 'company2']]) {
    assert.equal((await call(fetch, ...args)).status, 404);
    assert.deepEqual((await call({ op: 'search', query: '紫陽花' }, ...args)).body.results, []);
  }
  const edit = {
    op: 'correct',
    id,
    revision,
    title: '会場予約',
    text: '白樺ホール',
    source: '確定通知',
    client: 'muse',
  };
  assert.equal((await call(edit)).body.revision, 2);
  assert.equal((await call(edit)).status, 409);
  assert.equal((await call(fetch)).body.text, '白樺ホール');
  assert.equal((await call({ op: 'search', query: '白樺' })).body.results[0].source, edit.source);
  assert.deepEqual((await call({ op: 'search', query: '紫陽花' })).body.results, []);
});
test('なりすまし・空の問い合わせ・未認証を拒否', async () => {
  const call = fixture();
  assert.equal((await call(write, '')).status, 403);
  for (const bad of [
    { ...write, userId: 'two' },
    { ...write, companyId: 'two' },
    { op: 'search', query: '' },
    { ...write, text: '' },
    { ...write, op: 'remove' },
  ])
    assert.equal((await call(bad)).status, 400);
});
test('候補を取る段階で会社と持ち主を指定する', async () => {
  const store = memoryStore({
    namespace: 'test',
    query: async (sql, args) => {
      assert.match(sql, /company_id\s*=\s*\$1 AND owner_user_id\s*=\s*\$2/i);
      assert.deepEqual(args.slice(0, 2), ['office', 'user']);
      return [];
    },
  });
  await store.candidates('office', 'user', ['会場']);
  await store.latest('office', 'user', 'test');
});
test('語の一致がなくても本人の記録を意味で引き、ベクトルを返さない', async () => {
  const { f32ToB64, EMBED } = await import('../plugins/library/src/embed.mjs');
  const vec = new Float32Array(EMBED.dims);
  vec[0] = 1;
  const memory = {
    candidates: async () => [],
    latest: async () => ({ id: 'a', title: '休暇', text: '申請フォーム', source: '案内' }),
    semantic: async (c, u) => {
      assert.equal(c, 'office');
      assert.equal(u, 'reader');
      return [{ id: 'a', title: '休暇', text: '申請フォーム', source: '案内', vec: f32ToB64(vec) }];
    },
  };
  const input = {
    companyId: 'office',
    actor: { userId: 'reader' },
    routeKey: 'memory',
    headers: { 'content-type': 'application/json' },
    body: { op: 'search', query: 'おやすみ' },
  };
  const deps = { memory, memoryEmbed: async () => vec, now: Date.now, cfgOf: async () => ({}) };
  const r = await handleRoute(deps, input);
  assert.equal(r.body.results[0].source, '案内');
  assert.equal('vec' in r.body.results[0], false);
  const short = await handleRoute(deps, { ...input, body: { op: 'search', query: '休' } });
  assert.ok(Number.isFinite(short.body.results[0]?.score));
  const semantic = await handleRoute(deps, { ...input, body: { op: 'search', query: '眠' } });
  assert.equal(semantic.body.results[0]?.source, '案内');
  const fallback = await handleRoute(
    {
      ...deps,
      memoryEmbed: async () => {
        throw Error('offline');
      },
    },
    input,
  );
  assert.deepEqual(fallback.body.results, []);
});
test('既定は共有なし。許可した資料だけを検索・取得し、解除後は同じ ID も拒否する', async () => {
  let allow = [];
  const doc = { id: 'doc:sample.md#0', source: 'doc:sample.md', title: '案内', text: '春の宴会' };
  const deps = {
    now: Date.now,
    cfgOf: async () => ({ externalDocuments: allow }),
    memory: {
      candidates: async () => [],
      shared: async (c, ids, terms, id) => {
        assert.equal(c, 'company');
        assert.deepEqual(ids, ['doc:sample.md']);
        return !id || id === doc.id ? [doc] : [];
      },
    },
  };
  const call = (body) =>
    handleRoute(deps, {
      actor: { userId: 'reader' },
      companyId: 'company',
      routeKey: 'memory',
      headers: { 'content-type': 'application/json' },
      body,
    });
  const search = { op: 'search', query: '宴会' };
  assert.deepEqual((await call(search)).body.results, []);
  allow = ['sample.md'];
  const { id } = (await call(search)).body.results[0];
  assert.equal((await call({ op: 'fetch', id })).body.text, doc.text);
  assert.equal(
    (await call({ op: 'correct', id, revision: 1, title: '夏', text: '変更', source: '外', client: 'a' })).status,
    404,
  );
  allow = [];
  assert.equal((await call({ op: 'fetch', id })).status, 404);
});
