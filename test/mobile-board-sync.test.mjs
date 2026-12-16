// スマホのタスクボードの写しと状態の変更の中継（plugins/mobile/src/board-sync.mjs）の試験。
// 通知 API の口の形は mobile-board（PUT /plugin/bindings/:b/issues・GET /plugin/issue-moves?status=pending・POST /plugin/issue-moves/:id/result）
// 偽の本体（判断の key で読む口）と偽の通知 API で、写しの形・送る時・変更の反映と結果を確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardIssueOf, boardOf, createBoardSync, boardHash, BOARD_MAX_ISSUES, BOARD_MAX_BYTES, MOVE_TTL_MS, BOARD_RESEND_MS, REJECT_NAMES } from '../plugins/mobile/src/board-sync.mjs';
import { createNotifyClient, NOTIFY_API } from '../plugins/mobile/src/notify-client.mjs';
import { createDecisionsClient, DECISION_PATHS } from '../plugins/mobile/src/decisions-client.mjs';
import { boardWithin } from '../plugins/mobile/src/worker.mjs';
import { toIssue } from '../apps/mobile/src/notify/http.ts';

const NOW = Date.parse('2026-11-30T03:00:00Z');
const CO = 'co1';
const REJECT = { id: 'lb-back', name: REJECT_NAMES[1] };
const LABELS = [REJECT, { id: 'lb-1', name: '請求' }];
const day = n => new Date(NOW - n * 86400000).toISOString();
const issue = (id, status, extra = {}) => ({ id, companyId: CO, identifier: `T-${id}`, title: `課題 ${id}`, status, labelIds: [], assigneeAgentId: null, assigneeUserId: null, updatedAt: day(1), completedAt: null, ...extra });
// 通知 API の zod（mobile-board.ts の issueSchema・putBoardBodySchema）と同じ確かめ
const COLS = ['todo', 'doing', 'review', 'back', 'blocked', 'done'];
const ID = /^[A-Za-z0-9_.:-]{1,200}$/;
function zodOk(body) {
  assert.ok(Array.isArray(body.issues) && body.issues.length <= 1000);
  for (const x of body.issues) {
    assert.match(x.id, ID);
    assert.ok(typeof x.title === 'string' && x.title.length >= 1 && x.title.length <= 500);
    assert.ok(COLS.includes(x.column));
    assert.ok(Array.isArray(x.labels) && x.labels.length <= 50 && x.labels.every(l => l.length >= 1 && l.length <= 200));
    assert.ok(typeof x.agentName === 'string' && x.agentName.length <= 200);
    if (x.agentId !== undefined) assert.match(x.agentId, ID);
    if (x.assigneeUserId !== undefined) assert.match(x.assigneeUserId, ID);
    for (const k of ['doneAt', 'updatedAt']) if (x[k] !== undefined) assert.ok(Number.isFinite(Date.parse(x[k])));
    if (x.url !== undefined) assert.ok(x.url.length <= 1000);
    if (x.mine !== undefined) assert.equal(x.mine, true);
    // body・recent は 0.10.3 で足した欄（通知 API が受け付ける版までは通知 API の側で捨てられる・README）
    const known = new Set(['id', 'title', 'column', 'labels', 'agentId', 'agentName', 'assigneeUserId', 'due', 'mine', 'note', 'doneAt', 'updatedAt', 'url', 'body', 'recent']);
    if (x.body !== undefined) assert.ok(typeof x.body === 'string' && [...x.body].length <= 2000);
    if (x.recent !== undefined) assert.ok(Array.isArray(x.recent) && x.recent.length <= 3 && x.recent.every(c => typeof c.author === 'string' && typeof c.text === 'string' && [...c.text].length <= 200));
    assert.ok(Object.keys(x).every(k => known.has(k)), Object.keys(x).join(','));
    assert.ok(toIssue(x), 'アプリが描ける形');
  }
  assert.ok(Buffer.byteLength(JSON.stringify(body), 'utf8') <= 200 * 1024);
}

test('列は Web のボードと同じ決まり: 差し戻しのラベルの未着手は back・取り下げと 7 日より古い完了は出さない', () => {
  const opts = { rejectLabelId: REJECT.id, now: NOW };
  assert.equal(boardIssueOf(issue('a', 'todo'), opts).column, 'todo');
  assert.equal(boardIssueOf(issue('b', 'backlog', { labelIds: [REJECT.id] }), opts).column, 'back');
  assert.equal(boardIssueOf(issue('c', 'in_progress'), opts).column, 'doing');
  assert.equal(boardIssueOf(issue('d', 'in_review'), opts).column, 'review');
  assert.equal(boardIssueOf(issue('e', 'blocked'), opts).column, 'blocked');
  assert.equal(boardIssueOf(issue('f', 'done', { completedAt: day(2) }), opts).column, 'done');
  assert.equal(boardIssueOf(issue('f', 'done', { completedAt: day(2) }), opts).doneAt, day(2));
  assert.equal(boardIssueOf(issue('g', 'done', { completedAt: day(8) }), opts), null);
  assert.equal(boardIssueOf(issue('h', 'cancelled'), opts), null);
  assert.equal(boardIssueOf(issue('bad id', 'todo'), opts), null); // 通知 API の id の形に合わない物は送らない
});

