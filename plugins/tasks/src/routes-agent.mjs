// 秘書の口（auth agent・path /v1/talk/:issueId/...）。口の約束は開発元の記録 docs/design/2026-12-18-tasks-api.md の 2.2。
// 入口は 1 つ: どの口も最初に talkScope を通る（話の課題とコメントを本体から読み、lib/secretary.mjs の talkGate に掛ける）。
//   外れたら 403 talk_refused で理由のほかは返さない。通った時だけ、頼んだ人の userId を scopeOf に渡し、その scope でだけ読む・書く。
// 出口も 1 つ: どの口の答えも reply を通る（talkSanitize で、会話を読める全員に見える物だけを残し、ほかは件数にする）。
//   reply を通らない 200 は、registerTalkRoutes の囲いが 500 にする（口ごとに答えを手で組み立てて漏らす道を残さない）。
// 書く中身は人の口と同じ core.mjs の関数（patchCore・moveCore・insertTreeCore・reminderCore・shareSetCore・shareEndCore・handoffCore・undoCore）。
// ここが持つのは、頼んだ人の決め方（課題から）・言葉での当て方（候補）・確かめの開き方と返事の確かめ・答えの形だけ。
// 秘書が本文に書く人の名前・userId は、頼んだ人を決めるのに使わない（担当に付ける相手・公開の相手を名簿から引くのにだけ使う）。
import { talkGate, talkMayGrowAudience, talkLens, talkSanitize, findItems, resolveItem, resolveProject } from './lib/secretary.mjs';
import { audienceOf, can, moveCheck, shareCheck, isUserId, DENY_NOT_FOUND } from './lib/guard.mjs';
import { ok, fail, NOT_FOUND } from './lib/reply.mjs';
import { isOpId, idFromHash, inboxSeed } from './lib/keys.mjs';
import { isId, LIMITS, OPEN_STATUSES, isCancelled, stateFields } from './lib/shape.mjs';
import { indexItems, progressOfItem, progressOfProject, sortKeyAtEnd } from './lib/tree.mjs';
import { normalizeFilter, applyFilter, dayOf, todayGroups, fold, aiWaiting } from './lib/filter.mjs';
import { workView } from './work.mjs';
import { readDue } from './lib/deadline.mjs';
import { jstDate, addDays, toMs, DAY } from './lib/dates.mjs';
import { parseFixedNotices } from './lib/notices.mjs';
import {
  RETAKE_MS, EDIT_KEYS, makeOp, treeIndex, patchCore, moveCore, insertTreeCore, reminderCore, shareSetCore, shareEndCore,
  handoffCore, handoffCopies, undoCore,
} from './core.mjs';

export { handoffCopies };
const VIA = 'secretary';
const TALK_LIST_MAX = 20; // 1 回の答えに題つきで並べる数（秘書の返事は短い。残りは件数だけ）
const STALE_DAYS = 7;

export const rc = r => (typeof r === 'number' ? r : Number(r?.rowCount ?? 0));
const refuse = reason => fail({ status: 403, code: 'talk_refused', reason });
const bad = (field, reason) => fail({ status: 400, code: 'bad_input', field, reason });
const forbid = reason => fail({ status: 403, code: 'forbidden', reason });
const str = v => (typeof v === 'string' ? v : '');
const body = input => (input?.body && typeof input.body === 'object' ? input.body : {});

// 本体の課題を、判定に使う形にする（本体の版で欄の名前が違っても、ここだけを直す）
export const issueShape = i => (i ? {
  id: i.id, title: i.title, status: i.status, parentId: i.parentId ?? null, assigneeAgentId: i.assigneeAgentId ?? null,
  originKind: i.originKind ?? null, createdByUserId: i.createdByUserId ?? null, createdByAgentId: i.createdByAgentId ?? null,
  conversationAgentId: i.conversationAgentId ?? null, companyId: i.companyId ?? null, description: i.description ?? '', identifier: i.identifier ?? null,
  createdAt: i.createdAt == null ? null : i.createdAt instanceof Date ? i.createdAt.toISOString() : String(i.createdAt),
} : null);
const commentShape = c => ({ authorUserId: c?.authorUserId ?? null, createdAt: c?.createdAt ? new Date(c.createdAt).toISOString() : '' });

// その会話の課題を読める人（会社の member の人）。読めない時は null（共有の場として閉じる側に倒す）
export async function membersOf(deps, companyId) {
  try {
    const list = await deps.ctx.access.members.list({ companyId });
    return (list || []).filter(m => m && m.principalType === 'user' && m.status !== 'removed' && m.status !== 'suspended' && isUserId(m.principalId))
      .map(m => ({ userId: m.principalId, name: m.user?.name || m.name || null }));
  } catch { return null; }
}

// ── 入口: 全部の秘書の口がここを通る（仕様 2 の 36 の 6 つの条件は talkGate に 1 つで閉じている）
// 返す物: { deny } か { t: { userId, source, scope, issue, comments, companyId, cfg, roster, actor, members } }
export async function talkScope({ input, cfg, roster }, deps) {
  const issueId = str(input?.params?.issueId);
  const companyId = str(input?.companyId);
  if (!issueId || !companyId) return { deny: refuse('no_issue') };
  const ctx = deps.ctx;
  let issue = null; let comments = [];
  try { issue = issueShape(await ctx.issues.get(issueId, companyId)); } catch { issue = null; }
  // 課題が別の会社の物なら、無い物として扱う（本体も会社を確かめるが、ここでも重ねる）
  if (issue && issue.companyId && issue.companyId !== companyId) issue = null;
  if (issue) { try { comments = (await ctx.issues.listComments(issueId, companyId)).map(commentShape); } catch { return { deny: refuse('comments_unreadable') }; } }
  const gate = talkGate({
    actor: input?.actor, issue, comments,
    ctx: { secretaryAgentId: cfg?.secretaryAgentId, companyId, roster, briefTitle: cfg?.briefTitle, systemTitlePrefixes: cfg?.systemTitlePrefixes },
  });
  if (!gate.ok) return { deny: refuse(gate.reason) };
  const scope = deps.scopeOf(gate.userId, roster);
  const members = await membersOf(deps, companyId);
  return { t: { userId: gate.userId, source: gate.source, scope, issue, comments, companyId, cfg: cfg || {}, roster, actor: input.actor, members } };
}
// core.mjs に渡す「だれが・どこから」
const asReq = t => ({ scope: t.scope, roster: t.roster, input: { companyId: t.companyId }, cfg: t.cfg, via: VIA });

