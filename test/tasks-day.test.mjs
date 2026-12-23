// 予定とタスク: PC の「今日」・仕事の工程・飛び先・資料・自分の物・ほかの人が先に変えた時の断り。
// 組と工程の決まりはスマホアプリの計算（apps/mobile/src/tasks/logic.ts）と同じ答えになることを見て、画面は小さな React で描いて押す
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./fixtures/react-alias-hooks.mjs', import.meta.url);
const R = await import('./fixtures/mini-react.mjs');
const h = R.createElement;
const { mainOf, dayModel, caseBook, checksOf, checkKey, readChecks, writeChecks, personalIds, workMark, lateMark, canFinish, toItems, nextEvent } = await import('../plugins/tasks/src/ui/day-model.mjs');
const { inboxKeyOf, workLinksOf, scopeKind, readView, viewSearch } = await import('../plugins/tasks/src/ui/view-lib.mjs');
const { createTasksApi } = await import('../plugins/tasks/src/ui/api.mjs');
const { loadMaterials, TALKS } = await import('../plugins/tasks/src/ui/materials.mjs');
const { personalWork, personalItems, withPersonalPlan, lockedStep } = await import('../apps/mobile/src/tasks/logic.ts');
const { cardKeyOf } = await import('../plugins/mobile/src/relay.mjs');
const { DICT } = await import('../plugins/office/src/i18n.mjs');

const DAY = '2026-12-18';
const NOW = Date.parse('2026-12-18T03:00:00.000Z');
const ME = { userId: 'me', name: '花子', inboxProjectId: 'pjInbox1', secretaryAgentId: 'sec', roster: [{ userId: 'me', name: '花子' }, { userId: 'other', name: '太郎' }] };
const CAN = { item_status: true, item_edit: true, comment_add: true, item_archive: true, label_toggle: true, assign_user: true, item_add: true };
// 口の答えの 1 件（人の口の形）
const raw = (id, over = {}) => ({
  id, projectId: 'pjInbox1', parentId: null, kind: 'task', title: `題 ${id}`, noteExcerpt: '', note: '', status: 'todo', priority: 'medium', startDate: null, dueDate: null, dueTime: null,
  labelIds: [], sortKey: 1, completedAt: null, updatedAt: '2026-12-17T00:00:00.000Z', archivedAt: null, progress: null, handoff: null, my: { role: 'owner', assignee: false, can: CAN }, ...over,
});
const work = (n, state, over = {}) => ({ key: `k${n}`, state, issueId: `job${n}`, ...over });
const ev = (id, startsAt, endsAt, over = {}) => ({ item: raw(id, { kind: 'event', startsAt, endsAt, ...over }), startsAt, endsAt, occurrence: null });
const today = (over = {}) => ({ today: DAY, events: [], due: [], doing: [], mine: [], ai: [], carry: [], askComplete: [], ...over });
const plan = (n, mode, steps, over = {}) => ({ key: `k${n}`, issueId: `job${n}`, plan: { mode, steps }, ...over });

// 工程 3 つの仕事: 1 つ目は済み・2 つ目が今・3 つ目は後
const ROOT = raw('caseRoot1', { title: '小さな見本市の準備', work: work(1, 'todo'), progress: { done: 1, total: 3, percent: 33, leafDone: 1, leafTotal: 3, leafPercent: 33, bar: true, parentDoneOpen: 0, askComplete: false } });
const KID2 = raw('caseKid02', { title: '案内の文を確かめる', parentId: 'caseRoot1', work: work(2, 'review', { cardId: 'interaction:CO:q2' }) });
const KID3 = raw('caseKid03', { title: '印刷を頼む', parentId: 'caseRoot1', work: work(3, 'review', { cardId: 'approval:CO:a3' }) });
const FLOW = plan(1, 'flow', [{ title: '場所を決める', done: true }, { title: '案内を作る', issueId: 'job2', checks: ['日付', '地図'] }, { title: '印刷する', issueId: 'job3' }]);
const CASE_DAY = today({ mine: [ROOT, KID2, KID3] });

