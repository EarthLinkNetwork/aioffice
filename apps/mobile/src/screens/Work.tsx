import {useReceipts} from '../tasks/ReceiptContext';
import { caseGroups, decisionFacts, isResult, awaitingReceipt, type CaseGroup } from './lifecycle';
import {readable, type Card} from '../card';
import {detailLayout} from '../layout';
import {lockedStep,planView} from '../tasks/logic';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { T } from '../ui';
import { useColors } from '../theme';
import { addDays, dateLabel, dueText, eventWhen, isWithAI, overlay, personalWork, type MainDoc, type TItem } from '../tasks/logic';
import type { Tasks } from '../tasks/useTasks';
import type { TasksNav } from './Tasks';

export function Round({icon,label,press}:{icon:string; label:string; press:()=>void}) {
  const c = useColors();
  return <Pressable accessibilityLabel={label} accessibilityRole="button" onPress={press}
    style={{width:44,height:44,borderRadius:22,backgroundColor:c.chip,alignItems:'center',justifyContent:'center'}}>
    <T weight="bold" style={{fontSize:20,lineHeight:30}}>{icon}</T>
  </Pressable>;
}

export function WorkHeader({title,date,icon,label,press}:{title:string;date?:string;icon:string;label:string;press:()=>void}) {
  const c=useColors();
  return <View style={{paddingHorizontal:22,paddingTop:12,paddingBottom:10,flexDirection:'row',alignItems:'center',gap:date?7:12,flexWrap:'wrap'}}>
    <T weight="heavy" style={{fontSize:23,lineHeight:35,flexGrow:1,flexShrink:1}}>{title}</T>
    {date?<T style={{color:c.sub,fontSize:13}}>{dateLabel(date).replace('/','月').replace('（','日（')}</T>:null}
    <Round icon={icon} label={label} press={press}/>
  </View>;
}

export function workStatus(x:TItem){
  if(x.work?.state==='failed') return '停止中・要確認';
  if(x.work?.state==='review') return '作業結果の確認';
  if(isWithAI(x)) return (x.handoff?.agentName ?? 'AI')+(x.work?.state==='working'||x.handoff?.state==='claimed'?' が作業中':' の順番待ち');
  return x.status==='waiting'?'返事待ち':x.status==='doing'?'進行中':'';
}

function due(x:TItem,date:string){
  return x.dueDate===addDays(date,-1)?'昨日まで':dueText(x,date)?.text.replace('期日 ','');
}

function nearest(events:TItem[]){
  const sorted=events.filter(e=>!e.cancelled).sort((a,b)=>Date.parse(a.startsAt??'')-Date.parse(b.startsAt??''));
  return sorted.find(e=>e.allDay || Date.parse(e.endsAt??e.startsAt??'')>=Date.now());
}

