// mobile plugin の「持ち主の答えで、受信箱の押せないお知らせを取り下げる」口（0.21.0・plugins/mobile/src/relay.mjs の dismiss・worker の POST /v1/dismiss）。
// 持ち主が受信箱の外（AI との対話など）で「閉じる」と答えたお知らせを、AI が持ち主の board の鍵で取り下げる。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRelay, cardKeyOf, reportKeyHash, pruneDismissed, pruneUndeleted, DISMISS_LOG_MAX, DISMISSED_MAX, DISMISS_KEEP_MS, UNDELETED_MAX, UNDELETED_KEEP_MS } from '../plugins/mobile/src/relay.mjs';
import manifest from '../plugins/mobile/src/manifest.mjs';
import plugin from '../plugins/mobile/src/worker.mjs';

const CO = 'co1';
const NS = 'mobile';
const DAY = 24 * 60 * 60 * 1000;

function fakeCtx() {
  const state = new Map();
  const k = x => `${x.scopeKind}|${x.scopeId}|${x.namespace}|${x.stateKey}`;
  const h = { issues: [], comments: {}, members: [
    { principalType: 'user', principalId: 'u1', status: 'active', membershipRole: 'owner' },
    { principalType: 'user', principalId: 'u2', status: 'active', membershipRole: 'member' },
  ] };
  const ctx = {
    state: { get: async x => structuredClone(state.get(k(x))), set: async (x, v) => { if (v == null) throw new Error('state value must not be null'); state.set(k(x), structuredClone(v)); } },
    logger: { warn: () => {}, info: () => {} },
    access: { members: { list: async () => h.members } },
    companies: { get: async () => ({ id: CO, name: '見本の会社' }) },
    agents: { list: async () => [] },
    approvals: { list: async () => [] },
    issues: {
      list: async ({ status }) => h.issues.filter(i => i.status === status),
      get: async id => h.issues.find(i => i.id === id) || null,
      listInteractions: async () => [],
      listComments: async id => h.comments[id] || [],
    },
  };
  const put = (key, v) => state.set(`company|${CO}|${NS}|${key}`, structuredClone(v));
  const get = key => structuredClone(state.get(`company|${CO}|${NS}|${key}`));
  return { ctx, h, put, get };
}
function fakeNotify() {
  const n = { cards: new Map(), puts: [], deletes: [] };
  n.client = {
    putCard: async ({ bindingId, cardId, version, push, card }) => { n.cards.set(`${bindingId}|${cardId}`, card); n.puts.push({ bid: bindingId, cid: cardId, push, version }); },
    deleteCard: async ({ bindingId, cardId }) => { n.cards.delete(`${bindingId}|${cardId}`); n.deletes.push({ bid: bindingId, cid: cardId }); },
    revokeBinding: async () => {},
  };
  return n;
}

let ctx, h, put, get, notify, relay, clock, seq;
beforeEach(() => {
  ({ ctx, h, put, get } = fakeCtx());
  notify = fakeNotify();
  clock = Date.parse('2026-12-22T03:00:00Z');
  seq = 0;
  relay = createRelay({ ctx, notifyFor: async () => notify.client, now: () => clock });
  put('bindings', { b1: { userId: 'u1', status: 'active', createdAt: '2026-11-01T00:00:00Z' } });
});

const K1 = 'watch:sample/disk';
const body = ({ result = '容量は戻らないまま', state = '止まったまま', key = K1 } = {}) =>
  ['## 通知の報告', '来た物: 容量の警告', 'した事: 古い記録を消した', `結果: ${result}`, `今の状態: ${state}`, `まとまりの鍵: ${key}`].join('\n');
