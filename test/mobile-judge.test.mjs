// 判定の段（plugins/mobile/src/judge-stage.mjs）を、送りの本体（relay.mjs の syncCompany）を通して確かめる。
// 仕様: docs/design/2026-12-04-question-judge-gate.md の 1・2 と「確かめ方」（判定の段・差し戻し）。通知 API と本体は、この試験の中の代わりの物。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRelay, cardKeyOf } from '../plugins/mobile/src/relay.mjs';
import { RETURN_HEAD, returnBody, rootOf } from '../plugins/mobile/src/judge-stage.mjs';
import { sendRulesOf } from '../plugins/mobile/src/worker.mjs';
import { isAutoComment, historyOf } from '../plugins/mobile/src/brief.mjs';
import { oqCardId } from '../plugins/mobile/src/outside-questions.mjs';

const CO = 'co1';
const MIN = 60_000, HOUR = 60 * MIN;
const PREMISE = '取引先から 12 月 3 日に届いた依頼です。元の文面と、こちらで確かめた在庫の数・発送の締め切りを下に書きました。';
const ASK3 = '発送対応について、カードで「やった」「あとで」「やらない」を選んでください。';
const caseBody = (ask, extra = '') => `## 概要\n${PREMISE}\n\n## 決めてほしい事\n${ask}\n${extra}\n## 私なら\n今日中に発送します。\n\n## なぜなら\n締め切りが明日だからです。`;
const OPTIONS3 = '\n## 選択肢\n- やった — 発送済みとして記録する\n- あとで — 明日の朝にもう一度出す（推奨）\n- やらない — 取引を取り消す手順を出す\n';

let h, ctx, relay, clock, cards, puts, events, decisions, sources;
function setup(over = {}) {
  const state = new Map();
  const k = x => `${x.scopeKind}|${x.scopeId}|${x.namespace}|${x.stateKey}`;
  h = { approvals: [], interactions: [], issues: [], comments: {}, written: [], wakes: [], updates: [], logs: [] };
  ctx = {
    state: { get: async x => structuredClone(state.get(k(x))), set: async (x, v) => { if (v == null) throw new Error('state value must not be null'); state.set(k(x), structuredClone(v)); } },
    logger: { warn: (m, meta) => h.logs.push(JSON.stringify([m, meta])), info: () => {} },
    access: { members: { list: async () => [{ principalType: 'user', principalId: 'u1', status: 'active', membershipRole: 'owner' }] } },
    companies: { get: async () => ({ id: CO, name: '見本の会社' }) },
    agents: { list: async () => [{ id: 'g1', name: '事務担当' }] },
    approvals: { list: async () => h.approvals.filter(a => a.status === 'pending'), get: async id => h.approvals.find(a => a.id === id) || null },
    issues: {
      list: async ({ status }) => h.issues.filter(i => i.status === status),
      get: async id => h.issues.find(i => i.id === id || i.identifier === id) || null,
      listInteractions: async issueId => h.interactions.filter(i => i.issueId === issueId),
      listComments: async issueId => h.comments[issueId] || [],
      createComment: async (issueId, body, _co, opts) => { h.written.push({ issueId, body, ...(opts || {}) }); return { id: `w${h.written.length}` }; },
      update: async (issueId, patch) => { h.updates.push({ issueId, ...patch }); const is = h.issues.find(i => i.id === issueId); if (is) Object.assign(is, patch); return is; },
      requestWakeup: async (issueId, _co, opts) => { h.wakes.push({ issueId, ...opts }); return { queued: true }; },
    },
  };
  cards = new Map(); puts = []; events = []; decisions = []; sources = {};
  const notify = {
    putCard: async ({ bindingId, cardId, version, push, card }) => { cards.set(cardId, card); puts.push({ cardId, push, version }); },
    deleteCard: async ({ cardId }) => { cards.delete(cardId); },
    revokeBinding: async () => {},
    listActions: async () => [],
  };
  clock = Date.parse('2026-12-04T00:00:00Z');
  relay = createRelay({
    ctx, notifyFor: async () => notify, now: () => clock,
    decisionsFor: async () => ({ listOpen: async () => decisions }),
    outsideFor: async () => (Object.keys(sources).length ? { sources } : null),
    emitEvent: async (name, companyId, payload) => { events.push({ name, companyId, payload }); },
    ...over,
  });
  const set = (key, v) => ctx.state.set({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: key }, v);
  return Promise.all([
    set('bindings', { b1: { status: 'active', userId: 'u1' } }),
    set('decisionKeys', { u1: { key: 'key-u1', expiresAt: '2027-12-01T00:00:00Z', grantedAt: '2026-11-01T00:00:00Z' } }),
  ]);
}
beforeEach(() => setup());
const sync = async (advance = 0) => { clock += advance; return relay.syncCompany(CO); };
const stateOf = key => ctx.state.get({ scopeKind: 'company', scopeId: CO, namespace: 'mobile', stateKey: key });
const issue = (id, extra = {}) => ({ id, identifier: `T-${id}`, title: `課題 ${id}`, status: 'in_progress', assigneeAgentId: 'g1', description: PREMISE, updatedAt: '2026-12-03T00:00:00Z', ...extra });
const caseIssue = (id, body, extra = {}) => { h.comments[id] = [{ id: `m-${id}-${(h.comments[id] || []).length}`, authorAgentId: 'g1', authorType: 'agent', body, createdAt: '2026-12-03T00:00:00Z' }]; return issue(id, { status: 'in_review', title: 'メルカリの発送', ...extra }); };
const question = (id, issueId, prompt, options, extra = {}) => ({ id, issueId, kind: 'ask_user_questions', status: 'pending', createdByAgentId: 'g1', payload: { questions: [{ id: 'q1', prompt, selectionMode: 'single', options }] }, createdAt: '2026-12-03T00:00:00Z', ...extra });
const GOOD = [{ id: 'a', label: 'A 社にする', description: '見積もりを依頼する' }, { id: 'b', label: '今のまま', description: '何もしない' }];
const BAD = [{ id: 'go', label: '私なら: 進める' }, { id: 'stop', label: 'やめる' }];
const returnsOn = issueId => h.written.filter(w => w.issueId === issueId && w.body.startsWith(RETURN_HEAD));
const caseKey = id => cardKeyOf('case', CO, id);
const qKey = id => cardKeyOf('interaction', CO, id);
// 担当の run が課題を触る（コメントを足し、更新時刻が変わる）。カードに出る中身は変えない
const agentTouches = id => { const is = h.issues.find(i => i.id === id); is.updatedAt = new Date(clock).toISOString(); is.status = 'in_review'; h.comments[`${id}-noise`] = []; h.comments[id] = [...(h.comments[id] || []), { id: `n${clock}`, authorAgentId: 'g1', authorType: 'agent', body: '確かめています。', createdAt: new Date(clock - 1000).toISOString() }].sort((a, b) => (a.body.startsWith('##') ? 1 : 0) - (b.body.startsWith('##') ? 1 : 0)); };

