import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';

const code=buildSync({
 entryPoints:[fileURLToPath(new URL('../apps/mobile/src/chat/Voice.tsx',import.meta.url))],
 bundle:true,write:false,platform:'node',packages:'external',external:['../ui','../theme'],jsx:'automatic'
}).outputFiles[0].text;

function mount(defer=false,delayStart=false,tail=false,cloud,stream){
 const jobs=[],hooks=[],texts=[],messages=[],timers=new Map();
 let leave;
 let begin,complete,cursor,input,background,cleanup,busy,now=0,granted=true,recording=false,bytes;
 const stats={init:0,releases:0};
 const next=init=>{const i=cursor++;hooks[i]??=init;return i};
 const react={
  createContext:()=>({}),useContext:()=>cloud,useLayoutEffect:f=>{leave??=f()},
  useState(v){const i=next(v);return [hooks[i],x=>{hooks[i]=typeof x==='function'?x(hooks[i]):x}]},
  useRef:v=>hooks[next({current:v})],
  useEffect:f=>{cleanup??=f()}
 };
 class Input{
  constructor(){input=this}
  initialize(config){this.config=config}
  onData(f){this.data=f}
  onError(f){this.error=f}
  start(){
   if(delayStart)return new Promise(resolve=>{begin=()=>{recording=true;resolve()}});
   recording=true;
  }
  async stop(){
   await Promise.resolve();
   if(tail)this.data({data:new Uint8Array(new Int16Array(640).fill(1234).buffer)});
   recording=false;
  }
  isRecording(){return recording}
  release(){this.stop()}
 }
 const permission=async()=>({granted});
 const jsx=(type,props)=>({type,...props});
 const mocks={
  react,'react/jsx-runtime':{jsx,jsxs:jsx},'../theme':{useColors:()=>({})},'../ui':{T:'T'},
  buffer:{Buffer:{concat(parts){const b=Buffer.concat(parts);b.subarray=(a,z)=>new Uint8Array(b.buffer,b.byteOffset,b.length).subarray(a,z);return b}}},'react-native':{NativeModules:{OfficeStream:stream},AppState:{currentState:'active',addEventListener:(_,f)=>{background=f;return {remove(){}}}},View:'View',Pressable:'Pressable'},
  'expo-audio':{getRecordingPermissionsAsync:permission,requestRecordingPermissionsAsync:permission},
  'whisper.rn/realtime-transcription/adapters/AudioPcmStreamAdapter':{AudioPcmStreamAdapter:Input},
  'whisper.rn/index':{initWhisper:async options=>{
   assert.equal(options.isBundleAsset,true);
   stats.init++;if(defer==="model")await new Promise(r=>begin=r);
   return {release(){stats.releases++},transcribeData(data,opts){
    assert.equal(opts.language,'ja');bytes=data.slice(0);
    if(defer==='live'){
     const slot={opts,bytes};
     jobs.push(slot);
     return {promise:new Promise(resolve=>slot.resolve=result=>resolve({result})),stop:async()=>{slot.stopped=true}};
    }
    return {promise:defer?new Promise(resolve=>{complete=()=>resolve({result:'古い下書き'})}):Promise.resolve({result:'下書き'}),stop:async()=>{}}
   }}
  }}
 };
 const mod={};
 const schedule=(f,ms)=>{timers.set(f,ms);return f};
 const clear=f=>timers.delete(f);
 new Function('module','require','Date','setTimeout','clearTimeout','setInterval','clearInterval',code)(
  mod,k=>{assert.ok(mocks[k],k);return mocks[k]},{now:()=>now},schedule,clear,schedule,clear);
 function render(){
  cursor=0;
  const root=mod.exports.Voice({busy:v=>busy=v,onText:v=>texts.push(v),report:v=>messages.push(v),disabled:false});
  const walk=n=>Array.isArray(n)?n.flatMap(walk):n?.type?[n,...walk(n.children)]:[n];
  return walk(root);
 }
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 return {
  leave:()=>leave(),begin:()=>begin(),complete:()=>complete(),
  async press(re){const b=render().find(n=>n?.onPress&&re.test(n.accessibilityLabel));assert.ok(b,String(re));b.onPress();await flush()},
  status:()=>render().filter(n=>typeof n==='string').join(''),
  heights:()=>render().filter(n=>n?.testID==='pcm-bar').map(n=>n.style.height),
  samples(s){input.data({data:new Uint8Array(s.buffer)})},
  feed(v){input.data({data:new Uint8Array(new Int16Array(4800).fill(v).buffer)})},
  tick(ms){now+=ms;for(const [f,d] of [...timers])if(d<=ms)f()},
  deny(){granted=false},async hide(){background('background');await flush()},
  jobs,stats,texts,messages,get recording(){return recording},get busy(){return busy},get bytes(){return bytes},get config(){return input.config},flush
 };
}
test('PCM 到着前・無音・声・途絶・復帰を区別し、停止で下書きだけを返す',async()=>{
 const v=mount();
 await v.press(/マイク/);
 assert.match(v.status(),/入力待ち/);
 v.feed(0);assert.match(v.status(),/無音/);assert.deepEqual([...new Set(v.heights())],[1]);
 v.feed(500);const quiet=Math.max(...v.heights());
 v.feed(6000);assert.ok(Math.max(...v.heights())>quiet);assert.match(v.status(),/録音中/);
 v.tick(1200);assert.match(v.status(),/途絶/);assert.ok(v.heights().every(h=>h===1));
 v.feed(1000);assert.match(v.status(),/録音中/);
 await v.press(/停止/);
 assert.deepEqual(v.texts,['下書き']);assert.equal(v.busy,false);
 assert.ok(v.config.bufferSize<=1600);
 assert.equal(captured(v.bytes).at(-1),1000);
});
test('拒否・取消・背景・無音・時間切れ後に再開できる',async()=>{
 const v=mount();
 for(let i=0;i<7;i++){
  await v.press(/マイク/);v.feed(900);await v.press(/取り消す/);assert.equal(v.busy,false);
 }
 await v.press(/マイク/);v.feed(900);await v.hide();
 await v.press(/マイク/);v.feed(0);await v.press(/停止/);assert.equal(v.bytes,undefined);
 await v.press(/マイク/);v.tick(1200);assert.match(v.status(),/途絶/);v.tick(30000);await v.flush();
 assert.equal(v.busy,false);assert.deepEqual(v.texts,[]);
 v.deny();await v.press(/マイク/);assert.match(v.messages.at(-1),/許可/);assert.equal(v.busy,false);
});

