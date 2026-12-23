import { schedule } from '../../../defaults.mjs';
// 見張りが数える物（AI を使わない）。DB も通信も使わない。
// 見張りの口は仕組みの口: 名簿の人を 1 人ずつ、その人の scope（lib/guard.mjs）で読んだ物をここに渡して数える。
// 口が呼んだ側へ返すのは tickAnswer の数だけ（題・メモなどの中身は返さない）。数えた中身は、その人宛ての語りかけの課題にだけ書く。
import { addDays, jstDate, jstMinutes, toMs, DAY, MIN } from './dates.mjs';
import { OPEN_STATUSES, isCancelled } from './shape.mjs';
import { indexItems, progressOfItem } from './tree.mjs';
import { eventOccurrences } from './recur.mjs';
import { isMine, aiWaiting, promisedYesterday } from './filter.mjs';

export const WATCH = Object.freeze({
  staleDays: 7, // 進行中のまま動いていない日数
  urgentPerDay: 6, // 急ぎは 1 人 1 日 6 回まで（越えた分は次のまとめへ。時刻を決めたお知らせは数えず、いつも出す）
  urgentFromMin: schedule.urgentFrom, // 急ぎを出す時間帯（日本時間 8:00〜21:30）。時刻を決めたお知らせだけは夜も出す
  urgentToMin: schedule.urgentTo,
  defaultDigestsPerDay: 2,
});

// その人について数える。items はその人に見える物（scope を通した後）。ownProjectIds はその人が持ち主のプロジェクト。
// 確認を出す相手の決まり: (a) 自分の物（担当が自分。担当の無い物は持ち主の物）  (b) 自分が持ち主のプロジェクトで担当がほかの人の物の遅れ（1 行にまとめる）
// 見るだけで担当でもない物は数えない。予定は、自分が持ち主のプロジェクトの物を数える
// 返す物の各欄は、その物の並び（語りかけの材料に題を書くのは worker。口の答えには件数だけ）
export function watchFor({ userId, items, ownProjectIds = new Set(), handoffs = [], reminders = [], fires = [], now }) {
  const today = jstDate(now); const tomorrow = addDays(today, 1);
  const live = (items || []).filter(i => !i.archivedAt && !isCancelled(i));
  const index = indexItems(live);
  const tasks = live.filter(i => i.kind === 'task');
  const delegated = new Set(handoffs.filter(h => ['claimed', 'open'].includes(h.state)).map(h => h.itemId));
  const waiting = i => aiWaiting(i) || (!i.work && delegated.has(i.id));
  const mineOpen = tasks.filter(i => OPEN_STATUSES.includes(i.status) && !waiting(i) && isMine(i, userId, ownProjectIds));
  const split = new Map();
  for (const i of live) if (i.kind === 'event' && i.recurOriginId && i.recurDate) split.set(i.recurOriginId, (split.get(i.recurOriginId) || new Set()).add(i.recurDate));
  const eventsOn = day => live.filter(i => i.kind === 'event' && ownProjectIds.has(i.projectId)).flatMap(i => eventOccurrences(i, day, day, split.get(i.id)).filter(o => o.date === day).map(o => ({ item: i, startsAt: o.startsAt, endsAt: o.endsAt })));
  const staleBefore = toMs(now) - WATCH.staleDays * DAY;
  const byItem = new Map(live.map(i => [i.id, i]));
  const fired = new Set(fires.map(f => `${f.reminderId}|${f.occurrence ?? ''}`));
  const handoffFor = h => !h.seenAt && OPEN_STATUSES.includes(byItem.get(h.itemId)?.status) && (h.byUserId === userId || isMine(byItem.get(h.itemId), userId, ownProjectIds));
  return {
    today,
    dueToday: mineOpen.filter(i => i.dueDate === today),
    dueTomorrow: mineOpen.filter(i => i.dueDate === tomorrow),
    overdue: mineOpen.filter(i => i.dueDate && i.dueDate < today),
    yesterday: mineOpen.filter(i => promisedYesterday(i, today)),
    eventsToday: eventsOn(today),
    eventsTomorrow: eventsOn(tomorrow),
    stale: mineOpen.filter(i => i.status === 'doing' && (toMs(i.updatedAt) ?? Infinity) < staleBefore),
    parentsDone: mineOpen.filter(i => progressOfItem(index, i.id).askComplete),
    // 担当に依頼中で課題が終わった物（まだ「完了にしますか」に答えていない）
    handoffDone: handoffs.filter(h => h.state === 'finished' && handoffFor(h)),
    // 担当への依頼が取りやめになった物（「担当が終えた」とは言わない。「完了にしますか」も聞かない）
    handoffCancelled: handoffs.filter(h => h.state === 'cancelled' && handoffFor(h)),
    remindersDue: remindersDue({ userId, reminders, fired, byItem, split, now }).filter(({ item }) => item.kind === 'event' || (OPEN_STATUSES.includes(item.status) && !waiting(item))),
    // (b) 自分が持ち主のプロジェクトで、担当がほかの人の物の遅れ
    othersOverdue: tasks.filter(i => OPEN_STATUSES.includes(i.status) && ownProjectIds.has(i.projectId) && i.assigneeUserId && i.assigneeUserId !== userId && i.dueDate && i.dueDate < today),
  };
}

