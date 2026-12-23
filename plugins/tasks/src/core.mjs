// 書く操作の中身。人の口（routes-human.mjs）と秘書の口（routes-agent.mjs）は、同じ操作をここの同じ関数で行う（写し書きをしない）。
// 口の側が持つのは、だれの名前で（scope）・どこから（via）・答えの返し方だけ。役の確かめ・置き場・担当・ラベル・履歴・予定の履歴はここ。
// req は口ごとの「だれが・どこから」: { scope, roster, input: { companyId }, via: 'screen' | 'secretary' }
// op は 1 回の操作: makeOp が作る { opId, rid, plan }。plan は書く前に予定の履歴を ops に置く（止まった時に見張りが埋める。仕様 7）
import { can, audienceOf, moveCheck, assignCheck, shareCheck, unassignOnShareEnd, statusAction, isUserId, DENY_NOT_FOUND } from './lib/guard.mjs';
import { rowId } from './lib/keys.mjs';
import { checkItemInput, isId, LIMITS } from './lib/shape.mjs';
import { indexItems, checkPlacement, flattenTreeInput, sortKeyAtEnd, subtreeIds, heightOf, depthOf } from './lib/tree.mjs';
import { undoPlan, diffOf } from './lib/history.mjs';
import { nextTaskOf } from './lib/recur.mjs';
import { jstDate, toMs } from './lib/dates.mjs';
import { deadlineLine } from './lib/deadline.mjs';

export const HANDOFF_ORIGIN = 'plugin:aioffice.tasks:handoff';
// 書き途中のまま止まった操作を、同じ opId の送り直しが引き取るまでの時間
export const RETAKE_MS = 30 * 1000;

export const badD = (field, reason = 'bad value') => ({ ok: false, status: 400, code: 'bad_input', field, reason });
export const forbidden = reason => ({ ok: false, status: 403, code: 'forbidden', reason });
const has = (o, k) => !!o && Object.hasOwn(o, k);
const uniq = list => [...new Set(list)];
// bridge: スマホアプリから仲立ちの口（bridge.mjs）を通った物
export const viaOf = req => (req?.via === 'secretary' ? 'secretary' : req?.via === 'bridge' ? 'bridge' : 'screen');

// ---- 1 回の操作と履歴 ----
// 予定の履歴は、その操作の中で書く予定の物を全部ためて置く（まとめて変える時も、止まった所までの全部が埋まる）
export function makeOp(req, deps, opId) {
  const s = deps.store; const userId = req.scope.userId;
  const op = { opId, rid: (n, what) => rowId(deps.hash, userId, opId, n, what), planned: [] };
  op.plan = list => {
    if (!list?.length) return 0;
    const ids = new Set(op.planned.map(e => e.id));
    for (const e of list.map(x => mkEvent(req, op, x))) if (!ids.has(e.id)) op.planned.push(e);
    return typeof s.planOp === 'function' ? s.planOp(userId, opId, { events: op.planned }) : 0;
  };
  return op;
}
// 履歴の 1 行（id は opId と物と種類から決まる。同じ操作のやり直しは同じ id）。秘書が変えた物は via secretary・actor は頼んだ人
export const mkEvent = (req, op, e) => ({
  id: op.rid(`${e.itemId || e.projectId}|${e.action}|${e.key ?? ''}`, 'event'), opId: op.opId, projectId: e.projectId, itemId: e.itemId ?? null,
  actorUserId: req.scope.userId, via: viaOf(req), action: e.action, oldValue: e.oldValue ?? null, newValue: e.newValue ?? null, targetUserId: e.targetUserId ?? null,
});
export const writeEvents = (req, deps, op, list) => (list.length ? deps.store.insertEvents(list.map(e => mkEvent(req, op, e))) : 0);

// 書けた行が 0 の時: 見えなくなったか、役が足りなくなったか
export async function refuseAfter(req, deps, itemId) {
  const got = await deps.store.getItem(req.scope, itemId);
  if (!got) return DENY_NOT_FOUND;
  return forbidden(got.role === 'view' ? 'view_only' : got.role === 'edit' ? 'owner_only' : 'changed_by_other');
}
export async function audienceFor(req, deps, project, cache) {
  const key = `aud:${project.id}`;
  if (cache?.has(key)) return cache.get(key);
  const a = audienceOf(project, await deps.store.projectShares(req.scope, [project.id]), req.roster);
  cache?.set(key, a);
  return a;
}
export async function treeIndex(req, deps, projectId, cache) {
  const key = `tree:${projectId}`;
  if (cache?.has(key)) return cache.get(key);
  const idx = indexItems(await deps.store.projectTree(req.scope, projectId));
  cache?.set(key, idx);
  return idx;
}
export async function ownerLabelIds(req, deps, ownerUserId, cache) {
  const key = 'labels';
  if (!cache?.has(key)) cache?.set(key, await deps.store.labelsOfOwners(req.scope));
  const all = cache ? cache.get(key) : await deps.store.labelsOfOwners(req.scope);
  return new Set(all.filter(l => l.ownerUserId === ownerUserId).map(l => l.id));
}
export function checkLabelIds(v, field = 'labelIds') {
  if (!Array.isArray(v) || v.length > 50 || !v.every(isId)) return badD(field, 'a list of label ids is needed');
  return { ok: true, value: uniq(v) };
}

