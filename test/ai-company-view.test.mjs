// AI カンパニーの画面の計算（決めてほしい事・問いの答え・秘書との話・部署ごとの仕事・今日のタスク）と、読む口の単体テスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as V from '../plugins/ai-company/src/view-lib.mjs';
import * as D from '../plugins/ai-company/src/detail-lib.mjs';
import { createConsoleApi } from '../plugins/ai-company/src/api.mjs';
import { CHAT_ORIGIN_KIND } from '../plugins/mobile/src/chat.mjs';
import { CHAT_ORIGINS } from '../plugins/board/src/thread-lib.mjs';

const at = n => `2026-12-23T0${n}:00:00.000Z`;
const item = (sourceKind, id, extra = {}) => ({ id: `${sourceKind}:${id}`, sourceKind, subject: { id, title: `題 ${id}` }, createdAt: at(1), detail: {}, ...extra });

test('決めてほしい事: 承認・判断・問いだけを取り、止まり・失敗は数えない・別の人あては外す・新しい順', () => {
  const rows = V.decideRows([
    item('blocker_attention', 'b'), item('failed_run', 'f'), item('approval', 'a', { createdAt: at(2) }), item('decision', 'd', { createdAt: at(3) }),
    item('issue_thread_interaction', 'q', { createdAt: at(4), detail: { firstQuestionText: 'どれ？' }, relatedIssue: { id: 'i1', identifier: 'ACM-1', title: '元' } }),
    item('issue_thread_interaction', 'q2', { resolverAudience: { addresseeUserId: 'other' } }), item('approval', 'a'),
  ], 'me');
  assert.deepEqual(rows.map(r => [r.label, r.id]), [['問い', 'q'], ['判断', 'd'], ['承認', 'a']]);
  assert.deepEqual([rows[0].excerpt, rows[0].issueId, rows[0].issueRef], ['どれ？', 'i1', 'ACM-1']);
});

