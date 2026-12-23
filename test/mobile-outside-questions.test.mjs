// 外の質問の口（plugins/mobile/src/outside-questions.mjs と relay.mjs の oq の種類・worker.mjs の設定）。
// 試験用の通知 API（node の http server）と、試験用の出どころ（別の plugin のかわりに、一覧と結果の出来事を relay.outside に渡す）を相手に確かめる。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createNotifyClient } from '../plugins/mobile/src/notify-client.mjs';
import { createRelay, cardKeyOf, kindOfCardKey, companyOfCardKey, OQ_STALE_MS, OQ_WAIT_MS, OQ_RESEND_MS, OQ_RETRY_MS, OQ_KEEP_MS } from '../plugins/mobile/src/relay.mjs';
import { decorate } from '../plugins/mobile/src/cards.mjs';
import { outsideItemToCard, oqCardId, shapeOf, questionsOf, answerOf, resultOutcome, metaOf, itemsOfSnapshot, sourceOfEvent, OQ, OQ_EVENTS, SEL_PREFIX, FREE_PREFIX, MAX_ITEMS } from '../plugins/mobile/src/outside-questions.mjs';
import { validateConfig, outsideConfigOf } from '../plugins/mobile/src/worker.mjs';
import manifest from '../plugins/mobile/src/manifest.mjs';

const SRC = 'example.questions'; // 出どころの plugin の id
const LABEL = '開発の窓口';
const toCard = (item, o = {}) => outsideItemToCard(SRC, item, { label: LABEL, ...o });

const KEY = 'project-key-for-oq-test-0001';
const CO = 'co1';
const OWNER = 'u1';

const q1 = (over = {}) => ({
  id: 'job-a:qa-1', title: 'app-x: 並べ替えの既定', question: '並べ替えの既定はどれにしますか',
  recommended: 'recent', options: [{ id: 'recent', label: '最近使った順' }, { id: 'updated', label: '更新順のまま' }, { id: 'choose', label: '選べるようにする' }],
  allowOther: true, askedAt: '2026-11-29T00:00:00.000Z', link: 'https://work.example.jp/ui/#/jobs/job-a', ...over,
});
const qMulti = (over = {}) => ({
  id: 'job-b:qa-2', title: 'app-y: rotate の戻し方', question: 'rotate について', askedAt: '2026-11-29T00:01:00.000Z', link: 'https://work.example.jp/ui/#/jobs/job-b',
  questions: [
    { id: 'q1', text: '何時間で止まったと見なしますか', options: [{ id: '1h', label: '1 時間' }, { id: '24h', label: '24 時間' }], multiSelect: false, allowFreeText: false, recommended: '24h' },
    { id: 'q2', text: '通知の先', options: [{ id: 'slack', label: 'Slack' }, { id: 'app', label: 'アプリ' }], multiSelect: true, allowFreeText: true },
  ],
  ...over,
});

// 通知 API の push の本文の作り方（通知 API の送り手と同じ:空白を 1 つにまとめ、要約 + 改行 + 「推奨: 」、300 字で切る）
const pushBody = card => {
  const t = v => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  const lines = [t(card.summary), t(card.recommendation) ? `推奨: ${t(card.recommendation)}` : ''].filter(Boolean).join('\n');
  return lines.length <= 300 ? lines : `${lines.slice(0, 299)}…`;
};

// ---- 純関数 ----
test('card: 1 問の質問は 題・質問・推奨・選択肢 の順の要約を持ち、推奨は要約に入れて card の recommendation は空', () => {
  const c = toCard(q1());
  assert.equal(c.kind, 'interaction');
  assert.equal(c.id, `oq:${oqCardId(SRC, 'job-a:qa-1')}`);
  assert.equal(c.title, 'app-x: 並べ替えの既定');
  assert.equal(c.summary, '並べ替えの既定はどれにしますか\n推奨: 最近使った順\n選択肢: 1 最近使った順 / 2 更新順のまま / 3 選べるようにする');
  assert.equal(c.recommendation, '');
  assert.deepEqual(c.options.map(o => [o.id, o.label, o.style]), [['recent', '1. 最近使った順（推奨）', 'primary'], ['updated', '2. 更新順のまま', 'default'], ['choose', '3. 選べるようにする', 'default']]);
  assert.deepEqual(c.actions.map(a => a.id), ['recent', 'updated', 'choose']);
  // 「その他（文字で答える）」は出どころが許した時だけ、飾りの共通の操作で足す。出どころは会社の名前でなく設定の名前
  const d = decorate(c, { companyName: '見本の会社' });
  assert.deepEqual(d.actions.map(a => [a.id, !!a.needsNote]), [['recent', false], ['updated', false], ['choose', false], [OQ.other, true]]);
  assert.ok(d.summary.startsWith(`${LABEL}\n`));
  assert.deepEqual(decorate(toCard(q1({ allowOther: false }))).actions.map(a => a.id), ['recent', 'updated', 'choose']);
  // push の本文: 出どころ → 質問 → 推奨 → 選択肢 の順で、頭の 120 字に推奨まで入る
  const body = pushBody(d);
  assert.ok(body.indexOf('並べ替えの既定') < body.indexOf('推奨: 最近使った順') && body.indexOf('推奨: 最近使った順') < body.indexOf('選択肢: 1'));
  assert.ok(body.indexOf('推奨: ') < 120);
  // 長い質問でも、質問は 90 字で切り、推奨はその後ろに来る（300 字で切られて推奨が消えない）
  const long = pushBody(decorate(toCard(q1({ question: 'あ'.repeat(1000) }))));
  assert.ok(long.includes('推奨: 最近使った順'));
  assert.ok(long.indexOf('推奨: ') < 120);
  // 推奨が選択肢に無ければ推奨は出さない
  assert.equal(toCard(q1({ recommended: 'nope' })).summary.includes('推奨'), false);
});

