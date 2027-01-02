import {Assignments} from './Assignments';
import {TaskBoard} from './TaskBoard';
import {activeTasks} from '../tasks/receipt';
import {readable} from '../card';
import {useReceipts} from '../tasks/ReceiptContext';
import {ConversationArea} from './ConversationArea';
import {Seg} from './Seg';
export {Seg} from './Seg';
// 予定とタスク（mock docs/mocks/tasks-app.html の ①③④⑤⑥⑦⑧⑩⑪・仕様 2 の 46〜50）。
// アプリの自前の画面として作る（仕様 6: 階層の木・完了率の棒・月のカレンダー・入力・「送りました」は、plugin の画面の宣言の部品では足りない）。
// 中身は plugin が結びつけ（人）ごとに置いた文書（useTasks）。押せるボタンは plugin が数えた can（仕様 24 の表）で出し分け、守りは plugin の側。
import { CaseFlow, CaseSummary } from './CaseFlow';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, TextInput, View } from 'react-native';
import { useColors, type Colors } from '../theme';
import { Btn, Opt, Sheet, T } from '../ui';
import { FChip } from './Board';
import {
  PRIORITY_LABEL, STATUS_LABEL, addDays, countsLine, dateLabel, dayDots, dayEntries, draftFor, dueChoices, dueText, eventWhen, historyLine, jstDate, jstIso,
  personalItems, caseItems, withPersonalPlan, lockedStep, parentPending, leafText, monthGrid, monthOf, commentRows, overlay, parentDoneText, parentPath, progressText, projectGroups, recurText, shareText, shiftEvent, shiftMonth,
  sizeText, statusChoices, timeLabel, todaySections, todaySummary, treeRows, undated,
  type Denied, type Label, type MainDoc, type ProjectDoc, type Status, type TItem, type TProject,
} from '../tasks/logic';
import type { SendInput, Tasks } from '../tasks/useTasks';