test('AHzwixP- の形（「やった」「あとで」「やらない」を聞くのに選択肢が合わない件）は出ずに、理由つきで担当に差し戻される', async () => {
  h.issues.push(caseIssue('c1', caseBody(ASK3)));
  await sync();
  assert.equal(cards.has(caseKey('c1')), false, '受信箱に出ない');
  const ret = returnsOn('c1');
  assert.equal(ret.length, 1);
  assert.match(ret[0].body, /listed-answers-missing/);
  assert.match(ret[0].body, /やった／あとで／やらない/);
  assert.match(ret[0].body, /出す前の 4 問/);
  assert.equal(ret[0].actorUserId, undefined, '人の名義で書かない（plugin の名義）');
  assert.deepEqual(h.updates, [{ issueId: 'c1', status: 'todo' }], '件は未着手に戻す');
  assert.deepEqual(h.wakes.map(w => w.issueId), ['c1'], '担当を課題の id つきで起こす（付けないと担当の書き込みが 403 になる）');
  // 担当が節「選択肢」を書いて確認待ちに戻すと、3 つの選択肢で出る
  h.issues[0] = caseIssue('c1', caseBody(ASK3, OPTIONS3), { updatedAt: '2026-12-04T00:10:00Z' });
  await sync(10 * MIN);
  const card = cards.get(caseKey('c1'));
  assert.deepEqual(card.options.map(o => o.label), ['やった', 'あとで', 'やらない', '取り下げる']);
  assert.equal(card.status.text, '未解決', '通ったカードに印は付かない');
  const row = (await stateOf('judge')).roots['issue:c1'];
  assert.deepEqual([row.returns, row.firstAt, !!row.moved], [0, null, false], '通るカードだけになったら元の行を数え直す（行は消さない: 同じ中身に送り直さないため）');
});

test('今の承認・既定の確認・済んだ課題の番号を引用しただけの問いは落ちない', async () => {
  h.approvals.push({ id: 'a1', companyId: CO, type: 'request_board_approval', status: 'pending', payload: { title: '返信の承認', summary: 's', replyBody: 'お世話になっております。' }, requestedByAgentId: 'g1', createdAt: '2026-12-03T00:00:00Z' });
  h.issues.push(issue('is1'), issue('is2'));
  h.interactions.push({ id: 'conf1', issueId: 'is1', kind: 'request_confirmation', status: 'pending', createdByAgentId: 'g1', payload: { prompt: 'この内容で発注してよいですか。' }, createdAt: '2026-12-03T00:00:00Z' });
  h.interactions.push(question('q1', 'is2', '前回の T-12（完了）と PR #88（merged）の続きとして、次の発注先を A 社にしますか。', GOOD));
  await sync();
  assert.deepEqual([...cards.keys()].sort(), ['approval:co1:a1', qKey('conf1'), qKey('q1')].sort());
  assert.deepEqual(cards.get('approval:co1:a1').actions.map(a => a.label), ['Approve', 'Reject']);
  assert.deepEqual(cards.get(qKey('conf1')).actions.slice(0, 2).map(a => a.label), ['Accept', 'Reject']);
  assert.equal(h.written.length, 0, '差し戻しは無い');
  assert.equal(h.wakes.length, 0);
  const st = await relay.judgeStatus(CO);
  assert.deepEqual([st.withheld, st.marked], [0, 0]);
});

test('差し戻しのコメントの書き込みが落ちた回も 30 分あける（毎回やり直さない）・書けるようになったら 1 回送る', async () => {
  h.issues.push(caseIssue('c1', caseBody(ASK3)));
  let tries = 0, fail = true;
  const real = ctx.issues.createComment;
  ctx.issues.createComment = async (...a) => { tries++; if (fail) throw new Error('comment api down'); return real(...a); };
  await sync();
  for (let i = 0; i < 20; i++) await sync(MIN);
  assert.equal(tries, 1, '30 分たつまでは試みは 1 回');
  assert.equal(returnsOn('c1').length, 0);
  await sync(10 * MIN);
  assert.equal(tries, 2, '30 分たったらやり直す');
  fail = false;
  await sync(30 * MIN);
  assert.equal(tries, 3);
  assert.equal(returnsOn('c1').length, 1);
});

test('差し戻しは同じ中身に 1 回: 担当の run が課題を更新しても（更新時刻・コメントが変わっても）2 回目が飛ばない・中身が変わっても 30 分あける', async () => {
  h.issues.push(caseIssue('c1', caseBody(ASK3)));
  await sync();
  assert.equal(returnsOn('c1').length, 1);
  // 担当の run が課題を触り、同じ中身のまま確認待ちに戻す
  agentTouches('c1');
  await sync(5 * MIN);
  agentTouches('c1');
  await sync(40 * MIN);
  assert.equal(returnsOn('c1').length, 1, '課題の更新だけでは次が飛ばない（30 分たっても同じ中身なら送らない）');
  assert.equal(cards.has(caseKey('c1')), false);
  // 中身が変わった（まだ当たる）: 最後の差し戻しから 30 分たっていれば次を送る
  h.comments.c1 = [{ id: 'm2', authorAgentId: 'g1', authorType: 'agent', body: caseBody('発送は「やった」「あとで」「やらない」のどれですか。'), createdAt: new Date(clock).toISOString() }];
  h.issues[0].updatedAt = new Date(clock).toISOString(); h.issues[0].status = 'in_review';
  await sync(MIN);
  assert.equal(returnsOn('c1').length, 2);
  // その直後にまた中身が変わっても、30 分たつまでは送らない
  h.comments.c1 = [{ id: 'm3', authorAgentId: 'g1', authorType: 'agent', body: caseBody('「やった」「あとで」「やらない」から選んでください。'), createdAt: new Date(clock).toISOString() }];
  h.issues[0].updatedAt = new Date(clock).toISOString(); h.issues[0].status = 'in_review';
  await sync(10 * MIN);
  assert.equal(returnsOn('c1').length, 2);
  await sync(25 * MIN);
  assert.equal(returnsOn('c1').length, 3);
  assert.equal((await stateOf('judge')).roots['issue:c1'].returns, 3);
  h.issues[0].status = 'in_review';
  await sync(31 * MIN);
  assert.equal(cards.has(caseKey('c1')), false, '3 回差し戻しても原文を配信しない');
  assert.equal(puts.some(p=>p.cardId===caseKey('c1')),false);
  const st = await relay.judgeStatus(CO);
  assert.deepEqual([st.stuck, st.marked, st.withheld], [1, 0, 0]);
  assert.deepEqual([st.cards[0].stage, st.cards[0].why], ['stuck', 'limit']);
  assert.equal(returnsOn('c1').length, 3, '直らない物には差し戻しを足さない');
});

