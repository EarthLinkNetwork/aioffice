import { schedule } from '../../../defaults.mjs';
// カレンダーの升目（月と週）と、升に置く物。DB も通信も使わない。日付は日本時間。
import { addDays, daysBetween, daysInMonth, weekStartOf, jstDate, jstTime, toMs, isDate } from './dates.mjs';
import { eventOccurrences } from './recur.mjs';
import { isCancelled } from './shape.mjs';

const p2 = n => String(n).padStart(2, '0');
// 月の升目。週の頭は weekStart（1 = 月曜・0 = 日曜）。前後の月の日で週を埋める（4〜6 週）
export function monthGrid(year, month, weekStart = 1) {
  const first = `${year}-${p2(month)}-01`;
  const last = `${year}-${p2(month)}-${p2(daysInMonth(year, month))}`;
  const from = weekStartOf(first, weekStart);
  const to = addDays(weekStartOf(last, weekStart), 6);
  const weeks = [];
  for (let d = from; d <= to; d = addDays(d, 7)) weeks.push(Array.from({ length: 7 }, (_, i) => { const date = addDays(d, i); return { date, inMonth: date >= first && date <= last }; }));
  return { year, month, from, to, weeks };
}
// 週の升目（date を含む 7 日）
export function weekGrid(date, weekStart = 1) {
  const from = weekStartOf(date, weekStart);
  return { from, to: addDays(from, 6), days: Array.from({ length: 7 }, (_, i) => ({ date: addDays(from, i) })) };
}
// 前・次へ動かした時の基準の日（月は 1 日、週は 7 日ずつ）
export function shiftCalendar(mode, date, n) {
  if (mode === 'week') return addDays(date, 7 * n);
  const [y, m] = date.split('-').map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${p2((idx % 12 + 12) % 12 + 1)}-01`;
}

const order = (a, b) => Number(b.allDay) - Number(a.allDay) || String(a.time ?? '99:99').localeCompare(String(b.time ?? '99:99')) || (a.kind === b.kind ? 0 : a.kind === 'event' ? -1 : 1) || String(a.item.title).localeCompare(String(b.item.title));

// from〜to の升に置く物。しまった物・取りやめの物は置かない。
// タスク: 期日の日に置く（時刻があれば添える）。期日の無いタスクは undated（横の「期日なし」）に並べる。
// 予定: 始まりと終わりの時刻つきで置く。日をまたぐ予定はまたいだ日の全部に置く。繰り返しの予定は範囲の中の回を並べる。
// 返す物: days = { 日付: [{ item, kind, date, time, endTime, allDay, occurrence（繰り返しの回の日付。無ければ null）, startsAt, endsAt, first（その回の最初の日か） }] }・undated
export function calendarEntries(items, { from, to }) {
  const days = {};
  for (let d = from; d <= to; d = addDays(d, 1)) days[d] = [];
  const undated = [];
  // 切り出した回（recurOriginId と recurDate を持つ予定）は、元の行の同じ回を出さない
  const split = new Map();
  for (const i of items || []) if (i.kind === 'event' && i.recurOriginId && i.recurDate) { if (!split.has(i.recurOriginId)) split.set(i.recurOriginId, new Set()); split.get(i.recurOriginId).add(i.recurDate); }
  for (const item of items || []) {
    if (item.archivedAt || isCancelled(item)) continue;
    if (item.kind === 'task') {
      if (!isDate(item.dueDate)) { if (item.status !== 'done') undated.push(item); continue; }
      if (days[item.dueDate]) days[item.dueDate].push({ item, kind: 'task', date: item.dueDate, time: item.dueTime ?? null, endTime: null, allDay: false, occurrence: null, startsAt: null, endsAt: null, first: true });
      continue;
    }
    for (const o of eventOccurrences(item, from, to, split.get(item.id))) {
      const lastDay = o.endsAt ? jstDate(o.endsAt) : o.date;
      for (let d = o.date, n = 0; d <= lastDay && n < 62; d = addDays(d, 1), n++) {
        if (!days[d]) continue;
        days[d].push({ item, kind: 'event', date: d, time: item.allDay ? null : (d === o.date ? jstTime(o.startsAt) : schedule.midnight), endTime: item.allDay || !o.endsAt ? null : (d === lastDay ? jstTime(o.endsAt) : schedule.nextMidnight), allDay: !!item.allDay, occurrence: o.recurring ? o.date : null, startsAt: o.startsAt, endsAt: o.endsAt, first: d === o.date });
      }
    }
  }
  for (const d of Object.keys(days)) days[d].sort(order);
  return { days, undated };
}

// 升の物を別の日へ動かした時に書く中身。
// タスク: 期日を変える。予定: 始まりと終わりを同じ日数だけ動かす。繰り返しの予定の 1 回は、その回を切り出して動かす
// 返す物: { kind: 'patch', patch } か { kind: 'split', occurrence, patch }。動かない時は null
export function dropOnDay(entry, date) {
  if (!entry || !isDate(date) || date === entry.date) return null;
  if (entry.kind === 'task') return { kind: 'patch', patch: { dueDate: date } };
  const shift = daysBetween(entry.date, date) * 86400000;
  const s = toMs(entry.startsAt); const e = toMs(entry.endsAt);
  if (s == null) return null;
  const patch = { startsAt: new Date(s + shift).toISOString(), endsAt: e == null ? null : new Date(e + shift).toISOString() };
  return entry.occurrence ? { kind: 'split', occurrence: entry.occurrence, patch } : { kind: 'patch', patch };
}
