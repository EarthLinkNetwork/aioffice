// PC の「今日」と工程の計算。組・工程・自分の物の決まりは、スマホアプリの apps/mobile/src/tasks/logic.ts をそのまま使う（写しを持たない）。
// 口の答えは、アプリへ写す時と同じ変換（lib/app-item.mjs）でアプリの形にしてから渡す。画面の部品も通信も持たない
import { parseMain, parseProject, personalWork, personalItems, caseItems, withPersonalPlan, planView, lockedStep, isWithAI, addDays, TASKS_PLUGIN_KEY } from '../../../../apps/mobile/src/tasks/logic.ts';
import { appItem } from '../lib/app-item.mjs';
import { matches, normalizeFilter } from '../lib/filter.mjs';
import { daysBetween } from '../lib/dates.mjs';

// 工程は、鍵と課題の両方が合う行にだけ重ねる（別の依頼の工程を付けない）
function planned(raw, byKey) {
  const i = appItem(raw);
  const p = i.work ? byKey.get(i.work.key) : null;
  return p && (p.issueId ?? null) === (i.work.issueId ?? null) ? { ...i, work: { ...i.work, plan: p.plan } } : i;
}
const keyed = plans => new Map((plans || []).filter(p => p && p.key).map(p => [p.key, p]));
// 口の物の並び → アプリの形の物の並び（形の違う工程はここで捨てる）
export function toItems(raws, plans) {
  const by = keyed(plans);
  return parseProject({ projectId: '-', items: (raws || []).filter(Boolean).map(r => planned(r, by)) }).items;
}
// 今日の口の答え → アプリの主の文書の形。読めていない時は null
export function mainOf(today, me, plans) {
  if (!today || today.failed || !me?.userId) return null;
  const by = keyed(plans);
  const list = k => (today[k] || []).map(r => planned(r, by));
  return parseMain({
    kind: TASKS_PLUGIN_KEY, me: { userId: me.userId, name: me.name ?? null, inboxProjectId: me.inboxProjectId ?? null },
    today: {
      date: today.today, events: (today.events || []).map(e => ({ ...planned(e.item, by), startsAt: e.startsAt, endsAt: e.endsAt, occurrence: e.occurrence ?? null })),
      due: list('due'), doing: list('doing'), mine: list('mine'), ai: list('ai'), carry: list('carry'), askComplete: today.askComplete || [],
    },
  });
}

// 次の予定: まだ終わっていない中でいちばん早い物（終日はその日の間ずっと）
export function nextEvent(events, now) {
  return [...events].filter(e => !e.cancelled).sort((a, b) => Date.parse(a.startsAt ?? '') - Date.parse(b.startsAt ?? ''))
    .find(e => e.allDay || Date.parse(e.endsAt ?? e.startsAt ?? '') >= now) || null;
}
// 今日の 1 枚。件数は、工程のある仕事を 1 つと数える（アプリの「自分のタスク」と同じ）
// 絞り込みが検索の文だけの時は、親の題が当たれば下の物も全部出す（これもアプリと同じ）
export function dayModel(main, rawById, { filter = {}, now = Date.now() } = {}) {
  const flow = personalWork(main);
  const f = normalizeFilter(filter);
  const byTitle = Object.keys(f).every(k => k === 'q');
  const hit = x => matches(rawById?.get(x.id) || x, f, { today: main.today.date });
  const groups = flow.groups.map(g => ({ ...g, items: byTitle && g.parent && hit(g.parent) ? g.items : g.items.filter(hit) })).filter(g => g.items.length);
  const next = nextEvent(main.today.events, now);
  return {
    date: main.today.date, all: flow.all, groups, ai: flow.ai.filter(hit), next, events: main.today.events.filter(hit),
    count: groups.reduce((n, g) => n + (g.parent?.work?.plan ? 1 : g.items.length), 0),
    askComplete: main.today.askComplete.filter(a => { const x = flow.all.find(i => i.id === a.itemId); return !!x && hit(x); }),
  };
}
// 範囲「自分の物」に入る物の id（アプリの リスト・カンバン・カレンダー と同じ決まり）
export const personalIds = (main, raws, plans) => new Set(personalItems(toItems(raws, plans), main).map(i => i.id));

