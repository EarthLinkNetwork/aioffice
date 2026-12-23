// mobile plugin の「通知の報告を受信箱のお知らせにする」（plugins/mobile/src/relay.mjs の onReportComment・checkReports・reportItems・digestItem）。
// 範囲 docs/review/2026-11-28-alert-report-inbox-scope.md の「保証すること」の試験。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createChat } from '../plugins/mobile/src/chat.mjs';
import { createRelay, cardKeyOf, kindOfCardKey, companyOfCardKey, parseReport, reportPush, reportItems, digestItem, reportKeyHash, REPORT_CHECKS_MAX } from '../plugins/mobile/src/relay.mjs';

const CO = 'co1';
const MIN = 60 * 1000; const DAY = 24 * 60 * MIN;
const NS = 'mobile';

// ---- 本体の代わり（SDK の ctx の要る所だけ）と通知 API の代わり ----
function fakeCtx() {
  const state = new Map();
  const k = x => `${x.scopeKind}|${x.scopeId}|${x.namespace}|${x.stateKey}`;
  const h = { issues: [], comments: {}, reads: { comments: [], get: [] }, getThrows: new Set(), gate: null };
  const ctx = {
    state: { get: async x => structuredClone(state.get(k(x))), set: async (x, v) => { if (v == null) throw new Error('state value must not be null'); state.set(k(x), structuredClone(v)); } },
    logger: { warn: () => {}, info: () => {} },
    access: { members: { list: async () => [{ principalType: 'user', principalId: 'u1', status: 'active', membershipRole: 'owner' }] } },
    companies: { get: async () => ({ id: CO, name: '見本の会社' }) },
    // 回の途中で止める（h.gate が立っている間は担当の一覧の読みで待つ）
    agents: { list: async () => { if (h.gate) await h.gate; return []; } },
    approvals: { list: async () => [] },
    issues: {
      list: async ({ status }) => h.issues.filter(i => i.status === status),
      get: async id => { h.reads.get.push(id); if (h.getThrows.has(id)) throw new Error('down'); return h.issues.find(i => i.id === id) || null; },
      listInteractions: async () => [],
      listComments: async id => { h.reads.comments.push(id); return h.comments[id] || []; },
    },
  };
  const put = (key, v) => state.set(`company|${CO}|${NS}|${key}`, structuredClone(v));
  const get = key => structuredClone(state.get(`company|${CO}|${NS}|${key}`));
  return { ctx, h, put, get };
}
// 本物の通知 API と同じく、id の頭が approval・interaction・decision でなければ断る（ELN Platform の notify の parseMobileCardId）
function fakeNotify() {
  const n = { cards: new Map(), puts: [], deletes: [] };
  const refuse = cid => { if (!/^(approval|interaction|decision):.+/.test(cid)) { const e = new Error('invalid-card-id'); e.status = 400; throw e; } };
  n.client = {
    putCard: async ({ bindingId, cardId, version, push, card }) => { refuse(cardId); n.cards.set(`${bindingId}|${cardId}`, card); n.puts.push({ bid: bindingId, cid: cardId, push, version }); },
    deleteCard: async ({ bindingId, cardId }) => { n.cards.delete(`${bindingId}|${cardId}`); n.deletes.push({ bid: bindingId, cid: cardId }); },
    revokeBinding: async () => {},
  };
  return n;
}

let ctx, h, put, get, notify, relay, clock, seq;
beforeEach(() => {
  ({ ctx, h, put, get } = fakeCtx());
  notify = fakeNotify();
  clock = Date.parse('2026-11-27T15:00:00Z'); // 日本時間 11/28 0:00（朝のまとめの前）
  seq = 0;
  relay = createRelay({ ctx, notifyFor: async () => notify.client, now: () => clock });
  put('bindings', { b1: { userId: 'u1', status: 'active', createdAt: '2026-11-01T00:00:00Z' } });
});

const body = ({ came = 'CI の失敗の通知', did = '切り分けて直しを頼んだ', result = '次の CI は通った', state = '直った', key = 'slack:C0TEST/repo-a/ci-fail' } = {}) =>
  ['## 通知の報告', `来た物: ${came}`, `した事: ${did}`, `結果: ${result}`, `今の状態: ${state}`, `まとまりの鍵: ${key}`].join('\n');
