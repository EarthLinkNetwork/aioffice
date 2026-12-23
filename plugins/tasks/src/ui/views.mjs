// 「予定とタスク」の右の中身: リスト・カンバン・カレンダー・今日・しまった物。
// 計算は view-lib（lib の木・完了率・升目・絞り込み）。読み書きは呼ぶ側（page.mjs）の x.act を通る。JSX を使わず createElement で書く
import { createElement as h, useState } from 'react';
import { Button } from '../../../office/src/controls.mjs';
import { Rate, StatusPick, PriorityPick, Due, DueCell, Tag, SharePill, Dot, KANBAN_STATUSES, canOn, weekdaysOf } from './parts.mjs';
import { fill, rateParts, calendarFrame, entryTone, eventTimes, shortDate } from './view-lib.mjs';
import { jstDate, jstTime } from '../lib/dates.mjs';

const personName = (x, id) => (id ? (x.nameOf(id) || id) : null);
const ROW_DRAG = 'application/x-tasks-row';

// 担当の部品（人は名簿から・AI の担当は「AI の担当に渡す」の組）
function AssigneePick({ x, item, project }) {
  const t = x.t;
  if (item.kind === 'event') return h('span', { className: 'aiot-muted' }, '—');
  const ho = item.handoff && ['claimed', 'open'].includes(item.handoff.state) ? item.handoff : null;
  const shown = ho ? h('span', null, item.handoff.agentName || t('tasks_ai_agent'), h('span', { className: 'aiot-muted' }, ` ${t('tasks_ai_mark')}`))
    : item.assigneeUserId ? fill(t('tasks_person'), { name: item.assigneeName || personName(x, item.assigneeUserId) }) : h('span', { className: 'aiot-muted' }, t('tasks_no_assignee'));
  if (!canOn(item, 'assign_user', project?.role) || ho) return h('span', null, shown);
  const sees = new Set((project?.audience || []).map(a => a.userId));
  return h('select', { className: 'aiot-in', value: item.assigneeUserId || '', 'aria-label': t('tasks_change_assignee'), 'data-assignee-pick': item.id,
    onChange: e => { const v = e.target.value; if (v.startsWith('agent:')) x.act.handoff(item, v.slice(6)); else x.act.patch(item, { assigneeUserId: v || null }); } },
  h('option', { value: '' }, t('tasks_no_assignee')),
  ...x.roster.map(p => h('option', { key: p.userId, value: p.userId }, fill(t('tasks_person'), { name: p.name }), sees.has(p.userId) ? '' : ` ${t('tasks_cannot_see_yet')}`)),
  canOn(item, 'handoff_ai', project?.role) && x.agents.length ? h('optgroup', { label: t('tasks_hand_to_ai') }, ...x.agents.map(a => h('option', { key: a.id, value: `agent:${a.id}` }, a.name))) : null);
}

function LabelCell({ x, item, project }) {
  const t = x.t;
  const edit = canOn(item, 'label_toggle', project?.role);
  const own = (item.labelIds || []).map(id => x.labelsById.get(id)).filter(Boolean);
  const pool = (x.ownerLabels(project?.ownerUserId) || []).filter(l => !(item.labelIds || []).includes(l.id));
  const set = ids => x.act.patch(item, { labelIds: ids });
  return h('div', { className: 'aiot-lbs' }, ...own.map(l => h(Tag, { key: l.id, t, label: l, onRemove: edit ? () => set((item.labelIds || []).filter(i => i !== l.id)) : null })),
    edit && pool.length ? h('select', { className: 'aiot-lbadd', value: '', 'aria-label': t('tasks_label_add'), onChange: e => e.target.value && set([...(item.labelIds || []), e.target.value]) },
      h('option', { value: '' }, '+'), ...pool.map(l => h('option', { key: l.id, value: l.id }, l.name))) : null);
}

function HandoffMark({ x, item }) {
  const ho = item.handoff;
  if (!ho || !['claimed', 'open'].includes(ho.state)) return null;
  return h('span', null, h('span', { className: 'aiot-dele' }, x.t('tasks_handoff_on')), ho.issueLinkable && ho.issueId ? h('a', { className: 'aio-link aiot-muted', href: x.issueHref(ho.issueId), style: { marginLeft: 4 } }, x.t('tasks_handoff_issue')) : null);
}

