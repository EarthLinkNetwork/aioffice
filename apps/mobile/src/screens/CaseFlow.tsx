import {useReceipts} from '../tasks/ReceiptContext';
import {ConversationArea} from './ConversationArea';
import {Seg} from './Seg';
import {useEffect,useState} from 'react';
import {Platform,Pressable,RefreshControl,ScrollView,View} from 'react-native';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import {T,Btn} from '../ui';
import {useColors} from '../theme';
import {planView,lockedStep,timeLabel,type TItem} from '../tasks/logic';
import type {TasksNav} from './Tasks';

type Plan=NonNullable<ReturnType<typeof planView>>;
function mark(i:number,r:Plan['rows'][number],p:Plan){
  return r.done?'✓':p.sequential?String(i+1):'□';
}

export function CaseSummary({root,items,open,inline,onLong}:{onLong?:()=>void;inline?:boolean;root:TItem;items:TItem[];open:(x:TItem)=>void}){
  const c=useColors();
  const p=planView(root,items);
  if(!p) return null;
  const active=p.rows[p.current];
  const count=p.rows.length;
  const children=p.children;
  return <View style={{borderBottomWidth:1,borderColor:c.line,paddingBottom:10}}>
    <Pressable accessibilityRole="button" onPress={()=>open(root)} onLongPress={onLong}
    style={{paddingVertical:12,gap:11}}>
    <View style={{flexDirection:'row',alignItems:'center',gap:8}}>
      <T weight="bold" style={{flex:1,fontSize:16,lineHeight:24}}>{root.title}</T>
      <T style={{color:c.sub,fontSize:13}}>{p.done} / {count}</T>
    </View>
    {p.sequential?<View style={{flexDirection:'row',alignItems:'center'}}>
      {p.rows.map((r,i)=><View key={i} style={{flexDirection:'row',alignItems:'center',flex:i===count-1?0:1}}>
        <View style={{width:count>7?9:28,height:count>7?9:28,borderRadius:15,alignItems:'center',justifyContent:'center',backgroundColor:r.done?c.green:i===p.current?c.accent:c.chip}}>
          {count<=7?<T weight="bold" style={{fontSize:12,color:r.done||i===p.current?c.screen:c.sub}}>{mark(i,r,p)}</T>:null}
        </View>
        {i<count-1?<View style={{height:2,backgroundColor:r.done?c.green:c.line,flex:1}}/>:null}
      </View>)}
    </View>:null}
    <T style={{color:c.green,fontSize:15,lineHeight:23}}>{p.sequential?(active?.title??'完了を確認中'):'チェックリスト　残り '+(count-p.done)+' 項目'}　›</T>
    </Pressable>
    {!inline?children.map(t=><Pressable key={t.id} accessibilityRole="button" disabled={lockedStep(t,items)} onPress={()=>open(t)}
      style={{borderLeftWidth:2,borderColor:c.line,marginLeft:8,paddingLeft:14,flexDirection:'row',alignItems:'center',minHeight:48,gap:8}}>
      <T style={{fontSize:14,lineHeight:22,flex:1}}>{t.title}</T><T style={{color:c.sub}}>{lockedStep(t,items)?'前の工程待ち':'›'}</T>
    </Pressable>):null}
  </View>;
}

