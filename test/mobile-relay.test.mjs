// mobile plugin の「通知 API へ送る・押された操作を反映する」（plugins/mobile/src/relay.mjs）。
// 試験用の通知 API（この test の中で立てる node の http server）を相手に確かめる。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createNotifyClient, NOTIFY_API } from '../plugins/mobile/src/notify-client.mjs';
import { createDecisionsClient, DECISION_PATHS } from '../plugins/mobile/src/decisions-client.mjs';
import { hostWindow } from './host-list-window.mjs';
import { createRelay, cardVersion, ACTION_TTL_MS, companyOfCardKey, cardKeyOf, kindOfCardKey, stoppedRows } from '../plugins/mobile/src/relay.mjs';

const KEY = 'project-key-for-test-0123456789';
const CO = 'co1';

// ---- 試験用の通知 API と本体の decisions の口 ----
function startServer() {
  const s = { cards: new Map(), puts: [], deletes: [], actions: [], results: new Map(), bindings: new Map(), requests: [], decisions: [], decided: [], dismissed: [], responded: [], moved: [], onMove: null, verdicted: [], onVerdicts: null, userKeys: new Map(), nextBinding: 1 };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const json = body ? JSON.parse(body) : null;
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    s.requests.push(`${req.method} ${p}`);
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
    const auth = (req.headers.authorization || '').replace(/^Bearer /, '');
    // 本体の decisions の口（board API key の持ち主で答える）
    if (p.startsWith('/api/companies/') || p.startsWith('/api/decisions/') || p.startsWith('/api/issues/')) {
      const user = s.userKeys.get(auth);
      if (!user) return send(401, { error: 'unauthorized' });
      let m;
      if (req.method === 'GET' && (m = p.match(/^\/api\/companies\/([^/]+)\/decisions$/))) return send(200, s.decisions.filter(d => d.status === url.searchParams.get('status')));
      if (req.method === 'POST' && (m = p.match(/^\/api\/decisions\/([^/]+)\/decide$/))) {
        const d = s.decisions.find(x => x.id === decodeURIComponent(m[1]));
        if (!d || d.status !== 'open') return send(409, { error: 'not open' });
        d.status = 'decided'; s.decided.push({ id: d.id, user, ...json });
        return send(200, { ok: true });
      }
      if (req.method === 'PATCH' && (m = p.match(/^\/api\/issues\/([^/]+)$/))) {
        s.moved.push({ issueId: decodeURIComponent(m[1]), user, ...json });
        const st = s.onMove ? s.onMove(decodeURIComponent(m[1]), json) : 200;
        return send(st, st === 200 ? { id: decodeURIComponent(m[1]), status: json.status } : { error: 'refused' });
      }
      if (req.method === 'POST' && (m = p.match(/^\/api\/issues\/([^/]+)\/interactions\/([^/]+)\/respond$/))) {
        s.responded.push({ issueId: decodeURIComponent(m[1]), id: decodeURIComponent(m[2]), user, ...json });
        return send(200, { ok: true });
      }
      if (req.method === 'POST' && (m = p.match(/^\/api\/issues\/([^/]+)\/interactions\/([^/]+)\/verdicts$/))) {
        const rec = { issueId: decodeURIComponent(m[1]), id: decodeURIComponent(m[2]), user, ...json };
        s.verdicted.push(rec);
        const st = s.onVerdicts ? s.onVerdicts(rec) : 200;
        return send(st, st === 200 ? { id: rec.id } : { error: 'refused' });
      }
      if (req.method === 'POST' && (m = p.match(/^\/api\/decisions\/([^/]+)\/dismiss$/))) {
        const d = s.decisions.find(x => x.id === decodeURIComponent(m[1]));
        if (!d || d.status !== 'open') return send(409, { error: 'not open' });
        d.status = 'decided'; s.dismissed.push({ id: d.id, user, ...json });
        return send(200, { ok: true });
      }
      return send(404, {});
    }
    if (auth !== KEY) return send(401, { error: 'unauthorized' });
    if (req.method==='PUT' && p.includes('/resolved-cards/')) {
      if (s.rejectPath && p.endsWith(s.rejectPath)) return send(400,{});
      if (s.failHistory) return send(503,{});
      (s.history??=[]).push({path:decodeURIComponent(p),...json});
      return send(200,{ok:true});
    }
    let m;
    if ((m = p.match(/^\/api\/v1\/plugin\/bindings\/([^/]+)\/cards\/([^/]+)$/))) {
      const [bid, cid] = [decodeURIComponent(m[1]), decodeURIComponent(m[2])];
      // 本物の通知 API と同じく、id の頭が 3 つの種類でなければ断る（ELN Platform の notify の parseMobileCardId）
      if (!/^(approval|interaction|decision):.+/.test(cid)) return send(400, { code: 'invalid-card-id' });
      if (s.bindings.get(bid)?.state !== 'active') return send(404, { code: 'binding-inactive' });
      if (req.method === 'PUT') { s.cards.set(`${bid}|${cid}`, json); s.puts.push({ bid, cid, push: json.push, version: json.version }); return send(200, { ok: true }); }
      if (req.method === 'DELETE') { s.cards.delete(`${bid}|${cid}`); s.deletes.push({ bid, cid }); return send(200, { ok: true }); }
    }
    if (req.method === 'GET' && p === '/api/v1/plugin/actions') return send(200, { actions: s.actions.filter(a => !s.results.has(a.id)) });
    if (req.method === 'POST' && (m = p.match(/^\/api\/v1\/plugin\/actions\/([^/]+)\/result$/))) { s.results.set(decodeURIComponent(m[1]), json); return send(200, { ok: true }); }
    if (req.method === 'POST' && p === '/api/v1/plugin/bindings') { const id = `b${s.nextBinding++}`; s.bindings.set(id, { state: 'waiting' }); return send(200, { bindingId: id, code: 'c'.repeat(32), expiresAt: null }); }
    if ((m = p.match(/^\/api\/v1\/plugin\/bindings\/([^/]+)(\/confirm)?$/))) {
      const b = s.bindings.get(decodeURIComponent(m[1]));
      if (!b) return send(404, {});
      if (req.method === 'GET') return send(200, b);
      if (req.method === 'POST' && m[2]) { b.state = json.accept ? 'active' : 'rejected'; return send(200, { state: b.state }); }
      if (req.method === 'DELETE') { b.state = 'revoked'; return send(200, { ok: true }); }
    }
    send(404, {});
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ s, server, url: `http://127.0.0.1:${server.address().port}` })));
}

// ---- 本体の代わり（SDK の ctx の必要な所だけ） ----
function fakeCtx() {
  const state = new Map();
  const k = x => `${x.scopeKind}|${x.scopeId}|${x.namespace}|${x.stateKey}`;
  const h = { approvals: [], interactions: [], issues: [{ id: 'is1', status: 'in_progress' }], members: [], decideCalls: [], respondCalls: [], logs: [], decideThrows: false, comments: {}, written: [], wakes: [], agents: [{ id: 'g1', name: '事務担当' }], company: { id: CO, name: '見本の会社' } };
  const ctx = {
    // 本体と同じく、値に null・undefined は書けない（2026-11-25 実物で止まりの状態に null を書いて sync が落ちた）
    state: { get: async x => structuredClone(state.get(k(x))), set: async (x, v) => { if (v == null) throw new Error('state value must not be null'); state.set(k(x), structuredClone(v)); } },
    logger: { warn: (m, meta) => h.logs.push(JSON.stringify([m, meta])), info: (m, meta) => h.logs.push(JSON.stringify([m, meta])) },
    access: { members: { list: async () => h.members } },
    companies: { get: async () => h.company },
    agents: { list: async () => h.agents },
    approvals: {
      list: async () => h.approvals.filter(a => a.status === 'pending'),
      get: async id => h.approvals.find(a => a.id === id) || null,
      decide: async (id, input) => { if (h.decideThrows) throw new Error('forbidden'); h.decideCalls.push({ id, ...input }); const a = h.approvals.find(x => x.id === id); a.status = input.action === 'approve' ? 'approved' : 'rejected'; return { approval: a, applied: true }; },
    },
    issues: {
      list: async ({ status, originId }) => originId ? h.issues.filter(i => i.originId === originId) : h.issues.filter(i => i.status === status).map(i => (typeof i.description === 'string' && i.description.length > 1200 ? { ...i, description: i.description.slice(0, 1200) } : i)),
      get: async id => h.issues.find(i => i.id === id) || null,
      listInteractions: async issueId => h.interactions.filter(i => i.issueId === issueId),
      listComments: async issueId => h.comments[issueId] || [],
      createComment: async (issueId, body, _co, opts) => { h.written.push({ issueId, body, ...opts }); return { id: `c${h.written.length}` }; },
      requestWakeup: async (issueId, _co, opts) => { h.wakes.push({ issueId, ...opts }); return { queued: true }; },
      create: async input => { (h.created ||= []).push(input); return { id: `n${h.created.length}`, identifier: `T-N${h.created.length}` }; },
      respondInteraction: async (issueId, id, input) => { h.respondCalls.push({ issueId, id, ...input }); const i = h.interactions.find(x => x.id === id); i.status = input.action === 'accept' ? 'accepted' : 'rejected'; return { interaction: i, applied: true }; },
    },
  };
  return { ctx, h };
}

const member = userId => ({ principalType: 'user', principalId: userId, status: 'active', membershipRole: 'operator' });
const approval = (id, title = '返信の承認', extra = {}) => ({ id, companyId: CO, type: 'request_board_approval', status: 'pending', payload: { title, summary: 's', replyBody: '本文' }, createdAt: '2026-11-10T00:00:00Z', requestedByAgentId: 'g1', ...extra });

let srv, ctx, h, relay, clock;
async function bind(userId) {
  const r = await relay.bindings.start(CO, userId);
  srv.s.bindings.get(r.bindingId).state = 'claimed';
  srv.s.bindings.get(r.bindingId).email = `${userId}@example.com`;
  const c = await relay.bindings.confirm(CO, userId, r.bindingId, true);
  assert.equal(c.ok, true);
  return r.bindingId;
}
const sentOf = async () => (await ctx.state.get({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'sent' })) || {};
const press = async (over = {}) => {
  const sent = await sentOf();
  const cardId = over.cardId ?? Object.keys(sent)[0];
  // アプリが返す版は、その人に送った版（送り先ごとに飾りが違う・docs/design/2026-11-22-app-card-ux.md 2.0）
  const r = sent[cardId]?.recipients;
  const version = r && !Array.isArray(r) && over.bindingId && Object.hasOwn(r, over.bindingId) ? r[over.bindingId] : sent[cardId]?.version;
  const a = { id: `act-${srv.s.actions.length + 1}`, cardId, bindingId: over.bindingId, actionId: 'approve', version, values: {}, pressedAt: new Date(clock).toISOString(), ...over };
  srv.s.actions.push(a);
  return a;
};

beforeEach(async () => {
  srv = await startServer();
  ({ ctx, h } = fakeCtx());
  clock = Date.parse('2026-11-11T00:00:00Z');
  const notify = createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY });
  const decisions = createDecisionsClient({ baseUrl: srv.url });
  // 判定の段（出す前の機械の判定）は test/mobile-judge.test.mjs で確かめる。ここの見本は前提の無い短い問いなので、段を外して送りと押しだけを見る
  relay = createRelay({ ctx, notifyFor: async () => notify, decisionsFor: async () => decisions, now: () => clock, judgeCards: false });
  h.members = [member('u1'), member('u2')];
});
afterEach(() => srv.server.close());

test('初めて入れる回は今ある件を受信箱に入れるだけで push しない・その後に出た件は push する', async () => {
  const b1 = await bind('u1');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => [p.bid, p.cid, p.push]), [[b1, 'approval:co1:a1', false]]);
  h.approvals.push(approval('a2', '別の返信'));
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.slice(1).map(p => [p.cid, p.push]), [['approval:co1:a2', true]]);
  // 変わっていない件は送り直さない
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length, 2);
  // 後から結びついた人には、今ある件を push しないで入れる
  const b2 = await bind('u2');
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.slice(2).map(p => [p.bid, p.push]).sort(), [[b2, false], [b2, false]]);
});

test('card は結びつけが有効な人にだけ送る・中身が変わったら push せずに送り直す', async () => {
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length, 0); // 誰も結びついていない
  const b1 = await bind('u1');
  await relay.syncCompany(CO);
  h.approvals[0].payload.summary = '書き換えた';
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => [p.bid, p.push]), [[b1, false], [b1, false]]);
  assert.notEqual(srv.s.puts[0].version, srv.s.puts[1].version);
});

test('片付いた card を消す（web で決まった・取り下げられた）', async () => {
  const b1 = await bind('u1');
  h.approvals.push(approval('a1'), approval('a2', 'two'));
  await relay.syncCompany(CO);
  h.approvals[0].status = 'approved';
  await relay.syncCompany(CO);
  assert.equal(srv.s.deletes.length, 0); // 1 回見えないだけでは消さない
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: 'approval:co1:a1' }]);
  assert.deepEqual(Object.keys(await sentOf()), ['approval:co1:a2']);
});

test('本体が読めなかった回は、その種類の card を消さない', async () => {
  await bind('u1');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  const list = ctx.approvals.list;
  ctx.approvals.list = async () => { throw new Error('down'); };
  await relay.syncCompany(CO);
  ctx.approvals.list = list;
  assert.equal(srv.s.deletes.length, 0);
});

test('片付いていない card が無い間は押された操作を取りに行かない', async () => {
  await bind('u1');
  const r = await relay.pollActions(CO);
  assert.equal(r.polled, false);
  assert.ok(!srv.s.requests.some(x => x.includes('/actions')));
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  assert.equal((await relay.pollActions(CO)).polled, true);
});

test('許可の一覧を満たす操作は押した人の名義で 1 回だけ反映し、済みを返して card を消す', async () => {
  const b1 = await bind('u1');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  const a = await press({ bindingId: b1 });
  const r = await relay.pollActions(CO);
  assert.equal(r.applied, 1);
  assert.deepEqual(h.decideCalls, [{ id: 'a1', action: 'approve', actorUserId: 'u1', decisionNote: null }]);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: 'approval:co1:a1' }]);
  // 通知 API が同じ操作をもう一度返しても、二重に反映しない
  srv.s.results.delete(a.id);
  h.approvals[0].status = 'pending';
  await relay.syncCompany(CO);
  await relay.pollActions(CO);
  assert.equal(h.decideCalls.length, 1);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.equal(srv.s.history.length,1);
  assert.equal(srv.s.puts.length,1);
});

test('許可の一覧のどれかを満たさない操作は反映せず、理由をつけて返す', async () => {
  const b1 = await bind('u1');
  const b2 = await bind('u2');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  const sent = await sentOf();
  const v = sent['approval:co1:a1'].version;
  const cases = [
    // 1: plugin が送っていない card
    [{ cardId: 'approval:co1:zzz', bindingId: b1, version: v }, 'unknown-card'],
    // 2: 結びつけが無い・有効でない
    [{ bindingId: 'b-unknown' }, 'binding-inactive'],
    // 3: 押した時の中身の版が今と違う
    [{ bindingId: b1, version: 'f'.repeat(32) }, 'stale'],
    // 4: card の actions[] に無い操作
    [{ bindingId: b1, actionId: 'delete-everything' }, 'unknown-action'],
    // 5: 押してから 24 時間を過ぎた
    [{ bindingId: b1, pressedAt: new Date(clock - ACTION_TTL_MS - 1000).toISOString() }, 'expired'],
    // 却下は理由が要る
    [{ bindingId: b1, actionId: 'reject' }, 'note-required'],
  ];
  const ids = [];
  for (const [over] of cases) ids.push((await press(over)).id);
  // 結びつけを外した人の操作
  await relay.bindings.remove(CO, 'u2', b2);
  ids.push((await press({ bindingId: b2 })).id);
  await relay.pollActions(CO);
  assert.equal(h.decideCalls.length, 0);
  assert.deepEqual(ids.map(id => srv.s.results.get(id)?.reason), [...cases.map(c => c[1]), 'binding-inactive']);
});

test('見た後で本文が変わった件は反映しない（3）・本体が断ったら反映しない（6）', async () => {
  const b1 = await bind('u1');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  const a = await press({ bindingId: b1 });
  h.approvals[0].payload.replyBody = '差し替えた本文';
  await relay.pollActions(CO);
  assert.equal(srv.s.results.get(a.id).reason, 'stale');
  await relay.syncCompany(CO); // 新しい版を送る
  h.decideThrows = true;
  const a2 = await press({ bindingId: b1 });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a2.id), { ok: false, reason: 'host-refused' });
  assert.equal(h.decideCalls.length, 0);
});

test('会社のメンバーから外れた人は結びつけを失効させ、その人宛ての card を消し、操作も反映しない', async () => {
  const b1 = await bind('u1');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  const a = await press({ bindingId: b1 });
  h.members = [member('u2')];
  await relay.pollActions(CO);
  assert.equal(srv.s.results.get(a.id).reason, 'binding-inactive');
  await relay.syncCompany(CO);
  assert.equal(srv.s.bindings.get(b1).state, 'revoked');
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: 'approval:co1:a1' }]);
});

test('課題ごとの判断カード（確認）を送り、押した人の名義で答える', async () => {
  const b1 = await bind('u1');
  h.interactions.push({ id: 'i1', issueId: 'is1', kind: 'request_confirmation', status: 'pending', title: '公開してよいか', payload: { version: 1, prompt: '公開してよいか', detailsMarkdown: '詳細', rejectRequiresReason: true }, createdAt: '2026-11-10T00:00:00Z' });
  h.interactions.push({ id: 'i2', issueId: 'is1', kind: 'ask_user_questions', status: 'pending', payload: {} });
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => p.cid), ['interaction:co1:i1']);
  const card = srv.s.cards.get(`${b1}|interaction:co1:i1`).card;
  // 確認の 2 つに、共通の「どれでもない」「判断を最新にする」が足される（docs/design/2026-11-22-app-card-ux.md 2.1）
  assert.deepEqual(card.actions.map(x => x.id), ['accept', 'reject', 'aio:none']); // 確認の件に「最新にする」は付けない
  const a = await press({ bindingId: b1, actionId: 'reject', values: { note: '早い' } });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.deepEqual(h.respondCalls, [{ issueId: 'is1', id: 'i1', action: 'reject', actorUserId: 'u1', reason: '早い' }]);
});

test('会社ごとの判断: key がある人の分だけ読んで送り、押した人の key で決める', async () => {
  const b1 = await bind('u1');
  const b2 = await bind('u2');
  srv.s.userKeys.set('key-u1', 'u1');
  srv.s.userKeys.set('key-u2', 'u2');
  srv.s.decisions.push({ id: 'd1', status: 'open', title: '方針', body: '本文', options: [{ id: 'go', label: '進める' }, { id: 'stop', label: '止める' }], inputs: [{ id: 'memo', label: 'メモ' }], createdAt: '2026-11-10T00:00:00Z' });
  // key が無い会社では判断を読まない・送らない
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length, 0);
  assert.ok(!srv.s.requests.some(x => x.includes('/decisions')));
  // u1 だけ key を持つ → u1 にだけ送る（key を承認した時点で open の判断は push しない）
  await relay.decisionKeys.set(CO, 'u1', { key: 'key-u1', expiresAt: '2026-12-01T00:00:00Z', grantedAt: new Date(clock).toISOString() });
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => [p.bid, p.cid, p.push]), [[b1, 'decision:co1:d1', false]]);
  // key の無い u2 の操作は宛先でないので反映しない
  const bad = await press({ bindingId: b2, actionId: 'go' });
  // u1 の操作は u1 の key で決める
  const ok = await press({ bindingId: b1, actionId: 'go', values: { inputs: { memo: 'よし', other: 'x' } } });
  await relay.pollActions(CO);
  assert.equal(srv.s.results.get(bad.id).reason, 'not-recipient');
  assert.deepEqual(srv.s.results.get(ok.id), { ok: true });
  assert.deepEqual(srv.s.decided, [{ id: 'd1', user: 'u1', optionId: 'go', inputValues: { memo: 'よし' }, idempotencyKey: ok.id }]);
});

test('新しい判断で鳴らした宛先にだけ、現行版の通知記録を残す', async () => {
  const [bid] = await caseSetup();
  const row = id => ({ id, status: 'open', title: '打合せ', options: [{ id: 'go', label: '進める' }], createdAt: new Date(clock).toISOString() });
  srv.s.decisions.push(row('d1'));
  await relay.syncCompany(CO);
  srv.s.decisions.push(row('d2'));
  await relay.syncCompany(CO);
  await relay.syncCompany(CO);
  const sent = await sentOf();
  assert.equal(sent['decision:co1:d1'].pushedTo, undefined);
  assert.deepEqual(sent['decision:co1:d2'].pushedTo, [bid]);
  srv.s.decisions[1].title = '打合せの日程変更';
  await relay.syncCompany(CO);
  assert.equal((await sentOf())['decision:co1:d2'].pushedTo, undefined);
});