// ── 読む: 頼んだ人に見える物（scope を通した store の文だけ）
// store の一覧は、しまったプロジェクト・ひな形とその下の物も返す。ひな形はいつも外す。
// しまったプロジェクトとその下の物は、物 1 つずつのしまった物と同じ扱いで、archived の時（戻す・書いた後の答え）だけ使う
// （0.2.0 の実物の確かめ: 外していなかったので、しまったプロジェクトの物が見張りの「提案待ち」に並んだ）
export async function loadView(deps, scope, roster, { archived = false, companyId } = {}) {
  const { store } = deps;
  const usable = ((await store.listProjects(scope, { archived: false, templates: false })) || []).filter(p => !p.isTemplate);
  const projects = archived ? usable : usable.filter(p => !p.archivedAt);
  const shares = projects.length ? ((await store.projectShares(scope, projects.map(p => p.id))) || []) : [];
  const inView = new Set(projects.map(p => p.id));
  const all = ((await store.listItems(scope, {})) || []).filter(i => inView.has(i.projectId));
  const linked = workView(await store.workLinks(scope.userId), companyId, roster.companyOwner(companyId) === scope.userId);
  const visible = all.filter(i => (archived || !i.archivedAt) && linked.visible(i));
  const handoffs = [];
  for (let start = 0; start < visible.length; start += LIMITS.projectItemsChecked) {
    const ids = visible.slice(start, start + LIMITS.projectItemsChecked).map(i => i.id);
    handoffs.push(...await store.handoffs(scope, ids));
  }
  const active = new Map(handoffs.filter(h => h.state === 'claimed' || h.state === 'open').map(h => [h.itemId, h]));
  const items = visible.map(i => {
    const h = active.get(i.id);
    return linked.decorate(h ? { ...i, handoff: { ...h, mine: h.byUserId === scope.userId && h.companyId === companyId } } : i);
  });
  const byProject = new Map(projects.map(p => [p.id, p]));
  const index = indexItems(items);
  return {
    projects, shares, items, index, byProject, handoffs: handoffs.filter(h => h.companyId === companyId),
    roleOf: projectId => { const p = byProject.get(projectId); return p ? scope.role(p, shares) : null; },
    audience: projectId => { const p = byProject.get(projectId); return p ? audienceOf(p, shares, roster) : []; },
  };
}

// 1 件を役つきで（見えなければ null）。AI の手伝いの口（assist.mjs）も使う
export async function getItemCtx(deps, scope, itemId) {
  if (!isId(itemId)) return null;
  const g = await deps.store.getItem(scope, itemId);
  if (!g) return null;
  const item = g.item ?? g;
  return item?.id ? { item, role: g.role ?? item.role ?? null, project: g.project ?? null } : null;
}

// ── 会話に書いてよい物の判定（共有の場では、会話を読める全員に見えるプロジェクトの物だけ）
const lensOf = (t, audience) => talkLens({ requesterId: t.userId, memberIds: t.members ? t.members.map(m => m.userId) : null, sharedTalk: t.cfg.sharedTalk === true, audienceOf: pid => audience(pid).map(a => a.userId) });
const alsoReadByOf = (t, lens) => lens.others.map(id => t.roster.nameOf(id) || t.members?.find(m => m.userId === id)?.name || id);

// ── 出口: 答えは全部ここを通る（書いた後の今の公開で判定し直す）
const EXITED = new WeakSet();
async function reply(deps, t, res) {
  if (!res || res.status !== 200) return res;
  const projects = ((await deps.store.listProjects(t.scope)) || []);
  const shares = projects.length ? ((await deps.store.projectShares(t.scope, projects.map(p => p.id))) || []) : [];
  const byId = new Map(projects.map(p => [p.id, p]));
  const lens = lensOf(t, pid => (byId.has(pid) ? audienceOf(byId.get(pid), shares, t.roster) : []));
  const clean = talkSanitize(res.body, lens.projectOk);
  const out = { ...clean, sharedTalk: lens.shared, alsoReadBy: alsoReadByOf(t, lens) };
  EXITED.add(out);
  return { status: 200, body: out };
}

// 会話に返す 1 件（メモは返さない。題・状態・期日・完了率だけ）。projectId を持つので、出口がプロジェクトで判定できる
export function talkItem(i, view, roster) {
  const p = view.byProject.get(i.projectId);
  const prog = i.kind === 'task' ? progressOfItem(view.index, i.id) : null;
  return {
    id: i.id, kind: i.kind, title: i.title, ...stateFields(i),
    dueDate: i.dueDate ?? null, dueTime: i.dueTime ?? null, startsAt: i.startsAt ?? null, endsAt: i.endsAt ?? null, allDay: !!i.allDay,
    projectId: i.projectId, projectName: p?.name ?? null, parentId: i.parentId ?? null,
    assigneeName: i.assigneeUserId ? (roster.nameOf(i.assigneeUserId) || i.assigneeUserId) : null,
    archived: !!i.archivedAt || !!p?.archivedAt, updatedAt: i.updatedAt ?? null,
    progress: prog && prog.bar ? { done: prog.done, total: prog.total, percent: prog.percent } : null,
  };
}
// プロジェクトの答えの形（projectId を持たせ、出口がプロジェクトで判定する）
const projRef = (p, extra = {}) => ({ id: p.id, projectId: p.id, name: p.name, ...extra });

// 並べる物（共有の場では、先に全員に見える物だけにしてから数えて切る）
function answerItems(t, view, rawItems, extra = {}) {
  const lens = lensOf(t, view.audience);
  const visible = (rawItems || []).filter(i => lens.projectOk(i.projectId));
  const shown = visible.slice(0, TALK_LIST_MAX).map(i => talkItem(i, view, t.roster));
  return { items: shown, more: Math.max(0, visible.length - shown.length), hiddenCount: (rawItems || []).length - visible.length, ...extra };
}

