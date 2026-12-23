import { dailyLabel } from '../../product-labels.mjs';
// AI カンパニーの画面の左メニュー（純関数・画面の外）。並びはモックと仕様に合わせる:
// ダッシュボード → AI オフィス → 受信箱 → 秘書 → タスクボード → 日刊 → 会社 → 設定（仕様 2026-12-19 §決まった事 4）。
// 各項目は in-page の section か、既にある会社ごとの画面への nav のどちらか。nav の行き先は「今ある物（使い回す）」§のとおり。
// nav の href は会社の prefix を頭に付ける（本体の resolveHref と同じ形）。section は画面の中で切り替える。

// 項目の定義（id・ラベル・絵文字・開き方）。ラベルは日本語（この画面の既定の言語）。
// icon はモック（docs/mocks/paperclip-ai-company-console.html v2）の各行の絵文字に合わせる（見た目の契約）。
export const MENU = [
  { id: 'dashboard', label: 'ダッシュボード', icon: '📊', open: { kind: 'section' } },
  { id: 'office', label: 'AI オフィス', icon: '🖼️', open: { kind: 'nav', route: 'office' } },
  { id: 'inbox', label: '受信箱', icon: '📥', open: { kind: 'section' } },
  { id: 'secretary', label: '秘書', icon: '💬', open: { kind: 'nav', route: 'board', search: '?view=desk' } },
  // 作る順 4（仕様 2026-12-19 §作る順 4・§言葉の分け方）: 「タスクボード」は人がやる事（＝自分のタスク）。
  // 行き先は tasks の plugin（人ごとのタスクの正本）にした。全部の課題の Kanban は「会社」section の「AI の仕事」へ移した
  // （会社 section が board の ?view=kanban を開く・sections.mjs）。ラベルは承認済みモック v2（🗂️ タスクボード）に合わせて据え置く。
  { id: 'taskboard', label: 'タスクボード', icon: '🗂️', open: { kind: 'nav', route: 'plans' } },
  { id: 'dailytimes', label: dailyLabel, icon: '📰', open: { kind: 'section' } },
  { id: 'company', label: '会社', icon: '🏢', open: { kind: 'section' } },
  { id: 'settings', label: '設定', icon: '⚙️', open: { kind: 'section' } },
];

export const DEFAULT_MENU_ID = 'dashboard';

// メニューの id が既知か
export function isMenuId(id) {
  return MENU.some(m => m.id === id);
}

// 会社の prefix から nav 項目の href を作る。section 項目は null（画面の中で出す）。
// prefix が無い時は、行き先を作れないので null（呼ぶ側は押せないようにする）。
export function menuHref(item, prefix) {
  if (!item || item.open?.kind !== 'nav') return null;
  const p = String(prefix || '');
  if (!p) return null;
  return `/${encodeURIComponent(p)}/${item.open.route}${item.open.search || ''}`;
}

// 押した時にどうするか: 'nav'（別画面へ移る・href 付き）か 'section'（画面の中で section を出す）。
// nav で prefix が無い時は section の dashboard に落とす（行き先を作れないため）。
export function menuAction(item, prefix) {
  if (!item) return { kind: 'section', id: DEFAULT_MENU_ID };
  if (item.open?.kind === 'nav') {
    const href = menuHref(item, prefix);
    return href ? { kind: 'nav', href } : { kind: 'section', id: DEFAULT_MENU_ID };
  }
  return { kind: 'section', id: item.id };
}