test('今日の組はアプリの計算と同じ id と件数になる。工程のある仕事は 1 つと数え、AI の作業待ちは自分の件数に入れない', () => {
  const t = today({
    due: [raw('dueLate01', { dueDate: '2026-12-17' }), raw('duePar001', { dueDate: DAY }), raw('dueKid001', { dueDate: DAY, parentId: 'duePar001' })],
    doing: [raw('dueLate01', { dueDate: '2026-12-17', status: 'doing' })], mine: [ROOT, KID2, KID3, raw('otherOne1', { assigneeUserId: 'other' })],
    ai: [raw('aiWait001', { work: work(9, 'working'), handoff: { state: 'claimed', agentName: '事務' } })],
  });
  const main = mainOf(t, ME, [FLOW]);
  const d = dayModel(main, null, { now: NOW });
  const app = personalWork(main);
  assert.deepEqual(d.groups.map(g => [g.parent?.id ?? null, g.items.map(i => i.id)]), app.groups.map(g => [g.parent?.id ?? null, g.items.map(i => i.id)]));
  assert.deepEqual(d.ai.map(i => i.id), ['aiWait001']);
  assert.equal(d.count, 3, '遅れ 1・親の下の 1・工程のある仕事 1');
  assert.ok(!JSON.stringify(d.groups).includes('otherOne1'));
  // 検索が親の題に当たれば下も出し、状態などの絞り込みは 1 件ずつ見る
  assert.deepEqual(dayModel(main, null, { filter: { q: 'duePar001' }, now: NOW }).groups.map(g => g.items.map(i => i.id)), [['dueKid001']]);
  assert.equal(dayModel(main, null, { filter: { q: '無い言葉' }, now: NOW }).count, 0);
  assert.equal(mainOf({ failed: true }, ME, []), null);
});

test('遅れ・持ち越し・AI の状態の印と、次の予定（終わった物・取りやめは飛ばす）', () => {
  const main = mainOf(today({ carry: [raw('carry0001', { startDate: '2026-12-17' })] }), ME, []);
  const one = o => toItems([raw('x0000001', o)])[0];
  assert.deepEqual(lateMark(one({ dueDate: '2026-12-17' }), main), { key: 'tasks_late_yesterday' });
  assert.deepEqual(lateMark(one({ dueDate: '2026-12-14' }), main), { key: 'tasks_late_days', n: 4 });
  assert.deepEqual(lateMark(main.today.carry[0], main), { key: 'tasks_carry' });
  assert.equal(lateMark(one({ dueDate: DAY }), main), null);
  const key = (state, ho) => workMark(one({ work: work(1, state), handoff: ho || null }))?.key ?? null;
  assert.deepEqual(['queued', 'working', 'review', 'failed', 'todo'].map(s => key(s)), ['tasks_work_queued', 'tasks_work_working', 'tasks_work_review', 'tasks_work_failed', null]);
  assert.equal(workMark(one({ status: 'done', work: work(1, 'review') })), null);
  const evs = mainOf(today({ events: [ev('ev1', '2026-12-18T00:00:00Z', '2026-12-18T01:00:00Z'), ev('ev2', '2026-12-18T04:00:00Z', '2026-12-18T05:00:00Z', { cancelled: true }), ev('ev3', '2026-12-18T06:00:00Z', null)] }), ME, []).today.events;
  assert.equal(nextEvent(evs, NOW).id, 'ev3');
  assert.equal(nextEvent(evs, NOW + 86400000), null);
});

test('工程: 鍵と課題の両方が合う行にだけ付け、形の違う物は捨てる。後の工程は開けない', () => {
  const book = plans => caseBook(mainOf(CASE_DAY, ME, plans), [], plans);
  const b = book([FLOW]);
  const v = b.view('caseRoot1');
  assert.deepEqual([v.done, v.current, v.sequential, v.rows[1].target?.id, v.rows[2].target], [1, 1, true, 'caseKid02', undefined]);
  assert.deepEqual([...b.locked], ['caseKid03']);
  assert.deepEqual(checksOf(v), ['日付', '地図']);
  assert.equal(book([{ ...FLOW, issueId: 'job-other' }]).view('caseRoot1'), null, '課題が違う');
  assert.equal(book([{ ...FLOW, key: 'k-other' }]).view('caseRoot1'), null, '鍵が違う');
  for (const bad of [null, { mode: 'other', steps: [{ title: 'a' }] }, { mode: 'flow', steps: [] }, { mode: 'flow', steps: [{ title: '' }] }]) assert.equal(book([{ ...FLOW, plan: bad }]).view('caseRoot1'), null);
  // 順番の無い一覧は、どれも開ける
  const list = book([plan(1, 'checklist', FLOW.plan.steps)]);
  assert.deepEqual([[...list.locked], list.view('caseRoot1').rows[2].target.id], [[], 'caseKid03']);
  // 全部済み
  const all = book([plan(1, 'flow', FLOW.plan.steps.map(s => ({ ...s, done: true })))]);
  assert.deepEqual([all.view('caseRoot1').current, [...all.locked]], [-1, []]);
});

