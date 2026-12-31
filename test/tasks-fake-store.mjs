// 予定とタスク: 試験用のメモリの上の store（src/store.mjs と同じ関数の名前と答えの形）。SQL は解釈しない。
// 見える・書けるは、本物の文と同じく scope の行の判定（scope.role）で決める。呼ばれた時の人（scope.userId）を全部記録する。
import { changesItem } from '../plugins/tasks/src/lib/history.mjs';
const clone = v => (v == null ? v : structuredClone(v));
const SCOPE_FIRST = new Set(['insertNote', 'getNote', 'decideNote', 'fireReminder', 'reminderFires', 'eventsFor', 'listProjects', 'getProject', 'getInbox', 'projectShares', 'projectTree', 'listItems', 'getItem', 'getItems', 'getOccurrence', 'labelsOfOwners', 'itemLabels', 'ownLabel', 'ownLabelByName', 'commentStats', 'comments', 'files', 'fileRow', 'fileChunk', 'history', 'notes', 'handoffs', 'handoffRow', 'openHandoff', 'reminders', 'lastOps', 'eventsAfter', 'insertProject', 'patchProject', 'putShare', 'endShare', 'unassignUser', 'insertItems', 'patchItem', 'moveTree', 'addLabels', 'removeLabels', 'setLabels', 'dropForeignLabels', 'insertComment', 'insertFile', 'putChunk', 'completeFile', 'removeFile', 'markUndone', 'insertLabel', 'patchLabel', 'putReminder', 'removeReminder', 'claimHandoff', 'setHandoff']);
const USER_FIRST = new Set(['openConfirm', 'getConfirm', 'decideConfirm', 'tickState', 'setTickState', 'usedBytes', 'savedFilters', 'savedFilterByName', 'getOp', 'claimOp', 'retakeOp', 'finishOp', 'releaseOp', 'planOp', 'ensureInbox', 'saveFilter', 'removeFilter']);

SCOPE_FIRST.add('sentHandoffs');
USER_FIRST.add('workLinks');
const sameFire = (a, b) => a.companyId === b.companyId && a.userId === b.userId && a.noticeId === b.noticeId && a.targetDay === b.targetDay && a.slotDay === b.slotDay;

