// AI カンパニーの左メニュー（8 項目・順番・URL の #）と、ダッシュボードの枠の仕組みの単体テスト。
// 仕様: docs/design/2026-12-19-ai-company-console.md §決まった事 4・6。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MENU, DEFAULT_MENU_ID, isMenuId, hashOf, parseHash } from '../plugins/ai-company/src/menu.mjs';
import { BUILTIN_FRAMES, collectFrames, isFrame } from '../plugins/ai-company/src/frames.mjs';
import { frameOf, publicSettings, samePath } from '../plugins/ai-company/src/settings.mjs';

test('メニューは 8 項目で、仕様の順番', () => {
  assert.deepEqual(MENU.map(m => m.label),
    ['ダッシュボード', 'AI オフィス', '受信箱', '秘書', 'タスクボード', 'Daily Times', '会社', '設定']);
  assert.equal(DEFAULT_MENU_ID, 'dashboard');
  assert.ok(isMenuId('secretary') && !isMenuId('nope'));
});

test('開いている画面は URL の # に持ち、行き来で同じ物になる・知らない # はダッシュボード', () => {
  for (const m of MENU) assert.deepEqual(parseHash(hashOf(m.id)), { id: m.id, arg: null });
  assert.deepEqual(parseHash(hashOf('inbox', 'approval:a/b')), { id: 'inbox', arg: 'approval:a/b' });
  for (const x of ['', '#', '#nope/1', null, undefined]) assert.deepEqual(parseHash(x), { id: 'dashboard', arg: null });
  assert.deepEqual(parseHash('#secretary/%E0%A4%A'), { id: 'secretary', arg: null }, '壊れた % でも落ちない');
});

test('枠の並びはモックと同じ（会社に固有の費用と AIO は設定から間に入る）', () => {
  assert.ok(BUILTIN_FRAMES.every(isFrame));
  const { frames } = publicSettings({ frames: [{ id: 'cost', title: '費用', order: 30, big: '$1' }, { id: 'aio', title: 'AIO', order: 80, big: '62' }] });
  assert.deepEqual(collectFrames(BUILTIN_FRAMES, frames).map(f => f.id), ['decide', 'activity', 'x:cost', 'office', 'secretary', 'attention', 'mytasks', 'x:aio', 'deptwork']);
  assert.deepEqual(BUILTIN_FRAMES.filter(f => f.size === 'wide').map(f => f.id), ['office', 'attention', 'deptwork']);
});

test('collectFrames: 妥当でない物は捨てる・同じ id は先の物・設定で隠せる', () => {
  const all = collectFrames(BUILTIN_FRAMES, [{ id: 'decide', title: '乗っ取り' }, { id: '', title: '不正' }, { nope: true }], ['office']);
  assert.equal(all.length, BUILTIN_FRAMES.length - 1);
  assert.equal(all.find(f => f.id === 'decide').title, '決めてほしい事');
  assert.ok(!all.some(f => f.id === 'office'));
});

test('設定の URL は同じ origin の path だけ。枠の中身は決まった形だけを通す', () => {
  assert.equal(samePath('/news/office/?co=a'), '/news/office/?co=a');
  for (const x of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/a b', '', null]) assert.equal(samePath(x), null, String(x));
  const f = frameOf({ id: 'cost', title: '費用', size: 'huge', big: 12, pill: { text: '52%', tone: 'pink' }, rows: [{ text: 'A' }, { nope: 1 }], url: 'https://evil.example', extra: 'x' });
  assert.deepEqual(f, { id: 'x:cost', title: '費用', src: 'plugin', size: 'normal', order: 100, custom: true, url: null, body: { big: '12', pill: { text: '52%', tone: 'muted' }, charts: [], rows: [{ text: 'A', pill: null }], note: null, at: null, href: null } });
  assert.equal(frameOf({ id: 'x' }), null);
});
