// Tier A: mobile plugin の「選んで返す確認（request_checkbox_confirmation）」と、アプリで扱えない種類の問いのお知らせ（0.22.0）。
// 送る card は、今のアプリの連問の画面のロジック（apps/mobile/src/outside-questions.ts）で実際に答えを組んで押す。
// 本体の口の決まり（accept の selectedOptionIds・0 件・上限）は、@paperclipai/server の resolveSelectedCheckboxConfirmationOptions と同じ形を試験用の server に置く。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createNotifyClient } from '../plugins/mobile/src/notify-client.mjs';
import { createDecisionsClient } from '../plugins/mobile/src/decisions-client.mjs';
import { createRelay } from '../plugins/mobile/src/relay.mjs';
import * as cards from '../plugins/mobile/src/cards.mjs';
import { viewOf } from '../plugins/mobile/src/judge-view.mjs';
import { judgeCard } from '../plugins/card-judge.mjs';
import { toggle, setFree, missingOf, answerInputs, ANSWERS_ACTION } from '../apps/mobile/src/outside-questions.ts';

const CO = 'co1', BASE = 'https://pc.example/T';
const box = (over = {}, payload = {}) => ({
  id: 'cb1', issueId: 'is1', kind: 'request_checkbox_confirmation', status: 'pending', title: null, createdByAgentId: 'g1', createdAt: '2026-11-10T00:00:00Z',
  payload: {
    version: 1, prompt: '引っ越しの手続きのうち、もう済んだ物を選んでください', minSelected: 0, maxSelected: 4,
    options: [{ id: 'gas', label: 'ガスの開栓の予約' }, { id: 'water', label: '水道の申し込み' }, { id: 'power', label: '電気の申し込み' }, { id: 'post', label: '郵便の転送' }],
    acceptLabel: '状況を伝える', rejectLabel: '今は答えない', detailsMarkdown: '入居は来月 1 日です。残っている物は担当が手配の案を出します。', allowDeclineReason: true, supersedeOnUserComment: true, ...payload,
  },
  ...over,
});