// ── 1 回の操作（opId の鍵）。同じ opId の 2 回目は前の答え（今の公開で出口を通し直す）、書き途中なら 409
export async function runOp(deps, t, opId, kind, fn) {
  if (!isOpId(opId)) return bad('opId', 'an opId is needed');
  const { store } = deps;
  if (!rc(await store.claimOp(t.userId, opId, kind, VIA, null))) {
    const prev = await store.getOp(t.userId, opId);
    if (prev?.state === 'finished' && prev.result && typeof prev.result === 'object') {
      const r = prev.result.answer && typeof prev.result.answer === 'object' ? prev.result.answer : { status: prev.result.status ?? 200, body: prev.result.body ?? {} };
      return reply(deps, t, r);
    }
    // 書き途中のまま止まった操作は、少し待った送り直しが引き取る（人の口と同じ決まり）
    if (typeof store.retakeOp !== 'function' || !rc(await store.retakeOp(t.userId, opId, new Date(deps.now() - RETAKE_MS).toISOString()))) return fail({ status: 409, code: 'op_in_progress', reason: 'the same operation is still being written' });
  }
  const op = makeOp(asReq(t), deps, opId);
  const res = await reply(deps, t, await fn(op));
  await store.finishOp(t.userId, opId, { status: res.status, body: res.body });
  return res;
}

// ── 対象を決める: { itemId } か { q } か { filter }（候補が 2 つ以上なら変えずに返す）
function resolveTarget(target, view, { archived = false } = {}) {
  const pool = view.items.filter(i => (archived ? true : !i.archivedAt));
  if (target && isId(target.itemId)) { const i = view.index.get(target.itemId); return i ? { kind: 'one', items: [i] } : { kind: 'none' }; }
  if (target && typeof target.q === 'string' && fold(target.q)) {
    const r = resolveItem(target.q, pool, { includeArchived: archived });
    // 言葉を含むだけの当たり（題の頭でも同じ題でもない）1 つには決めず、候補として聞く（別の物を変えない）
    if (r.kind === 'one' && !strongHit(target.q, r.item.title)) return { kind: 'many', candidates: [r.item] };
    return r.kind === 'one' ? { kind: 'one', items: [r.item] } : r.kind === 'many' ? { kind: 'many', candidates: r.candidates } : { kind: 'none' };
  }
  if (target && target.filter && typeof target.filter === 'object') {
    const f = normalizeFilter(target.filter);
    if (!Object.keys(f).length) return { kind: 'bad' };
    const hit = applyFilter(pool, f, { today: target.today, archived: false });
    return { kind: hit.length ? 'set' : 'none', items: hit.slice(0, LIMITS.bulkMax), over: Math.max(0, hit.length - LIMITS.bulkMax) };
  }
  return { kind: 'bad' };
}
// 書けるプロジェクトを名前か id で決める
function resolveWritableProject(q, view) {
  const pool = view.projects.filter(p => !p.archivedAt && !p.isTemplate && ['owner', 'edit'].includes(view.roleOf(p.id)));
  if (isId(q)) { const p = pool.find(x => x.id === q); if (p) return { kind: 'one', project: p }; }
  const r = resolveProject(String(q ?? ''), pool);
  if (r.kind === 'one' && !strongHit(q, r.project.name)) return { kind: 'many', candidates: [r.project] };
  return r;
}
// 見えるプロジェクトを名前か id で決める。lens を渡すと、会話を読める全員に見える物だけから探す
// （見えない物の名前に、無い名前と違う答えを返すと、在ることと件数が会話に漏れる）
function resolveVisibleProject(q, view, lens = null) {
  const pool = view.projects.filter(p => !p.archivedAt && (!lens || lens.projectOk(p.id)));
  if (isId(q) && pool.some(p => p.id === q)) return { kind: 'one', project: pool.find(p => p.id === q) };
  return resolveProject(str(q), pool);
}
// 同じ題か、題の頭が同じか（書く操作で 1 つに決めてよい当たり）
const strongHit = (q, title) => { const a = fold(q); const b = fold(title); return !!a && (a === b || b.startsWith(a)); };
// 名簿の人を名前か id で決める
export function resolvePerson(q, roster) {
  if (q == null) return { kind: 'one', userId: null };
  if (roster.has(q)) return { kind: 'one', userId: q };
  const want = fold(q).replace(/\s*(さん|様|さま|くん|ちゃん)$/u, '');
  const hit = roster.list().filter(p => fold(p.name) === want || fold(p.name).replace(/\s/g, '') === want.replace(/\s/g, ''));
  if (hit.length === 1) return { kind: 'one', userId: hit[0].userId };
  if (hit.length > 1) return { kind: 'many', candidates: hit.map(p => ({ userId: p.userId, name: p.name })) };
  return { kind: 'none' };
}

// ── talk-context
// 決まった時刻のお知らせの一覧（読むだけ）。この会社の設定だけ・この会社の持ち主の話にだけ返す（ほかの会社・持ち主でない人・共有の場には返さない）
// 変える・足すのは plugin の設定（fixedNotices）で行う（持ち主か管理者）。ここからは変えられない
async function noticesOf(deps, t) {
  const owner = t.roster?.companyOwner?.(t.companyId) ?? null;
  if (!owner || owner !== t.userId || t.cfg.sharedTalk === true) return null;
  const parsed = parseFixedNotices(t.cfg, t.companyId);
  if (!parsed.ok) return { valid: false, reason: parsed.reason, notices: [] };
  let fires = [];
  try { fires = (await deps.store.recentNoticeFires?.(t.companyId, t.userId, 100)) || []; } catch { fires = null; }
  return {
    valid: true,
    firesReadable: fires !== null,
    notices: parsed.notices.map(n => {
      const last = (fires || []).find(f => f.noticeId === n.id) || null;
      return { id: n.id, at: n.at, dayOffset: n.dayOffset, topic: n.topic, last: last ? { targetDay: last.targetDay, slotDay: last.slotDay, state: last.state, writtenAt: last.writtenAt } : null };
    }),
  };
}
async function context(req, deps) {
  const s = await talkScope(req, deps); if (s.deny) return s.deny;
  const { t } = s;
  const view = await loadView(deps, t.scope, t.roster, { companyId: t.companyId });
  const now = deps.now();
  const own = new Set(view.projects.filter(p => p.ownerUserId === t.userId).map(p => p.id));
  const tg = todayGroups(view.items, { now, userId: t.userId, ownProjectIds: own });
  const lens = lensOf(t, view.audience);
  const live = view.projects.filter(p => !p.archivedAt);
  const projects = live.filter(p => lens.projectOk(p.id)).map(p => projRef(p, { role: view.roleOf(p.id), isInbox: !!p.isInbox }));
  const fixedNotices = await noticesOf(deps, t);
  return reply(deps, t, ok({
    requester: { userId: t.userId, name: t.roster.nameOf(t.userId) || t.userId }, source: t.source,
    mayGrowAudience: talkMayGrowAudience(t.cfg),
    projects, hiddenProjects: live.length - projects.length,
    today: { due: tg.due.length, events: tg.events.length, doing: tg.doing.length },
    ...(fixedNotices ? { fixedNotices } : {}),
  }));
}

