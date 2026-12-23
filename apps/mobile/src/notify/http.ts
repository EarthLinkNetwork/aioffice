// 本物の NotifyClient。通知 API（/api/v1/app/*・ADR-0008）を fetch で呼ぶ。
// 端末の部品（保存・ブラウザ）は外から渡す。ここは RN に依らないので node の test で口の呼び方を確かめられる。
import type { Card } from '../card';
import { isUrgent } from '../card.ts';
import { makePkce, webPkceParts, type Pkce } from './pkce.ts';
import type { ActResult, AgentDirectory, BindState, BindStart, Binding, BoardColumn, BoardIssue, BoardPage, ChatMessage, CreateThreadResult, DecisionRule, Me, MessagePage, MoveResult, NotifyClient, Office, Overview, Prefs, ResolvedCard, ResolvedPage, RuleAskResult, RuleAtVersion, RuleItem, RuleSaveResult, RuleVersion, RulesPage, Routine, ScreenActionInput, ScreenActionResult, ScreensPage, SendResult, Summary, Thread } from './client';
import { checkText } from '../chat/logic.ts';
import { BOARD_UNAVAILABLE } from '../board/logic.ts';
import { RESOLVED_LIMIT } from '../inbox/history.ts';
import { CONFLICT, DAMAGED, RULES_UNAVAILABLE } from '../rules/logic.ts';

import { pairDevice, type PendingPair } from './device-pair.ts';

export type TokenStore = { setIfEmpty?(value: string, signal: AbortSignal): Promise<boolean>; get(): Promise<string | null>; set(token: string): Promise<void>; clear(): Promise<void>; clearIfCurrent?(expected: string, signal?: AbortSignal): Promise<boolean> };
// ブラウザでサインインを開き、戻りの URL（aioffice://auth?code=…）を返す。閉じた・やめた時は null
export type OpenAuth = (startUrl: string, redirect: string) => Promise<string | null>;
export type HttpClientOptions = {
  baseUrl: string;
  store: TokenStore;
  openAuth: OpenAuth;
  pkce?: () => Promise<Pkce>; // 既定は WebCrypto（端末では expo-crypto で作ったものを渡す）
  deviceToken?: () => Promise<string>; // 登録の記録が無い時の解除用に、今の端末 token を取り直す（サインアウトの時だけ使う）
  devicePlatform?: 'ios' | 'android'; // 端末の登録で名乗る OS（ios = APNs の token・android = FCM の token）。既定は ios
  signOutWaitMs?: number; // サインアウトの中で待つ所（応答待ちの登録・token の取り直し・解除と signout の通信）ごとの期限。既定 5 秒
  actTimeoutMs?: number; // 押した操作の応答を待つ期限。既定 20 秒（過ぎたら止めて画面に出す）
  verifyWaitMs?: number; // 話の発言の応答が落ちた時、届いたかを読み直す前に待つ時間。既定 2 秒（サーバーが書き終えるのを待つ）
  fetch?: typeof fetch;
  now?: () => number;
};

export const AUTH_REDIRECT = 'aioffice://auth';
export type DeviceEnv = 'sandbox' | 'production';

export interface HttpClient extends NotifyClient {
  pairDevice(code: string, signal: AbortSignal): Promise<PendingPair>;
  registerDevice(token: string, env: DeviceEnv, bundleId: string): Promise<boolean>;
  unregisterDevice(token: string): Promise<void>;
  hasToken(): Promise<boolean>;
  onUnauthorized(cb: () => void): () => void; // 401（token の期限切れなど）でサインイン画面へ戻す合図
}

