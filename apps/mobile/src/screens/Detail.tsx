import {useReceipts} from '../tasks/ReceiptContext';
import {failureOf} from '../tasks/receipt';

import {Composer,MessageMeta,useHistory} from '../chat/Conversation';
import {ConversationArea} from './ConversationArea';
import {canAcknowledge,canAnswer,decisionFacts,isResult} from './lifecycle';
import {timeLabel} from '../tasks/logic';
import { Seg } from './Seg';
// ③ 送信の承認・④ 判断カード（mock の renderSend・renderDecide）。card の種類で出し分ける。
// 段 1 の範囲: 要約・推奨・中身の欄・リンク・承認／却下（却下は理由）・選択肢と入力欄で決める。
// Face ID は後の版（設計の段階の表）。外への送信・お金・取り消せない件は確かめの画面を挟む。
// ⑤「決められない — 担当と話す」: 件を作った担当との話。カードの画面の下に「この件の話」を出し、そこで書ける。全部は話の画面で読む。
// 2 回目からは同じ話の続きを開く（docs/design/2026-11-22-app-card-ux.md 2.3）。どのカードにも選択肢の外の終わらせ方がある（2.4）。
import { useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { namesForText, linkNames } from '../links';
import { ExactText, LinkTitles, useOpenLink } from '../InlineLinks';
import { Keyboard, Pressable, ScrollView, TextInput, View } from 'react-native';
import { consentScope, readable, isGuarded, sectionTitle, type Card, type CardOption, type CardSection } from '../card';
import { PREMISE_LINES, approvalEffects, detailLayout, isLongPremise, linesOf, type DetailItem, type Outgoing } from '../layout';
import { displayMessages, MAX_TEXT, THINKING } from '../chat/logic';
import { useVisibleThread, useThread, type CreateThread, type PushSignal } from '../chat/useThread';
import {
  selectedChoice, TEXT_ANSWER_TITLE, choiceLayout, choiceStep, inputPlaceholder, inputTitle, isAfterSection, isPremiseSection, noteOptional, optionDescription, optionLabel, recommendedId, showRecommendationText,
} from '../decide';
import { prune, activeQuestions, ANSWERS_ACTION, answerInputs, isOutsideCard, missingOf, pickOf, setFree, toggle, type Picks } from '../outside-questions';
import type { NotifyClient } from '../notify/client';
import { useColors } from '../theme';
import { Recommendation, AnswerOption } from './AnswerOption';
import { Btn, Sec, Sheet, T } from '../ui';
import { Bubble } from '../chat/Bubble';

type Values = { note?: string; inputs?: Record<string, string> };
type ActResult = { ok: true } | { ok: false; message: string };
type OnAct = (actionId: string, v?: Values) => Promise<ActResult>;

// 話す相手と、この件の話（あれば）。start: 最初の発言で件の中身つきの話を作る。openFull: 話の画面を開く（話が無ければ作ってから）
export type Talk = {
  name: string; agentId?:string; client: NotifyClient; bindingId: string; threadId: string | null; push: PushSignal;
  start: CreateThread; onStarted: (threadId: string) => void; openFull: (threadId: string | null) => Promise<void>; onToast: (m: string) => void;
};

export function Detail({ foreground=true, card, taskTitle, steps, original, onAct, onBack, onClose, talk }: {
  foreground?:boolean; card: Card; taskTitle?:string; steps?:ReactNode; original?: ReactNode; onAct: OnAct; onBack: () => void; onClose?: () => Promise<void>; talk?: Talk;
}) {
  const openLink = useOpenLink();
  const linkTitle = useMemo(()=>namesForText([
    card.title, card.summary, card.recommendation,
    ...card.sections.flatMap(s=>[s.text,...(s.fields??[]).map(f=>f.value)]),
    ...(card.questions??[]).flatMap(q=>[q.text,q.help,...(q.options??[]).flatMap(o=>[o.label,o.description])]),
  ].join('\n'),undefined,[
    ...(card.links??[]),
    ...card.sections.flatMap(s=>s.url?[{label:s.url.label,url:s.url.href}]:[]),
  ]),[card]);
  const revision = JSON.stringify([card.id,card.requestVersion]);
  const [pane, setPane] = useState('answer');
  const [writingAnswer, setWritingAnswer] = useState(false);
  const failed=failureOf(card);
  const {refresh}=useReceipts();
  const uncertain=failed?.label==='回答の反映を確認できません';
  const colors=useColors();

  if (isResult(card)||(!uncertain&&!canAnswer(card))) return <>{original}<Notice card={card} onBack={onBack} onClose={onClose} talk={talk} /></>;
  const isChoice = card.kind === 'decision' || card.kind === 'interaction';
  const tabs: [string, string][] = [['answer',isChoice?'回答':'承認'],['source','元の情報']];
  if(talk) tabs.splice(1,0,['chat','会話履歴']);
  if(steps)tabs.splice(2,0,['steps','全工程']);
  const lay = detailLayout(card);
  // 回答・相談を行き来しても入力途中の文と選択を残す。相談を開くだけでは会話を作らない。
  return <LinkTitles.Provider value={linkTitle}><ExactText.Provider value={card.risk==='external-send' && !lay.outgoing}><ConversationArea>
    <View style={{paddingHorizontal:16,paddingBottom:10}}>
      {taskTitle&&taskTitle!==card.title&&taskTitle!==lay.ask?<T weight="bold" numberOfLines={2} style={{fontSize:17,lineHeight:25,marginBottom:8}}>{taskTitle}</T>:null}
      <Seg items={tabs} value={pane} onPick={setPane}/>
    </View>
    <View style={{flex:1,display:pane==='answer'?'flex':'none'}}>
      {failed?<View accessibilityRole="alert" style={{paddingHorizontal:19,paddingVertical:8,gap:5}}>
        <T weight="bold" style={{color:colors.urgent}}>{failed.label}</T>
        <T selectable style={{lineHeight:22}}>{failed.text}</T>
      </View>:null}
      {uncertain?<ScrollView contentContainerStyle={{padding:18,gap:14}}>
        <T weight="bold" style={{fontSize:18,lineHeight:28}}>{card.title}</T>
        <T style={READ}>受付状況が分かるまで再送できません。最新の状態を取得してください。</T>
        <Btn label="最新の状態を取得" onPress={refresh}/>
        {talk?<Btn label="担当に相談する" onPress={()=>setPane('chat')}/>:null}
      </ScrollView>:card.questions?.length ? <Questions key={revision} onEdit={setWritingAnswer} card={card} onAct={onAct} onBack={onBack}/> :
        isChoice ? <Choice key={revision} onEdit={setWritingAnswer} source={()=>setPane('source')} card={card} onAct={onAct} onBack={onBack}/> : <Approval key={revision} card={card} onAct={onAct}/>}
    </View>
    {pane==='source'?<ScrollView automaticallyAdjustKeyboardInsets contentContainerStyle={{paddingHorizontal:19,paddingVertical:12,gap:17}}>
      <Head card={card}/>
      {card.createdAt&&Number.isFinite(Date.parse(card.createdAt))?<T style={{color:colors.sub}}>作成　{timeLabel(card.createdAt)}</T>:null}
      {original}
      {card.kind === 'approval' && card.approvalReadingOrder === true ? <>{card.sections.map((s,i)=><SectionView key={i} s={s}/>)}{card.recommendation ? <Sec title="AI の推奨" variant="rec"><T style={READ}>{card.recommendation}</T></Sec> : null}</> : <>
      <T weight="bold" style={{fontSize:18,lineHeight:28}}>{lay.ask||card.title}</T>
      {lay.premise?<T selectable style={READ}>{lay.premise}</T>:null}
      {lay.outgoing?<SendBox out={lay.outgoing}/>:null}
      {lay.sections.map((s,i)=><SectionView key={i} s={s}/>)}
      {card.sections.filter(s=>s.kind==='body'&&!lay.sections.some(t=>t.text===s.text)&&s.text!==lay.premise&&s.text!==lay.ask).map((s,i)=><SectionView key={'raw'+i} s={s}/>)}
      </>}
      {lay.details.map((item,i)=><View key={i} style={{gap:6}}>
        <T weight="bold">{item.label}</T><T selectable style={READ}>{item.text}</T>
      </View>)}
      {card.links?.map(l=><Btn key={l.url} label={linkTitle(l.url,l.label)} onPress={()=>openLink(l.url)}/>)}
    </ScrollView>:null}
    {pane==='steps'?<ScrollView contentContainerStyle={{padding:17,gap:16}}>{steps}</ScrollView>:null}
    {talk?<CardTalk talk={talk} cardId={card.id} foreground={foreground} hideComposer={writingAnswer && pane==='answer'} visible={pane==='chat'} show={()=>setPane('chat')}/>:null}
  </ConversationArea></ExactText.Provider></LinkTitles.Provider>;
}

// 一番上: 「会社 · 担当」と、件の状態（未解決・話の結論・最新にしています）
function Head({ card }: { card: Card }) {
  const c = useColors();
  const st = card.status;
  if (!card.from && !st) return null;
  const tone = st?.state === 'talked' ? c.accent : st?.state === 'refreshing' ? c.sub : c.urgent;
  return (
    <View style={{ gap: 4 }}>
      {card.from ? <T style={{ fontSize: 12, color: c.sub }}>{card.from}</T> : null}
      {st ? <View style={{ alignSelf: 'flex-start', borderWidth: 1, borderColor: tone, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 }}>
        <T weight="bold" style={{ fontSize: 12, color: tone }}>{st.text}</T>
      </View> : null}
    </View>
  );
}

// ⑤ 担当と話す: 話があればその続き、無ければ件の中身つきで新しい話を作って、話の画面を開く
// quiet: 選択肢より目立たせない（判断の画面では選択肢の後ろに、ふつうのボタンで出す・TestFlight の指摘 F5）
function TalkButton({ talk, label, quiet }: { talk?: Talk; label?: string; quiet?: boolean }) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  if (!talk) return null;
  const press = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try { await talk.openFull(talk.threadId); } finally { lock.current = false; setBusy(false); }
  };
  return <Btn variant={quiet ? undefined : 'primary'} label={busy ? '話を開いています…' : label ?? (talk.threadId ? `${talk.name}との話を全部開く` : '決められない — 担当と話す')} disabled={busy} onPress={press} />;
}

