// 予定とタスク: 書く層（src/store.mjs）の全部の文を、本体の SQL の検査の写しに通す。
// 物に付く行を読む・書く文は、守りの 1 つの条件（lib/guard.mjs の scope の断片）を同じ 1 文の WHERE に持つことを確かめる。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../plugins/tasks/src/store.mjs';
import { scopeOf } from '../plugins/tasks/src/lib/guard.mjs';
import { validatePluginRuntimeQuery, validatePluginRuntimeExecute, checkParams } from './host-plugin-sql.mjs';
import { NS, roster, scope, ID, CALLS } from './tasks-store-calls.mjs';

const READ_GUARD = /\(p2?\.owner_user_id = \$1 OR EXISTS \(SELECT 1 FROM \S+\.project_shares gs WHERE gs\.project_id = p2?\.id AND gs\.user_id = \$2\)\)/;
const EDIT_GUARD = /\([pq]\.owner_user_id = \$1 OR EXISTS \(SELECT 1 FROM \S+\.project_shares gs WHERE gs\.project_id = [pq]\.id AND gs\.user_id = \$2 AND gs\.role = \$3\)\)/;

function recordingDb() {
  const log = [];
  return {
    log,
    namespace: NS,
    async query(sql, params) { log.push({ kind: 'query', sql, params }); return []; },
    async execute(sql, params) { log.push({ kind: 'execute', sql, params }); return { rowCount: 1 }; },
  };
}


test('store: 全部の文が本体の検査を通り、$n と値の数が合う', async () => {
  for (const [name, call] of CALLS) {
    const db = recordingDb();
    await call(createStore(db));
    assert.ok(db.log.length >= 1, `${name}: no statement`);
    for (const { kind, sql, params } of db.log) {
      assert.doesNotThrow(() => (kind === 'query' ? validatePluginRuntimeQuery(sql, NS) : validatePluginRuntimeExecute(sql, NS)), `${name}: ${sql}`);
      assert.doesNotThrow(() => checkParams(sql, params), `${name}: params ${sql}`);
      assert.ok(!sql.includes('owner1'), `${name}: a value is written into the statement`);
    }
  }
});

test('store: 物に付く行の文は守りの 1 つの条件を WHERE に持ち、値の頭は見ている人', async () => {
  for (const [name, call, guard] of CALLS) {
    const db = recordingDb();
    await call(createStore(db));
    for (const { sql, params } of db.log) {
      if (guard === 'read') { assert.match(sql, READ_GUARD, name); assert.deepEqual(params.slice(0, 2), ['owner1', 'owner1'], name); }
      if (guard === 'read+edit' || guard === 'edit+read') { assert.match(sql, READ_GUARD, name); assert.match(sql, EDIT_GUARD, name); assert.deepEqual(params.slice(0, 3), ['owner1', 'owner1', 'edit'], name); }
      if (guard === 'edit') { assert.match(sql, EDIT_GUARD, name); assert.doesNotMatch(sql, / OR \(\(p\.owner_user_id/, name); assert.deepEqual(params.slice(0, 3), ['owner1', 'owner1', 'edit'], name); }
      if (guard === 'edit2') { assert.equal(sql.match(new RegExp(EDIT_GUARD.source, 'g')).length, 2, name); }
      if (guard === 'owner') { assert.match(sql, READ_GUARD, name); assert.match(sql, /p\.owner_user_id = \$1 AND/, name); }
      if (guard === 'person') assert.ok(params.includes('owner1'), name);
    }
  }
});

test('store: 担当の人の状態だけは (書ける OR (見える AND 担当)) の 1 文', async () => {
  const db = recordingDb();
  await createStore(db).patchItem(scope, ID, { status: 'doing' }, { asAssignee: true });
  assert.match(db.log[0].sql, /OR \(\(p\.owner_user_id = \$1 OR EXISTS .*\) AND i\.assignee_user_id = \$1\)\)/);
});

test('store: 物の欄を変えた履歴の時刻は、その物の updated_at と同じにする（コメントなどは書いた時刻）', async () => {
  const db = recordingDb();
  const row = (id, action, itemId = ID) => ({ id, opId: 'op0000000001', projectId: 'proj00000001', itemId, actorUserId: 'owner1', action });
  await createStore(db).insertEvents([row('even00000001', 'edit'), row('even00000002', 'comment'), row('even00000003', 'project_edit', null)]);
  const [{ sql }] = db.log;
  assert.match(sql, /target_user_id, created_at\) VALUES/);
  const at = sql.slice(sql.indexOf('VALUES')).split(/\), \(\$/);
  assert.deepEqual(at.map(v => /SELECT i\.updated_at FROM \S+\.items i WHERE i\.id = \$\d+/.test(v)), [true, false, false]);
});

test('store: 名簿に無い人の scope は公開の行に当たらない（shareKey が空）', async () => {
  const db = recordingDb();
  await createStore(db).listItems(scopeOf('ghost1', roster), {});
  assert.deepEqual(db.log[0].params.slice(0, 2), ['ghost1', '']);
});

test('store: 変える欄が無い・namespace が無いのは呼び出しの誤り', async () => {
  const s = createStore(recordingDb());
  assert.throws(() => s.patchItem(scope, ID, {}), /nothing to change/);
  assert.throws(() => createStore({ namespace: 'a;b' }), /namespace/);
});

test('自動補修は同じ版かつ親なしの時だけ一文で行う',async()=>{
  const db=recordingDb();
  const at='2026-12-25T00:00:00.000Z';
  await createStore(db).patchItem(scope,ID,{parentId:'item00000002'},{attachAt:at});
  const {sql,params}=db.log[0];
  validatePluginRuntimeExecute(sql,NS);
  checkParams(sql,params);
  assert.match(sql,/i\.parent_id IS NULL/);
  assert.match(sql,/i\.updated_at [<>]/);
  assert.ok(params.includes(at));
});
