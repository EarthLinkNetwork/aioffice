// 判断の件で選択肢を押した時の次の段（apps/mobile/src/decide.ts）。1 回押したら送る・理由が要る操作は理由の欄・外への送信やお金は確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choiceStep, choiceOptions, noteOptional } from '../apps/mobile/src/decide.ts';

const card = (o = {}) => ({ v: 1, id: 'c1', bindingId: 'b1', kind: 'decision', risk: 'internal', title: 't', summary: '', recommendation: '', options: [], deadline: null, sections: [], links: [], createdAt: null, actions: [], ...o });

test('社内の件: 選択肢を押したらすぐ送る', () => {
  const c = card({ options: [{ id: 'done', label: 'やった' }], actions: [{ id: 'done', label: 'やった' }] });
  assert.equal(choiceStep(c, 'done'), 'send');
});

test('理由が要る操作（断る）: 理由の欄を出す', () => {
  const c = card({ kind: 'interaction', actions: [{ id: 'accept', label: '受ける' }, { id: 'reject', label: '断る', needsNote: true }] });
  assert.equal(choiceStep(c, 'reject'), 'note');
  assert.equal(choiceStep(c, 'accept'), 'send');
});

test('外への送信・お金・取り消せない件: 確かめの画面を挟む', () => {
  for (const risk of ['external-send', 'money', 'irreversible']) {
    assert.equal(choiceStep(card({ risk, actions: [{ id: 'done', label: 'やった' }] }), 'done'), 'confirm');
  }
});

test('選択肢: options があればそれ、無ければ actions から作る', () => {
  assert.deepEqual(choiceOptions(card({ options: [{ id: 'a', label: 'A' }] })).map(o => o.id), ['a']);
  assert.deepEqual(choiceOptions(card({ actions: [{ id: 'x', label: 'X' }] })).map(o => o.id), ['x']);
});

// ---- 判断の画面の並び（裁定 L62cb3004: 選択肢が空の「押すと決まります」は出さず、文で答える欄を前に出す） ----
import { choiceLayout, inputTitle, inputPlaceholder, TEXT_ANSWER_TITLE } from '../apps/mobile/src/decide.ts';
import { readFileSync as rfs } from 'node:fs';

test('選択肢が 0 個: 押す選択肢は無く、理由を書く共通の操作を文で答える口として前に出す（「選択肢のどれでもない時」には重ねない）', () => {
  const c = card({ actions: [{ id: 'aio:none', label: 'どれでもない（理由を書いて返す）', needsNote: true }, { id: 'aio:resolve', label: '解決にする' }] });
  const l = choiceLayout(c);
  assert.deepEqual(l.opts, []);
  assert.equal(l.textAnswer?.id, 'aio:none');
  assert.deepEqual(l.common.map(a => a.id), ['aio:resolve']);
  assert.equal(TEXT_ANSWER_TITLE, '文で答えてください');
});

test('選択肢がある: 文で答える口は前に出さず、共通の操作はそのまま', () => {
  const c = card({ options: [{ id: 'a', label: 'A' }], actions: [{ id: 'a', label: 'A' }, { id: 'aio:none', label: 'どれでもない', needsNote: true }] });
  const l = choiceLayout(c);
  assert.deepEqual(l.opts.map(o => o.id), ['a']); assert.equal(l.textAnswer, null); assert.deepEqual(l.common.map(a => a.id), ['aio:none']);
});

test('入力欄の見出しと placeholder は欄ごと: plugin が付けた欄はそのまま、古い形の欄だけ「（書かなくてよい）」「担当への一言」', () => {
  const free = { id: 'otherText', label: '「期限を延ばす」を選ぶ時だけ: 新しい期限を YYYY-MM-DD HH:MM で書く', placeholder: '新しい期限を YYYY-MM-DD HH:MM で書く', required: false, maxLength: 20000 };
  assert.equal(inputTitle(free), free.label);
  assert.match(inputPlaceholder(free), /^新しい期限を YYYY-MM-DD HH:MM で書く/);
  const old = { id: 'memo', label: 'メモ', required: false, maxLength: 100 };
  assert.equal(inputTitle(old), 'メモ（書かなくてよい）');
  assert.match(inputPlaceholder(old), /^担当への一言/);
  assert.equal(inputTitle({ ...old, required: true }), 'メモ（必須）');
});