function comment(issueId, text) {
  if (!h.issues.some(i => i.id === issueId)) h.issues.push({ id: issueId, status: 'blocked' });
  const c = { id: `c${++seq}`, body: text, createdAt: new Date(clock).toISOString(), authorType: 'agent', authorAgentId: 'g1' };
  (h.comments[issueId] ||= []).unshift(c);
  return { eventType: 'issue.comment.created', companyId: CO, entityId: issueId, entityType: 'issue', payload: { commentId: c.id, bodySnippet: text.slice(0, 120) } };
}
const rkey = key => cardKeyOf('report', CO, reportKeyHash(key));
const putsOf = cid => notify.puts.filter(p => p.cid === cid);

async function shownReport() {
  await relay.onReportComment(comment('i1', body()));
  await relay.syncCompany(CO);
  assert.ok(notify.cards.has(`b1|${rkey(K1)}`), '報告が受信箱に出ている');
}

test('持ち主が取り下げると、お知らせが消え、同じ版は次の回にも出ない', async () => {
  await shownReport();
  const before = putsOf(rkey(K1)).length;
  const r = await relay.dismiss(CO, { userId: 'u1', key: rkey(K1), reason: '持ち主が閉じると答えた' });
  assert.equal(r.ok, true);
  assert.equal(r.key, rkey(K1));
  assert.ok(!notify.cards.has(`b1|${rkey(K1)}`), '通知 API から消えた');
  assert.equal(get('sent')[rkey(K1)], undefined, '送った記録からも外れる');
  const d = get('dismissed')[rkey(K1)];
  assert.equal(d.version, r.version, '取り下げた印に、その時の版を残す');
  for (let i = 0; i < 3; i++) { clock += 60_000; await relay.syncCompany(CO); }
  assert.equal(putsOf(rkey(K1)).length, before, '同じ版は出し直さない');
  assert.ok(!notify.cards.has(`b1|${rkey(K1)}`));
  const log = get('dismissLog');
  assert.equal(log.length, 1);
  assert.equal(log[0].key, rkey(K1));
  assert.equal(log[0].reason, '持ち主が閉じると答えた');
  assert.equal(log[0].userId, 'u1');
  assert.ok(log[0].at);
});

test('中身が変わった（新しい報告）時はまた出る', async () => {
  await shownReport();
  await relay.dismiss(CO, { userId: 'u1', key: rkey(K1) });
  clock += 60 * 60_000;
  await relay.onReportComment(comment('i1', body({ result: '別の物が容量を食っている' })));
  await relay.syncCompany(CO);
  assert.ok(notify.cards.has(`b1|${rkey(K1)}`), '新しい版は受信箱に戻る');
  assert.equal(get('dismissed')?.[rkey(K1)], undefined, '版の違う物が出たら、古い取り下げの印は外す');
});

test('報告の鍵（まとまりの鍵）と短い形（report.<hash>）でも取り下げられる', async () => {
  await shownReport();
  const r = await relay.dismiss(CO, { userId: 'u1', reportKey: K1 });
  assert.equal(r.ok, true);
  assert.equal(r.key, rkey(K1));
  // 別の報告を短い形で
  const K2 = 'watch:sample/cpu';
  await relay.onReportComment(comment('i2', body({ key: K2 })));
  await relay.syncCompany(CO);
  assert.ok(notify.cards.has(`b1|${rkey(K2)}`));
  const r2 = await relay.dismiss(CO, { userId: 'u1', key: `report.${reportKeyHash(K2)}` });
  assert.equal(r2.ok, true);
  assert.ok(!notify.cards.has(`b1|${rkey(K2)}`));
});

