// 守りの芯。DB も通信も使わない。
// どの口（人の口・秘書の口・見張りの口・仲立ちの口）も、決めた 1 人の userId を scopeOf に渡し、
// 返った scope の SQL の断片（where・whereEdit・roleSql）か、行に対する判定（role・sees）を通して読む・書く。
// 条件は 1 つだけ: 持ち主が自分、または自分への公開がある。数える・並べる・切る・候補を出すより前に掛ける。
// 見える・見えないは必ずプロジェクトから引く（タスク・予定・コメント・添付・履歴・提案は、属するプロジェクトで決まる）。

export const USER_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
// 本体が userId の無い呼び出しに付ける文字。人として扱わない
export const NOBODY = Object.freeze(['board', 'local-board']);
export const isUserId = v => typeof v === 'string' && USER_ID_RE.test(v) && !NOBODY.includes(v);

const deny = (status, code, reason, extra = {}) => ({ ok: false, status, code, reason, ...extra });
export const DENY_NO_USER = Object.freeze(deny(403, 'no_user', 'this route needs a signed-in person'));
// 見えない物は、在るかどうかも返さない（無い物と同じ答え）
export const DENY_NOT_FOUND = Object.freeze(deny(404, 'not_found', 'not found'));

// 人の口の「見ている人」。本体が認証から作った actor の userId だけで決める（要求の中身が名乗る人は使わない）
export function viewerOf(actor) {
  if (!actor || actor.actorType !== 'user') return DENY_NO_USER;
  return isUserId(actor.userId) ? { ok: true, userId: actor.userId } : DENY_NO_USER;
}

// 設定の名簿（people: userId → { name }・companyOwners: companyId → userId）。形の違う id は載っていない物として扱う
export function rosterOf(cfg) {
  const people = new Map();
  for (const [id, v] of Object.entries(cfg?.people && typeof cfg.people === 'object' ? cfg.people : {})) {
    if (isUserId(id)) people.set(id, { userId: id, name: typeof v?.name === 'string' && v.name.trim() ? v.name.trim() : id });
  }
  const owners = new Map();
  for (const [companyId, id] of Object.entries(cfg?.companyOwners && typeof cfg.companyOwners === 'object' ? cfg.companyOwners : {})) {
    if (typeof companyId === 'string' && companyId && people.has(id)) owners.set(companyId, id);
  }
  return Object.freeze({
    has: id => people.has(id),
    nameOf: id => people.get(id)?.name ?? null,
    list: () => [...people.values()],
    ids: () => [...people.keys()],
    companyOwner: companyId => owners.get(companyId) ?? null,
  });
}

export const ROLES = Object.freeze(['owner', 'edit', 'view']);
const WRITERS = new Set(['owner', 'edit']);

