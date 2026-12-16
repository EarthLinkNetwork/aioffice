// 秘書の気づきの見回り（/tick）の試験。偽の本体（課題・コメント・担当・承認）と、表を真似た記憶の中の store で回す
// 範囲 docs/review/2026-11-21-secretary-awareness-scope.md の作り方の部品 3〜10・保証 4〜6
import test from 'node:test';
import assert from 'node:assert/strict';
import { hostWindow } from './host-list-window.mjs';
import { handleTick, handleStatus } from '../plugins/secretary/src/worker.mjs';
import { singleFlight } from '../plugins/notify/src/lib.mjs';
import { ROUND, ROUND_ORIGIN, PROPOSAL_ORIGIN, NOTICE_ORIGIN, OPEN_ROUND, OLD_HOW, OLD_HOW2, REMIND_ORIGIN, returnedReason } from '../plugins/secretary/src/lib.mjs';

const A = 'company-a', B = 'company-b';
const H = 3600_000;

function fakeStore() {
  const rows = []; let seq = 0;
  return {
    rows,
    add(companyId, r) { rows.push({ id: String(++seq), companyId, state: 'pending', attempts: 0, roundIssueId: null, issueId: '', actorType: 'user', occurredAt: new Date(r.at).toISOString(), ...r }); },
    pending: async c => rows.filter(r => r.companyId === c && r.state === 'pending').map(r => ({ ...r })),
    setState: async (c, ids, state) => { for (const r of rows) if (r.companyId === c && ids.includes(r.id)) r.state = state; },
    send: async (c, ids, rid) => { for (const r of rows) if (r.companyId === c && ids.includes(r.id)) Object.assign(r, { state: 'sent', roundIssueId: rid }); },
    finishRound: async (c, rid) => { for (const r of rows) if (r.companyId === c && r.roundIssueId === rid && r.state === 'sent') r.state = 'done'; },
    failRound: async (c, rid) => { for (const r of rows) if (r.companyId === c && r.roundIssueId === rid && r.state === 'sent') { r.state = 'pending'; r.roundIssueId = null; } },
    setPref: async (c, id, note) => { for (const r of rows) if (r.companyId === c && r.id === String(id)) Object.assign(r, { state: 'pref', note }); },
    prefs: async c => rows.filter(r => r.companyId === c && r.state === 'pref').reverse().slice(0, ROUND.prefN).map(r => ({ note: r.note, at: r.occurredAt })),
    requeue: async c => { for (const r of rows) if (r.companyId === c && r.state === 'dropped') Object.assign(r, { state: 'pending', attempts: 0, roundIssueId: null }); },
    retry: async (c, ids) => { for (const r of rows) if (r.companyId === c && ids.includes(r.id)) { r.attempts++; r.state = r.attempts >= ROUND.maxAttempts ? 'dropped' : 'pending'; } },
    issuesByRuns: async (c, runIds) => rows.filter(r => r.companyId === c && r.kind === 'issue' && runIds.includes(r.runId)).map(r => r.entityId),
    prune: async () => {},
    counts: async c => rows.filter(r => r.companyId === c).reduce((m, r) => ({ ...m, [r.state]: (m[r.state] || 0) + 1 }), {}),
    lastEvent: async c => { const r = rows.filter(x => x.companyId === c).sort((x, y) => Number(y.id) - Number(x.id))[0]; return r ? { id: r.id, at: r.occurredAt } : null; },
  };
}

function fakeHost(t0) {
  let now = t0, n = 0;
  const issues = new Map(), comments = new Map(), approvals = new Map(), state = new Map(), wakeups = [], runs = new Map();
  const agents = new Map([['sec-a', { id: 'sec-a', companyId: A, status: 'idle' }], ['sec-b', { id: 'sec-b', companyId: B, status: 'idle' }]]);
  const deps = {
    now: () => now, flight: singleFlight(), store: fakeStore(),
    state: { get: async k => state.get(`${k.scopeId}|${k.stateKey}`) ?? null, set: async (k, v) => { state.set(`${k.scopeId}|${k.stateKey}`, structuredClone(v)); } },
    agents: { get: async (id, c) => { const a = agents.get(id); return a && a.companyId === c ? a : null; }, list: async ({ companyId }) => [...agents.values()].filter(a => a.companyId === companyId) },
    approvals: { get: async (id, c) => { const a = approvals.get(id); return a && a.companyId === c ? a : null; } },
    issues: {
      list: async ({ companyId, originKind, originId, status, offset, limit }) => hostWindow([...issues.values()].filter(i => i.companyId === companyId && (!originKind || i.originKind === originKind) && (!originId || i.originId === originId) && (!status || (i.status || 'todo') === status)), { limit, offset }),
      get: async (id, c) => { const i = issues.get(id); return i && i.companyId === c ? i : null; },
      create: async x => { const id = `i${++n}`; const i = { id, identifier: `X-${n}`, createdAt: new Date(now).toISOString(), parentId: null, ...x }; issues.set(id, i); return i; },
      update: async (id, patch) => { Object.assign(issues.get(id), patch); return issues.get(id); },
      listComments: async id => comments.get(id) || [],
      createComment: async (id, body) => { const c = { id: `c${++n}`, body, authorType: 'system', createdAt: new Date(now).toISOString() }; comments.set(id, [...(comments.get(id) || []), c]); return c; },
      requestWakeup: async (id, c, o) => { wakeups.push({ id, ...o }); },
      getSubtree: async id => ({ issues: [...issues.values()].filter(i => i.parentId === id) }),
      summaries: { getOrchestration: async ({ issueId }) => ({ runs: runs.get(issueId) || [] }) },
    },
  };
  const addIssue = (c, x) => { const id = x.id || `i${++n}`; issues.set(id, { id, identifier: id.toUpperCase(), companyId: c, title: 't', description: '', createdAt: new Date(now).toISOString(), parentId: null, ...x, id }); return issues.get(id); };
  const addComment = (issueId, x) => { const c = { id: `c${++n}`, createdAt: new Date(now).toISOString(), ...x }; comments.set(issueId, [...(comments.get(issueId) || []), c]); return c; };
  return { deps, issues, comments, approvals, wakeups, runs, agents, addIssue, addComment, advance: d => { now += d; }, get now() { return now; } };
}
const tick = (h, c, sec, extra = {}) => handleTick(h.deps, c, { secretaryAgentId: sec, lang: 'ja', timeZone: 'Asia/Tokyo', ...extra }).then(r => r.body);
const roundsOf = (h, c) => [...h.issues.values()].filter(i => i.companyId === c && i.originKind === ROUND_ORIGIN);
const kidsOf = (h, round) => [...h.issues.values()].filter(i => i.originKind === PROPOSAL_ORIGIN && i.parentId === round.id);
// 子の課題を作れない本体のまね（前の形 = 見回りの課題を確認待ちにする、に戻る事を確かめる）
const noChildren = h => { const create = h.deps.issues.create; h.deps.issues.create = async x => { if (x.originKind === PROPOSAL_ORIGIN) throw new Error('no children'); return create(x); }; };

test('出来事 → 見回りの課題（秘書に・境界の中）→ 提案を取り込む → 人の返事が次の回に入る', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  const bill = h.addIssue(A, { title: '請求書が届いた', description: '支払い期限は 11/30', originKind: 'routine_execution' });
  h.deps.store.add(A, { kind: 'issue', entityId: bill.id, at: h.now });
  const cm = h.addComment(bill.id, { authorType: 'user', authorUserId: 'u1', body: '先方の担当が変わったらしい' });
  h.deps.store.add(A, { kind: 'comment', entityId: cm.id, issueId: bill.id, at: h.now });
  h.approvals.set('ap1', { id: 'ap1', companyId: A, type: 'hire_agent', status: 'pending', payload: { name: '経理' } });
  h.deps.store.add(A, { kind: 'approval', entityId: 'ap1', at: h.now });

  const r1 = await tick(h, A, 'sec-a');
  assert.ok(r1.created, '見回りができる');
  const round = h.issues.get(r1.created.id);
  assert.equal(round.assigneeAgentId, 'sec-a');
  assert.equal(round.originKind, ROUND_ORIGIN);
  assert.match(round.description, /請求書が届いた — 支払い期限は 11\/30/);
  assert.match(round.description, /先方の担当が変わったらしい/);
  assert.match(round.description, /approval hire_agent/);
  assert.match(round.description, /Do not change anything yourself/);
  assert.equal(r1.created.events, 3);

  // 1 時間たつまで次は作らない（開いている）
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: '次' }).id, at: h.now });
  assert.equal((await tick(h, A, 'sec-a')).created, null);

  // 秘書が提案を書いて done にする（in_review は plugin が動かす）
  h.addComment(round.id, { authorType: 'agent', authorAgentId: 'sec-a', body: '1. 期限を確かめる\n```json\n{"proposals":[{"title":"支払い期限の確認","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}],"detail":"11/30","evidence":["X-1"],"deep":true}]}\n```' });
  round.status = 'done';
  const re = h.addComment(round.id, { authorType: 'user', authorUserId: 'u1', body: '1 は役に立った。朝は送らないで' });
  h.deps.store.add(A, { kind: 'comment', entityId: re.id, issueId: round.id, at: h.now });
  h.advance(H);
  const r2 = await tick(h, A, 'sec-a');
  assert.equal(r2.imported, 1);
  assert.equal(round.status, 'done', '見回りの課題は done のまま');
  const kids = kidsOf(h, round);
  assert.equal(kids.length, 1, '提案 1 つ = 子の課題 1 つ');
  assert.deepEqual([kids[0].title, kids[0].status, kids[0].assigneeAgentId, kids[0].originId], ['支払い期限の確認', 'in_review', 'sec-a', `${round.id}:1`]);
  assert.match(kids[0].description, /^## 概要\n11\/30\n\n## 決めてほしい事\n/);
  assert.ok(r2.created, '提案を出した回は次を止めない（N-B1）');
  assert.match(h.issues.get(r2.created.id).description, /1 は役に立った。朝は送らないで/, '人の返事が次の回の本文に入る');
  const st = (await handleStatus(h.deps, A)).body;
  assert.equal(st.deepUsed, 1);
  assert.equal(st.proposals, 1);
  assert.equal(st.done, 3);
  // いちばん新しく受け取った出来事の id（見回りの見張りが、増えなくなったら鳴らす・古い行を消しても減らない）
  assert.ok(/^\d+$/.test(st.lastEventId) && Number(st.lastEventId) >= 3, st.lastEventId);
  assert.ok(Number.isFinite(Date.parse(st.lastEventAt)));
  const empty = (await handleStatus(h.deps, 'no-such-company')).body;
  assert.deepEqual([empty.lastEventId, empty.lastEventAt], [null, null], '出来事の無い会社は null');
});

test('こだま: 見回り・秘書の子の課題・AI のコメント・見張りの課題は渡さない', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  const round = h.addIssue(A, { originKind: ROUND_ORIGIN, status: 'done', title: '前の見回り' });
  const child = h.addIssue(A, { parentId: round.id, createdByAgentId: 'sec-a', title: '秘書が作った' });
  const grand = h.addIssue(A, { parentId: child.id, createdByAgentId: 'other', title: '孫' });
  const watch = h.addIssue(A, { originKind: 'task_watchdog', title: '見張り' });
  const anon = h.addComment(watch.id, { authorType: 'user', body: '名前の無い添え書き' });
  for (const i of [round, child, grand, watch]) h.deps.store.add(A, { kind: 'issue', entityId: i.id, at: h.now });
  h.deps.store.add(A, { kind: 'comment', entityId: anon.id, issueId: watch.id, at: h.now });
  const r = await tick(h, A, 'sec-a');
  assert.equal(r.created, null, '渡す物が残らなければ見回りを作らない');
  assert.equal((await handleStatus(h.deps, A)).body.echo, 5);
});

test('止まった時: 起こし直しは 1 回・2 時間で閉じて出来事を戻す・何回止まっても落とさない・2 回つづいたら持ち主に知らせる（1 つだけ）', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  const i = h.addIssue(A, { title: '何か' });
  h.deps.store.add(A, { kind: 'issue', entityId: i.id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  h.advance(ROUND.wakeAfterMs);
  await tick(h, A, 'sec-a');
  await tick(h, A, 'sec-a');
  assert.equal(h.wakeups.length, 1, '起こし直しは 1 回だけ');
  h.advance(ROUND.staleMs);
  const r2 = await tick(h, A, 'sec-a');
  assert.equal(r2.stalled, 1);
  assert.equal(h.issues.get(r1.created.id).status, 'cancelled');
  assert.ok(r2.created, '戻した出来事で次の回を作る');
  const notices = () => [...h.issues.values()].filter(x => x.originKind === NOTICE_ORIGIN);
  assert.equal(notices().length, 0, '1 回止まっただけでは知らせない');
  for (let n = 0; n < 4; n++) { h.advance(ROUND.staleMs + H); await tick(h, A, 'sec-a'); }
  const st = (await handleStatus(h.deps, A)).body;
  assert.equal(st.dropped, 0, '何回止まっても落とさない');
  assert.equal(st.pending + st.sent, 1, '出来事は残っている');
  assert.ok(st.stalls >= 4);
  assert.equal(notices().length, 1, '知らせは 1 つだけ');
  assert.equal(notices()[0].status, 'in_review');
  assert.match(notices()[0].description, /決めてほしい事/);
});

test('json の無い回は深く調べる分を使い切りとして数える・違反（見回りの子の課題）を数えて次の本文に出す', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  const round = h.issues.get(r1.created.id);
  h.addIssue(A, { parentId: round.id, createdByAgentId: 'sec-a', title: '勝手に作った' });
  h.addComment(round.id, { authorType: 'agent', authorAgentId: 'sec-a', body: 'まとめだけ' });
  round.status = 'done';
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'b' }).id, at: h.now });
  h.advance(H);
  const r2 = await tick(h, A, 'sec-a');
  const st = (await handleStatus(h.deps, A)).body;
  assert.equal(st.deepUsed, ROUND.deepPerDay);
  assert.equal(st.violations, 1);
  assert.match(h.issues.get(r2.created.id).description, /1 task\(s\) created/);
  assert.match(h.issues.get(r2.created.id).description, /no deep investigations left/);
});

