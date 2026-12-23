import {useReceipts} from '../tasks/ReceiptContext';
import * as Clipboard from 'expo-clipboard';
// 受信箱の片付いた分（mock docs/mocks/mobile-board-history-rules.html の「受信箱の片付いた分」・2026-11-27 承認）。
// 期間は区切らない。日付ごとに 決めた中身・誰が決めたか（人か AI か）・いつ を出し、下へ送ると前の分を読む。検索と、担当・誰が決めたかで絞れる。
// 行を押すと詳しくが下から出る（読むだけ）。口が無いサーバーでは「まだ見られません」と出し、引いて読み直せる。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, TextInput, View } from 'react-native';
import type { NotifyClient, ResolvedCard } from '../notify/client';
import {
  mergePage, BY, HINT_END, HINT_MORE, HISTORY_FAILED, HISTORY_UNAVAILABLE, READ_ONLY_NOTE, SEARCH_PLACEHOLDER, autoSearch, bodyOf, byPill, byText, canMore, days,
  daysBack, emptyHFilter, emptyText, filterKey, initHState, isFiltered, nearEnd, readResolved, reduce, rowA11y, searchingText, timeOf, toggleBy, toggleWho,
  visibleResolved, whenText, whoOptions, type HEvent, type HFilter, type HState,
} from '../inbox/history';
import { useColors } from '../theme';
import { Btn, Sheet, T } from '../ui';

function Chip({ label, n, on, onPress }: { label: string; n?: number; on: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }} hitSlop={4}
      style={({ pressed }) => ({ flexDirection: 'row', gap: 4, alignItems: 'center', borderWidth: 1, borderColor: on ? c.accent : c.line, backgroundColor: on ? c.accent + '1f' : c.card, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, opacity: pressed ? 0.7 : 1 })}>
      <T style={{ fontSize: 12, color: on ? c.accent : c.ink }}>{label}</T>
      {n !== undefined ? <T style={{ fontSize: 11, color: c.sub }}>{n}</T> : null}
    </Pressable>
  );
}

function Row({ x, now, onPress }: { x: ResolvedCard; now: number; onPress: () => void }) {
  const c = useColors();
  const [copied,copy]=useState(false);
  useEffect(()=>{if(copied){const id=setTimeout(()=>copy(false),1500);return()=>clearTimeout(id)}},[copied]);
  const ai = x.decidedBy === 'ai';
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={rowA11y(x, now)}
      style={({ pressed }) => ({ backgroundColor: c.card, borderWidth: 1, borderColor: c.line, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, flexDirection: 'row', gap: 10, opacity: pressed ? 0.7 : 1 })}>

      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
          <T weight="bold" style={{ color:c.green, fontSize: 13, flex: 1 }}>{x.decision==='確認済み'?'確認済み':x.decision.startsWith('受付済み')?'受付済み':ai?'担当の判断':'回答済み'}</T>
          <T style={{ fontSize: 11, color: c.sub }}>{timeOf(x.decidedAt)}</T>
        </View>
        <T weight="heavy" style={{fontSize:17,lineHeight:26}}>{x.title}</T>
        {x.decision==='確認済み'?null:<T selectable style={{fontSize:15,lineHeight:24}} numberOfLines={3}>{x.decision.replace(/^受付済み · /,'')}</T>}
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <View style={{ borderRadius: 6, paddingHorizontal: 6, backgroundColor: (ai ? c.sns : c.accent) + '22' }}>
            <T style={{ fontSize: 10.5, lineHeight: 17, color: ai ? c.sns : c.accent }}>{byPill(x)}</T>
          </View>
          <Pressable accessibilityLabel="回答をコピー" accessibilityRole="button" style={{minHeight:44,minWidth:60,justifyContent:'center'}} onPress={e=>{e.stopPropagation();Clipboard.setStringAsync(x.decision).then(copy).catch(()=>copy(false))}}><T style={{color:c.green,fontSize:13}}>{copied?'コピーしました':'コピー'}</T></Pressable>
          {x.agentName ? <T style={{ fontSize: 11.5, color: c.sub }}>担当 {x.agentName}</T> : null}
        </View>
      </View>
    </Pressable>
  );
}

