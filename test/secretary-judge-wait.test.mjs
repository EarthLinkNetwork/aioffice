// 秘書の見回り（/tick）が、カードの確かめの束（mobile の plugin が判定の担当に渡す課題）を先に通す事の試験。
// 仕様 docs/design/2026-12-04-question-judge-gate.md の 3・範囲 docs/review/2026-12-04-ai-judge-scope.md。偽の本体は secretary-worker.test.mjs と同じ形
import test from 'node:test';
import assert from 'node:assert/strict';
import { hostWindow } from './host-list-window.mjs';
import { handleTick } from '../plugins/secretary/src/worker.mjs';
import { singleFlight } from '../plugins/notify/src/lib.mjs';
import { ROUND, ROUND_ORIGIN, JUDGE_ORIGIN } from '../plugins/secretary/src/lib.mjs';
import manifest from '../plugins/secretary/src/manifest.mjs';

const A = 'company-a';
const MIN = 60_000;

function fakeStore() {
  const rows = []; let seq = 0;
  return {
    rows,
    add(companyId, r) { rows.push({ id: String(++seq), companyId, state: 'pending', attempts: 0, roundIssueId: null, issueId: '', actorType: 'user', occurredAt: new Date(r.at).toISOString(), ...r }); },
    pending: async c => rows.filter(r => r.companyId === c && r.state === 'pending').map(r => ({ ...r })),
    setState: async (c, ids, state) => { for (const r of rows) if (r.companyId === c && ids.includes(r.id)) r.state = state; },
    send: async (c, ids, rid) => { for (const r of rows) if (r.companyId === c && ids.includes(r.id)) Object.assign(r, { state: 'sent', roundIssueId: rid }); },
    finishRound: async (c, rid) => { for (const r of rows) if (r.companyId === c && r.roundIssueId === rid && r.state === 'sent') r.state = 'done'; },
    failRound: async (c, rid) => { for (const r of rows) if (r.companyId === c && r.roundIssueId === rid && r.state === 'sent') { r.state = 'pending'; r.roundIssueId = null; } },
    setPref: async (c, id, note) => { for (const r of rows) if (r.companyId === c && r.id === String(id)) Object.assign(r, { state: 'pref', note }); },
    prefs: async c => rows.filter(r => r.companyId === c && r.state === 'pref').reverse().slice(0, ROUND.prefN).map(r => ({ note: r.note, at: r.occurredAt })),
    requeue: async () => {},
    retry: async (c, ids) => { for (const r of rows) if (r.companyId === c && ids.includes(r.id)) { r.attempts++; r.state = r.attempts >= ROUND.maxAttempts ? 'dropped' : 'pending'; } },
    issuesByRuns: async () => [],
    prune: async () => {},
    counts: async c => rows.filter(r => r.companyId === c).reduce((m, r) => ({ ...m, [r.state]: (m[r.state] || 0) + 1 }), {}),
    lastEvent: async c => { const r = rows.filter(x => x.companyId === c).sort((x, y) => Number(y.id) - Number(x.id))[0]; return r ? { id: r.id, at: r.occurredAt } : null; },
  };
}
function fakeHost(t0) {
  let now = t0, n = 0;
  const issues = new Map(), comments = new Map(), state = new Map(), wakeups = [];
  const agents = new Map([['sec-a', { id: 'sec-a', companyId: A, status: 'idle' }]]);
  const listFails = { on: false };
  const deps = {
    now: () => now, flight: singleFlight(), store: fakeStore(),
    state: { get: async k => state.get(`${k.scopeId}|${k.stateKey}`) ?? null, set: async (k, v) => { state.set(`${k.scopeId}|${k.stateKey}`, structuredClone(v)); } },
    agents: { get: async (id, c) => { const a = agents.get(id); return a && a.companyId === c ? a : null; } },
    approvals: { get: async () => null },
    issues: {
      list: async ({ companyId, originKind, originId, status, offset, limit }) => {
        if (listFails.on && originKind === JUDGE_ORIGIN) throw new Error('list failed');
        return hostWindow([...issues.values()].filter(i => i.companyId === companyId && (!originKind || i.originKind === originKind) && (!originId || i.originId === originId) && (!status || (i.status || 'todo') === status)), { limit, offset });
      },
      get: async (id, c) => { const i = issues.get(id); return i && i.companyId === c ? i : null; },
      create: async x => { const id = `i${++n}`; const i = { id, identifier: `X-${n}`, createdAt: new Date(now).toISOString(), parentId: null, ...x }; issues.set(id, i); return i; },
      update: async (id, patch) => { Object.assign(issues.get(id), patch); return issues.get(id); },
      listComments: async id => comments.get(id) || [],
      createComment: async (id, body) => { const c = { id: `c${++n}`, body, authorType: 'system', createdAt: new Date(now).toISOString() }; comments.set(id, [...(comments.get(id) || []), c]); return c; },
      requestWakeup: async (id, c, o) => { wakeups.push({ id, ...o }); },
      getSubtree: async id => ({ issues: [...issues.values()].filter(i => i.parentId === id) }),
      summaries: { getOrchestration: async () => ({ runs: [] }) },
    },
  };
  const addIssue = (c, x) => { const id = x.id || `i${++n}`; issues.set(id, { id, identifier: id.toUpperCase(), companyId: c, title: 't', description: '', createdAt: new Date(now).toISOString(), parentId: null, ...x, id }); return issues.get(id); };
  return { deps, issues, wakeups, listFails, addIssue, advance: d => { now += d; }, get now() { return now; } };
}
const tick = (h, c, sec, extra = {}) => handleTick(h.deps, c, { secretaryAgentId: sec, lang: 'ja', timeZone: 'Asia/Tokyo', ...extra }).then(r => r.body);
const roundsOf = h => [...h.issues.values()].filter(i => i.originKind === ROUND_ORIGIN);

