// 予定とタスクの書く層。SQL を書くのはこの file だけ（口の約束 docs/design/2026-12-18-tasks-api.md の 3）。
// 本体の決まり: ctx.db.query は select か with で始まる 1 文・ctx.db.execute は insert into / update / delete from で始まる 1 文。
// 文をまたぐ取引は無い。値は全部 $n で渡し、渡した値は全部 $n で使う。
// 守りの芯: 物に付く行を読む文・書く文は全部、projects p を結び、lib/guard.mjs の scope が返す 1 つの条件（where・whereEdit）を
// 同じ 1 文の WHERE に入れる。数える・並べる・LIMIT で切るのは、その WHERE の後。
// 例外: 人の行（ops・saved_filters・tick_state・confirms・talk_owners・labels の持ち主の集まり）は user_id = 決めた人 で絞る。
// 見張りの片付け（sweep）は人に結び付かない行だけを触り、中身を返さない。

import { changesItem } from './lib/history.mjs';

const ID_LIST_MAX = 5000;
const csvIds = ids => {
  const list = [...new Set((ids || []).filter(v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v)))];
  if (list.length > ID_LIST_MAX) throw new Error('tasks store: too many ids at once');
  return list;
};
const iso = v => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));
const js = v => { if (typeof v !== 'string') return v ?? null; try { return JSON.parse(v); } catch { return null; } };
const num = v => (v == null ? null : Number(v));
const count = r => (r && typeof r.rowCount === 'number' ? r.rowCount : 0);

// 値の並びを作る（$n の番号を順に振る）。base は scope.params か scope.editParams（$1 から）
function params(base = []) {
  const vals = [...base];
  return { vals, p: (v, cast = '') => { vals.push(v === undefined ? null : v); return `$${vals.length}${cast ? `::${cast}` : ''}`; } };
}

export const mapProject = r => r && ({
  id: r.id, ownerUserId: r.owner_user_id, name: r.name, color: r.color ?? '', isInbox: !!r.is_inbox, isTemplate: !!r.is_template,
  sortKey: num(r.sort_key) ?? 0, archivedAt: iso(r.archived_at), createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), role: r.role ?? null,
});
export const mapItem = r => r && ({
  id: r.id, projectId: r.project_id, parentId: r.parent_id ?? null, kind: r.kind, title: r.title,
  ...(Object.hasOwn(r, 'note') ? { note: r.note ?? '' } : {}),
  noteExcerpt: r.note_excerpt ?? '',
  status: r.status, priority: r.priority, startDate: r.start_date ?? null, dueDate: r.due_date ?? null, dueTime: r.due_time ?? null,
  startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), allDay: !!r.all_day, location: r.location ?? '',
  assigneeUserId: r.assignee_user_id ?? null,
  recur: r.recur_freq ? { freq: r.recur_freq, every: num(r.recur_every) ?? 1, until: r.recur_until ?? null } : null,
  recurOriginId: r.recur_origin_id ?? null, recurDate: r.recur_date ?? null,
  aiHint: r.ai_hint ?? '', suggestState: r.suggest_state ?? 'none', sortKey: num(r.sort_key) ?? 0,
  archivedAt: iso(r.archived_at), completedAt: iso(r.completed_at),
  createdBy: r.created_by, createdVia: r.created_via, updatedBy: r.updated_by ?? null, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  labelIds: Array.isArray(js(r.label_ids)) ? js(r.label_ids) : [],
  role: r.role ?? null, projectOwnerUserId: r.project_owner ?? null,
});
export const mapShare = r => r && ({ projectId: r.project_id, userId: r.user_id, role: r.role });
export const mapEvent = r => r && ({
  id: r.id, seq: num(r.seq), opId: r.op_id, projectId: r.project_id, itemId: r.item_id ?? null, actorUserId: r.actor_user_id, via: r.via,
  action: r.action, oldValue: js(r.old_value), newValue: js(r.new_value), targetUserId: r.target_user_id ?? null, undoneAt: iso(r.undone_at), createdAt: iso(r.created_at),
});
const mapComment = r => r && ({ id: r.id, itemId: r.item_id, authorUserId: r.author_user_id, via: r.via, body: r.body, mentions: js(r.mentions) || [], createdAt: iso(r.created_at) });
const mapFile = r => r && ({
  id: r.id, itemId: r.item_id, kind: r.kind, name: r.name, url: r.url ?? null, mime: r.mime ?? '', size: num(r.size_bytes) ?? 0, chunks: num(r.chunk_total) ?? 0,
  addedBy: r.added_by, completeAt: iso(r.complete_at), removedAt: iso(r.removed_at), createdAt: iso(r.created_at),
  ...(Object.hasOwn(r, 'role') ? { role: r.role, projectId: r.project_id, projectOwnerUserId: r.project_owner, assigneeUserId: r.assignee_user_id ?? null } : {}),
});
const mapHandoff = r => r && ({
  id: r.id, itemId: r.item_id, companyId: r.company_id, agentId: r.agent_id, issueId: r.issue_id ?? null, byUserId: r.by_user_id, via: r.via,
  state: r.state, result: r.result ?? '', seenAt: iso(r.seen_at), createdAt: iso(r.created_at), closedAt: iso(r.closed_at),
  ...(Object.hasOwn(r, 'role') ? { role: r.role, projectId: r.project_id, assigneeUserId: r.assignee_user_id ?? null } : {}),
});
const mapReminder = r => r && ({ id: r.id, itemId: r.item_id, userId: r.user_id, remindAt: iso(r.remind_at), minutesBefore: num(r.minutes_before), removedAt: iso(r.removed_at), createdAt: iso(r.created_at) });
const mapLabel = r => r && ({ id: r.id, ownerUserId: r.owner_user_id, name: r.name, color: r.color ?? '', archivedAt: iso(r.archived_at), ...(Object.hasOwn(r, 'writable') ? { writable: !!r.writable } : {}) });
const mapNote = r => r && ({ id: r.id, itemId: r.item_id, kind: r.kind, body: r.body, payload: js(r.payload), state: r.state, sourceIssueId: r.source_issue_id ?? null, authorUserId: r.author_user_id ?? null, decidedBy: r.decided_by ?? null, decidedAt: iso(r.decided_at), createdAt: iso(r.created_at) });
const mapOp = r => r && ({ userId: r.user_id, opId: r.op_id, kind: r.kind, via: r.via, state: r.state, result: js(r.result), createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) });
const mapFilter = r => r && ({ id: r.id, name: r.name, filter: js(r.filter) || {}, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) });
const mapConfirm = r => r && ({ id: r.id, userId: r.user_id, issueId: r.issue_id, kind: r.kind, payload: js(r.payload), state: r.state, createdAt: iso(r.created_at), expiresAt: iso(r.expires_at), decidedAt: iso(r.decided_at) });

// タスク・予定の書ける欄（口の名前 → 列と型）
const ITEM_COLS = {
  title: ['title', 'text'], note: ['note', 'text'], priority: ['priority', 'text'], startDate: ['start_date', 'text'], dueDate: ['due_date', 'text'], dueTime: ['due_time', 'text'],
  startsAt: ['starts_at', 'timestamptz'], endsAt: ['ends_at', 'timestamptz'], allDay: ['all_day', 'boolean'], location: ['location', 'text'],
  assigneeUserId: ['assignee_user_id', 'text'], parentId: ['parent_id', 'text'], sortKey: ['sort_key', 'float8'], aiHint: ['ai_hint', 'text'], suggestState: ['suggest_state', 'text'],
};
export const ITEM_PATCH_KEYS = Object.freeze([...Object.keys(ITEM_COLS), 'status', 'recur', 'archived']);

