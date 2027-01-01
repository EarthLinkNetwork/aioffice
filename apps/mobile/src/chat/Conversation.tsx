import {useEffect,useRef,useState} from 'react';
import {Platform,Pressable,ScrollView,TextInput,View,useWindowDimensions} from 'react-native';
import {inputHeight} from '../screens/coveredHeight';
import * as Clipboard from 'expo-clipboard';
import * as Photos from 'expo-image-picker';
import * as Docs from 'expo-document-picker';
import {File} from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import {T,Sheet,Btn,Opt} from '../ui';
import {useColors} from '../theme';
import {timeLabel} from '../tasks/logic';
import {MAX_TEXT} from './logic';
import type {useThread} from './useThread';
import type {ChatMessage,NotifyClient} from '../notify/client';
import {uploadScope,attachmentLine,rebindDraft,unseen} from './page';
import {Voice} from './Voice';

type Thread=ReturnType<typeof useThread>;
export function MessageMeta({m,name}:{m:ChatMessage;name:string}){
 const c=useColors();
 const [label,setLabel]=useState('コピー');
 useEffect(()=>{if(label==='コピー')return;const t=setTimeout(()=>setLabel('コピー'),1600);return()=>clearTimeout(t)},[label]);
 return <View style={{flexDirection:'row',alignItems:'center',gap:10,alignSelf:m.role==='me'?'flex-end':'flex-start'}}>
   <T style={{fontSize:12,color:c.sub,flexShrink:1}}>{m.role==='me'?'あなた':m.role==='system'?'お知らせ':name}　{timeLabel(m.at)}</T>
   <Pressable accessibilityRole="button" accessibilityLabel="発言をコピー" onPress={async()=>{try{setLabel(await Clipboard.setStringAsync(m.text)?'コピーしました':'コピー失敗')}catch{setLabel('コピー失敗')}}}
    style={{minWidth:48,minHeight:44,justifyContent:'center'}}><T style={{fontSize:13,color:c.green}}>{label}</T></Pressable>
 </View>
}
export function useHistory(t:Thread,visible:boolean){
 const ref=useRef<ScrollView>(null);
 const follow=useRef(true);
 const touched=useRef(false);
 const [newer,setNewer]=useState(0); // 上を読んでいる間に来た、相手の発言の数
 const seen=useRef<string|undefined>(undefined); // 一番下まで読んだ最後の発言
 const tail=t.messages.at(-1);
 const read=()=>{seen.current=t.messages.at(-1)?.id;setNewer(0)};
 const at=useRef({y:0,h:0}),held=useRef(false);
 const hold=()=>{follow.current=false;held.current=true};
 const end=()=>{follow.current=true;read();ref.current?.scrollToEnd({animated:false})};
 useEffect(()=>{if(!visible)return;if(follow.current||tail?.role==='me')end();else setNewer(unseen(t.messages,seen.current))},[tail?.id,visible]);
 return {end,newer,hold,props:{
  ref,scrollEventThrottle:100,maintainVisibleContentPosition:{minIndexForVisible:1},
  onScrollBeginDrag:()=>{touched.current=true},
  onLayout:(e:import('react-native').LayoutChangeEvent)=>{
    at.current.h=e.nativeEvent.layout.height;
    if(visible&&follow.current)ref.current?.scrollToEnd({animated:false});
  },
  onScroll:({nativeEvent:e}:import('react-native').NativeSyntheticEvent<import('react-native').NativeScrollEvent>)=>{
    at.current={y:e.contentOffset.y,h:e.layoutMeasurement.height};
    if(!touched.current||!visible)return;
    follow.current=e.contentSize.height-e.contentOffset.y-e.layoutMeasurement.height<80;
    if(follow.current)read();
    if(e.contentOffset.y<45&&t.hasOlder&&!t.loadingOlder){touched.current=false;follow.current=false;void t.older()}
  },
  onContentSizeChange:(_:number,height:number)=>{
    if(held.current){held.current=false;follow.current=height-at.current.y-at.current.h<80;if(follow.current)read();return}
    if(visible&&follow.current)ref.current?.scrollToEnd({animated:false})}
 },older:<View>{t.hasOlder?<Btn label={t.loadingOlder?'読み込み中…':'前の会話を読む'} onPress={()=>{follow.current=false;void t.older()}} disabled={t.loadingOlder}/>:null}</View>}
}