// 止まっている問いの一覧の card の key（日本時間の日・人ごと）
const digestKey = (day, user = 'u1') => cardKeyOf('stuck-digest', CO, `${day}.${user}`);
const digestPuts = () => puts.filter(p => p.cardId.includes(':stuck-digest.'));

test('24 時間後も不合格の問いは内部に保持し、本人への通知も一覧も出さない', async () => {
  h.issues.push(caseIssue('c1', caseBody(ASK3)));
  await sync();
  h.issues[0].status = 'in_review';
  await sync(23 * HOUR); // 12/5 8:00（日本時間）
  assert.equal(cards.has(caseKey('c1')), false, '24 時間までは出さない（担当が直すのを待つ）');
  await sync(2 * HOUR); // 12/5 10:00・止めてから 25 時間
  assert.equal(cards.has(caseKey('c1')), false);
  assert.equal(puts.length,0);
  assert.equal(returnsOn('c1').length, 1, '同じ中身に差し戻しは 1 回のまま');
  const st = await relay.judgeStatus(CO);
  assert.deepEqual([st.stuck, st.cards[0].stage, st.cards[0].why], [1, 'stuck', 'limit']);
  await sync(MIN); await sync(24 * HOUR);
  assert.equal(digestPuts().length, 0, '一覧は作らない');
  assert.equal(cards.has(digestKey('2026-12-05')) || cards.has(digestKey('2026-12-06')), false);
  assert.equal(cards.has(caseKey('c1')), false);
});

test('上限で止めたカードは、担当が直して確かめを通れば初めて届く・課題が閉じれば消える', async () => {
  h.issues.push(caseIssue('c1', caseBody(ASK3)), caseIssue('c2', caseBody(ASK3), { identifier: 'T-77' }));
  await sync();
  for (const is of h.issues) is.status = 'in_review';
  await sync(25 * HOUR); // 12/5 10:00
  assert.equal(cards.size,0);
  // c1 は担当が直す（選択肢を足す）・c2 は課題が閉じる
  h.issues[0] = caseIssue('c1', caseBody(ASK3, OPTIONS3), { updatedAt: new Date(clock).toISOString() });
  h.issues[1].status = 'done';
  await sync(MIN);
  assert.ok(cards.has(caseKey('c1')), '直った物は普通に受信箱に出る');
  assert.equal(cards.get(caseKey('c1')).status.text, '未解決', '印は付かない');
  assert.equal((await relay.judgeStatus(CO)).stuck, 0);
});

test('出し直した後の古い問いは、24 時間たっても・行が消えた後も出ない（置き換え済み）。新しい問いは出る', async () => {
  h.issues.push(issue('is1'));
  h.interactions.push(question('old', 'is1', '心当たりは「ある／ない／不明」のどれですか。', BAD));
  await sync();
  assert.equal(cards.has(qKey('old')), false);
  assert.equal(returnsOn('is1').length, 1);
  assert.deepEqual(h.updates, [], '問いの差し戻しでは課題の状態を変えない');
  assert.deepEqual(h.wakes.map(w => w.issueId), ['is1']);
  // 担当が同じ課題に問いを出し直す（古い問いは答え待ちのまま残る）
  clock += 20 * MIN;
  h.interactions.push(question('new', 'is1', '心当たりは「ある／ない／不明」のどれですか。', [{ id: 'o1', label: 'ある', description: '通知を閉じる' }, { id: 'o2', label: 'ない', description: 'パスワードを変える' }, { id: 'o3', label: '不明', description: '端末を調べる' }], { createdAt: new Date(clock).toISOString() }));
  await sync();
  assert.deepEqual([...cards.keys()], [qKey('new')]);
  await sync(MIN);
  assert.equal((await stateOf('judge')).roots['issue:is1'].returns, 0, '通る問いだけになったら元の行を数え直す');
  await sync(25 * HOUR);
  await sync(MIN);
  assert.deepEqual([...cards.keys()], [qKey('new')], '古い問いは 24 時間たっても出ない');
  assert.equal(returnsOn('is1').length, 1, '置き換え済みは差し戻しに数えない');
  assert.equal((await relay.judgeStatus(CO)).superseded, 1, '行列で数える');
});

test('担当が問いを作り直して key が変わっても、元の課題の回数が続く・同じ課題の通る問いと当たる問いが並んでも差し戻しは 1 つ', async () => {
  h.issues.push(issue('is1'));
  h.interactions.push(question('ok', 'is1', '次の発注先を A 社にしますか。', GOOD), question('bad1', 'is1', '対応は「やった／あとで」のどちらですか。', BAD), question('bad2', 'is1', '領収書は「要る／要らない」のどちらですか。', BAD));
  await sync();
  assert.deepEqual([...cards.keys()], [qKey('ok')]);
  assert.equal(returnsOn('is1').length, 1, '同じ元で 2 枚が当たっても、コメントは 1 つ');
  assert.equal(h.wakes.length, 1, '起こすのも 1 回');
  assert.match(returnsOn('is1')[0].body, /やった／あとで[\s\S]*要る／要らない/);
  await sync(MIN); await sync(MIN);
  assert.equal(returnsOn('is1').length, 1, '通る問いが並んでいても行は消えず、差し戻しは 1 回のまま');
  // 作り直し（key が変わる・まだ当たる）: 回数は元の課題で続く
  h.interactions = h.interactions.filter(i => i.id === 'ok');
  clock += 31 * MIN;
  h.interactions.push(question('bad3', 'is1', '対応は「やった／あとで／やらない」のどれですか。', BAD, { createdAt: new Date(clock).toISOString() }));
  await sync();
  assert.equal(returnsOn('is1').length, 2);
  assert.equal((await stateOf('judge')).roots['issue:is1'].returns, 2);
});

