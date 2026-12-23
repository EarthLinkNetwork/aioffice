import {useEffect,useState} from 'react';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import {Btn,T} from '../ui';
import {CardTalk,type Talk} from './Detail';
import {createOnce,taskFirst,taskMarker,taskScope,taskThread} from '../chat/taskScope';
import type {TItem} from '../tasks/logic';

type Props=Pick<Talk,'client'|'bindingId'|'push'|'onToast'|'name'>&{
 user:string;item:TItem;agentId:string;demo:boolean;visible:boolean;show:()=>void
};
type Match={resolved?:string;id:string|null;mark:string;key:string};
export function TaskTalk(p:Props){
 const {bindingId,user,item,agentId,client,demo,onToast,visible,show}=p;
 const [match,setMatch]=useState<Match>();
 const [error,failed]=useState(false);
 const [attempt,retry]=useState(0);
 const scope=taskScope(bindingId,user,item.id);
 useEffect(()=>{
   let live=true;
   failed(false);
   setMatch(undefined);
   (async()=>{
     const hash=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,scope);
     const mark=taskMarker(hash),key='task.thread.'+hash;
     const cached=demo?null:await SecureStore.getItemAsync(key);
     const id=item.work?.threadId||cached||taskThread(await client.listThreads(bindingId,agentId),mark,agentId)?.id||null;
     if(live)setMatch({id,key,mark});
   })().catch(()=>{if(live)failed(true)});
   return ()=>{live=false};
 },[scope,demo,agentId,client,bindingId,item.work?.threadId,attempt]);
 const start:Talk['start']=async body=>{
   if(!match)return {ok:false,message:'会話を確認してから送信してください'};
   return createOnce(match.key,async()=>{
   const threads=await client.listThreads(bindingId,agentId);
   const old=taskThread(threads,match.mark,agentId);
   if(old){
     setMatch({...match,id:old.id,resolved:old.id});
     show();
     return {ok:false,message:'既存の会話が見つかりました。送信前に内容を確認してください'};
   }
   const result=await client.createThread(bindingId,{agentId,key:match.key,text:taskFirst(match.mark,item.title,body)});
   if(!result.ok&&result.existing){
     const existing=taskThread([result.existing],match.mark,agentId);
     if(existing){
       setMatch({...match,id:existing.id,resolved:existing.id});
       show();
     }
   }
   if(result.ok&&!demo){
     try{await SecureStore.setItemAsync(match.key,result.thread.id)}
     catch{onToast('送信しました。会話の場所を端末に保存できませんでした')}
   }
   return result;
   });
 };
 return <CardTalk resolved={match?.resolved} blocked={!match}
   notice={error?<Btn label="会話を読み直す" onPress={()=>retry(n=>n+1)}/>:!match?<T>会話を確認しています。下書きは入力できます。</T>:null}
   talk={{name:p.name,client,bindingId,agentId,push:p.push,onToast,threadId:match?.id??null,
   start,onStarted:()=>{},openFull:async()=>{}}} visible={visible} show={show}/>;
}
