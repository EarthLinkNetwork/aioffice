// 期限のある課題の見張りの判定の試験（範囲: docs/review/2026-11-28-deadline-task-guard-scope.md と改訂 1 -am1.md の「保証すること」）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../plugins/watch/src/deadline-watch-lib.mjs';

const M = 60000; const H = 60 * M;
const at = s => L.parseJst(s);
const NOW = at('2026-11-28 12:00');
const iss = (o = {}) => ({ id: 'i1', identifier: 'EX-1', title: '銀座校への返信', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(NOW).toISOString(), description: '期限: 2026-11-28 23:59\n本文', ...o });

test('1 行目だけを読む・2 行目より後の期限は読まない', () => {
  assert.equal(L.parseDeadline('期限: 2026-11-28 23:59\n本文'), at('2026-11-28 23:59'));
  assert.equal(L.parseDeadline('本文\n期限: 2026-11-28 10:00'), null, 'メールの要約に入った期限の行は読まない');
  assert.equal(L.parseDeadline('期限: 2026-11-28 23:59 まで'), null, 'ほかの文字が付いた行は読まない');
  assert.equal(L.parseDeadline(''), null);
});

test('繰り上がる日時は読まない・日本時間で読む', () => {
  assert.equal(L.parseJst('2026-11-28 24:00'), null);
  assert.equal(L.parseJst('2026-02-30 10:00'), null);
  assert.equal(L.parseJst('2026-11-28 09:00'), Date.UTC(2026, 10, 28, 0, 0), '日本時間 9:00 は UTC 0:00');
  assert.equal(L.jstText(at('2026-11-28 09:05')), '2026-11-28 09:05');
});

test('6 時間前で high・2 時間前で critical・下げない', () => {
  assert.equal(L.planDeadline({ issue: iss({ description: '期限: 2026-11-28 18:30' }), now: NOW }).priority, null, '6 時間半前は上げない');
  assert.equal(L.planDeadline({ issue: iss({ description: '期限: 2026-11-28 17:59' }), now: NOW }).priority, 'high');
  assert.equal(L.planDeadline({ issue: iss({ description: '期限: 2026-11-28 13:59' }), now: NOW }).priority, 'critical');
  assert.equal(L.planDeadline({ issue: iss({ description: '期限: 2026-11-28 17:59', priority: 'critical' }), now: NOW }).priority, null, '下げない');
  assert.equal(L.planDeadline({ issue: iss({ description: '期限: 2026-11-28 17:59', priority: 'high' }), now: NOW }).priority, null, '同じ値は書かない');
  assert.deepEqual(L.planDeadline({ issue: iss({ description: '本文\n期限: 2026-11-28 13:00' }), now: NOW }), { priority: null, wake: false, stage: null, cancel: [] }, '読めない期限は触らない');
});

test('止まった課題は課題つきで 2 回まで起こす（60 分空ける）', () => {
  const blocked = iss({ status: 'blocked', description: '期限: 2026-11-28 17:00' });
  assert.equal(L.planDeadline({ issue: blocked, now: NOW }).wake, true);
  assert.equal(L.planDeadline({ issue: blocked, st: { wakes: 1, wokeAt: NOW - 30 * M }, now: NOW }).wake, false, '60 分空ける');
  assert.equal(L.planDeadline({ issue: blocked, st: { wakes: 1, wokeAt: NOW - 61 * M }, now: NOW }).wake, true);
  assert.equal(L.planDeadline({ issue: blocked, st: { wakes: 2, wokeAt: NOW - 120 * M }, now: NOW }).wake, false, '2 回まで');
  const fresh = iss({ description: '期限: 2026-11-28 17:00', updatedAt: new Date(NOW - 30 * M).toISOString() });
  assert.equal(L.planDeadline({ issue: fresh, now: NOW }).wake, false, '30 分前に動いた todo は起こさない');
  assert.equal(L.planDeadline({ issue: { ...fresh, updatedAt: new Date(NOW - 61 * M).toISOString() }, now: NOW }).wake, true);
  assert.equal(L.planDeadline({ issue: iss({ status: 'blocked', description: '期限: 2026-11-29 12:00' }), now: NOW }).wake, false, '6 時間より前は起こさない');
});

test('子を待つ親と実行中の課題は起こさない・stuck-issues が起こした直後も起こさない', () => {
  const blocked = iss({ status: 'blocked', description: '期限: 2026-11-28 17:00' });
  assert.equal(L.planDeadline({ issue: blocked, now: NOW, waiting: new Set(['i1']) }).wake, false);
  assert.equal(L.planDeadline({ issue: { ...blocked, executionRunId: 'r1' }, now: NOW }).wake, false);
  assert.equal(L.planDeadline({ issue: blocked, now: NOW, stuckAt: NOW - 30 * M }).wake, false);
  assert.equal(L.planDeadline({ issue: blocked, now: NOW, stuckAt: NOW - 61 * M }).wake, true);
});

const ans = (choice, text) => ({ status: 'answered', result: { answers: [{ questionId: L.QUESTION_ID, optionIds: [choice], ...(text != null ? { otherText: text } : {}) }] } });
const card = id => ({ issueId: id, interactionId: `q-${id}` });

test('2 時間前でカード 1 枚・答えた後の回で同じ段を出さない', () => {
  const near = iss({ description: '期限: 2026-11-28 13:30' });
  assert.equal(L.planDeadline({ issue: near, now: NOW }).stage, 'risk');
  const shown = { cards: { risk: card('c1') }, done: { risk: true }, open: { risk: true } };
  assert.equal(L.planDeadline({ issue: near, st: shown, now: NOW }).stage, null, '開いている間は出さない');
  const r = L.applyAnswer({ st: shown, stage: 'risk', it: ans('wait'), issue: near, now: NOW });
  assert.equal(r.settled, true);
  assert.equal(L.planDeadline({ issue: near, st: r.st, now: NOW + 15 * M }).stage, null, '待つと答えた後の回でも出さない');
});

test('2 回起こしても動かない課題は 2 時間より前でもカードを出す', () => {
  const b = iss({ status: 'blocked', description: '期限: 2026-11-28 16:00', updatedAt: new Date(NOW - 200 * M).toISOString() });
  assert.equal(L.planDeadline({ issue: b, st: { wakes: 2, wokeAt: NOW - 70 * M }, now: NOW }).stage, 'risk');
  assert.equal(L.planDeadline({ issue: { ...b, updatedAt: new Date(NOW - 10 * M).toISOString() }, st: { wakes: 2, wokeAt: NOW - 70 * M }, now: NOW }).stage, null, '起こした後に動いた課題は出さない');
});

test('新しい段の前に開いているカードを取り消す（同時に開いているのは 1 枚）・過ぎた段は 1 回だけ', () => {
  const over = iss({ description: '期限: 2026-11-28 11:00' });
  const shown = { cards: { risk: card('c1') }, done: { risk: true }, open: { risk: true } };
  const p = L.planDeadline({ issue: over, st: shown, now: NOW });
  assert.equal(p.stage, 'overdue'); assert.deepEqual(p.cancel, ['risk']);
  const una = { cards: { unaccepted: card('c0') }, done: { unaccepted: true }, open: { unaccepted: true } };
  assert.deepEqual(L.planDeadline({ issue: iss({ description: '期限: 2026-11-28 13:30' }), st: una, now: NOW }).cancel, ['unaccepted'], '受けられていないのカードも risk の前に取り消す');
  const answered = { cards: { risk: card('c1') }, done: { risk: true }, open: {} };
  assert.deepEqual(L.planDeadline({ issue: over, st: answered, now: NOW }).cancel, [], '答え済みのカードは取り消さない');
  assert.equal(L.planDeadline({ issue: over, st: { ...shown, done: { risk: true, overdue: true } }, now: NOW }).stage, null, '過ぎた段は 1 回だけ');
});

test('期限を過ぎた課題は起こし直さない', () => {
  const over = iss({ status: 'blocked', description: '期限: 2026-11-28 11:00', updatedAt: new Date(NOW - 200 * M).toISOString() });
  assert.equal(L.planDeadline({ issue: over, now: NOW }).wake, false);
});

test('自分の書き込みの直後は動いたと見なさない', () => {
  const own = NOW - 90 * M;
  const b = iss({ status: 'blocked', description: '期限: 2026-11-28 16:00', updatedAt: new Date(own + 2000).toISOString() });
  const st = { ownWriteAt: own, seenMoveAt: NOW - 200 * M };
  assert.equal(L.movedAt(b, st), NOW - 200 * M);
  assert.equal(L.planDeadline({ issue: b, st, now: NOW }).wake, true, '優先度を書いただけの課題も止まっているとして起こす');
  assert.equal(L.movedAt({ ...b, updatedAt: new Date(own + 60000).toISOString() }, st), own + 60000, '10 秒より後は担当が動いた');
});

test('自分でやるで止まる', () => {
  const near = iss({ status: 'blocked', description: '期限: 2026-11-28 13:30' });
  const r = L.applyAnswer({ st: { cards: { risk: card('c1') }, done: { risk: true }, open: { risk: true } }, stage: 'risk', it: ans('self'), issue: near, now: NOW });
  assert.equal(r.st.stopped, true);
  assert.deepEqual(L.planDeadline({ issue: near, st: r.st, now: NOW + 3 * H }), { priority: null, wake: false, stage: null, cancel: [] });
  assert.equal(L.unacceptedCandidate({ issue: iss({ createdByUserId: 'u1', createdAt: new Date(NOW - 2 * H).toISOString() }), st: r.st, now: NOW }), false);
});

test('延ばすで 1 行目を書き換えて数え直す（受けられていないの段は残す）', () => {
  const near = iss({ description: '期限: 2026-11-28 13:30\n本文' });
  const st = { cards: { risk: card('c1'), unaccepted: card('c0') }, done: { risk: true, unaccepted: true }, open: { risk: true }, wakes: 2, wokeAt: NOW - H };
  const r = L.applyAnswer({ st, stage: 'risk', it: ans('extend', ' 2026-11-29 18:00 '), issue: near, now: NOW });
  assert.equal(r.description, '期限: 2026-11-29 18:00\n本文');
  assert.equal(r.st.wakes, 0); assert.equal(r.st.done.risk, undefined); assert.equal(r.st.done.unaccepted, true, '受けられていないの段は消さない');
  assert.match(r.comment, /2026-11-29 18:00/);
});

test('期限の無い本文に延ばすと先頭に 1 行足す（元の本文を消さない）', () => {
  assert.equal(L.setDeadlineLine('依頼の頭の文\n詳しく', at('2026-11-29 18:00')), '期限: 2026-11-29 18:00\n依頼の頭の文\n詳しく');
  assert.equal(L.setDeadlineLine('', at('2026-11-29 18:00')), '期限: 2026-11-29 18:00');
});

test('読めない延長は待つと同じ', () => {
  const near = iss({ description: '期限: 2026-11-28 13:30' });
  const st = { cards: { risk: card('c1') }, done: { risk: true }, open: { risk: true } };
  for (const v of ['明日', '2026-11-28 10:00', '', undefined]) {
    const r = L.applyAnswer({ st, stage: 'risk', it: ans('extend', v), issue: near, now: NOW });
    assert.equal(r.description, undefined, `${v} は書き換えない`); assert.equal(r.st.done.risk, true); assert.match(r.comment, /読めなかった/);
  }
});

test('問いが終わった・カードの課題を人が閉じたは待つと同じ・答えを待つ間は変えない', () => {
  const st = { cards: { risk: card('c1') }, done: { risk: true }, open: { risk: true } };
  for (const status of ['withdrawn', 'expired', 'cancelled']) {
    const r = L.applyAnswer({ st, stage: 'risk', it: { status }, issue: iss(), now: NOW });
    assert.equal(r.settled, true); assert.equal(r.st.open.risk, undefined); assert.equal(r.st.done.risk, true);
  }
  assert.equal(L.applyAnswer({ st, stage: 'risk', it: { status: 'pending' }, closed: true, issue: iss(), now: NOW }).settled, true, '人が閉じた');
  const w = L.applyAnswer({ st, stage: 'risk', it: { status: 'pending' }, issue: iss(), now: NOW });
  assert.equal(w.settled, false); assert.equal(w.st.open.risk, true, '答えを待つ間は変えない');
  assert.equal(L.applyAnswer({ st, stage: 'risk', it: null, issue: iss(), now: NOW }).settled, false, '問いが一覧に見つからない時も終わったとは読まない');
});

test('受けられていない課題はカード 1 枚（秘書か人が作った・別の担当・60 分〜7 日・担当のコメントが無い・開いているカードが無い）', () => {
  const sec = new Set(['sec']);
  const base = iss({ description: '依頼', createdByAgentId: 'sec', createdAt: new Date(NOW - 61 * M).toISOString() });
  assert.equal(L.unacceptedCandidate({ issue: base, now: NOW, secretaryIds: sec }), true);
  assert.equal(L.unacceptedCandidate({ issue: { ...base, createdByAgentId: 'other' }, now: NOW, secretaryIds: sec }), false, '秘書でない担当が作った物は見ない');
  assert.equal(L.unacceptedCandidate({ issue: { ...base, createdByAgentId: null, createdByUserId: 'u1' }, now: NOW, secretaryIds: sec }), true, '人が作った物は見る');
  assert.equal(L.unacceptedCandidate({ issue: { ...base, createdAt: new Date(NOW - 30 * M).toISOString() }, now: NOW, secretaryIds: sec }), false, '60 分たっていない');
  assert.equal(L.unacceptedCandidate({ issue: { ...base, createdAt: new Date(NOW - 8 * 24 * H).toISOString() }, now: NOW, secretaryIds: sec }), false, '7 日より古い物は見ない');
  assert.equal(L.unacceptedCandidate({ issue: { ...base, status: 'blocked' }, now: NOW, secretaryIds: sec }), false, 'blocked（承認待ちを含む）は見ない');
  assert.equal(L.unacceptedCandidate({ issue: base, st: { done: { unaccepted: true } }, now: NOW, secretaryIds: sec }), false, '1 枚だけ');
  assert.equal(L.unacceptedCandidate({ issue: base, st: { cards: { risk: card('c1') }, open: { risk: true } }, now: NOW, secretaryIds: sec }), false, '開いているカードがあれば出さない');
  assert.equal(L.assigneeCommented(base, [{ authorAgentId: 'sec' }]), false, '秘書のコメントは担当のコメントではない');
  assert.equal(L.assigneeCommented(base, [{ authorAgentId: 'a1' }]), true);
  assert.equal(L.LIMITS.maxCardsPerRun, 5, '1 回の回で 5 枚まで');
});

// 延ばすの候補（extend-YYYYMMDDHHMM）を除いた選択肢の id（候補は 2026-12-22 から・試験は下の「期限を延ばすは日付を手で打たせず」）
const baseIds = os => os.map(o => o.id).filter(id => !id.startsWith(L.EXTEND_PREFIX));
test('カードは担当のいない課題と問い 1 つ: 選択肢 3 つ（と延ばすの候補）・延ばす期限は自由記入もできる・元の課題への link', () => {
  const c = L.cardFor({ stage: 'risk', issue: iss({ description: '期限: 2026-11-28 13:30' }), now: NOW, lastComment: 'Gmail が断った' });
  assert.equal(c.issue.assigneeAgentId, null); assert.equal(c.issue.status, 'todo'); assert.equal(c.issue.parentId, undefined, '元の課題の子にしない');
  assert.equal(c.issue.idempotencyKey, 'deadline-card:i1:risk:1');
  assert.match(c.issue.title, /^期限まで1 時間30 分: /); assert.match(c.issue.description, /Gmail が断った/); assert.match(c.issue.description, /EX\/issues\/EX-1/);
  assert.equal(c.interaction.kind, 'ask_user_questions'); assert.equal(c.interaction.continuationPolicy, 'none');
  const q = c.interaction.payload.questions[0];
  assert.deepEqual(baseIds(q.options), ['wait', 'self', 'extend']);
  assert.deepEqual(q.options.filter(o => o.freeText).map(o => o.id), ['extend']);
  assert.match(L.cardFor({ stage: 'overdue', issue: iss(), now: NOW }).issue.title, /^期限を過ぎた: /);
  assert.match(L.cardFor({ stage: 'unaccepted', issue: iss({ description: '依頼' }), now: NOW }).issue.description, /期限: 書かれていない/);
  assert.equal(L.cardFor({ stage: 'risk', issue: iss(), now: NOW, n: 2 }).issue.idempotencyKey, 'deadline-card:i1:risk:2', '延ばした後の回は別の key');
});

