// plugin の画面のタブの決め方（仕様 docs/design/2026-11-29-mobile-plugin-screens.md の 2-6・2-8）。
// タブは 5 つのまま。plugin の画面が無ければ今のまま（受信箱・秘書・ボード・号・会社）。
// plugin の画面がある時は、ボードの位置を「その他」にして、ボードと plugin の画面をその中に並べる。
// ボードが plugin に移った（pluginKey aioffice.board）あとで、plugin の画面が 1 つだけならその画面のタブにする。
import { MAIN_TABS, type MainTab } from '../chat/labels.ts';
import type { ScreenDoc } from './doc.ts';

export const BOARD_PLUGIN_KEY = 'aioffice.board';
export type MoreItem = { kind: 'core'; id: 'board'; label: string } | { kind: 'plugin'; pluginKey: string; label: string };
export type Slot = { kind: 'none' } | { kind: 'single'; pluginKey: string; label: string } | { kind: 'more'; items: MoreItem[] };
export type TabDef = { id: MainTab; icon: string; label: string };

export function slotOf(docs: ScreenDoc[]): Slot {
  const withTab = docs.filter(d => d.tab && d.screens.length);
  if (!withTab.length) return { kind: 'none' };
  const plugins: MoreItem[] = withTab.map(d => ({ kind: 'plugin', pluginKey: d.pluginKey, label: d.tab?.label ?? '' }));
  const boardMoved = withTab.some(d => d.pluginKey === BOARD_PLUGIN_KEY);
  const items: MoreItem[] = boardMoved ? plugins : [{ kind: 'core', id: 'board', label: 'ボード' }, ...plugins];
  const only = items.length === 1 ? items[0] : null;
  if (only && only.kind === 'plugin') return { kind: 'single', pluginKey: only.pluginKey, label: only.label };
  return { kind: 'more', items };
}

export function tabsFor(slot: Slot): TabDef[] {
  if (slot.kind === 'none') return MAIN_TABS;
  const at: TabDef = slot.kind === 'single' ? { id: 'plugin', icon: '🧩', label: slot.label } : { id: 'more', icon: '➕', label: 'その他' };
  return MAIN_TABS.map(t => (t.id === 'board' ? at : t));
}

// 今の stack の道が、plugin の画面の形に合うか（合わない時は呼び手がボードに戻す）。
// plugin のタブは画面が 1 つの時だけ・「その他」は 2 つ以上の時だけ・plugin の画面はその文書がある時だけ
export type RouteLike = { name: string; pluginKey?: string };
export function fitsSlot(routes: RouteLike[], docs: ScreenDoc[]): boolean {
  const slot = slotOf(docs);
  return routes.every(r => {
    if (r.name === 'plugin') return slot.kind === 'single';
    if (r.name === 'more') return slot.kind === 'more';
    if (r.name === 'pscreen') return docs.some(d => d.pluginKey === r.pluginKey && d.screens.length > 0);
    return true;
  });
}
