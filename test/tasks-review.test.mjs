// 予定とタスク: 独立レビューの指摘の試験（秘書の口の出口・確かめの返事・人の口と秘書の口の同じ core・取り消し・見張りの依頼の拾い方）。
// 人の口と秘書の口は同じ偽の store（tasks-fake-store.mjs）の上で、同じ表に対して呼ぶ。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerTalkRoutes, exitOnly } from '../plugins/tasks/src/routes-agent.mjs';
import { registerHumanRoutes } from '../plugins/tasks/src/routes-human.mjs';
import { registerTick, digestText } from '../plugins/tasks/src/tick.mjs';
import { registerAssist } from '../plugins/tasks/src/assist.mjs';
import { rosterOf, scopeOf } from '../plugins/tasks/src/lib/guard.mjs';
import { talkGate, talkSanitize, talkLens } from '../plugins/tasks/src/lib/secretary.mjs';
import { splitOthersDone } from '../plugins/tasks/src/lib/watch.mjs';
import { TALK_ROUTES } from '../plugins/tasks/src/manifest.mjs';
import { fakeStore, fakeHost, wire, makeDeps } from './tasks-talk-fake.mjs';

const CO_A = 'co-a'; const CO_B = 'co-b'; const CO_ALL = 'co-all';
const A = 'user-a'; const B = 'user-b'; const C = 'user-c';
const SEC = 'agent-sec';
const T0 = Date.parse('2026-12-18T01:00:00Z');
const cfgBase = { secretaryAgentId: SEC, people: { [A]: { name: 'Owner A' }, [B]: { name: 'Partner B' }, [C]: { name: 'Third C' } }, companyOwners: { [CO_A]: A, [CO_B]: B } };
const PRIVATE_WORDS = ['Private A', 'Hidden plan of A', 'private memo', 'Inbox thing'];

function setup({ cfg = cfgBase, members = { [CO_A]: [A], [CO_B]: [B, A], [CO_ALL]: [A, B] }, membersThrow = false, now = T0 } = {}) {
  const { store, db } = fakeStore();
  const agents = [{ id: SEC, name: 'Secretary' }, { id: 'agent-acc', name: 'Accounting' }];
  const { ctx, h } = fakeHost({ companies: members, agents: { [CO_A]: agents, [CO_B]: agents, [CO_ALL]: agents } });
  if (membersThrow) ctx.access.members.list = async () => { throw new Error('members unreadable'); };
  const deps = makeDeps({ store, ctx, now: () => now });
  const handlers = wire([registerHumanRoutes, registerTalkRoutes, registerTick, registerAssist], deps);
  const P = (id, ownerUserId, name, extra = {}) => db.projects.push({ id, ownerUserId, name, color: '', isInbox: false, isTemplate: false, sortKey: 0, archivedAt: null, ...extra });
  P('projAprivate', A, 'Private A');
  P('projAshared', A, 'Sales');
  P('projBshared', B, 'Shared of B');
  P('projAinbox', A, 'Inbox', { isInbox: true });
  db.shares.push({ projectId: 'projAshared', userId: B, role: 'view' }, { projectId: 'projBshared', userId: A, role: 'edit' });
  db.labels.push({ id: 'labelA00001', ownerUserId: A, name: 'Urgent A', color: '', archivedAt: null });
  const I = (id, projectId, title, extra = {}) => db.items.push({ id, projectId, parentId: null, kind: 'task', title, note: 'shared memo', status: 'todo', priority: 'medium', startDate: null, dueDate: null, dueTime: null, startsAt: null, endsAt: null, allDay: false, location: '', assigneeUserId: null, recur: null, recurOriginId: null, recurDate: null, aiHint: '', suggestState: 'none', sortKey: 0, archivedAt: null, completedAt: null, createdBy: A, createdVia: 'screen', createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString(), ...extra });
  I('itemAprivate1', 'projAprivate', 'Hidden plan of A', { note: 'private memo', dueDate: '2026-12-18' });
  I('itemAshared01', 'projAshared', 'Quote for client', { dueDate: '2026-12-18' });
  I('itemAinbox001', 'projAinbox', 'Inbox thing', { note: 'private memo' });
  const talk = (id, companyId, createdByUserId, extra = {}) => h.issues.set(id, { id, companyId, title: 'talk', status: 'todo', parentId: null, assigneeAgentId: SEC, originKind: 'manual', createdByUserId, ...extra });
  talk('talkA', CO_A, A); talk('talkAll', CO_ALL, A); talk('talkB', CO_B, B);
  const call = (routeKey, { issueId = 'talkA', companyId = CO_A, body = {}, params = {}, actor = { actorType: 'agent', agentId: SEC, runId: 'run-1' }, c = cfg } = {}) =>
    handlers.get(routeKey).fn({ input: { routeKey, params: { issueId, ...params }, body, actor, companyId, query: {} }, cfg: c, roster: rosterOf(c) }, deps);
  const human = (routeKey, userId, { body = {}, params = {}, query = {}, companyId = CO_A } = {}) =>
    handlers.get(routeKey).fn({ input: { routeKey, params, body, query, actor: { actorType: 'user', userId }, companyId }, cfg, roster: rosterOf(cfg), viewer: { ok: true, userId }, scope: scopeOf(userId, rosterOf(cfg)) }, deps);
  let at = T0;
  const answer = (issueId = 'talkA', userId = A) => { at += 60_000; h.comments.set(issueId, [...(h.comments.get(issueId) || []), { authorUserId: userId, createdAt: new Date(at).toISOString() }]); };
  let run = 1;
  const nextRun = () => ({ actorType: 'agent', agentId: SEC, runId: `run-${++run}` });
  return { store, db, ctx, h, deps, handlers, call, human, talk, answer, nextRun, I };
}

