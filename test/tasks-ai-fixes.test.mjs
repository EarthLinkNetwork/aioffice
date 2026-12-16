// 予定とタスク 0.2.0: 実物の確かめ（2026-12-20）で見つかった AI の手伝いまわりの欠陥の試験。
// (1) しまったプロジェクトとその下の物は、秘書の口・見張り・人の口（今日・すべて・カレンダー・検索・書き出し）のどれにも出ない
// (2) 取りやめになった依頼を「担当が終えた」と言わない（見張りのまとめは別の見出し）
// (3) 親をしまうと下の木も一緒にしまい、戻すと一緒に戻す（親より先にしまっていた物は戻さない・取り消しは木ごと）
// (4) 中身（payload）の無い提案には「取り入れる」を出さない
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { registerTalkRoutes, loadView } from '../plugins/tasks/src/routes-agent.mjs';
import { registerTick, digestText } from '../plugins/tasks/src/tick.mjs';
import { registerAssist } from '../plugins/tasks/src/assist.mjs';
import { createApi, registerBridge } from '../plugins/tasks/src/dispatch.mjs';
import { registerHumanRoutes } from '../plugins/tasks/src/routes-human.mjs';
import { HUMAN_ROUTES, TALK_ROUTES } from '../plugins/tasks/src/manifest.mjs';
import { rosterOf, scopeOf } from '../plugins/tasks/src/lib/guard.mjs';
import { watchFor, digestOf } from '../plugins/tasks/src/lib/watch.mjs';
import { suggestionHasChange } from '../plugins/tasks/src/lib/shape.mjs';
import { DICT } from '../plugins/office/src/i18n.mjs';
import { fakeStore as talkStore, fakeHost, wire, makeDeps } from './tasks-talk-fake.mjs';
import { fakeStore } from './tasks-fake-store.mjs';

const CO = 'co-a'; const A = 'user-a'; const SEC = 'agent-sec';
const cfg = { secretaryAgentId: SEC, people: { [A]: { name: 'Owner A' } }, companyOwners: { [CO]: A }, digestsPerDay: 2 };
const roster = rosterOf(cfg);
const T0 = Date.parse('2026-12-17T23:30:00Z'); // 日本時間 12-18 8:30（朝のまとめの時間帯）
const iso = ms => new Date(ms).toISOString();

// ── (1) 秘書の口と見張り
function talkSetup() {
  const { store, db } = talkStore();
  const { ctx, h } = fakeHost({ companies: { [CO]: [A] }, agents: { [CO]: [{ id: SEC, name: 'Secretary' }] } });
  const deps = makeDeps({ store, ctx, now: () => T0 });
  const handlers = wire([registerTalkRoutes, registerTick, registerAssist], deps);
  db.projects.push({ id: 'projLive0001', ownerUserId: A, name: 'Live', isInbox: false, isTemplate: false, archivedAt: null });
  db.projects.push({ id: 'projGone0001', ownerUserId: A, name: 'Put away', isInbox: false, isTemplate: false, archivedAt: iso(T0 - 86_400_000) });
  db.projects.push({ id: 'projTmpl0001', ownerUserId: A, name: 'Template', isInbox: false, isTemplate: true, archivedAt: null });
  const item = (id, projectId, title, extra = {}) => db.items.push({ id, projectId, parentId: null, kind: 'task', title, note: '', status: 'todo', priority: 'medium', dueDate: '2026-12-18', dueTime: null, assigneeUserId: null, sortKey: 0, archivedAt: null, suggestState: 'waiting', createdBy: A, updatedAt: iso(T0), createdAt: iso(T0), ...extra });
  item('itemLive0001', 'projLive0001', 'Live task');
  for (let k = 0; k < 9; k++) item(`itemGone000${k}`, 'projGone0001', `Gone task ${k}`);
  item('itemTmpl0001', 'projTmpl0001', 'Template task');
  h.issues.set('talkA', { id: 'talkA', companyId: CO, title: 'talk', status: 'todo', parentId: null, assigneeAgentId: SEC, originKind: 'manual', createdByUserId: A });
  const call = (routeKey, body) => handlers.get(routeKey).fn({ input: { routeKey, params: { issueId: 'talkA' }, body, actor: { actorType: 'agent', agentId: SEC, runId: 'run-1' }, companyId: CO, query: {} }, cfg, roster }, deps);
  return { db, h, deps, handlers, call };
}