let srv, h, relay, bid;
beforeEach(async () => {
  const s = { cards: new Map(), actions: [], results: new Map(), calls: [], status: 'accepted' };
  h = { interactions: [], issues: [{ id: 'is1', identifier: 'T-1', status: 'in_progress' }], sdk: [], logs: [] };
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const json = body ? JSON.parse(body) : null, p = new URL(req.url, 'http://x').pathname;
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    let m;
    if (p.startsWith('/api/companies/')) return send(200, []);
    if ((m = p.match(/^\/api\/issues\/([^/]+)\/interactions\/([^/]+)\/(accept|reject|respond)$/))) {
      const i = h.interactions.find(x => x.id === m[2]);
      if (i.kind === 'request_checkbox_confirmation' && m[3] === 'respond') return send(422, { error: 'wrong kind' });
      if (m[3] === 'accept') {
        const ids = json.selectedOptionIds ?? i.payload.defaultSelectedOptionIds ?? [];
        if (ids.some(x => !i.payload.options.some(o => o.id === x)) || ids.length < (i.payload.minSelected ?? 0) || ids.length > (i.payload.maxSelected ?? Infinity)) return send(422, { error: 'bad selection' });
      }
      s.calls.push({ issueId: m[1], id: m[2], op: m[3], key: req.headers.authorization, body: json });
      i.status = m[3] === 'accept' ? s.status : 'rejected';
      return send(200, { id: i.id, status: i.status });
    }
    if ((m = p.match(/\/bindings\/([^/]+)\/cards\/([^/]+)$/))) {
      const cid = decodeURIComponent(m[2]);
      if (req.method === 'PUT') s.cards.set(cid, json); else s.cards.delete(cid);
      return send(200, { ok: true });
    }
    if (req.method==='PUT' && p.includes('/resolved-cards/')) {
      (s.history ??= []).push(json);
      return send(200, { ok:true });
    }
    if (p === '/api/v1/plugin/actions') return send(200, { actions: s.actions.filter(a => !s.results.has(a.id)) });
    if ((m = p.match(/\/actions\/([^/]+)\/result$/))) { s.results.set(m[1], json); return send(200, { ok: true }); }
    send(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  srv = { s, server, url: `http://127.0.0.1:${server.address().port}` };
  const state = new Map(); const k = x => x.stateKey;
  const now = Date.parse('2026-11-11T00:00:00Z');
  bid = 'b1';
  state.set('bindings', { b1: { userId: 'u1', status: 'active' } });
  state.set('decisionKeys', { u1: { key: 'key-u1', expiresAt: new Date(now + 30 * 86400000).toISOString(), grantedAt: new Date(now - 86400000).toISOString() } });
  h.state = state;
  const log = (m, meta) => h.logs.push(JSON.stringify([m, meta]));
  const ctx = {
    state: { get: async x => structuredClone(state.get(k(x))), set: async (x, v) => { state.set(k(x), structuredClone(v)); } },
    logger: { warn: log, info: log },
    access: { members: { list: async () => [{ principalType: 'user', principalId: 'u1', status: 'active', membershipRole: 'owner' }] } },
    companies: { get: async () => ({ id: CO, name: '見本の会社' }) },
    agents: { list: async () => [{ id: 'g1', name: '事務担当' }] },
    approvals: { list: async () => [], get: async () => null },
    issues: {
      list: async ({ status }) => h.issues.filter(i => i.status === status), get: async id => h.issues.find(i => i.id === id) || null,
      listInteractions: async id => h.interactions.filter(i => i.issueId === id), listComments: async () => [],
      respondInteraction: async (...a) => { h.sdk.push(a); return { applied: true }; },
    },
  };
  h.make = (over = {}) => createRelay({ ctx, notifyFor: async () => createNotifyClient({ baseUrl: srv.url, getKey: async () => 'project-key-for-test' }), decisionsFor: async () => createDecisionsClient({ baseUrl: srv.url }), now: () => now, issueUrlFor: async () => BASE, judgeCards: false, ...over });
  h.now = now;
  relay = h.make();
});
afterEach(() => srv.server.close());

const cardOf = id => srv.s.cards.get(`interaction:${CO}:${id}`)?.card;
// アプリの画面と同じ順で押す: 選ぶ → 書く → そろっていれば送る
async function answer(id, picks, text = '') {
  const { card, version } = srv.s.cards.get(`interaction:${CO}:${id}`);
  const q = card.questions[0];
  let st = {};
  for (const x of picks) { assert.ok(q.options.some(o => o.id === x), `画面に ${x} がある`); st = toggle(st, q, x); }
  if (text) st = setFree(st, q, text);
  assert.deepEqual(missingOf(card.questions, st), [], 'アプリの「答えを送る」が押せる');
  const a = { id: `act${srv.s.actions.length}`, cardId: `interaction:${CO}:${id}`, bindingId: bid, actionId: ANSWERS_ACTION, version, values: { inputs: answerInputs(card.questions, st) }, pressedAt: new Date(h.now).toISOString() };
  srv.s.actions.push(a);
  await relay.pollActions(CO);
  return srv.s.results.get(a.id);
}

test('選んで返す確認: 複数を選べる問いの card で届き、選んだ id を押した本人の key で本体の accept に渡す', async () => {
  h.interactions.push(box());
  await relay.syncCompany(CO);
  const c = cardOf('cb1');
  assert.ok(c, '受信箱に届く');
  assert.equal(c.kind, 'interaction'); assert.equal(c.questions.length, 1); assert.equal(c.questions[0].multiSelect, true);
  assert.deepEqual(c.actions.map(a => a.id), [ANSWERS_ACTION]);
  assert.deepEqual(c.questions[0].options.map(o => o.label), ['ガスの開栓の予約', '水道の申し込み', '電気の申し込み', '郵便の転送', 'どれも選ばない（0 件）', '今は答えない']);
  assert.match(c.questions[0].help, /入居は来月 1 日/); assert.match(c.questions[0].help, /状況を伝える/);
  assert.deepEqual(await answer('cb1', ['gas', 'post']), { ok: true });
  assert.deepEqual(srv.s.calls, [{ issueId: 'is1', id: 'cb1', op: 'accept', key: 'Bearer key-u1', body: { selectedOptionIds: ['gas', 'post'] } }]);
  assert.deepEqual(h.sdk, [], 'SDK の口（選んだ id を渡せない）は使わない');
  assert.equal(cardOf('cb1'), undefined, '答えた card は消える');
});

test('選んで返す確認: 0 件でも答えられ、担当の初めの選びで受けられないよう空の配列を渡す', async () => {
  h.interactions.push(box({}, { defaultSelectedOptionIds: ['gas'] }));
  await relay.syncCompany(CO);
  assert.match(cardOf('cb1').questions[0].help, /初めに選んでいた物: ガスの開栓の予約/);
  assert.deepEqual(await answer('cb1', ['cb:none']), { ok: true });
  assert.deepEqual(srv.s.calls.map(x => [x.op, x.body]), [['accept', { selectedOptionIds: [] }]]);
});

test('選んで返す確認: 断ると理由が本体の reject に渡る・理由だけ書いても断る', async () => {
  h.interactions.push(box(), box({ id: 'cb2' }), box({ id: 'cb3' }));
  await relay.syncCompany(CO);
  assert.deepEqual(await answer('cb1', ['cb:reject']), { ok: true });
  assert.deepEqual(await answer('cb2', [], '来週まとめて答えます'), { ok: true });
  assert.deepEqual(await answer('cb3', ['cb:reject'], '別の人に聞いて'), { ok: true });
  assert.deepEqual(srv.s.calls.map(x => [x.id, x.op, x.body]), [['cb1', 'reject', {}], ['cb2', 'reject', { reason: '来週まとめて答えます' }], ['cb3', 'reject', { reason: '別の人に聞いて' }]]);
});

test('選んで返す確認: 食い違う答え・数の決まりに合わない答えは本体に渡さず、card を残して選び直せる', async () => {
  h.interactions.push(box({}, { maxSelected: 2 }));
  await relay.syncCompany(CO);
  assert.match(cardOf('cb1').questions[0].help, /2 件まで/);
  for (const [p, t] of [[['gas', 'cb:none'], ''], [['gas', 'cb:reject'], ''], [['gas'], '理由'], [['cb:none', 'cb:reject'], ''], [['gas', 'water', 'post'], '']]) assert.deepEqual(await answer('cb1', p, t), { ok: false, reason: 'invalid-answers' });
  assert.deepEqual(srv.s.calls, []);
  assert.ok(cardOf('cb1'));
  assert.deepEqual(await answer('cb1', ['gas', 'water']), { ok: true });
});

test('選んで返す確認: 1 件以上が要る時は 0 件の選択肢を出さない・断るのに理由が要る時は書く欄だけ・理由を受けない時は欄を出さない', () => {
  const q = p => cards.interactionToCard(box({}, p)).questions[0];
  const ids = p => q(p).options.map(o => o.id);
  assert.ok(!ids({ minSelected: 1 }).includes('cb:none')); assert.match(q({ minSelected: 1 }).help, /1 件以上/);
  assert.ok(!ids({ rejectRequiresReason: true }).includes('cb:reject')); assert.equal(q({ rejectRequiresReason: true }).allowFreeText, true);
  assert.equal(q({ allowDeclineReason: false }).allowFreeText, false); assert.ok(ids({ allowDeclineReason: false }).includes('cb:reject'));
  const long = q({ detailsMarkdown: 'あ'.repeat(9000) }).help;
  assert.ok(long.length <= 4000); assert.match(long, /途中まで/); assert.match(long, /状況を伝える/);
  assert.equal(cards.interactionToCard(box({}, { detailsMarkdown: '費用は 5,000 円です' })).risk, 'money');
});

test('選んで返す確認: 出す前の機械の判定で、説明の無い選択肢を理由に止められない・仕組みが足した選択肢は担当の物に数えない', () => {
  const i = box({}, { options: [{ id: 'a', label: 'やった' }, { id: 'b', label: '申し込み済み' }] });
  const v = viewOf({ kind: 'interaction', id: i.id, card: cards.interactionToCard(i), ask: i.payload.prompt, briefRead: false });
  assert.deepEqual(v.questions[0].options.map(o => o.authored), [true, true, false, false]);
  assert.ok(!judgeCard(v).fails.some(f => f.code === 'hollow-option'), JSON.stringify(judgeCard(v).fails));
});

test('扱えない種類の問い・card にできない形は捨てずに「Paperclip で開く」お知らせにする・担当の AI に宛てた問いは出さない', async () => {
  const many = Array.from({ length: 21 }, (_, n) => ({ id: `o${n}`, label: `項目 ${n}` }));
  h.interactions.push(
    { ...box({ id: 'st', kind: 'suggest_tasks' }), payload: { version: 1, tasks: [{ clientKey: 'a', title: '見積もりを取る' }, { clientKey: 'b', title: '日程を決める' }] } },
    { ...box({ id: 'ci', kind: 'connection_intent' }), payload: { version: 1, serviceName: 'Example Mail' } },
    box({ id: 'zz', kind: 'some_future_kind' }), box({ id: 'big' }, { options: many, maxSelected: null }),
    box({ id: 'ag', addresseeAgentId: 'g2' }), box({ id: 'done', kind: 'suggest_tasks', status: 'accepted' }),
  );
  await relay.syncCompany(CO);
  assert.deepEqual([...srv.s.cards.keys()].map(k => k.split(':')[2]).sort(), ['big', 'ci', 'st', 'zz']);
  for (const id of ['st', 'ci', 'zz', 'big']) {
    const c = cardOf(id);
    assert.equal(c.kind, 'notice', id); assert.equal(c.answerOnWeb, true); assert.deepEqual(c.actions, []);
    assert.equal(c.sections.find(s => s.kind === 'steps').url.href, `${BASE}/issues/T-1`);
    assert.equal(typeof c.day, 'string', '閉じられる');
  }
  assert.equal(cardOf('st').title, '課題の提案 2 件'); assert.match(cardOf('st').sections[0].text, /見積もりを取る\n日程を決める/);
  assert.equal(cardOf('ci').title, 'Example Mail の接続の依頼');
});

// 今のアプリは、plugin が断った答えにも「答えを送った」と出して閉じる。送る前に読める所（help）に書いてあること
test('選んで返す確認: 一緒に送れない組み合わせと、送ると届かない事を、画面に出ている選択肢の分だけ説明に書く', () => {
  const help = p => cards.interactionToCard(box({}, p)).questions[0].help;
  const tail = '混ぜて送ると届かず、この確認が受信箱に残ります。';
  const has = (p, s) => assert.ok(help(p).includes(s + tail), help(p));
  has({}, '送れるのは次のどれか 1 つだけです: 選んだ物／「どれも選ばない（0 件）」／「今は答えない」（理由の文を書くとこの返事になります）。');
  has({ minSelected: 1, allowDeclineReason: false }, '送れるのは次のどれか 1 つだけです: 選んだ物／「今は答えない」。');
  has({ minSelected: 1, rejectRequiresReason: true }, '送れるのは次のどれか 1 つだけです: 選んだ物／「今は答えない」（理由の文を書くとこの返事になります）。');
  assert.match(help({ maxSelected: 2 }), /選べるのは 2 件まで・数が合わないと届きません/);
  assert.doesNotMatch(help({ maxSelected: 4 }), /数が合わない/);
  // 本文や初めの選びが長くても消えない
  const long = Array.from({ length: 20 }, (_, n) => ({ id: `o${n}`, label: `${n}`.padEnd(200, 'あ') }));
  const p = { options: long, maxSelected: 3, defaultSelectedOptionIds: long.map(o => o.id), detailsMarkdown: 'い'.repeat(9000) };
  assert.ok(help(p).length <= 4000); assert.ok(help(p).includes(tail)); assert.match(help(p), /数が合わないと届きません/);
});

test('答えを渡す口の無い会社では、選んで返す確認もお知らせにする', async () => {
  relay = h.make({ decisionsFor: async () => null });
  h.interactions.push(box());
  await relay.syncCompany(CO);
  assert.equal(cardOf('cb1').kind, 'notice');
});

test('理由必須のチェックリストを断ると、否認の履歴だけ残し記述は転記しない',async()=>{
  h.interactions.push(box({}, {rejectRequiresReason:true}));
  await relay.syncCompany(CO);
  assert.deepEqual(await answer('cb1', [], 'この理由は保存しない'),{ok:true});
  assert.deepEqual(srv.s.history.map(row=>row.decision),['断る']);
  assert.ok(!JSON.stringify(srv.s.history).includes('この理由は保存しない'));
});