// ── 出口が 1 つ（blocker 2 件）
test('秘書の口の出口: 共有の場の会話では、9 つの口のどの答えにも本人だけのプロジェクトの名前・題・メモが出ない', async () => {
  const cfg = { ...cfgBase, sharedTalk: true, talkMayShare: true };
  const s = setup({ cfg });
  const o = { issueId: 'talkAll', companyId: CO_ALL, c: cfg };
  const out = [];
  const keep = r => { out.push(JSON.stringify(r)); return r; };
  keep(await s.call('talk-context', o));
  for (const body of [{ kind: 'find', q: 'Hidden' }, { kind: 'find', q: 'plan' }, { kind: 'today' }, { kind: 'range', from: '2026-12-01', to: '2026-12-31' }, { kind: 'overdue' }, { kind: 'stalled' },
    { kind: 'progress', project: 'Private A' }, { kind: 'progress', project: 'Private' }, { kind: 'progress', q: 'Hidden plan of A' }, { kind: 'progress', itemId: 'itemAprivate1' }]) keep(await s.call('talk-query', { ...o, body }));
  // 空のプロジェクト・しまった物だけのプロジェクトでも、名前と完了率を返さない
  s.db.projects.push({ id: 'projAempty01', ownerUserId: A, name: 'Private A empty', isInbox: false, isTemplate: false, archivedAt: null });
  keep(await s.call('talk-query', { ...o, body: { kind: 'progress', project: 'projAempty01' } }));
  keep(await s.call('talk-add', { ...o, body: { opId: 'op-x-add0001', project: 'Private', nodes: [{ title: 'Hidden plan of A two' }] } }));
  keep(await s.call('talk-add', { ...o, body: { opId: 'op-x-add0002', project: 'Private A', nodes: [{ title: 'Hidden plan of A three' }] } }));
  keep(await s.call('talk-add', { ...o, body: { opId: 'op-x-add0003', nodes: [{ title: 'Hidden plan of A four' }] } }));
  keep(await s.call('talk-change', { ...o, body: { opId: 'op-x-chg0001', target: { q: 'Hidden' }, action: 'status', patch: { status: 'doing' } } }));
  keep(await s.call('talk-change', { ...o, body: { opId: 'op-x-chg0002', target: { itemId: 'itemAprivate1' }, action: 'status', patch: { status: 'doing' } } }));
  keep(await s.call('talk-change', { ...o, body: { opId: 'op-x-chg0003', target: { itemId: 'itemAshared01' }, action: 'move', patch: { project: 'Private' } } }));
  keep(await s.call('talk-change', { ...o, body: { opId: 'op-x-chg0004', target: { filter: { projectIds: ['projAprivate', 'projAshared'] } }, action: 'edit', patch: { priority: 'high' } } }));
  const share = keep(await s.call('talk-change', { ...o, body: { opId: 'op-x-chg0005', target: { project: 'Private A' }, action: 'share', patch: { person: 'Third C' } } }));
  keep(await s.call('talk-change', { ...o, body: { opId: 'op-x-chg0006', target: { project: 'Private' }, action: 'unshare', patch: { person: 'Third C' } } }));
  s.answer('talkAll');
  keep(await s.call('talk-confirm', { ...o, actor: s.nextRun(), params: { confirmId: share.body.confirmId }, body: { answer: 'yes' } }));
  keep(await s.call('talk-undo', { ...o, body: { opId: 'op-x-und0001' } }));
  keep(await s.call('talk-handoff', { ...o, body: { opId: 'op-x-hnd0001', target: { itemId: 'itemAprivate1' }, agent: 'Accounting' } }));
  keep(await s.call('talk-handoff', { ...o, body: { opId: 'op-x-hnd0002', target: { q: 'Hidden plan of A' }, agent: 'Accounting' } }));
  keep(await s.call('talk-note', { ...o, body: { itemId: 'itemAprivate1', kind: 'answer', body: 'private memo answer' } }));
  s.h.issues.set('childAll', { id: 'childAll', companyId: CO_ALL, title: 'Accounting: Hidden plan of A five', description: 'private memo', status: 'todo', parentId: 'talkAll', assigneeAgentId: 'agent-acc', createdByAgentId: SEC });
  keep(await s.call('talk-reroute', { ...o, body: { opId: 'op-x-rr00001', direction: 'to_tasks', childIssueId: 'childAll', project: 'Private A' } }));
  const all = out.join('\n');
  for (const w of PRIVATE_WORDS) assert.ok(!all.includes(w), `${w} が答えに出た`);
  // 全員に見えるプロジェクトの物は題つきで出る（出口が何でも消しているのではない）
  assert.ok(all.includes('Quote for client'));
  assert.ok(out.every(x => JSON.parse(x).status === 200 || JSON.parse(x).status >= 400));
  // 全部の口を呼んだ
  assert.equal(new Set(['talk-context', 'talk-query', 'talk-add', 'talk-change', 'talk-confirm', 'talk-undo', 'talk-handoff', 'talk-note', 'talk-reroute']).size, TALK_ROUTES.length);
});

