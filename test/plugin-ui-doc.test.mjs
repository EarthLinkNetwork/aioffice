// plugin の画面の文書の読み取りと kanban・list・sheet の形（docs/design/2026-11-29-mobile-plugin-screens.md の 2-4・2-6・2-9）。
// 今のボードを文書で書き、同じ課題・同じ選択で、列・列の頭の数・list のまとまり・状態を変える選択肢が今のボードと同じになることを確かめる。
import { test as t } from 'node:test';
import assert from 'node:assert/strict';
import { COLUMNS, QUICK, columns, columnCount, emptyFilter, listGroups as boardListGroups, moveStep, statusOptions, statusTitle, toggle as boardToggle, visible as boardVisible } from '../apps/mobile/src/board/logic.ts';
import { toggle } from '../apps/mobile/src/plugin-ui/facets.ts';
import { groupColumns, listGroups, parseDoc, sheetOptions, sheetStep, sheetTitle } from '../apps/mobile/src/plugin-ui/doc.ts';

const VIEWER = 'user-me';
const FACETS = [
  { id: 'quick', label: 'すぐ絞る', mode: 'all', options: { kind: 'static', items: [
    { v: 'mine', label: QUICK[0].label, pred: { op: 'viewerIn', field: 'mineUserIds' } },
    { v: 'week', label: QUICK[1].label, pred: { op: 'dateWithin', field: 'due', days: 6, includePast: true, exceptWhen: { field: 'column', value: 'done' } } },
  ] } },
  { id: 'st', label: '状態', mode: 'any', options: { kind: 'static', items: COLUMNS.map(c => ({ v: c.key, label: c.label, pred: { op: 'eq', field: 'column', value: c.key } })) } },
  { id: 'lab', label: 'ラベル', mode: 'any', options: { kind: 'field', field: 'labels', op: 'includes' } },
  { id: 'who', label: '担当', mode: 'any', options: { kind: 'field', field: 'agentName', op: 'eq' } },
];
// ボードの画面の文書（plugin が置く形）
const BOARD_DOC = {
  tab: { label: 'ボード' },
  screens: [{ id: 'board', title: 'タスクボード', components: [
    { type: 'kanban', groupBy: 'column', groupsFacet: 'st', sortBy: { field: 'updatedAt', dir: 'desc' }, facets: FACETS,
      groups: COLUMNS.map(c => ({ v: c.key, label: c.label, ...(c.key === 'done' ? { countSuffix: '・直近 7 日' } : {}) })) },
    { type: 'sheet', field: 'column', title: '状態を変える（今は {current}）', currentNote: '今の状態', unchangedToast: '状態は変わっていません',
      options: COLUMNS.map(c => ({ v: c.key, label: c.label, ...(c.key === 'back' ? { note: '未着手＋差し戻しのラベル' } : {}) })) },
  ] }],
};

