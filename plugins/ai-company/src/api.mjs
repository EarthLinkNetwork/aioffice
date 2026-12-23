// AI カンパニーの画面が読む・書く口（同じ origin・開いている人の cookie）。会社の権限は本体が口ごとに確かめる。
// 本体の口は office の createApi に足し、ほかの plugin は公開の口（/api/plugins/:id/api/… と /data/:key）だけを使う。fetchFn は試験で偽物にする
import { createApi } from '../../office/src/api.mjs';
import { createTasksApi } from '../../tasks/src/ui/api.mjs';
import { loadThreads } from '../../board/src/thread-lib.mjs';
import { loadRoutines, loadRules } from './rules-lib.mjs';
import { DECIDE_KINDS, decideRows, fallbackRows } from './view-lib.mjs';

const WORK_PAGES = 6, PAGE = 500;
export const KEYS = { board: 'aioffice.board', office: 'aioffice.office', tasks: 'aioffice.tasks', secretary: 'aioffice.secretary', mobile: 'aioffice.mobile', notify: 'aioffice.notify' };
const items = r => (Array.isArray(r) ? r : r?.items || []);
const missing = e => { if (e?.status === 404) return null; throw e; };

// 別の plugin の worker の data（本体の公開の口。本体が会社の権限を確かめてから worker に渡す）
export async function readPluginData(pluginKey, key, params, fetchFn = (...a) => fetch(...a)) {
  const r = await fetchFn(`/api/plugins/${encodeURIComponent(pluginKey)}/data/${encodeURIComponent(key)}`, {
    method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ companyId: params?.companyId, params: params || {} }),
  });
  let json = null; try { json = await r.json(); } catch { json = null; }
  if (!r.ok) throw Object.assign(new Error(json?.message || json?.error || `${pluginKey} ${key} → ${r.status}`), { status: r.status, code: json?.code || null });
  return json?.data ?? null;
}

export function createConsoleApi(companyId, fetchFn = (...a) => fetch(...a)) {
  const base = createApi(fetchFn), tasks = createTasksApi(companyId, fetchFn);
  const co = `/api/companies/${encodeURIComponent(companyId)}`;
  async function call(method, url, body) {
    const r = await fetchFn(url, { method, credentials: 'same-origin', headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let json = null; try { json = await r.json(); } catch { json = null; }
    if (!r.ok) throw Object.assign(new Error(json?.error || `${method} ${url} → ${r.status}`), { status: r.status, body: json });
    return json;
  }
  const answer = (issueId, id, verb, body) => call('POST', `/api/issues/${encodeURIComponent(issueId)}/interactions/${encodeURIComponent(id)}/${verb}`, body);
  return {
    base, tasks,
    // 見る範囲: 本体が、その人が member の会社だけに絞る（管理者でも member でない会社は入らない）
    companies: async () => items(await call('GET', '/api/companies?scope=accessible')).filter(c => c.status !== 'archived').map(c => ({ companyId: c.id, name: c.name, prefix: c.issuePrefix || null })),
    // 決めてほしい事: 本体の attention（人の番の物を全部混ぜた列）から、承認・判断・問いだけを取る。口が無い本体では承認と判断の一覧。
    // 列は長い（止まりが数百件）が、全部を 1 回で読む（all=true）。ページで読むと、間に起点の物が片付いた時に本体が 400 を返し、読みが全部失敗する
    async decide(me) {
      try {
        const r = await call('GET', `${co}/attention?all=true`), mine = items(r).filter(i => Object.hasOwn(DECIDE_KINDS, i.sourceKind));
        const want = Object.keys(DECIDE_KINDS).reduce((n, k) => n + (r?.countsBySourceKind?.[k] || 0), 0);
        return { rows: decideRows(mine, me), partial: mine.length < want, questions: true };
      } catch (e) {
        if (e?.status !== 404) throw e;
        const [a, d] = await Promise.all([base.approvals(companyId), base.decisions(companyId)]);
        return { rows: fallbackRows(items(a), items(d)), partial: false, questions: false };
      }
    },
    approval: id => call('GET', `/api/approvals/${encodeURIComponent(id)}`),
    decision: id => call('GET', `/api/decisions/${encodeURIComponent(id)}`),
    decideOption: (id, optionId, inputValues) => call('POST', `/api/decisions/${encodeURIComponent(id)}/decide`, { optionId, ...(inputValues && Object.keys(inputValues).length ? { inputValues } : {}) }),
    interaction: async (issueId, id) => items(await call('GET', `/api/issues/${encodeURIComponent(issueId)}/interactions`)).find(i => i.id === id) || null,
    respond: (issueId, id, answers) => answer(issueId, id, 'respond', { answers }),
    accept: (issueId, id, selectedOptionIds) => answer(issueId, id, 'accept', selectedOptionIds ? { selectedOptionIds } : {}),
    refuse: (issueId, id, reason) => answer(issueId, id, 'reject', reason ? { reason } : {}),
    // 秘書の相手は board の設定が正（office の秘書・タスクボードの「秘書に話す」と同じ人）。board が無い会社は null
    secretary: () => readPluginData(KEYS.board, 'secretary', { companyId }, fetchFn).catch(missing),
    officeReady: () => readPluginData(KEYS.office, 'agents', { companyId }, fetchFn).then(() => true, missing),
    // 秘書との話（PC・スマホで始めた話と、日別の話）。本人の物だけに絞るのは talkList
    talks: secretaryId => loadThreads({ companyId, secretaryId, fetchFn }),
    agents: async () => items(await call('GET', `${co}/agents`)),
    // 動いている・待っている課題（閉じた物と未着手は数えない）。500 件ずつ
    async work() {
      const out = []; let after = null;
      for (let p = 0; p < WORK_PAGES; p++) {
        const got = items(await call('GET', `${co}/issues?status=in_progress,in_review,blocked&sortField=id&sortDir=asc&limit=${PAGE}${after ? `&afterId=${encodeURIComponent(after)}` : ''}`));
        out.push(...got); after = got[got.length - 1]?.id;
        if (got.length < PAGE || !after) return { issues: out, partial: false };
      }
      return { issues: out, partial: true };
    },
    rules: () => loadRules(call, companyId),
    routines: () => loadRoutines(call, companyId),
    today: () => tasks.today().catch(missing),
    finishTask: (id, opId) => tasks.itemPatch(id, { opId, status: 'done' }),
    frame: url => call('GET', url.replaceAll('{companyId}', encodeURIComponent(companyId))),
    rounds: () => call('GET', `/api/plugins/${KEYS.secretary}/api/status?companyId=${encodeURIComponent(companyId)}`).catch(missing),
    pluginConfig: key => call('GET', `/api/plugins/${key}/config?companyId=${encodeURIComponent(companyId)}`).then(r => r?.configJson || {}).catch(missing),
  };
}