test('2 社目に出ない・秘書の id は会社の一致を確かめる・秘書がいなければ作らない', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  const ia = h.addIssue(A, { title: 'A 社の秘密の件' });
  h.deps.store.add(A, { kind: 'issue', entityId: ia.id, at: h.now });
  assert.equal((await tick(h, B, 'sec-b')).created, null, 'B 社には A 社の出来事が無い');
  assert.equal((await tick(h, A, 'sec-b')).created, null, '別の会社の秘書は使わない');
  assert.equal((await tick(h, A, undefined)).created, null);
  h.agents.get('sec-a').status = 'paused';
  assert.equal((await tick(h, A, 'sec-a')).created, null, '止まった秘書（使用量の上限）には渡さない');
  h.agents.get('sec-a').status = 'idle';
  const r = await tick(h, A, 'sec-a');
  assert.ok(r.created);
  h.deps.store.add(B, { kind: 'issue', entityId: h.addIssue(B, { title: 'B 社の件' }).id, at: h.now });
  const rb = await tick(h, B, 'sec-b');
  assert.doesNotMatch(h.issues.get(rb.created.id).description, /A 社の秘密の件/);
  assert.equal(roundsOf(h, B).length, 1);
});

test('提案の課題は自動では閉じない（何日たっても確認待ちに残る）', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  const round = h.issues.get(r1.created.id);
  h.addComment(round.id, { authorType: 'agent', authorAgentId: 'sec-a', body: '```json\n{"proposals":[{"title":"x","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}]}]}\n```' });
  round.status = 'done';
  await tick(h, A, 'sec-a');
  const [kid] = kidsOf(h, round);
  assert.equal(kid.status, 'in_review');
  h.advance(ROUND.closeReviewMs * 5);
  await tick(h, A, 'sec-a');
  assert.equal(kid.status, 'in_review', '提案の課題は、持ち主が決めるまで何日たっても確認待ちに残る');
});

test('子の課題を作れない本体では、前の形（見回りの課題を in_review・2 日で done）に戻る', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  noChildren(h);
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  const round = roundDone(h, r1, '```json\n{"proposals":[{"title":"x","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}]}]}\n```');
  await tick(h, A, 'sec-a');
  assert.equal(round.status, 'in_review');
  assert.equal(kidsOf(h, round).length, 0);
  h.advance(ROUND.closeReviewMs);
  await tick(h, A, 'sec-a');
  assert.equal(round.status, 'done');
});

test('提案の課題: 途中で失敗しても次の見回りで続きから作る・二度作らない・子は自動で閉じない', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  const round = roundDone(h, r1, '```json\n{"proposals":[{"title":"p1","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}],"ask":"q1","recommend":"r1","why":"w1"},{"title":"p2","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}]},{"title":"p3","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}]}]}\n```');
  const create = h.deps.issues.create; let n = 0;
  h.deps.issues.create = async x => { if (x.originKind === PROPOSAL_ORIGIN && ++n >= 2) throw new Error('busy'); return create(x); };
  await tick(h, A, 'sec-a');
  assert.equal(kidsOf(h, round).length, 1, '1 つ目だけできた');
  assert.equal(round.status, 'done', '1 つでもできていれば前の形に戻さない');
  h.deps.issues.create = create;
  await tick(h, A, 'sec-a');
  await tick(h, A, 'sec-a');
  assert.deepEqual(kidsOf(h, round).map(k => k.title).sort(), ['p1', 'p2', 'p3'], '続きから作り、二度作らない');
  assert.equal((await handleStatus(h.deps, A)).body.proposals, 3);
  // 持ち主が進めた子（todo）も、触っていない子（確認待ち）も、2 日たっても閉じない
  const [k1] = kidsOf(h, round); k1.status = 'todo';
  h.advance(ROUND.closeReviewMs);
  await tick(h, A, 'sec-a');
  assert.equal(k1.status, 'todo');
  assert.equal(kidsOf(h, round).filter(k => k.status === 'in_review').length, 2);
  assert.equal(kidsOf(h, round).filter(k => k.status === 'done').length, 0);
});

test('skipWait は間隔だけを飛ばす（開いた回・1 日の上限は残る）', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'b' }).id, at: h.now });
  assert.equal((await tick(h, A, 'sec-a', { skipWait: true })).created, null, '開いた回があれば作らない');
  const round = h.issues.get(r1.created.id);
  h.addComment(round.id, { authorType: 'agent', authorAgentId: 'sec-a', body: '```json\n{"proposals":[]}\n```' });
  round.status = 'done';
  assert.equal((await tick(h, A, 'sec-a')).created, null, 'skipWait が無ければ 60 分待つ');
  assert.ok((await tick(h, A, 'sec-a', { skipWait: true })).created);
});

// ---- 独立レビュー（PR #100）の指摘の試験 ----
const roundDone = (h, r, body = '```json\n{"proposals":[]}\n```') => { const round = h.issues.get(r.created.id); h.addComment(round.id, { authorType: 'agent', authorAgentId: 'sec-a', body }); round.status = 'done'; return round; };

test('P2-2・P3-4: 返事は表に残り、10 回より後の回にも入る・見回りの子の課題への返事も返事', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  const round1 = roundDone(h, r1);
  const child = h.addIssue(A, { parentId: round1.id, createdByAgentId: 'sec-a', title: '提案 1 の下書き' });
  const re1 = h.addComment(round1.id, { authorType: 'user', authorUserId: 'u1', body: 'REACT-ROOT' });
  const re2 = h.addComment(child.id, { authorType: 'user', authorUserId: 'u1', body: 'REACT-CHILD' });
  h.deps.store.add(A, { kind: 'comment', entityId: re1.id, issueId: round1.id, at: h.now });
  h.deps.store.add(A, { kind: 'comment', entityId: re2.id, issueId: child.id, at: h.now });
  let last = null;
  for (let k = 0; k < 12; k++) {
    h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: `e${k}` }).id, at: h.now });
    h.advance(H);
    last = await tick(h, A, 'sec-a');
    assert.ok(last.created, `回 ${k}`);
    roundDone(h, last);
  }
  const body = h.issues.get(last.created.id).description;
  assert.match(body, /REACT-ROOT/, '12 回後でも返事が入る');
  assert.match(body, /REACT-CHILD/, '見回りの子の課題への返事も入る');
  assert.equal((await handleStatus(h.deps, A)).body.prefs, 2);
});

test('P2-3: 見回りの run が作った課題は、見回りの下でなくても違反に数える', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  h.runs.set(r1.created.id, [{ id: 'run-1', agentId: 'sec-a', startedAt: new Date(h.now).toISOString() }]);
  const top = h.addIssue(A, { title: '勝手に作った（最上位）', createdByAgentId: 'sec-a' });
  h.deps.store.add(A, { kind: 'issue', entityId: top.id, runId: 'run-1', at: h.now });
  roundDone(h, r1);
  h.advance(H);
  await tick(h, A, 'sec-a');
  assert.equal((await handleStatus(h.deps, A)).body.violations, 1);
});

test('P3-2: 読み直しの一時の失敗はこだまにせず残す（累計 20 回で落ち・後ろの出来事を止めない）', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  const i = h.addIssue(A, { title: 'a' });
  h.deps.store.add(A, { kind: 'issue', entityId: i.id, at: h.now });
  const get = h.deps.issues.get;
  h.deps.issues.get = async () => { throw new Error('host busy'); };
  assert.equal((await tick(h, A, 'sec-a')).created, null);
  const st = (await handleStatus(h.deps, A)).body;
  assert.equal(st.pending, 1, '残す');
  assert.equal(st.echo, 0, 'こだまにしない');
  h.deps.issues.get = get;
  assert.ok((await tick(h, A, 'sec-a')).created, '読めるようになれば渡す');
  // 読めない行が先頭に 60 件居座っても、累計 20 回で落ちて、後ろの読める出来事が渡る
  const g = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  for (let n = 0; n < ROUND.maxEvents; n++) g.deps.store.add(A, { kind: 'issue', entityId: `bad-${n}`, at: g.now });
  g.deps.store.add(A, { kind: 'issue', entityId: g.addIssue(A, { title: '読める件' }).id, at: g.now });
  const get2 = g.deps.issues.get;
  g.deps.issues.get = async (id, c) => { if (String(id).startsWith('bad-')) throw new Error('broken row'); return get2(id, c); };
  let made = null;
  for (let n = 0; n < ROUND.maxAttempts + 2 && !made; n++) made = (await tick(g, A, 'sec-a')).created;
  assert.equal(made?.events, 1, '後ろの読める出来事が渡る');
  assert.equal((await handleStatus(g.deps, A)).body.dropped, ROUND.maxEvents);
});

test('落とさない: 30 時間前の出来事も渡す・秘書を置いていない会社だけは 24 時間で落とす（1 回だけ id が渡らない回では落とさない）・止めてある秘書の会社は落とさず、事情つきで知らせる', async () => {
  const t0 = Date.parse('2026-11-21T00:00:00Z');
  const h = fakeHost(t0);
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: '古い件' }).id, at: t0 - 30 * H });
  const r = await tick(h, A, 'sec-a');
  assert.equal(r.created?.events, 1, '30 時間前の出来事を渡す');
  assert.equal((await handleStatus(h.deps, A)).body.dropped, 0);
  // 秘書の id が渡らない会社
  h.deps.store.add(B, { kind: 'issue', entityId: h.addIssue(B, { title: '古い' }).id, at: t0 - 30 * H });
  h.deps.store.add(B, { kind: 'issue', entityId: h.addIssue(B, { title: '新しい' }).id, at: t0 - H });
  await handleTick(h.deps, B, { lang: 'ja', timeZone: 'Asia/Tokyo' });
  const sb = (await handleStatus(h.deps, B)).body;
  assert.equal(sb.dropped, 1); assert.equal(sb.pending, 1);
  // 秘書を置いてある会社に、id の無い呼び出しが 1 回来ても落とさない（次も無ければ落とす）
  const C = 'co-c'; h.agents.set('sec-c', { id: 'sec-c', companyId: C, status: 'paused' });
  h.deps.store.add(C, { kind: 'issue', entityId: h.addIssue(C, { title: '止めてある会社の古い件' }).id, at: t0 - 30 * H });
  const rc = await tick(h, C, 'sec-c');
  assert.equal(rc.created, null, '止めてある秘書には渡さない');
  const nc = [...h.issues.values()].filter(x => x.companyId === C && x.originKind === NOTICE_ORIGIN);
  assert.equal(nc.length, 1, '24 時間より古い出来事がたまっているので知らせる');
  assert.match(nc[0].description, /秘書の担当は止めてあります/);
  await handleTick(h.deps, C, { lang: 'ja', timeZone: 'Asia/Tokyo' });
  assert.equal((await handleStatus(h.deps, C)).body.dropped, 0, 'id が 1 回渡らなかっただけでは落とさない');
  await handleTick(h.deps, C, { lang: 'ja', timeZone: 'Asia/Tokyo' });
  assert.equal((await handleStatus(h.deps, C)).body.dropped, 1, '続けて渡らなければ、秘書を置いていない会社として落とす');
});

test('知らせ: 開いた知らせがある間は作らない・閉じて 24 時間たてばまた作る・作れなくても見回りは作り、1 時間あけて試す・答えたら数を戻す', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  const notices = () => [...h.issues.values()].filter(x => x.companyId === A && x.originKind === NOTICE_ORIGIN);
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: '何か' }).id, at: h.now });
  await tick(h, A, 'sec-a');
  // 知らせを作れない本体: 2 回止まっても知らせは無いが、見回りは作り続ける
  const create = h.deps.issues.create; let tries = 0;
  h.deps.issues.create = async x => { if (x.originKind === NOTICE_ORIGIN) { tries++; throw new Error('no notice'); } return create(x); };
  h.advance(ROUND.staleMs + H); await tick(h, A, 'sec-a');
  h.advance(ROUND.staleMs + H); const r3 = await tick(h, A, 'sec-a');
  assert.ok(r3.created, '知らせを作れなくても見回りは作る');
  assert.equal(notices().length, 0); assert.equal(tries, 2, '確認待ちと backlog の両方を試した');
  assert.match((await handleStatus(h.deps, A)).body.noticeError, /no notice/);
  // 渡していない出来事がある回でも、1 時間の内は試さない・1 時間あけば試す
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: '後から来た件' }).id, at: h.now });
  await tick(h, A, 'sec-a');
  assert.equal(tries, 2, '作れなかった後は、毎回は試さない');
  h.advance(ROUND.noticeRetryMs); await tick(h, A, 'sec-a');
  assert.equal(tries, 4, '1 時間あけてもう一度試す');
  // backlog では作れるが確認待ちへ動かせない本体: 1 つ作ったら「作れた」として、増やさない
  const update = h.deps.issues.update;
  h.deps.issues.create = async x => { if (x.originKind === NOTICE_ORIGIN && x.status === 'in_review') throw new Error('422'); return create(x); };
  h.deps.issues.update = async (id, patch, c) => { if (h.issues.get(id)?.originKind === NOTICE_ORIGIN) throw new Error('cannot move'); return update(id, patch, c); };
  h.advance(ROUND.noticeRetryMs); await tick(h, A, 'sec-a');
  for (let n = 0; n < 30; n++) { h.advance(ROUND.noticeRetryMs); await tick(h, A, 'sec-a'); }
  assert.equal(notices().length, 1, '動かせなくても 1 つだけ');
  assert.match((await handleStatus(h.deps, A)).body.noticeError, /not moved to in_review/, '動かせなかった事を状態に出す');
  notices()[0].status = 'done'; h.deps.issues.update = update;
  const before = notices().length;
  // 確認待ちでは作れないが backlog なら作れる本体
  h.deps.issues.create = async x => { if (x.originKind === NOTICE_ORIGIN && x.status === 'in_review') throw new Error('422'); return create(x); };
  // 次に試すのは、間隔（1 時間）があいた後で、渡していない出来事がある回（ここでは次に見回りが止まって出来事が戻った回）
  for (let n = 0; n < 12 && notices().length === before; n++) { h.advance(ROUND.staleMs + H); await tick(h, A, 'sec-a'); }
  assert.equal(notices().length, before + 1); assert.equal(notices().at(-1).status, 'in_review', 'backlog で作ってから確認待ちへ');
  assert.equal((await handleStatus(h.deps, A)).body.noticeError, null);
  h.deps.issues.create = create;
  // 開いた知らせがある間は、24 時間たっても 2 つ目を作らない
  for (let n = 0; n < 9; n++) { h.advance(ROUND.staleMs + H); await tick(h, A, 'sec-a'); }
  assert.equal(notices().length, before + 1);
  // 持ち主が閉じた後、まだ止まっていれば 24 時間あけてもう 1 つ
  notices().at(-1).status = 'done';
  for (let n = 0; n < 9; n++) { h.advance(ROUND.staleMs + H); await tick(h, A, 'sec-a'); }
  assert.equal(notices().length, before + 2);
  assert.ok((await handleStatus(h.deps, A)).body.stallStreak >= 2);
  // 秘書が答えたら、続けて止まった数は 0 に戻る
  const open = roundsOf(h, A).find(x => OPEN_ROUND.has(x.status || 'todo'));
  assert.ok(open, '開いた見回りがある');
  h.addComment(open.id, { authorType: 'agent', authorAgentId: 'sec-a', body: '```json\n{"proposals":[]}\n```' }); open.status = 'done';
  await tick(h, A, 'sec-a');
  const st = (await handleStatus(h.deps, A)).body;
  assert.equal(st.stallStreak, 0); assert.equal(st.dropped, 0);
});