// 課題にコメントを足して、その出来事を返す（payload は本体の activity-log と同じ形: commentId・bodySnippet は頭 120 字）
function comment(issueId, text, { author = 'agent', at = clock } = {}) {
  if (!h.issues.some(i => i.id === issueId)) h.issues.push({ id: issueId, status: 'blocked' });
  const c = { id: `c${++seq}`, body: text, createdAt: new Date(at).toISOString(), authorType: author, ...(author === 'agent' ? { authorAgentId: 'g1' } : { authorUserId: 'u1' }) };
  (h.comments[issueId] ||= []).unshift(c); // 本体の listComments は新しい順
  return { eventType: 'issue.comment.created', companyId: CO, entityId: issueId, entityType: 'issue', payload: { commentId: c.id, bodySnippet: text.slice(0, 120) } };
}
const rkey = key => cardKeyOf('report', CO, reportKeyHash(key));
const K1 = 'slack:C0TEST/repo-a/ci-fail';
const reportPuts = () => notify.puts.filter(p => kindOfCardKey(p.cid) === 'report');
const pushes = cid => notify.puts.filter(p => p.cid === cid && p.push).length;

// 通知 API は返事を保存した時と push 付きのカードだけを鳴らす。実際の会話・受信箱の同期を組み合わせる。
function withChat({ fail = false, foreign = false } = {}) {
  const replies = [];
  const deps = { ctx, notifyFor: async () => notify.client, now: () => clock };
  notify.client.postReply = async (bid, thread, data) => {
    if (fail) throw new Error('offline');
    replies.push([bid, data.commentId]);
  };
  const chat = createChat(deps);
  relay = createRelay({ ...deps, ensureReply: chat.ensureReply, decisionsFor: async () => ({ listOpen: async () => [] }), judgeCards: false });
  if (!foreign) put('chatIssues', { i1: { brief: true, briefUser: 'u1', threads: [{ bindingId: 'b1', threadId: 't', replied: [] }] } });
  h.issues.push({ id: 'i1', title: '打合せ', assigneeAgentId: 'g1', status: 'blocked', updatedAt: new Date(clock).toISOString() });
  return { chat, replies };
}

