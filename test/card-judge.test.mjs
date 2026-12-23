// 問いを出す前の機械の判定（plugins/card-judge.mjs の judgeCard と、plugins/mobile/src/judge-view.mjs の viewOf）。
// 仕様: docs/design/2026-12-04-question-judge-gate.md の「確かめ方」。入力は、今の main のカードの作り（cards.mjs・outside-questions.mjs）のまま。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeCard, listedOf, listedPhrases, isHollow, overlap, fieldsOf, FORM_CHECKS, CODES, KIND_OF, FAIL_NAME, FAIL_FIX, recipientText } from '../plugins/card-judge.mjs';
import { viewOf, formOf } from '../plugins/mobile/src/judge-view.mjs';
import { approvalToCard, interactionToCard, decisionToCard, caseToCard, questionLinkCard, verdictsCard, keyNoticeCard } from '../plugins/mobile/src/cards.mjs';
import { outsideItemToCard } from '../plugins/mobile/src/outside-questions.mjs';

const PREMISE = '取引先から 12 月 3 日に届いた依頼です。元の文面と、こちらで確かめた在庫の数・発送の締め切りを下に書きました。';
const brief = { what: `T-1 発送の件\n${PREMISE}`, history: '担当: 在庫を確かめました', now: '状態: 確認待ち（in_review）・担当: 事務', ask: '' };
const codes = r => r.fails.map(f => f.code).sort();
const judgeItem = it => judgeCard(viewOf(it));
const caseItem = (kase, extra = {}) => ({ kind: 'case', id: 'c1', issueId: 'c1', ask: kase.ask || kase.summary || '', card: caseToCard({ id: 'c1', title: '発送の件', assigneeAgentId: 'g1' }, kase), briefRead: true, brief, ...extra });
const question = (prompt, options, extra = {}) => ({ id: 'i1', issueId: 'is1', kind: 'ask_user_questions', status: 'pending', title: extra.title || '', payload: { questions: [{ id: 'q1', prompt, selectionMode: 'single', options, ...(extra.helpText ? { helpText: extra.helpText } : {}) }] }, createdAt: '2026-12-03T00:00:00Z' });
const qItem = (i, extra = {}) => { const card = interactionToCard(i); return { kind: 'interaction', id: i.id, issueId: i.issueId, card, question: card.question || null, ask: i.payload.questions?.[0]?.prompt || i.payload.prompt || i.title, briefRead: true, brief, ...extra }; };
const oqItem = (item, extra = {}) => ({ kind: 'oq', id: 'x', oq: { source: 'acme.tickets', itemId: item.id }, oqItem: item, card: outsideItemToCard('acme.tickets', item, { label: '窓口' }), ...extra });

// ---- TestFlight の 4 例（2026-12-03） ----
test('AJwZXaNa: 問いが「ある／ない／不明」を挙げているのに、選択肢が決め打ちの 2 択 → listed-answers-missing。選択肢を書いた後は通る', () => {
  const ask = 'この通知の Mac OS ログインに心当たりがありますか。「ある／ない／不明」で教えてください。';
  const old = qItem(question(ask, [{ id: 'go', label: '私なら: 心当たりがあると答える' }, { id: 'stop', label: 'やめる' }]));
  assert.deepEqual(codes(judgeItem(old)), ['listed-answers-missing']);
  const fixed = qItem(question(ask, [{ id: 'o1', label: 'ある', description: '通知を既読にして閉じる' }, { id: 'o2', label: 'ない', description: 'パスワードを変える手順を出す' }, { id: 'o3', label: '不明', description: '端末の一覧を調べて報告する' }, { id: 'other', label: 'どれでもない（文で答える）', freeText: true }]));
  const r = judgeItem(fixed);
  assert.equal(r.ok, true, JSON.stringify(r.fails));
  assert.deepEqual(fixed.card.options.map(o => o.label).slice(0, 3), ['ある', 'ない', '不明']);
});

