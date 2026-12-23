// スマホの会話の Markdown と長い発言の畳み（docs/design/2026-11-25-chat-screen-standard.md の 3-2・3-3・2-4）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mdBlocks, mdInline, isLong, CUT_H } from '../apps/mobile/src/chat/md.ts';
import { unseen } from '../apps/mobile/src/chat/page.ts';
import { mdBlocks as web } from '../plugins/board/src/case-lib.mjs';

const SAMPLES = [
  '## 見出し ##\n本文 1\n本文 2\n\n- 一\n- 二\n1. 甲\n2) 乙',
  '| 名前 | 値 |\n|---|---|\n| a | 1 |\n| b | 2 |\n後の文',
  '```js\nconst a = 1;\n# 見出しでない\n```\n> 引用 1\n> 引用 2',
  '・中点の箇条\n* 星\n+ 足す\r\nふつう', '', '~~~\n閉じていない',
  '```npm test```\n後の文', '```\na\n```b\n```\n後', '5. 五\n6. 六\n\n7. 七\n  続き\n8. 八',
  '| 表に見える行 |\n次の文', '~~~~~~\na\n~~~~~~\n後', '````\n```\na\n```\n````\n後', '| a | b |\n|---| 残す文 |', '| a |\n|:--:|\n| 1 |', '| a | b |\n|:---|:-:|\n| 1 | 2 |', '```これは文\na\n```', '```js\na\n```',
];
test('塊の分け方は web の課題の会話と同じ', () => {
  for (const s of SAMPLES) assert.deepEqual(mdBlocks(s), web(s), s);
});
test('区切りの行が無い表の形でも止まらず、文字として残す', () => {
  assert.deepEqual(mdBlocks('| a | b |\n| c | d |'), [{ type: 'p', text: '| a | b |' }, { type: 'p', text: '| c | d |' }]);
});
test('太字・コード・リンクを分け、https でない行き先は文字のまま', () => {
  assert.deepEqual(mdInline('**大事** `x` [資料](https://example.com/a?b=1) を見る'), [
    { t: 'b', v: '大事' }, { t: 'text', v: ' ' }, { t: 'code', v: 'x' }, { t: 'text', v: ' ' }, { t: 'link', v: '資料', url: 'https://example.com/a?b=1' }, { t: 'text', v: ' を見る' }]);
  assert.deepEqual(mdInline('見て https://example.com/x。次'), [{ t: 'text', v: '見て ' }, { t: 'link', v: 'https://example.com/x', url: 'https://example.com/x' }, { t: 'text', v: '。次' }]);
  assert.deepEqual(mdInline('[悪](javascript:alert(1))'), [{ t: 'text', v: '[悪](javascript:alert(1))' }]);
});
test('分けても文字を落とさない', () => {
  const s = 'a **b** `c` https://example.com/d e';
  assert.equal(mdInline(s).map(x => x.v).join(''), 'a b c https://example.com/d e');
});
test('6 行を少し超えるだけの発言は切らない', () => {
  assert.equal(isLong(CUT_H), false); assert.equal(isLong(CUT_H + 12), false); assert.equal(isLong(CUT_H + 24), true);
});
test('両方の会話の画面が、広げた時に位置を保つ口と新しい発言の数を使う', () => {
  for (const f of ['Chat', 'Detail']) {
    const src = readFileSync(new URL(`../apps/mobile/src/screens/${f}.tsx`, import.meta.url), 'utf8');
    assert.match(src, /<Bubble m=\{m\} hold=\{history\.hold\}\s*\/>/, f);
    assert.match(src, /新しい発言 \$\{history\.newer\}/, f);
  }
});
test('新しい発言の数は、読んだ所より後の相手の発言だけ', () => {
  const m = (id, role) => ({ id, role });
  const all = [m('a', 'agent'), m('b', 'me'), m('c', 'agent'), m('d', 'me'), m('e', 'agent')];
  assert.equal(unseen(all, 'b'), 2); assert.equal(unseen(all, 'e'), 0); assert.equal(unseen(all, undefined), 3);
});
test('1 行で閉じた囲みと、閉じの後ろの文字を落とさない・番号は元のまま', () => {
  assert.deepEqual(mdBlocks('```npm test```\n後の文'), [{ type: 'p', text: '```npm test```\n後の文' }]);
  assert.deepEqual(mdBlocks('```\na\n```b\n```\n後'), [{ type: 'code', text: 'a\n```b' }, { type: 'p', text: '後' }]);
  assert.deepEqual(mdBlocks('5. 五\n\n7. 七').map(b => b.start), [5, 7]);
});
test('長い囲みは同じ長さ以上で閉じる・文の入った行を表の区切りとして捨てない', () => {
  assert.deepEqual(mdBlocks('~~~~~~\na\n~~~~~~\n後'), [{ type: 'code', text: 'a' }, { type: 'p', text: '後' }]);
  assert.deepEqual(mdBlocks('````\n```\na\n```\n````\n後'), [{ type: 'code', text: '```\na\n```' }, { type: 'p', text: '後' }]);
  assert.ok(JSON.stringify(mdBlocks('| a | b |\n|---| 残す文 |')).includes('残す文'));
  assert.deepEqual(mdBlocks('| a |\n|:--:|\n| 1 |'), [{ type: 'table', rows: [['a'], ['1']] }]);
});
test('PC の課題の会話: 表に見えて表でない行だけの発言で止まらない（画面が固まっていた）', () => {
  assert.deepEqual(web('| 表に見える行 |\n次の文'), [{ type: 'p', text: '| 表に見える行 |\n次の文' }]);
});
test('短い区切り（:-:）も表・囲みを始める行の文は残し、言語名は出さない', () => {
  assert.deepEqual(mdBlocks('| a | b |\n|:---|:-:|\n| 1 | 2 |'), [{ type: 'table', rows: [['a', 'b'], ['1', '2']] }]);
  assert.deepEqual(mdBlocks('```これは文\na\n```'), [{ type: 'code', text: 'これは文\na' }]);
  assert.deepEqual(mdBlocks('```js\na\n```'), [{ type: 'code', text: 'a' }]);
});
test('PC: 箇条の印と番号を自分の CSS で出す（本体の CSS は一覧の印を消す）', async () => {
  const { readFileSync } = await import('node:fs');
  const src = f => readFileSync(new URL('../plugins/' + f, import.meta.url), 'utf8');
  assert.match(src('board/src/case.mjs'), /\.aioc-bub ul \{ list-style: disc; \} \.aioc-bub ol \{ list-style: decimal; \}/);
  for (const f of ['office/src/mail.mjs', 'office/src/slack.mjs']) assert.match(src(f), /h\('ol', \{ style: \{ listStyle: 'decimal'/, f);
});
