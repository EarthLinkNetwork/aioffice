// アプリの受信箱の片付いた分（mock docs/mocks/mobile-board-history-rules.html の「受信箱の片付いた分」）の RN に依らない部分。
// 通知 API の片付いた分の口の呼び方（口が無い時は「まだ見られません」）・ページ送り・日付ごとのまとまり・検索と絞り込みを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpClient, toResolved } from '../apps/mobile/src/notify/http.ts';
import { createFakeClient } from '../apps/mobile/src/notify/fake.ts';
import {
  AUTO_PAGES, BY, HISTORY_UNAVAILABLE, LOAD_FAIL_TOAST, MAX_EMPTY_PAGES, MORE_FAIL_TOAST, MORE_GONE_TOAST, RESOLVED_LIMIT, autoSearch, bodyOf, byPill, byText,
  canMore, dayLabel, days, daysBack, emptyHFilter, emptyText, filterKey, initHState, isFiltered, mergePage, nearEnd, readResolved, reduce, searchingText,
  segLabel, timeOf, toggleBy, toggleWho, visibleResolved, whenText, whoOptions,
} from '../apps/mobile/src/inbox/history.ts';

const BASE = 'https://notify.example.test';
const mem = (t = null) => ({ t, async get() { return this.t; }, async set(v) { this.t = v; }, async clear() { this.t = null; } });
// reply: 呼ばれた URL から応答を返す（既定は口の無いサーバー = code の無い 404）
function setup(reply = () => ({ status: 404, body: {} })) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ method: init.method, path: u.pathname, q: Object.fromEntries(u.searchParams), auth: init.headers?.authorization });
    const r = reply(u);
    return { status: r.status, json: async () => r.body };
  };
  return { client: createHttpClient({ baseUrl: BASE, store: mem('TOK'), fetch, openAuth: async () => null }), calls };
}
const row = (o = {}) => ({ id: 'r', bindingId: 'b1', title: '件', decision: '進める', decidedBy: 'human', decidedByName: '自分', decidedAt: '2026-11-27T05:00:00.000Z', agentName: '秘書', ...o });
const ok = (cards, extra = {}) => () => ({ status: 200, body: { state: 'resolved', cards, ...extra } });

// ---- 通知 API の片付いた分の口（GET /api/v1/app/cards?state=resolved&before=<at>&limit=50）

test('口: 片付いた分は GET /cards?state=resolved&limit=50 を Bearer つきで読み、before は渡した時だけ付ける。今の会社の物だけを返す', async () => {
  const { client, calls } = setup(ok([row({ id: '1' }), row({ id: '2', bindingId: 'b2' })]));
  const p = await client.listResolved('b1');
  assert.deepEqual(p.cards.map(x => x.id), ['1']);
  assert.equal(calls[0].method, 'GET'); assert.equal(calls[0].path, '/api/v1/app/cards'); assert.equal(calls[0].auth, 'Bearer TOK');
  assert.deepEqual(calls[0].q, { state: 'resolved', limit: String(RESOLVED_LIMIT) });
  await client.listResolved('b1', '2026-11-20T00:00:00.000Z');
  assert.deepEqual(calls[1].q, { state: 'resolved', before: '2026-11-20T00:00:00.000Z', limit: '50' });
});

test('口: 口の無いサーバー（code の無い 404）は null → 画面は「過去の分はまだ見られません」。code のある 404・ほかの失敗は例外（前の画面を残す）', async () => {
  assert.equal(await setup().client.listResolved('b1'), null);
  await assert.rejects(setup(() => ({ status: 404, body: { code: 'binding-not-found' } })).client.listResolved('b1'));
  await assert.rejects(setup(() => ({ status: 500, body: {} })).client.listResolved('b1'));
  await assert.rejects(setup(() => ({ status: 200, body: {} })).client.listResolved('b1'));
  assert.match(HISTORY_UNAVAILABLE, /過去の分はまだ見られません/);
});

