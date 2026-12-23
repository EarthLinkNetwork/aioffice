// 12-10 の TestFlight の 5 件（.eln/tf-shots の AK7U0woh・AGARPMzW・AAu2NxAA・AFfgJWwT・AB_mLTSJ・AFjR_g4L・AKHL-lbB）の実物の形を入力にした試験。
// 範囲: docs/review/2026-12-10-cards-judgeable-scope.md。人の名前は「X さん」「相手」に置き換えた（公開の package に人の名前を書かない）
// Tier A: どれも直す前のコードで落ちることを確かめてから直した（受信箱に出た形が、機械の確かめで差し戻される）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeCard, CODES, KIND_OF, FAIL_FIX, FAIL_NAME, laterAt, deadlinesIn } from '../plugins/card-judge.mjs';
import { viewOf, formOf } from '../plugins/mobile/src/judge-view.mjs';
import { decisionToCard, interactionToCard } from '../plugins/mobile/src/cards.mjs';
import { judgeStage } from '../plugins/mobile/src/judge-stage.mjs';
import { reportItems, reportsBeside } from '../plugins/mobile/src/relay.mjs';
import { optionLabel } from '../apps/mobile/src/decide.ts';

const codes = r => r.fails.map(f => f.code).sort();
const brief = (what = 'T-1 の件\n担当が元のメールと経緯を読み、判断に要る事実を下にまとめた。') => ({ what, history: '担当: 調べた', now: '状態: 確認待ち（in_review）・担当: 事務', ask: '' });
const iItem = (i, extra = {}) => { const card = interactionToCard(i); return { kind: 'interaction', id: i.id, issueId: 'is1', card, question: card.question || null, ask: i.payload.prompt ?? i.payload.questions?.[0]?.prompt, briefRead: true, brief: brief(), ...extra }; };
const dItem = (d, extra = {}) => ({ kind: 'decision', id: d.id, issueId: 'is1', card: decisionToCard(d), createdAt: d.createdAt, ask: [d.title, d.body].join('\n'), briefRead: true, brief: brief(), ...extra });
const judge = it => judgeCard(viewOf(it));

// ---- 1. AK7U0woh: Blog の確認（interaction de085770 の形・本文は短くした） ----
const ARTICLE = ['# EmDash のプラグインに許す通信先を、8 つの例で確かめた', '', 'CMS のプラグインに「この名前には通信してよい」と許す時、その書き方がどの名前まで通すのかは、文字を読んだだけでは決まりません。', '', '出典: https://docs.emdashcms.com/plugins/creating-plugins/capabilities/'].join('\n');
const blogDetails = top => [
  ...top,
  '## 要点', 'EmDashの通信先の許可一覧を8例で検証した記事です。', '', '## 確認する範囲', '下に掲載した日本語の文章全体が対象です。', '', '## 本文（省略なし）', '', ARTICLE, '',
  '## 選択後の動き', '- この文章でよい（推奨）: この版の日本語の文章を確認済みとして課題に記録し、次にTRY-002を1枚提示します。公開・予約は行いません。', '- 修正する: 担当が文章の修正を準備して再提示します。',
  '', '## 根拠と対象の版', '出典: https://github.com/acme/blog/blob/main/content/articles/AKARI-004.md',
].join('\n');
const blogCard = (details, extra = {}) => ({
  id: 'de085770', issueId: 'is1', kind: 'request_confirmation', status: 'pending', title: 'TRY-003（AKARI-004）通信先の許可一覧: 日本語の文章全文を確認', createdAt: '2026-12-09T22:44:58Z',
  payload: { prompt: 'カード内の「本文」に載せた日本語の文章は、この内容でよいですか。回答後にこの版の内容確認を記録します。', detailsMarkdown: details, acceptLabel: 'この文章でよい — この版を確認済みと記録し、次の記事を提示する（推奨）', rejectLabel: '修正する — 担当が修正を準備し、改めて提示する', ...extra },
});

test('1. AK7U0woh: 開いて見られる URL が無い（GitHub の blob だけ）・次の記事を同じカードで続ける → no-open-url と multi-article', () => {
  const v = viewOf(iItem(blogCard(blogDetails([]))));
  assert.equal(v.form, 'confirm');
  const r = judgeCard(v);
  assert.ok(codes(r).includes('no-open-url'), JSON.stringify(r.fails));
  assert.ok(codes(r).includes('multi-article'), JSON.stringify(r.fails));
  assert.equal(KIND_OF['no-open-url'], 'missing');
  assert.match(FAIL_FIX['no-open-url'], /開いて見られる URL/);
});

test('1. 直した形: 1 行目に開いて見られる URL・1 記事 1 枚・全文を貼らない → m・n に当たらない', () => {
  const fixed = blogCard(['記事（確認待ち）: https://blog.example.com/preview/AKARI-004', '', '## 要点', 'EmDashの通信先の許可一覧を8例で検証した記事です。*.example.com は example.com 自体も許す、という内容です。', '', '## 選択後の動き', '- この記事でよい: 確認済みと記録します。公開・予約は行いません。', '- 直してほしい: 担当が直して、同じ記事で出し直します。'].join('\n'),
    { acceptLabel: 'この記事でよい', rejectLabel: '直してほしい' });
  const r = judge(iItem(fixed));
  assert.deepEqual(codes(r).filter(c => ['no-open-url', 'multi-article'].includes(c)), [], JSON.stringify(r.fails));
});

