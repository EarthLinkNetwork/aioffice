// 人の口（PC の画面）。口の約束 docs/design/2026-12-18-tasks-api.md の 2.1（notes・note-decide・consult は assist.mjs）。
// 見ている人は dispatch.mjs が actor の userId だけで決め、その人の scope だけが req に入る。
// 読む・書くは全部 store（SQL の層）の scope を取る関数を通る。ここは だれが何をできるか（lib/guard.mjs の can）と形を確かめ、答えを作る。
// 見えない物は在るかどうかも返さない（404 not_found）。見える物で役が足りない時だけ 403 forbidden。
import { ok, fail, NOT_FOUND } from './lib/reply.mjs';
import { can, ACTIONS, audienceOf, assignCheck, allowedMentions, DENY_NOT_FOUND } from './lib/guard.mjs';
import { isOpId, idFromHash, inboxSeed } from './lib/keys.mjs';
import { checkItemInput, checkNameColor, checkFile, checkChunk, isHttpUrl, isId, LIMITS, stateFields } from './lib/shape.mjs';
import { indexItems, progressOfItem, progressOfProject, checkPlacement, duplicatePlan, sortKeyAtEnd, sortKeyBetween, heightOf, ancestorsOf } from './lib/tree.mjs';
import { normalizeFilter, applyFilter, sortItems, facets, todayGroups, SORTS } from './lib/filter.mjs';
import { calendarEntries } from './lib/calendar.mjs';
import { lastOpOf, diffOf, isStale, laterByOther } from './lib/history.mjs';
import { eventOccurrences } from './lib/recur.mjs';
import { jstDate, isDate, daysBetween } from './lib/dates.mjs';
import { checkChunkBody, checkFileMeta } from './files.mjs';
import { readAssignments, boardFor } from './assignments.mjs';
import { workView, isWorkOwner } from './work.mjs';
import { appItem, askCompleteOf } from './lib/app-item.mjs';
// 書く操作の中身は core.mjs（秘書の口も同じ関数を通る）
import {
  HANDOFF_ORIGIN, RETAKE_MS, viaOf, makeOp, writeEvents, refuseAfter, audienceFor, ownerLabelIds, checkLabelIds, patchCore, moveCore,
  insertTreeCore, reminderCore, shareSetCore, shareEndCore, handoffCore, handoffCopies, handoffText, undoCore,
} from './core.mjs';

export { HANDOFF_ORIGIN, RETAKE_MS, handoffText };

const PAGE_BYTES = 900 * 1024; // 本体の口は 1 回 1MB まで
const EXPORT_PAGE = 300;
const COPY_MAX = 5000;
const INSERT_CHUNK = 500;

const badD = (field, reason = 'bad value') => ({ ok: false, status: 400, code: 'bad_input', field, reason });
const bad = (field, reason) => fail(badD(field, reason));
const forbidden = reason => ({ ok: false, status: 403, code: 'forbidden', reason });
// 人の口の「だれが・どこから」（core.mjs に渡す形）
const viaScreen = req => (req.via ? req : Object.assign(req, { via: 'screen' }));
const bodyOf = req => (req.input.body && typeof req.input.body === 'object' && !Array.isArray(req.input.body) ? req.input.body : {});
const qv = (req, k) => { const v = req.input.query?.[k]; return Array.isArray(v) ? v[0] : v; };
const pv = (req, k) => req.input.params?.[k];
const has = (o, k) => Object.hasOwn(o, k);
const uniq = list => [...new Set(list)];
const chunks = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };
const cursorOf = req => { const n = Number.parseInt(String(qv(req, 'cursor') ?? '0'), 10); return Number.isInteger(n) && n >= 0 ? n : 0; };
const nameOf = (req, id) => (id ? req.roster.nameOf(id) ?? null : null);

// 1 MB の内に収まる所で切る
export function fitPage(list, max = PAGE_BYTES) {
  const out = []; let size = 0;
  for (const x of list) { const n = Buffer.byteLength(JSON.stringify(x)); if (out.length && size + n > max) break; out.push(x); size += n; }
  return out;
}

// ---- 二重にならない操作（口の約束 1.4・5） ----
async function runOp(req, deps, kind, fn, given) {
  const s = deps.store; const userId = req.scope.userId;
  const opId = given !== undefined ? given : bodyOf(req).opId;
  if (!isOpId(opId)) return bad('opId', 'an operation id is needed');
  if ((await s.claimOp(userId, opId, kind, req.via === 'bridge' ? 'bridge' : 'screen', null)) !== 1) {
    const prev = await s.getOp(userId, opId);
    if (prev && prev.kind !== kind) return bad('opId', 'this operation id was used for another operation');
    if (prev?.state === 'finished' && prev.result?.answer) return prev.result.answer;
    if ((await s.retakeOp(userId, opId, new Date(deps.now() - RETAKE_MS).toISOString())) !== 1) return fail({ status: 409, code: 'op_in_progress', reason: 'the same operation is still being written' });
  }
  // 書く前に、書く予定の履歴を ops に置く（止まった時に見張りが埋める。仕様 7・口の約束 5）
  const op = makeOp(viaScreen(req), deps, opId);
  const answer = await fn(op);
  if (answer?.status === 200) await s.finishOp(userId, opId, { answer });
  else await s.releaseOp(userId, opId);
  return answer;
}