// 会話と入力を同じインスタンスで維持し、回答のタブからも直接書ける。
export function CardTalk({talk,cardId,visible,show,blocked,notice,resolved,hideComposer,foreground=true}:{foreground?:boolean;hideComposer?:boolean;resolved?:string;blocked?:boolean;notice?:ReactNode;talk:Talk;cardId?:string;visible:boolean;show:()=>void}) {
  const c=useColors();
  const [text,setText]=useState('');
  const t=useThread({...talk,onThread:id=>talk.onStarted(id)});
  useVisibleThread(talk.bindingId,t.threadId,visible);
  const history=useHistory(t,visible);
  const shown=displayMessages(t.messages);
  return <View style={hideComposer?{display:'none'}:visible?{flex:1}:undefined}>
    {visible?<ScrollView {...history.props} contentContainerStyle={{paddingHorizontal:18,paddingBottom:10}} keyboardShouldPersistTaps="handled">
      {history.older}
      <T style={{color:c.sub,fontSize:13,lineHeight:21}}>{cardId?talk.name+'との会話です。ここで相談しても回答は確定しません。':'このタスクだけの会話です。'}</T>
      {!t.ready?<T>読み込み中…</T>:null}
      {shown.map(m=><View key={m.id}><MessageMeta name={talk.name} m={m}/><Bubble m={m} hold={history.hold}/></View>)}
      {t.thinking?<T style={{color:c.sub}}>{THINKING}</T>:null}
    </ScrollView>:null}
    {visible&&history.newer?<Btn label={`↓ 新しい発言 ${history.newer}`} onPress={history.end}/>:null}
    {notice}
    <Composer {...talk} visible={foreground&&!hideComposer} onEdit={show} resolved={resolved} blocked={blocked} t={t} cardId={cardId} value={text} change={setText} placeholder={'この依頼を'+talk.name+'に相談'}
      report={talk.onToast} send={async body=>{const ok=await t.send(body,talk.start);if(ok){show();history.end()}return ok}}/>
  </View>;
}