test('1. GitHub の blob の URL が先頭にあっても、開いて見られる URL に数えない', () => {
  const r = judge(iItem(blogCard(['記事: https://github.com/acme/blog/blob/main/content/articles/AKARI-004.md', '## 要点', '記事の要点です。'].join('\n'), { acceptLabel: 'この記事でよい', rejectLabel: '直してほしい' })));
  assert.ok(codes(r).includes('no-open-url'));
});

test('記事の確認でないカード（送る文の承認・記事の語の無い問い）には m・n を当てない', () => {
  const q = { id: 'q1', issueId: 'is1', kind: 'ask_user_questions', status: 'pending', title: '在庫の確認', createdAt: '2026-12-09T00:00:00Z', payload: { questions: [{ id: 'q', prompt: '在庫を補充しますか。', selectionMode: 'single', options: [{ id: 'y', label: '補充する', description: '10 個注文します' }, { id: 'n', label: '補充しない', description: '今のまま' }] }] } };
  const r = judge(iItem(q));
  assert.deepEqual(codes(r).filter(c => ['no-open-url', 'multi-article'].includes(c)), []);
});

// ---- 2. AGARPMzW・AAu2NxAA: 相手への返信を頼むカード（decision e3350bcf・interaction cee0a645 の形） ----
const replyDecision = {
  id: 'e3350bcf', title: 'X さんへ返信を送ってください（アプリから）', createdAt: '2026-12-09T09:20:58Z', expiresAt: '2026-12-16T09:20:59Z', originIssueId: 'is1',
  body: [
    '前の答え: 12/9に「管理画面とは別でイントラでだけ動かせるようなものならよいですか？」へ「ok」と回答済みです。',
    'X さんへの残った確認の返信を、Slackから送ってください。', '送ると、利用時に台帳を更新する運用が相手に伝わります。', '',
    '宛先: X さん（Slack #ai-development、チャンネル参加者に見える返信）', '件名: デモアカウント利用時の貸出台帳更新', '本文:', 'はい、私がデモアカウントを使うときも貸出台帳を更新します。', '',
    '操作: Slackの #ai-development を開き、12/9 16:54の X さんの確認に、上の本文を貼り付けて送信してください。', '場所: https://example.slack.com/archives/C099ADXTADT/p1796802466776949', '送信後は「やった」を選んでください。', '',
    '根拠:', '12/9 16:54:56 X さん「あなたのほうでもデモアカウント使うときはそこを更新してくれるということでよいですか。」',
  ].join('\n'),
  options: [{ id: 'done', label: 'やった', style: 'primary' }, { id: 'later', label: 'あとで', style: 'default' }, { id: 'drop', label: 'やらない', style: 'destructive' }],
  inputs: [{ id: 'replyBody', label: '貼り付け用の本文', required: false }],
};
const replyInteraction = {
  id: 'cee0a645', issueId: 'is1', kind: 'ask_user_questions', status: 'pending', title: 'X さんへ返信を送ってください（アプリから）', createdAt: '2026-12-09T06:08:44Z',
  payload: { questions: [{ id: 'reply', selectionMode: 'single', prompt: [
    'X さんへ、今回の商標連絡には追加返信が不要と伝えてください。', 'Slackの元投稿に下記を返信すると、X さんの確認待ちを解消できます。', '',
    '宛先: X さん（Slack #home_chat_for_work・非公開の返信）', '場所: https://example.slack.com/archives/G0727U673/p1796795228736979', '操作: 元投稿の「スレッドで返信」を開き、下記を貼り付けて送信してください。', '本文:',
    '確認ありがとうございます。今回の先方の連絡には追加の依頼や回答期限は書かれていないので、先方への返信は不要と考えています。',
  ].join('\n'), options: [{ id: 'done', label: 'やった', description: '送信したことを記録して完了します。' }, { id: 'later', label: 'あとで', description: '1週間後に再通知します。' }, { id: 'drop', label: 'やらない', description: 'X さんへの返信を見送り、この課題を閉じます。' }] }] },
};

test('2. AGARPMzW: 送ってよいかを聞くのに選択肢が「やった」・相手の元の問いが冒頭に無い → permission-vs-done と no-source-ask', () => {
  const r = judge(dItem(replyDecision));
  assert.ok(codes(r).includes('permission-vs-done'), JSON.stringify(r.fails));
  assert.ok(codes(r).includes('no-source-ask'), JSON.stringify(r.fails));
  assert.equal(KIND_OF['permission-vs-done'], 'options');
  assert.match(FAIL_FIX['permission-vs-done'], /この文で送る/);
});

test('2. AAu2NxAA: 相手の元の問いの文が無い（場所の URL だけ）・選択肢が「やった」 → no-source-ask と permission-vs-done', () => {
  const r = judge(iItem(replyInteraction));
  assert.ok(codes(r).includes('no-source-ask'), JSON.stringify(r.fails));
  assert.ok(codes(r).includes('permission-vs-done'), JSON.stringify(r.fails));
});

