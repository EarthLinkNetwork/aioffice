// タスクボードの「秘書」の入口（左メニュー・?view=・入力欄が上）を、実際のブラウザで通す試験。
// 本物の board の画面（plugins/board/src）を esbuild でまとめて動かし、本体（Paperclip）の SDK と /api は偽物にする（本物の会社・本物の API には繋がない）。
// 偽の本体: 左メニューに BoardSidebarLink を置く殻。全画面の移動のままの本体（既定）と、画面の中で切り替える本体（SPA）の両方を作れる。
// 偽の API は playwright の route で返す（http://board.test の中だけ。名前・課題は全部作り物）。
//
// 実行（public/ で）:
//   PLAYWRIGHT_MODULE=<playwright か playwright-core の index.mjs の絶対パス> \
//   [PW_EXE=<chromium の実行 file>] [AIO_SHOTS=<画像を置く dir>] [REACT_NODE_PATH=<react・react-dom の入った node_modules>] \
//   node test/e2e/board-entry.e2e.mjs
//   PLAYWRIGHT_MODULE が無ければ 'playwright' を import する。react が public/node_modules に無い時は REACT_NODE_PATH で指す（react 18）。
//   esbuild は public/node_modules（npm ci 済み）のものを使う。新しい依存は足さない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { DICT } from '../../plugins/office/src/i18n.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(HERE, '../..');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const esbuild = await import(pathToFileURL(path.join(PUBLIC, 'node_modules/esbuild/lib/main.js')).href).then(m => m.default || m);
const OUT = process.env.AIO_SHOTS || '';
if (OUT) fs.mkdirSync(OUT, { recursive: true });
const reactPath = [process.env.REACT_NODE_PATH, path.join(PUBLIC, 'node_modules')].filter(Boolean).find(p => fs.existsSync(path.join(p, 'react-dom/client.js')));
if (!reactPath) { console.error('react・react-dom が見つかりません。REACT_NODE_PATH で react 18 の入った node_modules を指してください'); process.exit(2); }

const D = DICT.ja;
let bad = 0; const ok = (c, m) => { console.log(`${c ? 'OK ' : 'NG '} ${m}`); if (!c) { bad++; process.exitCode = 1; } };

// ---- 偽の本体と一緒にまとめる ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'board-entry-'));
const sdk = path.join(tmp, 'sdk-ui.mjs'), entry = path.join(tmp, 'entry.mjs');
fs.writeFileSync(sdk, `
import { useMemo } from 'react';
export const useHostContext = () => ({ companyId: 'co-test', companyPrefix: 'CMP' });
const AGENTS = [{ id: 'ag-sec', name: '秘書', status: 'idle' }, { id: 'ag-sales', name: '営業の担当', status: 'idle' }, { id: 'ag-doc', name: '資料の担当', status: 'running' }];
export const usePluginData = key => useMemo(() => ({ data: key === 'secretary' ? { state: 'ok', id: 'ag-sec', name: '秘書' } : key === 'agents' ? AGENTS : null, loading: false, error: null }), [key]);
`);
fs.writeFileSync(entry, `
import { createElement as h, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BoardPage, BoardSidebarLink } from ${JSON.stringify(path.join(PUBLIC, 'plugins/board/src/ui.mjs'))};
function Shell() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const pop = () => setPath(location.pathname);
    // 画面の中で切り替える本体（SPA）: 押された a が止められていなければ、履歴に積んで表示を替える（popstate は出さない）
    const click = e => {
      if (sessionStorage.getItem('hostMode') !== 'spa' || e.defaultPrevented) return;
      const a = e.target.closest && e.target.closest('a'); if (!a || a.target || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
      const u = new URL(a.href, location.href); if (u.origin !== location.origin) return;
      e.preventDefault(); history.pushState({}, '', u.pathname + u.search); setPath(u.pathname);
    };
    addEventListener('popstate', pop); document.addEventListener('click', click);
    return () => { removeEventListener('popstate', pop); document.removeEventListener('click', click); };
  }, []);
  return h('div', { className: 'host' },
    h('style', null, '.host{display:flex;min-height:100vh;font-family:sans-serif}.host nav{width:220px;flex:none;border-right:1px solid #ddd;padding:12px;display:flex;flex-direction:column;gap:4px}.host main{flex:1;min-width:0;padding:16px}.host nav .m{padding:6px 8px;color:#555;font-size:14px}@media (max-width:640px){.host{flex-direction:column}.host nav{width:auto;border-right:0;border-bottom:1px solid #ddd}}'),
    h('nav', { 'data-host-menu': '1' }, h('div', { className: 'm' }, 'ホーム（試し）'), h('a', { className: 'm', href: '/CMP/dashboard', 'data-host-dash': '1' }, 'ダッシュボード'), h(BoardSidebarLink, { context: { companyId: 'co-test', companyPrefix: 'CMP' } })),
    h('main', null, path.endsWith('/board') ? h(BoardPage) : h('p', { 'data-host-dashboard': '1' }, 'ダッシュボード（試し）')));
}
createRoot(document.getElementById('root')).render(h(Shell));
`);
const built = await esbuild.build({ entryPoints: [entry], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', nodePaths: [reactPath], alias: { '@paperclipai/plugin-sdk/ui': sdk }, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"development"' } });
const BUNDLE = built.outputFiles[0].text;
fs.rmSync(tmp, { recursive: true, force: true });

