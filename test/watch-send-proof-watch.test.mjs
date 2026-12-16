// 送った証拠の見張りの試験（範囲: docs/review/2026-12-07-send-proof-watch-scope.md の「保証すること」）。
// 課題・承認・コメントの形は、2026-12-07 に サーバー の EX の事務担当の課題で読んだ実物の形（EX-9606・EX-23226・EX-14725 など）を写した。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import * as L from '../plugins/watch/src/send-proof-watch-lib.mjs';
import { sendProofWatchChecks } from '../plugins/watch/src/heartbeat-lib.mjs';
import { watchRowsOf } from '../plugins/mobile/src/stopped.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AG = '00000000-0000-4000-8000-000000000001';
const AFTER = '2026-12-07T05:11:00.000Z'; // 決まりの後
const since = Date.parse('2026-12-06T15:00:00Z');
const BEFORE = '2026-12-06T13:14:00.000Z'; // 決まりの前（EX-23226 の done）
const iss = (o = {}) => ({ id: 'i1', identifier: 'EX-1', title: '要対応: 返信', status: 'done', assigneeAgentId: AG, originKind: 'manual', completedAt: AFTER, updatedAt: AFTER, description: '', ...o });
const sendAppr = (status = 'approved', p = {}) => ({ id: 'a1', status, payload: { title: '送信の承認 (本文あり): contact@example.com / Re: ご状況', ...p } });
const ac = (body, at = '2026-12-07T05:10:00Z') => ({ body, authorAgentId: AG, createdAt: at });
const uc = (body, at = '2026-12-07T05:12:00Z') => ({ body, authorAgentId: null, authorUserId: 'u1', createdAt: at });

test('送信の承認が決まり、担当が「送信し」と書いただけで証拠の行が無い done は missing（EX-9606 の形）', () => {
  const j = L.judgeIssue({ since, issue: iss(), approvals: [sendAppr()], comments: [ac('持ち主がやること: なし。\n承認済みの本文を野口氏のみに1通送信し、Gmailの送信済み表示を確認。\n完了しました。')] });
  assert.equal(j.verdict, 'missing');
  assert.match(j.signals.join(' '), /送信の承認/);
  assert.match(j.signals.join(' '), /担当の報告/);
});

test('証拠の形は全部受け入れる: 「送った証拠:」の行（コメント・本文）・人の印・報告の文の中の URL や message id', () => {
  const base = { issue: iss(), approvals: [sendAppr()] };
  assert.equal(L.judgeIssue({ since, ...base, comments: [ac('送った証拠: Gmail abc0000000000001')] }).verdict, 'external-ok');
  assert.equal(L.judgeIssue({ since, ...base, comments: [ac('送った証拠：持ち主の答え やった（カード 65441377）')] }).why, 'proof-line', '全角のコロンも読む');
  assert.equal(L.judgeIssue({ since, ...base, issue: iss({ description: '…\n送った証拠: 受付番号 A-12345' }), comments: [] }).why, 'proof-line', '本文の行も読む');
  // 人が自分で送った（EX-23226 の 12-06 の人のコメントの形）・mobile の答え
  assert.equal(L.judgeIssue({ since, ...base, comments: [ac('送信しました。'), uc('## 持ち主が手動で返信済み（送らない）\n\n持ち主がメルカリのアプリから事務局へ返信しました。')] }).why, 'owner-mark');
  assert.equal(L.judgeIssue({ since, ...base, comments: [uc('持ち主: やった（ENROミキサー発送）')] }).why, 'owner-mark');
  // 報告の文に投稿の URL がある
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: [], comments: [ac('Qiitaへ返信を投稿しました https://qiita.com/x/items/1#comment-2')] }).why, 'evidence-in-report');
  // Slack の ts は証拠の印（送信の承認の課題で）
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: [sendAppr('approved', { channel: 'slack' })], comments: [ac('利用者さんへ返信しました（ts 1500000000.000002）')] }).why, 'evidence-in-report');
  assert.equal(L.hasEvidenceToken('ts 1500000000.000002'), true);
});

test('証拠にならない物: 「送った証拠: なし」・秘書の確かめの差し戻し・この見張り自身のコメント', () => {
  const base = { issue: iss(), approvals: [sendAppr()] };
  assert.equal(L.judgeIssue({ since, ...base, comments: [ac('送った証拠: なし')] }).verdict, 'missing');
  assert.equal(L.judgeIssue({ since, ...base, comments: [uc('## カードの差し戻し\n\nこのカードは…送った…')] }).verdict, 'missing');
  const own = L.reopenPatch({ issue: iss(), signals: ['送信の承認'] }).comment;
  assert.ok(own.includes(L.MARK));
  assert.equal(L.judgeIssue({ since, ...base, comments: [uc(own)] }).verdict, 'missing', '自分の「送った証拠: 」の説明を証拠にしない');
});

test('送ったと書いた文の中の素の URL・添付の名前・取引番号/注文番号だけは証拠にしない。承認済みの送信は送信の記録（Gmail の id・Slack の ts）だけ', () => {
  const ap = [sendAppr()];
  for (const body of [
    'メルカリの取引画面 https://jp.mercari.com/transaction/m12345678 から返信しました',
    '返信を送信しました（添付 reply-draft.png）',
    '見積書 quote.pdf を送付しました',
    '取引番号: m12345678 の相手へ返信しました',
    '注文番号 ABC-1234 の件、送信しました',
  ]) assert.equal(L.judgeIssue({ since, issue: iss(), approvals: ap, comments: [ac(body)] }).verdict, 'missing', `承認あり: ${body}`);
  // 承認の無い報告でも、添付の名前・取引番号/注文番号は送った記録でない
  for (const body of ['返信を送信しました（添付 shot.jpg）', '注文番号: 12345678 の相手へ返信しました', '取引ID m98765432 へ返信しました'])
    assert.equal(L.judgeIssue({ since, issue: iss(), comments: [ac(body)] }).verdict, 'missing', `承認なし: ${body}`);
  // 承認済みの送信で受け入れる送信の記録
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: ap, comments: [ac('承認済みの本文を送信しました（Gmail abc0000000000001）')] }).why, 'evidence-in-report');
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: [sendAppr('approved', { channel: 'slack' })], comments: [ac('返信しました（ts 1500000000.000002）')] }).why, 'evidence-in-report');
  assert.equal(L.hasEvidenceToken('取引番号 m12345678'), false);
  assert.equal(L.hasEvidenceToken('reply.png'), false);
});

