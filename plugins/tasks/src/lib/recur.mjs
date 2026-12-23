// 繰り返し（毎日・毎週・毎月）。DB も通信も使わない。決まりは { freq: 'daily' | 'weekly' | 'monthly', every: n, until: 日付か null }
// タスク: 完了にすると次の回の 1 件が同じ場所にできる（先の回を先に並べない）。
// 予定: 行は 1 つだけで、見ている範囲の回を決まりから数えて並べる。1 回だけを変える・取りやめる時は、その回を 1 件に切り出す。
import { addDays, addMonths, daysBetween, partsOf, jstDate, jstTime, jstMs, toMs, isDate } from './dates.mjs';

const step = rule => Math.max(1, Number.isInteger(rule?.every) ? rule.every : 1);
// 始まりの日から k 回目（0 が始まりの日）。毎月は始まりの日の「日」を狙い、無い月は末日
export function occurrenceAt(rule, start, k) {
  if (rule.freq === 'daily') return addDays(start, k * step(rule));
  if (rule.freq === 'weekly') return addDays(start, k * 7 * step(rule));
  if (rule.freq === 'monthly') return addMonths(start, k * step(rule), partsOf(start).d);
  return null;
}
// date より後の、いちばん近い回（until を過ぎたら null）
export function nextDate(rule, start, date = start) {
  if (!rule || !isDate(start) || !isDate(date)) return null;
  let k = 0;
  if (rule.freq === 'daily') k = Math.max(0, Math.floor(daysBetween(start, date) / step(rule)));
  if (rule.freq === 'weekly') k = Math.max(0, Math.floor(daysBetween(start, date) / (7 * step(rule))));
  if (rule.freq === 'monthly') { const a = partsOf(start); const b = partsOf(date); k = Math.max(0, Math.floor(((b.y - a.y) * 12 + (b.m - a.m)) / step(rule)) - 1); }
  for (let i = 0; i < 100; i++, k++) {
    const d = occurrenceAt(rule, start, k);
    if (d == null) return null;
    if (d > date) return rule.until && d > rule.until ? null : d;
  }
  return null;
}
// from〜to（両端を含む）の回の日付。skip は切り出した回・取りやめた回の日付の Set。max で打ち切る
export function occurrencesIn(rule, start, from, to, { skip = new Set(), max = 400 } = {}) {
  const out = [];
  if (!rule || !isDate(start) || !isDate(from) || !isDate(to) || to < start) return out;
  const last = rule.until && rule.until < to ? rule.until : to;
  let k = 0;
  if (from > start) {
    if (rule.freq === 'daily') k = Math.max(0, Math.floor(daysBetween(start, from) / step(rule)) - 1);
    if (rule.freq === 'weekly') k = Math.max(0, Math.floor(daysBetween(start, from) / (7 * step(rule))) - 1);
    if (rule.freq === 'monthly') { const a = partsOf(start); const b = partsOf(from); k = Math.max(0, Math.floor(((b.y - a.y) * 12 + (b.m - a.m)) / step(rule)) - 1); }
  }
  for (let guard = 0; guard < max + 4 && out.length < max; guard++, k++) {
    const d = occurrenceAt(rule, start, k);
    if (d == null || d > last) break;
    if (d >= from && !skip.has(d)) out.push(d);
  }
  return out;
}

// 繰り返しのタスクを完了にした時の次の回。元の id（最初の 1 件）と回の日付の組が鍵で、同じ回は 2 つできない。
// 次の期日は、今の期日（無ければ完了にした日）の次の回。開始日は期日と同じ日数だけ動かす。until を過ぎたら次は作らない（null）
export function nextTaskOf(task, { today }) {
  if (!task?.recur || task.kind !== 'task') return null;
  const base = task.dueDate || today;
  const next = nextDate(task.recur, base, base);
  if (!next) return null;
  const shift = daysBetween(base, next);
  return {
    recurOriginId: task.recurOriginId || task.id,
    recurDate: next,
    fields: {
      projectId: task.projectId, parentId: task.parentId ?? null, kind: 'task', title: task.title, note: task.note ?? '', priority: task.priority ?? 'medium', status: 'todo',
      dueDate: next, dueTime: task.dueTime ?? null, startDate: task.startDate ? addDays(task.startDate, shift) : null,
      assigneeUserId: task.assigneeUserId ?? null, recur: task.recur, labelIds: [...(task.labelIds || [])], sortKey: task.sortKey ?? 0,
    },
  };
}

// 予定の回（from〜to の日本時間の日付）。返す物: [{ date（回の日付）, startsAt, endsAt（ISO。無ければ null）, recurring }]
// 繰り返さない予定は 1 回。splitDates はその予定から切り出した回の日付（その回は元の行からは出さない）
export function eventOccurrences(event, from, to, splitDates = new Set()) {
  const s = toMs(event.startsAt);
  if (s == null) return [];
  const e = toMs(event.endsAt);
  const startDate = jstDate(s); const time = jstTime(s);
  const length = e == null ? null : e - s;
  const one = date => { const at = jstMs(date, time); return { date, startsAt: new Date(at).toISOString(), endsAt: length == null ? null : new Date(at + length).toISOString(), recurring: !!event.recur }; };
  if (!event.recur) {
    const endDate = e == null ? startDate : jstDate(e);
    return endDate < from || startDate > to ? [] : [one(startDate)];
  }
  // 日をまたぐ回が範囲の頭にかかる分も拾うため、長さの日数だけ手前から数える
  const back = length == null ? 0 : Math.ceil(length / 86400000);
  return occurrencesIn(event.recur, startDate, addDays(from, -back), to, { skip: splitDates }).map(one).filter(o => (o.endsAt ? jstDate(o.endsAt) : o.date) >= from);
}
