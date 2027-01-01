import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPaperclip } from '../packages/aioffice/launcher/lib/paperclip.mjs';

function setup(file, status=200) {
  const writes=[];
  const pc=createPaperclip({base:'http://localhost',fetchFn:async(url,opts)=>{
    if(opts.method==='GET') return Response.json(file);
    writes.push(JSON.parse(opts.body));
    return Response.json({}, {status});
  }});
  return {pc,writes};
}
test('更新時に読み直した指示書の版を渡す', async()=>{
  const {pc,writes}=setup({content:'before',revision:{id:'revision-1'}});
  await pc.putInstructionsFile('agent','after','before');
  assert.deepEqual(writes,[{path:'AGENTS.md',content:'after',baseRevisionId:'revision-1'}]);
});
test('本文が変わった時と版が不明な時は送信しない', async()=>{
  for(const file of [{content:'changed',revision:{id:'new'}},{content:'before'},{content:'before',revision:{id:''}}]){
    const {pc,writes}=setup(file);
    await assert.rejects(pc.putInstructionsFile('agent','after','before'));
    assert.equal(writes.length,0);
  }
});
test('競合時は新しい版で再送しない',async()=>{
  const {pc,writes}=setup({content:'before',revision:{id:'revision-1'}},409);
  await assert.rejects(pc.putInstructionsFile('agent','after','before'),{status:409});
  assert.equal(writes.length,1);
});
