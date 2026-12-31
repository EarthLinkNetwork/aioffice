// AI カンパニーの画面を node で描いて押す試験（小さな React・偽の本体）。モックの要素が実データで出ること、書く操作が決まった口だけを呼ぶことを見る。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./fixtures/react-alias-hooks.mjs', import.meta.url);
const R = await import('./fixtures/mini-react.mjs');
const h = R.createElement;

const now = '2026-12-23T01:00:00.000Z';
const approval = (id, payload, type = 'request_board_approval') => ({ id, type, status: 'pending', createdAt: now, payload });
const APPROVALS = [approval('ap1', { title: '社内の整理', summary: '整理してよいか', risk: 'internal' }), approval('ap2', { title: 'メールを送る', to: 'a@example.com', body: 'こんにちは' })];
const QUESTION = { id: 'q1', kind: 'ask_user_questions', status: 'pending', title: '発送', payload: { questions: [{ id: 'k', prompt: '送った？', selectionMode: 'single', options: [{ id: 'yes', label: '送った' }, { id: 'no', label: 'まだ' }] }] } };
const att = (sourceKind, id, title, extra = {}) => ({ id: `${sourceKind}:${id}`, sourceKind, subject: { id, title }, createdAt: now, detail: {}, ...extra });
const ATTENTION = { items: [att('approval', 'ap1', '社内の整理'), att('approval', 'ap2', 'メールを送る'), att('issue_thread_interaction', 'q1', '発送', { relatedIssue: { id: 'i1', identifier: 'ACM-1', title: '元の課題' } }), att('blocker_attention', 'x', '止まり')], countsBySourceKind: { approval: 2, issue_thread_interaction: 1, blocker_attention: 1 }, nextCursor: null };

async function open(hash = '', { settings = {}, enter, routes = [], missing = null } = {}) {
  const calls = [];
  const table = [
    ...routes,
    [/get-session/, { user: { id: 'me', name: '花子' } }], [/companies\?scope=accessible/, [{ id: 'CO', name: '花子の会社', issuePrefix: 'ACM' }, { id: 'CO2', name: '全体', issuePrefix: 'ALL' }]],
    [/\/attention/, ATTENTION], [/approvals\?status=pending/, APPROVALS], [/\/api\/approvals\/ap2$/, APPROVALS[1]], [/issues\/i1\/interactions$/, [QUESTION]],
    [/data\/secretary/, { data: { state: 'ok', id: 'sec', name: '秘書' } }],
    [/issues\?assigneeAgentId=sec&originKind=plugin/, []], [/issues\?assigneeAgentId=sec/, [{ id: 't1', title: '見積書を作って', status: 'in_review', originKind: 'manual', assigneeAgentId: 'sec', createdByUserId: 'me', updatedAt: now }, { id: 't2', title: '資料を集めて', status: 'in_progress', originKind: 'manual', assigneeAgentId: 'sec', createdByUserId: 'me', updatedAt: now }]],
    [/issues\?status=in_progress/, [{ id: 'w1', status: 'in_progress', assigneeAgentId: 'a1' }, { id: 'w2', status: 'blocked', assigneeAgentId: 'a2' }]],
    [/\/agents$/, [{ id: 'a1', name: '事務', status: 'running' }, { id: 'a2', name: '開発', status: 'paused' }, { id: 'sec', name: '秘書', status: 'idle' }]],
    [/aioffice\.tasks\/api\/v1\/today/, { ok: true, today: '2026-12-23', due: [{ id: 'k1', title: '書類を送る', dueDate: '2026-12-23', my: { role: 'owner', can: { item_status: true } } }], events: [], doing: [], mine: [] }],
  ];
  const fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method !== 'GET' && !/\/data\//.test(url)) calls.push([method, url, init.body ? JSON.parse(init.body) : null]);
    const hit = table.find(([re]) => re.test(url));
    if (missing?.test(url) || (!hit && method === 'GET')) return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
    return { ok: true, status: 200, json: async () => (hit ? hit[1] : { ok: true }) };
  };
  const { publicSettings } = await import('../plugins/ai-company/src/settings.mjs');
  const saved = { fetch: globalThis.fetch, window: globalThis.window, document: globalThis.document };
  const went = [];
  const location = { pathname: '/ACM/ai-company', search: '', hash, origin: 'http://localhost', assign: u => went.push(u) };
  const on = { addEventListener() {}, removeEventListener() {} };
  Object.assign(globalThis, { fetch, document: { visibilityState: 'visible', ...on }, window: { location, ...on, history: { state: null, pushState(_s, _t, u) { location.hash = u.slice(u.indexOf('#')); } }, scrollTo() {} } });
  const data = { settings: { data: publicSettings({ officeUrl: '/o/', ...settings }), loading: false, error: null } };
  const enterFn = enter || (async () => ({ ok: true, company: { id: 'CO', name: '花子の会社', prefix: 'ACM' } }));
  // 本体の navigate は、今の会社の prefix を前に付ける（@paperclipai の実物と同じ動き）
  const nav = { navigate: u => went.push(`/ACM${u}`) };
  globalThis.__paperclipPluginBridge__ = { sdkUi: { useHostContext: () => ({ companyId: 'CO', companyPrefix: 'ACM' }), useHostNavigation: () => nav, usePluginAction: () => enterFn, usePluginData: k => data[k] } };
  const { CompanyConsolePage } = await import('../plugins/ai-company/src/ui.mjs');
  const root = R.render(h(CompanyConsolePage)); await R.settle(20);
  return {
    root, calls, went, location, text: () => R.text(root.tree), frame: id => R.text(R.byAttr(root.tree, 'data-frame', id)),
    press: async (label, within = root.tree) => { const b = R.find(within, n => n.type === 'button' && R.text(n).trim().startsWith(label)); assert.ok(b, `ボタン ${label} が無い`); await b.props.onClick({ preventDefault() {} }); await R.settle(20); },
    close: () => { root.update(null); Object.assign(globalThis, saved); delete globalThis.__paperclipPluginBridge__; },
  };
}

