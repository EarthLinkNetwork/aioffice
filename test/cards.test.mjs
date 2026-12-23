// mobile plugin の card の型（plugins/mobile/src/cards.mjs）。設計: README.md
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../plugins/mobile/src/cards.mjs';

const ap = (payload, extra = {}) => ({ id: 'a1', type: 'request_board_approval', status: 'pending', payload, createdAt: '2026-11-10T00:00:00Z', requestedByAgentId: 'g1', ...extra });

test('送る本文がある承認は external-send で、送る本文を全文の欄に出す（返信の承認）', () => {
  const body = 'x'.repeat(3000);
  const c = M.approvalToCard(ap({ title: '返信', summary: 's', replyBody: body, gmailMessageId: 'm1', options: ['approve', 'reject'] }));
  assert.equal(c.risk, 'external-send');
  assert.deepEqual(c.sections[0], { kind: 'outgoing', label: 'Outgoing text', text: body });
  assert.deepEqual(c.options.map(o => o.id), ['approve', 'reject']);
});

test('SNS の投稿の承認（body・channel・targetUrl）は external-send・URL はリンクにする', () => {
  const c = M.approvalToCard(ap({ title: 'Qiita', body: '返事', channel: 'qiita', targetUrl: 'https://qiita.com/x' }));
  assert.equal(c.risk, 'external-send');
  assert.equal(c.sections[0].text, '返事');
  assert.deepEqual(c.links, [{ label: 'targetUrl', url: 'https://qiita.com/x' }]);
});

test('送るものが無い承認は internal・payload.risk があればそれを使う', () => {
  assert.equal(M.approvalToCard(ap({ title: 'レビュー', findings: '3 件', verdict: 'approve' })).risk, 'internal');
  assert.equal(M.approvalToCard(ap({ title: '購入', risk: 'money' })).risk, 'money');
  assert.equal(M.approvalToCard(ap({ title: 'x', risk: 'nonsense' })).risk, 'internal');
});

test('送る本文の項目の名前は設定で替えられる', () => {
  assert.equal(M.approvalToCard(ap({ title: 'x', message: 'hi' }), { sendKeys: ['message'] }).risk, 'external-send');
  assert.equal(M.approvalToCard(ap({ title: 'x', message: 'hi' })).risk, 'internal');
});

test('受信箱は承認待ちだけを新しい順に・却下には理由が要る印', () => {
  const list = M.inbox([ap({ title: '古い' }, { id: 'o', createdAt: '2026-11-01T00:00:00Z' }), ap({ title: '済み' }, { id: 'd', status: 'approved' }), ap({ title: '新しい' }, { id: 'n', createdAt: '2026-11-09T00:00:00Z' })]);
  assert.deepEqual(list.map(c => c.id), ['n', 'o']);
  assert.equal(list[0].actions.find(a => a.id === 'reject').needsNote, true);
});

test('判断カードは選択肢・入力欄・期限・本文をそのまま card にし、効き目（effects）は出さない', () => {
  const c = M.decisionToCard({ id: 'd1', title: 'povo の更新', body: '確かめて', status: 'open', expiresAt: '2026-11-12T00:00:00Z', originAgentId: 'g', originIssueId: 'i',
    options: [{ id: 'done', label: 'やった', style: 'primary', effects: [{ type: 'comment_on_issue' }] }, { id: 'drop', label: 'やらない', style: 'destructive' }],
    inputs: [{ id: 'note', label: 'ひとこと', required: false, maxLength: 500 }], metadata: {} });
  assert.equal(c.kind, 'decision'); assert.equal(c.risk, 'internal');
  assert.deepEqual(c.options, [{ id: 'done', label: 'やった', style: 'primary' }, { id: 'drop', label: 'やらない', style: 'destructive' }]);
  assert.deepEqual(c.inputs, [{ id: 'note', label: 'ひとこと', required: false, maxLength: 500 }]);
  assert.equal(c.deadline, '2026-11-12T00:00:00Z'); assert.equal(c.sections[0].text, '確かめて');
  assert.ok(!JSON.stringify(c).includes('comment_on_issue'));
  assert.equal(M.decisionToCard({ id: 'd2', title: 'x', options: [], metadata: { risk: 'money' } }).risk, 'money');
});

