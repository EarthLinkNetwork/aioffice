// 予定とタスク（mock docs/mocks/tasks-app.html の ①③④⑤⑥⑦⑧⑩⑪・仕様 2 の 46〜50）。
// アプリの自前の画面として作る（仕様 6: 階層の木・完了率の棒・月のカレンダー・入力・「送りました」は、plugin の画面の宣言の部品では足りない）。
// 中身は plugin が結びつけ（人）ごとに置いた文書（useTasks）。押せるボタンは plugin が数えた can（仕様 24 の表）で出し分け、守りは plugin の側。
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, TextInput, View } from 'react-native';
import { useColors, type Colors } from '../theme';
import { Btn, Opt, Sheet, T } from '../ui';
import { FChip } from './Board';
import {
  PRIORITY_LABEL, STATUS_LABEL, addDays, countsLine, dateLabel, dayDots, dayEntries, draftFor, dueChoices, dueText, eventWhen, historyLine, jstDate, jstIso,
  kanbanColumns, leafText, monthGrid, monthOf, overlay, parentDoneText, parentPath, progressText, projectGroups, recurText, shareText, shiftEvent, shiftMonth,
  sizeText, statusChoices, timeLabel, todaySections, todaySummary, treeRows, undated,
  type Denied, type Label, type MainDoc, type ProjectDoc, type Status, type TItem, type TProject,
} from '../tasks/logic';
import type { SendInput, Tasks } from '../tasks/useTasks';

export type TasksNav = {
  openProject: (projectId: string | 'all', title: string) => void;
  openItem: (item: TItem) => void;
  openArchived: () => void;
  talk: (draft: string) => void; // 秘書に話す（下書きつき）
};
type Shown = TItem & { sent?: boolean };

const UNAVAILABLE = '予定とタスクはまだ届いていません。会社の Paperclip の「予定とタスク」の plugin が写すまで、少し待ってから引いて読み直してください';

// ---- 小さい部品 ----
function Bar({ percent }: { percent: number }) {
  const c = useColors();
  return <View style={{ flex: 1, maxWidth: 120, height: 6, borderRadius: 3, backgroundColor: c.chip, overflow: 'hidden' }}><View style={{ width: `${Math.max(0, Math.min(100, percent))}%`, height: 6, backgroundColor: c.ok }} /></View>;
}
export function ProgressLine({ p }: { p: TItem['progress'] }) {
  const c = useColors();
  const main = progressText(p);
  if (!main || !p) return null;
  const leaf = leafText(p);
  return (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <Bar percent={p.percent} /><T style={{ fontSize: 11.5, color: c.sub }}>{main}</T>
        {leaf ? <T style={{ fontSize: 10.5, color: c.sub }}>{leaf}</T> : null}
      </View>
      {parentDoneText(p) ? <T style={{ fontSize: 11, color: c.warn }}>{parentDoneText(p)}</T> : null}
    </View>
  );
}
const stColor = (c: Colors, x: TItem): string => (x.kind === 'event' ? c.sns : x.status === 'doing' ? c.accent : x.status === 'waiting' ? c.warn : x.status === 'done' ? c.ok : x.status === 'cancelled' ? c.sub : c.sub);
function StatusTag({ x }: { x: TItem }) {
  const c = useColors();
  const label = x.kind === 'event' ? (x.cancelled ? '予定・取りやめ' : '予定') : STATUS_LABEL[x.status ?? 'todo'];
  const col = stColor(c, x);
  return <View style={{ borderRadius: 6, paddingHorizontal: 6, backgroundColor: col + '22' }}><T weight="bold" style={{ fontSize: 10.5, lineHeight: 17, color: col }}>{label}</T></View>;
}
function LabelTag({ name, color }: { name: string; color?: string }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 6, paddingHorizontal: 6, backgroundColor: c.chip }}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color || c.sub }} />
      <T style={{ fontSize: 10.5, lineHeight: 17, color: c.sub }}>{name}</T>
    </View>
  );
}
function Head({ title, n }: { title: string; n?: number }) {
  const c = useColors();
  return <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}><T weight="bold" style={{ fontSize: 11.5, color: c.sub, letterSpacing: 0.7 }}>{title}</T>{n !== undefined ? <T style={{ fontSize: 11.5, color: c.sub }}>{n}</T> : null}</View>;
}
function Card({ children, onPress, a11y, border }: { children: ReactNode; onPress?: () => void; a11y?: string; border?: string }) {
  const c = useColors();
  const style = { backgroundColor: c.card, borderWidth: 1, borderColor: border ?? c.line, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, gap: 4 };
  return onPress ? <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={a11y} style={({ pressed }) => [style, { opacity: pressed ? 0.7 : 1 }]}>{children}</Pressable> : <View style={style}>{children}</View>;
}

// 1 行（今日・リスト・カレンダーの日の並びで同じ形）
export function ItemRow({ x, today, labels, crumb, deny, onOpen, onLong, compact }: {
  x: Shown; today: string; labels?: Map<string, Label>; crumb?: string; deny?: string; onOpen: () => void; onLong?: () => void; compact?: boolean;
}) {
  const c = useColors();
  const due = dueText(x, today);
  const fin = x.kind === 'task' && x.status === 'done';
  const off = (x.kind === 'task' && x.status === 'cancelled') || (x.kind === 'event' && x.cancelled);
  const when = x.kind === 'event' ? eventWhen(x, !compact && !!x.startsAt && jstDate(Date.parse(x.startsAt)) !== today) : '';
  return (
    <Pressable onPress={onOpen} onLongPress={onLong} delayLongPress={450} accessibilityRole="button" accessibilityLabel={`${x.title}${x.kind === 'event' ? '（予定）' : ''}`}
      style={({ pressed }) => ({ backgroundColor: c.card, borderWidth: 1, borderColor: deny ? c.urgent : c.line, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, gap: 3, opacity: pressed ? 0.7 : fin || off ? 0.6 : 1 })}>
      <T weight="bold" style={{ fontSize: 13.5, lineHeight: 19, textDecorationLine: off ? 'line-through' : 'none' }}>{x.title}</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 2, alignItems: 'center' }}>
        <StatusTag x={x} />
        {x.sent ? <T style={{ fontSize: 11, color: c.accent }}>送りました</T> : null}
        {when ? <T style={{ fontSize: 11.5, color: c.sns }}>{when}</T> : null}
        {x.kind === 'event' && x.location ? <T style={{ fontSize: 11.5, color: c.sub }}>{x.location}</T> : null}
        {due ? <T style={{ fontSize: 11.5, color: due.tone === 'late' ? c.urgent : due.tone === 'today' ? c.accent : c.sub }}>{due.text}</T> : null}
        {x.assigneeName ? <T style={{ fontSize: 11.5, color: c.sub }}>{x.assigneeName}</T> : null}
        {x.kind === 'task' && x.priority === 'high' ? <T style={{ fontSize: 11.5, color: c.warn }}>優先 高</T> : null}
        {x.handoff && (x.handoff.state === 'open' || x.handoff.state === 'claimed') ? <T style={{ fontSize: 11.5, color: c.sns }}>{x.handoff.state === 'claimed' ? '依頼手続き中' : '担当に依頼中'}</T> : null}
        {off && x.kind === 'task' ? <T style={{ fontSize: 11, color: c.sub }}>完了率に数えない</T> : null}
      </View>
      <ProgressLine p={x.progress} />
      {x.labelIds.length || crumb ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
          {crumb ? <LabelTag name={crumb} /> : null}
          {x.labelIds.map(id => labels?.get(id)).filter((l): l is Label => !!l).map(l => <LabelTag key={l.id} name={l.name} color={l.color} />)}
        </View>
      ) : null}
      {deny ? <T style={{ fontSize: 11.5, color: c.urgent }}>{deny}</T> : null}
    </Pressable>
  );
}

