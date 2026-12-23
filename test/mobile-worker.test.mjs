// mobile plugin の worker（plugins/mobile/src/worker.mjs）: 出来事の受け取り・定期の 1 回（API の口 /v1/tick）・設定の確かめ。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import plugin, { validateConfig } from '../plugins/mobile/src/worker.mjs';

const KEY = 'project-key-for-worker-test-0123';
const CO = 'co1';

function startNotify() {
  const s = { puts: [], deletes: [], actions: [], results: new Map(), bindings: new Map([['b1', 'active']]), requests: [] };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const json = body ? JSON.parse(body) : null;
    const p = new URL(req.url, 'http://x').pathname;
    s.requests.push(`${req.method} ${p}`);
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj ?? {})); };
    if ((req.headers.authorization || '') !== `Bearer ${KEY}`) return send(401, {});
    let m;
    if ((m = p.match(/^\/api\/v1\/plugin\/bindings\/([^/]+)\/cards\/([^/]+)$/))) {
      if (req.method === 'PUT') { s.puts.push({ bid: m[1], cid: decodeURIComponent(m[2]), push: json.push, version: json.version }); return send(200, { ok: true }); }
      if (req.method === 'DELETE') { s.deletes.push({ bid: m[1], cid: decodeURIComponent(m[2]) }); return send(200, { ok: true }); }
    }
    if (req.method === 'GET' && p === '/api/v1/plugin/actions') return send(200, { actions: s.actions.filter(a => !s.results.has(a.id)) });
    if (req.method === 'POST' && (m = p.match(/^\/api\/v1\/plugin\/actions\/([^/]+)\/result$/))) { s.results.set(decodeURIComponent(m[1]), json); return send(200, { ok: true }); }
    send(404, {});
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ s, server, url: `http://127.0.0.1:${server.address().port}` })));
}

