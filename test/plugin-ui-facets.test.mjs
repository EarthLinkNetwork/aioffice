// plugin の画面の絞り込みの宣言（docs/design/2026-11-29-mobile-plugin-screens.md の 2-4・2-9）。
// 今のボード（board/logic.ts）の絞り込みを汎用の宣言で書き、同じ課題・同じ選択で、見える札と選択肢の数・並びが同じになることを確かめる。
import { test as t } from 'node:test';
import assert from 'node:assert/strict';
import { COLUMNS, QUICK, emptyFilter, options as boardOptions, visible as boardVisible, toggle as boardToggle, folded as boardFolded } from '../apps/mobile/src/board/logic.ts';
import { folded, options, selectedChips, selectionSize, test, toggle, visible } from '../apps/mobile/src/plugin-ui/facets.ts';

const VIEWER = 'user-me';
// ボードの絞り込みを汎用の宣言で書いた物（plugin が文書に書く形）
const FACETS = [
  { id: 'quick', label: 'すぐ絞る', mode: 'all', options: { kind: 'static', items: [
    { v: 'mine', label: QUICK[0].label, pred: { op: 'viewerIn', field: 'mineUserIds' } },
    { v: 'week', label: QUICK[1].label, pred: { op: 'dateWithin', field: 'due', days: 6, includePast: true, exceptWhen: { field: 'column', value: 'done' } } },
  ] } },
  { id: 'st', label: '状態', mode: 'any', options: { kind: 'static', items: COLUMNS.map(c => ({ v: c.key, label: c.label, pred: { op: 'eq', field: 'column', value: c.key } })) } },
  { id: 'lab', label: 'ラベル', mode: 'any', options: { kind: 'field', field: 'labels', op: 'includes' } },
  { id: 'who', label: '担当', mode: 'any', options: { kind: 'field', field: 'agentName', op: 'eq' } },
];
// 見る人ごとの値（mine）は持たせず、見る人の id の一覧にする（文書は会社ごとの 1 つ）
const toRow = x => ({ ...x, mineUserIds: x.mine ? [VIEWER] : [] });

const NOW = new Date(2026, 10, 29, 10, 0).getTime();
const iso = d => { const x = new Date(NOW + d * 86400000); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const ISSUES = [
  { id: '1', title: 'a', column: 'todo', labels: ['営業'], agentName: '秘書', due: iso(0), mine: true },
  { id: '2', title: 'b', column: 'doing', labels: ['営業', '経理'], agentName: '経理担当', due: iso(6) },
  { id: '3', title: 'c', column: 'review', labels: [], agentName: '秘書', due: iso(7), mine: true },
  { id: '4', title: 'd', column: 'done', labels: ['経理'], agentName: '', due: iso(1) },
  { id: '5', title: 'e', column: 'blocked', labels: ['開発'], agentName: '開発担当', due: iso(-3), mine: true },
  { id: '6', title: 'f', column: 'back', labels: ['開発', '営業'], agentName: '開発担当' },
  { id: '7', title: 'g', column: 'todo', labels: ['総務'], agentName: '総務担当', due: 'bad' },
];
const ROWS = ISSUES.map(toRow);
const CTX = { viewer: VIEWER, now: NOW };

// 選択の組み合わせ（ボードの Filter と汎用の Selection を同じに作る）
const PICKS = [
  [], [['quick', 'mine']], [['quick', 'week']], [['quick', 'mine'], ['quick', 'week']],
  [['st', 'todo'], ['st', 'done']], [['lab', '営業']], [['lab', '営業'], ['lab', '開発']], [['who', '秘書'], ['lab', '営業']],
  [['quick', 'week'], ['st', 'todo'], ['lab', '総務']], [['who', '開発担当'], ['quick', 'mine'], ['st', 'blocked']],
];
const build = pick => pick.reduce(([bf, sel], [g, v]) => [boardToggle(bf, g, v), toggle(sel, g, v)], [emptyFilter(), {}]);

for (const pick of PICKS) {
  t(`ボードと同じ答え: ${JSON.stringify(pick)}`, () => {
    const [bf, sel] = build(pick);
    assert.deepEqual(visible(ROWS, FACETS, sel, CTX).map(r => r.id), boardVisible(ISSUES, bf, NOW).map(x => x.id));
    for (const g of ['quick', 'st', 'lab', 'who']) {
      assert.deepEqual(options(ROWS, FACETS, sel, g, CTX), boardOptions(ISSUES, bf, g, NOW), `種類 ${g}`);
    }
  });
}

t('たたみ方はボードと同じ（6 で「ほか n」）', () => {
  const os = Array.from({ length: 9 }, (_, i) => ({ v: String(i), label: String(i), n: i + 1, on: false }));
  assert.deepEqual(folded(os, false, 6), boardFolded(os, false));
  assert.deepEqual(folded(os, true, 6), boardFolded(os, true));
});

t('見る人が違えば「自分が決める」も違う（文書は 1 つのまま）', () => {
  const sel = { quick: ['mine'] };
  assert.deepEqual(visible(ROWS, FACETS, sel, CTX).map(r => r.id), ['1', '3', '5']);
  assert.deepEqual(visible(ROWS, FACETS, sel, { viewer: 'someone-else', now: NOW }).map(r => r.id), []);
  assert.deepEqual(visible(ROWS, FACETS, sel, { viewer: null, now: NOW }).map(r => r.id), []);
});

t('選んだ物のチップと数', () => {
  const sel = { quick: ['week'], lab: ['営業'] };
  assert.equal(selectionSize(sel), 2);
  assert.deepEqual(selectedChips(ROWS, FACETS, sel), [
    { facet: 'quick', v: 'week', label: '今週が期限' },
    { facet: 'lab', v: '営業', label: '営業' },
  ]);
});

t('知らない述語は当てはまらない扱いで、落ちない', () => {
  const warn = console.warn; let warned = 0; console.warn = () => { warned += 1; };
  try {
    assert.equal(test({ a: 'x' }, { op: 'regex', field: 'a', value: '.*' }, CTX), false);
    assert.equal(warned, 1);
  } finally { console.warn = warn; }
});

t('dateWithin: 過ぎた物を入れない指定・今日から n 日後まで', () => {
  const p = { op: 'dateWithin', field: 'due', days: 2 };
  assert.equal(test({ due: iso(-1) }, p, CTX), false);
  assert.equal(test({ due: iso(0) }, p, CTX), true);
  assert.equal(test({ due: iso(2) }, p, CTX), true);
  assert.equal(test({ due: iso(3) }, p, CTX), false);
  assert.equal(test({ due: iso(-1) }, { ...p, includePast: true }, CTX), true);
});
