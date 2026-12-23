// アプリのタスクボード（mock docs/mocks/mobile-board-history-rules.html の「タスクボード」）の RN に依らない部分。
// 通知 API のボードの口の呼び方（口が無い時は「まだ使えません」）・絞り込み・Kanban とリストの切り替え・状態を変える流れを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpClient } from '../apps/mobile/src/notify/http.ts';
import { createFakeClient } from '../apps/mobile/src/notify/fake.ts';
import {
  BOARD_UNAVAILABLE, COLUMNS, applyMove, closeLabel, columnCount, columns, doneText, dueText, dueThisWeek, emptyFilter, filterButton, filterSize, folded,
  listGroups, matches, moreLabel, moveStep, movedToast, noFilterNote, options, otherView, selectedChips, statusOptions, statusTitle, toggle, viewAction, visible,
} from '../apps/mobile/src/board/logic.ts';
import { backLabel, push, root, titleOf, top, withIssue } from '../apps/mobile/src/chat/nav.ts';
import { MAIN_TABS } from '../apps/mobile/src/chat/labels.ts';

const BASE = 'https://notify.example.test';
const mem = (t = null) => ({ t, async get() { return this.t; }, async set(v) { this.t = v; }, async clear() { this.t = null; } });
function setup({ routes = {}, fetch: f, ...rest } = {}) {
  const calls = [];
  const fetch = f ?? (async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method} ${u.pathname}`;
    calls.push({ key, auth: init.headers?.authorization, body: init.body ? JSON.parse(init.body) : undefined });
    const r = routes[key] ?? { status: 404, body: {} }; // 口の無いサーバーは code の無い 404
    return { status: r.status, json: async () => r.body };
  });
  return { client: createHttpClient({ baseUrl: BASE, store: mem('TOK'), fetch, openAuth: async () => null, ...rest }), calls };
}

// 今日を 2026-11-27 の昼に固定する
const NOW = new Date(2026, 10, 27, 12, 0, 0).getTime();
const issue = (o = {}) => ({ id: 'x', title: '課題', column: 'todo', labels: [], agentName: '担当', ...o });
const ISSUES = [
  issue({ id: '1', title: '予算の通知を切り分ける', column: 'doing', labels: ['費用', 'インフラ'], agentName: 'インフラ', due: '2026-11-28' }),
  issue({ id: '2', title: '契約を決める', column: 'review', labels: ['費用'], agentName: '代表', due: '2026-11-29', mine: true }),
  issue({ id: '3', title: '請求を書く', column: 'todo', labels: ['請求'], agentName: '事務', due: '2026-12-10' }),
  issue({ id: '4', title: '返事の文', column: 'review', labels: ['問い合わせ'], agentName: '窓口', mine: true }),
  issue({ id: '5', title: '下書き', column: 'back', labels: ['SNS'], agentName: '秘書', note: '差し戻し: 数字を消す' }),
  issue({ id: '6', title: '請求書を入れる', column: 'done', labels: ['請求'], agentName: '事務', doneAt: '2026-11-26T03:00:00Z' }),
];

// ---- 通知 API のボードの口（/api/v1/app/bindings/:id/issues）

test('口: 課題の一覧は GET issues を Bearer つきで読む', async () => {
  const { client, calls } = setup({ routes: { 'GET /api/v1/app/bindings/b1/issues': { status: 200, body: { issues: ISSUES, at: 'T' } } } });
  const p = await client.listIssues('b1');
  assert.equal(p.issues.length, 6); assert.equal(p.at, 'T');
  assert.equal(calls[0].auth, 'Bearer TOK');
});

test('口: 口の無いサーバー（code の無い 404）は null → 画面は「まだ使えません」。結びつけが無い 404・ほかの失敗は例外（前の画面を残す）', async () => {
  assert.equal(await setup().client.listIssues('b1'), null);
  await assert.rejects(setup({ routes: { 'GET /api/v1/app/bindings/b1/issues': { status: 404, body: { code: 'binding-not-found' } } } }).client.listIssues('b1'));
  await assert.rejects(setup({ routes: { 'GET /api/v1/app/bindings/b1/issues': { status: 500, body: {} } } }).client.listIssues('b1'));
  await assert.rejects(setup({ routes: { 'GET /api/v1/app/bindings/b1/issues': { status: 200, body: {} } } }).client.listIssues('b1'));
  assert.match(BOARD_UNAVAILABLE, /まだ使えません/);
});

test('口: サーバーの行の形をそろえる（labels は文字列の配列・agentName は文字列）。id・title・column の合わない行は落とす', async () => {
  const rows = [
    { id: 7, title: '数の id', column: 'todo', labels: ['費用', 3, null], agentName: null, mine: 'yes', due: '' },
    { id: 'a', title: 'ラベルが無い', column: 'doing' },
    { id: 'b', title: '知らない列', column: 'cancelled', labels: [], agentName: 'x' },
    { id: '', title: '空の id', column: 'todo' },
    { id: 'c', column: 'todo' },
    null, 'x',
    { id: 'd', title: '揃った行', column: 'back', labels: ['SNS'], agentName: '秘書', agentId: 'a1', note: 'n', mine: true },
  ];
  const { client } = setup({ routes: { 'GET /api/v1/app/bindings/b1/issues': { status: 200, body: { issues: rows } } } });
  const p = await client.listIssues('b1');
  assert.deepEqual(p.issues, [
    { id: '7', title: '数の id', column: 'todo', labels: ['費用'], agentName: '' },
    { id: 'a', title: 'ラベルが無い', column: 'doing', labels: [], agentName: '' },
    { id: 'd', title: '揃った行', column: 'back', labels: ['SNS'], agentName: '秘書', agentId: 'a1', note: 'n', mine: true },
  ]);
  // そろえた行は絞り込みと列の計算で例外にならない
  assert.doesNotThrow(() => { for (const g of ['quick', 'st', 'lab', 'who']) options(p.issues, emptyFilter(), g, NOW); columns(p.issues, emptyFilter()); });
});

test('口: 状態を変えるのは POST issues/:id/move { to }。200 は反映済み・202 は反映待ち', async () => {
  const a = setup({ routes: { 'POST /api/v1/app/bindings/b1/issues/i%201/move': { status: 200, body: {} } } });
  assert.deepEqual(await a.client.moveIssue('b1', 'i 1', 'review'), { ok: true, applied: true });
  assert.deepEqual(a.calls[0].body, { to: 'review' });
  const b = setup({ routes: { 'POST /api/v1/app/bindings/b1/issues/i1/move': { status: 202, body: {} } } });
  assert.deepEqual(await b.client.moveIssue('b1', 'i1', 'back'), { ok: true, applied: false });
});

test('口: 状態を変える失敗は例外にせず画面に出す文を返す（口が無い・担当がいない・止める条件・通信）', async () => {
  assert.deepEqual(await setup().client.moveIssue('b1', 'i1', 'done'), { ok: false, message: BOARD_UNAVAILABLE });
  const r = (code, status = 422) => setup({ routes: { 'POST /api/v1/app/bindings/b1/issues/i1/move': { status, body: { code } } } }).client.moveIssue('b1', 'i1', 'doing');
  assert.match((await r('need-owner')).message, /担当のいない課題は進行中にできません/);
  assert.match((await r('blocked-rule')).message, /止めている課題か承認が要ります/);
  assert.match((await r('issue-not-found', 404)).message, /この課題は見つかりません/);
  assert.match((await r('other', 500)).message, /状態を変えられませんでした（500）/);
  const net = setup({ fetch: async () => { throw new TypeError('Network request failed'); } });
  assert.match((await net.client.moveIssue('b1', 'i1', 'done')).message, /通信できませんでした/);
});

// ---- 下のタブ・画面の行き来

test('下のタブの 3 つ目は「🗓️ 予定とタスク」。今のボードは会社のタブの中にあり、題は「タスクボード」、札を開くと「課題」（戻るは ‹ タスクボード）', () => {
  assert.deepEqual(MAIN_TABS[2], { id: 'tasks', icon: '🗓️', label: '予定とタスク' });
  assert.ok(!MAIN_TABS.some(t => t.id === 'board'));
  const s = push(root('board'), { name: 'issue', issue: ISSUES[0] });
  assert.equal(titleOf(root('board')[0]), 'タスクボード');
  assert.equal(titleOf(top(s)), '課題');
  assert.equal(backLabel(s), '‹ タスクボード');
  // 課題の画面で状態を変えたら開いている課題を差し替える。別の課題・別の画面には触らない
  const moved = { ...ISSUES[0], column: 'review' };
  assert.equal(top(withIssue(s, moved)).issue.column, 'review');
  assert.equal(withIssue(s, { ...moved, id: 'other' }), s);
  assert.equal(withIssue(root('board'), moved).length, 1);
});

// ---- 切り替え

test('切り替え: Kanban の時は右上が「☰ リスト」、リストの時は「▦ Kanban」', () => {
  assert.equal(viewAction('kanban'), '☰ リスト');
  assert.equal(viewAction('list'), '▦ Kanban');
  assert.equal(otherView('kanban'), 'list'); assert.equal(otherView('list'), 'kanban');
});

test('列: 6 つの列を mock の順で出し、札の無い列は細くたたむ。リストは札のある列だけ。完了の数は「直近 7 日」', () => {
  assert.deepEqual(COLUMNS.map(c => c.label), ['未着手', '進行中', '確認待ち', '差し戻し', '止まっている', '完了']);
  const cols = columns(ISSUES, emptyFilter());
  assert.deepEqual(cols.filter(c => c.thin).map(c => c.key), ['blocked']);
  assert.deepEqual(listGroups(cols).map(c => c.key), ['todo', 'doing', 'review', 'back', 'done']);
  assert.equal(columnCount(cols.find(c => c.key === 'done')), '1・直近 7 日');
  assert.equal(columnCount(cols.find(c => c.key === 'review')), '2');
  // 状態で絞った時はその列だけ
  assert.deepEqual(columns(ISSUES, toggle(emptyFilter(), 'st', 'review')).map(c => c.key), ['review']);
});

test('札の文字: 期限・完了の日', () => {
  assert.equal(dueText(ISSUES[0]), '期限 11/28');
  assert.equal(dueText(ISSUES[3]), null);
  assert.equal(doneText(ISSUES[5]), '11/26 完了');
});

// ---- 絞り込み

test('絞り込み: 1 行にたたんだ時は「絞り込み ▾」と、選んだ物だけのチップ。何も選んでいない時は枚数', () => {
  let f = emptyFilter();
  assert.equal(filterButton(false, filterSize(f)), '絞り込み ▾');
  assert.deepEqual(selectedChips(f), []);
  assert.equal(noFilterNote(visible(ISSUES, f, NOW).length), '絞り込みなし・6 枚');
  f = toggle(toggle(f, 'quick', 'mine'), 'lab', '費用');
  assert.equal(filterButton(true, filterSize(f)), '絞り込み ▴ 2');
  assert.deepEqual(selectedChips(f).map(c => c.label), ['自分が決める', '費用']);
  // チップの × で外す（もう一度押すと外れる）
  assert.deepEqual(selectedChips(toggle(f, 'lab', '費用')).map(c => c.label), ['自分が決める']);
  assert.equal(closeLabel(visible(ISSUES, f, NOW).length), '閉じる（1 枚）');
});

test('絞り込み: 同じ種類の中は「どれか」、種類の間は「どれも」、すぐ絞るの 2 つは「どれも」', () => {
  const ids = f => visible(ISSUES, f, NOW).map(x => x.id);
  assert.deepEqual(ids(toggle(toggle(emptyFilter(), 'lab', '請求'), 'lab', 'SNS')), ['3', '5', '6']);
  assert.deepEqual(ids(toggle(toggle(emptyFilter(), 'lab', '費用'), 'who', '代表')), ['2']);
  assert.deepEqual(ids(toggle(emptyFilter(), 'quick', 'mine')), ['2', '4']);
  assert.deepEqual(ids(toggle(emptyFilter(), 'quick', 'week')), ['1', '2']); // 12-10 は来週より後
  assert.deepEqual(ids(toggle(toggle(emptyFilter(), 'quick', 'mine'), 'quick', 'week')), ['2']);
});

test('今週が期限: 今日から 6 日後まで（過ぎた物を含む）。完了と期限の無い物は入れない', () => {
  assert.equal(dueThisWeek(issue({ due: '2026-12-03' }), NOW), true);
  assert.equal(dueThisWeek(issue({ due: '2026-12-04' }), NOW), false);
  assert.equal(dueThisWeek(issue({ due: '2026-11-20' }), NOW), true);
  assert.equal(dueThisWeek(issue({ due: '2026-11-28', column: 'done' }), NOW), false);
  assert.equal(dueThisWeek(issue(), NOW), false);
});

test('今日動いた: JST 当日 00:00〜23:59 の updatedAt かコメント createdAt を今日と見る（日跨ぎの境界・両方・どちらか・どちらも無し)', async () => {
  const { isTodayJst, updatedToday } = await import('../apps/mobile/src/board/logic.ts');
  // NOW を JST 当日の昼に固定して判定する（2026-11-27 の昼・JST は UTC+9）
  const noon = Date.UTC(2026, 10, 27, 3, 0, 0); // 2026-11-27 12:00 JST
  // JST 当日の境界: 00:00 JST（= 前日 15:00 UTC）は今日・23:59 JST は今日・前日 23:59 JST は今日でない
  assert.equal(isTodayJst('2026-11-27T00:00:00+09:00', noon), true);
  assert.equal(isTodayJst('2026-11-27T23:59:00+09:00', noon), true);
  assert.equal(isTodayJst('2026-11-26T23:59:00+09:00', noon), false); // 日跨ぎの直前は今日でない
  assert.equal(isTodayJst('2026-11-28T00:00:00+09:00', noon), false); // 日跨ぎの直後も今日でない
  // UTC 表記でも JST の日で見る: 2026-11-26T15:00:00Z = 2026-11-27 00:00 JST は今日
  assert.equal(isTodayJst('2026-11-26T15:00:00Z', noon), true);
  assert.equal(isTodayJst('2026-11-26T14:59:00Z', noon), false);
  assert.equal(isTodayJst(undefined, noon), false);
  assert.equal(isTodayJst('こわれた', noon), false);
  // updatedToday: 状態が今日変わった（updatedAt）／今日コメント（recent）／両方／どちらも無し
  assert.equal(updatedToday(issue({ updatedAt: '2026-11-27T01:00:00Z' }), noon), true); // 10:00 JST
  assert.equal(updatedToday(issue({ recent: [{ author: '担当', at: '2026-11-27T02:00:00Z', text: 'x' }] }), noon), true);
  assert.equal(updatedToday(issue({ updatedAt: '2026-11-27T01:00:00Z', recent: [{ author: '担当', at: '2026-11-27T02:00:00Z', text: 'x' }] }), noon), true);
  assert.equal(updatedToday(issue({ updatedAt: '2026-11-25T01:00:00Z', recent: [{ author: '担当', at: '2026-11-26T02:00:00Z', text: 'x' }] }), noon), false);
  assert.equal(updatedToday(issue(), noon), false);
  // 絞り込みの「今日動いた」で今日の課題だけ残る
  const xs = [issue({ id: 'a', updatedAt: '2026-11-27T01:00:00Z' }), issue({ id: 'b', recent: [{ author: '担当', at: '2026-11-27T02:00:00Z', text: 'x' }] }), issue({ id: 'c', updatedAt: '2026-11-20T01:00:00Z' })];
  assert.deepEqual(visible(xs, toggle(emptyFilter(), 'quick', 'today'), noon).map(x => x.id), ['a', 'b']);
});

test('絞り込みの中: 数の少ない物から並べ、0 の物は出さない。数は押した後の数（自分の種類は外して数える）', () => {
  const f = emptyFilter();
  const lab = options(ISSUES, f, 'lab', NOW);
  assert.deepEqual(lab.map(o => [o.label, o.n]), [['インフラ', 1], ['問い合わせ', 1], ['SNS', 1], ['費用', 2], ['請求', 2]]);
  // 状態は 0 の「止まっている」を出さない
  assert.equal(options(ISSUES, f, 'st', NOW).some(o => o.v === 'blocked'), false);
  // ラベルで「費用」を選ぶと、担当の数は費用の課題だけで数える。ラベルの数は自分の種類を外すので変わらない
  const f2 = toggle(f, 'lab', '費用');
  assert.deepEqual(options(ISSUES, f2, 'who', NOW).map(o => [o.label, o.n]), [['インフラ', 1], ['代表', 1]]);
  assert.deepEqual(options(ISSUES, f2, 'lab', NOW).map(o => o.n), lab.map(o => o.n));
  assert.equal(options(ISSUES, f2, 'lab', NOW).find(o => o.v === '費用').on, true);
  // 選んでいる物は 0 になっても残す（外せるように）
  const f3 = toggle(toggle(f, 'who', '窓口'), 'lab', 'SNS');
  const who = options(ISSUES, f3, 'who', NOW);
  assert.deepEqual(who.map(o => [o.label, o.n, o.on]), [['窓口', 0, true], ['秘書', 1, false]]);
  // すぐ絞る
  assert.deepEqual(options(ISSUES, f, 'quick', NOW).map(o => [o.label, o.n]), [['自分が決める', 2], ['今週が期限', 2]]);
  assert.equal(matches(ISSUES[1], toggle(f, 'quick', 'mine'), NOW), true);
});

test('絞り込みの中: 1 つの種類は 6 つまで出し、多い時は「ほか n」で開く・「少なく出す」で戻す', () => {
  const os = Array.from({ length: 9 }, (_, i) => ({ v: `l${i}`, label: `l${i}`, n: i + 1, on: false }));
  assert.equal(folded(os, false).shown.length, 6); assert.equal(folded(os, false).rest, 3);
  assert.equal(moreLabel(false, 3), 'ほか 3');
  assert.equal(folded(os, true).shown.length, 9); assert.equal(moreLabel(true, 0), '少なく出す');
  assert.equal(folded(os.slice(0, 4), false).rest, 0);
});

// ---- 状態を変える流れ

test('長押しの選択: 6 つの状態・今の状態に印・差し戻しは「未着手＋差し戻しのラベル」', () => {
  const x = ISSUES[1];
  assert.equal(statusTitle(x), '状態を変える（今は 確認待ち）');
  const os = statusOptions(x);
  assert.deepEqual(os.map(o => o.label), COLUMNS.map(c => c.label));
  assert.deepEqual(os.filter(o => o.current).map(o => [o.key, o.note]), [['review', '今の状態']]);
  assert.equal(os.find(o => o.key === 'back').note, '未着手＋差し戻しのラベル');
});

test('状態を変える: 同じ状態は送らずに知らせる。送れたら知らせ、手元の札も列を移す', () => {
  const x = ISSUES[0];
  assert.deepEqual(moveStep(x, 'doing'), { send: false, toast: '状態は変わっていません' });
  assert.deepEqual(moveStep(x, 'review'), { send: true });
  assert.equal(movedToast(x, 'review', true), '「予算の通知を切り分ける」を確認待ちにしました');
  assert.match(movedToast(x, 'review', false), /確認待ちにするよう送りました/);
  const after = applyMove(ISSUES, '1', 'done', NOW);
  assert.equal(after.find(i => i.id === '1').column, 'done');
  assert.ok(after.find(i => i.id === '1').doneAt);
  assert.equal(after.find(i => i.id === '2'), ISSUES[1]); // ほかの札はそのまま
  assert.equal(columns(after, emptyFilter()).find(c => c.key === 'doing').thin, true);
});

test('fake: 断りは Web の moveRefusal と同じ（止まっているは担当がいても断る・人が担当の課題は進行中にできる）', async () => {
  const c = createFakeClient();
  const { issues } = await c.listIssues('b1');
  for (const x of issues.filter(i => i.column !== 'blocked')) {
    assert.equal((await c.moveIssue('b1', x.id, 'blocked')).ok, false, x.id);
  }
  const human = issues.find(i => i.assigneeUserId && !i.agentId && i.column !== 'doing');
  assert.ok(human, '人が担当の見本がある');
  assert.deepEqual(await c.moveIssue('b1', human.id, 'doing'), { ok: true, applied: true });
});

test('fake: ボードが動く（読む → 状態を変える → 読み直すと移っている・担当のいない課題は進行中にできない）。口が無い見本は null', async () => {
  const c = createFakeClient();
  const p = await c.listIssues('b1');
  assert.ok(p.issues.length >= 10);
  for (const col of COLUMNS) assert.ok(p.issues.some(x => x.column === col.key), col.key);
  const x = p.issues.find(i => i.column === 'todo' && i.agentId);
  assert.deepEqual(await c.moveIssue('b1', x.id, 'review'), { ok: true, applied: true });
  assert.equal((await c.listIssues('b1')).issues.find(i => i.id === x.id).column, 'review');
  const noOwner = p.issues.find(i => !i.agentId && i.column !== 'doing');
  assert.equal((await c.moveIssue('b1', noOwner.id, 'doing')).ok, false);
  // 止まっているへは Web の moveRefusal と同じく必ず断る（blocked-rule）
  assert.match((await c.moveIssue('b1', x.id, 'blocked')).message, /止めている課題か承認が要ります/);
  const off = createFakeClient({ board: false });
  assert.equal(await off.listIssues('b1'), null);
  assert.deepEqual(await off.moveIssue('b1', 'i1', 'done'), { ok: false, message: BOARD_UNAVAILABLE });
});
