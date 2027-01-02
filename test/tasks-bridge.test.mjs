// 予定とタスク: 仲立ちの口（スマホアプリ・plugins/tasks/src/bridge.mjs）の守り（仕様 2 の 29・46〜50）。
// (1) 受けるのは mobile の plugin が出した出来事だけ（名前と actor の両方）。人の形・鍵の形が違う頼みは捨てる
// (2) 読む: 結びつけの人に見える物だけが文書に入る（見えない物は名前も id も出ない）。答えは頼みの鍵でしか開かない
// (3) 書く: 人の口と同じ表（仕様 24）を通る。iPhone でできない操作は断る。相手が先に変えた時は断る
// (4) HTTP の /v1/bridge は誰にも開かない・runAs は決めた口だけ
// (5) 入りきらない文書は 完了の古い物から落とし、残る物の親は残す
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createApi, registerBridge, BRIDGE_ROUTE_KEYS } from '../plugins/tasks/src/dispatch.mjs';
import { registerHumanRoutes } from '../plugins/tasks/src/routes-human.mjs';
import { TALK_ROUTES } from '../plugins/tasks/src/manifest.mjs';
import { createBridge, bridgeRequestOf, actionCallOf, fitProjectDoc, projectCounts, BRIDGE_REQUEST_TYPE, APP_ACTIONS, projectDocId } from '../plugins/tasks/src/bridge.mjs';
import { watchFor } from '../plugins/tasks/src/lib/watch.mjs';
import { newOpener, seal } from '../plugins/bridge-seal.mjs';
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
  const bridge = createBridge({ runAs: api.runAs, store: fake.store, now: () => NOW });
  const opener = newOpener();
  let n = 0;
  const ev = (userId, op, over = {}) => ({ eventType: BRIDGE_REQUEST_TYPE, actorType: 'plugin', actorId: 'aioffice.mobile', companyId: 'c1', payload: { v: 1, requestId: `req-${(n++).toString().padStart(6, '0')}`, bindingId: 'bind-1', userId, key: opener.pub, op }, ...over });
  // 答えの出来事を開く（mobile の plugin と同じ開け方）
  const open = outs => outs.map(o => ({ kind: o.kind, value: opener.open(o.sealed, o.requestId), raw: o }));
  return { fake, api, bridge, ev, open, opener };
}

const moment = n => new Date(NOW + n * 60000).toISOString();
const personal = t => [...t.due, ...t.doing, ...t.mine];
const job = { title: 'Personal request', key: 'issue:job', issueId: 'job', state: 'todo', updatedAt: moment(0) };
const child = { ...job, key: 'card:confirm', issueId: undefined, cardId: 'confirm', parentKey: job.key, threadId: 'topic', state: 'queued' };

function connect(seed) {
  const { fake, bridge, ev, open } = setup(seed);
  async function sync(rows, { who = 'owner1', companyId = 'c1', wrong = false, plain = false } = {}) {
    const event = ev(who, { kind: 'read' }, { companyId });
    if (plain) event.payload.op.work = rows;
    else if (rows) {
      const { main } = await bridge.read(who, companyId);
      assert.ok(main.workPub);
      event.payload.op.workSeal = seal(main.workPub, wrong ? 'other-request' : event.payload.requestId, rows);
    }
    const raw = await bridge.handle(event);
    assert.ok(!JSON.stringify(raw).includes('Personal request'));
    const docs = open(raw);
    const main = docs.find(r => r.kind === 'main').value.body;
    const items = docs.filter(r => r.kind === 'doc').flatMap(r => r.value.body.items);
    return { ...main, items };
  }
  return { fake, bridge, sync };
}