test('無音中の単発ノイズを変換せず、短い発話の両端を維持する',async()=>{
 const {prepare,level}=await import('../apps/mobile/src/chat/pcm.ts');
 const samples=new Int16Array(16000);
 samples[8000]=32000;
 const raw=new Uint8Array(samples.buffer);
 assert.equal(prepare([raw]),undefined);
 samples.fill(500,0,1600);samples.fill(-800,-1600);
 assert.deepEqual(captured(prepare([raw.subarray(0,1280),raw.subarray(1280)]).buffer),samples);
 assert.equal(level(raw.subarray(4000,5000)).volume,0);
});
test('変換を取り消した後の結果を捨て、解放後だけ再開する',async()=>{
 const v=mount(true);
 await v.press(/マイク/);v.feed(900);await v.press(/停止/);
 assert.match(v.status(),/変換中/);await v.press(/取り消す/);
 assert.match(v.status(),/取り消し中/);assert.equal(v.busy,true);
 v.complete();await v.flush();assert.deepEqual(v.texts,[]);assert.equal(v.busy,false);
 await v.press(/マイク/);assert.match(v.status(),/入力待ち/);await v.hide();
});
test('開始完了まで停止を見せず、先着データの状態を保つ',async()=>{
 const v=mount(false,true);
 await v.press(/マイク/);assert.match(v.status(),/準備中/);assert.doesNotMatch(v.status(),/停止/);
 v.feed(800);assert.match(v.status(),/準備中/);
 v.begin();await v.flush();assert.match(v.status(),/録音中/);await v.hide();
});
test('停止処理の途中で届く最終フレームを含める',async()=>{
 const v=mount(false,false,true);
 await v.press(/マイク/);v.feed(900);await v.press(/停止/);
 assert.equal(captured(v.bytes).at(-1),1234);
});