test('秘書の口の出口: member の一覧が読めない時は、共有の設定が無くても何も題を出さない（閉じる側）', async () => {
  const s = setup({ membersThrow: true });
  const ctxR = await s.call('talk-context');
  assert.equal(ctxR.status, 200); assert.deepEqual(ctxR.body.projects, []); assert.equal(ctxR.body.sharedTalk, true);
  const q = await s.call('talk-query', { body: { kind: 'today' } });
  assert.deepEqual(q.body.items, []); assert.ok(q.body.hiddenCount >= 2);
  for (const w of [...PRIVATE_WORDS, 'Quote for client']) assert.ok(!JSON.stringify([ctxR, q]).includes(w), w);
});

test('秘書の口の出口: 出口を通らない 200 は 500 にする・出口の決まりは何度通しても同じ', async () => {
  const leak = exitOnly(async () => ({ status: 200, body: { ok: true, items: [{ id: 'x', title: 'Hidden plan of A' }] } }));
  const r = await leak({ input: { routeKey: 'talk-x' } }, { warn: () => {} });
  assert.equal(r.status, 500); assert.equal(r.body.error, 'talk_reply_unchecked');
  // 秘書の口の答えは、プロジェクトに結び付かない中身の欄を外す（新しい欄を足しても素通りしない）
  const lens = talkLens({ requesterId: A, memberIds: [A, B], sharedTalk: true, audienceOf: pid => (pid === 'pub' ? [A, B] : [A]) });
  const body = { ok: true, title: 'Hidden plan of A', titles: ['Hidden plan of A'], items: [{ projectId: 'pub', title: 'Quote' }, { projectId: 'priv', title: 'Hidden plan of A' }], extra: { title: 'Hidden plan of A' }, people: [{ userId: B, name: 'Partner B' }], note: { id: 'n1', kind: 'answer' } };
  const once = talkSanitize(body, lens.projectOk);
  assert.ok(!JSON.stringify(once).includes('Hidden plan of A'));
  assert.deepEqual(once.items.map(i => i.title), ['Quote']); assert.equal(once.extra, null); assert.deepEqual(once.people, [{ userId: B, name: 'Partner B' }]); assert.deepEqual(once.note, { id: 'n1', kind: 'answer' });
  assert.equal(once.hiddenCount, 4);
  assert.deepEqual(talkSanitize(once, lens.projectOk), once);
  // routes-agent の ok( は、全部 reply か runOp（中で reply）か fail の中にある: 口の登録は全部 exitOnly で囲む
  const src = readFileSync(new URL('../plugins/tasks/src/routes-agent.mjs', import.meta.url), 'utf8');
  for (const r2 of TALK_ROUTES) assert.match(src, new RegExp(`router\\.talk\\('${r2.routeKey}', exitOnly\\(`), r2.routeKey);
});

