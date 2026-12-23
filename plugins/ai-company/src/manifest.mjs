// AI カンパニーの管理画面（Paperclip の中）。左メニューに 1 行・押すと全画面のこの画面へ。
// 仕様: docs/design/2026-12-19-ai-company-console.md（承認済み 2026-12-19）。見た目の契約: docs/mocks/paperclip-ai-company-console.html（v2）。
// 認可は Paperclip の会社の member の仕組みをそのまま使う（新しい権限は作らない）。会社ごとに /:prefix/ai-company に出る。
export const AI_COMPANY_ROUTE = 'ai-company';
export const UI_SLOTS = [
  { type: 'page', id: 'ai-company', displayName: 'AI Company', exportName: 'CompanyConsolePage', routePath: AI_COMPANY_ROUTE },
  { type: 'sidebar', id: 'ai-company-sidebar', displayName: 'AI Company', exportName: 'CompanyConsoleSidebarLink' },
];
export default {
  id: 'aioffice.ai-company',
  apiVersion: 1,
  version: '0.1.1',
  displayName: 'AI Company console',
  description: 'One sidebar line that opens a full-screen AI Company console: a dashboard of pluggable frames, plus AI office, inbox, secretary, task board, the daily digest, company and settings, scoped to the companies the signed-in person belongs to.',
  author: 'AI Office',
  categories: ['ui'],
  // 読むだけの capability。認可の仕組みは増やさない（member の判定は access.members.read で既存の仕組みを読むだけ）
  capabilities: ['companies.read', 'agents.read', 'issues.read', 'approvals.read', 'access.members.read', 'ui.page.register', 'ui.sidebar.register'],
  entrypoints: { worker: './dist/worker.js', ui: './dist/ui' },
  ui: { slots: UI_SLOTS },
};