for(const os of ['ios','android'])test(os+' 長い下書きと添付を維持し、別スレッドに音声を流さない',async()=>{
 const source=buildSync({
  entryPoints:[fileURLToPath(new URL('../apps/mobile/src/chat/Conversation.tsx',import.meta.url))],
  bundle:true,platform:'node',packages:'external',external:['../ui','../theme','./Voice'],jsx:'automatic',write:false
 }).outputFiles[0].text;
 const hooks=[];
 let cursor,changes=[],sent=0;
 const react={
  createContext:()=>({}),useContext:()=>cloud,useLayoutEffect:()=>{},
  useState(v){const i=cursor++;hooks[i]??=v;return [hooks[i],x=>{hooks[i]=typeof x==='function'?x(hooks[i]):x}]},
  useRef(v){const i=cursor++;return hooks[i]??={current:v}},
  useEffect:f=>{f()}
 };
 const jsx=(type,props)=>({type,...props});
 const mocks={
  react,'react/jsx-runtime':{jsx,jsxs:jsx},'../theme':{useColors:()=>({})},'../ui':{T:'T',Opt:'Opt'},
  './Voice':{Voice:'Voice'},'react-native':{Platform:{OS:os},useWindowDimensions:()=>({width:320,height:640}),Pressable:'Pressable',TextInput:'TextInput',View:'View'},
  'expo-document-picker':{getDocumentAsync:async()=>({assets:[{name:'資料.txt',uri:'demo'}]})},
  'expo-crypto':{randomUUID:()=>'demo'}
 };
 const mod={};
 new Function('module','require',source)(mod,k=>mocks[k]??{});
 const client={},value='長い文章'.repeat(250);
 const render=(threadId,draft=value)=>{
  cursor=0;
  const root=mod.exports.Composer({bindingId:'demo',client,t:{threadId,ready:true},value:draft,change:x=>changes.push(x),send:()=>sent++});
  const walk=n=>Array.isArray(n)?n.flatMap(walk):n&&typeof n==='object'?[n,...walk(n.children)]:[];
  return walk(root);
 };
 const first=render('one');
 const editor=first.find(n=>n.type==='TextInput');
 editor.onFocus();
 const pasted=render('one',Array(9).fill('長文です').join('\n')).find(n=>n.type==='TextInput');
 assert.equal(pasted.style.height,120);
 editor.onContentSizeChange({nativeEvent:{contentSize:{height:380}}});
 const activeInput=()=>render('one').find(n=>n.type==='TextInput');
 assert.equal(activeInput().style.height,120);
 assert.equal(activeInput().submitBehavior,'newline');
 render('one').find(n=>n.accessibilityState?.expanded===false).onPress();
 assert.ok(activeInput().style.height>120);
 assert.equal(activeInput().value,value);
 render('one').find(n=>n.accessibilityState?.expanded===true).onPress();
 assert.equal(activeInput().style.height,120);
 activeInput().onBlur();
 assert.equal(sent,0);
 first.find(n=>n.label==='ファイル').onPress();
 if(os==='ios')first.find(n=>n.onDismiss).onDismiss();
 await new Promise(resolve=>setImmediate(resolve));
 const voice=render('one').find(n=>n.type==='Voice');
 voice.busy(true);
 const active=render('one');
 assert.equal(active.find(n=>n.type==='TextInput').editable,false);
 assert.ok(active.find(n=>n.accessibilityLabel==='送る').disabled);
 voice.onText('追記');voice.busy(false);
 const after=render('one');
 assert.ok(after.find(n=>n.accessibilityLabel==='資料.txtを外す'));
 assert.equal(after.find(n=>n.type==='TextInput').editable,true);
 render('one','手動編集');voice.onText('古い結果');
 render('two');voice.onText('古い結果');
 assert.deepEqual(changes,[value+'追記']);assert.equal(sent,0);
});
test('ピークが大きく平均音量の低い入力を無音と断定せず変換する',async()=>{
 const v=mount();
 const soft=Int16Array.from({length:4800},(_,i)=>Math.round((i%320<32?400:30)*Math.sin(i*Math.PI/40)));
 assert.ok(Math.max(...soft)>300&&Math.sqrt(soft.reduce((s,x)=>s+x*x,0)/soft.length)<120);
 await v.press(/マイク/);v.samples(soft);
 assert.match(v.status(),/小さい/);assert.ok(Math.max(...v.heights())>1);
 await v.press(/停止/);assert.deepEqual(captured(v.bytes),soft);
 await v.press(/マイク/);v.feed(10);
 assert.doesNotMatch(v.status(),/無音/);await v.press(/取り消す/);assert.equal(v.busy,false);
});
test('弱い発声が続けばピークが一度でも変換し、単発のクリックと区別する',async()=>{
 const v=mount();
 const soft=Int16Array.from({length:4800},(_,i)=>Math.round(55*Math.sin(i*Math.PI/40)));
 soft[100]=315;
 await v.press(/マイク/);v.samples(soft);await v.press(/停止/);
 assert.deepEqual(captured(v.bytes),soft);
});