test('指す判断がもう取り消し・済みの件（決めてほしい事が /decisions/<id> を指す）は出ずに差し戻され、上限を越えても出ない', async () => {
  const dead = 'a3061de2-c9d8-4702-afb0-3fb574a5ce00';
  const body = `## 概要\n${PREMISE}\n\n## 決めてほしい事\n操作: [既存の再通知カード](/T/decisions/${dead})に 1 回回答してください。\n\n## 私なら\n記事 3 本を読んで、承認できる回を答えます。`;
  h.issues.push(caseIssue('c1', body));
  decisions = [{ id: 'd-open', title: '別の判断', body: `${PREMISE}\n申し込みますか。`, options: [{ id: 'y', label: '申し込む' }, { id: 'n', label: '申し込まない' }], createdAt: '2026-12-03T00:00:00Z' }];
  await sync();
  assert.equal(cards.has(caseKey('c1')), false);
  assert.match(returnsOn('c1')[0].body, /target-closed/);
  assert.match(returnsOn('c1')[0].body, /a3061de2/);
  h.issues[0].status = 'in_review';
  await sync(25 * HOUR);
  assert.equal(cards.has(caseKey('c1')), false, '相手が済んだ物は、24 時間を越えても出さない（出しても答えようが無い）');
  assert.equal((await relay.judgeStatus(CO)).cards.find(c => c.key === caseKey('c1')).stage, 'closed');
  // 判断が開いている間は当たらない
  await setup();
  h.issues.push(caseIssue('c2', body));
  decisions = [{ id: dead, title: '再通知', body: `${PREMISE}\n承認しますか。`, options: [{ id: 'y', label: '承認する' }, { id: 'n', label: '承認しない' }], createdAt: '2026-12-03T00:00:00Z' }];
  await sync();
  assert.equal(returnsOn('c2').filter(w => /target-closed/.test(w.body)).length, 0);
});

test('同じ課題の二重（件のカードと、その課題の期限の見張りの問い）: 件は出さずに差し戻し、期限の見張りの問いは出す', async () => {
  h.issues.push(caseIssue('c1', caseBody('この件を A 社に発注しますか。'), { identifier: 'T-9' }));
  h.issues.push(issue('w1', { identifier: 'T-20', assigneeAgentId: null, title: '期限を過ぎた: メルカリの発送', description: '期限: 2026-12-03 18:00\nこの課題は期限の見張り（定期の点検）が作りました。\n元の課題: [T-9](https://pc.example/T/issues/T-9)' }));
  h.interactions.push(question('wq', 'w1', '期限を 6 時間過ぎています。担当の今の状態: 確認待ち\nこの課題をどうしますか。', [{ id: 'extend', label: '期限を延ばす', description: '新しい期限で続ける' }, { id: 'drop', label: 'やめる', description: '課題を取り下げる' }, { id: 'push', label: '担当に急がせる', description: '担当を起こす' }], { createdByAgentId: null }));
  await sync();
  assert.deepEqual([...cards.keys()], [qKey('wq')]);
  assert.match(returnsOn('c1')[0].body, /duplicate-ask/);
});

test('期限が 24 時間以内の物は、当たっても待たずに印つきで出す。期限の見張りの問いは元の課題の担当に戻す（0.17.0）。戻す先の無い承認は印つきで受信箱に出る（0.18.0）', async () => {
  // 期限の見張りの問い（deadline は null）で、挙げた答えが選択肢に無い
  h.issues.push(issue('s1', { identifier: 'T-9' }));
  h.issues.push(issue('w1', { assigneeAgentId: null, description: '期限: 2026-12-03 18:00\nこの課題は期限の見張り（定期の点検）が作りました。\n元の課題: [T-9](https://pc.example/T/issues/T-9)' }));
  h.interactions.push(question('wq', 'w1', '期限を過ぎています。\n「延ばす／やめる／急がせる」のどれにしますか。', [{ id: 'x', label: '延ばす' }, { id: 'y', label: 'やめる' }], { createdByAgentId: null }));
  // 課題に結び付かない承認で、外へ送る本文が無い
  h.approvals.push({ id: 'a1', companyId: CO, type: 'request_board_approval', status: 'pending', payload: { title: '送信の承認', to: 'a@example.com' }, requestedByAgentId: 'g1', createdAt: '2026-12-03T00:00:00Z' });
  // 期限が 24 時間以内の承認（課題に結び付く）
  h.issues.push(issue('s2', { identifier: 'T-30' }));
  h.approvals.push({ id: 'a2', companyId: CO, type: 'request_board_approval', status: 'pending', payload: { title: '送信の承認 T-30', to: 'b@example.com', deadline: '2026-12-04T06:00:00Z' }, requestedByAgentId: 'g1', createdAt: '2026-12-03T00:00:00Z' });
  await sync();
  const inbox = [...cards.keys()].filter(k => !k.includes(':stuck-digest.'));
  assert.deepEqual(inbox.sort(), ['approval:co1:a1', 'approval:co1:a2'], '戻す先の無い承認は印つきで出る・期限の見張りの問いは印つきで出さない');
  for (const key of inbox) assert.match(cards.get(key).status.text, /^未解決（足りない所: /, key);
  // 期限の見張りの問い（書き手がいない）は、元の課題 T-9（s1）の担当に「持ち主の判断カードを全文で出す」と戻す（12-10 の AFjR_g4L）
  assert.deepEqual(h.written.map(w => w.issueId), ['s1'], '差し戻しは元の課題にだけ送る（見張りの課題 w1・承認には送らない）');
  assert.match(h.written[0].body, /期限の見張り/);
  const st = await relay.judgeStatus(CO);
  assert.deepEqual(st.cards.map(c => `${c.stage}:${c.why}`).sort(), ['marked:deadline', 'stuck:no-return-target', 'withheld:null']);
  assert.deepEqual([st.stuck, st.marked], [1, 1]);
  assert.equal(cards.has(digestKey('2026-12-04')), false, '一覧は作らない（戻す先の無い物は印つきで受信箱に出ている）');
  // 戻す先の無い承認に、後から期限が 24 時間以内に入ったら、印つきで出る（期限切れを防ぐ）
  h.approvals.find(a => a.id === 'a1').payload.deadline = new Date(clock + 3 * HOUR).toISOString();
  await sync(MIN);
  assert.match(cards.get('approval:co1:a1').status.text, /^未解決（足りない所: /);
  // 期限の見張りの元の課題が済んだら、問いは出さない（相手が済んでいる）
  h.issues.find(i => i.id === 's1').status = 'done';
  await sync(61 * MIN); await sync(MIN); await sync(MIN);
  assert.equal(cards.has(qKey('wq')), false);
});

test('出した後に操作する相手が done になった回に止まる（版が同じでも判定し直す）', async () => {
  h.issues.push(issue('is1'));
  decisions = [{ id: 'd1', title: '集荷の申込み', body: `${PREMISE}\n集荷を申し込みますか。`, options: [{ id: 'y', label: '申し込む' }, { id: 'n', label: '申し込まない' }], originIssueId: 'is1', originAgentId: 'g1', createdAt: '2026-12-03T00:00:00Z' }];
  await sync();
  assert.ok(cards.has('decision:co1:d1'));
  h.issues[0].status = 'done';
  await sync(61 * MIN); await sync(MIN); await sync(MIN);
  assert.equal(cards.has('decision:co1:d1'), false);
  assert.deepEqual((await relay.judgeStatus(CO)).cards.map(c => [c.stage, c.fails]), [['closed', ['target-closed']]]);
});

