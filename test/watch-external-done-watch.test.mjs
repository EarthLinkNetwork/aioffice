// 整合の見張りの試験（範囲: docs/review/2026-12-08-send-ask-and-reconcile-scope.md の保証 R1〜R5）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../plugins/watch/src/external-done-watch-lib.mjs';
import { externalDoneWatchChecks } from '../plugins/watch/src/heartbeat-lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-12-08T10:00:00Z');
const issue = (o = {}) => ({ id: 'i1', identifier: 'EX-24124', title: 'PR レビュー: example-org/widget#1366 ci: SCANOSS', status: 'blocked', createdAt: '2026-12-07T23:10:00Z', assigneeAgentId: 'rev', description: '', ...o });
const pr = (o = {}) => ({ state: 'open', merged: false, merged_at: null, closed_at: null, html_url: 'https://github.com/example-org/widget/pull/1366', ...o });
const rv = (login, state, at, id = `${login}-${at}`) => ({ id, user: { login }, state, submitted_at: at, html_url: `https://github.com/example-org/widget/pull/1366#pullrequestreview-${id}` });

test('R1 isPrReviewIssue: 題に「PR レビュー」があり blocked・in_review の課題だけ（動いている最中の in_progress・todo は触らない）', () => {
  assert.equal(L.isPrReviewIssue(issue()), true);
  assert.equal(L.isPrReviewIssue(issue({ status: 'in_review' })), true);
  assert.equal(L.isPrReviewIssue(issue({ title: '要対応: PR レビュー example-org/widget#1334 — 判断できない' })), true);
  for (const status of ['in_progress', 'todo', 'done', 'cancelled']) assert.equal(L.isPrReviewIssue(issue({ status })), false, status);
  assert.equal(L.isPrReviewIssue(issue({ title: 'Zenn の返信' })), false);
});

test('R1 prRefOf: 本文に別の PR（依存先など）の URL があっても、題の <repo>#<番号> を先に読む', () => {
  const i = issue({ title: '要対応: PR レビュー example-org/widget#1366 — 判断できない', description: '依存先 https://github.com/example-org/widget/pull/1360 の merge を待つ' });
  assert.equal(L.prRefOf(i).number, 1366);
  // 題の URL も本文より先
  assert.equal(L.prRefOf(issue({ title: 'PR レビュー https://github.com/o/r/pull/5', description: 'https://github.com/o/r/pull/4' })).number, 5);
});

test('R1 prRefOf: 承認の payload → 題 → 本文の URL の順に PR を読む', () => {
  assert.deepEqual(L.prRefOf(issue(), [{ payload: { repo: 'o/r', prNumber: 7 } }]), { repo: 'o/r', number: 7, url: 'https://github.com/o/r/pull/7' });
  assert.equal(L.prRefOf(issue({ title: 'PR レビュー', description: '依頼 https://github.com/sample-org/sample-app/pull/1279 です' })).repo, 'sample-org/sample-app');
  assert.deepEqual(L.prRefOf(issue()), { repo: 'example-org/widget', number: 1366, url: 'https://github.com/example-org/widget/pull/1366' });
  assert.equal(L.prRefOf(issue({ title: 'PR レビュー: 番号なし' })), null);
});

test('R1 judgePr: merge 済み・close・持ち主の承認（課題の後）は閉じる。コメントの 1 行目が事後報告', () => {
  const m = L.judgePr({ issue: issue(), pr: pr({ state: 'closed', merged: true, merged_at: '2026-12-08T08:12:51Z', merged_by: { login: 'demo-owner' } }), ownerLogin: 'demo-owner', ownerName: '持ち主' });
  assert.equal(m.action, 'close'); assert.equal(m.how, 'merged');
  assert.equal(m.comment, '持ち主 が GitHub で 12-08 17:12 に merge 済みなので閉じました（https://github.com/example-org/widget/pull/1366）（整合の見張り）');
  const c = L.judgePr({ issue: issue(), pr: pr({ state: 'closed', closed_at: '2026-12-08T01:00:00Z' }), ownerLogin: 'u', ownerName: '持ち主' });
  assert.equal(c.how, 'closed'); assert.equal(c.comment, 'PR は GitHub で 12-08 10:00 に merge されずに close 済みなので閉じました（https://github.com/example-org/widget/pull/1366）（整合の見張り）');
  const a = L.judgePr({ issue: issue(), pr: pr(), reviews: [rv('demo-owner', 'APPROVED', '2026-12-08T08:12:51Z')], ownerLogin: 'Demo-Owner', ownerName: '持ち主' });
  assert.equal(a.action, 'close'); assert.equal(a.how, 'approved');
  assert.match(a.comment, /^持ち主が GitHub で 12-08 17:12 に承認済みなので閉じました（https:\/\/github\.com\/.*pullrequestreview-/);
  assert.match(a.note, /^持ち主が GitHub で 12-08 17:12 に承認済み$/);
});