// 1 つの共通の条件。userId は口が決めた 1 人。名簿から外れた人への公開は無い物として扱う（shareKey が空になり、どの行にも当たらない）
// SQL の断片は projects の別名（p）に掛ける。値は断片に埋めず、params を at 番から順に渡す（where と roleSql は 2 つ・whereEdit は 3 つ）
export function scopeOf(userId, roster) {
  if (!isUserId(userId)) throw new Error('tasks guard: a scope needs one person');
  if (!roster || typeof roster.has !== 'function') throw new Error('tasks guard: a scope needs the roster');
  const shareKey = roster.has(userId) ? userId : '';
  const shareOf = (project, shares) => (shareKey && Array.isArray(shares) ? shares.find(s => s && s.projectId === project.id && s.userId === shareKey && s.userId !== project.ownerUserId) : null);
  const role = (project, shares) => {
    if (!project || typeof project.id !== 'string') return null;
    if (project.ownerUserId === userId) return 'owner';
    if (project.isInbox) return null;
    const s = shareOf(project, shares);
    return s && (s.role === 'edit' || s.role === 'view') ? s.role : null;
  };
  return Object.freeze({
    userId,
    shareKey,
    params: Object.freeze([userId, shareKey]),
    editParams: Object.freeze([userId, shareKey, 'edit']),
    // 読める: 持ち主が自分、または自分への公開がある
    where: (ns, p, at) => `(${p}.owner_user_id = $${at} OR EXISTS (SELECT 1 FROM ${ns}.project_shares gs WHERE gs.project_id = ${p}.id AND gs.user_id = $${at + 1}))`,
    // 書ける: 持ち主が自分、または自分への「編集もできる」公開がある
    whereEdit: (ns, p, at) => `(${p}.owner_user_id = $${at} OR EXISTS (SELECT 1 FROM ${ns}.project_shares gs WHERE gs.project_id = ${p}.id AND gs.user_id = $${at + 1} AND gs.role = $${at + 2}))`,
    // 行ごとの役（owner / edit / view / NULL）。読める行だけを選んだ後に、列として添える
    roleSql: (ns, p, at) => `(CASE WHEN ${p}.owner_user_id = $${at} THEN 'owner' ELSE (SELECT gs.role FROM ${ns}.project_shares gs WHERE gs.project_id = ${p}.id AND gs.user_id = $${at + 1}) END)`,
    role,
    sees: (project, shares) => role(project, shares) != null,
    writes: (project, shares) => WRITERS.has(role(project, shares)),
  });
}

// そのプロジェクトが見える人（持ち主と、名簿に在る公開の相手）。受け皿は持ち主だけ
export function audienceOf(project, shares, roster) {
  const out = [{ userId: project.ownerUserId, role: 'owner' }];
  if (project.isInbox) return out;
  for (const s of shares || []) {
    if (s.projectId !== project.id || s.userId === project.ownerUserId || !roster.has(s.userId)) continue;
    if (!out.some(a => a.userId === s.userId)) out.push({ userId: s.userId, role: s.role === 'edit' ? 'edit' : 'view' });
  }
  return out;
}
const ids = audience => (audience || []).map(a => a.userId);

// だれが何をできるか（仕様の表が正本）。表に無い操作・役は断る
// 値: true = できる・false = できない・'mine' = 自分が足した物だけ
// 列: owner 持ち主・edit 編集もできる相手・view 見るだけの相手・assignee 担当になった人（見るだけでも）
const row = (owner, edit, view, assignee) => Object.freeze({ owner, edit, view, assignee });
export const PERMISSIONS = Object.freeze({
  see: row(true, true, true, true),
  export: row(true, true, true, true),
  item_add: row(true, true, false, false),
  item_duplicate: row(true, true, false, false),
  item_edit: row(true, true, false, false), // 題・メモ・期日・優先度・繰り返し・お知らせ・並び順
  item_status: row(true, true, false, true),
  comment_add: row(true, true, false, true),
  note_add: row(true, true, false, true), // AI の答え・提案・印をタスクに残す（コメントと同じ列）
  note_decide: row(true, true, false, false), // 提案を取り入れる・いらない（題・メモを変えるのと同じ列）
  file_add: row(true, true, false, false),
  file_remove: row(true, 'mine', false, false),
  label_toggle: row(true, true, false, false),
  label_manage: row(true, false, false, false),
  assign_user: row(true, true, false, false),
  handoff_ai: row(true, true, false, false),
  item_archive: row(true, true, false, false), // しまう・戻す・取りやめにする
  item_reparent: row(true, true, false, false),
  item_move: row(true, true, false, false), // 元と先の両方に書ける時だけ（moveCheck）
  share_manage: row(true, false, false, false),
  project_manage: row(true, false, false, false),
  undo: row(true, true, false, true), // 自分の直前の操作だけ
});
export const ACTIONS = Object.freeze(Object.keys(PERMISSIONS));

