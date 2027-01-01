import { createLinkedWork } from '../plugins/mobile/src/linked-work.mjs';
// mobile plugin の「アプリの話（チャット）」（plugins/mobile/src/chat.mjs）。
// 仕様: docs/review/2026-11-14-app-chat-spec.md の保証 1〜8・12・15・16。
// 試験用の通知 API（この test の中で立てる node の http server）と、本体の代わりの ctx を相手に確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createNotifyClient, NOTIFY_API } from '../plugins/mobile/src/notify-client.mjs';
import { createChat, CHAT_ORIGIN_KIND, WAKE_AFTER_MS, FAILED_TEXT, OTHER_DEPARTMENT, HELD_STATUS, READ_WAIT_MS } from '../plugins/mobile/src/chat.mjs';
import manifest from '../plugins/mobile/src/manifest.mjs';
import { hostWindow } from './host-list-window.mjs';

const KEY = 'project-key-for-chat-test-0123456789';
const CO = 'co1';
const T0 = Date.parse('2026-11-14T00:00:00Z');

// ---- 試験用の通知 API（plugin の口だけ） ----
function startNotify() {
  const s = { pending: [], sent: [], replies: [], statuses: [], agents: [], requests: [], failSent: 0, replyIds: new Set(), threads: new Map(), threadCalls: [], failThreads: new Set(), goneThreads: new Set() };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const json = body ? JSON.parse(body) : null;
    const p = new URL(req.url, 'http://x').pathname;
    s.requests.push(`${req.method} ${p}`);
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj ?? {})); };
    if ((req.headers.authorization || '') !== `Bearer ${KEY}`) return send(401, {});
    let m;
    if (req.method === 'GET' && p === '/api/v1/plugin/chat/messages/m1/files/file1') return send(s.file ? 200 : 404, s.file);
    if (req.method === 'GET' && p === '/api/v1/plugin/chat/pending') return send(200, { messages: s.pending.filter(x => !s.sent.some(y => y.id === x.id)) });
    if (req.method === 'POST' && (m = p.match(/^\/api\/v1\/plugin\/chat\/messages\/([^/]+)\/sent$/))) {
      if (s.failSent > 0) { s.failSent--; return send(500, { code: 'boom' }); }
      s.sent.push({ id: decodeURIComponent(m[1]), ...json }); return send(200, { ok: true });
    }
    if ((m = p.match(/^\/api\/v1\/plugin\/bindings\/([^/]+)\/threads\/([^/]+)\/(status|replies)$/)) && s.goneThreads.has(decodeURIComponent(m[2]))) return send(410, { code: 'binding-not-active' });
    if (req.method === 'PUT' && (m = p.match(/^\/api\/v1\/plugin\/bindings\/([^/]+)\/threads\/([^/]+)\/status$/))) { s.statuses.push({ b: m[1], t: m[2], ...json }); return send(200, { ok: true }); }
    if (req.method === 'POST' && (m = p.match(/^\/api\/v1\/plugin\/bindings\/([^/]+)\/threads\/([^/]+)\/replies$/))) {
      const fresh = !s.replyIds.has(json.commentId); s.replyIds.add(json.commentId);
      s.replies.push({ b: m[1], t: m[2], ...json }); return send(200, { ok: true, saved: fresh });
    }
    if (req.method === 'PUT' && (m = p.match(/^\/api\/v1\/plugin\/bindings\/([^/]+)\/agents$/))) { s.agents.push({ b: m[1], ...json }); return send(200, { ok: true }); }
    // plugin から話を始める（同じ結びつけ・同じ key は同じ threadId・担当の一覧に無い agentId は 404）
    if (req.method === 'POST' && (m = p.match(/^\/api\/v1\/plugin\/bindings\/([^/]+)\/threads$/))) {
      s.threadCalls.push({ b: m[1], ...json });
      if (s.failThreads.has(m[1])) return send(503, { code: 'busy' });
      const listed = s.agents.filter(a => a.b === m[1]).at(-1);
      const known = listed && (listed.secretaryId === json.agentId || (listed.departments || []).some(d => (d.agents || []).some(a => a.id === json.agentId)));
      if (!known) return send(404, { code: 'agent-not-found' });
      const k = `${m[1]}#${json.key}`;
      const created = !s.threads.has(k);
      if (created) s.threads.set(k, { threadId: `pt-${s.threads.size + 1}`, b: m[1], ...json });
      return send(created ? 201 : 200, { threadId: s.threads.get(k).threadId, created });
    }
    send(404, {});
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ s, server, url: `http://127.0.0.1:${server.address().port}` })));
}

// ---- 本体の代わり（SDK の ctx の必要な所だけ） ----
function fakeHost(clock) {
  const state = new Map();
  const k = x => `${x.scopeKind}|${x.scopeId}|${x.namespace}|${x.stateKey}`;
  const h = { issues: new Map(), comments: new Map(), runs: new Map(), wakes: [], calls: [], agents: [], next: 1, failStateSetOnce: null, failCreate: 0, failComment: 0, logs: [] };
  const iso = () => new Date(clock.t).toISOString();
  const ctx = {
    state: {
      get: async x => structuredClone(state.get(k(x))),
      set: async (x, v) => { if (h.failStateSetOnce && h.failStateSetOnce(x, v)) { h.failStateSetOnce = null; throw new Error('state write failed'); } state.set(k(x), structuredClone(v)); },
    },
    logger: { warn: (m, meta) => h.logs.push(JSON.stringify([m, meta])), info: () => {} },
    issues: {
      create: async input => {
        if (h.failCreate > 0) { h.failCreate--; throw new Error('create failed'); }
        const id = `is${h.next++}`;
        const issue = { id, companyId: input.companyId, title: input.title, description: input.description, status: input.status, assigneeAgentId: input.assigneeAgentId, parentId: input.parentId || null, originKind: input.originKind, originId: input.originId, createdAt: iso() };
        h.issues.set(id, issue); h.calls.push(['create', id]); return structuredClone(issue);
      },
      get: async (id, co) => { const i = h.issues.get(id); return i && i.companyId === co ? structuredClone(i) : null; },
      list: async ({ companyId, originKind, originId, assigneeAgentId }) => [...h.issues.values()].filter(i => i.companyId === companyId && (!originKind || i.originKind === originKind) && (!originId || i.originId === originId) && (!assigneeAgentId || i.assigneeAgentId === assigneeAgentId)).map(x => structuredClone(x)),
      update: async (id, patch, co) => { const i = h.issues.get(id); assert.equal(i.companyId, co); Object.assign(i, patch); h.calls.push(['update', id, patch]); return structuredClone(i); },
      createComment: async (issueId, body, co, opts = {}) => {
        if (h.failComment > 0) { h.failComment--; throw new Error('comment failed'); }
        const c = { id: `c${h.next++}`, companyId: co, issueId, authorType: 'user', authorAgentId: null, authorUserId: opts.actorUserId || null, body, createdAt: iso() };
        h.comments.set(issueId, [...(h.comments.get(issueId) || []), c]); h.calls.push(['comment', issueId, opts]); return structuredClone(c);
      },
      listComments: async issueId => { h.calls.push(['listComments', issueId]); return structuredClone(h.comments.get(issueId) || []); },
      requestWakeup: async (issueId, co, opts) => { h.wakes.push({ issueId, ...opts }); return { queued: true, runId: null }; },
      getSubtree: async (issueId, co, opts) => {
        const issues = [...h.issues.values()].filter(i => i.id === issueId || i.parentId === issueId);
        const assignees = Object.fromEntries(h.agents.map(a => [a.id, { id: a.id, name: a.name, role: a.role, title: a.title, status: a.status }]));
        return { rootIssueId: issueId, companyId: co, issueIds: issues.map(i => i.id), issues: structuredClone(issues), ...(opts?.includeAssignees ? { assignees } : {}) };
      },
      summaries: { getOrchestration: async ({ issueId }) => ({ issueId, companyId: CO, subtreeIssueIds: [issueId], runs: structuredClone(h.runs.get(issueId) || []), approvals: [], relations: {}, costs: {}, openBudgetIncidents: [], invocationBlocks: [] }) },
    },
    agents: { list: async () => structuredClone(h.agents), get: async id => structuredClone(h.agents.find(a => a.id === id) || null) },
    access: { members: { list: async () => structuredClone(h.members) } },
  };
  h.members = [];
  // 担当・system の comment を本体の側で足す（出来事は試験から handler を呼ぶ）
  h.agentComment = (issueId, agentId, body, authorType = 'agent') => {
    const c = { id: `c${h.next++}`, companyId: CO, issueId, authorType, authorAgentId: authorType === 'agent' ? agentId : null, authorUserId: null, body, createdAt: iso() };
    h.comments.set(issueId, [...(h.comments.get(issueId) || []), c]); return c;
  };
  h.setState = (key, v) => state.set(`company|${CO}|mobile|${key}`, structuredClone(v));
  h.getState = key => structuredClone(state.get(`company|${CO}|mobile|${key}`));
  return { ctx, h };
}

async function setup(t, { config = {} } = {}) {
  const srv = await startNotify();
  t.after(() => srv.server.close());
  const clock = { t: T0 };
  const { ctx, h } = fakeHost(clock);
  ctx.tools = {register(){}};
  h.agents = [
    { id: 'ag1', companyId: CO, name: '経理', role: 'general', title: '経理の担当', capabilities: '請求書と支払い', status: 'idle' },
    { id: 'ag2', companyId: CO, name: '営業', role: 'general', title: null, capabilities: null, status: 'idle' },
    { id: 'sec', companyId: CO, name: '秘書', role: 'general', title: '秘書', capabilities: '何でも受ける', status: 'idle' },
  ];
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, bOld: { userId: 'u2', status: 'revoked' } });
  const notify = createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY });
  const chat = createChat({ ctx, work: createLinkedWork({ ctx, now: () => clock.t }), notifyFor: async () => notify, configFor: async () => config, now: () => clock.t });
  return { srv, s: srv.s, clock, ctx, h, chat };
}
const msg = (id, extra = {}) => ({ id, bindingId: 'b1', threadId: 't1', agentId: 'ag1', text: `発言 ${id}`, ...extra });

