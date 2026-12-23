// 「会社」→「業務ルール」: 判断のルールと定期実行の一覧（読むだけ）。題を押すと本文が開く。
import { createElement as h } from 'react';
import { shortDay } from './view-lib.mjs';
import { Muted, Pill, useLoad, waiting } from './parts.mjs';
import { routineRows, whoText } from './rules-lib.mjs';

const card = (...kids) => h('div', { className: 'ac-card' }, ...kids);

const bad = (r, text) => h('div', { key: r.path, className: 'ac-row', 'data-rule': r.path }, h('span', { className: 'ac-t' }, r.path), h(Pill, { pill: { text, tone: 'bad' } }));

export function Rules({ x }) {
  const q = useLoad(() => x.api.rules(), [x.api], 0), rq = useLoad(() => x.api.routines(), [x.api], 0), agents = x.agents.data;
  const rules = q.data, routines = rq.data && routineRows(rq.data, agents);
  return h('div', null,
    card(h('h2', null, `判断のルール${rules ? ` ${rules.length}` : ''}`),
      rules === undefined ? waiting(q)
        : rules === null ? h(Muted, null, 'この会社では、業務ルールの仕組みをまだ始めていません。')
          : !rules.length ? h(Muted, null, 'ルールはまだありません。')
            : rules.map(r => (r.failed ? bad(r, '読めませんでした') : r.broken ? bad(r, '読めない形')
              : h('details', { key: r.path, 'data-rule': r.path }, h('summary', { className: 'ac-row', style: { cursor: 'pointer' } },
                h('span', { className: 'ac-t' }, r.title), h('span', { className: 'ac-when' }, whoText(r, agents)), h(Pill, { pill: r.always ? { text: '毎回守る', tone: 'ok' } : { text: '要る時に読む', tone: 'muted' } }), h('span', { className: 'ac-when' }, '本文 ▾')),
              h('p', { className: 'ac-text' }, r.body)))),
      rules ? h(Muted, null, 'この画面は読むだけです。') : null),
    card(h('h2', null, `定期実行${routines ? ` ${routines.length}` : ''}`),
      !routines ? waiting(rq)
        : routines.length ? routines.map(r => h('div', { key: r.id, className: 'ac-row', 'data-routine': r.id }, h('span', { className: 'ac-t', title: r.title }, r.title),
          h('span', { className: 'ac-when' }, `${r.who}${r.at ? `・最後 ${shortDay(r.at)}` : ''}`), h(Pill, { pill: r.on ? { text: '動いている', tone: 'ok' } : { text: '止めている', tone: 'muted' } })))
          : h(Muted, null, '定期実行はありません。')));
}