// 時刻を過ぎた、まだ知らせていないお知らせ。reminders: [{ id, itemId, userId, remindAt, minutesBefore, removedAt }]
// 予定の「始まりの n 分前」は回ごと（繰り返しの予定は今日と明日の回を見る）。返す物: [{ reminder, item, occurrence, at }]
function remindersDue({ userId, reminders, fired, byItem, split, now }) {
  const t = toMs(now); const today = jstDate(now); const out = [];
  for (const r of reminders) {
    if (r.userId !== userId || r.removedAt) continue;
    const item = byItem.get(r.itemId);
    if (!item) continue;
    if (r.remindAt != null) {
      const at = toMs(r.remindAt);
      if (at != null && at <= t && !fired.has(`${r.id}|`)) out.push({ reminder: r, item, occurrence: '', at });
      continue;
    }
    if (item.kind !== 'event' || r.minutesBefore == null) continue;
    for (const o of eventOccurrences(item, addDays(today, -1), addDays(today, 1), split.get(item.id))) {
      const at = toMs(o.startsAt) - r.minutesBefore * MIN;
      const key = item.recur ? o.date : '';
      // 始まりを過ぎた回は知らせない（止まっていた見張りが、終わった予定をまとめて知らせない）
      if (at <= t && toMs(o.startsAt) > t && !fired.has(`${r.id}|${key}`)) out.push({ reminder: r, item, occurrence: key, at });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// 人と人の間の知らせ（履歴から引く）。条件: 前の語りかけの後（sinceSeq より後）・自分以外が起こした・自分が持ち主か担当か相手
// events: その人に関わる履歴（公開をやめられた知らせのために、今は見えないプロジェクトの share_end も含めて store が引く）
// ctx: { userId, sinceSeq, ownProjectIds, itemsById（今見える物）}
// 返す物: [{ kind, event }]。kind: assigned / unassigned / shared / unshared / done_by_other / due_changed / commented / mentioned
export function noticesFor(events, { userId, sinceSeq = 0, ownProjectIds = new Set(), itemsById = new Map() }) {
  const out = [];
  for (const e of [...(events || [])].sort((a, b) => Number(a.seq) - Number(b.seq))) {
    if (Number(e.seq) <= Number(sinceSeq) || e.actorUserId === userId || e.undoneAt) continue;
    const item = e.itemId ? itemsById.get(e.itemId) : null;
    const own = ownProjectIds.has(e.projectId);
    const assignee = !!item && item.assigneeUserId === userId;
    const push = kind => out.push({ kind, event: e });
    if (e.action === 'share_add' && e.targetUserId === userId) { push('shared'); continue; }
    if (e.action === 'share_end' && e.targetUserId === userId) { push('unshared'); continue; }
    // ここから下は、今見える物だけ（公開をやめた後の物は数えない）
    if (!item) continue;
    if (e.action === 'assign' && e.newValue?.assigneeUserId === userId) { push('assigned'); continue; }
    if ((e.action === 'assign' || e.action === 'share_end_unassign') && e.oldValue?.assigneeUserId === userId) { push('unassigned'); continue; }
    if (e.action === 'comment' && Array.isArray(e.newValue?.mentions) && e.newValue.mentions.includes(userId)) { push('mentioned'); continue; }
    if (!own && !assignee) continue;
    if (e.action === 'status' && e.newValue?.status === 'done') push('done_by_other');
    if (e.action === 'edit' && e.newValue && (Object.hasOwn(e.newValue, 'dueDate') || Object.hasOwn(e.newValue, 'dueTime'))) push('due_changed');
    if (e.action === 'comment') push('commented');
  }
  return out;
}

// (b) 自分が持ち主のプロジェクトで、担当がほかの人の物の完了（前の語りかけの後の知らせから）。遅れと同じ 1 行にまとめるので、知らせの並びからは外す
export function splitOthersDone(notices, { userId, ownProjectIds = new Set(), itemsById = new Map() }) {
  const othersDone = []; const rest = [];
  for (const n of notices || []) {
    const i = n?.event?.itemId ? itemsById.get(n.event.itemId) : null;
    if (n.kind === 'done_by_other' && ownProjectIds.has(n.event.projectId) && i && i.assigneeUserId && i.assigneeUserId !== userId) othersDone.push(n); else rest.push(n);
  }
  return { othersDone, notices: rest };
}

// 急ぎ（次の 5 分の回で出す物）: 自分に振られた・期日が今日になった・時刻を決めたお知らせ
// told: 前に急ぎで知らせた鍵の Set（worker が tick_state に持つ）。返す物: [{ key, kind, item?, reminder?, occurrence?, always（夜も出すか） }]
export function urgentOf({ watch, notices, told = new Set() }) {
  const out = [];
  for (const n of notices || []) if (n.kind === 'assigned') out.push({ key: `assigned:${n.event.id}`, kind: 'assigned', itemId: n.event.itemId, always: false });
  for (const i of watch.dueToday) out.push({ key: `due:${i.id}:${watch.today}`, kind: 'due_today', itemId: i.id, always: false });
  for (const r of watch.remindersDue) out.push({ key: `remind:${r.reminder.id}:${r.occurrence}`, kind: 'reminder', itemId: r.item.id, reminderId: r.reminder.id, occurrence: r.occurrence, always: true });
  return out.filter(u => !told.has(u.key));
}
// 今、急ぎを出してよい時間帯か（日本時間 8:00〜21:30）
export const inUrgentHours = now => { const m = jstMinutes(now); return m != null && m >= WATCH.urgentFromMin && m <= WATCH.urgentToMin; };
// 今の回に出す急ぎと、後に回す急ぎ。sentToday: 今日すでに出した急ぎの回数
// 時間帯の外では、時刻を決めたお知らせ（always）だけを出す。1 日の上限を越えた分は次のまとめに回す
// お知らせは人が時刻を決めた物なので、上限に数えず、上限の後でも出す（まとめに回すと、時刻を過ぎて意味が無くなる）
export function planUrgent(urgent, { now, sentToday = 0, perDay = WATCH.urgentPerDay }) {
  const open = inUrgentHours(now);
  const send = urgent.filter(u => u.always || (open && sentToday < perDay));
  return { send, later: urgent.filter(u => !send.includes(u)), countsAsOne: send.some(u => !u.always) };
}

// まとめ（朝・夕）に載せる数。変わった時だけ書くための指紋を添える
export function digestOf(watch, notices = []) {
  const n = {
    dueToday: watch.dueToday.length, dueTomorrow: watch.dueTomorrow.length, overdue: watch.overdue.length,
    yesterday: (watch.yesterday || []).length,
    eventsToday: watch.eventsToday.length, eventsTomorrow: watch.eventsTomorrow.length,
    stale: watch.stale.length, parentsDone: watch.parentsDone.length, handoffDone: watch.handoffDone.length, handoffCancelled: (watch.handoffCancelled || []).length,
    othersOverdue: watch.othersOverdue.length, othersDone: (watch.othersDone || []).length, notices: notices.length,
  };
  const ids = [
    ...(watch.yesterday || []).map(i => `yesterday:${i.id}`),
    ...['dueToday', 'dueTomorrow', 'overdue', 'stale', 'parentsDone', 'othersOverdue'].flatMap(k => watch[k].map(i => `${k}:${i.id}`)),
    ...['eventsToday', 'eventsTomorrow'].flatMap(k => watch[k].map(e => `${k}:${e.item.id}:${e.startsAt}`)),
    ...watch.handoffDone.map(h => `handoff:${h.id}`), ...(watch.handoffCancelled || []).map(h => `handoffCancelled:${h.id}`),...(watch.othersDone || []).map(x => `othersDone:${x.event.id}`), ...notices.map(x => `notice:${x.event.id}`),
  ].sort();
  return { counts: n, total: Object.values(n).reduce((a, b) => a + b, 0), fingerprint: fingerprint(`${watch.today}|${ids.join(',')}`) };
}
// 短い指紋（同じ中身なら同じ文字）。秘密を守る物ではなく、変わったかどうかを見るだけ
export function fingerprint(text) {
  let a = 0x811c9dc5; let b = 0x1000193;
  for (const ch of String(text)) { const c = ch.codePointAt(0); a = Math.imul(a ^ c, 0x01000193) >>> 0; b = (Math.imul(b, 31) + c) >>> 0; }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}
// まとめを今書くか: 今日の回数が上限の内で、指紋が前と違う時だけ
export const shouldWriteDigest = ({ digest, lastFingerprint, writtenToday = 0, perDay = WATCH.defaultDigestsPerDay }) => perDay > 0 && writtenToday < perDay && digest.total > 0 && digest.fingerprint !== lastFingerprint;

// 見張りの口が呼んだ側へ返す物（数だけ。題・人の名前・id は入れない）
// results: 人ごとの結果 [{ counted（数えた件数）, urgentWritten（急ぎを書いたか）, digestWritten（まとめを書いたか）, changed（前の回から変わったか）, failed }]
export function tickAnswer(results) {
  const r = results || [];
  return {
    people: r.length,
    counted: r.reduce((a, x) => a + (Number(x.counted) || 0), 0),
    urgentWritten: r.filter(x => x.urgentWritten).length,
    digestWritten: r.filter(x => x.digestWritten).length,
    changed: r.filter(x => x.changed).length,
    failed: r.filter(x => x.failed).length,
  };
}
