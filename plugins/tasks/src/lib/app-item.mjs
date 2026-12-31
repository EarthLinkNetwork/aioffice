// 口の答えの物（routes-human.mjs の itemOut）→ アプリの文書の物。仲立ちの口（bridge.mjs）と PC の画面が同じ変換を使う。
// 画面からも読むので、node の部品を import しない。
import { isMine, aiWaiting } from './filter.mjs';

const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
export const progressOut = p => (p ? { done: p.done, total: p.total, percent: p.percent, leafDone: p.leafDone, leafTotal: p.leafTotal, leafPercent: p.leafPercent, bar: !!p.bar, parentDoneOpen: p.parentDoneOpen || 0, askComplete: !!p.askComplete } : null);
// 押せるか（仕様 24 の表を口が数えた my.can を、アプリのボタンの分だけに縮める。守りは口の側）
const canOut = my => {
  const c = my?.can || {};
  return { status: !!c.item_status, edit: !!c.item_edit, comment: !!c.comment_add, archive: !!c.item_archive, labels: !!c.label_toggle, assign: !!c.assign_user, add: !!c.item_add };
};
export function appItem(o) {
  const h = o.handoff;
  return {
    id: o.id, projectId: o.projectId, parentId: o.parentId ?? null, kind: o.kind, title: str(o.title, 500), note: str(o.noteExcerpt, 200),
    ...(o.kind === 'event' ? { cancelled: !!o.cancelled } : { status: o.status, priority: o.priority }),
    startDate: o.startDate ?? null, dueDate: o.dueDate ?? null, dueTime: o.dueTime ?? null,
    startsAt: o.startsAt ?? null, endsAt: o.endsAt ?? null, allDay: !!o.allDay, location: str(o.location, 200),
    assigneeUserId: o.assigneeUserId ?? null, assigneeName: o.assigneeName ?? null,
    recur: o.recur ?? null, labelIds: Array.isArray(o.labelIds) ? o.labelIds : [], sortKey: o.sortKey ?? 0,
    completedAt: o.completedAt ?? null, updatedAt: o.updatedAt ?? null, archived: !!o.archivedAt,
    handoff: h ? { state: h.state, agentName: h.agentName ?? null } : null,
    ...(o.work ? { work: o.work } : {}),
    reminder: o.reminder ? { remindAt: o.reminder.remindAt ?? null, minutesBefore: o.reminder.minutesBefore ?? null } : null,
    progress: progressOut(o.work && o.progress ? { ...o.progress, askComplete: false } : o.progress), role: o.my?.role ?? 'view', assignee: !!o.my?.assignee, can: canOut(o.my),
  };
}
// 子が全部終わったので「完了にしますか」を聞く物。自分の物で、状態を変えられ、AI の作業待ちでない物だけ。items は appItem の形
export const askCompleteOf = (items, { userId, ownProjectIds }) => items
  .filter(i => !i.work && i.progress?.askComplete && i.can.status && !i.archived && !aiWaiting(i) && isMine(i, userId, ownProjectIds))
  .map(i => ({ localOnly: true, itemId: i.id, projectId: i.projectId, title: i.title, done: i.progress.done, total: i.progress.total }));
