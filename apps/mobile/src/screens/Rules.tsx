// 業務ルール（mock docs/mocks/mobile-board-history-rules.html の「業務ルール」・2026-11-27 承認。Web は docs/mocks/business-rules.html）。
// 「会社」のタブ → 業務ルール。判断のルールと定期実行を同じ一覧に並べ、絞り込みはボードと同じ「折りたたみ＋選んだ物だけのチップ 1 行」。
// 押すと 1 つが開き、直して保存すると新しいバージョンになる。履歴から前のバージョンに戻せる（その 1 つだけ）。「秘書に頼んで作る」は秘書の課題を作る。
// 保存はアプリの本人の名義（通知の中継の口）。照合はアプリでは行わない。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, TextInput, View } from 'react-native';
import type { NotifyClient, RuleItem, RuleVersion, RulesPage, Routine } from '../notify/client';
import {
  ALL_AGENTS, ALWAYS_NOTE, ASK_EDIT_TITLE, ASK_HINT, ASK_TITLE, CATCH_UP, CONCURRENCY, DAMAGED, DAY_NAMES, DAY_ORDER, DAY_PRESETS, EMPTY, FREQS, GROUPS, MINUTES,
  RULES_LEAD, RULES_UNAVAILABLE, RULE_GONE, TIMING_LABEL, TYPE_LABEL, VERSION_NO_RULE, agentName, agentNames, checkEdit, closeLabel, draftOf, editCron, editOf,
  emptyFilter, filterButton, filterSize, itemSub, itemTags, newEdit, nextPreview, noFilterNote, openedVersionToast, options, saveLabel, savedToast, schedText,
  selectedChips, shortAt, toggle, toggleAgent, toggleDay, toggleSource, unknownAgentLabel, unknownAgents, versionEdit, versionLine, visible, withFreq, withSched,
  type Edit, type Filter, type ItemTag, type ItemType,
} from '../rules/logic';
import { useColors } from '../theme';
import { Btn, Opt, Sec, Sheet, T } from '../ui';
import { FChip } from './Board';

function Tag({ t }: { t: ItemTag }) {
  const c = useColors();
  const fg = t.tone === 'rule' ? c.accent : t.tone === 'routine' ? c.sns : t.tone === 'on' ? c.ok : t.tone === 'off' ? c.warn : c.sub;
  return <View style={{ borderRadius: 6, paddingHorizontal: 6, backgroundColor: fg + '22' }}><T style={{ fontSize: 10.5, lineHeight: 17, color: fg }}>{t.label}</T></View>;
}

