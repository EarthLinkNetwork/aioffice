// 予定とタスク: 日付・繰り返し・カレンダーの升目・絞り込みと並べ替え・「今日」・URL・書き出し・鍵・履歴と取り消し・値の形（仕様 2 の 2〜7・13〜21）
import test from 'node:test';
import assert from 'node:assert/strict';
import { isDate, isTime, addDays, addMonths, jstDate, jstTime, jstMs, weekStartOf, weekdayOf, daysInMonth } from '../plugins/tasks/src/lib/dates.mjs';
import { nextDate, occurrencesIn, nextTaskOf, eventOccurrences } from '../plugins/tasks/src/lib/recur.mjs';
import { monthGrid, weekGrid, shiftCalendar, calendarEntries, dropOnDay } from '../plugins/tasks/src/lib/calendar.mjs';
import { normalizeFilter, matches, applyFilter, sortItems, facets, todayGroups, encodeView, decodeView, isFiltering } from '../plugins/tasks/src/lib/filter.mjs';
import { csvCell, exportRows, toCsv, mergePages } from '../plugins/tasks/src/lib/export.mjs';
import { rowId, idSeed, idFromHash, recurKey, inboxSeed, isOpId } from '../plugins/tasks/src/lib/keys.mjs';
import { undoPlan, lastOpOf, diffOf, HISTORY } from '../plugins/tasks/src/lib/history.mjs';
import { checkItemInput, checkRecur, checkFile, checkChunk, chunkCount, checkNameColor, isHttpUrl, LIMITS } from '../plugins/tasks/src/lib/shape.mjs';
import { createHash } from 'node:crypto';

const at = (d, t = '00:00') => new Date(jstMs(d, t)).toISOString();

test('日付（日本時間）: 形・足し算・月の端・週の頭', () => {
  assert.equal(isDate('2026-02-29'), false);
  assert.equal(isDate('2028-02-29'), true);
  assert.equal(isTime('24:00'), false);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2026-02-28', 1, 31), '2026-03-31', '元の日を狙う');
  assert.equal(jstDate('2026-12-17T15:30:00Z'), '2026-12-18', 'UTC の 15:30 は日本時間の翌日');
  assert.equal(jstTime('2026-12-17T15:30:00Z'), '00:30');
  assert.equal(weekdayOf('2026-12-18'), 5);
  assert.equal(weekStartOf('2026-12-20', 1), '2026-12-14');
  assert.equal(weekStartOf('2026-12-20', 0), '2026-12-20');
  assert.equal(daysInMonth(2026, 2), 28);
});

test('繰り返しの次の日: 毎日・毎週・毎月（無い日は末日）・期限で止まる', () => {
  assert.equal(nextDate({ freq: 'daily', every: 1 }, '2026-12-18'), '2026-12-19');
  assert.equal(nextDate({ freq: 'weekly', every: 2 }, '2026-12-18'), '2027-01-01');
  assert.equal(nextDate({ freq: 'monthly', every: 1 }, '2026-01-31'), '2026-02-28');
  assert.equal(nextDate({ freq: 'monthly', every: 1 }, '2026-01-31', '2026-02-28'), '2026-03-31');
  assert.equal(nextDate({ freq: 'daily', every: 1, until: '2026-12-18' }, '2026-12-18'), null);
  assert.deepEqual(occurrencesIn({ freq: 'weekly', every: 1 }, '2026-12-01', '2026-12-10', '2026-12-31'), ['2026-12-15', '2026-12-22', '2026-12-29']);
  assert.deepEqual(occurrencesIn({ freq: 'daily', every: 1 }, '2026-12-01', '2026-12-01', '2026-12-03', { skip: new Set(['2026-12-02']) }), ['2026-12-01', '2026-12-03']);
});

