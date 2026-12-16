// ③ 送信の承認・④ 判断カード（mock の renderSend・renderDecide）。card の種類で出し分ける。
// 段 1 の範囲: 要約・推奨・中身の欄・リンク・承認／却下（却下は理由）・選択肢と入力欄で決める。
// Face ID は後の版（設計の段階の表）。外への送信・お金・取り消せない件は確かめの画面を挟む。
// ⑤「決められない — 担当と話す」: 件を作った担当との話。カードの画面の下に「この件の話」を出し、そこで書ける。全部は話の画面で読む。
// 2 回目からは同じ話の続きを開く（docs/design/2026-11-22-app-card-ux.md 2.3）。どのカードにも選択肢の外の終わらせ方がある（2.4）。
import { useRef, useState, type ReactNode } from 'react';
import { Linking, Pressable, ScrollView, TextInput, View } from 'react-native';
import { isGuarded, sectionTitle, type Card, type CardOption, type CardSection } from '../card';
import { PREMISE_LINES, approvalEffects, detailLayout, isLongPremise, linesOf, type DetailItem, type Outgoing } from '../layout';
import { DEFAULT_ASK, MAX_TEXT, THINKING, isCardStart } from '../chat/logic';
import { useThread, type CreateThread, type PushSignal } from '../chat/useThread';
import {
  TEXT_ANSWER_TITLE, choiceLayout, choiceStep, inputPlaceholder, inputTitle, isAfterSection, isPremiseSection, noteOptional, optionDescription, optionLabel, recommendedId, showRecommendationText,
} from '../decide';
import { ANSWERS_ACTION, answerInputs, isOutsideCard, missingOf, pickOf, setFree, toggle, type Picks } from '../outside-questions';
import type { NotifyClient } from '../notify/client';
import { useColors } from '../theme';
import { Btn, Opt, Sec, Sheet, T } from '../ui';
import { Bubble } from './Chat';

type Values = { note?: string; inputs?: Record<string, string> };
type ActResult = { ok: true } | { ok: false; message: string };
type OnAct = (actionId: string, v?: Values) => Promise<ActResult>;

// 話す相手と、この件の話（あれば）。start: 最初の発言で件の中身つきの話を作る。openFull: 話の画面を開く（話が無ければ作ってから）
export type Talk = {
  name: string; client: NotifyClient; bindingId: string; threadId: string | null; push: PushSignal;
  start: CreateThread; onStarted: (threadId: string) => void; openFull: (threadId: string | null) => Promise<void>; onToast: (m: string) => void;
};

