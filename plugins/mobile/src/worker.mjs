// スマホアプリ向けの受信箱（汎用）。
// - 通知 API へ送る: 判断待ちを card（v1）にして結びついた人宛てに送り、片付いたら消す（relay.mjs）
// - 押された操作を通知 API から取りに行き、押した人の名義で反映する（外への呼び出しだけ）
// - 会社ごとの判断の key を出す・確かめる・入れ替える・失効させる（relay.mjs・host-auth-client.mjs）
// - 結びつけの画面（本体の「AI Office」の page・ui.mjs）が呼ぶ操作: link.*・keys.*
// - アプリの話（チャット）: 発言を課題・comment に書き、担当の返事・話の状態・担当の一覧を通知 API へ渡す（chat.mjs）
// - GET /v1/inbox・POST /v1/decide（v0.1.0）は、本体の画面から card を作る・決める部品として残す
import { gateRoute } from '../../owner-gate.mjs';
import { sidebarData } from '../../sidebar-gate.mjs';
import { createSecretCache } from './secret-cache.mjs';
import { makeHostFetch, allowedHostHeaderName } from './host-fetch.mjs';
import { definePlugin, runWorker } from '@paperclipai/plugin-sdk';
import { inbox, DEFAULT_SEND_KEYS } from './cards.mjs';
import { createNotifyClient } from './notify-client.mjs';
import { createDecisionsClient } from './decisions-client.mjs';
import { createHostAuthClient } from './host-auth-client.mjs';
import manifest from './manifest.mjs';
import { createRelay } from './relay.mjs';
import { createLinkedWork } from './linked-work.mjs';
import { createChat } from './chat.mjs';
import { decisionPushStatus } from './push-identity.mjs';
import { createBoardSync } from './board-sync.mjs';
import {
  createLibraryBridge, LIBRARY_PLUGIN_KEY, LIBRARY_RESULT_EVENT,
  createTasksBridge, TASKS_PLUGIN_KEY, RESULT_EVENT as TASKS_RESULT_EVENT,
} from './tasks-bridge.mjs';
import { OQ_EVENTS, SOURCE_ID_RE, sourceOfEvent } from './outside-questions.mjs';


let C = null;
let relay = null, work = null;
let chat = null;
let board = null;
let tasks = null, library = null;
const sendKeysOf = cfg => (Array.isArray(cfg.sendKeys) && cfg.sendKeys.length ? cfg.sendKeys : DEFAULT_SEND_KEYS);
const cfgOf = async companyId => (await C.config.get(companyId).catch(() => ({}))) || {};