test('元の課題が閉じた判断の差し戻しは輪にならない: 何回 sync しても・判断の一覧が読めない回を挟んでも、コメントと起こしは 1 回', async () => {
  // 出した後に元の課題が done になった判断
  h.issues.push(issue('is1'));
  const d1 = { id: 'd1', title: '集荷の申込み', body: `${PREMISE}\n集荷を申し込みますか。`, options: [{ id: 'y', label: '申し込む' }, { id: 'n', label: '申し込まない' }], originIssueId: 'is1', originAgentId: 'g1', createdAt: '2026-12-03T00:00:00Z' };
  decisions = [d1];
  await sync();
  h.issues[0].status = 'done';
  for (let i = 0; i < 11; i++) await sync(MIN);
  assert.equal(returnsOn('is1').length, 1, '閉じた課題に毎回コメントを書かない');
  assert.equal(h.wakes.length, 1, '担当を毎回起こさない');
  assert.equal((await stateOf('judge')).roots['issue:is1'].returns, 1, '当たるカードが指している間は、課題が閉じていても行を消さない');
  // 判断の一覧が読めない回（カードの覚えは残る）を挟んでも、1 回目から送り直さない
  decisions = null;
  await sync(MIN); await sync(MIN); await sync(MIN);
  decisions = [d1];
  for (let i = 0; i < 5; i++) await sync(MIN);
  assert.equal(returnsOn('is1').length, 1);
  assert.equal(h.wakes.length, 1);
  await sync(40 * 24 * HOUR);
  assert.equal(returnsOn('is1').length, 1, '30 日を越えても、当たるカードが残っている間は送り直さない');
  assert.equal(cards.has('decision:co1:d1'), false, '相手が済んだ判断は出さない');
  // 判断が片付いたら行も消える
  decisions = [];
  await sync(MIN); await sync(MIN); await sync(MIN);
  assert.equal((await stateOf('judge')).roots['issue:is1'], undefined);

  // 元の課題が最初から取り消し済みの判断
  await setup();
  h.issues.push(issue('is2', { status: 'cancelled' }));
  decisions = [{ ...d1, id: 'd2', originIssueId: 'is2' }];
  for (let i = 0; i < 20; i++) await sync(MIN);
  assert.ok(returnsOn('is2').length <= 1, `コメントは多くて 1 回（実際 ${returnsOn('is2').length}）`);
  assert.ok(h.wakes.length <= 1);
});

test('読めない回に一時的に通ったカードが当たり直しても、同じ中身に差し戻しを送り直さない', async () => {
  h.issues.push(issue('is1'));
  decisions = [{ id: 'd1', title: '集荷の申込み', body: `${PREMISE}\n集荷を申し込みますか。`, options: [{ id: 'y', label: '申し込む' }, { id: 'n', label: '申し込まない' }], originIssueId: 'is1', originAgentId: 'g1', createdAt: '2026-12-03T00:00:00Z' }];
  await sync();
  h.issues[0].status = 'done';
  await sync(MIN);
  assert.equal(returnsOn('is1').length, 1);
  const list = ctx.issues.list; let passed = 0;
  for (let i = 0; i < 4; i++) {
    // 開いた課題の一覧が読めない回: 元の課題の状態が分からず、判断は一時的に通る
    ctx.issues.list = async () => { throw new Error('issues unavailable'); };
    await sync(31 * MIN);
    if (cards.has('decision:co1:d1')) passed++;
    // 読めた回: また当たる（中身は同じ）
    ctx.issues.list = list;
    await sync(31 * MIN); await sync(MIN); await sync(MIN);
    assert.equal(cards.has('decision:co1:d1'), false);
  }
  assert.ok(passed > 0, '読めない回に一時的に通る形を作れている');
  assert.equal(returnsOn('is1').length, 1, '行を消して 1 回目から送り直さない');
  assert.equal(h.wakes.length, 1);
});

test('件の差し戻しを隠し続けない: 未着手に戻したまま担当が動かず 24 時間たったら、数に出し、確認待ちに戻して内部に保つ', async () => {
  h.issues.push(caseIssue('c1', caseBody(ASK3)));
  await sync();
  assert.equal(h.issues[0].status, 'todo');
  // 担当が動かない（起こしが届かなかった・枠切れ）: 課題は未着手のまま、カードは見えない
  await sync(MIN); await sync(MIN);
  await sync(23 * HOUR);
  let st = await relay.judgeStatus(CO);
  assert.deepEqual([st.away, st.withheld, st.marked], [0, 0, 0], '24 時間までは数えない');
  assert.equal(h.issues[0].status, 'todo');
  await sync(2 * HOUR);
  st = await relay.judgeStatus(CO);
  assert.equal(st.away, 1, '差し戻したまま戻ってこない件として、状態の口に出る');
  assert.deepEqual(st.awayIssueIds, ['c1']);
  assert.equal(h.issues[0].status, 'in_review', '確認待ちに戻す');
  await sync(MIN);
  assert.equal(cards.has(caseKey('c1')),false);
  st = await relay.judgeStatus(CO);
  assert.deepEqual([st.away, st.stuck, st.marked], [0, 1, 0], '数は away から stuck に移る');
  assert.equal(returnsOn('c1').length, 1, '差し戻しを足さない');
  // 24 時間たった後に中身が変わっても、また未着手に戻さない（内部保留）
  h.comments.c1 = [{ id: 'm9', authorAgentId: 'g1', authorType: 'agent', body: caseBody('発送は「やった」「あとで」「やらない」のどれですか。'), createdAt: new Date(clock).toISOString() }];
  h.issues[0].updatedAt = new Date(clock).toISOString();
  await sync(40 * MIN); await sync(MIN);
  assert.equal(h.issues[0].status, 'in_review');
  assert.equal((await relay.judgeStatus(CO)).stuck, 1);
  assert.equal(returnsOn('c1').length, 1);
  // 翌日も本人には出さない
  await sync(24 * HOUR);
  assert.equal(cards.has(caseKey('c1')),false);
  assert.equal(cards.has(digestKey(new Date(clock + 9 * HOUR).toISOString().slice(0, 10))), false);
});

