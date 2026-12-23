// AI カンパニーの画面の中の section（受信箱・日刊の号・会社・設定）の導線の単体テスト。
// 仕様: docs/design/2026-12-19-ai-company-console.md §作る順 3・4。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sectionView, isSectionId, SECTION_IDS } from '../plugins/ai-company/src/sections.mjs';

test('SECTION_IDS は dashboard と nav 項目を除く in-page の 4 つ', () => {
  assert.deepEqual(SECTION_IDS, ['inbox', 'dailytimes', 'company', 'settings']);
  assert.ok(isSectionId('company'));
  assert.ok(!isSectionId('dashboard')); // dashboard は枠の画面（別）
  assert.ok(!isSectionId('office')); // office は別画面への nav（別）
});

test('作る順 4: 会社 section は「AI の仕事（全部の課題の Kanban）」を board の ?view=kanban へ開く', () => {
  const v = sectionView('company', 'PAP');
  assert.equal(v.links.length, 1);
  assert.match(v.links[0].label, /AI の仕事/);
  assert.equal(v.links[0].href, '/PAP/board?view=kanban');
});

test('受信箱 section は判断待ちの件数（frame.inbox）を出す・iPhone の受信箱が本体だと言う', () => {
  const v = sectionView('inbox', 'PAP');
  assert.equal(v.dataKey, 'frame.inbox');
  assert.equal(v.links.length, 0); // desktop に受信箱の画面は無い（iPhone が本体）
  assert.match(v.note, /iPhone/);
});

test('日刊の号・設定 は、まだ画面が無いので導線を出さず「準備中」を正直に言う', () => {
  const dt = sectionView('dailytimes', 'PAP');
  assert.equal(dt.links.length, 0);
  assert.match(dt.note, /これから|ありません/);
  const st = sectionView('settings', 'PAP');
  assert.equal(st.links.length, 0);
  assert.match(st.note, /各 plugin|これから/);
});

test('prefix が無いと行き先を作れないので、導線は出さない', () => {
  assert.equal(sectionView('company', '').links.length, 0);
  assert.equal(sectionView('company', null).links.length, 0);
});

test('知らない id は空の記述子（画面を壊さない）', () => {
  const v = sectionView('nope', 'PAP');
  assert.equal(v.links.length, 0);
  assert.equal(v.title, 'nope');
});
