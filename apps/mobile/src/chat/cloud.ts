import * as SecureStore from 'expo-secure-store';
import {randomUUID} from 'expo-crypto';
import {fetch} from 'expo/fetch';
import {RATE} from './pcm';

export type Scope=()=>Promise<string|null>;
const slot='speech.personal.v1';
const options={keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY};
let revision=0;
let changing=false;
async function read(){
 const text=await SecureStore.getItemAsync(slot,options);
 if(!text)return;
 return JSON.parse(text) as {id:string;key:string;generation:string};
}
export async function status(scope:Scope){
 const id=await scope();
 const item=await read();
 return {id,generation:id&&item?.id===id?item.generation:undefined};
}
export async function configure(scope:Scope,id:string,key:string|null){
 if(changing)throw Error();
 changing=true;
 revision++;
 try{
  return await update(scope,id,key);
 }finally{revision++;changing=false}
}
async function update(scope:Scope,id:string,key:string|null){
 if(!id||await scope()!==id)throw Error('接続が変わりました');
 if(key===null){await SecureStore.deleteItemAsync(slot,options);return {id,generation:undefined}}
 if(!/^[!-~]{1,512}$/.test(key))throw Error('形式を確認してください');
 const generation=randomUUID();
 await SecureStore.setItemAsync(slot,JSON.stringify({key,id,generation}),options);
 return {id,generation};
}

function multipart(raw:Uint8Array,boundary:string){
 const encode=(s:string)=>new TextEncoder().encode(s);
 const field=(name:string,value:string)=>'--'+boundary+'\r\nContent-Disposition: form-data; name="'+name+'"\r\n\r\n'+value+'\r\n';
 const prefix=encode(field('model','gpt-transcribe')+field('languages[]','ja')+'--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n');
 const suffix=encode('\r\n--'+boundary+'--\r\n');
 const bytes=new Uint8Array(prefix.length+44+raw.length+suffix.length);
 bytes.set(prefix);
 const wave=bytes.subarray(prefix.length);
 const h=new DataView(wave.buffer,wave.byteOffset);
 wave.set(encode('RIFF'));h.setUint32(4,36+raw.length,true);
 wave.set(encode('WAVEfmt '),8);h.setUint32(16,16,true);
 h.setUint16(20,1,true);h.setUint16(22,1,true);
 h.setUint32(24,RATE,true);h.setUint32(28,2*RATE,true);
 h.setUint16(32,2,true);h.setUint16(34,16,true);
 wave.set(encode('data'),36);h.setUint32(40,raw.length,true);
 wave.set(raw,44);wave.set(suffix,44+raw.length);
 return bytes;
}

export async function transcribe(scope:Scope,raw:Uint8Array,signal:AbortSignal,generation?:string){
 if(changing||!generation||signal.aborted)return;
 const rev=revision;
 const item=await read();
 if(!item||!item.id||!item.key||item.generation!==generation||await scope()!==item.id||signal.aborted||revision!==rev)return;
 const boundary='speech-'+randomUUID();
 const body=multipart(raw,boundary);
 try{
  const response=await fetch('https://api.openai.com/v1/audio/transcriptions',{
   method:'POST',credentials:'omit',redirect:'error',signal,body,
   headers:{Authorization:'Bearer '+item.key,'Content-Type':'multipart/form-data; boundary='+boundary}
  });
  if(!response.ok||response.redirected)throw Error('変換できませんでした');
  const result=await response.json();
  if(typeof result?.text==='string'&&await scope()===item.id&&!signal.aborted&&revision===rev)return result.text.trim();
 }finally{body.fill(0)}
}
