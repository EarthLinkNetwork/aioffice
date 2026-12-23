// 予定とタスクの plugin の manifest・口の分け方・表の移行（仕様 docs/design/2026-12-17-secretary-task-manager.md の 6・口の約束 2026-12-18-tasks-api.md）
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import manifest, { HUMAN_ROUTES, TALK_ROUTES, SYSTEM_ROUTES, UI_SLOTS, TASKS_ROUTE } from '../plugins/tasks/src/manifest.mjs';
import { ROUTES, gateRoute } from '../plugins/owner-gate.mjs';
import { PLUGIN_CAPABILITIES } from '@paperclipai/shared';
import { derivePluginDatabaseNamespace, splitSqlStatements, validatePluginMigrationStatement, validatePluginRuntimeQuery, validatePluginRuntimeExecute, checkParams } from './host-plugin-sql.mjs';
import { scopeOf, rosterOf } from '../plugins/tasks/src/lib/guard.mjs';

const dir = new URL('../plugins/tasks/', import.meta.url);

// 本体（@paperclipai 2026.1001.0）が会社の頭（/:companyPrefix/...）の下に取ってある道の写し。plugin の page の道がこれと重なると、
// 本体の画面が先に当たり、plugin の画面が出ない（0.1.0 の 'tasks' は本体の UI が /issues へ飛ばした）。本体の版を上げた時は 3 つの出どころと見比べて直す。
// (1) @paperclipai/shared の dist/constants.js の PLUGIN_RESERVED_COMPANY_ROUTE_SEGMENTS（manifest の検証が断る道）
const HOST_VALIDATOR_RESERVED = ['dashboard', 'onboarding', 'companies', 'company', 'settings', 'plugins', 'org', 'agents', 'projects', 'issues', 'goals', 'approvals', 'costs', 'activity', 'inbox', 'workspaces', 'design-guide', 'tests'];
// (2) @paperclipai/server の ui-dist/assets/router-*.js の会社の頭の道の一覧（new Set([...]) の 1 つ目。会社の頭の後の 1 つ目の区切りがこれなら本体の画面）
const HOST_UI_ROUTER_ROOTS = ['dashboard', 'companies', 'company', 'skills', 'teams-catalog', 'org', 'agents', 'chats', 'apps', 'projects', 'workspaces', 'execution-workspaces', 'issues', 'tasks', 'routines', 'goals', 'artifacts', 'tools', 'approvals', 'costs', 'usage', 'activity', 'audit', 'decisions', 'inbox', 'board-chat', 'u', 'design-guide', 'search', 'settings', 'timeline'];
// (3) @paperclipai/server の ui-dist/assets/index-*.js の router の道（{path:"..."} の全部。{path:"tasks", element: Navigate to "/issues"} を含む）
const HOST_UI_ROUTE_PATHS = ['activity', 'agents', 'approvals', 'apps', 'artifacts', 'audit', 'auth', 'board-chat', 'budgets', 'cases', 'companies', 'costs', 'dashboard', 'decisions', 'design-guide', 'goals', 'inbox', 'instance', 'issues', 'learnings', 'oauth-handoff', 'onboarding', 'org', 'pipelines', 'projects', 'review-queue', 'routines', 'runs', 'search', 'settings', 'status-cards', 'status', 'tasks', 'timeline', 'tools', 'workspaces'];
// 会社の頭の外の道（router-*.js の 2 つ目の new Set）。会社の頭に読まれないので重なってもよいが、紛らわしいので避ける
const HOST_GLOBAL_ROOTS = ['auth', 'invite', 'board-claim', 'cli-auth', 'docs', 'instance'];
const HOST_RESERVED_ROUTES = new Set([...HOST_VALIDATOR_RESERVED, ...HOST_UI_ROUTER_ROOTS, ...HOST_UI_ROUTE_PATHS, ...HOST_GLOBAL_ROOTS]);
const NS = derivePluginDatabaseNamespace(manifest.id, manifest.database.namespaceSlug);