test('「送った証拠:」の値の頭が否定・空の意味なら証拠にしない（頭の語の一覧）', () => {
  const base = { issue: iss(), approvals: [sendAppr()] };
  for (const v of ['なし', '無し', 'ありません', 'まだありません', '無い', 'ない', '送れていない', '送っていない', '送信していません', '送信できていない', '送れません', '返信していない', '未送信', '未', 'まだ', 'なし（送れていない）', '(なし)', '（なし）', '—', '-', 'ー', '―', '…', 'N/A', 'none', 'TBD', '不明', '空'])
    assert.equal(L.judgeIssue({ since, ...base, comments: [ac(`送った証拠: ${v}`)] }).verdict, 'missing', v);
});

test('「送った証拠:」の値の途中の「ない」「ません」は否定と見なさない（頭だけを見る）', () => {
  const base = { issue: iss(), approvals: [sendAppr()] };
  for (const v of ['Gmail abc0000000000001（相手からの返信はまだ無い）', 'Gmail abc0000000000001 送信済み・エラーは出ていない', '受付番号 A-12345（問題ない）', 'workspace/office/shots/sent.png（宛先の誤りはありません）', '持ち主の答え やった（カード d1aa2bb3・返信は要りません）'])
    assert.equal(L.judgeIssue({ since, ...base, comments: [ac(`送った証拠: ${v}`)] }).why, 'proof-line', v);
});

test('「送った証拠:」の行の読み', () => {
  assert.equal(L.proofLineOf('送った証拠: Gmail abc0000000000001'), 'Gmail abc0000000000001');
  assert.equal(L.proofLineOf('送った証拠: 持ち主の答え やった（カード d1aa2bb3）'), '持ち主の答え やった（カード d1aa2bb3）');
  assert.equal(L.proofLineOf('送った証拠: なし\n送った証拠: Gmail abc0000000000001'), 'Gmail abc0000000000001', '2 つ目の行に本物があれば読む');
});

test('人のコメントは、送信の承認が決まった時刻か担当が送ったと書いた時刻より後の物だけを証拠に数える', () => {
  const ap = [{ ...sendAppr(), createdAt: '2026-12-07T04:00:00Z', decidedAt: '2026-12-07T05:00:00Z' }];
  // 承認が決まる前の人の「やった」（別の話）は数えない
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: ap, comments: [uc('持ち主: やった（前の件）', '2026-12-07T04:30:00Z')] }).verdict, 'missing');
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: ap, comments: [uc('持ち主: やった（返信）', '2026-12-07T05:30:00Z')] }).why, 'owner-mark');
  // 承認の無い課題: 担当が送ったと書いた時刻より前の人の印は数えない
  assert.equal(L.judgeIssue({ since, issue: iss(), comments: [uc('返信は自分で送ります', '2026-12-07T05:00:00Z'), ac('事務局へ返信しました。', '2026-12-07T05:10:00Z')] }).verdict, 'missing');
  assert.equal(L.judgeIssue({ since, issue: iss(), comments: [ac('事務局へ返信しました。', '2026-12-07T05:10:00Z'), uc('持ち主が手動で返信済み', '2026-12-07T05:20:00Z')] }).why, 'owner-mark');
});

test('外への送信でない done は見ない: 却下だけの承認・打ち消しの報告・転記の報告（誤検知を抑える）', () => {
  // EX-14725: 送信の承認は却下・旧下書きは送らず残す
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: [sendAppr('rejected')], comments: [ac('旧下書きは送らず残します。')] }).verdict, 'not-external');
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: [sendAppr('pending')], comments: [] }).verdict, 'not-external');
  // 打ち消しのある文
  for (const body of ['承認済み本文は未送信です。', 'メールは送っていません。', '銀行の設定変更・取引・送信は行っていません。', '承認後に事務担当が送信します。', '投稿認証が利用できないため未投稿。'])
    assert.equal(L.judgeIssue({ since, issue: iss(), comments: [ac(body)] }).verdict, 'not-external', body);
  // VLP の転記（EX-23744 の形）
  assert.equal(L.judgeIssue({ since, issue: iss(), comments: [ac('持ち主がやること: なし\n対応表に指定2節を転記し、既存全文の保持と読戻し一致を確認。')] }).verdict, 'not-external');
  // 社内の Slack への知らせ（通知担当・EX-22684・DEV-2775 の形）
  for (const body of ['ENROミキサーの発送期限前日通知をSlackへ1回投稿しました（slack: ok）', '報告書と既読カードを作成し、Slack に投稿しました'])
    assert.equal(L.judgeIssue({ since, issue: iss(), comments: [ac(body)] }).verdict, 'not-external', body);
  // 担当でない担当（メール担当）の引継ぎの文は、担当の報告として読まない
  assert.equal(L.judgeIssue({ since, issue: iss(), comments: [{ body: '返信しました', authorAgentId: 'other', createdAt: AFTER }] }).verdict, 'not-external');
});

