import {Buffer} from 'buffer';
import {NativeModules} from 'react-native';
import {Cloud} from './speechContext';
import {useContext,useLayoutEffect,useEffect,useRef,useState} from 'react';
import {AppState,Pressable,View} from 'react-native';
import {allowRecording} from './permission';
import {getRecordingPermissionsAsync,requestRecordingPermissionsAsync} from 'expo-audio';
import {T} from '../ui';
import {useColors} from '../theme';
import type {AudioPcmStreamAdapter} from 'whisper.rn/realtime-transcription/adapters/AudioPcmStreamAdapter';

import {SPEECH_PEAK,RATE,MAX_MS,BUFFER_BYTES,level,recorded,prepare} from './pcm';
type Phase='idle'|'loading'|'waiting'|'silent'|'quiet'|'recording'|'lost'|'reading'|'cloud'|'cancel';
const labels={
 idle:'',loading:'マイクを準備中',waiting:'マイク入力待ち',silent:'無音・声を待っています',quiet:'入力音が小さいです',
 recording:'録音中',lost:'入力が途絶えました。マイクを確認してください',cloud:'クラウドで変換中',reading:'端末で変換中',cancel:'取り消し中'
};
type Engine=Awaited<ReturnType<typeof import('whisper.rn/index').initWhisper>>;
type Stream={
 warm:()=>Promise<boolean>;
 feed:(pcm:string,first:boolean)=>Promise<string>;
 end:()=>Promise<void>;
};
const stream=NativeModules?.OfficeStream as Stream|undefined;
let loading:Promise<boolean>|undefined;
function warm(){
 if(!stream)return;
 return loading??=stream.warm().catch(()=>false).then(ok=>{if(!ok)loading=undefined;return ok});
}
type Session={
 firstFrame?:number; cursor:number; streaming?:boolean;
 engine?:Promise<Engine>; preview?:Promise<void>; nextBytes:number; resumeAt:number;
 warmChecked?:boolean; previewFailed?:boolean; lastVoice:number; readUntil:number;
 asking?:boolean; input:AudioPcmStreamAdapter; frames:Uint8Array[]; bytes:number;
 timer?:ReturnType<typeof setTimeout>; gap?:ReturnType<typeof setTimeout>;
 abort?:()=>Promise<void>; pending?:Promise<void>; finishing?:boolean; stopped?:boolean; closing?:boolean;
};
const prompt='会議の予定、資料の確認、契約書、請求書、添付ファイル、返信、集荷、カンバン、午後の業務連絡です。';
function model(s:Session){
 const {initWhisper}=require('whisper.rn/index') as typeof import('whisper.rn/index');
 return s.engine??=initWhisper({filePath:'office-ja.bin',isBundleAsset:true,useGpu:false,useCoreMLIos:false}).catch(error=>{s.engine=undefined;throw error});
}
async function interrupt(s:Session){
 const stop=s.abort;
 s.abort=undefined;
 try{await stop?.()}catch{}
 if(s.streaming){
   s.streaming=false;
   try{await stream?.end()}catch{}
 }
 if(!stream)await s.preview;
}
let owner:Session|undefined;
export function Voice({onText,disabled,busy,report,draft,client}:{draft?:string;client?:object;onText:(v:string)=>void;disabled:boolean;busy:(v:boolean)=>void;report:(s:string)=>void}){
 const c=useColors();
 const cloud=useContext(Cloud);
 const [state,set]=useState<Phase>('idle');
 const [partial,showPartial]=useState('');
 const [bars,draw]=useState<number[]>([]);
 const current=useRef<Session|null>(null);
 const alive=useRef(true);
 const release=async(s:Session)=>{
   if(s.closing)return;
   s.closing=true;
   if(current.current===s)current.current=null;
   clearTimeout(s.gap);
   clearTimeout(s.timer);
   s.frames.length=0;
   const quiet=interrupt(s);
   try{await s.pending}catch{}

   try{await s.input.release()}catch{if(alive.current)report('マイクを終了できませんでした')}
   await quiet;
   try{await (await s.engine)?.release()}catch{}finally{
     if(owner===s)owner=undefined;
     if(alive.current&&!current.current){draw([]);showPartial('');set('idle');busy(false)}
   }
 };
 const cancel=()=>{const s=current.current;if(s){if(alive.current)set('cancel');void release(s)}};
 useEffect(()=>{
   alive.current=true;
   void warm();
   const sub=AppState.addEventListener('change',v=>{if(v==='background'&&!current.current?.asking)cancel()});
   // 回答編集中はマイクを隠す。入力欄が残る場合にも録音ロックを引き継がない。
   return ()=>{alive.current=false;sub.remove();cancel();busy(false)};
 },[]);
 useLayoutEffect(()=>()=>cancel(),[draft,client]);
 // iOS は同梱の逐次デコーダに未処理の PCM だけを渡す。処理中は録音配列の位置だけ保持。
 const pump=(s:Session)=>{
   if(!stream||s.preview||s.previewFailed||s.finishing||current.current!==s||s.cursor===s.frames.length)return;
   const first=s.cursor===0;
   // 録音開始時の無音量やフレームの境界による遅れを避ける。確定には元の全PCMを使用。
   const chunk=Buffer.concat(s.frames.slice(first?s.firstFrame:s.cursor));
   let offset=0;
   if(first)while(offset<chunk.length&&Math.abs(chunk.readInt16LE(offset))<=SPEECH_PEAK)offset+=2;
   s.cursor=s.frames.length;
   s.streaming=true;
   s.preview=(async()=>{
     const result=await stream.feed(chunk.toString('base64',offset),first);
     if(current.current===s&&!s.finishing&&result.trim())showPartial(result.trim());
   })().catch(()=>{
     s.previewFailed=true;
     if(current.current===s&&!s.finishing)showPartial('途中表示を休止しました。停止後に変換します');
   }).finally(()=>{
     chunk.fill(0);
     s.preview=undefined;
     pump(s);
   });
 };
 // 逐次モジュールのない環境では既存の途中表示を維持する。
 const preview=(s:Session)=>{
   if(stream){if(s.lastVoice)pump(s);return}
   if(s.preview||s.previewFailed||s.finishing||s.lastVoice<=s.readUntil||Date.now()<s.resumeAt)return;
   const early=s.bytes<s.nextBytes;
   if(early&&(s.warmChecked||s.bytes<RATE*2*0.28))return;
   const pcm=prepare(s.frames);
   if(!pcm){s.readUntil=s.lastVoice;return}
   s.warmChecked=true;
   if(early){
     pcm.fill(0);
     void model(s).catch(()=>{});
     return;
   }
   s.nextBytes=s.bytes+RATE*3;
   s.readUntil=s.bytes;
   s.preview=(async()=>{
     const engine=await model(s);
     if(current.current!==s||s.finishing)return;
     const job=engine.transcribeData(pcm.buffer,{language:'ja',translate:false,temperatureInc:0,bestOf:1});
     s.abort=job.stop;
     const value=await job.promise;
     if(current.current===s&&!s.finishing&&!value.isAborted&&value.result.trim())showPartial(value.result.trim());
   })().catch(()=>{
     s.previewFailed=true;
     if(current.current===s&&!s.finishing)showPartial('途中表示を休止しました。停止後に変換します');
   }).finally(()=>{
     pcm.fill(0);
     s.preview=undefined;
     s.abort=undefined;
     s.resumeAt=Date.now()+400;
   });
 };
 const finish=async()=>{
   const s=current.current;
   if(!s||s.finishing||!s.input.isRecording())return;
   s.finishing=true;
   clearTimeout(s.gap);
   clearTimeout(s.timer);set('reading');
   try{
     const quiet=interrupt(s);
     s.pending=s.input.stop();await s.pending;
     s.stopped=true;
     await quiet;
     if(current.current!==s)return;
     const pcm=prepare(s.frames);
     s.frames.length=0;
     if(!pcm){
       report('声を聞き取れませんでした');return;
     }
     s.pending=(async()=>{
       const engine=await model(s);
       if(current.current!==s)return;
       const job=engine.transcribeData(pcm.buffer,{language:'ja',translate:false,prompt});
       s.abort=job.stop;
       const v=(await job.promise).result.trim();
       s.abort=undefined;
       if(current.current!==s)return;
       let text=v;
       if(cloud){
         set('cloud');
         const controller=new AbortController();
         const timeout=setTimeout(()=>controller.abort(),15000);
         s.abort=async()=>controller.abort();
         try{
           const result=await cloud(recorded(pcm,s.bytes),controller.signal);
           if(!result||controller.signal.aborted)throw Error();
           text=result;
         }catch{
           if(current.current===s&&v)report('クラウドを利用できないため端末の結果を使いました');
         }finally{clearTimeout(timeout);s.abort=undefined}
       }
       if(current.current!==s)return;
       if(text)onText(text);
       else report('声を聞き取れませんでした')
     })().finally(()=>pcm.fill(0));
     await s.pending;
   }catch{if(current.current===s)report('端末で音声を変換できませんでした')}
   finally{if(current.current===s)await release(s)}
 };
 const start=async()=>{
   if(owner||disabled)return;
   let started:Session|undefined;
   try{
     const {AudioPcmStreamAdapter:Input}=require('whisper.rn/realtime-transcription/adapters/AudioPcmStreamAdapter') as typeof import('whisper.rn/realtime-transcription/adapters/AudioPcmStreamAdapter');
     const s:Session={input:new Input(),cursor:0,frames:[],bytes:0,nextBytes:RATE*2*0.88,resumeAt:0,lastVoice:0,readUntil:0};
     started=current.current=owner=s;busy(true);set('loading');
     // Android opens a separate activity even for a previously granted request.
     s.asking=true;
     const allowed=await allowRecording(getRecordingPermissionsAsync,requestRecordingPermissionsAsync,()=>current.current===s);
     if(allowed){
       for(let attempt=0;attempt<20&&current.current===s&&AppState.currentState!=='active';attempt++)
         await new Promise(resolve=>setTimeout(resolve,50));
     }
     s.asking=false;
     if(current.current!==s)return;
     if(!allowed){report('設定からマイクを許可してください。文字入力はそのまま使えます');await release(s);return}
     if(AppState.currentState!=='active'){await release(s);return}
     if(stream){
       const available=await warm();
       if(current.current!==s)return;
       if(!available){
         s.previewFailed=true;
         showPartial('途中表示を休止しました。停止後に変換します');
       }
     }
     s.pending=s.input.initialize({sampleRate:RATE,bitsPerSample:16,channels:1,bufferSize:BUFFER_BYTES});await s.pending;
     if(current.current!==s)return;
     const watch=()=>{
       clearTimeout(s.gap);
       s.gap=setTimeout(()=>{
         if(current.current===s&&!s.finishing){draw([]);set('lost')}
       },1000);
     };
     let ready=false;
     let phase:Phase='waiting';
     s.input.onData(({data})=>{
       if(current.current!==s||s.stopped||data.length<2)return;
       const count=Math.min(data.length-data.length%2,2*RATE*MAX_MS/1000-s.bytes);
       if(count<=0)return;
       const frame=data.subarray(0,count);
       s.frames.push(frame);
       s.bytes+=count;
       if(s.finishing)return;
       const {volume,quiet,peak,rms}=level(frame);
       if(peak>SPEECH_PEAK)s.firstFrame??=s.frames.length-1;
       if(peak>SPEECH_PEAK||(s.lastVoice&&rms>=20))s.lastVoice=s.bytes;
       if(ready)preview(s);
       phase=!volume?'silent':quiet?'quiet':'recording';
       if(ready)set(phase);
       draw(history=>volume?[...history.slice(-31),volume]:[0]);
       if(ready)watch();
     });
     s.input.onError(()=>{if(current.current===s){report('録音が中断されました');cancel()}});
     s.pending=s.input.start();await s.pending;
     if(current.current!==s)return;
     ready=true;set(phase);
     if(stream&&s.lastVoice)pump(s);
     s.timer=setTimeout(()=>void finish(),MAX_MS);
     watch();
   }catch{if(alive.current&&(!started||started===current.current)){report('マイクを開始できませんでした');cancel()}}
 };
 const active=state==='recording'||state==='silent'||state==='quiet'||state==='waiting'||state==='lost';
 if(state!=='idle')return <View style={{width:'100%',gap:4}}>
   <View accessible accessibilityLabel={labels[state]} accessibilityLiveRegion="polite"><T style={{color:c.ink}}>{labels[state]}</T></View>
   {active&&cloud?<T style={{color:c.sub}}>停止後に OpenAI へ送信します</T>:null}
   {partial?<T numberOfLines={3} style={{color:c.ink,fontSize:15,lineHeight:22}}>途中の認識　{partial.slice(-40)}</T>:null}
   {active?<View accessible={false} style={{height:28,flexDirection:'row',alignItems:'center'}}>
    {Array.from({length:32},(_,i)=><View key={i} testID="pcm-bar" style={{
     flex:1,marginHorizontal:0.5,backgroundColor:c.accent,height:1+Math.round(26*(bars[i+bars.length-32]??0))
    }}/>)}
   </View>:null}
   <View style={{flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between'}}>
    {active?<Pressable accessibilityRole="button" accessibilityLabel="録音を停止して文字に変換" onPress={finish}
      style={{minHeight:44,minWidth:64,justifyContent:'center'}}><T style={{color:c.accent}}>■ 停止</T></Pressable>:null}
    {state!=='cancel'?<Pressable accessibilityRole="button" accessibilityLabel="音声入力を取り消す" onPress={cancel}
      style={{minHeight:44,minWidth:64,justifyContent:'center'}}><T style={{color:c.sub,textAlign:'center'}}>取消</T></Pressable>:null}
   </View>
 </View>;
 return <Pressable accessibilityRole="button" accessibilityLabel="マイクで日本語を入力"
   disabled={disabled} onPress={start}
   style={{width:44,minHeight:44,justifyContent:'center',alignItems:'center'}}>
   <View style={{alignItems:'center'}}>
      <View style={{borderWidth:1.8,borderColor:c.ink,width:9,height:15,borderRadius:6}}/>
      <View style={{borderWidth:1.8,borderTopWidth:0,borderColor:c.ink,width:17,height:10,borderBottomStartRadius:10,borderBottomEndRadius:10,marginTop:-7}}/>
      <View style={{height:5,width:2,backgroundColor:c.ink}}/>
   </View>
 </Pressable>
}
