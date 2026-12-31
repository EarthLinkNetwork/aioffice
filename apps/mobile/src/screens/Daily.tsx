// 日刊の紙面。読み取りと権限は既存の reader に任せ、同じ号の間だけ欄と絞り込みを保持する。
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator, AppState, Image, Platform, Pressable, RefreshControl, ScrollView,
  StyleSheet, Text, useColorScheme, useWindowDimensions, View,
} from 'react-native';
import type { createDailyReader, DailyState } from '../chat/daily';
import { DAILY_TITLE } from '../chat/labels';
import { editionDate, filterTasks, makePaper, type DeadlineFilter, type PaperTask } from '../chat/paper';
import { useLinkedText } from '../InlineLinks';
import { font } from '../theme';

type Page = 'front' | 'fresh' | 'carried' | 'events';
type Issue = ReturnType<typeof makePaper>;
const sections: Record<Page, string> = { front: '一面', fresh: '今日の分', carried: '持ち越し', events: '会社' };
const filters: Record<DeadlineFilter, string> = { all: 'すべて', late: '期限超過', today: '今日まで', dated: '期限あり' };
const light = {
  paper: '#fbf8ef', ink: '#172d34', muted: '#675f54', line: '#cbc2ae',
  accent: '#a53419', tint: '#f1ebdc', warn: '#f9e4d6', green: '#205f4b',
};
const dark = {
  paper: '#191c1b', ink: '#f3eee3', muted: '#b9b1a5', line: '#514d47',
  accent: '#ffa483', tint: '#31342f', warn: '#452c24', green: '#87cfba',
};
const usePaper = () => useColorScheme() === 'dark' ? dark : light;
const numeral = Platform.OS === 'ios' ? 'Georgia-Bold' : 'serif';
const titleFace = Platform.OS === 'ios' ? 'HiraMinProN-W6' : 'serif';
const feedback = ({ pressed }: { pressed: boolean }) => ({ opacity: pressed ? 0.56 : 1 });

