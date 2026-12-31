// 予定とタスク（aioffice.tasks）をスマホアプリへ渡す部品。仕様 docs/design/2026-12-17-secretary-task-manager.md の 2 の 29（仲立ちの口）・46〜50。
// - 写し: active な結びつけごとに、結びつけの人の userId で tasks の plugin に「読む」を頼み（plugin 同士の出来事）、
//   返った文書を通知 API の結びつけ（人）ごとの置き場に置く（主の文書 = 画面の文書・プロジェクトごとの文書 = 読むだけの文書）。
//   中身が同じなら送らず、6 時間ごとに送り直す。300KB を越える文書は送らない（tasks の側が入る形に絞って作る）。
// - 操作: アプリが押した画面の操作（kind=screen・pluginKey aioffice.tasks）を通知 API から取り、結びつけから引いた userId で
//   tasks の plugin に「書く」を頼み、結果（{ ok, reason }）を通知 API に返す。結果は主の文書の results にも載せる（アプリが行に理由を出す）。
// - 結びつけが外れた・人が会社の member でなくなった時は、次の写しで置き場から消す（仕様 49）。
// 人はこの plugin の結びつけの記録（通知 API が token の人を確かめた結びつけ）からだけ決める。アプリが送った userId は使わない。
// 出来事は本体が出し手の plugin の id を付けるので、tasks の答えは tasks の plugin が出した物だけを受ける（sourceOfEvent）。
// 答えの中身は頼みに載せた鍵でしか開かない（../../bridge-seal.mjs。出来事を購読したほかの plugin には読めない）。
// 状態は relay と同じ置き場（会社ごと・namespace mobile）。bindings は読むだけ、tasksSent だけを書く。
import { createHash, randomUUID } from 'node:crypto';
import { newOpener, seal, isSealKey } from '../../bridge-seal.mjs';
import { sourceOfEvent } from './outside-questions.mjs';

export const TASKS_PLUGIN_KEY = 'aioffice.tasks';
export const REQUEST_EVENT = 'tasks-bridge';
export const RESULT_EVENT = 'tasks-bridge-result';
export const DOC_MAX_BYTES = 300 * 1024; // 通知 API の 1 文書の上限
export const RESEND_MS = 6 * 60 * 60 * 1000; // 中身が同じでも送り直す間隔（通知 API の側で文書が切れて消えないように）
export const READ_WAIT_MS = 90 * 1000; // 読むの頼みの答えを待つ間（この間は同じ結びつけに次の頼みを出さない）
export const ACTION_RETRY_MS = 2 * 60 * 1000; // 書くの頼みの答えが来ない時に頼み直すまで
export const ACTION_TTL_MS = 24 * 60 * 60 * 1000; // 通知 API の操作の有効期間と同じ
export const REQUEST_TTL_MS = 5 * 60 * 1000;
export const RESULTS_KEEP = 20;
export const RESULTS_KEEP_MS = 60 * 60 * 1000;
// 既存の通知サービスの理由欄の長さ。操作結果の保存と報告で同じ値を使う。
const RESULT_REASON_LENGTH = 200;
const NS = 'mobile';
const DOC_ID_RE = /^p-[A-Za-z0-9_-]{8,64}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
const MAIN = ''; // 覚えの中の主の文書の鍵
const bytes = v => Buffer.byteLength(JSON.stringify(v), 'utf8');
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
// 中身が同じかを見る hash（書いた時刻 at は外す。毎回の読みで at だけが変わっても送らない）
export const tasksDocHash = body => { const { at: _at, ...rest } = isObj(body) ? body : {}; return createHash('sha256').update(JSON.stringify(rest)).digest('hex'); };

// 文書を置くか（前に送った hash と違う・送ってから RESEND_MS 過ぎた・時計が戻った）
export function needsPut(prev, hash, now) {
  if (!prev || prev.h !== hash) return true;
  const age = now - (Number(prev.at) || 0);
  return age < 0 || age >= RESEND_MS;
}

