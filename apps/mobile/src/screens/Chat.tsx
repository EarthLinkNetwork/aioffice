import {regularThreads} from '../chat/taskScope';
import {Composer,MessageMeta,useHistory} from '../chat/Conversation';
import {Bubble} from '../chat/Bubble';
// ① 秘書・④ 担当と話す（mock docs/mocks/app-chat-mock.html）。話 1 件 = Paperclip の課題 1 件（仕様 docs/review/2026-11-14-app-chat-spec.md）。
// 返事を待つ間は「考えています…」。返事は push か、話を開いていて返事待ちの間だけの 5 秒おきの読み直し（最長 3 分）。あとは push と引いて読み直し。
import { useEffect, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { ConversationArea } from './ConversationArea';
import type { Card } from '../card';
import type { ChatMessage, NotifyClient, Thread } from '../notify/client';
import {
  displayMessages, askTaskIntent, MAX_TEXT, THINKING, cardChip, dayLabel, handedNote, rulesNote, talkPlaceholder,
} from '../chat/logic';
import { useVisibleThread, useThread, type PushSignal } from '../chat/useThread';
import { useColors } from '../theme';
import { Briefing } from './Work';
import { personalWork,type TItem } from '../tasks/logic';
import { Btn, Sheet, Opt, Chip, T } from '../ui';

export type { PushSignal };

const dayKey = (iso: string) => { const d = new Date(Date.parse(iso)); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };

import {BriefCard,Materials,useMaterials,type DeskProps} from './Desk';
import {brief,parentOf,originatingRequest} from '../chat/desk';
import type {Entry} from './Desk';
export function Chat({ cards,openCard,openHistory,review,desk,client, bindingId, agentId, agentName, secretary, threadId: initial, latest, push, onThread, onToast, onCard, draft }: {
  cards?:Card[];openCard?:(id:string)=>void;openHistory?:()=>void;
  review?:(x:TItem)=>void;desk?:DeskProps; client: NotifyClient; bindingId: string; agentId: string; agentName: string; secretary: boolean;
  threadId: string | null; latest?: boolean; // latest: その担当との直前の話の続きを開く（下のタブ「秘書」）
  push: PushSignal; onThread: (threadId: string) => void; onToast: (m: string) => void;
  onCard?: () => void; // 札「判断の件から」を押した時: 元の判断カードを開く（docs/design/2026-11-22-app-card-ux.md 2.3）
  draft?: string; // 入力の欄に先に入れる下書き（予定とタスクの「秘書に話す」。送るのは本人が押した時だけ）
}) {
  const c = useColors();
  const [thread, setThread] = useState<Thread | null>(null);
  const [conversation,setConversation]=useState(!review);
  const [text, setText] = useState(draft ?? '');
  const outgoing=useRef('');
  const [sent,setSent]=useState(0);
  const t = useThread({ client, bindingId, threadId: initial, waitForThread: !!latest, push, onToast,
    onThread: (id, th) => { setThread(th); onThread(id); } });
  const { threadId, messages, ready, sending, refreshing, thinking } = t;

  // 話の題・回した先（一覧から）。latest の時は直前の話を選ぶ
  useEffect(() => {
    let alive = true;
    if ((!latest && !initial) || !agentId) return; // 通知から開いて担当が分からない時は、題と回した先を出さない
    client.listThreads(bindingId, agentId).then(ts => {
      if (!alive) return;
      const x = latest ? regularThreads(ts)[0] : ts.find(y => y.id === initial);
      if (x) { setThread(x); if (latest) t.setThreadId(x.id); }
      if (latest && !x) t.setReady(true); // まだ話が無い: 最初の発言で新しい話を作る
    }).catch(() => { if (alive) { onToast('話を読めませんでした。引いてもう一度'); t.setReady(true); } });
    return () => { alive = false; };
  }, [client, bindingId, agentId, initial, latest]);

  const [confirmIntent,setConfirmIntent]=useState(false);
  const send = async (mode?:'task'|'chat',payload=outgoing.current) => {
    if (secretary && !mode && askTaskIntent(text)) { outgoing.current=payload;setConfirmIntent(true); return false; }
    setConfirmIntent(false);
    const body = (mode==='task'?request:'')+payload.trim();
    if (body.length>MAX_TEXT) { onToast('依頼文を少し短くしてください'); return false; }
    if (await t.send(body, x => client.createThread(bindingId, { agentId, text: x }))) {
      setText('');
      setConversation(true);
      desk?.tasks.reload();history.end();setSent(v=>v+1);return true;
    }
    return false;
  };

  const [entry,show]=useState<Entry|null>(null);
  const data=useMaterials({client,bindingId,agentId},!!desk&&secretary&&entry?.mode==='files');
  const today=desk?.tasks.main?.today;
  const main=desk?.tasks.main;
  const mine=main?personalWork(main).all:[];
  const linked=mine.filter(x=>x.work?.threadId===threadId);
  const summary=!!review&&!!desk&&!!main&&!conversation&&!thinking;
  useVisibleThread(bindingId,threadId,!summary);
  const history=useHistory(t,!summary);
  const request='【タスク依頼】';
  const requestFor=(msg?:ChatMessage)=>originatingRequest(messages,msg)?.text??'';
  const chip = cardChip(messages);
  const shown=displayMessages(messages);
  const firstAgent = shown.find(m => m.role === 'agent')?.id;
  const lastAgent = [...shown].reverse().find(m => m.role === 'agent')?.id;

  return (
    <ConversationArea>
      <Sheet visible={confirmIntent} onClose={()=>setConfirmIntent(false)}>
        <T weight="bold">タスクに登録しますか？</T>
        <Opt label="登録して依頼する" note="予定とタスクから進み具合を確認できます" selected={false} onPress={()=>void send('task')}/>
        <Opt label="会話だけ送る" note="タスクには登録しません" selected={false} onPress={()=>void send('chat')}/>
      </Sheet>
      <ScrollView {...history.props} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal:22, paddingVertical:6, gap:15 }}

        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={()=>{t.refresh();desk?.tasks.reload()}} />}>
        {summary?<><Briefing m={main} open={desk.openItem} review={review} cards={cards} openCard={openCard} openHistory={openHistory}/>
          {shown.length?<Btn label="直前の会話を開く" onPress={()=>setConversation(true)}/>:null}
        </>:<>
        {history.older}
        {chip ? <Pressable style={{ alignSelf: 'center' }} onPress={onCard} disabled={!onCard} accessibilityRole={onCard ? 'button' : undefined} accessibilityLabel={onCard ? `${chip}（判断カードを開く）` : chip}>
          <Chip label={onCard ? `${chip} ›` : chip} />
        </Pressable> : null}
        {shown.map((m, i) => (
          <View key={m.id} style={{ gap: 8 }}>
            {i === 0 || dayKey(shown[i - 1].at) !== dayKey(m.at) ? <T style={{ alignSelf: 'center', fontSize: 11, color: c.sub }}>{dayLabel(m.at)}</T> : null}
            <MessageMeta name={agentName} m={m}/>
            {secretary&&desk&&(brief(m)?.material||brief(m)?.proposal)?<BriefCard m={m} request={requestFor(m)} show={show} parent={parentOf(m,mine)} openItem={desk.openItem}/>:<Bubble m={m} hold={history.hold}/>}
            {secretary && m.id === firstAgent && thread?.handedTo ? <T style={{ fontSize: 12, color: c.sub }}>{handedNote(thread.handedTo)}</T> : null}
            {!secretary && m.id === lastAgent ? <T style={{ fontSize: 12, color: c.sub }}>{rulesNote(agentName)}</T> : null}
          </View>
        ))}
        {secretary&&desk?linked.map(x=><Pressable key={x.id} accessibilityRole="button" onPress={()=>desk.openItem(x)}
          style={{backgroundColor:c.tint,borderRadius:18,padding:16}}>
          <T weight="bold" style={{color:c.green}}>{x.title}　›</T>
        </Pressable>):null}
        </>}
        {thinking ? <View style={{ alignSelf: 'flex-start', maxWidth: '82%', backgroundColor: c.card, borderWidth: 1, borderColor: c.line, borderRadius: 16, borderBottomLeftRadius: 4, paddingHorizontal: 11, paddingVertical: 8 }}>
          <T style={{ fontSize: 13, color: c.sub }}>{THINKING}</T>
        </View> : null}
        {ready && !threadId && !messages.length ? <T style={{ alignSelf: 'center', fontSize: 12, color: c.sub, paddingVertical: 24 }}>{`${agentName}に話すと、新しい話が始まります`}</T> : null}
      </ScrollView>
      {history.newer&&!summary?<Btn label={`↓ 新しい発言 ${history.newer}`} onPress={history.end}/>:null}
      <Composer sent={sent} client={client} bindingId={bindingId} agentId={agentId} t={t} report={onToast} placeholder={talkPlaceholder(agentName,secretary)}
        value={text} change={setText} send={v=>send(undefined,v)} disabled={text.trim()===request}
        extra={secretary&&desk?[
          {label:'タスクとして依頼する',note:'依頼文を確認してから送信します',press:()=>setText(value=>value.trimStart().startsWith(request)?value:request+value)},
          {label:'資料とひな形',press:()=>show({mode:'files'})},
        ]:undefined}/>
      {secretary&&desk?<Materials desk={desk} entry={entry} show={show} messages={messages} {...data} request={requestFor(entry?.msg)} draft={s=>setText(old=>old?old+'\n'+s:s)}/>:null}
    </ConversationArea>
  );
}
