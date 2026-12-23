// ⑥ 毎日の号（下のタブ）。Web の号と同じ号を、通知 API の overview の dailyTimes から出す。
import { useEffect } from 'react';
import { ActivityIndicator, AppState, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import type { createDailyReader, DailyState } from '../chat/daily';
import { todayMeta } from '../chat/logic';
import { DAILY_NOTE } from '../chat/labels';
import { useColors } from '../theme';
import { Btn, Sec, T } from '../ui';

export function Daily({ reader, state, onOpen }: {
  reader: ReturnType<typeof createDailyReader>; state: DailyState; onOpen: () => void;
}) {
  const c = useColors();
  const { phase, edition: d } = state;
  useEffect(() => {
    void reader.reload();
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active') void reader.reload();
    });
    return () => { sub.remove(); reader.cancel(); };
  }, [reader]);
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 24, gap: 8 }}
      refreshControl={<RefreshControl refreshing={!!d && phase === 'loading'} onRefresh={reader.reload} />}>
      {phase === 'loading' && !d ? (
        <View style={{ gap: 12, paddingVertical: 32 }}>
          <ActivityIndicator color={c.accent} />
          <T style={{ textAlign: 'center', color: c.sub }}>号を読み込んでいます…</T>
        </View>
      ) : null}
      {phase === 'failed' || phase === 'empty' ? (
        <Sec>
          <T weight="bold">{phase === 'empty' ? '今日の号はまだ届いていません' : d ? '号を更新できませんでした' : '号を読み込めませんでした'}</T>
          {d ? <T style={{ color: c.sub }}>前回読み込んだ号を表示しています。</T> : null}
          <Btn label="もう一度読む" onPress={reader.reload} variant="primary" />
        </Sec>
      ) : null}
      {d ? (
        <>
          <T style={{ color: c.sub, fontSize: 12 }}>{phase === 'loading' ? '更新中 · 前回の号 ' : '発行日 '}{d.edition}</T>
          <Sec>
            <T weight="bold">今日すること</T>
            <T style={{ fontSize: 12, color: c.sub }}>{todayMeta(d.today)}</T>
            {d.today.map((item, i) => <T key={i} style={{ fontSize: 13 }}>・{item}</T>)}
          </Sec>
          <Sec>
            <T weight="bold">新着</T>
            <T style={{ fontSize: 12, color: c.sub }}>{`${d.news.length} 件`}</T>
            {d.news.length ? <T style={{ fontSize: 13 }}>{d.news.slice(0, 2).map(x => `・${x}`).join('\n') + (d.news.length > 2 ? ' …' : '')}</T> : null}
          </Sec>
          <Sec>
            <T weight="bold">会社のできごと</T>
            <T style={{ fontSize: 13 }}>{d.events.length ? d.events.join('・') : 'まだありません'}</T>
          </Sec>
          <Pressable onPress={onOpen} accessibilityRole="link" accessibilityLabel="Web の号を開く" style={{ paddingVertical: 14 }}>
            <T style={{ fontSize: 12, color: c.sub, textAlign: 'center' }}>{DAILY_NOTE}</T>
          </Pressable>
        </>
      ) : null}
    </ScrollView>
  );
}