test('お金・手続きの承認（題の語・risk）も外への課題に数え、継続の承認は数えない', () => {
  assert.equal(L.approvalKind({ status: 'approved', payload: { title: 'PR TIMES11月分33,000円の支払い手配' } }), 'money');
  assert.equal(L.approvalKind({ status: 'approved', payload: { title: '解約', risk: 'procedure' } }), 'money');
  assert.equal(L.approvalKind({ status: 'approved', payload: { title: 'x', risk: 'external-send' } }), 'send');
  assert.equal(L.approvalKind({ status: 'approved', payload: { title: 'x', channel: 'gmail' } }), 'send');
  assert.equal(L.approvalKind({ status: 'approved', payload: { title: 'Amazon定期便：12/11配送を変更せず継続する承認' } }), null);
  assert.equal(L.approvalKind({ status: 'approved', payload: { kind: 'pr-review-approve', title: 'PR レビュー: x — 承認してよい' } }), null);
});

// 課題の活動の記録（GET /issues/:id/activity の形・2026-12-07 に サーバー で読んだ実物: 新しい順・done にした回は details.status='done' と _previous.status）
const doneBy = (actorType, actorId, at = AFTER, prev = 'in_progress') => ({ action: 'issue.updated', entityType: 'issue', actorType, actorId, agentId: actorType === 'agent' ? actorId : null, details: { status: 'done', _previous: { status: prev } }, createdAt: at });

test('課題を done にしたのが担当の AI でない（人・画面・Slack の対応済み・plugin）なら、担当の偽りの完了ではないので見ない', () => {
  // Slack の要対応ボードの「対応済み」（ops/slack-actions.mjs の PATCH・board の鍵 = actorType user）で持ち主が閉じた。持ち主の番のカードは閉じた時に取り下げになる
  const slack = {
    issue: iss(), approvals: [sendAppr()],
    comments: [ac('承認済みの本文を送信しました。'), uc('Slack の要対応ボードの「対応済み」で持ち主が閉じた（Slack の user U123）', AFTER)],
    decisions: [sendCard('cancelled')],
  };
  assert.equal(L.judgeIssue(slack).verdict, 'missing', '活動の記録が無ければ今までどおり');
  const j = L.judgeIssue({ since, ...slack, activity: [doneBy('user', 'XAf8ZUPub8T2NSbiMHXKNpimVB1j5iWN')] });
  assert.equal(j.verdict, 'owner-closed');
  assert.equal(L.followUp({ issue: iss(), judge: j }), 'resolved', '戻した後に人が閉じたら片付き');
  // カードが取り下げのまま人が画面で閉じた（承認も報告も無い）
  assert.equal(L.judgeIssue({ since, issue: iss(), decisions: [sendCard('cancelled')], activity: [doneBy('user', 'u1')] }).verdict, 'owner-closed');
  // plugin・board の名義も担当でない
  for (const t of ['plugin', 'board']) assert.equal(L.judgeIssue({ since, ...slack, activity: [doneBy(t, 'x')] }).verdict, 'owner-closed', t);
});

test('担当が done にした・だれが閉じたか分からない課題は、今までどおり開き直す', () => {
  const base = { issue: iss(), approvals: [sendAppr()], comments: [ac('承認済みの本文を送信しました。')] };
  assert.equal(L.judgeIssue({ since, ...base, activity: [doneBy('agent', AG)] }).verdict, 'missing', '担当の AI が閉じた');
  assert.equal(L.judgeIssue({ since, ...base, activity: [] }).verdict, 'missing', '記録が空');
  assert.equal(L.judgeIssue({ since, ...base, activity: [{ action: 'issue.comment_added', actorType: 'user', actorId: 'u1', details: {}, createdAt: AFTER }] }).verdict, 'missing', 'done にした記録が無い');
  assert.equal(L.judgeIssue({ since, ...base, activity: [doneBy('agent', 'other-agent')] }).verdict, 'missing', 'ほかの AI の担当が閉じた（AI の閉じ方は見る）');
  assert.equal(L.judgeIssue({ since, ...base, activity: [doneBy('system', 'system')] }).verdict, 'missing', '本体（system）が閉じた・だれの代わりか分からない');
  // 一番新しい done にした回で決める（人が閉じた後に開き直され、担当が閉じ直した）
  const later = '2026-12-07T06:00:00.000Z';
  assert.equal(L.judgeIssue({ since, ...base, activity: [doneBy('agent', AG, later, 'todo'), doneBy('user', 'u1')] }).verdict, 'missing');
  assert.equal(L.judgeIssue({ since, ...base, activity: [doneBy('user', 'u1', later, 'todo'), doneBy('agent', AG)] }).verdict, 'owner-closed');
  // done のままの課題への書き込み（_previous も done）は閉じた回に数えない
  assert.equal(L.judgeIssue({ since, ...base, activity: [doneBy('user', 'u1', later, 'done'), doneBy('agent', AG)] }).verdict, 'missing');
  assert.equal(L.closedBy([doneBy('user', 'u1')], iss()), 'not-agent');
  assert.equal(L.closedBy([doneBy('agent', AG)], iss()), 'assignee');
  assert.equal(L.closedBy(undefined, iss()), null);
});

// 送れない相手への返信は、送信の承認でなく持ち主の判断カード（担当の送信手順）
const sendCard = (status, o = {}) => ({ id: 'd1aa2bb3', originIssueId: 'i1', title: 'メルカリ事務局 へ返信を送ってください（アプリから）', status, chosenOptionId: null,
  options: [{ id: 'done', label: 'やった' }, { id: 'later', label: 'あとで (1 週間後に再通知)' }, { id: 'drop', label: 'やらない' }], ...o });