test('表の SQL: 見回りの失敗は pending に戻すだけ（数えない・落とさない）・読み直しの失敗は累計 maxAttempts で落ち', async () => {
  const { dbStore } = await import('../plugins/secretary/src/worker.mjs');
  const seen = [];
  const store = dbStore({ namespace: 'ns', execute: async (q, p) => { seen.push(q); }, query: async () => [] });
  await store.failRound(A, 'r1');
  assert.match(seen[0], /SET state = 'pending', round_issue_id = NULL/);
  assert.ok(!/dropped|attempts/.test(seen[0]), '見回りの失敗では数えず、落とさない');
  await store.retry(A, ['1']);
  assert.ok(seen[1].includes(`attempts + 1 >= ${ROUND.maxAttempts} THEN 'dropped'`));
  assert.equal(ROUND.maxAttempts, 20);
  await store.prune(A, Date.now());
  assert.ok(!/'pending'/.test(seen[2]), '掃除は pending を消さない');
});

test('P3-1: 1 つの回の失敗で見回り全体を止めない・取り込みを二度数えない', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  roundDone(h, r1, '```json\n{"proposals":[{"title":"x","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}]}]}\n```');
  noChildren(h);
  const update = h.deps.issues.update;
  h.deps.issues.update = async () => { throw new Error('update failed'); };
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'b' }).id, at: h.now });
  h.advance(H);
  const r2 = await tick(h, A, 'sec-a');
  assert.equal(r2.imported, 1);
  assert.ok(r2.created, '失敗しても次の回は作る');
  h.deps.issues.update = update;
  await tick(h, A, 'sec-a');
  const st = (await handleStatus(h.deps, A)).body;
  assert.equal(st.proposals, 1, '二度数えない');
  assert.equal(st.errors, 2, '子の課題の失敗と、前の形への移しの失敗');
});

test('P2-1: 表は承認の作成と判断を別の行にする（一意は種類と時刻まで）', async () => {
  const { dbStore } = await import('../plugins/secretary/src/worker.mjs');
  const calls = [];
  const db = { namespace: 'ns', execute: async (sql, args) => { calls.push([sql, args]); return { rowCount: 1 }; }, query: async () => [] };
  await dbStore(db).addEvent({ companyId: A, kind: 'approval', eventType: 'approval.decided', entityId: 'ap1', occurredAt: '2026-11-21T00:00:00Z', actorType: 'user' });
  assert.match(calls[0][0], /ON CONFLICT \(company_id, event_type, entity_id, occurred_at\)/);
  assert.equal(calls[0][1][2], 'approval.decided');
});

test('再レビュー P3: in_review への移しと 2 日の done は失敗しても次の見回りでやり直す・止まった回は出来事を先に戻す・一覧が読めなければ作らない', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  const round = roundDone(h, r1, '```json\n{"proposals":[{"title":"x","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}]}]}\n```');
  noChildren(h);
  const update = h.deps.issues.update;
  h.deps.issues.update = async () => { throw new Error('busy'); };
  await tick(h, A, 'sec-a');
  assert.equal(round.status, 'done');
  h.deps.issues.update = update;
  await tick(h, A, 'sec-a');
  assert.equal(round.status, 'in_review', '次の見回りで in_review に');
  h.advance(ROUND.closeReviewMs);
  h.deps.issues.update = async () => { throw new Error('busy'); };
  await tick(h, A, 'sec-a');
  h.deps.issues.update = update;
  await tick(h, A, 'sec-a');
  assert.equal(round.status, 'done', '2 日の done もやり直す');

  // 止まった回: コメントが失敗しても出来事は戻っている
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'b' }).id, at: h.now });
  h.advance(H);
  const r2 = await tick(h, A, 'sec-a');
  h.advance(ROUND.staleMs);
  const cc = h.deps.issues.createComment;
  h.deps.issues.createComment = async () => { throw new Error('busy'); };
  const list = h.deps.issues.list;
  await tick(h, A, 'sec-a');
  h.deps.issues.createComment = cc;
  assert.equal(h.deps.store.rows.filter(r => r.roundIssueId === r2.created.id && r.state === 'sent').length, 0, '出来事は sent のまま残らない');

  // 一覧が読めなければ見回り全体を失敗にする（2 つ目を作らない）
  h.deps.issues.list = async () => { throw new Error('list down'); };
  await assert.rejects(() => tick(h, A, 'sec-a'));
  h.deps.issues.list = list;
});

test('再レビュー 2 回目: 止まった回の閉じはやり直す・2 日の done は 3 回であきらめる・一覧の失敗は理由を残す', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  const round = h.issues.get(r1.created.id);
  h.advance(ROUND.staleMs + H);
  const cc = h.deps.issues.createComment;
  h.deps.issues.createComment = async () => { throw new Error('busy'); };
  await tick(h, A, 'sec-a');
  assert.notEqual(round.status, 'cancelled');
  h.deps.issues.createComment = cc;
  await tick(h, A, 'sec-a');
  assert.equal(round.status, 'cancelled', '次の見回りで閉じる');

  const r = h.addIssue(A, { originKind: ROUND_ORIGIN, status: 'in_review', title: '古い回', createdAt: new Date(h.now - 3 * 24 * H).toISOString() });
  const update = h.deps.issues.update;
  let calls = 0;
  h.deps.issues.update = async (id, patch, c) => { if (id === r.id) { calls++; throw new Error('422'); } return update(id, patch, c); };
  for (let k = 0; k < 6; k++) await tick(h, A, 'sec-a');
  assert.equal(calls, 3, '3 回であきらめる');
  h.deps.issues.update = update;

  const list = h.deps.issues.list;
  h.deps.issues.list = async () => { throw new Error('list down'); };
  await assert.rejects(() => tick(h, A, 'sec-a'));
  h.deps.issues.list = list;
  assert.match((await handleStatus(h.deps, A)).body.lastError, /list down/);
});

test('設計 2.7: 招いた人（ownerUserIds でも課題の宛先でもない人）のコメントは持ち主の返事にしない', async () => {
  const h = fakeHost(Date.parse('2026-11-24T00:00:00Z'));
  h.deps.cfgOf = async () => ({ ownerUserIds: ['owner-1', 'local-board'] });
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
  const r1 = await tick(h, A, 'sec-a');
  const round1 = roundDone(h, r1);
  const mine = h.addComment(round1.id, { authorType: 'user', authorUserId: 'owner-1', body: 'OWNER-SAYS' });
  const theirs = h.addComment(round1.id, { authorType: 'user', authorUserId: 'member-9', body: 'MEMBER-SAYS' });
  h.deps.store.add(A, { kind: 'comment', entityId: mine.id, issueId: round1.id, at: h.now });
  h.deps.store.add(A, { kind: 'comment', entityId: theirs.id, issueId: round1.id, at: h.now });
  h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'b' }).id, at: h.now });
  h.advance(H);
  const r2 = await tick(h, A, 'sec-a');
  const body = h.issues.get(r2.created.id).description;
  assert.match(body, /OWNER-SAYS/, '持ち主の返事は入る');
  assert.doesNotMatch(body, /MEMBER-SAYS/, '招いた人のコメントは持ち主の返事にしない');
  assert.equal((await handleStatus(h.deps, A)).body.prefs, 1);
});

test('独立レビュー 2026-11-24: 続きの検索が 1 回落ちても前の形に戻さない・後ろの提案を止めない・backlog の子を拾う・返事だけ落ちた作成で二度作らない・確認待ちの子は古くても閉じない', async () => {
  const setup = async json => {
    const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
    h.deps.store.add(A, { kind: 'issue', entityId: h.addIssue(A, { title: 'a' }).id, at: h.now });
    const r1 = await tick(h, A, 'sec-a');
    return { h, round: roundDone(h, r1, '```json\n' + json + '\n```') };
  };
  const three = '{"proposals":[{"title":"p1","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}]},{"title":"p2","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}]},{"title":"p3","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}]}]}';
  // 1. 2 番だけ失敗 → 1・3 はできる。次の見回りの最初の検索が落ちても、見回りの課題は done のまま。その次で 2 もできる
  { const { h, round } = await setup(three);
    const create = h.deps.issues.create, list = h.deps.issues.list; let fail = true;
    h.deps.issues.create = async x => { if (fail && x.title === 'p2') throw new Error('busy'); return create(x); };
    await tick(h, A, 'sec-a');
    assert.deepEqual(kidsOf(h, round).map(k => k.title).sort(), ['p1', 'p3'], '失敗した提案の後ろも作る');
    let once = true;
    h.deps.issues.list = async q => { if (q.originId && once) { once = false; throw new Error('list down'); } return list(q); };
    await tick(h, A, 'sec-a');
    assert.equal(round.status, 'done', '子がある回は前の形に戻さない');
    fail = false; h.deps.issues.list = list;
    await tick(h, A, 'sec-a');
    assert.deepEqual(kidsOf(h, round).map(k => k.title).sort(), ['p1', 'p2', 'p3']); }
  // 2. 確認待ちで作れない本体: backlog で作り、動かすのが失敗しても次の見回りで確認待ちになる（見回りの課題は done のまま）
  { const { h, round } = await setup('{"proposals":[{"title":"p1","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}]}]}');
    const create = h.deps.issues.create, update = h.deps.issues.update;
    h.deps.issues.create = async x => { if (x.originKind === PROPOSAL_ORIGIN && x.status === 'in_review') throw new Error('422'); return create(x); };
    h.deps.issues.update = async () => { throw new Error('busy'); };
    await tick(h, A, 'sec-a');
    assert.deepEqual(kidsOf(h, round).map(k => k.status), ['backlog']); assert.equal(round.status, 'done');
    h.deps.issues.update = update;
    await tick(h, A, 'sec-a');
    assert.deepEqual(kidsOf(h, round).map(k => k.status), ['in_review']); }
  // 3. 本体では作れていたが返事だけ落ちた: 探し直して二度作らない
  { const { h, round } = await setup('{"proposals":[{"title":"p1","options":[{"label":"やる","effect":"進める","recommended":true},{"label":"やらない","effect":"閉じる"}]}]}');
    const create = h.deps.issues.create;
    h.deps.issues.create = async x => { const made = await create(x); if (x.originKind === PROPOSAL_ORIGIN) throw new Error('timeout'); return made; };
    await tick(h, A, 'sec-a');
    assert.equal(kidsOf(h, round).length, 1); }
  // 4. 確認待ちの子は、古くても数が多くても自動では閉じない
  { const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
    for (let i = 0; i < 130; i++) h.addIssue(A, { title: `new${i}`, status: 'in_review', originKind: PROPOSAL_ORIGIN, createdAt: new Date(h.now).toISOString() });
    const old = Array.from({ length: 30 }, (_, i) => h.addIssue(A, { title: `old${i}`, status: 'in_review', originKind: PROPOSAL_ORIGIN, createdAt: new Date(h.now - ROUND.closeReviewMs - 1000).toISOString() }));
    await tick(h, A, 'sec-a');
    assert.equal(old.filter(k => k.status === 'in_review').length, 30);
    assert.equal([...h.issues.values()].filter(k => k.title.startsWith('new') && k.status === 'in_review').length, 130); }
});

