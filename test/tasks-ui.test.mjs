// 予定とタスク: PC の画面の計算（src/ui/view-lib.mjs）と、画面の文言・書き方の決まり。
// 完了率は仕様 2 の 10 の例の表（完了 2 / 5（40%）・完了 1 / 2（50%））をそのまま入力にする
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fill, readView, viewSearch, projectIdOf, scopeKind, scopeForView, settleScope, railGroups, shareMark, writable, moveTargets, rateParts, listModel, shownIds,
  kanbanModel, kanbanDrop, reorderPatch, calendarFrame, calendarDrop, undatedDrop, entryTone, dueState, shortDate, eventTimes, eventSpan, localOf, isoOfLocal, todayCount,
  errorKey, needsConfirm, cannotSee, inProgress, bulkSummary, selectedRoots, movePreview, undoKey, exportCsv, newOpId, quickAdd, setFilterValue, filterValue, filterCount,
  PERMISSIONS, CSV_COLUMNS,
} from '../plugins/tasks/src/ui/view-lib.mjs';
import { createTasksApi, toChunks } from '../plugins/tasks/src/ui/api.mjs';
import { DICT } from '../plugins/office/src/i18n.mjs';
import { HISTORY } from '../plugins/tasks/src/lib/history.mjs';
import { STATUSES, PRIORITIES, RECUR_FREQS } from '../plugins/tasks/src/lib/shape.mjs';
import { DUE_PRESETS, SORTS } from '../plugins/tasks/src/lib/filter.mjs';
import { WORDS, ANY_CASE } from './company-words.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(HERE, '../plugins/tasks/src/ui');
const UI_FILES = [...readdirSync(UI).map(n => path.join(UI, n)), path.join(HERE, '../plugins/tasks/src/ui.mjs')];

let n = 0;
const P = 'proj0001'; const Q = 'proj0002';
const it = (status, extra = {}) => ({ id: `item${String(n++).padStart(6, '0')}`, projectId: P, parentId: null, kind: 'task', status, priority: 'medium', sortKey: n, archivedAt: null, labelIds: [], title: `t${n}`, ...extra });

test('リストの木: 例 い（子 5・その 1 つに孫 2）→ 親は 完了 2 / 5（40%）・その子は 完了 1 / 2（50%）。口の progress が無くても同じ関数で数える', () => {
  const root = it('doing', { title: 'root' });
  const kids = ['done', 'done', 'todo', 'todo', 'doing'].map(s => it(s, { parentId: root.id }));
  const grand = ['done', 'todo'].map(s => it(s, { parentId: kids[2].id }));
  const [g] = listModel([root, ...kids, ...grand], { projectIds: [P], today: '2026-12-17' });
  const row = id => g.rows.find(r => r.item.id === id);
  const a = rateParts(row(root.id).progress); const b = rateParts(row(kids[2].id).progress);
  assert.equal(fill(DICT.ja.tasks_rate, a), '完了 2 / 5（40%）');
  assert.equal(fill(DICT.ja.tasks_rate, b), '完了 1 / 2（50%）');
  assert.deepEqual([a.lm, a.ln, a.lpct], [3, 6, 50]);
  assert.equal(g.rows.length, 8);
  assert.deepEqual(g.rows.map(r => r.depth).slice(0, 5), [1, 2, 2, 2, 3]);
});

test('リスト: 口が返した progress をそのまま出す（画面で数え直さない）・閉じた行の下は出さない・絞り込みは当たった物と親だけ（完了率は変わらない）', () => {
  const root = it('todo', { progress: { done: 9, total: 9, percent: 100, leafDone: 9, leafTotal: 9, leafPercent: 100, bar: true, parentDoneOpen: 0, askComplete: true } });
  const k1 = it('todo', { parentId: root.id, title: 'needle here' }); const k2 = it('done', { parentId: root.id });
  const [g] = listModel([root, k1, k2], { projectIds: [P] });
  assert.equal(g.rows[0].progress.done, 9);
  const [c] = listModel([root, k1, k2], { projectIds: [P], collapsed: new Set([root.id]) });
  assert.equal(c.rows.length, 1);
  const [f] = listModel([root, k1, k2], { projectIds: [P], filter: { q: 'needle' } });
  assert.deepEqual(f.rows.map(r => [r.item.id, r.dim]), [[root.id, true], [k1.id, false]]);
  const [d] = listModel([root, k1, k2], { projectIds: [P], foldDone: true });
  assert.equal(d.rows.find(r => r.item.id === root.id).foldedDone, 1);
  assert.deepEqual(shownIds([g]), [root.id, k1.id, k2.id]);
});