test('繰り返しのタスクを完了にした時の次の回: 元の id と回の日付が鍵・開始日も同じだけ動く・担当とラベルは残る', () => {
  const task = { id: 'task0001', kind: 'task', projectId: 'p', parentId: null, title: '週報', recur: { freq: 'weekly', every: 1, until: null }, dueDate: '2026-12-18', startDate: '2026-12-16', assigneeUserId: 'u1', labelIds: ['l1'] };
  const n = nextTaskOf(task, { today: '2026-12-18' });
  assert.deepEqual([n.recurOriginId, n.recurDate, n.fields.dueDate, n.fields.startDate, n.fields.status], ['task0001', '2026-12-25', '2026-12-25', '2026-12-23', 'todo']);
  assert.equal(nextTaskOf({ ...task, recurOriginId: 'orig0001' }, { today: '2026-12-18' }).recurOriginId, 'orig0001', '次の回も最初の元を持つ');
  assert.equal(nextTaskOf({ ...task, recur: null }, { today: '2026-12-18' }), null);
  assert.equal(nextTaskOf({ ...task, dueDate: null }, { today: '2026-12-18' }).recurDate, '2026-12-25', '期日が無ければ完了にした日から');
  assert.deepEqual(recurKey(task, '2026-12-25'), { recurOriginId: 'task0001', recurDate: '2026-12-25' });
});

test('予定の回: 繰り返さない予定は 1 回・繰り返しは範囲の回だけ・切り出した回は元から出さない', () => {
  const e = { id: 'ev000001', kind: 'event', startsAt: at('2026-12-01', '14:00'), endsAt: at('2026-12-01', '15:00'), recur: { freq: 'weekly', every: 1, until: null } };
  const o = eventOccurrences(e, '2026-12-14', '2026-12-31', new Set(['2026-12-22']));
  assert.deepEqual(o.map(x => x.date), ['2026-12-15', '2026-12-29']);
  assert.equal(jstTime(o[0].startsAt), '14:00');
  assert.equal(eventOccurrences({ ...e, recur: null }, '2026-12-01', '2026-12-01').length, 1);
  assert.equal(eventOccurrences({ ...e, recur: null }, '2026-12-02', '2026-12-31').length, 0);
});

test('カレンダーの升目: 月（月曜始まり・前後の月で埋める）・週・前と次', () => {
  const m = monthGrid(2026, 12, 1);
  assert.equal(m.from, '2026-11-30');
  assert.equal(m.to, '2027-01-03');
  assert.equal(m.weeks.length, 5);
  assert.equal(m.weeks[0][0].inMonth, false);
  assert.equal(m.weeks[0][1].date, '2026-12-01');
  assert.deepEqual([weekGrid('2026-12-18').from, weekGrid('2026-12-18').to], ['2026-12-14', '2026-12-20']);
  assert.equal(shiftCalendar('month', '2026-12-18', 1), '2027-01-01');
  assert.equal(shiftCalendar('month', '2026-01-05', -1), '2025-12-01');
  assert.equal(shiftCalendar('week', '2026-12-18', -1), '2026-12-11');
});

test('カレンダーに置く物: 期日の日にタスク・予定は時刻つき・日をまたぐ予定はまたいだ日の全部・期日なしは横・取りやめとしまった物は置かない', () => {
  const items = [
    { id: 'a', kind: 'task', status: 'todo', title: 'A', dueDate: '2026-12-18', dueTime: '10:00' },
    { id: 'b', kind: 'task', status: 'todo', title: 'B', dueDate: null },
    { id: 'c', kind: 'task', status: 'done', title: 'C', dueDate: null },
    { id: 'd', kind: 'task', status: 'cancelled', title: 'D', dueDate: '2026-12-18' },
    { id: 'e', kind: 'event', status: 'todo', title: 'E', startsAt: at('2026-12-18', '22:00'), endsAt: at('2026-12-19', '02:00') },
    { id: 'f', kind: 'task', status: 'todo', title: 'F', dueDate: '2026-12-18', archivedAt: '2026-12-01T00:00:00Z' },
  ];
  const { days, undated } = calendarEntries(items, { from: '2026-12-18', to: '2026-12-19' });
  assert.deepEqual(days['2026-12-18'].map(x => [x.item.id, x.time, x.endTime]), [['a', '10:00', null], ['e', '22:00', '24:00']]);
  assert.deepEqual(days['2026-12-19'].map(x => [x.item.id, x.time, x.endTime, x.first]), [['e', '00:00', '02:00', false]]);
  assert.deepEqual(undated.map(x => x.id), ['b']);
});