// who: { role: scope.role(...) の答え, assignee: その物の担当が自分か, mine: その添付を自分が足したか }
export function can(action, who) {
  const p = Object.hasOwn(PERMISSIONS, action) ? PERMISSIONS[action] : null;
  if (!p) return deny(403, 'forbidden', 'unknown_action');
  const role = who?.role;
  if (!ROLES.includes(role)) return DENY_NOT_FOUND;
  const cell = p[role];
  if (cell === true) return { ok: true };
  if (cell === 'mine') return who?.mine === true ? { ok: true } : deny(403, 'forbidden', 'not_yours');
  if (role === 'view' && who?.assignee === true && p.assignee === true) return { ok: true };
  if (role === 'edit') return deny(403, 'forbidden', 'owner_only');
  return deny(403, 'forbidden', p.assignee === true ? 'view_only_not_assignee' : 'view_only');
}

// 状態を変える操作の名前。取りやめにする・取りやめから戻すは「しまう」と同じ行（担当になっただけの人はできない）
export const statusAction = (from, to) => (from === 'cancelled' || to === 'cancelled' ? 'item_archive' : 'item_status');

// 別のプロジェクトへ移す（木ごと）。元と先の両方に書ける人だけ。
// 今見えている人のだれかに見えなくなる移動は、元の持ち主だけ。見える人が増える移動は、先に確かめる（needsConfirm）
export function moveCheck({ srcRole, dstRole, srcAudience, dstAudience }) {
  if (!ROLES.includes(srcRole) || !ROLES.includes(dstRole)) return DENY_NOT_FOUND;
  if (!WRITERS.has(srcRole) || !WRITERS.has(dstRole)) return deny(403, 'forbidden', 'move_needs_write_on_both');
  const src = ids(srcAudience); const dst = ids(dstAudience);
  const lost = src.filter(u => !dst.includes(u));
  const gained = dst.filter(u => !src.includes(u));
  if (lost.length && srcRole !== 'owner') return deny(403, 'forbidden', 'move_hides_from_others', { lost });
  return { ok: true, lost, gained, needsConfirm: gained.length > 0 };
}

// 人の担当を付ける・外す。付けられるのは、そのプロジェクトが見える人だけ
export function assignCheck({ role, audience, assigneeUserId, roster }) {
  const c = can('assign_user', { role });
  if (!c.ok) return c;
  if (assigneeUserId == null) return { ok: true };
  if (!isUserId(assigneeUserId) || !roster.has(assigneeUserId)) return deny(400, 'unknown_person', 'not on the roster');
  if (ids(audience).includes(assigneeUserId)) return { ok: true };
  // 持ち主には「先に公開しますか」、編集の相手には「持ち主に公開を頼んでください」
  return deny(409, 'assignee_cannot_see', 'the person cannot see this project', { ask: role === 'owner' ? 'share_first' : 'ask_owner', userId: assigneeUserId });
}

// 公開の相手を足す・種類を変える。持ち主だけ。相手は名簿の人だけ。足す時は先に確かめる
export function shareCheck({ role, project, audience, targetUserId, shareRole, roster }) {
  const c = can('share_manage', { role });
  if (!c.ok) return c;
  if (project?.isInbox) return deny(400, 'inbox_not_shareable', 'the inbox stays private');
  if (shareRole !== 'view' && shareRole !== 'edit') return deny(400, 'bad_input', 'role must be view or edit');
  if (!isUserId(targetUserId) || !roster.has(targetUserId)) return deny(400, 'unknown_person', 'not on the roster');
  if (targetUserId === project.ownerUserId) return deny(400, 'self_share', 'the owner already sees it');
  const isNew = !ids(audience).includes(targetUserId);
  return { ok: true, needsConfirm: isNew, gained: isNew ? [targetUserId] : [] };
}

// 公開をやめた時に担当なしへ戻す物（その相手が担当のタスク）
export const unassignOnShareEnd = (items, userId) => (items || []).filter(i => i.assigneeUserId === userId).map(i => i.id);

// コメントで名指しできるのは、そのプロジェクトが見える人だけ（自分は除く）
export const allowedMentions = (mentions, audience, authorUserId) => [...new Set((Array.isArray(mentions) ? mentions : []).filter(u => ids(audience).includes(u) && u !== authorUserId))];
