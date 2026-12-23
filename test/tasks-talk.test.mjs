// 予定とタスク: 秘書の口（仕様 2 の 32〜39）・見張りの口（40〜45・21）・AI の手伝い（52〜54）の口の試験。
// 本物の SQL の代わりに tasks-talk-fake.mjs の store を使う（守りの条件は scope の行の判定で同じに掛ける）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerTalkRoutes, talkScope } from '../plugins/tasks/src/routes-agent.mjs';
import { registerTick, digestSlot, BRIEF_MARK } from '../plugins/tasks/src/tick.mjs';
import { registerAssist, suggestionPlan, consultDraft } from '../plugins/tasks/src/assist.mjs';
import { rosterOf, scopeOf } from '../plugins/tasks/src/lib/guard.mjs';
import { TALK_ROUTES } from '../plugins/tasks/src/manifest.mjs';
import { APP_TALK_ORIGIN } from '../plugins/tasks/src/lib/secretary.mjs';
import { fakeStore, fakeHost, wire, makeDeps } from './tasks-talk-fake.mjs';

const CO_A = 'co-a'; const CO_B = 'co-b'; const CO_ALL = 'co-all';
const A = 'user-a'; const B = 'user-b';
const SEC = 'agent-sec'; const OTHER = 'agent-other';
const cfgBase = { secretaryAgentId: SEC, people: { [A]: { name: 'Owner A' }, [B]: { name: 'Partner B' } }, companyOwners: { [CO_A]: A, [CO_B]: B } };
const roster = rosterOf(cfgBase);
const T0 = Date.parse('2026-12-18T01:00:00Z'); // 日本時間 10:00

function setup({ cfg = cfgBase, now = () => T0, members = { [CO_A]: [A], [CO_B]: [B, A], [CO_ALL]: [A, B] } } = {}) {
  const { store, db } = fakeStore();
  const { ctx, h } = fakeHost({ companies: members, agents: { [CO_A]: [{ id: SEC, name: 'Secretary' }, { id: 'agent-acc', name: 'Accounting' }] } });
  const deps = makeDeps({ store, ctx, now });
  const handlers = wire([registerTalkRoutes, registerTick, registerAssist], deps);
  // A の本人だけのプロジェクトと、B に見るだけで公開したプロジェクト、B の本人だけのプロジェクト
  db.projects.push({ id: 'projAprivate', ownerUserId: A, name: 'Private A', isInbox: false, isTemplate: false, archivedAt: null });
  db.projects.push({ id: 'projAshared', ownerUserId: A, name: 'Sales', isInbox: false, isTemplate: false, archivedAt: null });
  db.projects.push({ id: 'projBprivate', ownerUserId: B, name: 'Private B', isInbox: false, isTemplate: false, archivedAt: null });
  db.shares.push({ projectId: 'projAshared', userId: B, role: 'view' });
  const item = (id, projectId, title, extra = {}) => db.items.push({ id, projectId, parentId: null, kind: 'task', title, note: 'secret note', status: 'todo', priority: 'medium', dueDate: null, dueTime: null, assigneeUserId: null, sortKey: 0, archivedAt: null, createdBy: A, updatedAt: new Date(T0).toISOString(), createdAt: new Date(T0).toISOString(), ...extra });
  item('itemAprivate1', 'projAprivate', 'Hidden plan of A', { dueDate: '2026-12-18' });
  item('itemAshared01', 'projAshared', 'Quote for client', { dueDate: '2026-12-18' });
  item('itemBprivate1', 'projBprivate', 'Own notes of B');
  // 話の課題: A が PC で作った課題（A の会社）・B が PC で作った課題（B の会社）
  const talk = (id, companyId, createdByUserId, extra = {}) => h.issues.set(id, { id, companyId, title: 'talk', status: 'todo', parentId: null, assigneeAgentId: SEC, originKind: 'manual', createdByUserId, ...extra });
  talk('talkA', CO_A, A); talk('talkB', CO_B, B);
  const call = (routeKey, { issueId = 'talkA', companyId = CO_A, body = {}, params = {}, actor = { actorType: 'agent', agentId: SEC, runId: 'run-1' }, c = cfg } = {}) =>
    handlers.get(routeKey).fn({ input: { routeKey, params: { issueId, ...params }, body, actor, companyId, query: {} }, cfg: c, roster: rosterOf(c) }, deps);
  const human = (routeKey, userId, { body = {}, params = {}, query = {}, companyId = CO_A } = {}) =>
    handlers.get(routeKey).fn({ input: { routeKey, params, body, query, actor: { actorType: 'user', userId }, companyId }, cfg, roster, viewer: { ok: true, userId }, scope: scopeOf(userId, roster) }, deps);
  // 頼んだ人が返事のコメントを書く（確かめの yes は、この後の別の run からだけ受ける）
  const answer = (issueId = 'talkA', userId = A, at = T0 + 60_000) => h.comments.set(issueId, [...(h.comments.get(issueId) || []), { authorUserId: userId, createdAt: new Date(at).toISOString() }]);
  const run2 = { actorType: 'agent', agentId: SEC, runId: 'run-2' };
  return { store, db, ctx, h, deps, handlers, call, human, talk, answer, run2 };
}
const refusedOnly = (r, reason) => { assert.equal(r.status, 403); assert.deepEqual(r.body, { ok: false, error: 'talk_refused', reason }); };

