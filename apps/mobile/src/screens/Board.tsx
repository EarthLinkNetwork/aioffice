// タスクボード（mock docs/mocks/mobile-board-history-rules.html の「タスクボード」・2026-11-27 承認）と、札を押した時の課題の画面。
// Kanban（列を横に送る）とリストは右上で切り替える（切り替えの状態は App が持つ）。上の絞り込みは 1 行にたたみ、選んだ物だけチップで残す。
// 札を押すと課題が開き、長押しで「状態を変える」が下から出る。中身は通知 API の課題の一覧（口が無いサーバーでは「まだ使えません」）。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IssuePage, useOpenLink } from '../InlineLinks';
import { Pressable, RefreshControl, ScrollView, View, useWindowDimensions } from 'react-native';
import type { BoardColumn, BoardIssue, NotifyClient } from '../notify/client';
import {
  BOARD_UNAVAILABLE, EMPTY, FILTER_NOTE, GROUPS, HINT_KANBAN, HINT_LIST, TODAY_BADGE, applyMove, closeLabel, columnCount, columnLabel, columns, doneText, dueText,
  filterButton, filterSize, folded, issueA11y, listGroups, moreLabel, moveStep, movedToast, noFilterNote, options, selectedChips, statusOptions, statusTitle,
  toggle, updatedToday, visible, emptyFilter, commentHead, hasIssueText, type Col, type Filter, type Group, type View as BoardView,
} from '../board/logic';
import { useColors } from '../theme';
import { Btn, Opt, Sec, Sheet, T } from '../ui';

// 状態を変えて、結果を知らせに出す。送れた時は新しい課題を返す（手元の一覧と開いている課題を動かす）
export async function moveIssue(client: NotifyClient, bindingId: string, x: BoardIssue, to: BoardColumn, onToast: (m: string) => void): Promise<BoardIssue | null> {
  const step = moveStep(x, to);
  if (!step.send) { onToast(step.toast); return null; }
  let r: Awaited<ReturnType<NotifyClient['moveIssue']>>;
  try { r = await client.moveIssue(bindingId, x.id, to); } catch { r = { ok: false, message: '状態を変えられませんでした。もう一度' }; }
  if (!r.ok) { onToast(r.message); return null; }
  onToast(movedToast(x, to, r.applied));
  return r.applied ? applyMove([x], x.id, to, Date.now())[0] : null;
}

// 長押しで出る「状態を変える」
export function StatusSheet({ issue, onPick, onOpen, onClose }: { issue: BoardIssue | null; onPick: (to: BoardColumn) => void; onOpen?: () => void; onClose: () => void }) {
  const c = useColors();
  return (
    <Sheet visible={!!issue} onClose={onClose}>
      {issue ? <>
        <T weight="bold" style={{ fontSize: 15 }}>{issue.title}</T>
        <T style={{ color: c.sub, fontSize: 12.5 }}>{statusTitle(issue)}</T>
        {statusOptions(issue).map(o => <Opt key={o.key} label={o.label} note={o.note} selected={o.current} onPress={() => onPick(o.key)} />)}
        {onOpen ? <Opt label="課題を開く ›" selected={false} onPress={onOpen} /> : null}
        <Btn label="閉じる" onPress={onClose} />
      </> : null}
    </Sheet>
  );
}

function Tag({ label, ret }: { label: string; ret?: boolean }) {
  const c = useColors();
  return <View style={{ borderRadius: 6, paddingHorizontal: 6, backgroundColor: (ret ? c.urgent : c.sub) + '22' }}><T style={{ fontSize: 10.5, lineHeight: 17, color: ret ? c.urgent : c.sub }}>{label}</T></View>;
}

