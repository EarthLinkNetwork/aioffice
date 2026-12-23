import { AsyncLocalStorage } from 'node:async_hooks';
import { gateRoute } from '../../owner-gate.mjs';
import { createSecretCache } from '../../mobile/src/secret-cache.mjs';
import { allowedHostHeaderName } from '../../mobile/src/host-fetch.mjs';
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
// 本体の判断の一覧は offset を受けず、新しい順に 100 件までしか返さない版がある。終わった判断は新しい 100 件で進む
// （課題ごとの判断は targetIssueId で別に読む）。開いた判断と課題ごとの判断は、欠けたまま進めない。
const PAST_DECISIONS = /[?&]status=(decided|cancelled|expired)(&|$)/;
// 見張りの中では「持ち主がやること」で判定する。読む時と書く時に、会社の持ち主の名前と替える（ほかの仕組みもその名前の行を読む）
const TODO = '持ち主がやること';
function client(ctx, secrets, companyId, base, ref, config, externalService) {
  const named = config.owner + 'がやること', namedJson = JSON.stringify(named).slice(1, -1);
  const root = endpoint(base);
  const usable = r => r?.type === 'secret_ref' && !!r.secretId;
  // 本体の入口に認証の proxy がある時の header（名前 → 秘密の参照）。外の窓口へは送らない
  const headerRefs = externalService ? [] : Object.entries(config.apiHeaders ?? {});
  if (!usable(ref) || headerRefs.some(([name, r]) => !allowedHostHeaderName(name) || !usable(r))) throw Error('invalid secret reference');
  const request = async (method, path, body) => {
    const url = new URL(root + path);
    if (!path.startsWith('/') || !url.href.startsWith(root + '/') || /(^|\/)\.{1,2}(\/|$)/.test(path)) throw Error('invalid path');
    if (method !== 'GET' && (externalService || config.mode !== 'active')) throw Error('read only');
    if (!externalService && path.startsWith('/companies/') && !path.startsWith('/companies/' + companyId + '/')) throw Error('wrong company');
    const secret = await secrets.get(ref, companyId);
    if (!secret) throw Error('missing secret');
    const extra = {};
    for (const [name, r] of headerRefs) {
      extra[name] = await secrets.get(r, companyId);
      if (!extra[name]) throw Error('missing secret');
    }
    const response = await ctx.http.fetch(url.href, {
      method, redirect: 'error', signal: AbortSignal.timeout(config.timeoutMs),
      headers: { ...extra, Authorization: 'Bearer ' + secret, Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'aioffice-watch' },
      ...(body ? { body: JSON.stringify(body).replaceAll(TODO, () => namedJson) } : {}),
    });
    if ([302, 401, 403].includes(response.status)) for (const used of [ref, ...headerRefs.map(h => h[1])]) secrets.forget(used, companyId);
    if (!response.ok) throw Object.assign(Error('HTTP ' + response.status), { status: response.status, desk: externalService === 'desk' });
    if (response.status === 204) return null;
    const data = method === 'GET' ? await response.json() : await response.json().catch(() => null);
    if (externalService) return data;
    const rows = Array.isArray(data) ? data : [data, ...Object.values(data ?? {}).filter(Array.isArray).flat()];
    if (rows.some(row => row?.companyId != null && row.companyId !== companyId)) throw Error('wrong company');
    if (method === 'GET' && /^\/issues\/[^/?]+$/.test(path) && data?.companyId !== companyId) throw Error('unverified issue');
    if (method === 'GET' && path.endsWith('/comments')) {
      for (const row of list(data, 'comments')) {
        if (typeof row.body === 'string') row.body = row.body.replaceAll(named, TODO);
      }
    }
    return data;
  };
  return async (method,path,body) => {
    const reviews = externalService === 'github' && path.includes('/reviews?');
    const decisions = !externalService && path.includes('/decisions?');
    if (!reviews && !decisions) return request(method,path,body);
    const rows = [], ids = new Set();
    const past = decisions && PAST_DECISIONS.test(path);
    for (let page = 1; ; page++) {
      const suffix = reviews ? '&page=' + page : '&offset=' + rows.length;
      const part = list(await request(method,path + (page === 1 ? '' : suffix)), reviews ? 'reviews' : 'decisions');
      for (const row of part) {
        if (past && row?.id && ids.has(row.id)) return rows;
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

async function execute(ctx, secrets, key, co, cfg, opt, slot, now, woke, noDeadline) {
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
  if (key === 'deadline' && woke) snapshot.stuck = { woke };
  const api = client(ctx, secrets, co, opt.apiUrl, opt.apiSecretRef, config);
  const reader = name => {
    if (key !== 'external-done' || !opt[name+'Url'] || !opt[name+'SecretRef']) return null;
    const get = client(ctx, secrets, co, opt[name+'Url'], opt[name+'SecretRef'], config, name);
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
      now, dry, config, limits, companies:[co], list, consume, noDeadline,
      api: async (...args) => { if (args[0] !== 'GET') await save(); return api(...args); },
      gh: reader('github'), desk: reader('desk'),
      log: line => { if (dry && details.length < config.maxRecords) details.push(String(line).slice(0,240)); },
      readJson: (name, fallback) => snapshot[name] ?? fallback,
      writeJson: (name,value) => { snapshot[name] = value; dirty = true; },
      record: entry => { snapshot.log = [...(snapshot.log ?? []),entry].slice(-config.maxRecords); dirty = true; },
    });
    const checks = dry ? [] : health[key](snapshot.heartbeat,now);
    // 最後まで進んだ回は、一部の失敗や片付かない課題があっても済んだ回にする。やり直しは次の予定の回（呼ばれるたびに全部を読み直さない）
    if (!dry) {
      snapshot.completedSlot = slot;
      dirty = true;
    }
    const wrong = [counts.failed ? 'failed=' + counts.failed : '', ...checks.filter(c => !c.ok).map(c => c.name)].filter(Boolean);
    if (wrong.length) throw Error('watch needs attention: ' + wrong.join(' '));
    return { key, dry, counts, ...(dry ? { details } : {}) };
  } finally { await save(); }
}

// ほかの仕組みが担当を起こした時刻（課題の id → { at: ミリ秒 }）。期限の見張りがその直後に重ねて起こさないために使う
function wokeOf(raw) {
  if (raw == null) return null;
  const rows = typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw) : null;
  if (!rows || rows.length > 2000 || rows.some(([k, v]) => !id.test(k) || !Number.isFinite(v?.at))) throw Error('invalid woke');
  return Object.fromEntries(rows.map(([k, v]) => [k, { at: v.at }]));
}

// 前の見張りから引き継ぐ記録・前の見張りへ戻す記録の形
const parts = ['state', 'heartbeat', 'rows', 'closed', 'log', 'stuck'];
function handover(body) {
  const { job, snapshot, day, used = {} } = body ?? {};
  if (!Object.hasOwn(schedules, job ?? '')) return null;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || !Object.keys(snapshot).every(k => parts.includes(k))) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '') || !used || typeof used !== 'object') return null;
  if (!Object.entries(used).every(([k, v]) => Object.hasOwn(daily, k) && Object.hasOwn(defaults[job], k) && Number.isSafeInteger(v) && v >= 0)) return null;
  return { job, snapshot, day, used };
}

