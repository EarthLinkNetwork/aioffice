// 「秘書に話す」: 計算（ask-lib）・worker の secretary・API の口・manifest・文言
import test from 'node:test';
import assert from 'node:assert/strict';
import { INVOKABLE_STATUSES, createAsk, afterCreate, makeAskStore, sendAsk, askTitle, secretaryStateOf, askGate, draftKey, askPayload, createdIdOf, isTalk, talkRows, hasReply, settleDesk, donePatch, doneOk, newAskKey, makeReads } from '../plugins/board/src/ask-lib.mjs';
import { boardRows } from '../plugins/board/src/board-lib.mjs';
import { chatItems, deskSplit, firstSay, shownBody } from '../plugins/board/src/case-lib.mjs';
import { createApi } from '../plugins/office/src/api.mjs';
import manifest from '../plugins/board/src/manifest.mjs';
import { createHandlers } from '../plugins/board/src/worker.mjs';
import { DICT } from '../plugins/office/src/i18n.mjs';

const ME = 'u-me', SEC = 'ag-sec';
const ctx = { secretaryId: SEC, myUserId: ME };
const iss = (id, o = {}) => ({ id, title: `t${id}`, status: 'todo', assigneeAgentId: SEC, parentId: null, originKind: 'manual', createdByUserId: ME, updatedAt: `2026-12-0${id}T00:00:00Z`, ...o });

test('題: 先頭 40 字・空白は 1 つに・空は…', () => {
  assert.equal(askTitle('換気扇は   発送済み\n です'), '換気扇は 発送済み です');
  assert.equal([...askTitle('あ'.repeat(100))].length, 40);
  assert.equal(askPayload({ body: '   ', secretaryId: SEC, key: 'k' }).title, '…');
});

test('秘書の状態: 未設定・見つからない・止まっている・ok、型が違えば throw', () => {
  const ag = [{ id: 'ag-sec', name: '秘書', status: 'idle' }, { id: 'ag-stop', name: 'S', status: 'paused' }];
  assert.deepEqual(secretaryStateOf(undefined, []), { state: 'unset', id: null, name: null });
  assert.deepEqual(secretaryStateOf('  ', []), { state: 'unset', id: null, name: null });
  assert.deepEqual(secretaryStateOf('nope', ag), { state: 'missing', id: 'nope', name: null });
  assert.deepEqual(secretaryStateOf('ag-stop', ag), { state: 'stopped', id: 'ag-stop', name: 'S' });
  assert.deepEqual(secretaryStateOf('ag-sec', ag), { state: 'ok', id: 'ag-sec', name: '秘書' });
  assert.throws(() => secretaryStateOf(5, ag), /string/);
  assert.throws(() => secretaryStateOf('ag-sec', null), /list/);
  // 名前が「秘書」の担当が居ても、設定が無ければ使わない
  assert.equal(secretaryStateOf(undefined, ag).state, 'unset');
});

test('起こせる状態: 本体の起こせる物（active・idle・running・error）だけ ok。paused・terminated・pending_approval・知らない状態は stopped', () => {
  const st = status => secretaryStateOf('a', [{ id: 'a', name: 'S', status }]).state;
  for (const s of ['active', 'idle', 'running', 'error']) assert.equal(st(s), 'ok', s);
  for (const s of ['paused', 'terminated', 'pending_approval', 'disabled', '', undefined]) assert.equal(st(s), 'stopped', String(s));
  assert.deepEqual([...INVOKABLE_STATUSES].sort(), ['active', 'error', 'idle', 'running']);
});

test('課題ができた後: 読み直しが失敗しても必ず課題のページを開く・作れなかった時は id なし', async () => {
  assert.deepEqual(await createAsk(async () => ({ id: 'n1' })), { id: 'n1' });
  assert.deepEqual(await createAsk(async () => { throw new Error('net'); }), { id: null });
  assert.deepEqual(await createAsk(async () => ({})), { id: null });
  // 一覧の読み直しが返らなくても・失敗しても、すぐ開く
  const opened = [], open = id => opened.push(id);
  assert.equal(afterCreate('n1', { here: () => true, reload: () => new Promise(() => {}), open }), true);
  assert.equal(afterCreate('n2', { here: () => true, reload: async () => { throw new Error('list down'); }, open }), true);
  assert.deepEqual(opened, ['n1', 'n2']);
  // 待つ間に別の札・別の表示・別の会社へ移っていたら、開かず読み直しもしない
  let reloads = 0;
  assert.equal(afterCreate('n3', { here: () => false, reload: () => { reloads++; }, open }), false);
  await new Promise(r => setImmediate(r));
  assert.deepEqual([opened.length, reloads], [2, 0]);
});