test('会社ごとの判断: key が切れたら card を消し、消す前に押された操作は承認し直しを返す', async () => {
  const b1 = await bind('u1');
  srv.s.userKeys.set('key-u1', 'u1');
  srv.s.decisions.push({ id: 'd1', status: 'open', title: '方針', body: '', options: [{ id: 'go', label: '進める' }], createdAt: '2026-11-10T00:00:00Z' });
  await relay.decisionKeys.set(CO, 'u1', { key: 'key-u1', expiresAt: new Date(clock + 60_000).toISOString() });
  await relay.syncCompany(CO);
  const a = await press({ bindingId: b1, actionId: 'go' });
  clock += 120_000;
  await relay.pollActions(CO);
  assert.equal(srv.s.results.get(a.id).reason, 'key-required');
  assert.equal(srv.s.decided.length, 0);
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: 'decision:co1:d1' }]);
  await withDecisionKey('u1');
  await relay.syncCompany(CO);
  const restored=srv.s.cards.get(b1+'|'+a.cardId);
  assert.equal(restored.push,false);
  assert.notEqual(restored.version,a.version);
  assert.match(restored.card.sections[0].text,/承認/);
  assert.equal(restored.card.sections[0].label,'回答の反映に失敗しました');
  assert.equal(srv.s.decided.length,0);
});

test('鍵失効後に同期が先行しても不受理の操作にだけ再承認後の失敗を付ける',async()=>{
  const b=await bind('u1');
  await withDecisionKey('u1');
  for(const id of ['d1','d2'])srv.s.decisions.push({id,status:'open',title:'方針',body:'',options:[{id:'go',label:'進める'}],createdAt:new Date(clock).toISOString()});
  await relay.syncCompany(CO);
  const a=await press({bindingId:b,cardId:'decision:co1:d1',actionId:'go'});
  await relay.decisionKeys.set(CO,'u1',{key:'key-u1',expiresAt:new Date(clock-1).toISOString()});
  await relay.syncCompany(CO);
  await relay.pollActions(CO);
  assert.equal(srv.s.results.get(a.id).reason,'key-required');
  await withDecisionKey('u1');
  await relay.syncCompany(CO);
  assert.equal(srv.s.cards.get(b+'|'+a.cardId).card.sections[0].label,'回答の反映に失敗しました');
  assert.equal(srv.s.cards.get(b+'|decision:co1:d2').card.failureAt,undefined);
  assert.equal(srv.s.decided.length,0);
});

test('結びつけは code を出した本人だけが確認できる・名乗り出る前は確認できない', async () => {
  const r = await relay.bindings.start(CO, 'u1');
  assert.equal((await relay.bindings.confirm(CO, 'u1', r.bindingId, true)).reason, 'not-claimed:waiting');
  srv.s.bindings.get(r.bindingId).state = 'claimed';
  assert.equal((await relay.bindings.confirm(CO, 'u2', r.bindingId, true)).reason, 'not-issuer');
  assert.equal(srv.s.bindings.get(r.bindingId).state, 'claimed');
  assert.equal((await relay.bindings.confirm(CO, 'u1', r.bindingId, true)).ok, true);
});

test('通知 API のキー・判断の key をログと状態の外に出さない・キーが違えば通知 API は断る', async () => {
  const b1 = await bind('u1');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  const bad = createNotifyClient({ baseUrl: srv.url, getKey: async () => 'wrong' });
  await assert.rejects(bad.pendingActions(), e => e.status === 401 && !String(e.message).includes('wrong'));
  await press({ bindingId: b1, actionId: 'nope' });
  await relay.pollActions(CO);
  assert.ok(!h.logs.join('\n').includes(KEY));
  assert.ok(!JSON.stringify([...srv.s.cards.values()]).includes(KEY));
});

test('口の path は 1 か所の定数にまとめてある・判断の key で呼ぶ口は 判断の 8 つ（読む・決める・閉じる・質問に答える・選んで返す確認を受ける・断る・項目ごとの可否に答える・件を動かす）と、承認の 3 つと、タスクボードを読む 3 つだけ', () => {
  assert.deepEqual(Object.keys(DECISION_PATHS).sort(), ['accept', 'approvalIssues', 'approveApproval', 'decide', 'dismiss', 'issue', 'labels', 'listIssues', 'listOpen', 'moveIssue', 'reject', 'rejectApproval', 'respond', 'verdicts']);
  assert.deepEqual(DECISION_PATHS.accept('is 1', 'q/1'), ['POST', '/api/issues/is%201/interactions/q%2F1/accept']);
  assert.deepEqual(DECISION_PATHS.reject('is 1', 'q/1'), ['POST', '/api/issues/is%201/interactions/q%2F1/reject']);
  // タスクボードを読む口は GET だけ
  for (const k of ['issue', 'labels']) assert.equal(DECISION_PATHS[k]('x')[0], 'GET');
  assert.equal(DECISION_PATHS.listIssues('x', { status: 'todo' })[0], 'GET');
  assert.deepEqual(DECISION_PATHS.moveIssue('is 1'), ['PATCH', '/api/issues/is%201']);
  assert.deepEqual(DECISION_PATHS.respond('is 1', 'q/1'), ['POST', '/api/issues/is%201/interactions/q%2F1/respond']);
  assert.deepEqual(Object.keys(NOTIFY_API).sort(), ['bindingState', 'chatFile', 'chatPending', 'chatSent', 'confirmBinding', 'createBindCode', 'createThread','deleteCard', 'pendingActions', 'pendingRuleRequests', 'postReply', 'putAgents', 'putCard', 'putResolved', 'putIssues', 'putRuleHistory', 'putRules', 'putThreadStatus', 'reportAction', 'reportIssueMove', 'reportRuleRequest', 'revokeBinding', 'listIssueMoves', 'putBindingScreen', 'deleteBindingScreen', 'putBindingScreenDoc', 'deleteBindingScreenDoc', 'pendingScreenActions'].sort());
  assert.equal(cardVersion({ b: 1, a: [2] }), cardVersion({ a: [2], b: 1 }));
});

// ---- レビュー（2026-11-11・P3）で足した test ----

test('中身が変わった card の送り直しが 1 人に失敗したら、その人には次の回に送り直す（送り先ごとの版）', async () => {
  const b1 = await bind('u1');
  const b2 = await bind('u2');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  const v1 = (await sentOf())['approval:co1:a1'].recipients[b1];
  h.approvals[0].payload.summary = '書き換えた';
  // b2 への PUT だけ 1 回失敗させる（500）
  const orig = srv.server.listeners('request')[0];
  let failOnce = true;
  srv.server.removeAllListeners('request');
  srv.server.on('request', (req, res) => {
    if (failOnce && req.method === 'PUT' && req.url.includes(`/bindings/${b2}/cards/`)) { failOnce = false; res.writeHead(500); return res.end(); }
    return orig(req, res);
  });
  await relay.syncCompany(CO);
  const s1 = (await sentOf())['approval:co1:a1'];
  assert.notEqual(s1.recipients[b1], v1);
  assert.equal(s1.recipients[b2], v1); // b2 には古い版のまま
  // b2 が古い版で押した操作は反映しない
  const a = await press({ bindingId: b2, version: v1 });
  await relay.pollActions(CO);
  assert.equal(srv.s.results.get(a.id).reason, 'stale');
  // 次の回に b2 にだけ送り直す
  const before = srv.s.puts.length;
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.slice(before).map(p => [p.bid, p.version]), [[b2, s1.recipients[b1]]]);
  assert.equal((await sentOf())['approval:co1:a1'].recipients[b2], s1.recipients[b1]);
});

test('前の形（recipients が配列）の状態も読める', async () => {
  const b1 = await bind('u1');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  const sent = await sentOf();
  const s = sent['approval:co1:a1'];
  // 前の形には送る版 → 元の版の対応（bases）も無い
  const { bases, ...old } = s;
  sent['approval:co1:a1'] = { ...old, recipients: [b1] };
  await ctx.state.set({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'sent' }, sent);
  const a = await press({ bindingId: b1 });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
});

test('同じ通知 API のキーをほかの会社と使っても、ほかの会社の操作には結果を返さない', async () => {
  const b1 = await bind('u1');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  assert.equal(companyOfCardKey('approval:co1:a1'), 'co1');
  assert.equal(companyOfCardKey('approval:a1'), null);
  const other = await press({ cardId: 'approval:co2:a9', bindingId: 'b-of-co2', version: 'x' });
  const old = await press({ cardId: 'approval:a1', bindingId: b1 }); // 会社の id の無い形
  const mine = await press({ bindingId: b1 });
  const r = await relay.pollActions(CO);
  assert.equal(r.skipped, 2);
  assert.equal(srv.s.results.has(other.id), false);
  assert.equal(srv.s.results.has(old.id), false);
  assert.deepEqual(srv.s.results.get(mine.id), { ok: true });
});

test('課題を読む途中で並びが変わって 1 回見えなくても、card を消さず、次の回に push し直さない', async () => {
  const b1 = await bind('u1');
  await relay.syncCompany(CO); // 入れる回を済ませる
  h.interactions.push({ id: 'i1', issueId: 'is1', kind: 'request_confirmation', status: 'pending', title: '公開してよいか', payload: { version: 1, prompt: '公開してよいか' }, createdAt: '2026-11-10T00:00:00Z' });
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => [p.cid, p.push]), [['interaction:co1:i1', true]]);
  // 1 回だけ取りこぼす
  const list = ctx.issues.list;
  ctx.issues.list = async () => [];
  await relay.syncCompany(CO);
  ctx.issues.list = list;
  assert.equal(srv.s.deletes.length, 0);
  assert.ok((await sentOf())['interaction:co1:i1']);
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length, 1); // 新しい件として push し直さない
  assert.equal(srv.s.deletes.length, 0);
  // 2 回続けて見えなければ片付いたとみなす
  h.interactions[0].status = 'accepted';
  await relay.syncCompany(CO);
  assert.equal(srv.s.deletes.length, 0);
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: 'interaction:co1:i1' }]);
});

test('card がすべて片付いた後も 1 回は取りに行き、片付いた件には「もう決まっている」を返す', async () => {
  const b1 = await bind('u1');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  const a = await press({ bindingId: b1 });
  h.approvals[0].status = 'approved'; // web で決まった
  await relay.syncCompany(CO);
  await relay.syncCompany(CO);
  assert.equal(await relay.hasOpenCards(CO), false);
  const r1 = await relay.pollActions(CO);
  assert.equal(r1.polled, true);
  assert.deepEqual(srv.s.results.get(a.id), { ok: false, reason: 'already-resolved' });
  // その次からは取りに行かない
  assert.equal((await relay.pollActions(CO)).polled, false);
  // 携帯で決めて最後の card が片付いた後も、1 回は取りに行く（同じ card をもう一度押した分）
  h.approvals.push(approval('a2', 'two'));
  await relay.syncCompany(CO);
  const p1 = await press({ bindingId: b1, cardId: 'approval:co1:a2' });
  assert.equal((await relay.pollActions(CO)).applied, 1);
  assert.deepEqual(srv.s.results.get(p1.id), { ok: true });
  const p2 = await press({ bindingId: b1, cardId: 'approval:co1:a2', version: p1.version });
  assert.equal((await relay.pollActions(CO)).polled, true);
  assert.deepEqual(srv.s.results.get(p2.id), { ok: false, reason: 'already-resolved' });
  assert.equal((await relay.pollActions(CO)).polled, false);
});

test('メンバーから外れた人の判断の key を消す', async () => {
  await bind('u1');
  await relay.decisionKeys.set(CO, 'u1', { key: 'key-u1', expiresAt: '2026-12-01T00:00:00Z' });
  await relay.decisionKeys.set(CO, 'u2', { key: 'key-u2', expiresAt: '2026-12-01T00:00:00Z' });
  h.members = [member('u1')];
  await relay.syncCompany(CO);
  const keys = await ctx.state.get({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'decisionKeys' });
  assert.deepEqual(Object.keys(keys), ['u1']);
});

test('判断の key をログ・例外・戻り値・通知 API へ出さない', async () => {
  const b2 = await bind('u2'); // 断られる key の人を先に読む（ログが出る）
  const b1 = await bind('u1');
  srv.s.userKeys.set('key-u1', 'u1');
  srv.s.decisions.push({ id: 'd1', status: 'open', title: '方針', body: '本文', options: [{ id: 'go', label: '進める' }], createdAt: '2026-11-10T00:00:00Z' });
  // u2 の key は本体が断る（読めない key でログが出る）
  await relay.decisionKeys.set(CO, 'u2', { key: 'key-u2-bad', expiresAt: '2026-12-01T00:00:00Z' });
  await relay.decisionKeys.set(CO, 'u1', { key: 'key-u1', expiresAt: '2026-12-01T00:00:00Z' });
  const out = [];
  out.push(await relay.syncCompany(CO));
  out.push(await relay.decisionKeys.has(CO, 'u1'));
  out.push(await relay.bindings.list(CO, 'u1'));
  await press({ bindingId: b1, actionId: 'go', cardId: 'decision:co1:d1' });
  await press({ bindingId: b2, actionId: 'go', cardId: 'decision:co1:d1' });
  out.push(await relay.pollActions(CO));
  out.push(await relay.bindings.remove(CO, 'u2', b2));
  // 例外の文言に key が入らない
  const dc = createDecisionsClient({ baseUrl: srv.url });
  let err;
  await dc.listOpen(CO, 'key-u2-bad').catch(e => { err = e; });
  assert.ok(err && err.status === 401);
  const shown = [JSON.stringify(out), h.logs.join('\n'), String(err.message), JSON.stringify(err), JSON.stringify([...srv.s.cards.values()]), JSON.stringify([...srv.s.results.values()])].join('\n');
  assert.ok(h.logs.some(l => l.includes('decisions could not be read')));
  for (const k of ['key-u1', 'key-u2-bad', KEY]) assert.ok(!shown.includes(k), `${k} が外に出ている`);
  assert.equal(srv.s.decided.length, 1);
});

test('pending: 本人の waiting / claimed だけを新しい順に返す・切れたものは返さず記録も閉じる', async () => {
  const a = await relay.bindings.start(CO, 'u1');
  assert.deepEqual((await relay.bindings.pending(CO, 'u1')).map(p => [p.bindingId, p.state]), [[a.bindingId, 'waiting']]);
  assert.deepEqual(await relay.bindings.pending(CO, 'u2'), []); // 人は actor で決まる
  srv.s.bindings.get(a.bindingId).state = 'claimed'; srv.s.bindings.get(a.bindingId).email = 'x@example.com';
  const [p] = await relay.bindings.pending(CO, 'u1');
  assert.deepEqual([p.state, p.email], ['claimed', 'x@example.com']);
  // 10 分たつと返さない
  clock += 11 * 60_000;
  assert.deepEqual(await relay.bindings.pending(CO, 'u1'), []);
  const rec = (await ctx.state.get({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'bindings' }))[a.bindingId];
  assert.equal(rec.status, 'expired');
});

test('pending: 確認済み（active）・断った結びつけは返さない', async () => {
  await bind('u1');
  assert.deepEqual(await relay.bindings.pending(CO, 'u1'), []);
  const r = await relay.bindings.start(CO, 'u1');
  srv.s.bindings.get(r.bindingId).state = 'claimed';
  await relay.bindings.confirm(CO, 'u1', r.bindingId, false);
  assert.deepEqual(await relay.bindings.pending(CO, 'u1'), []);
});

test('code の出し直しで、古い waiting の結びつけを通知 API と記録の両方で捨てる（他の人の分と active は残す）', async () => {
  const mine = await bind('u1');
  const other = await relay.bindings.start(CO, 'u2');
  const old = await relay.bindings.start(CO, 'u1');
  const fresh = await relay.bindings.start(CO, 'u1');
  assert.ok(!srv.s.bindings.has(old.bindingId) || srv.s.bindings.get(old.bindingId).state === 'revoked');
  assert.ok(srv.s.bindings.has(fresh.bindingId) && srv.s.bindings.has(other.bindingId) && srv.s.bindings.has(mine));
  assert.deepEqual((await relay.bindings.pending(CO, 'u1')).map(p => p.bindingId), [fresh.bindingId]);
  const recs = await ctx.state.get({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'bindings' });
  assert.equal(recs[old.bindingId].status, 'revoked');
  assert.equal(recs[mine].status, 'active');
});

test('pending: 通知 API を読めなくても期限内なら unknown で返す（表示を保つ）・期限が切れたら返さない', async () => {
  const a = await relay.bindings.start(CO, 'u1');
  const real = srv.s.bindings.get(a.bindingId);
  srv.s.bindings.delete(a.bindingId); // 読めない（404）状態にする
  const [p] = await relay.bindings.pending(CO, 'u1');
  assert.deepEqual([p.bindingId, p.state], [a.bindingId, 'unknown']);
  srv.s.bindings.set(a.bindingId, real);
});

test('出し直しの時、相手が code を入れていたら捨てずに claimed を返す（新しい code は作らない）', async () => {
  const a = await relay.bindings.start(CO, 'u1');
  srv.s.bindings.get(a.bindingId).state = 'claimed'; srv.s.bindings.get(a.bindingId).email = 'x@example.com';
  const before = srv.s.bindings.size;
  const r = await relay.bindings.start(CO, 'u1');
  assert.deepEqual([r.claimed, r.bindingId, r.code], [true, a.bindingId, undefined]);
  assert.equal(srv.s.bindings.size, before);
  assert.equal(srv.s.bindings.get(a.bindingId).state, 'claimed');
});

// ---- 判断カードの使い勝手（docs/design/2026-11-22-app-card-ux.md） ----
const KEYS_STATE = { scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'decisionKeys' };
async function withDecisionKey(userId) {
  srv.s.userKeys.set(`key-${userId}`, userId);
  const keys = (await ctx.state.get(KEYS_STATE)) || {};
  keys[userId] = { key: `key-${userId}`, expiresAt: new Date(clock + 30 * 86400000).toISOString(), grantedAt: new Date(clock - 86400000).toISOString() };
  await ctx.state.set(KEYS_STATE, keys);
}
const decision = (id, extra = {}) => ({ id, companyId: CO, status: 'open', title: '会議の日程', body: '来週の定例をいつにするか決めてください。\n候補は 2 つです。', options: [{ id: 'a', label: '火曜' }, { id: 'b', label: '木曜' }], inputs: [], metadata: {}, originAgentId: 'g1', originIssueId: 'is1', createdAt: '2026-11-10T00:00:00Z', continuationPolicy: 'wake_origin_agent', ...extra });
const stateOf = async key => ctx.state.get({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: key });
const setState = (key, v) => ctx.state.set({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: key }, v);

test('送る card: 要約は「会社 · 担当」と中身の行。判断は本文の先頭を入れ、件数の文にならない・状態は未解決', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  srv.s.decisions.push(decision('d1'));
  await relay.syncCompany(CO);
  const card = srv.s.cards.get(`${b1}|decision:co1:d1`).card;
  assert.equal(card.from, '見本の会社 · 事務担当');
  assert.equal(card.summary, '見本の会社 · 事務担当\n来週の定例をいつにするか決めてください。 候補は 2 つです。');
  assert.equal(card.summaryDerived, true);
  assert.deepEqual(card.status, { state: 'open', text: '未解決' });
  assert.deepEqual(card.actions.map(a => a.id), ['a', 'b', 'aio:none', 'aio:resolve', 'aio:refresh']);
  assert.equal(card.actions.find(a => a.id === 'aio:none').needsNote, true);
});

test('送る card: お金・外への送信の件は本文を要約に入れない', async () => {
  const b1 = await bind('u1');
  h.approvals.push(approval('a1', '返信の承認', { payload: { title: '返信の承認', replyBody: '秘密の本文' } }));
  await relay.syncCompany(CO);
  const card = srv.s.cards.get(`${b1}|approval:co1:a1`).card;
  assert.equal(card.summary, '見本の会社 · 事務担当\n（外への送信に関わる判断です。開いて確かめてください）');
  assert.ok(!card.summary.includes('秘密の本文'));
  assert.deepEqual(card.actions.map(a => a.id), ['approve', 'reject']); // approval に共通の操作は付けない
});

test('名前が読めない回も、最後に読めた名前を使い、送る版を変えない', async () => {
  const b1 = await bind('u1');
  h.approvals.push(approval('a1'));
  await relay.syncCompany(CO);
  const v = (await sentOf())['approval:co1:a1'].recipients[b1];
  ctx.companies.get = async () => { throw new Error('down'); };
  ctx.agents.list = async () => { throw new Error('down'); };
  const before = srv.s.puts.length;
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length, before);
  assert.equal((await sentOf())['approval:co1:a1'].recipients[b1], v);
});

test('飾りだけが変わった後に押した操作は断らない（元の版で照らす）・中身が変わったら断る', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  srv.s.decisions.push(decision('d1'));
  await relay.syncCompany(CO);
  const old = (await sentOf())['decision:co1:d1'].recipients[b1];
  // 話の結論が出て、状態の行（飾り）だけが変わる
  await setState('cardThreads', { 'decision:co1:d1': { [b1]: { issueId: 'chat1', threadId: 't1', agentId: 'g1', at: new Date(clock).toISOString() } } });
  h.comments.chat1 = [{ authorType: 'user', body: '判断の件から: 会議の日程' }, { authorType: 'agent', body: '結論: 火曜にします' }];
  await relay.syncCompany(CO);
  const card = srv.s.cards.get(`${b1}|decision:co1:d1`).card;
  assert.deepEqual(card.status, { state: 'talked', text: '話の結論: 火曜にします' });
  assert.deepEqual(card.thread, { id: 't1', agentId: 'g1' });
  assert.notEqual((await sentOf())['decision:co1:d1'].recipients[b1], old);
  const a = await press({ bindingId: b1, actionId: 'a', version: old });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.equal(srv.s.decided.length, 1);
});

