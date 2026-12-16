// 判断の書き方（packages/aioffice/templates/case-format.{ja,en}.md）と、launcher がそれを全部の AI の担当に揃える処理（launcher/lib/case-format.mjs）の試験
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DICT } from '../plugins/office/src/i18n.mjs';
import { caseText, syncCaseFormat, CASE_MARK } from '../packages/aioffice/launcher/lib/case-format.mjs';
import { WORDS, ANY_CASE } from './company-words.mjs';

// 本文が使う 7 つの見出し（サブタスクの案 case_h_split は本文に無い・範囲の文書 やる事 6）
const HEADS = ['case_h_summary', 'case_h_ask', 'case_h_rec', 'case_h_why', 'case_h_evidence', 'case_h_did', 'case_h_notdid'];

for (const lang of ['ja', 'en']) {
  test(`${lang}: 見出しの語が画面（i18n の case_h_*）と同じで、目印で始まり終わる`, () => {
    const t = caseText(lang);
    assert.ok(t.startsWith(CASE_MARK.begin) && t.endsWith(CASE_MARK.end));
    for (const k of HEADS) assert.ok(t.includes(`\`## ${DICT[lang][k]}\``), `${k} = ${DICT[lang][k]}`);
    assert.ok(t.includes(DICT[lang].case_go_comment), '「推奨で進める」のコメントの文が画面と同じ');
  });
  test(`${lang}: 本文に特定の会社の語が無い`, () => {
    const t = caseText(lang);
    for (const w of WORDS) assert.ok(ANY_CASE.has(w) ? !t.toLowerCase().includes(w.toLowerCase()) : !t.includes(w), w);
  });
}
// 仕様 2026-12-04「問いを出す前の判定」5 節: 判断の形に見出し「選択肢」と、出す前の 4 問を入れる（画面・カードが読む語と同じにする）
test('見出し「選択肢」と出す前の 4 問が本文（英日）にあり、押した時の一言の形が画面と同じ', () => {
  const ja = caseText('ja'), en = caseText('en');
  assert.ok(ja.includes(`\`## ${DICT.ja.case_h_options}\``) && en.includes(`\`## ${DICT.en.case_h_options}\``));
  for (const w of ['出す前に 4 つを自分で確かめる', 'このコメントだけを受け取ったとして', '判断に要る事実', '挙げた答えが全部「選択肢」にあるか', '自分が調べれば分かる事を聞いていないか', '「バグですか」「直しますか」だけの問いは出さない']) assert.ok(ja.includes(w), w);
  for (const w of ['Check four things yourself', 'received only this comment', 'every fact needed to decide', 'also under "Options"', 'something you could find out yourself', '"Is this a bug?" or "Shall I fix it?"']) assert.ok(en.includes(w), w);
  assert.ok(ja.includes(DICT.ja.case_pick_comment.replace('{label}', '<選択肢の名前>')));
  assert.ok(en.includes(DICT.en.case_pick_comment.replace('{label}', '<option name>')));
});

// 範囲 docs/review/2026-12-04-writer-format-scope.md 保証 A1〜A6: カードの書き方の型（要約 2 行・送る物の見出しの行・根拠と経緯・内部の事情・問いの 1 文・選択肢・3 種類の失敗）
test('カードの書き方の型が本文（英日）にあり、要約を 2〜4 行と書く古い決まりが残っていない', () => {
  const ja = caseText('ja'), en = caseText('en');
  for (const w of ['## カードの書き方の型', '要約は 2 行まで', '「宛先:」「件名:」「本文:」', '`to`・`subject`・`replyBody`', '「根拠:」', '「経緯:」', '内部の事情は書かない', '問いの文は 1 文で、何を答えればよいかが分かる形', '「ある／ない／不明」で聞くなら、選択肢も 3 つともにする', '推奨 1 つだけのカードにしない', '3 つの失敗に当たらないかを名指しで確かめる', '選択肢が問いに合っていない・足りない', '問いの文だけでは意味が分からない', '多すぎる（要約が 2 行を超える', '1 文に 1 つの事']) assert.ok(ja.includes(w), w);
  for (const w of ['## The shape of a card', 'at most 2 lines', '"To:", "Subject:" and "Body:"', '`to`, `subject` and `replyBody`', '"Evidence:"', '"History:"', 'Leave out internal matters', 'one sentence that says what to answer', 'offer all three', 'only choice is the recommendation', 'check by name for the three failures', 'do not fit the question', 'cannot be understood from its own sentence', 'Too much (the summary is longer than 2 lines', 'One point per sentence']) assert.ok(en.includes(w), w);
  assert.ok(!/2〜4 行/.test(ja) && !/2–4 lines/.test(en), '要約を 2〜4 行で書く古い決まりは消した');
  assert.ok(!ja.includes('ほかの手を summary に並べる') && !en.includes('lists the others in summary'), 'ほかの手を summary に並べない');
  assert.ok(ja.indexOf('## カードの書き方の型') < ja.indexOf(CASE_MARK.end) && en.indexOf('## The shape of a card') < en.indexOf(CASE_MARK.end), '型は目印の中（配りで入る）');
});