test('worker: approval.created の出来事で card を送り、口 /v1/tick の poll で押された操作を反映し、sync で片付いた card を消す', async t => {
  const srv = await startNotify();
  t.after(() => srv.server.close());
  const state = new Map();
  const k = x => `${x.scopeKind}|${x.scopeId}|${x.namespace}|${x.stateKey}`;
  const handlers = {}; const registered = {}; const actions = {}; const logs = [];
  const approvals = [{ id: 'a1', companyId: CO, type: 'request_board_approval', status: 'pending', payload: { title: '返信の承認', summary: '取引先 A 社から 12 月 3 日に届いた見積もりの依頼への返信です。本文は下に書きました。', body: 'お世話になっております。見積もりを添えてお送りします。', to: 'a@example.com' }, createdAt: '2026-11-10T00:00:00Z' }];
  const decided = [];
  const tools = {};
  const ctx = {
    tools: {register(name,decl,fn){tools[name]={decl,fn}}},
    config: { get: async () => ({ notifyUrl: srv.url, notifyKey: { type: 'secret_ref', secretId: 's1' } }) },
    secrets: { resolve: async () => KEY },
    http: { fetch: (u, i) => fetch(u, i) },
    companies: { list: async () => [{ id: CO }] },
    events: { on: (ev, fn) => { (registered[ev] ||= []).push(fn); handlers[ev] = fn; } },
    data: { register: () => {} }, actions: { register: (name, fn) => { actions[name] = fn; } },
    logger: { warn: (m, meta) => logs.push(JSON.stringify([m, meta])), info: () => {} },
    state: { get: async x => structuredClone(state.get(k(x))), set: async (x, v) => { state.set(k(x), structuredClone(v)); } },
    access: { members: { list: async () => [{ principalType: 'user', principalId: 'u1', status: 'active', membershipRole: 'owner' }] } },
    approvals: {
      list: async () => approvals.filter(a => a.status === 'pending'),
      get: async id => approvals.find(a => a.id === id) || null,
      decide: async (id, input) => { decided.push({ id, ...input }); const a = approvals.find(x => x.id === id); a.status = 'approved'; return { approval: a, applied: true }; },
    },
    issues: { list: async () => [], listInteractions: async () => [] },
  };
  await plugin.definition.setup(ctx);
  assert.deepEqual(Object.keys(handlers).sort(), ['approval.created', 'approval.decided', 'issue.comment.created', 'issue.created', 'plugin.*', 'plugin.aioffice.library.library-bridge-result', 'plugin.aioffice.tasks.tasks-bridge-result']);
  // コメントの出来事は、話の受け手の後に通知の報告の受け手を別に登録する（片方の失敗がもう片方を止めない）
  assert.equal(registered['issue.comment.created'].length, 2);
  assert.deepEqual(Object.keys(tools),['mobile_chat_file']);
  assert.ok((await tools.mobile_chat_file.fn({messageId:'no',fileId:'none'},{companyId:CO,agentId:'other',runId:'r'})).error);
  assert.deepEqual(Object.keys(actions).sort(), ['keys.request', 'keys.revokeAll', 'keys.status', 'link.confirm', 'link.list', 'link.pending', 'link.remove', 'link.role', 'link.start', 'link.status']);
  // 判断の key の操作は、画面から送る値の人でなく本体のログインで決まる人（actor）で動く。hostUrl が無い会社では依頼を作らない
  assert.deepEqual(await actions['keys.request']({ userId: 'u1' }, { companyId: CO, actor: { type: 'agent', agentId: 'g1' } }), { ok: false, reason: 'not-configured' });
  assert.deepEqual(await actions['keys.status']({ userId: 'u1' }, { companyId: CO, actor: { type: 'agent' } }), { state: 'none' });
  // 結びつけ済みの人を状態に置く
  await ctx.state.set({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'bindings' }, { b1: { userId: 'u1', status: 'active', email: null, createdAt: '2026-11-10T00:00:00Z' } });
  await handlers['approval.created']({ companyId: CO });
  assert.deepEqual(srv.s.puts.map(p => [p.bid, p.cid, p.push]), [['b1', 'approval:co1:a1', false]]);
  const version = srv.s.puts[0].version;
  srv.s.actions.push({ id: 'act1', cardId: 'approval:co1:a1', bindingId: 'b1', actionId: 'approve', version, values: {}, pressedAt: new Date().toISOString() });
  // 定期の処理は API の口 /v1/tick（会社ごと・what=poll|sync）。外の cron が呼ぶ
  const tickApi = what => plugin.definition.onApiRequest({ routeKey: 'tick', companyId: CO, query: { what }, params: {}, body: null, actor: { actorType: 'user', actorId: 'board' } });
  assert.deepEqual((await tickApi('poll')).body.what, 'poll');
  assert.deepEqual(srv.s.results.get('act1'), { ok: true });
  assert.deepEqual(decided, [{ id: 'a1', action: 'approve', actorUserId: 'u1', decisionNote: null }]);
  assert.deepEqual(srv.s.deletes, [{ bid: 'b1', cid: 'approval:co1:a1' }]);
  assert.equal((await tickApi('sync')).status, 200);
  assert.equal((await tickApi('nope')).status, 400);
  const checkPush = userId => plugin.definition.onApiRequest({
    routeKey: 'tick', companyId: CO, query: { what: 'decision-push' },
    actor: { actorType: 'user', userId }, body: { owner: 'u1', ids: ['d1', 'd2', 'd3'] },
  });
  const key = 'company|' + CO + '|mobile|sent';
  const before = state.get(key);
  state.set(key, {
    ['decision:' + CO + ':d1']: { recipients: { b1: 'v' }, pushedTo: ['b1'] },
    ['decision:' + CO + ':d2']: { recipients: { b1: 'v' } },
  });
  assert.deepEqual((await checkPush('u1')).body.ids, ['d1']);
  assert.deepEqual((await checkPush('u1')).body.pending, []);
  state.set('company|' + CO + '|mobile|decisionKeys', { u1: { key: 'demo' } });
  assert.deepEqual((await checkPush('u1')).body.pending, ['d3']);
  state.set('company|' + CO + '|mobile|decisionKeys', {});
  assert.equal((await checkPush('u2')).status, 403);
  assert.equal((await checkPush(undefined)).status, 403);
  state.set(key, before);
  assert.equal(srv.s.puts.length, 1);
  assert.ok(!logs.join('\n').includes(KEY));
});