test('E5 judgePr: merge せずに close した PR は、閉じた人（GitHub の issue の closed_by）が分かれば名前で書く', () => {
  const c = L.judgePr({ issue: issue(), pr: pr({ state: 'closed', closed_at: '2026-12-08T01:00:00Z' }), ownerLogin: 'demo-owner', ownerName: '持ち主', closedBy: 'dependabot-bot' });
  assert.equal(c.how, 'closed'); assert.equal(c.by, 'dependabot-bot');
  assert.equal(c.comment, 'dependabot-bot が GitHub で 12-08 10:00 に PR を merge せずに close 済みなので閉じました（https://github.com/example-org/widget/pull/1366）（整合の見張り）');
  const o = L.judgePr({ issue: issue(), pr: pr({ state: 'closed', closed_at: '2026-12-08T01:00:00Z' }), ownerLogin: 'demo-owner', ownerName: '持ち主', closedBy: 'Demo-Owner' });
  assert.equal(o.by, '持ち主', '鍵の持ち主は会社の持ち主の名前');
  assert.equal(L.prIssuePath({ repo: 'example-org/widget', number: 1345 }), '/repos/example-org/widget/issues/1345');
});

test('R1 judgePr: 課題より前の持ち主の承認・後から変更を求めた持ち主・COMMENTED だけでは閉じない', () => {
  assert.equal(L.judgePr({ issue: issue(), pr: pr(), reviews: [rv('u', 'APPROVED', '2026-12-01T00:00:00Z')], ownerLogin: 'u', ownerName: '持ち主' }).action, 'none');
  assert.equal(L.judgePr({ issue: issue(), pr: pr(), reviews: [rv('u', 'APPROVED', '2026-12-08T01:00:00Z'), rv('u', 'CHANGES_REQUESTED', '2026-12-08T02:00:00Z')], ownerLogin: 'u', ownerName: '持ち主' }).action, 'none');
  // 承認の後の COMMENTED は承認を消さない（GitHub と同じ見方）
  assert.equal(L.judgePr({ issue: issue(), pr: pr(), reviews: [rv('u', 'APPROVED', '2026-12-08T01:00:00Z'), rv('u', 'COMMENTED', '2026-12-08T02:00:00Z')], ownerLogin: 'u', ownerName: '持ち主' }).action, 'close');
  // 鍵の持ち主が分からない会社（持ち主が別の人）は、承認では閉じない
  assert.equal(L.judgePr({ issue: issue(), pr: pr(), reviews: [rv('u', 'APPROVED', '2026-12-08T01:00:00Z')], ownerLogin: null, ownerName: '利用者' }).action, 'notify');
});

test('R1 judgePr: 持ち主でない人の承認は閉じずに 1 回だけ知らせる。bot は数えない', () => {
  const n = L.judgePr({ issue: issue(), pr: pr(), reviews: [rv('Demo-Reviewer-sti', 'APPROVED', '2026-12-08T05:02:00Z', 'r9'), rv('dependabot[bot]', 'APPROVED', '2026-12-08T05:03:00Z')], ownerLogin: 'u', ownerName: '持ち主' });
  assert.equal(n.action, 'notify');
  assert.deepEqual(n.items.map(x => x.id), ['r9']);
  assert.match(n.comment, /^GitHub の知らせ: Demo-Reviewer-sti が 12-08 14:02 に承認しました（.*）。持ち主の承認・merge ではないので、この課題は閉じていません。$/);
  assert.equal(L.judgePr({ issue: issue(), pr: pr(), reviews: [rv('Demo-Reviewer-sti', 'APPROVED', '2026-12-08T05:02:00Z', 'r9')], ownerLogin: 'u', ownerName: '持ち主', notified: new Set(['r9']) }).action, 'none');
});

