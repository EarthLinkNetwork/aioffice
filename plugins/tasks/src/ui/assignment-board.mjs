import { createElement as h, useEffect, useState } from 'react';
import { newOpId } from './view-lib.mjs';

const labels = (t) => ({
  todo: t('tasks_scope_todo'),
  backlog: t('tasks_scope_todo'),
  doing: t('tasks_scope_doing'),
  in_progress: t('tasks_scope_doing'),
  working: t('tasks_scope_ai'),
  queued: t('tasks_scope_queued'),
  review: t('tasks_scope_review'),
  in_review: t('tasks_scope_review'),
  waiting: t('tasks_scope_review'),
  blocked: t('tasks_scope_blocked'),
  failed: t('tasks_scope_check'),
  done: t('tasks_scope_done'),
});
export function AssignmentBoard({ t, board, api, reload, open, advanced, onAdvanced }) {
  const [choice, choose] = useState('company');
  const [filter, pick] = useState('list');
  const [project, setProject] = useState('');
  const [draft, setDraft] = useState(null);
  const [saving, save] = useState(false);
  const [failed, fail] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(id);
  }, []);
  const companies = board.companies.filter((c) => c.expires > now);
  const current = companies.find((c) => c.id === board.current);
  const personal = (board.personal || []).map((i) => ({ ...i, source: t('tasks_scope_personal') }));
  const companyRows = (c) => c.items.map((i) => ({ ...i, source: c.name, companyId: c.id }));
  const sets = {
    company: current ? companyRows(current) : [],
    personal,
    all: [...companies.flatMap(companyRows), ...personal],
  };
  const [pending] = useState(() => new Map());
  const [previous] = useState(() => new Map());
  const [, redraw] = useState(0);
  const [toggleError, setToggleError] = useState(false);
  async function toggle(i) {
    if (!i.canToggle || !i.local || i.ai || !i.updatedAt) return;
    const active = pending.get(i.id);
    const current = active?.target ?? i.status;
    if (current !== 'done') previous.set(i.id,current);
    const target = current === 'done' ? previous.get(i.id) ?? 'todo' : 'done';
    setToggleError(false);
    redraw(n=>n+1);
    if (active) { active.target = target; return; }
    const entry = {target};
    pending.set(i.id,entry);
    let rowVersion = i.updatedAt;
    try {
      for (;;) {
        const status = entry.target;
        const {item} = await api.itemPatch(i.id,{status,rowVersion,opId:newOpId(globalThis.crypto)});
        if (item?.status !== status || !item.updatedAt) throw Error('status');
        rowVersion = item.updatedAt;
        if (entry.target !== status) continue;
        await reload();
        if (entry.target === status) break;
      }
    } catch {
      setToggleError(true);
      await reload();
    } finally {
      pending.delete(i.id);
      redraw(n=>n+1);
    }
  }
  const rows = sets[choice].map(i=>({...i,status:pending.get(i.id)?.target ?? i.status}));
  const shown = rows.filter(
    (i) =>
      (!project || i.project === project) &&
      (filter === 'list' || (filter === 'done' ? i.status === 'done' : i.status !== 'done' && (filter !== 'ai' || i.ai))),
  );
  const button = (label, onClick, active = false) =>
    h('button', { type: 'button', disabled:saving, key: label, onClick, 'aria-pressed': active }, label);
  const submit = async (e) => {
    e.preventDefault();
    if (saving || !draft.title.trim()) return;
    save(true);
    fail(false);
    try {
      await api.itemCreate({
        opId: draft.id,
        title: draft.title.trim(),
        kind: 'task',
        ...(draft.place ? { placeCompanyId: draft.place } : {}),
      });
      choose(!draft.place ? 'personal' : draft.place === board.current ? 'company' : 'all');
      setProject('');
      pick('list');
      setDraft(null);
      await reload();
    } catch {
      fail(true);
    } finally {
      save(false);
    }
  };
  return h(
    'section',
    { className: 'task-scopes' },
    h(
      'style',
      null,
      `
    .task-scopes{margin:12px 0 20px;color:#27342e}.task-scopes .strip{display:flex;gap:9px;align-items:center;flex-wrap:wrap;margin:14px 0}
    .task-scopes button,.task-scopes select,.task-scopes input{font:inherit;border:1px solid #dbddd7;background:#fff;color:#33443c;border-radius:8px;padding:8px 12px;cursor:pointer}
    .task-scopes button[aria-pressed=true],.task-scopes .add{background:#ad4119;color:white;border-color:#ad4119}
    .task-scopes .sheet{background:white;border:1px solid #e4e3dc;border-radius:12px;overflow:hidden}
    .task-scopes .line{display:grid;grid-template-columns:minmax(0,1fr) 20% 16% 12%;gap:8px;padding:14px;border-bottom:1px solid #eeeee8;align-items:center;overflow-wrap:anywhere}
    .task-scopes .line button{color:#88421f;border:none;padding:0;text-align:left}.task-scopes .line:last-child{border:0}
    .task-scopes small{display:block;color:#637169}.task-scopes .heading{background:#fafaf7;font-size:12px}
    .task-scopes .tick{display:inline-grid;place-items:center;width:22px;height:22px;border:2px solid #62776e;border-radius:50%;vertical-align:middle}
    .task-scopes [aria-checked=true] .tick{background:#236948;color:white;border-color:#236948}
    .task-scopes [role=checkbox]:hover .tick{box-shadow:0 0 0 4px #e0efe6}
    @media(max-width:740px){.task-scopes .line{grid-template-columns:1fr 1fr}.task-scopes .heading{display:none}}
    `,
    ),
    h(
      'div',
      { className: 'strip' },
      ...Object.entries({
        company: t('tasks_scope_company'),
        personal: t('tasks_scope_personal'),
        all: t('tasks_scope_all'),
      }).map(([key, title]) =>
        button(
          title + ' ' + sets[key].filter((i) => i.status !== 'done').length,
          () => {
            choose(key);
            setProject('');
            pick('list');
            setDraft(null);
            onAdvanced(false);
          },
          !advanced && choice === key,
        ),
      ),
      button(t('tasks_scope_detail'), () => onAdvanced(!advanced), advanced),
    ),
    !advanced &&
      h(
        'div',
        null,
        h(
          'div',
          { className: 'strip' },
          h(
            'strong',
            { style: { fontSize: 18, marginRight: 'auto' } },
            choice === 'company'
              ? (current?.name || t('tasks_scope_company')) + t('tasks_scope_suffix')
              : choice === 'all'
                ? t('tasks_scope_all')
                : t('tasks_scope_private'),
          ),
          h(
            'button',
            {
              className: 'add', disabled:saving,
              onClick: () => {
                fail(false);
                setDraft({
                  id: newOpId(globalThis.crypto),
                  title: '',
                  place: choice === 'company' ? current?.id || '' : '',
                });
              },
            },
            t('tasks_scope_add'),
          ),
        ),
        draft &&
          h(
            'form',
            { className: 'strip', onSubmit: submit },
            h(
              'select',
              {
                'aria-label': t('tasks_scope_place'),
                value: draft.place, disabled:saving,
                onChange: (e) => setDraft({ ...draft, id:newOpId(globalThis.crypto), place: e.target.value }),
              },
              h('option', { value: '' }, t('tasks_scope_personal')),
              ...companies.map((c) => h('option', { key: c.id, value: c.id }, c.name)),
            ),
            h('input', {
              required: true,
              'aria-label': t('tasks_scope_title'),
              placeholder: t('tasks_scope_title'),
              value: draft.title, disabled:saving,
              onChange: (e) => setDraft({ ...draft, id:newOpId(globalThis.crypto), title: e.target.value }),
            }),
            h(
              'button',
              { disabled: saving || (!!draft.place && !companies.some((c) => c.id === draft.place)) },
              t('tasks_scope_save'),
            ),
            button(t('tasks_scope_cancel'), () => setDraft(null)),
            failed && h('span', { role: 'alert' }, t('tasks_scope_failed')),
          ),
        choice !== 'personal' &&
          (board.incomplete || companies.length !== board.companies.length || !current) &&
          h('p', { role: 'status' }, t('tasks_scope_missing'), button(t('tasks_scope_reload'), reload)),
        h(
          'div',
          { className: 'strip' },
          ...Object.entries({ list:t('tasks_scope_list'), open: t('tasks_scope_open'), ai: t('tasks_scope_ai'), done: t('tasks_scope_done') }).map(
            ([k, v]) => button(v, () => pick(k), filter === k),
          ),
          h(
            'select',
            { value: project, 'aria-label': t('tasks_scope_project'), onChange: (e) => setProject(e.target.value) },
            h('option', { value: '' }, t('tasks_scope_projects')),
            ...[...new Set(rows.map((i) => i.project).filter(Boolean))].map((v) =>
              h('option', { key: v, value: v }, v),
            ),
          ),
        ),
        h(
          'div',
          { className: 'sheet' },
          toggleError && h('p',{role:'alert'},t('tasks_err_failed')),
          h(
            'div',
            { className: 'line heading' },
            ...[t('tasks_scope_task'), t('tasks_scope_source'), t('tasks_scope_state'), t('tasks_scope_due')].map((x) =>
              h('span', { key: x }, x),
            ),
          ),
          ...shown.map((i) =>
            h(
              'div',
              { key: JSON.stringify([i.companyId, i.id]), className: 'line', 'data-assignment': i.id },
              h(
                'div',
                {style:{display:'flex',alignItems:'center'}},
                i.canToggle && i.local && !i.ai && i.updatedAt ? h('button',{
                  type:'button',role:'checkbox','aria-checked':i.status==='done','aria-label':i.source+' '+i.title,
                  onClick:()=>toggle(i),style:{flex:'0 0 48px',height:48,textAlign:'center'}
                },h('span',{className:'tick'},i.status==='done'?'✓':'')) : h('span',{style:{flex:'0 0 48px'}},''),
                h('div',{style:{minWidth:0,textDecoration:i.status==='done'?'line-through':'none'}},
                i.local && (!i.ai || i.companyId === board.current)
                  ? h('button', { onClick: () => open(i.id) }, i.title)
                  : h('strong', null, i.title),
                h('small', null, i.ref || i.project)),
              ),
              h('span', null, i.source),
              h('span', null, labels(t)[i.status] || i.status),
              h('span', null, i.due || '—'),
            ),
          ),
          !shown.length &&
            h(
              'p',
              { style: { padding: 16 } },
              choice === 'company' && !current ? t('tasks_scope_unavailable') : t('tasks_scope_empty'),
            ),
        ),
        h('small', null, t('tasks_scope_note')),
      ),
  );
}
