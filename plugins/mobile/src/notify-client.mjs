// 通知 API（notify）の口を project のキーで呼ぶ client。
// 口の path と形は、まだ通知 API の側で決まっていない。決まったら NOTIFY_API だけを差し替える（ここ以外に path を書かない）。
// キーはログ・例外の文言・戻り値に出さない（例外には口の名前と HTTP の状態だけを入れる）。

// 仮の形（通知 API の側と合わせる所）:
// - 認証: `Authorization: Bearer <project のキー>`
// - card は「結びつけ × card」で 1 件。宛先は結びつけの id（自由な文字列の宛先にしない）
// - push: false の時は受信箱に入れるだけで push しない（初めて入れる回・中身の更新・後から結びついた人）
// - 押された操作: { id, cardId, bindingId, actionId, version, values: { note?, inputs? }, pressedAt }
// - 済みを返す: { ok: true } か { ok: false, reason }
// - 結びつけ: code を出す → 状態を読む（waiting | claimed | active | rejected | expired | revoked・claimed の時は名乗り出た人の email）→ code を出した本人が確認・断る → 外す
const enc = encodeURIComponent;
export const NOTIFY_API = {
  putResolved: (bindingId, cardId) => ['PUT', `/api/v1/plugin/bindings/${enc(bindingId)}/resolved-cards/${enc(cardId)}`],
  putCard: (bindingId, cardId) => ['PUT', `/api/v1/plugin/bindings/${enc(bindingId)}/cards/${enc(cardId)}`],
  deleteCard: (bindingId, cardId) => ['DELETE', `/api/v1/plugin/bindings/${enc(bindingId)}/cards/${enc(cardId)}`],
  pendingActions: () => ['GET', '/api/v1/plugin/actions?status=pending'],
  reportAction: actionId => ['POST', `/api/v1/plugin/actions/${enc(actionId)}/result`],
  createBindCode: () => ['POST', '/api/v1/plugin/bindings'],
  bindingState: bindingId => ['GET', `/api/v1/plugin/bindings/${enc(bindingId)}`],
  confirmBinding: bindingId => ['POST', `/api/v1/plugin/bindings/${enc(bindingId)}/confirm`],
  revokeBinding: bindingId => ['DELETE', `/api/v1/plugin/bindings/${enc(bindingId)}`],
  // アプリの話（チャット）。契約: docs/review/2026-11-14-app-chat-spec.md「口の形」
  putAgents: bindingId => ['PUT', `/api/v1/plugin/bindings/${enc(bindingId)}/agents`],
  chatPending: () => ['GET', '/api/v1/plugin/chat/pending'],
  chatFile: (messageId,fileId) => ['GET', `/api/v1/plugin/chat/messages/${enc(messageId)}/files/${enc(fileId)}`],
  chatSent: messageId => ['POST', `/api/v1/plugin/chat/messages/${enc(messageId)}/sent`],
  putThreadStatus: (bindingId, threadId) => ['PUT', `/api/v1/plugin/bindings/${enc(bindingId)}/threads/${enc(threadId)}/status`],
  // plugin から話を始める（今日の秘書など・同じ key は同じ threadId）
  createThread: bindingId => ['POST', `/api/v1/plugin/bindings/${enc(bindingId)}/threads`],
  postReply: (bindingId, threadId) => ['POST', `/api/v1/plugin/bindings/${enc(bindingId)}/threads/${enc(threadId)}/replies`],
  // 業務ルール（docs/design/2026-11-29-mobile-rules-relay.md）: 会社ごとの写し・ルールごとの履歴・アプリが頼んだ書き込みの受け取りと結果
  putRules: companyId => ['PUT', `/api/v1/plugin/companies/${enc(companyId)}/rules`],
  putRuleHistory: companyId => ['PUT', `/api/v1/plugin/companies/${enc(companyId)}/rules/history`],
  pendingRuleRequests: () => ['GET', '/api/v1/plugin/rule-requests?status=pending'],
  reportRuleRequest: requestId => ['POST', `/api/v1/plugin/rule-requests/${enc(requestId)}/result`],
  // タスクボード（board-sync.mjs・通知 API の mobile-board）: 結びつけごとの課題の写し（上書き）・アプリが頼んだ状態の変更の受け取りと結果
  putIssues: bindingId => ['PUT', `/api/v1/plugin/bindings/${enc(bindingId)}/issues`],
  listIssueMoves: () => ['GET', '/api/v1/plugin/issue-moves?status=pending'],
  reportIssueMove: moveId => ['POST', `/api/v1/plugin/issue-moves/${enc(moveId)}/result`],
  // 結びつけ（人）ごとの画面の文書（通知 API の ADR-0013 Amendment 1・予定とタスクの写し tasks-bridge.mjs）: 画面の文書・読むだけの文書・取り去る
  putBindingScreen: (bindingId, pluginKey) => ['PUT', `/api/v1/plugin/bindings/${enc(bindingId)}/screens/${enc(pluginKey)}`],
  deleteBindingScreen: (bindingId, pluginKey) => ['DELETE', `/api/v1/plugin/bindings/${enc(bindingId)}/screens/${enc(pluginKey)}`],
  putBindingScreenDoc: (bindingId, pluginKey, docId) => ['PUT', `/api/v1/plugin/bindings/${enc(bindingId)}/screens/${enc(pluginKey)}/docs/${enc(docId)}`],
  deleteBindingScreenDoc: (bindingId, pluginKey, docId) => ['DELETE', `/api/v1/plugin/bindings/${enc(bindingId)}/screens/${enc(pluginKey)}/docs/${enc(docId)}`],
  // 画面の操作（kind=screen）。kind を付けないと通知 API は card の操作だけを返す
  pendingScreenActions: () => ['GET', '/api/v1/plugin/actions?status=pending&kind=screen'],
};