// ---- 担当に渡した課題へひと言（取りやめ・しまった時。課題は閉じない） ----
export async function noteHandoff(req, deps, itemId, text) {
  try {
    const h = await deps.store.openHandoff(req.scope, itemId);
    if (h?.issueId) await deps.ctx.issues.createComment(h.issueId, text, h.companyId);
  } catch (e) { deps.warn?.('tasks: could not write to the handed-off issue', { error: String(e?.message || e).slice(0, 200) }); }
}

// ---- 1 件を変える（変える・まとめて変える・状態・担当・ラベル・しまう・親の付け替え・取り消し） ----
export const EDIT_KEYS = Object.freeze(['title', 'note', 'priority', 'recur', 'startDate', 'dueDate', 'dueTime', 'startsAt', 'endsAt', 'allDay', 'location', 'sortKey']);
export const INPUT_KEYS = Object.freeze(['title', 'note', 'priority', 'recur', 'startDate', 'dueDate', 'dueTime', 'startsAt', 'endsAt', 'allDay', 'location', 'status', 'assigneeUserId']);
const pickDiff = (diff, keys) => {
  if (!diff) return null;
  const o = {}; const n = {};
  for (const k of keys) if (has(diff.newValue, k)) { o[k] = diff.oldValue[k]; n[k] = diff.newValue[k]; }
  return Object.keys(n).length ? { oldValue: o, newValue: n } : null;
};
// opts.dryRun: 確かめだけをして書かない（取り消しの「先に全部を確かめる」）。opts.events: 履歴を書くか（取り消しは書かない）
export async function patchCore(req, deps, op, got, b, { cache = new Map(), dryRun = false, events = true } = {}) {
  const s = deps.store; const { scope, roster } = req;
  const it = got.item; const role = got.role;
  const who = { role, assignee: !!it.assigneeUserId && it.assigneeUserId === scope.userId };
  const fields = {};
  for (const k of INPUT_KEYS) if (has(b, k)) fields[k] = b[k];
  const chk = checkItemInput(fields, { kind: it.kind });
  if (!chk.ok) return chk;
  const v = { ...chk.value };
  if (has(b, 'sortKey')) { if (typeof b.sortKey !== 'number' || !Number.isFinite(b.sortKey)) return badD('sortKey'); v.sortKey = b.sortKey; }
  const dueDate = has(v, 'dueDate') ? v.dueDate : it.dueDate;
  if (has(v, 'dueTime') && v.dueTime && !dueDate) return badD('dueTime', 'a time needs a date');
  if (has(v, 'dueDate') && v.dueDate == null && it.dueTime && !has(v, 'dueTime')) v.dueTime = null;
  if (it.kind === 'event') {
    const st = has(v, 'startsAt') ? v.startsAt : it.startsAt; const en = has(v, 'endsAt') ? v.endsAt : it.endsAt;
    if (st && en && Date.parse(en) < Date.parse(st)) return badD('endsAt', 'the end is before the start');
  }
  const checks = [];
  if (EDIT_KEYS.some(k => has(v, k))) checks.push(can('item_edit', who));
  if (has(v, 'status')) checks.push(can(statusAction(it.status, v.status), who));
  let labels = null;
  if (has(b, 'labelIds')) {
    const l = checkLabelIds(b.labelIds); if (!l.ok) return l;
    checks.push(can('label_toggle', who));
    labels = l.value;
  }
  if (has(b, 'parentId')) {
    if (b.parentId != null && !isId(b.parentId)) return badD('parentId');
    checks.push(can('item_reparent', who));
  }
  if (has(b, 'archived')) { if (typeof b.archived !== 'boolean') return badD('archived', 'true or false'); checks.push(can('item_archive', who)); }
  if (has(v, 'assigneeUserId') && v.assigneeUserId !== it.assigneeUserId) {
    if (it.kind !== 'task' && v.assigneeUserId != null) return badD('assigneeUserId', 'only a task has a person in charge');
    checks.push(assignCheck({ role, audience: got.project ? await audienceFor(req, deps, { id: it.projectId, ownerUserId: got.project.ownerUserId, isInbox: got.project.isInbox }, cache) : [], assigneeUserId: v.assigneeUserId, roster }));
  }
  const refused = checks.find(c => !c.ok);
  if (refused) return refused;
  // 置き場と、プロジェクトの持ち主のラベルか（役を確かめた後に読む）
  if (has(b, 'parentId') && (b.parentId ?? null) !== (it.parentId ?? null)) {
    const index = await treeIndex(req, deps, it.projectId, cache);
    const pl = checkPlacement({ index, item: it, parentId: b.parentId ?? null, projectId: it.projectId, height: heightOf(index, it.id) });
    if (!pl.ok) return pl;
  }
  if (labels) {
    const owned = await ownerLabelIds(req, deps, got.project?.ownerUserId ?? it.projectOwnerUserId, cache);
    if (!labels.every(l => owned.has(l) || (it.labelIds || []).includes(l))) return badD('labelIds', 'only labels of the project owner');
  }
  if (dryRun) return { ok: true, changed: false };
  const colPatch = { ...v };
  if (has(b, 'parentId')) colPatch.parentId = b.parentId ?? null;
  if (has(b, 'archived')) colPatch.archived = b.archived;
  const before = { ...it, archived: !!it.archivedAt };
  const diff = diffOf(before, colPatch);
  const cur = it.labelIds || [];
  const add = labels ? labels.filter(l => !cur.includes(l)) : [];
  const remove = labels ? cur.filter(l => !labels.includes(l)) : [];
  const E = [];
  const ed = pickDiff(diff, EDIT_KEYS); if (ed) E.push({ action: 'edit', ...ed });
  const st = pickDiff(diff, ['status']); if (st) E.push({ action: 'status', ...st });
  const as = pickDiff(diff, ['assigneeUserId']); if (as) E.push({ action: 'assign', ...as, targetUserId: as.newValue.assigneeUserId || as.oldValue.assigneeUserId });
  const mv = pickDiff(diff, ['parentId']); if (mv) E.push({ action: 'move', ...mv });
  const ar = pickDiff(diff, ['archived']); if (ar) E.push({ action: ar.newValue.archived ? 'archive' : 'restore', ...ar });
  if (add.length || remove.length) E.push({ action: 'labels', oldValue: { labelIds: cur }, newValue: { labelIds: labels } });
  // しまう・戻すは下の木も一緒に（仕様 2 の 6）。しまう時は、まだしまっていない下の物を全部。
  // 戻す時は、親と一緒にしまった物（親のしまった時刻より後にしまった物）だけ。親より先に 1 つだけしまっていた物は戻さない。
  // 下の物にも 1 つずつ履歴を残す（同じ操作なので、取り消しは木ごと戻る）。取り消しの中（events: false）は履歴の 1 行ずつが戻すので広げない
  const cascade = [];
  if (ar && events) {
    const index = await treeIndex(req, deps, it.projectId, cache);
    const since = toMs(it.archivedAt);
    for (const id of subtreeIds(index, it.id)) {
      const d = index.get(id);
      if (id === it.id || !d) continue;
      if (ar.newValue.archived ? !d.archivedAt : (d.archivedAt && (since == null || (toMs(d.archivedAt) ?? 0) >= since))) cascade.push(d);
    }
  }
  const EV = events ? [
    ...E.map(e => ({ projectId: it.projectId, itemId: it.id, ...e })),
    ...cascade.map(d => ({ projectId: it.projectId, itemId: d.id, action: ar.newValue.archived ? 'archive' : 'restore', oldValue: { archived: !ar.newValue.archived }, newValue: { archived: ar.newValue.archived } })),
  ] : [];
  if (EV.length) await op.plan?.(EV);
  if (diff) {
    const changed = Object.fromEntries(Object.keys(diff.newValue).map(k => [k, colPatch[k]]));
    // 見るだけの担当は状態だけ（store も状態のほかの欄を断る）
    const n = await s.patchItem(scope, it.id, changed, { asAssignee: role === 'view',
      attachAt: req.via==='bridge' && changed.parentId ? b.orphanAt : undefined });
    if (!n) return refuseAfter(req, deps, it.id);
  } else if (add.length || remove.length) {
    // ラベルだけの変更も物の updated_at を進める（止まった時に見張りが予定の履歴を埋められるように）
    const n = await s.patchItem(scope, it.id, {}, { touch: true });
    if (!n) return refuseAfter(req, deps, it.id);
  }
  if (add.length || remove.length) await s.setLabels(scope, it.id, add, remove);
  for (const d of cascade) await s.patchItem(scope, d.id, { archived: ar.newValue.archived }, {});
  if (EV.length) await writeEvents(req, deps, op, EV);
  // 繰り返しのタスクを完了にした: 次の回を 1 件（元の id と回の日付が鍵）。完了にできた人（見るだけの担当も）が足せる
  let nextItem = null;
  if (st?.newValue.status === 'done' && it.kind === 'task' && it.recur) {
    const nx = nextTaskOf(it, { today: jstDate(deps.now()) });
    if (nx) {
      const row = { ...nx.fields, id: op.rid(`${it.id}|next`, 'item'), recurOriginId: nx.recurOriginId, recurDate: nx.recurDate };
      await s.insertItems(scope, it.projectId, [row], { via: viaOf(req), asAssigneeOf: role === 'view' ? it.id : null });
      const made = await s.getOccurrence(scope, nx.recurOriginId, nx.recurDate);
      if (made?.id === row.id) {
        if (row.labelIds?.length) await s.addLabels(scope, row.labelIds.map(l => [made.id, l]));
        if (events) await writeEvents(req, deps, op, [{ projectId: it.projectId, itemId: made.id, action: 'add', newValue: { title: made.title, kind: 'task' } }]);
      }
      nextItem = made;
    }
  }
  if (st?.newValue.status === 'cancelled' || ar?.newValue.archived === true) await noteHandoff(req, deps, it.id, 'このタスクは「予定とタスク」で取りやめ・しまわれました。課題をどうするかは人が決めてください。');
  if (ar?.newValue.archived === true) for (const d of cascade.filter(x => x.kind === 'task')) await noteHandoff(req, deps, d.id, 'このタスクは、親と一緒に「予定とタスク」でしまわれました。課題をどうするかは人が決めてください。');
  return { ok: true, changed: !!(diff || add.length || remove.length), statusChanged: !!st, nextItem };
}