// 状態・期日を変える（長押し・mock ①の板）。予定は日時を動かす
export function QuickSheet({ x, today, onSend, onOpen, onClose }: { x: TItem | null; today: string; onSend: (a: SendInput) => void; onOpen: () => void; onClose: () => void }) {
  const c = useColors();
  if (!x) return <Sheet visible={false} onClose={onClose}>{null}</Sheet>;
  const canSt = x.can.status; const canEdit = x.can.edit;
  return (
    <Sheet visible onClose={onClose}>
      <T weight="bold" style={{ fontSize: 15 }}>{x.title}</T>
      {x.kind === 'task' && canSt ? <>
        <T style={{ color: c.sub, fontSize: 12.5 }}>{`状態を変える（今は ${STATUS_LABEL[x.status ?? 'todo']}）`}</T>
        {statusChoices(x).map(o => <Opt key={o.key} label={o.label} note={o.current ? '今' : o.note} selected={o.current}
          onPress={() => { onClose(); if (!o.current) onSend({ actionId: 'patch', itemId: x.id, input: { status: o.key }, patch: { status: o.key }, rowVersion: x.updatedAt }); }} />)}
      </> : null}
      {x.kind === 'task' && canEdit ? <>
        <T style={{ color: c.sub, fontSize: 12.5 }}>{`期日を変える（今は ${x.dueDate ? dateLabel(x.dueDate) : 'なし'}）`}</T>
        <DueChips today={today} onPick={d => { onClose(); onSend({ actionId: 'patch', itemId: x.id, input: { dueDate: d }, patch: { dueDate: d }, rowVersion: x.updatedAt }); }} />
      </> : null}
      {x.kind === 'event' && canEdit ? <>
        <T style={{ color: c.sub, fontSize: 12.5 }}>{`日を変える（今は ${eventWhen(x, true)}）`}</T>
        <DueChips today={today} noNone onPick={d => { const m = d ? shiftEvent(x, d) : null; onClose(); if (m) onSend({ actionId: 'patch', itemId: x.id, input: m, patch: m, rowVersion: x.updatedAt }); }} />
      </> : null}
      {!canSt && !canEdit ? <T style={{ color: c.sub, fontSize: 12.5 }}>見るだけのプロジェクトです。変えられるのは持ち主と「編集もできる」相手（担当になった人は状態だけ）です。</T> : null}
      <Opt label={`${x.kind === 'event' ? '予定' : 'タスク'}を開く ›`} note="担当・優先度・ラベルもここで" selected={false} onPress={() => { onClose(); onOpen(); }} />
      <Btn label="閉じる" onPress={onClose} />
    </Sheet>
  );
}
// 日付の速い選択と、14 日分の日付（「日付を選ぶ」）
function DueChips({ today, onPick, noNone }: { today: string; onPick: (d: string | null) => void; noNone?: boolean }) {
  const [more, setMore] = useState(false);
  const quick = dueChoices(today).filter(q => !(noNone && q.date === null));
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {quick.map(q => <FChip key={q.label} label={q.label} onPress={() => onPick(q.date)} />)}
        <FChip label="日付を選ぶ" on={more} onPress={() => setMore(m => !m)} />
      </View>
      {more ? <ScrollView automaticallyAdjustKeyboardInsets horizontal contentContainerStyle={{ gap: 6 }}>{Array.from({ length: 21 }, (_, i) => addDays(today, i + 2)).map(d => <FChip key={d} label={dateLabel(d)} onPress={() => onPick(d)} />)}</ScrollView> : null}
    </View>
  );
}

// ---- ① 今日 と ③ プロジェクトの並び ----
import {Suggestions,Materials,Preview,useMaterials,type DeskProps,type Entry} from './Desk';
import {groupToday,references,parentOf} from '../chat/desk';