test('ダッシュボード: モックの枠が全部、実データの中身つきで並ぶ', async () => {
  const s = await open('', { settings: { frames: [{ id: 'cost', title: '今月の費用', src: 'plugin: 費用', order: 30, big: '$103.68', pill: { text: '予算の 52%', tone: 'warn' } }], departments: [{ name: '管理', agentIds: ['a1', 'sec'] }, { name: '開発部', agentIds: ['a2'] }] } });
  try {
    assert.deepEqual(R.findAll(s.root.tree, n => n.props['data-frame']).map(n => n.props['data-frame']), ['decide', 'activity', 'x:cost', 'office', 'secretary', 'attention', 'mytasks', 'deptwork']);
    assert.match(s.frame('decide'), /3承認 2問い 1受信箱を開く/, '問いも数え、止まりは数えない');
    assert.match(s.frame('activity'), /2 \/ 3止まり 1作業中 1/);
    assert.match(s.frame('x:cost'), /\$103\.68予算の 52%/);
    assert.equal(R.find(s.root.tree, n => n.type === 'iframe').props.src, '/o/');
    assert.match(s.frame('secretary'), /見積書を作って12\/23 · 返事あり/); assert.match(s.frame('secretary'), /資料を集めて12\/23 · 返事待ち/);
    assert.match(s.frame('mytasks'), /書類を送る今日/);
    assert.match(s.frame('deptwork'), /管理（事務・秘書）作業中 1待ち 0開発部（開発）作業中 0待ち 1/);
    assert.match(s.text(), /花子 でログイン中/);
    assert.doesNotMatch(s.text(), /準備中|で開きます/);
    assert.equal(R.text(R.find(s.root.tree, n => n.props.className === 'ac-b')), '3');
  } finally { s.close(); }
});

test('注意: 社内の承認だけその場で押せる・外へ送る承認は中身を見てから・期限の来たタスクは「やった」', async () => {
  const s = await open();
  try {
    const box = R.byAttr(s.root.tree, 'data-frame', 'attention');
    const labels = R.findAll(box, n => n.type === 'button' && /pri/.test(n.props.className)).map(R.text);
    assert.deepEqual(labels, ['やった', '承認', '内容を見る', '答える']);
    await s.press('承認', box);
    await s.press('やった', R.byAttr(s.root.tree, 'data-frame', 'attention'));
    assert.deepEqual(s.calls.map(c => [c[0], c[1].split('?')[0]]), [['POST', '/api/approvals/ap1/approve'], ['PATCH', '/api/plugins/aioffice.tasks/api/v1/items/k1']]);
    assert.equal(s.calls[1][2].status, 'done');
    await s.press('内容を見る', R.byAttr(s.root.tree, 'data-frame', 'attention'));
    assert.equal(s.location.hash, '#inbox/approval%3Aap2');
    assert.match(s.text(), /外へ送る/); assert.match(s.text(), /送る本文こんにちは/);
  } finally { s.close(); }
});