test('秘書から見た今日と期限超過でもAIの作業中、別の会社の依頼を本人の仕事に戻さない', async () => {
  const s = setup();
  const pending = { companyId: CO_A, itemId: 'itemAprivate1', work: { key: 'issue:first', state: 'working' }, at: T0 };
  const elsewhere = { companyId: CO_B, itemId: 'itemAshared01', work: { key: 'issue:second', state: 'todo' }, at: T0 };
  s.db.items[0].dueDate = '2026-12-17';
  await s.store.setTickState(A, 'work:first', pending);
  await s.store.setTickState(A, 'work:second', elsewhere);
  for (const kind of ['today', 'overdue']) {
    const res = await s.call('talk-query', { body: { kind } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.items, []);
  }
  await s.store.setTickState(A, 'work:first', { ...pending, work: { ...pending.work, state: 'review' } });
  const back = await s.call('talk-query', { body: { kind: 'today' } });
  assert.deepEqual(back.body.items.map(i => i.id), ['itemAprivate1']);
});

// 秘書が「未完了は何件」に、すぐ下の子だけの数を足して少なく答えた（実物で 19 件を 14 件と答えた）
test('未完了の件数は子のタスクも 1 件ずつ数え、済み・予定・ひな形を入れず、見えない人が居る話では見える分だけを数える', async () => {
  const s = setup();
  const base = s.db.items[0];
  const put = (id, extra) => s.db.items.push({ ...base, id, title: id, dueDate: null, ...extra });
  put('childOpen1', { parentId: 'itemAprivate1' }); put('childOpen2', { parentId: 'itemAprivate1', status: 'doing' });
  put('grandchild1', { parentId: 'childOpen1' }); put('childDone01', { parentId: 'itemAprivate1', status: 'done' });
  put('eventOpen01', { kind: 'event' });
  s.db.projects.push({ id: 'projAtemplate', ownerUserId: A, name: 'Template', isInbox: false, isTemplate: true, archivedAt: null });
  put('templateTask', { projectId: 'projAtemplate' });
  const all = await s.call('talk-query', { body: { kind: 'open' } });
  assert.equal(all.body.openTotal, 5);
  assert.deepEqual(all.body.byProject.map(p => [p.projectId, p.open]).sort(), [['projAprivate', 4], ['projAshared', 1]]);
  assert.equal(all.body.items.length, 5);
  assert.equal((await s.call('talk-query', { body: { kind: 'open', project: 'Private A' } })).body.openTotal, 4);
  const many = setup(); for (let i = 0; i < 30; i += 1) many.db.items.push({ ...many.db.items[0], id: `bulk-item-${i}`, parentId: 'itemAprivate1' });
  const big = await many.call('talk-query', { body: { kind: 'open' } });
  assert.deepEqual([big.body.openTotal, big.body.items.length, big.body.more], [32, 20, 12]);
  // B も読む話では、A だけのプロジェクトは数にも名前にも出ない
  s.talk('talkAll', CO_ALL, A);
  const shared = await s.call('talk-query', { issueId: 'talkAll', companyId: CO_ALL, body: { kind: 'open' }, c: { ...cfgBase, sharedTalk: true } });
  assert.equal(shared.status, 200);
  assert.equal(shared.body.openTotal, 1);
  assert.ok(!JSON.stringify(shared.body).includes('Private A'));
  // 見えないプロジェクトを名前か id で聞いても、無い名前と同じ答えになる
  for (const kind of ['open', 'progress']) {
    const ask = project => s.call('talk-query', { issueId: 'talkAll', companyId: CO_ALL, body: { kind, project }, c: { ...cfgBase, sharedTalk: true } });
    const missing = await ask('No such project');
    assert.equal(missing.status, 404);
    for (const q of ['Private A', 'projAprivate']) assert.deepEqual(await ask(q), missing, `${kind} ${q}`);
    assert.equal((await ask('Sales')).status, 200);
  }
});

test('秘書の口: manifest の 9 つの口が全部 talk で登録され、どれも talkScope を最初に通る', () => {
  const s = setup();
  for (const r of TALK_ROUTES) assert.equal(s.handlers.get(r.routeKey)?.kind, 'talk', r.routeKey);
  const src = readFileSync(new URL('../plugins/tasks/src/routes-agent.mjs', import.meta.url), 'utf8');
  // 口の関数（context〜reroute）の最初の文は talkScope
  for (const fn of ['context', 'query', 'add', 'change', 'confirm', 'undo', 'handoff', 'note', 'reroute']) {
    const m = new RegExp(`async function ${fn}\\(req, deps\\) \\{\\n  const s = await talkScope\\(req, deps\\); if \\(s\\.deny\\) return s\\.deny;`).exec(src);
    assert.ok(m, `${fn} の最初が talkScope でない`);
  }
});

test('(1) 秘書の口の 6 つの条件: 1 つずつ外すと 403 で理由だけを返し、store を 1 回も読まない', async () => {
  const cases = [
    ['呼んだ担当が設定の秘書でない', s => ({ actor: { actorType: 'agent', agentId: OTHER, runId: 'r' } }), 'not_the_secretary'],
    ['課題の担当が呼んだ担当でない', s => { s.h.issues.get('talkA').assigneeAgentId = OTHER; return {}; }, 'not_assigned_to_secretary'],
    ['課題が親なしでない', s => { s.h.issues.get('talkA').parentId = 'p1'; return {}; }, 'child_issue'],
    ['課題が表に無い種類（担当が作った課題）', s => { Object.assign(s.h.issues.get('talkA'), { originKind: 'routine_execution', createdByUserId: null }); return {}; }, 'not_a_talk'],
    ['課題が閉じている', s => { s.h.issues.get('talkA').status = 'done'; return {}; }, 'issue_closed'],
    ['今動いている run が無い', s => ({ actor: { actorType: 'agent', agentId: SEC } }), 'no_run'],
    ['いちばん新しい人のコメントの書き手が頼んだ人でない', s => { s.h.comments.set('talkA', [{ authorUserId: A, createdAt: '2026-12-18T00:00:00Z' }, { authorUserId: B, createdAt: '2026-12-18T00:30:00Z' }]); return {}; }, 'last_comment_by_another_person'],
    ['人の鍵で呼んだ', s => ({ actor: { actorType: 'user', userId: A } }), 'not_an_agent'],
    ['別の会社の課題の id', s => ({ issueId: 'talkB' }), 'no_issue'],
  ];
  for (const r of TALK_ROUTES) {
    for (const [name, change, reason] of cases) {
      const s = setup();
      const extra = change(s);
      s.db.calls.length = 0;
      const res = await s.call(r.routeKey, { body: { opId: 'op-000001', kind: 'today', nodes: [{ title: 'x' }] }, params: { confirmId: 'c-0000001' }, ...extra });
      refusedOnly(res, reason);
      assert.deepEqual(s.db.calls, [], `${r.routeKey}・${name}: 断る前に store を読んだ`);
    }
  }
  // 全部満たす時は通る（人のコメントが無い回は作り手で足りる）
  const s = setup();
  const ok = await s.call('talk-context');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.requester.userId, A);
});

