// 予定とタスク: 仲立ちの口（スマホアプリ・plugins/tasks/src/bridge.mjs）の守り（仕様 2 の 29・46〜50）。
// (1) 受けるのは mobile の plugin が出した出来事だけ（名前と actor の両方）。人の形・鍵の形が違う頼みは捨てる
// (2) 読む: 結びつけの人に見える物だけが文書に入る（見えない物は名前も id も出ない）。答えは頼みの鍵でしか開かない
// (3) 書く: 人の口と同じ表（仕様 24）を通る。iPhone でできない操作は断る。相手が先に変えた時は断る
// (4) HTTP の /v1/bridge は誰にも開かない・runAs は決めた口だけ
// (5) 入りきらない文書は 完了の古い物から落とし、残る物の親は残す
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApi, registerBridge, BRIDGE_ROUTE_KEYS } from '../plugins/tasks/src/dispatch.mjs';
import { registerHumanRoutes } from '../plugins/tasks/src/routes-human.mjs';
import { TALK_ROUTES } from '../plugins/tasks/src/manifest.mjs';
import { createBridge, bridgeRequestOf, actionCallOf, fitProjectDoc, projectCounts, BRIDGE_REQUEST_TYPE, APP_ACTIONS, projectDocId } from '../plugins/tasks/src/bridge.mjs';
import { newOpener } from '../plugins/bridge-seal.mjs';
import { parseMain, parseProject, todaySections, treeRows } from '../apps/mobile/src/tasks/logic.ts';
import { fakeStore } from './tasks-fake-store.mjs';

const NOW = Date.parse('2026-12-18T03:00:00.000Z');
const cfg = { people: { owner1: { name: 'Owner' }, mate1: { name: 'Editor' }, mate2: { name: 'Viewer' }, stranger1: { name: 'Stranger' } }, companyOwners: { c1: 'owner1' }, ownerUserIds: ['owner1'], secretaryAgentId: 'ag1' };
const t = (id, projectId, title, extra = {}) => ({ id, projectId, parentId: null, kind: 'task', title, note: '', status: 'todo', priority: 'medium', startDate: null, dueDate: null, dueTime: null, startsAt: null, endsAt: null, allDay: false, location: '', assigneeUserId: null, recur: null, recurOriginId: null, recurDate: null, aiHint: '', suggestState: 'none', sortKey: 0, archivedAt: null, completedAt: null, createdBy: 'owner1', createdVia: 'screen', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...extra });
const SEED = {
  projects: [
    { id: 'projShared1', ownerUserId: 'owner1', name: 'Shared work', color: '', isInbox: false, isTemplate: false, sortKey: 1, archivedAt: null },
    { id: 'projSecret1', ownerUserId: 'owner1', name: 'Secret project', color: '', isInbox: false, isTemplate: false, sortKey: 2, archivedAt: null },
    { id: 'inboxOwner1', ownerUserId: 'owner1', name: 'Inbox', color: '', isInbox: true, isTemplate: false, sortKey: 0, archivedAt: null },
  ],
  shares: [{ projectId: 'projShared1', userId: 'mate1', role: 'edit' }, { projectId: 'projShared1', userId: 'mate2', role: 'view' }],
  items: [
    t('itemAAAA01', 'projShared1', 'Shared A', { assigneeUserId: 'mate2', dueDate: '2026-12-18' }),
    t('itemBBBB01', 'projShared1', 'Shared B', { sortKey: 1, status: 'doing' }),
    t('itemBBBB02', 'projShared1', 'Shared B child', { parentId: 'itemBBBB01', status: 'done', completedAt: '2026-12-02T00:00:00.000Z' }),
    t('itemBBBB03', 'projShared1', 'Shared B child 2', { parentId: 'itemBBBB01', updatedAt: '2026-12-10T00:00:00.000Z' }),
    t('itemEEEE01', 'projShared1', 'Shared event', { kind: 'event', startsAt: '2026-12-18T01:00:00.000Z', endsAt: '2026-12-18T02:00:00.000Z', recur: { freq: 'weekly', every: 1, until: null } }),
    t('itemXXXX01', 'projSecret1', 'Secret plan', { dueDate: '2026-12-18', note: 'secret note' }),
    t('itemXXXX02', 'projSecret1', 'Secret child', { parentId: 'itemXXXX01' }),
  ],
  labels: [{ id: 'labelSec01', ownerUserId: 'owner1', name: 'SecretLabel', color: '', archivedAt: null }, { id: 'labelSh001', ownerUserId: 'owner1', name: 'SharedLabel', color: '', archivedAt: null }],
  itemLabels: [{ itemId: 'itemXXXX01', labelId: 'labelSec01' }, { itemId: 'itemAAAA01', labelId: 'labelSh001' }],
  comments: [{ id: 'commX00001', itemId: 'itemXXXX01', authorUserId: 'owner1', via: 'screen', body: 'secret comment', mentions: [], createdAt: '2026-12-02T00:00:00.000Z' }, { id: 'commA00001', itemId: 'itemAAAA01', authorUserId: 'owner1', via: 'screen', body: 'shared comment', mentions: [], createdAt: '2026-12-02T00:00:00.000Z' }],
  events: [
    { id: 'evX0000001', seq: 1, opId: 'opSecret01', projectId: 'projSecret1', itemId: 'itemXXXX01', actorUserId: 'owner1', via: 'screen', action: 'edit', oldValue: { title: 'Secret old' }, newValue: { title: 'Secret plan' }, targetUserId: null, undoneAt: null, createdAt: '2026-12-02T00:00:00.000Z' },
    // itemBBBB03 は 12-10 に持ち主が変えた（端末が 12-05 の版を見ていた時は「相手が先に変えた」）
    { id: 'evB0000003', seq: 2, opId: 'opShared03', projectId: 'projShared1', itemId: 'itemBBBB03', actorUserId: 'owner1', via: 'screen', action: 'edit', oldValue: { dueDate: null }, newValue: { dueDate: '2026-12-22' }, targetUserId: null, undoneAt: null, createdAt: '2026-12-10T00:00:00.000Z' },
  ],
  reminders: [], handoffs: [], files: [], chunks: [],
};
const SECRET = /secret(?!ary)|XXXX|labelSec|commX|evX0/i;