test('下書き: 会社ごとに残り、送信の失敗で文とエラーが残り、同じ key で送り直し、できた時だけ消える', async () => {
  const st = makeAskStore(); let n = 0; const keys = [];
  const opt = create => ({ body: '相談', secretaryId: SEC, make: () => `k${++n}`, create: p => { keys.push(p.idempotencyKey); return create(); } });
  st.set('A', { text: '相談' }); st.set('B', { text: '別の会社' });
  let fail; const p = sendAsk(st, 'A', opt(() => new Promise((_, no) => { fail = no; })));
  assert.equal(st.get('A').busy, true);
  assert.equal(await sendAsk(st, 'A', opt(async () => ({ id: 'x' }))), null, '送信中の 2 回目は送らない');
  fail(new Error('net')); assert.equal(await p, null);
  assert.deepEqual([st.get('A').text, st.get('A').busy, st.get('A').err], ['相談', false, 'ask_err_send']);
  assert.equal(await sendAsk(st, 'A', { ...opt(() => new Promise(() => {})), waitMs: 10 }), null, '返事が来なければ失敗にする');
  assert.equal(st.get('A').err, 'ask_err_late', '届いたか分からない時は、送れなかったと言い切らない');
  assert.equal(st.get('A').text, '相談');
  assert.equal(await sendAsk(st, 'A', opt(async () => ({ id: 'i1' }))), 'i1');
  assert.deepEqual(keys, ['k1', 'k1', 'k1']);
  assert.deepEqual([st.get('A').text, st.get('A').err, st.get('A').draft], ['', null, null]);
  assert.equal(st.get('B').text, '別の会社');
  assert.equal(await sendAsk(st, 'B', { ...opt(async () => ({ id: 'z' })), make: () => { throw new Error('no crypto'); } }), null);
  assert.equal(st.get('B').err, 'ask_err_send');
});

test('入力欄の開閉: ok の時だけ開き、ほかは理由の key を返す', () => {
  assert.deepEqual(askGate({ loading: true }), { open: false, why: 'ask_off_loading' });
  assert.equal(askGate({ error: new Error('x') }).why, 'ask_off_error');
  assert.equal(askGate({ data: null }).why, 'ask_off_error');
  assert.equal(askGate({ data: { state: 'unset' } }).why, 'ask_off_unset');
  assert.equal(askGate({ data: { state: 'missing', id: 'x' } }).why, 'ask_off_missing');
  assert.equal(askGate({ data: { state: 'stopped', id: 'x' } }).why, 'ask_off_stopped');
  assert.equal(askGate({ data: { state: 'weird' } }).why, 'ask_off_error');
  assert.equal(askGate({ data: { state: 'ok' } }).open, false, 'id が無い ok は開けない');
  assert.deepEqual(askGate({ data: { state: 'ok', id: SEC, name: '秘書' } }), { open: true, why: null, secretaryId: SEC, name: '秘書' });
  for (const lang of ['en', 'ja']) for (const k of ['loading', 'unset', 'missing', 'stopped', 'error']) assert.ok(DICT[lang][`ask_off_${k}`], `${lang} ${k}`);
});

test('送り直しの key: 同じ文は同じ key、別の文・成功の後は新しい key', () => {
  let n = 0; const make = () => `k${++n}`;
  const a = draftKey(null, 'x', make);
  assert.equal(a.key, 'k1');
  assert.equal(draftKey(a, 'x', make).key, 'k1', '失敗後の同じ文');
  assert.equal(draftKey(a, 'y', make).key, 'k2', '直した文');
  assert.equal(draftKey(null, 'x', make).key, 'k3', '成功して null に戻した後');
});

test('作る中身: 秘書に割り当てた todo・重複を許す・key 付き・originKind は付けない', () => {
  const p = askPayload({ body: '換気扇は発送済み', secretaryId: SEC, key: 'k1' });
  assert.deepEqual(p, { title: '換気扇は発送済み', description: '換気扇は発送済み', status: 'todo', assigneeAgentId: SEC, idempotencyKey: 'k1', allowDuplicate: true });
  assert.equal('originKind' in p, false);
  assert.equal(createdIdOf({ id: 'i1' }), 'i1');
  assert.equal(createdIdOf({ issue: { id: 'i2' } }), 'i2');
  assert.equal(createdIdOf({}), null);
  assert.equal(createdIdOf(null), null);
});

