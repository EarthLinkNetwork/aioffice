import {useEffect,useRef,useState} from 'react';
import {AppState,Pressable,View} from 'react-native';
import {allowRecording} from './permission';
import {getRecordingPermissionsAsync,requestRecordingPermissionsAsync} from 'expo-audio';
import {T} from '../ui';
import {useColors} from '../theme';
import type {AudioPcmStreamAdapter} from 'whisper.rn/realtime-transcription/adapters/AudioPcmStreamAdapter';

const RATE=16000;
const MAX_MS=30_000;
type Session={asking?:boolean;input:AudioPcmStreamAdapter; frames:Uint8Array[]; timer?:ReturnType<typeof setTimeout>; abort?:()=>Promise<void>};
let owner:Session|undefined;
export function Voice({onText,disabled,busy,report}:{onText:(v:string)=>void;disabled:boolean;busy:(v:boolean)=>void;report:(s:string)=>void}){
 const c=useColors();
 const [state,set]=useState<'idle'|'loading'|'recording'|'reading'>('idle');
 const current=useRef<Session|null>(null);
 const alive=useRef(true);
 const release=async(s:Session)=>{
   if(current.current===s)current.current=null;
   clearTimeout(s.timer);
   s.frames.length=0;
   try{await s.abort?.()}catch{}
   try{await s.input.release()}finally{
     if(owner===s)owner=undefined;
     if(alive.current&&!current.current){set('idle');busy(false)}
   }
 };
 const cancel=()=>{const s=current.current;if(s)void release(s)};
 useEffect(()=>{
   alive.current=true;
   const sub=AppState.addEventListener('change',v=>{if(v==='background'&&!current.current?.asking)cancel()});
   // 回答編集中はマイクを隠す。入力欄が残る場合にも録音ロックを引き継がない。
   return ()=>{alive.current=false;sub.remove();cancel();busy(false)};
 },[]);
 const finish=async()=>{
   const s=current.current;
   if(!s||!s.input.isRecording())return;
   clearTimeout(s.timer);set('reading');
   try{
     await s.input.stop();
     if(current.current!==s)return;
     const pcm=new Uint8Array(s.frames.reduce((n,f)=>n+f.length,0));
     let pos=0;
     for(const f of s.frames){pcm.set(f,pos);pos+=f.length}
     s.frames.length=0;
     if(pcm.length<RATE/2||!new Int16Array(pcm.buffer).some(v=>Math.abs(v)>300)){
       report('声を聞き取れませんでした');return;
     }
     const {initWhisper}=require('whisper.rn/index') as typeof import('whisper.rn/index');
     const engine=await initWhisper({filePath:'office-ja.bin',isBundleAsset:true,useGpu:false,useCoreMLIos:false});
     try{
       if(current.current!==s)return;
       const job=engine.transcribeData(pcm.buffer,{language:'ja',translate:false,prompt:'業務連絡、資料、会議、契約書、添付ファイル、確認、請求書。'});
       s.abort=job.stop;
       const v=(await job.promise).result.trim();
       s.abort=undefined;
       if(current.current===s){if(v)onText(v);else report('声を聞き取れませんでした')}
     }finally{pcm.fill(0);await engine.release()}
   }catch{if(current.current===s)report('端末で音声を変換できませんでした')}
   finally{if(current.current===s)await release(s)}
 };
 const start=async()=>{
   if(owner||disabled)return;
   try{
     const {AudioPcmStreamAdapter:Input}=require('whisper.rn/realtime-transcription/adapters/AudioPcmStreamAdapter') as typeof import('whisper.rn/realtime-transcription/adapters/AudioPcmStreamAdapter');
     const s:Session={input:new Input(),frames:[]};
     current.current=owner=s;busy(true);set('loading');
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
     await s.input.initialize({sampleRate:RATE,bitsPerSample:16,channels:1,bufferSize:4096});
     if(current.current!==s){await s.input.release();return}
     s.input.onData(x=>{if(current.current===s)s.frames.push(x.data)});
     s.input.onError(()=>{if(current.current===s){report('録音が中断されました');cancel()}});
     await s.input.start();
     if(current.current!==s){await s.input.release();return}
     s.timer=setTimeout(()=>void finish(),MAX_MS);
     set('recording');
   }catch{if(alive.current){report('マイクを開始できませんでした');cancel()}}
 };
 return <Pressable accessibilityRole="button" accessibilityLabel={state==='idle'?'マイクで日本語を入力':state==='recording'?'録音を停止して文字に変換':'音声入力を取り消す'}
   disabled={disabled&&state==='idle'} onPress={state==='recording'?finish:state==='idle'?start:cancel}
   style={{width:state==='idle'?44:64,minHeight:44,justifyContent:'center',alignItems:'center'}}>
   {state==='idle'?<View style={{alignItems:'center'}}>
      <View style={{borderWidth:1.8,borderColor:c.ink,width:9,height:15,borderRadius:6}}/>
      <View style={{borderWidth:1.8,borderTopWidth:0,borderColor:c.ink,width:17,height:10,borderBottomStartRadius:10,borderBottomEndRadius:10,marginTop:-7}}/>
      <View style={{height:5,width:2,backgroundColor:c.ink}}/>
   </View>:<T style={{color:c.accent,fontSize:14}}>{state==='recording'?'■ 停止':state==='reading'?'変換中':'準備中'}</T>}
   {state!=='idle'?<Pressable accessibilityRole="button" accessibilityLabel="録音を取り消す" onPress={cancel} style={{minHeight:44,width:44,justifyContent:'center'}}><T style={{color:c.sub,textAlign:'center'}}>取消</T></Pressable>:null}
 </Pressable>
}
