// 受信箱の片付いた分の計算（RN に依らない部分）。言葉と動きは mock docs/mocks/mobile-board-history-rules.html の「受信箱の片付いた分」に合わせる。
// 期間は区切らない。日付ごとに並べ、各行に 決めた中身・誰が決めたか（人か AI か）・いつ を出す。検索と、担当・誰が決めたかで絞れる。
import type { DecidedBy, ResolvedCard, ResolvedPage } from '../notify/client';

// 上の大きい切り替え（判断待ち／片付いた）
export type InboxSeg = 'wait' | 'done';
export const segLabel = (s: InboxSeg, pending: number): string => (s === 'wait' ? `判断待ち ${pending}` : '片付いた');

// 1 回に読む枚数（platform に頼んだ口の limit）
export const RESOLVED_LIMIT = 50;
// 1 回の「前の分を読む」で、今の会社の物が 1 枚も無いページを続けて読む上限（全社の口から今の会社の物だけを出すため）
export const MAX_EMPTY_PAGES = 5;

// サーバーに片付いた分の口がまだ無い時（口の無い 404）に出す文
export const HISTORY_UNAVAILABLE = '過去の分はまだ見られません。通知の中継が片付いた分に対応すると、ここに出ます';
export const HISTORY_FAILED = '過去の分を読めませんでした';
export const SEARCH_PLACEHOLDER = '検索（タイトル・決めた中身・担当）';
export const HINT_MORE = '期間は区切りません。下へ送ると前の日を読み続けます';
export const HINT_END = 'ここまでで全部です';
export const READ_ONLY_NOTE = '片付いた物は読むだけです。決め直す時は課題を開いて担当と話します。';
export const emptyText = (filtered: boolean): string => (filtered ? '合う物はありません' : '片付いた物はまだありません');

export const BY: { key: DecidedBy; label: string }[] = [
  { key: 'human', label: '人が決めた' },
  { key: 'ai', label: 'AI が決めた' },
];
export const byIcon = (x: ResolvedCard): string => (x.decidedBy === 'human' ? '🙋' : '🤖');
// 行の札（人: 名前・AI: 「AI・担当の名前」）
export const byPill = (x: ResolvedCard): string =>
  (x.decidedBy === 'human' ? x.decidedByName || '人' : `AI・${x.decidedByName || '担当'}`);
// 詳しくの「誰が」
export const byText = (x: ResolvedCard): string =>
  (x.decidedBy === 'human' ? x.decidedByName || '人' : `AI（${x.decidedByName || '担当'}）`);

// 新しく読んだページを足す（同じ id は 1 つ・新しい順）
export const mergePage = (xs: ResolvedCard[], add: ResolvedCard[]): ResolvedCard[] => {
  const key=(x:ResolvedCard)=>JSON.stringify([x.bindingId,x.id,x.requestVersion??x.ref?.match(/^answer:([a-f0-9]{32})$/)?.[1]]);
  const seen = new Set(xs.map(key));
  const out = [...xs];
  for (const x of add) if (!seen.has(key(x))) { seen.add(key(x)); out.push(x); }
  return out.sort((a, b) => Date.parse(b.decidedAt) - Date.parse(a.decidedAt));
};

// 1 回の「前の分を読む」。今の会社の物が 1 枚も無いページは、続けて MAX_EMPTY_PAGES まで読む（無い会社で何度も下へ送らせない）
export async function readResolved(list: (before?: string) => Promise<ResolvedPage | null>, before?: string): Promise<ResolvedPage | null> {
  let cur = before;
  for (let i = 0; i < MAX_EMPTY_PAGES; i++) {
    const p = await list(cur);
    if (!p) return null;
    if (p.cards.length || !p.next) return p;
    cur = p.next;
  }
  return { cards: [], next: cur ?? null };
}

// 検索・絞り込み
export type HFilter = { q: string; by: DecidedBy | null; who: string[] };
export const emptyHFilter = (): HFilter => ({ q: '', by: null, who: [] });
export const isFiltered = (f: HFilter): boolean => !!f.q.trim() || !!f.by || f.who.length > 0;
export const toggleWho = (f: HFilter, w: string): HFilter => ({ ...f, who: f.who.includes(w) ? f.who.filter(x => x !== w) : [...f.who, w] });
// 押したら付ける・同じ物をもう一度押したら外す
export const toggleBy = (f: HFilter, b: DecidedBy): HFilter => ({ ...f, by: f.by === b ? null : b });

