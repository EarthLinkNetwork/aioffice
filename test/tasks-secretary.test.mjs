// 予定とタスク: 秘書の口の判定（仕様 2 の 33〜39）と、見張りが数える物（40〜45）
import test from 'node:test';
import assert from 'node:assert/strict';
import { routeUtterance, findItems, resolveItem, resolveProject, requesterOf, talkGate, talkMayGrowAudience, forTalk, briefTitleRe, APP_TALK_ORIGIN, DEFAULT_BRIEF_TITLE } from '../plugins/tasks/src/lib/secretary.mjs';
import { rosterOf } from '../plugins/tasks/src/lib/guard.mjs';
import { watchFor, noticesFor, urgentOf, planUrgent, inUrgentHours, digestOf, shouldWriteDigest, tickAnswer, fingerprint } from '../plugins/tasks/src/lib/watch.mjs';
import { jstMs } from '../plugins/tasks/src/lib/dates.mjs';

test('振り分け: 「登録して」は予定とタスク・「やっておいて」は担当・両方や決めきれない頼みは聞く・問い合わせはどちらでもない', () => {
  assert.equal(routeUtterance('来週金曜までに見積もりを出す、を営業のプロジェクトに登録して'), 'tasks');
  assert.equal(routeUtterance('木曜 14 時から打ち合わせを予定に入れて'), 'tasks');
  assert.equal(routeUtterance('これ覚えておいて'), 'tasks');
  assert.equal(routeUtterance('競合の価格を調べて'), 'agent');
  assert.equal(routeUtterance('請求書の件、やっておいて'), 'agent');
  assert.equal(routeUtterance('これを登録して、担当に頼んで'), 'ask');
  assert.equal(routeUtterance('展示会の準備をお願い'), 'ask');
  assert.equal(routeUtterance('今週の期日は？'), 'other');
});

const items = [
  { id: 'a', kind: 'task', title: '見積もりを出す', status: 'todo', updatedAt: '2026-12-02' },
  { id: 'b', kind: 'task', title: '見積もりを出す（B 社）', status: 'todo', updatedAt: '2026-12-03' },
  { id: 'c', kind: 'task', title: '請求書', status: 'done', updatedAt: '2026-12-01' },
  { id: 'd', kind: 'event', title: '打ち合わせ', status: 'todo', updatedAt: '2026-12-01' },
  { id: 'e', kind: 'task', title: '請求書の確認', status: 'todo', archivedAt: 'x' },
];
test('候補: 題が同じ 1 つなら決める・2 つ以上当たれば変えずに聞く・しまった物は出さない', () => {
  assert.deepEqual(findItems('見積もり', items).map(h => h.item.id), ['b', 'a']);
  assert.equal(resolveItem('見積もりを出す', items).item.id, 'a', '題が同じ物が 1 つ');
  assert.deepEqual(resolveItem('見積もり', items).candidates.map(i => i.id), ['b', 'a']);
  assert.equal(resolveItem('見積もり', items).kind, 'many');
  assert.equal(resolveItem('請求書', items).item.id, 'c');
  assert.equal(resolveItem('請求書の確認', items).kind, 'none');
  assert.equal(resolveItem('請求書の確認', items, { includeArchived: true }).item.id, 'e');
  assert.equal(resolveItem('打ち', items, { kinds: ['task'] }).kind, 'none');
  assert.equal(resolveItem('', items).kind, 'none');
  assert.equal(resolveProject('営業', [{ id: 'p1', name: '営業' }, { id: 'p2', name: '営業（旧）' }]).project.id, 'p1');
});

const roster = rosterOf({ people: { own1: { name: 'Own' }, mate1: { name: 'Mate' } }, companyOwners: { c1: 'own1', c2: 'mate1' } });
const ctx = { secretaryAgentId: 'sec1', companyId: 'c1', roster, systemTitlePrefixes: ['[round]'] };
const talk = extra => ({ id: 'is1', title: '相談', status: 'todo', parentId: null, assigneeAgentId: 'sec1', originKind: 'manual', createdByUserId: 'own1', ...extra });