// ── 確かめは頼んだ人の返事の後だけ（major）・board のコメントも人として数える（minor）
test('talk-confirm: 頼んだ人が確かめの後に返事を書いた別の run の yes だけを受ける', async () => {
  const s = setup();
  s.db.items.push({ ...s.db.items.find(i => i.id === 'itemAshared01'), id: 'itemAshared02', title: 'Quote two' });
  const ask = await s.call('talk-change', { body: { opId: 'op-a-chg0001', target: { filter: { projectIds: ['projAshared'] } }, action: 'archive' } });
  assert.ok(ask.body.confirmId);
  // 同じ run で、返事なしに yes を送っても変えない
  const self = await s.call('talk-confirm', { params: { confirmId: ask.body.confirmId }, body: { answer: 'yes' } });
  assert.equal(self.status, 403); assert.equal(self.body.error, 'confirm_needs_reply');
  const noReply = await s.call('talk-confirm', { actor: s.nextRun(), params: { confirmId: ask.body.confirmId }, body: { answer: 'yes' } });
  assert.equal(noReply.status, 403); assert.equal(noReply.body.reason, 'no_reply_from_requester');
  assert.ok(s.db.items.filter(i => i.projectId === 'projAshared').every(i => !i.archivedAt));
  // 確かめより前の返事は数えない
  s.h.comments.set('talkA', [{ authorUserId: A, createdAt: new Date(T0 - 60_000).toISOString() }]);
  assert.equal((await s.call('talk-confirm', { actor: s.nextRun(), params: { confirmId: ask.body.confirmId }, body: { answer: 'yes' } })).status, 403);
  s.answer();
  const yes = await s.call('talk-confirm', { actor: s.nextRun(), params: { confirmId: ask.body.confirmId }, body: { answer: 'yes' } });
  assert.equal(yes.status, 200); assert.equal(yes.body.changed, 2);
});

test('talkGate: board・local-board のコメントも人のコメントとして数え、頼んだ人でなければ断る', () => {
  const ctx = { secretaryAgentId: SEC, companyId: CO_A, roster: rosterOf(cfgBase) };
  const actor = { actorType: 'agent', agentId: SEC, runId: 'r' };
  const issue = { id: 't', status: 'todo', parentId: null, assigneeAgentId: SEC, originKind: 'manual', createdByUserId: A };
  for (const who of ['board', 'local-board']) {
    const r = talkGate({ actor, issue, comments: [{ authorUserId: A, createdAt: '2026-12-18T00:00:00Z' }, { authorUserId: who, createdAt: '2026-12-18T00:10:00Z' }], ctx });
    assert.deepEqual([r.ok, r.reason], [false, 'last_comment_by_another_person'], who);
  }
});

// ── 人の口と秘書の口が同じ core（major 3 件）
const stateOf = db => ({
  items: db.items.map(i => ({ id: i.id, projectId: i.projectId, parentId: i.parentId, status: i.status, assigneeUserId: i.assigneeUserId ?? null, archived: !!i.archivedAt, title: i.title, priority: i.priority, dueDate: i.dueDate ?? null })).sort((a, b) => a.id.localeCompare(b.id)),
  labels: db.itemLabels.map(l => `${l.itemId}:${l.labelId}`).sort(),
  events: db.events.filter(e => e.action !== 'undo').map(e => `${e.itemId}:${e.action}:${JSON.stringify(e.oldValue)}>${JSON.stringify(e.newValue)}:${e.undoneAt ? 'undone' : ''}`).sort(),
});
async function bothWays(prep, viaHuman, viaTalk) {
  const h = setup({ cfg: { ...cfgBase, talkMayShare: true } }); prep(h); await viaHuman(h);
  const t = setup({ cfg: { ...cfgBase, talkMayShare: true } }); prep(t); await viaTalk(t);
  return [stateOf(h.db), stateOf(t.db), h, t];
}