test('アプリだけ: 担当の居ない backlog（置き場）と plugin の内部の課題の完了は写しに入れない（2026-12-07 ボードが減らない件）', () => {
  const opts = { rejectLabelId: REJECT.id, now: NOW };
  // 置き場: 担当（AI も人も）の居ない backlog は出さない。担当が付けば出る。差し戻した物は出す。todo は担当が無くても出す
  assert.equal(boardIssueOf(issue('p1', 'backlog'), opts), null);
  assert.equal(boardIssueOf(issue('p2', 'backlog', { assigneeAgentId: 'ag1' }), opts).column, 'todo');
  assert.equal(boardIssueOf(issue('p3', 'backlog', { assigneeUserId: 'u1' }), opts).column, 'todo');
  assert.equal(boardIssueOf(issue('p4', 'backlog', { labelIds: [REJECT.id] }), opts).column, 'back');
  assert.equal(boardIssueOf(issue('p5', 'todo'), opts).column, 'todo');
  // 内部の課題: 完了だけ出さない。閉じていない間（止まった時を含む）は出す
  for (const k of ['plugin:aioffice.mobile:judge', 'plugin:aioffice.secretary:round', 'plugin:aioffice.secretary:notice']) {
    assert.equal(boardIssueOf(issue('i1', 'done', { originKind: k, completedAt: day(1) }), opts), null, k);
    assert.equal(boardIssueOf(issue('i2', 'blocked', { originKind: k }), opts).column, 'blocked', k);
    assert.equal(boardIssueOf(issue('i3', 'in_progress', { originKind: k }), opts).column, 'doing', k);
  }
  // 持ち主の頼み・答えから生まれた課題の完了は出す
  for (const k of ['manual', 'plugin:aioffice.mobile:chat', 'plugin:aioffice.secretary:proposal', 'plugin:aioffice.secretary:work', undefined]) {
    assert.equal(boardIssueOf(issue('o1', 'done', { originKind: k, completedAt: day(1) }), opts).column, 'done', String(k));
  }
  // 写しの全体からも落ちる
  const out = boardOf([issue('p1', 'backlog'), issue('t1', 'todo'), issue('i1', 'done', { originKind: 'plugin:aioffice.mobile:judge', completedAt: day(1) }), issue('d1', 'done', { completedAt: day(1) })], opts);
  assert.deepEqual(out.map(x => x.id), ['t1', 'd1']);
});

test('1 件の形: ラベルは名前（差し戻しは列で分かるので外す）・担当の名前・自分が決める・Web の課題のページ', () => {
  const names = { [REJECT.id]: REJECT.name, 'lb-1': '請求' };
  const x = boardIssueOf(issue('a', 'in_review', { labelIds: ['lb-1', REJECT.id, 'lb-x'], assigneeAgentId: 'ag1' }), { rejectLabelId: REJECT.id, userId: 'u1', labelTitle: id => names[id], agentName: id => (id === 'ag1' ? '経理' : ''), urlBase: 'https://pc.example/T', now: NOW });
  assert.deepEqual(x, { id: 'a', title: '課題 a', column: 'review', labels: ['請求'], agentId: 'ag1', agentName: '経理', mine: true, updatedAt: day(1), url: 'https://pc.example/T/issues/T-a' });
  // 人の担当が別の人の確認待ちは「自分が決める」にしない・見る本人が担当なら自分が決める
  assert.equal(boardIssueOf(issue('b', 'in_review', { assigneeUserId: 'u2' }), { userId: 'u1', now: NOW }).mine, undefined);
  assert.equal(boardIssueOf(issue('b', 'in_review', { assigneeUserId: 'u1' }), { userId: 'u1', now: NOW }).mine, true);
  assert.equal(boardIssueOf(issue('c', 'todo'), { userId: 'u1', now: NOW }).mine, undefined);
  // 題が空の課題は識別子・長い題は 500 字まで
  assert.equal(boardIssueOf(issue('d', 'todo', { title: '  ' }), { now: NOW }).title, 'T-d');
  assert.equal(boardIssueOf(issue('e', 'todo', { title: 'あ'.repeat(600) }), { now: NOW }).title.length, 500);
  // URL の頭が無い会社（hostUrl の設定が無い）は url を付けない
  assert.equal(boardIssueOf(issue('f', 'todo'), { now: NOW }).url, undefined);
});

