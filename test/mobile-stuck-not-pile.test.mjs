// 担当に戻せない問いを溜めない（mobile 0.16.0・範囲 docs/review/2026-12-07-stuck-not-pile-scope.md）。
// 1 差し戻しの起こし（担当の付け直し・起こせない時の「直してほしい」カード）・3 置き換え済みの承認・4 一覧の作り直し・5 出どころで答える外の問い・6 担当の状態に出ない止まり
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRelay, cardKeyOf, stuckDigestPlan, fixIdOf } from '../plugins/mobile/src/relay.mjs';
import { RETURN_HEAD } from '../plugins/mobile/src/judge-stage.mjs';
import { watchRowsOf, watchVisible, watchStoppedCard, WATCH_FRESH_MS, WATCH_STALE_KEY } from '../plugins/mobile/src/stopped.mjs';
import { oqCardId } from '../plugins/mobile/src/outside-questions.mjs';

const CO = 'co1';
const MIN = 60_000, HOUR = 60 * MIN;
const PREMISE = '取引先から 12 月 3 日に届いた依頼です。元の文面と、こちらで確かめた在庫の数・発送の締め切りを下に書きました。';
const BAD = [{ id: 'go', label: '私なら: 進める' }, { id: 'stop', label: 'やめる' }];

let h, ctx, relay, clock, cards, puts, sources;
function setup() {
  const state = new Map();
  const k = x => `${x.scopeKind}|${x.scopeId}|${x.namespace}|${x.stateKey}`;
  h = { approvals: [], interactions: [], issues: [], comments: {}, written: [], wakes: [], updates: [], logs: [], agents: [{ id: 'g1', name: '事務担当' }, { id: 'sec', name: '秘書' }], wakeThrows: null };
  ctx = {
    state: { get: async x => structuredClone(state.get(k(x))), set: async (x, v) => { if (v == null) throw new Error('state value must not be null'); state.set(k(x), structuredClone(v)); } },
    logger: { warn: (m, meta) => h.logs.push(JSON.stringify([m, meta])), info: () => {} },
    access: { members: { list: async () => [{ principalType: 'user', principalId: 'u1', status: 'active', membershipRole: 'owner' }] } },
    companies: { get: async () => ({ id: CO, name: '見本の会社' }) },
    agents: { list: async () => h.agents },
    approvals: { list: async ({ status = 'pending' } = {}) => h.approvals.filter(a => a.status === status), get: async id => h.approvals.find(a => a.id === id) || null },
    issues: {
      list: async ({ status }) => h.issues.filter(i => i.status === status),
      get: async id => h.issues.find(i => i.id === id || i.identifier === id) || null,
      listInteractions: async issueId => h.interactions.filter(i => i.issueId === issueId),
      listComments: async issueId => h.comments[issueId] || [],
      createComment: async (issueId, body) => { h.written.push({ issueId, body }); return { id: `w${h.written.length}` }; },
      update: async (issueId, patch) => { h.updates.push({ issueId, ...patch }); const is = h.issues.find(i => i.id === issueId); if (is) Object.assign(is, patch); return is; },
      requestWakeup: async (issueId, _co, opts) => {
        const is = h.issues.find(i => i.id === issueId);
        // 本体（plugin-host-services の requestWakeup）と同じく、担当の AI が居ない課題・断る理由がある時は throw する
        if (!is?.assigneeAgentId) throw new Error('Issue has no assigned agent to wake');
        if (h.wakeThrows) throw new Error(h.wakeThrows);
        h.wakes.push({ issueId, ...opts });
        // 課題に走っている回がある時、本体は起こしを後回し（deferred）にし、{ queued: false, runId: null } を返す
        return h.wakeDeferred ? { queued: false, runId: null } : { queued: true, runId: `r${h.wakes.length}` };
      },
    },
  };
  cards = new Map(); puts = []; sources = {};
  const notify = {
    putCard: async ({ cardId, push, card }) => { cards.set(cardId, card); puts.push({ cardId, push }); },
    deleteCard: async ({ cardId }) => { cards.delete(cardId); },
    revokeBinding: async () => {},
    listActions: async () => [],
  };
  clock = Date.parse('2026-12-04T00:00:00Z');
  relay = createRelay({
    ctx, notifyFor: async () => notify, now: () => clock,
    decisionsFor: async () => ({ listOpen: async () => [] }),
    outsideFor: async () => (Object.keys(sources).length ? { sources } : null),
    talkFor: async () => 'sec',
  });
  const set = (key, v) => ctx.state.set({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: key }, v);
  return Promise.all([
    set('bindings', { b1: { status: 'active', userId: 'u1' } }),
    set('decisionKeys', { u1: { key: 'key-u1', expiresAt: '2027-12-01T00:00:00Z', grantedAt: '2026-11-01T00:00:00Z' } }),
  ]);
}
beforeEach(() => setup());
const sync = async (advance = 0) => { clock += advance; return relay.syncCompany(CO); };
const issue = (id, extra = {}) => ({ id, identifier: `T-${id}`, title: `課題 ${id}`, status: 'in_progress', assigneeAgentId: 'g1', description: PREMISE, updatedAt: '2026-12-03T00:00:00Z', ...extra });
const question = (id, issueId, prompt, options, extra = {}) => ({ id, issueId, kind: 'ask_user_questions', status: 'pending', createdByAgentId: 'g1', payload: { questions: [{ id: 'q1', prompt, selectionMode: 'single', options }] }, createdAt: '2026-12-03T00:00:00Z', ...extra });
const ASK = '心当たりは「ある／ない／不明」のどれですか。';
const returnsOn = issueId => h.written.filter(w => w.issueId === issueId && w.body.startsWith(RETURN_HEAD));
const fixKey = rootId => cardKeyOf('fix', CO, `${fixIdOf(rootId)}.u1`);
const digestCards = () => [...cards.keys()].filter(k => k.includes(':stuck-digest.'));

