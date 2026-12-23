// 絞り込み・並べ替え・選択肢・「今日」の組・画面の URL。DB も通信も使わない。
// どの関数も、守りの条件（lib/guard.mjs）を通った「見える物」だけを受け取る。選択肢・候補は受け取った物だけから作る。
import { addDays, isDate, jstDate, weekStartOf } from './dates.mjs';
import { eventOccurrences } from './recur.mjs';
import { STATUSES, KINDS, PRIORITIES, OPEN_STATUSES, isId, isCancelled } from './shape.mjs';
import { isUserId } from './guard.mjs';

export const SORTS = Object.freeze(['manual', 'due', 'priority', 'created', 'updated']);
export const VIEWS = Object.freeze(['list', 'kanban', 'calendar']);
export const DUE_PRESETS = Object.freeze(['today', 'week', 'overdue', 'none']);
// 担当の絞り込みの特別な値: none = 担当なし・ai = AI の担当に依頼中
export const ASSIGNEE_NONE = 'none';
export const ASSIGNEE_AI = 'ai';

export const fold = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const arr = (v, ok) => (Array.isArray(v) ? [...new Set(v.filter(ok))] : []);

// 絞り込みの形をそろえる（保存する時・URL から読む時）。知らない欄・形の違う値は捨てる
export function normalizeFilter(raw) {
  const f = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  const put = (k, v) => { if (v.length) out[k] = v; };
  put('projectIds', arr(f.projectIds, isId));
  put('labelIds', arr(f.labelIds, isId));
  put('assignees', arr(f.assignees, v => v === ASSIGNEE_NONE || v === ASSIGNEE_AI || isUserId(v)));
  put('statuses', arr(f.statuses, v => STATUSES.includes(v)));
  put('kinds', arr(f.kinds, v => KINDS.includes(v)));
  put('priorities', arr(f.priorities, v => PRIORITIES.includes(v)));
  if (DUE_PRESETS.includes(f.due)) out.due = f.due;
  if (f.due && typeof f.due === 'object' && (f.due.from == null || isDate(f.due.from)) && (f.due.to == null || isDate(f.due.to)) && (f.due.from || f.due.to)) out.due = { from: f.due.from ?? null, to: f.due.to ?? null };
  if (typeof f.q === 'string' && fold(f.q)) out.q = f.q.trim().slice(0, 200);
  return out;
}
export const isFiltering = filter => Object.keys(normalizeFilter(filter)).length > 0;

// 物の「日」（期日の絞り込み・並べ替えに使う）: タスクは期日、予定は始まりの日
export const dayOf = item => (item.kind === 'event' ? jstDate(item.startsAt) : item.dueDate ?? null);
const dueRange = (due, today, weekStart) => {
  if (due === 'today') return { from: null, to: today };
  if (due === 'overdue') return { from: null, to: addDays(today, -1) };
  if (due === 'week') { const from = weekStartOf(today, weekStart); return { from, to: addDays(from, 6) }; }
  return due && typeof due === 'object' ? due : null;
};

// 1 件が絞り込みに当たるか。ctx: { today, weekStart }
export function matches(item, filter, ctx = {}) {
  const f = filter || {};
  if (f.projectIds?.length && !f.projectIds.includes(item.projectId)) return false;
  if (f.kinds?.length && !f.kinds.includes(item.kind)) return false;
  if (f.statuses?.length && !(item.kind === 'task' && f.statuses.includes(item.status))) return false;
  if (f.priorities?.length && !f.priorities.includes(item.priority)) return false;
  if (f.labelIds?.length && !f.labelIds.some(l => (item.labelIds || []).includes(l))) return false;
  if (f.assignees?.length) {
    const hit = f.assignees.some(a => (a === ASSIGNEE_NONE ? !item.assigneeUserId && !item.handoff : a === ASSIGNEE_AI ? !!item.handoff : item.assigneeUserId === a));
    if (!hit) return false;
  }
  if (f.due) {
    const d = dayOf(item);
    if (f.due === 'none') { if (d) return false; }
    if (f.due !== 'none') {
      const r = dueRange(f.due, ctx.today, ctx.weekStart ?? 1);
      if (!r || !d || (r.from && d < r.from) || (r.to && d > r.to)) return false;
      // 「今日まで」「遅れ」は、開いているタスクと予定だけ（終わった物は出さない）
      if ((f.due === 'today' || f.due === 'overdue') && item.kind === 'task' && !OPEN_STATUSES.includes(item.status)) return false;
    }
  }
  if (f.q) {
    const words = fold(f.q).split(' ').filter(Boolean);
    const hay = fold(`${item.title} ${item.note ?? ''} ${item.location ?? ''}`);
    if (!words.every(w => hay.includes(w))) return false;
  }
  return true;
}
// 見える物の並びに絞り込みを掛ける。しまった物は archived: true の時だけ出す
export const applyFilter = (items, filter, ctx = {}) => (items || []).filter(i => (ctx.archived ? !!i.archivedAt : !i.archivedAt) && matches(i, filter, ctx));

