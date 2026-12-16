// アプリの予定とタスク（apps/mobile/src/tasks/logic.ts・notify の画面の口・fake の見本）。mock docs/mocks/tasks-app.html。
// (1) plugin の文書は信じない: 形の違う所は捨て、完了率は文書の数をそのまま出す（端末は数え直さない）
// (2) 語: 期日（今日・遅れ）・予定の時刻・完了率・公開の印・今日の 1 枚
// (3) リスト（木と開く・閉じる）・カンバン（予定と取りやめを出さない）・カレンダー（月の升目・繰り返しの回）
// (4) 送りました → 結果で消す・断られた理由を行に出す
// (5) 通知 API の答えの形（{ screens: [{ pluginKey, body, version }] }）と読むだけの文書の口・fake の見本の往復
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMain, parseProject, dueText, eventWhen, progressText, leafText, parentDoneText, shareText, todaySummary, todaySections, treeRows, kanbanColumns, monthGrid,
  dayEntries, dayDots, overlay, settle, reasonText, statusChoices, dueChoices, jstIso, shiftEvent, draftFor, parentPath, projectGroups, countsLine, historyLine, TASKS_PLUGIN_KEY,
} from '../apps/mobile/src/tasks/logic.ts';
import { createHttpClient, screensPageOf } from '../apps/mobile/src/notify/http.ts';
import { createFakeClient } from '../apps/mobile/src/notify/fake.ts';

const item = (o = {}) => ({ id: 'i1', projectId: 'p1', parentId: null, kind: 'task', title: 'T', note: '', status: 'todo', priority: 'medium', startDate: null, dueDate: null, dueTime: null, startsAt: null, endsAt: null, allDay: false, location: '', assigneeUserId: null, assigneeName: null, recur: null, labelIds: [], sortKey: 0, completedAt: null, updatedAt: '2026-12-10T00:00:00.000Z', archived: false, handoff: null, reminder: null, progress: null, role: 'owner', assignee: false, can: { status: true, edit: true, comment: true, archive: true, labels: true, assign: true, add: true }, ...o });
const prog = (done, total, leafDone = done, leafTotal = total) => ({ done, total, percent: Math.round((done / total) * 100), leafDone, leafTotal, leafPercent: Math.round((leafDone / leafTotal) * 100), bar: total > 0, parentDoneOpen: 0, askComplete: false });

test('(1) 主の文書: 種類の違う文書・形の違う行は捨てる。can は true の物だけ', () => {
  assert.equal(parseMain(null), null);
  assert.equal(parseMain({ kind: 'other', me: { userId: 'u' } }), null);
  const m = parseMain({ kind: 'aioffice.tasks', me: { userId: 'u1', name: 'U' }, today: { date: '2026-12-18', due: [item({ can: { status: 'yes', edit: true } }), { id: 1 }, null] }, projects: [{ id: 'p1', docId: 'p-p1', name: 'P', counts: { tasks: 3 } }, { id: 'p2' }], results: [{ clientActionId: 'c1', ok: false, reason: 'forbidden:view_only' }] });
  assert.equal(m.today.due.length, 1);
  assert.equal(m.today.due[0].can.status, false);
  assert.equal(m.today.due[0].can.edit, true);
  assert.deepEqual(m.projects.map(p => p.id), ['p1']);
  assert.equal(m.projects[0].counts.tasks, 3);
  assert.equal(m.results[0].reason, 'forbidden:view_only');
  const d = parseProject({ projectId: 'p1', items: [item(), item({ kind: 'event', id: 'e1', status: 'done' })], labels: [{ id: 'l1', name: 'L' }, { name: 'no id' }] });
  assert.equal(d.items[1].status, undefined, 'an event has no status');
  assert.equal(d.items[1].cancelled, false);
  assert.equal(d.labels.length, 1);
});

