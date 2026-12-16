// AI に手伝ってもらう（人の口 3 つ）。口の約束は開発元の記録 docs/design/2026-12-18-tasks-api.md の 2.1 の notes・note-decide・consult。
// 人は worker.mjs が viewerOf(actor) で決めた 1 人だけ。読む・書くは、その人の scope（lib/guard.mjs の 1 つの条件）を通した store の文だけ。
//   notes: タスクに残った AI の答え・提案・AI でできる印・担当が終えた結果（見える人だけ）
//   note-decide: 提案を「取り入れる」「いらない」。取り入れた中身は、だれが何をできるかの表を通して書き、履歴は suggestion_accept
//   consult: 「AI に相談」の下書き（題・メモ・子・期日）。画面はこれを「秘書に話す」の欄に入れて今の道で送る
import { ok, fail, NOT_FOUND } from './lib/reply.mjs';
import { can, assignCheck, audienceOf } from './lib/guard.mjs';
import { isOpId, rowId } from './lib/keys.mjs';
import { checkItemInput, isId, LIMITS } from './lib/shape.mjs';
import { diffOf } from './lib/history.mjs';
import { indexItems, progressOfItem, flattenTreeInput, checkPlacement, sortKeyAtEnd } from './lib/tree.mjs';
import { deadlineLine } from './lib/deadline.mjs';
import { talkLens } from './lib/secretary.mjs';
import { rc, getItemCtx, membersOf } from './routes-agent.mjs';

const bad = (field, reason) => fail({ status: 400, code: 'bad_input', field, reason });
const body = input => (input?.body && typeof input.body === 'object' ? input.body : {});
const noteOut = n => ({ id: n.id, kind: n.kind, body: n.body, payload: n.payload ?? null, state: n.state, sourceIssueId: n.sourceIssueId ?? null, createdAt: n.createdAt ?? null });

// 提案の中身（payload）として取り入れられる物と、それに要る操作（仕様 24 の行）
// { patch: { dueDate?, dueTime?, priority?, title?, note?, startDate? } } → item_edit
// { children: [{ title, ... , children }] } → item_add（このタスクの下に足す）
// { assigneeUserId } → assign_user（見えない人には付けない）
export function suggestionPlan(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const steps = [];
  if (p.patch && typeof p.patch === 'object') {
    const { status: _s, assigneeUserId: _a, ...rest } = p.patch;
    steps.push({ kind: 'patch', action: 'item_edit', patch: rest });
  }
  if (Array.isArray(p.children) && p.children.length) steps.push({ kind: 'children', action: 'item_add', nodes: p.children });
  if (Object.hasOwn(p, 'assigneeUserId')) steps.push({ kind: 'assign', action: 'assign_user', userId: p.assigneeUserId ?? null });
  return steps;
}

async function projectCtx(deps, scope, roster, projectId) {
  const projects = (await deps.store.listProjects(scope, { archived: false, templates: false })) || [];
  const p = projects.find(x => x.id === projectId) || null;
  const shares = p ? ((await deps.store.projectShares(scope, [projectId])) || []) : [];
  return { project: p, role: p ? scope.role(p, shares) : null, audience: p ? audienceOf(p, shares, roster) : [] };
}

// ── notes
async function notes({ input, scope }, deps) {
  const g = await getItemCtx(deps, scope, input?.params?.itemId);
  if (!g) return NOT_FOUND;
  const list = (await deps.store.notes(scope, g.item.id)) || [];
  return ok({ notes: list.map(noteOut) });
}

