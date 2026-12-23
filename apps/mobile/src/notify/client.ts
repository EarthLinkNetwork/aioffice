// notify（通知 API）との口。本物は http.ts・fake は画面の確かめ用（何も送らない）。
import type { Card } from '../card';

export type Office = { id: string; name: string; pending: number; canView: boolean };
export type Summary = { pending: number; urgent: number; resolvedToday?: { ai: number; me: number } };
export type ActResult = { ok: true } | { ok: false; message: string; uncertain?:boolean };

// サインインした人（サーバーが返す OIDC の人）と、つないでいる会社（会社の Paperclip との結びつけ）
export type Me = { email: string; provider: string; sub?: string }; // sub: サインインの user id（plugin の画面の「自分の」に使う・返さない notify もある）
export type Binding = { id: string; company: string; decisions: 'approved' | 'pending'; keyDaysLeft?: number };
export type BindStart = { ok: true; bindingId: string; company: string } | { ok: false; message: string };
export type BindState = 'waiting' | 'bound' | 'rejected' | 'expired';
export type Prefs = { approvals: boolean; decisions: boolean; quiet: { from: string; to: string } };

// 話（チャット）・担当の一覧・会社のサマリー（docs/review/2026-11-14-app-chat-spec.md の「口の形」のアプリの口）
export type ChatAgent = { id: string; name: string; role: string; blurb: string };
export type AgentDirectory = { departments: { key: string; name: string; agents: ChatAgent[] }[]; secretaryId: string };
export type ThreadStatus = 'waiting' | 'done' | 'failed';
export type Thread = { id: string; agentId: string; title: string; status: ThreadStatus; handedTo?: string; lastMessageAt: string };
export type ChatFile = {name:string; mime:string; base64:string; key:string};
export type PageRequest = {limit:number; before?:string};
export type ChatMessage = { id: string; role: 'me' | 'agent' | 'system'; text: string; at: string };
export type MessagePage = { messages: ChatMessage[]; before?: string; status: ThreadStatus };
export type DailyTimes = { edition: string; url: string; today: string[]; news: string[]; events: string[] };
export type Overview = {
  departments: { key: string; name: string; summary: string; caution?: string; working: string[] }[];
  whole: { summary: string };
  dailyTimes: DailyTimes | null;
  at: string;
};
export type NewThread = { key?: string; agentId: string; text: string; cardId?: string };
export type CreateThreadResult = { ok: true; thread: Thread } | { ok: false; existing?: Thread; message: string; notSent?: true };
export type SendResult = { ok: true; sent: ChatMessage } | { ok: false; message: string };

// タスクボード（mock docs/mocks/mobile-board-history-rules.html の「タスクボード」）。Web のボード（plugins/board）と同じ課題・同じ 6 つの列。
// 列はサーバーが本体の状態から決めて渡す（差し戻し = 未着手＋差し戻しのラベル・完了は直近 7 日だけ・取り消した物は出さない）
export type BoardColumn = 'todo' | 'doing' | 'review' | 'back' | 'blocked' | 'done';
export type BoardIssue = {
  id: string;
  title: string;
  column: BoardColumn;
  labels: string[]; // ラベルの名前（差し戻しのラベルは入れない。列で分かる）
  agentId?: string; // 担当（いない課題は無し）
  agentName: string;
  assigneeUserId?: string; // 人が担当の時（担当のいる課題か = agentId か assigneeUserId がある）
  due?: string; // 期限（YYYY-MM-DD）
  mine?: boolean; // 自分が決める（持ち主の判断を待っている）
  note?: string; // 札の下の一行（差し戻しの理由・止まっている理由）
  doneAt?: string; // 完了した時（ISO）
  updatedAt?: string;
  url?: string; // Web の課題のページ
  body?: string; // 課題の本文（2000 字まで・plugin が付ける。無い古い plugin では Web で開く）
  recent?: IssueComment[]; // 最近のコメント（新しい順とは限らない・最大 3 つ）
};
export type IssueComment = { author: string; at: string; text: string }; // text は 200 字まで
export type BoardPage = { issues: BoardIssue[]; at: string };
// applied: false はサーバーが受けて、会社の Paperclip への反映を待っている（判断の操作と同じ中継）
export type MoveResult = { ok: true; applied: boolean } | { ok: false; message: string };

// 会社の plugin が置いた画面の文書（docs/design/2026-11-29-mobile-plugin-screens.md の 2-2・2-5）。中身は plugin-ui/doc.ts の parseDoc で読む
export type ScreenDocEntry = { pluginKey: string; version: string; doc: unknown };
export type ScreensPage = { docs: ScreenDocEntry[]; at: string };
export type ScreenActionInput = { screen: string; actionId: string; params: Record<string, string>; input?: Record<string, unknown>; docVersion: string; rowVersion?: string; clientActionId: string };
export type ScreenActionResult = { ok: true; applied: boolean; toast?: string } | { ok: false; message: string; conflict?: boolean };

