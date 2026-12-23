export const CLOSED_CHILD = Object.freeze(['done', 'cancelled']);
// 子を探すために in_progress の一覧とは別に読む状態（閉じていない状態の残り全部。状態ごとに読む・ask-alert.mjs と同じ並び）
export const CHILD_LIST_STATUSES = Object.freeze(['backlog', 'todo', 'in_review', 'blocked']);
// 閉じていない子を持つ課題の id の集合（issues: 子を探す課題の一覧。in_progress と CHILD_LIST_STATUSES を渡す）
export function waitingParents(issues) {
  return new Set((issues || []).filter(i => i && i.parentId && !CLOSED_CHILD.includes(i.status)).map(i => i.parentId));
}
