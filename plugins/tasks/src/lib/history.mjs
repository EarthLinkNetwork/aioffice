// 履歴（誰が・いつ・何を）の形と、取り消し。DB も通信も使わない。
// 履歴の 1 行: { id, seq, opId, projectId, itemId, actorUserId, via, action, oldValue, newValue, targetUserId, undoneAt, createdAt }
// まとめて変えた 1 回は同じ opId を持ち、1 つの操作として戻る。oldValue・newValue は変えた欄だけ（{ status: 'todo' } など）

// action の名前（表の CHECK は小文字と _ だけ）。undo: 戻せるか
export const HISTORY = Object.freeze({
  add: { undo: true }, // 足した（戻す = しまう）
  edit: { undo: true }, // 題・メモ・期日・優先度・繰り返し・日時・場所・並び順
  status: { undo: true },
  assign: { undo: true }, // 人の担当（targetUserId = 新しい担当。外した時は前の担当）
  labels: { undo: true },
  move: { undo: true }, // 親の付け替え・別のプロジェクトへ（projectId・parentId・sortKey）
  archive: { undo: true },
  restore: { undo: true },
  comment: { undo: false },
  file_add: { undo: false },
  file_off: { undo: false },
  remind: { undo: false },
  share_add: { undo: false }, // targetUserId = 相手
  share_role: { undo: false },
  share_end: { undo: false },
  share_end_unassign: { undo: false }, // 公開をやめたため担当を外した
  handoff: { undo: false }, // AI の担当に渡した
  handoff_done: { undo: false },
  suggestion_accept: { undo: false },
  project_add: { undo: false },
  project_edit: { undo: false },
  project_archive: { undo: false },
  project_restore: { undo: false },
  undo: { undo: false },
});
export const HISTORY_ACTIONS = Object.freeze(Object.keys(HISTORY));
// 物の欄を変える（updatedAt を進める）操作。コメント・添付・お知らせ・AI への引き渡しは欄を変えないので入れない
const CHANGES_ITEM = new Set(['add', 'edit', 'status', 'assign', 'labels', 'move', 'archive', 'restore', 'share_end_unassign', 'suggestion_accept', 'undo']);
export const changesItem = action => CHANGES_ITEM.has(action);

const refuse = (code, reason, extra = {}) => ({ ok: false, status: 409, code, reason, ...extra });
// 取り消し: 自分の直前の操作を 1 つ戻す。
// events: その人に見える履歴（古い順でも新しい順でもよい。seq で並べ直す）。userId: 取り消す人
// 決まり: 自分の、まだ戻していない、いちばん新しい操作（opId）を選ぶ。その操作に戻せない種類が混じれば戻さない。
//   その操作の後に、ほかの人が同じ物を変えていた時は戻さず、理由を出す。
// 返す物: { ok: true, opId, steps: [{ itemId, patch（oldValue を書き戻す）か archive: true（足した物をしまう）か restore: true }], eventIds }
export function undoPlan(events, { userId }) {
  const all = [...(events || [])].sort((a, b) => Number(a.seq) - Number(b.seq));
  const mine = all.filter(e => e.actorUserId === userId && !e.undoneAt && e.action !== 'undo');
  if (!mine.length) return { ok: false, status: 404, code: 'nothing_to_undo', reason: 'nothing to undo' };
  const opId = mine[mine.length - 1].opId;
  const op = mine.filter(e => e.opId === opId);
  const blocked = op.find(e => !HISTORY[e.action]?.undo);
  if (blocked) return refuse('not_undoable', 'this kind of change cannot be undone', { action: blocked.action });
  const lastSeq = Math.max(...op.map(e => Number(e.seq)));
  const touched = new Set(op.map(e => e.itemId).filter(Boolean));
  const later = all.find(e => Number(e.seq) > lastSeq && e.actorUserId !== userId && touched.has(e.itemId) && !e.undoneAt);
  if (later) return refuse('changed_by_other', 'someone else changed it after you', { itemId: later.itemId, byUserId: later.actorUserId });
  // 新しい順に戻す（同じ物を 2 回変えた操作でも、最初の値に戻る）
  const steps = [...op].reverse().map(e => {
    if (e.action === 'add') return { itemId: e.itemId, archive: true };
    if (e.action === 'archive') return { itemId: e.itemId, restore: true };
    if (e.action === 'restore') return { itemId: e.itemId, archive: true };
    return { itemId: e.itemId, patch: { ...(e.oldValue || {}) } };
  });
  return { ok: true, opId, steps, eventIds: op.map(e => e.id) };
}
// 「取り消す」に出す 1 行の材料（直前の操作の種類と件数）。無ければ null
export function lastOpOf(events, { userId }) {
  const mine = [...(events || [])].filter(e => e.actorUserId === userId && !e.undoneAt && e.action !== 'undo').sort((a, b) => Number(a.seq) - Number(b.seq));
  if (!mine.length) return null;
  const opId = mine[mine.length - 1].opId;
  const op = mine.filter(e => e.opId === opId);
  return { opId, action: op[op.length - 1].action, count: new Set(op.map(e => e.itemId)).size, undoable: op.every(e => HISTORY[e.action]?.undo) };
}
// 見ていた版（rowVersion = 物の updatedAt）より、今の物が新しいか
export const isStale = (updatedAt, rowVersion) => typeof rowVersion === 'string' && !!rowVersion && !!updatedAt && String(updatedAt) > rowVersion;
// 見ていた版より後に、ほかの人が物の欄を変えた履歴のうち、並びの先頭の 1 つ（自分の変更の続き・コメントなどは数えない）。無ければ null
// 欄を変えた履歴の createdAt は、その変更でできた版と同じ時刻（store の insertEvents）。見ていた版そのものの変更は「後」にならない
export const laterByOther = (events, { userId, rowVersion }) => (events || []).find(e => changesItem(e.action) && String(e.createdAt ?? '') > rowVersion && e.actorUserId !== userId) || null;
// 変えた欄だけの old / new（同じ値の欄は落とす）。変わっていなければ null
export function diffOf(before, patch) {
  const oldValue = {}; const newValue = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (JSON.stringify(before?.[k] ?? null) === JSON.stringify(v ?? null)) continue;
    oldValue[k] = before?.[k] ?? null; newValue[k] = v ?? null;
  }
  return Object.keys(newValue).length ? { oldValue, newValue } : null;
}