test('(2) 頼んだ人の決め方の表: PC・iPhone・語りかけは決まり、ほかは全部断る', async () => {
  const rows = [
    ['PC の「秘書に話す」: 作った人', { originKind: 'manual', createdByUserId: A }, CO_A, { ok: A, source: 'pc' }],
    ['iPhone の会話: 結びつけの人（作り手）', { originKind: APP_TALK_ORIGIN, createdByUserId: A }, CO_A, { ok: A, source: 'app' }],
    ['iPhone の会話で作り手が空（直す前の話）', { originKind: APP_TALK_ORIGIN, createdByUserId: null }, CO_A, { no: 'app_talk_without_person' }],
    ['語りかけ: その会社の持ち主（作り手も持ち主）', { title: '今日の秘書 2026-12-18', originKind: 'manual', createdByUserId: B }, CO_B, { ok: B, source: 'brief' }],
    ['語りかけで作り手が持ち主でない', { title: '今日の秘書 2026-12-18', originKind: 'manual', createdByUserId: A }, CO_B, { no: 'brief_creator_mismatch' }],
    ['持ち主の決まっていない会社の語りかけ', { title: '今日の秘書 2026-12-18', originKind: 'manual', createdByUserId: A }, CO_ALL, { no: 'company_has_no_owner' }],
    ['仕組みが作った印のある課題', { title: '[check] round', originKind: 'manual', createdByUserId: A }, CO_A, { no: 'system_issue' }],
    ['本体の会話の印のある課題', { originKind: 'manual', createdByUserId: A, conversationAgentId: SEC }, CO_A, { no: 'not_a_talk' }],
    ['見回りの課題（出どころが manual でない）', { originKind: 'routine_execution', createdByUserId: A }, CO_A, { no: 'not_a_talk' }],
    ['担当が作った課題（作り手の人が無い）', { originKind: 'manual', createdByUserId: null }, CO_A, { no: 'not_a_talk' }],
    ['作り手が board の文字', { originKind: 'manual', createdByUserId: 'local-board' }, CO_A, { no: 'not_a_talk' }],
  ];
  for (const [name, fields, companyId, want] of rows) {
    const s = setup({ cfg: { ...cfgBase, systemTitlePrefixes: ['[check]'] } });
    s.talk('t1', companyId, null, fields);
    const r = await s.call('talk-context', { issueId: 't1', companyId, c: { ...cfgBase, systemTitlePrefixes: ['[check]'] } });
    if (want.ok) { assert.equal(r.status, 200, name); assert.equal(r.body.requester.userId, want.ok, name); assert.equal(r.body.source, want.source, name); }
    else refusedOnly(r, want.no);
  }
});

