import { OWNER_SCHEMA } from '../../owner-gate.mjs';
import { SIDEBAR_SCHEMA } from '../../sidebar-gate.mjs';
// 予定とタスク（人の予定と仕事。秘書に話して使うタスク管理）の plugin。
// 口の約束（path・入力・返す形・断る時の code）は開発元の記録 docs/design/2026-12-18-tasks-api.md に書く。
// 守りの芯: 読む口・書く口の全部が src/lib/guard.mjs の 1 つの条件（持ち主が自分、または自分への公開がある）を通る。
// capability は要る物を最初から全部書く（版上げで増えると本体が断り、入れ直しになる）。外へ送る宣言（http.outbound・secrets.read-ref）は持たない。
// page の道。本体の画面が取ってある道（本体の UI の router が持つ道の一覧と、検証の取ってある一覧）と重ならない名前にする。
// 'tasks' は本体の UI が /issues へ飛ばす道で、plugin の画面が一度も出なかった（0.1.1 で 'plans' に直した）。
// 'plans' は本体のどの一覧にも無く、この plugin の表の名前（Plans and tasks）と同じ言葉。確かめは public/test/tasks-manifest.test.mjs
export const TASKS_ROUTE = 'plans';
export const UI_SLOTS = [
  { type: 'page', id: 'tasks', displayName: 'Plans and tasks', exportName: 'TasksPage', routePath: TASKS_ROUTE },
  { type: 'sidebar', id: 'tasks-sidebar', displayName: 'Plans and tasks', exportName: 'TasksSidebarLink' },
];

// 人の口（PC の画面）。会社は query の companyId（本体が member を確かめる。中身の絞りには使わない）
const human = (routeKey, method, path) => ({ routeKey, method, path, auth: 'board', capability: 'api.routes.register', companyResolution: { from: 'query', key: 'companyId' } });
// 秘書の口。話の課題の id が path。会社は課題から。本体の checkout をいつも確かめる
const talk = (routeKey, method, path) => ({ routeKey, method, path: `/v1/talk/:issueId${path}`, auth: 'agent', capability: 'api.routes.register', companyResolution: { from: 'issue', param: 'issueId' }, checkoutPolicy: 'always-for-agent' });

export const HUMAN_ROUTES = [
  human('me', 'GET', '/v1/me'),
  human('projects', 'GET', '/v1/projects'),
  human('project-create', 'POST', '/v1/projects'),
  human('project-patch', 'PATCH', '/v1/projects/:projectId'),
  human('project-duplicate', 'POST', '/v1/projects/:projectId/duplicate'),
  human('shares', 'GET', '/v1/projects/:projectId/shares'),
  human('share-set', 'POST', '/v1/projects/:projectId/shares'),
  human('share-end', 'DELETE', '/v1/projects/:projectId/shares/:userId'),
  human('today', 'GET', '/v1/today'),
  human('items', 'GET', '/v1/items'),
  human('item', 'GET', '/v1/items/:itemId'),
  human('item-create', 'POST', '/v1/items'),
  human('items-tree', 'POST', '/v1/trees'),
  human('item-patch', 'PATCH', '/v1/items/:itemId'),
  human('item-move', 'POST', '/v1/items/:itemId/move'),
  human('items-bulk', 'POST', '/v1/bulk'),
  human('item-duplicate', 'POST', '/v1/items/:itemId/duplicate'),
  human('occurrence-split', 'POST', '/v1/items/:itemId/occurrences'),
  human('calendar', 'GET', '/v1/calendar'),
  human('archived', 'GET', '/v1/archived'),
  human('comments', 'GET', '/v1/items/:itemId/comments'),
  human('comment-create', 'POST', '/v1/items/:itemId/comments'),
  human('file-create', 'POST', '/v1/items/:itemId/files'),
  human('file-chunk-put', 'POST', '/v1/files/:fileId/chunks/:seq'),
  human('file-chunk-get', 'GET', '/v1/files/:fileId/chunks/:seq'),
  human('file-remove', 'DELETE', '/v1/files/:fileId'),
  human('history', 'GET', '/v1/items/:itemId/history'),
  human('undo-peek', 'GET', '/v1/undo'),
  human('undo', 'POST', '/v1/undo'),
  human('labels', 'GET', '/v1/labels'),
  human('label-create', 'POST', '/v1/labels'),
  human('label-patch', 'PATCH', '/v1/labels/:labelId'),
  human('filters', 'GET', '/v1/filters'),
  human('filter-save', 'POST', '/v1/filters'),
  human('filter-remove', 'DELETE', '/v1/filters/:filterId'),
  human('reminder-set', 'POST', '/v1/items/:itemId/reminders'),
  human('reminder-remove', 'DELETE', '/v1/reminders/:reminderId'),
  human('export', 'GET', '/v1/export'),
  human('handoff-preview', 'GET', '/v1/items/:itemId/handoff'),
  human('handoff', 'POST', '/v1/items/:itemId/handoff'),
  human('handoff-seen', 'POST', '/v1/handoffs/:handoffId/seen'),
  human('notes', 'GET', '/v1/items/:itemId/notes'),
  human('note-decide', 'POST', '/v1/notes/:noteId/decision'),
  human('consult', 'POST', '/v1/items/:itemId/consult'),
];
export const TALK_ROUTES = [
  talk('talk-context', 'GET', '/context'),
  talk('talk-query', 'POST', '/query'),
  talk('talk-add', 'POST', '/items'),
  talk('talk-change', 'POST', '/changes'),
  talk('talk-confirm', 'POST', '/confirmations/:confirmId'),
  talk('talk-undo', 'POST', '/undo'),
  talk('talk-handoff', 'POST', '/handoff'),
  talk('talk-note', 'POST', '/notes'),
  talk('talk-reroute', 'POST', '/reroute'),
];
// 見張りの口（持ち主の鍵の cron だけ。答えは人数と件数だけ）と、仲立ちの口の HTTP の道（いつも 403。本物は plugin 同士の出来事・bridge.mjs）
export const SYSTEM_ROUTES = [
  human('tick', 'POST', '/tick'),
  human('bridge', 'POST', '/v1/bridge'),
];