// 一覧（mock の rulesHtml）
export function Rules({ client, bindingId, filter, onFilter, onPage, onOpen, onAsk, onToast }: {
  client: NotifyClient; bindingId: string; filter: Filter; onFilter: (f: Filter) => void; onPage: (p: RulesPage | null) => void;
  onOpen: (x: RuleItem) => void; onAsk: () => void; onToast: (m: string) => void;
}) {
  const c = useColors();
  const [page, setPage] = useState<RulesPage | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable' | 'failed'>('loading');
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState(false);
  // 読めなかった時は前の一覧を残し、知らせを出す
  const load = async () => {
    try {
      const p = await client.listRules(bindingId);
      if (!p) { setState('unavailable'); onPage(null); return; } // 口が無い時は親の古い一覧も消す（「＋ 手で作る」を出さない）
      setPage(p); onPage(p); setState('ready');
    } catch { setState(s => (s === 'ready' ? s : 'failed')); onToast('業務ルールを読めませんでした。引いてもう一度'); }
  };
  useEffect(() => { setPage(null); onPage(null); setState('loading'); load(); }, [bindingId]);
  const pull = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  if (state === 'unavailable') return (
    <ScrollView automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: 24 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} />}>
      <T style={{ textAlign: 'center', color: c.sub }}>{RULES_UNAVAILABLE}</T>
    </ScrollView>
  );
  if (state === 'failed') return <View style={{ padding: 24, gap: 10 }}><T style={{ textAlign: 'center', color: c.sub }}>業務ルールを読めませんでした</T><Btn label="もう一度読む" onPress={() => { setState('loading'); load(); }} /></View>;
  if (!page) return null;

  const list = visible(page.items, filter);
  const chips = selectedChips(page, filter);
  const n = filterSize(filter);
  return (
    <View style={{ flex: 1 }}>
      <ScrollView automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 80, gap: 8 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} />}>
        <T style={{ fontSize: 12.5, color: c.sub }}>{RULES_LEAD}</T>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <FChip label={filterButton(open, n)} on={open || n > 0} onPress={() => setOpen(o => !o)} a11y={open ? '絞り込みを閉じる' : '絞り込みを開く'} />
          <ScrollView automaticallyAdjustKeyboardInsets horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
            {chips.length ? <>
              {chips.map(s => <FChip key={`${s.g}:${s.v}`} label={s.label} on x onPress={() => onFilter(toggle(filter, s.g, s.v))} a11y={`${s.label} を外す`} />)}
              <FChip label="全部外す" onPress={() => onFilter(emptyFilter())} />
            </> : <T style={{ fontSize: 12, color: c.sub }}>{noFilterNote(list.length)}</T>}
          </ScrollView>
        </View>
        {open ? (
          <Sec>
            {GROUPS.map(g => {
              const os = options(page, filter, g.key);
              if (!os.length) return null;
              return (
                <View key={g.key} style={{ gap: 4 }}>
                  <T weight="bold" style={{ fontSize: 11.5, color: c.sub }}>{g.label}</T>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {os.map(o => <FChip key={o.v} label={o.label} n={o.n} on={o.on} onPress={() => onFilter(toggle(filter, g.key, o.v))} />)}
                  </View>
                </View>
              );
            })}
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <Btn small label="全部外す" onPress={() => onFilter(emptyFilter())} />
              <Btn small variant="primary" label={closeLabel(list.length)} onPress={() => setOpen(false)} />
            </View>
          </Sec>
        ) : null}
        {list.map(x => (
          <Pressable key={`${x.type}:${x.id}`} onPress={() => onOpen(x)} accessibilityRole="button" accessibilityLabel={`${x.title}（${TYPE_LABEL[x.type]}）を開く`}
            style={({ pressed }) => ({ backgroundColor: c.card, borderWidth: 1, borderColor: c.line, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, gap: 4, opacity: pressed ? 0.7 : 1 })}>
            <T weight="bold" style={{ fontSize: 13.5, lineHeight: 20 }}>{x.title}</T>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>{itemTags(page, x).map((t, i) => <Tag key={`${i}:${t.label}`} t={t} />)}</View>
            <T style={{ fontSize: 11.5, color: c.sub }}>{itemSub(x)}</T>
          </Pressable>
        ))}
        {!list.length ? <T style={{ textAlign: 'center', color: c.sub, paddingVertical: 16 }}>{EMPTY}</T> : null}
      </ScrollView>
      <View style={{ position: 'absolute', right: 14, bottom: 12 }}>
        <Btn variant="primary" label={`＋ ${ASK_TITLE}`} onPress={onAsk} style={{ paddingHorizontal: 16, borderRadius: 999 }} />
      </View>
    </View>
  );
}

function Label({ children }: { children: ReactNode }) {
  const c = useColors();
  return <T style={{ fontSize: 12, color: c.sub, marginTop: 6 }}>{children}</T>;
}
function Field({ value, onChange, multiline, placeholder, a11y, numeric, width }: { value: string; onChange: (s: string) => void; multiline?: boolean; placeholder?: string; a11y: string; numeric?: boolean; width?: number }) {
  const c = useColors();
  return (
    <TextInput value={value} onChangeText={onChange} multiline={multiline} placeholder={placeholder} placeholderTextColor={c.sub} accessibilityLabel={a11y}
      keyboardType={numeric ? 'number-pad' : 'default'}
      style={{ borderWidth: 1, borderColor: c.line, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: c.card, color: c.ink, fontSize: 14,
        ...(multiline ? { minHeight: 120, textAlignVertical: 'top', lineHeight: 21 } : {}), ...(width ? { width } : {}) }} />
  );
}
type ScrollRef = ScrollView; // 型の別名（app-keyboard.test.mjs は型の引数の山括弧も画面の部品として見るため）
const Row = ({ children }: { children: ReactNode }) => <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{children}</View>;