test('R3 dupApprovals: 同じ担当・同じ題・同じ本文は新しい 1 枚を残す（宛先の書き方の違いは見ない・Zenn の 3 枚の型）', () => {
  const ap = (id, createdAt, p = {}, o = {}) => ({ id, status: 'pending', type: 'request_board_approval', requestedByAgentId: 'b6c1', createdAt, payload: { title: '送信の承認 (本文あり): Make Your Agent（Zenn・SNS公開返信） / 会社情報', replyBody: 'ありがとうございます。', ...p }, ...o });
  const g = L.dupApprovals([
    ap('b0891dc2', '2026-12-04T01:12:57Z', { to: null }),
    ap('37515bbf', '2026-12-04T15:04:30Z', { to: 'Make Your Agent（Zenn・SNS公開返信）' }),
    ap('6295c7a8', '2026-12-04T15:34:52Z', { to: '宛先: Make Your Agent（Zenn・SNS公開返信）' }),
    ap('other', '2026-12-04T16:00:00Z', { replyBody: '別の本文' }),
    ap('mail1', '2026-12-04T16:00:00Z', { title: 'メール整理の提案 1' }), ap('mail2', '2026-12-04T17:00:00Z', { title: 'メール整理の提案 1' }),
    ap('x1', '2026-12-04T16:00:00Z', {}, { requestedByAgentId: 'zzz' }),
  ]);
  assert.equal(g.length, 1);
  assert.equal(g[0].keep.id, '6295c7a8');
  assert.deepEqual(g[0].drop.map(a => a.id), ['37515bbf', 'b0891dc2']);
  // 本文の無い承認は宛先と手段で見る
  const h = L.dupApprovals([ap('a', '2026-12-01T00:00:00Z', { replyBody: '', to: 'x@example.com' }), ap('b', '2026-12-02T00:00:00Z', { replyBody: '', to: 'y@example.com' })]);
  assert.equal(h.length, 0);
});

test('R2 staleDecisions: 決まって 24 時間 blocked・開いたカードなし・「あとで」でない物だけ（EX-11508 の型）', () => {
  const issues = new Map([
    ['i11508', { id: 'i11508', identifier: 'EX-11508', status: 'blocked', assigneeAgentId: 'adm' }],
    ['i17711', { id: 'i17711', identifier: 'EX-17711', status: 'blocked', assigneeAgentId: 'adm' }],
    ['iNew', { id: 'iNew', identifier: 'EX-9', status: 'blocked', assigneeAgentId: 'adm' }],
    ['iOpen', { id: 'iOpen', identifier: 'EX-8', status: 'blocked', assigneeAgentId: 'adm' }],
    ['iNoAgent', { id: 'iNoAgent', identifier: 'EX-7', status: 'blocked' }],
  ]);
  const card = (id, iid, chosen, decidedAt, o = {}) => ({ id, status: 'decided', originIssueId: iid, chosenOptionId: chosen, decidedAt, title: '返金: どうしますか', options: [{ id: 'done' }, { id: 'later' }], ...o });
  const decided = [
    card('f9cd', 'i11508', 'done', '2026-11-26T09:22:08Z'),
    card('fc56', 'i17711', 'later', '2026-11-26T16:30:22Z'),
    card('new', 'iNew', 'done', '2026-12-08T01:00:00Z'),
    card('op', 'iOpen', 'done', '2026-12-01T00:00:00Z'),
    card('na', 'iNoAgent', 'done', '2026-12-01T00:00:00Z'),
    card('read', 'i11508', 'read', '2026-12-01T00:00:00Z', { title: '通知: x', options: [{ id: 'read' }] }),
  ];
  const open = [{ id: 'o1', status: 'open', originIssueId: 'iOpen' }];
  const out = L.staleDecisions({ decided, open, issues, now: NOW, woken: {} });
  assert.deepEqual(out.map(x => x.issue.identifier), ['EX-11508']);
  assert.equal(L.staleDecisions({ decided, open, issues, now: NOW, woken: { f9cd: { at: 'x' } } }).length, 0, '同じカードで 2 回起こさない');
  const w = L.wakeBody(out[0]);
  assert.deepEqual(w.payload, { issueId: 'i11508', taskId: 'i11508', decisionId: 'f9cd' });
  assert.match(w.reason, /答え done が 11-26 18:22 に出たのに、EX-11508 が止まったまま/);
  assert.equal(L.agentSpokeAfter([{ authorUserId: 'u', createdAt: '2026-11-26T09:22:09Z' }], Date.parse('2026-11-26T09:22:08Z')), false, '人のコメント（カードの効果）は数えない');
  assert.equal(L.agentSpokeAfter([{ authorAgentId: 'adm', createdAt: '2026-11-26T09:30:00Z' }], Date.parse('2026-11-26T09:22:08Z')), true);
});