export function Detail({ card, onAct, onBack, onClose, talk }: { card: Card; onAct: OnAct; onBack: () => void; onClose?: () => Promise<void>; talk?: Talk }) {
  if (card.kind === 'notice') return <Notice card={card} onBack={onBack} onClose={onClose} talk={talk} />;
  const isChoice = card.kind === 'decision' || card.kind === 'interaction';
  // 外の質問の 2〜4 問: 1 問 1 画面で答え、全部そろえて 1 回で送る
  // 課題の質問の問いが 2 つ以上・複数を選ぶ形も同じ画面で答える（担当と話すボタンつき）
  if (card.questions?.length) return <Questions card={card} onAct={onAct} onBack={onBack} talk={talk} />;
  return isChoice ? <Choice card={card} onAct={onAct} talk={talk} onBack={onBack} /> : <Approval card={card} onAct={onAct} talk={talk} />;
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

// この件の話（カードの画面に埋め込む）: 直近の発言と入力欄。全部は「話を全部開く」で話の画面へ
const RECENT = 6;
function CardTalk({ talk }: { talk?: Talk }) {
  const c = useColors();
  const [text, setText] = useState('');
  if (!talk) return null;
  return <CardTalkBody talk={talk} text={text} setText={setText} c={c} />;
}
function CardTalkBody({ talk, text, setText, c }: { talk: Talk; text: string; setText: (t: string) => void; c: ReturnType<typeof useColors> }) {
  const t = useThread({ client: talk.client, bindingId: talk.bindingId, threadId: talk.threadId, push: talk.push, onToast: talk.onToast, onThread: id => talk.onStarted(id) });
  // 最初の発言（件の中身つき）は、自分が書いた一言（最後の段落）だけを出す。一言が無ければ出さない
  const shown = t.messages.flatMap((m, i) => {
    if (i !== 0 || m.role !== 'me' || !isCardStart(m.text)) return [m];
    const said = m.text.split('\n\n').pop()?.trim() ?? '';
    return said && said !== DEFAULT_ASK ? [{ ...m, text: said }] : [];
  }).slice(-RECENT);
  const send = async () => { if (await t.send(text.trim(), talk.start)) setText(''); };
  return (
    <Sec title={`この判断の話（${talk.name}）`}>
      <View style={{ gap: 8 }}>
        {!t.threadId ? <T style={{ fontSize: 12, color: c.sub }}>{`ここに書くと、判断の中身を添えて${talk.name}との話が始まります。決まったら、上で選んでください。`}</T> : null}
        {t.threadId && !t.ready ? <T style={{ fontSize: 12, color: c.sub }}>読んでいます…</T> : null}
        {shown.map(m => <Bubble key={m.id} m={m} />)}
        {t.thinking ? <T style={{ fontSize: 12.5, color: c.sub }}>{THINKING}</T> : null}
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'flex-end' }}>
          <TextInput value={text} onChangeText={setText} multiline maxLength={MAX_TEXT} placeholder={`${talk.name}に書く（キーボードのマイクで話して書ける）`} placeholderTextColor={c.sub}
            accessibilityLabel={`${talk.name}に書く`}
            style={{ flex: 1, minHeight: 38, maxHeight: 120, borderWidth: 1, borderColor: c.line, borderRadius: 18, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 8, color: c.ink, fontSize: 13, backgroundColor: c.screen }} />
          <Pressable onPress={send} disabled={t.sending || !text.trim()} accessibilityRole="button" accessibilityLabel={t.sending ? '送っています' : '送る'}
            style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center', opacity: t.sending || !text.trim() ? 0.45 : 1 }}>
            <T weight="bold" style={{ color: c.accentInk, fontSize: 15 }}>{t.sending ? '…' : '↑'}</T>
          </Pressable>
        </View>
        {t.threadId ? <Btn label="話を全部開く ›" onPress={() => talk.openFull(t.threadId)} /> : null}
      </View>
    </Sec>
  );
}

// ⑩ お知らせ（mock の renderNotice）: 聞いている事（題）・前提（要約）・節（すること は 2 行以上の時だけ番号つき）・詳しく・元を開く・あとで（受信箱に戻る。承認するまで残る）
function Notice({ card, onBack, onClose, talk }: { card: Card; onBack: () => void; onClose?: () => Promise<void>; talk?: Talk }) {
  const c = useColors();
  const open = card.sections.find(s => s.url)?.url;
  const [closing, setClosing] = useState(false);
  // 閉じてよいのは、翌日また出る形（日付つき）のお知らせだけ（古い plugin のお知らせを閉じると二度と出ないため）
  const canClose = !!onClose && typeof card.day === 'string';
  const close = async () => { if (!canClose || !onClose || closing) return; setClosing(true); try { await onClose(); } finally { setClosing(false); } };
  const lay = detailLayout(card);
  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 150, gap: GAP }} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        <Head card={card} />
        <AskBox text={lay.ask} />
        <Premise text={lay.premise} fold={lay.premiseFold} />
        {lay.outgoing ? <SendBox out={lay.outgoing} /> : null}
        {lay.sections.map((s, i) => (
          <Sec key={i} title={sectionTitle(s)}>
            <Lines s={s} />
          </Sec>
        ))}
        <MoreBox items={lay.details} />
      </ScrollView>
      <ActionBar>
        {open ? <Btn variant="primary" label={open.label} onPress={() => Linking.openURL(open.href)} /> : null}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {canClose ? <Btn style={{ flex: 1 }} label={closing ? '閉じています…' : '閉じる'} disabled={closing} onPress={close} /> : <Btn style={{ flex: 1 }} label="あとで" onPress={onBack} />}
          {talk ? <View style={{ flex: 1 }}><TalkButton talk={talk} label={`${talk.name}と話す`} /></View> : null}
        </View>
        <T style={{ fontSize: 11.5, color: c.sub, textAlign: 'center' }}>{canClose ? '閉じても、承認するまでは翌日また出ます' : 'お知らせは承認するまで受信箱に残る'}</T>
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
function SendBox({ out }: { out: Outgoing }) {
  const c = useColors();
  const fields = [{ label: '宛先', value: out.to }, { label: '件名', value: out.subject }].filter(f => f.value);
  return (
    <Sec title="送る物（承認すると、このまま送られます）" variant="warn">
      {fields.length ? <Kv fields={fields} /> : null}
      <View style={{ backgroundColor: c.screen, borderWidth: 1, borderColor: c.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 }}>
        <T selectable style={READ}>{out.body}</T>
      </View>
      {out.cut ? <T style={{ fontSize: 13, lineHeight: 20, color: c.urgent }}>本文は要約の上限（2000 字）で切れています。全文は担当と話して確かめてから承認してください</T> : null}
    </Sec>
  );
}