// 行の下に出す帯（子が全部終わった親・親は完了で子が残る・担当が終えた）
function rowHints(x, item, progress, pad, project) {
  const t = x.t; const out = [];
  const st = canOn(item, 'item_status', project?.role);
  if (progress?.askComplete && !x.later.has(item.id)) out.push(h('div', { key: 'ask', className: 'aiot-hint', style: { paddingLeft: pad }, 'data-ask-complete': item.id }, t('tasks_ask_complete'),
    st ? h(Button, { kind: 'primary', small: true, onClick: () => x.act.patch(item, { status: 'done' }) }, t('tasks_do_complete')) : null,
    st ? h(Button, { small: true, onClick: () => x.act.later(item.id) }, t('tasks_not_yet')) : null, h('span', { className: 'aiot-muted' }, t('tasks_not_auto'))));
  if (progress?.parentDoneOpen > 0) out.push(h('div', { key: 'left', className: 'aiot-hint', 'data-kind': 'warn', style: { paddingLeft: pad }, 'data-parent-done-open': item.id }, fill(t('tasks_parent_done_open'), { n: progress.parentDoneOpen }),
    h('span', { className: 'aiot-muted' }, fill(t('tasks_parent_done_bar'), { rate: fill(t('tasks_rate'), { m: progress.done, n: progress.total, pct: progress.percent ?? 0 }) }))));
  const ho = item.handoff;
  if (ho && ho.state === 'finished' && !ho.seenAt && item.kind === 'task' && !['done', 'cancelled'].includes(item.status) && !x.later.has(`h:${item.id}`)) out.push(h('div', { key: 'ai', className: 'aiot-hint', 'data-kind': 'ai', style: { paddingLeft: pad }, 'data-handoff-done': item.id },
    t('tasks_handoff_finished'), st ? h(Button, { kind: 'primary', small: true, onClick: () => x.act.handoffSeen(item, true) }, t('tasks_do_complete')) : null,
    st ? h(Button, { small: true, onClick: () => x.act.handoffSeen(item, false) }, t('tasks_not_yet')) : null, h('span', { className: 'aiot-muted' }, t('tasks_not_auto'))));
  return out;
}