// 本人だけの確認メモ。保存するのは選んだ位置のみ。カードの回答は元の画面から行う。
function Checks({scope,labels}:{scope:string;labels:string[]}){
  const c=useColors();
  const [saved,setSaved]=useState<number[]>([]);
  const [key,setKey]=useState('');
  const count=labels.length;
  const [saving,busy]=useState(false);
  const [failed,fail]=useState(false);
  useEffect(()=>{
    let active=true;
    async function load(){
      const k='case.'+await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,scope);
      const raw=Platform.OS==='web'?localStorage.getItem(k):await SecureStore.getItemAsync(k);
      if(!active) return;
      const indexes=JSON.parse(raw??'[]');
      if(Array.isArray(indexes)) setSaved(Array.from({length:count},(_,i)=>i).filter(i=>indexes.includes(i)));
      setKey(k);
    }
    load().catch(()=>{if(active) fail(true)});
    return ()=>{active=false};
  },[scope,count]);
  async function toggle(i:number){
    if(!key||saving) return;
    busy(true);
    const next=saved.includes(i)?saved.filter(n=>n!==i):[...saved,i];
    try{
      const value=JSON.stringify(next);
      if(Platform.OS==='web') localStorage.setItem(key,value);
      else await SecureStore.setItemAsync(key,value);
      setSaved(next);fail(false);
    }catch{fail(true)}finally{busy(false)}
  }
  return <View style={{backgroundColor:c.tint,borderRadius:18,padding:16,gap:6}}>
    <T weight="bold" style={{color:c.green}}>チェックリスト　{saved.length} / {labels.length}</T>
    {labels.map((s,i)=><Pressable key={i} accessibilityRole="checkbox" accessibilityLabel={s} accessibilityState={{checked:saved.includes(i)}} disabled={!key||saving}
      onPress={()=>toggle(i)} style={{minHeight:48,flexDirection:'row',alignItems:'center',gap:12}}>
      <View style={{width:23,height:23,borderRadius:6,borderWidth:1,borderColor:c.green,backgroundColor:saved.includes(i)?c.green:c.card,alignItems:'center'}}>
        <T style={{color:c.screen}}>{saved.includes(i)?'✓':''}</T>
      </View><T style={{flex:1,fontSize:16}}>{s}</T>
    </Pressable>)}
    <T style={{fontSize:13,lineHeight:21,color:failed?c.urgent:c.sub}}>{failed?'確認の印を保存できません。':'この端末だけのメモです。回答や送信は行いません。'}</T>
  </View>;
}