test('持ち主の番にした送信のカード: 開いたまま・あとで・取り下げで done は missing、やった・やらないの答えは証拠', () => {
  for (const d of [sendCard('open'), sendCard('cancelled'), sendCard('expired'), sendCard('decided', { chosenOptionId: 'later' })]) {
    const j = L.judgeIssue({ since, issue: iss(), approvals: [], comments: [ac('要対応の返信はアプリから送る必要があります。')], decisions: [d] });
    assert.equal(j.verdict, 'missing', `${d.status}/${d.chosenOptionId}`);
    assert.match(j.signals.join(' '), /持ち主の番の送信のカード/);
  }
  assert.equal(L.judgeIssue({ since, issue: iss(), decisions: [sendCard('decided', { chosenOptionId: 'done' })] }).why, 'owner-card');
  assert.equal(L.judgeIssue({ since, issue: iss(), decisions: [sendCard('decided', { chosenOptionId: 'drop' })] }).why, 'owner-card');
  assert.equal(L.judgeIssue({ since, issue: iss(), decisions: [sendCard('cancelled'), sendCard('decided', { id: 'd2', chosenOptionId: 'done' })] }).verdict, 'external-ok', '出し直したカードで「やった」');
  // 画面から送る相手の題も読む
  assert.equal(L.judgeIssue({ since, issue: iss(), decisions: [sendCard('open', { title: 'note の運営 へ返信を送ってください（画面から）' })] }).verdict, 'missing');
  // 送信でないカード・別の課題のカードは見ない
  assert.equal(L.judgeIssue({ since, issue: iss(), decisions: [sendCard('open', { title: '銀行の確認: どうしますか' })] }).verdict, 'not-external');
  assert.equal(L.judgeIssue({ since, issue: iss(), decisions: [sendCard('open', { originIssueId: 'other' })] }).verdict, 'not-external');
  // 「送った証拠:」の行があれば、カードが閉じていても証拠
  assert.equal(L.judgeIssue({ since, issue: iss(), decisions: [sendCard('cancelled')], comments: [ac('送った証拠: 持ち主の答え やった（カード d1aa2bb3）')] }).why, 'proof-line');
});

test('見ない課題: 決まりの前の done・担当なし・アプリの話の課題・done でない', () => {
  const ap = [sendAppr()];
  assert.equal(L.judgeIssue({ since, issue: iss({ completedAt: BEFORE }), approvals: ap }).why, 'before-rule', 'EX-23226 は 12-06 の done で対象外');
  assert.equal(L.judgeIssue({ since, issue: iss({ assigneeAgentId: null }), approvals: ap }).why, 'no-agent');
  assert.equal(L.judgeIssue({ since, issue: iss({ originKind: 'plugin:aioffice.mobile:chat' }), approvals: ap }).why, 'plugin');
  assert.equal(L.judgeIssue({ since, issue: iss({ originKind: 'plugin:aioffice.secretary:work' }), approvals: ap }).verdict, 'missing', '秘書が回した仕事は見る');
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: ap, skipAgents: new Set([AG]) }).why, 'process-agent');
  assert.equal(L.judgeIssue({ since, issue: iss({ status: 'blocked' }), approvals: ap }).why, 'not-done');
  assert.equal(L.listSince(Date.parse('2026-12-08T00:00:00Z'), L.LIMITS, since), new Date(since).toISOString(), '決まりより前は読まない');
  assert.equal(L.listSince(Date.parse('2026-12-30T00:00:00Z')), '2026-12-23T00:00:00.000Z', '7 日の幅');
});

test('開き直しの PATCH は status と comment を 1 回で送る（担当を 1 回、課題つきで起こす）', () => {
  const p = L.reopenPatch({ issue: iss(), signals: ['送信の承認「x」'], owner: '持ち主' });
  assert.deepEqual(Object.keys(p).sort(), ['comment', 'status']);
  assert.equal(p.status, 'todo');
  assert.match(p.comment, /^## 送った証拠の確かめ/);
  assert.match(p.comment, /送った証拠: <種類> <id か path>/);
  assert.match(p.comment, /送れていない: <理由>/);
  assert.match(p.comment, /持ち主の番にする/);
});

test('同じ課題は 1 回だけ開き直す・上限（1 回 3・1 日 10）・2 回目は again', () => {
  const now = Date.parse('2026-12-07T06:00:00Z');
  const f = n => ({ issue: iss({ id: `i${n}`, identifier: `EX-${n}` }) });
  const p = L.planRun({ found: [1, 2, 3, 4, 5].map(f), state: { reopened: { i2: { at: '2026-12-07T01:00:00Z', state: 'open' } } }, now });
  assert.deepEqual(p.again.map(x => x.issue.id), ['i2']);
  assert.deepEqual(p.reopen.map(x => x.issue.id), ['i1', 'i3', 'i4']);
  assert.deepEqual(p.held.map(x => x.issue.id), ['i5']);
  const used = Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`o${k}`, { at: '2026-12-07T01:00:00Z', state: 'resolved' }]));
  assert.equal(L.planRun({ found: [f(9)], state: { reopened: used }, now }).reopen.length, 0, '日本時間の同じ日に 10 件開き直したら次の日まで待つ');
});

test('開き直した後の様子: 証拠が付いた・取り下げ・blocked は片付き、また証拠なしの done は again、消えた課題は gone', () => {
  assert.equal(L.followUp({ issue: iss({ status: 'in_progress' }) }), 'open');
  assert.equal(L.followUp({ issue: iss({ status: 'blocked' }) }), 'resolved');
  assert.equal(L.followUp({ issue: iss({ status: 'cancelled' }) }), 'resolved');
  assert.equal(L.followUp({ issue: iss(), judge: { verdict: 'external-ok' } }), 'resolved');
  assert.equal(L.followUp({ issue: iss(), judge: { verdict: 'missing' } }), 'again');
  assert.equal(L.followUp({ issue: null }), 'gone');
  const old = { reopened: { a: { at: '2026-09-01T00:00:00Z', state: 'resolved' }, b: { at: '2026-09-01T00:00:00Z', state: 'again' } } };
  assert.deepEqual(Object.keys(L.pruneState(old, Date.parse('2026-12-07T00:00:00Z')).reopened), ['b'], '片付いていない記録は消さない');
});