// ── note-decide
async function decide({ input, roster, viewer, scope }, deps) {
  const b = body(input);
  const noteId = String(input?.params?.noteId || '');
  if (!isId(noteId)) return NOT_FOUND;
  if (!isOpId(b.opId)) return bad('opId', 'an opId is needed');
  if (b.decision !== 'accept' && b.decision !== 'dismiss') return bad('decision', 'accept or dismiss');
  const n = await deps.store.getNote(scope, noteId);
  if (!n) return NOT_FOUND;
  if (n.kind !== 'suggestion') return bad('noteId', 'only a suggestion can be decided');
  if (n.state !== 'open') return fail({ status: 409, code: 'already_decided', reason: n.state });
  const g = await getItemCtx(deps, scope, n.itemId);
  if (!g) return NOT_FOUND;
  const item = g.item;
  const pc = await projectCtx(deps, scope, roster, item.projectId);
  const role = pc.role ?? g.role;
  const userId = viewer.userId;
  const steps = b.decision === 'accept' ? suggestionPlan(n.payload) : [];
  // 決めるのは、そのタスクを変えられる人（中身の操作ごとに表を通す。「いらない」も変えられる人だけ）
  for (const s of [{ action: 'note_decide' }, ...steps]) { const c = can(s.action, { role }); if (!c.ok) return fail(c); }
  if (!rc(await deps.store.claimOp(userId, b.opId, 'note-decide', 'screen', null))) {
    const op = await deps.store.getOp(userId, b.opId);
    if (op?.state === 'finished' && op.result) return { status: op.result.status ?? 200, body: op.result.body ?? op.result };
    return fail({ status: 409, code: 'op_in_progress', reason: 'the same operation is still being written' });
  }
  const done = async res => { await deps.store.finishOp(userId, b.opId, { status: res.status, body: res.body }); return res; };
  const events = []; const madeIds = [];
  for (const s of steps) {
    if (s.kind === 'patch') {
      const v = checkItemInput(s.patch, { kind: item.kind });
      if (!v.ok) return done(fail(v));
      const d = diffOf(item, v.value);
      if (!d) continue;
      if (!rc(await deps.store.patchItem(scope, item.id, { ...v.value }, {}))) return done(fail({ status: 403, code: 'forbidden', reason: 'view_only' }));
      events.push({ itemId: item.id, action: 'suggestion_accept', ...d });
    }
    if (s.kind === 'assign') {
      if (item.kind !== 'task') return done(bad('payload', 'only a task has a person in charge'));
      const a = assignCheck({ role, audience: pc.audience, assigneeUserId: s.userId, roster });
      if (!a.ok) return done(fail(a));
      if (!rc(await deps.store.patchItem(scope, item.id, { assigneeUserId: s.userId }, {}))) return done(fail({ status: 403, code: 'forbidden', reason: 'view_only' }));
      events.push({ itemId: item.id, action: 'suggestion_accept', oldValue: { assigneeUserId: item.assigneeUserId ?? null }, newValue: { assigneeUserId: s.userId }, targetUserId: s.userId });
    }
    if (s.kind === 'children') {
      if (item.kind === 'event') return done(fail({ status: 400, code: 'event_has_no_children', reason: 'an event cannot have children' }));
      const tree = (await deps.store.projectTree(scope, item.projectId)) || [];
      const index = indexItems(tree);
      const flat = flattenTreeInput(s.nodes, { startDepth: 1 });
      if (!flat.ok) return done(fail(flat));
      const pl = checkPlacement({ index, item: { kind: 'task' }, parentId: item.id, projectId: item.projectId, height: Math.max(...flat.rows.map(r => r.depth)) });
      if (!pl.ok) return done(fail(pl));
      let sortBase = sortKeyAtEnd(index.childrenOf(item.id));
      const rows = [];
      for (const r of flat.rows) {
        const v = checkItemInput({ ...r.input, kind: undefined }, { kind: 'task', create: true });
        if (!v.ok) return done(fail({ ...v, row: r.n }));
        const id = rowId(deps.hash, userId, b.opId, r.n, 'item');
        madeIds.push(id);
        rows.push({ id, projectId: item.projectId, parentId: r.parentN == null ? item.id : madeIds[r.parentN], kind: 'task', title: v.value.title, note: v.value.note ?? '', status: 'todo', priority: v.value.priority ?? 'medium', startDate: v.value.startDate ?? null, dueDate: v.value.dueDate ?? null, dueTime: v.value.dueTime ?? null, startsAt: null, endsAt: null, allDay: false, location: '', assigneeUserId: null, recur: null, sortKey: r.parentN == null ? sortBase++ : r.n, completedAt: null, createdBy: userId, createdVia: 'screen', suggestState: 'none' });
      }
      if (!rc(await deps.store.insertItems(scope, item.projectId, rows))) {
        const again = indexItems((await deps.store.projectTree(scope, item.projectId)) || []);
        if (!rows.every(r => again.get(r.id))) return done(fail({ status: 403, code: 'forbidden', reason: 'view_only' }));
      }
      for (const r of rows) events.push({ itemId: r.id, action: 'suggestion_accept', newValue: { title: r.title, from: noteId } });
    }
  }
  if (!rc(await deps.store.decideNote(scope, noteId, b.decision === 'accept' ? 'accepted' : 'dismissed', userId))) return done(fail({ status: 409, code: 'already_decided', reason: 'decided' }));
  if (events.length) await deps.store.insertEvents(events.map((e, k) => ({ id: rowId(deps.hash, userId, b.opId, k, 'event'), opId: b.opId, projectId: item.projectId, itemId: e.itemId, actorUserId: userId, via: 'screen', action: e.action, oldValue: e.oldValue ?? null, newValue: e.newValue ?? null, targetUserId: e.targetUserId ?? null })));
  return done(ok({ note: { ...noteOut(n), state: b.decision === 'accept' ? 'accepted' : 'dismissed' }, changedIds: [item.id, ...madeIds].filter((x, i, a) => a.indexOf(x) === i && (x !== item.id || events.some(e => e.itemId === item.id))) }));
}

