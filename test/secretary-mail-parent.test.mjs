import test from 'node:test';
import assert from 'node:assert/strict';
import { pluginManifestV1Schema } from '@paperclipai/shared';
import { handleRoute } from '../plugins/secretary/src/worker.mjs';
import manifest from '../plugins/secretary/src/manifest.mjs';
import { gateRoute } from '../plugins/owner-gate.mjs';

const keys = { number:'REF-113', threadId:'th-1', sender:'mail@example.test' };
const source = { id:'intake', companyId:'A', assigneeAgentId:'agent', status:'in_progress', checkoutRunId:'run' };
const input = { companyId:'A', routeKey:'mail-parent', params:{ issueId:'intake' }, actor:{actorType:'agent',agentId:'agent',runId:'run'}, body:keys };
const config = { agentIds:['agent'], keys:Object.keys(keys) };
const parent = (fields=keys,extra={}) => ({ id:'parent', companyId:'A', status:'blocked', parentId:null, createdByAgentId:'agent', title:'private', description:'mail-case: '+JSON.stringify(fields)+'\nprivate', ...extra });
function host(rows=[],opt=config) {
  return {
    cfgOf:async c=>{ assert.equal(c,'A'); return {mailLookup:opt}; },
    issues:{
      get: async (id,c)=>{ assert.equal(c,'A'); return id===source.id ? source : rows.find(r=>r.id===id); },
      list: async ({companyId,status})=>{ assert.equal(companyId,'A'); return rows.filter(r=>r.status===status); }
    }
  };
}
const ask=(rows,body=keys,opt)=>handleRoute(host(rows,opt),{...input,body}).then(r=>r.body);
test('取込課題の checkout が必須の agent 専用の口',async()=>{
  pluginManifestV1Schema.parse(manifest);
  const r=manifest.apiRoutes.find(x=>x.routeKey===input.routeKey);
  assert.equal(r.auth,'agent');
  assert.equal(r.checkoutPolicy,'always-for-agent');
  assert.deepEqual(r.companyResolution,{from:'issue',param:'issueId'});
  assert.ok(!(await gateRoute(manifest.id,input,()=>({}))).deny);
});
test('一通目だけ新規。後続は同じ親 ID だけを返す。番号とスレッドは完全一致',async()=>{
  assert.deepEqual(await ask([]),{result:'none'});
  for(const body of [{number:keys.number},{threadId:keys.threadId},{...keys,sender:' MAIL@EXAMPLE.TEST '}]){
    assert.deepEqual(await ask([parent()],body),{result:'match',parentId:'parent'});
  }
  assert.deepEqual(await ask([parent()],{number:'REF-11'}),{result:'none'});
  assert.deepEqual(await ask([parent()],{threadId:'TH-1'}),{result:'none'});
  assert.deepEqual(await ask([parent(keys,{status:'done'}),parent(keys,{parentId:'other',status:'todo'})]),{result:'none'});
});
test('相手だけ、複数候補、識別子の矛盾、壊れた記録は保留',async()=>{
  for(const body of [{sender:keys.sender},{number:'REF-12',sender:keys.sender},{...keys,number:'REF-114'},{...keys,threadId:'th-2'},{...keys,sender:'different@example.test'},{}])
    assert.equal((await ask([parent()],body)).result,'hold');
  for(const rows of [[parent(),parent(keys,{id:'second',status:'todo'})],[parent(keys,{description:'mail-case: {'})],[parent(keys,{createdByAgentId:'other'})]])
    assert.equal((await ask(rows)).result,'hold');
  assert.equal((await ask([parent()],{threadId:keys.threadId},{...config,keys:['number']})).result,'hold');
});
test('会社違い、確認不能、未設定、なりすまし、担当や実行の相違では親を返さない',async()=>{
  for(const changes of [{actor:{...input.actor,agentId:'other'}},{actor:{...input.actor,actorType:'board'}},{actor:{...input.actor,runId:'old'}},{body:{...keys,companyId:'B'}}]){
    const r=await handleRoute(host([parent()]),{...input,...changes});
    assert.equal(r.body.result,'hold');
  }
  assert.equal((await handleRoute(host([],null),input)).status,403);
  assert.equal((await ask([parent(keys,{companyId:'B'})])).result,'hold');
  for(const list of [async()=>null, async()=>{throw Error('private')},async({limit})=>Array(limit).fill(parent())]){
    const deps=host();deps.issues.list=list;
    const r=await handleRoute(deps,input);
    assert.deepEqual(r.body,{result:'hold'});
  }
});

test('期限を先頭に置いても照合する。複数の記録は保留し、引用文中の行は使わない',async()=>{
  const line = 'mail-case: '+JSON.stringify(keys);
  const lookup=description=>ask([parent(keys,{description})]);
  assert.equal((await lookup('期限: 2027-01-01 15:00\n'+line)).result,'match');
  assert.equal((await lookup(line+'\n'+line)).result,'hold');
  assert.equal((await lookup('引用\n'+line)).result,'none');
});

test('有効にした番号が同じでも、双方にある別の識別子が異なれば保留',async()=>{
  const opt={...config,keys:['number']};
  assert.equal((await ask([parent()],{...keys,threadId:'other'},opt)).result,'hold');
  assert.equal((await ask([parent()],{...keys,sender:'other@example.test'},opt)).result,'hold');
});

test('照合の途中で未取得の状態から取得済みの状態に移った親を見落として新規にしない',async()=>{
  for (const rows of [[],[parent(keys,{id:'another'})]]) {
    const moving=parent(keys,{status:'todo'});
    const deps=host([...rows,moving]);
    const list=deps.issues.list;
    deps.issues.list=async q=>{
      const out=await list(q);
      if(q.status==='backlog') moving.status='backlog';
      return out;
    };
    assert.deepEqual((await handleRoute(deps,input)).body,{result:'hold'});
  }
});