test('問い・判断・承認（押す口のあるカード）は、この口では消さない', async () => {
  const key = `interaction:${CO}:q-1`;
  put('sent', { [key]: { kind: 'interaction', id: 'q-1', actions: ['yes', 'no'], version: 'v1', recipients: { b1: 'v1' } } });
  notify.cards.set(`b1|${key}`, { kind: 'interaction' });
  const r = await relay.dismiss(CO, { userId: 'u1', key });
  assert.deepEqual([r.ok, r.reason], [false, 'not-dismissable']);
  assert.ok(notify.cards.has(`b1|${key}`), '問いは残る');
  // 押す口が空でも、問いの種類（Paperclip で答える問いのお知らせなど）は消さない
  const key2 = `interaction:${CO}:q-2`;
  put('sent', { [key2]: { kind: 'interaction', id: 'q-2', actions: [], version: 'v1', recipients: { b1: 'v1' } } });
  assert.equal((await relay.dismiss(CO, { userId: 'u1', key: key2 })).reason, 'not-dismissable');
  assert.equal(get('dismissed'), undefined);
});

test('持ち主でない人・人でない呼び・別の会社の key・無いカードは断る', async () => {
  await shownReport();
  assert.equal((await relay.dismiss(CO, { userId: 'u2', key: rkey(K1) })).reason, 'owner-only');
  assert.equal((await relay.dismiss(CO, { userId: null, key: rkey(K1) })).reason, 'owner-only');
  assert.equal((await relay.dismiss(CO, { userId: 'nobody', key: rkey(K1) })).reason, 'owner-only');
  assert.ok(notify.cards.has(`b1|${rkey(K1)}`), '断った時は消さない');
  assert.equal((await relay.dismiss(CO, { userId: 'u1', key: cardKeyOf('report', 'co2', 'x') })).reason, 'bad-key');
  assert.equal((await relay.dismiss(CO, { userId: 'u1', key: '' })).reason, 'bad-key');
  assert.equal((await relay.dismiss(CO, { userId: 'u1', key: rkey('no-such') })).reason, 'not-found');
});

test('取り下げの記録と印は上限と古い物の掃除がある', () => {
  const now = Date.parse('2026-12-22T00:00:00Z');
  const dismissed = {};
  for (let i = 0; i < DISMISSED_MAX + 5; i++) dismissed[`interaction:${CO}:report.k${i}`] = { version: 'v', at: now - i * 1000 };
  dismissed[`interaction:${CO}:report.old`] = { version: 'v', at: now - DISMISS_KEEP_MS - 1 };
  const log = Array.from({ length: DISMISS_LOG_MAX + 7 }, (_, i) => ({ at: new Date(now - i * 1000).toISOString(), key: `k${i}` }));
  log.push({ at: new Date(now - DISMISS_KEEP_MS - DAY).toISOString(), key: 'old' });
  const p = pruneDismissed({ dismissed, log, nowMs: now });
  assert.equal(Object.keys(p.dismissed).length, DISMISSED_MAX);
  assert.ok(!p.dismissed[`interaction:${CO}:report.old`], '古い印は消す');
  assert.ok(p.dismissed[`interaction:${CO}:report.k0`], '新しい物を残す');
  assert.equal(p.log.length, DISMISS_LOG_MAX);
  assert.equal(p.log[0].key, 'k0');
  assert.ok(!p.log.some(e => e.key === 'old'));
});

test('片付いた（元の報告が消えた）お知らせの取り下げの印は外す', async () => {
  await shownReport();
  await relay.dismiss(CO, { userId: 'u1', key: rkey(K1) });
  // 報告の元の課題が done になり、鳴らす状態の報告は出さなくなる（reportItems の G7）→ 2 回見えなければ片付き
  h.issues.find(i => i.id === 'i1').status = 'done';
  put('reportLatest', {});
  for (let i = 0; i < 3; i++) { clock += 60_000; await relay.syncCompany(CO); }
  assert.equal(get('dismissed')?.[rkey(K1)], undefined);
});