function Ticket({ x, now, onOpen, onLong }: { x: BoardIssue; now: number; onOpen: () => void; onLong: () => void }) {
  const c = useColors();
  const due = dueText(x); const done = doneText(x);
  const today = updatedToday(x, now);
  return (
    <Pressable onPress={onOpen} onLongPress={onLong} delayLongPress={450} accessibilityRole="button" accessibilityLabel={issueA11y(x, now)}
      style={({ pressed }) => ({ backgroundColor: c.card, borderWidth: 1, borderColor: today ? c.accent : c.line, borderLeftWidth: today ? 3 : 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, gap: 3, opacity: pressed ? 0.7 : 1 })}>
      {today ? (
        <View style={{ flexDirection: 'row' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 1, backgroundColor: c.accent + '22' }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }} />
            <T style={{ fontSize: 10.5, lineHeight: 15, color: c.accent }}>{TODAY_BADGE}</T>
          </View>
        </View>
      ) : null}
      <T weight="bold" style={{ fontSize: 13, lineHeight: 19 }}>{x.title}</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}>
        <T style={{ fontSize: 11.5, color: c.sub }}>{x.agentName}</T>
        {due ? <T style={{ fontSize: 11.5, color: c.warn }}>{due}</T> : null}
        {done ? <T style={{ fontSize: 11.5, color: c.sub }}>{done}</T> : null}
        {x.mine ? <T style={{ fontSize: 11.5, color: c.accent }}>自分が決める</T> : null}
      </View>
      {x.labels.length || x.column === 'back' ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
          {x.labels.map(l => <Tag key={l} label={l} />)}
          {x.column === 'back' ? <Tag label="差し戻し" ret /> : null}
        </View>
      ) : null}
      {x.note ? <T style={{ fontSize: 11.5, color: c.sub }}>{x.note}</T> : null}
    </Pressable>
  );
}

// zero: 列へ飛ぶ帯の 0 の列（mock の .zero と同じく薄く出す）。業務ルールの絞り込みと選択でも使う
export function FChip({ label, n, on, x, zero, onPress, a11y }: { label: string; n?: number; on?: boolean; x?: boolean; zero?: boolean; onPress: () => void; a11y?: string }) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: !!on }} accessibilityLabel={a11y ?? label} hitSlop={4}
      style={({ pressed }) => ({ flexDirection: 'row', gap: 4, alignItems: 'center', borderWidth: 1, borderColor: on ? c.accent : c.line, backgroundColor: on ? c.accent + '1f' : c.card, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, opacity: pressed ? 0.7 : zero ? 0.45 : 1 })}>
      <T style={{ fontSize: 12, color: on ? c.accent : c.ink }}>{label}</T>
      {n !== undefined ? <T style={{ fontSize: 11, color: c.sub }}>{n}</T> : null}
      {x ? <T style={{ fontSize: 12, color: c.accent }}>×</T> : null}
    </Pressable>
  );
}

