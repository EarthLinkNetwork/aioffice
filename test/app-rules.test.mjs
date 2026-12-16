// アプリの業務ルール（mock docs/mocks/mobile-board-history-rules.html の「業務ルール」）の RN に依らない部分。
// 通知 API の業務ルールの口の呼び方（口が無い時は「まだ使えません」・409 は「ほかの人が直しました」）・一覧の絞り込み・定期実行の間隔・保存の前の確かめ・fake の版と戻すを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpClient, toRuleItem, toRuleVersion } from '../apps/mobile/src/notify/http.ts';
import { createFakeClient } from '../apps/mobile/src/notify/fake.ts';
import {
  ALL_AGENTS, CONFLICT, RULES_UNAVAILABLE, agentNames, checkEdit, countLine, cronOf, draftOf, editOf, emptyFilter, filterSize, itemSub, itemTags, matches,
  newEdit, nextText, options, parseCron, schedText, selectedChips, toggle, toggleAgent, toggleDay, versionLine, visible, withFreq,
} from '../apps/mobile/src/rules/logic.ts';
// PR #233 の独立レビューで足した物（名前空間から取る: 直す前は無い名前でも読み込みは落ちず、その試験だけが落ちる）
import * as L from '../apps/mobile/src/rules/logic.ts';
const { DAMAGED, RULE_GONE, VERSION_NO_RULE, editCron, hasNew, nextPreview, openedVersionToast, rulesBarActions, unknownAgentLabel, unknownAgents, versionEdit, withSched } = L;
import { backLabel, push, root, ruleRoute, titleOf } from '../apps/mobile/src/chat/nav.ts';