test('確認の印: 鍵は人・会社・工程・項目で別になり、文を置かない。壊れた値と保存の失敗を扱う', () => {
  const v = caseBook(mainOf(CASE_DAY, ME, [FLOW]), [], [FLOW]).view('caseRoot1');
  const changed = [plan(1, 'flow', FLOW.plan.steps.map((s, i) => (i === 1 ? { ...s, checks: ['日付', '電話'] } : s)))];
  const v2 = caseBook(mainOf(CASE_DAY, ME, changed), [], changed).view('caseRoot1');
  const keys = [checkKey({ companyId: 'CO', userId: 'me', view: v }), checkKey({ companyId: 'C2', userId: 'me', view: v }), checkKey({ companyId: 'CO', userId: 'other', view: v }), checkKey({ companyId: 'CO', userId: 'me', view: v2 })];
  assert.equal(new Set(keys).size, 4);
  assert.match(keys[0], /^aioffice\.case\.[0-9a-z]+$/);
  const m = new Map(); const store = { getItem: k => m.get(k) ?? null, setItem: (k, x) => m.set(k, x) };
  assert.equal(writeChecks(store, keys[0], [1]), true);
  assert.deepEqual(readChecks(store, keys[0], 2), [1]);
  assert.deepEqual(readChecks(store, keys[0], 1), [], '範囲の外の位置は捨てる');
  m.set(keys[0], '{'); assert.deepEqual(readChecks(store, keys[0], 2), []);
  assert.equal(writeChecks(null, keys[0], [1]), false);
});

test('飛び先: アプリのカードの id と PC の受信箱の鍵が対になる。別の会社・まとめのカード・もう無い物は受信箱へ行かない', () => {
  assert.equal(inboxKeyOf(cardKeyOf('approval', 'CO', 'a1'), 'CO'), 'approval:a1');
  assert.equal(inboxKeyOf(cardKeyOf('decision', 'CO', 'd1'), 'CO'), 'decision:d1');
  assert.equal(inboxKeyOf(cardKeyOf('interaction', 'CO', 'q1'), 'CO'), 'issue_thread_interaction:q1');
  assert.equal(inboxKeyOf(cardKeyOf('approval', 'C2', 'a1'), 'CO'), null);
  assert.equal(inboxKeyOf(cardKeyOf('report', 'CO', 'r1'), 'CO'), null);
  assert.equal(inboxKeyOf(null, 'CO'), null);
  const w = { cardId: 'approval:CO:a1', issueId: 'job1' };
  assert.deepEqual(workLinksOf(w, 'CO', () => true), { inbox: 'approval:a1', issue: 'job1', talk: null });
  assert.equal(workLinksOf(w, 'CO', () => null).inbox, 'approval:a1', '在るか分からない時は受信箱へ');
  assert.deepEqual(workLinksOf(w, 'CO', () => false), { inbox: null, issue: 'job1', talk: null });
  assert.deepEqual(workLinksOf({ issueId: 'job1', threadId: 'c1' }, 'CO'), { inbox: null, issue: null, talk: 'job1' });
  // 単独の画面（has を渡さない）は、受信箱の画面が入っているか分からないので、元の仕事・元の会話へ
  assert.deepEqual(workLinksOf(w, 'CO', undefined), { inbox: null, issue: 'job1', talk: null });
  assert.deepEqual(workLinksOf({ ...w, threadId: 'c1' }, 'CO'), { inbox: null, issue: null, talk: 'job1' });
});

test('前の工程待ち: 親との間に済んだ物・ほかの人の担当の物が挟まっても、アプリと同じ行に錠が掛かる', () => {
  for (const mid of [{ status: 'done' }, { assigneeUserId: 'other' }]) {
    const MID = raw('caseMid01', { parentId: 'caseRoot1', ...mid });
    const DEEP = { ...KID3, parentId: 'caseMid01' };
    const main = mainOf(today({ mine: [ROOT, KID2, DEEP] }), ME, [FLOW]);
    const all = [ROOT, KID2, MID, DEEP];
    // アプリの作り方（screens/Tasks.tsx の tree）: 全部の行に、本人の未完了の行の工程だけを重ねる
    const plans = new Map(personalItems(toItems(all, []), main).filter(i => i.work?.plan).map(i => [i.id, i]));
    const tree = toItems(all, []).map(i => withPersonalPlan(i, plans.get(i.id)));
    const app = tree.filter(i => lockedStep(i, tree)).map(i => i.id);
    assert.deepEqual(app, ['caseKid03']);
    assert.deepEqual([...caseBook(main, all, [FLOW]).locked], app);
    // 一覧に間の物が無くても、開いた物の答えの親の並びでたどる
    assert.deepEqual([...caseBook(main, [DEEP], [FLOW], { item: DEEP, ancestors: [{ id: 'caseRoot1', title: 'a' }, { id: 'caseMid01', title: 'b' }] }).locked], app);
  }
});