test('口の形: 通知 API の chat の口は契約の path と一字一句同じ', () => {
  assert.deepEqual(NOTIFY_API.putAgents('b 1'), ['PUT', '/api/v1/plugin/bindings/b%201/agents']);
  assert.deepEqual(NOTIFY_API.chatPending(), ['GET', '/api/v1/plugin/chat/pending']);
  assert.deepEqual(NOTIFY_API.chatSent('m1'), ['POST', '/api/v1/plugin/chat/messages/m1/sent']);
  assert.deepEqual(NOTIFY_API.putThreadStatus('b1', 't1'), ['PUT', '/api/v1/plugin/bindings/b1/threads/t1/status']);
  assert.deepEqual(NOTIFY_API.postReply('b1', 't1'), ['POST', '/api/v1/plugin/bindings/b1/threads/t1/replies']);
  assert.deepEqual(NOTIFY_API.createThread('b 1'), ['POST', '/api/v1/plugin/bindings/b%201/threads']);
});

test('manifest: 仕様の前提の権限を持ち、版は 0.27.12（直らない問いは印つきで出す・戻らないエラーは秘書に直させる）', () => {
  for (const c of ['issues.read', 'issues.create', 'issues.update', 'issues.wakeup', 'issue.comments.read', 'issue.comments.create', 'issue.comments.create_human_attributed', 'issue.subtree.read', 'issues.orchestration.read', 'agents.read', 'events.subscribe']) {
    assert.ok(manifest.capabilities.includes(c), c);
  }
  assert.equal(manifest.version, '0.27.12');
  assert.ok(manifest.instanceConfigSchema.properties.departments);
  assert.ok(manifest.instanceConfigSchema.properties.secretaryId);
});

test('poll: 新しい話は、担当つき todo の課題（本文 = 最初の発言・題 = 先頭 40 字）を作り、comment は書かず、課題の id を添えて「送った」にする', async t => {
  const { s, h, chat } = await setup(t);
  const text = 'あ'.repeat(50) + '\n続き';
  s.pending.push(msg('m1', { text }));
  // 判断の件（card）が 1 件も無くても取りに行く
  const r = await chat.poll(CO);
  assert.equal(r.created, 1);
  const issue = [...h.issues.values()][0];
  assert.equal(issue.title, 'あ'.repeat(40));
  assert.equal(issue.description, text);
  assert.equal(issue.status, 'todo');
  assert.equal(issue.assigneeAgentId, 'ag1');
  assert.equal(issue.originKind, CHAT_ORIGIN_KIND);
  assert.equal(issue.originId, 'm1');
  assert.equal(h.calls.filter(c => c[0] === 'comment').length, 0);
  assert.deepEqual(s.sent, [{ id: 'm1', issueId: issue.id }]);
  assert.equal(h.wakes.length, 0);
  // 話の索引に入る
  const idx = h.getState('chatIssues');
  assert.equal(idx[issue.id].threadId, 't1');
  assert.equal(idx[issue.id].bindingId, 'b1');
});

test('poll: 続きの発言は結びつけの持ち主の名前の comment にし、requestWakeup は呼ばない', async t => {
  const { s, h, chat, clock } = await setup(t);
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  h.issues.get(issueId).status = 'in_progress';
  clock.t += 60_000;
  s.pending.push(msg('m2', { threadIssueId: issueId, text: '追加の質問' }));
  const r = await chat.poll(CO);
  assert.equal(r.commented, 1);
  const cs = h.comments.get(issueId);
  assert.equal(cs.length, 1);
  assert.equal(cs[0].body, '追加の質問');
  assert.equal(cs[0].authorUserId, 'u1');
  assert.equal(h.calls.filter(c => c[0] === 'update').length, 0);
  assert.equal(h.wakes.length, 0);
  assert.deepEqual(s.sent[1], { id: 'm2', issueId, commentId: cs[0].id });
  // threadIssueId が無くても、話の索引から課題を引く
  s.pending.push(msg('m3', { text: '三つ目' }));
  await chat.poll(CO);
  assert.equal(h.comments.get(issueId).length, 2);
  assert.equal(h.issues.size, 1);
});

test('poll: 閉じた課題（done・cancelled）は todo に戻してから comment を書く', async t => {
  for (const closed of ['done', 'cancelled']) {
    const { s, h, chat } = await setup(t);
    s.pending.push(msg('m1'));
    await chat.poll(CO);
    const issueId = s.sent[0].issueId;
    h.issues.get(issueId).status = closed;
    s.pending.push(msg('m2', { threadIssueId: issueId }));
    await chat.poll(CO);
    const order = h.calls.filter(c => c[0] === 'update' || c[0] === 'comment').map(c => c[0]);
    assert.deepEqual(order, ['update', 'comment'], closed);
    assert.deepEqual(h.calls.find(c => c[0] === 'update')[2], { status: 'todo' });
    assert.equal(h.issues.get(issueId).status, 'todo');
  }
});

test('poll: やり直しても二重に作らない（「送った」が失敗・state の書き込みが途中で失敗）', async t => {
  const { s, h, chat } = await setup(t);
  s.pending.push(msg('m1'));
  s.failSent = 1;
  await chat.poll(CO); // 課題は作れたが「送った」が通らない
  assert.equal(h.issues.size, 1);
  assert.equal(s.sent.length, 0);
  await chat.poll(CO);
  assert.equal(h.issues.size, 1);
  assert.equal(s.sent.length, 1);
  const issueId = s.sent[0].issueId;
  // 続き: comment を書いた後の state の書き込みが落ちても、やり直しで 2 つ目を書かない
  s.pending.push(msg('m2', { threadIssueId: issueId }));
  h.failStateSetOnce = (x, v) => x.stateKey === 'chatMessages' && v.m2?.commentId;
  await chat.poll(CO).catch(() => {});
  await chat.poll(CO);
  assert.equal(h.comments.get(issueId).length, 1);
  assert.equal(s.sent.filter(x => x.id === 'm2').length, 1);
  assert.equal(s.sent.find(x => x.id === 'm2').commentId, h.comments.get(issueId)[0].id);
  // 新しい話: 課題を作った後の state の書き込みが落ちても、やり直しで 2 つ目の課題を作らない（originId で見つける）
  s.pending.push(msg('m9', { threadId: 't9' }));
  h.failStateSetOnce = (x, v) => x.stateKey === 'chatMessages' && v.m9?.issueId;
  await chat.poll(CO).catch(() => {});
  await chat.poll(CO);
  assert.equal([...h.issues.values()].filter(i => i.originId === 'm9').length, 1);
  const m9 = [...h.issues.values()].find(i => i.originId === 'm9');
  assert.equal((h.comments.get(m9.id) || []).length, 0); // 最初の発言を comment にしない
  assert.equal(s.sent.find(x => x.id === 'm9').issueId, m9.id);
  assert.equal(s.sent.filter(x => x.id === 'm9').length, 1);
});

test('poll: 新しい話の課題を作るのが一時的に失敗したら、同じ話の後の発言はその回は書かず、次の回に順に 1 つの課題へ書く', async t => {
  const { s, h, chat } = await setup(t);
  s.pending.push(msg('m1'), msg('m2'));
  h.failCreate = 1;
  const r = await chat.poll(CO);
  assert.equal(r.failed, 1);
  assert.equal(h.issues.size, 0); // m2 で別の課題を作らない
  assert.equal(s.sent.length, 0);
  await chat.poll(CO);
  assert.equal(h.issues.size, 1);
  const [issue] = [...h.issues.values()];
  assert.equal(issue.originId, 'm1');
  assert.equal(issue.description, '発言 m1');
  assert.deepEqual((h.comments.get(issue.id) || []).map(c => c.body), ['発言 m2']); // 発言の順を保つ
  assert.deepEqual(s.sent.map(x => [x.id, x.issueId]), [['m1', issue.id], ['m2', issue.id]]);
  assert.equal(Object.keys(h.getState('chatIssues')).length, 1);
});