test('判断の画面: 前提（節）はボタンより上・「押すと決まります」は選択肢がある時だけ・欄の見出しと placeholder は欄ごと', () => {
  const src = rfs(new URL('../apps/mobile/src/screens/Detail.tsx', import.meta.url), 'utf8');
  const choice = src.slice(src.indexOf('function Choice('), src.indexOf('function Questions('));
  const pre = choice.indexOf('secs.filter(isPremiseSection)');
  assert.ok(pre > 0 && pre < choice.indexOf('<Sec title="押すと決まります"'), '前提の節は「押すと決まります」より上');
  assert.ok(pre < choice.indexOf('<Sec title={TEXT_ANSWER_TITLE}'), '前提の節は文で答える欄より上');
  assert.ok(choice.indexOf('<Sec title={TEXT_ANSWER_TITLE}') < choice.indexOf('<Sec title="押すと決まります"'), '文で答える欄は前に出す');
  assert.match(choice, /\{opts\.length \? \(\s*<Sec title="押すと決まります"/, '選択肢が 0 個なら出さない');
  assert.doesNotMatch(choice, /placeholder="担当への一言/, 'placeholder を欄の意味にかかわらず固定しない');
  assert.doesNotMatch(choice, /'（書かなくてよい）'/);
  assert.match(choice, /title=\{inputTitle\(i\)\}/); assert.match(choice, /placeholder=\{inputPlaceholder\(i\)\}/);
});

// ---- 前提はボタンの上・長い節（送る本文・元の文など）はボタンの下・文で答える欄の失敗は欄の近く（独立レビュー P3-c） ----
import { isPremiseSection, isAfterSection } from '../apps/mobile/src/decide.ts';

test('節の置き場: 問い・詳細（body）は前提・送る本文・元の文・項目はボタンの下・注意はどちらでもない', () => {
  assert.equal(isPremiseSection({ kind: 'body', label: 'Question', text: 'q' }), true);
  for (const kind of ['outgoing', 'original', 'field']) { assert.equal(isPremiseSection({ kind, label: '', text: 'x' }), false, kind); assert.equal(isAfterSection({ kind, label: '', text: 'x' }), true, kind); }
  assert.equal(isAfterSection({ kind: 'caution', label: '', text: 'x' }), false);
  assert.equal(isAfterSection({ kind: 'body', label: '', text: 'x' }), false);
});

test('判断の画面: 長い節はボタンの下・シートを開かずに送った失敗は欄の近くに出す', () => {
  const src = rfs(new URL('../apps/mobile/src/screens/Detail.tsx', import.meta.url), 'utf8');
  const choice = src.slice(src.indexOf('function Choice('), src.indexOf('function Questions('));
  const after = choice.indexOf('secs.filter(isAfterSection)');
  assert.ok(after > choice.indexOf('<Sec title="押すと決まります"') && after > choice.indexOf('<Sec title={TEXT_ANSWER_TITLE}'), '長い節はボタンより下');
  assert.ok(after < choice.indexOf('</ScrollView>'), '長い節は画面の中');
  const ta = choice.slice(choice.indexOf('<Sec title={TEXT_ANSWER_TITLE}'), choice.indexOf('</Sec>', choice.indexOf('<Sec title={TEXT_ANSWER_TITLE}')));
  assert.match(ta, /\{err && !sheet \?/, '文で答える欄の中に失敗の文');
});

test('理由を書かなくてよい操作（取り下げ）: 1 回のタップで送らず理由の欄を出すが、空でも送れる。needsNote があれば必須を優先する', () => {
  const c = card({ kind: 'interaction', actions: [{ id: 'case:go', label: '推奨で進める' }, { id: 'case:drop', label: '取り下げる', noteOptional: true }, { id: 'x', label: 'X', needsNote: true, noteOptional: true }] });
  assert.equal(choiceStep(c, 'case:drop'), 'note');
  assert.equal(noteOptional(c, 'case:drop'), true);
  assert.equal(noteOptional(c, 'case:go'), false);
  assert.equal(noteOptional(c, 'x'), false);
});

test('理由のシート: 理由を書かなくてよい操作だけ、空でも送るボタンが押せる（必須の操作は今までどおり空では押せない）', () => {
  const src = rfs(new URL('../apps/mobile/src/screens/Detail.tsx', import.meta.url), 'utf8');
  assert.match(src, /disabled=\{!!sending \|\| \(!optNote && !why\.trim\(\)\)\}/);
  assert.match(src, /optNote \? '理由を書かずに送る' : '理由を書くと送れます'/);
});
