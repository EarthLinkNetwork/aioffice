// アプリで押した承認・却下が、依頼した担当を元の課題つきで起こすこと（plugins/mobile/src/approval-decide.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { decideApproval } from '../plugins/mobile/src/approval-decide.mjs';
import { createDecisionsClient } from '../plugins/mobile/src/decisions-client.mjs';

const CO = 'co1';
function host({ status = 'pending', blockers = [], issue = {}, issues = null } = {}) {
  const h = { approval: { id: 'ap1', companyId: CO, status, requestedByAgentId: 'g1', payload: { title: '送信の承認', summary: 'T-7 の件' } }, sdk: [], page: [], comments: [], warns: [] };
  h.issues = issues || [{ id: 'is1', identifier: 'T-7', status: 'blocked', assigneeAgentId: 'g1', linked: true, ...issue }];
  const settle = action => { if (h.approval.status !== 'pending') return false; h.approval.status = action === 'approve' ? 'approved' : 'rejected'; return true; };
  h.ctx = {
    approvals: {
      get: async (id, co) => (id === 'ap1' && co === CO ? structuredClone(h.approval) : null),
      decide: async (id, input) => { h.sdk.push({ id, ...input }); return { approval: h.approval, applied: settle(input.action) }; },
    },
    issues: {
      createComment: async (issueId, body, co, opts) => { h.comments.push({ issueId, body, ...opts }); return { id: 'c1' }; },
      summaries: { getOrchestration: async ({ issueId }) => ({ relations: { [issueId]: { blockedBy: blockers } } }) },
    },
  };
  h.dc = {
    decideApproval: async (id, action, { note }, key) => { h.page.push({ id, action, note, key }); settle(action); return { status: h.approval.status, decidedByUserId: 'u1' }; },
    approvalIssues: async () => h.issues.filter(i => i.linked),
  };
  h.run = (over = {}) => decideApproval({ ctx: h.ctx, dc: h.dc, key: 'k', companyId: CO, approvalId: 'ap1', action: 'approve', userId: 'u1', note: '', warn: (m, x) => h.warns.push([m, x]), ...over });
  return h;
}

const WROTE = { issueId: 'is1', body: '[自動] アプリで承認されました（「送信の承認」・承認の id: ap1）。', actorUserId: 'u1' };

test('key がある人の承認は画面と同じ口で決める（本体が課題つきで起こすので、SDK もコメントも使わない）', async () => {
  const h = host();
  assert.deepEqual(await h.run(), { applied: true });
  assert.deepEqual(h.page, [{ id: 'ap1', action: 'approve', note: '', key: 'k' }]);
  assert.deepEqual([h.sdk.length, h.comments.length], [0, 0]);
});

test('未完了の blocker がある課題は本体が起こさないので、課題に書いて起こす（2026-12-24 の実物の形）', async () => {
  const h = host({ blockers: [{ id: 'b1', status: 'blocked' }] });
  await h.run();
  assert.deepEqual([h.comments, h.sdk.length], [[WROTE], 0]);
  const done = host({ blockers: [{ id: 'b1', status: 'done' }] });
  await done.run();
  assert.equal(done.comments.length, 0, '済んだ blocker は数えない');
});

test('却下は、理由つきで課題に書いて起こす', async () => {
  const h = host();
  await h.run({ action: 'reject', note: '宛先が違う' });
  assert.equal(h.page[0].action, 'reject');
  assert.deepEqual(h.comments, [{ issueId: 'is1', body: '[自動] アプリで却下されました（「送信の承認」・承認の id: ap1）。\n理由: 宛先が違う', actorUserId: 'u1' }]);
});

test('key が無い人は SDK で決めるだけ（SDK が必ず起こす回と 2 つ並べない）', async () => {
  const h = host({ blockers: [{ id: 'b1', status: 'todo' }] });
  assert.deepEqual(await h.run({ key: null, note: 'お願いします' }), { applied: true });
  assert.deepEqual(h.sdk, [{ id: 'ap1', action: 'approve', actorUserId: 'u1', decisionNote: 'お願いします' }]);
  assert.deepEqual([h.page.length, h.comments.length], [0, 0]);
});

test('先頭の課題が閉じている時は、開いた課題に書いて起こす。担当が依頼した担当と違う・課題が無い・読めない時は SDK で決める', async () => {
  const closed = { id: 'is0', status: 'done', assigneeAgentId: 'g1', linked: true };
  const mine = { id: 'is1', status: 'in_review', assigneeAgentId: 'g1', linked: true };
  const h = host({ issues: [closed, mine] });
  await h.run();
  assert.deepEqual([h.page.length, h.sdk.length, h.comments], [1, 0, [WROTE]]);
  for (const issues of [[{ ...mine, assigneeAgentId: 'g2' }], [{ ...mine, assigneeAgentId: null }], [closed], []]) {
    const x = host({ issues });
    assert.deepEqual(await x.run(), { applied: true });
    assert.deepEqual([x.page.length, x.sdk.length, x.comments.length], [0, 1, 0]);
  }
  const down = host();
  down.dc.approvalIssues = async () => { throw new Error('down'); };
  assert.deepEqual(await down.run(), { applied: true });
  assert.deepEqual([down.page.length, down.sdk.length], [0, 1]);
});