test('(3) 秘書の口でも、頼んだ人に見えない物は読めない・書けない', async () => {
  const s = setup();
  // B の話: A の本人だけの物は探しても出ない・題で当てても無い物と同じ・変えられない・印も書けない
  const q = await s.call('talk-query', { issueId: 'talkB', companyId: CO_B, body: { kind: 'find', q: 'Hidden plan of A' } });
  assert.equal(q.status, 200); assert.ok(!q.body.items.some(i => i.id === 'itemAprivate1')); assert.ok(!JSON.stringify(q.body).includes('Hidden plan of A'));
  const all = await s.call('talk-query', { issueId: 'talkB', companyId: CO_B, body: { kind: 'today' } });
  assert.ok(!JSON.stringify(all.body).includes('Hidden plan of A'));
  const ch = await s.call('talk-change', { issueId: 'talkB', companyId: CO_B, body: { opId: 'op-b-000001', target: { itemId: 'itemAprivate1' }, action: 'status', patch: { status: 'done' } } });
  assert.equal(ch.status, 404); assert.equal(ch.body.error, 'not_found');
  assert.equal(s.db.items.find(i => i.id === 'itemAprivate1').status, 'todo');
  const byQ = await s.call('talk-change', { issueId: 'talkB', companyId: CO_B, body: { opId: 'op-b-000002', target: { q: 'Hidden plan of A' }, action: 'archive' } });
  assert.equal(byQ.status, 404);
  const n = await s.call('talk-note', { issueId: 'talkB', companyId: CO_B, body: { itemId: 'itemAprivate1', kind: 'answer', body: 'x' } });
  assert.equal(n.status, 404); assert.equal(s.db.notes.length, 0);
  const add = await s.call('talk-add', { issueId: 'talkB', companyId: CO_B, body: { opId: 'op-b-000003', project: 'Private A', nodes: [{ title: 'sneak in' }] } });
  // 見えないプロジェクトは候補にも出ない（言葉が似た自分のプロジェクトは、1 つに決めずに聞く）
  assert.ok(add.status === 404 || (add.body.changed === 0 && !add.body.candidates.some(p => p.id === 'projAprivate')), JSON.stringify(add.body));
  assert.ok(!s.db.items.some(i => i.title === 'sneak in'));
  const add1 = await s.call('talk-add', { issueId: 'talkB', companyId: CO_B, body: { opId: 'op-b-000006', project: 'projAprivate', nodes: [{ title: 'sneak in' }] } });
  assert.equal(add1.status, 404); assert.ok(!s.db.items.some(i => i.title === 'sneak in'));
  // 見るだけの公開: 見えるが変えられない（表の 見るだけ の列）
  const view = await s.call('talk-change', { issueId: 'talkB', companyId: CO_B, body: { opId: 'op-b-000004', target: { itemId: 'itemAshared01' }, action: 'edit', patch: { title: 'changed by viewer' } } });
  assert.equal(view.status, 200); assert.equal(view.body.changed, 0); assert.equal(view.body.refused[0].reason, 'view_only');
  assert.equal(s.db.items.find(i => i.id === 'itemAshared01').title, 'Quote for client');
  // 見るだけの相手は追加もできない
  const add2 = await s.call('talk-add', { issueId: 'talkB', companyId: CO_B, body: { opId: 'op-b-000005', project: 'Sales', nodes: [{ title: 'x' }] } });
  assert.equal(add2.status, 404);
});

test('秘書の口: 登録・まとめて登録・期日の言葉・履歴は「秘書（頼んだ人）」・同じ opId で二重にならない', async () => {
  const s = setup();
  const body = { opId: 'op-a-add0001', project: 'Sales', nodes: [{ title: 'Fair prep', dueText: '来週金曜まで', children: [{ title: 'Venue' }, { title: 'Print', children: [{ title: 'Flyer' }] }] }] };
  const r = await s.call('talk-add', { body });
  assert.equal(r.status, 200); assert.equal(r.body.changed, 4); assert.equal(r.body.line, 'added');
  const made = s.db.items.filter(i => i.createdVia === 'secretary');
  assert.equal(made.length, 4);
  const root = made.find(i => i.title === 'Fair prep');
  assert.equal(root.dueDate, '2026-12-25');
  assert.equal(made.find(i => i.title === 'Flyer').parentId, made.find(i => i.title === 'Print').id);
  assert.ok(s.db.events.filter(e => e.action === 'add').every(e => e.via === 'secretary' && e.actorUserId === A));
  const again = await s.call('talk-add', { body });
  assert.deepEqual(again.body, r.body);
  assert.equal(s.db.items.filter(i => i.createdVia === 'secretary').length, 4);
  // プロジェクトを言わない登録は受け皿へ
  const inbox = await s.call('talk-add', { body: { opId: 'op-a-add0002', nodes: [{ title: 'Call back' }] } });
  assert.equal(inbox.body.inbox, true);
  assert.ok(s.db.projects.some(p => p.isInbox && p.ownerUserId === A));
});

test('秘書の口: 2 つ以上当たる時は変えずに候補を返す・まとめて変える時は確かめてから', async () => {
  const s = setup();
  s.db.items.push({ ...s.db.items.find(i => i.id === 'itemAshared01'), id: 'itemAshared02', title: 'Quote for partner' });
  const r = await s.call('talk-change', { body: { opId: 'op-a-chg0001', target: { q: 'Quote' }, action: 'status', patch: { status: 'done' } } });
  assert.equal(r.body.changed, 0); assert.equal(r.body.candidates.length, 2);
  assert.ok(s.db.items.every(i => i.status === 'todo'));
  const bulk = await s.call('talk-change', { body: { opId: 'op-a-chg0002', target: { filter: { projectIds: ['projAshared'] } }, action: 'edit', patch: { dueDate: '2026-12-25' } } });
  assert.ok(bulk.body.confirmId); assert.equal(bulk.body.summary.count, 2); assert.equal(bulk.body.changed, 0);
  assert.ok(s.db.items.filter(i => i.projectId === 'projAshared').every(i => i.dueDate !== '2026-12-25'));
  // 別の課題からの確かめは無い物と同じ
  s.talk('talkA2', CO_A, A);
  s.answer('talkA2');
  const other = await s.call('talk-confirm', { issueId: 'talkA2', actor: s.run2, params: { confirmId: bulk.body.confirmId }, body: { answer: 'yes' } });
  assert.equal(other.status, 404);
  s.answer();
  const yes = await s.call('talk-confirm', { actor: s.run2, params: { confirmId: bulk.body.confirmId }, body: { answer: 'yes' } });
  assert.equal(yes.status, 200); assert.equal(yes.body.changed, 2);
  const twice = await s.call('talk-confirm', { actor: s.run2, params: { confirmId: bulk.body.confirmId }, body: { answer: 'yes' } });
  assert.deepEqual(twice.body, yes.body);
});