test('R4 addClosed・externalDoneFor: 14 日より古い物を落とし、会社と時刻で絞って新しい順に渡す', () => {
  const items = L.addClosed([{ at: '2026-11-01T00:00:00Z', issueId: 'old', how: 'merged', companyId: 'C' }], [{ at: '2026-12-08T09:00:00Z', issueId: 'i1', identifier: 'EX-24124', title: 'PR レビュー: x', by: '持ち主', how: 'approved', companyId: 'C' }, { at: '2026-12-08T09:30:00Z', issueId: 'i2', identifier: 'DEV-1', title: 'y', by: '利用者', how: 'merged', companyId: 'D' }], NOW);
  assert.deepEqual(items.map(x => x.issueId), ['i2', 'i1']);
  const got = L.externalDoneFor({ items }, { companyId: 'C', since: Date.parse('2026-12-08T08:00:00Z') });
  assert.deepEqual(got, [{ issueId: 'i1', issue: 'EX-24124', title: 'PR レビュー: x', by: '持ち主', how: 'approved', at: '2026-12-08T09:00:00Z', doneAt: null }]);
  assert.deepEqual(L.externalDoneFor(null, { companyId: 'C', since: 0 }), []);
});

// ---- 見張り全体（Paperclip と GitHub の偽物で） ----
const fake = () => {
  const live = { runs: [], status: {}, resumeFail: false };
  const patches = []; const rejects = []; const pauses = []; const wakes = []; const cancels = []; const ghReads = [];
  const issues = {
    i1: issue(),
    i2: { id: 'i2', identifier: 'EX-11508', title: 'MINISFORUM 返金', status: 'blocked', assigneeAgentId: 'adm', createdAt: '2026-11-20T00:00:00Z' },
  };
  const approvals = { i1: [{ id: '14c2b697-aaaa', status: 'pending', type: 'request_board_approval', requestedByAgentId: 'rev', payload: { kind: 'pr-review-approve', repo: 'example-org/widget', prNumber: 1366 } }] };
  const comments = { i2: [{ authorUserId: 'u', createdAt: '2026-11-26T09:22:09Z', body: 'やった' }] };
  const srv = createServer((req, res) => {
    let body = ''; req.on('data', d => { body += d; }); req.on('end', () => {
      const u = new URL(req.url, 'http://x'); const send = v => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      let m;
      if (u.pathname === '/gh/user') { ghReads.push('user'); return send({ login: 'demo-owner' }); }
      if (u.pathname === '/gh/repos/example-org/widget/pulls/1366') { ghReads.push('pr'); return send(pr()); }
      if (u.pathname === '/gh/repos/example-org/widget/pulls/1366/reviews') { ghReads.push('reviews'); return send([rv('demo-owner', 'APPROVED', '2026-12-08T08:12:51Z', 'r1')]); }
      if ((m = u.pathname.match(/^\/api\/companies\/C1\/issues$/))) { const st = u.searchParams.get('status'); return send(Object.values(issues).filter(i => i.status === st)); }
      if (u.pathname === '/api/companies/C1/agents') return send(['rev', 'adm'].map(id => ({ id, status: live.status[id] || 'idle' })));
      if (u.pathname === '/api/companies/C1/decisions') return send(u.searchParams.get('status') === 'decided' ? [{ id: 'f9cd', status: 'decided', originIssueId: 'i2', chosenOptionId: 'done', decidedAt: '2026-11-26T09:22:08Z', title: '返金', options: [{ id: 'done' }] }] : [{ id: 'card1', status: 'open', originIssueId: 'i1', title: 'PR', options: [{ id: 'go' }, { id: 'drop' }] }]);
      if (u.pathname === '/api/companies/C1/approvals') return send(Object.values(approvals).flat().filter(a => a.status === 'pending'));
      if (u.pathname === '/api/companies/C1/live-runs') return send(live.runs);
      if ((m = u.pathname.match(/^\/api\/issues\/([^/]+)\/approvals$/))) return send(approvals[m[1]] || []);
      if ((m = u.pathname.match(/^\/api\/issues\/([^/]+)\/comments$/))) return send(comments[m[1]] || []);
      if ((m = u.pathname.match(/^\/api\/issues\/([^/]+)$/)) && req.method === 'PATCH') { const b = JSON.parse(body); patches.push({ id: m[1], ...b }); issues[m[1]] = { ...issues[m[1]], status: b.status }; return send(issues[m[1]]); }
      if ((m = u.pathname.match(/^\/api\/approvals\/([^/]+)\/issues$/))) { const k = Object.keys(approvals).find(k => approvals[k].some(a => a.id === m[1])); return send(k ? [issues[k]] : []); }
      if ((m = u.pathname.match(/^\/api\/approvals\/([^/]+)\/reject$/))) { rejects.push({ id: m[1], ...JSON.parse(body) }); for (const k of Object.keys(approvals)) approvals[k] = approvals[k].map(a => (a.id === m[1] ? { ...a, status: 'rejected' } : a)); return send({}); }
      if ((m = u.pathname.match(/^\/api\/agents\/([^/]+)\/(pause|resume)$/))) {
        pauses.push(`${m[2]}:${m[1]}`);
        if (m[2] === 'resume' && live.resumeFail) { res.writeHead(500); return res.end('{}'); }
        live.status[m[1]] = m[2] === 'pause' ? 'paused' : 'idle'; return send({});
      }
      if ((m = u.pathname.match(/^\/api\/agents\/([^/]+)\/wakeup$/))) { wakes.push({ agent: m[1], ...JSON.parse(body) }); return send({}); }
      if ((m = u.pathname.match(/^\/api\/decisions\/([^/]+)\/cancel$/))) { cancels.push(m[1]); return send({}); }
      res.writeHead(404); res.end('{}');
    });
  });
  return { srv, patches, rejects, pauses, wakes, cancels, ghReads, issues, live, approvals };
};
const run = (envx, args = []) => new Promise((resolve, reject) => {
  const p = spawn(process.execPath, [path.join(HERE, 'watch-fixture.mjs'), 'external-done', ...args], { env: { PATH: process.env.PATH, PAPERCLIP_API_KEY: 'k', GH_TOKEN_PR_REVIEW: 'g', EXTERNAL_DONE_COMPANIES: 'C1', ...envx } });
  let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
  p.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}: ${out}`))));
});

test('R5 external-done-watch.mjs: dry-run は書かない。本番は閉じる・取り下げ（止めて戻す）・カードの取り消し・起こし直し・記録と heartbeat', async () => {
  const f = fake();
  await new Promise(r => f.srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${f.srv.address().port}`;
  const dir = mkdtempSync(path.join(tmpdir(), 'external-done-'));
  // C1 を EX の持ち主として読ませるため、会社の id の代わりに持ち主の名前を env で渡す
  const envx = { PAPERCLIP_API_URL: `${base}/api`, GITHUB_API_URL: `${base}/gh`, HEARTBEAT_DIR: dir, EXTERNAL_DONE_STATE: path.join(dir, 'state.json'), EXTERNAL_DONE_CLOSED: path.join(dir, 'closed.json'), EXTERNAL_DONE_OWNERS: 'C1:持ち主' };
  try {
    const dry = await run(envx, ['--dry-run']);
    assert.match(dry, /dry close EX-24124（example-org\/widget#1366・approved・持ち主）/);
    assert.match(dry, /dry wake EX-11508/);
    assert.equal(f.patches.length + f.rejects.length + f.wakes.length, 0);
    assert.equal(existsSync(path.join(dir, 'state.json')), false);
    assert.equal(existsSync(path.join(dir, 'external-done-watch.json')), false);

    await run(envx);
    assert.deepEqual(f.patches.map(p => [p.id, p.status]), [['i1', 'done']]);
    assert.match(f.patches[0].comment, /^持ち主が GitHub で 12-08 17:12 に承認済みなので閉じました/);
    assert.deepEqual(f.rejects.map(r => r.id), ['14c2b697-aaaa']);
    assert.match(f.rejects[0].decisionNote, /^外で片付いた: 持ち主が GitHub で 12-08 17:12 に承認済み/);
    assert.deepEqual(f.pauses, ['pause:rev', 'resume:rev'], '取り下げで担当が起きないよう止めて戻す');
    assert.deepEqual(f.cancels, ['card1']);
    assert.deepEqual(f.wakes.map(w => [w.agent, w.payload.issueId]), [['adm', 'i2']]);
    const closed = JSON.parse(readFileSync(path.join(dir, 'closed.json'), 'utf8'));
    assert.deepEqual(closed.items.map(x => [x.identifier, x.by, x.how, x.companyId]), [['EX-24124', '持ち主', 'approved', 'C1']]);
    const hb = JSON.parse(readFileSync(path.join(dir, 'external-done-watch.json'), 'utf8'));
    assert.ok(hb.okAt); assert.equal(hb.counts.closed, 1); assert.equal(hb.counts.woken, 1);

    // 2 回目: 同じカードで起こさない・閉じた課題は一覧に出ない
    await run(envx);
    assert.equal(f.wakes.length, 1);
    assert.equal(f.patches.length, 1);
  } finally { f.srv.close(); }
});