test('本人の依頼だけを封から読み、会社・人・仕事ごとに1件、親子とAIの順番と確認を保つ', async () => {
  const { sync, fake } = connect();
  assert.ok(!(await sync([job], { plain: true })).items.some(i => i.work));
  const wrong = await sync([job], { wrong: true });
  assert.equal(wrong.workFailed, true);
  assert.ok(wrong.workPub && !wrong.items.some(i => i.work));
  const first = await sync([job, child]);
  assert.deepEqual(first.workAck, [job.key, child.key]);
  const parent = first.items.find(i => i.work?.key === job.key);
  assert.equal(parent.projectId, first.me.inboxProjectId);
  assert.equal(first.today.ai.length, 1);
  const ai = first.today.ai[0];
  assert.equal(ai.parentId, parent.id);
  assert.equal(ai.work.state, 'queued');
  assert.equal(ai.work.threadId, 'topic');
  assert.deepEqual(personal(first.today).filter(i => i.work).map(i => i.id), [parent.id]);
  await sync([{ ...child, state: 'working', updatedAt: moment(1) }]);
  const replay = await sync([job, child]);
  assert.equal(replay.items.filter(i => i.work).length, 2);
  assert.equal(replay.today.ai[0].work.state, 'working');
  const ready = await sync([{ ...child, state: 'review', updatedAt: moment(2) }]);
  assert.equal(ready.today.ai.length, 0);
  assert.ok(personal(ready.today).some(i => i.id === ai.id && i.work?.state === 'review'));
  const done = await sync([{ ...child, state: 'done', updatedAt: moment(3) }]);
  assert.equal(done.items.find(i => i.id === ai.id).status, 'done');
  assert.equal(done.items.find(i => i.id === parent.id).status, 'todo');
  const other = await sync([job], { who: 'mate1' });
  assert.equal(other.items.filter(i => i.work).length, 1);
  assert.ok(!other.items.some(i => i.id === ai.id || i.id === parent.id));
  assert.ok(!(await sync(null, { companyId: 'c2' })).items.some(i => i.id === parent.id));
  await sync([job], { companyId: 'c2' });
  assert.equal(fake.D.items.filter(i => i.title === job.title).length, 4);
});

test('登録の途中で失敗した写しは未完了に出さず、再送と並行した更新でも1件に保つ', async () => {
  const { sync, fake } = connect();
  const save = fake.store.setTickState;
  fake.store.setTickState = (...a) => a[2].pending ? save(...a) : Promise.reject(new Error('write failed'));
  const broken = await sync([job]);
  assert.equal(broken.workFailed, true);
  assert.deepEqual(broken.workAck, []);
  assert.ok(!personal(broken.today).some(i => i.title === job.title));
  fake.store.setTickState = save;
  await Promise.all([sync([{ ...job, updatedAt: moment(1), state: 'failed' }]), sync([job])]);
  const replay = await sync();
  assert.equal(fake.D.items.filter(i => i.title === job.title).length, 1);
  assert.deepEqual(personal(replay.today).filter(i => i.title === job.title).map(i => i.work.state), ['failed']);
});

test('本人の完了を戻さない。登録できなかった行だけ再送できる', async () => {
  const { sync, bridge } = connect();
  const first = await sync([{ ...job, state: 'working' }, { ...child, parentKey: 'issue:unknown' }]);
  assert.equal(first.workFailed, true);
  assert.deepEqual(first.workAck, [job.key]);
  const itemId = first.today.ai[0].id;
  const done = await bridge.act('owner1', 'c1', { id: 'action-done-1', clientActionId: 'done-1', actionId: 'patch', params: { itemId }, input: { status: 'done' } });
  assert.equal(done.ok, true);
  const next = await sync([{ ...job, state: 'review', updatedAt: moment(1) }]);
  assert.equal(next.items.find(i => i.id === itemId).status, 'done');
  assert.ok(!personal(next.today).some(i => i.id === itemId));
});

test('既存のAI依頼を再利用し、結果は確認待ちへ。元のタスクは未完了のまま', async () => {
  const seed = structuredClone(SEED);
  seed.handoffs.push({ id: 'handoff-1', itemId: 'itemXXXX01', state: 'open', byUserId: 'owner1', issueId: 'job', companyId: 'c1' });
  const { sync, fake } = connect(seed);
  const first = await sync();
  assert.deepEqual(first.today.ai.map(i => i.id), ['itemXXXX01']);
  const next = await sync([{ ...job, state: 'done' }]);
  assert.equal(next.today.ai.length, 0);
  assert.ok(personal(next.today).some(i => i.id === 'itemXXXX01' && i.work.state === 'review' && i.status === 'todo'));
  assert.equal(fake.D.items.length, seed.items.length);
});