test('2. 直した形: 相手の問いの文と時刻・URL から始まり、選択肢が この文で送る／直す／送らない → o・p に当たらない', () => {
  const fixed = {
    ...replyDecision, id: '8cc46b81', title: 'X さんの「デモ利用時も台帳を更新するか」への返信: この文で送ってよいですか（アプリから）',
    body: [
      'X さんの問い（12/9 16:54・https://example.slack.com/archives/C099ADXTADT/p1796802466776949）:', '「あなたのほうでもデモアカウント使うときはそこを更新してくれるということでよいですか。」', '',
      '答える事: 自分がデモアカウントを使う時も台帳を更新するか。', '送る文:', 'はい、私がデモアカウントを使うときも貸出台帳を更新します。', '',
      'あなたが送る理由: 担当は Slack であなたの名義で送れません。',
    ].join('\n'),
    options: [{ id: 'send', label: 'この文で送る（あなたが送る・送ったら押す）', style: 'primary' }, { id: 'edit', label: '直す', style: 'default' }, { id: 'drop', label: '送らない', style: 'destructive' }],
  };
  const r = judge(dItem(fixed));
  assert.deepEqual(codes(r).filter(c => ['no-source-ask', 'permission-vs-done'].includes(c)), [], JSON.stringify(r.fails));
});

test('2. 送ってよいかを聞かない「済みましたか」の問いの「やった」には p を当てない', () => {
  const q = { id: 'q1', issueId: 'is1', kind: 'ask_user_questions', status: 'pending', title: '書類の提出', createdAt: '2026-12-09T00:00:00Z', payload: { questions: [{ id: 'q', prompt: '書類の提出は済みましたか。', selectionMode: 'single', options: [{ id: 'done', label: 'やった', description: '終わりにします' }, { id: 'drop', label: 'やらない', description: '閉じます' }] }] } };
  assert.ok(!codes(judge(iItem(q))).includes('permission-vs-done'));
});

// ---- 3. AFfgJWwT・AB_mLTSJ: お届け予定は今日の午前なのに、あとで = 1 週間後（interaction 99aff871 の形） ----
const delivery = (later, createdAt = '2026-12-09T11:21:59Z') => ({
  id: '99aff871', issueId: 'is1', kind: 'ask_user_questions', status: 'pending', title: 'BOX14個・980円の受け取りと支払い確認', createdAt,
  payload: { questions: [{ id: 'q', prompt: '受け取り・980円の支払いは済みましたか。', selectionMode: 'single', options: [
    { id: 'done', label: 'やった', description: '受け取り・支払い済みとして追跡を終了します。' }, { id: 'later', label: 'あとで', description: later }, { id: 'drop', label: 'やらない', description: '事務側の追跡を終了します。' }] }] },
});
const deliveryBrief = brief('T-25017 宅急便コンパクトBOX の受け取り\nお届け予定は12月10日午前中です。着払いで980円を払います。');

test('3. AFfgJWwT: お届け予定（12 月 10 日）より後の あとで（1 週間後） → later-after-deadline', () => {
  const r = judge(iItem(delivery('未完了として1週間後に再通知します。配達予定は変更しません。'), { brief: deliveryBrief }));
  assert.ok(codes(r).includes('later-after-deadline'), JSON.stringify(r.fails));
  assert.equal(KIND_OF['later-after-deadline'], 'options');
});

test('3. 直した形: あとで = お届けの日の 18:00 → 当たらない。発送期限 12/12 に 12 月 11 日 18:00 も当たらない', () => {
  assert.ok(!codes(judge(iItem(delivery('今日18:00にもう一度聞く — 12月10日18:00（日本時間）に再確認します', '2026-12-10T00:30:00Z'), { brief: deliveryBrief }))).includes('later-after-deadline'));
  const ipad = brief('iPad mini の発送\n発送期限は12月12日です。');
  assert.ok(codes(judge(iItem(delivery('1週間後に再通知します。'), { brief: ipad }))).includes('later-after-deadline'));
  assert.ok(!codes(judge(iItem(delivery('12月11日18:00（日本時間）に再通知します。'), { brief: ipad }))).includes('later-after-deadline'));
});

test('3. 時刻の読み: N 週間後・N 日後は作った時刻から、今日 18:00 は作った日の日本時間、期限は日付だけなら 23:59', () => {
  const at = Date.parse('2026-12-09T11:21:59Z');
  assert.equal(laterAt('1週間後に再通知', at), at + 7 * 86400000);
  assert.equal(laterAt('3 日後にもう一度', at), at + 3 * 86400000);
  assert.equal(laterAt('今日18:00にもう一度聞く', at), Date.parse('2026-12-09T09:00:00Z'));
  assert.equal(laterAt('12月11日18:00 に再通知', at), Date.parse('2026-12-11T09:00:00Z'));
  assert.equal(laterAt('あとで聞く', at), null);
  assert.deepEqual(deadlinesIn('お届け予定は12月10日午前中', at), [Date.parse('2026-12-10T14:59:00Z')]);
  assert.deepEqual(deadlinesIn('期限: 2026-12-09 23:59', at), [Date.parse('2026-12-09T14:59:00Z')]);
  assert.deepEqual(deadlinesIn('締切 12月20日 17:00', at), [Date.parse('2026-12-20T08:00:00Z')]);
  assert.deepEqual(deadlinesIn('期限は 11月1日（作った時刻より前）', at), []);
});