// 1 つを開いた画面（mock の editorHtml）。item が null は手で作る
export function RuleEditor({ client, bindingId, item, type, page, secretaryId, onSaved, onReplace, onAsk, onCancel, onToast }: {
  client: NotifyClient; bindingId: string; item: RuleItem | null; type: ItemType; page: RulesPage; secretaryId?: string;
  onSaved: () => void; onReplace: (x: RuleItem | null) => void; onAsk: (x: RuleItem) => void; onCancel: () => void; onToast: (m: string) => void;
}) {
  const c = useColors();
  const isNew = !item;
  const [e, setE] = useState<Edit>(() => (item ? editOf(item) : newEdit(type, page, secretaryId)));
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [hist, setHist] = useState<RuleVersion[] | null | 'none' | 'gone'>(null); // 'none' は口がまだ無い・'gone' は消されている
  const [fromVersion, setFromVersion] = useState<number | null>(null); // 前の版の中身を欄に開いた時の版の番号
  const scroll = useRef<ScrollRef>(null);
  useEffect(() => {
    if (!item) return;
    client.ruleHistory(bindingId, item).then(h => setHist(h ?? 'none'), () => { setHist('none'); onToast('履歴を読めませんでした'); });
  }, [item?.id]);

  const save = async () => {
    if (item?.damaged) { onToast(DAMAGED); return; }
    const bad = checkEdit(e, isNew);
    if (bad) { onToast(bad); return; }
    setBusy(true);
    const draft = draftOf(e, isNew);
    let r: Awaited<ReturnType<NotifyClient['saveRule']>>;
    try { r = item ? await client.saveRule(bindingId, item, draft) : await client.createRule(bindingId, draft); } catch { r = { ok: false, message: '保存できませんでした。もう一度' }; }
    setBusy(false);
    if (!r.ok) { if (r.conflict) setConflict(true); onToast(r.message); return; }
    onToast(savedToast(r.item, agentNames(page, r.item), isNew));
    onSaved();
  };
  const reloadLatest = async () => {
    if (!item) return;
    try {
      const p = await client.listRules(bindingId);
      const x = p?.items.find(i => i.id === item.id && i.type === item.type) ?? null;
      if (!x) onToast('このルールはもう一覧にありません');
      onReplace(x);
    } catch { onToast('読み直せませんでした。もう一度'); }
  };
  // 「このバージョンに戻す」: その版の中身を欄に開くだけ（書かない・mock 803 行）。人が見て直して「保存」で、今の版の hash を付けた普通の保存で書く
  const openVersion = async (v: RuleVersion) => {
    if (!item) return;
    setBusy(true);
    const r = await client.ruleAtVersion(bindingId, item, v.versionId).catch(() => ({ ok: false as const, message: '版の中身を読めませんでした。もう一度' }));
    setBusy(false);
    if (!r.ok) { onToast(r.message); return; }
    if ('deleted' in r) { onToast(VERSION_NO_RULE); return; }
    if (r.item.damaged) { onToast(DAMAGED); return; }
    setE(versionEdit(r.item, v)); setFromVersion(v.version);
    scroll.current?.scrollTo({ y: 0, animated: true });
    onToast(openedVersionToast(v));
  };
  const runNow = async (x: Routine) => {
    const r = await client.runRoutine(bindingId, x).catch(() => ({ ok: false as const, message: '動かせませんでした。もう一度' }));
    onToast(r.ok ? '今すぐ 1 回動かしました' : r.message);
  };

  const common = <>
    <Label>タイトル</Label>
    <Field value={e.title} onChange={t => setE({ ...e, title: t })} a11y="タイトル" />
    <Label>中身（指示の内容）</Label>
    <Field value={e.body} onChange={t => setE({ ...e, body: t })} multiline a11y="中身（指示の内容）" />
  </>;
  const sources = <>
    <Label>情報源</Label>
    <Row>{[...new Set([...page.sources, ...e.sources])].map(s => <FChip key={s} label={s} on={e.sources.includes(s)} onPress={() => setE(toggleSource(e, s))} />)}</Row>
  </>;
  const note = <>
    <Label>何を変えたか（履歴に残る一行・空なら「{isNew ? 'iPhone で作った' : 'iPhone で直した'}」）</Label>
    <Field value={e.note} onChange={t => setE({ ...e, note: t.replace(/\n/g, ' ') })} a11y="何を変えたか" />
  </>;
  const history = item ? (
    <View style={{ gap: 6, marginTop: 10 }}>
      <T weight="bold" style={{ fontSize: 12, color: c.sub }}>履歴</T>
      {hist === null ? <T style={{ fontSize: 12, color: c.sub }}>読んでいます</T>
        : hist === 'none' ? <T style={{ fontSize: 12, color: c.sub }}>履歴はまだ読めません</T>
        : hist === 'gone' ? <T style={{ fontSize: 12, color: c.urgent }}>{RULE_GONE}</T>
        : hist.map(v => (
          <View key={v.versionId} style={{ gap: 2 }}>
            <T style={{ fontSize: 12.5 }}>{versionLine(v)}{v.current ? '（今のバージョン）' : ''}</T>
            {v.note ? <T style={{ fontSize: 12, color: c.sub }}>{`— ${v.note}`}</T> : null}
            {!v.current && !v.deleted ? <Btn small label="このバージョンに戻す" disabled={busy || !!item?.damaged} onPress={() => openVersion(v)} style={{ alignSelf: 'flex-start' }} /> : null}
          </View>
        ))}
    </View>
  ) : <T style={{ fontSize: 12, color: c.sub, marginTop: 10 }}>保存するとバージョン 1 になります</T>;

  let fields: ReactNode;
  if (e.type === 'rule') {
    const kindLabel = page.kinds.find(k => k.key === e.kind)?.label ?? e.kind;
    fields = <>
      {common}
      <Label>使うタイミング</Label>
      {(['always', 'on-demand'] as const).map(t => <Opt key={t} label={TIMING_LABEL[t]} selected={e.timing === t} onPress={() => setE({ ...e, timing: t })} />)}
      <Label>使う担当</Label>
      <Row>
        <FChip label={ALL_AGENTS} on={!e.agents.length} onPress={() => setE(toggleAgent(e, null))} />
        {page.agents.map(a => <FChip key={a.id} label={a.name} on={e.agents.includes(a.id)} onPress={() => setE(toggleAgent(e, a.id))} />)}
        {/* 一覧に無い担当（消された担当など）も出し、押すと外せる */}
        {unknownAgents(page, e.agents).map(id => <FChip key={`?${id}`} label={unknownAgentLabel(id)} on x onPress={() => setE(toggleAgent(e, id))} a11y={`${unknownAgentLabel(id)} を外す`} />)}
      </Row>
      {sources}
      <Label>分類</Label>
      {isNew && page.kinds.length ? <Row>{page.kinds.map(k => <FChip key={k.key} label={k.label} on={e.kind === k.key} onPress={() => setE({ ...e, kind: k.key })} />)}</Row>
        : <T style={{ fontSize: 13 }}>{kindLabel || '—'}</T>}
      {e.routes?.length ? <T style={{ fontSize: 12, color: c.sub }}>{`回し先 ${e.routes.length} 件（Web の画面で直す・ここでは変えずに残す）`}</T> : null}
      {note}
      {item ? <Btn small label={ASK_EDIT_TITLE} onPress={() => onAsk(item)} style={{ alignSelf: 'flex-start', marginTop: 8 }} /> : null}
      {history}
      <View style={{ backgroundColor: c.warn + '22', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, marginTop: 10 }}><T style={{ fontSize: 12, color: c.warn }}>{ALWAYS_NOTE}</T></View>
    </>;
  } else {
    const s = e.sched;
    const setS = (n: typeof s) => setE(withSched(e, n)); // 間隔の欄を触った（ここから cron を画面の欄から作る）
    const daysOn = s.freq === 'hourly' || s.freq === 'daily' || s.freq === 'weekly';
    const cur = item?.type === 'routine' ? item : null;
    fields = <>
      {common}
      <Label>使う担当（1 人）</Label>
      <Row>{page.agents.map(a => <FChip key={a.id} label={a.name} on={e.agentId === a.id} onPress={() => setE({ ...e, agentId: a.id })} />)}</Row>
      {e.agentId && !page.agents.some(a => a.id === e.agentId) ? <T style={{ fontSize: 12, color: c.sub }}>{`今の担当: ${agentName(page, e.agentId)}`}</T> : null}
      <Label>状態</Label>
      <Row>
        <FChip label="動かす" on={e.status === 'active'} onPress={() => setE({ ...e, status: 'active' })} />
        <FChip label="止める" on={e.status === 'paused'} onPress={() => setE({ ...e, status: 'paused' })} />
      </Row>
      {sources}
      <T weight="bold" style={{ fontSize: 12, color: c.sub, marginTop: 12 }}>実行のタイミング</T>
      <Label>間隔</Label>
      <Row>{FREQS.map(f => <FChip key={f.key} label={f.label} on={s.freq === f.key} onPress={() => setS(withFreq(s, f.key))} />)}</Row>
      {daysOn ? <>
        <Label>曜日</Label>
        <Row>{DAY_ORDER.map(d => (
          <Pressable key={d} onPress={() => setS(toggleDay(s, d))} accessibilityRole="button" accessibilityState={{ selected: s.days.includes(d) }} accessibilityLabel={`${DAY_NAMES[d]}曜`}
            style={{ width: 38, height: 38, borderRadius: 19, borderWidth: 1, borderColor: s.days.includes(d) ? c.sns : c.line, backgroundColor: s.days.includes(d) ? c.sns : c.card, alignItems: 'center', justifyContent: 'center' }}>
            <T style={{ fontSize: 13, color: s.days.includes(d) ? '#fff' : c.ink }}>{DAY_NAMES[d]}</T>
          </Pressable>
        ))}</Row>
        <Row>{DAY_PRESETS.map(p => <Btn key={p.label} small label={p.label} onPress={() => setS({ ...s, days: [...p.days] })} />)}</Row>
      </> : null}
      {s.freq === 'hourly' ? <>
        <Label>毎時の何分</Label>
        <Row>{MINUTES.map(m => <FChip key={m} label={String(m)} on={s.min === m} onPress={() => setS({ ...s, min: m })} />)}</Row>
        <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <View><Label>何時から</Label><Field numeric width={70} value={String(s.h1)} onChange={t => setS({ ...s, h1: Number(t.replace(/\D/g, '') || 0) })} a11y="何時から" /></View>
          <View><Label>何時まで</Label><Field numeric width={70} value={String(s.h2)} onChange={t => setS({ ...s, h2: Number(t.replace(/\D/g, '') || 0) })} a11y="何時まで" /></View>
        </View>
      </> : null}
      {s.freq === 'daily' || s.freq === 'weekly' || s.freq === 'monthly' ? (
        <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          {s.freq === 'monthly' ? <View><Label>何日（1〜28）</Label><Field numeric width={70} value={String(s.dom)} onChange={t => setS({ ...s, dom: Number(t.replace(/\D/g, '') || 0) })} a11y="何日" /></View> : null}
          <View><Label>時刻</Label><Field width={90} value={s.time} onChange={t => setS({ ...s, time: t })} placeholder="09:00" a11y="時刻" /></View>
        </View>
      ) : null}
      {s.freq === 'cron' ? <><Label>cron の形（分 時 日 月 曜日）</Label><Field value={s.cron} onChange={t => setS({ ...s, cron: t })} placeholder="例: 0 9 * * 1-5" a11y="cron の形" /></> : null}
      <Label>時間帯</Label>
      <T style={{ fontSize: 13 }}>{e.timezone}</T>
      <View style={{ backgroundColor: c.sns + '1c', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, marginTop: 8, gap: 2 }}>
        <T style={{ fontSize: 12.5, color: c.sns }}>{`${schedText(s)} に動きます。次は ${nextPreview(e, cur)}。`}</T>
        <T style={{ fontSize: 11.5, color: c.sns }}>{`本体に入る形: ${editCron(e) || '（まだ空）'}・${e.timezone}`}</T>
      </View>
      <T weight="bold" style={{ fontSize: 12, color: c.sub, marginTop: 12 }}>前の回が終わっていない時・止まっていた間</T>
      <Label>前の回がまだ動いている時</Label>
      {CONCURRENCY.map(o => <Opt key={o.key} label={o.label} selected={e.concurrency === o.key} onPress={() => setE({ ...e, concurrency: o.key })} />)}
      <Label>止まっていた間の回</Label>
      {CATCH_UP.map(o => <Opt key={o.key} label={o.label} selected={e.catchUp === o.key} onPress={() => setE({ ...e, catchUp: o.key })} />)}
      {cur ? <>
        <T style={{ fontSize: 12, color: c.sub, marginTop: 8 }}>{`前の実行: ${[shortAt(cur.lastRunAt), cur.lastRunStatus].filter(Boolean).join(' ') || 'まだ無い'}`}</T>
        <Btn small label="今すぐ 1 回動かす" onPress={() => runNow(cur)} style={{ alignSelf: 'flex-start', marginTop: 6 }} />
      </> : null}
      {note}
      {item ? <Btn small label={ASK_EDIT_TITLE} onPress={() => onAsk(item)} style={{ alignSelf: 'flex-start', marginTop: 8 }} /> : null}
      {history}
    </>;
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView ref={scroll} automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 24, gap: 4 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        {item?.damaged ? <Sec variant="warn"><T style={{ fontSize: 13 }}>{DAMAGED}</T></Sec> : null}
        {fromVersion !== null ? <Sec variant="rec"><T style={{ fontSize: 13 }}>{`バージョン ${fromVersion} の中身を開いています。保存すると新しいバージョンとして戻ります（まだ書いていません）`}</T></Sec> : null}
        {conflict ? (
          <Sec variant="warn">
            <T style={{ fontSize: 13 }}>ほかの人が直しました。保存していません。</T>
            <Btn small label="最新を読み直す（書きかけは消えます）" onPress={reloadLatest} style={{ alignSelf: 'flex-start' }} />
          </Sec>
        ) : null}
        {fields}
      </ScrollView>
      <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.card }}>
        <Btn label="取り消す" onPress={onCancel} style={{ flex: 1 }} />
        <Btn variant="primary" label={busy ? '送っています' : saveLabel(isNew)} disabled={busy || !!item?.damaged} onPress={save} style={{ flex: 2 }} />
      </View>
    </View>
  );
}