class Unauthorized extends Error {}
class ListFailed extends Error { constructor(status: number) { super(`list failed: ${status}`); } }
export const READ_TIMEOUT_MS = 20_000;

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });
const MESSAGES: Record<string, string> = {
  'rate-limited': '試す回数が多すぎます。しばらくしてからもう一度',
  'code-not-found': 'この code は見つかりません。plugin が出した code か確かめてください',
  'code-expired': 'この code は期限が切れています。新しく作ってもらってください',
  'invalid-state': 'この code はもう使われています',
  'note-required': '理由を書いてください',
  'invalid-action': 'この操作はできません',
  'binding-not-found': 'この結びつけは見つかりません',
  'binding-not-active': 'この会社とはまだつながっていません',
  'card-not-found': 'この判断はもうありません',
  'action-already-pending': 'この判断は送信済みです。反映まで少し待ってください',
  'invalid-body': '送る中身が正しくありません。アプリを新しくしてください',
  'thread-not-found': 'この話は見つかりません',
  'agent-not-found': 'この担当は見つかりません',
  'text-too-long': '発言は 4000 字までです',
  'issue-not-found': 'この課題は見つかりません（消されたか、ほかで動いています）',
  'need-owner': '担当のいない課題は進行中にできません。Web の課題のページで担当を決めてください',
  'blocked-rule': '止まっているにするには、止めている課題か承認が要ります。Web の課題のページで付けてください',
  'move-already-pending': 'この課題は状態を変える途中です。反映まで少し待ってください',
  'rule-not-found': 'このルールは見つかりません（消されたか、名前が変わりました）',
  'version-not-found': 'この版は見つかりません。履歴を読み直してください',
  'bad-rule': 'ルールの形が正しくありません。欄を確かめてください',
  'not-allowed': 'この会社の業務ルールを直す権限がありません',
  'routine-not-found': 'この定期実行は見つかりません（消されたか、ほかで動いています）',
  'run-already-active': '前の回がまだ動いています',
  'secretary-not-found': 'この会社には秘書がいません',
  // 業務ルールの書き込みは中継で会社に反映する（docs/design/2026-11-29-mobile-rules-relay.md）
  'rule-change-pending': 'このルールは前の保存の反映待ちです。少し待ってから一覧を引いて読み直してください',
};
// サーバーの課題の行を画面が描ける形にそろえる。id・title・column が合わない行は落とす（描画を例外で落とさない）
const COLUMN_KEYS = new Set<string>(['todo', 'doing', 'review', 'back', 'blocked', 'done']);
const optStr = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
export function toIssue(raw: unknown): BoardIssue | null {
  const o = raw as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') return null;
  const id = typeof o.id === 'number' ? String(o.id) : o.id;
  if (typeof id !== 'string' || !id || typeof o.title !== 'string' || typeof o.column !== 'string' || !COLUMN_KEYS.has(o.column)) return null;
  const x: BoardIssue = {
    id, title: o.title, column: o.column as BoardColumn,
    labels: Array.isArray(o.labels) ? o.labels.filter((l): l is string => typeof l === 'string') : [],
    agentName: typeof o.agentName === 'string' ? o.agentName : '',
  };
  for (const k of ['agentId', 'assigneeUserId', 'due', 'note', 'doneAt', 'updatedAt', 'url'] as const) { const v = optStr(o[k]); if (v) x[k] = v; }
  if (o.mine === true) x.mine = true;
  // 課題の本文と最近の経緯（TestFlight の指摘 F4）。形の違う行は落とし、長さは約束の上限で切る
  if (typeof o.body === 'string' && o.body.trim()) x.body = o.body.trim().slice(0, ISSUE_BODY_MAX);
  if (Array.isArray(o.recent)) {
    const recent = o.recent.flatMap(r => {
      const e = r as Record<string, unknown> | null;
      if (!e || typeof e !== 'object' || typeof e.text !== 'string' || !e.text.trim()) return [];
      return [{ author: typeof e.author === 'string' ? e.author : '', at: typeof e.at === 'string' ? e.at : '', text: e.text.trim().slice(0, ISSUE_COMMENT_MAX) }];
    }).slice(0, ISSUE_RECENT_MAX);
    if (recent.length) x.recent = recent;
  }
  return x;
}
export const ISSUE_BODY_MAX = 2000;
export const ISSUE_COMMENT_MAX = 200;
export const ISSUE_RECENT_MAX = 3;
// サーバーの片付いた分の行を画面が描ける形にそろえる。id・bindingId・title・decision・decidedBy・decidedAt が合わない行は落とす
const BY_KEYS = new Set<string>(['human', 'ai']);
export function toResolved(raw: unknown): ResolvedCard | null {
  const o = raw as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') return null;
  const id = typeof o.id === 'number' ? String(o.id) : o.id;
  if (typeof id !== 'string' || !id || typeof o.bindingId !== 'string' || !o.bindingId || typeof o.title !== 'string'
    || typeof o.decision !== 'string' || typeof o.decidedBy !== 'string' || !BY_KEYS.has(o.decidedBy)
    || typeof o.decidedAt !== 'string' || !Number.isFinite(Date.parse(o.decidedAt))) return null;
  const x: ResolvedCard = {
    id, bindingId: o.bindingId, title: o.title, decision: o.decision, decidedBy: o.decidedBy as ResolvedCard['decidedBy'], decidedAt: o.decidedAt,
    decidedByName: typeof o.decidedByName === 'string' ? o.decidedByName : '',
    agentName: typeof o.agentName === 'string' ? o.agentName : '',
  };
  const ref = optStr(o.ref);
  if (ref && /^answer:[a-f0-9]{32}$/.test(ref)) x.requestVersion=ref.slice(7);
  else if (ref) x.ref = ref;
  return x;
}
// 404 でも、この code の時は口はある（結びつけ・課題が無いだけ）
// 画面の一覧の答え。通知 API は { screens: [{ pluginKey, body, version: 数, at }] } を返す（ADR-0013）。前の形 { docs: [{ pluginKey, version, doc }] } も読む
export function screensPageOf(status: number, body: any): ScreensPage {
  const list: unknown[] | null = Array.isArray(body?.screens) ? body.screens : Array.isArray(body?.docs) ? body.docs : null;
  if (status !== 200 || !list) throw new ListFailed(status);
  const docs = list.flatMap(d => {
    const o = d as { pluginKey?: unknown; version?: unknown; doc?: unknown; body?: unknown; at?: unknown } | null;
    const version = typeof o?.version === 'number' || typeof o?.version === 'string' ? String(o.version) : '';
    return o && typeof o.pluginKey === 'string' && o.pluginKey && version ? [{ pluginKey: o.pluginKey, version, doc: 'body' in o ? o.body : o.doc }] : [];
  });
  return { docs, at: String(body.at ?? '') };
}

const KNOWN_404 = new Set(['binding-not-found', 'binding-not-active', 'issue-not-found', 'rule-not-found', 'routine-not-found', 'version-not-found', 'secretary-not-found']);