test('worker: 外の質問の口は plugin.* の出来事から、設定にある出どころの一覧だけを覚える（出どころの id は本体の付けた名前から取る）', async () => {
  const state = new Map();
  const k = x => `${x.scopeKind}|${x.scopeId}|${x.namespace}|${x.stateKey}`;
  const handlers = {};
  const ctx = {
    config: { get: async () => ({ outsideQuestions: { sources: { 'example.src': { companyId: CO, members: ['u1'] } } } }) },
    secrets: { resolve: async () => KEY }, http: { fetch: (u, i) => fetch(u, i) },
    events: { on: (ev, fn) => { handlers[ev] = fn; }, emit: async () => {} },
    data: { register: () => {} }, actions: { register: () => {} }, logger: { warn: () => {}, info: () => {} },
    state: { get: async x => structuredClone(state.get(k(x))), set: async (x, v) => { state.set(k(x), structuredClone(v)); } },
  };
  await plugin.definition.setup(ctx);
  const snapOf = () => state.get(`company|${CO}|mobile|oqSnap`) || {};
  const items = [{ id: 'q1', title: 't', question: 'q?', options: [{ id: 'a', label: 'A' }] }];
  // ほかの plugin が example.src を名乗る（actorId が違う）・設定に無い出どころ・会社の無い出来事は覚えない
  await handlers['plugin.*']({ eventType: 'plugin.example.src.questions', actorType: 'plugin', actorId: 'other.plugin', companyId: CO, payload: { v: 1, items } });
  await handlers['plugin.*']({ eventType: 'plugin.other.plugin.questions', actorType: 'plugin', actorId: 'other.plugin', companyId: CO, payload: { v: 1, items } });
  await handlers['plugin.*']({ eventType: 'plugin.example.src.questions', actorType: 'plugin', actorId: 'example.src', payload: { v: 1, items } });
  assert.deepEqual(snapOf(), {});
  await handlers['plugin.*']({ eventType: 'plugin.example.src.questions', actorType: 'plugin', actorId: 'example.src', companyId: CO, payload: { v: 1, items } });
  assert.deepEqual(Object.keys(snapOf()), ['example.src']);
  assert.deepEqual(snapOf()['example.src'].items.map(x => x.id), ['q1']);
});

test('worker: hostUrl は https だけを受ける', () => {
  assert.equal(validateConfig({ hostUrl: 'https://paperclip.example.com' }).ok, true);
  assert.equal(validateConfig({}).ok, true);
  assert.equal(validateConfig({ hostUrl: 'http://paperclip.example.com' }).ok, false);
  assert.equal(validateConfig({ hostUrl: 'not a url' }).ok, false);
});