test('秘書の口: 見える人が増える操作は設定の talkMayShare が無い会社では断り、ある会社でも確かめてから', async () => {
  const s = setup();
  const no = await s.call('talk-change', { body: { opId: 'op-a-shr0001', target: { project: 'Private A' }, action: 'share', patch: { person: 'Partner B' } } });
  assert.equal(no.status, 403); assert.equal(no.body.reason, 'not_yet_on_this_company');
  const cfg = { ...cfgBase, talkMayShare: true };
  const ask = await s.call('talk-change', { c: cfg, body: { opId: 'op-a-shr0002', target: { project: 'Private A' }, action: 'share', patch: { person: 'Partner B' } } });
  assert.ok(ask.body.confirmId); assert.deepEqual(ask.body.summary.gained, [{ userId: B, name: 'Partner B' }]);
  assert.ok(!s.db.shares.some(x => x.projectId === 'projAprivate'));
  s.answer();
  await s.call('talk-confirm', { c: cfg, actor: s.run2, params: { confirmId: ask.body.confirmId }, body: { answer: 'yes' } });
  assert.ok(s.db.shares.some(x => x.projectId === 'projAprivate' && x.userId === B));
  // 渡す: 確かめの板の材料（会社・member・写す物）を先に返し、yes で課題を 1 つ作る（作り手は頼んだ人）
  const h = await s.call('talk-handoff', { c: cfg, body: { opId: 'op-a-hnd0001', target: { itemId: 'itemAshared01' }, agent: 'Accounting' } });
  assert.ok(h.body.confirmId); assert.deepEqual(h.body.summary.copies, { projectId: 'projAshared', title: 'Quote for client', note: 'secret note', deadlineLine: '期限: 2026-12-18 18:00' });
  s.answer('talkA', A, T0 + 120_000);
  const y = await s.call('talk-confirm', { c: cfg, actor: { ...s.run2, runId: 'run-3' }, params: { confirmId: h.body.confirmId }, body: { answer: 'yes' } });
  assert.equal(y.body.handoff.state, 'open');
  const made = s.h.created.filter(i => i.originKind === 'plugin:aioffice.tasks:handoff');
  assert.equal(made.length, 1); assert.equal(made[0].createdByUserId, A); assert.match(made[0].description, /^期限: 2026-12-18 18:00/);
});

test('秘書の口: 共有の場では、会話を読める全員に見える物だけを題つきで返し、ほかは件数だけ・「○○ さんも読めます」の材料', async () => {
  const s = setup({ cfg: { ...cfgBase, sharedTalk: true } });
  s.talk('talkAll', CO_ALL, A);
  const r = await s.call('talk-query', { issueId: 'talkAll', companyId: CO_ALL, body: { kind: 'today' }, c: { ...cfgBase, sharedTalk: true } });
  assert.deepEqual(r.body.items.map(i => i.title), ['Quote for client']);
  assert.equal(r.body.hiddenCount, 1);
  assert.deepEqual(r.body.alsoReadBy, ['Partner B']);
  // member が本人だけの会社では「読めます」は空
  const own = await s.call('talk-query', { body: { kind: 'today' } });
  assert.deepEqual(own.body.alsoReadBy, []);
});

