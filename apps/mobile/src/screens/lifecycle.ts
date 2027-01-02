import {readable, briefOf, isNotice, isCommonAction, type Card} from '../card.ts';
import {failureOf} from '../tasks/receipt.ts';
import {detailLayout} from '../layout.ts';
import {isWithAI, lockedStep, parentPending, planView, type TItem} from '../tasks/logic.ts';

export const isResult = (card: Card) => isNotice(card) || card.kind === 'report';
export const awaitingReceipt = (card:Card) => failureOf(card)?.label==='回答の反映を確認できません';
export const canAcknowledge = (card: Card) =>
  isResult(card) && !awaitingReceipt(card) && !!card.day?.trim() && !card.actions?.length && !card.options?.length && !card.questions?.length;

// 有効な回答先のない進捗や、すでに送信して照合中のものを再び回答として数えない。
export function canAnswer(card:Card) {
  if(isResult(card)||awaitingReceipt(card))return false;
  if(card.questions?.length)return true;
  if(card.kind==='decision'||card.kind==='interaction')return !!card.options?.length ||
    !!card.actions?.some(a=>!isCommonAction(a.id)||a.needsNote);
  return card.actions?.some(a=>a.id==='approve'||a.id==='reject')??false;
}

// 要点には届いた文だけを使う。本文の見出しは表示にだけ使い、状態や回答先の判定には使わない。
export function decisionFacts(card: Card) {
  const brief = briefOf(card);
  const lay = detailLayout(card);
  const supplied = card.sections.filter(s=>s.kind==='field'||s.kind==='body');
  const fields = [...lay.details,...supplied,
    ...supplied.flatMap(s=>s.fields?.map(f=>({label:f.label,text:f.value}))??[])];
  const body = card.sections.filter(s=>s.kind==='body').map(s=>s.text);
  const question=card.questions?.[0];
  const source = question ? [question.help||'',question.text] : [lay.ask,lay.premise,...body];
  const lines = source.flatMap(text=>readable(text).split('\n').map(s=>s.trim()));
  const field = (labels:string[]) => {
    for(const label of labels){
      const value = question ? undefined : fields.find(f=>f.label===label)?.text.trim();
      if(value)return readable(value);
      const line = lines.find(l=>l.startsWith(label+':')||l.startsWith(label+'：'));
      if(line)return line.slice(label.length+1).trim();
    }
    return '';
  };
  const norm=(s:string)=>s.replace(/\s+/g,'').replace(/。$/,'');
  const seen=new Set([norm(lay.ask),norm(card.title),'']);
  const unique = (s?:string) => {
    if(!s||seen.has(norm(s)))return '';
    seen.add(norm(s));
    return s.trim();
  };
  const reason=unique(field(['判断基準','選ぶ理由','推奨理由','判断の理由','今決める理由','根拠','選び方','理由']));
  const next=unique(field(['次の動き','回答後','次にすること','次の対応','選択後','回答の影響']));
  const now=field(['現在','今の状態','状況','現在地']) || (brief?.now?.startsWith('状態:')?'':brief?.now);
  const pickup=field(['集荷予定']);
  const what=field(['前提','何が起きたか','経緯']) || (pickup?'集荷予定　'+pickup:brief?.what);
  const context=[unique(what), unique(now)].filter(Boolean).join(' ')
    || (question?'':unique(lay.premise) || unique(body[0]&&readable(body[0])) || unique(brief?.history));
  return {context,reason,next};
}

export type CaseGroup = {
  root:TItem;
  children:TItem[];
  family:TItem[];
  requests:TItem[];
  section:'answer'|'waiting'|'mine';
};

// 同じ本人の一覧内で、同じプロジェクトの親だけをたどる。題名や担当名では束ねない。
export function caseGroups(items:TItem[], cardFor:(x:TItem)=>Card|null, accepted:(x:TItem)=>boolean=()=>false):CaseGroup[] {
  const byId=new Map(items.map(t=>[t.id,t]));
  const groups=new Map<TItem,TItem[]>();
  for(const item of items){
    let root=item;
    const seen=new Set<TItem>();
    while(root.parentId){
      seen.add(root);
      const parent=byId.get(root.parentId);
      if(!parent||seen.has(parent)||parent.projectId!==item.projectId)break;
      root=parent;
    }
    const children=groups.get(root)??[];
    if(root!==item)children.push(item);
    groups.set(root,children);
  }
  return [...groups].filter(([root,kids])=>!accepted(root)||kids.some(x=>!accepted(x))).map(([root,children])=>{
    const family=[root,...children];
    const plan=planView(root,family);
    const available=family.filter(x=>!accepted(x)&&!lockedStep(x,family)&&!parentPending(x,family));
    const requests=available.filter(x=>{
      if(!x.work?.cardId)return false;
      if(plan&&x!==root&&!plan.remaining.includes(x)&&!plan.rows.some(r=>r.choices.includes(x)))return false;
      const card=cardFor(x);
      return !!card&&canAnswer(card);
    });
    const mine=available.some(x=>{
      if(x.work?.state==='failed')return true;
      if(isWithAI(x)||x.status==='waiting')return false;
      if(x.work?.cardId){
        const card=cardFor(x);
        if(!card||awaitingReceipt(card))return false;
      }
      if(x.work?.plan&&x.work.state!=='review')return false;
      return x!==root||!children.length||!!x.dueDate;
    });
    return {root,family,children:children.filter(x=>!accepted(x)),requests,section:requests.length?'answer':mine?'mine':'waiting'};
  });
}

// 一覧に出すのは同じ親のうち今答えられる工程だけ。単独の質問・結果は残す。
type TaskState='loading'|'ready'|'none'|'failed';
function stepAvailability(state:TaskState) {
  if(state==='loading')return '作業の順番を確認しています';
  if(state==='failed')return '作業の順番を確認できません。もう一度読み込んでください。';
  return '';
}
export function inboxScope(items:TItem[],cards:Card[],state:TaskState='ready'){
  const locked=new Set<string>();
  for(const {root,children} of caseGroups(items,()=>null)){
    const family=[root,...children];
    for(const x of family){
      if(x.work?.cardId&&(lockedStep(x,family)||parentPending(x,family)))locked.add(x.work.cardId);
    }
  }
  // 端末と履歴の受付を除いたカードをここで一度だけ分ける。工程だけでは回答先にならない。
  const available=cards.filter(c=>isResult(c)||!locked.has(c.id));
  const answers:Card[]=[], updates:Card[]=[];
  const blocked=available.some(canAnswer)?stepAvailability(state):'';
  for(const card of available){
    if(!canAnswer(card))updates.push(card);
    else if(!blocked)answers.push(card);
  }
  return {
    answers,updates,blocked,
    work:items.filter(x=>x.work?.state==='review'&&(!x.work.cardId||!locked.has(x.work.cardId))),
    cards:available,
  };
}

export function stepMessage(state:TaskState,items:TItem[],card:Card){
  if(!canAnswer(card)||state==='none')return '';
  const status=stepAvailability(state);
  if(status)return status;
  return inboxScope(items,[card]).cards.length?'':'前の工程が終わってから回答できます。';
}