test('poll: 新しい話のやり直しで発言の課題が無く、話に別の課題がある時は、新しい課題を作らずその課題への comment にする', async t => {
  const { s, h, chat } = await setup(t);
  // 前の回: m1 を新しい話として記録した後に落ち、同じ話の m2 が先に課題を作った（前の版の動き）
  s.pending.push(msg('m2'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  const msgs = h.getState('chatMessages');
  msgs.m1 = { kind: 'created', threadId: 't1', bindingId: 'b1', at: new Date(T0).toISOString() };
  h.setState('chatMessages', msgs);
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  assert.equal(h.issues.size, 1);
  assert.deepEqual((h.comments.get(issueId) || []).map(c => c.body), ['発言 m1']);
  assert.deepEqual(s.sent.find(x => x.id === 'm1'), { id: 'm1', issueId, commentId: h.comments.get(issueId)[0].id });
  assert.equal(Object.keys(h.getState('chatIssues')).length, 1);
});

test('poll: 同じ本文の発言が続いても、やり直しで前の発言の comment と取り違えない', async t => {
  const { s, h, clock, chat } = await setup(t);
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  s.pending.push(msg('m2', { text: 'はい' }));
  await chat.poll(CO);
  const c2 = h.comments.get(issueId)[0].id;
  // comment が書けなかった: やり直しで m2 の comment を m3 の物にしない
  clock.t += 10_000;
  s.pending.push(msg('m3', { text: 'はい' }));
  h.failComment = 1;
  await chat.poll(CO);
  assert.equal(s.sent.filter(x => x.id === 'm3').length, 0);
  clock.t += 1_000;
  await chat.poll(CO);
  const comments = h.comments.get(issueId);
  assert.deepEqual(comments.map(c => c.body), ['はい', 'はい']);
  assert.equal(s.sent.find(x => x.id === 'm3').commentId, comments[1].id);
  assert.notEqual(comments[1].id, c2);
  // comment は書けたが記録の書き込みで落ちた: やり直しで自分の comment を見つけ、前の発言の comment を返さない
  clock.t += 10_000;
  s.pending.push(msg('m4', { text: 'はい' }));
  h.failStateSetOnce = (x, v) => x.stateKey === 'chatMessages' && v.m4?.commentId;
  await chat.poll(CO).catch(() => {});
  clock.t += 1_000;
  await chat.poll(CO);
  const after = h.comments.get(issueId);
  assert.equal(after.length, 3);
  assert.equal(s.sent.find(x => x.id === 'm4').commentId, after[2].id);
  assert.equal(new Set(s.sent.filter(x => x.commentId).map(x => x.commentId)).size, 3);
});

test('poll: この会社の active な結びつけでない発言・会社に居ない担当・ほかの結びつけの話の課題は扱わない', async t => {
  const { s, h, chat } = await setup(t);
  s.pending.push(msg('mx', { bindingId: 'bOther' }), msg('my', { bindingId: 'bOld' }), msg('mz', { agentId: 'ghost', threadId: 't2' }));
  const r = await chat.poll(CO);
  assert.equal(h.issues.size, 0);
  assert.equal(s.sent.length, 0);
  assert.equal(r.skipped, 3);
  // 話の課題を別の結びつけの発言から書かせない
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u2', status: 'active' } });
  s.pending.push(msg('m2', { bindingId: 'b2', threadId: 'tz', threadIssueId: issueId }));
  await chat.poll(CO);
  assert.equal((h.comments.get(issueId) || []).length, 0);
  assert.equal(s.sent.filter(x => x.id === 'm2').length, 0);
});

test('返事: 話の課題の担当の comment だけを返事として渡し、自分の comment・system・ほかの担当・ほかの課題は返さない。同じ comment は 1 回', async t => {
  const { s, h, chat } = await setup(t);
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  const ev = c => ({ eventId: `e-${c.id}`, eventType: 'issue.comment.created', companyId: CO, entityId: c.issueId, entityType: 'issue', payload: { commentId: c.id, issueId: c.issueId } });
  // 子の課題（秘書が回した先など）の comment
  const child = await (async () => { const id = 'child1'; h.issues.set(id, { id, companyId: CO, status: 'todo', assigneeAgentId: 'ag2', parentId: issueId }); return id; })();
  const cChild = h.agentComment(child, 'ag2', '子の課題の返事');
  await chat.onCommentCreated(ev(cChild));
  const cSys = h.agentComment(issueId, null, 'system の記録', 'system');
  await chat.onCommentCreated(ev(cSys));
  const cOther = h.agentComment(issueId, 'ag2', 'ほかの担当の comment');
  await chat.onCommentCreated(ev(cOther));
  await chat.poll(CO); // 自分（人の名前）の comment は無い。続きを書いて確かめる
  s.pending.push(msg('m2', { threadIssueId: issueId, text: '人の発言' }));
  await chat.poll(CO);
  const mine = h.comments.get(issueId).find(c => c.authorType === 'user');
  await chat.onCommentCreated(ev(mine));
  assert.equal(s.replies.length, 0);
  const cAgent = h.agentComment(issueId, 'ag1', '担当の返事です');
  await chat.onCommentCreated(ev(cAgent));
  assert.deepEqual(s.replies, [{ b: 'b1', t: 't1', commentId: cAgent.id, text: '担当の返事です', role: 'agent' }]);
  await chat.onCommentCreated(ev(cAgent));
  assert.equal(s.replies.length, 1);
  // 索引に無い課題の出来事は、本体を読みに行かない
  const before = h.calls.filter(c => c[0] === 'listComments').length;
  await chat.onCommentCreated({ eventType: 'issue.comment.created', companyId: CO, entityId: 'unrelated', entityType: 'issue', payload: { commentId: 'cz' } });
  assert.equal(h.calls.filter(c => c[0] === 'listComments').length, before);
});

test('sync: 出来事を取りこぼした返事を読み直して渡す。読み直すのは直近 24 時間に発言のあった話だけ・最大 20 件', async t => {
  const { s, h, chat, clock } = await setup(t);
  for (let i = 0; i < 25; i++) { s.pending.push(msg(`n${i}`, { threadId: `t${i}` })); clock.t += 1000; await chat.poll(CO); }
  const idx = h.getState('chatIssues');
  const ids = Object.keys(idx);
  assert.equal(ids.length, 25);
  // 1 件は 25 時間前の発言にする
  const oldId = s.sent.find(x => x.id === 'n24').issueId;
  idx[oldId].lastMessageAt = new Date(clock.t - 25 * 3600_000).toISOString();
  h.setState('chatIssues', idx);
  const newest = s.sent.find(x => x.id === 'n23').issueId;
  const c = h.agentComment(newest, 'ag1', '取りこぼした返事');
  h.calls.length = 0;
  await chat.sync(CO);
  const read = new Set(h.calls.filter(x => x[0] === 'listComments').map(x => x[1]));
  assert.equal(read.size, 20);
  assert.ok(!read.has(oldId));
  assert.ok(read.has(newest));
  assert.equal(s.replies.filter(r => r.commentId === c.id).length, 1);
  await chat.sync(CO);
  assert.equal(s.replies.filter(r => r.commentId === c.id).length, 1);
});

test('sync: 発言から 3 分たって返事も実行も無い時だけ、発言の id で 1 回だけ起こす', async t => {
  const { s, h, chat, clock } = await setup(t);
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  clock.t += WAKE_AFTER_MS - 1000;
  await chat.sync(CO);
  assert.equal(h.wakes.length, 0);
  clock.t += 2000;
  await chat.sync(CO);
  assert.equal(h.wakes.length, 1);
  assert.equal(h.wakes[0].issueId, issueId);
  assert.equal(h.wakes[0].idempotencyKey, 'm1');
  await chat.sync(CO);
  assert.equal(h.wakes.length, 1);
  // 続きの発言: 実行が始まっていれば起こさない
  s.pending.push(msg('m2', { threadIssueId: issueId }));
  await chat.poll(CO);
  h.runs.set(issueId, [{ id: 'r1', issueId, agentId: 'ag1', status: 'running', createdAt: new Date(clock.t + 1000).toISOString() }]);
  clock.t += WAKE_AFTER_MS + 5000;
  await chat.sync(CO);
  assert.equal(h.wakes.length, 1);
  // 続きの発言: 返事があれば起こさない
  s.pending.push(msg('m3', { threadIssueId: issueId }));
  await chat.poll(CO);
  h.agentComment(issueId, 'ag1', '返事');
  clock.t += WAKE_AFTER_MS + 5000;
  await chat.sync(CO);
  assert.equal(h.wakes.length, 1);
});

test('sync: 発言の後の最後の実行が失敗なら「返事できませんでした」の system の返事と failed を 1 回だけ出す', async t => {
  const { s, h, chat, clock } = await setup(t);
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  h.issues.get(issueId).status = 'in_progress';
  clock.t += 30_000;
  h.runs.set(issueId, [
    { id: 'r1', issueId, agentId: 'ag1', status: 'succeeded', createdAt: new Date(clock.t - 20_000).toISOString() },
    { id: 'r2', issueId, agentId: 'ag1', status: 'failed', createdAt: new Date(clock.t - 10_000).toISOString() },
  ]);
  await chat.sync(CO);
  const sys = s.replies.filter(r => r.role === 'system');
  assert.equal(sys.length, 1);
  assert.equal(sys[0].text, FAILED_TEXT);
  assert.equal(FAILED_TEXT, '返事できませんでした');
  assert.equal(s.statuses.at(-1).status, 'failed');
  await chat.sync(CO);
  assert.equal(s.replies.filter(r => r.role === 'system').length, 1);
  assert.equal(s.statuses.filter(x => x.status === 'failed').length, 1);
  // 発言の前の失敗は今の話の失敗にしない
  s.pending.push(msg('m2', { threadIssueId: issueId }));
  clock.t += 1000;
  await chat.poll(CO);
  await chat.sync(CO);
  assert.equal(s.statuses.at(-1).status, 'waiting');
});

test('sync: 話の状態を課題の状態と子の課題から作り、変わった時だけ送る', async t => {
  const { s, h, chat } = await setup(t);
  h.agents.push({ id: 'ag3', companyId: CO, name: '法務', role: 'general', title: null, status: 'idle' });
  s.pending.push(msg('m1', { agentId: 'sec' }));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  await chat.sync(CO);
  assert.deepEqual(s.statuses, [{ b: 'b1', t: 't1', status: 'waiting' }]);
  await chat.sync(CO);
  assert.equal(s.statuses.length, 1);
  h.issues.get(issueId).status = 'in_progress';
  h.issues.set('ch1', { id: 'ch1', companyId: CO, status: 'todo', assigneeAgentId: 'ag3', parentId: issueId, createdAt: new Date(T0).toISOString() });
  await chat.sync(CO);
  assert.deepEqual(s.statuses.at(-1), { b: 'b1', t: 't1', status: 'waiting', handedTo: '法務' });
  h.issues.get('ch1').status = 'done';
  h.issues.get(issueId).status = 'done';
  await chat.sync(CO);
  assert.deepEqual(s.statuses.at(-1), { b: 'b1', t: 't1', status: 'done' });
  assert.equal(s.statuses.length, 3);
});

// ---- 返事の後は持ち主が読むまで閉じない（0.15.8・2026-12-07 の決定 C・範囲 docs/review/2026-12-07-card-chat-notify-scope.md）
// 12-05・06: 事務担当が 2 分で答えて話の課題を done にし、答えが戻ってこないと感じた
const updates = h => h.calls.filter(c => c[0] === 'update').map(c => c[2].status);

test('読まれるまで閉じない: 返事を渡した後に担当が done にしたら sync が in_review に戻す・同じ返事で再び done にされたら戻さない・次の返事ではまた戻す・cancelled は戻さない', async t => {
  const { s, h, chat, clock } = await setup(t);
  assert.equal(HELD_STATUS, 'in_review');
  s.pending.push(msg('m1', { text: '判断カードから: Zenn の件' }));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  clock.t += 2 * 60_000;
  h.agentComment(issueId, 'ag1', 'Zenn の件の答えです');
  h.issues.get(issueId).status = 'done';
  await chat.sync(CO);
  assert.equal(s.replies.length, 1);
  assert.deepEqual(updates(h), ['in_review']);
  assert.equal(h.issues.get(issueId).status, 'in_review');
  h.issues.get(issueId).status = 'done'; // 担当がもう一度閉じた
  await chat.sync(CO);
  assert.deepEqual(updates(h), ['in_review'], '同じ返事で戻すのは 1 回だけ（担当と取り合わない）');
  // 続きの質問（閉じた課題なので todo に戻して書く）→ 次の返事の後にまた閉じられたら、また戻す
  s.pending.push(msg('m2', { threadIssueId: issueId, text: '続きの質問' }));
  clock.t += 60_000;
  await chat.poll(CO);
  clock.t += 60_000;
  h.agentComment(issueId, 'ag1', '二つ目の答え');
  h.issues.get(issueId).status = 'done';
  await chat.sync(CO);
  assert.deepEqual(updates(h), ['in_review', 'todo', 'in_review']);
  // 取り下げ（cancelled）は戻さない
  s.pending.push(msg('n1', { threadId: 't2' }));
  await chat.poll(CO);
  const other = s.sent.find(x => x.id === 'n1').issueId;
  clock.t += 60_000;
  h.agentComment(other, 'ag1', '答え');
  h.issues.get(other).status = 'cancelled';
  await chat.sync(CO);
  assert.equal(h.calls.filter(c => c[0] === 'update' && c[1] === other).length, 0);
});

test('読まれるまで閉じない: 返事の後の in_review は、アプリへ「済み」（done）で送り、waiting を送らない・持ち主の続きの発言の後は担当の番（waiting）', async t => {
  const { s, h, chat, clock } = await setup(t);
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  clock.t += 60_000;
  h.agentComment(issueId, 'ag1', '答えです');
  h.issues.get(issueId).status = 'in_review'; // 指示書のとおり担当が in_review で終えた
  await chat.sync(CO);
  assert.deepEqual(s.statuses.map(x => x.status), ['done']);
  assert.deepEqual(updates(h), [], '担当が in_review にした課題は触らない');
  await chat.sync(CO);
  assert.deepEqual(s.statuses.map(x => x.status), ['done']);
  // 返事の無い in_review（返事の前）は済みにしない
  s.pending.push(msg('m2', { threadIssueId: issueId }));
  clock.t += 60_000;
  await chat.poll(CO);
  await chat.sync(CO);
  assert.deepEqual(s.statuses.map(x => x.status), ['done', 'waiting']);
});

test('読まれるまで閉じない: in_review の課題への続きの発言は開き直し（update）をせず comment だけ', async t => {
  const { s, h, chat, clock } = await setup(t);
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  h.issues.get(issueId).status = 'in_review';
  s.pending.push(msg('m2', { threadIssueId: issueId, text: 'もう一つ' }));
  clock.t += 1000;
  await chat.poll(CO);
  assert.deepEqual(updates(h), []);
  assert.deepEqual(h.comments.get(issueId).map(c => c.body), ['もう一つ']);
  assert.equal(h.issues.get(issueId).status, 'in_review');
});

test('読まれるまで閉じない: 既読が返事の時刻以降になったら done にする・既読の前と、返事の前の既読では閉じない・閉じた後は触らない', async t => {
  const { s, h, chat, clock } = await setup(t);
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  clock.t += 60_000;
  const c = h.agentComment(issueId, 'ag1', '答え');
  h.issues.get(issueId).status = 'done';
  await chat.sync(CO);
  assert.deepEqual(updates(h), ['in_review']);
  // 返事の前の既読（既読の口が入ったら通知 API から入る値）
  const idx = h.getState('chatIssues');
  idx[issueId].readAt = new Date(Date.parse(c.createdAt) - 1000).toISOString();
  h.setState('chatIssues', idx);
  await chat.sync(CO);
  assert.deepEqual(updates(h), ['in_review']);
  idx[issueId].readAt = new Date(Date.parse(c.createdAt) + 5000).toISOString();
  h.setState('chatIssues', idx);
  await chat.sync(CO);
  assert.deepEqual(updates(h), ['in_review', 'done']);
  assert.equal(h.issues.get(issueId).status, 'done');
  await chat.sync(CO);
  assert.deepEqual(updates(h), ['in_review', 'done']);
  assert.equal(s.statuses.at(-1).status, 'done');
});

test('読まれるまで閉じない: 24 時間を過ぎても片付いていない話は sync が読み、最後のやり取りから 7 日で閉じる・閉じた後は窓の外で読まない', async t => {
  const { s, h, chat, clock } = await setup(t);
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  clock.t += 60_000;
  h.agentComment(issueId, 'ag1', '答え');
  h.issues.get(issueId).status = 'done';
  await chat.sync(CO);
  assert.equal(h.issues.get(issueId).status, 'in_review');
  clock.t += 25 * 3600_000;
  h.calls.length = 0;
  await chat.sync(CO);
  assert.ok(h.calls.some(x => x[0] === 'listComments' && x[1] === issueId), '24 時間の窓の外でも読む');
  assert.equal(h.issues.get(issueId).status, 'in_review');
  clock.t += READ_WAIT_MS;
  await chat.sync(CO);
  assert.equal(h.issues.get(issueId).status, 'done');
  assert.equal(READ_WAIT_MS, 7 * 24 * 3600_000);
  h.calls.length = 0;
  await chat.sync(CO);
  assert.ok(!h.calls.some(x => x[0] === 'listComments' && x[1] === issueId), '片付いた話は窓の外で読まない');
});

test('読まれるまで閉じない: 今日の秘書の話（見張りが開け直す）と、返事を渡す前の話は触らない', async t => {
  const { s, h, chat, clock } = await setup(t);
  s.pending.push(msg('m1'));
  await chat.poll(CO);
  const issueId = s.sent[0].issueId;
  h.issues.get(issueId).status = 'done'; // 返事を書かずに閉じた
  await chat.sync(CO);
  assert.deepEqual(updates(h), []);
  const idx = h.getState('chatIssues');
  idx[issueId].brief = true; idx[issueId].briefUser = 'u1';
  h.setState('chatIssues', idx);
  clock.t += 60_000;
  h.agentComment(issueId, 'ag1', '秘書の語りかけ');
  await chat.sync(CO);
  assert.deepEqual(updates(h), []);
});

test('sync: 担当の一覧を設定の部署で分け、設定に無い担当は「その他」。中身が変わった時だけ送る', async t => {
  const config = { departments: { [CO]: [{ key: 'back', name: '管理', agentIds: ['ag1', 'sec'] }], other: [{ key: 'x', name: 'x', agentIds: ['ag2'] }] }, secretaryId: { [CO]: 'sec' } };
  const { s, h, chat } = await setup(t, { config });
  h.agents.push({ id: 'gone', companyId: CO, name: '退職', role: 'general', title: null, status: 'terminated' });
  await chat.sync(CO);
  assert.equal(s.agents.length, 1);
  assert.deepEqual(s.agents[0], {
    b: 'b1',
    secretaryId: 'sec',
    companyId: CO,
    departments: [
      { key: 'back', name: '管理', agents: [{ id: 'ag1', name: '経理', role: '経理の担当', blurb: '請求書と支払い' }, { id: 'sec', name: '秘書', role: '秘書', blurb: '何でも受ける' }] },
      { key: OTHER_DEPARTMENT.key, name: 'その他', agents: [{ id: 'ag2', name: '営業', role: 'general', blurb: '' }] },
    ],
  });
  await chat.sync(CO);
  assert.equal(s.agents.length, 1);
  h.agents[1].name = '営業部';
  await chat.sync(CO);
  assert.equal(s.agents.length, 2);
  assert.equal(s.agents[1].departments[1].agents[0].name, '営業部');
  // 結びつけが増えたら、その結びつけには送る
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u2', status: 'active' } });
  await chat.sync(CO);
  assert.deepEqual(s.agents.slice(2).map(x => x.b), ['b2']);
  assert.equal(s.agents[2].companyId, CO);
});

test('sync: companyId の無い形で送り済みの結びつけにも、companyId を足した形を 1 回だけ送り直す', async t => {
  const config = { departments: { [CO]: [{ key: 'back', name: '管理', agentIds: ['ag1', 'sec'] }] }, secretaryId: { [CO]: 'sec' } };
  const { s, h, chat } = await setup(t, { config });
  // 0.5.0 の初版は { departments, secretaryId } の hash を記録していた
  const departments = [
    { key: 'back', name: '管理', agents: [{ id: 'ag1', name: '経理', role: '経理の担当', blurb: '請求書と支払い' }, { id: 'sec', name: '秘書', role: '秘書', blurb: '何でも受ける' }] },
    { key: OTHER_DEPARTMENT.key, name: 'その他', agents: [{ id: 'ag2', name: '営業', role: 'general', blurb: '' }] },
  ];
  const oldHash = createHash('sha256').update(JSON.stringify({ departments, secretaryId: 'sec' })).digest('hex').slice(0, 32);
  h.setState('chatAgents', { b1: oldHash });
  await chat.sync(CO);
  assert.equal(s.agents.length, 1);
  assert.equal(s.agents[0].companyId, CO);
  assert.deepEqual(s.agents[0].departments, departments);
  await chat.sync(CO);
  assert.equal(s.agents.length, 1);
});

test('notify-client: putAgents は companyId を body に入れる', async t => {
  const srv = await startNotify();
  t.after(() => srv.server.close());
  const notify = createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY });
  await notify.putAgents('b1', { departments: [], secretaryId: undefined, companyId: CO });
  assert.deepEqual(srv.s.agents, [{ b: 'b1', departments: [], secretaryId: null, companyId: CO }]);
});