test('通知 API の削除が落ちた時: 成功と言わず（notify-failed）、出し直さず、次の sync で消し直す', async () => {
  await shownReport();
  const before = putsOf(rkey(K1)).length;
  const realDelete = notify.client.deleteCard;
  notify.client.deleteCard = async () => { const e = new Error('unavailable'); e.status = 503; throw e; };
  const r = await relay.dismiss(CO, { userId: 'u1', key: rkey(K1), reason: '閉じる' });
  assert.deepEqual([r.ok, r.reason, r.pending], [false, 'notify-failed', 1], '消せていないのに ok を返さない');
  assert.ok(notify.cards.has(`b1|${rkey(K1)}`), 'まだ受信箱にある');
  assert.ok(get('undeleted')[rkey(K1)].b1, '消せなかった送り先を残す');
  assert.ok(get('dismissed')[rkey(K1)], '印は書く（次の sync で出し直さない）');
  // 落ちている間の sync: 出し直さず、消せなかった印も残る
  clock += 60_000; await relay.syncCompany(CO);
  assert.equal(putsOf(rkey(K1)).length, before, '出し直さない');
  assert.ok(get('undeleted')[rkey(K1)].b1);
  // 同じ key でもう一度呼んでも、まだ落ちていれば notify-failed
  assert.equal((await relay.dismiss(CO, { userId: 'u1', key: rkey(K1) })).reason, 'notify-failed');
  // 通知 API が戻った次の sync で消える
  notify.client.deleteCard = realDelete;
  clock += 60_000; await relay.syncCompany(CO);
  assert.ok(!notify.cards.has(`b1|${rkey(K1)}`), '消し直した');
  assert.equal(get('undeleted')?.[rkey(K1)], undefined, '消せたら印を外す');
  assert.equal(putsOf(rkey(K1)).length, before);
  // 消えた後にもう一度呼ぶと、取り下げ済みとして ok
  const again = await relay.dismiss(CO, { userId: 'u1', key: rkey(K1) });
  assert.deepEqual([again.ok, again.already], [true, true]);
});

test('同じ key でもう一度呼ぶと、その場で消し直す', async () => {
  await shownReport();
  const realDelete = notify.client.deleteCard;
  notify.client.deleteCard = async () => { const e = new Error('x'); e.status = 500; throw e; };
  assert.equal((await relay.dismiss(CO, { userId: 'u1', key: rkey(K1) })).reason, 'notify-failed');
  notify.client.deleteCard = realDelete;
  const r = await relay.dismiss(CO, { userId: 'u1', key: rkey(K1) });
  assert.equal(r.ok, true);
  assert.ok(!notify.cards.has(`b1|${rkey(K1)}`));
  assert.equal(get('undeleted')?.[rkey(K1)], undefined);
});

test('片付いたカードの削除が落ちた時も、送った記録を外した後に次の sync で消し直す（取り下げ以外の兄弟）', async () => {
  await shownReport();
  const realDelete = notify.client.deleteCard;
  notify.client.deleteCard = async () => { const e = new Error('x'); e.status = 503; throw e; };
  h.issues.find(i => i.id === 'i1').status = 'done';
  put('reportLatest', {});
  for (let i = 0; i < 3; i++) { clock += 60_000; await relay.syncCompany(CO); }
  assert.equal(get('sent')[rkey(K1)], undefined, '片付いた');
  assert.ok(notify.cards.has(`b1|${rkey(K1)}`), '削除が落ちてまだ残る');
  assert.ok(get('undeleted')[rkey(K1)].b1, '消せなかった送り先を残す');
  notify.client.deleteCard = realDelete;
  clock += 60_000; await relay.syncCompany(CO);
  assert.ok(!notify.cards.has(`b1|${rkey(K1)}`), '次の sync で消える');
  assert.equal(get('undeleted')?.[rkey(K1)], undefined);
});

test('削除が 404/410（もう無い）なら消えたとみなす', async () => {
  await shownReport();
  notify.client.deleteCard = async () => { const e = new Error('gone'); e.status = 404; throw e; };
  const r = await relay.dismiss(CO, { userId: 'u1', key: rkey(K1) });
  assert.equal(r.ok, true);
  assert.equal(get('undeleted'), undefined);
});