export function DayList({m,tasks,nav,filter,add,quick}:{m:MainDoc;tasks:Tasks;nav:TasksNav;filter:string;add:()=>void;quick:(x:TItem)=>void}) {
  const c=useColors();
  const {cardFor,read}=useReceipts();
  const [expanded,toggle]=useState(false);
  const {date,events}=m.today;
  const flow=personalWork(m);
  const match=(x:TItem)=>x.title.toLowerCase().includes(filter.trim().toLowerCase());
  const groups=caseGroups(overlay(flow.all,tasks.pending),cardFor,x=>!!read(x)?.accepted)
    .filter(g=>match(g.root)||g.children.some(match));
  const next=nearest(events);
  const shownEvents=expanded||filter||!next?events.filter(match):[next];
  return <>
    {shownEvents.map(x=>{
      const [start,end]=eventWhen(x).split('〜');
      return <Pressable key={x.id+(x.occurrence??'')} accessibilityRole="button" onPress={()=>nav.openItem(x)} onLongPress={x.can.edit?()=>quick(x):undefined}
        style={{padding:18,backgroundColor:c.tint,borderRadius:20,flexDirection:'row',alignItems:'center',gap:15}}>
        <T weight="bold" style={{color:c.green,fontSize:20,lineHeight:29,maxWidth:'37%'}}>{start}</T>
        <View style={{flex:1,borderLeftWidth:1,borderColor:c.green,paddingLeft:15,gap:4}}>
          <T weight="bold" style={{color:c.green,fontSize:16,lineHeight:24}}>{readable(x.title)}</T>
          {end||x.location?<T style={{color:c.green,fontSize:13}}>{[end&&end+' まで',x.location].filter(Boolean).join('　')}</T>:null}
        </View><T style={{color:c.green}}>›</T>
      </Pressable>;
    })}
    {next&&!filter&&events.length>1?<Pressable accessibilityRole="button" onPress={()=>toggle(v=>!v)} style={{minHeight:44,justifyContent:'center'}}>
      <T style={{color:c.green}}>{expanded?'次の予定のみ表示':'今日の予定をすべて見る　'+events.length+'　⌄'}</T>
    </Pressable>:null}
    {(['answer','mine','waiting'] as const).map(section=>{
      const rows=groups.filter(g=>g.section===section);
      if(!rows.length&&section!=='mine')return null;
      const title={answer:'あなたが決めること',mine:'自分のタスク',waiting:'担当や相手の対応待ち'}[section];
      return <View key={section} style={{gap:10}}>
        <View style={{flexDirection:'row',alignItems:'center',gap:8,minHeight:44}}>
          <T weight="heavy" style={{flex:1,fontSize:16,lineHeight:25}}>{title}</T>
          <T style={{color:c.sub}}>{rows.length}件</T>
          {section==='mine'?<Round label="タスクか予定を足す" icon="＋" press={add}/>:null}
        </View>
        {!groups.length?<T style={{color:c.sub}}>{filter?'一致するタスクはありません':'自分の未完了はありません'}</T>:null}
        {rows.map(g=><CaseTile key={g.root.id} group={g} date={date} open={nav.openItem}
          quick={quick} error={x=>tasks.denied.find(e=>e.itemId===x.id)?.message}/>)}
      </View>;
    })}
    {m.workFailed?<Pressable accessibilityRole="button" style={{paddingVertical:12}} onPress={()=>tasks.reload()}>
      <T style={{color:c.accent}}>依頼の反映を確認できません。もう一度読み込む ›</T>
    </Pressable>:null}
  </>;
}