test('口: state を知らない前のサーバーが判断待ちを返した時（片付いた形の行が 1 つも無い）は「まだ見られません」にする', async () => {
  const pending = [{ id: 'c1', bindingId: 'b1', v: 1, kind: 'approval', title: '承認', actions: [] }];
  assert.equal(await setup(() => ({ status: 200, body: { cards: pending } })).client.listResolved('b1'), null);
  // state: 'resolved' を返すサーバーで中身が 0 件なのは「まだ無い」（口はある）
  assert.deepEqual(await setup(ok([])).client.listResolved('b1'), { cards: [], next: null });
  // state を返さなくても、片付いた形の行があれば口はある
  assert.equal((await setup(() => ({ status: 200, body: { cards: [row({ id: '9' })] } })).client.listResolved('b1')).cards.length, 1);
});

test('口: サーバーの行の形をそろえる。id・bindingId・title・decision・decidedBy・decidedAt の合わない行は落とす', () => {
  assert.deepEqual(toResolved({ id: 7, bindingId: 'b1', title: 'T', decision: 'D', decidedBy: 'ai', decidedAt: '2026-11-27T00:00:00Z', decidedByName: null, ref: '' }),
    { id: '7', bindingId: 'b1', title: 'T', decision: 'D', decidedBy: 'ai', decidedAt: '2026-11-27T00:00:00Z', decidedByName: '', agentName: '' });
  assert.equal(toResolved(row({ ref: 'OPS-1' })).ref, 'OPS-1');
  for (const bad of [null, 'x', row({ id: '' }), row({ bindingId: undefined }), row({ title: 3 }), row({ decision: undefined }), row({ decidedBy: 'me' }), row({ decidedAt: 'きのう' })])
    assert.equal(toResolved(bad), null, JSON.stringify(bad));
});

test('口: 次に読む所。サーバーの next があればそれ・null なら終わり・無ければ 50 枚来た時だけ一番古い時。進まない時は止める', async () => {
  assert.equal((await setup(ok([row()], { next: 'N' })).client.listResolved('b1')).next, 'N');
  assert.equal((await setup(ok([row()], { next: null })).client.listResolved('b1')).next, null);
  assert.equal((await setup(ok([row()])).client.listResolved('b1')).next, null); // 50 枚に足りない = 前はもう無い
  const full = Array.from({ length: 50 }, (_, i) => row({ id: `r${i}`, bindingId: i % 2 ? 'b2' : 'b1', decidedAt: new Date(Date.UTC(2026, 10, 27, 12) - i * 60000).toISOString() }));
  const p = await setup(ok(full)).client.listResolved('b1');
  assert.equal(p.cards.length, 25);
  assert.equal(p.next, full[49].decidedAt); // ほかの会社の行も含めた一番古い時（今の会社の物を飛ばさない）
  assert.equal((await setup(ok([row()], { next: 'B' })).client.listResolved('b1', 'B')).next, null);
});

test('ページ: 今の会社の物が無いページは続けて読み、上限で止める。口が無ければ null', async () => {
  const seen = [];
  const pages = { undefined: { cards: [], next: 'a' }, a: { cards: [], next: 'b' }, b: { cards: [row({ id: 'x' })], next: 'c' } };
  const p = await readResolved(async b => { seen.push(b); return pages[String(b)]; });
  assert.deepEqual(seen, [undefined, 'a', 'b']); assert.deepEqual(p.cards.map(x => x.id), ['x']); assert.equal(p.next, 'c');
  let n = 0;
  const empty = await readResolved(async () => { n++; return { cards: [], next: `p${n}` }; }, 'start');
  assert.equal(n, MAX_EMPTY_PAGES); assert.deepEqual(empty, { cards: [], next: `p${MAX_EMPTY_PAGES}` });
  assert.equal(await readResolved(async () => null), null);
});

test('ページ: 足したページは同じ id を 1 つにし、新しい順に並べる', () => {
  const a = [row({ id: '1', decidedAt: '2026-11-27T05:00:00Z' }), row({ id: '2', decidedAt: '2026-11-26T05:00:00Z' })];
  const b = [row({ id: '2', decidedAt: '2026-11-26T05:00:00Z' }), row({ id: '3', decidedAt: '2026-11-26T09:00:00Z' })];
  assert.deepEqual(mergePage(a, b).map(x => x.id), ['1', '3', '2']);
});

