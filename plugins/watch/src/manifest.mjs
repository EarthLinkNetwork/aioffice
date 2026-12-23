import { OWNER_SCHEMA } from '../../owner-gate.mjs';
import { schedules } from './defaults.mjs';

const text = { type: 'string', minLength: 1 };
const names = { type: 'array', items: text };
const limits = { type: 'object', additionalProperties: { type: 'object', additionalProperties: { type: 'integer', minimum: 1 } } };
const url = { ...text, pattern: '^https://' };
const secretRef = { type:'object', properties:{ type:{const:'secret_ref'},secretId:text,version:{type:['integer','string']} },required:['type','secretId'] };
const route = (routeKey, method, path) => ({ routeKey, method, path, auth: 'board', capability: 'api.routes.register', companyResolution: { from: 'query', key: 'companyId' } });
const company = {
  type: 'object', additionalProperties: false,
  required: ['mode','jobs','owner','ownerUserId','apiUrl','apiSecretRef'],
  properties: {
    mode: { enum: ['preview','active'], type: 'string' },
    jobs: { type: 'array', uniqueItems: true, items: { type: 'string', enum: Object.keys(schedules) } },
    owner: text, ownerUserId: text, secretaryIds: names, secretaryName: text, skipAgentNames: names,
    apiUrl: url, apiSecretRef: secretRef, apiHeaders: { type: 'object', additionalProperties: secretRef }, uiBase: url, since: text, limits,
    githubUrl: url, githubSecretRef: secretRef, githubOwner: text, deskUrl: url, deskSecretRef: secretRef,
    supportName: text, recheckSlack: { type: 'boolean' },
    routine: { type: 'object', additionalProperties: false, properties: {
      intakeTitles: names, externalLabel: text, dailyTitle: text, depth: { type: 'integer', minimum: 0, maximum: 20 },
    } },
  },
};
export default {
  id: 'aioffice.watch', apiVersion: 1, version: '0.2.0',
  displayName: 'AI Office watch', author: 'AI Office', categories: ['automation'],
  description: 'Checks deadlines, missing proof of completion and external replies for configured companies.',
  capabilities: ['api.routes.register','jobs.schedule','plugin.state.read','plugin.state.write','http.outbound','secrets.read-ref'],
  apiRoutes: [route('tick', 'POST', '/tick'), route('state-get', 'GET', '/state'), route('state-set', 'POST', '/state')],
  entrypoints: { worker: './dist/worker.js' },
  instanceConfigSchema: { type: 'object', additionalProperties: false, properties: {
    ownerUserIds: OWNER_SCHEMA, companies: { type: 'object', additionalProperties: company }, limits,
  } },
  jobs: Object.entries(schedules).map(([jobKey,schedule]) => ({
    jobKey, displayName: 'Watch ' + jobKey, description: 'Run the configured ' + jobKey + ' checks.', schedule,
  })),
};
