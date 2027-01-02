import {Receipts} from './src/tasks/ReceiptContext';
import {receipt,cardFor,entryFor,localHistory,visibleCards,versionOf} from './src/tasks/receipt';
import {receiptStore} from './src/tasks/receiptStore';
import {canAcknowledge,inboxScope,stepMessage} from './src/screens/lifecycle';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
// AI オフィスのアプリ。画面は mock（受信箱・送信の承認・判断カード、秘書・担当と話す・会社・号 = docs/mocks/app-chat-mock.html）に合わせる。
// 既存の接続先を選んでから本人を確認する。デモは利用者が選んだ場合だけ。
// 下のタブは 受信箱・秘書・予定とタスク・号・会社（src/chat/labels.ts）。今のタスクボードは会社のタブの中の行から開く。設定は右上の ⚙️ から開く。
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';
import { StatusBar } from 'expo-status-bar';
import { LinkNotice } from './src/InlineLinks';
import { AppState, Keyboard, Linking, Platform, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useFonts, MPLUS1p_400Regular, MPLUS1p_700Bold, MPLUS1p_800ExtraBold } from '@expo-google-fonts/m-plus-1p';
import { DotGothic16_400Regular } from '@expo-google-fonts/dotgothic16';
import { visibleCard, type Card } from './src/card';
import type { AgentDirectory, Me, NotifyClient, Office, Summary } from './src/notify/client';
import { createFakeClient } from './src/notify/fake';
import type { HttpClient } from './src/notify/http';
import { BUNDLE_ID, isThreadTarget, registerForPush, type PushTarget } from './src/notify/push-logic';
import { receivesPush, openConnection, installForegroundHandler, onNotificationOpen, onNotificationReceived, onPushTokenChange, pushDeps, setBadge } from './src/native';
import { isOutsideCard, nextOutsideCard } from './src/outside-questions';
import { badgeTotal, isStaleLoad, pickOffice, syncOffices } from './src/notify/offices';
import { DevicePair } from './src/screens/DevicePair';
import { parseBindLink, parseDeviceLink } from './src/notify/bind-link';
import { Inbox } from './src/screens/Inbox';
import type { InboxSeg } from './src/inbox/history';
import { Detail, type Talk } from './src/screens/Detail';
import { Chat, type PushSignal } from './src/screens/Chat';
import { Threads } from './src/screens/Threads';
import { Company, Dept } from './src/screens/Company';
import { createDailyReader, webEdition } from './src/chat/daily';
import { Daily } from './src/screens/Daily';
import { Board, Issue } from './src/screens/Board';
import { emptyFilter, otherView, viewAction, type Filter, type View as BoardView } from './src/board/logic';
import { AskSheet, NewRuleSheet, RuleEditor, Rules } from './src/screens/Rules';
import { askedToast, rulesBarActions, emptyFilter as emptyRulesFilter, type Filter as RulesFilter } from './src/rules/logic';
import type { RuleItem, RulesPage } from './src/notify/client';
import { type MainTab } from './src/chat/labels';
import {singleCard} from './src/chat/page';
import {TaskTalk} from './src/screens/TaskTalk';
import { backLabel, chatKey, chatRoute, itemRoute, openCardThreadStack, openThreadStack, pop, push, root, ruleRoute, tabOf, titleOf, toCardFromChat, top, withIssue, withThread, type Route, type Stack } from './src/chat/nav';
import { cardAgent, cardOfThread, findAgent, startCardChat } from './src/chat/logic';
import { Login } from './src/screens/Login';
import { Bind } from './src/screens/Bind';
import { Settings } from './src/screens/Settings';
import { Theme,useAppearance,useColors } from './src/theme';
import { linkedCardTask,personalWork } from './src/tasks/logic';
import { WorkHeader } from './src/screens/Work';
import { canOpenNotification, oncePerLaunch } from './src/notify/connection';
import { runStartup } from './src/notify/startup';
import { FontsReady, AppBar, Opt, Sheet, T, Toast, Btn, TabBar, type BarAction } from './src/ui';
import { PluginScreen, type ScreenAction } from './src/plugin-ui/PluginScreen';
import { parseDoc, type ScreenDoc } from './src/plugin-ui/doc.ts';
import { fitsSlot, pluginRowsOf, tabsFor, TASKS_PLUGIN_KEY } from './src/plugin-ui/tabs.ts';
import { useTasks, type SendInput } from './src/tasks/useTasks';
import { AddSheet, TasksArchived, TasksHome, TasksItem, TasksProject, type TasksNav, type TaskView } from './src/screens/Tasks';

const initialLink = oncePerLaunch(() => Linking.getInitialURL());

export default function App() {
  const appearance=useAppearance();
  const [fontsLoaded] = useFonts({ MPLUS1p_400Regular, MPLUS1p_700Bold, MPLUS1p_800ExtraBold, DotGothic16_400Regular });
  const [demo, setDemo] = useState(false);
  const [generation, setGeneration] = useState(0);
  const restart = useCallback(() => setGeneration(n => n + 1), []);
  return <FontsReady.Provider value={fontsLoaded}><SafeAreaProvider><Theme.Provider value={appearance}>
    <Session key={demo ? 'demo' : generation} demo={demo} setDemo={setDemo} restart={restart} />
  </Theme.Provider></SafeAreaProvider></FontsReady.Provider>;
}

type SessionProps = { demo: boolean; setDemo: (v: boolean) => void; restart: () => void };

function Session(props: SessionProps) {
  const c = useColors();
  const [failed, setFailed] = useState(false);
  const [session, setSession] = useState<{ client: NotifyClient; previous: boolean } | null>(() =>
    props.demo ? { client: createFakeClient({demo:true,board:true,rules:true,screens:true,history:true}), previous: false } : null);
  useEffect(() => {
    if (props.demo) return;
    return runStartup(openConnection, result => {
      if (result.ok) setSession(result.value);
      else setFailed(true);
    });
  }, [props.demo]);
  if (session) return <Main {...props} {...session} />;
  return <SafeAreaView style={{ flex: 1, backgroundColor: c.screen }}>
    <StatusBar style={c.isDark ? 'light':'dark'} />
    <Login provider="" onDemo={() => props.setDemo(true)} failed={failed} onRetry={props.restart} onSignIn={async () => {}} />
  </SafeAreaView>;
}

