// 「予定とタスク」の板: タスクと予定の中身（横から出る板）・公開・AI の担当に渡す前の確かめ・見える人が増える確かめ・
// 「先に公開しますか」・別のプロジェクトへ移す・新しいプロジェクト・名前と色・書き出しと印刷・だれが何をできるか。
// 読み書きは呼ぶ側（page.mjs）の x.act と x.api を通る。見るだけの相手には変える部品を出さない（守りは口の側）
import { createElement as h, useEffect, useRef, useState } from 'react';
import { Button } from '../../../office/src/controls.mjs';
import { Drawer, Modal, Head, Rate, StatusPick, PriorityPick, Due, Tag, SharePill, Dot, canOn, weekdaysOf, CommitDate, WorkMark, Go } from './parts.mjs';
import { CaseFlow } from './case.mjs';
import { Materials } from './materials.mjs';
import { toItems } from './day-model.mjs';
import { workLinksOf, fill, rateParts, eventDate, eventTimes, eventSpan, localOf, isoOfLocal, movePreview, moveTargets, namesOf, exportCsv, CSV_COLUMNS, PERMISSIONS, shortDate } from './view-lib.mjs';
import { jstTime, jstDate } from '../lib/dates.mjs';
import { LIMITS, suggestionHasChange } from '../lib/shape.mjs';
import { can as canByRole } from '../lib/guard.mjs';
import { toChunks } from './api.mjs';