function Notice({ card, onBack, onClose, talk }: { card: Card; onBack: () => void; onClose?: () => Promise<void>; talk?: Talk }) {
  const c = useColors();
  const [closing, setClosing] = useState(false);
  // 閉じてよいのは、翌日また出る形（日付つき）のお知らせだけ（古い plugin のお知らせを閉じると二度と出ないため）
  const canClose = !!onClose && canAcknowledge(card);
  const closingRef=useRef(false);
  const close = async () => { if (!canClose || !onClose || closingRef.current) return;
    closingRef.current=true; setClosing(true);
    try { await onClose(); } finally { closingRef.current=false; setClosing(false); } };
  const lay = detailLayout(card);
  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 14, gap: GAP }} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        <Head card={card} />
        <AskBox text={lay.ask} />
        <Premise text={lay.premise} fold={lay.premiseFold} />
        {lay.outgoing ? <SendBox out={lay.outgoing} /> : null}
        {lay.sections.map((s, i) => <SectionView key={i} s={s}/>)}
        <MoreBox items={lay.details} links={card.links} />
      </ScrollView>
      <ActionBar>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {canClose ? <Btn style={{ flex: 1 }} variant="primary" label={closing ? '確認中…' : '確認しました'} disabled={closing} onPress={close} /> : <Btn style={{ flex: 1 }} label="あとで" onPress={onBack} />}
          {talk ? <View style={{ flex: 1 }}><TalkButton talk={talk} label={`${talk.name}と話す`} /></View> : null}
        </View>
        <T style={{ fontSize: 11.5, color: c.sub, textAlign: 'center' }}>{canClose ? '確認した記録だけを残します。承認や作業の完了にはなりません。' : '回答が必要な場合は元の依頼で確認してください。'}</T>
      </ActionBar>
    </View>
  );
}

// 読む文の大きさ（2026-12-04 持ち主の感想「文字がぎゅうぎゅうで、頭に入ってこない」: 13 の文字・21 の行の高さを、15・25 に。箱の間も 14 に空ける）
const READ = { fontSize: 15, lineHeight: 25 } as const;
const GAP = 14;

function Kv({ fields }: { fields: { label: string; value: string }[] }) {
  const c = useColors();
  return (
    <View style={{ gap: 6 }}>
      {fields.map(f => (
        <View key={f.label} style={{ flexDirection: 'row', gap: 10 }}>
          <T style={{ fontSize: 13.5, lineHeight: 22, color: c.sub, width: 44 }}>{f.label}</T>
          <T selectable weight="bold" style={{ fontSize: 14.5, lineHeight: 22, flex: 1 }}>{f.value}</T>
        </View>
      ))}
    </View>
  );
}

// 聞いている事: 一番上に太字で 1〜2 行（何に答えるのかが最初に分かる）
function AskBox({ text }: { text: string }) {
  if (!text) return null;
  return <Sec title="聞いている事" variant="rec"><T weight="bold" style={{ fontSize: 17, lineHeight: 27 }}>{text}</T></Sec>;
}

// 開く・畳むの文字のボタン
function Toggle({ open, onPress, label }: { open: boolean; onPress: () => void; label: string }) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={8}>
      <T weight="bold" style={{ fontSize: 13.5, color: c.accent }}>{label}</T>
    </Pressable>
  );
}

// 前提: 3 行まで。それより長い分は「続きを見る」で開く（隠さない）。fold が偽（守る件で送る物の箱が無い）の時は畳まず全部出す
function Premise({ text, fold }: { text: string; fold: boolean }) {
  const [all, setAll] = useState(false);
  if (!text) return null;
  const long = fold && isLongPremise(text);
  return (
    <Sec title="前提">
      <T selectable style={READ} numberOfLines={long && !all ? PREMISE_LINES : undefined}>{text}</T>
      {long ? <Toggle open={all} onPress={() => setAll(v => !v)} label={all ? '畳む' : '続きを見る ›'} /> : null}
    </Sec>
  );
}

// 送る物: 宛先・件名・本文を 1 つの箱に（承認する物が一目で分かる）。本文は全文を出す（外へ出る物は畳まない）
function sendHeaders(out:Outgoing) {
  return [{label:'送信方法',value:out.channel??''},{label:'差出人',value:out.sender??''},
    {label:'宛先',value:out.to},{label:'CC',value:out.cc??''},{label:'BCC',value:out.bcc??''},
    {label:'件名',value:out.subject}].filter(f => f.value);
}
function SendBox({ out }: { out: Outgoing }) {
  const c = useColors();
  const fields=sendHeaders(out);
  return (
    <ExactText.Provider value={true}><Sec title="送信予定の文面" variant="warn">
      {fields.length ? <Kv fields={fields} /> : null}
      <View style={{ backgroundColor: c.screen, borderWidth: 1, borderColor: c.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 }}>
        <T selectable style={READ}>{out.body}</T>
      </View>
      {out.cut ? <T style={{ fontSize: 13, lineHeight: 20, color: c.urgent }}>本文は要約の上限（2000 字）で切れています。全文は担当と話して確かめてから承認してください</T> : null}
    </Sec></ExactText.Provider>
  );
}

