// ダッシュボード: 枠（frames.mjs の記述子）を並べ、枠ごとに中身を出す。並びと形はモック v2。
import { createElement as h, useState } from 'react';
import { Scene } from '../../office/src/ui.mjs';
import { canOn } from '../../tasks/src/ui/parts.mjs';
import { newOpId } from '../../tasks/src/ui/view-lib.mjs';
import { collectFrames, BUILTIN_FRAMES } from './frames.mjs';
import { frameBody } from './settings.mjs';
import { quickText } from './detail-lib.mjs';
import { activityOf, deptRows, dueRows, shortDay, talkList, todayRows } from './view-lib.mjs';
import { Btn, Muted, Pill, t, useLoad, waiting } from './parts.mjs';
import { Trend } from './trend.mjs';

const SHOWN = 4, DEPTS = 7;
const more = (n, shown, unit = '件') => (n > shown ? h('div', { className: 'ac-when' }, `ほか ${n - shown} ${unit}`) : null);

function Decide({ x }) {
  const q = x.decide;
  if (q.data === undefined) return waiting(q);
  const by = q.data.rows.reduce((m, r) => ({ ...m, [r.label]: (m[r.label] || 0) + 1 }), {});
  return h('div', null,
    h('div', { className: 'ac-big', 'data-decide-count': q.data.rows.length }, `${q.data.rows.length}${q.data.partial ? ' 以上' : ''}`),
    h('div', { className: 'ac-pills', style: { marginBottom: 6 } }, Object.entries(by).map(([k, n]) => h(Pill, { key: k, pill: { text: `${k} ${n}`, tone: 'warn' } }))),
    q.data.questions ? null : h(Muted, null, 'この版の Paperclip では、問いを数えられません（承認と判断だけ）。'),
    h(Btn, { primary: true, onClick: () => x.open('inbox') }, '受信箱を開く'));
}

function Activity({ x }) {
  if (x.agents.data === undefined) return waiting(x.agents);
  const a = activityOf(x.agents.data);
  return h('div', null,
    h('div', { className: 'ac-big' }, `${a.ok} / ${a.total}`),
    h('div', { className: 'ac-pills' }, h(Pill, { pill: { text: `止まり ${a.stopped}`, tone: a.stopped ? 'bad' : 'ok' } }), h(Pill, { pill: { text: `作業中 ${a.running}`, tone: 'muted' } })));
}

function OfficeMini({ x }) {
  const url = x.settings.officeUrl;
  const body = url ? h('iframe', { src: url, title: 'AI オフィス（縮小）', tabIndex: -1, 'aria-hidden': 'true', loading: 'lazy' })
    : x.agents.data === undefined ? waiting(x.agents)
      : h(Scene, { agents: x.agents.data, launcher: null, t, lang: 'ja', onRoom: () => {}, onAgent: () => {} });
  return h('div', { className: 'ac-office' }, body, h('button', { type: 'button', 'aria-label': 'AI オフィスを開く', title: 'AI オフィスを開く', onClick: () => x.open('office') }));
}

function Talks({ x }) {
  const s = x.secretary;
  if (s.data === undefined) return waiting(s);
  if (!s.data?.id) return h(Muted, null, s.data === null ? 'タスクボードの plugin が入っていないので、秘書の相手が決まりません。' : '秘書の担当が設定されていません（タスクボードの設定 secretaryAgentId）。');
  if (x.talks.data === undefined) return waiting(x.talks);
  const list = talkList(x.talks.data, { secretaryId: s.data.id, dailyTitle: s.data.dailyTitle, me: x.me?.id });
  return h('div', null,
    list.length ? list.slice(0, SHOWN).map(r => h('div', { key: r.id, className: 'ac-row' },
      h('button', { type: 'button', className: 'ac-t', title: r.title, onClick: () => x.open('secretary', r.id) }, r.title),
      h('span', { className: 'ac-when' }, `${shortDay(r.at)} · ${r.replied ? '返事あり' : '返事待ち'}`))) : h(Muted, null, 'まだ話はありません。'),
    h('div', { style: { marginTop: 6 } }, h(Btn, { onClick: () => x.open('secretary') }, '秘書を開く')));
}