test('capability は仕様 6 の一覧どおり（後から足せないので最初に全部）・どれも本体の名前・外へ送る宣言を持たない', () => {
  const want = ['companies.read', 'access.members.read', 'agents.read', 'issues.read', 'issues.create', 'issues.update', 'issues.wakeup', 'issue.comments.read', 'issue.comments.create', 'events.subscribe', 'events.emit', 'plugin.state.read', 'plugin.state.write', 'database.namespace.migrate', 'database.namespace.read', 'database.namespace.write', 'api.routes.register', 'instance.settings.register', 'ui.page.register', 'ui.sidebar.register'];
  assert.deepEqual([...manifest.capabilities].sort(), [...want].sort());
  for (const c of manifest.capabilities) assert.ok(PLUGIN_CAPABILITIES.includes(c), c);
  for (const c of ['http.outbound', 'secrets.read-ref', 'agents.invoke', 'jobs.schedule', 'webhooks.receive']) assert.ok(!manifest.capabilities.includes(c), c);
  assert.ok(!manifest.jobs?.length && !manifest.webhooks?.length);
});

test('page の道: 自社の plugin のどの page の道も本体の取ってある道と重ならない・左の並びと AI カンパニーのメニューは同じ画面を出す', async () => {
  // 0.1.0 の 'tasks' は本体の取ってある道で、写しの一覧が捕まえる（直した後も、捕まえる力が落ちていないことを確かめる）
  assert.ok(HOST_RESERVED_ROUTES.has('tasks'));
  const routes = [];
  for (const name of readdirSync(new URL('../plugins/', import.meta.url), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)) {
    const file = new URL(`../plugins/${name}/src/manifest.mjs`, import.meta.url);
    let m; try { m = await import(file); } catch (e) { if (e.code === 'ERR_MODULE_NOT_FOUND' && String(e.message).includes(`${name}/src/manifest.mjs`)) continue; throw e; }
    for (const s of m.default?.ui?.slots || []) if (s.routePath) routes.push([name, s.routePath]);
  }
  assert.ok(routes.some(([n, r]) => n === 'tasks' && r === TASKS_ROUTE), 'tasks の page を読めた');
  for (const [name, r] of routes) assert.ok(!HOST_RESERVED_ROUTES.has(r), `${name} の page の道 ${r} が本体の取ってある道と重なる`);
  assert.equal(new Set(routes.map(([, r]) => r)).size, routes.length, 'plugin 同士の道も重ならない');
  // AI カンパニーのメニューの「タスクボード」は、別の道へ移らず、この plugin の画面の部品をそのまま中に出す（0.2.0）
  assert.match(readFileSync(new URL('../plugins/ai-company/src/sections.mjs', import.meta.url), 'utf8'), /import \{ TasksPage \} from '\.\.\/\.\.\/tasks\/src\/ui\/page\.mjs'/);
  const page = readFileSync(new URL('src/ui/page.mjs', dir), 'utf8');
  assert.match(page, /href: `\/\$\{encodeURIComponent\(prefix\)\}\/\$\{TASKS_ROUTE\}`/, '左の並びは TASKS_ROUTE で道を組む');
});

test('id・page の道・左の並び・package.json の向き先', () => {
  assert.equal(manifest.id, 'aioffice.tasks');
  assert.equal(TASKS_ROUTE, 'plans');
  assert.ok(!HOST_RESERVED_ROUTES.has(TASKS_ROUTE), '本体の取ってある道でない');
  assert.deepEqual(UI_SLOTS.map(s => s.type), ['page', 'sidebar']);
  assert.deepEqual(manifest.ui.slots, UI_SLOTS);
  assert.equal(manifest.entrypoints.ui, './dist/ui');
  const pkg = JSON.parse(readFileSync(new URL('package.json', dir), 'utf8'));
  assert.equal(pkg.paperclipPlugin.manifest, './dist/manifest.js');
  assert.equal(pkg.paperclipPlugin.worker, './dist/worker.js');
  assert.equal(pkg.version, manifest.version);
});

test('設定: 持ち主・秘書・名簿（人と会社の持ち主）・共有の場・語りかけの題・仕組みの印', () => {
  const p = manifest.instanceConfigSchema.properties;
  for (const k of ['ownerUserIds', 'secretaryAgentId', 'people', 'companyOwners', 'sharedTalk', 'briefTitle', 'systemTitlePrefixes', 'talkMayShare', 'digestsPerDay']) assert.ok(p[k], k);
});