test('自分の物: 範囲の種類として読め、ほかの人の担当・閲覧だけの物を入れない', () => {
  assert.equal(scopeKind('mine'), 'mine');
  assert.equal(readView(viewSearch({ ...readView(''), scope: 'mine' })).scope, 'mine');
  const main = mainOf(today({ mine: [raw('mine00001')] }), ME, []);
  const ids = personalIds(main, [raw('mine00001'), raw('taroDoes1', { assigneeUserId: 'other' }), raw('viewOnly1', { my: { role: 'view', can: {} } }), raw('toMe00001', { assigneeUserId: 'me', my: { role: 'view', can: {} } }), raw('finished1', { status: 'done' })], []);
  assert.deepEqual([...ids].sort(), ['mine00001', 'toMe00001']);
});

test('工程の口: 口の無い版（404）は工程なし、まだ確かめられない時は ready: false、読めない時は投げる', async () => {
  const api = (status, body) => createTasksApi('CO', async url => { assert.match(url, /^\/api\/plugins\/aioffice\.mobile\/api\/v1\/work-plans\?companyId=CO/); return { ok: status === 200, status, json: async () => body }; }).workPlans();
  assert.deepEqual(await api(404, {}), { ready: true, plans: [] });
  assert.deepEqual(await api(200, { v: 1, ready: false, plans: [] }), { ready: false, plans: [] });
  assert.deepEqual((await api(200, { v: 1, ready: true, plans: [FLOW] })).plans, [FLOW]);
  await assert.rejects(api(500, {}));
  await assert.rejects(api(200, { ready: true }));
});

const talk = (id, over = {}) => ({ id, title: '相談', status: 'in_review', originKind: 'manual', assigneeAgentId: 'sec', createdByUserId: 'me', updatedAt: '2026-12-17T00:00:00.000Z', ...over });
const say = (id, body, over = {}) => ({ id, body, authorAgentId: 'sec', createdAt: '2026-12-17T01:00:00.000Z', ...over });
const DOC = '# 会場の比べ\n親タスクID：caseRoot1\n- [x] 広さ\n- [ ] 料金\n駅から近い';

test('資料: 本人と秘書の話だけを読み、秘書の返信のうち、このタスクの印が付いた物だけを出す', async () => {
  const read = [];
  const talks = [talk('t1'), talk('t2', { createdByUserId: 'other' }), talk('t3', { assigneeAgentId: 'a9' }), ...Array.from({ length: 8 }, (_, i) => talk(`o${i}`, { updatedAt: `2026-12-1${i}T00:00:00.000Z` }))];
  const args = {
    companyId: 'CO', secretaryId: 'sec', me: 'me', item: toItems([ROOT])[0], fetchFn: async url => ({ ok: true, json: async () => (/originKind=manual/.test(url) ? talks : []) }),
    comments: async id => { read.push(id); return id === 't1' ? [say('c1', DOC), say('c2', DOC, { authorAgentId: 'a9' }), say('c3', DOC, { authorAgentId: null, authorUserId: 'me' }), say('c4', DOC.replace('caseRoot1', 'caseKid02')), say('c5', '印の無い\n長い\n返事')] : []; },
  };
  const got = await loadMaterials(args);
  assert.deepEqual(got.map(m => [m.id, m.talkId, m.title]), [['t1:c1', 't1', '会場の比べ']]);
  assert.equal(read.length, TALKS);
  assert.ok(!read.includes('t2') && !read.includes('t3'), 'ほかの人の話・ほかの担当の話は読まない');
  assert.deepEqual(await loadMaterials({ ...args, secretaryId: null }), []);
  await assert.rejects(loadMaterials({ ...args, comments: async () => { throw new Error('down'); } }), /down/);
  await assert.rejects(loadMaterials({ ...args, fetchFn: async () => ({ ok: false, status: 500 }) }));
});

test('「確認を終えてタスクを完了」は、変えられる未完了で、子が全部済んだ物だけ', () => {
  const one = o => canFinish(toItems([raw('x0000001', o)])[0]);
  assert.deepEqual([one({}), one({ status: 'done' }), one({ my: { role: 'view', can: {} } }), one({ progress: { done: 1, total: 2 } }), one({ progress: { done: 2, total: 2 } })], [true, false, false, false, true]);
});