// ---- 木ごと別のプロジェクトへ（移す・まとめて移す・取り消し） ----
// 移した先で見えない人の担当を外し、先の持ち主の物でないラベルを外す。外したラベルは移動の履歴に残す（取り消しで戻す）
export async function moveCore(req, deps, op, got, dst, parentId, { confirm = false, events = true, dryRun = false, sortKey = null } = {}) {
  const s = deps.store; const { scope, roster } = req; const it = got.item;
  if (dst.id === it.projectId) return badD('projectId', 'already in this project');
  const srcP = { id: it.projectId, ownerUserId: got.project.ownerUserId, isInbox: got.project.isInbox };
  const shares = await s.projectShares(scope, [it.projectId, dst.id]);
  const srcAud = audienceOf(srcP, shares, roster); const dstAud = audienceOf(dst, shares, roster);
  const mc = moveCheck({ srcRole: got.role, dstRole: dst.role, srcAudience: srcAud, dstAudience: dstAud });
  if (!mc.ok) return mc;
  const srcIdx = indexItems(await s.projectTree(scope, it.projectId));
  const ids = subtreeIds(srcIdx, it.id);
  if (mc.needsConfirm && !confirm) return { ok: false, status: 409, code: 'needs_confirm', reason: 'more people will see this', gained: mc.gained.map(u => ({ userId: u, name: roster.nameOf(u) ?? null })), what: { projectId: dst.id, projectName: dst.name, items: ids.length } };
  const dstIdx = indexItems(await s.projectTree(scope, dst.id));
  const pl = checkPlacement({ index: dstIdx, item: { kind: it.kind }, parentId, projectId: dst.id, height: heightOf(srcIdx, it.id) });
  if (!pl.ok) return pl;
  if (dryRun) return { ok: true, ids, gained: mc.gained };
  const siblings = parentId ? dstIdx.childrenOf(parentId) : dstIdx.rootsOf(dst.id);
  // 移した先で見えない人の担当は外す
  const dstIds = new Set(dstAud.map(a => a.userId));
  const lost = ids.map(id => srcIdx.get(id)).filter(r => r?.assigneeUserId && !dstIds.has(r.assigneeUserId));
  // 持ち主が変わる移動では、元の持ち主のラベルは全部外れる（ラベルは持ち主の集まり）
  const dropped = got.project.ownerUserId !== dst.ownerUserId ? ids.flatMap(id => (srcIdx.get(id)?.labelIds || []).map(l => [id, l])) : [];
  const EV = events ? [
    { projectId: dst.id, itemId: it.id, action: 'move', oldValue: { projectId: it.projectId, parentId: it.parentId ?? null, sortKey: it.sortKey ?? 0, labels: dropped }, newValue: { projectId: dst.id, parentId } },
    ...lost.map(r => ({ projectId: dst.id, itemId: r.id, action: 'assign', oldValue: { assigneeUserId: r.assigneeUserId }, newValue: { assigneeUserId: null }, targetUserId: r.assigneeUserId })),
  ] : [];
  if (EV.length) await op.plan?.(EV);
  const n = await s.moveTree(scope, ids, it.projectId, dst.id, it.id, parentId);
  if (!n) return refuseAfter(req, deps, it.id);
  await s.patchItem(scope, it.id, { sortKey: typeof sortKey === 'number' && Number.isFinite(sortKey) ? sortKey : sortKeyAtEnd(siblings) });
  await s.dropForeignLabels(scope, ids);
  for (const u of uniq(lost.map(r => r.assigneeUserId))) await s.unassignUser(scope, dst.id, u, lost.filter(r => r.assigneeUserId === u).map(r => r.id));
  if (EV.length) await writeEvents(req, deps, op, EV);
  return { ok: true, ids, gained: mc.gained, changed: true };
}