const BASE = 'https://notify.example.test';
const mem = (t = null) => ({ t, async get() { return this.t; }, async set(v) { this.t = v; }, async clear() { this.t = null; } });
function setup({ routes = {}, ...rest } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method} ${u.pathname}`;
    calls.push({ key, search: u.search, auth: init.headers?.authorization, body: init.body ? JSON.parse(init.body) : undefined });
    const r = routes[key] ?? { status: 404, body: {} }; // 口の無いサーバーは code の無い 404
    return { status: r.status, json: async () => r.body };
  };
  return { client: createHttpClient({ baseUrl: BASE, store: mem('TOK'), fetch, openAuth: async () => null, ...rest }), calls };
}

const rule = (o = {}) => ({ type: 'rule', id: 'rules/routing/a.md', kind: 'routing', title: '回し先の決まり', agents: ['a1'], sources: ['メール'], timing: 'always', note: '最初に書いた', body: '本文', hash: 'H1', version: 2, ...o });
const routine = (o = {}) => ({ type: 'routine', id: 'rt1', title: '毎朝の確かめ', agentId: 'a2', sources: ['Slack'], body: '確かめる', status: 'active', cron: '30 8 * * *', timezone: 'Asia/Tokyo', concurrency: 'skip_if_active', catchUp: 'skip_missed', revisionId: 'rev1', version: 1, ...o });
const PAGE = {
  items: [rule(), rule({ id: 'rules/format/b.md', kind: 'format', title: '全員の決まり', agents: [], sources: ['秘書との会話'], timing: 'on-demand' }), routine(), routine({ id: 'rt2', title: '止めた物', agentId: 'a1', sources: ['メール'], status: 'paused' })],
  agents: [{ id: 'a1', name: '事務担当' }, { id: 'a2', name: 'インフラ担当' }, { id: 'a3', name: '秘書' }],
  sources: ['メール', 'Slack', '秘書との会話'], kinds: [{ key: 'routing', label: '回し先' }, { key: 'format', label: '書き方' }], at: 'T',
};
const R = 'rules/routing/a.md';
const ENC = encodeURIComponent(R);

// ---- 通知 API の業務ルールの口（/api/v1/app/bindings/:id/rules）

test('口: 一覧は GET rules を Bearer つきで読み、担当・情報源・分類も受ける', async () => {
  const { client, calls } = setup({ routes: { 'GET /api/v1/app/bindings/b1/rules': { status: 200, body: PAGE } } });
  const p = await client.listRules('b1');
  assert.equal(p.items.length, 4); assert.deepEqual(p.agents.map(a => a.id), ['a1', 'a2', 'a3']);
  assert.deepEqual(p.kinds.map(k => k.key), ['routing', 'format']); assert.equal(p.at, 'T');
  assert.equal(calls[0].auth, 'Bearer TOK');
});

test('口: 口の無いサーバー（code の無い 404）は null →「まだ使えません」。結びつけが無い 404・500・形の違いは例外（前の画面を残す）', async () => {
  assert.equal(await setup().client.listRules('b1'), null);
  await assert.rejects(setup({ routes: { 'GET /api/v1/app/bindings/b1/rules': { status: 404, body: { code: 'binding-not-found' } } } }).client.listRules('b1'));
  await assert.rejects(setup({ routes: { 'GET /api/v1/app/bindings/b1/rules': { status: 500, body: {} } } }).client.listRules('b1'));
  await assert.rejects(setup({ routes: { 'GET /api/v1/app/bindings/b1/rules': { status: 200, body: {} } } }).client.listRules('b1'));
  assert.match(RULES_UNAVAILABLE, /まだ使えません/);
});

test('口: 行の形をそろえる。type・id・title・hash（定期実行は revisionId）・timing の合わない行は落とし、欠けた欄は既定にする', () => {
  assert.equal(toRuleItem({ ...rule(), hash: '' }), null);
  assert.equal(toRuleItem({ ...rule(), timing: 'related' }), null); // 部品の欄は always / on-demand だけ
  assert.equal(toRuleItem({ ...routine(), revisionId: undefined }), null);
  assert.equal(toRuleItem({ ...rule(), type: 'skill' }), null);
  assert.equal(toRuleItem(null), null);
  // codex の差し戻し: routes に余分な欄があれば落とさずに damaged（rule-file.mjs は channel と agent だけを許す）
  assert.equal(toRuleItem({ ...rule(), routes: [{ channel: 'c', agent: 'a', extra: 'x' }] }).damaged, true);
  assert.equal(toRuleItem({ ...rule(), routes: [{ channel: 'c', agent: 'a' }] }).damaged, undefined);
  const x = toRuleItem({ type: 'rule', id: 'r', kind: 'k', title: 't', timing: 'on-demand', hash: 'h', agents: ['a', 3, ''], routes: [{ channel: 'c', agent: 'a' }, { channel: 1 }] });
  assert.deepEqual(x.agents, ['a']); assert.deepEqual(x.sources, []); assert.equal(x.body, ''); assert.equal(x.version, 0);
  assert.deepEqual(x.routes, [{ channel: 'c', agent: 'a' }]);
  const y = toRuleItem({ type: 'routine', id: 'r', title: 't', cron: '0 9 * * 1', revisionId: 'v', concurrency: 'nope', status: 'x' });
  assert.equal(y.concurrency, 'skip_if_active'); assert.equal(y.catchUp, 'skip_missed'); assert.equal(y.status, 'active'); assert.equal(y.timezone, 'UTC');
  assert.equal(toRuleVersion({ version: 1 }), null);
  assert.deepEqual(toRuleVersion({ versionId: 'v', version: 3, byReconcile: true }), { versionId: 'v', version: 3, at: null, byName: '', note: null, deleted: false, byReconcile: true, current: false });
});

test('口: 保存は PUT rules/:id に下書きと expectedHash（定期実行は baseRevisionId）を付け、200 の item を返す', async () => {
  const saved = rule({ hash: 'H2', version: 3 });
  const { client, calls } = setup({ routes: {
    [`PUT /api/v1/app/bindings/b1/rules/${ENC}`]: { status: 200, body: { item: saved } },
    'PUT /api/v1/app/bindings/b1/rules/rt1': { status: 200, body: { item: routine({ revisionId: 'rev2', version: 2 }) } },
  } });
  const d = draftOf(editOf(rule()), false);
  // 本文は削らずに送る（触っていない本文の字と hash を変えない）
  assert.equal(draftOf(editOf(rule({ body: '中身\n' })), false).body, '中身\n');
  const r = await client.saveRule('b1', rule(), d);
  assert.equal(r.ok, true); assert.equal(r.item.hash, 'H2');
  assert.equal(calls[0].key, `PUT /api/v1/app/bindings/b1/rules/${ENC}`);
  assert.equal(calls[0].body.expectedHash, 'H1'); assert.equal(calls[0].body.baseRevisionId, undefined);
  assert.equal(calls[0].body.note, 'iPhone で直した'); assert.equal(calls[0].body.type, 'rule');
  const r2 = await client.saveRule('b1', routine(), draftOf(editOf(routine()), false));
  assert.equal(r2.ok, true);
  assert.equal(calls[1].body.baseRevisionId, 'rev1'); assert.equal(calls[1].body.expectedHash, undefined); assert.equal(calls[1].body.cron, '30 8 * * *');
});

test('口: 409 は「ほかの人が直しました」（conflict）。code のある 409（前の回がまだ動いている）はその文。口の無い 404 は「まだ使えません」', async () => {
  const { client } = setup({ routes: {
    [`PUT /api/v1/app/bindings/b1/rules/${ENC}`]: { status: 409, body: { code: 'rule-changed' } },
    'POST /api/v1/app/bindings/b1/rules/rt1/run': { status: 409, body: { code: 'run-already-active' } },
  } });
  const r = await client.saveRule('b1', rule(), draftOf(editOf(rule()), false));
  assert.deepEqual(r, { ok: false, message: CONFLICT, conflict: true });
  const r2 = await client.runRoutine('b1', routine());
  assert.equal(r2.ok, false); assert.match(r2.message, /まだ動いています/);
  const r3 = await setup().client.createRule('b1', draftOf(newEdit('rule', PAGE), true));
  assert.deepEqual(r3, { ok: false, message: RULES_UNAVAILABLE });
  const r4 = await setup({ routes: { [`PUT /api/v1/app/bindings/b1/rules/${ENC}`]: { status: 404, body: { code: 'rule-not-found' } } } }).client.saveRule('b1', rule(), draftOf(editOf(rule()), false));
  assert.match(r4.message, /見つかりません/);
});

test('口（中継）: 保存の 202 と item は保存できたとして扱う。反映待ちの 409 はその文を出し conflict にしない', async () => {
  const item = { ...rule(), title: '直した' };
  const ok = await setup({ routes: { [`PUT /api/v1/app/bindings/b1/rules/${ENC}`]: { status: 202, body: { ok: true, applied: false, id: 'q1', item } } } }).client.saveRule('b1', rule(), draftOf(editOf(rule()), false));
  assert.equal(ok.ok, true); assert.equal(ok.item.title, '直した');
  const pending = await setup({ routes: { [`PUT /api/v1/app/bindings/b1/rules/${ENC}`]: { status: 409, body: { code: 'rule-change-pending' } } } }).client.saveRule('b1', rule(), draftOf(editOf(rule()), false));
  assert.equal(pending.ok, false); assert.equal(pending.conflict, undefined); assert.match(pending.message, /反映待ち/);
});

test('口: 種類の違う下書きは送らない。応答に item が無い時は「分かりません」と出す。通信の失敗も文で返す', async () => {
  const { client, calls } = setup({ routes: { [`PUT /api/v1/app/bindings/b1/rules/${ENC}`]: { status: 200, body: {} } } });
  const bad = await client.saveRule('b1', rule(), draftOf(editOf(routine()), false));
  assert.equal(bad.ok, false); assert.equal(calls.length, 0);
  const r = await client.saveRule('b1', rule(), draftOf(editOf(rule()), false));
  assert.equal(r.ok, false); assert.match(r.message, /分かりません/);
  const down = createHttpClient({ baseUrl: BASE, store: mem('TOK'), openAuth: async () => null, fetch: async () => { throw new Error('offline'); } });
  const r2 = await down.saveRule('b1', rule(), draftOf(editOf(rule()), false));
  assert.equal(r2.ok, false); assert.match(r2.message, /通信できませんでした/);
});

test('口: 履歴は GET rules/:id/history?type=…。消されたルール（rule-not-found）は gone', async () => {
  const { client, calls } = setup({ routes: {
    [`GET /api/v1/app/bindings/b1/rules/${ENC}/history`]: { status: 200, body: { versions: [{ versionId: 'v2', version: 2, current: true }, { versionId: 'v1', version: 1 }, { bad: 1 }] } },
  } });
  const h = await client.ruleHistory('b1', rule());
  assert.deepEqual(h.map(v => v.versionId), ['v2', 'v1']); assert.equal(calls[0].search, '?type=rule');
  assert.equal(await setup().client.ruleHistory('b1', rule()), null);
  const gone = setup({ routes: { [`GET /api/v1/app/bindings/b1/rules/${ENC}/history`]: { status: 404, body: { code: 'rule-not-found' } } } });
  assert.equal(await gone.client.ruleHistory('b1', rule()), 'gone');
  assert.match(RULE_GONE, /消されています/);
});

// モック 803 行: 「このバージョンに戻す」は古い版の中身を欄に開くだけ。書くのは人が「保存」を押した時の普通の PUT
test('口: 版の中身は GET rules/:id/history/:versionId で読むだけ（書かない）。その版にルールが無い時は deleted。戻す専用の書く口は持たない', async () => {
  const old = rule({ title: '前の題', hash: 'H0', version: 1 });
  const { client, calls } = setup({ routes: {
    [`GET /api/v1/app/bindings/b1/rules/${ENC}/history/v1`]: { status: 200, body: { item: old } },
    [`GET /api/v1/app/bindings/b1/rules/${ENC}/history/v0`]: { status: 200, body: { deleted: true } },
  } });
  const r = await client.ruleAtVersion('b1', rule(), 'v1');
  assert.equal(r.ok, true); assert.equal(r.item.title, '前の題');
  assert.equal(calls[0].key, `GET /api/v1/app/bindings/b1/rules/${ENC}/history/v1`); assert.equal(calls[0].search, '?type=rule');
  assert.deepEqual(await client.ruleAtVersion('b1', rule(), 'v0'), { ok: true, deleted: true });
  assert.ok(calls.every(c => c.key.startsWith('GET '))); // 読むだけ
  assert.equal(client.restoreRule, undefined);
  assert.match((await setup().client.ruleAtVersion('b1', rule(), 'v1')).message, /まだ使えません/);
  assert.match(VERSION_NO_RULE, /戻せません/);
  assert.equal(openedVersionToast({ version: 3 }), 'バージョン 3 の中身を開きました。保存すると新しいバージョンとして戻ります');
  // 版の中身を欄に入れても、保存は今の版の hash を付けた PUT
  const e = versionEdit(old, { version: 1 });
  const s = setup({ routes: { [`PUT /api/v1/app/bindings/b1/rules/${ENC}`]: { status: 200, body: { item: rule({ title: '前の題', hash: 'H3', version: 3 }) } } } });
  await s.client.saveRule('b1', rule(), draftOf(e, false));
  assert.equal(s.calls[0].body.expectedHash, 'H1'); assert.equal(s.calls[0].body.title, '前の題'); assert.equal(s.calls[0].body.note, 'バージョン 1 に戻した');
});

test('口: 形の合わない値を落とした行は damaged にし、保存しない（黙って消さない）', async () => {
  assert.equal(toRuleItem(rule()).damaged, undefined);
  assert.equal(toRuleItem({ ...rule(), agents: ['a1', 3] }).damaged, true);
  assert.equal(toRuleItem({ ...rule(), sources: ['', 'メール'] }).damaged, true);
  assert.equal(toRuleItem({ ...rule(), routes: [{ channel: 'c' }] }).damaged, true);
  assert.equal(toRuleItem({ ...routine(), concurrency: 'nope' }).damaged, true);
  assert.equal(toRuleItem({ ...routine(), status: 'x' }).damaged, true);
  const bad = toRuleItem({ ...rule(), agents: ['a1', 3] });
  const { client, calls } = setup();
  const r = await client.saveRule('b1', bad, draftOf(editOf(bad), false));
  assert.deepEqual(r, { ok: false, message: DAMAGED }); assert.equal(calls.length, 0);
  assert.match(DAMAGED, /サーバーの値の形が合わないので保存できません/);
});

test('口: 作るは POST rules（201）・今すぐ動かすは POST rules/:id/run・秘書に頼むは POST rules/draft（空は送らない）', async () => {
  const { client, calls } = setup({ routes: {
    'POST /api/v1/app/bindings/b1/rules': { status: 201, body: { item: rule({ id: 'rules/routing/new.md', version: 1 }) } },
    'POST /api/v1/app/bindings/b1/rules/rt1/run': { status: 202, body: {} },
    'POST /api/v1/app/bindings/b1/rules/draft': { status: 201, body: { threadId: 't9', agentId: 'a3', issueId: 'i9' } },
  } });
  const e = { ...newEdit('rule', PAGE), title: '新しい', body: '中身' };
  const c1 = await client.createRule('b1', draftOf(e, true));
  assert.equal(c1.ok, true); assert.equal(calls[0].body.kind, 'routing'); assert.equal(calls[0].body.note, 'iPhone で作った');
  assert.deepEqual(await client.runRoutine('b1', routine()), { ok: true });
  assert.deepEqual(calls[1].body, { type: 'routine' });
  assert.deepEqual(await client.askRuleDraft('b1', '  '), { ok: false, message: '頼みたいことを書いてください' });
  assert.equal(calls.length, 2);
  const a = await client.askRuleDraft('b1', '請求のルールを作って', rule());
  assert.deepEqual(a, { ok: true, threadId: 't9', agentId: 'a3', issueId: 'i9' });
  assert.deepEqual(calls[2].body, { text: '請求のルールを作って', ruleId: R, type: 'rule' });
  assert.match((await setup().client.askRuleDraft('b1', 'x')).message, /まだ使えません/);
});

// ---- 一覧の絞り込み（種類・担当・情報源）

test('絞り込み: 種類の中は「どれか」、種類の間は「どれも」。全員のルールはどの担当にも入る', () => {
  const f = toggle(emptyFilter(), 'type', 'rule');
  assert.deepEqual(visible(PAGE.items, f).map(x => x.id), [R, 'rules/format/b.md']);
  const g = toggle(emptyFilter(), 'agent', 'a2');
  assert.deepEqual(visible(PAGE.items, g).map(x => x.id), ['rules/format/b.md', 'rt1']); // 全員のルールと、a2 の定期実行
  const h = toggle(toggle(emptyFilter(), 'agent', 'a1'), 'src', 'メール');
  assert.deepEqual(visible(PAGE.items, h).map(x => x.id), [R, 'rt2']);
  assert.equal(filterSize(h), 2);
  assert.deepEqual(selectedChips(PAGE, h).map(s => s.label), ['事務担当', 'メール']);
  assert.equal(matches(PAGE.items[0], h, 'agent'), true);
});

test('絞り込み: 選択肢の数は押した後の数で、少ない物から並べ、0 の物は出さない（選んでいる物は残す）', () => {
  const os = options(PAGE, emptyFilter(), 'agent');
  // 秘書（a3）は全員のルール 1 つだけ・事務担当は 3・インフラ担当は 2
  assert.deepEqual(os.map(o => [o.label, o.n]), [['秘書', 1], ['インフラ担当', 2], ['事務担当', 3]]);
  const f = toggle(emptyFilter(), 'src', 'Slack');
  const ts = options(PAGE, f, 'type');
  assert.deepEqual(ts.map(o => [o.label, o.n]), [['定期実行', 1]]);
  const kept = options(PAGE, toggle(f, 'type', 'rule'), 'type');
  // 選んでいる「判断のルール」を外すと、Slack の 1 つ（定期実行）が見える
  assert.deepEqual(kept.map(o => [o.label, o.n, o.on]), [['判断のルール', 1, true], ['定期実行', 1, false]]);
  // codex の差し戻し: 判断のルールを選んだ後の「定期実行」の数は、押した後（どちらか）の数 = 全部
  const onlyRule = toggle(emptyFilter(), 'type', 'rule');
  const byType = Object.fromEntries(options(PAGE, onlyRule, 'type').map(o => [o.v, o.n]));
  assert.equal(byType.routine, PAGE.items.length);
  assert.equal(byType.rule, PAGE.items.length); // 外すと絞り込みなし
});

test('一覧の札: 種類・使うタイミング（定期実行は動いている／止めている）・担当（空は全員）。下の一行は バージョン か 間隔と次', () => {
  assert.deepEqual(itemTags(PAGE, PAGE.items[0]).map(t => t.label), ['判断のルール', '毎回', '事務担当']);
  assert.deepEqual(itemTags(PAGE, PAGE.items[1]).map(t => t.label), ['判断のルール', '関係する時だけ', ALL_AGENTS]);
  assert.deepEqual(itemTags(PAGE, PAGE.items[3]).map(t => t.label), ['定期実行', '止めている', '事務担当']);
  assert.deepEqual(agentNames(PAGE, rule({ agents: ['zz'] })), ['zz']); // 一覧に無い担当は id のまま
  assert.match(itemSub(PAGE.items[0]), /^バージョン 2/);
  assert.equal(itemSub(PAGE.items[3]), '毎日 08:30・次 止めています');
  assert.equal(countLine(PAGE), '判断のルール 2・定期実行 2');
  assert.equal(countLine(null), 'まだ使えません');
});

// ---- 定期実行の間隔（mock の schedText・cronOf と同じ言い方と形）

test('間隔: cron を画面の欄に読み、同じ cron に書き戻す。画面で作れない形は「自分で書く」で中身を変えない', () => {
  for (const c of ['10 8-20 * * *', '30 8 * * *', '0 9 * * 1-5', '0 9 * * 1', '0 9 1 * *', '15 * * * *', '0 9 * * 0,6']) assert.equal(cronOf(parseCron(c)), c, c);
  assert.equal(schedText(parseCron('10 8-20 * * *')), '毎日の 8 時〜20 時、毎時 10 分');
  assert.equal(schedText(parseCron('0 9 * * 1-5')), '平日（月〜金） 09:00');
  assert.equal(schedText(parseCron('0 9 * * 1')), '毎週 月曜 09:00');
  assert.equal(schedText(parseCron('0 9 1 * *')), '毎月 1 日 09:00');
  for (const c of ['*/5 * * * *', '0 9 * 1 *', '0 9 31 * *', '7 8-20 * * *', 'x', '0 9 * * MON']) {
    const s = parseCron(c); assert.equal(s.freq, 'cron', c); assert.equal(cronOf(s), c.trim());
  }
  assert.equal(schedText(parseCron('*/5 * * * *')), '自分で書いた形: */5 * * * *');
});

test('間隔: 週に 1 回は月曜だけ・毎時と毎日で 1 日しか無ければ毎日・自分で書くに変えると今の形が入る・最後の曜日は外さない', () => {
  const s = parseCron('0 9 * * 1-5');
  assert.deepEqual(withFreq(s, 'weekly').days, [1]);
  assert.deepEqual(withFreq(parseCron('0 9 * * 3'), 'daily').days, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(withFreq(s, 'cron').cron, '0 9 * * 1-5');
  assert.deepEqual(toggleDay(parseCron('0 9 * * 3'), 3).days, [3]);
  assert.deepEqual(toggleDay(s, 1).days, [2, 3, 4, 5]);
});

// ---- 編集の下書きと保存の前の確かめ（rule-file.mjs の上限と同じ）

test('下書き: 開いた物から作り、note は空から書く。「全員」を押すと担当の列は空（= 全員）。回し先はそのまま送り返す', () => {
  const e = editOf(rule({ routes: [{ channel: 'c', agent: 'a1' }] }));
  assert.equal(e.note, '');
  const all = toggleAgent(e, null); assert.deepEqual(all.agents, []);
  const two = toggleAgent(all, 'a2'); assert.deepEqual(two.agents, ['a2']);
  const d = draftOf({ ...two, note: '担当を変えた' }, false);
  assert.deepEqual(d.routes, [{ channel: 'c', agent: 'a1' }]); assert.equal(d.note, '担当を変えた');
  const n = newEdit('routine', PAGE, 'a3');
  assert.equal(n.agentId, 'a3'); assert.equal(n.timezone, 'Asia/Tokyo'); // 今ある定期実行の時間帯に合わせる
  assert.equal(draftOf({ ...n, title: 't', body: 'b', sched: { ...n.sched, time: '9:05' } }, true).cron, '5 9 * * 1-5');
  assert.equal(newEdit('rule', PAGE).timing, 'on-demand'); assert.equal(newEdit('rule', PAGE).kind, 'routing');
});

test('確かめ: タイトル・中身は要る・タイトル 120 字まで・何を変えたかは 1 行 200 字まで・新しい判断のルールは分類が要る・定期実行は担当と時刻と cron の形', () => {
  const ok = { ...newEdit('rule', PAGE), title: 't', body: 'b' };
  assert.equal(checkEdit(ok, true), null);
  assert.match(checkEdit({ ...ok, title: ' ' }, true), /タイトル/);
  assert.match(checkEdit({ ...ok, title: 'x'.repeat(121) }, true), /120/);
  assert.match(checkEdit({ ...ok, body: '' }, true), /中身/);
  assert.match(checkEdit({ ...ok, note: 'a\nb' }, true), /1 行/);
  assert.match(checkEdit({ ...ok, note: 'x'.repeat(201) }, true), /200/);
  assert.match(checkEdit({ ...ok, kind: '' }, true), /分類/);
  assert.equal(checkEdit({ ...ok, kind: '' }, false), null); // 既にある物は置き場が決まっている
  const rt = { ...newEdit('routine', PAGE), title: 't', body: 'b' };
  assert.equal(checkEdit(rt, true), null);
  assert.match(checkEdit({ ...rt, agentId: '' }, true), /担当/);
  assert.match(checkEdit({ ...rt, sched: { ...rt.sched, time: '25:00' } }, true), /時刻/);
  assert.match(checkEdit({ ...rt, sched: { ...rt.sched, freq: 'cron', cron: '0 9 *' } }, true), /5 つ/);
  assert.match(checkEdit({ ...rt, sched: { ...rt.sched, freq: 'hourly', h1: 20, h2: 8 } }, true), /何時から/);
  assert.match(checkEdit({ ...rt, sched: { ...rt.sched, freq: 'monthly', dom: 31 } }, true), /何日/);
});

test('履歴の一行: バージョン・時・書いた人（照合が戻した版はそう出す）・消した版', () => {
  assert.equal(versionLine({ versionId: 'v', version: 3, at: null, byName: '自分', note: null, deleted: false, byReconcile: false, current: true }), 'バージョン 3 自分');
  assert.equal(versionLine({ versionId: 'v', version: 4, at: null, byName: '機械', note: null, deleted: false, byReconcile: true, current: false }), 'バージョン 4 照合が戻した');
  assert.match(versionLine({ versionId: 'v', version: 2, at: null, byName: '自分', note: null, deleted: true, byReconcile: false, current: false }), /（消した）/);
});

// ---- 画面の行き来

test('行き来: 会社 → 業務ルール → 1 つ。題は 業務ルール・判断のルール／定期実行。戻るは 1 つ下の画面の名前。開くたびに別の番号', () => {
  const s = push(push(root('company'), { name: 'rules' }), ruleRoute(rule(), 'rule'));
  assert.equal(titleOf(s[1]), '業務ルール');
  assert.equal(titleOf(s[2]), '判断のルール');
  assert.equal(titleOf(ruleRoute(null, 'routine')), '定期実行');
  assert.equal(backLabel(s), '‹ 業務ルール');
  assert.notEqual(ruleRoute(rule(), 'rule').open, ruleRoute(rule(), 'rule').open);
  assert.equal(ruleRoute(routine(), 'rule').type, 'routine'); // 開いた物の種類が先
});

// ---- fake（画面の確かめ用）: 版・ほかの人の直し・戻す・口が無い時

test('fake: 保存すると新しいバージョンになり履歴に残る。中身が同じなら版は増えない。開いた後にほかの人が直していたら断る', async () => {
  const f = createFakeClient();
  const p = await f.listRules('o1');
  assert.ok(p.items.some(x => x.type === 'rule') && p.items.some(x => x.type === 'routine'));
  const x = p.items.find(i => i.type === 'rule');
  const same = await f.saveRule('o1', x, draftOf({ ...editOf(x), note: x.note }, false));
  assert.equal(same.item.version, x.version); // 中身が同じなら版は増えない（note も頭の欄なので、前と同じ一行にして確かめる）
  const e = { ...editOf(x), body: `${x.body}\n足した一行`, note: '一行足した' };
  const r = await f.saveRule('o1', x, draftOf(e, false));
  assert.equal(r.ok, true); assert.equal(r.item.version, x.version + 1); assert.notEqual(r.item.hash, x.hash);
  const h = await f.ruleHistory('o1', r.item);
  assert.equal(h[0].current, true); assert.equal(h[0].note, '一行足した'); assert.equal(h.length, 2);
  // 古い hash のまま保存すると断る
  const stale = await f.saveRule('o1', x, draftOf(e, false));
  assert.deepEqual(stale, { ok: false, message: CONFLICT, conflict: true });
  f.touchRule(r.item.id);
  assert.equal((await f.saveRule('o1', r.item, draftOf(e, false))).conflict, true);
});

test('fake: 前のバージョンの中身を開くだけでは書かない。保存すると、その中身で新しいバージョンになる（ほかは巻き戻さない）', async () => {
  const f = createFakeClient();
  const p = await f.listRules('o1');
  const [x, other] = p.items.filter(i => i.type === 'rule');
  const r = await f.saveRule('o1', x, draftOf({ ...editOf(x), title: '直した題', note: '題を直した' }, false));
  const h = await f.ruleHistory('o1', r.item);
  const first = h.find(v => !v.current);
  const opened = await f.ruleAtVersion('o1', r.item, first.versionId);
  assert.equal(opened.ok, true); assert.equal(opened.item.title, x.title);
  assert.equal((await f.listRules('o1')).items.find(i => i.id === x.id).version, r.item.version); // 開いただけでは版は増えない
  const back = await f.saveRule('o1', r.item, draftOf(versionEdit(opened.item, first), false));
  assert.equal(back.ok, true); assert.equal(back.item.title, x.title); assert.equal(back.item.version, r.item.version + 1);
  const after = await f.listRules('o1');
  assert.equal(after.items.find(i => i.id === other.id).version, other.version); // ほかのルールはそのまま
  assert.equal(f.restoreRule, undefined);
});

// ---- PR #233 の独立レビューの P3

test('P3: 間隔の欄を触っていない時は元の cron をそのまま送り、「次」も今の物を出す。触ったら画面の欄から作る', () => {
  for (const c of ['0 9 * * 7', '09 9 * * 1,2,3,4,5', '0 9 * * 0-6']) {
    const cur = routine({ cron: c, nextRunAt: '2026-11-30T00:00:00.000Z' });
    const e = editOf(cur);
    assert.equal(draftOf(e, false).cron, c, c);
    assert.equal(editCron(e), c);
    assert.equal(nextPreview(e, cur), nextText(cur));
    assert.notEqual(nextPreview(e, cur), '保存すると決まる');
    const t = withSched(e, withFreq(e.sched, 'weekly'));
    assert.equal(draftOf(t, false).cron, cronOf(t.sched));
    assert.equal(nextPreview(t, cur), '保存すると決まる');
  }
  // 版の中身を開いた時も、その版の cron をそのまま
  assert.equal(draftOf(versionEdit(routine({ cron: '0 9 * * 7' }), { version: 1 }), false).cron, '0 9 * * 7');
});

test('P3: タイトルの改行は断る', () => {
  const ok = { ...newEdit('rule', PAGE), title: 't', body: 'b' };
  assert.match(checkEdit({ ...ok, title: 'a\nb' }, true), /1 行/);
});

test('P3: 一覧を読めていない時は「＋ 手で作る」を出さない', () => {
  const f = () => undefined;
  assert.deepEqual(rulesBarActions(null, f), []);
  assert.deepEqual(rulesBarActions(PAGE, f).map(a => a.label), ['＋ 手で作る']);
});

test('P3: 一覧に無い担当の id は「不明の担当」で出し、押すと外せる', () => {
  const e = editOf(rule({ agents: ['a1', 'zz'] }));
  assert.deepEqual(unknownAgents(PAGE, e.agents), ['zz']);
  assert.equal(unknownAgentLabel('zz'), '不明の担当（zz）');
  assert.deepEqual(toggleAgent(e, 'zz').agents, ['a1']);
  assert.deepEqual(unknownAgents(PAGE, ['a1']), []);
});

test('P3: 会社の画面の業務ルールの行の「新しい」は、7 日の内に直された物がある時だけ', () => {
  const now = Date.parse('2026-11-28T00:00:00Z');
  assert.equal(hasNew({ ...PAGE, items: [rule({ updatedAt: '2026-11-25T00:00:00Z' })] }, now), true);
  assert.equal(hasNew({ ...PAGE, items: [rule({ updatedAt: '2026-11-10T00:00:00Z' }), routine()] }, now), false);
  assert.equal(hasNew(null, now), false);
});

test('fake: 定期実行も保存・作る・今すぐ動かす。秘書に頼むと秘書の話ができる。rules: false は口の無いサーバー', async () => {
  const f = createFakeClient({ replyAfterMs: 0 });
  const p = await f.listRules('o1');
  const rt = p.items.find(i => i.type === 'routine' && i.status === 'active');
  const e = editOf(rt);
  const r = await f.saveRule('o1', rt, draftOf({ ...withSched(e, withFreq(e.sched, 'weekly')), note: '週に 1 回にした' }, false));
  assert.equal(r.ok, true); assert.notEqual(r.item.revisionId, rt.revisionId); assert.match(r.item.cron, / 1$/);
  const c = await f.createRule('o1', draftOf({ ...newEdit('rule', p), title: '新しい決まり', body: '中身' }, true));
  assert.equal(c.ok, true); assert.equal(c.item.version, 1);
  assert.equal((await f.listRules('o1')).items[0].id, c.item.id); // 作った物は上に出る
  assert.deepEqual(await f.runRoutine('o1', r.item), { ok: true });
  const a = await f.askRuleDraft('o1', '請求書のルールを作って');
  assert.equal(a.ok, true); assert.ok(a.threadId);
  const ms = await f.listMessages('o1', a.threadId);
  assert.equal(ms.messages[0].text, '請求書のルールを作って');
  const off = createFakeClient({ rules: false });
  assert.equal(await off.listRules('o1'), null);
  assert.deepEqual(await off.askRuleDraft('o1', 'x'), { ok: false, message: RULES_UNAVAILABLE });
});