test('(1) 秘書の口の読みは、しまったプロジェクト・ひな形とその下の物を外す（しまった物を探す時だけ出し、しまった印を付ける）', async () => {
  const s = talkSetup();
  const scope = scopeOf(A, roster);
  const view = await loadView(s.deps, scope, roster);
  assert.deepEqual(view.projects.map(p => p.id), ['projLive0001']);
  assert.deepEqual(view.items.map(i => i.id), ['itemLive0001']);
  const all = await loadView(s.deps, scope, roster, { archived: true });
  assert.ok(all.items.some(i => i.projectId === 'projGone0001'));
  assert.ok(!all.items.some(i => i.projectId === 'projTmpl0001'), 'ひな形の物は戻す時も使わない');
  const today = await s.call('talk-query', { kind: 'today' });
  assert.deepEqual(today.body.items.map(i => i.id), ['itemLive0001']);
  const find = await s.call('talk-query', { kind: 'find', q: 'Gone task' });
  assert.equal(find.body.items.length, 0);
  const findArchived = await s.call('talk-query', { kind: 'find', q: 'Gone task 1', archived: true });
  assert.ok(findArchived.body.items.length >= 1);
  assert.ok(findArchived.body.items.every(i => i.archived === true), 'しまったプロジェクトの物は archived の印つき');
  const ctx = await s.call('talk-context', {});
  assert.deepEqual(ctx.body.projects.map(p => p.id), ['projLive0001']);
  // 変える口でも、しまったプロジェクトの物は言葉で当たらない
  const ch = await s.call('talk-change', { opId: 'op-a-chg00001', target: { q: 'Gone task 3' }, action: 'status', patch: { status: 'doing' } });
  assert.equal(ch.status, 404);
  assert.equal(s.db.items.find(i => i.id === 'itemGone0003').status, 'todo');
});

test('(1) 見張りのまとめ: しまったプロジェクトの物が「提案を書いてほしいタスク」・期日の段に並ばず、本当の物を押し出さない', async () => {
  const s = talkSetup();
  const r = await s.handlers.get('tick').fn({ input: { routeKey: 'tick', body: { mode: 'round' }, companyId: CO, params: {}, query: {} }, cfg, roster }, s.deps);
  assert.equal(r.status, 200); assert.equal(r.body.digestWritten, 1);
  const brief = s.h.created.find(i => i.title === '今日の秘書 2026-12-18');
  const written = [brief.description, ...(s.h.comments.get(brief.id) || []).map(c => c.body)].join('\n');
  assert.ok(written.includes('Live task'));
  assert.ok(!written.includes('Gone task'), 'しまったプロジェクトの物');
  assert.ok(!written.includes('Template task'), 'ひな形の物');
  assert.match(written, /提案を書いてほしいタスク[^\n]*（1）:/);
  assert.match(written, /期日が今日の物（1）:/);
  // 数えた件数（口の答え）にも入らない: 期日が今日 1・提案待ち 1
  assert.equal(r.body.counted, 2);
});

// ── (1) 人の口（今日・すべて・カレンダー・検索・書き出し）。iPhone の写しはこの口を読む（bridge.mjs）
const t = (id, projectId, title, extra = {}) => ({ id, projectId, parentId: null, kind: 'task', title, note: '', status: 'todo', priority: 'medium', startDate: null, dueDate: '2026-12-18', dueTime: null, startsAt: null, endsAt: null, allDay: false, location: '', assigneeUserId: null, recur: null, recurOriginId: null, recurDate: null, aiHint: '', suggestState: 'none', sortKey: 0, archivedAt: null, completedAt: null, createdBy: 'owner1', createdVia: 'screen', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...extra });
const hcfg = { people: { owner1: { name: 'Owner' } }, companyOwners: { c1: 'owner1' }, ownerUserIds: ['owner1'], secretaryAgentId: 'ag1' };
function humanSetup(seed) {
  const fake = fakeStore(seed);
  const ctx = {
    agents: { list: async () => [], get: async () => null },
    issues: { list: async () => [], create: async x => ({ id: 'issue1', ...x }), createComment: async () => ({}) },
    companies: { get: async () => ({ id: 'c1', name: 'Company one' }) },
    access: { members: { list: async () => [{ principalType: 'user', principalId: 'owner1', status: 'active' }] } },
  };
  const deps = { store: fake.store, ctx, now: () => Date.parse('2026-12-18T03:00:00.000Z'), hash: s => createHash('sha256').update(s).digest('hex'), cfgOf: async () => hcfg, warn: () => {} };
  const stub = router => { for (const k of ['notes', 'note-decide', 'consult']) router.human(k, async () => ({ status: 200, body: { ok: true } })); for (const r of TALK_ROUTES) router.talk(r.routeKey, async () => ({ status: 200, body: { ok: true } })); router.system('tick', async () => ({ status: 200, body: { ok: true } })); };
  const api = createApi(deps, [registerHumanRoutes, stub, registerBridge]);
  let n = 0;
  const call = (routeKey, { params = {}, query = {}, body } = {}) => {
    const route = HUMAN_ROUTES.find(r => r.routeKey === routeKey);
    const b = route.method === 'GET' ? undefined : { opId: `opfix${(n++).toString().padStart(6, '0')}`, ...(body || {}) };
    return api({ routeKey, method: route.method, path: route.path, params, query: { companyId: 'c1', ...query }, body: b, actor: { actorType: 'user', actorId: 'owner1', userId: 'owner1' }, companyId: 'c1', headers: {} });
  };
  return { fake, call };
}
const P = (id, extra = {}) => ({ id, ownerUserId: 'owner1', name: id, color: '', isInbox: false, isTemplate: false, sortKey: 0, archivedAt: null, ...extra });

