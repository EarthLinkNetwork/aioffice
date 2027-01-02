import test from 'node:test';
import assert from 'node:assert/strict';
import {receipt,activeTasks,visibleCards} from '../apps/mobile/src/tasks/receipt.ts';
import {batchBody} from '../plugins/mobile/src/ai-judge.mjs';
import {judgeCard} from '../plugins/card-judge.mjs';
import {caseText} from '../packages/aioffice/launcher/lib/case-format.mjs';

const row={bindingId:'self',id:'q',requestVersion:'1',state:'accepted'};
const x={id:'child',parentId:'parent',work:{state:'review',cardId:'q',requestVersion:'1'}};
const parent={id:'parent',work:{state:'todo',plan:{steps:[]}}};
const other={id:'other',work:{state:'review',cardId:'z',requestVersion:'1'}};
const family=[parent,x,other];
const current=(entry,cards=[])=>activeTasks(family,t=>receipt(t,cards,[entry],'self'));
test('受付直後の古い同期、再取得、他の担当、再発行と失敗',()=>{
 for(const state of ['accepted','confirmed','seen'])assert.deepEqual(current({...row,state}),[parent,other]);
 for(const state of ['uncertain','sending'])assert.deepEqual(current({...row,state}),family);
 assert.deepEqual(current({...row,bindingId:'different'}),family);
 assert.deepEqual(current({...row,requestVersion:'2'}),family);
 const newer={id:'q',bindingId:'self',requestVersion:'2'};
 const updated={...x,work:{...x.work,requestVersion:'2'}};
 assert.deepEqual(visibleCards([newer],[row]),[newer]);
 assert.deepEqual(activeTasks([x,updated],t=>receipt(t,[newer],[row],'self')),[updated]);
 assert.deepEqual(current(row,[{id:'q',bindingId:'self',requestVersion:'1',failureAt:42,sections:[{kind:'caution',label:'回答の反映に失敗しました',text:'失敗'}]}]),family);
 assert.deepEqual(current(row),[parent,other]);
});
test('既決方針の文案採否と影響調査への丸投げを戻す。正式な送信承認は保持',()=>{
 const view={form:'question',title:'通知',ask:'返信下書きをどうしますか？',premise:'方針は継続すると回答済み。送信の正式承認はこの後に別途確認します。',options:[{label:'下書き採用'},{label:'修正希望'},{label:'見送り'}]};
 const flagged=v=>judgeCard(v).fails.some(f=>f.detail.includes('判断の前提'));
 assert.equal(flagged(view),true);
 assert.equal(flagged({...view,form:'approval',external:true}),false);
 assert.equal(flagged({...view,premise:'未回答のため、選択をお願いします。'}),false);
 assert.equal(flagged({...view,ask:'継続準備と影響調査のどちらに進めますか？',premise:'期限までに方針を選ぶ必要があります。',options:[{label:'継続準備'},{label:'影響調査'}]}),true);
});
test('担当の標準文と配信時に組み立てる審査文の両方に判断条件が届く',()=>{
 for(const [lang,words] of [['ja',['既回答','送信済み','項目ごと','現在の状態','宛先']],['en',['prior answers','sent mail','each item','current state','recipient']]]){
  for(const t of [caseText(lang),batchBody({cards:[],lang,nonce:'test'})]) for(const word of words)assert.ok(t.includes(word),word);
 }
});

import {interactionToCard,questionsAnswerOf} from '../plugins/mobile/src/cards.mjs';
import {viewOf} from '../plugins/mobile/src/judge-view.mjs';
import {toggle,answerInputs,missingOf,setFree} from '../apps/mobile/src/outside-questions.ts';
test('独立した4点は項目単位で選び直せて、修正文はその項目にしか届かない',()=>{
 const topics=['受付経路','公開先','利用料','利用範囲'];
 const input=topics.map((topic,i)=>({id:'q'+i,prompt:topic+'の確認文をどうしますか',required:true,selectionMode:'single',options:[
  {id:'include',label:'含める'},{id:'omit',label:'省く'},{id:'revise',label:'修正文',freeText:true}
 ]}));
 const card=interactionToCard({kind:'ask_user_questions',id:'parts',payload:{questions:input}});
 const qs=card.questions;
 assert.equal(qs.length,4);
 for(let code=0;code<256;code++){
  let picks={},complete=true;
  const expected=[];
  qs.forEach((q,i)=>{
   const v=(code>>(2*i))&3;
   if(v===3){complete=false;return}
   const label='修正'+i;
   picks=v===2?setFree(picks,q,label):toggle(picks,q,q.options[v].id);
   expected.push({questionId:'q'+i,optionIds:[['include','omit','revise'][v]],...(v===2?{otherText:label}:{})});
  });
  assert.equal(missingOf(qs,picks).length===0,complete);
  const result=questionsAnswerOf(card.question,answerInputs(qs,picks));
  assert.equal(result.ok,complete);
  if(complete)assert.deepEqual(result.answers,expected);
 }
});
test('生成した質問を実際の審査形式にしてから、二度目の採否を落とす',()=>{
 const card=interactionToCard({kind:'ask_user_questions',id:'draft',title:'返信下書きの扱い',payload:{questions:[{
 id:'reply',selectionMode:'single',prompt:'返信下書きをどうしますか？',helpText:'本人は継続すると回答済みです。ここでは採否を確認してから、改めて正式な送信承認を求めます。',options:[{id:'ok',label:'下書き採用'},{id:'edit',label:'修正希望'}]}]}});
 const v=viewOf({card,kind:'interaction',id:'draft'});
 assert.equal(v.form,'question');
 assert.ok(judgeCard(v).fails.some(f=>f.detail.includes('判断の前提')));
});