// ---- 日付ごとのまとまり・行の言葉

const NOW = new Date(2026, 10, 27, 15, 0, 0).getTime(); // 2026-11-27（金）の 15 時（端末の時刻）
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m).toISOString();

test('日付: 今日・昨日・それより前を mock の形で出す。年が違えば年を付ける', () => {
  assert.equal(dayLabel(at(27, 14), NOW), '今日 11/27（金）');
  assert.equal(dayLabel(at(26, 18), NOW), '昨日 11/26（木）');
  assert.equal(dayLabel(at(25, 8), NOW), '11/25（水）');
  assert.equal(dayLabel(new Date(2025, 11, 31, 9).toISOString(), NOW), '2025/12/31（水）');
  assert.equal(timeOf(at(27, 9, 2)), '9:02');
  assert.equal(whenText(row({ decidedAt: at(26, 18, 40) }), NOW), '昨日 11/26（木） 18:40');
});

test('日付: 日ごとにまとめ、まだ前を読む時は一番古い日の数を出さない（途中かもしれない）', () => {
  const xs = [row({ id: '1', decidedAt: at(27, 14) }), row({ id: '2', decidedAt: at(27, 9) }), row({ id: '3', decidedAt: at(25, 8) })];
  const more = days(xs, NOW, true);
  assert.deepEqual(more.map(d => [d.label, d.rows.length, d.count]), [['今日 11/27（金）', 2, 2], ['11/25（水）', 1, null]]);
  assert.deepEqual(days(xs, NOW, false).map(d => d.count), [2, 1]);
  assert.deepEqual(days([], NOW, true), []);
});

test('行: 誰が決めたか（人は名前・AI は「AI・担当」）', () => {
  assert.equal(byPill(row()), '自分');
  assert.equal(byPill(row({ decidedBy: 'ai', decidedByName: '秘書' })), 'AI・秘書');
  assert.equal(byText(row({ decidedBy: 'ai', decidedByName: '秘書' })), 'AI（秘書）');
  assert.equal(byPill(row({ decidedByName: '' })), '人');
  assert.deepEqual(BY.map(b => b.label), ['人が決めた', 'AI が決めた']);
  assert.equal(segLabel('wait', 4), '判断待ち 4'); assert.equal(segLabel('done', 4), '片付いた');
});

// ---- 検索と絞り込み

const XS = [
  row({ id: '1', title: '週のまとめ', decision: '秘書のまとめに載せた', decidedBy: 'ai', decidedByName: 'インフラ', agentName: 'インフラ' }),
  row({ id: '2', title: 'ルールを作るか', decision: '作る', agentName: '秘書' }),
  row({ id: '3', title: '記事', decision: '9:00 に出した', decidedBy: 'ai', decidedByName: '秘書', agentName: '秘書' }),
  row({ id: '4', title: '返事', decision: 'この文のまま送る', agentName: '窓口' }),
];

test('検索: タイトル・決めた中身・担当にかかる（大文字と小文字を区別しない）', () => {
  const q = s => visibleResolved(XS, { ...emptyHFilter(), q: s }).map(x => x.id);
  assert.deepEqual(q('まとめ'), ['1']);
  assert.deepEqual(q('作る'), ['2']);
  assert.deepEqual(q('窓口'), ['4']);
  assert.deepEqual(q('  '), ['1', '2', '3', '4']);
  assert.deepEqual(visibleResolved([row({ id: 'e', title: 'Gmail の振り分け' })], { ...emptyHFilter(), q: 'gmail' }).map(x => x.id), ['e']);
});

test('絞り込み: 誰が決めたか・担当で絞る。もう一度押すと外す', () => {
  let f = toggleBy(emptyHFilter(), 'ai');
  assert.deepEqual(visibleResolved(XS, f).map(x => x.id), ['1', '3']);
  assert.equal(toggleBy(f, 'ai').by, null);
  f = toggleWho(f, '秘書');
  assert.deepEqual(visibleResolved(XS, f).map(x => x.id), ['3']);
  assert.deepEqual(toggleWho(f, '秘書').who, []);
  assert.equal(isFiltered(emptyHFilter()), false); assert.equal(isFiltered(f), true);
  assert.equal(emptyText(true), '合う物はありません'); assert.equal(emptyText(false), '片付いた物はまだありません');
});

