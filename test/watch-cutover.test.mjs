// 見張りを実際の本体で動かすための試験。本体の制限（秘密を解く回数・判断の一覧の件数・口の応答の時間・入口の認証）と、記録の引き渡し。
// Tier A: どれか 1 つでも外れると、見張りが止まるか、同じ課題を二重に扱う
import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { register } from '../plugins/watch/src/jobs.mjs';
import manifest from '../plugins/watch/src/manifest.mjs';
import { ROUTES } from '../plugins/owner-gate.mjs';

const invocation = new AsyncLocalStorage();
const ref = secretId => ({ type: 'secret_ref', secretId });
const NOW = Date.parse('2026-12-23T02:00:00Z');

// 本体の形をまねる: 呼び出しの印が切れた後の要求は断る・秘密は会社ごとに 1 分 30 回まで
function host({ respond = () => [], jobs = ['external-done'], delay = 0, extra = {} } = {}) {
  const data = new Map(), calls = [], handlers = new Map(), resolved = [];
  const check = () => { if (invocation.getStore()?.ended) throw Error('expired invocation scope'); };
  const cfg = { ownerUserIds: ['person'], companies: {} };
  for (const id of ['red', 'blue']) cfg.companies[id] = { owner: 'owner', ownerUserId: 'person', apiUrl: 'https://office.example.test/api', apiSecretRef: ref('key'), jobs, mode: 'active', since: '2026-12-01T00:00:00Z', ...extra };
  const ctx = {
    config: { get: async () => { check(); return cfg; } },
    jobs: { register: (k, fn) => handlers.set(k, fn) },
    state: { get: async k => { check(); return structuredClone(data.get(JSON.stringify(k))) ?? null; }, set: async (k, v) => { check(); data.set(JSON.stringify(k), structuredClone(v)); } },
    secrets: { resolve: async r => { check(); resolved.push(r.secretId); if (resolved.length > 30) throw Error('Rate limit exceeded for secret resolution'); return 'value-' + r.secretId; } },
    http: { fetch: async (url, init) => {
      check();
      if (delay) await new Promise(r => setTimeout(r, delay));
      const u = new URL(url);
      calls.push({ method: init.method, path: u.pathname, url, headers: init.headers, body: init.body });
      const out = respond(u, init);
      return out instanceof Response ? out : Response.json(out);
    } },
    logger: { info() {}, warn() {} },
  };
  const handle = register(ctx, () => NOW, { replyMs: 40 });
  // 本体の口: 応答を返した時に印を切る
  const call = async (companyId, routeKey = 'tick', body = null, userId = 'person') => {
    const scope = {};
    try { return await invocation.run(scope, () => handle({ companyId, actor: { userId }, routeKey, body })); } finally { scope.ended = true; }
  };
  const due = key => handlers.get(key)({ scheduledAt: new Date(NOW).toISOString() });
  const stateOf = (co, key) => data.get(JSON.stringify({ scopeKind: 'company', scopeId: co, stateKey: 'watch:' + key }));
  return { call, due, calls, resolved, data, cfg, stateOf };
}
const settle = async (h, co) => { for (let i = 0; i < 200; i++) { const r = await h.call(co); if (r.status !== 202) return r; await new Promise(r2 => setTimeout(r2, 10)); } throw Error('did not finish'); };
const issues = n => Array.from({ length: n }, (_, i) => ({ id: 'i' + i, companyId: 'red', identifier: 'T-' + i, status: 'done', title: '送信の承認', updatedAt: '2026-12-22T00:00:00Z', completedAt: '2026-12-22T00:00:00Z', assigneeAgentId: 'a' }));

test('秘密は回ごとに解き直さない（本体は 1 分 30 回で断る）', async () => {
  const rows = issues(60);
  const h = host({ jobs: ['send-proof'], respond: u => (u.pathname.endsWith('/issues') ? rows : []) });
  await h.due('send-proof');
  const r = await settle(h, 'red');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(h.calls.length > 60, String(h.calls.length));
  assert.equal(h.resolved.length, 1);
});

test('鍵を断られたら、次は解き直す', async () => {
  let deny = true;
  const h = host({ respond: () => (deny ? new Response('{}', { status: 401 }) : []) });
  await h.due('external-done');
  assert.equal((await settle(h, 'red')).status, 502);
  deny = false;
  const before = h.resolved.length;
  assert.equal((await settle(h, 'red')).status, 200);
  assert.equal(h.resolved.length, before + 1);
});