// サーバーの業務ルールの行を画面が描ける形にそろえる。type・id・title が合わない行と、欠かせない欄の型が違う行は落とす（描画を例外で落とさない）
// 描ける行でも、そろえる時に値を落とした・既定に置き換えた欄があれば damaged にする（そのまま保存するとサーバーの値を黙って消すので、保存させない）
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []);
const posInt = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
const cleanStrs = (v: unknown): boolean => Array.isArray(v) && v.every(x => typeof x === 'string' && x !== '');
const isKey = (v: unknown, keys: readonly string[]): boolean => typeof v === 'string' && keys.includes(v);
// routes は channel と agent の 2 つの欄だけ（rule-file.mjs と同じ）。余分な欄があれば落とさずに damaged にする
const ROUTE_KEYS = ['agent', 'channel'];
const isRoute = (r: unknown): r is { channel: string; agent: string } => !!r && typeof r === 'object' && Object.keys(r as object).sort().join(',') === ROUTE_KEYS.join(',') && typeof (r as { channel?: unknown }).channel === 'string' && !!(r as { channel: string }).channel && typeof (r as { agent?: unknown }).agent === 'string' && !!(r as { agent: string }).agent;
const CONCURRENCY_KEYS = ['skip_if_active', 'coalesce_if_active', 'always_enqueue'] as const;
const CATCH_UP_KEYS = ['skip_missed', 'enqueue_missed_with_cap'] as const;
export function toRuleItem(raw: unknown): RuleItem | null {
  const o = raw as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || typeof o.id !== 'string' || !o.id || typeof o.title !== 'string') return null;
  if (o.type === 'rule') {
    if (typeof o.kind !== 'string' || typeof o.hash !== 'string' || !o.hash || (o.timing !== 'always' && o.timing !== 'on-demand')) return null;
    const x: DecisionRule = {
      type: 'rule', id: o.id, kind: o.kind, title: o.title, agents: strs(o.agents), sources: strs(o.sources), timing: o.timing,
      note: typeof o.note === 'string' ? o.note : '', body: typeof o.body === 'string' ? o.body : '', hash: o.hash, version: posInt(o.version),
    };
    let bad = !cleanStrs(o.agents) || !cleanStrs(o.sources) || typeof o.note !== 'string' || typeof o.body !== 'string';
    if (o.routes !== undefined) {
      const rs = Array.isArray(o.routes) ? o.routes as unknown[] : [];
      x.routes = rs.filter(isRoute).map(r => ({ channel: r.channel, agent: r.agent }));
      if (!Array.isArray(o.routes) || x.routes.length !== rs.length) bad = true;
    }
    for (const k of ['updatedAt', 'updatedByName'] as const) { const v = optStr(o[k]); if (v) x[k] = v; }
    if (bad) x.damaged = true;
    return x;
  }
  if (o.type === 'routine') {
    if (typeof o.cron !== 'string' || typeof o.revisionId !== 'string' || !o.revisionId) return null;
    const x: Routine = {
      type: 'routine', id: o.id, title: o.title, agentId: typeof o.agentId === 'string' ? o.agentId : '', sources: strs(o.sources),
      body: typeof o.body === 'string' ? o.body : '', status: o.status === 'paused' ? 'paused' : 'active', cron: o.cron,
      timezone: typeof o.timezone === 'string' && o.timezone ? o.timezone : 'UTC',
      concurrency: isKey(o.concurrency, CONCURRENCY_KEYS) ? o.concurrency as Routine['concurrency'] : 'skip_if_active',
      catchUp: isKey(o.catchUp, CATCH_UP_KEYS) ? o.catchUp as Routine['catchUp'] : 'skip_missed',
      revisionId: o.revisionId, version: posInt(o.version),
    };
    for (const k of ['nextRunAt', 'lastRunAt', 'lastRunStatus', 'updatedAt', 'updatedByName'] as const) { const v = optStr(o[k]); if (v) x[k] = v; }
    if (typeof o.agentId !== 'string' || !cleanStrs(o.sources) || typeof o.body !== 'string' || !isKey(o.status, ['active', 'paused'])
      || typeof o.timezone !== 'string' || !o.timezone || !isKey(o.concurrency, CONCURRENCY_KEYS) || !isKey(o.catchUp, CATCH_UP_KEYS)) x.damaged = true;
    return x;
  }
  return null;
}
export function toRuleVersion(raw: unknown): RuleVersion | null {
  const o = raw as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || typeof o.versionId !== 'string' || !o.versionId) return null;
  return {
    versionId: o.versionId, version: posInt(o.version), at: typeof o.at === 'string' ? o.at : null,
    byName: typeof o.byName === 'string' ? o.byName : '', note: typeof o.note === 'string' ? o.note : null,
    deleted: o.deleted === true, byReconcile: o.byReconcile === true, current: o.current === true,
  };
}
const objs = <T extends string>(v: unknown, keys: readonly T[]): Record<T, string>[] =>
  (Array.isArray(v) ? v.filter((x): x is Record<T, string> => !!x && typeof x === 'object' && keys.every(k => typeof (x as Record<string, unknown>)[k] === 'string')).map(x => Object.fromEntries(keys.map(k => [k, x[k]])) as Record<T, string>) : []);