async function notifyFor(companyId) {
  const cfg = await cfgOf(companyId);
  const ref = (cfg.notifyKeysByCompany && cfg.notifyKeysByCompany[companyId]) || cfg.notifyKey;
  if (!cfg.notifyUrl || !ref) return null;
  // キーは呼ぶたびに secrets から読む（持ち続けない・ログに出さない）
  // 通知 API に鍵を断られたら（401）覚えた鍵を捨てて 1 回だけ解き直して再送する（入れ替えに追いつく・設計 §4.2 T3a/b/c）。
  // 403（権限）は鍵の差し替えでは直らないので解き直さない。
  return createNotifyClient({ baseUrl: cfg.notifyUrl, getKey: () => secrets().get(ref, companyId),
    onAuthReject: () => secrets().forget(ref, companyId), fetch: (u, i) => C.http.fetch(u, i) });
}
// 本体の URL は https だけを受ける（判断の key を載せて呼ぶため。http は設定の時点で断る）
export const isHttpsUrl = u => { try { return new URL(String(u)).protocol === 'https:'; } catch { return false; } };
export function validateConfig(cfg = {}) {
  const errors = [];
  if (cfg.hostUrl && !isHttpsUrl(cfg.hostUrl)) errors.push('hostUrl must be an https:// URL (the decision key is sent to it)');
  for (const k of Object.keys(cfg.hostHeaders || {})) if (!allowedHostHeaderName(k)) errors.push(`hostHeaders: header name not allowed: ${k}`);
  const oq = cfg.outsideQuestions;
  if (oq) {
    for (const [id, c] of Object.entries(oq.sources || {})) {
      if (!SOURCE_ID_RE.test(id)) errors.push(`outsideQuestions.sources: plugin id not allowed: ${id}`);
      if (id === manifest.id) errors.push('outsideQuestions.sources: this plugin cannot be its own source');
      if (!c || typeof c.companyId !== 'string' || !c.companyId) errors.push(`outsideQuestions.sources.${id}.companyId is required`);
      if (!Array.isArray(c?.members) || !c.members.length || !c.members.every(u => typeof u === 'string' && u)) errors.push(`outsideQuestions.sources.${id}.members must list at least one user id`);
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}
// 本体を呼ぶ fetch: 設定の hostHeaders（名前 → 秘密の参照）を解いて足す（本体が認証の proxy の後ろにある時）
// 解いた秘密は 5 分だけ覚える（本体は plugin・会社ごとに 1 分 30 回までしか秘密を解かせない）
let _secrets = null;
const _lastHostRefresh = new Map(); // 会社 -> 最後に proxy の header を捨てた時刻
const secrets = () => (_secrets ??= createSecretCache({ resolve: (ref, o) => C.secrets.resolve(ref, o) }));
async function hostFetchFor(companyId, cfg) {
  const refs = cfg.hostHeaders && typeof cfg.hostHeaders === 'object' ? cfg.hostHeaders : {};
  return makeHostFetch({
    fetch: (u, i) => C.http.fetch(u, i),
    // 捨てて解き直すのは会社ごとに 60 秒に 1 回まで（本体の 1 分 30 回の上限を守る）
    refresh: () => { const now = Date.now(); if (now - (_lastHostRefresh.get(companyId) ?? 0) < 60_000) return false; _lastHostRefresh.set(companyId, now); for (const ref of Object.values(refs)) secrets().forget(ref, companyId); return true; },
    getHeaders: async () => Object.fromEntries(await Promise.all(Object.entries(refs).map(async ([k, ref]) => [k, await secrets().get(ref, companyId).catch(err => { C.logger.warn('mobile: hostHeaders secret could not be resolved; calling without it', { header: k, error: String(err?.message ?? err).slice(0, 120) }); return ''; })]))),
  });
}
async function decisionsFor(companyId) {
  const cfg = await cfgOf(companyId);
  if (!cfg.hostUrl) return null;
  if (!isHttpsUrl(cfg.hostUrl)) { C.logger.warn('mobile: hostUrl is not https; company decisions are not read'); return null; }
  return createDecisionsClient({ baseUrl: cfg.hostUrl, fetch: await hostFetchFor(companyId, cfg) });
}

async function hostAuthFor(companyId) {
  const cfg = await cfgOf(companyId);
  if (!cfg.hostUrl || !isHttpsUrl(cfg.hostUrl)) return null;
  return createHostAuthClient({ baseUrl: cfg.hostUrl, fetch: await hostFetchFor(companyId, cfg) });
}
// 外の質問の口（outside-questions.mjs・README.md）。設定 outsideQuestions.sources に、その会社の出どころ（別の plugin の id）と、
// その質問を受け取り答えてよい人（本体の user id）を置く。設定に無い plugin の質問は受けない
export function outsideConfigOf(cfg, companyId) {
  const all = cfg?.outsideQuestions?.sources;
  if (!all || typeof all !== 'object') return null;
  const sources = {};
  for (const [id, c] of Object.entries(all)) {
    if (!SOURCE_ID_RE.test(id) || id === manifest.id || !c || typeof c !== 'object' || c.enabled === false || c.companyId !== companyId) continue;
    const members = (Array.isArray(c.members) ? c.members : []).filter(u => typeof u === 'string' && u);
    if (!members.length) continue;
    sources[id] = { members, label: typeof c.label === 'string' ? c.label.slice(0, 60) : '' };
  }
  return Object.keys(sources).length ? { sources } : null;
}
// 設定が読めない時は例外のまま返す（relay は読めない回として外の質問の card を消さない。cfgOf のように {} にすると「出どころが無い」に見えて全部消える）
const outsideFor = async companyId => outsideConfigOf((await C.config.get(companyId)) || {}, companyId);

// AI の判定（ai-judge.mjs）の設定: 判定の担当（judgeAgentId・無ければその会社の秘書）と、束の上限・待ちの時間・指示の言葉。
// 判定の担当も秘書も設定に無い会社は null（AI の判定をしない・機械の判定だけ）。judge.enabled: false で止められる
export function judgeConfigOf(cfg, companyId) {
  const pick = v => (typeof v === 'string' && v ? v : v && typeof v === 'object' && typeof v[companyId] === 'string' && v[companyId] ? v[companyId] : null);
  const agentId = pick(cfg?.judgeAgentId) || pick(cfg?.secretaryId);
  if (!agentId) return null;
  const j = cfg?.judge && typeof cfg.judge === 'object' ? cfg.judge : {};
  const num = (v, lo, hi) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.max(lo, Math.min(hi, Math.floor(Number(v)))) : null);
  const wait = num(j.waitMinutes, 1, 30);
  // 束を作るまでの待ち（0.17.1）。既定は ON の JUDGE_BATCH_WAIT_MIN（15 分）。カードを 1 枚ずつ別の run で見ず、15 分の間に来た物を 1 回で見る
  const batchWait = num(j.batchWaitMinutes, 1, 30) ?? JUDGE_BATCH_WAIT_MIN;
  // 判定の束の課題の run だけの model（判定の担当が codex_local の時だけ課題の assigneeAdapterOverrides で渡す・0.17.1）。既定は空の JUDGE_MODEL（替えない）
  const model = (typeof j.model === 'string' ? j.model : JUDGE_MODEL).trim() || null;
  return { agentId, enabled: j.enabled !== false, lang: j.lang === 'en' ? 'en' : 'ja', batchMax: num(j.batchMax, 1, 10), perDay: num(j.perDay, 0, 48), waitMs: wait ? wait * 60_000 : null, batchWaitMs: batchWait * 60_000, model };
}
// カードの確かめの束を作るまでの待ちの既定（分）。0.17.0 までは 5 分で、カード 1〜2 枚ごとに判定の担当の run が 1 回動いていた
// （範囲 docs/review/2026-12-09-codex-usage-reduce-scope.md の D）。待ちの上限（30 分）の半分
export const JUDGE_BATCH_WAIT_MIN = 15;
// 判定の束の課題だけ model を替える口の既定（範囲 docs/review/2026-12-09-codex-usage-reduce-scope.md の F）。空 = 替えない。
// 持ち主の 2026-12-10 の答え「blog は結果次第、ほかは下げても大丈夫なの? 確かめた?」: terra で質が保てるかを確かめていないので、
// terra と astra の比べで質を確かめ、持ち主の判断の後に judge.model で会社ごとに付ける
export const JUDGE_MODEL = '';
const judgeFor = async companyId => judgeConfigOf(await cfgOf(companyId), companyId);
// 送れない相手への送信の承認を止める決まり（card-judge.mjs の項目 l）: 会社ごとの「担当が送れる手段」と「送れない相手の目印」（どちらも小文字の文字列の配列）。
// 設定に無い会社は空の配列（公開の既定・何も落とさない）。相手の名前（会社ごとの値）は設定にだけ書く
export function sendRulesOf(cfg, companyId) {
  const list = v => (v && typeof v === 'object' && Array.isArray(v[companyId]) ? v[companyId] : []).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().toLowerCase()).slice(0, 50);
  return { sendableChannels: list(cfg?.sendableChannelsByCompany), unsendableTargets: list(cfg?.unsendableTargetsByCompany) };
}
const sendRulesFor = async companyId => sendRulesOf(await cfgOf(companyId), companyId);
// 「秘書と話す」の相手（アプリの既定の話の相手 = 設定の secretaryId・chat.mjs の secretaryOf と同じ読み方）。担当が止まっているお知らせが、止まった秘書に頼ませないために読む
export const secretaryIdOf = (cfg, companyId) => (typeof cfg?.secretaryId === 'string' && cfg.secretaryId ? cfg.secretaryId : typeof cfg?.secretaryId?.[companyId] === 'string' && cfg.secretaryId[companyId] ? cfg.secretaryId[companyId] : null);