test('日をまたいで動かす: タスクは期日・予定は始まりと終わりを同じ日数・繰り返しの 1 回は切り出す', () => {
  assert.deepEqual(dropOnDay({ kind: 'task', date: '2026-12-18' }, '2026-12-20'), { kind: 'patch', patch: { dueDate: '2026-12-20' } });
  const ev = { kind: 'event', date: '2026-12-18', startsAt: at('2026-12-18', '14:00'), endsAt: at('2026-12-18', '15:00'), occurrence: null };
  assert.deepEqual(dropOnDay(ev, '2026-12-19').patch, { startsAt: at('2026-12-19', '14:00'), endsAt: at('2026-12-19', '15:00') });
  assert.equal(dropOnDay({ ...ev, occurrence: '2026-12-18' }, '2026-12-19').kind, 'split');
  assert.equal(dropOnDay(ev, '2026-12-18'), null);
});

const T = (id, extra = {}) => ({ id: `it${id}000000`, kind: 'task', status: 'todo', priority: 'medium', projectId: 'proj0001', title: id, labelIds: [], sortKey: 0, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...extra });
test('絞り込み: 形をそろえる・プロジェクト・ラベル・担当（なし・AI）・状態・期日の範囲・言葉', () => {
  assert.deepEqual(normalizeFilter({ projectIds: ['proj0001', 'x'], statuses: ['todo', 'nope'], due: 'week', q: '  見積 ', junk: 1 }), { projectIds: ['proj0001'], statuses: ['todo'], due: 'week', q: '見積' });
  assert.equal(isFiltering({}), false);
  const ctx = { today: '2026-12-18', weekStart: 1 };
  const a = T('a', { dueDate: '2026-12-17', labelIds: ['lab00001'], assigneeUserId: 'u1', title: '見積もりを出す' });
  const b = T('b', { dueDate: null, handoff: { state: 'open' } });
  const c = T('c', { dueDate: '2026-12-20', status: 'done' });
  assert.equal(matches(a, { due: 'overdue' }, ctx), true);
  assert.equal(matches(c, { due: 'week' }, ctx), true);
  assert.equal(matches(c, { due: 'today' }, ctx), false);
  assert.equal(matches(b, { due: 'none' }, ctx), true);
  assert.equal(matches(b, { assignees: ['ai'] }, ctx), true);
  assert.equal(matches(b, { assignees: ['none'] }, ctx), false);
  assert.equal(matches(c, { assignees: ['none'] }, ctx), true);
  assert.equal(matches(a, { labelIds: ['lab00001'] }, ctx), true);
  assert.equal(matches(a, { q: '見積 出す' }, ctx), true);
  assert.equal(matches(a, { q: 'ＡＢＣ' }, ctx), false);
  assert.equal(matches(a, { due: { from: '2026-12-17', to: '2026-12-17' } }, ctx), true);
  assert.deepEqual(applyFilter([a, { ...b, archivedAt: 'x' }], {}, ctx).map(i => i.id), [a.id]);
  assert.deepEqual(applyFilter([a, { ...b, archivedAt: 'x' }], {}, { ...ctx, archived: true }).map(i => i.id), [b.id]);
});