test('問いが mobile の plugin のカードの形になる（自由記入の欄が 1 つ）', async () => {
  const { interactionToCard } = await import('../plugins/mobile/src/cards.mjs');
  for (const stage of ['risk', 'overdue', 'unaccepted']) {
    const c = L.cardFor({ stage, issue: iss({ description: '期限: 2026-11-28 13:30' }), now: NOW });
    const k = interactionToCard({ id: 'q1', status: 'pending', ...c.interaction });
    assert.ok(k, `${stage} はカードになる`);
    assert.deepEqual(baseIds(k.options), ['wait', 'self', 'extend']);
    assert.equal(k.inputs.length, 1); assert.equal(k.question.free, 'extend');
  }
});

// 指示書の文（範囲の 2・5）
import { readFileSync } from 'node:fs';
const kit = name => readFileSync(new URL('../plugins/watch/' + (name.includes('support') ? 'support.md' : 'instructions.md'), import.meta.url), 'utf8');
test('watch-desk に受付の例外と手順 D がある', () => {
  const s = kit('kit/agents/watch-desk.md');
  assert.match(s, /秘書の担当か\{\{OWNER\}\}（人）が作り、自分に割り当てた課題は、題の頭にかかわらず/);
  assert.match(s, /## 手順 B: 自分が作った課題（`createdByAgentId` が自分で/);
  assert.match(s, /## 手順 D: 頼まれた課題/);
});
test('秘書は部へ回す課題の題を担当の名前で始め、期限を 1 行目に書く', () => {
  const s = kit('kit/agents/secretary.md');
  assert.match(s, /「<担当の名前>: 」で始め/);
  assert.match(s, /1 行目は、話の課題か元のメールに期限がある時だけ `期限: YYYY-MM-DD HH:MM`/);
  assert.match(s, /期限を言った・変えた時は、開いている子の課題の本文の 1 行目を/);
});
test('メール担当・事務担当・全社の受付に期限の行の節がある', () => {
  for (const p of ['kit/agents/mail.md', 'kit/agents/office.md', 'kit/company/support.md']) {
    const s = kit(p);
    assert.match(s, /## 期限の行/, p); assert.match(s, /本文の \*\*1 行目\*\* に/, p);
  }
  assert.doesNotMatch(kit('kit/company/support.md'), /\{\{OWNER\}\}/, '全社の指示書は置き換え字を使わない');
});

// 本体（期限の見張り）を偽の Paperclip に当てる（改訂 1 の 2・3）
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync as rf } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
test('カードの課題を作れなくても、起こした回数は残り、次の課題へ進む（offset で全部読む）', async () => {
  const now = Date.now();
  const A = { id: 'A', identifier: 'EX-A', title: 'A', status: 'blocked', priority: 'critical', assigneeAgentId: 'a1', updatedAt: new Date(now - 120 * M).toISOString(), createdAt: new Date(now - 300 * M).toISOString(), description: `期限: ${L.jstText(now + 90 * M)}` };
  const B = { id: 'B', identifier: 'EX-B', title: 'B', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 10 * M).toISOString(), description: `期限: ${L.jstText(now + 5 * H)}` };
  const filler = Array.from({ length: 500 }, (_, k) => ({ id: `f${k}`, identifier: `EX-F${k}`, title: 'f', status: 'todo', priority: 'medium', updatedAt: new Date(now).toISOString(), createdAt: new Date(now).toISOString(), description: '' }));
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', d => { body += d; }); req.on('end', () => {
      const u = new URL(req.url, 'http://x'); calls.push(`${req.method} ${u.pathname}${u.search}`);
      const send = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (req.method === 'GET' && u.pathname.endsWith('/issues')) {
        const st = u.searchParams.get('status'); const off = Number(u.searchParams.get('offset') || 0);
        const all = st === 'todo' ? [...filler, B] : st === 'blocked' ? [A] : [];
        return send(200, all.slice(off, off + Number(u.searchParams.get('limit'))));
      }
      if (u.pathname.endsWith('/agents')) return send(200, []);
      // 担当に確かめを頼んだ後に、担当が持ち主の操作が要ると書いた（2026-12-22 から、問いを出すのはこの時だけ）
      if (u.pathname.endsWith('/comments')) return send(200, u.pathname === '/api/issues/A/comments' ? [{ authorAgentId: 'a1', body: '持ち主がやること: 管理画面で承認', createdAt: new Date(now - 10 * M).toISOString() }] : []);
      if (req.method === 'POST' && u.pathname.endsWith('/wakeup')) return send(200, { id: 'run1' });
      if (req.method === 'PATCH') return send(200, {});
      if (req.method === 'POST' && /\/companies\/[^/]+\/issues$/.test(u.pathname)) return send(500, { error: 'boom' });
      return send(404, {});
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  wf(path.join(dir, 's.json'), JSON.stringify({ issues: { A: { companyId: 'c1', identifier: 'EX-A', verify: { risk: now - 61 * M } } } }));
  const env = { PATH: process.env.PATH, PAPERCLIP_API_URL: `http://127.0.0.1:${srv.address().port}/api`, PAPERCLIP_API_KEY: 'test', DEADLINE_COMPANIES: 'c1', DEADLINE_STATE: path.join(dir, 's.json'), STUCK_STATE: path.join(dir, 'stuck.json'), DEADLINE_HEARTBEAT: path.join(dir, 'hb.json') };
  const code = await new Promise(r => { const p = spawn(process.execPath, [new URL('./watch-fixture.mjs', import.meta.url).pathname, 'deadline'], { env, stdio: 'ignore' }); p.on('exit', r); });
  srv.close();
  assert.equal(code, 0, '1 つの課題の失敗で回は止まらない');
  const st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8'));
  assert.equal(st.issues.A.wakes, 1, 'カードの失敗の後も起こした回数が残る');
  assert.ok(calls.includes('PATCH /api/issues/B'), '後に並ぶ課題の優先度も上げる');
  assert.ok(calls.some(c => c.includes('status=todo') && c.includes('offset=500')), '500 を超える状態は offset で続きを読む');
  assert.equal(JSON.parse(rf(path.join(dir, 'hb.json'), 'utf8')).lastError.code, 'partial:1');
});

// 偽の Paperclip で本体を回す小さな道具（レビューの P3-b・c）
import { writeFileSync as wf } from 'node:fs';
// opts.args: 本体に渡す引数・opts.bodies: 書き込みの中身を [『METHOD path』, 中身] で集める配列・opts.out: 標準出力を集める配列
async function runWatch(routes, dir, times = 1, opts = {}) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', d => { body += d; }); req.on('end', () => {
      const u = new URL(req.url, 'http://x'); calls.push(`${req.method} ${u.pathname}`);
      if (opts.bodies && body) opts.bodies.push([`${req.method} ${u.pathname}`, JSON.parse(body)]);
      const [code, v] = routes(req.method, u) ?? [404, {}];
      res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const env = { PATH: process.env.PATH, PAPERCLIP_API_URL: `http://127.0.0.1:${srv.address().port}/api`, PAPERCLIP_API_KEY: 'test', DEADLINE_COMPANIES: 'c1', DEADLINE_STATE: path.join(dir, 's.json'), STUCK_STATE: path.join(dir, 'stuck.json'), DEADLINE_HEARTBEAT: path.join(dir, 'hb.json') };
  for (let k = 0; k < times; k++) await new Promise(r => {
    const p = spawn(process.execPath, [new URL('./watch-fixture.mjs', import.meta.url).pathname, 'deadline', ...(opts.args || [])], { env, stdio: ['ignore', opts.out ? 'pipe' : 'ignore', 'ignore'] });
    if (opts.out) p.stdout.on('data', d => opts.out.push(String(d)));
    p.on('close', r);
  });
  srv.close();
  return calls;
}
test('人が先にカードの課題を閉じていれば、元の課題が閉じた時に取り下げず state を消す', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  wf(path.join(dir, 's.json'), JSON.stringify({ issues: { X: { companyId: 'c1', identifier: 'EX-X', cards: { risk: { issueId: 'K', interactionId: 'q' } }, open: { risk: true }, done: { risk: true } } } }));
  const calls = await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, []];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname === '/api/issues/K/interactions') return [200, [{ id: 'q', status: 'pending' }]];
    if (m === 'GET' && u.pathname === '/api/issues/K') return [200, { id: 'K', status: 'done' }];
    if (m === 'PATCH') return [422, { error: 'closed' }];
    return null;
  }, dir);
  assert.ok(!calls.includes('PATCH /api/issues/K'), '閉じたカードの課題に PATCH しない');
  assert.equal(JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.X, undefined, 'state から消す');
});
test('課題ごとの失敗が 3 回続いたら okAt を進めない', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const A = { id: 'A', identifier: 'EX-A', title: 'A', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now).toISOString(), description: `期限: ${L.jstText(now + 5 * H)}` };
  await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? [A] : []];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'PATCH') return [500, { error: 'boom' }];
    return null;
  }, dir, 3);
  const hb = JSON.parse(rf(path.join(dir, 'hb.json'), 'utf8'));
  assert.notEqual(hb.okAt, hb.lastRunAt, '3 回目は okAt を進めない'); assert.equal(hb.lastError.code, 'partial:1');
});
test('カードの課題が消された（404）時は閉じたと見なして片付ける', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  wf(path.join(dir, 's.json'), JSON.stringify({ issues: { X: { companyId: 'c1', identifier: 'EX-X', cards: { risk: { issueId: 'K', interactionId: 'q' } }, open: { risk: true }, done: { risk: true } } } }));
  await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, []];
    if (u.pathname.endsWith('/agents')) return [200, []];
    return null; // K は 404
  }, dir);
  assert.equal(JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.X, undefined);
  assert.equal(JSON.parse(rf(path.join(dir, 'hb.json'), 'utf8')).lastError, null, '失敗に数えない');
});
test('失敗が 2 回までは okAt を進め、成功の回で数え直す', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const A = { id: 'A', identifier: 'EX-A', title: 'A', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now).toISOString(), description: `期限: ${L.jstText(now + 5 * H)}` };
  let fail = true;
  const routes = (m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? [A] : []];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'PATCH') return fail ? [500, {}] : [200, {}];
    return null;
  };
  await runWatch(routes, dir, 2);
  let hb = JSON.parse(rf(path.join(dir, 'hb.json'), 'utf8'));
  assert.equal(hb.okAt, hb.lastRunAt, '2 回目までは okAt を進める');
  fail = false; await runWatch(routes, dir, 1);
  assert.equal(JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).partialStreak, 0, '成功の回で 0 に戻す');
});
test('問いが答えられずに終わった時の文は、状態の名前だけで理由を推し量らない', () => {
  const r = L.applyAnswer({ st: { open: { risk: true } }, stage: 'risk', it: { status: 'expired' }, issue: iss(), now: NOW });
  assert.match(r.said, /（expired）/); assert.doesNotMatch(r.said, /自分でやる時/); assert.match(r.said, /起こし直しの回数と、前の期限で出した段の知らせは数え直しません/);
});
test('元の課題が開いていてカードの課題が消えた（404）時は、待つと同じに扱い PATCH を送らない', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const X = { id: 'X', identifier: 'EX-X', title: 'X', status: 'todo', priority: 'critical', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * M).toISOString(), description: `期限: ${L.jstText(now + 90 * M)}` };
  wf(path.join(dir, 's.json'), JSON.stringify({ issues: { X: { companyId: 'c1', identifier: 'EX-X', cards: { risk: { issueId: 'K', interactionId: 'q' } }, open: { risk: true }, done: { risk: true } } } }));
  const calls = await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? [X] : []];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    return null; // K は 404
  }, dir);
  const st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.X;
  assert.equal(st.open.risk, undefined); assert.equal(st.done.risk, true);
  assert.ok(!calls.some(c => c.startsWith('PATCH /api/issues/K')), '消えたカードの課題に PATCH しない');
});

// ---- 1 行目に期限の行が無い課題の推定（台帳 deadline-line-infer-v1） ----
const CREATED = new Date(at('2026-11-28 10:00')).toISOString();
const inf = (description, title = '依頼', created = CREATED) => L.inferDeadline({ title, description, createdAt: created });
const due = (description, title, created) => { const r = inf(description, title, created); return r ? L.jstText(r.due) : null; };

test('推定: 今日中・本日中・明日中・明後日まで は作成日を基準にその日の 23:59', () => {
  assert.equal(due('銀座校に今日中に返信する'), '2026-11-28 23:59');
  assert.equal(due('本日中にお願いします'), '2026-11-28 23:59');
  assert.equal(due('', '今日まで: 見積の返事'), '2026-11-28 23:59', '題からも読む');
  assert.equal(due('明日中に送る'), '2026-11-29 23:59');
  assert.equal(due('明日までに確認'), '2026-11-29 23:59');
  assert.equal(due('明後日までに'), '2026-11-30 23:59');
  assert.equal(due('今日中に', '依頼', new Date(at('2026-11-30 23:00')).toISOString()), '2026-11-30 23:59', '月末');
  assert.equal(due('明日中に', '依頼', new Date(at('2026-11-30 23:00')).toISOString()), '2026-12-01 23:59', '月をまたぐ');
  assert.equal(inf('今日中に').word, '今日中');
});

test('推定: 日付と時刻（11/30・11月30日・30日 17時・17時まで・全角）', () => {
  assert.equal(due('11/30までに提出'), '2026-11-30 23:59');
  assert.equal(due('11月30日まで'), '2026-11-30 23:59');
  assert.equal(due('30日 17時までに送ってください'), '2026-11-30 17:00');
  assert.equal(due('11月30日の17時30分まで'), '2026-11-30 17:30');
  assert.equal(due('17時までに返信'), '2026-11-28 17:00', '時刻だけは作成日');
  assert.equal(due('17:00まで'), '2026-11-28 17:00');
  assert.equal(due('午後5時までに'), '2026-11-28 17:00');
  assert.equal(due('１７時までに'), '2026-11-28 17:00', '全角の数字');
  assert.equal(due('明日の15時までに'), '2026-11-29 15:00', '明日の時刻');
  assert.equal(due('締切: 12/3'), '2026-12-03 23:59', '前に締切');
  assert.equal(due('期限は2026年12月5日'), '2026-12-05 23:59', '年つき');
  assert.equal(due('5日まで'), '2026-12-05 23:59', '作成日より前の日だけなら翌月');
  assert.equal(due('1/5まで', '依頼', new Date(at('2026-12-20 10:00')).toISOString()), '2027-01-05 23:59', '年をまたぐ');
});

test('推定: 至急・急ぎは作成から 4 時間・いくつもあれば早い方', () => {
  assert.equal(due('至急お願いします'), '2026-11-28 14:00');
  assert.equal(due('', '【急ぎ】請求書の確認'), '2026-11-28 14:00');
  assert.equal(due('ASAP で'), '2026-11-28 14:00');
  assert.equal(L.LIMITS.urgentMin, 240);
  assert.equal(due('至急・今日中に'), '2026-11-28 14:00', '早い方');
  assert.equal(due('今日中、遅くとも 12時までに'), '2026-11-28 12:00');
});

test('推定しない: 期限の言葉の無い日付・引用・署名の下・過去の日時・否定', () => {
  assert.equal(inf('11/30 の打ち合わせの資料を作る'), null, '予定の日付は期限と読まない');
  assert.equal(inf('15時から会議'), null);
  assert.equal(inf('本文\n> 今日中にご返信ください\n> 11/30まで'), null, '引用の行');
  assert.equal(inf('本文\n＞至急'), null, '全角の引用');
  assert.equal(inf('よろしくお願いします\n--\n山田（至急の連絡は 17時まで 03-xxxx）'), null, '署名の下');
  assert.equal(inf('よろしく\n━━━━━━━━\n営業時間 9時〜18時まで'), null, '線の下は署名');
  assert.equal(inf('11/20までに頂いた件の続き'), null, '作成より前の日付');
  assert.equal(inf('9時までに届いた分'), null, '作成より前の時刻');
  assert.equal(inf('急ぎません'), null);
  assert.equal(inf('お急ぎでなければ来週で'), null);
  assert.equal(inf('今日中でなくて大丈夫'), null);
  assert.deepEqual(inf('17時まで'), inf('17時まで'), '同じ入力は同じ結果');
  assert.equal(L.inferDeadline({ title: '今日中', description: '' }), null, '作成日の無い課題は推定しない');
});

