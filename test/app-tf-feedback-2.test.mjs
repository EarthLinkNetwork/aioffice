// TestFlight の指摘（2026-12-01・2 回目）を受けたアプリの直し。RN に依らない部分と、plugin の card との形の合い方を確かめる。
// G1: 課題の質問の問いが 2 つ以上・複数を選ぶ形を、アプリの連問の画面で答える（plugin の cards.mjs の questionsToCard と同じ形）。
// G3: お知らせの行の番号を、plugin が付けた番号と重ねない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { numberedLines } from '../apps/mobile/src/card.ts';
import { toggle, setFree, missingOf, answerInputs, ANSWERS_ACTION } from '../apps/mobile/src/outside-questions.ts';
import { interactionToCard, questionsAnswerOf, QUESTIONS_ACTION } from '../plugins/mobile/src/cards.mjs';

const ask = { id: 'mq', kind: 'ask_user_questions', status: 'pending', issueId: 'is1', title: '見本と声', createdByAgentId: 'ad',
  payload: { version: 1, questions: [
    { id: 'tpl', prompt: '見本に素材を入れますか？', selectionMode: 'single', options: [{ id: 'yes', label: '入れる', recommended: true }, { id: 'no', label: '入れない' }, { id: 'say', label: '自分で書く（どう入れるか）', freeText: true }] },
    { id: 'voice', prompt: '声の方針は？', selectionMode: 'multi', options: [{ id: 'calm', label: '落ち着いた声' }, { id: 'bright', label: '明るい声' }] },
  ] } };

test('G1: plugin の連問の card をアプリで答え、アプリが送る値を plugin が本体の答えに組める', () => {
  const card = interactionToCard(ask);
  assert.equal(QUESTIONS_ACTION, ANSWERS_ACTION, 'アプリの送る操作と plugin の受ける操作は同じ');
  const qs = card.questions;
  assert.equal(qs[0].recommended, 'yes');
  assert.equal(qs[0].freeLabel, '「自分で書く」を選ぶ時だけ: どう入れるか');
  let picks = {};
  assert.deepEqual(missingOf(qs, picks), [0, 1]);
  picks = toggle(picks, qs[0], 'yes');
  picks = toggle(picks, qs[1], 'calm');
  picks = toggle(picks, qs[1], 'bright');
  assert.deepEqual(missingOf(qs, picks), []);
  const built = questionsAnswerOf(card.question, answerInputs(qs, picks));
  assert.deepEqual(built, { ok: true, answers: [{ questionId: 'tpl', optionIds: ['yes'] }, { questionId: 'voice', optionIds: ['calm', 'bright'] }] });
});

test('G1: 書く欄が選択肢の 1 つの問い（1 つを選ぶ）は、文を書くと選んだ物が外れ、選ぶと文が消える', () => {
  const qs = interactionToCard(ask).questions;
  let picks = toggle({}, qs[0], 'yes');
  picks = setFree(picks, qs[0], '素材は後で');
  assert.deepEqual(picks.tpl, { sel: [], free: '素材は後で' });
  assert.deepEqual(questionsAnswerOf(interactionToCard(ask).question, answerInputs(qs, toggle(picks, qs[1], 'calm'))).answers[0], { questionId: 'tpl', optionIds: ['say'], otherText: '素材は後で' });
  picks = toggle(picks, qs[0], 'no');
  assert.deepEqual(picks.tpl, { sel: ['no'], free: '' });
  // 複数を選べる問い・外の質問（freeIsChoice の無い問い）は今までどおり両方を持てる
  const outside = { id: 'q', text: 'Q', options: [{ id: 'a', label: 'A' }], multiSelect: false, allowFreeText: true };
  assert.deepEqual(setFree(toggle({}, outside, 'a'), outside, '文').q, { sel: ['a'], free: '文' });
});

test('G1: アプリの連問の画面は、問いの説明・選択肢の説明・書く欄の見出し・担当と話すを出す', () => {
  const src = readFileSync(new URL('../apps/mobile/src/screens/Detail.tsx', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('function Questions('));
  assert.match(body, /q\.help/);
  assert.match(body, /o\.description/);
  assert.match(body, /q\.freeLabel/);
  assert.match(src, /<Questions key=\{revision\}[^>]+onEdit=\{setWritingAnswer\}[^>]+card=\{card\}/);
  assert.ok(src.includes("['chat','会話履歴']"));
  assert.match(src, /<CardTalk talk=\{talk\} cardId=\{card.id\}[^>]+hideComposer=\{writingAnswer[^}]+\} visible=\{pane==='chat'\}/);
  assert.ok(body.indexOf('label="次へ"')>0 && body.indexOf('label="次へ"')<body.indexOf('</ScrollView>'));
  assert.match(body,/onBlur=\{\(\)=>onEdit\(false\)\}/);
  assert.match(src, /<Choice key=\{revision\} onEdit=\{setWritingAnswer\}/);
  assert.match(src, /<Composer [^>]+visible=\{foreground&&!hideComposer\}/);
  assert.doesNotMatch(body, /<TalkButton/);
});

test('G3: お知らせの行の番号は、行の頭に番号が無い時だけ付ける（古い plugin が付けた番号と重ねない）', () => {
  assert.deepEqual(numberedLines('配る見本は？\n声は？'), ['1. 配る見本は？', '2. 声は？']);
  assert.deepEqual(numberedLines('1. 配る見本は？\n2. 声は？'), ['1. 配る見本は？', '2. 声は？']);
  assert.deepEqual(numberedLines('１．全角の番号\n3) 括弧'), ['１．全角の番号', '3) 括弧']);
  const src = readFileSync(new URL('../apps/mobile/src/screens/Detail.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\$\{k \+ 1\}\. \$\{line\}/, 'お知らせの画面は numberedLines を使う');
});
