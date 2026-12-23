// 「予定とタスク」の画面から呼ぶ口（同じ origin）。読み書きは全部、この plugin の人の口（/api/plugins/aioffice.tasks/api/...）。
// 仕事の工程だけは、持っているスマホアプリの plugin の口から読む。本体の /api は「秘書に話す」の部品が課題を作る口・AI の担当の一覧・
// 資料のための本人と秘書の話の読み出しだけ（ほかの本体の口は使わない）。
// 口の約束は開発元の記録（2026-12-18 の予定とタスクの口の約束）。fetchFn を渡せるので試験では偽物にする
const BASE = '/api/plugins/aioffice.tasks/api';
const PLANS_MS = 10000;

export function createTasksApi(companyId, fetchFn = (...a) => fetch(...a)) {
  async function call(method, path, { query = {}, body } = {}) {
    const q = new URLSearchParams();
    q.set('companyId', companyId);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') q.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    const url = path.startsWith('/api/') ? path : `${BASE}${path}?${q}`;
    const r = await fetchFn(url, { method, credentials: 'same-origin', headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let json = null; try { json = await r.json(); } catch { json = null; }
    if (!r.ok || json?.ok === false) throw Object.assign(new Error(json?.error || `${method} ${path} → ${r.status}`), { status: r.status, body: json });
    return json;
  }
  const e = encodeURIComponent;
  // 次のページが無くなるまで読む（1 万件まで）
  async function pages(path, query, limit = 20) {
    const out = []; let cursor = null;
    for (let i = 0; i < limit; i++) {
      const r = await call('GET', path, { query: { ...query, ...(cursor ? { cursor } : {}) } });
      out.push(r);
      if (!r?.nextCursor) break;
      cursor = r.nextCursor;
    }
    return out;
  }
  return {
    me: () => call('GET', '/v1/me'),
    projects: (query = {}) => call('GET', '/v1/projects', { query }),
    projectCreate: body => call('POST', '/v1/projects', { body }),
    projectPatch: (id, body) => call('PATCH', `/v1/projects/${e(id)}`, { body }),
    projectDuplicate: (id, body) => call('POST', `/v1/projects/${e(id)}/duplicate`, { body }),
    shares: id => call('GET', `/v1/projects/${e(id)}/shares`),
    shareSet: (id, body) => call('POST', `/v1/projects/${e(id)}/shares`, { body }),
    shareEnd: (id, userId, opId) => call('DELETE', `/v1/projects/${e(id)}/shares/${e(userId)}`, { query: { opId } }),
    today: () => call('GET', '/v1/today'),
    // 範囲の全部の物（絞り込みは画面で掛ける。完了率と木は全部で数えるため）
    items: async query => { const ps = await pages('/v1/items', { ...query, limit: 500 }); return { items: ps.flatMap(p => p.items || []), facets: ps[0]?.facets || null, projectProgress: ps[0]?.projectProgress || null }; },
    item: id => call('GET', `/v1/items/${e(id)}`),
    itemCreate: body => call('POST', '/v1/items', { body }),
    itemsTree: body => call('POST', '/v1/trees', { body }),
    itemPatch: (id, body) => call('PATCH', `/v1/items/${e(id)}`, { body }),
    itemMove: (id, body) => call('POST', `/v1/items/${e(id)}/move`, { body }),
    bulk: body => call('POST', '/v1/bulk', { body }),
    itemDuplicate: (id, body) => call('POST', `/v1/items/${e(id)}/duplicate`, { body }),
    occurrenceSplit: (id, body) => call('POST', `/v1/items/${e(id)}/occurrences`, { body }),
    calendar: query => call('GET', '/v1/calendar', { query }),
    archived: async () => { const ps = await pages('/v1/archived', {}); return { projects: ps.flatMap(p => p.projects || []), items: ps.flatMap(p => p.items || []) }; },
    comments: id => call('GET', `/v1/items/${e(id)}/comments`),
    commentCreate: (id, body) => call('POST', `/v1/items/${e(id)}/comments`, { body }),
    fileCreate: (id, body) => call('POST', `/v1/items/${e(id)}/files`, { body }),
    chunkPut: (fileId, seq, body) => call('POST', `/v1/files/${e(fileId)}/chunks/${e(seq)}`, { body }),
    chunkGet: (fileId, seq) => call('GET', `/v1/files/${e(fileId)}/chunks/${e(seq)}`),
    fileRemove: (fileId, opId) => call('DELETE', `/v1/files/${e(fileId)}`, { query: { opId } }),
    history: id => call('GET', `/v1/items/${e(id)}/history`),
    undoPeek: () => call('GET', '/v1/undo'),
    undo: body => call('POST', '/v1/undo', { body }),
    labels: (projectId = null) => call('GET', '/v1/labels', { query: projectId ? { projectId } : {} }),
    labelCreate: body => call('POST', '/v1/labels', { body }),
    labelPatch: (id, body) => call('PATCH', `/v1/labels/${e(id)}`, { body }),
    filters: () => call('GET', '/v1/filters'),
    filterSave: body => call('POST', '/v1/filters', { body }),
    filterRemove: id => call('DELETE', `/v1/filters/${e(id)}`),
    reminderSet: (id, body) => call('POST', `/v1/items/${e(id)}/reminders`, { body }),
    reminderRemove: id => call('DELETE', `/v1/reminders/${e(id)}`),
    exportPages: query => pages('/v1/export', query),
    handoffPreview: id => call('GET', `/v1/items/${e(id)}/handoff`),
    handoff: (id, body) => call('POST', `/v1/items/${e(id)}/handoff`, { body }),
    handoffSeen: (id, body) => call('POST', `/v1/handoffs/${e(id)}/seen`, { body }),
    notes: id => call('GET', `/v1/items/${e(id)}/notes`),
    noteDecide: (id, body) => call('POST', `/v1/notes/${e(id)}/decision`, { body }),
    consult: (id, body) => call('POST', `/v1/items/${e(id)}/consult`, { body }),
    commentsCount: async id => (await pages(`/v1/items/${e(id)}/comments`, {})).reduce((n, p) => n + (p.comments || []).length, 0),
    // 本人の仕事の工程（スマホアプリの plugin が持つ）。plugin が無い・口の無い古い版（404）は「工程なし」。
    // ready: false は、口がまだ持ち主を確かめられない間。返事が来ない時は 10 秒で失敗にする
    workPlans: async () => {
      let timer;
      const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), PLANS_MS); });
      try {
        const r = await Promise.race([call('GET', `/api/plugins/aioffice.mobile/api/v1/work-plans?companyId=${e(companyId)}`), late]);
        if (!Array.isArray(r?.plans)) throw new Error('work-plans');
        return { ready: r.ready === true, plans: r.plans };
      } catch (err) { if (err?.status === 404) return { ready: true, plans: [] }; throw err; } finally { clearTimeout(timer); }
    },
    // 本体: AI の担当の一覧（秘書の状態と、担当の名前を出すため）
    agents: () => call('GET', `/api/companies/${e(companyId)}/agents`),
  };
}

// 添付の中身を base64 の切れに（1 切れ chunkBytes まで）
export function toChunks(bytes, size) {
  const out = [];
  for (let at = 0; at < bytes.length; at += size) {
    const part = bytes.subarray(at, at + size);
    let s = ''; for (let i = 0; i < part.length; i += 0x8000) s += String.fromCharCode(...part.subarray(i, i + 0x8000));
    out.push({ bytes: part.length, body: btoa(s) });
  }
  return out;
}