test('同じ core: 別の持ち主のプロジェクトへ移すと、どちらの口でも見えない人の担当とラベルが外れ、取り消しで戻る', async () => {
  const cfg = { ...cfgBase, talkMayShare: true };
  const prep = s => {
    // A の本人だけの物に A のラベルと、Sales だけが見える人（B）は担当にできないので、Sales の物を使う
    const it = s.db.items.find(i => i.id === 'itemAshared01'); it.assigneeUserId = B;
    s.db.itemLabels.push({ itemId: 'itemAshared01', labelId: 'labelA00001' });
    // 行き先: B の持ち物で A が編集できる・C は見えない。C を Sales に公開して担当にしておく
    s.db.shares.push({ projectId: 'projAshared', userId: C, role: 'view' });
    it.assigneeUserId = C;
  };
  const [h, t, hs, ts] = await bothWays(prep,
    async s => { const r = await s.human('item-move', A, { params: { itemId: 'itemAshared01' }, body: { opId: 'op-h-mov0001', projectId: 'projBshared', confirm: true } }); assert.equal(r.status, 200, JSON.stringify(r.body)); },
    async s => {
      // 見える人は増えない（B は元でも見えた）ので、確かめずに移す
      const r = await s.call('talk-change', { c: cfg, body: { opId: 'op-t-mov0001', target: { itemId: 'itemAshared01' }, action: 'move', patch: { project: 'Shared of B' } } });
      assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.changed, 1);
    });
  assert.deepEqual(t.items, h.items); assert.deepEqual(t.labels, h.labels);
  const moved = h.items.find(i => i.id === 'itemAshared01');
  assert.equal(moved.projectId, 'projBshared'); assert.equal(moved.assigneeUserId, null);
  assert.deepEqual(h.labels, []);
  // 取り消し: 木が戻り、外したラベルも戻る（担当は、戻った先で見える人なので戻る）
  assert.equal((await hs.human('undo', A, { body: { opId: 'op-h-und0001', target: 'op-h-mov0001' } })).status, 200);
  const tu = await ts.call('talk-undo', { c: cfg, body: { opId: 'op-t-und0001' } });
  assert.equal(tu.status, 200, JSON.stringify(tu.body));
  const h2 = stateOf(hs.db); const t2 = stateOf(ts.db);
  assert.deepEqual(t2.items, h2.items); assert.deepEqual(t2.labels, h2.labels);
  const back = h2.items.find(i => i.id === 'itemAshared01');
  assert.deepEqual([back.projectId, back.assigneeUserId], ['projAshared', C]);
  assert.deepEqual(h2.labels, ['itemAshared01:labelA00001']);
});

test('同じ core: 状態・担当・ラベル・しまう・お知らせを人の口と秘書の口で行うと、表が同じになる', async () => {
  const cases = [
    ['status', { status: 'done' }, { action: 'status', patch: { status: 'done' } }],
    ['assign', { assigneeUserId: B }, { action: 'assign', patch: { assignee: 'Partner B' } }],
    ['labels', { labelIds: ['labelA00001'] }, { action: 'labels', patch: { add: ['labelA00001'] } }],
    ['archive', { archived: true }, { action: 'archive' }],
    ['edit', { priority: 'high', dueDate: '2026-12-20' }, { action: 'edit', patch: { priority: 'high', dueDate: '2026-12-20' } }],
  ];
  for (const [name, hb, tb] of cases) {
    const [h, t] = await bothWays(() => {},
      async s => { const r = await s.human('item-patch', A, { params: { itemId: 'itemAshared01' }, body: { opId: `op-h-${name}01`, ...hb } }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); },
      async s => { const r = await s.call('talk-change', { body: { opId: `op-t-${name}01`, target: { itemId: 'itemAshared01' }, ...tb } }); assert.equal(r.body.changed, 1, `${name}: ${JSON.stringify(r.body)}`); });
    assert.deepEqual(t.items, h.items, name); assert.deepEqual(t.labels, h.labels, name);
    // 履歴の中身も同じ（経路だけが違う）
    assert.deepEqual(t.events, h.events, name);
  }
  const [hr, tr, hs, ts] = await bothWays(() => {},
    async s => { assert.equal((await s.human('reminder-set', A, { params: { itemId: 'itemAshared01' }, body: { opId: 'op-h-rem0001', remindAt: '2026-12-19T00:00:00Z' } })).status, 200); },
    async s => { assert.equal((await s.call('talk-change', { body: { opId: 'op-t-rem0001', target: { itemId: 'itemAshared01' }, action: 'remind', patch: { remindAt: '2026-12-19T00:00:00Z' } } })).body.changed, 1); });
  assert.deepEqual(tr.items, hr.items);
  assert.deepEqual(ts.db.reminders.map(r => [r.itemId, r.userId, r.remindAt]), hs.db.reminders.map(r => [r.itemId, r.userId, r.remindAt]));
  // 秘書の口で変えた物は、経路が secretary・頼んだ人の名前で残る
  assert.ok(ts.db.events.filter(e => e.action === 'remind').every(e => e.via === 'secretary' && e.actorUserId === A));
});

test('同じ core: 取りやめ・しまうと、どちらの口でも渡した課題にひと言を書く', async () => {
  for (const via of ['human', 'talk']) {
    const s = setup();
    s.db.handoffs.push({ id: 'hand0000001', itemId: 'itemAshared01', companyId: CO_A, agentId: 'agent-acc', issueId: 'iss-h1', byUserId: A, via: 'screen', state: 'open', seenAt: null, createdAt: new Date(T0).toISOString() });
    s.h.issues.set('iss-h1', { id: 'iss-h1', companyId: CO_A, title: 'x', status: 'todo' });
    if (via === 'human') await s.human('item-patch', A, { params: { itemId: 'itemAshared01' }, body: { opId: 'op-h-can0001', status: 'cancelled' } });
    else await s.call('talk-change', { body: { opId: 'op-t-can0001', target: { itemId: 'itemAshared01' }, action: 'status', patch: { status: 'cancelled' } } });
    assert.equal((s.h.comments.get('iss-h1') || []).length, 1, via);
  }
});