test('話の判定: 全部の条件がそろった時だけ', () => {
  assert.equal(isTalk(iss('1'), ctx), true);
  assert.equal(isTalk(iss('1', { status: 'in_review' }), ctx), true);
  assert.equal(isTalk(iss('1', { assigneeAgentId: 'other' }), ctx), false);
  assert.equal(isTalk(iss('1', { parentId: 'p' }), ctx), false);
  assert.equal(isTalk(iss('1', { originKind: 'routine_execution' }), ctx), false);
  assert.equal(isTalk(iss('1', { originKind: undefined }), ctx), false, 'originKind が無ければ話にしない');
  assert.equal(isTalk(iss('1', { createdByUserId: 'someone' }), ctx), false);
  assert.equal(isTalk(iss('1', { conversationAgentId: 'ag-x' }), ctx), false);
  assert.equal(isTalk(iss('1', { status: 'done' }), ctx), false);
  assert.equal(isTalk(iss('1', { status: 'cancelled' }), ctx), false);
  assert.equal(isTalk(iss('1'), { secretaryId: SEC, myUserId: '' }), false, '本人が読めなければ振り分けない');
  assert.equal(isTalk(iss('1'), { secretaryId: '', myUserId: ME }), false);
});

test('話の欄: 新しい順・完了は出さない・確認待ちは返事あり', () => {
  const rows = boardRows([iss('1'), iss('3', { status: 'in_review' }), iss('2', { status: 'in_progress' }), iss('4', { status: 'done' }), iss('5', { createdByUserId: 'x' })]);
  const tr = talkRows(rows, ctx);
  assert.deepEqual(tr.map(r => r.id), ['3', '2', '1']);
  assert.deepEqual(tr.map(hasReply), [true, false, false]);
});

test('「いま決めてほしい」: 形の無い話は外し、形のある話・読めなかった話は残し、読み中は出さない', () => {
  const rows = boardRows([iss('1', { status: 'in_review' }), iss('2', { status: 'in_review' }), iss('3', { status: 'in_review' }), iss('4', { status: 'in_review', createdByUserId: 'x' }), iss('5', { status: 'in_progress' })]);
  const split = deskSplit(rows, {});
  const ids = a => a.map(r => r.id).sort();
  assert.deepEqual(ids(split.decide), ['1', '2', '3', '4']);
  const s = settleDesk(split, ctx, { 1: { kase: null, props: null }, 2: { kase: { x: 1 } }, 3: { failed: true } });
  assert.deepEqual(ids(s.decide), ['2', '3', '4'], '1(形なし)だけ外れる。4 は他人の話');
  assert.equal(s.reading, false);
  const r = settleDesk(split, ctx, { 2: { kase: { x: 1 } } });
  assert.deepEqual(ids(r.decide), ['2', '4'], '読み中の話は出さない');
  assert.equal(r.reading, true);
  assert.deepEqual(ids(s.going), [], '進めているに話は出ない');
  // 本人が読めない時は今までどおり
  const same = settleDesk(split, { secretaryId: SEC, myUserId: '' }, {});
  assert.deepEqual(ids(same.decide), ids(split.decide));
  assert.equal(same.reading, false);
});

test('済みにする: done へ動かす変更と、返事の確かめ', () => {
  assert.deepEqual(donePatch(iss('1', { status: 'in_review' })), { status: 'done' });
  assert.equal(donePatch(iss('1', { status: 'done' })), null);
  assert.equal(doneOk({ status: 'done' }), true);
  assert.equal(doneOk({ issue: { status: 'done' } }), true);
  assert.equal(doneOk({ status: 'in_review' }), false);
  assert.equal(doneOk(null), false);
});

test('API: 課題を作る口', async () => {
  const calls = [];
  const api = createApi(async (url, init) => { calls.push([init.method, url, init.body]); return { ok: true, status: 201, json: async () => ({ id: 'n1' }) }; });
  const r = await api.createIssue('co', { title: 'a', status: 'todo' });
  assert.equal(r.id, 'n1');
  assert.deepEqual(calls, [['POST', '/api/companies/co/issues', '{"title":"a","status":"todo"}']]);
});

test('manifest: secretaryAgentId の設定があり、権限は増えていない', () => {
  assert.equal(manifest.instanceConfigSchema.properties.secretaryAgentId.type, 'string');
  assert.deepEqual([...manifest.capabilities].sort(), ['agents.read', 'companies.read', 'ui.page.register', 'ui.sidebar.register']);
  assert.notEqual(manifest.version, '0.1.0');
});

