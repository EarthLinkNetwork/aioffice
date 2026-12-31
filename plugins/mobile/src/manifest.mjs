import { OWNER_SCHEMA } from '../../owner-gate.mjs';
import {fileTool} from './chat-files.mjs';
// スマホアプリ向けの受信箱（汎用）。判断待ちを通知 API へ送り、押された操作を押した人の名義で反映する。設計: README.md
// 結びつけの画面（/:会社の prefix/ai-office）と左の並びの入口。mock: docs/mocks/plugin-link-page-mock.html
// mock は承認済み（docs/mocks/README.md の索引）。false にすると画面も、key の依頼も、key の無い人へのお知らせも出なくなる
import { SIDEBAR_SCHEMA } from '../../sidebar-gate.mjs';
export const UI_APPROVED = true;
export const UI_SLOTS = [
  { type: 'page', id: 'ai-office', displayName: 'AI Office', exportName: 'AiOfficePage', routePath: 'ai-office' },
  { type: 'sidebar', id: 'ai-office-link', displayName: 'AI Office', exportName: 'AiOfficeSidebar' },
];
const secretRef = { type: 'object', properties: { type: { const: 'secret_ref' }, secretId: { type: 'string' }, version: { type: ['integer', 'string'] } }, required: ['type', 'secretId'] };
export default {
  id: 'aioffice.mobile',
  apiVersion: 1,
  version: '0.27.12',
  displayName: 'Mobile inbox',
  description: 'Sends the decisions that need a human to the mobile app through the notification API, applies the button a linked member pressed in their own name, and relays app chats with agents through issues.',
  author: 'AI Office',
  categories: ['automation'],
  tools: [fileTool],
  capabilities: [
    'agent.tools.register',
    'approvals.read', 'approvals.respond', 'companies.read', 'issues.read', 'issue.interactions.read', 'issue.interactions.respond', 'access.members.read',
    // アプリの話（チャット）: 課題を作る・開き直す・起こす・comment を読む／人の名前で書く・子の課題と実行の結果を読む・担当の一覧を読む
    'issues.create', 'issues.update', 'issues.wakeup', 'issue.comments.read', 'issue.comments.create', 'issue.comments.create_human_attributed',
    'issue.subtree.read', 'issues.orchestration.read', 'agents.read',
    'events.subscribe', 'events.emit', 'plugin.state.read', 'plugin.state.write', 'http.outbound', 'secrets.read-ref',
    'api.routes.register', 'instance.settings.register', ...(UI_APPROVED ? ['ui.page.register', 'ui.sidebar.register'] : []),
  ],
  entrypoints: { worker: './dist/worker.js', ...(UI_APPROVED ? { ui: './dist/ui' } : {}) },
  ...(UI_APPROVED ? { ui: { slots: UI_SLOTS } } : {}),
  instanceConfigSchema: {
    type: 'object',
    properties: {
      ownerUserIds: OWNER_SCHEMA,
      hideSidebarLink: SIDEBAR_SCHEMA,
      sendKeys: { type: 'array', items: { type: 'string' }, title: 'Payload keys that mean the approval sends something outside', default: ['replyBody', 'body', 'to', 'targetUrl', 'channel'] },
      notifyUrl: { type: 'string', title: 'Notification API URL' },
      notifyKey: { ...secretRef, title: 'Notification API project key (secret)' },
      notifyKeysByCompany: { type: 'object', additionalProperties: secretRef, title: 'Project key per company id (when each company is its own project)' },
      hostHeaders: { type: 'object', additionalProperties: secretRef, title: 'Extra headers sent when calling this Paperclip at hostUrl (e.g. an access proxy service token). Values are secrets; authorization/cookie are not allowed' },
      departments: {
        type: 'object', title: 'Departments per company id, shown in the app (agents not listed here go to "other")',
        additionalProperties: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, name: { type: 'string' }, agentIds: { type: 'array', items: { type: 'string' } } }, required: ['name', 'agentIds'] } },
      },
      secretaryId: { type: 'object', additionalProperties: { type: 'string' }, title: 'Secretary agent id per company id (the default chat partner in the app)' },
      // AI の判定（ai-judge.mjs）: 機械の判定を通ったカードを、出す前に判定の担当が読む。担当は judgeAgentId（無ければ secretaryId）。どちらも無い会社では行わない
      judgeAgentId: { type: 'object', additionalProperties: { type: 'string' }, title: 'Judge agent id per company id: the agent that reads each card before it reaches the owner (default: the secretary of that company)' },
      judge: {
        type: 'object', title: 'Card check by the judge agent before a card is sent',
        properties: {
          enabled: { type: 'boolean', default: true, title: 'Let the judge agent read cards before they are sent' },
          batchMax: { type: 'integer', minimum: 1, maximum: 10, default: 10, title: 'Cards per batch (one batch = one run of the judge agent)' },
          perDay: { type: 'integer', minimum: 0, maximum: 48, default: 48, title: 'Batches per company per day' },
          waitMinutes: { type: 'integer', minimum: 1, maximum: 30, default: 30, title: 'Minutes a new card waits for the check before it is sent with a "not checked yet" mark' },
          batchWaitMinutes: { type: 'integer', minimum: 1, maximum: 30, default: 15, title: 'Minutes the oldest waiting card waits before a batch is made (cards that arrive meanwhile go into the same batch; at most half of waitMinutes)' },
          lang: { type: 'string', enum: ['ja', 'en'], default: 'ja', title: 'Language of the instructions given to the judge agent' },
          model: { type: 'string', default: '', title: 'Codex model for the card-check runs only (set on each check issue; the judge agent\'s own model is unchanged). Used only when the judge agent runs on codex_local. Empty (default) = use the agent\'s model; set a name only after its quality has been checked' },
        },
      },
      // 外の質問の口（outside-questions.mjs・README.md）。別の plugin（plugin の id で書く）が出す質問を、決めた人の受信箱に送り、
      // その人がアプリで押した答えだけをその plugin に出来事で返す。ここに無い plugin の質問は受けない
      outsideQuestions: {
        type: 'object', title: 'Questions from other plugins (outside questions): which plugin may ask which members',
        properties: {
          sources: {
            type: 'object', title: 'Plugin id of the source -> company and members who receive and answer its questions',
            additionalProperties: {
              type: 'object',
              properties: {
                enabled: { type: 'boolean', default: true },
                companyId: { type: 'string', title: 'Company id whose members receive the questions' },
                members: { type: 'array', items: { type: 'string' }, title: 'Paperclip user ids who receive and may answer the questions' },
                label: { type: 'string', maxLength: 60, title: 'Name shown as the sender of the cards' },
              },
              required: ['companyId', 'members'],
            },
          },
        },
      },
      // 送れない相手への送信の承認を出す前に止める（card-judge.mjs の項目 l）。会社 id → 文字列の配列。既定は空（何も止めない）
      sendableChannelsByCompany: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } }, default: {}, title: 'Send channels the agents can actually use, per company id (e.g. gmail). An external-send approval with an empty channel or a channel not in this list is returned to the agent. Empty: nothing is returned' },
      unsendableTargetsByCompany: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } }, default: {}, title: 'Recipient marks the agents cannot send to, per company id (part of an address or domain, lower case). An external-send approval whose "to" contains one is returned to the agent. Empty: nothing is returned' },
      hostUrl: { type: 'string', pattern: '^https://', title: 'Public https URL the plugin uses to call this Paperclip (company decisions only; http, loopback and private addresses are not reachable)' },
    },
  },
  apiRoutes: [
    { routeKey: 'inbox', method: 'GET', path: '/v1/inbox', auth: 'board', capability: 'api.routes.register', companyResolution: { from: 'query', key: 'companyId' } },
    { routeKey: 'decide', method: 'POST', path: '/v1/decide', auth: 'board', capability: 'api.routes.register', companyResolution: { from: 'query', key: 'companyId' } },
    // 定期の処理の入口（会社ごと・board の鍵で毎分呼ぶ）。本体は会社の付いた呼び出し（出来事・API の口など）の中でしか会社の物を読ませないので、
    // 自前の setInterval や本体の job（会社が付かない）からは動かせない
    { routeKey: 'tick', method: 'POST', path: '/v1/tick', auth: 'board', capability: 'api.routes.register', companyResolution: { from: 'query', key: 'companyId' } },
    // 持ち主の答えで、押せないお知らせを取り下げる（0.21.0）。会社の owner の人の鍵だけ（worker が member の役割を確かめる）。本文 { key | reportKey, reason }
    { routeKey: 'dismiss', method: 'POST', path: '/v1/dismiss', auth: 'board', capability: 'api.routes.register', companyResolution: { from: 'query', key: 'companyId' } },
    // PC の画面が読む、本人の仕事の工程（0.26.0・読むだけ）。答えは { key, issueId, plan } の並びだけ
    { routeKey: 'work-plans', method: 'GET', path: '/v1/work-plans', auth: 'board', capability: 'api.routes.register', companyResolution: { from: 'query', key: 'companyId' } },
  ],
};
