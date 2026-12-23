// 整合の見張りの (d) サポート窓口・(e) Slack の試験（持ち主の指摘 2026-12-22 (3)「定期的に確認して、ステータスの状況を更新する運用がうまくいっていない」・決まり L6ca4875b）。
// 実行: node --test ops/test/external-done-desk-slack.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../plugins/watch/src/external-done-watch-lib.mjs';
import { externalDoneWatchChecks } from '../plugins/watch/src/heartbeat-lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tk = (cs, rcs, o = {}) => ({ ticket: { ticketId: o.id || 'TKT-A', status: o.status || 'open', customerSeq: cs, repliedCustomerSeq: rcs, dismissedCustomerSeq: o.dis ?? 0 }, messages: [{ role: 'user', createdAt: '2026-12-21T00:00:00Z', content: 'q' }, ...(rcs ? [{ role: 'agent', createdAt: '2026-12-21T03:04:00Z', content: 'a' }] : [])] });

test('D1 deskRefOf: desk の承認の ticketId・to の最初の語 → 題の番号が 1 つだけの時。本文は見ない・部分一致しない', () => {
  assert.equal(L.deskRefOf({ title: 'x' }, [{ payload: { channel: 'desk', ticketId: 'TKT-AB-1' } }]), 'TKT-AB-1');
  assert.equal(L.deskRefOf({ title: 'x' }, [{ payload: { channel: 'desk', to: 'TKT-AB c@example.com' } }]), 'TKT-AB');
  assert.equal(L.deskRefOf({ title: 'x' }, [{ payload: { channel: 'gmail', to: 'TKT-AB c@example.com' } }]), null, 'desk でない承認は見ない');
  assert.equal(L.deskRefOf({ title: '[問い合わせ] TKT-TEST0008-DEMO ログインできない' }), 'TKT-TEST0008-DEMO');
  assert.equal(L.deskRefOf({ title: 'TKT-1 と TKT-2 の件' }), null, '題に 2 つあれば決めない');
  assert.equal(L.deskRefOf({ title: '問い合わせ', description: 'TKT-9 の続き' }), null, '本文は見ない');
});

test('D2 isSupportReplyIssue: サポート窓口が持つ「[問い合わせ] TKT-…」の開いた課題だけ（開発に回した不具合の課題・閉じた課題は見ない）', () => {
  const i = (o = {}) => ({ id: 'i', title: '[問い合わせ] TKT-A 件名', status: 'in_review', ...o });
  assert.equal(L.isSupportReplyIssue(i(), 'サポート窓口'), true);
  assert.equal(L.isSupportReplyIssue(i({ status: 'blocked' }), 'サポート窓口'), true);
  assert.equal(L.isSupportReplyIssue(i(), '開発部'), false, '回し先が開発の課題は閉じない');
  assert.equal(L.isSupportReplyIssue(i({ status: 'in_progress' }), 'サポート窓口'), false);
  assert.equal(L.isSupportReplyIssue(i({ title: 'TKT-A の不具合を直す' }), 'サポート窓口'), false);
});

test('D3 deskDone: 返信済み・返信不要・閉じたチケットは片付いた（時刻つきの事後報告）・まだの物は null', () => {
  assert.equal(L.deskDone(tk(2, 1), 'TKT-A'), null);
  const r = L.deskDone(tk(2, 2), 'TKT-A');
  assert.equal(r.how, 'desk-replied'); assert.equal(r.note, 'サポート窓口 で 12-21 12:04 に返信済み（TKT-A）');
  assert.equal(L.deskCloseComment(r, 'TKT-A'), 'サポート窓口 で 12-21 12:04 に返信済み（TKT-A）なので閉じました（サポート窓口 TKT-A）（整合の見張り）');
  assert.equal(L.deskDone(tk(2, 1, { dis: 2 }), 'TKT-A').how, 'desk-dismissed');
  assert.equal(L.deskDone(tk(2, 1, { status: 'closed' }), 'TKT-A').how, 'desk-status');
  assert.equal(L.HOW_WORD['desk-replied'], 'サポート窓口 で返信');
});