// ── talk-query（問い合わせ。変えない）
async function query(req, deps) {
  const s = await talkScope(req, deps); if (s.deny) return s.deny;
  const { t } = s; const b = body(req.input);
  // しまった物を探す時だけ、しまった物（しまったプロジェクトの下の物も）を読む
  const view = await loadView(deps, t.scope, t.roster, { companyId: t.companyId, archived: str(b.kind) === 'find' && b.archived === true });
  const now = deps.now(); const today = jstDate(now);
  const live = view.items.filter(i => !i.archivedAt && !isCancelled(i));
  const own = new Set(view.projects.filter(p => p.ownerUserId === t.userId).map(p => p.id));
  const say = x => reply(deps, t, ok(x));
  const lens = lensOf(t, view.audience);
  const kind = str(b.kind);
  if (kind === 'find') {
    const hits = findItems(str(b.q), view.items, { limit: TALK_LIST_MAX, includeArchived: b.archived === true }).map(h => h.item);
    return say(answerItems(t, view, hits, { candidates: hits.length > 1 }));
  }
  if (kind === 'today') {
    const g = todayGroups(view.items, { now, userId: t.userId, ownProjectIds: own });
    const list = [...g.events.map(e => e.item), ...g.due, ...g.doing, ...g.mine];
    return say(answerItems(t, view, [...new Map(list.map(i => [i.id, i])).values()]));
  }
  if (kind === 'range') {
    const from = str(b.from) || today; const to = str(b.to) || addDays(from, 6);
    return say(answerItems(t, view, live.filter(i => { const d = dayOf(i); return d && d >= from && d <= to; }), { from, to }));
  }
  if (kind === 'overdue') return say(answerItems(t, view, live.filter(i => !aiWaiting(i) && i.kind === 'task' && OPEN_STATUSES.includes(i.status) && i.dueDate && i.dueDate < today)));
  if (kind === 'open') {
    // 未完了の件数。子のタスクも 1 件ずつ数える（画面のタスクの一覧と同じ数）。progress の openChildren はすぐ下の子だけなので、件数の答えに使わない
    let list = live.filter(i => i.kind === 'task' && OPEN_STATUSES.includes(i.status) && !view.byProject.get(i.projectId)?.isTemplate);
    if (b.project != null) {
      const r = resolveVisibleProject(b.project, view, lens);
      if (r.kind === 'many') return say({ candidates: r.candidates.map(p => projRef(p)) });
      if (r.kind !== 'one') return NOT_FOUND;
      list = list.filter(i => i.projectId === r.project.id);
    }
    const seen = list.filter(i => lens.projectOk(i.projectId));
    const byProject = view.projects.map(p => projRef(p, { open: seen.filter(i => i.projectId === p.id).length })).filter(p => p.open);
    return say({ ...answerItems(t, view, list), openTotal: seen.length, byProject });
  }
  if (kind === 'stalled') {
    const before = now - STALE_DAYS * DAY;
    return say(answerItems(t, view, live.filter(i => !aiWaiting(i) && i.kind === 'task' && i.status === 'doing' && (toMs(i.updatedAt) ?? Infinity) < before)));
  }
  if (kind === 'progress') {
    // プロジェクトかタスクの完了率（主は すぐ下の子の数字）。プロジェクトの名前と完了率も、出口がプロジェクトで判定する
    if (b.project != null) {
      const r = resolveVisibleProject(b.project, view, lens);
      if (r.kind === 'many') return say({ candidates: r.candidates.map(p => projRef(p)) });
      if (r.kind !== 'one') return NOT_FOUND;
      const pid = r.project.id;
      const late = live.filter(i => i.projectId === pid && i.kind === 'task' && OPEN_STATUSES.includes(i.status) && i.dueDate && i.dueDate < today);
      const stalled = live.filter(i => i.projectId === pid && i.kind === 'task' && i.status === 'doing' && (toMs(i.updatedAt) ?? Infinity) < now - STALE_DAYS * DAY);
      return say({ project: projRef(r.project, { progress: progressOfProject(view.index, pid) }), ...answerItems(t, view, [...late, ...stalled]) });
    }
    const r = resolveTarget({ q: b.q, itemId: b.itemId }, view);
    if (r.kind === 'many') return say(answerItems(t, view, r.candidates, { candidates: true }));
    if (r.kind !== 'one') return NOT_FOUND;
    const it = r.items[0];
    const a = answerItems(t, view, [it, ...view.index.childrenOf(it.id)]);
    return say({ ...a, progress: a.items.some(x => x.id === it.id) ? { projectId: it.projectId, ...progressOfItem(view.index, it.id) } : null });
  }
  return bad('kind', 'kind must be find, today, range, open, progress, overdue or stalled');
}