test('人が後から書いたら、前の結論は出さない', async () => {
  const { conclusionOf } = await import('../plugins/mobile/src/cards.mjs');
  assert.equal(conclusionOf([{ authorType: 'agent', body: '結論: A にする' }]), 'A にする');
  assert.equal(conclusionOf([{ authorType: 'agent', body: '前置き\n結論：B にする' }]), 'B にする');
  assert.equal(conclusionOf([{ authorType: 'agent', body: '結論: A にする' }, { authorType: 'user', body: 'やっぱり待って' }]), null);
  assert.equal(conclusionOf([{ authorType: 'agent', body: 'どうしますか' }]), null);
  // 本体は新しい順で返す。作った時刻で並べ直して見る
  const at = m => `2026-11-22T00:0${m}:00Z`;
  assert.equal(conclusionOf([{ authorType: 'agent', body: '結論: B', createdAt: at(3) }, { authorType: 'user', body: '続き', createdAt: at(2) }, { authorType: 'agent', body: '結論: A', createdAt: at(1) }]), 'B');
  assert.equal(conclusionOf([{ authorType: 'agent', body: '了解', createdAt: at(3) }, { authorType: 'user', body: '…', createdAt: at(2) }, { authorType: 'agent', body: '結論: X', createdAt: at(1) }]), null);
  assert.equal(conclusionOf([{ authorType: 'agent', body: '了解', createdAt: at(3) }, { authorType: 'agent', body: '結論: Y', createdAt: at(2) }, { authorType: 'user', body: '…', createdAt: at(1) }]), 'Y');
});

test('要約: 承認の項目（field）は要約に使わない・本文に金額の形があれば伏せる', async () => {
  const { decorate } = await import('../plugins/mobile/src/cards.mjs');
  const field = decorate({ kind: 'approval', risk: 'internal', summary: '', sections: [{ kind: 'field', label: 'details', text: '見積 300000' }], actions: [] }, { companyName: 'A' });
  assert.equal(field.summary, 'A');
  const money = decorate({ kind: 'decision', risk: 'internal', summary: '', sections: [{ kind: 'body', text: '見積は ¥300,000 です' }], actions: [] }, { companyName: 'A' });
  assert.equal(money.summary, 'A\n（お金に関わる判断です。開いて確かめてください）');
});

test('話のコメントが読めない回は前の回の結論を使い、送る版を変えない', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  srv.s.decisions.push(decision('d1'));
  await setState('cardThreads', { 'decision:co1:d1': { [b1]: { issueId: 'chat1', threadId: 't1', agentId: 'g1', at: new Date(clock).toISOString() } } });
  h.comments.chat1 = [{ authorType: 'agent', body: '結論: 火曜にします' }];
  await relay.syncCompany(CO);
  const v = (await sentOf())['decision:co1:d1'].recipients[b1];
  const before = srv.s.puts.length;
  ctx.issues.listComments = async () => { throw new Error('down'); };
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length, before);
  assert.equal((await sentOf())['decision:co1:d1'].recipients[b1], v);
});

test('版の対応の刈り込み: 今配っている版は残す（別の人の版が何度変わっても押せる）・前の形から移る回も押せる', async () => {
  const b1 = await bind('u1');
  const b2 = await bind('u2');
  await withDecisionKey('u1'); await withDecisionKey('u2');
  srv.s.decisions.push(decision('d1'));
  await relay.syncCompany(CO);
  const v2 = (await sentOf())['decision:co1:d1'].recipients[b2];
  // u1 の飾りだけを 20 回変える（最新にしています の時刻）
  for (let i = 0; i < 20; i++) {
    clock += 60 * 1000;
    const r = (await stateOf('refreshing')) || {};
    r['decision:co1:d1'] = { [b1]: { at: clock, base: (await sentOf())['decision:co1:d1'].version } };
    await setState('refreshing', r);
    await relay.syncCompany(CO);
  }
  assert.ok(Object.hasOwn((await sentOf())['decision:co1:d1'].bases, v2));
  const a = await press({ bindingId: b2, actionId: 'a', version: v2 });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
});

test('どれでもない: 判断は理由つきで dismiss し、課題にコメントする。本体が起こす判断では plugin は起こさない', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  srv.s.decisions.push(decision('d1'));
  await relay.syncCompany(CO);
  const a = await press({ bindingId: b1, actionId: 'aio:none', values: { note: '先方に確認してから' } });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.deepEqual(srv.s.dismissed.map(x => [x.id, x.user, x.reason]), [['d1', 'u1', 'どれでもない: 先方に確認してから']]);
  assert.equal(h.written.length, 1);
  assert.equal(h.written[0].issueId, 'is1');
  // 本体が起こす判断では、人の名義にしない（人の名義のコメントも担当を起こすため・2 回起こさない）
  assert.equal(h.written[0].actorUserId, undefined);
  assert.deepEqual(h.wakes, []);
  assert.ok(srv.s.deletes.some(d => d.cid === 'decision:co1:d1'));
});

test('どれでもない は理由が要る・解決にするは話の結論を理由に使い、本体が起こさない判断では担当を起こす', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  srv.s.decisions.push(decision('d1', { continuationPolicy: 'none' }));
  await setState('cardThreads', { 'decision:co1:d1': { [b1]: { issueId: 'chat1', threadId: 't1', agentId: 'g1', at: new Date(clock).toISOString() } } });
  h.comments.chat1 = [{ authorType: 'agent', body: '結論: 火曜にします' }];
  await relay.syncCompany(CO);
  const n = await press({ bindingId: b1, actionId: 'aio:none' });
  await relay.pollActions(CO);
  assert.equal(srv.s.results.get(n.id).reason, 'note-required');
  const a = await press({ bindingId: b1, actionId: 'aio:resolve' });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.equal(srv.s.dismissed[0].reason, '話で解決: 火曜にします');
  // 本体が起こさない判断では、人の名義のコメントで担当が 1 回起きる（明示の requestWakeup は重ねない）
  assert.equal(h.written[0].actorUserId, 'u1');
  assert.deepEqual(h.wakes, []);
});

test('判断を最新にする: 課題に頼みを書いて担当を起こし、card は残して「最新にしています」を出す', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  srv.s.decisions.push(decision('d1'));
  await relay.syncCompany(CO);
  const a = await press({ bindingId: b1, actionId: 'aio:refresh' });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.deepEqual(h.wakes, []);
  assert.equal(h.written[0].issueId, 'is1');
  assert.equal(h.written[0].actorUserId, 'u1'); // 人の名義のコメントで担当が起きる
  assert.ok(!srv.s.deletes.some(d => d.cid === 'decision:co1:d1'));
  await relay.syncCompany(CO);
  assert.equal(srv.s.cards.get(`${b1}|decision:co1:d1`).card.status.state, 'refreshing');
  // 60 分たつと消える
  clock += 61 * 60 * 1000;
  await relay.syncCompany(CO);
  assert.equal(srv.s.cards.get(`${b1}|decision:co1:d1`).card.status.state, 'open');
});

const question = (over = {}) => ({ id: 'q1', issueId: 'is1', kind: 'ask_user_questions', status: 'pending', title: '[回覧] 来週の会議', addresseeUserId: 'u1',
  payload: { version: 1, questions: [{ id: 'when', prompt: '来週の会議はいつがよいですか', selectionMode: 'single', options: [{ id: 'tue', label: '火曜' }, { id: 'answer', label: '回答', freeText: true }] }] }, createdAt: '2026-11-22T00:00:00Z', ...over });

test('質問（問い 1 つ・1 つを選ぶ）を宛先の人にだけ送り、押した本人の key で本体の respond に答える', async () => {
  const b1 = await bind('u1');
  const b2 = await bind('u2');
  await withDecisionKey('u1'); await withDecisionKey('u2');
  h.interactions.push(question());
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => [p.bid, p.cid]), [[b1, 'interaction:co1:q1']]); // 宛先の u1 だけ
  const card = srv.s.cards.get(`${b1}|interaction:co1:q1`).card;
  assert.deepEqual(card.actions.map(x => x.id), ['tue', 'answer', 'aio:none']);
  // 見出しは選択肢の文をそのまま使わず「<選択肢>を選ぶ時だけ: <何を書くか>」にする（裁定 L62cb3004）
  assert.deepEqual(card.inputs, [{ id: 'otherText', label: '「回答」を選ぶ時だけ: 答えの文を書く', placeholder: '答えの文を書く', required: false, maxLength: 20000 }]);
  const a = await press({ bindingId: b1, actionId: 'answer', values: { inputs: { otherText: '水曜の午後' } } });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.deepEqual(srv.s.responded, [{ issueId: 'is1', id: 'q1', user: 'u1', answers: [{ questionId: 'when', optionIds: ['answer'], otherText: '水曜の午後' }] }]);
  assert.deepEqual(h.respondCalls, []);
});

test('質問: 選択肢を選ぶ・自由に書く選択肢の文が空なら断る・「どれでもない」は理由をその文にする', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  h.interactions.push(question());
  await relay.syncCompany(CO);
  const empty = await press({ bindingId: b1, actionId: 'answer', values: { inputs: { otherText: '  ' } } });
  await relay.pollActions(CO);
  assert.equal(srv.s.results.get(empty.id).ok, false);
  const none = await press({ bindingId: b1, actionId: 'aio:none', values: { note: '会議は要らない' } });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(none.id), { ok: true });
  assert.deepEqual(srv.s.responded.at(-1).answers, [{ questionId: 'when', optionIds: ['answer'], otherText: 'どれでもない: 会議は要らない' }]);
});

test('質問: 選択肢を押すと otherText なしで答える・key が無い人には送らない・問いが 2 つの質問は連問の card、5 つ以上は「Paperclip で答える」お知らせにする', async () => {
  const b1 = await bind('u1');
  const b2 = await bind('u2');
  await withDecisionKey('u1');
  h.interactions.push(question({ addresseeUserId: null }));
  h.interactions.push(question({ id: 'q2', addresseeUserId: null, payload: { questions: [{ id: 'a', prompt: 'A', selectionMode: 'single', options: [{ id: 'x', label: 'X' }] }, { id: 'b', prompt: 'B', selectionMode: 'single', options: [{ id: 'y', label: 'Y' }] }] } }));
  const five = Array.from({ length: 5 }, (_, k) => ({ id: `q${k}`, prompt: `P${k}`, selectionMode: 'single', options: [{ id: 'x', label: 'X' }] }));
  h.interactions.push(question({ id: 'q5', addresseeUserId: null, payload: { questions: five } }));
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.filter(p => p.cid.endsWith(':q1')).map(p => [p.bid, p.cid]), [[b1, 'interaction:co1:q1']]);
  // 問いが 2 つの質問は、アプリで答える連問の card（答えに key が要るので key を持つ人だけ・TestFlight の指摘 2026-12-01 G1）
  assert.deepEqual(srv.s.puts.filter(p => p.cid.endsWith(':q2')).map(p => p.bid), [b1]);
  const q2c = srv.s.cards.get(`${b1}|interaction:co1:q2`).card;
  assert.equal(q2c.kind, 'interaction'); assert.equal(q2c.questions.length, 2); assert.deepEqual(q2c.actions.map(x => x.id), ['oq:answers']); assert.equal(q2c.origin, 'secretary');
  // 5 問以上は、押す操作の無い「Paperclip で答える」お知らせにする（key は要らない・受信箱から取りこぼさない）
  assert.deepEqual(srv.s.puts.filter(p => p.cid.endsWith(':q5')).map(p => p.bid).sort(), [b1, b2].sort());
  const q5c = srv.s.cards.get(`${b1}|interaction:co1:q5`).card;
  assert.equal(q5c.kind, 'notice'); assert.equal(q5c.answerOnWeb, true); assert.deepEqual(q5c.actions, []);
  const a = await press({ bindingId: b1, actionId: 'tue' });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.deepEqual(srv.s.responded[0].answers, [{ questionId: 'when', optionIds: ['tue'] }]);
});

test('質問: カードにできない形（自由に書く選択肢が 2 つ・aio: の id・空のラベル）は送らない・本体の口が無い会社には送らない', async () => {
  const { interactionToCard } = await import('../plugins/mobile/src/cards.mjs');
  const q = opts => interactionToCard(question({ payload: { questions: [{ id: 'w', prompt: 'P', selectionMode: 'single', options: opts }] } }));
  assert.equal(q([{ id: 'a', label: 'A', freeText: true }, { id: 'b', label: 'B', freeText: true }]), null);
  // aio: の id は 1 問のボタンにはできないが、連問の card（選択肢をボタンの操作にしない）なら答えられる
  assert.deepEqual(q([{ id: 'aio:none', label: 'A' }]).actions.map(x => x.id), ['oq:answers']);
  assert.equal(q([{ id: 'a', label: '  ' }]), null);
  assert.equal(q([{ id: 'x'.repeat(161), label: 'A' }]), null);
  assert.ok(q([{ id: 'a', label: 'A' }]));
});

test('質問: 本体の口が無い会社にはカードを送らず、押された操作は使った印を付けずにやり直す', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  h.interactions.push(question());
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length, 1);
  const a = await press({ bindingId: b1, actionId: 'tue' });
  // 口が無い間は取りに行っても反映しない（やり直し）。口が戻ると同じ操作で答えられる
  const notify = createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY });
  const noHost = createRelay({ ctx, notifyFor: async () => notify, decisionsFor: async () => null, now: () => clock, judgeCards: false });
  await noHost.pollActions(CO);
  assert.equal(srv.s.results.has(a.id), false);
  assert.equal(srv.s.responded.length, 0);
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.equal(srv.s.responded.length, 1);
  // 口が無い回は、答えられない質問のカードを受信箱から外す（送ったカードがある状態で確かめる）
  h.interactions.push(question({ id: 'q3' }));
  clock += 60 * 1000; await relay.syncCompany(CO);
  assert.ok(srv.s.cards.has(`${b1}|interaction:co1:q3`));
  for (let i = 0; i < 2; i++) { clock += 60 * 1000; await noHost.syncCompany(CO); }
  // 答えられない間は、押す操作の無い「Paperclip で答える」お知らせに置き換わる（受信箱から消さない）
  const left = srv.s.cards.get(`${b1}|interaction:co1:q3`)?.card;
  assert.equal(left?.answerOnWeb, true); assert.deepEqual(left.actions, []);
});

test('確認の件の「どれでもない」は理由つきの reject で返す', async () => {
  const b1 = await bind('u1');
  h.interactions.push({ id: 'i1', issueId: 'is1', kind: 'request_confirmation', status: 'pending', title: '公開してよいか', payload: { prompt: '公開してよいか' }, createdAt: '2026-11-10T00:00:00Z' });
  await relay.syncCompany(CO);
  const a = await press({ bindingId: b1, actionId: 'aio:none', values: { note: '日付を変えたい' } });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.deepEqual(h.respondCalls, [{ issueId: 'is1', id: 'i1', action: 'reject', actorUserId: 'u1', reason: 'どれでもない: 日付を変えたい' }]);
});

// ---- 件カード（docs/design/2026-11-24-secretary-conversation-kanban.md 4.4） ----
const CASE_BODY = '## 概要\n名刺の発注先を変える件です。\n\n## 決めてほしい事\nA 社にするか、今のままにするか。\n\n## 私なら\nA 社にします。\n\n## なぜなら\n納期が 2 日早いからです。';
const caseIssue = (id, extra = {}) => ({ id, identifier: `T-${id}`, title: `件 ${id}`, status: 'in_review', assigneeAgentId: 'g1', updatedAt: '2026-11-10T00:00:00Z', ...extra });
const agentSays = (id, body, at = '2026-11-10T00:00:00Z') => ({ id, authorAgentId: 'g1', authorType: 'agent', body, createdAt: at });
async function caseSetup(users = ['u1']) {
  const out = [];
  for (const u of users) { out.push(await bind(u)); srv.s.userKeys.set(`key-${u}`, u); await relay.decisionKeys.set(CO, u, { key: `key-${u}`, expiresAt: '2026-12-01T00:00:00Z' }); }
  return out;
}
const caseCards = () => [...srv.s.cards.entries()].filter(([k]) => k.includes(':case.')).map(([k, v]) => [k, v.card]);

test('件カード: 件の形で書かれた確認待ちの課題を、key を持つ人にだけ判断カードの形で送る・初回は push しない・後から出た件は push する', async () => {
  const [b1] = await caseSetup(['u1']);
  const b2 = await bind('u2'); // key の無い人
  h.issues.push(caseIssue('c1'), caseIssue('c2'), caseIssue('c3', { status: 'blocked' }));
  h.comments.c1 = [agentSays('m1', CASE_BODY)];
  h.comments.c2 = [agentSays('m2', '進めています。')]; // 件の形でない
  h.comments.c3 = [agentSays('m3', CASE_BODY)]; // 止まっている件は出さない
  await relay.syncCompany(CO);
  const cards = caseCards();
  assert.deepEqual(cards.map(([k]) => k), [`${b1}|interaction:co1:case.c1`]);
  assert.ok(![...srv.s.cards.keys()].some(k => k.startsWith(`${b2}|`) && k.includes(':case.')), 'key の無い人には送らない');
  const card = cards[0][1];
  assert.equal(card.kind, 'interaction'); assert.equal(card.title, '件 c1'); assert.equal(card.risk, 'internal');
  assert.deepEqual(card.options.map(o => [o.id, o.style]), [['case:go', 'primary'], ['case:drop', 'destructive']]);
  assert.equal(card.options[0].note, 'A 社にします。');
  assert.deepEqual(card.sections.map(x => [x.kind, x.label]), [['field', '概要'], ['field', '決めてほしい事'], ['field', '私なら'], ['field', 'なぜなら']]);
  assert.deepEqual(card.actions.map(a => [a.id, !!a.needsNote, !!a.noteOptional]), [['case:go', false, false], ['case:drop', false, true], ['aio:none', true, false]], '取り下げは理由を書かなくてよい（needsNote を付けると通知 API が空の理由を断る）');
  assert.match(card.summary, /名刺の発注先/);
  assert.equal(card.origin, 'secretary'); assert.equal(card.originIssueId, 'c1'); assert.deepEqual(card.requestedBy, { agentId: 'g1' });
  assert.deepEqual(srv.s.puts.filter(p => p.cid.includes(':case.')).map(p => p.push), [false], '初回は push しない');
  h.issues.push(caseIssue('c4')); h.comments.c4 = [agentSays('m4', CASE_BODY)];
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.filter(p => p.cid === 'interaction:co1:case.c4').map(p => p.push), [true], '後から出た件は push する');
});

// Tier A: 2026-12-23 の実物。「12/24 18:00 に見直す・それまで聞かない」と決めて確認待ちで待つ課題が、問いとして作られ、差し戻しで担当が起こされた
test('件カード: 見直しの時刻がまだ先の課題は出さない・過ぎた物と時刻の無い物は出す・明示の問いは時刻が先でも出す', async () => {
  await caseSetup(['u1']);
  h.issues.push(caseIssue('w1', { monitorNextCheckAt: '2099-01-01T00:00:00Z' }), caseIssue('w2', { monitorNextCheckAt: '2020-01-01T00:00:00Z' }), caseIssue('w3', { monitorNextCheckAt: null }), caseIssue('w4', { monitorNextCheckAt: '2099-01-01T00:00:00Z' }));
  for (const id of ['w1', 'w2', 'w3', 'w4']) h.comments[id] = [agentSays(`m-${id}`, CASE_BODY)];
  h.interactions.push({ id: 'q4', issueId: 'w4', kind: 'request_confirmation', status: 'pending', title: '確認', payload: { prompt: '進めてよいですか' }, createdAt: '2026-11-10T00:00:00Z' });
  await relay.syncCompany(CO);
  assert.deepEqual(caseCards().map(([k]) => k.split(':case.')[1]).sort(), ['w2', 'w3']);
  assert.ok([...srv.s.cards.keys()].some(k => k.endsWith(':q4')), '明示の問いは出る');
});

test('件カード: お金の件は要約と推奨に中身を入れない・版に時刻を入れない', async () => {
  await caseSetup(['u1']);
  h.issues.push(caseIssue('c1'));
  h.comments.c1 = [agentSays('m1', '## 概要\n年額 12,000 円の契約の更新です。\n\n## 決めてほしい事\n更新するか。\n\n## 私なら\n更新します。')];
  await relay.syncCompany(CO);
  const card = caseCards()[0][1];
  assert.equal(card.risk, 'money'); assert.equal(card.recommendation, '');
  assert.ok(!card.summary.includes('12,000'), card.summary);
  assert.ok(card.sections.some(x => x.text.includes('12,000')), '中身は節で読める');
  const v = (await sentOf())['interaction:co1:case.c1'].version;
  // 課題の更新時刻だけが変わっても（中身は同じ）、版は変わらず送り直さない。コメントの時刻が Date でも同じ
  clock += 3600_000;
  h.issues.find(i => i.id === 'c1').updatedAt = new Date('2026-11-10T05:00:00Z');
  h.comments.c1 = h.comments.c1.map(c => ({ ...c, createdAt: new Date(c.createdAt) }));
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.filter(p => p.cid === 'interaction:co1:case.c1').length, 1, '中身が同じなら送り直さない');
  assert.equal((await sentOf())['interaction:co1:case.c1'].version, v);
});