// アプリの操作の行 → tasks に渡す形（値の形だけを揃える。中身の確かめと守りは tasks の側）
export function actionRowOf(a, pluginKey = TASKS_PLUGIN_KEY) {
  if (a?.kind !== 'screen' || a.pluginKey !== pluginKey) return null;
  if (!ID_RE.test(String(a.id ?? '')) || !ID_RE.test(String(a.bindingId ?? '')) || typeof a.actionId !== 'string') return null;
  const small = v => (isObj(v) && bytes(v) <= 20_000 ? v : {});
  return {
    id: a.id, bindingId: a.bindingId, actionId: a.actionId.slice(0, 64), screen: typeof a.screen === 'string' ? a.screen.slice(0, 64) : '',
    params: small(a.params), input: small(a.input),
    rowVersion: typeof a.rowVersion === 'string' ? a.rowVersion.slice(0, 64) : null,
    clientActionId: typeof a.clientActionId === 'string' ? a.clientActionId.slice(0, 128) : null,
    pressedAt: a.pressedAt ?? null,
  };
}

// ctx: 本体（state・access.members・events・logger）。notifyFor: 会社 → 通知 API の client か null
export const LIBRARY_PLUGIN_KEY = 'aioffice.library';
export const LIBRARY_RESULT_EVENT = 'library-bridge-result';
export const createTasksBridge = options => createPrivateBridge({
  ...options, pluginKey: TASKS_PLUGIN_KEY, sentKey: 'tasksSent', requestEvent: REQUEST_EVENT, resultEvent: RESULT_EVENT,
});
export const createLibraryBridge = options => createPrivateBridge({
  ...options, pluginKey: LIBRARY_PLUGIN_KEY, sentKey: 'librarySent', requestEvent: 'library-bridge', resultEvent: LIBRARY_RESULT_EVENT,
});