test('S1 isSlackWaitIssue・slackRecheckDue: Slack の承認・permalink・題の「Slack」の開いた課題を、12 時間に 1 回・更新から 12 時間たった時だけ', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const i = (o = {}) => ({ id: 'k', status: 'blocked', assigneeAgentId: 'off', title: '担当Aさんの契約の延長', description: '', updatedAt: '2026-12-21T00:00:00Z', ...o });
  assert.equal(L.isSlackWaitIssue(i()), false);
  assert.equal(L.isSlackWaitIssue(i(), { slackApprovalIssueIds: new Set(['k']) }), true, 'slack の承認待ちに結び付いた課題');
  assert.equal(L.isSlackWaitIssue(i({ description: '元 https://example.slack.com/archives/D0123/p1766 の返事待ち' })), true);
  assert.equal(L.isSlackWaitIssue(i({ description: '返事待ち: Slack 担当Aさんの DM' })), true, '担当が足す印');
  assert.equal(L.isSlackWaitIssue(i({ title: '担当Aさんに Slack で延長を聞く' })), true);
  assert.equal(L.isSlackWaitIssue(i({ title: 'Slack', status: 'in_progress' })), false, '動いている最中は起こさない');
  assert.equal(L.isSlackWaitIssue(i({ title: 'Slack', assigneeAgentId: null })), false, '担当のいない課題は起こさない');
  assert.equal(L.slackRecheckDue(i(), { now }), true);
  assert.equal(L.slackRecheckDue(i({ updatedAt: '2026-12-22T06:00:00Z' }), { now }), false, '担当が 6 時間前に触った');
  assert.equal(L.slackRecheckDue(i(), { now, rechecked: { k: { at: '2026-12-22T01:00:00Z' } } }), false, '11 時間前に起こした');
  assert.equal(L.slackRecheckDue(i(), { now, rechecked: { k: { at: '2026-12-21T23:00:00Z' } } }), true);
  const b = L.recheckBody(i({ identifier: 'EX-1' }));
  assert.deepEqual(b.payload, { issueId: 'k', taskId: 'k', recheck: 'slack' }, 'issueId が無いと担当の書き込みが 403');
  assert.match(b.reason, /変わりが無ければ何も書かずに終える/);
});

test('S1b slackRecheckOrder: 1 日の枠は、持ち主が今聞かれている課題（答え待ちの問い・印）→ まだ起こしていない課題 → 前に起こした古い順', () => {
  const i = (id, o = {}) => ({ id, status: 'blocked', assigneeAgentId: 'off', title: `Slack ${id}`, updatedAt: '2026-12-01T00:00:00Z', ...o });
  const order = L.slackRecheckOrder([i('old1'), i('new1', { updatedAt: '2026-12-20T00:00:00Z' }), i('ask'), i('mark', { description: '返事待ち: Slack x' }), i('done1')],
    { rechecked: { old1: { at: '2026-12-20T00:00:00Z' }, done1: { at: '2026-12-10T00:00:00Z' }, ask: { at: '2026-12-21T00:00:00Z' } }, asking: new Set(['ask']) });
  assert.deepEqual(order.map(x => x.id), ['mark', 'ask', 'new1', 'done1', 'old1']);
  assert.equal(L.isPendingInteraction({ status: 'pending' }), true);
  assert.equal(L.isPendingInteraction({ status: 'answered' }), false);
});