test('worker: 口 /v1/tick の poll は判断の件が無くても未送の発言を取り、出来事 issue.comment.created で返事を渡す', async t => {
  const { default: plugin } = await import('../plugins/mobile/src/worker.mjs');
  const srv = await startNotify();
  t.after(() => srv.server.close());
  const clock = { t: T0 };
  const { ctx, h } = fakeHost(clock);
  h.agents = [{ id: 'ag1', companyId: CO, name: '経理', role: 'general', status: 'idle' }];
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' } });
  const handlers = {};
  Object.assign(ctx, {
    config: { get: async () => ({ notifyUrl: srv.url, notifyKey: { type: 'secret_ref', secretId: 's1' } }) },
    secrets: { resolve: async () => KEY },
    http: { fetch: (u, i) => fetch(u, i) },
    companies: { list: async () => [{ id: CO }], get: async () => ({ id: CO }) },
    // 本体と同じく、同じ出来事に登録した受け手を全部呼ぶ（話の受け手と通知の報告の受け手が別に登録される）
    events: { on: (ev, fn) => { const prev = handlers[ev]; handlers[ev] = prev ? async e => { await prev(e); await fn(e); } : fn; } },
    data: { register: () => {} }, actions: { register: () => {} },
    access: { members: { list: async () => [{ principalType: 'user', principalId: 'u1', status: 'active', membershipRole: 'owner' }] } },
    approvals: { list: async () => [], get: async () => null },
  });
  ctx.issues.list = async q => (q.status ? [] : [...h.issues.values()].filter(i => i.originId === q.originId));
  ctx.issues.listInteractions = async () => [];
  await plugin.definition.setup(ctx);
  srv.s.pending.push(msg('m1'));
  const r = await plugin.definition.onApiRequest({ routeKey: 'tick', companyId: CO, query: { what: 'poll' }, params: {}, body: null, actor: {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.chat.created, 1);
  const issueId = srv.s.sent[0].issueId;
  const c = h.agentComment(issueId, 'ag1', '返事');
  await handlers['issue.comment.created']({ eventType: 'issue.comment.created', companyId: CO, entityId: issueId, entityType: 'issue', payload: { commentId: c.id } });
  assert.deepEqual(srv.s.replies.map(x => x.commentId), [c.id]);
  const s2 = await plugin.definition.onApiRequest({ routeKey: 'tick', companyId: CO, query: { what: 'sync' }, params: {}, body: null, actor: {} });
  assert.equal(s2.body.chat.synced, true);
  assert.equal(srv.s.agents.length, 1);
});

test('poll: 判断の件から始めた話は、card と話をその人ごとに結び付ける（docs/design/2026-11-22-app-card-ux.md 2.2）', async t => {
  const { s, h, chat } = await setup(t);
  s.pending.push(msg('m1', { text: '判断の件から: 会議の日程', cardId: 'decision:co1:d1' }));
  await chat.poll(CO);
  const issue = [...h.issues.values()][0];
  const links = h.getState('cardThreads');
  assert.deepEqual(Object.keys(links), ['decision:co1:d1']);
  assert.equal(links['decision:co1:d1'].b1.issueId, issue.id);
  assert.equal(links['decision:co1:d1'].b1.threadId, 't1');
  assert.equal(links['decision:co1:d1'].b1.agentId, 'ag1');
  // card の無い話は結び付けない
  s.pending.push(msg('m2', { threadId: 't2', text: 'ふつうの話' }));
  await chat.poll(CO);
  assert.deepEqual(Object.keys(h.getState('cardThreads')), ['decision:co1:d1']);
});

// ---- 今日の秘書（0.10.6）: 見張りが秘書に作る「今日の秘書 <日>」を、その課題の本人（作った人）の結びつけだけで話にする（0.10.7） ----
const BRIEF_CFG = { secretaryId: { [CO]: 'sec' } };
function briefIssue(h, { id = 'brief1', title = '今日の秘書 2026-11-14', assigneeAgentId = 'sec', status = 'todo', createdAt = new Date(T0 - 10 * 60_000).toISOString(), createdByUserId = 'u1' } = {}) {
  const issue = { id, companyId: CO, title, description: '材料', status, assigneeAgentId, parentId: null, originKind: null, originId: null, createdAt, createdByUserId };
  h.issues.set(id, issue);
  return issue;
}
const owner = (userId = 'u1', membershipRole = 'owner') => ({ principalType: 'user', principalId: userId, status: 'active', membershipRole });

test('今日の秘書: 持ち主の結びつけに 1 回だけ話を始め（agentId=秘書・題=課題の題・key=brief:<日>:<課題>）、2 回目の回は新しい話を作らない', async t => {
  const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  const issue = briefIssue(h);
  const r = await chat.sync(CO);
  assert.equal(r.briefs, 1);
  assert.deepEqual(s.threadCalls, [{ b: 'b1', agentId: 'sec', title: issue.title, key: `brief:2026-11-14:${issue.id}` }]);
  const e = h.getState('chatIssues')[issue.id];
  assert.equal(e.threadId, 'pt-1');
  assert.deepEqual(e.threads, [{ bindingId: 'b1', threadId: 'pt-1', replied: [] }]);
  assert.equal(e.agentId, 'sec');
  // 2 回目の回: 索引にあるので口を呼ばない
  const r2 = await chat.sync(CO);
  assert.equal(r2.briefs, 0);
  assert.equal(s.threadCalls.length, 1);
  // 状態が失われても、通知 API は同じ key に同じ threadId を返す（新しい話は作らない）
  h.setState('chatIssues', {});
  await chat.sync(CO);
  assert.equal(s.threadCalls.length, 2);
  assert.equal(s.threads.size, 1);
  assert.equal(h.getState('chatIssues')[issue.id].threadId, 'pt-1');
  // 話の状態（waiting）を送る
  assert.ok(s.statuses.some(x => x.b === 'b1' && x.t === 'pt-1' && x.status === 'waiting'));
});

test('今日の秘書: 秘書のコメントは返事として渡り、見張りの材料のコメント（先頭が <!-- secretary-brief -->）は渡さない', async t => {
  const { s, h, chat, clock } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  const issue = briefIssue(h);
  // 材料は見張りが board の key（人の名義）で書く。担当の名義の材料も念のため渡さない
  h.comments.set(issue.id, [{ id: 'mat1', companyId: CO, issueId: issue.id, authorType: 'user', authorAgentId: null, authorUserId: 'u1', body: '<!-- secretary-brief -->\n材料', createdAt: new Date(T0).toISOString() }]);
  h.agentComment(issue.id, 'sec', '<!-- secretary-brief -->\n担当の名義の材料');
  await chat.sync(CO);
  assert.deepEqual(s.replies, []);
  const c = h.agentComment(issue.id, 'sec', 'おはようございます。今日は 10 時から会議です');
  const r = await chat.onCommentCreated({ companyId: CO, entityId: issue.id, payload: { issueId: issue.id, commentId: c.id } });
  assert.equal(r.replies, 1);
  assert.deepEqual(s.replies.map(x => [x.b, x.t, x.commentId, x.role]), [['b1', 'pt-1', c.id, 'agent']]);
  assert.equal(s.replies[0].text, 'おはようございます。今日は 10 時から会議です');
  // 読み直しでも 2 回目は渡さない・見張りの仕事なので発言が無い間は起こさない
  clock.t += 2 * WAKE_AFTER_MS;
  await chat.sync(CO);
  assert.equal(s.replies.length, 1);
  assert.deepEqual(h.wakes, []);
});

test('今日の秘書: 持ち主がアプリで書いた続きは、新しい課題でなく今日の秘書の課題の comment になる', async t => {
  const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  const issue = briefIssue(h);
  await chat.sync(CO);
  s.pending.push({ id: 'mb1', bindingId: 'b1', threadId: 'pt-1', agentId: 'sec', text: '会議の資料はどこ?' });
  const r = await chat.poll(CO);
  assert.equal(r.commented, 1);
  assert.equal(r.created, 0);
  assert.equal(h.issues.size, 1);
  assert.deepEqual((h.comments.get(issue.id) || []).map(c => [c.authorUserId, c.body]), [['u1', '会議の資料はどこ?']]);
  assert.deepEqual(s.sent.map(x => [x.id, x.issueId]), [['mb1', issue.id]]);
});

test('今日の秘書: 秘書でない担当の課題・取り下げた課題・題の形が違う課題・24 時間より前の課題では話を始めない', async t => {
  const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  briefIssue(h, { id: 'x1', assigneeAgentId: 'ag1' });
  briefIssue(h, { id: 'x2', status: 'cancelled' });
  briefIssue(h, { id: 'x3', title: '今日の秘書 2026-11-14 の続き' });
  briefIssue(h, { id: 'x4', title: '今日の秘書 2026-11-12', createdAt: new Date(T0 - 2 * 24 * 60 * 60_000).toISOString() });
  const r = await chat.sync(CO);
  assert.equal(r.briefs, 0);
  assert.deepEqual(s.threadCalls, []);
  assert.deepEqual(h.getState('chatIssues') ?? {}, {});
});

test('今日の秘書: 本人の結びつけが無い会社（結びつけが無い・本人でない人だけ・本人が分からない・秘書の設定が無い）では話を始めない', async t => {
  // 課題を作った人（本人）でない人の結びつけだけ
  {
    const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
    h.members = [owner('u1')];
    briefIssue(h, { createdByUserId: 'u9' });
    await chat.sync(CO);
    assert.deepEqual(s.threadCalls, []);
  }
  // 本人が分からない課題（作った人が無い）
  {
    const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
    h.members = [owner('u1')];
    briefIssue(h, { createdByUserId: null });
    await chat.sync(CO);
    assert.deepEqual(s.threadCalls, []);
  }
  // 結びつけが 1 つも無い
  {
    const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
    h.members = [owner('u1')];
    h.setState('bindings', {});
    briefIssue(h);
    await chat.sync(CO);
    assert.deepEqual(s.threadCalls, []);
  }
  // 持ち主の結びつけが失効している
  {
    const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
    h.members = [owner('u2')];
    briefIssue(h, { createdByUserId: 'u2' });
    await chat.sync(CO);
    assert.deepEqual(s.threadCalls, []);
  }
  // 秘書の設定が無い
  {
    const { s, h, chat } = await setup(t);
    h.members = [owner('u1')];
    briefIssue(h);
    await chat.sync(CO);
    assert.deepEqual(s.threadCalls, []);
  }
});

test('今日の秘書: 本人の結びつけが 2 つ（2 台の端末）なら両方に話を始め、秘書の返事は両方に渡る。話を始められなかった結びつけは次の回にやり直す', async t => {
  const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1'), owner('u3')];
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b3: { userId: 'u1', status: 'active' } });
  const issue = briefIssue(h);
  await chat.sync(CO);
  assert.deepEqual(s.threadCalls.map(x => x.b).sort(), ['b1', 'b3']);
  const e = h.getState('chatIssues')[issue.id];
  assert.deepEqual(e.threads.map(x => x.bindingId).sort(), ['b1', 'b3']);
  const c = h.agentComment(issue.id, 'sec', 'おはようございます');
  await chat.onCommentCreated({ companyId: CO, entityId: issue.id, payload: { issueId: issue.id } });
  assert.deepEqual(s.replies.map(x => x.b).sort(), ['b1', 'b3']);
  assert.ok(s.replies.every(x => x.commentId === c.id));
  // 話を始められなかった結びつけ（通知 API の一時的な失敗）は飛ばし、次の回に足す
  const { s: s2, h: h2, chat: chat2 } = await setup(t, { config: BRIEF_CFG });
  h2.members = [owner('u1'), owner('u4')];
  h2.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b4: { userId: 'u1', status: 'active' } });
  const i2 = briefIssue(h2);
  s2.failThreads.add('b4');
  await chat2.sync(CO);
  assert.deepEqual(h2.getState('chatIssues')[i2.id].threads.map(x => x.bindingId), ['b1']);
  s2.failThreads.clear();
  await chat2.sync(CO);
  assert.deepEqual(h2.getState('chatIssues')[i2.id].threads.map(x => x.bindingId).sort(), ['b1', 'b4']);
  assert.equal(s2.threads.size, 2);
});

