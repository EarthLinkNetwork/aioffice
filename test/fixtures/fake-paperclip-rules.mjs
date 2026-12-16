// 業務ルールの試験用の偽の本体（Paperclip 2026.1001.0 の skills・routines の口のまね）。fetch を差し替えて使う。
// 本体の決まりのうち、試験が頼る物だけをまねる:
//   PATCH files は中身が変わった時だけ全文の写しの版を作る・DELETE files も版を作る・versions は新しい順
//   routine の PATCH は baseRevisionId が今の版と違えば 409（details.currentRevisionId）・restore は新しい revision の id を作り、今の版と同じなら 409
// disk: 担当が API を通らずに書いた時のまね（版を作らない）
export function fakePaperclip() {
  let seq = 0;
  const id = p => `${p}-${++seq}`;
  const skills = {}, routines = {}, calls = [];
  const res = (status, body) => ({ ok: status < 400, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  const inventory = s => Object.keys(s.files).sort().map(path => ({ path, kind: path === 'SKILL.md' ? 'skill' : 'markdown' }));
  const snapshotVersion = (s, user) => {
    const v = { id: id('ver'), revisionNumber: s.versions.length + 1, createdAt: new Date(1_700_000_000_000 + seq * 1000).toISOString(), fileInventory: Object.keys(s.files).sort().map(path => ({ path, kind: 'markdown', content: s.files[path] })), authorUserId: user ?? null, authorAgentId: null, label: null };
    s.versions.push(v); s.currentVersionId = v.id; return v;
  };
  const routineDetail = r => ({ id: r.id, companyId: r.companyId, title: r.title, description: r.description, assigneeAgentId: r.assigneeAgentId, priority: r.priority, status: r.status, concurrencyPolicy: r.concurrencyPolicy, catchUpPolicy: r.catchUpPolicy, variables: r.variables, latestRevisionId: r.latestRevisionId, nextRunAt: r.nextRunAt, triggers: r.triggers.map(t => ({ ...t })) });
  const snap = r => { const d = routineDetail(r); const { latestRevisionId, nextRunAt, triggers, ...routine } = d; return { version: 1, routine, triggers }; };
  const newRevision = r => { const rev = { id: id('rev'), routineId: r.id, revisionNumber: r.revisions.length + 1, snapshot: snap(r) }; r.revisions.push(rev); r.latestRevisionId = rev.id; return rev; };

  const api = {
    calls, skills, routines,
    addSkill(companyId, slug, files = {}) { const s = { id: id('skill'), companyId, slug, key: slug, files: { 'SKILL.md': '---\nname: x\n---\n', ...files }, versions: [], currentVersionId: null }; skills[s.id] = s; snapshotVersion(s); return s; },
    addRoutine(companyId, fields = {}) {
      const r = { id: id('routine'), companyId, title: 'Morning check', description: 'look', assigneeAgentId: 'a1', priority: 'medium', status: 'active', concurrencyPolicy: 'coalesce_if_active', catchUpPolicy: 'skip_missed', variables: [], nextRunAt: '2026-11-29T00:00:00Z', triggers: [{ id: id('trg'), kind: 'schedule', label: null, enabled: true, cronExpression: '30 8 * * *', timezone: 'Asia/Tokyo' }], revisions: [], ...fields };
      routines[r.id] = r; newRevision(r); return r;
    },
    disk: { write(sid, path, content) { skills[sid].files[path] = content; }, remove(sid, path) { delete skills[sid].files[path]; } },
    // 担当が自分に割り当てられた routine を API で直したまね（新しい revision ができる）
    agentEditsRoutine(rid, patch) { Object.assign(routines[rid], patch); newRevision(routines[rid]); },
    async fetchFn(url, { method = 'GET', body, headers = {} } = {}) {
      const u = new URL(url), p = u.pathname, b = body ? JSON.parse(body) : {};
      calls.push({ method, path: p + u.search, body: b, headers });
      let m;
      if (api.failNext && api.failNext(method, p, u.searchParams, b)) return res(500, { error: 'boom' });
      if ((m = /^\/api\/companies\/([^/]+)\/skills$/.exec(p))) {
        if (method === 'GET') return res(200, Object.values(skills).filter(s => s.companyId === m[1]).map(s => ({ id: s.id, slug: s.slug, key: s.key })));
        const s = api.addSkill(m[1], b.slug, {}); s.files['SKILL.md'] = b.markdown; return res(201, { id: s.id, slug: s.slug, key: s.key });
      }
      if ((m = /^\/api\/companies\/([^/]+)\/skills\/([^/]+)(\/.*)?$/.exec(p))) {
        const s = skills[m[2]]; if (!s) return res(404, { error: 'Skill not found' });
        const rest = m[3] || '';
        if (rest === '' && method === 'GET') return res(200, { id: s.id, slug: s.slug, fileInventory: inventory(s), currentVersionId: s.currentVersionId, sourceType: 'local_path' });
        if (rest === '/files' && method === 'GET') { const path = u.searchParams.get('path') ?? 'SKILL.md'; if (!(path in s.files)) return res(404, { error: 'Skill file not found' }); return res(200, { skillId: s.id, path, kind: 'markdown', content: s.files[path], markdown: true, editable: true }); }
        if (rest === '/files' && method === 'PATCH') { const prev = s.files[b.path]; s.files[b.path] = b.content; if (prev !== b.content) snapshotVersion(s, headers['x-user']); return res(200, { skillId: s.id, path: b.path, content: b.content }); }
        if (rest === '/files' && method === 'DELETE') { if (b.path === 'SKILL.md') return res(422, { error: 'SKILL.md cannot be deleted.' }); if (!(b.path in s.files)) return res(404, { error: 'Skill file not found' }); delete s.files[b.path]; snapshotVersion(s, headers['x-user']); return res(200, { path: b.path, target: b.target, deletedPaths: [b.path] }); }
        if (rest === '/versions' && method === 'GET') return res(200, [...s.versions].reverse());
        if ((m = /^\/versions\/([^/]+)$/.exec(rest))) { const v = s.versions.find(x => x.id === m[1]); return v ? res(200, v) : res(404, { error: 'Skill version not found' }); }
        return res(404, { error: 'no route' });
      }
      if ((m = /^\/api\/companies\/([^/]+)\/agents$/.exec(p))) return res(200, (api.agentList || []).filter(a => !a.companyId || a.companyId === m[1]));
      if ((m = /^\/api\/companies\/([^/]+)\/routines$/.exec(p)) && method === 'POST') { const r = api.addRoutine(m[1], { ...b, triggers: [] }); return res(201, routineDetail(r)); }
      // trigger を直す（本体で trigger の変更が revision になるかは未確認なので、偽の本体では版を作らない）
      if ((m = /^\/api\/routine-triggers\/([^/]+)$/.exec(p)) && method === 'PATCH') {
        const r = Object.values(routines).find(x => x.triggers.some(t => t.id === m[1])); if (!r) return res(404, { error: 'Trigger not found' });
        const t = r.triggers.find(x => x.id === m[1]); Object.assign(t, b); return res(200, { ...t });
      }
      if ((m = /^\/api\/companies\/([^/]+)\/routines$/.exec(p))) return res(200, Object.values(routines).filter(r => r.companyId === m[1]).map(r => ({ id: r.id, title: r.title, latestRevisionId: r.latestRevisionId })));
      if ((m = /^\/api\/routines\/([^/]+)(\/.*)?$/.exec(p))) {
        const r = routines[m[1]]; if (!r) return res(404, { error: 'Routine not found' });
        const rest = m[2] || '';
        if (rest === '' && method === 'GET') return res(200, routineDetail(r));
        if (rest === '' && method === 'PATCH') {
          const { baseRevisionId, ...patch } = b;
          if (baseRevisionId && baseRevisionId !== r.latestRevisionId) return res(409, { error: 'Routine was updated by someone else', details: { currentRevisionId: r.latestRevisionId } });
          Object.assign(r, patch); newRevision(r); return res(200, routineDetail(r));
        }
        if (rest === '/revisions' && method === 'GET') return res(200, [...r.revisions].reverse());
        // 今すぐ 1 回: 前の回が動いている間（runActive）は 409
        if (rest === '/triggers' && method === 'POST') { const t = { id: id('trg'), label: null, enabled: true, ...b }; r.triggers.push(t); return res(201, { ...t }); }
        if (rest === '/run' && method === 'POST') { if (r.runActive) return res(409, { error: 'Routine run already active' }); r.runs = (r.runs || 0) + 1; return res(202, { id: id('run'), status: 'queued' }); }
        if ((m = /^\/revisions\/([^/]+)\/restore$/.exec(rest)) && method === 'POST') {
          const target = r.revisions.find(x => x.id === m[1]); if (!target) return res(404, { error: 'Routine revision not found' });
          if (r.latestRevisionId === target.id) return res(409, { error: 'Selected revision is already the latest revision', details: { currentRevisionId: r.latestRevisionId } });
          const { id: _i, companyId: _c, ...fields } = target.snapshot.routine; Object.assign(r, fields); r.triggers = target.snapshot.triggers.map(t => ({ ...t }));
          const rev = newRevision(r); return res(200, { routine: routineDetail(r), revision: rev, restoredFromRevisionId: target.id, restoredFromRevisionNumber: target.revisionNumber, secretMaterials: [] });
        }
        return res(404, { error: 'no route' });
      }
      return res(404, { error: 'no route' });
    },
  };
  return api;
}

// 担当と指示書の口（launcher/lib/paperclip.mjs の agents・instructionsFile・putInstructionsFile と同じ形）
export function fakeAgents(agents, files) {
  const writes = [];
  return {
    writes, files,
    agents: async () => agents,
    instructionsFile: async aid => { if (files[aid] === undefined) throw Object.assign(new Error('nf'), { status: 404 }); return { content: files[aid] }; },
    putInstructionsFile: async (aid, content) => { writes.push(aid); files[aid] = content; },
  };
}

// 1 社ぶんの世界: 偽の本体・skill・routine 1 つ・人と機械の client・記録・担当 a1 a2（codex）と p1（process）
export async function rulesWorld() {
  const { createRulesClient } = await import('../../packages/aioffice/launcher/lib/business-rules/client.mjs');
  const { initRecord, runReconcile, saveRule } = await import('../../packages/aioffice/launcher/lib/business-rules/reconcile.mjs');
  const pc = fakePaperclip();
  const s = pc.addSkill('c1', 'business-rules');
  const routine = pc.addRoutine('c1');
  const human = createRulesClient({ base: 'http://pc', fetchFn: pc.fetchFn, headers: { 'x-user': 'u1' } });
  const machine = createRulesClient({ base: 'http://pc', fetchFn: pc.fetchFn });
  const store = memStore({ record: await initRecord(machine, 'c1', s.id) });
  const agents = fakeAgents([{ id: 'a1', adapterType: 'codex_local' }, { id: 'a2', adapterType: 'codex_local' }, { id: 'p1', adapterType: 'process' }], { a1: '# A1\n\nkeep me\n', a2: '# A2\n', p1: '# P1\n' });
  const notes = [];
  const w = { pc, s, routine, human, machine, store, agents, notes, t: 1_000_000 };
  w.run = (extra = {}) => runReconcile({ client: machine, pc: agents, store, companyId: 'c1', now: (w.t += 60_000), notify: async e => { notes.push(e); }, ...extra });
  w.save = (path, content, expectedHash, { client = human, now = w.t } = {}) => saveRule({ client, store, companyId: 'c1', now, agentIds: ['a1', 'a2'] }, { path, content, expectedHash });
  w.file = path => pc.skills[s.id].files[path];
  return w;
}

// plugin の state のまね
export function memStore(init = {}) {
  const m = new Map(Object.entries(init));
  return { map: m, get: async k => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null), set: async (k, v) => { m.set(k, v == null ? v : JSON.parse(JSON.stringify(v))); } };
}