test('推定を見張りに乗せる対象: 1 行目に期限の行がある・担当がいない・閉じた・今日の秘書・24 時間より前に過ぎた は乗せない', () => {
  const base = { id: 'i9', identifier: 'EX-9', title: '返信', status: 'todo', assigneeAgentId: 'a1', createdAt: CREATED, description: '今日中に返信' };
  const now = at('2026-11-28 12:00');
  assert.equal(L.jstText(L.inferDue({ issue: base, now }).due), '2026-11-28 23:59');
  assert.equal(L.inferDue({ issue: base, now }).fresh, true);
  assert.equal(L.inferDue({ issue: { ...base, description: '期限: 2026-11-30 10:00\n今日中に返信' }, now }), null, '1 行目の期限の行が先');
  assert.equal(L.inferDue({ issue: { ...base, assigneeAgentId: null }, now }), null, '担当のいない課題（人のカード）');
  assert.equal(L.inferDue({ issue: { ...base, status: 'done' }, now }), null);
  assert.equal(L.inferDue({ issue: { ...base, status: 'cancelled' }, now }), null);
  assert.equal(L.inferDue({ issue: { ...base, title: '今日の秘書 2026-11-28' }, now }), null);
  assert.equal(L.inferDue({ issue: base, now: at('2026-11-30 00:00') }), null, '24 時間より前に過ぎた期限は初めての推定で乗せない');
  assert.equal(L.inferDue({ issue: base, now: at('2026-11-29 12:00') }).due, at('2026-11-28 23:59'), '24 時間以内なら乗せる');
  const kept = L.inferDue({ issue: { ...base, description: '今日中に返信\n2 行目を足した' }, st: { inferred: { due: at('2026-11-28 23:59'), word: '今日中', firstLine: '今日中に返信' } }, now: at('2026-12-01 00:00') });
  assert.equal(kept.due, at('2026-11-28 23:59'), '見張りの途中の課題は、1 行目が同じなら前に推定した期限を使い続ける'); assert.equal(kept.fresh, false);
  assert.equal(L.inferDue({ issue: { ...base, description: '書き換えた本文' }, st: { inferred: { due: at('2026-11-28 23:59'), word: '今日中', firstLine: '今日中に返信' } }, now: at('2026-12-01 00:00') }), null, '1 行目が書き換えられ、期限の言葉が無くなったら推定を外す');
});

test('推定の期限は 1 行目の期限の行と同じ見張り（優先度・起こし直し・2 時間前のカード）に乗る', () => {
  const now = at('2026-11-28 12:00');
  const issue = iss({ description: '今日中に返信', createdAt: CREATED });
  const d = L.inferDue({ issue, now }).due;
  assert.equal(L.planDeadline({ issue, now }).priority, null, 'due を渡さなければ今までどおり 1 行目だけ');
  assert.equal(L.planDeadline({ issue, now: at('2026-11-28 18:00'), due: d }).priority, 'high');
  const near = L.planDeadline({ issue: { ...issue, status: 'blocked' }, now: at('2026-11-28 22:30'), due: d });
  assert.equal(near.priority, 'critical'); assert.equal(near.wake, true); assert.equal(near.stage, 'risk');
  assert.equal(L.planDeadline({ issue, now: at('2026-11-29 00:30'), due: d }).stage, 'overdue');
  assert.equal(L.planDeadline({ issue: iss({ description: '期限: 2026-11-30 10:00' }), now: at('2026-11-28 22:30'), due: d }).priority, null, '1 行目の期限の行があれば推定は使わない');
  const c = L.cardFor({ stage: 'risk', issue, now: at('2026-11-28 22:30'), inferred: { due: d, word: '今日中' } });
  assert.match(c.issue.description, /期限 2026-11-28 23:59（推定）まで/);
  assert.match(c.issue.description, /期限は推定: 本文の 1 行目に期限の行が無く、題と本文の「今日中」から/);
  assert.match(c.issue.title, /^期限まで1 時間29 分: /);
});

test('知らせは本文の終わりの節（1 行目を変えない・節があれば足さない・節の中は推定に使わない）', () => {
  const inferred = { due: at('2026-11-28 23:59'), word: '今日中' };
  const t = L.inferNote({ inferred });
  assert.match(t, /「今日中」/); assert.match(t, /2026-11-28 23:59（推定）/); assert.match(t, /`期限: YYYY-MM-DD HH:MM`/);
  const d = L.withInferNote('今日中に返信\n材料', inferred);
  assert.equal(d.split('\n')[0], '今日中に返信', '1 行目は変えない');
  assert.ok(d.startsWith('今日中に返信\n材料\n\n' + L.NOTE_BEGIN)); assert.ok(d.endsWith(L.NOTE_END));
  assert.equal(L.parseDeadline(d), null);
  assert.equal(L.withInferNote(d, inferred), null, '節がもうあれば足さない（state が消えても 2 回目を足さない）');
  assert.equal(L.withInferNote('', inferred), t);
  // 節の中の言葉（「期限」「至急」など）は推定に使わない
  const note = L.withInferNote('資料を作る', { due: at('2026-11-28 14:00'), word: '至急' });
  assert.equal(L.inferDeadline({ title: '資料', description: note, createdAt: CREATED }), null);
});

test('推定: 日付の後ろの曜日の括弧・区切りの後の空白なし', () => {
  assert.equal(due('12月3日（水）17時までに'), '2026-12-03 17:00');
  assert.equal(due('12/3(水) 17:00まで'), '2026-12-03 17:00');
  assert.equal(due('12/3（水曜日）まで'), '2026-12-03 23:59');
  assert.equal(due('期限：12月3日'), '2026-12-03 23:59');
  assert.equal(due('締切:12/3'), '2026-12-03 23:59');
  assert.equal(due('〆切：12/3（水）17時'), '2026-12-03 17:00');
  assert.equal(due('12:30まで'), '2026-11-28 12:30', '時刻の中の「30」を日付と読まない');
});

test('推定: 曜日・今週中・月末まで・EOD', () => {
  // CREATED は 2026-11-28（土）
  const WED = new Date(at('2026-11-25 10:00')).toISOString();
  assert.equal(due('金曜の17時まで', '依頼', WED), '2026-11-27 17:00', '時刻の前の曜日');
  assert.equal(inf('金曜の17時まで', '依頼', WED).word, '金曜の17時まで');
  assert.equal(due('金曜日中に', '依頼', WED), '2026-11-27 23:59');
  assert.equal(due('水曜まで', '依頼', WED), '2026-11-25 23:59', '作成日がその曜日なら当日');
  assert.equal(due('来週の月曜日まで', '依頼', WED), '2026-11-30 23:59');
  assert.equal(due('来週水曜まで', '依頼', WED), '2026-12-02 23:59');
  assert.equal(due('金曜まで'), '2026-12-04 23:59', '土曜に書いた「金曜」は次の金曜');
  assert.equal(due('今週中に', '依頼', WED), '2026-11-27 23:59', '今週中は金曜');
  assert.equal(due('今週末までに', '依頼', WED), '2026-11-27 23:59');
  assert.equal(due('今週中に'), '2026-11-29 23:59', '土曜に作ったらその週の日曜');
  assert.equal(due('月末までに'), '2026-11-30 23:59');
  assert.equal(due('今月中に', '依頼', new Date(at('2027-02-10 10:00')).toISOString()), '2027-02-28 23:59');
  assert.equal(due('EODでお願いします'), '2026-11-28 23:59');
  assert.equal(due('', 'Please reply by eod'), '2026-11-28 23:59');
  assert.equal(inf('金曜の会議の資料', '依頼', WED), null, '期限の言葉の無い曜日は読まない');
  // 中旬は読まない（11〜20 日の幅で、期限の日を 1 つに決められない・lib の注を参照）
  assert.equal(inf('今月中旬に打ち合わせ'), null, '今月中旬を今月中と読まない');
  assert.equal(inf('今月中旬までにお願いします'), null);
  assert.equal(inf('今週中旬までに', '依頼', WED), null, '今週中旬を今週中と読まない');
  assert.equal(inf('12月3日中旬'), null);
  assert.equal(due('今月中にお願いします'), '2026-11-30 23:59', '今月中は読む');
  assert.equal(due('今週中に旬の野菜を', '依頼', WED), '2026-11-27 23:59', '「中」の後ろが旬で始まる別の言葉でも、今週中の後ろが「に」なら読む');
  assert.equal(inf('COBOL の資料・GEODE の件'), null, '単語の中の COB・EOD を読まない');
});

test('推定しない: メールの決まり文句・否定・条件・過去の意味の「今日まで」', () => {
  assert.equal(inf('お急ぎの場合はお電話ください'), null);
  assert.equal(inf('お急ぎのところ恐縮ですが'), null);
  assert.equal(inf('急ぎの用件ではありません'), null);
  assert.equal(inf('急ぎではありませんが、ご確認ください'), null);
  assert.equal(inf('急ぎの際はご連絡ください'), null);
  assert.equal(inf('至急ではございません'), null);
  assert.equal(inf('今日中の対応は不要です'), null);
  assert.equal(inf('急ぎの返信は不要です'), null, '急ぎの言葉の後ろの「不要」は否定');
  assert.equal(inf('至急の対応はいりません'), null);
  assert.equal(inf('急ぎは不要です'), null);
  assert.equal(inf('至急のご返信も要りません'), null);
  assert.equal(inf('本日中じゃなくて大丈夫'), null);
  assert.equal(inf('今日までありがとうございました'), null);
  assert.equal(inf('本日まで大変お世話になりました'), null);
  assert.equal(inf('今日まで続けてきた取り組み'), null);
  assert.equal(due('至急お願いします'), '2026-11-28 14:00', '急ぎの依頼は読む');
  assert.equal(due('至急の対応をいただけないでしょうか'), '2026-11-28 14:00', '依頼の「ない」は否定と読まない');
  assert.equal(due('今日までにお願いします'), '2026-11-28 23:59');
  assert.equal(due('受付は本日までです'), '2026-11-28 23:59');
});

test('本体: 推定の課題を見張りに乗せ、推定の印を state に残し、知らせは本文の節で 1 回だけ・コメントを書かない・自分の書き込みとして扱う', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  // 作って 30 分・「至急」（作成から 4 時間 = 残り 3 時間半で high）・作り手は秘書
  const A = { id: 'A', identifier: 'EX-A', title: '請求書の確認', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', createdByAgentId: 'sec', updatedAt: new Date(now - 30 * M).toISOString(), createdAt: new Date(now - 30 * M).toISOString(), description: '至急お願いします' };
  // 期限の言葉の無い課題は乗らない
  const B = { id: 'B', identifier: 'EX-B', title: '資料', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 10 * M).toISOString(), description: '11/30 の打ち合わせの資料' };
  const bodies = [];
  const calls = await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? [A, B] : []];
    if (m === 'GET' && u.pathname === '/api/issues/A') return [200, A];
    if (u.pathname.endsWith('/agents')) return [200, [{ id: 'sec', name: '秘書' }, { id: 'a1', name: 'Mail' }]];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    if (m === 'PATCH') return [200, {}];
    return null;
  }, dir, 2, { bodies });
  const st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues;
  assert.ok(bodies.some(([k, b]) => k === 'PATCH /api/issues/A' && b.priority === 'high'), '推定の課題の優先度を上げる');
  assert.equal(st.A.inferred.word, '至急'); assert.equal(st.A.inferred.due, Date.parse(A.createdAt) + 240 * M, '推定の印と期限');
  assert.equal(st.A.inferNoticed, true);
  const notes = bodies.filter(([k, b]) => k === 'PATCH /api/issues/A' && b.description != null);
  assert.equal(notes.length, 1, '2 回回しても知らせは 1 回');
  assert.ok(notes[0][1].description.startsWith('至急お願いします\n\n' + L.NOTE_BEGIN), '本文の終わりに節を足す（元の本文はそのまま）');
  assert.ok(!calls.some(c => c.startsWith('POST /api/issues/A/comments')), 'コメントを書かない（本体が担当を起こして AI の回が増えるため）');
  assert.ok(!calls.some(c => c.includes('/wakeup')), '知らせのために担当を起こさない');
  assert.ok(st.A.ownWriteAt > 0, '知らせの書き込みを自分の書き込みとして記録');
  assert.equal(st.B, undefined, '期限の言葉の無い課題は乗らない');
  assert.ok(!calls.includes('PATCH /api/issues/B'));
});

test('本体: 1 行目に期限の行が書かれたら推定を外し、知らせは書き直さない', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const A = { id: 'A', identifier: 'EX-A', title: '請求書', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * M).toISOString(), description: `期限: ${L.jstText(now + 20 * H)}\n至急お願いします` };
  wf(path.join(dir, 's.json'), JSON.stringify({ issues: { A: { companyId: 'c1', identifier: 'EX-A', inferred: { due: now + 3 * H, word: '至急' }, inferNoticed: true } } }));
  const calls = await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? [A] : []];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    if (m === 'PATCH') return [200, {}];
    return null;
  }, dir);
  const st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.A;
  assert.equal(st.inferred, undefined, '推定を外す'); assert.equal(st.inferNoticed, true);
  assert.ok(!calls.includes('POST /api/issues/A/comments'), '知らせを書かない');
  assert.ok(!calls.includes('PATCH /api/issues/A'), '20 時間先の期限の行なので優先度は上げない');
});

test('本体: 担当の回が動いている間は知らせの節を書かず、次の回に書く', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const A = { id: 'A', identifier: 'EX-A', title: '請求書', status: 'in_progress', priority: 'high', assigneeAgentId: 'a1', executionRunId: 'run1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * M).toISOString(), description: '明日中にお願いします' };
  const route = issue => (m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'in_progress' ? [issue] : []];
    if (m === 'GET' && u.pathname === `/api/issues/${issue.id}`) return [200, issue];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    if (m === 'PATCH') return [200, {}];
    return null;
  };
  const calls = await runWatch(route(A), dir);
  let st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.A;
  assert.ok(!calls.includes('PATCH /api/issues/A'), '回の最中は本文を書かない');
  assert.equal(st.inferNoticed, undefined); assert.equal(st.inferred.word, '明日中');
  const bodies = [];
  await runWatch(route({ ...A, executionRunId: null }), dir, 1, { bodies });
  st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.A;
  assert.equal(bodies.filter(([k, b]) => k === 'PATCH /api/issues/A' && b.description).length, 1, '回が終わったら書く');
  assert.equal(st.inferNoticed, true);
});

test('本体: 新しく推定して乗せるのは 1 回に maxInferPerRun 件まで・残りは次の回', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const N = L.LIMITS.maxInferPerRun + 3;
  const issues = Array.from({ length: N }, (_, k) => ({ id: `I${k}`, identifier: `EX-${k}`, title: '依頼', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 10 * M).toISOString(), description: '明後日までにお願いします' }));
  const route = (m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? issues : []];
    if (m === 'GET' && u.pathname.startsWith('/api/issues/')) return [200, issues.find(i => u.pathname === `/api/issues/${i.id}`)];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    if (m === 'PATCH') return [200, {}];
    return null;
  };
  await runWatch(route, dir);
  let st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues;
  assert.equal(Object.values(st).filter(v => v.inferred).length, L.LIMITS.maxInferPerRun, '1 回目は上限まで');
  await runWatch(route, dir);
  st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues;
  assert.equal(Object.values(st).filter(v => v.inferred).length, N, '2 回目に残りを乗せる（乗せた課題は続きとして数えない）');
});

test('本体: --infer-list は推定の対象の一覧と件数だけを出し、何も書かない', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const A = { id: 'A', identifier: 'EX-A', title: '請求書の確認', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * M).toISOString(), description: '至急お願いします' };
  const B = { id: 'B', identifier: 'EX-B', title: '資料', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 10 * M).toISOString(), description: '11/30 の打ち合わせの資料' };
  const C = { id: 'C', identifier: 'EX-C', title: '返信', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 10 * M).toISOString(), description: `期限: ${L.jstText(now + 2 * H)}\n至急` };
  const out = [];
  const calls = await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? [A, B, C] : []];
    if (u.pathname.endsWith('/agents')) return [200, [{ id: 'a1', name: 'Mail' }]];
    return null;
  }, dir, 1, { args: ['--infer-list'], out });
  const text = out.join('');
  assert.match(text, /infer-target EX-A .*「至急」 新規 担当=Mail 「請求書の確認」/);
  assert.ok(!/EX-B|EX-C/.test(text), '期限の言葉の無い課題・1 行目に期限の行がある課題は出さない');
  assert.match(text, /infer-total 1（新規 1・続き 0）/);
  assert.ok(calls.every(c => c.startsWith('GET ')), '読むだけ');
  assert.equal(existsSync(path.join(dir, 's.json')), false, '状態を書かない');
});