test('並べ替え: 期日（無い物は後ろ）・優先度・作った日・変えた日・手で並べた順。同じ値は読むたびに同じ並び', () => {
  const a = T('a', { dueDate: '2026-12-20', priority: 'low', sortKey: 2, createdAt: '2026-12-02T00:00:00Z' });
  const b = T('b', { dueDate: null, priority: 'high', sortKey: 1, createdAt: '2026-12-03T00:00:00Z' });
  const c = T('c', { dueDate: '2026-12-19', priority: 'medium', sortKey: 3, createdAt: '2026-12-01T00:00:00Z' });
  const ids = (s, d) => sortItems([a, b, c], s, d).map(i => i.title);
  assert.deepEqual(ids('due'), ['c', 'a', 'b']);
  assert.deepEqual(ids('priority'), ['b', 'c', 'a']);
  assert.deepEqual(ids('manual'), ['b', 'a', 'c']);
  assert.deepEqual(ids('created'), ['b', 'a', 'c']);
  assert.deepEqual(ids('nope'), ['b', 'a', 'c'], '知らない並べ替えは手で並べた順');
});

test('絞り込みの選択肢は見える物に付いている物だけ・同じ名前のラベルが 2 人分なら持ち主の名前を添える', () => {
  const labels = [
    { id: 'lab00001', name: '営業', ownerUserId: 'u1' }, { id: 'lab00002', name: '営業', ownerUserId: 'u2' }, { id: 'lab00003', name: '秘密', ownerUserId: 'u1' },
  ];
  const items = [T('a', { labelIds: ['lab00001'], assigneeUserId: 'u2' }), T('b', { labelIds: ['lab00002'] })];
  const f = facets(items, { labels, nameOf: id => ({ u1: 'One', u2: 'Two' })[id] });
  assert.deepEqual(f.labels.map(l => [l.id, l.ownerName]), [['lab00001', 'One'], ['lab00002', 'Two']]);
  assert.ok(!f.labels.some(l => l.name === '秘密'), '見えている物に付いていないラベルは出さない');
  assert.deepEqual(f.assignees, [{ userId: 'u2', name: 'Two', count: 1 }]);
  assert.equal(f.unassigned, 1);
});

test('「今日」: 今日の予定・期日が今日まで（遅れを含む）・進行中・自分の物を 1 枚に（1 件は 1 つの組だけ）', () => {
  const now = Date.parse('2026-12-18T01:00:00Z');
  const own = new Set(['proj0001']);
  const items = [
    T('late', { dueDate: '2026-12-10' }), T('today', { dueDate: '2026-12-18', status: 'doing' }), T('doing', { status: 'doing' }),
    T('mine', { dueDate: '2026-12-30' }), T('other', { assigneeUserId: 'u2' }), T('done', { status: 'done', dueDate: '2026-12-18' }),
    { id: 'ev000001', kind: 'event', status: 'todo', projectId: 'proj0001', title: 'mtg', startsAt: at('2026-12-18', '14:00'), endsAt: at('2026-12-18', '15:00') },
    T('shared', { projectId: 'proj0002' }),
  ];
  const g = todayGroups(items, { now, userId: 'u1', ownProjectIds: own });
  assert.equal(g.today, '2026-12-18');
  assert.deepEqual(g.events.map(e => e.item.title), ['mtg']);
  assert.deepEqual(g.due.map(i => i.title), ['late', 'today']);
  assert.deepEqual(g.doing.map(i => i.title), ['doing']);
  assert.deepEqual(g.mine.map(i => i.title), ['mine']);
  assert.equal(g.count, 5);
});

test('画面の URL: 見え方と範囲と絞り込みが入り、読み戻すと同じ・知らない値は既定に戻る', () => {
  const s = { view: 'calendar', scope: 'p:proj0001', cal: 'week', date: '2026-12-18', sort: 'due', dir: 'desc', filter: { statuses: ['todo'] }, item: 'it0000001' };
  assert.deepEqual(decodeView(encodeView(s)), s);
  assert.deepEqual(decodeView('view=x&scope=../../etc&f=%7Bbad'), { view: 'list', scope: 'today', cal: 'month', date: null, sort: 'manual', dir: 'asc', filter: {}, item: null });
  assert.equal(encodeView({ view: 'list', scope: 'today' }), '');
});

