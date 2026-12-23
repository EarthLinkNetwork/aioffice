// AI カンパニーの全画面の画面（/:会社の prefix/ai-company）と、左メニューの 1 行。
// 見た目の契約: docs/mocks/paperclip-ai-company-console.html（v2）。JSX を使わず createElement で書く。
// 認可は worker の enter が決める（member でなければ断られる）。中身の読み書きは本体の口が、開いている人の権限で確かめる。
// どの画面を開いているかは URL の #（例 #inbox・#secretary/<話の id>）に持つ。? は中で使う画面（tasks・board）が使う
import { createElement as h, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useHostContext, usePluginAction, usePluginData } from '@paperclipai/plugin-sdk/ui';
import { MENU, deniedText, hashOf, parseHash } from './menu.mjs';
import { createConsoleApi } from './api.mjs';
import { AC_CSS, useLoad } from './parts.mjs';
import { Dashboard } from './dashboard.mjs';
import { Inbox } from './inbox.mjs';
import { Company, Daily, Office, Secretary, Settings, TaskBoard } from './sections.mjs';

// 左メニューの 1 行（🏢 AI カンパニー）。押すと会社ごとの全画面の画面へ
export function CompanyConsoleSidebarLink({ context } = {}) {
  const ctx = context || {};
  if (!ctx.companyPrefix) return null;
  return h('a', {
    href: `/${encodeURIComponent(ctx.companyPrefix)}/ai-company`,
    style: { display: 'block', padding: '6px 12px', color: 'inherit', textDecoration: 'none' },
  }, '🏢 AI カンパニー');
}

function useAction(key) {
  const fn = usePluginAction(key);
  const ref = useRef(fn); ref.current = fn;
  return useCallback(p => ref.current(p), []);
}

// 見る範囲（switcher）。一覧は、本体がその人の member の会社だけに絞った物
function ScopeSwitcher({ x, name }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const off = e => { if (e.type === 'keydown' ? e.key === 'Escape' : !box.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', off);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', off); };
  }, [open]);
  const list = [...(x.companies.data || [])].sort((a, b) => Number(b.companyId === x.companyId) - Number(a.companyId === x.companyId));
  return h('div', { className: 'ac-who', ref: box }, '見る範囲',
    h('button', { type: 'button', className: 'ac-sel', 'aria-haspopup': 'true', 'aria-expanded': open ? 'true' : 'false', onClick: () => setOpen(o => !o) }, `${name} ▾`),
    open ? h('div', { className: 'ac-menu-pop' },
      list.map(c => h('button', { type: 'button', key: c.companyId, className: c.companyId === x.companyId ? 'on' : '', disabled: !c.prefix, onClick: () => { setOpen(false); x.goCompany(c); } }, c.name)),
      h('small', null, x.companies.error ? '一覧を読めませんでした。' : 'あなたの権限で見られる物だけ。')) : null);
}

const VIEWS = {
  dashboard: x => h(Dashboard, { x }), office: x => h(Office, { x }), inbox: (x, arg) => h(Inbox, { x, focus: arg }), secretary: (x, arg) => h(Secretary, { x, talkId: arg }),
  taskboard: x => h(TaskBoard, { x }), dailytimes: x => h(Daily, { x }), company: (x, arg) => h(Company, { x, tab: arg }), settings: x => h(Settings, { x }),
};

