import { OWNER_SCHEMA } from '../../owner-gate.mjs';
// 外の仕組み（コーディングの担当・script など）の答え待ちの質問を 1 件ずつ受け、会社の受信箱（担当のいない課題＋答えの口）に積む plugin。
// 送り元は同じ id で何度積んでも 1 件のままで、id で答えの状態を読み戻せる。設計: docs/design/2026-12-01-question-intake.md
// capability は要る物を全部ここに書く（版上げで増えると本体が断り、入れ直しになる）。
export default {
  id: 'aioffice.question-intake',
  apiVersion: 1,
  version: '0.1.0',
  displayName: 'AI Office question intake (questions from outside systems)',
  description: 'Outside systems (coding agents, scripts) push one unanswered question at a time. Each becomes an issue with an answer box in the company inbox; pushing the same question id again never makes a second one, and the sender reads the answer back by id.',
  author: 'AI Office',
  categories: ['automation'],
  capabilities: [
    'plugin.state.read', 'plugin.state.write',
    'issues.read', 'issues.create', 'issues.update',
    'issue.comments.create',
    'issue.interactions.read', 'issue.interactions.create',
    'api.routes.register', 'instance.settings.register',
  ],
  entrypoints: { worker: './dist/worker.js' },
  instanceConfigSchema: {
    type: 'object',
    properties: {
      enabled: { type: 'boolean', title: 'Accept questions for this company', default: true },
      addresseeUserId: { type: 'string', title: 'The person the questions are addressed to (userId). Empty = not accepting' },
      ownerUserIds: OWNER_SCHEMA,
    },
  },
  // 3 つとも持ち主だけの口（owner-gate の表）。会社は query の companyId で決まる（外の送り元は本体の鍵＋この query で呼ぶ）
  apiRoutes: [
    { routeKey: 'post', method: 'POST', path: '/v1/questions', auth: 'board', capability: 'api.routes.register', companyResolution: { from: 'query', key: 'companyId' } },
    { routeKey: 'status', method: 'GET', path: '/v1/questions/status', auth: 'board', capability: 'api.routes.register', companyResolution: { from: 'query', key: 'companyId' } },
    { routeKey: 'close', method: 'POST', path: '/v1/questions/close', auth: 'board', capability: 'api.routes.register', companyResolution: { from: 'query', key: 'companyId' } },
  ],
};
