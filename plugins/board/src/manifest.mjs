// タスクボード（/:会社の prefix/board）。課題をリストと Kanban で見て、札を動かして状態を変え、ラベル・担当で絞る。
// 設計: docs/design/2026-11-24-secretary-conversation-kanban.md §6。課題とラベルは画面から本体の /api を直に読む・書く（押した人の名義）
import { SIDEBAR_SCHEMA } from '../../sidebar-gate.mjs';
export const BOARD_ROUTE = 'board';
export const UI_SLOTS = [
  { type: 'page', id: 'board', displayName: 'Task board', exportName: 'BoardPage', routePath: BOARD_ROUTE },
  { type: 'sidebar', id: 'board-sidebar', displayName: 'Task board', exportName: 'BoardSidebarLink' },
];
export default {
  id: 'aioffice.board',
  apiVersion: 1,
  version: '0.5.0',
  displayName: 'AI Office task board',
  description: 'The task board: every open task as a list or a Kanban board, with one-click filters by label and owner, and a box to talk to the secretary.',
  author: 'AI Office',
  categories: ['ui'],
  capabilities: ['companies.read', 'agents.read', 'ui.page.register', 'ui.sidebar.register'],
  // 「秘書に話す」の相手（会社ごとの担当の id）。ops/board-config.mjs が ops/secretary-agents.json から書く。
  // 会社の設定を読む ctx.config.get は capability が要らない（SDK host-client-factory の "config.get": null）ので、capabilities は増やさない
  instanceConfigSchema: {
    type: 'object',
    properties: {
      hideSidebarLink: SIDEBAR_SCHEMA,
      secretaryAgentId: { type: 'string', title: 'The agent that receives what a person writes in the "Talk to the secretary" box (agent id of this company)' },
      timeZone: { type: 'string', title: 'The time zone that decides "today" for the daily talk with the secretary (e.g. Asia/Tokyo). Without it, the time zone of the person looking is used' },
      dailyTitle: { type: 'string', title: 'The title of the daily talk with the secretary, without the date (the same value as "dailyThread.title" of the secretary plugin)' },
    },
  },
  entrypoints: { worker: './dist/worker.js', ui: './dist/ui' },
  ui: { slots: UI_SLOTS },
};
