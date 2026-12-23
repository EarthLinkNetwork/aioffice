// 送信の承認の並び（画面 cards.mjs と判定 judge-view.mjs）。実物の承認の項目名と同じ形で確かめる（宛先・本文は作り物）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvalToCard } from '../plugins/mobile/src/cards.mjs';
import { viewOf } from '../plugins/mobile/src/judge-view.mjs';

const payload = { to: 'shop@example.com', title: '送信の承認: 店', 根拠: '前の答え', 経緯: '選択済み', channel: 'gmail', draftId: 'r-1234567890123456', subject: 'Re: refund', summary: '返金の可否を尋ねる。\n承認後に 1 通送る。', replyBody: 'Hi team,\n\nPlease confirm.', 日本語訳: '確認してください。', recommendation: 'この本文で送る' };
const card = p => approvalToCard({ id: 'a1', type: 'request_board_approval', status: 'pending', payload: p });
const premise = p => viewOf({ kind: 'approval', card: card(p) }).authoredPremise;
const heads = t => t.split('\n').filter(l => /^[^\s].*:$/.test(l) && !/^Hi/.test(l)).map(l => l.slice(0, -1));

for (const key of ['相手の説明', '元の回答']) test(`${key} のある送信の承認は、書いた順に関わらず画面も判定も相手の文から始まり、本文に見出しが付く`, () => {
  const p = { ...payload, [key]: '5 月 13 日: I recorded your refund request.' }, back = Object.fromEntries(Object.entries(p).reverse());
  const c = card(p), want = [key, '承認内容', '宛先', '件名', '送る手段', '本文', '日本語訳', '根拠', '経緯'];
  assert.deepEqual(c.sections.map(s => s.label), want);
  assert.deepEqual(card(back).sections, c.sections);
  assert.equal(c.sections.find(s => s.kind === 'outgoing').text, p.replyBody);
  assert.deepEqual(heads(premise(p)), [...want.map(l => (l === '本文' ? '本文（全文）' : l)), '推奨']);
  assert.equal(premise(back), premise(p));
});
test('相手の文が無い送信の承認は、画面は今のまま・判定には決まった順と本文の見出しで渡す', () => {
  const c = card(payload);
  assert.equal(c.approvalReadingOrder, undefined);
  assert.equal(c.sections[0].kind, 'outgoing');
  assert.deepEqual(heads(premise(payload)), ['承認内容', '宛先', '件名', '送る手段', '本文（全文）', '日本語訳', '根拠', '経緯', '推奨']);
});
test('送る本文の無い承認の判定に渡す文は変わらない', () => {
  assert.equal(premise({ title: '購入', summary: '買ってよいか', 根拠: '在庫あり' }), '買ってよいか\n根拠: 在庫あり');
});
test('並べ替えで項目を落とさない（名前が見出しと同じ別の項目・文字でない値）', () => {
  const c = card({ ...payload, 元の回答: '記録した', CC: 'boss@example.com', 宛先: '店の窓口', 承認内容: '別の説明', 根拠: 42 });
  const has = (label, text) => assert.ok(c.sections.some(s => s.label === label && s.text === text), `${label}: ${text}`);
  has('CC', 'boss@example.com'); has('宛先', 'shop@example.com'); has('宛先', '店の窓口'); has('承認内容', '別の説明'); has('根拠', '42');
});