// ---- 独立レビュー（PR #272）の直し ----
test('今日の秘書: 2 つの結びつけのうち 1 つが 410 binding-not-active を返しても、もう 1 つには全部のコメントが渡る', async t => {
  const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1'), owner('u3')];
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b3: { userId: 'u1', status: 'active' } });
  const issue = briefIssue(h);
  await chat.sync(CO);
  const e = h.getState('chatIssues')[issue.id];
  const bad = e.threads.find(x => x.bindingId === 'b1').threadId;
  s.goneThreads.add(bad); // b1 の話は、通知 API の側で結びつけが失効した
  const c1 = h.agentComment(issue.id, 'sec', '一つ目');
  const c2 = h.agentComment(issue.id, 'sec', '二つ目');
  await chat.onCommentCreated({ companyId: CO, entityId: issue.id, payload: { issueId: issue.id } });
  assert.deepEqual(s.replies.filter(x => x.b === 'b3').map(x => x.commentId), [c1.id, c2.id]);
  assert.deepEqual(s.replies.filter(x => x.b === 'b1'), []);
  // plugin の側でも失効した結びつけには送らない（読み直しで送り直さない・状態も送らない）
  h.setState('bindings', { b1: { userId: 'u1', status: 'revoked' }, b3: { userId: 'u1', status: 'active' } });
  const before = s.requests.length;
  const c3 = h.agentComment(issue.id, 'sec', '三つ目');
  await chat.sync(CO);
  assert.deepEqual(s.replies.filter(x => x.b === 'b3').map(x => x.commentId), [c1.id, c2.id, c3.id]);
  assert.ok(!s.requests.slice(before).some(r => r.includes(`/bindings/b1/`)));
});