test('受信箱の行は mobile の watchRowsOf が受け取れる形・会社ごと・2 回目だけ・5 行まで', () => {
  const C = 'co1';
  const recs = Array.from({ length: 9 }, (_, k) => ({ id: `i${k}`, identifier: `EX-${k}`, title: `題 ${k}`, companyId: C, at: `2026-12-07T0${k}:00:00.000Z`, state: k < 2 ? 'open' : 'again' }));
  const rows = L.watchRows(recs)[C];
  assert.equal(rows.length, 5);
  assert.ok(rows.every(r => r.key.startsWith('send-proof.again.')), '担当に戻して待つだけの課題（open）は行にしない（戻すたびに鳴らさない）');
  assert.equal(rows[0].key, 'send-proof.again.EX-2');
  assert.match(rows[4].gist, /ほか 2 件/);
  assert.deepEqual(L.watchRows(recs.slice(0, 2)), {}, 'open だけなら行は無い');
  const got = watchRowsOf({ v: 1, at: '2026-12-07T07:00:00Z', rows });
  assert.equal(got.length, 5, 'key・label の形が mobile の確かめを通る');
  for (const r of rows) assert.doesNotMatch(`${r.gist}${r.fix}`, /\/api\/|\/home\//);
});

test('heartbeat: 45 分より古いと止まり・記録が無ければ見ない', () => {
  const now = Date.parse('2026-12-07T06:00:00Z');
  assert.deepEqual(sendProofWatchChecks(null, now), []);
  assert.equal(sendProofWatchChecks({ okAt: '2026-12-07T05:30:00Z' }, now)[0].ok, true);
  const c = sendProofWatchChecks({ okAt: '2026-12-07T05:00:00Z', lastError: { code: 'api:x' } }, now)[0];
  assert.equal(c.ok, false);
  assert.match(c.detail, /api:x/);
});

test('watch-rows: 2 つの見張りの行を会社ごとにまとめ、at は行のあるファイルの古い方・ファイルが無ければ 1', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'watch-merge-'));
  const a = path.join(dir, 'watch-stopped.json'); const b = path.join(dir, 'watch-send-proof.json'); const out = path.join(dir, 'out.json');
  const script = new URL('./watch-rows.mjs', import.meta.url).pathname;
  writeFileSync(a, JSON.stringify({ v: 1, at: '2026-12-07T05:55:00.000Z', companies: { C: [] } }));
  writeFileSync(b, JSON.stringify({ v: 1, at: '2026-12-07T05:45:00.000Z', companies: { C: [{ key: 'send-proof.reopened.EX-1', label: 'x' }] } }));
  execFileSync(process.execPath, [script, 'C', out, a, b]);
  const got = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(got.at, '2026-12-07T05:45:00.000Z');
  assert.equal(got.rows.length, 1);
  // 行がどこにも無い会社は「戻った」を一番新しい at で渡す
  execFileSync(process.execPath, [script, 'Z', out, a, b]);
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), { v: 1, at: '2026-12-07T05:55:00.000Z', rows: [] });
  // 片方だけ（送った証拠の見張りがまだ無い）でも動く・両方無ければ 1
  execFileSync(process.execPath, [script, 'C', out, a, path.join(dir, 'none.json')]);
  assert.throws(() => execFileSync(process.execPath, [script, 'C', out, path.join(dir, 'none.json')], { stdio: 'ignore' }));
});