test('秘書の口の変更も、書く前に予定の履歴を置く（止まった時に見張りが埋める）・ラベルだけの変更も updated_at を進める', async () => {
  const s = setup();
  const before = s.db.items.find(i => i.id === 'itemAshared01').updatedAt;
  await new Promise(r => setTimeout(r, 5));
  const r = await s.call('talk-change', { body: { opId: 'op-t-lab0001', target: { itemId: 'itemAshared01' }, action: 'labels', patch: { add: ['labelA00001'] } } });
  assert.equal(r.body.changed, 1);
  const op = s.db.ops.find(o => o.userId === A && o.opId === 'op-t-lab0001');
  assert.ok(op); assert.equal(op.state, 'finished');
  assert.ok(s.db.calls.includes('planOp'), 'planOp が呼ばれていない');
  const it = s.db.items.find(i => i.id === 'itemAshared01');
  assert.notEqual(it.updatedAt, before); assert.equal(it.updatedBy, A);
});

// ── 取り消し（major）
test('取り消し: 公開をやめられて見えない人を担当に戻さない（人の口・秘書の口とも、何も変えず印も付けない）', async () => {
  for (const via of ['human', 'talk']) {
    const s = setup();
    // Sales を B に編集で・C に見るだけで公開。担当は C
    s.db.shares.splice(0, s.db.shares.length, { projectId: 'projAshared', userId: B, role: 'edit' }, { projectId: 'projAshared', userId: C, role: 'view' }, { projectId: 'projBshared', userId: A, role: 'edit' });
    s.db.items.find(i => i.id === 'itemAshared01').assigneeUserId = C;
    // B が担当を C から A に替える
    assert.equal((await s.human('item-patch', B, { params: { itemId: 'itemAshared01' }, body: { opId: 'op-b-asg0001', assigneeUserId: A } })).status, 200);
    // 持ち主が C への公開をやめる
    assert.equal((await s.human('share-end', A, { params: { projectId: 'projAshared', userId: C }, query: { opId: 'op-a-end0001' } })).status, 200);
    const r = via === 'human'
      ? await s.human('undo', B, { body: { opId: 'op-b-und0001', target: 'op-b-asg0001' }, companyId: CO_B })
      : await s.call('talk-undo', { issueId: 'talkB', companyId: CO_B, body: { opId: 'op-b-und0001' } });
    assert.equal(r.status, 409, `${via}: ${JSON.stringify(r.body)}`); assert.equal(r.body.error, 'assignee_cannot_see');
    assert.equal(s.db.items.find(i => i.id === 'itemAshared01').assigneeUserId, A, via);
    assert.ok(s.db.events.filter(e => e.opId === 'op-b-asg0001').every(e => !e.undoneAt), `${via}: 戻した印を付けた`);
  }
});

test('取り消し: 見るだけに下げられた担当は、秘書の口でも題を戻せない', async () => {
  const s = setup();
  s.db.shares.splice(0, s.db.shares.length, { projectId: 'projAshared', userId: B, role: 'edit' });
  s.db.items.find(i => i.id === 'itemAshared01').assigneeUserId = B;
  assert.equal((await s.human('item-patch', B, { params: { itemId: 'itemAshared01' }, body: { opId: 'op-b-ttl0001', title: 'Renamed by B' } })).status, 200);
  s.db.shares[0].role = 'view';
  const r = await s.call('talk-undo', { issueId: 'talkB', companyId: CO_B, body: { opId: 'op-b-und0002' } });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(s.db.items.find(i => i.id === 'itemAshared01').title, 'Renamed by B');
});

test('取り消し: 秘書の口は、後からほかの人が変えた物を戻さない・見える人が増える戻し方は設定が無ければ断る', async () => {
  const s = setup();
  s.db.shares.splice(0, s.db.shares.length, { projectId: 'projAshared', userId: B, role: 'edit' }, { projectId: 'projBshared', userId: A, role: 'edit' });
  await s.call('talk-change', { body: { opId: 'op-t-st00001', target: { itemId: 'itemAshared01' }, action: 'status', patch: { status: 'doing' } } });
  await s.human('item-patch', B, { params: { itemId: 'itemAshared01' }, body: { opId: 'op-b-st00001', status: 'waiting' } });
  const r = await s.call('talk-undo', { body: { opId: 'op-t-und0001' } });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'changed_by_other');
  assert.equal(s.db.items.find(i => i.id === 'itemAshared01').status, 'waiting');
  // 本人だけの物を、B も見える所から本人だけの所へ移した後、秘書の口で戻すと B に見えるようになる → 設定が無ければ断る
  const s2 = setup();
  assert.equal((await s2.human('item-move', A, { params: { itemId: 'itemAshared01' }, body: { opId: 'op-a-mov0001', projectId: 'projAprivate' } })).status, 200);
  const r2 = await s2.call('talk-undo', { body: { opId: 'op-t-und0002' } });
  assert.equal(r2.status, 403); assert.equal(r2.body.reason, 'not_yet_on_this_company');
  assert.equal(s2.db.items.find(i => i.id === 'itemAshared01').projectId, 'projAprivate');
});

