// 予定とタスク: 期日の言葉の読み（仕様 6 の「期日の言葉の読み」）。運用の script の読みと同じ答えになることは、開発元の側の試験で照らす
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDeadline, parseJst, inferDeadline, readDue, deadlineLine, jstText } from '../plugins/tasks/src/lib/deadline.mjs';

// 2026-12-16（水）10:00 日本時間
const NOW = Date.parse('2026-12-16T01:00:00Z');
const due = text => readDue(text, NOW);

test('期限の行: 本文の 1 行目の「期限: YYYY-MM-DD HH:MM」だけを読む・繰り上がる日時は読まない', () => {
  assert.equal(jstText(parseDeadline('期限: 2026-12-18 18:00\n本文')), '2026-12-18 18:00');
  assert.equal(parseDeadline('本文\n期限: 2026-12-18 18:00'), null);
  assert.equal(parseDeadline('期限: 2026-12-18 18:00 まで'), null);
  assert.equal(parseJst('2026-02-30 10:00'), null);
  assert.equal(parseJst('2026-12-18 24:00'), null);
});

test('担当に渡す課題の 1 行目: 時刻の無い期日は 18:00・期日の無いタスクは書かない', () => {
  assert.equal(deadlineLine('2026-12-18', null), '期限: 2026-12-18 18:00');
  assert.equal(deadlineLine('2026-12-18', '09:30'), '期限: 2026-12-18 09:30');
  assert.equal(deadlineLine(null, null), null);
});

test('秘書が聞いた言葉の期日: 来週金曜・明日・今週中・月末・日付と時刻・時刻を言わない期限は日付だけ', () => {
  assert.deepEqual(due('来週金曜までに見積もりを出す'), { dueDate: '2026-12-25', dueTime: null, word: '来週金曜まで' });
  assert.deepEqual(due('明日中に返事'), { dueDate: '2026-12-17', dueTime: null, word: '明日中' });
  assert.equal(due('今週中にまとめる').dueDate, '2026-12-18');
  assert.equal(due('月末までに請求').dueDate, '2026-12-31');
  assert.deepEqual(due('12/20 15時までに提出'), { dueDate: '2026-12-20', dueTime: '15:00', word: '12/20 15時まで' });
  assert.equal(due('1/5まで').dueDate, '2027-01-05', '年をまたぐ');
  assert.equal(due('金曜の17時まで').dueTime, '17:00');
  assert.equal(due('急ぎません'), null);
  assert.equal(due('見積もりを出す'), null);
  assert.equal(due('12/1までに出した'), null, '作った時刻より前の日付は読まない');
});

test('文の中の期限: いくつもあればいちばん早い物・否定と条件は読まない・作った日の無い物は読まない', () => {
  const r = inferDeadline({ title: '依頼', description: '12/25まで。ただし至急', createdAt: NOW });
  assert.equal(r.word, '至急');
  assert.equal(inferDeadline({ title: '今日中でなくて大丈夫', description: '', createdAt: NOW }), null);
  assert.equal(inferDeadline({ title: '至急の場合は電話', description: '', createdAt: NOW }), null);
  assert.equal(inferDeadline({ title: '今日中', description: '' }), null);
  assert.equal(inferDeadline({ title: '資料', description: '> 12/20まで（引用）', createdAt: NOW }), null, '引用の行は読まない');
});