import {normalizeVerdict} from '../plugins/mobile/src/ai-judge.mjs';
import {caseGroups} from '../apps/mobile/src/screens/lifecycle.ts';
test('受付済みの中間行は見せず、孫は引き続き最初の工程を待つ',()=>{
 const root={...parent,work:{state:'todo',plan:{mode:'flow',steps:[{title:'先',issueId:'a'},{title:'後',issueId:'b'}]}}};
 const first={...other,parentId:root.id,work:{...other.work,issueId:'a'}};
 const later={...other,id:'later',parentId:x.id,work:{...other.work,cardId:'b',issueId:'b'}};
 const accepted=t=>!!receipt(t,[],[row],'self')?.accepted;
 const lookup=t=>t.work.cardId?{id:t.work.cardId,kind:'interaction',sections:[],options:[{id:'ok',label:'進める'}],actions:[{id:'ok',label:'進める'}]}:null;
 const groups=caseGroups([root,x,first,later],lookup,accepted);
 assert.equal(groups.length,1);
 assert.deepEqual(groups[0].requests,[first]);
 assert.deepEqual(groups[0].children,[first,later]);
 assert.deepEqual(caseGroups([x],lookup,accepted),[]);
});
test('変更点のある文案を機械で落とさず、判断し直す必要性を審査に回す',()=>{
 const v={form:'question',title:'納期の返信案',ask:'この返信案をどうしますか？',premise:'以前の納期は回答済み。その後先方の希望日が変更になったため新たな候補日を提示します。',options:[{label:'採用'},{label:'修正'}]};
 assert.equal(judgeCard(v).fails.some(f=>f.detail.includes('既回答')),false);
});
test('問い自体の作り直しは、許可依頼でも補足で通さない',()=>{
 const v={verdict:'return',kind:'missing',reason:'送付の有無から確認',fact:'既に送付済み',rewrite:true};
 assert.equal(normalizeVerdict(v,{permission:true}).verdict,'return');
 for(const lang of ['en','ja'])assert.match(batchBody({cards:[],lang,nonce:'check'}),/rewrite/);
});

test('連問の共通説明・項目の原文・選ぶ効果は画面と配信審査の双方に残る',()=>{
 for(const lang of ['ja','en']){
  for(const field of ['prompt','summary','helpText','description','freeText','selectionMode'])assert.ok(caseText(lang).includes(field),lang+' '+field);
 }
 const context='4月3日 14時の企画会議。依頼元は企画担当。窓口の営業から取引先に返す案の編集だけです。送信しません。修正欄の入力で差し替えます。';
 const questions=['費用','期限','対象','利用方法'].map((name,i)=>({
  id:'part'+i,prompt:'提供案の'+name+'の文を含めますか？',helpText:(i===0?context+'\n':'')+'提案文「'+name+'を明記してください」',
  required:true,selectionMode:'single',options:[{id:'keep',label:'含める',description:name+'の原文を残す'},{id:'skip',label:'省く',description:name+'を依頼から除く'},{id:'edit',label:'修正する',freeText:true,description:name+'の差し替え全文を入力'}]
 }));
 const c=interactionToCard({kind:'ask_user_questions',id:'draft',title:'提供案の編集',payload:{questions}});
 const view=viewOf({kind:'interaction',card:c,id:'draft'});
 const body=batchBody({cards:[{view,n:1}],lang:'ja',nonce:'test'});
 for(const s of [c.questions.map(q=>q.help).join('\n'),body])assert.equal(s.split(context).length,2);
 for(const [i,q]of c.questions.entries()){
  assert.equal(q.help,questions[i].helpText);
  assert.ok(body.includes(q.help.split('\n').at(-1)));
  assert.equal(q.options.length,2);
  assert.ok(q.allowFreeText&&view.questions[i].freeText&&q.freeIsChoice);
  assert.equal(q.freePlaceholder,questions[i].options[2].description);
  const picks=c.questions.reduce((p,r,j)=>i===j?setFree(p,r,'新しい文'+i):toggle(p,r,'keep'),{});
  const result=questionsAnswerOf(c.question,answerInputs(c.questions,picks));
  assert.deepEqual(result.answers,questions.map((r,j)=>({questionId:r.id,optionIds:[i===j?'edit':'keep'],...(i===j?{otherText:'新しい文'+i}:{})})));
  for(const [j,o]of q.options.entries()){
   assert.equal(o.description,questions[i].options[j].description);
   assert.equal(view.questions[i].options[j].effect,o.description);
   assert.ok(body.includes(o.description));
  }
 }
});