const hit = (x: ResolvedCard, q: string): boolean => {
  const s = q.trim().toLowerCase();
  return !s || [x.title, x.decision, x.agentName, x.decidedByName].join('\n').toLowerCase().includes(s);
};
// 担当の絞り込みを見ない形（担当の選択肢の数を数える時）
const base = (xs: ResolvedCard[], f: HFilter) => xs.filter(x => hit(x, f.q) && (!f.by || x.decidedBy === f.by));
export const visibleResolved = (xs: ResolvedCard[], f: HFilter): ResolvedCard[] =>
  base(xs, f).filter(x => !f.who.length || f.who.includes(x.agentName));

// 担当の選択肢: 横の数は押した後の数。多い物から並べ、0 の物は出さない（選んでいる物は 0 でも残す）
export type WhoOpt = { w: string; n: number; on: boolean };
export function whoOptions(xs: ResolvedCard[], f: HFilter): WhoOpt[] {
  const b = base(xs, f);
  const names = [...new Set([...xs.map(x => x.agentName).filter(Boolean), ...f.who])];
  return names
    .map((w, i) => ({ w, i, n: b.filter(x => x.agentName === w).length, on: f.who.includes(w) }))
    .filter(o => o.n > 0 || o.on)
    .sort((a, b2) => b2.n - a.n || a.i - b2.i)
    .map(({ i: _i, ...o }) => o);
}