// 詳しく: 根拠・推奨理由・過去の近い判断・経緯・リンクは畳んだ箱の中（判断に要る物は上に出し、裏付けはここ）
function MoreBox({ items, links = [] }: { items: DetailItem[]; links?: { label: string; url: string }[] }) {
  const linkTitle = useContext(LinkTitles) ?? linkNames(links);
  const openLink = useOpenLink();
  const c = useColors();
  const [open, setOpen] = useState(false);
  if (!items.length && !links.length) return null;
  const names = [...new Set(items.map(i => i.label))].join('・') || 'リンク';
  return (
    <Sec>
      <Toggle open={open} onPress={() => setOpen(v => !v)} label={`${open ? '▾' : '▸'} 詳しく（${names}）`} />
      {open ? items.map((i, k) => (
        <View key={k} style={{ gap: 4, paddingTop: 6 }}>
          <T weight="bold" style={{ fontSize: 12.5, letterSpacing: 0.6, color: c.sub }}>{i.label}</T>
          <T selectable style={READ}>{i.text}</T>
        </View>
      )) : null}
      {open ? links.map(l => <Btn key={l.url} label={linkTitle(l.url,l.label)} onPress={() => openLink(l.url)} />) : null}
    </Sec>
  );
}

// 節の行: 手順（すること）で 2 行以上の時と、元から番号の並びの時だけ番号つき。ただの段落は番号を付けない（画面の写し 12-04）
function Lines({ s }: { s: CardSection }) {
  const { lines } = linesOf(s);
  return <View style={{ gap: 8 }}>{lines.map((line, k) => <T key={k} selectable style={READ}>{line}</T>)}</View>;
}

// clamp: 選択肢より上に出す前提の節は、長ければ先頭の 3 行だけ出し「続きを見る」で開く（選択肢を画面の外へ押し下げない・TestFlight の指摘 F1・F2）
function SectionView({ s, clamp }: { s: CardSection; clamp?: boolean }) {
  const openLink = useOpenLink();
  const c = useColors();
  const [all, setAll] = useState(false);
  const linkTitle = useContext(LinkTitles) ?? linkNames([]);
  const verbatim = useContext(ExactText);
  const pre = s.kind === 'outgoing' || s.kind === 'original';
  const long = !!clamp && !pre && isLongPremise(s.text);
  const cut = long && !all;
  return (
    <ExactText.Provider value={verbatim || s.kind === 'outgoing'}><Sec title={sectionTitle(s)}>
      {s.fields?.length ? <Kv fields={s.fields} /> : null}
      {pre
        ? <View style={{ backgroundColor: c.screen, borderWidth: 1, borderColor: c.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 }}><T selectable style={READ}>{s.text}</T></View>
        : !s.text ? null : cut ? <T style={READ} numberOfLines={PREMISE_LINES}>{s.text}</T> : <Lines s={s} />}
      {long ? <Toggle open={all} onPress={() => setAll(v => !v)} label={all ? '畳む' : '続きを見る ›'} /> : null}
      {s.url ? <Btn label={linkTitle(s.url.href,s.url.label)} onPress={() => openLink(s.url!.href)} /> : null}
    </Sec></ExactText.Provider>
  );
}

// 相手の元の文がある送信の承認: plugin の決めた順のまま出す
function ReadingOrder({ card, details }: { card: Card; details: ReturnType<typeof detailLayout>['details'] }) {
  return <>
    <Head card={card} />
    {card.sections.map((s, i) => <SectionView key={i} s={s} />)}
    {card.recommendation ? <Sec title="AI の推奨" variant="rec"><T style={READ}>{card.recommendation}</T></Sec> : null}
    <MoreBox items={details} links={card.links} />
  </>;
}

// 承認の件の中身: 聞いている事 → 前提 → 送る物 → AI の推奨 → 残りの節 → 詳しく（ボタンは下の帯・押した後に起きる事を 1 行ずつ）
function Body({ card }: { card: Card }) {
  const lay = detailLayout(card);
  if (card.kind === 'approval' && card.approvalReadingOrder === true) return <ReadingOrder card={card} details={lay.details} />;
  return (
    <>
      <Head card={card} />
      {lay.sections.filter(s => s.kind === 'caution' && s.label!==failureOf(card)?.label).map((s, i) => <SectionView key={`c${i}`} s={s} />)}
      <AskBox text={lay.ask} />
      <Premise text={lay.premise} fold={lay.premiseFold} />
      {lay.outgoing ? <SendBox out={lay.outgoing} /> : null}
      {card.recommendation ? <Sec title="AI の推奨" variant="rec"><T style={READ}>{card.recommendation}</T></Sec> : null}
      {lay.sections.filter(s => s.kind !== 'caution').map((s, i) => <SectionView key={i} s={s} />)}
      <MoreBox items={lay.details} links={card.links} />
    </>
  );
}

const ActionBar = ({ children }: { children: ReactNode }) => {
  const c = useColors();
  return <View style={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: 12, backgroundColor: c.screen + 'f2', gap: 8 }}>{children}</View>;
};