function CaseTile({group,date,open,quick,error,brief=false}:{group:CaseGroup;date:string;open:(x:TItem)=>void;
  quick?:(x:TItem)=>void;error?:(x:TItem)=>string|undefined;brief?:boolean}){
  const c=useColors();
  const {read,cardFor}=useReceipts();
  const {root,children,requests,section}=group;
  const family=group.family;
  const p=planView(root,family);
  const active=p?.rows[p.current];
  const target=active?.target;
  const current=requests[0]??(target&&!read(target)?.accepted?target:null)??children.find(x=>x.work?.state==='failed')??children.find(x=>read(x)&&!lockedStep(x,family))??root;
  const state=read(current)?.accepted?null:read(current);
  const card=cardFor(current);
  const answer=section==='answer';
  const tone=answer||current.work?.state==='failed'?c.accent:c.green;
  const label=answer?(state?.failed?state.title:'判断が必要'):state?.title||workStatus(current)||(
    section==='waiting'?'担当や相手の対応待ち':'自分の作業');
  const agent=card?.from||current.handoff?.agentName||root.handoff?.agentName;
  const facts=card?decisionFacts(card):null;
  const question=card&&answer?detailLayout(card).ask:'';
  const context=state?.accepted||state?.sending||state?.uncertain?state.help:facts?.context||(!state?readable(current.note||''):'');
  const progress=root.progress;
  const caption=p?.sequential&&active?(p.current+1)+'　'+active.title:p&&!p.sequential?'チェックリスト　残り '+(p.rows.length-p.done)+'項目':'';
  const [expanded,toggle]=useState(false);
  const long=(x:TItem)=>quick&&(x.can.status||x.can.edit)?()=>quick(x):undefined;
  const message=family.map(x=>error?.(x)).find(Boolean);
  return <View style={{backgroundColor:c.card,borderRadius:18,borderWidth:1,borderColor:c.line,paddingHorizontal:15}}>
    <Pressable accessibilityRole="button" onPress={()=>open(root)} onLongPress={long(root)} style={{paddingVertical:14,gap:9}}>
      <View style={{flexDirection:'row',alignItems:'center',gap:8,flexWrap:'wrap'}}>
        <T weight="bold" style={{color:tone,fontSize:13,flexGrow:1}}>{label}</T>
        <T style={{fontSize:13,color:c.sub,flexShrink:1}}>{agent&&!label.includes(agent)?agent+'　':''}›</T>
      </View>
      <T weight="heavy" style={{fontSize:18,lineHeight:27}}>{readable(root.title)}</T>
      {context&&context!==root.title&&context!==question?<T numberOfLines={3} style={{fontSize:15,lineHeight:23}}>{context}</T>:null}
      {question&&question!==root.title&&question!==active?.title?<T weight="bold" numberOfLines={3} style={{lineHeight:23}}>{question}</T>:null}
      {!brief&&p?<View accessibilityLabel={p.done+' / '+p.rows.length+' 完了'} style={{flexDirection:'row',gap:4}}>
        {p.rows.map((r,i)=><View key={i} style={{flex:1,height:5,borderRadius:3,backgroundColor:r.done?c.green:p.sequential&&i===p.current?c.accent:c.line}}/>)}
      </View>:!brief&&progress?.total?<T style={{color:c.sub}}>{progress.done} / {progress.total} 完了{progress.done===progress.total && !root.completedAt?"・親の完了条件を確認":""}</T>:null}
      {caption&&!brief&&!state?.accepted?<T weight="bold" style={{borderLeftWidth:2,borderColor:c.line,paddingLeft:10,lineHeight:22}}>{caption}</T>:null}
      {(root as TItem&{sent?:boolean}).sent?<T style={{color:c.green}}>送りました</T>:null}
      {due(root,date)?<T style={{color:root.dueDate&&root.dueDate<date?c.accent:c.sub}}>{due(root,date)}</T>:null}
      {message?<T style={{color:c.urgent}}>{message}</T>:null}
      {answer&&!requests.some(x=>x!==root)&&<T weight="bold" style={{color:tone}}>回答する　›</T>}
    </Pressable>
    {requests.filter(x=>x!==root).map(x=><Pressable key={x.id} accessibilityRole="button"
      onPress={()=>open(root.work?.plan&&p?.decision===x?root:x)} onLongPress={long(x)} style={{minHeight:44,justifyContent:'center'}}>
      <T weight="bold" style={{color:tone}}>{requests.length>1?x.title+'　':''}回答する　›</T>
    </Pressable>)}
    {!brief&&children.some(x=>!requests.includes(x))?<Pressable accessibilityRole="button" accessibilityState={{expanded}} onPress={()=>toggle(v=>!v)} style={{minHeight:44,justifyContent:'center',borderTopWidth:1,borderColor:c.line}}>
      <T style={{color:c.sub}}>子タスク {children.length}件　{expanded?'閉じる ⌃':'見る ⌄'}</T>
    </Pressable>:null}
    {!brief&&expanded?children.filter(x=>!requests.includes(x)).map(x=>{
      const locked=lockedStep(x,family);
      return <Pressable accessibilityRole="button" disabled={locked} key={x.id} onPress={()=>open(x)} onLongPress={long(x)}
        style={{minHeight:48,paddingVertical:8,gap:5,borderLeftWidth:2,borderColor:c.line,paddingLeft:12}}>
        <T weight="bold">{readable(x.title)}</T>
        <T style={{color:c.sub}}>{locked?'前の工程待ち':[read(x)?.title||workStatus(x),due(x,date),'›'].filter(Boolean).join('　')}</T>
      </Pressable>;
    }):null}
  </View>;
}