test('(1) 人の口の今日・すべて・カレンダー・検索・書き出しにも、しまったプロジェクトの物が出ない（iPhone の写しが読む口）', async () => {
  const s = humanSetup({
    projects: [P('projLive0001'), P('projGone0001', { archivedAt: '2026-12-10T00:00:00.000Z' }), P('inboxOwner1', { isInbox: true })],
    items: [t('itemLive0001', 'projLive0001', 'Live task'), t('itemGone0001', 'projGone0001', 'Gone task')],
  });
  const ids = body => JSON.stringify(body);
  for (const [k, o] of [['today', {}], ['items', { query: { scope: 'all' } }], ['items', { query: { scope: 'all', f: JSON.stringify({ q: 'task' }) } }], ['calendar', { query: { scope: 'all', from: '2026-12-01', to: '2026-12-31' } }], ['export', { query: { scope: 'all' } }]]) {
    const r = await s.call(k, o);
    assert.equal(r.status, 200, k);
    assert.ok(ids(r.body).includes('itemLive0001'), `${k} に今の物`);
    assert.ok(!ids(r.body).includes('itemGone0001'), `${k} にしまったプロジェクトの物`);
  }
  // プロジェクトの並び（iPhone の写しの元）にも出ず、「しまった物」にだけ出る
  assert.ok(!ids((await s.call('projects')).body).includes('projGone0001'));
  assert.ok(ids((await s.call('archived')).body.projects).includes('projGone0001'));
});

// ── (2) 取りやめになった依頼
test('(2) 取りやめになった依頼は「担当が終えた」に数えず、まとめに別の見出しで出す', () => {
  const now = Date.parse('2026-12-18T01:00:00Z');
  const items = [t('itemDone0001', 'p1', 'Finished one', { dueDate: null }), t('itemCanc0001', 'p1', 'Cancelled one', { dueDate: null })];
  const handoffs = [
    { id: 'handDone001', itemId: 'itemDone0001', byUserId: 'owner1', state: 'finished', seenAt: null },
    { id: 'handCanc001', itemId: 'itemCanc0001', byUserId: 'owner1', state: 'cancelled', seenAt: null },
  ];
  const w = watchFor({ userId: 'owner1', items, ownProjectIds: new Set(['p1']), handoffs, now });
  assert.deepEqual(w.handoffDone.map(h => h.id), ['handDone001']);
  assert.deepEqual(w.handoffCancelled.map(h => h.id), ['handCanc001']);
  const d = digestOf({ ...w, othersDone: [] });
  assert.equal(d.counts.handoffDone, 1); assert.equal(d.counts.handoffCancelled, 1);
  const text = digestText({ watch: { ...w, othersDone: [] }, notices: [], suggest: [], byId: new Map(items.map(i => [i.id, i])), now });
  const done = text.split('\n').findIndex(l => l.startsWith('担当が終えた依頼'));
  const cancelled = text.split('\n').findIndex(l => l.startsWith('担当への依頼が取りやめになりました'));
  assert.ok(done >= 0 && cancelled > done);
  assert.equal(text.split('\n')[done + 1], '- [itemDone0001] Finished one');
  assert.equal(text.split('\n')[cancelled + 1], '- [itemCanc0001] Cancelled one');
  assert.ok(!text.split('\n').slice(done + 1, cancelled).some(l => l.includes('Cancelled one')));
  // 取りやめだけが変わってもまとめの指紋が変わる（書き直す）
  const w2 = watchFor({ userId: 'owner1', items, ownProjectIds: new Set(['p1']), handoffs: handoffs.slice(0, 1), now });
  assert.notEqual(digestOf({ ...w2, othersDone: [] }).fingerprint, d.fingerprint);
  // 画面の結果の欄も、取りやめの結果を「担当が終えた結果」と言わない
  const panels = readFileSync(new URL('../plugins/tasks/src/ui/panels.mjs', import.meta.url), 'utf8');
  assert.match(panels, /state === 'cancelled' \? 'tasks_note_result_cancelled'/);
  for (const lang of ['ja', 'en']) assert.ok(DICT[lang].tasks_note_result_cancelled, lang);
  assert.equal(DICT.ja.tasks_note_result_cancelled, '担当への依頼が取りやめになりました');
});

