// 予定とタスク: 人の口の守り（仕様 2 の 24〜29）を、全部の人の口に対して表で回す。
// 口の層は dispatch.mjs（人の決め方）→ routes-human.mjs（だれが何をできるか）→ store（メモリの偽物。見える・書けるは scope.role で決める）。
// (1) 持ち主でも相手でもない物は、どの読む口にも出ず、どの書く口でも変わらない
// (2) 見るだけの相手は書けないが、自分が担当の物の状態とコメントは変えられる
// (3) userId の無い actor・'board'・'local-board'・担当の鍵は 403
// (4) 公開をやめた後は見えず、相手が担当だった物は担当なしに戻る
// (5) 名簿に無い人には公開できない
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApi, registerBridge } from '../plugins/tasks/src/dispatch.mjs';
import { registerHumanRoutes } from '../plugins/tasks/src/routes-human.mjs';
import { HUMAN_ROUTES, TALK_ROUTES, SYSTEM_ROUTES } from '../plugins/tasks/src/manifest.mjs';
import { createBridge } from '../plugins/tasks/src/bridge.mjs';
import { fakeStore } from './tasks-fake-store.mjs';

const NOW = Date.parse('2026-12-18T03:00:00.000Z');
const cfg = { people: { owner1: { name: 'Owner' }, mate1: { name: 'Editor' }, mate2: { name: 'Viewer' }, stranger1: { name: 'Stranger' } }, companyOwners: { c1: 'owner1' }, ownerUserIds: ['owner1'], secretaryAgentId: 'ag1' };
const t = (id, projectId, title, extra = {}) => ({ id, projectId, parentId: null, kind: 'task', title, note: '', status: 'todo', priority: 'medium', startDate: null, dueDate: null, dueTime: null, startsAt: null, endsAt: null, allDay: false, location: '', assigneeUserId: null, recur: null, recurOriginId: null, recurDate: null, aiHint: '', suggestState: 'none', sortKey: 0, archivedAt: null, completedAt: null, createdBy: 'owner1', createdVia: 'screen', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...extra });
const SEED = {
  projects: [
    { id: 'projShared1', ownerUserId: 'owner1', name: 'Shared work', color: '', isInbox: false, isTemplate: false, sortKey: 1, archivedAt: null },
    { id: 'projSecret1', ownerUserId: 'owner1', name: 'Secret project', color: '', isInbox: false, isTemplate: false, sortKey: 2, archivedAt: null },
    { id: 'inboxOwner1', ownerUserId: 'owner1', name: 'Inbox', color: '', isInbox: true, isTemplate: false, sortKey: 0, archivedAt: null },
    { id: 'projMate2001', ownerUserId: 'mate2', name: 'Viewer own', color: '', isInbox: false, isTemplate: false, sortKey: 0, archivedAt: null },
    { id: 'projMate1001', ownerUserId: 'mate1', name: 'Editor own', color: '', isInbox: false, isTemplate: false, sortKey: 0, archivedAt: null },
  ],
  shares: [{ projectId: 'projShared1', userId: 'mate1', role: 'edit' }, { projectId: 'projShared1', userId: 'mate2', role: 'view' }],
  items: [
    t('itemAAAA01', 'projShared1', 'Shared A', { assigneeUserId: 'mate2' }),
    t('itemBBBB01', 'projShared1', 'Shared B', { sortKey: 1 }),
    t('itemBBBB02', 'projShared1', 'Shared B child', { parentId: 'itemBBBB01', status: 'done', completedAt: '2026-12-02T00:00:00.000Z' }),
    t('itemEEEE01', 'projShared1', 'Shared event', { kind: 'event', startsAt: '2026-12-18T01:00:00.000Z', endsAt: '2026-12-18T02:00:00.000Z', recur: { freq: 'weekly', every: 1, until: null } }),
    t('itemXXXX01', 'projSecret1', 'Secret plan', { dueDate: '2026-12-18', note: 'secret note' }),
    t('itemXXXX02', 'projSecret1', 'Secret child', { parentId: 'itemXXXX01' }),
    t('itemXXXX03', 'projSecret1', 'Secret meeting', { kind: 'event', startsAt: '2026-12-18T05:00:00.000Z', recur: { freq: 'daily', every: 1, until: null } }),
  ],
  labels: [{ id: 'labelSec01', ownerUserId: 'owner1', name: 'SecretLabel', color: '', archivedAt: null }, { id: 'labelSh001', ownerUserId: 'owner1', name: 'SharedLabel', color: '', archivedAt: null }],
  itemLabels: [{ itemId: 'itemXXXX01', labelId: 'labelSec01' }, { itemId: 'itemAAAA01', labelId: 'labelSh001' }],
  comments: [{ id: 'commX00001', itemId: 'itemXXXX01', authorUserId: 'owner1', via: 'screen', body: 'secret comment', mentions: [], createdAt: '2026-12-02T00:00:00.000Z' }, { id: 'commA00001', itemId: 'itemAAAA01', authorUserId: 'owner1', via: 'screen', body: 'shared comment', mentions: [], createdAt: '2026-12-02T00:00:00.000Z' }],
  files: [
    { id: 'fileX00001', itemId: 'itemXXXX01', kind: 'file', name: 'secret.txt', url: null, mime: 'text/plain', size: 3, chunks: 1, addedBy: 'owner1', completeAt: '2026-12-02T00:00:00.000Z', removedAt: null },
    { id: 'fileA00001', itemId: 'itemAAAA01', kind: 'file', name: 'shared.txt', url: null, mime: 'text/plain', size: 3, chunks: 1, addedBy: 'owner1', completeAt: '2026-12-02T00:00:00.000Z', removedAt: null },
  ],
  chunks: [{ fileId: 'fileX00001', seq: 0, bytes: 3, body: 'c2Vj' }, { fileId: 'fileA00001', seq: 0, bytes: 3, body: 'c2hh' }],
  events: [{ id: 'evX0000001', seq: 1, opId: 'opSecret01', projectId: 'projSecret1', itemId: 'itemXXXX01', actorUserId: 'owner1', via: 'screen', action: 'edit', oldValue: { title: 'Secret old' }, newValue: { title: 'Secret plan' }, targetUserId: null, undoneAt: null }],
  reminders: [{ id: 'remiX00001', itemId: 'itemXXXX01', userId: 'owner1', remindAt: '2026-12-18T00:00:00.000Z', minutesBefore: null, removedAt: null }],
  handoffs: [{ id: 'handX00001', itemId: 'itemXXXX01', companyId: 'c1', agentId: 'ag1', issueId: 'issueSecret', byUserId: 'owner1', via: 'screen', state: 'open', seenAt: null }],
};
const SECRET = /secret(?!ary)|XXXX|labelSec|commX|fileX|handX|evX0|remiX/i;