test('AHzwixP-: 件の問いが「やった」「あとで」「やらない」を挙げているのに、節「選択肢」が無い → listed-answers-missing と no-options。節を書いた後は 3 つで通る', () => {
  const ask = '発送対応について、カードで「やった」「あとで」「やらない」を選んでください。';
  const bad = caseItem({ summary: PREMISE, ask, rec: '今日中に発送します。', why: '締め切りが明日だからです。' });
  assert.deepEqual(bad.card.options.map(o => o.id), ['case:drop'], '単位 1 の後は「推奨で進める」を出さない（取り下げだけが残る）');
  assert.deepEqual(codes(judgeItem(bad)), ['listed-answers-missing', 'no-options']);
  const good = caseItem({ summary: PREMISE, ask, options: '- やった — 発送済みとして記録する\n- あとで — 明日の朝にもう一度出す（推奨）\n- やらない — 取引を取り消す手順を出す', rec: 'あとで', why: '締め切りが明日だからです。' });
  const r = judgeItem(good);
  assert.equal(r.ok, true, JSON.stringify(r.fails));
  assert.deepEqual(good.card.options.map(o => o.label), ['やった', 'あとで', 'やらない', '取り下げる']);
});

test('ANHJqgAV: 「報告:」が題の言い直しで、元の報告の中身が無い外の問い → restated-field', () => {
  const item = { id: 'job-1', title: 'PromptFlow: PromptFlowのバグ報告に対し、窓口が要望かバグかを確認する', question: 'この報告はバグですか、要望ですか？バグなら直してよいですか？\n報告: PromptFlowのバグ報告に対し、窓口が要望かバグかを確認する', options: [{ id: 'bug', label: 'バグとして直す' }, { id: 'wish', label: '要望（今は直さない）' }] };
  const r = judgeItem(oqItem(item));
  assert.ok(codes(r).includes('restated-field'), JSON.stringify(r.fails));
  // 出どころが元の報告の全文（context）を付け、「報告:」を中身にした後は通る
  const fixed = { ...item, question: 'この報告はバグですか、要望ですか？バグなら直してよいですか？', context: '報告の全文: 保存のボタンを押すと、入力した下書きが消えて一覧に戻る。再現は 3 回中 3 回。昨日の版から起きている。画面の録画あり。' };
  assert.equal(judgeItem(oqItem(fixed)).ok, true);
});

test('AM6xNBhi: 3 つの手を挙げているのに選択肢が無い（文で答える）・指す PR は closed → no-options・listed-answers-missing・target-closed', () => {
  const item = { id: 'job-2', title: '再起動で中断しました', question: '再起動で中断しました。PR #1593 が出ています。依頼は「一覧の並び替えを直す」で、途中までの変更は branch に残っています。試験は 3 つのうち 2 つが通っています。この PR を正とするか、作業を続けるか、取り消すかを指示してください。', allowOther: true };
  const r = judgeItem(oqItem(item));
  assert.deepEqual(codes(r), ['listed-answers-missing', 'no-options']);
  // 出どころが相手（PR）と状態を名乗った時
  const withRef = judgeItem(oqItem({ ...item, refs: [{ type: 'pr', id: '1593', state: 'closed', role: 'target' }] }, { refs: [{ type: 'pr', id: '1593', state: 'closed', role: 'target' }] }));
  assert.deepEqual(codes(withRef), ['listed-answers-missing', 'no-options', 'target-closed']);
});

// ---- 落ちてはいけない物（今の main の形のまま） ----
test('今の承認（Approve・Reject・説明なし。外への発信は送る本文つき）は通る・送る本文の無い外への発信は no-premise', () => {
  const a = { id: 'a1', type: 'request_board_approval', status: 'pending', payload: { title: '返信の承認', summary: 's', replyBody: 'お世話になっております。' }, requestedByAgentId: 'g1' };
  const it = { kind: 'approval', id: 'a1', approval: a, card: approvalToCard(a) };
  assert.equal(formOf(it), 'approval');
  assert.deepEqual(it.card.actions.map(x => x.label), ['Approve', 'Reject']);
  assert.equal(judgeItem(it).ok, true);
  const noBody = { ...a, payload: { title: '返信の承認', to: 'a@example.com' } };
  assert.deepEqual(codes(judgeItem({ kind: 'approval', id: 'a1', approval: noBody, card: approvalToCard(noBody) })), ['no-premise']);
});