test('今日の秘書: 秘書のコメントが 5 つある課題で話を始めると、渡るのは最初（朝の全体像）と最新の 1 つずつ。後から足した結びつけにも同じ 2 つ（0.16.2）', async t => {
  const { s, h, chat, clock } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  const issue = briefIssue(h);
  const cs = [];
  for (let i = 1; i <= 5; i++) { clock.t += 1000; cs.push(h.agentComment(issue.id, 'sec', `語りかけ ${i}`)); }
  await chat.sync(CO);
  assert.deepEqual(s.replies.map(x => [x.b, x.commentId]), [['b1', cs[0].id], ['b1', cs[4].id]]);
  // 次の秘書のコメントは渡る
  const c6 = h.agentComment(issue.id, 'sec', '語りかけ 6');
  await chat.onCommentCreated({ companyId: CO, entityId: issue.id, payload: { issueId: issue.id } });
  assert.deepEqual(s.replies.map(x => x.commentId), [cs[0].id, cs[4].id, c6.id]);
  // 後から足した持ち主の結びつけには、その時の最初と最新の 1 つずつ
  h.members = [owner('u1'), owner('u3')];
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b3: { userId: 'u1', status: 'active' } });
  await chat.sync(CO);
  assert.deepEqual(s.replies.filter(x => x.b === 'b3').map(x => x.commentId), [cs[0].id, c6.id]);
  assert.equal(s.replies.filter(x => x.b === 'b1').length, 3);
});

test('今日の秘書: 見張りが起こした実行の失敗では「返事できませんでした」を出さない。持ち主がアプリで書いた後の失敗だけ出す', async t => {
  const { s, h, chat, clock } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  const issue = briefIssue(h);
  await chat.sync(CO);
  clock.t += 60_000;
  h.runs.set(issue.id, [{ id: 'run1', status: 'failed', createdAt: new Date(clock.t).toISOString() }]);
  await chat.sync(CO);
  assert.deepEqual(s.replies.filter(x => x.role === 'system'), []);
  // 持ち主が書いた後の失敗は出す
  clock.t += 60_000;
  s.pending.push({ id: 'mb1', bindingId: 'b1', threadId: 'pt-1', agentId: 'sec', text: 'どうなった?' });
  await chat.poll(CO);
  clock.t += 60_000;
  h.runs.set(issue.id, [{ id: 'run1', status: 'failed', createdAt: new Date(T0).toISOString() }, { id: 'run2', status: 'failed', createdAt: new Date(clock.t).toISOString() }]);
  await chat.sync(CO);
  assert.deepEqual(s.replies.filter(x => x.role === 'system').map(x => [x.commentId, x.text]), [['run-failed:run2', FAILED_TEXT]]);
});

test('今日の秘書: アプリの話が 20 件を超えていても、24 時間の内の今日の秘書の話は読み直す', async t => {
  const { s, h, chat, clock } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  const issue = briefIssue(h, { createdAt: new Date(T0 - 60 * 60_000).toISOString() });
  // 今日の秘書より新しいアプリの話を 25 件
  const idx = {};
  for (let i = 0; i < 25; i++) {
    const id = `app${i}`;
    h.issues.set(id, { id, companyId: CO, title: `話 ${i}`, status: 'todo', assigneeAgentId: 'ag1', parentId: null, createdAt: new Date(T0).toISOString() });
    idx[id] = { threadId: `t-${i}`, bindingId: 'b1', agentId: 'ag1', lastMessageId: `m${i}`, lastMessageAt: new Date(T0 - i * 1000).toISOString(), replied: [], failedRuns: [], woke: `m${i}`, statusKey: JSON.stringify(['waiting', null]) };
  }
  h.setState('chatIssues', idx);
  await chat.sync(CO);
  assert.ok(h.getState('chatIssues')[issue.id]);
  clock.t += 1000;
  const c = h.agentComment(issue.id, 'sec', '語りかけ');
  // 出来事を取りこぼしても、読み直しで渡る
  const r = await chat.sync(CO);
  assert.equal(r.threads, 21);
  assert.deepEqual(s.replies.map(x => x.commentId), [c.id]);
});

test('今日の秘書: 同じ会社のほかの持ち主の結びつけには、話を始めず返事も渡さない（0.10.7・秘書の話は本人だけ）', async t => {
  const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1'), owner('u2')];
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u2', status: 'active' } });
  const issue = briefIssue(h);
  await chat.sync(CO);
  assert.deepEqual(s.threadCalls.map(x => x.b), ['b1']);
  h.agentComment(issue.id, 'sec', '13:15 から会議です');
  await chat.onCommentCreated({ companyId: CO, entityId: issue.id, payload: { issueId: issue.id } });
  assert.deepEqual(s.replies.map(x => x.b), ['b1']);
  assert.ok(!s.statuses.some(x => x.b === 'b2'));
});