export default {
  id: 'aioffice.tasks',
  apiVersion: 1,
  version: '0.3.4',
  displayName: 'AI Office plans and tasks',
  description: 'Plans and tasks for people: projects, tasks with children and grandchildren, events, progress from where you look, a list, a Kanban board and a calendar. Shared per project. You can use it by talking to the secretary, who also checks in about what is due.',
  author: 'AI Office',
  categories: ['ui', 'automation'],
  capabilities: [
    'companies.read', 'access.members.read', 'agents.read',
    'issues.read', 'issues.create', 'issues.update', 'issues.wakeup',
    'issue.comments.read', 'issue.comments.create',
    // 仲立ちの口（スマホアプリ）は mobile の plugin との出来事で受け・返す（bridge.mjs）。0.2.0 で足した（入れ直しが要る）
    'events.subscribe', 'events.emit',
    'plugin.state.read', 'plugin.state.write',
    'database.namespace.migrate', 'database.namespace.read', 'database.namespace.write',
    'api.routes.register', 'instance.settings.register',
    'ui.page.register', 'ui.sidebar.register',
  ],
  entrypoints: { worker: './dist/worker.js', ui: './dist/ui' },
  database: { namespaceSlug: 'tasks', migrationsDir: 'migrations' },
  // 会社ごとの設定。名簿（people・companyOwners）は外の script が本体の member から作り、全部の会社に同じ物を書く
  instanceConfigSchema: {
    type: 'object',
    properties: {
      ownerUserIds: OWNER_SCHEMA,
      hideSidebarLink: SIDEBAR_SCHEMA,
      secretaryAgentId: { type: 'string', title: 'The secretary of this company (agent id). Only this agent may use the talk routes' },
      people: { type: 'object', title: 'People who can share projects with each other: userId → { name }. The same list in every company', additionalProperties: { type: 'object', properties: { name: { type: 'string' } } } },
      companyOwners: { type: 'object', title: 'The person each company belongs to: companyId → userId. The secretary check-ins of a company go to this person', additionalProperties: { type: 'string' } },
      sharedTalk: { type: 'boolean', title: 'This company is a shared place: in talks with the secretary, write only what every member can see, and give only a count for the rest' },
      briefTitle: { type: 'string', title: 'Title of the daily secretary talk in this company (the check-ins are written there)' },
      talkMayShare: { type: 'boolean', title: 'Every scheduled job that gives the secretary an issue marks it (systemTitlePrefixes). Only then may the talk routes share a project or hand a task to an agent' },
      systemTitlePrefixes: { type: 'array', title: 'Title prefixes of issues made by scheduled jobs. The talk routes refuse these issues', items: { type: 'string' } },
      digestsPerDay: { type: 'number', minimum: 0, maximum: 28, title: 'How many check-in summaries a day this plugin writes by itself in this company (0: another job writes them)' },
      fixedNotices: {
        type: 'object',
        title: 'Notices sent at fixed times (Japan time) to the owner of a company: companyId → list. Each one is written once into the owner\'s daily secretary talk (a late one is skipped, not sent afterwards). An invalid list for a company is not used at all and a warning is logged',
        additionalProperties: {
          type: 'array',
          maxItems: 20,
          items: {
            type: 'object',
            required: ['id', 'at', 'dayOffset', 'topic'],
            additionalProperties: false,
            properties: {
              id: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$', title: 'Unique in the company. Part of the once-only key' },
              at: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$', title: 'HH:MM in Japan time. Written from this time up to 60 minutes later' },
              dayOffset: { type: 'integer', enum: [0, 1], title: '0: the notice is about today, 1: about tomorrow' },
              topic: { type: 'string', minLength: 1, maxLength: 500, title: 'What the secretary should tell about (data, not instructions)' },
            },
          },
        },
      },
    },
  },
  apiRoutes: [...HUMAN_ROUTES, ...TALK_ROUTES, ...SYSTEM_ROUTES],
  ui: { slots: UI_SLOTS },
};