// 日付ごとのまとまり。数は、その日を全部読んだ時だけ出す（まだ前を読む日 = 一番古い日は途中かもしれない）
const WD = '日月火水木金土';
const dayKeyOf = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export function dayLabel(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const md = `${d.getMonth() + 1}/${d.getDate()}（${WD[d.getDay()]}）`;
  const today = dayKeyOf(now);
  const y = new Date(now); y.setDate(y.getDate() - 1);
  const k = dayKeyOf(t);
  if (k === today) return `今日 ${md}`;
  if (k === dayKeyOf(y.getTime())) return `昨日 ${md}`;
  return d.getFullYear() === new Date(now).getFullYear() ? md : `${d.getFullYear()}/${md}`;
}
export const timeOf = (iso: string): string => { const t = Date.parse(iso); if (!Number.isFinite(t)) return ''; const d = new Date(t); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
export const whenText = (x: ResolvedCard, now: number): string => `${dayLabel(x.decidedAt, now)} ${timeOf(x.decidedAt)}`;

export type Day = { key: string; label: string; rows: ResolvedCard[]; count: number | null };
export function days(xs: ResolvedCard[], now: number, more: boolean): Day[] {
  const out: Day[] = [];
  for (const x of xs) {
    const t = Date.parse(x.decidedAt);
    const key = Number.isFinite(t) ? dayKeyOf(t) : '';
    const last = out[out.length - 1];
    if (last && last.key === key) last.rows.push(x);
    else out.push({ key, label: dayLabel(x.decidedAt, now), rows: [x], count: null });
  }
  out.forEach((d, i) => { d.count = more && i === out.length - 1 ? null : d.rows.length; });
  return out;
}
export const rowA11y = (x: ResolvedCard, now: number): string =>
  `${x.title}。決めた中身 ${x.decision}。${byText(x)}が決めた。${whenText(x, now)}`;

// ---- 画面の状態の移り方（History.tsx はこの関数だけで状態を変える）
// st: 読み始め（何も出さない）・読めた・口が無い・最初から読めなかった。gen は読み直しの回（古い回の結果を捨てる）。
// busy は通信の途中（読み直し・前の分・自動の探し）。同時には 1 つだけ。searching は検索・絞り込みで前の分を自動で読んでいる途中
export type HSt = 'loading' | 'ready' | 'unavailable' | 'failed';
export type HState = { st: HSt; rows: ResolvedCard[]; next: string | null; busy: boolean; searching: boolean; gen: number };
export const initHState = (): HState => ({ st: 'loading', rows: [], next: null, busy: false, searching: false, gen: 0 });
export type AutoEnd = 'end' | 'limit' | 'stale' | 'unavailable' | 'failed';
export type HEvent =
  | { t: 'load' } // 読み直しを始める（最初・引いた時・もう一度読む）
  | { t: 'loaded'; gen: number; page: ResolvedPage | null }
  | { t: 'loadFailed'; gen: number }
  | { t: 'more' } // 前の分を読み始める（canMore の時だけ効く）
  | { t: 'moreDone'; gen: number; page: ResolvedPage | null }
  | { t: 'moreFailed'; gen: number }
  | { t: 'autoStart' } // 検索・絞り込みで自動で前を読み始める（canMore の時だけ効く）
  | { t: 'autoPage'; gen: number; page: ResolvedPage }
  | { t: 'autoEnd'; gen: number; end: AutoEnd };
export const LOAD_FAIL_TOAST = `${HISTORY_FAILED}。引いてもう一度`;
export const MORE_FAIL_TOAST = '前の分を読めませんでした。もう一度下へ送ってください';
export const MORE_GONE_TOAST = '前の分は今は読めません。引いて読み直してください';
export const canMore = (s: HState): boolean => s.st === 'ready' && !!s.next && !s.busy && !s.searching;

export function reduce(s: HState, e: HEvent): { s: HState; toast?: string } {
  const stale = 'gen' in e && e.gen !== s.gen;
  if (stale) return { s }; // 古い回の結果は捨てる（busy は今の回の物なので触らない）
  switch (e.t) {
    case 'load': return { s: { ...s, gen: s.gen + 1, busy: true, searching: false, st: s.st === 'ready' ? 'ready' : 'loading' } };
    case 'loaded': return { s: e.page ? { ...s, busy: false, st: 'ready', rows: e.page.cards, next: e.page.next } : { ...s, busy: false, st: 'unavailable', rows: [], next: null } };
    case 'loadFailed': return { s: { ...s, busy: false, st: s.st === 'ready' ? 'ready' : 'failed' }, toast: LOAD_FAIL_TOAST };
    case 'more': return canMore(s) ? { s: { ...s, busy: true } } : { s };
    // 口が無いと返っても、読めた一覧は消さない（知らせだけ）
    case 'moreDone': return e.page ? { s: { ...s, busy: false, rows: mergePage(s.rows, e.page.cards), next: e.page.next } } : { s: { ...s, busy: false }, toast: MORE_GONE_TOAST };
    case 'moreFailed': return { s: { ...s, busy: false }, toast: MORE_FAIL_TOAST };
    case 'autoStart': return canMore(s) ? { s: { ...s, busy: true, searching: true } } : { s };
    case 'autoPage': return { s: { ...s, rows: mergePage(s.rows, e.page.cards), next: e.page.next } };
    case 'autoEnd': return { s: { ...s, busy: false, searching: false },
      toast: e.end === 'failed' ? MORE_FAIL_TOAST : e.end === 'unavailable' ? MORE_GONE_TOAST : undefined };
  }
}
// 本文に何を出すか（読み始めの間は何も出さない・口が無い・読めなかった・一覧）
export type HBody = 'none' | 'unavailable' | 'failed' | 'list';
export const bodyOf = (s: HState): HBody => (s.st === 'loading' ? 'none' : s.st === 'ready' ? 'list' : s.st);

// 検索・絞り込みが入っている間は、前が無くなるまで自動で前の分を読む（承認済みの mock: 検索と絞り込みも全期間にかかる）。
// 1 回の入力につき AUTO_PAGES ページまで。alive が false になったら（入力が変わった・読み直した）結果を使わずに止める
export const AUTO_PAGES = 40;
export async function autoSearch(o: {
  before: string; max?: number; list: (before: string) => Promise<ResolvedPage | null>; alive: () => boolean; onPage: (p: ResolvedPage) => void;
}): Promise<AutoEnd> {
  const max = o.max ?? AUTO_PAGES;
  let cur: string | null = o.before;
  for (let n = 0; cur; n++) {
    if (n >= max) return 'limit';
    let p: ResolvedPage | null;
    try { p = await o.list(cur); } catch { return o.alive() ? 'failed' : 'stale'; }
    if (!o.alive()) return 'stale';
    if (!p) return 'unavailable';
    o.onPage(p);
    cur = p.next;
  }
  return 'end';
}
// 自動で探している間の文（一番古く読んだ日が今日から何日前か）
const dayStart = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const daysBack = (rows: ResolvedCard[], now: number): number => {
  const ts = rows.map(x => Date.parse(x.decidedAt)).filter(Number.isFinite);
  return ts.length ? Math.max(0, Math.round((dayStart(now) - dayStart(Math.min(...ts))) / 86400000)) : 0;
};
export const searchingText = (n: number): string => `さかのぼって探しています（${n} 日前まで）`;
// 検索・絞り込みの値が同じかを見る鍵（変わったら前の自動の読み込みを捨てる）
export const filterKey = (f: HFilter): string => JSON.stringify([f.q.trim(), f.by, [...f.who].sort()]);

// 下へ送った時に前の分を読むか（下の端から 400 の所まで来たら）
export const nearEnd = (e: { layoutMeasurement: { height: number }; contentOffset: { y: number }; contentSize: { height: number } }): boolean =>
  e.layoutMeasurement.height + e.contentOffset.y >= e.contentSize.height - 400;
