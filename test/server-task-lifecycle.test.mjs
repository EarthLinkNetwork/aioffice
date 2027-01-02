import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshAssignments, readAssignments } from '../plugins/tasks/src/assignments.mjs';
import { mainDocOf } from '../plugins/tasks/src/bridge.mjs';

test('端末なしの会社を含む担当課題が本人のPC・アプリで一致し、再割当と完了で消える', async () => {
  let now = 1,
    members = ['a', 'b'],
    issues = [],
    offline = false;
  const rows = new Map();
  const deps = {
    now: () => now,
    ctx: {
      companies: { get: async (id) => ({ id, name: id }) },
      access: {
        members: {
          list: async () => members.map((principalId) => ({ principalId, status: 'active', principalType: 'user' })),
        },
      },
      issues: {
        list: async ({ companyId, status }) => {
          if (offline) throw Error('offline');
          return issues.filter((i) => i.companyId === companyId && i.status === status);
        },
      },
    },
    store: {
      saveAssignments: async (id, v) => rows.set(id, v),
      assignmentSnapshots: async () => [...rows.values()],
    },
  };
  const issue = (companyId, id, assigneeUserId) => ({ id, companyId, assigneeUserId, title: id, status: 'todo' });
  issues = [
    issue('first', 'other', 'b'),
    ...Array.from({ length: 7 }, (_, i) => issue('second', 'mine' + i, 'a')),
    { ...issue('second', 'hidden', 'a'), hiddenAt: 'y' },
  ];
  const read = async () => readAssignments(deps, 'a', 'first');
  const ids = async () => (await read()).companies.flatMap((c) => c.items.map((i) => i.id));
  await refreshAssignments(deps, 'first');
  await refreshAssignments(deps, 'second');
  await refreshAssignments(deps, 'second');
  assert.equal((await ids()).length, 7);
  assert.deepEqual(
    mainDocOf({ me: { userId: 'a', assignments: await read() }, projects: [], today: {}, archived: {} }).assignments,
    await read(),
  );
  issues[1].assigneeUserId = 'b';
  issues[2].status = 'done';
  await refreshAssignments(deps, 'second');
  assert.deepEqual(await ids(), ['mine2', 'mine3', 'mine4', 'mine5', 'mine6']);
  members = ['b'];
  await refreshAssignments(deps, 'second');
  assert.deepEqual(await ids(), []);
  members = ['a'];
  await refreshAssignments(deps, 'second');
  offline = true;
  await assert.rejects(refreshAssignments(deps, 'second'));
  assert.deepEqual(await ids(), []);
  offline = false;
  await refreshAssignments(deps, 'second');
  now += 3600000;
  assert.deepEqual(await ids(), []);
});

import { boardFor } from '../plugins/tasks/src/assignments.mjs';
import { parseMain } from '../apps/mobile/src/tasks/logic.ts';

test('個人・会社指定・旧端末の写しを混ぜず、端末の読む文書でも同じ会社と担当を返す', async () => {
  const store = {
    assignmentSnapshots: async () => [
      {
        at: 1,
        companyId: 'co',
        name: '会社',
        members: ['a'],
        rows: [
          { user: 'a', id: 'one', title: '本人', status: 'todo' },
          { user: 'b', id: 'two', title: '別人', status: 'todo' },
        ],
      },
    ],
    workLinks: async () => [
      { itemId: 'copy', companyId: 'co', work: { issueId: 'one', key: 'issue:one' } },
      { itemId: 'old', companyId: 'co', work: { issueId: 'gone', key: 'issue:gone' } },
    ],
    listProjects: async () => [{ id: 'p', ownerUserId: 'a', name: '受け皿' }],
    listItems: async () =>
      ['private', 'placed', 'copy', 'old', 'gone'].map((id) => ({
        id,
        projectId: 'p',
        title: id, updatedAt:'v1',
        kind: 'task',
        status: 'todo',
      })),
    itemPlaces: async () =>
      new Map([
        ['placed', 'co'],
        ['gone', 'removed'],
      ]),
  };
  const board = await boardFor({ scope: { userId: 'a' }, input: { companyId: 'co' } }, { store, now: () => 2 });
  const doc = parseMain(mainDocOf({ me: { userId: 'a', assignments: board }, projects: [], today: {}, archived: {} }));
  for (const b of [board, doc.assignments]) {
    assert.equal(b.personal[0].canToggle,true);
    assert.equal(b.companies[0].items.find(i=>i.id==='placed').canToggle,true);
    assert.equal(!!b.companies[0].items.find(i=>i.id==='one').canToggle,false);
    assert.deepEqual(
      b.personal.map((i) => i.id),
      ['private'],
    );
    assert.deepEqual(
      b.companies[0].items.map((i) => i.id),
      ['one', 'placed'],
    );
  }
});

test('大きい担当一覧も同期上限内に収め、一部省略を伝える',()=>{
 const many=Array.from({length:1300},(_,n)=>({id:String(n),title:'長'.repeat(180),status:'todo'}));
 const assignments={current:'co',personal:many,companies:[{id:'co',name:'会社',expires:1,items:many}]};
 const doc=mainDocOf({me:{userId:'a',assignments},projects:[],today:{},archived:{}});
 assert.ok(Buffer.byteLength(JSON.stringify(doc))<=280*1024);
 assert.ok(doc.assignments.incomplete);
 assert.ok(doc.assignments.companies[0].items.length>0);
});

test('担当一覧の完了を連打しても確定した版から最後の希望状態を送る', async () => {
  const { completionQueue } = await import('../apps/mobile/src/tasks/completion.ts');
  const writes = [];
  const q = completionQueue((...args) => writes.push(args));
  const row = { id:'a',status:'doing',updatedAt:'1',canToggle:true };
  q.tap(row); q.tap(row); q.tap({...row,id:'b',canToggle:false});
  assert.deepEqual(writes,[['a','done','1']]);
  assert.equal(q.status(row),'doing');
  q.confirm({...row,status:'done',updatedAt:'2'});
  assert.deepEqual(writes[1],['a','doing','2']);
  q.reject('a');
  assert.equal(q.status({...row,status:'done'}),'done');
});

test('別の会社の行は並行し、同じ行の3連打は1回の確定で終了。競合時は再送しない', async () => {
  const { completionQueue } = await import('../apps/mobile/src/tasks/completion.ts');
  const writes = [];
  const q = completionQueue((...args) => writes.push(args));
  const a = { id:'a',status:'todo',updatedAt:'1',canToggle:true };
  const b = {...a,id:'b',status:'done'};
  for (const row of [a,b,a,b,a,{...a,id:'ai',ai:true},{...a,id:'old',updatedAt:''}]) q.tap(row);
  assert.deepEqual(writes,[['a','done','1'],['b','todo','1']]);
  q.confirm({...a,status:'done',updatedAt:'2'});
  assert.equal(q.busy('a'),false);
  assert.equal(q.busy('b'),true);
  assert.equal(q.confirm({...b,status:'doing',updatedAt:'3'}),false);
  assert.equal(q.busy('b'),false);
  assert.equal(writes.length,2);
});