export type TasksNav = {
  taskTalk:(item:TItem,visible:boolean,show:()=>void)=>ReactNode;
  decision:(id:string,steps:ReactNode,title:string)=>ReactNode;
  hasCard:(id:string)=>boolean;
  openCard:(id:string)=>void;
  openIssue:(id:string)=>void;
  openThread:(id:string)=>void;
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
export function ItemRow({ x, today, labels, crumb, deny, onOpen, onLong, compact, flat, locked }: {
  x: Shown; today: string; labels?: Map<string, Label>; crumb?: string; deny?: string; onOpen: () => void; onLong?: () => void; compact?: boolean; flat?:boolean; locked?:boolean;
}) {
  const c = useColors();
  const state=useReceipts().read(x);
  const due = dueText(x, today);
  const fin = x.kind === 'task' && x.status === 'done';
  const off = (x.kind === 'task' && x.status === 'cancelled') || (x.kind === 'event' && x.cancelled);
  const when = x.kind === 'event' ? eventWhen(x, !compact && !!x.startsAt && jstDate(Date.parse(x.startsAt)) !== today) : '';
  return (
    <Pressable disabled={locked} accessibilityState={{disabled:locked}} onPress={onOpen} onLongPress={onLong} delayLongPress={450} accessibilityRole="button" accessibilityLabel={`${readable(x.title)}${x.kind === 'event' ? '（予定）' : ''}`}
      style={({ pressed }) => ({ backgroundColor: c.card, borderWidth: 1, borderColor: deny ? c.urgent : c.line, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, gap: 3, ...(flat?{backgroundColor:c.screen,borderRadius:0,borderWidth:0,borderBottomWidth:1,paddingHorizontal:0,paddingVertical:13,gap:6}:{}), opacity: pressed ? 0.7 : fin || off ? 0.6 : 1 })}>
      <T weight="bold" style={{ fontSize: flat?16:13.5, lineHeight: flat?24:19, textDecorationLine: off ? 'line-through' : 'none' }}>{readable(x.title)}</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 2, alignItems: 'center' }}>
        {locked?<T style={{color:c.sub}}>前の工程待ち</T>:state?<T style={{color:state.failed?c.urgent:c.accent,fontSize:13}}>{state.title}</T>:<StatusTag x={x} />}
        {x.sent ? <T style={{ fontSize: 11, color: c.accent }}>送りました</T> : null}
        {when ? <T style={{ fontSize: 11.5, color: c.sns }}>{when}</T> : null}
        {x.kind === 'event' && x.location ? <T style={{ fontSize: 11.5, color: c.sub }}>{x.location}</T> : null}
        {due ? <T style={{ fontSize: 11.5, color: due.tone === 'late' ? c.urgent : due.tone === 'today' ? c.accent : c.sub }}>{due.text}</T> : null}
        {!flat && x.assigneeName ? <T style={{ fontSize: 11.5, color: c.sub }}>{x.assigneeName}</T> : null}
        {x.kind === 'task' && x.priority === 'high' ? <T style={{ fontSize: 11.5, color: c.warn }}>優先 高</T> : null}
        {x.handoff && (x.handoff.state === 'open' || x.handoff.state === 'claimed') ? <T style={{ fontSize: 11.5, color: c.sns }}>{x.handoff.state === 'claimed' ? '依頼手続き中' : '担当に依頼中'}</T> : null}
        {off && x.kind === 'task' ? <T style={{ fontSize: 11, color: c.sub }}>完了率に数えない</T> : null}
      </View>
      {flat && x.progress?.total?<T style={{fontSize:13,color:c.sub}}>子タスク　{x.progress.done} / {x.progress.total} 完了</T>:<ProgressLine p={x.progress} />}
      {!flat && (x.labelIds.length || crumb) ? (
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
      <T weight="bold" style={{ fontSize: 15 }}>{readable(x.title)}</T>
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
import {DayList, workStatus} from './Work';
import {references,parentOf} from '../chat/desk';

function Reports({desk,item,talk,finish}:{desk:DeskProps;item:TItem;talk:TasksNav['talk'];finish:()=>void}){
  const [entry,show]=useState<Entry|null>(null)
  const data=useMaterials(desk,true)
  const reports=references(data.history).filter(m=>parentOf(m,[item]))
  return <>{data.notice.includes("読めません")?<><T>{data.notice}</T><Btn small label="資料を読み直す" onPress={data.retry}/></>:null}{reports.map(m=><Preview key={m.id} m={m} open={()=>show({mode:'doc',msg:m})}/>)}
  <Materials desk={desk} entry={entry} show={show} messages={[]} {...data} request="" draft={talk} current={item} finish={finish}/></>
}
export type TaskView = 'today' | 'projects' | 'list' | 'cal' | 'kanban';
export function TasksHome({ desk,tasks, nav, seg, onSeg, onAdd, onSend, menu, closeMenu }: {
  menu:boolean; closeMenu:()=>void;
  desk?:DeskProps;tasks: Tasks; nav: TasksNav; seg: TaskView; onSeg: (s: TaskView) => void; onAdd: () => void; onSend: (a: SendInput) => void;
}) {
  const c = useColors();
  const [refreshing, setRefreshing] = useState(false);
  const [quick, setQuick] = useState<TItem | null>(null);
  const [searching,setSearching]=useState(false);
  const [suggestions,setSuggestions]=useState(false);
  const [filter,search]=useState('');
  const [notNow, setNotNow] = useState<Set<string>>(new Set());
  const pull = async () => { setRefreshing(true); await tasks.reload(); setRefreshing(false); };
  const [advanced,setAdvanced]=useState(false);
  useEffect(()=>{
    if (!tasks.main?.assignments || advanced) return;
    const id=setInterval(()=>{void tasks.reload()},60000);
    return ()=>clearInterval(id);
  },[tasks.reload,advanced,!!tasks.main?.assignments]);
  const m = tasks.main;
  if (!m) return <Empty state={tasks.state} onRetry={() => tasks.reload()} refreshing={refreshing} onPull={pull} />;
  if (m.assignments && !advanced && !menu && seg!=='projects') return <Assignments toggle={tasks.toggle} display={tasks.display} board={m.assignments} refresh={pull} refreshing={refreshing} add={onAdd} advanced={()=>setAdvanced(true)}/>;
  const today = m.today.date || jstDate(Date.now());
  return (
    <View style={{ flex: 1 }}>
      <View style={{paddingHorizontal:16,paddingBottom:10}}>
        {m.assignments&&<Btn small label="担当タスクに戻る" onPress={()=>{onSeg('today');setAdvanced(false)}}/>}
        <Seg items={[['today','今日'],['list','タスク'],['cal','カレンダー'],['kanban','カンバン']]}
          value={seg} onPick={v=>onSeg(v as TaskView)}/>
      </View>
      {seg!=='today' && seg!=='projects' ?
        <TasksProject tasks={tasks} nav={nav} projectId="all" personal={seg} onAdd={onAdd} onSend={onSend}/> :
      <ScrollView key={seg} automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingHorizontal:21, paddingBottom:30, gap:9 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} />}>
        {seg === 'today' ? <>
          {searching?<View style={{flexDirection:'row',alignItems:'center',gap:8}}>
            <TextInput autoFocus accessibilityLabel="今日の予定とタスクを検索" value={filter} onChangeText={search} placeholderTextColor={c.sub} placeholder="今日の予定とタスクを検索" style={{flex:1,backgroundColor:c.chip,borderRadius:15,padding:12,color:c.ink,fontSize:16}}/>
            <Btn label="閉じる" onPress={()=>{search('');setSearching(false)}}/>
          </View>:null}
          <DayList m={m} tasks={tasks} nav={nav} filter={filter} add={onAdd} quick={setQuick}/>
          {m.today.askComplete.filter(a => !notNow.has(a.itemId)).map(a => (
            <Card key={a.itemId} border={c.ok}>
              <T style={{ fontSize: 13 }}>{`「${a.title}」は子が全部終わりました（完了 ${a.done} / ${a.total}）。完了にしますか。`}</T>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Btn small variant="primary" label="完了にする" onPress={() => onSend({ actionId: 'patch', itemId: a.itemId, input: { status: 'done' }, patch: { status: 'done' } })} />
                <Btn small label="まだ" onPress={() => setNotNow(s => new Set([...s, a.itemId]))} />
              </View>
            </Card>
          ))}
          {desk&&suggestions?<Suggestions desk={desk} draft={nav.talk}/>:null}
        </> : <ProjectList m={m} nav={nav} />}
      </ScrollView>}
      <Sheet visible={menu} onClose={closeMenu}>
        <T style={{fontSize:13,color:c.sub}}>人の予定と仕事。AI の担当が進める仕事は「会社」のタブの「会社のタスクボード」。</T>
        <Opt label={seg!=='projects'?'プロジェクト':'今日'} selected={false} onPress={()=>{closeMenu();setAdvanced(true);onSeg(seg!=='projects'?'projects':'today')}}/>
        <Opt label="今日の予定とタスクを検索" selected={false} onPress={()=>{closeMenu();setAdvanced(true);onSeg('today');setSearching(true)}}/>
        <Opt label="しまったもの" selected={false} onPress={()=>{closeMenu();nav.openArchived()}}/>
        {desk?<Opt label={suggestions?'提案を隠す':'秘書の提案を表示'} selected={false} onPress={()=>{closeMenu();setAdvanced(true);onSeg('today');setSuggestions(v=>!v)}}/>:null}
        <Opt label="秘書に話す" selected={false} onPress={()=>{closeMenu();nav.talk('予定とタスクについて: ')}}/>
        <Btn label="閉じる" onPress={closeMenu}/>
      </Sheet>
      {seg==='projects'?<Foot onAdd={onAdd} onTalk={()=>nav.talk('予定とタスクについて: ')}/>:null}
      <QuickSheet x={quick} today={today} onSend={onSend} onOpen={() => quick && nav.openItem(quick)} onClose={() => setQuick(null)} />
    </View>
  );
}
const denyOf = (d: Denied[]) => new Map(d.filter(x => !x.comment).map(x => [x.itemId, x.message]));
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
export function TasksProject({ tasks, nav, projectId, onAdd, onSend, personal }: { personal?:'list'|'kanban'|'cal'; tasks: Tasks; nav: TasksNav; projectId: string | 'all'; onAdd: (projectId: string | null) => void; onSend: (a: SendInput) => void }) {
  const {read}=useReceipts();
  const c = useColors();
  const m = tasks.main;
  const [dragging,setDragging]=useState(false);
  const [projectView, setView] = useState<'list' | 'kanban' | 'cal'>('list');
  const view = personal ?? projectView;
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
  const scoped = personal ? activeTasks(personalItems(all,m,view==='kanban'),read) : all;
  const plans = new Map(personalItems(all,m).filter(x=>x.work?.plan).map(x=>[x.id,x]));
  const tree = all.map(x=>withPersonalPlan(x,plans.get(x.id)));
  const boardTree=personal?scoped:tree;
  const matching=applyFilter(scoped,filter);
  const grouped=new Set(matching.filter(x=>plans.has(x.id)).map(x=>x.id));
  const visible=matching.filter(x=>view!=='kanban'||!x.parentId||!grouped.has(x.parentId));
  const items = overlay(visible.map(x=>withPersonalPlan(x,plans.get(x.id))), tasks.pending).filter(i=>!personal || view==='cal' || i.kind==='task');
  const deny = denyOf(tasks.denied);
  const nameOf = (pid: string) => m.projects.find(p => p.id === pid)?.name ?? '';
  const canAdd = projectId === 'all' ? true : !!project && project.role !== 'view';
  const nFilter = filter.st.length + filter.who.length + filter.lab.length;
  const openLong = (x: TItem) => (x.can.status || x.can.edit ? () => setQuick(x) : undefined);
  const events = items.filter(i => i.kind === 'event').length;
  // ツリーの並び・展開状態を保ち、同じ親の範囲だけを一つの枠にする。
  const rows=view==='list'?treeRows(items,closed):[];
  const families: (typeof rows)[]=[];
  for(const row of rows){
    if(row.depth===0)families.push([]);
    families[families.length-1].push(row);
  }
  return (
    <View style={{ flex: 1 }}>
      <ScrollView scrollEnabled={view!=='kanban'||!dragging} key={view} automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingHorizontal: personal?19:12, paddingBottom: 16, gap: 10 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} />}>
        {project ? <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: project.color || c.sub }} />
          <T style={{ fontSize: 11.5, color: c.sub }}>{project.ownerUserId === m.me.userId ? '予定とタスク › プロジェクト' : '予定とタスク › 公開された物'}</T>
          <T style={{ fontSize: 11.5, color: c.accent }}>{shareText(project, m.me.userId)}</T>
        </View> : null}
        {!personal?<Seg items={[['list', 'リスト'], ['kanban', 'カンバン'], ['cal', 'カレンダー']]} value={view} onPick={v => setView(v as typeof view)} />:null}
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <FChip label={nFilter ? `絞り込み ${nFilter} ▾` : '絞り込み ▾'} on={nFilter > 0} onPress={() => setFilterOpen(true)} />
          <T style={{fontSize:13,color:c.sub,flex:1}}>{`タスク ${items.length-events}${events?' ・ 予定 '+events:''}`}</T>
          {personal?<Btn small label="＋ 追加" onPress={()=>onAdd(null)}/>:null}
        </View>
        {project?.progress?.bar ? <Card><ProgressLine p={project.progress} /></Card> : null}
        {project && project.role === 'view' ? <T style={{ fontSize: 12, color: c.sub }}>見るだけ: 足す・題や期日の変更・しまう はできない。自分が担当のタスクだけ、状態の変更とコメントができる。</T> : null}
        {docs.some(d => d.trimmed) ? <T style={{ fontSize: 11.5, color: c.warn }}>大きいので、閉じていない物と直近 30 日の完了だけを載せています（完了率は全部で数えた物）</T> : null}
        {loading ? <T style={{ color: c.sub, textAlign: 'center', padding: 12 }}>読んでいます…</T> : null}
        {view === 'list' ? <>
          {!items.length&&!loading?<T style={{color:c.sub}}>表示できる項目はありません</T>:null}
          {families.map(family=><View key={family[0].item.id}
            style={personal?{paddingHorizontal:10,paddingVertical:4,borderWidth:1,borderColor:c.line,borderRadius:18,backgroundColor:c.card}:{gap:10}}>
          {family.map(r => (
            <View key={r.item.id} style={{ flexDirection: 'row', gap: 4, paddingLeft: Math.min(r.depth,4)*13 }}>
              <Pressable onPress={() => r.hasKids && setClosed(s => { const n = new Set(s); if (n.has(r.item.id)) n.delete(r.item.id); else n.add(r.item.id); return n; })} disabled={!r.hasKids}
                accessibilityRole="button" accessibilityLabel={r.hasKids ? `${readable(r.item.title)}の子を${r.open ? '閉じる' : '開く'}` : undefined} style={{ width: 25, minHeight:44, paddingTop: 13, alignItems: 'center' }}>
                <T style={{ fontSize: 18, color: r.hasKids ? c.sub : 'transparent' }}>{r.open ? '▾' : '▸'}</T>
              </Pressable>
              <View style={{ flex: 1 }}>{r.item.work?.plan && personal ?
                <CaseSummary root={r.item} items={scoped} open={nav.openItem} onLong={openLong(r.item)} inline/> :
                <ItemRow x={r.item} today={today} labels={labels} crumb={projectId === 'all' && r.depth === 0 ? nameOf(r.item.projectId) : undefined} deny={deny.get(r.item.id)} onOpen={() => nav.openItem(r.item)} onLong={openLong(r.item)} locked={lockedStep(r.item,tree)} flat={!!personal} />}</View>
            </View>
          ))}
          </View>)}
          <T style={{ fontSize: 11.5, color: c.sub, textAlign: 'center' }}>▾ で開く・閉じる／長押しで 状態・期日 を変える（担当・優先度・ラベルは中身で）／並べ替えは PC で</T>
        </> : null}
        {view === 'kanban' ? <TaskBoard items={items} tree={boardTree} onDrag={setDragging} onSend={onSend} quick={setQuick}
          renderCard={x=>x.work?.plan?
            <View style={{paddingHorizontal:12}}><CaseSummary root={x} items={boardTree} open={nav.openItem}/></View>:
            <View>
              {x.parentId?<T style={{fontSize:12,color:c.sub,padding:9}} numberOfLines={2}>{parentPath(scoped,x,nameOf(x.projectId))}</T>:null}
              <ItemRow x={x} today={today} labels={labels} compact deny={deny.get(x.id)} onOpen={()=>nav.openItem(x)}
                onLong={x.work?undefined:openLong(x)} locked={lockedStep(x,tree)||parentPending(x,tree)}/>
            </View>}/> : null}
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
                  <Pressable key={d} onPress={() => {setDay(d);setShowUndated(false)}} accessibilityRole="button" accessibilityLabel={`${dateLabel(d)}${es.length ? ` ${es.length} 件` : ''}`}
                    style={{ flex: 1, minHeight: 46, borderRadius: 8, borderWidth: sel ? 2 : 1, borderColor: sel ? c.accent : d === today ? c.accent + '80' : c.line, backgroundColor: c.card, alignItems: 'center', paddingTop: 2 }}>
                    <T weight={d === today ? 'bold' : 'ui'} style={{ fontSize: 12 }}>{String(Number(d.slice(8)))}</T>
                    <View style={{ flexDirection: 'row', gap: 2 }}>{dots.map((k, i) => <View key={i} style={{ width: 5, height: 5, borderRadius: k === 'e' ? 1 : 3, backgroundColor: k === 'e' ? c.ink : k === 'l' ? c.urgent : k === 't' ? c.accent : k === 'd' ? c.ok : c.sub }} />)}</View>
                    {es.length >= 2 ? <T style={{ fontSize: 9, color: dots.includes('l') ? c.urgent : c.sub }}>{`${es.length} 件`}</T> : dots.includes('l') ? <T style={{ fontSize: 9, color: c.urgent }}>遅れ</T> : null}
                  </Pressable>
                );
              })}
            </View>
          ))}
          <T style={{ fontSize: 13, color: c.sub }}>■ 予定　● タスクの期日</T>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <Head title={showUndated?'期日なし':dateLabel(day)+(day===today?'・今日':'')} n={showUndated?undated(items).length:dayEntries(items, day).length} />
            <View style={{ flex: 1 }} />
            <FChip label="期日なし" n={undated(items).length} on={showUndated} onPress={() => setShowUndated(s => !s)} />
          </View>
          {(showUndated ? undated(items).map(item => ({ item, startsAt: undefined as string | undefined, endsAt: null as string | null })) : dayEntries(items, day)).map((e, i) => (
            <ItemRow key={`${e.item.id}:${i}`} x={{ ...e.item, ...(e.startsAt ? { startsAt: e.startsAt, endsAt: e.endsAt ?? null } : {}) }} today={today} labels={labels} compact crumb={nameOf(e.item.projectId)} deny={deny.get(e.item.id)} onOpen={() => nav.openItem(e.item)} onLong={openLong(e.item)} locked={lockedStep(e.item,tree)} />
          ))}
          <T style={{ fontSize: 11.5, color: c.sub, textAlign: 'center' }}>日を押すと、その日の予定（時刻の順）とタスク／日をまたいで動かす代わりに、長押しか中身で期日を変える</T>
        </> : null}
      </ScrollView>
      {!personal?<Foot onAdd={canAdd ? () => onAdd(projectId === 'all' ? null : projectId) : undefined} onTalk={() => nav.talk(project ? draftFor(project.name) : '予定とタスクについて: ')} />:null}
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
export function TasksItem({ desk,tasks, nav, item, onSend, other, onOther, shared }: { shared?:boolean; desk?:DeskProps; tasks: Tasks; nav: TasksNav; item: TItem; onSend: (a: SendInput) => void; other: boolean; onOther: (v: boolean) => void }) {
  const c = useColors();
  const m = tasks.main;
  const [pick, setPick] = useState<'status' | 'due' | 'assignee' | 'priority' | 'labels' | null>(null);
  const [comment, setComment] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => { if (!tasks.docs[item.projectId]) tasks.loadProject(item.projectId, m?.projects.find(p => p.id === item.projectId)?.docId); }, [item.projectId,m]);
  const doc = tasks.docs[item.projectId];
  const fresh = doc?.items.find(i => i.id === item.id) ?? item;
  const x = overlay([fresh], tasks.pending)[0] as Shown;
  const receipts=useReceipts();
  const state=receipts.read(x);
  const today = m?.today.date || jstDate(Date.now());
  const project = m?.projects.find(p => p.id === x.projectId);
  const labels = new Map((doc?.labels ?? []).map(l => [l.id, l]));
  const personal=m?caseItems(m,doc?.items??[]):[];
  const plans=new Map(personal.filter(t=>t.work?.plan).map(t=>[t.id,t]));
  const tree=doc?.items.map(t=>withPersonalPlan(t,plans.get(t.id)))??personal;
  const family=shared?tree:personal;
  const parent=family.find(t=>t.id===x.parentId);
  const kids = family.filter(i => i.parentId === x.id && !i.archived).sort((a, b) => a.sortKey - b.sortKey);
  const crumb = [project?.name ?? '', ...(doc ? ancestorsOf(family, x) : [])].filter(Boolean).join(' › ');
  const deny = denyOf(tasks.denied).get(x.id);
  const patch = (input: Record<string, unknown>, p: Partial<TItem>) => { setPick(null); onSend({ actionId: 'patch', itemId: x.id, input, patch: p, rowVersion: x.updatedAt }); };
  const pull = async () => { setRefreshing(true); await tasks.reload([x.projectId]); setRefreshing(false); };
  const [pane,setPane]=useState('work');
  const [expandedCase,expandCase]=useState('');
  const activePlan=personal.find(t=>t.id===x.id)?.work?.plan;
  if(parentPending(x,tree)) return <View style={{gap:16,padding:22}}>
    <T>親タスクの進み具合を確認してから、この依頼を開けます。</T>
    <Btn label={refreshing?'読んでいます…':'読み直す'} disabled={refreshing} onPress={pull}/>
  </View>;
  if(lockedStep(x,tree)) return <T style={{padding:22}}>前の工程待ちです。</T>;
  if(m && activePlan && expandedCase!==x.id) {
    const items=personal;
    const current=personal.find(t=>t.id===x.id)!;
    return <CaseFlow root={{...current,detail:x.detail}} items={items} user={m.me.userId} nav={nav}
      refreshing={refreshing} pull={pull} details={()=>{setPane('history');expandCase(x.id)}}/>;
  }
  if(x.work?.cardId && !expandedCase && receipts.cardFor(x)){
    const decision=nav.decision(x.work.cardId,null,x.title);
    if(decision)return <>{decision}</>;
  }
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
    <ConversationArea>
      {x.kind==='task'?<View style={{paddingHorizontal:16,paddingBottom:10,gap:6}}>
        {activePlan?<Btn small label="‹ 工程に戻る" onPress={()=>expandCase('')}/>:null}
        <Seg items={[[ 'work','タスク'],['chat','会話履歴'],['edit','詳細'],['history','記録']]} value={pane} onPick={setPane}/>
      </View>:null}
      <ScrollView key={pane} style={pane==='chat'?{display:'none'}:undefined} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 15 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} />}>
        {x.kind==='task'?<>
          <T style={{color:c.sub}}>{crumb}</T>
          <T weight="heavy" style={{fontSize:22,lineHeight:32}}>{readable(x.title)}</T>
          {pane==='work'?<>
          <View style={{flexDirection:'row',alignItems:'center',gap:9}}>{!state?<StatusTag x={x}/>:null}<T style={{color:c.sub}}>{dueText(x,today)?.text}</T></View>
          {!state&&(d?.note||x.note)?<View style={{padding:16,borderRadius:16,gap:9,backgroundColor:c.card}}>
            <T numberOfLines={4} style={{fontSize:15,lineHeight:25}}>{readable(d?.note||x.note||'')}</T>
            <Pressable accessibilityRole="button" onPress={()=>setPane('edit')} style={{minHeight:44,justifyContent:'center'}}><T style={{color:c.green}}>▸ 元の情報を見る</T></Pressable>
          </View>:null}
          {state?<View style={{gap:10,paddingVertical:12}}>
            <T weight="bold" style={{color:state.failed?c.urgent:c.accent,fontSize:18}}>{state.title}</T>
            <T style={{lineHeight:24}}>{state.help}</T>
            {x.work?.cardId&&!state.result?<Btn label="最新の状態を取得" onPress={receipts.refresh}/>:null}
          </View>:x.work?<T weight="bold" style={{color:c.green}}>{workStatus(x)}</T>:null}
          {state?.result && x.work?.cardId?<Btn label="作業結果を開く" variant="primary" onPress={()=>nav.openCard(x.work!.cardId!)}/>:null}
          {x.work?.issueId&&!x.work.threadId?<Btn label="会社の元の仕事を開く" onPress={()=>nav.openIssue(x.work!.issueId!)}/>:null}
          {parent?<Btn label="親タスクへ戻る" onPress={()=>nav.openItem(parent)}/>:null}
          {kids.length?<Card>
            <Head title="子タスク" n={kids.length}/><ProgressLine p={x.progress}/>
            {kids.map((kid,j)=><Pressable key={kid.id} disabled={lockedStep(kid,family)} accessibilityRole="button" onPress={()=>nav.openItem(kid)} style={{flexDirection:'row',alignItems:'center',gap:12,paddingVertical:10}}>
            <View style={{width:25,alignItems:'center'}}>{j<kids.length-1?<View style={{position:'absolute',top:24,height:44,width:1,backgroundColor:c.line}}/>:null}
            <T style={{fontSize:20,lineHeight:26,color:kid.status==='done'?c.ok:c.accent}}>{kid.status==='done'?'✓':kid.status==='doing'?'◉':'○'}</T></View>
            <View style={{flex:1}}><T weight="bold">{readable(kid.title)}{lockedStep(kid,family)?'　前の工程待ち':''}</T>
            <T style={{fontSize:12,color:c.sub}}>{[kid.handoff?.state==='claimed'?'依頼手続き中':kid.handoff?.state==='open'?(kid.handoff.agentName||'担当')+'に依頼中':kid.assigneeUserId&&kid.assigneeUserId===m?.me.userId?'自分':kid.assigneeName||'担当未定',kid.status?STATUS_LABEL[kid.status]:eventWhen(kid),dueText(kid,today)?.text].filter(Boolean).join('　·　')}</T></View><T>›</T></Pressable>)}
          </Card>:null}
          {desk?<Reports key={desk.bindingId+item.id} desk={desk} item={x} talk={nav.talk} finish={()=>patch({status:'done'},{status:'done'})}/>:null}
          {deny?<T style={{color:c.urgent}}>{deny}</T>:null}
          {!state?<Btn small label="子・孫に分ける: 秘書に話す ›" onPress={()=>nav.talk(draftFor(x.title,'子に分けて'))}/>:null}
          </>:null}
        </>:null}
        {x.kind==='event'||pane==='edit'?<Card border={deny ? c.urgent : undefined}>
          {x.kind==='event'?<T style={{ fontSize: 11.5, color: c.sub }}>{crumb}</T>:null}
          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <T weight="heavy" style={{ fontSize: 16 }}>{x.kind==='event'?x.title:'詳細と編集'}</T>
            {x.kind === 'event' ? <StatusTag x={x} /> : null}
            {x.sent ? <T style={{ fontSize: 11, color: c.accent }}>送りました</T> : null}
          </View>
          {x.kind === 'task' ? <>
            {x.updatedAt&&Number.isFinite(Date.parse(x.updatedAt))?kv('更新',txt(timeLabel(x.updatedAt))):null}
            {kv('状態', <>{state?<T>{state.title}</T>:<StatusTag x={x} />}{x.handoff && (x.handoff.state === 'open' || x.handoff.state === 'claimed') ? <T style={{ fontSize: 11.5, color: c.sns }}>{x.handoff.state === 'claimed' ? '依頼手続き中' : '担当に依頼中'}</T> : null}</>, x.can.status ? () => setPick('status') : undefined)}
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
          {(d?.note || x.note) ? <T style={{ fontSize: 12.5, color: c.sub }} selectable>{`メモ: ${readable(d?.note||x.note||'')}`}</T> : null}
          {deny ? <T style={{ fontSize: 12, color: c.urgent }}>{deny}</T> : null}
          {x.kind === 'event' && x.can.archive && !x.cancelled ? <Btn small label="取りやめにする" onPress={() => patch({ status: 'cancelled' }, { cancelled: true })} style={{ alignSelf: 'flex-start' }} /> : null}
        </Card>:null}
        {x.kind==='event'||pane==='history'?<>
        <Card>
          <Head title="コメント"  n={d?.comments.length} />
          {d ? d.comments.map((cm, i) => <View key={i} style={{ gap: 1 }}><T style={{ fontSize: 11, color: c.sub }}>{`${cm.via === 'secretary' ? `秘書（${cm.by ?? ''}）` : cm.by ?? ''}・${timeLabel(cm.at)}`}</T><T style={{ fontSize: 13 }} selectable>{cm.body}</T></View>)
            : <T style={{ fontSize: 12, color: c.sub }}>{doc?.detailTrimmed ? 'このプロジェクトは大きいので、コメントは最近動いた物だけ載せています。PC で読めます' : 'コメントは最近動いた物だけ載せています。PC で読めます'}</T>}
          {commentRows(tasks.pending, x.id).map(row =>
            <View key={row.clientActionId} style={{ gap: 4 }}>
              <T style={{ fontSize: 12, color: c.sub }}>{row.sending ? '送信中' : '受付済み・保存を確認中'}</T>
              <T selectable>{row.comment}</T>
            </View>)}
          {tasks.denied.filter(row => row.itemId === x.id && row.comment).map(row =>
            <View key={row.clientActionId} style={{ gap: 4 }}>
              <T style={{ fontSize: 13, color: c.accent }}>{row.message}</T>
              <T selectable>{row.comment}</T>
            </View>)}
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
        </>:null}
        {x.kind==='event'||pane==='edit'?<Opt label="ほかの操作" note="取りやめ・分ける・移す・公開 など ›" selected={false} onPress={() => onOther(true)} />:null}
      </ScrollView>
      {x.kind==='task'?nav.taskTalk(x,pane==='chat',()=>setPane('chat')):<>
      <Foot onTalk={() => nav.talk(draftFor(x.title))} />
      <T style={{ fontSize: 11, color: c.sub, textAlign: 'center', paddingBottom: 4, backgroundColor: c.card }}>{`押すと「${readable(x.title)} について: 」の下書きが入った秘書の会話が開く`}</T>
      </>}
      <PickSheet which={pick} x={x} doc={doc} today={today} onClose={() => setPick(null)} onPatch={patch} />
      <OtherSheet visible={other} x={x} onClose={() => onOther(false)} onPatch={patch} onTalk={what => { onOther(false); nav.talk(draftFor(x.title, what)); }} />
    </ConversationArea>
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
      <T weight="bold" style={{ fontSize: 15 }}>{readable(x.title)}</T>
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
  const [place,setPlace]=useState('');
  const [pid, setPid] = useState<string | null>(projectId);
  const [due, setDue] = useState<string | null>(null);
  const [date, setDate] = useState(today);
  const [start, setStart] = useState('10:00');
  const [len, setLen] = useState<number | 'all'>(60);
  useEffect(() => { if (visible) { setTitle(''); setPlace(''); setPid(projectId); setDue(null); setDate(today); setKind('task'); } }, [visible]);
  const writable = (main?.projects ?? []).filter(p => p.role !== 'view');
  const send = () => {
    const t = title.trim();
    if (!t) return;
    const base: Record<string, unknown> = { kind, title: t, ...(pid ? { projectId: pid } : {}) };
    if (kind==='task' && !pid && place) base.placeCompanyId=place;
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
      {kind==='task'&&!pid&&main?.assignments?<><T>保存先</T><ScrollView automaticallyAdjustKeyboardInsets horizontal contentContainerStyle={{gap:6}}>
        <FChip label="個人" on={!place} onPress={()=>setPlace('')}/>
        {main.assignments.companies.filter(x=>x.expires>Date.now()).map(x=><FChip key={x.id} label={x.name} on={place===x.id} onPress={()=>setPlace(x.id)}/>)}
      </ScrollView></>:null}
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
