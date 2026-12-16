// タスクボードの計算（RN に依らない部分）。言葉と動きは mock docs/mocks/mobile-board-history-rules.html の「タスクボード」に合わせる。
// 上の絞り込みは 1 行にたたみ、選んだ物だけチップで残す。中身は すぐ絞る・状態・ラベル・担当。数の少ない物から並べ、0 の物は出さない。
import type { BoardColumn, BoardIssue, IssueComment } from '../notify/client';

export const COLUMNS: { key: BoardColumn; label: string }[] = [
  { key: 'todo', label: '未着手' },
  { key: 'doing', label: '進行中' },
  { key: 'review', label: '確認待ち' },
  { key: 'back', label: '差し戻し' },
  { key: 'blocked', label: '止まっている' },
  { key: 'done', label: '完了' },
];
export const columnLabel = (k: BoardColumn): string => COLUMNS.find(c => c.key === k)?.label ?? '';

export type QuickKey = 'mine' | 'week' | 'today';
export const QUICK: { key: QuickKey; label: string }[] = [
  { key: 'mine', label: '自分が決める' },
  { key: 'week', label: '今週が期限' },
  { key: 'today', label: '今日動いた' },
];
const quickLabel = (k: string) => QUICK.find(q => q.key === k)?.label ?? k;

export type Group = 'quick' | 'st' | 'lab' | 'who';
export const GROUPS: { key: Group; label: string }[] = [
  { key: 'quick', label: 'すぐ絞る' },
  { key: 'st', label: '状態' },
  { key: 'lab', label: 'ラベル' },
  { key: 'who', label: '担当' },
];
export type Filter = Record<Group, string[]>;
export const emptyFilter = (): Filter => ({ quick: [], st: [], lab: [], who: [] });
export const filterSize = (f: Filter): number => f.quick.length + f.st.length + f.lab.length + f.who.length;
// 押したら付ける・もう一度押したら外す（新しい物を返す）
export const toggle = (f: Filter, g: Group, v: string): Filter =>
  ({ ...f, [g]: f[g].includes(v) ? f[g].filter(x => x !== v) : [...f[g], v] });

export type View = 'kanban' | 'list';
export const otherView = (v: View): View => (v === 'kanban' ? 'list' : 'kanban');
// 右上の切り替え（mock: Kanban の時は「☰ リスト」、リストの時は「▦ Kanban」）
export const viewAction = (v: View): string => (v === 'kanban' ? '☰ リスト' : '▦ Kanban');

const DAY = 86400000;
const dayStart = (now: number) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); };
// 今週が期限: 期限が今日から 6 日後まで（過ぎた物も含む）。完了は入れない
export const dueThisWeek = (x: BoardIssue, now: number): boolean => {
  if (!x.due || x.column === 'done') return false;
  const [y, m, d] = x.due.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return false;
  return new Date(y, m - 1, d).getTime() < dayStart(now) + 7 * DAY;
};

// JST（UTC+9）で「今日」かを見る。updatedAt・コメントの時は ISO（UTC）なので、JST の日の区切りに合わせて判定する
const JST = 9 * 3600000;
const jstDay = (ms: number): number => Math.floor((ms + JST) / DAY);
export const isTodayJst = (iso: string | undefined, now: number): boolean => {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return false;
  return jstDay(t) === jstDay(now);
};
// 今日動いた課題: 状態などが今日変わった（updatedAt が今日）か、今日コメントが付いた（recent のどれかの時が今日）
export const updatedToday = (x: BoardIssue, now: number): boolean =>
  isTodayJst(x.updatedAt, now) || !!x.recent?.some(r => isTodayJst(r.at, now));

const inGroup = (x: BoardIssue, g: Group, v: string, now: number): boolean =>
  g === 'quick' ? (v === 'mine' ? !!x.mine : v === 'week' ? dueThisWeek(x, now) : updatedToday(x, now))
  : g === 'st' ? x.column === v
  : g === 'lab' ? x.labels.includes(v)
  : x.agentName === v;

// すぐ絞るは「どれも」（自分が決める かつ 今週が期限）。ほかの種類の中は「どれか」、種類の間は「どれも」。skip の種類は見ない（その種類の数を数える時）
export function matches(x: BoardIssue, f: Filter, now: number, skip?: Group): boolean {
  for (const { key: g } of GROUPS) {
    if (g === skip || !f[g].length) continue;
    if (g === 'quick' ? !f.quick.every(v => inGroup(x, g, v, now)) : !f[g].some(v => inGroup(x, g, v, now))) return false;
  }
  return true;
}
export const visible = (xs: BoardIssue[], f: Filter, now: number): BoardIssue[] => xs.filter(x => matches(x, f, now));

export type Opt = { v: string; label: string; n: number; on: boolean };
// 絞り込みの中の選択肢: 横の数は押した後の数（自分の種類は外して数える）。数の少ない物から先に並べ、0 の物は出さない（選んでいる物は 0 でも残す）
export function options(xs: BoardIssue[], f: Filter, g: Group, now: number): Opt[] {
  const vals = g === 'quick' ? QUICK.map(q => q.key as string)
    : g === 'st' ? COLUMNS.map(c => c.key as string)
    : g === 'lab' ? [...new Set(xs.flatMap(x => x.labels))]
    : [...new Set(xs.map(x => x.agentName).filter(Boolean))];
  const base = xs.filter(x => matches(x, f, now, g));
  return vals
    .map((v, i) => ({ v, i, label: g === 'quick' ? quickLabel(v) : g === 'st' ? columnLabel(v as BoardColumn) : v, n: base.filter(x => inGroup(x, g, v, now)).length, on: f[g].includes(v) }))
    .filter(o => o.n > 0 || o.on)
    .sort((a, b) => a.n - b.n || a.i - b.i)
    .map(({ i: _i, ...o }) => o);
}