const PRANK = { high: 0, medium: 1, low: 2 };
const text = v => String(v ?? '');
const CMP = {
  manual: (a, b) => (a.sortKey ?? 0) - (b.sortKey ?? 0),
  // 期日の近い順。期日の無い物は後ろ
  due: (a, b) => { const x = dayOf(a); const y = dayOf(b); if (!x || !y) return (x ? 0 : 1) - (y ? 0 : 1); return x.localeCompare(y) || text(a.dueTime ?? a.startsAt).localeCompare(text(b.dueTime ?? b.startsAt)); },
  priority: (a, b) => (PRANK[a.priority] ?? 1) - (PRANK[b.priority] ?? 1),
  created: (a, b) => text(b.createdAt).localeCompare(text(a.createdAt)),
  updated: (a, b) => text(b.updatedAt).localeCompare(text(a.updatedAt)),
};
// 並べ替え（元の並びは変えない）。同じ値は手で並べた順・作った順・id で決める（読むたびに同じ並びになる）
export function sortItems(items, sort = 'manual', dir = 'asc') {
  const cmp = CMP[SORTS.includes(sort) ? sort : 'manual'];
  const sign = dir === 'desc' ? -1 : 1;
  return [...(items || [])].sort((a, b) => sign * cmp(a, b) || CMP.manual(a, b) || text(a.createdAt).localeCompare(text(b.createdAt)) || text(a.id).localeCompare(text(b.id)));
}

// 絞り込みの選択肢。見えている物に付いている物だけから作る（公開されていないプロジェクトでしか使っていないラベルの名前は出ない）。
// labels: 見える持ち主のラベルの行（id・name・color・ownerUserId）。nameOf: 人の id → 名前
// 同じ名前のラベルが 2 人分ある時は、持ち主の名前を添える（ownerName）
export function facets(items, { labels = [], nameOf = id => id } = {}) {
  const live = (items || []).filter(i => !i.archivedAt);
  const count = new Map(); const who = new Map(); const status = Object.fromEntries(STATUSES.map(s => [s, 0]));
  let unassigned = 0; let ai = 0;
  for (const i of live) {
    for (const l of i.labelIds || []) count.set(l, (count.get(l) || 0) + 1);
    if (i.kind !== 'task') continue;
    status[i.status] = (status[i.status] || 0) + 1;
    if (i.handoff) ai += 1;
    if (i.assigneeUserId) who.set(i.assigneeUserId, (who.get(i.assigneeUserId) || 0) + 1);
    if (!i.assigneeUserId && !i.handoff) unassigned += 1;
  }
  const used = labels.filter(l => count.has(l.id));
  const names = new Map();
  for (const l of used) names.set(fold(l.name), (names.get(fold(l.name)) || new Set()).add(l.ownerUserId));
  return {
    labels: used.map(l => ({ id: l.id, name: l.name, color: l.color ?? '', ownerUserId: l.ownerUserId, ownerName: names.get(fold(l.name)).size > 1 ? nameOf(l.ownerUserId) : null, count: count.get(l.id) }))
      .sort((a, b) => a.name.localeCompare(b.name) || text(a.ownerName).localeCompare(text(b.ownerName))),
    assignees: [...who].map(([userId, n]) => ({ userId, name: nameOf(userId), count: n })).sort((a, b) => a.name.localeCompare(b.name)),
    unassigned, ai, statuses: status,
  };
}

// 「自分の物」か: 担当が自分、または担当の無い物で自分が持ち主のプロジェクトにある（持ち主が自分で進める物）
export const aiWaiting = i => ['queued', 'working'].includes(i.work?.state) || (!i.work && ['open', 'claimed'].includes(i.handoff?.state));
export const isMine = (item, userId, ownProjectIds) => item.assigneeUserId === userId || (!item.assigneeUserId && (!item.handoff || item.work) && !!ownProjectIds?.has?.(item.projectId));
export const promisedYesterday = (i, today) => i.startDate === addDays(today, -1) && (!i.dueDate || i.dueDate >= today);