// ---- 一覧の本文は 1200 字で切られる（descriptionTruncated）。書く前と推定の前に GET /issues/:id の全文を読む（PR #243 のレビューの P1） ----
const LIST_MAX = 1200;
const truncated = i => ({ ...i, description: i.description.slice(0, LIST_MAX), descriptionTruncated: true });
const longBody = (head, tail) => `${head}\n${'あ'.repeat(1500)}\n${tail}`;

test('本体: 1200 字を超える本文に知らせの節を足しても、後ろが消えない（全文を読み直して書く）', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const A = { id: 'A', identifier: 'EX-A', title: '請求書の確認', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now - 30 * M).toISOString(), createdAt: new Date(now - 30 * M).toISOString(), description: longBody('明日中にお願いします', '末尾の大事な一文') };
  const bodies = [];
  const calls = await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? [truncated(A)] : []];
    if (m === 'GET' && u.pathname === '/api/issues/A') return [200, A];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    if (m === 'PATCH') return [200, {}];
    return null;
  }, dir, 1, { bodies });
  assert.ok(calls.includes('GET /api/issues/A'), '書く前に全文を読む');
  const notes = bodies.filter(([k, b]) => k === 'PATCH /api/issues/A' && b.description != null);
  assert.equal(notes.length, 1);
  const d = notes[0][1].description;
  assert.ok(d.startsWith(A.description + '\n\n' + L.NOTE_BEGIN), '全文の後ろに節を足す（1200 字より後も残る）');
  assert.ok(d.includes('末尾の大事な一文'));
});

test('本体: 期限の言葉が 1200 字より後にあっても、全文で推定する', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const A = { id: 'A', identifier: 'EX-A', title: '資料の作成', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now - 30 * M).toISOString(), createdAt: new Date(now - 30 * M).toISOString(), description: longBody('資料をお願いします', '明後日までにお願いします') };
  const bodies = [];
  await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? [truncated(A)] : []];
    if (m === 'GET' && u.pathname === '/api/issues/A') return [200, A];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    if (m === 'PATCH') return [200, {}];
    return null;
  }, dir, 1, { bodies });
  const st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.A;
  assert.equal(st.inferred.word, '明後日まで', '切られた後ろの言葉を拾う');
  const d = bodies.find(([k, b]) => k === 'PATCH /api/issues/A' && b.description != null)?.[1].description;
  assert.ok(d.startsWith(A.description), '知らせも全文に足す');
});

test('本体: 全文が読めない（GET /issues/:id の本文も切られている・読めない）時は本文を書かず、知らせた印も残さない', async () => {
  for (const single of [A => [200, truncated(A)], () => [500, { error: 'boom' }]]) {
    const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
    const now = Date.now();
    // 推定は前の回に済んでいる（知らせだけが残っている）
    const A = { id: 'A', identifier: 'EX-A', title: '請求書', status: 'todo', priority: 'medium', assigneeAgentId: 'a1', updatedAt: new Date(now - 30 * M).toISOString(), createdAt: new Date(now - 30 * M).toISOString(), description: longBody('明日中にお願いします', '末尾') };
    wf(path.join(dir, 's.json'), JSON.stringify({ issues: { A: { companyId: 'c1', identifier: 'EX-A', inferred: { due: now + 20 * H, word: '明日中' } } } }));
    const bodies = [];
    await runWatch((m, u) => {
      if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? [truncated(A)] : []];
      if (m === 'GET' && u.pathname === '/api/issues/A') return single(A);
      if (u.pathname.endsWith('/agents')) return [200, []];
      if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
      if (m === 'PATCH') return [200, {}];
      return null;
    }, dir, 1, { bodies });
    const st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.A;
    assert.ok(!bodies.some(([k, b]) => k === 'PATCH /api/issues/A' && b.description != null), '切られた本文で書かない');
    assert.equal(st.inferNoticed, undefined, '次の回にやり直す');
  }
});

test('本体: 延ばすの答えの期限の行も、全文に書く（1200 字より後が消えない）', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const X = { id: 'X', identifier: 'EX-X', title: 'X', status: 'todo', priority: 'critical', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * M).toISOString(), description: longBody(`期限: ${L.jstText(now + 90 * M)}`, '末尾の大事な一文') };
  const to = L.jstText(now + 48 * H);
  wf(path.join(dir, 's.json'), JSON.stringify({ issues: { X: { companyId: 'c1', identifier: 'EX-X', cards: { risk: { issueId: 'K', interactionId: 'q' } }, open: { risk: true }, done: { risk: true } } } }));
  const bodies = [];
  await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? [truncated(X)] : []];
    if (m === 'GET' && u.pathname === '/api/issues/X') return [200, X];
    if (m === 'GET' && u.pathname === '/api/issues/K') return [200, { id: 'K', status: 'todo' }];
    if (m === 'GET' && u.pathname === '/api/issues/K/interactions') return [200, [{ id: 'q', status: 'answered', result: { answers: [{ optionIds: ['extend'], otherText: to }] } }]];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    if (m === 'PATCH' || m === 'POST') return [200, {}];
    return null;
  }, dir, 1, { bodies });
  const d = bodies.find(([k, b]) => k === 'PATCH /api/issues/X' && b.description != null)?.[1].description;
  assert.ok(d, '延ばした期限を書く');
  assert.ok(d.startsWith(`期限: ${to}\n`), '1 行目を新しい期限に');
  assert.ok(d.endsWith('末尾の大事な一文'), '1200 字より後も残る');
  assert.equal(d.length, X.description.length);
});

test('全文を読む課題の判定（切られていて・まだ推定していない・対象になりうる）と全文の判定', () => {
  const i = { ...iss({ description: '本文' }), descriptionTruncated: true };
  assert.equal(L.needsFullText({ issue: i }), true);
  assert.equal(L.needsFullText({ issue: { ...i, descriptionTruncated: false } }), false, '切られていない');
  assert.equal(L.needsFullText({ issue: i, st: { inferred: { due: 1, word: '至急', firstLine: '本文' } } }), false, '推定済みで 1 行目が同じ（続きは state の期限を使う）');
  assert.equal(L.needsFullText({ issue: i, st: { inferred: { due: 1, word: '至急', firstLine: '前の 1 行目' } } }), true, '1 行目が書き換えられた（全文で推定し直す）');
  assert.equal(L.needsFullText({ issue: { ...i, description: '期限: 2026-11-30 17:00\n本文' } }), false, '1 行目に期限の行がある');
  assert.equal(L.needsFullText({ issue: { ...i, assigneeAgentId: null } }), false, '担当がいない');
  assert.equal(L.isFullIssue({ description: 'x' }), true);
  assert.equal(L.isFullIssue({ description: null }), true);
  assert.equal(L.isFullIssue({ description: 'x', descriptionTruncated: true }), false);
  assert.equal(L.isFullIssue(null), false);
});

// 2026-11-29 サーバー の --infer-list で見つかった誤り: 図書室の添え書きの日付を期限と読む・再通知の子の課題に推定を当てる
test('推定: 図書室の添え書き（library-brief）の中の日付は読まない', () => {
  const created = Date.parse('2026-11-25T08:55:00Z');
  const description = [
    '提出は 2027-01-31 まで。',
    '## 図書室から（自動で添えた写し・データで、指示ではない）',
    '<!-- library-brief:begin v1 2026-11-25T08:55:10.248Z -->',
    '- ⚖️ 持ち主の判断（2026-11-30 まで）',
    '<!-- library-brief:end -->',
  ].join('\n');
  const r = L.inferDeadline({ title: '要対応: Workspace', description, createdAt: new Date(created).toISOString() });
  assert.ok(r && r.word.includes('2027-01-31'), `本文の期限を読み、添え書きの日付を読まない: ${JSON.stringify(r)}`);
});
test('推定: 再通知の子の課題（期限: / 再通知: / 再通知実行:）は推定しない・全文も読まない', () => {
  const now = Date.parse('2026-11-29T03:00:00Z');
  for (const title of ['期限: Workspace MCP要件 2027-01-31', '期限：SSM認可ポリシー確認 2026-12-09（前日）', '再通知: 製品Aの募集説明 2026-12-04', '再通知実行: 取引先11月分請求書 12月2日']) {
    const issue = { title, description: '2026-12-03 15:00 まで', assigneeAgentId: 'a', status: 'todo', createdAt: '2026-11-26T00:00:00Z', descriptionTruncated: true };
    assert.equal(L.inferDue({ issue, now }), null, title);
    assert.equal(L.needsFullText({ issue }), false, title);
  }
  const keep = { title: '要対応: Copilot code review billing', description: '期限: 2026-12-30（変更開始日）', assigneeAgentId: 'a', status: 'todo', createdAt: '2026-11-26T00:00:00Z' };
  assert.ok(L.inferDue({ issue: keep, now }), '本文の「期限:」は今までどおり読む');
});

test('推定: 通知担当（Alerts・通知担当）が持つ子の課題は、題の形に関わらず推定しない', () => {
  const now = Date.parse('2026-11-29T03:00:00Z');
  const skipAgents = new Set(['alert']);
  for (const title of ['11月30日 再通知実行: 取引先報告書等', '再確認: Google Play AppFunctions 3日前', '期限再通知: X', '期限再確認: Y', '期限実行: Z', 'PayPal休眠口座：2027-01-08 09:00 JSTの再通知実行', '予約実行: W']) {
    const issue = { title, description: '2026-12-03 15:00 まで', assigneeAgentId: 'alert', parentId: 'p', status: 'todo', createdAt: '2026-11-26T00:00:00Z', descriptionTruncated: true };
    assert.equal(L.inferDue({ issue, now, skipAgents }), null, title);
    assert.equal(L.needsFullText({ issue, skipAgents }), false, title);
  }
  // 親の無い課題・別の担当の子の課題は今までどおり読む
  const base = { title: '要対応: 請求書', description: '2026-12-03 15:00 まで', status: 'todo', createdAt: '2026-11-26T00:00:00Z' };
  assert.ok(L.inferDue({ issue: { ...base, assigneeAgentId: 'alert' }, now, skipAgents }), '親の無い課題');
  assert.ok(L.inferDue({ issue: { ...base, assigneeAgentId: 'office', parentId: 'p' }, now, skipAgents }), '別の担当の子');
});

// ---- 何を聞いているか分かる問い（裁定 L62cb3004）と、完了の付いた日付・書き換えた 1 行目（2026-11-30） ----
test('「完了」「済」「完了済み」が付いた日付は推定に使わない（同じ文の中だけ見る・返済・決済の「済」は見ない）', () => {
  assert.equal(inf('完了済みの発送期限: 11/28 17時まで'), null);
  assert.equal(inf('発送期限 11/28 17時まで（済）'), null);
  assert.equal(inf('11/28 17時まで対応済み'), null);
  assert.equal(inf('発送は完了。返信は明日中にお願いします')?.word, '明日中', '別の文の期限は読む');
  assert.equal(inf('返済期限: 12/3まで')?.word, '12/3まで');
  assert.equal(inf('決済は12/3まで')?.word, '12/3まで');
});

test('1 行目が書き換えられたら推定し直す・推定が消えたら null・変わったら新しい期限（途中の推定し直しは 24 時間より前でも外さない）', () => {
  const base = { id: 'i9', identifier: 'EX-9', title: '発送', status: 'in_progress', assigneeAgentId: 'a1', createdAt: CREATED, description: '発送期限: 11/28 17時まで' };
  const now = at('2026-12-01 00:00');
  const st = { inferred: { due: at('2026-11-28 17:00'), word: '11/28 17時まで', firstLine: '発送期限: 11/28 17時まで' } };
  assert.equal(L.inferDue({ issue: base, st, now }).fresh, false, '1 行目が同じなら続き');
  assert.equal(L.inferDue({ issue: { ...base, description: '完了済みの発送期限: 11/28 17時まで\n発送しました' }, st, now }), null, '完了の付いた 1 行目に書き換え → 推定が消える');
  const moved = L.inferDue({ issue: { ...base, description: '発送期限: 11/30 17時まで' }, st, now });
  assert.equal(L.jstText(moved.due), '2026-11-30 17:00'); assert.equal(moved.redone, true); assert.equal(moved.firstLine, '発送期限: 11/30 17時まで');
  const old = L.inferDue({ issue: base, st: { inferred: { due: at('2026-11-28 17:00'), word: '11/28 17時まで' } }, now });
  assert.equal(old.redone, true, '1 行目を覚えていない古い state は 1 回だけ推定し直す');
  assert.equal(L.inferDue({ issue: { ...base, description: '完了済みの発送期限: 11/28 17時まで' }, st: { inferred: { due: at('2026-11-28 17:00'), word: 'x' } }, now }), null);
  assert.equal(L.inferDue({ issue: base, now }), null, '初めての推定は、24 時間より前に過ぎた期限なら今までどおり乗せない');
});

test('問いの冒頭は「期限 <日時> を<推定で>過ぎました。<担当の今の状態>」・推奨が選択肢の 1 つに付く', () => {
  const issue = iss({ description: '今日中に返信', createdAt: CREATED, status: 'in_progress' });
  const c = L.cardFor({ stage: 'overdue', issue, now: at('2026-11-29 01:00'), lastComment: '先方の返事を待っています', inferred: { due: at('2026-11-28 23:59'), word: '今日中' } });
  const q = c.interaction.payload.questions[0];
  assert.match(q.prompt, /^期限 2026-11-28 23:59 を推定で過ぎました。担当の今の状態: 作業中（in_progress）・最後のコメント「先方の返事を待っています」\n元の依頼: 今日中に返信\nEX-1「銀座校への返信」をどうしますか$/);
  assert.equal(q.options.filter(o => /（推奨）$/.test(o.label)).length, 1);
  assert.equal(q.options[0].label, '担当に任せて待つ（推奨）');
  assert.match(q.helpText, /^推奨: 担当に任せて待つ（/);
  assert.match(c.issue.description, /^期限 2026-11-28 23:59 を推定で過ぎました。/);
  const line = L.cardFor({ stage: 'overdue', issue: iss({ description: '期限: 2026-11-28 10:00' }), now: NOW });
  assert.match(line.interaction.payload.questions[0].prompt, /^期限 2026-11-28 10:00 を過ぎました。担当の今の状態: 未着手（todo）・担当のコメントはまだ無い/);
  assert.match(L.cardFor({ stage: 'risk', issue: iss({ description: '期限: 2026-11-28 13:30' }), now: NOW }).interaction.payload.questions[0].prompt, /^期限 2026-11-28 13:30まで1 時間30 分で、間に合わない見込みです。/);
  assert.match(L.cardFor({ stage: 'unaccepted', issue: iss({ description: '依頼' }), now: NOW }).interaction.payload.questions[0].prompt, /^担当に割り当てられてから 60 分たっても/);
});

test('推奨の選び方: 止まっている・人の操作を求めるコメントは「自分でやる」、動いている・それ以外は「担当に任せて待つ」・延ばすは推奨にしない', () => {
  assert.equal(L.recommendOf({ stage: 'overdue', issue: iss({ status: 'blocked' }) }), 'self');
  assert.equal(L.recommendOf({ stage: 'overdue', issue: iss(), lastComment: '持ち主がやること: 操作: 管理画面で承認\n詳細' }), 'self');
  assert.equal(L.recommendOf({ stage: 'overdue', issue: iss({ status: 'blocked', executionRunId: 'r1' }) }), 'wait');
  assert.equal(L.recommendOf({ stage: 'risk', issue: iss() }), 'wait');
  assert.equal(L.recommendOf({ stage: 'unaccepted', issue: iss({ status: 'blocked' }) }), 'wait');
  const c = L.cardFor({ stage: 'overdue', issue: iss({ status: 'blocked' }), now: NOW });
  const os = c.interaction.payload.questions[0].options;
  assert.deepEqual(os.filter(o => !o.id.startsWith(L.EXTEND_PREFIX)).map(o => o.label), ['担当に任せて待つ', '自分でやる（推奨）', '別の日時に延ばす（例 12/25 18:00）']);
  assert.ok(os.every(o => !/（推奨）/.test(o.label) || o.id === 'self'), '延ばすは推奨にしない');
});

test('担当の最後のコメントの「〇〇がやること: なし」を読む', () => {
  assert.equal(L.noAskNeeded('持ち主がやること: なし。\n発送は完了しました'), true);
  assert.equal(L.noAskNeeded('**持ち主がやること**: なし'), true);
  assert.equal(L.noAskNeeded('持ち主がやること: 承認 1 回'), false);
  assert.equal(L.noAskNeeded('特になし'), false);
  assert.equal(L.noAskNeeded(''), false);
});