test('書き出し（CSV）: 式として読まれる頭の字を止める・囲む・BOM・ページを 1 つに', () => {
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  assert.equal(csvCell(null), '');
  const rows = exportRows([T('a', { title: 'A', dueDate: '2026-12-18', labelIds: ['l1'], assigneeUserId: 'u1' })], { projectName: () => 'P', nameOf: () => 'One', labelOf: () => 'L', pathOf: () => ['Top'], progressOf: () => ({ bar: true, done: 1, total: 2, percent: 50 }) });
  assert.deepEqual([rows[0].project, rows[0].path, rows[0].assignee, rows[0].labels, rows[0].progress], ['P', 'Top', 'One', 'L', '1/2 (50%)']);
  const csv = toCsv(rows, { columns: ['title', 'dueDate'], headers: { title: '題' } });
  assert.equal(csv, '﻿題,dueDate\r\nA,2026-12-18\r\n');
  assert.deepEqual(mergePages([{ items: [{ id: 'a' }, { id: 'b' }] }, { items: [{ id: 'b' }, { id: 'c' }] }]).map(i => i.id), ['a', 'b', 'c']);
});

test('二重にならない鍵: 同じ人・同じ操作は同じ id・別の人は別の id', () => {
  const h = s => createHash('sha256').update(s).digest('hex');
  assert.equal(rowId(h, 'u1', 'op000001', 0), rowId(h, 'u1', 'op000001', 0));
  assert.notEqual(rowId(h, 'u1', 'op000001', 0), rowId(h, 'u2', 'op000001', 0));
  assert.notEqual(rowId(h, 'u1', 'op000001', 0), rowId(h, 'u1', 'op000001', 1));
  assert.match(rowId(h, 'u1', 'op000001', 0), /^[0-9a-f]{32}$/);
  assert.equal(idSeed('u1', 'op', 2, 'comment'), 'tasks|comment|u1|op|2');
  assert.throws(() => idFromHash('xyz'));
  assert.equal(inboxSeed('u1'), 'tasks|inbox|u1');
  assert.equal(isOpId('short'), false);
  assert.equal(isOpId('op_0000-01'), true);
});

const E = (seq, extra) => ({ id: `ev${seq}`, seq, opId: `op${seq}`, projectId: 'p', itemId: 'i1', actorUserId: 'u1', action: 'edit', oldValue: { title: `t${seq - 1}` }, newValue: { title: `t${seq}` }, undoneAt: null, ...extra });
test('取り消し: 自分の直前の操作を 1 つ戻す・まとめた 1 回は 1 つ・後からほかの人が変えていたら戻さない・戻せない種類', () => {
  const r = undoPlan([E(1), E(2)], { userId: 'u1' });
  assert.deepEqual([r.ok, r.opId, r.steps], [true, 'op2', [{ itemId: 'i1', patch: { title: 't1' } }]]);
  const bulk = undoPlan([E(1, { opId: 'b' }), E(2, { opId: 'b', itemId: 'i2', action: 'status', oldValue: { status: 'todo' } }), E(3, { opId: 'b', itemId: 'i3', action: 'add' })], { userId: 'u1' });
  assert.deepEqual(bulk.steps.map(s => s.itemId), ['i3', 'i2', 'i1']);
  assert.deepEqual(bulk.steps[0], { itemId: 'i3', archive: true });
  assert.equal(undoPlan([E(1), E(2, { actorUserId: 'u2' })], { userId: 'u1' }).code, 'changed_by_other');
  assert.equal(undoPlan([E(1, { action: 'comment' })], { userId: 'u1' }).code, 'not_undoable');
  assert.equal(undoPlan([E(1, { undoneAt: 'x' })], { userId: 'u1' }).code, 'nothing_to_undo');
  assert.equal(undoPlan([E(1, { action: 'undo' })], { userId: 'u1' }).code, 'nothing_to_undo');
  assert.deepEqual(lastOpOf([E(1), E(2, { opId: 'op1', itemId: 'i2' })], { userId: 'u1' }), { opId: 'op1', action: 'edit', count: 2, undoable: true });
  assert.deepEqual(diffOf({ title: 'a', note: 'x' }, { title: 'b', note: 'x' }), { oldValue: { title: 'a' }, newValue: { title: 'b' } });
  assert.equal(diffOf({ title: 'a' }, { title: 'a' }), null);
  assert.equal(HISTORY.share_add.undo, false);
});