test('1: 課題の担当が人（AI が居ない）の問いは、問いを作った担当を課題に付け直してから差し戻し、課題の id つきで起こす', async () => {
  h.issues.push(issue('is1', { assigneeAgentId: null, assigneeUserId: 'u1' }));
  h.interactions.push(question('q1', 'is1', ASK, BAD));
  await sync();
  assert.deepEqual(h.updates.filter(u => 'assigneeAgentId' in u), [{ issueId: 'is1', assigneeAgentId: 'g1', assigneeUserId: null }], '作った担当を付け、人の担当を外す');
  assert.equal(returnsOn('is1').length, 1);
  assert.deepEqual(h.wakes.map(w => w.issueId), ['is1']);
  assert.equal(cards.has(fixKey('issue:is1')), false, '届いた元には「直してほしい」カードを出さない');
  assert.equal((await relay.judgeStatus(CO)).returned, 1);
});

test('1: 定期実行の回で、作った担当もコメントした担当も居ない時は、同じ定期実行の開いた回の担当を付ける', async () => {
  h.agents = [{ id: 'g1', name: '事務担当', status: 'terminated' }, { id: 'rt', name: '定期の担当' }];
  h.issues.push(issue('run1', { assigneeAgentId: null, originKind: 'routine_execution', originId: 'R1', createdAt: '2026-12-03T00:00:00Z' }));
  h.issues.push(issue('run0', { assigneeAgentId: 'rt', originKind: 'routine_execution', originId: 'R1', status: 'blocked', createdAt: '2026-12-02T00:00:00Z' }));
  h.interactions.push(question('q1', 'run1', ASK, BAD));
  relay = createRelay({ ctx, notifyFor: async () => ({ putCard: async ({ cardId, card }) => cards.set(cardId, card), deleteCard: async () => {}, revokeBinding: async () => {}, listActions: async () => [] }), now: () => clock, decisionsFor: async () => ({ listOpen: async () => [] }) });
  await sync();
  assert.deepEqual(h.updates.filter(u => 'assigneeAgentId' in u), [{ issueId: 'run1', assigneeAgentId: 'rt', assigneeUserId: null }]);
  assert.deepEqual(h.wakes.map(w => w.issueId), ['run1']);
});