// ── talk-add（登録・まとめて登録）。中身は人の木の登録と同じ insertTreeCore
// 言葉の期日（dueText）・名前の担当（assignee）は、ここで先に直してから core に渡す
function talkNodes(nodes, t, now) {
  const out = []; let ask = null; let err = null;
  const walk = list => (Array.isArray(list) ? list : []).map(n => {
    if (!n || typeof n !== 'object') return n;
    const x = { ...n };
    delete x.labels; delete x.labelIds; delete x.assignee; delete x.dueText;
    if (x.kind !== 'event') delete x.kind;
    if (n.kind === 'event') x.kind = 'event';
    if (typeof n.dueText === 'string' && n.kind !== 'event' && x.dueDate == null) { const d = readDue(n.dueText, now); if (d) { x.dueDate = d.dueDate; x.dueTime = d.dueTime; } }
    if (n.assignee != null) {
      const who = resolvePerson(n.assignee, t.roster);
      if (who.kind === 'many') ask = ask || who.candidates;
      else if (who.kind !== 'one') err = err || { status: 400, code: 'unknown_person', reason: 'not on the roster' };
      else x.assigneeUserId = who.userId;
    }
    if (Array.isArray(n.children)) x.children = walk(n.children);
    return x;
  });
  out.push(...walk(nodes));
  return { nodes: out, ask, err };
}
async function addTalk(deps, t, b) {
  if (!isOpId(b.opId)) return bad('opId', 'an opId is needed');
  const view = await loadView(deps, t.scope, t.roster, { companyId: t.companyId });
  // 置き場: 言われたプロジェクト（書ける物だけ）・無ければ受け皿
  let project = null;
  if (b.project != null && str(b.project).trim()) {
    const r = resolveWritableProject(b.project, view);
    if (r.kind === 'many') return reply(deps, t, ok({ candidates: r.candidates.map(p => projRef(p)), changed: 0 }));
    if (r.kind !== 'one') return NOT_FOUND;
    project = await deps.store.getProject(t.scope, r.project.id);
  } else {
    project = await deps.store.getInbox(t.scope);
    if (!project) { await deps.store.ensureInbox(t.userId, idFromHash(deps.hash(inboxSeed(t.userId)))); project = await deps.store.getInbox(t.scope); }
  }
  if (!project) return NOT_FOUND;
  const n = talkNodes(b.nodes, t, deps.now());
  if (n.ask) return reply(deps, t, ok({ candidates: n.ask, field: 'assignee', changed: 0 }));
  if (n.err) return fail(n.err);
  const lens = lensOf(t, view.audience);
  return runOp(deps, t, b.opId, 'talk-add', async op => {
    const r = await insertTreeCore(asReq(t), deps, op, project, b.parentId ?? null, n.nodes, { suggest: false });
    if (!r.ok) return fail(r);
    const after = await loadView(deps, t.scope, t.roster, { companyId: t.companyId });
    const made = r.ids.map(id => after.index.get(id)).filter(Boolean);
    const a = answerItems(t, after, made);
    // 返事の 1 行目の材料: 共有の場では題を繰り返さない
    return ok({ ...a, changed: made.length, project: project.isInbox ? null : projRef(project), inbox: !!project.isInbox, line: lens.shared ? 'added_hidden' : 'added' });
  });
}
async function add(req, deps) {
  const s = await talkScope(req, deps); if (s.deny) return s.deny;
  return addTalk(deps, s.t, body(req.input));
}

// ── 変える操作の中身（確かめの後にも同じ関数を通す）。1 件ずつ、人の口と同じ core を通す
// 返す物: { changed, refused: [{ itemId, error, reason }], ids }
async function applyChange(deps, t, op, { action, itemIds, patch, projectId }) {
  const req = asReq(t); const s = deps.store; const now = deps.now();
  const refused = []; const touched = [];
  const no = (itemId, d) => refused.push({ itemId, error: d.code || d.body?.error, reason: d.reason || d.body?.reason || '', ...(d.ask ? { ask: d.ask, userId: d.userId } : {}) });
  let dst = null;
  if (action === 'move') { dst = isId(projectId) ? await s.getProject(t.scope, projectId) : null; if (!dst) { for (const id of itemIds || []) no(id, DENY_NOT_FOUND); return { changed: 0, refused, ids: [] }; } }
  for (const itemId of itemIds || []) {
    const got = isId(itemId) ? await s.getItem(t.scope, itemId) : null;
    if (!got) { no(itemId, DENY_NOT_FOUND); continue; }
    const it = got.item;
    let r = null;
    if (action === 'edit') {
      const p = Object.fromEntries(Object.entries(patch || {}).filter(([k]) => EDIT_KEYS.includes(k) && k !== 'sortKey'));
      if (typeof patch?.dueText === 'string') {
        if (it.kind !== 'task') { no(it.id, { code: 'bad_input', reason: 'due_unreadable' }); continue; }
        const d = readDue(patch.dueText, now); if (!d) { no(it.id, { code: 'bad_input', reason: 'due_unreadable' }); continue; }
        p.dueDate = d.dueDate; p.dueTime = d.dueTime;
      }
      if (!Object.keys(p).length) continue;
      r = await patchCore(req, deps, op, got, p);
    } else if (action === 'status') r = await patchCore(req, deps, op, got, { status: patch?.status });
    else if (action === 'assign') {
      const who = resolvePerson(patch?.assignee ?? patch?.assigneeUserId ?? null, t.roster);
      if (who.kind !== 'one') { no(it.id, { code: 'unknown_person', reason: 'not on the roster' }); continue; }
      r = await patchCore(req, deps, op, got, { assigneeUserId: who.userId });
    } else if (action === 'labels') {
      const add = Array.isArray(patch?.add) ? patch.add.filter(isId) : []; const remove = Array.isArray(patch?.remove) ? patch.remove.filter(isId) : [];
      if (!add.length && !remove.length) continue;
      r = await patchCore(req, deps, op, got, { labelIds: [...new Set([...(it.labelIds || []), ...add])].filter(l => !remove.includes(l)) });
    } else if (action === 'archive' || action === 'restore') r = await patchCore(req, deps, op, got, { archived: action === 'archive' });
    else if (action === 'reparent') {
      const parentId = patch?.parentId ?? null;
      if ((it.parentId ?? null) === parentId) continue;
      const idx = await treeIndex(req, deps, it.projectId);
      r = await patchCore(req, deps, op, got, { parentId, sortKey: sortKeyAtEnd(parentId ? idx.childrenOf(parentId) : idx.rootsOf(it.projectId)) });
    } else if (action === 'move') {
      if (it.projectId === dst.id) continue;
      r = await moveCore(req, deps, op, got, dst, null, { confirm: true });
    } else if (action === 'remind') r = await reminderCore(req, deps, op, got, { remindAt: patch?.remindAt ?? null, minutesBefore: patch?.minutesBefore ?? null });
    else { no(it.id, { code: 'forbidden', reason: 'unknown_action' }); continue; }
    if (!r.ok) no(it.id, r);
    else if (r.changed !== false) touched.push(it.id);
  }
  return { changed: touched.length, refused, ids: touched };
}
async function changeAnswer(deps, t, res) {
  const after = await loadView(deps, t.scope, t.roster, { companyId: t.companyId, archived: true });
  const a = answerItems(t, after, res.ids.map(id => after.index.get(id)).filter(Boolean));
  return ok({ changed: res.changed, refused: res.refused, items: a.items, hiddenCount: a.hiddenCount });
}

