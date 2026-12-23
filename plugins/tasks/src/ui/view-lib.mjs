import { schedule } from '../../../defaults.mjs';
// 「予定とタスク」の画面の計算（画面の部品も通信も持たない純粋な関数だけ）。
// 木・完了率・升目・絞り込み・URL の計算は lib の関数を使い、ここでは画面の形に並べるだけ（同じ計算を書き直さない）。
// 完了率は口が返す progress をそのまま出す（画面で数え直さない）。口が返さなかった時だけ、同じ lib の関数で数えた物を出す。
import { indexItems, listRows, kanbanColumns, progressOfItem, sortKeyBetween } from '../lib/tree.mjs';
import { matches, sortItems, encodeView, decodeView, isFiltering, normalizeFilter, todayGroups } from '../lib/filter.mjs';
import { monthGrid, weekGrid, dropOnDay, shiftCalendar } from '../lib/calendar.mjs';
import { partsOf, jstMs, jstDate, jstTime, isDate, addDays, weekdayOf } from '../lib/dates.mjs';
import { exportRows, toCsv, mergePages, CSV_COLUMNS } from '../lib/export.mjs';
import { KANBAN_COLUMNS, STATUSES, PRIORITIES, OPEN_STATUSES } from '../lib/shape.mjs';
import { PERMISSIONS } from '../lib/guard.mjs';

export { KANBAN_COLUMNS, STATUSES, PRIORITIES, PERMISSIONS, CSV_COLUMNS, todayGroups };

export const REFRESH_MS = 30000; // 仕様の 5: 30 秒ごとに読み直す
export const PAGE_LIMIT = 500;
export const MAX_PAGES = 20; // 1 つの範囲は 1 万件まで読む（5,000 件の確かめの範囲の外は読まない）

// ── 文言の穴埋め（辞書の文の {name} を値で埋める）
export const fill = (text, vars = {}) => String(text ?? '').replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(vars, k) ? String(vars[k]) : m));

// ── URL（見え方・範囲・絞り込み・開いている物）。lib の encodeView・decodeView に任せ、画面の形に足すだけ
export const readView = search => decodeView(search);
export function viewSearch(state) { const q = encodeView(state); return q ? `?${q}` : ''; }
export const projectIdOf = scope => (typeof scope === 'string' && scope.startsWith('p:') ? scope.slice(2) : null);
export const scopeOfProject = id => `p:${id}`;
// 範囲の種類: today / mine / all / archived / project
export const scopeKind = scope => (scope === 'today' || scope === 'mine' || scope === 'all' || scope === 'archived' ? scope : projectIdOf(scope) ? 'project' : 'today');
// 見え方を切り替えた時の範囲（今日・しまった物から見え方を選ぶと「すべて」へ移る）
export const scopeForView = scope => (scope === 'today' || scope === 'archived' ? 'all' : scope);
// URL の範囲のプロジェクトが見えない時（公開をやめられた・無い）は「今日」へ戻す
export function settleScope(scope, projects) {
  const id = projectIdOf(scope);
  if (!id) return scope;
  return (projects || []).some(p => p.id === id) ? scope : 'today';
}

// ── 左のプロジェクトの並び。自分の物・公開された物・受け皿（しまった物・ひな形は出さない）
export function railGroups(projects, userId) {
  const live = (projects || []).filter(p => !p.archivedAt && !p.isTemplate);
  const bySort = (a, b) => (a.sortKey ?? 0) - (b.sortKey ?? 0) || String(a.name).localeCompare(String(b.name));
  return {
    mine: live.filter(p => p.ownerUserId === userId && !p.isInbox).sort(bySort),
    shared: live.filter(p => p.ownerUserId !== userId).sort(bySort),
    inbox: live.filter(p => p.isInbox && p.ownerUserId === userId),
  };
}
// 公開の印: own（本人だけ）・sharing（公開中・相手の並び）・inbox（受け皿）・shared（相手の持ち物・役）
export function shareMark(project, userId) {
  if (project.isInbox) return { kind: 'inbox' };
  if (project.ownerUserId === userId) {
    const others = (project.audience || []).filter(a => a.userId !== userId && a.role !== 'owner');
    return others.length ? { kind: 'sharing', people: others.map(a => ({ name: a.name || a.userId, role: a.role })) } : { kind: 'own' };
  }
  return { kind: 'shared', owner: project.ownerName || project.ownerUserId, role: project.role };
}
const WRITERS = new Set(['owner', 'edit']);
export const writable = project => WRITERS.has(project?.role);
// 移せる先（自分が書けるプロジェクト。今の場所は除く）
export const moveTargets = (projects, fromId) => (projects || []).filter(p => writable(p) && !p.archivedAt && !p.isTemplate && p.id !== fromId);