test('manifest: 本体の形に合い、結びつけの画面の route はお知らせの URL と同じ', async () => {
  const { pluginManifestV1Schema } = await import('@paperclipai/shared');
  const manifest = (await import('../plugins/mobile/src/manifest.mjs')).default;
  const { UI_SLOTS, UI_APPROVED } = await import('../plugins/mobile/src/manifest.mjs');
  const r = pluginManifestV1Schema.safeParse(manifest);
  assert.equal(r.success, true, r.success ? '' : JSON.stringify(r.error.issues));
  // 画面を出した形（mock が承認された後）も本体の形に合う
  const withUi = { ...manifest, capabilities: [...manifest.capabilities, 'ui.page.register', 'ui.sidebar.register'], entrypoints: { ...manifest.entrypoints, ui: './dist/ui' }, ui: { slots: UI_SLOTS } };
  const r2 = pluginManifestV1Schema.safeParse(withUi);
  assert.equal(r2.success, true, r2.success ? '' : JSON.stringify(r2.error.issues));
  // mock は承認済み（docs/mocks/README.md の索引）なので、画面を本体に出す
  assert.equal(UI_APPROVED, true);
  assert.deepEqual(manifest.ui, { slots: UI_SLOTS });
  assert.equal(manifest.entrypoints.ui, './dist/ui');
  assert.ok(manifest.capabilities.includes('ui.page.register') && manifest.capabilities.includes('ui.sidebar.register'));
  const { PAGE_ROUTE } = await import('../plugins/mobile/src/worker.mjs');
  assert.equal(UI_SLOTS.find(x => x.type === 'page').routePath, PAGE_ROUTE);
  const ui = await import('node:fs').then(fs => fs.readFileSync(new URL('../plugins/mobile/src/ui.mjs', import.meta.url), 'utf8'));
  assert.match(ui, new RegExp(`PAGE_ROUTE = '${PAGE_ROUTE}'`));
  for (const s of UI_SLOTS) assert.match(ui, new RegExp(`export function ${s.exportName}\\b`));
});

test('worker: 工程の口 /v1/work-plans は、本体の認証で決まる人だけに答え、query や本文の人を使わない', async () => {
  const manifest = (await import('../plugins/mobile/src/manifest.mjs')).default;
  const route = manifest.apiRoutes.find(r => r.routeKey === 'work-plans');
  assert.deepEqual([route.method, route.path, route.auth, route.companyResolution], ['GET', '/v1/work-plans', 'board', { from: 'query', key: 'companyId' }]);
  const rows = [{ bindingId: 'b1', userId: 'u1', mirror: true, plan: { mode: 'flow', steps: [{ title: 'step', done: false }] }, work: { key: 'issue:p', issueId: 'p', title: 'hidden title', state: 'todo', updatedAt: '2026-12-20T00:00:00.000Z' } }];
  const writes = [];
  const ctx = {
    config: { get: async () => ({}) }, secrets: { resolve: async () => KEY }, http: { fetch: (u, i) => fetch(u, i) },
    events: { on: () => {}, emit: async () => {} }, data: { register: () => {} }, actions: { register: () => {} }, logger: { warn: () => {}, info: () => {} },
    state: { get: async x => (x.stateKey === 'linkedWork' && x.scopeId === CO ? structuredClone(rows) : undefined), set: async x => { writes.push(x.stateKey); } },
  };
  await plugin.definition.setup(ctx);
  const ask = (actor, companyId = CO) => plugin.definition.onApiRequest({ routeKey: 'work-plans', method: 'GET', companyId, query: { companyId, userId: 'u1' }, params: {}, body: { userId: 'u1' }, actor });
  // 起動の直後は、本人にも「まだ確かめられない」とだけ答える
  assert.deepEqual(await ask({ actorType: 'user', actorId: 'u1', userId: 'u1' }), { status: 200, body: { v: 1, ready: false, plans: [] } });
  assert.deepEqual((await ask({ actorType: 'user', actorId: 'u2', userId: 'u2' })).body, { v: 1, ready: true, plans: [] });
  assert.deepEqual((await ask({ actorType: 'user', actorId: 'u1', userId: 'u1' }, 'co2')).body, { v: 1, ready: true, plans: [] });
  for (const actor of [undefined, { actorType: 'user', actorId: 'u1' }, { actorType: 'user', actorId: 'u1', userId: '' }, { actorType: 'agent', actorId: 'g1', agentId: 'g1', userId: 'u1' }]) {
    const r = await ask(actor);
    assert.equal(r.status, 403);
    assert.ok(!('plans' in r.body));
  }
  assert.deepEqual(writes, []);
});