const NOW = new Date(2026, 10, 29, 10, 0).getTime();
const iso = d => { const x = new Date(NOW + d * 86400000); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const at = h => new Date(NOW - h * 3600000).toISOString();
const ISSUES = [
  { id: '1', title: 'a', column: 'todo', labels: ['営業'], agentName: '秘書', due: iso(0), mine: true, updatedAt: at(5) },
  { id: '2', title: 'b', column: 'doing', labels: ['営業', '経理'], agentName: '経理担当', due: iso(6), updatedAt: at(1) },
  { id: '3', title: 'c', column: 'review', labels: [], agentName: '秘書', due: iso(7), mine: true, updatedAt: at(2) },
  { id: '4', title: 'd', column: 'done', labels: ['経理'], agentName: '', due: iso(1), updatedAt: at(9) },
  { id: '5', title: 'e', column: 'blocked', labels: ['開発'], agentName: '開発担当', due: iso(-3), mine: true },
  { id: '6', title: 'f', column: 'back', labels: ['開発', '営業'], agentName: '開発担当', updatedAt: at(3) },
  { id: '7', title: 'g', column: 'todo', labels: ['総務'], agentName: '総務担当', due: 'bad', updatedAt: at(0.5) },
];
const ROWS = ISSUES.map(x => ({ ...x, mineUserIds: x.mine ? [VIEWER] : [] }));
const CTX = { viewer: VIEWER, now: NOW };

const parsed = parseDoc(BOARD_DOC, 'aioffice.board');
assert.ok(parsed.ok);
const [KANBAN, SHEET] = parsed.doc.screens[0].components;

const PICKS = [[], [['st', 'todo'], ['st', 'done']], [['lab', '営業']], [['quick', 'mine']], [['who', '開発担当'], ['st', 'blocked']]];
for (const pick of PICKS) {
  t(`列とまとまりがボードと同じ: ${JSON.stringify(pick)}`, () => {
    const [bf, sel] = pick.reduce(([b, s], [g, v]) => [boardToggle(b, g, v), toggle(s, g, v)], [emptyFilter(), {}]);
    const want = columns(boardVisible(ISSUES, bf, NOW), bf);
    const got = groupColumns(ROWS, KANBAN, sel, CTX);
    const shape = cs => cs.map(c => ({ key: c.v ?? c.key, label: c.label, ids: (c.rows ?? c.issues).map(r => r.id), thin: c.thin }));
    assert.deepEqual(shape(got), shape(want));
    assert.deepEqual(got.map(c => c.countText), want.map(columnCount));
    assert.deepEqual(shape(listGroups(got)), shape(boardListGroups(want)));
  });
}

t('状態を変える選択肢と題がボードと同じ・同じ状態は送らない', () => {
  for (const x of ISSUES) {
    const row = ROWS.find(r => r.id === x.id);
    assert.equal(sheetTitle(row, SHEET), statusTitle(x));
    assert.deepEqual(sheetOptions(row, SHEET).map(o => ({ key: o.v, label: o.label, current: o.current, ...(o.note ? { note: o.note } : {}) })), statusOptions(x));
    for (const c of COLUMNS) assert.deepEqual(sheetStep(row, SHEET, c.key), moveStep(x, c.key));
  }
});

t('知らない部品はその部品だけ fallback の文にする', () => {
  const p = parseDoc({ screens: [{ id: 's', title: 'x', components: [{ type: 'chart3d', fallback: '新しいアプリで見られます' }, { type: 'list', groupBy: 'a', groups: [], facets: [] }] }] }, 'k');
  assert.ok(p.ok);
  assert.deepEqual(p.doc.screens[0].components.map(c => c.type), ['unsupported', 'list']);
  assert.equal(p.doc.screens[0].components[0].fallback, '新しいアプリで見られます');
});

t('アプリより新しい文書は更新を促す・壊れた文書は落とさない', () => {
  assert.deepEqual(parseDoc({ minAppVersion: 9, screens: [] }, 'k'), { ok: false, reason: 'needs-update', fallback: 'この画面を見るにはアプリの更新が要ります' });
  assert.equal(parseDoc({ minAppVersion: 9, fallback: 'Web で開いてください', screens: [] }, 'k').fallback, 'Web で開いてください');
  assert.equal(parseDoc(null, 'k').reason, 'bad-doc');
  assert.equal(parseDoc({ screens: 'x' }, 'k').reason, 'bad-doc');
});

t('中核のタブの名前は使わせない', () => {
  assert.equal(parseDoc({ tab: { label: '受信箱' }, screens: [] }, 'k').reason, 'reserved-tab');
  assert.equal(parseDoc({ tab: { label: '会社の設定' }, screens: [] }, 'k').reason, 'reserved-tab');
  assert.deepEqual(parseDoc({ tab: { label: '在庫' }, screens: [] }, 'k').doc.tab, { label: '在庫' });
});

// タブの決め方（2-6・2-8）: タブは 5 つのまま・ボードの位置に出す
import { slotOf, tabsFor } from '../apps/mobile/src/plugin-ui/tabs.ts';
const D = (pluginKey, label) => ({ pluginKey, tab: label ? { label } : null, screens: [{ id: 's', title: 't', components: [] }] });
t('plugin の画面が無ければタブは今のまま', () => {
  assert.deepEqual(tabsFor(slotOf([])).map(x => x.id), ['inbox', 'secretary', 'board', 'daily', 'company']);
  assert.deepEqual(slotOf([D('a', null)]), { kind: 'none' }); // タブの無い文書はタブにしない
});
t('plugin の画面があればボードの位置を「その他」にし、ボードと画面を並べる', () => {
  const s = slotOf([D('sample.screen', '備品')]);
  assert.deepEqual(s, { kind: 'more', items: [{ kind: 'core', id: 'board', label: 'ボード' }, { kind: 'plugin', pluginKey: 'sample.screen', label: '備品' }] });
  assert.deepEqual(tabsFor(s).map(x => x.label).length, 5);
  assert.equal(tabsFor(s)[2].label, 'その他');
});
t('ボードが plugin に移った後、画面が 1 つならそのタブ・2 つ以上なら「その他」', () => {
  assert.deepEqual(slotOf([D('aioffice.board', 'ボード')]), { kind: 'single', pluginKey: 'aioffice.board', label: 'ボード' });
  assert.equal(tabsFor(slotOf([D('aioffice.board', 'ボード')]))[2].id, 'plugin');
  assert.equal(slotOf([D('aioffice.board', 'ボード'), D('x', '在庫')]).kind, 'more');
});

// 独立レビュー（PR #249）の差し戻し: 形の崩れた部品で落とさない・送ってよい操作・中核の名前・道と画面の形
import { canSendFromApp, groupColumns as gc2, reservedTab } from '../apps/mobile/src/plugin-ui/doc.ts';
import { options as facetOptions } from '../apps/mobile/src/plugin-ui/facets.ts';
import { fitsSlot } from '../apps/mobile/src/plugin-ui/tabs.ts';
const comps = raw => { const p = parseDoc({ tab: { label: '在庫' }, screens: [{ id: 's', title: 't', components: raw }] }, 'k'); assert.ok(p.ok); return p.doc.screens[0].components; };
t('形の崩れた kanban・絞り込み・sheet はその部品だけ fallback にし、描く計算が落ちない', () => {
  const bad = [
    { type: 'kanban', groupBy: 'x' }, // groups が無い
    { type: 'kanban', groupBy: 'x', groups: [], facets: [{ id: 'q', label: 'q', mode: 'any', options: { kind: 'static', items: [{ v: 'a', label: 'a' }] } }] }, // pred が無い
    { type: 'list', groupBy: 'x', groups: [{ v: 1, label: 'a' }] }, // v が文字でない
    { type: 'sheet', field: 'x' }, // title・options が無い
    { type: 'kanban', groupBy: 'x', groups: [], card: { meta: 'x' } }, // card の title が無い
  ];
  const cs = comps(bad);
  assert.deepEqual(cs.map(c => c.type), ['unsupported', 'unsupported', 'unsupported', 'unsupported', 'unsupported']);
  assert.equal(cs[0].fallback, 'この部品は読めませんでした');
  // 正しい形は通り、facets の無い kanban も計算できる
  const [ok] = comps([{ type: 'kanban', groupBy: 'x', groups: [{ v: 'a', label: 'A' }] }]);
  assert.equal(ok.type, 'kanban');
  assert.deepEqual(gc2([{ id: '1', x: 'a' }], ok, {}, CTX).map(c => c.rows.length), [1]);
  assert.doesNotThrow(() => KANBAN.facets.forEach(f => facetOptions([], KANBAN.facets, {}, f.id, CTX)));
});
t('送ってよい操作は internal と宣言した物だけ・宣言が無ければ irreversible', () => {
  const [a, b, c] = comps([
    { type: 'sheet', field: 'x', title: 't', options: [] },
    { type: 'sheet', field: 'x', title: 't', options: [], risk: 'internal' },
    { type: 'sheet', field: 'x', title: 't', options: [], risk: 'nonsense' },
  ]);
  assert.equal(a.risk, 'irreversible');
  assert.equal(canSendFromApp(a), false);
  assert.equal(canSendFromApp(b), true);
  assert.equal(c.risk, 'irreversible');
});
t('中核の名前: 同じ名前と 2 文字以上の名前を含む名前は断り、1 文字の「号」は同じ時だけ', () => {
  assert.equal(reservedTab('号'), true);
  assert.equal(reservedTab('番号表'), false);
  assert.equal(reservedTab('会社の設定'), true);
  assert.equal(reservedTab('その他の物'), true);
});
t('今の道が画面の形に合わない時を見分ける（空の画面に取り残さない）', () => {
  const one = [D('sample.screen', '備品')]; // ボード + 備品 = その他
  assert.equal(fitsSlot([{ name: 'more' }], one), true);
  assert.equal(fitsSlot([{ name: 'more' }], []), false);
  assert.equal(fitsSlot([{ name: 'more' }, { name: 'pscreen', pluginKey: 'sample.screen' }], one), true);
  assert.equal(fitsSlot([{ name: 'more' }, { name: 'pscreen', pluginKey: 'gone' }], one), false);
  assert.equal(fitsSlot([{ name: 'plugin' }], [D('aioffice.board', 'ボード')]), true);
  assert.equal(fitsSlot([{ name: 'plugin' }], one), false);
  assert.equal(fitsSlot([{ name: 'inbox' }, { name: 'card' }], []), true);
});