// ── 完了率の文（口が返す progress の形: done・total・percent・leafDone・leafTotal・leafPercent・bar・parentDoneOpen・askComplete）
export function rateParts(progress) {
  if (!progress || !progress.bar) return null;
  return { m: progress.done, n: progress.total, pct: progress.percent ?? 0, lm: progress.leafDone, ln: progress.leafTotal, lpct: progress.leafPercent ?? 0 };
}
// 口の progress を使う。無い時だけ同じ lib の関数で数える（画面で別の数え方をしない）
export const progressFor = (index, item) => item?.progress || progressOfItem(index, item.id);

// ── リスト: 階層の木（開く・閉じる）。絞り込みに当たった物と、その上の親だけを出す。並べ替えは各段の中で効く
function sortedIndex(index, sort, dir) {
  if (!sort || sort === 'manual') return index;
  return { ...index, childrenOf: id => sortItems(index.childrenOf(id), sort, dir), rootsOf: pid => sortItems(index.rootsOf(pid), sort, dir) };
}
// items: 見える物（範囲の全部・しまった物を含まない）。projectIds: 並べるプロジェクトの順。返す物: [{ projectId, rows, foldedDone, total }]
export function listModel(items, { projectIds, collapsed = new Set(), filter = {}, today, foldDone = false, sort = 'manual', dir = 'asc' } = {}) {
  const index = indexItems(items);
  const f = normalizeFilter(filter);
  const filtering = Object.keys(f).length > 0;
  const match = filtering ? new Set((items || []).filter(i => matches(i, f, { today })).map(i => i.id)) : null;
  const idx = sortedIndex(index, sort, dir);
  return (projectIds || []).map(projectId => {
    const { rows, foldedDone } = listRows(idx, { roots: idx.rootsOf(projectId), collapsed, match, foldDone });
    // 口が返した完了率を優先する（listRows が同じ関数で数えた物は、口が返さない時の予備）
    for (const r of rows) if (r.item.progress) r.progress = r.item.progress;
    return { projectId, rows, foldedDone, total: index.rootsOf(projectId).length };
  });
}
// 見えている行の id（「全部選ぶ」に使う）
export const shownIds = groups => (groups || []).flatMap(g => g.rows.map(r => r.item.id));

// ── カンバン: 列は状態（未着手・進行中・待ち・完了）。予定・取りやめ・しまった物は出さない
export function kanbanModel(items, { filter = {}, today, sort = 'manual', dir = 'asc' } = {}) {
  const index = indexItems(items);
  const f = normalizeFilter(filter);
  const shown = sortItems((items || []).filter(i => matches(i, f, { today })), sort, dir);
  const cols = kanbanColumns(index, shown, KANBAN_COLUMNS);
  for (const c of Object.values(cols)) for (const card of c) if (card.item.progress) card.progress = card.item.progress;
  return cols;
}
// 手で並べる（仕様 14）: 動かした物を、落とした先の物の前に置く並び順。同じプロジェクトの同じ親の下の物どうしだけ（ほかは null）
export function reorderPatch(items, dragId, targetId) {
  const list = items || [];
  const a = list.find(i => i.id === dragId); const b = list.find(i => i.id === targetId);
  if (!a || !b || a.id === b.id || a.projectId !== b.projectId || (a.parentId ?? null) !== (b.parentId ?? null)) return null;
  const sibs = list.filter(i => i.id !== a.id && i.projectId === a.projectId && (i.parentId ?? null) === (a.parentId ?? null))
    .sort((x, y) => (x.sortKey ?? 0) - (y.sortKey ?? 0) || String(x.id).localeCompare(String(y.id)));
  const at = sibs.findIndex(i => i.id === b.id);
  const prev = at > 0 ? sibs[at - 1].sortKey : undefined;
  const sortKey = sortKeyBetween(prev, b.sortKey);
  return sortKey === a.sortKey ? null : { sortKey };
}
// 札を列へ動かした時に送る変更（同じ列・予定は null）
export function kanbanDrop(item, column) {
  if (!item || item.kind !== 'task' || !KANBAN_COLUMNS.includes(column) || item.status === column) return null;
  return { status: column };
}