test('注意: 予算と採用の承認は、社内だけに見えても 1 押しにせず「内容を見る」にする', async () => {
  const list = [approval('b1', { title: '予算の上限', summary: '超えた' }, 'budget_override_required'), approval('h1', { title: '担当を足す', summary: '足す' }, 'hire_agent')];
  const items = [att('approval', 'b1', '予算の上限'), att('approval', 'h1', '担当を足す')];
  const s = await open('', { routes: [[/\/attention/, { items, countsBySourceKind: { approval: 2 }, nextCursor: null }], [/approvals\?status=pending/, list]] });
  try { assert.deepEqual(R.findAll(R.byAttr(s.root.tree, 'data-frame', 'attention'), n => n.type === 'button' && /pri/.test(n.props.className)).map(R.text), ['やった', '内容を見る', '内容を見る']); } finally { s.close(); }
});

test('受信箱: 承認は長い欄と配列の欄も最後まで出し、Paperclip の承認の画面へのリンクを付ける', async () => {
  const tail = `${'長'.repeat(5000)}ここまで`;
  const s = await open('#inbox/approval%3Aap2', { routes: [[/\/api\/approvals\/ap2$/, approval('ap2', { title: 'メールを送る', to: 'a@example.com', body: tail, draft: tail, risks: ['誤送信'], items: [{ sku: 'Z-9' }] })]] });
  try {
    const text = s.text();
    assert.equal(text.split('ここまで').length, 3, '本文と draft の 2 つとも最後まで'); assert.match(text, /・誤送信/); assert.match(text, /"sku": "Z-9"/);
    assert.ok(R.find(s.root.tree, n => n.type === 'a' && n.props.href === '/ACM/approvals/ap2'));
  } finally { s.close(); }
});

test('受信箱: 判断は、選ぶと本体が行う事を読んでから決める', async () => {
  const d = { id: 'd1', status: 'open', title: '選ぶ', body: '本文', options: [{ id: 'go', label: '進める', effects: [{ type: 'update_issue_status', status: 'done' }] }, { id: 'stop', label: 'やめる', style: 'destructive', effects: [{ type: 'cancel_issue_tree', reasonComment: '不要' }] }] };
  const s = await open('#inbox/decision%3Ad1', { routes: [[/\/attention/, { items: [att('decision', 'd1', '選ぶ')], countsBySourceKind: { decision: 1 }, nextCursor: null }], [/\/api\/decisions\/d1$/, d]] });
  try {
    assert.match(s.text(), /取り消せない/); assert.match(s.text(), /課題の状態を done にする/); assert.match(s.text(), /子の課題を全部取りやめる\n不要/);
    await s.press('進める');
    assert.deepEqual(s.calls, [['POST', '/api/decisions/d1/decide', { optionId: 'go' }]]);
  } finally { s.close(); }
});

test('受信箱: 問いにその場で答えると、開いている人の名義の本体の口に送る', async () => {
  const s = await open('#inbox/issue_thread_interaction%3Aq1');
  try {
    await s.press('答えを送る');
    assert.equal(s.calls.length, 0, '選ぶ前は送らない'); assert.match(s.text(), /答えを選んでください/);
    R.findAll(s.root.tree, n => n.type === 'input' && n.props.type === 'radio')[0].props.onChange(); await R.settle();
    await s.press('答えを送る');
    assert.deepEqual(s.calls, [['POST', '/api/issues/i1/interactions/q1/respond', { answers: [{ questionId: 'k', optionIds: ['yes'] }] }]]);
  } finally { s.close(); }
});