test('card: 答えられない質問は元の画面を開く link のお知らせ。link は https だけ', () => {
  const c = toCard(q1({ answerable: false }));
  assert.equal(c.kind, 'notice');
  assert.deepEqual(c.actions, []);
  assert.deepEqual(c.sections.find(s => s.kind === 'steps').url, { label: '元の画面で開く', href: 'https://work.example.jp/ui/#/jobs/job-a' });
  assert.equal(c.summary, '並べ替えの既定はどれにしますか');
  assert.equal(toCard(q1({ answerable: false, link: 'http://work.example.jp/x' })).sections.some(s => s.url), false);
  assert.equal(toCard(q1({ answerable: false, link: 'javascript:alert(1)' })).sections.some(s => s.url), false);
  // 題・id の無い質問は card にしない
  assert.equal(toCard({ ...q1(), title: '' }), null);
  assert.equal(toCard({ ...q1(), id: '' }), null);
  assert.equal(toCard({ ...q1(), id: 'a b' }), null);
  // 選択肢の id が共通の操作と重なる・長すぎる・重なる → 答えさせず link
  assert.equal(shapeOf(q1({ options: [{ id: 'aio:none', label: 'x' }] })), 'link');
  assert.equal(shapeOf(q1({ options: [{ id: 'oq:answers', label: 'x' }] })), 'link');
  assert.equal(shapeOf(q1({ options: [{ id: 'x'.repeat(101), label: 'x' }] })), 'link');
  assert.equal(shapeOf(q1({ options: [{ id: 'a', label: 'x' }, { id: 'a', label: 'y' }] })), 'link');
  // 選択肢の無い質問は、その他（文字）を許した時だけ 1 問の形
  const free = toCard(q1({ options: [], recommended: undefined }));
  assert.equal(free.kind, 'interaction');
  assert.deepEqual(decorate(free).actions.map(a => a.id), [OQ.other]);
  assert.equal(shapeOf(q1({ options: [], allowOther: false })), 'link');
});

test('card: お金の語・金額の形がある質問は、1 問・連問・link のどれも要約（ロック画面に出る）に中身を入れない', () => {
  const c = toCard(q1({ question: '有料の plan に上げますか（月 $20）', options: [{ id: 'y', label: '上げる' }, { id: 'n', label: '上げない' }], recommended: 'n' }));
  assert.equal(c.risk, 'money');
  assert.equal(c.summary, '');
  assert.equal(c.recommendation, '');
  assert.ok(c.sections.some(s => s.text.includes('$20'))); // 中身は開いた画面の節で読む
  const m = toCard(qMulti({ questions: [{ ...qMulti().questions[0], text: '費用の上限を決めますか' }, qMulti().questions[1]] }));
  assert.equal(m.risk, 'money');
  assert.equal(m.summary, '');
  for (const question of ['請求の宛先を変えますか', '上限を 3000 円にしますか']) {
    const l = toCard(q1({ answerable: false, question }));
    assert.equal(l.risk, 'money');
    assert.equal(l.summary, '');
    assert.equal(pushBody(decorate(l)).includes(question), false);
  }
});