test('口は 4 種類: 人の口（board・会社は query）・秘書の口（agent・会社は課題・checkout を常に確かめる）・見張りと仲立ち（持ち主だけ）', () => {
  const all = manifest.apiRoutes;
  assert.equal(all.length, HUMAN_ROUTES.length + TALK_ROUTES.length + SYSTEM_ROUTES.length);
  assert.equal(new Set(all.map(r => r.routeKey)).size, all.length, 'routeKey は重ならない');
  assert.equal(new Set(all.map(r => `${r.method} ${r.path}`)).size, all.length, '道は重ならない');
  for (const r of all) assert.match(r.routeKey, /^[a-z][a-z0-9-]*$/, r.routeKey);
  for (const r of HUMAN_ROUTES) { assert.equal(r.auth, 'board', r.routeKey); assert.deepEqual(r.companyResolution, { from: 'query', key: 'companyId' }); }
  for (const r of TALK_ROUTES) {
    assert.equal(r.auth, 'agent', r.routeKey);
    assert.deepEqual(r.companyResolution, { from: 'issue', param: 'issueId' });
    assert.equal(r.checkoutPolicy, 'always-for-agent');
    assert.ok(r.path.startsWith('/v1/talk/:issueId'), r.path);
  }
  assert.deepEqual(SYSTEM_ROUTES.map(r => r.routeKey), ['tick', 'bridge']);
  for (const r of SYSTEM_ROUTES) assert.equal(r.auth, 'board');
});

test('owner-gate の表: manifest の口は表の 1 つだけに入る・担当の口は auth agent だけ・表の口は manifest にある', () => {
  const t = ROUTES['aioffice.tasks'];
  assert.ok(t);
  for (const r of manifest.apiRoutes) {
    const where = ['member', 'agent', 'owner'].filter(k => t[k].includes(r.routeKey));
    assert.equal(where.length, 1, r.routeKey);
    assert.equal(r.auth === 'agent', where[0] === 'agent', r.routeKey);
  }
  for (const k of ['member', 'agent', 'owner']) for (const rk of t[k]) assert.ok(manifest.apiRoutes.some(r => r.routeKey === rk), rk);
  assert.deepEqual(t.owner, ['tick', 'bridge']);
  assert.deepEqual(t.agent, TALK_ROUTES.map(r => r.routeKey));
});

test('gateRoute: 見張りの口は持ち主だけ・人の口は会社の member に開く（中身の絞りは worker）・秘書の口は設定を読まない', async () => {
  const cfg = { c1: { ownerUserIds: ['own'] } };
  const g = (routeKey, actor) => gateRoute('aioffice.tasks', { routeKey, companyId: 'c1', actor }, c => cfg[c] || {});
  assert.deepEqual(await g('tick', { userId: 'own' }), { owner: true });
  assert.equal((await g('tick', { userId: 'm1' })).deny.status, 403);
  assert.equal((await g('bridge', { userId: 'm1' })).deny.status, 403);
  assert.deepEqual(await g('items', { userId: 'm1' }), { owner: false });
  let read = 0;
  assert.deepEqual(await gateRoute('aioffice.tasks', { routeKey: 'talk-add', companyId: 'c1', actor: { agentId: 'a' } }, () => { read += 1; return {}; }), { owner: false });
  assert.equal(read, 0);
  assert.equal((await g('nope', { userId: 'own' })).deny.status, 404);
});

const sql = readFileSync(new URL('migrations/001_init.sql', dir), 'utf8');
const statements = splitSqlStatements(sql);

test('移行: どの文も本体の検査を通る（決まった schema の名前・壊す文なし・禁じた語なし）', () => {
  assert.equal(NS, 'plugin_tasks_9a7edb71ce');
  assert.ok(statements.length >= 20);
  for (const s of statements) assert.doesNotThrow(() => validatePluginMigrationStatement(s, NS), s.slice(0, 120));
  const names = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)\.(\w+)/g)];
  for (const m of names) assert.equal(m[1], NS);
  const tables = names.map(m => m[2]);
  for (const t of ['projects', 'project_shares', 'items', 'labels', 'item_labels', 'item_comments', 'item_files', 'file_chunks', 'item_events', 'item_notes', 'reminders', 'reminder_fires', 'saved_filters', 'handoffs', 'ops', 'confirms', 'talk_owners', 'tick_state']) assert.ok(tables.includes(t), t);
});