test('今日の秘書: 0.10.6 で本人でない結びつけに始めた話は、次の回で外し、そこへは渡さない', async t => {
  const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1'), owner('u2')];
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u2', status: 'active' } });
  const issue = briefIssue(h);
  // 0.10.6 の形の索引（briefUser なし・b2 にも話がある）
  h.setState('chatIssues', { [issue.id]: { threadId: 'pt-1', bindingId: 'b1', agentId: 'sec', brief: true, lastMessageId: `brief:${issue.id}`, lastMessageAt: issue.createdAt, replied: [], failedRuns: [], woke: `brief:${issue.id}`, statusKey: null,
    threads: [{ bindingId: 'b1', threadId: 'pt-1', replied: [] }, { bindingId: 'b2', threadId: 'pt-2', replied: [] }] } });
  await chat.sync(CO);
  const e = h.getState('chatIssues')[issue.id];
  assert.equal(e.briefUser, 'u1');
  assert.deepEqual(e.threads.map(x => x.bindingId), ['b1']);
  h.agentComment(issue.id, 'sec', '15:30 から会議です');
  await chat.onCommentCreated({ companyId: CO, entityId: issue.id, payload: { issueId: issue.id } });
  assert.ok(s.replies.length >= 1);
  assert.ok(s.replies.every(x => x.b === 'b1'));
});

test('今日の秘書: 本人でない結びつけからの発言は、今日の秘書の課題に書かない（本人が分からない古い索引には誰も書けない）', async t => {
  const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1'), owner('u2')];
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u2', status: 'active' } });
  const issue = briefIssue(h);
  // 0.10.6 の形の索引: 上の段は本人でない b2・threads にも b2 の話がある・briefUser なし
  const old = { threadId: 'pt-2', bindingId: 'b2', agentId: 'sec', brief: true, lastMessageId: `brief:${issue.id}`, lastMessageAt: issue.createdAt, replied: [], failedRuns: [], woke: `brief:${issue.id}`, statusKey: null,
    threads: [{ bindingId: 'b2', threadId: 'pt-2', replied: [] }] };
  h.setState('chatIssues', { [issue.id]: { ...old } });
  const count = () => (h.comments.get(issue.id) || []).filter(c => c.authorType === 'user').length;
  const before = count();
  // 移し替えの前: briefUser が無いので、b2 からの発言は書かない
  s.pending.push(msg('m-x0', { bindingId: 'b2', threadId: 'pt-2', agentId: 'sec', text: '予定を教えて' }));
  await chat.poll(CO);
  assert.equal(count(), before);
  // 移し替えの後: threads が空になっても上の段に b2 が残らず、b2 からの発言は書かない
  await chat.sync(CO);
  const e = h.getState('chatIssues')[issue.id];
  assert.notEqual(e.bindingId, 'b2');
  assert.ok(!(e.threads || []).some(x => x.bindingId === 'b2'));
  s.pending.push(msg('m-x1', { bindingId: 'b2', threadId: 'pt-2', agentId: 'sec', text: '予定を教えて' }));
  await chat.poll(CO);
  assert.equal(count(), before);
  // 本人の話からの発言は書ける
  const mine = e.threads.find(x => x.bindingId === 'b1');
  s.pending.push(msg('m-x2', { bindingId: 'b1', threadId: mine.threadId, agentId: 'sec', text: 'ありがとう' }));
  await chat.poll(CO);
  assert.equal(count(), before + 1);
});

test('今日の秘書: やり直しで新しい話の道から続きに回る時も、本人でない結びつけの発言は今日の秘書の課題に書かない', async t => {
  const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1'), owner('u2')];
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u2', status: 'active' } });
  // 24 時間より古い 0.10.6 の索引（移し替えの外・briefUser なし・b2 の話を持つ）
  const issue = briefIssue(h, { createdAt: new Date(T0 - 2 * 24 * 60 * 60_000).toISOString() });
  h.setState('chatIssues', { [issue.id]: { threadId: 'pt-2', bindingId: 'b2', agentId: 'sec', brief: true, lastMessageId: `brief:${issue.id}`, lastMessageAt: issue.createdAt, replied: [], failedRuns: [], woke: `brief:${issue.id}`, statusKey: null,
    threads: [{ bindingId: 'b2', threadId: 'pt-2', replied: [] }] } });
  // 前の回に新しい話として記録したが課題を作る前に落ちた発言
  h.setState('chatMessages', { 'm-y': { kind: 'created', threadId: 'pt-2', bindingId: 'b2', at: new Date(T0 - 60_000).toISOString() } });
  const count = () => (h.comments.get(issue.id) || []).filter(c => c.authorType === 'user').length;
  const before = count();
  s.pending.push(msg('m-y', { bindingId: 'b2', threadId: 'pt-2', agentId: 'sec', text: '予定を教えて' }));
  await chat.poll(CO);
  assert.equal(count(), before);
  assert.equal(h.issues.get(issue.id).status, 'todo');
});

// ---- 今日の秘書の課題を一覧の全部から探す（0.16.1・範囲 docs/review/2026-12-08-brief-thread-paging-scope.md） ----
// 本体の一覧は limit・offset で切って返し（offset は 2 回掛かる・host-list-window.mjs）、並びは作った日の順でない（12-08 に秘書の課題が 352 件の会社で、その日の課題が先頭 100 件に無かった）
function pagedList(h, { order = list => list } = {}) {
  const calls = [];
  const base = h.issues;
  const list = async ({ companyId, assigneeAgentId, limit, offset }) => {
    calls.push({ assigneeAgentId, limit, offset });
    if (h.failList) throw new Error('list failed');
    const all = order([...base.values()].filter(i => i.companyId === companyId && (!assigneeAgentId || i.assigneeAgentId === assigneeAgentId)));
    return hostWindow(all, { limit, offset }).map(x => structuredClone(x));
  };
  return { list, calls };
}
const fillSecretary = (h, n) => { for (let i = 0; i < n; i++) h.issues.set(`old${i}`, { id: `old${i}`, companyId: CO, title: `秘書の仕事 ${i}`, status: 'done', assigneeAgentId: 'sec', parentId: null, createdAt: new Date(T0 - (i + 2) * 24 * 60 * 60_000).toISOString() }); };
const briefLast = list => [...list.filter(i => !/^今日の秘書/.test(i.title)), ...list.filter(i => /^今日の秘書/.test(i.title))];

test('今日の秘書: 秘書の課題が 100 件を超え、今日の課題が一覧の先頭 100 件に無くても、話を始める（12-08 の取りこぼし）', async t => {
  const { s, h, ctx, chat } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  fillSecretary(h, 350);
  const issue = briefIssue(h, { title: '今日の秘書 2026-11-14' });
  const p = pagedList(h, { order: briefLast });
  ctx.issues.list = p.list;
  const r = await chat.sync(CO);
  assert.equal(r.briefs, 1);
  assert.deepEqual(s.threadCalls.map(x => x.key), [`brief:2026-11-14:${issue.id}`]);
  assert.ok(h.getState('chatIssues')[issue.id]);
  // 本体の口は offset が 2 回掛かるので、offset で頁を読まず、1 回の大きな limit で全部読む
  assert.deepEqual(p.calls.filter(c => c.assigneeAgentId === 'sec').map(c => [c.limit, c.offset]), [[2000, undefined]]);
});

test('今日の秘書: 全部を読むのは間を置いて（5 分ごと）。間の回は覚えた課題を 1 件ずつ読み、新しい結びつけにも話を始める', async t => {
  const { s, h, ctx, chat, clock } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  fillSecretary(h, 150);
  const issue = briefIssue(h);
  const p = pagedList(h, { order: briefLast });
  ctx.issues.list = p.list;
  await chat.sync(CO);
  const scans = () => p.calls.filter(c => c.assigneeAgentId === 'sec').length;
  const first = scans();
  assert.equal(first, 1);
  // 間の回: 一覧を読まない。足した結びつけには覚えた課題から話を始める
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b3: { userId: 'u1', status: 'active' } });
  clock.t += 60_000;
  const r = await chat.sync(CO);
  assert.equal(scans(), first);
  assert.equal(r.briefs, 1);
  assert.ok(s.threadCalls.some(x => x.b === 'b3' && x.key === `brief:2026-11-14:${issue.id}`));
  // 5 分たったら全部を読み直し、その間に作られた課題も見つける
  const next = briefIssue(h, { id: 'brief2', title: '今日の秘書 2026-11-15', createdAt: new Date(clock.t).toISOString() });
  clock.t += 5 * 60_000;
  await chat.sync(CO);
  assert.ok(scans() > first);
  assert.ok(h.getState('chatIssues')[next.id]);
});

test('今日の秘書: 上限（2000 件）まで読んでも終わらない時と、一覧が読めない時は warn を出す。読めない時は覚えた課題で続ける', async t => {
  const { s, h, ctx, chat, clock } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  const issue = briefIssue(h);
  const p = pagedList(h);
  ctx.issues.list = p.list;
  await chat.sync(CO);
  assert.ok(h.getState('chatIssues')[issue.id]);
  // 一覧が読めない: warn を出し、覚えた課題で新しい結びつけに話を始める
  h.failList = true;
  h.setState('bindings', { b1: { userId: 'u1', status: 'active' }, b3: { userId: 'u1', status: 'active' } });
  clock.t += 5 * 60_000;
  const logs = h.logs.length;
  await chat.sync(CO);
  assert.ok(h.logs.slice(logs).some(l => l.includes('mobile: brief issues could not be listed')));
  assert.ok(s.threadCalls.some(x => x.b === 'b3'));
  // 上限まで読んでも終わらない（2100 件）: warn を出し、読めた分で続ける
  h.failList = false;
  fillSecretary(h, 2100);
  clock.t += 5 * 60_000;
  const before = p.calls.length;
  const logs2 = h.logs.length;
  await chat.sync(CO);
  assert.equal(p.calls.slice(before).filter(c => c.assigneeAgentId === 'sec').length, 1);
  assert.ok(h.logs.slice(logs2).some(l => l.includes('mobile: brief issues were not all read')));
});