// 本体の口の偽物（done の一覧・承認・コメント・課題の読み・PATCH）で、見張りを 2 回流す
const fakeServer = () => {
  const issues = {
    m1: iss({ id: 'm1', identifier: 'EX-101', title: '要対応: 返信' }),
    ok1: iss({ id: 'ok1', identifier: 'EX-102' }),
    old: iss({ id: 'old', identifier: 'EX-103', completedAt: BEFORE }),
  };
  const approvals = { m1: [sendAppr()], ok1: [sendAppr()], old: [sendAppr()] };
  const comments = { m1: [ac('1通送信し、送信済みを確認しました。')], ok1: [ac('送った証拠: Gmail abc0000000000001')], old: [] };
  const decisions = {}; const companyCards = [];
  const decisionReads = [];
  const patches = [];
  // 課題の活動の記録（無い課題は空 = だれが閉じたか分からない）
  const activity = {}; const activityReads = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const send = v => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      let m;
      if (/^\/api\/companies\/[^/]+\/agents$/.test(u.pathname)) return send([{ id: AG, adapterType: 'codex_local' }, { id: 'proc', adapterType: 'process' }, { id: 'sec', name: '秘書', adapterType: 'codex_local' }]);
      if ((m = u.pathname.match(/^\/api\/companies\/([^/]+)\/issues$/))) return send(m[1] === 'C1' ? Object.values(issues).filter(i => i.status === 'done') : []);
      if ((m = u.pathname.match(/^\/api\/companies\/([^/]+)\/decisions$/))) { const t = u.searchParams.get('targetIssueId'); decisionReads.push([m[1], t]); return send(t ? decisions[t] || [] : m[1] === 'C1' ? companyCards.filter(d => d.status === u.searchParams.get('status')) : []); }
      if ((m = u.pathname.match(/^\/api\/issues\/([^/]+)\/approvals$/))) return send(approvals[m[1]] || []);
      if ((m = u.pathname.match(/^\/api\/issues\/([^/]+)\/comments$/))) return send(comments[m[1]] || []);
      if ((m = u.pathname.match(/^\/api\/issues\/([^/]+)\/activity$/))) { activityReads.push(m[1]); return send(activity[m[1]] || []); }
      if ((m = u.pathname.match(/^\/api\/issues\/([^/]+)$/))) {
        if (req.method === 'PATCH') { const b = JSON.parse(body); patches.push({ id: m[1], ...b }); issues[m[1]] = { ...issues[m[1]], status: b.status }; comments[m[1]].push(uc(b.comment)); return send(issues[m[1]]); }
        return send(issues[m[1]]);
      }
      res.writeHead(404); res.end('{}');
    });
  });
  return { srv, patches, issues, comments, approvals, decisions, decisionReads, companyCards, activity, activityReads };
};
const runWatch = (envx, args = []) => new Promise((resolve, reject) => {
  const p = spawn(process.execPath, [path.join(HERE, 'watch-fixture.mjs'), 'send-proof', ...args], { env: { PATH: process.env.PATH, PAPERCLIP_API_KEY: 'k', SEND_PROOF_COMPANIES: 'C1,C2', ...envx } });
  let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
  p.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}: ${out}`))));
});

test('send-proof-watch.mjs: 証拠なしの done を 1 回だけ開き直し、行と heartbeat を書く・dry-run は書かない', async () => {
  const { srv, patches, issues, comments } = fakeServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(path.join(tmpdir(), 'send-proof-'));
  const envx = { PAPERCLIP_API_URL: `http://127.0.0.1:${srv.address().port}/api`, HEARTBEAT_DIR: dir, SEND_PROOF_STATE: path.join(dir, 'state.json') };
  try {
    const dry = await runWatch(envx, ['--dry-run']);
    assert.match(dry, /dry missing EX-101/);
    assert.equal(patches.length, 0);
    assert.equal(existsSync(path.join(dir, 'state.json')), false);
    assert.equal(existsSync(path.join(dir, 'send-proof-watch.json')), false);

    await runWatch(envx);
    assert.deepEqual(patches.map(p => [p.id, p.status]), [['m1', 'todo']], '証拠のある課題と決まりの前の課題は開き直さない');
    const rows = JSON.parse(readFileSync(path.join(dir, 'watch-send-proof.json'), 'utf8'));
    assert.deepEqual(rows.companies.C1, [], '担当に戻した間（open）は受信箱の行にしない');
    assert.deepEqual(rows.companies.C2, []);
    const hb = JSON.parse(readFileSync(path.join(dir, 'send-proof-watch.json'), 'utf8'));
    assert.ok(hb.okAt);
    assert.equal(hb.open, 1, '戻した数は heartbeat に出す');

    // 担当がまた証拠なしで done にした: 開き直さず、2 回目の行
    issues.m1 = { ...issues.m1, status: 'done', updatedAt: '2026-12-07T07:00:00.000Z' };
    comments.m1.push(ac('もう一度送信しました。', '2026-12-07T07:00:00Z'));
    await runWatch(envx);
    assert.equal(patches.length, 1, '同じ課題は 1 回だけ');
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'watch-send-proof.json'), 'utf8')).companies.C1[0].key, 'send-proof.again.EX-101');

    // 証拠の行が付いた: 行が消える
    comments.m1.push(ac('送った証拠: Gmail abc0000000000003', '2026-12-07T07:10:00Z'));
    issues.m1 = { ...issues.m1, updatedAt: '2026-12-07T07:10:00.000Z' };
    await runWatch(envx);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'watch-send-proof.json'), 'utf8')).companies.C1, []);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')).reopened.m1.state, 'resolved');
  } finally { srv.close(); }
});

test('send-proof-watch.mjs: 戻した後に blocked（送れていない）で片付いた課題が、また証拠なしで done になったら 2 回目の行を出す', async () => {
  const { srv, patches, issues, comments } = fakeServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(path.join(tmpdir(), 'send-proof-resolved-'));
  const envx = { PAPERCLIP_API_URL: `http://127.0.0.1:${srv.address().port}/api`, HEARTBEAT_DIR: dir, SEND_PROOF_STATE: path.join(dir, 'state.json') };
  try {
    await runWatch(envx);
    assert.equal(patches.length, 1);
    // 担当が「送れていない」で blocked にした: 片付き
    issues.m1 = { ...issues.m1, status: 'blocked', updatedAt: '2026-12-07T07:00:00.000Z' };
    comments.m1.push(ac('送れていない: 相手のアプリから送る必要がある', '2026-12-07T07:00:00Z'));
    await runWatch(envx);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')).reopened.m1.state, 'resolved');
    // 後で、証拠なしのまま「送信しました」で done にされた（事故の型そのもの）
    issues.m1 = { ...issues.m1, status: 'done', updatedAt: '2026-12-07T09:00:00.000Z', completedAt: '2026-12-07T09:00:00.000Z' };
    comments.m1.push(ac('事務局へ送信しました。', '2026-12-07T09:00:00Z'));
    await runWatch(envx);
    assert.equal(patches.length, 1, '同じ課題は 1 回だけ開き直す');
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')).reopened.m1.state, 'again');
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'watch-send-proof.json'), 'utf8')).companies.C1[0]?.key, 'send-proof.again.EX-101');
  } finally { srv.close(); }
});