function setup(seed = SEED, config = cfg) {
  const fake = fakeStore(seed);
  const issues = [];
  const ctx = {
    agents: { list: async () => [{ id: 'ag1', name: 'Agent one', status: 'idle' }], get: async id => (id === 'ag1' ? { id: 'ag1', name: 'Agent one', status: 'idle' } : null) },
    issues: { list: async ({ originId }) => issues.filter(i => i.originId === originId), create: async x => { const i = { id: `issue${issues.length + 1}`, ...x }; issues.push(i); return i; }, createComment: async () => ({}) },
    companies: { get: async () => ({ id: 'c1', name: 'Company one' }) },
    access: { members: { list: async () => [{ principalType: 'user', principalId: 'owner1', status: 'active' }] } },
  };
  const deps = { store: fake.store, ctx, now: () => NOW, hash: s => createHash('sha256').update(s).digest('hex'), cfgOf: async () => config, warn: () => {} };
  // 秘書の係の口（assist.mjs の人の口 3 つ・秘書の口・見張りの口）はここでは空の handler
  const stub = router => { for (const k of ['notes', 'note-decide', 'consult']) router.human(k, async () => ({ status: 200, body: { ok: true } })); for (const r of TALK_ROUTES) router.talk(r.routeKey, async () => ({ status: 200, body: { ok: true } })); router.system('tick', async () => ({ status: 200, body: { ok: true } })); };
  const api = createApi(deps, [registerHumanRoutes, stub, registerBridge]);
  let n = 0;
  const call = (who, routeKey, { params = {}, query = {}, body } = {}, actor) => {
    const route = HUMAN_ROUTES.find(r => r.routeKey === routeKey) || SYSTEM_ROUTES.find(r => r.routeKey === routeKey);
    const b = body && typeof body === 'object' && route.method !== 'GET' && route.method !== 'DELETE' && !('opId' in body) ? { opId: `op${who}${(n++).toString().padStart(4, '0')}`, ...body } : body;
    const q = route.method === 'DELETE' && !('opId' in query) ? { opId: `opdel${who}${(n++).toString().padStart(4, '0')}`, ...query } : query;
    return api({ routeKey, method: route.method, path: route.path, params, query: { companyId: 'c1', ...q }, body: b ?? (route.method === 'GET' || route.method === 'DELETE' ? undefined : { opId: `op${who}${(n++).toString().padStart(4, '0')}` }), actor: actor ?? { actorType: 'user', actorId: who, userId: who }, companyId: q.companyId || 'c1', headers: {} });
  };
  return { fake, call, issues, api };
}

// 読む口（どの人にも投げる）。見えない物を指す口は 404
const READS = [
  ['me', {}], ['projects', {}], ['projects', { query: { archived: '1' } }], ['projects', { query: { templates: '1' } }], ['today', {}],
  ['items', { query: { scope: 'all' } }], ['items', { query: { scope: 'all', f: JSON.stringify({ q: 'secret' }) } }], ['items', { query: { scope: 'all', f: JSON.stringify({ labelIds: ['labelSec01'] }) } }],
  ['items', { query: { projectId: 'projSecret1' } }, 404], ['item', { params: { itemId: 'itemXXXX01' } }, 404], ['item', { params: { itemId: 'itemXXXX02' } }, 404],
  ['comments', { params: { itemId: 'itemXXXX01' } }, 404], ['history', { params: { itemId: 'itemXXXX01' } }, 404],
  ['file-chunk-get', { params: { fileId: 'fileX00001', seq: '0' } }, 404],
  ['calendar', { query: { scope: 'all', from: '2026-12-01', to: '2026-12-31' } }], ['calendar', { query: { projectId: 'projSecret1', from: '2026-12-01', to: '2026-12-31' } }, 404],
  ['archived', {}], ['labels', {}], ['labels', { query: { projectId: 'projSecret1' } }, 404],
  ['export', { query: { scope: 'all' } }], ['export', { query: { projectId: 'projSecret1' } }, 404],
  ['shares', { params: { projectId: 'projSecret1' } }, 404], ['undo-peek', {}], ['filters', {}],
  ['handoff-preview', { params: { itemId: 'itemXXXX01' } }, 404],
];
// 書く口（見えない物に向ける）。全部 404（まとめて変えるは断った 1 件）・中身は変わらない
const WRITES = [
  ['project-create', { body: { name: 'From secret', fromTemplateId: 'projSecret1' } }, 404],
  ['project-patch', { params: { projectId: 'projSecret1' }, body: { name: 'Taken' } }, 404],
  ['project-duplicate', { params: { projectId: 'projSecret1' }, body: {} }, 404],
  ['share-set', { params: { projectId: 'projSecret1' }, body: { userId: 'stranger1', role: 'edit', confirm: true } }, 404],
  ['share-end', { params: { projectId: 'projSecret1', userId: 'mate1' } }, 404],
  ['item-create', { body: { projectId: 'projSecret1', title: 'Injected' } }, 404],
  ['item-create', { body: { projectId: 'projShared1', parentId: 'itemXXXX01', title: 'Under secret' } }, 404, 'mate1'],
  ['items-tree', { body: { projectId: 'projSecret1', nodes: [{ title: 'Injected' }] } }, 404],
  ['item-patch', { params: { itemId: 'itemXXXX01' }, body: { title: 'Taken', status: 'done' } }, 404],
  ['item-move', { params: { itemId: 'itemXXXX01' }, body: { projectId: 'projShared1', confirm: true } }, 404],
  ['item-move', { params: { itemId: 'itemBBBB01' }, body: { projectId: 'projSecret1', confirm: true } }, 404, 'mate1'],
  ['items-bulk', { body: { itemIds: ['itemXXXX01', 'itemXXXX02'], patch: { status: 'done' } } }, 'refused'],
  ['item-duplicate', { params: { itemId: 'itemXXXX01' }, body: { projectId: 'projShared1' } }, 404],
  ['occurrence-split', { params: { itemId: 'itemXXXX03' }, body: { occurrence: '2026-12-19', patch: { title: 'x' } } }, 404],
  ['comment-create', { params: { itemId: 'itemXXXX01' }, body: { body: 'hello' } }, 404],
  ['file-create', { params: { itemId: 'itemXXXX01' }, body: { kind: 'url', name: 'x', url: 'https://example.com' } }, 404],
  ['file-chunk-put', { params: { fileId: 'fileX00001', seq: '0' }, body: { bytes: 3, body: 'AAAA' } }, 404],
  ['file-remove', { params: { fileId: 'fileX00001' } }, 404],
  ['reminder-set', { params: { itemId: 'itemXXXX01' }, body: { remindAt: '2026-12-19T00:00:00.000Z' } }, 404],
  ['reminder-remove', { params: { reminderId: 'remiX00001' } }, 200],
  ['handoff', { params: { itemId: 'itemXXXX01' }, body: { agentId: 'ag1', confirm: true } }, 404],
  ['handoff-seen', { params: { handoffId: 'handX00001' }, body: { complete: true } }, 404],
  ['label-patch', { params: { labelId: 'labelSec01' }, body: { name: 'Taken' } }, 404, 'stranger1'],
  ['undo', { body: { target: 'opSecret01' } }, 404],
];
const secretRows = D => JSON.stringify({ p: D.projects.filter(p => p.id === 'projSecret1'), i: D.items.filter(i => i.projectId === 'projSecret1' || /XXXX/.test(i.id)), l: D.labels, il: D.itemLabels.filter(x => /XXXX/.test(x.itemId)), c: D.comments.filter(c => /XXXX/.test(c.itemId)), f: D.files.filter(f => /XXXX/.test(f.itemId)), ch: D.chunks.filter(c => c.fileId === 'fileX00001'), r: D.reminders, h: D.handoffs, s: D.shares.filter(s => s.projectId === 'projSecret1') });