export function createStore(db) {
  if (!db || typeof db.namespace !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(db.namespace)) throw new Error('tasks store: db.namespace is needed');
  const ns = db.namespace;
  const T = name => `${ns}.${name}`;
  const q = async (sql, vals) => (await db.query(sql, vals)) || [];
  const x = async (sql, vals) => count(await db.execute(sql, vals));

  // 1 つの共通の条件（読める・書ける・役）を p に掛ける
  const W = (scope, a = 'p') => scope.where(ns, a, 1);
  const WE = (scope, a = 'p') => scope.whereEdit(ns, a, 1);
  const ROLE = (scope, a = 'p') => scope.roleSql(ns, a, 1);
  const PROJECT_COLS = 'p.id, p.owner_user_id, p.name, p.color, p.is_inbox, p.is_template, p.sort_key, p.archived_at, p.created_at, p.updated_at';
  const itemCols = withNote => `i.id, i.project_id, i.parent_id, i.kind, i.title, ${withNote ? 'i.note, ' : ''}left(i.note, 200) AS note_excerpt, i.status, i.priority, i.start_date, i.due_date, i.due_time, i.starts_at, i.ends_at, i.all_day, i.location, i.assignee_user_id, i.recur_freq, i.recur_every, i.recur_until, i.recur_origin_id, i.recur_date, i.ai_hint, i.suggest_state, i.sort_key, i.archived_at, i.completed_at, i.created_by, i.created_via, i.updated_by, i.created_at, i.updated_at, COALESCE((SELECT json_agg(il.label_id ORDER BY il.label_id) FROM ${T('item_labels')} il WHERE il.item_id = i.id), '[]'::json) AS label_ids, p.owner_user_id AS project_owner`;
  const ITEM_FROM = `${T('items')} i JOIN ${T('projects')} p ON p.id = i.project_id`;

  // 物の SET の並び（patch の欄 → 列）。status は completed_at も、recur は 3 つの列、archived は archived_at
  // UPDATE items i … FROM projects p の中で使うので、右辺の列は全部 i. で修飾する（archived_at は両方の表にあり、修飾が無いと DB が断る）。
  // SET の左辺は更新する表の列なので修飾しない（Postgres は左辺の修飾を受けない）
  function itemSets(patch, P) {
    const sets = [];
    for (const [k, [col, cast]] of Object.entries(ITEM_COLS)) if (Object.hasOwn(patch, k)) sets.push(`${col} = ${P.p(patch[k] ?? (k === 'note' || k === 'location' || k === 'aiHint' ? '' : null), cast)}`);
    if (Object.hasOwn(patch, 'status')) { const s = P.p(patch.status, 'text'); sets.push(`status = ${s}`, `completed_at = CASE WHEN ${s} = 'done' THEN COALESCE(i.completed_at, now()) ELSE NULL END`); }
    if (Object.hasOwn(patch, 'recur')) {
      const r = patch.recur;
      sets.push(`recur_freq = ${P.p(r ? r.freq : null, 'text')}`, `recur_every = ${P.p(r ? r.every ?? 1 : 1, 'int')}`, `recur_until = ${P.p(r ? r.until ?? null : null, 'text')}`);
    }
    if (Object.hasOwn(patch, 'archived')) sets.push(patch.archived ? 'archived_at = COALESCE(i.archived_at, now())' : 'archived_at = NULL');
    return sets;
  }

  const store = {
    namespace: ns,

    // ---- 読む（第 1 引数は scope。where は $1・$2） ----
    async listProjects(scope) {
      const P = params(scope.params);
      return (await q(`SELECT ${PROJECT_COLS}, ${ROLE(scope)} AS role FROM ${T('projects')} p WHERE ${W(scope)} ORDER BY p.is_inbox DESC, p.sort_key, p.created_at, p.id LIMIT 2000`, P.vals)).map(mapProject);
    },
    async getProject(scope, projectId) {
      const P = params(scope.params);
      return mapProject((await q(`SELECT ${PROJECT_COLS}, ${ROLE(scope)} AS role FROM ${T('projects')} p WHERE p.id = ${P.p(projectId)} AND ${W(scope)}`, P.vals))[0]) || null;
    },
    async getInbox(scope) {
      const P = params(scope.params);
      return mapProject((await q(`SELECT ${PROJECT_COLS}, ${ROLE(scope)} AS role FROM ${T('projects')} p WHERE p.is_inbox AND p.owner_user_id = $1 AND ${W(scope)}`, P.vals))[0]) || null;
    },
    async projectShares(scope, projectIds) {
      const ids = csvIds(projectIds); if (!ids.length) return [];
      const P = params(scope.params);
      return (await q(`SELECT s.project_id, s.user_id, s.role FROM ${T('project_shares')} s JOIN ${T('projects')} p ON p.id = s.project_id WHERE p.id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND ${W(scope)} ORDER BY s.created_at, s.user_id LIMIT 5000`, P.vals)).map(mapShare);
    },
    // そのプロジェクトの木の全部の行（しまった物も。5,000 件まで）
    async projectTree(scope, projectId, { withNote = false } = {}) {
      const P = params(scope.params);
      return (await q(`SELECT ${itemCols(withNote)}, ${ROLE(scope)} AS role FROM ${ITEM_FROM} WHERE p.id = ${P.p(projectId)} AND ${W(scope)} ORDER BY i.sort_key, i.created_at, i.id LIMIT 5000`, P.vals)).map(mapItem);
    },
    // 見える全部のプロジェクトの行（「すべて」・今日・カレンダー・書き出し）。projectIds で絞れる
    async listItems(scope, { projectIds = null, withNote = false, limit = 20000 } = {}) {
      const P = params(scope.params);
      let extra = '';
      if (projectIds) { const ids = csvIds(projectIds); if (!ids.length) return []; extra = ` AND p.id = ANY(string_to_array(${P.p(ids.join(','))}, ','))`; }
      return (await q(`SELECT ${itemCols(withNote)}, ${ROLE(scope)} AS role FROM ${ITEM_FROM} WHERE ${W(scope)}${extra} ORDER BY i.project_id, i.sort_key, i.created_at, i.id LIMIT ${P.p(Math.min(Math.max(1, limit | 0), 20000), 'int')}`, P.vals)).map(mapItem);
    },
    async getItem(scope, itemId) {
      const P = params(scope.params);
      const r = (await q(`SELECT ${itemCols(true)}, ${ROLE(scope)} AS role, p.name AS project_name, p.is_inbox AS project_inbox FROM ${ITEM_FROM} WHERE i.id = ${P.p(itemId)} AND ${W(scope)}`, P.vals))[0];
      if (!r) return null;
      const item = mapItem(r);
      return { item, role: item.role, project: { id: item.projectId, ownerUserId: r.project_owner, name: r.project_name, isInbox: !!r.project_inbox } };
    },
    async getItems(scope, itemIds, { withNote = false } = {}) {
      const ids = csvIds(itemIds); if (!ids.length) return [];
      const P = params(scope.params);
      return (await q(`SELECT ${itemCols(withNote)}, ${ROLE(scope)} AS role FROM ${ITEM_FROM} WHERE i.id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND ${W(scope)} LIMIT 5000`, P.vals)).map(mapItem);
    },
    // 繰り返しの回（元の id と回の日付）で 1 件
    async getOccurrence(scope, originId, date) {
      const P = params(scope.params);
      return mapItem((await q(`SELECT ${itemCols(false)}, ${ROLE(scope)} AS role FROM ${ITEM_FROM} WHERE i.recur_origin_id = ${P.p(originId)} AND i.recur_date = ${P.p(date)} AND ${W(scope)}`, P.vals))[0]) || null;
    },
    // 見える物の行に付いている物を数えるためのラベル。持ち主（見えるプロジェクトの持ち主）の集まり。writable = その持ち主のプロジェクトに書ける
    async labelsOfOwners(scope) {
      const P = params(scope.editParams);
      return (await q(`SELECT l.id, l.owner_user_id, l.name, l.color, l.archived_at, EXISTS (SELECT 1 FROM ${T('projects')} p WHERE p.owner_user_id = l.owner_user_id AND ${WE(scope)}) AS writable FROM ${T('labels')} l WHERE EXISTS (SELECT 1 FROM ${T('projects')} p WHERE p.owner_user_id = l.owner_user_id AND ${W(scope)}) ORDER BY l.name, l.id LIMIT 3000`, P.vals)).map(mapLabel);
    },
    async itemLabels(scope, itemIds) {
      const ids = csvIds(itemIds); if (!ids.length) return [];
      const P = params(scope.params);
      return (await q(`SELECT il.item_id, il.label_id FROM ${T('item_labels')} il JOIN ${ITEM_FROM} ON i.id = il.item_id WHERE il.item_id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND ${W(scope)} LIMIT 20000`, P.vals)).map(r => ({ itemId: r.item_id, labelId: r.label_id }));
    },
    // 自分の集まりの 1 つ（ラベルを変えるのは持ち主だけ）
    async ownLabel(scope, labelId) {
      return mapLabel((await q(`SELECT l.id, l.owner_user_id, l.name, l.color, l.archived_at FROM ${T('labels')} l WHERE l.id = $2 AND l.owner_user_id = $1`, [scope.userId, labelId]))[0]) || null;
    },
    async ownLabelByName(scope, name) {
      return mapLabel((await q(`SELECT l.id, l.owner_user_id, l.name, l.color, l.archived_at FROM ${T('labels')} l WHERE l.name = $2 AND l.owner_user_id = $1`, [scope.userId, name]))[0]) || null;
    },
    // コメントは追記のみ。本体の更新日時や編集の競合判定には影響させない。
    async commentStats(scope, itemIds) {
      const ids = csvIds(itemIds); if (!ids.length) return new Map();
      const P = params(scope.params);
      const rows = await q(`SELECT c.item_id, count(*) AS n, max(c.created_at) AS latest,
        (SELECT count(*) FROM ${T('item_events')} e WHERE e.item_id = c.item_id AND e.project_id = p.id AND e.action = 'comment') AS recorded
        FROM ${T('item_comments')} c JOIN ${ITEM_FROM} ON i.id = c.item_id WHERE c.item_id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND ${W(scope)} GROUP BY c.item_id, p.id`, P.vals);
      return new Map(rows.map(r => [r.item_id, { revision: String(r.n) + "/" + String(r.recorded), latest: iso(r.latest) }]));
    },
    async comments(scope, itemId, { offset = 0, limit = 100, newest = false } = {}) {
      const P = params(scope.params);
      const events = newest ? `LEFT JOIN ${T('item_events')} e ON e.project_id = p.id AND e.item_id = i.id AND e.action = 'comment' AND e.new_value->>'commentId' = c.id` : '';
      return (await q(`SELECT c.id, c.item_id, c.author_user_id, c.via, c.body, c.mentions, c.created_at FROM ${T('item_comments')} c JOIN ${ITEM_FROM} ON i.id = c.item_id ${events} WHERE c.item_id = ${P.p(itemId)} AND ${W(scope)} ORDER BY ${newest ? 'c.created_at DESC, e.seq DESC NULLS LAST, c.id DESC' : 'c.created_at, c.id'} OFFSET ${P.p(offset, 'int')} LIMIT ${P.p(limit, 'int')}`, P.vals)).map(mapComment);
    },
    // 全部の切れが届いた・外していない添付
    async files(scope, itemId) {
      const P = params(scope.params);
      return (await q(`SELECT f.id, f.item_id, f.kind, f.name, f.url, f.mime, f.size_bytes, f.chunk_total, f.added_by, f.complete_at, f.removed_at, f.created_at FROM ${T('item_files')} f JOIN ${ITEM_FROM} ON i.id = f.item_id WHERE f.item_id = ${P.p(itemId)} AND f.complete_at IS NOT NULL AND f.removed_at IS NULL AND ${W(scope)} ORDER BY f.created_at, f.id LIMIT 500`, P.vals)).map(mapFile);
    },
    // 添付の行 1 つ（途中の物も。役と物の担当つき）
    async fileRow(scope, fileId) {
      const P = params(scope.params);
      return mapFile((await q(`SELECT f.id, f.item_id, f.kind, f.name, f.url, f.mime, f.size_bytes, f.chunk_total, f.added_by, f.complete_at, f.removed_at, f.created_at, i.project_id, i.assignee_user_id, p.owner_user_id AS project_owner, ${ROLE(scope)} AS role FROM ${T('item_files')} f JOIN ${ITEM_FROM} ON i.id = f.item_id WHERE f.id = ${P.p(fileId)} AND ${W(scope)}`, P.vals))[0]) || null;
    },
    async fileChunk(scope, fileId, seq) {
      const P = params(scope.params);
      const r = (await q(`SELECT c.seq, c.bytes, c.body FROM ${T('file_chunks')} c JOIN ${T('item_files')} f ON f.id = c.file_id JOIN ${ITEM_FROM} ON i.id = f.item_id WHERE c.file_id = ${P.p(fileId)} AND c.seq = ${P.p(seq, 'int')} AND f.complete_at IS NOT NULL AND f.removed_at IS NULL AND ${W(scope)}`, P.vals))[0];
      return r ? { seq: num(r.seq), bytes: num(r.bytes), body: r.body } : null;
    },
    async history(scope, itemId, { offset = 0, limit = 100 } = {}) {
      const P = params(scope.params);
      return (await q(`SELECT e.* FROM ${T('item_events')} e JOIN ${T('projects')} p ON p.id = e.project_id WHERE e.item_id = ${P.p(itemId)} AND ${W(scope)} ORDER BY e.seq DESC OFFSET ${P.p(offset, 'int')} LIMIT ${P.p(limit, 'int')}`, P.vals)).map(mapEvent);
    },
    async notes(scope, itemId) {
      const P = params(scope.params);
      return (await q(`SELECT n.id, n.item_id, n.kind, n.body, n.payload, n.state, n.source_issue_id, n.author_user_id, n.decided_by, n.decided_at, n.created_at FROM ${T('item_notes')} n JOIN ${ITEM_FROM} ON i.id = n.item_id WHERE n.item_id = ${P.p(itemId)} AND ${W(scope)} ORDER BY n.created_at, n.id LIMIT 500`, P.vals)).map(mapNote);
    },
    async getNote(scope, noteId) {
      const P = params(scope.params);
      return mapNote((await q(`SELECT n.id, n.item_id, n.kind, n.body, n.payload, n.state, n.source_issue_id, n.author_user_id, n.decided_by, n.decided_at, n.created_at FROM ${T('item_notes')} n JOIN ${ITEM_FROM} ON i.id = n.item_id WHERE n.id = ${P.p(noteId)} AND ${W(scope)}`, P.vals))[0]) || null;
    },
    async handoffs(scope, itemIds) {
      const ids = csvIds(itemIds); if (!ids.length) return [];
      const P = params(scope.params);
      return (await q(`SELECT h.* FROM ${T('handoffs')} h JOIN ${ITEM_FROM} ON i.id = h.item_id WHERE h.item_id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND ${W(scope)} ORDER BY h.created_at, h.id LIMIT 20000`, P.vals)).map(mapHandoff);
    },
    async handoffRow(scope, handoffId) {
      const P = params(scope.params);
      return mapHandoff((await q(`SELECT h.*, i.project_id, i.assignee_user_id, ${ROLE(scope)} AS role FROM ${T('handoffs')} h JOIN ${ITEM_FROM} ON i.id = h.item_id WHERE h.id = ${P.p(handoffId)} AND ${W(scope)}`, P.vals))[0]) || null;
    },
    // 開いている依頼（同じタスクに 1 つ）
    async openHandoff(scope, itemId) {
      const P = params(scope.params);
      return mapHandoff((await q(`SELECT h.* FROM ${T('handoffs')} h JOIN ${ITEM_FROM} ON i.id = h.item_id WHERE h.item_id = ${P.p(itemId)} AND h.state IN ('claimed', 'open') AND ${W(scope)}`, P.vals))[0]) || null;
    },
    // 本人のお知らせだけ
    async reminders(scope, itemIds) {
      const ids = csvIds(itemIds); if (!ids.length) return [];
      const P = params(scope.params);
      return (await q(`SELECT r.id, r.item_id, r.user_id, r.remind_at, r.minutes_before, r.removed_at, r.created_at FROM ${T('reminders')} r JOIN ${ITEM_FROM} ON i.id = r.item_id WHERE r.item_id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND r.user_id = $1 AND r.removed_at IS NULL AND ${W(scope)} ORDER BY r.created_at, r.id LIMIT 5000`, P.vals)).map(mapReminder);
    },
    async reminderFires(scope, reminderIds) {
      const ids = csvIds(reminderIds); if (!ids.length) return [];
      const P = params(scope.params);
      return (await q(`SELECT rf.reminder_id, rf.occurrence, rf.fired_at FROM ${T('reminder_fires')} rf JOIN ${T('reminders')} r ON r.id = rf.reminder_id JOIN ${ITEM_FROM} ON i.id = r.item_id WHERE rf.reminder_id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND r.user_id = $1 AND ${W(scope)} LIMIT 20000`, P.vals)).map(r => ({ reminderId: r.reminder_id, occurrence: r.occurrence, firedAt: iso(r.fired_at) }));
    },
    // 知らせの元の履歴: 今見える物の行と、自分が相手の公開の始まりと終わり
    async eventsFor(scope, { sinceSeq = 0, limit = 2000 } = {}) {
      const P = params(scope.params);
      return (await q(`SELECT e.* FROM ${T('item_events')} e JOIN ${T('projects')} p ON p.id = e.project_id WHERE e.seq > ${P.p(sinceSeq, 'bigint')} AND (${W(scope)} OR (e.target_user_id = $1 AND e.action IN ('share_add', 'share_end'))) ORDER BY e.seq LIMIT ${P.p(limit, 'int')}`, P.vals)).map(mapEvent);
    },
    // 自分の直前の操作（まだ戻していない・取り消しでない、いちばん新しい op）の履歴
    async lastOps(scope) {
      const P = params(scope.params);
      return (await q(`SELECT e.* FROM ${T('item_events')} e JOIN ${T('projects')} p ON p.id = e.project_id WHERE e.actor_user_id = $1 AND e.undone_at IS NULL AND ${W(scope)} AND e.op_id = (SELECT e2.op_id FROM ${T('item_events')} e2 JOIN ${T('projects')} p2 ON p2.id = e2.project_id WHERE e2.actor_user_id = $1 AND e2.undone_at IS NULL AND e2.action <> 'undo' AND ${W(scope, 'p2')} ORDER BY e2.seq DESC LIMIT 1) ORDER BY e.seq LIMIT 3000`, P.vals)).map(mapEvent);
    },
    // その物の、seq より後の履歴（だれの物でも。見える物だけ）
    async eventsAfter(scope, itemIds, afterSeq) {
      const ids = csvIds(itemIds); if (!ids.length) return [];
      const P = params(scope.params);
      return (await q(`SELECT e.* FROM ${T('item_events')} e JOIN ${T('projects')} p ON p.id = e.project_id WHERE e.item_id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND e.seq > ${P.p(afterSeq, 'bigint')} AND ${W(scope)} ORDER BY e.seq LIMIT 3000`, P.vals)).map(mapEvent);
    },

    // ---- 人の行（user_id = 決めた人） ----
    async usedBytes(userId) {
      return Number((await q(`SELECT COALESCE(sum(f.size_bytes), 0)::bigint AS n FROM ${T('item_files')} f WHERE f.added_by = $1 AND f.kind = 'file' AND f.removed_at IS NULL`, [userId]))[0]?.n || 0);
    },
    async savedFilters(userId) {
      return (await q(`SELECT id, name, filter, created_at, updated_at FROM ${T('saved_filters')} WHERE user_id = $1 ORDER BY name, id LIMIT 200`, [userId])).map(mapFilter);
    },
    async savedFilterByName(userId, name) {
      return mapFilter((await q(`SELECT id, name, filter, created_at, updated_at FROM ${T('saved_filters')} WHERE user_id = $1 AND name = $2`, [userId, name]))[0]) || null;
    },
    async getOp(userId, opId) {
      return mapOp((await q(`SELECT * FROM ${T('ops')} WHERE user_id = $1 AND op_id = $2`, [userId, opId]))[0]) || null;
    },
    // 人ごとの覚え。連携元の識別子と状態だけを残し、本文は置かない。
    // 会社単位のスナップショット。遅れて終わった前回の処理は新版を上書きしない。
    saveAssignments: (id, value) => x(`INSERT INTO ${T('tick_state')} AS prev (user_id,key,value)
      VALUES ($1,'assignments',$2::jsonb) ON CONFLICT (user_id,key) DO UPDATE
      SET value=EXCLUDED.value,updated_at=now()
      WHERE (prev.value->>'at')::bigint <= (EXCLUDED.value->>'at')::bigint`, [id,JSON.stringify(value)]),
    async itemPlaces(userId) {
      const rows=await q(`SELECT key,value FROM ${T('tick_state')} WHERE user_id=$1 AND key LIKE 'place:%'`,[userId]);
      return new Map(rows.map(r=>[r.key.slice(6),js(r.value)?.companyId]));
    },
    async assignmentSnapshots() {
      return (await q(`SELECT value FROM ${T('tick_state')} WHERE key='assignments'`,[])).map(r=>js(r.value));
    },
    async workLinks(userId) {
      return (await q(`SELECT value FROM ${T('tick_state')} WHERE user_id = $1 AND key LIKE 'work:%'`, [userId])).map(r => js(r.value));
    },
    // 既存の引き渡しとの照合。本人がこの会社で作った、今も見えるものだけ。
    async sentHandoffs(scope, companyId) {
      const P = params(scope.params);
      return (await q(`SELECT h.item_id, h.issue_id FROM ${T('handoffs')} h JOIN ${ITEM_FROM} ON i.id = h.item_id WHERE h.by_user_id = $1 AND h.company_id = ${P.p(companyId)} AND h.issue_id IS NOT NULL AND ${W(scope)}`, P.vals))
        .map(r => ({ itemId: r.item_id, issueId: r.issue_id }));
    },
    async tickState(userId, key) {
      const r = (await q(`SELECT value, updated_at FROM ${T('tick_state')} WHERE user_id = $1 AND key = $2`, [userId, key]))[0];
      return r ? { value: js(r.value), updatedAt: iso(r.updated_at) } : null;
    },
    async getConfirm(userId, confirmId) {
      return mapConfirm((await q(`SELECT * FROM ${T('confirms')} WHERE user_id = $1 AND id = $2`, [userId, confirmId]))[0]) || null;
    },
    async talkOwner(issueId) {
      const r = (await q(`SELECT issue_id, company_id, user_id, day FROM ${T('talk_owners')} WHERE issue_id = $1`, [issueId]))[0];
      return r ? { issueId: r.issue_id, companyId: r.company_id, userId: r.user_id, day: r.day } : null;
    },
    // その会社・その人・その日の語りかけの課題（表の一意の鍵 company_id・user_id・day の 1 行。同じ日に 2 つ作らない鍵）
    async talkOf(companyId, userId, day) {
      const r = (await q(`SELECT issue_id FROM ${T('talk_owners')} WHERE company_id = $1 AND user_id = $2 AND day = $3`, [companyId, userId, day]))[0];
      return r ? r.issue_id : null;
    },

    // 決まった時刻のお知らせの行（鍵 = 会社・人・お知らせの id・対象日・出した日）
    async noticeFire(k) {
      const r = (await q(`SELECT state, issue_id, comment_marker, claimed_at, written_at FROM ${T('notice_fires')} WHERE company_id = $1 AND user_id = $2 AND notice_id = $3 AND target_day = $4 AND slot_day = $5`, [k.companyId, k.userId, k.noticeId, k.targetDay, k.slotDay]))[0];
      return r ? { state: r.state, issueId: r.issue_id ?? null, marker: r.comment_marker, claimedAt: iso(r.claimed_at), writtenAt: iso(r.written_at) } : null;
    },
    // 同じ対象日の、前に書き終えたお知らせ（noticeIds = 同じ話題の設定の id。この行そのものは除く）。いちばん新しい 1 つ
    // 秘書に出す一覧用: その人の直近の記録（新しい出した日から）
    async recentNoticeFires(companyId, userId, limit = 100) {
      const rs = await q(`SELECT notice_id, target_day, slot_day, state, written_at FROM ${T('notice_fires')} WHERE company_id = $1 AND user_id = $2 ORDER BY slot_day DESC, claimed_at DESC LIMIT $3`, [companyId, userId, limit]);
      return rs.map(r => ({ noticeId: r.notice_id, targetDay: r.target_day, slotDay: r.slot_day, state: r.state, writtenAt: r.written_at ? iso(r.written_at) : null }));
    },
    async previousNoticeFire({ companyId, userId, targetDay, noticeIds, exceptNoticeId, exceptSlotDay }) {
      const r = (await q(`SELECT notice_id, slot_day, issue_id, comment_marker, written_at FROM ${T('notice_fires')} WHERE company_id = $1 AND user_id = $2 AND target_day = $3 AND state = 'written' AND notice_id = ANY($4::text[]) AND NOT (notice_id = $5 AND slot_day = $6) ORDER BY written_at DESC LIMIT 1`, [companyId, userId, targetDay, noticeIds, exceptNoticeId, exceptSlotDay]))[0];
      return r ? { noticeId: r.notice_id, slotDay: r.slot_day, issueId: r.issue_id ?? null, marker: r.comment_marker, writtenAt: iso(r.written_at) } : null;
    },

    // ---- 書く（rowCount を返す） ----
    // 操作の id を取る。started の間の result は { plan }、finished で { answer }
    claimOp: (userId, opId, kind, via = 'screen', plan = null) => x(`INSERT INTO ${T('ops')} (user_id, op_id, kind, via, result) VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (user_id, op_id) DO NOTHING`, [userId, opId, kind, via, JSON.stringify({ plan })]),
    // 書き途中のまま止まった操作を、送り直しの回が引き取る（before より前から動いていない物だけ。2 つが同時に引き取らない）
    retakeOp: (userId, opId, beforeIso) => x(`UPDATE ${T('ops')} SET updated_at = now() WHERE user_id = $1 AND op_id = $2 AND state = 'started' AND updated_at < $3::timestamptz`, [userId, opId, beforeIso]),
    finishOp: (userId, opId, result) => x(`UPDATE ${T('ops')} SET state = 'finished', result = $3::jsonb, updated_at = now() WHERE user_id = $1 AND op_id = $2`, [userId, opId, JSON.stringify(result ?? null)]),
    // 断った操作は同じ opId で送り直せるように放す（確かめの後の送り直し）
    releaseOp: (userId, opId) => x(`DELETE FROM ${T('ops')} WHERE user_id = $1 AND op_id = $2 AND state = 'started'`, [userId, opId]),
    // 書く前に、書く予定の履歴を置く（口の約束 5。止まった時に見張りが埋める）
    planOp: (userId, opId, plan) => x(`UPDATE ${T('ops')} SET result = $3::jsonb, updated_at = now() WHERE user_id = $1 AND op_id = $2 AND state = 'started'`, [userId, opId, JSON.stringify({ plan: plan ?? null })]),
    // 見張りだけ: 書き途中のまま止まった操作（人に結び付く中身は返さず、見張りの中で履歴を埋めるのに使う）
    async staleOps(beforeIso, limit = 200) {
      return (await q(`SELECT o.user_id, o.op_id, o.result, o.created_at FROM ${T('ops')} o WHERE o.state = 'started' AND o.updated_at < $1::timestamptz ORDER BY o.updated_at LIMIT ${Math.max(1, Math.min(500, limit | 0))}`, [beforeIso]))
        .map(r => ({ userId: r.user_id, opId: r.op_id, plan: r.result?.plan ?? null, createdAt: iso(r.created_at) }));
    },
    // 見張りだけ: その人がその時から後に書いた物の id（予定の履歴のうち、変更が本当に入った物だけを埋めるため）
    async touchedSince(itemIds, userId, sinceIso) {
      const ids = csvIds(itemIds); if (!ids.length) return [];
      return (await q(`SELECT i.id FROM ${T('items')} i WHERE i.id = ANY(string_to_array($1, ',')) AND i.updated_by = $2 AND i.updated_at >= $3::timestamptz LIMIT 5000`, [ids.join(','), userId, sinceIso])).map(r => r.id);
    },

    ensureInbox: (userId, id, name = 'Inbox') => x(`INSERT INTO ${T('projects')} (id, owner_user_id, name, is_inbox) VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING`, [id, userId, name]),
    insertProject: (scope, row) => x(`INSERT INTO ${T('projects')} (id, owner_user_id, name, color, is_template, sort_key, op_id) VALUES ($1, $2, $3, $4, $5::boolean, $6::float8, $7) ON CONFLICT DO NOTHING`, [row.id, scope.userId, row.name, row.color ?? '', !!row.isTemplate, row.sortKey ?? 0, row.opId ?? null]),
    // 持ち主だけ（見える条件と持ち主 = 本人の両方）
    patchProject(scope, projectId, patch) {
      const P = params(scope.params);
      const sets = [];
      if (Object.hasOwn(patch, 'name')) sets.push(`name = ${P.p(patch.name)}`);
      if (Object.hasOwn(patch, 'color')) sets.push(`color = ${P.p(patch.color ?? '')}`);
      if (Object.hasOwn(patch, 'sortKey')) sets.push(`sort_key = ${P.p(patch.sortKey, 'float8')}`);
      if (Object.hasOwn(patch, 'isTemplate')) sets.push(`is_template = ${P.p(!!patch.isTemplate, 'boolean')}`);
      if (Object.hasOwn(patch, 'archived')) sets.push(patch.archived ? 'archived_at = COALESCE(p.archived_at, now())' : 'archived_at = NULL');
      if (!sets.length) throw new Error('tasks store: nothing to change');
      return x(`UPDATE ${T('projects')} p SET ${sets.join(', ')}, updated_at = now() WHERE p.id = ${P.p(projectId)} AND p.owner_user_id = $1 AND ${W(scope)}`, P.vals);
    },
    putShare(scope, projectId, userId, role) {
      const P = params(scope.params);
      return x(`INSERT INTO ${T('project_shares')} (project_id, owner_user_id, is_inbox, user_id, role) SELECT p.id, p.owner_user_id, p.is_inbox, ${P.p(userId)}, ${P.p(role)} FROM ${T('projects')} p WHERE p.id = ${P.p(projectId)} AND p.owner_user_id = $1 AND NOT p.is_inbox AND ${W(scope)} ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role, updated_at = now()`, P.vals);
    },
    endShare(scope, projectId, userId) {
      const P = params(scope.params);
      return x(`DELETE FROM ${T('project_shares')} s USING ${T('projects')} p WHERE s.project_id = p.id AND p.id = ${P.p(projectId)} AND s.user_id = ${P.p(userId)} AND p.owner_user_id = $1 AND ${W(scope)}`, P.vals);
    },
    // 公開をやめた相手が担当の物を担当なしに（ids は前に読んだ物）
    unassignUser(scope, projectId, userId, itemIds) {
      const ids = csvIds(itemIds); if (!ids.length) return 0;
      const P = params(scope.editParams);
      return x(`UPDATE ${T('items')} i SET assignee_user_id = NULL, updated_by = $1, updated_at = now() FROM ${T('projects')} p WHERE p.id = i.project_id AND p.id = ${P.p(projectId)} AND i.assignee_user_id = ${P.p(userId)} AND i.id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND ${WE(scope)}`, P.vals);
    },
    // 親・子・孫を 1 文で（子と親の結びは文の終わりに効く）。書けるプロジェクトの時だけ
    // asAssigneeOf: 繰り返しの次の回。元の物の担当（見るだけの公開でも）が完了にした時は、その人も次の回を足せる（状態を変えられた条件と同じ）
    insertItems(scope, projectId, rows, { via = 'screen', asAssigneeOf = null } = {}) {
      if (!rows?.length) return 0;
      const P = params(scope.editParams);
      const pid = P.p(projectId); const viaP = P.p(via);
      const origin = asAssigneeOf ? P.p(asAssigneeOf, 'text') : null;
      const may = origin ? `(${WE(scope)} OR (${W(scope)} AND EXISTS (SELECT 1 FROM ${T('items')} o WHERE o.id = ${origin} AND o.project_id = p.id AND o.assignee_user_id = $1)))` : WE(scope);
      const values = rows.map(r => `(${[
        P.p(r.id, 'text'), P.p(r.parentId ?? null, 'text'), P.p(r.kind || 'task', 'text'), P.p(r.title, 'text'), P.p(r.note ?? '', 'text'), P.p(r.status || 'todo', 'text'), P.p(r.priority || 'medium', 'text'),
        P.p(r.startDate ?? null, 'text'), P.p(r.dueDate ?? null, 'text'), P.p(r.dueTime ?? null, 'text'), P.p(r.startsAt ?? null, 'timestamptz'), P.p(r.endsAt ?? null, 'timestamptz'), P.p(!!r.allDay, 'boolean'), P.p(r.location ?? '', 'text'),
        P.p(r.assigneeUserId ?? null, 'text'), P.p(r.recur?.freq ?? null, 'text'), P.p(r.recur?.every ?? 1, 'int'), P.p(r.recur?.until ?? null, 'text'), P.p(r.recurOriginId ?? null, 'text'), P.p(r.recurDate ?? null, 'text'), P.p(r.sortKey ?? 0, 'float8'), P.p(r.suggestState === 'waiting' ? 'waiting' : 'none', 'text'),
      ].join(', ')})`);
      return x(`INSERT INTO ${T('items')} (id, project_id, parent_id, kind, title, note, status, priority, start_date, due_date, due_time, starts_at, ends_at, all_day, location, assignee_user_id, recur_freq, recur_every, recur_until, recur_origin_id, recur_date, sort_key, suggest_state, completed_at, created_by, created_via, updated_by) SELECT v.id, ${pid}, v.parent_id, v.kind, v.title, v.note, v.status, v.priority, v.start_date, v.due_date, v.due_time, v.starts_at, v.ends_at, v.all_day, v.location, v.assignee_user_id, v.recur_freq, v.recur_every, v.recur_until, v.recur_origin_id, v.recur_date, v.sort_key, v.suggest_state, CASE WHEN v.status = 'done' THEN now() ELSE NULL END, $1, ${viaP}, $1 FROM (VALUES ${values.join(', ')}) AS v(id, parent_id, kind, title, note, status, priority, start_date, due_date, due_time, starts_at, ends_at, all_day, location, assignee_user_id, recur_freq, recur_every, recur_until, recur_origin_id, recur_date, sort_key, suggest_state) WHERE EXISTS (SELECT 1 FROM ${T('projects')} p WHERE p.id = ${pid} AND ${may}) ON CONFLICT DO NOTHING`, P.vals);
    },
    // 書ける人（asAssignee: 見えるだけでも自分が担当の物。その時は状態だけ。ほかの欄が来たら投げる）
    // touch: 欄を変えずに updated_at・updated_by だけを進める（ラベルだけの変更。止まった時に見張りが予定の履歴を埋める目印）
    patchItem(scope, itemId, patch, { asAssignee = false, touch = false, attachAt } = {}) {
      const keys = Object.keys(patch || {});
      if (asAssignee && keys.some(k => k !== 'status')) throw new Error('tasks store: a person in charge with view only may change the status only');
      const P = params(scope.editParams);
      const sets = itemSets(patch || {}, P);
      if (!sets.length && !touch) throw new Error('tasks store: nothing to change');
      const cond = asAssignee ? `(${WE(scope)} OR (${W(scope)} AND i.assignee_user_id = $1))` : WE(scope);
      // ISO はミリ秒、DB はマイクロ秒。取得したミリ秒の範囲と親なしを同時に確認する。
      const stamp=attachAt ? P.p(attachAt,'timestamptz') : null;
      const orphan=stamp ? ` AND i.parent_id IS NULL AND i.updated_at >= ${stamp} AND i.updated_at < ${stamp} + interval '1 millisecond'` : '';
      return x(`UPDATE ${T('items')} i SET ${[...sets, 'updated_by = $1', 'updated_at = now()'].join(', ')} FROM ${T('projects')} p WHERE p.id = i.project_id AND i.id = ${P.p(itemId)} AND ${cond}${orphan}`, P.vals);
    },
    // 木ごと別のプロジェクトへ（全部の行を 1 文で。元と先の両方に書ける時だけ）
    moveTree(scope, itemIds, srcProjectId, dstProjectId, rootId, rootParentId = null) {
      const ids = csvIds(itemIds); if (!ids.length) return 0;
      const P = params(scope.editParams);
      const root = P.p(rootId, 'text'); const rootParent = P.p(rootParentId, 'text');
      return x(`UPDATE ${T('items')} i SET project_id = q.id, parent_id = CASE WHEN i.id = ${root} THEN ${rootParent} ELSE i.parent_id END, updated_by = $1, updated_at = now() FROM ${T('projects')} p, ${T('projects')} q WHERE i.id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND i.project_id = p.id AND p.id = ${P.p(srcProjectId)} AND q.id = ${P.p(dstProjectId)} AND ${WE(scope, 'p')} AND ${WE(scope, 'q')}`, P.vals);
    },
    // ラベルを付ける（ラベルの持ち主 = プロジェクトの持ち主の物だけ）。pairs: [[itemId, labelId], ...]
    addLabels(scope, pairs) {
      const list = (pairs || []).filter(([i, l]) => typeof i === 'string' && typeof l === 'string');
      if (!list.length) return 0;
      const P = params(scope.editParams);
      const values = list.map(([i, l]) => `(${P.p(i, 'text')}, ${P.p(l, 'text')})`).join(', ');
      return x(`INSERT INTO ${T('item_labels')} (item_id, label_id) SELECT v.item_id, v.label_id FROM (VALUES ${values}) AS v(item_id, label_id) JOIN ${T('items')} i ON i.id = v.item_id JOIN ${T('projects')} p ON p.id = i.project_id JOIN ${T('labels')} l ON l.id = v.label_id AND l.owner_user_id = p.owner_user_id WHERE ${WE(scope)} ON CONFLICT DO NOTHING`, P.vals);
    },
    removeLabels(scope, itemIds, labelIds) {
      const ids = csvIds(itemIds); const ls = csvIds(labelIds); if (!ids.length || !ls.length) return 0;
      const P = params(scope.editParams);
      return x(`DELETE FROM ${T('item_labels')} il USING ${T('items')} i, ${T('projects')} p WHERE il.item_id = i.id AND p.id = i.project_id AND i.id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND il.label_id = ANY(string_to_array(${P.p(ls.join(','))}, ',')) AND ${WE(scope)}`, P.vals);
    },
    async setLabels(scope, itemId, add = [], remove = []) {
      const ids = Array.isArray(itemId) ? itemId : [itemId];
      const a = await store.addLabels(scope, ids.flatMap(i => (add || []).map(l => [i, l])));
      const r = await store.removeLabels(scope, ids, remove || []);
      return a + r;
    },
    // 移した先の持ち主の集まりに無いラベルを外す
    dropForeignLabels(scope, itemIds) {
      const ids = csvIds(itemIds); if (!ids.length) return 0;
      const P = params(scope.editParams);
      return x(`DELETE FROM ${T('item_labels')} il USING ${T('items')} i, ${T('projects')} p, ${T('labels')} l WHERE il.item_id = i.id AND p.id = i.project_id AND l.id = il.label_id AND l.owner_user_id <> p.owner_user_id AND i.id = ANY(string_to_array(${P.p(ids.join(','))}, ',')) AND ${WE(scope)}`, P.vals);
    },
    insertComment(scope, row, { asAssignee = false, via = 'screen' } = {}) {
      const P = params(scope.editParams);
      const cond = asAssignee ? `(${WE(scope)} OR (${W(scope)} AND i.assignee_user_id = $1))` : WE(scope);
      return x(`INSERT INTO ${T('item_comments')} (id, item_id, author_user_id, via, body, mentions) SELECT ${P.p(row.id)}, i.id, $1, ${P.p(via)}, ${P.p(row.body)}, ${P.p(JSON.stringify(row.mentions || []), 'jsonb')} FROM ${ITEM_FROM} WHERE i.id = ${P.p(row.itemId)} AND ${cond} ON CONFLICT DO NOTHING`, P.vals);
    },
    // 添付の行（ファイルは complete_at なし・URL はすぐ complete）
    insertFile(scope, row) {
      const P = params(scope.editParams);
      const kind = P.p(row.kind, 'text');
      return x(`INSERT INTO ${T('item_files')} (id, item_id, kind, name, url, mime, size_bytes, chunk_total, added_by, complete_at) SELECT ${P.p(row.id)}, i.id, ${kind}, ${P.p(row.name)}, ${P.p(row.url ?? null, 'text')}, ${P.p(row.mime ?? '')}, ${P.p(row.size ?? 0, 'bigint')}, ${P.p(row.chunks ?? 0, 'int')}, $1, CASE WHEN ${kind} = 'url' THEN now() ELSE NULL END FROM ${ITEM_FROM} WHERE i.id = ${P.p(row.itemId)} AND ${WE(scope)} ON CONFLICT DO NOTHING`, P.vals);
    },
    // 切れ（足した人だけ・まだ揃っていない添付だけ）。同じ切れの 2 回目は何もしない
    putChunk(scope, fileId, seq, bytes, body) {
      const P = params(scope.editParams);
      return x(`INSERT INTO ${T('file_chunks')} (file_id, seq, bytes, body) SELECT f.id, ${P.p(seq, 'int')}, ${P.p(bytes, 'int')}, ${P.p(body)} FROM ${T('item_files')} f JOIN ${ITEM_FROM} ON i.id = f.item_id WHERE f.id = ${P.p(fileId)} AND f.added_by = $1 AND f.kind = 'file' AND f.complete_at IS NULL AND f.removed_at IS NULL AND ${WE(scope)} ON CONFLICT (file_id, seq) DO NOTHING`, P.vals);
    },
    completeFile(scope, fileId) {
      const P = params(scope.editParams);
      return x(`UPDATE ${T('item_files')} f SET complete_at = now() FROM ${T('items')} i, ${T('projects')} p WHERE f.id = ${P.p(fileId)} AND i.id = f.item_id AND p.id = i.project_id AND f.added_by = $1 AND f.complete_at IS NULL AND f.removed_at IS NULL AND (SELECT count(*) FROM ${T('file_chunks')} c WHERE c.file_id = f.id) = f.chunk_total AND ${WE(scope)}`, P.vals);
    },
    // 外す（持ち主は全部・編集の相手は自分が足した物だけ）
    removeFile(scope, fileId) {
      const P = params(scope.editParams);
      return x(`UPDATE ${T('item_files')} f SET removed_at = now() FROM ${T('items')} i, ${T('projects')} p WHERE f.id = ${P.p(fileId)} AND i.id = f.item_id AND p.id = i.project_id AND f.removed_at IS NULL AND (p.owner_user_id = $1 OR f.added_by = $1) AND ${WE(scope)}`, P.vals);
    },
    // 履歴（変更の文が条件を通った後に書く。id は opId から決まる）
    // 物の欄を変えた履歴の時刻は、その物の updated_at にそろえる。別の文で書くので now() だと数 ms 後になり、
    // その版を見て変えた人を「後からほかの人が変えた」と誤って断る（lib/history.mjs の laterByOther）
    insertEvents(rows) {
      const list = (rows || []).filter(Boolean);
      if (!list.length) return 0;
      const P = params();
      const at = e => (e.itemId && changesItem(e.action) ? `COALESCE((SELECT i.updated_at FROM ${T('items')} i WHERE i.id = ${P.p(e.itemId, 'text')}), now())` : 'now()');
      const values = list.map(e => `(${[P.p(e.id), P.p(e.opId), P.p(e.projectId), P.p(e.itemId ?? null, 'text'), P.p(e.actorUserId), P.p(e.via || 'screen'), P.p(e.action), P.p(e.oldValue == null ? null : JSON.stringify(e.oldValue), 'jsonb'), P.p(e.newValue == null ? null : JSON.stringify(e.newValue), 'jsonb'), P.p(e.targetUserId ?? null, 'text'), at(e)].join(', ')})`);
      return x(`INSERT INTO ${T('item_events')} (id, op_id, project_id, item_id, actor_user_id, via, action, old_value, new_value, target_user_id, created_at) VALUES ${values.join(', ')} ON CONFLICT (id) DO NOTHING`, P.vals);
    },
    markUndone(scope, eventIds) {
      const ids = csvIds(eventIds); if (!ids.length) return 0;
      return x(`UPDATE ${T('item_events')} SET undone_at = now() WHERE actor_user_id = $1 AND id = ANY(string_to_array($2, ',')) AND undone_at IS NULL`, [scope.userId, ids.join(',')]);
    },
    // ラベル（持ち主の集まり。作る・変えるのは持ち主だけ）
    insertLabel: (scope, row) => x(`INSERT INTO ${T('labels')} (id, owner_user_id, name, color) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [row.id, scope.userId, row.name, row.color ?? '']),
    patchLabel(scope, labelId, patch) {
      const P = params([scope.userId]);
      const sets = [];
      if (Object.hasOwn(patch, 'name')) sets.push(`name = ${P.p(patch.name)}`);
      if (Object.hasOwn(patch, 'color')) sets.push(`color = ${P.p(patch.color ?? '')}`);
      if (Object.hasOwn(patch, 'archived')) sets.push(patch.archived ? 'archived_at = COALESCE(archived_at, now())' : 'archived_at = NULL');
      if (!sets.length) throw new Error('tasks store: nothing to change');
      return x(`UPDATE ${T('labels')} SET ${sets.join(', ')}, updated_at = now() WHERE id = ${P.p(labelId)} AND owner_user_id = $1`, P.vals);
    },
    saveFilter: (userId, row) => x(`INSERT INTO ${T('saved_filters')} (id, user_id, name, filter) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (user_id, name) DO UPDATE SET filter = EXCLUDED.filter, updated_at = now()`, [row.id, userId, row.name, JSON.stringify(row.filter || {})]),
    removeFilter: (userId, filterId) => x(`DELETE FROM ${T('saved_filters')} WHERE user_id = $1 AND id = $2`, [userId, filterId]),
    // 時刻のお知らせ（知らせる相手は本人・書ける物だけ）
    putReminder(scope, row) {
      const P = params(scope.editParams);
      return x(`INSERT INTO ${T('reminders')} (id, item_id, user_id, remind_at, minutes_before) SELECT ${P.p(row.id)}, i.id, $1, ${P.p(row.remindAt ?? null, 'timestamptz')}, ${P.p(row.minutesBefore ?? null, 'int')} FROM ${ITEM_FROM} WHERE i.id = ${P.p(row.itemId)} AND ${WE(scope)} ON CONFLICT DO NOTHING`, P.vals);
    },
    removeReminder(scope, reminderId) {
      const P = params(scope.params);
      return x(`UPDATE ${T('reminders')} r SET removed_at = now() FROM ${T('items')} i, ${T('projects')} p WHERE r.id = ${P.p(reminderId)} AND i.id = r.item_id AND p.id = i.project_id AND r.user_id = $1 AND r.removed_at IS NULL AND ${W(scope)}`, P.vals);
    },
    fireReminder(scope, reminderId, occurrence = '') {
      const P = params(scope.params);
      return x(`INSERT INTO ${T('reminder_fires')} (reminder_id, occurrence) SELECT r.id, ${P.p(occurrence ?? '')} FROM ${T('reminders')} r JOIN ${ITEM_FROM} ON i.id = r.item_id WHERE r.id = ${P.p(reminderId)} AND r.user_id = $1 AND ${W(scope)} ON CONFLICT DO NOTHING`, P.vals);
    },
    // AI の担当に渡す: 開いている行は 1 つ（取れた回だけが課題を作る）
    claimHandoff(scope, row) {
      const P = params(scope.editParams);
      return x(`INSERT INTO ${T('handoffs')} (id, item_id, company_id, agent_id, by_user_id, via, state) SELECT ${P.p(row.id)}, i.id, ${P.p(row.companyId)}, ${P.p(row.agentId)}, $1, ${P.p(row.via || 'screen')}, 'claimed' FROM ${ITEM_FROM} WHERE i.id = ${P.p(row.itemId)} AND i.kind = 'task' AND ${WE(scope)} ON CONFLICT DO NOTHING`, P.vals);
    },
    setHandoff(scope, handoffId, patch, { asAssignee = false } = {}) {
      const P = params(scope.editParams);
      const sets = [];
      if (Object.hasOwn(patch, 'state')) sets.push(`state = ${P.p(patch.state)}`);
      if (Object.hasOwn(patch, 'issueId')) sets.push(`issue_id = ${P.p(patch.issueId ?? null, 'text')}`);
      if (Object.hasOwn(patch, 'result')) sets.push(`result = ${P.p(patch.result ?? '')}`);
      if (patch.seen) sets.push('seen_at = COALESCE(h.seen_at, now())');
      if (patch.closed) sets.push('closed_at = COALESCE(h.closed_at, now())');
      if (!sets.length) throw new Error('tasks store: nothing to change');
      const cond = asAssignee ? `(${WE(scope)} OR (${W(scope)} AND i.assignee_user_id = $1))` : WE(scope);
      return x(`UPDATE ${T('handoffs')} h SET ${sets.join(', ')} FROM ${T('items')} i, ${T('projects')} p WHERE h.id = ${P.p(handoffId)} AND i.id = h.item_id AND p.id = i.project_id AND ${cond}`, P.vals);
    },
    // 見張りだけ: その会社で開いている・取りかけの依頼（人の回とは別に、会社ごとに拾う。中身は返さず、id と持ち主だけ）
    async companyHandoffs(companyId, limit = 500) {
      return (await q(`SELECT h.id, h.item_id, h.company_id, h.issue_id, h.by_user_id, h.state, h.created_at, p.owner_user_id AS project_owner FROM ${T('handoffs')} h JOIN ${T('items')} i ON i.id = h.item_id JOIN ${T('projects')} p ON p.id = i.project_id WHERE h.company_id = $1 AND h.state IN ('claimed', 'open') ORDER BY h.created_at LIMIT ${Math.max(1, Math.min(2000, limit | 0))}`, [companyId]))
        .map(r => ({ id: r.id, itemId: r.item_id, companyId: r.company_id, issueId: r.issue_id ?? null, byUserId: r.by_user_id, state: r.state, createdAt: iso(r.created_at), ownerUserId: r.project_owner }));
    },
    // AI の答え・提案・印（見える物に）・取り入れる / いらない
    insertNote(scope, row) {
      const P = params(scope.params);
      return x(`INSERT INTO ${T('item_notes')} (id, item_id, kind, body, payload, source_issue_id, author_user_id) SELECT ${P.p(row.id)}, i.id, ${P.p(row.kind)}, ${P.p(row.body)}, ${P.p(row.payload == null ? null : JSON.stringify(row.payload), 'jsonb')}, ${P.p(row.sourceIssueId ?? null, 'text')}, $1 FROM ${ITEM_FROM} WHERE i.id = ${P.p(row.itemId)} AND ${W(scope)} ON CONFLICT DO NOTHING`, P.vals);
    },
    decideNote(scope, noteId, decision) {
      const P = params(scope.params);
      return x(`UPDATE ${T('item_notes')} n SET state = ${P.p(decision)}, decided_by = $1, decided_at = now() FROM ${T('items')} i, ${T('projects')} p WHERE n.id = ${P.p(noteId)} AND i.id = n.item_id AND p.id = i.project_id AND n.state = 'open' AND ${W(scope)}`, P.vals);
    },
    // 秘書の口の確かめ待ち（人の行）
    openConfirm: (userId, row) => x(`INSERT INTO ${T('confirms')} (id, user_id, issue_id, kind, payload, expires_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz) ON CONFLICT DO NOTHING`, [row.id, userId, row.issueId, row.kind, JSON.stringify(row.payload ?? {}), row.expiresAt]),
    decideConfirm: (userId, confirmId, answer, nowIso) => x(`UPDATE ${T('confirms')} SET state = $3, decided_at = now() WHERE user_id = $1 AND id = $2 AND state = 'open' AND expires_at > $4::timestamptz`, [userId, confirmId, answer, nowIso]),
    // 決まった時刻のお知らせの 1 回保証（表の一意 company_id・user_id・notice_id・target_day・slot_day）。取れた回（1）だけが書く
    // 古い記録を消す（対象日が beforeDay より前の行。written も、止まったままの claimed・commented も）
    sweepNoticeFires: (companyId, userId, beforeDay) => x(`DELETE FROM ${T('notice_fires')} WHERE company_id = $1 AND user_id = $2 AND target_day < $3`, [companyId, userId, beforeDay]),
    claimNoticeFire: row => x(`INSERT INTO ${T('notice_fires')} (company_id, user_id, notice_id, target_day, slot_day, comment_marker, claimed_at) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz) ON CONFLICT DO NOTHING`, [row.companyId, row.userId, row.noticeId, row.targetDay, row.slotDay, row.marker, row.claimedAt]),
    // 取ったまま止まった行を取り直す（claimed_at が読んだ時のままの時だけ。2 つの回が同時に取り直さない）
    retakeNoticeFire: (k, oldClaimedAt, newClaimedAt) => x(`UPDATE ${T('notice_fires')} SET claimed_at = $6::timestamptz WHERE company_id = $1 AND user_id = $2 AND notice_id = $3 AND target_day = $4 AND slot_day = $5 AND state IN ('claimed', 'commented') AND claimed_at = $7::timestamptz`, [k.companyId, k.userId, k.noticeId, k.targetDay, k.slotDay, newClaimedAt, oldClaimedAt]),
    // 材料は書いた（起こしはまだ）。課題の id を残す
    commentNoticeFire: (k, issueId) => x(`UPDATE ${T('notice_fires')} SET state = 'commented', issue_id = $6 WHERE company_id = $1 AND user_id = $2 AND notice_id = $3 AND target_day = $4 AND slot_day = $5 AND state IN ('claimed', 'commented')`, [k.companyId, k.userId, k.noticeId, k.targetDay, k.slotDay, issueId ?? null]),
    finishNoticeFire: (k, issueId, writtenAt) => x(`UPDATE ${T('notice_fires')} SET state = 'written', issue_id = $6, written_at = $7::timestamptz WHERE company_id = $1 AND user_id = $2 AND notice_id = $3 AND target_day = $4 AND slot_day = $5 AND state IN ('claimed', 'commented')`, [k.companyId, k.userId, k.noticeId, k.targetDay, k.slotDay, issueId ?? null, writtenAt]),
    recordTalk: row => x(`INSERT INTO ${T('talk_owners')} (issue_id, company_id, user_id, day) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [row.issueId, row.companyId, row.userId, row.day]),
    setTickState: (userId, key, value) => x(`INSERT INTO ${T('tick_state')} (user_id, key, value) VALUES ($1, $2, $3::jsonb) ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [userId, key, JSON.stringify(value ?? null)]),
    // 見張りの片付け（人に結び付かない・中身を返さない）: 1 日たっても揃わない添付の切れを消し、行を外した印にする
    sweepStaleChunks: beforeIso => x(`DELETE FROM ${T('file_chunks')} c USING ${T('item_files')} f WHERE c.file_id = f.id AND f.complete_at IS NULL AND f.created_at < $1::timestamptz`, [beforeIso]),
    sweepStaleFiles: beforeIso => x(`UPDATE ${T('item_files')} SET removed_at = now() WHERE complete_at IS NULL AND removed_at IS NULL AND kind = 'file' AND created_at < $1::timestamptz`, [beforeIso]),
  };
  return store;
}