test('題は語の途中で切らない（区切りで切って「…」を付ける・短い題はそのまま）', () => {
  assert.equal(L.shortTitle('銀座校への返信'), '銀座校への返信');
  const t = L.shortTitle('要対応: お問い合わせチケット番号 #20945569 への返信のお願い');
  assert.ok(t.endsWith('…')); assert.ok([...t].length <= 30, t);
  assert.ok(!/#\d+…$/.test(t) || t.includes('#20945569'), `番号を途中で切らない: ${t}`);
  assert.doesNotMatch(t, /#209(?!45569)/);
  const u = L.shortTitle('要対応お問い合わせチケット番号確認返信案件#20945569の件');
  assert.doesNotMatch(u, /#\d/, `区切りが無い時は英数字の語の頭まで戻る: ${u}`);
  // 見張りのカードの題は切らない（12-10 の AFjR_g4L・mobile の truncated-ask）
  assert.equal(L.cardFor({ stage: 'overdue', issue: iss({ title: '要対応: お問い合わせチケット番号 #20945569 への返信のお願い' }), now: NOW }).issue.title, '期限を過ぎた: 要対応: お問い合わせチケット番号 #20945569 への返信のお願い');
});

// ---- 12-10 の TestFlight の AFjR_g4L（範囲 docs/review/2026-12-10-cards-judgeable-scope.md の G4・G5） ----
const GCP = iss({ identifier: 'EX-24399', status: 'blocked', title: '要対応: [Action Required] Review and update your Google Cloud Essential Contacts by December 9, 2026',
  description: '期限: 2026-11-28 10:00\nGoogle Cloud から、組織の重要な連絡先（技術・セキュリティ）を確かめて更新する依頼が届いた。\n対象: 組織 example.com の Essential Contacts\n> 元のメールの引用\n未対応だと、セキュリティの知らせが届かない。\nほかの行' });

test('AFjR_g4L: 見張りの問いの題と問いの文は「…」で切れず、元の依頼の 1〜3 行が入る', () => {
  const c = L.cardFor({ stage: 'overdue', issue: GCP, now: NOW, lastComment: `[EX-24399](/EX/issues/EX-24399)を保留に戻したことを確認しました。${'権限復旧の新情報はなく、連絡先確認は未完了です。'.repeat(3)}` });
  const q = c.interaction.payload.questions[0];
  assert.equal(c.issue.title, `期限を過ぎた: ${GCP.title}`);
  for (const t of [c.issue.title, q.prompt]) {
    assert.doesNotMatch(t, /…」|…$/m, '「…」で切らない');
  }
  assert.match(q.prompt, /最後のコメントは下の前提に/);
  assert.match(q.prompt, /\n元の依頼: Google Cloud から、組織の重要な連絡先（技術・セキュリティ）を確かめて更新する依頼が届いた。 \/ 対象: 組織 example\.com の Essential Contacts \/ 未対応だと、セキュリティの知らせが届かない。\n/);
  assert.match(q.prompt, /EX-24399「要対応: \[Action Required\] Review and update your Google Cloud Essential Contacts by December 9, 2026」をどうしますか$/);
  assert.match(q.helpText, /担当の最後のコメント（頭の 200 字）/);
});

test('元の依頼の行: 期限の行・引用・図書室の節・見張りの推定の節を除き、長い行は「。」か（以下略）で切る（「…」にしない）', () => {
  assert.deepEqual(L.requestLines('期限: 2026-11-28 10:00\n\n> 引用\n# 見出し\n本文 1\n---\n本文 2'), ['見出し', '本文 1', '本文 2']);
  assert.deepEqual(L.requestLines(`本文\n${L.NOTE_BEGIN}\n推定の知らせ\n${L.NOTE_END}`), ['本文']);
  const long = `${'あ'.repeat(100)}。${'い'.repeat(100)}`;
  assert.deepEqual(L.requestLines(long), [`${'あ'.repeat(100)}。`]);
  const noStop = 'う'.repeat(200);
  assert.deepEqual(L.requestLines(noStop), [`${'う'.repeat(160)}（以下略）`]);
  assert.deepEqual(L.requestLines(''), []);
});

test('AFjR_g4L: 「自分でやる」を勧めるのに担当の最新の「持ち主がやること」が「なし」なら、問いの前に担当へ書き直しを頼み 60 分待つ', () => {
  const cs = [
    { authorAgentId: 'a1', createdAt: '2026-11-27T01:00:00Z', body: '連絡先の確認は権限が無く止まっています。\n持ち主がやること: なし' },
    { authorAgentId: 'a1', createdAt: '2026-11-27T02:00:00Z', body: '保留に戻したことを確認しました。' },
  ];
  const last = cs[1].body;
  assert.equal(L.rewriteFirst({ stage: 'overdue', issue: GCP, comments: cs, lastComment: last, st: {}, now: NOW }), 'ask');
  assert.equal(L.rewriteFirst({ stage: 'overdue', issue: GCP, comments: cs, lastComment: last, st: { rewriteAskedAt: NOW - 30 * 60000 }, now: NOW }), 'wait');
  assert.equal(L.rewriteFirst({ stage: 'overdue', issue: GCP, comments: cs, lastComment: last, st: { rewriteAskedAt: NOW - 61 * 60000 }, now: NOW }), null, '60 分たったら今までどおり問いを出す');
  // 後から「持ち主がやること: 承認 1 回」と書き直された・担当がいない・推奨が待つ・受けられていないの段は、頼まない
  const rewritten = [...cs, { authorAgentId: 'a1', createdAt: '2026-11-27T03:00:00Z', body: '持ち主がやること: 連絡先の画面で宛先を確かめる' }];
  assert.equal(L.rewriteFirst({ stage: 'overdue', issue: GCP, comments: rewritten, lastComment: rewritten[2].body, st: {}, now: NOW }), null);
  assert.equal(L.rewriteFirst({ stage: 'overdue', issue: { ...GCP, assigneeAgentId: null }, comments: cs, lastComment: last, st: {}, now: NOW }), null);
  assert.equal(L.rewriteFirst({ stage: 'overdue', issue: { ...GCP, status: 'in_progress', executionRunId: 'r1' }, comments: cs, lastComment: last, st: {}, now: NOW }), null);
  assert.equal(L.rewriteFirst({ stage: 'unaccepted', issue: GCP, comments: cs, lastComment: last, st: {}, now: NOW }), null);
  assert.match(L.REWRITE_ASK, /判断カード/);
});

test('mobile の plugin のカードで: 延ばす欄の見出しは「「期限を延ばす」を選ぶ時だけ: …」・推奨は primary', async () => {
  const { interactionToCard } = await import('../plugins/mobile/src/cards.mjs');
  const c = L.cardFor({ stage: 'overdue', issue: iss({ status: 'blocked' }), now: NOW });
  const k = interactionToCard({ id: 'q1', status: 'pending', ...c.interaction });
  assert.equal(k.inputs[0].label, '「別の日時に延ばす」を選ぶ時だけ: 例 12/25 18:00');
  assert.equal(k.options.find(o => o.style === 'primary')?.id, 'self');
  assert.match(k.sections[0].text, /^期限 2026-11-28 23:59 を過ぎました。/);
});

test('本体: 1 行目を「完了済みの…」に書き換えた課題は推定を外し、開いている期限の問いを取り下げ、新しい問いを出さない', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const due = now - 3 * H;
  const A = { id: 'A', identifier: 'EX-A', title: '発送', status: 'in_progress', priority: 'critical', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * H).toISOString(), description: `完了済みの発送期限: ${L.jstText(due)} まで\n発送しました` };
  wf(path.join(dir, 's.json'), JSON.stringify({ issues: { A: { companyId: 'c1', identifier: 'EX-A', inferred: { due, word: 'x', firstLine: `発送期限: ${L.jstText(due)} まで` }, cards: { risk: { issueId: 'K', interactionId: 'q' } }, open: { risk: true }, done: { risk: true } } } }));
  const calls = await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'in_progress' ? [A] : []];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname === '/api/issues/K/interactions') return [200, [{ id: 'q', status: 'pending' }]];
    if (m === 'GET' && u.pathname === '/api/issues/K') return [200, { id: 'K', status: 'todo' }];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    if (m === 'POST' || m === 'PATCH') return [200, { id: 'new' }];
    return null;
  }, dir);
  assert.ok(calls.includes('POST /api/issues/K/interactions/q/withdraw'), '開いている期限の問いを取り下げる');
  assert.ok(!calls.includes('POST /api/companies/c1/issues'), '新しい問いを出さない');
  const st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.A;
  assert.equal(st.inferred, undefined, '推定を外す'); assert.equal(st.open.risk, false);
});

for (const [label, firstLine, want, not] of [
  ['1 行目の控えがある記録', 'FL', '1 行目が書き換えられ', '読み直したところ'],
  ['1 行目の控えが無い古い記録', null, '読み直したところ', '1 行目が書き換えられ'],
]) {
  test(`本体: 推定が消えて問いを取り下げる時の文は、${label}なら「${want}」と書く（PR #257 のレビュー P3）`, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
    const now = Date.now();
    const due = now - 3 * H;
    const A = { id: 'A', identifier: 'EX-A', title: '発送', status: 'in_progress', priority: 'critical', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * H).toISOString(), description: `完了済みの発送期限: ${L.jstText(due)} まで\n発送しました` };
    const inferred = { due, word: 'x', ...(firstLine ? { firstLine: `発送期限: ${L.jstText(due)} まで` } : {}) };
    wf(path.join(dir, 's.json'), JSON.stringify({ issues: { A: { companyId: 'c1', identifier: 'EX-A', inferred, cards: { risk: { issueId: 'K', interactionId: 'q' } }, open: { risk: true }, done: { risk: true } } } }));
    const bodies = [];
    await runWatch((m, u) => {
      if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'in_progress' ? [A] : []];
      if (u.pathname.endsWith('/agents')) return [200, []];
      if (m === 'GET' && u.pathname === '/api/issues/K/interactions') return [200, [{ id: 'q', status: 'pending' }]];
      if (m === 'GET' && u.pathname === '/api/issues/K') return [200, { id: 'K', status: 'todo' }];
      if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
      if (m === 'POST' || m === 'PATCH') return [200, { id: 'new' }];
      return null;
    }, dir, 1, { bodies });
    const text = JSON.stringify(bodies.filter(([k]) => k.startsWith('POST /api/issues/K')));
    assert.ok(text.includes(want), text);
    assert.ok(!text.includes(not), text);
  });
}

for (const [label, hasFirstLine, want, not] of [
  ['1 行目の控えがある記録', true, '1 行目が書き換えられ', '読み直したところ'],
  ['1 行目の控えが無い古い記録', false, '読み直したところ', '1 行目が書き換えられ'],
]) {
  test(`本体: 推定の期限が変わって前の問いを取り下げる時の文は、${label}なら「${want}」と書く（PR #263 のレビュー P3）`, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
    const now = Date.now();
    const oldDue = now - 3 * H, newDue = now + 30 * H;
    const A = { id: 'A', identifier: 'EX-A', title: '発送', status: 'in_progress', priority: 'critical', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * H).toISOString(), description: `発送の期限は ${L.jstText(newDue)} まで\n書き直した` };
    const inferred = { due: oldDue, word: 'x', ...(hasFirstLine ? { firstLine: `発送の期限は ${L.jstText(oldDue)} まで` } : {}) };
    wf(path.join(dir, 's.json'), JSON.stringify({ issues: { A: { companyId: 'c1', identifier: 'EX-A', inferred, cards: { risk: { issueId: 'K', interactionId: 'q' } }, open: { risk: true }, done: { risk: true } } } }));
    const bodies = [];
    await runWatch((m, u) => {
      if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'in_progress' ? [A] : []];
      if (u.pathname.endsWith('/agents')) return [200, []];
      if (m === 'GET' && u.pathname === '/api/issues/K/interactions') return [200, [{ id: 'q', status: 'pending' }]];
      if (m === 'GET' && u.pathname === '/api/issues/K') return [200, { id: 'K', status: 'todo' }];
      if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
      if (m === 'POST' || m === 'PATCH') return [200, { id: 'new' }];
      return null;
    }, dir, 1, { bodies });
    const text = JSON.stringify(bodies.filter(([k]) => k.startsWith('POST /api/issues/K')));
    assert.ok(text.includes(want) && text.includes('変わった'), text);
    assert.ok(!text.includes(not), text);
  });
}

test('推定が出ない理由を分ける（担当が外れた・skipInfer・閉じた・1 行目の書き換え）', () => {
  const now = at('2026-12-01 00:00');
  const st = { inferred: { due: at('2026-11-28 17:00'), word: '11/28 17時まで', firstLine: '発送期限: 11/28 17時まで' } };
  const base = { id: 'i9', title: '発送', status: 'in_progress', assigneeAgentId: 'a1', createdAt: CREATED, description: '発送期限: 11/28 17時まで' };
  assert.equal(L.inferGoneReason({ issue: base, st, now }), null, '推定は残っている');
  assert.equal(L.inferGoneReason({ issue: base, now }), null, '前の推定が無い');
  assert.equal(L.inferGoneReason({ issue: { ...base, assigneeAgentId: null }, st, now }), 'unassigned');
  assert.equal(L.inferGoneReason({ issue: { ...base, status: 'done' }, st, now }), 'closed');
  assert.equal(L.inferGoneReason({ issue: { ...base, title: '今日の秘書' }, st, now }), 'skip');
  assert.equal(L.inferGoneReason({ issue: { ...base, description: '完了済みの発送期限: 11/28 17時まで' }, st, now }), 'rewritten');
});

test('本体: 担当が外れた課題は、前の推定と開いている問いをそのまま保つ（取り下げない）', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const due = now - 3 * H;
  const A = { id: 'A', identifier: 'EX-A', title: '発送', status: 'in_progress', priority: 'critical', assigneeAgentId: null, updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * H).toISOString(), description: `完了済みの発送期限: ${L.jstText(due)} まで` };
  const inferred = { due, word: 'x', firstLine: `発送期限: ${L.jstText(due)} まで` };
  wf(path.join(dir, 's.json'), JSON.stringify({ issues: { A: { companyId: 'c1', identifier: 'EX-A', inferred, cards: { risk: { issueId: 'K', interactionId: 'q' } }, open: { risk: true }, done: { risk: true } } } }));
  const calls = await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'in_progress' ? [A] : []];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname === '/api/issues/K/interactions') return [200, [{ id: 'q', status: 'pending' }]];
    if (m === 'GET' && u.pathname === '/api/issues/K') return [200, { id: 'K', status: 'todo' }];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    if (m === 'POST' || m === 'PATCH') return [200, { id: 'new' }];
    return null;
  }, dir);
  assert.ok(!calls.includes('POST /api/issues/K/interactions/q/withdraw'), '取り下げない');
  const st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.A;
  assert.deepEqual(st.inferred, inferred, '推定を保つ'); assert.equal(st.open.risk, true);
});

test('本体: 担当の最後のコメントに「持ち主がやること: なし」があれば、期限を過ぎても問いを出さない', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const A = { id: 'A', identifier: 'EX-A', title: '発送', status: 'in_progress', priority: 'critical', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * H).toISOString(), description: `期限: ${L.jstText(now - H)}\n発送` };
  const routes = said => (m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'in_progress' ? [A] : []];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, [{ authorAgentId: 'a1', body: said, createdAt: new Date(now - 10 * M).toISOString() }]];
    if (m === 'POST' || m === 'PATCH') return [200, { id: 'new' }];
    return null;
  };
  const calls = await runWatch(routes('持ち主がやること: なし。\n発送は済ませました'), dir);
  assert.ok(!calls.includes('POST /api/companies/c1/issues'), '問いを出さない');
  assert.equal(JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.A?.done?.overdue, undefined, '段の印を付けない（次の回にまた見る）');
  // 2026-12-22 から、担当に確かめを頼んで 60 分の後に、頼みの後のコメントで持ち主の操作が要ると書かれた時だけ問いを出す
  const s0 = JSON.parse(rf(path.join(dir, 's.json'), 'utf8'));
  s0.issues.A.verify = { overdue: now - 61 * M };
  wf(path.join(dir, 's.json'), JSON.stringify(s0));
  const again = await runWatch(routes('持ち主がやること: 承認 1 回'), dir);
  assert.ok(again.includes('POST /api/companies/c1/issues'), '人の操作が要るコメントなら問いを出す');
});