test('お金の言葉がある承認・判断カードは money（risk の書き忘れでも通知のボタンで押させない）', () => {
  assert.equal(M.decisionToCard({ id: 'd', title: 'GIF 出力: 試行の費用 上限1米ドル', options: [{ id: 'go', label: '試してよい' }] }).risk, 'money');
  assert.equal(M.decisionToCard({ id: 'd', title: 'povo の更新', body: 'アプリを更新', options: [{ id: 'done', label: 'やった' }] }).risk, 'internal');
  assert.equal(M.approvalToCard(ap({ title: 'AWS の上限', summary: '月 $50 まで' })).risk, 'money');
  assert.equal(M.approvalToCard(ap({ title: 'PR レビュー', summary: '3 件の指摘' })).risk, 'internal');
  // 本文の説明の言葉では当てない（実物の判断カードで誤って当たった文）
  assert.equal(M.decisionToCard({ id: 'd', title: 'povo アプリ更新確認', body: '放置するとアプリからトッピングを購入できません', options: [{ id: 'done', label: 'やった' }] }).risk, 'internal');
  assert.equal(M.decisionToCard({ id: 'd', title: 'Getchu 再設定', body: '明示期限・費用の記載はありません', options: [{ id: 'done', label: 'やった' }] }).risk, 'internal');
  assert.equal(M.decisionToCard({ id: 'd', title: 'サーバーの更新', body: '月 3,000 円かかる', options: [{ id: 'go', label: '進める' }] }).risk, 'money');
});

// ---- 判断で何を聞いているかを画面に出す（裁定 L62cb3004: 前提・選択肢・推奨を出す。欄の見出しを選択肢の文にしない） ----
const ask = (options, over = {}) => ({ id: 'q1', kind: 'ask_user_questions', status: 'pending', issueId: 'is1', title: '期限を過ぎた: 返信', createdAt: '2026-11-30T00:00:00Z',
  payload: { version: 1, questions: [{ id: 'deadline', prompt: '期限 2026-11-28 23:59 を推定で過ぎました。担当の今の状態: 作業中\nOPS-1「返信」をどうしますか', helpText: '推奨: 担当に任せて待つ（理由）', selectionMode: 'single', options, ...over }] } });

test('自由に書く選択肢の入力欄: 見出しは「<選択肢>を選ぶ時だけ: <何を書くか>」で、選択肢の文をそのまま見出しにしない', () => {
  const c = M.interactionToCard(ask([
    { id: 'wait', label: '担当に任せて待つ（推奨）' }, { id: 'self', label: '自分でやる' },
    { id: 'extend', label: '期限を延ばす（新しい期限を YYYY-MM-DD HH:MM で書く）', freeText: true },
  ]));
  assert.deepEqual(c.inputs, [{ id: 'otherText', label: '「期限を延ばす」を選ぶ時だけ: 新しい期限を YYYY-MM-DD HH:MM で書く', placeholder: '新しい期限を YYYY-MM-DD HH:MM で書く', required: false, maxLength: 20000 }]);
  assert.notEqual(c.inputs[0].label, '期限を延ばす（新しい期限を YYYY-MM-DD HH:MM で書く）');
});