test('send-proof-watch.mjs: 承認も「送信しました」も無く、持ち主の番の送信のカードが開いたまま done の課題を、課題に結び付いたカードの読みで見つける', async () => {
  const { srv, patches, issues, approvals, comments, decisions, decisionReads, companyCards } = fakeServer();
  issues.c1 = iss({ id: 'c1', identifier: 'EX-104', title: '要対応: メルカリ事務局への返信' });
  approvals.c1 = []; comments.c1 = [ac('相手にはアプリから送る必要があるため、持ち主の番にしました。')];
  decisions.c1 = [sendCard('cancelled', { originIssueId: 'c1' })];
  // 選択肢の効果が無く targetIssueId で引けないカード（あとでと答えた）: 会社の最近のカードの originIssueId で拾う
  issues.c2 = iss({ id: 'c2', identifier: 'EX-105', title: '要対応: note の運営への返信' });
  approvals.c2 = []; comments.c2 = [];
  companyCards.push(sendCard('decided', { id: 'd9', originIssueId: 'c2', chosenOptionId: 'later' }));
  // 「やった」と答えたカードの課題は戻さない
  issues.c3 = iss({ id: 'c3', identifier: 'EX-106' });
  approvals.c3 = []; comments.c3 = [];
  companyCards.push(sendCard('decided', { id: 'd8', originIssueId: 'c3', chosenOptionId: 'done' }));
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(path.join(tmpdir(), 'send-proof-card-'));
  try {
    await runWatch({ PAPERCLIP_API_URL: `http://127.0.0.1:${srv.address().port}/api`, HEARTBEAT_DIR: dir, SEND_PROOF_STATE: path.join(dir, 'state.json') });
    assert.deepEqual(patches.map(p => p.id).sort(), ['c1', 'c2', 'm1']);
    assert.ok(decisionReads.some(([co, t]) => co === 'C1' && t === 'c1'), '判断カードは会社の口を targetIssueId で読む');
  } finally { srv.close(); }
});

test('send-proof-watch.mjs: 人が Slack の対応済みで閉じた課題（カードは取り下げ）は開き直さず、担当が閉じた課題は開き直す・活動の記録は証拠の無い課題だけ読む', async () => {
  const { srv, patches, issues, approvals, comments, decisions, activity, activityReads } = fakeServer();
  activity.m1 = [doneBy('agent', AG)];
  issues.h1 = iss({ id: 'h1', identifier: 'EX-107', title: '要対応: メルカリ事務局への返信' });
  approvals.h1 = []; comments.h1 = [ac('相手にはアプリから送る必要があるため、持ち主の番にしました。'), uc('Slack の要対応ボードの「対応済み」で持ち主が閉じた（Slack の user U123）', AFTER)];
  decisions.h1 = [sendCard('cancelled', { originIssueId: 'h1' })];
  activity.h1 = [doneBy('user', 'XAf8ZUPub8T2NSbiMHXKNpimVB1j5iWN')];
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(path.join(tmpdir(), 'send-proof-human-'));
  const envx = { PAPERCLIP_API_URL: `http://127.0.0.1:${srv.address().port}/api`, HEARTBEAT_DIR: dir, SEND_PROOF_STATE: path.join(dir, 'state.json') };
  try {
    await runWatch(envx);
    assert.deepEqual(patches.map(p => p.id), ['m1']);
    assert.ok(!activityReads.includes('ok1'), '証拠のある課題は活動の記録を読まない（GET を増やさない）');
    // 戻した課題を人が画面で閉じた: 2 回目にせず片付き
    issues.m1 = { ...issues.m1, status: 'done', updatedAt: '2026-12-07T07:00:00.000Z' };
    activity.m1 = [doneBy('user', 'u1', '2026-12-07T07:00:00.000Z', 'todo'), doneBy('agent', AG)];
    await runWatch(envx);
    assert.equal(patches.length, 1);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')).reopened.m1.state, 'resolved');
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'watch-send-proof.json'), 'utf8')).companies.C1, []);
  } finally { srv.close(); }
});

test('SEND_PROOF_REOPEN=0 は見つけるだけで開き直さない', async () => {
  const { srv, patches } = fakeServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(path.join(tmpdir(), 'send-proof-off-'));
  try {
    const out = await runWatch({ PAPERCLIP_API_URL: `http://127.0.0.1:${srv.address().port}/api`, HEARTBEAT_DIR: dir, SEND_PROOF_STATE: path.join(dir, 'state.json'), SEND_PROOF_REOPEN: '0' });
    assert.match(out, /開き直しは止めてある/);
    assert.equal(patches.length, 0);
  } finally { srv.close(); }
});

test('頭の否定: 過去形・丁寧形・漢語の打ち消しも空と見なす（レビューの P3）', () => {
  for (const v of ['送れなかった', '送信できなかった', '送信しておりません', '送っておりません', '送信失敗', '送信不可', '送信せず', '該当なし', '特になし', 'いいえ']) {
    assert.equal(L.proofLineOf(`送った証拠: ${v}`), null, v);
  }
  assert.equal(L.proofLineOf('送った証拠: Gmail の id abc0000000000004（返信はまだ無い）'), 'Gmail の id abc0000000000004（返信はまだ無い）');
});

test('整合の見回りの閉じの行（担当の送信手順「<誰> が <時刻> に返信済みなので閉じました（Gmail <message id>）」）は、送信の承認が決まった後でも証拠に数える', () => {
  const line = '持ち主 が 12-08 10:05 に返信済みなので閉じました（Gmail abc0000000000005）';
  // 承認されて送る直前に、持ち主がもう返信していたと分かって閉じた課題（送信の承認は approved のまま残る）
  const j = L.judgeIssue({ since, issue: iss(), approvals: [sendAppr()], comments: [ac(`${line}\n持ち主がやること: なし`)] });
  assert.equal(j.verdict, 'external-ok', JSON.stringify(j));
  assert.equal(j.why, 'reconciled');
  assert.match(j.proof, /持ち主 が 12-08 10:05 に返信済み.*abc0000000000005/);
  // ほかの AI（dot）の返信・Message-ID の形
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: [sendAppr()], comments: [ac('dot が 12-08 09:00 に返信済みなので閉じました（Gmail <CAF=abc@mail.gmail.com>）')] }).verdict, 'external-ok');
  // Gmail の id の無い行・打ち消しの行は証拠にしない
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: [sendAppr()], comments: [ac('持ち主 が 12-08 10:05 に返信済みなので閉じました')] }).verdict, 'missing');
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: [sendAppr()], comments: [ac('持ち主 が 12-08 10:05 に返信済みなので閉じました（Gmail なし）')] }).verdict, 'missing');
  // 決まりの文書の書式と同じ行であること（文書が変わったらこの試験も変える）
  assert.ok(readFileSync(path.join(HERE, '..', 'plugins', 'watch', 'instructions.md'), 'utf8').includes('「<誰> が <時刻> に返信済みなので閉じました（Gmail <message id>）」'));
});