function captured(pcm){
 const samples=new Int16Array(pcm);
 assert.deepEqual(samples.slice(0,3200),new Int16Array(3200));
 assert.deepEqual(samples.slice(-4000),new Int16Array(4000));
 return samples.subarray(3200,-4000);
}
test('停止後の認識入力だけに先頭200msと末尾250msの無音を付ける',async()=>{
 const v=mount();
 await v.press(/マイク/);v.feed(620);v.feed(-1300);
 await v.press(/停止/);
 assert.equal(v.bytes.byteLength,(3200+9600+4000)*2);
 const audio=captured(v.bytes);
 assert.deepEqual(audio.slice(0,4800),new Int16Array(4800).fill(620));
 assert.deepEqual(audio.slice(4800),new Int16Array(4800).fill(-1300));
});
test('30秒自動停止で録音の最後まで残し、上限後の入力は含めない',async()=>{
 const v=mount();
 const source=new Int16Array(480640).fill(900);
 source[479999]=-3141;source.fill(2000,480000);
 await v.press(/マイク/);v.samples(source);v.tick(30000);await v.flush();
 assert.equal(v.bytes.byteLength,960000);
 assert.deepEqual(new Int16Array(v.bytes),source.subarray(0,480000));
 assert.deepEqual(v.texts,['下書き']);
});
test('短すぎる音や無音は前後を補う前に除外する',async()=>{
 const {prepare}=await import('../apps/mobile/src/chat/pcm.ts');
 assert.equal(prepare([new Uint8Array(7998).fill(90)]),undefined);
 assert.equal(prepare([new Uint8Array(960000)]),undefined);
});
test('無音を補うと30秒を超える場合は録音を削らず元の長さで渡す',async()=>{
 const {prepare}=await import('../apps/mobile/src/chat/pcm.ts');
 const raw=new Uint8Array(945602).fill(93);
 assert.equal(prepare([raw.subarray(0,945600)]).length,960000);
 assert.equal(prepare([raw]).length,945602);
});

