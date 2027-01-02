import {regularThreads} from '../chat/taskScope';
import appConfig from '../../app.json';
import { useEffect, useRef, useState } from 'react';
import { View, TextInput, Pressable, ScrollView, Image, useWindowDimensions } from 'react-native';
import { useColors } from '../theme';
import { T, Sheet, Btn } from '../ui';
import type { ChatMessage, NotifyClient, Routine, RuleDraft } from '../notify/client';
import type { Tasks } from '../tasks/useTasks';
import type { TItem } from '../tasks/logic';
import { timeLabel } from '../tasks/logic';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { originatingRequest, weeklyMatch, paper, brief, references, schedule, parentOf } from '../chat/desk';

const weeklyBusy = new Set<string>();
const inFlight = new Set<string>();
const demoSent = new WeakMap<NotifyClient, Set<string>>();
const messageKey = (desk: DeskProps, m: ChatMessage) =>
  Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    JSON.stringify([desk.demo, desk.bindingId, desk.agentId, m.id, m.at]),
  );
export type DeskProps = {
  demo: boolean;
  client: NotifyClient;
  bindingId: string;
  agentId: string;
  tasks: Tasks;
  openItem: (x: TItem) => void;
  onToast: (s: string) => void;
};
type Mode = 'files' | 'doc' | 'weekly' | 'ideas' | 'idea';
export type Entry = { mode: Mode; msg?: ChatMessage };
export function useMaterials(
  { client, bindingId, agentId }: Pick<DeskProps, 'client' | 'bindingId' | 'agentId'>,
  active: boolean,
) {
  const [history, set] = useState<ChatMessage[]>([]),
    [notice, warn] = useState(''),
    [load, retry] = useState(0);
  useEffect(() => {
    let live = true;
    set([]);
    warn('');
    if (active && agentId) {
      warn('会話を確認しています…');
      (async () => {
        const threads = regularThreads(await client.listThreads(bindingId, agentId)),
          found: ChatMessage[] = [];
        let missing = 0;
        for (const t of threads.slice(0, 6)) {
          if (!live) return;
          try {
            const page = await client.listMessages(bindingId, t.id);
            found.push(...page.messages.filter((m) => m.role === 'agent'));
          } catch {
            missing++;
          }
        }
        if (live) {
          set(found);
          warn(missing ? '一部の会話を読めませんでした' : threads.length > 6 ? '直近の6件の会話を表示' : '');
        }
      })().catch(() => {
        if (live) warn('会話を読めませんでした');
      });
    }
    return () => {
      live = false;
    };
  }, [client, bindingId, agentId, active, load]);
  return { history, notice, retry: () => retry((n) => n + 1) };
}

