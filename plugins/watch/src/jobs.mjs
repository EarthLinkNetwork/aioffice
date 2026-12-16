import { gateRoute } from '../../owner-gate.mjs';
import { run as deadline } from './deadline-watch.mjs';
import { run as proof } from './send-proof-watch.mjs';
import { run as external } from './external-done-watch.mjs';
import { defaults, schedules } from './defaults.mjs';
import { deadlineWatchChecks, sendProofWatchChecks, externalDoneWatchChecks } from './heartbeat-lib.mjs';

const jobs = { deadline, 'send-proof': proof, 'external-done': external };
const health = { deadline: deadlineWatchChecks, 'send-proof': sendProofWatchChecks, 'external-done': externalDoneWatchChecks };
const dayOf = ms => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
const id = /^[A-Za-z0-9_-]{1,128}$/;
const stateKey = (co, key) => ({ scopeKind: 'company', scopeId: co, stateKey: 'watch:' + key });

function endpoint(raw) {
  const u = new URL(raw);
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) throw Error('invalid watch endpoint');
  return u.href.replace(/\/$/, '');
}
function list(data, key) {
  const values = Array.isArray(data) ? data : data?.[key] ?? data?.items;
  if (!Array.isArray(values)) throw Error('invalid watch list');
  return values;
}
function client(ctx, companyId, base, ref, config, externalService) {
  const root = endpoint(base);
  if (ref?.type !== 'secret_ref' || !ref.secretId) throw Error('invalid secret reference');
  const request = async (method, path, body) => {
    const url = new URL(root + path);
    if (!path.startsWith('/') || !url.href.startsWith(root + '/') || /(^|\/)\.{1,2}(\/|$)/.test(path)) throw Error('invalid path');
    if (method !== 'GET' && (externalService || config.mode !== 'active')) throw Error('read only');
    if (!externalService && path.startsWith('/companies/') && !path.startsWith('/companies/' + companyId + '/')) throw Error('wrong company');
    const secret = await ctx.secrets.resolve(ref, { companyId });
    if (!secret) throw Error('missing secret');
    const response = await ctx.http.fetch(url.href, {
      method, redirect: 'error', signal: AbortSignal.timeout(config.timeoutMs),
      headers: { Authorization: 'Bearer ' + secret, Accept: 'application/json', 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw Object.assign(Error('HTTP ' + response.status), { status: response.status, desk: externalService === 'desk' });
    if (response.status === 204) return null;
    const data = await response.json();
    if (externalService) return data;
    const rows = Array.isArray(data) ? data : [data, ...Object.values(data ?? {}).filter(Array.isArray).flat()];
    if (rows.some(row => row?.companyId != null && row.companyId !== companyId)) throw Error('wrong company');
    if (method === 'GET' && /^\/issues\/[^/?]+$/.test(path) && data?.companyId !== companyId) throw Error('unverified issue');
    if (method === 'GET' && path.endsWith('/comments') && config.owner !== '持ち主') {
      for (const row of list(data, 'comments')) {
        if (typeof row.body === 'string') row.body = row.body.replaceAll(config.owner + 'がやること', '持ち主がやること');
      }
    }
    return data;
  };
  return async (method,path,body) => {
    const reviews = externalService === 'github' && path.includes('/reviews?');
    const decisions = !externalService && path.includes('/decisions?');
    if (!reviews && !decisions) return request(method,path,body);
    const rows = [], ids = new Set();
    for (let page = 1; ; page++) {
      const suffix = reviews ? '&page=' + page : '&offset=' + rows.length;
      const part = list(await request(method,path + (page === 1 ? '' : suffix)), reviews ? 'reviews' : 'decisions');
      for (const row of part) {
        if (!row?.id || ids.has(row.id)) throw Error('incomplete list');
        ids.add(row.id);
        rows.push(row);
      }
      if (part.length < defaults.common.decisionLimit) return rows;
    }
  };
}

function settings(key, overrides = {}) {
  const out = { ...defaults[key] };
  for (const [k,v] of Object.entries(overrides)) {
    if (!Object.hasOwn(out,k) || !Number.isSafeInteger(v) || v < 1) throw Error('invalid watch limit');
    out[k] = v;
  }
  return out;
}

// インスタンス内で 1 回の実行枠を各社が共有。日次枠は API 呼び出し前に保存する。
const daily = { wake:'wakeDay', recheck:'recheckDay', maxReopenPerRun:'maxReopenPerDay' };
const dueKey = key => ({ scopeKind: 'instance', stateKey: 'due:' + key });

async function execute(ctx, key, co, cfg, opt, slot, now) {
  const caps = settings(key);
  const ceiling = settings(key,cfg.limits?.[key]);
  for (const k of Object.keys(caps)) caps[k] = Math.min(caps[k],ceiling[k]);
  const today = dayOf(now);
  const quotaKey = { scopeKind:'instance', stateKey:'quota:' + key };
  const prev = await ctx.state.get(quotaKey);
  const used = prev?.day === today ? prev.used : {};
  const spent = prev?.slot === slot ? prev.spent : {};
  const remaining = { ...caps };
  for (const name of Object.keys(caps)) remaining[name] = Math.max(0,caps[name] - (spent[name] ?? 0));
  const details = [];
  if (!id.test(co) || !opt.owner?.trim() || !opt.ownerUserId || !opt.apiSecretRef || !['active','preview'].includes(opt.mode)) throw Error('missing watch settings');
  const dry = opt.mode === 'preview';
  const config = { ...defaults.common, ...opt, uiBase: endpoint(opt.uiBase || opt.apiUrl.replace(/\/api\/?$/, '')),
    owners: { [co]: opt.owner }, githubOwner: opt.githubOwner ?? '', githubEnabled: !!opt.githubUrl,
    deskEnabled: !!opt.deskUrl, write: !dry, reopen: !dry, slackCompanies: opt.recheckSlack ? [co] : [], since: Date.parse(opt.since) };
  if (key === 'send-proof' && !Number.isFinite(config.since)) throw Error('missing start date');
  if (config.routine?.depth != null && (!Number.isInteger(config.routine.depth) || config.routine.depth < 0 || config.routine.depth > 20)) throw Error('invalid depth');
  for (const k of ['pageSize','maxRecords','timeoutMs']) if (!Number.isSafeInteger(config[k]) || config[k] < 1) throw Error('invalid setting');
  const limits = settings(key, opt.limits?.[key]);
  for (const name of Object.keys(limits)) {
    if (Object.hasOwn(daily,name) || ['close','notify','reject','deskRead','prRead','linkRead','maxInferPerRun'].includes(name)) limits[name] = Math.min(limits[name],remaining[name]);
    if (daily[name]) limits[name] = Math.min(limits[name], Math.max(0,caps[daily[name]] - (used[name] ?? 0)));
  }
  const scope = stateKey(co,key);
  const snapshot = await ctx.state.get(scope) ?? {};
  const api = client(ctx, co, opt.apiUrl, opt.apiSecretRef, config);
  const reader = name => {
    if (key !== 'external-done' || !opt[name+'Url'] || !opt[name+'SecretRef']) return null;
    const get = client(ctx, co, opt[name+'Url'], opt[name+'SecretRef'], config, name);
    return path => get('GET', path);
  };
  let dirty = false, quotaDirty = false;
  const save = async () => {
    if (dry) return;
    if (quotaDirty) {
      await ctx.state.set(quotaKey,{ day:today, used, slot, spent });
      quotaDirty = false;
    }
    if (dirty) {
      await ctx.state.set(scope,snapshot);
      dirty = false;
    }
  };
  const consume = name => {
    if (dry) return;
    if (!(remaining[name] > 0)) throw Error('shared limit reached');
    remaining[name]--;
    spent[name] = (spent[name] ?? 0) + 1;
    quotaDirty = true;
    if (daily[name]) {
      if ((used[name] ?? 0) >= caps[daily[name]]) throw Error('daily limit reached');
      used[name] = (used[name] ?? 0) + 1;
      quotaDirty = true;
    }
  };
  try {
    const counts = await jobs[key]({
      now, dry, config, limits, companies:[co], list, consume,
      api: async (...args) => { if (args[0] !== 'GET') await save(); return api(...args); },
      gh: reader('github'), desk: reader('desk'),
      log: line => { if (dry && details.length < config.maxRecords) details.push(String(line).slice(0,240)); },
      readJson: (name, fallback) => snapshot[name] ?? fallback,
      writeJson: (name,value) => { snapshot[name] = value; dirty = true; },
      record: entry => { snapshot.log = [...(snapshot.log ?? []),entry].slice(-config.maxRecords); dirty = true; },
    });
    const checks = dry ? [] : health[key](snapshot.heartbeat,now);
    if (counts.failed || checks.some(c => !c.ok)) throw Error('watch needs attention');
    if (!dry) {
      snapshot.completedSlot = slot;
      dirty = true;
    }
    return { key, dry, counts, ...(dry ? { details } : {}) };
  } finally { await save(); }
}

// 全社の共通枠を更新する処理だけを一つの worker 内で直列に実行する。
export function register(ctx, clock = Date.now) {
  let tail = Promise.resolve();
  function queue(fn) {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  }
  for (const key of Object.keys(schedules)) {
    ctx.jobs.register(key, ({scheduledAt}) => queue(async () => {
      const slot = Date.parse(scheduledAt);
      if (!Number.isFinite(slot)) throw Error('invalid schedule');
      const prev = await ctx.state.get(dueKey(key));
      if (!prev || prev.slot < slot) await ctx.state.set(dueKey(key), { slot });
    }));
  }
  return input => queue(async () => {
    const co = input.companyId;
    if (!co || !id.test(co)) return {status:400, body:{error:'invalid_company'}};
    let cfg;
    const gate = await gateRoute('aioffice.watch', input, async () => (cfg = await ctx.config.get(co)));
    if (gate.deny) return gate.deny;
    const opt = cfg.companies?.[co];
    const reports = [], failed = [];
    if (opt && !cfg.ownerUserIds.includes(opt.ownerUserId)) return {status:403,body:{error:'invalid_owner'}};
    for (const key of Object.keys(schedules)) {
      if (!opt?.jobs?.includes(key)) continue;
      try {
        const due = await ctx.state.get(dueKey(key));
        if (!due) continue;
        const now = clock();
        if (now - due.slot >= defaults.common.maxAgeMs) throw Error('late schedule');
        if ((await ctx.state.get(stateKey(co,key)))?.completedSlot >= due.slot) continue;
        reports.push(await execute(ctx,key,co,cfg,opt,due.slot,now));
      } catch {
        failed.push(key);
        ctx.logger.warn('Watch job failed', {key,companyId:co});
      }
    }
    return {status:failed.length ? 502 : 200, body:{reports,failed}};
  });
}