// Paperclip・desk の偽の口
const OLD = '2026-12-01T00:00:00Z';
const fake = () => {
  const recent = new Date().toISOString();
  const issues = {
    s1: { id: 's1', identifier: 'ALL-1', title: '[問い合わせ] TKT-AAA ログインできない', status: 'in_review', assigneeAgentId: 'sup', updatedAt: OLD },
    s2: { id: 's2', identifier: 'ALL-2', title: '[問い合わせ] TKT-BBB 請求書', status: 'in_review', assigneeAgentId: 'sup', updatedAt: OLD },
    s3: { id: 's3', identifier: 'ALL-3', title: 'TKT-CCC の不具合を直す', status: 'blocked', assigneeAgentId: 'dev', updatedAt: OLD },
    e1: { id: 'e1', identifier: 'EX-1', title: 'お客さまへの返信', status: 'blocked', assigneeAgentId: 'off', updatedAt: OLD },
    k1: { id: 'k1', identifier: 'EX-2', title: '担当Aさんの契約の延長: Slack で本人に聞く', status: 'blocked', assigneeAgentId: 'off', updatedAt: OLD },
    k2: { id: 'k2', identifier: 'EX-3', title: 'Slack の返事待ち（さっき読んだ）', status: 'blocked', assigneeAgentId: 'off', updatedAt: recent },
    k3: { id: 'k3', identifier: 'EX-4', title: '返事待ち', description: 'https://x.slack.com/archives/C1/p1', status: 'blocked', assigneeAgentId: 'zz', updatedAt: OLD },
  };
  const approvals = { e1: [{ id: 'ap-desk', status: 'pending', type: 'request_board_approval', requestedByAgentId: 'off', payload: { title: '送信の承認 (本文あり): お客さま', channel: 'desk', ticketId: 'TKT-DDD', to: 'TKT-DDD c@example.com', replyBody: '本文' } }] };
  const tickets = { 'TKT-AAA': tk(1, 1, { id: 'TKT-AAA' }), 'TKT-BBB': tk(2, 1, { id: 'TKT-BBB' }), 'TKT-CCC': tk(1, 1, { id: 'TKT-CCC' }), 'TKT-DDD': tk(1, 0, { id: 'TKT-DDD', dis: 1 }) };
  const rec = { patches: [], rejects: [], wakes: [], desk: [], cancels: [] };
  const agents = [{ id: 'sup', name: 'サポート窓口', status: 'idle' }, { id: 'dev', name: '開発部', status: 'idle' }, { id: 'off', name: '事務担当', status: 'idle' }, { id: 'zz', name: '止めた担当', status: 'paused' }];
  const srv = createServer((req, res) => {
    let body = ''; req.on('data', d => { body += d; }); req.on('end', () => {
      const u = new URL(req.url, 'http://x'); const send = v => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      let m;
      if ((m = u.pathname.match(/^\/desk\/admin\/tickets\/([^/]+)$/))) { rec.desk.push(`${req.method} ${m[1]} ${req.headers.authorization}`); return tickets[m[1]] ? send(tickets[m[1]]) : (res.writeHead(404), res.end('{}')); }
      if (u.pathname.startsWith('/desk/')) { rec.desk.push(`${req.method} ${u.pathname}`); res.writeHead(404); return res.end('{}'); }
      if (u.pathname === '/api/companies/C1/issues') return send(Object.values(issues).filter(i => i.status === u.searchParams.get('status')));
      if (u.pathname === '/api/companies/C1/agents') return send(agents);
      if (u.pathname === '/api/companies/C1/decisions') return send(u.searchParams.get('status') === 'open' ? [{ id: 'card-s1', status: 'open', originIssueId: 's1', title: 'サポート窓口 で返信を送ってください', options: [] }] : []);
      if (u.pathname === '/api/companies/C1/approvals') return send(Object.values(approvals).flat().filter(a => a.status === 'pending'));
      if (u.pathname === '/api/companies/C1/live-runs') return send([]);
      if ((m = u.pathname.match(/^\/api\/issues\/([^/]+)\/approvals$/))) return send(approvals[m[1]] || []);
      if ((m = u.pathname.match(/^\/api\/issues\/([^/]+)\/comments$/))) return send([]);
      if ((m = u.pathname.match(/^\/api\/issues\/([^/]+)\/interactions$/))) { rec.interactionReads = (rec.interactionReads || 0) + 1; return send(m[1] === 'k1' ? [{ id: 'q1', status: 'pending', title: '担当Aさんに送りましたか' }] : []); }
      if ((m = u.pathname.match(/^\/api\/issues\/([^/]+)$/)) && req.method === 'PATCH') { const b = JSON.parse(body); rec.patches.push({ id: m[1], ...b }); issues[m[1]] = { ...issues[m[1]], status: b.status }; return send(issues[m[1]]); }
      if ((m = u.pathname.match(/^\/api\/approvals\/([^/]+)\/issues$/))) { const k = Object.keys(approvals).find(k => approvals[k].some(a => a.id === m[1])); return send(k ? [issues[k]] : []); }
      if ((m = u.pathname.match(/^\/api\/approvals\/([^/]+)\/reject$/))) { rec.rejects.push({ id: m[1], ...JSON.parse(body) }); for (const k of Object.keys(approvals)) approvals[k] = approvals[k].map(a => (a.id === m[1] ? { ...a, status: 'rejected' } : a)); return send({}); }
      if ((m = u.pathname.match(/^\/api\/agents\/([^/]+)\/(pause|resume)$/))) return send({});
      if ((m = u.pathname.match(/^\/api\/agents\/([^/]+)\/wakeup$/))) { rec.wakes.push({ agent: m[1], ...JSON.parse(body) }); return send({}); }
      if ((m = u.pathname.match(/^\/api\/decisions\/([^/]+)\/cancel$/))) { rec.cancels.push(m[1]); return send({}); }
      res.writeHead(404); res.end('{}');
    });
  });
  return { srv, rec, issues };
};
const run = (envx, args = []) => new Promise((resolve, reject) => {
  const p = spawn(process.execPath, [path.join(HERE, 'watch-fixture.mjs'), 'external-done', ...args], { env: { PATH: process.env.PATH, PAPERCLIP_API_KEY: 'k', GH_TOKEN_PR_REVIEW: '', EXTERNAL_DONE_COMPANIES: 'C1', EXTERNAL_DONE_SLACK_COMPANIES: 'C1', DESK_AGENT_TOKEN: 'dk', ...envx } });
  let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
  p.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}: ${out}`))));
});
const setup = async () => {
  const f = fake();
  await new Promise(r => f.srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${f.srv.address().port}`;
  const dir = mkdtempSync(path.join(tmpdir(), 'external-done-ds-'));
  const envx = { PAPERCLIP_API_URL: `${base}/api`, DESK_API_BASE: `${base}/desk`, HEARTBEAT_DIR: dir, EXTERNAL_DONE_STATE: path.join(dir, 'state.json'), EXTERNAL_DONE_CLOSED: path.join(dir, 'closed.json'), EXTERNAL_DONE_OWNERS: 'C1:持ち主' };
  return { f, dir, envx };
};

