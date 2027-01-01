// 階層の木と完了率。DB も通信も使わない。
// 完了率は保存せず、読むたびにこの関数で数える（リスト・カンバン・カレンダー・秘書の答え・スマホアプリの文書が同じ関数を通る）。
// 絞り込み（ラベル・担当など）は完了率に効かない: いつも、その位置の下の全部で数える。
import { LIMITS } from './shape.mjs';

const rootKey = projectId => `p:${projectId}`;
const bySort = (a, b) => (a.sortKey ?? 0) - (b.sortKey ?? 0) || String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || String(a.id).localeCompare(String(b.id));

// 行の並びから木の索引を作る。親が並びに無い行（読めていない・壊れた行）は、そのプロジェクトの直下として扱う
export function indexItems(items) {
  const byId = new Map();
  for (const i of items || []) if (i && typeof i.id === 'string') byId.set(i.id, i);
  const kids = new Map();
  for (const i of byId.values()) {
    const k = i.parentId && byId.has(i.parentId) && byId.get(i.parentId).projectId === i.projectId ? i.parentId : rootKey(i.projectId);
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(i);
  }
  for (const list of kids.values()) list.sort(bySort);
  const childrenOf = id => kids.get(id) || [];
  return { byId, childrenOf, rootsOf: projectId => kids.get(rootKey(projectId)) || [], get: id => byId.get(id) || null };
}

// 分母に入る子か: タスクで、取りやめでなく、しまっていない（予定は入れない。「待ち」は未完了として入る）
export const counts = i => i.kind === 'task' && i.status !== 'cancelled' && !i.archivedAt;
const percent = (m, n) => (n > 0 ? Math.round((m / n) * 100) : null);

// 下の全部の、子を持たない末端のタスク（取りやめ・しまった物はその下ごと除く）。完了にした親の下の開いた末端は、未完了のまま数える
function leaves(index, children, acc) {
  for (const c of children) {
    if (!counts(c)) continue;
    const below = index.childrenOf(c.id).filter(counts);
    if (below.length) { leaves(index, below, acc); continue; }
    acc.total += 1;
    if (c.status === 'done') acc.done += 1;
  }
  return acc;
}

// すぐ下の子の並びから数える（1 つの関数。タスクにもプロジェクトにも使う）。
// 返す物: done / total / percent（すぐ下の子の m / n・四捨五入の整数）・leafDone / leafTotal / leafPercent（孫まで数えた末端）・
//   bar（棒を出すか。子が 0 の時は出さず、状態だけを出す）・openChildren（開いている子の数）・
//   parentDoneOpen（親は完了なのに残っている子の数。0 なら出さない）・askComplete（子が全部終わったので「完了にしますか」を出すか）
export function progressOf(index, children, self = null) {
  const direct = children.filter(counts);
  const total = direct.length;
  const done = direct.filter(c => c.status === 'done').length;
  const leaf = leaves(index, direct, { done: 0, total: 0 });
  const open = total - done;
  const selfDone = self?.status === 'done';
  const selfOpen = !!self && self.kind === 'task' && self.status !== 'done' && self.status !== 'cancelled' && !self.archivedAt;
  return {
    done, total, percent: percent(done, total),
    leafDone: leaf.done, leafTotal: leaf.total, leafPercent: percent(leaf.done, leaf.total),
    bar: total > 0,
    openChildren: open,
    parentDoneOpen: selfDone && total > 0 ? open : 0,
    askComplete: selfOpen && !self.work && total > 0 && open === 0,
  };
}
export const progressOfItem = (index, id) => progressOf(index, index.childrenOf(id), index.get(id));
export const progressOfProject = (index, projectId) => progressOf(index, index.rootsOf(projectId), null);