function setup(seed = SEED) {
  const fake = fakeStore(seed);
  const ctx = {
    agents: { list: async () => [], get: async () => null },
    issues: { list: async () => [], create: async x => x, createComment: async () => ({}) },
    companies: { get: async () => ({ id: 'c1', name: 'Company one' }) },
    access: { members: { list: async () => [{ principalType: 'user', principalId: 'owner1', status: 'active' }] } },
  };
  const deps = { store: fake.store, ctx, now: () => NOW, hash: s => createHash('sha256').update(s).digest('hex'), cfgOf: async () => cfg, warn: () => {} };
  const stub = router => { for (const k of ['notes', 'note-decide', 'consult']) router.human(k, async () => ({ status: 200, body: { ok: true } })); for (const r of TALK_ROUTES) router.talk(r.routeKey, async () => ({ status: 200, body: { ok: true } })); router.system('tick', async () => ({ status: 200, body: { ok: true } })); };
  const api = createApi(deps, [registerHumanRoutes, stub, registerBridge]);
  const bridge = createBridge({ runAs: api.runAs, now: () => NOW });
  const opener = newOpener();
  let n = 0;
  const ev = (userId, op, over = {}) => ({ eventType: BRIDGE_REQUEST_TYPE, actorType: 'plugin', actorId: 'aioffice.mobile', companyId: 'c1', payload: { v: 1, requestId: `req-${(n++).toString().padStart(6, '0')}`, bindingId: 'bind-1', userId, key: opener.pub, op }, ...over });
  // 答えの出来事を開く（mobile の plugin と同じ開け方）
  const open = outs => outs.map(o => ({ kind: o.kind, value: opener.open(o.sealed, o.requestId), raw: o }));
  return { fake, api, bridge, ev, open, opener };
}