// 確かめ待ちの行を作る（見える人が増える操作・まとめて変える操作）。同じ課題・同じ頼んだ人・24 時間。
// 開いた時刻と run を残す: 頼んだ人がその後に返事を書いた回の yes だけを受ける（talk-confirm）
async function openConfirm(deps, t, op, kind, payload, summary) {
  const id = op.rid(0, 'confirm');
  const expiresAt = new Date(deps.now() + LIMITS.confirmTtlMs).toISOString();
  await deps.store.openConfirm(t.userId, { id, issueId: t.issue.id, kind, payload: { ...payload, openedAt: new Date(deps.now()).toISOString(), openedRunId: t.actor?.runId ?? null }, expiresAt });
  return ok({ confirmId: id, summary, changed: 0 });
}
const gainedNames = (ids, roster) => ids.map(u => ({ userId: u, name: roster.nameOf(u) || u }));

// ── talk-change
async function change(req, deps) {
  const s = await talkScope(req, deps); if (s.deny) return s.deny;
  const { t } = s; const b = body(req.input);
  if (!isOpId(b.opId)) return bad('opId', 'an opId is needed');
  const action = str(b.action); const patch = b.patch && typeof b.patch === 'object' ? { ...b.patch } : {};
  const ACTIONS = ['edit', 'status', 'assign', 'labels', 'move', 'reparent', 'archive', 'restore', 'remind', 'share', 'unshare'];
  if (!ACTIONS.includes(action)) return bad('action', 'unknown action');
  const view = await loadView(deps, t.scope, t.roster, { companyId: t.companyId, archived: action === 'restore' });
  // 公開の相手（プロジェクトが対象）
  if (action === 'share' || action === 'unshare') {
    const r = resolveVisibleProject(b.target?.project ?? b.target?.projectId ?? patch.project, view);
    if (r.kind === 'many') return reply(deps, t, ok({ candidates: r.candidates.map(p => projRef(p)), changed: 0 }));
    if (r.kind !== 'one') return NOT_FOUND;
    const who = resolvePerson(patch.person ?? patch.userId ?? null, t.roster);
    if (who.kind === 'many') return reply(deps, t, ok({ candidates: who.candidates, field: 'person', changed: 0 }));
    if (who.kind !== 'one' || !who.userId) return fail({ status: 400, code: 'unknown_person', reason: 'not on the roster' });
    const p = await deps.store.getProject(t.scope, r.project.id); if (!p) return NOT_FOUND;
    if (action === 'unshare') {
      return runOp(deps, t, b.opId, 'talk-unshare', async op => {
        if (!view.audience(p.id).some(a => a.userId === who.userId && a.role !== 'owner')) return NOT_FOUND;
        const e = await shareEndCore(asReq(t), deps, op, p, who.userId);
        return e.ok ? ok({ changed: 1, unassigned: e.unassigned }) : fail(e);
      });
    }
    if (!talkMayGrowAudience(t.cfg)) return forbid('not_yet_on_this_company');
    const role = patch.role || 'view';
    const c = shareCheck({ role: p.role, project: p, audience: view.audience(p.id), targetUserId: who.userId, shareRole: role, roster: t.roster });
    if (!c.ok) return fail(c);
    const count = view.items.filter(i => i.projectId === p.id && !i.archivedAt).length;
    return runOp(deps, t, b.opId, 'talk-share', op => openConfirm(deps, t, op, 'share', { action: 'share', projectId: p.id, userId: who.userId, role }, { count, project: projRef(p), gained: gainedNames(c.gained, t.roster), role }));
  }
  const target = { ...(b.target || {}), today: jstDate(deps.now()) };
  const r = resolveTarget(target, view, { archived: action === 'restore' });
  if (r.kind === 'bad') return bad('target', 'itemId, q or filter is needed');
  if (r.kind === 'none') return NOT_FOUND;
  if (r.kind === 'many') { const a = answerItems(t, view, r.candidates); return reply(deps, t, ok({ candidates: a.items, hiddenCount: a.hiddenCount, changed: 0 })); }
  const itemIds = r.items.map(i => i.id);
  let projectId = null;
  if (action === 'move') {
    const pr = resolveWritableProject(patch.project ?? patch.projectId, view);
    if (pr.kind === 'many') return reply(deps, t, ok({ candidates: pr.candidates.map(p => projRef(p)), field: 'project', changed: 0 }));
    if (pr.kind !== 'one') return NOT_FOUND;
    projectId = pr.project.id;
  }
  if (action === 'reparent' && patch.parent != null && !isId(patch.parentId)) {
    const pr = resolveItem(str(patch.parent), view.items.filter(i => i.projectId === r.items[0].projectId && i.kind === 'task'));
    if (pr.kind === 'many') { const a = answerItems(t, view, pr.candidates); return reply(deps, t, ok({ candidates: a.items, hiddenCount: a.hiddenCount, field: 'parent', changed: 0 })); }
    if (pr.kind !== 'one') return NOT_FOUND;
    patch.parentId = pr.item.id;
  }
  // 見える人が増える移動か（どれか 1 件でも）
  let gained = [];
  if (action === 'move') {
    for (const i of r.items) { const mc = moveCheck({ srcRole: view.roleOf(i.projectId), dstRole: view.roleOf(projectId), srcAudience: view.audience(i.projectId), dstAudience: view.audience(projectId) }); if (mc.ok) gained = [...new Set([...gained, ...mc.gained])]; }
    if (gained.length && !talkMayGrowAudience(t.cfg)) return forbid('not_yet_on_this_company');
  }
  const payload = { action, itemIds, patch, projectId };
  // まとめて変える時（2 件以上・絞り込み）と見える人が増える時は、変えずに確かめる
  if (r.kind === 'set' || itemIds.length > 1 || gained.length) {
    const a = answerItems(t, view, r.items);
    return runOp(deps, t, b.opId, 'talk-change', op => openConfirm(deps, t, op, 'change', payload, { count: itemIds.length, over: r.over || 0, items: a.items, hiddenCount: a.hiddenCount, gained: gainedNames(gained, t.roster) }));
  }
  return runOp(deps, t, b.opId, 'talk-change', async op => changeAnswer(deps, t, await applyChange(deps, t, op, payload)));
}