test('自由に書く選択肢の入力欄: 括弧が無ければ説明、それも無ければ「答えの文を書く」・選択肢がそれだけなら「文で答えてください」', () => {
  assert.deepEqual(M.freeInputOf({ label: 'その他', description: '希望の曜日を書く' }), { label: '「その他」を選ぶ時だけ: 希望の曜日を書く', placeholder: '希望の曜日を書く' });
  assert.deepEqual(M.freeInputOf({ label: 'その他' }), { label: '「その他」を選ぶ時だけ: 答えの文を書く', placeholder: '答えの文を書く' });
  assert.deepEqual(M.freeInputOf({ label: '回答（希望の日時を書く）' }, true), { label: '文で答えてください', placeholder: '希望の日時を書く' });
  // 記述だけの問いは「担当に任せる」「自分でやる」を補うので、入力欄は「回答」を選ぶ時だけ（必須にしない・F5）
  const only = M.interactionToCard(ask([{ id: 'answer', label: '回答', freeText: true }]));
  assert.deepEqual(only.options.map(o => o.id), ['q:delegate', 'q:self', 'answer']);
  assert.equal(only.inputs[0].label, '「回答」を選ぶ時だけ: 答えの文を書く'); assert.equal(only.inputs[0].required, false);
  assert.equal(only.question.synth, true);
});

test('ラベルの終わりの「（推奨）」の選択肢は推奨の形（primary）で出し、推奨の欄にも書く', () => {
  const c = M.interactionToCard(ask([{ id: 'wait', label: '担当に任せて待つ（推奨）' }, { id: 'self', label: '自分でやる' }]));
  assert.deepEqual(c.options.map(o => o.style), ['primary', 'default']);
  assert.equal(c.recommendation, '担当に任せて待つ');
  const none = M.interactionToCard(ask([{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]));
  assert.deepEqual(none.options.map(o => o.style), ['default', 'default']); assert.equal(none.recommendation, '');
});

test('問いの文（何が起きて何を聞いているか）と理由の文（helpText）は節になる（アプリが選択肢より上に出す）', () => {
  const c = M.interactionToCard(ask([{ id: 'wait', label: '担当に任せて待つ' }]));
  assert.deepEqual(c.sections.map(s => s.label), ['Question', 'Details']);
  assert.match(c.sections[0].text, /^期限 2026-11-28 23:59 を推定で過ぎました。/);
});

test('判断カード（decisions）の入力欄は、本体が placeholder を付けていればそのまま渡す', () => {
  const d = { id: 'd1', title: 't', options: [{ id: 'ok', label: 'OK' }], inputs: [{ id: 'memo', label: 'メモ', placeholder: '担当に伝えること' }, { id: 'x', label: 'X' }] };
  const c = M.decisionToCard(d);
  assert.equal(c.inputs[0].placeholder, '担当に伝えること');
  assert.equal('placeholder' in c.inputs[1], false);
});

test('0.10.8: 項目の可否のまとめは 5 つずつのページ・各項目を 1 問ずつ 認める・あとで（認めないは理由の欄）で選ぶ・お金の札は全部の項目で決める', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(x => ({ id: x, label: `項目 ${x}`, description: x === 'g' ? '¥480,000 の発注' : `${x} は確認済み` }));
  const entries = [{ issueId: 'is1', identifier: 'T-1', interaction: { id: 'v1', kind: 'request_item_verdicts', status: 'pending', payload: { version: 1, prompt: '確かめてください', items } } }];
  const c = M.verdictsCard({ id: 'k1', label: '見積の項目を確かめる', entries });
  assert.equal(c.kind, 'interaction');
  assert.equal(c.risk, 'money', 'ページの外の 7 つ目の金額も見る');
  assert.equal(c.title, '確認待ちの項目 7 件 — 見積の項目を確かめる（1/2 ページ）');
  assert.match(c.summary, /今は 5 つを 1 つずつ決めてください（残り 2・あと 1 ページ）/);
  assert.deepEqual(c.questions.map(q => q.id), ['q0', 'q1', 'q2', 'q3', 'q4']);
  assert.match(c.questions[0].text, /^1\/5　項目 a$/);
  assert.match(c.questions[0].help, /a は確認済み\n課題 T-1/);
  // 既定の requireReasonOn は reject なので、認めないは理由の欄（書くと認めないで送る）
  assert.deepEqual(c.questions[0].options.map(o => [o.id, o.label]), [['approve', '認める'], ['later', 'あとで']]);
  assert.equal(c.questions[0].allowFreeText, true);
  assert.equal(c.questions[0].freeIsChoice, true);
  assert.deepEqual(c.question.items[0], { id: 'q0', options: ['approve', 'later'], multiSelect: false, free: 'reject', ref: { issueId: 'is1', interactionId: 'v1', itemId: 'a' } });
  assert.deepEqual(c.actions.map(a => a.id), ['oq:answers']);
  assert.deepEqual(c.options, []);
  assert.equal(c.sections[0].text.includes('480,000'), false, 'このページの 5 つだけを出す');
  assert.equal(JSON.stringify(c).includes('全部認める'), false);
  // 理由の要らない依頼は「認めない」のボタン
  const free = M.verdictsCard({ id: 'k2', label: 'x', entries: [{ ...entries[0], interaction: { ...entries[0].interaction, payload: { version: 1, prompt: 'p', items: items.slice(0, 1), requireReasonOn: [] } } }] });
  assert.deepEqual(free.questions[0].options.map(o => o.id), ['approve', 'reject', 'later']);
  assert.equal(free.questions[0].allowFreeText, false);
  assert.equal(free.title, '確認待ちの項目 1 件 — x', '1 ページなら番号を付けない');
});