test('card: 2〜4 問の質問は questions[] と「答えを送る」1 つ。要約は 問いの数・最初の問い・その推奨', () => {
  const c = toCard(qMulti({ options: [{ id: 'top', label: '使わない' }], recommended: 'top' }));
  assert.equal(c.kind, 'interaction');
  assert.deepEqual(c.options, []);
  assert.equal(c.recommendation, '');
  assert.deepEqual(c.questions.map(q => [q.id, q.recommended ?? null]), [['q1', '24h'], ['q2', null]]);
  assert.deepEqual(c.actions, [{ id: OQ.answers, label: '答えを送る' }]);
  assert.deepEqual(decorate(c).actions.map(a => a.id), [OQ.answers]); // 共通の操作は足さない
  assert.equal(c.summary, '質問 2 問: 何時間で止まったと見なしますか\n推奨: 24 時間');
  // 問いが 1 つ・5 つ・id の重なり・選ぶ物も書く欄も無い問い → link
  assert.equal(questionsOf(qMulti({ questions: qMulti().questions.slice(0, 1) })), null);
  assert.equal(shapeOf(qMulti({ questions: [...qMulti().questions, ...qMulti().questions.map(q => ({ ...q, id: `${q.id}x` })), { id: 'q9', text: 't', options: [{ id: 'a', label: 'a' }] }] })), 'link');
  assert.equal(shapeOf(qMulti({ questions: [qMulti().questions[0], { ...qMulti().questions[1], id: 'q1' }] })), 'link');
  assert.equal(shapeOf(qMulti({ questions: [qMulti().questions[0], { id: 'q3', text: 't', options: [], allowFreeText: false }] })), 'link');
});

test('答え: 1 問は optionId か text、連問は全部の問いの answers[]（誰が答えたかは入れない）', () => {
  const single = metaOf(SRC, q1());
  assert.deepEqual(answerOf(single, { actionId: 'recent', values: {} }), { ok: true, answer: { optionId: 'recent' } });
  assert.deepEqual(answerOf(single, { actionId: OQ.other, values: { note: ' 週ごとに見直す ' } }), { ok: true, answer: { text: '週ごとに見直す' } });
  assert.deepEqual(answerOf(single, { actionId: OQ.other, values: { note: '  ' } }), { ok: false, reason: 'note-required' });
  assert.deepEqual(answerOf(metaOf(SRC, q1({ allowOther: false })), { actionId: OQ.other, values: { note: 'x' } }), { ok: false, reason: 'unknown-action' });
  assert.deepEqual(answerOf(single, { actionId: 'nope', values: {} }), { ok: false, reason: 'unknown-action' });
  const multi = metaOf(SRC, qMulti());
  const press = inputs => ({ actionId: OQ.answers, values: { inputs } });
  assert.deepEqual(answerOf(multi, press({ [`${SEL_PREFIX}q1`]: '["1h"]', [`${SEL_PREFIX}q2`]: '["slack","app"]', [`${FREE_PREFIX}q2`]: '急ぎは電話' })), {
    ok: true, answer: { answers: [{ questionId: 'q1', selections: ['1h'] }, { questionId: 'q2', selections: ['slack', 'app'], freeText: '急ぎは電話' }] },
  });
  assert.equal(answerOf(multi, press({ [`${SEL_PREFIX}q1`]: '["24h"]', [`${FREE_PREFIX}q2`]: '両方' })).ok, true);
  assert.deepEqual(answerOf(multi, press({ [`${SEL_PREFIX}q1`]: '["1h"]' })), { ok: false, reason: 'incomplete-answers' });
  assert.deepEqual(answerOf(multi, press({ [`${SEL_PREFIX}q1`]: '["1h","24h"]', [`${SEL_PREFIX}q2`]: '["app"]' })), { ok: false, reason: 'invalid-answers' });
  assert.deepEqual(answerOf(multi, press({ [`${SEL_PREFIX}q1`]: '["2h"]', [`${SEL_PREFIX}q2`]: '["app"]' })), { ok: false, reason: 'invalid-answers' });
  assert.deepEqual(answerOf(multi, press({ [`${SEL_PREFIX}q1`]: 'not json', [`${SEL_PREFIX}q2`]: '["app"]' })), { ok: false, reason: 'invalid-answers' });
  assert.deepEqual(answerOf(multi, press({ [`${SEL_PREFIX}q1`]: '["1h"]', [`${FREE_PREFIX}q1`]: 'x', [`${SEL_PREFIX}q2`]: '["app"]' })), { ok: false, reason: 'invalid-answers' });
  assert.deepEqual(answerOf(multi, { actionId: 'recent', values: {} }), { ok: false, reason: 'unknown-action' });
  assert.deepEqual(answerOf(metaOf(SRC, q1({ answerable: false })), { actionId: 'recent', values: {} }), { ok: false, reason: 'unknown-action' });
});

test('結果: applied は済み・gone は card を消す・rejected と unavailable と unknown は card を残す（unknown は状態の行に出す印）', () => {
  assert.deepEqual(resultOutcome('applied'), { ok: true, applied: true });
  assert.deepEqual(resultOutcome('gone'), { ok: false, reason: 'already-resolved', drop: true });
  assert.deepEqual(resultOutcome('rejected'), { ok: false, reason: 'invalid-answer' });
  assert.deepEqual(resultOutcome('unavailable'), { ok: false, reason: 'unavailable' });
  assert.deepEqual(resultOutcome('unknown'), { ok: false, reason: 'outcome-unknown' });
});