test('(1) 持ち主でも相手でもない物は、どの読む口にも出ない（相手・名簿の人・編集の相手）', async () => {
  for (const viewer of ['stranger1', 'mate1', 'mate2']) {
    const { call, fake } = setup();
    for (const [key, req, status = 200] of READS) {
      const r = await call(viewer, key, req);
      assert.equal(r.status, status, `${viewer} ${key} ${JSON.stringify(req)} → ${JSON.stringify(r.body).slice(0, 200)}`);
      assert.doesNotMatch(JSON.stringify(r.body), SECRET, `${viewer} ${key} leaked`);
      if (status === 404) assert.equal(r.body.error, 'not_found');
    }
    assert.ok(fake.calls.length > 0 && fake.calls.every(c => c.userId === viewer), `${viewer}: the store was asked for someone else`);
  }
});

test('(1) 持ち主には同じ口で見える（試験の物が在ることの確かめ）', async () => {
  const { call } = setup();
  const all = await call('owner1', 'items', { query: { scope: 'all', f: JSON.stringify({ q: 'secret' }) } });
  assert.deepEqual(all.body.items.map(i => i.id).sort(), ['itemXXXX01', 'itemXXXX02', 'itemXXXX03']);
  const byNote = await call('owner1', 'items', { query: { scope: 'all', f: JSON.stringify({ q: 'note' }) } });
  assert.deepEqual(byNote.body.items.map(i => i.id), ['itemXXXX01']);
  assert.equal(byNote.body.items[0].note, undefined);
  const item = await call('owner1', 'item', { params: { itemId: 'itemXXXX01' } });
  assert.equal(item.status, 200);
  assert.equal(item.body.item.note, 'secret note');
  assert.equal(item.body.files.length, 1);
  assert.equal(item.body.reminders.length, 1);
  assert.equal(item.body.handoff.issueLinkable, true);
  assert.equal((await call('owner1', 'file-chunk-get', { params: { fileId: 'fileX00001', seq: '0' } })).body.body, 'c2Vj');
  const cal = await call('owner1', 'calendar', { query: { scope: 'all', from: '2026-12-14', to: '2026-12-20' } });
  assert.ok(cal.body.days['2026-12-18'].some(e => e.item.id === 'itemXXXX01'));
  const items = await call('owner1', 'items', { query: { projectId: 'projSecret1' } });
  assert.deepEqual(items.body.projectProgress && [items.body.projectProgress.done, items.body.projectProgress.total], [0, 1]);
});

test('(1) 見えない物に向けた書く口は 404 で、中身は何も変わらない', async () => {
  for (const viewer of ['stranger1', 'mate1', 'mate2']) {
    const { call, fake } = setup();
    const before = secretRows(fake.D);
    for (const [key, req, expect, only] of WRITES) {
      if (only && only !== viewer) continue;
      const r = await call(viewer, key, req);
      if (expect === 'refused') {
        // 返すのは呼んだ側が送った id と not_found だけ（在るかどうかも返さない）
        assert.equal(r.status, 200, key); assert.equal(r.body.changed, 0);
        assert.deepEqual(r.body.refused, req.body.itemIds.map(itemId => ({ itemId, error: 'not_found', reason: 'not found' })), key);
        continue;
      }
      assert.equal(r.status, expect, `${viewer} ${key} → ${JSON.stringify(r.body).slice(0, 200)}`);
      assert.doesNotMatch(JSON.stringify(r.body), SECRET, `${viewer} ${key} leaked`);
    }
    assert.equal(secretRows(fake.D), before, `${viewer}: the secret rows changed`);
    assert.ok(fake.calls.every(c => c.userId === viewer));
  }
});