function ListRow({ x, row }) {
  const t = x.t; const { item, depth, hasChildren, open } = row;
  const project = x.projectsById.get(item.projectId);
  const pad = (depth - 1) * 22;
  const editable = canOn(item, 'item_edit', project?.role);
  const tog = hasChildren ? h('button', { type: 'button', className: 'aiot-tg', 'aria-label': t(open ? 'tasks_close_row' : 'tasks_open_row'), 'aria-expanded': open ? 'true' : 'false', 'data-toggle': item.id, onClick: () => x.toggle(item.id) }, open ? '▼' : '▶') : h('span', { className: 'aiot-tg' });
  // まとめて変える印は、何か変えられる物だけに出す（見るだけの物には出さない）
  const check = editable || canOn(item, 'item_status', project?.role) ? h('input', { type: 'checkbox', checked: x.sel.has(item.id), 'aria-label': t('tasks_select'), 'data-select': item.id, onChange: e => x.select(item.id, e.target.checked) }) : h('span', { style: { width: 13, flex: '0 0 13px' } });
  const rate = item.kind === 'event' ? h('span', { className: 'aiot-muted' }, t('tasks_event_not_counted'))
    : rateParts(row.progress) ? h(Rate, { t, progress: row.progress }) : hasChildren ? h('span', { className: 'aiot-muted' }, t('tasks_only_events_below')) : h('span', { className: 'aiot-muted' }, '—');
  // 手で並べる: 並べ替えが「手で並べた順」で、並び順を変えられる物だけ動かせる。落とした先の行の前に置く
  const drag = x.manualSort && editable ? {
    draggable: true,
    onDragStart: e => { e.dataTransfer.setData(ROW_DRAG, item.id); e.dataTransfer.effectAllowed = 'move'; },
    onDragOver: e => { if ([...(e.dataTransfer?.types || [])].includes(ROW_DRAG)) e.preventDefault(); },
    onDrop: e => { const id = e.dataTransfer.getData(ROW_DRAG); if (id) { e.preventDefault(); x.act.reorder(id, item.id); } },
  } : {};
  return h('div', { 'data-row-wrap': item.id },
    h('div', { className: 'aiot-lr', 'data-row': item.id, 'data-depth': String(depth), 'data-dim': row.dim ? 'true' : 'false', ...drag },
      h('div', { className: 'aiot-c1', style: { paddingLeft: pad } }, check, tog,
        h(StatusPick, { t, item, editable: canOn(item, 'item_status', project?.role), onChange: s => x.act.patch(item, { status: s }) }),
        h('span', { className: 'aiot-tw' }, h('button', { type: 'button', className: 'aiot-tt', 'data-st': item.status, 'data-open-item': item.id, onClick: () => x.open(item.id),
          // キーボードで並べる（ドラッグの代わり）: 手で並べた順の時、Alt+↑ / Alt+↓
          ...(x.manualSort && editable ? { 'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown', title: t('tasks_move_keys'), 'data-nudge': item.id, onKeyDown: e => { if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); x.act.nudge(item, e.key === 'ArrowUp' ? -1 : 1); } } } : {}) }, item.title),
          item.reminder ? h('span', { className: 'aiot-tag', 'data-remind': item.id }, item.reminder.remindAt ? fill(t('tasks_remind_mark'), { when: `${shortDate(jstDate(item.reminder.remindAt))} ${jstTime(item.reminder.remindAt) || ''}`.trim() }) : fill(t('tasks_remind_mark_before'), { n: item.reminder.minutesBefore })) : null,
          item.recur ? h('span', { className: 'aiot-tag' }, t(`tasks_recur_${item.recur.freq}`)) : null,
          item.kind === 'event' && item.location ? h('span', { className: 'aiot-muted' }, item.location) : null,
          item.aiHint ? h('span', { className: 'aiot-aihint', title: item.aiHint }, t('tasks_ai_can')) : null,
          h(HandoffMark, { x, item }))),
      h('div', null, rate),
      h('div', null, h(DueCell, { t, item, today: x.today, editable, onChange: v => x.act.patch(item, { dueDate: v }) })),
      h('div', null, h(AssigneePick, { x, item, project })),
      h(LabelCell, { x, item, project }),
      h('div', null, h(PriorityPick, { t, item, editable, onChange: v => x.act.patch(item, { priority: v }) }))),
    ...rowHints(x, item, row.progress, pad + 52, project),
    row.foldedDone ? h('div', { className: 'aiot-fold', style: { paddingLeft: pad + 62 } }, fill(t('tasks_folded'), { n: row.foldedDone }), h(Button, { kind: 'linkish', onClick: () => x.setFoldDone(false) }, t('tasks_unfold'))) : null);
}