export function createHttpClient(opts: HttpClientOptions): HttpClient {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const doFetch = opts.fetch ?? fetch;
  const listeners = new Set<() => void>();
  let lastDevice: string | null = null; // 最後に登録した端末 token（解除に使う。getDevicePushTokenAsync を呼び直さない）
  const pendingRegs = new Set<Promise<unknown>>(); // 応答待ちの登録（サインアウトは待ってから解除する）
  let signingOut = false; // サインアウト中・後は登録しない（遅れて届いた token の event が DELETE の後に登録しないため）
  // 401 の対象を例外の本文や公開プロパティに入れない。
  const rejectedSession = new WeakMap<Unauthorized, string>();
  const api = `${base}/api/v1/app`;

  type Res = { status: number; body: any };
  // onSend: 通信を始める直前に呼ぶ（送る口が「送る前の失敗」か「送った後の失敗」かを見分ける）
  const call = async (method: string, path: string, body?: unknown, auth = true, signal?: AbortSignal, onSend?: () => void, onDenied?: () => void, expectedSession?: string): Promise<Res> => {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const t = auth ? await opts.store.get() : null;
    if (auth) {
      if (expectedSession !== undefined && expectedSession !== t) throw new Error('接続が変わりました');
      if (!t) { onDenied?.(); throw new Unauthorized(); }
      headers.authorization = `Bearer ${t}`;
    }
    onSend?.();
    const r = await doFetch(`${api}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), ...(signal ? { signal } : {}) });
    // 応答本文や端末登録の解除を待つ前に、保護された表示を消す。
    if (auth && (r.status === 401 || r.status === 403)) onDenied?.();
    if (t && r.status === 401) {
      const error = new Unauthorized();
      rejectedSession.set(error, t);
      throw error;
    }
    const json = await r.json().catch(() => ({}));
    return { status: r.status, body: json };
  };
  // 401 は token を消してサインイン画面へ戻す。ほかの失敗（通信など）は呼び元に返す
  // 401 を受けた時点で、持っている最後の端末 token の DELETE を試みる（token が無効で失敗してもよい。古い sub に登録が残るのを減らす）
  const within = async <T,>(p: Promise<T>): Promise<T | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), opts.signOutWaitMs ?? 5000);
    });
    try { return await Promise.race([p.catch(() => undefined), deadline]); }
    finally { clearTimeout(timer); }
  };
  const dropDevice = async (session?: string) => {
    if (!lastDevice) return;
    const t = lastDevice; lastDevice = null;
    await within(call('DELETE', '/devices', { token: t }, true, undefined, undefined, undefined, session));
  };
  const guarded = async <T>(f: () => Promise<T>): Promise<T> => {
    try { return await f(); } catch (e) {
      if (e instanceof Unauthorized) {
        const saved = rejectedSession.get(e);
        if (saved && await opts.store.get() !== saved) throw e;
        if (!saved && await opts.store.get()) throw e;
        if (saved) await dropDevice(saved);
        if (saved && opts.store.clearIfCurrent) {
          if (!await opts.store.clearIfCurrent(saved)) throw e;
        } else if (saved && await opts.store.get() === saved) {
          await opts.store.clear();
        }
        listeners.forEach(cb => cb());
      }
      throw e;
    }
  };
  const msg = (r: Res, fallback: string) => MESSAGES[r.body?.code] ?? fallback;
  const bid = (id: string) => encodeURIComponent(id);

  // GET /cards は全件を 1 回取り、結びつけごとの絞り込みは手元で行う。同時に呼ばれた分は 1 回の通信を共有する
  let inflight: Promise<Card[]> | null = null;
  const fetchAll = (): Promise<Card[]> => {
    // 200 でない時は空の一覧にせず失敗にする（空にすると件・会社が 0 に見える。呼び元は前の一覧を残す）
    if(inflight)return inflight;
    const request:Promise<Card[]>=call('GET', '/cards')
      .then(r => { if (r.status !== 200 || !Array.isArray(r.body?.cards)) throw new ListFailed(r.status); return r.body.cards as Card[]; })
      .finally(() => { if(inflight===request)inflight=null; });
    inflight=request;
    return request;
  };
  const fetchCards = async (bindingId?: string): Promise<Card[]> => {
    const all = await fetchAll();
    return bindingId ? all.filter(c => c.bindingId === bindingId) : all;
  };

  // guard しない形（呼び元の guarded が 401 を 1 回だけ処理する）
  const rawBindings = async (): Promise<Binding[]> => {
    const r = await call('GET', '/bindings');
    if (r.status !== 200 || !Array.isArray(r.body?.bindings)) throw new ListFailed(r.status);
    return r.body.bindings as Binding[];
  };

  // 話の発言（新しい話・続き）を送る口: 通信の失敗・応答の無さ・401 も例外にせず、画面に出す文を返す（act と同じ 20 秒の期限）。通信の失敗・期限の時は、サーバーが保存した後に応答だけ落ちたことがある。
  // 押し直すと同じ発言が 2 つでき担当が 2 回起きる（口に重複を除く鍵がまだ無い）ので、届いたかを読み直してから答える:
  // 届いていれば送れたにする／見つからない・確かめられない時は、押し直させずに引いて読み直してもらう。
  // 送った後の失敗・期限切れでは、端末が諦めてもサーバーは保存を続けていることがある（読み直しの後に保存が終わる）ので、見つからなくても「届いていない」とは言い切らない。
  // 言い切るのは通信を始める前に落ちたと分かる時だけ（token を読めない等。この時は読み直さない）
  const UNSURE = Symbol('unsure');
  const pressChat = async <T extends { ok: true }>(path: string, body: unknown, ok: (r: Res) => T | null, fallback: string, verify: (since: number) => Promise<T | null>): Promise<T | { ok: false; message: string; notSent?:true }> => {
    const since = (opts.now ?? Date.now)();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), opts.actTimeoutMs ?? 20_000);
    let lost: string;
    let sent = false;
    try {
      return await guarded(async () => {
        const r = await call('POST', path, body, true, ac.signal, () => { sent = true; });
        const result=ok(r);
        if (result) return result;
        const rejected=fail(msg(r, `${fallback}（${r.status}）`));
        return [400,403,404,413,422,429].includes(r.status) ? {...rejected,notSent:true as const} : rejected;
      });
    } catch (e) {
      if (e instanceof Unauthorized) return { ...fail('サインインし直してください'), notSent: true };
      if (!sent) return { ...fail(`${fallback}。届いていません。もう一度押してください`), notSent:true };
      lost = ac.signal.aborted ? '応答がありません' : '通信できませんでした';
    } finally { clearTimeout(timer); }
    const wait = opts.verifyWaitMs ?? 2000;
    if (wait > 0) await new Promise(res => setTimeout(res, wait));
    let found: T | null | typeof UNSURE;
    try { found = await verify(since); } catch (e) {
      if (e instanceof Unauthorized) return fail('サインインし直してください');
      found = UNSURE;
    }
    if (found === UNSURE || found === null) return fail(`${lost}。届いたか確かめられないので、電波を確かめて話を引いて読み直し、届いていない時だけもう一度送ってください`);
    return found;
  };
  // 送った時より前の発言は今回の物ではない（端末とサーバーの時計のずれは 2 分まで見る）
  const SKEW_MS = 2 * 60 * 1000;
  const isFresh = (at: string, since: number) => { const t = Date.parse(at); return Number.isFinite(t) && t >= since - SKEW_MS; };
  const findMine = (ms: ChatMessage[], text: string, since: number): ChatMessage | null =>
    [...ms].reverse().find(m => m.role === 'me' && m.text === text && isFresh(m.at, since)) ?? null;
  // 読む口: 200 でなければ失敗にする（呼び元は前の画面を残す）。応答が無い時も同じ期限で止める
  const read = async (path: string, onDenied?: () => void): Promise<Res> => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), opts.actTimeoutMs ?? READ_TIMEOUT_MS);
    try { return await guarded(() => call('GET', path, undefined, true, ac.signal, undefined, onDenied)); } finally { clearTimeout(timer); }
  };
  const chatBase = (b: string) => `/bindings/${bid(b)}`;
  // 業務ルールの書く口: 失敗は例外にせず画面に出す文で返す（act と同じ 20 秒の期限）。409 は開いた後にほかの人が直した印
  // 409 でも code が知っている物（already-current・run-already-active）はその文を出す
  const pressRule = async (method: string, path: string, body: unknown, fallback: string): Promise<{ ok: true; raw: Res } | { ok: false; message: string; conflict?: boolean }> => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), opts.actTimeoutMs ?? 20_000);
    try {
      return await guarded(async () => {
        const r = await call(method, path, body, true, ac.signal);
        if (r.status === 200 || r.status === 201 || r.status === 202) return { ok: true as const, raw: r };
        if (r.status === 409 && !MESSAGES[r.body?.code]) return { ok: false as const, message: CONFLICT, conflict: true };
        if (r.status === 404 && !KNOWN_404.has(r.body?.code)) return fail(RULES_UNAVAILABLE);
        return fail(msg(r, `${fallback}（${r.status}）`));
      });
    } catch (e) {
      if (e instanceof Unauthorized) return fail('サインインし直してください');
      return fail(ac.signal.aborted ? '応答がありません。一覧を引いて読み直し、変わっていない時だけもう一度' : '通信できませんでした。電波を確かめて、もう一度');
    } finally { clearTimeout(timer); }
  };
  const withItem = async (p: ReturnType<typeof pressRule>, fallback: string): Promise<RuleSaveResult> => {
    const r = await p;
    if (!r.ok) return r;
    const item = toRuleItem(r.raw.body?.item);
    return item ? { ok: true, item } : fail(`${fallback}か分かりません。応答の形が違います。一覧を引いて読み直してください`);
  };
  const ruleGuard = (item: RuleItem) => (item.type === 'rule' ? { expectedHash: item.hash } : { baseRevisionId: item.revisionId });

  const self: HttpClient = {
    async authProvider(signal) {
      try {
        const r = await call('GET', '/auth/provider', undefined, false, signal);
        return r.status === 200 && typeof r.body?.name === 'string' ? r.body.name.trim() : '';
      } catch { return ''; }
    },
    async me(startup) {
      const saved = await opts.store.get();
      if (!saved || startup?.signal.aborted) return null;
      const checkSession = async () => {
        if (await opts.store.get() !== saved || startup?.signal.aborted) throw new Error('接続が変わりました');
      };
      try {
        const r = await call('GET', '/me', undefined, true, startup?.signal, undefined, undefined, saved);
        await checkSession();
        if (r.status !== 200 || typeof r.body?.email !== 'string' || !r.body.email.trim()) {
          throw new Error('本人確認に失敗しました');
        }
        return { email: r.body.email, provider: String(r.body.provider ?? ''), ...(typeof r.body.sub === 'string' && r.body.sub ? { sub: r.body.sub } : {}) };
      } catch (e) {
        if (startup?.signal.aborted) return null;
        if (e instanceof Unauthorized) {
          await checkSession();
          await dropDevice(saved);
          await checkSession();
          if (opts.store.clearIfCurrent) {
            if (!await opts.store.clearIfCurrent(saved, startup?.signal)) throw new Error('接続が変わりました');
          } else {
            await opts.store.clear();
          }
          return null;
        }
        if (startup) throw e;
        return null; // 通信できない時は保存情報を残す
      }
    },
    pairDevice(code,signal) {
      return pairDevice({
        post: (body,abort) => call('POST','/auth/device',body,false,abort),
        pkce: opts.pkce ?? (() => makePkce(webPkceParts)),
        occupied: () => opts.store.get(),
        save: async (token,abort) => {
          if (!await opts.store.setIfEmpty?.(token,abort)) return false;
          signingOut = false;
          return true;
        },
        timeout: READ_TIMEOUT_MS,
      },code,signal);
    },
    async signIn() {
      const { verifier, challenge } = await (opts.pkce ?? (() => makePkce(webPkceParts)))(); // 1 回ごとに作り、token を受けたら捨てる
      const back = await opts.openAuth(
        `${api}/auth/start?redirect=${encodeURIComponent(AUTH_REDIRECT)}&code_challenge=${challenge}&code_challenge_method=S256`, AUTH_REDIRECT);
      if (!back) return null;
      const code = new URL(back).searchParams.get('code'); // ?error=… の時は code が無い
      if (!code) return null;
      const r = await call('POST', '/auth/token', { code, code_verifier: verifier }, false);
      if (r.status !== 200 || typeof r.body?.token !== 'string') return null;
      if (opts.store.setIfEmpty) {
        if (!await opts.store.setIfEmpty(r.body.token, new AbortController().signal)) return null;
      } else {
        await opts.store.set(r.body.token);
      }
      signingOut = false;
      return { email: String(r.body.me.email), provider: String(r.body.me.provider) };
    },
    async signOut() {
      // 待つ所はどれも期限つき（電波が無いと通信も getDevicePushTokenAsync も返らないことがある）。期限を過ぎたら諦めて進み、token は必ず消す
      signingOut = true; // 最初に立てる。以後の registerDevice は送らない
      await within(Promise.allSettled([...pendingRegs])); // 応答待ちの登録があれば、成否どちらでも待つ（成功すれば lastDevice に残る）
      // 記録が無い（前の起動で登録・今回の登録が失敗など）時は端末 token を取り直す。印が立っているので、そこで出る event の登録は送られない
      let dev = lastDevice; lastDevice = null;
      if (!dev && opts.deviceToken) dev = (await within(opts.deviceToken())) ?? null;
      const t = await opts.store.get();
      if (t) {
        if (dev) await within(call('DELETE', '/devices', { token: dev }));
        await within(call('POST', '/auth/signout', {}));
      }
      await opts.store.clear();
    },
    async listBindings() { return guarded(rawBindings); },
    async startBind(code): Promise<BindStart> {
      return guarded(async () => {
        const r = await call('POST', '/bindings', { code: code.trim() });
        return r.status === 201 || r.status === 200 ? { ok: true, bindingId: r.body.bindingId, company: r.body.company } : fail(msg(r, 'つなげませんでした'));
      });
    },
    async bindState(id): Promise<BindState> {
      return guarded(async () => {
        const r = await call('GET', `/bindings/${bid(id)}`);
        return r.status === 200 ? (r.body.state as BindState) : 'expired';
      });
    },
    async unbind(id): Promise<ActResult> {
      return guarded(async () => {
        const r = await call('DELETE', `/bindings/${bid(id)}`);
        return r.status === 200 ? { ok: true } : fail(msg(r, '解除できませんでした'));
      });
    },
    async prefs() {
      return guarded(async () => {
        const r = await call('GET', '/prefs');
        // 200 でない時に既定値（false）を作ると、切り替えでサーバーの設定を誤った値に上書きする。失敗にする
        if (r.status !== 200) throw new ListFailed(r.status);
        return { approvals: !!r.body.approvals, decisions: !!r.body.decisions, quiet: r.body.quiet ?? { from: '23:00', to: '7:00' } } as Prefs;
      });
    },
    async setPrefs(p) {
      await guarded(() => call('PUT', '/prefs', p));
    },
    // オフィス = 結びつけ（officeId = bindingId）。件数は未読 card をまとめて 1 回で数える
    async listOffices() {
      return guarded(async () => {
        const [bs, cards] = await Promise.all([rawBindings(), fetchCards()]);
        return bs.map((b): Office => ({
          id: b.id, name: b.company, canView: b.decisions === 'approved',
          pending: cards.filter(c => (c as Card & { bindingId?: string }).bindingId === b.id).length,
        }));
      });
    },
    async listCards(officeId) { return guarded(() => fetchCards(officeId)); },
    async summary(officeId): Promise<Summary | null> {
      return guarded(async () => {
        const cards = await fetchCards(officeId);
        return { pending: cards.length, urgent: cards.filter(c => isUrgent(c, (opts.now ?? Date.now)())).length };
      });
    },
    // 片付いた分: GET /cards?state=resolved&before=<at>&limit=50（全社の分を新しい順に返す口。今の会社の物だけを出す）
    async listResolved(officeId, before): Promise<ResolvedPage | null> {
      const q = `?state=resolved${before ? `&before=${encodeURIComponent(before)}` : ''}&limit=${RESOLVED_LIMIT}`;
      const r = await read(`/cards${q}`);
      if (r.status === 404 && !r.body?.code) return null; // 口がまだ無い
      if (r.status !== 200 || !Array.isArray(r.body?.cards)) throw new ListFailed(r.status);
      const raw = r.body.cards as unknown[];
      const rows = raw.map(toResolved).filter((x): x is ResolvedCard => !!x);
      // 片付いた分を知らない前のサーバーは state を無視して判断待ちを返す。片付いた形の行が 1 つも無ければ「まだ見られません」にする
      if (r.body.state !== 'resolved' && raw.length && !rows.length) return null;
      // 次に読む所: サーバーが next を返せばそれ。無ければ、limit の枚数が来た時だけ一番古い時（来なければ前はもう無い）
      const ats = raw.map(x => (x as { decidedAt?: unknown } | null)?.decidedAt).filter((a): a is string => typeof a === 'string' && Number.isFinite(Date.parse(a)));
      const oldest = ats.sort((a, b) => Date.parse(a) - Date.parse(b))[0];
      let next: string | null = typeof r.body.next === 'string' && r.body.next ? r.body.next
        : r.body.next === null ? null
        : raw.length >= RESOLVED_LIMIT && oldest ? oldest : null;
      if (next && next === before) next = null; // 進まない時は止める（同じページを読み続けない）
      return { cards: rows.filter(x => x.bindingId === officeId), next };
    },
    async act(card, actionId, values): Promise<ActResult> {
      const bindingId = card.bindingId;
      if (!bindingId) return fail('この判断の結びつけが分かりません');
      // 押した操作は、通信の失敗・応答の無さも必ず画面に出す文にする（例外にすると画面は何も出さず固まる）
      let started=false;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), opts.actTimeoutMs ?? 20_000);
      try {
        return await guarded(async () => {
          const payload=card.requestVersion ? {...values,inputs:{...values?.inputs,'aio:requestVersion':card.requestVersion}} : values;
          const r = await call('POST', `/bindings/${bid(bindingId)}/cards/${bid(card.id)}/actions`, { actionId, ...(payload ? { values:payload } : {}) }, true, ac.signal,()=>{started=true;});
          inflight=null;
          if(r.status>=500 || r.body?.code==='action-already-pending')return {...fail(msg(r,'回答の受付を確認しています')),uncertain:true};
          return r.status === 200 ? { ok: true } : fail(msg(r, `送れませんでした（${r.status}）`));
        });
      } catch (e) {
        if (e instanceof Unauthorized) return fail('サインインし直してください');
        if(!started)return fail('端末の接続を確認できず、送信できませんでした。もう一度お試しください');
        inflight=null;
        return {...fail(ac.signal.aborted ? '応答がありません。受付を確認しています' : '通信できませんでした。受付を確認しています'),uncertain:true};
      } finally { clearTimeout(timer); }
    },
    async markSeen(card): Promise<ActResult> {
      const bindingId = card.bindingId;
      if (!bindingId) return fail('この判断の結びつけが分かりません');
      return guarded(async () => {
        const r = await call('POST', `/bindings/${bid(bindingId)}/cards/${bid(card.id)}/seen`, {});
        if(r.status===200)inflight=null;
        return r.status === 200 ? { ok: true } : fail(msg(r, '見たにできませんでした'));
      });
    },
    async chatAgents(bindingId): Promise<AgentDirectory> {
      const r = await read(`${chatBase(bindingId)}/agents`);
      if (r.status !== 200 || !Array.isArray(r.body?.departments)) throw new ListFailed(r.status);
      return { departments: r.body.departments, secretaryId: String(r.body.secretaryId ?? '') };
    },
    async listThreads(bindingId, agentId): Promise<Thread[]> {
      const r = await read(`${chatBase(bindingId)}/threads?agentId=${encodeURIComponent(agentId)}`);
      if (r.status !== 200 || !Array.isArray(r.body?.threads)) throw new ListFailed(r.status);
      return r.body.threads as Thread[];
    },
    async createThread(bindingId, input): Promise<CreateThreadResult> {
      const bad = checkText(input.text);
      if (bad) return {...fail(bad),notSent:true};
      const body = { agentId: input.agentId, text: input.text, ...(input.key ? {key:input.key} : {}), ...(input.cardId ? { cardId: input.cardId } : {}) };
      let existing:Thread|undefined;
      const result=await pressChat(`${chatBase(bindingId)}/threads`, body,
        r => {
          if (r.status === 201 && r.body?.thread?.id) return {ok:true as const,thread:r.body.thread as Thread};
          if (input.key && r.status===200 && r.body?.created===false &&
              typeof r.body.thread?.id==='string' && r.body.thread.id && r.body.thread.agentId===input.agentId) {
            existing=r.body.thread as Thread;
          }
          return null;
        }, '話を始められませんでした',
        async since => {
          // 送った後に動いた話（新しい順）の最初の発言が今回の文なら、その話が作られている
          const ts = (await self.listThreads(bindingId, input.agentId)).filter(t => isFresh(t.lastMessageAt, since)).slice(0, 5);
          for (const t of ts) {
            const p = await self.listMessages(bindingId, t.id);
            const first = p.messages[0];
            if (first && first.role === 'me' && first.text === input.text && isFresh(first.at, since)) return { ok: true as const, thread: t };
          }
          return null;
        });
      if(existing)return {ok:false,existing,message:'別の端末で相談が始まりました。履歴を確認し、未送信の内容を送ってください。'};
      return result;
    },
    async putChatFile(bindingId,file,scope){
      const r=await guarded(()=>call('POST',chatBase(bindingId)+'/chat-files',{...scope,...file},true));
      if (r.status!==201 || typeof r.body?.id!=='string' || !/^[a-zA-Z0-9_-]+$/.test(r.body.id))
        throw new Error('添付を保存できませんでした');
      return r.body.id;
    },
    async listMessages(bindingId, threadId, after,page): Promise<MessagePage> {
      const q=after?'?after='+encodeURIComponent(after):page?'?limit='+page.limit+(page.before?'&before='+encodeURIComponent(page.before):''):'';
      const r = await read(`${chatBase(bindingId)}/threads/${bid(threadId)}/messages${q}`);
      if (r.status !== 200 || !Array.isArray(r.body?.messages)) throw new ListFailed(r.status);
      return {messages:r.body.messages as ChatMessage[],status:r.body.status,
        ...(typeof r.body.before==='string'?{before:r.body.before}:{})};
    },
    async sendMessage(bindingId, threadId, text): Promise<SendResult> {
      const bad = checkText(text);
      if (bad) return fail(bad);
      return pressChat(`${chatBase(bindingId)}/threads/${bid(threadId)}/messages`, { text },
        r => (r.status === 201 && r.body?.message?.id ? { ok: true as const, sent: r.body.message as ChatMessage } : null), '送れませんでした',
        async since => {
          const sent = findMine((await self.listMessages(bindingId, threadId)).messages, text, since);
          return sent ? { ok: true as const, sent } : null;
        });
    },
    async overview(bindingId, onDenied): Promise<Overview | null> {
      const r = await read(`${chatBase(bindingId)}/overview`, onDenied);
      if (r.status === 404) {
        if (!KNOWN_404.has(r.body?.code)) return null;
        onDenied?.();
      }
      if (r.status !== 200 || !r.body?.whole) throw new ListFailed(r.status);
      return r.body as Overview;
    },
    async listIssues(bindingId): Promise<BoardPage | null> {
      const r = await read(`${chatBase(bindingId)}/issues`);
      if (r.status === 404 && !KNOWN_404.has(r.body?.code)) return null; // 口がまだ無い
      if (r.status !== 200 || !Array.isArray(r.body?.issues)) throw new ListFailed(r.status);
      return { issues: (r.body.issues as unknown[]).map(toIssue).filter((x): x is BoardIssue => !!x), at: String(r.body.at ?? '') };
    },
    async moveIssue(bindingId, issueId, to: BoardColumn): Promise<MoveResult> {
      // 押した操作なので、通信の失敗・応答の無さも画面に出す文にする（act と同じ 20 秒の期限）
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), opts.actTimeoutMs ?? 20_000);
      try {
        return await guarded(async () => {
          const r = await call('POST', `${chatBase(bindingId)}/issues/${bid(issueId)}/move`, { to }, true, ac.signal);
          if (r.status === 200) return { ok: true as const, applied: true };
          if (r.status === 202) return { ok: true as const, applied: false };
          if (r.status === 404 && !KNOWN_404.has(r.body?.code)) return fail(BOARD_UNAVAILABLE);
          return fail(msg(r, `状態を変えられませんでした（${r.status}）`));
        });
      } catch (e) {
        if (e instanceof Unauthorized) return fail('サインインし直してください');
        return fail(ac.signal.aborted ? '応答がありません。ボードを引いて読み直し、変わっていない時だけもう一度' : '通信できませんでした。電波を確かめて、もう一度');
      } finally { clearTimeout(timer); }
    },
    // plugin の画面: GET /bindings/:b/screens（その人に見える文書だけ）
    async listScreens(bindingId): Promise<ScreensPage | null> {
      const r = await read(`${chatBase(bindingId)}/screens`);
      if (r.status === 404 && !KNOWN_404.has(r.body?.code)) return null; // 口がまだ無い
      return screensPageOf(r.status, r.body);
    },
    // 結びつけ（人）ごとの読むだけの文書: GET /bindings/:b/screens/:pluginKey/docs/:docId → { body, version, at }。無ければ null
    async screenDoc(bindingId, pluginKey, docId): Promise<{ body: unknown; version: string; at: string } | null> {
      const r = await read(`${chatBase(bindingId)}/screens/${bid(pluginKey)}/docs/${bid(docId)}`);
      if (r.status === 404) return null;
      if (r.status !== 200 || !r.body || typeof r.body !== 'object') throw new ListFailed(r.status);
      return { body: r.body.body, version: String(r.body.version ?? ''), at: String(r.body.at ?? '') };
    },
    async screenAction(bindingId, pluginKey, a: ScreenActionInput): Promise<ScreenActionResult> {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), opts.actTimeoutMs ?? 20_000);
      try {
        return await guarded(async () => {
          const r = await call('POST', `${chatBase(bindingId)}/screens/${bid(pluginKey)}/actions`, a, true, ac.signal);
          const toast = typeof r.body?.toast === 'string' ? r.body.toast : undefined;
          if (r.status === 200) return { ok: true as const, applied: true, ...(toast ? { toast } : {}) };
          if (r.status === 202) return { ok: true as const, applied: false, ...(toast ? { toast } : {}) };
          if (r.status === 409) return { ok: false as const, conflict: true, message: msg(r, 'ほかで変わりました。読み直してからもう一度') };
          if (r.status === 404 && !KNOWN_404.has(r.body?.code)) return { ok: false as const, message: 'この画面の操作はまだ使えません' };
          return { ok: false as const, message: msg(r, `送れませんでした（${r.status}）`) };
        });
      } catch (e) {
        if (e instanceof Unauthorized) return { ok: false, message: 'サインインし直してください' };
        return { ok: false, message: ac.signal.aborted ? '応答がありません。画面を引いて読み直し、変わっていない時だけもう一度' : '通信できませんでした。電波を確かめて、もう一度' };
      } finally { clearTimeout(timer); }
    },
    // 業務ルール: GET /bindings/:b/rules（判断のルールと定期実行を 1 つの一覧で・選べる担当・情報源・分類）
    async listRules(bindingId): Promise<RulesPage | null> {
      const r = await read(`${chatBase(bindingId)}/rules`);
      if (r.status === 404 && !KNOWN_404.has(r.body?.code)) return null; // 口がまだ無い
      if (r.status !== 200 || !Array.isArray(r.body?.items)) throw new ListFailed(r.status);
      return {
        pending: [...strs(r.body.pending), ...r.body.items.filter((x: any) => x?.pending === true).map((x: any) => x.id)],
        items: (r.body.items as unknown[]).map(toRuleItem).filter((x): x is RuleItem => !!x),
        agents: objs(r.body.agents, ['id', 'name'] as const), sources: strs(r.body.sources), kinds: objs(r.body.kinds, ['key', 'label'] as const),
        at: String(r.body.at ?? ''),
      };
    },
    // 1 つの履歴: GET /bindings/:b/rules/:id/history?type=rule|routine（新しい順）
    // ルールが消されていた時（rule-not-found・routine-not-found の 404）は gone
    async ruleHistory(bindingId, item): Promise<RuleVersion[] | null | 'gone'> {
      const r = await read(`${chatBase(bindingId)}/rules/${bid(item.id)}/history?type=${item.type}`);
      if (r.status === 404 && (r.body?.code === 'rule-not-found' || r.body?.code === 'routine-not-found')) return 'gone';
      if (r.status === 404 && !KNOWN_404.has(r.body?.code)) return null;
      if (r.status !== 200 || !Array.isArray(r.body?.versions)) throw new ListFailed(r.status);
      return (r.body.versions as unknown[]).map(toRuleVersion).filter((x): x is RuleVersion => !!x);
    },
    // 版の中身を読む: GET /bindings/:b/rules/:id/history/:versionId?type=…（書かない。「このバージョンに戻す」は欄に開き、保存で書く・mock 803 行）
    async ruleAtVersion(bindingId, item, versionId): Promise<RuleAtVersion> {
      let r: Res;
      try { r = await read(`${chatBase(bindingId)}/rules/${bid(item.id)}/history/${bid(versionId)}?type=${item.type}`); } catch (e) {
        if (e instanceof Unauthorized) return fail('サインインし直してください');
        return fail('版の中身を読めませんでした。電波を確かめて、もう一度');
      }
      if (r.status === 200 && r.body?.deleted === true) return { ok: true, deleted: true };
      if (r.status === 200) { const x = toRuleItem(r.body?.item); return x ? { ok: true, item: x } : fail('版の中身の形が違います。履歴を読み直してください'); }
      if (r.status === 404 && !KNOWN_404.has(r.body?.code)) return fail(RULES_UNAVAILABLE);
      return fail(msg(r, `版の中身を読めませんでした（${r.status}）`));
    },
    // 保存: PUT /bindings/:b/rules/:id。判断のルールは expectedHash、定期実行は baseRevisionId を付け、409 は「ほかの人が直しました」
    // 形のそろわなかった行（damaged）は送らない（落とした値をサーバーから消さない）
    async saveRule(bindingId, item, draft): Promise<RuleSaveResult> {
      if (item.damaged) return fail(DAMAGED);
      if (draft.type !== item.type) return fail('種類は変えられません。新しく作ってください');
      return withItem(pressRule('PUT', `${chatBase(bindingId)}/rules/${bid(item.id)}`, { ...draft, ...ruleGuard(item) }, '保存できませんでした'), '保存できた');
    },
    // 作る: POST /bindings/:b/rules（ファイルの名前と置き場はサーバーが決める）
    async createRule(bindingId, draft): Promise<RuleSaveResult> {
      return withItem(pressRule('POST', `${chatBase(bindingId)}/rules`, draft, '作れませんでした'), '作れた');
    },
    // 今すぐ 1 回動かす: POST /bindings/:b/rules/:id/run（定期実行だけ）
    async runRoutine(bindingId, item): Promise<ActResult> {
      const r = await pressRule('POST', `${chatBase(bindingId)}/rules/${bid(item.id)}/run`, { type: 'routine' }, '動かせませんでした');
      return r.ok ? { ok: true } : { ok: false, message: r.message };
    },
    // 秘書に頼む: POST /bindings/:b/rules/draft（サーバーが秘書の課題と話を作る。直す時は元の id と種類を付ける）
    async askRuleDraft(bindingId, text, item): Promise<RuleAskResult> {
      const t = text.trim();
      if (!t) return fail('頼みたいことを書いてください');
      const bad = checkText(t); if (bad) return fail(bad);
      const r = await pressRule('POST', `${chatBase(bindingId)}/rules/draft`, { text: t, ...(item ? { ruleId: item.id, type: item.type } : {}) }, '頼めませんでした');
      if (!r.ok) return { ok: false, message: r.conflict ? '頼めませんでした。もう一度' : r.message };
      const out: RuleAskResult = { ok: true };
      for (const k of ['threadId', 'agentId', 'issueId'] as const) { const v = optStr(r.raw.body?.[k]); if (v) out[k] = v; }
      return out;
    },
    async registerDevice(token, env, bundleId) {
      if (signingOut) return false;
      const p = guarded(async () => {
        const ok = (await call('POST', '/devices', { platform: opts.devicePlatform ?? 'ios', token, env, bundleId })).status === 200;
        if (ok) lastDevice = token; // サインアウト中に応答が来ても残す（サインアウトが待って解除する）
        return ok;
      });
      pendingRegs.add(p); p.then(() => pendingRegs.delete(p), () => pendingRegs.delete(p));
      return p;
    },
    async unregisterDevice(token) {
      if (lastDevice === token) lastDevice = null;
      try { await guarded(() => call('DELETE', '/devices', { token })); } catch { /* サインアウトは止めない */ }
    },
    async hasToken() { return !!(await opts.store.get()); },
    onUnauthorized(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
  };
  return self;
}