test('リスト: 並べ替えは各段の中で効く（期日の近い順）', () => {
  const a = it('todo', { dueDate: '2026-12-30' }); const b = it('todo', { dueDate: '2026-12-01' });
  const [g] = listModel([a, b], { projectIds: [P], sort: 'due' });
  assert.deepEqual(g.rows.map(r => r.item.id), [b.id, a.id]);
});

test('カンバン: 列は 未着手・進行中・待ち・完了。予定と取りやめは出さない。札を動かした時の変更', () => {
  const items = [it('todo'), it('doing'), it('waiting'), it('done'), it('cancelled'), it('todo', { kind: 'event', startsAt: '2026-12-17T01:00:00Z' })];
  const cols = kanbanModel(items, {});
  assert.deepEqual(Object.keys(cols), ['todo', 'doing', 'waiting', 'done']);
  assert.deepEqual(Object.values(cols).map(c => c.length), [1, 1, 1, 1]);
  assert.deepEqual(kanbanDrop(items[0], 'done'), { status: 'done' });
  assert.equal(kanbanDrop(items[0], 'todo'), null);
  assert.equal(kanbanDrop(items[5], 'done'), null);
  assert.equal(kanbanDrop(items[0], 'cancelled'), null);
});

test('カレンダー: 月は月曜始まりで前後の月の日で週を埋める（42 日以内）・週は 7 日・日へ動かす', () => {
  const m = calendarFrame('month', '2026-12-17');
  assert.equal(m.from, '2026-11-30'); assert.equal(m.to, '2027-01-03');
  assert.ok(m.weeks.length >= 4 && m.weeks.length <= 6);
  assert.equal(m.weeks[0][0].inMonth, false); assert.equal(m.weeks[0][1].inMonth, true);
  const w = calendarFrame('week', '2026-12-17');
  assert.deepEqual([w.from, w.to, w.weeks[0].length], ['2026-12-14', '2026-12-20', 7]);
  const task = it('todo', { dueDate: '2026-12-17' });
  assert.deepEqual(calendarDrop({ item: task, kind: 'task', date: '2026-12-17' }, '2026-12-20'), { kind: 'patch', patch: { dueDate: '2026-12-20' } });
  const ev = { item: {}, kind: 'event', date: '2026-12-17', startsAt: '2026-12-17T05:00:00.000Z', endsAt: '2026-12-17T06:00:00.000Z', occurrence: '2026-12-17' };
  const d = calendarDrop(ev, '2026-12-18');
  assert.equal(d.kind, 'split'); assert.equal(d.patch.startsAt, '2026-12-18T05:00:00.000Z');
  assert.deepEqual(undatedDrop(task, '2026-12-01'), { dueDate: '2026-12-01' });
  assert.equal(entryTone({ kind: 'task', date: '2026-12-01', item: { status: 'todo' } }, '2026-12-17'), 'late');
  assert.equal(entryTone({ kind: 'event', date: '2026-12-01', item: {} }, '2026-12-17'), 'event');
});

test('期日の見え方・日付の短い形・予定の時刻と入力', () => {
  assert.equal(dueState(it('todo', { dueDate: '2026-12-16' }), '2026-12-17'), 'late');
  assert.equal(dueState(it('done', { dueDate: '2026-12-16' }), '2026-12-17'), 'plain');
  assert.equal(dueState(it('todo', { dueDate: '2026-12-17' }), '2026-12-17'), 'today');
  assert.equal(dueState(it('todo'), '2026-12-17'), 'none');
  assert.equal(shortDate('2026-12-17', DICT.ja.tasks_weekdays.split(',')), '12/17 (木)');
  assert.equal(eventTimes({ startsAt: '2026-12-17T05:00:00Z', endsAt: '2026-12-17T06:00:00Z' }), '14:00–15:00');
  assert.equal(eventTimes({ allDay: true }), null);
  assert.deepEqual(eventSpan({ date: '2026-12-17', from: '14:00', to: '15:00' }), { startsAt: '2026-12-17T05:00:00.000Z', endsAt: '2026-12-17T06:00:00.000Z', allDay: false });
  assert.equal(eventSpan({ date: '2026-12-17', allDay: true }).allDay, true);
  assert.equal(localOf('2026-12-17T06:00:00Z'), '2026-12-17T15:00');
  assert.equal(isoOfLocal('2026-12-17T15:00'), '2026-12-17T06:00:00.000Z');
  assert.equal(isoOfLocal('nope'), null);
});