test('写しの全体: 閉じていない物が先・完了は後。上限（1000 件・大きさ）を超えたら古い完了から落とす。通知 API の zod とアプリの形に合う', () => {
  const many = [];
  for (let i = 0; i < 900; i++) many.push(issue(`o${i}`, 'todo', { updatedAt: new Date(NOW - i * 60000).toISOString() }));
  for (let i = 0; i < 300; i++) many.push(issue(`d${i}`, 'done', { completedAt: new Date(NOW - i * 60000).toISOString() }));
  const out = boardOf(many, { now: NOW });
  assert.equal(out.length, BOARD_MAX_ISSUES);
  assert.equal(out[0].id, 'o0');
  assert.equal(out[899].id, 'o899');
  assert.equal(out[900].id, 'd0'); // 新しく片付いた完了が残り、古い完了が落ちる
  assert.equal(out[999].id, 'd99');
  zodOk({ issues: out });
  // 大きさ: 長い題で 200KB を超える分は後ろから落とす
  const big = Array.from({ length: 800 }, (_, i) => issue(`b${i}`, 'todo', { title: 'あ'.repeat(400), updatedAt: new Date(NOW - i * 60000).toISOString() }));
  const cut = boardOf(big, { now: NOW });
  assert.ok(cut.length < 800 && cut.length > 0);
  assert.ok(Buffer.byteLength(JSON.stringify({ issues: cut }), 'utf8') <= BOARD_MAX_BYTES);
  zodOk({ issues: cut });
  // 同じ id は 1 つ
  assert.equal(boardOf([issue('x', 'todo'), issue('x', 'todo')], { now: NOW }).length, 1);
});

// ---- 定期の処理（写しを送る・変更を反映する） ----