// ---- 4. AFjR_g4L: 期限の見張りの問い（interaction e952475a の形）。題と問いが「…」で切れ、元の依頼の中身が無い ----
const watchQ = {
  id: 'e952475a', issueId: 'w1', kind: 'ask_user_questions', status: 'pending', title: '期限を過ぎた: 要対応: [Action Required]…', createdAt: '2026-12-09T15:07:08Z',
  payload: { questions: [{ id: 'deadline', selectionMode: 'single', required: true,
    prompt: '期限 2026-12-09 23:59 を過ぎました。担当の今の状態: 止まっている（blocked）・最後のコメント「[T-24399](/T/issues/T-24399)を保留に戻したことを確認しました…」\nT-24399「要対応: [Action Required]…」をどうしますか',
    helpText: '推奨: 自分でやる（担当が止まっていて、人の操作が要る見込みがある）\n元の課題: [T-24399](https://work.example.com/T/issues/T-24399)（要対応: [Action Required] Review and update your Google Cloud Essential Contacts by）',
    options: [{ id: 'wait', label: '担当に任せて待つ', description: '担当に任せる。見張りはこの課題の期限切れの知らせをもう出さない' }, { id: 'self', label: '自分でやる（推奨）', description: '見張りの起こし直しと知らせを止める。元の課題はあなたが進める' }, { id: 'extend', label: '期限を延ばす（新しい期限を YYYY-MM-DD HH:MM で書く）', freeText: true, description: '元の課題の期限を書き換え、見張りを数え直す' }] }] },
};
const SUBJ = { id: 'subj-1', identifier: 'T-24399', status: 'blocked', assigneeAgentId: 'office' };
const watchItem = () => iItem(watchQ, { issueId: 'w1', deadlineWatch: true, subj: { id: SUBJ.id, identifier: SUBJ.identifier, status: 'blocked' } });

test('4. AFjR_g4L: 題と問いの文が「…」で切れている → truncated-ask（問いの文が通じない）', () => {
  const r = judge(watchItem());
  assert.ok(codes(r).includes('truncated-ask'), JSON.stringify(r.fails));
  assert.equal(KIND_OF['truncated-ask'], 'wording');
  assert.ok(FAIL_NAME['truncated-ask']);
});

const stageOf = async ({ sent = true } = {}) => {
  const calls = [];
  const index = { byId: new Map([[SUBJ.id, SUBJ], ['w1', { id: 'w1', identifier: 'T-25110', status: 'todo', assigneeAgentId: null }]]), byIdent: new Map([[SUBJ.identifier, SUBJ]]) };
  const it = watchItem();
  const out = await judgeStage({
    items: [it], judge: {}, now: Date.parse('2026-12-09T15:10:00Z'), keyOf: x => `k:${x.id}`, baseOf: () => 'v1', isSent: () => false, okKinds: () => true, index, indexComplete: true, approvalIssueOf: () => null,
    io: { returnTo: async x => { calls.push(x); return sent; }, warn() {} },
  });
  return { out, calls, it };
};

test('4. 期限の見張りの問いが確かめに当たったら、印つきで出さず、元の課題の担当に差し戻す', async () => {
  const { out, calls } = await stageOf();
  assert.equal(out.show.length, 0, '受信箱に出さない');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].root.issueId, SUBJ.id, '戻す先は見張りの課題ではなく元の課題');
  assert.equal(calls[0].wake, true);
  assert.match(calls[0].body, /期限の見張り/);
  assert.match(calls[0].body, /判断カード/);
});

test('4. 元の課題に差し戻しを送れなかった回は、今までどおり印つきで出す（隠したまま期限を過ぎさせない）', async () => {
  const { out, calls } = await stageOf({ sent: false });
  assert.equal(calls.length, 1);
  assert.equal(out.show.length, 1);
  assert.ok(out.show[0].mark);
});

// 差し戻しの後の回: 元の課題の担当が動かない（判断カードが出ない）まま期限の見張りの問いを隠し続けない（12-10 のレビュー P1）
const T0 = Date.parse('2026-12-09T15:10:00Z');
const runStage = async ({ items, judge = {}, now, sent = true }) => {
  const calls = [];
  const index = { byId: new Map([[SUBJ.id, SUBJ], ['w1', { id: 'w1', identifier: 'T-25110', status: 'todo', assigneeAgentId: null }]]), byIdent: new Map([[SUBJ.identifier, SUBJ]]) };
  const out = await judgeStage({
    items, judge, now, keyOf: x => `k:${x.id}`, baseOf: () => 'v1', isSent: () => false, okKinds: () => true, index, indexComplete: true, approvalIssueOf: () => null,
    io: { returnTo: async x => { calls.push(x); return sent; }, warn() {} },
  });
  return { out, calls };
};

