// plugin の画面の描き手（RN）。文書の宣言どおりに 絞り込み・kanban・list・長押しの sheet を描く。
// 見た目と動きは今のボード（screens/Board.tsx）と同じ部品を使う。仕様: docs/design/2026-11-29-mobile-plugin-screens.md の 2-4・2-5。
import { Component as ReactComponent, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { FChip } from '../screens/Board';
import { useColors } from '../theme';
import { Btn, Opt, Sec, Sheet, T } from '../ui';
import { folded, options, selectedChips, selectionSize, toggle, visible, type Ctx, type Row, type Selection } from './facets.ts';
import { groupColumns, listGroups, sheetOptions, sheetStep, sheetTitle, canSendFromApp, type CardSpec, type Component, type GroupCol, type KanbanSpec, type Screen, type SheetSpec } from './doc.ts';

export type ScreenAction = { screen: string; actionId: string; params: { rowId: string; value: string }; rowVersion?: string };
const FOLD = 6;
const NOT_YET = 'この操作は新しいアプリで使えます';

// 描く時の例外を画面の中に閉じ込める（plugin の文書が原因でアプリ全体を白くしない）
// resetKey（文書の版）が変わったら失敗の状態を戻す（plugin が直した文書は読み直しで出す）
class Guard extends ReactComponent<{ fallback: ReactNode; children: ReactNode; resetKey?: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  componentDidUpdate(prev: { resetKey?: string }): void { if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false }); }
  componentDidCatch(e: unknown): void { console.warn('[plugin-ui] 画面を描けませんでした', String(e)); }
  render(): ReactNode { return this.state.failed ? this.props.fallback : this.props.children; }
}
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function Card({ row, spec, ctx, onLong }: { row: Row; spec: CardSpec; ctx: Ctx; onLong?: () => void }) {
  const c = useColors();
  const tags = spec.tags ? arr(row[spec.tags]) : [];
  const badge = spec.viewerBadge && ctx.viewer && arr(row[spec.viewerBadge.field]).includes(ctx.viewer) ? spec.viewerBadge.label : null;
  const title = str(row[spec.title]);
  return (
    <Pressable onLongPress={onLong} delayLongPress={450} accessibilityRole="button" accessibilityLabel={onLong ? `${title}（長押しで変える）` : title}
      style={({ pressed }) => ({ backgroundColor: c.card, borderWidth: 1, borderColor: c.line, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, gap: 3, opacity: pressed ? 0.7 : 1 })}>
      <T weight="bold" style={{ fontSize: 13, lineHeight: 19 }}>{title}</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}>
        {(spec.meta ?? []).map(f => str(row[f])).filter(Boolean).map((m, i) => <T key={i} style={{ fontSize: 11.5, color: c.sub }}>{m}</T>)}
        {badge ? <T style={{ fontSize: 11.5, color: c.accent }}>{badge}</T> : null}
      </View>
      {tags.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
        {tags.map(l => <View key={l} style={{ borderRadius: 6, paddingHorizontal: 6, backgroundColor: c.sub + '22' }}><T style={{ fontSize: 10.5, lineHeight: 17, color: c.sub }}>{l}</T></View>)}
      </View> : null}
      {spec.note && str(row[spec.note]) ? <T style={{ fontSize: 11.5, color: c.sub }}>{str(row[spec.note])}</T> : null}
    </Pressable>
  );
}