test('URL: 見え方・範囲・絞り込み・開いている物を入れて戻す（再読み込みと戻るで保つ）', () => {
  const s = { view: 'kanban', scope: `p:${P}`, cal: 'month', date: null, sort: 'due', dir: 'asc', filter: { labelIds: ['label001'], q: 'x' }, item: 'item000001' };
  const back = readView(viewSearch(s));
  assert.deepEqual([back.view, back.scope, back.sort, back.item, back.filter.q, back.filter.labelIds[0]], ['kanban', `p:${P}`, 'due', 'item000001', 'x', 'label001']);
  assert.equal(viewSearch({ view: 'list', scope: 'today', filter: {} }), '');
  assert.equal(readView('').scope, 'today');
  assert.equal(projectIdOf(`p:${P}`), P); assert.equal(projectIdOf('all'), null);
  assert.equal(scopeKind('archived'), 'archived'); assert.equal(scopeKind(`p:${P}`), 'project');
  assert.equal(scopeForView('today'), 'all'); assert.equal(scopeForView(`p:${P}`), `p:${P}`);
  assert.equal(settleScope(`p:${Q}`, [{ id: P }]), 'today');
  assert.equal(settleScope(`p:${P}`, [{ id: P }]), `p:${P}`);
});

test('絞り込みの部品と URL の値', () => {
  let f = setFilterValue({}, 'labelIds', 'label001');
  f = setFilterValue(f, 'due', 'week'); f = setFilterValue(f, 'q', 'abc');
  assert.deepEqual(f, { labelIds: ['label001'], due: 'week', q: 'abc' });
  assert.equal(filterValue(f, 'labelIds'), 'label001'); assert.equal(filterValue(f, 'due'), 'week');
  assert.equal(filterCount(f), 3);
  assert.deepEqual(setFilterValue(f, 'labelIds', ''), { due: 'week', q: 'abc' });
  assert.deepEqual(setFilterValue({}, 'statuses', 'bogus'), {});
});

test('左の並び: 自分の物・公開された物・受け皿（しまった物・ひな形は出さない）と公開の印', () => {
  const me = 'user-a';
  const ps = [
    { id: 'p1aaaaaa', ownerUserId: me, name: 'b', role: 'owner', audience: [{ userId: me, role: 'owner' }, { userId: 'user-b', name: 'B', role: 'view' }] },
    { id: 'p2aaaaaa', ownerUserId: me, name: 'a', role: 'owner', audience: [{ userId: me, role: 'owner' }] },
    { id: 'p3aaaaaa', ownerUserId: 'user-b', ownerName: 'B', name: 'c', role: 'edit', audience: [] },
    { id: 'p4aaaaaa', ownerUserId: me, name: 'inbox', isInbox: true, role: 'owner' },
    { id: 'p5aaaaaa', ownerUserId: me, name: 'gone', archivedAt: 'x', role: 'owner' },
    { id: 'p6aaaaaa', ownerUserId: me, name: 'tpl', isTemplate: true, role: 'owner' },
  ];
  const g = railGroups(ps, me);
  assert.deepEqual([g.mine.map(p => p.id), g.shared.map(p => p.id), g.inbox.map(p => p.id)], [['p2aaaaaa', 'p1aaaaaa'], ['p3aaaaaa'], ['p4aaaaaa']]);
  assert.deepEqual(shareMark(ps[0], me), { kind: 'sharing', people: [{ name: 'B', role: 'view' }] });
  assert.deepEqual(shareMark(ps[1], me), { kind: 'own' });
  assert.deepEqual(shareMark(ps[2], me), { kind: 'shared', owner: 'B', role: 'edit' });
  assert.deepEqual(shareMark(ps[3], me), { kind: 'inbox' });
  assert.equal(writable(ps[2]), true); assert.equal(writable({ role: 'view' }), false);
  assert.deepEqual(moveTargets(ps, 'p1aaaaaa').map(p => p.id), ['p2aaaaaa', 'p3aaaaaa', 'p4aaaaaa']);
});