test('(2) 期日の語: 今日・遅れ（日数）・先・完了。遅れと今日は語でも出す', () => {
  const today = '2026-12-17';
  assert.deepEqual(dueText(item({ dueDate: '2026-12-17' }), today), { text: '期日 今日', tone: 'today' });
  assert.deepEqual(dueText(item({ dueDate: '2026-12-16', status: 'doing' }), today), { text: '期日 12/16（水）・1 日遅れ', tone: 'late' });
  assert.deepEqual(dueText(item({ dueDate: '2026-12-24' }), today), { text: '期日 12/24（木）', tone: null });
  assert.deepEqual(dueText(item({ dueDate: '2026-12-05', status: 'done' }), today), { text: '12/5（土）', tone: null });
  assert.equal(dueText(item({ kind: 'event' }), today), null);
});

test('(2) 予定の時刻（日本時間）・終日・日付つき', () => {
  assert.equal(eventWhen({ startsAt: '2026-12-17T01:00:00.000Z', endsAt: '2026-12-17T02:00:00.000Z', allDay: false }), '10:00〜11:00');
  assert.equal(eventWhen({ startsAt: '2026-12-18T05:00:00.000Z', endsAt: '2026-12-18T06:00:00.000Z', allDay: false }, true), '12/18（金） 14:00〜15:00');
  assert.equal(eventWhen({ startsAt: '2026-12-22T15:00:00.000Z', endsAt: null, allDay: true }, true), '12/23（水） 終日');
  assert.equal(jstIso('2026-12-21', '14:00'), '2026-12-21T05:00:00.000Z');
});

test('(1)(2) 完了率は文書の数をそのまま出す（仕様 2 の 10 の例 い・え・お）', () => {
  assert.equal(progressText(prog(2, 5, 3, 6)), '完了 2 / 5（40%）');
  assert.equal(leafText(prog(2, 5, 3, 6)), '孫まで数えると 3 / 6（50%）');
  assert.equal(leafText(prog(2, 5)), null, '孫が無ければ同じ数なので出さない');
  assert.equal(parentDoneText({ ...prog(1, 3), parentDoneOpen: 2 }), '親は完了・子が 2 つ残っています');
  assert.equal(progressText({ ...prog(0, 0), bar: false, total: 0 }), null, '子が 0 の時は棒を出さない');
});

test('(2) 公開の印は語で出す・プロジェクトの並びは 自分の物・公開された物・受け皿', () => {
  const p = (o = {}) => ({ id: 'p', name: 'P', color: '', ownerUserId: 'me', ownerName: 'わたし', role: 'owner', isInbox: false, audience: [], progress: null, counts: { tasks: 0, events: 0, dueToday: 0, late: 0, cancelled: 0, handoff: 0, mine: 0 }, docId: 'p-p', trimmed: false, ...o });
  assert.equal(shareText(p(), 'me'), '本人だけ');
  assert.equal(shareText(p({ audience: [{ userId: 'me', name: 'わたし', role: 'owner' }, { userId: 'b', name: '相手', role: 'edit' }] }), 'me'), '公開中: 相手さん・編集もできる');
  assert.equal(shareText(p({ ownerUserId: 'b', ownerName: '相手', role: 'view' }), 'me'), '相手さんの物・見るだけ');
  assert.equal(shareText(p({ isInbox: true }), 'me'), '本人だけ・公開できない');
  const g = projectGroups([p({ id: 'a' }), p({ id: 'b', ownerUserId: 'x' }), p({ id: 'c', isInbox: true })], 'me');
  assert.deepEqual([g.own.map(x => x.id), g.shared.map(x => x.id), g.inbox.map(x => x.id)], [['a'], ['b'], ['c']]);
  assert.equal(countsLine({ tasks: 10, events: 2, dueToday: 1, late: 0, cancelled: 1, handoff: 0, mine: 0 }), 'タスク 10・予定 2・今日が期日 1・取りやめ 1（数えない）');
});

