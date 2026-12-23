// 「予定とタスク」の PC の画面を、実際のブラウザで通す試験。
// 本物の画面（plugins/tasks/src/ui.mjs）を esbuild でまとめて動かし、本体の SDK と口は偽物にする（本物の会社・本物の口には繋がない）。
// 偽の口は lib の同じ関数（完了率・今日・カレンダー・だれが何をできるか）で答えを作る。名前・題は全部作り物。
// 通す道: リスト → 完了率の数字（完了 2 / 5（40%）と 完了 1 / 2（50%））→ カンバン → カレンダー → 今日 → 中身の板 → 公開の板 →
//   見るだけの人で開き、変える部品が無いことを確かめる。画像を AIO_SHOTS（既定 docs/verification/tasks-pc）に撮る。
//
// 実行（public/ で）:
//   PLAYWRIGHT_MODULE=<playwright の index.mjs の絶対パス> REACT_NODE_PATH=<react 18 の入った node_modules> [PW_EXE=<chromium>] [AIO_SHOTS=<dir>] \
//   node test/e2e/tasks-page.e2e.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { DICT } from '../../plugins/office/src/i18n.mjs';
import { indexItems, progressOfItem, progressOfProject } from '../../plugins/tasks/src/lib/tree.mjs';
import { todayGroups } from '../../plugins/tasks/src/lib/filter.mjs';
import { calendarEntries } from '../../plugins/tasks/src/lib/calendar.mjs';
import { can, ACTIONS } from '../../plugins/tasks/src/lib/guard.mjs';
import { stateFields } from '../../plugins/tasks/src/lib/shape.mjs';
import { jstDate, addDays } from '../../plugins/tasks/src/lib/dates.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(HERE, '../..');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const esbuild = await import(pathToFileURL(path.join(PUBLIC, 'node_modules/esbuild/lib/main.js')).href).then(m => m.default || m);
const OUT = process.env.AIO_SHOTS || path.resolve(PUBLIC, '../docs/verification/tasks-pc');
fs.mkdirSync(OUT, { recursive: true });
const reactPath = [process.env.REACT_NODE_PATH, path.join(PUBLIC, 'node_modules')].filter(Boolean).find(p => fs.existsSync(path.join(p, 'react-dom/client.js')));
if (!reactPath) { console.error('react・react-dom が見つかりません。REACT_NODE_PATH で react 18 の入った node_modules を指してください'); process.exit(2); }

const D = DICT.ja;
let bad = 0; const ok = (c, m) => { console.log(`${c ? 'OK ' : 'NG '} ${m}`); if (!c) { bad++; process.exitCode = 1; } };

// ---- 偽の本体と一緒にまとめる ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-page-'));
const sdk = path.join(tmp, 'sdk-ui.mjs'), entry = path.join(tmp, 'entry.mjs');
fs.writeFileSync(sdk, `export const useHostContext = () => ({ companyId: 'co-test', companyPrefix: 'CMP' });\nexport const usePluginData = () => ({ data: null, loading: false, error: null });\n`);
fs.writeFileSync(entry, `
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { TasksPage, TasksSidebarLink } from ${JSON.stringify(path.join(PUBLIC, 'plugins/tasks/src/ui.mjs'))};
createRoot(document.getElementById('root')).render(h('div', { style: { display: 'flex', minHeight: '100vh', fontFamily: 'sans-serif' } },
  h('nav', { style: { width: 200, flex: 'none', borderRight: '1px solid #ddd', padding: 12 }, 'data-host-menu': '1' }, h(TasksSidebarLink, { context: { companyId: 'co-test', companyPrefix: 'CMP' } })),
  h('main', { style: { flex: 1, minWidth: 0 } }, h(TasksPage))));
`);
const built = await esbuild.build({ entryPoints: [entry], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', nodePaths: [reactPath], alias: { '@paperclipai/plugin-sdk/ui': sdk }, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"development"' } });
const BUNDLE = built.outputFiles[0].text;
fs.rmSync(tmp, { recursive: true, force: true });

// ---- 偽の口（作り物の 2 人・3 つのプロジェクト）----
const TODAY = jstDate(Date.now());
const ME = 'u-owner', VIEWER = 'u-viewer';
const PEOPLE = [{ userId: ME, name: '試しの持ち主' }, { userId: VIEWER, name: '試しの相手' }];
const nameOf = id => PEOPLE.find(p => p.userId === id)?.name || id;
const PROJECTS = [
  { id: 'proj-expo', ownerUserId: ME, name: '試しの展示会', color: '#2c6bed', isInbox: false, isTemplate: false, sortKey: 1, archivedAt: null, shares: [{ userId: VIEWER, role: 'view' }] },
  { id: 'proj-books', ownerUserId: ME, name: '試しの決算', color: '#2f8a57', isInbox: false, isTemplate: false, sortKey: 2, archivedAt: null, shares: [] },
  { id: 'proj-inbox', ownerUserId: ME, name: '受け皿', color: '#8a8f98', isInbox: true, isTemplate: false, sortKey: 0, archivedAt: null, shares: [] },
];
const LABELS = [{ id: 'label-expo', ownerUserId: ME, ownerName: nameOf(ME), name: '展示', color: '#2c6bed' }, { id: 'label-money', ownerUserId: ME, ownerName: nameOf(ME), name: 'お金', color: '#2f8a57' }];
let seq = 0;
const T = (title, extra = {}) => ({ id: `item-${String(++seq).padStart(4, '0')}`, projectId: 'proj-expo', parentId: null, kind: 'task', title, note: '', status: 'todo', priority: 'medium', startDate: null, dueDate: null, dueTime: null,
  startsAt: null, endsAt: null, allDay: false, location: '', assigneeUserId: ME, recur: null, recurOriginId: null, recurDate: null, labelIds: ['label-expo'], sortKey: seq, archivedAt: null, completedAt: null,
  createdBy: ME, createdVia: 'screen', createdAt: new Date(Date.now() - (100 - seq) * 60000).toISOString(), updatedAt: new Date().toISOString(), handoff: null, aiHint: '', ...extra });