test('(2) 見るだけの相手は書けないが、自分が担当の物の状態とコメントは変えられる', async () => {
  const { call, fake } = setup();
  const v = 'mate2';
  const table = [
    ['item-patch', { params: { itemId: 'itemBBBB01' }, body: { title: 'Changed' } }, 403, 'view_only'],
    ['item-patch', { params: { itemId: 'itemAAAA01' }, body: { title: 'Changed' } }, 403, 'view_only'],
    ['item-patch', { params: { itemId: 'itemAAAA01' }, body: { status: 'doing', title: 'Changed' } }, 403, 'view_only'],
    ['item-patch', { params: { itemId: 'itemBBBB01' }, body: { status: 'doing' } }, 403, 'view_only_not_assignee'],
    ['item-patch', { params: { itemId: 'itemAAAA01' }, body: { status: 'cancelled' } }, 403, 'view_only'],
    ['item-patch', { params: { itemId: 'itemAAAA01' }, body: { labelIds: [] } }, 403, 'view_only'],
    ['item-patch', { params: { itemId: 'itemAAAA01' }, body: { archived: true } }, 403, 'view_only'],
    ['item-patch', { params: { itemId: 'itemAAAA01' }, body: { assigneeUserId: null } }, 403, 'view_only'],
    ['comment-create', { params: { itemId: 'itemBBBB01' }, body: { body: 'hi' } }, 403, 'view_only_not_assignee'],
    ['item-create', { body: { projectId: 'projShared1', title: 'New' } }, 403, 'view_only'],
    ['items-tree', { body: { projectId: 'projShared1', nodes: [{ title: 'New' }] } }, 403, 'view_only'],
    ['file-create', { params: { itemId: 'itemAAAA01' }, body: { kind: 'url', name: 'x', url: 'https://example.com' } }, 403, 'view_only'],
    ['file-remove', { params: { fileId: 'fileA00001' } }, 403, 'view_only'],
    ['item-move', { params: { itemId: 'itemAAAA01' }, body: { projectId: 'projMate2001', confirm: true } }, 403, 'move_needs_write_on_both'],
    ['item-duplicate', { params: { itemId: 'itemAAAA01' }, body: {} }, 403, 'view_only'],
    ['occurrence-split', { params: { itemId: 'itemEEEE01' }, body: { occurrence: '2026-12-25', patch: { title: 'x' } } }, 403, 'view_only'],
    ['reminder-set', { params: { itemId: 'itemAAAA01' }, body: { remindAt: '2026-12-19T00:00:00.000Z' } }, 403, 'view_only'],
    ['handoff', { params: { itemId: 'itemAAAA01' }, body: { agentId: 'ag1', confirm: true } }, 403, 'view_only'],
    ['handoff-preview', { params: { itemId: 'itemAAAA01' } }, 403, 'view_only'],
    ['share-set', { params: { projectId: 'projShared1' }, body: { userId: 'stranger1', role: 'view', confirm: true } }, 403, 'view_only'],
    ['share-end', { params: { projectId: 'projShared1', userId: 'mate1' } }, 403, 'view_only'],
    ['project-patch', { params: { projectId: 'projShared1' }, body: { name: 'Mine now' } }, 403, 'view_only'],
    ['label-patch', { params: { labelId: 'labelSh001' }, body: { name: 'Mine now' } }, 403, 'owner_only'],
  ];
  const before = JSON.stringify(fake.D.items.filter(i => i.projectId === 'projShared1'));
  for (const [key, req, status, reason] of table) {
    const r = await call(v, key, req);
    assert.equal(r.status, status, `${key} ${JSON.stringify(req.body)} → ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, 'forbidden', key);
    assert.equal(r.body.reason, reason, key);
  }
  assert.equal(JSON.stringify(fake.D.items.filter(i => i.projectId === 'projShared1')), before, 'a refused write changed something');
  // 担当の物の状態とコメントは変えられる
  const ok1 = await call(v, 'item-patch', { params: { itemId: 'itemAAAA01' }, body: { status: 'doing' } });
  assert.equal(ok1.status, 200, JSON.stringify(ok1.body));
  assert.equal(ok1.body.item.status, 'doing');
  assert.equal(ok1.body.item.my.role, 'view');
  assert.equal(ok1.body.item.my.can.item_status, true);
  assert.equal(ok1.body.item.my.can.item_edit, false);
  assert.equal((await call(v, 'comment-create', { params: { itemId: 'itemAAAA01' }, body: { body: 'on it', mentions: ['owner1', 'stranger1'] } })).body.comment.mentions.join(), 'owner1');
  const bulk = await call(v, 'items-bulk', { body: { itemIds: ['itemAAAA01', 'itemBBBB01'], patch: { status: 'waiting' } } });
  assert.equal(bulk.body.changed, 1);
  assert.deepEqual(bulk.body.refused.map(x => [x.itemId, x.reason]), [['itemBBBB01', 'view_only_not_assignee']]);
  assert.equal(fake.D.items.find(i => i.id === 'itemAAAA01').status, 'waiting');
  assert.equal(fake.D.items.find(i => i.id === 'itemBBBB01').status, 'todo');
  // 取り消しも自分の直前の操作だけ（担当の状態を戻す）
  const peek = await call(v, 'undo-peek', {});
  const undo = await call(v, 'undo', { body: { target: peek.body.lastOp.opId } });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(fake.D.items.find(i => i.id === 'itemAAAA01').status, 'doing');
});

test('(2) 編集の相手は書ける・公開とプロジェクトの管理は持ち主だけ・添付は自分が足した物だけ外せる', async () => {
  const { call } = setup();
  assert.equal((await call('mate1', 'item-patch', { params: { itemId: 'itemBBBB01' }, body: { title: 'Edited' } })).status, 200);
  assert.equal((await call('mate1', 'share-set', { params: { projectId: 'projShared1' }, body: { userId: 'stranger1', role: 'view', confirm: true } })).body.reason, 'owner_only');
  assert.equal((await call('mate1', 'project-patch', { params: { projectId: 'projShared1' }, body: { name: 'x' } })).body.reason, 'owner_only');
  assert.equal((await call('mate1', 'file-remove', { params: { fileId: 'fileA00001' } })).body.reason, 'not_yours');
  const made = await call('mate1', 'file-create', { params: { itemId: 'itemBBBB01' }, body: { kind: 'url', name: 'link', url: 'https://example.com/a' } });
  assert.equal(made.status, 200);
  assert.equal((await call('mate1', 'file-remove', { params: { fileId: made.body.file.id } })).status, 200);
  // 見えない人を担当に: 編集の相手には「持ち主に公開を頼んで」・持ち主には「先に公開しますか」
  const a1 = await call('mate1', 'item-patch', { params: { itemId: 'itemBBBB01' }, body: { assigneeUserId: 'stranger1' } });
  assert.deepEqual([a1.status, a1.body.error, a1.body.ask], [409, 'assignee_cannot_see', 'ask_owner']);
  const a2 = await call('owner1', 'item-patch', { params: { itemId: 'itemBBBB01' }, body: { assigneeUserId: 'stranger1' } });
  assert.equal(a2.body.ask, 'share_first');
});

test('(3) userId の無い actor・board・local-board・担当の鍵は、全部の人の口で 403 no_user（store に触れない）', async () => {
  const actors = [
    { actorType: 'user', actorId: 'x' }, { actorType: 'user', actorId: 'x', userId: null }, { actorType: 'user', actorId: 'board', userId: 'board' },
    { actorType: 'user', actorId: 'local-board', userId: 'local-board' }, { actorType: 'agent', actorId: 'ag1', agentId: 'ag1', userId: 'owner1' }, { actorType: 'user', actorId: 'x', userId: '' },
  ];
  assert.equal(HUMAN_ROUTES.length, 44);
  for (const route of HUMAN_ROUTES) {
    for (const actor of actors) {
      const { call, fake } = setup();
      const r = await call('nobody', route.routeKey, { params: { itemId: 'itemAAAA01', projectId: 'projShared1', fileId: 'fileA00001', seq: '0', userId: 'mate1', labelId: 'labelSh001', filterId: 'filt0000001', reminderId: 'remiX00001', handoffId: 'handX00001', noteId: 'note00000001' }, query: { scope: 'all' }, body: {} }, actor);
      assert.equal(r.status, 403, `${route.routeKey} ${JSON.stringify(actor)}`);
      assert.equal(r.body.error, 'no_user', route.routeKey);
      assert.equal(fake.calls.length, 0, `${route.routeKey}: the store was touched`);
    }
  }
});

test('(4) 公開をやめた後は見えず、相手が担当だった物は担当なしに戻る（履歴に残る）', async () => {
  const { call, fake } = setup();
  assert.equal((await call('mate2', 'item', { params: { itemId: 'itemAAAA01' } })).status, 200);
  const r = await call('owner1', 'share-end', { params: { projectId: 'projShared1', userId: 'mate2' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.unassigned, 1);
  assert.deepEqual(r.body.audience.map(a => a.userId), ['owner1', 'mate1']);
  assert.equal(fake.D.items.find(i => i.id === 'itemAAAA01').assigneeUserId, null);
  assert.ok(fake.D.events.some(e => e.action === 'share_end_unassign' && e.itemId === 'itemAAAA01' && e.targetUserId === 'mate2'));
  assert.ok(fake.D.events.some(e => e.action === 'share_end' && e.targetUserId === 'mate2'));
  for (const [key, req, status = 200] of [
    ['item', { params: { itemId: 'itemAAAA01' } }, 404], ['items', { query: { projectId: 'projShared1' } }, 404], ['comments', { params: { itemId: 'itemAAAA01' } }, 404],
    ['file-chunk-get', { params: { fileId: 'fileA00001', seq: '0' } }, 404], ['items', { query: { scope: 'all' } }], ['today', {}], ['calendar', { query: { scope: 'all', from: '2026-12-14', to: '2026-12-20' } }], ['export', { query: { scope: 'all' } }], ['labels', {}], ['projects', {}],
    ['item-patch', { params: { itemId: 'itemAAAA01' }, body: { status: 'done' } }, 404], ['comment-create', { params: { itemId: 'itemAAAA01' }, body: { body: 'still here?' } }, 404],
  ]) {
    const x = await call('mate2', key, req);
    assert.equal(x.status, status, `${key} → ${JSON.stringify(x.body).slice(0, 200)}`);
    assert.doesNotMatch(JSON.stringify(x.body), /Shared|projShared1|SharedLabel/, key);
  }
  // 同じ opId の送り直しは二重にならない
  const again = await call('owner1', 'share-end', { params: { projectId: 'projShared1', userId: 'mate1' }, query: { opId: 'opEndShare01' } });
  const twice = await call('owner1', 'share-end', { params: { projectId: 'projShared1', userId: 'mate1' }, query: { opId: 'opEndShare01' } });
  assert.deepEqual(twice, again);
  assert.equal(fake.D.events.filter(e => e.action === 'share_end' && e.targetUserId === 'mate1').length, 1);
});

test('(5) 名簿に無い人には公開できない・受け皿は公開できない・見える人が増える時は先に確かめる', async () => {
  const { call, fake } = setup();
  for (const [userId, code] of [['outsider1', 'unknown_person'], ['board', 'unknown_person'], ['local-board', 'unknown_person'], ['owner1', 'self_share'], [null, 'unknown_person']]) {
    const r = await call('owner1', 'share-set', { params: { projectId: 'projShared1' }, body: { userId, role: 'view', confirm: true } });
    assert.deepEqual([r.status, r.body.error], [400, code], String(userId));
  }
  assert.equal((await call('owner1', 'share-set', { params: { projectId: 'inboxOwner1' }, body: { userId: 'mate1', role: 'view', confirm: true } })).body.error, 'inbox_not_shareable');
  assert.equal((await call('owner1', 'share-set', { params: { projectId: 'projShared1' }, body: { userId: 'mate1', role: 'owner' } })).body.error, 'bad_input');
  const ask = await call('owner1', 'share-set', { params: { projectId: 'projShared1' }, body: { opId: 'opShareNew01', userId: 'stranger1', role: 'view' } });
  assert.deepEqual([ask.status, ask.body.error, ask.body.gained], [409, 'needs_confirm', [{ userId: 'stranger1', name: 'Stranger' }]]);
  assert.equal(ask.body.what.items, 4);
  assert.equal(fake.D.shares.some(s => s.userId === 'stranger1'), false);
  assert.equal((await call('stranger1', 'items', { query: { projectId: 'projShared1' } })).status, 404);
  // 押したら同じ opId・confirm: true で送り直す
  const yes = await call('owner1', 'share-set', { params: { projectId: 'projShared1' }, body: { opId: 'opShareNew01', userId: 'stranger1', role: 'view', confirm: true } });
  assert.equal(yes.status, 200, JSON.stringify(yes.body));
  assert.equal((await call('stranger1', 'items', { query: { projectId: 'projShared1' } })).status, 200);
  assert.ok(fake.D.events.some(e => e.action === 'share_add' && e.targetUserId === 'stranger1'));
  // 名簿から外れた人への公開は無い物として扱う（行が残っていても見えない）
  fake.D.shares.push({ projectId: 'projSecret1', userId: 'outsider1', role: 'edit' });
  assert.equal((await call('outsider1', 'items', { query: { projectId: 'projSecret1' } })).status, 404);
  assert.doesNotMatch(JSON.stringify((await call('outsider1', 'items', { query: { scope: 'all' } })).body), SECRET);
});

test('同じ opId の送り直しは同じ答えで、行を二重に作らない', async () => {
  const { call, fake } = setup();
  const body = { opId: 'opCreate0001', projectId: 'projShared1', title: 'Once', labelIds: ['labelSh001'] };
  const a = await call('mate1', 'item-create', { body });
  const b = await call('mate1', 'item-create', { body });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.deepEqual(b, a);
  assert.equal(fake.D.items.filter(i => i.title === 'Once').length, 1);
  assert.equal(fake.D.events.filter(e => e.itemId === a.body.item.id && e.action === 'add').length, 1);
  // 別の操作に同じ opId は使えない
  assert.equal((await call('mate1', 'item-patch', { params: { itemId: a.body.item.id }, body: { opId: 'opCreate0001', title: 'x' } })).body.field, 'opId');
});

test('木ごと移す・まとめて登録・繰り返しの次の回・取り消し・担当に渡す（持ち主の道）', async () => {
  const { call, fake, issues } = setup();
  const tree = await call('owner1', 'items-tree', { body: { projectId: 'projSecret1', nodes: [{ title: 'Big', dueDate: '2026-12-20', children: [{ title: 'Kid 1', children: [{ title: 'Grandkid' }] }, { title: 'Kid 2' }] }] } });
  assert.equal(tree.status, 200, JSON.stringify(tree.body));
  assert.equal(tree.body.items.length, 4);
  const big = tree.body.items[0];
  assert.equal(big.progress.total, 2);
  // 本人だけの所から公開中のプロジェクトへ: 見える人が増えるので確かめる
  const ask = await call('owner1', 'item-move', { params: { itemId: big.id }, body: { projectId: 'projShared1' } });
  assert.deepEqual([ask.status, ask.body.error], [409, 'needs_confirm']);
  assert.deepEqual(ask.body.gained.map(g => g.userId).sort(), ['mate1', 'mate2']);
  const moved = await call('owner1', 'item-move', { params: { itemId: big.id }, body: { projectId: 'projShared1', confirm: true } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(fake.D.items.filter(i => tree.body.items.some(x => x.id === i.id)).every(i => i.projectId === 'projShared1'), true);
  // 編集の相手は、元の人に見えなくなる移動をできない
  const out = await call('mate1', 'item-move', { params: { itemId: big.id }, body: { projectId: 'projMate1001', confirm: true } });
  assert.equal(out.body.reason, 'move_hides_from_others');
  // 繰り返しのタスクを完了にすると次の回
  const rec = await call('owner1', 'item-create', { body: { projectId: 'projShared1', title: 'Weekly', dueDate: '2026-12-18', recur: { freq: 'weekly', every: 1, until: null } } });
  const done = await call('owner1', 'item-patch', { params: { itemId: rec.body.item.id }, body: { status: 'done' } });
  assert.equal(done.body.nextItem.dueDate, '2026-12-25');
  // 取り消しは直前の操作を 1 つ（完了と次の回）
  const peek = await call('owner1', 'undo-peek', {});
  assert.equal((await call('owner1', 'undo', { body: { target: 'opWrong00001' } })).body.error, 'stale_undo');
  const undo = await call('owner1', 'undo', { body: { target: peek.body.lastOp.opId } });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(fake.D.items.find(i => i.id === rec.body.item.id).status, 'todo');
  assert.ok(fake.D.items.find(i => i.id === done.body.nextItem.id).archivedAt);
  // 担当に渡す: 確かめの後に課題を 1 つ。本文の 1 行目は期限
  const pre = await call('owner1', 'handoff-preview', { params: { itemId: big.id } });
  assert.equal(pre.body.copies.deadlineLine, '期限: 2026-12-20 18:00');
  assert.equal((await call('owner1', 'handoff', { params: { itemId: big.id }, body: { agentId: 'ag1' } })).body.error, 'needs_confirm');
  const h = await call('owner1', 'handoff', { params: { itemId: big.id }, body: { opId: 'opHandoff001', agentId: 'ag1', confirm: true } });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.equal(issues.length, 1);
  assert.equal(issues[0].description.split('\n')[0], '期限: 2026-12-20 18:00');
  assert.equal(issues[0].originKind, 'plugin:aioffice.tasks:handoff');
  assert.equal(issues[0].actor.actorUserId, 'owner1');
  const h2 = await call('owner1', 'handoff', { params: { itemId: big.id }, body: { agentId: 'ag1', confirm: true } });
  assert.equal(h2.body.handoff.id, h.body.handoff.id);
  assert.equal(issues.length, 1);
});

test('手で足したタスクは提案待ち（仕様 54）・予定と子は待たない。終えた操作の result は答え', async () => {
  const { fake, call } = setup();
  const a = await call('owner1', 'item-create', { body: { opId: 'opManual0001', projectId: 'projShared1', title: 'Hand added' } });
  assert.equal(a.status, 200);
  assert.equal(fake.D.items.find(i => i.id === a.body.item.id).suggestState, 'waiting');
  const e = await call('owner1', 'item-create', { body: { projectId: 'projShared1', kind: 'event', title: 'Hand event', startsAt: '2026-12-19T01:00:00.000Z' } });
  assert.equal(e.status, 200);
  assert.equal(fake.D.items.find(i => i.id === e.body.item.id).suggestState, 'none');
  const tr = await call('owner1', 'items-tree', { body: { projectId: 'projShared1', nodes: [{ title: 'Root', children: [{ title: 'Kid' }] }] } });
  assert.equal(tr.status, 200);
  const made = tr.body.items.map(x => fake.D.items.find(i => i.id === x.id));
  assert.deepEqual(made.map(i => [i.title, i.suggestState]), [['Root', 'waiting'], ['Kid', 'none']]);
  const op = fake.D.ops.find(o => o.opId === 'opManual0001');
  assert.equal(op.state, 'finished');
  assert.equal(op.result.answer.status, 200);
});

test('書く前に、書く予定の履歴が ops に置かれる（止まった時に見張りが埋める材料・仕様 7）', async () => {
  const { fake, call } = setup();
  const seen = [];
  const orig = fake.store.patchItem;
  fake.store.patchItem = async (...a) => { seen.push(clone(fake.D.ops.find(o => o.opId === 'opPlan000001'))); return orig(...a); };
  const r = await call('owner1', 'item-patch', { params: { itemId: 'itemBBBB01' }, body: { opId: 'opPlan000001', title: 'Renamed' } });
  assert.equal(r.status, 200);
  const planned = seen[0].result.plan.events;
  assert.deepEqual(planned.map(e => [e.itemId, e.action, e.actorUserId, e.opId]), [['itemBBBB01', 'edit', 'owner1', 'opPlan000001']]);
  // 書いた履歴の id は予定と同じ（見張りが後から埋めても二重にならない）
  assert.ok(fake.D.events.some(e => e.id === planned[0].id));
});

test('見張りの片付け: 書き途中で止まった操作は、本当に書かれた物の予定の履歴だけを埋めて終える（仕様 7）', async () => {
  const { sweep, STALE_OP_MS } = await import('../plugins/tasks/src/tick.mjs');
  const NOWX = Date.parse('2026-12-18T03:00:00.000Z');
  const ev = (id, itemId, extra = {}) => ({ id, opId: 'opStale00001', projectId: 'projShared1', itemId, actorUserId: 'owner1', via: 'screen', action: 'edit', oldValue: { title: 'a' }, newValue: { title: 'b' }, targetUserId: null, ...extra });
  const ops = [
    { userId: 'owner1', opId: 'opStale00001', createdAt: '2026-12-18T02:00:00.000Z', plan: { events: [ev('evStale001', 'itemWritten'), ev('evStale002', 'itemNotWritten'), ev('evStale003', 'itemWritten', { actorUserId: 'mate1' })] } },
    { userId: 'owner1', opId: 'opStale00002', createdAt: '2026-12-18T02:00:00.000Z', plan: null },
  ];
  const inserted = []; const finished = []; let asked = null;
  const store = {
    sweepStaleChunks: async () => 0,
    staleOps: async before => { asked = before; return ops; },
    touchedSince: async (ids, userId, since) => (userId === 'owner1' && since === '2026-12-18T02:00:00.000Z' ? ids.filter(id => id === 'itemWritten') : []),
    insertEvents: async rows => { inserted.push(...rows); return rows.length; },
    finishOp: async (userId, opId, result) => { finished.push([opId, result]); return 1; },
  };
  await sweep({ store, warn: () => {} }, NOWX);
  assert.equal(asked, new Date(NOWX - STALE_OP_MS).toISOString());
  assert.deepEqual(inserted.map(e => e.id), ['evStale001']);
  assert.deepEqual(finished.map(f => f[0]), ['opStale00001', 'opStale00002']);
  // 人の口（answer）と秘書の口（status・body）のどちらで読み直しても 200
  for (const [, r] of finished) { assert.equal(r.answer.status, 200); assert.equal(r.status, 200); }
});

const clone = x => (x == null ? x : JSON.parse(JSON.stringify(x)));

test('予定は状態と優先度を答えに出さない（取りやめの印 cancelled だけ・仕様 2 の 3）。タスクは今までどおり状態と優先度を持つ', async () => {
  const { call } = setup();
  const one = await call('owner1', 'item', { params: { itemId: 'itemEEEE01' } });
  assert.equal(one.status, 200);
  assert.equal(one.body.item.kind, 'event'); assert.equal(one.body.item.cancelled, false);
  assert.ok(!('status' in one.body.item) && !('priority' in one.body.item), JSON.stringify(one.body.item));
  const task = await call('owner1', 'item', { params: { itemId: 'itemBBBB01' } });
  assert.equal(task.body.item.status, 'todo'); assert.equal(task.body.item.priority, 'medium'); assert.ok(!('cancelled' in task.body.item));
  // 一覧・今日・カレンダー・書き出しの答えも同じ形
  const list = await call('owner1', 'items', { query: { scope: 'all' } });
  const ev = list.body.items.find(i => i.id === 'itemEEEE01');
  assert.ok(ev && !('status' in ev) && !('priority' in ev) && ev.cancelled === false);
  const today = await call('owner1', 'today', {});
  for (const e of today.body.events) if (e.item.kind === 'event') assert.ok(!('status' in e.item) && !('priority' in e.item));
  assert.ok(today.body.events.some(e => e.item.id === 'itemEEEE01'), '取りやめでない予定は今日に出る');
  const csv = await call('owner1', 'export', { query: { scope: 'all' } });
  const row = csv.body.items.find(i => i.id === 'itemEEEE01');
  assert.ok(row && !('status' in row) && !('priority' in row));
  // 絞り込みの優先度に予定は当たらない（予定は優先度を持たない）
  const pr = await call('owner1', 'items', { query: { scope: 'all', f: JSON.stringify({ priorities: ['medium'] }) } });
  assert.ok(!pr.body.items.some(i => i.kind === 'event'));
  // 取りやめると cancelled の印が付き、今日とカレンダーから外れる
  const c = await call('owner1', 'item-patch', { params: { itemId: 'itemEEEE01' }, body: { status: 'cancelled' } });
  assert.equal(c.status, 200, JSON.stringify(c.body)); assert.equal(c.body.item.cancelled, true); assert.ok(!('status' in c.body.item));
  const after = await call('owner1', 'today', {});
  assert.ok(!after.body.events.some(e => e.item.id === 'itemEEEE01'));
  const cal = await call('owner1', 'calendar', { query: { scope: 'all', from: '2026-12-01', to: '2026-12-31' } });
  assert.ok(!JSON.stringify(cal.body).includes('itemEEEE01'));
});

// ── AI の仕事との結び付き（work）。見える・見えないと work は 1 つの手順（work.mjs の workView）で掛かる ──
// 題に Elsewhere = 別の会社・Gone = 担当が外れた・OwnerOnly = 持ち主限定 の写し
const DAY = '2026-12-18';
const WORK_ITEMS = [
  t('workTodo01', 'inboxOwner1', 'Copy todo', { dueDate: DAY }),
  t('workQueue1', 'inboxOwner1', 'Copy queued', { dueDate: DAY }),
  t('workRevw01', 'inboxOwner1', 'Copy review'),
  t('workElse01', 'inboxOwner1', 'Elsewhere copy', { dueDate: DAY }),
  t('workElse02', 'inboxOwner1', 'Elsewhere child copy', { parentId: 'workTodo01', status: 'done' }),
  t('workGone01', 'inboxOwner1', 'Gone copy', { dueDate: DAY }),
  t('workOnly01', 'inboxOwner1', 'OwnerOnly copy', { dueDate: DAY }),
  t('mineKid001', 'inboxOwner1', 'My own child', { parentId: 'workElse01' }),
  t('arcElse001', 'inboxOwner1', 'Elsewhere put away', { archivedAt: '2026-12-10T00:00:00.000Z' }),
  t('arcGone001', 'inboxOwner1', 'Gone put away', { archivedAt: '2026-12-10T00:00:00.000Z' }),
  t('arcOnly001', 'inboxOwner1', 'OwnerOnly put away', { archivedAt: '2026-12-10T00:00:00.000Z' }),
  t('arcMine001', 'inboxOwner1', 'My own put away', { parentId: 'arcElse001', archivedAt: '2026-12-10T00:00:00.000Z' }),
  t('handDone01', 'projShared1', 'Handed and finished'),
  t('handWait01', 'projShared1', 'Handed and waiting'),
];
const link = (itemId, extra = {}) => ({ companyId: 'c1', itemId, handoff: false, at: 1, ownerOnly: false, pending: false, ...extra, work: { key: `issue:job-${itemId}`, issueId: `job-${itemId}`, cardId: `card-${itemId}`, state: 'todo', ...extra.work } });
const LINKS = [
  link('workTodo01'), link('workQueue1', { work: { state: 'queued' } }), link('workRevw01', { work: { state: 'review' } }),
  link('workElse01', { companyId: 'c2' }), link('workElse02', { companyId: 'c2' }), link('workGone01', { inactive: true }), link('workOnly01', { ownerOnly: true }),
  link('arcElse001', { companyId: 'c2' }), link('arcGone001', { inactive: true }), link('arcOnly001', { ownerOnly: true }),
];
const hand = (id, itemId, state) => ({ id, itemId, companyId: 'c1', agentId: 'ag1', issueId: `job-${itemId}`, byUserId: 'owner1', via: 'screen', state, seenAt: null });
const WORK_SEED = { ...SEED, items: [...SEED.items, ...WORK_ITEMS], handoffs: [...SEED.handoffs, hand('handoffD01', 'handDone01', 'finished'), hand('handoffW01', 'handWait01', 'claimed')] };
async function workSetup(config = cfg) {
  const s = setup(WORK_SEED, config);
  for (const l of LINKS) await s.fake.store.setTickState('owner1', `work:${l.itemId}`, l);
  return s;
}
const LISTS = [
  ['today', {}], ['items', { query: { scope: 'all' } }], ['items', { query: { projectId: 'inboxOwner1' } }], ['items', { query: { scope: 'all', archived: '1' } }],
  ['calendar', { query: { scope: 'all', from: '2026-12-01', to: '2026-12-31' } }], ['archived', {}], ['export', { query: { scope: 'all' } }], ['item', { params: { itemId: 'workTodo01' } }],
];
const sharedCfg = { ...cfg, sharedTalk: true };
const personalOf = b => [...b.due, ...b.doing, ...b.mine];

test('work: 別の会社・担当が外れた・持ち主限定の写しは、読む 6 つの口のどれにも出ない（直リンクも 404）', async () => {
  // 共有の場では、名簿の持ち主にも持ち主限定の写しを出さない
  const { call } = await workSetup(sharedCfg);
  for (const [key, o] of LISTS) {
    const r = await call('owner1', key, o);
    assert.equal(r.status, 200, key);
    assert.doesNotMatch(JSON.stringify(r.body), /Elsewhere|Gone|OwnerOnly|job-(work|arc)(Else|Gone|Only)|card-(work|arc)(Else|Gone|Only)/, `${key} ${JSON.stringify(o)}`);
  }
  for (const itemId of ['workElse01', 'workGone01', 'workOnly01']) assert.equal((await call('owner1', 'item', { params: { itemId } })).status, 404, itemId);
  // 自分で足した物は、隠れた写しの下に在っても出る。上の親の題は出さない
  const all = (await call('owner1', 'items', { query: { scope: 'all' } })).body.items.map(i => i.id);
  assert.ok(all.includes('mineKid001') && all.includes('workTodo01'));
  const kid = await call('owner1', 'item', { params: { itemId: 'mineKid001' } });
  assert.deepEqual(kid.body.ancestors, []);
  assert.deepEqual((await call('owner1', 'archived', {})).body.items.map(i => i.id), ['arcMine001']);
  // 完了率は、隠した物も入れて数える（アプリと同じ）
  assert.equal(all.includes('workElse02'), false);
  const todo = (await call('owner1', 'item', { params: { itemId: 'workTodo01' } })).body;
  assert.equal(todo.item.progress.total, 1);
  assert.deepEqual(todo.children, []);
});

test('work: 会社の持ち主には持ち主限定の写しが出て、別の会社を開けばその会社の写しだけに work が付く', async () => {
  const { call } = await workSetup();
  const c1 = new Map((await call('owner1', 'items', { query: { scope: 'all' } })).body.items.map(i => [i.id, i]));
  assert.equal(c1.get('workOnly01').work.issueId, 'job-workOnly01');
  assert.equal(c1.get('mineKid001').work, undefined);
  for (const [key, o] of LISTS.filter(([k]) => k !== 'archived' && k !== 'item')) {
    if (o.query?.archived) continue;
    assert.match(JSON.stringify((await call('owner1', key, o)).body), /"cardId":"card-workTodo01"/, key);
  }
  assert.equal((await call('owner1', 'item', { params: { itemId: 'workTodo01' } })).body.item.work.cardId, 'card-workTodo01');
  // c2 では owner1 は持ち主でない
  const c2 = new Map((await call('owner1', 'items', { query: { scope: 'all', companyId: 'c2' } })).body.items.map(i => [i.id, i]));
  assert.equal(c2.get('workElse01').work.issueId, 'job-workElse01');
  assert.ok(!c2.has('workTodo01') && !c2.has('workOnly01') && c2.has('mineKid001'));
  assert.equal(c2.get('handDone01').work, undefined);
});

test('work: 共有された相手には付かない。query や body で持ち主を名乗っても変わらない', async () => {
  const { call } = await workSetup();
  assert.equal((await call('owner1', 'item', { params: { itemId: 'handDone01' } })).body.item.work.state, 'review');
  for (const who of ['mate1', 'mate2']) for (const [key, o] of [...LISTS.filter(([k, x]) => k !== 'item' && x.query?.projectId !== 'inboxOwner1'), ['item', { params: { itemId: 'handDone01' } }]]) {
    const r = await call(who, key, { ...o, query: { ...o.query, userId: 'owner1' }, body: { userId: 'owner1' } });
    assert.equal(r.status, 200, `${who} ${key}`);
    assert.doesNotMatch(JSON.stringify(r.body), /"work":|"cardId"|Copy /, `${who} ${key}`);
  }
});

test('work: 今日は順番待ちを ai に分け、終わった依頼を確認待ちとして自分の物に戻す。組はアプリの文書と同じ', async () => {
  for (const config of [cfg, sharedCfg]) {
    const { call, api, fake } = await workSetup(config);
    const b = (await call('owner1', 'today', {})).body;
    assert.deepEqual(b.ai.map(i => [i.id, i.work.state]).sort(), [['handWait01', 'queued'], ['itemXXXX01', 'working'], ['workQueue1', 'queued']]);
    const mine = new Map(personalOf(b).map(i => [i.id, i]));
    assert.ok(!mine.has('workQueue1') && !mine.has('handWait01'));
    assert.equal(mine.get('workRevw01').work.state, 'review');
    assert.equal(mine.get('handDone01').work.state, 'review');
    assert.deepEqual(b.askComplete.map(x => [x.itemId, x.done, x.total]).sort(), [['itemBBBB01', 1, 1]], '会社の仕事は子の完了数で終了を促さない');

    const { main } = await createBridge({ runAs: api.runAs, store: fake.store, now: () => NOW }).read('owner1', 'c1');
    for (const k of ['due', 'doing', 'mine', 'carry']) assert.deepEqual(b[k].map(i => i.id), main.today[k].map(i => i.id), k);
    assert.deepEqual(b.ai.map(i => i.id).sort(), main.today.ai.map(i => i.id).sort());
    assert.deepEqual(b.events.map(e => e.item.id), main.today.events.map(e => e.id));
    const byId = list => [...list].sort((x, y) => x.itemId.localeCompare(y.itemId));
    assert.deepEqual(byId(b.askComplete), byId(main.today.askComplete));
  }
});

test('item-patch: 見ていた版の後にほかの人が変えていたら、上書きせずに断る。自分の続き・版の無い呼び方は通す', async () => {
  const { fake, call } = setup();
  const put = (who, body) => call(who, 'item-patch', { params: { itemId: 'itemBBBB01' }, body });
  const seen = '2026-12-10T00:00:00.000Z';
  assert.equal((await put('owner1', { title: 'Mine first', rowVersion: seen })).status, 200);
  assert.equal((await put('owner1', { title: 'Mine again', rowVersion: seen })).status, 200, '自分の変更の後の続き');
  assert.equal((await put('mate1', { title: 'By the other' })).status, 200, '版を送らない呼び方');
  const no = await put('owner1', { title: 'Too late', rowVersion: seen });
  assert.equal(no.status, 409);
  assert.deepEqual([no.body.error, no.body.reason, no.body.byUserId], ['changed_by_other', 'changed_first', 'mate1']);
  const row = fake.D.items.find(i => i.id === 'itemBBBB01');
  assert.equal(row.title, 'By the other');
  assert.equal((await put('owner1', { title: 'After a look', rowVersion: row.updatedAt })).status, 200);
});

test('item-patch: 見ていた版を作ったのがほかの人でも、その後のコメントがあっても、自分の続きの変更は通す', async () => {
  const { fake, call } = setup();
  const put = (who, body) => call(who, 'item-patch', { params: { itemId: 'itemBBBB01' }, body });
  const later = () => new Promise(r => setTimeout(r, 5));
  // 履歴は物を変えた後の別の文で書くので、書く時刻は必ず後になる
  const { insertEvents } = fake.store; fake.store.insertEvents = async rows => { await later(); return insertEvents(rows); };
  assert.equal((await put('mate1', { title: 'By the other' })).status, 200);
  const seen = fake.D.items.find(i => i.id === 'itemBBBB01').updatedAt;
  await later();
  assert.equal((await call('mate1', 'comment-create', { params: { itemId: 'itemBBBB01' }, body: { body: 'a word' } })).status, 200);
  await later();
  assert.equal((await put('owner1', { note: 'mine', rowVersion: seen })).status, 200);
  assert.equal((await put('owner1', { status: 'done', rowVersion: seen })).status, 200, '同じ版から続けて送った自分の 2 つ目');
  await later();
  assert.equal((await put('mate1', { title: 'Again' })).status, 200);
  assert.equal((await put('owner1', { title: 'Too late', rowVersion: seen })).body.reason, 'changed_first', '後から変えた物は断る');
});