// 詳しく: 根拠・推奨理由・過去の近い判断・経緯・リンクは畳んだ箱の中（判断に要る物は上に出し、裏付けはここ）
function MoreBox({ items, links = [] }: { items: DetailItem[]; links?: { label: string; url: string }[] }) {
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
      {open ? links.map(l => <Btn key={l.url} label={l.label} onPress={() => Linking.openURL(l.url)} />) : null}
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
  const c = useColors();
  const [all, setAll] = useState(false);
  const pre = s.kind === 'outgoing' || s.kind === 'original';
  const long = !!clamp && !pre && isLongPremise(s.text);
  const cut = long && !all;
  return (
    <Sec title={sectionTitle(s)}>
      {s.fields?.length ? <Kv fields={s.fields} /> : null}
      {pre
        ? <View style={{ backgroundColor: c.screen, borderWidth: 1, borderColor: c.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 }}><T selectable style={READ}>{s.text}</T></View>
        : !s.text ? null : cut ? <T style={READ} numberOfLines={PREMISE_LINES}>{s.text}</T> : <Lines s={s} />}
      {long ? <Toggle open={all} onPress={() => setAll(v => !v)} label={all ? '畳む' : '続きを見る ›'} /> : null}
      {s.url ? <Btn label={s.url.label} onPress={() => Linking.openURL(s.url!.href)} /> : null}
    </Sec>
  );
}

// 承認の件の中身: 聞いている事 → 前提 → 送る物 → AI の推奨 → 残りの節 → 詳しく（ボタンは下の帯・押した後に起きる事を 1 行ずつ）
function Body({ card }: { card: Card }) {
  const lay = detailLayout(card);
  return (
    <>
      <Head card={card} />
      {lay.sections.filter(s => s.kind === 'caution').map((s, i) => <SectionView key={`c${i}`} s={s} />)}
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
  return <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 12, paddingTop: 6, paddingBottom: 12, backgroundColor: c.screen + 'f2', gap: 8 }}>{children}</View>;
};

function Approval({ card, onAct, talk }: { card: Card; onAct: OnAct; talk?: Talk }) {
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
  const to = detailLayout(card).outgoing?.to || card.sections.find(s => s.kind === 'outgoing')?.fields?.find(f => f.label === '宛先')?.value;
  const fx = approvalEffects(card, to ?? '');
  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: talk ? 230 : 180, gap: GAP }} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"><Body card={card} /><CardTalk talk={talk} /></ScrollView>
      <ActionBar>
        {/* 各ボタンの下に、押した後に起きる事を 1 行 */}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1, gap: 3 }}>
            <Btn label="却下する" variant="danger" onPress={() => open('reject')} />
            <T style={{ fontSize: 11.5, lineHeight: 16, color: c.sub, textAlign: 'center' }}>{fx.reject}</T>
          </View>
          <View style={{ flex: 1, gap: 3 }}>
            <Btn label={busy ? '送っています…' : '承認する'} variant="primary" onPress={() => (isGuarded(card) ? open('confirm') : run('approve'))} disabled={busy} />
            <T style={{ fontSize: 11.5, lineHeight: 16, color: c.sub, textAlign: 'center' }}>{fx.approve}</T>
          </View>
        </View>
        {talk ? <TalkButton quiet talk={talk} label={talk.threadId ? `${talk.name}との話を開く` : `決められない — ${talk.name}と話す`} /> : null}
      </ActionBar>
      <Sheet visible={sheet === 'confirm'} onClose={() => setSheet(null)}>
        <T weight="bold" style={{ fontSize: 15 }}>{card.risk === 'external-send' ? `自分の名前で${to ? ` ${to} に` : ''}送ります` : card.risk === 'money' ? 'お金がかかる判断を承認します' : '取り消せない判断を承認します'}</T>
        <T style={{ color: c.sub, fontSize: 12.5 }}>全文を確かめてから承認してください</T>
        {err ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
        <Btn label="承認する" variant="primary" disabled={busy} onPress={() => run('approve')} />
        <Btn label="やめる" onPress={() => setSheet(null)} />
      </Sheet>
      <Sheet visible={sheet === 'reject'} onClose={() => setSheet(null)}>
        <T weight="bold" style={{ fontSize: 15 }}>却下の理由（担当に返す）</T>
        {err ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
        <TextInput value={why} onChangeText={setWhy} multiline placeholder="例: 料金の段落を消して出し直して（キーボードのマイクで話して書ける）" placeholderTextColor={c.sub}
          style={{ minHeight: 70, maxHeight: 160, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 8, backgroundColor: c.screen, color: c.ink, fontSize: 13, textAlignVertical: 'top' }} />
        <Btn label={busy ? '送っています…' : why.trim() ? '却下する' : '理由を書くと送れます'} variant="danger" disabled={busy || !why.trim()} onPress={() => run('reject', { note: why.trim() })} />
        <Btn label="やめる" onPress={() => setSheet(null)} />
      </Sheet>
    </View>
  );
}