for (const order of ['秘書が先', '受信箱が先', '並行']) test(order + 'でも同じ発言は1回、両方に残し、別の宛先では受信箱を鳴らす', async () => {
  const { chat, replies } = withChat();
  put('bindings', { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u1', status: 'active' } });
  const event = comment('i1', body({ state: '止まったまま' }));
  await relay.onReportComment(event);
  if (order === '秘書が先') await chat.onCommentCreated(event);
  if (order === '並行') await Promise.all([relay.syncCompany(CO), chat.onCommentCreated(event)]);
  await relay.syncCompany(CO);
  await chat.onCommentCreated(event);
  await relay.syncCompany(CO);
  assert.deepEqual(replies, [['b1', 'c1']]);
  assert.deepEqual(reportPuts().map(c => [c.bid, c.push]), [['b1', false], ['b2', true]]);
});

test('同じ発言の件カードには判断操作を残す。後の新しい返事は別に鳴らす', async () => {
  const { chat, replies } = withChat();
  put('decisionKeys', { u1: { key: 'test' } });
  await relay.syncCompany(CO);
  h.issues[0].status = 'in_review';
  const event = comment('i1', '## 概要\n明日の打合せです。\n\n## 決めてほしい事\n何時にしますか。\n\n## 私なら\nお昼です。\n\n## なぜなら\n全員空いています。');
  await relay.syncCompany(CO);
  await chat.onCommentCreated(event);
  const cards = notify.puts.filter(c => kindOfCardKey(c.cid) === 'case');
  assert.equal(cards.length, 1);
  assert.ok(notify.cards.get('b1|' + cards[0].cid).actions.length);
  assert.equal(cards[0].push, false);
  await chat.onCommentCreated(comment('i1', '締切が明日に変わりました。'));
  assert.deepEqual(replies, [['b1', 'c1'], ['b1', 'c2']]);
});

for (const opts of [{ foreign: true }, { fail: true }, { different: true }]) test('別会社・送信失敗・別発言は消音しない ' + JSON.stringify(opts), async () => {
  const { chat, replies } = withChat(opts);
  if (opts.foreign) await ctx.state.set({ scopeKind: 'company', scopeId: 'other', namespace: NS, stateKey: 'chatIssues' }, { i1: { bindingId: 'b1', threadId: 't', replied: ['c1'] } });
  if (opts.different) await chat.onCommentCreated(comment('i1', '別の予定'));
  const event = comment('i1', body({ state: '止まったまま' }));
  if (opts.different) h.comments.i1[0].authorAgentId = 'other';
  await relay.onReportComment(event);
  await relay.syncCompany(CO);
  assert.deepEqual(reportPuts().map(c => c.push), [true]);
  assert.equal(replies.length, opts.different ? 1 : 0);
});

test('頭の違うコメントでは読まない', async () => {
  const r = await relay.onReportComment(comment('i1', 'ふつうのコメント\n## 通知の報告'));
  assert.deepEqual(r, { ignored: true });
  assert.deepEqual(h.reads.comments, [], 'ほかのコメントの出来事では本体を読まない');
  await relay.onReportComment(comment('i1', body()));
  assert.deepEqual(h.reads.comments, ['i1'], '頭が「## 通知の報告」の物だけ、その課題のコメントを 1 回読む');
  // 課題の一覧は読まない（回でも出来事でも、報告のために一覧を読まない）
  let listed = 0; const list = ctx.issues.list; ctx.issues.list = async q => { listed++; return list(q); };
  await relay.syncCompany(CO);
  assert.ok(listed <= 5, '一覧を読むのは判断カードの決まった 5 つの状態だけ');
  assert.ok(notify.cards.has(`b1|${rkey(K1)}`));
});

test('人の書いた同じ形のコメントは取らない', async () => {
  assert.equal(parseReport({ id: 'x', authorType: 'user', body: body(), createdAt: '2026-11-28T00:00:00Z' }), null);
  assert.equal(parseReport({ id: 'x', authorType: 'agent', body: body({ state: 'たぶん直った' }), createdAt: '2026-11-28T00:00:00Z' }), null, '状態は 4 語だけ');
  assert.equal(parseReport({ id: 'x', authorType: 'agent', body: body({ did: 'あ'.repeat(301) }), createdAt: '2026-11-28T00:00:00Z' }), null, '各行 300 字まで');
  assert.equal(parseReport({ id: 'x', authorType: 'agent', body: `${body()}\n余計な行`, createdAt: '2026-11-28T00:00:00Z' }), null, '6 行の形だけ');
  assert.equal(parseReport({ id: 'x', authorType: 'agent', body: body().replace('結果: ', '結論: '), createdAt: '2026-11-28T00:00:00Z' }), null);
  assert.equal(parseReport({ id: 'x', authorType: 'agent', body: `${body()}\n\n`, createdAt: '2026-11-28T00:00:00Z' }).state, '直った', '終わりの空行は許す');
  const r = await relay.onReportComment(comment('i1', body({ state: '止まったまま' }), { author: 'user' }));
  assert.deepEqual(r, { ignored: true });
  await relay.syncCompany(CO);
  assert.equal(reportPuts().length, 0, '人の書いたコメントは受信箱に出さない');
});

test('id の頭は approval・interaction・decision', async () => {
  const key = rkey(K1);
  assert.match(key, /^interaction:co1:report\.[0-9a-f]{24}$/);
  assert.equal(kindOfCardKey(key), 'report');
  assert.equal(companyOfCardKey(key), CO);
  const dk = cardKeyOf('report-digest', CO, '2026-11-28');
  assert.equal(dk, 'interaction:co1:report-digest.2026-11-28');
  assert.equal(kindOfCardKey(dk), 'report-digest');
  // 通知 API の代わりは頭の違う id を断る。実際の回で送った id が全部受け付けられる
  await relay.onReportComment(comment('i1', body({ state: '止まったまま' })));
  await relay.syncCompany(CO);
  assert.deepEqual(reportPuts().map(p => p.cid), [key]);
  const card = notify.cards.get(`b1|${key}`);
  // 元の課題へはアプリの中の行き先（originIssueId）。origin はアプリとの約束で出どころの語（報告は report）
  assert.equal(card.originIssueId, 'i1', '元の課題へはアプリの中の行き先'); assert.equal(card.origin, 'report');
  assert.doesNotMatch(JSON.stringify(card), /https?:\/\//, 'https の href は作らない');
  assert.deepEqual(card.actions, [], '押す操作は無い');
});

test('同じ鍵は 1 つ', async () => {
  await relay.onReportComment(comment('i1', body({ state: '止まったまま', result: '1 回目' })));
  clock += MIN;
  // 同じまとまりの鍵の報告が別の課題・同じ課題に続いても、受信箱は 1 つで新しい方が置き換える
  await relay.onReportComment(comment('i2', body({ state: '止まったまま', result: '2 回目' })));
  clock += MIN;
  await relay.onReportComment(comment('i2', body({ state: '直らない', result: '3 回目' })));
  await relay.syncCompany(CO);
  const keys = [...notify.cards.keys()].filter(x => kindOfCardKey(x.split('|')[1]) === 'report');
  assert.deepEqual(keys, [`b1|${rkey(K1)}`]);
  const card = notify.cards.get(`b1|${rkey(K1)}`);
  assert.equal(card.summary.endsWith('結果: 3 回目'), true);
  assert.equal(card.originIssueId, 'i2');
  // 別の鍵は別の card
  await relay.onReportComment(comment('i3', body({ key: 'slack:C0TEST/repo-b/deploy-fail', state: '直った' })));
  await relay.syncCompany(CO);
  assert.equal([...notify.cards.keys()].filter(x => kindOfCardKey(x.split('|')[1]) === 'report').length, 2);
});

test('古い報告で置き換えない', async () => {
  const old = comment('i1', body({ state: '止まったまま', result: '古い' }), { at: clock - 10 * MIN });
  const neu = comment('i1', body({ state: '直った', result: '新しい' }), { at: clock });
  await relay.onReportComment(neu);
  const r = await relay.onReportComment(old); // 古い報告の出来事が後から来る
  assert.equal(r.stale, true);
  assert.equal(get('reportLatest')[K1].result, '新しい');
  assert.equal(get('reportState')[K1].state, '直った', '古い報告は「前に見た状態」にも入れない');
  await relay.syncCompany(CO);
  assert.equal(pushes(rkey(K1)), 0, '古い「止まったまま」で鳴らさない');
  // 同じコメントの出来事が 2 回来ても何もしない
  assert.equal((await relay.onReportComment(neu)).stale, true);
});

test('止まったまま → 止まったまま は 1 回', async () => {
  await relay.onReportComment(comment('i1', body({ state: '止まったまま', result: 'a' })));
  await relay.syncCompany(CO);
  assert.equal(pushes(rkey(K1)), 1);
  clock += MIN;
  await relay.onReportComment(comment('i1', body({ state: '止まったまま', result: 'b' })));
  await relay.syncCompany(CO);
  assert.equal(reportPuts().length, 2, '中身は送り直す');
  assert.equal(pushes(rkey(K1)), 1, '同じ状態の繰り返しでは鳴らない');
  // 「直った」は鳴らさない
  clock += MIN;
  await relay.onReportComment(comment('i1', body({ state: '直った' })));
  await relay.syncCompany(CO);
  assert.equal(pushes(rkey(K1)), 1);
  assert.equal(reportPush('直った', '直った'), false);
  assert.equal(reportPush(undefined, '直った'), false);
  assert.equal(reportPush('止まったまま', '判断が要る'), true);
});

test('止まったまま → 直った → 止まったまま は回の間でも 2 回', async () => {
  await relay.onReportComment(comment('i1', body({ state: '止まったまま' })));
  await relay.syncCompany(CO);
  assert.equal(pushes(rkey(K1)), 1);
  // 回と回の間に「直った → 止まったまま」と往復する（出来事ごとに見るので、再発を見落とさない）
  clock += MIN;
  await relay.onReportComment(comment('i1', body({ state: '直った' })));
  clock += MIN;
  await relay.onReportComment(comment('i1', body({ state: '止まったまま', result: '再発' })));
  await relay.syncCompany(CO);
  assert.equal(pushes(rkey(K1)), 2);
  // 鳴らした後の回では鳴らさない（待つ印を下ろした）
  await relay.syncCompany(CO);
  assert.equal(pushes(rkey(K1)), 2);
  assert.equal(get('reportState')[K1].pending, false);
  // 鳴らす前に「直った」が来たら鳴らさない
  clock += MIN;
  await relay.onReportComment(comment('i1', body({ state: '直った' })));
  clock += MIN;
  await relay.onReportComment(comment('i1', body({ state: '判断が要る' })));
  clock += MIN;
  await relay.onReportComment(comment('i1', body({ state: '直った', result: '戻った' })));
  await relay.syncCompany(CO);
  assert.equal(pushes(rkey(K1)), 2);
});

test('回の途中に来た報告が消えない', async () => {
  let open; h.gate = new Promise(r => { open = r; });
  const sync = relay.syncCompany(CO); // 回が担当の一覧の読みで止まっている
  await new Promise(r => setImmediate(r));
  const ev = relay.onReportComment(comment('i1', body({ state: '止まったまま' })));
  await new Promise(r => setImmediate(r));
  assert.deepEqual(h.reads.comments, [], '出来事の処理は回が終わるのを待つ（同じ会社の鍵）');
  open(); h.gate = null;
  await sync; await ev;
  assert.equal(get('reportLatest')[K1].state, '止まったまま', '回が state を上書きして消さない');
  assert.equal(get('reportState')[K1].pending, true);
  await relay.syncCompany(CO);
  assert.equal(pushes(rkey(K1)), 1, '次の回で card を出して鳴らす');
});

test('回ごとの読みは 10 まで', async () => {
  for (let i = 0; i < 15; i++) { await relay.onReportComment(comment(`i${i}`, body({ key: `slack:C0TEST/repo-${i}/ci-fail`, state: '止まったまま' }))); clock += 1000; }
  h.reads.get = [];
  await relay.syncCompany(CO);
  assert.equal(h.reads.get.length, REPORT_CHECKS_MAX);
  assert.deepEqual(h.reads.get, Array.from({ length: 10 }, (_, i) => `i${i}`), '前に確かめた時刻の古い順');
  h.reads.get = [];
  clock += MIN;
  await relay.syncCompany(CO);
  assert.equal(h.reads.get.length, 10);
  assert.deepEqual(h.reads.get.slice(0, 5), ['i10', 'i11', 'i12', 'i13', 'i14'], '次の回は残りから');
  // 課題が消えた物は消えたと確かめてから消す。読めなかった課題は消さない
  h.issues = h.issues.filter(i => i.id !== 'i5');
  h.getThrows.add('i6');
  for (let n = 0; n < 4; n++) { clock += MIN; await relay.syncCompany(CO); }
  const latest = get('reportLatest');
  assert.equal(latest['slack:C0TEST/repo-5/ci-fail'], undefined);
  assert.ok(latest['slack:C0TEST/repo-6/ci-fail'], '読めなかった回は消さない');
  assert.ok(!notify.cards.has(`b1|${rkey('slack:C0TEST/repo-5/ci-fail')}`), '消えた課題の card は 2 回見えない後に消える');
  assert.ok(notify.cards.has(`b1|${rkey('slack:C0TEST/repo-6/ci-fail')}`));
});

test('直った は 7 日で消える', async () => {
  await relay.onReportComment(comment('i1', body({ state: '直った' })));
  await relay.syncCompany(CO);
  assert.ok(notify.cards.has(`b1|${rkey(K1)}`));
  assert.equal(pushes(rkey(K1)), 0, '直ったは鳴らさない');
  clock += 7 * DAY - MIN;
  await relay.syncCompany(CO);
  assert.ok(notify.cards.has(`b1|${rkey(K1)}`), '7 日の内は残る');
  clock += 2 * MIN;
  await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.ok(!notify.cards.has(`b1|${rkey(K1)}`));
  assert.equal(get('reportLatest')[K1], undefined);
  // 純関数でも同じ
  const t = Date.parse('2026-11-01T00:00:00Z');
  const latest = { a: { state: '直った', createdAt: new Date(t).toISOString(), seenAt: t }, b: { state: '止まったまま', createdAt: new Date(t).toISOString(), seenAt: t } };
  assert.deepEqual(Object.keys(reportItems({ latest, nowMs: t + 8 * DAY }).latest), ['b']);
});

test('止まったまま は残る（課題が開いている間）・課題が done になったら受信箱から外す（0.17.0・覚えは残す）', async () => {
  await relay.onReportComment(comment('i1', body({ state: '止まったまま' })));
  await relay.syncCompany(CO);
  clock += 60 * DAY;
  await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.ok(notify.cards.has(`b1|${rkey(K1)}`), '期限なしで受信箱に残る');
  assert.ok(get('reportLatest')[K1]);
  // 12-10 の AKHL-lbB: 課題が done になっても「止まったまま」が残り、押せないお知らせが出続けた
  h.issues.find(i => i.id === 'i1').status = 'done';
  await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.ok(!notify.cards.has(`b1|${rkey(K1)}`), '閉じた課題の止まったままは外す');
  assert.ok(get('reportLatest')[K1], '覚えは残す（課題が開き直されたら出る）');
  // 鍵の数の上限 200 を超えた時は、最後に見た時刻の古い物から消す
  const latest = {};
  for (let i = 0; i < 205; i++) latest[`k${i}`] = { state: '止まったまま', createdAt: '2026-11-01T00:00:00Z', seenAt: i };
  const kept = Object.keys(reportItems({ latest, nowMs: Date.parse('2026-11-02T00:00:00Z') }).latest);
  assert.equal(kept.length, 200);
  assert.ok(!kept.includes('k0') && !kept.includes('k4') && kept.includes('k5'));
});

test('朝のまとめは日に 1 回', async () => {
  const DK = day => cardKeyOf('report-digest', CO, day);
  await relay.onReportComment(comment('i1', body({ state: '直った' })));
  await relay.onReportComment(comment('i2', body({ key: 'slack:C0TEST/repo-b/monitor', state: '直った' })));
  await relay.onReportComment(comment('i3', body({ key: 'slack:C0TEST/repo-c/monitor', state: '止まったまま' })));
  clock = Date.parse('2026-11-27T23:00:00Z'); // 日本時間 8:00（まだ作らない）
  await relay.syncCompany(CO);
  assert.equal(notify.puts.filter(p => kindOfCardKey(p.cid) === 'report-digest').length, 0);
  clock = Date.parse('2026-11-27T23:31:00Z'); // 日本時間 8:31
  await relay.syncCompany(CO);
  const d = notify.puts.filter(p => kindOfCardKey(p.cid) === 'report-digest');
  assert.deepEqual(d.map(p => [p.cid, p.push]), [[DK('2026-11-28'), true]]);
  assert.match(notify.cards.get(`b1|${DK('2026-11-28')}`).title, /直った報告 2 件/);
  clock += 3 * 60 * MIN;
  await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.equal(notify.puts.filter(p => kindOfCardKey(p.cid) === 'report-digest' && p.push).length, 1, '同じ日は鳴らし直さない');
  assert.ok(notify.cards.has(`b1|${DK('2026-11-28')}`), 'その日のうちは残る');
  // 次の日: 前のまとめから後に「直った」が無ければ出さない（前の日のまとめは 2 回で消える）
  clock = Date.parse('2026-11-28T23:31:00Z');
  await relay.syncCompany(CO); await relay.syncCompany(CO);
  assert.equal(notify.puts.filter(p => p.cid === DK('2026-11-29')).length, 0, '0 なら出さない');
  assert.ok(!notify.cards.has(`b1|${DK('2026-11-28')}`));
  // 純関数: 8:30 の前は作らない・同じ日の 2 回目は鳴らさない
  const s = { a: { fixedAt: 10 }, b: { fixedAt: 5 }, c: {} };
  const t830 = Date.parse('2026-11-27T23:30:00Z');
  assert.equal(digestItem({ state: s, digest: {}, nowMs: t830 - MIN }).item, null);
  const first = digestItem({ state: s, digest: { lastAt: 6 }, nowMs: t830 });
  assert.deepEqual([first.item.push, first.digest.count], [true, 1]);
  const again = digestItem({ state: s, digest: first.digest, nowMs: t830 + 60 * MIN });
  assert.equal(again.item.push, false);
});

test('朝のまとめの送りが失敗した回は、次の回に鳴らし直す', async () => {
  const DK = day => cardKeyOf('report-digest', CO, day);
  await relay.onReportComment(comment('i1', body({ state: '直った' })));
  clock = Date.parse('2026-11-27T23:31:00Z'); // 日本時間 8:31
  const orig = notify.client.putCard;
  notify.client.putCard = async a => { if (kindOfCardKey(a.cardId) === 'report-digest') { const e = new Error('boom'); e.status = 503; throw e; } return orig(a); };
  await relay.syncCompany(CO);
  assert.equal(notify.puts.filter(p => p.cid === DK('2026-11-28')).length, 0);
  notify.client.putCard = orig;
  clock += 2 * MIN;
  await relay.syncCompany(CO);
  assert.deepEqual(notify.puts.filter(p => p.cid === DK('2026-11-28')).map(p => p.push), [true], '失敗の後の回で 1 回鳴る');
});