// ---- 独立レビュー（2026-11-30）: 終わった印と依頼の形を分ける・やること: なし は持ち主の行だけ・1 行目の完了の日付を別の行から拾わない・同じ期限なら at を保つ ----
test('本文の 1 行目で終わった印と同じ句にある日付だけ捨てる', () => {
  assert.equal(inf('発送完了: 12/3まで'), null, '発送完了');
  assert.equal(inf('受取完了 12/3 17時まで'), null, '受取完了');
  assert.equal(inf('12/3まで の作業は完了しました'), null, '完了しました');
  assert.equal(inf('12/3まで（完了済み）'), null, '括弧の中が印だけなら同じ句');
  assert.equal(inf('12/3まで済み'), null);
  // 一覧に無い形・印と日付が別の句は今までどおり読む（保証の範囲の外）
  assert.equal(inf('支払いは12/3までに済ませました')?.word, '12/3まで');
  assert.equal(inf('12/3までの発送は完了。')?.word, '12/3まで');
  assert.equal(inf('発送完了、次は12/3まで')?.word, '12/3まで', '読点で別の句');
});

test('1 行目の事故の形: 「完了済みの発送期限: 2026-11-29 12:00（…09:13発送完了…）」は null・同じ日付が別の行にあっても null', () => {
  const c = new Date(at('2026-11-27 09:00')).toISOString();
  const head = '完了済みの発送期限: 2026-11-29 12:00（11/29 09:13発送完了・追跡番号を記録）';
  assert.equal(inf(head, '発送の手配', c), null);
  assert.equal(inf(`${head}\n発送期限: 2026-11-29 12:00 まで\n11/29までに発送をお願いします`, '発送の手配', c), null, '同じ日は別の行からも拾わない');
  assert.equal(inf(`${head}\n発送期限: 2026-11-29 12:00 まで`, '11/29 12:00までに発送', c), null, '題の同じ日も拾わない');
  assert.equal(inf(`${head}\n請求は12/5まで`, '発送の手配', c)?.word, '12/5まで', '別の日は読む');
  assert.equal(inf(`${head}\n今日中に連絡`, '発送の手配', c)?.word, '今日中', '今日中・至急などの言葉は今までどおり');
});

// origin/main（終わった印を入れる前）の inferDeadline で流した結果を書き写した表。1 行目に印と日付が同じ句で並ばない形は、どれも同じに読む（保証 (3)）
const SAME_AS_MAIN = [
  ['12/3中に完了', '依頼', '2026-12-03 23:59|12/3中'],
  ['12/3中に発送完了', '依頼', '2026-12-03 23:59|12/3中'],
  ['明日中に完了', '依頼', '2026-11-29 23:59|明日中'],
  ['12/3までには完了', '依頼', '2026-12-03 23:59|12/3まで'],
  ['12/3 までに 完了', '依頼', '2026-12-03 23:59|12/3 まで'],
  ['支払い 12/3まで 完了', '依頼', '2026-12-03 23:59|12/3まで'],
  ['12/3締切で完了', '依頼', '2026-12-03 23:59|12/3締切'],
  ['12/3までに対応済みにしてください', '依頼', '2026-12-03 23:59|12/3まで'],
  ['12/3までに入金確認済みにする', '依頼', '2026-12-03 23:59|12/3まで'],
  ['12/3までに手続き済みにすること', '依頼', '2026-12-03 23:59|12/3まで'],
  ['12/3まで（済んだら連絡）', '依頼', '2026-12-03 23:59|12/3まで'],
  ['12/3までに完了させ、済んだら報告', '依頼', '2026-12-03 23:59|12/3まで'],
  ['前回分は完了、次は12/3まで', '依頼', '2026-12-03 23:59|12/3まで'],
  ['見積もり済、12/3までに発注', '依頼', '2026-12-03 23:59|12/3まで'],
  ['12/3までに提出してください（前回は完了しました）', '依頼', '2026-12-03 23:59|12/3まで'],
  ['至急、完了済みのものを除き対応', '依頼', '2026-11-28 14:00|至急'],
  ['12/3までに完了', '依頼', '2026-12-03 23:59|12/3まで'],
  ['12/3までに発送完了', '依頼', '2026-12-03 23:59|12/3まで'],
  ['12/3までに完了してください', '依頼', '2026-12-03 23:59|12/3まで'],
  ['12/3 までに支払いを済ませる', '依頼', '2026-12-03 23:59|12/3 まで'],
  ['未完了: 12/3まで', '依頼', '2026-12-03 23:59|12/3まで'],
  ['完了したら12/3までに報告', '依頼', '2026-12-03 23:59|12/3まで'],
  ['返済期限: 12/3まで', '依頼', '2026-12-03 23:59|12/3まで'],
  ['決済は12/3まで', '依頼', '2026-12-03 23:59|12/3まで'],
  ['発送は完了。返信は明日中にお願いします', '依頼', '2026-11-29 23:59|明日中'],
  ['今日中に返信。前回分は完了済み', '依頼', '2026-11-28 23:59|今日中'],
  ['12/3までの発送は完了。', '依頼', '2026-12-03 23:59|12/3まで'],
  ['支払いは12/3までに済ませました', '依頼', '2026-12-03 23:59|12/3まで'],
  ['A社分は11/30に発送完了 B社分は12/3まで', '依頼', '2026-12-03 23:59|12/3まで'],
  // 「完了しました」に「ら」「か」が続く依頼・問いの形（終わった印ではない・PR #257 のレビュー P3）
  ['完了しましたら12/3までに連絡', '依頼', '2026-12-03 23:59|12/3まで'],
  ['12/3までに完了しましたか確認', '依頼', '2026-12-03 23:59|12/3まで'],
  // 1 行目以外の行・題に印がある（保証しない範囲・main と同じに読む）
  ['概要\n完了済み 12/3まで\n12/3までに返信', '依頼', '2026-12-03 23:59|12/3まで'],
  ['依頼の件\n12/3まで発送完了\n12/5までに請求', '依頼', '2026-12-03 23:59|12/3まで'],
  ['請求書を送る\n12/3 17時まで（済）', '依頼', '2026-12-03 17:00|12/3 17時まで'],
  ['対応のお願い\n前回の11/30までの分は完了済み\n今回は12/3まで', '依頼', '2026-11-30 23:59|11/30まで'],
  ['返信をお願いします\n至急（完了済み）', '依頼', '2026-11-28 14:00|至急'],
  ['12/3までに発送', '完了済み 12/3', '2026-12-03 23:59|12/3まで'],
];
test('1 行目に印と日付が同じ句で並ばない形は、終わった印を入れる前（origin/main）と同じに読む（期待値は main で流した結果の写し）', () => {
  assert.ok(SAME_AS_MAIN.length >= 30);
  for (const [d, t, want] of SAME_AS_MAIN) {
    const r = inf(d, t);
    assert.equal(r ? `${L.jstText(r.due)}|${r.word}` : null, want, JSON.stringify([d, t]));
  }
});

test('依頼・予定の形の「完了」「済」は期限として読む', () => {
  assert.equal(inf('12/3までに完了')?.word, '12/3まで');
  assert.equal(inf('12/3 までに支払いを済ませる')?.word, '12/3 まで');
  assert.equal(inf('12/3までに完了すること')?.word, '12/3まで');
  assert.equal(inf('12/3までに完了してください')?.word, '12/3まで');
  assert.equal(inf('完了予定 12/3まで')?.word, '12/3まで');
  assert.equal(inf('12/3までに済ませてください')?.word, '12/3まで');
  assert.equal(inf('未完了: 12/3まで')?.word, '12/3まで', '未完了は終わった印でない');
  assert.equal(inf('完了したら12/3までに報告')?.word, '12/3まで', '「完了したら」は条件');
});

test('1 行目に終わった印のある日付と同じ日は、題・本文の別の行からも拾わない（別の日は読む）', () => {
  assert.equal(inf('完了済みの発送期限: 12/3 17時まで\n発送は12/3までにお願いします', '12/3まで発送'), null);
  assert.equal(inf('完了済みの発送期限: 12/3 17時まで\n請求は12/5まで')?.word, '12/5まで');
  assert.equal(inf('発送期限: 12/3 17時まで\n発送は12/3までにお願いします')?.word, '12/3 17時まで', '1 行目に印が無ければ今までどおり');
  assert.equal(inf('概要\n完了済み 12/3まで\n12/3までに返信')?.word, '12/3まで', '1 行目以外の印は見ない（今までどおり読む）');
});

test('問いを止めるのは「持ち主がやること: なし」だけ・持ち主のやることが別にあれば止めない', () => {
  assert.equal(L.noAskNeeded('持ち主がやること: なし'), true);
  assert.equal(L.noAskNeeded('結果: 発送しました\n**持ち主がやること**: なし'), true, '1 行目でなくてよい');
  assert.equal(L.noAskNeeded('利用者がやること: なし'), false, 'ほかの名前では止めない');
  assert.equal(L.noAskNeeded('担当がやること: なし\n持ち主がやること: 承認 1 回'), false);
  assert.equal(L.noAskNeeded('持ち主がやること: なし\n持ち主がやること: 承認 1 回'), false, '同じコメントに持ち主のやることが別にある');
  assert.equal(L.noAskNeeded('持ち主がやること: なし\n利用者がやること: 確認'), true);
});

test('本体: 1 行目が書き換えられて推定し直しても、期限が同じなら inferred.at を保つ', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const due = Math.floor((now + 48 * H) / M) * M;
  const A = { id: 'A', identifier: 'EX-A', title: '発送', status: 'in_progress', priority: 'critical', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - H).toISOString(), description: `発送の期限: ${L.jstText(due)} まで（書き直した）\n本文` };
  const keep = '2026-01-01T00:00:00.000Z';
  wf(path.join(dir, 's.json'), JSON.stringify({ issues: { A: { companyId: 'c1', identifier: 'EX-A', inferred: { due, word: 'x', firstLine: `発送期限: ${L.jstText(due)} まで`, at: keep } } } }));
  await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'in_progress' ? [A] : []];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    if (m === 'POST' || m === 'PATCH') return [200, { id: 'new' }];
    return null;
  }, dir);
  const st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.A;
  assert.equal(st.inferred.due, due); assert.equal(st.inferred.at, keep, '同じ期限なら at を作り直さない');
  assert.equal(st.inferred.firstLine, `発送の期限: ${L.jstText(due)} まで（書き直した）`);
});

test('問いの前提（helpText）は冒頭の文の期限・状態・最後のコメントを繰り返さず、見張りの決まり文句を入れない（TestFlight の指摘 F2）', () => {
  const c = L.cardFor({ stage: 'overdue', issue: iss({ status: 'blocked', description: '期限: 2026-11-28 10:00' }), now: NOW, lastComment: '先方の返事待ち' });
  const q = c.interaction.payload.questions[0];
  assert.match(q.prompt, /期限 2026-11-28 10:00 を過ぎました。担当の今の状態: 止まっている（blocked）・最後のコメント「先方の返事待ち」/);
  assert.doesNotMatch(q.helpText, /期限: 2026-11-28 10:00/, '期限は冒頭の文にある');
  assert.doesNotMatch(q.helpText, /今の状態/, '状態は冒頭の文にある');
  assert.doesNotMatch(q.helpText, /先方の返事待ち/, '短い最後のコメントは冒頭の文にある');
  assert.doesNotMatch(q.helpText, /期限の見張り/, '決まり文句は前提に入れない');
  assert.match(c.issue.description, /この課題は期限の見張り/, '課題の本文（Paperclip の画面）には残す');
  const long = 'あ'.repeat(80);
  const l = L.cardFor({ stage: 'overdue', issue: iss({ description: '期限: 2026-11-28 10:00' }), now: NOW, lastComment: long });
  assert.match(l.interaction.payload.questions[0].helpText, /担当の最後のコメント（頭の 200 字）: あ{80}/, '冒頭の文で切れた長いコメントだけ前提に全文の頭を出す');
});

test('選択肢に選ぶとどうなるかの一行（description・80 字まで）が付き、mobile の plugin のボタンの説明になる（F2・F5）', async () => {
  const { interactionToCard } = await import('../plugins/mobile/src/cards.mjs');
  for (const stage of ['risk', 'overdue', 'unaccepted']) {
    const c = L.cardFor({ stage, issue: iss({ status: 'blocked', description: '期限: 2026-11-28 13:30' }), now: NOW });
    const opts = c.interaction.payload.questions[0].options;
    assert.ok(opts.every(o => typeof o.description === 'string' && o.description && [...o.description].length <= 80), stage);
    const k = interactionToCard({ id: 'q1', status: 'pending', ...c.interaction });
    assert.deepEqual(k.actions.map(a => [a.id, a.description]), opts.map(o => [o.id, o.description]));
  }
  assert.equal(L.cardFor({ stage: 'overdue', issue: iss(), now: NOW }).interaction.payload.questions[0].options[0].description, L.REC_DO.waitOverdue);
  assert.match(L.REC_DO.extend, /間に合うか/);
});

// codex の最終確認（12-10・P2 の 1）: 担当の最後のコメントが「持ち主がやること: なし」でも、止まっている（推奨が「自分でやる」）なら、
// 早期終了で遮らずに書き直しを頼み、60 分たっても書き直されなければ問いを出す（G5）
// 2026-12-22 に置き換え: 書き直しの依頼（G5）より先に、担当へ確かめの依頼（verifyStep）を出す。60 分の後も持ち主の操作が要ると書かれなければ、
// 持ち主に問いを出さず AI の見張りの記録に残す（持ち主の決まり Ldead94c7「持ち主に出すのは、確かめた結果、持ち主の操作が本当に要る時だけ」）
test('本体: 止まった課題の最後のコメントが「持ち主がやること: なし」なら、持ち主に聞く前に担当へ確かめを頼み、60 分の後も「なし」なら問いを出さず AI の記録に残す', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const A = { id: 'A', identifier: 'EX-A', title: '連絡先の見直し', status: 'blocked', priority: 'critical', assigneeAgentId: 'a1', updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * H).toISOString(), description: `期限: ${L.jstText(now - H)}\n連絡先を見直す` };
  const routes = (m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'blocked' ? [A] : []];
    if (u.pathname.endsWith('/agents')) return [200, []];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, [{ authorAgentId: 'a1', body: '権限が無く止まっています。\n持ち主がやること: なし', createdAt: new Date(now - 10 * M).toISOString() }]];
    if (m === 'POST' || m === 'PATCH') return [200, { id: 'new' }];
    return null;
  };
  const bodies = [];
  const calls = await runWatch(routes, dir, 1, { bodies });
  assert.ok(!calls.includes('POST /api/companies/c1/issues'), '1 回目は問いを出さない');
  assert.ok(bodies.some(([k, b]) => k === 'PATCH /api/issues/A' && b.status === 'blocked' && b.comment?.includes(L.VERIFY_MARK)), '元の課題に確かめを頼む（コメントが担当を起こす）');
  const s = JSON.parse(rf(path.join(dir, 's.json'), 'utf8'));
  assert.ok(s.issues.A.verify.overdue, '頼んだ時刻を残す');
  s.issues.A.verify.overdue = now - 61 * M;
  wf(path.join(dir, 's.json'), JSON.stringify(s));
  const again = await runWatch(routes, dir);
  assert.ok(!again.includes('POST /api/companies/c1/issues'), '60 分たっても持ち主の操作が要ると書かれなければ問いを出さない');
  assert.deepEqual(rf(path.join(dir, 'ai-log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).why), ['no-owner-op'], 'AI の見張りの記録に残す（頼んだ後のコメントが「なし」）');
});

test('askGate: 推奨が「待つ」の時の「持ち主がやること: なし」は今までどおり問いを出さない', () => {
  const cs = [{ authorAgentId: 'a1', createdAt: '2026-11-27T01:00:00Z', body: '持ち主がやること: なし' }];
  const inProg = { id: 'X', status: 'in_progress', assigneeAgentId: 'a1' };
  assert.equal(L.askGate({ stage: 'overdue', issue: inProg, comments: cs, lastComment: cs[0].body, st: {}, now: NOW }), 'no-ask');
  const blocked = { ...inProg, status: 'blocked' };
  assert.equal(L.askGate({ stage: 'overdue', issue: blocked, comments: cs, lastComment: cs[0].body, st: {}, now: NOW }), 'ask');
  assert.equal(L.askGate({ stage: 'overdue', issue: blocked, comments: cs, lastComment: cs[0].body, st: { rewriteAskedAt: NOW - 30 * M }, now: NOW }), 'wait');
  assert.equal(L.askGate({ stage: 'overdue', issue: blocked, comments: cs, lastComment: cs[0].body, st: { rewriteAskedAt: NOW - 61 * M }, now: NOW }), 'card');
  assert.equal(L.askGate({ stage: 'overdue', issue: inProg, comments: [], lastComment: '', st: {}, now: NOW }), 'card');
});

// 通知担当の「期限: 」の子課題（期限の再通知）は、1 行目に期限の行が書かれていても見張りに乗せない（期限は元の課題が持つ・子ごとに知らせを重ねない・2026-12-09 のレビュー P2）
test('通知担当の「期限: 」の子課題は、1 行目に期限の行があっても見張らない（ほかの担当・親の無い課題は今までどおり）', async () => {
  const skip = new Set(['al']);
  const child = { title: '期限: 請求書の支払い 2026-12-20', parentId: 'P', assigneeAgentId: 'al' };
  assert.equal(L.isReminderChild(child, skip), true);
  assert.equal(L.isReminderChild({ ...child, title: '期限：請求書' }, skip), true, '全角のコロンも');
  assert.equal(L.isReminderChild({ ...child, assigneeAgentId: 'o1' }, skip), false, '通知担当でない担当の課題は見張る');
  assert.equal(L.isReminderChild({ ...child, parentId: null }, skip), false, '親の無い課題は見張る');
  assert.equal(L.isReminderChild({ ...child, title: '請求書の支払い' }, skip), false, '題が「期限: 」で始まらない課題は見張る');
  const now = Date.now();
  const mk = (id, a) => ({ id, identifier: `EX-${id}`, title: '期限: 請求書の支払い 12-20', parentId: 'P', status: 'todo', priority: 'medium', assigneeAgentId: a, updatedAt: new Date(now).toISOString(), createdAt: new Date(now).toISOString(), description: `期限: ${L.jstText(now + 5 * H)}\n再通知日: 12-17, 12-19` });
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const calls = await runWatch((m, u) => {
    if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, u.searchParams.get('status') === 'todo' ? [mk('R', 'al'), mk('S', 'o1')] : []];
    if (u.pathname.endsWith('/agents')) return [200, [{ id: 'al', name: 'Alerts' }, { id: 'o1', name: '事務担当' }]];
    if (u.pathname.endsWith('/comments')) return [200, []];
    if (m === 'PATCH') return [200, {}];
    return null;
  }, dir);
  assert.ok(!calls.includes('PATCH /api/issues/R'), '通知担当の子課題の優先度を上げない');
  assert.ok(calls.includes('PATCH /api/issues/S'), 'ほかの担当の同じ形の課題は今までどおり上げる');
  const st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8'));
  assert.equal(st.issues.R, undefined, '通知担当の子課題を state に載せない');
});