test('入口の認証の header を設定の秘密から付け、送り元の名前も付ける。鍵の header は上書きさせない', async () => {
  const h = host({ extra: { apiHeaders: { 'X-Entry-Id': ref('entry') } } });
  await h.due('external-done');
  assert.equal((await settle(h, 'red')).status, 200);
  assert.ok(h.calls.every(c => c.headers['X-Entry-Id'] === 'value-entry' && c.headers.Authorization === 'Bearer value-key' && c.headers['User-Agent']));
  const bad = host({ extra: { apiHeaders: { Authorization: ref('entry') } } });
  await bad.due('external-done');
  assert.equal((await settle(bad, 'red')).status, 502);
  assert.equal(bad.calls.length, 0);
});

test('外の窓口へは入口の header を送らない', async () => {
  const h = host({ extra: { apiHeaders: { 'X-Entry-Id': ref('entry') }, githubUrl: 'https://git.example.test', githubSecretRef: ref('git') } });
  await h.due('external-done');
  await settle(h, 'red');
  const out = h.calls.filter(c => c.url.startsWith('https://git.example.test'));
  assert.ok(out.length && out.every(c => c.headers['X-Entry-Id'] === undefined));
});

test('終わった判断は本体が返す新しい 100 件で進む。開いた判断が 100 件で欠けうる時は止める', async () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ id: 'd' + i, companyId: 'red', status: 'decided' }));
  const past = host({ respond: u => (u.searchParams.get('status') === 'decided' && u.pathname.endsWith('/decisions') ? many : []) });
  await past.due('external-done');
  assert.equal((await settle(past, 'red')).status, 200);
  const open = host({ respond: u => (u.searchParams.get('status') === 'open' && u.pathname.endsWith('/decisions') ? many : []) });
  await open.due('external-done');
  assert.equal((await settle(open, 'red')).status, 502);
});

test('口の応答の時間より長い回は 202 で返し、呼び出しが終わった後も最後まで動いて記録を残す', async () => {
  const h = host({ delay: 15 });
  await h.due('external-done');
  const first = await h.call('red');
  assert.equal(first.status, 202);
  assert.equal(first.body.running, true);
  assert.equal((await h.call('red', 'state-get')).status, 409, '動いている間は記録を渡さない');
  const r = await settle(h, 'red');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(h.stateOf('red', 'external-done').completedSlot, NOW);
  assert.equal(h.calls.filter(c => c.path.endsWith('/agents')).length, 1, '呼び直しで二重に動かさない');
});

test('最後まで進んだ回は、一部の失敗があっても 1 度だけ知らせ、同じ予定の回をやり直さない', async () => {
  const rows = issues(3);
  const h = host({ jobs: ['send-proof'], respond: u => (u.pathname.endsWith('/issues') ? rows : u.pathname === '/api/issues/i1/comments' ? new Response('{}', { status: 500 }) : []) });
  await h.due('send-proof');
  assert.equal((await settle(h, 'red')).status, 502);
  assert.match(h.stateOf('red', 'send-proof').heartbeat.lastError.code, /^partial:/);
  const n = h.calls.length;
  assert.equal((await settle(h, 'red')).status, 200);
  assert.equal(h.calls.length, n);
});

test('担当への頼みの「持ち主がやること」は会社の持ち主の名前で書く（JSON を壊さない）', async () => {
  const issue = { id: 'i1', companyId: 'red', identifier: 'T-1', title: '記事の登録', status: 'blocked', priority: 'critical', assigneeAgentId: 'a', updatedAt: '2026-12-22T00:00:00Z', createdAt: '2026-12-20T00:00:00Z', description: '期限: 2026-12-22 16:00\n本文' };
  const respond = u => {
    if (u.pathname.endsWith('/agents')) return [{ id: 'a', companyId: 'red', status: 'idle', name: '担当' }];
    if (u.pathname.endsWith('/issues') && u.searchParams.get('status') === 'blocked') return [issue];
    if (u.pathname === '/api/issues/i1') return issue;
    return [];
  };
  const h = host({ respond, jobs: ['deadline'], extra: { owner: '山"田$&' } });
  await h.due('deadline');
  await settle(h, 'red');
  const sent = h.calls.filter(c => c.method !== 'GET' && c.body).map(c => c.body).join('\n');
  assert.ok(sent.includes(JSON.stringify('山"田$&がやること: なし').slice(1, -1)), sent);
  for (const c of h.calls) if (c.body) JSON.parse(c.body);
  assert.ok(!sent.includes('持ち主がやること'));
});

test('誰も受け取らなかった回の失敗は、次の呼び出しで返す', async () => {
  const h = host({ delay: 15, respond: () => new Response('{}', { status: 500 }) , extra: { jobs: ['deadline', 'send-proof', 'external-done'] } });
  for (const k of ['deadline', 'send-proof', 'external-done']) await h.due(k);
  assert.equal((await h.call('red')).status, 202);
  await new Promise(r => setTimeout(r, 300));
  const r = await h.call('red');
  assert.equal(r.status, 502);
  assert.equal(r.body.failed.length, 3);
});

