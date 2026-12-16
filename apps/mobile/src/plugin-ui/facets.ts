// plugin の画面の絞り込みの宣言（facets）と述語の計算（RN に依らない部分）。
// 仕様: docs/design/2026-11-29-mobile-plugin-screens.md の 2-4（絞り込みの宣言・述語）と 2-9（突き合わせ表）。
// アプリは行の意味を知らず、plugin が文書に書いた宣言どおりに数え・絞る。今のボード（board/logic.ts）と同じ答えになることを試験で確かめる。

export type Row = Record<string, unknown>;

// 述語は決まった型だけ（plugin のコードはアプリで動かさない）
export type Predicate =
  | { op: 'eq'; field: string; value: string }
  | { op: 'includes'; field: string; value: string }
  | { op: 'truthy'; field: string }
  | { op: 'viewerIn'; field: string } // 行の欄（user id の一覧）に見ている人が入っているか
  | { op: 'dateWithin'; field: string; days: number; includePast?: boolean; exceptWhen?: { field: string; value: string } };

export type FacetOption = { v: string; label: string; pred: Predicate };
export type FacetOptions =
  | { kind: 'static'; items: FacetOption[] }
  // 行の欄の値を集める（行の順に初めて出た順）。includes は配列の欄
  | { kind: 'field'; field: string; op: 'eq' | 'includes' };

export type Facet = { id: string; label: string; mode: 'any' | 'all'; options: FacetOptions };
export type Selection = Record<string, string[]>;
export type Ctx = { viewer: string | null; now: number };

const DAY = 86400000;
const dayStart = (now: number) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); };
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

const dateWithin = (row: Row, p: Extract<Predicate, { op: 'dateWithin' }>, ctx: Ctx): boolean => {
  if (p.exceptWhen && str(row[p.exceptWhen.field]) === p.exceptWhen.value) return false;
  const due = str(row[p.field]);
  if (!due) return false;
  const [y, m, d] = due.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return false;
  const t = new Date(y, m - 1, d).getTime();
  const start = dayStart(ctx.now);
  if (!p.includePast && t < start) return false;
  return t < start + (p.days + 1) * DAY;
};

// 述語の型ごとの当てはめ（型を全部書く。文書は plugin が書くので、知らない型は実行時にも来うる）
const TESTS: { [K in Predicate['op']]: (row: Row, p: Extract<Predicate, { op: K }>, ctx: Ctx) => boolean } = {
  eq: (row, p) => str(row[p.field]) === p.value,
  includes: (row, p) => arr(row[p.field]).includes(p.value),
  truthy: (row, p) => !!row[p.field],
  viewerIn: (row, p, ctx) => !!ctx.viewer && arr(row[p.field]).includes(ctx.viewer),
  dateWithin,
};

export function test(row: Row, p: Predicate, ctx: Ctx): boolean {
  const fn = (TESTS as Record<string, ((row: Row, p: Predicate, ctx: Ctx) => boolean) | undefined>)[p.op];
  if (fn) return fn(row, p, ctx);
  // 知らない述語は当てはまらない扱い（画面は落とさない）。新しいアプリが要る印として残す
  console.warn('plugin-ui: 知らない述語', String((p as { op?: unknown }).op));
  return false;
}

const fieldPred = (o: Extract<FacetOptions, { kind: 'field' }>, v: string): Predicate =>
  (o.op === 'includes' ? { op: 'includes', field: o.field, value: v } : { op: 'eq', field: o.field, value: v });

// 種類の選択肢の一覧（数える前）
export function facetValues(rows: Row[], f: Facet): FacetOption[] {
  if (f.options.kind === 'static') return f.options.items;
  const o = f.options;
  const vals = o.op === 'includes' ? rows.flatMap(r => arr(r[o.field])) : rows.map(r => str(r[o.field])).filter(Boolean);
  return [...new Set(vals)].map(v => ({ v, label: v, pred: fieldPred(o, v) }));
}

const predOf = (rows: Row[], f: Facet, v: string): Predicate | null => {
  if (f.options.kind === 'static') return f.options.items.find(i => i.v === v)?.pred ?? null;
  return fieldPred(f.options, v);
};

// 種類の中は mode（any=どれか・all=どれも）、種類の間は どれも。skip の種類は見ない（その種類の数を数える時）
export function matches(row: Row, facets: Facet[], sel: Selection, ctx: Ctx, skip?: string, rows: Row[] = []): boolean {
  for (const f of facets) {
    const vs = sel[f.id] ?? [];
    if (f.id === skip || !vs.length) continue;
    const hit = (v: string) => { const p = predOf(rows, f, v); return !!p && test(row, p, ctx); };
    if (f.mode === 'all' ? !vs.every(hit) : !vs.some(hit)) return false;
  }
  return true;
}
export const visible = (rows: Row[], facets: Facet[], sel: Selection, ctx: Ctx): Row[] =>
  rows.filter(r => matches(r, facets, sel, ctx, undefined, rows));

export type Opt = { v: string; label: string; n: number; on: boolean };
// 選択肢の横の数は押した後の数（自分の種類を外して数える）。少ない順に並べ、0 は出さない（選んでいる物は残す）
export function options(rows: Row[], facets: Facet[], sel: Selection, facetId: string, ctx: Ctx): Opt[] {
  const f = facets.find(x => x.id === facetId);
  if (!f) return [];
  const on = sel[facetId] ?? [];
  const base = rows.filter(r => matches(r, facets, sel, ctx, facetId, rows));
  return facetValues(rows, f)
    .map((o, i) => ({ v: o.v, i, label: o.label, n: base.filter(r => test(r, o.pred, ctx)).length, on: on.includes(o.v) }))
    .filter(o => o.n > 0 || o.on)
    .sort((a, b) => a.n - b.n || a.i - b.i)
    .map(({ i: _i, ...o }) => o);
}

export const toggle = (sel: Selection, facetId: string, v: string): Selection => {
  const cur = sel[facetId] ?? [];
  return { ...sel, [facetId]: cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v] };
};
export const selectionSize = (sel: Selection): number => Object.values(sel).reduce((n, vs) => n + vs.length, 0);

export const folded = (os: Opt[], more: boolean, fold: number): { shown: Opt[]; rest: number } =>
  (more || os.length <= fold ? { shown: os, rest: 0 } : { shown: os.slice(0, fold), rest: os.length - fold });

export type SelChip = { facet: string; v: string; label: string };
// たたんだ 1 行に残すチップ（選んだ物だけ・種類の順）
export function selectedChips(rows: Row[], facets: Facet[], sel: Selection): SelChip[] {
  return facets.flatMap(f => (sel[f.id] ?? []).map(v => ({
    facet: f.id, v, label: f.options.kind === 'static' ? (f.options.items.find(i => i.v === v)?.label ?? v) : v,
  })));
}