test('頼んだ人は話の課題の種類ごとに口が決める（表に無い課題は断る）', () => {
  assert.deepEqual(requesterOf(talk(), ctx), { ok: true, userId: 'own1', source: 'pc' });
  assert.deepEqual(requesterOf(talk({ originKind: APP_TALK_ORIGIN, createdByUserId: 'mate1' }), ctx), { ok: true, userId: 'mate1', source: 'app' });
  assert.equal(requesterOf(talk({ originKind: APP_TALK_ORIGIN, createdByUserId: null }), ctx).reason, 'app_talk_without_person', '作り手の無い前の話');
  assert.deepEqual(requesterOf(talk({ title: `${DEFAULT_BRIEF_TITLE} 2026-12-18` }), ctx), { ok: true, userId: 'own1', source: 'brief' });
  assert.equal(requesterOf(talk({ title: `${DEFAULT_BRIEF_TITLE} 2026-12-18`, createdByUserId: 'mate1' }), ctx).reason, 'brief_creator_mismatch');
  assert.equal(requesterOf(talk({ title: `${DEFAULT_BRIEF_TITLE} 2026-12-18` }), { ...ctx, companyId: 'c9' }).reason, 'company_has_no_owner');
  assert.equal(requesterOf(talk({ title: `${DEFAULT_BRIEF_TITLE}のまとめ` }), ctx).source, 'pc', '頭が同じだけの題は語りかけでない');
  assert.equal(requesterOf(talk({ title: '[round] 見回り' }), ctx).reason, 'system_issue');
  assert.equal(requesterOf(talk({ parentId: 'p' }), ctx).reason, 'child_issue');
  assert.equal(requesterOf(talk({ assigneeAgentId: 'x' }), ctx).reason, 'not_assigned_to_secretary');
  assert.equal(requesterOf(talk({ conversationAgentId: 'sec1' }), ctx).reason, 'not_a_talk');
  assert.equal(requesterOf(talk({ originKind: 'routine_execution' }), ctx).reason, 'not_a_talk');
  assert.equal(requesterOf(talk({ createdByUserId: null }), ctx).reason, 'not_a_talk', '担当が作った課題');
  assert.equal(requesterOf(talk(), { ...ctx, secretaryAgentId: '' }).reason, 'no_secretary');
  assert.ok(briefTitleRe('Daily (x)').test('Daily (x) 2026-12-18'), '題の記号は文字として読む');
});

test('秘書の口の条件: 設定の秘書・課題の担当・run・閉じていない・いちばん新しい人のコメントの書き手が頼んだ人', () => {
  const actor = { actorType: 'agent', agentId: 'sec1', runId: 'run1' };
  assert.deepEqual(talkGate({ actor, issue: talk(), comments: [], ctx }), { ok: true, userId: 'own1', source: 'pc' });
  const r = (o) => talkGate({ actor, issue: talk(), comments: [], ctx, ...o });
  assert.equal(r({ actor: { ...actor, agentId: 'other' } }).reason, 'not_the_secretary');
  assert.equal(r({ actor: { actorType: 'user', userId: 'own1' } }).reason, 'not_an_agent');
  assert.equal(r({ actor: { ...actor, runId: null } }).reason, 'no_run');
  assert.equal(r({ issue: talk({ status: 'done' }) }).reason, 'issue_closed');
  assert.equal(r({ issue: null }).reason, 'no_issue');
  assert.equal(r({ comments: [{ authorUserId: 'own1', createdAt: '1' }, { authorUserId: 'mate1', createdAt: '2' }, { authorAgentId: 'sec1', createdAt: '3' }] }).reason, 'last_comment_by_another_person');
  assert.equal(r({ comments: [{ authorUserId: 'mate1', createdAt: '1' }, { authorUserId: 'own1', createdAt: '2' }] }).ok, true);
  assert.equal(r({}).status, undefined);
  assert.equal(r({ issue: talk({ status: 'cancelled' }) }).status, 403);
  assert.equal(talkMayGrowAudience({}), false);
  assert.equal(talkMayGrowAudience({ talkMayShare: true }), true);
});

test('会話に書いてよい物: 共有の場では全員に見える物だけを題つきで・ほかは件数だけ・ほかに読める人を返す', () => {
  const its = [{ id: 'x', projectId: 'shared' }, { id: 'y', projectId: 'mine' }];
  const audienceOf = p => (p === 'shared' ? ['own1', 'mate1'] : ['own1']);
  const s = forTalk(its, { requesterId: 'own1', memberIds: ['own1', 'mate1'], sharedTalk: true, audienceOf });
  assert.deepEqual([s.shown.map(i => i.id), s.hiddenCount, s.alsoReadBy, s.titlesAllowed], [['x'], 1, ['mate1'], false]);
  const p = forTalk(its, { requesterId: 'own1', memberIds: ['own1'], sharedTalk: false, audienceOf });
  assert.deepEqual([p.shown.length, p.hiddenCount, p.alsoReadBy, p.titlesAllowed], [2, 0, [], true]);
});

