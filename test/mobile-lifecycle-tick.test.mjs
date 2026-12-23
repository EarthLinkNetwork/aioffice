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