// ── 画面
const at = item => viewSearch({ ...readView(''), item });
async function open({ search = '', day = CASE_DAY, dayStatus = () => 200, plans = { v: 1, ready: true, plans: [FLOW] }, plansStatus = 200, items = [], patch = null, talks = [], says = [], comments = 2, host = null, talkStatus = 200 } = {}) {
  const calls = [];
  const all = [...day.due, ...day.doing, ...day.mine, ...day.ai, ...items];
  const answer = (url, method, body) => {
    const p = url.split('?')[0];
    if (/setup\/api\/state/.test(url)) return [200, { lang: 'ja' }];
    if (/aioffice\.mobile/.test(p)) return [plansStatus, plans];
    if (/\/v1\/me$/.test(p)) return [200, ME];
    if (/\/v1\/projects$/.test(p)) return [200, { projects: [{ id: 'pjInbox1', name: '受け皿', isInbox: true, role: 'owner', ownerUserId: 'me', shares: [], progress: null }] }];
    if (/\/v1\/today$/.test(p)) return [dayStatus(), day];
    if (/\/v1\/labels$/.test(p)) return [200, { labels: [], owners: {} }];
    if (/\/v1\/items$/.test(p)) return [200, { items: all, nextCursor: null }];
    const one = /\/v1\/items\/([^/]+)(\/\w+)?/.exec(p);
    if (one && method === 'PATCH') return patch ? patch(one[1], body) : [200, { item: { ...all.find(i => i.id === one[1]), ...body } }];
    if (one?.[2] === '/comments') return [200, { comments: Array.from({ length: comments }, (_, i) => ({ id: `c${i}`, body: 'メモ', createdAt: '2026-12-17T00:00:00.000Z' })), nextCursor: null }];
    if (one?.[2] === '/history') return [200, { events: [] }];
    if (one?.[2] === '/notes') return [200, { notes: [] }];
    if (one && !one[2]) { const item = all.find(i => i.id === one[1]); return item ? [200, { item, children: all.filter(i => i.parentId === item.id), ancestors: [], files: item.id === 'caseKid02' ? [{ id: 'f1', kind: 'file', name: '案内.pdf' }] : [], handoff: null }] : [404, { error: 'not_found' }]; }
    if (/handoff\/preview|handoff-preview/.test(p)) return [200, { title: 'x', body: 'y' }];
    if (/\/api\/companies\/CO\/issues$/.test(p)) return [talkStatus, /originKind=manual/.test(url) ? talks : []];
    if (/\/api\/issues\/[^/]+\/comments$/.test(p)) return [200, says];
    if (/\/agents$/.test(p)) return [200, [{ id: 'sec', name: '秘書', status: 'idle' }, { id: 'a1', name: '事務', status: 'idle' }]];
    return [200, {}];
  };
  const fetch = async (url, init = {}) => {
    const method = init.method || 'GET'; const body = init.body ? JSON.parse(init.body) : null;
    calls.push([method, String(url), body]);
    const [status, out] = answer(String(url), method, body);
    return { ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => out, text: async () => JSON.stringify(out) };
  };
  const saved = { fetch: globalThis.fetch, window: globalThis.window, document: globalThis.document, setInterval: globalThis.setInterval, now: Date.now };
  const location = { pathname: '/ACM/tasks', search, hash: '', origin: 'http://localhost' };
  const put = (_s, _t, u) => { const s = String(u); location.search = s.includes('?') ? s.slice(s.indexOf('?')) : ''; };
  const on = { addEventListener() {}, removeEventListener() {} };
  const mem = new Map();
  Date.now = () => NOW;
  Object.assign(globalThis, { fetch, setInterval: () => 0, document: { visibilityState: 'visible', body: {}, activeElement: null, ...on }, window: { location, ...on, history: { state: null, pushState: put, replaceState: put }, localStorage: { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) } } });
  globalThis.__paperclipPluginBridge__ = { sdkUi: { useHostContext: () => ({ companyId: 'CO', companyPrefix: 'ACM' }), useHostNavigation: () => ({ navigate() {} }), usePluginAction: () => async () => ({}), usePluginData: () => ({ data: null, loading: false, error: null }) } };
  const { TasksPage } = await import('../plugins/tasks/src/ui/page.mjs');
  const root = R.render(h(TasksPage, { host })); await R.settle(40);
  return {
    root, calls, mem, text: () => R.text({ type: 'x', props: {}, children: root.tree.children.filter(n => n.type !== 'style') }), by: (k, v) => R.byAttr(root.tree, k, v),
    click: async n => { assert.ok(n, '押す物が無い'); await n.props.onClick({ preventDefault() {}, button: 0 }); await R.settle(40); },
    close: () => { root.update(null); Object.assign(globalThis, saved); Date.now = saved.now; delete globalThis.__paperclipPluginBridge__; },
  };
}
const attr = (s, k) => R.findAll(s.root.tree, n => n.props?.[k] != null).map(n => n.props[k]);