type Item={uri:string;name:string;mime:string;key:string;id?:string;scope?:string};
export function Composer({onEdit,resolved,client,bindingId,cardId,agentId,t,value,change,send,report,placeholder,extra,disabled,sent,blocked=false,visible=true}:{
 onEdit?:()=>void;resolved?:string;client:NotifyClient;bindingId:string;cardId?:string;agentId?:string;t:Thread;value:string;change:(s:string)=>void;
 send:(text:string)=>Promise<boolean>;report:(s:string)=>void;placeholder:string;extra?:{label:string;note?:string;press:()=>void}[];disabled?:boolean;blocked?:boolean;sent?:number;visible?:boolean
}){
 const c=useColors();
 const input=useRef<TextInput>(null);
 const [focused,setFocused]=useState(false);
 const [expanded,expand]=useState(false);
 const [content,setContent]=useState(46);
 const {height:screenHeight}=useWindowDimensions();
 const [tools,setTools]=useState(44);
 const [attachments,setAttachments]=useState(0);
 const [menu,show]=useState(false);
 const [license,setLicense]=useState(false);
 const [busy,setBusy]=useState(false);
 const [voice,speaking]=useState(false);
 const [files,setFiles]=useState<Item[]>([]);
 useEffect(()=>{if(sent)setFiles([])},[sent]);
 const sending=useRef(false),alive=useRef(true);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[]);
 const target=uploadScope(bindingId,t.threadId,agentId,cardId);
 useEffect(()=>{
   if(resolved&&resolved===t.threadId){
     setFiles(prev=>prev.map(f=>rebindDraft(f,bindingId,t.threadId,agentId,cardId,resolved,()=>Crypto.randomUUID())));
   }
 },[resolved,t.threadId,bindingId,agentId,cardId]);
 const current=useRef({target,client,value,visible});
 current.current={target,client,value,visible};
 const active=()=>alive.current&&current.current.target===target&&current.current.client===client;
 const locked=busy||voice||t.sending;
 type Source='photo'|'camera'|'file';
 const pending=useRef<(()=>void)|null>(null);
 const choose=(kind:Source|(()=>void))=>{
   const run=typeof kind==='function'?kind:()=>void pick(kind);
   show(false);
   // iOS は表示中の Modal が閉じ終えるまで次の選択画面を出せない。
   if(Platform.OS==='ios')pending.current=run;
   else run();
 };
 const dismissed=()=>{
   const run=pending.current;
   pending.current=null;
   if(run&&active())run();
 };
 const pick=async(kind:Source)=>{
   try{
    if(files.length>=8){report("添付は8つまでです");return}
    let item;
    if(kind==='file'){
      const r=await Docs.getDocumentAsync({copyToCacheDirectory:true});
      if(r.canceled)return;
      item=r.assets[0];
    }else{
      if(kind==='camera'&&!(await Photos.requestCameraPermissionsAsync()).granted){report('設定からカメラを許可してください');return}
      const run=kind==='photo'?Photos.launchImageLibraryAsync:Photos.launchCameraAsync;
      const r=await run({mediaTypes:['images'],quality:0.8});
      if(r.canceled)return;
      item=r.assets[0];
    }
    const name=('name' in item?item.name:item.fileName)||'写真.jpg';
    const x={uri:item.uri,name:name.replace(/[\r\n]/g,' '),mime:item.mimeType||'application/octet-stream',key:Crypto.randomUUID()};
    if(active())setFiles(v=>v.length<8?[...v,x]:v);
   }catch{report('添付を開けませんでした')}
 };
 const submit=async()=>{
   if(sending.current||locked||blocked||!t.ready)return;
   sending.current=true;setBusy(true);
   try{
    const refs=[];
    for(const f of files){
      if(!client.putChatFile)throw new Error();
      if(!active())return;
      if(f.scope&&f.scope!==target){
        report('会話が切り替わりました。添付を選び直してください');
        return;
      }
      if(!f.id){
        f.scope=target;
        const file=new File(f.uri);
        if(!file.exists||file.size>3*1024*1024){report('添付は1つ3 MBまでです。ファイルをご確認ください');return}
        const base64=await file.base64();
        if(!active())return;
        f.id=await client.putChatFile(bindingId,{key:f.key,name:f.name,mime:f.mime,base64},{threadId:t.threadId,agentId,cardId});
      }
      refs.push(attachmentLine(f.name,f.id));
    }
    const body=[value.trim(),...refs].filter(Boolean).join('\n');
    if(!active())return;
    if(body.length>MAX_TEXT){report('本文と添付名を短くしてください');return}
    if(await send(body)){change('');setFiles([])}
   }catch{report('送信できませんでした。添付と下書きを残しました')}
   finally{setBusy(false);sending.current=false}
 };
 const off=locked||blocked||!t.ready||(!files.length&&(!value.trim()||disabled));
 const writing=focused&&!voice;
 // 上の会話が先に縮み、さらに狭い時は入力欄だけが縮む。送信ボタンは固定。
 // iOS で複数行を一括で貼ると contentSize が次の打鍵まで変わらないことがある。
 const lines=value.split('\n',5).length;
 const measured=value?Math.max(content,lines*21+20):46;
 const room=Math.max(46,screenHeight-tools-(files.length?attachments:0)-28);
 return <View style={{flexShrink:1,paddingHorizontal:10,paddingVertical:7,gap:5,borderTopWidth:1,borderColor:c.line,backgroundColor:c.screen}}>
  <Sheet visible={menu} onDismiss={dismissed} onClose={()=>{show(false);setLicense(false)}}>
    {license?<ScrollView style={{maxHeight:300}}><T selectable>{require('./speech-notices.json')}</T></ScrollView>:<>
    {extra?.map(x=><Opt key={x.label} label={x.label} note={x.note} selected={false} onPress={()=>choose(x.press)}/>)}
    <Opt label="写真" selected={false} onPress={()=>choose('photo')}/>
    <Opt label="ファイル" selected={false} onPress={()=>choose('file')}/>
    <Opt label="カメラで撮影" selected={false} onPress={()=>choose('camera')}/>
    <Opt label="音声認識のライセンス" selected={false} onPress={()=>setLicense(true)}/></>}
    <Btn label="閉じる" onPress={()=>{show(false);setLicense(false)}}/>
  </Sheet>
  {files.length?<ScrollView onLayout={e=>setAttachments(e.nativeEvent.layout.height)} style={{maxHeight:writing?52:100,flexGrow:0}} keyboardShouldPersistTaps="handled">{files.map(f=><Pressable key={f.key} disabled={locked} accessibilityRole="button" accessibilityLabel={f.name+'を外す'} onPress={()=>setFiles(v=>v.filter(x=>x!==f))} style={{minHeight:44,justifyContent:'center'}}><T style={{color:c.green}}>×　{f.name}</T></Pressable>)}</ScrollView>:null}

  <View style={{flexShrink:1,flexDirection:writing?'column':'row',alignItems:writing?'stretch':'center',gap:writing?5:2}}>
    <TextInput ref={input} multiline submitBehavior="newline" scrollEnabled editable={!locked} maxLength={MAX_TEXT}
      value={value} onChangeText={change} accessibilityLabel={placeholder} placeholder={placeholder} placeholderTextColor={c.sub}
      onFocus={()=>{setFocused(true);onEdit?.()}} onBlur={()=>{setFocused(false);expand(false)}}
      onContentSizeChange={e=>setContent(e.nativeEvent.contentSize.height)}
      style={{display:voice?'none':'flex',flexShrink:1,minWidth:0,minHeight:46,...(writing?
        {height:inputHeight(measured,room,expanded)}:{flex:1,maxHeight:100}),
        paddingHorizontal:12,paddingVertical:10,fontSize:17,textAlignVertical:'top',color:c.ink,backgroundColor:c.chip,borderRadius:16}}/>
    <View onLayout={e=>setTools(e.nativeEvent.layout.height)} style={{flexDirection:voice?'column':'row',alignItems:'center',gap:3,...(voice?{flex:1}:{})}}>
    <Pressable disabled={locked} onPress={()=>show(true)} accessibilityRole="button" accessibilityLabel={extra?'写真・ファイル・カメラを添付、タスク依頼と資料':'写真・ファイル・カメラを添付'} style={{display:voice?'none':'flex',width:44,minHeight:44,alignItems:'center',justifyContent:'center'}}><T style={{fontSize:24,color:c.green}}>＋</T></Pressable>
    {visible?<Voice draft={value} client={client} key={target} disabled={busy||t.sending} report={report} busy={speaking} onText={s=>{if(active()&&current.current.visible&&current.current.value===value)change(value+s)}}/>:null}
    {writing?<Pressable accessibilityRole="button" accessibilityState={{expanded}} onPress={()=>expand(v=>!v)}
      style={{minHeight:44,minWidth:52,alignItems:'center',justifyContent:'center'}}>
      <T weight="bold" style={{fontSize:15,color:c.green}}>{expanded?'縮小':'全画面'}</T>
    </Pressable>:null}
    {writing?<View style={{flex:1}}/>:null}
    {writing?<Pressable accessibilityRole="button" accessibilityLabel="キーボードを閉じる" onPress={()=>input.current?.blur()}
      style={{minHeight:44,minWidth:48,justifyContent:'center',alignItems:'center'}}><T style={{fontSize:14,color:c.sub}}>閉じる</T></Pressable>:null}
    <Pressable onPress={submit} disabled={off} accessibilityRole="button" accessibilityLabel="送る" style={{display:voice?'none':'flex',minWidth:writing?66:44,minHeight:44,borderRadius:22,justifyContent:'center',alignItems:'center',opacity:off?0.55:1,backgroundColor:c.action}}>
      <T weight="bold" style={{fontSize:writing?16:20,color:c.screen}}>{busy?'…':writing?'送信':'↑'}</T>
    </Pressable>
    </View>
  </View>
 </View>
}