// 受信箱の片付いた分（mock docs/mocks/mobile-board-history-rules.html の「受信箱の片付いた分」）。期間は区切らず、新しい順にページで読む。
// 1 枚ごとに 決めた中身・誰が決めたか（人か AI か）・いつ を持つ
export type DecidedBy = 'human' | 'ai';
export type ResolvedCard = {
  requestVersion?:string;
  local?:'accepted'|'seen';
  id: string;
  bindingId: string; // どの会社の判断か（今の office の物だけを出す）
  title: string;
  decision: string; // 決めた中身
  decidedBy: DecidedBy;
  decidedByName: string; // 決めた人の名前・決めた担当の名前（無い時は空）
  decidedAt: string; // 決めた時（ISO）
  agentName: string; // 担当（無い時は空）
  ref?: string;
};
// next: 次に読む時に before へ渡す値（もう前が無い時は null）
export type ResolvedPage = { cards: ResolvedCard[]; next: string | null };

// 業務ルール（mock docs/mocks/mobile-board-history-rules.html の「業務ルール」・Web は docs/mocks/business-rules.html）。
// 判断のルール（会社の skill「business-rules」の 1 ファイル = launcher/lib/business-rules/rule-file.mjs の欄）と定期実行（本体の routine）を同じ一覧に並べる。
// 書くのはアプリの本人の名義（Bearer の token）。照合はアプリに入れない（サーバーの部品が行う）。
export type RuleTiming = 'always' | 'on-demand'; // 毎回（AGENTS.md に入る）／関係する時だけ
export type RuleRoute = { channel: string; agent: string };
export type DecisionRule = {
  type: 'rule';
  id: string; // サーバーが決める（ファイルの path を含んでよい。アプリは中身を読まない）
  kind: string; // 分類（rules/<kind>/<名前>.md の folder）
  title: string;
  agents: string[]; // 担当の id の列。空なら全員
  sources: string[];
  timing: RuleTiming;
  note: string; // 何を変えたかの一行（履歴に残る）
  body: string; // 中身（指示の内容）
  routes?: RuleRoute[]; // 機械が使う回し先（アプリでは直さず、そのまま送り返す）
  hash: string; // 開いた時の中身の hash（保存の時に expectedHash として送る）
  version: number; // このルールの何回目の版か（ルールごとの履歴の数）
  updatedAt?: string;
  updatedByName?: string;
  damaged?: true; // サーバーの値の形が合わず、そろえる時に落とした・置き換えた欄がある（保存すると消えるので保存しない）
};
export type RoutineConcurrency = 'skip_if_active' | 'coalesce_if_active' | 'always_enqueue';
export type RoutineCatchUp = 'skip_missed' | 'enqueue_missed_with_cap';
export type Routine = {
  type: 'routine';
  id: string; // 本体の routine の id
  title: string;
  agentId: string; // 使う担当（1 人）
  sources: string[];
  body: string; // 指示の内容（routine の description）
  status: 'active' | 'paused';
  cron: string; // 分 時 日 月 曜日
  timezone: string;
  concurrency: RoutineConcurrency;
  catchUp: RoutineCatchUp;
  revisionId: string; // 開いた時の版（保存の時に baseRevisionId として送る）
  version: number;
  nextRunAt?: string;
  lastRunAt?: string;
  lastRunStatus?: string; // 前の実行の結果の一言（サーバーが日本語で渡す）
  updatedAt?: string;
  updatedByName?: string;
  damaged?: true;
};
export type RuleItem = DecisionRule | Routine;
export type RulesPage = {
  pending?: string[];
  items: RuleItem[];
  agents: { id: string; name: string }[]; // 選べる担当
  sources: string[]; // 選べる情報源（会社ごとに違う・サーバーが渡す）
  kinds: { key: string; label: string }[]; // 判断のルールの分類
  at: string;
};
// 1 ルールの履歴（新しい順）。判断のルールは skill の版のうちそのファイルが変わった所・定期実行は routine の revisions
export type RuleVersion = {
  versionId: string;
  version: number;
  at: string | null;
  byName: string; // 書いた人（照合が戻した版は空でもよい）
  note: string | null;
  deleted: boolean; // この版ではルールが無かった
  byReconcile: boolean; // 照合が戻した版
  current: boolean;
};
// 版の中身を読む（「このバージョンに戻す」は欄に開くだけで書かない・mock 803 行）。deleted: その版にはルールが無かった
export type RuleAtVersion = { ok: true; item: RuleItem } | { ok: true; deleted: true } | { ok: false; message: string };
// 保存・作るの中身（判断のルールと定期実行で欄が違う）
export type RuleDraft =
  | { type: 'rule'; kind: string; title: string; agents: string[]; sources: string[]; timing: RuleTiming; note: string; body: string; routes?: RuleRoute[] }
  | { type: 'routine'; title: string; agentId: string; sources: string[]; body: string; status: 'active' | 'paused'; cron: string; timezone: string; concurrency: RoutineConcurrency; catchUp: RoutineCatchUp; note: string };