// 外への送信・お金・手続きは証拠を書くまで done にしない・送れない相手への返信は持ち主が送る操作の形（やった／あとで／やらない）で出す。相手の名前は書かない
test('送った証拠と blocked・「承認を出した」と「送った」を分ける・送れない相手への返信の文が本文（英日）にあり、相手の名前が無い', () => {
  const ja = caseText('ja'), en = caseText('en');
  for (const w of ['あなたの資格で送れない相手', '持ち主が自分で送る操作としてこの形で出す', '送信の承認にしない', 'やった証拠（送った物の id・送信済みの画面・受付番号）を課題に書くまで done にしない', 'blocked のままにして「送れていない」と知らせる', '「承認を出した」と「送った」を分けて書く']) assert.ok(ja.includes(w), w);
  for (const w of ['cannot send to with your own credentials', 'something the owner sends themselves', 'do not make it a send approval', 'do not mark the task done until you have written proof on the task', 'keep the task blocked and report "not sent"', 'keep "approval requested" and "sent" apart']) assert.ok(en.includes(w), w);
  for (const w of ['メルカリ', 'mercari', 'Zenn', 'Qiita', 'note.com', 'Facebook']) assert.ok(!ja.toLowerCase().includes(w.toLowerCase()) && !en.toLowerCase().includes(w.toLowerCase()), `相手の名前を書かない: ${w}`);
  assert.ok(ja.indexOf('送信の承認にしない') < ja.indexOf(CASE_MARK.end) && en.indexOf('do not make it a send approval') < en.indexOf(CASE_MARK.end), '目印の中（配りで入る）');
});

test('ja: 本文に名詞の「件」が無い', () => {
  assert.ok(!caseText('ja').replace(/件名|件数|条件|要件/g, '').includes('件'));
});

// 本体の口のまね: 会社 → 担当 → 指示書。書いた回数を数える
const fakePc = (agents, files) => {
  const writes = [];
  return {
    writes, files,
    companies: async () => [{ id: 'c1' }],
    agents: async () => agents,
    instructionsFile: async id => { if (files[id] === undefined) throw Object.assign(new Error('nf'), { status: 404 }); if (files[id] === 'ERR') throw Object.assign(new Error('boom'), { status: 500 }); return { content: files[id] }; },
    putInstructionsFile: async (id, content) => { writes.push(id); files[id] = content; },
  };
};
const count = (t, m) => t.split(m).length - 1;

test('揃える: 目印の無い指示書には 1 回だけ入り、2 回目は書かない', async () => {
  const pc = fakePc([{ id: 'a', adapterType: 'codex_local' }], { a: '# Desk\n本文\n' });
  const r1 = await syncCaseFormat(pc, { lang: 'ja' });
  assert.equal(r1.insert, 1); assert.equal(count(pc.files.a, CASE_MARK.begin), 1); assert.ok(pc.files.a.startsWith('# Desk\n本文'));
  const r2 = await syncCaseFormat(pc, { lang: 'ja' });
  assert.equal(r2.same, 1); assert.equal(pc.writes.length, 1); assert.equal(count(pc.files.a, CASE_MARK.begin), 1);
});

test('揃える: 古い本文は差し替わり、目印の外は変わらない', async () => {
  const pc = fakePc([{ id: 'a', adapterType: 'claude_local' }], { a: `前\n\n${CASE_MARK.begin}\n古い\n${CASE_MARK.end}\n\n後\n` });
  const r = await syncCaseFormat(pc, { lang: 'en' });
  assert.equal(r.replace, 1); assert.ok(!pc.files.a.includes('古い')); assert.ok(pc.files.a.startsWith('前\n\n') && pc.files.a.endsWith('\n\n後\n'));
  assert.ok(pc.files.a.includes(caseText('en')));
});

test('揃える: process の担当・やめた担当・指示書の無い担当・目印の壊れた指示書には書かない。読めない担当はほかを止めない', async () => {
  const agents = [{ id: 'p', adapterType: 'process' }, { id: 't', adapterType: 'codex_local', status: 'terminated' }, { id: 'n', adapterType: 'codex_local' }, { id: 'b', adapterType: 'codex_local' }, { id: 'e', adapterType: 'codex_local' }, { id: 'ok', adapterType: 'codex_local' }];
  const pc = fakePc(agents, { p: 'x', t: 'x', b: `${CASE_MARK.begin}\nだけ\n`, e: 'ERR', ok: 'y' });
  const r = await syncCaseFormat(pc, { lang: 'ja' });
  assert.deepEqual(pc.writes, ['ok']);
  assert.equal(r['no-agents-md'], 1); assert.equal(r['broken-marks'], 1); assert.equal(r.failed, 1); assert.equal(r.insert, 1);
  assert.equal(pc.files.p, 'x'); assert.equal(pc.files.n, undefined);
});