test('機内モードで暫定文を更新し、認識を重ねず停止後の全文だけを渡す',async()=>{
 const v=mount('live');
 await v.press(/マイク/);
 for(let i=0;i<6;i++)v.feed(900);
 await v.flush();assert.equal(v.jobs.length,1);
 for(let i=0;i<10;i++)v.feed(700);
 await v.flush();assert.equal(v.jobs.length,1);
 v.jobs[0].resolve('明日');await v.flush();
 assert.match(v.status(),/明日/);assert.deepEqual(v.texts,[]);
 v.tick(650);v.feed(800);await v.flush();
 assert.equal(v.jobs.length,2);
 v.jobs[1].resolve('明日の会議');await v.flush();
 assert.match(v.status(),/明日の会議/);assert.deepEqual(v.texts,[]);
 v.tick(650);for(let i=0;i<6;i++)v.feed(500);
 await v.flush();assert.equal(v.jobs.length,3);
 await v.press(/停止/);assert.ok(v.jobs[2].stopped);
 v.jobs[2].resolve('遅い暫定文');await v.flush();
 assert.equal(v.jobs.length,4);assert.deepEqual(v.texts,[]);
 assert.equal(captured(v.jobs[3].bytes).length,23*4800);
 assert.match(v.jobs[3].opts.prompt,/会議/);
 v.jobs[3].resolve('明日の会議を入れてください。');await v.flush();
 assert.deepEqual(v.texts,['明日の会議を入れてください。']);
 assert.deepEqual(v.stats,{init:1,releases:1});
});
test('無音で認識を起動せず、取消後に到着した途中結果を捨てる',async()=>{
 const v=mount('live');await v.press(/マイク/);
 for(let i=0;i<10;i++)v.feed(0);await v.flush();assert.equal(v.stats.init,0);
 for(let i=0;i<6;i++)v.feed(800);await v.flush();assert.equal(v.jobs.length,1);
 await v.press(/取り消す/);assert.ok(v.jobs[0].stopped);
 v.jobs[0].resolve('古い発話');await v.flush();
 assert.equal(v.busy,false);assert.deepEqual(v.texts,[]);assert.equal(v.stats.releases,1);
});

test('停止後だけクラウドに渡し結果を一度だけ反映、失敗は端末結果を保持',async()=>{
 for(const result of ['高精度',null]){
  let calls=0;
  const v=mount(false,false,false,async(raw,signal)=>{
   calls++;assert.equal(raw.length,9600);assert.equal(signal.aborted,false);
   if(!result)throw Error('401');
   return result;
  });
  await v.press(/マイク/);v.feed(700);assert.equal(calls,0);
  await v.press(/停止/);assert.equal(calls,1);
  assert.deepEqual(v.texts,[result||'下書き']);
  if(!result)assert.match(v.messages.at(-1),/端末/);
 }
});
test('クラウド処理中の取消や背景移行は中断し遅延結果を破棄',async()=>{
 for(const hide of [false,true]){
  let done,signal;
  const v=mount(false,false,false,(_,s)=>{signal=s;return new Promise(r=>done=r)});
  await v.press(/マイク/);v.feed(700);await v.press(/停止/);
  assert.match(v.status(),/クラウド/);
  if(hide)await v.hide();else await v.press(/取り消す/);
  assert.ok(signal.aborted);
  done('遅延');await v.flush();assert.deepEqual(v.texts,[]);assert.equal(v.busy,false);
 }
});

test('画面下に保持された判断カードは録音を継続できない',async()=>{
 const {readFileSync}=await import('node:fs');
 const src=file=>readFileSync(new URL('../apps/mobile/'+file,import.meta.url),'utf8');
 assert.match(src('App.tsx'),/<Detail [^>]*foreground=\{top\(stack\)===currentCard\}/);
 assert.match(src('src/screens/Detail.tsx'),/<CardTalk [^>]*foreground=\{foreground\}/);
 assert.match(src('src/screens/Detail.tsx'),/<Composer [^>]*visible=\{foreground&&!hideComposer\}/);
});

test('画面移動でVoiceを外すと30秒の自動停止や遅延応答でも送らない',async()=>{
 for(const afterStop of [false,true]){
  let finish,signal,calls=0;
  const v=mount(false,false,false,(_,s)=>{calls++;signal=s;return new Promise(r=>finish=r)});
  await v.press(/マイク/);v.feed(600);
  if(afterStop)await v.press(/停止/);
  v.leave();v.tick(30000);
  if(afterStop){assert.ok(signal.aborted);finish('前の会話')}
  await v.flush();
  assert.deepEqual(v.texts,[]);assert.equal(calls,afterStop?1:0);assert.equal(v.busy,false);
 }
});