function setup({ bindings, keys, members: given = ['u1', 'u2'] } = {}) {
  let members = given ?? null;
  const clock = { t: NOW };
  const state = new Map();
  const k = x => `${x.scopeKind}|${x.scopeId}|${x.namespace}|${x.stateKey}`;
  const set = (key, v) => state.set(`company|${CO}|mobile|${key}`, structuredClone(v));
  set('bindings', bindings ?? { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u2', status: 'active' } });
  set('decisionKeys', keys ?? { u1: { key: 'key-u1', expiresAt: new Date(NOW + 86400000).toISOString() }, u2: { key: null, reason: 'expired' } });
  const w = { issues: [issue('i1', 'todo', { assigneeAgentId: 'ag1' }), issue('i2', 'in_progress', { assigneeAgentId: 'ag1' }), issue('i3', 'todo', { labelIds: [REJECT.id] })], labels: [...LABELS], reads: [], patches: [], failRead: null, failPatch: null };
  const dc = {
    boardIssues: async (companyId, doneSince, key) => { w.reads.push(['issues', companyId, doneSince, key]); if (w.failRead) throw w.failRead; return structuredClone(w.issues); },
    labels: async (companyId, key) => { w.reads.push(['labels', companyId, key]); return structuredClone(w.labels); },
    issue: async (id, key) => { w.reads.push(['issue', id, key]); if (w.failRead) throw w.failRead; const x = w.issues.find(i => i.id === id); if (!x) throw Object.assign(new Error('nf'), { status: 404 }); return structuredClone(x); },
    boardMove: async (id, patch, key) => { if (w.failPatch) throw w.failPatch; w.patches.push([id, patch, key]); const x = w.issues.find(i => i.id === id); Object.assign(x, patch, { updatedAt: new Date(NOW).toISOString() }); return x; },
  };
  const n = { puts: [], moves: [], results: [], seq: [], failPut: null };
  const notify = {
    putIssues: async (bid, body) => { if (n.failPut) throw n.failPut; n.puts.push([bid, structuredClone(body)]); n.seq.push(`put:${bid}`); return { ok: true }; },
    listIssueMoves: async () => n.moves.filter(m => !n.results.some(r => r[0] === m.id)),
    reportIssueMove: async (id, r) => { n.results.push([id, r]); n.seq.push(`result:${id}`); return { ok: true }; },
  };
  const logs = [];
  const ctx = {
    state: { get: async x => structuredClone(state.get(k(x))), set: async (x, v) => { state.set(k(x), structuredClone(v)); } },
    access: { members: { list: async () => { if (!members) throw new Error('members down'); return members.map(u => ({ principalType: 'user', principalId: u, status: 'active' })); } } },
    agents: { list: async () => [{ id: 'ag1', name: '経理' }] },
    logger: { warn: (m, meta) => logs.push(JSON.stringify([m, meta])) },
  };
  const board = createBoardSync({ ctx, notifyFor: async () => notify, decisionsFor: async () => dc, urlBaseFor: async () => 'https://pc.example/T', now: () => clock.t });
  return { board, w, n, logs, clock, dc, ctx, membersOk: () => { members = ['u1', 'u2']; }, state: key => state.get(`company|${CO}|mobile|${key}`), set };
}

test('写し: 判断の key のある結びつけにだけ、本人の名義で読んで送る。中身が同じ回は送らない・変わったら送る', async () => {
  const s = setup();
  const r1 = await s.board.sync(CO);
  assert.deepEqual(r1, { ok: true, put: 1, same: 0, noKey: 1, failed: 0 });
  assert.deepEqual(s.n.puts.map(p => p[0]), ['b1']); // b2 は key が無い（送らない＝アプリは「まだ使えません」のまま）
  const body = s.n.puts[0][1];
  zodOk(body);
  assert.deepEqual(body.issues.map(x => [x.id, x.column]).sort(), [['i1', 'todo'], ['i2', 'doing'], ['i3', 'back']]);
  assert.equal(body.issues.find(x => x.id === 'i1').agentName, '経理');
  assert.ok(s.w.reads.every(r => r[r.length - 1] === 'key-u1')); // 本人の key で読む
  assert.equal(s.w.reads.find(r => r[0] === 'issues')[2], new Date(NOW - 7 * 86400000).toISOString()); // 完了は直近 7 日
  assert.deepEqual(s.state('boardSent').b1, { h: boardHash(body.issues), at: NOW });
  // 同じ中身: 送らない
  assert.equal((await s.board.sync(CO)).put, 0);
  assert.equal(s.n.puts.length, 1);
  // 同じ中身でも 6 時間を過ぎたら送り直す（通知 API の側で写しが消えた時の安全網）
  s.clock.t = NOW + BOARD_RESEND_MS - 1;
  assert.equal((await s.board.sync(CO)).put, 0);
  s.clock.t = NOW + BOARD_RESEND_MS;
  assert.equal((await s.board.sync(CO)).put, 1);
  s.n.puts.pop(); s.clock.t = NOW;
  // 前の版の覚え（hash の文字だけ）は 1 回送り直す
  s.set('boardSent', { b1: boardHash(body.issues) });
  assert.equal((await s.board.sync(CO)).put, 1);
  s.n.puts.pop();
  // 変わった: 送る
  s.w.issues.push(issue('i4', 'in_review'));
  assert.equal((await s.board.sync(CO)).put, 1);
  assert.equal(s.n.puts[1][1].issues.find(x => x.id === 'i4').mine, true);
});

test('写し: 外れた結びつけ・key を失った人の覚えを捨てる。送れなかった回は覚えず次の回に送り直す。読めない回は送らない', async () => {
  const s = setup();
  await s.board.sync(CO);
  // 通知 API が断った（結びつけが外れた等）: 覚えを捨てる
  s.w.issues.push(issue('i9', 'todo'));
  s.n.failPut = Object.assign(new Error('gone'), { status: 410 });
  assert.equal((await s.board.sync(CO)).failed, 1);
  assert.equal(s.state('boardSent').b1, undefined);
  s.n.failPut = null;
  assert.equal((await s.board.sync(CO)).put, 1);
  // 本体が読めない回: 送らず、前の覚えのまま
  s.w.issues.push(issue('i10', 'todo'));
  s.w.failRead = Object.assign(new Error('down'), { status: 503 });
  const before = s.state('boardSent').b1;
  assert.equal((await s.board.sync(CO)).failed, 1);
  assert.equal(s.state('boardSent').b1, before);
  s.w.failRead = null;
  // 結びつけが外れた・key が切れた: 覚えを捨てる（次の poll は変更を取りに行かない）
  s.set('bindings', { b1: { userId: 'u1', status: 'revoked' } });
  await s.board.sync(CO);
  assert.deepEqual(s.state('boardSent'), {});
  assert.deepEqual(await s.board.poll(CO), { polled: false, applied: 0, refused: 0, skipped: 0, retry: 0 });
  assert.ok(!s.logs.join('\n').includes('key-u1')); // key をログに出さない
});

test('写し: 同じ人の結びつけが 2 つある時は 1 回だけ読み、両方へ送る', async () => {
  const s = setup({ bindings: { b1: { userId: 'u1', status: 'active' }, b3: { userId: 'u1', status: 'active' } } });
  await s.board.sync(CO);
  assert.deepEqual(s.n.puts.map(p => p[0]).sort(), ['b1', 'b3']);
  assert.equal(s.w.reads.filter(r => r[0] === 'issues').length, 1);
});

const move = (id, extra = {}) => ({ id, bindingId: 'b1', issueId: 'i1', to: 'review', requestedAt: new Date(NOW - 60000).toISOString(), ...extra });

test('変更: 押した本人の key で本体に反映し、写しを送り直してから結果を返す（back は未着手＋差し戻しのラベル）', async () => {
  const s = setup();
  await s.board.sync(CO);
  s.n.moves.push(move('m1'), move('m2', { issueId: 'i2', to: 'back' }));
  const r = await s.board.poll(CO);
  assert.deepEqual(r, { polled: true, applied: 2, refused: 0, skipped: 0, retry: 0 });
  assert.deepEqual(s.w.patches, [['i1', { status: 'in_review' }, 'key-u1'], ['i2', { status: 'todo', labelIds: [REJECT.id] }, 'key-u1']]);
  assert.deepEqual(s.n.results, [['m1', { ok: true }], ['m2', { ok: true }]]);
  // 結果を返す前に、新しい列の写しが届いている
  assert.deepEqual(s.n.seq.slice(-3), ['put:b1', 'result:m1', 'result:m2']);
  const last = s.n.puts.at(-1)[1].issues;
  assert.equal(last.find(x => x.id === 'i1').column, 'review');
  assert.equal(last.find(x => x.id === 'i2').column, 'back');
  // 差し戻しから出す: ラベルを外す
  s.n.moves.push(move('m3', { issueId: 'i3', to: 'todo' }));
  await s.board.poll(CO);
  assert.deepEqual(s.w.patches.at(-1), ['i3', { labelIds: [] }, 'key-u1']);
});

test('変更: Web のボードと同じ断り（blocked へは動かせない・担当のいない課題は doing へ動かせない）・期限切れ・key が無い・結びつけが外れた・課題が無い', async () => {
  const s = setup({ bindings: { b1: { userId: 'u1', status: 'active' }, b2: { userId: 'u2', status: 'active' }, b4: { userId: 'u9', status: 'active' } } });
  await s.board.sync(CO);
  s.n.moves.push(
    move('blk', { to: 'blocked' }),
    move('own', { issueId: 'i3', to: 'doing' }),
    move('old', { requestedAt: new Date(NOW - MOVE_TTL_MS - 1000).toISOString() }),
    move('nokey', { bindingId: 'b2' }),
    move('gone', { bindingId: 'b4' }), // 会社の人でなくなった
    move('nf', { issueId: 'nope' }),
    move('same', { issueId: 'i1', to: 'todo' }), // もうその列: 何もせず反映済み
  );
  const r = await s.board.poll(CO);
  const res = Object.fromEntries(s.n.results);
  assert.deepEqual(res, {
    blk: { ok: false, reason: 'blocked-rule' }, own: { ok: false, reason: 'need-owner' }, old: { ok: false, reason: 'expired' },
    nokey: { ok: false, reason: 'key-required' }, gone: { ok: false, reason: 'binding-inactive' }, nf: { ok: false, reason: 'issue-not-found' }, same: { ok: true },
  });
  assert.equal(s.w.patches.length, 0);
  assert.equal(r.applied, 1);
  assert.equal(r.refused, 6);
});

test('変更: 差し戻しのラベルが無い会社の back は断る・本体が断った変更は host-refused・届かない回は結果を返さず次の回にやり直す', async () => {
  const s = setup();
  await s.board.sync(CO);
  s.w.labels = [{ id: 'lb-1', name: '請求' }];
  s.n.moves.push(move('back', { to: 'back' }));
  await s.board.poll(CO);
  assert.deepEqual(s.n.results.at(-1), ['back', { ok: false, reason: 'no-reject-label' }]);
  s.w.labels = [...LABELS];
  s.w.failPatch = Object.assign(new Error('422'), { status: 422 });
  s.n.moves.push(move('ref'));
  await s.board.poll(CO);
  assert.deepEqual(s.n.results.at(-1), ['ref', { ok: false, reason: 'host-refused' }]);
  // 本体の 422 のうち、担当が要る・止める決まりは Web のボードと同じ理由で返す
  s.w.failPatch = Object.assign(new Error('422'), { status: 422, body: { error: 'Issues in progress require an assignee' } });
  s.n.moves.push(move('own'));
  await s.board.poll(CO);
  assert.deepEqual(s.n.results.at(-1), ['own', { ok: false, reason: 'need-owner' }]);
  // 届かない（status 0）: 返さない → 次の回に反映して返す
  s.w.failPatch = Object.assign(new Error('net'), { status: 0 });
  s.n.moves.push(move('net'));
  assert.equal((await s.board.poll(CO)).retry, 1);
  assert.ok(!s.n.results.some(r => r[0] === 'net'));
  s.w.failPatch = null;
  await s.board.poll(CO);
  assert.deepEqual(s.n.results.at(-1), ['net', { ok: true }]);
});

test('変更: 同じ通知 API のキーをほかの会社と使う時、この会社の結びつけでない変更は結果を返さずに飛ばす', async () => {
  const s = setup();
  await s.board.sync(CO);
  s.n.moves.push(move('other', { bindingId: 'b-other-company' }));
  const r = await s.board.poll(CO);
  assert.equal(r.skipped, 1);
  assert.equal(s.n.results.length, 0);
});

// ---- 口の client ----

function fakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ method: init.method, path: u.pathname + u.search, auth: init.headers?.authorization, body: init.body ? JSON.parse(init.body) : null });
    const r = routes(init.method, u) ?? { status: 200, body: { ok: true } };
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}