test('出来事: 出どころの id は本体の付けた名前と actorId から取る（payload の id は使わない・ほかを名乗れない）', () => {
  const ev = (eventType, actorId = SRC, actorType = 'plugin') => ({ eventType, actorType, actorId, companyId: CO, payload: {} });
  assert.equal(sourceOfEvent(ev(`plugin.${SRC}.questions`), OQ_EVENTS.questions), SRC);
  assert.equal(sourceOfEvent(ev(`plugin.${SRC}.answer-result`), OQ_EVENTS.result), SRC);
  assert.equal(sourceOfEvent(ev(`plugin.${SRC}.questions`, 'other.plugin'), OQ_EVENTS.questions), null);
  assert.equal(sourceOfEvent(ev(`plugin.${SRC}.questions`, SRC, 'agent'), OQ_EVENTS.questions), null);
  assert.equal(sourceOfEvent(ev('issue.created'), OQ_EVENTS.questions), null);
  assert.equal(sourceOfEvent(ev(`plugin.${SRC}.question-answered`), OQ_EVENTS.questions), null);
});

test('一覧: v1 の形だけを受け、形の違う質問・重なる id は捨てる。上限の数で切る', () => {
  assert.equal(itemsOfSnapshot(null), null);
  assert.equal(itemsOfSnapshot({ v: 2, items: [] }), null);
  assert.equal(itemsOfSnapshot({ v: 1, items: 'x' }), null);
  assert.deepEqual(itemsOfSnapshot({ v: 1, items: [q1(), q1(), { id: 'x' }, qMulti()] }).map(x => x.id), ['job-a:qa-1', 'job-b:qa-2']);
  assert.equal(itemsOfSnapshot({ v: 1, items: Array.from({ length: MAX_ITEMS + 5 }, (_, i) => q1({ id: `q${i}` })) }).length, MAX_ITEMS);
});

test('設定: outsideQuestions.sources は会社と members がそろった出どころだけ。自分自身は出どころにできない', () => {
  const cfg = { outsideQuestions: { sources: { [SRC]: { companyId: CO, members: [OWNER, ''], label: LABEL }, 'b.other': { companyId: 'co2', members: [OWNER] }, 'c.off': { companyId: CO, members: [OWNER], enabled: false }, 'd.none': { companyId: CO, members: [] }, [manifest.id]: { companyId: CO, members: [OWNER] } } } };
  assert.deepEqual(outsideConfigOf(cfg, CO), { sources: { [SRC]: { members: [OWNER], label: LABEL } } });
  assert.equal(outsideConfigOf({}, CO), null);
  assert.equal(outsideConfigOf(cfg, 'co3'), null);
  assert.equal(validateConfig({ outsideQuestions: { sources: { [SRC]: { companyId: CO, members: [OWNER] } } } }).ok, true);
  assert.equal(validateConfig({ outsideQuestions: { sources: { [SRC]: { companyId: CO, members: [] } } } }).ok, false);
  assert.equal(validateConfig({ outsideQuestions: { sources: { 'Bad Id': { companyId: CO, members: [OWNER] } } } }).ok, false);
  assert.equal(validateConfig({ outsideQuestions: { sources: { [manifest.id]: { companyId: CO, members: [OWNER] } } } }).ok, false);
  assert.ok(manifest.capabilities.includes('events.emit') && manifest.capabilities.includes('events.subscribe'));
  assert.ok(manifest.instanceConfigSchema.properties.outsideQuestions);
});

test('card の id: 通知 API が受ける interaction: の形で、会社と種類を取り出せる', () => {
  const key = cardKeyOf('oq', CO, oqCardId(SRC, 'job-a:qa-1'));
  assert.match(key, /^interaction:co1:oq\.[0-9a-f]{24}$/);
  assert.equal(kindOfCardKey(key), 'oq');
  assert.equal(companyOfCardKey(key), CO);
  assert.notEqual(oqCardId(SRC, 'x'), oqCardId('other.src', 'x')); // 出どころが違えば別の card
});

