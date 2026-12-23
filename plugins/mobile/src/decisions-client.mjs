// 会社ごとの判断（本体の decisions）を、結びついた人ごとの board API key で読む・決める。
// 本体の SDK に decisions の口が無いため（SDK に口ができたらそちらへ移り、key を失効させる）。
// key で呼んでよいのは下の口だけ（判断の 8 つと、承認の 3 つと、タスクボードを読む 3 つ。ほかの口は作らない・test で止める）。dismiss は「どれでもない／解決にする」（docs/design/2026-11-22-app-card-ux.md 2.1）。key はログ・例外・戻り値に出さない。
const enc = encodeURIComponent;
export const DECISION_PATHS = {
  listOpen: companyId => ['GET', `/api/companies/${enc(companyId)}/decisions?status=open&limit=100`],
  decide: decisionId => ['POST', `/api/decisions/${enc(decisionId)}/decide`],
  dismiss: decisionId => ['POST', `/api/decisions/${enc(decisionId)}/dismiss`],
  // 課題の質問（ask_user_questions）に押した本人の名義で答える（回覧の設計 2.1-3・SDK に答えの中身を渡す口が無いため）
  respond: (issueId, interactionId) => ['POST', `/api/issues/${enc(issueId)}/interactions/${enc(interactionId)}/respond`],
  // 選んで返す確認（request_checkbox_confirmation）に、押した本人の名義で答える
  // （@paperclipai/shared の acceptIssueThreadInteractionSchema { selectedOptionIds }・rejectIssueThreadInteractionSchema { reason }）
  accept: (issueId, interactionId) => ['POST', `/api/issues/${enc(issueId)}/interactions/${enc(interactionId)}/accept`],
  reject: (issueId, interactionId) => ['POST', `/api/issues/${enc(issueId)}/interactions/${enc(interactionId)}/reject`],
  // 項目ごとの可否の依頼（request_item_verdicts）に、押した本人の名義で項目ごとの答えを渡す（本体の POST .../verdicts・本文 { verdicts: [{ id, verdict }] }・@paperclipai/shared の submitIssueThreadInteractionVerdictsSchema）
  verdicts: (issueId, interactionId) => ['POST', `/api/issues/${enc(issueId)}/interactions/${enc(interactionId)}/verdicts`],
  // 件カード（担当が件の形で書いた件）を、押した本人の名義で進める・取り下げる。状態と一言を 1 回で送る（別々に送ると本体が担当を 2 回起こす・docs/ops/agent-runtime.md）
  moveIssue: issueId => ['PATCH', `/api/issues/${enc(issueId)}`],
  // 承認を、押した本人の名義で画面と同じ口で決める・結び付いた課題を読む（approval-decide.mjs。SDK の口は担当を課題なしで起こすため）
  approveApproval: approvalId => ['POST', `/api/approvals/${enc(approvalId)}/approve`],
  rejectApproval: approvalId => ['POST', `/api/approvals/${enc(approvalId)}/reject`],
  approvalIssues: approvalId => ['GET', `/api/approvals/${enc(approvalId)}/issues`],
  // タスクボード（board-sync.mjs）: Web のタスクボード（office の api.mjs の boardIssues・labels・issue）と同じ読み方を、結びついた本人の名義で読む。
  // 閉じていない課題は 500 件ずつ afterId で、完了は doneSince より後に動いた物だけ。どちらも定期実行が作った課題を外す
  listIssues: (companyId, { status, doneSince = null, afterId = null }) => ['GET', `/api/companies/${enc(companyId)}/issues?status=${enc(status)}${doneSince ? `&updatedSince=${enc(doneSince)}&sortField=updated&sortDir=desc` : '&sortField=id&sortDir=asc'}&limit=500&excludeRoutineExecutions=true${afterId ? `&afterId=${enc(afterId)}` : ''}`],
  labels: companyId => ['GET', `/api/companies/${enc(companyId)}/labels`],
  issue: issueId => ['GET', `/api/issues/${enc(issueId)}`],
};
// 項目ごとの可否の答えの値（本体の requestItemVerdictValueSchema と同じ）
export const VERDICT_VALUES = ['approve', 'reject', 'defer'];
// moveIssue で送れる状態（未着手に戻す・取り下げる）。ほかの状態・ほかの欄は送らない
export const MOVE_STATUSES = ['todo', 'cancelled'];
// ボードの札を動かす時に送れる状態（board-lib.mjs の movePatch が出す値）。欄は status と labelIds だけ
export const BOARD_STATUSES = ['todo', 'in_progress', 'in_review', 'blocked', 'done'];
const OPEN_STATUSES = 'backlog,todo,in_progress,in_review,blocked';
const BOARD_PAGES = 20; // Web のボードと同じ（500 件 × 20）