test('画面の今日: 自分のタスクと AI に依頼中を分け、工程のある仕事はまとめを出し、後の工程は押せない', async () => {
  const s = await open({ day: today({ mine: [ROOT, KID2, KID3, raw('single001', { title: '花を買う' })], ai: [raw('aiWait001', { title: '名簿を作る', work: work(9, 'working'), handoff: { state: 'claimed', agentName: '事務' } })], events: [ev('ev3', '2026-12-18T06:00:00Z', '2026-12-18T07:00:00Z', { title: '打ち合わせ', location: '会議室 2' })] }) });
  try {
    assert.equal(s.by('data-day-count', '2').type, 'div');
    assert.match(s.text(), /自分のタスク（2 件）/); assert.match(s.text(), /AI に依頼中（1 件）/); assert.match(s.text(), /事務 が作業中/);
    assert.match(R.text(s.by('data-today-row', 'ev3')), /次の予定.*打ち合わせ.*会議室 2/);
    assert.match(R.text(s.by('data-rail', 'today')), /3/);
    const box = s.by('data-case', 'caseRoot1');
    assert.match(R.text(box), /小さな見本市の準備1 \/ 3.*案内を作る/);
    const lock = R.byAttr(box, 'data-case-kid', 'caseKid03');
    assert.equal(R.find(lock, n => n.type === 'button').props.disabled, true); assert.match(R.text(lock), /前の工程待ち/);
    assert.equal(R.find(R.byAttr(box, 'data-case-kid', 'caseKid02'), n => n.type === 'button').props.disabled, false);
  } finally { s.close(); }
});

test('画面の中身の板: 今の作業・全工程・元の情報を並べ、受信箱へは画面の中で移る。確認の印はこのブラウザにだけ残る', async () => {
  const went = [];
  const s = await open({ search: at('caseRoot1'), host: { openInbox: k => went.push(k), hasInbox: () => true, openThread() {}, dailyTitle: undefined } });
  try {
    const flow = s.by('data-case-flow', 'caseRoot1'); assert.ok(flow, s.text());
    assert.match(R.text(s.by('data-case-now', '2')), /工程 2 \/ 3案内を作る案内の文を確かめる/);
    assert.deepEqual(R.findAll(flow, n => n.props?.['data-step']).map(n => n.props['data-st']), ['done', 'now', 'next']);
    assert.match(R.text(s.by('data-case-source', '1')), /案内\.pdf/);
    const link = R.find(s.by('data-case-now', '2'), n => n.props?.['data-go'] === 'inbox');
    assert.equal(link.props.href, '/ACM/ai-company#inbox/issue_thread_interaction%3Aq2');
    await s.click(link); assert.deepEqual(went, ['issue_thread_interaction:q2']);
    const before = s.calls.length;
    s.by('data-check', '1').props.onChange({}); await R.settle(20);
    assert.ok(s.by('data-case-checks', '1/2')); assert.deepEqual([...s.mem.values()], ['[1]']);
    assert.equal(s.calls.length, before, '正本へは送らない');
  } finally { s.close(); }
});

test('画面: 後の工程を直に開いても中身を出さない。工程が読めない・まだ確かめられない時は、そう書く', async () => {
  const s = await open({ search: at('caseKid03') });
  try { assert.ok(s.by('data-case-shut', 'caseKid03')); assert.equal(s.by('data-materials', '0'), null); assert.ok(s.by('data-open-parent', 'caseRoot1')); } finally { s.close(); }
  for (const [o, state, text] of [[{ plansStatus: 500 }, 'failed', /工程を読めませんでした/], [{ plans: { v: 1, ready: false, plans: [] } }, 'pending', /まだ確かめられません/]]) {
    const f = await open(o);
    try { assert.ok(f.by('data-plans', state), state); assert.match(f.text(), text); assert.equal(f.by('data-case', 'caseRoot1'), null); assert.match(f.text(), /印刷を頼む/, 'ほかの物は出し続ける'); } finally { f.close(); }
  }
});