export function Board({ client, bindingId, view, filter, onFilter, onOpen, onToast }: {
  client: NotifyClient; bindingId: string; view: BoardView; filter: Filter; onFilter: (f: Filter) => void;
  onOpen: (x: BoardIssue) => void; onToast: (m: string) => void;
}) {
  const c = useColors();
  const { width } = useWindowDimensions();
  const [issues, setIssues] = useState<BoardIssue[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable' | 'failed'>('loading');
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState<Partial<Record<Group, boolean>>>({});
  const [sheet, setSheet] = useState<BoardIssue | null>(null);
  const kan = useRef<ScrollView>(null);
  const colX = useRef<Partial<Record<BoardColumn, number>>>({});
  const now = Date.now();

  // 読めなかった時は前の一覧を残し、知らせを出す
  const load = async () => {
    try {
      const p = await client.listIssues(bindingId);
      if (!p) { setState('unavailable'); return; }
      setIssues(p.issues); setState('ready');
    } catch { setState(s => (s === 'ready' ? s : 'failed')); onToast('ボードを読めませんでした。引いてもう一度'); }
  };
  useEffect(() => { setIssues([]); setState('loading'); load(); }, [bindingId]);
  const pull = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const pick = async (to: BoardColumn) => {
    const x = sheet; setSheet(null);
    if (!x) return;
    const moved = await moveIssue(client, bindingId, x, to, onToast);
    if (moved) setIssues(xs => applyMove(xs, x.id, to, Date.now()));
    else load(); // 反映待ち・断られた時も今の状態を読み直す
  };

  // 口が無い時も、引いて読み直せる（口ができたらそのまま出る）
  if (state === 'unavailable') return (
    <ScrollView contentContainerStyle={{ padding: 24 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} />}>
      <T style={{ textAlign: 'center', color: c.sub }}>{BOARD_UNAVAILABLE}</T>
    </ScrollView>
  );
  if (state === 'failed') return <View style={{ padding: 24, gap: 10 }}><T style={{ textAlign: 'center', color: c.sub }}>ボードを読めませんでした</T><Btn label="もう一度読む" onPress={() => { setState('loading'); load(); }} /></View>;

  const vis = visible(issues, filter, now);
  const cols = columns(vis, filter);
  const chips = selectedChips(filter);
  const n = filterSize(filter);

  // 上の 1 行: 「絞り込み ▾」と、選んだ物だけのチップ（× で外す）
  const line = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <FChip label={filterButton(open, n)} on={open || n > 0} onPress={() => setOpen(o => !o)} a11y={open ? '絞り込みを閉じる' : '絞り込みを開く'} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
        {chips.length ? <>
          {chips.map(s => <FChip key={`${s.g}:${s.v}`} label={s.label} on x onPress={() => onFilter(toggle(filter, s.g, s.v))} a11y={`${s.label} を外す`} />)}
          <FChip label="全部外す" onPress={() => onFilter(emptyFilter())} />
        </> : state === 'loading' ? null : <T style={{ fontSize: 12, color: c.sub }}>{noFilterNote(vis.length)}</T>}
      </ScrollView>
    </View>
  );
  const panel = open ? (
    <Sec>
      {GROUPS.map(g => {
        const os = options(issues, filter, g.key, now);
        if (!os.length) return null;
        const f = folded(os, !!more[g.key]);
        return (
          <View key={g.key} style={{ gap: 4 }}>
            <T weight="bold" style={{ fontSize: 11.5, color: c.sub }}>{g.label}</T>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {f.shown.map(o => <FChip key={o.v} label={o.label} n={o.n} on={o.on} onPress={() => onFilter(toggle(filter, g.key, o.v))} />)}
              {f.rest || more[g.key] ? <FChip label={moreLabel(!!more[g.key], f.rest)} onPress={() => setMore(m => ({ ...m, [g.key]: !m[g.key] }))} /> : null}
            </View>
          </View>
        );
      })}
      <T style={{ fontSize: 11, color: c.sub }}>{FILTER_NOTE}</T>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        <Btn small label="全部外す" onPress={() => onFilter(emptyFilter())} />
        <Btn small variant="primary" label={closeLabel(vis.length)} onPress={() => setOpen(false)} />
      </View>
    </Sec>
  ) : null;

  const tickets = (col: Col) => col.issues.map(x => <Ticket key={x.id} x={x} now={now} onOpen={() => onOpen(x)} onLong={() => setSheet(x)} />);
  const colW = Math.min(300, Math.round(width * 0.78));
  const body = view === 'list' ? (
    listGroups(cols).length ? listGroups(cols).map(col => (
      <View key={col.key} style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><T weight="bold" style={{ fontSize: 13 }}>{col.label}</T><T style={{ fontSize: 12, color: c.sub }}>{col.issues.length}</T></View>
        {tickets(col)}
      </View>
    )) : <T style={{ textAlign: 'center', color: c.sub, paddingVertical: 16 }}>{EMPTY}</T>
  ) : <>
    {/* 上の細い列の名前を押すと、その列へ飛ぶ */}
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
      {cols.map(col => <FChip key={col.key} label={`${col.label} ${col.issues.length}`} zero={col.thin} onPress={() => kan.current?.scrollTo({ x: Math.max(0, (colX.current[col.key] ?? 0) - 4), animated: true })} />)}
    </ScrollView>
    <ScrollView ref={kan} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, alignItems: 'flex-start' }}>
      {cols.map(col => (
        <View key={col.key} onLayout={e => { colX.current[col.key] = e.nativeEvent.layout.x; }}
          style={col.thin
            ? { width: 52, minHeight: 120, borderWidth: 1, borderColor: c.line, borderRadius: 12, alignItems: 'center', paddingVertical: 8, paddingHorizontal: 4 }
            : { width: colW, gap: 6, backgroundColor: c.line + '55', borderRadius: 12, padding: 6 }}
          accessibilityLabel={col.thin ? `${col.label}（0）` : undefined}>
          {col.thin ? <T style={{ fontSize: 11, color: c.sub, textAlign: 'center' }}>{`${col.label} 0`}</T> : <>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 4 }}>
              <T weight="bold" style={{ fontSize: 13 }}>{col.label}</T><T style={{ fontSize: 12, color: c.sub }}>{columnCount(col)}</T>
            </View>
            {tickets(col)}
          </>}
        </View>
      ))}
    </ScrollView>
    {!vis.length ? <T style={{ textAlign: 'center', color: c.sub, paddingVertical: 8 }}>{EMPTY}</T> : null}
  </>;

  return (
    <>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 24, gap: 8 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} />}>
        {line}
        {panel}
        {state === 'loading' ? null : body}
        <T style={{ fontSize: 12, color: c.sub, textAlign: 'center' }}>{view === 'list' ? HINT_LIST : HINT_KANBAN}</T>
      </ScrollView>
      <StatusSheet issue={sheet} onPick={pick} onClose={() => setSheet(null)} onOpen={sheet ? () => { const x = sheet; setSheet(null); onOpen(x); } : undefined} />
    </>
  );
}

