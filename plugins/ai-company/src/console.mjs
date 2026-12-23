// AI カンパニーの全画面の画面（/:会社の prefix/ai-company）と、左メニューの 1 行。
// 見た目の契約: docs/mocks/paperclip-ai-company-console.html（v2）。JSX を使わず createElement で書く。
// 認可は worker の enter が決める（member でなければ断られる）。画面はその結果を出すだけ。
import { createElement as h, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useHostContext, useHostNavigation, usePluginAction, usePluginData } from '@paperclipai/plugin-sdk/ui';
import { MENU, DEFAULT_MENU_ID, menuAction } from './menu.mjs';
import { sectionView } from './sections.mjs';

// モックの見た目（:root の色・.frame の 220px/1fr・.slots の 3 列・.src の破線タグ 等）を写す
export const AC_CSS = `
.acframe { --accent:#c4501e; --ink:#1c1a17; --muted:#6b6358; --line:#e7e1d8; --card:#fff; --bg:#f6f3ee;
  display:grid; grid-template-columns:220px 1fr; min-height:820px; background:var(--bg); color:var(--ink);
  font:14px/1.6 system-ui,-apple-system,"Hiragino Kaku Gothic ProN",sans-serif; }
.acframe * { box-sizing:border-box; }
.ac-nav { background:#fbf9f6; border-right:1px solid var(--line); padding:14px 10px; display:flex; flex-direction:column; }
.ac-brand { font-weight:700; font-size:15px; padding:6px 8px 2px; display:flex; flex-direction:column; gap:2px; }
.ac-brand small { font-weight:400; font-size:11.5px; color:var(--muted); }
.ac-menu { margin-top:10px; display:flex; flex-direction:column; gap:1px; }
.ac-link { display:flex; align-items:center; justify-content:space-between; gap:6px; padding:7px 10px; border-radius:8px;
  color:inherit; text-decoration:none; background:none; border:0; font:inherit; text-align:left; cursor:pointer; width:100%; }
.ac-link:hover { background:#f1ece4; }
.ac-link.on { background:var(--accent); color:#fff; }
.ac-b { background:#d6452f; color:#fff; font-size:11px; border-radius:999px; padding:0 6px; min-width:18px; text-align:center; }
.ac-link.on .ac-b { background:#fff; color:var(--accent); }
.ac-foot { margin-top:auto; font-size:11.5px; color:var(--muted); padding:8px; border-top:1px solid var(--line); }
.ac-foot a { color:var(--accent); }
.ac-main { padding:18px 22px; overflow:auto; }
.ac-top { display:flex; align-items:flex-start; gap:12px; flex-wrap:wrap; margin-bottom:16px; }
.ac-top h1 { font-size:19px; margin:0; }
.ac-who { margin-left:auto; position:relative; }
.ac-sel { border:1px solid var(--line); background:var(--card); border-radius:999px; padding:6px 12px; font:inherit; cursor:pointer; }
.ac-menu-pop { position:absolute; right:0; top:110%; background:var(--card); border:1px solid var(--line); border-radius:10px;
  box-shadow:0 8px 24px rgba(0,0,0,.08); padding:6px; min-width:210px; z-index:5; }
.ac-menu-pop button { display:block; width:100%; text-align:left; border:0; background:none; font:inherit; padding:7px 10px; border-radius:7px; cursor:pointer; }
.ac-menu-pop button:hover { background:#f1ece4; }
.ac-menu-pop button:disabled { color:var(--muted); cursor:default; }
.ac-menu-pop button.on { color:var(--accent); font-weight:600; }
.ac-note { font-size:11.5px; color:var(--muted); padding:6px 10px 2px; }
.ac-slots { display:grid; grid-template-columns:repeat(3,1fr); gap:14px; }
.ac-slot { position:relative; background:var(--card); border:1px solid var(--line); border-radius:12px; padding:14px; min-height:120px; }
.ac-slot.wide { grid-column:span 3; }
.ac-src { position:absolute; top:8px; right:10px; font-size:10.5px; color:var(--muted); border:1px dashed var(--line); border-radius:6px; padding:1px 6px; }
.ac-slot h3 { font-size:13.5px; margin:0 0 8px; }
.ac-big { font-size:30px; font-weight:700; line-height:1.1; }
.ac-act { margin-top:10px; }
.ac-act a, .ac-open { color:var(--accent); background:none; border:0; font:inherit; cursor:pointer; padding:0; text-decoration:underline; }
.ac-gate { padding:48px 24px; max-width:520px; margin:0 auto; text-align:center; color:var(--ink); }
.ac-gate h2 { font-size:17px; }
.ac-sec { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:16px; }
.ac-muted { color:var(--muted); }
`;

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