test('(1) mobile の plugin が出した出来事だけを頼みとして受ける', () => {
  const { ev } = setup();
  assert.equal(bridgeRequestOf(ev('mate1', { kind: 'read' })).ok, true);
  // 名前は合っていても actor がほかの plugin（本体は actor に出し手の id を付ける）
  assert.equal(bridgeRequestOf(ev('mate1', { kind: 'read' }, { actorId: 'other.plugin' })).reason, 'spoofed');
  assert.equal(bridgeRequestOf(ev('mate1', { kind: 'read' }, { actorType: 'user' })).reason, 'spoofed');
  // ほかの plugin が同じ名前を出しても、本体は plugin.<その plugin>.<名前> にする
  assert.equal(bridgeRequestOf(ev('mate1', { kind: 'read' }, { eventType: 'plugin.other.plugin.tasks-bridge', actorId: 'other.plugin' })).reason, 'not-bridge');
  assert.equal(bridgeRequestOf(ev('board', { kind: 'read' })).reason, 'bad-user');
  assert.equal(bridgeRequestOf(ev('local-board', { kind: 'read' })).reason, 'bad-user');
  const e = ev('mate1', { kind: 'read' }); e.payload.key = 'not a key';
  assert.equal(bridgeRequestOf(e).reason, 'bad-key');
  assert.equal(bridgeRequestOf(ev('mate1', { kind: 'share' })).reason, 'bad-op');
});

test('(1) ほかの plugin の名乗りには何も返さない（文書も、断りも）', async () => {
  const { bridge, ev } = setup();
  assert.deepEqual(await bridge.handle(ev('owner1', { kind: 'read' }, { actorId: 'other.plugin' })), []);
  assert.deepEqual(await bridge.handle(ev('owner1', { kind: 'read' }, { eventType: 'plugin.other.tasks-bridge', actorId: 'other' })), []);
});

test('(2) 読む: 見えない物は出ない（相手 2 人・名簿の外の人）。答えは頼みの鍵でしか開かない', async () => {
  for (const who of ['mate1', 'mate2', 'stranger1']) {
    const { bridge, ev, open } = setup();
    const outs = await bridge.handle(ev(who, { kind: 'read' }));
    assert.ok(outs.length >= 1);
    // 封の中身は平文で出来事に載らない（ほかの plugin が購読しても読めない）
    assert.doesNotMatch(JSON.stringify(outs), /Shared|Inbox|Owner|Editor|Viewer/);
    const other = newOpener();
    for (const o of outs) assert.equal(other.open(o.sealed, o.requestId), null, 'another key cannot open');
    const parts = open(outs);
    for (const p of parts) assert.ok(p.value, `${who}: a part could not be opened`);
    assert.doesNotMatch(JSON.stringify(parts.map(p => p.value)), SECRET, `${who} leaked`);
    const main = parts.find(p => p.kind === 'main').value;
    assert.equal(main.body.me.userId, who);
    const ids = main.body.projects.map(p => p.id);
    if (who === 'stranger1') assert.ok(!ids.includes('projShared1'));
    else assert.ok(ids.includes('projShared1'));
    assert.ok(!ids.includes('projSecret1'));
    assert.deepEqual(main.docIds, ids.map(projectDocId));
  }
});

test('(2) 持ち主には全部が出る。完了率は plugin が数えた物・繰り返しの予定は回を並べる・今日の物', async () => {
  const { bridge, ev, open } = setup();
  const parts = open(await bridge.handle(ev('owner1', { kind: 'read' })));
  const main = parts.find(p => p.kind === 'main').value.body;
  assert.equal(main.kind, 'aioffice.tasks');
  assert.equal(main.tab, undefined, 'no tab: the generic plugin tab must not take it');
  assert.deepEqual(main.screens[0].actions.map(a => a.id), APP_ACTIONS);
  const shared = main.projects.find(p => p.id === 'projShared1');
  assert.deepEqual([shared.progress.done, shared.progress.total], [0, 2]);
  assert.equal(shared.counts.tasks, 4);
  assert.equal(shared.counts.events, 1);
  assert.equal(shared.counts.dueToday, 1);
  assert.deepEqual(shared.audience.map(a => a.userId).sort(), ['mate1', 'mate2', 'owner1']);
  assert.ok(main.today.due.some(i => i.id === 'itemXXXX01'));
  assert.ok(main.today.events.some(i => i.id === 'itemEEEE01'));
  const doc = parts.find(p => p.kind === 'doc' && p.value.docId === 'p-projShared1').value.body;
  const b = doc.items.find(i => i.id === 'itemBBBB01');
  assert.deepEqual([b.progress.done, b.progress.total, b.progress.percent], [1, 2, 50]);
  const event = doc.items.find(i => i.id === 'itemEEEE01');
  assert.ok(event.occ.length >= 20, 'weekly occurrences over about seven months');
  assert.equal(event.status, undefined, 'an event has no status');
  assert.ok(doc.items.find(i => i.id === 'itemAAAA01').detail.comments.some(c => c.body === 'shared comment'));
  assert.deepEqual(doc.people.map(p => p.userId).sort(), ['mate1', 'mate2', 'owner1']);
});