test('移す前の見通し: 見える人が増える・減る・元の持ち主でなければ減らせない', () => {
  const own = { id: 'pA', ownerUserId: 'a', audience: [{ userId: 'a' }] };
  const shared = { id: 'pB', ownerUserId: 'a', audience: [{ userId: 'a' }, { userId: 'b' }] };
  const theirs = { id: 'pC', ownerUserId: 'b', audience: [{ userId: 'b' }, { userId: 'a' }] };
  assert.deepEqual(movePreview([own], shared, 'a'), { gained: ['b'], lost: [], blocked: false });
  assert.deepEqual(movePreview([shared], own, 'a'), { gained: [], lost: ['b'], blocked: false });
  assert.deepEqual(movePreview([theirs], own, 'a'), { gained: [], lost: ['b'], blocked: true });
});

test('口の断りを辞書の key に・確かめが要る断り・まとめての結果・選んだ物の親', () => {
  const has = k => Object.hasOwn(DICT.en, k);
  assert.equal(errorKey({ body: { error: 'forbidden', reason: 'view_only' } }, has), 'tasks_err_view_only');
  assert.equal(errorKey({ body: { error: 'bad_input', reason: 'a title is needed' } }, has), 'tasks_err_bad_input');
  assert.equal(errorKey({ body: { error: 'weird' } }, has), 'tasks_err_failed');
  assert.ok(needsConfirm({ status: 409, body: { error: 'needs_confirm' } }));
  assert.ok(cannotSee({ status: 409, body: { error: 'assignee_cannot_see' } }));
  assert.ok(inProgress({ status: 409, body: { error: 'op_in_progress' } }));
  assert.deepEqual(bulkSummary({ changed: 3, refused: [{ reason: 'view_only' }, { reason: 'view_only' }, { error: 'not_found' }] }), { changed: 3, refused: [{ reason: 'view_only', n: 2 }, { reason: 'not_found', n: 1 }] });
  const byId = new Map([['a', { id: 'a' }], ['b', { id: 'b', parentId: 'a' }], ['c', { id: 'c' }]]);
  assert.deepEqual(selectedRoots(['b', 'a', 'c'], byId).sort(), ['a', 'c']);
  assert.equal(undoKey({ action: 'status' }), 'tasks_undo_status'); assert.equal(undoKey(null), null);
  assert.equal(todayCount({ events: [1], due: [1, 2], doing: [], mine: [3] }), 4);
});

test('手での 1 行の追加: 題だけ。範囲がプロジェクトならそこへ、ほかは受け皿へ（projectId なし）。予定は日を添える', () => {
  assert.deepEqual(quickAdd(' a ', `p:${P}`), { kind: 'task', title: 'a', projectId: P });
  assert.deepEqual(quickAdd('a', 'all'), { kind: 'task', title: 'a' });
  assert.equal(quickAdd('  ', 'all'), null);
  const e = quickAdd('m', 'today', { kind: 'event', date: '2026-12-17', time: '14:00' });
  assert.deepEqual([e.kind, e.startsAt, e.allDay], ['event', '2026-12-17T05:00:00.000Z', false]);
  assert.equal(quickAdd('m', 'today', { kind: 'event', date: '2026-12-17' }).allDay, true);
});

test('書き出し: ページを 1 つにして（同じ id は 1 行）、見出しは辞書から・完了率つき', () => {
  const root = it('todo', { title: 'parent', projectId: P });
  const kid = it('done', { title: 'kid', parentId: root.id, projectId: P });
  const r = exportCsv([{ items: [root, kid] }, { items: [kid] }], { headers: Object.fromEntries(CSV_COLUMNS.map(c => [c, DICT.ja[`tasks_csv_${c}`]])), projectName: () => 'PJ', nameOf: x => x, labelOf: () => '' });
  assert.equal(r.items.length, 2);
  assert.equal(r.rows[1].path, 'parent');
  assert.equal(r.rows[0].progress, '1/1 (100%)');
  assert.ok(r.csv.split('\r\n')[0].includes('プロジェクト'));
});

test('操作の id は口の形（^[A-Za-z0-9_-]{8,64}$）', () => {
  const id = newOpId(globalThis.crypto);
  assert.match(id, /^[A-Za-z0-9_-]{8,64}$/);
  assert.notEqual(id, newOpId(globalThis.crypto));
});