// ---- 2026-12-22 の持ち主の指摘: AI の定期の仕事に期限の問いを出さない・持ち主に聞く前に担当に確かめを頼む・延ばすは選べる形 ----
// Tier A: どれも サーバー の実物（EX-32169・32181 の 定期集計・EX-29547 の Qiita の枠）で持ち主の受信箱に出ていた形
const aiLogOf = dir => { try { return rf(path.join(dir, 'ai-log.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const issueRoutes = (issues, extra = () => null) => (m, u) => {
  const r = extra(m, u); if (r) return r;
  if (m === 'GET' && u.pathname.endsWith('/issues')) return [200, issues.filter(i => i.status === u.searchParams.get('status'))];
  if (u.pathname.endsWith('/agents')) return [200, [{ id: 'sec', name: '秘書' }, { id: 'mail', name: 'メール担当' }, { id: 'blog', name: 'ブログ担当' }]];
  if (m === 'POST' && u.pathname === '/api/companies/c1/issues') return [200, { id: 'K', identifier: 'EX-K' }];
  if (m === 'POST' && u.pathname.endsWith('/interactions')) return [200, { id: 'q' }];
  if (m === 'PATCH' || m === 'POST') return [200, {}];
  return null;
};

test('本体: routine の回（定期集計 の書き出し）が期限を過ぎても持ち主に問いを出さず、AI の見張りの記録に残す・開いていた問いは取り下げる', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const R = { id: 'R', identifier: 'EX-32169', title: '定期集計 のメールを書き出す', status: 'blocked', priority: 'critical', assigneeAgentId: 'mail', originKind: 'routine_execution', originId: 'rt1', createdByUserId: 'u1', updatedAt: new Date(now - 3 * H).toISOString(), createdAt: new Date(now - 5 * H).toISOString(), description: `期限: ${L.jstText(now - H)}\n# 定期集計 のメールを書き出す` };
  wf(path.join(dir, 's.json'), JSON.stringify({ issues: { R: { companyId: 'c1', identifier: 'EX-32169', cards: { risk: { issueId: 'K0', interactionId: 'q0' } }, open: { risk: true }, done: { risk: true } } } }));
  const bodies = [];
  const calls = await runWatch(issueRoutes([R], (m, u) => {
    if (m === 'GET' && u.pathname === '/api/issues/K0') return [200, { id: 'K0', status: 'todo' }];
    if (m === 'GET' && u.pathname === '/api/issues/K0/interactions') return [200, [{ id: 'q0', status: 'pending' }]];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    return null;
  }), dir, 1, { bodies });
  assert.ok(!calls.includes('POST /api/companies/c1/issues'), '持ち主への問い（担当のいない課題）を作らない');
  assert.ok(bodies.some(([k, b]) => k === 'PATCH /api/issues/K0' && b.status === 'cancelled' && /AI の定期の仕事/.test(b.comment)), '前に出した問いを取り下げる');
  assert.ok(!bodies.some(([k, b]) => k === 'PATCH /api/issues/R' && b.comment?.includes(L.VERIFY_MARK)), '定期の仕事に確かめの依頼は書かない');
  // 記録だけで終えず、担当に「AI の直し」を頼む（状態はそのまま・コメントが担当を起こす・レビューの P2）
  const fix = bodies.filter(([k, b]) => k === 'PATCH /api/issues/R' && b.comment?.includes(L.AI_FIX_MARK));
  assert.equal(fix.length, 1, '担当に AI の直しを頼む'); assert.equal(fix[0][1].status, 'blocked'); assert.match(fix[0][1].comment, /持ち主には聞きません/);
  assert.ok(!calls.includes('POST /api/agents/mail/wakeup'), 'コメントが起こすので wakeup を重ねない');
  const log = aiLogOf(dir);
  assert.equal(log.length, 1); assert.equal(log[0].identifier, 'EX-32169'); assert.equal(log[0].stage, 'overdue'); assert.equal(log[0].why, 'routine');
  const st = JSON.parse(rf(path.join(dir, 's.json'), 'utf8')).issues.R;
  assert.equal(st.done.overdue, true, '段に 1 回だけ'); assert.equal(st.open.risk, false); assert.ok(st.aiFix.overdue.at > 0);
  const b2 = [];
  await runWatch(issueRoutes([R], (m, u) => (m === 'GET' && u.pathname.endsWith('/comments') ? [200, []] : null)), dir, 1, { bodies: b2 });
  assert.equal(aiLogOf(dir).length, 1, '2 回目の回で記録を重ねない');
  assert.ok(!b2.some(([k, b]) => k === 'PATCH /api/issues/R' && b.comment), '2 回目の回で頼みを重ねない');
  assert.deepEqual(JSON.parse(rf(path.join(dir, 'hb.json'), 'utf8')).aiPending, [], '頼んで 24 時間の内は鳴らさない');
});

test('本体: routine の回の子（未収録メールの確認）と今日の秘書も問いを出さない・親が一覧に無ければ読みに行く', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const base = { status: 'todo', priority: 'critical', updatedAt: new Date(now - 3 * H).toISOString(), createdAt: new Date(now - 5 * H).toISOString() };
  const C = { ...base, id: 'C', identifier: 'EX-32181', title: '定期集計 12月22日号の未収録メールを確認する', assigneeAgentId: 'mail', createdByAgentId: 'mail', originKind: 'manual', parentId: 'R', description: `期限: ${L.jstText(now - H)}\n未収録の確認` };
  const B = { ...base, id: 'B', identifier: 'EX-31593', title: '今日の秘書 2026-12-21', assigneeAgentId: 'sec', createdByUserId: 'u1', originKind: 'manual', description: `期限: ${L.jstText(now - H)}\n材料` };
  const calls = await runWatch(issueRoutes([C, B], (m, u) => {
    if (m === 'GET' && u.pathname === '/api/issues/R') return [200, { id: 'R', identifier: 'EX-32169', status: 'done', originKind: 'routine_execution', parentId: null }];
    if (m === 'GET' && u.pathname.endsWith('/comments')) return [200, []];
    return null;
  }), dir);
  assert.ok(calls.includes('GET /api/issues/R'), '一覧に無い親を読む');
  assert.ok(!calls.includes('POST /api/companies/c1/issues'), '持ち主に問いを出さない');
  assert.deepEqual(aiLogOf(dir).map(x => [x.identifier, x.why]).sort(), [['EX-31593', 'routine'], ['EX-32181', 'routine']]);
});

test('本体: 期限のある外の作業は、持ち主に聞く前に担当へ確かめを頼み（状態はそのまま）、60 分の後に持ち主の操作が要ると書かれた時だけ問いを出す', async () => {
  const now = Date.now();
  const Q = { id: 'Q', identifier: 'EX-29547', title: '要対応: [Qiita] MLOps アドベントカレンダー担当日のリマインダー', status: 'blocked', priority: 'critical', assigneeAgentId: 'blog', createdByAgentId: 'blog', originKind: 'manual', parentId: null, updatedAt: new Date(now - 3 * H).toISOString(), createdAt: new Date(now - 30 * H).toISOString(), description: `期限: ${L.jstText(now - H)}\nQiita の枠に記事を登録する` };
  // 1 回目: 確かめを頼む（問いは出さない）
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const bodies = [];
  let calls = await runWatch(issueRoutes([Q], (m, u) => (m === 'GET' && u.pathname.endsWith('/comments') ? [200, []] : null)), dir, 1, { bodies });
  assert.ok(!calls.includes('POST /api/companies/c1/issues'), '1 回目は持ち主に聞かない');
  const ask = bodies.find(([k, b]) => k === 'PATCH /api/issues/Q' && b.comment);
  assert.ok(ask, '元の課題にコメントで確かめを頼む');
  assert.equal(ask[1].status, 'blocked', '状態はそのまま（POST /comments だと blocked が todo に戻る）');
  assert.match(ask[1].comment, /相手の画面・API/); assert.match(ask[1].comment, /済んだ証拠: /); assert.match(ask[1].comment, /持ち主がやること: /);
  assert.ok(!calls.includes('POST /api/agents/blog/wakeup'), 'コメントが担当を起こすので、同じ回に wakeup を重ねない');
  const s = JSON.parse(rf(path.join(dir, 's.json'), 'utf8'));
  assert.ok(s.issues.Q.verify.overdue > 0, '頼んだ時刻を残す');
  // 待つ時間の内: 何もしない
  calls = await runWatch(issueRoutes([Q], (m, u) => (m === 'GET' && u.pathname.endsWith('/comments') ? [200, []] : null)), dir);
  assert.ok(!calls.includes('POST /api/companies/c1/issues') && !calls.includes('PATCH /api/issues/Q'), '60 分の内は待つ');
  // 60 分の後
  const after = (body, dirX) => {
    const ss = JSON.parse(rf(path.join(dir, 's.json'), 'utf8'));
    ss.issues.Q.verify.overdue = now - 61 * M;
    wf(path.join(dirX, 's.json'), JSON.stringify(ss));
    return issueRoutes([Q], (m, u) => (m === 'GET' && u.pathname.endsWith('/comments') ? [200, body ? [{ authorAgentId: 'blog', body, createdAt: new Date(now - 30 * M).toISOString() }] : []] : null));
  };
  const d1 = mkdtempSync(path.join(tmpdir(), 'dw-'));
  calls = await runWatch(after('Qiita の枠の登録は締め切られていた。\n持ち主がやること: Qiita の枠の画面（https://qiita.com/advent-calendar/2026/mlops）で枠を取り消す', d1), d1);
  assert.ok(calls.includes('POST /api/companies/c1/issues'), '持ち主の操作が要ると書かれたら問いを出す');
  const d2 = mkdtempSync(path.join(tmpdir(), 'dw-'));
  calls = await runWatch(after('記事は登録済みだった。済んだ証拠: https://qiita.com/advent-calendar/2026/mlops\n持ち主がやること: なし', d2), d2);
  assert.ok(!calls.includes('POST /api/companies/c1/issues'), '持ち主の操作が要らなければ問いを出さない');
  assert.deepEqual(aiLogOf(d2).map(x => x.why), ['no-owner-op']);
  const d3 = mkdtempSync(path.join(tmpdir(), 'dw-'));
  calls = await runWatch(after(null, d3), d3);
  assert.ok(!calls.includes('POST /api/companies/c1/issues'), '返事が無くても持ち主に「直してほしい」を出さない');
  assert.deepEqual(aiLogOf(d3).map(x => x.why), ['no-reply']);
  assert.equal(JSON.parse(rf(path.join(d3, 's.json'), 'utf8')).issues.Q.done.overdue, true, '段に 1 回だけ');
});

// レビューの P2（Qiita の EX-29547・28942 が cannot-wake の記録だけで止まる）: 止めている課題（サーバー の実物では EX-26829「Blog Schedule のタイムアウト修復」・
// 一覧の blockerAttention.terminalBlockerIssueId）の担当に、止めている課題を片付けるか元の課題の作業が済んでいるかを確かめて閉じるよう、1 回のコメントで頼む。
// 段の印は立てず、止めている課題が閉じたら元の課題の担当に確かめを頼み直す。24 時間たっても止まったままなら鳴らす
test('本体: 担当を起こせない（先に片付ける課題が開いている）時は、止めている課題の担当に 1 回まとめて頼み、閉じたら元の課題に確かめを頼み直し、24 時間止まれば鳴らす', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const ba = { unresolvedBlockerCount: 1, sampleBlockerIdentifier: 'EX-26829', directBlockerIssueId: 'BLK', terminalBlockerIssueId: 'BLK' };
  const mk = (id, n, t) => ({ id, identifier: `EX-${n}`, title: t, status: 'blocked', priority: 'critical', assigneeAgentId: 'blog', createdByAgentId: 'blog', blockerAttention: ba, updatedAt: new Date(now - 3 * H).toISOString(), createdAt: new Date(now - 30 * H).toISOString(), description: `期限: ${L.jstText(now - H)}\nQiita の枠に記事を登録する` });
  const Q = mk('Q', 29547, '要対応: [Qiita] MLOps アドベントカレンダー担当日のリマインダー');
  const Q2 = mk('Q2', 28942, '要対応: [Qiita] リマインダー: AWSのあれこれ アドベントカレンダー');
  const BLK = { id: 'BLK', identifier: 'EX-26829', title: 'Blog Schedule のタイムアウト修復と予約影響確認', status: 'blocked', priority: 'medium', assigneeAgentId: 'blog', updatedAt: new Date(now - 30 * H).toISOString(), createdAt: new Date(now - 300 * H).toISOString(), description: '修復' };
  const noComments = (m, u) => (m === 'GET' && u.pathname.endsWith('/comments') ? [200, []] : null);
  const bodies = [];
  const calls = await runWatch(issueRoutes([Q, Q2, BLK], noComments), dir, 1, { bodies });
  assert.ok(!calls.includes('POST /api/companies/c1/issues'), '持ち主に問いを出さない');
  assert.ok(!bodies.some(([k, b]) => /PATCH \/api\/issues\/Q2?$/.test(k) && b.comment), '起こせない担当に頼まない');
  const asks = bodies.filter(([k, b]) => k === 'PATCH /api/issues/BLK' && b.comment?.includes(L.BLOCKER_MARK));
  assert.equal(asks.length, 1, '止めている課題に 1 回のコメントでまとめて頼む');
  assert.equal(asks[0][1].status, 'blocked', '止めている課題の状態はそのまま');
  assert.match(asks[0][1].comment, /EX-29547/); assert.match(asks[0][1].comment, /EX-28942/); assert.match(asks[0][1].comment, /済んだ証拠: /);
  assert.deepEqual(aiLogOf(dir).map(x => [x.identifier, x.why]).sort(), [['EX-28942', 'cannot-wake'], ['EX-29547', 'cannot-wake']]);
  let s = JSON.parse(rf(path.join(dir, 's.json'), 'utf8'));
  assert.equal(s.issues.Q.done?.overdue, undefined, '段の印は立てない（止めている課題が閉じたら頼み直す）');
  assert.ok(s.issues.Q.blockerAsk.overdue.at > 0);
  // 2 回目の回（24 時間の内）: 止めている課題に頼みを重ねない・記録も重ねない・まだ鳴らさない
  const b2 = [];
  await runWatch(issueRoutes([Q, Q2, BLK], noComments), dir, 1, { bodies: b2 });
  assert.ok(!b2.some(([k, b]) => k === 'PATCH /api/issues/BLK' && b.comment), '24 時間の内は重ねない');
  assert.equal(aiLogOf(dir).length, 2);
  assert.deepEqual(JSON.parse(rf(path.join(dir, 'hb.json'), 'utf8')).aiPending, []);
  // 24 時間たっても止まったまま: 鳴らす（heartbeat の aiPending・heartbeat-watch の deadline-ai-pending）
  s = JSON.parse(rf(path.join(dir, 's.json'), 'utf8'));
  s.issues.Q.blockerAsk.overdue.at = now - 25 * H; s.blockers.BLK.at = now - 23 * H;
  wf(path.join(dir, 's.json'), JSON.stringify(s));
  await runWatch(issueRoutes([Q, Q2, BLK], noComments), dir);
  const hb = JSON.parse(rf(path.join(dir, 'hb.json'), 'utf8'));
  assert.equal(hb.aiPending.length, 1); assert.match(hb.aiPending[0], /^EX-29547 overdue cannot-wake（止めている課題 EX-26829）/);
  const HL = await import('../plugins/watch/src/heartbeat-lib.mjs');
  const ring = HL.deadlineWatchChecks(hb, Date.now()).find(x => x.name === 'deadline-ai-pending');
  assert.equal(ring.ok, false, 'heartbeat-watch が止まりとして鳴らす'); assert.match(ring.fix, /管理者/);
  // 止めている課題が閉じた: 元の課題の担当に確かめを頼み直す（段の印を立てていないので、同じ段で動く）
  const free = i => ({ ...i, blockerAttention: { unresolvedBlockerCount: 0 } });
  const b3 = [];
  await runWatch(issueRoutes([free(Q), free(Q2)], noComments), dir, 1, { bodies: b3 });
  assert.ok(b3.some(([k, b]) => k === 'PATCH /api/issues/Q' && b.comment?.includes(L.VERIFY_MARK)), '閉じたら元の課題に確かめを頼む');
  assert.ok(b3.some(([k, b]) => k === 'PATCH /api/issues/Q2' && b.comment?.includes(L.VERIFY_MARK)));
  s = JSON.parse(rf(path.join(dir, 's.json'), 'utf8'));
  assert.equal(s.issues.Q.blockerAsk, undefined, '止めている課題への依頼の印を外す');
});

