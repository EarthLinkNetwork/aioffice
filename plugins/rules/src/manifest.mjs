import { OWNER_SCHEMA } from '../../owner-gate.mjs';
// 業務ルールの記録の plugin。記録（人が承認した中身・照合が配った中身）・lock・dir の外へ移した物・照合の時刻を、会社ごとの plugin の state に置く。
// 口は持ち主だけの 2 つ: 読む（値と版）と、版を照らして書く（ifVersion が今の版と違えば 409）。照合（launcher か cron）はこの口ごしにだけ記録を読み書きする。
// 本体の plugin の口の method は GET・POST・PATCH・DELETE だけなので、書く口は PATCH にする。
// 業務ルールの画面をこの plugin に置くかは画面の段で決める（今は口だけ）。
const route = (routeKey, method, path) => ({ routeKey, method, path, auth: 'board', capability: 'api.routes.register', companyResolution: { from: 'query', key: 'companyId' } });
export default {
  id: 'aioffice.rules',
  apiVersion: 1,
  version: '0.1.0',
  displayName: 'AI Office business rules',
  description: 'Keeps the approved record of the company business rules in plugin state. The reconcile reads it and writes it back only through the owner-only routes; a write carries the version it read and is refused when someone saved in between.',
  author: 'AI Office',
  categories: ['automation'],
  capabilities: ['plugin.state.read', 'plugin.state.write', 'api.routes.register', 'instance.settings.register'],
  entrypoints: { worker: './dist/worker.js' },
  // 持ち主の userId（起動係が書く・設計 docs/design/2026-11-23-public-office-multi-user.md 2.2b）
  instanceConfigSchema: { type: 'object', properties: { ownerUserIds: OWNER_SCHEMA } },
  apiRoutes: [
    route('store-get', 'GET', '/store'),
    route('store-set', 'PATCH', '/store'),
  ],
};