test('今の確認（request_confirmation の既定の Accept・Reject）は通る・答えを挙げた確認は listed-answers-missing', () => {
  const conf = prompt => ({ id: 'i2', issueId: 'is1', kind: 'request_confirmation', status: 'pending', payload: { prompt, detailsMarkdown: PREMISE }, createdAt: '2026-12-03T00:00:00Z' });
  const it = prompt => { const i = conf(prompt); return { kind: 'interaction', id: i.id, issueId: 'is1', card: interactionToCard(i), ask: prompt, briefRead: true, brief }; };
  const ok = it('この内容で発注してよいですか。');
  assert.equal(formOf(ok), 'confirm');
  assert.deepEqual(ok.card.actions.map(a => a.label), ['Accept', 'Reject']);
  assert.equal(judgeItem(ok).ok, true);
  assert.deepEqual(codes(judgeItem(it('心当たりは「ある／ない／不明」のどれですか。'))), ['listed-answers-missing']);
  // 挙げた答えが 2 つまでの既定の確認は、Accept・Reject で答えられるので落とさない
  assert.equal(judgeItem(it('この内容で実施しますか（実施する／しない）。')).ok, true);
});

test('元の画面で答える形（問いの多い質問・答えられない判断書・外の問いの answerable:false）は、選択肢なしで通る', () => {
  const many = { id: 'i3', issueId: 'is1', kind: 'ask_user_questions', status: 'pending', title: '5 つの確認', payload: { questions: [1, 2, 3, 4, 5].map(n => ({ id: `q${n}`, prompt: `問い ${n} はどうしますか`, selectionMode: 'single', options: [{ id: 'a', label: 'する' }] })) } };
  const link = { kind: 'interaction', id: 'i3', issueId: 'is1', card: questionLinkCard(many, { identifier: 'T-1', href: 'https://pc.example/T/issues/T-1' }), ask: '問い 1 はどうしますか' };
  assert.equal(formOf(link), 'link');
  assert.equal(judgeItem(link).ok, true);
  const v = verdictsCard({ id: 'g', label: '記事の確認', canAnswer: false, entries: [{ issueId: 'is1', identifier: 'T-1', interaction: { id: 'v1', payload: { items: [{ id: 'x', label: '記事 A' }] } } }] });
  const vIt = { kind: 'verdicts', id: 'g', card: v };
  assert.equal(formOf(vIt), 'link');
  assert.equal(judgeItem(vIt).ok, true);
  // 承認待ち・アカウントの停止の知らせ（外の問いの answerable:false）
  const stop = oqItem({ id: 'acct-1', title: 'アカウントが止まっています', question: '利用枠を使い切ったため、作業用のアカウントが 12 月 4 日 09:10 から止まっています。枠が戻るのは 14:00 の見込みです。元の画面で確かめてください。', answerable: false, link: 'https://tickets.example/a/1' });
  assert.equal(formOf(stop), 'link');
  assert.equal(judgeItem(stop).ok, true, JSON.stringify(judgeItem(stop).fails));
});

test('押せる判断書（認める・認めない・あとで）は、相手の状態（e）だけを見る', () => {
  const v = verdictsCard({ id: 'g', label: '記事の確認', canAnswer: true, entries: [{ issueId: 'is1', identifier: 'T-1', interaction: { id: 'v1', payload: { items: [{ id: 'x', label: '記事 A' }] } } }] });
  const it = { kind: 'verdicts', id: 'g', card: v, question: v.question };
  assert.equal(formOf(it), 'verdicts');
  assert.deepEqual(FORM_CHECKS.verdicts, ['e']);
  assert.equal(judgeItem(it).ok, true);
});

