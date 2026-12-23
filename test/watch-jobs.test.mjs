import test from 'node:test';
import assert from 'node:assert/strict';
import { pluginManifestV1Schema } from '@paperclipai/shared';
import manifest from '../plugins/watch/src/manifest.mjs';
import { register } from '../plugins/watch/src/jobs.mjs';
import { isAiRoutine } from '../plugins/watch/src/ai-routine-lib.mjs';

function fake() {
  const data = new Map(), calls = [], jobs = new Map(), cfg = { ownerUserIds:['person'], companies: {} };
  for (const id of ['red','blue']) cfg.companies[id] = { owner: 'owner', ownerUserId: 'person', apiUrl: 'https://office.example.test/api', apiSecretRef: { type:'secret_ref',secretId:id }, jobs: ['external-done'], mode: 'active' };
  const ctx = {

    config: { get: async co => { assert.ok(co); return cfg; } },
    jobs: { register: (key,fn) => jobs.set(key,fn) },
    state: { get: async k => structuredClone(data.get(JSON.stringify(k))), set: async (k,v) => data.set(JSON.stringify(k),structuredClone(v)) },
    secrets: { resolve: async (ref, opts) => { assert.equal(ref.type,'secret_ref'); assert.equal(opts.companyId,ref.secretId); return 'example-' + ref.secretId; } },
    http: { fetch: async (url,init) => {
      const co = init.headers.Authorization.slice('Bearer example-'.length);
      const u = new URL(url);
      calls.push([co,init.method,u.pathname]);
      if (u.pathname.includes('/companies/')) assert.ok(u.pathname.includes('/companies/'+co+'/'));
      if (init.method !== 'GET') return Response.json({ id:'run' });
      const rows = Array.from({length: 4}, (_,n) => ({ id:co+n,companyId:co,status:'blocked',identifier:'T-'+n,assigneeAgentId:co+'agent', updatedAt:'2025-01-01T00:00:00Z' }));
      if (u.pathname.endsWith('/agents')) return Response.json([{ id:co+'agent',companyId:co,status:'idle' }]);
      if (u.pathname.endsWith('/issues') && u.searchParams.get('status')==='blocked') return Response.json(rows);
      if (u.pathname.endsWith('/decisions') && u.searchParams.get('status')==='decided') return Response.json(rows.map(r => ({ id:r.id+'card', status:'decided', originIssueId:r.id, chosenOptionId:'yes', decidedAt:'2025-01-01T00:00:00Z' })));
      return Response.json([]);
    } },
    logger: { info() {}, warn() {} }
  };
  return { data, calls, ctx, jobs, cfg };
}
const input = (companyId, userId='person') => ({companyId, actor:{userId},routeKey:'tick'});
const slot = scheduledAt => ({scheduledAt:new Date(scheduledAt).toISOString()});
test('job は会社を読まず、持ち主の呼び出しでだけ実行。共有枠・再起動・日替わり', async () => {
  const {ctx, jobs, calls, cfg} = fake();
  let now = Date.parse('2026-12-23T02:00:00Z');
  const tick = register(ctx,()=>now);
  assert.deepEqual([...jobs.keys()].sort(), manifest.jobs.map(j => j.jobKey).sort());
  assert.equal(jobs.size,3);
  cfg.limits = { 'external-done': { wake: 2, wakeDay: 3 } };
  const wakes = () => calls.filter(c => c[2].endsWith('/wakeup'));
  const due = jobs.get('external-done');
  await due(slot(now));
  assert.equal((await tick(input('red','other'))).status,403);
  assert.equal(calls.length,0);
  await Promise.all([tick(input('red')),tick(input('blue')),tick(input('red'))]);
  assert.equal(wakes().length,2);
  const again=register(ctx,()=>now);
  await again(input('red'));
  assert.equal(wakes().length,2);
  now+=1800000;
  await due(slot(now));
  await again(input('blue'));
  assert.equal(wakes().length,3);
  now+=86400000;
  await due(slot(now));
  await again(input('blue'));
  assert.equal(wakes().length,5);
  assert.ok(wakes().every(([co,,p]) => p.includes('/'+co+'agent/')));
});
test('比較は読み取りだけ。無効な設定、一覧の欠落と会社違いでは書かない', async () => {
  const { ctx, cfg, calls, data, jobs } = fake();
  const tick=register(ctx);
  await jobs.get('external-done')(slot(Date.now()));
  cfg.companies.red.mode = 'preview';
  const result=await tick(input('red'));
  assert.equal(result.status,200);
  assert.ok(result.body.reports[0].details.length);
  assert.ok(calls.every(c => c[1]==='GET'));
  assert.equal(data.size,1);
  cfg.companies.red.mode = 'active';
  const fetch=ctx.http.fetch;
  ctx.http.fetch=async (url,init)=>url.includes('/decisions?') ? Response.json(Array.from({length:100},(_,i)=>({id:'card'+i}))) : fetch(url,init);
  assert.equal((await tick(input('red'))).status,502);
  ctx.http.fetch = async () => Response.json([{ companyId:'blue', id:'other' }]);
  assert.equal((await tick(input('red'))).status,502);
  cfg.companies.red.apiUrl = 'http://invalid.example';
  assert.equal((await tick(input('red'))).status,502);
  assert.ok(calls.every(c => c[1]==='GET'));
});
test('未設定の会社は起動せず、独自の取り込み名とラベルで親を判定', async () => {
  const {ctx,calls,cfg} = fake();
  const tick=register(ctx); await tick(input('red'));
  assert.equal(calls.length,0);
  const parentOf = () => ({ originKind:'routine_execution',title:'郵便確認' });
  assert.equal(isAiRoutine({parentId:'p', labels:[{name:'対応あり'}]}, {parentOf,intakeTitles:['郵便'],externalLabel:'対応あり'}),false);
  cfg.companies = {};
  await tick(input('blue'));
  assert.equal(calls.length,0);
});

test('本体が manifest を受け付ける', () => { pluginManifestV1Schema.parse(manifest); });

test('一覧が上限でも担当の復旧を先に行う', async () => {
  const {ctx,jobs,data,calls}=fake();
  const tick=register(ctx);
  const key=JSON.stringify({scopeKind:'company',scopeId:'red',stateKey:'watch:external-done'});
  data.set(key,{state:{resumeOwed:{redagent:{companyId:'red',at:new Date().toISOString()}}}});
  const fetch=ctx.http.fetch;
  ctx.http.fetch=async (url,init)=>{
    if(url.endsWith('/agents')) return Response.json([{companyId:'red',id:'redagent',status:'paused'}]);
    if(url.includes('/decisions?')) return Response.json(Array.from({length:100},(_,i)=>({id:'card'+i})));
    return fetch(url,init);
  };
  await jobs.get('external-done')(slot(Date.now()));
  assert.equal((await tick(input('red'))).status,502);
  assert.deepEqual(calls.filter(c=>c[1]!=='GET'),[['red','POST','/api/agents/redagent/resume']]);
  assert.deepEqual(data.get(key).state.resumeOwed,{});
});

test('予定の更新が止まったら処理済みでも異常を返す', async () => {
  const {ctx,jobs}=fake();
  let now=Date.now();
  const tick=register(ctx,()=>now);
  await jobs.get('external-done')(slot(now));
  assert.equal((await tick(input('red'))).status,200);
  now+=3600001;
  assert.equal((await tick(input('red'))).status,502);
});