test('絞り込み: 担当の選択肢は押した後の数で、多い物から並べ、0 の物は出さない（選んでいる物は 0 でも残す）', () => {
  assert.deepEqual(whoOptions(XS, emptyHFilter()).map(o => [o.w, o.n]), [['秘書', 2], ['インフラ', 1], ['窓口', 1]]);
  const f = { ...toggleWho(emptyHFilter(), '窓口'), by: 'ai' };
  assert.deepEqual(whoOptions(XS, f).map(o => [o.w, o.n, o.on]), [['インフラ', 1, false], ['秘書', 1, false], ['窓口', 0, true]]);
});

test('下へ送る: 下の端から 400 の所まで来たら前の分を読む', () => {
  assert.equal(nearEnd({ layoutMeasurement: { height: 800 }, contentOffset: { y: 900 }, contentSize: { height: 2000 } }), true);
  assert.equal(nearEnd({ layoutMeasurement: { height: 800 }, contentOffset: { y: 0 }, contentSize: { height: 2000 } }), false);
});

// ---- fake（画面の確かめ用）

test('fake: 期間を区切らず、新しい順に 50 枚ずつ前へ読める。口の無い見本は null', async () => {
  const c = createFakeClient();
  const all = [];
  let next;
  for (let i = 0; i < 10; i++) {
    const p = await c.listResolved('o1', next);
    all.push(...p.cards); next = p.next;
    if (!next) break;
  }
  assert.equal(all.length, 120);
  assert.equal(new Set(all.map(x => x.id)).size, 120);
  for (let i = 1; i < all.length; i++) assert.ok(Date.parse(all[i - 1].decidedAt) >= Date.parse(all[i].decidedAt));
  assert.ok(all.every(x => toResolved(x))); // 本物の口と同じ形
  assert.deepEqual(await c.listResolved('o2'), { cards: [], next: null });
  assert.equal(await createFakeClient({ history: false }).listResolved('o1'), null);
});

test('fake: 判断待ちを片付けると、片付いた分の今日の所に移る（決めた中身は押した操作）', async () => {
  const c = createFakeClient();
  const [card] = await c.listCards('o1');
  assert.deepEqual(await c.act(card, 'approve'), { ok: true });
  const top = (await c.listResolved('o1')).cards[0];
  assert.equal(top.title, card.title); assert.equal(top.decision, 'Approve'); assert.equal(top.decidedBy, 'human');
  assert.equal(dayLabel(top.decidedAt, Date.now()).startsWith('今日'), true);
  // 会社と担当はカードの物（決め打ちしない）: 頼んだ担当の名前・無ければ「会社 · 担当」の担当
  assert.equal(top.bindingId, card.bindingId); assert.equal(top.agentName, '事務担当');
  const c3 = (await c.listCards('o1')).find(x => x.id === 'c3');
  await c.act(c3, 'no');
  assert.equal((await c.listResolved('o1')).cards[0].agentName, '秘書');
});

// ---- 画面の状態の移り方（History.tsx は reduce だけで状態を変える）

const page = (ids, next = null) => ({ cards: ids.map(id => row({ id, decidedAt: at(27, 10, Number(id.replace(/\D/g, '')) || 0) })), next });
const run = (s, ...es) => es.reduce((a, e) => reduce(a.s, e), { s });

test('状態: 読み始めの間は何も出さず、読めたら一覧。口が無ければ「まだ見られません」、最初から読めなければ「読めませんでした」', () => {
  const s0 = initHState();
  assert.equal(bodyOf(s0), 'none');
  const l = reduce(s0, { t: 'load' }).s;
  assert.equal(bodyOf(l), 'none'); assert.equal(l.busy, true); assert.equal(l.gen, 1);
  assert.equal(bodyOf(reduce(l, { t: 'loaded', gen: 1, page: page(['1']) }).s), 'list');
  assert.equal(bodyOf(reduce(l, { t: 'loaded', gen: 1, page: null }).s), 'unavailable');
  const f = reduce(l, { t: 'loadFailed', gen: 1 });
  assert.equal(bodyOf(f.s), 'failed'); assert.equal(f.toast, LOAD_FAIL_TOAST); assert.equal(f.s.busy, false);
});

