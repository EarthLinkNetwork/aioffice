import {AssignmentBoard} from './assignment-board.mjs';
// 「予定とタスク」の画面（/:会社の prefix/plans）と左メニューの入口。
// 自分で足したタスクはどの会社で開いても同じ。AI の担当の仕事の写しは、その会社を開いた時だけ出る（読み書きは全部この plugin の人の口。会社は口の companyId だけ）。
// 今日の組・仕事の工程・自分の物の決まりは day-model（スマホアプリと同じ計算）。
// 主な入口は「秘書に話す」の欄（タスクボードの部品をそのまま使う）。手での追加は一覧の下の 1 行だけ。絞り込みはたたんで置く。
// 見え方・範囲・絞り込み・開いている物は URL に入れ、再読み込みと戻るで保つ。30 秒ごとに読み直す（板を開いている間は休む）
import { createElement as h, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useHostContext, usePluginData } from '@paperclipai/plugin-sdk/ui';
import { translator, pickLang, DICT } from '../../../office/src/i18n.mjs';
import { createApi } from '../../../office/src/api.mjs';
import { Button, Link, OFFICE_CSS } from '../../../office/src/controls.mjs';
import { AskBox, ASK_CSS } from '../../../board/src/ask.mjs';
import { secretaryStateOf, askGate, makeAskStore, sendAsk, newAskKey } from '../../../board/src/ask-lib.mjs';
import { browserLang } from '../../../board/src/board-lib.mjs';
import { sidebarHidden } from '../../../sidebar-gate.mjs';
import { TASKS_ROUTE } from '../manifest.mjs';
import { indexItems, subtreeIds } from '../lib/tree.mjs';
import { facets as facetsOf, normalizeFilter, DUE_PRESETS, SORTS, ASSIGNEE_NONE, ASSIGNEE_AI } from '../lib/filter.mjs';
import { createTasksApi } from './api.mjs';
import { TASKS_CSS, Rate, SharePill, Dot, Bar, canOn } from './parts.mjs';
import { ListView, KanbanView, CalendarView, TodayView, ArchivedView } from './views.mjs';
import { ItemDrawer, SharePanel, ConfirmPanel, AskSharePanel, HandoffPanel, MovePanel, NewProjectPanel, RenamePanel, ExportPanel, PermPanel, LabelsPanel } from './panels.mjs';
import {
  REFRESH_MS, fill, readView, viewSearch, projectIdOf, scopeKind, scopeForView, settleScope, railGroups, writable, moveTargets, listModel, kanbanModel, kanbanDrop, reorderPatch,
  calendarFrame, calendarDrop, undatedDrop, errorKey, needsConfirm, cannotSee, inProgress, bulkSummary, selectedRoots, undoKey, newOpId, quickAdd,
  setFilterValue, filterValue, filterCount, isFiltering, shiftCalendar, jstDate, STATUSES,
} from './view-lib.mjs';
import { mainOf, dayModel, caseBook, personalIds } from './day-model.mjs';

const consultStore = makeAskStore();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const here = () => (typeof window !== 'undefined' ? window.location : { pathname: '', search: '' });
const hasKey = k => Object.hasOwn(DICT.en, k);