test('消せなかったカードは 7 日を過ぎたら諦め、数に上限がある', () => {
  const now = Date.parse('2026-12-22T00:00:00Z');
  const u = {};
  for (let i = 0; i < UNDELETED_MAX + 3; i++) u[`k${i}`] = { b1: now - i * 1000 };
  u.old = { b1: now - UNDELETED_KEEP_MS - 1 };
  const p = pruneUndeleted(u, now);
  assert.equal(Object.keys(p).length, UNDELETED_MAX);
  assert.ok(p.k0 && !p.old);
});

test('今も出ようとしている取り下げの印は、90 日の掃除で消えない（sync が 1 日 1 回 seenAt を書く）', async () => {
  await shownReport();
  await relay.dismiss(CO, { userId: 'u1', key: rkey(K1) });
  const before = putsOf(rkey(K1)).length;
  // 報告の元は開いたまま。100 日進めて、その間 sync が回る（1 日ごと）
  for (let d = 0; d < 100; d++) { clock += DAY; await relay.syncCompany(CO); }
  assert.ok(get('dismissed')[rkey(K1)], '印が残る');
  assert.equal(putsOf(rkey(K1)).length, before, '90 日を過ぎても出し直さない');
  const p = pruneDismissed({ dismissed: { a: { version: 'v', at: 0, seenAt: clock } }, nowMs: clock });
  assert.ok(p.dismissed.a, 'seenAt が新しければ掃除しない');
});

test('manifest と worker: POST /v1/dismiss（auth board・会社は query）を受け、人の userId で relay に渡す', async () => {
  const r = manifest.apiRoutes.find(x => x.routeKey === 'dismiss');
  assert.ok(r, 'dismiss の口がある');
  assert.deepEqual([r.method, r.path, r.auth, r.companyResolution], ['POST', '/v1/dismiss', 'board', { from: 'query', key: 'companyId' }]);
  // worker の入口（本体の ctx の代わりで setup してから呼ぶ）
  const state = new Map();
  const k = x => `${x.scopeKind}|${x.scopeId}|${x.namespace}|${x.stateKey}`;
  const wctx = {
    config: { get: async () => ({}) },
    secrets: { resolve: async () => 'x' },
    http: { fetch: async () => ({ status: 500, ok: false, json: async () => ({}) }) },
    companies: { list: async () => [{ id: CO }], get: async () => ({ id: CO }) },
    events: { on: () => {}, emit: async () => {} },
    data: { register: () => {} }, actions: { register: () => {} },
    logger: { warn: () => {}, info: () => {} },
    state: { get: async x => structuredClone(state.get(k(x))), set: async (x, v) => { state.set(k(x), structuredClone(v)); } },
    access: { members: { list: async () => [{ principalType: 'user', principalId: 'u1', status: 'active', membershipRole: 'owner' }] } },
    approvals: { list: async () => [] },
    issues: { list: async () => [], listInteractions: async () => [] },
  };
  await plugin.definition.setup(wctx);
  const call = (actor, b) => plugin.definition.onApiRequest({ routeKey: 'dismiss', method: 'POST', path: '/v1/dismiss', companyId: CO, query: { companyId: CO }, params: {}, headers: {}, body: b, actor });
  assert.equal((await call({ actorType: 'user', actorId: 'u2', userId: 'u2' }, { key: rkey(K1) })).status, 403, '持ち主でない人');
  assert.equal((await call({ actorType: 'agent', actorId: 'g1', agentId: 'g1' }, { key: rkey(K1) })).status, 403, '担当の鍵');
  assert.equal((await call({ actorType: 'user', actorId: 'u1', userId: 'u1' }, { key: 'nope' })).status, 400);
  assert.equal((await call({ actorType: 'user', actorId: 'u1', userId: 'u1' }, { key: rkey(K1) })).status, 404, '送っていないカード');
  assert.equal((await call({ actorType: 'user', actorId: 'u1', userId: 'u1' }, null)).status, 400);
});