// ── カレンダー: 見ている範囲（月は前後の月の日で週を埋める。週は 7 日）
export function calendarFrame(mode, date) {
  if (mode === 'week') { const g = weekGrid(date); return { mode, from: g.from, to: g.to, weeks: [g.days.map(d => ({ date: d.date, inMonth: true }))] }; }
  const { y, m } = partsOf(date);
  const g = monthGrid(y, m);
  return { mode: 'month', year: y, month: m, from: g.from, to: g.to, weeks: g.weeks };
}
// 升の物を別の日へ動かした時: { kind: 'patch', patch } / { kind: 'split', occurrence, patch } / null（lib の dropOnDay）
export const calendarDrop = (entry, date) => dropOnDay(entry, date);
// 横の「期日なし」から日へ動かした時（期日が付く）
export const undatedDrop = (item, date) => (item?.kind === 'task' && isDate(date) ? { dueDate: date } : null);
// カレンダーの札の色の種類（左の線）。遅れは赤い地
export function entryTone(entry, today) {
  if (entry.kind === 'event') return 'event';
  const s = entry.item.status;
  if (OPEN_STATUSES.includes(s) && entry.date < today) return 'late';
  return s;
}

// ── 期日の見え方: late（遅れ）・today（今日）・plain・none（期日なし）
export function dueState(item, today) {
  if (item.kind !== 'task' || !item.dueDate) return 'none';
  const open = OPEN_STATUSES.includes(item.status);
  if (open && item.dueDate < today) return 'late';
  if (open && item.dueDate === today) return 'today';
  return 'plain';
}
// 日付の短い形（12/17）。曜日は辞書の並び（日〜土）で添える
export function shortDate(date, weekdays) {
  if (!isDate(date)) return '';
  const { m, d } = partsOf(date);
  const w = weekdays ? weekdays[weekdayOf(date)] : null;
  return w ? `${m}/${d} (${w})` : `${m}/${d}`;
}
// 予定の時刻の文（終日は null を返し、呼ぶ側が「終日」を出す）
export function eventTimes(item) {
  if (item.allDay) return null;
  const s = jstTime(item.startsAt); const e = item.endsAt ? jstTime(item.endsAt) : null;
  return e ? `${s}–${e}` : s;
}
// 予定の入力（日・始まり・終わり・終日）から口へ送る始まりと終わり
export function eventSpan({ date, from, to, allDay }) {
  if (!isDate(date)) return null;
  if (allDay) { const s = jstMs(date, schedule.midnight); return { startsAt: new Date(s).toISOString(), endsAt: null, allDay: true }; }
  const s = jstMs(date, from || schedule.event); const e = to ? jstMs(date, to) : null;
  if (s == null || (to && e == null)) return null;
  return { startsAt: new Date(s).toISOString(), endsAt: e == null ? null : new Date(Math.max(e, s)).toISOString(), allDay: false };
}
export const eventDate = item => jstDate(item.startsAt);
// datetime-local の値（日本時間）と ISO の行き来
export const localOf = at => (at ? `${jstDate(at)}T${jstTime(at)}` : '');
export function isoOfLocal(v) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(String(v || ''));
  if (!m) return null;
  const n = jstMs(m[1], m[2]);
  return n == null ? null : new Date(n).toISOString();
}

// ── AI の仕事から飛ぶ先
// アプリのカードの id（種類:会社:id）→ この会社の PC の受信箱の行の鍵。ほかの会社の物・まとめのカード（id に . が入る）・知らない種類は null
const INBOX_KIND = { approval: 'approval', decision: 'decision', interaction: 'issue_thread_interaction' };
export function inboxKeyOf(cardId, companyId) {
  const m = /^(approval|decision|interaction):([^:]+):([\w-]+)$/.exec(String(cardId ?? ''));
  return m && companyId && m[2] === String(companyId) ? `${INBOX_KIND[m[1]]}:${m[3]}` : null;
}
// has: 受信箱に今も在るか（true・false。一覧を読めていない・一部だけの時は null）。渡さない時（単独の画面）は、受信箱の画面が入っているか分からないので inbox を出さない
// 返す物: { inbox（受信箱の鍵）, issue（元の仕事）, talk（元の会話の課題） }。もう受信箱に無い物・まとめのカードは inbox を出さず、元の課題へ行く
export function workLinksOf(work, companyId, has = () => false) {
  const key = inboxKeyOf(work?.cardId, companyId);
  const id = work?.issueId || null;
  return { inbox: key && has(key) !== false ? key : null, issue: work?.threadId ? null : id, talk: work?.threadId ? id : null };
}

// ── 口の断りを辞書の key に。error と reason のうち辞書に在る方（reason が先）。無ければ一般の文
export function errorKey(err, has = () => true) {
  const b = err?.body || err || {};
  const keys = [b.reason && `tasks_err_${b.reason}`, b.error && `tasks_err_${b.error}`].filter(Boolean);
  return keys.find(k => has(k)) || 'tasks_err_failed';
}
// 確かめが要る断り（409 needs_confirm・assignee_cannot_see）
export const needsConfirm = err => err?.status === 409 && err?.body?.error === 'needs_confirm';
export const cannotSee = err => err?.status === 409 && err?.body?.error === 'assignee_cannot_see';
export const inProgress = err => err?.status === 409 && err?.body?.error === 'op_in_progress';