test('状態: 使えない画面・読めなかった画面でも引いて読み直せる（load は どの状態からでも始まる）', () => {
  const un = run(initHState(), { t: 'load' }, { t: 'loaded', gen: 1, page: null }).s;
  const again = run(un, { t: 'load' }, { t: 'loaded', gen: 2, page: page(['1']) }).s;
  assert.equal(bodyOf(again), 'list'); assert.deepEqual(again.rows.map(x => x.id), ['1']);
  const failed = run(initHState(), { t: 'load' }, { t: 'loadFailed', gen: 1 }).s;
  assert.equal(bodyOf(reduce(failed, { t: 'load' }).s), 'none');
});

test('状態: 読めていた後に読み直しが失敗しても、前の一覧を残して知らせだけ出す', () => {
  const ready = run(initHState(), { t: 'load' }, { t: 'loaded', gen: 1, page: page(['1', '2']) }).s;
  const r = run(ready, { t: 'load' }, { t: 'loadFailed', gen: 2 });
  assert.equal(bodyOf(r.s), 'list'); assert.deepEqual(r.s.rows.map(x => x.id), ['1', '2']); assert.equal(r.toast, LOAD_FAIL_TOAST);
});

test('状態: 読み直しの間は前の分を読まない（busy）。前の分も同時には 1 つだけ', () => {
  const ready = run(initHState(), { t: 'load' }, { t: 'loaded', gen: 1, page: page(['5'], 'N') }).s;
  assert.equal(canMore(ready), true);
  const loading = reduce(ready, { t: 'load' }).s;
  assert.equal(canMore(loading), false);
  assert.equal(reduce(loading, { t: 'more' }).s, loading); // 断る（変わらない）
  const more = reduce(ready, { t: 'more' }).s;
  assert.equal(more.busy, true); assert.equal(canMore(more), false);
  assert.equal(reduce(more, { t: 'more' }).s, more);
  const done = reduce(more, { t: 'moreDone', gen: 1, page: page(['3'], null) }).s;
  assert.deepEqual(done.rows.map(x => x.id), ['5', '3']); assert.equal(done.next, null); assert.equal(done.busy, false);
});

test('状態: 前の分で口が無いと返っても・読めなくても、読めた一覧は消さず知らせだけ出す', () => {
  const more = run(initHState(), { t: 'load' }, { t: 'loaded', gen: 1, page: page(['5'], 'N') }, { t: 'more' }).s;
  const gone = reduce(more, { t: 'moreDone', gen: 1, page: null });
  assert.equal(bodyOf(gone.s), 'list'); assert.deepEqual(gone.s.rows.map(x => x.id), ['5']); assert.equal(gone.s.next, 'N'); assert.equal(gone.toast, MORE_GONE_TOAST);
  const failed = reduce(more, { t: 'moreFailed', gen: 1 });
  assert.deepEqual(failed.s.rows.map(x => x.id), ['5']); assert.equal(failed.toast, MORE_FAIL_TOAST); assert.equal(failed.s.busy, false);
});

test('状態: 古い回（読み直す前）の結果は捨てる', () => {
  const more = run(initHState(), { t: 'load' }, { t: 'loaded', gen: 1, page: page(['5'], 'N') }, { t: 'more' }).s;
  const reloading = reduce(more, { t: 'load' }).s;
  const r = reduce(reloading, { t: 'moreDone', gen: 1, page: page(['3']) });
  assert.equal(r.s, reloading); assert.equal(r.s.busy, true); // 読み直しの busy は残る
});

