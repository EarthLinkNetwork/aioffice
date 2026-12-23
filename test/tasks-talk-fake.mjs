// 予定とタスクの秘書の口・見張りの口・AI の手伝いの試験に使う、手元の偽の store と本体（DB も通信も使わない）。
// store は口の約束（docs の 3）の関数の名前と引数で作り、守りの条件は scope の行の判定（sees・writes）で掛ける（本物の SQL と同じ条件）。
import { createHash } from 'node:crypto';
import { rosterOf, scopeOf } from '../plugins/tasks/src/lib/guard.mjs';
import { fakeStore as baseStore } from './tasks-fake-store.mjs';

export const hash = s => createHash('sha256').update(String(s)).digest('hex');
const clone = v => (v == null ? v : structuredClone(v));

// 人の口の試験と同じ 1 つの偽の store（tasks-fake-store.mjs）を使う。秘書の口と人の口が同じ core を通るので、同じ表で 2 つの道を比べられる。
// db は試験が中を見る窓（配列は store の物と同じ物）。calls は呼ばれた関数の名前の並び（断る前に読んでいないかを見る）
export function fakeStore() {
  const base = baseStore();
  const D = base.D;
  const calls = [];
  const store = {};
  for (const [name, fn] of Object.entries(base.store)) store[name] = typeof fn === 'function' ? (...a) => { calls.push(name); return fn(...a); } : fn;
  const db = {
    get projects() { return D.projects; }, get shares() { return D.shares; }, get items() { return D.items; }, get events() { return D.events; },
    get notes() { return D.notes; }, get handoffs() { return D.handoffs; }, get reminders() { return D.reminders; }, get fires() { return D.fires; },
    get confirms() { return D.confirms; }, get tick() { return D.tick; }, get talks() { return D.talks; }, get labels() { return D.labels; },
    get itemLabels() { return D.itemLabels; }, get ops() { return D.ops; }, get noticeFires() { return D.noticeFires; }, calls,
  };
  return { store, db, D };
}

// 本体の偽物（課題・コメント・member・担当）
export function fakeHost({ companies = {}, agents = {} } = {}) {
  const h = { issues: new Map(), comments: new Map(), next: 1, wakes: [], updates: [], created: [], listCalls: [], listFails: false };
  const ctx = {
    issues: {
      get: async (id, co) => { const i = h.issues.get(id); return i && i.companyId === co ? clone(i) : null; },
      listComments: async (id) => clone(h.comments.get(id) || []),
      // 本体（2026.1001.0）の一覧と同じ: status で絞り、優先度の順・その中で新しい順に並べ、limit で切る（作った順ではない）。
      // offset は本体の plugin の口で 2 回掛かり 2 ページ目から空になるので、偽物も同じにする。h.listCalls は呼ばれた条件・h.listFails は投げる
      list: async ({ companyId, assigneeAgentId, originKind, originId, status, limit, offset }) => {
        h.listCalls.push({ assigneeAgentId, status, limit, offset });
        if (h.listFails) throw new Error('list failed');
        const PR = { critical: 0, high: 1, medium: 2, low: 3 };
        const rows = [...h.issues.values()].filter(i => i.companyId === companyId && (!assigneeAgentId || i.assigneeAgentId === assigneeAgentId) && (!originKind || i.originKind === originKind) && (!originId || i.originId === originId) && (!status || i.status === status))
          .sort((a, b) => (PR[a.priority ?? 'medium'] ?? 4) - (PR[b.priority ?? 'medium'] ?? 4) || String(b.updatedAt ?? b.createdAt ?? '').localeCompare(String(a.updatedAt ?? a.createdAt ?? '')));
        const off = Number(offset) || 0;
        const page = typeof limit === 'number' ? rows.slice(off, off + limit) : rows.slice(off);
        return page.slice(off, typeof limit === 'number' ? off + limit : undefined).map(clone);
      },
      create: async input => { const id = `iss-${h.next++}`; const at = new Date(Date.parse('2026-12-18T00:00:00Z') + h.next * 1000).toISOString(); const i = { id, identifier: `T-${h.next}`, companyId: input.companyId, title: input.title, description: input.description, status: input.status, priority: input.priority, assigneeAgentId: input.assigneeAgentId, parentId: input.parentId ?? null, originKind: input.originKind ?? 'manual', originId: input.originId ?? null, createdByUserId: input.actor?.actorUserId ?? null, createdByAgentId: input.actor?.actorAgentId ?? null, createdAt: at, updatedAt: at }; h.issues.set(id, i); h.created.push(clone(i)); return clone(i); },
      createComment: async (id, body, co, opts = {}) => { const c = { id: `c${h.next++}`, issueId: id, body, authorUserId: opts.actorUserId ?? null, authorAgentId: opts.authorAgentId ?? null, createdAt: new Date(h.now ? h.now() : Date.now()).toISOString() }; h.comments.set(id, [...(h.comments.get(id) || []), c]); return clone(c); },
      update: async (id, patch) => { const i = h.issues.get(id); Object.assign(i, patch); h.updates.push([id, clone(patch)]); return clone(i); },
      requestWakeup: async (id, co, o) => { h.wakes.push([id, o?.idempotencyKey]); return { queued: true }; },
    },
    access: { members: { list: async ({ companyId }) => (companies[companyId] || []).map(u => ({ principalType: 'user', principalId: u, status: 'active' })) } },
    agents: { list: async ({ companyId }) => clone(agents[companyId] || []), get: async (id, companyId) => clone((agents[companyId] || []).find(a => a.id === id) || null) },
    companies: { get: async id => ({ id, name: `company ${id}` }) },
  };
  return { ctx, h };
}

// 口を組む: register 関数が登録した handler を routeKey で呼ぶ
export function wire(registers, deps) {
  const handlers = new Map();
  const put = kind => (k, fn) => { if (handlers.has(k)) throw new Error(`twice: ${k}`); handlers.set(k, { kind, fn }); };
  const router = { human: put('human'), talk: put('talk'), system: put('system') };
  for (const r of registers) r(router, deps);
  return handlers;
}

export function makeDeps({ store, ctx, now = () => Date.parse('2026-12-18T01:00:00Z') }) {
  return { ctx, store, now, hash, newId: () => Math.random().toString(16).slice(2).padEnd(16, '0'), scopeOf, rosterOf, warn: () => {} };
}