// ---- 親・子・孫をまとめて足す（人の木の登録・秘書の登録） ----
// project: { id, role, ownerUserId, isInbox }。nodes: { title, kind, …, labelIds?, children? }（題の言葉の期日・名前の担当は口が先に直す）
// suggest: 手で足したタスクに、次の見張りのまとめで秘書が提案を書く印を付けるか（仕様 54。秘書が足した物は付けない）
export async function insertTreeCore(req, deps, op, project, parentId, nodes, { suggest = true } = {}) {
  const s = deps.store; const { scope, roster } = req;
  const c = can('item_add', { role: project.role }); if (!c.ok) return c;
  if (parentId != null && !isId(parentId)) return badD('parentId');
  const index = indexItems(await s.projectTree(scope, project.id));
  if (parentId && !index.get(parentId)) return DENY_NOT_FOUND;
  const parentDepth = parentId ? depthOf(index, parentId) ?? 0 : 0;
  const fl = flattenTreeInput(nodes, { startDepth: parentDepth + 1 }); if (!fl.ok) return fl;
  const height = Math.max(...fl.rows.map(r => r.depth)) - parentDepth;
  const pl = checkPlacement({ index, item: { kind: fl.rows[0]?.input?.kind === 'event' ? 'event' : 'task' }, parentId, projectId: project.id, height }); if (!pl.ok) return pl;
  const audience = await audienceFor(req, deps, project);
  const owned = await ownerLabelIds(req, deps, project.ownerUserId);
  const ids = fl.rows.map(r => op.rid(r.n, 'item'));
  const base = sortKeyAtEnd(parentId ? index.childrenOf(parentId) : index.rootsOf(project.id));
  const rows = []; const pairs = []; const E = [];
  for (const r of fl.rows) {
    const kind = r.input.kind === 'event' ? 'event' : 'task';
    const input = { ...r.input }; delete input.kind; delete input.labelIds; delete input.children;
    const chk = checkItemInput(input, { kind, create: true }); if (!chk.ok) return { ...chk, index: r.n };
    if (chk.value.assigneeUserId) { const a = assignCheck({ role: project.role, audience, assigneeUserId: chk.value.assigneeUserId, roster }); if (!a.ok) return { ...a, index: r.n }; }
    if (r.input.labelIds != null) {
      const l = checkLabelIds(r.input.labelIds); if (!l.ok) return { ...l, index: r.n };
      if (!l.value.every(x => owned.has(x))) return badD('labelIds', 'only labels of the project owner');
      for (const x of l.value) pairs.push([ids[r.n], x]);
    }
    rows.push({ ...chk.value, id: ids[r.n], kind, parentId: r.parentN == null ? parentId : ids[r.parentN], sortKey: r.parentN == null ? base + r.n : r.n, suggestState: suggest && kind === 'task' && r.parentN == null ? 'waiting' : 'none' });
    E.push({ projectId: project.id, itemId: ids[r.n], action: 'add', newValue: { title: chk.value.title, kind } });
    if (chk.value.assigneeUserId) E.push({ projectId: project.id, itemId: ids[r.n], action: 'assign', oldValue: { assigneeUserId: null }, newValue: { assigneeUserId: chk.value.assigneeUserId }, targetUserId: chk.value.assigneeUserId });
  }
  await op.plan(E);
  const n = await s.insertItems(scope, project.id, rows, { via: viaOf(req) });
  if (!n) {
    // 同じ操作のやり直しで、行が前の回に入っている時は 0 が返る。読み直して全部あればそのまま進む
    const again = await s.getItems(scope, ids);
    if (again.length !== ids.length) return (await s.getProject(scope, project.id)) ? forbidden('view_only') : DENY_NOT_FOUND;
  }
  if (pairs.length) await s.addLabels(scope, pairs);
  await writeEvents(req, deps, op, E);
  return { ok: true, ids };
}