// 段（プロジェクトの直下が 1）。親をたどれない・輪になっている時は null
export function depthOf(index, id) {
  let d = 0; let cur = index.get(id); const seen = new Set();
  while (cur) {
    if (seen.has(cur.id)) return null;
    seen.add(cur.id); d += 1;
    cur = cur.parentId ? index.get(cur.parentId) : null;
  }
  return d || null;
}
// その物を含めた下の木の高さ（子が無ければ 1）
export function heightOf(index, id, seen = new Set()) {
  if (seen.has(id)) return 0;
  seen.add(id);
  let h = 0;
  for (const c of index.childrenOf(id)) h = Math.max(h, heightOf(index, c.id, seen));
  return h + 1;
}
// その物と下の全部の id（親が先・子が後）
export function subtreeIds(index, id) {
  const out = []; const seen = new Set(); const stack = [id];
  while (stack.length) {
    const cur = stack.pop();
    if (seen.has(cur) || !index.get(cur)) continue;
    seen.add(cur); out.push(cur);
    for (const c of [...index.childrenOf(cur)].reverse()) stack.push(c.id);
  }
  return out;
}
// 上の親の並び（近い親が先）
export function ancestorsOf(index, id) {
  const out = []; const seen = new Set([id]); let cur = index.get(id);
  while (cur?.parentId && !seen.has(cur.parentId)) { const p = index.get(cur.parentId); if (!p) break; out.push(p); seen.add(p.id); cur = p; }
  return out;
}

const refuse = (code, reason, extra = {}) => ({ ok: false, status: 400, code, reason, ...extra });
// 置けるか（足す・親の付け替え・別のプロジェクトへ移す）。index は移す先のプロジェクトの行（親の付け替えは同じプロジェクト）。
// item: 置く物（今ある物は id つき。足す物は { kind }）。height: 置く物の木の高さ（足す 1 件は 1）
// 決まり: 子は親と同じプロジェクト・予定は子を持たない・自分の下へは動かせない・段は 12 まで
export function checkPlacement({ index, item, parentId = null, projectId, height = 1, maxDepth = LIMITS.maxDepth }) {
  let parentDepth = 0;
  if (parentId != null) {
    const parent = index.get(parentId);
    if (!parent) return { ok: false, status: 404, code: 'not_found', reason: 'not found' };
    if (parent.projectId !== projectId) return refuse('parent_other_project', 'a child stays in the same project as its parent');
    if (parent.kind === 'event') return refuse('event_has_no_children', 'an event cannot have children');
    if (parent.archivedAt) return refuse('parent_archived', 'the parent is put away');
    if (item?.id && (parentId === item.id || ancestorsOf(index, parentId).some(a => a.id === item.id))) return refuse('cycle', 'cannot go under itself');
    parentDepth = depthOf(index, parentId);
    if (parentDepth == null) return refuse('cycle', 'the parents make a loop');
  }
  if (item?.kind === 'event' && height > 1) return refuse('event_has_no_children', 'an event cannot have children');
  const depth = parentDepth + 1;
  if (depth + height - 1 > maxDepth) return refuse('too_deep', `at most ${maxDepth} levels`, { max: maxDepth });
  return { ok: true, depth };
}

// まとめて登録の入力（大きなタスクと子・孫）を、親が先の平らな並びにする。
// nodes: [{ title, ..., children: [...] }]。返す物: rows = [{ n（並びの番号）, parentN（親の番号。直下は null）, depth, input }]
export function flattenTreeInput(nodes, { startDepth = 1, maxDepth = LIMITS.maxDepth, max = LIMITS.treeMax } = {}) {
  const rows = [];
  const walk = (list, parentN, depth) => {
    if (!Array.isArray(list)) return refuse('bad_input', 'children must be a list');
    for (const node of list) {
      if (!node || typeof node !== 'object') return refuse('bad_input', 'each task must be an object');
      if (depth > maxDepth) return refuse('too_deep', `at most ${maxDepth} levels`, { max: maxDepth });
      if (rows.length >= max) return refuse('too_many', `at most ${max} at once`, { max });
      const { children, ...input } = node;
      const n = rows.length;
      rows.push({ n, parentN, depth, input });
      if (children != null) {
        if (input.kind === 'event' && Array.isArray(children) && children.length) return refuse('event_has_no_children', 'an event cannot have children');
        const r = walk(children, n, depth + 1);
        if (r) return r;
      }
    }
    return null;
  };
  const err = walk(nodes, null, startDepth);
  if (err) return err;
  if (!rows.length) return refuse('bad_input', 'nothing to add');
  return { ok: true, rows };
}