test('落ちた出来事を戻す: requeueDropped の回だけ・その会社の落ちだけを pending に戻して渡す', async () => {
  const h = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  const a = h.addIssue(A, { title: '落ちていた件' }), b = h.addIssue(B, { title: 'B 社の落ち' });
  h.deps.store.add(A, { kind: 'issue', entityId: a.id, at: h.now }); h.deps.store.add(B, { kind: 'issue', entityId: b.id, at: h.now });
  for (const r of h.deps.store.rows) Object.assign(r, { state: 'dropped', attempts: 2 });
  assert.equal((await tick(h, A, 'sec-a')).created, null, '普通の回では戻さない');
  const r = await tick(h, A, 'sec-a', { requeueDropped: true });
  assert.equal(r.requeued, 1);
  assert.equal(r.created?.events, 1, '戻した出来事を渡す');
  assert.equal(h.deps.store.rows.find(x => x.companyId === B).state, 'dropped', '別の会社の落ちは触らない');
  assert.equal((await tick(h, A, 'sec-a', { requeueDropped: true })).requeued, 0);
  assert.equal(h.deps.store.rows.find(x => x.companyId === A).attempts, 0, '数え直し');
  // 24 時間より古い落ちを戻した回は、知らせを作らない
  const g = fakeHost(Date.parse('2026-11-21T00:00:00Z'));
  g.deps.store.add(A, { kind: 'issue', entityId: g.addIssue(A, { title: '3 日前の落ち' }).id, at: g.now - 72 * H });
  g.deps.store.rows[0].state = 'dropped';
  const rg = await tick(g, A, 'sec-a', { requeueDropped: true });
  assert.equal(rg.requeued, 1); assert.equal(rg.created?.events, 1); assert.equal(rg.notice, undefined);
  assert.equal([...g.issues.values()].filter(x => x.originKind === NOTICE_ORIGIN).length, 0);
  const { dbStore } = await import('../plugins/secretary/src/worker.mjs');
  const seen = []; const store = dbStore({ namespace: 'ns', execute: async (q, p) => { seen.push([q, p]); }, query: async () => [] });
  await store.requeue(A);
  assert.match(seen[0][0], /SET state = 'pending', attempts = 0, round_issue_id = NULL.*WHERE company_id = \$1 AND state = 'dropped'/);
  assert.deepEqual(seen[0][1], [A]);
});

// 仕様 docs/design/2026-12-03-secretary-reach-user.md 作るもの 1: 確認待ちの提案に答えられる問いを付ける
// 本体の問いの様子を真似る: idempotencyKey が同じなら既にある物を返す
const withQuestions = (h, { fail = () => false } = {}) => {
  const qs = new Map(); const calls = [];
  h.deps.cfgOf = async () => ({ ownerUserIds: ['owner-1', 'local-board'] });
  h.deps.issues.listInteractions = async id => qs.get(id) || [];
  h.deps.issues.createInteraction = async (issueId, x, c) => {
    if (fail(issueId)) throw new Error('busy');
    calls.push({ issueId, x, c });
    const have = (qs.get(issueId) || []).find(q => q.idempotencyKey === x.idempotencyKey);
    if (have) return have;
    const q = { id: `q${calls.length}`, kind: x.kind, payload: x.payload, idempotencyKey: x.idempotencyKey, status: 'pending', createdAt: new Date(h.now).toISOString() }; qs.set(issueId, [...(qs.get(issueId) || []), q]); return q;
  };
  return { qs, calls };
};
test('提案に問いを 1 つ付ける（本文の選択肢・持ち主宛て・担当を起こす・コメントで消えない）・前からある提案にも付け、問いがある間は付けない', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const { calls } = withQuestions(h);
  const old = h.addIssue(A, { title: '株引換を申し込むか', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1',
    description: '## 概要\n期限は 12/10\n\n## 決めてほしい事\n申し込むかどうか。\n\n## 選択肢\n- 申し込む — 12/10 までに申し込みの手続きをする（推奨）\n- 申し込まない — 何もせず閉じる\n\n## 私なら\n申し込む\n\n## 進め方\n…' });
  h.addIssue(A, { title: '済んだ提案', status: 'done', originKind: PROPOSAL_ORIGIN, originId: 'r0:2' });
  h.addIssue(B, { title: '別の会社の提案', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'rb:1' });
  const r1 = await tick(h, A, 'sec-a');
  assert.equal(r1.asked, 1, '開いた提案 1 つにだけ付ける（閉じた物・別の会社の物には付けない）');
  assert.deepEqual([calls[0].issueId, calls[0].c], [old.id, A]);
  const q = calls[0].x;
  assert.deepEqual([q.kind, q.resolverPolicy, q.continuationPolicy, q.addresseeUserId, q.idempotencyKey, q.payload.supersedeOnUserComment], ['ask_user_questions', 'human_only', 'wake_assignee', 'owner-1', 'r0:1:q', false]);
  const qq = q.payload.questions[0];
  assert.equal(qq.prompt, '申し込むかどうか。');
  assert.deepEqual(qq.options.map(o => [o.id, o.label, o.description || '', !!o.freeText]), [['o1', '申し込む（推奨）', '12/10 までに申し込みの手続きをする', false], ['o2', '申し込まない', '何もせず閉じる', false], ['other', 'どれでもない（文で答える）', '', true]], '選択肢は本文の節から・決め打ちの 2 択は作らない');
  assert.equal(r1.rewrite, undefined, '書いた選択肢のある提案は書き直しに載せない');
  h.advance(H);
  const r2 = await tick(h, A, 'sec-a');
  assert.equal(r2.asked, undefined, '答えを待つ問いがある間は付けない');
  assert.equal(calls.length, 1);
});