test('件カード: 同じ課題に判断カード・判断・承認がある件は出さない・口の無い会社と key の無い会社には送らない', async () => {
  const [b1] = await caseSetup(['u1']);
  h.issues.push(caseIssue('c1'), caseIssue('c2'), caseIssue('c3'), caseIssue('c4'));
  for (const id of ['c1', 'c2', 'c3', 'c4']) h.comments[id] = [agentSays(`m-${id}`, CASE_BODY)];
  h.interactions.push({ id: 'i1', issueId: 'c1', kind: 'request_confirmation', status: 'pending', title: '確認', payload: { prompt: 'よいですか' } });
  srv.s.decisions.push({ id: 'd1', status: 'open', title: '判断', body: 'b', options: [{ id: 'o1', label: 'はい' }], originIssueId: 'c2', createdAt: '2026-11-10T00:00:00Z' });
  h.approvals.push(approval('a1', '返信の承認', { payload: { title: 't', summary: 's', issueId: 'c3' } }));
  await relay.syncCompany(CO);
  assert.deepEqual(caseCards().map(([k]) => k), [`${b1}|interaction:co1:case.c4`]);
  // key が切れたら、送った件カードを消す
  await relay.decisionKeys.set(CO, 'u1', { key: 'key-u1', expiresAt: new Date(clock - 1000).toISOString() });
  await relay.syncCompany(CO);
  assert.deepEqual(caseCards(), []);
});

test('件カード: 推奨で進める・取り下げる・どれでもない は、押した人の key で状態と一言を 1 回で送る', async () => {
  const [b1] = await caseSetup(['u1']);
  for (const id of ['c1', 'c2', 'c3', 'c4']) { h.issues.push(caseIssue(id)); h.comments[id] = [agentSays(`m-${id}`, CASE_BODY)]; }
  await relay.syncCompany(CO);
  await press({ cardId: 'interaction:co1:case.c1', bindingId: b1, actionId: 'case:go' });
  await press({ cardId: 'interaction:co1:case.c2', bindingId: b1, actionId: 'case:drop', values: { note: '今期は見送ります' } });
  await press({ cardId: 'interaction:co1:case.c3', bindingId: b1, actionId: 'aio:none', values: { note: 'B 社も見てください' } });
  await press({ cardId: 'interaction:co1:case.c4', bindingId: b1, actionId: 'case:drop', values: { note: '  ' } });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.moved, [
    { issueId: 'c1', user: 'u1', status: 'todo', comment: '推奨のとおりに進めてください。' },
    { issueId: 'c2', user: 'u1', status: 'cancelled', comment: 'このタスクは取り下げます。進めないでください。\n理由: 今期は見送ります' },
    { issueId: 'c3', user: 'u1', status: 'todo', comment: 'どれでもない: B 社も見てください' },
    { issueId: 'c4', user: 'u1', status: 'cancelled', comment: 'このタスクは取り下げます。進めないでください。' },
  ]);
  assert.deepEqual([...srv.s.results.values()], [{ ok: true }, { ok: true }, { ok: true }, { ok: true }], '理由の無い取り下げも通る（時間切れなど）');
  assert.equal(h.written.length, 0, 'コメントを別に書かない');
  assert.deepEqual(caseCards(), [], '押した件の card は消える');
});

// 仕様 docs/design/2026-12-04-question-judge-gate.md 5 節（書いた担当の選択肢）。TestFlight の AHzwixP-（「やった」「あとで」「やらない」を選んでください、なのに「推奨で進める」「取り下げる」だけ）の形
const ASK_DONE = '## 概要\n荷物の発送の依頼が届いています。\n\n## 決めてほしい事\n発送対応について、カードで「やった」「あとで」「やらない」を選んでください。\n\n## 私なら\n今日中に発送します。';
const OPTS_DONE = '\n\n## 選択肢\n- やった — 発送済みとして記録し、この課題を閉じます（推奨）\n- あとで — 明日の朝にもう一度知らせます\n- やらない — 発送しない旨を相手に伝える文の案を作ります';
test('件カード: 担当が節「選択肢」に書いた選択肢がそのまま出て、押すと選んだ名前の一言つきで担当に戻る（決め打ちの「推奨で進める」は出ない）', async () => {
  const [b1] = await caseSetup(['u1']);
  h.issues.push(caseIssue('c1'), caseIssue('c2'));
  h.comments.c1 = [agentSays('m1', ASK_DONE + OPTS_DONE)];
  h.comments.c2 = [agentSays('m2', ASK_DONE + OPTS_DONE)];
  await relay.syncCompany(CO);
  const card = caseCards().find(([k]) => k.endsWith('case.c1'))[1];
  assert.deepEqual(card.options.map(o => [o.id, o.label, o.style]), [['case:opt:1', 'やった', 'primary'], ['case:opt:2', 'あとで', 'default'], ['case:opt:3', 'やらない', 'default'], ['case:drop', '取り下げる', 'destructive']]);
  assert.equal(card.options[0].note, '発送済みとして記録し、この課題を閉じます');
  assert.deepEqual(card.actions.map(a => [a.id, a.label, a.description || '']), [
    ['case:opt:1', 'やった', '発送済みとして記録し、この課題を閉じます'], ['case:opt:2', 'あとで', '明日の朝にもう一度知らせます'], ['case:opt:3', 'やらない', '発送しない旨を相手に伝える文の案を作ります'],
    ['case:drop', '取り下げる', ''], ['aio:none', 'どれでもない（理由を書いて返す）', ''],
  ]);
  assert.ok(card.sections.some(x => x.label === '選択肢'), '長い「押すと起きる事」も節で全文を読める');
  await press({ cardId: 'interaction:co1:case.c1', bindingId: b1, actionId: 'case:opt:2' });
  await press({ cardId: 'interaction:co1:case.c2', bindingId: b1, actionId: 'case:opt:9' });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.moved, [{ issueId: 'c1', user: 'u1', status: 'todo', comment: '「あとで」を選びました。' }]);
  assert.deepEqual([...srv.s.results.values()], [{ ok: true }, { ok: false, reason: 'unknown-action' }], 'card に無い番号は断る');
});

test('件カード: 問いの文が答えを挙げているのに節「選択肢」が無い時は「推奨で進める」を出さない・件名を引いただけの問いには残す', async () => {
  await caseSetup(['u1']);
  h.issues.push(caseIssue('c1'), caseIssue('c2'), caseIssue('c3'), caseIssue('c4'));
  h.comments.c1 = [agentSays('m1', ASK_DONE)];
  h.comments.c2 = [agentSays('m2', '## 決めてほしい事\n「請求書の件」のメールに返信しますか。\n\n## 私なら\n返信します。')];
  // 区切りの入った鉤括弧を 1 つ引いただけの問い（日付・件名）は、答え方を言う語が無いので「推奨で進める」を残す
  h.comments.c3 = [agentSays('m3', '## 決めてほしい事\n「2026/12/05」の会議に出ますか。\n\n## 私なら\n出ます。')];
  h.comments.c4 = [agentSays('m4', '## 決めてほしい事\n件名「Re: 見積/請求」の返信を送りますか。\n\n## 私なら\n送ります。')];
  await relay.syncCompany(CO);
  const cards = Object.fromEntries(caseCards().map(([k, c]) => [k.split('case.')[1], c.options.map(o => o.id)]));
  assert.deepEqual(cards, { c1: ['case:drop'], c2: ['case:go', 'case:drop'], c3: ['case:go', 'case:drop'], c4: ['case:go', 'case:drop'] });
});

test('件カード: 理由の無い「どれでもない」・確認待ちでなくなった件・中身が変わった件・本体が断った時は反映しない', async () => {
  const [b1] = await caseSetup(['u1']);
  for (const id of ['c1', 'c2', 'c3', 'c4']) { h.issues.push(caseIssue(id)); h.comments[id] = [agentSays(`m-${id}`, CASE_BODY)]; }
  await relay.syncCompany(CO);
  await press({ cardId: 'interaction:co1:case.c1', bindingId: b1, actionId: 'aio:none' });
  h.issues.find(i => i.id === 'c2').status = 'todo';
  await press({ cardId: 'interaction:co1:case.c2', bindingId: b1, actionId: 'case:go' });
  h.comments.c3 = [agentSays('m-new', CASE_BODY.replace('A 社にします。', 'B 社にします。'), '2026-11-11T00:00:00Z'), ...h.comments.c3];
  await press({ cardId: 'interaction:co1:case.c3', bindingId: b1, actionId: 'case:go' });
  srv.s.onMove = () => 403;
  await press({ cardId: 'interaction:co1:case.c4', bindingId: b1, actionId: 'case:go' });
  await relay.pollActions(CO);
  assert.deepEqual([...srv.s.results.values()].map(r => r.reason), ['note-required', 'already-resolved', 'stale', 'host-refused']);
  assert.deepEqual(srv.s.moved.map(m => m.issueId), ['c4'], '本体に届いたのは断られた 1 回だけ');
});

test('件カード: コメントは課題の更新時刻が変わった時だけ読み直す・読み残しがあっても覚えている件は出し続ける・片付いた件は 2 回で消す', async () => {
  const [b1] = await caseSetup(['u1']);
  // 判断の前提（brief）の読みはこの試験の数えに入れない
  relay = createRelay({ ctx, notifyFor: async () => createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY }), decisionsFor: async () => createDecisionsClient({ baseUrl: srv.url }), now: () => clock, briefReadsMax: 0, judgeCards: false });
  for (let n = 1; n <= 35; n++) { h.issues.push(caseIssue(`c${n}`)); h.comments[`c${n}`] = [agentSays(`m${n}`, CASE_BODY)]; }
  let reads = 0; const orig = ctx.issues.listComments; ctx.issues.listComments = async (...a) => { reads++; return orig(...a); };
  await relay.syncCompany(CO);
  assert.equal(reads, 30, '1 回に読むのは 30 課題まで');
  assert.equal(caseCards().length, 30);
  reads = 0; await relay.syncCompany(CO);
  assert.equal(reads, 5, '残りだけを読む'); assert.equal(caseCards().length, 35);
  assert.ok(srv.s.puts.filter(p => p.cid.includes(':case.')).every(p => p.push === false), '読み終えるまでの件は push しない');
  reads = 0; await relay.syncCompany(CO);
  assert.equal(reads, 0, '変わっていなければ読まない');
  // 31 件の更新時刻が一度に変わっても、読み残した件の card は消えない
  for (const i of h.issues.filter(x => x.id.startsWith('c')).slice(0, 31)) i.updatedAt = '2026-11-10T01:00:00Z';
  reads = 0; await relay.syncCompany(CO); await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.equal(reads, 31); assert.equal(caseCards().length, 35); assert.equal(srv.s.deletes.length, 0);
  // 確認待ちでなくなった件は 2 回で消える
  h.issues.find(i => i.id === 'c1').status = 'done';
  await relay.syncCompany(CO); assert.equal(caseCards().length, 35);
  await relay.syncCompany(CO); assert.equal(caseCards().length, 34);
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: 'interaction:co1:case.c1' }]);
});

test('件カード: 承認・判断カード・判断を読めなかった回は、件カードを足さず消さない・コメントが読めない件は覚えている中身で出す', async () => {
  await caseSetup(['u1']);
  h.issues.push(caseIssue('c1')); h.comments.c1 = [agentSays('m1', CASE_BODY)];
  await relay.syncCompany(CO);
  assert.equal(caseCards().length, 1);
  const list = ctx.approvals.list; ctx.approvals.list = async () => { throw new Error('down'); };
  h.issues.push(caseIssue('c2')); h.comments.c2 = [agentSays('m2', CASE_BODY)];
  await relay.syncCompany(CO); await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.deepEqual(caseCards().map(([k]) => k.split('|')[1]), ['interaction:co1:case.c1'], '読めない間は足さず消さない');
  ctx.approvals.list = list;
  h.issues.find(i => i.id === 'c1').updatedAt = '2026-11-10T02:00:00Z';
  const orig = ctx.issues.listComments; ctx.issues.listComments = async id => { if (id === 'c1') throw new Error('down'); return orig(id); };
  await relay.syncCompany(CO); await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.deepEqual(caseCards().map(([k]) => k.split('|')[1]).sort(), ['interaction:co1:case.c1', 'interaction:co1:case.c2'], 'コメントが読めない件は覚えている中身で出し続け、読めた新しい件は送る');
  assert.equal(srv.s.deletes.length, 0);
  ctx.issues.listComments = orig;
});

test('件カード: 鍵で呼ぶ口は、未着手と取り下げだけを、一言つきで送る', async () => {
  const dc = createDecisionsClient({ baseUrl: srv.url });
  srv.s.userKeys.set('key-u1', 'u1');
  for (const bad of [{ status: 'done', comment: 'x' }, { status: 'in_progress', comment: 'x' }, { status: 'todo', comment: '  ' }, { status: 'todo' }]) await assert.rejects(dc.moveIssue('c1', bad, 'key-u1'));
  await dc.moveIssue('c1', { status: 'todo', comment: 'はい', title: '書き換え', assigneeAgentId: 'x' }, 'key-u1');
  assert.deepEqual(srv.s.moved, [{ issueId: 'c1', user: 'u1', status: 'todo', comment: 'はい' }]);
  assert.equal(companyOfCardKey('interaction:co1:case.c1'), 'co1');
});

test('件カード: アプリの話の課題（返事の後に in_review で開けておく・0.15.8）は件カードにせず、コメントも読まない', async () => {
  await caseSetup(['u1']);
  h.issues.push(caseIssue('c1'), caseIssue('c2', { originKind: 'plugin:aioffice.mobile:chat' }));
  for (const id of ['c1', 'c2']) h.comments[id] = [agentSays(`m-${id}`, CASE_BODY)];
  const read = []; const orig = ctx.issues.listComments; ctx.issues.listComments = async (id, ...a) => { read.push(id); return orig(id, ...a); };
  await relay.syncCompany(CO);
  ctx.issues.listComments = orig;
  assert.deepEqual(caseCards().map(([k]) => k.split('|')[1]), ['interaction:co1:case.c1']);
  assert.ok(!read.includes('c2'));
});

test('件カード: 本文が件の形で長い課題（一覧では本文が切れる）も、全文で card を作り、押せる', async () => {
  const [b1] = await caseSetup(['u1']);
  const long = `## 概要\n${'あ'.repeat(1300)}\n\n## 決めてほしい事\n進めるかどうか。\n\n## 私なら\n進めます。`;
  h.issues.push(caseIssue('c1', { description: long }));
  await relay.syncCompany(CO);
  const card = caseCards()[0][1];
  assert.deepEqual(card.options.map(o => o.id), ['case:go', 'case:drop'], '切れた先の「私なら」も読めている');
  await press({ cardId: 'interaction:co1:case.c1', bindingId: b1, actionId: 'case:go' });
  await relay.pollActions(CO);
  assert.deepEqual([...srv.s.results.values()], [{ ok: true }]);
  assert.deepEqual(srv.s.moved.map(m => [m.issueId, m.status]), [['c1', 'todo']]);
});

test('件カード: key が切れて戻った時は、今ある件を push しない・話の課題は出さない・承認の番号は完全に一致した時だけ', async () => {
  await caseSetup(['u1']);
  h.issues.push(caseIssue('c1'), caseIssue('c10', { identifier: 'AB-7' }), caseIssue('c2', { conversationAgentId: 'g1' }), caseIssue('c3', { identifier: '!!' }));
  for (const id of ['c1', 'c10', 'c2', 'c3']) h.comments[id] = [agentSays(`m-${id}`, CASE_BODY)];
  h.approvals.push(approval('a1', 'T-c1 の件の承認'), approval('a2', 'AB-7x と AB-70 の件'));
  await relay.syncCompany(CO);
  assert.deepEqual(caseCards().map(([k]) => k.split('|')[1]).sort(), ['interaction:co1:case.c10', 'interaction:co1:case.c3'], '番号の後ろに英数字が続く別の番号（AB-7x・AB-70）は AB-7 を止めない・記号だけの番号は見ない');
  await relay.decisionKeys.set(CO, 'u1', { key: 'key-u1', expiresAt: new Date(clock - 1000).toISOString() });
  await relay.syncCompany(CO);
  assert.deepEqual(caseCards(), []);
  const before = srv.s.puts.length;
  await relay.decisionKeys.set(CO, 'u1', { key: 'key-u1', expiresAt: '2026-12-01T00:00:00Z' });
  await relay.syncCompany(CO);
  const again = srv.s.puts.slice(before).filter(p => p.cid.includes(':case.'));
  assert.equal(again.length, 2); assert.ok(again.every(p => p.push === false), 'key が戻った回は push しない');
  h.issues.push(caseIssue('c5')); h.comments.c5 = [agentSays('m5', CASE_BODY)];
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.filter(p => p.cid === 'interaction:co1:case.c5').map(p => p.push), [true]);
});

test('件カード: 押した人の key で呼ぶ・押した時に key が切れていれば断る・本体が断った後は新しい操作で押し直せる・件カードの読みが落ちてもほかの card は送る', async () => {
  const [b1, b2] = await caseSetup(['u1', 'u2']);
  for (const id of ['c1', 'c2', 'c3']) { h.issues.push(caseIssue(id)); h.comments[id] = [agentSays(`m-${id}`, CASE_BODY)]; }
  await relay.syncCompany(CO);
  await press({ cardId: 'interaction:co1:case.c1', bindingId: b2, actionId: 'case:go' });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.moved.map(m => [m.issueId, m.user]), [['c1', 'u2']]);
  await relay.decisionKeys.set(CO, 'u1', { key: 'key-u1', expiresAt: new Date(clock - 1000).toISOString() });
  await press({ cardId: 'interaction:co1:case.c2', bindingId: b1, actionId: 'case:go' });
  await relay.pollActions(CO);
  assert.equal([...srv.s.results.values()].at(-1).reason, 'key-required');
  srv.s.onMove = () => 403;
  await press({ cardId: 'interaction:co1:case.c3', bindingId: b2, actionId: 'case:go' });
  await relay.pollActions(CO);
  assert.equal([...srv.s.results.values()].at(-1).reason, 'host-refused');
  srv.s.onMove = null;
  await press({ cardId: 'interaction:co1:case.c3', bindingId: b2, actionId: 'case:go' });
  await relay.pollActions(CO);
  assert.deepEqual([...srv.s.results.values()].at(-1), { ok: true });
  // 送った後で話の課題になった件は、押しても反映しない
  h.issues.push(caseIssue('c7')); h.comments.c7 = [agentSays('m7', CASE_BODY)];
  await relay.syncCompany(CO);
  h.issues.find(i => i.id === 'c7').conversationAgentId = 'g1';
  await press({ cardId: 'interaction:co1:case.c7', bindingId: b2, actionId: 'case:go' });
  await relay.pollActions(CO);
  assert.equal([...srv.s.results.values()].at(-1).reason, 'already-resolved');
  // 件カードの読みが例外で落ちても、承認の card は送る
  const get = ctx.state.get; ctx.state.get = async x => { if (x.stateKey === 'caseMemo') throw new Error('state down'); return get(x); };
  h.approvals.push(approval('a9', '別の承認'));
  await relay.syncCompany(CO);
  ctx.state.get = get;
  assert.ok(srv.s.puts.some(p => p.cid === 'approval:co1:a9'));
  assert.ok(caseCards().some(([k]) => k.endsWith('interaction:co1:case.c2')), '読めなかった回は件カードを消さない');
});

test('件カードの id は、通知 API が受け付ける頭（approval・interaction・decision）で始まり、plugin の中でだけ件カードと見分ける', () => {
  const key = cardKeyOf('case', 'co1', 'c1');
  assert.match(key, /^(approval|interaction|decision):/, '通知 API は、この 3 つの頭で始まらない id を 400 で断る');
  assert.equal(kindOfCardKey(key), 'case'); assert.equal(companyOfCardKey(key), 'co1');
  assert.equal(kindOfCardKey(cardKeyOf('interaction', 'co1', '0b6f1c0e-1111-4222-8333-444455556666')), 'interaction');
  assert.equal(kindOfCardKey(cardKeyOf('decision', 'co1', 'd1')), 'decision');
  assert.equal(companyOfCardKey('case:co1:c1'), null, '前の形の id は自分の会社の物として扱わない（1 回で片付ける）');
  for (const k of ['approval', 'interaction', 'decision', 'case']) assert.match(cardKeyOf(k, 'co1', 'x'), /^(approval|interaction|decision):/);
});

test('件カード: 判断カードは読めたが件カードの読みが落ちた回に、件カードを消さない（id の頭は同じでも種類は別に数える）', async () => {
  await caseSetup(['u1']);
  h.issues.push(caseIssue('c1')); h.comments.c1 = [agentSays('m1', CASE_BODY)];
  await relay.syncCompany(CO);
  assert.equal(caseCards().length, 1);
  const get = ctx.state.get; ctx.state.get = async x => { if (x.stateKey === 'caseMemo') throw new Error('state down'); return get(x); };
  await relay.syncCompany(CO); await relay.syncCompany(CO); await relay.syncCompany(CO);
  ctx.state.get = get;
  assert.equal(caseCards().length, 1); assert.equal(srv.s.deletes.length, 0);
});