function createPrivateBridge({ work, pluginKey, sentKey, requestEvent, resultEvent, ctx, notifyFor, now = Date.now, newId = () => randomUUID(), opener: givenOpener = null }) {
  const st = {
    get: async (companyId, key, dflt) => (await ctx.state.get({ scopeKind: 'company', scopeId: companyId, namespace: NS, stateKey: key })) ?? dflt,
    set: (companyId, key, v) => ctx.state.set({ scopeKind: 'company', scopeId: companyId, namespace: NS, stateKey: key }, v),
  };
  const warn = (msg, meta) => { try { ctx.logger?.warn?.(msg, meta); } catch { /* ログが出せなくても止めない */ } };
  let opener = givenOpener;
  const keyOf = () => (opener ??= newOpener());
  const workKeys = new Map();
  const pending = new Map(); // requestId → { companyId, bindingId, kind, at, rowId? }
  const reading = new Map(); // bindingId → 頼んだ時刻
  const readAgain = new Set();
  const acting = new Map(); // 操作の行の id → 頼んだ時刻
  const locks = new Map();
  const serial = (companyId, fn) => { const p = (locks.get(companyId) || Promise.resolve()).then(fn, fn); locks.set(companyId, p.catch(() => {})); return p; };

  async function activeOf(companyId) {
    const bindings = await st.get(companyId, 'bindings', {});
    const list = await ctx.access.members.list({ companyId });
    const members = new Set(list.filter(x => x.principalType === 'user' && x.status === 'active').map(x => x.principalId));
    return { bindings, active: Object.entries(bindings).filter(([, b]) => b && b.status === 'active' && members.has(b.userId)) };
  }
  const sweep = () => {
    const t = now();
    for (const [id, p] of pending) if (t - p.at > REQUEST_TTL_MS || t < p.at) pending.delete(id);
    for (const [id, at] of reading) if (t - at > READ_WAIT_MS || t < at) reading.delete(id);
    for (const [id, at] of acting) if (t - at > ACTION_RETRY_MS || t < at) acting.delete(id);
  };
  async function ask(companyId, bindingId, userId, op, extra = {}) {
    const requestId = `tb-${newId()}`;
    let batch;
    if (work && pluginKey === TASKS_PLUGIN_KEY && op.kind === 'read') {
      const pub = workKeys.get(companyId);
      if (pub) {
        batch = await work.batch(companyId, bindingId, userId);
        if (batch.length) op = { ...op, workSeal: seal(pub, requestId, batch) };
      }
    }
    pending.set(requestId, { companyId, bindingId, userId, batch, kind: op.kind, at: now(), ...extra });
    try { await ctx.events.emit(requestEvent, companyId, { v: 1, requestId, bindingId, userId, key: keyOf().pub, op }); }
    catch (e) { pending.delete(requestId); throw e; }
    return requestId;
  }

  // 毎分: 結びつけごとに読むを頼む・外れた結びつけの文書を消す
  async function sync(companyId) {
    sweep();
    const notify = await notifyFor(companyId);
    if (!notify) return { ok: true, skipped: 'not-configured' };
    const { active } = await activeOf(companyId);
    const out = { ok: true, asked: 0, waiting: 0, removed: 0 };
    for (const [bid, b] of active) {
      if (reading.has(bid)) { out.waiting++; continue; }
      reading.set(bid, now());
      try { await ask(companyId, bid, b.userId, { kind: 'read' }); out.asked++; }
      catch (e) { reading.delete(bid); warn('mobile: tasks read could not be asked', { error: String(e?.message || e).slice(0, 200) }); }
    }
    await serial(companyId, async () => {
      const sent = await st.get(companyId, sentKey, {});
      const keep = new Set(active.map(([bid]) => bid));
      let changed = false;
      for (const bid of Object.keys(sent)) {
        if (keep.has(bid)) continue;
        try { await notify.deleteBindingScreen(bid, pluginKey); }
        catch (e) { if (e?.status !== 404 && e?.status !== 403 && e?.status !== 409) { warn('mobile: tasks screen could not be removed', { status: e?.status ?? null }); continue; } }
        delete sent[bid]; changed = true; out.removed++;
      }
      if (changed) await st.set(companyId, sentKey, sent);
    });
    return out;
  }

  // 15 秒ごと: アプリが押した操作を取り、結びつけの人の名義で tasks に書くを頼む
  async function poll(companyId, signal) {
    sweep();
    const idle = { polled: false, asked: 0, refused: 0, skipped: 0 };
    const sent = await st.get(companyId, sentKey, {});
    if (signal?.aborted || !Object.keys(sent).length) return idle; // この会社でまだ予定とタスクの画面を置いていない（押せる操作が無い）
    const notify = await notifyFor(companyId);
    if (signal?.aborted || !notify) return idle;
    const { bindings, active } = await activeOf(companyId);
    const live = new Map(active);
    const out = { ...idle, polled: true };
    if (signal?.aborted) return idle;
    for (const a of await notify.pendingScreenActions()) {
      if (signal?.aborted) break;
      const row = actionRowOf(a, pluginKey);
      if (!row || !Object.hasOwn(bindings, row.bindingId)) { out.skipped++; continue; } // ほかの plugin の画面・ほかの会社の結びつけ
      if (acting.has(row.id)) continue;
      const t = Date.parse(row.pressedAt);
      const report = async reason => { out.refused++; await notify.reportAction(row.id, { ok: false, reason }).catch(e => warn('mobile: tasks result could not be returned', { status: e?.status ?? null })); };
      if (!Number.isFinite(t) || t + ACTION_TTL_MS < now()) { await report('expired'); continue; }
      const b = live.get(row.bindingId);
      if (!b) { await report('binding-inactive'); continue; }
      acting.set(row.id, now());
      try {
        // 取得中にも応答が届くため、取得開始前の sent で判定しない。
        const entry = (await st.get(companyId, sentKey, {}))[row.bindingId];
        if (signal?.aborted) { acting.delete(row.id); break; }
        const saved = receipts(entry).find(r => r.rowId === row.id);
        if (saved) { await reportOnce(notify, row.id, saved); continue; }
        await ask(companyId, row.bindingId, b.userId, { kind: 'action', row }, { rowId: row.id, clientActionId: row.clientActionId });
        out.asked++;
      }
      catch (e) { acting.delete(row.id); warn('mobile: tasks action could not be asked', { error: String(e?.message || e).slice(0, 200) }); }
    }
    return out;
  }

  // PostgreSQL の空白区切り・時差の時間だけの表記を iOS でも読める形式にする。
  // 復号した写しの表示専用欄だけを変更し、競合判定用の updatedAt は保つ。
  function normalizeRecordTimes(body) {
    if (!Array.isArray(body?.items)) return;
    for (const item of body.items) {
      for (const rows of [item?.detail?.comments, item?.detail?.history]) {
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
          if (!isObj(row) || !Object.hasOwn(row,'at')) continue;
          const at = String(row.at ?? '').replace(' ','T').replace(/([+-]\d{2})$/, '$1:00');
          const ms = /T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(at) ? Date.parse(at) : NaN;
          row.at = Number.isFinite(ms) ? new Date(ms).toISOString() : null;
        }
      }
    }
  }

  // 1 つの文書を置く（覚えの hash と比べる）。docId が MAIN なら画面の文書
  async function putDoc(notify, sent, bid, docId, body) {
    if (pluginKey === TASKS_PLUGIN_KEY && docId !== MAIN) normalizeRecordTimes(body);
    if (bytes(body) > DOC_MAX_BYTES) { warn('mobile: tasks document too large', { bytes: bytes(body) }); return false; }
    const h = tasksDocHash(body);
    const entry = (sent[bid] ||= { docs: {}, results: [] });
    entry.docs ||= {};
    if (!needsPut(entry.docs[docId], h, now())) return false;
    if (docId === MAIN) await notify.putBindingScreen(bid, pluginKey, body);
    else await notify.putBindingScreenDoc(bid, pluginKey, docId, body);
    entry.docs[docId] = { h, at: now() };
    return true;
  }
  function resultsOf(entry, t) {
    const seen = new Set();
    return (Array.isArray(entry?.results) ? entry.results : []).filter(r => {
      if (!r || !(t >= r.t && t - r.t < RESULTS_KEEP_MS)) return false;
      const key = r.clientActionId ? 'client:' + r.clientActionId : r.rowId && 'row:' + r.rowId;
      if (!key) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(-RESULTS_KEEP);
  }

  // 表示用の直近20件とは別に、操作行の有効期間中は再実行を防ぐ。
  const receipts = entry => (entry?.receipts ?? []).filter(r => now() - r.t < ACTION_TTL_MS);
  async function reportOnce(notify, id, r) {
    try { await notify.reportAction(id, r.ok ? {ok:true} : {ok:false,reason:r.reason}); }
    catch (err) { warn('mobile: tasks result could not be returned', { status: err?.status ?? null }); }
    finally { acting.delete(id); }
  }
  async function refresh(companyId, bid, userId) {
    if (reading.has(bid)) { readAgain.add(bid); return; }
    readAgain.delete(bid);
    reading.set(bid, now());
    await ask(companyId, bid, userId, {kind:'read'}).catch(() => reading.delete(bid));
  }


  // tasks の plugin が返した出来事
  async function onResult(e) {
    const from = sourceOfEvent(e, resultEvent);
    if (from !== pluginKey) return { ok: false, reason: from ? 'not-tasks' : 'not-result' };
    const p = e.payload;
    if (!isObj(p) || p.v !== 1 || typeof p.requestId !== 'string') return { ok: false, reason: 'bad-result' };
    const req = pending.get(p.requestId);
    if (!req) return { ok: false, reason: 'unknown-request' };
    if (req.bindingId !== p.bindingId || (e.companyId && e.companyId !== req.companyId)) return { ok: false, reason: 'spoofed' };
    if (work || pluginKey === LIBRARY_PLUGIN_KEY) {
      if (e.companyId !== req.companyId || (req.kind === 'read' ? !(pluginKey === TASKS_PLUGIN_KEY ? ['doc','main','error'] : ['main','error']).includes(p.kind) : p.kind !== 'action')) return { ok: false, reason: 'spoofed' };
      const { active } = await activeOf(req.companyId);
      if (!active.some(([id, b]) => id === req.bindingId && b.userId === req.userId)) return { ok: false, reason: 'binding-inactive' };
    }
    const value = keyOf().open(p.sealed, p.requestId);
    if (!isObj(value)) return { ok: false, reason: 'unsealed' };
    const { companyId, bindingId: bid } = req;
    const notify = await notifyFor(companyId);
    if (!notify) return { ok: false, reason: 'not-configured' };
    if (p.kind === 'error') { pending.delete(p.requestId); reading.delete(bid); warn('mobile: tasks read refused', { reason: String(value.reason || '').slice(0, 100) }); return { ok: true, kind: 'error' }; }
    if (p.kind === 'action') {
      // 図書室の入力形式エラーだけは署名済み応答に操作IDがない。
      const invalidLibrary = pluginKey === LIBRARY_PLUGIN_KEY && value.clientActionId == null
        && value.result?.ok === false && value.result.reason === 'invalid';
      if (req.kind !== 'action' || (value.actionRowId && value.actionRowId !== req.rowId)
          || (!invalidLibrary && req.clientActionId && value.clientActionId !== req.clientActionId)) return {ok:false,reason:'spoofed'};
      // activeOf / notifyFor の await 中に同じ応答が来てもここを通るのは一つ。
      if (!pending.delete(p.requestId)) return {ok:false,reason:'unknown-request'};
      const r = isObj(value.result) ? value.result : {ok:false,reason:'unavailable'};
      const saved = await serial(companyId, async () => {
        const sent = await st.get(companyId, sentKey, {});
        const entry = (sent[bid] ||= { docs: {}, results: [] });
        const previous = receipts(entry);
        if (previous.some(x => x.rowId === req.rowId)) return null;
        const t = now();
        const record = { rowId:req.rowId, clientActionId:req.clientActionId, ok:!!r.ok,
          reason:r.ok ? null : String(r.reason || 'refused').slice(0,RESULT_REASON_LENGTH), t, at:new Date(t).toISOString() };
        entry.receipts = [...previous,record];
        entry.results = resultsOf({results:[...resultsOf(entry,t),record]},t);
        await st.set(companyId, sentKey, sent);
        return record;
      });
      if (!saved) return {ok:true,kind:'duplicate'};
      await Promise.all([reportOnce(notify, req.rowId, saved), (async () => {
        const { active } = await activeOf(companyId);
        if (active.some(([id,b]) => id === bid && b.userId === req.userId)) await refresh(companyId,bid,req.userId);
      })()]);
      return { ok: true, kind: 'action' };
    }
    if (p.kind === 'doc') {
      if (!DOC_ID_RE.test(String(value.docId ?? '')) || !isObj(value.body)) return { ok: false, reason: 'bad-doc' };
      return serial(companyId, async () => {
        const sent = await st.get(companyId, sentKey, {});
        try { const put = await putDoc(notify, sent, bid, value.docId, value.body); if (put) await st.set(companyId, sentKey, sent); return { ok: true, kind: 'doc', put }; }
        catch (err) { warn('mobile: tasks document could not be sent', { status: err?.status ?? null, code: err?.code ?? null }); return { ok: false, reason: 'put-failed' }; }
      });
    }
    if (p.kind === 'main') {
      if (req.kind !== 'read' || !pending.delete(p.requestId)) return {ok:false,reason:'unknown-request'};
      if (!isObj(value.body) || !Array.isArray(value.docIds)) return { ok: false, reason: 'bad-doc' };
      if (work && pluginKey === TASKS_PLUGIN_KEY) {
        const { workPub, workAck } = value.body;
        work.setOwner?.(companyId, req.userId, value.body.workOwner === true);
        delete value.body.workOwner;
        delete value.body.workPub;
        delete value.body.workAck;
        if (isSealKey(workPub)) workKeys.set(companyId, workPub);
        await work.ack(companyId, bid, req.userId, req.batch, workAck);
        if (req.batch?.some(row => !Array.isArray(workAck) || !workAck.includes(row.key))) value.body.workFailed = true;
      }
      reading.delete(bid);
      if (readAgain.delete(bid)) {
        await refresh(companyId,bid,req.userId);
        return {ok:true,kind:'refresh'};
      }
      const docIds = new Set(value.docIds.filter(d => DOC_ID_RE.test(String(d))));
      return serial(companyId, async () => {
        const sent = await st.get(companyId, sentKey, {});
        // まだ提案がない人には空の画面を作らない。最後の判断後は前の画面を片付ける。
        if (pluginKey === LIBRARY_PLUGIN_KEY && !value.body.tab && !sent[bid]) return { ok: true, kind: 'main', put: false, removed: 0 };
        const entry = (sent[bid] ||= { docs: {}, results: [] });
        if (entry.receipts) entry.receipts = receipts(entry);
        entry.results = resultsOf(entry, now());
        const body = { ...value.body, results: entry.results.map(r => ({ clientActionId: r.clientActionId, ok: r.ok, reason: r.reason, at: r.at })) };
        try {
          if (pluginKey===TASKS_PLUGIN_KEY) await work?.enrich?.(companyId,bid,req.userId,body,DOC_MAX_BYTES);
          const put = await putDoc(notify, sent, bid, MAIN, body);
          // 並びから外れたプロジェクト（公開をやめられた・しまった）の文書を消す（仕様 27・49）
          let removed = 0;
          for (const d of Object.keys(entry.docs || {})) {
            if (d === MAIN || docIds.has(d)) continue;
            try { await notify.deleteBindingScreenDoc(bid, pluginKey, d); } catch (err) { if (err?.status !== 404) { warn('mobile: tasks document could not be removed', { status: err?.status ?? null }); continue; } }
            delete entry.docs[d]; removed++;
          }
          await st.set(companyId, sentKey, sent);
          return { ok: true, kind: 'main', put, removed };
        } catch (err) { warn('mobile: tasks screen could not be sent', { status: err?.status ?? null, code: err?.code ?? null }); return { ok: false, reason: 'put-failed' }; }
      });
    }
    return { ok: false, reason: 'bad-result' };
  }

  return { sync, poll, onResult, pendingCount: () => pending.size };
}