// ── まとめて変える（spec 17）
test('まとめて変える: 移動が断られる物は、欄も変えない（断った物の欄が残らない）', async () => {
  const s = setup();
  // B の会社の物（A は編集できる）と A の物を、B に見るだけで公開した Sales へ… の代わりに、行き先を A が見るだけのプロジェクトにすると全部断られる
  s.db.projects.push({ id: 'projBview01', ownerUserId: B, name: 'View of B', isInbox: false, isTemplate: false, archivedAt: null });
  s.db.shares.push({ projectId: 'projBview01', userId: A, role: 'view' });
  const r = await s.human('items-bulk', A, { body: { opId: 'op-a-blk0001', itemIds: ['itemAshared01', 'itemAprivate1'], patch: { status: 'done', projectId: 'projBview01' }, confirm: true } });
  assert.equal(r.status, 200); assert.equal(r.body.changed, 0); assert.equal(r.body.refused.length, 2);
  assert.ok(s.db.items.filter(i => ['itemAshared01', 'itemAprivate1'].includes(i.id)).every(i => i.status === 'todo'));
});

// ── 繰り返しの次の回（minor）
test('繰り返し: 見るだけの担当が完了にしても、次の回が同じ場所にできる', async () => {
  const s = setup();
  const it = s.db.items.find(i => i.id === 'itemAshared01');
  Object.assign(it, { assigneeUserId: B, recur: { freq: 'weekly', every: 1, until: null }, dueDate: '2026-12-18' });
  const r = await s.human('item-patch', B, { params: { itemId: 'itemAshared01' }, body: { opId: 'op-b-don0001', status: 'done' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const next = s.db.items.find(i => i.recurOriginId && i.id !== 'itemAshared01');
  assert.ok(next, '次の回が無い'); assert.equal(next.projectId, 'projAshared'); assert.equal(next.dueDate, '2026-12-25');
});

// ── 渡す（major・minor）
test('渡す: 課題を作れなかった時は依頼を放し、画面から渡し直せる・写すのは題・メモ・期日だけ（優先度を写さない）', async () => {
  const cfg = { ...cfgBase, talkMayShare: true };
  const s = setup({ cfg });
  const create = s.ctx.issues.create;
  s.ctx.issues.create = async () => { throw new Error('down'); };
  const ask = await s.call('talk-handoff', { c: cfg, body: { opId: 'op-t-hnd0001', target: { itemId: 'itemAshared01' }, agent: 'Accounting' } });
  s.answer();
  const y = await s.call('talk-confirm', { c: cfg, actor: s.nextRun(), params: { confirmId: ask.body.confirmId }, body: { answer: 'yes' } });
  assert.equal(y.status, 502);
  assert.ok(s.db.handoffs.every(h => h.state === 'failed'));
  s.ctx.issues.create = create;
  s.db.items.find(i => i.id === 'itemAshared01').priority = 'high';
  const r = await s.human('handoff', A, { params: { itemId: 'itemAshared01' }, body: { opId: 'op-h-hnd0001', confirm: true, agentId: 'agent-acc' } });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.handoff.state, 'open');
  const made = s.h.created.find(i => i.originKind === 'plugin:aioffice.tasks:handoff');
  assert.ok(made); assert.equal(made.priority, undefined);
  const src = readFileSync(new URL('../plugins/tasks/src/core.mjs', import.meta.url), 'utf8');
  assert.equal((src.match(/issues\.create\(/g) || []).length, 1, '課題を作る所は 1 つ');
  for (const f of ['routes-human.mjs', 'routes-agent.mjs']) assert.ok(!readFileSync(new URL(`../plugins/tasks/src/${f}`, import.meta.url), 'utf8').includes('issues.create('), `${f} が課題を自分で作っている`);
});

// ── 見張りが会社ごとに拾う（major 2 件）
test('見張り: 持ち主の決まっていない会社・持ち主に見えない物でも、担当が終えた依頼を拾い、要点つきの結果を残す', async () => {
  const s = setup();
  // 全社（持ち主なし）で渡した依頼・A の会社で B の本人だけの物を渡した依頼
  s.db.projects.push({ id: 'projBprivat', ownerUserId: B, name: 'Own of B', isInbox: false, isTemplate: false, archivedAt: null });
  s.I('itemBprivat1', 'projBprivat', 'Own task of B');
  s.db.handoffs.push(
    { id: 'handAll0001', itemId: 'itemAshared01', companyId: CO_ALL, agentId: 'agent-acc', issueId: 'iss-all', byUserId: A, via: 'screen', state: 'open', seenAt: null, createdAt: new Date(T0).toISOString() },
    { id: 'handB000001', itemId: 'itemBprivat1', companyId: CO_A, agentId: 'agent-acc', issueId: 'iss-b', byUserId: B, via: 'screen', state: 'open', seenAt: null, createdAt: new Date(T0).toISOString() },
  );
  s.h.issues.set('iss-all', { id: 'iss-all', identifier: 'ALL-1', companyId: CO_ALL, title: 'x', status: 'done', assigneeAgentId: 'agent-acc' });
  s.h.issues.set('iss-b', { id: 'iss-b', identifier: 'A-9', companyId: CO_A, title: 'y', status: 'done', assigneeAgentId: 'agent-acc' });
  s.h.comments.set('iss-all', [{ authorAgentId: 'agent-acc', body: 'Sent the quote. Total is 120.', createdAt: '2026-12-18T00:00:00Z' }]);
  const tick = companyId => s.handlers.get('tick').fn({ input: { routeKey: 'tick', body: { mode: 'round' }, companyId, params: {}, query: {} }, cfg: cfgBase, roster: rosterOf(cfgBase) }, s.deps);
  assert.equal((await tick(CO_ALL)).body.people, 0);
  await tick(CO_A);
  assert.deepEqual(s.db.handoffs.map(h => h.state), ['finished', 'finished']);
  const all = s.db.notes.find(n => n.itemId === 'itemAshared01' && n.kind === 'result');
  assert.equal(all.body, 'Sent the quote. Total is 120.'); assert.equal(all.payload.identifier, 'ALL-1'); assert.equal(all.payload.summary, 'Sent the quote. Total is 120.');
  assert.ok(s.db.notes.some(n => n.itemId === 'itemBprivat1' && n.kind === 'result'));
});

test('見張り: 課題を作る途中で止まった依頼は、課題があれば open に・無ければ failed にして放す', async () => {
  const s = setup({ now: T0 + 60 * 60_000 });
  s.db.handoffs.push(
    { id: 'handStuck01', itemId: 'itemAshared01', companyId: CO_A, agentId: 'agent-acc', issueId: null, byUserId: A, via: 'screen', state: 'claimed', seenAt: null, createdAt: new Date(T0).toISOString() },
    { id: 'handStuck02', itemId: 'itemAprivate1', companyId: CO_A, agentId: 'agent-acc', issueId: null, byUserId: A, via: 'screen', state: 'claimed', seenAt: null, createdAt: new Date(T0).toISOString() },
  );
  s.h.issues.set('iss-found', { id: 'iss-found', companyId: CO_A, title: 'z', status: 'todo', originKind: 'plugin:aioffice.tasks:handoff', originId: 'handStuck01' });
  await s.handlers.get('tick').fn({ input: { routeKey: 'tick', body: { mode: 'round' }, companyId: CO_A, params: {}, query: {} }, cfg: cfgBase, roster: rosterOf(cfgBase) }, s.deps);
  assert.deepEqual(s.db.handoffs.map(h => [h.state, h.issueId ?? null]), [['open', 'iss-found'], ['failed', null]]);
});

test('見張り: 自分のプロジェクトで、ほかの人が担当の物の遅れと完了を 1 行にまとめる', () => {
  const items = new Map([['i1', { id: 'i1', projectId: 'p1', assigneeUserId: B }], ['i2', { id: 'i2', projectId: 'p1', assigneeUserId: A }]]);
  const notices = [{ kind: 'done_by_other', event: { id: 'e1', itemId: 'i1', projectId: 'p1' } }, { kind: 'done_by_other', event: { id: 'e2', itemId: 'i2', projectId: 'p1' } }];
  const sp = splitOthersDone(notices, { userId: A, ownProjectIds: new Set(['p1']), itemsById: items });
  assert.equal(sp.othersDone.length, 1); assert.equal(sp.notices.length, 1);
  const empty = { dueToday: [], overdue: [], dueTomorrow: [], eventsToday: [], eventsTomorrow: [], stale: [], parentsDone: [], handoffDone: [], othersOverdue: [{ id: 'i3' }], othersDone: sp.othersDone };
  const text = digestText({ watch: empty, notices: sp.notices, suggest: [], byId: items, now: T0 });
  assert.match(text, /遅れ 1 件・完了 1 件/);
});
