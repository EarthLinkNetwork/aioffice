import type {Card} from '../card';
import type {TItem} from './logic';
import type {ResolvedCard} from '../notify/client';

export type Entry={
  bindingId:string; id:string; requestVersion:string; decidedAt:string; title:string; decision:string;
  agentName?:string; decidedByName?:string; failureAt?:number; state:'sending'|'uncertain'|'accepted'|'confirmed'|'seen';
};

// 移行前のカードに限り、端末内で内容の違いを判別する。本文や入力値は保存しない。
export function versionOf(c:Card) {
  if(c.requestVersion)return c.requestVersion;
  let hash=0;
  for(const ch of JSON.stringify([c.kind,c.title,c.summary,c.sections,c.options,c.questions,c.actions,c.day,c.createdAt]))
    hash=Math.imul(31,hash)+ch.charCodeAt(0)|0;
  return 'legacy-'+hash;
}
const same=(row:Entry,c:Card)=>row.bindingId===c.bindingId && row.id===c.id && row.requestVersion===versionOf(c);
export function entryFor(c:Card,action:string,inputs:Record<string,string>={},at=new Date().toISOString()):Entry {
  const chosen=c.questions?.flatMap(q=>{
    try {
      const ids=JSON.parse(inputs['sel:'+q.id]??'[]');
      return Array.isArray(ids)?q.options.filter(o=>ids.includes(o.id)).map(o=>o.label):[];
    } catch { return []; }
  });
  const label=chosen?.join('、')||c.actions.find(x=>x.id===action)?.label||'回答';
  return {id:c.id,bindingId:c.bindingId??'',requestVersion:versionOf(c),failureAt:c.failureAt,
    state:'sending',decidedAt:at,title:c.title.slice(0,500),decision:label.slice(0,5000)};
}
export function restore(raw:string|null,bindingId:string):Entry[] {
  const rows=JSON.parse(raw??'[]');
  if(!Array.isArray(rows))return [];
  return rows.filter(r=>r?.bindingId===bindingId && typeof r.id==='string' && typeof r.requestVersion==='string' &&
    typeof r.title==='string' && typeof r.decision==='string' && Number.isFinite(Date.parse(r.decidedAt)) &&
    ['sending','uncertain','accepted','confirmed','seen'].includes(r.state))
    .map(r=>r.state==='sending'?{...r,state:'uncertain'}:r);
}
export function localHistory(rows:Entry[]):ResolvedCard[] {
  // 履歴を開いたまま照合が終わっても行を消さない。サーバーの同じ版が表示済みなら mergePage が優先する。
  const history:ResolvedCard[]=[];
  for(const r of rows){
    if(r.state==='sending'||r.state==='uncertain')continue;
    const confirmed=r.state==='confirmed';
    history.push({
      id:r.id,bindingId:r.bindingId,requestVersion:r.requestVersion,title:r.title,
      ...(r.state==='confirmed'?{}:{local:r.state}),
      decision:confirmed?r.decision:r.state==='seen'?'確認済み':'受付済み · '+r.decision,
      decidedBy:'human',decidedAt:r.decidedAt,decidedByName:confirmed?r.decidedByName||'':'自分',agentName:r.agentName||'',
    });
  }
  return history;
}

export const failureOf = (card:Card) => card.sections?.find(s =>
  s.kind==='caution' && (s.label==='回答の反映に失敗しました'||s.label==='回答の反映を確認できません'));

const isNewFailure=(c:Card,row:Entry)=>row.state!=='confirmed'&&!!failureOf(c)&&(!c.failureAt||c.failureAt!==row.failureAt);
export function reconcile(rows:Entry[],cards:Card[],history:ResolvedCard[],office:string):Entry[] {
  const next=rows.filter(r=>r.bindingId===office && !cards.some(c=>same(r,c)&&isNewFailure(c,r)));
  for(const x of history){
    const version=x.requestVersion??x.ref?.match(/^answer:([a-f0-9]{32})$/)?.[1];
    if(!version||x.bindingId!==office||x.decidedBy!=='human'||x.local)continue;
    const i=next.findIndex(r=>r.id===x.id&&r.requestVersion===version);
    if(i>=0)next.splice(i,1);
    next.push({id:x.id,bindingId:office,title:x.title,decision:x.decision,decidedAt:x.decidedAt,requestVersion:version,state:'confirmed',
      decidedByName:x.decidedByName,agentName:x.agentName});
  }
  return next;
}
export function visibleCards(cards:Card[],rows:Entry[]):Card[] {
  return cards.flatMap(c=>{
    const row=rows.find(r=>same(r,c));
    if(!row||row.state==='sending'||isNewFailure(c,row))return [c];
    if(row.state==='uncertain')return [{...c,sections:[{kind:'caution',label:'回答の反映を確認できません',
      text:'受付を照合しています。元の仕事で状況をご確認ください。'},...c.sections]}];
    return [];
  });
}
export function cardFor(x:TItem,cards:Card[],office?:string|null){
  const w=x.work;
  const rows=cards.filter(c=>c.id===w?.cardId && (!office||!c.bindingId||c.bindingId===office)
    && (!w.requestVersion||!c.requestVersion||w.requestVersion===c.requestVersion));
  return rows.length===1?rows[0]:null;
}
// カードを見失っただけでは「回答した」とも「未回答」とも決められない。
export function receipt(x:TItem, cards:Card[], marks:Entry[]|boolean, office?:string|null) {
  const w=x.work;
  if(w?.state!=='review'||x.archived||x.status==='done'||x.status==='cancelled') return null;
  if(!w.cardId) return {title:'作業結果の確認',help:'担当の作業内容を確認してください。'};
  const card=cardFor(x,cards,office);
  const row=Array.isArray(marks)?marks.find(r=>r.bindingId===office && r.id===w.cardId &&
    (card?same(r,card):w.requestVersion===r.requestVersion)):null;
  if(row && (!card||!isNewFailure(card,row))){
    if(row.state==='uncertain')return {uncertain:true,title:'受付を確認中',help:'担当への反映を照合しています。再送はお待ちください。'};
    if(row.state!=='sending')return {accepted:true,title:row.state==='seen'?'確認済み':row.state==='confirmed'?'回答済み':'回答を受け付けました',
      help:row.state==='seen'?'お知らせを確認しました。':'選択と時刻は回答履歴で確認できます。担当の作業結果は別に届きます。'};
  }
  if(marks===true||row?.state==='sending')return {sending:true,title:'回答送信中',help:'回答を送っています。'};
  if(card){
    const failed=failureOf(card);
    if(failed)return {title:failed.label,help:failed.text,failed:true};
    if(card.kind==='notice'||card.kind==='report')return {title:'作業結果の確認',help:'届いた結果を確認してください。',result:true};
    return {title:'あなたの回答待ち',help:'依頼の内容を確認して回答してください。'};
  }
  return {title:'反映状況を確認中',help:'回答の反映をまだ確認できません。最新の状態を取得するか、元の仕事で状況をご確認ください。'};
}

// 受付は同じ会社・依頼・版の本人の作業だけを取り除く。親や別工程を一緒に閉じない。
export function activeTasks<T extends TItem>(items:T[], read:(x:TItem)=>ReturnType<typeof receipt>):T[]{
  return items.filter(x=>!read(x)?.accepted);
}