test('1: 付け直せる担当が居ない（作った担当も秘書も辞めている）時はコメントを書かず、送ったに数えず、持ち主に「直してほしい」カードを鳴らして出す（一覧には載せない）', async () => {
  h.agents = [{ id: 'g1', name: '事務担当', status: 'terminated' }, { id: 'sec', name: '秘書', status: 'terminated' }];
  h.issues.push(issue('is1', { assigneeAgentId: null, assigneeUserId: 'u1' }));
  h.interactions.push(question('q1', 'is1', ASK, BAD));
  await sync(); // 最初の回は今ある物を入れるだけ（鳴らさない）
  await sync(MIN);
  assert.equal(returnsOn('is1').length, 0, 'コメントを書かない');
  assert.equal(h.wakes.length, 0);
  const c = cards.get(fixKey('issue:is1'));
  assert.ok(c, '「直してほしい」カードが受信箱に出る');
  assert.match(c.title, /^直してほしい: T-is1/);
  assert.match(c.sections[0].text, /担当の AI が居らず/);
  assert.equal(c.origin, 'report');
  assert.equal(cards.has(cardKeyOf('interaction', CO, 'q1')), false, '元の問いは出さない');
  const st = await relay.judgeStatus(CO);
  assert.deepEqual([st.unreachable, st.stuck, st.returned], [1, 0, 0]);
  // 24 時間たっても一覧に沈まない
  await sync(25 * HOUR); await sync(MIN);
  assert.deepEqual(digestCards(), [], '1 日 1 回の一覧には載らない');
  assert.ok(cards.has(fixKey('issue:is1')));
  // 持ち主が担当を付けた → 次の回（30 分の後）に送り直して届き、カードが消える
  h.agents = [{ id: 'g2', name: '新しい担当' }];
  h.issues[0].assigneeAgentId = 'g2'; h.issues[0].assigneeUserId = null;
  await sync(31 * MIN); await sync(MIN); await sync(MIN);
  assert.equal(returnsOn('is1').length, 1, '担当が付いたら送り直す');
  assert.deepEqual(h.wakes.map(w => w.issueId), ['is1']);
  assert.equal(cards.has(fixKey('issue:is1')), false, '届いたらカードが消える');
});

test('1: 起こしが断られた（blocker・予算の止まりなど）時も送ったに数えず「直してほしい」カードにする。やり直しは 30 分おきに 3 回までで、課題が変わるまで止める', async () => {
  h.issues.push(issue('is1'));
  h.interactions.push(question('q1', 'is1', ASK, BAD));
  h.wakeThrows = 'Issue is blocked by unresolved blockers';
  await sync();
  for (let i = 0; i < 12; i++) await sync(31 * MIN);
  assert.equal(returnsOn('is1').length, 3, '起こせない間のやり直しは 3 回まで（際限なくコメントしない）');
  const c = cards.get(fixKey('issue:is1'));
  assert.ok(c);
  assert.match(c.sections[0].text, /本体の返事: Issue is blocked by unresolved blockers/);
  assert.match(c.sections.at(-1).text, /先に片付ける課題/);
  assert.equal((await relay.judgeStatus(CO)).returned, 0, '送ったに数えない');
  // 課題の状態が変わった（blocker が片付いて担当が動いた）→ やり直して届く
  h.wakeThrows = null; h.issues[0].status = 'in_review';
  await sync(31 * MIN); await sync(MIN); await sync(MIN);
  assert.equal(returnsOn('is1').length, 4);
  assert.equal(h.wakes.length, 1);
  assert.equal(cards.has(fixKey('issue:is1')), false);
});

test('1: 起こしが後回し（deferred・queued:false）になった差し戻しは届いたに数え、「直してほしい」カードも送り直しも出さない', async () => {
  h.issues.push(issue('is1'));
  h.interactions.push(question('q1', 'is1', ASK, BAD));
  h.wakeDeferred = true;
  await sync();
  for (let i = 0; i < 4; i++) await sync(31 * MIN);
  assert.equal(returnsOn('is1').length, 1, '30 分ごとに差し戻しを書き直さない');
  assert.equal(h.wakes.length, 1);
  assert.equal(cards.has(fixKey('issue:is1')), false);
  assert.equal((await relay.judgeStatus(CO)).returned, 1);
});

test('1: 件の差し戻しで起こしが断られた時は、件を未着手のまま置かず確認待ちに戻す', async () => {
  const body = '## 概要\n' + PREMISE + '\n\n## 決めてほしい事\n発送対応について、カードで「やった」「あとで」「やらない」を選んでください。\n\n## 私なら\n今日中に発送します。\n\n## なぜなら\n締め切りが明日だからです。';
  h.comments.c1 = [{ id: 'm1', authorAgentId: 'g1', authorType: 'agent', body, createdAt: '2026-12-03T00:00:00Z' }];
  h.issues.push(issue('c1', { status: 'in_review', title: 'メルカリの発送' }));
  h.wakeThrows = 'budget exceeded';
  await sync();
  assert.deepEqual(h.updates.map(u => u.status).filter(Boolean), ['todo', 'in_review'], '未着手に戻した後、起こせないので確認待ちに戻す');
  assert.equal(h.issues[0].status, 'in_review');
  await sync(MIN);
  assert.ok(cards.has(fixKey('issue:c1')), '件も「直してほしい」カードになる');
});