test('本文に済んだ課題・merged の PR の番号を経緯として書いただけの問いは target-closed にならない（refs に入れるのは仕組みが知っている相手だけ）', () => {
  const i = question('前回の T-12（完了）と PR #88（merged）の続きとして、次の発注先を A 社にしますか。', [{ id: 'a', label: 'A 社にする', description: '見積もりを依頼する' }, { id: 'b', label: '今のまま', description: '何もしない' }]);
  const r = judgeItem(qItem(i));
  assert.equal(r.ok, true, JSON.stringify(r.fails));
  // 相手として渡された時だけ当たる。unknown は落とさない
  assert.deepEqual(codes(judgeItem(qItem(i, { refs: [{ type: 'issue', id: 'x', state: 'done', role: 'target' }] }))), ['target-closed']);
  assert.equal(judgeItem(qItem(i, { refs: [{ type: 'issue', id: 'x', state: 'unknown', role: 'target' }, { type: 'issue', id: 'y', state: 'done', role: 'mention' }] })).ok, true);
});

test('件名・差出人・品名を鉤括弧で引いただけの問いは listed-answers-missing にならない', () => {
  const kase = { summary: PREMISE, ask: '「請求書の件」のメールに返信しますか。', rec: '今日中に返信します。', why: '先方が待っているからです。' };
  const it = caseItem(kase);
  assert.deepEqual(it.card.options.map(o => o.id), ['case:go', 'case:drop'], '答えを挙げていない件には「推奨で進める」が残る');
  assert.equal(judgeItem(it).ok, true, JSON.stringify(judgeItem(it).fails));
  assert.deepEqual(listedOf('「A 社」「B 社」に送りますか。').answers, []);
});

test('通る例: 3 択の問い・選択肢つきの判断・自由記述の欄だけの問い。仕組みが足す操作は (c) を満たす数に入らない', () => {
  const three = qItem(question('工事の立ち入りを許可しますか。', [{ id: 'a', label: '許可する', description: '管理会社に返信する' }, { id: 'b', label: '日を変える', description: '候補日を聞く' }, { id: 'c', label: '断る', description: '断りの返信を出す' }]));
  assert.equal(judgeItem(three).ok, true);
  const d = { id: 'd1', title: '佐川集荷の申込み', body: `${PREMISE}\n集荷を申し込みますか。`, options: [{ id: 'yes', label: '申し込む' }, { id: 'no', label: '申し込まない' }], originIssueId: 'is1', createdAt: '2026-12-03T00:00:00Z' };
  const dIt = { kind: 'decision', id: 'd1', issueId: 'is1', card: decisionToCard(d), ask: `${d.title}\n${d.body}`, briefRead: true, brief };
  assert.equal(judgeItem(dIt).ok, true, JSON.stringify(judgeItem(dIt).fails));
  // 自由記述の欄だけの問い（仕組みが「担当に任せる」「自分でやる」を足す）
  const free = qItem(question('新しい期限をいつにしますか。', [{ id: 'other', label: '期限を書く', freeText: true }]));
  assert.deepEqual(free.card.options.map(o => o.id), ['q:delegate', 'q:self', 'other']);
  assert.equal(judgeItem(free).ok, true);
  // 答えを挙げた自由記述だけの問いは、足された「担当に任せる」「自分でやる」では満たされない
  const listed = qItem(question('対応は「やった／あとで」のどちらですか。', [{ id: 'other', label: '答えを書く', freeText: true }]));
  assert.deepEqual(codes(judgeItem(listed)), ['listed-answers-missing', 'no-options']);
});

test('知らない形のカードは判定されず（unjudged）・お知らせは view にしない', () => {
  assert.equal(judgeCard({ form: 'unknown', title: 'x' }).unjudged, true);
  assert.equal(judgeCard({ form: 'unknown', title: 'x' }).ok, true);
  assert.equal(formOf({ kind: 'brand-new-kind', card: { title: 'x' } }), 'unknown');
  assert.equal(viewOf({ kind: 'notice', card: keyNoticeCard({ id: 'key:u1', state: 'none' }) }), null);
  for (const k of ['stopped', 'report', 'report-digest', 'mine']) assert.equal(viewOf({ kind: k, card: { title: 'x' } }), null);
});