const RECURS = ['', 'daily', 'weekly', 'monthly'];
const when = at => (at ? `${shortDate(jstDate(at))} ${jstTime(at) || ''}` : '');
const kb = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round((n || 0) / 1024))}KB`);

function Field({ k, children }) { return h('div', { className: 'aiot-f' }, h('div', null, k), h('div', null, children)); }

// 題・メモの下書き。口の値が変わっても、手を付けていない時だけ合わせる（書いた文を消さない）
// kept: 保存を断られた・送れなかった。下書きを残し、いまの中身と並べて見せる
function useDraft(id, value) {
  const [text, setText] = useState(value);
  const [kept, setKept] = useState(false);
  const seen = useRef({ id, value });
  useEffect(() => {
    const was = seen.current; seen.current = { id, value };
    setText(cur => (was.id !== id || cur === was.value ? value : cur));
  }, [id, value]);
  return {
    text, setText, kept: kept && text !== value,
    // 送った後: 通ったら口が整えた値に合わせ（その間に書き足していなければ）、断られたら下書きを残す
    settle: (sent, saved) => { setKept(saved == null); if (saved != null) setText(cur => (cur === sent ? saved : cur)); },
    drop: () => { setText(value); setKept(false); },
  };
}
// 保存していない下書きと、いまの中身。ボタンを押す時に欄から出て保存が走らないよう、押す前の移動を止める
function Kept({ t, name, d, now, onSave }) {
  if (!d.kept) return null;
  const stay = e => e.preventDefault();
  return h('div', { className: 'aiot-ro', role: 'status', 'data-kept': name }, h('b', null, t('tasks_kept')),
    h('div', { className: 'aiot-muted' }, t('tasks_kept_now')), h('div', { style: { whiteSpace: 'pre-wrap' }, 'data-kept-now': name }, now || t('tasks_none_short')),
    h('div', { className: 'aiot-row' }, h(Button, { small: true, onMouseDown: stay, onClick: onSave, 'data-kept-save': name }, t('tasks_kept_save')), h(Button, { small: true, onMouseDown: stay, onClick: d.drop, 'data-kept-drop': name }, t('tasks_kept_drop'))));
}

// ── タスク・予定の中身
export function ItemDrawer({ x, detail, extra, onClose }) {
  const t = x.t;
  const item = detail?.item;
  const title = useDraft(item?.id, item?.title || '');
  const note = useDraft(item?.id, item?.note || '');
  const [child, setChild] = useState('');
  const [comment, setComment] = useState('');
  const [mention, setMention] = useState('');
  const [url, setUrl] = useState('');
  const [up, setUp] = useState(null);
  const [draft, setDraft] = useState(null);
  const [consultInfo, setConsultInfo] = useState(null);
  const fileRef = useRef(null);
  if (!detail || !item) return h(Drawer, { t, onClose, 'data-drawer': 'loading' }, h(Head, { t, title: t('loading'), onClose }));
  // 前の工程が済むまで（工程を読み終えるまでも）、中身を開かない
  const shut = x.shut(item);
  if (shut) {
    return h(Drawer, { t, onClose, 'data-drawer': item.id, 'aria-label': item.title }, h(Head, { t, title: item.title, onClose }),
      h('div', { className: 'aiot-ro', 'data-case-shut': item.id }, h('b', null, t(shut)), shut === 'tasks_case_wait' ? ` ${t('tasks_case_wait_long')}` : ''),
      h(Button, { onClick: () => x.open(item.parentId), 'data-open-parent': item.parentId }, t('tasks_case_open_parent')));
  }
  const view = x.book.view(item.id);
  const go = workLinksOf(item.work, x.companyId, x.host?.hasInbox);
  const project = x.projectsById.get(item.projectId);
  const role = item.my?.role || project?.role;
  const ed = canOn(item, 'item_edit', role);
  const st = canOn(item, 'item_status', role);
  const ev = item.kind === 'event';
  const path = [project?.name, ...(detail.ancestors || []).slice().reverse().map(a => a.title)].filter(Boolean).join(' › ');
  const kids = (detail.children || []).filter(c => !c.archivedAt);
  const progress = item.progress;
  const notes = extra?.notes || [];
  const ho = detail.handoff || item.handoff;
  const patch = p => x.act.patch(item, p, { reload: true });
  const save = async (key, d, value) => { const r = await patch({ [key]: value }); d.settle(d.text, r ? r.item?.[key] ?? value : null); };
  const saveTitle = () => (title.text.trim() && title.text.trim() !== item.title ? save('title', title, title.text.trim()) : undefined);
  const saveNote = () => (note.text !== (item.note || '') ? save('note', note, note.text) : undefined);

  // 添付: 700KB ずつ送る。全部届くまで一覧に出ない
  async function sendFile(file) {
    if (!file) return;
    const made = await x.act.write(b => x.api.fileCreate(item.id, { ...b, kind: 'file', name: file.name, mime: file.type || 'application/octet-stream', size: file.size }), { quiet: true });
    const fileId = made?.file?.id;
    if (!fileId) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parts = toChunks(bytes, LIMITS.chunkBytes);
    try {
      for (let i = 0; i < parts.length; i++) { setUp({ k: i, n: parts.length }); await x.api.chunkPut(fileId, i, parts[i]); }
      setUp(null); x.toast(t('tasks_file_done')); x.reloadDetail();
    } catch (err) { setUp(null); x.fail(err); }
  }
  async function openFile(f) {
    if (f.kind === 'url') return;
    try {
      const n = f.chunks || f.chunkTotal || 1; const parts = [];
      for (let i = 0; i < n; i++) { const c = await x.api.chunkGet(f.id, i); parts.push(Uint8Array.from(atob(c.body), ch => ch.charCodeAt(0))); }
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(parts, { type: f.mime || 'application/octet-stream' })); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } catch (err) { x.fail(err); }
  }
  async function consult() {
    const r = await x.act.write(b => x.api.consult(item.id, b), { quiet: true });
    if (!r?.draft) return;
    setConsultInfo({ readers: r.readers || [], keeps: r.keepsAnswer !== false });
    setDraft(typeof r.draft === 'string' ? r.draft : [r.draft.title, r.draft.body || r.draft.text].filter(Boolean).join('\n'));
  }

  const statusRow = ev ? null : h(Field, { k: t('tasks_f_status') }, h(StatusPick, { t, item, editable: st, onChange: s => patch({ status: s }) }),
    progress?.parentDoneOpen > 0 ? h('span', { className: 'aiot-muted' }, ` ${fill(t('tasks_parent_done_open'), { n: progress.parentDoneOpen })}`) : null);
  const recurPick = h('select', { value: item.recur?.freq || '', disabled: !ed, 'aria-label': t('tasks_f_recur'), onChange: e => patch({ recur: e.target.value ? { freq: e.target.value, every: 1, until: null } : null }) },
    ...RECURS.map(r => h('option', { key: r, value: r }, t(r ? `tasks_recur_${r}` : 'tasks_recur_none'))));
  const reminders = (detail.reminders || []).filter(r => !r.removedAt);

  return h(Drawer, { t, onClose, 'data-drawer': item.id, 'data-wide': view ? 'true' : 'false', 'aria-label': item.title },
    h(Head, { t, sub: path, title: h('span', null, ev ? h('span', { className: 'aiot-tag aiot-evk' }, t('tasks_event')) : null, ev ? ' ' : null, item.title), onClose }),
    item.work ? x.planNote : null, item.work ? x.todayNote : null,
    item.work ? h('div', { className: 'aiot-row', 'data-work-links': item.id }, h(WorkMark, { x, item }), go.inbox ? h(Go, { x, inbox: go.inbox }, t('tasks_go_inbox')) : null,
      go.talk ? h(Go, { x, talk: go.talk }, t('tasks_go_talk')) : null, go.issue ? h(Go, { x, issue: go.issue }, t('tasks_go_issue')) : null) : null,
    view ? h(CaseFlow, { x, view, detail, onFile: openFile, onConsult: consult }) : null,
    view && draft != null ? h(ConsultBox, { x, item, draft, setDraft, info: consultInfo }) : null,
    ed ? null : h('div', { className: 'aiot-ro', 'data-view-only': '1' }, fill(t('tasks_ro_project'), { name: project?.ownerName || '' }), st || canOn(item, 'comment_add', role) ? ` ${t('tasks_ro_assignee_can')}` : ''),
    h(Field, { k: t('tasks_f_title') }, ed ? h('input', { type: 'text', value: title.text, style: { width: '100%' }, 'aria-label': t('tasks_f_title'), onChange: e => title.setText(e.target.value), onBlur: saveTitle }) : item.title, h(Kept, { t, name: 'title', d: title, now: item.title, onSave: saveTitle })),
    h(Field, { k: t('tasks_f_note') }, ed ? h('textarea', { value: note.text, 'aria-label': t('tasks_f_note'), onChange: e => note.setText(e.target.value), onBlur: saveNote }) : (item.note || h('span', { className: 'aiot-muted' }, t('tasks_none_short'))), h(Kept, { t, name: 'note', d: note, now: item.note, onSave: saveNote })),
    statusRow,
    ev ? null : h(Field, { k: t('tasks_f_priority') }, h(PriorityPick, { t, item, editable: ed, onChange: v => patch({ priority: v }) })),
    ev ? null : h(Field, { k: t('tasks_f_start') }, ed ? h(CommitDate, { value: item.startDate || '', 'aria-label': t('tasks_f_start'), onCommit: v => patch({ startDate: v }) }) : (item.startDate ? shortDate(item.startDate, weekdaysOf(t)) : t('tasks_none_short'))),
    ev ? null : h(Field, { k: t('tasks_f_due') }, ed ? h('span', null, h(CommitDate, { value: item.dueDate || '', 'aria-label': t('tasks_f_due'), onCommit: v => patch({ dueDate: v, ...(v ? {} : { dueTime: null }) }) }), ' ',
      h(CommitDate, { type: 'time', value: item.dueTime || '', disabled: !item.dueDate, 'aria-label': t('tasks_f_due_time'), onCommit: v => patch({ dueTime: v }) }), ' ') : null, h(Due, { t, item, today: x.today })),
    ev ? h(Field, { k: t('tasks_f_when') }, ed ? h(EventWhen, { t, item, onSave: patch }) : h('span', null, shortDate(eventDate(item), weekdaysOf(t)), ' ', eventTimes(item) || t('tasks_all_day'))) : null,
    ev ? h(Field, { k: t('tasks_f_place') }, ed ? h('input', { type: 'text', defaultValue: item.location || '', 'aria-label': t('tasks_f_place'), onBlur: e => e.target.value !== (item.location || '') && patch({ location: e.target.value }) }) : (item.location || t('tasks_none_short'))) : null,
    ev ? null : h(Field, { k: t('tasks_f_assignee') }, h(AssigneeText, { x, item, project, onPick: v => (v.startsWith('agent:') ? x.act.handoff(item, v.slice(6)) : patch({ assigneeUserId: v || null })) }),
      ho ? h('div', { style: { marginTop: 4 } }, h('span', { className: 'aiot-dele' }, t(ho.state === 'finished' ? 'tasks_handoff_done_mark' : 'tasks_handoff_on')), ' ', ho.agentName || '', ' ',
        ho.issueLinkable && ho.issueId ? (item.work?.issueId === ho.issueId ? null : h('a', { className: 'aio-link', href: x.issueHref(ho.issueId), 'data-issue-link': ho.issueId }, t('tasks_handoff_issue'))) :h('span', { className: 'aiot-muted' }, t('tasks_handoff_no_link'))) : null),
    h(Field, { k: t('tasks_f_labels') }, h('div', { className: 'aiot-lbs' }, ...(item.labelIds || []).map(id => x.labelsById.get(id) || (detail.labels || []).find(l => l.id === id)).filter(Boolean).map(l => h(Tag, { key: l.id, t, label: l, onRemove: canOn(item, 'label_toggle', role) ? () => patch({ labelIds: item.labelIds.filter(i => i !== l.id) }) : null })),
      canOn(item, 'label_toggle', role) ? h(LabelAdd, { x, item, project, onAdd: id => patch({ labelIds: [...(item.labelIds || []), id] }) }) : null)),
    h(Field, { k: t('tasks_f_recur') }, ed ? recurPick : t(item.recur ? `tasks_recur_${item.recur.freq}` : 'tasks_recur_none'), ev || !ed ? null : h('span', { className: 'aiot-muted' }, ` ${t('tasks_recur_note')}`)),
    h(Field, { k: t('tasks_f_remind') }, h('div', null, ...reminders.map(r => h('div', { key: r.id }, r.remindAt ? when(r.remindAt) : fill(t('tasks_remind_before'), { n: r.minutesBefore }), ' ', ed ? h(Button, { kind: 'linkish', onClick: () => x.act.write(() => x.api.reminderRemove(r.id), { reload: true }) }, t('tasks_remove')) : null)),
      ed ? h(ReminderAdd, { t, ev, onAdd: body => x.act.write(b => x.api.reminderSet(item.id, { ...b, ...body }), { reload: true }) }) : (reminders.length ? null : t('tasks_none_short')),
      h('div', { className: 'aiot-muted' }, t('tasks_remind_note')))),

    // AI に手伝ってもらう（任せる・相談・提案・答え）
    ev ? null : h('div', { className: 'aiot-dsec' }, t('tasks_ai_h')),
    ev ? null : h('div', { className: 'aiot-row' },
      canOn(item, 'handoff_ai', role) && !(ho && ['claimed', 'open'].includes(ho.state)) ? h(Button, { small: true, onClick: () => x.act.handoff(item), 'data-ai-hand': '1' }, t('tasks_ai_hand')) : null,
      h(Button, { small: true, onClick: consult, 'data-ai-consult': '1' }, t('tasks_ai_consult')),
      item.aiHint ? h('span', { className: 'aiot-aihint' }, t('tasks_ai_can'), ': ', item.aiHint) : null),
    !view && draft != null ? h(ConsultBox, { x, item, draft, setDraft, info: consultInfo }) : null,
    ...notesSection(x, notes, item, role),
    ev || !x.me.secretaryAgentId ? null : h(Materials, { x, item: toItems([item])[0], onFinish: () => patch({ status: 'done' }) }),

    ev ? null : h('div', { className: 'aiot-dsec' }, t('tasks_kids_h')),
    ev ? null : (rateParts(progress) ? h('div', null, h(Rate, { t, progress })) : h('div', { className: 'aiot-muted' }, t('tasks_kids_none'))),
    ...(ev ? [] : kids.map(k => h('div', { key: k.id, className: 'aiot-kid', 'data-kid': k.id }, h(StatusPick, { t, item: k, editable: !x.shut(k) && canOn(k, 'item_status', role), onChange: s => x.act.patch(k, { status: s }, { reload: true }) }),
      h('button', { type: 'button', className: 'aiot-tt', disabled: !!x.shut(k), 'data-st': k.status, 'data-open-kid': k.id, onClick: () => x.open(k.id) }, k.title), h(WorkMark, { x, item: k }),rateParts(k.progress) ? h(Rate, { t, progress: k.progress, leaf: false }) : null, h(Due, { t, item: k, today: x.today })))),
    !ev && canOn(item, 'item_add', role) ? h('div', { className: 'aiot-row' }, h('input', { type: 'text', value: child, placeholder: t('tasks_kid_add'), 'aria-label': t('tasks_kid_add'), onChange: e => setChild(e.target.value),
      onKeyDown: e => { if (e.key === 'Enter' && !e.nativeEvent?.isComposing && e.keyCode !== 229 && child.trim()) { e.preventDefault(); x.act.write(b => x.api.itemCreate({ ...b, kind: 'task', projectId: item.projectId, parentId: item.id, title: child.trim() }), { reload: true }).then(r => r && setChild('')); } } })) : null,

    h('div', { className: 'aiot-dsec' }, t('tasks_comments_h')),
    ...((extra?.comments || []).length ? extra.comments.map(c => h('div', { key: c.id, className: 'aiot-bub' }, h('small', null, c.via === 'secretary' ? fill(t('tasks_by_secretary'), { name: c.authorName || '' }) : c.authorName || '', ' · ', when(c.createdAt)), c.body)) : [h('div', { key: 'n', className: 'aiot-muted' }, t('tasks_none_yet_short'))]),
    canOn(item, 'comment_add', role) ? h('div', { className: 'aiot-row' }, h('input', { type: 'text', value: comment, placeholder: t('tasks_comment_ph'), 'aria-label': t('tasks_comment_ph'), onChange: e => setComment(e.target.value) }),
      h('select', { value: mention, 'aria-label': t('tasks_mention'), onChange: e => setMention(e.target.value) }, h('option', { value: '' }, t('tasks_mention')), ...(project?.audience || []).filter(a => a.userId !== x.me.userId).map(a => h('option', { key: a.userId, value: a.userId }, a.name || a.userId))),
      h(Button, { small: true, disabled: !comment.trim(), onClick: async () => { const r = await x.act.write(b => x.api.commentCreate(item.id, { ...b, body: comment.trim(), mentions: mention ? [mention] : [] }), { reload: true }); if (r) { setComment(''); setMention(''); } } }, t('tasks_comment_send'))) : null,

    ev ? null : h('div', { className: 'aiot-dsec' }, t('tasks_files_h')),
    ev ? null : h('div', { className: 'aiot-muted' }, t('tasks_files_note')),
    ...(ev ? [] : (detail.files || []).filter(f => !f.removedAt).map(f => {
      const mayRemove = canByRole('file_remove', { role, mine: f.addedBy === x.me.userId || f.createdBy === x.me.userId }).ok;
      return h('div', { key: f.id, className: 'aiot-kid', 'data-file': f.id }, f.kind === 'url' ? h('a', { className: 'aio-link', href: /^https?:\/\//i.test(f.url || '') ? f.url : undefined, target: '_blank', rel: 'noopener noreferrer' }, f.name || f.url) : h(Button, { kind: 'linkish', 'data-file-open': f.id, onClick: () => openFile(f) }, f.name),
        h('span', { className: 'aiot-muted' }, f.kind === 'url' ? '' : kb(f.size), ' ', f.addedByName ? fill(t('tasks_file_by'), { name: f.addedByName }) : ''), mayRemove ? h(Button, { kind: 'linkish', onClick: () => x.act.write(b => x.api.fileRemove(f.id, b.opId), { reload: true }) }, t('tasks_remove')) : null);
    })),
    up ? h('div', { className: 'aiot-kid' }, fill(t('tasks_file_sending'), { k: up.k + 1, n: up.n })) : null,
    !ev && canOn(item, 'file_add', role) ? h('div', { className: 'aiot-row' }, h('input', { ref: fileRef, type: 'file', 'aria-label': t('tasks_file_add'), onChange: e => { sendFile(e.target.files?.[0]); e.target.value = ''; } }),
      h('input', { type: 'text', value: url, placeholder: t('tasks_url_ph'), 'aria-label': t('tasks_url_ph'), onChange: e => setUrl(e.target.value) }),
      h(Button, { small: true, disabled: !/^https?:\/\//i.test(url.trim()), onClick: async () => { const r = await x.act.write(b => x.api.fileCreate(item.id, { ...b, kind: 'url', name: url.trim(), url: url.trim() }), { reload: true }); if (r) setUrl(''); } }, t('tasks_url_add'))) : null,

    h('div', { className: 'aiot-dsec' }, t('tasks_history_h')),
    ...((extra?.history || []).map(e => h('div', { key: e.id, className: 'aiot-hist' }, h('span', null, when(e.createdAt)), h('div', null, e.via === 'secretary' ? fill(t('tasks_by_secretary'), { name: e.actorName || '' }) : (e.actorName || ''), ' ', t(`tasks_act_${e.action}`), e.undoneAt ? ` ${t('tasks_undone_mark')}` : '')))),

    ed ? h('div', { className: 'aiot-acts' },
      h(Button, { onClick: () => x.act.write(b => x.api.itemDuplicate(item.id, b), { reload: true }), 'data-duplicate': '1' }, t('tasks_duplicate')),
      h(Button, { onClick: () => x.panel({ kind: 'move', ids: [item.id] }) }, t('tasks_move')),
      ev ? null : h(ReparentPick, { x, item }),
      h(Button, { onClick: () => patch({ status: 'cancelled' }) }, t('tasks_cancel_item')),
      h(Button, { onClick: async () => { if (await x.act.patch(item, { archived: true })) onClose(); } }, t('tasks_archive'))) : null,
    ed ? h('div', { className: 'aiot-muted', style: { marginTop: 6 } }, t('tasks_dup_note')) : null);
}

function AssigneeText({ x, item, project, onPick }) {
  const t = x.t; const role = item.my?.role || project?.role;
  const ho = item.handoff && ['claimed', 'open'].includes(item.handoff.state);
  if (!canOn(item, 'assign_user', role) || ho) return h('span', null, item.assigneeUserId ? fill(t('tasks_person'), { name: item.assigneeName || x.nameOf(item.assigneeUserId) || item.assigneeUserId }) : ho ? item.handoff.agentName || t('tasks_ai_agent') : t('tasks_no_assignee'));
  const sees = new Set((project?.audience || []).map(a => a.userId));
  return h('select', { value: item.assigneeUserId || '', 'aria-label': t('tasks_change_assignee'), onChange: e => onPick(e.target.value) },
    h('option', { value: '' }, t('tasks_no_assignee')), ...x.roster.map(p => h('option', { key: p.userId, value: p.userId }, fill(t('tasks_person'), { name: p.name }), sees.has(p.userId) ? '' : ` ${t('tasks_cannot_see_yet')}`)),
    canOn(item, 'handoff_ai', role) && x.agents.length ? h('optgroup', { label: t('tasks_hand_to_ai') }, ...x.agents.map(a => h('option', { key: a.id, value: `agent:${a.id}` }, a.name))) : null);
}
function LabelAdd({ x, item, project, onAdd }) {
  const pool = (x.ownerLabels(project?.ownerUserId) || []).filter(l => !(item.labelIds || []).includes(l.id));
  if (!pool.length) return null;
  return h('select', { className: 'aiot-lbadd', value: '', 'aria-label': x.t('tasks_label_add'), onChange: e => e.target.value && onAdd(e.target.value) }, h('option', { value: '' }, '+'), ...pool.map(l => h('option', { key: l.id, value: l.id }, l.name)));
}
function ReparentPick({ x, item }) {
  const cands = x.parentCandidates(item);
  return h('select', { className: 'aiot-sel', value: '', 'aria-label': x.t('tasks_reparent'), onChange: e => { const v = e.target.value; if (v) x.act.patch(item, { parentId: v === '-' ? null : v }, { reload: true }); } },
    h('option', { value: '' }, x.t('tasks_reparent')), item.parentId ? h('option', { value: '-' }, x.t('tasks_reparent_top')) : null, ...cands.map(c => h('option', { key: c.id, value: c.id }, c.title)));
}
function EventWhen({ t, item, onSave }) {
  const [d, setD] = useState(eventDate(item) || '');
  const [from, setFrom] = useState(item.allDay ? '' : jstTime(item.startsAt) || '');
  const [to, setTo] = useState(item.allDay || !item.endsAt ? '' : jstTime(item.endsAt) || '');
  const [all, setAll] = useState(!!item.allDay);
  // 日付・時刻は確定（Enter・欄を離れる）してから書く。終日の切り替えは 1 回押すだけなので、すぐ書く
  const save = next => { const s = eventSpan({ date: next.d, from: next.from, to: next.to, allDay: next.all }); if (s) onSave(s); };
  const set = (k, v) => { const next = { d, from, to, all, [k]: v }; ({ d: setD, from: setFrom, to: setTo, all: setAll })[k](v); save(next); };
  return h('span', null, h(CommitDate, { value: d, 'aria-label': t('tasks_f_when'), onCommit: v => set('d', v || '') }), ' ',
    all ? null : h(CommitDate, { type: 'time', value: from, 'aria-label': t('tasks_f_from'), onCommit: v => set('from', v || '') }), all ? null : ' – ',
    all ? null : h(CommitDate, { type: 'time', value: to, 'aria-label': t('tasks_f_to'), onCommit: v => set('to', v || '') }), ' ',
    h('label', { className: 'aiot-muted' }, h('input', { type: 'checkbox', checked: all, onChange: e => set('all', e.target.checked) }), ' ', t('tasks_all_day')));
}
function ReminderAdd({ t, ev, onAdd }) {
  const [at, setAt] = useState('');
  return h('div', { className: 'aiot-row' }, h('input', { type: 'datetime-local', value: at, 'aria-label': t('tasks_f_remind'), onChange: e => setAt(e.target.value) }),
    h(Button, { small: true, disabled: !isoOfLocal(at), onClick: async () => { if (await onAdd({ remindAt: isoOfLocal(at) })) setAt(''); } }, t('tasks_remind_add')),
    ev ? h('select', { value: '', 'aria-label': t('tasks_remind_before_pick'), onChange: e => e.target.value && onAdd({ minutesBefore: Number(e.target.value) }) }, h('option', { value: '' }, t('tasks_remind_before_pick')), ...[10, 30, 60].map(n => h('option', { key: n, value: String(n) }, fill(t('tasks_remind_before'), { n })))) : null);
}
// 「AI に相談」: 口が作った下書きを、今の「秘書に話す」と同じ道（秘書に割り当てた課題を作る）で送る
function ConsultBox({ x, item, draft, setDraft, info }) {
  const t = x.t;
  const [sent, setSent] = useState(null);
  return h('div', { className: 'aiot-ask', 'data-consult': item.id }, h('div', null, t('tasks_consult_h')),
    h('div', { className: 'aiot-row' }, h('textarea', { value: draft, rows: 4, 'aria-label': t('tasks_consult_h'), onChange: e => setDraft(e.target.value) })),
    // 送る前に、この会話と答えをだれが読めるかを出す
    sent ? null : h('div', { className: 'aiot-muted', 'data-consult-readers': String((info?.readers || []).length) },
      info?.readers?.length ? fill(t('tasks_consult_readers'), { names: info.readers.map(p => p.name || p.userId).join(t('tasks_consult_sep')) }) : t('tasks_consult_only_you'), ' ', t(info?.keeps === false ? 'tasks_consult_not_kept' : 'tasks_consult_kept')),
    sent ? h('div', null, t(info?.keeps === false ? 'tasks_consult_sent_only' : 'tasks_consult_sent'), ' ', h('a', { className: 'aio-link', href: x.issueHref(sent) }, t('tasks_consult_open'))) : h('div', { className: 'aiot-row' },
      h(Button, { kind: 'primary', small: true, disabled: !draft.trim() || !x.askGate.open, onClick: async () => { const id = await x.sendConsult(draft.trim()); if (id) setSent(id); } }, t('tasks_consult_send')),
      h(Button, { small: true, onClick: () => setDraft(null) }, t('tasks_cancel')), x.askGate.open ? null : h('span', { className: 'aiot-muted' }, t(x.askGate.why || 'ask_off_error'))));
}
// 提案・AI の答え・担当が終えた結果
function notesSection(x, notes, item, role) {
  const t = x.t; const out = [];
  const sug = notes.filter(n => n.kind === 'suggestion');
  const ans = notes.filter(n => n.kind === 'answer' || n.kind === 'result');
  out.push(h('div', { key: 'sh', className: 'aiot-dsec' }, t('tasks_suggest_h')));
  if (!sug.length) out.push(h('div', { key: 'sn', className: 'aiot-muted' }, t('tasks_suggest_none')));
  const decide = (n, decision) => () => x.act.write(b => x.api.noteDecide(n.id, { ...b, decision }), { reload: true });
  for (const n of sug) {
    // 中身（payload）の無い提案は、取り入れても何も変わらないので「わかった」だけ（決め方は「いらない」と同じ。タスクは変わらない）
    const change = suggestionHasChange(n.payload);
    out.push(h('div', { key: n.id, className: 'aiot-note', 'data-state': n.state, 'data-note': n.id }, h('div', { style: { whiteSpace: 'pre-wrap' } }, n.body),
      // 取り入れる・いらない・わかったは、そのタスクを変えられる人だけ（見るだけの相手には出さない）
      n.state === 'open' ? (canOn(item, 'note_decide', role) ? h('div', { className: 'aiot-row' }, ...(change
        ? [h(Button, { key: 'a', small: true, kind: 'primary', onClick: decide(n, 'accept'), 'data-note-accept': n.id }, t('tasks_suggest_accept')), h(Button, { key: 'd', small: true, onClick: decide(n, 'dismiss'), 'data-note-dismiss': n.id }, t('tasks_suggest_dismiss'))]
        : [h(Button, { key: 'o', small: true, onClick: decide(n, 'dismiss'), 'data-note-ok': n.id }, t('tasks_suggest_ok'))])) : null)
        : h('div', { className: 'aiot-muted' }, t(n.state === 'accepted' ? 'tasks_suggest_accepted' : change ? 'tasks_suggest_dismissed' : 'tasks_suggest_seen'))));
  }
  out.push(h('div', { key: 'ah', className: 'aiot-dsec' }, t('tasks_answers_h')));
  if (!ans.length) out.push(h('div', { key: 'an', className: 'aiot-muted' }, t('tasks_answers_none')));
  // 担当の課題が取りやめになった時の結果は「担当が終えた結果」と言わない
  const resultKey = n => (n.kind !== 'result' ? 'tasks_note_answer' : n.payload?.state === 'cancelled' ? 'tasks_note_result_cancelled' : 'tasks_note_result');
  for (const n of ans) out.push(h('div', { key: n.id, className: 'aiot-note', 'data-note': n.id }, h('small', { className: 'aiot-muted' }, t(resultKey(n)), ' · ', when(n.createdAt)),
    h('div', { style: { whiteSpace: 'pre-wrap' } }, n.body), n.sourceIssueId ? h('a', { className: 'aio-link', href: x.issueHref(n.sourceIssueId) }, t('tasks_handoff_issue')) : null));
  return out;
}

// ── だれが何をできるか（仕様の表。lib の PERMISSIONS から作る）
export function PermTable({ t }) {
  const cell = (v, kind) => {
    const text = v === true ? t('tasks_perm_yes') : v === 'mine' ? t('tasks_perm_mine') : kind === 'assignee' && v === 'assigned' ? t('tasks_perm_assigned') : t('tasks_perm_no');
    return h('td', { 'data-yes': v === false ? 'false' : 'true' }, text);
  };
  return h('table', { className: 'aiot-perm', 'data-perm': '1' }, h('thead', null, h('tr', null, ...['tasks_perm_op', 'tasks_role_owner', 'tasks_role_edit', 'tasks_role_view', 'tasks_perm_assignee'].map(k => h('th', { key: k }, t(k))))),
    h('tbody', null, ...Object.entries(PERMISSIONS).filter(([a]) => a !== 'export').map(([a, p]) => h('tr', { key: a }, h('td', null, t(`tasks_perm_${a}`)), cell(p.owner), cell(p.edit), cell(p.view), cell(p.view === true ? true : p.assignee ? 'assigned' : false, 'assignee')))));
}
export function PermPanel({ t, onClose }) { return h(Modal, { t, onClose, wide: true, 'data-panel': 'perm' }, h(Head, { t, title: t('tasks_perm_h'), onClose }), h(PermTable, { t }), h('p', { className: 'aiot-muted' }, t('tasks_perm_note'))); }

// ── 公開の板（持ち主だけが変えられる）
export function SharePanel({ x, project, onClose }) {
  const t = x.t;
  const [data, setData] = useState(null);
  const [mode, setMode] = useState({});
  const [ask, setAsk] = useState(null);
  const load = () => x.api.shares(project.id).then(setData, err => { x.fail(err); setData({ audience: [], candidates: [] }); });
  useEffect(() => { load(); }, [project.id]);
  const owner = project.role === 'owner';
  const people = data ? [...(data.audience || []).filter(a => a.role !== 'owner' && a.userId !== project.ownerUserId).map(a => ({ ...a, on: true })), ...(data.candidates || []).map(c => ({ ...c, on: false }))] : [];
  const put = (p, role) => x.act.write(b => x.api.shareSet(project.id, { ...b, userId: p.userId, role, ...(ask?.userId === p.userId ? { confirm: true } : {}) }), {
    onConfirm: info => setAsk({ userId: p.userId, role, info }),
  }).then(r => { if (r) { setAsk(null); load(); x.reloadProjects(); } return r; });
  const end = p => x.act.write(b => x.api.shareEnd(project.id, p.userId, b.opId)).then(r => { if (r) { x.toast(fill(t('tasks_share_ended'), { name: p.name || p.userId, n: r.unassigned || 0 })); load(); x.reloadProjects(); } });
  return h(Modal, { t, onClose, wide: true, 'data-panel': 'share' },
    h(Head, { t, sub: t('tasks_share_h'), title: project.name, onClose }),
    h('p', null, h('b', null, t('tasks_share_default'))), h('p', { className: 'aiot-muted' }, t('tasks_share_all')),
    h('div', { className: 'aiot-dsec' }, t('tasks_share_people')),
    !data ? h('p', { className: 'aiot-muted' }, t('loading')) : !people.length ? h('p', { className: 'aiot-muted' }, t('tasks_share_nobody')) : null,
    ...people.map(p => {
      const m = mode[p.userId] || (p.on ? p.role : 'view');
      const pick = v => { setMode(s => ({ ...s, [p.userId]: v })); if (p.on && owner) put(p, v); };
      return h('div', { key: p.userId, 'data-share-person': p.userId },
        h('div', { className: 'aiot-who' }, h('b', { style: { minWidth: '6em' } }, p.name || p.userId), h('span', { className: 'aiot-share', 'data-kind': p.on ? 'sharing' : 'own' }, t(p.on ? 'tasks_share_is_on' : 'tasks_share_is_off')),
          owner ? h('label', null, h('input', { type: 'radio', name: `m-${p.userId}`, checked: m === 'view', onChange: () => pick('view') }), t('tasks_role_view')) : null,
          owner ? h('label', null, h('input', { type: 'radio', name: `m-${p.userId}`, checked: m === 'edit', onChange: () => pick('edit') }), t('tasks_role_edit')) : h('span', { className: 'aiot-muted' }, t(`tasks_role_${p.role || 'view'}`)),
          owner ? (p.on ? h(Button, { small: true, onClick: () => end(p), 'data-share-end': p.userId }, t('tasks_share_end')) : h(Button, { kind: 'primary', small: true, onClick: () => put(p, m), 'data-share-start': p.userId }, t('tasks_share_start'))) : null),
        ask && ask.userId === p.userId ? h('div', { className: 'aiot-ask', 'data-share-ask': p.userId }, h('b', null, fill(t('tasks_share_ask'), { name: p.name || p.userId })), h('div', null, whatText(t, ask.info, project)),
          h('div', { className: 'aiot-acts' }, h(Button, { kind: 'primary', small: true, onClick: () => put(p, ask.role), 'data-share-yes': p.userId }, fill(t('tasks_share_yes'), { name: p.name || p.userId })), h(Button, { small: true, onClick: () => setAsk(null) }, t('tasks_cancel')))) : null);
    }),
    h('div', { className: 'aiot-muted', style: { borderTop: '1px solid var(--aio-line)', paddingTop: 10 } }, ...['tasks_share_n1', 'tasks_share_n2', 'tasks_share_n3', 'tasks_share_n4', 'tasks_share_n5', 'tasks_share_n6'].map(k => h('div', { key: k }, t(k)))),
    h('div', { className: 'aiot-dsec' }, t('tasks_perm_h')), h(PermTable, { t }));
}
// 見えるようになる物の文（口の補い what。数が来ればそれを、来なければプロジェクトの下の全部）
function whatText(t, info, project) {
  const w = info?.what;
  if (w && typeof w === 'object' && (Number.isFinite(w.tasks) || Number.isFinite(w.events))) return fill(t('tasks_share_what_n'), { name: w.projectName || project?.name || '', tasks: w.tasks ?? 0, events: w.events ?? 0 });
  if (typeof w === 'string' && w) return w;
  return fill(t('tasks_share_what'), { name: project?.name || '' });
}

// ── 見える人が増える操作の確かめ（移す・まとめて移す。409 needs_confirm の補いを出す）
export function ConfirmPanel({ x, info, project, onYes, onClose }) {
  const t = x.t;
  const gained = (info?.gained || []).map(g => (typeof g === 'string' ? x.nameOf(g) || g : g.name || x.nameOf(g.userId) || g.userId));
  return h(Modal, { t, onClose, 'data-panel': 'confirm' }, h(Head, { t, sub: t('tasks_confirm_sub'), title: t('tasks_confirm_h'), onClose }),
    h('div', { className: 'aiot-ask' }, h('b', null, fill(t('tasks_confirm_gain'), { names: gained.join(', ') })), h('div', null, whatText(t, info, project)),
      info?.company ? h('div', null, fill(t('tasks_hand_company'), { company: info.company.name || '', members: (info.company.members || []).map(m => m.name || m).join(', ') })) : null),
    h('div', { className: 'aiot-acts' }, h(Button, { kind: 'primary', onClick: async () => { await onYes(); onClose(); }, 'data-confirm-yes': '1' }, t('tasks_confirm_yes')), h(Button, { onClick: onClose }, t('tasks_cancel'))));
}

// ── 見えない人を担当にしようとした時「先に ○○ さんに公開しますか」
export function AskSharePanel({ x, info, item, project, onClose }) {
  const t = x.t; const name = x.nameOf(info?.userId) || info?.userId || '';
  const shareThenAssign = role => x.act.write(b => x.api.shareSet(project.id, { ...b, userId: info.userId, role, confirm: true }))
    .then(r => (r ? x.act.patch(item, { assigneeUserId: info.userId }) : null)).then(r => { if (r) { x.reloadProjects(); onClose(); } });
  let body;
  if (project?.isInbox) body = [h('div', { key: 'b', className: 'aiot-ask', 'data-kind': 'bad' }, t('tasks_ask_inbox'))];
  else if (info?.ask === 'share_first' && project?.role === 'owner') body = [
    h('p', { key: 'p' }, h('b', null, fill(t('tasks_ask_gain'), { name }))), h('div', { key: 'w', className: 'aiot-muted' }, fill(t('tasks_share_what'), { name: project.name })),
    h('div', { key: 'a', className: 'aiot-acts' }, h(Button, { kind: 'primary', onClick: () => shareThenAssign('view'), 'data-ask-share': 'view' }, fill(t('tasks_ask_share_view'), { name })), h(Button, { onClick: () => shareThenAssign('edit') }, t('tasks_ask_share_edit')), h(Button, { onClick: onClose }, t('tasks_ask_no'))),
    h('div', { key: 'n', className: 'aiot-muted' }, fill(t('tasks_ask_view_note'), { name }))];
  else body = [h('div', { key: 'o', className: 'aiot-ask', 'data-kind': 'bad' }, h('b', null, fill(t('tasks_ask_owner'), { name: project?.ownerName || '' })))];
  return h(Modal, { t, onClose, 'data-panel': 'ask-share' }, h(Head, { t, sub: t('tasks_ask_sub'), title: fill(t('tasks_ask_h'), { name }), onClose }),
    h('div', { className: 'aiot-ask' }, h('b', null, fill(t('tasks_ask_cannot'), { name, project: project?.name || '' })), ' ', t('tasks_ask_unchanged')), ...body);
}

// ── AI の担当に渡す前の確かめ（どの会社の課題になり、だれに見え、何を写すか）
export function HandoffPanel({ x, item, agentId, detail: opened, onClose }) {
  const t = x.t;
  const [pv, setPv] = useState(null);
  // 写さない物の数（コメント・添付・子）。一覧から直に渡す時は中身を開いていないので、ここで読む
  const [detail, setDetail] = useState(opened);
  const [comments, setComments] = useState(null);
  useEffect(() => { x.api.commentsCount(item.id).then(setComments, () => {}); if (!opened) x.api.item(item.id).then(setDetail, () => {}); }, [item.id]);
  const some = v => (v === undefined || v === null ? '-' : v);
  const [agent, setAgent] = useState(agentId || '');
  useEffect(() => { x.api.handoffPreview(item.id).then(r => { setPv(r); if (!agentId && r?.agents?.[0]) setAgent(r.agents[0].id); }, err => { x.fail(err); onClose(); }); }, [item.id]);
  const copies = pv?.copies || {};
  const body = [copies.deadlineLine, copies.title, copies.note, t('tasks_hand_from')].filter(Boolean).join('\n');
  return h(Modal, { t, onClose, 'data-panel': 'handoff' }, h(Head, { t, sub: t('tasks_hand_sub'), title: fill(t('tasks_hand_h'), { title: item.title }), onClose }),
    !pv ? h('p', { className: 'aiot-muted' }, t('loading')) : h('div', null,
      h('div', { className: 'aiot-ask' }, h('b', null, fill(t('tasks_hand_company'), { company: pv.company?.name || '', members: (pv.company?.members || []).join(', ') })), h('div', null, t('tasks_hand_board'))),
      h(Field, { k: t('tasks_hand_agent') }, h('select', { value: agent, 'aria-label': t('tasks_hand_agent'), 'data-hand-agent': '1', onChange: e => setAgent(e.target.value) }, ...(pv.agents || []).map(a => h('option', { key: a.id, value: a.id }, a.name)))),
      h('div', { className: 'aiot-dsec' }, t('tasks_hand_copy')), h('div', { className: 'aiot-pre', 'data-hand-copy': '1' }, body),
      h('div', { className: 'aiot-muted' }, t(copies.deadlineLine ? 'tasks_hand_due' : 'tasks_hand_nodue')),
      h('div', { className: 'aiot-dsec' }, t('tasks_hand_nocopy')), h('div', { className: 'aiot-muted' }, fill(t('tasks_hand_nocopy_n'), { c: some(comments), f: some(detail?.files?.length), k: some(detail?.children?.length) })),
      h('div', { className: 'aiot-muted', style: { marginTop: 10 } }, ...['tasks_hand_n1', 'tasks_hand_n2', 'tasks_hand_n3', 'tasks_hand_n4'].map(k => h('div', { key: k }, t(k)))),
      h('div', { className: 'aiot-acts' }, h(Button, { kind: 'primary', disabled: !agent, 'data-hand-go': '1', onClick: async () => { const r = await x.act.write(b => x.api.handoff(item.id, { ...b, agentId: agent, confirm: true }), { reload: true }); if (r) onClose(); } }, fill(t('tasks_hand_go'), { company: pv.company?.name || '' })), h(Button, { onClick: onClose }, t('tasks_hand_no')))));
}

// ── 別のプロジェクトへ移す（下の木ごと）
export function MovePanel({ x, ids, dst: first = null, onClose }) {
  const t = x.t;
  const items = ids.map(id => x.itemsById.get(id)).filter(Boolean);
  const from = items[0]?.projectId;
  const targets = moveTargets(x.projects, items.length === 1 ? from : null);
  const [dst, setDst] = useState(first && targets.some(p => p.id === first) ? first : targets[0]?.id || '');
  const d = x.projectsById.get(dst);
  const srcs = [...new Set(items.map(i => i.projectId))].map(id => x.projectsById.get(id)).filter(Boolean);
  const pv = d ? movePreview(srcs, d, x.me.userId) : { gained: [], lost: [], blocked: false };
  const go = () => (items.length === 1
    ? x.act.write(b => x.api.itemMove(items[0].id, { ...b, projectId: dst }), { reload: true })
    : x.act.write(b => x.api.bulk({ ...b, itemIds: ids, patch: { projectId: dst } }), { bulk: true })).then(r => { if (r) onClose(); });
  return h(Modal, { t, onClose, 'data-panel': 'move' }, h(Head, { t, sub: t('tasks_move_h'), title: items.length === 1 ? items[0].title : fill(t('tasks_move_n'), { n: items.length }), onClose }),
    !targets.length ? h('p', null, t('tasks_move_none')) : h('div', null,
      h(Field, { k: t('tasks_move_to') }, h('select', { value: dst, 'aria-label': t('tasks_move_to'), 'data-move-to': '1', onChange: e => setDst(e.target.value) }, ...targets.map(p => h('option', { key: p.id, value: p.id }, p.name, p.ownerUserId === x.me.userId ? '' : ` (${p.ownerName || ''})`))), d ? h(SharePill, { t, project: d, userId: x.me.userId }) : null),
      h('div', { className: 'aiot-muted', style: { margin: '8px 0' } }, t('tasks_move_tree')),
      pv.gained.length ? h('div', { className: 'aiot-ask' }, h('b', null, fill(t('tasks_move_gain'), { names: namesOf(pv.gained, x.nameOf).join(', ') }))) : null,
      pv.lost.length && !pv.blocked ? h('div', { className: 'aiot-ask' }, fill(t('tasks_move_lose'), { names: namesOf(pv.lost, x.nameOf).join(', ') })) : null,
      pv.blocked ? h('div', { className: 'aiot-ask', 'data-kind': 'bad' }, h('b', null, t('tasks_move_blocked'))) : null,
      !pv.gained.length && !pv.lost.length ? h('div', { className: 'aiot-muted' }, t('tasks_move_same')) : null,
      h('div', { className: 'aiot-muted' }, t('tasks_move_note')),
      h('div', { className: 'aiot-acts' }, pv.blocked ? null : h(Button, { kind: 'primary', onClick: go, 'data-move-go': '1' }, t('tasks_move_go')), h(Button, { onClick: onClose }, t('tasks_cancel')))));
}

// ── 新しいプロジェクト（ひな形からも作れる）
export function NewProjectPanel({ x, onClose }) {
  const t = x.t;
  const [name, setName] = useState('');
  const [tpl, setTpl] = useState('');
  const [tpls, setTpls] = useState([]);
  useEffect(() => { x.api.projects({ templates: 1 }).then(r => setTpls((r?.projects || []).filter(p => p.isTemplate)), () => setTpls([])); }, []);
  const go = async () => { const r = await x.act.write(b => x.api.projectCreate({ ...b, name: name.trim() || (tpls.find(p => p.id === tpl)?.name ?? ''), ...(tpl ? { fromTemplateId: tpl } : {}) })); if (r?.project) { x.reloadProjects(); x.goScope(`p:${r.project.id}`); onClose(); } };
  return h(Modal, { t, onClose, 'data-panel': 'new-project' }, h(Head, { t, sub: t('tasks_newp_sub'), title: t('tasks_newp_h'), onClose }),
    h(Field, { k: t('tasks_newp_name') }, h('input', { type: 'text', value: name, autoFocus: true, style: { width: '100%' }, 'aria-label': t('tasks_newp_name'), onChange: e => setName(e.target.value) })),
    h(Field, { k: t('tasks_newp_tpl') }, h('select', { value: tpl, 'aria-label': t('tasks_newp_tpl'), onChange: e => setTpl(e.target.value) }, h('option', { value: '' }, t('tasks_newp_tpl_none')), ...tpls.map(p => h('option', { key: p.id, value: p.id }, p.name)))),
    h('p', { className: 'aiot-muted' }, t('tasks_newp_note')),
    h('div', { className: 'aiot-acts' }, h(Button, { kind: 'primary', disabled: !name.trim() && !tpl, onClick: go }, t('tasks_newp_go')), h(Button, { onClick: onClose }, t('tasks_cancel'))));
}

// ── プロジェクトの名前と色（持ち主だけ）
export function RenamePanel({ x, project, onClose }) {
  const t = x.t;
  const [name, setName] = useState(project.name);
  const [color, setColor] = useState(project.color || '#5d6878');
  return h(Modal, { t, onClose, 'data-panel': 'rename' }, h(Head, { t, title: t('tasks_rename_h'), onClose }),
    h(Field, { k: t('tasks_newp_name') }, h('input', { type: 'text', value: name, style: { width: '100%' }, 'aria-label': t('tasks_newp_name'), onChange: e => setName(e.target.value) })),
    h(Field, { k: t('tasks_color') }, h('input', { type: 'color', value: color, 'aria-label': t('tasks_color'), onChange: e => setColor(e.target.value) })),
    h('div', { className: 'aiot-acts' }, h(Button, { kind: 'primary', disabled: !name.trim(), onClick: async () => { if (await x.act.projectPatch(project, { name: name.trim(), color })) onClose(); } }, t('tasks_save')), h(Button, { onClick: onClose }, t('tasks_cancel'))));
}

// ── 自分のラベルの集まり（作る・名前と色を変えるのは持ち主だけ。仕様 4）
function LabelRow({ x, label }) {
  const t = x.t;
  const [name, setName] = useState(label.name);
  const [color, setColor] = useState(label.color || '#5d6878');
  const changed = name.trim() && (name.trim() !== label.name || color !== (label.color || '#5d6878'));
  return h('div', { className: 'aiot-bar', 'data-label-row': label.id },
    h('input', { type: 'color', value: color, 'aria-label': t('tasks_color'), onChange: e => setColor(e.target.value) }),
    h('input', { type: 'text', className: 'aiot-sel', value: name, 'aria-label': t('tasks_label_name'), onChange: e => setName(e.target.value) }),
    h(Button, { small: true, kind: 'primary', disabled: !changed, onClick: () => x.act.write(b => x.api.labelPatch(label.id, { ...b, name: name.trim(), color })) }, t('tasks_save')));
}
export function LabelsPanel({ x, onClose }) {
  const t = x.t;
  const [name, setName] = useState('');
  const [color, setColor] = useState('#5d6878');
  const mine = x.myLabels || [];
  const add = async () => { const r = await x.act.write(b => x.api.labelCreate({ ...b, name: name.trim(), color })); if (r?.label) setName(''); };
  return h(Modal, { t, onClose, 'data-panel': 'labels' }, h(Head, { t, sub: t('tasks_labels_sub'), title: t('tasks_labels_h'), onClose }),
    mine.length ? h('div', null, ...mine.map(l => h(LabelRow, { key: `${l.id}:${l.name}:${l.color}`, x, label: l }))) : h('p', { className: 'aiot-muted' }, t('tasks_labels_none')),
    h(Field, { k: t('tasks_label_new') }, h('div', { className: 'aiot-bar' },
      h('input', { type: 'color', value: color, 'aria-label': t('tasks_color'), onChange: e => setColor(e.target.value) }),
      h('input', { type: 'text', className: 'aiot-sel', value: name, placeholder: t('tasks_label_name'), 'aria-label': t('tasks_label_name'), 'data-label-new': '1', onChange: e => setName(e.target.value), onKeyDown: e => { if (e.key === 'Enter' && name.trim()) add(); } }),
      h(Button, { small: true, kind: 'primary', disabled: !name.trim(), onClick: add }, t('tasks_label_create')))),
    h('p', { className: 'aiot-muted' }, t('tasks_labels_note')),
    h('div', { className: 'aiot-acts' }, h(Button, { onClick: onClose }, t('tasks_close_plain'))));
}

// ── 書き出し（CSV）と印刷用の表示。口からページごとに読み、画面で 1 つにする
export function ExportPanel({ x, kind, query, title, onClose }) {
  const t = x.t;
  const [res, setRes] = useState(null);
  useEffect(() => {
    let on = true;
    x.api.exportPages(query).then(pages => {
      if (!on) return;
      const projects = new Map(); const people = new Map(); const labels = new Map();
      for (const p of pages) { for (const pr of p.projects || []) projects.set(pr.id, pr.name); for (const pe of p.people || []) people.set(pe.userId, pe.name); for (const l of p.labels || []) labels.set(l.id, l.name); }
      const headers = Object.fromEntries(CSV_COLUMNS.map(c => [c, t(`tasks_csv_${c}`)]));
      setRes(exportCsv(pages, { headers, projectName: id => projects.get(id) || x.projectsById.get(id)?.name || '', nameOf: id => people.get(id) || x.nameOf(id) || id, labelOf: id => labels.get(id) || x.labelsById.get(id)?.name || '' }));
    }, err => { x.fail(err); onClose(); });
    return () => { on = false; };
  }, []);
  const save = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([res.csv], { type: 'text/csv;charset=utf-8' })); a.download = 'tasks.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); };
  const cols = ['project', 'path', 'kind', 'title', 'status', 'priority', 'dueDate', 'startsAt', 'assignee', 'labels', 'progress'];
  return h(Modal, { t, onClose, wide: true, 'data-panel': `export-${kind}` },
    h('div', { className: kind === 'print' ? 'aiot-print' : undefined },
      h(Head, { t, sub: t(kind === 'csv' ? 'tasks_export_csv' : 'tasks_export_print'), title, onClose }),
      !res ? h('p', { className: 'aiot-muted' }, t('loading')) : h('div', null,
        h('p', { className: 'aiot-muted' }, fill(t('tasks_export_note'), { n: res.rows.length })),
        kind === 'csv' ? h('textarea', { className: 'aiot-csv', readOnly: true, value: res.csv.replace(/^﻿/, ''), 'aria-label': t('tasks_export_csv') })
          : h('table', { className: 'aiot-perm' }, h('thead', null, h('tr', null, ...cols.map(c => h('th', { key: c }, t(`tasks_csv_${c}`))))), h('tbody', null, ...res.rows.map((r, i) => h('tr', { key: i }, ...cols.map(c => h('td', { key: c }, c === 'status' && r[c] ? t(`tasks_st_${r[c]}`) : c === 'kind' ? t(`tasks_kind_${r[c]}`) : c === 'priority' && r[c] ? t(`tasks_pr_${r[c]}`) : r[c])))))),
        h('div', { className: 'aiot-acts' }, kind === 'csv' ? h(Button, { kind: 'primary', onClick: save, 'data-csv-save': '1' }, t('tasks_export_save')) : h(Button, { kind: 'primary', onClick: () => window.print() }, t('tasks_export_print_go')), h(Button, { onClick: onClose }, t('tasks_close_plain'))))));
}