// ---- 時刻のお知らせ（知らせる相手は本人） ----
export async function reminderCore(req, deps, op, got, b) {
  const s = deps.store; const id = got.item.id;
  const c = can('item_edit', { role: got.role, assignee: got.item.assigneeUserId === req.scope.userId }); if (!c.ok) return c;
  const hasAt = b?.remindAt != null; const hasBefore = b?.minutesBefore != null;
  if (hasAt === hasBefore) return badD('remindAt', 'give remindAt or minutesBefore');
  let remindAt = null; let minutesBefore = null;
  if (hasAt) { const m = toMs(b.remindAt); if (m == null) return badD('remindAt', 'a date and time is needed'); remindAt = new Date(m).toISOString(); }
  if (hasBefore) {
    if (got.item.kind !== 'event') return badD('minutesBefore', 'only an event has a start');
    if (!Number.isInteger(b.minutesBefore) || b.minutesBefore < 0 || b.minutesBefore > LIMITS.remindBeforeMaxMin) return badD('minutesBefore', 'a whole number of minutes up to 7 days');
    minutesBefore = b.minutesBefore;
  }
  const rid = op.rid(0, `reminder|${id}`);
  const E = [{ projectId: got.item.projectId, itemId: id, action: 'remind', key: rid, newValue: { reminderId: rid, remindAt, minutesBefore } }];
  await op.plan(E);
  if (!(await s.putReminder(req.scope, { id: rid, itemId: id, remindAt, minutesBefore })) && !(await s.reminders(req.scope, [id])).some(r => r.id === rid)) return refuseAfter(req, deps, id);
  await writeEvents(req, deps, op, E);
  return { ok: true, changed: true, reminder: { id: rid, itemId: id, remindAt, minutesBefore } };
}