test('0.10.8: 「あとで」にした項目は後ろに回る（全部があとでなら、あとでにした順に戻る）', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f'].map(x => ({ id: x, label: `項目 ${x}` }));
  const entries = [{ issueId: 'is1', identifier: 'T-1', interaction: { id: 'v1', kind: 'request_item_verdicts', status: 'pending', payload: { version: 1, prompt: 'p', items } } }];
  const c = M.verdictsCard({ id: 'k', label: 'x', entries, later: { 'v1:a': 10, 'v1:b': 5 } });
  assert.deepEqual(c.question.items.map(q => q.ref.itemId), ['c', 'd', 'e', 'f', 'b']);
  const all = M.verdictsCard({ id: 'k', label: 'x', entries: [{ ...entries[0], interaction: { ...entries[0].interaction, payload: { version: 1, prompt: 'p', items: items.slice(0, 2) } } }], later: { 'v1:a': 10, 'v1:b': 5 } });
  assert.deepEqual(all.question.items.map(q => q.ref.itemId), ['b', 'a']);
});

test('0.10.5 A: 項目の可否のまとめのお金の札は、requestItemVerdictsPayloadSchema の文字の欄の全部と依頼の題で決める（label・題は言葉でも、ほかは金額の形で）', () => {
  const req = (payload = {}, over = {}) => [{ issueId: 'is1', identifier: 'T-1', interaction: { id: 'v1', kind: 'request_item_verdicts', status: 'pending', payload: { version: 1, prompt: '確かめてください', items: [{ id: 'a', label: '項目 a', description: '確認済み' }], ...payload }, ...over } }];
  const risk = (payload, over) => M.verdictsCard({ id: 'k', label: '項目を確かめる', entries: req(payload, over) }).risk;
  assert.equal(risk(), 'internal');
  assert.equal(risk({ items: [{ id: 'a', label: '項目 a', previewMarkdown: '合計 ¥480,000 の発注' }] }), 'money', 'previewMarkdown だけに金額');
  assert.equal(risk({ detailsMarkdown: '総額 120,000 円' }), 'money', 'detailsMarkdown だけに金額');
  assert.equal(risk({ items: [{ id: 'a', label: '支払い' }] }), 'money', 'label だけにお金の語');
  assert.equal(risk({ reasonLabel: '$30 を超える理由' }), 'money', 'reasonLabel の金額');
  assert.equal(risk({}, { title: '購入の候補' }), 'money', '依頼の題のお金の語');
  // 金額の形でなく言葉だけが本文側にある時は当てない（本文の「費用の記載はありません」で誤って当てない・interactionToCard と同じ）
  assert.equal(risk({ detailsMarkdown: '費用の記載はありません', items: [{ id: 'a', label: '項目 a', description: '購入できません', previewMarkdown: '請求は無し' }] }), 'internal');
});

