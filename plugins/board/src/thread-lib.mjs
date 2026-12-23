// 秘書との話の決まり（タスクボードの「秘書」と、AI カンパニーの「秘書」が同じ物を使う）。画面の部品は持たない。
// 話 = 開いている本人が作り、秘書が担当する、親の無い課題。その日の定期の話は「今日の秘書 YYYY-MM-DD」の 1 つだけで、本人が始めた「新しい話」は別の課題
// 日別の課題は、作る仕組みが環境で違う（本体に直に作る古い仕組み = manual・予定とタスク・秘書の見回り）。どれも題と本人・秘書の対応で見分ける
import { DAILY_TITLE } from '../../secretary/src/daily-title.mjs';

export const CHAT_ORIGINS = ['manual', 'plugin:aioffice.mobile:chat']; // PC で始めた話・スマホのアプリで始めた話
export const DAILY_ORIGINS = ['manual', 'plugin:aioffice.tasks', 'plugin:aioffice.secretary:daily'];
export const TALK_ORIGINS = [...new Set([...CHAT_ORIGINS, ...DAILY_ORIGINS])];
export const TALK_LIMIT = 100; // 出どころ 1 つごとに読む話の数（新しく動いた順）

const stamp = i => String(i?.updatedAt || i?.createdAt || '');
// その日（会社の設定の時間帯。無い・読めない時は見ている人の時間帯）
export function dayAt(at, timeZone) {
  const f = tz => new Intl.DateTimeFormat('en-CA', { ...(tz ? { timeZone: tz } : {}), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
  try { return f(timeZone); } catch { return f(null); }
}
// 日別の課題の日付（日別の課題でなければ null）
export function dailyDay(issue, dailyTitle = DAILY_TITLE) {
  const title = String(issue?.title || ''), head = `${dailyTitle || DAILY_TITLE} `;
  return DAILY_ORIGINS.includes(issue?.originKind) && title.startsWith(head) && /^\d{4}-\d{2}-\d{2}$/.test(title.slice(head.length)) ? title.slice(head.length) : null;
}
// 本人と秘書の話か（閉じた話も含む）。秘書か本人が分からない時は、話と判定しない（人の話を見せない）
export function isThread(issue, { secretaryId, myUserId, dailyTitle } = {}) {
  if (!issue || !secretaryId || !myUserId) return false;
  return String(issue.assigneeAgentId || '') === String(secretaryId) && String(issue.createdByUserId || '') === String(myUserId)
    && !issue.parentId && !issue.conversationAgentId && !issue.hiddenAt
    && (CHAT_ORIGINS.includes(issue.originKind) || !!dailyDay(issue, dailyTitle));
}
// 今日の定期の話（同じ題が 2 つある時は先に作った方 = 秘書の見回りの選び方と同じ）。取り下げた物には続けない
export function todayThread(issues, ctx) {
  const day = dayAt(ctx.now ?? Date.now(), ctx.timeZone);
  return (issues || []).filter(i => isThread(i, ctx) && i.status !== 'cancelled' && dailyDay(i, ctx.dailyTitle) === day)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id)))[0] || null;
}
// 話の記録（新しく動いた順。終わった話も残す）。replied: 秘書が返して人の番か、終わった話
export const threadList = (issues, ctx) => [...new Map((issues || []).filter(i => isThread(i, ctx) && i.status !== 'cancelled').map(i => [String(i.id), i])).values()]
  .sort((a, b) => stamp(b).localeCompare(stamp(a)))
  .map(i => ({ id: String(i.id), title: String(i.title || ''), at: i.updatedAt || i.createdAt || null, day: dailyDay(i, ctx.dailyTitle), replied: ['in_review', 'done'].includes(i.status), issue: i }));

// 話の課題を読む（開いている人の cookie。会社の権限は本体が確かめる）。どれか 1 つでも読めなければ投げる（一部だけの一覧を全部に見せない）
export async function loadThreads({ companyId, secretaryId, fetchFn }) {
  const got = await Promise.all(TALK_ORIGINS.map(async k => {
    const url = `/api/companies/${encodeURIComponent(companyId)}/issues?assigneeAgentId=${encodeURIComponent(secretaryId)}&originKind=${encodeURIComponent(k)}&sortField=updated&sortDir=desc&limit=${TALK_LIMIT}`;
    const r = await fetchFn(url, { method: 'GET', credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (!r.ok) throw Object.assign(new Error(`talks → ${r.status}`), { status: r.status });
    const j = await r.json();
    return Array.isArray(j) ? j : j?.items || j?.issues || [];
  }));
  return got.flat();
}