test('秘書: 別の画面へ移らず、入力欄と話の記録を中に出し、送ると秘書の課題になる（タスクの札は付けない）', async () => {
  const s = await open('', { routes: [[/companies\/CO\/issues$/, { id: 't9' }]] });
  try {
    await s.press('💬 秘書');
    assert.deepEqual([s.location.hash, s.went], ['#secretary', []]);
    assert.deepEqual(R.findAll(s.root.tree, n => n.props['data-talk']).map(R.text), ['見積書を作って12/23返事あり', '資料を集めて12/23返事待ち']);
    assert.doesNotMatch(s.text(), /すぐ絞る|確認待ち|進行中/);
    R.byAttr(s.root.tree, 'data-ask-text').props.onChange({ target: { value: '会議室を取って' } }); await R.settle();
    await R.byAttr(s.root.tree, 'data-ask-send').props.onClick(); await R.settle(10);
    const [m, url, body] = s.calls[0];
    assert.deepEqual([m, url, body.assigneeAgentId, body.description, body.status], ['POST', '/api/companies/CO/issues', 'sec', '会議室を取って', 'todo']);
    assert.equal(s.location.hash, '#secretary/t9', '送った話のページを開く');
  } finally { s.close(); }
});

test('秘書: 今日の定期の話がある日は、送った文をその話に書き足す（タスクボードの「秘書」と同じ話）', async () => {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
  const today = { id: 'd1', title: `今日の秘書 ${day}`, status: 'done', originKind: 'plugin:aioffice.secretary:daily', assigneeAgentId: 'sec', createdByUserId: 'me', createdAt: now, updatedAt: now };
  const s = await open('', { routes: [[/data\/secretary/, { data: { state: 'ok', id: 'sec', name: '秘書', timeZone: 'Asia/Tokyo' } }], [/originKind=plugin%3Aaioffice\.secretary%3Adaily/, [today]], [/issues\/d1\/comments$/, { id: 'c1' }]] });
  try {
    await s.press('💬 秘書');
    assert.ok(R.byAttr(s.root.tree, 'data-talk', 'd1'), '記録に今日の話が出る');
    R.byAttr(s.root.tree, 'data-ask-text').props.onChange({ target: { value: '続きです' } }); await R.settle();
    await R.byAttr(s.root.tree, 'data-ask-send').props.onClick(); await R.settle(10);
    assert.deepEqual(s.calls.map(c => [c[0], c[1], c[2].body]), [['POST', '/api/issues/d1/comments', '続きです']]); assert.equal(s.location.hash, '#secretary/d1');
  } finally { s.close(); }
});

test('見る範囲: member の会社だけが並び、押すとその会社のこの画面へ移る', async () => {
  const s = await open();
  try {
    await s.press('花子の会社 ▾');
    const menu = R.find(s.root.tree, n => n.props.className === 'ac-menu-pop');
    assert.deepEqual(R.findAll(menu, n => n.type === 'button').map(R.text), ['花子の会社', '全体']);
    await s.press('全体', menu);
    assert.deepEqual(s.went, ['/ALL/ai-company#dashboard']);
  } finally { s.close(); }
  const t = await open('#taskboard');
  try {
    await t.press('花子の会社 ▾');
    await t.press('全体', R.find(t.root.tree, n => n.props.className === 'ac-menu-pop'));
    assert.deepEqual(t.went, ['/ALL/ai-company#taskboard'], '開いているメニューのまま会社だけ替わる');
  } finally { t.close(); }
});

test('左上に、どの会社の AI カンパニーかを出す。タスクボードには会社と個人の切り替え方を出す', async () => {
  const s = await open('#taskboard');
  try {
    assert.equal(R.text(R.find(s.root.tree, n => n.props.className === 'ac-brand')).startsWith('🏢 花子の会社の AI カンパニー'), true);
    assert.match(s.text(), /右上で会社を切り替えられます/);
    assert.match(s.text(), /個人の用事と各社の担当をまとめて見るには「自分のすべて」/);
    assert.doesNotMatch(s.text(), /見る範囲を変えても変わりません/);
  } finally { s.close(); }
});