test('変更: 全員の key が切れて写しを送れていない時も、頼まれた変更を取りに行って key-required を返す（通知 API に 24 時間残さない）', async () => {
  const s = setup({ keys: { u1: { key: null, reason: 'expired' }, u2: { key: null, reason: 'expired' } } });
  await s.board.sync(CO);
  assert.equal(Object.keys(s.state('boardSent') || {}).length, 0);
  s.n.moves.push(move('k'));
  const r = await s.board.poll(CO);
  assert.equal(r.polled, true);
  assert.deepEqual(s.n.results.at(-1), ['k', { ok: false, reason: 'key-required' }]);
});

test('変更: 本物の client で、本体の 422「担当が要る」が need-owner・「止める決まり」が blocked-rule になって返る（理由の文は message に出さない）', async () => {
  const s = setup();
  await s.board.sync(CO);
  let why = 'Issues in progress require an assignee';
  const f = fakeFetch((method, u) => (method === 'PATCH' ? { status: 422, body: { error: why } } : null));
  const real = createDecisionsClient({ baseUrl: 'https://pc.example', fetch: f.fetch });
  s.dc.boardMove = (id, patch, key) => real.boardMove(id, patch, key);
  s.n.moves.push(move('own', { to: 'doing' }));
  s.w.issues.find(i => i.id === 'i1').assigneeAgentId = 'ag1'; // 写しの上では担当がいる（本体で外れていた）
  await s.board.poll(CO);
  assert.deepEqual(s.n.results.at(-1), ['own', { ok: false, reason: 'need-owner' }]);
  why = 'Entering blocked requires a blocker';
  s.n.moves.push(move('blk', { to: 'blocked' }));
  await s.board.poll(CO);
  assert.deepEqual(s.n.results.at(-1), ['blk', { ok: false, reason: 'blocked-rule' }]);
  const e = await real.boardMove('i1', { status: 'todo' }, 'k1').catch(x => x);
  assert.equal(e.status, 422);
  assert.ok(!e.message.includes('blocked requires'), e.message);
  assert.deepEqual(e.body, { error: 'Entering blocked requires a blocker' });
});