test('3: 同じ担当が出した新しい版が承認済みの承認・結び付く課題が閉じた承認は、一覧に回さず置き換え済みにする（Paperclip の承認は reject しない）', async () => {
  // 課題に結び付かない・外へ送る本文が無い承認（戻す先が無く、今までは一覧の行になった）
  h.approvals.push({ id: 'old', companyId: CO, type: 'request_board_approval', status: 'pending', payload: { title: '送信の承認（Zenn）', to: 'a@example.com' }, requestedByAgentId: 'g1', createdAt: '2026-12-03T00:00:00Z' });
  h.approvals.push({ id: 'new', companyId: CO, type: 'request_board_approval', status: 'approved', payload: { title: '送信の承認（Zenn）', to: 'a@example.com', body: '本文' }, requestedByAgentId: 'g1', createdAt: '2026-12-03T05:00:00Z' });
  // 本文の課題の番号の課題が done
  h.issues.push(issue('issue-done-5', { identifier: 'T-5', status: 'done' }), issue('issue-open-6', { identifier: 'T-6' }));
  h.approvals.push({ id: 'gone', companyId: CO, type: 'request_board_approval', status: 'pending', payload: { title: '発送の承認 T-5', to: 'b@example.com' }, requestedByAgentId: 'g9', createdAt: '2026-12-03T00:00:00Z' });
  // 比べる物の無い承認は印つきで受信箱へ（0.18.0・前は一覧へ）
  h.approvals.push({ id: 'keep', companyId: CO, type: 'request_board_approval', status: 'pending', payload: { title: '別の承認', to: 'c@example.com' }, requestedByAgentId: 'g9', createdAt: '2026-12-03T00:00:00Z' });
  const decided = []; ctx.approvals.decide = async (...a) => { decided.push(a); };
  await sync();
  const st = await relay.judgeStatus(CO);
  const by = Object.fromEntries(st.cards.map(c => [c.key, `${c.stage}:${c.why}`]));
  assert.equal(by['approval:co1:old'], 'superseded:superseded');
  assert.equal(by['approval:co1:gone'], 'superseded:closed');
  assert.equal(by['approval:co1:keep'], 'stuck:no-return-target');
  assert.equal(digestCards().length, 0, '一覧は作らない（0.18.0）');
  assert.equal(decided.length, 0, '承認は reject しない');
  for (const key of ['approval:co1:old', 'approval:co1:gone']) assert.equal(cards.has(key), false, '置き換え済みは出さない');
  assert.ok(cards.has('approval:co1:keep'), '比べる物の無い承認は印つきで受信箱に出る（0.18.0）');
});

test('3: 題の括弧（宛先）・相手が違う承認、本文の課題の番号が重なるだけの承認は、置き換え済みにしない', async () => {
  h.issues.push(issue('run', { identifier: 'T-9' }));
  const pend = (id, payload) => h.approvals.push({ id, companyId: CO, type: 'request_board_approval', status: 'pending', payload, requestedByAgentId: 'g1', createdAt: '2026-12-03T00:00:00Z' });
  const done = (id, payload) => h.approvals.push({ id, companyId: CO, type: 'request_board_approval', status: 'approved', payload, requestedByAgentId: 'g1', createdAt: '2026-12-03T05:00:00Z' });
  // 括弧の中（宛先）が違う
  pend('zenn', { title: '送信の承認（Zenn）', to: 'zenn@example.com' });
  done('amazon', { title: '送信の承認（Amazon）', to: 'amazon@example.com', body: '本文' });
  // 題は同じでも相手が違う
  pend('to-a', { title: '返信の承認', to: 'a@example.com' });
  done('to-b', { title: '返信の承認', to: 'b@example.com', body: '本文' });
  // 同じ定期実行の回の課題（T-9）を引く別の送信
  pend('mail-1', { title: '案内の送信 T-9', to: 'x@example.com' });
  done('mail-2', { title: '請求の送信 T-9', to: 'x@example.com', body: '本文' });
  await sync();
  const st = await relay.judgeStatus(CO);
  const by = Object.fromEntries(st.cards.map(c => [c.key, c.stage]));
  for (const id of ['zenn', 'to-a', 'mail-1']) {
    assert.ok(by[`approval:co1:${id}`], `${id} は判定に当たっている`);
    assert.notEqual(by[`approval:co1:${id}`], 'superseded', `${id} は置き換え済みではない`);
  }
  assert.equal(st.superseded || 0, 0);
});