export function CaseFlow({root,items,user,nav,refreshing,pull,details}:{root:TItem;items:TItem[];user:string;nav:TasksNav;refreshing:boolean;pull:()=>void;details:()=>void}){
  const c=useColors();
  const receipts=useReceipts();
  const [pane,setPane]=useState('now');
  const [preview,togglePreview]=useState(false);
  const p=planView(root,items);
  if(!p) return null;
  const active=p.rows[p.current];
  const target=active?.target;
  function open(t:TItem){
    if(t.work?.cardId && (!receipts.cardFor(t)||!nav.hasCard(t.work.cardId))){
      setPane('now'); receipts.refresh();
    } else if(t.work?.cardId) nav.openCard(t.work.cardId);
    else nav.openItem(t);
  }
  const checks=p.sequential?active?.checks:p.rows.filter(r=>!r.done&&!r.choices.length).map(r=>r.title);
  const scope=JSON.stringify([user,root.id,active?.issueId,target?.id,p.current,checks]);
  const files=[...(target?.detail?.files??[]),...(root.detail?.files??[])];
  const note=target?.detail?.note||target?.note||root.detail?.note||root.note;
  const issue=target?.work?.issueId??active?.issueId??root.work?.issueId;
  const demo=issue==='demo-review';
  const steps=<>
      <T style={{color:c.green}}>{p.done} / {p.rows.length} 完了</T>
      <View style={{backgroundColor:c.card,borderWidth:1,borderColor:c.line,borderRadius:20,paddingHorizontal:15}}>
        {p.rows.map((r,i)=>{
          const now=p.sequential && i===p.current;
          const muted=r.done||r.locked;
          return <Pressable key={i} accessibilityRole={r.target?'button':'text'} disabled={!r.target||r.locked} onPress={()=>r.target&&!r.locked&&open(r.target)}
            style={{minHeight:64,flexDirection:'row',alignItems:'center',gap:13}}>
            <View style={{width:30,alignSelf:'stretch',justifyContent:'center',alignItems:'center'}}>
              {p.sequential?<View style={{position:'absolute',top:i?0:'50%',bottom:i===p.rows.length-1?'50%':0,width:2,backgroundColor:c.line}}/>:null}
              <View style={{width:29,height:29,borderRadius:p.sequential?15:7,backgroundColor:r.done?c.green:now?c.accent:c.chip,alignItems:'center',justifyContent:'center'}}>
                <T weight="bold" style={{color:r.done||now?c.screen:c.sub}}>{mark(i,r,p)}</T>
              </View>
            </View>
            <View style={{flex:1,gap:4,paddingVertical:14,borderTopWidth:i?1:0,borderColor:c.line}}>
              <T weight="bold" style={{color:now?c.accent:muted?c.sub:c.ink,fontSize:16,lineHeight:24}}>{r.title}</T>
              {now||r.checks?.length?<T style={{color:c.sub,fontSize:13,lineHeight:20}}>{now?(r.target?'今ここ · '+(receipts.read(r.target)?.title??'進捗を確認中'):'今ここ · 進捗を確認中'):r.checks?.join('・')}</T>:null}
            </View>
            {r.target?<T style={{color:c.green}}>›</T>:null}
          </Pressable>;
        })}
      </View>

    {checks?.length?<Checks key={scope} scope={scope} labels={checks}/>:null}
    <Btn label="タスクの履歴を見る" onPress={details}/>
  </>;
  if(p.decision?.work?.cardId&&receipts.cardFor(p.decision)){
    const decision=nav.decision(p.decision.work.cardId,steps,root.title);
    if(decision)return <>{decision}</>;
  }
  const receipt=p.decision?receipts.read(p.decision):null;
  const waiting=!receipt&&p.sequential&&active&&!active.choices.length&&!p.remaining.length&&!checks?.length&&root.work?.state!=='failed';
  return <ConversationArea>
    <View style={{paddingHorizontal:16,paddingBottom:10}}>
      <Seg items={[[ 'now',p.sequential?'進み具合':'チェック'],['chat','会話履歴'],['steps',p.sequential?'全工程':'全項目'],['source','元の情報']]} value={pane} onPick={setPane}/>
    </View>
    <ScrollView key={pane} style={pane==='chat'?{display:'none'}:undefined} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull}/>} contentContainerStyle={{paddingHorizontal:21,paddingVertical:11,gap:18}}>
      <T weight="bold" style={{fontSize:20,lineHeight:30}}>{root.title}</T>
      {pane==='now'?<>
        {receipt?<View style={{gap:8}}>
          <T weight="bold" style={{color:c.accent}}>{receipt.title}</T><T>{receipt.help}</T>
          {p.decision?.work?.cardId&&receipts.cardFor(p.decision)&&nav.hasCard(p.decision.work.cardId)?<Btn label="作業結果を開く" onPress={()=>open(p.decision!)}/>:<Btn label="最新の状態を取得" onPress={receipts.refresh}/>}
        </View>:null}
        {active?<View style={{backgroundColor:c.card,borderRadius:20,padding:18,gap:10}}>
          <T style={{color:c.green,fontSize:14}}>{p.sequential?`工程 ${p.current+1} / ${p.rows.length}`:`${p.done} / ${p.rows.length} 完了`}</T>
          {p.sequential?<T weight="bold" style={{fontSize:19,lineHeight:28}}>{active.title}</T>:null}
          {target && p.sequential&&target.title!==active.title&&target.title!==root.title?<T style={{color:c.sub,lineHeight:23}}>{target.title}</T>:null}
          {waiting?<T weight="bold" style={{color:c.green,lineHeight:24}}>今は操作不要です。次の依頼をお待ちください。</T>:null}
          {active.owner?<T style={{color:c.sub}}>担当　{active.owner}</T>:null}
          {active.deadline?<T style={{color:c.accent}}>期限　{timeLabel(active.deadline)}（日本時間）</T>:null}
          {active.reason?<T style={{lineHeight:24}}>{active.reason}</T>:null}
          {active.material?<T style={{color:c.green,lineHeight:22}}>資料　{active.material}</T>:null}
          {p.sequential&&!target&&!receipt&&!active.choices.length?<><T style={{color:c.sub,lineHeight:22}}>この工程の完了はまだ確認できていません。</T>
            <T style={{color:c.green,lineHeight:22}}>{p.done} / {p.rows.length} 工程完了</T></>:null}
          {note&&note!==active.title&&note!==root.title?<T numberOfLines={3} style={{lineHeight:24}}>{note}</T>:null}
          {!p.sequential?p.rows.map((r,i)=>r.target?<Btn key={i} label={r.title+' ›'} onPress={()=>r.target&&open(r.target)}/>:null):null}
        </View>:<T>各工程の記録がそろいました。親タスクの結果は会社の記録で確認してください。</T>}
        {checks?.length?<Checks key={scope} scope={scope} labels={checks}/>:null}
        {p.rows.filter(r=>r.choices.length>1).map(r=><View key={r.issueId} style={{gap:10}}>
          <T weight="bold">{r.title} · 確認する項目を選んでください</T>
          {r.choices.map(t=><Btn key={t.id} label={t.title+'　›'} onPress={()=>open(t)}/>)}
        </View>)}
        {p.remaining.map(t=><Btn key={t.id} label={t.title+'　›'} onPress={()=>open(t)}/>)}
        {target?.work?.threadId?<Btn label="会話履歴" onPress={()=>nav.openThread(target.work!.threadId!)}/>:null}
      </>:null}
      {pane==='steps'?steps:null}
      {pane==='source'?<>
      {root.updatedAt&&Number.isFinite(Date.parse(root.updatedAt))?<T style={{color:c.sub}}>更新　{timeLabel(root.updatedAt)}</T>:null}
      {issue&&!demo&&!files.length&&!note?<Btn label="会社の元の仕事を開く" onPress={()=>nav.openIssue(issue)}/>:null}
      {files.length||note?<Pressable disabled={!issue} onPress={()=>demo?togglePreview(!preview):issue&&nav.openIssue(issue)} style={{backgroundColor:c.action,borderRadius:18,paddingTop:15,paddingHorizontal:15}}>
        <View style={{backgroundColor:c.card,borderTopLeftRadius:12,borderTopRightRadius:12,padding:16,gap:8}}>
          <T style={{color:c.green,fontSize:13}}>関連資料</T>
          {files.map((f,i)=><T key={i} weight="bold">{f.name}</T>)}
          {note?<T selectable style={{fontSize:15,lineHeight:25}}>{note}</T>:null}
          {demo?<T style={{color:c.green}}>{preview?'見本を閉じる':'見本の内容を開く　›'}</T>:issue?<T style={{color:c.green}}>元の課題を開く　›</T>:null}
          {demo&&preview?<T style={{lineHeight:24}}>第1条　契約期間{'\n'}第2条　契約金額{'\n'}第3条　支払条件</T>:null}
        </View>
      </Pressable>:null}
      <Btn label="コメント・履歴を見る" onPress={details}/>
      </>:null}
    </ScrollView>
    {pane==='now' && !receipt && (p.sequential?target||issue:!target&&issue)?<View style={{paddingHorizontal:18,paddingVertical:12,borderTopWidth:1,borderColor:c.line}}>
      <Btn variant="primary" style={{backgroundColor:c.action,borderColor:c.action,borderRadius:26,paddingVertical:14}} label={target?'作業の詳細を見る　→':'担当の記録と資料を見る　→'} onPress={()=>target?open(target):issue&&nav.openIssue(issue)}/>
    </View>:null}
    {nav.taskTalk(root,pane==='chat',()=>setPane('chat'))}
  </ConversationArea>;
}