test('(3) 書く: 人の口と同じ表を通る（見るだけ・担当・見えない物・iPhone でできない操作）', async () => {
  const { bridge, ev, open, fake } = setup();
  const act = async (who, row) => open(await bridge.handle(ev(who, { kind: 'action', row: { id: `row-${row.clientActionId}`, ...row } })))[0].value;
  // 見るだけの相手は、担当でない物の状態を変えられない
  const r1 = await act('mate2', { actionId: 'patch', clientActionId: 'cid-0001', params: { itemId: 'itemBBBB01' }, input: { status: 'done' } });
  assert.equal(r1.result.ok, false);
  assert.match(r1.result.reason, /^forbidden:view_only/);
  // 自分が担当の物はできる（via bridge で履歴に残る）
  const r2 = await act('mate2', { actionId: 'patch', clientActionId: 'cid-0002', params: { itemId: 'itemAAAA01' }, input: { status: 'doing' } });
  assert.deepEqual(r2.result, { ok: true });
  assert.equal(r2.clientActionId, 'cid-0002');
  assert.equal(fake.D.items.find(i => i.id === 'itemAAAA01').status, 'doing');
  assert.ok(fake.D.events.some(e => e.itemId === 'itemAAAA01' && e.via === 'bridge' && e.actorUserId === 'mate2'));
  // 同じ操作の送り直しは二重にしない（opId は clientActionId から決まる）
  const again = await act('mate2', { actionId: 'patch', clientActionId: 'cid-0002', params: { itemId: 'itemAAAA01' }, input: { status: 'doing' } });
  assert.deepEqual(again.result, { ok: true });
  // 見えない物は在るかどうかも返さない
  const r3 = await act('mate1', { actionId: 'patch', clientActionId: 'cid-0003', params: { itemId: 'itemXXXX01' }, input: { status: 'done' } });
  assert.equal(r3.result.reason, 'not_found:not found');
  assert.equal(fake.D.items.find(i => i.id === 'itemXXXX01').status, 'todo');
  // iPhone でできない操作（公開・子に分ける）は口に渡さない
  const r4 = await act('owner1', { actionId: 'share', clientActionId: 'cid-0004', params: { projectId: 'projShared1' }, input: { userId: 'stranger1' } });
  assert.equal(r4.result.reason, 'forbidden:unknown_action');
  const r5 = await act('owner1', { actionId: 'patch', clientActionId: 'cid-0005', params: { itemId: 'itemBBBB01' }, input: { parentId: 'itemAAAA01' } });
  assert.equal(r5.result.ok, false, 'reparent is not an iPhone operation');
  // 足す（受け皿）・コメント
  const r6 = await act('mate1', { actionId: 'create', clientActionId: 'cid-0006', input: { kind: 'task', title: 'From phone', projectId: 'projShared1', dueDate: '2026-12-20' } });
  assert.deepEqual(r6.result, { ok: true });
  const made = fake.D.items.find(i => i.title === 'From phone');
  assert.equal(made.createdVia, 'bridge');
  assert.equal(made.dueDate, '2026-12-20');
  const r7 = await act('mate2', { actionId: 'create', clientActionId: 'cid-0007', input: { kind: 'task', title: 'Viewer add', projectId: 'projShared1' } });
  assert.equal(r7.result.ok, false);
  const r8 = await act('mate2', { actionId: 'comment', clientActionId: 'cid-0008', params: { itemId: 'itemAAAA01' }, input: { body: 'from the phone' } });
  assert.deepEqual(r8.result, { ok: true });
  assert.equal(fake.D.comments.find(c => c.body === 'from the phone').via, 'bridge');
});