// 1 つの種類で先に出す数（多い時は「ほか n」で開く・mock と同じ 6）
export const FOLD = 6;
export const folded = (os: Opt[], more: boolean): { shown: Opt[]; rest: number } =>
  (more || os.length <= FOLD ? { shown: os, rest: 0 } : { shown: os.slice(0, FOLD), rest: os.length - FOLD });
export const moreLabel = (more: boolean, rest: number): string => (more ? '少なく出す' : `ほか ${rest}`);

// たたんだ 1 行に残すチップ（選んだ物だけ・× で外す）
export type SelChip = { g: Group; v: string; label: string };
export const selectedChips = (f: Filter): SelChip[] =>
  GROUPS.flatMap(({ key: g }) => f[g].map(v => ({ g, v, label: g === 'quick' ? quickLabel(v) : g === 'st' ? columnLabel(v as BoardColumn) : v })));
export const filterButton = (open: boolean, n: number): string => `絞り込み ${open ? '▴' : '▾'}${n ? ` ${n}` : ''}`;
export const noFilterNote = (total: number): string => `絞り込みなし・${total} 枚`;
export const closeLabel = (n: number): string => `閉じる（${n} 枚）`;
export const FILTER_NOTE = '数の少ない物から並べています。0 の物は出しません。';

// 出す列（状態で絞った時はその列だけ）。札の無い列は細くたたむ
export type Col = { key: BoardColumn; label: string; issues: BoardIssue[]; thin: boolean };
export function columns(xs: BoardIssue[], f: Filter): Col[] {
  return COLUMNS.filter(c => !f.st.length || f.st.includes(c.key)).map(c => {
    const issues = xs.filter(x => x.column === c.key)
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))); // 新しく動いた順
    return { ...c, issues, thin: !issues.length };
  });
}
// 列の頭の数（完了は直近 7 日だけ）
export const columnCount = (c: Col): string => `${c.issues.length}${c.key === 'done' ? '・直近 7 日' : ''}`;
// リストは札のある列だけ
export const listGroups = (cols: Col[]): Col[] => cols.filter(c => c.issues.length);

// サーバーにボードの口がまだ無い時（口の無い 404）に出す文
export const BOARD_UNAVAILABLE = 'タスクボードはまだ使えません。通知の中継が課題の一覧に対応すると、ここに出ます';
export const EMPTY ='この絞り込みに合う課題はありません';
export const HINT_KANBAN = '列は横に送る・札を押すと開く・長押しで状態を変える';
export const HINT_LIST = '押すと開く・長押しで状態を変える';

const md = (iso: string) => { const s = iso.slice(5, 10); return s.length === 5 ? s.replace('-', '/') : ''; };
// 札の下の小さい文字（担当・期限・完了・自分が決める）
export const dueText = (x: BoardIssue): string | null => (x.due ? `期限 ${md(x.due)}` : null);
export const doneText = (x: BoardIssue): string | null => (x.doneAt ? `${md(x.doneAt)} 完了` : null);
// 今日動いた課題に出すバッジ（札の上）。読み上げにも足す
export const TODAY_BADGE = '今日更新';
export const issueA11y = (x: BoardIssue, now?: number): string =>
  `${now !== undefined && updatedToday(x, now) ? `${TODAY_BADGE}・` : ''}${x.title}（長押しで状態を変える）`;

// 長押しで出る「状態を変える」の選択（今の状態に印。差し戻しは「未着手＋差し戻しのラベル」で送る = Web のボードと同じ）
export type StatusOpt = { key: BoardColumn; label: string; note?: string; current: boolean };
export const statusTitle = (x: BoardIssue): string => `状態を変える（今は ${columnLabel(x.column)}）`;
export const statusOptions = (x: BoardIssue): StatusOpt[] =>
  COLUMNS.map(c => ({ key: c.key, label: c.label, current: c.key === x.column,
    ...(c.key === 'back' ? { note: '未着手＋差し戻しのラベル' } : c.key === x.column ? { note: '今の状態' } : {}) }));

// 選んだ時の次の段: 同じ状態なら送らない
export type MoveStep = { send: false; toast: string } | { send: true };
export const moveStep = (x: BoardIssue, to: BoardColumn): MoveStep =>
  (x.column === to ? { send: false, toast: '状態は変わっていません' } : { send: true });
export const movedToast = (x: BoardIssue, to: BoardColumn, applied: boolean): string =>
  (applied ? `「${x.title}」を${columnLabel(to)}にしました` : `「${x.title}」を${columnLabel(to)}にするよう送りました。少しすると反映されます`);
// 送れた後、手元の一覧も動かす（読み直しを待たずに札が列を移る）。完了にした物は完了の時を今にする
export const applyMove = (xs: BoardIssue[], id: string, to: BoardColumn, now: number): BoardIssue[] =>
  xs.map(x => (x.id !== id ? x : { ...x, column: to, updatedAt: new Date(now).toISOString(), ...(to === 'done' ? { doneAt: new Date(now).toISOString() } : {}) }));

// 課題の画面の本文と最近の経緯（TestFlight の指摘 F4）。コメントの見出し: 「書いた人 · 月/日 時:分」（時が読めなければ名前だけ）
export function commentHead(r: IssueComment): string {
  const t = Date.parse(r.at);
  const d = Number.isFinite(t) ? new Date(t) : null;
  const when = d ? `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}` : '';
  return [r.author || '—', when].filter(Boolean).join(' · ');
}
// 本文も経緯も無い（古い plugin）時は、今のまま Web の課題のページで読む
export const hasIssueText = (x: BoardIssue): boolean => !!x.body || !!x.recent?.length;