// 札を押した時の課題の画面（状態・担当・ラベル・期限。「変える」で状態の選択が出る）
export function Issue({ client, bindingId, issue, onChanged, onTalk, onToast }: {
  client: NotifyClient; bindingId: string; issue: BoardIssue; onChanged: (x: BoardIssue) => void; onTalk?: () => void; onToast: (m: string) => void;
}) {
  const c = useColors();
  const [sheet, setSheet] = useState(false);
  const row = (k: string, v: ReactNode) => (
    <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}><T style={{ width: 52, fontSize: 12, color: c.sub }}>{k}</T><View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>{v}</View></View>
  );
  const openLink = useOpenLink();
  const due = issue.due ? dueText(issue)?.replace('期限 ', '') : null;
  return (
    <IssuePage.Provider value={issue.url}>
    <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 24, gap: 8 }}>
      <Sec>
        <T weight="heavy" style={{ fontSize: 16 }}>{issue.title}</T>
        {row('状態', <><T>{columnLabel(issue.column)}</T><Btn small label="変える" onPress={() => setSheet(true)} /></>)}
        {row('担当', <T>{issue.agentName || '—'}</T>)}
        {row('ラベル', issue.labels.length || issue.column === 'back' ? <>{issue.labels.map(l => <Tag key={l} label={l} />)}{issue.column === 'back' ? <Tag label="差し戻し" ret /> : null}</> : <T>—</T>)}
        {due ? row('期限', <T>{due}</T>) : null}
        {issue.note ? <T style={{ fontSize: 12.5, color: c.sub }}>{issue.note}</T> : null}
      </Sec>
      {/* 本文と最近の経緯はアプリの中で読む（TestFlight の指摘 F4）。無い古い plugin の時は今のまま Web で開く */}
      {issue.body ? <Sec title="本文"><T selectable style={{ fontSize: 13 }}>{issue.body}</T></Sec> : null}
      {issue.recent?.length ? (
        <Sec title="最近の経緯">
          {issue.recent.map((r, k) => (
            <View key={k} style={{ gap: 2, paddingTop: k ? 6 : 0, borderTopWidth: k ? 1 : 0, borderTopColor: c.line }}>
              <T style={{ fontSize: 11.5, color: c.sub }}>{commentHead(r)}</T>
              <T selectable style={{ fontSize: 13 }}>{r.text}</T>
            </View>
          ))}
        </Sec>
      ) : null}
      {issue.url ? <Btn label={hasIssueText(issue) ? 'Web の課題のページで全部を見る' : 'Web の課題のページで開く'} onPress={() => openLink(issue.url!)} /> : null}
      {onTalk ? <Btn label={`${issue.agentName}と話す`} onPress={onTalk} /> : null}
      <StatusSheet issue={sheet ? issue : null} onClose={() => setSheet(false)}
        onPick={async to => { setSheet(false); const x = await moveIssue(client, bindingId, issue, to, onToast); if (x) onChanged(x); }} />
    </ScrollView>
    </IssuePage.Provider>
  );
}