// 一覧を読めなかった時の知らせ（前の一覧は残す。黙って捨てない）
const RELOAD_FAIL = '読み直せませんでした。受信箱を引いてもう一度';


const asHttp = (c: NotifyClient): HttpClient | null => ('registerDevice' in c ? (c as HttpClient) : null);

function Main({ client, demo, setDemo, previous, restart }: SessionProps & { client: NotifyClient; previous: boolean }) {
  const c = useColors();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [provider, setProvider] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const signingIn = useRef(false);
  const [pair, setPair] = useState<{ initial: string | null; scan: number } | null>(null);
  const [bindCode, setBindCode] = useState<string | null>(null); // QR で受けた、まだ送っていない code
  const [stack, setStack] = useState<Stack>(root('inbox')); // 今のタブの画面の積み重ね（一番下がタブの画面）
  const [officesLoaded, setOfficesLoaded] = useState(false);
  const [offices, setOffices] = useState<Office[]>([]);
  const [officeId, setOfficeId] = useState<string | null>(null);
  const [typing,setTyping]=useState(false);
  useEffect(()=>{
    const start=Keyboard.addListener(Platform.OS==='ios'?'keyboardWillShow':'keyboardDidShow',()=>setTyping(true));
    const end=Keyboard.addListener(Platform.OS==='ios'?'keyboardWillHide':'keyboardDidHide',()=>setTyping(false));
    return ()=>{start.remove();end.remove()};
  },[]);
  const [received,setCards] = useState<Card[]>([]);
  const [submitted,setSubmitted]=useState(0);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [dir, setDir] = useState<AgentDirectory | null>(null); // 今の office の担当の一覧（秘書・判断の件の相手）
  const [dirFailed, setDirFailed] = useState(false);
  // ログインと会社が同じ間だけ保持。見出しのリンクと本文は同じ応答から描く。
  const daily = useMemo(() => createDailyReader(deny =>
    me && officeId ? client.overview(officeId, deny) : Promise.resolve(null)), [me, officeId, client]);
  const dailyState = useSyncExternalStore(daily.subscribe, daily.snapshot);
  const edition = dailyState.edition;
  // タスクボードの見せ方と絞り込み（課題を開いて戻っても残す。オフィスを変えたら外す）
  const [boardView, setBoardView] = useState<BoardView>('kanban');
  const [boardFilter, setBoardFilter] = useState<Filter>(emptyFilter);
  useEffect(() => { setBoardFilter(emptyFilter()); }, [officeId]);
  // 業務ルールの絞り込み（開いて戻っても残す。オフィスを変えたら外す）と、最後に読んだ一覧（開いた画面が担当・情報源・分類の選択肢に使う）
  const [rulesFilter, setRulesFilter] = useState<RulesFilter>(emptyRulesFilter);
  const [rulesPage, setRulesPage] = useState<RulesPage | null>(null);
  useEffect(() => { setRulesFilter(emptyRulesFilter()); setRulesPage(null); }, [officeId]);
  // 会社の plugin が置いた画面（口がまだ無い・読めない時は無し = タブは今のまま）
  const [pdocs, setPdocs] = useState<{ doc: ScreenDoc; version: string }[]>([]);
  const screensSeq = useRef(0); // 重なった読み込みは最後に始めた物の答えだけ使う
  const loadScreens = useCallback(async (b: string) => {
    const seq = ++screensSeq.current;
    try {
      const p = await client.listScreens(b);
      if (seq !== screensSeq.current) return; // 後から始めた読み込みがある（古い答えで上書きしない）
      if (isStaleLoad(b, officeRef.current)) return; // 呼んだ時と違う office を見ていたら捨てる（別の会社の画面を出さない）
      const next = (p?.docs ?? []).filter(e => e.pluginKey !== TASKS_PLUGIN_KEY).flatMap(e => { const r = parseDoc(e.doc, e.pluginKey); return r.ok ? [{ doc: r.doc, version: e.version }] : []; });
      setPdocs(next);
      // 画面の形が変わって今の道（plugin の画面）が無くなったら、会社のタブに戻す（空の画面に取り残さない）
      setStack(s => (fitsSlot(s, next.map(x => x.doc)) ? s : root('company')));
    } catch { /* 前の画面を残す */ }
  }, [client]);
  const [newRule, setNewRule] = useState(false); // 「＋ 手で作る」の種類を選ぶ小窓
  const [ask, setAsk] = useState<{ item: RuleItem | null } | null>(null); // 秘書に頼む小窓
  const [asking, setAsking] = useState(false);
  const [menu,setMenu]=useState(false);
  const [inboxSeg, setInboxSeg] = useState<InboxSeg>('wait'); // 受信箱の「判断待ち／片付いた」（カードを開いて戻っても残す）
  const [toast, setToast] = useState<string | null>(null);
  const storeFor=useMemo(()=>{
    const stores=new Map<string,ReturnType<typeof receiptStore>>();
    return (id:string)=>{
      const existing=stores.get(id);
      if(existing)return existing;
      const scope=JSON.stringify([previous,me?.provider,me?.sub||me?.email,id]);
      const key=()=>Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,scope).then(hash=>'receipts.'+hash);
      const storage=demo||!me?{read:async()=>null,write:async()=>{},clear:async()=>{}}:{
        read:async()=>SecureStore.getItemAsync(await key()),
        write:async(data:string)=>SecureStore.setItemAsync(await key(),data),
        clear:async()=>SecureStore.deleteItemAsync(await key()),
      };
      const store=receiptStore(id,storage,()=>setToast('端末の回答履歴を保存・取得できませんでした。受信箱を更新してください'));
      stores.set(id,store);
      return store;
    };
  },[client,previous,demo,me]);
  const book=storeFor(officeId??'');
  const marks=useSyncExternalStore(book.subscribe,book.snapshot);
  const cards=visibleCards(received.filter(c=>!c.bindingId||c.bindingId===officeId),marks);
  const [officeSheet, setOfficeSheet] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [tapped, setTapped] = useState<PushTarget | null>(null);
  const [pushSig, setPushSig] = useState<PushSignal>(null);
  const http = asHttp(client);
  const officeRef = useRef<string | null>(null); // 今見ている office（古い office の load の結果を捨てる）
  officeRef.current = officeId;
  // この端末で判断カードから始めた話（card に話が付くまでの間を埋める・docs/design/2026-11-22-app-card-ux.md 2.3）
  const sessions=useMemo(()=>new Map<string,Map<string,{threadId:string;agentId:string;agentName:string}>>(),[client,me?.sub,me?.email]);
  const threadsFor=(office:string|null)=>{
    const id=office??'';
    if(!sessions.has(id))sessions.set(id,new Map());
    return sessions.get(id)!;
  };
  const cardThreads=threadsFor(officeId);
  const [, setThreadsSeen] = useState(0); // 対応を足したら画面を描き直す（カードの画面の「担当と話す」が同じ話を開く）
  const stopPush = useRef<(() => void) | null>(null); // token の listener を外す（サインアウトの最初に呼ぶ）
  // 予定とタスク（人で決まる中身・仕様 16。会社を替えても同じ人の文書）。今日／プロジェクトの切り替え・足す板・ほかの操作の板
  const tasks = useTasks(client, me ? officeId : null, m => setToast(m));
  const [tasksSeg, setTasksSeg] = useState<TaskView>('today');
  const [addFor, setAddFor] = useState<{ projectId: string | null } | null>(null);
  const [itemOther, setItemOther] = useState(false);

  // 会社の一覧を読み直す。サインインの後に結びつけた時も、officeId が null か一覧に無ければ最初に見える office を選ぶ。バッジも合わせる
  const reloadOffices = useCallback(async () => {
    const r = await syncOffices(client, null);
    setOffices(r.offices); setOfficesLoaded(true); setOfficeId(cur => pickOffice(r.offices, cur)); if(!demo)setBadge(r.badge);
  }, [client]);
  const cardGeneration=useRef(0);
  const load = useCallback(async (id: string) => {
    if(isStaleLoad(id,officeRef.current))return;
    const generation=++cardGeneration.current;
    const store=storeFor(id);
    const [list, sum, offs,history] = await Promise.all([client.listCards(id), client.summary(id), client.listOffices(),
      client.listResolved(id).catch(()=>null),store.ready()]);
    if(generation!==cardGeneration.current || isStaleLoad(id,officeRef.current))return;
    const presented=list.map(visibleCard);
    store.sync(presented,history?.cards??null);
    const shown=visibleCards(presented,store.snapshot());
    setCards(presented); setSummary(sum?{...sum,pending:shown.length}:null);
    const offices=offs.map(o=>o.id===id?{...o,pending:shown.length}:o);
    setOffices(offices); setOfficeId(cur => pickOffice(offices, cur ?? id)); if(!demo)setBadge(badgeTotal(offices));
  }, [client,storeFor,demo]);
  // 何も届かなかった場合も受付直後だけ取得し直す。会社切替・離脱で取り消す。
  useEffect(()=>{
    if(!officeId||!submitted)return;
    const timers=[15000,45000,90000,125000].map(ms=>setTimeout(()=>{
      if(officeRef.current!==officeId)return;
      tasks.reload();
      load(officeId).catch(()=>setToast(RELOAD_FAIL));
    },ms));
    return ()=>timers.forEach(clearTimeout);
  },[submitted,officeId,load]);
  const loadDir = useCallback(async (id: string) => {
    setDirFailed(false);
    try { const d = await client.chatAgents(id); if (!isStaleLoad(id, officeRef.current)) setDir(d); }
    catch { if (!isStaleLoad(id, officeRef.current)) setDirFailed(true); }
  }, [client]);

  useEffect(() => {
    if (me !== undefined) return;
    return runStartup(signal => client.me({ signal }), result => {
      if (result.ok && previous && !result.value) restart();
      else if (result.ok) setMe(result.value);
      else setFailed(true);
    });
  }, [client, attempt, me, previous, restart]);
  useEffect(() => {
    if (me !== null) return;
    setProvider('');
    return runStartup(signal => client.authProvider(signal), result => {
      if (result.ok && result.value) setProvider(result.value);
      else setFailed(true);
    });
  }, [client, attempt, me]);
  useEffect(() => { if (me) reloadOffices().catch(() => setToast(RELOAD_FAIL)); else if (!demo && me === null) setBadge(0); }, [me, reloadOffices]);
  useEffect(() => {
    setCards([]); setSubmitted(0); setSummary(null); setInboxSeg('wait');
    if(me && officeId)void storeFor(officeId).ready().then(()=>{
      if(officeRef.current===officeId&&storeFor(officeId).snapshot().some(x=>x.state==='accepted'||x.state==='uncertain'))setSubmitted(n=>n+1);
    });
    if (me && officeId) load(officeId).catch(() => setToast(RELOAD_FAIL));
  }, [me, officeId, load]);
  useEffect(() => { setDir(null); if (me && officeId) loadDir(officeId); }, [me, officeId, loadDir]);
  useEffect(() => {
    setPdocs([]);
    setStack(s => (fitsSlot(s, []) ? s : root('company')));
    if (me && officeId) loadScreens(officeId);
  }, [me, officeId, loadScreens]);
  // アプリが前面に戻った時（通知の件数・結びつけが変わっていることがある）
  useEffect(() => {
    if (!me) return;
    const s = AppState.addEventListener('change', st => {
      if (st !== 'active') return;
      reloadOffices().catch(() => setToast(RELOAD_FAIL));
      if (officeRef.current) load(officeRef.current).catch(()=>setToast(RELOAD_FAIL));
      if (officeRef.current) loadScreens(officeRef.current); // plugin の画面は開いた時に読み直す（仕様 2-6）
      tasks.reload(); // 予定とタスクも読み直す
    });
    return () => s.remove();
  }, [me, reloadOffices, loadScreens, load, tasks.reload]);

  // 401（token の期限切れ）はサインイン画面へ戻す
  useEffect(() => http?.onUnauthorized(restart), [http, restart]);
  // 通知を押した時（閉じていた時を含む）の宛先を受ける
  useEffect(() => (receivesPush && http ? onNotificationOpen(setTapped) : undefined), [http]);
  // 開いている間に届いた通知を banner・音つきで出す（開いている話の返事だけは出さずに読み直す・native.ts installForegroundHandler）
  useEffect(() => { if (receivesPush && http) installForegroundHandler(); }, [http]);
  // 開いている間に届いた通知: 話の返事なら、開いている話が読み直す
  useEffect(() => (receivesPush && http ? onNotificationReceived(t => {
    if (isThreadTarget(t)) setPushSig(p => ({ target: t, n: (p?.n ?? 0) + 1 }));
    if (officeRef.current && t.bindingId===officeRef.current) {
      tasks.reload();
      load(t.bindingId).catch(()=>setToast(RELOAD_FAIL));
    }
  }) : undefined), [http,load,tasks.reload]);
  // サインインの後と token が変わった時に、この端末を登録する
  useEffect(() => {
    if (!receivesPush || !http || !me) return;
    const deps = pushDeps(http);
    registerForPush(deps).catch(() => undefined);
    const off = onPushTokenChange(t => { deps.env().then(e => http.registerDevice(t, e, BUNDLE_ID)).catch(() => undefined); });
    stopPush.current = off;
    return () => { off(); stopPush.current = null; };
  }, [http, me]);
  // 押した通知の行き先を開く（その結びつけのオフィスへ切り替える）。判断の件は件を探し、話の返事はその話を開く
  useEffect(() => {
    if (!tapped || !me || !officesLoaded) return;
    const t = tapped; setTapped(null);
    if (!canOpenNotification(offices, t.bindingId)) return;
    if (isThreadTarget(t)) {
      setOfficeId(t.bindingId);
      // 判断カードから始めた話なら、受信箱 → カード → 話 にする（戻るとカード）。分からなければ秘書のタブの上に開く
      const open = (list: Card[]) => {
        const card = cardOfThread(list, t.threadId, threadsFor(t.bindingId));
        setStack(card ? openCardThreadStack(card, t) : openThreadStack(t)); // 開くたびに別の画面（前に開いていた話の本文を残さない・その話へ送らない）
        setPushSig(p => ({ target: t, n: (p?.n ?? 0) + 1 }));
      };
      client.listCards(t.bindingId).then(open, () => open([]));
      return;
    }
    // 通知からは答えない（card を開いて、今の選択肢を見て選び直す）。通知の文は表示した時の版で、card の選択肢がその後に変わることがあるため
    client.listCards(t.bindingId).then(list => {
      const card = visibleCards(list.map(visibleCard),storeFor(t.bindingId).snapshot()).find(x => x.id === t.cardId);
      setOfficeId(t.bindingId);
      if (card) setStack(push(root('inbox'), { name: 'card', card })); else { setStack(root('inbox')); setToast('その件はもう受信箱にありません'); }
    }).catch(() => { setStack(root('inbox')); setToast('通知の件を開けませんでした。受信箱を引いて読み直してください'); });
  }, [client, me, tapped, offices, officesLoaded]);

  // QR（aioffice://bind?code=…）で開かれた時: code を覚え、サインインしていれば「会社とつなぐ」を code 入りで開く。送るのは本人が「つなぐ」を押した時だけ（人から渡された QR で勝手につながない・独立レビュー PR #101 B2）
  useEffect(() => {
    if (demo) return;
    const take = (url: string | null) => {
      if (signingIn.current) return;
      const code = parseBindLink(url);
      if (code) setBindCode(code);
      const initial = parseDeviceLink(url);
      if (initial) setPair(prev => ({ initial, scan: (prev?.scan ?? 0) + 1 }));
    };
    initialLink().then(take).catch(() => undefined);
    const s = Linking.addEventListener('url', e => take(e.url));
    return () => s.remove();
  }, [demo]);
  // 判断を開いたまま同期した時も、「今日」の上限外の元タスクを復元する。
  useEffect(() => {
    if (!tasks.main || top(stack).name!=='card') return;
    const source=[...stack].reverse().find(r=>r.name==='titem');
    if (!source) return;
    const project=tasks.main.projects.find(p=>p.id===source.item.projectId);
    if (project && !tasks.docs[project.id]) tasks.loadProject(project.id,project.docId);
  }, [stack,tasks.main,tasks.loadProject,tasks.docs]);

  useEffect(() => {
    if (!me || !bindCode) return;
    const code = bindCode; setBindCode(null); setPair(null);
    if (me.provider === 'QR') {
      setToast('すでにQRコードで接続しています。現在の接続を維持します。');
      return;
    }
    setStack(push(push(root('inbox'), { name: 'settings' }), { name: 'bind', code }));
  }, [me, bindCode]);

  if (me == null) return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.screen }}>
      <StatusBar style={c.isDark ? 'light':'dark'} />
      {pair && me===null && http ? <DevicePair key={pair.scan} client={http} initial={pair.initial}
        close={()=>{setPair(null);setBindCode(null);}}
        connected={user=>{setPair(null);setBindCode(null);setStack(root('inbox'));setMe(user);}}/>
      : <Login onScan={me===null && http ? ()=>setPair({initial:null,scan:0}) : undefined}
        onDemo={()=>setDemo(true)} provider={provider} failed={failed}
        onRetry={() => { setFailed(false); setAttempt(n => n + 1); }} onSignIn={async () => {
          if (signingIn.current) return;
          signingIn.current = true;
          try {
            const m = await client.signIn();
            if (!m) return;
            setMe(m);
            setStack(push(push(root('inbox'), { name: 'settings' }), { name: 'bind' }));
          } finally {
            signingIn.current = false;
          }
        }} />}
    </SafeAreaView>
  );

  const inbox=inboxScope(tasks.main?personalWork(tasks.main).all:[],cards,tasks.state);
  const office = offices.find(o => o.id === officeId);
  const openEdition = async () => {
    const url = edition && webEdition(edition.url);
    if (!url) return setToast('この号には開けるリンクがありません');
    try { await Linking.openURL(url); } catch { setToast('Web の号を開けませんでした'); }
  };
  const route = top(stack);
  const tab = tabOf(stack);
  const go = (r: Route) => setStack(s => push(s, r));
  const back = () => setStack(pop);
  const refresh = async () => {
    setRefreshing(true);
    try { if (officeId) await load(officeId); else await reloadOffices(); } catch { setToast('読み直せませんでした'); } finally { setRefreshing(false); }
  };
  const openCard = route.name === 'card' ? route.card : null;
  const actFor = (openCard:Card|null) => async (actionId: string, v?: { note?: string; inputs?: Record<string, string> }) => {
    // 押したのに何も出ない、を作らない: 送れない時も失敗も必ず知らせに出す
    // 失敗の文は返り値でも返す（確かめ・理由のシートは知らせの上に重なるので、シートの中に出す）
    if (!openCard) return { ok: false as const, message: 'この件はもう開いていません' };
    const current=singleCard(cards,openCard.id,officeId);
    if(!officeId||officeRef.current!==officeId||openCard.bindingId!==officeId||!current||
        versionOf(current)!==versionOf(openCard)||current.failureAt!==openCard.failureAt){
      const message='依頼が更新されました。受信箱で最新の内容を確認してください';
      setToast(message);
      return {ok:false as const,message};
    }
    const blocked=stepMessage(tasks.state,tasks.main?personalWork(tasks.main).all:[],current);
    if(blocked&&actionId!=='aio:refresh'){
      setToast(blocked);
      return {ok:false as const,message:blocked};
    }
    const send=()=>client.act(openCard,actionId,v);
    const r=actionId==='aio:refresh'?await send():await book.submit(entryFor(openCard,actionId,v?.inputs),send);
    if(officeId!==officeRef.current)return r;
    cardGeneration.current++;
    if(!r.ok) {
      setToast(r.message);
      if(r.uncertain){setSubmitted(n=>n+1);void refresh();tasks.reload();}
      return r;
    }
    setSubmitted(n=>n+1);
    setToast(actionId==='aio:refresh'?'更新を依頼しました':'回答を受け付けました。再送は不要です');
    // 外の質問は、答えたら受信箱の次の質問へ進む（無ければ受信箱に戻る）
    const next = isOutsideCard(openCard) ? nextOutsideCard(inbox.answers, openCard.id) : null;
    setStack(s => {
      const active=top(s);
      if(active.name==='titem' && route===active) return pop(s);
      if(active.name!=='card'||active.card!==openCard) return s;
      return next ? push(pop(s), {name:'card',card:next}) : pop(s);
    });
    tasks.reload();
    if (officeId) load(officeId).catch(() => setToast(RELOAD_FAIL));
    return { ok: true as const };
  };
  const seen = async (card: Card) => {
    if(!officeId||officeRef.current!==officeId||officeId!==card.bindingId)return false;
    const current=singleCard(cards,card.id,officeId);
    if(!current||versionOf(current)!==versionOf(card)){setToast('依頼が更新されました。受信箱を更新してください');return false;}
    if(!canAcknowledge(card)){setToast('この依頼は内容を開いて確認してください');return false;}
    const r=await book.submit(entryFor(card,''),()=>client.markSeen(card),true);
    if(officeId!==officeRef.current)return false;
    setToast(r.ok?'確認済みにしました':r.message);
    if(!r.ok)return false;
    cardGeneration.current++;
    setCards(cs=>cs.filter(c=>c.id!==card.id||versionOf(c)!==versionOf(card)));
    void load(officeId).catch(()=>setToast(RELOAD_FAIL));
    return true;
  };
  // サインアウト: この端末への通知を止めてから token を消す
  const signOut = async () => {
    stopPush.current?.(); // 先に listener を外す。端末 token は client が持つ最後の登録を DELETE する（取り直さない）
    sessions.clear();
    await Promise.all(offices.map(o=>storeFor(o.id).clear().catch(()=>setToast('端末の履歴を消去できませんでした'))));
    await client.signOut();
    setBadge(0);
  };
  // ⑤ 担当と話す: この件の話（card に付いた話・この端末で始めた話）があれば続きを開き、無ければ cardId つきで作る
  const withOffice = (card: Card) => (card.bindingId || !officeId ? card : { ...card, bindingId: officeId }); // 件は今の office のもの
  const threadOfCard = (card: Card) => {
    const local = cardThreads.get(card.id);
    if (card.thread?.id) return { threadId: card.thread.id, agentId: card.thread.agentId ?? local?.agentId ?? '', agentName: (card.thread.agentId && dir ? findAgent(dir, card.thread.agentId)?.name : undefined) ?? local?.agentName ?? '担当' };
    return local ?? null;
  };
  const remember = (card: Card, r: { threadId: string; agent: { id: string; name: string } }) => {
    cardThreads.set(card.id, { threadId: r.threadId, agentId: r.agent.id, agentName: r.agent.name });
    setThreadsSeen(n => n + 1);
  };
  const talkFor = (card: Card): Talk => {
    const known = threadOfCard(card);
    const name = known?.agentName ?? (dir ? cardAgent(card, dir).name : '担当');
    return {
      name, client, bindingId: card.bindingId || officeId || '', threadId: known?.threadId ?? null, push: pushSig, onToast: setToast,
      start: async said => {
        const r = await startCardChat(client, withOffice(card), said);
        if (!r.ok) return r;
        remember(card, r);
        return { ok: true, thread: r.thread };
      },
      onStarted: () => undefined,
      // 押した時に対応を読み直す（埋め込みの話で始めた直後でも、2 本目の話を作らない）
      openFull: async () => {
        const k = threadOfCard(card);
        if (k) { go(chatRoute(k.agentId, k.agentName, k.threadId, card.id)); return; }
        const r = await startCardChat(client, withOffice(card));
        if (!r.ok) { setToast(r.message); return; }
        remember(card, r);
        go(chatRoute(r.agent.id, r.agent.name, r.threadId, card.id));
      },
    };
  };
  // 話の画面の札を押した時: 元のカードへ（一つ前がそのカードなら戻る）
  const cardFromChat = (threadId: string | null, cardId?: string) => {
    const card = (cardId ? cards.find(x => x.id === cardId) : null) ?? cardOfThread(cards, threadId, cardThreads);
    if (card) setStack(s => toCardFromChat(s, card));
    else setToast('この件はもう受信箱にありません（決まったか、ほかで片付きました）');
  };
  const secretary = dir ? findAgent(dir, dir.secretaryId) : undefined;
  // 秘書に頼む（業務ルールの案を作らせる）: サーバーが秘書の課題と話を作る。話ができたら秘書のタブでその話を開く
  const sendAsk = async (text: string) => {
    if (!officeId || !ask) return;
    setAsking(true);
    const item = ask.item ?? undefined;
    const r = await client.askRuleDraft(officeId, text, item).catch(() => ({ ok: false as const, message: '頼めませんでした。もう一度' }));
    setAsking(false);
    if (!r.ok) { setToast(r.message); return; }
    setAsk(null);
    setToast(askedToast(!!r.threadId));
    if (r.threadId) setStack(push(root('secretary'), chatRoute(r.agentId ?? secretary?.id ?? '', secretary?.name ?? '秘書', r.threadId)));
  };

  // 右上の小さい文字（mock: 「会社の名前 ▾　⚙️」「履歴 ›　⚙️」「11/14 号 ▾　⚙️」「履歴 ›」）
  const gear: BarAction = { label: '⚙️', onPress: () => go({ name: 'settings' }), a11y: '設定' };
  const officeAction: BarAction = { label: `${office?.name ?? ''} ▾`, onPress: () => setOfficeSheet(true), a11y: `オフィスを切り替える（今は ${office?.name ?? ''}）` };
  const actions: BarAction[] =
    route.name === 'inbox' || route.name === 'company' ? [...(office ? [officeAction] : []), gear]
    : route.name === 'rules' ? rulesBarActions(rulesPage, () => setNewRule(true)) // 一覧を読めていない時は出さない
    : route.name === 'board' ? [{ label: viewAction(boardView), onPress: () => setBoardView(otherView), a11y: boardView === 'kanban' ? 'リストで見る' : 'Kanban で見る' }, gear]
    : route.name === 'tasks' && tasks.main ? [{ label: '＋ 足す', onPress: () => setAddFor({ projectId: null }), a11y: 'タスクか予定を足す' }]
    : route.name === 'tproject' && tasks.main && (route.projectId === 'all' || tasks.main.projects.find(p => p.id === route.projectId)?.role !== 'view') ? [{ label: '＋ 足す', onPress: () => setAddFor({ projectId: route.projectId === 'all' ? null : route.projectId }), a11y: 'タスクか予定を足す' }]
    : route.name === 'titem' && route.item.can.archive ? [{ label: 'しまう', onPress: () => sendTask({ actionId: 'patch', itemId: route.item.id, input: { archived: true }, patch: { archived: true } }), a11y: 'しまう（しまった物から戻せる）' }]
    : route.name === 'secretary' ? [...(secretary ? [{ label: '履歴 ›', onPress: () => go({ name: 'history', agentId: secretary.id, agentName: secretary.name }) }] : []), gear]
    : route.name === 'daily' && !officeId ? [gear]
    : route.name === 'chat' && route.agentId ? [{ label: '履歴 ›', onPress: () => go({ name: 'history', agentId: route.agentId, agentName: route.agentName }) }]
    : [];

  const noOffice = <View style={{ padding: 24, gap: 10 }}><T style={{ textAlign: 'center', color: c.sub }}>{me.provider === 'QR' ? '接続が見つかりません。通信状況とパソコンの「スマホとつなぐ」を確認してください。' : 'つないでいる会社がありません。右上の ⚙️ の設定から会社とつなぐ'}</T></View>;
  const needDir = (f: (d: AgentDirectory) => ReactElement) =>
    !officeId ? noOffice
    : dir ? f(dir)
    : dirFailed ? <View style={{ padding: 24, gap: 10 }}><T style={{ textAlign: 'center', color: c.sub }}>担当の一覧を読めませんでした</T><Btn label="もう一度読む" onPress={() => loadDir(officeId)} /></View>
    : null;

  const pluginRows = pluginRowsOf(pdocs.map(p => p.doc));
  const pluginOf = (key: string) => pdocs.find(p => p.doc.pluginKey === key) ?? null;
  const viewer = me?.sub ?? null;
  const sendAction = async (key: string, a: ScreenAction) => {
    const p = pluginOf(key);
    const b = officeId;
    if (!b || !p) return;
    const r = await client.screenAction(b, key, { screen: a.screen, actionId: a.actionId, params: a.params, docVersion: p.version, ...(a.rowVersion ? { rowVersion: a.rowVersion } : {}), clientActionId: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}` });
    if (isStaleLoad(b, officeRef.current)) return; // 送った後に office を替えていたら、結果は出さない
    setToast(r.ok ? (r.toast ?? (r.applied ? '変えました' : '送りました。少しすると反映されます')) : r.message);
    loadScreens(b);
  };
  const pluginView = (key: string) => {
    const p = pluginOf(key);
    const s = p?.doc.screens[0];
    return p && s ? <PluginScreen key={key} version={p.version} screen={s} ctx={{ viewer, now: Date.now() }} onAction={a => sendAction(key, a)} /> : noOffice;
  };

  // 予定とタスク: 秘書に話す（下書きつきで、今の秘書の会話を開く・仕様 32）・押した操作を送る
  const talkToSecretary = (draft: string) => {
    if (!secretary) { setToast(dirFailed ? '担当の一覧を読めませんでした。会社のタブを引いてもう一度' : 'この会社には秘書がいません'); return; }
    setItemOther(false);
    go(chatRoute(secretary.id, secretary.name, null, undefined, { latest: true, draft }));
  };
  const openProjectIds = (): string[] => {
    const ids=stack.flatMap(r=>{
      if(r.name==='titem') return [r.item.projectId];
      if(r.name==='tproject' && r.projectId!=='all') return [r.projectId];
      if(r.name==='tproject'||(r.name==='tasks' && !['today','projects'].includes(tasksSeg)))
        return tasks.main?.projects.map(p=>p.id)??[];
      return [];
    });
    return [...new Set(ids)];
  };
  const sendTask = (a: SendInput) => { tasks.send(a, openProjectIds()); };
  const openResult = (id:string) => {
    const card=singleCard(cards,id,officeId);
    const prev=stack[stack.length-2];
    if(card && prev?.name==='card' && prev.card.id===id) back();
    else if(card) go({name:'card',card});
    else {setToast('反映状況を確認しています。再送は不要です'); void refresh(); tasks.reload();}
  };
  const tasksNav: TasksNav = {
    hasCard:id=>!!singleCard(cards,id,officeId),
    openCard:openResult,
    taskTalk:(item,visible,show)=>{
      if(!officeId||!me||!secretary)return visible?<T>秘書の接続を確認してください</T>:null;
      const user=me.sub||me.email;
      return <TaskTalk key={JSON.stringify([demo,officeId,user,item.id,secretary.id])}
        item={item} visible={visible} show={show} demo={demo} user={user}
        client={client} bindingId={officeId} agentId={secretary.id} name={secretary.name}
        push={pushSig} onToast={setToast}/>;
    },
    decision:(id,steps,title)=>{
      const card=singleCard(cards,id,officeId);
      if(!card||card.kind==='notice')return null;
      return <Detail key={JSON.stringify([officeId,id,versionOf(card),card.failureAt])} card={card} taskTitle={title} steps={steps}
        onAct={actFor(card)} onBack={back} talk={talkFor(card)}/>;
    },
    openIssue:async id=>{
      if(!officeId)return;
      const page=await client.listIssues(officeId).catch(()=>null);
      if(officeRef.current!==officeId)return;
      const issue=page?.issues.find(x=>x.id===id);
      if(issue)go({name:'issue',issue});
      else setToast('会社のタスクボードで元の仕事を確認できませんでした');
    },
    openThread:id=>go(chatRoute('', '担当', id)),
    openProject: (projectId, title) => go({ name: 'tproject', projectId, title }),
    openItem: item => { setItemOther(false); go(itemRoute(item)); },
    openArchived: () => go({ name: 'tarchived' }),
    talk: talkToSecretary,
  };

  const desk = officeId&&secretary?{client,demo,bindingId:officeId,agentId:secretary.id,tasks,openItem:tasksNav.openItem,onToast:setToast}:undefined;
  // 元タスク・会話全体を開いても、同じカードを閉じるまで下書きを保持。
  const currentCard = [...stack].reverse().find(r=>r.name==='card');
  const renderCard = () => {
      if (!currentCard) return null;
      const route=currentCard;
      const linked=(!route.card.bindingId||route.card.bindingId===officeId)?linkedCardTask(tasks.main,route.card.id,Object.values(tasks.docs).flatMap(d=>d.items)):null;
      const original=linked?<Btn label={'元のタスク　'+linked.title+' ›'} onPress={()=>tasksNav.openItem(linked)}/>:null;
      const live=singleCard(cards,route.card.id,officeId);
      const shown=live && versionOf(live)===versionOf(route.card) && live.failureAt===route.card.failureAt?live:route.card;
      const blocked=stepMessage(tasks.state,tasks.main?personalWork(tasks.main).all:[],shown);
      if(blocked)return <View style={{padding:24,gap:16}}><T weight="bold">{shown.title}</T><T>{blocked}</T>
        {original}<Btn label="最新の状態を確認" onPress={()=>{tasks.reload();void refresh();}}/></View>;
      return <Detail foreground={top(stack)===currentCard} original={original} key={JSON.stringify([officeId,shown.id,versionOf(shown),shown.failureAt])}
      card={shown} onAct={actFor(openCard)} onBack={back} talk={talkFor(route.card)}
      onClose={async () => { if(await seen(route.card))setStack(s => (top(s)===route ? pop(s) : s)); }} />;
    }
  const screen = (): ReactElement | null => {
    if (route.name === 'pscreen') return pluginView(route.pluginKey);
    if (route.name === 'tasks') return officeId ? <TasksHome key={officeId} desk={desk} tasks={tasks} nav={tasksNav} menu={menu} closeMenu={()=>setMenu(false)} seg={tasksSeg} onSeg={setTasksSeg} onAdd={() => setAddFor({ projectId: null })} onSend={sendTask} /> : noOffice;
    if (route.name === 'tproject') return officeId ? <TasksProject key={route.projectId} tasks={tasks} nav={tasksNav} projectId={route.projectId} onAdd={pid => setAddFor({ projectId: pid })} onSend={sendTask} /> : noOffice;
    if (route.name === 'titem') return officeId ? <TasksItem shared={stack.some(r=>r.name==='tproject')} desk={desk} key={JSON.stringify([officeId,route.item.id,route.open])} tasks={tasks} nav={tasksNav} item={route.item} onSend={sendTask} other={itemOther} onOther={setItemOther} /> : noOffice;
    if (route.name === 'tarchived') return officeId ? <TasksArchived tasks={tasks} onSend={sendTask} /> : noOffice;
    if (route.name === 'bind') return <Bind key={route.code ?? 'bind'} initialCode={route.code} client={client} email={me.email} onDone={() => { setStack(s => pop(s)); reloadOffices().catch(() => setToast(RELOAD_FAIL)); }} onToast={setToast} />;
    if (route.name === 'settings') return <Settings previous={previous} client={client} me={me} onBind={() => go({ name: 'bind' })} onToast={setToast} onSignOut={async () => { if (demo) { setDemo(false); return; } await signOut(); restart(); }} />;
    if (route.name === 'inbox') return <Inbox inbox={inbox} client={client} officeId={officeId} big={inboxSeg} onBig={setInboxSeg} summary={summary} refreshing={refreshing} onRefresh={()=>{refresh();tasks.reload()}} onOpen={card => go({ name: 'card', card })} onSeen={seen} onToast={setToast} />;
    if (route.name === 'secretary') return needDir(d => {
      const s = findAgent(d, d.secretaryId);
      return s ? <Chat pending={typing?[]:inbox.answers} blocked={typing?'':inbox.blocked}
        openPending={()=>{if(inbox.answers.length===1)openResult(inbox.answers[0].id);else {setInboxSeg('wait');setStack(root('inbox'));}}}
        refreshInbox={refresh} desk={desk} key={`${officeId}:sec`} client={client} bindingId={officeId!} agentId={s.id} agentName={s.name} secretary threadId={null} latest push={pushSig} onThread={() => undefined} onToast={setToast} />
        : <T style={{ textAlign: 'center', color: c.sub, padding: 24 }}>この会社には秘書がいません</T>;
    });
    if (route.name === 'history') return officeId ? <Threads client={client} bindingId={officeId} agentId={route.agentId} onToast={setToast}
      onOpen={id => go(chatRoute(route.agentId, route.agentName, id))} /> : noOffice;
    if (route.name === 'chat') return officeId ? <Chat desk={desk} key={chatKey(officeId, route)} client={client} bindingId={officeId}
      agentId={route.agentId} agentName={route.agentName} secretary={!!dir && route.agentId === dir.secretaryId} threadId={route.threadId}
      latest={!route.threadId && (!!route.latest || stack[stack.length - 2]?.name === 'dept')} push={pushSig} draft={route.draft}
      onThread={id => setStack(s => withThread(s, id, route.open))}
      onCard={route.cardId || cardOfThread(cards, route.threadId, cardThreads) ? () => cardFromChat(route.threadId, route.cardId) : undefined}
      onToast={setToast} /> : noOffice;
    if (route.name === 'company') return officeId ? <Company client={client} bindingId={officeId} onToast={setToast} onRules={() => go({ name: 'rules' })} onDept={(row, color) => go({ name: 'dept', key: row.key, title: row.name, row, color })}
      onBoard={() => go({ name: 'board' })} plugins={pluginRows} onPlugin={p => { loadScreens(officeId); go({ name: 'pscreen', pluginKey: p.pluginKey, title: p.label }); }} /> : noOffice;
    if (route.name === 'rules') return officeId ? <Rules key={officeId} client={client} bindingId={officeId} filter={rulesFilter} onFilter={setRulesFilter} onPage={setRulesPage}
      onOpen={x => go(ruleRoute(x, x.type))} onAsk={() => setAsk({ item: null })} onToast={setToast} /> : noOffice;
    if (route.name === 'rule') return officeId && rulesPage ? <RuleEditor key={`${officeId}:${route.open}`} client={client} bindingId={officeId} item={route.item} type={route.type}
      page={rulesPage} secretaryId={dir?.secretaryId} onToast={setToast} onCancel={back} onSaved={back} onAsk={x => setAsk({ item: x })}
      onReplace={x => setStack(s => (x ? [...s.slice(0, -1), ruleRoute(x, x.type)] : pop(s)))} /> : noOffice;
    if (route.name === 'dept') return <Dept row={route.row} color={route.color} onTalk={a => go(chatRoute(a.id, a.name, null))} />;
    if (route.name === 'board') return officeId ? <Board key={officeId} client={client} bindingId={officeId} view={boardView} filter={boardFilter} onFilter={setBoardFilter}
      onOpen={x => go({ name: 'issue', issue: x })} onToast={setToast} /> : noOffice;
    if (route.name === 'issue') return officeId ? <Issue key={route.issue.id} client={client} bindingId={officeId} issue={route.issue}
      onChanged={x => setStack(s => withIssue(s, x))} onToast={setToast}
      onTalk={route.issue.agentId ? () => go(chatRoute(route.issue.agentId!, route.issue.agentName, null)) : undefined} /> : noOffice;
    if (route.name === 'daily') return officeId ? <Daily key={officeId} reader={daily} state={dailyState} onOpen={openEdition} onSettings={gear.onPress} /> : noOffice;
    return null;
  };

  return (
    <Speech key={JSON.stringify([previous,demo,me.provider,me.sub||me.email])} scope={demo?undefined:(client as NotifyClient & {speechScope?:Scope}).speechScope}>
    <LinkNotice.Provider value={setToast}>
    <Receipts.Provider value={{
      read:x=>receipt(x,received,marks,officeId),
      history:localHistory(marks),
      cardFor:x=>cardFor(x,cards,officeId),
      refresh:()=>{tasks.reload(); void refresh();}
    }}>
    <SafeAreaView style={{ flex: 1, backgroundColor: c.screen }} edges={['top', 'left', 'right', 'bottom']}>
      <StatusBar style={c.isDark ? 'light':'dark'} />
      {demo?<View style={{flexDirection:'row',paddingHorizontal:14,alignItems:'center'}}><T style={{color:c.sub,flex:1}}>デモ　·　架空のデータ</T><Btn small label="デモを終了" onPress={()=>setDemo(false)}/></View>:null}
      {route.name==='tasks'&&tasks.main?<WorkHeader title={tasksSeg==='projects'?'プロジェクト':'予定とタスク'} date={tasksSeg==='today'?tasks.main.today.date:undefined} icon="…" label="検索とプロジェクト" press={()=>setMenu(true)}/>
        :route.name==='secretary'&&secretary?<WorkHeader title="秘書" icon="↺" label="会話の履歴" press={()=>go({name:'history',agentId:secretary.id,agentName:secretary.name})}/>
        :route.name==='inbox'&&officeId?<WorkHeader title={inboxSeg==='wait'?'受信箱':'処理済み'} icon={inboxSeg==='wait'?'↺':'‹'} label={inboxSeg==='wait'?'処理済み履歴':'受信箱に戻る'} press={()=>setInboxSeg(inboxSeg==='wait'?'done':'wait')}/>
        :route.name === 'daily' && officeId ? null : <AppBar title={titleOf(route)} onBack={back} backLabel={backLabel(stack)} actions={actions} />}
      {currentCard?<View style={{flex:1,display:route.name==='card'?'flex':'none'}}>{renderCard()}</View>:null}
      {route.name!=='card'?<View style={{ flex: 1 }}>{screen()}</View>:null}
      {!typing?<TabBar current={tab} onPress={id => { if (id==='tasks'||id==='secretary'||id==='inbox') { tasks.reload(); refresh(); } if(id==='inbox') setInboxSeg('wait'); if(id==='tasks') setTasksSeg('today'); setStack(root(id as MainTab)); }}
        tabs={tabsFor().map(t => ({ ...t, badge: t.id === 'inbox' ? inbox.answers.length || undefined : undefined }))} />:null}
      <Sheet visible={officeSheet} onClose={() => setOfficeSheet(false)}>
        <T weight="bold" style={{ fontSize: 15 }}>オフィス</T>
        {offices.map(o => (
          <Opt key={o.id} label={o.name} note={o.canView ? `判断待ち ${o.pending}` : '見る権限なし'} selected={false} disabled={!o.canView}
            onPress={() => { if (!o.canView) return; setOfficeId(o.id); setStack(s => root(tabOf(s))); setOfficeSheet(false); setToast(`${o.name} のオフィスに切り替えた`); }} />
        ))}
        <Btn label="閉じる" onPress={() => setOfficeSheet(false)} />
      </Sheet>
      <NewRuleSheet visible={newRule} onClose={() => setNewRule(false)} onPick={t => { setNewRule(false); go(ruleRoute(null, t)); }} />
      <AskSheet visible={!!ask} item={ask?.item ?? null} busy={asking} onClose={() => setAsk(null)} onSend={sendAsk} />
      <AddSheet visible={!!addFor} main={tasks.main} projectId={addFor?.projectId ?? null} onClose={() => setAddFor(null)} onSend={sendTask} onTalk={talkToSecretary} />
      <Toast message={toast} onDone={() => setToast(null)} />
    </SafeAreaView>
    </Receipts.Provider>
    </LinkNotice.Provider>
    </Speech>
  );
}

import {Speech} from './src/chat/Speech';
import type {Scope} from './src/chat/cloud';