test('画面の資料: 読んで、完了にできる。話が読めない時は「資料はありません」と書かない', async () => {
  const day = today({ mine: [raw('single001', { title: '会場を選ぶ' })] });
  const s = await open({ search: at('single001'), day, talks: [talk('t1')], says: [say('c1', DOC.replace('caseRoot1', 'single001') + '\n<b>太字</b>')] });
  try {
    const m = s.by('data-material', 't1:c1'); assert.ok(m, s.text());
    await s.click(R.find(m, n => n.type === 'button'));
    const paper = s.by('data-paper', 't1:c1');
    assert.match(R.text(paper), /会場の比べ.*広さ.*料金.*<b>太字<\/b>/s, '文は文字のまま');
    assert.doesNotMatch(R.text(paper), /親タスクID/);
    await s.click(s.by('data-finish', 'single001'));
    const p = s.calls.find(c => c[0] === 'PATCH');
    assert.equal(p[2].status, 'done'); assert.equal(p[2].rowVersion, '2026-12-17T00:00:00.000Z', '見ていた版を添える');
  } finally { s.close(); }
  const f = await open({ search: at('single001'), day, talkStatus: 500 });
  try { assert.ok(f.by('data-materials', 'failed')); assert.match(f.text(), /会話を読めませんでした/); assert.doesNotMatch(f.text(), /このタスクの資料はありません/); } finally { f.close(); }
});

test('画面: ほかの人が先に変えていたら、断りの文を出して読み直す', async () => {
  const s = await open({ search: at('single001'), day: today({ mine: [raw('single001')] }), patch: () => [409, { ok: false, error: 'changed_by_other', reason: 'changed_first', itemId: 'single001', byUserId: 'other' }] });
  try {
    const n = s.calls.filter(c => /\/v1\/today/.test(c[1])).length;
    const pick = R.find(R.byAttr(s.root.tree, 'data-drawer', 'single001'), x => x.type === 'select'); await pick.props.onChange({ target: { value: 'done' } }); await R.settle(40);
    assert.ok(s.by('data-err', 'tasks_err_changed_first')); assert.match(R.text(s.by('data-toast', '1')), /ほかの人が先に変えていた/);
    assert.ok(s.calls.filter(c => /\/v1\/today/.test(c[1])).length > n, '読み直す');
  } finally { s.close(); }
});

test('画面: 断られても書いたメモは残り、いまの中身と並べて、もう一度保存も取りやめもできる', async () => {
  const it = raw('single001', { title: '花を買う', note: '前のメモ' });
  const s = await open({ search: at('single001'), day: today({ mine: [it] }), patch: (_id, body) => {
    // 1 回目は、相手が先に題を変えていた
    if (body.rowVersion < '2026-12-18') { Object.assign(it, { title: '花と花びんを買う', updatedAt: '2026-12-18T01:00:00.000Z' }); return [409, { ok: false, error: 'changed_by_other', reason: 'changed_first' }]; }
    Object.assign(it, { note: body.note, updatedAt: '2026-12-18T02:00:00.000Z' }); return [200, { item: { ...it } }];
  } });
  const box = k => s.by('aria-label', DICT.ja[`tasks_f_${k}`]).props;
  const write = async v => { box('note').onChange({ target: { value: v } }); await R.settle(10); };
  try {
    await write('長いメモ'); await box('note').onBlur(); await R.settle(40);
    assert.equal(box('note').value, '長いメモ', '書いた文が残る'); assert.equal(box('title').value, '花と花びんを買う', '手を付けていない題は合わせる');
    assert.equal(R.text(s.by('data-kept-now', 'note')), '前のメモ'); assert.equal(s.by('data-kept', 'title'), null);
    await s.click(s.by('data-kept-save', 'note'));
    const p = s.calls.filter(c => c[0] === 'PATCH').map(c => c[2]);
    assert.deepEqual(p.map(b => [b.note, b.rowVersion]), [['長いメモ', '2026-12-17T00:00:00.000Z'], ['長いメモ', '2026-12-18T01:00:00.000Z']]);
    assert.equal(it.note, '長いメモ'); assert.equal(box('note').value, '長いメモ'); assert.equal(s.by('data-kept', 'note'), null);
  } finally { s.close(); }
  const f = await open({ search: at('single001'), day: today({ mine: [raw('single001', { note: '前のメモ' })] }), patch: () => [500, {}] });
  try {
    f.by('aria-label', DICT.ja.tasks_f_note).props.onChange({ target: { value: '送れない文' } }); await R.settle(10); await f.by('aria-label', DICT.ja.tasks_f_note).props.onBlur(); await R.settle(40);
    assert.equal(f.by('aria-label', DICT.ja.tasks_f_note).props.value, '送れない文');
    await f.click(f.by('data-kept-drop', 'note'));
    assert.equal(f.by('aria-label', DICT.ja.tasks_f_note).props.value, '前のメモ'); assert.equal(f.by('data-kept', 'note'), null);
  } finally { f.close(); }
});