test('短い発話は先に同じモデルを準備し0.9秒までに一度だけ推論を開始する',async()=>{
 const v=mount('live');
 await v.press(/マイク/);v.feed(900);await v.flush();
 assert.equal(v.stats.init,1);assert.equal(v.jobs.length,0);
 v.feed(900);v.feed(900);await v.flush();assert.equal(v.jobs.length,1);
 v.jobs[0].resolve('明日');await v.flush();
 await v.press(/停止/);assert.equal(v.jobs.length,2);assert.equal(v.stats.init,1);
 v.jobs[1].resolve('明日の予定');await v.flush();assert.deepEqual(v.texts,['明日の予定']);
});

test('準備中に離脱してもマイクを直ちに停止する',async()=>{
 const v=mount('model');await v.press(/マイク/);v.feed(900);
 assert.equal(v.stats.init,1);v.leave();await v.flush();
 assert.equal(v.recording,false);v.begin();await v.flush();assert.equal(v.stats.releases,1);
});
test('発声直前に無音が続いても候補が揃い次第開始する',async()=>{
 const v=mount('live');await v.press(/マイク/);
 v.samples(new Int16Array(13440));
 v.samples(new Int16Array(640).fill(800));await v.flush();assert.equal(v.jobs.length,0);
 v.samples(new Int16Array(640).fill(55));await v.flush();assert.equal(v.jobs.length,1);
 await v.press(/取り消す/);v.jobs[0].resolve('結果');await v.flush();
});

test('端末ストリームへ差分だけ渡し、停止後は同じ全音声と従来設定で一度確定する',async()=>{
 const chunks=[];let accept,ended=0;
 const stream={warm:async()=>true,feed:async(raw,first)=>{
  chunks.push([Buffer.from(raw,'base64').length,first]);return new Promise(r=>accept=r)
 },end:async()=>{ended++}};
 const v=mount('live',false,false,null,stream);
 await v.press(/マイク/);v.feed(600);await v.flush();
 assert.equal(chunks.length,1);
 v.feed(500);v.feed(400);await v.flush();assert.equal(chunks.length,1);
 accept('予定');await v.flush();assert.match(v.status(),/予定/);
 assert.deepEqual(chunks,[[9600,true],[19200,false]]);
 assert.equal(v.stats.init,0);assert.deepEqual(v.texts,[]);
 await v.press(/停止/);assert.equal(v.jobs.length,1);
 assert.equal(captured(v.jobs[0].bytes).length,14400);
 assert.match(v.jobs[0].opts.prompt,/会議/);
 accept('遅延');v.jobs[0].resolve('予定です');await v.flush();
 assert.deepEqual(v.texts,['予定です']);assert.equal(ended,1);
});
test('途中認識の障害でも録音と端末確定を継続する',async()=>{
 const stream={warm:async()=>true,feed:async()=>{throw Error()},end:async()=>{}};
 const v=mount(false,false,false,null,stream);
 await v.press(/マイク/);v.feed(600);await v.flush();
 assert.match(v.status(),/休止/);await v.press(/停止/);assert.deepEqual(v.texts,['下書き']);
});

