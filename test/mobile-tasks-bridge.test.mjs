// スマホアプリの予定とタスク: mobile の plugin の写しと操作の取り込み（plugins/mobile/src/tasks-bridge.mjs）。
// (1) 人は結びつけの記録からだけ決める（active で、会社の member の人）。頼みには鍵を載せる
// (2) 答えは tasks の plugin が出した物・自分が頼んだ物・同じ結びつけの物だけを受ける。鍵の合わない封は捨てる
// (3) 文書は結びつけごとの置き場に置く。中身が同じなら送らず、6 時間で送り直す。並びから外れた文書・外れた結びつけの置き場は消す
// (4) 操作: 画面の操作（kind=screen・aioffice.tasks）だけを取り、期限切れ・外れた結びつけは断る。結果は通知 API と主の文書の results に
// (5) mobile と tasks を出来事でつないだ通し（人の口と同じ守りで、見える物だけが置き場に入る）
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createTasksBridge, actionRowOf, needsPut, tasksDocHash, TASKS_PLUGIN_KEY, RESEND_MS, REQUEST_EVENT } from '../plugins/mobile/src/tasks-bridge.mjs';
import { seal, newOpener } from '../plugins/bridge-seal.mjs';
import { createApi, registerBridge } from '../plugins/tasks/src/dispatch.mjs';
import { registerHumanRoutes } from '../plugins/tasks/src/routes-human.mjs';
import { TALK_ROUTES } from '../plugins/tasks/src/manifest.mjs';
import { createBridge } from '../plugins/tasks/src/bridge.mjs';
import { fakeStore } from './tasks-fake-store.mjs';

const CO = 'co1';
const T0 = Date.parse('2026-12-18T03:00:00.000Z');