// 全社の共通枠を更新する処理だけを一つの worker 内で直列に実行する。
// 本体は口の応答を 30 秒で打ち切り、応答した後の呼び出しの印を無効にする。長い回が途中で切れて記録を失わないよう、
// 回は起動時の文脈（呼び出しの印なし。会社の設定がある会社だけを本体が通す）で動かし、replyMs を過ぎたら 202 で返す。
export function register(ctx, clock = Date.now, { replyMs = defaults.common.replyMs } = {}) {
  const detached = AsyncLocalStorage.snapshot();
  const secrets = createSecretCache({ resolve: (ref, o) => ctx.secrets.resolve(ref, o), now: clock });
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
  // 会社ごとに期限候補のなかった課題の版と確認時刻だけを記憶する。再起動で破棄。
  const deadlineReads = new Map();
  const running = new Map(); // 会社 → 動いている回
  const late = new Map(); // 会社 → 202 で返した後に終わった回の結果。次の呼び出しで返す

  async function round(co, cfg, opt, woke) {
    const reports = [], failed = [];
    for (const key of Object.keys(schedules)) {
      if (!opt?.jobs?.includes(key)) continue;
      try {
        const due = await ctx.state.get(dueKey(key));
        if (!due) continue;
        const now = clock();
        if (now - due.slot >= defaults.common.maxAgeMs) throw Error('late schedule');
        if ((await ctx.state.get(stateKey(co,key)))?.completedSlot >= due.slot) continue;
        if (key === 'deadline' && !deadlineReads.has(co)) deadlineReads.set(co, new Map());
        reports.push(await execute(ctx,secrets,key,co,cfg,opt,due.slot,now,woke, key === 'deadline' ? deadlineReads.get(co) : undefined));
      } catch (e) {
        failed.push(key);
        ctx.logger.warn('Watch job failed', {key,companyId:co,reason:String(e?.message ?? e).slice(0,120)});
      }
    }
    return {status:failed.length ? 502 : 200, body:{reports,failed}};
  }

  async function tick(co, cfg, opt, body) {
    if (late.has(co)) {
      const done = late.get(co);
      late.delete(co);
      return done;
    }
    if (!running.has(co)) {
      let woke;
      try { woke = wokeOf(body?.woke); } catch { return {status:400, body:{error:'invalid_woke'}}; }
      const entry = { waiting: 0 };
      entry.work = detached(() => queue(() => round(co, cfg, opt, woke))).then(result => {
        running.delete(co);
        if (!entry.waiting) late.set(co, result);
        return result;
      });
      running.set(co, entry);
    }
    const entry = running.get(co);
    entry.waiting++;
    let timer;
    const timeout = new Promise(resolve => { timer = setTimeout(() => { entry.waiting--; resolve({status:202, body:{running:true,reports:[],failed:[]}}); }, replyMs); });
    try { return await Promise.race([entry.work, timeout]); } finally { clearTimeout(timer); }
  }

  const activeJobs = opt => (opt?.mode === 'active' ? (opt.jobs ?? []) : []);
  async function stateGet(co, opt) {
    const states = {}, quota = {};
    for (const key of Object.keys(schedules)) {
      const snapshot = await ctx.state.get(stateKey(co,key));
      if (snapshot) states[key] = snapshot;
      const q = await ctx.state.get({ scopeKind:'instance', stateKey:'quota:' + key });
      if (q) quota[key] = { day:q.day, used:q.used ?? {} };
    }
    return {status:200, body:{v:1, active:activeJobs(opt), states, quota}};
  }
  async function stateSet(co, opt, body) {
    const input = handover(body);
    if (!input) return {status:400, body:{error:'invalid_state'}};
    if (activeJobs(opt).includes(input.job)) return {status:409, body:{error:'active'}};
    const at = stateKey(co,input.job);
    if (await ctx.state.get(at) && body.replace !== true) return {status:409, body:{error:'exists'}};
    const key = { scopeKind:'instance', stateKey:'quota:' + input.job };
    const prev = await ctx.state.get(key);
    // 共有枠は全社で 1 つ。会社ごとに同じ数を渡しても足し合わせず、大きい方を残す
    const used = prev?.day === input.day ? { ...prev.used } : {};
    for (const [k,v] of Object.entries(input.used)) used[k] = Math.max(used[k] ?? 0,v);
    if (!prev || prev.day <= input.day) await ctx.state.set(key, { ...(prev?.day === input.day ? prev : {}), day:input.day, used });
    await ctx.state.set(at, input.snapshot);
    return {status:200, body:{ok:true}};
  }

  return async input => {
    const co = input.companyId;
    if (!co || !id.test(co)) return {status:400, body:{error:'invalid_company'}};
    let cfg;
    const gate = await gateRoute('aioffice.watch', input, async () => (cfg = await ctx.config.get(co)));
    if (gate.deny) return gate.deny;
    const opt = cfg.companies?.[co];
    if (opt && !cfg.ownerUserIds.includes(opt.ownerUserId)) return {status:403,body:{error:'invalid_owner'}};
    if (input.routeKey === 'tick') return tick(co, cfg, opt, input.body);
    // 共有枠と記録が動いている間は渡さない（途中の記録を引き継ぐと、処理済みの印を失う）
    if (running.size) return {status:409, body:{error:'busy'}};
    return queue(() => (input.routeKey === 'state-get' ? stateGet(co, opt) : stateSet(co, opt, input.body)));
  };
}