test('件カード: 前の版の印（casePrimed）が残っていても、直しを入れた最初の回は今ある件を push しない', async () => {
  await caseSetup(['u1']);
  for (const k of ['casePrimed', 'primed']) await ctx.state.set({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: k }, true);
  h.issues.push(caseIssue('c1')); h.comments.c1 = [agentSays('m1', CASE_BODY)];
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.filter(p => p.cid.includes(':case.')).map(p => p.push), [false]);
});

// ---- 担当が止まっているお知らせ（範囲 docs/review/2026-11-25-app-agent-stopped-notice-scope.md） ----
const STOP = 'interaction:co1:stopped.agents';
const guardErr = { status: 'error', errorReason: 'AI Office guard: ChatGPT plan の利用枠が上限に近いため Codex を起動しません (token=abc /home/x)' };
// 自動では戻らない error（すぐ出す・範囲 2026-12-04-writer-format 保証 B2）。文には秘密と道が混ざる
const hardErr = { status: 'error', errorReason: 'spawn codex E2BIG token=abc /home/x/run' };

test('止まり: kindOfCardKey が stopped を見分け、cardKeyOf が interaction の頭で作る', () => {
  assert.equal(cardKeyOf('stopped', CO, 'agents'), STOP);
  assert.equal(kindOfCardKey(STOP), 'stopped');
  assert.equal(companyOfCardKey(STOP), CO);
});

test('止まり: error と 3 日以内の paused だけを数え、理由の種類（error・守り・枠・止めている）と名前の順に並べる・自動で戻る物に印', () => {
  const rows = stoppedRows([
    { name: '経理', ...guardErr },
    { name: 'Admin', status: 'error', errorReason: 'spawn E2BIG' },
    { name: '秘書', ...guardErr },
    { name: '昔の担当', status: 'paused', pausedAt: '2026-11-20T00:00:00Z' },
    { name: '総務', status: 'paused', pausedAt: '2026-11-24T00:00:00Z' },
    { name: '開発', status: 'idle' },
    { name: '辞めた', status: 'terminated' },
  ], Date.parse('2026-11-25T00:00:00Z'));
  assert.deepEqual(rows.map(r => [r.name, r.reason, r.auto]), [
    ['Admin', 'エラー', false], ['秘書', 'AI の利用枠の守り', true], ['経理', 'AI の利用枠の守り', true], ['総務', '止めています', true],
  ]);
  assert.equal(rows[0].gist, '起動の時に渡す中身が大きすぎて、担当を起動できません');
});

test('止まり: 出す・error の文は載せない・同じ日は push し直さない・翌日に 1 回催促・2 回続けて 0 人で消す', async () => {
  const b1 = await bind('u1'); const b2 = await bind('u2');
  await relay.syncCompany(CO); // 入れた最初の回（止まりなし）で専用の初回の印が立つ
  h.agents = [{ id: 'g1', name: '秘書', ...hardErr }, { id: 'g2', name: 'Mail', ...hardErr }];
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.filter(p => p.cid === STOP).length, 0, 'エラーになった直後は出さない（次の回で戻る物を出さない・0.18.0）');
  clock += 31 * 60 * 1000; await relay.syncCompany(CO);
  let puts = srv.s.puts.filter(p => p.cid === STOP);
  assert.deepEqual(puts.map(p => [p.bid, p.push]).sort(), [[b1, true], [b2, true]], '止まりの始まりに全員へ 1 回 push');
  const card = srv.s.cards.get(`${b1}|${STOP}`).card;
  assert.equal(card.title, '担当 2 人が止まっています');
  assert.doesNotMatch(JSON.stringify(card), /token=abc|\/home\/x|AI Office guard/, 'error の文は載せない');
  assert.match(JSON.stringify(card), /Mail: 起動の時に渡す中身が大きすぎて、担当を起動できません/, '止まった理由の要点を書く');
  assert.doesNotMatch(JSON.stringify(card), /オフィスの担当の画面/, '別の画面で理由を見て、と言わない');
  assert.match(JSON.stringify(card), /秘書に調べて直させる: 「秘書と話す」を押して/);
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.filter(p => p.cid === STOP).length, 2, '中身が同じ回は送り直さない');
  h.agents.push({ id: 'g3', name: '経理', status: 'error', errorReason: 'x' });
  await relay.syncCompany(CO);
  clock += 31 * 60 * 1000; await relay.syncCompany(CO);
  puts = srv.s.puts.filter(p => p.cid === STOP);
  assert.deepEqual(puts.slice(2).map(p => p.push), [false, false], '同じ日に増えても push しない（中身だけ送り直す）');
  clock += 24 * 60 * 60 * 1000;
  await relay.syncCompany(CO); await relay.syncCompany(CO);
  puts = srv.s.puts.filter(p => p.cid === STOP);
  assert.deepEqual(puts.slice(4).map(p => p.push), [true, true], '翌日に全員へ 1 回だけ催促');
  h.agents = [{ id: 'g1', name: '秘書', status: 'idle' }];
  await relay.syncCompany(CO);
  assert.ok(srv.s.cards.has(`${b1}|${STOP}`), '1 回の 0 人では残る');
  h.agents = [{ id: 'g1', name: '秘書', ...hardErr }];
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.filter(p => p.cid === STOP && p.push).length, 4, '揺れで戻っても push し直さない');
  h.agents = [{ id: 'g1', name: '秘書', status: 'idle' }];
  await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.ok(!srv.s.cards.has(`${b1}|${STOP}`) && !srv.s.cards.has(`${b2}|${STOP}`), '2 回続けて 0 人で消える');
  h.agents = [{ id: 'g1', name: '秘書', ...hardErr }];
  await relay.syncCompany(CO);
  clock += 31 * 60 * 1000; await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.filter(p => p.cid === STOP).slice(-2).map(p => p.push), [true, true], '次の止まりは新しい始まりとして push');
});

test('止まり: 入れた最初の回からもう止まっている時は push しない・担当の一覧が読めない回は消さない', async () => {
  const b1 = await bind('u1');
  h.agents = [{ id: 'g1', name: '秘書', ...hardErr }];
  await relay.syncCompany(CO);
  clock += 31 * 60 * 1000; await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.filter(p => p.cid === STOP).map(p => p.push), [false]);
  const list = ctx.agents.list;
  ctx.agents.list = async () => { throw new Error('down'); };
  await relay.syncCompany(CO); await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.ok(srv.s.cards.has(`${b1}|${STOP}`), '読めない回は何回でも消さない');
  assert.equal(srv.s.deletes.filter(d => d.cid === STOP).length, 0);
  ctx.agents.list = list;
});

test('止まり: 利用枠の守り・枠は、戻らないまま 6 時間たつまで出さない（出す時は待つ・別の手の選択肢）・途中で戻れば出さない', async () => {
  const b1 = await bind('u1');
  await relay.syncCompany(CO); // 専用の初回の印
  h.agents = [{ id: 'g1', name: '秘書', ...guardErr }, { id: 'g2', name: 'Mail', status: 'error', errorReason: "You've hit your usage limit" }];
  await relay.syncCompany(CO);
  clock += 5 * 60 * 60 * 1000; await relay.syncCompany(CO);
  assert.equal(srv.s.puts.filter(p => p.cid === STOP).length, 0, '6 時間たつまでは出さない');
  clock += 60 * 60 * 1000; await relay.syncCompany(CO);
  const puts = srv.s.puts.filter(p => p.cid === STOP);
  assert.deepEqual(puts.map(p => p.push), [true], '戻らないまま 6 時間たった回に、始まりとして 1 回 push');
  const s = JSON.stringify(srv.s.cards.get(`${b1}|${STOP}`).card);
  assert.match(s, /秘書: 利用枠が上限に近いので、守りが担当の起動を止めています（[0-9/ :]+ から戻っていません）/);
  assert.match(s, /Mail: AI の利用枠の上限に当たりました/);
  assert.match(s, /枠が戻るのを待つ: 「閉じる」を押します。/);
  assert.match(s, /秘書に別の手を探させる: 「秘書と話す」を押して/);
  assert.doesNotMatch(s, /token=abc|\/home\/x|AI Office guard|秘書に調べて直させる/);
  // 別の会社の頃合い: 戻った担当（idle）は次の止まりで最初から数え直す
  h.agents = [{ id: 'g1', name: '秘書', status: 'idle' }];
  await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.ok(!srv.s.cards.has(`${b1}|${STOP}`));
  h.agents = [{ id: 'g1', name: '秘書', ...guardErr }];
  clock += 60 * 1000; await relay.syncCompany(CO);
  clock += 60 * 60 * 1000; await relay.syncCompany(CO);
  assert.ok(!srv.s.cards.has(`${b1}|${STOP}`), '戻ってからまた止まった担当は、また 6 時間待つ');
});

test('止まり: 「秘書と話す」の相手（設定の秘書）が止まっている時は、秘書に頼む選択肢を出さず、そのことを書く', async () => {
  const b1 = await bind('u1');
  relay = createRelay({ ctx, notifyFor: async () => createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY }), decisionsFor: async () => createDecisionsClient({ baseUrl: srv.url }), now: () => clock, judgeCards: false, talkFor: async () => 'g1' });
  await relay.syncCompany(CO); // 専用の初回の印
  h.agents = [{ id: 'g1', name: '秘書', ...hardErr }, { id: 'g2', name: 'Mail', ...hardErr }];
  await relay.syncCompany(CO);
  clock += 31 * 60 * 1000; await relay.syncCompany(CO);
  const s = JSON.stringify(srv.s.cards.get(`${b1}|${STOP}`).card);
  assert.equal(h.created?.length || 0, 0, '秘書が止まっている時は、秘書に直させる課題を作らない');
  assert.match(s, /秘書も止まっています（起動の時に渡す中身が大きすぎて、担当を起動できません）。今「秘書と話す」で送っても、秘書が戻るまで返事はありません。/);
  assert.doesNotMatch(s, /秘書に調べて直させる/);
  assert.match(s, /止めたままにする: 「閉じる」を押します。/);
});

test('止まり（0.18.0）: 30 分たっても戻らないエラーの担当は、秘書あての課題を 1 件作って直させ、カードは「秘書に直させています」の報告にする（持ち主に決めさせない）', async () => {
  const b1 = await bind('u1');
  relay = createRelay({ ctx, notifyFor: async () => createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY }), decisionsFor: async () => createDecisionsClient({ baseUrl: srv.url }), now: () => clock, judgeCards: false, talkFor: async () => 'sec' });
  await relay.syncCompany(CO); // 専用の初回の印
  h.agents = [{ id: 'sec', name: '秘書', status: 'idle' }, { id: 'g2', name: 'Blog Schedule', status: 'error', errorReason: 'Process exited with code 1' }];
  await relay.syncCompany(CO);
  assert.equal(h.created?.length || 0, 0, '止まった直後は作らない');
  clock += 31 * 60 * 1000; await relay.syncCompany(CO);
  assert.equal(h.created.length, 1);
  assert.deepEqual([h.created[0].assigneeAgentId, h.created[0].status, h.created[0].originKind], ['sec', 'todo', 'plugin:aioffice.mobile:stopped-fix']);
  assert.match(h.created[0].title, /止まった担当を直す: Blog Schedule/);
  const s = JSON.stringify(srv.s.cards.get(`${b1}|${STOP}`).card);
  assert.match(s, /秘書に直させています/);
  assert.match(s, /秘書が直しています（T-N1）/);
  assert.doesNotMatch(s, /決めてください|止めたままにする/, '持ち主に「直すか止めたままにするか」を聞かない');
  assert.equal(srv.s.puts.filter(p => p.cid === STOP && p.push).length, 0, '秘書が全部を直している時は鳴らさない');
  await relay.syncCompany(CO); clock += 60 * 60 * 1000; await relay.syncCompany(CO);
  assert.equal(h.created.length, 1, '同じ止まりには 1 件だけ');
  // 秘書が起こして実行中 → また失敗: 課題が開いている間は作り直さない
  h.issues.push({ id: 'n1', identifier: 'T-N1', status: 'in_progress' });
  h.agents[1] = { id: 'g2', name: 'Blog Schedule', status: 'running' };
  await relay.syncCompany(CO);
  h.agents[1] = { id: 'g2', name: 'Blog Schedule', status: 'error', errorReason: 'x' };
  await relay.syncCompany(CO); clock += 31 * 60 * 1000; await relay.syncCompany(CO);
  assert.equal(h.created.length, 1, '開いている課題があれば作らない');
  // 秘書が課題を閉じても、作ってから 24 時間は作り直さない（今までの選べる事を出す）
  h.issues.find(i => i.id === 'n1').status = 'done';
  await relay.syncCompany(CO);
  assert.equal(h.created.length, 1);
  assert.match(JSON.stringify(srv.s.cards.get(`${b1}|${STOP}`).card), /秘書に調べて直させる/);
  clock += 24 * 60 * 60 * 1000; await relay.syncCompany(CO);
  assert.equal(h.created.length, 2, '24 時間たって止まったままなら、新しい課題');
});

test('止まり（0.18.0）: 課題を作る前の記録が書けない回は作らない・作るのが落ちた回は今までの選べる事を出し、作りかけは出どころの id で見つける', async () => {
  const b1 = await bind('u1');
  relay = createRelay({ ctx, notifyFor: async () => createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY }), decisionsFor: async () => createDecisionsClient({ baseUrl: srv.url }), now: () => clock, judgeCards: false, talkFor: async () => 'sec' });
  await relay.syncCompany(CO);
  h.agents = [{ id: 'sec', name: '秘書', status: 'idle' }, { id: 'g2', name: 'Mail', status: 'error', errorReason: 'x' }];
  await relay.syncCompany(CO);
  const set = ctx.state.set;
  ctx.state.set = async (x, v) => { if (x.stateKey === 'stoppedFix') throw new Error('state down'); return set(x, v); };
  clock += 31 * 60 * 1000; await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.equal(h.created?.length || 0, 0, '記録が書けない回は作らない（作った後に覚えられず積まれるのを防ぐ）');
  ctx.state.set = set;
  const create = ctx.issues.create;
  ctx.issues.create = async () => { throw new Error('timeout'); };
  await relay.syncCompany(CO);
  assert.match(JSON.stringify(srv.s.cards.get(`${b1}|${STOP}`).card), /秘書に直させています/, '作りかけの間は直している扱い');
  // 実は作られていた（時間切れでも作られた）: 次の回に出どころの id で見つけて結び付け、作り直さない
  const orig = (await ctx.state.get({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'stoppedFix' }))?.g2?.originId;
  h.issues.push({ id: 'z1', identifier: 'T-Z1', status: 'todo', originKind: 'plugin:aioffice.mobile:stopped-fix', originId: orig });
  ctx.issues.create = create;
  await relay.syncCompany(CO);
  assert.equal(h.created?.length || 0, 0, '見つけた物は作り直さない');
  assert.match(JSON.stringify(srv.s.cards.get(`${b1}|${STOP}`).card), /秘書が直しています（T-Z1）/);
});

test('止まり（0.18.0）: 作るのが落ちて 10 分たっても見つからない時は、直している扱いをやめて今までの選べる事を出す', async () => {
  const b1 = await bind('u1');
  relay = createRelay({ ctx, notifyFor: async () => createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY }), decisionsFor: async () => createDecisionsClient({ baseUrl: srv.url }), now: () => clock, judgeCards: false, talkFor: async () => 'sec' });
  await relay.syncCompany(CO);
  h.agents = [{ id: 'sec', name: '秘書', status: 'idle' }, { id: 'g2', name: 'Mail', status: 'error', errorReason: 'x' }];
  await relay.syncCompany(CO);
  const create = ctx.issues.create;
  ctx.issues.create = async () => { throw new Error('timeout'); };
  clock += 31 * 60 * 1000; await relay.syncCompany(CO);
  clock += 11 * 60 * 1000; await relay.syncCompany(CO); await relay.syncCompany(CO);
  const s = JSON.stringify(srv.s.cards.get(`${b1}|${STOP}`).card);
  assert.doesNotMatch(s, /秘書に直させています/);
  assert.match(s, /秘書に調べて直させる/, '今までの選べる事に戻る');
  ctx.issues.create = create;
});

// ---- TestFlight の指摘（F1・F2・F3・F5）: 前提・選択肢の説明・出どころ・話す相手 ----
// 期限の見張り（開発元の運用の部品）が作るカードの課題と問いと同じ形
const watchCard = () => {
  const lead = '期限 2026-11-28 10:00 を過ぎました。担当の今の状態: 止まっている（blocked）・最後のコメント「先方の返事待ち」';
  const detail = ['推奨: 自分でやる（担当が止まっていて、人の操作が要る見込みがある）', '元の課題: [T-12](https://pc.example/T/issues/T-12)（請求書の再発行）'].join('\n');
  const title = '期限を過ぎた: 請求書の再発行';
  return {
    issue: { title, description: `${lead}\n${detail}\nこの課題は期限の見張り（ops/deadline-watch.mjs）が作りました。下の問いに答えると、見張りが次の回（15 分以内）に扱い、この課題を閉じます。` },
    interaction: { kind: 'ask_user_questions', title, continuationPolicy: 'none', payload: { version: 1, questions: [{ id: 'deadline', prompt: `${lead}\nT-12「請求書の再発行」をどうしますか`, helpText: detail, selectionMode: 'single', required: true, options: [
      { id: 'wait', label: '担当に任せて待つ', description: '担当に任せる。見張りはこの課題の期限切れの知らせをもう出さない' },
      { id: 'self', label: '自分でやる（推奨）', description: '見張りの起こし直しと知らせを止める。元の課題はあなたが進める' },
      { id: 'extend', label: '期限を延ばす（新しい期限を YYYY-MM-DD HH:MM で書く）', freeText: true, description: '元の課題の期限を書き換え、見張りを数え直す' },
    ] }] } },
  };
};
test('期限の見張りのカード: 前提は元の課題（本文の「元の課題」）から作り、話す相手は元の課題の担当・選択肢に説明・出どころは secretary', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  h.agents.push({ id: 'g2', name: '経理' });
  const orig = { id: 'o1', identifier: 'T-12', title: '請求書の再発行', status: 'blocked', assigneeAgentId: 'g2', updatedAt: '2026-11-28T00:00:00Z', description: '期限: 2026-11-28 10:00\n取引先から請求書の宛名の直しを頼まれた。再発行して送る。' };
  const c = watchCard();
  h.issues.push(orig, { id: 'card1', identifier: 'T-99', title: c.issue.title, status: 'todo', assigneeAgentId: null, updatedAt: '2026-11-28T03:00:00Z', description: c.issue.description });
  h.comments.o1 = [{ id: 'm1', authorAgentId: 'g2', authorType: 'agent', body: '宛名を直した請求書を作りました。\n結論: 先方の返事待ち', createdAt: '2026-11-28T01:00:00Z' }];
  // 見張りの鍵の担当が作った問い（話す相手にしてはいけない）
  h.interactions.push({ id: 'dq1', issueId: 'card1', status: 'pending', createdByAgentId: 'g1', createdAt: '2026-11-28T03:00:00Z', ...c.interaction });
  await relay.syncCompany(CO);
  const card = srv.s.cards.get(`${b1}|interaction:co1:dq1`).card;
  assert.equal(card.origin, 'secretary');
  assert.deepEqual(card.requestedBy, { agentId: 'g2' }, '話す相手は元の課題の担当（見張りの鍵の担当ではない・F5）');
  assert.match(card.from, /経理/);
  assert.match(card.brief.what, /^T-12 請求書の再発行\n取引先から請求書の宛名の直し/);
  assert.equal(card.brief.history, '経理: 結論: 先方の返事待ち');
  assert.match(card.brief.now, /^期限 2026-11-28 10:00 を過ぎました。\n状態: 止まっている（blocked）・担当: 経理$/);
  assert.match(card.brief.ask, /^T-12「請求書の再発行」をどうしますか$/);
  const all = Object.values(card.brief).join('\n');
  assert.doesNotMatch(all, /期限の見張り/, '見張りの決まり文句を入れない');
  assert.equal(all.split('先方の返事待ち').length - 1, 1, '同じ文を 2 回出さない');
  assert.deepEqual(card.actions.filter(a => !a.id.startsWith('aio:')).map(a => !!a.description), [true, true, true], '選択肢ごとに説明');
  assert.equal(card.actions[0].label, '担当に任せて待つ');
  assert.equal(card.actions[1].label, '自分でやる（推奨）');
  // 問いの文は brief に全部出ているので body のまま（新しいアプリは落とす）。補足（推奨の行など）は brief に無いので全文の field で残す（PR #267 のレビュー P1）
  assert.deepEqual(card.sections.map(s => [s.kind, s.label]), [['body', 'Question'], ['body', '詳細（全文）'], ['body', 'Options']]);
  // 前提は押した時の照合に入れない（コメントが増えても押せる）
  h.comments.o1.push({ id: 'm2', authorAgentId: 'g2', authorType: 'agent', body: '追記', createdAt: '2026-11-28T02:00:00Z' });
  const a = await press({ bindingId: b1, cardId: 'interaction:co1:dq1', actionId: 'self' });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
});