test('(4) 見張りの口の答えには題・中身・人の名前・id が入らない（数だけ）。中身はその人の今日の秘書の課題にだけ書く', async () => {
  const s = setup({ cfg: { ...cfgBase, digestsPerDay: 2 } });
  const r = await s.handlers.get('tick').fn({ input: { routeKey: 'tick', body: { mode: 'round' }, companyId: CO_A, actor: { actorType: 'user', userId: A }, params: {}, query: {} }, cfg: { ...cfgBase, digestsPerDay: 2 }, roster }, s.deps);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ['changed', 'counted', 'digestWritten', 'failed', 'ok', 'people', 'urgentWritten']);
  const text = JSON.stringify(r.body);
  for (const word of ['Hidden plan of A', 'Quote for client', 'secret note', 'Owner A', A, 'itemA', 'projA']) assert.ok(!text.includes(word), word);
  assert.equal(r.body.people, 1); assert.equal(r.body.urgentWritten, 1);
  // 書いた先は A の会社の今日の秘書の課題（作り手は A・担当は秘書）。B の本人だけの物は入らない
  const brief = s.h.created.find(i => i.title === '今日の秘書 2026-12-18');
  assert.equal(brief.companyId, CO_A); assert.equal(brief.createdByUserId, A); assert.equal(brief.assigneeAgentId, SEC);
  const written = [brief.description, ...(s.h.comments.get(brief.id) || []).map(c => c.body)].join('\n');
  assert.ok(written.startsWith(BRIEF_MARK)); assert.ok(written.includes('Hidden plan of A')); assert.ok(!written.includes('Own notes of B'));
  // 見張りの口は持ち主の決まっていない会社では数えない
  const none = await s.handlers.get('tick').fn({ input: { routeKey: 'tick', body: {}, companyId: CO_ALL, params: {}, query: {} }, cfg: cfgBase, roster }, s.deps);
  assert.equal(none.body.people, 0);
  // brief: 今日の秘書の課題でない id は断り、中身を返さない
  const bad = await s.handlers.get('tick').fn({ input: { routeKey: 'tick', body: { mode: 'brief', briefIssueId: 'talkA' }, companyId: CO_A, params: {}, query: {} }, cfg: cfgBase, roster }, s.deps);
  assert.deepEqual(bad, { status: 403, body: { ok: false, error: 'forbidden', reason: 'not_a_brief' } });
  const b1 = await s.handlers.get('tick').fn({ input: { routeKey: 'tick', body: { mode: 'brief', briefIssueId: brief.id }, companyId: CO_A, params: {}, query: {} }, cfg: cfgBase, roster }, s.deps);
  assert.deepEqual(b1.body, { ok: true, changed: true });
  const b2 = await s.handlers.get('tick').fn({ input: { routeKey: 'tick', body: { mode: 'brief', briefIssueId: brief.id }, companyId: CO_A, params: {}, query: {} }, cfg: cfgBase, roster }, s.deps);
  assert.deepEqual(b2.body, { ok: true, changed: false });
});

test('(5) 見張りの回数の上限と時間帯: 急ぎは 8:00〜21:30・1 日 6 回まで・お知らせは夜も・まとめは朝夕の 1 回ずつ', async () => {
  const at = iso => Date.parse(iso);
  const run = async (s, now, cfg = cfgBase) => { s.deps.now = () => now; return (await s.handlers.get('tick').fn({ input: { routeKey: 'tick', body: { mode: 'round' }, companyId: CO_A, params: {}, query: {} }, cfg, roster }, s.deps)).body; };
  // 夜 23:00（日本時間）: 期日が今日の急ぎは出さない
  const night = setup();
  assert.equal((await run(night, at('2026-12-18T14:00:00Z'))).urgentWritten, 0);
  // 夜でも時刻を決めたお知らせは出す（1 回だけ）
  night.db.reminders.push({ id: 'remind00001', itemId: 'itemAprivate1', userId: A, remindAt: '2026-12-18T13:50:00Z', minutesBefore: null, removedAt: null });
  assert.equal((await run(night, at('2026-12-18T14:05:00Z'))).urgentWritten, 1);
  assert.equal((await run(night, at('2026-12-18T14:10:00Z'))).urgentWritten, 0);
  // 1 日 6 回まで: 毎回新しい急ぎがあっても 7 回目は出さない
  const day = setup();
  let sent = 0;
  for (let k = 0; k < 8; k++) {
    day.db.items.push({ ...day.db.items[0], id: `itemDue${String(k).padStart(5, '0')}`, title: `due ${k}` });
    sent += (await run(day, at('2026-12-18T01:00:00Z') + k * 5 * 60_000)).urgentWritten;
  }
  assert.equal(sent, 6);
  // 上限の後も、時刻を決めたお知らせはその時刻に出す（1 回だけ）
  day.db.reminders.push({ id: 'remind00009', itemId: 'itemAprivate1', userId: A, remindAt: '2026-12-18T02:00:00Z', minutesBefore: null, removedAt: null });
  assert.equal((await run(day, at('2026-12-18T02:01:00Z'))).urgentWritten, 1);
  assert.equal((await run(day, at('2026-12-18T02:06:00Z'))).urgentWritten, 0);
  // お知らせだけの回は上限を減らさない: 7 回お知らせを出した後も、期日が今日になった急ぎは出る
  const rem = setup();
  rem.db.items.splice(0, rem.db.items.length, { ...rem.db.items[0], dueDate: null });
  for (let k = 0; k < 7; k++) {
    rem.db.reminders.push({ id: `remindN000${k}`, itemId: 'itemAprivate1', userId: A, remindAt: new Date(at('2026-12-18T01:00:00Z') + k * 5 * 60_000).toISOString(), minutesBefore: null, removedAt: null });
    assert.equal((await run(rem, at('2026-12-18T01:00:00Z') + k * 5 * 60_000)).urgentWritten, 1, `お知らせ ${k}`);
  }
  rem.db.items.push({ ...rem.db.items[0], id: 'itemDueLate01', dueDate: '2026-12-18' });
  assert.equal((await run(rem, at('2026-12-18T02:00:00Z'))).urgentWritten, 1);
  // まとめ: 朝の 1 回・同じ朝にもう 1 回は書かない・昼は書かない・夕に 1 回
  const d = setup();
  const cfg = { ...cfgBase, digestsPerDay: 2 };
  assert.equal((await run(d, at('2026-12-17T23:30:00Z'), cfg)).digestWritten, 1); // 8:30
  d.db.items.push({ ...d.db.items[0], id: 'itemNew00001', title: 'new' });
  assert.equal((await run(d, at('2026-12-18T00:30:00Z'), cfg)).digestWritten, 0); // 9:30 同じ朝
  assert.equal((await run(d, at('2026-12-18T04:00:00Z'), cfg)).digestWritten, 0); // 13:00
  assert.equal((await run(d, at('2026-12-18T09:00:00Z'), cfg)).digestWritten, 1); // 18:00
  // 自分で書く回数が 0 の会社（語りかけの見張りが書く会社）はまとめを書かない
  const z = setup();
  assert.equal((await run(z, at('2026-12-17T23:30:00Z'))).digestWritten, 0);
  assert.equal(digestSlot(at('2026-12-17T22:30:00Z'), 2), null); // 7:30
  assert.equal(digestSlot(at('2026-12-18T12:45:00Z'), 2), null); // 21:45
});