export function Brand({ size = 31 }: { size?: number }) {
  return (
    <Image
      accessibilityIgnoresInvertColors
      source={require('../../assets/icon.png')}
      style={{ width: size, height: size,borderRadius:size*0.24 }}
    />
  );
}
export function Preview({ m, open, mini = false }: { m: ChatMessage; open: () => void; mini?: boolean }) {
  const c = useColors(),
    label = brief(m)?.title || '資料';
  return (
    <Pressable
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={'資料を開く ' + label}
      style={{
        borderRadius: 19,
        overflow: 'hidden',
        backgroundColor: c.card,
        borderWidth: 1,
        borderColor: c.line,
      }}
    >
      {!mini ? (
        <View
          style={{ backgroundColor: '#25483f', paddingHorizontal: 21, paddingTop: 17, overflow: 'hidden' }}
        >
          <View
            style={{
              position: 'absolute',
              top: 20,
              left: 18,
              right: 18,
              bottom: -8,
              transform: [{ rotate: '-3deg' }],
              backgroundColor: '#97b8a6',
              borderRadius: 10,
            }}
          />
          <View
            style={{
              backgroundColor: '#fcfaf3',
              borderTopLeftRadius: 9,
              borderTopRightRadius: 9,
              padding: 16,
              gap: 6,
              overflow: 'hidden',
            }}
          >
            <View
              style={{
                position: 'absolute',
                width: 134,
                height: 134,
                backgroundColor: '#ffba84',
                borderRadius: 67,
                bottom: -76,
                right: -8,
              }}
            />
            <T weight="bold" style={{ color: '#92512f', letterSpacing: 2, fontSize: 11 }}>
              {appConfig.expo.name}　/　資料
            </T>
            <T numberOfLines={2} weight="heavy" style={{ fontSize: 19, lineHeight: 28, color: '#162d27' }}>
              {label}
            </T>
            <T numberOfLines={1} style={{ color: '#426154', maxWidth: '75%', fontSize: 12 }}>
              {timeLabel(m.at)}
            </T>
          </View>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', padding: 12, gap: 10 }}>
        <Brand />
        <View style={{ flex: 1 }}>
          <T weight="bold" numberOfLines={2}>
            {label}
          </T>
          <T style={{ fontSize: 12, color: c.sub }}>秘書の返信　·　{timeLabel(m.at)}</T>
        </View>
        <T style={{ fontSize: 21 }}>›</T>
      </View>
    </Pressable>
  );
}

export function BriefCard({
  m,
  request,
  show,
  parent,
  openItem,
}: {
  m: ChatMessage;
  request?: string;
  show: (e: Entry) => void;
  parent?: TItem;
  openItem: DeskProps['openItem'];
}) {
  const c = useColors(),
    b = brief(m)!,
    [step, pick] = useState<number | null>(null);
  const last = b.steps.findIndex((s) => !s.done);
  const [expanded, setExpanded] = useState(false);
  const preview = m.text
    .split('\n')
    .filter((l) => l.trim() && !l.match(/^(?:#{1,3} |[-*] \[|親タスクID[：:])/))
    .join('\n')
    .trim();
  const more = b.steps.length || b.proposal || (request && b.material);
  // 読み返すたびに工程を広げない。会話には要旨と、資料・タスクへの入口を置く。
  if (!expanded) return (
    <View style={{backgroundColor:c.card,borderRadius:18,paddingHorizontal:15,paddingTop:13,paddingBottom:4,gap:6}}>
      <T weight="heavy" style={{fontSize:17,lineHeight:25}} numberOfLines={2}>{b.title}</T>
      {preview && preview!==b.title?<T selectable numberOfLines={4} style={{fontSize:15,lineHeight:24}}>{preview}</T>:null}
      <View style={{flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:14}}>
        <Pressable accessibilityRole="button" style={{minHeight:44,justifyContent:'center'}} onPress={()=>show({mode:'doc',msg:m})}>
          <T weight="bold" style={{color:c.green}}>全文を読む</T>
        </Pressable>
        {parent?<Pressable accessibilityRole="button" style={{minHeight:44,justifyContent:'center'}} onPress={()=>openItem(parent)}>
          <T style={{color:c.green}}>タスクを見る</T>
        </Pressable>:null}
        {more?<Pressable accessibilityRole="button" accessibilityState={{expanded:false}} style={{minHeight:44,justifyContent:'center'}} onPress={()=>setExpanded(true)}>
          <T style={{color:c.green}}>{b.proposal?'提案・詳細':'詳細'} ⌄</T>
        </Pressable>:null}
      </View>
    </View>
  );
  return (
    <View style={{ gap: 10, marginVertical: 6 }}>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <Pressable accessibilityRole="button" accessibilityState={{expanded:true}} onPress={()=>setExpanded(false)}
          style={{minHeight:44,justifyContent:'center'}}>
          <T weight="bold" style={{color:c.green}}>詳細を閉じる ⌃</T>
        </Pressable>
        {parent ? (
          <Pressable style={{ marginLeft: 'auto', paddingVertical: 9 }} onPress={() => openItem(parent)}>
            <T style={{ color: c.accent }}>親タスク ›</T>
          </Pressable>
        ) : null}
      </View>
      <View
        style={{
          backgroundColor: c.card,
          borderRadius: 21,
          borderWidth: 1,
          borderColor: c.line,
          gap: 10,
          padding: 15,
        }}
      >
        <T weight="heavy" style={{ fontSize: 18, lineHeight: 26 }} numberOfLines={2}>
          {b.title}
        </T>
        {b.steps.length ? (
          <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
              {b.steps.map((s, j) => (
                <Pressable
                  key={j}
                  accessibilityRole="button"
                  accessibilityLabel={s.label + (s.done ? ' 完了' : ' 未完了')}
                  onPress={() => pick(j)}
                  style={{ flexGrow: 1, flexBasis: '18%', alignItems: 'center', gap: 5 }}
                >
                  <View
                    style={{
                      position: 'absolute',
                      top: 16,
                      left: 0,
                      right: 0,
                      height: 2,
                      backgroundColor: s.done ? c.ok : c.line,
                    }}
                  />
                  <View
                    style={{
                      height: 34,
                      width: 34,
                      borderRadius: 17,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: s.done ? c.ok : step === j || last === j ? c.accent : c.chip,
                    }}
                  >
                    <T
                      weight="bold"
                      style={{ color: s.done ? '#10271e' : last === j || step === j ? c.accentInk : c.sub }}
                    >
                      {s.done ? '✓' : String(j + 1)}
                    </T>
                  </View>
                  <T
                    numberOfLines={2}
                    style={{
                      color: step === j ? c.accent : c.sub,
                      fontSize: 11,
                      lineHeight: 16,
                      textAlign: 'center',
                    }}
                  >
                    {s.label}
                  </T>
                </Pressable>
              ))}
            </View>
            {step != null && b.steps[step] ? (
              <T>
                {b.steps[step].done ? '完了' : '未完了'}　{b.steps[step].label}
              </T>
            ) : null}
          </>
        ) : null}
        <T selectable numberOfLines={4} style={{ fontSize: 14, lineHeight: 23 }}>
          {preview || '本文で詳細を確認できます。'}
        </T>
        <Pressable
          accessibilityRole="button"
          onPress={() => show({ mode: 'doc', msg: m })}
          style={{ paddingVertical: 6 }}
        >
          <T style={{ color: c.accent }}>全文を読む ›</T>
        </Pressable>
      </View>

      {b.proposal ? (
        <Btn label={'提案を見る　›　' + b.proposal} onPress={() => show({ mode: 'idea', msg: m })} />
      ) : null}
      {request && b.material ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => show({ mode: 'weekly', msg: m })}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            padding: 14,
            borderRadius: 18,
            backgroundColor: c.card,
          }}
        >
          <T style={{ fontSize: 22, color: c.ok }}>↻</T>
          <View style={{ flex: 1 }}>
            <T weight="bold">毎週、受け取りますか？</T>
            <T style={{ color: c.sub, fontSize: 12 }}>曜日と時刻を選ぶ</T>
          </View>
          <T style={{ color: c.accent }}>設定 ›</T>
        </Pressable>
      ) : null}
    </View>
  );
}

export function Weekly({
  origin,
  desk,
  msg,
  request,
  close,
}: {
  desk: DeskProps;
  msg: ChatMessage;
  origin: ChatMessage;
  request: string;
  close: () => void;
}) {
  const c = useColors(),
    { client, bindingId, agentId } = desk;
  const [day, choose] = useState(5),
    [time, setTime] = useState('17:00'),
    [body, edit] = useState(request),
    [ready, enable] = useState(false),
    [error, warn] = useState(''),
    [busy, lock] = useState(false),
    [prior, setPrior] = useState<Routine>(),
    [rev, retry] = useState(0);
  const title = '毎週・' + brief(msg)!.title.slice(0, 42);
  const [tag, setTag] = useState('');
  const sending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  useEffect(() => {
    let live = true;
    enable(false);
    setPrior(undefined);
    const activeSaves = new Set(weeklyBusy);
    Promise.all([client.listRules(bindingId), messageKey(desk, origin)])
      .then(([p, digest]) => {
        if (!live) return;
        if (!p?.agents.some((a) => a.id === agentId)) {
          warn('秘書の定期実行を設定できません。会社の業務ルールを確認してください。');
          return;
        }
        const key = digest.slice(0, 24);
        const suffix = ' [office-' + key + ']';
        if (activeSaves.has(suffix) || weeklyBusy.has(suffix)) {
          warn('変更を依頼中です。少し待って読み直してください。');
          return;
        }
        setTag(suffix);
        const r = weeklyMatch(p.items, p.pending ?? [], agentId, key);
        if (r === 'pending' || r === 'ambiguous') {
          warn(
            r === 'pending'
              ? '変更を反映中です。会社の業務ルールで結果を確認してください。'
              : '設定が複数あります。会社の業務ルールで確認してください。',
          );
          return;
        }
        if (r) {
          const parsed = r.cron.match(/^(\d+) (\d+) \* \* ([0-6])$/);
          if (!parsed || r.damaged) {
            warn('複雑な設定は会社の業務ルールから変更してください。');
            return;
          }
          setPrior(r);
          edit(r.body);
          choose(+parsed[3]);
          setTime(parsed[2].padStart(2, '0') + ':' + parsed[1].padStart(2, '0'));
        }
        enable(true);
      })
      .catch(() => {
        if (live) warn('定期実行を読み込めませんでした');
      });
    return () => {
      live = false;
    };
  }, [bindingId, client, agentId, title, origin.id, origin.at, rev]);
  const cron = schedule(day, time);
  const save = async (stop = false) => {
    if (!ready || busy || sending.current || !tag || (!stop && (!cron || !body.trim())) || (stop && !prior))
      return;
    if (weeklyBusy.has(tag)) {
      enable(false);
      warn('依頼中です。少し待って読み直してください。');
      return;
    }
    weeklyBusy.add(tag);
    sending.current = true;
    const draft: RuleDraft = {
      type: 'routine',
      title: prior?.title ?? title + tag,
      agentId,
      body: stop && prior ? prior.body : body.trim(),
      sources: prior?.sources ?? [],
      status: stop ? 'paused' : 'active',
      cron: stop && prior ? prior.cron : cron!,
      timezone: prior?.timezone || tz,
      concurrency: prior?.concurrency ?? 'skip_if_active',
      catchUp: prior?.catchUp ?? 'skip_missed',
      note: '秘書の会話から設定',
    };
    lock(true);
    try {
      const r = prior
        ? await client.saveRule(bindingId, prior, draft)
        : await client.createRule(bindingId, draft);
      if (!r.ok) {
        enable(false);
        warn(r.message);
        return;
      }
      if (!mounted.current) return;
      close();
      desk.onToast(
        stop
          ? '停止を依頼しました。会社の業務ルールで反映を確認してください'
          : '保存を依頼しました。会社の業務ルールで反映を確認してください',
      );
    } catch {
      enable(false);
      warn('保存結果を確認できません。もう一度読み込んでください。');
    } finally {
      weeklyBusy.delete(tag);
      sending.current = false;
      lock(false);
    }
  };
  return (
    <View style={{ gap: 12 }}>
      <T weight="heavy" style={{ fontSize: 18, lineHeight: 28 }}>
        毎週の定期実行
      </T>
      <T>
        {title}　{prior?.status === 'paused' ? '停止中' : prior ? '設定済み' : ''}
      </T>
      <T style={{ color: c.sub }}>
        この指示を毎週、秘書に依頼します。実行時に AI
        の利用枠を使います。送信や変更を伴う指示は避けてください。
      </T>
      <TextInput
        accessibilityLabel="毎週の指示"
        value={body}
        onChangeText={edit}
        multiline
        style={{
          backgroundColor: c.chip,
          color: c.ink,
          padding: 12,
          borderRadius: 14,
          maxHeight: 144,
          fontSize: 16,
        }}
      />
      <View style={{ flexDirection: 'row' }}>
        {[...'日月火水木金土'].map((d, j) => (
          <Pressable
            key={j}
            accessibilityRole="button"
            accessibilityState={{ selected: j === day }}
            onPress={() => choose(j)}
            style={{
              flex: 1,
              alignItems: 'center',
              paddingVertical: 10,
              borderRadius: 19,
              backgroundColor: j === day ? c.accent : c.chip,
            }}
          >
            <T style={{ color: j === day ? c.accentInk : c.ink }}>{d}</T>
          </Pressable>
        ))}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 15 }}>
        <T>時刻　{prior?.timezone || tz}</T>
        <TextInput
          value={time}
          accessibilityLabel="時刻 HH:mm"
          onChangeText={setTime}
          maxLength={5}
          style={{ padding: 12, borderRadius: 14, backgroundColor: c.chip, color: c.ink, fontSize: 17 }}
        />
      </View>
      {error ? (
        <>
          <T style={{ color: c.urgent }}>{error}</T>
          <Btn
            label="読み直す"
            onPress={() => {
              warn('');
              enable(false);
              retry((x) => x + 1);
            }}
          />
        </>
      ) : null}
      {!cron ? <T>時刻は 17:00 のように指定してください</T> : null}
      <Btn
        disabled={!ready || !cron || !body.trim() || busy}
        variant="primary"
        label={busy ? '保存中…' : prior ? '設定を保存' : '毎週受け取る'}
        onPress={() => save()}
      />
      {prior?.status === 'active' ? (
        <Btn disabled={busy || !ready} label="停止する" onPress={() => save(true)} />
      ) : null}
      <Btn label="今はしない" onPress={close} />
    </View>
  );
}
export function Materials({
  current,
  finish,
  desk,
  entry,
  show,
  messages,
  history,
  notice,
  retry,
  request,
  draft,
}: {
  current?: TItem;
  finish?: () => void;
  desk: DeskProps;
  entry: Entry | null;
  show: (v: Entry | null) => void;
  messages: ChatMessage[];
  history: ChatMessage[];
  notice: string;
  retry: () => void;
  request: string;
  draft: (s: string) => void;
}) {
  const c = useColors(),
    [query, search] = useState(''),
    { height } = useWindowDimensions(),
    [busy, lock] = useState(false),
    [error, warn] = useState('');
  const close = () => show(null),
    m = entry?.msg,
    mode = entry?.mode;
  const original = originatingRequest(messages, m);
  const liveEntry = useRef(entry);
  liveEntry.current = entry;
  const all = Array.from(new Map([...history, ...messages].map((x) => [x.id, x])).values());
  const ideas = all.filter((x) => brief(x)?.proposal),
    docs = references(all).filter((x) => x.text.toLowerCase().includes(query.trim().toLowerCase()));
  const t = desk.tasks.main?.today,
    parent =
      current ??
      (m && t
        ? parentOf(m, [
            ...t.due,
            ...t.doing,
            ...t.mine,
            ...Object.values(desk.tasks.docs).flatMap((d) => d.items),
          ])
        : undefined);
  const [state, mark] = useState<'loading' | 'ready' | 'sent' | 'uncertain'>('loading');
  const [ref, setRef] = useState('');
  useEffect(() => {
    let active = true;
    mark('loading');
    setRef('');
    if (mode !== 'idea' || !m) return;
    messageKey(desk, m)
      .then(async (hash) => {
        const key = 'office.proposal.' + hash;
        const value = desk.demo
          ? demoSent.get(desk.client)?.has(key)
            ? 'sent'
            : null
          : await SecureStore.getItemAsync(key);
        if (!active) return;
        setRef(key);
        mark(value === 'sent' ? 'sent' : value || inFlight.has(key) ? 'uncertain' : 'ready');
      })
      .catch(() => {
        if (active) mark('uncertain');
      });
    return () => {
      active = false;
    };
  }, [m?.id, m?.at, mode, desk.bindingId, desk.agentId, desk.client]);
  const begin = async () => {
    if (!m || busy || !ref || state !== 'ready' || inFlight.has(ref)) return;
    const proposal = brief(m)?.proposal;
    if (!proposal) return;
    inFlight.add(ref);
    lock(true);
    try {
      if (!desk.demo) {
        if (await SecureStore.getItemAsync(ref)) {
          mark('uncertain');
          return;
        }
        await SecureStore.setItemAsync(ref, 'pending');
      }
      const r = await desk.client.createThread(desk.bindingId, {
        agentId: desk.agentId,
        text:
          '【タスク依頼】次の提案について調査を開始してください。結果はこの会話にチェックリスト付きで報告してください。外部送信や予定の変更、購入はしないでください。\n' +
          proposal,
      });
      if (!r.ok) {
        if (r.notSent) {
          if (!desk.demo) await SecureStore.deleteItemAsync(ref);
          mark('ready');
        } else mark('uncertain');
        warn(r.message);
        return;
      }
      if (desk.demo) demoSent.set(desk.client, (demoSent.get(desk.client) ?? new Set<string>()).add(ref));
      else await SecureStore.setItemAsync(ref, 'sent');
      if (liveEntry.current !== entry) return;
      mark('sent');
      close();
      desk.onToast('依頼を送りました。進み具合は秘書の履歴から確認できます');
    } catch {
      mark('uncertain');
      warn('依頼の結果を確認できません。履歴を確認してください。');
    } finally {
      inFlight.delete(ref);
      lock(false);
    }
  };
  useEffect(() => {
    search('');
    warn('');
  }, [entry]);
  if (!entry) return null;
  return (
    <Sheet visible onClose={close}>
      <ScrollView
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        style={{ maxHeight: height * 0.78 }}
        contentContainerStyle={{ gap: 12, paddingBottom: 8 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <T weight="heavy" style={{ flex: 1, fontSize: 18, lineHeight: 28 }}>
            {mode === 'files'
              ? '資料'
              : mode === 'doc'
                ? '資料のプレビュー'
                : mode === 'weekly'
                  ? '受け取り設定'
                  : '秘書からの提案'}
          </T>
          <Btn small label="閉じる" onPress={close} />
        </View>
        {mode === 'weekly' && m && original ? (
          <Weekly origin={original} key={m.id} desk={desk} msg={m} request={request} close={close} />
        ) : null}
        {mode === 'files' ? (
          <>
            <TextInput
              accessibilityLabel="資料を検索"
              placeholder="資料を検索"
              placeholderTextColor={c.sub}
              value={query}
              onChangeText={search}
              style={{ fontSize: 16, color: c.ink, backgroundColor: c.chip, borderRadius: 15, padding: 12 }}
            />
            <T style={{ color: c.sub }}>秘書の会話から　·　見出しのある返信と長めの報告</T>
            {docs.map((x) => (
              <Preview key={x.id} m={x} mini open={() => show({ mode: 'doc', msg: x })} />
            ))}
            {!docs.length && !notice ? <T>該当する資料はありません</T> : null}
            <T weight="bold">ひな形から秘書に頼む</T>
            {[
              '来週の会議と準備物を1枚の会議メモにまとめてください。',
              '今週の成果と課題を振り返り、次の一手を提案してください。',
            ].map((s, j) => (
              <Btn
                key={s}
                label={j ? '週の振り返り' : '会議メモ'}
                onPress={() => {
                  draft(
                    s +
                      '\n見出しを「資料：」で、作業の経過をチェックリストで、次の提案を「提案：」で記載してください。',
                  );
                  close();
                }}
              />
            ))}
          </>
        ) : null}
        {mode === 'ideas' ? (
          <>
            <T style={{ color: c.sub }}>依頼するまでは自分のタスクに入りません。</T>
            {ideas.map((x) => (
              <Btn
                key={x.id}
                label={brief(x)!.proposal + '　›'}
                onPress={() => show({ mode: 'idea', msg: x })}
              />
            ))}
            {!ideas.length && !notice ? <T>新しい提案はありません</T> : null}
          </>
        ) : null}
        {notice && (mode === 'ideas' || mode === 'files') ? (
          <>
            <T style={{ color: c.sub }}>{notice}</T>
            <Btn label="読み直す" onPress={retry} />
          </>
        ) : null}
        {m && (mode === 'doc' || mode === 'idea') ? (
          <>
            <T style={{ color: c.sub }}>秘書　·　{timeLabel(m.at)}</T>
            <Paper key={m.id} message={m} />
            {parent && !current ? (
              <Btn
                label={'親タスク　' + parent.title + ' ›'}
                onPress={() => {
                  close();
                  desk.openItem(parent);
                }}
              />
            ) : null}
            {mode === 'idea' ? (
              <>
                <T>自分のタスクに登録して調査を依頼します。外部への送信は含みません。</T>
                <Btn
                  variant="primary"
                  label={
                    busy
                      ? '依頼中…'
                      : state === 'loading'
                        ? '確認中…'
                        : state === 'sent'
                          ? '依頼済み'
                          : state === 'uncertain'
                            ? '秘書の履歴で依頼を確認してください'
                            : '秘書に調査を頼む'
                  }
                  disabled={busy || state !== 'ready'}
                  onPress={begin}
                />
                {error ? <T style={{ color: c.urgent }}>{error}</T> : null}
              </>
            ) : (
              <>
                <Btn
                  label="秘書に伝える"
                  onPress={() => {
                    draft('「' + brief(m)!.title + '」について、');
                    close();
                  }}
                />
                {current ? (
                  current.can.status &&
                  current.status !== 'done' &&
                  current.status !== 'cancelled' &&
                  (!current.progress?.total || current.progress.total === current.progress.done) ? (
                    <Btn
                      variant="primary"
                      label="確認を終えてタスクを完了"
                      onPress={() => {
                        close();
                        finish?.();
                      }}
                    />
                  ) : null
                ) : (
                  <Btn
                    variant="primary"
                    label={parent ? 'タスクで確認する' : '確認して閉じる'}
                    onPress={() => {
                      close();
                      if (parent) desk.openItem(parent);
                    }}
                  />
                )}
              </>
            )}
          </>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
export function Suggestions({ desk, draft }: { desk: DeskProps; draft: (s: string) => void }) {
  const [entry, show] = useState<Entry | null>(null),
    data = useMaterials(desk, !!entry);
  return (
    <>
      <Btn label="秘書からの提案　›" onPress={() => show({ mode: 'ideas' })} />
      <Materials desk={desk} entry={entry} show={show} messages={[]} {...data} request="" draft={draft} />
    </>
  );
}

function Paper({ message }: { message: ChatMessage }) {
  const c = useColors(),
    [raw, toggle] = useState(false);
  return (
    <>
      {raw ? (
        <T selectable style={{ fontSize: 16, lineHeight: 26 }}>
          {message.text}
        </T>
      ) : (
        paper(message.text).map(([kind, line], i) =>
          kind === 'heading' ? (
            <T key={i} selectable weight="heavy" style={{ fontSize: 21, lineHeight: 30 }}>
              {line}
            </T>
          ) : (
            <T
              key={i}
              selectable
              style={{ fontSize: 16, lineHeight: 25, color: kind === 'done' ? c.ok : c.ink }}
            >
              {kind === 'done' ? '✓　' : kind === 'todo' ? '○　' : ''}
              {line}
            </T>
          ),
        )
      )}
      <Btn small label={raw ? '紙面に戻る' : '原文を表示'} onPress={() => toggle((v) => !v)} />
    </>
  );
}