// ---- 流れ（relay.mjs）----
function startNotify() {
  const s = { cards: new Map(), puts: [], deletes: [], actions: [], results: new Map(), bindings: new Map(), nextBinding: 1 };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const json = body ? JSON.parse(body) : null;
    const p = new URL(req.url, 'http://x').pathname;
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
    if ((req.headers.authorization || '') !== `Bearer ${KEY}`) return send(401, {});
    let m;
    if ((m = p.match(/^\/api\/v1\/plugin\/bindings\/([^/]+)\/cards\/([^/]+)$/))) {
      const [bid, cid] = [decodeURIComponent(m[1]), decodeURIComponent(m[2])];
      if (!/^(approval|interaction|decision):.+/.test(cid)) return send(400, { code: 'invalid-card-id' });
      if (s.bindings.get(bid)?.state !== 'active') return send(404, {});
      if (req.method === 'PUT') { s.cards.set(`${bid}|${cid}`, json); s.puts.push({ bid, cid, push: json.push, version: json.version, card: json.card }); return send(200, { ok: true }); }
      if (req.method === 'DELETE') { s.cards.delete(`${bid}|${cid}`); s.deletes.push({ bid, cid }); return send(200, { ok: true }); }
    }
    if (req.method === 'GET' && p === '/api/v1/plugin/actions') return send(200, { actions: s.actions.filter(a => !s.results.has(a.id)) });
    if (req.method === 'POST' && (m = p.match(/^\/api\/v1\/plugin\/actions\/([^/]+)\/result$/))) { s.results.set(decodeURIComponent(m[1]), json); return send(200, { ok: true }); }
    if (req.method === 'POST' && p === '/api/v1/plugin/bindings') { const id = `b${s.nextBinding++}`; s.bindings.set(id, { state: 'waiting' }); return send(200, { bindingId: id, code: 'c'.repeat(32), expiresAt: null }); }
    if ((m = p.match(/^\/api\/v1\/plugin\/bindings\/([^/]+)(\/confirm)?$/))) {
      const b = s.bindings.get(decodeURIComponent(m[1]));
      if (!b) return send(404, {});
      if (req.method === 'GET') return send(200, b);
      if (req.method === 'POST' && m[2]) { b.state = json.accept ? 'active' : 'rejected'; return send(200, { state: b.state }); }
    }
    send(404, {});
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ s, server, url: `http://127.0.0.1:${server.address().port}` })));
}

function fakeCtx() {
  const state = new Map();
  const k = x => `${x.scopeKind}|${x.scopeId}|${x.namespace}|${x.stateKey}`;
  const h = { members: [], logs: [] };
  const ctx = {
    state: { get: async x => structuredClone(state.get(k(x))), set: async (x, v) => { if (v == null) throw new Error('state value must not be null'); state.set(k(x), structuredClone(v)); } },
    logger: { warn: (m, meta) => h.logs.push(JSON.stringify([m, meta])), info: (m, meta) => h.logs.push(JSON.stringify([m, meta])) },
    access: { members: { list: async () => h.members } },
    companies: { get: async () => ({ id: CO, name: '見本の会社' }) },
    agents: { list: async () => [] },
    approvals: { list: async () => [], get: async () => null },
    issues: { list: async () => [], get: async () => null, listInteractions: async () => [], listComments: async () => [], createComment: async () => { throw new Error('外の質問の答えを課題に書かない'); } },
  };
  return { ctx, h };
}

let srv, ctx, h, relay, clock, sources, emitted;
const member = userId => ({ principalType: 'user', principalId: userId, status: 'active', membershipRole: 'operator' });
async function bind(userId) {
  const r = await relay.bindings.start(CO, userId);
  srv.s.bindings.get(r.bindingId).state = 'claimed';
  const c = await relay.bindings.confirm(CO, userId, r.bindingId, true);
  assert.equal(c.ok, true);
  return r.bindingId;
}
const sentOf = async () => (await ctx.state.get({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'sent' })) || {};
const keyOf = (item, src = SRC) => cardKeyOf('oq', CO, oqCardId(src, item.id));
const press = async (item, bindingId, actionId, values = {}) => {
  const s = (await sentOf())[keyOf(item)];
  const a = { id: `act-${srv.s.actions.length + 1}`, cardId: keyOf(item), bindingId, actionId, version: s?.recipients?.[bindingId], values, pressedAt: new Date(clock).toISOString() };
  srv.s.actions.push(a);
  return a;
};
// 試験用の出どころ: 今開いている質問の全部を一覧の出来事で渡す
const snapshot = (items, src = SRC) => relay.outside.onSnapshot(CO, src, { v: 1, items });
const answeredEvents = () => emitted.filter(e => e.name === OQ_EVENTS.answered).map(e => e.payload);
const result = (answerId, status, src = SRC) => relay.outside.onResult(CO, src, { v: 1, answerId, status });

beforeEach(async () => {
  srv = await startNotify();
  ({ ctx, h } = fakeCtx());
  clock = Date.parse('2026-11-29T00:00:00Z');
  sources = { [SRC]: { members: [OWNER], label: LABEL } };
  emitted = [];
  const notify = createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY });
  relay = createRelay({ ctx, judgeCards: false, notifyFor: async () => notify, now: () => clock, outsideFor: async id => (id === CO && Object.keys(sources).length ? { sources } : null), emitEvent: async (name, companyId, payload) => { emitted.push({ name, companyId, payload: structuredClone(payload) }); } });
  h.members = [member(OWNER), member('u2')];
});
afterEach(() => srv.server.close());

