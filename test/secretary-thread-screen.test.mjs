// 秘書との話の画面（タスクボードの「秘書」と AI カンパニーの「秘書」）: 今日の話に続ける・新しい話・これまでの話。
// Tier A: 画面を node で描いて押し、偽の本体（fetch）に書いた物で確かめる
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import * as T from '../plugins/board/src/thread-lib.mjs';
import { makeAskStore, newRequestId, sendReply, isTalk } from '../plugins/board/src/ask-lib.mjs';
import { firstSay } from '../plugins/board/src/case-lib.mjs';
import { createHandlers } from '../plugins/board/src/worker.mjs';
import { DAILY_DEFAULTS, DAILY_ORIGIN } from '../plugins/secretary/src/daily.mjs';
import { CHAT_ORIGIN_KIND } from '../plugins/mobile/src/chat.mjs';
import { createApi } from '../plugins/office/src/api.mjs';
register('./fixtures/react-alias-hooks.mjs', import.meta.url);
const R = await import('./fixtures/mini-react.mjs');
const h = R.createElement;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TZ = 'Asia/Tokyo', TODAY = T.dayAt(Date.now(), TZ), OLD = T.dayAt(Date.now() - 86_400_000, TZ);
const ctx = { secretaryId: 'sec', myUserId: 'me', timeZone: TZ };
const iso = min => new Date(Date.now() - min * 60_000).toISOString();
const talk = (id, x = {}) => ({ id, title: id, status: 'done', originKind: 'manual', assigneeAgentId: 'sec', createdByUserId: 'me', parentId: null, createdAt: iso(60), updatedAt: iso(30), ...x });
const daily = (id, day, x = {}) => talk(id, { title: `今日の秘書 ${day}`, ...x });

// 偽の本体。issues は会社ごと。down: 読めなくする URL の形
function host(issues, { down = null, postDrop = false } = {}) {
  const comments = {}, writes = []; let n = 0;
  const s = { writes, comments, down, postDrop };
  const put = (id, body) => { const l = comments[id] ||= [], old = body.clientRequestId && l.find(x => x.clientRequestId === body.clientRequestId); if (old) return old; const x = { id: `c${++n}`, body: body.body, clientRequestId: body.clientRequestId, authorUserId: 'me', createdAt: iso(0) }; l.push(x); return x; };
  s.fetch = async (url, init = {}) => {
    if (s.hold?.test(url)) await new Promise(() => {});
    const method = init.method || 'GET', u = new URL(url, 'http://x'), body = init.body ? JSON.parse(init.body) : null;
    const ok = j => ({ ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) });
    if (s.down?.test(url)) return { ok: false, status: 500, json: async () => ({ error: 'down' }), text: async () => '{}' };
    if (/get-session/.test(url)) return ok({ user: { id: 'me', name: '花子' } });
    const c = /\/api\/issues\/([^/]+)\/comments/.exec(u.pathname);
    if (c && method === 'GET') return ok(comments[c[1]] || []);
    if (method === 'POST') {
      writes.push([u.pathname, body]);
      if (c) { if (s.late) { const wait = s.late; s.late = null; return wait.then(() => ok(put(c[1], body))); } const x = put(c[1], body); if (s.postDrop) { s.postDrop = false; throw new Error('connection lost'); } return ok(s.blank ? null : x); }
      return ok({ id: 'new1' });
    }
    const co = /companies\/([^/]+)\/issues/.exec(u.pathname);
    if (co) return ok((issues[co[1]] || []).filter(i => i.originKind === u.searchParams.get('originKind')));
    return ok([]);
  };
  return s;
}
async function desk(s, { companyId = 'CO', secretary = { state: 'ok', id: 'sec', name: '秘書', timeZone: TZ }, rows = [] } = {}) {
  const saved = { fetch: globalThis.fetch, window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { fetch: s.fetch, window: {}, document: { visibilityState: 'visible' } });
  const { DeskView } = await import('../plugins/board/src/desk.mjs');
  const opened = [], api = createApi(s.fetch), hrefOf = i => `/x/${i.id}`, openCase = id => () => opened.push(id), t = k => k;
  const el = (cid, sec) => h(DeskView, { api, t, rows, agents: [], hrefOf, openCase, onChanged() {}, secretary: { data: sec, loading: false, error: null }, companyId: cid });
  const root = R.render(el(companyId, secretary)); await R.settle(20);
  const at = (k, v) => R.byAttr(root.tree, k, v);
  return {
    root, opened, at,
    move: async (cid, sec) => { root.update(el(cid, sec)); await R.settle(20); },
    write: async text => { at('data-ask-text').props.onChange({ target: { value: text } }); await R.settle(); },
    send: async () => { await at('data-ask-send').props.onClick(); await R.settle(20); },
    past: () => R.findAll(root.tree, n => n.props['data-past-talk']).map(R.text),
    close: () => { root.update(null); Object.assign(globalThis, saved); },
  };
}