// 結びつけの画面の URL（お知らせの「Paperclip で開く」）: <hostUrl>/<会社の prefix>/<PAGE_ROUTE>
export const PAGE_ROUTE = 'ai-office';
async function pageUrlFor(companyId) {
  if (!manifest.ui) return null; // 画面を出していない間（mock の承認待ち）
  const cfg = await cfgOf(companyId);
  if (!cfg.hostUrl || !isHttpsUrl(cfg.hostUrl)) return null;
  const co = await C.companies.get(companyId).catch(() => null);
  return co?.issuePrefix ? `${String(cfg.hostUrl).replace(/\/+$/, '')}/${encodeURIComponent(co.issuePrefix)}/${PAGE_ROUTE}` : null;
}

// タスクボードの課題の URL の頭（<hostUrl>/<会社の prefix>）。課題のページは その下の /issues/<識別子>
async function issueUrlBaseFor(companyId) {
  const cfg = await cfgOf(companyId);
  if (!cfg.hostUrl || !isHttpsUrl(cfg.hostUrl)) return null;
  const co = await C.companies.get(companyId).catch(() => null);
  return co?.issuePrefix ? `${String(cfg.hostUrl).replace(/\/+$/, '')}/${encodeURIComponent(co.issuePrefix)}` : null;
}