test('4. 差し戻しを送った後、RETURN_GAP_MS たっても元の課題に新しい問いが出ない時は、見張りの問いを印つきで出す（期限切れの知らせを隠したままにしない）', async () => {
  const first = await runStage({ items: [watchItem()], now: T0 });
  assert.equal(first.out.show.length, 0);
  const soon = await runStage({ items: [watchItem()], judge: first.out.judge, now: T0 + 10 * 60 * 1000 });
  assert.equal(soon.out.show.length, 0, '待つ間（30 分）は出さない');
  assert.equal(soon.calls.length, 0);
  const later = await runStage({ items: [watchItem()], judge: soon.out.judge, now: T0 + 31 * 60 * 1000 });
  assert.equal(later.calls.length, 0, '同じ中身に差し戻しを送り直さない');
  assert.equal(later.out.show.length, 1, '担当が判断カードを出さないまま 30 分たったら出す');
  assert.ok(later.out.show[0].mark);
  assert.equal(later.out.stuck.length, 0);
  const day = await runStage({ items: [watchItem()], judge: later.out.judge, now: T0 + 25 * 60 * 60 * 1000 });
  assert.equal(day.out.show.length, 0, '上限後は期限の見張りも不合格の問いを出さない');
  assert.equal(day.out.stuck[0].why, 'limit');
});

test('4. 差し戻しの後に元の課題の担当が新しい問いを出したら、見張りの問いは置き換え済みで出さない', async () => {
  const first = await runStage({ items: [watchItem()], now: T0 });
  const fresh = { id: 'n1', issueId: SUBJ.id, kind: 'ask_user_questions', status: 'pending', title: '在庫の補充', createdAt: new Date(T0 + 20 * 60 * 1000).toISOString(),
    payload: { questions: [{ id: 'q', prompt: '在庫を補充しますか。', selectionMode: 'single', options: [{ id: 'y', label: '補充する', description: '10 個注文します' }, { id: 'n', label: '補充しない', description: '今のまま' }] }] } };
  const freshItem = iItem(fresh, { issueId: SUBJ.id, card: { ...interactionToCard(fresh), createdAt: fresh.createdAt },
    brief: brief('T-24399 Google Cloud の連絡先の見直し\n期限は 12 月 9 日 23:59 で過ぎた。担当は管理画面の連絡先を読み、請求と安全の連絡先が古い人のままなのを確かめた。補充の発注は 10 個で 9,800 円。') });
  const later = await runStage({ items: [watchItem(), freshItem], judge: first.out.judge, now: T0 + 31 * 60 * 1000 });
  assert.deepEqual(later.out.show.map(x => x.id), ['n1'], JSON.stringify(later.out.stats.codes));
  assert.equal(later.out.judge.cards[`k:${watchQ.id}`].stage, 'superseded');
});

// 差し戻しの後に担当が出した新しい物が、また確かめに当たる時（12-10 の 2 回目のレビュー P2）: 見張りの問いを置き換え済みにしない
const watchAfterBadNew = async newItem => {
  const first = await runStage({ items: [watchItem()], now: T0 });
  const out = {};
  let judgeState = first.out.judge;
  for (const [name, dt] of [['m31', 31 * 60 * 1000], ['h2', 2 * 60 * 60 * 1000], ['h10', 10 * 60 * 60 * 1000], ['h25', 25 * 60 * 60 * 1000]]) {
    const r = await runStage({ items: [watchItem(), newItem], judge: judgeState, now: T0 + dt });
    out[name] = r.out; judgeState = r.out.judge;
  }
  return out;
};
const assertWatchShown = (out, label) => {
  for (const [name, o] of Object.entries(out)) {
    if (name === 'h25') {
      assert.equal(o.show.some(x => x.id === watchQ.id), false);
      assert.equal(o.judge.cards[`k:${watchQ.id}`].why, 'limit');
      continue;
    }
    assert.ok(o.show.some(x => x.id === watchQ.id && x.mark), `${label} ${name}: show=${JSON.stringify(o.show.map(x => x.id))} stage=${o.judge.cards[`k:${watchQ.id}`]?.stage}`);
    assert.ok(!o.stuck.some(x => x.it.id === watchQ.id), `${label} ${name}: 見張りの問いを一覧に沈めない`);
  }
};

test('4. 差し戻しの後に担当が出した新しい問いも確かめに当たる（文が「…」で切れる）時は、見張りの問いを置き換え済みにせず上限までは印つきで出す', async () => {
  const bad = { id: 'n2', issueId: SUBJ.id, kind: 'ask_user_questions', status: 'pending', title: '要対応: [Action Required] Review and…', createdAt: new Date(T0 + 15 * 60 * 1000).toISOString(),
    payload: { questions: [{ id: 'q', prompt: 'Google Cloud の連絡先を…', selectionMode: 'single', options: [{ id: 'y', label: '直す', description: '直します' }, { id: 'n', label: '直さない', description: '今のまま' }] }] } };
  const badItem = iItem(bad, { issueId: SUBJ.id, card: { ...interactionToCard(bad), createdAt: bad.createdAt } });
  assert.ok(!judge(badItem).ok, '新しい問いは確かめに当たる形');
  assertWatchShown(await watchAfterBadNew(badItem), 'A');
});