function Reports({desk,item,talk,finish}:{desk:DeskProps;item:TItem;talk:TasksNav['talk'];finish:()=>void}){
  const [entry,show]=useState<Entry|null>(null)
  const data=useMaterials(desk,true)
  const reports=references(data.history).filter(m=>parentOf(m,[item]))
  return <>{data.notice.includes("読めません")?<><T>{data.notice}</T><Btn small label="資料を読み直す" onPress={data.retry}/></>:null}{reports.map(m=><Preview key={m.id} m={m} open={()=>show({mode:'doc',msg:m})}/>)}
  <Materials desk={desk} entry={entry} show={show} messages={[]} {...data} request="" draft={talk} current={item} finish={finish}/></>
}
export function TasksHome({ desk,tasks, nav, seg, onSeg, onAdd, onSend }: {
  desk?:DeskProps;tasks: Tasks; nav: TasksNav; seg: 'today' | 'projects'; onSeg: (s: 'today' | 'projects') => void; onAdd: () => void; onSend: (a: SendInput) => void;
}) {
  const c = useColors();
  const [refreshing, setRefreshing] = useState(false);
  const [quick, setQuick] = useState<TItem | null>(null);
  const [closed,fold]=useState<Record<string,boolean>>({});
  const [filter,search]=useState('');
  const [notNow, setNotNow] = useState<Set<string>>(new Set());
  const pull = async () => { setRefreshing(true); await tasks.reload(); setRefreshing(false); };
  const m = tasks.main;
  if (!m) return <Empty state={tasks.state} onRetry={() => tasks.reload()} refreshing={refreshing} onPull={pull} />;
  const today = m.today.date || jstDate(Date.now());
  const groups=groupToday(m.today,m.me.userId);
  const sections=[{title:'今日の予定',items:m.today.events},...groups].filter(g=>g.items.length)
  const projectName = new Map(m.projects.map(p => [p.id, p.name]));
  const deny = denyOf(tasks.denied);
  const shown = (list: TItem[]) => overlay(list, tasks.pending);
  return (
    <View style={{ flex: 1 }}>
      <ScrollView automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 16, gap: 8 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} />}>
        <Seg items={[['today', '今日'], ['projects', 'プロジェクト']]} value={seg} onPick={v => onSeg(v as 'today' | 'projects')} />
        {seg === 'today' ? <>
          <T style={{ fontSize: 12, color: c.sub }}>人の予定と仕事。AI の担当が進める仕事は「会社」のタブの「会社のタスクボード」。</T>
          <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap'}}>
            <T weight="heavy" style={{fontSize:23,lineHeight:34}}>{dateLabel(today)}</T>
            <T style={{color:c.sub}}>自分のタスク {groups.reduce((n,g)=>n+g.items.length,0)}件</T>
          </View>
          <TextInput accessibilityLabel="今日の予定とタスクを検索" value={filter} onChangeText={search} placeholderTextColor={c.sub} placeholder="今日の予定とタスクを検索" style={{backgroundColor:c.chip,borderRadius:15,padding:12,color:c.ink,fontSize:16}}/>
          {m.today.askComplete.filter(a => !notNow.has(a.itemId)).map(a => (
            <Card key={a.itemId} border={c.ok}>
              <T style={{ fontSize: 13 }}>{`「${a.title}」は子が全部終わりました（完了 ${a.done} / ${a.total}）。完了にしますか。`}</T>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Btn small variant="primary" label="完了にする" onPress={() => onSend({ actionId: 'patch', itemId: a.itemId, input: { status: 'done' }, patch: { status: 'done' } })} />
                <Btn small label="まだ" onPress={() => setNotNow(s => new Set([...s, a.itemId]))} />
              </View>
            </Card>
          ))}
          {sections.map(g=>{
            const hits=g.items.filter(i=>i.title.toLowerCase().includes(filter.trim().toLowerCase()))
            if(!hits.length)return null
            return <View key={g.title}>
             <Pressable onPress={()=>fold(old=>({...old,[g.title]:!old[g.title]}))} accessibilityRole="button" accessibilityState={{expanded:!closed[g.title]}} style={{flexDirection:'row',alignItems:'center',paddingVertical:11,gap:9}}>
               <T weight="bold" style={{fontSize:16}}>{g.title}</T><T style={{color:c.sub,flex:1}}>{hits.length}</T><T>{closed[g.title]?'›':'⌄'}</T>
             </Pressable>
             {!closed[g.title]?shown(hits).map(x=><Pressable accessibilityRole="button" key={x.id+(x.occurrence??'')} onPress={()=>nav.openItem(x)} onLongPress={x.can.status||x.can.edit?()=>setQuick(x):undefined}
             style={{flexDirection:'row',alignItems:'center',paddingVertical:14,gap:12,borderBottomWidth:1,borderColor:c.line}}>
             {x.kind==='event'?<T weight="bold" style={{color:c.accent,maxWidth:'34%'}}>{eventWhen(x)}</T>:<View style={{width:21,height:21,borderRadius:11,borderWidth:3,borderColor:x.status==='waiting'?c.ok:c.accent,borderLeftColor:c.line}}/>}
             <View style={{flex:1,gap:4}}><T weight="bold" style={{fontSize:15,lineHeight:23}}>{x.title}</T>
             <T style={{fontSize:12,color:dueText(x,today)?.tone==='late'?c.urgent:c.sub}}>{[x.progress?.total?'子タスク '+x.progress.done+'/'+x.progress.total:null,x.status?STATUS_LABEL[x.status]:null,dueText(x,today)?.text,projectName.get(x.projectId),x.sent?'送りました':null].filter(Boolean).join('　·　')}</T>
             {deny.get(x.id)?<T style={{color:c.urgent}}>{deny.get(x.id)}</T>:null}</View><T style={{fontSize:20,color:c.sub}}>›</T></Pressable>):null}
            </View>
          })}
          {!sections.some(g=>g.items.some(i=>i.title.toLowerCase().includes(filter.trim().toLowerCase())))?<T>{filter?'一致する項目はありません':'今日の予定と期日の物はありません'}</T>:null}
          {desk?<Suggestions desk={desk} draft={nav.talk}/>:null}
          <T style={{ fontSize: 11.5, color: c.sub, textAlign: 'center' }}>押す: 中身を開く／長押し: 状態と期日を変える</T>
        </> : <ProjectList m={m} nav={nav} />}
      </ScrollView>
      <Foot onAdd={onAdd} onTalk={() => nav.talk('予定とタスクについて: ')} />
      <QuickSheet x={quick} today={today} onSend={onSend} onOpen={() => quick && nav.openItem(quick)} onClose={() => setQuick(null)} />
    </View>
  );
}
const denyOf = (d: Denied[]) => new Map(d.map(x => [x.itemId, x.message]));
function Empty({ state, onRetry, refreshing, onPull }: { state: string; onRetry: () => void; refreshing: boolean; onPull: () => void }) {
  const c = useColors();
  if (state === 'loading') return null;
  return (
    <ScrollView automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: 24, gap: 10 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPull} />}>
      <T style={{ textAlign: 'center', color: c.sub }}>{state === 'failed' ? '予定とタスクを読めませんでした' : UNAVAILABLE}</T>
      <Btn label="もう一度読む" onPress={onRetry} />
    </ScrollView>
  );
}
function Foot({ onAdd, onTalk }: { onAdd?: () => void; onTalk: () => void }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.card }}>
      {onAdd ? <Btn label="＋ 足す" onPress={onAdd} style={{ flex: 1 }} /> : null}
      <Btn label="秘書に話す" variant="primary" onPress={onTalk} style={{ flex: 1 }} />
    </View>
  );
}
export function Seg({ items, value, onPick }: { items: [string, string][]; value: string; onPick: (v: string) => void }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: 'row', backgroundColor: c.chip, borderRadius: 12, padding: 3, gap: 3 }} accessibilityRole="tablist">
      {items.map(([k, label]) => (
        <Pressable key={k} onPress={() => onPick(k)} accessibilityRole="tab" accessibilityState={{ selected: value === k }}
          style={{ flex: 1, alignItems: 'center', paddingVertical: 6, borderRadius: 9, backgroundColor: value === k ? c.card : 'transparent' }}>
          <T weight={value === k ? 'bold' : 'ui'} style={{ fontSize: 13, color: value === k ? c.ink : c.sub }}>{label}</T>
        </Pressable>
      ))}
    </View>
  );
}
function ProjectCard({ p, meId, onPress }: { p: TProject; meId: string; onPress: () => void }) {
  const c = useColors();
  const shared = shareText(p, meId);
  return (
    <Card onPress={onPress} a11y={`${p.name}を開く`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: p.color || c.sub }} />
        <T weight="bold" style={{ flex: 1 }}>{p.name}</T>
        <T style={{ fontSize: 11, color: shared.startsWith('公開中') ? c.accent : c.sub }}>{shared}</T>
      </View>
      <ProgressLine p={p.progress} />
      <T style={{ fontSize: 11.5, color: c.sub }}>{p.isInbox ? `プロジェクトを決めずに足した物が入る（${countsLine(p.counts)}）` : countsLine(p.counts)}</T>
      {p.trimmed ? <T style={{ fontSize: 11, color: c.warn }}>大きいので、閉じていない物と直近 30 日の完了だけを載せています（完了率は全部で数えた物）</T> : null}
    </Card>
  );
}
function ProjectList({ m, nav }: { m: MainDoc; nav: TasksNav }) {
  const c = useColors();
  const g = projectGroups(m.projects, m.me.userId);
  const total = m.projects.reduce((a, p) => ({ t: a.t + p.counts.tasks, e: a.e + p.counts.events }), { t: 0, e: 0 });
  return <>
    <Card onPress={() => nav.openProject('all', 'すべてのプロジェクト')} a11y="すべてのプロジェクトを開く">
      <T weight="bold">すべてのプロジェクト ›</T>
      <T style={{ fontSize: 11.5, color: c.sub }}>{`見える物をまとめて リスト・カンバン・カレンダー で（タスク ${total.t}・予定 ${total.e}）`}</T>
    </Card>
    {g.own.length ? <Head title="自分の物" n={g.own.length} /> : null}
    {g.own.map(p => <ProjectCard key={p.id} p={p} meId={m.me.userId} onPress={() => nav.openProject(p.id, p.name)} />)}
    {g.shared.length ? <Head title="公開された物" n={g.shared.length} /> : null}
    {g.shared.map(p => <ProjectCard key={p.id} p={p} meId={m.me.userId} onPress={() => nav.openProject(p.id, p.name)} />)}
    {g.inbox.length ? <Head title="受け皿" /> : null}
    {g.inbox.map(p => <ProjectCard key={p.id} p={p} meId={m.me.userId} onPress={() => nav.openProject(p.id, p.name)} />)}
    <Opt label="しまった物" note={`${m.archived.items.length} 件・戻せる ›`} selected={false} onPress={nav.openArchived} />
    <T style={{ fontSize: 11.5, color: c.sub }}>公開の相手を足す・やめる は下の「秘書に話す」で（持ち主だけ。秘書が、だれに何が見えるようになるかを確かめてから変える）</T>
  </>;
}

