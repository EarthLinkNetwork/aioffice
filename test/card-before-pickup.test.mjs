// 2026-12-23 に受信箱に出た形（集荷を頼んだ直後に「集荷で渡した」を聞く）を入力にした試験。人の名前は書かない
// Tier A: 直す前のコードでは差し戻されない（1 つ目と 2 つ目の試験が落ちる）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeCard, pickupAt, KIND_OF, FAIL_FIX, FAIL_NAME } from '../plugins/card-judge.mjs';
import { viewOf } from '../plugins/mobile/src/judge-view.mjs';
import { interactionToCard } from '../plugins/mobile/src/cards.mjs';

const card = (prompt, createdAt, labels = ['集荷で渡した — 引き渡し完了を記録', '自分で持ち込んだ — 引き渡し完了を記録', 'アプリで発送通知した — 通知完了を記録', '残りの段はまだ何もしていない — 完了を追加せず継続']) => {
  const i = { id: 'x1', issueId: 'is1', kind: 'ask_user_questions', status: 'pending', title: '品物 RT1：引き渡し・発送通知の進み具合', createdAt,
    payload: { version: 1, questions: [{ id: 'remaining', prompt, selectionMode: 'multi', options: labels.map((label, n) => ({ id: `o${n}`, label })) }] } };
  const c = interactionToCard(i);
  return judgeCard(viewOf({ kind: 'interaction', id: i.id, issueId: 'is1', card: c, question: c.question || null, ask: prompt, createdAt, briefRead: true, brief: { what: '売れた品物の発送。梱包と集荷の依頼は済みで、期限は 12 月 26 日。', history: '担当: 調べた', now: '状態: 確認待ち', ask: '' } }));
};
const hit = r => r.fails.find(f => f.code === 'before-pickup');
const ASK = '引き渡し・発送通知で、済んだ段をすべて選んでください（複数選択可）。';

test('集荷の日時が無いのに「集荷で渡した」を聞く → 差し戻す（直し方に、日時を聞いて予定に入れると書く）', () => {
  const f = hit(card(ASK, '2026-12-23T06:54:00Z'));
  assert.match(f?.detail || '', /集荷の日時/);
  assert.equal(KIND_OF['before-pickup'], 'options');
  assert.ok(FAIL_NAME['before-pickup']);
  assert.match(FAIL_FIX['before-pickup'], /カレンダーに予定を入れ/);
});

test('集荷の時刻がまだ来ていない → 差し戻す・過ぎた後は通す', () => {
  const p = `集荷予定: 2026-12-24 12:00〜18:00\n${ASK}`;
  assert.match(hit(card(p, '2026-12-24T08:59:00Z'))?.detail || '', /12月24日 18:00/);
  assert.equal(hit(card(p, '2026-12-24T09:01:00Z')), undefined);
});

test('「集荷を頼んだ」「自分で持ち込んだ」だけのチェックリストは止めない', () => {
  assert.equal(hit(card('品物の発送で、済んだものを全部選んでください。', '2026-12-23T06:54:00Z', ['梱包した', '集荷を頼んだ', '自分で持ち込んだ', 'まだ何もしていない'])), undefined);
});

test('集荷の日時の読み方: 終わりの時刻・始まりだけ・日付だけ・無い', () => {
  const at = s => { const t = pickupAt(s); return t == null ? null : new Date(t).toISOString(); };
  assert.equal(at('集荷予定: 2026-12-24 12:00〜18:00'), '2026-12-24T09:00:00.000Z');
  assert.equal(at('集荷の日時：2026-12-24 12:00'), '2026-12-24T03:00:00.000Z');
  assert.equal(at('集荷予定: 2026-12-24'), '2026-12-24T14:59:00.000Z');
  assert.equal(at('集荷を頼んだ。期限: 2026-12-26 23:59'), null);
  assert.equal(at('**集荷予定**: 2026-12-24（木） 12時〜18時'), '2026-12-24T09:00:00.000Z', '曜日・太字・時の書き方');
  assert.equal(at('集荷予定: 2026-12-23 12:00〜18:00\n集荷予定: 2026-12-25 12:00〜18:00'), '2026-12-25T09:00:00.000Z', '組み直しは遅い方');
});

test('渡し終えたと読む言い方を拾い、頼んだだけ・これからの言い方は拾わない', () => {
  const at = l => !!hit(card('品物の発送で、済んだものを全部選んでください。', '2026-12-23T06:54:00Z', [l, 'まだ何もしていない']));
  for (const l of ['集荷済み', '集荷が済んだ', '集荷してもらった', '集荷に出した', '集荷で引き渡した']) assert.equal(at(l), true, l);
  for (const l of ['集荷を頼んだ', '集荷依頼済み', '集荷で渡したら連絡する', '集荷が来なかった']) assert.equal(at(l), false, l);
});