test('(3) 相手が先に変えた時は断る（自分の変更の続きは通す）', async () => {
  const { bridge, ev, open, fake } = setup();
  fake.D.items.find(i => i.id === 'itemBBBB03').updatedAt = '2026-12-10T00:00:00.000Z';
  const act = async (who, row) => open(await bridge.handle(ev(who, { kind: 'action', row: { id: `row-${row.clientActionId}`, ...row } })))[0].value;
  const r = await act('mate1', { actionId: 'patch', clientActionId: 'cid-0101', params: { itemId: 'itemBBBB03' }, input: { dueDate: '2026-12-23' }, rowVersion: '2026-12-05T00:00:00.000Z' });
  assert.equal(r.result.ok, false);
  assert.equal(r.result.reason, 'changed_by_other:Owner');
  // 端末が今の版を見ていれば通る
  const ok = await act('mate1', { actionId: 'patch', clientActionId: 'cid-0102', params: { itemId: 'itemBBBB03' }, input: { dueDate: '2026-12-23' }, rowVersion: '2026-12-10T00:00:00.000Z' });
  assert.deepEqual(ok.result, { ok: true });
  // 持ち主自身の変更だけが後にある時は断らない
  const own = await act('owner1', { actionId: 'patch', clientActionId: 'cid-0103', params: { itemId: 'itemBBBB03' }, input: { priority: 'high' }, rowVersion: '2026-12-05T00:00:00.000Z' });
  assert.equal(own.result.ok, false, 'mate1 changed it after 12-05');
});

test('(4) HTTP の /v1/bridge は持ち主にも 403・runAs は決めた口だけ', async () => {
  const { api } = setup();
  const r = await api({ routeKey: 'bridge', method: 'POST', path: '/v1/bridge', params: {}, query: { companyId: 'c1' }, body: { userId: 'mate1' }, actor: { actorType: 'user', actorId: 'owner1', userId: 'owner1' }, companyId: 'c1', headers: {} });
  assert.equal(r.status, 403);
  assert.equal(r.body.reason, 'bridge_by_plugin_event_only');
  for (const k of ['share-set', 'share-end', 'handoff', 'items-bulk', 'item-move', 'export', 'undo', 'label-create', 'tick']) {
    assert.ok(!BRIDGE_ROUTE_KEYS.includes(k), k);
    assert.equal((await api.runAs('owner1', 'c1', k, {})).status, 403, k);
  }
  assert.equal((await api.runAs('board', 'c1', 'me', {})).status, 403);
});

test('(3) 操作の本文: できる欄だけを人の口へ渡す', () => {
  const h = s => createHash('sha256').update(s).digest('hex');
  const c = actionCallOf({ id: 'r1', actionId: 'patch', clientActionId: 'cid-1', params: { itemId: 'itemAAAA01' }, input: { status: 'done', title: 'renamed', parentId: 'x', recur: { freq: 'daily' } } }, h);
  assert.equal(c.ok, true);
  assert.deepEqual(Object.keys(c.body).sort(), ['opId', 'status']);
  assert.match(c.body.opId, /^app_[0-9a-f]{40}$/);
  assert.equal(actionCallOf({ id: 'r2', actionId: 'patch', params: { itemId: 'itemAAAA01' }, input: { title: 'only title' } }, h).ok, false);
  assert.equal(actionCallOf({ id: 'r3', actionId: 'comment', params: { itemId: '../x' }, input: { body: 'x' } }, h).ok, false);
  const ev = actionCallOf({ id: 'r4', actionId: 'create', input: { kind: 'event', title: 'Meet', startsAt: '2026-12-21T05:00:00.000Z', endsAt: '2026-12-21T06:00:00.000Z', dueDate: '2026-12-21' } }, h);
  assert.deepEqual(Object.keys(ev.body).sort(), ['endsAt', 'kind', 'opId', 'startsAt', 'title']);
});