const ticking = new Set(); // /v1/tick を処理中の「会社|種類」（同じ会社の同じ種類が重なったら飛ばす）
const BOARD_TICK_WAIT_MS = 20_000; // タスクボードの写しを tick の中で待つ上限（本体の口の 30 秒より短く）
// p を ms まで待つ。過ぎたら { ok: true, pending: true } で返し、p は裏で続ける（タイマーは p が先に終われば消す）
export function boardWithin(p, ms) {
  let t;
  return Promise.race([p, new Promise(r => { t = setTimeout(() => r({ ok: true, pending: true }), ms); t.unref?.(); })]).finally(() => clearTimeout(t));
}

// 会社・種類・処理別に実行中の処理を保持。RPCの待ち時間を超えても同じ処理を積まない。
// 先に戻るのはAPIの応答だけ。遅い処理の終了・例外までロックを持つ。
const activeParts = new Set();
export async function tickPart(lock, part, run, ms=BOARD_TICK_WAIT_MS) {
  const key = JSON.stringify([lock,part]);
  if (activeParts.has(key)) return {pending:true};
  activeParts.add(key);
  const job = Promise.resolve().then(run).finally(()=>activeParts.delete(key));
  const timedOut = Symbol('running');
  let timer;
  const timeout = new Promise(resolve=>{timer=setTimeout(()=>resolve(timedOut),ms);timer.unref?.();});
  const value = await Promise.race([job,timeout]).finally(()=>clearTimeout(timer));
  return value===timedOut ? {pending:true} : value;
}

// 通常・操作専用で同じ取得を共有する。API の時間切れ後は次の行に着手せず、
// 先行中の取得が解けるまでは tickPart の重複防止を維持する。
export async function pollTasks(companyId, run, onFailure, ms = BOARD_TICK_WAIT_MS) {
  const controller = new AbortController();
  const result = await tickPart(companyId + '|poll', 'tasks', async () => {
    try { return await run(controller.signal); }
    catch { onFailure(); return { ok: false }; }
  }, ms);
  if (result?.pending) controller.abort();
  return result;
}