// リスト（階層の木）。groups は view-lib の listModel。下に 1 行の手での追加（題だけ・Enter）
export function ListView({ x, groups, multi, canAdd, filtering }) {
  const t = x.t;
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState('task');
  const [date, setDate] = useState(x.today);
  const [time, setTime] = useState('');
  const anyRows = groups.some(g => g.rows.length);
  const allIds = groups.flatMap(g => g.rows.map(r => r.item)).filter(i => { const r = x.projectsById.get(i.projectId)?.role; return canOn(i, 'item_edit', r) || canOn(i, 'item_status', r); }).map(i => i.id);
  const head = h('div', { className: 'aiot-lr', 'data-head': '1' },
    h('div', { className: 'aiot-c1' }, allIds.length ? h('input', { type: 'checkbox', 'aria-label': t('tasks_select_all'), checked: allIds.every(id => x.sel.has(id)), onChange: e => x.selectMany(allIds, e.target.checked) }) : null, t('tasks_col_title')),
    h('div', null, t('tasks_col_rate')), h('div', null, t('tasks_col_due')), h('div', null, t('tasks_col_assignee')), h('div', null, t('tasks_col_labels')), h('div', null, t('tasks_col_priority')));
  const body = groups.flatMap(g => {
    const p = x.projectsById.get(g.projectId);
    if (multi && !g.rows.length && (filtering || !g.total)) return [];
    const out = [];
    if (multi && p) out.push(h('div', { key: `p-${g.projectId}`, className: 'aiot-pjrow', 'data-project-row': g.projectId }, h(Dot, { color: p.color }), p.name, h(Rate, { t, progress: p.progress, leaf: false }), h(SharePill, { t, project: p, userId: x.me.userId })));
    out.push(...g.rows.map(r => h(ListRow, { key: r.item.id, x, row: r })));
    if (g.foldedDone) out.push(h('div', { key: `f-${g.projectId}`, className: 'aiot-fold' }, fill(t('tasks_folded'), { n: g.foldedDone }), h(Button, { kind: 'linkish', onClick: () => x.setFoldDone(false) }, t('tasks_unfold'))));
    return out;
  });
  const add = async () => { const v = title.trim(); if (!v) return; if (await x.act.quickAdd(v, { kind, date, time })) setTitle(''); };
  const evInputs = kind === 'event' ? [h('input', { key: 'd', type: 'date', value: date, className: 'aiot-in', 'aria-label': t('tasks_f_when'), onChange: e => setDate(e.target.value) }),
    h('input', { key: 't', type: 'time', value: time, className: 'aiot-in', 'aria-label': t('tasks_f_from'), onChange: e => setTime(e.target.value) })] : [];
  return h('div', null,
    h('div', { className: 'aiot-list', 'data-list': '1' }, head, ...body,
      !anyRows ? h('div', { className: 'aiot-empty' }, t(filtering ? 'tasks_none_filtered' : 'tasks_none_yet')) : null,
      canAdd ? h('div', { className: 'aiot-add' },
        h('select', { className: 'aiot-in', value: kind, 'aria-label': t('tasks_add_kind'), onChange: e => setKind(e.target.value) }, h('option', { value: 'task' }, t('tasks_kind_task')), h('option', { value: 'event' }, t('tasks_kind_event'))),
        h('input', { type: 'text', value: title, placeholder: t('tasks_quick_add'), 'aria-label': t('tasks_quick_add'), 'data-quick-add': '1', onChange: e => setTitle(e.target.value),
        onKeyDown: e => { if (e.key === 'Enter' && !e.nativeEvent?.isComposing && e.keyCode !== 229) { e.preventDefault(); add(); } } }), ...evInputs, h('span', { className: 'aiot-muted' }, t(x.addsToInbox ? 'tasks_quick_add_inbox' : 'tasks_quick_add_here')))
        : h('div', { className: 'aiot-add aiot-muted' }, t('tasks_view_only_no_add'))));
}

