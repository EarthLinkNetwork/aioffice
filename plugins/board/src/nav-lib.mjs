// タスクボードの「どの表示を出すか」と、左メニューの入口（「タスクボード」・「秘書」）の計算（画面の外の純関数）。
// 2026-12-16 の決め（docs/ops/agent-runtime.md の「タスクボードの画面の入口」。左メニューに「秘書」を足す・URL の ?view=desk で秘書を開く）。
// 表示は URL の view= が先、無ければ browser に覚えた前回の表示、それも無ければ「秘書」。URL から開いただけでは、覚えた好みを書き換えない。
export const VIEWS = ['desk', 'kanban', 'list'];
export const DEFAULT_VIEW = 'desk';

// URL の view=（VIEWS の値だけ）。無い・知らない値は null
export function viewFrom(search) {
  const v = new URLSearchParams(String(search || '')).get('view');
  return VIEWS.includes(v) ? v : null;
}

// 出す表示。stored は覚えていた前回の表示（読めない・知らない値は既定）。fromUrl = URL の指定で決まったか
export function resolveView(search, stored) {
  const u = viewFrom(search);
  if (u) return { view: u, fromUrl: true };
  return { view: VIEWS.includes(stored) ? stored : DEFAULT_VIEW, fromUrl: false };
}

// 左メニューの「秘書」の行き先
export const secretaryHref = boardPath => `${boardPath}?view=desk`;

// 右上の切り替えで別の表示を選んだ後の URL の search（view だけ外す。ほかの印は残す）。付ける物が無ければ ''
export function searchWithoutView(search) {
  const q = new URLSearchParams(String(search || ''));
  q.delete('view');
  const s = q.toString();
  return s ? `?${s}` : '';
}

// 件のページを閉じた後の URL（履歴を戻れず、新しく積む時）。URL の指定で出していた表示は、URL にも残す（表示と URL を食い違わせない）
export function closeCaseHref(boardPath, view, fromUrl) {
  return fromUrl && VIEWS.includes(view) ? `${boardPath}?view=${view}` : boardPath;
}

// 件のページの URL。URL の指定で出していた表示から入る時は view も残す（再読み込み・新しいタブの後の「← 戻る」も、来た表示へ戻る）
export function openCaseHref(boardPath, id, view, fromUrl) {
  const q = `case=${encodeURIComponent(id)}`;
  return fromUrl && VIEWS.includes(view) ? `${boardPath}?view=${view}&${q}` : `${boardPath}?${q}`;
}

// 「← 戻る」で履歴を 1 つ戻してよい件か。一覧から入って積んだ履歴にだけ印を付ける（直に開いた件で戻るとボードの外へ、件から移った件で戻ると前の件へ行ってしまう）
export const CASE_STATE = { aiobCase: true };
export const isPushedCase = state => state?.aiobCase === true;

// 左メニューの押した時: 今がボードのページなら、全画面の移動にせず履歴に積んで画面の中で切り替える（同じ href なら何もしない）。
// それ以外は本体のリンクの動き（全画面の移動か本体の SPA）に任せる。'spa' | 'same' | 'host'
const trimSlash = p => String(p || '').replace(/\/+$/, '');
export function sidebarClickPlan({ pathname, search = '', boardPath, href }) {
  if (trimSlash(pathname) !== trimSlash(boardPath)) return 'host';
  return `${pathname}${search}` === href ? 'same' : 'spa';
}