// ---- 答えの形 ----
const shownHandoff = h => h.state === 'claimed' || h.state === 'open' || ((h.state === 'finished' || h.state === 'cancelled') && !h.seenAt);
async function agentNamesOf(req, deps) {
  try { return new Map(((await deps.ctx.agents.list({ companyId: req.input.companyId })) || []).map(a => [a.id, a.name])); } catch { return new Map(); }
}
async function itemCtx(req, deps, rows, index = null) {
  const hmap = new Map();
  for (const part of chunks(rows.map(r => r.id), 5000)) for (const h of await deps.store.handoffs(req.scope, part)) if (shownHandoff(h)) hmap.set(h.itemId, h);
  const agentNames = [...hmap.values()].some(h => h.companyId === req.input.companyId) ? await agentNamesOf(req, deps) : new Map();
  return { index: index || indexItems(rows), viewer: req.scope.userId, roster: req.roster, companyId: req.input.companyId, hmap, agentNames };
}
// AI の仕事との結び付き。人は本体の認証で決まった scope、会社は本体が確かめた companyId だけを使う。
// 別の会社の写し・持ち主限定・担当が外れた写しを除き、残りに work を付ける。仲立ちの口は bridge.mjs が自分で掛けるので、ここでは素通し
async function workOf(req, deps) {
  if (req.via === 'bridge') return { visible: () => true, apply: list => list };
  const { companyId } = req.input;
  return workView(await deps.store.workLinks(req.scope.userId), companyId, isWorkOwner(req, companyId, req.scope.userId));
}
const canMap = who => Object.fromEntries(ACTIONS.map(a => [a, can(a, who).ok === true]));
export function itemOut(row, c, full = false) {
  const role = row.role;
  const assignee = !!row.assigneeUserId && row.assigneeUserId === c.viewer;
  const h = c.hmap.get(row.id) || null;
  const out = {
    id: row.id, projectId: row.projectId, parentId: row.parentId, kind: row.kind, title: row.title,
    ...(full ? { note: row.note ?? '' } : {}), noteExcerpt: row.noteExcerpt ?? String(row.note ?? '').slice(0, 200),
    ...stateFields(row), startDate: row.startDate, dueDate: row.dueDate, dueTime: row.dueTime,
    startsAt: row.startsAt, endsAt: row.endsAt, allDay: row.allDay, location: row.location,
    assigneeUserId: row.assigneeUserId, assigneeName: row.assigneeUserId ? c.roster.nameOf(row.assigneeUserId) ?? null : null,
    recur: row.recur, recurOriginId: row.recurOriginId, recurDate: row.recurDate, labelIds: row.labelIds || [], sortKey: row.sortKey,
    archivedAt: row.archivedAt, completedAt: row.completedAt, createdBy: row.createdBy, createdVia: row.createdVia, createdAt: row.createdAt, updatedAt: row.updatedAt,
    handoff: h ? { id: h.id, mine: h.byUserId === c.viewer && h.companyId === c.companyId, state: h.state, agentId: h.agentId, agentName: c.agentNames.get(h.agentId) ?? null, companyId: h.companyId, issueId: h.issueId, issueLinkable: h.companyId === c.companyId && !!h.issueId } : null,
    aiHint: row.aiHint ?? '',
    progress: c.index ? progressOfItem(c.index, row.id) : null,
    my: { role, assignee, can: canMap({ role, assignee }) },
  };
  return out;
}
function projectOut(p, shares, roster, index) {
  const audience = audienceOf(p, shares, roster).map(a => ({ userId: a.userId, name: roster.nameOf(a.userId) ?? null, role: a.role }));
  return {
    id: p.id, ownerUserId: p.ownerUserId, ownerName: roster.nameOf(p.ownerUserId) ?? null, name: p.name, color: p.color, isInbox: p.isInbox, isTemplate: p.isTemplate,
    sortKey: p.sortKey, archivedAt: p.archivedAt, role: p.role, audience, progress: index ? progressOfProject(index, p.id) : null,
  };
}
// 1 件を答えの形で（書いた後に読み直す）
async function outOne(req, deps, itemId) {
  const got = await deps.store.getItem(req.scope, itemId);
  if (!got) return null;
  const tree = await deps.store.projectTree(req.scope, got.item.projectId);
  const index = indexItems(tree);
  const c = await itemCtx(req, deps, [got.item], index);
  return { item: itemOut(got.item, c, true), index, got };
}
async function outMany(req, deps, ids) {
  const rows = [];
  for (const part of chunks(uniq(ids), 5000)) rows.push(...await deps.store.getItems(req.scope, part));
  const trees = [];
  for (const pid of uniq(rows.map(r => r.projectId))) trees.push(...await deps.store.projectTree(req.scope, pid));
  const c = await itemCtx(req, deps, rows, indexItems(trees));
  const order = new Map(ids.map((id, n) => [id, n]));
  return rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)).map(r => itemOut(r, c));
}

// ---- 読み出しの元 ----
async function ensureInbox(req, deps) {
  const s = deps.store;
  let inbox = await s.getInbox(req.scope);
  if (!inbox) { await s.ensureInbox(req.scope.userId, idFromHash(deps.hash(inboxSeed(req.scope.userId)))); inbox = await s.getInbox(req.scope); }
  return inbox;
}
// 「すべて」: 見える全部の、しまっていない・ひな形でないプロジェクトの行
async function allRows(req, deps, { withNote = false } = {}) {
  const [projects, rows] = await Promise.all([deps.store.listProjects(req.scope), deps.store.listItems(req.scope, { withNote })]);
  const live = new Set(projects.filter(p => !p.archivedAt && !p.isTemplate).map(p => p.id));
  return { projects, rows: rows.filter(r => live.has(r.projectId)) };
}
function parseFilter(req) {
  const raw = qv(req, 'f');
  if (raw == null || raw === '') return { ok: true, value: {} };
  try { return { ok: true, value: normalizeFilter(JSON.parse(String(raw))) }; } catch { return badD('f', 'the filter must be JSON'); }
}
// 範囲（projectId か scope=all）の行と、そのプロジェクト
async function rangeRows(req, deps, { withNote = false } = {}) {
  const projectId = qv(req, 'projectId');
  if (projectId != null && projectId !== '') {
    if (!isId(projectId)) return { err: badD('projectId') };
    const project = await deps.store.getProject(req.scope, projectId);
    if (!project) return { err: DENY_NOT_FOUND };
    return { project, rows: await deps.store.projectTree(req.scope, projectId, { withNote }) };
  }
  if (qv(req, 'scope') !== 'all') return { err: badD('scope', 'projectId or scope=all is needed') };
  return { project: null, ...(await allRows(req, deps, { withNote })) };
}
// 絞り込みを掛ける（検索はメモの全文にも当てる。答えにはメモを入れない）
function select(outs, rows, filter, ctx) {
  const byId = new Map(rows.map(r => [r.id, r]));
  const view = outs.map(o => ({ ...o, note: byId.get(o.id)?.note ?? o.noteExcerpt }));
  const hit = new Set(applyFilter(view, filter, ctx).map(o => o.id));
  return outs.filter(o => hit.has(o.id));
}



// ---- 写す（ひな形・プロジェクトの複製） ----
async function copyRoots(req, deps, op, srcRows, srcProjectId, dstProjectId, keepLabels) {
  const s = deps.store;
  const index = indexItems(srcRows);
  let n = 0; const rows = [];
  for (const r of index.rootsOf(srcProjectId)) {
    if (r.archivedAt || r.status === 'cancelled') continue;
    rows.push(...duplicatePlan(index, r.id, { newId: () => op.rid(`copy:${n++}`, 'item'), projectId: dstProjectId, parentId: null }));
  }
  if (rows.length > COPY_MAX) return { ok: false, status: 400, code: 'too_many', reason: `at most ${COPY_MAX} at once`, max: COPY_MAX };
  for (const part of chunks(rows, INSERT_CHUNK)) await s.insertItems(req.scope, dstProjectId, part);
  if (keepLabels) for (const part of chunks(rows.flatMap(r => (r.labelIds || []).map(l => [r.id, l])), 1000)) await s.addLabels(req.scope, part);
  return { ok: true, rows };
}

async function companyInfo(req, deps) {
  const companyId = req.input.companyId;
  let name = null; let members = []; let otherMembers = 0; let agents = [];
  try { name = (await deps.ctx.companies.get(companyId))?.name ?? null; } catch { name = null; }
  try {
    const list = ((await deps.ctx.access.members.list({ companyId })) || []).filter(m => m.principalType === 'user' && m.status === 'active');
    for (const m of list) { const nm = req.roster.nameOf(m.principalId); if (nm) members.push(nm); else otherMembers += 1; }
  } catch { members = []; }
  try { agents = ((await deps.ctx.agents.list({ companyId })) || []).filter(a => a.status !== 'terminated').map(a => ({ id: a.id, name: a.name })); } catch { agents = []; }
  return { company: { id: companyId, name, members, otherMembers }, agents };
}