test('画面と plugin の題・出どころが同じ（食い違うと、日別の話が画面に出ない）', () => {
  assert.ok(T.DAILY_ORIGINS.includes(DAILY_ORIGIN)); assert.equal(T.CHAT_ORIGINS[1], CHAT_ORIGIN_KIND);
  assert.equal(T.dailyDay(daily('d', TODAY)), TODAY); assert.equal(DAILY_DEFAULTS.title, '今日の秘書');
});

test('今日の話: 会社の時間帯の日付で選び、別人・別の秘書・子・取り下げ・ほかの plugin の同じでない題は選ばない', () => {
  const now = Date.parse('2026-12-22T15:30:00Z'); // 日本では 12-23 の 0:30
  const list = [daily('a', '2026-12-22'), daily('b', '2026-12-23')];
  assert.equal(T.todayThread(list, { ...ctx, now }).id, 'b'); assert.equal(T.todayThread(list, { ...ctx, timeZone: 'UTC', now }).id, 'a');
  assert.equal(T.todayThread(list, { ...ctx, timeZone: 'Nowhere/Bad', now }) === undefined, false, '読めない時間帯でも落ちない');
  for (const x of [{ createdByUserId: 'other' }, { createdByUserId: null }, { assigneeAgentId: 's2' }, { parentId: 'p' }, { status: 'cancelled' }, { originKind: 'plugin:aioffice.mobile:chat' }]) assert.equal(T.todayThread([daily('x', '2026-12-23', x)], { ...ctx, now }), null, JSON.stringify(x));
  assert.equal(T.isThread(talk('x', { originKind: 'plugin:aioffice.tasks' }), ctx), false, '予定とタスクの普通の課題は話でない');
  assert.equal(isTalk(daily('x', TODAY, { status: 'in_review', originKind: DAILY_ORIGIN }), ctx), true, '「いま決めてほしい」に混ぜない');
  assert.deepEqual(firstSay({ ...daily('x', TODAY), description: '仕組みの文' }, 'me'), [], '仕組みの書いた本文を自分の発言に見せない');
});

test('タスクボード: 今日の話があれば書き足し、「新しい話」を選んだ時だけ課題を作る。昨日の話は記録に日付つきで残る', async () => {
  const s = host({ CO: [daily('d1', TODAY), daily('d0', OLD), talk('p1', { title: 'スマホの話', originKind: CHAT_ORIGIN_KIND }), talk('o1', { title: '別人の話', createdByUserId: 'other' })] });
  const d = await desk(s);
  try {
    assert.equal(d.at('data-ask-to').props['data-ask-to'], 'today');
    assert.deepEqual(d.past().sort(), [`${OLD}今日の秘書 ${OLD}`, `${TODAY}今日の秘書 ${TODAY}`, `${T.dayAt(iso(30), TZ)}スマホの話`].sort());
    await d.write('会議室を取って'); await d.send();
    assert.deepEqual([s.writes.length, s.writes[0][0], s.writes[0][1].body], [1, '/api/issues/d1/comments', '会議室を取って']); assert.match(s.writes[0][1].clientRequestId, UUID); assert.deepEqual(d.opened, ['d1']);
    await d.at('data-ask-pick', 'new').props.onClick(); await R.settle();
    await d.write('別の相談'); await d.send();
    assert.deepEqual([s.writes[1][0], s.writes[1][1].description, s.writes[1][1].status], ['/api/companies/CO/issues', '別の相談', 'todo']);
    assert.equal(d.at('data-ask-to').props['data-ask-to'], 'today', '送った後は今日の話に戻る');
  } finally { d.close(); }
});

test('タスクボード: 今日の話が無い日は新しい話になり、話を読めない時はそう出す（空の記録に見せない）', async () => {
  const s = host({ CO: [daily('d0', OLD)] }); const d = await desk(s);
  try { assert.equal(d.at('data-ask-to'), null); await d.write('相談'); await d.send(); assert.equal(s.writes[0][0], '/api/companies/CO/issues'); } finally { d.close(); }
  const bad = await desk(host({ CO: [daily('d1', TODAY)] }, { down: /originKind=plugin/ }));
  try { assert.equal(bad.at('data-ask-thread').props['data-ask-thread'], 'error'); assert.equal(bad.at('data-past-talks').props['data-past-talks'], 'error'); } finally { bad.close(); }
});

test('会社を替えると、入力も話も前の会社の物を出さない', async () => {
  const s = host({ CO: [daily('d1', TODAY)], C2: [daily('e0', OLD, { assigneeAgentId: 'sec2' })] }); const d = await desk(s);
  try {
    await d.write('A 社の下書き');
    await d.move('C2', { state: 'ok', id: 'sec2', name: '秘書', timeZone: TZ });
    assert.equal(d.at('data-ask-text').props.value, ''); assert.equal(d.at('data-ask-to'), null); assert.deepEqual(d.past(), [`${OLD}今日の秘書 ${OLD}`]);
    await d.write('B 社の相談'); await d.send(); assert.equal(s.writes[0][0], '/api/companies/C2/issues');
    await d.move('CO', { state: 'ok', id: 'sec', name: '秘書', timeZone: TZ }); assert.equal(d.at('data-ask-text').props.value, 'A 社の下書き');
  } finally { d.close(); }
});

