// AI カンパニーの左メニュー（8 項目・順番・href）と、ダッシュボードの枠の仕組みの単体テスト。
// 仕様: docs/design/2026-12-19-ai-company-console.md §決まった事 4・6。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MENU, DEFAULT_MENU_ID, isMenuId, menuHref, menuAction } from '../plugins/ai-company/src/menu.mjs';
import { BUILTIN_FRAMES, collectFrames, isFrame } from '../plugins/ai-company/src/frames.mjs';

test('メニューは 8 項目で、仕様の順番', () => {
  assert.deepEqual(MENU.map(m => m.label),
    ['ダッシュボード', 'AI オフィス', '受信箱', '秘書', 'タスクボード', 'Daily Times', '会社', '設定']);
  assert.equal(MENU.length, 8);
  assert.equal(DEFAULT_MENU_ID, 'dashboard');
  assert.ok(isMenuId('secretary'));
  assert.ok(!isMenuId('nope'));
});

test('nav 項目の href は会社の prefix を頭に付ける（既にある画面へ）', () => {
  const office = MENU.find(m => m.id === 'office');
  assert.equal(menuHref(office, 'PAP'), '/PAP/office');
  const sec = MENU.find(m => m.id === 'secretary');
  assert.equal(menuHref(sec, 'PAP'), '/PAP/board?view=desk'); // 秘書 = board の desk（同じ部品・同じ話）
  const tasks = MENU.find(m => m.id === 'taskboard');
  assert.equal(menuHref(tasks, 'PAP'), '/PAP/plans'); // 予定とタスクの画面（本体の取ってある道 tasks は避けた）
  assert.equal(menuHref(MENU.find(m => m.id === 'dashboard'), 'PAP'), null); // section は href 無し
  assert.equal(menuHref(office, ''), null); // prefix 無しは作れない
});

test('menuAction: section は in-page・nav は href・prefix 無しの nav は dashboard に落ちる', () => {
  assert.deepEqual(menuAction(MENU.find(m => m.id === 'dashboard'), 'PAP'), { kind: 'section', id: 'dashboard' });
  assert.deepEqual(menuAction(MENU.find(m => m.id === 'company'), 'PAP'), { kind: 'section', id: 'company' });
  assert.deepEqual(menuAction(MENU.find(m => m.id === 'office'), 'PAP'), { kind: 'nav', href: '/PAP/office' });
  assert.deepEqual(menuAction(MENU.find(m => m.id === 'office'), ''), { kind: 'section', id: 'dashboard' });
});

test('枠の仕組み: 最初の 5 つの枠（仕様 §作る順 2）', () => {
  assert.deepEqual(BUILTIN_FRAMES.map(f => f.title),
    ['決めてほしい事', '担当の動き', '秘書との話', '自分のタスク', '部署ごとの AI の仕事']);
  assert.ok(BUILTIN_FRAMES.every(isFrame));
  assert.equal(BUILTIN_FRAMES.find(f => f.id === 'deptwork').size, 'wide');
});

test('collectFrames: 別の plugin の枠を足せる・妥当でない物は捨てる・id 重複は builtin が勝つ', () => {
  const extras = [
    { id: 'cost', title: '費用', src: 'コスト', size: 'normal' }, // 会社特化の枠（別 plugin）
    { id: 'decide', title: '乗っ取り', src: 'x' }, // builtin と同じ id → 捨てる
    { id: '', title: '不正' }, // 妥当でない → 捨てる
    { nope: true }, // 妥当でない → 捨てる
  ];
  const all = collectFrames(BUILTIN_FRAMES, extras);
  assert.equal(all.length, BUILTIN_FRAMES.length + 1);
  assert.equal(all.find(f => f.id === 'cost').title, '費用');
  assert.equal(all.find(f => f.id === 'decide').title, '決めてほしい事'); // builtin のまま
  assert.equal(collectFrames([], []).length, 0);
});