function Masthead({ edition, onOpen, onSettings }: { edition?: string; onOpen: () => void; onSettings: () => void }) {
  const c = usePaper();
  return (
    <View>
      <View style={[s.mast, { borderColor: c.ink }]}>
        <Text accessibilityRole="header" adjustsFontSizeToFit numberOfLines={1} style={[s.title, { color: c.ink }]}>{DAILY_TITLE}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="設定" onPress={onSettings} style={p => [s.gear, feedback(p)]}>
          <Text maxFontSizeMultiplier={1.5} style={{ color: c.ink, fontSize: 23 }}>⚙︎</Text>
        </Pressable>
      </View>
      {edition ? (
        <Pressable accessibilityRole="link" accessibilityLabel={editionDate(edition) + '、Web の号を開く'} onPress={onOpen}
          style={p => [s.row, s.date, { borderTopColor: c.ink, borderBottomColor: c.line }, feedback(p)]}>
          <Text style={[s.small, { color: c.ink }]}>{editionDate(edition)}</Text>
          <Text style={[s.small, { color: c.accent }]}>Web 版 ↗</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function Choices<K extends string>({ options, active, select, menu = false }: {
  options: Record<K, string>; active: K; select: (key: K) => void; menu?: boolean;
}) {
  const c = usePaper();
  return (
    <View style={[s.row, menu ? s.menu : s.filters, { borderColor: menu ? c.line : c.ink }]}>
      {(Object.keys(options) as K[]).map(key => {
        const selected = key === active;
        const color = menu ? (selected ? c.accent : c.ink) : (selected ? c.paper : c.ink);
        return (
          <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected }} onPress={() => select(key)}
            style={p => [s.choice, !menu && s.filter, { borderBottomColor: menu && selected ? c.accent : 'transparent',
              backgroundColor: menu ? c.paper : selected ? c.ink : c.tint }, feedback(p)]}>
            <Text style={[s.small, { color, textAlign: 'center' }]}>{options[key]}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Section({ title, children }: { title: string; children?: ReactNode }) {
  const c = usePaper();
  return (
    <View style={[s.row, s.section, { borderTopColor: c.ink, borderBottomColor: c.line }]}>
      <Text accessibilityRole="header" style={[s.heading, { color: c.ink }]}>{title}</Text>
      {children}
    </View>
  );
}

function ArticleText({children, ...props}: React.ComponentProps<typeof Text>) {
  const {content,linked,copy} = useLinkedText(children,true);
  return <Text {...props} selectable={props.selectable && !linked}>{content}{props.selectable ? copy : null}</Text>;
}

function Item({ index, title, task }: { index: number; title: string; task?: PaperTask }) {
  const c = usePaper();
  const alert = task?.kind === 'late' || task?.kind === 'today';
  const color = alert ? c.accent : task?.kind === 'future' ? c.green : c.muted;
  return (
    <View style={[s.article, { borderColor: c.line }]}>
      <Text style={[s.number, { color: task ? c.muted : c.accent }]}>{String(index + 1).padStart(2, '0')}</Text>
      <View style={{ flex: 1, gap: 6 }}>
        {task ? (
          <View style={s.row}>
            <Text style={[s.badge, { color, backgroundColor: alert ? c.warn : c.tint }]}>{task.due}</Text>
            {task.source ? <Text style={[s.note, { color: c.muted }]}>{task.source} の号から</Text> : null}
          </View>
        ) : null}
        <ArticleText selectable style={[s.body, { color: c.ink }]}>{title}</ArticleText>
      </View>
    </View>
  );
}

function Front({ issue, go }: { issue: Issue; go: (page: Page) => void }) {
  const c = usePaper();
  const [lead, ...rest] = issue.news;
  return (
    <>
      <Image accessible={false} source={require('../../assets/daily-skyline.png')} style={s.skyline} />
      {lead ? (
        <>
          <View style={s.row}>
            <Text style={[s.small, { color: c.accent, letterSpacing: 1 }]}>きょうのトップ</Text>
            <View style={{ height: 1, flex: 1, backgroundColor: c.line }} />
          </View>
          <ArticleText accessibilityRole="header" selectable style={[s.headline, { color: c.ink }]}>{lead}</ArticleText>
        </>
      ) : <Text style={[s.body, { color: c.muted }]}>新着記事はまだありません</Text>}
      {issue.notice ? <ArticleText style={[s.note, s.notice, { color: c.muted, backgroundColor: c.tint }]}>{issue.notice}</ArticleText> : null}
      <Section title="やること">
        <Text style={[s.small, { color: c.accent }]}>期限あり {issue.dated} 件</Text>
      </Section>
      <View style={{ flexDirection: 'row', marginTop: 12 }}>
        {(['fresh', 'carried'] as const).map(k => (
          <Pressable key={k} onPress={() => go(k)} accessibilityRole="button" accessibilityLabel={sections[k] + ' ' + issue[k].length + ' 件を開く'}
            style={p => [s.stat, k === 'carried' && { borderLeftWidth: 1, borderColor: c.line, paddingLeft: 18 }, feedback(p)]}>
            <Text style={[s.small, { color: c.muted }]}>{sections[k]}</Text>
            <View style={s.row}>
              <Text style={[s.small, { color: c.ink }]}><Text style={s.total}>{issue[k].length}</Text> 件</Text>
              <Text style={[s.arrow, { color: c.accent }]}>›</Text>
            </View>
          </Pressable>
        ))}
      </View>
      {rest.length > 0 ? <Section title="新着" /> : null}
      {rest.map((title, i) => <Item key={i} index={i + 1} title={title} />)}
      <Pressable accessibilityRole="button" onPress={() => go('events')} style={feedback}>
        <Section title="会社のできごと"><Text style={[s.small, { color: c.accent }]}>{issue.events.length} 件  ›</Text></Section>
      </Pressable>
    </>
  );
}

function Column({ issue, page, filter, onFilter }: {
  issue: Issue; page: Exclude<Page, 'front'>; filter: DeadlineFilter; onFilter: (value: DeadlineFilter) => void;
}) {
  const c = usePaper();
  const rows = page === 'events' ? null : filterTasks(issue[page], filter);
  const count = rows?.length ?? issue.events.length;
  return (
    <>
      <View style={[s.row, { marginVertical: 15 }]}>
        <Text accessibilityRole="header" style={[s.column, { color: c.ink }]}>{page === 'events' ? '会社のできごと' : sections[page]}</Text>
        <Text style={[s.heading, { color: c.ink }]}>{count} 件</Text>
      </View>
      {rows ? <Choices options={filters} active={filter} select={onFilter} /> : null}
      {!count ? <Text style={[s.message, { color: c.muted }]}>{filter === 'all' ? 'この欄の項目はありません' : '該当する項目はありません'}</Text> : null}
      {rows ? rows.map(task => <Item key={task.index} index={task.index} task={task} title={task.title} />)
        : issue.events.map((title, i) => <Item key={i} index={i} title={title} />)}
    </>
  );
}

type Props = {
  reader: ReturnType<typeof createDailyReader>; state: DailyState; onOpen: () => void; onSettings: () => void;
};

export function Daily(props: Props) {
  const { reader, state } = props;
  useEffect(() => {
    void reader.reload();
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active') void reader.reload();
    });
    return () => { sub.remove(); reader.cancel(); };
  }, [reader]);
  return <Paper key={state.edition?.edition} {...props} />;
}

function Paper({ state, reader, onOpen, onSettings }: Props) {
  const { phase, edition } = state;
  const issue = useMemo(() => edition && makePaper(edition), [edition]);
  const [page, setPage] = useState<Page>('front');
  const [filter, setFilter] = useState<DeadlineFilter>('all');
  function show(next: Page) {
    if (page !== next) setFilter('all');
    setPage(next);
  }
  const c = usePaper();
  const { width, height, fontScale } = useWindowDimensions();
  // 大きな文字・横向きでは題字と目次も一緒にスクロールし、本文の領域を残す。
  const pinned = height > width && fontScale < 1.35;
  const header = (
    <View style={{ paddingHorizontal: 18 }}>
      <Masthead edition={edition?.edition} onOpen={onOpen} onSettings={onSettings} />
      {issue ? <Choices menu active={page} select={show} options={{
        front: sections.front, fresh: sections.fresh + ' ' + issue.fresh.length,
        carried: sections.carried + ' ' + issue.carried.length, events: sections.events + ' ' + issue.events.length,
      }} /> : null}
    </View>
  );
  return (
    // iOS の文字サイズ変更後に変更前の行高が残る。欄と絞り込みは保ったまま描画を作り直す。
    <View key={fontScale} style={{ backgroundColor: c.paper, flex: 1 }}>
      {pinned ? header : null}
      <ScrollView key={page} contentContainerStyle={{ paddingBottom: 24 }}
        refreshControl={<RefreshControl tintColor={c.accent} refreshing={!!issue && phase === 'loading'} onRefresh={reader.reload} />}>
        {!pinned ? header : null}
        <View style={{ paddingHorizontal: 18 }}>
          {phase === 'loading' ? (
            <View style={{ paddingVertical: issue ? 8 : 30, gap: 10 }}>
              {!issue ? <ActivityIndicator color={c.accent} /> : null}
              <Text style={[s.message, { color: c.muted }]}>{issue ? '更新中 · 前回の号を表示しています' : '号を読み込んでいます…'}</Text>
            </View>
          ) : null}
          {phase === 'failed' || phase === 'empty' ? (
            <View style={{ gap: 8, paddingVertical: 20 }}>
              <Text style={[s.heading, { color: c.ink }]}>{phase === 'empty' ? '今日の号はまだ届いていません' : issue ? '号を更新できませんでした' : '号を読み込めませんでした'}</Text>
              {issue ? <Text style={[s.note, { color: c.muted }]}>前回読み込んだ号を表示しています。</Text> : null}
              <Pressable accessibilityRole="button" onPress={reader.reload} style={p => [s.retry, { backgroundColor: c.ink }, feedback(p)]}>
                <Text style={[s.body, { color: c.paper }]}>もう一度読む</Text>
              </Pressable>
            </View>
          ) : null}
          {issue ? (
            <>
              {page === 'front' ? <Front issue={issue} go={show} /> : <Column issue={issue} page={page} filter={filter} onFilter={setFilter} />}
              <Pressable accessibilityRole="link" onPress={onOpen} style={p => [s.footer, { borderColor: c.line }, feedback(p)]}>
                <Text style={[s.body, { color: c.accent }]}>Web でこの号を開く ↗</Text>
              </Pressable>
            </>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 },
  mast: { paddingVertical: 8, borderBottomWidth: 2, marginBottom: 2, justifyContent: 'center' },
  title: { textAlign: 'center', fontFamily: numeral, fontWeight: 'bold', fontSize: 40, letterSpacing: -1.5, marginHorizontal: 34 },
  gear: { position: 'absolute', right: -10, width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  date: { borderTopWidth: 1, borderBottomWidth: 1, minHeight: 44, alignContent: 'center' },
  menu: { borderBottomWidth: 1, gap: 3 },
  filters: { borderBottomWidth: 2, paddingBottom: 14 },
  choice: { flexGrow: 1, minHeight: 44, justifyContent: 'center', paddingTop: 3, borderBottomWidth: 3, paddingHorizontal: 2 },
  filter: { borderRadius: 6, paddingHorizontal: 6 },
  small: { fontFamily: font.bold, fontSize: 13, lineHeight: 21, flexShrink: 1 },
  note: { fontFamily: font.ui, fontSize: 13, lineHeight: 21, flexShrink: 1 },
  notice: { padding: 9, marginTop: 10, borderRadius: 3 },
  body: { fontFamily: font.bold, fontSize: 15, lineHeight: 25 },
  heading: { fontFamily: font.heavy, fontSize: 18, lineHeight: 28, flexShrink: 1 },
  skyline: { width: '100%', aspectRatio: 400 / 116, height: undefined, marginVertical: 13 },
  headline: { fontFamily: titleFace, fontSize: 23, lineHeight: 34, marginTop: 7 },
  section: { marginTop: 19, paddingVertical: 10, borderTopWidth: 2, borderBottomWidth: 1 },
  stat: { flex: 1, paddingRight: 10 },
  total: { fontFamily: numeral, fontSize: 36, lineHeight: 47 },
  arrow: { fontSize: 28, fontWeight: '600' },
  column: { fontFamily: titleFace, fontSize: 24, lineHeight: 36, flexShrink: 1 },
  article: { flexDirection: 'row', gap: 14, paddingVertical: 16, borderBottomWidth: 1 },
  number: { fontFamily: numeral, fontSize: 18, lineHeight: 26, fontWeight: 'bold' },
  badge: { fontFamily: font.bold, fontSize: 12, lineHeight: 19, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 4, overflow: 'hidden', flexShrink: 1 },
  message: { fontFamily: font.ui, fontSize: 14, lineHeight: 22, textAlign: 'center' },
  retry: { alignItems: 'center', justifyContent: 'center', minHeight: 46, borderRadius: 6, padding: 6 },
  footer: { alignItems: 'center', paddingVertical: 18, borderTopWidth: 1, marginTop: 18 },
});