const sender = s => {
  const st = makeAskStore(), api = createApi(s.fetch); st.set('CO', { text: 'お願い' });
  return { st, go: (body, x = {}) => sendReply(st, 'CO', { body, issueId: 'd1', make: () => newRequestId(globalThis.crypto), add: api.addComment, ...x }) };
};
test('送り直し: 書いた後に返事だけが落ちても、同じ文を 2 つ書かない。届いた後の新しい送りは書く', async () => {
  const s = host({}, { postDrop: true }), { st, go } = sender(s);
  assert.equal(await go('お願い'), null); assert.deepEqual([st.get('CO').text, st.get('CO').err], ['お願い', 'ask_err_send']);
  assert.equal(await go('お願い'), 'd1'); assert.equal(s.comments.d1.length, 1); assert.equal(st.get('CO').text, '');
  assert.equal(await go('お願い'), 'd1'); assert.equal(s.comments.d1.length, 2);
});

test('時間切れの後に裏の送りが届いても、送り直しと合わせて 1 件・本体が書けたと答えない時は成功にせず文を残す', async () => {
  const s = host({}), { st, go } = sender(s); let arrive; s.late = new Promise(ok => { arrive = ok; });
  assert.equal(await go('お願い', { waitMs: 10 }), null); assert.deepEqual([st.get('CO').err, st.get('CO').text], ['ask_err_late', 'お願い']);
  assert.equal(await go('お願い'), 'd1'); arrive(); await new Promise(ok => setTimeout(ok, 10));
  assert.equal(s.comments.d1.length, 1);
  s.blank = true; st.set('CO', { text: '次' }); assert.equal(await go('次'), null); assert.deepEqual([st.get('CO').err, st.get('CO').text], ['ask_err_send', '次']);
});

test('時間切れの送りが届いた後、書き直して同じ文をもう一度送ると、新しい発言として必ず書かれる', async () => {
  const s = host({ CO: [daily('d1', TODAY)] }, { postDrop: true }); const d = await desk(s);
  try {
    await d.write('進めて'); await d.send(); assert.equal(s.comments.d1.length, 1); assert.equal(d.at('data-ask-text').props.value, '進めて');
    await d.write(''); await d.write('進めて'); await d.send();
    assert.equal(s.comments.d1.length, 2, '控えのせいで、書かれないまま成功にしない'); assert.equal(d.at('data-ask-text').props.value, '');
  } finally { d.close(); }
});

test('今日の話を読み終わる前は、押しても送らない（話が 2 つに分かれない）', async () => {
  const s = host({ CO: [daily('d1', TODAY)] }); s.hold = /originKind=/; const d = await desk(s);
  try {
    await d.write('急ぎ'); assert.equal(d.at('data-ask-thread').props['data-ask-thread'], 'loading'); assert.equal(!!d.at('data-ask-send').props.disabled, true);
    d.at('data-ask-text').props.onKeyDown({ key: 'Enter', ctrlKey: true, preventDefault() {} }); await R.settle(20);
    assert.deepEqual(s.writes, []); assert.equal(d.at('data-ask-text').props.value, '急ぎ');
  } finally { d.close(); }
});

test('worker: 会社の設定の時間帯と題を画面に渡す（無ければ渡さない）', async () => {
  const mk = cfg => createHandlers({ config: { get: async () => cfg }, agents: { list: async () => [{ id: 'sec', name: '秘書', status: 'idle' }] } }).secretary({ companyId: 'CO' });
  assert.deepEqual(await mk({ secretaryAgentId: 'sec', timeZone: TZ, dailyTitle: 'Today' }), { state: 'ok', id: 'sec', name: '秘書', timeZone: TZ, dailyTitle: 'Today' });
  assert.deepEqual(await mk({ secretaryAgentId: 'sec', timeZone: 9 }), { state: 'ok', id: 'sec', name: '秘書' });
});

test('AI オフィス: 秘書を押した欄にだけ、タスクボードの「秘書」への入口が出る（読めない時・別の担当には出さない）', async () => {
  const { AgentPanel } = await import('../plugins/office/src/panels.mjs');
  const show = talkHref => { const r = R.render(h(AgentPanel, { agent: { id: 'sec', name: '秘書', status: 'idle' }, work: { data: { now: [], recent: [] } }, t: k => k, onClose() {}, talkHref })); const a = R.byAttr(r.tree, 'data-agent-talk'); r.update(null); return a?.props.href ?? null; };
  assert.equal(show('/ACM/board?view=desk'), '/ACM/board?view=desk'); assert.equal(show(null), null);
  const at = (status, data) => createApi(async (url, init) => { assert.deepEqual([url, JSON.parse(init.body).companyId], ['/api/plugins/aioffice.board/data/secretary', 'CO']); return { ok: status === 200, status, json: async () => ({ data }) }; }).secretary('CO');
  assert.deepEqual(await at(200, { id: 'sec' }), { id: 'sec' }); assert.equal(await at(404), null); await assert.rejects(() => at(500));
});