test('AI の手伝い: 相談の答えをタスクに残す・提案は取り入れた物だけ反映して履歴に残る・見るだけの人は決められない', async () => {
  const s = setup();
  const a = await s.call('talk-note', { body: { itemId: 'itemAshared01', kind: 'answer', body: 'Start with the price list.' } });
  assert.equal(a.status, 200);
  const sug = await s.call('talk-note', { body: { itemId: 'itemAshared01', kind: 'suggestion', body: 'Split it', payload: { children: [{ title: 'Draft' }, { title: 'Review' }], patch: { priority: 'high' } } } });
  const notes = await s.human('notes', A, { params: { itemId: 'itemAshared01' } });
  assert.deepEqual(notes.body.notes.map(n => n.kind).sort(), ['answer', 'suggestion']);
  // B（見るだけ）は読めるが決められない
  assert.equal((await s.human('notes', B, { params: { itemId: 'itemAshared01' } })).body.notes.length, 2);
  const byViewer = await s.human('note-decide', B, { params: { noteId: sug.body.note.id }, body: { opId: 'op-b-dec0001', decision: 'accept' } });
  assert.equal(byViewer.status, 403);
  const acc = await s.human('note-decide', A, { params: { noteId: sug.body.note.id }, body: { opId: 'op-a-dec0001', decision: 'accept' } });
  assert.equal(acc.status, 200);
  assert.equal(s.db.items.find(i => i.id === 'itemAshared01').priority, 'high');
  assert.deepEqual(s.db.items.filter(i => i.parentId === 'itemAshared01').map(i => i.title), ['Draft', 'Review']);
  assert.ok(s.db.events.filter(e => e.action === 'suggestion_accept').length >= 3);
  // 見えない人には notes も相談も無い物と同じ
  assert.equal((await s.human('notes', B, { params: { itemId: 'itemAprivate1' } })).status, 404);
  assert.equal((await s.human('consult', B, { params: { itemId: 'itemAprivate1' }, body: { opId: 'op-b-con0001' } })).status, 404);
  const c = await s.human('consult', A, { params: { itemId: 'itemAshared01' }, body: { opId: 'op-a-con0001' } });
  assert.match(c.body.draft.text, /itemId: itemAshared01/);
  assert.deepEqual(c.body.draft.children.map(x => x.title), ['Draft', 'Review']);
  assert.deepEqual(suggestionPlan({ patch: { status: 'done', dueDate: '2026-12-20' } }), [{ kind: 'patch', action: 'item_edit', patch: { dueDate: '2026-12-20' } }]);
  assert.match(consultDraft({ id: 'i1', title: 't', kind: 'task', dueDate: '2026-12-20' }, [], { lang: 'en' }).text, /Due: 2026-12-20 18:00/);
});

test('AI の答え・提案を残せるのは、コメントを書ける人の分だけ（見るだけは断る・担当になれば残せる）', async () => {
  const s = setup();
  const put = kind => s.call('talk-note', { issueId: 'talkB', companyId: CO_B, body: { itemId: 'itemAshared01', kind, body: 'from the viewer' } });
  for (const kind of ['answer', 'suggestion', 'ai_hint', 'result']) {
    const r = await put(kind);
    assert.equal(r.status, 403, kind); assert.equal(r.body.error, 'forbidden');
  }
  assert.equal(s.db.notes.length, 0);
  s.db.items.find(i => i.id === 'itemAshared01').assigneeUserId = B;
  assert.equal((await put('answer')).status, 200);
  assert.equal(s.db.notes.length, 1);
});