// ── (3) 親をしまうと下の木も一緒に
test('(3) 親をしまうと下の木も一緒にしまい、戻すと一緒に戻す（先にしまっていた子は戻さない）・取り消しは木ごと・しまった物の一覧は親の行だけ', async () => {
  const early = '2026-12-01T00:00:00.000Z';
  const s = humanSetup({
    projects: [P('projLive0001'), P('inboxOwner1', { isInbox: true })],
    items: [
      t('itemPare0001', 'projLive0001', 'Parent'),
      t('itemChil0001', 'projLive0001', 'Child', { parentId: 'itemPare0001' }),
      t('itemGran0001', 'projLive0001', 'Grandchild', { parentId: 'itemChil0001' }),
      t('itemChil0002', 'projLive0001', 'Child put away before', { parentId: 'itemPare0001', archivedAt: early }),
      t('itemOthe0001', 'projLive0001', 'Other'),
    ],
  });
  const D = s.fake.D;
  const row = id => D.items.find(i => i.id === id);
  const put = await s.call('item-patch', { params: { itemId: 'itemPare0001' }, body: { archived: true } });
  assert.equal(put.status, 200);
  for (const id of ['itemPare0001', 'itemChil0001', 'itemGran0001']) assert.ok(row(id).archivedAt, `${id} しまった`);
  assert.equal(row('itemChil0002').archivedAt, early, '先にしまっていた子の時刻は変えない');
  assert.equal(row('itemOthe0001').archivedAt, null, '木の外は変えない');
  // 下の物にも 1 つずつ履歴（同じ操作）
  const opOf = D.events.filter(e => e.action === 'archive');
  assert.deepEqual(opOf.map(e => e.itemId).sort(), ['itemChil0001', 'itemGran0001', 'itemPare0001']);
  assert.equal(new Set(opOf.map(e => e.opId)).size, 1);
  // しまった物の一覧: 親の行と、先に 1 つだけしまっていた子は親がしまわれている間は親の下（出さない）
  const ar = await s.call('archived');
  assert.deepEqual(ar.body.items.map(i => i.id), ['itemPare0001']);
  // 戻す: 一緒にしまった物だけが戻る
  const back = await s.call('item-patch', { params: { itemId: 'itemPare0001' }, body: { archived: false } });
  assert.equal(back.status, 200);
  for (const id of ['itemPare0001', 'itemChil0001', 'itemGran0001']) assert.equal(row(id).archivedAt, null, `${id} 戻った`);
  assert.equal(row('itemChil0002').archivedAt, early, '親より先にしまっていた子はしまったまま');
  assert.deepEqual((await s.call('archived')).body.items.map(i => i.id), ['itemChil0002']);
  // 取り消し（戻すの取り消し = もう一度しまう）は木ごと
  const peek = await s.call('undo-peek');
  assert.equal(peek.body.lastOp.count, 3, '戻すの操作は 3 つの物（親・子・孫）');
  const undo = await s.call('undo', { body: { target: peek.body.lastOp.opId } });
  assert.equal(undo.status, 200);
  for (const id of ['itemPare0001', 'itemChil0001', 'itemGran0001']) assert.ok(row(id).archivedAt, `${id} 取り消しで木ごとしまった`);
});

// ── (4) 中身の無い提案
test('(4) 中身（payload）の無い提案は「取り入れる」を出さず「わかった」だけ（判定・画面・辞書・指示書）', () => {
  for (const p of [null, undefined, {}, [], { patch: {} }, { children: [] }, { note: 'x' }, { patch: { status: 'done' } }]) assert.equal(suggestionHasChange(p), false, JSON.stringify(p));
  for (const p of [{ patch: { dueDate: '2026-12-20' } }, { children: [{ title: 'Draft' }] }, { assigneeUserId: null }, { patch: { priority: 'high' }, children: [] }]) assert.equal(suggestionHasChange(p), true, JSON.stringify(p));
  const panels = readFileSync(new URL('../plugins/tasks/src/ui/panels.mjs', import.meta.url), 'utf8');
  assert.match(panels, /suggestionHasChange\(n\.payload\)/);
  assert.match(panels, /'data-note-ok'/);
  for (const lang of ['ja', 'en']) for (const k of ['tasks_suggest_ok', 'tasks_suggest_seen']) assert.ok(DICT[lang][k], `${lang} ${k}`);
  assert.equal(DICT.ja.tasks_suggest_ok, 'わかった');
  // 秘書の指示書: payload の無い提案は書かず、AI の答えか一言に回す（kit は公開の package の外なので、ある時だけ見る）
  let kit = null;
  try { kit = readFileSync(new URL('../../kit/agents/secretary.md', import.meta.url), 'utf8'); } catch { kit = null; }
  if (kit) assert.match(kit, /`payload` の無い提案[^\n]*`suggestion` に書かず、AI の答え（`answer`）か返事の一言に回す/);
});
