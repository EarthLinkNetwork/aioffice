// plugin の画面の文書の読み取りと、kanban・list・sheet の形の計算（RN に依らない部分）。
// 仕様: docs/design/2026-11-29-mobile-plugin-screens.md の 2-4（部品）・2-6（タブ・中核の名前）・2-9（突き合わせ表）。
// アプリは行の意味を知らず、文書の宣言どおりに列・まとまり・状態の選択肢を作る。今のボード（board/logic.ts）と同じ形になることを試験で確かめる。
import { visible, type Ctx, type Facet, type Row, type Selection } from './facets.ts';

export const APP_PLUGIN_UI_VERSION = 1;
// 中核のタブ・画面の名前（plugin のタブに使わせない）
export const RESERVED_TAB_LABELS = ['受信箱', '秘書', '号', '会社', '設定', 'その他'];

export type Group = { v: string; label: string; countSuffix?: string };
export type KanbanSpec = {
  type: 'kanban' | 'list';
  groupBy: string; // 行の欄（列を分ける値）
  groups: Group[];
  groupsFacet?: string; // この種類で選んだ時は、選んだ列だけ出す
  sortBy?: { field: string; dir: 'asc' | 'desc' };
  facets: Facet[];
  rows?: Row[]; // 画面の行（文書に入れて置く）
  card?: CardSpec; // 札の描き方
  longPress?: string; // 長押しで開く sheet の id
  view?: 'kanban' | 'list';
};
// 札の描き方（どの欄を出すか。値の意味はアプリは知らない）
export type CardSpec = { title: string; meta?: string[]; tags?: string; note?: string; viewerBadge?: { field: string; label: string } };
export type SheetOption = { v: string; label: string; note?: string };
// 操作の危なさ（仕様 2-6）。宣言が無い時は irreversible として扱う。今のアプリは internal の操作だけを送る（確認の画面はまだ無い）
export type Risk = 'internal' | 'external' | 'money' | 'irreversible';
export const RISKS: Risk[] = ['internal', 'external', 'money', 'irreversible'];
export type SheetSpec = {
  type: 'sheet';
  id?: string;
  actionId?: string; // 選んだ時に送る操作（宛先は同じ pluginKey）
  field: string; // 今の値の欄
  title: string; // {current} を今の値の名前に置き換える
  options: SheetOption[];
  currentNote: string; // 今の値の選択肢に付ける注記（自分の注記がある物は自分の注記）
  unchangedToast: string; // 同じ値を選んだ時（送らない）
  risk: Risk; // 読み取りで必ず埋める（無ければ irreversible）
};
export type Component = KanbanSpec | SheetSpec | { type: 'unsupported'; original: string; fallback: string };
export type Screen = { id: string; title: string; components: Component[] };
export type ScreenDoc = { pluginKey: string; tab: { label: string } | null; screens: Screen[] };
export type Parsed = { ok: true; doc: ScreenDoc } | { ok: false; reason: 'bad-doc' | 'needs-update' | 'reserved-tab'; fallback: string };

const KNOWN = new Set(['kanban', 'list', 'sheet']);
const BROKEN = 'この部品は読めませんでした';
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const NEEDS_UPDATE = 'この画面を見るにはアプリの更新が要ります';

// 中核の名前と同じ名前は断る。2 文字以上の中核の名前を含む名前も断る（「会社の設定」）。1 文字の「号」は同じ時だけ（「番号表」は使える）
export const reservedTab = (label: string): boolean => RESERVED_TAB_LABELS.some(r => label === r || (r.length >= 2 && label.includes(r)));

// 部品の形の確かめ（plugin が置く文書は信じない）。崩れた部品は null（呼び手が fallback の文にする）
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);
function predOk(p: unknown): boolean {
  if (!isObj(p) || !isStr(p.field)) return false;
  if (p.op === 'eq' || p.op === 'includes') return isStr(p.value);
  if (p.op === 'truthy' || p.op === 'viewerIn') return true;
  if (p.op === 'dateWithin') return typeof p.days === 'number' && Number.isFinite(p.days)
    && (p.exceptWhen === undefined || (isObj(p.exceptWhen) && isStr(p.exceptWhen.field) && isStr(p.exceptWhen.value)));
  return false;
}
function facetOk(f: unknown): boolean {
  if (!isObj(f) || !isStr(f.id) || !isStr(f.label) || (f.mode !== 'any' && f.mode !== 'all') || !isObj(f.options)) return false;
  const o = f.options;
  if (o.kind === 'static') return Array.isArray(o.items) && o.items.every(i => isObj(i) && isStr(i.v) && isStr(i.label) && predOk(i.pred));
  if (o.kind === 'field') return isStr(o.field) && (o.op === 'eq' || o.op === 'includes');
  return false;
}
function kanbanOf(c: Record<string, unknown>): KanbanSpec | null {
  if (!isStr(c.groupBy) || !Array.isArray(c.groups) || !c.groups.every(g => isObj(g) && isStr(g.v) && isStr(g.label) && (g.countSuffix === undefined || isStr(g.countSuffix)))) return null;
  const facets = c.facets === undefined ? [] : c.facets;
  if (!Array.isArray(facets) || !facets.every(facetOk)) return null;
  if (c.groupsFacet !== undefined && !isStr(c.groupsFacet)) return null;
  if (c.sortBy !== undefined && !(isObj(c.sortBy) && isStr(c.sortBy.field) && (c.sortBy.dir === 'asc' || c.sortBy.dir === 'desc'))) return null;
  if (c.rows !== undefined && !(Array.isArray(c.rows) && c.rows.every(isObj))) return null;
  const card = c.card;
  if (card !== undefined && !(isObj(card) && isStr(card.title) && (card.meta === undefined || isStrArr(card.meta)) && (card.tags === undefined || isStr(card.tags))
    && (card.note === undefined || isStr(card.note)) && (card.viewerBadge === undefined || (isObj(card.viewerBadge) && isStr(card.viewerBadge.field) && isStr(card.viewerBadge.label))))) return null;
  if (c.longPress !== undefined && !isStr(c.longPress)) return null;
  if (c.view !== undefined && c.view !== 'kanban' && c.view !== 'list') return null;
  return { ...(c as unknown as KanbanSpec), type: c.type === 'list' ? 'list' : 'kanban', facets: facets as Facet[] };
}
function sheetOf(c: Record<string, unknown>): SheetSpec | null {
  if (!isStr(c.field) || !isStr(c.title) || !Array.isArray(c.options) || !c.options.every(o => isObj(o) && isStr(o.v) && isStr(o.label) && (o.note === undefined || isStr(o.note)))) return null;
  if ((c.id !== undefined && !isStr(c.id)) || (c.actionId !== undefined && !isStr(c.actionId))) return null;
  const risk: Risk = RISKS.includes(c.risk as Risk) ? (c.risk as Risk) : 'irreversible';
  return { ...(c as unknown as SheetSpec), type: 'sheet', currentNote: isStr(c.currentNote) ? c.currentNote : '', unchangedToast: isStr(c.unchangedToast) ? c.unchangedToast : '', risk };
}