test('タスクボード: 確認待ちのタスクから、画面を移らずにこの画面の受信箱へ行く。受信箱にもう無い物は元の課題へ行く', async () => {
  const task = (id, title, cardId) => ({ id, projectId: 'pj', parentId: null, kind: 'task', title, status: 'todo', priority: 'medium', labelIds: [], sortKey: 1, updatedAt: now, my: { role: 'owner', assignee: false, can: { item_status: true } }, work: { key: `k-${id}`, state: 'review', issueId: `job-${id}`, cardId } });
  const mine = [task('taskHere1', '整理の返事', 'approval:CO:ap1'), task('taskGone1', '済んだ確認', 'approval:CO:ap9')];
  const v1 = p => new RegExp(`aioffice\\.tasks/api/v1/${p}`);
  const s = await open('#taskboard', { routes: [
    [v1('me\\?'), { userId: 'me', name: '花子', inboxProjectId: 'pj', roster: [], secretaryAgentId: null }], [v1('projects\\?'), { projects: [{ id: 'pj', name: '受け皿', isInbox: true, role: 'owner', ownerUserId: 'me' }] }],
    [v1('today'), { today: '2026-12-23', events: [], due: [], doing: [], mine, ai: [], carry: [], askComplete: [] }], [v1('labels'), { labels: [], owners: {} }],
    ...mine.flatMap(i => [[v1(`items/${i.id}/`), {}], [v1(`items/${i.id}\\?`), { item: i, children: [], ancestors: [], files: [], handoff: null }]]),
  ] });
  try {
    const go = async id => { await R.find(s.root.tree, n => n.props['data-open-item'] === id).props.onClick(); await R.settle(30); return R.byAttr(s.root.tree, 'data-work-links', id); };
    const gone = await go('taskGone1');
    assert.equal(R.byAttr(gone, 'data-go', 'inbox'), null); assert.match(R.byAttr(gone, 'data-go', 'issue').props.href, /job-taskGone1/);
    const link = R.byAttr(await go('taskHere1'), 'data-go', 'inbox');
    assert.equal(link.props.href, '/ACM/ai-company#inbox/approval%3Aap1');
    link.props.onClick({ preventDefault() {} }); await R.settle(30);
    assert.match(s.location.hash, /^#inbox\/approval(:|%3A)ap1$/); assert.ok(R.byAttr(s.root.tree, 'data-inbox', 'approval:ap1'));
  } finally { s.close(); }
});

test('member でない人には、会社の中身を 1 つも読まずに断りの文だけを出す', async () => {
  const s = await open('', { enter: async () => { throw Object.assign(new Error('この会社は見られません（member ではありません）'), { code: 'NOT_A_MEMBER' }); } });
  try { assert.match(s.text(), /member の時だけ/); assert.equal(R.byAttr(s.root.tree, 'data-frame'), null); } finally { s.close(); }
});

test('ほかの plugin が無い会社: 壊れず、0 件や準備中と書かずに、無い物の名前を出す', async () => {
  const s = await open('', { missing: /aioffice\./ });
  try {
    assert.match(s.frame('mytasks'), /「予定とタスク」の plugin が入っていません/);
    assert.match(s.frame('secretary'), /タスクボードの plugin が入っていない/);
    for (const [menu, want] of [['🗂️', /aioffice\.tasks/], ['⚙️', /aioffice\.secretary/], ['📰', /この会社には号がありません/]]) { await s.press(menu); assert.match(s.text(), want); }
  } finally { s.close(); }
});

const RULE = (title, agents, timing, body) => `---\ntitle: ${title}\nkind: routing\nagents: ${JSON.stringify(agents)}\nsources: []\ntiming: ${timing}\nnote: 1\n---\n\n${body}\n`;
const SKILL = { id: 'sk', slug: 'business-rules', key: 'company/CO/business-rules', fileInventory: ['SKILL.md', 'rules/routing/a.md', 'rules/routing/b.md', 'rules/routing/c.md', 'rules/routing/gone.md'].map(path => ({ path })) };

test('会社の業務ルール: 判断のルールと定期実行が出て、読めない物は行だけに出し、書く口を呼ばない', async () => {
  const s = await open('#company/rules', { missing: /gone\.md/, routes: [
    [/files\?path=rules%2Frouting%2Fa\.md$/, { content: RULE('依頼の回し先', [], 'always', '見積もりは事務へ回す') }],
    [/files\?path=rules%2Frouting%2Fb\.md$/, { content: RULE('請求の手順', ['a1', 'x9'], 'on-demand', '月末に出す') }],
    [/files\?path=rules%2Frouting%2Fc\.md$/, { content: '頭の無い文' }],
    [/\/skills$/, [{ id: 'other', slug: 'x', key: 'x' }, SKILL]],
    [/\/routines$/, [{ id: 'r1', title: '朝のまとめ', status: 'active', assigneeAgentId: 'a1' }, { id: 'r2', title: '古い巡回', status: 'paused', assigneeAgentId: null }, { id: 'r3', title: '捨てた物', status: 'archived' }, { id: 'r4', title: '時刻を切った物', status: 'active', assigneeAgentId: 'gone', triggers: [{ enabled: false }] }]],
  ] });
  try {
    const row = p => R.text(R.byAttr(s.root.tree, 'data-rule', p));
    assert.match(s.text(), /判断のルール 3/);
    assert.match(row('rules/routing/a.md'), /依頼の回し先全員毎回守る本文 ▾見積もりは事務へ回す/);
    assert.match(row('rules/routing/b.md'), /請求の手順担当 2 人要る時に読む/, '居ない担当がいる時は人数だけ');
    assert.match(row('rules/routing/c.md'), /rules\/routing\/c\.md読めない形/);
    assert.match(s.text(), /定期実行 3朝のまとめ事務動いている古い巡回担当なし止めている時刻を切った物担当を確かめられない止めている/);
    assert.doesNotMatch(s.text(), /捨てた物|gone/);
    assert.deepEqual(s.calls, []);
    await s.press('部署と担当'); assert.equal(s.location.hash, '#company');
    await s.press('業務ルール'); assert.equal(s.location.hash, '#company/rules');
  } finally { s.close(); }
});

test('会社の業務ルール: 仕組みを始めていない会社と、読めない時を分けて出す', async () => {
  const none = await open('#company/rules', { routes: [[/\/skills$/, []], [/\/routines$/, []]] });
  try { assert.match(none.text(), /まだ始めていません/); assert.match(none.text(), /定期実行はありません/); } finally { none.close(); }
  const bad = await open('#company/rules', { missing: /\/skills$|\/agents$/, routes: [[/\/routines$/, [{ id: 'r1', title: '朝のまとめ', status: 'active', assigneeAgentId: 'a1' }]]] });
  try {
    assert.match(bad.text(), /判断のルール読めませんでした/); assert.doesNotMatch(bad.text(), /まだ始めていません|ルールはまだありません|担当なし/);
    assert.match(bad.text(), /定期実行 1朝のまとめ担当を確かめ中/, 'ルールが読めなくても定期実行は出る');
  } finally { bad.close(); }
});

test('会社の業務ルール: 1 つのファイルの失敗はその行だけに出し、同時に読むのは 5 つまで', async () => {
  const { loadRules } = await import('../plugins/ai-company/src/rules-lib.mjs');
  const paths = Array.from({ length: 12 }, (_, i) => `rules/routing/r${i}.md`); let now2 = 0, peak = 0;
  const rows = await loadRules(async (_m, url) => {
    if (url.endsWith('/skills')) return [{ ...SKILL, fileInventory: paths.map(path => ({ path })) }];
    peak = Math.max(peak, ++now2); await new Promise(r => setTimeout(r, 2)); now2--;
    if (url.endsWith('r3.md')) throw Object.assign(new Error('x'), { status: 500 });
    return { content: RULE('題', [], 'always', '本文') };
  }, 'CO');
  assert.equal(rows.length, 12); assert.deepEqual(rows.filter(r => r.failed).map(r => r.path), ['rules/routing/r3.md']); assert.equal(peak, 5);
});

test('タスクボードで個人と別会社の担当を切り替えられる', async()=>{
  const assignments={current:'CO',personal:[{id:'i',title:'個人の例',status:'todo'}],companies:[
    {id:'CO',name:'会社一',expires:Date.now()+60000,items:[{id:'q',title:'担当一',status:'todo'}]},
    {id:'other',name:'会社二',expires:Date.now()+60000,items:[{id:'w',title:'担当二',status:'in_review'}]},
  ]};
  const s=await open('#taskboard',{routes:[[/tasks\/api\/v1\/me/,{ok:true,userId:'me',assignments}],[/tasks\/api\/v1\/projects/,{ok:true,projects:[]}],[/tasks\/api\/v1\/items/,{ok:true,items:[]}]]});
  try {
    assert.match(s.text(),/担当一/);
    assert.doesNotMatch(s.text(),/担当二|個人の例/);
    await s.press('Personal');
    assert.match(s.text(),/個人の例/);
    assert.doesNotMatch(s.text(),/担当一|担当二/);
    await s.press('All my tasks');
    for(const title of ['担当一','担当二','個人の例'])assert.ok(s.text().includes(title));
  }finally{s.close()}
});