test('作って 30 分以内の確かめの束が開いている間は、見回りを始めない。30 分を越えた束・閉じた束は数えず、見回りが始まる', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const judge = h.addIssue(A, { id: 'judge-1', title: 'カードの確かめ（3 枚）', originKind: JUDGE_ORIGIN, originId: 'judge:1', status: 'todo', assigneeAgentId: 'sec-a' });
  assert.equal((await tick(h, A, 'sec-a')).created, null, '束が開いている間は始めない');
  assert.equal(roundsOf(h).length, 0);
  judge.status = 'in_progress';
  h.advance(29 * MIN);
  assert.equal((await tick(h, A, 'sec-a', { skipWait: true })).created, null, '29 分・進行中でも始めない（間隔を飛ばす呼び出しでも）');
  h.advance(MIN);
  const r = await tick(h, A, 'sec-a');
  assert.ok(r.created, '30 分を越えた束は開いているに数えない（返事の無い束が見回りを止め続けない）');
  assert.equal(roundsOf(h).length, 1);
  assert.ok(!h.issues.get(r.created.id).description.includes('カードの確かめ'), '束の課題は見回りの出来事に入らない');
});

test('閉じた束（done・cancelled）は数えない・束の一覧を読めない回は、見回りを止めない', async () => {
  for (const status of ['done', 'cancelled']) {
    const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
    h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
    h.addIssue(A, { id: 'judge-1', originKind: JUDGE_ORIGIN, status, assigneeAgentId: 'sec-a' });
    assert.ok((await tick(h, A, 'sec-a')).created, status);
  }
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  h.addIssue(A, { id: 'judge-1', originKind: JUDGE_ORIGIN, status: 'todo', assigneeAgentId: 'sec-a' });
  h.listFails.on = true;
  assert.ok((await tick(h, A, 'sec-a')).created, '読めないだけでは止めない');
});

test('束の課題そのものの出来事は、こだまとして見回りに渡さない・版は 0.3.1', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  const judge = h.addIssue(A, { id: 'judge-1', title: 'カードの確かめ（3 枚）', originKind: JUDGE_ORIGIN, status: 'done', assigneeAgentId: 'sec-a', createdAt: new Date(h.now - 60 * MIN).toISOString() });
  h.deps.store.add(A, { kind: 'issue', entityId: judge.id, at: h.now });
  assert.equal((await tick(h, A, 'sec-a')).created, null, '束の出来事だけでは見回りを作らない');
  assert.equal(roundsOf(h).length, 0);
  assert.equal(manifest.version, '0.3.1');
});