test('状態: 自動の探しの間は searching。止まると busy と searching を外し、失敗・口が無い時は知らせを出す', () => {
  const ready = run(initHState(), { t: 'load' }, { t: 'loaded', gen: 1, page: page(['5'], 'N') }).s;
  const a = reduce(ready, { t: 'autoStart' }).s;
  assert.equal(a.searching, true); assert.equal(a.busy, true); assert.equal(reduce(a, { t: 'more' }).s, a);
  const p = reduce(a, { t: 'autoPage', gen: 1, page: page(['3'], 'M') }).s;
  assert.deepEqual(p.rows.map(x => x.id), ['5', '3']); assert.equal(p.next, 'M');
  const limit = reduce(p, { t: 'autoEnd', gen: 1, end: 'limit' });
  assert.equal(limit.s.searching, false); assert.equal(limit.s.busy, false); assert.equal(limit.toast, undefined);
  assert.equal(canMore(limit.s), true); // 上限で止まっても「前の分を読む」が残る
  assert.equal(reduce(p, { t: 'autoEnd', gen: 1, end: 'failed' }).toast, MORE_FAIL_TOAST);
  assert.equal(reduce(p, { t: 'autoEnd', gen: 1, end: 'unavailable' }).toast, MORE_GONE_TOAST);
  // 読み直すと自動の探しは止まる（searching を外す・古い回の終わりは捨てる）
  const re = reduce(p, { t: 'load' }).s;
  assert.equal(re.searching, false); assert.equal(reduce(re, { t: 'autoEnd', gen: 1, end: 'stale' }).s, re);
});

// ---- 検索・絞り込みで全期間を探す（自動で前の分を読む）

test('自動の探し: 前が無くなるまで読む', async () => {
  const pages = { A: page(['1'], 'B'), B: page(['2'], 'C'), C: page(['3'], null) };
  const got = []; const asked = [];
  const end = await autoSearch({ before: 'A', list: async b => { asked.push(b); return pages[b]; }, alive: () => true, onPage: p => got.push(...p.cards.map(x => x.id)) });
  assert.equal(end, 'end'); assert.deepEqual(asked, ['A', 'B', 'C']); assert.deepEqual(got, ['1', '2', '3']);
});

test('自動の探し: 1 回の入力につき 40 ページで止める（limit）', async () => {
  let n = 0;
  const end = await autoSearch({ before: 'p0', list: async () => { n++; return { cards: [], next: `p${n}` }; }, alive: () => true, onPage: () => {} });
  assert.equal(AUTO_PAGES, 40); assert.equal(end, 'limit'); assert.equal(n, 40);
});

test('自動の探し: 入力が変わった（alive が false）ら、読んだ結果を使わずに止める。口が無い・失敗も止める', async () => {
  let alive = true; const got = [];
  const end = await autoSearch({ before: 'A', list: async () => { alive = false; return page(['1'], 'B'); }, alive: () => alive, onPage: p => got.push(p) });
  assert.equal(end, 'stale'); assert.deepEqual(got, []);
  assert.equal(await autoSearch({ before: 'A', list: async () => null, alive: () => true, onPage: () => {} }), 'unavailable');
  assert.equal(await autoSearch({ before: 'A', list: async () => { throw new Error('x'); }, alive: () => true, onPage: () => {} }), 'failed');
  let a2 = true;
  assert.equal(await autoSearch({ before: 'A', list: async () => { a2 = false; throw new Error('x'); }, alive: () => a2, onPage: () => {} }), 'stale');
});

test('自動の探し: 読んでいる間の文（N 日前まで）と、入力の鍵（並びと前後の空白は見ない）', () => {
  assert.equal(searchingText(daysBack([row({ decidedAt: at(27, 14) }), row({ decidedAt: at(20, 9) })], NOW)), 'さかのぼって探しています（7 日前まで）');
  assert.equal(daysBack([], NOW), 0);
  assert.equal(filterKey({ q: ' 請求 ', by: null, who: ['b', 'a'] }), filterKey({ q: '請求', by: null, who: ['a', 'b'] }));
  assert.notEqual(filterKey({ q: '請求', by: 'ai', who: [] }), filterKey({ q: '請求', by: null, who: [] }));
});