test('4: 一覧の行は回ごとに今の止まりから作り直し、止まりでなくなった行はその回に落とす。鳴らすのは 8:30 の後の 1 日 1 回だけ', () => {
  const T = s => Date.parse(`2026-12-07T${s}:00+09:00`);
  const row = (key, since) => ({ key, title: key, lack: 'x', returns: 1, since, it: {} });
  const userOf = () => ['u1'];
  let p = stuckDigestPlan({ state: {}, stuck: [row('a', T('01:00')), row('b', T('02:00'))], nowMs: T('08:31'), userOf });
  assert.equal(p.fresh, true);
  assert.deepEqual(p.items.map(i => [i.user, i.push, i.card.sections.length]), [['u1', true, 2]]);
  const day1 = { ...p.state, pushed: { u1: true } };
  // 昼に a が片付いた: 行を落とした版を出す・鳴らさない
  p = stuckDigestPlan({ state: day1, stuck: [row('b', T('02:00'))], nowMs: T('12:00'), userOf });
  assert.equal(p.fresh, true);
  assert.deepEqual(p.items.map(i => [i.push, i.card.sections.length]), [[false, 1]]);
  assert.equal(p.state.at, day1.at, '止めてからの時間は一覧を作った時刻で数える（毎時版を変えない）');
  // 中身が同じ回は版を変えない
  const same = stuckDigestPlan({ state: p.state, stuck: [row('b', T('02:00'))], nowMs: T('13:00'), userOf });
  assert.equal(same.fresh, false);
  // 全部片付いた: カードは出さない
  const none = stuckDigestPlan({ state: p.state, stuck: [], nowMs: T('14:00'), userOf });
  assert.deepEqual(none.items, []);
  // 夜中（次の日の 8:30 の前）に増えた行は、前の日の一覧を直すだけで鳴らさない
  const night = stuckDigestPlan({ state: none.state, stuck: [row('c', T('20:00'))], nowMs: T('23:00') + 6 * HOUR, userOf });
  assert.deepEqual(night.items.map(i => [i.id, i.push]), [['2026-12-07.u1', false]]);
  // 判定の段が落ちた回（stuck が null）は作り直さない
  assert.equal(stuckDigestPlan({ state: night.state, stuck: null, nowMs: T('23:30') + 6 * HOUR, userOf }).fresh, false);
});

test('5: 出どころの画面で片付けると名乗った外の問い（answerable: false・atSource: true・承認待ちなど）は、確かめにも受信箱にも一覧にも入れず、数だけ状態の口に出す', async () => {
  sources = { 'acme.jobs': { members: ['u1'], label: '外の仕事' } };
  const item = { id: 'job-1', title: '着手の承認: 仕事 1', question: '着手を承認しますか。', answerable: false, atSource: true, link: 'https://example.com/jobs/1' };
  const snap = () => relay.outside.onSnapshot(CO, 'acme.jobs', { v: 1, returns: true, items: [item] });
  await snap(); await sync();
  clock += 25 * HOUR; await snap(); await sync(); await sync(MIN);
  assert.equal(cards.has(cardKeyOf('oq', CO, oqCardId('acme.jobs', 'job-1'))), false);
  assert.deepEqual(digestCards(), []);
  const st = await relay.judgeStatus(CO);
  assert.deepEqual([st.outside, st.outsideIds, st.stuck], [1, ['job-1'], 0]);
});

test('5: answerable: false だけの外の問い（止まりの知らせなど・atSource を名乗らない）は今までどおり確かめに通す（受信箱に知らせる道を消さない）', async () => {
  sources = { 'acme.jobs': { members: ['u1'], label: '外の仕事' } };
  const item = { id: 'job-2', title: 'アカウント a1 が止まった', question: '利用枠の上限に達した。', answerable: false, link: 'https://example.com/accounts/a1' };
  await relay.outside.onSnapshot(CO, 'acme.jobs', { v: 1, items: [item] });
  await sync();
  const st = await relay.judgeStatus(CO);
  assert.equal(st.outside, 0);
  assert.ok(st.cards.some(c => c.key === cardKeyOf('oq', CO, oqCardId('acme.jobs', 'job-2'))) || cards.has(cardKeyOf('oq', CO, oqCardId('acme.jobs', 'job-2'))), '確かめに通る（止めるか出す）');
});