// ---- 朝の語りかけを届ける・秘書の止まりを知らせる（0.16.2・範囲 docs/review/2026-12-08-secretary-availability-scope.md） ----
test('今日の秘書: 課題ができた出来事（issue.created）で、その場で話を始める（毎分の回と 5 分ごとの一覧を待たない）', async t => {
  const { s, h, ctx, chat, clock } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  fillSecretary(h, 10);
  // 前の回の一覧を覚えた直後（5 分の間）に今日の課題ができる
  await chat.sync(CO);
  const p = pagedList(h); ctx.issues.list = p.list;
  clock.t += 60_000;
  const issue = briefIssue(h, { id: 'morning', title: '今日の秘書 2026-11-14', createdAt: new Date(clock.t).toISOString() });
  const r = await chat.onIssueCreated({ companyId: CO, entityId: issue.id, payload: {} });
  assert.equal(r.briefs, 1);
  assert.deepEqual(s.threadCalls.map(x => x.key), [`brief:2026-11-14:${issue.id}`]);
  // 秘書の朝の語りかけは、そのまま返事として渡る
  const c = h.agentComment(issue.id, 'sec', 'おはようございます。今日の全体です');
  await chat.onCommentCreated({ companyId: CO, entityId: issue.id, payload: { issueId: issue.id } });
  assert.deepEqual(s.replies.map(x => x.commentId), [c.id]);
  // 今日の秘書でない課題・ほかの担当の課題は話にしない（一覧も読まない）
  h.issues.set('x1', { id: 'x1', companyId: CO, title: '請求書', status: 'todo', assigneeAgentId: 'sec', createdAt: new Date(clock.t).toISOString(), createdByUserId: 'u1' });
  assert.equal((await chat.onIssueCreated({ companyId: CO, entityId: 'x1' })).briefs, 0);
  assert.equal((await chat.onIssueCreated({ companyId: CO })).ignored, true);
  assert.equal(s.threadCalls.length, 1);
  // 次の毎分の回でも、覚えた課題として読み、二つ目の話は作らない
  clock.t += 60_000;
  await chat.sync(CO);
  assert.equal(s.threads.size, 1);
});

test('今日の秘書: 話を始めるのが遅れた時は、その日の最初の語りかけ（朝の全体像）と最新の 1 つを渡す', async t => {
  const { s, h, chat, clock } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  const issue = briefIssue(h);
  const cs = [];
  for (let i = 1; i <= 4; i++) { clock.t += 1000; cs.push(h.agentComment(issue.id, 'sec', `語りかけ ${i}`)); }
  await chat.sync(CO);
  assert.deepEqual(s.replies.map(x => x.commentId), [cs[0].id, cs[3].id]);
});

test('今日の秘書: 見張りが持ち主の名義で書いた止まりの知らせ（先頭が <!-- secretary-stopped -->）は system の返事で 1 回渡す。ほかの人の名義は渡さない', async t => {
  const { s, h, chat } = await setup(t, { config: BRIEF_CFG });
  h.members = [owner('u1')];
  const issue = briefIssue(h);
  await chat.sync(CO);
  const stop = { id: 'stop1', companyId: CO, issueId: issue.id, authorType: 'user', authorAgentId: null, authorUserId: 'u1', body: '<!-- secretary-stopped -->\n秘書は ChatGPT の枠で止まっています。戻りは 12/10 17:10。', createdAt: new Date(T0).toISOString() };
  const other = { ...stop, id: 'stop2', authorUserId: 'u9' };
  h.comments.set(issue.id, [stop, other]);
  await chat.onCommentCreated({ companyId: CO, entityId: issue.id, payload: { issueId: issue.id } });
  assert.deepEqual(s.replies.map(x => [x.commentId, x.role]), [['stop1', 'system']]);
  assert.equal(s.replies[0].text, '秘書は ChatGPT の枠で止まっています。戻りは 12/10 17:10。');
  await chat.sync(CO);
  assert.equal(s.replies.length, 1);
});

test('秘書へ依頼→作業中→結果の確認待ち。既読にしてもタスクは完了しない', async t => {
  const { s, h, chat, clock } = await setup(t);
  s.pending.push(msg('task1',{agentId:'sec',text:'資料を作ってください'}));
  assert.equal((await chat.poll(CO)).created,1);
  const id=s.sent[0].issueId;
  const state=()=>h.getState('linkedWork')[0].work.state;
  assert.equal(state(),'queued');
  h.issues.get(id).status='in_progress';
  await chat.sync(CO);
  assert.equal(state(),'working');
  clock.t+=5000;
  s.pending.push(msg('extra',{agentId:'sec',threadIssueId:id,text:'補足です。対象は来週の会議です'}));
  assert.equal((await chat.poll(CO)).commented,1);
  assert.equal(h.getState('linkedWork').length,1);
  clock.t+=5000;
  const reply=h.agentComment(id,'sec','下書きができました');
  h.issues.get(id).status='done';
  await chat.sync(CO);
  assert.equal(state(),'review');
  const idx=h.getState('chatIssues');
  idx[id].readAt=new Date(Date.parse(reply.createdAt)+5000).toISOString();
  h.setState('chatIssues',idx);
  await chat.sync(CO);
  assert.equal(h.issues.get(id).status,'done');
  assert.equal(state(),'review');
});

const attachment = {id:'file1',messageId:'m1',threadId:'t1',bindingId:'b1',name:'見本.pdf',mime:'application/pdf',base64:'YWJj'};
const attached = () => msg('m1',{files:[{id:'file1'}],text:'[chat-file:file1]'});
test('添付の欠落、他人、別の会話、別発言、破損、上限超過時は配達せず、同じ話の次も待つ',async t=>{
  const {s,h,chat}=await setup(t);
  s.pending=[attached(),msg('m2')];
  for(const patch of [null,{bindingId:'bOld'},{threadId:'t2'},{messageId:'m2'},{id:'x'},{base64:'!'},{base64:'A'.repeat(4194308)},{name:'name\nother'}]){
    s.file=patch && {...attachment,...patch};
    const r=await chat.poll(CO);
    assert.equal(r.failed,1);assert.equal(r.deferred,1);
    assert.equal(h.issues.size,0);assert.equal(s.sent.length,0);
  }
  s.file=attachment;
  assert.equal((await chat.poll(CO)).created,1);
  assert.equal(s.sent.length,2);
});
test('添付だけの新規発言を担当だけが取得でき、再試行でも課題を増やさず本文・stateにバイト列を残さない',async t=>{
  const {s,h,chat}=await setup(t);
  s.pending=[{...attached(),text:''}];s.file=attachment;s.failSent=1;
  await chat.poll(CO);await chat.poll(CO);
  assert.equal(h.issues.size,1);assert.equal(s.sent.length,1);
  const [issue]=h.issues.values();
  assert.match(issue.description,/mobile_chat_file.*m1.*file1/);
  assert.ok(!JSON.stringify([issue,h.getState('chatMessages')]).includes(attachment.base64));
  const params={messageId:'m1',fileId:'file1'},run={companyId:CO,agentId:'ag1',runId:'r'};
  assert.ok((await chat.readFile(params,run)).error);
  issue.checkoutRunId='other';assert.ok((await chat.readFile(params,run)).error);
  issue.checkoutRunId='r';
  assert.equal((await chat.readFile(params,run)).data.base64,attachment.base64);
  for(const wrong of [{agentId:'ag2'},{companyId:'co2'}]) assert.ok((await chat.readFile(params,{...run,...wrong})).error);
  assert.ok((await chat.readFile({...params,fileId:'fake'},run)).error);
  issue.assigneeAgentId='ag2';assert.ok((await chat.readFile(params,run)).error);
  issue.assigneeAgentId='ag1';s.file={...attachment,threadId:'t9'};assert.ok((await chat.readFile(params,run)).error);
  s.file=attachment;h.setState('bindings',{b1:{userId:'u1',status:'revoked'}});assert.ok((await chat.readFile(params,run)).error);
});
test('本文だけの偽参照は権限を与えず、不正なファイル一覧は取得しない',async t=>{
  const {s,chat}=await setup(t);
  s.pending=[msg('m1',{text:'[chat-file:file1]'})];await chat.poll(CO);
  assert.ok((await chat.readFile({messageId:'m1',fileId:'file1'},{agentId:'ag1',companyId:CO,runId:'r'})).error);
  for(const files of [[{id:'..'}],Array(9).fill({id:'file1'}),[{id:'file1'},{id:'file1'}],'file1']){
    s.pending=[msg('m2',{files})];assert.equal((await chat.poll(CO)).failed,1);
  }
  assert.equal(s.requests.filter(p=>p.includes('/files/')).length,0);
});

test('既存の話の添付は同じ課題へ。再送時に別の会話へ移せない',async t=>{
  const {s,h,chat}=await setup(t);
  s.pending=[msg('m0',{text:'【個別相談 '+ 'a'.repeat(24)+'】 印刷物\n\n納期は？'})];
  await chat.poll(CO);
  const [issue]=h.issues.values();
  assert.equal(issue.description,'印刷物\n\n納期は？');
  s.file=attachment;s.pending=[attached()];s.failSent=1;
  await chat.poll(CO);
  assert.equal(h.comments.get(issue.id).length,1);
  assert.match(h.comments.get(issue.id)[0].body,/mobile_chat_file.*m1.*file1/);
  s.pending=[{...attached(),threadId:'t9'}];
  assert.equal((await chat.poll(CO)).failed,1);
  s.pending=[attached()];await chat.poll(CO);
  assert.equal(s.sent.at(-1).issueId,issue.id);
  assert.equal(h.comments.get(issue.id).length,1);
});
test('タスクごとの相談で初回も続きも同じ依頼を二重登録しない',async t=>{
 const {s,h,chat}=await setup(t);
 s.pending.push(msg('taskchat',{agentId:'sec',text:'【個別相談 '+'a'.repeat(24)+'】 申請\n\n確認して'}));
 assert.equal((await chat.poll(CO)).created,1);
 const id=s.sent[0].issueId;
 s.pending.push(msg('more',{agentId:'sec',threadIssueId:id,text:'もう一度確認して'}));
 assert.equal((await chat.poll(CO)).commented,1);
 assert.equal(h.getState('linkedWork')?.length??0,0);
});