test('移行: 持ち主が空の行・形の違う人の id・board と local-board・自分自身への公開・受け皿の公開を表が断る形がある', () => {
  assert.match(sql, /owner_user_id text NOT NULL CHECK \(owner_user_id ~ '\^\[A-Za-z0-9_\.:-\]\{1,128\}\$' AND owner_user_id NOT IN \('board', 'local-board'\)\)/);
  assert.match(sql, /CHECK \(user_id <> owner_user_id\)/);
  assert.match(sql, /is_inbox boolean NOT NULL DEFAULT false CHECK \(is_inbox = false\)/);
  assert.match(sql, /FOREIGN KEY \(parent_id, project_id\) REFERENCES plugin_tasks_9a7edb71ce\.items \(id, project_id\)/, '子は親と同じプロジェクト');
  // 人の id を持つ列は、どれも同じ形の CHECK を持つ
  for (const m of sql.matchAll(/^\s+(\w*(?:user_id|_by))\s+text\b(.*)$/gm)) assert.match(m[2], /CHECK/, `${m[1]} に CHECK`);
});

test('移行の記録: migrations.lock.json が file の sha256 と同じ（配った file は書き換えない）', () => {
  const lock = JSON.parse(readFileSync(new URL('migrations.lock.json', dir), 'utf8'));
  const files = readdirSync(new URL('migrations/', dir)).filter(f => f.endsWith('.sql')).sort();
  assert.deepEqual(files, Object.keys(lock).sort());
  for (const f of files) assert.equal(createHash('sha256').update(readFileSync(new URL(`migrations/${f}`, dir))).digest('hex'), lock[f], f);
});

test('守りの条件の SQL の断片は、本体の読む文・書く文の検査と $n の数の検査を通る', () => {
  const s = scopeOf('u1', rosterOf({ people: { u1: { name: 'A' } } }));
  const q = `SELECT p.id, ${s.roleSql(NS, 'p', 1)} AS role FROM ${NS}.projects p WHERE ${s.where(NS, 'p', 1)} AND p.archived_at IS NULL ORDER BY p.sort_key LIMIT 500`;
  assert.doesNotThrow(() => validatePluginRuntimeQuery(q, NS));
  assert.doesNotThrow(() => checkParams(q, s.params));
  const tree = `WITH RECURSIVE t AS (SELECT i.* FROM ${NS}.items i JOIN ${NS}.projects p ON p.id = i.project_id WHERE ${s.where(NS, 'p', 1)} AND i.parent_id IS NULL AND i.project_id = $3 UNION ALL SELECT c.* FROM ${NS}.items c JOIN t ON c.parent_id = t.id AND c.project_id = t.project_id) SELECT * FROM t`;
  assert.doesNotThrow(() => validatePluginRuntimeQuery(tree, NS));
  assert.doesNotThrow(() => checkParams(tree, [...s.params, 'pid']));
  // 書く文: 書ける条件（whereEdit）を同じ 1 文の中に掛ける（読んでから書く間に公開が外れても書かない）
  const w = `UPDATE ${NS}.items i SET title = $5, updated_at = now() FROM ${NS}.projects p WHERE p.id = i.project_id AND i.id = $4 AND ${s.whereEdit(NS, 'p', 1)}`;
  assert.doesNotThrow(() => validatePluginRuntimeExecute(w, NS));
  assert.doesNotThrow(() => checkParams(w, [...s.editParams, 'item', 'title']));
  // 読む文に書く語（列の名前の中でなく、語として）が入ると本体が断る
  assert.throws(() => validatePluginRuntimeQuery(`SELECT 1 AS update FROM ${NS}.items`, NS));
  assert.doesNotThrow(() => validatePluginRuntimeQuery(`SELECT updated_at, created_at FROM ${NS}.items`, NS), '列の名前の一部なら通る');
});