// ---- ④⑤⑥ プロジェクト（リスト・カンバン・カレンダー） ----
type Filter = { st: string[]; who: string[]; lab: string[] };
const noFilter = (): Filter => ({ st: [], who: [], lab: [] });
function applyFilter(items: TItem[], f: Filter): TItem[] {
  return items.filter(i => (!f.st.length || f.st.includes(i.kind === 'event' ? 'event' : i.status ?? '')) && (!f.who.length || f.who.includes(i.assigneeUserId ?? '-')) && (!f.lab.length || i.labelIds.some(l => f.lab.includes(l))));
}
export function TasksProject({ tasks, nav, projectId, onAdd, onSend }: { tasks: Tasks; nav: TasksNav; projectId: string | 'all'; onAdd: (projectId: string | null) => void; onSend: (a: SendInput) => void }) {
  const c = useColors();
  const m = tasks.main;
  const [view, setView] = useState<'list' | 'kanban' | 'cal'>('list');
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [quick, setQuick] = useState<TItem | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>(noFilter);
  const today = m?.today.date || jstDate(Date.now());
  const [ym, setYm] = useState(monthOf(today));
  const [day, setDay] = useState(today);
  const [showUndated, setShowUndated] = useState(false);
  const ids = projectId === 'all' ? (m?.projects.map(p => p.id) ?? []) : [projectId];
  useEffect(() => { for (const id of ids) if (!tasks.docs[id]) tasks.loadProject(id, m?.projects.find(p => p.id === id)?.docId); }, [projectId, m]);
  const pull = async () => { setRefreshing(true); await tasks.reload(ids); setRefreshing(false); };
  const project = projectId === 'all' ? null : m?.projects.find(p => p.id === projectId) ?? null;
  const docs = ids.map(id => tasks.docs[id]).filter((d): d is ProjectDoc => !!d);
  const all = useMemo(() => docs.flatMap(d => d.items), [docs]);
  const labels = useMemo(() => new Map(docs.flatMap(d => d.labels).map(l => [l.id, l])), [docs]);
  const people = useMemo(() => [...new Map(docs.flatMap(d => d.people).map(p => [p.userId, p])).values()], [docs]);
  if (!m) return <Empty state={tasks.state} onRetry={() => tasks.reload()} refreshing={refreshing} onPull={pull} />;
  if (project === null && projectId !== 'all') return <T style={{ padding: 24, textAlign: 'center', color: c.sub }}>このプロジェクトは見えなくなりました（公開をやめられたか、しまわれた）</T>;
  const loading = docs.length < ids.length;
  const items = overlay(applyFilter(all, filter), tasks.pending);
  const deny = denyOf(tasks.denied);
  const nameOf = (pid: string) => m.projects.find(p => p.id === pid)?.name ?? '';
  const canAdd = projectId === 'all' ? true : !!project && project.role !== 'view';
  const nFilter = filter.st.length + filter.who.length + filter.lab.length;
  const openLong = (x: TItem) => (x.can.status || x.can.edit ? () => setQuick(x) : undefined);
  const events = items.filter(i => i.kind === 'event').length;
  return (
    <View style={{ flex: 1 }}>
      <ScrollView automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 16, gap: 8 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} />}>
        {project ? <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: project.color || c.sub }} />
          <T style={{ fontSize: 11.5, color: c.sub }}>{project.ownerUserId === m.me.userId ? '予定とタスク › プロジェクト' : '予定とタスク › 公開された物'}</T>
          <T style={{ fontSize: 11.5, color: c.accent }}>{shareText(project, m.me.userId)}</T>
        </View> : null}
        <Seg items={[['list', 'リスト'], ['kanban', 'カンバン'], ['cal', 'カレンダー']]} value={view} onPick={v => setView(v as typeof view)} />
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <FChip label={nFilter ? `絞り込み ${nFilter} ▾` : '絞り込み ▾'} on={nFilter > 0} onPress={() => setFilterOpen(true)} />
          <T style={{ fontSize: 11.5, color: c.sub, flex: 1 }}>{`${nFilter ? '絞り込みあり' : '絞り込みなし'}・タスク ${items.length - events}・予定 ${events}${view === 'list' ? '（並び: PC で決めた順）' : ''}`}</T>
        </View>
        {project?.progress?.bar ? <Card><ProgressLine p={project.progress} /></Card> : null}
        {project && project.role === 'view' ? <T style={{ fontSize: 12, color: c.sub }}>見るだけ: 足す・題や期日の変更・しまう はできない。自分が担当のタスクだけ、状態の変更とコメントができる。</T> : null}
        {docs.some(d => d.trimmed) ? <T style={{ fontSize: 11.5, color: c.warn }}>大きいので、閉じていない物と直近 30 日の完了だけを載せています（完了率は全部で数えた物）</T> : null}
        {loading ? <T style={{ color: c.sub, textAlign: 'center', padding: 12 }}>読んでいます…</T> : null}
        {view === 'list' ? <>
          {treeRows(items, closed).map(r => (
            <View key={r.item.id} style={{ flexDirection: 'row', gap: 4, paddingLeft: r.depth * 14 }}>
              <Pressable onPress={() => r.hasKids && setClosed(s => { const n = new Set(s); if (n.has(r.item.id)) n.delete(r.item.id); else n.add(r.item.id); return n; })} disabled={!r.hasKids}
                accessibilityRole="button" accessibilityLabel={r.hasKids ? `${r.item.title}の子を${r.open ? '閉じる' : '開く'}` : undefined} style={{ width: 18, paddingTop: 10, alignItems: 'center' }}>
                <T style={{ fontSize: 12, color: r.hasKids ? c.sub : 'transparent' }}>{r.open ? '▾' : '▸'}</T>
              </Pressable>
              <View style={{ flex: 1 }}><ItemRow x={r.item} today={today} labels={labels} crumb={projectId === 'all' && r.depth === 0 ? nameOf(r.item.projectId) : undefined} deny={deny.get(r.item.id)} onOpen={() => nav.openItem(r.item)} onLong={openLong(r.item)} /></View>
            </View>
          ))}
          <T style={{ fontSize: 11.5, color: c.sub, textAlign: 'center' }}>▾ で開く・閉じる／長押しで 状態・期日 を変える（担当・優先度・ラベルは中身で）／並べ替えは PC で</T>
        </> : null}
        {view === 'kanban' ? <>
          <ScrollView automaticallyAdjustKeyboardInsets horizontal contentContainerStyle={{ gap: 8 }}>
            {kanbanColumns(items).map(col => (
              <View key={col.status} style={{ width: 230, gap: 6 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><T weight="bold" style={{ fontSize: 12.5 }}>{col.label}</T><T style={{ fontSize: 12, color: c.sub }}>{col.items.length}</T></View>
                {col.items.map(x => (
                  <View key={x.id} style={{ gap: 2 }}>
                    <T style={{ fontSize: 10.5, color: c.sub }} numberOfLines={1}>{parentPath(all, x, nameOf(x.projectId))}</T>
                    <ItemRow x={x} today={today} labels={labels} compact deny={deny.get(x.id)} onOpen={() => nav.openItem(x)} onLong={openLong(x)} />
                  </View>
                ))}
              </View>
            ))}
          </ScrollView>
          <T style={{ fontSize: 11.5, color: c.sub, textAlign: 'center' }}>列は横に送る／札を長押しで状態を変える（列が移る）／押すと中身</T>
        </> : null}
        {view === 'cal' ? <>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Pressable onPress={() => setYm(y => shiftMonth(y, -1))} accessibilityRole="button" accessibilityLabel="前の月" hitSlop={8}><T style={{ fontSize: 18, color: c.accent }}>‹</T></Pressable>
            <T weight="bold">{`${ym.y} 年 ${ym.m} 月`}</T>
            <Pressable onPress={() => setYm(y => shiftMonth(y, 1))} accessibilityRole="button" accessibilityLabel="次の月" hitSlop={8}><T style={{ fontSize: 18, color: c.accent }}>›</T></Pressable>
          </View>
          <View style={{ flexDirection: 'row' }}>{['日', '月', '火', '水', '木', '金', '土'].map(w => <T key={w} style={{ flex: 1, textAlign: 'center', fontSize: 11, color: c.sub }}>{w}</T>)}</View>
          {monthGrid(ym).map((week, wi) => (
            <View key={wi} style={{ flexDirection: 'row', gap: 2 }}>
              {week.map((d, di) => {
                if (!d) return <View key={di} style={{ flex: 1 }} />;
                const es = dayEntries(items, d);
                const dots = dayDots(es, today, d);
                const sel = d === day;
                return (
                  <Pressable key={d} onPress={() => setDay(d)} accessibilityRole="button" accessibilityLabel={`${dateLabel(d)}${es.length ? ` ${es.length} 件` : ''}`}
                    style={{ flex: 1, minHeight: 46, borderRadius: 8, borderWidth: sel ? 2 : 1, borderColor: sel ? c.accent : d === today ? c.accent + '80' : c.line, backgroundColor: c.card, alignItems: 'center', paddingTop: 2 }}>
                    <T weight={d === today ? 'bold' : 'ui'} style={{ fontSize: 12 }}>{String(Number(d.slice(8)))}</T>
                    <View style={{ flexDirection: 'row', gap: 2 }}>{dots.map((k, i) => <View key={i} style={{ width: 5, height: 5, borderRadius: k === 'e' ? 1 : 3, backgroundColor: k === 'e' ? c.ink : k === 'l' ? c.urgent : k === 't' ? c.accent : k === 'd' ? c.ok : c.sub }} />)}</View>
                    {es.length >= 2 ? <T style={{ fontSize: 9, color: dots.includes('l') ? c.urgent : c.sub }}>{`${es.length} 件`}</T> : dots.includes('l') ? <T style={{ fontSize: 9, color: c.urgent }}>遅れ</T> : null}
                  </Pressable>
                );
              })}
            </View>
          ))}
          <T style={{ fontSize: 10.5, color: c.sub }}>■ 予定・● 今日が期日（青）・遅れ（赤・字でも出す）・完了（緑）・これから（灰）</T>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <Head title={`${dateLabel(day)}${day === today ? '・今日' : ''}`} n={dayEntries(items, day).length} />
            <View style={{ flex: 1 }} />
            <FChip label="期日なし" n={undated(items).length} on={showUndated} onPress={() => setShowUndated(s => !s)} />
          </View>
          {(showUndated ? undated(items).map(item => ({ item, startsAt: undefined as string | undefined, endsAt: null as string | null })) : dayEntries(items, day)).map((e, i) => (
            <ItemRow key={`${e.item.id}:${i}`} x={{ ...e.item, ...(e.startsAt ? { startsAt: e.startsAt, endsAt: e.endsAt ?? null } : {}) }} today={today} labels={labels} compact crumb={nameOf(e.item.projectId)} deny={deny.get(e.item.id)} onOpen={() => nav.openItem(e.item)} onLong={openLong(e.item)} />
          ))}
          <T style={{ fontSize: 11.5, color: c.sub, textAlign: 'center' }}>日を押すと、その日の予定（時刻の順）とタスク／日をまたいで動かす代わりに、長押しか中身で期日を変える</T>
        </> : null}
      </ScrollView>
      <Foot onAdd={canAdd ? () => onAdd(projectId === 'all' ? null : projectId) : undefined} onTalk={() => nav.talk(project ? draftFor(project.name) : '予定とタスクについて: ')} />
      <QuickSheet x={quick} today={today} onSend={onSend} onOpen={() => quick && nav.openItem(quick)} onClose={() => setQuick(null)} />
      <Sheet visible={filterOpen} onClose={() => setFilterOpen(false)}>
        <T weight="bold" style={{ fontSize: 15 }}>絞り込み</T>
        <T style={{ fontSize: 12, color: c.sub }}>状態</T>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {([...(['todo', 'doing', 'waiting', 'done', 'cancelled'] as Status[]).map(s => [s, STATUS_LABEL[s]]), ['event', '予定']] as [string, string][]).map(([k, l]) => <FChip key={k} label={l} on={filter.st.includes(k)} onPress={() => setFilter(f => ({ ...f, st: f.st.includes(k) ? f.st.filter(x => x !== k) : [...f.st, k] }))} />)}
        </View>
        {people.length ? <T style={{ fontSize: 12, color: c.sub }}>担当</T> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {[...people.map(p => [p.userId, p.name ?? p.userId]), ['-', '担当なし']].map(([k, l]) => <FChip key={k} label={l} on={filter.who.includes(k)} onPress={() => setFilter(f => ({ ...f, who: f.who.includes(k) ? f.who.filter(x => x !== k) : [...f.who, k] }))} />)}
        </View>
        {labels.size ? <T style={{ fontSize: 12, color: c.sub }}>ラベル</T> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {[...labels.values()].map(l => <FChip key={l.id} label={l.ownerName && projectId === 'all' ? `${l.name}（${l.ownerName}）` : l.name} on={filter.lab.includes(l.id)} onPress={() => setFilter(f => ({ ...f, lab: f.lab.includes(l.id) ? f.lab.filter(x => x !== l.id) : [...f.lab, l.id] }))} />)}
        </View>
        <Btn label="外す" onPress={() => setFilter(noFilter())} />
        <Btn label="閉じる" variant="primary" onPress={() => setFilterOpen(false)} />
      </Sheet>
    </View>
  );
}

// ---- ⑦ 中身 ----
export function TasksItem({ desk,tasks, nav, item, onSend, other, onOther }: { desk?:DeskProps; tasks: Tasks; nav: TasksNav; item: TItem; onSend: (a: SendInput) => void; other: boolean; onOther: (v: boolean) => void }) {
  const c = useColors();
  const m = tasks.main;
  const [pick, setPick] = useState<'status' | 'due' | 'assignee' | 'priority' | 'labels' | null>(null);
  const [comment, setComment] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => { if (!tasks.docs[item.projectId]) tasks.loadProject(item.projectId, m?.projects.find(p => p.id === item.projectId)?.docId); }, [item.projectId]);
  const doc = tasks.docs[item.projectId];
  const fresh = doc?.items.find(i => i.id === item.id) ?? item;
  const x = overlay([fresh], tasks.pending)[0] as Shown;
  const today = m?.today.date || jstDate(Date.now());
  const project = m?.projects.find(p => p.id === x.projectId);
  const labels = new Map((doc?.labels ?? []).map(l => [l.id, l]));
  const kids = (doc?.items ?? []).filter(i => i.parentId === x.id && !i.archived).sort((a, b) => a.sortKey - b.sortKey);
  const crumb = [project?.name ?? '', ...(doc ? ancestorsOf(doc.items, x) : [])].filter(Boolean).join(' › ');
  const deny = denyOf(tasks.denied).get(x.id);
  const patch = (input: Record<string, unknown>, p: Partial<TItem>) => { setPick(null); onSend({ actionId: 'patch', itemId: x.id, input, patch: p, rowVersion: x.updatedAt }); };
  const pull = async () => { setRefreshing(true); await tasks.reload([x.projectId]); setRefreshing(false); };
  const d = x.detail;
  const kv = (k: string, v: ReactNode, change?: () => void) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28 }}>
      <T style={{ width: 64, fontSize: 12, color: c.sub }}>{k}</T>
      <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>{v}</View>
      {change ? <Btn small label="変える" onPress={change} /> : null}
    </View>
  );
  const txt = (s: string) => <T style={{ fontSize: 13 }}>{s}</T>;
  const sendComment = async () => { const body = comment.trim(); if (!body) return; onSend({ actionId: 'comment', itemId: x.id, input: { body } }); setComment(''); };
  return (
    <View style={{ flex: 1 }}>
      <ScrollView automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 16, gap: 8 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} />}>
        {x.kind==='task'?<>
          <T style={{color:c.sub}}>{crumb}</T>
          <T weight="heavy" style={{fontSize:22,lineHeight:32}}>{x.title}</T>
          <View style={{flexDirection:'row',alignItems:'center',gap:9}}><StatusTag x={x}/><T style={{color:c.sub}}>{dueText(x,today)?.text}</T></View>
          {x.parentId&&doc?.items.find(a=>a.id===x.parentId)?<Btn label="親タスクへ戻る" onPress={()=>nav.openItem(doc.items.find(a=>a.id===x.parentId)!)}/>:null}
          {kids.length?<Card>
            <Head title="子タスク" n={kids.length}/><ProgressLine p={x.progress}/>
            {kids.map((kid,j)=><Pressable key={kid.id} accessibilityRole="button" onPress={()=>nav.openItem(kid)} style={{flexDirection:'row',alignItems:'center',gap:12,paddingVertical:10}}>
            <View style={{width:25,alignItems:'center'}}>{j<kids.length-1?<View style={{position:'absolute',top:24,height:44,width:1,backgroundColor:c.line}}/>:null}
            <T style={{fontSize:20,lineHeight:26,color:kid.status==='done'?c.ok:c.accent}}>{kid.status==='done'?'✓':kid.status==='doing'?'◉':'○'}</T></View>
            <View style={{flex:1}}><T weight="bold">{kid.title}</T>
            <T style={{fontSize:12,color:c.sub}}>{[kid.handoff?.state==='claimed'?'依頼手続き中':kid.handoff?.state==='open'?(kid.handoff.agentName||'担当')+'に依頼中':kid.assigneeUserId&&kid.assigneeUserId===m?.me.userId?'自分':kid.assigneeName||'担当未定',kid.status?STATUS_LABEL[kid.status]:eventWhen(kid),dueText(kid,today)?.text].filter(Boolean).join('　·　')}</T></View><T>›</T></Pressable>)}
          </Card>:null}
          {desk?<Reports key={desk.bindingId+item.id} desk={desk} item={x} talk={nav.talk} finish={()=>patch({status:'done'},{status:'done'})}/>:null}
          <Btn label="このタスクを秘書に相談する" onPress={()=>nav.talk(draftFor(x.title,'相談したい'))}/>
          <Btn small label="子・孫に分ける: 秘書に話す ›" onPress={()=>nav.talk(draftFor(x.title,'子に分けて'))}/>
        </>:null}
        <Card border={deny ? c.urgent : undefined}>
          {x.kind==='event'?<T style={{ fontSize: 11.5, color: c.sub }}>{crumb}</T>:null}
          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <T weight="heavy" style={{ fontSize: 16 }}>{x.kind==='event'?x.title:'詳細と編集'}</T>
            {x.kind === 'event' ? <StatusTag x={x} /> : null}
            {x.sent ? <T style={{ fontSize: 11, color: c.accent }}>送りました</T> : null}
          </View>
          {x.kind === 'task' ? <>
            {kv('状態', <><StatusTag x={x} />{x.handoff && (x.handoff.state === 'open' || x.handoff.state === 'claimed') ? <T style={{ fontSize: 11.5, color: c.sns }}>{x.handoff.state === 'claimed' ? '依頼手続き中' : '担当に依頼中'}</T> : null}</>, x.can.status ? () => setPick('status') : undefined)}
            {kv('期日', txt(x.dueDate ? `${dateLabel(x.dueDate)}${x.dueTime ? ` ${x.dueTime}` : ''}` : 'なし'), x.can.edit ? () => setPick('due') : undefined)}
            {x.startDate ? kv('開始日', txt(dateLabel(x.startDate))) : null}
            {kv('担当', txt(x.assigneeName ?? (x.handoff?.agentName ? `${x.handoff.agentName}（AI）` : 'なし')), x.can.assign ? () => setPick('assignee') : undefined)}
            {kv('優先度', txt(PRIORITY_LABEL[x.priority ?? 'medium']), x.can.edit ? () => setPick('priority') : undefined)}
          </> : <>
            {kv('日時', txt(eventWhen(x, true)), x.can.edit ? () => setPick('due') : undefined)}
            {x.location ? kv('場所', txt(x.location)) : null}
          </>}
          {kv('ラベル', x.labelIds.length ? x.labelIds.map(id => labels.get(id)).filter((l): l is Label => !!l).map(l => <LabelTag key={l.id} name={l.name} color={l.color} />) : txt('なし'), x.can.labels && (doc?.toggleLabelIds.length ?? 0) > 0 ? () => setPick('labels') : undefined)}
          {kv('繰り返し', txt(recurText(x.recur)))}
          {x.reminder ? kv('お知らせ', txt(x.reminder.minutesBefore != null ? `始まりの ${x.reminder.minutesBefore} 分前` : x.reminder.remindAt ? `${timeLabel(x.reminder.remindAt)} に知らせる` : 'あり')) : null}
          <T style={{ fontSize: 11.5, color: c.sub }}>開始日・繰り返し・お知らせ を変える時は、下の「秘書に話す」で。</T>
          {(d?.note || x.note) ? <T style={{ fontSize: 12.5, color: c.sub }} selectable>{`メモ: ${d?.note || x.note}`}</T> : null}
          {deny ? <T style={{ fontSize: 12, color: c.urgent }}>{deny}</T> : null}
          {x.kind === 'event' && x.can.archive && !x.cancelled ? <Btn small label="取りやめにする" onPress={() => patch({ status: 'cancelled' }, { cancelled: true })} style={{ alignSelf: 'flex-start' }} /> : null}
        </Card>
        <Card>
          <Head title="コメント" n={d?.comments.length} />
          {d ? d.comments.map((cm, i) => <View key={i} style={{ gap: 1 }}><T style={{ fontSize: 11, color: c.sub }}>{`${cm.via === 'secretary' ? `秘書（${cm.by ?? ''}）` : cm.by ?? ''}・${timeLabel(cm.at)}`}</T><T style={{ fontSize: 13 }} selectable>{cm.body}</T></View>)
            : <T style={{ fontSize: 12, color: c.sub }}>{doc?.detailTrimmed ? 'このプロジェクトは大きいので、コメントは最近動いた物だけ載せています。PC で読めます' : 'コメントは最近動いた物だけ載せています。PC で読めます'}</T>}
          {x.can.comment ? (
            <View style={{ flexDirection: 'row', gap: 6, alignItems: 'flex-end', borderTopWidth: 1, borderTopColor: c.line, paddingTop: 6 }}>
              <TextInput value={comment} onChangeText={setComment} multiline maxLength={10000} placeholder="コメントを書く" placeholderTextColor={c.sub} accessibilityLabel="コメントを書く"
                style={{ flex: 1, maxHeight: 100, borderWidth: 1, borderColor: c.line, borderRadius: 16, paddingHorizontal: 10, paddingVertical: 6, color: c.ink, fontSize: 13 }} />
              <Pressable onPress={sendComment} disabled={!comment.trim()} accessibilityRole="button" accessibilityLabel="送る"
                style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center', opacity: comment.trim() ? 1 : 0.45 }}>
                <T weight="bold" style={{ color: c.accentInk }}>↑</T>
              </Pressable>
            </View>
          ) : null}
        </Card>
        {d?.files.length ? (
          <Card>
            <Head title="添付" n={d.files.length} />
            {d.files.map((f, i) => <View key={i} style={{ flexDirection: 'row', justifyContent: 'space-between' }}><T style={{ fontSize: 13, flex: 1 }}>{f.name}</T><T style={{ fontSize: 11.5, color: c.sub }}>{f.kind === 'url' ? 'リンク' : sizeText(f.size)}</T></View>)}
            <T style={{ fontSize: 11.5, color: c.sub }}>iPhone では名前と大きさだけ。中身を開く・足す は PC で。</T>
          </Card>
        ) : null}
        {d?.history.length ? (
          <Card>
            <Head title="履歴" />
            {d.history.map((h, i) => <View key={i} style={{ gap: 1 }}><T style={{ fontSize: 11, color: c.sub }}>{timeLabel(h.at)}</T><T style={{ fontSize: 12.5 }}>{historyLine(h)}</T></View>)}
          </Card>
        ) : null}
        <Opt label="ほかの操作" note="取りやめ・分ける・移す・公開 など ›" selected={false} onPress={() => onOther(true)} />
      </ScrollView>
      <Foot onTalk={() => nav.talk(draftFor(x.title))} />
      <T style={{ fontSize: 11, color: c.sub, textAlign: 'center', paddingBottom: 4, backgroundColor: c.card }}>{`押すと「${x.title} について: 」の下書きが入った秘書の会話が開く`}</T>
      <PickSheet which={pick} x={x} doc={doc} today={today} onClose={() => setPick(null)} onPatch={patch} />
      <OtherSheet visible={other} x={x} onClose={() => onOther(false)} onPatch={patch} onTalk={what => { onOther(false); nav.talk(draftFor(x.title, what)); }} />
    </View>
  );
}
function ancestorsOf(items: TItem[], x: TItem): string[] {
  const byId = new Map(items.map(i => [i.id, i]));
  const out: string[] = []; const seen = new Set<string>();
  let cur = x.parentId ? byId.get(x.parentId) : undefined;
  while (cur && !seen.has(cur.id)) { seen.add(cur.id); out.unshift(cur.title); cur = cur.parentId ? byId.get(cur.parentId) : undefined; }
  return out;
}
function PickSheet({ which, x, doc, today, onClose, onPatch }: { which: 'status' | 'due' | 'assignee' | 'priority' | 'labels' | null; x: TItem; doc?: ProjectDoc; today: string; onClose: () => void; onPatch: (input: Record<string, unknown>, p: Partial<TItem>) => void }) {
  const c = useColors();
  const [sel, setSel] = useState<string[]>(x.labelIds);
  useEffect(() => { setSel(x.labelIds); }, [which, x.id]);
  return (
    <Sheet visible={!!which} onClose={onClose}>
      <T weight="bold" style={{ fontSize: 15 }}>{x.title}</T>
      {which === 'status' ? statusChoices(x).map(o => <Opt key={o.key} label={o.label} note={o.current ? '今' : o.note} selected={o.current} onPress={() => (o.current ? onClose() : onPatch({ status: o.key }, { status: o.key }))} />) : null}
      {which === 'due' && x.kind === 'task' ? <DueChips today={today} onPick={d => onPatch({ dueDate: d }, { dueDate: d })} /> : null}
      {which === 'due' && x.kind === 'event' ? <DueChips today={today} noNone onPick={d => { const m = d ? shiftEvent(x, d) : null; if (m) onPatch(m, m); }} /> : null}
      {which === 'assignee' ? <>
        <T style={{ fontSize: 12, color: c.sub }}>担当にできるのは、このプロジェクトが見える人だけ（見えない人は、持ち主が公開してから。秘書に話すでも頼める）</T>
        {(doc?.people ?? []).map(p => <Opt key={p.userId} label={p.name ?? p.userId} selected={x.assigneeUserId === p.userId} onPress={() => onPatch({ assigneeUserId: p.userId }, { assigneeUserId: p.userId, assigneeName: p.name })} />)}
        <Opt label="担当なし" selected={!x.assigneeUserId} onPress={() => onPatch({ assigneeUserId: null }, { assigneeUserId: null, assigneeName: null })} />
      </> : null}
      {which === 'priority' ? (['high', 'medium', 'low'] as const).map(p => <Opt key={p} label={PRIORITY_LABEL[p]} selected={x.priority === p} onPress={() => onPatch({ priority: p }, { priority: p })} />) : null}
      {which === 'labels' ? <>
        <T style={{ fontSize: 12, color: c.sub }}>持ち主のラベルの集まりから付け外しする（作る・名前と色を変える は PC で）</T>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {(doc?.labels ?? []).filter(l => doc?.toggleLabelIds.includes(l.id) || x.labelIds.includes(l.id)).map(l => <FChip key={l.id} label={l.name} on={sel.includes(l.id)} onPress={() => setSel(s => (s.includes(l.id) ? s.filter(v => v !== l.id) : [...s, l.id]))} />)}
        </View>
        <Btn label="これにする" variant="primary" onPress={() => onPatch({ labelIds: sel }, { labelIds: sel })} />
      </> : null}
      <Btn label="閉じる" onPress={onClose} />
    </Sheet>
  );
}
// ⑩ ほかの操作（iPhone でできる・秘書に話す・PC で）
function OtherSheet({ visible, x, onClose, onPatch, onTalk }: { visible: boolean; x: TItem; onClose: () => void; onPatch: (input: Record<string, unknown>, p: Partial<TItem>) => void; onTalk: (what: string) => void }) {
  const c = useColors();
  const via = (label: string, what: string) => <Opt key={label} label={label} note="秘書に話す ›" selected={false} onPress={() => onTalk(what)} />;
  const pc = (label: string) => <Opt key={label} label={label} note="PC で" selected={false} disabled onPress={() => undefined} />;
  return (
    <Sheet visible={visible} onClose={onClose}>
      <T weight="bold" style={{ fontSize: 15 }}>ほかの操作</T>
      <ScrollView automaticallyAdjustKeyboardInsets style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 6 }}>
        <T style={{ fontSize: 12, color: c.sub }}>ここでできる</T>
        {x.can.archive && x.kind === 'task' && x.status !== 'cancelled' ? <Opt label="取りやめにする" note="完了率の分母から外れる" selected={false} onPress={() => { onClose(); onPatch({ status: 'cancelled' }, { status: 'cancelled' }); }} /> : null}
        {x.can.archive ? <Opt label="しまう" note="「しまった物」から戻せる" selected={false} onPress={() => { onClose(); onPatch({ archived: true }, { archived: true }); }} /> : <T style={{ fontSize: 12, color: c.sub }}>見るだけのため、ここでできる操作はありません</T>}
        <T style={{ fontSize: 12, color: c.sub }}>秘書に話す（iPhone の中で済む）</T>
        {via('子・孫に分ける・まとめて登録', '子に分けて')}
        {via('繰り返し・お知らせ・開始日', '繰り返し・お知らせ・開始日を変えて')}
        {via('複製・ひな形・別のプロジェクトへ移す・親の付け替え', '移して')}
        {via('まとめて選んで変える・取り消し', 'まとめて変えて')}
        {via('公開の相手を足す・やめる・AI の担当に渡す', 'AI の担当に渡して')}
        <T style={{ fontSize: 12, color: c.sub }}>PC で（iPhone には無い）</T>
        {pc('添付の中身を開く・足す')}{pc('書き出し・印刷')}{pc('手での並び順')}{pc('ラベルを作る・名前と色を変える')}
      </ScrollView>
      <Btn label="閉じる" onPress={onClose} />
    </Sheet>
  );
}