test('worker secretary: 設定と担当から状態を返し、読めなければ throw する', async () => {
  const listed = [];
  const mk = (cfg, agents) => createHandlers({
    config: { get: async cid => { if (cfg instanceof Error) throw cfg; return cfg; } },
    agents: { list: async a => { listed.push(a.companyId); return agents; } },
  });
  const ag = [{ id: SEC, name: '秘書', status: 'running' }, { id: 'ag-p', name: '秘書', status: 'paused' }];
  assert.deepEqual(await mk({ secretaryAgentId: SEC }, ag).secretary({ companyId: 'co' }), { state: 'ok', id: SEC, name: '秘書' });
  assert.equal((await mk({ secretaryAgentId: 'ag-p' }, ag).secretary({ companyId: 'co' })).state, 'stopped');
  assert.equal((await mk({ secretaryAgentId: 'gone' }, ag).secretary({ companyId: 'co' })).state, 'missing');
  listed.length = 0;
  for (const cfg of [{}, null, { secretaryAgentId: '' }]) assert.equal((await mk(cfg, ag).secretary({ companyId: 'co' })).state, 'unset');
  assert.deepEqual(listed, [], '未設定なら担当の一覧を読まない（名前「秘書」で探さない）');
  await assert.rejects(() => mk(new Error('boom'), ag).secretary({ companyId: 'co' }), /boom/);
  await assert.rejects(() => mk({ secretaryAgentId: 7 }, ag).secretary({ companyId: 'co' }), /string/);
  await assert.rejects(() => mk({}, ag).secretary({}), /companyId is required/);
});

test('文言: 秘書に話す・話の欄の key が英日にあり、日本語に名詞「件」が無い', () => {
  const keys = ['ask_label', 'ask_ph', 'ask_send', 'ask_hint_pc', 'ask_hint_touch', 'ask_err_send', 'ask_err_late', 'talks_unknown_sec', 'talks_h', 'talks_none', 'talks_reply', 'talks_open', 'talks_done', 'talks_err_done', 'talks_unknown_me'];
  for (const lang of ['en', 'ja']) for (const k of keys) assert.ok(DICT[lang][k], `${lang} ${k}`);
  assert.equal(DICT.ja.ask_ph, '秘書に話す（例: 換気扇は発送済み）');
  assert.equal(DICT.ja.ask_send, '送る');
  assert.equal(DICT.ja.talks_reply, '返事が来ています');
});

test('件のページの会話: 自分が話した課題だけ、本文を自分の最初の発言として出す', () => {
  const i = iss(1, { description: '換気扇は発送済み\n伝票も見て', createdAt: '2026-12-01T00:00:00Z' });
  assert.deepEqual(firstSay(i, ME).map(m => [m.who, m.body, m.at]), [['me', '換気扇は発送済み\n伝票も見て', '2026-12-01T00:00:00Z']]);
  for (const o of [{ createdByUserId: 'u-other' }, { parentId: 'p' }, { originKind: 'routine_execution' }, { description: ' ' }]) assert.deepEqual(firstSay({ ...i, ...o }, ME), []);
  assert.deepEqual(firstSay(i, ''), []);
  assert.deepEqual(firstSay(null, ME), []);
});

test('key は randomUUID の無い画面（LAN の http）でも作れ、毎回替わる。乱数が無ければ投げる', () => {
  const c = { getRandomValues: a => globalThis.crypto.getRandomValues(a) };
  const a = newAskKey(c);
  assert.match(a, /^ask-[0-9a-f]{32}$/);
  assert.notEqual(a, newAskKey(c));
  assert.throws(() => newAskKey(undefined));
});

test('コメントを読んでいる間に課題が更新されたら、読み終えた後にもう一度読む', () => {
  const r = makeReads();
  assert.equal(r.start('i', 'v0'), true);
  assert.equal(r.start('i', 'v0'), false, '同じ課題を重ねて読まない');
  assert.equal(r.end('i'), false, '更新が無ければ読み直さない');
  assert.equal(r.start('i', 'v0', 'v0'), false, '読み終えた版は読まない');
  assert.equal(r.start('i', 'v1', 'v0'), true);
  assert.equal(r.start('i', 'v2', 'v0'), false);
  assert.equal(r.end('i'), true, '読んでいる間に v2 になった');
  assert.equal(r.start('i', 'v2', 'v1'), true);
  assert.equal(r.end('i'), false);
});

test('自分が頼んだ文は JSON も書いたとおりに出し、担当の提案の JSON は隠す', () => {
  const body = 'これを見て\n\n```json\n{"proposals":[]}\n```';
  const [first] = firstSay({ id: 'i', description: body, originKind: 'manual', createdByUserId: 'u' }, 'u');
  assert.equal(shownBody(first), body);
  const [said] = chatItems([{ id: 'c', body, authorAgentId: 'a', createdAt: '2026-12-01T00:00:00Z' }], 'u');
  assert.equal(shownBody(said), 'これを見て');
});
