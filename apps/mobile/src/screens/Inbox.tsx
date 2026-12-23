import {useReceipts} from '../tasks/ReceiptContext';
import {failureOf,extraReviews} from '../tasks/receipt';
// ② 受信箱（mock の renderInbox）。段 1 の範囲: 件数の要約・すべて／急ぎ／返信・行・右へ送る＝見た。
// 担当の帯は段 2、「左へ送る＝あとで」は段 3（設計の段階の表で分けた）。
// 上の「判断待ち／片付いた」の切り替えは mock docs/mocks/mobile-board-history-rules.html の「受信箱の片付いた分」（2026-11-27 承認）。
import { useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { readable, briefOf, isGuarded, isNotice, isUrgent, kindIcon, originLabel, originOf, pillsOf, relTime, shortDate, type Card } from '../card';
import type { NotifyClient, Summary } from '../notify/client';
import {Seg} from './Seg';
import {decisionFacts} from './lifecycle';
import type { InboxSeg } from '../inbox/history';
import { KIND_SEGS, ORIGIN_SEGS, inboxRows, originCount, shownBecauseUrgent, toggleKind, type KindSeg, type OriginSeg } from '../inbox/order';
import { useColors } from '../theme';
import type { TItem } from '../tasks/logic';
import { workStatus } from './Work';
import { Chip, Pill, T } from '../ui';
import { History } from './History';

// big: 上の大きい切り替え（判断待ち／片付いた・mock の .big-seg）。片付いたは History が出す（期間を区切らない・下へ送ると前の分を読む）
import {inboxScope} from "./lifecycle";
export function Inbox({ work:allWork,openItem,client, officeId, big, onBig, cards:allCards, summary, refreshing, onRefresh, onOpen, onSeen, onToast }: {
  work:TItem[]; openItem:(x:TItem)=>void;
  client: NotifyClient; officeId: string | null; big: InboxSeg; onBig: (s: InboxSeg) => void;
  cards: Card[]; summary: Summary | null; refreshing: boolean; onRefresh: () => void;
  onOpen: (c: Card) => void; onSeen: (c: Card) => void; onToast: (m: string) => void;
}) {
  const c = useColors();
  const {work,cards}=useMemo(()=>inboxScope(allWork,allCards),[allWork,allCards]);
  // 出どころ（すべて・秘書・開発・報告）と種類（急ぎだけ・返信だけ）。急ぎの物はどの絞り込みでも一番上に出る
  const [origin, setOrigin] = useState<OriginSeg>('all');
  const [kind, setKind] = useState<KindSeg>('all');
  const rows = useMemo(() => inboxRows(cards, origin, kind), [cards, origin, kind]);
  const [filter,setFilter]=useState(false);
  const {read}=useReceipts();
  const extra=extraReviews(work,cards,read);
  const reviews=rows.filter(x=>!isNotice(x)&&x.kind!=='report');
  const notices=rows.filter(x=>isNotice(x)||x.kind==='report');
  const pending = summary?.pending ?? cards.length;
  const [results,setResults]=useState(false);
  const head=officeId?<Seg items={[['wait','要対応'],['results','作業結果 '+notices.length],['done','回答履歴']]}
    value={big==='done'?'done':results?'results':'wait'} onPick={key=>{
      setResults(key==='results');onBig(key==='done'?'done':'wait');
    }}/>:null;
  if (big === 'done' && officeId) return <History key={officeId} client={client} officeId={officeId} header={head} onToast={onToast} />;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal:22, paddingBottom:32, gap:12 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      {head}
      <Pressable accessibilityRole="button" accessibilityState={{expanded:filter}} accessibilityLabel="確認待ちの絞り込み" onPress={()=>setFilter(v=>!v)}
        style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',minHeight:44}}>
        <T weight="bold" style={{color:c.sub}}>{results?'お知らせ':'要対応'}　{results?notices.length:reviews.length+extra.length}件</T>
        <T style={{color:c.sub,fontSize:13}}>{filter?'閉じる':'絞り込み　⌄'}</T>
      </Pressable>
      {filter?<>
      <T style={{color:c.sub}}>全体 {pending}件　急ぎ {summary?.urgent ?? cards.filter(x=>isUrgent(x)).length}件</T>
      {summary?.resolvedToday?<T style={{color:c.sub}}>今日片付いた {summary.resolvedToday.ai+summary.resolvedToday.me}件（AI {summary.resolvedToday.ai}・自分 {summary.resolvedToday.me}）</T>:null}
      <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }} accessibilityRole="tablist">
        {ORIGIN_SEGS.map(({ key: k, label: l }) => (
          <SegChip key={k} label={`${l} ${originCount(cards, k)}`} on={origin === k} role="tab" onPress={() => setOrigin(k)} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        {KIND_SEGS.map(({ key: k, label: l }) => (
          <SegChip key={k} label={l} on={kind === k} role="checkbox" onPress={() => setKind(v => toggleKind(v, k))} />
        ))}
        <T style={{ fontSize: 11, color: c.sub }}>急ぎはどの絞り込みでも一番上に出ます</T>
      </View>
      </>:null}
      {!results?<>{extra.map(x=><Pressable key={x.id} accessibilityRole="button" onPress={()=>openItem(x)}
        style={{borderRadius:20,padding:19,gap:12,borderWidth:1,borderColor:c.line,backgroundColor:c.card}}>
        <T style={{color:c.accent}}>{read(x)?.title??workStatus(x)}</T>
        <T weight="heavy" style={{fontSize:19,lineHeight:29}}>{readable(x.title)}</T>
        {x.note?<T numberOfLines={3} style={{fontSize:15,lineHeight:26}}>{readable(x.note)}</T>:null}
        <T weight="bold" style={{color:c.green}}>タスクで確認する ›</T>
      </Pressable>)}
      {reviews.map(x=><Row key={x.id} card={x} urgentOnly={shownBecauseUrgent(x, origin, kind)} onOpen={onOpen} onSeen={onSeen} onToast={onToast}/>)}
      {!reviews.length&&!extra.length?<T style={{color:c.sub}}>対応が必要な依頼はありません</T>:null}
      </>:null}
      {results||!officeId?<>
      {notices.map(x=><Row key={x.id} card={x} urgentOnly={shownBecauseUrgent(x, origin, kind)} onOpen={onOpen} onSeen={onSeen} onToast={onToast}/>)}
      {!notices.length?<T style={{color:c.sub}}>お知らせはありません</T>:null}
      </>:null}
    </ScrollView>
  );
}

function SegChip({ label, on, role, onPress }: { label: string; on: boolean; role: 'tab' | 'checkbox'; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} accessibilityRole={role} accessibilityState={role === 'tab' ? { selected: on } : { checked: on }}
      style={{ borderWidth: 1, borderColor: on ? c.ink : c.line, backgroundColor: c.card, borderRadius: 8, paddingHorizontal: 9, paddingVertical: 3 }}>
      <T weight={on ? 'bold' : 'ui'} style={{ fontSize: 12, color: on ? c.ink : c.sub }}>{label}</T>
    </Pressable>
  );
}