test('R5 external-done-watch.mjs: EXTERNAL_DONE_WRITE=0 は書かない・GitHub の鍵が無ければ PR は見ない', async () => {
  const f = fake();
  await new Promise(r => f.srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${f.srv.address().port}`;
  const dir = mkdtempSync(path.join(tmpdir(), 'external-done-'));
  const envx = { PAPERCLIP_API_URL: `${base}/api`, GITHUB_API_URL: `${base}/gh`, HEARTBEAT_DIR: dir, EXTERNAL_DONE_STATE: path.join(dir, 'state.json'), EXTERNAL_DONE_CLOSED: path.join(dir, 'closed.json'), EXTERNAL_DONE_OWNERS: 'C1:持ち主' };
  try {
    const out = await run({ ...envx, EXTERNAL_DONE_WRITE: '0' });
    assert.match(out, /\(書かない\) close EX-24124/);
    assert.equal(f.patches.length + f.rejects.length + f.wakes.length, 0);
    const noGh = await run({ ...envx, GH_TOKEN_PR_REVIEW: '', EXTERNAL_DONE_WRITE: '0' });
    assert.match(noGh, /GitHub の設定 が無いので PR の課題は見ない/);
    assert.equal(f.ghReads.length, 3, '鍵の無い回は GitHub を読まない');
  } finally { f.srv.close(); }
});

test('R5 external-done-watch.mjs: 担当が動いている間は取り下げず、閉じた課題の承認待ちを次の回に取り下げる', async () => {
  const f = fake();
  f.live.runs = [{ id: 'run1', agentId: 'rev' }];
  await new Promise(r => f.srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${f.srv.address().port}`;
  const dir = mkdtempSync(path.join(tmpdir(), 'external-done-'));
  const envx = { PAPERCLIP_API_URL: `${base}/api`, GITHUB_API_URL: `${base}/gh`, HEARTBEAT_DIR: dir, EXTERNAL_DONE_STATE: path.join(dir, 'state.json'), EXTERNAL_DONE_CLOSED: path.join(dir, 'closed.json'), EXTERNAL_DONE_OWNERS: 'C1:持ち主' };
  try {
    await run(envx);
    assert.deepEqual(f.patches.map(p => [p.id, p.status]), [['i1', 'done']]);
    assert.equal(f.rejects.length, 0, '動いている担当は止めない');
    assert.deepEqual(f.pauses, []);
    assert.ok(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')).withdraw['14c2b697-aaaa'], '取り下げを覚えに積む');
    f.live.runs = [];
    await run(envx);
    assert.deepEqual(f.rejects.map(r => r.id), ['14c2b697-aaaa']);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')).withdraw, {});
  } finally { f.srv.close(); }
});

test('R5 heartbeat: 75 分より古いと止まり（30 分ごとの 2 回の取りこぼしまでは鳴らさない）・記録が無ければ見ない・heartbeat-watch が読む', () => {
  const now = Date.parse('2026-12-08T10:00:00Z');
  assert.deepEqual(externalDoneWatchChecks(null, now), []);
  assert.equal(externalDoneWatchChecks({ okAt: '2026-12-08T09:00:00Z' }, now)[0].ok, true);
  const c = externalDoneWatchChecks({ okAt: '2026-12-08T08:30:00Z', lastError: { code: 'gh:401' } }, now)[0];
  assert.equal(c.ok, false); assert.equal(c.name, 'external-done-watch');
  assert.match(c.detail, /gh:401/);
  assert.match(c.fix, /管理者/);
  assert.equal(typeof externalDoneWatchChecks, 'function');
});

test('R3 closedOriginApprovals: 結び付いた課題が全部、承認の後に閉じた承認待ちだけ（office.md の整合の見回りで閉じた課題）', () => {
  const a = (id, createdAt, o = {}) => ({ id, status: 'pending', type: 'request_board_approval', requestedByAgentId: 'adm', createdAt, payload: { title: '送信の承認 (本文あり): x' }, ...o });
  const linked = { p1: [{ status: 'done', completedAt: '2026-12-08T05:00:00Z', identifier: 'EX-1' }], p2: [{ status: 'done', completedAt: '2026-12-01T00:00:00Z' }], p3: [{ status: 'blocked' }], p4: [], p5: null, p6: [{ status: 'cancelled', cancelledAt: '2026-12-08T05:00:00Z' }, { status: 'done', completedAt: '2026-12-08T05:00:00Z' }] };
  const out = L.closedOriginApprovals([a('p1', '2026-12-08T01:00:00Z'), a('p2', '2026-12-08T01:00:00Z'), a('p3', '2026-12-08T01:00:00Z'), a('p4', '2026-12-08T01:00:00Z'), a('p5', '2026-12-08T01:00:00Z'), a('p6', '2026-12-08T01:00:00Z'), a('m', '2026-12-08T01:00:00Z', { payload: { title: 'メール整理の提案 3' } })], id => linked[id] ?? null);
  assert.deepEqual(out.map(x => x.approval.id), ['p1', 'p6']);
  assert.equal(out[0].issue.identifier, 'EX-1');
});

test('R3 external-done-watch.mjs: 担当が「返信済みなので閉じました」で閉じた課題に残った送信の承認を取り下げる', async () => {
  const f = fake();
  f.issues.i3 = { id: 'i3', identifier: 'EX-30', title: '返信: 取材の件', status: 'done', completedAt: '2026-12-08T06:00:00Z', assigneeAgentId: 'adm', createdAt: '2026-12-08T00:00:00Z' };
  f.approvals.i3 = [{ id: 'ap3-0000', status: 'pending', type: 'request_board_approval', requestedByAgentId: 'adm', createdAt: '2026-12-08T01:00:00Z', payload: { title: '送信の承認 (本文あり): 担当Bさん / 取材', replyBody: 'よろしくお願いします。' } }];
  await new Promise(r => f.srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${f.srv.address().port}`;
  const dir = mkdtempSync(path.join(tmpdir(), 'external-done-'));
  const envx = { PAPERCLIP_API_URL: `${base}/api`, GITHUB_API_URL: `${base}/gh`, HEARTBEAT_DIR: dir, EXTERNAL_DONE_STATE: path.join(dir, 'state.json'), EXTERNAL_DONE_CLOSED: path.join(dir, 'closed.json'), EXTERNAL_DONE_OWNERS: 'C1:持ち主' };
  try {
    const out = await run(envx);
    assert.ok(f.rejects.some(r => r.id === 'ap3-0000' && /^外で片付いた: 元の課題 EX-30 が閉じたので取り下げた/.test(r.decisionNote)), out);
    assert.ok(f.rejects.some(r => r.id === '14c2b697-aaaa'), 'PR の課題の承認も取り下げる（同じ覚えで 1 回だけ）');
    assert.equal(f.rejects.length, 2);
    assert.match(out, /failed=0/);
  } finally { f.srv.close(); }
});

test('R5 heartbeat: okAt が新しくても、戻せなかった担当・GitHub の鍵の切れ・鍵が無い時はすぐ鳴らし、1 件ずつの失敗・GitHub の通信の落ちは 2 回続いたら鳴らす', () => {
  const now = Date.parse('2026-12-08T10:00:00Z'); const okAt = '2026-12-08T09:50:00Z';
  const at = code => ({ okAt, lastError: { code, at: okAt } });
  for (const code of ['resume-failed', 'gh:401', 'gh:403', 'gh:no-token', 'gh:401 resume-failed', 'partial:1 resume-failed']) {
    const c = externalDoneWatchChecks(at(code), now)[0];
    assert.equal(c.ok, false, code); assert.match(c.detail, new RegExp(code.split(' ')[0]), code);
  }
  assert.match(externalDoneWatchChecks({ ...at('resume-failed'), resumeOwed: 1 }, now)[0].detail, /止めたまま戻せていない担当 1/);
  for (const code of ['partial:2', 'gh:net', 'gh:502']) {
    assert.equal(externalDoneWatchChecks({ ...at(code), failStreak: 1 }, now)[0].ok, true, `${code} 1 回目は鳴らさない`);
    const c = externalDoneWatchChecks({ ...at(code), failStreak: 2 }, now)[0];
    assert.equal(c.ok, false, `${code} 2 回続いたら鳴らす`); assert.match(c.detail, /2 回続けて/);
  }
  assert.equal(externalDoneWatchChecks({ okAt, lastError: null, failStreak: 0 }, now)[0].ok, true);
});

test('R5 external-done-watch.mjs: 取り下げの後に担当を戻せないと heartbeat に resume-failed を書き、次の回に戻し直す・鍵が無い回は gh:no-token', async () => {
  const f = fake();
  f.live.resumeFail = true;
  await new Promise(r => f.srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${f.srv.address().port}`;
  const dir = mkdtempSync(path.join(tmpdir(), 'external-done-'));
  const envx = { PAPERCLIP_API_URL: `${base}/api`, GITHUB_API_URL: `${base}/gh`, HEARTBEAT_DIR: dir, EXTERNAL_DONE_STATE: path.join(dir, 'state.json'), EXTERNAL_DONE_CLOSED: path.join(dir, 'closed.json'), EXTERNAL_DONE_OWNERS: 'C1:持ち主' };
  const hb = () => JSON.parse(readFileSync(path.join(dir, 'external-done-watch.json'), 'utf8'));
  try {
    await run(envx);
    assert.deepEqual(f.pauses, ['pause:rev', 'resume:rev']);
    let h = hb();
    assert.match(h.lastError.code, /resume-failed/);
    assert.equal(h.resumeOwed, 1);
    assert.equal(externalDoneWatchChecks(h, Date.parse(h.okAt))[0].ok, false, 'okAt が新しくても鳴る');
    assert.ok(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')).resumeOwed.rev);

    // 2 回目: まだ戻せない → 鳴り続ける（一度きりの code で黙らない）
    await run(envx);
    h = hb();
    assert.match(h.lastError.code, /resume-failed/); assert.equal(h.resumeOwed, 1);
    assert.equal(f.pauses.at(-1), 'resume:rev');

    // 3 回目: 戻せた → 覚えを消し、鳴りやむ
    f.live.resumeFail = false;
    await run(envx);
    h = hb();
    assert.equal(h.lastError, null); assert.equal(h.resumeOwed, 0); assert.equal(h.failStreak, 0);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')).resumeOwed, {});
    assert.equal(externalDoneWatchChecks(h, Date.parse(h.okAt))[0].ok, true);

    // 鍵が無い回: PR は見ず、heartbeat に gh:no-token を書いて鳴らす
    await run({ ...envx, GH_TOKEN_PR_REVIEW: '' });
    h = hb();
    assert.match(h.lastError.code, /gh:no-token/);
    assert.equal(externalDoneWatchChecks(h, Date.parse(h.okAt))[0].ok, false);
  } finally { f.srv.close(); }
});