test('流れ: 質問は出どころの members の結びつけだけに送る。最初の一覧の件は push せず、後から出た件は中身つきで push する', async () => {
  const b1 = await bind(OWNER);
  const b2 = await bind('u2');
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => [p.bid, p.cid, p.push]), [[b1, keyOf(q1()), false]]);
  assert.ok(!srv.s.puts.some(p => p.bid === b2), 'members でない人には送らない');
  await snapshot([q1(), qMulti()]);
  await relay.syncCompany(CO);
  const put = srv.s.puts.at(-1);
  assert.deepEqual([put.bid, put.cid, put.push], [b1, keyOf(qMulti()), true]);
  const n = srv.s.puts.length;
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length, n, '変わっていない件は送り直さない');
  const first = srv.s.puts[0].card;
  assert.equal(first.title, 'app-x: 並べ替えの既定');
  assert.match(pushBody(first), /^開発の窓口 並べ替えの既定はどれにしますか 推奨: 最近使った順 選択肢: 1 最近使った順/);
});

test('流れ: 設定に無い出どころの一覧は受けない。形の違う一覧は前の一覧を残す', async () => {
  await bind(OWNER);
  assert.deepEqual(await snapshot([q1()], 'stranger.plugin'), { ok: false, reason: 'unknown-source' });
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length, 0);
  await snapshot([q1()]);
  assert.deepEqual(await relay.outside.onSnapshot(CO, SRC, { v: 9 }), { ok: false, reason: 'invalid' });
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length, 1);
});

test('流れ: 新しい一覧に 2 回続けて無い質問を消す（1 回の欠けでは消さない）。一覧が古い（出どころが止まった）間は消さない。出どころを設定から外せば消す', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1(), qMulti()]);
  await relay.syncCompany(CO);
  clock += OQ_STALE_MS + 1000;
  await relay.syncCompany(CO);
  assert.equal(srv.s.deletes.length, 0, '古い一覧の間は消さない');
  await snapshot([qMulti()]);
  await relay.syncCompany(CO);
  assert.equal(srv.s.deletes.length, 0, '1 回の欠けでは消さない');
  await snapshot([qMulti()]);
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: keyOf(q1()) }]);
  assert.deepEqual(Object.keys(await sentOf()), [keyOf(qMulti())]);
  sources = {};
  await relay.syncCompany(CO);
  await relay.syncCompany(CO);
  assert.deepEqual(Object.keys(await sentOf()), []);
});

test('流れ: 1 回だけ欠けて戻った質問は、消さず push もし直さない。消えた後にまた出た質問も push し直さない', async () => {
  const b1 = await bind(OWNER);
  await snapshot([]);
  await relay.syncCompany(CO); // 最初の一覧（0 件）
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => [p.cid, p.push]), [[keyOf(q1()), true]]);
  await snapshot([]);
  await relay.syncCompany(CO);
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  assert.equal(srv.s.deletes.length, 0);
  assert.equal(srv.s.puts.length, 1, '1 回の欠けの後に送り直さない');
  // 2 回続けて欠けて消えた後に、同じ質問がまた出ても push しない（受信箱には入れ直す）
  await snapshot([]);
  await relay.syncCompany(CO);
  await snapshot([]);
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: keyOf(q1()) }]);
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  assert.deepEqual(srv.s.puts.map(p => [p.cid, p.push]), [[keyOf(q1()), true], [keyOf(q1()), false]]);
});

test('流れ: 設定が読めない回は外の質問の card を消さない。読めない間に押された操作は 10 分までやり直し、過ぎたら「今は送れない」で返す', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  let broken = true;
  const notify = createNotifyClient({ baseUrl: srv.url, getKey: async () => KEY });
  relay = createRelay({ ctx, judgeCards: false, notifyFor: async () => notify, now: () => clock, outsideFor: async () => { if (broken) throw new Error('config unavailable'); return { sources }; }, emitEvent: async (name, companyId, payload) => { emitted.push({ name, companyId, payload: structuredClone(payload) }); } });
  await relay.syncCompany(CO);
  await relay.syncCompany(CO);
  await relay.syncCompany(CO);
  assert.equal(srv.s.deletes.length, 0, '設定が読めない回は消さない');
  assert.ok((await sentOf())[keyOf(q1())]);
  const a = await press(q1(), b1, 'recent');
  await relay.pollActions(CO);
  assert.equal(srv.s.results.has(a.id), false, '読めない間は返さずにやり直す');
  clock += OQ_RETRY_MS + 1000;
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: false, reason: 'unavailable' });
  assert.equal(answeredEvents().length, 0);
  broken = false; // 読めるように戻れば、次の回から消す・足すをまた行う
  await relay.syncCompany(CO);
  assert.ok((await sentOf())[keyOf(q1())]);
});

test('流れ: 一覧が古いままなら、押された操作のやり直しは 10 分で止めて「今は送れない」で返す', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  const a = await press(q1(), b1, 'recent');
  clock += OQ_STALE_MS + 1000;
  await relay.pollActions(CO);
  assert.equal(srv.s.results.has(a.id), false);
  clock += OQ_RETRY_MS - 2000;
  await relay.pollActions(CO);
  assert.equal(srv.s.results.has(a.id), false);
  clock += 3000;
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: false, reason: 'unavailable' });
  assert.equal(answeredEvents().length, 0);
});

