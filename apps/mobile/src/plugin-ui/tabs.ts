// plugin の画面の入口の決め方（仕様 docs/design/2026-11-29-mobile-plugin-screens.md の 2-6・2-8 を、
// docs/design/2026-12-17-secretary-task-manager.md の 2 の 48 で改めた形）。
// 下のタブは 5 つで固定（受信箱・秘書・予定とタスク・号・会社）。今までボードの位置に出していた plugin の画面は、
// 「会社」のタブの中の行（会社のタスクボードの下）に並べる。予定とタスク（aioffice.tasks）は自前の画面なので行にしない。
import { MAIN_TABS, type MainTab } from '../chat/labels.ts';
import type { ScreenDoc } from './doc.ts';

export const TASKS_PLUGIN_KEY = 'aioffice.tasks';
export type PluginRow = { pluginKey: string; label: string };
export type TabDef = { id: MainTab; icon: string; label: string };

// 会社のタブに並べる plugin の画面（タブの名前を宣言し、画面が 1 つ以上ある文書だけ）
export function pluginRowsOf(docs: ScreenDoc[]): PluginRow[] {
  return docs.filter(d => d.tab && d.screens.length && d.pluginKey !== TASKS_PLUGIN_KEY).map(d => ({ pluginKey: d.pluginKey, label: d.tab?.label ?? '' }));
}

export const tabsFor = (): TabDef[] => MAIN_TABS;

// 今の stack の道が、plugin の画面の形に合うか（plugin の画面はその文書がある時だけ。合わない時は呼び手が会社のタブに戻す）
export type RouteLike = { name: string; pluginKey?: string };
export function fitsSlot(routes: RouteLike[], docs: ScreenDoc[]): boolean {
  return routes.every(r => (r.name === 'pscreen' ? docs.some(d => d.pluginKey === r.pluginKey && d.screens.length > 0) : true));
}
