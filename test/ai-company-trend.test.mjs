// ダッシュボードの枠の推移のグラフ: 値の形・線・日の選び・表
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./fixtures/react-alias-hooks.mjs', import.meta.url);
const R = await import('./fixtures/mini-react.mjs');
const { chartOf, frameBody, SETTINGS_SCHEMA } = await import('../plugins/ai-company/src/settings.mjs');
const { Trend, pathOf, rangeOf } = await import('../plugins/ai-company/src/trend.mjs');
const RAW = { title: '本数', unit: '本', good: 'up', labels: ['1/1', '1/2', '1/3'], series: [{ name: '実績', points: [1, null, 3] }], base: { label: '始め', value: 2 } };

test('chartOf: 数でない値は 0 にせず null。空・題なし・値なしは出さない。線は 2 本・グラフは 2 つまで', () => {
  assert.deepEqual(chartOf({ ...RAW, series: [{ name: 'a', points: ['1', NaN, 3] }] }).series[0].points, [null, null, 3]);
  for (const bad of [null, { ...RAW, title: '' }, { ...RAW, labels: [] }, { ...RAW, series: [{ name: 'a', points: [null] }] }]) assert.equal(chartOf(bad), null);
  assert.equal(chartOf({ ...RAW, series: Array(5).fill(RAW.series[0]) }).series.length, 2);
  assert.equal(frameBody({ charts: Array(5).fill(RAW) }).charts.length, 2);
  assert.deepEqual(frameBody({}).charts, []);
  assert.ok(SETTINGS_SCHEMA.properties.frames.items.properties.charts);
});

test('chartOf: 長すぎる時は新しい方を残し、日と値の組がずれない', () => {
  const n = 130, c = chartOf({ ...RAW, labels: Array.from({ length: n }, (_, i) => `d${i}`), series: [{ name: 'a', points: Array.from({ length: n }, (_, i) => i) }] });
  assert.deepEqual([c.labels.length, c.labels[0], c.series[0].points[0], c.labels.at(-1), c.series[0].points.at(-1)], [120, 'd10', 10, 'd129', 129]);
});

test('線: 値の無い日で切れ、つなげて作らない。全部同じ値でも割り算が壊れない', () => {
  const c = chartOf(RAW), d = pathOf(c.series[0].points, rangeOf(c));
  assert.equal((d.match(/M/g) || []).length, 2); assert.doesNotMatch(d, /NaN|Infinity/);
  const zero = chartOf({ ...RAW, base: null, series: [{ name: 'a', points: [0, 0, 0] }] });
  assert.doesNotMatch(pathOf(zero.series[0].points, rangeOf(zero)), /NaN|Infinity/);
  assert.equal(rangeOf(chartOf({ ...RAW, base: null, series: [{ name: 'a', points: [50, 60, 55] }] })).lo, 45);
});

test('画面: 初めは最後の日の値。矢印で前の日に移り、値の無い日は「—」。表に全部の日が出る', async () => {
  const root = R.render(R.createElement(Trend, { chart: chartOf(RAW) })); await R.settle(5);
  const key = () => R.text(R.find(root.tree, n => n.props?.className === 'ac-trend-key')), svg = () => R.find(root.tree, n => n.type === 'svg');
  assert.match(key(), /1\/3実績 3本始め 2本/);
  svg().props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} }); await R.settle(5);
  assert.match(key(), /1\/2実績 —/);
  svg().props.onMouseMove({ clientX: 0, currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 100 }) } }); await R.settle(5);
  assert.match(key(), /1\/1実績 1本/);
  assert.equal(R.findAll(root.tree, n => n.type === 'tr').length, 4);
  root.update(null);
});