function Kanban({ spec, screen, sheets, ctx, onAction }: { spec: KanbanSpec; screen: string; sheets: SheetSpec[]; ctx: Ctx; onAction: (a: ScreenAction) => void }) {
  const c = useColors();
  const { width } = useWindowDimensions();
  const [sel, setSel] = useState<Selection>({});
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState<Record<string, boolean>>({});
  const [sheetRow, setSheetRow] = useState<Row | null>(null);
  const [toast, setToast] = useState('');
  const kan = useRef<ScrollView>(null);
  const colX = useRef<Record<string, number>>({});
  const rows = spec.rows ?? [];
  const card: CardSpec = spec.card ?? { title: 'title' };
  const sheet = spec.longPress ? sheets.find(s => s.id === spec.longPress) ?? null : null;
  const cols = groupColumns(rows, spec, sel, ctx);
  const vis = visible(rows, spec.facets, sel, ctx);
  const chips = selectedChips(rows, spec.facets, sel);
  const n = selectionSize(sel);

  const pick = (v: string) => {
    const row = sheetRow; setSheetRow(null);
    if (!row || !sheet?.actionId) return;
    const step = sheetStep(row, sheet, v);
    if (!step.send) { setToast(step.toast); return; }
    // 確かめの画面がまだ無いので、internal と宣言した操作だけ送る（宣言の無い操作は irreversible の扱い・仕様 2-6）
    if (!canSendFromApp(sheet)) { setToast(NOT_YET); return; }
    onAction({ screen, actionId: sheet.actionId, params: { rowId: str(row.id), value: v }, ...(str(row.rowVersion) ? { rowVersion: str(row.rowVersion) } : {}) });
  };
  const cards = (col: GroupCol) => col.rows.map(r => <Card key={str(r.id)} row={r} spec={card} ctx={ctx} onLong={sheet ? () => setSheetRow(r) : undefined} />);
  const colW = Math.min(300, Math.round(width * 0.78));

  return (
    <View style={{ gap: 8 }}>
      {spec.facets.length ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <FChip label={open ? '絞り込み ▴' : n ? `絞り込み ${n}` : '絞り込み ▾'} on={open || n > 0} onPress={() => setOpen(o => !o)} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
          {chips.map(s => <FChip key={`${s.facet}:${s.v}`} label={s.label} on x onPress={() => setSel(toggle(sel, s.facet, s.v))} a11y={`${s.label} を外す`} />)}
          {chips.length ? <FChip label="全部外す" onPress={() => setSel({})} /> : null}
        </ScrollView>
      </View> : null}
      {open ? <Sec>
        {spec.facets.map(f => {
          const os = options(rows, spec.facets, sel, f.id, ctx);
          if (!os.length) return null;
          const fo = folded(os, !!more[f.id], FOLD);
          return (
            <View key={f.id} style={{ gap: 4 }}>
              <T weight="bold" style={{ fontSize: 11.5, color: c.sub }}>{f.label}</T>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {fo.shown.map(o => <FChip key={o.v} label={o.label} n={o.n} on={o.on} onPress={() => setSel(toggle(sel, f.id, o.v))} />)}
                {fo.rest || more[f.id] ? <FChip label={more[f.id] ? 'たたむ' : `ほか ${fo.rest}`} onPress={() => setMore(m => ({ ...m, [f.id]: !m[f.id] }))} /> : null}
              </View>
            </View>
          );
        })}
        <Btn small variant="primary" label={`${vis.length} 件を見る`} onPress={() => setOpen(false)} />
      </Sec> : null}
      {spec.type === 'list' || spec.view === 'list' ? listGroups(cols).map(col => (
        <View key={col.v} style={{ gap: 6 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><T weight="bold" style={{ fontSize: 13 }}>{col.label}</T><T style={{ fontSize: 12, color: c.sub }}>{col.rows.length}</T></View>
          {cards(col)}
        </View>
      )) : <>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {cols.map(col => <FChip key={col.v} label={`${col.label} ${col.rows.length}`} zero={col.thin} onPress={() => kan.current?.scrollTo({ x: Math.max(0, (colX.current[col.v] ?? 0) - 4), animated: true })} />)}
        </ScrollView>
        <ScrollView ref={kan} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, alignItems: 'flex-start' }}>
          {cols.map(col => (
            <View key={col.v} onLayout={e => { colX.current[col.v] = e.nativeEvent.layout.x; }}
              style={col.thin
                ? { width: 52, minHeight: 120, borderWidth: 1, borderColor: c.line, borderRadius: 12, alignItems: 'center', paddingVertical: 8, paddingHorizontal: 4 }
                : { width: colW, gap: 6, backgroundColor: c.line + '55', borderRadius: 12, padding: 6 }}>
              {col.thin ? <T style={{ fontSize: 11, color: c.sub, textAlign: 'center' }}>{`${col.label} 0`}</T> : <>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 4 }}>
                  <T weight="bold" style={{ fontSize: 13 }}>{col.label}</T><T style={{ fontSize: 12, color: c.sub }}>{col.countText}</T>
                </View>
                {cards(col)}
              </>}
            </View>
          ))}
        </ScrollView>
      </>}
      {!vis.length ? <T style={{ textAlign: 'center', color: c.sub, paddingVertical: 8 }}>この絞り込みに合う物はありません</T> : null}
      {toast ? <T style={{ textAlign: 'center', color: c.sub, fontSize: 12 }}>{toast}</T> : null}
      <Sheet visible={!!sheetRow && !!sheet} onClose={() => setSheetRow(null)}>
        {sheetRow && sheet ? <>
          <T weight="bold" style={{ fontSize: 15 }}>{str(sheetRow[card.title])}</T>
          <T style={{ color: c.sub, fontSize: 12.5 }}>{sheetTitle(sheetRow, sheet)}</T>
          {sheetOptions(sheetRow, sheet).map(o => <Opt key={o.v} label={o.label} note={o.note} selected={o.current} onPress={() => pick(o.v)} />)}
          <Btn label="閉じる" onPress={() => setSheetRow(null)} />
        </> : null}
      </Sheet>
    </View>
  );
}

// 1 つの画面。知らない部品は fallback の文を出す（画面全体は落とさない）。描く時に落ちたらこの画面だけ文に替える
export function PluginScreen({ version, ...props }: { screen: Screen; ctx: Ctx; onAction: (a: ScreenAction) => void; version?: string }): ReactNode {
  return <Guard fallback={<BrokenScreen />} resetKey={version}><ScreenBody {...props} /></Guard>;
}
function BrokenScreen() {
  const c = useColors();
  return <T style={{ color: c.sub, textAlign: 'center', padding: 24 }}>この画面は読めませんでした</T>;
}
function ScreenBody({ screen, ctx, onAction }: { screen: Screen; ctx: Ctx; onAction: (a: ScreenAction) => void }) {
  const c = useColors();
  const sheets = screen.components.filter((x): x is SheetSpec => x.type === 'sheet');
  const body = (x: Component, i: number) => {
    if (x.type === 'kanban' || x.type === 'list') return <Kanban key={i} spec={x} screen={screen.id} sheets={sheets} ctx={ctx} onAction={onAction} />;
    if (x.type === 'unsupported') return <T key={i} style={{ color: c.sub, textAlign: 'center' }}>{x.fallback}</T>;
    return null; // sheet は長押しで開く（ここでは描かない）
  };
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 24, gap: 8 }}>
      {screen.components.map(body)}
    </ScrollView>
  );
}
