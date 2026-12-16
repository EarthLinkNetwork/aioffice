// 予定とタスク 0.1.1: 実物の確かめで見つかった欠陥の試験（今日の秘書の二重・知らせのプロジェクトの名前・予定の状態）。
// 本体と store は tasks-talk-fake.mjs の偽物（本体の一覧の並びと limit・offset の癖も同じにしてある）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerTalkRoutes, talkItem } from '../plugins/tasks/src/routes-agent.mjs';
import { registerTick, digestText, splitNotices, BRIEF_MARK, BRIEF_LIMITS } from '../plugins/tasks/src/tick.mjs';
import { rosterOf } from '../plugins/tasks/src/lib/guard.mjs';
import { briefTitleFor, pickBriefIssue, briefFits } from '../plugins/tasks/src/lib/secretary.mjs';
import { fakeStore, fakeHost, wire, makeDeps } from './tasks-talk-fake.mjs';

const CO_A = 'co-a';
const A = 'user-a'; const B = 'user-b';
const SEC = 'agent-sec';
const cfg = { secretaryAgentId: SEC, people: { [A]: { name: 'Owner A' }, [B]: { name: 'Partner B' } }, companyOwners: { [CO_A]: A } };
const roster = rosterOf(cfg);
const T0 = Date.parse('2026-12-18T01:00:00Z'); // 日本時間 10:00
const TITLE = '今日の秘書 2026-12-18';

function setup() {
  const { store, db } = fakeStore();
  const { ctx, h } = fakeHost({ companies: { [CO_A]: [A] } });
  const deps = makeDeps({ store, ctx, now: () => T0 });
  const handlers = wire([registerTalkRoutes, registerTick], deps);
  db.projects.push({ id: 'projAprivate', ownerUserId: A, name: 'Private A', isInbox: false, isTemplate: false, archivedAt: null });
  // 期日が今日の物（急ぎの元）
  db.items.push({ id: 'itemAprivate1', projectId: 'projAprivate', parentId: null, kind: 'task', title: 'Due today', note: '', status: 'todo', priority: 'medium', dueDate: '2026-12-18', dueTime: null, assigneeUserId: null, sortKey: 0, archivedAt: null, createdBy: A, updatedAt: new Date(T0).toISOString(), createdAt: new Date(T0).toISOString() });
  const tick = async (now = T0) => { deps.now = () => now; return (await handlers.get('tick').fn({ input: { routeKey: 'tick', body: { mode: 'round' }, companyId: CO_A, params: {}, query: {} }, cfg, roster }, deps)).body; };
  const briefs = title => [...h.issues.values()].filter(i => i.title === title);
  return { store, db, ctx, h, deps, tick, briefs };
}
const issue = (id, extra) => ({ id, companyId: CO_A, title: 'work', status: 'done', priority: 'high', parentId: null, assigneeAgentId: SEC, originKind: 'manual', createdByUserId: A, createdAt: '2026-12-18T00:30:00Z', updatedAt: '2026-12-18T00:30:00Z', ...extra });

test('今日の秘書: 外の見張りが先に作った課題を、新しい課題が 200 件より多くても見つけ、同じ題の 2 つ目を作らない', async () => {
  const s = setup();
  // 外の見張りが朝に作った今日の課題（出どころ manual・作り手は持ち主・もう done）と、その後に秘書が片付けた 250 件
  s.h.issues.set('brief-ext', issue('brief-ext', { title: TITLE, priority: 'medium', createdAt: '2026-12-17T23:00:00Z', updatedAt: '2026-12-17T23:10:00Z' }));
  for (let n = 0; n < 250; n++) s.h.issues.set(`other-${n}`, issue(`other-${n}`, { title: `work ${n}`, updatedAt: new Date(Date.parse('2026-12-18T00:00:00Z') + n * 1000).toISOString() }));
  // 0.1.0 の探し方（秘書の担当の一覧の先頭 200 件）では見つからない
  const first = await s.ctx.issues.list({ companyId: CO_A, assigneeAgentId: SEC, limit: 200 });
  assert.ok(!first.some(i => i.id === 'brief-ext'), '先頭の 200 件に今日の課題は無い（0.1.0 が 2 つ目を作った形）');
  s.h.listCalls.length = 0;
  const r = await s.tick();
  assert.equal(r.urgentWritten, 1);
  assert.deepEqual(s.briefs(TITLE).map(i => i.id), ['brief-ext'], '同じ題の課題は 1 つのまま');
  assert.ok((s.h.comments.get('brief-ext') || []).some(c => c.body.startsWith(BRIEF_MARK)), '材料は外の見張りの課題に書く');
  assert.ok(s.h.wakes.some(([id]) => id === 'brief-ext'));
  assert.equal(s.db.tick.get(`${A}|watch`).issueId, 'brief-ext', '見つけた id を覚える');
  // 本体の一覧は状態で絞って読み、offset は使わない（本体の plugin の口は offset を 2 回掛ける）
  assert.ok(s.h.listCalls.every(c => c.offset === undefined && c.assigneeAgentId === SEC && Object.hasOwn(BRIEF_LIMITS, c.status)), JSON.stringify(s.h.listCalls));
  // 次の回は覚えた id から読み、一覧を読み直さない
  s.h.listCalls.length = 0;
  s.db.items.push({ ...s.db.items[0], id: 'itemAprivate2', title: 'Second due today' });
  assert.equal((await s.tick(T0 + 10 * 60_000)).urgentWritten, 1);
  assert.deepEqual(s.h.listCalls, []);
  assert.deepEqual(s.briefs(TITLE).map(i => i.id), ['brief-ext']);
});

