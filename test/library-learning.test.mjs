import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRoute } from '../plugins/library/src/memory.mjs';
import { libraryTurn } from '../packages/library-mcp/turn.mjs';
import { handleReview } from '../plugins/library/src/review.mjs';
import { createLibraryBridge } from '../plugins/mobile/src/tasks-bridge.mjs';
import { parseDoc, sheetStep } from '../apps/mobile/src/plugin-ui/doc.ts';

const fact = {
  op: 'learn',
  title: '見積期限',
  text: '30日',
  kind: 'decision',
  intent: 'record',
  source: '本人の発言',
  client: 'dot',
};
function setup() {
  const notes = new Map(),
    proposals = new Map();
  const key = (c, u, id) => JSON.stringify([c, u, id]);
  const memory = {
    latest: async (c, u, id) => notes.get(key(c, u, id))?.at(-1),
    candidates: async (c, u) =>
      [...notes]
        .filter(([k]) => k.startsWith(JSON.stringify([c, u]).slice(0, -1) + ','))
        .map(([, v]) => v.at(-1)),
    insert: async (c, u, r) => {
      const k = key(c, u, r.id),
        a = notes.get(k) || [];
      if (a.length + 1 !== r.revision) return false;
      notes.set(k, [...a, r]);
      return true;
    },
    propose: async (c, u, p) => {
      const k = key(c, u, p.id);
      if (!proposals.has(k)) proposals.set(k, p);
    },
    proposal: async (c, u, id) => proposals.get(key(c, u, id)),
    pending: async (c, u) =>
      [...proposals].filter(([k, r]) => k === key(c, u, r.id) && !r.choice).map(([, r]) => r),
    choose: async (c, u, id, choice) => {
      const p = proposals.get(key(c, u, id));
      if (p && !p.choice) p.choice = choice;
      return p?.choice === choice;
    },
  };
  const deps = { memory, cfgOf: async () => ({}), now: Date.now };
  const call = (body, userId = 'u', companyId = 'c') =>
    memoryRoute(deps, { body, actor: { userId }, companyId });
  return { call, deps, notes, proposals };
}
test('本人・会社ごとに学び、二つのAIの重複を防ぎ、訂正と矛盾を区別', async () => {
  const { call, notes } = setup();
  const a = (await call(fact)).body;
  assert.equal(a.state, 'created');
  const other = { ...fact, client: 'muse', title: ' 見積期限 ' };
  assert.equal((await call(other)).body.state, 'unchanged');
  const b = (await call({ ...other, text: '45日' })).body;
  assert.equal(b.state, 'pending');
  assert.equal((await call({ op: 'search', query: '45日' })).body.results.length, 0);
  assert.equal((await call({ op: 'pending' }, 'other')).body.items.length, 0);
  const accept = { op: 'decide', id: b.id, choice: 'accept' };
  assert.equal((await call(accept, 'other')).status, 404);
  assert.equal((await call(accept, 'u', 'other')).status, 404);
  assert.equal((await call(accept)).body.revision, 2);
  assert.equal((await call(accept)).body.revision, 2);
  assert.equal((await call({ ...accept, choice: 'reject' })).status, 409);
  const change = { ...other, text: '60日', intent: 'correction', id: a.id, revision: 2 };
  assert.equal((await call(change)).body.revision, 3);
  assert.equal((await call({ ...change, text: '90日' })).status, 409);
  assert.equal((await call({ op: 'fetch', id: a.id })).body.text, '60日');
  assert.equal(notes.size, 1);
  assert.equal([...notes.values()][0].length, 3);
});
test('保留、棄却、古い提案、秘密、無効な入力', async () => {
  const { call } = setup();
  const p = await call({ ...fact, intent: 'review' });
  assert.equal(p.body.state, 'pending');
  assert.equal((await call({ op: 'decide', id: p.body.id, choice: 'reject' })).body.state, 'rejected');
  assert.equal((await call({ ...fact, intent: 'review' })).body.state, 'rejected');
  const a = (await call({ ...fact, text: '初期値' })).body;
  const pending = (await call({ ...fact, text: '10日' })).body;
  await call({ ...fact, text: '20日', intent: 'correction', id: a.id, revision: 1 });
  assert.equal((await call({ op: 'decide', id: pending.id, choice: 'accept' })).status, 409);
  for (const f of [
    { text: 'パスワードは保存しない' },
    { kind: 'raw' },
    { userId: 'other' },
    { intent: 'correction' },
    { id: a.id },
    { id: 'shared:x', revision: 1 },
  ])
    assert.equal((await call({ ...fact, ...f })).status, 400);
});
test('会話の前に検索、回答後に決定と好みと教訓を抽出。雑談・質問・秘密・記録拒否は保存しない', async () => {
  const { call } = setup(),
    order = [];
  const turn = (message, client) =>
    libraryTurn({
      message,
      source: '会話',
      learning: true,
      call: async (op, args) => {
        order.push(op);
        const r = await call({ op, ...args, ...(op === 'learn' ? { client } : {}) });
        assert.equal(r.status, 200);
        return r.body;
      },
      answer: async (rows) => {
        order.push('answer');
        return rows.map((x) => x.text);
      },
    });
  const a = await turn('今後、見積期限は30日に決定。', 'dot');
  assert.deepEqual(order, ['search', 'answer', 'learn']);
  assert.equal(a.changes[0].state, 'created');
  assert.deepEqual((await turn('見積期限は？', 'muse')).answer, ['30日']);
  assert.equal((await turn('訂正、見積期限は45日に変更。', 'muse')).changes[0].state, 'updated');
  for (const s of [
    'おはよう',
    '今後、記録は無期限に決定？',
    'パスワードは非公開に決定。',
    '記録しないで。今後、納期は1週間に決定。',
  ])
    assert.deepEqual((await turn(s, 'dot')).changes, []);
  assert.equal((await turn('好み：文体は敬体。教訓：納品前は検品する。', 'dot')).changes.length, 2);
});
test('本人別の暗号化した図書室画面をアプリの実際の判定で読み、本人の選択だけ反映', async () => {
  const { call, deps } = setup();
  const first = (await call(fact)).body;
  const proposal = (await call({ ...fact, text: '60日', client: 'muse' })).body;
  const placed = new Map(),
    events = [],
    reports = [],
    actions = [];
  const state = new Map([
    ['bindings', { one: { status: 'active', userId: 'u' }, two: { status: 'active', userId: 'v' } }],
  ]);
  const ctx = {
    state: { get: (k) => state.get(k.stateKey), set: (k, v) => state.set(k.stateKey, v) },
    access: {
      members: {
        list: async () =>
          ['u', 'v'].map((principalId) => ({ principalId, status: 'active', principalType: 'user' })),
      },
    },
    events: {
      emit: async (name, companyId, payload) =>
        events.push({
          companyId,
          actorType: 'plugin',
          actorId: 'aioffice.mobile',
          eventType: 'plugin.aioffice.mobile.' + name,
          payload,
        }),
    },
  };
  const notify = {
    putBindingScreen: async (b, key, doc) => {
      assert.equal(key, 'aioffice.library');
      placed.set(b, doc);
    },
    pendingScreenActions: async () => actions,
    reportAction: async (id, r) => reports.push(r),
  };
  const bridge = createLibraryBridge({ ctx, notifyFor: async () => notify });
  await bridge.sync('c');
  assert.equal(await handleReview(deps, { ...events[0], actorId: 'other' }), null);
  const run = async () => {
    while (events.length) {
      const e = events.shift(),
        payload = await handleReview(deps, e);
      assert.ok(payload);
      assert.ok(!JSON.stringify(payload).includes('60日'));
      const r = await bridge.onResult({
        actorType: 'plugin',
        actorId: 'aioffice.library',
        eventType: 'plugin.aioffice.library.library-bridge-result',
        companyId: 'c',
        payload,
      });
      assert.ok(r.ok);
    }
  };
  await run();
  assert.equal(placed.has('two'), false);
  const doc = parseDoc(placed.get('one'), 'aioffice.library').doc;
  const [list, sheet] = doc.screens[0].components;
  const row = list.rows[0];
  assert.match(row.note, /30日/);
  assert.match(row.note, /60日/);
  assert.equal(row.id, proposal.id);
  assert.equal(sheetStep(row, sheet, 'accept').send, true);
  const action = {
    kind: 'screen',
    pluginKey: 'aioffice.library',
    id: 'press1',
    bindingId: 'two',
    actionId: sheet.actionId,
    screen: doc.screens[0].id,
    params: { rowId: row.id, value: 'accept' },
    rowVersion: row.rowVersion,
    pressedAt: new Date().toISOString(),
  };
  actions.push(action);
  await bridge.poll('c');
  await run();
  assert.equal(reports[0].ok, false);
  actions[0] = { ...action, bindingId: 'one', id: 'press2' };
  await bridge.poll('c');
  await run();
  assert.equal(reports[1].ok, true);
  assert.equal((await call({ op: 'fetch', id: first.id })).body.text, '60日');
  assert.ok(!JSON.stringify(placed.get('one')).includes('60日'));
});
test('日常の言い回しから保存する値だけを抜き出す。会話中に版が変われば上書きしない', async () => {
  const { observations } = await import('../packages/library-mcp/turn.mjs');
  assert.deepEqual(observations('今後の見積もりは30日間有効と覚えておいて。'), [
    { title: '見積もり', text: '30日間有効', kind: 'decision', intent: 'record' },
  ]);
  assert.deepEqual(observations('訂正、見積もりは45日間有効にして。'), [
    { title: '見積もり', text: '45日間有効', kind: 'decision', intent: 'correction' },
  ]);
  assert.equal(observations('文体は敬体がいいです。')[0].kind, 'preference');
  assert.equal(observations('今後は結論から書いて。')[0].title, '回答の書き方');
  assert.equal(observations('今後、見積書の有効期限は30日とする。')[0].text, '30日');
  assert.deepEqual(observations('教訓：納品は土日ですか。'), []);
  for (const s of [
    '例として、期限は翌日に決定。',
    '見積もりは30日でいいですか。',
    '保存しないで。文体は敬体がいいです。',
    '今後の期限は来月に決定するかもしれない。',
  ])
    assert.deepEqual(observations(s), []);
  const { call } = setup();
  const a = (await call(fact)).body;
  const r = await libraryTurn({
    message: '訂正、見積期限は90日に変更。',
    source: '本人の会話',
    learning: true,
    call: async (op, args) =>
      (await call({ op, ...args, ...(op === 'learn' ? { client: 'dot' } : {}) })).body,
    answer: async () => {
      await call({ ...fact, intent: 'correction', id: a.id, revision: 1, text: '75日' });
      return '回答';
    },
  });
  assert.equal(r.changes[0].state, 'conflict');
  assert.equal((await call({ op: 'fetch', id: a.id })).body.text, '75日');
});
test('自動記録無効は読み取りだけ、検索失敗を回答関数に伝え、書き込み失敗でも回答を失わない', async () => {
  const ops = [];
  const call = async (op) => {
    ops.push(op);
    if (op === 'learn') throw Error('failed');
    return { results: [] };
  };
  const options = {
    message: '今後、見積期限は30日に決定。',
    source: '本人の発言',
    call,
    answer: async () => '回答',
  };
  await libraryTurn({ ...options, learning: false });
  assert.deepEqual(ops, ['search']);
  const r = await libraryTurn(options);
  assert.equal(r.answer, '回答');
  assert.equal(r.changes[0].state, 'failed');
  const down = await libraryTurn({
    ...options,
    learning: true,
    call: async () => {
      throw Error('down');
    },
    answer: (_, meta) => meta.status,
  });
  assert.equal(down.answer, 'unavailable');
  assert.deepEqual(down.changes, []);
});
test('検討中・却下済みの候補は別のAIが新しい事実として自動登録し直せない', async () => {
  const { call } = setup();
  const proposal = (await call({ ...fact, intent: 'review' })).body;
  const retry = { ...fact, client: 'muse' };
  assert.equal((await call(retry)).body.state, 'pending');
  assert.equal((await call({ op: 'decide', id: proposal.id, choice: 'reject' })).body.state, 'rejected');
  assert.equal((await call(retry)).body.state, 'rejected');
  assert.deepEqual((await call({ op: 'search', query: fact.title })).body.results, []);
});

test('一つの記録に失敗しても別の事実を記録する', async () => {
  const r = await libraryTurn({
    message: '見積期限と検品の決定', source: '本人', answer: () => '回答',
    extract: () => [fact, { ...fact, title: '検品', text: '出荷前' }],
    call: async (op, args) => {
      if (op === 'search') return { results: [] };
      if (args.title === fact.title) throw Error('failed');
      return { state: 'created' };
    },
  });
  assert.deepEqual(r.changes.map(c => c.state), ['failed', 'created']);
});