// 秘書に頼む（一覧の「＋ 秘書に頼んで作る」・開いた画面の「秘書に直させる」）。送ると秘書の課題ができ、案は秘書の話か受信箱に届く
export function AskSheet({ visible, item, busy, onSend, onClose }: { visible: boolean; item: RuleItem | null; busy: boolean; onSend: (text: string) => void; onClose: () => void }) {
  const c = useColors();
  const [text, setText] = useState('');
  useEffect(() => { if (visible) setText(''); }, [visible, item?.id]);
  return (
    <Sheet visible={visible} onClose={onClose}>
      <T weight="bold" style={{ fontSize: 15 }}>{item ? ASK_EDIT_TITLE : ASK_TITLE}</T>
      {item ? <T style={{ fontSize: 12.5, color: c.sub }}>{`${TYPE_LABEL[item.type]}: ${item.title}`}</T> : null}
      <T style={{ fontSize: 12.5, color: c.sub }}>{ASK_HINT}</T>
      <Field value={text} onChange={setText} multiline placeholder={item ? 'どう直したいか' : '例: 請求書のメールが来たら、金額と期日を事務担当が台帳に書く'} a11y="秘書に頼むこと" />
      <Btn variant="primary" label={busy ? '送っています' : '秘書に頼む'} disabled={busy || !text.trim()} onPress={() => onSend(text)} />
      <Btn label="閉じる" onPress={onClose} />
    </Sheet>
  );
}

// 手で作る（右上の「＋ 手で作る」）: 種類を選ぶ
export function NewRuleSheet({ visible, onPick, onClose }: { visible: boolean; onPick: (t: ItemType) => void; onClose: () => void }) {
  return (
    <Sheet visible={visible} onClose={onClose}>
      <T weight="bold" style={{ fontSize: 15 }}>手で作る</T>
      <Opt label={`${TYPE_LABEL.rule} ›`} selected={false} onPress={() => onPick('rule')} />
      <Opt label={`${TYPE_LABEL.routine} ›`} selected={false} onPress={() => onPick('routine')} />
      <Btn label="閉じる" onPress={onClose} />
    </Sheet>
  );
}