test('流れ: 待ちの答え・届いた結果・やり直しの印は 24 時間で片付ける', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1(), qMulti()]);
  await relay.syncCompany(CO);
  const a = await press(q1(), b1, 'recent');
  await relay.pollActions(CO);
  await result(a.id, 'applied');
  srv.s.actions.length = 0; // 通知 API から操作が消え、二度と取りに来ない
  const stateOf = k => ctx.state.get({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: k });
  assert.ok((await stateOf('oqPending'))[a.id]);
  assert.ok((await stateOf('oqResults'))[a.id]);
  await ctx.state.set({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: 'oqRetry' }, { 'act-old': clock });
  clock += OQ_KEEP_MS - 1000;
  await snapshot([qMulti()]);
  await relay.syncCompany(CO);
  assert.ok((await stateOf('oqPending'))[a.id], '24 時間の内は残す');
  clock += 2000;
  await snapshot([qMulti()]);
  await relay.syncCompany(CO);
  assert.deepEqual(await stateOf('oqPending'), {});
  assert.deepEqual(await stateOf('oqResults'), {});
  assert.deepEqual(await stateOf('oqRetry'), {});
});

test('流れ: 1 問に選択肢で答えると、押した人の user id と答えを出来事で 1 回渡し、出どころの applied で card を消す', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  const a = await press(q1(), b1, 'updated');
  await relay.pollActions(CO);
  assert.deepEqual(answeredEvents(), [{ v: 1, source: SRC, answerId: a.id, itemId: 'job-a:qa-1', userId: OWNER, answer: { optionId: 'updated' } }]);
  assert.equal(srv.s.results.has(a.id), false, '結果が届くまで返さない');
  assert.equal(emitted[0].companyId, CO);
  // 結果を待つ間（30 秒より前）は出し直さない
  await relay.pollActions(CO);
  assert.equal(answeredEvents().length, 1);
  // 出どころが答えを入れ、次の一覧から消えても（card が先に消えても）、結果は applied で返る
  await result(a.id, 'applied');
  await snapshot([]);
  await relay.syncCompany(CO);
  const r = await relay.pollActions(CO);
  assert.equal(r.applied, 1);
  assert.deepEqual(srv.s.results.get(a.id), { ok: true });
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: keyOf(q1()) }]);
  // 同じ操作は 2 回渡さない
  srv.s.results.delete(a.id);
  await relay.pollActions(CO);
  assert.equal(answeredEvents().length, 1);
});

test('流れ: 答えた質問は、出どころの一覧が遅れて残していても、しばらく出し直さない', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  const a = await press(q1(), b1, 'recent');
  await relay.pollActions(CO);
  await result(a.id, 'applied');
  await relay.pollActions(CO);
  const n = srv.s.puts.length;
  await snapshot([q1()]); // 遅れた一覧
  await relay.syncCompany(CO);
  assert.equal(srv.s.puts.length, n);
  assert.deepEqual(Object.keys(await sentOf()), []);
});

test('流れ: 結果が来ない間は 30 秒ごとに同じ answerId で出し直し、3 分で「今は送れない」と返す（card は残す）', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  const a = await press(q1(), b1, 'recent');
  await relay.pollActions(CO);
  clock += OQ_RESEND_MS;
  await snapshot([q1()]);
  await relay.pollActions(CO);
  assert.deepEqual(answeredEvents().map(x => x.answerId), [a.id, a.id]);
  clock += OQ_WAIT_MS;
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: false, reason: 'unavailable' });
  assert.equal(srv.s.deletes.length, 0);
});

test('流れ: gone は card を消す。rejected は card を残し、押し直せる', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1(), qMulti()]);
  await relay.syncCompany(CO);
  const a = await press(q1(), b1, 'recent');
  await relay.pollActions(CO);
  await result(a.id, 'gone');
  const r = await relay.pollActions(CO);
  assert.equal(r.refused, 1);
  assert.deepEqual(srv.s.results.get(a.id), { ok: false, reason: 'already-resolved' });
  assert.deepEqual(srv.s.deletes, [{ bid: b1, cid: keyOf(q1()) }]);
  const m = await press(qMulti(), b1, OQ.answers, { inputs: { [`${SEL_PREFIX}q1`]: '["24h"]', [`${SEL_PREFIX}q2`]: '["app"]' } });
  await relay.pollActions(CO);
  await result(m.id, 'rejected');
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(m.id), { ok: false, reason: 'invalid-answer' });
  assert.equal(srv.s.deletes.length, 1, 'rejected は card を消さない');
  assert.ok((await sentOf())[keyOf(qMulti())]);
});