// 要約 → 決めてほしい事（期限の来たタスク・承認・判断・問い）→ 詳細（押すと受信箱・タスクボード）
function Attention({ x }) {
  const [err, setErr] = useState(null);
  if (x.decide.data === undefined) return waiting(x.decide);
  const due = x.today.data ? dueRows(x.today.data, x.me?.id) : [], asks = x.decide.data.rows;
  const cards = Object.fromEntries((x.approvals.data || []).map(a => [String(a.id), a]));
  // その場で承認できるのは、中身の全部をこの行に出せる社内の承認だけ（quickText）。ほかは、中身を読む受信箱へ
  const quick = r => (r.kind === 'approval' ? quickText(cards[r.id]) : null);
  const act = async f => { setErr(null); await f(); };
  const shownDue = due.slice(0, 3), shownAsk = asks.slice(0, SHOWN);
  return h('div', null,
    h('p', { style: { margin: '0 0 4px' } }, asks.length || due.length ? `決めてほしい事 ${asks.length} 件・期限の来たタスク ${due.length} 件` : '今、あなたの番の物はありません。'),
    shownDue.map(r => h('div', { key: `d:${r.id}`, className: 'ac-row' }, h(Pill, { pill: { text: '期限', tone: r.pill.tone } }),
      h('button', { type: 'button', className: 'ac-t', title: r.title, onClick: () => x.open('taskboard') }, `${r.title}${r.item.dueDate ? `（${shortDay(`${r.item.dueDate}T12:00:00+09:00`)} まで）` : ''}`),
      canOn(r.item, 'item_status') ? h(Btn, { primary: true, onError: setErr, onClick: () => act(async () => { await x.api.finishTask(r.id, newOpId(globalThis.crypto)); await x.today.reload(); }) }, 'やった') : null)),
    shownAsk.map(r => h('div', { key: r.key, className: 'ac-row' }, h(Pill, { pill: { text: r.label, tone: 'warn' } }),
      h('button', { type: 'button', className: 'ac-t', title: `${r.title}\n${r.excerpt}`, style: quick(r) ? { whiteSpace: 'normal' } : undefined, onClick: () => x.open('inbox', r.key) }, quick(r) || r.title, !quick(r) && r.excerpt ? h('span', { className: 'ac-when' }, ` — ${r.excerpt}`) : null),
      quick(r) ? h(Btn, { primary: true, onError: setErr, onClick: () => act(async () => { await x.api.base.approve(r.id); await x.decide.reload(); }) }, '承認')
        : h(Btn, { primary: true, onClick: () => x.open('inbox', r.key) }, r.kind === 'issue_thread_interaction' ? '答える' : r.kind === 'decision' ? '決める' : '内容を見る'))),
    err ? h('p', { className: 'ac-err', role: 'alert' }, err) : null,
    more(asks.length + due.length, shownDue.length + shownAsk.length));
}

function MyTasks({ x }) {
  const q = x.today;
  if (q.data === undefined) return waiting(q);
  if (q.data === null) return h(Muted, null, '「予定とタスク」の plugin が入っていません。');
  const rows = todayRows(q.data, x.me?.id);
  return h('div', null,
    rows.length ? rows.slice(0, SHOWN + 1).map(r => h('div', { key: r.id, className: 'ac-row' }, h('button', { type: 'button', className: 'ac-t', title: r.title, onClick: () => x.open('taskboard') }, r.title), h(Pill, { pill: r.pill }))) : h(Muted, null, '今日のタスクはありません。'),
    more(rows.length, SHOWN + 1));
}

function DeptWork({ x }) {
  const a = x.agents, w = x.work;
  if (a.data === undefined) return waiting(a);
  if (w.data === undefined) return waiting(w);
  const rows = deptRows({ agents: a.data, issues: w.data.issues, departments: x.settings.departments, split: true });
  const name = d => (d.members.length === 1 && d.members[0].name === d.name ? d.name : `${d.name}（${d.members.map(m => m.name).join('・')}）`);
  return h('div', null, rows.slice(0, DEPTS).map(d => h('div', { key: d.name, className: 'ac-row' },
    h('button', { type: 'button', className: 'ac-t', title: d.members.map(m => m.name).join('・'), onClick: () => x.open('company') }, name(d)),
    h('span', { className: 'ac-pills' }, h(Pill, { pill: { text: `作業中 ${d.doing}`, tone: d.doing ? 'ok' : 'muted' } }), h(Pill, { pill: { text: `待ち ${d.waiting}`, tone: d.waiting ? 'warn' : 'muted' } })))),
  more(rows.length, DEPTS, x.settings.departments.length ? '部署' : '人'), w.data.partial ? h(Muted, null, '課題が多いので、数えたのは一部です。') : null);
}

// 会社の設定から差し込む枠
function Custom({ frame, x }) {
  const q = useLoad(() => (frame.url ? x.api.frame(frame.url).then(frameBody) : Promise.resolve(frame.body)), [frame.url, JSON.stringify(frame.body), x.api], frame.url ? 300000 : 0);
  if (q.data === undefined) return waiting(q);
  const b = q.data;
  return h('div', null,
    b.big ? h('div', { className: 'ac-big' }, b.big) : null, b.pill ? h(Pill, { pill: b.pill }) : null,
    b.charts.map((c, i) => h(Trend, { key: i, chart: c })),
    b.rows.map((r, i) => h('div', { key: i, className: 'ac-row' }, h('span', { className: 'ac-t', title: r.text }, r.text), h(Pill, { pill: r.pill }))),
    b.note ? h(Muted, null, b.note) : null, b.at ? h('div', { className: 'ac-when' }, `${b.at} の値`) : null,
    b.href ? h('div', { style: { marginTop: 6 } }, h('a', { className: 'ac-btn', href: b.href, target: '_blank', rel: 'noopener' }, '開く ↗')) : null,
    !b.big && !b.charts.length && !b.rows.length && !b.note ? h(Muted, null, 'まだ値が届いていません。') : null);
}

const BODY = { decide: Decide, activity: Activity, office: OfficeMini, secretary: Talks, attention: Attention, mytasks: MyTasks, deptwork: DeptWork };
export function Dashboard({ x }) {
  const frames = collectFrames(BUILTIN_FRAMES, x.settings.frames, x.settings.hiddenFrames);
  return h('div', { className: 'ac-slots' }, frames.map(f => h('section', { key: f.id, className: `ac-slot${f.size === 'wide' ? ' wide' : ''}`, 'data-frame': f.id },
    h('span', { className: 'ac-src' }, f.src || ''), h('h3', null, f.title), h(f.custom ? Custom : BODY[f.id], { frame: f, x }))));
}
