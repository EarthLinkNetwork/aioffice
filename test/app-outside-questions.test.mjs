// 外の質問の決め事（apps/mobile/src/outside-questions.ts）と、通知を押した時の宛先（push-logic.ts・通知からは答えない）。
// plugin の outside-questions.mjs が作る card と、アプリが送る値の形が合うことも確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as oqApp from '../apps/mobile/src/outside-questions.ts';
import { isOutsideCard, nextOutsideCard, toggle, setFree, missingOf, answerInputs, ANSWERS_ACTION } from '../apps/mobile/src/outside-questions.ts';
import { tapTargetOf } from '../apps/mobile/src/notify/push-logic.ts';
import { outsideItemToCard, answerOf, metaOf } from '../plugins/mobile/src/outside-questions.mjs';

const ID = 'interaction:co1:oq.0123456789abcdef01234567';
const single = (o = {}) => ({
  v: 1, id: ID, bindingId: 'b1', kind: 'interaction', risk: 'internal', title: 'app-x: 並べ替え', summary: '', recommendation: '最近使った順',
  options: [{ id: 'recent', label: '1. 最近使った順', style: 'primary' }, { id: 'updated', label: '2. 更新順のまま', style: 'default' }],
  deadline: null, sections: [], links: [], createdAt: null, actions: [{ id: 'recent', label: '1. 最近使った順' }, { id: 'updated', label: '2. 更新順のまま' }, { id: 'aio:none', label: 'その他（文字で答える）', needsNote: true }],
  answerMode: 'single', ...o,
});
const QS = [
  { id: 'q1', text: '何時間で止まったと見なしますか', options: [{ id: '1h', label: '1 時間' }, { id: '24h', label: '24 時間' }], multiSelect: false, allowFreeText: false },
  { id: 'q2', text: '通知の先', options: [{ id: 'slack', label: 'Slack' }, { id: 'app', label: 'アプリ' }], multiSelect: true, allowFreeText: true },
];

test('外の質問の card を見分け、答えた後は受信箱の次の質問へ進む（無ければ受信箱）', () => {
  assert.equal(isOutsideCard(single()), true);
  assert.equal(isOutsideCard(single({ id: 'interaction:co1:case.is1' })), false);
  assert.equal(isOutsideCard(single({ kind: 'notice' })), false); // 答えられない質問（link のお知らせ）は飛ばす
  const other = single({ id: 'interaction:co1:oq.ffffffffffffffffffffffff' });
  const approval = single({ id: 'approval:co1:a1', kind: 'approval' });
  assert.equal(nextOutsideCard([single(), approval, other], ID), other);
  assert.equal(nextOutsideCard([single(), approval], ID), null);
});

test('2〜4 問: 1 つを選ぶ問いは入れ替え、複数の問いは足し引き。全部そろうまで送れない。送る値は plugin がそのまま answers[] にできる', () => {
  let p = {};
  assert.deepEqual(missingOf(QS, p), [0, 1]);
  p = toggle(p, QS[0], '1h'); p = toggle(p, QS[0], '24h');
  assert.deepEqual(p.q1.sel, ['24h']);
  p = toggle(p, QS[1], 'slack'); p = toggle(p, QS[1], 'app'); p = toggle(p, QS[1], 'slack');
  assert.deepEqual(p.q2.sel, ['app']);
  assert.deepEqual(missingOf(QS, p), []);
  p = setFree(p, QS[1], ' 急ぎは電話 ');
  p = setFree(p, QS[0], '書けない問い'); // 自由記述の無い問いには入れない
  const inputs = answerInputs(QS, p);
  assert.deepEqual(inputs, { 'sel:q1': '["24h"]', 'sel:q2': '["app"]', 'free:q2': '急ぎは電話' });
  // plugin の側で同じ値から answers[] を組める（アプリと plugin の約束）
  const item = { id: 'j:q', questions: QS, title: 't' };
  const card = outsideItemToCard('example.src', item);
  assert.deepEqual(card.actions.map(a => a.id), [ANSWERS_ACTION]);
  assert.deepEqual(answerOf(metaOf('example.src', item), { actionId: ANSWERS_ACTION, values: { inputs } }).answer.answers,
    [{ questionId: 'q1', selections: ['24h'] }, { questionId: 'q2', selections: ['app'], freeText: '急ぎは電話' }]);
  // 書いた文だけで答えてよい問い
  const q2only = toggle(toggle({}, QS[0], '1h'), QS[1], 'app');
  assert.deepEqual(missingOf(QS, setFree(toggle(q2only, QS[1], 'app'), QS[1], '両方')), []);
});

test('通知からは答えない: 通知の上のボタン（番号）でも、押した宛先は card を開くだけ（選択肢を持たない）。答える部品も無い', async () => {
  // 通知の文は表示した時の版で、card の選択肢がその後に入れ替わることがある（古い通知の「1」を最新の 1 番で送らない）
  const payload = { bindingId: 'b1', cardId: ID };
  assert.deepEqual(tapTargetOf({ data: {} }, { payload }, 'oq-1'), { bindingId: 'b1', cardId: ID });
  assert.deepEqual(tapTargetOf({ data: {} }, { payload }), { bindingId: 'b1', cardId: ID });
  assert.deepEqual(tapTargetOf({ data: {}, title: '秘書' }, { payload: { bindingId: 'b1', threadId: 't1' } }), { bindingId: 'b1', threadId: 't1', agentName: '秘書' });
  for (const name of ['pushChoiceOption', 'choiceOf', 'CHOICE_CATEGORIES']) assert.equal(name in oqApp, false, name);
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../apps/mobile/App.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /choice/);
});