test('件の差し戻しの後、担当が別の状態に動かした課題は触らずに数だけ出す・確認待ちに戻せなかった回は 30 分あけてやり直す', async () => {
  h.issues.push(caseIssue('c1', caseBody(ASK3)), caseIssue('c2', caseBody(ASK3)));
  await sync();
  h.issues[0].status = 'in_progress'; // 担当が着手したまま、確認待ちに戻さない
  const update = ctx.issues.update; let fail = true;
  ctx.issues.update = async (id, patch) => { if (fail) throw new Error('update unavailable'); return update(id, patch); };
  await sync(MIN); await sync(MIN);
  await sync(25 * HOUR);
  let st = await relay.judgeStatus(CO);
  assert.equal(st.away, 2);
  assert.deepEqual(h.issues.map(i => i.status), ['in_progress', 'todo'], '着手した課題は動かさない・戻せなかった課題は未着手のまま');
  assert.ok(h.logs.some(l => l.includes('could not be put back to review')));
  fail = false;
  await sync(10 * MIN);
  assert.equal(h.issues[1].status, 'todo', '30 分たつまではやり直さない');
  await sync(25 * MIN);
  assert.equal(h.issues[1].status, 'in_review');
  await sync(MIN);
  st = await relay.judgeStatus(CO);
  assert.deepEqual([st.away, st.stuck, st.marked], [1, 1, 0], '着手したままの件は数に残る・戻した件は直らない物として止める');
  // 課題が閉じたら数から消える
  h.issues[0].status = 'done';
  await sync(MIN);
  assert.equal((await relay.judgeStatus(CO)).away, 0);
});

test('秘書の提案の差し戻しは、提案の課題にコメントを書くだけ（mobile は秘書を起こさない・課題も動かさない）。回数は最初の提案で数える', async () => {
  h.issues.push(issue('p1', { status: 'in_review', originKind: 'plugin:aioffice.secretary:proposal', originId: 'round-1:2:r1' }));
  h.interactions.push(question('pq', 'p1', '心当たりは「ある／ない／不明」のどれですか。', BAD));
  await sync();
  assert.equal(cards.size, 0);
  assert.equal(returnsOn('p1').length, 1);
  assert.match(returnsOn('p1')[0].body, /次の書き直しの回/);
  assert.deepEqual([h.wakes, h.updates], [[], []]);
  assert.deepEqual(Object.keys((await stateOf('judge')).roots), ['proposal:round-1:2']);
  assert.equal(rootOf({ kind: 'interaction', issueId: 'p1' }, { index: { byId: new Map([['p1', h.issues[0]]]) } }).mode, 'proposal');
});

test('外の問い: 出どころが returns を名乗る時だけ止めて出来事で渡す。名乗らない出どころの問いは戻す先が無いので印つきで受信箱に出る（0.18.0）', async () => {
  sources = { 'acme.tickets': { members: ['u1'], label: '窓口' } };
  const item = { id: 'job-1', title: 'PromptFlow: PromptFlowのバグ報告に対し、窓口が要望かバグかを確認する', question: 'この報告はバグですか、要望ですか？バグなら直してよいですか？\n報告: PromptFlowのバグ報告に対し、窓口が要望かバグかを確認する', options: [{ id: 'bug', label: 'バグとして直す' }, { id: 'wish', label: '要望（今は直さない）' }] };
  const key = cardKeyOf('oq', CO, oqCardId('acme.tickets', 'job-1'));
  await relay.outside.onSnapshot(CO, 'acme.tickets', { v: 1, items: [item] });
  await sync();
  assert.match(cards.get(key)?.sections?.map(x => x.text).join('\n') || '', /題の言い直し/, '名乗らない出どころの問いは足りない所の印つきで受信箱に出る');
  assert.equal(cards.has(digestKey('2026-12-04')), false, '一覧は作らない');
  assert.equal(events.filter(e => e.name === 'question-withheld').length, 0);
  // 出どころが「出さなかった問いを受け取る」と名乗った
  await relay.outside.onSnapshot(CO, 'acme.tickets', { v: 1, returns: true, items: [item] });
  await sync(MIN); await sync(MIN); await sync(MIN);
  assert.equal(cards.has(key), false, '名乗った出どころの問いは出さない');
  const ev = events.filter(e => e.name === 'question-withheld');
  assert.equal(ev.length, 1, '同じ中身に 1 回だけ渡す');
  assert.deepEqual(ev[0].payload, { v: 1, source: 'acme.tickets', itemId: 'job-1', fails: ev[0].payload.fails });
  // fails は出どころの plugin（外の問いを渡した側）が読む { code, detail } の形・3 種類の kind つき
  const rf = ev[0].payload.fails.find(f => f.code === 'restated-field');
  assert.ok(rf, JSON.stringify(ev[0].payload.fails));
  assert.equal(rf.kind, 'missing');
  assert.match(rf.detail, /^［判断に要る事が足りない］/);
  assert.equal(h.written.length, 0, '外の問いでは課題にコメントしない');
  // 名乗った一覧の中でも、項目が returns: false と書いた問い（出どころが直せない形）は戻す先が無い: 出来事を渡さず、直らない物として止める
  const item2 = { ...item, id: 'job-9', returns: false };
  const key2 = cardKeyOf('oq', CO, oqCardId('acme.tickets', 'job-9'));
  await relay.outside.onSnapshot(CO, 'acme.tickets', { v: 1, returns: true, items: [item, item2] });
  await sync(MIN); await sync(MIN);
  assert.equal(cards.has(key), false);
  await sync(25 * HOUR);
  await relay.outside.onSnapshot(CO, 'acme.tickets', { v: 1, returns: false, items: [item, item2] });
  await sync(MIN);
  assert.equal(cards.has(key), false, '上限後に差し戻しを受け取れなくなっても再公開しない');
  assert.ok(cards.has(key2), '出どころが直せない問いは印つきで出る');
  assert.equal((await relay.judgeStatus(CO)).cards.find(c => c.key === key2).stage, 'stuck');
  assert.equal(events.filter(e => e.name === 'question-withheld' && e.payload.itemId === 'job-9').length, 0);
});

test('戻す先の無い外の問いでも、項目の時間切れ（expiresAt）が 24 時間以内なら印つきで出る（時間切れまで隠れない）', async () => {
  sources = { 'acme.tickets': { members: ['u1'], label: '窓口' } };
  const item = { id: 'job-3', title: 'PromptFlow: PromptFlowのバグ報告に対し、窓口が要望かバグかを確認する', question: 'この報告はバグですか、要望ですか？\n報告: PromptFlowのバグ報告に対し、窓口が要望かバグかを確認する', options: [{ id: 'bug', label: 'バグとして直す' }, { id: 'wish', label: '要望（今は直さない）' }], expiresAt: new Date(clock + 12 * HOUR).toISOString() };
  const key = cardKeyOf('oq', CO, oqCardId('acme.tickets', 'job-3'));
  await relay.outside.onSnapshot(CO, 'acme.tickets', { v: 1, items: [item] });
  await sync();
  assert.match(cards.get(key).status.text, /^未解決（足りない所: /, '時間切れが 24 時間以内なので印つきで出る');
  assert.equal(cards.get(key).deadline, null, 'card の期限には入れない（AI の判定の急ぎ・アプリの表示を変えない）');
  assert.equal((await relay.judgeStatus(CO)).cards.find(c => c.key === key).why, 'deadline');
  // 時間切れが 24 時間より先でも、直らない物として印つきで出し続ける（0.18.0）
  await relay.outside.onSnapshot(CO, 'acme.tickets', { v: 1, items: [{ ...item, expiresAt: new Date(clock + 48 * HOUR).toISOString() }] });
  await sync(MIN); await sync(MIN);
  assert.match(cards.get(key).status.text, /^未解決（足りない所: /);
  assert.equal((await relay.judgeStatus(CO)).cards.find(c => c.key === key).stage, 'stuck');
});