export function Briefing({m,open,review,cards=[],openCard,openHistory}:{m:MainDoc;open:(x:TItem)=>void;review:(x:TItem)=>void;cards?:Card[];openCard?:(id:string)=>void;openHistory?:()=>void}){
  const c=useColors();
  const {cardFor,history,read}=useReceipts();
  const flow=personalWork(m);
  const next=nearest(m.today.events);
  const groups=caseGroups(flow.all,cardFor,x=>!!read(x)?.accepted);
  const linked=new Set(flow.all.map(x=>cardFor(x)?.id));
  const extra=cards.filter(x=>!isResult(x)&&!awaitingReceipt(x)&&!linked.has(x.id));
  const checking=cards.filter(x=>awaitingReceipt(x)&&!linked.has(x.id));
  const count=groups.filter(g=>g.section==='answer').length+extra.length;
  const waiting=groups.filter(g=>g.section==='waiting');
  const focus=groups.filter(g=>g.section==='answer'||[g.root,...g.children].some(x=>flow.late.includes(x)||flow.review.includes(x))&&g.section==='mine');
  return <View style={{gap:14,paddingBottom:10}}>
    <T weight="heavy" style={{fontSize:21,lineHeight:32}}>{count?`いま決めるのは${count}件です`:m.workFailed?'依頼の状況を確認できません':'いま回答が必要な依頼はありません'}</T>
    {waiting.length?<T style={{lineHeight:24}}>{waiting.length}件は担当や相手の対応待ちです。</T>:null}
    {focus.map(g=><CaseTile key={g.root.id} group={g} date={m.today.date} open={x=>cardFor(x)?review(x):open(x)} brief/>)}
    {extra.map(x=><Pressable key={x.id} accessibilityRole="button" disabled={!openCard} onPress={()=>openCard?.(x.id)}
      style={{backgroundColor:c.card,borderRadius:18,borderWidth:1,borderColor:c.line,padding:16,gap:9}}>
      <T weight="bold" style={{color:c.accent}}>回答をお願いします　{x.from}</T>
      <T weight="heavy" style={{fontSize:18,lineHeight:27}}>{detailLayout(x).ask||x.title}</T>
      <T numberOfLines={3} style={{lineHeight:23}}>{decisionFacts(x).context}</T>
      <T weight="bold" style={{color:c.accent}}>回答する　›</T>
    </Pressable>)}
    {checking.map(x=><Pressable key={x.id} accessibilityRole="button" disabled={!openCard} onPress={()=>openCard?.(x.id)} style={{paddingVertical:12}}>
      <T style={{color:c.accent}}>受付を確認中　{x.title} ›</T>
    </Pressable>)}
    {openHistory?<Pressable accessibilityRole="button" onPress={openHistory} style={{padding:15,gap:8,borderRadius:18,backgroundColor:c.card}}>
      {history.length?<><T weight="bold">この端末の受付記録　{history.length}件</T><T style={{lineHeight:22}}>担当の作業結果は受信箱で確認できます。</T></>:null}
      <T weight="bold" style={{color:c.green}}>回答の履歴を見る　›</T>
    </Pressable>:null}
    {next?<Pressable accessibilityRole="button" onPress={()=>open(next)}><T style={{fontSize:16,lineHeight:28}}>{eventWhen(next)}　{next.title} ›</T></Pressable>:null}
    {waiting.map(g=><Pressable key={g.root.id} accessibilityRole="button" onPress={()=>open(g.root)} style={{minHeight:44,justifyContent:'center'}}><T style={{color:c.green}}>{readable(g.root.title)}　›</T></Pressable>)}
  </View>;
}
