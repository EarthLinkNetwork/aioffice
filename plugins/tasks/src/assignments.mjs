import { can } from './lib/guard.mjs';
// 公開先は担当者本人だけ。会社ごとに全件置換し、古い担当や失効した在籍を残さない。
const OPEN = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked'];
const LIMIT = 2000;
const FRESH_MS = 3 * 60_000;
export async function refreshAssignments({ ctx, store, now }, companyId) {
  const at = now();
  try {
    const company = await ctx.companies.get(companyId);
    if (!company || company.id !== companyId) throw Error('company unavailable');
    const items = new Map();
    for (const status of OPEN) {
      const page = await ctx.issues.list({ companyId, status, limit: LIMIT });
      if (!Array.isArray(page) || page.length >= LIMIT) throw Error('incomplete list');
      for (const i of page) {
        if (
          i.companyId !== companyId ||
          i.hiddenAt ||
          i.conversationAgentId ||
          !i.assigneeUserId ||
          i.status !== status ||
          !i.id
        )
          continue;
        items.set(i.id, {
          id: i.id,
          user: i.assigneeUserId,
          ref: i.identifier || '',
          title: i.title,
          status,
          project: i.project?.name || null,
        });
      }
    }
    const members = (await ctx.access.members.list({ companyId }))
      .filter((m) => m.status === 'active' && m.principalType === 'user')
      .map((m) => m.principalId);
    const rows = [...items.values()].filter((i) => members.includes(i.user));
    await store.saveAssignments(companyId, { companyId, at, name: company.name, members, rows });
    return rows.length;
  } catch (err) {
    const prev=(await store.assignmentSnapshots()).find(s=>s.companyId===companyId);
    await store.saveAssignments(companyId, { companyId, at, failed: true, members:prev?.members||[] });
    throw err;
  }
}
export async function readAssignments({ store, now }, userId, current) {
  const companies = [];
  let incomplete = false;
  for (const s of await store.assignmentSnapshots()) {
    if (!s || s.failed || !(s.at <= now() && now() - s.at < FRESH_MS)) {
      if (s?.companyId===current || s?.members?.includes(userId)) incomplete = true;
      continue;
    }
    if (!s.members.includes(userId)) continue;
    companies.push({
      id: s.companyId,
      name: s.name,
      expires: s.at + FRESH_MS,
      items: s.rows.filter((i) => i.user === userId).map(({ user, ...item }) => item),
    });
  }
  companies.sort((a, b) => a.name.localeCompare(b.name));
  return { current, companies, incomplete: incomplete || !companies.some((c) => c.id === current) };
}

// 課題の写しを個人の用事に戻さない。本人の依頼と、手で登録した所属は在籍中だけ表示。
export async function boardFor(req, deps) {
  const { scope, roster, cfg } = req;
  const { userId } = scope;
  const store = deps.store;
  const [board, links, projects, items, places] = await Promise.all([
    readAssignments(deps, userId, req.input.companyId),
    store.workLinks(userId),
    store.listProjects(scope),
    store.listItems(scope),
    store.itemPlaces(userId),
  ]);
  const live = new Map(projects.filter((p) => !p.archivedAt && !p.isTemplate).map((p) => [p.id, p]));
  const linked = new Map(links.map((r) => [r.itemId, r]));
  const companies = new Map(board.companies.map((c) => [c.id, c]));
  board.personal = [];
  const parents = new Set(items.map(i => i.parentId).filter(Boolean));
  for (const i of items) {
    const p = live.get(i.projectId);
    if (
      !p ||
      i.kind !== 'task' ||
      i.archivedAt ||
      i.status === 'cancelled' ||
      (i.assigneeUserId ? i.assigneeUserId !== userId : p.ownerUserId !== userId)
    )
      continue;
    const l = linked.get(i.id);
    if (
      l &&
      (l.pending ||
        l.inactive ||
        (l.ownerOnly &&
          (roster.companyOwner(l.companyId) !== userId || l.companyId !== req.input.companyId || cfg.sharedTalk)))
    )
      continue;
    const companyId = l?.companyId || places.get(i.id);
    const company = companies.get(companyId);
    if (companyId && !company) continue;
    if (l?.work?.issueId && company?.items.some((x) => x.id === l.work.issueId)) continue;
    // 本人担当の写しは一覧から外れた後に再掲しない。
    if (l?.work?.key?.startsWith('issue:') && !l.handoff && !l.work.threadId && !l.work.cardId) continue;
    const target = company ? company.items : board.personal;
    target.push({
      id: i.id,
      local: true,
      updatedAt: i.updatedAt,
      canToggle: !l && !i.recur && !i.parentId && !parents.has(i.id) && !!i.updatedAt &&
        can('item_status', {role: p.ownerUserId === userId ? 'owner' : p.role, assignee: i.assigneeUserId === userId}).ok,
      project: p.name,
      title: i.title,
      status: i.status === 'done' ? 'done' : l?.work?.state || i.status,
      due: i.dueDate,
      ai: !!l,
    });
  }
  return board;
}