test('流れ: ほかの plugin が結果を名乗っても使わない', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  const a = await press(q1(), b1, 'recent');
  await relay.pollActions(CO);
  assert.deepEqual(await result(a.id, 'applied', 'stranger.plugin'), { ok: false, reason: 'unknown-answer' });
  assert.deepEqual(await result('act-nope', 'applied'), { ok: false, reason: 'unknown-answer' });
  assert.deepEqual(await relay.outside.onResult(CO, SRC, { v: 1, answerId: a.id, status: 'done' }), { ok: false, reason: 'invalid' });
  await relay.pollActions(CO);
  assert.equal(srv.s.results.has(a.id), false);
});

test('流れ: その他（文字で答える）は text で渡す。文が空なら渡さない', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  const empty = await press(q1(), b1, OQ.other, { note: '' });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(empty.id), { ok: false, reason: 'note-required' });
  assert.equal(answeredEvents().length, 0);
  await press(q1(), b1, OQ.other, { note: '両方を選べるようにして' });
  await relay.pollActions(CO);
  assert.deepEqual(answeredEvents().map(x => x.answer), [{ text: '両方を選べるようにして' }]);
});

test('流れ: 押した後に質問の中身が変わった・消えた時は渡さない（版の照合）', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  const a = await press(q1(), b1, 'recent');
  await snapshot([q1({ question: '並べ替えの既定は？（書き直した）' })]);
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a.id), { ok: false, reason: 'stale' });
  await snapshot([]);
  const a2 = await press(q1(), b1, 'recent');
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(a2.id), { ok: false, reason: 'already-resolved' });
  assert.equal(answeredEvents().length, 0);
});

test('流れ: 2 問の質問は全部の問いをそろえた answers[] を 1 回で渡す。足りなければ渡さない', async () => {
  const b1 = await bind(OWNER);
  await snapshot([qMulti()]);
  await relay.syncCompany(CO);
  const short = await press(qMulti(), b1, OQ.answers, { inputs: { [`${SEL_PREFIX}q1`]: '["1h"]' } });
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(short.id), { ok: false, reason: 'incomplete-answers' });
  assert.equal(answeredEvents().length, 0);
  await press(qMulti(), b1, OQ.answers, { inputs: { [`${SEL_PREFIX}q1`]: '["24h"]', [`${SEL_PREFIX}q2`]: '["app"]' } });
  await relay.pollActions(CO);
  assert.deepEqual(answeredEvents().map(x => x.answer), [{ answers: [{ questionId: 'q1', selections: ['24h'] }, { questionId: 'q2', selections: ['app'] }] }]);
});

test('流れ: 答えられない質問は link のお知らせで届き（push する）、押す操作は無い', async () => {
  const b1 = await bind(OWNER);
  await snapshot([]);
  await relay.syncCompany(CO); // 最初の一覧（0 件）
  await snapshot([q1({ answerable: false })]);
  await relay.syncCompany(CO);
  const put = srv.s.puts.at(-1);
  assert.deepEqual([put.bid, put.push, put.card.kind], [b1, true, 'notice']);
  assert.deepEqual(put.card.actions, []);
  assert.equal(put.card.sections.find(s => s.url).url.href, 'https://work.example.jp/ui/#/jobs/job-a');
});

test('流れ: members から外れた人・宛先でない人の操作は渡さない', async () => {
  const b1 = await bind(OWNER);
  const b2 = await bind('u2');
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  const other = await press(q1(), b2, 'recent');
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(other.id), { ok: false, reason: 'not-recipient' });
  sources = { [SRC]: { members: ['u3'], label: '' } };
  const gone = await press(q1(), b1, 'recent');
  await relay.pollActions(CO);
  assert.deepEqual(srv.s.results.get(gone.id), { ok: false, reason: 'not-answerer' });
  assert.equal(answeredEvents().length, 0);
});

test('流れ: 一覧が古い時に押された操作は返さずに次の回でやり直す', async () => {
  const b1 = await bind(OWNER);
  await snapshot([q1()]);
  await relay.syncCompany(CO);
  const a = await press(q1(), b1, 'recent');
  clock += OQ_STALE_MS + 1000;
  await relay.pollActions(CO);
  assert.equal(srv.s.results.has(a.id), false);
  assert.equal(answeredEvents().length, 0);
  await snapshot([q1()]);
  await relay.pollActions(CO);
  assert.equal(answeredEvents().length, 1);
});
test('外部質問の排他指定を画面と受付で保持',()=>{
 const q={id:'q',text:'状況',multiSelect:true,options:[{id:'skip',label:'該当なし',exclusive:true},{id:'yes',label:'あり'}]};
 const item={id:'example',title:'質問',questions:[q,{...q,id:'next'}]};
 const meta=metaOf(SRC,item);
 assert.deepEqual(questionsOf(item)[0].exclusiveIds,['skip']);
 assert.deepEqual(meta.questions[0].exclusiveIds,['skip']);
 assert.equal(answerOf(meta,{actionId:OQ.answers,values:{inputs:{'sel:q':'["skip","yes"]','sel:next':'["yes"]'}}}).ok,false);
});
