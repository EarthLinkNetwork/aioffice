// AI カンパニーの管理画面（Paperclip の中）。左メニューに 1 行・押すと全画面のこの画面へ。
// 仕様: docs/design/2026-12-19-ai-company-console.md（承認済み 2026-12-19）。見た目の契約: docs/mocks/paperclip-ai-company-console.html（v2）。
// 認可は Paperclip の会社の member の仕組みをそのまま使う（新しい権限は作らない）。会社ごとに /:prefix/ai-company に出る。
import { SETTINGS_SCHEMA } from './settings.mjs';
export const AI_COMPANY_ROUTE = 'ai-company';
export const UI_SLOTS = [
  { type: 'page', id: 'ai-company', displayName: 'AI Company', exportName: 'CompanyConsolePage', routePath: AI_COMPANY_ROUTE },
  { type: 'sidebar', id: 'ai-company-sidebar', displayName: 'AI Company', exportName: 'CompanyConsoleSidebarLink' },
];
export default {
  id: 'aioffice.ai-company',
  apiVersion: 1,
  version: '0.3.0',
  displayName: 'AI Company console',
  description: 'One sidebar line that opens a full-screen AI Company console: a dashboard of pluggable frames, plus AI office, inbox, secretary, task board, the daily digest, company and settings, scoped to the companies the signed-in person belongs to.',
  author: 'AI Office',
  categories: ['ui'],
  // 会社のデータは読むだけ。認可の仕組みは増やさない（member の判定は access.members.read で既存の仕組みを読むだけ）
  // 課題・担当・承認・判断・問いは、画面が本体の公開の口を開いている人の権限で読む（0.2.0）ので、worker の権限（agents・issues・approvals の read）は外した
  // plugin.state.*: 見る範囲の一覧の覚え書き（worker の instance scope）。0.1.1 まで申告が無く、誰が開いても enter が必ず断られていた（2026-12-23）
  capabilities: ['plugin.state.read', 'plugin.state.write', 'companies.read', 'access.members.read', 'ui.page.register', 'ui.sidebar.register'],
  instanceConfigSchema: SETTINGS_SCHEMA,
  entrypoints: { worker: './dist/worker.js', ui: './dist/ui' },
  ui: { slots: UI_SLOTS },
};