const root = T('試しの準備の全体', { status: 'doing', dueDate: addDays(TODAY, 10), priority: 'high', note: '会場・印刷・集客に分けて進める。' });
const kids = [T('会場を決める', { parentId: root.id, status: 'done', dueDate: addDays(TODAY, -10) }), T('申し込みを出す', { parentId: root.id, status: 'done', dueDate: addDays(TODAY, -5) }),
  T('印刷物を作る', { parentId: root.id, status: 'todo', dueDate: addDays(TODAY, 3) }), T('案内を送る', { parentId: root.id, status: 'todo', dueDate: TODAY, labelIds: ['label-expo', 'label-money'] }),
  T('備品を手配する', { parentId: root.id, status: 'doing', dueDate: addDays(TODAY, -1), aiHint: '総務の担当に見積もりを頼めます' })];
const grand = [T('原稿を仕上げる', { parentId: kids[2].id, status: 'done' }), T('入稿する', { parentId: kids[2].id, status: 'todo', dueDate: addDays(TODAY, 2) })];
const ev = T('打ち合わせ', { kind: 'event', parentId: kids[2].id, status: 'todo', assigneeUserId: null, priority: 'medium', startsAt: new Date(Date.parse(`${TODAY}T05:00:00Z`)).toISOString(), endsAt: new Date(Date.parse(`${TODAY}T06:00:00Z`)).toISOString(), location: 'オンライン' });
const books = [T('売上を確かめる', { projectId: 'proj-books', status: 'doing', dueDate: addDays(TODAY, 1), labelIds: ['label-money'] }), T('書類をそろえる', { projectId: 'proj-books', status: 'todo', labelIds: [] })];
const inbox = [T('歯医者の予約', { projectId: 'proj-inbox', labelIds: [] })];
const ITEMS = [root, ...kids, ...grand, ev, ...books, ...inbox];
const state = { plans: [], talks: [], says: [], who: ME, unhandled: [], patches: [], bodies: [], filters: [{ id: 'filt-0001', name: '試しの保存', filter: { statuses: ['todo'] } }], labelWrites: [], bulks: [] };
const roleOf = (p, uid) => (p.ownerUserId === uid ? 'owner' : p.isInbox ? null : p.shares.find(s => s.userId === uid)?.role || null);
const audience = p => [{ userId: p.ownerUserId, name: nameOf(p.ownerUserId), role: 'owner' }, ...p.shares.map(s => ({ userId: s.userId, name: nameOf(s.userId), role: s.role }))];
const visibleProjects = uid => PROJECTS.filter(p => roleOf(p, uid));
const visibleItems = uid => { const ids = new Set(visibleProjects(uid).map(p => p.id)); return ITEMS.filter(i => ids.has(i.projectId) && !i.archivedAt); };
const shapeItem = (i, uid) => {
  const p = PROJECTS.find(x => x.id === i.projectId); const role = roleOf(p, uid); const assignee = i.assigneeUserId === uid;
  const index = indexItems(ITEMS.filter(x => x.projectId === i.projectId));
  // 口の答えの形（routes-human の itemOut と同じ stateFields）: 予定は状態と優先度を持たず、取りやめの印だけ
  const { status, priority, ...rest } = i;
  return { ...rest, ...stateFields(i), assigneeName: i.assigneeUserId ? nameOf(i.assigneeUserId) : null, noteExcerpt: (i.note || '').slice(0, 200), progress: progressOfItem(index, i.id), my: { role, assignee, can: Object.fromEntries(ACTIONS.map(a => [a, can(a, { role, assignee }).ok])) } };
};
const shapeProject = (p, uid) => ({ id: p.id, ownerUserId: p.ownerUserId, ownerName: nameOf(p.ownerUserId), name: p.name, color: p.color, isInbox: p.isInbox, isTemplate: p.isTemplate, sortKey: p.sortKey, archivedAt: p.archivedAt,
  role: roleOf(p, uid), audience: audience(p), progress: progressOfProject(indexItems(ITEMS.filter(x => x.projectId === p.id)), p.id) });

