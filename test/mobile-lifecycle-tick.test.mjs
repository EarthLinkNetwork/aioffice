import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {tickPart} from '../plugins/mobile/src/worker.mjs';

test('遅い同期で別の会社や回答の取込を止めず、時間切れを完了扱いせず、重複起動しない',async()=>{
  let starts=0;
  const slow=async()=>{starts++; await wait(80); return {done:true};};
  const fast=async()=>({done:true});
  assert.deepEqual(await tickPart('a|sync','relay',slow,5),{pending:true});
  assert.deepEqual(await tickPart('a|sync','relay',slow,5),{pending:true});
  assert.equal(starts,1);
  for(const [lock,lane] of [['a|poll','relay'],['b|sync','relay'],['a|sync','tasks']])
    assert.deepEqual(await tickPart(lock,lane,fast,5),{done:true});
  await wait(90);
  assert.deepEqual(await tickPart('a|sync','relay',fast,5),{done:true});
  await assert.rejects(tickPart('a|sync','relay',async()=>{throw Error('failed')},10));
  assert.deepEqual(await tickPart('a|sync','relay',fast,5),{done:true});
});

test('遅い操作取得は会社の呼び出し中に完結し、次の刻みでは重複させず、失敗後も再開する',async()=>{
 const {pollTasks}=await import('../plugins/mobile/src/worker.mjs');
 let finish,called=0,failed=0,finished=false;
 const slow=()=>{called++;return new Promise(r=>{finish=r})};
 const first=pollTasks('c',slow,()=>failed++).then(r=>{finished=true;return r});
 await wait(12);
 assert.deepEqual(await pollTasks('c',slow,()=>failed++),{pending:true});
 assert.equal(finished,false);
 assert.equal(called,1);
 finish({polled:true});
 assert.deepEqual(await first,{polled:true});
 assert.deepEqual(await pollTasks('c',async()=>{throw Error('offline')},()=>failed++),{ok:false});
 assert.equal(failed,1);
 assert.deepEqual(await pollTasks('c',async()=>({polled:true}),()=>failed++),{polled:true});
});

test('止まった取得は通常巡回を解放し、実際の終了までは二重起動しない',async()=>{
 const {pollTasks}=await import('../plugins/mobile/src/worker.mjs');
 let finish, called=0, signal;
 const slow=s=>{signal=s;called++;return new Promise(r=>{finish=r})};
 const first=pollTasks('held',slow,()=>{},5);
 await wait(20);
 const observed=await Promise.race([first,wait(20).then(()=>null)]);
 assert.deepEqual(observed,{pending:true});
 assert.equal(signal.aborted,true);
 assert.deepEqual(await pollTasks('held',slow,()=>{},5),{pending:true});
 assert.equal(called,1);
 finish({polled:true});await wait(1);
 assert.deepEqual(await pollTasks('held',async()=>({polled:true}),()=>{}),{polled:true});
});

test('ヘッダー受領後に通知の本文が止まっても取得を打ち切る',async()=>{
 const {createNotifyClient}=await import('../plugins/mobile/src/notify-client.mjs');
 let signal;
 const client=createNotifyClient({baseUrl:'https://example.invalid',getKey:async()=>'fixture',timeoutMs:10,
   fetch:async(_,options)=>{signal=options.signal;return {ok:true,status:200,text:()=>new Promise(()=>{})}}});
 await assert.rejects(Promise.race([client.pendingScreenActions(),wait(150)]));
 assert.equal(signal.aborted,true);
});