test('本体の client: 本文の読み取りが時間切れなら空の一覧にせず失敗にする（status 0）', async () => {
  const hang = async (url, init) => ({ ok: true, status: 200, json: () => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))) });
  const dc = createDecisionsClient({ baseUrl: 'https://pc.example', fetch: hang, timeoutMs: 20 });
  await assert.rejects(dc.labels(CO, 'k1'), e => e.status === 0);
  await assert.rejects(dc.listOpen(CO, 'k1'), e => e.status === 0);
  assert.equal(await dc.boardMove('i1', { status: 'todo' }, 'k1'), null); // 書く口は 2xx を受けたら成功（本文が読めなくても「断られた」にしない）
  const broken = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } });
  assert.deepEqual(await createDecisionsClient({ baseUrl: 'https://pc.example', fetch: broken }).labels(CO, 'k1'), []); // 壊れた JSON は前と同じ空
});

test('tick の待ち: 早く終われば結果をそのまま返し、遅ければ pending で返して続きは裏で走る', async () => {
  assert.deepEqual(await boardWithin(Promise.resolve({ ok: true, put: 1 }), 50), { ok: true, put: 1 });
  let done = false;
  const slow = new Promise(r => setTimeout(() => { done = true; r({ ok: true }); }, 80));
  assert.deepEqual(await boardWithin(slow, 10), { ok: true, pending: true });
  assert.equal(done, false);
  await slow;
  assert.equal(done, true);
});

test('写し: 例外で終わった後も次の sync は走る（走っている印を必ず外す）', async () => {
  const s = setup({ members: null });
  await assert.rejects(s.board.sync(CO), /members down/); // syncOnce の外側（会員の一覧）が投げる
  s.membersOk();
  const r = await s.board.sync(CO);
  assert.equal(r.put, 1);
});