test('記録の引き渡し: 持ち主だけ・止めている処理だけ・上書きは明示・当日の消費は大きい方', async () => {
  assert.deepEqual(ROUTES['aioffice.watch'].owner.toSorted(), manifest.apiRoutes.map(r => r.routeKey).toSorted());
  const h = host({ jobs: [] });
  const body = { job: 'external-done', snapshot: { state: { notified: { x: { at: '2026-12-22T00:00:00Z' } } } }, day: '2026-12-23', used: { recheck: 8 } };
  assert.equal((await h.call('red', 'state-set', body, 'other')).status, 403);
  assert.equal((await h.call('red', 'state-set', body)).status, 200);
  assert.equal((await h.call('red', 'state-set', body)).status, 409, '記録があれば上書きしない');
  assert.equal((await h.call('red', 'state-set', { ...body, used: { recheck: 5 }, replace: true })).status, 200);
  assert.equal((await h.call('blue', 'state-set', { ...body, used: { recheck: 8 } })).status, 200);
  const got = await h.call('red', 'state-get');
  assert.deepEqual(got.body.states['external-done'].state.notified, body.snapshot.state.notified);
  assert.deepEqual(got.body.quota['external-done'], { day: '2026-12-23', used: { recheck: 8 } });
  assert.deepEqual(got.body.active, []);
  h.cfg.companies.red.jobs = ['external-done'];
  assert.equal((await h.call('red', 'state-set', { ...body, replace: true })).status, 409, '動いている処理の記録は替えない');
  for (const bad of [{}, { ...body, job: 'nope' }, { ...body, snapshot: { other: 1 } }, { ...body, snapshot: null }, { ...body, used: { recheck: -1 } }, { ...body, used: { nope: 1 } }, { ...body, day: 'x' }]) {
    h.cfg.companies.red.jobs = [];
    assert.equal((await h.call('red', 'state-set', { ...bad, replace: true })).status, 400, JSON.stringify(bad));
  }
});

test('引き渡した当日の消費は、動き始めた後の上限に効く', async () => {
  const rows = Array.from({ length: 4 }, (_, n) => ({ id: 'red' + n, companyId: 'red', status: 'blocked', identifier: 'T-' + n, assigneeAgentId: 'a', updatedAt: '2025-01-01T00:00:00Z' }));
  const respond = u => {
    if (u.pathname.endsWith('/agents')) return [{ id: 'a', companyId: 'red', status: 'idle' }];
    if (u.pathname.endsWith('/issues') && u.searchParams.get('status') === 'blocked') return rows;
    if (u.pathname.endsWith('/decisions') && u.searchParams.get('status') === 'decided') return rows.map(r => ({ id: r.id + 'c', status: 'decided', originIssueId: r.id, chosenOptionId: 'yes', decidedAt: '2025-01-01T00:00:00Z' }));
    return u.pathname.endsWith('/wakeup') ? { id: 'run' } : [];
  };
  const wakes = async used => {
    const h = host({ respond, jobs: [] });
    assert.equal((await h.call('red', 'state-set', { job: 'external-done', snapshot: { state: {} }, day: '2026-12-23', used })).status, 200);
    h.cfg.companies.red.jobs = ['external-done'];
    await h.due('external-done');
    assert.equal((await settle(h, 'red')).status, 200);
    return h.calls.filter(c => c.path.endsWith('/wakeup')).length;
  };
  assert.equal(await wakes({}), 3);
  assert.equal(await wakes({ wake: 9 }), 1);
  assert.equal(await wakes({ wake: 10 }), 0);
});

test('ほかの仕組みが起こした時刻を受け取り、その直後は期限の見張りが起こさない', async () => {
  const issue = { id: 'i1', companyId: 'red', identifier: 'T-1', title: '返信', status: 'blocked', priority: 'critical', assigneeAgentId: 'a', updatedAt: '2026-12-22T00:00:00Z', createdAt: '2026-12-22T00:00:00Z', description: '期限: 2026-12-23 16:00\n本文' };
  const respond = u => {
    if (u.pathname.endsWith('/agents')) return [{ id: 'a', companyId: 'red', status: 'idle', name: '担当' }];
    if (u.pathname.endsWith('/issues') && u.searchParams.get('status') === 'blocked') return [issue];
    return u.pathname.endsWith('/wakeup') ? { id: 'run' } : [];
  };
  const wakes = async body => {
    const h = host({ respond, jobs: ['deadline'] });
    await h.due('deadline');
    const r = await h.call('red', 'tick', body);
    assert.ok([200, 202].includes(r.status), JSON.stringify(r.body));
    assert.equal((await settle(h, 'red')).status, 200);
    return h.calls.filter(c => c.path.endsWith('/wakeup')).length;
  };
  assert.equal(await wakes(null), 1);
  assert.equal(await wakes({ woke: { i1: { at: NOW - 60000 } } }), 0);
});