// 選択肢を 1 回押したら送る（2026-11-13 の決定）。理由が要る操作は理由の欄、外への送信・お金・取り消せない件は確かめを挟む。
// 送っている間は押した選択肢に「送っています…」を出し、ほかは押せなくする。失敗は App が知らせに出す。
function Choice({ card, onAct, talk, onBack }: { card: Card; onAct: OnAct; talk?: Talk; onBack?: () => void }) {
  const c = useColors();
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<string | null>(null);
  const [sheet, setSheet] = useState<{ step: 'note' | 'confirm'; opt: CardOption } | null>(null);
  const [why, setWhy] = useState('');
  const [answer, setAnswer] = useState(''); // 選択肢が 0 個の時の、文で答える欄
  const missing = (card.inputs ?? []).some(i => i.required && !inputs[i.id]?.trim());
  const { opts, textAnswer, common } = choiceLayout(card);
  const rec = recommendedId(card);
  // 並び（layout.ts）: 聞いている事（brief の決めてほしい事、無ければ題）→ 前提（要約の見出しの前の文・3 行で畳む）→ 選択肢 → 詳しく（経緯・根拠・過去の判断）
  // 節は brief があれば詳細（body）を除き、要約・聞いている事と重なる行を落とした物。送る本文は送る物の箱へ
  const lay = detailLayout(card);
  const secs = lay.sections;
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
      <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 24, gap: GAP }} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        {/* 開いた最初の画面で 何を聞いているか・選択肢・推奨 が目に入る並び（TestFlight の指摘 F1・F2・F5・2026-12-04 の画面の写し）:
            聞いている事 → 前提（3 行で畳む）→ 選択肢（推奨を一番上・押した後に起きる事を 1 行）→ 送る物 → 詳しく（経緯・根拠・過去の判断）→ 担当と話す */}
        <Head card={card} />
        {card.sections.filter(s => s.kind === 'caution').map((s, k) => <SectionView key={k} s={s} />)}
        <AskBox text={lay.ask} />
        <Premise text={lay.premise} fold={lay.premiseFold} />
        {/* 前提（問い・詳細・選択肢の説明）は、押すボタンより上に出す（何を聞いているか分かってから押す・裁定 L62cb3004）。長くなりうる節（送る本文・元の文など）はボタンの下 */}
        {secs.filter(isPremiseSection).map((s, k) => <SectionView key={k} s={s} clamp />)}
        {showRecommendationText(card) ? <Sec title="AI の推奨" variant="rec"><T>{card.recommendation}</T></Sec> : null}
        {textAnswer ? (
          // 選択肢が 0 個: 「押すと決まります」の空の枠は出さず、文で答える欄を前に出す（ボタンでなく文で答えると分かるよう一言を添える）
          <Sec title={TEXT_ANSWER_TITLE} variant="rec">
            <View style={{ gap: 8 }}>
              <T style={{ fontSize: 12, color: c.sub }}>この判断には押す選択肢が付いていません。答えを書いて送ると担当に届きます。</T>
              <TextInput value={answer} onChangeText={setAnswer} multiline maxLength={MAX_TEXT} accessibilityLabel={TEXT_ANSWER_TITLE}
                placeholder="答えを書く（キーボードのマイクで話して書ける）" placeholderTextColor={c.sub}
                style={{ minHeight: 70, maxHeight: 160, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 8, backgroundColor: c.screen, color: c.ink, fontSize: 13, textAlignVertical: 'top' }} />
              {/* シートを開かずに送った時の失敗は、欄の近くに出す（シートの中の文は見えない） */}
              {err && !sheet ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
              <Btn variant="primary" label={sending === textAnswer.id ? '送っています…' : answer.trim() ? '答えを送る' : '書くと送れます'} disabled={!!sending || !answer.trim()}
                onPress={() => send(textAnswer.id, { note: answer.trim() })} />
            </View>
          </Sec>
        ) : null}
        {opts.length ? (card.inputs ?? []).map(i => (
          <Sec key={i.id} title={inputTitle(i)}>
            <TextInput value={inputs[i.id] ?? ''} onChangeText={t => setInputs(v => ({ ...v, [i.id]: t }))} multiline maxLength={i.maxLength}
              placeholder={inputPlaceholder(i)} placeholderTextColor={c.sub} accessibilityLabel={inputTitle(i)}
              style={{ minHeight: 70, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 8, backgroundColor: c.screen, color: c.ink, fontSize: 13, textAlignVertical: 'top' }} />
          </Sec>
        )) : null}
        {opts.length ? (
          <Sec title="押すと決まります" variant="rec">
            <View style={{ gap: 8 }}>
              {missing ? <T style={{ fontSize: 12, color: c.urgent }}>上の必須の欄を書くと押せます</T> : null}
              {/* 推奨は一番上・目立つ枠で「（推奨）」を先頭に。ボタンの下に、選ぶとどうなるかの一行（description） */}
              {opts.map(o => (
                <Opt key={o.id} label={sending === o.id ? '送っています…' : optionLabel(o, o.id === rec)}
                  note={optionDescription(card, o) || undefined} emphasis={o.id === rec}
                  selected={sending === o.id} disabled={missing || !!sending} onPress={() => press(o)} />
              ))}
              {err && !sheet ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
            </View>
          </Sec>
        ) : null}
        {common.length ? (
          <Sec title="選択肢のどれでもない時">
            <View style={{ gap: 8 }}>
              {common.map(a => <Btn key={a.id} label={sending === a.id ? '送っています…' : a.label} disabled={!!sending} onPress={() => press({ id: a.id, label: a.label })} />)}
            </View>
          </Sec>
        ) : null}
        {isOutsideCard(card) && onBack ? <Btn label="後で" onPress={onBack} /> : null}
        {lay.outgoing ? <SendBox out={lay.outgoing} /> : null}
        {secs.filter(isAfterSection).map((s, k) => <SectionView key={k} s={s} />)}
        <MoreBox items={lay.details} links={card.links} />
        <TalkButton quiet talk={talk} />
        <CardTalk talk={talk} />
      </ScrollView>
      <Sheet visible={sheet?.step === 'confirm'} onClose={() => setSheet(null)}>
        <T weight="bold" style={{ fontSize: 15 }}>{`「${sheet?.opt.label ?? ''}」で決めます`}</T>
        <T style={{ color: c.sub, fontSize: 12.5 }}>{card.risk === 'external-send' ? '外へ送られる判断です。全文を確かめてから押してください' : card.risk === 'money' ? 'お金がかかる判断です' : '取り消せない判断です'}</T>
        {err ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
        <Btn label={sending ? '送っています…' : `「${sheet?.opt.label ?? ''}」で決める`} variant="primary" disabled={!!sending} onPress={() => sheet && send(sheet.opt.id, { inputs })} />
        <Btn label="やめる" onPress={() => setSheet(null)} />
      </Sheet>
      <Sheet visible={sheet?.step === 'note'} onClose={() => setSheet(null)}>
        <T weight="bold" style={{ fontSize: 15 }}>{`「${sheet?.opt.label ?? ''}」の理由（担当に返す${optNote ? '・書かなくてよい' : ''}）`}</T>
        {err ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
        <TextInput value={why} onChangeText={setWhy} multiline placeholder="例: 今回は見送る。来月もう一度出して（キーボードのマイクで話して書ける）" placeholderTextColor={c.sub}
          style={{ minHeight: 70, maxHeight: 160, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 8, backgroundColor: c.screen, color: c.ink, fontSize: 13, textAlignVertical: 'top' }} />
        <Btn label={sending ? '送っています…' : why.trim() ? `「${sheet?.opt.label ?? ''}」で送る` : optNote ? '理由を書かずに送る' : '理由を書くと送れます'} variant="danger" disabled={!!sending || (!optNote && !why.trim())}
          onPress={() => sheet && send(sheet.opt.id, { note: why.trim(), inputs })} />
        <Btn label="やめる" onPress={() => setSheet(null)} />
      </Sheet>
    </View>
  );
}

// 外の質問の 2〜4 問（mock: 外の仕組みの「スマホ」の 1 問 1 画面）。選択肢の大きいボタン（推奨の印）・その他（文字）・後で・次へ。
// 最後の問いで「答えを送る」: 全部の問いがそろった時だけ押せる（足りない問いへ戻れる）。送るのは 1 回だけ
function Questions({ card, onAct, onBack, talk }: { card: Card; onAct: OnAct; onBack: () => void; talk?: Talk }) {
  const c = useColors();
  const qs = card.questions ?? [];
  const [i, setI] = useState(0);
  const [picks, setPicks] = useState<Picks>({});
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const lock = useRef(false);
  const q = qs[Math.min(i, qs.length - 1)];
  const p = pickOf(picks, q);
  const missing = missingOf(qs, picks);
  const last = i >= qs.length - 1;
  const send = async () => {
    if (lock.current || missing.length) return;
    lock.current = true; setSending(true); setErr(null);
    try { const r = await onAct(ANSWERS_ACTION, { inputs: answerInputs(qs, picks) }); if (!r.ok) setErr(r.message); } finally { lock.current = false; setSending(false); }
  };
  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 160, gap: 10 }} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        <Head card={card} />
        <T style={{ fontSize: 12, color: c.sub }}>{`質問 ${i + 1} / ${qs.length}${missing.length ? `・あと ${missing.length} 問` : '・全部そろいました'}`}</T>
        <Sec title={q.multiSelect ? '質問（複数を選べる）' : '質問'}>
          <T weight="bold" style={{ fontSize: 15 }}>{q.text}</T>
          {q.help ? <T selectable style={{ fontSize: 12.5, color: c.sub }}>{q.help}</T> : null}
        </Sec>
        <View style={{ gap: 8 }}>
          {q.options.map((o, k) => (
            <Opt key={o.id} label={`${k + 1}. ${o.label}${q.recommended === o.id ? '（推奨）' : ''}`}
              note={[q.recommended === o.id ? 'AI の推奨' : '', o.description ?? ''].filter(Boolean).join('・') || undefined}
              selected={p.sel.includes(o.id)} disabled={sending} onPress={() => setPicks(v => toggle(v, q, o.id))} />
          ))}
        </View>
        {q.allowFreeText ? (
          <Sec title={q.freeLabel || 'その他（自分の言葉で答える）'}>
            <TextInput value={p.free} onChangeText={t => setPicks(v => setFree(v, q, t))} multiline maxLength={5000} placeholder={q.freePlaceholder || '答えを書く（キーボードのマイクで話して書ける）'} placeholderTextColor={c.sub}
              style={{ minHeight: 60, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 8, backgroundColor: c.screen, color: c.ink, fontSize: 14, textAlignVertical: 'top' }} />
          </Sec>
        ) : null}
        {card.sections.filter(s => s.kind === 'steps').map((s, k) => <SectionView key={k} s={s} />)}
      </ScrollView>
      <ActionBar>
        {err ? <T style={{ color: c.urgent, fontSize: 12.5 }}>{err}</T> : null}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Btn style={{ flex: 1 }} label={i > 0 ? '前へ' : '後で'} disabled={sending} onPress={() => (i > 0 ? setI(i - 1) : onBack())} />
          {last
            ? <Btn style={{ flex: 2 }} variant="primary" label={sending ? '送っています…' : missing.length ? `あと ${missing.length} 問` : '答えを送る'} disabled={sending || !!missing.length} onPress={send} />
            : <Btn style={{ flex: 2 }} variant="primary" label="次へ" disabled={sending} onPress={() => setI(i + 1)} />}
        </View>
        {last && missing.length ? <Btn label={`まだの問い（${missing[0] + 1} 問目）へ`} onPress={() => setI(missing[0])} /> : null}
        {i === 0 ? null : <Btn label="後で" disabled={sending} onPress={onBack} />}
        {talk ? <TalkButton talk={talk} quiet label={talk.threadId ? `${talk.name}との話を開く` : `決められない — ${talk.name}と話す`} /> : null}
      </ActionBar>
    </View>
  );
}