test('初回同梱する日本語モデルは探索幅と処理単位を設定しサブサンプリングを保つ',async()=>{
 const {configure}=await import('../apps/mobile/scripts/stream-config.mjs');
 const original='--beam=13.0\n--frame-subsampling-factor=3\n';
 const updated=configure(original);
 assert.equal(updated,original.replace('13.0','8.0')+'--frames-per-chunk=9\n');
 assert.equal(configure(updated),updated);
 assert.throws(()=>configure('--frame-subsampling-factor=8'));
});
test('画面を離れた後の途中結果を捨て、次の入力は新しい認識で始める',async()=>{
 const flags=[];let finish;
 const stream={warm:async()=>true,feed:(raw,first)=>{flags.push(first);return new Promise(r=>finish=r)},end:async()=>{}};
 const v=mount(false,false,false,null,stream);
 await v.press(/マイク/);v.feed(500);const previous=finish;
 v.leave();await v.flush();await v.press(/マイク/);v.feed(700);
 previous('前の会話');await v.flush();assert.doesNotMatch(v.status(),/前の会話/);
 finish('新しい音声');await v.flush();assert.match(v.status(),/新しい音声/);
 assert.deepEqual(flags,[true,true]);await v.press(/取り消す/);assert.deepEqual(v.texts,[]);
});

test('初回モデル準備が終わるまで録音を開始せず、取消後も開始しない',async()=>{
 let ready,count=0;
 const v=mount(false,false,false,null,{warm:()=>{count++;return new Promise(r=>ready=r)},end:async()=>{}});
 await v.press(/マイク/);assert.match(v.status(),/準備/);assert.equal(v.recording,false);
 await v.press(/取り消す/);ready(true);await v.flush();assert.equal(v.recording,false);
 await v.press(/マイク/);assert.equal(v.recording,true);assert.equal(count,1);
 await v.press(/取り消す/);
});
test('20秒の無音後も途中認識には直前だけ、確定には全体を渡す',async()=>{
 const sizes=[];
 const v=mount('live',false,false,null,{warm:async()=>true,feed:async raw=>{sizes.push(Buffer.from(raw,'base64').length);return '確認'},end:async()=>{}});
 await v.press(/マイク/);
 for(let i=0;i<500;i++)v.samples(new Int16Array(640));
 v.samples(new Int16Array(640).fill(1200));await v.flush();
 assert.equal(sizes.length,1);assert.ok(sizes[0]<=6400);
 v.feed(600);await v.press(/停止/);assert.equal(captured(v.jobs[0].bytes).length,320000+640+4800);
 v.jobs[0].resolve('確認');await v.flush();
});

test('モデルの初回読込に失敗しても次の録音で再試行する',async()=>{
 let count=0;
 const stream={warm:async()=>++count>1,feed:async()=>'予定',end:async()=>{}};
 const v=mount(false,false,false,null,stream);
 await v.press(/マイク/);v.feed(800);await v.press(/停止/);assert.deepEqual(v.texts,['下書き']);
 await v.press(/マイク/);v.feed(800);await v.flush();assert.match(v.status(),/予定/);
 assert.equal(count,2);await v.press(/取り消す/);
});

test('無音の長さとフレームの境界に関係なく最初の声から途中認識し、確定音声は削らない',async()=>{
 const raw=[];
 const stream={warm:async()=>true,feed:async v=>{raw.push(Buffer.from(v,'base64'));return '音声'},end:async()=>{}};
 const v=mount('live',false,false,null,stream);
 for(const lead of [0,1600,321600]){
  await v.press(/マイク/);
  const input=new Int16Array(lead+6400);input.fill(-600,lead);
  for(let i=0;i<input.length;i+=640)v.samples(input.slice(i,i+640));
  await v.flush();await v.press(/停止/);
  const bytes=Buffer.concat(raw.splice(0));assert.equal(bytes.length,12800);assert.equal(bytes.readInt16LE(0),-600);
  const job=v.jobs.at(-1);assert.deepEqual(captured(job.bytes),input);
  job.resolve('音声');await v.flush();
 }
});

test('マイク開始の完了通知より先に来た発話も途中認識に含める',async()=>{
 const raw=[];
 const stream={warm:async()=>true,feed:async v=>{raw.push(Buffer.from(v,'base64'));return '確認'},end:async()=>{}};
 const v=mount(false,true,false,null,stream);
 await v.press(/マイク/);v.feed(650);v.begin();await v.flush();v.feed(55);await v.flush();
 assert.equal(Buffer.concat(raw).length,19200);assert.equal(raw[0].readInt16LE(0),650);await v.press(/取り消す/);
});