// 1 つの枠（frame）。dataKey があれば worker から中身を取り、無ければ説明だけ
function Frame({ frame, companyId, onOpen }) {
  const q = usePluginData(frame.dataKey || '__none__', frame.dataKey ? { companyId } : undefined);
  const d = q && q.data;
  const body = () => {
    if (!frame.dataKey) return null;
    if (q.loading) return h('div', { className: 'ac-muted' }, '読み込み中…');
    if (q.error || !d) return h('div', { className: 'ac-muted' }, '読めませんでした');
    if (d.available === false) return h('div', { className: 'ac-muted' }, '準備中');
    if (frame.id === 'decide') return h('div', { className: 'ac-big' }, String(d.count ?? 0));
    if (frame.id === 'activity' || frame.id === 'deptwork') return h('div', null, `担当 ${d.agents ?? 0} 名`);
    // navigational な枠（秘書・自分のタスク）は中身を別 plugin が持つので、開く導線だけ出す
    if (d.nav) return h('div', { className: 'ac-muted' }, `${frame.src} で開きます`);
    return null;
  };
  return h('div', { className: `ac-slot${frame.size === 'wide' ? ' wide' : ''}` },
    h('span', { className: 'ac-src' }, frame.src || ''),
    h('h3', null, frame.title),
    body(),
    frame.link ? h('div', { className: 'ac-act' }, h('button', { className: 'ac-open', onClick: () => onOpen(frame.link.menu) }, '開く')) : null,
  );
}

// 見る範囲（switcher）
function ScopeSwitcher({ company }) {
  const scopes = useAction('scopes');
  const nav = useHostNavigation();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState(null);
  useEffect(() => { let on = true; scopes({}).then(r => { if (on) setList((r && r.companies) || []); }).catch(() => { if (on) setList([]); }); return () => { on = false; }; }, [scopes]);
  const go = useCallback(s => {
    setOpen(false);
    if (!s.prefix || s.active) return;
    nav.navigate(`/${encodeURIComponent(s.prefix)}/ai-company`);
  }, [nav]);
  const label = (company && company.name) || '会社';
  return h('div', { className: 'ac-who' },
    h('button', { className: 'ac-sel', onClick: () => setOpen(o => !o) }, `見る範囲: ${label} ▾`),
    open ? h('div', { className: 'ac-menu-pop' },
      (list || []).map(s => h('button', {
        key: s.companyId, className: s.active ? 'on' : '', disabled: !s.prefix && !s.active, onClick: () => go(s),
      }, s.name + (s.active ? '（今ここ）' : s.prefix ? '' : '（開けません）'))),
      h('div', { className: 'ac-note' }, 'あなたの権限で見られる会社だけが出ます。'),
    ) : null,
  );
}

// 画面の中の section（dashboard 以外・受信箱・日刊の号・会社・設定）。
// 既にある画面への導線（links）を出す。中身は各 plugin が持つので、この画面は「開く」導線と説明だけ出す（作る順 3・4）。
// 会社 section の「AI の仕事（全部の課題の Kanban）」は board の ?view=kanban へ（作る順 4 の移設先）。
function Section({ section, prefix, inboxCount }) {
  const v = sectionView(section, prefix);
  return h('div', { className: 'ac-sec' },
    v.desc ? h('p', null, v.desc) : null,
    // 受信箱は判断待ちの件数を大きく出す（dashboard の「決めてほしい事」と同じ数）
    section === 'inbox' && inboxCount != null
      ? h('p', null, h('span', { className: 'ac-big' }, String(inboxCount)), ' 件の決めてほしい事')
      : null,
    v.links.length
      ? h('div', { className: 'ac-act' }, v.links.map((l, i) =>
          h('p', { key: i, style: { margin: '4px 0' } }, h('a', { className: 'ac-open', href: l.href }, l.label))))
      : null,
    v.note ? h('p', { className: 'ac-muted' }, v.note) : null,
  );
}