// 開いている物の上の親の並び（口の item の答え。上から順・id と題だけ）→ 親をたどるためだけの行
const chainOf = detail => (detail?.item ? (detail.ancestors || []).map((a, i, all) => ({ id: a.id, title: a.title, kind: 'task', projectId: detail.item.projectId, parentId: all[i - 1]?.id ?? null })) : []);
// 工程の見方。main: 今日の文書（本人の未完了の全部）。raws: いま画面が持っている物（中身の板・範囲の一覧）。detail: 開いている物の中身
export function caseBook(main, raws, plans, detail = null) {
  const items = main ? caseItems(main, toItems(raws, plans)) : [];
  const byId = new Map(items.map(i => [i.id, i]));
  // 前の工程待ちは、アプリと同じく完了・ほかの人の担当も含む全部の行で親をたどる（間に済んだ物があっても錠を外さない）。
  // 工程は本人の未完了の行にだけ重ねる（これもアプリと同じ）
  const rows = main ? [...toItems(chainOf(detail), []), ...items, ...toItems(raws, []).map(i => withPersonalPlan(i, byId.get(i.id)))] : [];
  const tree = [...new Map(rows.map(i => [i.id, i])).values()];
  const locked = new Set(tree.filter(i => lockedStep(i, tree)).map(i => i.id));
  return { items, locked, view: id => { const root = byId.get(id); return root?.work?.plan ? { root, ...planView(root, items) } : null; } };
}
// 今の工程で自分が見る確認の並び（順番のある仕事は今の工程の物、チェックリストは相手の決まっていない残りの項目）
export function checksOf(view) {
  return (view.sequential ? view.rows[view.current]?.checks : view.rows.filter(r => !r.done && !r.target).map(r => r.title)) || [];
}

// AI の状態の印（辞書の key と色）。無ければ null
export function workMark(x) {
  if (x.kind !== 'task' || x.status === 'done' || x.status === 'cancelled') return null;
  if (x.work?.state === 'failed') return { key: 'tasks_work_failed', tone: 'bad' };
  if (x.work?.state === 'review') return { key: 'tasks_work_review', tone: 'warn' };
  if (!isWithAI(x)) return null;
  return { key: x.work?.state === 'working' || x.handoff?.state === 'claimed' ? 'tasks_work_working' : 'tasks_work_queued', tone: 'ai', name: x.handoff?.agentName || null };
}
// 遅れの印: 昨日まで・n 日遅れ・持ち越し（期日は無いか先だが、昨日に始めるはずだった物）
export function lateMark(x, main) {
  const { date, carry = [] } = main.today;
  if (x.dueDate && x.dueDate < date) return x.dueDate === addDays(date, -1) ? { key: 'tasks_late_yesterday' } : { key: 'tasks_late_days', n: daysBetween(x.dueDate, date) };
  return carry.some(c => c.id === x.id) ? { key: 'tasks_carry' } : null;
}
// 「確認を終えてタスクを完了」を出せるか: 状態を変えられる・未完了・子が全部済み
export const canFinish = x => !!x && x.kind === 'task' && x.can.status && x.status !== 'done' && x.status !== 'cancelled' && (!x.progress?.total || x.progress.total === x.progress.done);

// ── 確認の印（この browser だけのメモ）。置くのは選んだ位置だけで、項目の文は置かない
// 鍵には会社・人・親・工程・項目の文を混ぜて短い符号にする。1 つでも違えば別の印になる
function short(text) {
  let a = 0xdeadbeef; let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${(b >>> 0).toString(36)}${(a >>> 0).toString(36)}`;
}
export function checkKey({ companyId, userId, view }) {
  const now = view.rows[view.current];
  return `aioffice.case.${short(JSON.stringify([companyId, userId, view.root.id, now?.issueId ?? null, now?.target?.id ?? null, view.current, checksOf(view)]))}`;
}
export function readChecks(storage, key, n) {
  try { const v = JSON.parse(storage.getItem(key) ?? '[]'); return Array.isArray(v) ? [...new Set(v)].filter(i => Number.isInteger(i) && i >= 0 && i < n) : []; } catch { return []; }
}
export function writeChecks(storage, key, picked) {
  try { storage.setItem(key, JSON.stringify(picked)); return true; } catch { return false; }
}