// ---- 公開の相手（持ち主だけ。足す時は先に確かめる） ----
// project: getProject の答え（role つき）
export async function shareSetCore(req, deps, op, p, { userId, role = 'view', confirm = false }) {
  const s = deps.store;
  const shares = await s.projectShares(req.scope, [p.id]);
  const audience = audienceOf(p, shares, req.roster);
  const chk = shareCheck({ role: p.role, project: p, audience, targetUserId: userId, shareRole: role, roster: req.roster });
  if (!chk.ok) return chk;
  if (chk.needsConfirm && !confirm) {
    const items = (await s.projectTree(req.scope, p.id)).filter(i => !i.archivedAt).length;
    return { ok: false, status: 409, code: 'needs_confirm', reason: 'more people will see this', gained: chk.gained.map(u => ({ userId: u, name: req.roster.nameOf(u) ?? null })), what: { projectId: p.id, projectName: p.name, items } };
  }
  const prev = shares.find(x => x.userId === userId && req.roster.has(x.userId));
  if (!(await s.putShare(req.scope, p.id, userId, role))) return DENY_NOT_FOUND;
  if (!prev) await writeEvents(req, deps, op, [{ projectId: p.id, action: 'share_add', key: userId, newValue: { role }, targetUserId: userId }]);
  else if (prev.role !== role) await writeEvents(req, deps, op, [{ projectId: p.id, action: 'share_role', key: userId, oldValue: { role: prev.role }, newValue: { role }, targetUserId: userId }]);
  return { ok: true, changed: true, gained: chk.gained, audience: audienceOf(p, await s.projectShares(req.scope, [p.id]), req.roster) };
}
// 公開をやめる: 1. 公開の行を消す（その時から相手に見えない）→ 2. 相手が担当の物を担当なしに → 3. 履歴
export async function shareEndCore(req, deps, op, p, target) {
  const s = deps.store;
  const c = can('share_manage', { role: p.role }); if (!c.ok) return c;
  if (!isUserId(target)) return badD('userId', 'unknown person');
  const existed = (await s.projectShares(req.scope, [p.id])).some(x => x.userId === target);
  const tree = await s.projectTree(req.scope, p.id);
  const ids = unassignOnShareEnd(tree, target);
  await s.endShare(req.scope, p.id, target);
  if (ids.length) await s.unassignUser(req.scope, p.id, target, ids);
  if (existed || ids.length) {
    await writeEvents(req, deps, op, [
      { projectId: p.id, action: 'share_end', key: target, targetUserId: target },
      ...ids.map(itemId => ({ projectId: p.id, itemId, action: 'share_end_unassign', oldValue: { assigneeUserId: target }, newValue: { assigneeUserId: null }, targetUserId: target })),
    ]);
  }
  return { ok: true, changed: existed || ids.length > 0, existed, unassigned: ids.length, audience: audienceOf(p, await s.projectShares(req.scope, [p.id]), req.roster) };
}