const reply = (r, json, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(json) });
const route = async r => {
  const u = new URL(r.request().url()), p = u.pathname, m = r.request().method(), uid = state.who;
  if (p === '/bundle.js') return r.fulfill({ contentType: 'text/javascript', body: BUNDLE });
  if (/^\/CMP\//.test(p) && m === 'GET') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>tasks</title></head><body style="margin:0"><div id="root"></div><script src="/bundle.js"></script></body></html>' });
  if (p === '/setup/api/state') return reply(r, { lang: 'ja' });
  if (p === '/api/companies/co-test/agents') return reply(r, [{ id: 'ag-sec', name: '秘書', status: 'idle' }, { id: 'ag-ga', name: '総務の担当', status: 'idle' }]);
  // 工程の口（スマホアプリの plugin）・秘書との話・資料の返信
  if (p === '/api/plugins/aioffice.mobile/api/v1/work-plans') return reply(r, { v: 1, ready: true, plans: state.plans });
  if (p === '/api/companies/co-test/issues') return reply(r, u.searchParams.get('originKind') === 'manual' ? state.talks : []);
  if (/^\/api\/issues\/[^/]+\/comments$/.test(p)) return reply(r, state.says);
  const base = '/api/plugins/aioffice.tasks/api';
  if (!p.startsWith(base)) { state.unhandled.push(`${m} ${p}`); return reply(r, { error: 'unhandled' }, 404); }
  if (u.searchParams.get('companyId') !== 'co-test') { state.unhandled.push(`no companyId ${p}`); return reply(r, { ok: false, error: 'bad_input' }, 400); }
  const q = p.slice(base.length);
  const vis = visibleItems(uid);
  const one = id => vis.find(i => i.id === id);
  if (q === '/v1/me' && m === 'GET') return reply(r, { ok: true, userId: uid, name: nameOf(uid), inboxProjectId: 'proj-inbox', roster: PEOPLE, secretaryAgentId: 'ag-sec', lastOp: null });
  if (q === '/v1/projects' && m === 'GET') return reply(r, { ok: true, projects: u.searchParams.get('templates') ? [] : visibleProjects(uid).map(x => shapeProject(x, uid)) });
  if (q === '/v1/labels' && m === 'GET') return reply(r, { ok: true, labels: LABELS, mine: uid === ME ? LABELS : [], owners: { [ME]: LABELS } });
  if (q === '/v1/filters') return reply(r, { ok: true, filters: state.filters });
  const fm = q.match(/^\/v1\/filters\/([^/]+)$/);
  if (fm && m === 'DELETE') { state.filters = state.filters.filter(f => f.id !== fm[1]); return reply(r, { ok: true }); }
  if (q === '/v1/labels' && m === 'POST') { const body = JSON.parse(r.request().postData() || '{}'); state.labelWrites.push(body); return reply(r, { ok: true, label: { id: 'label-new', ownerUserId: ME, ownerName: nameOf(ME), name: body.name, color: body.color } }); }
  if (q === '/v1/bulk' && m === 'POST') { const body = JSON.parse(r.request().postData() || '{}'); state.bulks.push(body); return reply(r, { ok: true, changed: (body.itemIds || []).length, refused: [] }); }
  if (q === '/v1/undo') return reply(r, { ok: true, lastOp: state.patches.length ? { opId: state.patches.at(-1), action: 'status', count: 1, undoable: true } : null });
  if (q === '/v1/today') {
    const own = new Set(visibleProjects(uid).filter(x => x.ownerUserId === uid).map(x => x.id));
    const g = todayGroups(vis.map(i => shapeItem(i, uid)), { now: Date.now(), userId: uid, ownProjectIds: own });
    return reply(r, { ok: true, ...g });
  }
  if (q === '/v1/items' && m === 'GET') {
    const pid = u.searchParams.get('projectId');
    const list = vis.filter(i => !pid || i.projectId === pid).map(i => shapeItem(i, uid));
    return reply(r, { ok: true, items: list, facets: null, nextCursor: null, projectProgress: null });
  }
  if (q === '/v1/calendar') {
    const pid = u.searchParams.get('projectId');
    const c = calendarEntries(vis.filter(i => !pid || i.projectId === pid).map(i => shapeItem(i, uid)), { from: u.searchParams.get('from'), to: u.searchParams.get('to') });
    return reply(r, { ok: true, ...c });
  }
  const im = q.match(/^\/v1\/items\/([^/]+)(\/(comments|history|notes|handoff|consult))?$/);
  if (im) {
    const i = one(im[1]); if (!i) return reply(r, { ok: false, error: 'not_found', reason: 'not found' }, 404);
    if (m === 'PATCH') {
      const body = JSON.parse(r.request().postData() || '{}'); const s = shapeItem(i, uid);
      if (!s.my.can.item_status) return reply(r, { ok: false, error: 'forbidden', reason: 'view_only_not_assignee' }, 403);
      if (body.status) i.status = body.status;
      if (typeof body.sortKey === 'number') { if (!s.my.can.item_edit) return reply(r, { ok: false, error: 'forbidden', reason: 'view_only' }, 403); i.sortKey = body.sortKey; }
      state.patches.push(body.opId); state.bodies.push({ itemId: i.id, ...body });
      return reply(r, { ok: true, item: shapeItem(i, uid) });
    }
    if (im[3] === 'comments') return reply(r, { ok: true, comments: [{ id: 'cm-1', authorUserId: ME, authorName: nameOf(ME), via: 'screen', body: '見積もりを頼みました。', mentions: [], createdAt: new Date().toISOString() }], nextCursor: null });
    if (im[3] === 'history') return reply(r, { ok: true, events: [{ id: 'ev-1', actorUserId: ME, actorName: nameOf(ME), via: 'secretary', action: 'add', createdAt: new Date().toISOString() }], nextCursor: null });
    if (im[3] === 'consult') return reply(r, { ok: true, draft: { itemId: i.id, title: i.title, text: `このタスクについて相談したい: ${i.title}\nitemId: ${i.id}` }, readers: uid === ME ? [{ userId: VIEWER, name: nameOf(VIEWER) }] : [], keepsAnswer: uid === ME, progress: null });
    if (im[3] === 'notes') return reply(r, { ok: true, notes: i.id === root.id ? [{ id: 'note-1', kind: 'suggestion', body: '「集客」を子に分けると進めやすくなります。', payload: { children: [{ title: '集客' }] }, state: 'open', createdAt: new Date().toISOString() }, { id: 'note-3', kind: 'suggestion', body: '似たタスクが去年にもありました。', payload: {}, state: 'open', createdAt: new Date().toISOString() },{ id: 'note-2', kind: 'answer', body: '会場は 2 か所の候補があります。', state: 'open', createdAt: new Date().toISOString() }] : [] });
    if (im[3] === 'handoff') return reply(r, { ok: true, company: { id: 'co-test', name: '試しの会社', members: [nameOf(ME)] }, agents: [{ id: 'ag-ga', name: '総務の担当' }], copies: { title: i.title, note: i.note, deadlineLine: i.dueDate ? `期限: ${i.dueDate} 18:00` : null } });
    const idx = indexItems(vis.filter(x => x.projectId === i.projectId));
    const ancestors = []; let cur = i.parentId ? idx.get(i.parentId) : null; while (cur) { ancestors.push({ id: cur.id, title: cur.title }); cur = cur.parentId ? idx.get(cur.parentId) : null; }
    return reply(r, { ok: true, item: shapeItem(i, uid), ancestors, children: idx.childrenOf(i.id).map(c => shapeItem(c, uid)), labels: LABELS, files: [{ id: 'file-0001', kind: 'file', name: '会場の図面.pdf', mime: 'application/pdf', size: 1200000, chunks: 2, addedBy: ME, addedByName: nameOf(ME) }], reminders: [], handoff: null, notesCount: 2 });
  }
  const sm = q.match(/^\/v1\/projects\/([^/]+)\/shares$/);
  if (sm && m === 'GET') { const pr = visibleProjects(uid).find(x => x.id === sm[1]); if (!pr) return reply(r, { ok: false, error: 'not_found' }, 404); return reply(r, { ok: true, audience: audience(pr), candidates: pr.ownerUserId === uid ? PEOPLE.filter(pp => !audience(pr).some(a => a.userId === pp.userId)) : [] }); }
  state.unhandled.push(`${m} ${q}`); return reply(r, { ok: false, error: 'unhandled' }, 404);
};

const b = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const errs = [];
const open = async ({ width = 1440, height = 1000 } = {}) => {
  const ctx = await b.newContext({ viewport: { width, height }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  await ctx.route('http://tasks.test/**', route);
  const pg = await ctx.newPage();
  pg.on('pageerror', e => errs.push(String(e))); pg.on('console', c => c.type() === 'error' && !/40[34]/.test(c.text()) && errs.push(c.text()));
  return pg;
};
const go = async (pg, q = '') => { await pg.goto(`http://tasks.test/CMP/plans${q}`); await pg.waitForSelector('[data-tasks]'); };
const shot = (pg, name) => pg.screenshot({ path: path.join(OUT, name), fullPage: true });
const url = pg => pg.evaluate(() => location.pathname + location.search);
const rowText = (pg, id) => pg.locator(`[data-row="${id}"] .aiot-rate`).first().innerText();

// 1. 持ち主: リスト → 完了率の数字
{ state.who = ME; const pg = await open(); await go(pg, `?scope=p:proj-expo`);
  await pg.waitForSelector('[data-list]');
  ok(await pg.locator('[data-tasks-nav]').innerText() === D.tasks_sidebar, `左メニューに「${D.tasks_sidebar}」`);
  // 左メニューの道は本体の取ってある道（tasks は本体が /issues へ飛ばす）でなく plans
  const navHref = await pg.locator('[data-tasks-nav]').getAttribute('href');
  ok(navHref === '/CMP/plans', `左メニューの道は /CMP/plans（${navHref}）`);
  // 予定の行に状態と優先度の選びが出ない（予定は取りやめだけ）
  ok(await pg.locator(`[data-row="${ev.id}"] .aiot-evk`).count() === 1 && await pg.locator(`[data-row="${ev.id}"] select.aiot-st, [data-row="${ev.id}"] select.aiot-pr`).count() === 0, '予定の行は「予定」の印で、状態・優先度の選びが無い');
  ok(await pg.locator('[data-tasks-ask] textarea').count() === 1, '「秘書に話す」の欄がある（タスクボードの部品）');
  ok(await pg.locator('[data-tasks-ask] [data-ask-box="open"]').count() === 1, '秘書が動いているので欄は送れる状態');
  const a = await rowText(pg, root.id); const c = await rowText(pg, kids[2].id);
  ok(a.includes('完了 2 / 5（40%）'), `親の完了率: 完了 2 / 5（40%）（${a.replace(/\n/g, ' ')}）`);
  ok(c.includes('完了 1 / 2（50%）'), `その子の完了率: 完了 1 / 2（50%）（${c.replace(/\n/g, ' ')}）`);
  ok(a.includes('孫まで数えると 3 / 6（50%）'), '孫まで数えると 3 / 6（50%）を小さく出す');
  ok(await pg.locator(`[data-row="${ev.id}"]`).innerText().then(s => s.includes(D.tasks_event)), '予定は「予定」の印で同じ木に出る');
  ok(await pg.locator('[data-quick-add]').count() === 1, '一覧の下に 1 行の手での追加がある');
  ok(await pg.locator(`[data-status-pick="${kids[3].id}"]`).count() === 1, '持ち主は行で状態を直に変えられる');
  ok(await pg.locator('[data-filters]').count() === 0, '絞り込みはたたんで置く（最初は出ていない）');
  await shot(pg, 'tasks-list-ja.png');
  // 行で状態を変える
  await pg.selectOption(`[data-status-pick="${kids[3].id}"]`, 'done');
  await pg.waitForSelector('[data-toast]');
  ok(state.patches.length === 1 && kids[3].status === 'done', '行で状態を変えると、人の口（PATCH）で書く');
  ok(await pg.waitForSelector('[data-undo]', { timeout: 5000 }).then(() => true, () => false), '変えた後に「取り消し」の帯が出る');
  await shot(pg, 'tasks-undo-ja.png');
  // 閉じる・開く
  await pg.click(`[data-toggle="${kids[2].id}"]`);
  ok(await pg.locator(`[data-row="${grand[0].id}"]`).count() === 0, '閉じると子が隠れる');
  await pg.click(`[data-toggle="${kids[2].id}"]`);
  // 絞り込みを開く → URL に入る
  await pg.click('[data-filter-toggle]'); await pg.waitForSelector('[data-filters]');
  await pg.selectOption('[data-filters] select >> nth=0', 'label-money');
  await pg.waitForTimeout(200);
  ok(/f=/.test(await url(pg)), `絞り込みが URL に入る（${await url(pg)}）`);
  ok((await rowText(pg, root.id)).includes('完了 3 / 5（60%）'), '絞り込んでも完了率は全部で数えた数字のまま');
  await pg.reload(); await pg.waitForSelector('[data-list]');
  ok(/f=/.test(await url(pg)) && await pg.locator(`[data-row="${books[1]?.id}"]`).count() === 0, '再読み込みしても絞り込みが保たれる');
  await pg.goBack(); await pg.waitForTimeout(300);
  ok(!/f=/.test(await url(pg)), `戻るで絞り込みの前へ（${await url(pg)}）`);
  // 手で並べる（並べ替えは既定の「手で並べた順」）: 3 つ目の子を 1 つ目の子の上に落とすと、その前の並び順で書く
  await go(pg, `?scope=p:proj-expo`); await pg.waitForSelector('[data-list]');
  const nBodies = state.bodies.length;
  await pg.dragAndDrop(`[data-row="${kids[2].id}"]`, `[data-row="${kids[0].id}"]`);
  await pg.waitForTimeout(400);
  const moved = state.bodies.slice(nBodies).find(x => x.itemId === kids[2].id);
  ok(!!moved && typeof moved.sortKey === 'number' && moved.sortKey < kids[0].sortKey && moved.status === undefined, `行を手で動かすと並び順（sortKey）だけを書く ${JSON.stringify(moved || null)}`);
  // 保存した絞り込みを選び、消す
  if (!(await pg.locator('[data-filters]').count())) await pg.click('[data-filter-toggle]');
  await pg.waitForSelector('[data-filters] [data-saved]');
  await pg.selectOption('[data-filters] [data-saved]', 'filt-0001');
  await pg.waitForSelector('[data-saved-remove]');
  await pg.click('[data-saved-remove]'); await pg.waitForTimeout(400);
  ok(state.filters.length === 0 && await pg.locator('[data-saved-remove]').count() === 0, '保存した絞り込みを消せる');
  await pg.getByText(D.tasks_f_clear, { exact: true }).click(); await pg.waitForTimeout(200);
  ok(!/f=/.test(await url(pg)), '絞り込みを外すと URL からも消える');
  // 自分のラベルの集まり（作る・名前と色を変える）
  await pg.click('[data-labels-manage]'); await pg.waitForSelector('[data-panel="labels"] [data-label-row]');
  ok(await pg.locator('[data-panel="labels"] [data-label-row]').count() === 2, '自分のラベルが名前と色の欄つきで並ぶ');
  await shot(pg, 'tasks-labels-ja.png');
  await pg.fill('[data-label-new]', '試しの新ラベル'); await pg.press('[data-label-new]', 'Enter'); await pg.waitForTimeout(400);
  ok(state.labelWrites.length === 1 && state.labelWrites[0].name === '試しの新ラベル' && !!state.labelWrites[0].opId, 'ラベルを作ると、人の口（POST /v1/labels）で opId つきで書く');
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(150);
  if (await pg.locator('[data-panel="labels"]').count()) await pg.click('[data-panel="labels"] [data-close]');
  // 2. カンバン
  await pg.click('[data-view="kanban"]'); await pg.waitForSelector('[data-kanban]');
  ok(/view=kanban/.test(await url(pg)), 'カンバンの見え方が URL に入る');
  ok(await pg.locator('[data-col]').count() === 4, 'カンバンの列は 4 つ（未着手・進行中・待ち・完了）');
  ok(await pg.locator(`[data-card="${ev.id}"]`).count() === 0, '予定はカンバンに出ない');
  await shot(pg, 'tasks-kanban-ja.png');
  await pg.reload(); await pg.waitForSelector('[data-kanban]');
  ok(true, '再読み込みしてもカンバンのまま');
  // 3. カレンダー
  await pg.click('[data-view="calendar"]'); await pg.waitForSelector('[data-calendar="month"]');
  ok(await pg.locator(`[data-day="${TODAY}"] [data-entry="${ev.id}"]`).count() === 1, '予定は今日の升に時刻つきで出る');
  ok(await pg.locator(`[data-day="${TODAY}"] [data-entry="${ev.id}"]`).innerText().then(s => s.includes('14:00–15:00')), '予定の時刻（14:00–15:00）');
  ok(await pg.locator('[data-undated]').count() === 1, '横に「期日なし」の列');
  await shot(pg, 'tasks-calendar-month-ja.png');
  await pg.click('[data-cal-mode="week"]'); await pg.waitForSelector('[data-calendar="week"]');
  await shot(pg, 'tasks-calendar-week-ja.png');
  // 4. 今日
  await pg.click('[data-rail="today"]'); await pg.waitForSelector('[data-today]');
  ok(await pg.locator(`[data-today-row="${ev.id}"]`).count() === 1, '今日の予定に出る');
  ok(await pg.locator(`[data-today-row="${kids[4].id}"]`).count() === 1, '期日を過ぎた物が「期日が今日まで」に出る');
  await shot(pg, 'tasks-today-ja.png');
  // 5. 中身の板
  await go(pg, `?scope=p:proj-expo`); await pg.waitForSelector('[data-list]');
  await pg.click(`[data-open-item="${root.id}"]`); await pg.waitForSelector(`[data-drawer="${root.id}"]`);
  await pg.waitForSelector('[data-note="note-1"]');
  ok(/item=/.test(await url(pg)), '開いている物が URL に入る');
  ok(await pg.locator('[data-ai-hand]').count() === 1 && await pg.locator('[data-ai-consult]').count() === 1, '「AI に任せる」「AI に相談」のボタン');
  ok(await pg.locator('[data-note-accept="note-1"]').count() === 1, '「提案」に 取り入れる / いらない');
  ok(await pg.locator('[data-note-accept="note-3"]').count() === 0 && await pg.locator('[data-note-ok="note-3"]').count() === 1, '中身の無い提案は「取り入れる」を出さず「わかった」だけ');
  ok(await pg.locator(`[data-drawer="${root.id}"]`).innerText().then(s => s.includes(D.tasks_answers_h) && s.includes(D.tasks_history_h) && s.includes(D.tasks_files_h)), '「AI の答え」・添付・履歴の欄');
  await shot(pg, 'tasks-item-ja.png');
  // 相談: 送る前に、会話を読める人と、答えがだれに見えるかを出す
  await pg.click('[data-ai-consult]'); await pg.waitForSelector('[data-consult-readers]');
  ok(await pg.locator('[data-consult-readers="1"]').innerText().then(s => s.includes('試しの相手') && s.includes(D.tasks_consult_kept)), '「AI に相談」の送る前に、会話を読める人が出る');
  await shot(pg, 'tasks-consult-ja.png');
  await pg.click('[data-ai-hand]'); await pg.waitForSelector('[data-panel="handoff"] [data-hand-copy]');
  ok(await pg.locator('[data-panel="handoff"]').innerText().then(s => s.includes('試しの会社') && s.includes(D.tasks_hand_from)), 'AI の担当に渡す前の確かめの板（会社・写す物）');
  await shot(pg, 'tasks-handoff-ja.png');
  await pg.click('[data-panel="handoff"] [data-close]');
  await pg.reload(); await pg.waitForSelector(`[data-drawer="${root.id}"]`);
  ok(true, '再読み込みしても中身の板が開いたまま');
  await pg.click(`[data-drawer="${root.id}"] [data-close]`);
  // 板はキーボードで: 行の題で Enter → 開く・焦点は板の中・Escape で閉じ、焦点は開いた元の行へ戻る
  await pg.waitForTimeout(200);
  await pg.focus(`[data-open-item="${root.id}"]`); await pg.keyboard.press('Enter'); await pg.waitForSelector(`[data-drawer="${root.id}"]`); await pg.waitForTimeout(150);
  ok(await pg.evaluate(id => { const d = document.querySelector(`[data-drawer="${id}"]`); return d.contains(document.activeElement) && d.getAttribute('aria-modal') === 'true' && !!d.getAttribute('aria-labelledby'); }, root.id), 'Enter で開くと焦点が板の中に移り、aria-modal と見出しの名前が付く');
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(250);
  ok(await pg.locator(`[data-drawer="${root.id}"]`).count() === 0, 'Escape で板が閉じる');
  ok(await pg.evaluate(id => document.activeElement?.getAttribute('data-open-item') === id, root.id), '閉じると焦点が開いた元の行に戻る');
  // 日付は確定してから書く: 1 文字ずつ打っている間は書かず、Enter で 1 回だけ書く
  { const n0 = state.bodies.length;
    await pg.click(`[data-due-cell="${kids[1].id}"]`); await pg.waitForSelector('input[data-commit-date]');
    // 年・月・日の欄を 1 文字ずつ打つ（欄の移りは右の矢印）
    for (const k of ['2', '0', '2', '7', 'ArrowRight', '0', '1', 'ArrowRight', '1', '5']) { await pg.keyboard.press(k); await pg.waitForTimeout(30); }
    await pg.waitForTimeout(250);
    const mid = state.bodies.length - n0;
    await pg.keyboard.press('Enter'); await pg.waitForTimeout(300);
    const w = state.bodies.slice(n0).filter(x => x.itemId === kids[1].id && Object.hasOwn(x, 'dueDate'));
    ok(mid === 0 && w.length === 1 && w[0].dueDate === '2027-01-15', `日付を 1 文字ずつ打っても途中で書かず、Enter で 1 回書く（途中 ${mid}・書いた ${JSON.stringify(w.map(x => x.dueDate))}）`); }
  // まとめて変える帯: 選んでも書かず、「変える」で 1 回だけ書く
  { await pg.click(`[data-select="${kids[0].id}"]`); await pg.click(`[data-select="${kids[1].id}"]`); await pg.waitForSelector('[data-bulk]');
    await pg.selectOption('[data-bulk-status]', 'doing'); await pg.waitForTimeout(200);
    const before = state.bulks.length;
    await pg.click('[data-bulk-apply]'); await pg.waitForTimeout(300);
    ok(before === 0 && state.bulks.length === 1 && state.bulks[0].patch?.status === 'doing' && state.bulks[0].itemIds.length === 2, `まとめて変える帯は「変える」を押した時に 1 回だけ書く ${JSON.stringify(state.bulks)}`);
    if (await pg.locator('[data-bulk]').count()) await pg.getByText(D.tasks_bulk_clear, { exact: true }).click(); }
  // 6. 公開の板
  await pg.click('[data-share-open]'); await pg.waitForSelector('[data-panel="share"] [data-share-person]');
  ok(await pg.locator(`[data-share-end="${VIEWER}"]`).count() === 1, '公開中の相手に「公開をやめる」');
  ok(await pg.locator('[data-panel="share"] [data-perm]').count() === 1, '「だれが何をできるか」の表');
  await shot(pg, 'tasks-share-ja.png');
  await pg.context().close(); }

// 7. 見るだけの相手: 変える部品が無い
{ state.who = VIEWER; const pg = await open(); await go(pg, `?scope=p:proj-expo`);
  await pg.waitForSelector('[data-list]');
  ok(await pg.locator('[data-view-only]').count() >= 1, '見るだけの帯が出る');
  ok((await rowText(pg, root.id)).includes('完了'), '見るだけでも完了率は見える');
  const counts = await pg.evaluate(() => ({
    status: document.querySelectorAll('[data-status-pick]').length, assignee: document.querySelectorAll('[data-assignee-pick]').length, due: document.querySelectorAll('[data-due-cell]').length,
    pr: document.querySelectorAll('[data-list] select.aiot-pr').length, lb: document.querySelectorAll('[data-list] .aiot-lbadd, [data-list] .aiot-tag-x').length, add: document.querySelectorAll('[data-quick-add]').length,
    share: document.querySelectorAll('[data-share-open]').length, select: document.querySelectorAll('[data-list] input[type="checkbox"]').length,
  }));
  ok(Object.values(counts).every(v => v === 0), `リストに変える部品が無い ${JSON.stringify(counts)}`);
  ok(await pg.locator('[data-rail="proj-books"]').count() === 0 && await pg.locator('[data-rail="proj-inbox"]').count() === 0, '公開されていないプロジェクト・受け皿は並びに出ない');
  await shot(pg, 'tasks-viewer-list-ja.png');
  await pg.click('[data-view="kanban"]'); await pg.waitForSelector('[data-kanban]');
  ok(await pg.locator('[data-kanban] select').count() === 0 && await pg.locator('[data-card][draggable="true"]').count() === 0, 'カンバンの札は動かせない');
  await pg.click(`[data-open-item="${root.id}"]`); await pg.waitForSelector(`[data-drawer="${root.id}"] [data-view-only]`);
  // 許可一覧の形: 板の中の button・input・select・textarea のうち、読むだけの部品（閉じる・子を開く・AI に相談・添付を開く）に無い物は 0
  const dr = await pg.evaluate(id => {
    const d = document.querySelector(`[data-drawer="${id}"]`);
    const READ_OK = '[data-close], [data-open-item], [data-open-kid], [data-ai-consult], [data-file-open], [data-perm-open]';
    return { bad: [...d.querySelectorAll('button, input, select, textarea, [role="button"]')].filter(e => !e.matches(READ_OK)).map(e => (e.getAttribute('data-note-accept') ? 'note-accept' : '') + e.outerHTML.slice(0, 90)) };
  }, root.id);
  ok(dr.bad.length === 0, `中身の板に、読むだけの許可一覧に無い部品が無い ${JSON.stringify(dr.bad)}`);
  await shot(pg, 'tasks-viewer-item-ja.png');
  await pg.click('[data-ai-consult]'); await pg.waitForSelector('[data-consult-readers]');
  ok(await pg.locator('[data-consult-readers]').innerText().then(s => s.includes(D.tasks_consult_only_you) && s.includes(D.tasks_consult_not_kept)), '見るだけの人の相談は、答えが会話にだけ返ると出る');
  await pg.context().close(); }

// AI の仕事の工程: 今日のまとめ → 中身の板（今の作業・全工程・元の情報）→ 確認の印 → 資料 → 狭い画面
{ state.who = ME;
  const work = (n, st, x = {}) => ({ work: { key: `k${n}`, state: st, issueId: `job-${n}`, ...x }, projectId: 'proj-inbox', labelIds: [] });
  const job = T('小さな見本市の準備', { ...work(1, 'todo'), note: '来月の見本市。会場は決まっている。' });
  const now = T('案内の文を確かめる', { parentId: job.id, ...work(2, 'review', { cardId: 'approval:co-test:card-2' }) }), next = T('印刷の見積もりを選ぶ', { parentId: job.id, ...work(3, 'review', { cardId: 'approval:co-test:card-3' }) });
  ITEMS.push(job, now, next, T('来場者の名簿をまとめる', { ...work(9, 'working'), handoff: { state: 'claimed', agentName: '総務の担当', mine: true } }));
  state.plans = [{ key: 'k1', issueId: 'job-1', plan: { mode: 'flow', steps: [{ title: '会場を決める', done: true }, { title: '案内を作る', issueId: 'job-2', checks: ['日付が合っている', '地図が入っている'] }, { title: '印刷を頼む', issueId: 'job-3', checks: ['部数'] }, { title: '当日の係を決める' }] } }];
  state.talks = [{ id: 'talk-1', title: '見本市の相談', status: 'in_review', originKind: 'manual', assigneeAgentId: 'ag-sec', createdByUserId: ME, updatedAt: new Date().toISOString() }];
  state.says = [{ id: 'say-1', authorAgentId: 'ag-sec', createdAt: new Date().toISOString(), body: `# 案内の下書き\n親タスクID：${job.id}\n- [x] 会場の住所\n- [ ] 開く時刻\n駅から歩いて 5 分です。` }];
  const pg = await open(); await go(pg, '?scope=today'); await pg.waitForSelector(`[data-case="${job.id}"]`);
  ok(await pg.locator(`[data-case-kid="${next.id}"] button`).isDisabled(), '後の工程は押せない');
  ok(await pg.locator('[data-day-ai="1"]').count() === 1, 'AI に依頼中が別の組');
  await shot(pg, 'tasks-today-case-ja.png');
  await pg.click(`[data-case="${job.id}"] [data-open-item="${job.id}"]`); await pg.waitForSelector(`[data-case-flow="${job.id}"]`);
  const box = async s => pg.locator(s).boundingBox();
  const a = await box('[data-case-now]'), c = await box('[data-case-steps]');
  ok(a.x + a.width <= c.x, '今の作業と全工程が横に並ぶ');
  await pg.locator('[data-check="0"]').check(); await pg.reload(); await pg.waitForSelector('[data-case-checks="1/2"]');
  ok(true, '確認の印が読み直しても残る');
  await shot(pg, 'tasks-case-flow-ja.png');
  await pg.click('[data-material] button'); await pg.waitForSelector('[data-paper]');
  await shot(pg, 'tasks-case-ja.png');
  await pg.setViewportSize({ width: 700, height: 1000 });
  ok(await pg.evaluate(() => { const d = document.querySelector('[data-drawer]'); return d.scrollWidth <= d.clientWidth + 1; }), '狭い画面で横にはみ出さない');
  await pg.context().close(); }

ok(state.unhandled.length === 0, `偽の口が知らない呼びが無い ${JSON.stringify(state.unhandled)}`);
ok(errs.length === 0, `JS のエラーなし ${JSON.stringify(errs)}`);
console.log(bad ? `NG ${bad} 件` : '全部 OK');
console.log(`画像: ${OUT}`);
await b.close();
