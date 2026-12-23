// 枠の中の推移のグラフ（折れ線・線は 2 本まで・軸は 1 つ）。値は設定か口から来る（settings.mjs の chartOf が形をそろえる）。
// 線の色は面の白の上で見分けられると確かめた 2 色。名前と値は文字の色で書き、色の印を横に置く。値が無い日は線を切る（つなげて作らない）。
import { createElement as h, useState } from 'react';

const W = 600, H = 120, PAD = 6;
export const SERIES_COLORS = ['#257de0', '#f47230'];
const num = v => (Number.isInteger(v) ? String(v) : String(Math.round(v * 10) / 10));
export const withUnit = (v, unit) => (v === null || v === undefined ? '—' : `${num(v)}${unit}`);

// 縦の範囲。値が上の方に固まる時だけ下を詰める（詰めた時も下端の値を画面に書く）
export function rangeOf(chart) {
  const all = [...chart.series.flatMap(s => s.points), chart.base?.value].filter(v => typeof v === 'number');
  if (!all.length) return null;
  const min = Math.min(...all), max = Math.max(...all);
  const lo = min < 0 ? min : min > max * 0.5 ? Math.floor(min * 0.9) : 0;
  return { lo, hi: max > lo ? max : lo + 1 };
}
const xAt = (i, n) => PAD + (n > 1 ? (i / (n - 1)) * (W - PAD * 2) : (W - PAD * 2) / 2);
const yAt = (v, r) => PAD + (1 - (v - r.lo) / (r.hi - r.lo)) * (H - PAD * 2);

// 値のある所だけをつなぐ。両隣が無い 1 日だけの値は、点に見えるよう長さ 0 の線にする
export function pathOf(points, r) {
  let d = '', pen = false;
  points.forEach((v, i) => {
    if (typeof v !== 'number') { pen = false; return; }
    const at = `${xAt(i, points.length).toFixed(1)} ${yAt(v, r).toFixed(1)}`;
    d += pen ? `L${at}` : `M${at}L${at}`; pen = true;
  });
  return d;
}

export function Trend({ chart }) {
  const n = chart.labels.length, [at, setAt] = useState(null);
  const r = rangeOf(chart);
  if (!r) return null;
  const i = at === null ? n - 1 : at, move = k => setAt(Math.max(0, Math.min(n - 1, i + k)));
  const onMove = e => { const b = e.currentTarget.getBoundingClientRect(); if (b.width) setAt(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - b.left) / b.width) * (n - 1))))); };
  const line = (key, props) => h('line', { key, vectorEffect: 'non-scaling-stroke', ...props });
  return h('figure', { className: 'ac-trend' },
    h('figcaption', null, chart.title, chart.good ? h('span', { className: 'ac-when' }, chart.good === 'up' ? '（上がるほど良い）' : '（下がるほど良い）') : null),
    h('div', { className: 'ac-trend-key', 'aria-live': 'polite' }, h('span', { className: 'ac-when' }, chart.labels[i]),
      chart.series.map((s, k) => h('span', { key: s.name }, h('i', { style: { background: SERIES_COLORS[k] } }), `${s.name} ${withUnit(s.points[i], chart.unit)}`)),
      chart.base ? h('span', null, h('i', { className: 'dash' }), `${chart.base.label} ${withUnit(chart.base.value, chart.unit)}`) : null),
    h('div', { className: 'ac-trend-plot' },
      h('span', { className: 'hi' }, withUnit(r.hi, chart.unit)), h('span', { className: 'lo' }, withUnit(r.lo, chart.unit)),
      h('svg', {
        viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', tabIndex: 0, 'aria-label': `${chart.title}。${chart.labels[0]} から ${chart.labels[n - 1]} まで。左右の矢印で日を選べます`,
        onMouseMove: onMove, onMouseLeave: () => setAt(null), onBlur: () => setAt(null),
        onKeyDown: e => { const k = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (k) { e.preventDefault(); move(k); } },
      },
      line('lo', { x1: 0, x2: W, y1: H - PAD, y2: H - PAD, stroke: 'var(--line)', strokeWidth: 1 }),
      chart.base ? line('base', { x1: 0, x2: W, y1: yAt(chart.base.value, r), y2: yAt(chart.base.value, r), stroke: 'var(--sub)', strokeWidth: 1, strokeDasharray: '5 4' }) : null,
      at === null ? null : line('at', { x1: xAt(i, n), x2: xAt(i, n), y1: 0, y2: H, stroke: 'var(--sub)', strokeWidth: 1 }),
      chart.series.map((s, k) => h('path', { key: s.name, d: pathOf(s.points, r), fill: 'none', stroke: SERIES_COLORS[k], strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round', vectorEffect: 'non-scaling-stroke' })))),
    h('div', { className: 'ac-trend-x ac-when' }, h('span', null, chart.labels[0]), h('span', null, chart.labels[n - 1])),
    h('details', null, h('summary', null, '数字で見る'), h('div', { className: 'ac-trend-tbl' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, '日'), chart.series.map(s => h('th', { key: s.name }, s.name)))),
      h('tbody', null, chart.labels.map((l, k) => h('tr', { key: l + k }, h('td', null, l), chart.series.map(s => h('td', { key: s.name }, withUnit(s.points[k], chart.unit))))))))));
}