// ---- AI の担当に渡す（写すのは 題・メモ・期日だけ。仕様 30・31） ----
export const handoffCopies = it => ({ title: it.title, note: it.note ?? '', deadlineLine: it.kind === 'task' ? deadlineLine(it.dueDate, it.dueTime) : null });
export function handoffText(it) {
  const lines = [];
  const dl = deadlineLine(it.dueDate, it.dueTime);
  if (dl) lines.push(dl, '');
  lines.push(it.title);
  if (it.note) lines.push('', it.note);
  lines.push('', '（予定とタスクから渡された件です）');
  return lines.join('\n');
}
// 本体の課題の作り方（人の口と秘書の口の両方がこれを使う。優先度・コメント・添付・子は写さない）
export const handoffIssueInput = ({ companyId, item, agentId, originId, actorUserId, actorRunId = null }) => ({
  companyId, title: String(item.title).slice(0, 240), description: handoffText(item), status: 'todo',
  assigneeAgentId: agentId, originKind: HANDOFF_ORIGIN, originId, actor: actorRunId ? { actorUserId, actorRunId } : { actorUserId },
});
// 行を取る → 課題を探してから作る → 行を open に → 履歴。作れなかった時は行を failed にして放す（同じタスクを後で渡し直せる）
export async function handoffCore(req, deps, op, got, { agentId, actorRunId = null }) {
  const s = deps.store; const it = got.item; const companyId = req.input.companyId;
  const c = can('handoff_ai', { role: got.role }); if (!c.ok) return c;
  if (it.kind !== 'task') return badD('itemId', 'only a task can be handed to an agent');
  if (typeof agentId !== 'string' || !agentId) return badD('agentId', 'an agent is needed');
  let agent = null;
  try { agent = await deps.ctx.agents.get(agentId, companyId); } catch { agent = null; }
  if (!agent || agent.status === 'terminated') return badD('agentId', 'not an agent of this company');
  const hid = op.rid(0, 'handoff');
  if (!(await s.claimHandoff(req.scope, { id: hid, itemId: it.id, companyId, agentId, via: viaOf(req) }))) {
    const h = await s.openHandoff(req.scope, it.id);
    if (!h) return refuseAfter(req, deps, it.id);
    if (h.id !== hid) return { ok: true, changed: false, already: true, handoff: h, agentName: agent.name ?? null };
  }
  let issue = null;
  try {
    issue = ((await deps.ctx.issues.list({ companyId, originKind: HANDOFF_ORIGIN, originId: hid, limit: 5 })) || []).find(x => x?.originId === hid) || null;
    if (!issue) issue = await deps.ctx.issues.create(handoffIssueInput({ companyId, item: it, agentId, originId: hid, actorUserId: req.scope.userId, actorRunId }));
  } catch (e) {
    deps.warn?.('tasks: could not make the issue for an agent', { error: String(e?.message || e).slice(0, 200) });
    await s.setHandoff(req.scope, hid, { state: 'failed', closed: true });
    return { ok: false, status: 502, code: 'handoff_failed', reason: 'the issue could not be made' };
  }
  await s.setHandoff(req.scope, hid, { state: 'open', issueId: issue.id });
  await writeEvents(req, deps, op, [{ projectId: it.projectId, itemId: it.id, action: 'handoff', newValue: { handoffId: hid, agentId, companyId, issueId: issue.id } }]);
  return { ok: true, changed: true, handoff: { id: hid, state: 'open', agentId, agentName: agent.name ?? null, companyId, issueId: issue.id, identifier: issue.identifier ?? null } };
}