test('今日の秘書: 作るのは無い時だけ・覚えが消えても表の会社と人と日の鍵で同じ課題に書く・一覧が読めない時は作らない', async () => {
  const s = setup();
  assert.equal((await s.tick()).urgentWritten, 1);
  const made = s.briefs(TITLE);
  assert.equal(made.length, 1); assert.equal(made[0].createdByUserId, A); assert.equal(made[0].assigneeAgentId, SEC);
  assert.equal(s.db.talks.find(t => t.day === '2026-12-18').issueId, made[0].id, '会社・人・日の鍵に残る');
  // 見張りの覚えが消え、本体の一覧も読めない: 表の鍵から同じ課題を見つける
  s.db.tick.clear(); s.h.listFails = true;
  assert.equal((await s.tick(T0 + 5 * 60_000)).urgentWritten, 1);
  assert.equal(s.briefs(TITLE).length, 1);
  assert.equal((s.h.comments.get(made[0].id) || []).filter(c => c.body.startsWith(BRIEF_MARK)).length, 1, '2 回目は作らずにコメントで書く');
  // 次の日: 覚えも鍵も無く、一覧が読めない時は作らない（見つからないと見なさない。次の回にもう一度探す）
  const next = Date.parse('2026-12-19T01:00:00Z');
  s.db.items.push({ ...s.db.items[0], id: 'itemAprivate3', dueDate: '2026-12-19' });
  const r = await s.tick(next);
  assert.equal(r.failed, 1); assert.equal(r.urgentWritten, 0);
  assert.equal(s.briefs('今日の秘書 2026-12-19').length, 0);
  // 一覧が戻れば作る（1 つだけ）
  s.h.listFails = false;
  assert.equal((await s.tick(next + 5 * 60_000)).urgentWritten, 1);
  assert.equal((await s.tick(next + 10 * 60_000)).urgentWritten, 0);
  assert.equal(s.briefs('今日の秘書 2026-12-19').length, 1);
});

test('今日の秘書: 選び方（題・担当・作り手・子でない・取りやめでない・いちばん早く作った物）', () => {
  assert.equal(briefTitleFor(undefined, '2026-12-18'), TITLE);
  assert.equal(briefTitleFor('Daily', '2026-12-18'), 'Daily 2026-12-18');
  const want = { title: TITLE, secretaryAgentId: SEC, userId: A };
  const ok = issue('x', { title: TITLE });
  assert.ok(briefFits(ok, want));
  for (const [why, x] of [['題が違う', { title: `${TITLE} (copy)` }], ['担当が違う', { assigneeAgentId: 'other' }], ['作り手が違う', { createdByUserId: B }], ['子', { parentId: 'p' }], ['取りやめ', { status: 'cancelled' }], ['会話', { conversationAgentId: SEC }]]) assert.ok(!briefFits({ ...ok, ...x }, want), why);
  const late = issue('late', { title: TITLE, createdAt: '2026-12-18T05:00:00Z' });
  const early = issue('early', { title: TITLE, createdAt: '2026-12-17T23:00:00Z' });
  assert.equal(pickBriefIssue([late, early], want).id, 'early');
  assert.equal(pickBriefIssue([], want), null);
});

test('知らせ: 公開された時は今見えるプロジェクトの名前・公開をやめられた時は名前を出さず数だけ', () => {
  const empty = { dueToday: [], overdue: [], dueTomorrow: [], eventsToday: [], eventsTomorrow: [], stale: [], parentsDone: [], handoffDone: [], othersOverdue: [], othersDone: [] };
  const ev = (seq, action, projectId) => ({ seq, action, projectId, itemId: null, actorUserId: B, targetUserId: A });
  const notices = [
    { kind: 'shared', event: ev(1, 'share_add', 'projShared') },
    { kind: 'unshared', event: ev(2, 'share_end', 'projGone1') },
    { kind: 'unshared', event: ev(3, 'share_end', 'projGone2') },
    { kind: 'shared', event: ev(4, 'share_add', 'projGone1') }, // 公開された後にやめられ、今は見えない
  ];
  const projectsById = new Map([['projShared', { id: 'projShared', name: 'Sales plan' }]]);
  const text = digestText({ watch: empty, notices, suggest: [], byId: new Map(), now: T0, projectsById });
  assert.match(text, /- プロジェクトを公開された: Sales plan/);
  assert.match(text, /公開をやめられたプロジェクト: 2 つ/);
  assert.match(text, /公開された後、今は見えなくなったプロジェクト: 1 つ/);
  assert.ok(!/projGone|: $/m.test(text), '見えない物の id も空の名前の行も出さない');
  assert.deepEqual(splitNotices(notices, projectsById), { shown: [notices[0]], unshared: 2, sharedGone: 1 });
});

test('予定: 秘書の口の答えも状態と優先度を出さず、取りやめの印だけ', () => {
  const view = { byProject: new Map([['p1', { id: 'p1', name: 'P' }]]), index: null };
  const ev = talkItem({ id: 'e1', projectId: 'p1', kind: 'event', title: 'Meeting', status: 'todo', priority: 'medium', startsAt: '2026-12-18T01:00:00.000Z' }, view, roster);
  assert.equal(ev.cancelled, false); assert.ok(!('status' in ev) && !('priority' in ev));
  assert.equal(talkItem({ id: 'e2', projectId: 'p1', kind: 'event', title: 'Off', status: 'cancelled', priority: 'medium' }, view, roster).cancelled, true);
});