test('4. 差し戻しの後に担当が持ち主の操作待ちの「止まったまま」を出した（s に当たる）時も、見張りの問いを上限までは印つきで出す', async () => {
  const latest = { a: { ...REP, issueId: SUBJ.id, createdAt: new Date(T0 + 20 * 60 * 1000).toISOString() } };
  const rep = reportItems({ latest, state: {}, nowMs: T0 + 21 * 60 * 1000 }).items[0];
  assert.deepEqual(codes(judgeCard(viewOf(rep))), ['notice-needs-action']);
  assertWatchShown(await watchAfterBadNew(rep), 'B');
});

test('4. 元の課題の自分の問い（issue）と同じ元にまとまっても、見張りの問いは送れていない間は印つきで出す', async () => {
  const own = iItem({ ...watchQ, id: 'o1', issueId: SUBJ.id }, { issueId: SUBJ.id });
  const { out, calls } = await runStage({ items: [own, watchItem()], now: T0, sent: false });
  assert.equal(calls.length, 1);
  assert.match(calls[0].body, /期限の見張り/, '差し戻しの本文に、見張りの問いの直し方も書く');
  assert.ok(out.show.some(x => x.id === watchQ.id && x.mark), JSON.stringify(out.show.map(x => x.id)));
});

// ---- 2. 持ち主の操作のカード（office.md の 4c・電話・本人の同意）の「やった」には p を当てない（12-10 のレビュー P2） ----
test('2. 命令の形（〜を許可する・〜を送ってください）の操作のカードの「やった」には p を当てない。返信を送ってくださいと許しを聞く問いには当てる', () => {
  const op = (title, prompt) => ({ id: `op-${title.length}`, issueId: 'is1', kind: 'ask_user_questions', status: 'pending', title, createdAt: '2026-12-09T00:00:00Z', payload: { questions: [{ id: 'q', prompt, selectionMode: 'single', options: [
    { id: 'done', label: 'やった', description: '済んだと記録します' }, { id: 'later', label: 'あとで（明日 9:00）', description: '明日 9:00 に聞き直します' }, { id: 'drop', label: 'やらない', description: '閉じます' }] }] } });
  for (const [t, p] of [
    ['Google 管理画面でアプリのアクセス許可: どうしますか', 'Google 管理画面（https://admin.google.com/）でアプリのアクセスを許可してください。'],
    ['見積書を山田さんにメールで送ってください（Gmail から）', 'Gmail から見積書を山田さんに送ってください。'],
  ]) assert.ok(!codes(judge(iItem(op(t, p)))).includes('permission-vs-done'), t);
  for (const [t, p] of [
    ['この文で送ってよいですか', '下の文を相手に送ってよいですか。'],
    ['アプリへのアクセスを許可しますか', 'アプリに読み取りを許可しますか。'],
  ]) assert.ok(codes(judge(iItem(op(t, p)))).includes('permission-vs-done'), t);
});

// ---- 5. AKHL-lbB: 押せないお知らせ（止まったまま・持ち主の画面からの投稿待ち） ----
const REP = { issueId: 'is9', commentId: 'c1', state: '止まったまま', createdAt: '2026-12-08T10:23:00Z', came: 'DEV の相手のコメント', did: '公開返信の文を用意した', result: '送れていない: 持ち主の画面からの投稿待ち', agentId: 'office' };

test('5. 元の課題が done・cancelled の「止まったまま」は受信箱から外す（「直った」は外さない）', () => {
  const now = Date.parse('2026-12-10T02:00:00Z');
  const latest = { a: { ...REP, issueStatus: 'done' }, b: { ...REP, issueId: 'is8', commentId: 'c2', issueStatus: 'blocked' }, c: { ...REP, issueId: 'is7', commentId: 'c3', state: '直った', issueStatus: 'done', createdAt: '2026-12-09T10:00:00Z' } };
  const r = reportItems({ latest, state: {}, nowMs: now });
  assert.deepEqual(r.items.map(i => i.reportKey).sort(), ['b', 'c']);
  assert.ok(r.latest.a, '覚えは消さない（課題が開き直されたら出る）');
});

test('5. 同じ課題に答えを待つ問いが出ている回は、鳴らす状態のお知らせを外す', () => {
  const now = Date.parse('2026-12-10T02:00:00Z');
  const { items } = reportItems({ latest: { a: REP }, state: {}, nowMs: now });
  const q = { kind: 'decision', id: 'cba454ad', issueId: 'is9' };
  assert.deepEqual(reportsBeside(items, [q]), []);
  assert.equal(reportsBeside(items, [{ kind: 'decision', id: 'x', issueId: 'other' }]).length, 1);
});