test('画面の口が失敗した時: 反映されていなければ SDK で決める。返事だけ失敗した時は、5xx なら課題に書いて起こす', async () => {
  const fail = (status, applied) => { const h = host(); h.dc.decideApproval = async () => { if (applied) h.approval.status = 'approved'; throw Object.assign(new Error('x'), { status }); }; return h; };
  for (const [status, applied, comments] of [[401, false, 0], [502, false, 0], [0, true, 0], [502, true, 1]]) {
    const h = fail(status, applied);
    assert.deepEqual(await h.run(), { applied: true });
    assert.deepEqual([h.sdk.length, h.comments.length], [1, comments], `${status} 反映 ${applied}`);
  }
});

test('もう決まっていた承認・ほぼ同時に別の人が決めた承認は、起こさず applied: false。別の会社の承認は決めない', async () => {
  for (const over of [{}, { key: null }, { action: 'approve' }]) {
    const h = host({ status: 'approved', blockers: [{ id: 'b1', status: 'todo' }] });
    assert.deepEqual(await h.run(over), { applied: false });
    assert.deepEqual([h.page.length, h.comments.length], [0, 0]);
  }
  const race = host({ blockers: [{ id: 'b1', status: 'todo' }] });
  race.dc.decideApproval = async () => ({ status: 'approved', decidedByUserId: 'u2' });
  assert.deepEqual(await race.run(), { applied: false });
  assert.equal(race.comments.length, 0);
  const x = host();
  await assert.rejects(x.run({ companyId: 'co2' }), /not found/);
  assert.deepEqual([x.page.length, x.sdk.length], [0, 0]);
});

test('決めた後の起こしが失敗しても、承認は反映済みとして返す（押し直させない）', async () => {
  const h = host({ blockers: [{ id: 'b1', status: 'todo' }] });
  h.ctx.issues.createComment = async () => { throw new Error('down'); };
  assert.deepEqual(await h.run(), { applied: true });
  assert.equal(h.warns.length, 1);
});

test('口: 承認は画面と同じ path に、押した人の key と一言で送る', async t => {
  const seen = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }).on('end', () => { seen.push([req.method, req.url, req.headers.authorization, b]); res.setHeader('content-type', 'application/json'); res.end(req.method === 'GET' ? '[{"id":"is1"}]' : '{"status":"approved"}'); }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const dc = createDecisionsClient({ baseUrl: `http://127.0.0.1:${srv.address().port}` });
  await dc.decideApproval('a 1', 'approve', { note: '' }, 'K');
  await dc.decideApproval('a 1', 'reject', { note: 'だめ' }, 'K');
  assert.deepEqual(await dc.approvalIssues('a 1', 'K'), [{ id: 'is1' }]);
  await assert.rejects(dc.decideApproval('a 1', 'delete', {}, 'K'));
  assert.deepEqual(seen, [['POST', '/api/approvals/a%201/approve', 'Bearer K', '{"decisionNote":null}'], ['POST', '/api/approvals/a%201/reject', 'Bearer K', '{"decisionNote":"だめ"}'], ['GET', '/api/approvals/a%201/issues', 'Bearer K', '']]);
});

// 2026-12-24 の実物: 回線が詰まり、signal を見ない fetch（plugin の ctx.http.fetch）が止まったまま、呼び出し全体の上限に当たった
test('通信が止まったまま中断の合図も効かない時も、時間の上限で諦めて SDK で決める', async () => {
  const stuck = () => new Promise(() => {});
  const keep = setInterval(() => {}, 1000);
  try {
    const dc = createDecisionsClient({ baseUrl: 'http://x', timeoutMs: 20, fetch: stuck });
    await assert.rejects(dc.approvalIssues('a', 'K'), e => e.status === 0);
    const h = host(); h.dc.approvalIssues = dc.approvalIssues;
    assert.deepEqual(await h.run(), { applied: true });
    assert.deepEqual([h.page.length, h.sdk.length], [0, 1]);
    const d = host(); d.dc.decideApproval = dc.decideApproval;
    assert.deepEqual(await d.run(), { applied: true });
    assert.deepEqual([d.sdk.length, d.comments.length], [1, 0]);
    // 返事の本文で止まった時: 読む口は失敗・書く口は本体が済ませているので成功
    const half = createDecisionsClient({ baseUrl: 'http://x', timeoutMs: 20, fetch: async () => ({ ok: true, status: 200, json: stuck }) });
    await assert.rejects(half.approvalIssues('a', 'K'), e => e.status === 0);
    assert.equal(await half.decideApproval('a', 'approve', {}, 'K'), null);
  } finally { clearInterval(keep); }
});