// 文書の読み取り。部品が知らない種類か形が崩れていれば、その部品だけ fallback の文に替える（画面全体は落とさない）
export function parseDoc(raw: unknown, pluginKey: string, appVersion = APP_PLUGIN_UI_VERSION): Parsed {
  if (!isObj(raw) || !Array.isArray(raw.screens)) return { ok: false, reason: 'bad-doc', fallback: 'この画面は読めませんでした' };
  if (typeof raw.minAppVersion === 'number' && raw.minAppVersion > appVersion) {
    return { ok: false, reason: 'needs-update', fallback: typeof raw.fallback === 'string' ? raw.fallback : NEEDS_UPDATE };
  }
  const tabLabel = isObj(raw.tab) && typeof raw.tab.label === 'string' ? raw.tab.label.trim() : '';
  if (tabLabel && reservedTab(tabLabel)) {
    return { ok: false, reason: 'reserved-tab', fallback: 'この画面のタブの名前は使えません' };
  }
  const screens: Screen[] = raw.screens.filter(isObj).map(s => ({
    id: String(s.id ?? ''),
    title: String(s.title ?? ''),
    components: (Array.isArray(s.components) ? s.components : []).filter(isObj).map((c): Component => {
      const type = String(c.type ?? '');
      if (KNOWN.has(type)) {
        const ok = type === 'sheet' ? sheetOf(c) : kanbanOf(c);
        return ok ?? { type: 'unsupported', original: type, fallback: BROKEN };
      }
      return { type: 'unsupported', original: type, fallback: typeof c.fallback === 'string' ? c.fallback : NEEDS_UPDATE };
    }),
  })).filter(s => s.id);
  return { ok: true, doc: { pluginKey, tab: tabLabel ? { label: tabLabel } : null, screens } };
}

export type GroupCol = { v: string; label: string; rows: Row[]; thin: boolean; countText: string };
// 列（kanban）とまとまり（list）。絞り込みの後の行を列に分け、宣言の順に並べる
export function groupColumns(rows: Row[], spec: KanbanSpec, sel: Selection, ctx: Ctx): GroupCol[] {
  const shown = visible(rows, spec.facets, sel, ctx);
  const only = spec.groupsFacet ? (sel[spec.groupsFacet] ?? []) : [];
  const sb = spec.sortBy;
  return spec.groups.filter(g => !only.length || only.includes(g.v)).map(g => {
    const rs = shown.filter(r => String(r[spec.groupBy] ?? '') === g.v);
    if (sb) {
      rs.sort((a, b) => {
        const c = String(a[sb.field] ?? '').localeCompare(String(b[sb.field] ?? ''));
        return sb.dir === 'desc' ? -c : c;
      });
    }
    return { v: g.v, label: g.label, rows: rs, thin: !rs.length, countText: `${rs.length}${g.countSuffix ?? ''}` };
  });
}
// list はまとまりのある物だけ
export const listGroups = (cols: GroupCol[]): GroupCol[] => cols.filter(c => c.rows.length);

export type SheetOpt = { v: string; label: string; note?: string; current: boolean };
const labelOf = (spec: SheetSpec, v: string) => spec.options.find(o => o.v === v)?.label ?? '';
export const sheetTitle = (row: Row, spec: SheetSpec): string => spec.title.replace('{current}', labelOf(spec, String(row[spec.field] ?? '')));
export const sheetOptions = (row: Row, spec: SheetSpec): SheetOpt[] => {
  const cur = String(row[spec.field] ?? '');
  return spec.options.map(o => ({ v: o.v, label: o.label, current: o.v === cur,
    ...(o.note ? { note: o.note } : o.v === cur ? { note: spec.currentNote } : {}) }));
};
// アプリから送ってよい操作か（確かめの画面ができるまでは internal だけ）
export const canSendFromApp = (spec: SheetSpec): boolean => spec.risk === 'internal';
export type SheetStep = { send: false; toast: string } | { send: true };
export const sheetStep = (row: Row, spec: SheetSpec, v: string): SheetStep =>
  (String(row[spec.field] ?? '') === v ? { send: false, toast: spec.unchangedToast } : { send: true });
