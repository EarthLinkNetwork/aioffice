// タスクの資料: 本人と秘書の話の中で、秘書が書いた「親タスクID：」つきの返信を、そのタスクの中身の板に出す。
// 話の選び方はタスクボードの秘書（board の thread-lib）、資料の決まりはスマホアプリ（apps/mobile/src/chat/desk.ts）をそのまま使う。
// 読むのは板を開いた時だけ（30 秒ごとの読み直しには入れない）。文は文字として出す（HTML にしない）
import { createElement as h, useEffect, useState } from 'react';
import { Button } from '../../../office/src/controls.mjs';
import { loadThreads, threadList } from '../../../board/src/thread-lib.mjs';
import { chatItems } from '../../../board/src/case-lib.mjs';
import { brief, references, parentOf, paper } from '../../../../apps/mobile/src/chat/desk.ts';
import { Go } from './parts.mjs';
import { shortDate } from './view-lib.mjs';
import { canFinish } from './day-model.mjs';
import { jstDate } from '../lib/dates.mjs';

export const TALKS = 6; // 新しく動いた話から読む数

// 本人（me）が作り、秘書が担当する話だけを読む。秘書以外が書いた文・別のタスクの資料は捨てる。1 つでも読めなければ投げる
export async function loadMaterials({ companyId, secretaryId, dailyTitle, me, item, comments, fetchFn = (...a) => fetch(...a) }) {
  if (!secretaryId || !me) return [];
  const talks = threadList(await loadThreads({ companyId, secretaryId, fetchFn }), { secretaryId, myUserId: me, dailyTitle }).slice(0, TALKS);
  const lists = await Promise.all(talks.map(async k => chatItems(await comments(k.id), me)
    .filter(c => c.who === 'agent' && c.agentId === String(secretaryId)).map(c => ({ id: `${k.id}:${c.id}`, role: 'agent', text: c.body, at: c.at || '', talkId: k.id }))));
  return references(lists.flat()).filter(m => parentOf(m, [item])).map(m => ({ id: m.id, talkId: m.talkId, at: m.at, text: m.text, title: brief(m).title }));
}

function Paper({ x, m, item, onFinish }) {
  const t = x.t; const [raw, setRaw] = useState(false);
  return h('div', { 'data-paper': m.id },
    h('div', { className: 'aiot-row' }, h('span', { className: 'aiot-seg' }, h(Button, { kind: 'tab', small: true, pressed: !raw, onClick: () => setRaw(false) }, t('tasks_mat_paper')), h(Button, { kind: 'tab', small: true, pressed: raw, 'data-paper-raw': '1', onClick: () => setRaw(true) }, t('tasks_mat_raw'))),
      h(Go, { x, talk: m.talkId }, t('tasks_open_talk'))),
    raw ? h('div', { className: 'aiot-pre' }, m.text)
      : h('div', { className: 'aiot-paper' }, ...paper(m.text).map(([kind, line], i) => h('div', { key: i, 'data-line': kind }, kind === 'done' || kind === 'todo' ? h('span', { role: 'img', 'aria-label': t(`tasks_mat_${kind}`) }, kind === 'done' ? '☑ ' : '☐ ') : null, line))),
    canFinish(item) ? h('div', { className: 'aiot-acts' }, h(Button, { kind: 'primary', 'data-finish': item.id, onClick: onFinish }, t('tasks_mat_finish'))) : null);
}

// item: アプリの形の物（day-model の toItems）
export function Materials({ x, item, onFinish }) {
  const t = x.t;
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let on = true; setData(null);
    loadMaterials({ companyId: x.companyId, secretaryId: x.me.secretaryAgentId, dailyTitle: x.host?.dailyTitle, me: x.me.userId, item, comments: x.comments })
      .then(list => { if (on) setData({ list }); }, () => { if (on) setData({ failed: true }); });
    return () => { on = false; };
  }, [item.id, turn, x.host?.dailyTitle]);
  return h('div', { 'data-materials': data?.list ? String(data.list.length) : data?.failed ? 'failed' : 'loading' }, h('div', { className: 'aiot-dsec' }, t('tasks_mat_h')),
    !data ? h('div', { className: 'aiot-muted' }, t('loading'))
      : data.failed ? h('div', { className: 'aiot-err', role: 'alert' }, t('tasks_mat_err'), ' ', h(Button, { kind: 'linkish', 'data-mat-retry': '1', onClick: () => setTurn(n => n + 1) }, t('retry')))
        : !data.list.length ? h('div', { className: 'aiot-muted' }, t('tasks_mat_none'))
          : data.list.map(m => h('div', { key: m.id, className: 'aiot-note', 'data-material': m.id },
            h('div', { className: 'aiot-case-h' }, h('span', null, m.title, h('span', { className: 'aiot-muted' }, m.at ? ` ${shortDate(jstDate(m.at))}` : '')),
              h(Button, { small: true, 'aria-expanded': open === m.id ? 'true' : 'false', onClick: () => setOpen(o => (o === m.id ? null : m.id)) }, t(open === m.id ? 'tasks_mat_fold' : 'tasks_mat_open'))),
            open === m.id ? h(Paper, { x, m, item, onFinish }) : null)));
}