test('(2) 今日の 1 枚: 予定（時刻）・期日が今日・遅れ・進行中。並びは 予定 → 遅れ → 今日 → 進行中', () => {
  const t = { date: '2026-12-17', events: [item({ id: 'e1', kind: 'event', startsAt: '2026-12-17T01:00:00.000Z' })], due: [item({ id: 'a', dueDate: '2026-12-16' }), item({ id: 'b', dueDate: '2026-12-17' }), item({ id: 'c', dueDate: '2026-12-17' })], doing: [item({ id: 'd', status: 'doing' })], mine: [], askComplete: [] };
  assert.deepEqual(todaySummary(t), { head: '今日 タスク 4 件・予定 1 件', line: '予定 1（10:00）・期日が今日 2・遅れ 1・進行中 1（自分が担当の物）' });
  assert.deepEqual(todaySections(t).map(s => [s.key, s.items.length]), [['events', 1], ['late', 1], ['today', 2], ['doing', 1]]);
});

test('(3) リスト: 並びは PC の順・閉じた物の子は出さない・しまった物は出さない', () => {
  const items = [item({ id: 'r1', sortKey: 2 }), item({ id: 'r0', sortKey: 1 }), item({ id: 'c1', parentId: 'r1' }), item({ id: 'g1', parentId: 'c1' }), item({ id: 'x', archived: true })];
  assert.deepEqual(treeRows(items, new Set()).map(r => [r.item.id, r.depth]), [['r0', 0], ['r1', 0], ['c1', 1], ['g1', 2]]);
  assert.deepEqual(treeRows(items, new Set(['c1'])).map(r => r.item.id), ['r0', 'r1', 'c1']);
  assert.equal(treeRows(items, new Set(['c1'])).find(r => r.item.id === 'c1').open, false);
  assert.equal(parentPath(items, items[3], 'P'), 'T › T');
  assert.equal(parentPath(items, items[0], 'P'), 'P');
});

test('(3) カンバン: 状態の 4 列。予定・取りやめ・しまった物は出さない', () => {
  const cols = kanbanColumns([item({ id: 'a' }), item({ id: 'b', status: 'doing' }), item({ id: 'c', status: 'cancelled' }), item({ id: 'd', kind: 'event' }), item({ id: 'e', status: 'done', archived: true }), item({ id: 'f', status: 'waiting' })]);
  assert.deepEqual(cols.map(c => [c.label, c.items.map(i => i.id)]), [['未着手', ['a']], ['進行中', ['b']], ['待ち', ['f']], ['完了', []]]);
});