const fakeFetch = routes => {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${url}`);
    const hit = routes.find(([re]) => re.test(url));
    const v = hit ? (typeof hit[1] === 'function' ? hit[1](url, init) : hit[1]) : null;
    return v === null ? { ok: false, status: 404, json: async () => ({ error: 'not found' }) } : { ok: true, status: 200, json: async () => v };
  };
  return Object.assign(f, { calls });
};

test('decide: 長い列の後ろにある確認も数え、全部を 1 回で読む（cursor を使わない）・数が足りない時は一部と分かる', async () => {
  const counts = { approval: 1, decision: 0, issue_thread_interaction: 2, blocker_attention: 300 };
  const all = [item('approval', 'a'), ...Array.from({ length: 300 }, (_, n) => item('blocker_attention', `b${n}`)), item('issue_thread_interaction', 'q1'), item('issue_thread_interaction', 'confirm')];
  const f = fakeFetch([[/attention\?all=true$/, { items: all, countsBySourceKind: counts, nextCursor: null }]]);
  const r = await createConsoleApi('CO', f).decide('me');
  assert.deepEqual([r.rows.map(x => x.id).sort(), r.partial, r.questions, f.calls.length], [['a', 'confirm', 'q1'], false, true, 1]);
  const some = await createConsoleApi('CO', fakeFetch([[/attention/, { items: all.slice(0, 50), countsBySourceKind: counts, nextCursor: 'c' }]])).decide('me');
  assert.deepEqual([some.rows.length, some.partial], [1, true]);
});

const LONG = `はじめ${'あ'.repeat(9000)}おわり`;
const ap = (payload, over = {}) => ({ id: 'a', type: 'request_board_approval', status: 'pending', payload, ...over });
test('承認の中身: 長い本文・600 字を超える欄・配列と表の形の欄を、1 つも落とさず切らずに出す', () => {
  const payload = { title: '送る', summary: '要約', body: LONG, plan: LONG, cc: ['x@example.com', 'y@example.com'], items: [{ name: '箱', price: 3 }], action: { kind: 'merge', deep: { n: 1 } }, count: 0, ok: false, url: 'https://example.com/a', mixed: 'https://example.com/a の説明', empty: '', none: null };
  const d = D.approvalDetail(ap(payload)), by = Object.fromEntries(d.fields.map(f => [f.key, f]));
  assert.deepEqual(d.fields.map(f => f.key).sort(), Object.keys(payload).filter(k => !['empty', 'none'].includes(k)).sort());
  assert.deepEqual([by.body.text, by.plan.text, by.cc.text, by.count.text, by.ok.text], [LONG, LONG, '・x@example.com\n・y@example.com', '0', 'false']);
  assert.deepEqual([JSON.parse(by.items.text), JSON.parse(by.action.text)], [payload.items, payload.action]);
  assert.deepEqual([by.url.url, by.mixed.url, by.mixed.text], ['https://example.com/a', null, 'https://example.com/a の説明']);
  assert.equal(d.risk, 'external-send');
  assert.deepEqual(D.approvalDetail(ap('文だけ')).fields.map(f => f.text), ['文だけ']);
});
test('承認の選択肢: 影響などの欄も出す・選べない形が混ざる時は欄としてそのまま出す', () => {
  const o = D.approvalDetail(ap({ title: 't', options: ['甲', { id: 'b', label: '乙', description: '説明', cost: '$5', effects: ['x'] }] })).options;
  assert.deepEqual(o, [{ id: '甲', label: '甲', detail: '' }, { id: 'b', label: '乙', detail: '説明\ncost: $5\neffects: ・x' }]);
  const bad = D.approvalDetail(ap({ title: 't', options: ['甲', { memo: 'id が無い' }] }));
  assert.deepEqual(bad.options, []); assert.match(bad.fields.find(f => f.key === 'options').text, /id が無い/);
});

test('1 押しの承認: 普通の承認で、社内だけで、全部を行に出せる時だけ', () => {
  assert.equal(D.quickText(ap({ title: '整理', summary: '整理して\nよいか', recommendation: 'はい', risk: 'internal' })), '整理 — 整理して よいか — おすすめ: はい');
  const no = {
    予算: ap({ title: '上限', summary: '超えた', risk: 'internal' }, { type: 'budget_override_required' }), 採用: ap({ title: '人', summary: '足す', risk: 'internal' }, { type: 'hire_agent' }), 方針: ap({ title: '方針', risk: 'internal' }, { type: 'approve_ceo_strategy' }), 知らない型: ap({ title: 'x', risk: 'internal' }, { type: 'new_type' }), 型なし: ap({ title: 'x', risk: 'internal' }, { type: undefined }),
    隠れた欄: ap({ title: 'x', amount: 500, risk: 'internal' }), 配列の欄: ap({ title: 'x', items: ['a'], risk: 'internal' }), 表の形の要約: ap({ title: 'x', summary: { a: 1 }, risk: 'internal' }), 選択肢: ap({ title: 'x', options: ['a'], risk: 'internal' }), 長い: ap({ title: 'x', summary: LONG, risk: 'internal' }),
    送る: ap({ title: 'x', body: 'y', risk: 'internal' }), 金額: ap({ title: 'x', summary: '$500 を払う', risk: 'internal' }), 取り消せない: ap({ title: 'x', risk: 'irreversible' }), 題なし: ap({ summary: 'x', risk: 'internal' }), 済み: ap({ title: 'x', risk: 'internal' }, { status: 'approved' }), 空: ap(null),
  };
  for (const [k, a] of Object.entries(no)) assert.equal(D.quickText(a), null, k);
  assert.equal(D.quickText(ap({ title: '整理' })), null, 'risk を書いていない物は中身を読む');
  const inside = t => D.quickText(ap({ title: t, risk: 'internal' }));
  assert.equal(inside('課題を 3 つの段に分けてよいですか'), '課題を 3 つの段に分けてよいですか');
  for (const t of ['A 社の田中さんに見積の返事をメールで送ってよいですか', '新しい担当（営業）を採用してよいですか', '10万円の広告を出してよいですか', '月に3万円かかる', '費用は月額で発生する', '本番の DB を削除してよいですか', 'Send the reply to the customer', 'Delete the old records'])
    assert.equal(inside(t), null, t);
  assert.equal(D.quickText(ap({ title: '整理', summary: '終わったら契約を結ぶ', risk: 'internal' })), null, '要約の語も見る');
  assert.equal(D.quickText(undefined), null);
  assert.deepEqual([D.approvalDetail(no.予算).risk, D.approvalDetail(no.予算).typeLabel, D.approvalDetail(no.知らない型).typeLabel], ['money', '予算の上限を超える承認', 'new_type']);
});

test('判断の中身: 本文と説明を切らず、選ぶと本体が行う事を出す', () => {
  const d = D.decisionDetail({ body: LONG, metadata: { recommendation: '甲', evidence: { n: 1 } }, options: [
    { id: 'a', label: '甲', description: 'あ'.repeat(500), effects: [{ type: 'comment_on_issue', bodyMarkdown: LONG }, { type: 'create_issue', draft: { title: '次', description: '中身', parentId: 'p1' } }] },
    { id: 'b', label: '乙', style: 'destructive', effects: [{ type: 'cancel_issue_tree', reasonComment: 'やめる' }, { type: 'new_effect', z: 9 }] }] });
  assert.equal(d.body, LONG); assert.equal(d.options[0].description.length, 500);
  assert.match(d.options[0].effects[0], /おわり$/); assert.equal(d.options[0].effects[1], '課題を作る: 次\n中身\nparentId: p1');
  assert.deepEqual([d.options[1].destructive, d.options[1].effects[0]], [true, '課題と、その子の課題を全部取りやめる\nやめる']); assert.match(d.options[1].effects[1], /"z": 9/);
  assert.deepEqual(d.fields.map(f => f.key), ['recommendation', 'evidence']);
});

test('問いの対象: リンク先を出し、危ない形のリンクは元の課題にする', () => {
  const to = href => D.targetOf({ target: { type: 'custom', key: 'plan', label: '計画', revisionNumber: 3, href } }, '/ACM/issues/ACM-1');
  assert.deepEqual(to('#document-plan'), { label: '計画（第 3 版）', href: '/ACM/issues/ACM-1#document-plan' });
  assert.deepEqual(['/ACM/x', 'https://example.com/', '//evil.example', 'javascript:alert(1)', undefined].map(u => to(u).href), ['/ACM/x', 'https://example.com/', '/ACM/issues/ACM-1', '/ACM/issues/ACM-1', '/ACM/issues/ACM-1']);
  assert.equal(D.targetOf({}, '/x'), null);
});

test('秘書との話: スマホで始めた話も読み、本人の物だけを出す（作り手の無い古い話と人の話は出さない）', async () => {
  assert.equal(CHAT_ORIGINS[1], CHAT_ORIGIN_KIND, 'mobile の plugin が課題に付ける種類と同じ');
  const phone = (id, createdByUserId) => ({ id, title: id, status: 'in_review', assigneeAgentId: 'sec', originKind: CHAT_ORIGIN_KIND, createdByUserId, updatedAt: at(2) });
  const f = fakeFetch([[/originKind=manual&/, [{ ...phone('pc', 'me'), originKind: 'manual', updatedAt: at(1) }]], [/originKind=plugin%3Aaioffice\.mobile%3Achat&/, [phone('mine', 'me'), phone('other', 'other'), phone('old', null)]], [/originKind=plugin/, []]]);
  const got = await createConsoleApi('CO', f).talks('sec');
  assert.equal(got.length, 4);
  assert.deepEqual(V.talkList(got, { secretaryId: 'sec', me: 'me' }).map(r => r.id), ['mine', 'pc']);
});

test('decide: attention の口が無い本体では承認と判断を出し、問いは読めないと分かる。ほかの失敗は 0 件にせず投げる', async () => {
  const r = await createConsoleApi('CO', fakeFetch([[/approvals\?status=pending/, [{ id: 'a', payload: { title: '送ってよいか' } }]], [/decisions\?status=open/, [{ id: 'd', title: '選ぶ' }]]])).decide('me');
  assert.deepEqual([r.rows.map(x => x.title), r.questions], [['送ってよいか', '選ぶ'], false]);
  const down = async () => ({ ok: false, status: 500, json: async () => ({ error: 'x' }) });
  await assert.rejects(() => createConsoleApi('CO', down).decide('me'));
});

test('見る範囲は、本体が member の会社だけに絞った一覧を使う', async () => {
  const f = fakeFetch([[/\/api\/companies\?scope=accessible$/, [{ id: '1', name: 'A', issuePrefix: 'AAA', status: 'active' }, { id: '2', name: 'B', issuePrefix: 'BBB', status: 'archived' }]]]);
  assert.deepEqual(await createConsoleApi('1', f).companies(), [{ companyId: '1', name: 'A', prefix: 'AAA' }]);
});

const q = (over = {}) => ({ id: 'q', prompt: 'どれ', selectionMode: 'single', options: [{ id: 'a', label: 'A' }, { id: 'z', label: '文で', freeText: true }], ...over });
test('問いの答え: 選んだ id を返す・文の要る選択肢・必須・何も選んでいない時は送らない', () => {
  assert.deepEqual(V.questionAnswers({ questions: [q()] }, { q: ['a'] }), { answers: [{ questionId: 'q', optionIds: ['a'] }] });
  assert.match(V.questionAnswers({ questions: [q()] }, { q: ['z'] }).error, /文を書いて/);
  assert.deepEqual(V.questionAnswers({ questions: [q()] }, { q: ['z'] }, { q: ' 明日 ' }).answers, [{ questionId: 'q', optionIds: ['z'], otherText: '明日' }]);
  assert.match(V.questionAnswers({ questions: [q({ required: true }), q({ id: 'q2' })] }, { q2: ['a'] }).error, /答えてください/);
  assert.match(V.questionAnswers({ questions: [q()] }, {}).error, /選んで/);
  assert.deepEqual(V.questionAnswers({ questions: [q()] }, { q: ['a'] }, { q: '前に書いた文' }).answers, [{ questionId: 'q', optionIds: ['a'] }], '文の要らない選択肢に、残った文を付けない');
  assert.deepEqual(V.togglePick({ selectionMode: 'single' }, ['a'], 'b'), ['b']);
  assert.deepEqual(V.togglePick({ selectionMode: 'multi' }, ['a', 'b'], 'a'), ['b']);
});

test('問いの形: 画面で影響を読めない物（道具の実行の許可など）と知らない形は、Paperclip で開く', () => {
  assert.equal(V.askShape({ kind: 'ask_user_questions', payload: { questions: [q()] } }), 'questions');
  assert.equal(V.askShape({ kind: 'ask_user_questions', payload: { questions: [{ id: 'q', answerMode: 'text' }] } }), 'link');
  assert.equal(V.askShape({ kind: 'request_confirmation', payload: { prompt: 'よいか' } }), 'confirm');
  assert.equal(V.askShape({ kind: 'request_confirmation', payload: { toolAction: {} } }), 'link');
  assert.equal(V.askShape({ kind: 'suggest_tasks', payload: {} }), 'link');
  assert.match(V.checkboxError({ minSelected: 1 }, []), /1 個以上/);
  assert.equal(V.checkboxError({ minSelected: 1, maxSelected: null }, ['a']), null);
});

test('秘書との話: 本人が作った親の無い課題だけ・札は返事あり/返事待ちの 2 つ・終わった話も記録に残る', () => {
  const base = { assigneeAgentId: 'sec', originKind: 'manual', createdByUserId: 'me', updatedAt: at(1) };
  const list = V.talkList([
    { ...base, id: '1', title: '待ち', status: 'in_progress' }, { ...base, id: '2', title: '返事', status: 'in_review', updatedAt: at(3) }, { ...base, id: '3', title: '済み', status: 'done', updatedAt: at(2) },
    { ...base, id: '4', status: 'cancelled' }, { ...base, id: '5', status: 'todo', createdByUserId: 'other' }, { ...base, id: '6', status: 'todo', parentId: 'p' }, { ...base, id: '7', status: 'todo', originKind: 'plugin:x' }, { ...base, id: '8', status: 'todo', assigneeAgentId: 'b' },
  ], { secretaryId: 'sec', me: 'me' });
  assert.deepEqual(list.map(r => [r.id, r.replied]), [['2', true], ['3', true], ['1', false]]);
  assert.deepEqual(V.talkList([{ ...base, id: '1' }], { secretaryId: 'sec', me: null }), [], '本人が分からない時は、人の話を出さない');
});

test('担当の動きと部署ごとの仕事: 止まり・作業中・待ちを数え、部署に無い担当はその他に入る', () => {
  const agents = [{ id: '1', name: '事務', status: 'idle' }, { id: '2', name: 'Mail', status: 'running' }, { id: '3', name: '開発', status: 'error' }, { id: '4', name: '辞めた', status: 'terminated' }];
  assert.deepEqual(V.activityOf(agents), { total: 3, ok: 2, stopped: 1, running: 1 });
  const issues = [{ status: 'in_progress', assigneeAgentId: '1' }, { status: 'blocked', assigneeAgentId: '2' }, { status: 'in_review', assigneeAgentId: '3' }, { status: 'blocked', assigneeAgentId: null }];
  const rows = V.deptRows({ agents, issues, departments: [{ name: '管理', agentIds: ['1', '2'] }, { name: '空', agentIds: ['x'] }] });
  assert.deepEqual(rows.map(r => [r.name, r.members.map(m => m.name).join(), r.doing, r.waiting]), [['管理', '事務,Mail', 1, 1], ['その他', '開発', 0, 1]]);
  assert.deepEqual(V.deptRows({ agents, issues }).map(r => r.name), ['担当'], '部署の設定が無い会社');
  assert.deepEqual(V.deptRows({ agents, issues, split: true }).map(r => [r.name, r.doing, r.waiting]), [['事務', 1, 0], ['Mail', 0, 1], ['開発', 0, 1]], '枠では担当ごとに');
});

test('自分のタスク: 期限切れ・今日・予定の時刻・別の人が担当の物は出さない', () => {
  const today = { today: '2026-12-23', due: [{ id: '1', title: '遅れ', dueDate: '2026-12-20' }, { id: '2', title: '今日', dueDate: '2026-12-23', assigneeUserId: 'me' }, { id: '3', title: '人の', dueDate: '2026-12-20', assigneeUserId: 'other' }], events: [{ item: { id: '4', title: '会議' }, startsAt: '2026-12-23T01:30:00.000Z' }], doing: [], mine: [{ id: '5', title: 'いつか', dueDate: null }] };
  assert.deepEqual(V.todayRows(today, 'me').map(r => [r.title, r.pill.text]), [['遅れ', '期限切れ'], ['今日', '今日'], ['会議', '10:30'], ['いつか', '期限なし']]);
  assert.deepEqual(V.dueRows(today, 'me').map(r => r.id), ['1', '2']);
  assert.equal(V.shortDay('2026-12-22T15:00:00.000Z'), '12/23', '日付は日本時間');
});