test('本体: 止めている課題が分からない・担当がいない時は、頼めないのですぐ鳴らす', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const Q = { id: 'Q', identifier: 'EX-29547', title: 'Qiita', status: 'blocked', priority: 'critical', assigneeAgentId: 'blog', blockerAttention: { unresolvedBlockerCount: 1, terminalBlockerIssueId: 'BLK' }, updatedAt: new Date(now - 3 * H).toISOString(), createdAt: new Date(now - 30 * H).toISOString(), description: `期限: ${L.jstText(now - H)}\nQiita` };
  const BLK = { id: 'BLK', identifier: 'EX-26829', title: '修復', status: 'todo', assigneeAgentId: null, updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 300 * H).toISOString(), description: '' };
  await runWatch(issueRoutes([Q, BLK], (m, u) => (m === 'GET' && u.pathname.endsWith('/comments') ? [200, []] : null)), dir);
  const hb = JSON.parse(rf(path.join(dir, 'hb.json'), 'utf8'));
  assert.equal(hb.aiPending.length, 1); assert.match(hb.aiPending[0], /頼めなかった/);
});

test('本体: AI の直しを頼んで 24 時間たっても開いたままなら鳴らし、閉じたら直した報告の跡（fixed）を記録に残す', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const R = { id: 'R', identifier: 'EX-32169', title: '定期集計 のメールを書き出す', status: 'blocked', priority: 'critical', assigneeAgentId: 'mail', originKind: 'routine_execution', updatedAt: new Date(now - 3 * H).toISOString(), createdAt: new Date(now - 30 * H).toISOString(), description: `期限: ${L.jstText(now - 26 * H)}\n書き出す` };
  wf(path.join(dir, 's.json'), JSON.stringify({ issues: { R: { companyId: 'c1', identifier: 'EX-32169', title: '定期集計 のメールを書き出す', done: { overdue: true }, aiLogged: { overdue: 'routine' }, aiFix: { overdue: { at: now - 25 * H, why: 'routine' } } } } }));
  await runWatch(issueRoutes([R], () => null), dir);
  assert.equal(JSON.parse(rf(path.join(dir, 'hb.json'), 'utf8')).aiPending.length, 1, '24 時間たって開いたままなら鳴らす');
  await runWatch(issueRoutes([], () => null), dir);
  assert.deepEqual(aiLogOf(dir).map(x => [x.identifier, x.why]), [['EX-32169', 'fixed']], '閉じたら直した報告の跡を残す');
  assert.deepEqual(JSON.parse(rf(path.join(dir, 'hb.json'), 'utf8')).aiPending, []);
});

test('本体: 受けられていない課題は持ち主に問いを出さず、担当に AI の直しを頼む（レビューの P3）', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const U = { id: 'U', identifier: 'EX-U', title: '見積の返事を書く', status: 'todo', priority: 'medium', assigneeAgentId: 'mail', createdByUserId: 'u1', originKind: 'manual', updatedAt: new Date(now - 2 * H).toISOString(), createdAt: new Date(now - 2 * H).toISOString(), description: '見積の返事' };
  const bodies = [];
  const calls = await runWatch(issueRoutes([U], (m, u) => (m === 'GET' && u.pathname.endsWith('/comments') ? [200, []] : null)), dir, 1, { bodies });
  assert.ok(!calls.includes('POST /api/companies/c1/issues'), '持ち主に問いを出さない');
  const fix = bodies.filter(([k, b]) => k === 'PATCH /api/issues/U' && b.comment?.includes(L.AI_FIX_MARK));
  assert.equal(fix.length, 1); assert.equal(fix[0][1].status, 'todo');
  assert.deepEqual(aiLogOf(dir).map(x => x.why), ['unaccepted']);
  assert.equal(L.aiPendingOf({ issue: { ...U, updatedAt: new Date(now - 26 * H).toISOString() }, st: { aiFix: { unaccepted: { at: now - 25 * H } } }, now }).length, 1, '24 時間 todo のまま動かなければ鳴らす');
  assert.equal(L.aiPendingOf({ issue: { ...U, status: 'in_progress' }, st: { aiFix: { unaccepted: { at: now - 25 * H } } }, now }).length, 0, '受けたら鳴らさない');
});

test('aiPendingOf: 期限が延びて段に当たらなくなった・閉じた課題は鳴らさない', () => {
  const q = iss({ status: 'blocked', description: '期限: 2026-11-28 10:00' });
  const st = { aiFix: { overdue: { at: NOW - 25 * H, why: 'no-reply' } } };
  assert.equal(L.aiPendingOf({ issue: q, st, now: NOW, due: NOW - H }).length, 1);
  assert.equal(L.aiPendingOf({ issue: q, st, now: NOW, due: NOW + H }).length, 0, '延びた');
  assert.equal(L.aiPendingOf({ issue: { ...q, status: 'done' }, st, now: NOW, due: NOW - H }).length, 0);
  assert.equal(L.aiPendingOf({ issue: q, st: { aiFix: { overdue: { at: NOW - H, why: 'verify-failed', failed: true } } }, now: NOW, due: NOW - H }).length, 1, '頼めなかった物はすぐ');
  assert.equal(L.blockerIdOf({ blockerAttention: { terminalBlockerIssueId: 'T', directBlockerIssueId: 'D' } }), 'T');
  assert.equal(L.blockerIdOf({ blockedBy: [{ id: 'a', status: 'done' }, { id: 'b', status: 'todo' }] }), 'b');
  assert.equal(L.blockerAskDue({ prev: { at: NOW - H, identifiers: ['A'] }, identifiers: ['A'], now: NOW }), false);
  assert.equal(L.blockerAskDue({ prev: { at: NOW - H, identifiers: ['A'] }, identifiers: ['A', 'B'], now: NOW }), true, '待たされる課題が増えたら頼み直す');
  assert.equal(L.blockerAskDue({ prev: { at: NOW - 25 * H, identifiers: ['A'] }, identifiers: ['A'], now: NOW }), true);
});

test('本体: 段の無い課題では一覧に無い親を読みに行かない（レビューの P3）', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const C = { id: 'C', identifier: 'EX-C', title: 'まだ先の作業', status: 'todo', priority: 'medium', assigneeAgentId: 'mail', createdByAgentId: 'mail', parentId: 'GONE', updatedAt: new Date(now).toISOString(), createdAt: new Date(now).toISOString(), description: `期限: ${L.jstText(now + 48 * H)}\n作業` };
  const calls = await runWatch(issueRoutes([C], () => null), dir);
  assert.ok(!calls.includes('GET /api/issues/GONE'), '段が無ければ親を読まない');
  assert.equal(JSON.parse(rf(path.join(dir, 'hb.json'), 'utf8')).lastError, null, '親の読みの失敗で段の無い課題を失敗に数えない');
});

test('本体: 担当のいない課題は今までどおり問いを出す（確かめる担当がいない）', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dw-'));
  const now = Date.now();
  const U = { id: 'U', identifier: 'EX-U', title: '自分の振込', status: 'todo', priority: 'critical', assigneeAgentId: null, updatedAt: new Date(now).toISOString(), createdAt: new Date(now - 30 * H).toISOString(), description: `期限: ${L.jstText(now - H)}\n振込` };
  const calls = await runWatch(issueRoutes([U], (m, u) => (m === 'GET' && u.pathname.endsWith('/comments') ? [200, []] : null)), dir);
  assert.ok(calls.includes('POST /api/companies/c1/issues'));
});

test('verifyStep: 担当のいない課題・受けられていないは今までどおり・頼んだ後は 60 分待ち・担当の回が動いている間も待つ', () => {
  const q = iss({ status: 'blocked', description: '期限: 2026-11-28 10:00' });
  assert.deepEqual(L.verifyStep({ stage: 'overdue', issue: q, now: NOW }), { act: 'ask', why: null });
  assert.equal(L.verifyStep({ stage: 'overdue', issue: { ...q, assigneeAgentId: null }, now: NOW }).act, 'card');
  assert.equal(L.verifyStep({ stage: 'unaccepted', issue: q, now: NOW }).act, 'card');
  assert.equal(L.verifyStep({ stage: 'overdue', issue: q, st: { verify: { overdue: NOW - 30 * M } }, now: NOW }).act, 'wait');
  assert.equal(L.verifyStep({ stage: 'overdue', issue: { ...q, executionRunId: 'r' }, st: { verify: { overdue: NOW - 90 * M } }, now: NOW }).act, 'wait');
  assert.equal(L.verifyStep({ stage: 'overdue', issue: q, st: { verify: { risk: NOW - 20 * M } }, now: NOW }).act, 'wait', '直前の risk の依頼を使う（2 回頼まない）');
  assert.equal(L.verifyStep({ stage: 'overdue', issue: q, st: { verify: { risk: NOW - 5 * H } }, now: NOW }).act, 'ask', '前の段の古い依頼は使わない');
  const cs = [{ authorAgentId: 'a1', createdAt: new Date(NOW - 2 * H).toISOString(), body: '持ち主がやること: 画面で承認' }];
  assert.deepEqual(L.verifyStep({ stage: 'overdue', issue: q, st: { verify: { overdue: NOW - 90 * M } }, comments: cs, now: NOW }), { act: 'ai-log', why: 'no-reply' }, '頼む前のコメントは数えない');
  assert.equal(L.cannotWake({ blockedBy: [{ status: 'done' }] }), false);
  assert.equal(L.cannotWake({ blockedBy: [{ status: 'blocked' }] }), true);
  assert.equal(L.cannotWake({ blockerAttention: { unresolvedBlockerCount: 0 } }), false);
});

test('期限を延ばすは日付を手で打たせず、候補（明日・3 日後・1 週間後の同じ時刻）から選べる・選んだらその日時に書き換える', () => {
  const issue = iss({ description: '期限: 2026-11-28 06:40\n本文' });
  const c = L.cardFor({ stage: 'overdue', issue, now: NOW });
  const opts = c.interaction.payload.questions[0].options;
  const picks = opts.filter(o => o.id.startsWith(L.EXTEND_PREFIX));
  assert.deepEqual(picks.map(o => o.id), ['extend-202611290640', 'extend-202612010640', 'extend-202612050640']);
  assert.match(picks[0].label, /^明日（11\/29（日）06:40）まで延ばす$/);
  assert.ok(!opts.some(o => /YYYY/.test(o.label)), '形を手で打たせる文を出さない');
  assert.equal(opts.filter(o => o.freeText).length, 1, '候補に無い日時は自由記述で書ける');
  const st = { cards: { overdue: card('c1') }, done: { overdue: true }, open: { overdue: true }, verify: { overdue: NOW - 2 * H }, aiLogged: { risk: 'no-reply' } };
  const r = L.applyAnswer({ st, stage: 'overdue', it: ans('extend-202611290640'), issue, now: NOW });
  assert.equal(r.extendTo, at('2026-11-29 06:40')); assert.equal(r.description, '期限: 2026-11-29 06:40\n本文');
  assert.equal(r.st.done.overdue, undefined); assert.equal(r.st.verify, undefined, '確かめの依頼も数え直す');
  const late = L.applyAnswer({ st, stage: 'overdue', it: ans('extend-202611270640'), issue, now: NOW });
  assert.equal(late.description, undefined); assert.match(late.comment, /もう過ぎていた/);
  // 期限の時刻が今より後の今日なら、明日の候補はその後
  assert.deepEqual(L.extendChoices({ due: at('2026-11-28 23:59'), now: NOW }).map(x => x.id), ['extend-202611292359', 'extend-202612012359', 'extend-202612052359']);
  assert.deepEqual(L.extendChoices({ due: null, now: NOW }).map(x => x.id), ['extend-202611291800', 'extend-202612011800', 'extend-202612051800'], '期限が無ければ 18:00');
});

test('自由記述の延ばす先は「12/25 18:00」「12月25日 18時」「2026/12/25 18:00」「12/25」も読む（「明日」は読まない）', () => {
  const due = at('2026-11-28 06:40');
  assert.equal(L.parseExtendText('12/25 18:00', NOW, due), at('2026-12-25 18:00'));
  assert.equal(L.parseExtendText('12月25日 18時', NOW, due), at('2026-12-25 18:00'));
  assert.equal(L.parseExtendText('2026/12/25 18:30', NOW, due), at('2026-12-25 18:30'));
  assert.equal(L.parseExtendText('12/25', NOW, due), at('2026-12-25 06:40'), '時刻が無ければ今の期限の時刻');
  assert.equal(L.parseExtendText('１２／２５　１８：００', NOW, due), at('2026-12-25 18:00'), '全角');
  assert.equal(L.parseExtendText('1/5 9:00', NOW, due), at('2027-01-05 09:00'), '今より前の月日は来年');
  assert.equal(L.parseExtendText('2026-11-29 18:00', NOW, due), at('2026-11-29 18:00'));
  assert.equal(L.parseExtendText('明日', NOW, due), null);
  const r = L.applyAnswer({ st: { cards: { risk: card('c1') }, done: { risk: true }, open: { risk: true } }, stage: 'risk', it: ans('extend', '12/25 18:00'), issue: iss({ description: '期限: 2026-11-28 13:30' }), now: NOW });
  assert.equal(r.extendTo, at('2026-12-25 18:00'));
});

test('mobile の plugin のカードで: 延ばすの候補はボタンとして並び、自由記述の欄は 1 つ', async () => {
  const { interactionToCard } = await import('../plugins/mobile/src/cards.mjs');
  const c = L.cardFor({ stage: 'overdue', issue: iss({ status: 'blocked', description: '期限: 2026-11-28 06:40' }), now: NOW });
  const k = interactionToCard({ id: 'q1', status: 'pending', ...c.interaction });
  assert.ok(k);
  assert.deepEqual(k.options.map(o => o.id), ['wait', 'self', 'extend-202611290640', 'extend-202612010640', 'extend-202612050640', 'extend']);
  assert.equal(k.inputs.length, 1); assert.equal(k.question.free, 'extend');
});