function Approval({ card, onAct }: { card: Card; onAct: OnAct; talk?: Talk }) {
  const c = useColors();
  const [sheet, setSheet] = useState<null | 'confirm' | 'reject'>(null);
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null); // シートの中に出す失敗の文
  const lock = useRef(false); // 同じフレームの二度押しも止める
  const open = (k: 'confirm' | 'reject') => { setErr(null); setSheet(k); };
  const run = async (a: string, v?: Values) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setErr(null);
    try { const r = await onAct(a, v); if (r.ok) setSheet(null); else setErr(r.message); } finally { lock.current = false; setBusy(false); }
  };
  const out=detailLayout(card).outgoing;
  const to=out?.to;
  const consent = consentScope(card);
  const approval=card.actions.some(a=>a.id==='approve');
  const rejection=card.actions.some(a=>a.id==='reject');
  const fx = approvalEffects(card, to ?? '');
  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 14, gap: GAP }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        {consent?<T weight="bold" style={READ}>閲覧方法は選択済みです。今回は契約書を開くための規約への同意だけです。個別契約への合意は別途承認が必要です。</T>:null}
        {card.risk==='external-send'?<T weight="bold" style={READ}>{to?'承認すると担当が送信します。':'宛先を特定できません。承認前に担当へ確認してください。'}</T>:null}
        <Body card={card} /></ScrollView>
      <ActionBar>
        {/* 各ボタンの下に、押した後に起きる事を 1 行 */}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {rejection?<View style={{ flex: 1, gap: 3 }}>
            <Btn label={card.risk==='external-send'?'修正を依頼・却下':'却下する'} disabled={busy} variant="danger" onPress={() => open('reject')} />
            <T style={{ fontSize: 11.5, lineHeight: 16, color: c.sub, textAlign: 'center' }}>{fx.reject}</T>
          </View>:null}
          {approval?<View style={{ flex: 1, gap: 3 }}>
            <Btn label={busy ? '送っています…' : '承認内容を確認'} variant="primary" onPress={() => (isGuarded(card) ? open('confirm') : run('approve'))} disabled={busy} />
            <T style={{ fontSize: 11.5, lineHeight: 16, color: c.sub, textAlign: 'center' }}>{fx.approve}</T>
          </View>:null}
        </View>
      </ActionBar>
      <Sheet visible={sheet === 'confirm'} onClose={() => {if(!lock.current)setSheet(null)}}>
        <T weight="bold" style={{ fontSize: 15 }}>{card.risk === 'external-send' ? (to?'この宛先と文面で送信を承認しますか？':'宛先を担当に確認しましたか？') : card.risk === 'money' ? 'お金がかかる判断を承認します' : consent ? '閲覧に必要な規約への同意を承認します' : card.title}</T>
        <T style={{ color: c.sub, fontSize: 12.5 }}>{consent?'担当が同意し、契約書を取得・確認します。個別契約への合意は別途承認が必要です。':fx.approve}</T>
        <ExactText.Provider value={true}><ScrollView style={{maxHeight:260}} contentContainerStyle={{gap:10}}>
          {card.risk==='external-send'&&out?<><Kv fields={sendHeaders(out)}/><T selectable style={READ}>{out.body}</T>
            {out.cut?<T style={{color:c.urgent}}>本文の続きは担当に確認してください。</T>:null}</>:<T selectable style={READ}>{card.summary||card.title}</T>}
        </ScrollView></ExactText.Provider>
        {err ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
        <Btn label={busy?"送っています…":consent?"閲覧のための同意を承認":card.risk==="external-send"?"この本文の送信を承認":"承認する"} variant="primary" disabled={busy} onPress={() => run('approve')} />
        <Btn label="やめる" disabled={busy} onPress={() => setSheet(null)} />
      </Sheet>
      <Sheet visible={sheet === 'reject'} onClose={() => {if(!lock.current)setSheet(null)}}>
        <T weight="bold" style={{ fontSize: 15 }}>{card.risk==='external-send'?'この案を却下して担当に返します。修正点や理由を書いてください。':'却下の理由（担当に返す）'}</T>
        {err ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
        <TextInput value={why} onChangeText={setWhy} multiline placeholder="例: 料金の段落を消して出し直して" placeholderTextColor={c.sub}
          style={{ minHeight: 70, maxHeight: 160, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 8, backgroundColor: c.screen, color: c.ink, fontSize: 13, textAlignVertical: 'top' }} />
        <Btn label={busy ? '送っています…' : why.trim() ? '却下する' : '理由を書くと送れます'} variant="danger" disabled={busy || !why.trim()} onPress={() => run('reject', { note: why.trim() })} />
        <Btn label="やめる" disabled={busy} onPress={() => setSheet(null)} />
      </Sheet>
    </View>
  );
}