// 全画面の画面
export function CompanyConsolePage() {
  const host = useHostContext();
  const companyId = host.companyId;
  const prefix = host.companyPrefix;
  const enter = useAction('enter');
  const nav = useHostNavigation();
  const [state, setState] = useState({ phase: 'loading' });
  const [section, setSection] = useState(DEFAULT_MENU_ID);
  // 受信箱の件数（メニューの赤バッジと受信箱 section で使う）。worker の frame.inbox が承認 pending の件数を返す
  const inboxQ = usePluginData('frame.inbox', companyId ? { companyId } : undefined);
  const inboxCount = inboxQ && inboxQ.data && inboxQ.data.available ? inboxQ.data.count : null;

  useEffect(() => {
    let on = true;
    setState({ phase: 'loading' });
    enter({ prefix })
      .then(r => { if (on) setState({ phase: 'ok', data: r }); })
      .catch(e => { if (on) setState({ phase: 'denied', code: e && e.code, message: e && e.message }); });
    return () => { on = false; };
  }, [enter, companyId, prefix]);

  const openMenu = useCallback(id => {
    const item = MENU.find(m => m.id === id);
    const act = menuAction(item, prefix);
    if (act.kind === 'nav') nav.navigate(act.href);
    else setSection(act.id);
  }, [nav, prefix]);

  const css = h('style', null, AC_CSS);

  if (state.phase === 'loading') return h('div', { className: 'acframe' }, css, h('div', { className: 'ac-gate' }, '読み込み中…'));
  if (state.phase === 'denied') {
    const msg = state.code === 'NOT_LOGGED_IN' ? 'ログインすると見られます。' : 'この会社は、あなたが member の時だけ見られます。';
    return h('div', { className: 'acframe' }, css, h('div', { className: 'ac-gate' }, h('h2', null, 'AI カンパニー'), h('p', null, msg)));
  }

  const { company, frames } = state.data;
  const badgeFor = id => (id === 'inbox' ? inboxCount : null); // 受信箱の行に承認 pending の件数

  return h('div', { className: 'acframe' }, css,
    // 左: メニュー
    h('nav', { className: 'ac-nav' },
      h('div', { className: 'ac-brand' }, '🏢 AI カンパニー', h('small', null, (company && company.name) ? `${company.name}` : '')),
      h('div', { className: 'ac-menu' }, MENU.map(m => {
        const isSection = m.open.kind === 'section';
        const on = isSection && section === m.id;
        return h('button', { key: m.id, className: `ac-link${on ? ' on' : ''}`, onClick: () => openMenu(m.id) },
          h('span', null, `${m.icon ? m.icon + ' ' : ''}${m.label}`),
          badgeFor(m.id) != null ? h('span', { className: 'ac-b' }, String(badgeFor(m.id))) : null,
        );
      })),
      h('div', { className: 'ac-foot' }, '担当・課題を手で見る: ',
        prefix ? h('a', { href: `/${encodeURIComponent(prefix)}` }, 'Paperclip ↗') : 'Paperclip'),
    ),
    // 右: 本体
    h('div', { className: 'ac-main' },
      h('div', { className: 'ac-top' },
        h('h1', null, (() => { const m = MENU.find(x => x.id === section); return m ? `${m.icon ? m.icon + ' ' : ''}${m.label}` : '📊 ダッシュボード'; })()),
        h(ScopeSwitcher, { company }),
      ),
      section === 'dashboard'
        ? h('div', { className: 'ac-slots' }, (frames || []).map(f => h(Frame, { key: f.id, frame: f, companyId, onOpen: openMenu })))
        : h(Section, { section, prefix, inboxCount }),
    ),
  );
}