test('写し: 前の写しの作成が走っている間の sync は飛ばす（tick が待たずに返しても積み上がらない）', async () => {
  const s = setup();
  const [a, b] = await Promise.all([s.board.sync(CO), s.board.sync(CO)]);
  assert.equal(a.put, 1);
  assert.deepEqual(b, { ok: true, skipped: 'busy' });
});

test('通知 API の client: ボードの写し・変更の一覧・結果の口と体の形（mobile-board と同じ）', async () => {
  const f = fakeFetch((m, u) => (u.pathname === '/api/v1/plugin/issue-moves' ? { status: 200, body: { moves: [move('m1')] } } : null));
  const n = createNotifyClient({ baseUrl: 'https://notify.example/', getKey: async () => 'pk', fetch: f.fetch });
  await n.putIssues('b/1', { issues: [] });
  assert.deepEqual((await n.listIssueMoves()).map(m => m.id), ['m1']);
  await n.reportIssueMove('m 1', { ok: false, reason: 'x'.repeat(300) });
  await n.reportIssueMove('m2', { ok: true });
  assert.deepEqual(f.calls.map(c => [c.method, c.path]), [
    ['PUT', '/api/v1/plugin/bindings/b%2F1/issues'], ['GET', '/api/v1/plugin/issue-moves?status=pending'],
    ['POST', '/api/v1/plugin/issue-moves/m%201/result'], ['POST', '/api/v1/plugin/issue-moves/m2/result'],
  ]);
  assert.deepEqual(f.calls[0].body, { issues: [] });
  assert.equal(f.calls[2].body.reason.length, 200);
  assert.deepEqual(f.calls[3].body, { ok: true });
  assert.ok(f.calls.every(c => c.auth === 'Bearer pk'));
  assert.deepEqual(NOTIFY_API.listIssueMoves(), ['GET', '/api/v1/plugin/issue-moves?status=pending']);
});

test('本体の client: ボードの課題は Web のボードと同じ読み方（閉じていない物は 500 件ずつ afterId・完了は直近だけ・定期実行の課題を外す）', async () => {
  const page = (n, from) => Array.from({ length: n }, (_, i) => ({ id: `i${from + i}` }));
  const f = fakeFetch((m, u) => {
    if (u.pathname === '/api/companies/co1/issues') {
      if (u.searchParams.get('status') === 'done') return { status: 200, body: [{ id: 'd1' }, { id: 'i0' }] };
      return { status: 200, body: u.searchParams.get('afterId') ? page(3, 500) : page(500, 0) };
    }
    if (u.pathname === '/api/companies/co1/labels') return { status: 200, body: LABELS };
    return null;
  });
  const dc = createDecisionsClient({ baseUrl: 'https://pc.example', fetch: f.fetch });
  const got = await dc.boardIssues(CO, '2026-11-23T00:00:00.000Z', 'k1');
  assert.equal(got.length, 504); // 500 + 3 + 完了 1（重なった i0 は 1 つ）
  const qs = f.calls.map(c => new URL(`https://x${c.path}`).searchParams);
  assert.equal(qs[0].get('status'), 'backlog,todo,in_progress,in_review,blocked');
  assert.equal(qs[0].get('excludeRoutineExecutions'), 'true');
  assert.equal(qs[0].get('limit'), '500');
  assert.equal(qs[1].get('afterId'), 'i499');
  assert.equal(qs[2].get('status'), 'done');
  assert.equal(qs[2].get('updatedSince'), '2026-11-23T00:00:00.000Z');
  assert.equal(qs[2].get('excludeRoutineExecutions'), 'true');
  assert.ok(f.calls.every(c => c.method === 'GET' && c.auth === 'Bearer k1'));
  assert.deepEqual(await dc.labels(CO, 'k1'), LABELS);
  assert.deepEqual(DECISION_PATHS.issue('a b'), ['GET', '/api/issues/a%20b']);
});

test('本体の client: ボードの札を動かす変更は status と labelIds だけ（決まった状態だけ・一言も別の欄も送らない）', async () => {
  const f = fakeFetch(() => ({ status: 200, body: { id: 'i1' } }));
  const dc = createDecisionsClient({ baseUrl: 'https://pc.example', fetch: f.fetch });
  await dc.boardMove('i1', { status: 'in_review' }, 'k1');
  await dc.boardMove('i1', { labelIds: ['a'] }, 'k1');
  assert.deepEqual(f.calls.map(c => [c.method, c.path, c.body]), [['PATCH', '/api/issues/i1', { status: 'in_review' }], ['PATCH', '/api/issues/i1', { labelIds: ['a'] }]]);
  for (const bad of [{}, { status: 'cancelled' }, { status: 'todo', comment: 'x' }, { assigneeAgentId: 'a' }, { labelIds: [1] }, null]) {
    await assert.rejects(dc.boardMove('i1', bad, 'k1'), e => e.op === 'boardMove');
  }
  assert.equal(f.calls.length, 2);
});