// urgentOnly: 絞り込みに合わないが、急ぎなので出している行（見逃さないため）
function Row({ card, urgentOnly, onOpen, onSeen, onToast }: { card: Card; urgentOnly?: boolean; onOpen: (c: Card) => void; onSeen: (c: Card) => void; onToast: (m: string) => void }) {
  const c = useColors();
  const x = useRef(new Animated.Value(0)).current;
  const failed=failureOf(card);
  const facts=decisionFacts(card);
  const guarded = isGuarded(card) || isNotice(card) || !!card.actions?.length;
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderMove: (_, g) => x.setValue(guarded ? Math.max(-24, Math.min(24, g.dx)) : Math.max(0, g.dx)),
    onPanResponderRelease: (_, g) => {
      if (guarded && Math.abs(g.dx) > 20) onToast(isNotice(card) ? 'お知らせを開いて確認してください' : '回答が必要です。開いて内容を確認してください');
      if (!guarded && g.dx > 80) {
        Animated.timing(x, { toValue: 400, duration: 150, useNativeDriver: true }).start(() => onSeen(card));
        return;
      }
      Animated.spring(x, { toValue: 0, useNativeDriver: true }).start();
    },
    onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: true }).start(),
  }), [card, guarded]);
  if(isNotice(card)||card.kind==='report')return <Pressable accessibilityRole="button" onPress={()=>onOpen(card)}
    style={{flexDirection:'row',alignItems:'center',gap:12,paddingVertical:12}}>
    <T style={{fontSize:20,color:c.green}}>ⓘ</T>
    <View style={{flex:1,gap:6}}>
      <T weight="bold" style={{fontSize:16,lineHeight:24}}>{card.title}</T>
      <T style={{color:c.sub,fontSize:13}}>{originLabel(originOf(card))}　{relTime(card.createdAt)}</T>
    </View><T style={{color:c.sub}}>›</T>
  </Pressable>;
  return (
    <View style={{ borderRadius: 20, overflow: 'hidden' }}>
      <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: c.ok, justifyContent: 'center', paddingHorizontal: 16 }} importantForAccessibility="no-hide-descendants">
        <T weight="bold" style={{ color: '#fff', fontSize: 12.5 }}>✓ 見た</T>
      </View>
      <Animated.View {...pan.panHandlers} style={{ transform: [{ translateX: x }] }}>
        <Pressable onPress={() => onOpen(card)} accessibilityRole="button"
          accessibilityActions={guarded ? [] : [{ name: 'seen', label: '見たにする' }]}
          onAccessibilityAction={e => { if (e.nativeEvent.actionName === 'seen') onSeen(card); }}
          style={{ backgroundColor:c.card,borderWidth:1,borderColor:c.line,borderRadius:20,padding:19,gap:13 }}>
          <View style={{flexDirection:'row',gap:12}}>
            <T style={{color:c.accent,flex:1,fontSize:13}}>{failed?.label??'あなたの回答待ち'}　{card.ref || originLabel(originOf(card))}</T>
            <T style={{fontSize:13,color:c.sub}}>{relTime(card.createdAt)}</T>
          </View>
          <T weight="heavy" style={{fontSize:19,lineHeight:29}}>{card.title}</T>
          {pillsOf(card).length?<View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
            {pillsOf(card).map(p=><Pill key={p.label} tag={p}/>)}
          </View>:null}
          {facts.context?<T numberOfLines={3} style={{fontSize:15,lineHeight:25}}>{facts.context}</T>:null}
          {briefOf(card)?.ask&&briefOf(card)?.ask!==card.title?<T weight="bold" numberOfLines={2}>{briefOf(card)?.ask}</T>:null}
          {card.recommendation?<T numberOfLines={2} style={{fontSize:14,lineHeight:23,color:c.sub}}>推奨　{card.recommendation}</T>:null}
          {card.deadline?<T style={{color:c.accent}}>締切　{shortDate(card.deadline)}</T>:null}
          {urgentOnly?<T style={{color:c.urgent}}>急ぎなので出しています</T>:null}
          <View style={{borderRadius:16,minHeight:48,alignItems:'center',justifyContent:'center',backgroundColor:c.action}}>
            <T weight="bold" style={{fontSize:15,color:c.card}}>{failed?'前回の回答を確認する':'内容を確認する'}</T>
          </View>
        </Pressable>
      </Animated.View>
    </View>
  );
}