export function fakeStore(seed = {}) {
  const D = {
    projects: [], shares: [], items: [], labels: [], itemLabels: [], comments: [], files: [], chunks: [], events: [], ops: [], filters: [], reminders: [], handoffs: [], notes: [],
    confirms: new Map(), fires: new Set(), tick: new Map(), talks: [], noticeFires: [],
    ...clone(seed),
  };
  let seq = D.events.reduce((m, e) => Math.max(m, e.seq || 0), 0);
  const calls = [];
  const now = () => new Date().toISOString();
  const P = id => D.projects.find(p => p.id === id) || null;
  const roleIn = (scope, pid) => { const p = P(pid); return p ? scope.role(p, D.shares) : null; };
  const sees = (scope, pid) => roleIn(scope, pid) != null;
  const writes = (scope, pid) => ['owner', 'edit'].includes(roleIn(scope, pid));
  const I = id => D.items.find(i => i.id === id) || null;
  const labelIdsOf = id => D.itemLabels.filter(l => l.itemId === id).map(l => l.labelId).sort();
  const itemView = (scope, i, withNote = true) => {
    const o = { ...clone(i), labelIds: labelIdsOf(i.id), role: roleIn(scope, i.projectId), projectOwnerUserId: P(i.projectId).ownerUserId, noteExcerpt: String(i.note ?? '').slice(0, 200) };
    if (!withNote) delete o.note;
    return o;
  };
  const projView = (scope, p) => ({ ...clone(p), role: roleIn(scope, p.id) });
  const canAssignee = (scope, i) => sees(scope, i.projectId) && i.assigneeUserId === scope.userId;
  const fileView = (scope, f) => { const i = I(f.itemId); return { ...clone(f), role: roleIn(scope, i.projectId), projectId: i.projectId, projectOwnerUserId: P(i.projectId).ownerUserId, assigneeUserId: i.assigneeUserId ?? null }; };

  const ITEM_KEYS = ['title', 'note', 'priority', 'startDate', 'dueDate', 'dueTime', 'startsAt', 'endsAt', 'allDay', 'location', 'assigneeUserId', 'parentId', 'sortKey', 'aiHint', 'suggestState'];
  const api = {
    namespace: 'plugin_tasks_test',
    listProjects: async scope => D.projects.filter(p => sees(scope, p.id)).map(p => projView(scope, p)),
    getProject: async (scope, id) => { const p = P(id); return p && sees(scope, id) ? projView(scope, p) : null; },
    getInbox: async scope => { const p = D.projects.find(x => x.isInbox && x.ownerUserId === scope.userId); return p ? projView(scope, p) : null; },
    projectShares: async (scope, ids) => D.shares.filter(s => ids.includes(s.projectId) && sees(scope, s.projectId)).map(clone),
    projectTree: async (scope, pid, { withNote = false } = {}) => (sees(scope, pid) ? D.items.filter(i => i.projectId === pid).map(i => itemView(scope, i, withNote)) : []),
    listItems: async (scope, { projectIds = null, withNote = false } = {}) => D.items.filter(i => sees(scope, i.projectId) && (!projectIds || projectIds.includes(i.projectId))).map(i => itemView(scope, i, withNote)),
    getItem: async (scope, id) => {
      const i = I(id); if (!i || !sees(scope, i.projectId)) return null;
      const p = P(i.projectId);
      return { item: itemView(scope, i), role: roleIn(scope, i.projectId), project: { id: p.id, ownerUserId: p.ownerUserId, name: p.name, isInbox: !!p.isInbox } };
    },
    getItems: async (scope, ids) => D.items.filter(i => ids.includes(i.id) && sees(scope, i.projectId)).map(i => itemView(scope, i, false)),
    getOccurrence: async (scope, origin, date) => { const i = D.items.find(x => x.recurOriginId === origin && x.recurDate === date); return i && sees(scope, i.projectId) ? itemView(scope, i, false) : null; },
    labelsOfOwners: async scope => D.labels.filter(l => D.projects.some(p => p.ownerUserId === l.ownerUserId && sees(scope, p.id))).map(l => ({ ...clone(l), writable: D.projects.some(p => p.ownerUserId === l.ownerUserId && writes(scope, p.id)) })),
    itemLabels: async (scope, ids) => D.itemLabels.filter(l => ids.includes(l.itemId) && sees(scope, I(l.itemId).projectId)).map(clone),
    ownLabel: async (scope, id) => clone(D.labels.find(l => l.id === id && l.ownerUserId === scope.userId)) || null,
    ownLabelByName: async (scope, name) => clone(D.labels.find(l => l.name === name && l.ownerUserId === scope.userId)) || null,
    commentStats: async (scope, ids) => new Map(ids.filter(id => I(id) && sees(scope, I(id).projectId)).map(id => {
      const comments = D.comments.filter(c => c.itemId === id);
      const recorded = D.events.filter(e => e.itemId === id && e.action === 'comment').length;
      return [id, { revision: comments.length + '/' + recorded, latest: comments.map(c => c.createdAt).sort().at(-1) }];
    })),
    comments: async (scope, itemId, { offset = 0, limit = 100, newest = false } = {}) => {
      if (!I(itemId) || !sees(scope, I(itemId).projectId)) return [];
      const rows = D.comments.filter(c => c.itemId === itemId);
      const seq = c => D.events.find(e => e.itemId === itemId && e.newValue?.commentId === c.id)?.seq ?? -1;
      if (newest) rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || seq(b) - seq(a) || b.id.localeCompare(a.id));
      return rows.slice(offset, offset + limit).map(clone);
    },
    files: async (scope, itemId) => (I(itemId) && sees(scope, I(itemId).projectId) ? D.files.filter(f => f.itemId === itemId && f.completeAt && !f.removedAt).map(clone) : []),
    fileRow: async (scope, id) => { const f = D.files.find(x => x.id === id); return f && sees(scope, I(f.itemId).projectId) ? fileView(scope, f) : null; },
    fileChunk: async (scope, id, seqNo) => { const f = D.files.find(x => x.id === id); if (!f || !f.completeAt || f.removedAt || !sees(scope, I(f.itemId).projectId)) return null; const c = D.chunks.find(x => x.fileId === id && x.seq === seqNo); return c ? { seq: c.seq, bytes: c.bytes, body: c.body } : null; },
    history: async (scope, itemId, { offset = 0, limit = 100 } = {}) => D.events.filter(e => e.itemId === itemId && sees(scope, e.projectId)).sort((a, b) => b.seq - a.seq).slice(offset, offset + limit).map(clone),
    notes: async (scope, itemId) => (I(itemId) && sees(scope, I(itemId).projectId) ? D.notes.filter(n => n.itemId === itemId).map(clone) : []),
    handoffs: async (scope, ids) => D.handoffs.filter(h => ids.includes(h.itemId) && sees(scope, I(h.itemId).projectId)).map(clone),
    handoffRow: async (scope, id) => { const h = D.handoffs.find(x => x.id === id); if (!h) return null; const i = I(h.itemId); return sees(scope, i.projectId) ? { ...clone(h), role: roleIn(scope, i.projectId), projectId: i.projectId, assigneeUserId: i.assigneeUserId } : null; },
    openHandoff: async (scope, itemId) => { const h = D.handoffs.find(x => x.itemId === itemId && (x.state === 'claimed' || x.state === 'open')); return h && sees(scope, I(itemId).projectId) ? clone(h) : null; },
    reminders: async (scope, ids) => D.reminders.filter(r => ids.includes(r.itemId) && r.userId === scope.userId && !r.removedAt && sees(scope, I(r.itemId).projectId)).map(clone),
    lastOps: async scope => {
      const mine = D.events.filter(e => e.actorUserId === scope.userId && !e.undoneAt && sees(scope, e.projectId)).sort((a, b) => a.seq - b.seq);
      const last = mine.filter(e => e.action !== 'undo').pop();
      return last ? mine.filter(e => e.opId === last.opId).map(clone) : [];
    },
    eventsAfter: async (scope, ids, after) => D.events.filter(e => ids.includes(e.itemId) && e.seq > after && sees(scope, e.projectId)).map(clone),
    usedBytes: async userId => D.files.filter(f => f.addedBy === userId && f.kind === 'file' && !f.removedAt).reduce((n, f) => n + f.size, 0),
    savedFilters: async userId => D.filters.filter(f => f.userId === userId).map(clone),
    savedFilterByName: async (userId, name) => clone(D.filters.find(f => f.userId === userId && f.name === name)) || null,
    getOp: async (userId, opId) => clone(D.ops.find(o => o.userId === userId && o.opId === opId)) || null,

    claimOp: async (userId, opId, kind) => { if (D.ops.some(o => o.userId === userId && o.opId === opId)) return 0; D.ops.push({ userId, opId, kind, state: 'started', result: null, updatedAt: Date.now() }); return 1; },
    retakeOp: async (userId, opId, beforeIso) => { const o = D.ops.find(x => x.userId === userId && x.opId === opId && x.state === 'started'); if (!o || o.updatedAt >= Date.parse(beforeIso)) return 0; o.updatedAt = Date.now(); return 1; },
    finishOp: async (userId, opId, result) => { const o = D.ops.find(x => x.userId === userId && x.opId === opId); if (!o) return 0; o.state = 'finished'; o.result = clone(result); return 1; },
    planOp: async (userId, opId, plan) => { const o = D.ops.find(x => x.userId === userId && x.opId === opId && x.state === 'started'); if (!o) return 0; o.result = clone({ plan }); o.updatedAt = Date.now(); return 1; },
    releaseOp: async (userId, opId) => { const n = D.ops.length; D.ops = D.ops.filter(o => !(o.userId === userId && o.opId === opId && o.state === 'started')); return n - D.ops.length; },
    ensureInbox: async (userId, id) => { if (D.projects.some(p => p.id === id || (p.isInbox && p.ownerUserId === userId))) return 0; D.projects.push({ id, ownerUserId: userId, name: 'Inbox', color: '', isInbox: true, isTemplate: false, sortKey: 0, archivedAt: null }); return 1; },
    insertProject: async (scope, row) => { if (P(row.id)) return 0; D.projects.push({ id: row.id, ownerUserId: scope.userId, name: row.name, color: row.color ?? '', isInbox: false, isTemplate: !!row.isTemplate, sortKey: row.sortKey ?? 0, archivedAt: null }); return 1; },
    patchProject: async (scope, id, patch) => {
      const p = P(id); if (!p || p.ownerUserId !== scope.userId || !sees(scope, id)) return 0;
      for (const k of ['name', 'color', 'sortKey', 'isTemplate']) if (Object.hasOwn(patch, k)) p[k] = patch[k];
      if (Object.hasOwn(patch, 'archived')) p.archivedAt = patch.archived ? p.archivedAt || now() : null;
      return 1;
    },
    putShare: async (scope, pid, userId, role) => {
      const p = P(pid); if (!p || p.ownerUserId !== scope.userId || p.isInbox) return 0;
      const s = D.shares.find(x => x.projectId === pid && x.userId === userId);
      if (s) s.role = role; else D.shares.push({ projectId: pid, userId, role });
      return 1;
    },
    endShare: async (scope, pid, userId) => { const p = P(pid); if (!p || p.ownerUserId !== scope.userId) return 0; const n = D.shares.length; D.shares = D.shares.filter(s => !(s.projectId === pid && s.userId === userId)); return n - D.shares.length; },
    unassignUser: async (scope, pid, userId, ids) => { if (!writes(scope, pid)) return 0; let n = 0; for (const i of D.items) if (i.projectId === pid && i.assigneeUserId === userId && ids.includes(i.id)) { i.assigneeUserId = null; n++; } return n; },
    // 本物と同じ: 作り手は scope の人・経路は via。asAssigneeOf は元の物の担当（見るだけでも）が次の回を足す時
    insertItems: async (scope, pid, rows, { via = 'screen', asAssigneeOf = null } = {}) => {
      const o = asAssigneeOf ? I(asAssigneeOf) : null;
      if (!writes(scope, pid) && !(o && o.projectId === pid && canAssignee(scope, o))) return 0;
      let n = 0;
      for (const r of rows) {
        if (I(r.id) || (r.recurOriginId && D.items.some(i => i.recurOriginId === r.recurOriginId && i.recurDate === r.recurDate))) continue;
        D.items.push({ id: r.id, projectId: pid, parentId: r.parentId ?? null, kind: r.kind || 'task', title: r.title, note: r.note ?? '', status: r.status || 'todo', priority: r.priority || 'medium', startDate: r.startDate ?? null, dueDate: r.dueDate ?? null, dueTime: r.dueTime ?? null, startsAt: r.startsAt ?? null, endsAt: r.endsAt ?? null, allDay: !!r.allDay, location: r.location ?? '', assigneeUserId: r.assigneeUserId ?? null, recur: r.recur ?? null, recurOriginId: r.recurOriginId ?? null, recurDate: r.recurDate ?? null, aiHint: '', suggestState: r.suggestState === 'waiting' ? 'waiting' : 'none', sortKey: r.sortKey ?? 0, archivedAt: null, completedAt: r.status === 'done' ? now() : null, createdBy: scope.userId, createdVia: via, updatedBy: scope.userId, createdAt: now(), updatedAt: now() });
        n++;
      }
      return n;
    },
    // 本物と同じ: 見るだけの担当は状態だけ（ほかの欄は投げる）・欄が無い時は touch の時だけ
    patchItem: async (scope, id, patch, { asAssignee = false, touch = false } = {}) => {
      const keys = Object.keys(patch || {});
      if (asAssignee && keys.some(k => k !== 'status')) throw new Error('tasks store: a person in charge with view only may change the status only');
      if (!keys.length && !touch) throw new Error('tasks store: nothing to change');
      const i = I(id); if (!i) return 0;
      if (!writes(scope, i.projectId) && !(asAssignee && canAssignee(scope, i))) return 0;
      for (const k of ITEM_KEYS) if (Object.hasOwn(patch, k)) i[k] = patch[k];
      if (Object.hasOwn(patch, 'status')) { i.status = patch.status; i.completedAt = patch.status === 'done' ? i.completedAt || now() : null; }
      if (Object.hasOwn(patch, 'recur')) i.recur = patch.recur;
      if (Object.hasOwn(patch, 'archived')) i.archivedAt = patch.archived ? i.archivedAt || now() : null;
      i.updatedAt = now(); i.updatedBy = scope.userId;
      return 1;
    },
    moveTree: async (scope, ids, src, dst, root, rootParent) => {
      if (!writes(scope, src) || !writes(scope, dst)) return 0;
      let n = 0;
      for (const i of D.items) if (ids.includes(i.id) && i.projectId === src) { i.projectId = dst; if (i.id === root) i.parentId = rootParent; n++; }
      return n;
    },
    addLabels: async (scope, pairs) => {
      let n = 0;
      for (const [itemId, labelId] of pairs) {
        const i = I(itemId); const l = D.labels.find(x => x.id === labelId);
        if (!i || !l || !writes(scope, i.projectId) || l.ownerUserId !== P(i.projectId).ownerUserId) continue;
        if (D.itemLabels.some(x => x.itemId === itemId && x.labelId === labelId)) continue;
        D.itemLabels.push({ itemId, labelId }); n++;
      }
      return n;
    },
    removeLabels: async (scope, ids, labelIds) => { const n = D.itemLabels.length; D.itemLabels = D.itemLabels.filter(x => !(ids.includes(x.itemId) && labelIds.includes(x.labelId) && writes(scope, I(x.itemId).projectId))); return n - D.itemLabels.length; },
    setLabels: async (scope, itemId, add = [], remove = []) => (await api.addLabels(scope, add.map(l => [itemId, l]))) + (await api.removeLabels(scope, [itemId], remove)),
    dropForeignLabels: async (scope, ids) => { const n = D.itemLabels.length; D.itemLabels = D.itemLabels.filter(x => !(ids.includes(x.itemId) && writes(scope, I(x.itemId).projectId) && D.labels.find(l => l.id === x.labelId)?.ownerUserId !== P(I(x.itemId).projectId).ownerUserId)); return n - D.itemLabels.length; },
    insertComment: async (scope, row, { asAssignee = false, via = 'screen' } = {}) => {
      const i = I(row.itemId); if (!i || D.comments.some(c => c.id === row.id)) return 0;
      if (!writes(scope, i.projectId) && !(asAssignee && canAssignee(scope, i))) return 0;
      D.comments.push({ id: row.id, itemId: row.itemId, authorUserId: scope.userId, via, body: row.body, mentions: row.mentions || [], createdAt: now() });
      return 1;
    },
    insertFile: async (scope, row) => {
      const i = I(row.itemId); if (!i || !writes(scope, i.projectId) || D.files.some(f => f.id === row.id)) return 0;
      D.files.push({ id: row.id, itemId: row.itemId, kind: row.kind, name: row.name, url: row.url ?? null, mime: row.mime ?? '', size: row.size ?? 0, chunks: row.chunks ?? 0, addedBy: scope.userId, completeAt: row.kind === 'url' ? now() : null, removedAt: null, createdAt: now() });
      return 1;
    },
    putChunk: async (scope, fileId, s, bytes, body) => {
      const f = D.files.find(x => x.id === fileId); if (!f || f.addedBy !== scope.userId || f.completeAt || f.removedAt || !writes(scope, I(f.itemId).projectId)) return 0;
      if (D.chunks.some(c => c.fileId === fileId && c.seq === s)) return 0;
      D.chunks.push({ fileId, seq: s, bytes, body }); return 1;
    },
    completeFile: async (scope, fileId) => { const f = D.files.find(x => x.id === fileId); if (!f || f.completeAt || !writes(scope, I(f.itemId).projectId) || D.chunks.filter(c => c.fileId === fileId).length !== f.chunks) return 0; f.completeAt = now(); return 1; },
    removeFile: async (scope, fileId) => { const f = D.files.find(x => x.id === fileId); if (!f || f.removedAt) return 0; const i = I(f.itemId); if (!writes(scope, i.projectId) || !(P(i.projectId).ownerUserId === scope.userId || f.addedBy === scope.userId)) return 0; f.removedAt = now(); return 1; },
    // 本物と同じ: 物の欄を変えた履歴の時刻は、その物の updatedAt にそろえる
    insertEvents: async rows => { let n = 0; for (const e of rows) { if (D.events.some(x => x.id === e.id)) continue; D.events.push({ ...clone(e), seq: ++seq, undoneAt: null, createdAt: (changesItem(e.action) && I(e.itemId)?.updatedAt) || now() }); n++; } return n; },
    markUndone: async (scope, ids) => { let n = 0; for (const e of D.events) if (ids.includes(e.id) && e.actorUserId === scope.userId && !e.undoneAt) { e.undoneAt = now(); n++; } return n; },
    insertLabel: async (scope, row) => { if (D.labels.some(l => l.id === row.id || (l.ownerUserId === scope.userId && l.name === row.name))) return 0; D.labels.push({ id: row.id, ownerUserId: scope.userId, name: row.name, color: row.color ?? '', archivedAt: null }); return 1; },
    patchLabel: async (scope, id, patch) => { const l = D.labels.find(x => x.id === id && x.ownerUserId === scope.userId); if (!l) return 0; for (const k of ['name', 'color']) if (Object.hasOwn(patch, k)) l[k] = patch[k]; if (Object.hasOwn(patch, 'archived')) l.archivedAt = patch.archived ? now() : null; return 1; },
    saveFilter: async (userId, row) => { const f = D.filters.find(x => x.userId === userId && x.name === row.name); if (f) f.filter = row.filter; else D.filters.push({ id: row.id, userId, name: row.name, filter: row.filter }); return 1; },
    removeFilter: async (userId, id) => { const n = D.filters.length; D.filters = D.filters.filter(f => !(f.userId === userId && f.id === id)); return n - D.filters.length; },
    putReminder: async (scope, row) => { const i = I(row.itemId); if (!i || !writes(scope, i.projectId) || D.reminders.some(r => r.id === row.id)) return 0; D.reminders.push({ id: row.id, itemId: row.itemId, userId: scope.userId, remindAt: row.remindAt ?? null, minutesBefore: row.minutesBefore ?? null, removedAt: null }); return 1; },
    removeReminder: async (scope, id) => { const r = D.reminders.find(x => x.id === id && x.userId === scope.userId && !x.removedAt); if (!r || !sees(scope, I(r.itemId).projectId)) return 0; r.removedAt = now(); return 1; },
    claimHandoff: async (scope, row) => {
      const i = I(row.itemId); if (!i || i.kind !== 'task' || !writes(scope, i.projectId)) return 0;
      if (D.handoffs.some(h => h.id === row.id || (h.itemId === row.itemId && (h.state === 'claimed' || h.state === 'open')))) return 0;
      D.handoffs.push({ id: row.id, itemId: row.itemId, companyId: row.companyId, agentId: row.agentId, issueId: null, byUserId: scope.userId, via: row.via || 'screen', state: 'claimed', seenAt: null, createdAt: now() });
      return 1;
    },
    setHandoff: async (scope, id, patch, { asAssignee = false } = {}) => {
      const h = D.handoffs.find(x => x.id === id); if (!h) return 0; const i = I(h.itemId);
      if (!writes(scope, i.projectId) && !(asAssignee && canAssignee(scope, i))) return 0;
      if (Object.hasOwn(patch, 'state')) h.state = patch.state;
      if (Object.hasOwn(patch, 'issueId')) h.issueId = patch.issueId;
      if (Object.hasOwn(patch, 'result')) h.result = patch.result;
      if (patch.seen) h.seenAt = h.seenAt || now();
      if (patch.closed) h.closedAt = h.closedAt || now();
      return 1;
    },
    // 見張りだけ: その会社の開いている・取りかけの依頼（持ち主つき）
    companyHandoffs: async companyId => D.handoffs.filter(h => h.companyId === companyId && (h.state === 'claimed' || h.state === 'open')).map(h => ({ ...clone(h), ownerUserId: P(I(h.itemId).projectId).ownerUserId })),
    // AI の答え・提案・結果
    insertNote: async (scope, row) => { const i = I(row.itemId); if (!i || !sees(scope, i.projectId) || D.notes.some(n => n.id === row.id)) return 0; D.notes.push({ ...clone(row), state: 'open', createdAt: now() }); return 1; },
    getNote: async (scope, id) => { const n = D.notes.find(x => x.id === id); return n && I(n.itemId) && sees(scope, I(n.itemId).projectId) ? clone(n) : null; },
    decideNote: async (scope, id, state) => { const n = D.notes.find(x => x.id === id); if (!n || n.state !== 'open' || !sees(scope, I(n.itemId)?.projectId)) return 0; n.state = state; return 1; },
    // 秘書の口の確かめ待ち（人の行）
    openConfirm: async (userId, row) => { if (!D.confirms.has(row.id)) D.confirms.set(row.id, { ...clone(row), userId, state: 'open', createdAt: now() }); return 1; },
    getConfirm: async (userId, id) => { const c = D.confirms.get(id); return c && c.userId === userId ? clone(c) : null; },
    decideConfirm: async (userId, id, answer, nowIso) => { const c = D.confirms.get(id); if (!c || c.userId !== userId || c.state !== 'open' || !(c.expiresAt > nowIso)) return 0; c.state = answer; return 1; },
    // 見張りの人ごとの覚え・知らせた回・語りかけの課題
    workLinks: async userId => [...D.tick].filter(([k]) => k.startsWith(`${userId}|work:`)).map(([, v]) => clone(v)),
    sentHandoffs: async (scope, companyId) => D.handoffs.filter(h => h.byUserId === scope.userId && h.companyId === companyId && h.issueId && sees(scope, I(h.itemId)?.projectId)).map(clone),
    tickState: async (userId, key) => (D.tick.has(`${userId}|${key}`) ? { value: clone(D.tick.get(`${userId}|${key}`)), updatedAt: null } : null),
    setTickState: async (userId, key, value) => { D.tick.set(`${userId}|${key}`, clone(value)); return 1; },
    // 表と同じ 2 つの一意の鍵（課題の id・会社と人と日）。どちらかが重なれば何もしない
    recordTalk: async row => { if (D.talks.some(t => t.issueId === row.issueId || (t.companyId === row.companyId && t.userId === row.userId && t.day === row.day))) return 0; D.talks.push(clone(row)); return 1; },
    talkOf: async (companyId, userId, day) => D.talks.find(t => t.companyId === companyId && t.userId === userId && t.day === day)?.issueId ?? null,
    // 決まった時刻のお知らせ: 表と同じ一意の鍵（会社・人・お知らせの id・対象日・出した日）。取れた回（1）だけが書く
    claimNoticeFire: async row => { if (D.noticeFires.some(f => sameFire(f, row))) return 0; D.noticeFires.push({ companyId: row.companyId, userId: row.userId, noticeId: row.noticeId, targetDay: row.targetDay, slotDay: row.slotDay, state: 'claimed', issueId: null, marker: row.marker, claimedAt: row.claimedAt, writtenAt: null }); return 1; },
    noticeFire: async k => clone(D.noticeFires.find(f => sameFire(f, k))) || null,
    retakeNoticeFire: async (k, oldClaimedAt, newClaimedAt) => { const f = D.noticeFires.find(x => sameFire(x, k)); if (!f || f.state === 'written' || f.claimedAt !== oldClaimedAt) return 0; f.claimedAt = newClaimedAt; return 1; },
    commentNoticeFire: async (k, issueId) => { const f = D.noticeFires.find(x => sameFire(x, k)); if (!f || f.state === 'written') return 0; f.state = 'commented'; f.issueId = issueId ?? null; return 1; },
    finishNoticeFire: async (k, issueId, writtenAt) => { const f = D.noticeFires.find(x => sameFire(x, k)); if (!f || f.state === 'written') return 0; f.state = 'written'; f.issueId = issueId ?? null; f.writtenAt = writtenAt; return 1; },
    recentNoticeFires: async (companyId, userId, limit = 100) => D.noticeFires.filter(f => f.companyId === companyId && f.userId === userId).sort((a, b) => String(b.slotDay).localeCompare(String(a.slotDay)) || String(b.claimedAt).localeCompare(String(a.claimedAt))).slice(0, limit).map(f => ({ noticeId: f.noticeId, targetDay: f.targetDay, slotDay: f.slotDay, state: f.state, writtenAt: f.writtenAt })),
    sweepNoticeFires: async (companyId, userId, beforeDay) => { const n = D.noticeFires.length; D.noticeFires = D.noticeFires.filter(f => !(f.companyId === companyId && f.userId === userId && f.targetDay < beforeDay)); return n - D.noticeFires.length; },
    previousNoticeFire: async ({ companyId, userId, targetDay, noticeIds, exceptNoticeId, exceptSlotDay }) => {
      const rows = D.noticeFires.filter(f => f.companyId === companyId && f.userId === userId && f.targetDay === targetDay && f.state === 'written' && noticeIds.includes(f.noticeId) && !(f.noticeId === exceptNoticeId && f.slotDay === exceptSlotDay)).sort((a, b) => String(b.writtenAt).localeCompare(String(a.writtenAt)));
      return rows[0] ? { noticeId: rows[0].noticeId, slotDay: rows[0].slotDay, issueId: rows[0].issueId, marker: rows[0].marker, writtenAt: rows[0].writtenAt } : null;
    },
    fireReminder: async (scope, id, occ) => { const k = `${id}|${occ}`; if (D.fires.has(k)) return 0; D.fires.add(k); return 1; },
    reminderFires: async (scope, ids) => [...D.fires].map(k => { const [reminderId, occurrence] = k.split('|'); return { reminderId, occurrence }; }).filter(f => ids.includes(f.reminderId)),
    eventsFor: async (scope, { sinceSeq = 0 } = {}) => D.events.filter(e => e.seq > sinceSeq && (sees(scope, e.projectId) || ((e.action === 'share_add' || e.action === 'share_end') && e.targetUserId === scope.userId))).map(clone),
    sweepStaleChunks: async () => 0,
  };
  // 呼ばれた時の人を記録する
  const store = {};
  for (const [name, fn] of Object.entries(api)) {
    if (typeof fn !== 'function') { store[name] = fn; continue; }
    store[name] = (...args) => {
      if (SCOPE_FIRST.has(name)) calls.push({ name, userId: args[0]?.userId });
      else if (USER_FIRST.has(name)) calls.push({ name, userId: args[0] });
      else if (name === 'insertEvents') for (const e of args[0] || []) calls.push({ name, userId: e.actorUserId });
      return fn(...args);
    };
  }
  return { store, D, calls };
}