const NOW = jstMs('2026-12-18', '09:00');
const W = (id, extra = {}) => ({ id, kind: 'task', status: 'todo', projectId: 'pOwn', title: id, updatedAt: new Date(NOW).toISOString(), ...extra });
test('見張りが数える物: 期日が今日・明日・遅れ・7 日動いていない進行中・子が全部終わった親・依頼が終わった物・お知らせ・ほかの人の遅れ', () => {
  const own = new Set(['pOwn']);
  const parent = W('parent'); const kid = W('kid', { parentId: 'parent', status: 'done' });
  const its = [
    W('today', { dueDate: '2026-12-18' }), W('tomorrow', { dueDate: '2026-12-19' }), W('late', { dueDate: '2026-12-01' }),
    W('delegated', { dueDate: '2026-12-01' }),
    W('stale', { status: 'doing', updatedAt: new Date(NOW - 8 * 86400000).toISOString() }), parent, kid,
    W('othersLate', { assigneeUserId: 'mate1', dueDate: '2026-12-01' }),
    W('viewOnly', { projectId: 'pShared', dueDate: '2026-12-18' }),
    { id: 'ev1', kind: 'event', status: 'todo', projectId: 'pOwn', title: 'mtg', startsAt: new Date(jstMs('2026-12-18', '10:00')).toISOString() },
    W('cancelled', { status: 'cancelled', dueDate: '2026-12-18' }),
  ];
  const w = watchFor({ userId: 'own1', items: its, ownProjectIds: own, now: NOW,
    handoffs: [{ id: 'h1', itemId: 'today', state: 'finished', byUserId: 'own1' }, { id: 'h2', itemId: 'delegated', state: 'open', byUserId: 'own1' }],
    reminders: [{ id: 'r1', itemId: 'ev1', userId: 'own1', minutesBefore: 60 }, { id: 'r2', itemId: 'today', userId: 'own1', remindAt: new Date(NOW - 1000).toISOString() }, { id: 'r3', itemId: 'today', userId: 'mate1', remindAt: new Date(NOW - 1000).toISOString() }],
    fires: [] });
  const ids = k => w[k].map(i => i.id ?? i.item?.id);
  assert.deepEqual(ids('dueToday'), ['today']);
  assert.deepEqual(ids('dueTomorrow'), ['tomorrow']);
  assert.deepEqual(ids('overdue'), ['late']);
  assert.deepEqual(ids('stale'), ['stale']);
  assert.deepEqual(ids('parentsDone'), ['parent']);
  assert.deepEqual(w.handoffDone.map(h => h.id), ['h1']);
  assert.deepEqual(ids('eventsToday'), ['ev1']);
  assert.deepEqual(w.remindersDue.map(r => r.reminder.id), ['r2', 'r1'], '時刻の早い順。始まりの 60 分前を過ぎた予定・時刻を過ぎたお知らせ（ほかの人のお知らせは数えない）');
  assert.deepEqual(ids('othersOverdue'), ['othersLate']);
  const again = watchFor({ userId: 'own1', items: its, ownProjectIds: own, now: NOW, reminders: [{ id: 'r2', itemId: 'today', userId: 'own1', remindAt: new Date(NOW - 1000).toISOString() }], fires: [{ reminderId: 'r2', occurrence: '' }] });
  assert.equal(again.remindersDue.length, 0, '知らせた回は 2 回知らせない');
});

