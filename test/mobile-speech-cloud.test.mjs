import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
function setup(){
 const mod={},calls=[],values=new Map();
 const code=buildSync({entryPoints:[fileURLToPath(new URL('../apps/mobile/src/chat/cloud.ts',import.meta.url))],bundle:true,write:false,platform:'node',packages:'external'}).outputFiles[0].text;
 const storage={
  WHEN_UNLOCKED_THIS_DEVICE_ONLY:6,
  setItemAsync:async(k,v,opt)=>{assert.equal(opt.keychainAccessible,6);values.set(k,v)},
  getItemAsync:async k=>values.get(k),deleteItemAsync:async k=>values.delete(k)
 };
 const mock={'expo-secure-store':storage,'expo-crypto':{randomUUID:()=>crypto.randomUUID()},'expo/fetch':{fetch:async(url,init)=>{
  calls.push({url,init,body:init.body.slice()});return new Response(JSON.stringify({text:'日本語'}),{status:mock.status||200});
 }}};
 new Function('module','require',code)(mod,k=>mock[k]);
 let id='first';
 const scope=async()=>id;
 const api=mod.exports;
 return {calls,values,mock,api,scope,switch:()=>id='other',read:async()=>api.transcribe(scope,new Uint8Array([23,0,42,0]),new AbortController().signal,(await api.status(scope)).generation)};
}
test('本人の明示設定と最新の接続が一致する時だけ固定HTTPSへ日本語WAVを一度送信',async()=>{
 const x=setup();
 assert.equal(await x.read(),undefined);assert.equal(x.calls.length,0);
 await x.api.configure(x.scope,'first','example-only');
 assert.equal(await x.read(),'日本語');
 assert.equal(x.calls.length,1);
 const {url,init,body}=x.calls[0];
 assert.equal(url,'https://api.openai.com/v1/audio/transcriptions');
 assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit');
 assert.equal(init.headers.Authorization,'Bearer example-only');
 const form=await new Response(body,{headers:{'Content-Type':init.headers['Content-Type']}}).formData();
 assert.equal(form.has('language'),false,'gpt-transcribe は単数形を受け付けない');
 assert.deepEqual([...form.keys()].sort(),['file','languages[]','model']);
 assert.deepEqual(form.getAll('languages[]'),['ja']);
 assert.equal(form.get('model'),'gpt-transcribe');
 assert.equal(form.get('file').type,'audio/wav');
 const wav=Buffer.from(await form.get('file').arrayBuffer());
 assert.equal(wav.toString('ascii',0,4),'RIFF');assert.equal(wav.readUInt32LE(24),16000);
 assert.equal(wav.readUInt32LE(40),4);assert.deepEqual([...wav.subarray(44)],[23,0,42,0]);
 x.switch();assert.equal(await x.read(),undefined);assert.equal(x.calls.length,1);
 await assert.rejects(x.api.configure(x.scope,'first','example-only'));
});
test('認証失敗・転送・課金制限は再試行せず、削除後に送信しない',async()=>{
 const x=setup();
 await x.api.configure(x.scope,'first','example-only');
 for(const status of [401,307,429]){x.mock.status=status;await assert.rejects(x.read())}
 await x.api.configure(x.scope,'first',null);assert.equal(x.values.size,0);
 assert.equal(await x.read(),undefined);assert.equal(x.calls.length,3);
});

test('無効化の開始から保存が完了するまで新規送信を止める',async()=>{
 const x=setup();
 await x.api.configure(x.scope,'first','example-only');
 let finish;
 const removing=x.api.configure(()=>new Promise(r=>finish=r),'first',null);
 const reading=x.read();
 await new Promise(r=>setImmediate(r));
 finish('first');await removing;await reading;
 assert.equal(x.calls.length,0);
});
test('応答後にログインを再確認している間のキー削除も優先する',async()=>{
 const x=setup();
 await x.api.configure(x.scope,'first','example-only');
 const {generation}=await x.api.status(x.scope);
 let count=0,finish;
 const reading=x.api.transcribe(()=>++count===1?x.scope():new Promise(r=>finish=r),new Uint8Array(100),new AbortController().signal,generation);
 await new Promise(r=>setImmediate(r));
 await x.api.configure(x.scope,'first',null);
 finish('first');assert.equal(await reading,undefined);
});