test('5. 持ち主の操作を待つ「止まったまま」で同じ課題に問いが無い物は、押せないお知らせで出さず担当に戻す（notice-needs-action）', () => {
  const now = Date.parse('2026-12-10T02:00:00Z');
  const { items } = reportItems({ latest: { a: REP }, state: {}, nowMs: now });
  const it = items[0];
  assert.equal(formOf(it), 'report');
  const r = judgeCard(viewOf(it));
  assert.deepEqual(codes(r), ['notice-needs-action']);
  assert.match(FAIL_FIX['notice-needs-action'], /判断カード/);
  // 持ち主を待たない報告（直った・担当が直している）は、今までどおりお知らせ（判定しない）
  const fixed = reportItems({ latest: { a: { ...REP, state: '直った', result: '直った: 担当が送った' } }, state: {}, nowMs: now }).items[0];
  assert.equal(formOf(fixed), null);
  const working = reportItems({ latest: { a: { ...REP, result: '担当が明日もう一度送る' } }, state: {}, nowMs: now }).items[0];
  assert.equal(formOf(working), null);
});

// ---- アプリ: 推奨の印を 2 回付けない（AFjR_g4L の「（推奨）自分でやる（推奨）」） ----
test('アプリ: 名前の終わりに「（推奨）」がある推奨の選択肢に、先頭の「（推奨）」を重ねない', () => {
  assert.equal(optionLabel({ id: 'self', label: '自分でやる（推奨）' }, true), '（推奨）自分でやる');
  assert.equal(optionLabel({ id: 'self', label: '自分でやる' }, true), '（推奨）自分でやる');
  assert.equal(optionLabel({ id: 'wait', label: '担当に任せて待つ' }, false), '担当に任せて待つ');
});

// ---- 過去のカードへの当て直し（docs/review/2026-12-10-cards-judgeable-replay.md）で誤って当たった形 ----
const plainQ = (title, prompt, options = [{ id: 'y', label: '承認する', description: '進めます' }, { id: 'n', label: '承認しない', description: '止めます' }]) =>
  ({ id: `rp-${title.length}`, issueId: 'is1', kind: 'ask_user_questions', status: 'pending', title, createdAt: '2026-12-08T00:00:00Z', payload: { questions: [{ id: 'q', prompt, selectionMode: 'single', options }] } });

test('当て直し: ブログの候補の採否・ブログの設定の判断は、記事の確認ではない（m・n を当てない）', () => {
  for (const [t, p] of [
    ['既存下書きと重なるブログ候補3件の採否', '書かないと判断した候補です。採用（書く）・不採用・あとでを選んでください。'],
    ['重複するブログ候補1256・1259の採否', '書かないと判断した候補です。採用（書く）・不採用・あとでを選んでください。'],
    ['技術ブログの英語版公開：設定を変えずに対応を終えますか', 'Tech Blogの英語版公開を止める設定変更は行わず、この通知への対応を終えてよいですか。\n承認すると設定を変えずに課題を閉じます。'],
  ]) { const c = codes(judge(iItem(plainQ(t, p)))); assert.deepEqual(c.filter(x => ['no-open-url', 'multi-article'].includes(x)), [], t); }
  // 記事の本文の確認は今までどおり当たる
  assert.ok(codes(judge(iItem(plainQ('TRY-002: スキル検査の点数の内容確認', 'AKARI-003の日本語本文を、この内容で確認済みにしてよいですか。')))).includes('no-open-url'));
});

test('当て直し: 返信の語が説明の中にあるだけの問い（届いた案内・返信の準備の進め方）には o を当てない。返信を送らせる問いには当てる', () => {
  for (const [t, p] of [
    ['営業人材紹介２件の確認', '12月1日、X さんから営業人材紹介の提案が2件届きました。詳細希望への返信か30分の面談を案内しています。\nこの内容を確認してください。'],
    ['注文書への返信準備をどちらで進めますか', '送信履歴を確かめ、未返信だった場合、X 様の注文書への返信準備をどちらで進めますか？'],
  ]) assert.ok(!codes(judge(iItem(plainQ(t, p)))).includes('no-source-ask'), t);
  assert.ok(codes(judge(iItem(plainQ('skill化の進め方：Slackで返信してください', '仮の入力で出力以降を先に作る方針への返信を、Slack から送ってください。\n本文: 先に出力を作る進め方でお願いします。')))).includes('no-source-ask'));
});