test('普通の質問: 問いの全文を決めてほしい事にし（今の欄に混ぜない）、brief に収まらない補足・選択肢の長い説明は全文の節で残す（PR #267 のレビュー P1・P2）', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  h.issues.push({ id: 'is1', identifier: 'T-7', title: '仕入れ先を決める', status: 'in_progress', assigneeAgentId: null, updatedAt: '2026-11-22T00:00:00Z', description: '展示会の備品の仕入れ先を決める' });
  const prompt = '次の 2 社から選んでください。\nA 社: 3 万円・納期 3 日\nB 社: 2 万円・納期 10 日\nどちらにしますか';
  const longDesc = `A 社に発注する。${'納期を守れる実績がある。'.repeat(15)}`;
  h.interactions.push(question({ addresseeUserId: null, payload: { version: 1, questions: [{ id: 'which', prompt, helpText: '先方は来週月曜の展示会に使う。B 社だと間に合わない', selectionMode: 'single', options: [{ id: 'a', label: 'A 社', description: longDesc }, { id: 'b', label: 'B 社' }] }] } }));
  await relay.syncCompany(CO);
  const card = srv.s.cards.get(`${b1}|interaction:co1:q1`).card;
  assert.ok(card.brief, '前提は付く');
  assert.equal(card.brief.ask, prompt, '問いの全文が決めてほしい事');
  assert.doesNotMatch(card.brief.now, /2 社|A 社|B 社/, '比べる材料を今の欄に入れない');
  assert.match(card.brief.now, /^状態: 作業中（in_progress）/);
  // 新しいアプリが brief で落とすのは full の無い body の節だけ。brief に無い補足・長い説明は body + full で全文が残る（押すボタンより上に出る）
  const kept = card.sections.filter(s => s.kind !== 'body' || s.full === true).map(s => s.text).join('\n');
  assert.match(kept, /B 社だと間に合わない/);
  assert.ok(kept.includes(longDesc), '選択肢の説明は 80 字で切らず全文');
  assert.ok(card.actions.find(a => a.id === 'a').description.endsWith('…'));
  assert.ok(card.sections.every(s => s.kind === 'body'), '前提の節は body のまま（ボタンより上）');
  assert.ok(card.sections.every(s => (s.label === 'Question') === (s.full !== true)), '問いの文だけ full 無し（brief に全部出ている）');
});

test('前提の読みは 1 回 20 件まで・課題が動かなければ読み直さない', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  for (let n = 1; n <= 25; n++) { h.issues.push({ id: `p${n}`, identifier: `T-${n}`, title: `課題 ${n}`, status: 'in_progress', updatedAt: '2026-11-10T00:00:00Z', description: `本文 ${n}` }); h.interactions.push(question({ id: `pq${n}`, issueId: `p${n}`, addresseeUserId: null })); }
  let reads = 0; const orig = ctx.issues.listComments; ctx.issues.listComments = async (...x) => { reads++; return orig(...x); };
  await relay.syncCompany(CO);
  assert.equal(reads, 20);
  const withBrief = () => [...srv.s.cards.entries()].filter(([k, v]) => k.startsWith(`${b1}|`) && v.card.brief).length;
  assert.equal(withBrief(), 20);
  reads = 0; clock += 60 * 1000; await relay.syncCompany(CO);
  assert.equal(reads, 5, '残りだけを読む'); assert.equal(withBrief(), 25);
  reads = 0; clock += 60 * 1000; await relay.syncCompany(CO);
  assert.equal(reads, 0, '動いていない課題は読み直さない');
});

test('記述だけの質問: 「担当に任せる」「自分でやる」を補い、押すと自由に書く選択肢に決まった文で答える（F5）', async () => {
  const { QUESTION_SYNTH_ANSWERS } = await import('../plugins/mobile/src/cards.mjs');
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  h.interactions.push(question({ payload: { version: 1, questions: [{ id: 'how', prompt: 'どう進めますか', selectionMode: 'single', options: [{ id: 'text', label: '答え', freeText: true }] }] } }));
  await relay.syncCompany(CO);
  const card = srv.s.cards.get(`${b1}|interaction:co1:q1`).card;
  assert.deepEqual(card.actions.map(x => x.id), ['q:delegate', 'q:self', 'text', 'aio:none']);
  assert.ok(card.actions.slice(0, 2).every(x => x.description));
  const a = await press({ bindingId: b1, actionId: 'q:self' });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.deepEqual(srv.s.responded[0].answers, [{ questionId: 'how', optionIds: ['text'], otherText: QUESTION_SYNTH_ANSWERS['q:self'] }]);
});

test('出どころ: お知らせは report・判断は secretary（前の origin.issueId は originIssueId）', async () => {
  const b1 = await bind('u1');
  h.interactions.push({ id: 'i1', issueId: 'is1', kind: 'request_confirmation', status: 'pending', title: '公開してよいか', payload: { prompt: '公開してよいか' }, createdAt: '2026-11-10T00:00:00Z' });
  await relay.syncCompany(CO);
  const card = srv.s.cards.get(`${b1}|interaction:co1:i1`).card;
  assert.equal(card.origin, 'secretary'); assert.equal(card.originIssueId, 'is1');
  const { decorate, keyNoticeCard } = await import('../plugins/mobile/src/cards.mjs');
  assert.equal(decorate(keyNoticeCard({ id: 'key:u1', state: 'none' })).origin, 'report');
  assert.equal(decorate({ id: 'oq:abc', kind: 'interaction', actions: [] }).origin, undefined, '外の質問には付けない（アプリが id で見分ける）');
});

test('「Paperclip で答える」お知らせは、入れた時に溜まっていた質問を一度に鳴らさず、後から出た質問だけ push する', async () => {
  const b1 = await bind('u1');
  // アプリで答えられない形（問いが 5 つ以上）の質問
  const two = { questions: Array.from({ length: 5 }, (_, k) => ({ id: `q${k}`, prompt: `P${k}`, selectionMode: 'single', options: [{ id: 'x', label: 'X' }] })) };
  await relay.syncCompany(CO); // 入れた最初の回
  h.interactions.push(question({ id: 'old', addresseeUserId: null, payload: two, createdAt: new Date(clock - 86400000).toISOString() }));
  clock += 60 * 1000; await relay.syncCompany(CO);
  h.interactions.push(question({ id: 'new', addresseeUserId: null, payload: two, createdAt: new Date(clock).toISOString() }));
  clock += 60 * 1000; await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.filter(p => p.bid === b1).map(p => [p.cid, p.push]), [['interaction:co1:old', false], ['interaction:co1:new', true]]);
});

// ---- TestFlight の指摘 2026-12-01: 課題の連問をアプリで答える（G1）・話す相手は課題の担当（G2）・お知らせの番号を重ねない（G3） ----
const multiQ = (over = {}) => question({
  id: 'mq', addresseeUserId: null, createdByAgentId: 'ad',
  payload: { version: 1, questions: [
    { id: 'tpl', prompt: '配る見本のテンプレートに、素材を入れますか？', helpText: '見本は社外にも配ります', selectionMode: 'single', options: [{ id: 'yes', label: '入れる（推奨）', description: '見本に素材が入る' }, { id: 'no', label: '入れない' }, { id: 'say', label: '自分で書く', freeText: true }] },
    { id: 'voice', prompt: '声は、どの方針にしますか？', selectionMode: 'multi', options: [{ id: 'calm', label: '落ち着いた声' }, { id: 'bright', label: '明るい声' }] },
  ] },
  ...over,
});
const answersOf = (sel, free = {}) => ({ inputs: { ...Object.fromEntries(Object.entries(sel).map(([q, v]) => [`sel:${q}`, JSON.stringify(v)])), ...Object.fromEntries(Object.entries(free).map(([q, v]) => [`free:${q}`, v])) } });

test('連問: 問いが 2 つの質問を 1 問 1 画面の card にし、全部そろえた答えを 1 回で本体の respond に渡す（G1）', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  h.interactions.push(multiQ());
  await relay.syncCompany(CO);
  const card = srv.s.cards.get(`${b1}|interaction:co1:mq`).card;
  assert.equal(card.kind, 'interaction');
  assert.deepEqual(card.actions.map(x => x.id), ['oq:answers'], '「どれでもない」などの共通の操作は付けない');
  assert.deepEqual(card.questions[0], {
    id: 'tpl', text: '配る見本のテンプレートに、素材を入れますか？', help: '見本は社外にも配ります',
    options: [{ id: 'yes', label: '入れる', description: '見本に素材が入る' }, { id: 'no', label: '入れない' }],
    multiSelect: false, allowFreeText: true, freeLabel: '「自分で書く」を選ぶ時だけ: 答えの文を書く', freePlaceholder: '答えの文を書く', freeIsChoice: true, recommended: 'yes',
  });
  assert.equal(card.questions[1].multiSelect, true); assert.equal(card.questions[1].allowFreeText, false);
  // 足りない問いがあれば断り、本体には何も渡さない（使った印も付けないので、そろえて押し直せる）
  const short = await press({ bindingId: b1, actionId: 'oq:answers', values: answersOf({ tpl: ['yes'] }) });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(short.id), { ok: false, reason: 'incomplete-answers' });
  // 1 つを選ぶ問いで、選んだ物と書いた文の両方は断る・知らない選択肢も断る
  const both = await press({ bindingId: b1, actionId: 'oq:answers', values: answersOf({ tpl: ['yes'], voice: ['calm'] }, { tpl: '別の案' }) });
  const bad = await press({ bindingId: b1, actionId: 'oq:answers', values: answersOf({ tpl: ['zzz'], voice: ['calm'] }) });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(both.id), { ok: false, reason: 'invalid-answers' });
  assert.deepEqual(srv.s.results.get(bad.id), { ok: false, reason: 'invalid-answers' });
  assert.equal(srv.s.responded.length, 0);
  // 書いた文は、自由に書く選択肢の id と otherText にする。複数を選べる問いは 2 つ選べる
  const ok = await press({ bindingId: b1, actionId: 'oq:answers', values: answersOf({ tpl: [], voice: ['calm', 'bright'] }, { tpl: '素材は後で決める' }) });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(ok.id), { ok: true });
  assert.equal(srv.s.history.length,1);
  assert.equal(srv.s.history[0].decision,'落ち着いた声、明るい声');
  assert.ok(!JSON.stringify(srv.s.history).includes('素材は後で決める'));
  assert.deepEqual(srv.s.responded, [{ issueId: 'is1', id: 'mq', user: 'u1', answers: [
    { questionId: 'tpl', optionIds: ['say'], otherText: '素材は後で決める' },
    { questionId: 'voice', optionIds: ['calm', 'bright'] },
  ] }]);
});

test('連問: 中身が変わった後の押しは断る（押した時の照合を崩さない）・key の無い人には送らない', async () => {
  const b1 = await bind('u1');
  await bind('u2');
  await withDecisionKey('u1');
  h.interactions.push(multiQ());
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => p.bid), [b1]);
  const old = await press({ bindingId: b1, actionId: 'oq:answers', values: answersOf({ tpl: ['no'], voice: ['calm'] }) });
  h.interactions[0].payload.questions[1].options.push({ id: 'soft', label: '柔らかい声' });
  clock += 60 * 1000; await relay.syncCompany(CO);
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(old.id), { ok: false, reason: 'stale' });
  assert.equal(srv.s.responded.length, 0);
});

test('話す相手: 質問を作った担当でなく課題の担当。受け付けの担当の課題は子の課題の担当・担当のいない課題も子の課題の担当（G2）', async () => {
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  h.agents = [{ id: 'ad', name: 'Admin' }, { id: 'g1', name: '事務担当' }, { id: 'g2', name: '制作担当' }, { id: 'g3', name: '広報担当' }];
  const routed = 'ほかの会社の [X-5](https://pc.example/X/issues/X-5) を、受け渡し係が「回し先: 本部」で渡しました。\n本文';
  h.issues = [
    { id: 'is1', status: 'in_progress', assigneeAgentId: 'g1' }, // 担当がいる
    { id: 'is2', status: 'in_progress', assigneeAgentId: 'ad', description: routed }, // 受け付けの担当が受けて、子を回した
    // 子は止まっている（blocked）: 動いている子（todo・in_progress）の親の問いは 0.20.1 から受信箱に出さないので、話す相手は止まった子で確かめる
    { id: 'is2c', status: 'blocked', parentId: 'is2', assigneeAgentId: 'g2', updatedAt: '2026-11-30T00:00:00Z' },
    { id: 'is3', status: 'in_progress' }, // 担当がいない
    { id: 'is3c', status: 'blocked', parentId: 'is3', assigneeAgentId: 'g3', updatedAt: '2026-11-30T00:00:00Z' },
    { id: 'is4', status: 'in_progress' }, // 担当も子も無い
  ];
  h.interactions.push(multiQ({ id: 'm1', issueId: 'is1' }), multiQ({ id: 'm2', issueId: 'is2' }), multiQ({ id: 'm3', issueId: 'is3' }), multiQ({ id: 'm4', issueId: 'is4' }));
  await relay.syncCompany(CO);
  const talkOf = id => { const c = srv.s.cards.get(`${b1}|interaction:co1:${id}`).card; return [c.requestedBy?.agentId, c.from]; };
  assert.deepEqual(talkOf('m1'), ['g1', '見本の会社 · 事務担当']);
  assert.deepEqual(talkOf('m2'), ['g2', '見本の会社 · 制作担当']);
  assert.deepEqual(talkOf('m3'), ['g3', '見本の会社 · 広報担当']);
  assert.deepEqual(talkOf('m4'), ['ad', '見本の会社 · Admin'], 'どれも無ければ質問を作った担当');
});

test('お知らせ（Paperclip で答える）の問いの行に番号を付けない（アプリが付ける・「1. 1.」と重ねない・G3）', async () => {
  const { questionLinkCard } = await import('../plugins/mobile/src/cards.mjs');
  const c = questionLinkCard({ id: 'q', kind: 'ask_user_questions', title: 'T', payload: { questions: [{ id: 'a', prompt: '配る見本は？' }, { id: 'b', prompt: '声は？' }] } }, { identifier: 'T-1', href: 'https://pc.example/T/issues/T-1' });
  assert.equal(c.sections[0].text, '配る見本は？\n声は？');
});

// ---- 受信箱の漏れ（0.10.5）: 項目ごとの可否の依頼を種類ごとに 1 枚・結びついた人が担当の課題を「あなたの番」に ----
const URL_BASE = 'https://pc.example/T';
const relayWith = (over = {}) => {
  const notify = createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY });
  const decisions = createDecisionsClient({ baseUrl: srv.url });
  relay = createRelay({ ctx, notifyFor: async () => notify, decisionsFor: async () => decisions, now: () => clock, issueUrlFor: async () => URL_BASE, judgeCards: false, ...over });
};
const verdictReq = (id, issueId, items, over = {}) => ({ id, issueId, kind: 'request_item_verdicts', status: 'pending', createdByAgentId: 'g1', createdAt: '2026-11-10T00:00:00Z',
  payload: { version: 1, prompt: '書かない判断でよいか確かめてください', items: items.map(x => ({ id: x, label: `候補 ${x}`, description: `${x} は既に書いた記事と重なるので書かない` })) }, ...over });
const blogIssues = () => [
  { id: 'is1', identifier: 'T-1', status: 'in_progress', title: 'ブログ候補台帳の未調査を進める (毎時・5 件)', assigneeAgentId: 'g1' },
  { id: 'is2', identifier: 'T-2', status: 'in_progress', title: 'ブログ候補台帳の未調査を進める (1 日 3 回・10 件)', assigneeAgentId: 'g1' },
  { id: 'is3', identifier: 'T-3', status: 'todo', title: '見積の項目を確かめる', assigneeAgentId: 'g1' },
];
const verdictKeys = async () => Object.keys(await sentOf()).filter(k => k.includes(':verdicts.'));

test('0.10.8: 項目ごとの可否の依頼を、題の括弧を除いた題と担当で種類ごとに 1 枚にし、5 つずつのページの問い・一覧で見る（https）を出す', async () => {
  relayWith();
  const b1 = await bind('u1');
  await bind('u2');
  await withDecisionKey('u1');
  h.issues = blogIssues();
  h.interactions.push(
    verdictReq('v1', 'is1', ['a', 'b']),
    verdictReq('v2', 'is2', ['c', 'd', 'e', 'f', 'g'], { createdAt: '2026-11-10T01:00:00Z', result: { version: 1, outcome: 'resolved', complete: false, items: [{ id: 'c', verdict: 'approve' }] } }),
    verdictReq('v3', 'is3', ['x'], { createdAt: '2026-11-10T02:00:00Z' }),
    verdictReq('v4', 'is1', ['z'], { status: 'answered' }),
  );
  await relay.syncCompany(CO);
  const keys = await verdictKeys();
  assert.equal(keys.length, 2, 'ブログの 2 つの題は 1 枚・見積は別の 1 枚');
  const cards = keys.map(k => srv.s.cards.get(`${b1}|${k}`).card);
  const blog = cards.find(c => c.title.includes('ブログ'));
  assert.equal(blog.title, '確認待ちの項目 6 件 — ブログ候補台帳の未調査を進める（1/2 ページ）', '答えの済んだ項目 c と、答えの済んだ依頼 v4 は数えない');
  assert.equal(blog.kind, 'interaction');
  assert.equal(blog.origin, 'secretary');
  assert.deepEqual(blog.actions.map(a => a.id), ['oq:answers'], '「どれでもない」などの共通の操作は付けない');
  assert.deepEqual(blog.questions.map(q => q.text.split('　')[1]), ['候補 a', '候補 b', '候補 d', '候補 e', '候補 f']);
  assert.equal(blog.sections[0].text.split('\n').length, 5, 'このページの 5 つ');
  assert.deepEqual(blog.sections[1].url, { label: '一覧で見る', href: `${URL_BASE}/issues/T-1` });
  // 押せる card は key を持つ人だけ・初めて入れた回は push しない
  assert.ok(srv.s.puts.filter(p => p.cid.includes(':verdicts.')).every(p => p.bid === b1 && p.push === false));
});

test('0.10.8: 5 つの答えを送ると、認める・認めない（理由つき）を依頼ごとに押した本人の key で本体へ渡し、あとでは後ろに回して次のページを出す', async () => {
  relayWith();
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  h.issues = blogIssues();
  h.interactions.push(verdictReq('v1', 'is1', ['a', 'b']), verdictReq('v2', 'is2', ['c', 'd'], { createdAt: '2026-11-10T01:00:00Z' }));
  srv.s.onVerdicts = rec => {
    const i = h.interactions.find(x => x.id === rec.id);
    i.result = { version: 1, outcome: 'resolved', complete: false, items: [...(i.result?.items || []), ...rec.verdicts.map(v => ({ id: v.id, verdict: v.verdict }))] };
    return 200;
  };
  await relay.syncCompany(CO);
  const [cardId] = await verdictKeys();
  const inputs = { 'sel:q0': '["approve"]', 'sel:q1': '[]', 'free:q1': '既に書いた記事とは主題が違う', 'sel:q2': '["later"]', 'sel:q3': '["approve"]' };
  const a = await press({ cardId, bindingId: b1, actionId: 'oq:answers', values: { inputs } });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.equal(srv.s.history[0].decision,'認める、認めない、あとで、認める');
  assert.ok(!JSON.stringify(srv.s.history).includes('既に書いた記事とは主題が違う'));
  assert.deepEqual(srv.s.verdicted, [
    { issueId: 'is1', id: 'v1', user: 'u1', verdicts: [{ id: 'a', verdict: 'approve' }, { id: 'b', verdict: 'reject', reason: '既に書いた記事とは主題が違う' }] },
    { issueId: 'is2', id: 'v2', user: 'u1', verdicts: [{ id: 'd', verdict: 'approve' }] },
  ]);
  // 次の回は、あとでにした c だけが残る
  await relay.syncCompany(CO);
  const next = srv.s.cards.get(`${b1}|${cardId}`).card;
  assert.equal(next.title, '確認待ちの項目 1 件 — ブログ候補台帳の未調査を進める');
  assert.deepEqual(next.questions.map(q => q.text.split('　')[1]), ['候補 c']);
  // 同じ操作の 2 回目は反映しない
  srv.s.results.delete(a.id);
  await relay.pollActions(CO);
  assert.equal(srv.s.verdicted.length, 2);
  // 答えがそろわない・形の違う答えは断る（本体へは渡さない）
  const bad = await press({ cardId, bindingId: b1, actionId: 'oq:answers', values: { inputs: { 'sel:q0': '["approve","later"]' } } });
  await relay.pollActions(CO);
  assert.equal(srv.s.results.get(bad.id).ok, false);
  assert.equal(srv.s.verdicted.length, 2);
});

test('0.10.8: 送った後に項目が変わった時の押しは断る（押した時の照合）・途中で断られたら「断られた」で返し card を残す', async () => {
  relayWith();
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  h.issues = blogIssues();
  h.interactions.push(verdictReq('v1', 'is1', ['a']), verdictReq('v2', 'is2', ['b'], { createdAt: '2026-11-10T01:00:00Z' }));
  await relay.syncCompany(CO);
  const [cardId] = await verdictKeys();
  h.interactions[1].payload.items.push({ id: 'b2', label: '候補 b2' });
  const inputs = { 'sel:q0': '["approve"]', 'sel:q1': '["approve"]' };
  const old = await press({ cardId, bindingId: b1, actionId: 'oq:answers', values: { inputs } });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(old.id), { ok: false, reason: 'stale' });
  assert.equal(srv.s.verdicted.length, 0);
  // 新しい版で押す。2 つ目の依頼が断られたら、1 つ目の分は本体に渡り、結果は「断られた」
  await relay.syncCompany(CO);
  srv.s.onVerdicts = rec => (rec.id === 'v2' ? 409 : 200);
  const again = await press({ cardId, bindingId: b1, actionId: 'oq:answers', values: { inputs: { ...inputs, 'sel:q2': '["later"]' } } });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(again.id), { ok: false, reason: 'host-refused' });
  assert.deepEqual(srv.s.verdicted.map(v => v.id), ['v1', 'v2']);
});