// ---- 項目ごと ----
test('(a) 前提: 「バグですか」「直しますか」だけの問いは no-premise。前提をまだ読めていない回は判定しない', () => {
  const i = question('バグですか。直しますか。', [{ id: 'a', label: 'バグとして直す', description: '修正を始める' }, { id: 'b', label: '直さない', description: '閉じる' }]);
  const bare = qItem(i, { brief: { what: '（元の課題の本文はありません）', history: '（まだ担当のコメントはありません）', now: '状態: 確認待ち（in_review）・担当: 事務', ask: '' } });
  assert.deepEqual(codes(judgeItem(bare)), ['no-premise']);
  const unread = judgeItem(qItem(i, { brief: null, briefRead: false }));
  assert.equal(unread.ok, true);
  assert.ok(unread.skipped.includes('no-premise'));
});

test('(d) 中身の無い名前: 「推奨で進める」「進める」だけで、押すと何が起きるかが無い選択肢は hollow-option', () => {
  assert.ok(isHollow('推奨で進める') && isHollow('進める') && isHollow('1. Go ahead') && isHollow('進めます。'));
  assert.ok(!isHollow('A 社に発注する') && !isHollow('はい'));
  const hollow = qItem(question('この件はどうしますか。', [{ id: 'a', label: '推奨で進める' }, { id: 'b', label: '取り下げる', description: '課題を閉じる' }]));
  assert.deepEqual(codes(judgeItem(hollow)), ['hollow-option']);
  const withEffect = qItem(question('この件はどうしますか。', [{ id: 'a', label: '推奨で進める', description: 'A 社に 10 箱を発注する' }, { id: 'b', label: '取り下げる', description: '課題を閉じる' }]));
  assert.equal(judgeItem(withEffect).ok, true);
  // 件: 「私なら」の文も「進めます」だけなら、「推奨で進める」の中身が無い
  assert.deepEqual(codes(judgeItem(caseItem({ summary: PREMISE, ask: 'この件を進めますか。', rec: '進めます。' }))), ['hollow-option']);
});

test('(f)(g)(h): 欄の重なり・「判断は不要」・同じ課題の二重', () => {
  assert.ok(overlap('PromptFlowのバグ報告に対し、窓口が確認する', 'PromptFlowのバグ報告に対し、窓口が確認する件') >= 0.8);
  assert.ok(overlap('保存を押すと下書きが消える。再現 3 回中 3 回', 'PromptFlowのバグ報告に対し、窓口が確認する') < 0.8);
  assert.deepEqual(fieldsOf('直しますか？\n報告: 題と同じ文').map(f => f.label), ['報告']);
  assert.deepEqual(codes(judgeItem(caseItem({ summary: PREMISE, ask: '書類は受け取り済みです。今の追加判断は不要です。', rec: 'このまま保管します。' }))), ['nothing-to-decide']);
  const dup = caseItem({ summary: PREMISE, ask: 'この件を A 社に発注しますか。', rec: 'A 社に 10 箱を発注します。' }, { dups: ['T-1 の期限を過ぎています'] });
  assert.deepEqual(codes(judgeItem(dup)), ['duplicate-ask']);
});

test('(c) 鉤括弧の無い並び（A するか、B するか、C するかを指示して）は数で比べる・答え方を言わない文は読まない', () => {
  assert.deepEqual(listedPhrases('この PR を正とするか、作業を続けるか、取り消すかを指示してください。'), ['この PR を正とする', '作業を続ける', '取り消す']);
  assert.deepEqual(listedPhrases('A 社にするか、今のままにするか。'), []);
  const v = { form: 'question', title: 't', ask: 'この PR を正とするか、作業を続けるか、取り消すかを指示してください。', premise: PREMISE, premiseRead: true, freeText: false, refs: [], fields: [] };
  assert.deepEqual(codes(judgeCard({ ...v, options: [{ label: 'PR を使う', authored: true }, { label: '続ける', authored: true }] })), ['listed-answers-missing']);
  assert.equal(judgeCard({ ...v, options: [{ label: 'PR を使う', authored: true }, { label: '続ける', authored: true }, { label: 'やめる', authored: true }] }).ok, true);
});

