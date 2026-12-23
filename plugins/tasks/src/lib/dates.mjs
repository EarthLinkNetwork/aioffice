import { schedule } from '../../../defaults.mjs';
// 日付と時刻の計算（日本時間）。DB も通信も使わない。日付は 'YYYY-MM-DD'、時刻は 'HH:MM' の文字で持つ。
export const MIN = 60000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
const JST = schedule.jstOffsetMs;
const p2 = n => String(n).padStart(2, '0');

export const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && dateText(dayNumber(s)) === s;
export const isTime = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
// 1970-01-01 からの日数（日付だけの計算に使う。時刻と時差を持たない）
export function dayNumber(date) {
  const [y, m, d] = String(date).split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY);
}
export function dateText(n) {
  const d = new Date(n * DAY);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
}
export const addDays = (date, n) => dateText(dayNumber(date) + n);
export const daysBetween = (from, to) => dayNumber(to) - dayNumber(from);
// 曜日（0 = 日曜 … 6 = 土曜）
export const weekdayOf = date => new Date(dayNumber(date) * DAY).getUTCDay();
export const partsOf = date => { const [y, m, d] = String(date).split('-').map(Number); return { y, m, d }; };
// その月の日数（m は 1〜12）
export const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
// 月を n つ動かす。日はその月の末日までに収める（1/31 の 1 か月後は 2/28）。day を渡すとその日を狙う（繰り返しの元の日）
export function addMonths(date, n, day) {
  const { y, m, d } = partsOf(date);
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12); const nm = (idx % 12 + 12) % 12 + 1;
  return `${ny}-${p2(nm)}-${p2(Math.min(day ?? d, daysInMonth(ny, nm)))}`;
}

const ms = v => (typeof v === 'number' ? v : v instanceof Date ? v.getTime() : Date.parse(v ?? ''));
export const toMs = v => { const n = ms(v); return Number.isFinite(n) ? n : null; };
// 時刻（ms・ISO の文字・Date）を日本時間の日付と時刻に
export function jstDate(at) { const n = toMs(at); if (n == null) return null; const d = new Date(n + JST); return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`; }
export function jstTime(at) { const n = toMs(at); if (n == null) return null; const d = new Date(n + JST); return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; }
export const jstMinutes = at => { const t = jstTime(at); return t == null ? null : Number(t.slice(0, 2)) * 60 + Number(t.slice(3)); };
// 日本時間の日付と時刻を ms に（形が違えば null）
export function jstMs(date, time = schedule.midnight) {
  if (!isDate(date) || !isTime(time)) return null;
  const { y, m, d } = partsOf(date);
  return Date.UTC(y, m - 1, d, Number(time.slice(0, 2)), Number(time.slice(3))) - JST;
}
export const today = now => jstDate(now);
// 週の始まりの日（weekStart: 0 = 日曜始まり・1 = 月曜始まり）
export const weekStartOf = (date, weekStart = 1) => addDays(date, -((weekdayOf(date) - weekStart + 7) % 7));
