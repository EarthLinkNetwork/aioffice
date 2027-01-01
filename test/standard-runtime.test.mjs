import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('配布本体は公式の認証依存と揃え、起動前にサーバーを書き換えない',()=>{
 const read = name => readFileSync(new URL('../packages/aioffice/'+name,import.meta.url),'utf8');
 const lock = JSON.parse(read('runtime/package-lock.json')).packages;
 const server = lock['node_modules/@paperclipai/server'];
 assert.equal(server.version,lock['node_modules/paperclipai'].version);
 assert.equal(lock['node_modules/better-auth'].version,server.dependencies['better-auth']);
 assert.doesNotMatch(read('Dockerfile'),/runtime\/fixes\/apply\.mjs/);
});

test('Dockerの稼働判定は起動中の200応答を成功扱いしない',async()=>{
 const {runInNewContext}=await import('node:vm');
 const docker=readFileSync(new URL('../packages/aioffice/Dockerfile',import.meta.url),'utf8');
 const script=docker.match(/^HEALTHCHECK .* CMD node -e "(.+)"$/m)[1];
 for(const [stage,expected] of [['starting',1],['ready',0],['preclaim',0],[undefined,1]]){
   const status=await new Promise(resolve=>{
     runInNewContext(script,{fetch:async()=>({ok:true,json:async()=>({stage})}),process:{exit:resolve}});
   });
   assert.equal(status,expected);
 }
});