test('(c) 「／」の並び: 「A する／B する／C する、のいずれか」に「推奨で進める」だけの件（実物の形）は当たる・問いの文の中の括弧の並びは名前で比べる・日付と答え方を言わない並びは読まない', () => {
  // 実物（2026-12-04 の受信箱）: 3 つの手を挙げているのに、押せるのは「推奨で進める」と「取り下げる」だけ
  const kase = { summary: PREMISE, ask: '3本を確認して結果をカードに記入する／1週間後に回す／追跡を終了する、のいずれか。', rec: 'まず全文と対象の版を確認し、確認できた回だけ結果をまとめて記入します。', why: '本文未確認のため承認可否を判断できません。' };
  const it = caseItem(kase);
  assert.deepEqual(it.card.options.map(o => o.id), ['case:go', 'case:drop']);
  assert.deepEqual(codes(judgeItem(it)), ['listed-answers-missing']);
  assert.deepEqual(listedOf(kase.ask), { answers: ['3本を確認して結果をカードに記入する', '1週間後に回す', '追跡を終了する'], loose: true });
  // 問いの文の中の括弧の並び（短い語）は名前で比べる
  const paren = 'この通知に対応する、ご自身のログインに心当たりがありますか（ある／ない／不明）。';
  assert.deepEqual(listedOf(paren), { answers: ['ある', 'ない', '不明'], loose: false });
  const opts = labels => labels.map((l, n) => ({ id: `o${n}`, label: l, description: '記録する' }));
  assert.equal(judgeItem(qItem(question(paren, opts(['不明（推奨）', 'ある', 'ない'])))).ok, true);
  assert.deepEqual(codes(judgeItem(qItem(question(paren, opts(['ある', 'ない']))))), ['listed-answers-missing']);
  // 読まない並び
  for (const s of ['2026／12／05 の会議に出ますか。', '請求書／領収書のメールが届きました。返信しますか。', '見積（A 社／B 社）を添えました。', 'feat/a と feat/b のどちらを先に入れますか。']) assert.deepEqual(listedOf(s).answers, [], s);
});

test('連問は問いごとに見る', () => {
  const i = { id: 'i9', issueId: 'is1', kind: 'ask_user_questions', status: 'pending', title: '2 つの確認', payload: { questions: [
    { id: 'q1', prompt: '発送は「やった／あとで／やらない」のどれですか。', selectionMode: 'single', options: [{ id: 'a', label: 'やった' }, { id: 'b', label: 'あとで' }] },
    { id: 'q2', prompt: '領収書は要りますか。', selectionMode: 'single', options: [{ id: 'y', label: '要る' }, { id: 'n', label: '要らない' }] },
  ] }, createdAt: '2026-12-03T00:00:00Z' };
  const it = qItem(i);
  assert.equal(formOf(it), 'questions');
  const r = judgeItem(it);
  assert.deepEqual(codes(r), ['listed-answers-missing']);
  assert.match(r.fails[0].detail, /問い 1: .*やらない/);
});

test('項目の名前は 20 個（12-10 に m〜s、12-23 に t を足した）・形の表に無い項目は skipped に入る', () => {
  assert.deepEqual(Object.values(CODES), ['no-premise', 'no-options', 'listed-answers-missing', 'hollow-option', 'target-closed', 'restated-field', 'nothing-to-decide', 'duplicate-ask', 'garbled-wording', 'too-dense', 'answer-set-missing', 'unsendable-target', 'no-open-url', 'multi-article', 'no-source-ask', 'permission-vs-done', 'later-after-deadline', 'truncated-ask', 'notice-needs-action', 'before-pickup']);
  const r = judgeCard({ form: 'approval', title: 't', ask: 't', premise: PREMISE, options: [] });
  assert.ok(['no-options', 'listed-answers-missing', 'hollow-option'].every(c => r.skipped.includes(c)));
  assert.ok(judgeCard({ form: 'question', title: 't', ask: 't', premise: PREMISE, options: [] }).skipped.includes('unsendable-target'), 'l は承認の形だけ');
});