test('0.10.8: 押せない形（答えの口が無い・認めるのに理由が要る）はお知らせで、このページの 5 つと「ほか N 件」を出す・一括を断る依頼も 1 つずつなら答えられる', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(x => ({ id: x, label: `項目 ${x}` }));
  const entries = [{ issueId: 'is1', identifier: 'T-1', interaction: { id: 'v1', kind: 'request_item_verdicts', status: 'pending', payload: { version: 1, prompt: '確かめてください', items } } }];
  const n = M.verdictsCard({ id: 'k', label: 'x', entries, canAnswer: false });
  assert.equal(n.kind, 'notice');
  assert.match(n.sections[0].text, /ほか 2 件$/);
  const reason = M.verdictsCard({ id: 'k', label: 'x', entries: [{ ...entries[0], interaction: { ...entries[0].interaction, payload: { version: 1, prompt: 'p', items, requireReasonOn: ['approve', 'reject'] } } }] });
  assert.equal(reason.kind, 'notice');
  const bulkNo = M.verdictsCard({ id: 'k', label: 'x', entries: [{ ...entries[0], interaction: { ...entries[0].interaction, payload: { version: 1, prompt: 'p', items, allowBulkApprove: false } } }] });
  assert.equal(bulkNo.kind, 'interaction');
  assert.equal(bulkNo.questions.length, 5);
  assert.equal(JSON.stringify(bulkNo).includes('推奨'), false);
});

test('0.10.5 B: あなたの番の links に「最新の課題を開く」と同じ課題を重ねない', () => {
  const rows = [1, 2, 3].map(n => ({ identifier: `T-${n}`, title: `t${n}`, status: 'todo', href: `https://pc.example/T/issues/T-${n}` }));
  const c = M.mineCard({ id: 'm', label: '要対応', rows });
  const steps = c.sections.find(s => s.kind === 'steps');
  assert.equal(steps.url.href, 'https://pc.example/T/issues/T-1');
  assert.deepEqual(c.links.map(l => l.url), ['https://pc.example/T/issues/T-2', 'https://pc.example/T/issues/T-3']);
});

test('0.10.5 B: あなたの番のお金の札は、並べない分も含めて課題の題の金額で決まる（3 回目のレビュー P3）', () => {
  const rows = [1, 2, 3, 4, 5, 6, 7].map(n => ({ identifier: `T-${n}`, title: n === 7 ? '要対応: 請求書 ¥480,000 の支払い' : `要対応: 確認 ${n}`, status: 'todo', href: `https://pc.example/T/issues/T-${n}` }));
  assert.equal(M.mineCard({ id: 'm', label: '要対応', rows }).risk, 'money');
  assert.equal(M.mineCard({ id: 'm', label: '要対応', rows: rows.slice(0, 6) }).risk, 'internal');
});

test('0.10.8: 認めるのに理由が要る項目は後ろに回し、答えられる項目のページを止めない（答えられる項目が無い時だけお知らせ）', () => {
  const req = (id, items, extra = {}) => ({ issueId: `is-${id}`, identifier: `T-${id}`, interaction: { id, kind: 'request_item_verdicts', status: 'pending', payload: { version: 1, prompt: 'p', items: items.map(x => ({ id: x, label: `項目 ${x}` })), ...extra } } });
  const c = M.verdictsCard({ id: 'k', label: 'x', entries: [req('v1', ['a'], { requireReasonOn: ['approve'] }), req('v2', ['b', 'c'])] });
  assert.equal(c.kind, 'interaction');
  assert.deepEqual(c.question.items.map(q => q.ref.itemId), ['b', 'c']);
  const only = M.verdictsCard({ id: 'k', label: 'x', entries: [req('v1', ['a'], { requireReasonOn: ['approve'] })] });
  assert.equal(only.kind, 'notice');
});