test('前提をまだ読めていない新しいカードは、読めるまで待つ（最長 10 分）・(a) では差し戻さない', async () => {
  await setup({ briefReadsMax: 0 });
  h.issues.push(issue('is1', { description: '' }));
  h.interactions.push(question('q1', 'is1', '直しますか。', [{ id: 'a', label: '直す', description: '修正を始める' }, { id: 'b', label: '直さない', description: '閉じる' }]));
  await sync();
  assert.equal(cards.size, 0, '読めるまで待つ');
  assert.equal((await relay.judgeStatus(CO)).waiting, 1);
  await sync(11 * MIN);
  assert.ok(cards.has(qKey('q1')), '10 分たっても読めない時は (a) を飛ばして出す');
  assert.equal(h.written.length, 0, '読めていない前提を理由に差し戻さない');
  // 読めた回に判定する（前提が無い → 止めて差し戻す）
  await setup();
  h.issues.push(issue('is1', { description: '' }));
  h.interactions.push(question('q1', 'is1', '直しますか。', [{ id: 'a', label: '直す', description: '修正を始める' }, { id: 'b', label: '直さない', description: '閉じる' }]));
  await sync();
  assert.equal(cards.size, 0);
  assert.match(returnsOn('is1')[0].body, /no-premise/);
});

test('状態の口と出来事: 止めている数・足りない項目・一番古い時刻を出し、止めている課題と問いの id を cards-withheld で渡す（印つきで出した物は入れない）', async () => {
  h.issues.push(caseIssue('c1', caseBody(ASK3)), issue('is1'));
  h.interactions.push(question('bad', 'is1', '対応は「やった／あとで」のどちらですか。', BAD));
  await sync();
  const st = await relay.judgeStatus(CO);
  assert.deepEqual([st.withheld, st.marked, st.unjudged, st.returned], [2, 0, 0, 2]);
  assert.equal(st.oldestAt, clock);
  assert.equal(st.codes['listed-answers-missing'], 2);
  const ev = events.filter(e => e.name === 'cards-withheld').at(-1);
  assert.deepEqual([ev.payload.issueIds.sort(), ev.payload.interactionIds], [['c1', 'is1'], ['bad']]);
  // 片付いたら、空の一覧を 1 回出して止める
  h.issues = []; h.interactions = [];
  await sync(MIN); await sync(MIN); await sync(MIN);
  const after = events.filter(e => e.name === 'cards-withheld');
  assert.deepEqual(after.at(-1).payload, { v: 1, issueIds: [], interactionIds: [] });
  const n = after.length;
  await sync(MIN);
  assert.equal(events.filter(e => e.name === 'cards-withheld').length, n, '止めている物が無い間は出し続けない');
  assert.equal((await relay.judgeStatus(CO)).withheld, 0);
});

test('差し戻しのコメントは前提の経緯に入らない・本文に差し戻した問いと直し方が入る', () => {
  const body = returnBody({ cards: [{ title: 'メルカリの発送', ask: ASK3, fails: [{ code: 'listed-answers-missing', detail: '問いの文が挙げた答え（やった／あとで／やらない）が選択肢にありません' }] }], n: 2, mode: 'case' });
  assert.ok(body.startsWith(`${RETURN_HEAD}\n`));
  assert.match(body, /2 回目/);
  assert.match(body, /直し方: /);
  assert.equal(isAutoComment(body), true);
  assert.equal(isAutoComment('## カードの差し戻し（点検・2026-12-04）\n書き直してください'), true);
  assert.equal(historyOf([{ id: '1', body, createdAt: '2026-12-04T00:00:00Z' }, { id: '2', authorAgentId: 'g1', body: '在庫を確かめました', createdAt: '2026-12-04T00:01:00Z' }]), '担当: 在庫を確かめました');
});

test('判定後の保存だけが失敗したときは合格したカードを出す', async () => {
  h.issues.push(issue('is1'));
  h.interactions.push(question('q1', 'is1', '次の発注先を A 社にしますか。', GOOD));
  const set = ctx.state.set;
  ctx.state.set = async (x, v) => { if (x.stateKey === 'judge') throw new Error('state unavailable'); return set(x, v); };
  await sync();
  assert.ok(cards.has(qKey('q1')));
  assert.ok(h.logs.some(l => l.includes('judge state could not be saved')));
});

test('判定の後の保存が落ちた回も、止めると決めたカードを印なしで出さない（判定の結果はそのまま使う）', async () => {
  h.issues.push(issue('is1'));
  h.interactions.push(question('q1', 'is1', '次の発注先を A 社にしますか。', GOOD));
  h.interactions.push(question('q2', 'is1', '心当たりは「ある／ない／不明」のどれですか。', BAD));
  const set = ctx.state.set;
  ctx.state.set = async (x, v) => { if (x.stateKey === 'judge') throw new Error('state unavailable'); return set(x, v); };
  await sync();
  assert.ok(cards.has(qKey('q1')), '通るカードは出る');
  assert.equal(cards.has(qKey('q2')), false, '当たったカードは、保存が落ちても出ない');
  assert.ok(h.logs.some(l => l.includes('judge state could not be saved')));
  // 保存が落ち続けても、止め始めた時刻と差し戻しの回数は次の回に引き継ぐ: 差し戻しは 1 回・24 時間で内部保留（毎回 1 回目に戻って隠し続けない）
  for (let i = 0; i < 5; i++) await sync(MIN);
  assert.equal(returnsOn('is1').length, 1, '同じ中身への差し戻しは、保存が落ち続けても 1 回');
  for (let i = 0; i < 25; i++) await sync(HOUR);
  assert.equal(returnsOn('is1').length, 1);
  assert.equal(cards.has(qKey('q2')),false);
  ctx.state.set = set;
  await sync(MIN);
  assert.equal(cards.has(qKey('q2')),false);
  assert.equal((await stateOf('judge')).cards[qKey('q2')].why,'limit');
});