// カンバン（列は状態。札を動かすと状態が変わる）
export function KanbanView({ x, cols }) {
  const t = x.t;
  const [over, setOver] = useState(null);
  const card = c => {
    const { item } = c; const project = x.projectsById.get(item.projectId);
    const mv = canOn(item, 'item_status', project?.role);
    // 同じ列の札の上に落とした時は、手で並べる（並べ替えが「手で並べた順」で、並び順を変えられる時だけ）。ほかは列へ落とす（状態を変える）
    const onCardDrop = e => {
      const id = e.dataTransfer.getData('text/plain'); const dragged = x.itemsById.get(id);
      if (!x.manualSort || !dragged || dragged.status !== item.status || !canOn(dragged, 'item_edit', x.projectsById.get(dragged.projectId)?.role)) return;
      e.preventDefault(); e.stopPropagation(); setOver(null); x.act.reorder(id, item.id);
    };
    return h('div', { key: item.id, className: 'aiot-kc', 'data-card': item.id, 'data-fix': mv ? 'false' : 'true', draggable: mv, onDragStart: e => { e.dataTransfer.setData('text/plain', item.id); e.dataTransfer.effectAllowed = 'move'; }, onDrop: onCardDrop },
      h('div', { className: 'aiot-kc-pa' }, c.parentTitle ? fill(t('tasks_parent_of'), { title: c.parentTitle }) : project?.name || ''),
      h('button', { type: 'button', className: 'aiot-tt', 'data-open-item': item.id, onClick: () => x.open(item.id) }, item.title),
      rateParts(c.progress) ? h('div', null, h(Rate, { t, progress: c.progress, leaf: false })) : null,
      h('div', { className: 'aiot-kc-m' }, h(Due, { t, item, today: x.today }), h('span', { className: 'aiot-muted' }, item.assigneeUserId ? fill(t('tasks_person'), { name: item.assigneeName || personName(x, item.assigneeUserId) }) : t('tasks_no_assignee')), h(HandoffMark, { x, item })),
      h('div', { className: 'aiot-kc-m' }, ...(item.labelIds || []).map(id => x.labelsById.get(id)).filter(Boolean).map(l => h(Tag, { key: l.id, t, label: l })), h(PriorityPick, { t, item, editable: false }),
        mv ? h('select', { className: 'aiot-mv', value: item.status, 'aria-label': t('tasks_change_status'), onChange: e => x.act.patch(item, { status: e.target.value }) }, ...KANBAN_STATUSES.map(s => h('option', { key: s, value: s }, t(`tasks_st_${s}`))))
          : h('span', { className: 'aiot-muted', style: { marginLeft: 'auto' } }, t('tasks_view_only'))));
  };
  return h('div', null, h('div', { className: 'aiot-cols', 'data-kanban': '1' }, ...KANBAN_STATUSES.map(s => h('section', {
    key: s, className: 'aiot-col', 'data-col': s, 'data-over': over === s ? 'true' : 'false', 'aria-label': t(`tasks_st_${s}`),
    onDragOver: e => { e.preventDefault(); if (over !== s) setOver(s); },
    onDragLeave: e => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(o => (o === s ? null : o)); },
    onDrop: e => { e.preventDefault(); setOver(null); x.act.dropStatus(e.dataTransfer.getData('text/plain'), s); },
  }, h('div', { className: 'aiot-ch' }, h('span', null, t(`tasks_st_${s}`)), h('span', null, cols[s].length)), ...(cols[s].length ? cols[s].map(card) : [h('div', { key: 'none', className: 'aiot-muted' }, t('tasks_none'))])))),
  h('p', { className: 'aiot-muted' }, t('tasks_kanban_note')));
}