test('画面: 今日だけ読めない時も、AI の仕事の子は開ける。後の工程は止めたまま、断りと読み直しを出す', async () => {
  let status = 500; const dayStatus = () => status;
  for (const view of ['list', 'kanban']) {
    status = 500;
    const s = await open({ dayStatus, search: viewSearch({ ...readView(''), scope: 'all', view }) });
    try {
      const btn = id => R.find(s.root.tree, n => n.type === 'button' && n.props['data-open-item'] === id);
      assert.equal(btn('caseKid02').props.disabled, false, view); assert.equal(btn('caseKid03').props.disabled, true, view);
      assert.doesNotMatch(s.text(), /工程を確かめています/);
      const note = s.by('data-today-part', '1'); assert.match(R.text(note), /今日の分を読めませんでした/);
      status = 200; await s.click(R.find(note, n => n.type === 'button'));
      assert.equal(s.by('data-today-part', '1'), null, '読み直せたら消える');
    } finally { s.close(); }
  }
  status = 500;
  const d = await open({ dayStatus, search: at('caseKid02') });
  try {
    const box = d.by('data-drawer', 'caseKid02');
    assert.equal(d.by('data-case-shut', 'caseKid02'), null); assert.ok(R.byAttr(box, 'aria-label', DICT.ja.tasks_f_note)); assert.ok(R.byAttr(box, 'data-today-part', '1'), '板にも読み直しを出す');
  } finally { d.close(); }
});

test('画面: 単独の画面では、受信箱でなく元の仕事へのリンクを出す', async () => {
  for (const id of ['caseKid02', 'caseRoot1']) {
    const s = await open({ search: at(id) });
    try {
      const go = R.findAll(s.by('data-drawer', id), n => n.props?.['data-go'] != null).map(n => n.props['data-go']);
      assert.ok(go.includes('issue'), id); assert.ok(!go.includes('inbox'), id);
    } finally { s.close(); }
  }
});

test('画面: 範囲「自分の物」は、ほかの人の担当を出さず、書き出しを出さない', async () => {
  const s = await open({ search: viewSearch({ ...readView(''), scope: 'mine', view: 'list' }), items: [raw('taroDoes1', { title: '太郎の用事', assigneeUserId: 'other' }), raw('done00001', { title: '済んだ用事', status: 'done' })] });
  try {
    assert.equal(s.by('data-rail', 'mine').props['aria-current'], 'true');
    assert.match(s.text(), /案内の文を確かめる/); assert.doesNotMatch(s.text(), /太郎の用事|済んだ用事/);
    assert.deepEqual(attr(s, 'data-export'), []);
  } finally { s.close(); }
});

test('担当へ渡す前の確かめ: コメント・添付・子の数を数えて出す（中身を開いていない時も）', async () => {
  const { HandoffPanel } = await import('../plugins/tasks/src/ui/panels.mjs');
  const { translator } = await import('../plugins/office/src/i18n.mjs');
  const item = raw('single001');
  const api = { commentsCount: async () => 3, item: async () => ({ files: [{ id: 'f1' }], children: [{ id: 'k1' }, { id: 'k2' }] }), handoffPreview: async () => ({}) };
  const x = { t: translator('ja'), api, agentsById: new Map([['a1', { id: 'a1', name: '事務' }]]), agents: [{ id: 'a1', name: '事務' }], me: ME, projectsById: new Map(), act: {}, labelsById: new Map(), nameOf: () => '' };
  const saved = globalThis.document; globalThis.document = { addEventListener() {}, removeEventListener() {}, activeElement: null, body: {} };
  const root = R.render(h(HandoffPanel, { x, item, agentId: 'a1', detail: null, onClose() {} }));
  try { await R.settle(20); assert.match(R.text(root.tree), /コメント 3 件・添付 1 件・下の子と予定 2 件/); } finally { root.update(null); globalThis.document = saved; }
});

test('辞書: 今日・工程・資料・断りの文が英語と日本語の両方にある', () => {
  for (const k of ['tasks_day_mine', 'tasks_day_ai', 'tasks_rail_own', 'tasks_case_wait', 'tasks_mat_err', 'tasks_err_changed_first']) for (const l of ['en', 'ja']) assert.ok(DICT[l][k], `${l} ${k}`);
});