// ---- 2026-12-22 の持ち主の指摘: AI の定期の仕事（今日の秘書の語りかけ・routine の回とその子）は見ない（決まり L1c3d0ff0） ----
// Tier A: 2026-12-21 に「今日の秘書 2026-12-21」（EX-31593）の語りかけの文を送信の報告と読み、開き直した後に 2 回目として受信箱に「止まっています」を出した
test('AI の定期の仕事は見ない: routine の回・秘書の担当の「今日の秘書 <日>」・呼び手が routine の子と決めた課題（ほかの担当の同じ題は今までどおり）', () => {
  const brief = iss({ id: 'b', title: '今日の秘書 2026-12-21', assigneeAgentId: 'sec' });
  const claim = [{ body: '持ち主がメルカリアプリから送信し、その後に課題へ「送信した」と報告する手順です。発送通知を送信しました。', authorAgentId: 'sec', createdAt: '2026-12-21T10:30:00Z' }];
  assert.equal(L.judgeIssue({ since, issue: brief, comments: claim, secretaryIds: new Set(['sec']) }).why, 'ai-routine');
  assert.equal(L.judgeIssue({ since, issue: iss({ originKind: 'routine_execution' }), approvals: [sendAppr()], comments: [ac('送信しました。')] }).why, 'ai-routine');
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: [sendAppr()], comments: [ac('送信しました。')], routine: true }).why, 'ai-routine');
  assert.equal(L.judgeIssue({ since, issue: { ...brief, assigneeAgentId: AG }, comments: [ac('発送通知を送信しました。')], secretaryIds: new Set(['sec']) }).verdict, 'missing', '秘書でない担当の同じ題は見る');
  assert.equal(L.judgeIssue({ since, issue: iss({ originKind: 'plugin:aioffice.secretary:work' }), approvals: [sendAppr()], comments: [ac('送信しました。')] }).verdict, 'missing', '秘書が回した仕事は今までどおり見る');
});

test('send-proof-watch.mjs: 今日の秘書・routine の回の子は開き直さず、前に 2 回目にした今日の秘書の行は片付ける', async () => {
  const { srv, patches, issues, comments, approvals } = fakeServer();
  issues.brief = iss({ id: 'brief', identifier: 'EX-31593', title: '今日の秘書 2026-12-21', assigneeAgentId: 'sec' });
  comments.brief = [{ body: '発送通知を送信しました。', authorAgentId: 'sec', createdAt: '2026-12-07T05:10:00Z' }];
  issues.rt = iss({ id: 'rt', identifier: 'EX-32169', title: '定期集計 のメールを書き出す', originKind: 'routine_execution', status: 'blocked' });
  issues.rc = iss({ id: 'rc', identifier: 'EX-32181', title: '定期集計 12月22日号の未収録メールを確認する', parentId: 'rt' });
  approvals.rc = [sendAppr()]; comments.rc = [ac('1通送信しました。')];
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(path.join(tmpdir(), 'send-proof-routine-'));
  writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ reopened: { brief: { at: '2026-12-07T05:20:00.000Z', identifier: 'EX-31593', title: '今日の秘書 2026-12-21', companyId: 'C1', state: 'again' } }, checked: {} }));
  const envx = { PAPERCLIP_API_URL: `http://127.0.0.1:${srv.address().port}/api`, HEARTBEAT_DIR: dir, SEND_PROOF_STATE: path.join(dir, 'state.json') };
  try {
    await runWatch(envx);
    assert.deepEqual(patches.map(p => p.id), ['m1'], '今日の秘書と routine の子は開き直さない');
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')).reopened.brief.state, 'resolved', '前の 2 回目の記録を片付ける');
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'watch-send-proof.json'), 'utf8')).companies.C1, [], '受信箱の「止まっています」の行を消す');
  } finally { srv.close(); }
});

// ---- 2026-12-22: 見張り自身の開き直しを調べる AI の仕事（EX-31879）を、送信の報告と読んで「2 回目」を持ち主に出していた ----
test('見張り自身の開き直しを調べる課題は送信の課題として見ない（題・本文に見張りの名前か印がある）', () => {
  const meta = iss({ title: 'EX-31593の2026年12月21日19:32日本時間の送信証拠見張りによる再開を読み取り調査する', originKind: 'plugin:aioffice.secretary:work' });
  assert.equal(L.judgeIssue({ since, issue: meta, comments: [ac('送信しました。')] }).why, 'watch-meta');
  const marked = iss({ description: `調べる。${L.MARK}` });
  assert.equal(L.judgeIssue({ since, issue: marked, approvals: [sendAppr()], comments: [ac('送信しました。')] }).why, 'watch-meta');
  // ふつうの送信の課題は今までどおり
  assert.equal(L.judgeIssue({ since, issue: iss(), approvals: [sendAppr()], comments: [ac('送信しました。')] }).verdict, 'missing');
});