test('(5) 入りきらない文書: 中身 → 古い完了 → 完了 → 閉じていない物の順に落とし、残る物の親は残す', () => {
  const big = 'x'.repeat(4000);
  const it = (id, extra = {}) => ({ id, parentId: null, kind: 'task', status: 'todo', title: id, updatedAt: '2026-12-01T00:00:00.000Z', ...extra });
  const items = [
    it('parent0001', { status: 'done', completedAt: '2026-10-01T00:00:00.000Z' }),
    it('child00001', { parentId: 'parent0001', detail: { note: big } }),
    it('olddone001', { status: 'done', completedAt: '2026-10-01T00:00:00.000Z', note: big }),
    it('newdone001', { status: 'done', completedAt: '2026-12-15T00:00:00.000Z', note: big }),
  ];
  const d1 = fitProjectDoc({ items }, { now: NOW, budget: 9000 });
  assert.equal(d1.detailTrimmed, true);
  assert.ok(!d1.items.find(i => i.id === 'child00001').detail);
  const d2 = fitProjectDoc({ items }, { now: NOW, budget: 6000 });
  assert.equal(d2.trimmed, true);
  assert.ok(!d2.items.some(i => i.id === 'olddone001'));
  assert.ok(d2.items.some(i => i.id === 'parent0001'), 'the parent of a kept child stays');
  assert.ok(d2.items.some(i => i.id === 'newdone001'));
  const d3 = fitProjectDoc({ items }, { now: NOW, budget: 1500 });
  assert.ok(d3.items.every(i => i.id !== 'newdone001'));
  assert.ok(Buffer.byteLength(JSON.stringify(d3)) <= 1500);
});

test('プロジェクトの数: しまった物は数えない・遅れと今日・取りやめ', () => {
  const c = projectCounts([
    { kind: 'task', status: 'todo', dueDate: '2026-12-17' }, { kind: 'task', status: 'doing', dueDate: '2026-12-18', assigneeUserId: 'u1' },
    { kind: 'task', status: 'cancelled' }, { kind: 'task', status: 'todo', archived: true }, { kind: 'event' },
  ], { today: '2026-12-18', userId: 'u1' });
  assert.deepEqual(c, { tasks: 3, events: 1, dueToday: 1, late: 1, cancelled: 1, handoff: 0, mine: 1 });
});

test('iPhone の今日には自分の物だけ。共有詳細では他の担当の親・子・孫と進捗を残す', async () => {
  const seed = structuredClone(SEED);
  seed.items.push(
    t('lateItem01', 'projShared1', 'Late', { assigneeUserId: 'mate2', dueDate: '2026-12-17' }),
    t('doneItem01', 'projShared1', 'Done child', { parentId: 'itemAAAA01', status: 'done' }),
    t('doneItem02', 'projShared1', 'Done grandchild', { parentId: 'doneItem01', status: 'done' }),
    t('openItem01', 'projShared1', 'My child', { parentId: 'itemBBBB03', assigneeUserId: 'mate1', dueDate: '2026-12-18' }),
    t('doneItem03', 'projShared1', 'Sibling', { parentId: 'itemBBBB03', status: 'done' }),
  );
  const { bridge } = setup(seed);
  const read = async who => {
    const { main, parts } = await bridge.read(who, 'c1');
    const { today } = parseMain(main);
    const ids = todaySections(today).flatMap(s => s.items.filter(x => x.kind === 'task').map(x => x.id));
    return { ids, prompts: today.askComplete.map(a => a.itemId), parts };
  };
  const owner = await read('owner1');
  const editor = await read('mate1');
  const viewer = await read('mate2');
  assert.deepEqual(editor.ids, ['openItem01']);
  assert.deepEqual(viewer.ids.sort(), ['itemAAAA01', 'lateItem01']);
  assert.ok(owner.ids.includes('itemXXXX01'));
  assert.ok(!owner.ids.some(id => ['itemAAAA01', 'lateItem01', 'openItem01'].includes(id)));
  assert.deepEqual(owner.prompts, []);
  assert.deepEqual(editor.prompts, []);
  assert.deepEqual(viewer.prompts, ['itemAAAA01']);
  const doc = parseProject(editor.parts.find(p => p.docId === 'p-projShared1').body);
  const rows = treeRows(doc.items, new Set());
  assert.equal(rows.find(r => r.item.id === 'openItem01').depth, 2);
  assert.ok(!treeRows(doc.items, new Set(['itemBBBB01'])).some(r => r.item.id === 'openItem01'));
  const get = id => doc.items.find(x => x.id === id);
  assert.equal(get('openItem01').parentId, 'itemBBBB03');
  assert.equal(get('itemBBBB03').parentId, 'itemBBBB01');
  assert.equal(get('itemBBBB03').progress.percent, 50);
  assert.equal(get('itemBBBB01').progress.percent, 50);
  assert.equal(get('itemAAAA01').progress.percent, 100);
  assert.deepEqual((await read('stranger1')).ids, []);
});