// カレンダー（月と週）。frame は view-lib の calendarFrame。data は口の calendar の答え（days・undated）
export function CalendarView({ x, mode, date, data, onMode, onShift, onToday }) {
  const t = x.t;
  const [over, setOver] = useState(null);
  const frame = calendarFrame(mode, date);
  const days = data?.days || {};
  const undated = data?.undated || [];
  const wd = weekdaysOf(t);
  const head = [1, 2, 3, 4, 5, 6, 0].map(i => wd[i]);
  const entryBtn = (en, i) => {
    const item = en.item; const project = x.projectsById.get(item.projectId);
    const dr = canOn(item, 'item_edit', project?.role);
    const tone = entryTone(en, x.today);
    // 色だけで分けない: 予定は「予定」、進行中・待ちも状態の語を頭に付ける（遅れ・完了と同じ出し方）
    const stWord = ['doing', 'waiting'].includes(item.status) ? `${t(`tasks_st_${item.status}`)} ` : '';
    const label = en.kind === 'event' ? `${en.allDay ? t('tasks_all_day') : [en.time, en.endTime].filter(Boolean).join('–')} ${item.title}` : `${tone === 'late' ? `${t('tasks_late')} ` : ''}${item.status === 'done' ? `${t('tasks_st_done')} ` : stWord}${en.time ? `${en.time} ` : ''}${item.title}`;
    const full = en.kind === 'event' ? `${t('tasks_cal_event_word')} ${label}` : `${tone !== 'late' && item.status !== 'done' && !stWord ? `${t(`tasks_st_${item.status}`)} ` : ''}${label}`;
    return h('button', { type: 'button', key: `${item.id}-${en.date}-${i}`, className: 'aiot-ev', 'data-tone': tone, 'data-entry': item.id, title: full, 'aria-label': full, draggable: dr,
      onDragStart: e => { e.dataTransfer.setData('text/plain', JSON.stringify({ id: item.id, date: en.date, occurrence: en.occurrence, startsAt: en.startsAt, endsAt: en.endsAt, kind: en.kind })); },
      onClick: () => x.open(item.id) }, label);
  };
  const dropTo = d => ({
    onDragOver: e => { e.preventDefault(); if (over !== d) setOver(d); },
    onDragLeave: e => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(o => (o === d ? null : o)); },
    onDrop: e => { e.preventDefault(); setOver(null); let en = null; try { en = JSON.parse(e.dataTransfer.getData('text/plain')); } catch { en = null; } if (en) x.act.dropDay(en, d); },
  });
  const title = mode === 'week' ? fill(t('tasks_cal_week'), { from: shortDate(frame.from), to: shortDate(frame.to) }) : fill(t('tasks_cal_month'), { y: frame.year, m: frame.month });
  return h('div', null, h('div', { className: 'aiot-calw' },
    h('div', { className: 'aiot-cal', 'data-calendar': mode },
      h('div', { className: 'aiot-calh' },
        h(Button, { small: true, onClick: () => onShift(-1), 'data-cal-prev': '1' }, t('tasks_cal_prev')), h('b', { 'data-cal-title': '1' }, title), h(Button, { small: true, onClick: () => onShift(1), 'data-cal-next': '1' }, t('tasks_cal_next')),
        h(Button, { small: true, onClick: onToday }, t('tasks_cal_today')),
        h('span', { className: 'aiot-seg', style: { marginLeft: 'auto' } }, h(Button, { kind: 'tab', small: true, pressed: mode === 'month', onClick: () => onMode('month'), 'data-cal-mode': 'month' }, t('tasks_cal_m')), h(Button, { kind: 'tab', small: true, pressed: mode === 'week', onClick: () => onMode('week'), 'data-cal-mode': 'week' }, t('tasks_cal_w')))),
      h('div', { className: 'aiot-grid' }, ...head.map((w, i) => h('div', { key: i, className: 'aiot-wd' }, w))),
      h('div', { className: 'aiot-grid', 'data-mode': mode }, ...frame.weeks.flat().map(c => h('div', { key: c.date, className: 'aiot-day', 'data-day': c.date, 'data-out': c.inMonth ? 'false' : 'true', 'data-now': c.date === x.today ? 'true' : 'false', 'data-over': over === c.date ? 'true' : 'false', ...dropTo(c.date) },
        h('span', { className: 'aiot-dn' }, shortDate(c.date), c.date === x.today ? ` ${t('tasks_today_word')}` : ''), ...(days[c.date] || []).map(entryBtn))))),
    h('div', { className: 'aiot-nodue', 'data-undated': String(undated.length) }, h('div', { className: 'aiot-ch' }, h('span', null, t('tasks_no_due')), h('span', null, undated.length)),
      ...(undated.length ? undated.map(item => h('button', { type: 'button', key: item.id, className: 'aiot-ev', 'data-tone': item.status, 'data-entry': item.id, draggable: canOn(item, 'item_edit', x.projectsById.get(item.projectId)?.role),
        onDragStart: e => e.dataTransfer.setData('text/plain', JSON.stringify({ id: item.id, undated: true, kind: 'task' })), onClick: () => x.open(item.id) }, item.title)) : [h('div', { key: 'n', className: 'aiot-muted' }, t('tasks_none'))]),
      h('div', { className: 'aiot-muted', style: { marginTop: 8 } }, t('tasks_undated_note')))),
  h('p', { className: 'aiot-muted' }, t('tasks_cal_note')));
}