// 2026-12-12 持ち主「チケットをクローズするという選択肢がない」: アプリの「閉じる」は日付（day）の付いたお知らせにだけ出るので、
// 「あなたの番」と見張りの止まりにも今日の日付を付ける（閉じても、残っていれば翌日また出る）
test('あなたの番のお知らせに day を付けると閉じられる形になる（付けなければ null）', () => {
  const rows = [{ identifier: 'TASK-1', title: '包丁を送る', status: 'todo', createdAt: '2026-12-11T00:00:00Z', href: 'https://x/issues/TASK-1' }];
  assert.equal(M.mineCard({ id: 'm', label: '要対応', rows, day: '2026-12-12' }).day, '2026-12-12');
  assert.equal(M.mineCard({ id: 'm', label: '要対応', rows }).day, null);
});

// ---- 押す口の無いお知らせは必ず閉じられる（0.18.2・持ち主 2026-12-15「消せないチケットを出すのはやめて」） ----
test('報告と「直してほしい」のカードに閉じる口の日付が付く（作られた日・今日にしない）・送る直前の守りが日付の無いお知らせに付ける', async () => {
  const { reportCard, fixCard, ensureClosable, closeDayOf } = await import('../plugins/mobile/src/cards.mjs');
  assert.equal(reportCard({ commentId: 'c1', createdAt: '2026-12-14T16:00:00Z', came: 'a', did: 'b', result: 'c', state: 'd' }).day, '2026-12-15');
  assert.equal(fixCard({ rootId: 'r', since: Date.parse('2026-12-10T00:00:00Z'), why: 'no-agent' }).day, '2026-12-10');
  assert.equal(closeDayOf(null), '1970-01-01', '時刻が無い時も今日にしない（閉じた物が翌日に戻らない）');
  assert.equal(ensureClosable({ kind: 'notice', actions: [], createdAt: '2026-12-01T00:00:00Z' }).day, '2026-12-01');
  assert.equal(ensureClosable({ kind: 'notice', actions: [], day: '2026-12-02' }).day, '2026-12-02', '付いている日付は変えない');
  assert.equal(ensureClosable({ kind: 'approval', actions: [{ id: 'a' }] }).day, undefined, '押す口のあるカードには付けない');
});

test('承認の題: title が無ければ subject、それも無ければ要約の 1 行目。型の名前は題にしない', () => {
  const base = { id: 'a1', type: 'request_board_approval', status: 'pending', createdAt: '2026-12-10T00:00:00Z' };
  assert.equal(M.approvalToCard({ ...base, payload: { title: 'T', subject: 'S', summary: 'x' } }).title, 'T');
  assert.equal(M.approvalToCard({ ...base, payload: { subject: '秘書の見回り（夕 12/10）', summary: 'x' } }).title, '秘書の見回り（夕 12/10）');
  assert.equal(M.approvalToCard({ ...base, payload: { summary: '\nSlack の投稿を承認してください。\n承認後に 1 件投稿します。' } }).title, 'Slack の投稿を承認してください。');
  const t = M.approvalToCard({ ...base, payload: {} }).title;
  assert.notEqual(t, 'request_board_approval'); assert.equal(t, 'Approval request');
});