// ⑧ 足す（小さな入力）。タスクは 題・プロジェクト・期日、予定は 題・プロジェクト・日時
export function AddSheet({ visible, main, projectId, onClose, onSend, onTalk }: { visible: boolean; main: MainDoc | null; projectId: string | null; onClose: () => void; onSend: (a: SendInput) => void; onTalk: (draft: string) => void }) {
  const c = useColors();
  const today = main?.today.date || jstDate(Date.now());
  const [kind, setKind] = useState<'task' | 'event'>('task');
  const [title, setTitle] = useState('');
  const [pid, setPid] = useState<string | null>(projectId);
  const [due, setDue] = useState<string | null>(null);
  const [date, setDate] = useState(today);
  const [start, setStart] = useState('10:00');
  const [len, setLen] = useState<number | 'all'>(60);
  useEffect(() => { if (visible) { setTitle(''); setPid(projectId); setDue(null); setDate(today); setKind('task'); } }, [visible]);
  const writable = (main?.projects ?? []).filter(p => p.role !== 'view');
  const send = () => {
    const t = title.trim();
    if (!t) return;
    const base: Record<string, unknown> = { kind, title: t, ...(pid ? { projectId: pid } : {}) };
    if (kind === 'task') { if (due) base.dueDate = due; }
    else if (len === 'all') { base.startsAt = jstIso(date, '00:00'); base.allDay = true; }
    else { base.startsAt = jstIso(date, start); base.endsAt = new Date(Date.parse(jstIso(date, start)) + len * 60000).toISOString(); }
    onClose();
    onSend({ actionId: 'create', input: base });
  };
  const hours = ['08:00', '09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00'];
  return (
    <Sheet visible={visible} onClose={onClose}>
      <T weight="bold" style={{ fontSize: 15 }}>{kind === 'task' ? 'タスクを足す' : '予定を足す'}</T>
      <Seg items={[['task', 'タスク'], ['event', '予定']]} value={kind} onPick={v => setKind(v as 'task' | 'event')} />
      <T style={{ fontSize: 12, color: c.sub }}>題</T>
      <TextInput value={title} onChangeText={setTitle} maxLength={500} placeholder="題" placeholderTextColor={c.sub} accessibilityLabel="題"
        style={{ borderWidth: 1, borderColor: c.line, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, color: c.ink, fontSize: 14 }} />
      <T style={{ fontSize: 12, color: c.sub }}>プロジェクト（決めなければ「受け皿」に入る。見るだけの物は選べない）</T>
      <ScrollView automaticallyAdjustKeyboardInsets horizontal contentContainerStyle={{ gap: 6 }}>
        <FChip label="受け皿（決めない）" on={!pid} onPress={() => setPid(null)} />
        {writable.filter(p => !p.isInbox).map(p => <FChip key={p.id} label={p.name} on={pid === p.id} onPress={() => setPid(p.id)} />)}
      </ScrollView>
      {kind === 'task' ? <>
        <T style={{ fontSize: 12, color: c.sub }}>{`期日（${due ? dateLabel(due) : 'なし'}）`}</T>
        <DueChips today={today} onPick={setDue} />
      </> : <>
        <T style={{ fontSize: 12, color: c.sub }}>{`日時（${dateLabel(date)}${len === 'all' ? '・終日' : ` ${start}〜`}）`}</T>
        <DueChips today={today} noNone onPick={d => d && setDate(d)} />
        <ScrollView automaticallyAdjustKeyboardInsets horizontal contentContainerStyle={{ gap: 6 }}>{hours.map(h => <FChip key={h} label={h} on={start === h && len !== 'all'} onPress={() => { setStart(h); if (len === 'all') setLen(60); }} />)}</ScrollView>
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
          {([30, 60, 120] as const).map(n => <FChip key={n} label={`${n < 60 ? `${n} 分` : `${n / 60} 時間`}`} on={len === n} onPress={() => setLen(n)} />)}
          <FChip label="終日" on={len === 'all'} onPress={() => setLen('all')} />
        </View>
      </>}
      <Btn label="足す" variant="primary" disabled={!title.trim()} onPress={send} />
      <Btn label="くわしくは秘書に話す" onPress={() => { onClose(); onTalk(title.trim() ? `「${title.trim()}」を登録して: ` : '登録して: '); }} />
      <T style={{ fontSize: 11, color: c.sub }}>担当・優先度・ラベル は足した後に中身で／子に分ける・繰り返し・お知らせ・場所 は秘書に話す</T>
      <Btn label="やめる" onPress={onClose} />
    </Sheet>
  );
}

// しまった物（戻す）
export function TasksArchived({ tasks, onSend }: { tasks: Tasks; onSend: (a: SendInput) => void }) {
  const c = useColors();
  const m = tasks.main;
  if (!m) return null;
  const name = new Map(m.projects.map(p => [p.id, p.name]));
  return (
    <ScrollView automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 16, gap: 8 }}>
      {!m.archived.items.length ? <T style={{ color: c.sub, textAlign: 'center', padding: 16 }}>しまった物はありません</T> : null}
      {m.archived.items.map(a => (
        <Card key={a.id}>
          <T weight="bold">{a.title}</T>
          <T style={{ fontSize: 11.5, color: c.sub }}>{`${a.kind === 'event' ? '予定' : 'タスク'}・${name.get(a.projectId) ?? ''}`}</T>
          {a.canRestore ? <Btn small label="戻す" onPress={() => onSend({ actionId: 'patch', itemId: a.id, input: { archived: false } })} style={{ alignSelf: 'flex-start' }} /> : <T style={{ fontSize: 11.5, color: c.sub }}>見るだけのため戻せません</T>}
        </Card>
      ))}
    </ScrollView>
  );
}