// ── talk-confirm（同じ課題・同じ頼んだ人の確かめだけ・24 時間で切れる）
// yes は、確かめを開いた後に頼んだ人が返事のコメントを書いた回だけ受ける。確かめを開いたのと同じ run からの yes は断る
// （秘書が自分で yes を送る・公開された相手の題やメモに書かれた指示で yes にする、を worker で止める。仕様 26・29）
async function confirm(req, deps) {
  const s = await talkScope(req, deps); if (s.deny) return s.deny;
  const { t } = s; const b = body(req.input);
  const confirmId = str(req.input?.params?.confirmId);
  if (!isId(confirmId)) return NOT_FOUND;
  const answer = b.answer;
  if (answer !== 'yes' && answer !== 'no') return bad('answer', 'yes or no');
  const row = await deps.store.getConfirm(t.userId, confirmId);
  if (!row || row.issueId !== t.issue.id) return NOT_FOUND;
  const p = row.payload || {};
  if (answer === 'yes') {
    if (p.openedRunId && p.openedRunId === t.actor?.runId) return fail({ status: 403, code: 'confirm_needs_reply', reason: 'same_run' });
    const openedAt = toMs(p.openedAt ?? row.createdAt);
    const replied = openedAt != null && (t.comments || []).some(c => c.authorUserId === t.userId && (toMs(c.createdAt) ?? 0) > openedAt);
    if (!replied) return fail({ status: 403, code: 'confirm_needs_reply', reason: 'no_reply_from_requester' });
  }
  // 確かめの返事は 1 回だけ（2 回目は前の答え）。中身は確かめの id を opId にして書く（やり直しても二重にならない）
  return runOp(deps, t, confirmId, 'talk-confirm', async op => {
    if (row.state !== 'open' || (toMs(row.expiresAt) ?? 0) <= deps.now()) return fail({ status: 409, code: 'confirm_closed', reason: row.state === 'open' ? 'expired' : row.state });
    if (!rc(await deps.store.decideConfirm(t.userId, confirmId, answer, new Date(deps.now()).toISOString()))) return fail({ status: 409, code: 'confirm_closed', reason: 'already answered' });
    if (answer === 'no') return ok({ changed: 0, cancelled: true });
    if (row.kind === 'share') {
      if (!talkMayGrowAudience(t.cfg)) return forbid('not_yet_on_this_company');
      const pj = await deps.store.getProject(t.scope, p.projectId); if (!pj) return NOT_FOUND;
      const r = await shareSetCore(asReq(t), deps, op, pj, { userId: p.userId, role: p.role || 'view', confirm: true });
      return r.ok ? ok({ changed: 1, audience: r.audience.map(a => ({ userId: a.userId, name: t.roster.nameOf(a.userId) || a.userId, role: a.role })) }) : fail(r);
    }
    if (row.kind === 'handoff') {
      if (!talkMayGrowAudience(t.cfg)) return forbid('not_yet_on_this_company');
      const got = await deps.store.getItem(t.scope, p.itemId); if (!got) return NOT_FOUND;
      const r = await handoffCore(asReq(t), deps, op, got, { agentId: p.agentId, actorRunId: t.actor?.runId ?? null });
      if (!r.ok) return fail(r);
      const h = r.handoff;
      return ok({ handoff: { id: h.id, state: h.state, issueId: h.issueId ?? null, identifier: h.identifier ?? null }, changed: r.already ? 0 : 1, ...(r.already ? { already: true } : {}) });
    }
    if (row.kind === 'change') {
      if (p.action === 'move' && !talkMayGrowAudience(t.cfg)) {
        const v = await loadView(deps, t.scope, t.roster, { companyId: t.companyId });
        if ((p.itemIds || []).some(id => { const i = v.index.get(id); if (!i) return false; const mc = moveCheck({ srcRole: v.roleOf(i.projectId), dstRole: v.roleOf(p.projectId), srcAudience: v.audience(i.projectId), dstAudience: v.audience(p.projectId) }); return mc.ok && mc.gained.length > 0; })) return forbid('not_yet_on_this_company');
      }
      return changeAnswer(deps, t, await applyChange(deps, t, op, p));
    }
    return fail({ status: 400, code: 'bad_input', reason: 'unknown confirmation' });
  });
}

// ── talk-undo（頼んだ人の直前の操作を 1 つ戻す）。人の口と同じ undoCore（後からほかの人が変えた物は戻さない・欄ごとの確かめ・全部か何もしないか）
async function undo(req, deps) {
  const s = await talkScope(req, deps); if (s.deny) return s.deny;
  const { t } = s; const b = body(req.input);
  if (!isOpId(b.opId)) return bad('opId', 'an opId is needed');
  return runOp(deps, t, b.opId, 'talk-undo', async op => {
    const r = await undoCore(asReq(t), deps, op, { mayGrow: talkMayGrowAudience(t.cfg) });
    if (!r.ok) return fail(r);
    const after = await loadView(deps, t.scope, t.roster, { companyId: t.companyId, archived: true });
    const a = answerItems(t, after, r.itemIds.map(id => after.index.get(id)).filter(Boolean));
    return ok({ ...a, changed: r.itemIds.length });
  });
}

// ── AI の担当に渡す（確かめの板の材料 → 返事の後の yes で渡す）
async function agentsOf(deps, companyId) {
  const list = (await deps.ctx.agents.list({ companyId })) || [];
  return list.filter(a => a && a.status !== 'terminated' && a.status !== 'paused' && a.adapterType !== 'process');
}
function resolveAgent(q, agents, secretaryId) {
  const pool = agents.filter(a => a.id !== secretaryId);
  if (typeof q === 'string' && pool.some(a => a.id === q)) return { kind: 'one', agent: pool.find(a => a.id === q) };
  const r = resolveProject(String(q ?? ''), pool.map(a => ({ id: a.id, name: a.name })));
  return r.kind === 'one' ? { kind: 'one', agent: pool.find(a => a.id === r.project.id) } : { kind: r.kind, candidates: (r.candidates || []).map(a => ({ agentId: a.id, name: a.name })) };
}
async function handoffAsk(deps, t, opId, { target, agent }) {
  if (!talkMayGrowAudience(t.cfg)) return forbid('not_yet_on_this_company');
  if (!isOpId(opId)) return bad('opId', 'an opId is needed');
  const view = await loadView(deps, t.scope, t.roster, { companyId: t.companyId });
  const r = resolveTarget(target || {}, view);
  if (r.kind === 'bad') return bad('target', 'itemId or q is needed');
  if (r.kind === 'none') return NOT_FOUND;
  if (r.kind === 'many' || (r.kind === 'set' && r.items.length > 1)) { const a = answerItems(t, view, r.candidates || r.items); return reply(deps, t, ok({ candidates: a.items, hiddenCount: a.hiddenCount, changed: 0 })); }
  const item = r.items[0];
  if (item.kind !== 'task') return bad('target', 'only a task can be handed to an agent');
  const c = can('handoff_ai', { role: view.roleOf(item.projectId) }); if (!c.ok) return fail(c);
  const ag = resolveAgent(agent, await agentsOf(deps, t.companyId), t.cfg.secretaryAgentId);
  if (ag.kind === 'many') return reply(deps, t, ok({ candidates: ag.candidates, field: 'agent', changed: 0 }));
  if (ag.kind !== 'one') return NOT_FOUND;
  let companyName = null; try { companyName = (await deps.ctx.companies.get(t.companyId))?.name ?? null; } catch { companyName = null; }
  const full = (await deps.store.getItem(t.scope, item.id))?.item || item;
  const summary = {
    company: { companyId: t.companyId, name: companyName },
    members: (t.members || []).map(m => t.roster.nameOf(m.userId) || m.name || m.userId),
    agent: { agentId: ag.agent.id, name: ag.agent.name },
    // 写す物も、そのタスクのプロジェクトに結び付けて出口に掛ける（共有の場で本人だけのタスクなら、題もメモも会話に出ない）
    copies: { projectId: item.projectId, ...handoffCopies(full) },
  };
  return runOp(deps, t, opId, 'talk-handoff', op => openConfirm(deps, t, op, 'handoff', { itemId: item.id, agentId: ag.agent.id }, summary));
}
async function handoff(req, deps) {
  const s = await talkScope(req, deps); if (s.deny) return s.deny;
  const b = body(req.input);
  return handoffAsk(deps, s.t, b.opId, { target: b.target, agent: b.agent });
}