test('6: 外の見張りが渡した止まりの行は、受信箱の止まりのお知らせになり、同じ止まりで鳴らし直さず、戻ったら消える。見張りが止まっても「戻った」にしない', async () => {
  const rows = [{ key: 'secretary-events', label: '秘書の気づき', gist: '会社の出来事を受け取っていません', since: '2026-12-04T19:10:00Z', tried: 'AI が読み直しました', fix: '設定の画面で読み直してください' }];
  const key = cardKeyOf('stopped', CO, 'watch');
  await sync();
  assert.deepEqual(await relay.setWatch(CO, { v: 2, rows }), { ok: false, reason: 'bad-body' }, '形が違えば受け取らない');
  assert.equal((await relay.setWatch(CO, { v: 1, at: new Date(clock).toISOString(), rows })).ok, true);
  await sync(MIN);
  const c = cards.get(key);
  assert.ok(c);
  assert.match(c.title, /^止まっています: 秘書の気づき/);
  assert.deepEqual(c.sections.map(s => s.label), ['秘書の気づき', 'AI が試した事', '直し方']);
  assert.deepEqual(puts.filter(p => p.cardId === key).map(p => p.push), [true], '鳴らす');
  await relay.setWatch(CO, { v: 1, at: new Date(clock).toISOString(), rows });
  await sync(5 * MIN);
  assert.equal(puts.filter(p => p.cardId === key && p.push).length, 1, '同じ止まりで鳴らし直さない');
  // 戻った（空の行）→ 消える
  await relay.setWatch(CO, { v: 1, at: new Date(clock).toISOString(), rows: [] });
  for (let i = 0; i < 3; i++) await sync(MIN);
  assert.equal(cards.has(key), false);
  // また止まった → 鳴らす
  await relay.setWatch(CO, { v: 1, at: new Date(clock).toISOString(), rows });
  await sync(MIN);
  assert.equal(puts.filter(p => p.cardId === key && p.push).length, 2);
  // 見張りが止まって同じ古い一覧のまま（1 時間より古い）→ 「戻った」にしない: 止まりの行に「見張りの知らせが届いていない」を足して出し続ける
  const stale = watchVisible({ at: clock, rows }, clock + WATCH_FRESH_MS + 1);
  assert.deepEqual(stale.map(r => r.key), ['secretary-events', WATCH_STALE_KEY]);
  assert.match(stale[1].gist, /見張りからの知らせが .* から届いていません/);
  // 最後の一覧が空（戻った）なら、古くても出さない
  assert.deepEqual(watchVisible({ at: clock, rows: [] }, clock + WATCH_FRESH_MS + 1), []);
  await sync(WATCH_FRESH_MS + MIN);
  const c2 = cards.get(key);
  assert.ok(c2, '見張りが止まってもお知らせは消えない');
  assert.ok(c2.sections.some(s => s.label === '止まりの見張り'));
});

test('6: 見張りの行の形を確かめる（key の形・名前の無い行を落とす・文の中のファイルの道を伏せる）', () => {
  assert.equal(watchRowsOf(null), null);
  assert.equal(watchRowsOf({ v: 1, rows: 'x' }), null);
  const out = watchRowsOf({ v: 1, rows: [{ key: 'bad key!', label: 'x' }, { key: 'k1', label: '' }, { key: 'k2', label: '止まり', gist: '/home/someone/x.log が無い', since: 'nope' }] });
  assert.equal(out.length, 1);
  assert.equal(out[0].since, null);
  assert.doesNotMatch(out[0].gist, /home/);
  assert.equal(watchStoppedCard({ rows: out }).actions.length, 0);
});

test('見張りの止まりのお知らせに day を付けると閉じられる形になる（2026-12-12 持ち主「クローズする選択肢がない」）', () => {
  const rows = [{ key: 'fix-ask.question.EAR-1', label: '直す依頼で問いを待っている EAR-1', gist: 'g', since: 1797000000000 }];
  assert.equal(watchStoppedCard({ rows, day: '2026-12-12' }).day, '2026-12-12');
  assert.equal(watchStoppedCard({ rows }).day, null);
});