test('口の呼び方: 人の口は /api/plugins/aioffice.tasks/api/... に companyId を付ける・断りは status と body を持って投げる', async () => {
  const calls = [];
  const fake = async (url, init) => { calls.push([url, init.method, init.body]); return { ok: !url.includes('/v1/bulk'), status: url.includes('/v1/bulk') ? 409 : 200, json: async () => (url.includes('/v1/bulk') ? { ok: false, error: 'needs_confirm', gained: [] } : url.includes('/v1/items?') ? { ok: true, items: [{ id: 'a' }], nextCursor: calls.length < 2 ? 'c1' : null } : { ok: true }) }; };
  const api = createTasksApi('co 1', fake);
  const r = await api.items({ projectId: P });
  assert.deepEqual(r.items.map(i => i.id), ['a', 'a']);
  assert.match(calls[0][0], /^\/api\/plugins\/aioffice\.tasks\/api\/v1\/items\?companyId=co\+1&projectId=proj0001&limit=500$/);
  assert.match(calls[1][0], /cursor=c1/);
  await api.itemPatch('x/y', { opId: 'op-12345678', status: 'done' });
  assert.equal(calls[2][0], '/api/plugins/aioffice.tasks/api/v1/items/x%2Fy?companyId=co+1');
  assert.equal(calls[2][1], 'PATCH');
  await assert.rejects(api.bulk({ opId: 'op-12345678' }), e => e.status === 409 && e.body.error === 'needs_confirm');
  await api.shareEnd(P, 'user-b', 'op-12345678');
  assert.match(calls[4][0], /shares\/user-b\?companyId=co\+1&opId=op-12345678$/);
  await api.agents();
  assert.equal(calls[5][0], '/api/companies/co%201/agents');
});

test('添付の切れ: base64 で 1 切れ size まで', () => {
  const bytes = new Uint8Array(10).map((_, i) => i);
  const parts = toChunks(bytes, 4);
  assert.deepEqual(parts.map(p => p.bytes), [4, 4, 2]);
  assert.equal(Buffer.from(parts.map(p => Buffer.from(p.body, 'base64')).reduce((a, b) => Buffer.concat([a, b]))).length, 10);
});

test('辞書: 画面が使う tasks_ の key が英語と日本語の両方にある（動く key の組を含む）・英日で同じ key', () => {
  const src = UI_FILES.map(p => readFileSync(p, 'utf8')).join('\n');
  const used = new Set([...src.matchAll(/'(tasks_[a-z0-9_]+)'/g)].map(m => m[1]));
  const dyn = [
    ...STATUSES.map(s => `tasks_st_${s}`), ...PRIORITIES.map(p => `tasks_pr_${p}`), ...RECUR_FREQS.map(r => `tasks_recur_${r}`), ...['owner', 'edit', 'view'].map(r => `tasks_role_${r}`),
    ...['list', 'kanban', 'calendar'].map(v => `tasks_view_${v}`), ...DUE_PRESETS.map(d => `tasks_due_${d}`), ...SORTS.map(s => `tasks_sort_${s}`), ...['events', 'due', 'doing', 'mine'].map(k => `tasks_today_${k}`),
    ...['task', 'event', 'project'].map(k => `tasks_kind_${k}`), ...Object.keys(PERMISSIONS).map(a => `tasks_perm_${a}`), ...Object.keys(HISTORY).map(a => `tasks_act_${a}`),
    ...Object.entries(HISTORY).filter(([, v]) => v.undo).map(([a]) => `tasks_undo_${a}`), ...CSV_COLUMNS.map(c => `tasks_csv_${c}`),
    ...['no_user', 'owner_only', 'forbidden', 'view_only', 'view_only_not_assignee', 'not_yours', 'move_needs_write_on_both', 'move_hides_from_others', 'unknown_action', 'talk_refused', 'not_found', 'bad_input',
      'too_deep', 'parent_other_project', 'event_has_no_children', 'cycle', 'parent_archived', 'too_many', 'unknown_person', 'inbox_not_shareable', 'self_share', 'changed_by_other', 'not_undoable', 'nothing_to_undo',
      'op_in_progress', 'stale_undo', 'file_too_large', 'quota_exceeded', 'not_implemented', 'not_ready'].map(e => `tasks_err_${e}`),
  ];
  const missing = [...used, ...dyn].filter(k => !Object.hasOwn(DICT.en, k) || !Object.hasOwn(DICT.ja, k));
  assert.deepEqual([...new Set(missing)], []);
  const en = Object.keys(DICT.en).filter(k => k.startsWith('tasks_')).sort();
  const ja = Object.keys(DICT.ja).filter(k => k.startsWith('tasks_')).sort();
  assert.deepEqual(en, ja);
  assert.ok(used.size > 150, `used ${used.size}`);
  // 同じ key を 2 回書くと後の方だけが効くので、英日で 1 回ずつ（計 2 回）だけ
  const text = readFileSync(path.join(HERE, '../plugins/office/src/i18n.mjs'), 'utf8');
  const times = new Map(); for (const m of text.matchAll(/\b(tasks_[a-z0-9_]+):/g)) times.set(m[1], (times.get(m[1]) || 0) + 1);
  assert.deepEqual([...times].filter(([, c]) => c !== 2), []);
});

