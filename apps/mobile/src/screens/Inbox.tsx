// ② 受信箱（mock の renderInbox）。段 1 の範囲: 件数の要約・すべて／急ぎ／返信・行・右へ送る＝見た。
// 担当の帯は段 2、「左へ送る＝あとで」は段 3（設計の段階の表で分けた）。
// 上の「判断待ち／片付いた」の切り替えは mock docs/mocks/mobile-board-history-rules.html の「受信箱の片付いた分」（2026-11-27 承認）。
import { useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { isGuarded, isNotice, isUrgent, kindIcon, originLabel, originOf, pillsOf, relTime, shortDate, type Card } from '../card';
import type { NotifyClient, Summary } from '../notify/client';
import { segLabel, type InboxSeg } from '../inbox/history';
import { KIND_SEGS, ORIGIN_SEGS, inboxRows, originCount, shownBecauseUrgent, toggleKind, type KindSeg, type OriginSeg } from '../inbox/order';
import { useColors } from '../theme';
import { Chip, Pill, T } from '../ui';
import { History } from './History';

// big: 上の大きい切り替え（判断待ち／片付いた・mock の .big-seg）。片付いたは History が出す（期間を区切らない・下へ送ると前の分を読む）
export function Inbox({ client, officeId, big, onBig, cards, summary, refreshing, onRefresh, onOpen, onSeen, onToast }: {
  client: NotifyClient; officeId: string | null; big: InboxSeg; onBig: (s: InboxSeg) => void;
  cards: Card[]; summary: Summary | null; refreshing: boolean; onRefresh: () => void;
  onOpen: (c: Card) => void; onSeen: (c: Card) => void; onToast: (m: string) => void;
}) {
  const c = useColors();
  // 出どころ（すべて・秘書・開発・報告）と種類（急ぎだけ・返信だけ）。急ぎの物はどの絞り込みでも一番上に出る
  const [origin, setOrigin] = useState<OriginSeg>('all');
  const [kind, setKind] = useState<KindSeg>('all');
  const rows = useMemo(() => inboxRows(cards, origin, kind), [cards, origin, kind]);
  const pending = summary?.pending ?? cards.length;
  const head = <>
    <View style={{ backgroundColor: c.card, borderWidth: 1, borderColor: c.line, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, gap: 2 }}>
      <T weight="heavy" style={{ fontSize: 15 }}>判断待ち {pending}・急ぎ {summary?.urgent ?? cards.filter(x => isUrgent(x)).length}</T>
      {summary?.resolvedToday ? <T style={{ fontSize: 12, color: c.sub }}>今日片付いた {summary.resolvedToday.ai + summary.resolvedToday.me} 件（AI {summary.resolvedToday.ai}・自分 {summary.resolvedToday.me}）</T> : null}
    </View>
    {/* mock の .big-seg: chip の地に、選んでいる方は card の地・ink の字・太字・影 */}
    {officeId ? (
      <View style={{ flexDirection: 'row', backgroundColor: c.chip, borderRadius: 10, padding: 3 }} accessibilityRole="tablist">
        {(['wait', 'done'] as const).map(k => (
          <Pressable key={k} onPress={() => onBig(k)} accessibilityRole="tab" accessibilityState={{ selected: big === k }}
            style={{ flex: 1, alignItems: 'center', paddingVertical: 6, borderRadius: 8,
              ...(big === k ? { backgroundColor: c.card, shadowColor: '#000', shadowOpacity: 0.13, shadowRadius: 1, shadowOffset: { width: 0, height: 1 }, elevation: 1 } : {}) }}>
            <T weight={big === k ? 'bold' : 'ui'} style={{ fontSize: 13, color: big === k ? c.ink : c.sub }}>{segLabel(k, pending)}</T>
          </Pressable>
        ))}
      </View>
    ) : null}
  </>;
  if (big === 'done' && officeId) return <History key={officeId} client={client} officeId={officeId} header={head} onToast={onToast} />;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 24, gap: 10 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      {head}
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
      <View style={{ gap: 8 }}>
        {rows.map(x => <Row key={x.id} card={x} urgentOnly={shownBecauseUrgent(x, origin, kind)} onOpen={onOpen} onSeen={onSeen} onToast={onToast} />)}
        {rows.length === 0 ? <T style={{ textAlign: 'center', color: c.sub, paddingVertical: 24 }}>{origin === 'all' && kind === 'all' ? '判断待ちはありません' : 'この絞り込みに合うカードはありません'}</T> : null}
      </View>
      <T style={{ fontSize: 11.5, color: c.sub, textAlign: 'center' }}>右へ送る＝見た。外への送信・お金の行は送れない</T>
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
  const guarded = isGuarded(card) || isNotice(card);
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderMove: (_, g) => x.setValue(guarded ? Math.max(-24, Math.min(24, g.dx)) : Math.max(0, g.dx)),
    onPanResponderRelease: (_, g) => {
      if (guarded && Math.abs(g.dx) > 20) onToast(isNotice(card) ? 'お知らせは承認するまで受信箱に残る' : '外への送信・お金は開いて全文を見てから決める');
      if (!guarded && g.dx > 80) {
        Animated.timing(x, { toValue: 400, duration: 150, useNativeDriver: true }).start(() => onSeen(card));
        return;
      }
      Animated.spring(x, { toValue: 0, useNativeDriver: true }).start();
    },
    onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: true }).start(),
  }), [card, guarded]);
  const meta = [card.ref, card.summary.replace(/。$/, ''), card.recommendation ? `推奨: ${card.recommendation}` : '', card.deadline ? `締切 ${shortDate(card.deadline)}` : ''].filter(Boolean).join('・');
  return (
    <View style={{ borderRadius: 14, overflow: 'hidden' }}>
      <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: c.ok, justifyContent: 'center', paddingHorizontal: 16 }} importantForAccessibility="no-hide-descendants">
        <T weight="bold" style={{ color: '#fff', fontSize: 12.5 }}>✓ 見た</T>
      </View>
      <Animated.View {...pan.panHandlers} style={{ transform: [{ translateX: x }] }}>
        <Pressable onPress={() => onOpen(card)} accessibilityRole="button"
          accessibilityActions={guarded ? [] : [{ name: 'seen', label: '見たにする' }]}
          onAccessibilityAction={e => { if (e.nativeEvent.actionName === 'seen') onSeen(card); }}
          style={{ backgroundColor: c.card, borderWidth: 1, borderColor: c.line, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, flexDirection: 'row', gap: 10 }}>
          <T style={{ fontSize: 18, lineHeight: 22 }}>{kindIcon(card)}</T>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
              <T weight="bold" style={{ fontSize: 13.5, flex: 1 }}>
                {pillsOf(card).map(p => <Pill key={p.label} tag={p} />)}
                {card.title}
              </T>
              <T style={{ fontSize: 11, color: c.sub }}>{relTime(card.createdAt)}</T>
            </View>
            {meta ? <T style={{ fontSize: 12, color: c.sub }} numberOfLines={2}>{meta}</T> : null}
            <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
              <Chip label={originLabel(originOf(card))} />
              {urgentOnly ? <T style={{ fontSize: 11, color: c.urgent }}>急ぎなので出しています</T> : null}
            </View>
          </View>
        </Pressable>
      </Animated.View>
    </View>
  );
}