test('人と人の間の知らせ: 前の語りかけの後・自分以外が起こした・自分が持ち主か担当の物（名指し・振られた・公開）', () => {
  const byId = new Map([['i1', { id: 'i1', assigneeUserId: 'own1', projectId: 'pX' }], ['i2', { id: 'i2', projectId: 'pOwn' }], ['i3', { id: 'i3', projectId: 'pX' }]]);
  const ev = (seq, extra) => ({ id: `e${seq}`, seq, actorUserId: 'mate1', projectId: 'pOwn', itemId: 'i2', ...extra });
  const n = noticesFor([
    ev(1, { action: 'comment' }),
    ev(5, { action: 'assign', itemId: 'i1', projectId: 'pX', newValue: { assigneeUserId: 'own1' } }),
    ev(6, { action: 'status', newValue: { status: 'done' } }),
    ev(7, { action: 'edit', newValue: { dueDate: '2026-12-30' } }),
    ev(8, { action: 'comment', itemId: 'i3', projectId: 'pX', newValue: { mentions: ['own1'] } }),
    ev(9, { action: 'comment', itemId: 'i3', projectId: 'pX' }),
    ev(10, { action: 'share_add', itemId: null, projectId: 'pNew', targetUserId: 'own1' }),
    ev(11, { action: 'share_end', itemId: null, projectId: 'pGone', targetUserId: 'own1' }),
    ev(12, { action: 'status', actorUserId: 'own1', newValue: { status: 'done' } }),
    ev(13, { action: 'comment', itemId: 'gone', projectId: 'pGone' }),
  ], { userId: 'own1', sinceSeq: 2, ownProjectIds: new Set(['pOwn']), itemsById: byId });
  assert.deepEqual(n.map(x => [x.event.seq, x.kind]), [[5, 'assigned'], [6, 'done_by_other'], [7, 'due_changed'], [8, 'mentioned'], [10, 'shared'], [11, 'unshared']]);
});

test('急ぎ: 振られた・期日が今日・お知らせ。8:00〜21:30 だけ（お知らせは夜も）・1 日 6 回まで・前に知らせた物は出さない', () => {
  const watch = { today: '2026-12-18', dueToday: [{ id: 'a' }], remindersDue: [{ reminder: { id: 'r1' }, item: { id: 'b' }, occurrence: '' }] };
  const notices = [{ kind: 'assigned', event: { id: 'e1', itemId: 'c' } }];
  const u = urgentOf({ watch, notices, told: new Set(['due:a:2026-12-18']) });
  assert.deepEqual(u.map(x => x.kind), ['assigned', 'reminder']);
  assert.equal(inUrgentHours(jstMs('2026-12-18', '07:59')), false);
  assert.equal(inUrgentHours(jstMs('2026-12-18', '21:30')), true);
  const night = planUrgent(u, { now: jstMs('2026-12-18', '23:00'), sentToday: 0 });
  assert.deepEqual(night.send.map(x => x.kind), ['reminder']);
  assert.deepEqual(night.later.map(x => x.kind), ['assigned']);
  assert.equal(planUrgent(u, { now: jstMs('2026-12-18', '10:00'), sentToday: 6 }).send.map(x => x.kind).join(), 'reminder', '6 回を越えた分は次のまとめへ。時刻を決めたお知らせは上限の後も出す');
  assert.deepEqual(planUrgent(u, { now: jstMs('2026-12-18', '10:00'), sentToday: 6 }).later.map(x => x.kind), ['assigned']);
  assert.equal(night.countsAsOne, false, 'お知らせだけの回は上限に数えない');
  assert.equal(planUrgent(u, { now: jstMs('2026-12-18', '10:00'), sentToday: 5 }).send.length, 2);
});

test('まとめ: 数と指紋・変わった時だけ・1 日の上限の内・見張りの口の答えは数だけ', () => {
  const empty = { today: '2026-12-18', dueToday: [], dueTomorrow: [], overdue: [], eventsToday: [], eventsTomorrow: [], stale: [], parentsDone: [], handoffDone: [], othersOverdue: [] };
  const w = { ...empty, overdue: [{ id: 'a' }] };
  const d = digestOf(w, []);
  assert.equal(d.total, 1);
  assert.equal(digestOf(w, []).fingerprint, d.fingerprint);
  assert.notEqual(digestOf({ ...w, overdue: [{ id: 'b' }] }, []).fingerprint, d.fingerprint);
  assert.equal(shouldWriteDigest({ digest: d, lastFingerprint: null, writtenToday: 0 }), true);
  assert.equal(shouldWriteDigest({ digest: d, lastFingerprint: d.fingerprint, writtenToday: 0 }), false);
  assert.equal(shouldWriteDigest({ digest: d, lastFingerprint: null, writtenToday: 2 }), false);
  assert.equal(shouldWriteDigest({ digest: digestOf(empty), lastFingerprint: null }), false);
  assert.match(fingerprint('x'), /^[0-9a-f]{16}$/);
  const a = tickAnswer([{ counted: 3, urgentWritten: true, changed: true }, { counted: 2, digestWritten: true, failed: true, title: '秘密' }]);
  assert.deepEqual(a, { people: 2, counted: 5, urgentWritten: 1, digestWritten: 1, changed: 1, failed: 1 });
  assert.ok(!JSON.stringify(a).includes('秘密'), '中身は返さない');
});