test('担当が別の key で問うた提案には、答え待ちでも答えた後でも重ねて付けない（codex P2）', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const { qs, calls } = withQuestions(h);
  const a = h.addIssue(A, { title: 'a', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1' });
  const b = h.addIssue(A, { title: 'b', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:2' });
  qs.set(a.id, [{ id: 'qa', idempotencyKey: 'agent-own-1', status: 'pending' }]);
  qs.set(b.id, [{ id: 'qb', idempotencyKey: null, status: 'answered' }]);
  const r = await tick(h, A, 'sec-a');
  assert.equal(r.asked, undefined);
  assert.equal(calls.length, 0);
});

test('問いの宛先は設定の askUserId（持ち主の中の人だけ）・無ければ持ち主の先頭（持ち主が 2 人の会社で、別の持ち主宛てになった 12-03）', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const { calls } = withQuestions(h);
  h.deps.cfgOf = async () => ({ ownerUserIds: ['XAf8-owner-a', 'zbVb-owner-b'], askUserId: 'zbVb-owner-b' });
  h.addIssue(A, { title: 'a', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1' });
  await tick(h, A, 'sec-a');
  assert.equal(calls[0].x.addresseeUserId, 'zbVb-owner-b');
  const h2 = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const w2 = withQuestions(h2);
  h2.deps.cfgOf = async () => ({ ownerUserIds: ['XAf8-owner-a'], askUserId: 'outsider' });
  h2.addIssue(A, { title: 'a', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1' });
  await tick(h2, A, 'sec-a');
  assert.equal(w2.calls[0].x.addresseeUserId, 'XAf8-owner-a', '持ち主の一覧に無い人には出さない');
});

test('進め方の文: 答えなしで終わった問いでは閉じないと書き、問いが付いている提案の本文も新しい文に書き換える（12-03 に取り消しで 3 件を閉じた）', async () => {
  const { CASE_H } = await import('../plugins/secretary/src/lib.mjs');
  assert.match(CASE_H.ja.howText, /答えなしで終わった（取り消し・skip・期限切れ）時は、閉じず/);
  assert.match(CASE_H.en.howText, /without an answer \(cancelled, skipped or expired\), do not close the task/);
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const { qs, calls } = withQuestions(h);
  const a = h.addIssue(A, { title: 'a', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1', description: `## 進め方\n${OLD_HOW2.ja}` });
  qs.set(a.id, [{ id: 'q0', idempotencyKey: 'r0:1:q', status: 'pending' }]);
  await tick(h, A, 'sec-a');
  assert.equal(calls.length, 0, '問いがある間は付けない');
  assert.ok(h.issues.get(a.id).description.includes(CASE_H.ja.howText), '本文は新しい文になる');
});

test('進め方の文の書き換え: 決まった前の版に当たらない秘書の文も今の文にし、ほかの行・後ろに足した文・改行の形は変えない（12-03 に CMP-2078〜2080 が残った・独立レビュー r1）', async () => {
  const { CASE_H, refreshHow } = await import('../plugins/secretary/src/lib.mjs');
  const J = CASE_H.ja.howText, E = CASE_H.en.howText;
  const old = 'これは秘書の見回りの提案の 1 つです。持ち主がこの課題のコメントで進めるよう頼んだら、この 1 件を行い、結果をここに書いてください。';
  const cases = [
    [`## 概要\n期限は 12/10\n\n## 進め方\n${old}\n\n## 根拠\n- a\n`, `## 概要\n期限は 12/10\n\n## 進め方\n${J}\n\n## 根拠\n- a\n`],
    [`## 進め方\n${old}\n# Notes\nkeep me\n`, `## 進め方\n${J}\n# Notes\nkeep me\n`],
    [`## 進め方\n${old}\n\n---\n結果: 申し込んだ\n`, `## 進め方\n${J}\n\n---\n結果: 申し込んだ\n`],
    [`## 進め方\n${old}\n### 詳細\nkeep?\n`, `## 進め方\n${J}\n### 詳細\nkeep?\n`],
    [`## 進め方\n${old}\n\`\`\`\n## 根拠\n\`\`\`\ntail\n`, `## 進め方\n${J}\n\`\`\`\n## 根拠\n\`\`\`\ntail\n`],
    [`## 概要\r\nx\r\n\r\n## 進め方\r\n${old}\r\n\r\n## 根拠\r\n- a\r\n`, `## 概要\r\nx\r\n\r\n## 進め方\r\n${J}\r\n\r\n## 根拠\r\n- a\r\n`],
    [`## 進め方\n${old}\n## 進め方\n${old}\n`, `## 進め方\n${J}\n## 進め方\n${J}\n`],
    ['## How to proceed\nThis is one proposal from the secretary\'s round. old', `## How to proceed\n${E}`],
    ['## 進め方\n持ち主のメモ: 先に電話する\n', '## 進め方\n持ち主のメモ: 先に電話する\n'],
    ['## 概要\nx', '## 概要\nx'],
  ];
  for (const [inp, want] of cases) {
    const d = refreshHow(inp);
    assert.equal(d, want, inp.slice(0, 40));
    assert.equal(refreshHow(d), d, '2 度目は変えない');
  }
});

test('進め方の文の書き換え: 英語と、さらに前の版の文も最新の文になり、2 度目は変えない（独立レビュー P3）', async () => {
  const { CASE_H, refreshHow } = await import('../plugins/secretary/src/lib.mjs');
  for (const l of ['en', 'ja']) for (const o of [OLD_HOW[l], OLD_HOW2[l]]) {
    const d = refreshHow(`## ${CASE_H[l].how}\n${o}`);
    assert.equal(d, `## ${CASE_H[l].how}\n${CASE_H[l].howText}`, l);
    assert.equal(refreshHow(d), d, '2 度目は変えない');
    // 別の節に引用した古い文は変えない（codex P2）
    const quoted = `## ${CASE_H[l].how}\n${CASE_H[l].howText}\n\n## Notes\n> ${o}\n`;
    assert.equal(refreshHow(quoted), quoted, `${l}: 引用は残す`);
  }
});

test('答えなしで終わった問い（コメント・skip・期限切れ）は新しい key で付け直し、答えた問いには付けない', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const { qs, calls } = withQuestions(h);
  const a = h.addIssue(A, { title: 'a', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1' });
  const b = h.addIssue(A, { title: 'b', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:2' });
  await tick(h, A, 'sec-a');
  qs.get(a.id)[0].status = 'expired';
  qs.get(b.id)[0].status = 'answered';
  h.advance(H);
  const r = await tick(h, A, 'sec-a');
  assert.equal(r.asked, 1);
  assert.deepEqual(calls.slice(2).map(c => [c.issueId, c.x.idempotencyKey]), [[a.id, 'r0:1:q:1']]);
});

test('問いを作れなかった提案は、次の見回りでもう一度付ける・持ち主の決まっていない会社では作らない', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  let failing = true;
  const { calls } = withQuestions(h, { fail: () => failing });
  const kid = h.addIssue(A, { title: 'p', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1' });
  await tick(h, A, 'sec-a');
  assert.equal(calls.length, 0);
  failing = false; h.advance(H);
  await tick(h, A, 'sec-a');
  assert.deepEqual(calls.map(c => c.issueId), [kid.id]);
  const h2 = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const w2 = withQuestions(h2); h2.deps.cfgOf = async () => ({});
  h2.addIssue(A, { title: 'p', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1' });
  await tick(h2, A, 'sec-a');
  assert.equal(w2.calls.length, 0, '宛先の無い問いは作らない');
});

test('本文の言語が tick の言語と違っても、問いと推奨を取る', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const { calls } = withQuestions(h);
  h.addIssue(A, { title: 'Renew domain', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1', description: '## Decision needed\nRenew it?\n\n## Options\n- Renew — pay for one more year (recommended)\n- Let it lapse — do nothing\n\n## My recommendation\nRenew' });
  await tick(h, A, 'sec-a');
  assert.equal(calls[0].x.payload.questions[0].prompt, 'Renew it?');
  assert.deepEqual(calls[0].x.payload.questions[0].options.map(o => o.label), ['Renew（推奨）', 'Let it lapse', 'どれでもない（文で答える）']);
  assert.equal(calls[0].x.payload.questions[0].helpText, '私なら: Renew');
});

test('答え待ちの古い提案が 20 件たまっていても、新しい提案に問いが付く（独立レビュー r2 P2）・前の版の進め方の文は書き換える', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const { calls } = withQuestions(h);
  for (let i = 0; i < 20; i++) h.addIssue(A, { title: `old${i}`, status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: `r0:${i + 1}`, createdAt: new Date(h.now - (30 - i) * H).toISOString() });
  await tick(h, A, 'sec-a');
  assert.equal(calls.length, 20);
  h.advance(H);
  const oldHow = OLD_HOW.ja;
  const fresh = h.addIssue(A, { title: 'new', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r9:1', createdAt: new Date(h.now).toISOString(), description: `## 進め方\n${oldHow}` });
  const r = await tick(h, A, 'sec-a');
  assert.equal(r.asked, 1);
  assert.equal(calls.at(-1).issueId, fresh.id);
  assert.match(h.issues.get(fresh.id).description, /持ち主が選んだ選択肢の「押すと起きる事」/, '進め方を新しい文にする');
  assert.ok(!h.issues.get(fresh.id).description.includes('コメントで進めるよう頼んだら、この提案を行い、結果をここに書いてください。'));
});

test('確認待ちの提案が 100 件を超え、新しい提案が一覧の先頭 100 件に無くても、問いが付く（0.2.5・一覧を頁で全部読む）', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const { qs, calls } = withQuestions(h);
  // 答えを待つ問いの付いた古い提案 120 件（本体の一覧の並びは作った日の順でない: 新しい提案は 121 件目）
  for (let i = 0; i < 120; i++) {
    const old = h.addIssue(A, { title: `old${i}`, status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: `r0:${i + 1}`, createdAt: new Date(h.now - (200 - i) * H).toISOString() });
    qs.set(old.id, [{ id: `pq${i}`, kind: 'ask_user_questions', idempotencyKey: `r0:${i + 1}:q`, status: 'pending', createdAt: new Date(h.now - H).toISOString(), payload: { questions: [{ id: 'q1', prompt: 'p', options: [{ id: 'o1', label: 'a' }] }] } }]);
  }
  const fresh = h.addIssue(A, { title: 'new', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r9:1', createdAt: new Date(h.now).toISOString() });
  const r = await tick(h, A, 'sec-a');
  assert.equal(r.asked, 1);
  assert.equal(calls.at(-1).issueId, fresh.id);
});

// ── 書いた担当の選択肢・出せる形でない提案の書き直し（仕様 docs/design/2026-12-04-question-judge-gate.md 5 節）
// TestFlight の AJwZXaNa の形: 「ある／ない／不明」で教えてください、なのに選択肢が決め打ちの 2 択
const ASK_LOGIN = 'この通知の PC へのログインに心当たりがありますか。「ある／ない／不明」で教えてください。';
const LOGIN_OPTS = [{ label: 'ある', effect: '本人の操作として記録し、閉じます' }, { label: 'ない', effect: 'パスワードを替える手順を出します', recommended: true }, { label: '不明', effect: '端末の一覧を調べて報告します' }];
const fenced = o => '```json\n' + JSON.stringify(o) + '\n```';
const rewriteRounds = (h, c) => roundsOf(h, c).filter(i => String(i.originId).startsWith('rewrite:'));
const answerRewrite = (h, round, rewrites) => { h.addComment(round.id, { authorType: 'agent', authorAgentId: 'sec-a', body: fenced({ rewrites }) }); round.status = 'done'; };
const proposalsOfCo = (h, c) => [...h.issues.values()].filter(i => i.companyId === c && i.originKind === PROPOSAL_ORIGIN);

test('選択肢の足りない提案は持ち主に出さず、書き直しの回に載り、書き直しが「ある」「ない」「不明」の選択肢で出る', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  const { calls } = withQuestions(h);
  h.deps.store.add(A, { kind: 'issue', eventType: 'issue.created', entityId: 'e1', at: h.now });
  h.addIssue(A, { id: 'e1', title: 'ログインの通知', description: '新しい端末からのログイン' });
  const r1 = await tick(h, A, 'sec-a');
  // 秘書の返事: 問いの文は「ある／ない／不明」を挙げているのに、options が無い（前の版の書き方）
  roundDone(h, r1, fenced({ proposals: [{ title: 'ログインの通知への対応', detail: '12/3 に新しい端末から入った知らせ', ask: ASK_LOGIN, recommend: '心当たりが無ければパスワードを替える' }, { title: '通る提案', ask: '更新しますか', options: [{ label: '更新する', effect: '1 年分を払う', recommended: true }, { label: '手放す', effect: '何もしない' }] }] }));
  h.advance(5 * 60_000);
  const r2 = await tick(h, A, 'sec-a');
  const [bad, good] = proposalsOfCo(h, A).sort((a, b) => a.originId.localeCompare(b.originId));
  assert.deepEqual([bad.status, good.status], ['backlog', 'in_review'], '足りない提案は確認待ちにしない（受信箱・タスクボードの持ち主の番に出ない）');
  assert.equal(r2.held, 1);
  assert.deepEqual(calls.map(c => c.issueId), [good.id], '問いは通る提案にだけ付く');
  // 同じ見回りで、書き直しの回が 1 つできる（見回りと同じ origin・担当は秘書・未着手）
  const [rw] = rewriteRounds(h, A);
  assert.equal(r2.rewrite.proposals, 1);
  assert.deepEqual([rw.status, rw.assigneeAgentId, rw.originKind], ['todo', 'sec-a', ROUND_ORIGIN]);
  assert.match(rw.description, /選択肢が 2 つに満たない.*挙げた答えが選択肢に無い: ある／ない／不明/);
  assert.ok(rw.description.includes('### 1. ') && rw.description.includes(ASK_LOGIN), '今の本文と戻った理由が入る');
  assert.ok(rw.description.includes('自分が調べれば分かる事を聞いていないか'), '4 問が入る');
  assert.equal(r2.created, null, '同じ回に見回りは作らない（開いた回は 1 つ）');
  // 開いた書き直しの回がある間は、次の回を作らない
  h.advance(2 * H - 10 * 60_000);
  await tick(h, A, 'sec-a');
  assert.equal(rewriteRounds(h, A).length, 1);
  // 秘書が書き直す → 新しい提案（originId は :r1）が確認待ちで出て、古い提案は一言つきで閉じる
  answerRewrite(h, rw, [{ n: 1, title: 'ログインの通知への対応', detail: '12/3 09:10 に新しい端末から入った知らせ。端末の一覧に見覚えの無い 1 台', ask: ASK_LOGIN, options: LOGIN_OPTS, recommend: 'パスワードを替える', why: '知らない端末だから' }]);
  h.advance(5 * 60_000);
  const r3 = await tick(h, A, 'sec-a');
  const next = proposalsOfCo(h, A).find(i => i.originId === `${bad.originId}:r1`);
  assert.deepEqual([h.issues.get(bad.id).status, next.status, next.parentId, next.assigneeAgentId], ['done', 'in_review', bad.parentId, 'sec-a']);
  assert.match(h.comments.get(bad.id).at(-1).body, new RegExp(`^書き直しのため閉じた → ${next.identifier}$`));
  // 新しい提案の問いは次の見回りで付く（持ち主宛て・選択肢は挙げた答えの 3 つ + 自由に書く 1 つ）
  h.advance(5 * 60_000);
  await tick(h, A, 'sec-a');
  const q = calls.find(c => c.issueId === next.id).x;
  assert.equal(q.addresseeUserId, 'owner-1');
  assert.deepEqual(q.payload.questions[0].options.map(o => o.label), ['ある', 'ない（推奨）', '不明', 'どれでもない（文で答える）']);
  assert.equal(calls.filter(c => c.issueId === bad.id).length, 0, '古い提案には問いを付けない');
  h.advance(2 * H);
  await tick(h, A, 'sec-a');
  assert.equal(rewriteRounds(h, A).length, 1, '通った提案は書き直しに載せない');
  assert.equal((await handleStatus(h.deps, A)).body.rewritten, 1);
  assert.ok(r3.imported >= 1);
});

test('書き直しの取り込みで古い提案を閉じる所が落ちた回は、取り込み済みにせず、次の見回りで閉じる（新しい提案は二度作らない）', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  withQuestions(h);
  h.deps.store.add(A, { kind: 'issue', eventType: 'issue.created', entityId: 'e1', at: h.now });
  h.addIssue(A, { id: 'e1', title: 'ログインの通知', description: '新しい端末からのログイン' });
  const r1 = await tick(h, A, 'sec-a');
  roundDone(h, r1, fenced({ proposals: [{ title: 'ログインの通知への対応', detail: '12/3 に新しい端末から入った知らせ', ask: ASK_LOGIN, recommend: '心当たりが無ければパスワードを替える' }] }));
  h.advance(5 * 60_000);
  await tick(h, A, 'sec-a');
  const [bad] = proposalsOfCo(h, A);
  const [rw] = rewriteRounds(h, A);
  answerRewrite(h, rw, [{ n: 1, title: 'ログインの通知への対応', detail: '12/3 09:10 に新しい端末から入った知らせ', ask: ASK_LOGIN, options: LOGIN_OPTS, recommend: 'パスワードを替える', why: '知らない端末だから' }]);
  // 古い提案を done にする更新が 1 回だけ落ちる
  const update = h.deps.issues.update;
  let fails = 1;
  h.deps.issues.update = async (id, patch, ...rest) => { if (id === bad.id && patch?.status === 'done' && fails-- > 0) throw new Error('update failed'); return update(id, patch, ...rest); };
  h.advance(5 * 60_000);
  await tick(h, A, 'sec-a');
  const nexts = () => proposalsOfCo(h, A).filter(i => i.originId === `${bad.originId}:r1`);
  assert.equal(nexts().length, 1, '新しい提案は作れている');
  assert.notEqual(h.issues.get(bad.id).status, 'done', '古い提案はまだ開いている');
  h.advance(5 * 60_000);
  await tick(h, A, 'sec-a');
  assert.equal(h.issues.get(bad.id).status, 'done', '次の見回りでやり直して閉じる');
  assert.equal(nexts().length, 1, '新しい提案は二度作らない');
  assert.equal(proposalsOfCo(h, A).filter(i => i.originId.includes(':r2')).length, 0, '古い提案から 2 つ目の書き直しを作らない');
});

test('書き直しの取り込み: 理由の無い取り下げでは閉じない・作っている間に持ち主が答えた提案は残して書き直しの方を閉じる・返事だけ落ちた作成で二度作らない（codex P2・P3）', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  const { qs } = withQuestions(h);
  const mk = n => h.addIssue(A, { title: `古い提案 ${n}`, status: 'in_review', assigneeAgentId: 'sec-a', parentId: 'r0', originKind: PROPOSAL_ORIGIN, originId: `r0:${n}`, createdAt: new Date(h.now - 24 * H).toISOString(),
    description: `## 概要\n起きた事 ${n}\n\n## 決めてほしい事\n進めますか\n\n## 私なら\n進める` });
  const k1 = mk(1), k2 = mk(2), k3 = mk(3);
  for (const kid of [k1, k2, k3]) qs.set(kid.id, [{ id: `q-${kid.id}`, kind: 'ask_user_questions', idempotencyKey: `${kid.originId}:q`, status: 'pending', createdAt: kid.createdAt, payload: { questions: [{ id: 'q', options: [{ id: 'go', label: '私なら: 進める' }, { id: 'stop', label: 'やめる' }] }] } }]);
  await tick(h, A, 'sec-a');
  const [rw] = rewriteRounds(h, A);
  const opts = [{ label: '進める', effect: 'x' }, { label: 'やめる', effect: 'y' }];
  answerRewrite(h, rw, [{ n: 1, withdraw: true, reason: '  ' }, { n: 2, title: '書き直した 2', ask: '進めますか', options: opts }, { n: 3, title: '書き直した 3', ask: '進めますか', options: opts }]);
  // k2: 新しい提案を作っている間に、持ち主が古い問いに答える。k3: 確認待ちでの作成は本体で通り、返事だけが落ちる
  const create = h.deps.issues.create;
  h.deps.issues.create = async x => {
    if (x.originId === 'r0:2:r1') qs.get(k2.id)[0].status = 'answered';
    const made = await create(x);
    if (x.originId === 'r0:3:r1' && x.status === 'in_review') throw new Error('response lost');
    return made;
  };
  h.advance(10 * 60_000);
  await tick(h, A, 'sec-a');
  const of = id => proposalsOfCo(h, A).filter(i => i.originId === id);
  assert.equal(k1.status, 'in_review', '理由の無い取り下げでは閉じない');
  assert.deepEqual([k2.status, of('r0:2:r1').map(i => i.status)], ['in_review', ['done']], '答えた先の古い提案を残し、書き直しの方を閉じる');
  assert.match(h.comments.get(of('r0:2:r1')[0].id).at(-1).body, /^持ち主が先に元の提案に答えたので、この書き直しは閉じます → /);
  assert.deepEqual([k3.status, of('r0:3:r1').map(i => i.status)], ['done', ['in_review']], '返事だけ落ちた作成で二度作らない');
  assert.equal((await handleStatus(h.deps, A)).body.withdrawn, 0);
});

test('前の版の形の問い（決め打ちの 2 択）が答えを待つ提案は、問いを出したまま書き直しに載り、選択肢つきで付け直される・取り下げは理由つきで閉じる・催促の日数は続く', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  const { qs, calls } = withQuestions(h);
  const D = 24 * H;
  const mk = (n, days) => h.addIssue(A, { title: `古い提案 ${n}`, status: 'in_review', assigneeAgentId: 'sec-a', parentId: 'r0', originKind: PROPOSAL_ORIGIN, originId: `r0:${n}`, createdAt: new Date(h.now - days * D).toISOString(),
    description: `## 概要\n起きた事 ${n}\n\n## 決めてほしい事\n${n === 1 ? ASK_LOGIN : '進めますか'}\n\n## 私なら\n進める` });
  const k1 = mk(1, 9), k2 = mk(2, 3), k3 = mk(3, 1);
  const legacy = (kid, status = 'pending') => qs.set(kid.id, [{ id: `q-${kid.id}`, kind: 'ask_user_questions', idempotencyKey: `${kid.originId}:q`, status, createdAt: kid.createdAt, payload: { questions: [{ id: 'q', options: [{ id: 'go', label: '私なら: 進める' }, { id: 'stop', label: 'やめる' }] }] } }]);
  legacy(k1); legacy(k2); legacy(k3);
  const r1 = await tick(h, A, 'sec-a');
  const [rw] = rewriteRounds(h, A);
  assert.equal(r1.rewrite.proposals, 3);
  assert.match(rw.description, /決め打ちの 2 択/);
  assert.deepEqual([k1.status, k2.status, k3.status], ['in_review', 'in_review', 'in_review'], '書き直しを待つ間も、今の問いは出したまま');
  assert.equal(calls.filter(c => [k1.id, k2.id, k3.id].includes(c.issueId)).length, 0, '答えを待つ問いに重ねて付けない');
  // 持ち主が k3 に先に答えた → k3 は置き換えない
  qs.get(k3.id)[0].status = 'answered';
  answerRewrite(h, rw, [
    { n: 1, title: 'ログインの通知への対応', detail: '調べた中身', ask: ASK_LOGIN, options: LOGIN_OPTS },
    { n: 2, withdraw: true, because: 'already_done', remaining: 'なし', reason: '調べたら、もう対応済みでした' },
    { n: 3, title: '書き直した 3', ask: '進めますか', options: [{ label: '進める', effect: 'x' }, { label: 'やめる', effect: 'y' }] },
  ]);
  h.advance(10 * 60_000);
  await tick(h, A, 'sec-a');
  const n1 = proposalsOfCo(h, A).find(i => i.originId === 'r0:1:r1');
  assert.deepEqual([k1.status, n1.status], ['done', 'in_review']);
  assert.match(n1.description, /^<!-- first-asked: /, '本文の頭に最初の提案の日を残す');
  assert.deepEqual([k2.status, h.comments.get(k2.id).at(-1).body], ['done', '秘書が調べ直した結果、持ち主に決めてもらう事が無くなったので、この提案を取り下げて閉じます。理由: 調べたら、もう対応済みでした（もう済んだ）\n残る仕事: なし']);
  assert.equal(proposalsOfCo(h, A).some(i => i.originId === 'r0:2:r1'), false, '取り下げた提案は作り直さない');
  assert.equal(k3.status, 'in_review', '持ち主が先に答えた提案は、そのまま（秘書が答えに従って閉じる）');
  assert.equal(proposalsOfCo(h, A).some(i => i.originId === 'r0:3:r1'), false);
  // 催促: 付け直した提案は、最初の日（9 日前）から数える
  h.advance(25 * H);
  await tick(h, A, 'sec-a'); h.advance(25 * H);
  const r = await tick(h, A, 'sec-a');
  const remind = [...h.issues.values()].filter(i => i.originKind === REMIND_ORIGIN).at(-1);
  assert.ok(r.reminded || remind, '催促が出る');
  assert.match(remind.description, /ログインの通知への対応（1[01] 日）/);
  assert.match(remind.title, /7 日以上 1 件/);
  assert.equal((await handleStatus(h.deps, A)).body.withdrawn, 1);
});

test('書き直しは最初の提案 1 つにつき 3 回まで。3 回の後は、そのままの中身に自由に書ける問いを付けて出す（誰にも出ないままにしない）', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  const { calls } = withQuestions(h);
  let cur = h.addIssue(A, { title: '足りない提案', status: 'backlog', assigneeAgentId: 'sec-a', originKind: PROPOSAL_ORIGIN, originId: 'r0:1', description: `## 決めてほしい事\n${ASK_LOGIN}` });
  for (let n = 1; n <= 3; n++) {
    await tick(h, A, 'sec-a');
    const rw = rewriteRounds(h, A).at(-1);
    assert.equal(rewriteRounds(h, A).length, n, `${n} 回目の書き直しの回`);
    assert.equal(cur.status, 'backlog', '書き直しを待つ間は出さない');
    // 秘書の書き直しが、まだ「不明」を選択肢に入れていない
    answerRewrite(h, rw, [{ n: 1, title: '足りない提案', ask: ASK_LOGIN, options: [{ label: 'ある', effect: 'a' }, { label: 'ない', effect: 'b' }] }]);
    h.advance(H + 60_000);
    await tick(h, A, 'sec-a');
    const next = proposalsOfCo(h, A).find(i => i.originId === `r0:1:r${n}`);
    assert.equal(cur.status, 'done');
    assert.equal(next.status, n < 3 ? 'backlog' : 'in_review', n < 3 ? 'まだ出せない書き直しは、回数が残る間は出さない' : '3 回目は、足りなくても出す');
    cur = next;
    // 次の周の初めの tick が前の周の最後の tick と重ならないよう、書き直しの回が閉じた後に進める
  }
  h.advance(2 * H);
  await tick(h, A, 'sec-a'); h.advance(2 * H); await tick(h, A, 'sec-a');
  assert.equal(rewriteRounds(h, A).length, 3, '4 回目の書き直しは作らない');
  const q = calls.find(c => c.issueId === cur.id).x.payload.questions[0];
  assert.deepEqual(q.options.map(o => [o.id, o.label, !!o.freeText]), [['o1', 'ある', false], ['o2', 'ない', false], ['other', 'どれでもない（文で答える）', true]], '書いてある選択肢と、自由に書く選択肢で出る');
});

test('書き直しが来ない時（秘書が止めてある・24 時間たった）は、出さずに置いた提案を確認待ちに動かし、自由に書ける問いで出す', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  const { calls } = withQuestions(h);
  const kid = h.addIssue(A, { title: '足りない提案', status: 'backlog', assigneeAgentId: 'sec-a', originKind: PROPOSAL_ORIGIN, originId: 'r0:1', description: '## 決めてほしい事\n進めますか\n\n## 私なら\n進める' });
  h.agents.get('sec-a').status = 'paused';
  const r = await tick(h, A, 'sec-a');
  assert.equal(kid.status, 'in_review', '秘書が止めてある間は待たずに出す');
  assert.equal(rewriteRounds(h, A).length, 0);
  assert.equal(r.asked, 1);
  assert.deepEqual(calls[0].x.payload.questions[0].options, [{ id: 'other', label: '文で答える', freeText: true }]);
  // 秘書は動いているが、書き直しの回に答えが無いまま 24 時間たった
  const h2 = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  const w2 = withQuestions(h2);
  const kid2 = h2.addIssue(A, { title: '足りない提案', status: 'backlog', assigneeAgentId: 'sec-a', originKind: PROPOSAL_ORIGIN, originId: 'r0:1', description: '## 決めてほしい事\n進めますか' });
  await tick(h2, A, 'sec-a');
  assert.equal(kid2.status, 'backlog');
  h2.advance(23 * H); await tick(h2, A, 'sec-a');
  assert.equal(kid2.status, 'backlog', '24 時間の手前では待つ');
  h2.advance(H + 60_000); await tick(h2, A, 'sec-a');
  assert.equal(kid2.status, 'in_review', '24 時間で出す');
  assert.equal(w2.calls.filter(c => c.issueId === kid2.id).length, 1);
});

// 答えの無い提案の催促（範囲 docs/review/2026-12-03-secretary-proposal-remind-scope.md）
const remindsOf = (h, c, open = true) => [...h.issues.values()].filter(i => i.companyId === c && i.originKind === REMIND_ORIGIN && (!open || ['in_review', 'backlog'].includes(i.status)));
const D = 24 * H;
test('催促: 一番古い問いから 24 時間で 1 つ出す（持ち主宛て・担当なし・親なし・誰も起こさない）・提案と提案の問いは変えない・24 時間ごとに出し直し、前の催促は done にするだけ', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const { qs, calls } = withQuestions(h);
  const old = h.addIssue(A, { title: '古い提案', description: '## 決めてほしい事\n進めるか\n\n## 選択肢\n- やる — 進める（推奨）\n- やらない — 閉じる', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1', createdAt: new Date(h.now - 8 * D).toISOString() });
  const fresh = h.addIssue(A, { title: '新しい提案', description: '## 決めてほしい事\n進めるか\n\n## 選択肢\n- やる — 進める（推奨）\n- やらない — 閉じる', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:2' });
  h.addIssue(B, { title: '別の会社の提案', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'rb:1', createdAt: new Date(h.now - 8 * D).toISOString() });
  const r0 = await tick(h, A, 'sec-a');
  assert.equal(r0.reminded, undefined, '問いを付けたばかりの回は催促しない');
  h.advance(23 * H);
  assert.equal((await tick(h, A, 'sec-a')).reminded, undefined, '24 時間の手前では出さない');
  h.advance(H);
  const r1 = await tick(h, A, 'sec-a');
  const [m1] = remindsOf(h, A);
  assert.equal(r1.reminded, m1.identifier);
  assert.equal(remindsOf(h, A).length, 1);
  assert.deepEqual([m1.status, m1.assigneeAgentId, m1.assigneeUserId, m1.parentId, m1.companyId], ['in_review', undefined, undefined, null, A]);
  assert.match(m1.title, /^答えを待っている秘書の提案 2 件（7 日以上 1 件）$/);
  assert.ok(!/^要対応/.test(m1.title));
  assert.match(m1.description, /7 日以上答えの無い提案 1 件/);
  assert.match(m1.description, /古い提案（9 日）/);
  assert.match(m1.description, /新しい提案（1 日）/);
  assert.ok(!m1.description.includes('別の会社の提案'), 'ほかの会社の提案は載せない');
  assert.ok(!/^##\s/m.test(m1.description), '件の形の見出しを使わない');
  const q = calls.at(-1);
  assert.deepEqual([q.issueId, q.c, q.x.kind, q.x.resolverPolicy, q.x.continuationPolicy, q.x.addresseeUserId, q.x.idempotencyKey, q.x.payload.supersedeOnUserComment], [m1.id, A, 'ask_user_questions', 'human_only', 'none', 'owner-1', `${m1.originId}:q`, false]);
  assert.deepEqual(q.x.payload.questions[0].options.map(o => [o.id, o.label]), [['seen', '見た']]);
  assert.deepEqual([old.status, fresh.status], ['in_review', 'in_review'], '提案は閉じない・隠さない');
  assert.deepEqual([qs.get(old.id).length, qs.get(old.id)[0].status, qs.get(fresh.id).length], [1, 'pending', 1], '提案の問いに触らない');
  assert.equal(remindsOf(h, B, false).length, 0, 'ほかの会社には出さない');
  assert.equal(h.wakeups.length, 0);
  // 24 時間の内は出し直さない
  h.advance(23 * H);
  assert.equal((await tick(h, A, 'sec-a')).reminded, undefined);
  assert.equal(remindsOf(h, A, false).length, 1);
  // 24 時間たったら新しい催促を出し、前の催促は done（問いは取り下げない）
  h.advance(H);
  const r2 = await tick(h, A, 'sec-a');
  const open = remindsOf(h, A);
  assert.equal(open.length, 1);
  assert.notEqual(open[0].id, m1.id);
  assert.equal(r2.reminded, open[0].identifier);
  assert.equal(h.issues.get(m1.id).status, 'done');
  assert.equal(qs.get(m1.id)[0].status, 'pending', '前の催促の問いは変えない');
  assert.match(open[0].description, /古い提案（10 日）/);
  const st = (await handleStatus(h.deps, A)).body;
  assert.equal(st.lastRemindAt, new Date(h.now).toISOString());
  assert.equal(st.remindError, null);
});

test('催促: 持ち主が「見た」と答えたら催促の課題を done・提案は残り、前の催促から 24 時間で次を出す・答えを待つ提案が 0 件になったら閉じる', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const { qs } = withQuestions(h);
  const p = h.addIssue(A, { title: 'p', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1' });
  await tick(h, A, 'sec-a');
  h.advance(D);
  await tick(h, A, 'sec-a');
  const [m1] = remindsOf(h, A);
  qs.get(m1.id)[0].status = 'answered';
  h.advance(H);
  await tick(h, A, 'sec-a');
  assert.equal(h.issues.get(m1.id).status, 'done', '見たと答えた催促は閉じる');
  assert.equal(remindsOf(h, A).length, 0, '24 時間の内は次を出さない');
  assert.deepEqual([p.status, qs.get(p.id)[0].status], ['in_review', 'pending']);
  h.advance(23 * H);
  await tick(h, A, 'sec-a');
  const [m2] = remindsOf(h, A);
  assert.ok(m2 && m2.id !== m1.id, '答えの無い間は催促が続く');
  // 持ち主が提案に答えた（答えを待つ提案が 0 件）→ 開いた催促を閉じる
  qs.get(p.id)[0].status = 'answered';
  h.advance(H);
  await tick(h, A, 'sec-a');
  assert.equal(h.issues.get(m2.id).status, 'done');
  h.advance(2 * D);
  await tick(h, A, 'sec-a');
  assert.equal(remindsOf(h, A, false).length, 2, '答えを待つ提案が無ければ出さない');
});

test('催促: 提案の問いを読み切れなかった回は、0 件でも閉じず、新しい催促も作らない', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  const { qs } = withQuestions(h);
  const p = h.addIssue(A, { title: 'p', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1' });
  await tick(h, A, 'sec-a');
  h.advance(D);
  await tick(h, A, 'sec-a');
  const [m1] = remindsOf(h, A);
  // 提案の問いが読めない回
  const list = h.deps.issues.listInteractions;
  h.deps.issues.listInteractions = async id => { if (id === p.id) throw new Error('busy'); return list(id); };
  h.advance(D);
  const r = await tick(h, A, 'sec-a');
  assert.equal(r.reminded, undefined);
  assert.equal(h.issues.get(m1.id).status, 'in_review', '読めなかった回は閉じない');
  assert.equal(remindsOf(h, A, false).length, 1);
  // 読めるようになったら出し直す
  h.deps.issues.listInteractions = list;
  h.advance(H);
  await tick(h, A, 'sec-a');
  assert.equal(h.issues.get(m1.id).status, 'done');
  assert.equal(remindsOf(h, A).length, 1);
  assert.equal(qs.get(p.id).length, 1);
});

test('催促: 課題を作れて問いを付け損ねた回は、次の見回りで同じ課題に同じ key で付け直す（課題を増やさない）・開いた催促は本体の一覧で探す（状態が消えても 2 つ目を作らない）', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  let failing = false;
  const { qs, calls } = withQuestions(h, { fail: id => failing && h.issues.get(id)?.originKind === REMIND_ORIGIN });
  h.addIssue(A, { title: 'p', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1' });
  await tick(h, A, 'sec-a');
  h.advance(D); failing = true;
  await tick(h, A, 'sec-a');
  const [m1] = remindsOf(h, A);
  assert.ok(m1, '課題は作れた');
  assert.equal(qs.get(m1.id), undefined, '問いは付け損ねた');
  assert.match((await handleStatus(h.deps, A)).body.remindError, /busy/);
  failing = false; h.advance(H);
  await tick(h, A, 'sec-a');
  assert.equal(remindsOf(h, A, false).length, 1, '課題を増やさない');
  assert.deepEqual([calls.at(-1).issueId, calls.at(-1).x.idempotencyKey], [m1.id, `${m1.originId}:q`]);
  assert.equal((await handleStatus(h.deps, A)).body.remindError, null);
  // 秘書の状態が消えても、開いた催促を本体の一覧で見つけて 2 つ目を作らない
  await h.deps.state.set({ scopeId: A, stateKey: 'rounds' }, {});
  h.advance(H);
  await tick(h, A, 'sec-a');
  assert.equal(remindsOf(h, A, false).length, 1);
  // 閉じ損ねた古い催促が残っていたら、新しい 1 つだけを残す
  h.addIssue(A, { title: '古い催促', status: 'in_review', originKind: REMIND_ORIGIN, originId: 'remind:0', createdAt: new Date(h.now - 3 * D).toISOString() });
  h.advance(H);
  await tick(h, A, 'sec-a');
  assert.deepEqual(remindsOf(h, A).map(i => i.id), [m1.id]);
});

test('催促: 作れなかった時は 1 時間あけて試す・持ち主の決まっていない会社では出さない', async () => {
  const h = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  withQuestions(h);
  h.addIssue(A, { title: 'p', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1' });
  await tick(h, A, 'sec-a');
  const create = h.deps.issues.create; let tries = 0;
  h.deps.issues.create = async x => { if (x.originKind === REMIND_ORIGIN) { tries++; throw new Error('down'); } return create(x); };
  h.advance(D);
  await tick(h, A, 'sec-a');
  assert.equal(tries, 2, '確認待ちと backlog の 2 通りを試す');
  h.advance(H / 2);
  await tick(h, A, 'sec-a');
  assert.equal(tries, 2, '1 時間の内は試さない');
  h.deps.issues.create = create; h.advance(H / 2);
  await tick(h, A, 'sec-a');
  assert.equal(remindsOf(h, A).length, 1);
  const h2 = fakeHost(Date.parse('2026-12-03T00:00:00Z'));
  withQuestions(h2); h2.deps.cfgOf = async () => ({});
  h2.addIssue(A, { title: 'p', status: 'in_review', originKind: PROPOSAL_ORIGIN, originId: 'r0:1', createdAt: new Date(h2.now - 8 * D).toISOString() });
  await tick(h2, A, 'sec-a'); h2.advance(2 * D); await tick(h2, A, 'sec-a');
  assert.equal(remindsOf(h2, A, false).length, 0);
});

test('受信箱の判定の段が差し戻した提案（今の問いより新しい「## カードの差し戻し」のコメント）は、書き直しの回に 1 回だけ載る・問いより古い差し戻しは読まない', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  const { qs } = withQuestions(h);
  const mk = n => h.addIssue(A, { title: `提案 ${n}`, status: 'in_review', assigneeAgentId: 'sec-a', parentId: 'r0', originKind: PROPOSAL_ORIGIN, originId: `r0:${n}`, createdAt: new Date(h.now - H).toISOString(),
    description: `## 概要\n起きた事 ${n}\n\n## 決めてほしい事\n進めますか\n\n## 選択肢\n- 進める — 手配する（推奨）\n- やめる — 閉じる\n\n## 私なら\n進める` });
  const k1 = mk(1), k2 = mk(2), k3 = mk(3);
  const authored = kid => qs.set(kid.id, [{ id: `q-${kid.id}`, kind: 'ask_user_questions', idempotencyKey: `${kid.originId}:q`, status: 'pending', createdAt: new Date(h.now - 30 * 60_000).toISOString(), payload: { questions: [{ id: 'q', options: [{ id: 'o1', label: '進める' }, { id: 'o2', label: 'やめる' }] }] } }]);
  authored(k1); authored(k2); authored(k3);
  const RET = '## カードの差し戻し\n\nこのカードは、受信箱に出していません。\n\n- 提案\n  - 足りない所（no-premise）: 前提が 40 字に満たない\n    直し方: 元の中身を書く。';
  h.addComment(k1.id, { body: RET }); // 問いより新しい差し戻し
  h.addComment(k2.id, { body: RET, createdAt: new Date(h.now - 2 * H).toISOString() }); // 問いより古い差し戻し（もう付け直した後）
  assert.match(returnedReason(h.comments.get(k1.id), qs.get(k1.id)), /足りない所（no-premise）/);
  assert.equal(returnedReason(h.comments.get(k2.id), qs.get(k2.id)), null);
  assert.equal(returnedReason(h.comments.get(k3.id), qs.get(k3.id)), null);
  const r1 = await tick(h, A, 'sec-a');
  const [rw] = rewriteRounds(h, A);
  assert.equal(r1.rewrite.proposals, 1, '差し戻された提案だけが載る');
  assert.match(rw.description, /受信箱の確かめで差し戻された: 足りない所（no-premise）/);
  assert.equal(h.wakeups.filter(w => [k1.id, k2.id, k3.id].includes(w.id)).length, 0);
  // 回の答えを待つ間は、同じ提案を載せ直さない
  h.advance(10 * 60_000);
  await tick(h, A, 'sec-a');
  assert.equal(rewriteRounds(h, A).length, 1);
});

// ── 取り下げは仕事が残らない時だけ・残る仕事は担当に回す（範囲 開発元の記録 docs/review/2026-12-04-withdraw-routes-work-scope.md）
// 実物の形（2026-12-04）: 書き直しの回で、秘書が「調べるかどうかは持ち主に聞く事ではない」と 6 件を取り下げ、調べる仕事を誰にも渡さなかった
const WORK_ORIGIN = 'plugin:aioffice.secretary:work';
const worksOf = (h, c) => [...h.issues.values()].filter(i => i.companyId === c && i.originKind === WORK_ORIGIN);
const withAgents = h => { h.agents.set('eng-a', { id: 'eng-a', companyId: A, status: 'idle', name: '技術担当', title: 'エンジニア', role: 'engineer' }); h.agents.set('gone-a', { id: 'gone-a', companyId: A, status: 'terminated', name: '前の担当' }); h.agents.set('eng-b', { id: 'eng-b', companyId: B, status: 'idle', name: '技術担当' }); };
const legacyProposal = (h, qs, n, title) => {
  const kid = h.addIssue(A, { title, status: 'in_review', assigneeAgentId: 'sec-a', parentId: 'r0', originKind: PROPOSAL_ORIGIN, originId: `r0:${n}`, createdAt: new Date(h.now - 24 * H).toISOString(), description: `## 概要\n${title}\n\n## 決めてほしい事\n調べますか\n\n## 私なら\n調べる` });
  qs.set(kid.id, [{ id: `q-${kid.id}`, kind: 'ask_user_questions', idempotencyKey: `${kid.originId}:q`, status: 'pending', createdAt: kid.createdAt, payload: { questions: [{ id: 'q', options: [{ id: 'go', label: '私なら: 調べる' }, { id: 'stop', label: 'やめる' }] }] } }]);
  return kid;
};

test('「調べる事は聞く事ではない」で取り下げた返事は受けず、理由つきで次の回に戻る。do の返事で担当宛ての課題ができ、担当を起こし、提案は行き先つきで閉じる', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  const { qs } = withQuestions(h); withAgents(h);
  const k1 = legacyProposal(h, qs, 1, 'SEO のクロール停止の疑いを調べる'), k2 = legacyProposal(h, qs, 2, '書類の提出状況の確認');
  await tick(h, A, 'sec-a');
  const [rw1] = rewriteRounds(h, A);
  assert.match(rw1.description, /- 技術担当 \(エンジニア \/ engineer\)/, '指示に担当の一覧が入る');
  assert.ok(!rw1.description.includes('前の担当'), '辞めた担当は一覧に出さない');
  // 前の版の形の取り下げ（残る仕事の欄が無い）と、「未確認のまま」と書きながら remaining を書かない取り下げ
  answerRewrite(h, rw1, [{ n: 1, withdraw: true, reason: '調べるかどうかは持ち主に聞く事ではない' }, { n: 2, withdraw: true, because: 'premise_gone', reason: '提出状況は未確認のまま。調べる必要がある', remaining: '提出状況の確認' }]);
  h.advance(10 * 60_000);
  await tick(h, A, 'sec-a');
  assert.deepEqual([k1.status, k2.status], ['in_review', 'in_review'], '仕事が残る取り下げでは閉じない');
  assert.equal(h.comments.get(k1.id), undefined, '取り下げの一言も書かない');
  let s = (await handleStatus(h.deps, A)).body;
  assert.deepEqual([s.withdrawn, s.refused, s.routed], [0, 2, 0]);
  // 次の書き直しの回に、受けなかった理由つきで戻る
  h.advance(H);
  const r3 = await tick(h, A, 'sec-a');
  const rw2 = rewriteRounds(h, A).at(-1);
  assert.equal(r3.rewrite.proposals, 2);
  assert.match(rw2.description, /前の返事の取り下げは受けていない: 取り下げは仕事が残らない時だけ/);
  // do: 1 つは名前の合う担当へ・1 つは当たる担当が居ない名前（秘書に渡る）
  answerRewrite(h, rw2, [
    { n: 1, do: true, who: '技術担当', task: 'SEO のクロールが止まっていないかを Search Console と robots.txt で調べる', report: '止まっているか・原因・直し方の案', approval: 'none' },
    { n: 2, do: true, who: '経理', task: '書類の提出状況を確かめる', report: '提出済みか・未提出なら期限', approval: 'none' },
  ]);
  h.advance(10 * 60_000);
  await tick(h, A, 'sec-a');
  const works = worksOf(h, A).sort((a, b) => a.originId.localeCompare(b.originId));
  assert.deepEqual(works.map(w => [w.originId, w.assigneeAgentId, w.status]), [['r0:1:do', 'eng-a', 'todo'], ['r0:2:do', 'sec-a', 'todo']]);
  assert.match(works[0].description, /## 頼まれた事\nSEO のクロールが止まっていないか[\s\S]*## 終わったら報告する事\n止まっているか・原因・直し方の案[\s\S]*## 元の提案・見回り\n\S+ SEO のクロール停止の疑いを調べる/);
  assert.match(works[1].description, /「経理」に当たる担当が決まらなかったので、秘書に渡しました。/);
  assert.deepEqual(h.wakeups.filter(w => works.some(x => x.id === w.id)).map(w => w.idempotencyKey).sort(), works.map(w => `secretary-work:${w.id}`).sort(), '課題の id つきで担当を起こす');
  assert.deepEqual([k1.status, k2.status], ['done', 'done']);
  assert.equal(h.comments.get(k1.id).at(-1).body, `持ち主に聞かずに進めます → ${works[0].identifier}（担当: 技術担当）`);
  s = (await handleStatus(h.deps, A)).body;
  assert.deepEqual([s.withdrawn, s.refused, s.routed], [0, 2, 2]);
  // もう一度回しても、同じ仕事を二度作らない
  h.advance(2 * H);
  await tick(h, A, 'sec-a');
  assert.equal(worksOf(h, A).length, 2);
  assert.equal(worksOf(h, B).length, 0);
});

test('承認の要る do（お金・外への発信・印の無い do）は担当に回さず、提案は持ち主に出たまま残り、書き直しに戻る', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  const { qs } = withQuestions(h); withAgents(h);
  const k1 = legacyProposal(h, qs, 1, '請求書の支払い'), k2 = legacyProposal(h, qs, 2, '先方への返事'), k3 = legacyProposal(h, qs, 3, '誰がやるか書いていない');
  await tick(h, A, 'sec-a');
  const [rw1] = rewriteRounds(h, A);
  answerRewrite(h, rw1, [
    { n: 1, do: true, who: '技術担当', task: '請求書を支払う', report: '払った額', approval: 'none' },
    { n: 2, do: true, who: '技術担当', task: '返事の下書きを用意する', report: '下書き' },
    { n: 3, do: true, task: '調べる', report: '結果', approval: 'none' },
  ]);
  h.advance(10 * 60_000);
  await tick(h, A, 'sec-a');
  assert.equal(worksOf(h, A).length, 0, '担当宛ての課題を作らない');
  assert.deepEqual([k1, k2, k3].map(k => [k.status, qs.get(k.id)[0].status]), [['in_review', 'pending'], ['in_review', 'pending'], ['in_review', 'pending']], '持ち主宛ての問いは出たまま');
  assert.deepEqual([(await handleStatus(h.deps, A)).body.refused, (await handleStatus(h.deps, A)).body.routed], [3, 0]);
  h.advance(H);
  await tick(h, A, 'sec-a');
  const rw2 = rewriteRounds(h, A).at(-1);
  assert.match(rw2.description, /お金・外への発信・取り消せない事・人の名義が要る事は do にできない/);
  assert.match(rw2.description, /who（誰が）・task（何をするか）・report（終わったら何を報告するか）が揃っていない/);
});

test('前の版で取り下げて閉じた提案は、1 回だけ見直しに載る。仕事が残るなら担当に回り、返事が無くても二度載せない', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  withQuestions(h); withAgents(h);
  const done = (n, title, note) => { const k = h.addIssue(A, { title, status: 'done', assigneeAgentId: 'sec-a', parentId: 'r0', originKind: PROPOSAL_ORIGIN, originId: `r0:${n}`, createdAt: new Date(h.now - 24 * H).toISOString(), description: `## 概要\n${title}` }); if (note) h.addComment(k.id, { authorType: 'system', body: note }); return k; };
  const OLD = '秘書が調べ直した結果、持ち主に決めてもらう事が無くなったので、この提案を取り下げて閉じます。理由: ';
  const w1 = done(1, '配備失敗の原因確認', `${OLD}調べるかどうかは持ち主に聞く事ではない`);
  const w2 = done(2, '到達障害の現状確認', `${OLD}未確認のまま`);
  done(3, 'この版の取り下げ', `${OLD}期限切れ（期限が過ぎた）\n残る仕事: なし`);
  done(4, '書き直しで閉じた提案', '書き直しのため閉じた → X-9');
  done(5, '持ち主が答えて済んだ提案', null);
  const r1 = await tick(h, A, 'sec-a');
  assert.deepEqual([r1.rewrite.proposals, r1.rewrite.review], [2, 2], '前の版の取り下げ 2 件だけが載る');
  const [rw] = rewriteRounds(h, A);
  assert.match(rw.description, /前に取り下げて閉じた提案の見直し（1 回だけ）[^\n]*前の取り下げの理由: 調べるかどうかは持ち主に聞く事ではない/);
  let s = (await handleStatus(h.deps, A)).body;
  assert.deepEqual(s.review, { done: true, queued: 2, seen: 3 });
  // 1 つは do（仕事が残っていた）・もう 1 つは返事なし
  answerRewrite(h, rw, [{ n: 1, do: true, who: 'engineer', task: '配備が失敗した原因を記録から調べる', report: '原因と直し方の案', approval: 'none' }]);
  h.advance(10 * 60_000);
  await tick(h, A, 'sec-a');
  const [work] = worksOf(h, A);
  assert.deepEqual([work.originId, work.assigneeAgentId], ['r0:1:do', 'eng-a'], '役割の名前でも担当が決まる');
  assert.deepEqual([w1.status, w2.status], ['done', 'done'], '閉じた提案は閉じたまま');
  assert.equal(h.comments.get(w1.id).at(-1).body, `見直し: 仕事が残っていたので、持ち主に聞かずに進めます → ${work.identifier}（担当: 技術担当）`);
  s = (await handleStatus(h.deps, A)).body;
  assert.deepEqual([s.routed, s.review], [1, { done: true, queued: 0, seen: 5 }]);
  // 時間がたっても、二度載せない
  for (let k = 0; k < 3; k++) { h.advance(2 * H); await tick(h, A, 'sec-a'); }
  assert.equal(rewriteRounds(h, A).length, 1, '見直しは 1 回だけ');
  assert.equal(worksOf(h, A).length, 1);
});

test('見直しの提案が一時読めなかった回は、印を付けずに残し、次に読めた回で見直しに載る。読めないままなら 5 回で打ち切る', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  withQuestions(h); withAgents(h);
  const OLD = '秘書が調べ直した結果、持ち主に決めてもらう事が無くなったので、この提案を取り下げて閉じます。理由: ';
  const done = (n, title) => { const k = h.addIssue(A, { title, status: 'done', assigneeAgentId: 'sec-a', parentId: 'r0', originKind: PROPOSAL_ORIGIN, originId: `r0:${n}`, createdAt: new Date(h.now - 24 * H).toISOString(), description: `## 概要\n${title}` }); h.addComment(k.id, { authorType: 'system', body: `${OLD}未確認のまま` }); return k; };
  const w1 = done(1, '配備失敗の原因確認'), w2 = done(2, '消えた提案');
  const get = h.deps.issues.get;
  let fails = 1;
  h.deps.issues.get = async (id, c) => { if (id === w2.id) throw new Error('gone'); if (id === w1.id && fails-- > 0) throw new Error('temporary'); return get(id, c); };
  const r1 = await tick(h, A, 'sec-a');
  assert.equal(r1.rewrite, undefined, '読めなかった回は載せない');
  assert.deepEqual((await handleStatus(h.deps, A)).body.review, { done: true, queued: 2, seen: 0 }, '印を付けずに残す');
  h.advance(10 * 60_000);
  const r2 = await tick(h, A, 'sec-a');
  assert.deepEqual([r2.rewrite.proposals, r2.rewrite.review], [1, 1], '次に読めた回で載る');
  assert.match(rewriteRounds(h, A)[0].description, /配備失敗の原因確認/);
  answerRewrite(h, rewriteRounds(h, A)[0], [{ n: 1, withdraw: true, because: 'premise_gone', remaining: 'none', reason: '前提が無くなった' }]);
  for (let k = 0; k < 5; k++) { h.advance(2 * H); await tick(h, A, 'sec-a'); }
  assert.deepEqual((await handleStatus(h.deps, A)).body.review, { done: true, queued: 0, seen: 2 }, '読めないままの提案は 5 回で打ち切る');
  assert.equal(rewriteRounds(h, A).length, 1);
});

test('見直しの提案が読めなかった回数は、読めた回で 0 に戻る（4 回落ちて載った後、答え無しで閉じた回の載せ直しで 1 回落ちても打ち切らない）', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  withQuestions(h); withAgents(h);
  const w1 = h.addIssue(A, { title: '配備失敗の原因確認', status: 'done', assigneeAgentId: 'sec-a', parentId: 'r0', originKind: PROPOSAL_ORIGIN, originId: 'r0:1', createdAt: new Date(h.now - 24 * H).toISOString(), description: '## 概要\n配備失敗の原因確認' });
  h.addComment(w1.id, { authorType: 'system', body: '秘書が調べ直した結果、持ち主に決めてもらう事が無くなったので、この提案を取り下げて閉じます。理由: 未確認のまま' });
  const get = h.deps.issues.get;
  let fails = 4;
  h.deps.issues.get = async (id, c) => { if (id === w1.id && fails-- > 0) throw new Error('temporary'); return get(id, c); };
  for (let k = 0; k < 4; k++) { await tick(h, A, 'sec-a'); h.advance(10 * 60_000); }
  assert.equal(rewriteRounds(h, A).length, 0);
  await tick(h, A, 'sec-a');
  assert.equal(rewriteRounds(h, A).length, 1, '5 回目に読めて載る');
  // 回が答え無しで取り消される → 載せ直しの回で 1 回だけ落ちる → 次の回で載る（打ち切らない）
  rewriteRounds(h, A)[0].status = 'cancelled';
  fails = 1;
  h.advance(2 * H); await tick(h, A, 'sec-a');
  assert.deepEqual((await handleStatus(h.deps, A)).body.review, { done: true, queued: 1, seen: 0 }, '1 回落ちても列に残る');
  h.advance(2 * H); await tick(h, A, 'sec-a');
  assert.equal(rewriteRounds(h, A).length, 2, '載せ直しの回ができる');
});

test('見直しで承認の要る do が返った取り下げ済みの提案は、開き直して持ち主に出す側に倒す', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  withQuestions(h); withAgents(h);
  const k = h.addIssue(A, { title: '更新料の支払い', status: 'done', assigneeAgentId: 'sec-a', originKind: PROPOSAL_ORIGIN, originId: 'r0:1', description: '## 概要\n更新料\n\n## 決めてほしい事\n払いますか\n\n## 選択肢\n- 払う — 1 年分を払う（推奨）\n- 払わない — 何もしない' });
  h.addComment(k.id, { authorType: 'system', body: '秘書が調べ直した結果、持ち主に決めてもらう事が無くなったので、この提案を取り下げて閉じます。理由: 聞く事ではない' });
  await tick(h, A, 'sec-a');
  answerRewrite(h, rewriteRounds(h, A)[0], [{ n: 1, do: true, who: '技術担当', task: '更新料を支払う', report: '払った額', approval: 'none' }]);
  h.advance(10 * 60_000);
  const r = await tick(h, A, 'sec-a');
  assert.equal(k.status, 'in_review');
  assert.equal(r.asked, 1, '開き直した提案に、持ち主宛ての問いが付く');
  assert.equal(worksOf(h, A).length, 0);
  assert.match(h.comments.get(k.id).at(-1).body, /^見直し: この提案は持ち主の判断が要る事/);
});

test('形の崩れた do・取り下げ（入れ子の do・文字の "true"・空の返事）は、空の提案に置き換えない: 開いた提案はそのまま・取り下げ済みは閉じたまま', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  const { qs } = withQuestions(h); withAgents(h);
  const ks = [1, 2, 3, 4].map(n => legacyProposal(h, qs, n, `崩れた返事の提案 ${n}`));
  const gone = h.addIssue(A, { title: '取り下げ済みの提案', status: 'done', assigneeAgentId: 'sec-a', parentId: 'r0', originKind: PROPOSAL_ORIGIN, originId: 'r0:5', createdAt: new Date(h.now - 24 * H).toISOString(), description: '## 概要\n取り下げ済み' });
  h.addComment(gone.id, { authorType: 'system', body: '秘書が調べ直した結果、持ち主に決めてもらう事が無くなったので、この提案を取り下げて閉じます。理由: 聞く事ではない' });
  const proposals = () => [...h.issues.values()].filter(i => i.companyId === A && i.originKind === PROPOSAL_ORIGIN);
  await tick(h, A, 'sec-a');
  const [rw1] = rewriteRounds(h, A);
  // 載った順（n）を題から引く（開いた提案と見直しの並びに頼らない）
  const nOf = title => Number(new RegExp(`### (\\d+)\\. \\S* ?${title}`).exec(rw1.description)?.[1]);
  const n = [...ks.map(k => nOf(k.title)), nOf(gone.title)];
  assert.ok(n.every(Number.isInteger), `5 件とも載る: ${n}`);
  const before = proposals().length, notes = h.comments.get(gone.id).length;
  answerRewrite(h, rw1, [
    { n: n[0], do: { who: '技術担当', task: '原因を調べる', report: '原因' }, approval: 'none' },
    { n: n[1], do: 'true', who: '技術担当', task: '原因を調べる', report: '原因', approval: 'none' },
    { n: n[2], withdraw: 'true', reason: 'x' },
    { n: n[3] },
    { n: n[4], do: { who: '技術担当', task: '原因を調べる', report: '原因' }, approval: 'none' },
  ]);
  h.advance(10 * 60_000);
  await tick(h, A, 'sec-a');
  assert.equal(proposals().length, before, '空の提案を新しく作らない');
  assert.deepEqual(ks.map(k => [k.status, qs.get(k.id)[0].status]), ks.map(() => ['in_review', 'pending']), '開いた提案は閉じず、持ち主宛ての問いは出たまま');
  for (const k of ks) assert.equal(h.comments.get(k.id), undefined, '「書き直しのため閉じた」の一言を書かない');
  assert.equal(gone.status, 'done', '取り下げ済みは閉じたまま');
  assert.equal(h.comments.get(gone.id).length, notes, '取り下げ済みに行き先の一言を足さない');
  assert.equal(worksOf(h, A).length, 0);
  assert.equal((await handleStatus(h.deps, A)).body.refused, 4, '開いた 4 件は受けなかった返事として数える');
  // 次の書き直しの回に、受けなかった理由つきで戻る
  h.advance(H);
  await tick(h, A, 'sec-a');
  const rw2 = rewriteRounds(h, A).at(-1);
  assert.notEqual(rw2.id, rw1.id);
  assert.match(rw2.description, /do の中に入れ子にしない/);
  assert.match(rw2.description, /前の返事の取り下げは受けていない/);
  assert.match(rw2.description, /書き直しの中身（title・ask・options）が無かった/);
});

test('見回りの返事の work: 許しの要らない仕事は担当宛ての課題になり、承認の要る work は選択肢の無い提案として置かれる（持ち主に出す側）', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  withQuestions(h); withAgents(h);
  h.deps.store.add(A, { kind: 'issue', eventType: 'issue.created', entityId: 'e1', at: h.now });
  h.addIssue(A, { id: 'e1', title: 'サイトに届かないという知らせ', description: '4 つのサイト' });
  const r1 = await tick(h, A, 'sec-a');
  const round = h.issues.get(r1.created.id);
  assert.match(round.description, /"work":\[\{"who":"担当の名前か役割"/);
  assert.match(round.description, /担当の一覧（who に書ける名前）[\s\S]*- 技術担当/);
  roundDone(h, r1, fenced({ proposals: [], work: [
    { who: '技術担当', task: '4 つのサイトに今届くかを確かめる', report: '届かないサイトと原因', approval: 'none' },
    { who: '技術担当', task: '先方にお詫びのメールを送る', report: '送った文', approval: 'none' },
  ] }));
  h.advance(5 * 60_000);
  const r2 = await tick(h, A, 'sec-a');
  assert.equal(r2.routed, 1);
  const [work] = worksOf(h, A);
  assert.deepEqual([work.originId, work.assigneeAgentId, work.title], [`${round.id}:w1`, 'eng-a', '4 つのサイトに今届くかを確かめる']);
  assert.ok(h.wakeups.some(w => w.id === work.id));
  const kids = proposalsOfCo(h, A);
  assert.deepEqual(kids.map(i => [i.title, i.status]), [['先方にお詫びのメールを送る', 'backlog']], '外への発信は担当に回さず、書き直し待ちの提案になる');
  h.advance(5 * 60_000);
  await tick(h, A, 'sec-a');
  assert.equal(worksOf(h, A).length, 1, '二度作らない');
  assert.equal((await handleStatus(h.deps, A)).body.routed, 1);
});

test('閉じた提案が 100 件を超え、前の版の取り下げが一覧の 101 件目より後でも、見直しに載る（0.2.5・本体の口は offset が 2 回掛かる）', async () => {
  const h = fakeHost(Date.parse('2026-12-04T00:00:00Z'));
  withQuestions(h); withAgents(h);
  const OLD = '秘書が調べ直した結果、持ち主に決めてもらう事が無くなったので、この提案を取り下げて閉じます。理由: ';
  const done = (n, title, note) => { const k = h.addIssue(A, { title, status: 'done', assigneeAgentId: 'sec-a', parentId: 'r0', originKind: PROPOSAL_ORIGIN, originId: `r0:${n}`, createdAt: new Date(h.now - 24 * H).toISOString(), description: `## 概要\n${title}` }); if (note) h.addComment(k.id, { authorType: 'system', body: note }); return k; };
  for (let n = 1; n <= 130; n++) done(n, `済んだ提案 ${n}`, null);
  done(131, '配備失敗の原因確認', `${OLD}未確認のまま`);
  let s;
  for (let k = 0; k < 12; k++) { await tick(h, A, 'sec-a'); s = (await handleStatus(h.deps, A)).body; if (s.review?.done) break; h.advance(10 * 60_000); }
  assert.equal(s.review.done, true);
  assert.equal(s.review.seen + s.review.queued, 131, '閉じた提案を 131 件とも見る');
  assert.ok(rewriteRounds(h, A).some(r => /配備失敗の原因確認/.test(r.description)), '131 件目の取り下げが見直しに載る');
});