// 複製（下の木ごと）。写す物: 題・メモ・ラベル・優先度・階層・繰り返し（予定は日時と場所も）。
// 写さない物: 状態（未着手に戻る）・担当・コメント・添付・履歴・公開。しまった物・取りやめの物とその下は写さない
// newId(n) は n 番目の新しい id。返す物: 親が先の並び（parentId は新しい id）。根の親と行き先は呼ぶ側が決める
export function duplicatePlan(index, rootId, { newId, projectId, parentId = null, titleOf = t => t }) {
  const root = index.get(rootId);
  if (!root) return [];
  const out = []; const map = new Map();
  const walk = (src, newParent) => {
    const id = newId(out.length);
    map.set(src.id, id);
    const base = { id, sourceId: src.id, projectId, parentId: newParent, kind: src.kind, title: src.id === rootId ? titleOf(src.title) : src.title, note: src.note ?? '', priority: src.priority ?? 'medium', status: 'todo', recur: src.recur ?? null, labelIds: [...(src.labelIds || [])], sortKey: src.sortKey ?? 0 };
    out.push(src.kind === 'event' ? { ...base, startsAt: src.startsAt, endsAt: src.endsAt ?? null, allDay: !!src.allDay, location: src.location ?? '' } : base);
    for (const c of index.childrenOf(src.id)) if (!c.archivedAt && c.status !== 'cancelled') walk(c, id);
  };
  walk(root, parentId);
  return out;
}

// 手で並べた順の鍵。前と後ろの間の値（どちらかが無ければ端に 1 つ足す）
export function sortKeyBetween(before, after) {
  const a = typeof before === 'number' && Number.isFinite(before) ? before : null;
  const b = typeof after === 'number' && Number.isFinite(after) ? after : null;
  if (a == null && b == null) return 0;
  if (a == null) return b - 1;
  if (b == null) return a + 1;
  return (a + b) / 2;
}
export const sortKeyAtEnd = siblings => (siblings?.length ? Math.max(...siblings.map(s => s.sortKey ?? 0)) + 1 : 0);

// リストの行（階層の木を上から並べる）。
// opts: roots（始まりの行の並び。プロジェクトなら index.rootsOf(id)）・collapsed（閉じた行の id の Set）・
//   match（絞り込みに当たった id の Set。無ければ全部。当たった物と、その上の親だけを出す）・showArchived・foldDone（完了した物をたたむ）
// 返す物: rows = [{ item, depth, hasChildren, open, progress, dim（絞り込みに当たらず、木を保つために出した親）, foldedDone（たたんだ完了の子の数） }]・foldedDone（いちばん上でたたんだ数）
export function listRows(index, { roots, collapsed = new Set(), match = null, showArchived = false, foldDone = false } = {}) {
  const shown = i => (showArchived || !i.archivedAt);
  const keep = new Set();
  if (match) for (const id of match) { keep.add(id); for (const a of ancestorsOf(index, id)) keep.add(a.id); }
  const pass = i => shown(i) && (!match || keep.has(i.id));
  const rows = [];
  const walk = (list, depth) => {
    let folded = 0;
    for (const item of list) {
      if (!pass(item)) continue;
      if (foldDone && item.status === 'done' && item.kind === 'task') { folded += 1; continue; }
      const kids = index.childrenOf(item.id).filter(pass);
      const open = !collapsed.has(item.id);
      const r = { item, depth, hasChildren: kids.length > 0, open, progress: progressOfItem(index, item.id), dim: !!match && !match.has(item.id), foldedDone: 0 };
      rows.push(r);
      if (kids.length && open) r.foldedDone = walk(kids, depth + 1);
    }
    return folded;
  };
  const foldedDone = walk(roots || [], 1);
  return { rows, foldedDone };
}

// カンバン（列は状態。予定・取りやめ・しまった物は出さない）。札に親の名前と、子があれば完了率を付ける
export function kanbanColumns(index, items, columns = ['todo', 'doing', 'waiting', 'done']) {
  const out = Object.fromEntries(columns.map(c => [c, []]));
  for (const item of items || []) {
    if (item.kind !== 'task' || item.archivedAt || !Object.hasOwn(out, item.status)) continue;
    const parent = item.parentId ? index.get(item.parentId) : null;
    out[item.status].push({ item, parentTitle: parent?.title ?? null, progress: progressOfItem(index, item.id) });
  }
  return out;
}