// ---- 送れない相手への送信の承認（項目 l・2026-12-07。範囲 docs/review/2026-12-07-send-proof-judge-scope.md） ----
// 相手の名前は公開の package に書かない（試験の宛先も example の名前）
const RULES = { sendableChannels: ['gmail'], unsendableTargets: ['no-reply@', 'market.example'] };
const sendApproval = (payload, rules = RULES) => {
  const a = { id: 'a9', type: 'request_board_approval', status: 'pending', payload: { title: '返信の承認', summary: '問い合わせへの返信です。', replyBody: 'お世話になっております。ご連絡ありがとうございます。', ...payload }, requestedByAgentId: 'g1' };
  return judgeCard(viewOf({ kind: 'approval', id: a.id, approval: a, card: approvalToCard(a) }, rules));
};
test('l: 外への送信の承認で channel が空・一覧に無い値（owner-app・web-form）なら unsendable-target で落ちる', () => {
  assert.deepEqual(codes(sendApproval({ to: 'taro@example.com' })), ['unsendable-target']);
  for (const channel of ['owner-app', 'web-form', 'Mail-Web']) {
    const r = sendApproval({ channel, to: 'taro@example.com' });
    assert.deepEqual(codes(r), ['unsendable-target'], channel);
    assert.match(r.fails[0].detail, /担当が送れる手段（gmail）にありません/);
  }
});
test('l: PR のレビューの承認（channel github・宛先 <repo>#<番号>）は、github が送れる手段の会社では通り、無い会社では落ちる', () => {
  const rules = { sendableChannels: ['gmail', 'github'], unsendableTargets: ['no-reply@', 'market.example'] };
  const pr = { kind: 'pr-review-approve', channel: 'github', to: 'example-org/app#12', repo: 'example-org/app', prNumber: 12 };
  assert.equal(sendApproval(pr, rules).ok, true);
  assert.deepEqual(codes(sendApproval(pr)), ['unsendable-target'], 'github が送れる手段に無い会社（gmail だけ）は差し戻す');
  assert.deepEqual(codes(sendApproval({ ...pr, channel: undefined }, rules)), ['unsendable-target'], 'channel の無い PR の承認は差し戻す');
});
test('l: gmail で普通の宛先なら通る（channel の大文字小文字は問わない）・gmail でも送れない相手の目印に当たる宛先は落ちる', () => {
  assert.equal(sendApproval({ channel: 'gmail', to: 'taro@example.com' }).ok, true);
  assert.equal(sendApproval({ channel: 'GMail', to: 'taro@example.com' }).ok, true);
  for (const to of ['no-reply@market.example', 'NO-REPLY@other.example', 'support@market.example']) {
    const r = sendApproval({ channel: 'gmail', to });
    assert.deepEqual(codes(r), ['unsendable-target'], to);
    assert.match(r.fails[0].detail, /担当が送れない相手/);
  }
});
test('l: 送れない相手の目印がある会社では、宛先（to）の無い gmail の承認（下書き・スレッドへの返信で id だけ）も落ちる', () => {
  for (const payload of [{ channel: 'gmail' }, { channel: 'gmail', to: '' }, { channel: 'gmail', to: '  ' }, { channel: 'gmail', to: [] }, { channel: 'gmail', to: {} }, { channel: 'gmail', draftId: 'r-1', threadId: 't-1' }]) {
    const r = sendApproval(payload);
    assert.deepEqual(codes(r), ['unsendable-target'], JSON.stringify(payload));
    assert.match(r.fails[0].detail, /宛先（to）が書かれていません/);
  }
  // 目印の無い会社では宛先の空を見ない（送れる手段だけの会社）
  assert.equal(sendApproval({ channel: 'gmail', threadId: 't-1' }, { sendableChannels: ['gmail'] }).ok, true);
});
test('l: 配列・物の宛先も中の値をつないで目印で照らす', () => {
  for (const to of [['taro@example.com', 'no-reply@market.example'], [{ email: 'Support@Market.Example', name: '窓口' }], { address: 'no-reply@other.example' }]) {
    const r = sendApproval({ channel: 'gmail', to });
    assert.deepEqual(codes(r), ['unsendable-target'], JSON.stringify(to));
    assert.match(r.fails[0].detail, /担当が送れない相手/);
  }
  assert.equal(sendApproval({ channel: 'gmail', to: ['taro@example.com', { email: 'hanako@example.com' }] }).ok, true);
  assert.equal(recipientText([' a@example.com ', { email: 'b@example.com', name: 'B' }, null, 3]), 'a@example.com, b@example.com, B, 3');
});
test('l: 外への送信でない承認・判断カード・質問には当てない', () => {
  const a = { id: 'a8', type: 'request_board_approval', status: 'pending', payload: { title: '予算の承認', summary: PREMISE, risk: 'internal' }, requestedByAgentId: 'g1' };
  const view = viewOf({ kind: 'approval', id: a.id, approval: a, card: approvalToCard(a) }, RULES);
  assert.equal(view.external, false);
  assert.equal(judgeCard(view).fails.some(f => f.code === 'unsendable-target'), false);
  const d = viewOf({ kind: 'decision', id: 'd1', issueId: 'is1', ask: 'どうしますか。', card: decisionToCard({ id: 'd1', title: '返信の送り方', body: PREMISE, options: [{ id: 'y', label: 'アプリで送る' }, { id: 'n', label: 'あとで' }] }), briefRead: true, brief }, RULES);
  assert.equal(d.channel, undefined, '判断カードには送る手段を写さない');
  assert.equal(judgeCard({ ...d, external: true, sendableChannels: ['gmail'] }).fails.some(f => f.code === 'unsendable-target'), false, '承認の形でなければ l を見ない');
});
test('l: 会社ごとの一覧が空（公開の既定）・決まりを渡さない時は何も落とさない', () => {
  for (const rules of [null, {}, { sendableChannels: [], unsendableTargets: [] }]) {
    assert.equal(sendApproval({ to: 'no-reply@market.example' }, rules).ok, true, JSON.stringify(rules));
    assert.equal(sendApproval({ channel: 'owner-app', to: 'no-reply@market.example' }, rules).ok, true, JSON.stringify(rules));
  }
  // 送れる手段だけ・送れない相手だけの会社
  assert.equal(sendApproval({ channel: 'gmail', to: 'no-reply@market.example' }, { sendableChannels: ['gmail'] }).ok, true);
  assert.deepEqual(codes(sendApproval({ to: 'no-reply@market.example' }, { unsendableTargets: ['market.example'] })), ['unsendable-target']);
});
test('l: 種類は options・名前と直し方がある・承認の形の項目に入る', () => {
  assert.equal(KIND_OF['unsendable-target'], 'options');
  assert.ok(FAIL_NAME['unsendable-target']);
  assert.match(FAIL_FIX['unsendable-target'], /アプリ.*この文で送る.*直す.*送らない/);
  assert.ok(FORM_CHECKS.approval.includes('l'));
  assert.ok(!FORM_CHECKS.question.includes('l') && !FORM_CHECKS.decision.includes('l'));
});
test('l: judge-view は承認の payload.channel（小文字）と payload.to と、会社ごとの決まり（小文字）を view に写す', () => {
  const a = { id: 'a7', type: 'request_board_approval', status: 'pending', payload: { title: '返信', replyBody: '本文', channel: ' Gmail ', to: 'Taro@Example.com' }, requestedByAgentId: 'g1' };
  const v = viewOf({ kind: 'approval', id: a.id, approval: a, card: approvalToCard(a) }, { sendableChannels: ['GMAIL', ' ', 3], unsendableTargets: ['Market.Example'] });
  assert.deepEqual([v.channel, v.to, v.sendableChannels, v.unsendableTargets], ['gmail', 'Taro@Example.com', ['gmail', '3'], ['market.example']]);
  const none = viewOf({ kind: 'approval', id: a.id, approval: a, card: approvalToCard(a) });
  assert.deepEqual([none.sendableChannels, none.unsendableTargets], [[], []]);
});