// conflict: 開いた後にほかの人が直していた（409）。画面は「ほかの人が直しました」と出して保存しない
export type RuleSaveResult = { ok: true; item: RuleItem } | { ok: false; message: string; conflict?: boolean };
// 秘書に頼む: サーバーが秘書の課題（と話）を作る。案は秘書の話か受信箱の判断カードで届く
export type RuleAskResult = { ok: true; threadId?: string; agentId?: string; issueId?: string } | { ok: false; message: string };

export interface NotifyClient {
  authProvider(signal?: AbortSignal): Promise<string>; // サインインの方法の名前（サーバーの OIDC の設定から）
  // 起動時は通信障害を未ログインと区別する。画面を離れたら signal で中止する。
  me(startup?: { signal: AbortSignal }): Promise<Me | null>;
  signIn(): Promise<Me | null>;
  signOut(): Promise<void>;
  listBindings(): Promise<Binding[]>;
  startBind(code: string): Promise<BindStart>;
  bindState(bindingId: string): Promise<BindState>;
  unbind(bindingId: string): Promise<ActResult>;
  prefs(): Promise<Prefs>;
  setPrefs(p: Prefs): Promise<void>;
  listOffices(): Promise<Office[]>;
  listCards(officeId: string): Promise<Card[]>;
  summary(officeId: string): Promise<Summary | null>;
  act(card: Card, actionId: string, values?: { note?: string; inputs?: Record<string, string> }): Promise<ActResult>;
  markSeen(card: Card): Promise<ActResult>;
  // 片付いた分（新しい順・before より前の 1 ページ）。サーバーに口がまだ無い時は null（画面は「まだ見られません」）。ほかの読む失敗は例外（前の画面を残す）
  listResolved(officeId: string, before?: string): Promise<ResolvedPage | null>;
  // 話の口。読む口は失敗を例外にする（前の画面を残す）。送る口は失敗を画面に出す文で返す
  chatAgents(bindingId: string): Promise<AgentDirectory>;
  listThreads(bindingId: string, agentId: string): Promise<Thread[]>;
  createThread(bindingId: string, input: NewThread): Promise<CreateThreadResult>;
  listMessages(bindingId: string, threadId: string, after?: string, page?:PageRequest): Promise<MessagePage>;
  putChatFile?(bindingId:string, file:ChatFile, scope:{threadId:string|null;cardId?:string;agentId?:string}):Promise<string>;
  sendMessage(bindingId: string, threadId: string, text: string): Promise<SendResult>;
  overview(bindingId: string, onDenied?: () => void): Promise<Overview | null>; // まだ届いていない会社は null
  // タスクボード。サーバーに口がまだ無い時は null（画面は「まだ使えません」）。ほかの読む失敗は例外（前の画面を残す）
  listIssues(bindingId: string): Promise<BoardPage | null>;
  // 状態を変える。失敗は例外にせず画面に出す文で返す
  moveIssue(bindingId: string, issueId: string, to: BoardColumn): Promise<MoveResult>;
  // plugin の画面。口がまだ無い時は null（plugin のタブを出さない）。ほかの読む失敗は例外（前の画面を残す）
  listScreens(bindingId: string): Promise<ScreensPage | null>;
  // 結びつけ（人）ごとの読むだけの文書（予定とタスクのプロジェクトごとの文書など）。無ければ null。ほかの読む失敗は例外
  screenDoc(bindingId: string, pluginKey: string, docId: string): Promise<{ body: unknown; version: string; at: string } | null>;
  // plugin の画面の操作。失敗は例外にせず画面に出す文で返す（行の版が違えば conflict）
  screenAction(bindingId: string, pluginKey: string, a: ScreenActionInput): Promise<ScreenActionResult>;
  // 業務ルール。読む口はサーバーに口がまだ無い時は null（画面は「まだ使えません」）。ほかの読む失敗は例外（前の画面を残す）
  listRules(bindingId: string): Promise<RulesPage | null>;
  ruleHistory(bindingId: string, item: RuleItem): Promise<RuleVersion[] | null | 'gone'>; // gone: このルールは消されている
  ruleAtVersion(bindingId: string, item: RuleItem, versionId: string): Promise<RuleAtVersion>;
  // 書く口は失敗を例外にせず画面に出す文で返す。保存は開いた時の hash（定期実行は版）を付け、変わっていたら断られる。
  // 前の版に戻すのも、版の中身を欄に開いてから、この保存で書く（戻す専用の書く口は持たない）
  saveRule(bindingId: string, item: RuleItem, draft: RuleDraft): Promise<RuleSaveResult>;
  createRule(bindingId: string, draft: RuleDraft): Promise<RuleSaveResult>;
  runRoutine(bindingId: string, item: Routine): Promise<ActResult>;
  askRuleDraft(bindingId: string, text: string, item?: RuleItem): Promise<RuleAskResult>;
}