test('AI に相談: 会話を読める人を返す・共有の場では全員に見える物だけ・member を読めなければ断る・見るだけの人の答えはタスクに残さない', async () => {
  const body = { opId: 'op-con-000001' };
  // 自分だけの会社: ほかに読める人はいない
  const s = setup();
  const own = await s.human('consult', A, { params: { itemId: 'itemAprivate1' }, body });
  assert.equal(own.status, 200); assert.deepEqual(own.body.readers, []); assert.equal(own.body.keepsAnswer, true);
  // B の会社には A も居る: B の本人だけの物は、A の名前を添えて返す
  const b = await s.human('consult', B, { params: { itemId: 'itemBprivate1' }, body, companyId: CO_B });
  assert.equal(b.status, 200); assert.deepEqual(b.body.readers, [{ userId: A, name: 'Owner A' }]);
  // 見るだけの相手: 答えは会話にだけ
  const v = await s.human('consult', B, { params: { itemId: 'itemAshared01' }, body, companyId: CO_B });
  assert.equal(v.body.keepsAnswer, false); assert.match(v.body.draft.text, /答えはこの会話にだけ返してください/); assert.ok(!v.body.draft.text.includes('にも残してください'));
  // 共有の場: 本人だけの物は断り、題もメモも返さない。全員に見える物は通る
  const sh = setup({ cfg: { ...cfgBase, sharedTalk: true } });
  const no = await sh.human('consult', A, { params: { itemId: 'itemAprivate1' }, body, companyId: CO_ALL });
  assert.equal(no.status, 403); assert.equal(no.body.reason, 'consult_shared_place'); assert.ok(!JSON.stringify(no.body).includes('Hidden plan'));
  assert.equal((await sh.human('consult', A, { params: { itemId: 'itemAshared01' }, body, companyId: CO_ALL })).status, 200);
  // 設定を読めない（共有の場かどうか分からない）
  const nc = setup({ cfg: {} });
  assert.equal((await nc.human('consult', A, { params: { itemId: 'itemAprivate1' }, body, companyId: CO_ALL })).body.reason, 'consult_readers_unknown');
  // member を読めない
  const x = setup();
  x.deps.ctx.access.members.list = async () => { throw new Error('down'); };
  const un = await x.human('consult', A, { params: { itemId: 'itemAshared01' }, body });
  assert.equal(un.status, 403); assert.equal(un.body.reason, 'consult_readers_unknown');
});

test('秘書の口: 取り消しは頼んだ人の直前の操作だけ・言い直しで子の課題を予定とタスクに移す', async () => {
  const s = setup();
  await s.call('talk-change', { body: { opId: 'op-a-st00001', target: { itemId: 'itemAshared01' }, action: 'status', patch: { status: 'doing' } } });
  assert.equal(s.db.items.find(i => i.id === 'itemAshared01').status, 'doing');
  const u = await s.call('talk-undo', { body: { opId: 'op-a-und0001' } });
  assert.equal(u.status, 200);
  assert.equal(s.db.items.find(i => i.id === 'itemAshared01').status, 'todo');
  // 秘書が作った子の課題だけ移せる
  s.h.issues.set('child1', { id: 'child1', companyId: CO_A, title: 'Accounting: check invoice', description: 'body', status: 'todo', parentId: 'talkA', assigneeAgentId: 'agent-acc', createdByAgentId: SEC });
  s.h.issues.set('child2', { id: 'child2', companyId: CO_A, title: 'x', status: 'todo', parentId: 'talkB', assigneeAgentId: 'agent-acc', createdByAgentId: SEC });
  assert.equal((await s.call('talk-reroute', { body: { opId: 'op-a-rr00001', direction: 'to_tasks', childIssueId: 'child2' } })).status, 404);
  const r = await s.call('talk-reroute', { body: { opId: 'op-a-rr00002', direction: 'to_tasks', childIssueId: 'child1' } });
  assert.equal(r.status, 200); assert.equal(r.body.item.title, 'check invoice');
  assert.equal(s.h.issues.get('child1').status, 'cancelled');
});

test('talkScope: 通った時だけ頼んだ人の scope を作り、その人は課題から決める（秘書の本文は使わない）', async () => {
  const s = setup();
  const r = await talkScope({ input: { params: { issueId: 'talkB' }, companyId: CO_B, actor: { actorType: 'agent', agentId: SEC, runId: 'r' }, body: { userId: A } }, cfg: cfgBase, roster }, s.deps);
  assert.equal(r.t.userId, B); assert.equal(r.t.scope.userId, B);
});

test('worker の入口に組むと、全部の口に handler があり、種類（人・秘書・仕組み）が manifest と合う', async () => {
  const { createApi, registerBridge } = await import('../plugins/tasks/src/dispatch.mjs');
  const { registerHumanRoutes } = await import('../plugins/tasks/src/routes-human.mjs');
  const s = setup();
  const api = createApi({ ...s.deps, cfgOf: async () => cfgBase }, [registerHumanRoutes, registerTalkRoutes, registerTick, registerAssist, registerBridge]);
  // 秘書の口は担当の鍵で通り、条件が外れれば talk_refused
  const r = await api({ routeKey: 'talk-context', params: { issueId: 'talkA' }, body: {}, query: {}, actor: { actorType: 'agent', agentId: OTHER, runId: 'r' }, companyId: CO_A });
  refusedOnly(r, 'not_the_secretary');
  // 見張りの口は持ち主でない人には owner_only（設定の ownerUserIds が無い）
  const t = await api({ routeKey: 'tick', params: {}, body: {}, query: {}, actor: { actorType: 'user', userId: A }, companyId: CO_A });
  assert.equal(t.status, 403); assert.equal(t.body.error, 'owner_only');
});

test('mobile: 会話の課題は結びつけの人を作り手にして作る（頼んだ人の決め方の 2 行目）', () => {
  const src = readFileSync(new URL('../plugins/mobile/src/chat.mjs', import.meta.url), 'utf8');
  assert.match(src, /originKind: CHAT_ORIGIN_KIND, originId: m\.id, actor: \{ actorUserId: b\.userId \} \}\)/);
});