export class NotifyError extends Error {
  constructor(op, status, code) { super(`notify ${op} failed: ${status}${code ? ` ${code}` : ''}`); this.op = op; this.status = status; this.code = code || null; }
}

// baseUrl: 通知 API の URL。getKey: キーを返す関数（呼ぶたびに secrets から読む・持ち続けない）。
//   返す形は文字列（現行・そのまま Bearer に載せる）か { keyId, value }（段階取り替え・keyId をヘッダに足す・設計 §4.2）。
// onAuthReject: 401 で鍵を断られた時に、その秘密だけ解き直させる関数（secretCache.forget を渡す。省略可）。
// fetch: ctx.http.fetch など。
// 設計 docs/design/2027-01-02-key-ledger-and-rotation.md §4.2・§7 T3a/b/c:
//   - 401（鍵が古い）: onAuthReject() で解き直して 1 回だけ再送（T3a 回復）。再送の 401 はもう解き直さない（T3b 無限再取得しない）。
//   - 403（権限）: 鍵の差し替えでは直らないので解き直さず・再送せず、そのまま権限エラーを返す（T3c 401 と区別）。
export function createNotifyClient({ baseUrl, getKey, onAuthReject, fetch = globalThis.fetch, timeoutMs = 10_000 }) {
  if (!baseUrl) throw new Error('notify url is not configured');
  const base = String(baseUrl).replace(/\/+$/, '');
  const asKey = (k) => (k && typeof k === 'object' ? { value: k.value, keyId: k.keyId } : { value: k, keyId: null });
  async function attempt(op, method, path, body, refresh) {
    const { value, keyId } = asKey(await getKey({ refresh }));
    if (!value) throw new NotifyError(op, 0, 'no-key');
    const ac = new AbortController();
    // SDK の本文読み取りが signal を無視する場合にも、本文待ちに期限を設ける。
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => { ac.abort(); reject(new Error('timeout')); }, timeoutMs);
    });
    let res, text;
    try {
      const headers = { authorization: `Bearer ${value}`, ...(keyId ? { 'x-notify-key-id': keyId } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
      const request = fetch(base + path, { method, signal: ac.signal, headers, body: body ? JSON.stringify(body) : undefined });
      res = await Promise.race([request, deadline]);
      text = await Promise.race([res.text(), deadline]);
    } catch { throw new NotifyError(op, res && !res.ok ? res.status : 0, 'unreachable'); }
    finally { clearTimeout(timer); }
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { ok: res.ok, status: res.status, json };
  }
  async function call(op, args, body) {
    const [method, path] = NOTIFY_API[op](...args);
    let r = await attempt(op, method, path, body, false);
    // 401 だけ、鍵を 1 回だけ解き直して再送する（403 は権限なので解き直さない）。
    if (r.status === 401 && onAuthReject) {
      await onAuthReject();
      r = await attempt(op, method, path, body, true); // 再送。この回の 401 はもう解き直さない（無限再取得しない）
    }
    if (!r.ok) throw new NotifyError(op, r.status, typeof r.json?.code === 'string' ? r.json.code.slice(0, 60) : null);
    return r.json;
  }
  return {
    putResolved: (bindingId, cardId, body) => call('putResolved', [bindingId, cardId], body),
    putCard: ({ bindingId, cardId, version, push, card }) => call('putCard', [bindingId, cardId], { version, push: !!push, card }),
    deleteCard: ({ bindingId, cardId }) => call('deleteCard', [bindingId, cardId]),
    pendingActions: async () => { const r = await call('pendingActions', []); return Array.isArray(r?.actions) ? r.actions : []; },
    reportAction: (actionId, result) => call('reportAction', [actionId], result),
    createBindCode: () => call('createBindCode', [], {}),
    bindingState: bindingId => call('bindingState', [bindingId]),
    confirmBinding: (bindingId, accept) => call('confirmBinding', [bindingId], { accept: !!accept }),
    revokeBinding: bindingId => call('revokeBinding', [bindingId]),
    // 話: 担当の一覧（中身が変わった時だけ呼ぶ）・未送の発言・「送った」・話の状態・担当の返事（commentId で 1 回だけ保存される）
    // companyId: 通知 API は結びつけと会社の対応をこれでしか知らない（会社の画面の中身はこれを送った結びつけにだけ出る）
    putAgents: (bindingId, { departments, secretaryId, companyId }) => call('putAgents', [bindingId], { departments, secretaryId: secretaryId ?? null, companyId }),
    chatPending: async () => { const r = await call('chatPending', []); return Array.isArray(r?.messages) ? r.messages : []; },
    chatFile: (messageId,fileId) => call('chatFile',[messageId,fileId]),
    chatSent: (messageId, { issueId, commentId }) => call('chatSent', [messageId], { issueId, ...(commentId ? { commentId } : {}) }),
    putThreadStatus: (bindingId, threadId, { status, handedTo }) => call('putThreadStatus', [bindingId, threadId], { status, ...(handedTo ? { handedTo } : {}) }),
    // 話を始める: 201 { threadId, created: true }・同じ key の 2 回目は 200 { threadId, created: false }・agentId が担当の一覧に無ければ 404
    createThread: (bindingId, { agentId, title, key }) => call('createThread', [bindingId], { agentId, title, key }),
    postReply: (bindingId, threadId, { commentId, text, role }) => call('postReply', [bindingId, threadId], { commentId, text, role }),
    // 業務ルール: 写し（{ items, agents, sources, kinds }）・履歴（{ type, id, versions }・id は path に載せず body に入れる）・書き込み
    putRules: (companyId, { items, agents, sources, kinds }) => call('putRules', [companyId], { items, agents, sources, kinds }),
    putRuleHistory: (companyId, { type, id, versions }) => call('putRuleHistory', [companyId], { type, id, versions }),
    pendingRuleRequests: async () => { const r = await call('pendingRuleRequests', []); return Array.isArray(r?.requests) ? r.requests : []; },
    reportRuleRequest: (requestId, { ok, reason }) => call('reportRuleRequest', [requestId], { ok: !!ok, ...(reason ? { reason: String(reason).slice(0, 200) } : {}) }),
    // タスクボード: 写し（{ issues }・列まで plugin が決めた形）・未反映の状態の変更（{ id, bindingId, issueId, to, requestedAt }）・結果
    putIssues: (bindingId, { issues }) => call('putIssues', [bindingId], { issues }),
    listIssueMoves: async () => { const r = await call('listIssueMoves', []); return Array.isArray(r?.moves) ? r.moves : []; },
    reportIssueMove: (moveId, { ok, reason }) => call('reportIssueMove', [moveId], { ok: !!ok, ...(reason ? { reason: String(reason).slice(0, 200) } : {}) }),
    // 結びつけごとの画面の文書（本文は { body }）。同じ中身は通知 API の側でも書かない
    putBindingScreen: (bindingId, pluginKey, body) => call('putBindingScreen', [bindingId, pluginKey], { body }),
    deleteBindingScreen: (bindingId, pluginKey) => call('deleteBindingScreen', [bindingId, pluginKey]),
    putBindingScreenDoc: (bindingId, pluginKey, docId, body) => call('putBindingScreenDoc', [bindingId, pluginKey, docId], { body }),
    deleteBindingScreenDoc: (bindingId, pluginKey, docId) => call('deleteBindingScreenDoc', [bindingId, pluginKey, docId]),
    pendingScreenActions: async () => { const r = await call('pendingScreenActions', []); return Array.isArray(r?.actions) ? r.actions : []; },
  };
}