// ── consult（相談の下書き。変えない）
// 送ると、開いている会社の課題になり、その会社の member 全員が読める。だから下書きを返す前に読める人を確かめ、答えに添える（readers = 本人のほかに読める人）。
// 共有の場では、member 全員に見えるプロジェクトの物だけ。member を読めない時は断る（閉じる側に倒す）
const CONSULT_WORDS = {
  ja: { head: 'このタスクについて相談したい', due: '期日', note: 'メモ', children: '子', ask: '進め方・下調べ・文の案などを教えてください。答えはタスクの「AI の答え」にも残してください。', askOnly: '進め方・下調べ・文の案などを教えてください。答えはこの会話にだけ返してください（タスクには残しません）。' },
  en: { head: 'I want to talk about this task', due: 'Due', note: 'Note', children: 'Children', ask: 'Please suggest how to proceed, what to look up, or a draft. Also keep the answer in the task as an AI answer.', askOnly: 'Please suggest how to proceed, what to look up, or a draft. Answer only in this talk (do not keep it in the task).' },
};
export function consultDraft(item, children, { lang = 'ja', keep = true } = {}) {
  const w = CONSULT_WORDS[lang] || CONSULT_WORDS.ja;
  const due = item.kind === 'task' ? deadlineLine(item.dueDate, item.dueTime) : null;
  const kids = (children || []).filter(c => !c.archivedAt).slice(0, 30);
  const note = String(item.note ?? '').slice(0, 2000);
  const lines = [`${w.head}: ${item.title}`, `itemId: ${item.id}`];
  if (due) lines.push(`${w.due}: ${due.replace(/^[^:]+:\s*/, '')}`);
  if (note.trim()) lines.push(`${w.note}: ${note}`);
  if (kids.length) { lines.push(`${w.children}:`); for (const c of kids) lines.push(`- ${c.title}（${c.status}）`); }
  lines.push(keep ? w.ask : w.askOnly);
  return { itemId: item.id, title: item.title, note, dueDate: item.dueDate ?? null, dueTime: item.dueTime ?? null, children: kids.map(c => ({ title: c.title, status: c.status })), text: lines.join('\n').slice(0, LIMITS.noteMax) };
}
async function consult({ input, cfg, roster, viewer, scope }, deps) {
  const b = body(input);
  if (!isOpId(b.opId)) return bad('opId', 'an opId is needed');
  const g = await getItemCtx(deps, scope, input?.params?.itemId);
  if (!g) return NOT_FOUND;
  const pc = await projectCtx(deps, scope, roster, g.item.projectId);
  const members = await membersOf(deps, String(input?.companyId || ''));
  // 設定を読めない時は共有の場かどうかも分からないので、member を読めない時と同じに断る
  if (members == null || !cfg?.secretaryAgentId) return fail({ status: 403, code: 'forbidden', reason: 'consult_readers_unknown' });
  const lens = talkLens({ requesterId: viewer.userId, memberIds: members.map(m => m.userId), sharedTalk: cfg?.sharedTalk === true, audienceOf: () => pc.audience.map(a => a.userId) });
  if (!lens.projectOk(g.item.projectId)) return fail({ status: 403, code: 'forbidden', reason: 'consult_shared_place' });
  const readers = lens.others.map(id => ({ userId: id, name: roster.nameOf(id) || members.find(m => m.userId === id)?.name || null }));
  // 答えをタスクに残せるのは、コメントを書ける人の相談だけ。残せない時は、会話にだけ返すよう下書きに書く
  const keep = can('note_add', { role: pc.role ?? g.role, assignee: g.item.assigneeUserId === viewer.userId }).ok;
  const tree = (await deps.store.projectTree(scope, g.item.projectId)) || [];
  const index = indexItems(tree);
  const lang = input?.query?.lang === 'en' ? 'en' : 'ja';
  const draft = consultDraft(index.get(g.item.id) || g.item, index.childrenOf(g.item.id), { lang, keep });
  return ok({ draft, readers, keepsAnswer: keep, progress: progressOfItem(index, g.item.id) });
}

export function registerAssist(router, deps) {
  void deps;
  router.human('notes', notes);
  router.human('note-decide', decide);
  router.human('consult', consult);
}