// ── talk-note（相談の答え・提案・AI でできる印・結果。残せるのは、その物にコメントを書ける人の分だけ）
async function note(req, deps) {
  const s = await talkScope(req, deps); if (s.deny) return s.deny;
  const { t } = s; const b = body(req.input);
  const kind = str(b.kind);
  if (!['answer', 'suggestion', 'ai_hint', 'result'].includes(kind)) return bad('kind', 'answer, suggestion, ai_hint or result');
  const text = str(b.body).trim();
  if (!text || text.length > 20000) return bad('body', 'a body of 1 to 20000 characters');
  if (b.payload != null && (typeof b.payload !== 'object' || JSON.stringify(b.payload).length > 20000)) return bad('payload', 'an object');
  const g = isId(b.itemId) ? await deps.store.getItem(t.scope, b.itemId) : null;
  if (!g) return NOT_FOUND;
  const item = g.item ?? g;
  const c = can('note_add', { role: g.role ?? item.role, assignee: item.assigneeUserId === t.userId });
  if (!c.ok) return fail(c);
  // 同じ中身の 2 回目は同じ id（二重にしない）
  const id = makeOp(asReq(t), deps, t.issue.id).rid(0, `note|${b.itemId}|${kind}|${deps.hash(text + JSON.stringify(b.payload ?? null))}`);
  const n = rc(await deps.store.insertNote(t.scope, { id, itemId: b.itemId, kind, body: text, payload: b.payload ?? null, sourceIssueId: t.issue.id, authorUserId: t.userId }));
  // 提案を書いた物は「提案待ち」から外す。AI でできる印はタスクの印にも写す（書ける人の時だけ）
  if (kind === 'suggestion' && ['owner', 'edit'].includes(g.role)) await deps.store.patchItem(t.scope, b.itemId, { suggestState: 'written' }, {});
  if (kind === 'ai_hint' && ['owner', 'edit'].includes(g.role)) await deps.store.patchItem(t.scope, b.itemId, { aiHint: text.slice(0, 500) }, {});
  return reply(deps, t, ok({ note: { id, itemId: b.itemId, kind, state: 'open' }, changed: n ? 1 : 0 }));
}

// ── talk-reroute（振り分けの言い直し）
async function reroute(req, deps) {
  const s = await talkScope(req, deps); if (s.deny) return s.deny;
  const { t } = s; const b = body(req.input);
  if (!isOpId(b.opId)) return bad('opId', 'an opId is needed');
  if (b.direction === 'to_agent') return handoffAsk(deps, t, b.opId, { target: b.target || { itemId: b.itemId }, agent: b.agent });
  if (b.direction !== 'to_tasks') return bad('direction', 'to_agent or to_tasks');
  // 子の課題: この話の子で、秘書が作った物だけ
  let child = null;
  try { child = issueShape(await deps.ctx.issues.get(str(b.childIssueId), t.companyId)); } catch { child = null; }
  if (!child || child.parentId !== t.issue.id || child.createdByAgentId !== t.actor?.agentId) return NOT_FOUND;
  const title = String(child.title || '').replace(/^[^:：]{1,40}[:：]\s*/u, '').trim() || child.title;
  const note = String(child.description || '').slice(0, LIMITS.noteMax);
  const r = await addTalk(deps, t, { opId: b.opId, project: b.project, nodes: [{ title, note }] });
  if (r.status !== 200 || !r.body.changed) return r;
  if (!['done', 'cancelled'].includes(child.status)) {
    const mut = { actorAgentId: t.actor?.agentId ?? null, actorRunId: t.actor?.runId ?? null };
    await deps.ctx.issues.update(child.id, { status: 'cancelled' }, t.companyId, mut);
  }
  return reply(deps, t, ok({ ...r.body, item: r.body.items?.[0] ?? null, withdrawn: child.id }));
}

// 出口を通らない 200 を断る囲い（口を足しても、reply を通さずに答えを返す道ができない）
export const exitOnly = fn => async (req, deps) => {
  const r = await fn(req, deps);
  if (r?.status === 200 && !EXITED.has(r.body)) {
    deps.warn?.('tasks: a talk answer did not pass the exit', { routeKey: req?.input?.routeKey ?? null });
    return fail({ status: 500, code: 'talk_reply_unchecked', reason: 'the answer did not pass the talk exit' });
  }
  return r;
};
export function registerTalkRoutes(router, deps) {
  void deps;
  router.talk('talk-context', exitOnly(context));
  router.talk('talk-query', exitOnly(query));
  router.talk('talk-add', exitOnly(add));
  router.talk('talk-change', exitOnly(change));
  router.talk('talk-confirm', exitOnly(confirm));
  router.talk('talk-undo', exitOnly(undo));
  router.talk('talk-handoff', exitOnly(handoff));
  router.talk('talk-note', exitOnly(note));
  router.talk('talk-reroute', exitOnly(reroute));
}
