// 決まった時刻のお知らせ（fixedNotices）の計算。DB も通信も使わない。設計 docs/design/2026-12-21-tasks-fixed-time-notices.md
// 設定: { [companyId]: Array<{ id, at: "HH:MM"（日本時間）, dayOffset: 0|1, topic }> }。話題・時刻・人は設定で表し、ここには持たない。
import { addDays, jstDate, jstMinutes, isTime } from './dates.mjs';

// at から この時間までは出す。過ぎた分は出さない（skip_missed。後から古い知らせを送らない）
export const NOTICE_LATE_MS = 60 * 60_000;
// 取ったまま書いたか分からない行を、次の回が確かめ直すまでの時間
export const NOTICE_STALE_MS = 10 * 60_000;
export const NOTICE_TOPIC_MAX = 500;
export const NOTICE_MAX_PER_COMPANY = 20;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KEYS = new Set(['id', 'at', 'dayOffset', 'topic']);

// その会社の設定を検証する。不正なら、その会社の fixedNotices を全部使わない（一部だけ使うと「出る物と出ない物」が見えなくなる）。
// 返す: { ok: true, notices } | { ok: false, reason }。設定が無い（undefined）会社は ok で空
export function parseFixedNotices(cfg, companyId) {
  const all = cfg?.fixedNotices;
  if (all === undefined || all === null) return { ok: true, notices: [] };
  if (typeof all !== 'object' || Array.isArray(all)) return { ok: false, reason: 'fixedNotices must be an object keyed by companyId' };
  if (!Object.hasOwn(all, companyId)) return { ok: true, notices: [] };
  const list = all[companyId];
  if (!Array.isArray(list)) return { ok: false, reason: 'fixedNotices[companyId] must be an array' };
  if (list.length > NOTICE_MAX_PER_COMPANY) return { ok: false, reason: `too many fixedNotices (max ${NOTICE_MAX_PER_COMPANY})` };
  const seen = new Set();
  const notices = [];
  for (const [idx, n] of list.entries()) {
    const at = `fixedNotices[${idx}]`;
    if (!n || typeof n !== 'object' || Array.isArray(n)) return { ok: false, reason: `${at} must be an object` };
    for (const k of Object.keys(n)) if (!KEYS.has(k)) return { ok: false, reason: `${at}.${k} is not allowed` };
    if (typeof n.id !== 'string' || !ID_RE.test(n.id)) return { ok: false, reason: `${at}.id must match ${ID_RE}` };
    if (seen.has(n.id)) return { ok: false, reason: `${at}.id is duplicated` };
    seen.add(n.id);
    if (!isTime(n.at)) return { ok: false, reason: `${at}.at must be HH:MM` };
    if (n.dayOffset !== 0 && n.dayOffset !== 1) return { ok: false, reason: `${at}.dayOffset must be 0 or 1` };
    if (typeof n.topic !== 'string' || !n.topic.trim() || n.topic.length > NOTICE_TOPIC_MAX) return { ok: false, reason: `${at}.topic must be a non-empty string of at most ${NOTICE_TOPIC_MAX} characters` };
    if (/tasks-notice:/i.test(n.topic)) return { ok: false, reason: `${at}.topic must not contain a tasks-notice marker` };
    notices.push({ id: n.id, at: n.at, dayOffset: n.dayOffset, topic: n.topic.replace(/\s+/g, ' ').trim() });
  }
  return { ok: true, notices };
}

const atMinutes = at => Number(at.slice(0, 2)) * 60 + Number(at.slice(3));

// 今の日本時間が [at, at + NOTICE_LATE_MS) に入っている物。slotDay = その窓が始まった日（日付をまたぐ窓でも同じ行になる）、targetDay = slotDay + dayOffset
export function dueNotices(notices, now) {
  const m = jstMinutes(now);
  const today = jstDate(now);
  if (m == null || today == null) return [];
  const late = Math.floor(NOTICE_LATE_MS / 60_000);
  const out = [];
  for (const n of notices) {
    const a = atMinutes(n.at);
    let slotDay = null;
    if (m >= a && m < a + late) slotDay = today;
    else if (a + late > 1440 && m + 1440 >= a && m + 1440 < a + late) slotDay = addDays(today, -1);
    if (slotDay) out.push({ notice: n, slotDay, targetDay: addDays(slotDay, n.dayOffset) });
  }
  return out;
}

// 書いたか分からない時に探す、本文の一意の印
export const noticeMarker = (noticeId, targetDay, slotDay) => `<!-- tasks-notice:${noticeId}:${targetDay}:${slotDay} -->`;
export const noticeKeyText = (noticeId, targetDay, slotDay) => `tasks-notice:${noticeId}:${targetDay}:${slotDay}`;