// ---- 取り消し（自分の直前の操作を 1 つ戻す） ----
// 戻す 1 手も、普通の変更と同じ core（patchCore・moveCore）に、元の値を入力として通す（欄ごとの役・担当・置き場の確かめが掛かる）。
// 先に全部を確かめ、1 つでも断られたら何も変えず、戻した印も付けない。mayGrow: 見える人が増える戻し方を受けてよいか（秘書の口の設定）
const isProjectMove = st => !!st.patch && has(st.patch, 'projectId');
export async function undoCore(req, deps, op, { target = null, mayGrow = true } = {}) {
  const s = deps.store; const { scope } = req;
  const mine = await s.lastOps(scope);
  if (!mine.length) return { ok: false, status: 404, code: 'nothing_to_undo', reason: 'nothing to undo' };
  const touched = uniq(mine.map(e => e.itemId).filter(Boolean));
  const later = touched.length ? await s.eventsAfter(scope, touched, Math.max(...mine.map(e => Number(e.seq)))) : [];
  const plan = undoPlan([...mine, ...later], { userId: scope.userId });
  if (!plan.ok) return plan;
  if (target != null && plan.opId !== target) return { ok: false, status: 409, code: 'stale_undo', reason: 'the last operation is not the one on the screen' };
  // 別のプロジェクトへの移動を先に戻す（移した先で外した担当・ラベルは、元へ戻した後に戻る）
  const steps = [...plan.steps.filter(isProjectMove), ...plan.steps.filter(x => !isProjectMove(x))];
  // 確かめの時は、移動で戻る木の物を、戻った後のプロジェクトに居る物として確かめる
  const relocate = new Map();
  for (const st of steps.filter(isProjectMove)) {
    const g = await s.getItem(scope, st.itemId); if (!g) return DENY_NOT_FOUND;
    if (st.patch.projectId === g.item.projectId) continue;
    for (const id of subtreeIds(await treeIndex(req, deps, g.item.projectId), g.item.id)) relocate.set(id, st.patch.projectId);
  }
  for (const st of steps) { const r = await undoStep(req, deps, op, st, { dryRun: true, relocate, mayGrow }); if (!r.ok) return r; }
  const done = [];
  for (const st of steps) {
    const r = await undoStep(req, deps, op, st, { dryRun: false, relocate: new Map(), mayGrow });
    if (!r.ok) return { ...r, partial: done.length };
    done.push(st.itemId);
  }
  await s.markUndone(scope, plan.eventIds);
  const first = mine.find(e => e.opId === plan.opId);
  await writeEvents(req, deps, op, [{ projectId: first.projectId, itemId: first.itemId, action: 'undo', newValue: { target: plan.opId } }]);
  return { ok: true, opId: plan.opId, itemIds: uniq(done) };
}
async function undoStep(req, deps, op, st, { dryRun, relocate, mayGrow }) {
  const s = deps.store; const { scope } = req;
  const g = await s.getItem(scope, st.itemId); if (!g) return DENY_NOT_FOUND;
  const c = can('undo', { role: g.role, assignee: g.item.assigneeUserId === scope.userId }); if (!c.ok) return c;
  if (st.archive || st.restore) return patchCore(req, deps, op, g, { archived: !!st.archive }, { dryRun, events: false });
  const p = { ...(st.patch || {}) };
  if (has(p, 'projectId')) {
    if (p.projectId !== g.item.projectId) {
      const dst = await s.getProject(scope, p.projectId); if (!dst) return DENY_NOT_FOUND;
      const m = await moveCore(req, deps, op, g, dst, p.parentId ?? null, { confirm: true, events: false, dryRun, sortKey: p.sortKey });
      if (!m.ok) return m;
      if (!mayGrow && m.gained?.length) return forbidden('not_yet_on_this_company');
      const pairs = (Array.isArray(p.labels) ? p.labels : []).filter(x => Array.isArray(x) && isId(x[0]) && isId(x[1]));
      if (!dryRun && pairs.length) await s.addLabels(scope, pairs);
      return { ok: true };
    }
    delete p.projectId;
  }
  delete p.labels;
  // 移動で元のプロジェクトへ戻る物は、戻った後の役・見える人で確かめる
  let got = g;
  const to = relocate.get(g.item.id);
  if (dryRun && to && to !== g.item.projectId) {
    const pp = await s.getProject(scope, to); if (!pp) return DENY_NOT_FOUND;
    got = { item: { ...g.item, projectId: pp.id, projectOwnerUserId: pp.ownerUserId }, role: pp.role, project: { id: pp.id, ownerUserId: pp.ownerUserId, isInbox: pp.isInbox, name: pp.name } };
  }
  const fields = Object.fromEntries(Object.entries(p).filter(([k]) => INPUT_KEYS.includes(k) || k === 'sortKey' || k === 'parentId' || k === 'labelIds'));
  if (!Object.keys(fields).length) return { ok: true };
  return patchCore(req, deps, op, got, fields, { dryRun, events: false });
}