test('(3) カレンダー: 月の升目（日曜始まり）・その日の予定（繰り返しの回）を先にタスクを後に・点', () => {
  const g = monthGrid({ y: 2026, m: 12 });
  assert.deepEqual(g[0], [null, null, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
  assert.equal(g.flat().filter(Boolean).length, 31);
  const weekly = item({ id: 'w', kind: 'event', recur: { freq: 'weekly' }, startsAt: '2026-12-07T00:00:00.000Z', occ: [{ date: '2026-12-14', startsAt: '2026-12-14T00:00:00.000Z', endsAt: null }] });
  const es = dayEntries([item({ id: 't', dueDate: '2026-12-14' }), weekly, item({ id: 'x', dueDate: '2026-12-14', status: 'cancelled' })], '2026-12-14');
  assert.deepEqual(es.map(e => e.item.id), ['w', 't']);
  assert.equal(dayEntries([weekly], '2026-12-07').length, 0, 'a recurring event shows only its counted occurrences');
  assert.deepEqual(dayDots(es, '2026-12-17', '2026-12-14'), ['e', 'l']);
});

test('(4) 送りました: 先に重ねて見せ、結果が来たら外す。断られた物は理由を行に出す', () => {
  const now = Date.parse('2026-12-18T00:00:00.000Z');
  const pend = [{ clientActionId: 'c1', itemId: 'i1', patch: { status: 'done' }, at: now }, { clientActionId: 'c2', itemId: 'i2', patch: { dueDate: '2026-12-20' }, at: now }, { clientActionId: 'c3', itemId: 'i3', patch: {}, at: now - 11 * 60000 }];
  const shown = overlay([item({ id: 'i1' }), item({ id: 'i9' })], pend);
  assert.equal(shown[0].status, 'done');
  assert.equal(shown[0].sent, true);
  assert.equal(shown[1].sent, undefined);
  const r = settle(pend, [{ clientActionId: 'c1', ok: true, reason: null, at: '' }, { clientActionId: 'c2', ok: false, reason: 'changed_by_other:相手', at: '' }], now);
  assert.deepEqual(r.pending, [], 'c1 ok, c2 refused, c3 too old');
  assert.deepEqual(r.denied.map(d => [d.itemId, d.message]), [['i2', '変えられませんでした: 相手さんが先に変えたため。今の中身に戻しました']]);
  assert.equal(reasonText('forbidden:view_only_not_assignee'), '変えられませんでした: 見るだけで、担当でもないため。元に戻しました');
  assert.match(reasonText('not_found:not found'), /見えなくなったため/);
});

test('(2) 板の選択肢・下書き・予定の日を動かす・履歴の 1 行', () => {
  assert.deepEqual(statusChoices(item({ status: 'doing' })).map(o => [o.label, o.current]), [['未着手', false], ['進行中', true], ['待ち', false], ['完了', false], ['取りやめ', false]]);
  assert.deepEqual(statusChoices(item({ kind: 'event' })), []);
  assert.deepEqual(dueChoices('2026-12-17').map(d => d.date), ['2026-12-17', '2026-12-18', '2026-12-24', null]);
  assert.equal(draftFor('印刷物を作る'), '「印刷物を作る」について: ');
  assert.equal(draftFor('印刷物を作る', '子に分けて'), '「印刷物を作る」を子に分けて: ');
  assert.deepEqual(shiftEvent(item({ kind: 'event', startsAt: '2026-12-17T01:00:00.000Z', endsAt: '2026-12-17T02:00:00.000Z' }), '2026-12-19'), { startsAt: '2026-12-19T01:00:00.000Z', endsAt: '2026-12-19T02:00:00.000Z' });
  assert.equal(historyLine({ by: 'A', at: null, action: 'status', via: 'screen', oldValue: { status: 'todo' }, newValue: { status: 'doing' } }), 'A が 状態 を 未着手 → 進行中 に変えた');
  assert.equal(historyLine({ by: 'A', at: null, action: 'add', via: 'secretary', oldValue: null, newValue: { title: 'x' } }), '秘書（A） が登録した');
});

// ---- (5) 口 ----
const BASE = 'https://notify.example.test';
const mem = (t = null) => ({ t, async get() { return this.t; }, async set(v) { this.t = v; }, async clear() { this.t = null; } });
function setup(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => { const u = new URL(url); const key = `${init.method} ${u.pathname}`; calls.push(key); const r = routes[key] ?? { status: 404, body: {} }; return { status: r.status, json: async () => r.body }; };
  return { client: createHttpClient({ baseUrl: BASE, store: mem('TOK'), fetch, openAuth: async () => null }), calls };
}
test('(5) 画面の一覧は通知 API の今の形 { screens: [{ pluginKey, body, version: 数 }] } を読む（前の形も読む）', async () => {
  const { client } = setup({ 'GET /api/v1/app/bindings/b1/screens': { status: 200, body: { screens: [{ pluginKey: TASKS_PLUGIN_KEY, body: { kind: 'aioffice.tasks' }, version: 3, at: 't' }, { pluginKey: '', body: {}, version: 1 }] } } });
  assert.deepEqual(await client.listScreens('b1'), { docs: [{ pluginKey: TASKS_PLUGIN_KEY, version: '3', doc: { kind: 'aioffice.tasks' } }], at: '' });
  assert.deepEqual(screensPageOf(200, { docs: [{ pluginKey: 'a', version: 'h', doc: 1 }], at: 'x' }), { docs: [{ pluginKey: 'a', version: 'h', doc: 1 }], at: 'x' });
  assert.throws(() => screensPageOf(500, {}));
});
test('(5) 読むだけの文書の口: 無ければ null・ほかの失敗は例外', async () => {
  const ok = setup({ 'GET /api/v1/app/bindings/b1/screens/aioffice.tasks/docs/p-proj1': { status: 200, body: { body: { projectId: 'proj1', items: [] }, version: 2, at: 't' } } });
  assert.deepEqual(await ok.client.screenDoc('b1', TASKS_PLUGIN_KEY, 'p-proj1'), { body: { projectId: 'proj1', items: [] }, version: '2', at: 't' });
  assert.equal(await setup({}).client.screenDoc('b1', TASKS_PLUGIN_KEY, 'p-x'), null);
  await assert.rejects(setup({ 'GET /api/v1/app/bindings/b1/screens/aioffice.tasks/docs/p-x': { status: 500, body: {} } }).client.screenDoc('b1', TASKS_PLUGIN_KEY, 'p-x'));
});
test('(5) fake の見本: 押した操作は受けるだけ（202）で、次の主の文書の結果に出る。見るだけで担当でない物は断られる', async () => {
  const f = createFakeClient();
  const page = await f.listScreens('o1');
  const main = parseMain(page.docs.find(d => d.pluginKey === TASKS_PLUGIN_KEY).doc);
  assert.ok(main.projects.length >= 3);
  const doc = parseProject((await f.screenDoc('o1', TASKS_PLUGIN_KEY, 'p-projHire01')).body);
  assert.ok(doc.items.length >= 2);
  const r1 = await f.screenAction('o1', TASKS_PLUGIN_KEY, { screen: 'tasks', actionId: 'patch', params: { itemId: 'itemHire02' }, input: { status: 'done' }, docVersion: '1', clientActionId: 'c-1' });
  assert.deepEqual(r1, { ok: true, applied: false });
  await f.screenAction('o1', TASKS_PLUGIN_KEY, { screen: 'tasks', actionId: 'patch', params: { itemId: 'itemHire01' }, input: { status: 'doing' }, docVersion: '1', clientActionId: 'c-2' });
  const after = parseMain((await f.listScreens('o1')).docs.find(d => d.pluginKey === TASKS_PLUGIN_KEY).doc);
  assert.deepEqual(after.results.map(r => [r.clientActionId, r.ok, r.reason]), [['c-1', false, 'forbidden:view_only_not_assignee'], ['c-2', true, null]]);
});

test('(6) 文言は mock（docs/mocks/tasks-app.html）のとおり: 会社のタスクボードの行の注記と、予定とタスクの 1 行', async () => {
  const { readFileSync, existsSync } = await import('node:fs');
  const here = new URL('.', import.meta.url);
  const read = rel => readFileSync(new URL(rel, here), 'utf8');
  // 「件」は使わない（持ち主の裁定 2026-11-25・no-ken-word.test.mjs）。mock も同じ文に揃えてある
  const boardNote = 'AI の担当が進めている仕事。今までの「ボード」と同じ画面';
  const tasksHint = '人の予定と仕事。AI の担当が進める仕事は「会社」のタブの「会社のタスクボード」。';
  assert.ok(read('../apps/mobile/src/screens/Company.tsx').includes(`note="${boardNote}"`), 'Company.tsx の会社のタスクボードの注記');
  assert.ok(read('../apps/mobile/src/screens/Tasks.tsx').includes(`>${tasksHint}<`), 'Tasks.tsx の題の下の 1 行');
  // mock は public/ の外（一つ上の docs/mocks）。公開用の repo には無いので、mock がある所で流す時だけ mock の文とも照らす
  const mock = new URL('../../docs/mocks/tasks-app.html', here);
  if (existsSync(mock)) {
    const html = readFileSync(mock, 'utf8');
    assert.ok(html.includes(`<small>${boardNote}</small>`), 'mock の ② の行');
    assert.ok(html.includes(`>${tasksHint}</div>`), 'mock の ① の注記');
  }
});