// member だと確かめた後の画面。会社ごとに作り直す（前の会社の値を残さない）
function Console({ companyId, prefix, company }) {
  const [at, setAt] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const f = () => setAt(parseHash(window.location.hash));
    window.addEventListener('popstate', f); window.addEventListener('hashchange', f);
    return () => { window.removeEventListener('popstate', f); window.removeEventListener('hashchange', f); };
  }, []);
  const open = useCallback((id, arg = null) => {
    try { window.history.pushState({}, '', `${window.location.pathname}${hashOf(id, arg)}`); } catch { /* 履歴に積めなくても開く */ }
    setAt({ id, arg });
  }, []);
  const api = useMemo(() => createConsoleApi(companyId), [companyId]);
  const settingsQ = usePluginData('settings', { companyId });
  const me = useLoad(() => api.base.me().then(s => s?.user || null), [api], 0);
  const meId = me.data?.id || null, on = id => at.id === 'dashboard' || at.id === id;
  const none = Promise.resolve(undefined);
  // 決めてほしい事はどの画面でも読む（左のバッジ）。ほかは、使う画面を開いている間だけ
  const decide = useLoad(() => (me.loading ? none : api.decide(meId)), [api, me.loading, meId], 90000);
  const hasApproval = !!decide.data?.rows.some(r => r.kind === 'approval');
  const approvals = useLoad(() => (hasApproval ? api.base.approvals(companyId) : none), [api, hasApproval], 60000);
  const agents = useLoad(() => (on('company') || on('secretary') ? api.agents() : none), [api, on('company') || on('secretary')]);
  const work = useLoad(() => (on('company') ? api.work() : none), [api, on('company')], 60000);
  const secretary = useLoad(() => api.secretary(), [api], 0);
  const secId = secretary.data?.id || null;
  const talks = useLoad(() => (secId && on('secretary') ? api.talks(secId) : none), [api, secId, on('secretary')], 15000);
  const today = useLoad(() => (on('taskboard') ? api.today() : none), [api, on('taskboard')], 60000);
  const companies = useLoad(() => api.companies(), [api], 0);
  // 別の会社へは、本体の navigate を使わない（今の会社の prefix を必ず前に付けるので /今の会社/別の会社/… になり「Page not found」になる）。開いているメニューは保つ
  const goCompany = useCallback(c => { if (c.prefix && c.companyId !== companyId) window.location.assign(`/${encodeURIComponent(c.prefix)}/ai-company${hashOf(at.id)}`); }, [companyId, at.id]);
  const settings = settingsQ.data;
  const x = { companyId, prefix, path: `/${encodeURIComponent(prefix || '')}/ai-company`, api, open, goCompany, settings, me: me.data, meFailed: !me.loading && !me.data, decide, approvals, agents, work, secretary, talks, today, companies };
  const cur = MENU.find(m => m.id === at.id), n = decide.data?.rows.length || 0;
  return h('div', { className: 'acframe', 'data-section': at.id }, h('style', null, AC_CSS),
    h('nav', { className: 'ac-nav', 'aria-label': 'AI カンパニー' },
      h('div', { className: 'ac-brand' }, `🏢 ${company.name}の AI カンパニー`, h('small', null, me.data ? `${me.data.name || me.data.email} でログイン中` : '')),
      h('div', { className: 'ac-menu' }, MENU.map(m => h('button', { type: 'button', key: m.id, className: `ac-link${at.id === m.id ? ' on' : ''}`, 'aria-current': at.id === m.id ? 'page' : undefined, onClick: () => open(m.id) },
        h('span', null, `${m.icon} ${m.label}`), m.id === 'inbox' && n ? h('span', { className: 'ac-b' }, n) : null))),
      h('div', { className: 'ac-foot' }, '担当・課題を手で見る: ', h('a', { href: `/${encodeURIComponent(prefix || '')}` }, 'Paperclip ↗'))),
    h('main', { className: 'ac-main' },
      h('div', { className: 'ac-top' }, h('h1', null, `${cur.icon} ${cur.label}`), h(ScopeSwitcher, { x, name: company.name })),
      settings ? VIEWS[at.id](x, at.arg) : h('p', { className: 'ac-muted', role: settingsQ.error ? 'alert' : undefined }, settingsQ.error ? `会社の設定を読めませんでした（${settingsQ.error.message}）` : '読み込み中…')));
}

export function CompanyConsolePage() {
  const { companyId, companyPrefix: prefix } = useHostContext();
  const enter = useAction('enter');
  const [state, setState] = useState({ phase: 'loading' });
  useEffect(() => {
    let on = true;
    setState({ phase: 'loading' });
    enter({ prefix })
      .then(r => { if (on) setState({ phase: 'ok', company: r.company, of: companyId }); })
      .catch(e => { if (on) setState({ phase: 'denied', code: e && e.code, message: e && e.message }); });
    return () => { on = false; };
  }, [enter, companyId, prefix]);
  if (state.phase === 'ok' && state.of === companyId) return h(Console, { key: companyId, companyId, prefix, company: state.company });
  return h('div', { className: 'acframe' }, h('style', null, AC_CSS), h('div', { className: 'ac-gate' },
    state.phase === 'denied' ? [h('h2', { key: 'h' }, 'AI カンパニー'), h('p', { key: 'p' }, deniedText(state)), prefix ? h('a', { key: 'a', className: 'ac-btn', href: `/${encodeURIComponent(prefix)}` }, 'Paperclip ↗') : null] : '読み込み中…'));
}