test('値の形: タスクと予定の入力・繰り返し・名前と色・URL', () => {
  assert.equal(checkItemInput({}, { create: true }).field, 'title');
  assert.deepEqual(checkItemInput({ title: ' a ', dueDate: '2026-12-18', dueTime: '10:00', junk: 1 }, { create: true }).value, { title: 'a', dueDate: '2026-12-18', dueTime: '10:00' });
  assert.equal(checkItemInput({ dueTime: '10:00', dueDate: null }).field, 'dueTime');
  assert.equal(checkItemInput({ startsAt: 'x' }).field, 'startsAt', 'タスクに予定の欄');
  assert.equal(checkItemInput({ title: 'e' }, { kind: 'event', create: true }).field, 'startsAt');
  assert.equal(checkItemInput({ title: 'e', startsAt: '2026-12-18T05:00:00Z', endsAt: '2026-12-18T04:00:00Z' }, { kind: 'event', create: true }).field, 'endsAt');
  assert.equal(checkItemInput({ status: 'doing' }, { kind: 'event' }).field, 'status', '予定は取りやめだけ');
  assert.equal(checkItemInput({ assigneeUserId: 'u1' }, { kind: 'event' }).field, 'assigneeUserId');
  assert.equal(checkItemInput({ title: 'x'.repeat(301) }, { create: true }).field, 'title');
  assert.deepEqual(checkRecur({ freq: 'monthly' }).value, { freq: 'monthly', every: 1, until: null });
  assert.equal(checkRecur({ freq: 'yearly' }).ok, false);
  assert.equal(checkNameColor({ name: 'P', color: 'red' }, { create: true }).field, 'color');
  assert.equal(isHttpUrl('javascript:alert(1)'), false);
  assert.equal(isHttpUrl('https://example.com/a'), true);
});

test('添付: 1 つ 10MB・1 人 1GB・70 万 byte ずつの切れ（最後だけ短い）', () => {
  assert.equal(LIMITS.chunkBytes, 700000);
  assert.equal(chunkCount(LIMITS.fileMaxBytes), 15);
  assert.deepEqual(checkFile({ size: 1500000, usedBytes: 0 }), { ok: true, chunks: 3 });
  assert.equal(checkFile({ size: LIMITS.fileMaxBytes + 1, usedBytes: 0 }).code, 'file_too_large');
  assert.equal(checkFile({ size: 10, usedBytes: LIMITS.userQuotaBytes - 5 }).code, 'quota_exceeded');
  assert.equal(checkChunk({ size: 1500000, seq: 2, bytes: 100000 }).ok, true);
  assert.equal(checkChunk({ size: 1500000, seq: 1, bytes: 100000 }).ok, false);
  assert.equal(checkChunk({ size: 1500000, seq: 3, bytes: 1 }).ok, false);
  assert.ok(Math.ceil(LIMITS.chunkBytes / 3) * 4 < 1024 * 1024, 'base64 にした 1 切れが本体の 1 回 1MB に収まる');
});