// body: 本体が断った時の理由の文だけ（{ error }・500 字まで）。key・送った中身は入れない。message には入れない（ログに出さない）
export class DecisionsError extends Error {
  constructor(op, status, body = null) { super(`decisions ${op} failed: ${status}`); this.op = op; this.status = status; if (body) this.body = body; }
}

// baseUrl: 本体の URL（plugin から本体を呼ぶ時の URL）。
export function createDecisionsClient({ baseUrl, fetch = globalThis.fetch, timeoutMs = 10_000 }) {
  if (!baseUrl) throw new Error('host url is not configured');
  const base = String(baseUrl).replace(/\/+$/, '');
  async function call(op, args, key, body, limitMs = timeoutMs) {
    if (!key) throw new DecisionsError(op, 0);
    const [method, path] = DECISION_PATHS[op](...args);
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), limitMs);
    // plugin の ctx.http.fetch は signal を本体に渡さない（2026.1001.0）ので、中断の合図だけでは止まらない。待つのをこちらでやめる
    // （2026-12-24: 回線が詰まって 30 秒止まり、呼び出し全体の上限に当たって承認が反映されなかった）
    const orAbort = p => Promise.race([p, new Promise((_, no) => { const f = () => no(new Error('timeout')); if (ac.signal.aborted) f(); else ac.signal.addEventListener('abort', f, { once: true }); })]);
    let res;
    // 時間の上限は本文を読み終えるまで掛ける（ヘッダーだけ返って本文で止まっても、会社の lock を抱え続けない）
    try {
      try {
        res = await orAbort(fetch(base + path, { method, signal: ac.signal, headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }));
       } catch (e) {
        const failure = new DecisionsError(op, 0);
        // SDK の接続前の名前解決エラーだけを区別する。時間切れ一般は送信済みの可能性がある。
        if (!ac.signal.aborted && /(?:^|: )DNS lookup timed out after \d+ms for [a-z0-9.-]+$/i.test(String(e?.message))) failure.beforeConnect = true;
        throw failure;
      }
      if (!res.ok) {
        // 4xx は本体の理由の文を持たせる（ボードの 422 を Web のボードと同じ理由に分けるため・board-lib の serverRefusal）
        const why = res.status >= 400 && res.status < 500 ? await orAbort(res.json()).then(j => (typeof j?.error === 'string' ? { error: j.error.slice(0, 500) } : null), () => null) : null;
        const failure = new DecisionsError(op, res.status, why);
        if (op === 'respond' && res.status === 429) {
          failure.retryAfter = res.headers?.get?.('retry-after') ?? res.headers?.['retry-after'] ?? res.headers?.['Retry-After'];
        }
        throw failure;
      }
      // 読む口（GET）で時間切れのため本文が読めなかった時は「空」にせず失敗にする（空の一覧として流すと、判断やボードの課題が消えて見える）。
      // 書く口は 2xx を受けた時点で本体が済ませているので、本文が読めなくても成功（null）にする（「断られた」と返さない）。壊れた JSON は前と同じ null
      return await orAbort(res.json()).catch(() => { if (ac.signal.aborted && method === 'GET') throw new DecisionsError(op, 0); return null; });
    } finally { clearTimeout(t); }
  }
  return {
    // status=open の判断（key の持ち主の名義で読む）
    listOpen: async (companyId, key) => {
      const r = await call('listOpen', [companyId], key);
      const list = Array.isArray(r) ? r : Array.isArray(r?.decisions) ? r.decisions : Array.isArray(r?.items) ? r.items : [];
      return list.filter(d => d && d.status === 'open');
    },
    // 押した人の key で決める（idempotencyKey は押された操作の id）
    decide: (decisionId, { optionId, inputValues, idempotencyKey }, key) =>
      call('decide', [decisionId], key, { optionId, ...(inputValues && Object.keys(inputValues).length ? { inputValues } : {}), idempotencyKey }),
    // 選択肢のどれでもなく閉じる（押した人の key・理由つき。本体は効き目の無い選択肢があればそれを選んだ扱いにする）
    dismiss: (decisionId, { reason }, key) => call('dismiss', [decisionId], key, { reason: String(reason || '').slice(0, 2000) || null }),
    // 問い 1 つ・1 つを選ぶ答え（otherText は自由に書く選択肢の文）
    respond: (issueId, interactionId, { questionId, optionId, otherText }, key) =>
      call('respond', [issueId, interactionId], key, { answers: [{ questionId, optionIds: [optionId], ...(otherText ? { otherText: String(otherText).slice(0, 20000) } : {}) }] }),
    // 問いが 2 つ以上・複数を選ぶ形の答え（cards.mjs の questionsAnswerOf が組んだ [{ questionId, optionIds, otherText? }]）を 1 回で渡す
    respondAnswers: (issueId, interactionId, answers, key) =>
      call('respond', [issueId, interactionId], key, { answers: (Array.isArray(answers) ? answers : []).map(a => ({ questionId: a.questionId, optionIds: a.optionIds, ...(a.otherText ? { otherText: String(a.otherText).slice(0, 20000) } : {}) })) }),
    // 選んだ物の id で受ける。0 件でも必ず配列を渡す（省くと、本体が担当の初めの選びで受けてしまう）
    acceptSelected: (issueId, interactionId, selectedOptionIds, key) =>
      (Array.isArray(selectedOptionIds) ? call('accept', [issueId, interactionId], key, { selectedOptionIds }) : Promise.reject(new DecisionsError('accept', 0))),
    // 断る（理由は任意・空なら欄ごと送らない）
    rejectInteraction: (issueId, interactionId, { reason }, key) => {
      const text = String(reason || '').trim().slice(0, 4000);
      return call('reject', [issueId, interactionId], key, text ? { reason: text } : {});
    },
    // 項目ごとの可否の答え（[{ id, verdict }]）を 1 回で渡す。値の形が違う物は送らない
    verdicts: (issueId, interactionId, verdicts, key) => {
      const list = (Array.isArray(verdicts) ? verdicts : []).filter(v => v && typeof v.id === 'string' && v.id && VERDICT_VALUES.includes(v.verdict)).map(v => ({ id: v.id, verdict: v.verdict, ...(typeof v.reason === 'string' && v.reason.trim() ? { reason: v.reason.trim().slice(0, 4000) } : {}) }));
      if (!list.length) return Promise.reject(new DecisionsError('verdicts', 0));
      return call('verdicts', [issueId, interactionId], key, { verdicts: list });
    },
    // 件を未着手に戻す・取り下げる（状態と一言だけ。一言は必須）
    moveIssue: (issueId, { status, comment }, key) => {
      const text = String(comment || '').trim().slice(0, 4000);
      if (!MOVE_STATUSES.includes(status) || !text) return Promise.reject(new DecisionsError('moveIssue', 0));
      return call('moveIssue', [issueId], key, { status, comment: text });
    },
    decideApproval: (approvalId, action, { note }, key) => {
      const op = { approve: 'approveApproval', reject: 'rejectApproval' }[action];
      return op ? call(op, [approvalId], key, { decisionNote: String(note || '').slice(0, 2000) || null }) : Promise.reject(new DecisionsError('decideApproval', 0));
    },
    // 決める前の下調べなので短く切る（読めなければ SDK で決める。呼び出し全体の上限 30 秒の中に、決める時間を残す）
    approvalIssues: async (approvalId, key) => { const r = await call('approvalIssues', [approvalId], key, undefined, Math.min(timeoutMs, 5_000)); return Array.isArray(r) ? r : []; },
    // タスクボードの課題（Web のボードと同じ: 閉じていない物の全部と、doneSince より後に動いた完了）
    boardIssues: async (companyId, doneSince, key) => {
      const out = [], seen = new Set();
      const items = r => (Array.isArray(r) ? r : Array.isArray(r?.items) ? r.items : []);
      const take = got => { for (const i of got) if (i?.id && !seen.has(String(i.id))) { seen.add(String(i.id)); out.push(i); } };
      let afterId = null;
      for (let page = 0; page < BOARD_PAGES; page++) {
        const got = items(await call('listIssues', [companyId, { status: OPEN_STATUSES, afterId }], key));
        take(got);
        if (got.length < 500) break;
        afterId = got[got.length - 1]?.id;
        if (!afterId) break;
      }
      take(items(await call('listIssues', [companyId, { status: 'done', doneSince }], key)));
      return out;
    },
    labels: async (companyId, key) => { const r = await call('labels', [companyId], key); return Array.isArray(r) ? r : Array.isArray(r?.items) ? r.items : []; },
    issue: (issueId, key) => call('issue', [issueId], key),
    // ボードの札を動かす（押した本人の名義・状態とラベルの並びだけ。一言は付けない＝Web のボードと同じ）
    boardMove: (issueId, patch, key) => {
      const p = patch && typeof patch === 'object' ? patch : {};
      const keys = Object.keys(p);
      const okStatus = p.status === undefined || BOARD_STATUSES.includes(p.status);
      const okLabels = p.labelIds === undefined || (Array.isArray(p.labelIds) && p.labelIds.every(x => typeof x === 'string' && x));
      if (!keys.length || keys.some(k => k !== 'status' && k !== 'labelIds') || !okStatus || !okLabels) return Promise.reject(new DecisionsError('boardMove', 0));
      return call('moveIssue', [issueId], key, p);
    },
  };
}