export function History({ client, officeId, header, onToast }: { client: NotifyClient; officeId: string; header: ReactNode; onToast: (m: string) => void }) {
  const c = useColors();
  // 状態は reduce だけで変える（試験で移り方を確かめる）。sRef は通信の途中でも今の状態を読むための写し
  const [s, setS] = useState<HState>(initHState);
  const sRef = useRef(s);
  const apply = (e: HEvent): HState => { const r = reduce(sRef.current, e); sRef.current = r.s; setS(r.s); if (r.toast) onToast(r.toast); return r.s; };
  const [refreshing, setRefreshing] = useState(false);
  const [f, setF] = useState<HFilter>(emptyHFilter);
  const [sheet, setSheet] = useState<ResolvedCard | null>(null);
  const autoId = useRef(0); // 自動の探しの回（入力が変わったら前の回を捨てる）
  const autoChain = useRef<Promise<unknown>>(Promise.resolve()); // 自動の探しは 1 つずつ（前の回が止まってから次を始める）
  const fRef = useRef(f); fRef.current = f;
  const now = Date.now();
  const list = (b?: string) => client.listResolved(officeId, b);

  // 最初の分を読む（引いた時・もう一度読む時も）。読んでいる間は前の分を読まない
  const load = async () => {
    const g = apply({ t: 'load' }).gen;
    try { apply({ t: 'loaded', gen: g, page: await readResolved(list) }); } catch { apply({ t: 'loadFailed', gen: g }); }
    if (g === sRef.current.gen) startAuto(); // 読み直した後も、検索・絞り込みが入っていれば前を探す
  };
  // 前の分を読む（下へ送った時・押した時）。同時には 1 つだけ
  const loadMore = async () => {
    if (!canMore(sRef.current)) return;
    const s1 = apply({ t: 'more' }); const g = s1.gen;
    try { apply({ t: 'moreDone', gen: g, page: await readResolved(list, s1.next ?? undefined) }); } catch { apply({ t: 'moreFailed', gen: g }); }
    if (isFiltered(fRef.current)) startAuto(); // 読んでいる間に検索・絞り込みが入った時は、続けて自動で探す
  };
  // 検索・絞り込みが入っている間は、前が無くなるまで自動で読む（1 回の入力につき AUTO_PAGES まで）
  const startAuto = () => {
    const id = ++autoId.current;
    const prev = autoChain.current;
    autoChain.current = (async () => {
      await prev;
      if (id !== autoId.current || !isFiltered(fRef.current) || !canMore(sRef.current)) return;
      const s1 = apply({ t: 'autoStart' }); const g = s1.gen;
      const end = await autoSearch({
        before: s1.next!, list: b => list(b),
        alive: () => id === autoId.current && g === sRef.current.gen,
        onPage: page => apply({ t: 'autoPage', gen: g, page }),
      });
      apply({ t: 'autoEnd', gen: g, end });
    })();
  };
  useEffect(() => { load(); }, [officeId]);
  const fKey = filterKey(f);
  useEffect(() => { startAuto(); }, [fKey]); // 入力が変わるたびに新しい回（前の回は alive が false になって止まる）
  const pull = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const {history}=useReceipts();
  const combined=mergePage(s.rows, history);
  const filtered = isFiltered(f);
  const vis = visibleResolved(combined, f);
  const ds = days(vis, now, !!s.next);
  const whos = whoOptions(combined, f);
  const kind = bodyOf(s);

  const body = kind==='list'||combined.length ? <>
      <TextInput value={f.q} onChangeText={q => setF(x => ({ ...x, q }))} placeholder={SEARCH_PLACEHOLDER} placeholderTextColor={c.sub}
        accessibilityLabel="片付いた物を検索" clearButtonMode="while-editing" autoCorrect={false} returnKeyType="search"
        style={{ fontSize: 14, borderWidth: 1, borderColor: c.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: c.card, color: c.ink }} />
      <ScrollView automaticallyAdjustKeyboardInsets horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, alignItems: 'center' }} keyboardShouldPersistTaps="handled">
        {BY.map(b => <Chip key={b.key} label={b.label} on={f.by === b.key} onPress={() => setF(x => toggleBy(x, b.key))} />)}
        {whos.length ? <View style={{ width: 1, alignSelf: 'stretch', backgroundColor: c.line, marginHorizontal: 2 }} /> : null}
        {whos.map(o => <Chip key={o.w} label={o.w} n={o.n} on={o.on} onPress={() => setF(x => toggleWho(x, o.w))} />)}
      </ScrollView>
      {ds.map(d => (
        <View key={d.key} style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 2, paddingTop: 4 }}>
            <T weight="bold" style={{ fontSize: 12.5, color: c.sub }}>{d.label}</T>
            {d.count !== null ? <T style={{ fontSize: 12, color: c.sub }}>{d.count}</T> : null}
          </View>
          {d.rows.map(x => <Row key={JSON.stringify([x.bindingId,x.id,x.requestVersion??x.ref])} x={x} now={now} onPress={() => setSheet(x)} />)}
        </View>
      ))}
      {s.searching ? <T style={{ textAlign: 'center', color: c.sub, paddingVertical: 8 }}>{searchingText(daysBack(s.rows, now))}</T>
        : !vis.length ? <T style={{ textAlign: 'center', color: c.sub, paddingVertical: 24 }}>{emptyText(filtered)}</T> : null}
      {/* 自動の探しが上限で止まった時も残る。絞り込み中に押すと、また上限まで探す */}
      {s.next && !s.searching ? <Btn label={s.busy ? '前の分を読んでいます' : '前の分を読む'} disabled={s.busy} onPress={filtered ? startAuto : loadMore} /> : null}
      <T style={{ fontSize: 11.5, color: c.sub, textAlign: 'center' }}>{kind==='list'?(s.next ? HINT_MORE : HINT_END):'この端末の受付記録を表示しています'}</T>
    </>:null;

  return (
    <>
      <ScrollView automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive" style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 24, gap: 10 }} keyboardShouldPersistTaps="handled"
        scrollEventThrottle={200} onScroll={e => { if (!filtered && nearEnd(e.nativeEvent)) loadMore(); }} /* 検索・絞り込みの間は自動の探しが読む */
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} />}>
        {header}
        {kind==='unavailable'?<T style={{color:c.sub}}>{HISTORY_UNAVAILABLE}</T>:null}
        {kind==='failed'?<><T style={{color:c.sub}}>{HISTORY_FAILED}</T><Btn label="もう一度読む" onPress={load}/></>:null}
        {body}
      </ScrollView>
      <Sheet visible={!!sheet} onClose={() => setSheet(null)}>
        {sheet ? <>
          <T weight="bold" style={{ fontSize: 15 }}>{sheet.title}</T>
          {([['決めた中身', sheet.decision], ['誰が', byText(sheet)], ['いつ', whenText(sheet, now)], ['担当', sheet.agentName || '—']] as const).map(([k, v]) => (
            <View key={k} style={{ flexDirection: 'row', gap: 10 }}>
              <T style={{ width: 64, fontSize: 12, color: c.sub }}>{k}</T>
              <T style={{ flex: 1, fontSize: 13 }} selectable>{v}</T>
            </View>
          ))}
          <T style={{ fontSize: 12, color: c.sub }}>{READ_ONLY_NOTE}</T>
          <Btn label="閉じる" onPress={() => setSheet(null)} />
        </> : null}
      </Sheet>
    </>
  );
}