// ---- TestFlight の指摘 F4・F5: 課題の本文と最近のコメント・受け渡し係が渡した課題の話す相手 ----
test('写しの課題に本文（body）と最近のコメント（recent）を付ける・件数を落とさず上限に入る分だけ', () => {
  const opts = { rejectLabelId: REJECT.id, now: NOW, recentOf: id => (id === 'a' ? [{ author: '経理', at: day(1), text: '見積もりを送った' }] : null) };
  const out = boardOf([issue('a', 'todo', { description: '本文 a\n<!-- library-brief:begin -->\n添え書き\n<!-- library-brief:end -->' }), issue('b', 'todo')], opts);
  const a = out.find(x => x.id === 'a');
  assert.equal(a.body, '本文 a');
  assert.deepEqual(a.recent, [{ author: '経理', at: day(1), text: '見積もりを送った' }]);
  assert.equal(out.find(x => x.id === 'b').body, undefined, '本文の無い課題には付けない');
  zodOk({ issues: out });
  // 本文が大きくても件数は落とさない（入らない課題には付けない）
  const many = Array.from({ length: 300 }, (_, k) => issue(`m${k}`, 'todo', { title: `課題 ${'あ'.repeat(100)} ${k}`, description: 'い'.repeat(3000) }));
  const cut = boardOf(many, opts);
  assert.equal(cut.length, boardOf(many.map(i => ({ ...i, description: '' })), opts).length, '本文で件数が減らない');
  assert.ok(cut.some(x => x.body) && cut.some(x => !x.body));
  assert.ok(Buffer.byteLength(JSON.stringify({ issues: cut }), 'utf8') <= BOARD_MAX_BYTES);
  assert.ok(cut.filter(x => x.body).every(x => [...x.body].length <= 2000));
});

test('受け渡し係が渡した課題で、受けた担当が子の課題を別の担当に回していれば、その担当を話す相手にする（F5）', () => {
  const routed = 'ほかの会社の [X-5](https://pc.example/X/issues/X-5) を、受け渡し係が「回し先: 本部」で渡しました。\n本文';
  const names = { ad: 'Admin', ac: '経理', sl: '営業' };
  const opts = { now: NOW, agentName: id => names[id] };
  const list = [
    issue('p', 'todo', { assigneeAgentId: 'ad', description: routed }),
    issue('c1', 'in_progress', { parentId: 'p', assigneeAgentId: 'sl', updatedAt: day(3) }),
    issue('c2', 'todo', { parentId: 'p', assigneeAgentId: 'ac', updatedAt: day(1) }),
    issue('c3', 'done', { parentId: 'p', assigneeAgentId: 'sl', updatedAt: day(0), completedAt: day(0) }),
    issue('q', 'todo', { assigneeAgentId: 'ad', description: 'ふつうの課題' }),
    issue('qc', 'todo', { parentId: 'q', assigneeAgentId: 'ac' }),
  ];
  const out = boardOf(list, opts);
  assert.deepEqual([out.find(x => x.id === 'p').agentId, out.find(x => x.id === 'p').agentName], ['ac', '経理'], 'いちばん新しく動いた閉じていない子の担当');
  assert.deepEqual([out.find(x => x.id === 'q').agentId, out.find(x => x.id === 'q').agentName], ['ad', 'Admin'], '受け渡し係の課題でなければ今までどおり');
  assert.equal(boardOf([list[0]], opts)[0].agentName, 'Admin', '子が無ければ受けた担当のまま');
});

test('同期: 最近のコメントは課題が動いた時だけ読み直し、1 回 20 課題まで', async () => {
  const s = setup();
  for (let k = 0; k < 25; k++) s.w.issues.push(issue(`r${k}`, 'todo', { description: `本文 ${k}` }));
  let reads = 0;
  s.ctx.issues = { listComments: async id => { reads++; return [{ authorAgentId: 'ag1', body: `コメント ${id}`, createdAt: day(1) }]; } };
  await s.board.sync(CO);
  assert.equal(reads, 20);
  const body = s.n.puts.at(-1)[1];
  assert.ok(body.issues.find(x => x.id === 'i1').recent?.[0]?.text.startsWith('コメント i1'));
  assert.equal(body.issues.find(x => x.id === 'r0').body, '本文 0');
  reads = 0; s.clock.t += 60 * 1000; await s.board.sync(CO);
  assert.ok(reads > 0 && reads <= 20, '残りを読む');
  reads = 0; s.clock.t += 60 * 1000; await s.board.sync(CO);
  assert.equal(reads, 0, '動いていない課題は読み直さない');
});