// まとめて変えた結果: 変えた件数と、断った件数を理由ごとに
export function bulkSummary(res) {
  const by = new Map();
  for (const r of res?.refused || []) { const k = r.reason || r.error || 'failed'; by.set(k, (by.get(k) || 0) + 1); }
  return { changed: Number(res?.changed || 0), refused: [...by].map(([reason, n]) => ({ reason, n })) };
}
// まとめて選んだ物のうち、上に選んだ親がある物を外す（木ごと動く操作で 2 回動かさない）
export function selectedRoots(ids, byId) {
  const set = new Set(ids);
  return [...set].filter(id => {
    let cur = byId.get(id); const seen = new Set();
    while (cur?.parentId && !seen.has(cur.parentId)) { seen.add(cur.parentId); if (set.has(cur.parentId)) return false; cur = byId.get(cur.parentId); }
    return !!byId.get(id);
  });
}

// ── 移す前の見通し（守りは口の moveCheck。画面は先に知らせるだけ）。audience は持ち主を含む見える人の並び
export function movePreview(srcProjects, dst, userId) {
  const ids = p => (p?.audience || []).map(a => a.userId);
  const dstIds = ids(dst);
  const srcs = (srcProjects || []).filter(s => s && s.id !== dst?.id);
  const gained = [...new Set(dstIds.filter(u => srcs.some(s => !ids(s).includes(u))))];
  const lost = [...new Set(srcs.flatMap(s => ids(s).filter(u => !dstIds.includes(u))))];
  const blocked = srcs.some(s => s.ownerUserId !== userId && ids(s).some(u => !dstIds.includes(u)));
  return { gained, lost, blocked };
}
// 名前の並び（id → 名前。名簿に無い id はそのまま）
export const namesOf = (userIds, nameOf) => (userIds || []).map(u => nameOf(u) || u);

// ── 取り消しの帯の文の key（直前の操作の種類）
export const undoKey = lastOp => (lastOp ? `tasks_undo_${lastOp.action}` : null);

// ── 書き出し: ページごとに読んだ物を 1 つにして CSV に
export function exportCsv(pages, { headers, projectName, nameOf, labelOf }) {
  const items = mergePages(pages);
  const index = indexItems(items);
  const pathOf = i => { const out = []; let cur = i.parentId ? index.get(i.parentId) : null; const seen = new Set(); while (cur && !seen.has(cur.id)) { seen.add(cur.id); out.unshift(cur.title); cur = cur.parentId ? index.get(cur.parentId) : null; } return out; };
  const rows = exportRows(items, { projectName, nameOf, labelOf, pathOf, progressOf: i => i.progress || progressOfItem(index, i.id) });
  return { items, rows, csv: toCsv(rows, { headers }) };
}

// ── 送る操作の id（1 回の操作に 1 つ。同じ操作の送り直しは同じ id）
export function newOpId(crypto) {
  return `op-${[...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('')}`;
}

// ── 1 行の手での追加（題だけ・Enter）。送る中身。範囲が「すべて」「今日」の時は受け皿へ（projectId を付けない）
// 予定は日（と任意の始まりの時刻。無ければ終日）を添える
export function quickAdd(title, scope, { kind = 'task', date = null, time = null } = {}) {
  const t = String(title ?? '').trim();
  if (!t) return null;
  const pid = projectIdOf(scope);
  const at = pid ? { projectId: pid } : {};
  if (kind !== 'event') return { kind: 'task', title: t, ...at };
  const span = eventSpan({ date, from: time || null, to: null, allDay: !time });
  return span ? { kind: 'event', title: t, ...at, ...span } : null;
}

// ── 絞り込みの部品の値と URL の絞り込みの行き来（1 つの値を選ぶ・外す）
export function setFilterValue(filter, key, value) {
  const f = { ...normalizeFilter(filter) };
  if (key === 'q') { if (value) f.q = value; else delete f.q; return normalizeFilter(f); }
  if (key === 'due') { if (value) f.due = value; else delete f.due; return normalizeFilter(f); }
  if (value) f[key] = [value]; else delete f[key];
  return normalizeFilter(f);
}
export const filterValue = (filter, key) => (key === 'q' || key === 'due' ? (typeof filter?.[key] === 'string' ? filter[key] : '') : filter?.[key]?.[0] || '');
export const filterCount = filter => Object.keys(normalizeFilter(filter)).length;
export { isFiltering };

// ── カレンダーの基準の日の前後（月は 1 日、週は 7 日）
export { addDays, shiftCalendar, jstDate };
