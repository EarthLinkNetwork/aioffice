// ローカルの偽 API と試験ごとの状態を、job と共通の処理へ渡す。
import fs from 'node:fs';
import path from 'node:path';
import { defaults } from '../plugins/watch/src/defaults.mjs';
const key = process.argv[2];
const { run } = await import('../plugins/watch/src/' + key + '-watch.mjs');
const env = process.env;
const prefix = key.toUpperCase().replace('-', '_');
const companies = env[prefix + '_COMPANIES'].split(',');
const dir = path.dirname(env[prefix + '_STATE']);
const files = { state: env[prefix + '_STATE'], heartbeat: env.DEADLINE_HEARTBEAT || path.join(dir, key + '-watch.json'),
  stuck: env.STUCK_STATE, rows: path.join(dir, 'watch-send-proof.json'), closed: env.EXTERNAL_DONE_CLOSED };
const request = base => async (method, p, body) => {
  if (new URL(base).hostname !== '127.0.0.1') throw Error('fixture must use loopback');
  const r = await fetch(base + p, { method, redirect: 'error', body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + (base === env.DESK_API_BASE ? env.DESK_AGENT_TOKEN : base === env.GITHUB_API_URL ? env.GH_TOKEN_PR_REVIEW : env.PAPERCLIP_API_KEY) } });
  if (!r.ok) throw Object.assign(new Error(method + ' ' + p + ' ' + r.status), { status: r.status });
  return r.status === 204 ? null : r.json();
};
const inferList = process.argv.includes('--infer-list');
await run({ now: Date.now(), companies, limits: defaults[key], log: console.log, inferList,
  dry: inferList || process.argv.includes('--dry-run'),
  config: { ...defaults.common, since: Date.parse('2026-12-06T15:00:00Z'), uiBase: 'https://office.example.test',
    owners: Object.fromEntries((env.EXTERNAL_DONE_OWNERS || '').split(',').map(s => s.split(':'))),
    githubOwner: '持ち主', githubEnabled: true, deskEnabled: true,
    slackCompanies: (env.EXTERNAL_DONE_SLACK_COMPANIES || '').split(','),
    write: env.EXTERNAL_DONE_WRITE !== '0', reopen: env.SEND_PROOF_REOPEN !== '0' },
  api: request(env.PAPERCLIP_API_URL),
  gh: env.GH_TOKEN_PR_REVIEW && (p => request(env.GITHUB_API_URL)('GET', p)),
  desk: env.DESK_AGENT_TOKEN && (p => request(env.DESK_API_BASE)('GET', p)),
  list: (d,k) => Array.isArray(d) ? d : d?.[k] ?? d?.items ?? [],
  readJson: (key, fallback) => fs.existsSync(files[key]) ? JSON.parse(fs.readFileSync(files[key])) : fallback,
  writeJson: (key, value) => fs.writeFileSync(files[key], JSON.stringify(value)),
  record: value => fs.appendFileSync(path.join(dir, 'ai-log.jsonl'), JSON.stringify(value) + '\n'),
});
