import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deadlineLine } from '../plugins/tasks/src/lib/deadline.mjs';
import { jstDate } from '../plugins/tasks/src/lib/dates.mjs';
import { DICT } from '../plugins/office/src/i18n.mjs';

test('各プラグインの配布の版と宣言は一致する', async () => {
  for (const name of ['ai-company','library','mobile','notify','office','tasks','watch']) {
    const pkg = JSON.parse(readFileSync(new URL('../plugins/'+name+'/package.json',import.meta.url)));
    const {default:manifest} = await import('../plugins/'+name+'/src/manifest.mjs');
    assert.equal(pkg.version,manifest.version,name);
  }
});

test('日英の案内と時刻のない期限は同じ値を示し、日本時間の日付の境界を保つ', async () => {
  const { schedule } = await import('../plugins/defaults.mjs');
  assert.equal(deadlineLine('2026-12-23',null),'期限: 2026-12-23 '+schedule.handoff);
  for (const lang of ['ja','en']) assert.ok(DICT[lang].tasks_hand_due.includes(schedule.handoff));
  assert.equal(jstDate(Date.parse('2026-12-22T14:59:59Z')),'2026-12-22');
  assert.equal(jstDate(Date.parse('2026-12-22T15:00:00Z')),'2026-12-23');
});