// 選択だけでは送らず、確定した時だけ送る。理由が要る操作は理由の欄、外への送信・お金・取り消せない件は確かめを挟む。
// 送っている間は押した選択肢に「送っています…」を出し、ほかは押せなくする。失敗は App が知らせに出す。
function Choice({ card, onAct, onBack, source, onEdit }: { onEdit:(active:boolean)=>void; source:()=>void; card: Card; onAct: OnAct; talk?: Talk; onBack?: () => void }) {
  const c = useColors();
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<string | null>(null);
  const [sheet, setSheet] = useState<{ step: 'note' | 'confirm'; opt: CardOption } | null>(null);
  const [why, setWhy] = useState('');
  const [answer, setAnswer] = useState(''); // 選択肢が 0 個の時の、文で答える欄
  const missing = (card.inputs ?? []).some(i => i.required && !inputs[i.id]?.trim());
  const { opts, textAnswer, common } = choiceLayout(card);
  const [picked, pick] = useState<CardOption | null>(null);
  const selected = selectedChoice(opts, picked);
  const rec = recommendedId(card);
  // 判断に必要な注意と送信内容はここにも残し、経緯・根拠は元の情報から読む。
  // 節は brief があれば詳細（body）を除き、要約・聞いている事と重なる行を落とした物。送る本文は送る物の箱へ
  const lay = detailLayout(card);
  const secs = lay.sections;
  const facts = decisionFacts(card);
  const optNote = !!sheet && noteOptional(card, sheet.opt.id); // 理由を書かずに送れる操作（取り下げなど）
  const [err, setErr] = useState<string | null>(null); // シートの中に出す失敗の文（知らせはシートの下に隠れる）
  const lock = useRef(false); // 同じフレームの二度押しも止める
  const send = async (id: string, v: Values) => {
    if (lock.current) return;
    lock.current = true; setSending(id); setErr(null);
    try { const r = await onAct(id, v); if (r.ok) setSheet(null); else setErr(r.message); } finally { lock.current = false; setSending(null); }
  };
  const press = (o: CardOption) => {
    if (lock.current) return;
    const step = choiceStep(card, o.id);
    if (step === 'send') send(o.id, { inputs });
    else { setWhy(''); setErr(null); setSheet({ step, opt: o }); }
  };
  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{paddingHorizontal:18,paddingVertical:6,gap:10}} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        {card.status&&card.status.state!=='open'?<Head card={card}/>:null}
        {card.sections.filter(s => s.kind === 'caution' && s!==failureOf(card)).map((s, k) => <SectionView key={k} s={s} />)}
        <T weight="bold" style={{fontSize:19,lineHeight:29}}>{(lay.ask||card.title).split('\n')[0]}</T>
        {lay.ask.includes('\n')?<T selectable style={READ}>{lay.ask.split('\n').slice(1).join('\n')}</T>:null}
        {/* 安全上必要な前提と送信内容は回答側にも全文を残す。 */}
        {(isGuarded(card)?lay.premise:facts.context)?<T selectable style={READ} numberOfLines={lay.premiseFold?PREMISE_LINES:undefined}>{isGuarded(card)?lay.premise:facts.context}</T>:null}
        {!isGuarded(card)&&facts.reason?<T selectable style={READ}>{'判断基準　'+facts.reason}</T>:null}
        {!isGuarded(card)&&facts.next?<T selectable style={READ}>{'回答後　'+facts.next}</T>:null}
        {isGuarded(card)?secs.filter(isPremiseSection).map((s,k)=><SectionView key={k} s={s}/>):null}
        {!isGuarded(card)&&!lay.outgoing?card.sections.filter(s=>s.kind==='body' && /文案|返信案|送信案|下書き|本文[：:]|宛先[：:]/.test(s.text)).map((s,k)=><SectionView key={k} s={s}/>):null}
        {lay.outgoing?<SendBox out={lay.outgoing}/>:null}
        {isGuarded(card)?secs.filter(isAfterSection).map((s,k)=><SectionView key={k} s={s}/>):null}
        {showRecommendationText(card) ? <Sec variant="rec"><Recommendation/><T style={READ}>{readable(card.recommendation)}</T></Sec> : null}
        <Pressable accessibilityRole="button" onPress={source} style={{minHeight:44,justifyContent:'center'}}>
          <T weight="bold" style={{color:c.green}}>▸ 依頼の原文と根拠を見る</T>
        </Pressable>
        {textAnswer ? (
          // 選択肢が 0 個: 「押すと決まります」の空の枠は出さず、文で答える欄を前に出す（ボタンでなく文で答えると分かるよう一言を添える）
          <Sec title={TEXT_ANSWER_TITLE} variant="rec">
            <View style={{ gap: 8 }}>
              <T style={{ fontSize: 12, color: c.sub }}>この判断には押す選択肢が付いていません。答えを書いて送ると担当に届きます。</T>
              <TextInput onFocus={()=>onEdit(true)} onBlur={()=>onEdit(false)} value={answer} onChangeText={setAnswer} multiline maxLength={MAX_TEXT} accessibilityLabel={TEXT_ANSWER_TITLE}
                placeholder="答えを書く" placeholderTextColor={c.sub}
                style={{ minHeight: 70, maxHeight: 160, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 8, backgroundColor: c.screen, color: c.ink, fontSize: 13, textAlignVertical: 'top' }} />
              {/* シートを開かずに送った時の失敗は、欄の近くに出す（シートの中の文は見えない） */}
              {err && !sheet ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
              <Btn variant="primary" label={sending === textAnswer.id ? '送っています…' : answer.trim() ? '答えを送る' : '書くと送れます'} disabled={!!sending || !answer.trim()}
                onPress={() => send(textAnswer.id, { note: answer.trim() })} />
            </View>
          </Sec>
        ) : null}
        {opts.length ? (
          <View style={{gap:10}}>
            <T weight="bold" style={{fontSize:14,color:c.sub}}>回答を選択</T>
            {opts.map(o=>{
              const checked=selected?.id===o.id;
              const description=card.actions.find(a=>a.id===o.id)?.description?.trim()||optionDescription(card,o);
              return <Pressable key={o.id} accessibilityRole="radio" accessibilityState={{checked,disabled:!!sending}}
                onPress={()=>{pick(checked?null:o);setErr(null)}} disabled={!!sending}
                style={{minHeight:58,borderWidth:1.5,borderColor:checked?c.accent:o.id===rec?c.green:c.line,
                  backgroundColor:checked?c.accent+'12':o.id===rec?c.tint:c.screen,borderRadius:14,padding:12,flexDirection:'row',gap:10}}>
                <View style={{width:21,height:21,borderRadius:11,borderWidth:1.5,borderColor:checked?c.accent:c.sub,alignItems:'center',justifyContent:'center',marginTop:2}}>
                  {checked?<View style={{width:11,height:11,borderRadius:6,backgroundColor:c.accent}}/>:null}
                </View>
                <View style={{flex:1,gap:6}}>
                  {o.id===rec?<Recommendation/>:null}
                  <T weight="bold" style={{fontSize:16,lineHeight:24}}>{optionLabel(o,false).replace(/[（(](推奨|recommended)[）)]$/i,'')}</T>
                  {o.id===rec&&card.recommendationReason?<T style={{color:c.green}}>{readable(card.recommendationReason)}</T>:null}
                  {description?<T style={{fontSize:14,lineHeight:22,color:c.sub}} numberOfLines={checked||o.id===rec||isGuarded(card)?undefined:2}>{description}</T>:null}
                </View>
              </Pressable>
            })}
            {missing?<T style={{color:c.urgent}}>下の必須項目を入力してください</T>:null}
          </View>
        ) : null}
        {opts.length ? (card.inputs ?? []).map(i => (
          <Sec key={i.id} title={inputTitle(i)}>
            <TextInput onFocus={()=>onEdit(true)} onBlur={()=>onEdit(false)} value={inputs[i.id] ?? ''} onChangeText={t => setInputs(v => ({ ...v, [i.id]: t }))} multiline maxLength={i.maxLength}
              placeholder={inputPlaceholder(i)} placeholderTextColor={c.sub} accessibilityLabel={inputTitle(i)}
              style={{ minHeight: 70, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 8, backgroundColor: c.screen, color: c.ink, fontSize: 13, textAlignVertical: 'top' }} />
          </Sec>
        )) : null}
        {common.length ? (
          <Sec title="選択肢のどれでもない時">
            <View style={{ gap: 8 }}>
              {common.map(a => <Btn key={a.id} label={sending === a.id ? '送っています…' : a.label} disabled={!!sending} onPress={() => press({ id: a.id, label: a.label })} />)}
            </View>
          </Sec>
        ) : null}
        {isOutsideCard(card) && onBack ? <Btn label="後で" onPress={onBack} /> : null}
        {opts.length?<View style={{paddingVertical:12,gap:6}}>
        {err&&!sheet?<T style={{color:c.urgent}}>{err}</T>:null}
        <Btn variant="primary" style={{backgroundColor:c.action,borderColor:c.action,borderRadius:24}} disabled={!selected||missing||!!sending} onPress={()=>selected&&press(selected)}
          label={sending?'送っています…':!selected?'回答を送る':missing?'必須項目を入力してください':choiceStep(card,selected.id)==='send'?'回答を送る':'確認に進む'}/>
      </View>:null}
      </ScrollView>
      <Sheet visible={sheet?.step === 'confirm'} onClose={() => {if(!lock.current)setSheet(null)}}>
        <T weight="bold" style={{ fontSize: 15 }}>{`「${sheet?.opt.label ?? ''}」で決めます`}</T>
        <T style={{ color: c.sub, fontSize: 12.5 }}>{card.risk === 'external-send' ? '外へ送られる判断です。全文を確かめてから押してください' : card.risk === 'money' ? 'お金がかかる判断です' : '取り消せない判断です'}</T>
        {err ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
        <Btn label={sending ? '送っています…' : `「${sheet?.opt.label ?? ''}」で決める`} variant="primary" disabled={!!sending} onPress={() => sheet && send(sheet.opt.id, { inputs })} />
        <Btn label="やめる" disabled={!!sending} onPress={() => setSheet(null)} />
      </Sheet>
      <Sheet visible={sheet?.step === 'note'} onClose={() => {if(!lock.current)setSheet(null)}}>
        <T weight="bold" style={{ fontSize: 15 }}>{`「${sheet?.opt.label ?? ''}」の理由（担当に返す${optNote ? '・書かなくてよい' : ''}）`}</T>
        {err ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
        <TextInput value={why} onChangeText={setWhy} multiline placeholder="例: 今回は見送る。来月もう一度出して" placeholderTextColor={c.sub}
          style={{ minHeight: 70, maxHeight: 160, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 8, backgroundColor: c.screen, color: c.ink, fontSize: 13, textAlignVertical: 'top' }} />
        <Btn label={sending ? '送っています…' : why.trim() ? `「${sheet?.opt.label ?? ''}」で送る` : optNote ? '理由を書かずに送る' : '理由を書くと送れます'} variant="danger" disabled={!!sending || (!optNote && !why.trim())}
          onPress={() => sheet && send(sheet.opt.id, { note: why.trim(), inputs })} />
        <Btn label="やめる" disabled={!!sending} onPress={() => setSheet(null)} />
      </Sheet>
    </View>
  );
}

// 外の質問の 2〜4 問（mock: 外の仕組みの「スマホ」の 1 問 1 画面）。選択肢の大きいボタン（推奨の印）・その他（文字）・後で・次へ。
// 最後の問いで「答えを送る」: 全部の問いがそろった時だけ押せる（足りない問いへ戻れる）。送るのは 1 回だけ
function Questions({ card, onAct, onBack, onEdit }: { onEdit:(active:boolean)=>void; card: Card; onAct: OnAct; onBack: () => void; talk?: Talk }) {
  const c = useColors();
  const all = card.questions ?? [];
  const [i, setI] = useState(0);
  const [picks, setPicks] = useState<Picks>({});
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const lock = useRef(false);
  const qs = activeQuestions(all,picks);
  const q = qs[Math.min(i, qs.length - 1)];
  const facts=decisionFacts({...card,questions:[q]});
  const p = pickOf(picks, q);
  const missing = missingOf(qs, picks);
  const empty = qs.every(item=>{const v=pickOf(picks,item);return !v.sel.length && !v.free.trim();});
  const last = i >= qs.length - 1;
  const scroll = useRef<ScrollView>(null);
  const input = useRef<TextInput>(null);
  const editorY = useRef(0);
  const showEditor = () => {
    if(input.current?.isFocused()) scroll.current?.scrollTo({y:Math.max(0,editorY.current-10),animated:false});
  };
  const editLabel = q.freeLabel?.match(/^「(.+?)」を選ぶ時だけ/);
  const title = editLabel ? editLabel[1] : q.freeLabel || '自分の言葉で答える';
  const go = (index:number) => { Keyboard.dismiss(); onEdit(false); setI(index); setErr(null); scroll.current?.scrollTo({y:0,animated:false}); };
  const choose = (id:string) => setPicks(prev=>prune(all,toggle(prev,q,id)));
  const instruction = q.optional ? '任意・空欄でも進めます' : !q.options.length ? '回答を入力してください' :
    q.multiSelect ? '複数選択可　'+p.sel.length+'項目を選択中' : q.allowFreeText ? '1つ選ぶか、入力してください' : '1つ選んでください';
  const send = async () => {
    if (lock.current || empty || missing.length) return;
    lock.current = true; setSending(true); setErr(null);
    try { const r = await onAct(ANSWERS_ACTION, { inputs: answerInputs(qs, picks) }); if (!r.ok) setErr(r.message); } finally { lock.current = false; setSending(false); }
  };
  return (
    <View style={{ flex: 1 }}>
      <ScrollView ref={scroll} onLayout={showEditor} style={{flex:1}} contentContainerStyle={{ paddingHorizontal: 17, paddingTop: 8, paddingBottom: 28, gap: 14 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        {card.status&&card.status.state!=='open'?<Head card={card}/>:null}
        {qs.length>1?<T style={{fontSize:14,color:c.sub}}>質問 {i+1} / {qs.length}</T>:null}
        <T weight="bold" style={{fontSize:19,lineHeight:28}}>{readable(q.text)}</T>
        {q.help?<T selectable style={READ}>{readable(q.help)}</T>:<>
          {facts.context&&facts.context!==q.text?<T selectable style={READ}>{facts.context}</T>:null}
          {facts.reason?<T selectable style={READ}>{'判断基準　'+facts.reason}</T>:null}
          {facts.next?<T selectable style={READ}>{'回答後　'+facts.next}</T>:null}
        </>}
        <T weight="bold" style={{color:c.green}}>{instruction}</T>
        {!q.recommended&&!q.recommendFree&&q.options.length>1?
          <T style={{color:c.sub}}>{editLabel&&q.freeIsChoice&&q.options.some(o=>o.label==='含める')&&q.options.some(o=>o.label==='省く')?'推奨の指定なし。原文を残すか省くかを選び、書き換える場合は下に入力してください。':'担当からの推奨指定はありません。'}</T>:null}
        <View style={{ gap: 8 }}>
          {q.options.map(o => (
            <AnswerOption multi={q.multiSelect} key={o.id} label={o.label} emphasis={q.recommended===o.id}
              note={o.description} reason={q.recommended===o.id?q.recommendationReason:undefined}
              selected={p.sel.includes(o.id)} disabled={sending} onPress={() => choose(o.id)} />
          ))}
        </View>
        {q.allowFreeText ? (
          <View onLayout={e=>{editorY.current=e.nativeEvent.layout.y}}
            style={{gap:7,borderRadius:14,padding:13,backgroundColor:c.card,borderWidth:1.5,
              borderColor:p.free.trim()?c.accent:q.recommendFree?c.green:c.line}}>
            {q.recommendFree?<Recommendation/>:null}
            <T weight="bold" style={{fontSize:16,lineHeight:24}}>{title}</T>
            {q.recommendFree&&q.recommendationReason?<T>{readable(q.recommendationReason)}</T>:null}
            {q.freeIsChoice&&q.options.length?<T style={{color:c.sub}}>入力すると上の選択が外れ、入力文が回答になります。</T>:null}
            <TextInput key={q.id} ref={input} onFocus={()=>{onEdit(true);showEditor()}} onBlur={()=>onEdit(false)} accessibilityLabel={title} editable={!sending}
              value={p.free} onChangeText={t => setPicks(v => prune(all,setFree(v, q, t)))} multiline maxLength={5000}
              placeholder={q.freePlaceholder || '答えを書く'} placeholderTextColor={c.sub}
              style={{ minHeight: 86, maxHeight: 156, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 10, backgroundColor: c.screen, color: c.ink, fontSize: 16, textAlignVertical: 'top' }} />
          </View>
        ) : null}
        {card.sections.filter(s => s.kind === 'steps').map((s, k) => <SectionView key={k} s={s} />)}
        <View style={{gap:10,paddingTop:15,borderTopWidth:1,borderColor:c.line}}>
          {err ? <T style={{ color: c.urgent }}>{err}</T> : null}
          {missing.includes(i)?<T style={{color:c.sub}}>この設問に回答すると進めます</T>:null}
          {last
            ? <Btn variant="primary" label={sending?'送っています…':'回答を送る'} disabled={sending || empty || !!missing.length} onPress={send} />
            : <Btn variant="primary" label="次へ" disabled={sending||missing.includes(i)} onPress={()=>go(i+1)} />}
          <View style={{flexDirection:'row',gap:10}}>
            {i>0?<Btn style={{flex:1}} label="前へ" disabled={sending} onPress={()=>go(i-1)}/>:null}
            <Btn style={{flex:1}} label="送らず戻る" disabled={sending} onPress={onBack} />
          </View>
        </View>
      </ScrollView>
    </View>
  );
}