test('0.10.8: 答えを渡す口の無い会社・認めるのに理由が要る依頼は、押す操作の無い「一覧で見る」のお知らせにする（key の無い人にも出す）・一括を断る依頼は 1 つずつ答えられる', async () => {
  relayWith({ decisionsFor: async () => null });
  const b1 = await bind('u1');
  h.issues = blogIssues();
  h.interactions.push(verdictReq('v1', 'is1', ['a']));
  await relay.syncCompany(CO);
  const [k] = await verdictKeys();
  const c = srv.s.cards.get(`${b1}|${k}`).card;
  assert.equal(c.kind, 'notice');
  assert.equal(c.answerOnWeb, true);
  assert.equal(c.origin, 'secretary');
  assert.deepEqual(c.actions, []);
  assert.deepEqual(c.sections.at(-1).url, { label: '一覧で見る', href: `${URL_BASE}/issues/T-1` });
  relayWith();
  await withDecisionKey('u1');
  h.interactions[0].payload.allowBulkApprove = false;
  await relay.syncCompany(CO);
  assert.equal(srv.s.cards.get(`${b1}|${k}`).card.kind, 'interaction');
  h.interactions[0].payload.requireReasonOn = ['approve'];
  await relay.syncCompany(CO);
  assert.equal(srv.s.cards.get(`${b1}|${k}`).card.kind, 'notice');
});

test('0.10.5 A・B: 入れた時に既にあった種類は鳴らさず、入れた後に始まった種類だけ push する', async () => {
  relayWith();
  const b1 = await bind('u1');
  await withDecisionKey('u1');
  // 前の版で受信箱が動いていた会社（primed は立っている）に 0.10.5 を入れた
  await ctx.state.set({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'primed' }, true);
  h.issues = [...blogIssues(), { id: 'm1', identifier: 'T-9', status: 'in_review', title: '要対応: 【請求】11 月分', assigneeUserId: 'u1', createdAt: '2026-11-09T00:00:00Z' }];
  h.interactions.push(verdictReq('v1', 'is1', ['a']));
  await relay.syncCompany(CO);
  const first = srv.s.puts.filter(p => /:(verdicts|mine)\./.test(p.cid));
  assert.equal(first.length, 2);
  assert.ok(first.every(p => p.push === false), '入れた時にあった物は鳴らさない');
  // 入れた後に出た依頼で始まった種類は鳴らす
  clock += 60 * 1000;
  h.interactions.push(verdictReq('v9', 'is3', ['q'], { createdAt: new Date(clock).toISOString() }));
  h.issues.push({ id: 'm2', identifier: 'T-10', status: 'todo', title: '確認: 契約の更新', assigneeUserId: 'u1', createdAt: new Date(clock).toISOString() });
  await relay.syncCompany(CO);
  const later = srv.s.puts.slice(first.length).filter(p => /:(verdicts|mine)\./.test(p.cid) && p.push);
  assert.equal(later.length, 2);
  assert.ok(later.every(p => p.bid === b1));
});

test('0.10.5 B: 結びついた人が担当の課題（見直し待ち・未着手・止まり）を、題の頭ごとに 1 枚の「あなたの番」にする（本人にだけ・最新 5 件と件数）', async () => {
  relayWith();
  const b1 = await bind('u1');
  const b2 = await bind('u2');
  const mk = (n, over) => ({ id: `m${n}`, identifier: `T-${n}`, title: `要対応: 【件名 ${n}】`, status: 'in_review', assigneeUserId: 'u1', createdAt: `2026-11-0${n}T00:00:00Z`, ...over });
  h.issues = [
    mk(1), mk(2, { status: 'todo' }), mk(3, { status: 'blocked' }), mk(4), mk(5), mk(6), mk(7),
    mk(8, { status: 'in_progress' }), // 進行中は出さない
    { id: 'o1', identifier: 'T-20', title: '会議の資料を見る', status: 'todo', assigneeUserId: 'u1', originKind: 'manual', createdAt: '2026-11-01T00:00:00Z' },
    { id: 'o2', identifier: 'T-21', title: '要対応: 別の人の件', status: 'todo', assigneeUserId: 'u2', createdAt: '2026-11-01T00:00:00Z' },
    { id: 'o3', identifier: 'T-22', title: '要対応: 質問つき', status: 'in_review', assigneeUserId: 'u1', createdAt: '2026-11-01T00:00:00Z' },
    { id: 'o4', identifier: 'T-23', title: '要対応: 話', status: 'todo', assigneeUserId: 'u1', conversationAgentId: 'g1', createdAt: '2026-11-01T00:00:00Z' },
  ];
  h.interactions.push({ id: 'cq', issueId: 'o3', kind: 'request_confirmation', status: 'pending', title: '送ってよいですか', payload: { prompt: '送ってよいですか' }, createdAt: '2026-11-01T00:00:00Z' });
  await relay.syncCompany(CO);
  const mine = srv.s.puts.filter(p => p.cid.includes(':mine.'));
  const ofB1 = mine.filter(p => p.bid === b1).map(p => srv.s.cards.get(`${b1}|${p.cid}`).card);
  const ofB2 = mine.filter(p => p.bid === b2).map(p => srv.s.cards.get(`${b2}|${p.cid}`).card);
  assert.deepEqual(ofB1.map(c => c.title).sort(), ['あなたの番: そのほか 1 件', 'あなたの番: 要対応 7 件']);
  assert.deepEqual(ofB2.map(c => c.title), ['あなたの番: 要対応 1 件'], 'ほかの人の課題は、その人にだけ');
  const c = ofB1.find(x => x.title.includes('要対応'));
  assert.equal(c.kind, 'notice');
  assert.equal(c.origin, 'secretary');
  assert.deepEqual(c.actions, [], '状態を変える操作は付けない');
  assert.match(c.summary, /見直し待ち 5・未着手 1・止まり 1/);
  assert.deepEqual(c.sections[0].text.split('\n').map(l => l.split(' ')[0]), ['T-7', 'T-6', 'T-5', 'T-4', 'T-3'], '新しい順に 5 件');
  assert.deepEqual(c.sections[1].url, { label: '最新の課題を開く', href: `${URL_BASE}/issues/T-7` });
  assert.match(c.sections[1].text, /ほか 2 件/);
  assert.equal(c.links.length, 4, '「最新の課題を開く」と同じ T-7 は links に重ねない');
  assert.equal(c.links[0].url, `${URL_BASE}/issues/T-6`);
  // 片付いた（担当が外れた）課題は 2 回続けて見えなければ card ごと消える
  h.issues = h.issues.filter(i => !i.title.includes('会議'));
  await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.ok(srv.s.deletes.some(d => d.bid === b1 && d.cid.includes(':mine.')));
});

test('0.10.5 B: 承認のカードがある課題は「あなたの番」に出さない（件カードと同じ照合）', async () => {
  relayWith();
  const b1 = await bind('u1');
  h.issues = [
    { id: 'm1', identifier: 'T-31', status: 'in_review', title: '要対応: 発注の確認', assigneeUserId: 'u1', createdAt: '2026-11-01T00:00:00Z' },
    { id: 'm2', identifier: 'T-32', status: 'todo', title: '要対応: 返事を書く', assigneeUserId: 'u1', createdAt: '2026-11-01T00:00:00Z' },
    { id: 'm3', identifier: 'T-3', status: 'todo', title: '要対応: 番号の前方一致', assigneeUserId: 'u1', createdAt: '2026-11-01T00:00:00Z' },
  ];
  h.approvals.push({ id: 'ap1', type: 'request_board_approval', status: 'pending', payload: { title: 'T-31 の発注', summary: 'T-31 を送ってよいか' }, createdAt: '2026-11-01T00:00:00Z' });
  await relay.syncCompany(CO);
  const cards = srv.s.puts.filter(p => p.cid.includes(':mine.') && p.bid === b1).map(p => srv.s.cards.get(`${b1}|${p.cid}`).card);
  assert.deepEqual(cards.map(c => c.title), ['あなたの番: 要対応 2 件']);
  assert.equal(cards[0].sections[0].text.includes('T-31'), false);
  assert.match(cards[0].sections[0].text, /T-3 /, 'T-31 の承認で T-3 を外さない');
});

test('0.10.5 B: 題の頭は決まった語だけを種類にし、時刻・URL・fix(api) などは出どころの種類か「そのほか」・種類は 1 人に 6 つまで', async () => {
  const { mineGroupOf, mineCapOf, MINE_KINDS_MAX } = await import('../plugins/mobile/src/relay.mjs');
  assert.equal(mineGroupOf({ title: '要対応: 請求' }), '要対応');
  assert.equal(mineGroupOf({ title: '【確認】：契約' }), '確認');
  assert.equal(mineGroupOf({ title: '09:30 の会議' }), 'そのほか');
  assert.equal(mineGroupOf({ title: 'https://example.com/x を見る' }), 'そのほか');
  assert.equal(mineGroupOf({ title: 'fix(api): 落ちる' }), 'そのほか');
  assert.equal(mineGroupOf({ title: '09:30 の定例', originKind: 'routine_execution' }), '定期の仕事');
  assert.equal(mineGroupOf({ title: '資料', originKind: 'plugin:x:operation' }), 'そのほか', '知らない出どころの種類はそのまま出さない');
  assert.equal(MINE_KINDS_MAX, 6);
  assert.deepEqual([...mineCapOf({ a: 1, b: 2 })].sort(), ['a', 'b']);
  const kept = mineCapOf({ 要対応: 5, 確認: 4, 返信: 3, 承認: 3, 依頼: 2, 期限: 1, 通知: 1, そのほか: 1 });
  assert.deepEqual([...kept].sort(), ['依頼', '承認', '確認', '要対応', '返信'].sort(), '件数の多い 5 つ（「そのほか」は残す枠に数えない）');
  // 通しで: 8 種類ある人には 6 枚（5 種類と「そのほか」）だけ届く
  relayWith();
  const b1 = await bind('u1');
  const heads = ['要対応', '確認', '返信', '承認', '依頼', '期限', '通知', '重複'];
  h.issues = heads.map((w, n) => ({ id: `k${n}`, identifier: `T-${40 + n}`, status: 'todo', title: `${w}: 件 ${n}`, assigneeUserId: 'u1', createdAt: '2026-11-01T00:00:00Z' }));
  await relay.syncCompany(CO);
  const titles = srv.s.puts.filter(p => p.cid.includes(':mine.') && p.bid === b1).map(p => srv.s.cards.get(`${b1}|${p.cid}`).card.title);
  assert.equal(titles.length, 6);
  assert.ok(titles.includes('あなたの番: そのほか 3 件'));
});

test('0.10.5 B: あなたの番の push は、課題が人に渡された時（updatedAt）が入れた時より後の種類だけ', async () => {
  relayWith();
  const b1 = await bind('u1');
  await ctx.state.set({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'primed' }, true);
  h.issues = [{ id: 'old', identifier: 'T-50', status: 'todo', title: '要対応: 前からある', assigneeUserId: 'u1', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z' }];
  await relay.syncCompany(CO);
  assert.ok(srv.s.puts.filter(p => p.cid.includes(':mine.')).every(p => p.push === false));
  // 作られたのはずっと前だが、入れた後に人へ渡された（updatedAt が後）課題で始まった種類は鳴らす
  clock += 60 * 1000;
  const n0 = srv.s.puts.length;
  h.issues.push({ id: 'handed', identifier: 'T-51', status: 'todo', title: '確認: 前に作られた件', assigneeUserId: 'u1', createdAt: '2026-10-01T00:00:00Z', updatedAt: new Date(clock).toISOString() });
  // 入れた後に始まった種類でも、渡されたのが入れた時より前の課題だけなら鳴らさない
  h.issues.push({ id: 'stale', identifier: 'T-52', status: 'todo', title: '返信: 古い件', assigneeUserId: 'u1', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-02T00:00:00Z' });
  await relay.syncCompany(CO);
  const later = srv.s.puts.slice(n0).filter(p => p.cid.includes(':mine.') && p.bid === b1);
  const pushed = later.filter(p => p.push).map(p => srv.s.cards.get(`${b1}|${p.cid}`).card.title);
  assert.deepEqual(pushed, ['あなたの番: 確認 1 件']);
});

test('0.10.5: 判断の key の口の verdicts は、値の形が合う答えだけを { verdicts } で送る', async () => {
  const calls = [];
  const dc = createDecisionsClient({ baseUrl: 'https://pc.example', fetch: async (url, init) => { calls.push([url, init.method, JSON.parse(init.body)]); return { ok: true, status: 200, json: async () => ({}) }; } });
  await dc.verdicts('is 1', 'v/1', [{ id: 'a', verdict: 'approve' }, { id: 'b', verdict: 'maybe' }, { verdict: 'approve' }], 'k');
  assert.deepEqual(calls, [['https://pc.example/api/issues/is%201/interactions/v%2F1/verdicts', 'POST', { verdicts: [{ id: 'a', verdict: 'approve' }] }]]);
  await assert.rejects(dc.verdicts('i', 'v', [], 'k'));
  assert.deepEqual(DECISION_PATHS.verdicts('i', 'v'), ['POST', '/api/issues/i/interactions/v/verdicts']);
});

// ---- 0.16.0: 担当の AI が居ない件で押した時（範囲 docs/review/2026-12-07-stuck-not-pile-scope.md の 2） ----
test('件カード 0.16.0: 担当の AI が居ない件で「推奨で進める」を押すと、件を書いた担当を付けてから未着手に戻し、課題の id つきで起こす。付けられる担当が居なければ反映せずに断る', async () => {
  const [b1] = await caseSetup(['u1']);
  const ups = []; ctx.issues.update = async (id, patch) => { ups.push({ id, ...patch }); const is = h.issues.find(i => i.id === id); Object.assign(is, patch); return is; };
  h.issues.push(caseIssue('c1', { assigneeAgentId: null, assigneeUserId: 'u1' }), caseIssue('c2'), caseIssue('c3', { assigneeAgentId: null }));
  h.comments.c1 = [agentSays('m1', CASE_BODY)]; h.comments.c2 = [agentSays('m2', CASE_BODY)]; h.comments.c3 = [{ ...agentSays('m3', CASE_BODY), authorAgentId: 'gone' }];
  await relay.syncCompany(CO);
  await press({ cardId: 'interaction:co1:case.c1', bindingId: b1, actionId: 'case:go' });
  await press({ cardId: 'interaction:co1:case.c2', bindingId: b1, actionId: 'case:go' });
  await press({ cardId: 'interaction:co1:case.c3', bindingId: b1, actionId: 'case:go' });
  await relay.pollActions(CO);
  assert.deepEqual(ups, [{ id: 'c1', assigneeAgentId: 'g1', assigneeUserId: null }], '担当の AI が居ない件だけ、書いた担当を付ける（人の担当は外す）');
  assert.deepEqual(srv.s.moved.map(m => [m.issueId, m.status]), [['c1', 'todo'], ['c2', 'todo']]);
  assert.deepEqual(h.wakes.map(w => w.issueId), ['c1'], '付け直した件だけ起こす（担当が居た件は押した人の一言で起きる）');
  assert.deepEqual([...srv.s.results.values()].map(r => r.reason || 'ok'), ['ok', 'ok', 'no-agent'], '付けられる担当が居ない件は未着手に戻さない（誰も拾わず To Do に残さない）');
});

test('件カード 0.16.1: 定期実行の回の件で押した時、開いた課題が 200 件を超え、同じ定期実行の回が一覧の先頭 200 件に無くても、その回の担当を付ける', async () => {
  const [b1] = await caseSetup(['u1']);
  // 本体の一覧と同じく limit・offset で切る（offset は 2 回掛かる・12-08 に blocked が 198 件の会社があった）
  ctx.issues.list = async ({ status, limit, offset }) => hostWindow(h.issues.filter(i => i.status === status), { limit, offset });
  const ups = []; ctx.issues.update = async (id, patch) => { ups.push({ id, ...patch }); const is = h.issues.find(i => i.id === id); Object.assign(is, patch); return is; };
  for (let i = 0; i < 250; i++) h.issues.push(caseIssue(`f${i}`, { status: 'blocked' }));
  h.issues.push(caseIssue('c1', { assigneeAgentId: null, originKind: 'routine_execution', originId: 'R1' }));
  h.issues.push(caseIssue('run0', { status: 'blocked', assigneeAgentId: 'g1', originKind: 'routine_execution', originId: 'R1' }));
  h.comments.c1 = [{ ...agentSays('m1', CASE_BODY), authorAgentId: 'gone' }];
  await relay.syncCompany(CO);
  await press({ cardId: 'interaction:co1:case.c1', bindingId: b1, actionId: 'case:go' });
  await relay.pollActions(CO);
  assert.deepEqual(ups, [{ id: 'c1', assigneeAgentId: 'g1', assigneeUserId: null }], '同じ routine の開いた回（一覧の 251 件目）の担当を付ける');
  assert.deepEqual([...srv.s.results.values()].map(r => r.reason || 'ok'), ['ok']);
});

test('受信箱 0.16.1: 開いた課題がある状態で 200 件を超え、質問の付いた課題が一覧の 201 件目より後でも、カードにする（本体の口は offset が 2 回掛かる）', async () => {
  await bind('u1');
  ctx.issues.list = async ({ status, limit, offset }) => hostWindow(h.issues.filter(i => i.status === status), { limit, offset });
  for (let i = 0; i < 250; i++) h.issues.push({ id: `f${i}`, status: 'blocked' });
  h.issues.push({ id: 'late', status: 'blocked' });
  h.interactions.push({ id: 'i9', issueId: 'late', kind: 'request_confirmation', status: 'pending', title: '公開してよいか', payload: { version: 1, prompt: '公開してよいか' }, createdAt: '2026-11-10T00:00:00Z' });
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => p.cid), ['interaction:co1:i9'], '一覧の 251 件目の課題の質問もカードになる');
});

// ---- 親子: 子の課題が動いている間は、親の課題の問い・判断・件を受信箱に出さない（2026-12-22 持ち主「子の作業が動いているのに親を聞き直した」）----
const confirmOn = (id, issueId, extra = {}) => ({ id, issueId, kind: 'request_confirmation', status: 'pending', title: '送ってよいか', payload: { version: 1, prompt: '送ってよいか' }, createdAt: '2026-11-10T00:00:00Z', ...extra });
// 子の更新時刻（見本の時計 2026-11-11T00:00Z の 1 時間前 = 動いている子として数える内）
const FRESH = '2026-11-10T23:00:00Z';

test('親子: 子の課題が動いている（todo・in_progress で AI の担当つき）間は親の問いを出さず、出した card は取り下げる・子が閉じたら出す', async () => {
  const b1 = await bind('u1');
  h.issues = [{ id: 'p1', status: 'blocked' }, { id: 'p2', status: 'blocked' }];
  h.interactions.push(confirmOn('i1', 'p1'), confirmOn('i2', 'p2'));
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => p.cid).sort(), ['interaction:co1:i1', 'interaction:co1:i2']);
  // p1 の子が動き出す（AI の担当つき・in_progress）。p2 の子は人の担当で todo（AI は動いていない）
  h.issues.push({ id: 'k1', parentId: 'p1', status: 'in_progress', assigneeAgentId: 'g1', updatedAt: FRESH }, { id: 'k2', parentId: 'p2', status: 'todo', assigneeUserId: 'u1', updatedAt: FRESH });
  await relay.syncCompany(CO);
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: 'interaction:co1:i1' }], '子が動いている親の card は取り下げる');
  const asks = async () => Object.keys(await sentOf()).filter(k => /^interaction:co1:i\d$/.test(k)).sort();
  assert.deepEqual(await asks(), ['interaction:co1:i2'], '人の担当の子（AI が動いていない）の親は出したまま');
  // 子が閉じたら親の問いを出す
  h.issues.find(i => i.id === 'k1').status = 'done';
  await relay.syncCompany(CO);
  assert.deepEqual(await asks(), ['interaction:co1:i1', 'interaction:co1:i2']);
});