function FlatRow({ x, item, time }) {
  const t = x.t; const project = x.projectsById.get(item.projectId);
  return h('div', { className: 'aiot-lr', 'data-flat': '1', 'data-today-row': item.id },
    h('div', { className: 'aiot-c1' }, h(StatusPick, { t, item, editable: canOn(item, 'item_status', project?.role), onChange: s => x.act.patch(item, { status: s }) }),
      h('span', { className: 'aiot-tw' }, h('button', { type: 'button', className: 'aiot-tt', 'data-st': item.status, 'data-open-item': item.id, onClick: () => x.open(item.id) }, item.title),
        h('span', { className: 'aiot-muted' }, project?.name || ''), ...(item.labelIds || []).map(id => x.labelsById.get(id)).filter(Boolean).map(l => h(Tag, { key: l.id, t, label: l })))),
    h('div', null, item.kind === 'task' && rateParts(item.progress) ? h(Rate, { t, progress: item.progress, leaf: false }) : h('span', { className: 'aiot-muted' }, '—')),
    h('div', null, item.kind === 'event' ? h('span', { className: 'aiot-due', 'data-due': 'today' }, time || t('tasks_all_day')) : h(Due, { t, item, today: x.today })),
    h('div', null, item.kind === 'event' ? h('span', { className: 'aiot-muted' }, '—') : item.assigneeUserId ? fill(t('tasks_person'), { name: item.assigneeName || personName(x, item.assigneeUserId) }) : h('span', { className: 'aiot-muted' }, t('tasks_no_assignee'))));
}

// 今日（今日の予定・期日が今日まで・進行中・自分の物）
export function TodayView({ x, data, onRetry }) {
  const t = x.t;
  if (!data) return h('p', { className: 'aiot-muted' }, t('loading'));
  if (data.failed) return h('p', { className: 'aiot-err', role: 'alert', 'data-today-err': '1' }, t('tasks_today_err'), ' ', h(Button, { kind: 'linkish', onClick: onRetry }, t('retry')));
  const groups = [['events', data.events || []], ['due', data.due || []], ['doing', data.doing || []], ['mine', data.mine || []]];
  return h('div', { 'data-today': '1' }, ...groups.map(([k, list]) => h('div', { key: k },
    h('div', { className: 'aiot-sec-h' }, fill(t(`tasks_today_${k}`), { n: list.length })),
    h('div', { className: 'aiot-list' }, ...(list.length ? list.map((e, i) => (k === 'events'
      ? h(FlatRow, { key: `${e.item.id}-${i}`, x, item: e.item, time: e.item.allDay ? null : eventTimes({ ...e.item, startsAt: e.startsAt, endsAt: e.endsAt }) })
      : h(FlatRow, { key: e.id, x, item: e }))) : [h('div', { key: 'n', className: 'aiot-empty' }, t('tasks_none'))])))));
}

// しまった物（戻せる）
export function ArchivedView({ x, data }) {
  const t = x.t;
  if (!data) return h('p', { className: 'aiot-muted' }, t('loading'));
  const rows = [...(data.projects || []).map(p => ({ kind: 'project', id: p.id, name: p.name, at: p.archivedAt, can: p.role === 'owner', p })),
    ...(data.items || []).map(i => ({ kind: i.kind, id: i.id, name: i.title, at: i.archivedAt, can: canOn(i, 'item_archive', x.projectsById.get(i.projectId)?.role), i }))];
  return h('div', null, h('div', { className: 'aiot-list', 'data-archived': String(rows.length) },
    ...(rows.length ? rows.map(r => h('div', { key: `${r.kind}-${r.id}`, className: 'aiot-lr', 'data-flat': '1' },
      h('div', null, h('b', null, r.name)), h('div', { className: 'aiot-muted' }, t(`tasks_kind_${r.kind}`)), h('div', { className: 'aiot-muted' }, r.at ? shortDate(String(r.at).slice(0, 10)) : ''),
      h('div', null, r.can ? h(Button, { small: true, onClick: () => (r.kind === 'project' ? x.act.projectPatch(r.p, { archived: false }) : x.act.patch(r.i, { archived: false })) }, t('tasks_restore')) : null)))
      : [h('div', { key: 'n', className: 'aiot-empty' }, t('tasks_archived_none'))])),
  h('p', { className: 'aiot-muted' }, t('tasks_archived_note')));
}