test('D4 external-done-watch.mjs (d): 返信済み・返信不要のチケットの課題を閉じ、送信の承認待ちを取り下げ、カードを取り消す。開発の課題・未返信は閉じない。desk は GET だけ', async () => {
  const { f, dir, envx } = await setup();
  try {
    const dry = await run(envx, ['--dry-run']);
    assert.match(dry, /dry close ALL-1（サポート窓口 で 12-21 12:04 に返信済み（TKT-AAA））/);
    assert.match(dry, /dry close EX-1（サポート窓口 の画面で「返信不要」に済み（TKT-DDD））/);
    assert.equal(f.rec.patches.length + f.rec.rejects.length + f.rec.wakes.length, 0);

    await run(envx);
    assert.deepEqual(f.rec.patches.map(p => [p.id, p.status]).sort(), [['e1', 'done'], ['s1', 'done']]);
    assert.equal(f.rec.patches.find(p => p.id === 's1').comment, 'サポート窓口 で 12-21 12:04 に返信済み（TKT-AAA）なので閉じました（サポート窓口 TKT-AAA）（整合の見張り）');
    assert.deepEqual(f.rec.rejects.map(r => r.id), ['ap-desk'], '片付いたチケットの送信の承認待ちを取り下げる（送るとお客さまに 2 通目）');
    assert.match(f.rec.rejects[0].decisionNote, /^外で片付いた: サポート窓口 の画面で「返信不要」に済み（TKT-DDD）/);
    assert.deepEqual(f.rec.cancels, ['card-s1']);
    assert.ok(f.rec.desk.every(x => x.startsWith('GET ')), 'desk へは GET だけ');
    assert.ok(f.rec.desk.every(x => x.endsWith('Bearer dk')), '鍵は DESK_AGENT_TOKEN');
    assert.ok(!f.rec.desk.some(x => x.includes('TKT-CCC')), '開発に回した課題のチケットは読まない');
    assert.ok(!f.rec.patches.some(p => ['s2', 's3'].includes(p.id)), '未返信・開発の課題は閉じない');
    const closed = JSON.parse(readFileSync(path.join(dir, 'closed.json'), 'utf8'));
    assert.deepEqual(closed.items.map(x => [x.identifier, x.how]).sort(), [['ALL-1', 'desk-replied'], ['EX-1', 'desk-dismissed']]);
    const hb = JSON.parse(readFileSync(path.join(dir, 'external-done-watch.json'), 'utf8'));
    assert.equal(hb.counts.deskClosed, 2); assert.equal(hb.counts.deskTickets, 3);
  } finally { f.srv.close(); }
});

test('S2 external-done-watch.mjs (e): Slack の返事待ちで 12 時間動きの無い課題の担当を issueId つきで起こす（止めた担当・触ったばかりは起こさない・2 回目の回は起こさない）', async () => {
  const { f, envx } = await setup();
  try {
    const out = await run(envx);
    assert.deepEqual(f.rec.wakes.map(w => [w.agent, w.payload.issueId, w.payload.recheck]), [['off', 'k1', 'slack']]);
    assert.match(f.rec.wakes[0].reason, /^EX-2 の相手の場所（Slack のスレッド・DM）を読み直す/);
    assert.match(out, /recheck EX-2（Slack の返事待ち・持ち主に聞いている・/);
    await run(envx);
    assert.equal(f.rec.wakes.length, 1, '12 時間以内は起こし直さない');
    // Slack の会社に入れない会社では起こさない
    const g = await setup();
    try { await run({ ...g.envx, EXTERNAL_DONE_SLACK_COMPANIES: '' }); assert.equal(g.f.rec.wakes.length, 0); } finally { g.f.srv.close(); }
  } finally { f.srv.close(); }
});

test('D5 external-done-watch.mjs (d): DESK_AGENT_TOKEN が無いと サポート窓口 を読まず、heartbeat に desk:no-token を書いて鳴らす', async () => {
  const { f, dir, envx } = await setup();
  try {
    const out = await run({ ...envx, DESK_AGENT_TOKEN: '' });
    assert.match(out, /窓口の設定 が無いので サポート窓口 のチケット 3 件を読まない/);
    assert.equal(f.rec.desk.length, 0);
    const h = JSON.parse(readFileSync(path.join(dir, 'external-done-watch.json'), 'utf8'));
    assert.match(h.lastError.code, /desk:no-token/);
    assert.equal(externalDoneWatchChecks(h, Date.parse(h.okAt))[0].ok, false);
  } finally { f.srv.close(); }
});