test('画面の書き方: 日本語の文字を辞書の外に書かない・HTML を文字から作らない・JSX を使わない・社内の語を書かない', () => {
  const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  for (const p of UI_FILES) {
    const raw = readFileSync(p, 'utf8'); const s = strip(raw);
    for (const m of s.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)) assert.ok(!/[぀-ヿ㐀-鿿]/.test(m[2]), `${path.basename(p)}: ${m[0].slice(0, 40)}`);
    for (const bad of ['innerHTML', 'dangerouslySetInnerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write']) assert.ok(!s.includes(bad), `${path.basename(p)} に ${bad}`);
    assert.ok(!/<[A-Z][A-Za-z]*[\s/>]/.test(s.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '')), `${path.basename(p)} に JSX`);
    for (const w of WORDS) {
      const hit = ANY_CASE.has(w) ? raw.toLowerCase().includes(w.toLowerCase()) : raw.includes(w);
      assert.ok(!hit, `${path.basename(p)} に社内の語 ${w}`);
    }
    assert.ok(!/elna/i.test(raw), `${path.basename(p)} に elna の並び`);
  }
  const dict = JSON.stringify(Object.fromEntries(Object.entries({ ...DICT.en, ...Object.fromEntries(Object.entries(DICT.ja).map(([k, v]) => [`ja:${k}`, v])) }).filter(([k]) => k.replace(/^ja:/, '').startsWith('tasks_'))));
  for (const w of WORDS) assert.ok(!(ANY_CASE.has(w) ? dict.toLowerCase().includes(w.toLowerCase()) : dict.includes(w)), `辞書の tasks_ に社内の語 ${w}`);
});

test('手で並べる（仕様 14）: 落とした先の前に置き、同じプロジェクトの同じ親の下どうしだけ', () => {
  const r = (id, sortKey, extra = {}) => ({ id, projectId: 'p1', parentId: null, sortKey, ...extra });
  const items = [r('a', 1), r('b', 2), r('c', 3), r('k', 1, { parentId: 'a' }), r('z', 1, { projectId: 'p2' })];
  assert.deepEqual(reorderPatch(items, 'c', 'b'), { sortKey: 1.5 });
  assert.deepEqual(reorderPatch(items, 'c', 'a'), { sortKey: 0 });
  assert.deepEqual(reorderPatch(items, 'a', 'c'), { sortKey: 2.5 });
  assert.equal(reorderPatch(items, 'a', 'a'), null);
  assert.equal(reorderPatch(items, 'k', 'b'), null, 'ほかの親の下へは並べ替えで動かさない（親の付け替えは別の操作）');
  assert.equal(reorderPatch(items, 'z', 'a'), null, 'ほかのプロジェクトへは動かさない');
  assert.equal(reorderPatch(items, 'missing', 'a'), null);
});

test('ラベルの管理と保存した絞り込みを消す口: 書く口は opId を送り、消す口は道だけ', async () => {
  const sent = [];
  const api = createTasksApi('c1', async (url, init) => { sent.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(init.body) : null }); return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{"ok":true}' }; });
  await api.labelPatch('label0000001', { opId: 'op0000000001', name: 'N', color: '#112233' });
  await api.filterRemove('filt00000001');
  assert.equal(sent[0].method, 'PATCH'); assert.match(sent[0].url, /\/v1\/labels\/label0000001/); assert.equal(sent[0].body.opId, 'op0000000001');
  assert.equal(sent[1].method, 'DELETE'); assert.match(sent[1].url, /\/v1\/filters\/filt00000001/);
  for (const k of ['tasks_labels_manage', 'tasks_labels_h', 'tasks_label_create', 'tasks_saved_remove']) { assert.ok(DICT.en[k], `en ${k}`); assert.ok(DICT.ja[k], `ja ${k}`); }
});