export function registerHumanRoutes(router, deps) {
  const s = deps.store;
  const R = (key, fn) => router.human(key, req => fn(req, deps));

  R('me', async req => {
    const { scope, roster, cfg } = req;
    const inbox = await ensureInbox(req, deps);
    return ok({
      ...(s.assignmentSnapshots ? { assignments: await boardFor(req,deps).catch(()=>({current:req.input.companyId,companies:[],incomplete:true})) } : {}),
      userId: scope.userId, name: roster.nameOf(scope.userId), inboxProjectId: inbox?.id ?? null,
      ...(req.via === 'bridge' ? { workOwner: isWorkOwner(req, req.input.companyId, scope.userId) } : {}),
      ...(req.via === 'bridge' && req.input.query.matchWork ? { sent: await s.sentHandoffs(scope, req.input.companyId) } : {}),
      roster: roster.list().map(p => ({ userId: p.userId, name: p.name })),
      secretaryAgentId: typeof cfg?.secretaryAgentId === 'string' ? cfg.secretaryAgentId : null,
      lastOp: lastOpOf(await s.lastOps(scope), { userId: scope.userId }),
    });
  });

  R('projects', async req => {
    await ensureInbox(req, deps);
    const all = await s.listProjects(req.scope);
    const archived = qv(req, 'archived') === '1'; const templates = qv(req, 'templates') === '1';
    const list = all.filter(p => (archived ? !!p.archivedAt : !p.archivedAt && (templates ? p.isTemplate : !p.isTemplate)));
    const ids = list.map(p => p.id);
    const shares = await s.projectShares(req.scope, ids);
    const index = indexItems(ids.length ? await s.listItems(req.scope, { projectIds: ids }) : []);
    return ok({ projects: list.map(p => projectOut(p, shares, req.roster, index)) });
  });

  R('project-create', req => runOp(req, deps, 'project-create', async op => {
    const b = bodyOf(req);
    const nc = checkNameColor(b, { create: true }); if (!nc.ok) return fail(nc);
    let tplRows = null; let tpl = null;
    if (b.fromTemplateId != null) {
      if (!isId(b.fromTemplateId)) return bad('fromTemplateId');
      tpl = await s.getProject(req.scope, b.fromTemplateId);
      if (!tpl) return NOT_FOUND;
      tplRows = await s.projectTree(req.scope, tpl.id, { withNote: true });
    }
    const id = op.rid(0, 'project');
    const own = (await s.listProjects(req.scope)).filter(p => p.role === 'owner' && !p.isInbox);
    await s.insertProject(req.scope, { id, name: nc.value.name, color: nc.value.color ?? '', sortKey: sortKeyAtEnd(own), opId: op.opId });
    const project = await s.getProject(req.scope, id);
    if (!project) return NOT_FOUND;
    let rows = [];
    if (tplRows) { const c = await copyRoots(req, deps, op, tplRows, tpl.id, id, tpl.ownerUserId === req.scope.userId); if (!c.ok) return fail(c); rows = c.rows; }
    await writeEvents(req, deps, op, [{ projectId: id, action: 'project_add', newValue: { name: project.name, fromTemplateId: tpl?.id ?? null } }]);
    return ok({ project: projectOut(project, [], req.roster, indexItems(rows)) });
  }));

  R('project-patch', req => runOp(req, deps, 'project-patch', async op => {
    const id = pv(req, 'projectId'); if (!isId(id)) return NOT_FOUND;
    const p = await s.getProject(req.scope, id); if (!p) return NOT_FOUND;
    const c = can('project_manage', { role: p.role }); if (!c.ok) return fail(c);
    const b = bodyOf(req);
    const nc = checkNameColor(b); if (!nc.ok) return fail(nc);
    const patch = { ...nc.value };
    if (has(b, 'sortKey')) { if (typeof b.sortKey !== 'number' || !Number.isFinite(b.sortKey)) return bad('sortKey'); patch.sortKey = b.sortKey; }
    for (const k of ['isTemplate', 'archived']) if (has(b, k)) { if (typeof b[k] !== 'boolean') return bad(k, 'true or false'); patch[k] = b[k]; }
    if (p.isInbox && (patch.archived || patch.isTemplate)) return bad(patch.archived ? 'archived' : 'isTemplate', 'the inbox cannot be put away or made a template');
    const before = { name: p.name, color: p.color, sortKey: p.sortKey, isTemplate: p.isTemplate, archived: !!p.archivedAt };
    const diff = diffOf(before, patch);
    if (diff) {
      if (!(await s.patchProject(req.scope, id, Object.fromEntries(Object.keys(diff.newValue).map(k => [k, patch[k]]))))) return NOT_FOUND;
      const action = has(diff.newValue, 'archived') ? (diff.newValue.archived ? 'project_archive' : 'project_restore') : 'project_edit';
      await writeEvents(req, deps, op, [{ projectId: id, action, ...diff }]);
    }
    const after = await s.getProject(req.scope, id);
    return ok({ project: projectOut(after, await s.projectShares(req.scope, [id]), req.roster, indexItems(await s.projectTree(req.scope, id))) });
  }));

  R('project-duplicate', req => runOp(req, deps, 'project-duplicate', async op => {
    const srcId = pv(req, 'projectId'); if (!isId(srcId)) return NOT_FOUND;
    const src = await s.getProject(req.scope, srcId); if (!src) return NOT_FOUND;
    const b = bodyOf(req);
    const nc = has(b, 'name') ? checkNameColor({ name: b.name }) : { ok: true, value: { name: src.name } };
    if (!nc.ok) return fail(nc);
    const id = op.rid(0, 'project');
    const own = (await s.listProjects(req.scope)).filter(p => p.role === 'owner' && !p.isInbox);
    await s.insertProject(req.scope, { id, name: nc.value.name, color: src.color, sortKey: sortKeyAtEnd(own), opId: op.opId });
    const project = await s.getProject(req.scope, id); if (!project) return NOT_FOUND;
    const c = await copyRoots(req, deps, op, await s.projectTree(req.scope, srcId, { withNote: true }), srcId, id, src.ownerUserId === req.scope.userId);
    if (!c.ok) return fail(c);
    await writeEvents(req, deps, op, [{ projectId: id, action: 'project_add', newValue: { name: project.name, fromProjectId: srcId } }]);
    return ok({ project: projectOut(project, [], req.roster, indexItems(c.rows)) });
  }));

  R('shares', async req => {
    const id = pv(req, 'projectId'); if (!isId(id)) return NOT_FOUND;
    const p = await s.getProject(req.scope, id); if (!p) return NOT_FOUND;
    const audience = audienceOf(p, await s.projectShares(req.scope, [id]), req.roster);
    const seen = new Set(audience.map(a => a.userId));
    return ok({
      audience: audience.map(a => ({ userId: a.userId, name: nameOf(req, a.userId), role: a.role })),
      candidates: p.role === 'owner' && !p.isInbox ? req.roster.list().filter(x => !seen.has(x.userId)).map(x => ({ userId: x.userId, name: x.name })) : [],
    });
  });

  R('share-set', req => runOp(req, deps, 'share-set', async op => {
    const id = pv(req, 'projectId'); if (!isId(id)) return NOT_FOUND;
    const p = await s.getProject(req.scope, id); if (!p) return NOT_FOUND;
    const b = bodyOf(req);
    const r = await shareSetCore(req, deps, op, p, { userId: b.userId, role: b.role ?? 'view', confirm: b.confirm === true });
    if (!r.ok) return fail(r);
    return ok({ audience: r.audience.map(a => ({ userId: a.userId, name: nameOf(req, a.userId), role: a.role })) });
  }));

  R('share-end', req => runOp(req, deps, 'share-end', async op => {
    const id = pv(req, 'projectId'); if (!isId(id)) return NOT_FOUND;
    const p = await s.getProject(req.scope, id); if (!p) return NOT_FOUND;
    const r = await shareEndCore(req, deps, op, p, pv(req, 'userId'));
    if (!r.ok) return fail(r);
    return ok({ audience: r.audience.map(a => ({ userId: a.userId, name: nameOf(req, a.userId), role: a.role })), unassigned: r.unassigned });
  }, qv(req, 'opId') ?? null));

  R('today', async req => {
    const { projects, rows } = await allRows(req, deps);
    const c = await itemCtx(req, deps, rows);
    const outs = (await workOf(req, deps)).apply(rows.map(r => itemOut(r, c)));
    const who = { userId: req.scope.userId, ownProjectIds: new Set(projects.filter(p => p.role === 'owner').map(p => p.id)) };
    return ok({ ...todayGroups(outs, { now: deps.now(), ...who }), askComplete: askCompleteOf(outs.map(appItem), who) });
  });

  R('items', async req => {
    const f = parseFilter(req); if (!f.ok) return fail(f);
    const r = await rangeRows(req, deps, { withNote: !!f.value.q }); if (r.err) return fail(r.err);
    const c = await itemCtx(req, deps, r.rows);
    const outs = (await workOf(req, deps)).apply(r.rows.map(x => itemOut(x, c)));
    const archived = qv(req, 'archived') === '1';
    const sort = SORTS.includes(qv(req, 'sort')) ? qv(req, 'sort') : 'manual';
    const dir = qv(req, 'dir') === 'desc' ? 'desc' : 'asc';
    const sorted = sortItems(select(outs, r.rows, f.value, { today: jstDate(deps.now()), weekStart: 1, archived }), sort, dir);
    const off = cursorOf(req);
    const lim = Math.min(LIMITS.pageMax, Math.max(1, Number.parseInt(String(qv(req, 'limit') ?? LIMITS.pageMax), 10) || LIMITS.pageMax));
    const page = fitPage(sorted.slice(off, off + lim));
    // 行の「知らせ」の印: 見ている人の、外していないお知らせ（いちばん早い物 1 つ。知らせる相手は本人だけ）
    const rems = page.length ? await s.reminders(req.scope, page.map(o => o.id)) : [];
    const remOf = new Map();
    for (const r of rems.sort((a, b) => String(a.remindAt ?? '').localeCompare(String(b.remindAt ?? '')))) if (!remOf.has(r.itemId)) remOf.set(r.itemId, { remindAt: r.remindAt ?? null, minutesBefore: r.minutesBefore ?? null });
    for (const o of page) o.reminder = remOf.get(o.id) || null;
    if (req.via === 'bridge' && page.length) {
      const stats = await s.commentStats(req.scope, page.map(o => o.id));
      for (const o of page) {
        const record = stats.get(o.id);
        o.commentRevision = record?.revision ?? '0/0';
        o.latestComment = record?.latest ?? null;
      }
    }
    const next = off + page.length < sorted.length ? String(off + page.length) : null;
    const labels = (await s.labelsOfOwners(req.scope)).filter(l => !l.archivedAt);
    return ok({ items: page, facets: facets(outs, { labels, nameOf: u => req.roster.nameOf(u) ?? u }), nextCursor: next, projectProgress: r.project ? progressOfProject(c.index, r.project.id) : null });
  });

  R('item', async req => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    const got = await s.getItem(req.scope, id); if (!got) return NOT_FOUND;
    const work = await workOf(req, deps); if (!work.visible(got.item)) return NOT_FOUND;
    const index = indexItems(await s.projectTree(req.scope, got.item.projectId));
    const kids = index.childrenOf(id);
    const c = await itemCtx(req, deps, [got.item, ...kids], index);
    const [item] = work.apply([itemOut(got.item, c, true)]);
    const labels = (await s.labelsOfOwners(req.scope)).filter(l => item.labelIds.includes(l.id)).map(l => ({ id: l.id, ownerUserId: l.ownerUserId, ownerName: nameOf(req, l.ownerUserId), name: l.name, color: l.color }));
    const files = (await s.files(req.scope, id)).map(f => ({ id: f.id, kind: f.kind, name: f.name, url: f.url, mime: f.mime, size: f.size, chunks: f.chunks, addedBy: f.addedBy, addedByName: nameOf(req, f.addedBy), createdAt: f.createdAt, canRemove: can('file_remove', { role: got.role, mine: f.addedBy === req.scope.userId }).ok === true }));
    const reminders = (await s.reminders(req.scope, [id])).map(r => ({ id: r.id, remindAt: r.remindAt, minutesBefore: r.minutesBefore }));
    return ok({
      item, ancestors: ancestorsOf(index, id).filter(work.visible).reverse().map(a => ({ id: a.id, title: a.title })),
      children: work.apply(kids.map(k => itemOut(k, c))), labels, files, reminders, handoff: item.handoff,
      notesCount: (await s.notes(req.scope, id)).length,
    });
  });

  R('item-create', req => runOp(req, deps, 'item-create', async op => {
    const b = bodyOf(req);
    const kind = b.kind ?? 'task';
    const chk = checkItemInput(b, { kind, create: true }); if (!chk.ok) return fail(chk);
    const projectId = b.projectId ?? (await ensureInbox(req, deps))?.id;
    if (!isId(projectId)) return bad('projectId');
    const p = await s.getProject(req.scope, projectId); if (!p) return NOT_FOUND;
    const c = can('item_add', { role: p.role }); if (!c.ok) return fail(c);
    if (b.parentId != null && !isId(b.parentId)) return bad('parentId');
    const parentId = b.parentId ?? null;
    const index = indexItems(await s.projectTree(req.scope, projectId));
    const pl = checkPlacement({ index, item: { kind }, parentId, projectId }); if (!pl.ok) return fail(pl);
    if (chk.value.assigneeUserId) {
      const a = assignCheck({ role: p.role, audience: await audienceFor(req, deps, p), assigneeUserId: chk.value.assigneeUserId, roster: req.roster });
      if (!a.ok) return fail(a);
    }
    let labels = [];
    if (b.labelIds != null) {
      const l = checkLabelIds(b.labelIds); if (!l.ok) return fail(l);
      const owned = await ownerLabelIds(req, deps, p.ownerUserId);
      if (!l.value.every(x => owned.has(x))) return bad('labelIds', 'only labels of the project owner');
      labels = l.value;
    }
    const siblings = parentId ? index.childrenOf(parentId) : index.rootsOf(projectId);
    let sortKey = sortKeyAtEnd(siblings);
    if (b.afterId != null) {
      const at = siblings.findIndex(x => x.id === b.afterId);
      if (at < 0) return bad('afterId', 'not a sibling');
      sortKey = sortKeyBetween(siblings[at].sortKey, siblings[at + 1]?.sortKey);
    }
    const id = op.rid(0, 'item');
    const E = [{ projectId, itemId: id, action: 'add', newValue: { title: chk.value.title, kind } }];
    if (chk.value.assigneeUserId) E.push({ projectId, itemId: id, action: 'assign', oldValue: { assigneeUserId: null }, newValue: { assigneeUserId: chk.value.assigneeUserId }, targetUserId: chk.value.assigneeUserId });
    await op.plan(E);
    // 手で足したタスクは、次の見張りのまとめで秘書が提案を書く（仕様 54）
    const linked = req.via === 'bridge' && b.linkedWork === true;
    if (b.placeCompanyId != null && !(await s.getItem(req.scope,id))) {
      const board=await readAssignments(deps,req.scope.userId,req.input.companyId);
      if (!p.isInbox || p.ownerUserId!==req.scope.userId || parentId || kind!=='task' ||
          !board.companies.some(c=>c.id===b.placeCompanyId)) return bad('placeCompanyId');
      await s.setTickState(req.scope.userId,'place:'+id,{companyId:b.placeCompanyId});
    }
    await s.insertItems(req.scope, projectId, [{ ...chk.value, id, kind, parentId, sortKey, suggestState: kind === 'task' && !linked ? 'waiting' : 'none' }], { via: viaOf(req) });
    if (labels.length) await s.addLabels(req.scope, labels.map(l => [id, l]));
    await writeEvents(req, deps, op, E);
    const out = await outOne(req, deps, id); if (!out) return NOT_FOUND;
    return ok({ item: out.item });
  }));

  R('items-tree', req => runOp(req, deps, 'items-tree', async op => {
    const b = bodyOf(req);
    const projectId = b.projectId ?? (await ensureInbox(req, deps))?.id;
    if (!isId(projectId)) return bad('projectId');
    const p = await s.getProject(req.scope, projectId); if (!p) return NOT_FOUND;
    const r = await insertTreeCore(req, deps, op, p, b.parentId ?? null, b.nodes, { suggest: true });
    if (!r.ok) return fail(r);
    return ok({ items: await outMany(req, deps, r.ids) });
  }));

  R('item-patch', req => runOp(req, deps, 'item-patch', async op => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    const got = await s.getItem(req.scope, id); if (!got) return NOT_FOUND;
    // 画面が見ていた版より後に、ほかの人が変えていたら断る（上書きしない）。版を送らない呼び方は今までどおり
    const { rowVersion } = bodyOf(req);
    const later = isStale(got.item.updatedAt, rowVersion) ? laterByOther(await s.history(req.scope, id, { limit: 100 }), { userId: req.scope.userId, rowVersion }) : null;
    if (later) return fail({ status: 409, code: 'changed_by_other', reason: 'changed_first', itemId: id, byUserId: later.actorUserId });
    const d = await patchCore(req, deps, op, got, bodyOf(req));
    if (!d.ok) return fail(d);
    const out = await outOne(req, deps, id); if (!out) return NOT_FOUND;
    const res = { item: out.item };
    const parentId = out.item.parentId;
    if (d.statusChanged && parentId && progressOfItem(out.index, parentId).askComplete) {
      const links = await s.workLinks(req.scope.userId);
      if (!links.some(link => link.itemId === parentId)) res.askComplete = { itemId: parentId, title: out.index.get(parentId)?.title ?? null };
    }
    if (d.nextItem) res.nextItem = (await outOne(req, deps, d.nextItem.id))?.item ?? null;
    return ok(res);
  }));

  R('item-move', req => runOp(req, deps, 'item-move', async op => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    const b = bodyOf(req);
    const got = await s.getItem(req.scope, id); if (!got) return NOT_FOUND;
    if (!isId(b.projectId)) return bad('projectId');
    if (b.parentId != null && !isId(b.parentId)) return bad('parentId');
    const dst = await s.getProject(req.scope, b.projectId); if (!dst) return NOT_FOUND;
    const d = await moveCore(req, deps, op, got, dst, b.parentId ?? null, { confirm: b.confirm === true });
    if (!d.ok) return fail(d);
    return ok({ items: await outMany(req, deps, d.ids) });
  }));

  R('items-bulk', req => runOp(req, deps, 'items-bulk', async op => {
    const b = bodyOf(req);
    if (!Array.isArray(b.itemIds) || !b.itemIds.length || b.itemIds.length > LIMITS.bulkMax || !b.itemIds.every(isId)) return bad('itemIds', `1 to ${LIMITS.bulkMax} item ids`);
    const patch = b.patch && typeof b.patch === 'object' ? b.patch : null;
    const KEYS = ['status', 'dueDate', 'assigneeUserId', 'labelIdsAdd', 'labelIdsRemove', 'projectId', 'archived'];
    if (!patch || !Object.keys(patch).length || Object.keys(patch).some(k => !KEYS.includes(k))) return bad('patch', `only ${KEYS.join(', ')}`);
    for (const k of ['labelIdsAdd', 'labelIdsRemove']) if (has(patch, k)) { const l = checkLabelIds(patch[k], k); if (!l.ok) return fail(l); }
    const ids = uniq(b.itemIds);
    const rows = await s.getItems(req.scope, ids);
    const byId = new Map(rows.map(r => [r.id, r]));
    const projById = new Map((await s.listProjects(req.scope)).map(p => [p.id, p]));
    const cache = new Map();
    let dst = null;
    if (has(patch, 'projectId')) {
      if (!isId(patch.projectId)) return bad('projectId');
      dst = await s.getProject(req.scope, patch.projectId); if (!dst) return NOT_FOUND;
      // 見える人が増える移動は、何も変える前にまとめて確かめる
      const shares = await s.projectShares(req.scope, uniq([dst.id, ...rows.map(r => r.projectId)]));
      const dstAud = audienceOf(dst, shares, req.roster).map(a => a.userId);
      const gained = new Set();
      for (const pid of uniq(rows.map(r => r.projectId))) {
        const sp = projById.get(pid); if (!sp || pid === dst.id) continue;
        const src = audienceOf(sp, shares, req.roster).map(a => a.userId);
        for (const u of dstAud) if (!src.includes(u)) gained.add(u);
      }
      if (gained.size && b.confirm !== true) return fail({ status: 409, code: 'needs_confirm', reason: 'more people will see this', gained: [...gained].map(u => ({ userId: u, name: nameOf(req, u) })), what: { projectId: dst.id, projectName: dst.name, items: rows.length } });
    }
    let changed = 0; const refused = [];
    for (const id of ids) {
      let r = byId.get(id);
      const project = r ? projById.get(r.projectId) : null;
      if (!r || !project) { refused.push({ itemId: id, error: 'not_found', reason: 'not found' }); continue; }
      const pb = {};
      for (const k of ['status', 'dueDate', 'assigneeUserId', 'archived']) if (has(patch, k)) pb[k] = patch[k];
      if (has(patch, 'labelIdsAdd') || has(patch, 'labelIdsRemove')) {
        const rm = new Set(patch.labelIdsRemove || []);
        pb.labelIds = uniq([...(r.labelIds || []), ...(patch.labelIdsAdd || [])]).filter(l => !rm.has(l));
      }
      let d = { ok: true };
      // 移動も頼まれた物は、欄を変える前に移動と置き場を確かめる（移動だけ断られて欄だけ変わる、を作らない。仕様 17）
      if (dst && r.projectId !== dst.id) {
        const g = await s.getItem(req.scope, id);
        d = g ? await moveCore(req, deps, op, g, dst, null, { confirm: true, dryRun: true }) : DENY_NOT_FOUND;
      }
      if (d.ok && Object.keys(pb).length) d = await patchCore(req, deps, op, { item: r, role: r.role, project }, pb, { cache });
      if (d.ok && dst) {
        const now = await s.getItem(req.scope, id);
        if (!now) d = DENY_NOT_FOUND;
        else if (now.item.projectId !== dst.id) d = await moveCore(req, deps, op, now, dst, null, { confirm: true });
      }
      if (d.ok) changed += 1; else refused.push({ itemId: id, error: d.code, reason: d.reason });
      r = null;
    }
    return ok({ changed, refused });
  }));

  R('item-duplicate', req => runOp(req, deps, 'item-duplicate', async op => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    const b = bodyOf(req);
    const got = await s.getItem(req.scope, id); if (!got) return NOT_FOUND;
    const dstId = b.projectId ?? got.item.projectId;
    if (!isId(dstId)) return bad('projectId');
    if (b.parentId != null && !isId(b.parentId)) return bad('parentId');
    const dst = dstId === got.item.projectId ? { id: dstId, role: got.role, ownerUserId: got.project.ownerUserId } : await s.getProject(req.scope, dstId);
    if (!dst) return NOT_FOUND;
    const c = can('item_duplicate', { role: dst.role }); if (!c.ok) return fail(c);
    const srcIdx = indexItems(await s.projectTree(req.scope, got.item.projectId, { withNote: true }));
    const dstIdx = dstId === got.item.projectId ? srcIdx : indexItems(await s.projectTree(req.scope, dstId));
    const parentId = has(b, 'parentId') ? b.parentId ?? null : dstId === got.item.projectId ? got.item.parentId : null;
    const pl = checkPlacement({ index: dstIdx, item: { kind: got.item.kind }, parentId, projectId: dstId, height: heightOf(srcIdx, id) });
    if (!pl.ok) return fail(pl);
    const plan = duplicatePlan(srcIdx, id, { newId: n => op.rid(`dup:${n}`, 'item'), projectId: dstId, parentId });
    if (plan.length > LIMITS.treeMax * 5) return fail({ status: 400, code: 'too_many', reason: 'too many to copy at once', max: LIMITS.treeMax * 5 });
    const siblings = parentId ? dstIdx.childrenOf(parentId) : dstIdx.rootsOf(dstId);
    const at = siblings.findIndex(x => x.id === id);
    plan[0].sortKey = at >= 0 ? sortKeyBetween(siblings[at].sortKey, siblings[at + 1]?.sortKey) : sortKeyAtEnd(siblings);
    for (const part of chunks(plan, INSERT_CHUNK)) await s.insertItems(req.scope, dstId, part);
    if (dst.ownerUserId === got.project.ownerUserId) for (const part of chunks(plan.flatMap(r => (r.labelIds || []).map(l => [r.id, l])), 1000)) await s.addLabels(req.scope, part);
    await writeEvents(req, deps, op, plan.map(r => ({ projectId: dstId, itemId: r.id, action: 'add', newValue: { title: r.title, kind: r.kind, fromItemId: r.sourceId } })));
    return ok({ items: await outMany(req, deps, plan.map(r => r.id)) });
  }));

  R('occurrence-split', req => runOp(req, deps, 'occurrence-split', async op => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    const b = bodyOf(req);
    const got = await s.getItem(req.scope, id); if (!got) return NOT_FOUND;
    const it = got.item;
    if (it.kind !== 'event' || !it.recur) return bad('itemId', 'only a repeating event');
    if (!isDate(b.occurrence)) return bad('occurrence', 'a date is needed');
    const occ = eventOccurrences(it, b.occurrence, b.occurrence).find(o => o.date === b.occurrence);
    if (!occ) return bad('occurrence', 'the event does not happen on that day');
    const p = b.patch && typeof b.patch === 'object' ? b.patch : {};
    const fields = {}; for (const k of ['startsAt', 'endsAt', 'title', 'status']) if (has(p, k)) fields[k] = p[k];
    const chk = checkItemInput(fields, { kind: 'event' }); if (!chk.ok) return fail(chk);
    const c = can(chk.value.status === 'cancelled' ? 'item_archive' : 'item_edit', { role: got.role, assignee: false }); if (!c.ok) return fail(c);
    const row = { id: op.rid(0, 'item'), parentId: it.parentId, kind: 'event', title: it.title, note: it.note, priority: it.priority, startsAt: occ.startsAt, endsAt: occ.endsAt, allDay: it.allDay, location: it.location, recur: null, recurOriginId: it.id, recurDate: b.occurrence, sortKey: it.sortKey, status: 'todo', ...chk.value };
    if (row.endsAt && Date.parse(row.endsAt) < Date.parse(row.startsAt)) return bad('endsAt', 'the end is before the start');
    await s.insertItems(req.scope, it.projectId, [row]);
    const made = await s.getOccurrence(req.scope, it.id, b.occurrence);
    if (!made) return refuseAfter(req, deps, it.id).then(fail);
    if (made.id === row.id) {
      if (it.labelIds?.length) await s.addLabels(req.scope, it.labelIds.map(l => [made.id, l]));
      await writeEvents(req, deps, op, [{ projectId: it.projectId, itemId: made.id, action: 'add', newValue: { title: made.title, kind: 'event', occurrence: b.occurrence } }]);
    } else if (Object.keys(chk.value).length) {
      const d = await patchCore(req, deps, op, { item: made, role: made.role, project: got.project }, chk.value);
      if (!d.ok) return fail(d);
    }
    return ok({ item: (await outOne(req, deps, made.id))?.item ?? null });
  }));

  R('calendar', async req => {
    const from = qv(req, 'from'); const to = qv(req, 'to');
    if (!isDate(from)) return bad('from', 'a date is needed');
    if (!isDate(to) || to < from || daysBetween(from, to) > 41) return bad('to', 'at most 42 days after from');
    const f = parseFilter(req); if (!f.ok) return fail(f);
    const r = await rangeRows(req, deps, { withNote: !!f.value.q }); if (r.err) return fail(r.err);
    const c = await itemCtx(req, deps, r.rows);
    const outs = select((await workOf(req, deps)).apply(r.rows.map(x => itemOut(x, c))), r.rows, f.value, { today: jstDate(deps.now()), weekStart: 1, archived: false });
    const cal = calendarEntries(outs, { from, to });
    return ok({ days: cal.days, undated: cal.undated.slice(0, 200) });
  });

  R('archived', async req => {
    const projects = await s.listProjects(req.scope);
    // 親と一緒にしまった下の物は、親の行だけを出す（戻すと下の木も一緒に戻る。仕様 2 の 6）
    const work = await workOf(req, deps);
    const archivedRows = (await s.listItems(req.scope, {})).filter(x => x.archivedAt && work.visible(x));
    const archivedIds = new Set(archivedRows.map(x => x.id));
    const rows = archivedRows.filter(x => !x.parentId || !archivedIds.has(x.parentId));
    const c = await itemCtx(req, deps, rows, indexItems(rows));
    const off = cursorOf(req);
    const page = fitPage(work.apply(rows.slice(off, off + EXPORT_PAGE).map(x => itemOut(x, c))));
    const shares = await s.projectShares(req.scope, projects.filter(p => p.archivedAt).map(p => p.id));
    return ok({ projects: projects.filter(p => p.archivedAt).map(p => projectOut(p, shares, req.roster, null)), items: page, nextCursor: off + page.length < rows.length ? String(off + page.length) : null });
  });

  R('comments', async req => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    if (!(await s.getItem(req.scope, id))) return NOT_FOUND;
    const off = cursorOf(req);
    const list = await s.comments(req.scope, id, { offset: off, limit: 100, newest: req.via === 'bridge' });
    return ok({ comments: list.map(x => ({ id: x.id, authorUserId: x.authorUserId, authorName: nameOf(req, x.authorUserId), via: x.via, body: x.body, mentions: x.mentions, createdAt: x.createdAt })), nextCursor: list.length === 100 ? String(off + 100) : null });
  });

  R('comment-create', req => runOp(req, deps, 'comment-create', async op => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    const got = await s.getItem(req.scope, id); if (!got) return NOT_FOUND;
    const who = { role: got.role, assignee: got.item.assigneeUserId === req.scope.userId };
    const c = can('comment_add', who); if (!c.ok) return fail(c);
    const b = bodyOf(req);
    const text = typeof b.body === 'string' ? b.body.trim() : '';
    if (!text || text.length > LIMITS.commentMax) return bad('body', 'a comment up to 10000 characters is needed');
    const audience = await audienceFor(req, deps, { id: got.item.projectId, ownerUserId: got.project.ownerUserId, isInbox: got.project.isInbox });
    const mentions = allowedMentions(b.mentions, audience, req.scope.userId);
    const cid = op.rid(0, 'comment');
    if (!(await s.insertComment(req.scope, { id: cid, itemId: id, body: text, mentions }, { asAssignee: got.role === 'view', via: viaOf(req) }))) {
      const again = (await s.comments(req.scope, id, { offset: 0, limit: 1000 })).find(x => x.id === cid);
      if (!again) return fail(await refuseAfter(req, deps, id));
    }
    await writeEvents(req, deps, op, [{ projectId: got.item.projectId, itemId: id, action: 'comment', newValue: { commentId: cid, mentions } }]);
    return ok({ comment: { id: cid, authorUserId: req.scope.userId, authorName: nameOf(req, req.scope.userId), via: req.via === 'bridge' ? 'bridge' : 'screen', body: text, mentions, createdAt: new Date(deps.now()).toISOString() } });
  }));

  R('file-create', req => runOp(req, deps, 'file-create', async op => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    const got = await s.getItem(req.scope, id); if (!got) return NOT_FOUND;
    const c = can('file_add', { role: got.role, assignee: got.item.assigneeUserId === req.scope.userId }); if (!c.ok) return fail(c);
    const b = bodyOf(req);
    const meta = checkFileMeta(b); if (!meta.ok) return fail(meta);
    const fid = op.rid(0, 'file');
    let row;
    if (b.kind === 'url') {
      if (!isHttpUrl(b.url)) return bad('url', 'an http or https address is needed');
      row = { id: fid, itemId: id, kind: 'url', name: meta.value.name, url: b.url, mime: '', size: 0, chunks: 0 };
    } else if (b.kind === 'file') {
      const fc = checkFile({ size: b.size, usedBytes: await s.usedBytes(req.scope.userId) }); if (!fc.ok) return fail(fc);
      row = { id: fid, itemId: id, kind: 'file', name: meta.value.name, mime: meta.value.mime, size: b.size, chunks: fc.chunks };
    } else return bad('kind', 'file or url');
    if (!(await s.insertFile(req.scope, row)) && !(await s.fileRow(req.scope, fid))) return fail(await refuseAfter(req, deps, id));
    await writeEvents(req, deps, op, [{ projectId: got.item.projectId, itemId: id, action: 'file_add', newValue: { fileId: fid, name: row.name, kind: row.kind } }]);
    return ok({ file: { id: fid, chunks: row.chunks } });
  }));

  R('file-chunk-put', async req => {
    const fid = pv(req, 'fileId'); if (!isId(fid)) return NOT_FOUND;
    const seq = Number(pv(req, 'seq'));
    const f = await s.fileRow(req.scope, fid);
    if (!f || f.removedAt) return NOT_FOUND;
    if (f.addedBy !== req.scope.userId) return fail(forbidden('not_yours'));
    const c = can('file_add', { role: f.role }); if (!c.ok) return fail(c);
    if (f.kind !== 'file') return bad('fileId', 'a link has no chunks');
    if (f.completeAt) return ok({ complete: true });
    const b = bodyOf(req);
    const cc = checkChunk({ size: f.size, seq, bytes: b.bytes }); if (!cc.ok) return fail(cc);
    const cb = checkChunkBody(b); if (!cb.ok) return fail(cb);
    await s.putChunk(req.scope, fid, seq, b.bytes, b.body);
    await s.completeFile(req.scope, fid);
    const after = await s.fileRow(req.scope, fid);
    if (!after) return NOT_FOUND;
    return ok({ complete: !!after.completeAt });
  });

  R('file-chunk-get', async req => {
    const fid = pv(req, 'fileId'); if (!isId(fid)) return NOT_FOUND;
    const seq = Number(pv(req, 'seq'));
    if (!Number.isInteger(seq) || seq < 0 || seq > 14) return NOT_FOUND;
    const ch = await s.fileChunk(req.scope, fid, seq);
    return ch ? ok(ch) : NOT_FOUND;
  });

  R('file-remove', req => runOp(req, deps, 'file-remove', async op => {
    const fid = pv(req, 'fileId'); if (!isId(fid)) return NOT_FOUND;
    const f = await s.fileRow(req.scope, fid);
    if (!f || f.removedAt) return NOT_FOUND;
    const c = can('file_remove', { role: f.role, mine: f.addedBy === req.scope.userId }); if (!c.ok) return fail(c);
    if (!(await s.removeFile(req.scope, fid))) return fail(forbidden('not_yours'));
    await writeEvents(req, deps, op, [{ projectId: f.projectId, itemId: f.itemId, action: 'file_off', key: fid, oldValue: { fileId: fid, name: f.name } }]);
    return ok({});
  }, qv(req, 'opId') ?? null));

  R('history', async req => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    if (!(await s.getItem(req.scope, id))) return NOT_FOUND;
    const off = cursorOf(req);
    const list = await s.history(req.scope, id, { offset: off, limit: 100 });
    return ok({ events: list.map(e => ({ id: e.id, actorUserId: e.actorUserId, actorName: nameOf(req, e.actorUserId), via: e.via, action: e.action, oldValue: e.oldValue, newValue: e.newValue, targetUserId: e.targetUserId, undoneAt: e.undoneAt, createdAt: e.createdAt })), nextCursor: list.length === 100 ? String(off + 100) : null });
  });

  R('undo-peek', async req => ok({ lastOp: lastOpOf(await s.lastOps(req.scope), { userId: req.scope.userId }) }));

  R('undo', req => runOp(req, deps, 'undo', async op => {
    const b = bodyOf(req);
    if (!isOpId(b.target)) return bad('target', 'the operation to undo is needed');
    const r = await undoCore(req, deps, op, { target: b.target, mayGrow: true });
    if (!r.ok) return fail(r);
    return ok({ items: await outMany(req, deps, r.itemIds) });
  }));

  R('labels', async req => {
    const projectId = qv(req, 'projectId');
    let rows;
    if (projectId) { if (!isId(projectId) || !(await s.getProject(req.scope, projectId))) return NOT_FOUND; rows = await s.projectTree(req.scope, projectId); } else rows = (await allRows(req, deps)).rows;
    const all = (await s.labelsOfOwners(req.scope)).filter(l => !l.archivedAt);
    const shape = l => ({ id: l.id, ownerUserId: l.ownerUserId, ownerName: nameOf(req, l.ownerUserId), name: l.name, color: l.color });
    // 付け外しの候補（編集できるプロジェクトの持ち主の集まり）も、見える物に付いているラベルだけ（仕様 4: 公開していない所でしか使っていない名前は出さない）
    const visible = (await allRows(req, deps)).rows;
    const used = new Set(visible.flatMap(i => i.labelIds || []));
    const owners = {};
    for (const l of all) if (l.writable && l.ownerUserId !== req.scope.userId && used.has(l.id)) (owners[l.ownerUserId] ||= []).push(shape(l));
    return ok({ labels: facets(rows, { labels: all, nameOf: u => req.roster.nameOf(u) ?? u }).labels, mine: all.filter(l => l.ownerUserId === req.scope.userId).map(shape), owners });
  });

  R('label-create', req => runOp(req, deps, 'label-create', async op => {
    const nc = checkNameColor(bodyOf(req), { max: LIMITS.labelMax, create: true }); if (!nc.ok) return fail(nc);
    const id = op.rid(0, 'label');
    await s.insertLabel(req.scope, { id, name: nc.value.name, color: nc.value.color ?? '' });
    const made = await s.ownLabel(req.scope, id);
    if (!made) return bad('name', 'a label with this name already exists');
    return ok({ label: { id: made.id, ownerUserId: made.ownerUserId, ownerName: nameOf(req, made.ownerUserId), name: made.name, color: made.color } });
  }));

  R('label-patch', req => runOp(req, deps, 'label-patch', async op => {
    const id = pv(req, 'labelId'); if (!isId(id)) return NOT_FOUND;
    const own = await s.ownLabel(req.scope, id);
    if (!own) return (await s.labelsOfOwners(req.scope)).some(l => l.id === id) ? fail(forbidden('owner_only')) : NOT_FOUND;
    const b = bodyOf(req);
    const nc = checkNameColor(b, { max: LIMITS.labelMax }); if (!nc.ok) return fail(nc);
    const patch = { ...nc.value };
    if (has(b, 'archived')) { if (typeof b.archived !== 'boolean') return bad('archived', 'true or false'); patch.archived = b.archived; }
    if (!Object.keys(patch).length) return bad('body', 'nothing to change');
    if (patch.name && patch.name !== own.name && await s.ownLabelByName(req.scope, patch.name)) return bad('name', 'a label with this name already exists');
    await s.patchLabel(req.scope, id, patch);
    const after = await s.ownLabel(req.scope, id);
    return ok({ label: { id: after.id, ownerUserId: after.ownerUserId, ownerName: nameOf(req, after.ownerUserId), name: after.name, color: after.color, archivedAt: after.archivedAt } });
  }));

  R('filters', async req => ok({ filters: (await s.savedFilters(req.scope.userId)).map(f => ({ id: f.id, name: f.name, filter: normalizeFilter(f.filter) })) }));

  R('filter-save', req => runOp(req, deps, 'filter-save', async op => {
    const b = bodyOf(req);
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name || name.length > 100) return bad('name', 'a name up to 100 characters is needed');
    await s.saveFilter(req.scope.userId, { id: op.rid(0, 'filter'), name, filter: normalizeFilter(b.filter) });
    const f = await s.savedFilterByName(req.scope.userId, name);
    return f ? ok({ filter: { id: f.id, name: f.name, filter: normalizeFilter(f.filter) } }) : NOT_FOUND;
  }));

  R('filter-remove', async req => {
    const id = pv(req, 'filterId'); if (!isId(id)) return NOT_FOUND;
    await s.removeFilter(req.scope.userId, id);
    return ok({});
  });

  R('reminder-set', req => runOp(req, deps, 'reminder-set', async op => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    const got = await s.getItem(req.scope, id); if (!got) return NOT_FOUND;
    const r = await reminderCore(req, deps, op, got, bodyOf(req));
    return r.ok ? ok({ reminder: r.reminder }) : fail(r);
  }));

  R('reminder-remove', async req => {
    const id = pv(req, 'reminderId'); if (!isId(id)) return NOT_FOUND;
    await s.removeReminder(req.scope, id);
    return ok({});
  });

  R('export', async req => {
    const f = parseFilter(req); if (!f.ok) return fail(f);
    const r = await rangeRows(req, deps, { withNote: true }); if (r.err) return fail(r.err);
    const c = await itemCtx(req, deps, r.rows);
    const byId = new Map(r.rows.map(x => [x.id, x]));
    const outs = (await workOf(req, deps)).apply(r.rows.map(x => itemOut(x, c, true)));
    const sorted = sortItems(select(outs, r.rows, f.value, { today: jstDate(deps.now()), weekStart: 1, archived: false }), SORTS.includes(qv(req, 'sort')) ? qv(req, 'sort') : 'manual', qv(req, 'dir') === 'desc' ? 'desc' : 'asc');
    const off = cursorOf(req);
    const page = fitPage(sorted.slice(off, off + EXPORT_PAGE).map(o => ({ ...o, note: byId.get(o.id)?.note ?? '' })));
    const projects = r.project ? [r.project] : (r.projects || []).filter(p => !p.archivedAt && !p.isTemplate);
    const labels = facets(outs, { labels: (await s.labelsOfOwners(req.scope)).filter(l => !l.archivedAt), nameOf: u => req.roster.nameOf(u) ?? u }).labels;
    const people = uniq(page.map(i => i.assigneeUserId).filter(Boolean)).map(u => ({ userId: u, name: nameOf(req, u) }));
    return ok({ items: page, nextCursor: off + page.length < sorted.length ? String(off + page.length) : null, projects: projects.map(p => ({ id: p.id, name: p.name })), labels, people });
  });

  R('handoff-preview', async req => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    const got = await s.getItem(req.scope, id); if (!got) return NOT_FOUND;
    const c = can('handoff_ai', { role: got.role }); if (!c.ok) return fail(c);
    if (got.item.kind !== 'task') return bad('itemId', 'only a task can be handed to an agent');
    const info = await companyInfo(req, deps);
    return ok({ company: info.company, agents: info.agents, copies: handoffCopies(got.item) });
  });

  R('handoff', req => runOp(req, deps, 'handoff', async op => {
    const id = pv(req, 'itemId'); if (!isId(id)) return NOT_FOUND;
    const b = bodyOf(req);
    const got = await s.getItem(req.scope, id); if (!got) return NOT_FOUND;
    const c = can('handoff_ai', { role: got.role }); if (!c.ok) return fail(c);
    if (got.item.kind !== 'task') return bad('itemId', 'only a task can be handed to an agent');
    if (b.confirm !== true) {
      const info = await companyInfo(req, deps);
      return fail({ status: 409, code: 'needs_confirm', reason: 'the company members will see the copied parts', gained: [], what: handoffCopies(got.item), company: info.company });
    }
    const r = await handoffCore(req, deps, op, got, { agentId: b.agentId });
    if (!r.ok) return fail(r);
    if (r.already) return ok({ handoff: r.handoff });
    const out = await outOne(req, deps, id);
    return ok({ handoff: out?.item.handoff ?? { ...r.handoff, issueLinkable: true } });
  }));

  R('handoff-seen', req => runOp(req, deps, 'handoff-seen', async op => {
    const hid = pv(req, 'handoffId'); if (!isId(hid)) return NOT_FOUND;
    const h = await s.handoffRow(req.scope, hid); if (!h) return NOT_FOUND;
    const got = await s.getItem(req.scope, h.itemId); if (!got) return NOT_FOUND;
    const who = { role: got.role, assignee: got.item.assigneeUserId === req.scope.userId };
    const c = can('item_status', who); if (!c.ok) return fail(c);
    await s.setHandoff(req.scope, hid, { seen: true }, { asAssignee: got.role === 'view' });
    if (bodyOf(req).complete === true && got.item.status !== 'done') {
      const d = await patchCore(req, deps, op, got, { status: 'done' });
      if (!d.ok) return fail(d);
    }
    return ok({ item: (await outOne(req, deps, h.itemId))?.item ?? null });
  }));
}