const sendPayload = { title: '送信の承認', summary: '確かめを頼む DM です。', replyBody: '本文です。', to: '佐藤さん', subject: '確かめ', channel: 'slack', slackChannelId: 'D0ABC123', threadTs: '1798071554.445899', permalink: 'https://chat.example/x', 根拠: '本人の依頼' };
test('承認の欄: 実行に使う内部の id は出さず、宛先・件名・送る手段は名前つきで出す（payload は変えない）', () => {
  const before = structuredClone(sendPayload);
  const c = M.approvalToCard(ap(sendPayload));
  assert.deepEqual(c.sections, [
    { kind: 'outgoing', label: 'Outgoing text', text: '本文です。' },
    { kind: 'field', label: '宛先', text: '佐藤さん' }, { kind: 'field', label: '件名', text: '確かめ' }, { kind: 'field', label: '送る手段', text: 'slack' }, { kind: 'field', label: '根拠', text: '本人の依頼' },
  ]);
  assert.equal(c.risk, 'external-send');
  assert.deepEqual(sendPayload, before);
});

test('承認の欄: 宛先の手がかりは落とさない（宛先が無い時の id・id の名前に入ったアドレスと文・id の形でない名前）', () => {
  const shown = p => M.approvalToCard(ap({ title: 'T', replyBody: 'b', ...p })).sections.slice(1).map(s => [s.label, s.text]);
  assert.deepEqual(shown({ channel: 'slack', slackChannelId: 'C1' }), [['送る手段', 'slack'], ['slackChannelId', 'C1']]);
  assert.deepEqual(shown({ to: 'A', calendarId: 'a@example.com', ticketId: '番号はまだ決まっていません', valid: 'ok', 金額: '300' }), [['宛先', 'A'], ['calendarId', 'a@example.com'], ['ticketId', '番号はまだ決まっていません'], ['valid', 'ok'], ['金額', '300']]);
  assert.deepEqual(shown({ to: 'A', channel: '#general' }), [['宛先', 'A'], ['送る手段', '#general']]);
});

test('承認の版: 欄に出さない送り先の id だけが変わっても、カードの版は変わる（古いカードの押しを断る）', async () => {
  const { cardVersion } = await import('../plugins/mobile/src/relay.mjs');
  const v = id => cardVersion(M.approvalToCard(ap({ ...sendPayload, slackChannelId: id })));
  assert.notEqual(v('D1'), v('C2'));
  assert.equal(v('D1'), v('D1'));
});

test('承認の欄の名前は AI に渡す前提にだけ付け、機械の判定が見る前提は値だけにする', async () => {
  const { viewOf } = await import('../plugins/mobile/src/judge-view.mjs');
  const { judgeCard } = await import('../plugins/card-judge.mjs');
  const view = p => { const a = ap(p); return viewOf({ kind: 'approval', id: 'a1', approval: a, card: M.approvalToCard(a) }); };
  const v = view(sendPayload);
  assert.equal(v.authoredPremise, '承認内容:\n確かめを頼む DM です。\n\n宛先:\n佐藤さん\n\n件名:\n確かめ\n\n送る手段:\nslack\n\n本文（全文）:\n本文です。\n\n根拠:\n本人の依頼'); // 決まった順と見出し（mobile-approval-order.test.mjs）
  assert.equal(v.premise, '確かめを頼む DM です。\n佐藤さん\n確かめ\nslack\n本人の依頼\n本文です。');
  // 欄の名前が「題の言い直し」の規則や、中身の無い前提の字数に当たらない
  const codes = p => judgeCard(view(p)).fails.map(f => f.code);
  assert.deepEqual(codes({ title: '料金表のページを新しい版に差し替える', summary: '今の料金表は古い版のままです。新しい版に替えてよいかを決めてください。', details: '料金表のページを新しい版に差し替える\n古い版は 11 月の物。新しい版は確認済みで、戻す手順もある。' }), []);
  assert.deepEqual(codes({ title: '担当の設定を変える', summary: 'お願いします', nextActionOnApproval: '変更する', proposedComment: '承認' }), ['no-premise']);
  assert.match(view({ title: 'T', summary: 's', 状態: '取引先の合意済み' }).authoredPremise, /状態: 取引先の合意済み/);
});