test('引き渡しは依頼した会社だけに出す。本人の完了後は結果確認も催促しない', async () => {
  const seed = structuredClone(SEED);
  seed.handoffs.push({ id: 'handoff-2', itemId: 'itemBBBB01', state: 'open', byUserId: 'owner1', issueId: 'job', companyId: 'c1' });
  const { sync, fake } = connect(seed);
  const another = await sync(null, { companyId: 'c2' });
  const shared = await sync(null, { who: 'mate1' });
  assert.deepEqual(another.today.ai, []);
  assert.deepEqual(shared.today.ai, []);
  assert.ok(!shared.items.some(i => i.work?.issueId));
  fake.D.handoffs[0].state = 'finished';
  const ready = await sync();
  assert.ok(personal(ready.today).some(i => i.id === 'itemBBBB01' && i.work.state === 'review'));
  fake.D.items.find(i => i.id === 'itemBBBB01').status = 'done';
  const watch = watchFor({ userId: 'owner1', items: fake.D.items, ownProjectIds: new Set(['projShared1']), handoffs: fake.D.handoffs, now: NOW });
  assert.deepEqual(watch.handoffDone, []);
});

test('昨日の続きは本人の期限超過と開始予定だけ。AI待ちと完了は催促と今日から除く', async () => {
  const seed = structuredClone(SEED);
  const add = (id, patch) => seed.items.push(t(id, 'inboxOwner1', id, patch));
  add('yesterday', { startDate: '2026-12-17' });
  add('late-item', { dueDate: '2026-12-16' });
  add('old-done', { dueDate: '2026-12-17', status: 'done' });
  add('ai-waiting', { assigneeUserId: 'owner1', dueDate: '2026-12-17' });
  seed.handoffs.push({ id: 'handoff-1', itemId: 'ai-waiting', state: 'claimed', byUserId: 'owner1', companyId: 'c1' });
  const { sync } = connect(seed);
  const { today } = await sync();
  assert.deepEqual(today.carry.map(i => i.id).sort(), ['late-item', 'yesterday']);
  const watch = watchFor({ userId: 'owner1', items: seed.items, ownProjectIds: new Set(['inboxOwner1']), handoffs: seed.handoffs, now: NOW });
  assert.deepEqual(watch.overdue.map(i => i.id), ['late-item']);
  assert.deepEqual(watch.yesterday.map(i => i.id), ['yesterday']);
});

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

test('封は往復で開くが、切り詰めた・書き換えた認証タグと別の id の封は開かず null を返す', () => {
  const opener = newOpener();
  const sealed = seal(opener.pub, 'req-seal-1', { secret: 'Shared' });
  // 正常な往復は開く
  assert.deepEqual(opener.open(sealed, 'req-seal-1'), { secret: 'Shared' });
  const tag = Buffer.from(sealed.tag, 'base64');
  assert.equal(tag.length, 16, 'AES-256-GCM の認証タグは 16 byte');
  // 切り詰めた認証タグは開かない（GCM の認証が不一致になり open は null を返す）。
  // ※ Node 現行 runtime は既定でも非 16 byte タグを拒否するため、この behavioral
  //   確認は authTagLength:16 の有無を判別しない。明示の回帰ガードは末尾の source テスト。
  for (const len of [15, 12, 8]) {
    const short = { ...sealed, tag: tag.subarray(0, len).toString('base64') };
    assert.equal(opener.open(short, 'req-seal-1'), null, `${len} byte の切り詰めタグは拒否`);
  }
  // 1 bit 書き換えた 16 byte のタグも開かない（GCM の認証）
  const flipped = Buffer.from(tag); flipped[0] ^= 0xff;
  assert.equal(opener.open({ ...sealed, tag: flipped.toString('base64') }, 'req-seal-1'), null);
  // 別の requestId では鍵が変わり開かない
  assert.equal(opener.open(sealed, 'req-seal-2'), null);
});