function setup({ work, bindings = { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u2', status: 'active' }, b3: { userId: 'u3', status: 'revoked' } }, members = ['u1', 'u2', 'u3'] } = {}) {
  const state = new Map([[`${CO}|bindings`, bindings]]);
  const emitted = [];
  const calls = [];
  let clock = T0;
  let pending = [];
  const ctx = {
    state: {
      get: async k => structuredClone(state.get(`${k.scopeId}|${k.stateKey}`) ?? null),
      set: async (k, v) => { state.set(`${k.scopeId}|${k.stateKey}`, structuredClone(v)); },
    },
    access: { members: { list: async () => members.map(u => ({ principalType: 'user', principalId: u, status: 'active' })) } },
    events: { emit: async (name, companyId, payload) => { emitted.push({ name, companyId, payload }); } },
    logger: { warn: () => {} },
  };
  const rec = name => async (...a) => { calls.push([name, ...a]); return {}; };
  const notify = {
    putBindingScreen: rec('putBindingScreen'), putBindingScreenDoc: rec('putBindingScreenDoc'),
    deleteBindingScreen: rec('deleteBindingScreen'), deleteBindingScreenDoc: rec('deleteBindingScreenDoc'),
    reportAction: rec('reportAction'), pendingScreenActions: async () => pending,
  };
  let n = 0;
  const bridge = createTasksBridge({ ctx, work, notifyFor: async () => notify, now: () => clock, newId: () => `id${(n++).toString().padStart(6, '0')}` });
  // tasks の plugin の答えを作る（本体が付ける名前と actor）
  const reply = (req, kind, value, over = {}) => ({ eventType: `plugin.${TASKS_PLUGIN_KEY}.tasks-bridge-result`, actorType: 'plugin', actorId: TASKS_PLUGIN_KEY, companyId: req.companyId,
    payload: { v: 1, requestId: req.payload.requestId, bindingId: req.payload.bindingId, kind, sealed: seal(req.payload.key, req.payload.requestId, value) }, ...over });
  return { state, emitted, calls, ctx, notify, bridge, reply, setPending: p => { pending = p; }, tick: ms => { clock += ms; }, sent: () => state.get(`${CO}|tasksSent`) };
}
const mainOf = (extra = {}) => ({ body: { v: 1, kind: 'aioffice.tasks', at: new Date().toISOString(), screens: [{ id: 'tasks', actions: [{ id: 'patch' }] }], projects: [], ...extra }, docIds: ['p-projAAAA01'] });

test('(1) 読むの頼みは active で member の結びつけだけ・人は結びつけの記録から・鍵つき', async () => {
  const s = setup({ members: ['u1'] });
  const r = await s.bridge.sync(CO);
  assert.equal(r.asked, 1);
  assert.equal(s.emitted.length, 1);
  const e = s.emitted[0];
  assert.equal(e.name, REQUEST_EVENT);
  assert.equal(e.companyId, CO);
  assert.equal(e.payload.userId, 'u1');
  assert.equal(e.payload.bindingId, 'b1');
  assert.deepEqual(e.payload.op, { kind: 'read' });
  assert.match(e.payload.key, /^[A-Za-z0-9+/=]{40,}$/);
  // 答えを待つ間は同じ結びつけに頼み直さない
  assert.equal((await s.bridge.sync(CO)).waiting, 1);
  assert.equal(s.emitted.length, 1);
});

test('(2) 答えは tasks の plugin の物・頼んだ物・同じ結びつけ・開ける封だけ', async () => {
  const s = setup();
  await s.bridge.sync(CO);
  const req = s.emitted[0];
  const main = mainOf();
  assert.equal((await s.bridge.onResult(s.reply(req, 'main', main, { actorId: 'other.plugin' }))).reason, 'not-result');
  assert.equal((await s.bridge.onResult(s.reply(req, 'main', main, { eventType: 'plugin.other.tasks-bridge-result', actorId: 'other' }))).reason, 'not-tasks');
  const forged = s.reply(req, 'main', main); forged.payload.bindingId = 'b2';
  assert.equal((await s.bridge.onResult(forged)).reason, 'spoofed');
  const unknown = s.reply(req, 'main', main); unknown.payload.requestId = 'tb-nope';
  assert.equal((await s.bridge.onResult(unknown)).reason, 'unknown-request');
  const wrongKey = s.reply(req, 'main', main); wrongKey.payload.sealed = seal(newOpener().pub, req.payload.requestId, main);
  assert.equal((await s.bridge.onResult(wrongKey)).reason, 'unsealed');
  assert.equal(s.calls.length, 0, 'nothing was put');
});

test('(3) 文書を結びつけの置き場に置く・同じ中身は送らない・6 時間で送り直す・外れた文書と結びつけを消す', async () => {
  const s = setup({ members: ['u1'] });
  await s.bridge.sync(CO);
  let req = s.emitted.at(-1);
  const doc = { docId: 'p-projAAAA01', body: { v: 1, projectId: 'projAAAA01', at: 'x', items: [] } };
  assert.equal((await s.bridge.onResult(s.reply(req, 'doc', doc))).put, true);
  assert.equal((await s.bridge.onResult(s.reply(req, 'main', mainOf()))).put, true);
  assert.deepEqual(s.calls.map(c => c[0]), ['putBindingScreenDoc', 'putBindingScreen']);
  assert.deepEqual(s.calls[0].slice(1, 4), ['b1', TASKS_PLUGIN_KEY, 'p-projAAAA01']);
  assert.deepEqual(s.calls[1].slice(1, 3), ['b1', TASKS_PLUGIN_KEY]);
  assert.deepEqual(s.calls[1][3].results, []);
  // 次の回: 書いた時刻だけが違う → 送らない
  s.calls.length = 0;
  await s.bridge.sync(CO); // 答えが来たので頼み直せる
  req = s.emitted.at(-1);
  await s.bridge.onResult(s.reply(req, 'doc', { ...doc, body: { ...doc.body, at: 'y' } }));
  await s.bridge.onResult(s.reply(req, 'main', mainOf({ at: 'later' })));
  assert.equal(s.calls.length, 0);
  // 6 時間たてば同じ中身でも送り直す
  s.tick(RESEND_MS + 1);
  await s.bridge.sync(CO);
  req = s.emitted.at(-1);
  await s.bridge.onResult(s.reply(req, 'doc', doc));
  assert.equal(s.calls.length, 1);
  // 並びから外れたプロジェクトの文書を消す（公開をやめられた・しまった）
  s.calls.length = 0;
  await s.bridge.onResult(s.reply(req, 'main', { ...mainOf(), docIds: [] }));
  assert.deepEqual(s.calls.map(c => c[0]), ['putBindingScreen', 'deleteBindingScreenDoc']);
  assert.deepEqual(Object.keys(s.sent().b1.docs), ['']);
  // 結びつけが外れたら置き場ごと消す（仕様 49）
  s.state.set(`${CO}|bindings`, { b1: { userId: 'u1', status: 'revoked' } });
  s.calls.length = 0;
  const r = await s.bridge.sync(CO);
  assert.equal(r.removed, 1);
  assert.deepEqual(s.calls.map(c => c.slice(0, 3)), [['deleteBindingScreen', 'b1', TASKS_PLUGIN_KEY]]);
  assert.deepEqual(s.sent(), {});
});

test('(3) 300KB を越える文書は送らない・形の違う docId は捨てる', async () => {
  const s = setup({ members: ['u1'] });
  await s.bridge.sync(CO);
  const req = s.emitted.at(-1);
  assert.equal((await s.bridge.onResult(s.reply(req, 'doc', { docId: 'p-projAAAA01', body: { items: ['x'.repeat(310 * 1024)] } }))).put, false);
  assert.equal((await s.bridge.onResult(s.reply(req, 'doc', { docId: '../main', body: {} }))).reason, 'bad-doc');
  assert.equal(s.calls.length, 0);
});

test('(4) 操作: aioffice.tasks の画面の操作だけ・期限切れと外れた結びつけは断る・人は結びつけから', async () => {
  const s = setup({ bindings: { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u2', status: 'revoked' } }, members: ['u1', 'u2'] });
  // 画面を置いていない会社は取りに行かない
  assert.equal((await s.bridge.poll(CO)).polled, false);
  await s.bridge.sync(CO);
  await s.bridge.onResult(s.reply(s.emitted.at(-1), 'main', mainOf()));
  const now = new Date(T0).toISOString();
  s.setPending([
    { id: 'a1', kind: 'screen', pluginKey: TASKS_PLUGIN_KEY, bindingId: 'b1', actionId: 'patch', screen: 'tasks', params: { itemId: 'itemAAAA01' }, input: { status: 'done' }, clientActionId: 'cid-1', pressedAt: now, userId: 'evil' },
    { id: 'a2', kind: 'screen', pluginKey: 'aioffice.rules', bindingId: 'b1', actionId: 'save', pressedAt: now },
    { id: 'a3', kind: 'screen', pluginKey: TASKS_PLUGIN_KEY, bindingId: 'other-company', actionId: 'patch', pressedAt: now },
    { id: 'a4', kind: 'screen', pluginKey: TASKS_PLUGIN_KEY, bindingId: 'b1', actionId: 'patch', pressedAt: new Date(T0 - 25 * 3600_000).toISOString() },
    { id: 'a5', kind: 'screen', pluginKey: TASKS_PLUGIN_KEY, bindingId: 'b2', actionId: 'patch', pressedAt: now },
  ]);
  s.emitted.length = 0; s.calls.length = 0;
  const r = await s.bridge.poll(CO);
  assert.deepEqual([r.asked, r.refused, r.skipped], [1, 2, 2]);
  assert.deepEqual(s.calls.map(c => [c[0], c[1], c[2].reason]), [['reportAction', 'a4', 'expired'], ['reportAction', 'a5', 'binding-inactive']]);
  assert.equal(s.emitted.length, 1);
  const ask = s.emitted[0].payload;
  assert.equal(ask.userId, 'u1', 'the person comes from the binding, not from the app');
  assert.equal(ask.op.kind, 'action');
  assert.equal(ask.op.row.userId, undefined);
  assert.equal(ask.op.row.clientActionId, 'cid-1');
  // 答えを待つ間は同じ操作を頼み直さない
  await s.bridge.poll(CO);
  assert.equal(s.emitted.length, 1);
  // 結果を通知 API に返し、主の文書の results に載せ、すぐ読み直す
  s.calls.length = 0;
  await s.bridge.onResult(s.reply(s.emitted[0], 'action', { actionRowId: 'a1', clientActionId: 'cid-1', result: { ok: false, reason: 'forbidden:view_only' } }));
  assert.deepEqual(s.calls[0].slice(0, 3), ['reportAction', 'a1', { ok: false, reason: 'forbidden:view_only' }]);
  assert.equal(s.emitted.at(-1).payload.op.kind, 'read');
  await s.bridge.onResult(s.reply(s.emitted.at(-1), 'main', mainOf()));
  const put = s.calls.find(c => c[0] === 'putBindingScreen');
  assert.deepEqual(put[3].results.map(x => [x.clientActionId, x.ok, x.reason]), [['cid-1', false, 'forbidden:view_only']]);
});

test('値の形: 操作の行・送るか・hash は書いた時刻に依らない', () => {
  assert.equal(actionRowOf({ kind: 'card', pluginKey: TASKS_PLUGIN_KEY }), null);
  assert.equal(actionRowOf({ kind: 'screen', pluginKey: 'x', id: 'a', bindingId: 'b', actionId: 'p' }), null);
  const big = actionRowOf({ kind: 'screen', pluginKey: TASKS_PLUGIN_KEY, id: 'a', bindingId: 'b', actionId: 'p', input: { x: 'y'.repeat(30000) } });
  assert.deepEqual(big.input, {});
  assert.equal(tasksDocHash({ a: 1, at: 'x' }), tasksDocHash({ a: 1, at: 'y' }));
  assert.notEqual(tasksDocHash({ a: 1 }), tasksDocHash({ a: 2 }));
  assert.equal(needsPut({ h: 'h', at: 100 }, 'h', 200), false);
  assert.equal(needsPut({ h: 'h', at: 100 }, 'h', 50), true, 'the clock went back');
  assert.equal(needsPut({ h: 'h', at: 0 }, 'h', RESEND_MS), true);
});

// ---- (5) mobile と tasks をつないだ通し ----
const tk = (id, projectId, title, extra = {}) => ({ id, projectId, parentId: null, kind: 'task', title, note: '', status: 'todo', priority: 'medium', startDate: null, dueDate: null, dueTime: null, startsAt: null, endsAt: null, allDay: false, location: '', assigneeUserId: null, recur: null, recurOriginId: null, recurDate: null, aiHint: '', suggestState: 'none', sortKey: 0, archivedAt: null, completedAt: null, createdBy: 'u1', createdVia: 'screen', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...extra });
test('(5) 通し: 結びつけごとに、その人に見える物だけが置き場に入り、押した操作がその人の名義で通る', async () => {
  const fake = fakeStore({
    projects: [
      { id: 'projOwn0001', ownerUserId: 'u1', name: 'Own work', color: '', isInbox: false, isTemplate: false, sortKey: 1, archivedAt: null },
      { id: 'projHide001', ownerUserId: 'u1', name: 'Hidden plan', color: '', isInbox: false, isTemplate: false, sortKey: 2, archivedAt: null },
    ],
    shares: [{ projectId: 'projOwn0001', userId: 'u2', role: 'view' }],
    items: [tk('itemOwn001', 'projOwn0001', 'Visible task', { assigneeUserId: 'u2' }), tk('itemHide01', 'projHide001', 'Hidden task')],
    labels: [], itemLabels: [], comments: [], events: [], reminders: [], handoffs: [], files: [], chunks: [],
  });
  const cfg = { people: { u1: { name: 'One' }, u2: { name: 'Two' } } };
  const deps = { store: fake.store, ctx: { agents: { list: async () => [] }, companies: { get: async () => ({}) }, access: { members: { list: async () => [] } } }, now: () => T0, hash: s => createHash('sha256').update(s).digest('hex'), cfgOf: async () => cfg, warn: () => {} };
  const stub = router => { for (const k of ['notes', 'note-decide', 'consult']) router.human(k, async () => ({ status: 200, body: { ok: true } })); for (const r of TALK_ROUTES) router.talk(r.routeKey, async () => ({ status: 200, body: { ok: true } })); router.system('tick', async () => ({ status: 200, body: { ok: true } })); };
  const api = createApi(deps, [registerHumanRoutes, stub, registerBridge]);
  const tasks = createBridge({ runAs: api.runAs, now: () => T0 });
  const s = setup({ bindings: { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u2', status: 'active' } }, members: ['u1', 'u2'] });
  // 本体の出来事の受け渡し（mobile の出した物を tasks へ・tasks の答えを mobile へ。名前と actor は本体が付ける）
  const pump = async () => {
    while (s.emitted.length) {
      const e = s.emitted.shift();
      const outs = await tasks.handle({ eventType: `plugin.aioffice.mobile.${e.name}`, actorType: 'plugin', actorId: 'aioffice.mobile', companyId: e.companyId, payload: e.payload });
      for (const p of outs) await s.bridge.onResult({ eventType: `plugin.${TASKS_PLUGIN_KEY}.tasks-bridge-result`, actorType: 'plugin', actorId: TASKS_PLUGIN_KEY, companyId: e.companyId, payload: p });
    }
  };
  await s.bridge.sync(CO);
  await pump();
  const byBinding = b => s.calls.filter(c => c[1] === b);
  const text = b => JSON.stringify(byBinding(b));
  assert.match(text('b1'), /Hidden task/);
  assert.match(text('b2'), /Visible task/);
  assert.doesNotMatch(text('b2'), /Hidden|projHide001|itemHide01/);
  // b2（見るだけ・担当）が押した状態の変更は、b2 の人の名義で通る
  s.setPending([{ id: 'act1', kind: 'screen', pluginKey: TASKS_PLUGIN_KEY, bindingId: 'b2', actionId: 'patch', screen: 'tasks', params: { itemId: 'itemOwn001' }, input: { status: 'doing' }, clientActionId: 'cid-e2e-1', pressedAt: new Date(T0).toISOString() }]);
  s.calls.length = 0;
  await s.bridge.poll(CO);
  await pump();
  assert.deepEqual(s.calls.find(c => c[0] === 'reportAction').slice(1, 3), ['act1', { ok: true }]);
  assert.equal(fake.D.items.find(i => i.id === 'itemOwn001').status, 'doing');
  assert.ok(fake.D.events.some(e => e.itemId === 'itemOwn001' && e.actorUserId === 'u2' && e.via === 'bridge'));
  const main = s.calls.filter(c => c[0] === 'putBindingScreen' && c[1] === 'b2').at(-1)[3];
  assert.deepEqual(main.results.map(r => [r.clientActionId, r.ok]), [['cid-e2e-1', true]]);
  // b2 が見えない物を押しても（端末を書き換えても）通らない
  s.setPending([{ id: 'act2', kind: 'screen', pluginKey: TASKS_PLUGIN_KEY, bindingId: 'b2', actionId: 'patch', screen: 'tasks', params: { itemId: 'itemHide01' }, input: { status: 'done' }, clientActionId: 'cid-e2e-2', pressedAt: new Date(T0).toISOString() }]);
  s.calls.length = 0;
  await s.bridge.poll(CO);
  await pump();
  assert.equal(s.calls.find(c => c[0] === 'reportAction')[2].ok, false);
  assert.equal(fake.D.items.find(i => i.id === 'itemHide01').status, 'todo');
});

test('受領は本人の要求と出し手と封が一致した時のみ。元の依頼と制御値を画面や公開イベントに載せない', async () => {
  const key = newOpener();
  const rows = [{key:'issue:abcd', title:'private test subject', state:'queued'}];
  const accepted = [];
  const roles=[];
  const work = {setOwner:(...args)=>roles.push(args),batch:async()=>rows, ack:async (...args)=>{if(args[3]) accepted.push(args);}};
  const s = setup({members:['u1'],work});
  await s.bridge.sync(CO);
  const first = s.emitted[0];
  assert.ok(!first.payload.op.workSeal);
  const value = mainOf({workPub:key.pub,workOwner:true});
  assert.equal((await s.bridge.onResult(s.reply(first,'main',value))).ok,true);
  await s.bridge.sync(CO);
  const req = s.emitted[1];
  assert.deepEqual(key.open(req.payload.op.workSeal,req.payload.requestId),rows);
  assert.ok(!JSON.stringify(req).includes(rows[0].title));
  const reply = s.reply(req,'main',mainOf({workAck:['issue:abcd'],workPub:key.pub}));
  assert.equal((await s.bridge.onResult({...reply,companyId:'wrong'})).ok,false);
  assert.equal(accepted.length,0);
  assert.equal((await s.bridge.onResult(reply)).ok,true);
  assert.deepEqual(accepted,[[CO,'b1','u1',rows,['issue:abcd']]]);
  assert.deepEqual(roles[0],[CO,'u1',true]);
  assert.doesNotMatch(JSON.stringify(s.calls),/workPub|workOwner|workAck|private test subject/);
});

async function pendingComment() {
  const s = setup({ members: ['u1'] });
  await s.bridge.sync(CO);
  await s.bridge.onResult(s.reply(s.emitted.at(-1), 'main', mainOf()));
  s.setPending([{ id: 'row1', kind: 'screen', pluginKey: TASKS_PLUGIN_KEY, bindingId: 'b1', actionId: 'comment', clientActionId: 'op1', pressedAt: new Date(T0).toISOString() }]);
  await s.bridge.poll(CO);
  s.result = s.reply(s.emitted.at(-1), 'action', { actionRowId: 'row1', clientActionId: 'op1', result: { ok: true } });
  return s;
}

test('同じコメントの並行応答は1件だけ記録して結果報告も1回', async () => {
  const s = await pendingComment();
  await Promise.all(Array.from({length:7}, () => s.bridge.onResult(s.result)));
  assert.equal(s.calls.filter(c => c[0] === 'reportAction').length,1);
  assert.equal(s.sent().b1.results.length,1);
  await s.bridge.onResult(s.reply(s.emitted.at(-1), 'main', mainOf()));
  assert.equal(s.calls.at(-1)[3].results.length,1);
});

test('結果報告の500後は本体を再実行せず、再起動後も報告だけを行う', async () => {
  const s = await pendingComment();
  let attempts = 0;
  s.notify.reportAction = async () => { if (++attempts === 1) throw Object.assign(Error(),{status:500}); };
  await s.bridge.onResult(s.result);
  const again = createTasksBridge({ctx:s.ctx,notifyFor:async()=>s.notify,now:()=>T0+25000});
  assert.equal((await again.poll(CO)).asked,0);
  assert.equal(attempts,2);
  assert.equal(s.sent().b1.results.length,1);
  assert.equal(s.emitted.filter(x=>x.payload.op.kind==='action').length,1);
});

test('既存の重複をまとめ、別のIDと最初の結果を保つ', async () => {
  const s=await pendingComment();
  const entry=s.sent().b1;
  const result={clientActionId:'old',ok:true,t:T0};
  entry.results=[result,{...result,ok:false},{...result,clientActionId:'other'}];
  await s.bridge.onResult(s.result);
  assert.deepEqual(s.sent().b1.results.map(r=>[r.clientActionId,r.ok]),[['old',true],['other',true],['op1',true]]);
});

test('変更前に開始した読込で操作を確定せず、新しい読込を一度だけ行う', async()=>{
  const s=await pendingComment();
  await s.bridge.sync(CO);
  const old=s.reply(s.emitted.at(-1),'main',mainOf());
  await s.bridge.onResult(s.result);
  const n=s.emitted.length;
  const published=s.calls.length;
  await Promise.all([s.bridge.onResult(old),s.bridge.onResult(old)]);
  assert.equal(s.emitted.length,n+1);
  assert.ok(!s.calls.slice(published).some(c=>c[0]==="putBindingScreen" && c[3].results.some(r=>r.clientActionId==="op1")));
  assert.equal(s.emitted.at(-1).payload.op.kind,'read');
  await s.bridge.onResult(s.reply(s.emitted.at(-1),'main',mainOf()));
  assert.equal(s.calls.at(-1)[3].results.length,1);
});

test('図書室の操作IDを含まない拒否は要求IDと封を検証して元の操作に返す',async()=>{
  const {createLibraryBridge,LIBRARY_PLUGIN_KEY:k}=await import('../plugins/mobile/src/tasks-bridge.mjs');
  const s=setup({members:['u1']});
  s.state.set(CO+'|librarySent',{b1:{docs:{},results:[]}});
  const lib=createLibraryBridge({ctx:s.ctx,notifyFor:async()=>s.notify,now:()=>T0});
  s.setPending([{id:'row',kind:'screen',bindingId:'b1',pluginKey:k,actionId:'choose',clientActionId:'choice',pressedAt:new Date(T0).toISOString()}]);
  await lib.poll(CO);
  const r=s.reply(s.emitted.at(-1),'action',{result:{ok:false,reason:'invalid'}},{eventType:'plugin.'+k+'.library-bridge-result',actorId:k});
  assert.equal((await lib.onResult(r)).ok,true);
  assert.deepEqual(s.calls[0],['reportAction','row',{ok:false,reason:'invalid'}]);
});

test('実機の記録で読み取れる日時に揃え、本文・更新照合値は変えない', async () => {
  const s = setup({ members: ['u1'] });
  await s.bridge.sync(CO);
  const at = '2026-12-30 18:45:18.520589+00';
  const items = [{updatedAt:at,detail:{comments:[{body:at,at}],history:[
    {at:'2026-12-31 03:45:18.520589+09'}, {at:'2026-12-31T03:45:18.520Z'}, {at:null}, {at:'invalid'}
  ]}}];
  const doc = {docId:'p-projAAAA01', body:{v:1,projectId:'projAAAA01',items}};
  assert.equal((await s.bridge.onResult(s.reply(s.emitted.at(-1),'doc',doc))).put,true);
  const item = s.calls[0][4].items[0];
  assert.equal(item.updatedAt,at);
  assert.deepEqual(item.detail.comments,[{body:at,at:'2026-12-30T18:45:18.520Z'}]);
  assert.deepEqual(item.detail.history.map(x=>x.at),['2026-12-30T18:45:18.520Z','2026-12-31T03:45:18.520Z',null,null]);
});

test('受付の取得が期限を越えたら会社の権限を使わず、次回に同じ行を取り込める',async()=>{
  const s=setup({members:['u1']});
  await s.bridge.sync(CO);
  await s.bridge.onResult(s.reply(s.emitted[0],'main',mainOf()));
  const row={kind:'screen',id:'row01',bindingId:'b1',pluginKey:TASKS_PLUGIN_KEY,actionId:'comment',pressedAt:new Date(T0).toISOString(),clientActionId:'a1'};
  const cancel=new AbortController();
  s.notify.pendingScreenActions=async()=>{cancel.abort();return [row]};
  await s.bridge.poll(CO,cancel.signal);
  assert.equal(s.emitted.length,1);
  assert.equal((await s.bridge.poll(CO)).asked,1);
});