// 「今日」の 1 枚。AI 待ちは ai に分け、本人分は最初に当たった組だけに入れる。carry は秘書用の抜粋。
//   events 今日の予定 / due 期日が今日まで（遅れを含む）の開いているタスク / doing 進行中（自分の物） / mine 自分の物（そのほか・開いている）
// ctx: { now, userId, ownProjectIds（自分が持ち主のプロジェクトの id の Set） }
export function todayGroups(items, { now, userId, ownProjectIds = new Set() }) {
  const today = jstDate(now);
  const live = (items || []).filter(i => !i.archivedAt && !isCancelled(i));
  const split = new Map();
  for (const i of live) if (i.kind === 'event' && i.recurOriginId && i.recurDate) split.set(i.recurOriginId, (split.get(i.recurOriginId) || new Set()).add(i.recurDate));
  const events = [];
  for (const i of live) if (i.kind === 'event') for (const o of eventOccurrences(i, today, today, split.get(i.id))) events.push({ item: i, startsAt: o.startsAt, endsAt: o.endsAt, occurrence: o.recurring ? o.date : null });
  events.sort((a, b) => Number(!!b.item.allDay) - Number(!!a.item.allDay) || a.startsAt.localeCompare(b.startsAt));
  // 期日による振り分けの前に、担当と持ち主を全タスクで同じように判定する。
  const tasks = live.filter(i => i.kind === 'task' && OPEN_STATUSES.includes(i.status));
  const ai = tasks.filter(i => aiWaiting(i) && (i.handoff?.mine || (!i.handoff && isMine(i, userId, ownProjectIds))));
  const open = tasks.filter(i => !aiWaiting(i) && (isMine(i, userId, ownProjectIds) ||
    (!i.assigneeUserId && i.handoff?.mine && ['failed', 'review'].includes(i.work?.state))));
  const due = sortItems(open.filter(i => i.dueDate && i.dueDate <= today), 'due');
  const taken = new Set(due.map(i => i.id));
  const doing = sortItems(open.filter(i => !taken.has(i.id) && i.status === 'doing'), 'due');
  for (const i of doing) taken.add(i.id);
  const mine = sortItems(open.filter(i => !taken.has(i.id)), 'due');
  const carry = [...due, ...doing, ...mine].filter(i => (i.dueDate && i.dueDate < today) || promisedYesterday(i, today));
  return { today, events, due, doing, mine, ai, carry, count: events.length + due.length + doing.length + mine.length };
}

// 画面の URL に入れる物（見え方・範囲・カレンダーの月か週と基準の日・並べ替え・絞り込み・開いている物）。再読み込みと「戻る」で保たれる
// 範囲 scope: today / mine（自分の物） / all / archived / p:<プロジェクトの id>
const scopeOk = s => s === 'today' || s === 'mine' || s === 'all' || s === 'archived' || (typeof s === 'string' && s.startsWith('p:') && isId(s.slice(2)));
export function encodeView(state) {
  const q = new URLSearchParams();
  if (VIEWS.includes(state?.view) && state.view !== 'list') q.set('view', state.view);
  if (scopeOk(state?.scope) && state.scope !== 'today') q.set('scope', state.scope);
  if (state?.cal === 'week') q.set('cal', 'week');
  if (isDate(state?.date)) q.set('date', state.date);
  if (SORTS.includes(state?.sort) && state.sort !== 'manual') q.set('sort', state.sort);
  if (state?.dir === 'desc') q.set('dir', 'desc');
  const f = normalizeFilter(state?.filter);
  if (Object.keys(f).length) q.set('f', JSON.stringify(f));
  if (isId(state?.item)) q.set('item', state.item);
  return q.toString();
}
export function decodeView(search) {
  const q = new URLSearchParams(String(search ?? '').replace(/^\?/, ''));
  let filter = {};
  try { filter = normalizeFilter(JSON.parse(q.get('f') || '{}')); } catch { filter = {}; }
  return {
    view: VIEWS.includes(q.get('view')) ? q.get('view') : 'list',
    scope: scopeOk(q.get('scope')) ? q.get('scope') : 'today',
    cal: q.get('cal') === 'week' ? 'week' : 'month',
    date: isDate(q.get('date')) ? q.get('date') : null,
    sort: SORTS.includes(q.get('sort')) ? q.get('sort') : 'manual',
    dir: q.get('dir') === 'desc' ? 'desc' : 'asc',
    filter,
    item: isId(q.get('item')) ? q.get('item') : null,
  };
}