// codex の最終確認（12-10・P2 の 2）: 差し戻しの送り直しで置き換えの基準の時刻を進めない。見張りの問いを最初に届けた時刻（watchAt）の後に出た新しい問いが、
// 送り直しの後に AI の確かめを通ったら、見張りの問いを置き換え済みにする
test('4. 見張りを差し戻した後に出た新しい問いが、別の差し戻しの送り直しを挟んで AI の確かめを通ったら、見張りの問いは置き換え済みになる', async () => {
  const fresh = { id: 'n1', issueId: SUBJ.id, kind: 'ask_user_questions', status: 'pending', title: '在庫の補充', createdAt: new Date(T0 + 20 * 60 * 1000).toISOString(),
    payload: { questions: [{ id: 'q', prompt: '在庫を補充しますか。', selectionMode: 'single', options: [{ id: 'y', label: '補充する', description: '10 個注文します' }, { id: 'n', label: '補充しない', description: '今のまま' }] }] } };
  const freshItem = iItem(fresh, { issueId: SUBJ.id, card: { ...interactionToCard(fresh), createdAt: fresh.createdAt },
    brief: brief('T-24399 Google Cloud の連絡先の見直し\n期限は 12 月 9 日 23:59 で過ぎた。担当は管理画面の連絡先を読み、請求と安全の連絡先が古い人のままなのを確かめた。補充の発注は 10 個で 9,800 円。') });
  const bad = { id: 'n2', issueId: SUBJ.id, kind: 'ask_user_questions', status: 'pending', title: '要対応: [Action Required] Review and…', createdAt: new Date(T0 + 25 * 60 * 1000).toISOString(),
    payload: { questions: [{ id: 'q', prompt: 'Google Cloud の連絡先を…', selectionMode: 'single', options: [{ id: 'y', label: '直す', description: '直します' }, { id: 'n', label: '直さない', description: '今のまま' }] }] } };
  const badItem = iItem(bad, { issueId: SUBJ.id, card: { ...interactionToCard(bad), createdAt: bad.createdAt } });
  assert.ok(judge(freshItem).ok, '新しい問いは機械の確かめを通る形');
  assert.ok(!judge(badItem).ok, '別の問いは機械の確かめに当たる形');
  let settled = false;
  const ai = { failOf: () => null, settled: it => it.id !== 'n1' || settled };
  const run = async (items, judgeState, now) => {
    const calls = [];
    const index = { byId: new Map([[SUBJ.id, SUBJ], ['w1', { id: 'w1', identifier: 'T-25110', status: 'todo', assigneeAgentId: null }]]), byIdent: new Map([[SUBJ.identifier, SUBJ]]) };
    const out = await judgeStage({ items, judge: judgeState, now, keyOf: x => `k:${x.id}`, baseOf: () => 'v1', isSent: () => false, okKinds: () => true, index, indexComplete: true, approvalIssueOf: () => null, ai,
      io: { returnTo: async x => { calls.push(x); return true; }, warn() {} } });
    return { out, calls };
  };
  const t0 = await run([watchItem()], {}, T0);
  assert.equal(t0.calls.length, 1, '0 分: 見張りを差し戻す');
  const t31 = await run([watchItem(), freshItem, badItem], t0.out.judge, T0 + 31 * 60 * 1000);
  assert.equal(t31.calls.length, 1, '31 分: 別の当たった問いが加わり、差し戻しを送り直す');
  settled = true;
  const t32 = await run([watchItem(), freshItem, badItem], t31.out.judge, T0 + 32 * 60 * 1000);
  assert.ok(!t32.out.show.some(x => x.id === watchQ.id), `32 分: 見張りの問いは出さない show=${JSON.stringify(t32.out.show.map(x => x.id))}`);
  assert.equal(t32.out.judge.cards[`k:${watchQ.id}`].stage, 'superseded');
});

// codex の最終確認（12-10・P2 の 3）: 承認の項目には issueId が無い（承認の中身に課題の id か番号が書かれているかで結ぶ）。項目ごとの可否は issueIds を持つ
test('5. 同じ課題に承認待ち（中身に課題の番号）・項目ごとの可否（issueIds）が出ている回も、鳴らす状態のお知らせを外す', () => {
  const now = Date.parse('2026-12-10T02:00:00Z');
  const { items } = reportItems({ latest: { a: REP }, state: {}, nowMs: now });
  const issue = { id: 'is9', identifier: 'T-9001' };
  const issueOf = id => (id === issue.id ? issue : null);
  // 承認の項目は relay の collect が作る形（kind・id・approval・card）
  const ap = a => ({ kind: 'approval', id: a.id, approval: a, card: { title: a.payload.title } });
  const byIdent = ap({ id: 'ap1', status: 'pending', type: 'send', requestedByAgentId: 'office', payload: { title: '送信の承認（DEV）', body: 'T-9001 の公開返信を送ります' } });
  assert.deepEqual(reportsBeside(items, [byIdent], { issueOf }), [], '番号で結ぶ承認');
  const byId = ap({ id: 'ap2', status: 'pending', type: 'send', payload: { title: '送信の承認', issueId: 'is9' } });
  assert.deepEqual(reportsBeside(items, [byId]), [], 'id で結ぶ承認（課題が読めなくても id で見る）');
  const other = ap({ id: 'ap3', status: 'pending', type: 'send', payload: { title: '送信の承認', body: 'T-90011 の返信' } });
  assert.equal(reportsBeside(items, [other], { issueOf }).length, 1, '別の課題の承認では外さない');
  const verdicts = { kind: 'verdicts', id: 'g1', issueIds: ['is7', 'is9'] };
  assert.deepEqual(reportsBeside(items, [verdicts], { issueOf }), [], '複数の課題に結ぶ項目ごとの可否');
});

test('項目 m〜s の名前と直し方がそろっている', () => {
  for (const k of ['m', 'n', 'o', 'p', 'q', 'r', 's']) {
    const code = CODES[k];
    assert.ok(code, k); assert.ok(FAIL_NAME[code], code); assert.ok(FAIL_FIX[code], code); assert.ok(KIND_OF[code], code);
  }
});