// ---- 偽の API（作り物の会社）----
const ago = m => new Date(Date.now() - m * 60000).toISOString();
const ISSUES = [
  { id: 'i1', identifier: 'CMP-1', title: '試しの見積書を送ってよいか', status: 'in_review', assigneeAgentId: 'ag-sales', updatedAt: ago(30), createdAt: ago(300), originKind: 'agent', labelIds: [], description: '試しの見積書の送り先を確かめたい。' },
  { id: 'i2', identifier: 'CMP-2', title: '試しの資料づくり', status: 'in_progress', assigneeAgentId: 'ag-doc', updatedAt: ago(20), createdAt: ago(200), originKind: 'agent', labelIds: [] },
  { id: 'i3', identifier: 'CMP-3', title: '試しの棚卸しの準備', status: 'todo', assigneeAgentId: 'ag-doc', updatedAt: ago(10), createdAt: ago(100), originKind: 'agent', labelIds: [] },
  { id: 't1', identifier: 'CMP-4', title: '試しの相談: 来週の予定', status: 'in_progress', assigneeAgentId: 'ag-sec', createdByUserId: 'u-me', updatedAt: ago(5), createdAt: ago(60), originKind: 'manual', labelIds: [] },
];
// 親（i1）の子の件。一覧には出さず、親のページのサブタスクからだけ開く
const CHILD = { id: 'c1', identifier: 'CMP-5', title: '試しの見積書の宛名を決める', status: 'todo', parentId: 'i1', assigneeAgentId: 'ag-sales', updatedAt: ago(15), createdAt: ago(50), originKind: 'agent', labelIds: [] };
const box = { gate: null, unhandled: [] };
const reply = (r, json, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(json) });
const route = async r => {
  const u = new URL(r.request().url()), p = u.pathname, m = r.request().method();
  if (p === '/bundle.js') return r.fulfill({ contentType: 'text/javascript', body: BUNDLE });
  if (/^\/CMP\//.test(p) && m === 'GET') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>board</title></head><body style="margin:0"><div id="root"></div><script src="/bundle.js"></script></body></html>' });
  if (p === '/api/auth/get-session') return reply(r, { user: { id: 'u-me' } });
  if (p === '/setup/api/state') return reply(r, { lang: 'ja' });
  if (p === '/api/companies/co-test/labels') return reply(r, []);
  if (p === '/api/companies/co-test/issues') {
    if (box.gate) await box.gate;
    if (u.searchParams.get('descendantOf')) return reply(r, u.searchParams.get('descendantOf') === 'i1' ? [CHILD] : []);
    return reply(r, u.searchParams.get('status') === 'done' ? [] : ISSUES);
  }
  const one = p.match(/^\/api\/issues\/([^/]+)(\/comments)?$/);
  if (one && m === 'GET') { const i = [...ISSUES, CHILD].find(x => x.id === one[1]); return i ? reply(r, one[2] ? [] : i) : reply(r, { error: 'not found' }, 404); }
  box.unhandled.push(`${m} ${p}`); return reply(r, { error: 'unhandled' }, 404);
};

const b = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const errs = [];
const open = async ({ width = 1280, height = 900, spa = false, stored = null } = {}) => {
  const ctx = await b.newContext({ viewport: { width, height }, locale: 'ja-JP' });
  await ctx.route('http://board.test/**', route);
  const pg = await ctx.newPage();
  pg.on('pageerror', e => errs.push(String(e))); pg.on('console', c => c.type() === 'error' && !/404/.test(c.text()) && errs.push(c.text()));
  await pg.addInitScript(([s, isSpa]) => { if (isSpa) sessionStorage.setItem('hostMode', 'spa'); if (s && !sessionStorage.getItem('seeded')) { localStorage.setItem('aioffice.board.view', s); sessionStorage.setItem('seeded', '1'); } }, [stored, spa]);
  return pg;
};
const go = async (pg, p) => { await pg.goto(`http://board.test${p}`); await pg.waitForSelector('[data-board], [data-host-dashboard]'); };
const url = pg => pg.evaluate(() => location.pathname + location.search);
const keep = pg => pg.evaluate(() => localStorage.getItem('aioffice.board.view'));
const shown = pg => pg.evaluate(() => (document.querySelector('[data-board="case"]') ? 'case' : document.querySelector('[data-board-desk]') ? 'desk' : document.querySelector('[data-board-kanban]') ? 'kanban' : document.querySelector('[data-board-list]') ? 'list' : document.querySelector('[data-host-dashboard]') ? 'dashboard' : 'none'));
const settle = async (pg, want) => { for (let i = 0; i < 40; i++) { if (await shown(pg) === want) return true; await pg.waitForTimeout(100); } return false; };
const shot = (pg, name) => OUT ? pg.screenshot({ path: path.join(OUT, name) }) : null;
const NAV = '[data-board-nav="secretary"]', BOARD = '[data-board-nav="1"]';

// 1. 左メニューに「タスクボード」と「秘書」の両方・印の形が違う
{ const pg = await open(); await go(pg, '/CMP/board'); await settle(pg, 'desk');
  const menu = await pg.locator('[data-host-menu]').innerText();
  ok(menu.includes(D.sidebar_board) && menu.includes(D.board_view_desk), `左メニューに「${D.sidebar_board}」と「${D.board_view_desk}」が並ぶ`);
  const radius = sel => pg.locator(`${sel} span[aria-hidden]`).evaluate(e => getComputedStyle(e).borderTopLeftRadius);
  const [a, c] = [await radius(BOARD), await radius(NAV)];
  ok(a !== c && c !== '3px', `印の形が違う（タスクボード ${a}・秘書 ${c}）`);
  ok(await pg.locator(BOARD).getAttribute('href') === '/CMP/board' && await pg.locator(NAV).getAttribute('href') === '/CMP/board?view=desk', '行き先: タスクボードは今のまま /CMP/board・秘書は /CMP/board?view=desk');
  await pg.context().close(); }

// 2. Kanban を覚えている人: 「秘書」で秘書の表示・覚えた好みは kanban のまま・「タスクボード」で覚えた表示へ
{ const pg = await open({ stored: 'kanban' }); await go(pg, '/CMP/board');
  ok(await settle(pg, 'kanban') && await url(pg) === '/CMP/board', '覚えた表示（kanban）で開く');
  await pg.click(NAV);
  ok(await settle(pg, 'desk') && await url(pg) === '/CMP/board?view=desk', `ボードの上で「${D.board_view_desk}」を押すと、秘書の表示になり URL は ?view=desk（${await url(pg)}）`);
  ok(await keep(pg) === 'kanban', '覚えた好みは kanban のまま（URL から開いただけで上書きしない）');
  await pg.click(BOARD);
  ok(await settle(pg, 'kanban') && await url(pg) === '/CMP/board', `「${D.sidebar_board}」を押すと、覚えた表示（kanban）へ戻り、URL から view が消える`);
  ok(await keep(pg) === 'kanban', '好みは kanban のまま');
  await pg.reload(); ok(await settle(pg, 'kanban'), 'リロードしても kanban（秘書へ戻らない）');
  await pg.context().close(); }

// 3. URL の ?view=desk で開く → 右上の切り替えで別の表示へ → view が URL から消え、リロードしても戻らない
{ const pg = await open({ stored: 'list' }); await go(pg, '/CMP/board?view=desk');
  ok(await settle(pg, 'desk'), '?view=desk は覚えた好み（list）より先で、秘書の表示で開く');
  ok(await keep(pg) === 'list', 'URL から開いても、覚えた好みは list のまま');
  await pg.click('[data-board-view="kanban"]');
  ok(await settle(pg, 'kanban') && await url(pg) === '/CMP/board' && await keep(pg) === 'kanban', `切り替えると kanban・URL から view が消え・好みが kanban になる（${await url(pg)}）`);
  await pg.reload(); ok(await settle(pg, 'kanban') && await url(pg) === '/CMP/board', 'リロードしても秘書の表示へ戻らない');
  await go(pg, '/CMP/board?view=bogus'); ok(await settle(pg, 'kanban'), '知らない view の値は無視して、覚えた表示で開く');
  await pg.context().close(); }

// 4. ボード以外の画面から: 全画面の移動の本体・画面の中で切り替える本体のどちらでも、押すと秘書の表示になる
for (const spa of [false, true]) {
  const pg = await open({ spa, stored: 'kanban' }); await go(pg, '/CMP/dashboard'); await settle(pg, 'dashboard');
  await pg.click(NAV);
  ok(await settle(pg, 'desk') && await url(pg) === '/CMP/board?view=desk', `${spa ? '画面の中で切り替える本体' : '全画面の移動の本体'}: ダッシュボードから「${D.board_view_desk}」で秘書の表示（${await url(pg)}）`);
  ok(await keep(pg) === 'kanban', `${spa ? 'SPA' : '全画面'}: 好みは kanban のまま`);
  await pg.context().close();
}

// 5. 件のページ: 戻る・browser の戻る・直に開く
{ const pg = await open({ stored: 'kanban' });
  // 5a. 秘書の表示（URL から）→ 件を開く → 「← 戻る」
  await go(pg, '/CMP/board?view=desk'); await settle(pg, 'desk');
  await pg.click('[data-board-nav="secretary"]'); // 同じ所を押しても何も壊れない
  ok(await settle(pg, 'desk') && await url(pg) === '/CMP/board?view=desk', '秘書の表示の上で「秘書」を押しても、そのまま');
  await pg.locator('a[href*="case=i1"]').first().click();
  ok(await settle(pg, 'case') && await url(pg) === '/CMP/board?view=desk&case=i1', `件を開くと件のページ・URL に case=i1 と view=desk（${await url(pg)}）`);
  await pg.click('[data-case-back]');
  ok(await settle(pg, 'desk') && await url(pg) === '/CMP/board?view=desk', `「← 戻る」で秘書の表示・URL は ?view=desk（${await url(pg)}）`);
  // 5b. browser の戻る・進む
  await pg.locator('a[href*="case=i1"]').first().click(); await settle(pg, 'case');
  await pg.goBack(); ok(await settle(pg, 'desk') && await url(pg) === '/CMP/board?view=desk', `browser の戻るで秘書の表示（${await url(pg)}）`);
  await pg.goForward(); ok(await settle(pg, 'case') && /case=i1/.test(await url(pg)), 'browser の進むで件のページ');
  // 5c. 件を直に開く（覚えた表示は kanban）→ 「← 戻る」で kanban・URL は view なし
  await go(pg, '/CMP/board?case=i1'); ok(await settle(pg, 'case'), '件を直に開ける');
  await pg.click('[data-case-back]');
  ok(await settle(pg, 'kanban') && await url(pg) === '/CMP/board', `直に開いた件の「← 戻る」で覚えた表示（kanban）・URL は view なし（${await url(pg)}）`);
  // 5d. ?view=desk&case= で直に開く → 戻ると秘書の表示
  await go(pg, '/CMP/board?view=desk&case=i1'); ok(await settle(pg, 'case'), '?view=desk&case= でも件のページ');
  await pg.click('[data-case-back]');
  ok(await settle(pg, 'desk') && await url(pg) === '/CMP/board?view=desk', `?view=desk&case= から戻ると秘書の表示・URL は ?view=desk（${await url(pg)}）`);
  // 5e. 秘書の表示から開いた件を再読み込みしても、「← 戻る」で秘書の表示
  await pg.locator('a[href*="case=i1"]').first().click(); await settle(pg, 'case');
  await pg.reload(); ok(await settle(pg, 'case'), '件を再読み込みしても件のページ');
  await pg.click('[data-case-back]');
  ok(await settle(pg, 'desk') && await url(pg) === '/CMP/board?view=desk', `再読み込みの後の「← 戻る」でも秘書の表示（${await url(pg)}）`);
  // 5f. 直に開いた件 → 左メニューの「秘書」→ 別の件 → browser の戻る 2 回 → 「← 戻る」でボードの外（ダッシュボード）へ出ない
  await go(pg, '/CMP/dashboard'); await go(pg, '/CMP/board?case=i1'); await settle(pg, 'case');
  await pg.click(NAV); await settle(pg, 'desk');
  await pg.locator('a[href*="case="]').first().click(); await settle(pg, 'case');
  await pg.goBack(); await settle(pg, 'desk'); await pg.goBack(); await settle(pg, 'case');
  ok(await url(pg) === '/CMP/board?case=i1', `browser の戻る 2 回で、直に開いた件（${await url(pg)}）`);
  await pg.click('[data-case-back]');
  ok(await settle(pg, 'kanban') && await url(pg) === '/CMP/board', `そこから「← 戻る」でボード（外へ出ない・${await url(pg)}）`);
  ok(await keep(pg) === 'kanban', '件を出入りしても、覚えた好みは kanban のまま');
  // 5g. 一覧 → 親の件 → 子の件 →「← 親に戻る」→「← 戻る」で一覧（子の件へ戻って行き来しない）
  await go(pg, '/CMP/board?view=desk'); await settle(pg, 'desk');
  await pg.locator('a[href*="case=i1"]').first().click(); await settle(pg, 'case');
  await pg.click('[data-case-tab="subs"]'); await pg.click('[data-case-sub="c1"]'); await pg.waitForSelector('[data-case="c1"] [data-case-back="parent"]');
  await pg.click('[data-case-back="parent"]'); await pg.waitForSelector('[data-case="i1"] [data-case-back="1"]');
  await pg.click('[data-case-back="1"]');
  ok(await settle(pg, 'desk') && await url(pg) === '/CMP/board?view=desk', `子の件から親へ戻った後の「← 戻る」で一覧（${await url(pg)}）`);
  // 5h. 件を開いている間に別のタブで好みが変わっても、「← 戻る」は元の表示
  await go(pg, '/CMP/board'); await settle(pg, 'kanban');
  await pg.locator('a[href*="case=i1"]').first().click(); await settle(pg, 'case');
  await pg.evaluate(() => localStorage.setItem('aioffice.board.view', 'list'));
  await pg.click('[data-case-back]');
  ok(await settle(pg, 'kanban'), `別のタブで好みが変わっても、件から戻ると元の表示（${await shown(pg)}）`);
  await pg.context().close(); }

// 6. 一覧を読み込んでいる間: 入力欄は上に出て、打った文字と focus は読み込みが終わっても残る
{ let release; box.gate = new Promise(res => { release = res; });
  const pg = await open({ stored: 'kanban' }); await go(pg, '/CMP/board?view=desk');
  await pg.waitForSelector('[data-board-desk="loading"]');
  const ta = pg.locator('[data-board-desk] textarea').first();
  ok(await ta.count() === 1, '読み込み中でも入力欄が出ている');
  await ta.click(); await ta.fill('TYPED-WHILE-LOADING');
  ok(await pg.evaluate(() => document.activeElement?.tagName === 'TEXTAREA'), '読み込み中に入力欄へ focus を置いた');
  const topBefore = await ta.boundingBox(), deskBefore = (await pg.locator('[data-board-desk]').boundingBox()).y;
  box.gate = null; release();
  await pg.waitForSelector('[data-board-desk]:not([data-board-desk="loading"])');
  const deskAfter = (await pg.locator('[data-board-desk]').boundingBox()).y;
  // 秘書の表示の中（入力欄から上の枠）は動かない。枠そのものの位置は、画面の上の見出し（件数などの行）が読み込みの後に変わると動くことがある
  ok(Math.abs((await ta.boundingBox()).y - deskAfter - (topBefore.y - deskBefore)) < 1, `秘書の表示の枠の中で、入力欄の位置は読み込みの前後で動かない（枠の上から ${Math.round(topBefore.y - deskBefore)}px）`);
  console.log(`INFO 画面の上の見出しなどで枠が動いた量: ${Math.round(deskAfter - deskBefore)}px`);
  ok(await ta.inputValue() === 'TYPED-WHILE-LOADING', '読み込みが終わっても、打った文字は残る');
  ok(await pg.evaluate(() => document.activeElement?.tagName === 'TEXTAREA' && document.activeElement.value === 'TYPED-WHILE-LOADING'), '読み込みが終わっても、focus は入力欄に残る');
  const topAfter = await ta.boundingBox();
  ok(Math.abs(topAfter.y - topBefore.y) < 12, `入力欄は読み込みの前後でほぼ同じ位置（画面の上の見出しの変わりだけ・${Math.round(topBefore.y)} → ${Math.round(topAfter.y)}）`);
  await pg.context().close(); }

// 7. 並び: 入力欄 → いま決めてほしいタスク → 進めているタスク → 秘書との話。幅 1280 と 375（横にはみ出さない）
for (const [width, height, name] of [[1280, 900, 'board-secretary-1280-ja.png'], [375, 800, 'board-secretary-375-ja.png']]) {
  const pg = await open({ width, height, stored: 'kanban' }); await go(pg, '/CMP/board?view=desk'); await settle(pg, 'desk');
  await pg.waitForSelector(`text=${D.desk_decide}`); await pg.waitForTimeout(600);
  const y = async sel => (await pg.locator(sel).first().boundingBox())?.y ?? NaN;
  const yAsk = await y('[data-board-desk] textarea'), yDecide = await y(`text=${D.desk_decide}`), yGoing = await y(`text=${D.desk_going}`), yTalks = await y(`text=${D.talks_h}`);
  ok(yAsk < yDecide && yDecide < yGoing && yGoing < yTalks, `${width}px: 入力欄(${Math.round(yAsk)}) → ${D.desk_decide}(${Math.round(yDecide)}) → ${D.desk_going}(${Math.round(yGoing)}) → ${D.talks_h}(${Math.round(yTalks)})`);
  ok(await pg.locator(`text=${D.talks_h}`).count() >= 1, `${width}px: 「${D.talks_h}」は残っている`);
  const sticky = await pg.evaluate(() => [...document.querySelectorAll('*')].some(e => getComputedStyle(e).position === 'sticky' && e.querySelector('textarea')));
  ok(!sticky, `${width}px: 入力欄は画面に貼りつかない（sticky なし）`);
  const w = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  ok(w.sw <= w.cw, `${width}px: 横にはみ出さない（scrollWidth ${w.sw} / clientWidth ${w.cw}）`);
  // 背の低い窓にして必ずスクロールできるようにし、動いた分だけ入力欄も上へ動くかを見る
  await pg.setViewportSize({ width, height: 400 }); await pg.evaluate(() => window.scrollTo(0, 0)); await pg.waitForTimeout(200);
  const y0 = await y('[data-board-desk] textarea'); await pg.evaluate(() => window.scrollTo(0, 150)); await pg.waitForTimeout(200);
  const moved = y0 - await y('[data-board-desk] textarea'), sy = await pg.evaluate(() => window.scrollY);
  ok(sy > 0 && Math.abs(moved - sy) < 1, `${width}px: スクロールした分だけ入力欄も動く（${sy}px / ${Math.round(moved)}px）`);
  await pg.setViewportSize({ width, height }); await pg.evaluate(() => window.scrollTo(0, 0)); await pg.waitForTimeout(200);
  await shot(pg, name);
  await pg.context().close();
}

ok(box.unhandled.length === 0, `偽の API が知らない呼びが無い ${JSON.stringify(box.unhandled)}`);
ok(errs.length === 0, `JS のエラーなし ${JSON.stringify(errs)}`);
console.log(bad ? `NG ${bad} 件` : '全部 OK');
await b.close();