test('bridge-seal は GCM の authTagLength を 16 byte に固定する（切り詰めタグ回帰ガード）', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../plugins/bridge-seal.mjs', import.meta.url), 'utf8');
  // gcm-no-tag-length（secpatrol）対策。実行時挙動は authTagLength:16 の有無で同一
  // （実測: Node v26 は既定で非 16 byte タグを拒否）なため behavioral では判別できない。
  // createCipheriv/createDecipheriv の双方で authTagLength:16 の明示を source で回帰ガードする。
  const gcm = src.split('\n').filter((l) => l.includes("'aes-256-gcm'"));
  assert.ok(gcm.length >= 2, 'aes-256-gcm の構築が 2 か所見つからない');
  for (const line of gcm) assert.match(line, /authTagLength:\s*16/, 'authTagLength:16 が無い: ' + line.trim());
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

test('自分が依頼した共有の結果は担当未設定でも本人の確認待ち',async()=>{
  const { todayGroups }=await import('../plugins/tasks/src/lib/filter.mjs');
  const { workView }=await import('../plugins/tasks/src/work.mjs');
  const task=mine=>workView([],'c1').decorate({id:String(mine),kind:'task',status:'todo',projectId:'shared',handoff:{mine,state:'finished',companyId:'c1',issueId:'issue-1'}});
  const today=todayGroups([task(true),task(false)],{now:NOW,userId:'owner1'});
  assert.deepEqual(today.mine.map(i=>i.id),['true']);
});

test('名簿の持ち主だけが未指定の確認を受け取り、担当外の写しは非表示にして再担当で1件へ戻す', async()=>{
  const {sync}=connect();
  const card={...job,ownerOnly:true,key:'card:waiting',state:'review',cardId:'waiting'};
  for(const opts of [{who:'mate1'},{companyId:'shared'}]){
    const other=await sync([card],opts);
    assert.deepEqual(other.workAck,[card.key]);
    assert.ok(!other.items.some(i=>i.work));
  }
  const first=await sync([card,job]);
  assert.equal(first.items.filter(i=>i.work).length,2);
  const inactive=await sync([{...job,inactive:true,updatedAt:moment(1)}]);
  assert.deepEqual(inactive.items.filter(i=>i.work).map(i=>i.work.key),[card.key]);
  const next=await sync([{...job,title:'Reassigned',updatedAt:moment(2)}]);
  assert.equal(next.items.filter(i=>i.work).length,2);
  assert.equal(next.items.find(i=>i.work?.key===job.key).title,'Reassigned');
  assert.equal(next.items.find(i=>i.work?.key===job.key).id,first.items.find(i=>i.work?.key===job.key).id);
});

test('別端末の取消が先着しても古い担当を復元せず、新たな担当だけを作る',async()=>{
  const {sync}=connect();
  const first=await sync([{...job,inactive:true,updatedAt:moment(2)}]);
  assert.deepEqual(first.workAck,[job.key]);
  const old=await sync([job]);
  assert.ok(!old.items.some(i=>i.work));
  const next=await sync([{...job,updatedAt:moment(3)}]);
  assert.equal(next.items.filter(i=>i.work).length,1);
});

test('同期済みの孤立したカードを、同じIDのまま正しい案件に結び直す',async()=>{
  const {sync}=connect();
  const card={...child,parentKey:undefined,state:'review'};
  const one=await sync([card]);
  const updated={...card,parentKey:job.key,updatedAt:moment(2)};
  for(const round of [[job,updated],[updated]]){
    const doc=await sync(round);
    const p=doc.items.find(x=>x.work?.key===job.key);
    const children=doc.items.filter(x=>x.work?.key===card.key);
    assert.equal(children.length,1);
    assert.equal(children[0].id,one.items.find(x=>x.work?.key===card.key).id);
    assert.equal(children[0].parentId,p.id);
  }
});

test('変換を lib へ移しても、文書の物・完了の問いの形は前と同じ。画面からも読める（node の部品を引き込まない）', async () => {
  const seed = { ...SEED, items: [...SEED.items.filter(i => i.id !== 'itemBBBB03'), t('itemCCCC01', 'projShared1', 'With an agent', { assigneeUserId: 'mate2', dueDate: '2026-12-20', dueTime: '10:30', note: 'n', location: 'Room' })],
    handoffs: [{ id: 'handC00001', itemId: 'itemCCCC01', companyId: 'c1', agentId: 'ag1', issueId: 'job-c', byUserId: 'owner1', via: 'screen', state: 'open', seenAt: null }] };
  const { bridge } = setup(seed);
  const { main, parts } = await bridge.read('owner1', 'c1');
  const { occ, detail, ...item } = parts.find(p => p.docId === projectDocId('projShared1')).body.items.find(i => i.id === 'itemCCCC01');
  assert.equal(occ, undefined);
  assert.equal(detail.note, 'n');
  const yes = { status: true, edit: true, comment: true, archive: true, labels: true, assign: true, add: true };
  assert.deepEqual(item, {
    id: 'itemCCCC01', projectId: 'projShared1', parentId: null, kind: 'task', title: 'With an agent', note: 'n', status: 'todo', priority: 'medium',
    startDate: null, dueDate: '2026-12-20', dueTime: '10:30', startsAt: null, endsAt: null, allDay: false, location: 'Room',
    assigneeUserId: 'mate2', assigneeName: 'Viewer', recur: null, labelIds: [], sortKey: 0, completedAt: null, updatedAt: '2026-12-01T00:00:00.000Z', archived: false,
    handoff: { state: 'open', agentName: null }, work: { key: 'issue:job-c', issueId: 'job-c', state: 'working' }, reminder: null,
    progress: { done: 0, total: 0, percent: null, leafDone: 0, leafTotal: 0, leafPercent: null, bar: false, parentDoneOpen: 0, askComplete: false }, role: 'owner', assignee: false, can: yes,
  });
  assert.deepEqual(main.today.askComplete, [{ localOnly: true, itemId: 'itemBBBB01', projectId: 'projShared1', title: 'Shared B', done: 1, total: 1 }]);
  await build({ entryPoints: [fileURLToPath(new URL('../plugins/tasks/src/lib/app-item.mjs', import.meta.url))], bundle: true, platform: 'browser', format: 'esm', write: false, logLevel: 'silent' });
});

test('カンバンの端末操作で会社の仕事・承認を完了できない。通常の移動だけ再読込で残る',async()=>{
  const {bridge,sync}=connect();
  const first=await sync([job,{...child,state:'review'}]);
  const move=(x,i)=>bridge.act('owner1','c1',{actionId:'patch',clientActionId:'board-'+i,params:{itemId:x.id},input:{status:'doing'},rowVersion:x.updatedAt});
  const locked=first.items.filter(t=>t.work);
  assert.equal(locked.length,2);
  for(const [i,t] of locked.entries()) assert.equal((await move(t,1000+i)).ok,false);
  const manual=first.items.find(x=>x.kind==='task'&&x.status==='todo'&&!x.work&&x.can.status&&!x.handoff);
  assert.ok(manual);
  assert.equal((await move(manual,1002)).ok,true);
  const fresh=await sync([]);
  assert.equal(fresh.items.find(x=>x.id===manual.id).status,'doing');
  for(const t of locked) assert.equal(fresh.items.find(x=>x.id===t.id).status,t.status);
});

test('方針回答の同期、すべての子が閉じた間、実行承認の到着と再同期を同じ親で追う',async()=>{
  const {parseMain}=await import('../apps/mobile/src/tasks/logic.ts');
  const {sync}=connect();
  const policy={...child,state:'review'};
  const execution={...policy,key:'card:execute',cardId:'execute',updatedAt:moment(4)};
  const first=await sync([job,policy]);
  const parent=first.items.find(i=>i.work?.key===job.key);
  const answered={...policy,state:'done',updatedAt:moment(3)};
  for(const [rows,count] of [[[answered],1],[[],1],[[policy],1],[[execution],2],[[execution],2]]){
    const doc=await sync(rows);
    const p=doc.items.find(i=>i.id===parent.id);
    assert.equal(p.status,'todo');
    assert.equal(p.progress.total,count);
    assert.equal(p.progress.done,1);
    assert.equal(p.progress.askComplete,false);
    assert.ok(!doc.today.askComplete.some(a=>a.itemId===p.id));
    const app=parseMain(doc);
    assert.ok(!app.today.askComplete.some(a=>a.itemId===p.id));
    const pending=personal(app.today).filter(x=>x.parentId===p.id);
    assert.deepEqual(pending.map(x=>x.work.cardId),count===1?[]:['execute']);
  }
});

test('コメントの保存は本体の日時が変わらなくても次の同期で共有相手の履歴まで更新する', async () => {
  const { bridge, ev, open, fake } = setup();
  const detail = async who => open(await bridge.handle(ev(who, { kind: 'read' })))
    .find(p => p.value.docId === 'p-projShared1').value.body.items.find(i => i.id === 'itemAAAA01').detail;
  const before = await detail('owner1');
  await detail('mate2');
  const post = n => bridge.handle(ev('mate2', { kind: 'action', row: {
    id: 'row-comment-' + n, clientActionId: 'cid-comment-' + n, actionId: 'comment',
    params: { itemId: 'itemAAAA01' }, input: { body: 'phone ' + n },
  } }));
  for (let n = 1; n <= 7; n++) {
    await post(n);
    await post(n);
    for (const c of fake.D.comments.filter(c => c.body.startsWith('phone '))) c.createdAt = moment(100);
    for (const who of ['mate2', 'owner1']) {
      const after = await detail(who);
      assert.equal(after.comments[0].body, 'phone ' + n);
      assert.equal(after.comments.length, n + 1);
      assert.equal(after.history.length, before.history.length + n);
    }
  }
  assert.equal(fake.D.comments.filter(c => c.itemId === 'itemAAAA01').length, 8);
});

test('100件を超えた会話でも最新20件を新しい順に同期する', async () => {
  const seed = structuredClone(SEED);
  for (let n = 1; n <= 121; n++) seed.comments.push({ ...seed.comments[1], id: 'comment' + n, body: 'web ' + n, createdAt: moment(n) });
  const { bridge, ev, open } = setup(seed);
  const parts = open(await bridge.handle(ev('mate2', { kind: 'read' })));
  const doc = parts.find(p => p.value.docId === 'p-projShared1').value.body;
  const { comments } = doc.items.find(i => i.id === 'itemAAAA01').detail;
  assert.deepEqual(comments.map(c => c.body), Array.from({ length: 20 }, (_, i) => 'web ' + (121 - i)));
});

test('コメントと履歴の保存の間に同期しても次の同期で履歴と同時刻の順序を取り直す', async () => {
  const { bridge, ev, open, fake } = setup();
  const read = async () => open(await bridge.handle(ev('mate2', { kind: 'read' })))
    .find(p => p.value.docId === 'p-projShared1').value.body.items.find(i => i.id === 'itemAAAA01').detail;
  const before = await read();
  for (const id of ['commentZ01', 'commentA01']) fake.D.comments.push({ ...fake.D.comments[1], id, body: id, createdAt: moment(3) });
  const interim = await read();
  assert.equal(interim.comments.length, before.comments.length + 2);
  for (const [idx, commentId] of ['commentZ01', 'commentA01'].entries()) fake.D.events.push({
    ...fake.D.events[1], id: 'history00' + idx, seq: 10 + idx, action: 'comment', itemId: 'itemAAAA01', newValue: { commentId },
  });
  const final = await read();
  assert.equal(final.history.length, before.history.length + 2);
  assert.deepEqual(final.comments.slice(0, 2).map(x => x.body), ['commentA01', 'commentZ01']);
});

for (const state of ['todo', 'done']) test('古いタスクにコメントが付いたら詳細の取得対象に戻る ' + state, async () => {
  const seed = structuredClone(SEED);
  const item = seed.items.find(i => i.id === 'itemAAAA01');
  for (let n = 1; n <= 61; n++) seed.items.push({ ...item, id: 'newertask' + n, updatedAt: moment(n) });
  item.status = state;
  const { bridge, ev, open, fake } = setup(seed);
  const read = async () => open(await bridge.handle(ev('mate2', { kind: 'read' })))
    .find(p => p.value.docId === 'p-projShared1').value.body.items.find(i => i.id === 'itemAAAA01').detail;
  assert.equal(await read(), undefined);
  fake.D.comments.push({ ...fake.D.comments[1], id: 'commentX99', body: 'recent', createdAt: moment(100) });
  assert.equal((await read()).comments[0].body, 'recent');
});