// host: 包む画面（AI カンパニー）が渡す飛び先 { openInbox(鍵), hasInbox(鍵), openThread(課題の id), dailyTitle }。単独の画面では無い
// 会社ごとに作り直す（前の会社の AI の仕事と工程を残さない）
export function TasksPage({ host = null } = {}) {
  const ctx = useHostContext();
  return h(Page, { key: ctx.companyId, ctx, host });
}
function Page({ ctx: { companyId, companyPrefix }, host }) {
  const api = useMemo(() => createTasksApi(companyId), [companyId]);
  const office = useMemo(() => createApi(), []);
  const [lang, setLang] = useState(() => browserLang(typeof navigator === 'undefined' ? null : navigator));
  useEffect(() => { let on = true; office.launcherState().then(s => { if (on && s?.lang) setLang(pickLang(s.lang)); }, () => {}); return () => { on = false; }; }, [office]);
  const t = translator(lang);

  // URL の状態（見え方・範囲・カレンダー・並べ替え・絞り込み・開いている物）
  const [vs, setVsRaw] = useState(() => readView(here().search));
  const vsRef = useRef(vs); vsRef.current = vs;
  const setVs = useCallback((next, push = true) => {
    const v = typeof next === 'function' ? next(vsRef.current) : next;
    setVsRaw(v);
    try { const url = `${window.location.pathname}${viewSearch(v)}${window.location.hash}`; if (url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) window.history[push ? 'pushState' : 'replaceState'](window.history.state, '', url); } catch { /* URL を直せなくても画面は変わる */ }
  }, []);
  useEffect(() => { const pop = () => setVsRaw(readView(window.location.search)); window.addEventListener('popstate', pop); return () => window.removeEventListener('popstate', pop); }, []);

  const [advanced,setAdvanced]=useState(false);
  const [me, setMe] = useState(null);
  const [projects, setProjects] = useState(null);
  const [labels, setLabels] = useState({ labels: [], owners: {} });
  const [filters, setFilters] = useState([]);
  const [agents, setAgents] = useState(null);
  const [agentsErr, setAgentsErr] = useState(false);
  const [todayData, setTodayData] = useState(null);
  // 仕事の工程: loading（まだ読んでいない）・ok・pending（口がまだ確かめられない）・failed。読み直せない間は、前に読めた並びを残す
  const [plans, setPlans] = useState({ state: 'loading', list: [] });
  const [scopeData, setScopeData] = useState(null);
  const [detail, setDetail] = useState(null);
  const [extra, setExtra] = useState(null);
  const [panel, setPanel] = useState(null);
  const [toast, setToast] = useState(null);
  const [error, setError] = useState(null);
  const [loadErr, setLoadErr] = useState(null);
  const [lastOp, setLastOp] = useState(null);
  const [showUndo, setShowUndo] = useState(false);
  const [sel, setSel] = useState(() => new Set());
  const [stage, setStageState] = useState({});
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [foldDone, setFoldDone] = useState(false);
  const [later, setLater] = useState(() => new Set());
  const [filterOpen, setFilterOpen] = useState(() => filterCount(readView(here().search).filter) > 0);
  const [saveName, setSaveName] = useState(null);
  const [savedId, setSavedId] = useState('');
  const today = jstDate(Date.now());
  const calDate = vs.date || today;
  const kind = scopeKind(vs.scope);
  const pid = projectIdOf(vs.scope);

  const scopeQuery = useCallback(v => (projectIdOf(v.scope) ? { projectId: projectIdOf(v.scope) } : { scope: 'all' }), []);
  const seq = useRef(0);
  // 定期更新と複数行の完了後の再取得が重なっても、古い応答に戻さない。
  const baseRead = useRef(0);
  const loadBase = useCallback(async () => {
    const read = ++baseRead.current;
    // 今日の分が読めない時は「読めなかった」を持つ（読み込み中のままにしない）
    const [m, ps, ls, td] = await Promise.all([api.me(), api.projects(), api.labels().catch(() => null), api.today().catch(() => ({ failed: true }))]);
    if (read !== baseRead.current) return null;
    setMe(m); setProjects(ps?.projects || []); if (ls) setLabels(ls); setTodayData(td); setLastOp(m?.lastOp || null);
    return ps?.projects || [];
  }, [api]);
  const loadScope = useCallback(async () => {
    const v = vsRef.current; const my = ++seq.current;
    const k = scopeKind(v.scope);
    let data = null;
    if (k === 'today') data = { kind: 'today' };
    else if (k === 'archived') data = { kind: 'archived', ...(await api.archived()) };
    else if (v.view === 'calendar') { const f = calendarFrame(v.cal, v.date || jstDate(Date.now())); data = { kind: 'calendar', from: f.from, ...(await api.calendar({ from: f.from, to: f.to, ...scopeQuery(v), ...(isFiltering(v.filter) ? { f: normalizeFilter(v.filter) } : {}) })) }; }
    else data = { kind: 'items', ...(await api.items(scopeQuery(v))) };
    if (my === seq.current) setScopeData(data);
  }, [api, scopeQuery]);
  const loadPlans = useCallback(() => api.workPlans().then(r => setPlans(p => ({ state: r.ready ? 'ok' : 'pending', list: r.ready ? r.plans : p.list })), () => setPlans(p => ({ state: 'failed', list: p.list }))), [api]);
  const loadAll = useCallback(async () => {
    loadPlans(); // 別の plugin の口なので、返事を待たずにほかを出す
    try { const ps = await loadBase(); if (!ps) return; const s = settleScope(vsRef.current.scope, ps); if (s !== vsRef.current.scope) setVs(v => ({ ...v, scope: s }), false); await loadScope(); setLoadErr(null); }
    catch (err) { setLoadErr(err?.status === 403 ? errorKey(err, hasKey) : 'tasks_err_load'); }
  }, [loadBase, loadScope, loadPlans, setVs]);

  useEffect(() => { loadAll(); api.filters().then(r => setFilters(r?.filters || []), () => {}); api.agents().then(a => setAgents(Array.isArray(a) ? a : a?.items || []), () => { setAgents([]); setAgentsErr(true); }); }, [api]);
  useEffect(() => { setScopeData(null); setSel(new Set()); loadScope().catch(() => setLoadErr('tasks_err_load')); }, [vs.scope, vs.view, vs.cal, calDate, JSON.stringify(vs.view === 'calendar' ? vs.filter : null)]);
  // 30 秒ごとに読み直す。板（中身・公開・確かめ）を開いている間は休む
  const resting = useRef(false); resting.current = !!panel || !!vs.item;
  useEffect(() => { const id = setInterval(() => { if (!resting.current && document.visibilityState !== 'hidden') loadAll(); }, REFRESH_MS); return () => clearInterval(id); }, [loadAll]);

  // 開いている物の中身
  const reloadDetail = useCallback(async () => {
    const id = vsRef.current.item; if (!id) { setDetail(null); setExtra(null); return; }
    try {
      const d = await api.item(id); if (vsRef.current.item !== id) return; setDetail(d);
      const [c, hi, n] = await Promise.allSettled([api.comments(id), api.history(id), api.notes(id)]);
      if (vsRef.current.item === id) setExtra({ comments: c.value?.comments || [], history: hi.value?.events || [], notes: n.value?.notes || [] });
    } catch (err) { setError(errorKey(err, hasKey)); setVs(v => ({ ...v, item: null }), false); }
  }, [api, setVs]);
  useEffect(() => { setDetail(null); setExtra(null); if (vs.item) reloadDetail(); }, [vs.item]);

  const showToast = useCallback((text, href = null) => { setToast({ text, href, at: Date.now() }); }, []);
  useEffect(() => { if (!toast) return undefined; const id = setTimeout(() => setToast(null), 5000); return () => clearTimeout(id); }, [toast]);
  const fail = useCallback(err => setError(errorKey(err, hasKey)), []);

  // 書く操作。1 回の操作に 1 つの opId。見える人が増える時は確かめてから同じ opId で送り直す
  const versions = useRef(new Map()); // 自分の変更の答えに付いた版（読み直しが届く前の続きの変更に使う）
  const write = useCallback(async (send, opts = {}) => {
    const opId = newOpId(globalThis.crypto);
    const go = async (extraBody = {}) => {
      for (let i = 0; i < 4; i++) {
        try {
          const r = await send({ opId, ...extraBody });
          if (r?.item?.id && r.item.updatedAt) versions.current.set(r.item.id, r.item.updatedAt);
          setError(null);
          if (opts.bulk) { const s = bulkSummary(r); showToast([fill(t('tasks_bulk_done'), { n: s.changed }), ...s.refused.map(x => fill(t('tasks_bulk_refused'), { n: x.n, why: t(hasKey(`tasks_err_${x.reason}`) ? `tasks_err_${x.reason}` : 'tasks_err_failed') }))].join(' ')); setSel(new Set()); }
          else if (r?.nextItem) showToast(fill(t('tasks_next_made'), { date: r.nextItem.dueDate || '' }));
          else if (!opts.quiet) showToast(t('tasks_saved_ok'));
          await loadAll();
          if (opts.reload || vsRef.current.item) await reloadDetail();
          api.undoPeek().then(u => { setLastOp(u?.lastOp || null); setShowUndo(!!u?.lastOp?.undoable); }, () => {});
          return r || {};
        } catch (err) {
          if (inProgress(err) && i < 3) { await sleep(700); continue; }
          if (needsConfirm(err)) {
            if (opts.onConfirm) { opts.onConfirm(err.body, () => go({ ...extraBody, confirm: true })); return null; }
            setPanel({ kind: 'confirm', info: err.body, project: opts.project || null, onYes: () => go({ ...extraBody, confirm: true }) }); return null;
          }
          if (cannotSee(err) && opts.item) { setPanel({ kind: 'ask-share', info: err.body, item: opts.item }); return null; }
          setError(errorKey(err, hasKey));
          // ほかの人が先に変えていた: 中身の板の上にも断りを出し、いまの中身を読み直す
          if (err?.body?.reason === 'changed_first') { showToast(t('tasks_err_changed_first')); await loadAll(); await reloadDetail(); }
          return null;
        }
      }
      return null;
    };
    return go();
  }, [t, loadAll, reloadDetail, api, showToast]);

  const projectsById = useMemo(() => new Map((projects || []).map(p => [p.id, p])), [projects]);
  // 同じ名前のラベルが 2 人分ある時だけ、持ち主の名前を添える（dup）
  const labelsById = useMemo(() => {
    const ls = labels.labels || [];
    const owners = new Map(); for (const l of ls) { const k = String(l.name).toLowerCase(); owners.set(k, (owners.get(k) || new Set()).add(l.ownerUserId)); }
    return new Map(ls.map(l => [l.id, { ...l, dup: owners.get(String(l.name).toLowerCase()).size > 1 }]));
  }, [labels]);
  const roster = me?.roster || [];
  const nameOf = useCallback(id => roster.find(p => p.userId === id)?.name || null, [roster]);
  const scopeItems = scopeData?.kind === 'items' ? scopeData.items || [] : scopeData?.kind === 'calendar' ? [...new Map([...Object.values(scopeData.days || {}).flat().map(e => [e.item.id, e.item]), ...(scopeData.undated || []).map(i => [i.id, i])]).values()] : [];
  const itemsById = useMemo(() => {
    const m = new Map(scopeItems.map(i => [i.id, i]));
    for (const g of ['due', 'doing', 'mine', 'ai']) for (const i of todayData?.[g] || []) m.set(i.id, i);
    for (const e of todayData?.events || []) m.set(e.item.id, e.item);
    if (detail?.item) m.set(detail.item.id, detail.item);
    for (const c of detail?.children || []) m.set(c.id, c);
    return m;
  }, [scopeData, todayData, detail]);

  // ── スマホアプリと同じ計算（今日の組・仕事の工程・自分の物）
  const main = useMemo(() => mainOf(todayData, me, plans.list), [todayData, me, plans.list]);
  // 今日が読めなかった時も、読めている物と工程だけで「前の工程待ち」を決める（確かめ中のまま止めない）
  const todayFailed = !!todayData?.failed;
  const book = useMemo(() => caseBook(todayFailed ? mainOf({ today }, me, plans.list) : main, [...itemsById.values()], plans.list, detail), [todayFailed, main, me, itemsById, plans.list, detail]);
  const day = useMemo(() => (main ? dayModel(main, itemsById, { filter: vs.filter }) : null), [main, itemsById, vs.filter]);
  const dayAll = useMemo(() => (main ? dayModel(main, itemsById) : null), [main, itemsById]);
  // 範囲「自分の物」: すべてを読み、本人の未完了だけに絞る（今日が読めない間は決められないので null）
  const shown = useMemo(() => {
    if (kind !== 'mine' || !scopeData) return scopeData;
    if (!main) return null;
    const own = personalIds(main, scopeItems, plans.list);
    return scopeData.kind === 'calendar'
      ? { ...scopeData, days: Object.fromEntries(Object.entries(scopeData.days || {}).map(([d, list]) => [d, list.filter(e => own.has(e.item.id))])), undated: (scopeData.undated || []).filter(i => own.has(i.id)) }
      : { ...scopeData, items: scopeItems.filter(i => own.has(i.id)) };
  }, [kind, scopeData, main, plans.list]);
  // 開けない物の訳（辞書の key）。工程を読み終えるまでは、会社の依頼の子を開かせない（後の工程かもしれない）
  const shut = item => {
    if (book.locked.has(item.id)) return 'tasks_case_wait';
    return (plans.state === 'loading' || (!main && !todayFailed)) && item.parentId && item.work?.issueId ? 'tasks_case_checking' : null;
  };
  const hasWork = [...itemsById.values()].some(i => i.work);
  const todayNote = !todayFailed || !hasWork ? null
    : h('p', { className: 'aiot-err', role: 'status', 'data-today-part': '1' }, t('tasks_today_part'), ' ', h(Button, { kind: 'linkish', onClick: loadAll }, t('retry')));
  const planNote = !['failed', 'pending'].includes(plans.state) || !hasWork ? null
    : h('p', { className: plans.state === 'failed' ? 'aiot-err' : 'aiot-info', role: 'status', 'data-plans': plans.state }, t(plans.state === 'failed' ? 'tasks_plans_failed' : 'tasks_plans_pending'), ' ', h(Button, { kind: 'linkish', onClick: loadPlans }, t('retry')));

  const gate = useMemo(() => {
    if (!me || agents === null) return askGate({ loading: true });
    if (agentsErr) return askGate({ error: true });
    try { return askGate({ data: secretaryStateOf(me.secretaryAgentId ?? null, agents) }); } catch { return askGate({ error: true }); }
  }, [me, agents, agentsErr]);
  const issueHref = id => `/${encodeURIComponent(companyPrefix || '')}/board?case=${encodeURIComponent(id)}`;
  const sendConsult = text => sendAsk(consultStore, companyId, { body: text, secretaryId: gate.secretaryId, make: () => newAskKey(globalThis.crypto), create: p => office.createIssue(companyId, p) });

  const goScope = s => setVs(v => ({ ...v, scope: s, item: null }));
  const act = {
    write,
    // 見ていた版を一緒に送り、ほかの人が先に変えていたら口に断らせる（黙って上書きしない）
    patch: (item, p, o = {}) => {
      const rowVersion = [item.updatedAt, versions.current.get(item.id)].filter(Boolean).sort().pop();
      return write(b => api.itemPatch(item.id, { ...b, ...(rowVersion ? { rowVersion } : {}), ...p }), { ...o, item, project: projectsById.get(item.projectId) });
    },
    projectPatch: (project, p) => write(b => api.projectPatch(project.id, { ...b, ...p })),
    quickAdd: (title, opt2) => { const body = quickAdd(title, vs.scope, opt2);return body ? write(b => api.itemCreate({ ...b, ...body })) : null; },
    handoff: (item, agentId = null) => setPanel({ kind: 'handoff', item, agentId }),
    handoffSeen: (item, complete) => { if (!complete) setLater(s => new Set([...s, `h:${item.id}`])); return write(b => api.handoffSeen(item.handoff.id, { ...b, complete })); },
    later: id => setLater(s => new Set([...s, id])),
    dropStatus: (id, col) => { const item = itemsById.get(id); const p = kanbanDrop(item, col); return p ? act.patch(item, p) : null; },
    // 手で並べる（並べ替えが「手で並べた順」の時だけ）
    // キーボードで並べる（手で並べた順の時だけ）: 上へ = 1 つ前の行の前に置く・下へ = 1 つ後の行をこの行の前に置く
    nudge: (item, dir) => {
      const sibs = [...itemsById.values()].filter(i => i.projectId === item.projectId && (i.parentId ?? null) === (item.parentId ?? null) && !i.archivedAt).sort((a, b) => (a.sortKey ?? 0) - (b.sortKey ?? 0));
      const at = sibs.findIndex(i => i.id === item.id);
      if (dir < 0 && at > 0) return act.reorder(item.id, sibs[at - 1].id);
      if (dir > 0 && at >= 0 && at < sibs.length - 1) { const nx = sibs[at + 1]; return canOn(nx, 'item_edit', projectsById.get(nx.projectId)?.role) ? act.reorder(nx.id, item.id) : null; }
      return null;
    },
    reorder: (dragId, targetId) => { const item = itemsById.get(dragId); const p = item ? reorderPatch([...itemsById.values()], dragId, targetId) : null; return p ? act.patch(item, p, { quiet: true }) : null; },
    dropDay: (en, date) => {
      const item = itemsById.get(en.id); if (!item) return null;
      if (en.undated) { const p = undatedDrop(item, date); return p ? act.patch(item, p) : null; }
      const d = calendarDrop({ ...en, item }, date); if (!d) return null;
      return d.kind === 'split' ? write(b => api.occurrenceSplit(item.id, { ...b, occurrence: d.occurrence, patch: d.patch })) : act.patch(item, d.patch);
    },
  };
  const parentCandidates = item => {
    const idx = indexItems([...itemsById.values()].filter(i => i.projectId === item.projectId));
    const below = new Set(subtreeIds(idx, item.id));
    return [...itemsById.values()].filter(i => i.projectId === item.projectId && i.kind === 'task' && !i.archivedAt && !below.has(i.id) && i.id !== item.parentId);
  };
  const ownerLabels = ownerId => (ownerId === me?.userId ? labels.mine : labels.owners?.[ownerId]) || labels.owners?.[ownerId] || [];
  const x = {
    t, me: me || {}, today, api, act, projects: projects || [], projectsById, labelsById, itemsById, roster, agents: (agents || []).filter(a => a.id !== me?.secretaryAgentId),
    nameOf, ownerLabels, myLabels: labels.mine || [], manualSort: vs.sort === 'manual', sel, later, issueHref, askGate: gate, sendConsult, parentCandidates, goScope,
    open: id => setVs(v => ({ ...v, item: id })),
    toggle: id => setCollapsed(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; }),
    select: (id, on) => setSel(s => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; }),
    selectMany: (ids, on) => setSel(s => { const n = new Set(s); for (const id of ids) { if (on) n.add(id); else n.delete(id); } return n; }),
    setFoldDone, toast: showToast, fail, reloadDetail, reloadProjects: loadAll, panel: setPanel,
    addsToInbox: !pid,
    companyId, host, main, book, shut, planNote, todayNote, comments: id => office.comments(id),
    inboxHref: key => `/${encodeURIComponent(companyPrefix || '')}/ai-company#inbox/${encodeURIComponent(key)}`,
  };

  // ── 左の並び
  const groups = railGroups(projects, me?.userId);
  const pjBtn = p => h('button', { key: p.id, type: 'button', className: 'aiot-pj', 'aria-current': vs.scope === `p:${p.id}` ? 'true' : 'false', 'data-rail': p.id, onClick: () => goScope(`p:${p.id}`) },
    h('div', { className: 'aiot-pj-n' }, h('b', null, h(Dot, { color: p.color }), p.name), h('span', null, p.progress?.bar ? `${p.progress.percent ?? 0}%` : '—')),
    h(Bar, { pct: p.progress?.bar ? p.progress.percent : 0 }), h('div', null, h(SharePill, { t, project: p, userId: me?.userId })));
  const rail = h('aside', { className: 'aiot-rail', 'data-rail-list': '1' },
    h('button', { type: 'button', className: 'aiot-pj', 'aria-current': vs.scope === 'today' ? 'true' : 'false', 'data-rail': 'today', onClick: () => goScope('today') }, h('div', { className: 'aiot-pj-n' }, h('b', null, t('tasks_rail_today')), h('span', null, fill(t('tasks_n_items'), { n: dayAll ? dayAll.events.length + dayAll.count : 0 })))),
    h('button', { type: 'button', className: 'aiot-pj', 'aria-current': vs.scope === 'mine' ? 'true' : 'false', 'data-rail': 'mine', onClick: () => goScope('mine') }, h('div', { className: 'aiot-pj-n' }, h('b', null, t('tasks_rail_own')))),
    h('button', { type: 'button', className: 'aiot-pj', 'aria-current': vs.scope === 'all' ? 'true' : 'false', 'data-rail': 'all', onClick: () => goScope('all') }, h('div', { className: 'aiot-pj-n' }, h('b', null, t('tasks_rail_all')), h('span', null, groups.mine.length + groups.shared.length + groups.inbox.length))),
    h('div', { className: 'aiot-grp' }, t('tasks_rail_mine')), ...(groups.mine.length ? groups.mine.map(pjBtn) : [h('div', { key: 'mine-none', className: 'aiot-muted', style: { padding: '0 8px' } }, t('tasks_rail_mine_none'))]),
    h('button', { type: 'button', className: 'aiot-pj', 'data-new-project': '1', onClick: () => setPanel({ kind: 'new-project' }) }, h('div', { className: 'aiot-pj-n' }, h('span', null, t('tasks_rail_new')))),
    h('div', { className: 'aiot-grp' }, t('tasks_rail_shared')), ...(groups.shared.length ? groups.shared.map(pjBtn) : [h('div', { key: 'shared-none', className: 'aiot-muted', style: { padding: '0 8px' } }, t('tasks_rail_shared_none'))]),
    h('div', { className: 'aiot-grp' }, t('tasks_rail_inbox')), ...groups.inbox.map(pjBtn),
    h('div', { className: 'aiot-grp' }, t('tasks_rail_archived')),
    h('button', { type: 'button', className: 'aiot-pj', 'aria-current': vs.scope === 'archived' ? 'true' : 'false', 'data-rail': 'archived', onClick: () => goScope('archived') }, h('div', { className: 'aiot-pj-n' }, h('b', null, t('tasks_rail_archived')))));

  // ── 右の上: 見え方・検索・たたんだ絞り込み・「秘書に話す」
  const view = vs.view;
  const facetItems = kind === 'today' ? [...itemsById.values()] : scopeItems;
  const fc = facetsOf(facetItems, { labels: labels.labels || [], nameOf: id => nameOf(id) || id });
  const setF = (key, value, push = true) => setVs(v => ({ ...v, filter: setFilterValue(v.filter, key, value) }), push);
  const opt = (v, l) => h('option', { key: v || '_', value: v }, l);
  const project = pid ? projectsById.get(pid) : null;
  const exportQuery = { ...scopeQuery(vs), ...(isFiltering(vs.filter) ? { f: normalizeFilter(vs.filter) } : {}), ...(vs.sort !== 'manual' ? { sort: vs.sort, dir: vs.dir } : {}) };
  const exportTitle = project ? project.name : t('tasks_rail_all');
  const tool = h('div', { className: 'aiot-tool', 'data-tool': '1' },
    h('div', { className: 'aiot-bar' },
      h('span', { className: 'aiot-seg', role: 'group', 'aria-label': t('tasks_view') }, ...['list', 'kanban', 'calendar'].map(k => h(Button, { key: k, kind: 'tab', small: true, pressed: kind !== 'today' && kind !== 'archived' && view === k, 'data-view': k, onClick: () => setVs(v => ({ ...v, view: k, scope: scopeForView(v.scope), item: null })) }, t(`tasks_view_${k}`)))),
      h('input', { className: 'aiot-q', type: 'search', placeholder: t('tasks_search'), 'aria-label': t('tasks_search'), defaultValue: filterValue(vs.filter, 'q'), key: `q-${filterValue(vs.filter, 'q')}`, 'data-search': '1',
        onKeyDown: e => { if (e.key === 'Enter') setF('q', e.currentTarget.value.trim()); }, onBlur: e => { if (e.currentTarget.value.trim() !== filterValue(vs.filter, 'q')) setF('q', e.currentTarget.value.trim(), false); } }),
      h(Button, { small: true, pressed: filterOpen, onClick: () => setFilterOpen(o => !o), 'data-filter-toggle': '1' }, t('tasks_filter'), filterCount(vs.filter) ? ` (${filterCount(vs.filter)})` : '')),
    filterOpen ? h('div', { className: 'aiot-bar aiot-fold-body', 'data-filters': '1' },
      h('select', { className: 'aiot-sel', value: filterValue(vs.filter, 'labelIds'), 'aria-label': t('tasks_f_label'), onChange: e => setF('labelIds', e.target.value) }, opt('', t('tasks_f_label_all')), ...fc.labels.map(l => opt(l.id, l.ownerName ? `${l.name} (${l.ownerName})` : l.name))),
      h('select', { className: 'aiot-sel', value: filterValue(vs.filter, 'assignees'), 'aria-label': t('tasks_f_assignee'), onChange: e => setF('assignees', e.target.value) }, opt('', t('tasks_f_assignee_all')), ...fc.assignees.map(a => opt(a.userId, a.name)), opt(ASSIGNEE_NONE, t('tasks_no_assignee')), opt(ASSIGNEE_AI, t('tasks_f_ai'))),
      h('select', { className: 'aiot-sel', value: filterValue(vs.filter, 'statuses'), 'aria-label': t('tasks_f_status'), onChange: e => setF('statuses', e.target.value) }, opt('', t('tasks_f_status_all')), ...STATUSES.map(s => opt(s, t(`tasks_st_${s}`)))),
      h('select', { className: 'aiot-sel', value: filterValue(vs.filter, 'due'), 'aria-label': t('tasks_f_due'), onChange: e => setF('due', e.target.value) }, opt('', t('tasks_f_due_all')), ...DUE_PRESETS.map(d => opt(d, t(`tasks_due_${d}`)))),
      h('select', { className: 'aiot-sel', value: vs.sort, 'aria-label': t('tasks_sort'), onChange: e => setVs(v => ({ ...v, sort: e.target.value })) }, ...SORTS.map(s => opt(s, t(`tasks_sort_${s}`)))),
      h('select', { className: 'aiot-sel', value: filters.some(f => f.id === savedId) ? savedId : '', 'aria-label': t('tasks_saved'), 'data-saved': '1', onChange: e => { const f = filters.find(x2 => x2.id === e.target.value); setSavedId(f ? f.id : ''); if (f) setVs(v => ({ ...v, filter: normalizeFilter(f.filter) })); } }, opt('', t('tasks_saved')), ...filters.map(f => opt(f.id, f.name))),
      filters.some(f => f.id === savedId) ? h(Button, { small: true, kind: 'linkish', 'data-saved-remove': '1', onClick: async () => { const r = await write(() => api.filterRemove(savedId), { quiet: true }); if (r) { setSavedId(''); api.filters().then(rr => setFilters(rr?.filters || []), () => {}); } } }, t('tasks_saved_remove')) : null,
      saveName === null ? h(Button, { small: true, disabled: !isFiltering(vs.filter), onClick: () => setSaveName('') }, t('tasks_saved_add'))
        : h('span', { className: 'aiot-seg' }, h('input', { className: 'aiot-sel', autoFocus: true, value: saveName, placeholder: t('tasks_saved_name'), 'aria-label': t('tasks_saved_name'), onChange: e => setSaveName(e.target.value) }),
          h(Button, { small: true, kind: 'primary', disabled: !saveName.trim(), onClick: async () => { const r = await write(b => api.filterSave({ ...b, name: saveName.trim(), filter: normalizeFilter(vs.filter) })); if (r) { setSaveName(null); api.filters().then(rr => setFilters(rr?.filters || []), () => {}); } } }, t('tasks_save')),
          h(Button, { small: true, onClick: () => setSaveName(null) }, t('tasks_cancel'))),
      isFiltering(vs.filter) ? h(Button, { small: true, kind: 'linkish', onClick: () => setVs(v => ({ ...v, filter: {} })) }, t('tasks_f_clear')) : null,
      h(Button, { small: true, pressed: foldDone, onClick: () => setFoldDone(f => !f) }, t(foldDone ? 'tasks_fold_off' : 'tasks_fold_on')),
      h('span', { style: { marginLeft: 'auto' }, className: 'aiot-seg' }, h(Button, { small: true, kind: 'linkish', onClick: () => setPanel({ kind: 'labels' }), 'data-labels-manage': '1' }, t('tasks_labels_manage')),
        // 書き出しの口は「自分の物」に絞れないので、その範囲では出さない（ほかの人の物まで書き出さない）
        ...(kind === 'mine' ? [] : ['csv', 'print'].map(k => h(Button, { key: k, small: true, kind: 'linkish', onClick: () => setPanel({ kind: 'export', exportKind: k }), 'data-export': k }, t(`tasks_export_${k}`)))))) : null,
    h('div', { 'data-tasks-ask': '1' }, h(AskBox, { api: office, t, companyId, gate, placeholderKey: 'tasks_ask_ph', onReload: loadAll, onOpen: id => showToast(t('tasks_ask_sent'), issueHref(id)) })));

  // ── プロジェクトの頭
  const head = project ? h('div', null,
    project.role === 'view' ? h('div', { className: 'aiot-ro', 'data-view-only': '1' }, fill(t('tasks_ro_project'), { name: project.ownerName || '' }), ' ', t('tasks_ro_assignee_can'), ' ', h(Button, { small: true, kind: 'linkish', onClick: () => setPanel({ kind: 'perm' }) }, t('tasks_perm_h'))) : null,
    h('div', { className: 'aiot-ph', 'data-project-head': project.id },
      h('h2', null, h(Dot, { color: project.color }), project.name), h(Rate, { t, progress: project.progress }), h(SharePill, { t, project, userId: me?.userId }),
      h('div', { className: 'aiot-ph-r' },
        project.role === 'owner' && !project.isInbox ? h(Button, { small: true, onClick: () => setPanel({ kind: 'share', project }), 'data-share-open': '1' }, t('tasks_share_open')) : null,
        project.role === 'owner' && !project.isInbox ? h('details', null, h('summary', { className: 'aiot-muted' }, t('tasks_more')),
          h('div', { className: 'aiot-acts', style: { marginTop: 6 } },
            h(Button, { small: true, onClick: () => write(b => api.projectDuplicate(project.id, b)) }, t('tasks_duplicate')),
            h(Button, { small: true, onClick: () => act.projectPatch(project, { isTemplate: true }) }, t('tasks_make_template')),
            h(Button, { small: true, onClick: () => setPanel({ kind: 'rename', project }) }, t('tasks_rename')),
            h(Button, { small: true, onClick: async () => { if (await act.projectPatch(project, { archived: true })) goScope('all'); } }, t('tasks_archive')))) : null,
        project.role === 'edit' ? h('span', { className: 'aiot-muted' }, fill(t('tasks_owner_only'), { name: project.ownerName || '' })) : null,
        project.role !== 'owner' ? h(Button, { small: true, kind: 'linkish', onClick: () => setPanel({ kind: 'perm' }) }, t('tasks_perm_h')) : null))) : null;

  // ── 取り消しの帯・まとめて選ぶ帯
  const undoBand = showUndo && lastOp?.undoable ? h('div', { className: 'aiot-undo', 'data-undo': '1' }, h('b', null, t('tasks_undo')), h('span', null, fill(t(hasKey(undoKey(lastOp)) ? undoKey(lastOp) : 'tasks_undo_any'), { n: lastOp.count })),
    h(Button, { small: true, kind: 'primary', onClick: async () => { const r = await write(b => api.undo({ ...b, target: lastOp.opId }), { quiet: true }); if (r) { showToast(t('tasks_undone')); setShowUndo(false); } }, 'data-undo-go': '1' }, t('tasks_undo_go')),
    h('span', { className: 'aiot-muted' }, t('tasks_undo_note')), h(Button, { kind: 'linkish', onClick: () => setShowUndo(false) }, t('tasks_close'))) : null;
  const selIds = [...sel].filter(id => itemsById.has(id));
  const labelPool = [...new Map([...(labels.mine || []), ...Object.values(labels.owners || {}).flat()].map(l => [l.id, l])).values()];
  const bulk = patch => write(b => api.bulk({ ...b, itemIds: selIds, patch }), { bulk: true });
  // まとめて変える帯は、選んでから「変える」を押して 1 回で書く（閉じた選ぶ欄の上の矢印・日付を打つ途中で、選んだ全部を変えない）
  const bulkPatch = {
    ...(stage.status ? { status: stage.status } : {}), ...(stage.dueDate ? { dueDate: stage.dueDate } : {}),
    ...(stage.assignee ? { assigneeUserId: stage.assignee === '-' ? null : stage.assignee } : {}), ...(stage.label ? { labelIdsAdd: [stage.label] } : {}),
  };
  const setStage = (k, v) => setStageState(st => ({ ...st, [k]: v }));
  const bulkBand = selIds.length ? h('div', { className: 'aiot-bulk', 'data-bulk': String(selIds.length) }, h('b', null, fill(t('tasks_bulk_n'), { n: selIds.length })),
    h('select', { className: 'aiot-sel', value: stage.status || '', 'aria-label': t('tasks_change_status'), 'data-bulk-status': '1', onChange: e => setStage('status', e.target.value) }, opt('', t('tasks_bulk_status')), ...STATUSES.map(s => opt(s, t(`tasks_st_${s}`)))),
    h('input', { type: 'date', className: 'aiot-sel', value: stage.dueDate || '', 'aria-label': t('tasks_change_due'), 'data-bulk-due': '1', onChange: e => setStage('dueDate', e.target.value) }),
    h('select', { className: 'aiot-sel', value: stage.assignee || '', 'aria-label': t('tasks_change_assignee'), onChange: e => setStage('assignee', e.target.value) }, opt('', t('tasks_bulk_assignee')), opt('-', t('tasks_no_assignee')), ...roster.map(p => opt(p.userId, p.name))),
    h('select', { className: 'aiot-sel', value: stage.label || '', 'aria-label': t('tasks_label_add'), onChange: e => setStage('label', e.target.value) }, opt('', t('tasks_bulk_label')), ...labelPool.map(l => opt(l.id, l.name))),
    h(Button, { small: true, kind: 'primary', disabled: !Object.keys(bulkPatch).length, 'data-bulk-apply': '1', onClick: async () => { const r = await bulk(bulkPatch); if (r) setStageState({}); } }, t('tasks_bulk_apply')),
    h('select', { className: 'aiot-sel', value: '', 'aria-label': t('tasks_move'), onChange: e => e.target.value && setPanel({ kind: 'move', ids: selectedRoots(selIds, itemsById), dst: e.target.value }) }, opt('', t('tasks_bulk_move')), ...moveTargets(projects, null).map(p => opt(p.id, p.name))),
    h(Button, { small: true, onClick: () => bulk({ archived: true }) }, t('tasks_archive')),
    h(Button, { small: true, kind: 'linkish', onClick: () => setSel(new Set()), style: { marginLeft: 'auto' } }, t('tasks_bulk_clear')),
    h('span', { className: 'aiot-muted', style: { flexBasis: '100%' } }, t('tasks_bulk_note'))) : null;

  // ── 右の中身
  let body;
  // 断られた・読めなかった時は、上の断りの文だけにする（読み込み中と見分けがつくように）
  if (loadErr && (!projects || !me)) body = null;
  else if (!projects || !me) body = h('p', { className: 'aiot-muted' }, t('loading'));
  else if (kind === 'today') body = h(TodayView, { x, day, failed: !!todayData?.failed, filtering: isFiltering(vs.filter), onRetry: loadAll });
  else if (kind === 'archived') body = h(ArchivedView, { x, data: scopeData?.kind === 'archived' ? scopeData : null });
  else if (kind === 'mine' && todayData?.failed) body = h('p', { className: 'aiot-err', role: 'alert', 'data-today-err': '1' }, t('tasks_today_err'), ' ', h(Button, { kind: 'linkish', onClick: loadAll }, t('retry')));
  else if (!shown || (view === 'calendar') !== (shown.kind === 'calendar')) body = h('p', { className: 'aiot-muted' }, t('loading'));
  else if (view === 'kanban') body = h(KanbanView, { x, cols: kanbanModel(shown.items, { filter: vs.filter, today, sort: vs.sort, dir: vs.dir }) });
  else if (view === 'calendar') body = h(CalendarView, { x, mode: vs.cal, date: calDate, data: shown, onMode: m => setVs(v => ({ ...v, cal: m })), onShift: n => setVs(v => ({ ...v, date: shiftCalendar(v.cal, v.date || today, n) })), onToday: () => setVs(v => ({ ...v, date: null })) });
  else {
    const ids = project ? [project.id] : [...groups.mine, ...groups.shared, ...groups.inbox].map(p => p.id);
    const model = listModel(shown.items, { projectIds: ids, collapsed, filter: vs.filter, today, foldDone, sort: vs.sort, dir: vs.dir });
    const canAdd = project ? canOn({}, 'item_add', project.role) : true;
    body = h(ListView, { x, groups: model, multi: !project, canAdd, filtering: isFiltering(vs.filter) });
  }

  // ── 板
  let over = null;
  const close = () => setPanel(null);
  if (panel?.kind === 'share') over = h(SharePanel, { x, project: panel.project, onClose: close });
  else if (panel?.kind === 'confirm') over = h(ConfirmPanel, { x, info: panel.info, project: panel.project, onYes: panel.onYes, onClose: close });
  else if (panel?.kind === 'ask-share') over = h(AskSharePanel, { x, info: panel.info, item: panel.item, project: projectsById.get(panel.item.projectId), onClose: close });
  else if (panel?.kind === 'handoff') over = h(HandoffPanel, { x, item: panel.item, agentId: panel.agentId, detail: detail?.item?.id === panel.item.id ? detail : null, onClose: close });
  else if (panel?.kind === 'move') over = h(MovePanel, { x, ids: panel.ids, dst: panel.dst || null, onClose: close });
  else if (panel?.kind === 'new-project') over = h(NewProjectPanel, { x, onClose: close });
  else if (panel?.kind === 'rename') over = h(RenamePanel, { x, project: panel.project, onClose: close });
  else if (panel?.kind === 'export') over = h(ExportPanel, { x, kind: panel.exportKind, query: exportQuery, title: exportTitle, onClose: close });
  else if (panel?.kind === 'perm') over = h(PermPanel, { t, onClose: close });
  else if (panel?.kind === 'labels') over = h(LabelsPanel, { x, onClose: close });
  const drawer = vs.item && !panel ? h(ItemDrawer, { key: `${companyId}:${vs.item}`, x, detail: detail?.item?.id === vs.item ? detail : null, extra, onClose: () => setVs(v => ({ ...v, item: null })) }) : null;

  return h('div', { className: 'aio aiot', 'data-tasks': kind === 'project' ? `p:${pid}` : kind, 'data-tasks-view': view },
    h('style', null, OFFICE_CSS + ASK_CSS + TASKS_CSS),
    h('div', { className: 'aiot-ttl' }, h('h1', null, t('tasks_page_title')), h('span', { className: 'aiot-muted' }, t('tasks_lead'))),
    loadErr ? h('p', { className: 'aiot-err', role: 'alert', 'data-load-err': '1' }, t(loadErr), ' ', h(Button, { kind: 'linkish', onClick: loadAll }, t('retry'))) : null,
    error ? h('p', { className: 'aiot-err', role: 'alert', 'data-err': error }, t(hasKey(error) ? error : 'tasks_err_failed'), ' ', h(Button, { kind: 'linkish', onClick: () => setError(null) }, t('tasks_close'))) : null,
    host && me?.assignments && h(AssignmentBoard,{t,board:me.assignments,api,reload:loadAll,advanced,onAdvanced:setAdvanced,open:id=>setVs(v=>({...v,item:id}))}),
    (!host || !me?.assignments || advanced) && h('div', { className: 'aiot-body' }, rail,
      h('div', { style: { minWidth: 0 } }, tool, undoBand, head, bulkBand, kind === 'archived' ? null : planNote, kind === 'all' || kind === 'project' ? todayNote : null, body)),
    drawer, over,
    toast ? h('div', { className: 'aiot-toast', role: 'status', 'data-toast': '1' }, toast.text, toast.href ? h('a', { href: toast.href }, t('tasks_open_talk')) : null) : null);
}

// 本体の横の一覧の入口（「タスクボード」「秘書」とは別の行）
export function TasksSidebarLink({ context }) {
  const prefix = context?.companyPrefix || '';
  const [lang, setLang] = useState(() => browserLang(typeof navigator === 'undefined' ? null : navigator));
  useEffect(() => { let on = true; createApi().launcherState().then(s => { if (on && s?.lang) setLang(pickLang(s.lang)); }, () => {}); return () => { on = false; }; }, []);
  const gate = usePluginData('sidebar', { companyId: context?.companyId });
  if (!prefix || sidebarHidden(gate)) return null;
  const t = translator(lang);
  const mark = h('span', { 'aria-hidden': 'true', style: { display: 'inline-block', width: 10, height: 10, borderRadius: 2, border: '2px solid var(--aio-accent)', transform: 'rotate(45deg) scale(.85)' } });
  return h('div', { className: 'aio', 'data-tasks-sidebar': '1' }, h('style', null, OFFICE_CSS),
    h(Link, { kind: 'nav', href: `/${encodeURIComponent(prefix)}/${TASKS_ROUTE}`, 'data-tasks-nav': '1' }, mark, t('tasks_sidebar')));
}