test('名乗らない出どころの外の問いでも、相手が済んでいれば受信箱に出さない（出来事で渡すのは returns を名乗った束だけ）', async () => {
  sources = { 'acme.tickets': { members: ['u1'], label: '窓口' } };
  const item = { id: 'job-2', title: '窓口の報告 2 の扱い', question: `${PREMISE}\nこの報告を直してよいですか。`, options: [{ id: 'fix', label: '直す', description: '修正を始める' }, { id: 'keep', label: '直さない', description: '閉じる' }], refs: [{ type: 'job', id: 'j-2', state: 'done', role: 'target' }] };
  const key = cardKeyOf('oq', CO, oqCardId('acme.tickets', 'job-2'));
  await relay.outside.onSnapshot(CO, 'acme.tickets', { v: 1, items: [item] });
  await sync(); await sync(MIN);
  assert.equal(cards.has(key), false, '相手が済んだ問いは受信箱に出さない（答える事が無い）');
  assert.equal(cards.has(digestKey('2026-12-04')), false, '一覧も作らない');
  await relay.outside.onSnapshot(CO, 'acme.tickets', { v: 1, returns: true, items: [item] });
  await sync(MIN); await sync(MIN);
  assert.equal(cards.has(key), false, '名乗った出どころの済んだ相手の問いは出さない');
});

// ---- 送れない相手への送信の承認（項目 l・0.15.7・範囲 docs/review/2026-12-07-send-proof-judge-scope.md） ----
// 12-06 の形: 担当が実際には送れない相手（アプリでだけ返信できる窓口）への返信を、送信の承認で出した。相手の名前は公開の試験に書かない
const sendAppr = (id, payload) => ({ id, companyId: CO, type: 'request_board_approval', status: 'pending', payload: { title: `窓口への返信の承認 T-${payload.issue}`, summary: '問い合わせへの返信です。', replyBody: 'お世話になっております。ご連絡ありがとうございます。', ...payload }, requestedByAgentId: 'g1', createdAt: '2026-12-06T00:00:00Z' });
const CFG = { sendableChannelsByCompany: { [CO]: ['Gmail'] }, unsendableTargetsByCompany: { [CO]: ['no-reply@', 'market.example'] } };

test('送れない相手への送信の承認（channel が一覧に無い・宛先が送れない相手）は受信箱に出ず、課題に差し戻される。gmail で普通の宛先の承認は出る', async () => {
  await setup({ sendRulesFor: async id => sendRulesOf(CFG, id) });
  h.issues.push(issue('s1'), issue('s2'), issue('s3'));
  h.approvals.push(sendAppr('a1', { issue: 's1', channel: 'web-form', to: 'support@market.example' }));
  h.approvals.push(sendAppr('a2', { issue: 's2', channel: 'gmail', to: 'no-reply@market.example' }));
  h.approvals.push(sendAppr('a3', { issue: 's3', channel: 'gmail', to: 'taro@example.com' }));
  await sync();
  assert.equal(cards.has('approval:co1:a1'), false, 'web-form（一覧に無い手段）は出ない');
  assert.equal(cards.has('approval:co1:a2'), false, 'gmail でも送れない相手への返信は出ない');
  assert.equal(cards.has('approval:co1:a3'), true, 'gmail で普通の宛先は出る');
  for (const id of ['s1', 's2']) {
    const ret = returnsOn(id);
    assert.equal(ret.length, 1, id);
    assert.match(ret[0].body, /unsendable-target/);
    assert.match(ret[0].body, /この文で送ってよいですか（アプリから／画面から）.*「この文で送る（あなたが送る・送ったら押す）」「直す」「送らない」/);
  }
  assert.equal(returnsOn('s3').length, 0);
  assert.deepEqual((await relay.judgeStatus(CO)).codes, { 'unsendable-target': 2 });
});

test('送信の決まりが設定に無い会社（公開の既定）・決まりが読めない回は、何も止めない', async () => {
  for (const sendRulesFor of [async id => sendRulesOf({}, id), async id => sendRulesOf(CFG, `${id}-other`), async () => { throw new Error('config down'); }]) {
    await setup({ sendRulesFor });
    h.issues.push(issue('s1'));
    h.approvals.push(sendAppr('a1', { issue: 's1', channel: 'web-form', to: 'no-reply@market.example' }));
    await sync();
    assert.equal(cards.has('approval:co1:a1'), true);
    assert.equal(returnsOn('s1').length, 0);
  }
});

test('sendRulesOf: 会社 id ごとの配列を小文字にして返す・無い会社は空', () => {
  assert.deepEqual(sendRulesOf(CFG, CO), { sendableChannels: ['gmail'], unsendableTargets: ['no-reply@', 'market.example'] });
  assert.deepEqual(sendRulesOf({}, CO), { sendableChannels: [], unsendableTargets: [] });
  assert.deepEqual(sendRulesOf({ sendableChannelsByCompany: { [CO]: 'gmail' }, unsendableTargetsByCompany: { [CO]: [' ', 3, 'X.example'] } }, CO), { sendableChannels: [], unsendableTargets: ['x.example'] });
});

test('判定の読み取り障害では新規配信を保留し、以前の合格カードを消さない',async()=>{
  h.issues.push(issue('is1'));
  h.interactions.push(question('q1','is1','発注先を A 社にしますか。',GOOD));
  await sync();
  assert.ok(cards.has(qKey('q1')));
  h.interactions.push(question('q2','is1','心当たりは「ある／ない／不明」のどれですか。',BAD));
  const get=ctx.state.get;
  ctx.state.get=async x=>{if(x.stateKey==='judge')throw Error('offline');return get(x);};
  await sync(MIN); await sync(MIN);
  assert.ok(cards.has(qKey('q1')));
  assert.equal(cards.has(qKey('q2')),false);
});

test('上限到達時は既に出ていた問いでも一度の同期で消し、操作の対象から外す',async()=>{
  h.issues.push(issue('s2',{identifier:'T-30'}));
  h.approvals.push({id:'a2',companyId:CO,type:'request_board_approval',status:'pending',payload:{title:'送信の承認 T-30',to:'b@example.com',deadline:'2026-12-04T06:00:00Z'},requestedByAgentId:'g1',createdAt:'2026-12-03T00:00:00Z'});
  await sync();
  const key=cardKeyOf('approval',CO,'a2');
  assert.ok(cards.has(key));
  const judge=await stateOf('judge');
  judge.roots['issue:s2']={firstAt:clock-25*HOUR,returns:1,lastAt:clock-HOUR};
  await ctx.state.set({scopeKind:'company',scopeId:CO,namespace:'mobile',stateKey:'judge'},judge);
  await sync(MIN);
  assert.equal(cards.has(key),false);
  assert.equal((await stateOf('sent'))[key],undefined);
});