const plugin = definePlugin({
  async setup(ctx) {
    C = ctx;
    work = createLinkedWork({ ctx });
    relay = createRelay({ work, ensureReply: (...args) => chat.ensureReply(...args), ctx, notifyFor, decisionsFor, hostAuthFor, pageUrlFor, outsideFor, judgeFor, sendRulesFor, talkFor: async id => secretaryIdOf(await cfgOf(id), id), issueUrlFor: issueUrlBaseFor, emitEvent: (name, companyId, payload) => ctx.events.emit(name, companyId, payload), sendKeysFor: async id => sendKeysOf(await cfgOf(id)) });
    chat = createChat({ work, ctx, notifyFor, configFor: cfgOf });
    const {name:toolName,...declaration} = manifest.tools[0];
    ctx.tools?.register(toolName,declaration,chat.readFile);
    board = createBoardSync({ ctx, notifyFor, decisionsFor, urlBaseFor: issueUrlBaseFor });
    // 予定とタスク（tasks-bridge.mjs）: 結びつけの人の名義で tasks の plugin に読む・書くを頼み、答えを結びつけごとの画面の文書にする
    library = createLibraryBridge({ ctx, notifyFor });
    ctx.events.on('plugin.' + LIBRARY_PLUGIN_KEY + '.' + LIBRARY_RESULT_EVENT, async e => {
      await library.onResult(e).catch(() => ctx.logger.warn('mobile: library review unavailable'));
    });
    tasks = createTasksBridge({ work, ctx, notifyFor });
    ctx.events.on(`plugin.${TASKS_PLUGIN_KEY}.${TASKS_RESULT_EVENT}`, async e => { await tasks.onResult(e).catch(err => ctx.logger.warn('mobile: tasks result failed', { error: String(err?.message || err).slice(0, 200) })); });
    // 承認は出た時の出来事で 1 分以内に送る・決まったら消す
    for (const ev of ['approval.created', 'approval.decided']) {
      ctx.events.on(ev, async e => { if (e.companyId) await relay.syncCompany(e.companyId).catch(err => ctx.logger.warn('mobile: sync failed', { error: String(err?.message || err) })); });
    }
    // 話の課題に comment が付いたら、担当の返事だけをアプリへ渡す（出来事は会社の付いた呼び出しなので本体を読める）
    ctx.events.on('issue.comment.created', async e => { await chat.onCommentCreated(e).catch(err => ctx.logger.warn('mobile: chat reply failed', { error: String(err?.message || err).slice(0, 200) })); });
    // 今日の秘書の課題ができたら、その場でアプリの話を始める（朝の語りかけを、話ができる前に書かれて落とさない・0.16.2）
    ctx.events.on('issue.created', async e => { await chat.onIssueCreated(e).catch(err => ctx.logger.warn('mobile: brief thread on create failed', { error: String(err?.message || err).slice(0, 200) })); });
    // 通知の報告（本文の頭が「## 通知の報告」のコメント）を受信箱のお知らせにする。話の受け手とは別に登録し、片方の失敗がもう片方を止めない
    ctx.events.on('issue.comment.created', async e => { await relay.onReportComment(e).catch(err => ctx.logger.warn('mobile: report failed', { error: String(err?.message || err).slice(0, 200) })); });
    // 外の質問の口: 別の plugin が出す質問の一覧と答えの結果（本体が `plugin.<出どころの id>.<名前>` と名前を付ける）。
    // 出どころの id は本体の付けた名前から取り、設定（outsideQuestions.sources）に無い出どころは relay.outside が捨てる
    ctx.events.on('plugin.*', async e => {
      if (!e?.companyId) return;
      const q = sourceOfEvent(e, OQ_EVENTS.questions);
      const r = q ? null : sourceOfEvent(e, OQ_EVENTS.result);
      if (q) await relay.outside.onSnapshot(e.companyId, q, e.payload).catch(err => ctx.logger.warn('mobile: outside questions failed', { error: String(err?.message || err).slice(0, 200) }));
      if (r) await relay.outside.onResult(e.companyId, r, e.payload).catch(err => ctx.logger.warn('mobile: outside result failed', { error: String(err?.message || err).slice(0, 200) }));
    });
    // 定期の処理は API の口 /v1/tick（会社ごと・毎分・外の cron が board の鍵で呼ぶ）で回す。
    // 本体は会社の付いた呼び出しの中でしか会社の物を読ませない。自前の setInterval は「invocation scope が無い」と断られ（2026-11-13 実機）、
    // 本体の job は会社が付かないので、どちらも使えない。
    // 結びつけの画面の操作。人は本体のログインで決まる actor だけを使い、params の人は使わない
    const who = c => ({ companyId: c.companyId || c.actor?.companyId, userId: c.actor?.type === 'user' ? c.actor.userId : null });
    ctx.data.register('sidebar', sidebarData(ctx)); // 左メニューの行を会社ごとに隠す設定（sidebar-gate.mjs）
    ctx.actions.register('link.start', async (_p, c) => { const w = who(c); return relay.bindings.start(w.companyId, w.userId); });
    ctx.actions.register('link.status', async (p, c) => { const w = who(c); return relay.bindings.status(w.companyId, w.userId, String(p.bindingId || '')); });
    ctx.actions.register('link.confirm', async (p, c) => { const w = who(c); const r = await relay.bindings.confirm(w.companyId, w.userId, String(p.bindingId || ''), p.accept === true); if (r.ok) relay.syncCompany(w.companyId).catch(() => {}); return r; });
    ctx.actions.register('link.role', async (_p, c) => { const w = who(c); return relay.bindings.role(w.companyId, w.userId); });
    ctx.actions.register('link.pending', async (_p, c) => { const w = who(c); return relay.bindings.pending(w.companyId, w.userId); });
    ctx.actions.register('link.list', async (_p, c) => { const w = who(c); return relay.bindings.list(w.companyId, w.userId); });
    ctx.actions.register('link.remove', async (p, c) => { const w = who(c); return relay.bindings.remove(w.companyId, w.userId, String(p.bindingId || '')); });
    // 判断の key: 依頼を作る（承認の URL は押した本人にだけ返す）・本人の状態
    ctx.actions.register('keys.request', async (_p, c) => { const w = who(c); return relay.decisionKeys.request(w.companyId, w.userId); });
    ctx.actions.register('keys.status', async (_p, c) => { const w = who(c); return relay.decisionKeys.status(w.companyId, w.userId); });
    ctx.actions.register('keys.revokeAll', async (_p, c) => { const w = who(c); return relay.decisionKeys.revokeAll(w.companyId, w.userId); });
  },
  async onApiRequest(input) {
    // 標準イメージは起動係が会社ごとに ownerUserIds を同期する。
    if (typeof AIOFFICE_STANDARD !== 'undefined' && AIOFFICE_STANDARD) {
      const gate = await gateRoute('aioffice.mobile', input, cfgOf);
      if (gate.deny) return gate.deny;
    }
    const sendKeys = sendKeysOf(await cfgOf(input.companyId));
    if (input.routeKey === 'tick') {
      // 会社ごとの定期の 1 回。what=sync は判断待ちを探して送る（毎分）、what=poll は押された操作を取りに行く（15 秒おき）。
      // 本体の API の口は 30 秒で切れるので、2 つを 1 回の呼び出しに詰めない（件が多い時に途中で切れて半端になる）。
      const what = String(input.query?.what || '');
      if (what === 'decision-push') return decisionPushStatus(C, input, relay.decisionKeys.has);
      // what=judge は状態の口（読むだけ）: 出す前の判定で止めているカードの数・印つきで出した数・一番古い時刻・足りない項目・判定していない形の数（judge-stage.mjs）
      // と、AI の判定の数（ai: pass・add・return・時間切れ・閉じた束・待たせている枚数・ai-judge.mjs）
      if (what === 'judge') return { status: 200, body: { v: 1, what, ok: true, ...(await relay.judgeStatus(input.companyId)) } };
      // what=watch は外の見張りが、担当の状態に出ない止まり（plugin の出来事の受け取り・cron の段など）の今の行を渡す口（0.16.0・stopped.mjs の watchRowsOf）。
      // 受信箱の止まりのお知らせ（stopped.watch）は次の sync で出す。空の行で「戻った」になり、カードが消える
      if (what === 'watch') {
        const r = await relay.setWatch(input.companyId, input.body);
        return r.ok ? { status: 200, body: { v: 1, what, ok: true, rows: r.rows } } : { status: 400, body: { error: 'body must be { v: 1, at, rows: [{ key, label, gist, since, tried, fix }] }' } };
      }
      if (what === 'tasks-poll') {
        const result = await pollTasks(input.companyId, signal => tasks.poll(input.companyId, signal),
          () => C.logger.warn('mobile: tasks poll failed'));
        return {status:200, body:{v:1, what, tasks:result}};
      }
      if (what !== 'sync' && what !== 'poll') return { status: 400, body: { error: 'what must be sync, poll, judge or watch' } };
      const lock = `${input.companyId}|${what}`;
      if (ticking.has(lock)) return { status: 200, body: { v: 1, what, skipped: 'busy' } };
      ticking.add(lock);
      try {
        // 話（chat）は判断の件とは別に回す（判断の件が 1 つも無くても未送の発言を取りに行く）。2 つは同時に走らせ、30 秒の内に収める
        const chatFailed = label => e => { C.logger.warn(`mobile: chat ${label} failed`, { error: String(e?.message || e).slice(0, 200) }); return { ok: false }; };
        // タスクボード（board-sync.mjs）も別に回す: sync で写しを送り、poll でアプリが頼んだ状態の変更を反映する
        const boardFailed = label => e => { C.logger.warn(`mobile: board ${label} failed`, { error: String(e?.message || e).slice(0, 200) }); return { ok: false }; };
        const tasksFailed = label => e => { C.logger.warn(`mobile: tasks ${label} failed`, { error: String(e?.message || e).slice(0, 200) }); return { ok: false }; };
        const [out, chatOut, boardOut, libraryOut, tasksOut] = what === 'sync'
          ? await Promise.all([
            tickPart(lock, 'relay', () => relay.syncCompany(input.companyId).then(() => ({ ok: true }), e => { C.logger.warn('mobile: sync failed', { error: String(e?.message || e) }); return { ok: false }; })),
            tickPart(lock, 'chat', () => chat.sync(input.companyId).catch(chatFailed('sync'))),
            // 写しの作成は人ごとに本体を読むので長くなりうる。tick は BOARD_TICK_WAIT_MS で返し、残りは会社の lock の中で続ける（30 秒の上限で tick が切れて見えないように）
            tickPart(lock, 'board', () => board.sync(input.companyId).catch(boardFailed('sync'))),
            tickPart(lock, 'library', () => library.sync(input.companyId).catch(() => ({ ok: false }))),
            tickPart(lock, 'tasks', () => tasks.sync(input.companyId).catch(tasksFailed('sync'))),
          ])
          : await Promise.all([
            tickPart(lock, 'relay', () => relay.pollActions(input.companyId).catch(e => { C.logger.warn('mobile: poll failed', { error: String(e?.message || e) }); return { ok: false }; })),
            tickPart(lock, 'chat', () => chat.poll(input.companyId).catch(chatFailed('poll'))),
            tickPart(lock, 'board', () => board.poll(input.companyId).catch(boardFailed('poll'))),
            tickPart(lock, 'library', () => library.poll(input.companyId).catch(() => ({ ok: false }))),
            pollTasks(input.companyId, signal => tasks.poll(input.companyId, signal), () => C.logger.warn('mobile: tasks poll failed')),
          ]);
        return { status: 200, body: { v: 1, what, ...out, chat: chatOut, board: boardOut, tasks: tasksOut, library: libraryOut } };
      } finally { ticking.delete(lock); }
    }
    if (input.routeKey === 'dismiss') {
      // 持ち主の答えで、押せないお知らせを取り下げる（0.21.0）。人は本体の認証で決まる actor の userId だけ（本文の人は使わない）
      const b = input.body && typeof input.body === 'object' ? input.body : null;
      if (!b || (typeof b.key !== 'string' && typeof b.reportKey !== 'string')) return { status: 400, body: { error: 'body must be { key } or { reportKey } (optional reason)' } };
      const userId = input.actor?.actorType === 'user' && typeof input.actor.userId === 'string' ? input.actor.userId : null;
      const r = await relay.dismiss(input.companyId, { userId, key: typeof b.key === 'string' ? b.key : null, reportKey: typeof b.reportKey === 'string' ? b.reportKey : null, reason: typeof b.reason === 'string' ? b.reason : '' });
      if (r.ok) return { status: 200, body: { v: 1, ok: true, key: r.key, version: r.version, ...(r.already ? { already: true } : {}) } };
      // notify-failed: 印は書いた（出し直さない）が、通知 API の削除が落ちた送り先が残る。毎分の sync が消し直す・同じ key でもう一度呼ぶと今消し直す
      const status = { 'owner-only': 403, 'bad-key': 400, 'not-found': 404, 'not-dismissable': 409, 'not-configured': 503, 'notify-failed': 502 }[r.reason] || 500;
      return { status, body: { v: 1, ok: false, error: r.reason, ...(r.reason === 'notify-failed' ? { key: r.key, version: r.version, pending: r.pending } : {}) } };
    }
    if (input.routeKey === 'work-plans') {
      // 人は本体の認証で決まる actor の userId だけ（query・本文の人は使わない）
      const userId = input.actor?.actorType === 'user' && typeof input.actor.userId === 'string' ? input.actor.userId : '';
      if (!userId) return { status: 403, body: { error: 'only a signed-in member can read their work plans' } };
      return { status: 200, body: { v: 1, ...(await work.plansFor(input.companyId, userId)) } };
    }
    if (input.routeKey === 'inbox') {
      const list = await C.approvals.list({ companyId: input.companyId, status: 'pending' });
      return { status: 200, body: { v: 1, companyId: input.companyId, cards: inbox(list, { sendKeys }) } };
    }
    if (input.routeKey === 'decide') {
      const b = input.body && typeof input.body === 'object' ? input.body : {};
      if (!b.id || !['approve', 'reject'].includes(b.action)) return { status: 400, body: { error: 'id and action (approve | reject) are required' } };
      if (b.action === 'reject' && !String(b.note || '').trim()) return { status: 400, body: { error: 'a note is required to reject' } };
      if (!input.actor.userId) return { status: 403, body: { error: 'only a signed-in member can decide' } };
      const r = await relay.decideApprovalAs(input.companyId, { approvalId: String(b.id), action: b.action, userId: input.actor.userId, note: String(b.note || '').slice(0, 2000) });
      return { status: 200, body: { v: 1, id: String(b.id), status: b.action === 'approve' ? 'approved' : 'rejected', applied: r.applied } };
    }
    return { status: 404, body: { error: 'unknown route' } };
  },
  async onValidateConfig(config) { return validateConfig(config || {}); },
  async onHealth() { return { status: 'ok' }; },
});
export default plugin;
runWorker(plugin, import.meta.url);