test('親子: 子が blocked・in_review・backlog の親（子が持ち主の答えを待つかもしれない）は隠さない・期限が 24 時間以内の判断は隠さない', async () => {
  await bind('u1');
  srv.s.userKeys.set('key-u1', 'u1');
  await relay.decisionKeys.set(CO, 'u1', { key: 'key-u1', expiresAt: '2026-12-01T00:00:00Z', grantedAt: new Date(clock - 1000).toISOString() });
  h.issues = [{ id: 'p1', status: 'blocked' }, { id: 'p2', status: 'blocked' }, { id: 'p3', status: 'blocked' }, { id: 'p4', status: 'blocked' },
    { id: 'k1', parentId: 'p1', status: 'blocked', assigneeAgentId: 'g1', updatedAt: FRESH }, { id: 'k2', parentId: 'p2', status: 'in_review', assigneeAgentId: 'g1', updatedAt: FRESH }, { id: 'k3', parentId: 'p3', status: 'backlog', assigneeAgentId: 'g1', updatedAt: FRESH },
    { id: 'k4', parentId: 'p4', status: 'in_progress', assigneeAgentId: 'g1', updatedAt: FRESH }];
  h.interactions.push(confirmOn('i1', 'p1'), confirmOn('i2', 'p2'), confirmOn('i3', 'p3'));
  srv.s.decisions.push(
    { id: 'd1', status: 'open', title: '急ぎ', body: '本文', originIssueId: 'p4', expiresAt: new Date(clock + 3 * 3600 * 1000).toISOString(), options: [{ id: 'go', label: '進める' }], createdAt: '2026-11-10T00:00:00Z' },
    { id: 'd2', status: 'open', title: '急がない', body: '本文', originIssueId: 'p4', expiresAt: new Date(clock + 3 * 24 * 3600 * 1000).toISOString(), options: [{ id: 'go', label: '進める' }], createdAt: '2026-11-10T00:00:00Z' },
  );
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => p.cid).sort(), ['decision:co1:d1', 'interaction:co1:i1', 'interaction:co1:i2', 'interaction:co1:i3'], '子が動いている親 p4 の急がない判断 d2 だけを出さない');
});

test('親子: 子が動いている親の件カード（確認待ちの件）も出さない', async () => {
  await caseSetup(['u1']);
  h.issues.push(caseIssue('c1'), caseIssue('c2'), { id: 'k1', parentId: 'c1', status: 'todo', assigneeAgentId: 'g1', updatedAt: FRESH });
  h.comments.c1 = [agentSays('m1', CASE_BODY)]; h.comments.c2 = [agentSays('m2', CASE_BODY)];
  await relay.syncCompany(CO);
  assert.deepEqual(caseCards().map(([k]) => k.split('|')[1]), ['interaction:co1:case.c2']);
});

// 承認の本文に親の課題の番号が書かれた承認（持ち主の例: 取引先への返信の承認。盤面では「承認する／承認しない」の承認カード）
const approvalOn = (id, ident) => approval(id, '返信の承認', { payload: { title: '返信の承認', summary: `${ident} の返信を送ってよいか`, replyBody: '本文' } });

test('親子: 子が動いている親に結び付いた承認（本文に親の番号）も出さず、出した card は取り下げる・子の課題に結び付いた承認は出したまま', async () => {
  const b1 = await bind('u1');
  h.issues = [{ id: 'issue-par', identifier: 'P-1', status: 'blocked' }, { id: 'issue-par2', identifier: 'P-2', status: 'blocked' }];
  h.approvals.push(approvalOn('a1', 'P-1'), approvalOn('a2', 'P-2'), approvalOn('a3', 'K-3'));
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => p.cid).sort(), ['approval:co1:a1', 'approval:co1:a2', 'approval:co1:a3']);
  // P-1 の子が動き出す。P-2 の子 K-3 も動くが、K-3 には承認 a3 が出ている（子が持ち主を待っている）ので、P-2 は動いている子の親にならない
  h.issues.push({ id: 'issue-kid', identifier: 'K-1', parentId: 'issue-par', status: 'in_progress', assigneeAgentId: 'g1', updatedAt: FRESH },
    { id: 'issue-kid3', identifier: 'K-3', parentId: 'issue-par2', status: 'in_progress', assigneeAgentId: 'g1', updatedAt: FRESH });
  await relay.syncCompany(CO);
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: 'approval:co1:a1' }], '子が動いている親の承認は取り下げる');
  // 子が閉じたら出す
  h.issues.find(i => i.id === 'issue-kid').status = 'done';
  await relay.syncCompany(CO);
  assert.deepEqual(Object.keys(await sentOf()).filter(k => k.startsWith('approval:')).sort(), ['approval:co1:a1', 'approval:co1:a2', 'approval:co1:a3']);
});

test('親子: 人が担当の親の問いを隠した時に、代わりに「あなたの番」の card を出さない', async () => {
  await bind('u1');
  h.issues = [{ id: 'p1', status: 'blocked', assigneeUserId: 'u1', title: '要対応: 送ってよいか' },
    { id: 'k1', parentId: 'p1', status: 'in_progress', assigneeAgentId: 'g1', updatedAt: FRESH }];
  h.interactions.push(confirmOn('i1', 'p1'));
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => p.cid), [], '受信箱は空のまま');
});

test('親子: 子が古い（更新が 24 時間より前）・子の担当の AI が止まっている（一時停止・辞めた）親は隠さない', async () => {
  await bind('u1');
  h.agents = [{ id: 'g1', status: 'active' }, { id: 'gp', status: 'paused' }, { id: 'gt', status: 'terminated' }];
  h.issues = [{ id: 'p1', status: 'blocked' }, { id: 'p2', status: 'blocked' }, { id: 'p3', status: 'blocked' }, { id: 'p4', status: 'blocked' }, { id: 'p5', status: 'blocked' },
    { id: 'k1', parentId: 'p1', status: 'todo', assigneeAgentId: 'g1', updatedAt: '2026-11-09T00:00:00Z' },
    { id: 'k2', parentId: 'p2', status: 'in_progress', assigneeAgentId: 'gp', updatedAt: FRESH },
    { id: 'k3', parentId: 'p3', status: 'in_progress', assigneeAgentId: 'gt', updatedAt: FRESH },
    { id: 'k4', parentId: 'p4', status: 'todo', assigneeAgentId: 'g1' },
    { id: 'k5', parentId: 'p5', status: 'in_progress', assigneeAgentId: 'g1', updatedAt: FRESH }];
  h.interactions.push(confirmOn('i1', 'p1'), confirmOn('i2', 'p2'), confirmOn('i3', 'p3'), confirmOn('i4', 'p4'), confirmOn('i5', 'p5'));
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => p.cid).sort(), ['interaction:co1:i1', 'interaction:co1:i2', 'interaction:co1:i3', 'interaction:co1:i4'], '動いている子（新しい・担当が動く）を持つ p5 だけを隠す');
});

for (const partial of [true,false]) test('反映した判断だけを完了し、記録失敗時は連動だけやり直す '+partial,async()=>{
  const saved=[];
  let offline=true;
  relayWith({work:{cards:async()=>{},answer:async(...args)=>{
    if(offline)throw Error('offline');
    saved.push(...args[4].map(x=>x.itemId));
  }}});
  const bindingId=await bind('u1');
  await withDecisionKey('u1');
  h.issues=blogIssues();
  h.interactions.push(verdictReq('v1','is1',['a']),verdictReq('v2','is2',['b']));
  srv.s.onVerdicts=rec=>partial && rec.id==='v2'?403:200;
  await relay.syncCompany(CO);
  const [cardId]=await verdictKeys();
  const a=await press({cardId,bindingId,actionId:'oq:answers',values:{inputs:{'sel:q0':'["approve"]','sel:q1':'["approve"]'}}});
  await relay.pollActions(CO);
  assert.equal(srv.s.results.get(a.id).ok,!partial);
  offline=false;
  await relay.pollActions(CO);
  assert.deepEqual(saved,partial?['a']:['a','b']);
  assert.equal(srv.s.verdicted.length,2);
});

test('通知条件と独立に本人の全未完了を同期し、担当変更と終了を反映。既存カードの再通知なし', async () => {
  const {createLinkedWork}=await import('../plugins/mobile/src/linked-work.mjs');
  const work=createLinkedWork({ctx,now:()=>clock});
  work.setOwner(CO,'u1',true);
  relayWith({work});
  const b1=await bind('u1'), b2=await bind('u2');
  const batch=(b=b1,u='u1')=>work.batch(CO,b,u);
  const states=['backlog','in_progress','blocked','todo','in_review','done','cancelled'];
  h.issues=states.map(status=>({status,id:status,title:'Task '+status,assigneeUserId:'u1'}));
  h.issues.push({status:'todo',id:'chat',title:'Chat',assigneeUserId:'u1',conversationAgentId:'g1'});
  h.approvals.push(approval('waiting'),approval('direct','Individual',{requestedToUserId:'u2'}));
  await relay.syncCompany(CO);
  const q=await batch();
  assert.deepEqual(q.filter(x=>x.issueId).map(x=>x.issueId).sort(),states.slice(0,5).sort());
  assert.equal(q.find(x=>x.key==='card:approval:co1:waiting')?.ownerOnly,true);
  assert.ok(!q.some(x=>x.cardId==='approval:co1:direct'));
  assert.deepEqual((await batch(b2,'u2')).filter(x=>!x.ownerOnly).map(x=>x.cardId),['approval:co1:direct']);
  await work.ack(CO,b1,'u1',q,q.map(x=>x.key));
  await relay.syncCompany(CO);
  assert.deepEqual(await batch(),[]);
  assert.equal(srv.s.puts.filter(p=>p.push).length,0);
  h.issues[0].assigneeUserId='u2';
  h.issues[1].status='done';
  await relay.syncCompany(CO);
  assert.deepEqual((await batch()).filter(x=>x.inactive).map(x=>x.issueId).sort(),['backlog','in_progress']);
  assert.ok((await batch(b2,'u2')).some(x=>x.issueId==='backlog'&&!x.inactive));
});

test('一括判断は画面の5件を超えて未回答を項目別に取り込み、AI宛・Web回答済みを除外',async()=>{
  const {createLinkedWork}=await import('../plugins/mobile/src/linked-work.mjs');
  const work=createLinkedWork({ctx});
  work.setOwner(CO,'u1',true);
  relayWith({work});
  const b=await bind('u1');
  await withDecisionKey('u1');
  h.issues=blogIssues();
  h.interactions.push(verdictReq('v','is1',['a','b','c','d','e','f']),verdictReq('v2','is2',['x'],{addresseeAgentId:'g2'}));
  await relay.syncCompany(CO);
  const got=await work.batch(CO,b,'u1');
  assert.equal(got.length,6);
  assert.ok(got.every(x=>x.title && x.issueId==='is1'));
  await work.ack(CO,b,'u1',got,got.map(x=>x.key));
  h.interactions[0].result={version:1,outcome:'resolved',complete:false,items:[{id:'a',verdict:'approve'}]};
  await relay.syncCompany(CO);
  const delta=await work.batch(CO,b,'u1');
  assert.equal(delta.filter(x=>x.inactive).length,1);
  const remaining=delta.filter(x=>!x.inactive);
  assert.equal(remaining.length,5);
  assert.ok(remaining.every(x=>x.requestVersion && x.requestVersion!==got[0].requestVersion));
});

test('明示承認の宛先変更と宛先解除で元の人のタスクが残らない',async()=>{
  const {createLinkedWork}=await import('../plugins/mobile/src/linked-work.mjs');
  const work=createLinkedWork({ctx});
  work.setOwner(CO,'u1',true);
  work.setOwner(CO,'u2',false);
  relayWith({work});
  const a=await bind('u1'), b=await bind('u2');
  h.approvals.push(approval('review','Check',{requestedToUserId:'u1'}));
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p=>p.bid),[a]);
  h.approvals[0].requestedToUserId='u2';
  await relay.syncCompany(CO);
  assert.equal((await work.batch(CO,a,'u1'))[0].inactive,true);
  assert.ok(!(await work.batch(CO,b,'u2'))[0].inactive);
  h.approvals[0].requestedToUserId=null;
  await relay.syncCompany(CO);
  assert.equal((await work.batch(CO,b,'u2'))[0].inactive,true);
  assert.equal((await work.batch(CO,a,'u1'))[0].ownerOnly,true);
});

async function interruptedAnswer(fail) {
  const b = await bind('u1');
  await withDecisionKey('u1');
  h.interactions.push(question());
  await relay.syncCompany(CO);
  const a = await press({bindingId:b,actionId:'tue'});
  const notify = createNotifyClient({baseUrl:srv.url,getKey:async()=>KEY});
  let attempts=0;
  const decisions=createDecisionsClient({baseUrl:srv.url,fetch:async (url,init)=>{
    if(url.endsWith('/respond')) { const response=fail(++attempts); if(response) return response; }
    return fetch(url,init);
  }});
  relay=createRelay({ctx,notifyFor:async()=>notify,decisionsFor:async()=>decisions,now:()=>clock,judgeCards:false});
  const restart=()=>{relay=createRelay({ctx,notifyFor:async()=>notify,decisionsFor:async()=>decisions,now:()=>clock,judgeCards:false});};
  return {a,attempts:()=>attempts,restart};
}
test('回答の送信前のDNS失敗は次の巡回で再照合し、受理は一度だけ',async()=>{
  const {a}=await interruptedAnswer(n=>{if(n===1)throw Error('DNS lookup timed out after 5000ms for example.org')});
  await relay.pollActions(CO);
  assert.equal(srv.s.results.has(a.id),false);
  await relay.pollActions(CO);
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id),{ok:true});
  assert.equal(srv.s.responded.length,1);
});
test('回答の送信前のDNS失敗でも解決済みなら再送しない',async()=>{
  const {attempts}=await interruptedAnswer(()=>{throw Error('DNS lookup timed out after 5000ms for example.org')});
  await relay.pollActions(CO);
  h.interactions[0].status='answered';
  await relay.pollActions(CO);
  await relay.syncCompany(CO);
  assert.equal(attempts(),1);
  assert.equal(srv.s.puts.length,1);
});
for(const dns of [false,true]) test('回答の反映失敗は同じ依頼を通知せず戻す '+(dns?'DNS上限':'受理不明'),async()=>{
  const {a,attempts}=await interruptedAnswer(()=>{throw Error(dns?'DNS lookup timed out after 5000ms for example.org':'socket closed')});
  for(let i=0;i<5;i++) await relay.pollActions(CO);
  assert.equal(attempts(),dns?3:1);
  await relay.syncCompany(CO);
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length,2);
  const row=srv.s.cards.get(a.bindingId+'|'+a.cardId);
  assert.equal(row.push,false);
  assert.notEqual(row.version,a.version);
  assert.match(row.card.sections[0].text,/火曜/);
  assert.equal(row.card.sections[0].label,dns?'回答の反映に失敗しました':'回答の反映を確認できません');
  if(!dns)assert.match(row.card.sections[0].text,/再送しない/);
  assert.ok(!JSON.stringify(row.card).includes('example.org'));
});
test('どれでもないの自由記述も接続前の名前解決失敗を再照合する',async()=>{
  const {a}=await interruptedAnswer(n=>{if(n===1)throw Error('DNS lookup timed out after 5000ms for example.org')});
  a.actionId='aio:none';
  a.values={note:'会議は不要'};
  await relay.pollActions(CO);
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id),{ok:true});
  assert.equal(srv.s.responded.length,1);
  assert.match(srv.s.responded[0].answers[0].otherText,/会議は不要/);
});
test('本人にだけ処理済みの写しを置き、履歴の通信失敗では回答を送り直さない',async()=>{
  const {a,attempts}=await interruptedAnswer(()=>{});
  srv.s.failHistory=true;
  await relay.pollActions(CO);
  assert.equal(srv.s.results.get(a.id).ok,true);
  srv.s.failHistory=false;
  await relay.pollActions(CO);
  await relay.pollActions(CO);
  assert.equal(attempts(),1);
  assert.equal(srv.s.history?.length,1);
  const [row]=srv.s.history;
  assert.equal(row.path,'/api/v1/plugin/bindings/'+a.bindingId+'/resolved-cards/'+a.cardId);
  assert.equal(row.decision,'火曜');
  assert.equal(row.decidedBy,'human');
  assert.equal(row.decidedAt,a.pressedAt);
});
test('反映に失敗した回答は処理済みには出さない',async()=>{
  await interruptedAnswer(()=>{throw Error('interrupted')});
  await relay.pollActions(CO);
  assert.equal(srv.s.history,undefined);
});
test('履歴の先頭だけ拒否され続けても次の本人分は届く。別名義に替わった物は出さない',async()=>{
  const b1=await bind('u1'),b2=await bind('u2');
  const entry=(userId,bindingId,cardId)=>({bindingId,userId,cardId,body:{title:'見本',decision:'確認済み',decidedBy:'human',decidedAt:new Date(clock).toISOString()}});
  await setState('answerHistory',[entry('u1',b1,'a'),entry('u1',b2,'cross'),entry('u2',b2,'b')]);
  srv.s.rejectPath='/resolved-cards/a';
  await relay.pollActions(CO);
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.history?.map(row=>row.path),['/api/v1/plugin/bindings/'+b2+'/resolved-cards/b']);
});

test('回答直後に履歴キューの書込みだけ失敗しても同じ履歴を回復し回答は再実行しない',async()=>{
  const {a,attempts}=await interruptedAnswer(()=>{});
  const set=ctx.state.set;
  let failed=false;
  ctx.state.set=async (key,value)=>{
    if(key.stateKey==='answerHistory' && value.length && !failed){
      failed=true;
      throw Error('write interrupted');
    }
    return set(key,value);
  };
  await relay.pollActions(CO);
  await relay.pollActions(CO);
  assert.ok(failed);
  assert.equal(attempts(),1);
  assert.equal(srv.s.history?.length,1);
  assert.equal(srv.s.history[0].decidedAt,a.pressedAt);
});
test('履歴キューが停止しても反映済みの選択肢だけを本人の履歴に保存する',async()=>{
  const {a,attempts}=await interruptedAnswer(()=>{});
  const set=ctx.state.set;
  ctx.state.set=async (key,value)=>{
    if(key.stateKey==='answerHistory') throw Error('queue down');
    return set(key,value);
  };
  await relay.pollActions(CO);
  await relay.pollActions(CO);
  assert.equal(attempts(),1);
  assert.equal(srv.s.history?.length,1);
  assert.equal(srv.s.history[0].decision,'火曜');
  assert.equal(srv.s.history[0].decidedAt,a.pressedAt);
});

test('通知API未設定の会社には設定不足を返して、発行や保存はしない', async () => {
  const local = createRelay({ ctx, notifyFor: async () => null, decisionsFor: async () => null, judgeCards: false });
  assert.deepEqual(await local.bindings.start(CO, 'u1'), { ok:false, reason:'not-configured' });
});

test('端末用コードは発行者の初回表示だけ。待ち一覧には載せない', async () => {
  const code = 'ab'.repeat(32);
  const local = createRelay({ ctx, notifyFor: async () => ({
    createBindCode: async () => ({ bindingId: 'new', code:'ABCD234567', deviceCode: code }),
    bindingState: async () => ({state:'waiting'}),
  }), decisionsFor: async () => null, judgeCards: false });
  assert.equal((await local.bindings.start(CO,'u1')).deviceCode, code);
  const pending = await local.bindings.pending(CO,'u1');
  assert.equal(pending.length,1);
  assert.ok(!JSON.stringify(pending).includes(code));
  assert.deepEqual(await local.bindings.pending(CO,'u2'),[]);
});

test('中継で外せなければ接続を隠さず、同じ端末の解除を再試行できる', async () => {
  const existing = await bind('u1');
  const target = await bind('u1');
  const failing = createRelay({ ctx, notifyFor: async () => ({
    revokeBinding:async()=>{throw new Error('offline');},
  }),decisionsFor:async()=>null,judgeCards:false });
  assert.deepEqual(await failing.bindings.remove(CO,'u1',target),{ok:false,reason:'revoke-failed'});
  assert.equal((await relay.bindings.list(CO,'u1')).length,2);
  assert.equal((await relay.bindings.remove(CO,'u1',target)).ok,true);
  assert.deepEqual((await relay.bindings.list(CO,'u1')).map(b=>b.bindingId),[existing]);
});

const rateLimited = (delay='90') => new Response('busy',{status:429,headers:{'Retry-After':delay}});
test('回答429の待機を保存し、再起動後も指定時刻より早く送らず一度だけ反映',async()=>{
  const {a,attempts,restart}=await interruptedAnswer(n=>n===1?rateLimited():null);
  await relay.pollActions(CO);
  assert.equal(srv.s.results.has(a.id),false);
  assert.equal(srv.s.history?.length ?? 0,0);
  restart();
  clock+=89000;
  await relay.pollActions(CO);
  assert.equal(attempts(),1);
  clock+=1000;
  await relay.pollActions(CO);
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id),{ok:true});
  assert.equal(srv.s.responded.length,1);
  assert.equal(attempts(),2);
  assert.equal(srv.s.history?.length,1);
  assert.equal(srv.s.history[0].decidedAt,a.pressedAt);
});
test('回答429の間に解決した問いには再送しない',async()=>{
  const {a,attempts}=await interruptedAnswer(()=>rateLimited());
  await relay.pollActions(CO);
  assert.equal(srv.s.results.has(a.id),false);
  h.interactions[0].status='answered';
  clock+=100000;
  await relay.pollActions(CO);
  assert.equal(attempts(),1);
  assert.equal(srv.s.responded.length,0);
});
test('回答429が続いても有限回で終了し通信制限と表示する',async()=>{
  const {a,attempts}=await interruptedAnswer(()=>rateLimited('invalid'));
  for(let i=0;i<5;i++){await relay.pollActions(CO);clock+=600000;}
  assert.equal(attempts(),3);
  await relay.syncCompany(CO);
  const row=srv.s.cards.get(a.bindingId+'|'+a.cardId);
  assert.equal(row.push,false);
  assert.match(row.card.sections[0].text,/通信制限/);
});
test('回答の権限拒否は繰り返さない',async()=>{
  const {attempts}=await interruptedAnswer(()=>new Response('denied',{status:403}));
  await relay.pollActions(CO);
  clock+=100000;
  await relay.pollActions(CO);
  assert.equal(attempts(),1);
});
