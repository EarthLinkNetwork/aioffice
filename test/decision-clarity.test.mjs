import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanBody } from '../plugins/mobile/src/brief.mjs';
import { questionsOf, questionsAnswerOf } from '../plugins/mobile/src/cards.mjs';
import { briefOf, isGuarded } from '../apps/mobile/src/card.ts';
import { toggle, missingOf, answerInputs } from '../apps/mobile/src/outside-questions.ts';
import { decisionFacts } from '../apps/mobile/src/screens/lifecycle.ts';
test('照合用の行だけを消し前後の説明を保持。旧端末の省略も対象',()=>{
 const raw='依頼内容\nmail-case: {\n"threadId":"a","other":{"n":"}"}}\n理由';
 assert.equal(cleanBody(raw),'依頼内容\n理由');
 assert.equal(briefOf({brief:{what:'依頼内容 mail-case: {"threadId":"ab…'}}).what,'依頼内容');
 assert.equal(cleanBody('本文の例 {"x":1}'),'本文の例 {"x":1}');
});
for (const size of [6,4]) test('排他項目 '+size+'択 全組合せ',()=>{
 const ids=[...Array(size-1).keys()].map(String).concat(size===6?'none':'not_started');
 const [q]=questionsOf({payload:{questions:[{id:'q',selectionMode:'multi',options:ids.map(id=>({id,label:id}))}]}});
 const meta={multi:true,items:[{...q,options:ids}]};
 for(let bits=0;bits<2**size;bits++){
  const sel=ids.filter((_,i)=>bits>>i&1),valid=sel.length>0&&!(sel.includes(ids.at(-1))&&sel.length>1);
  assert.equal(!missingOf([q],{q:{sel,free:''}}).length,valid);
  assert.equal(questionsAnswerOf(meta,{'sel:q':JSON.stringify(sel)}).ok,valid);
 }
 const p=toggle(toggle({},q,'0'),q,ids.at(-1));
 assert.deepEqual(p.q.sel,[ids.at(-1)]);
 assert.deepEqual(toggle(p,q,'1').q.sel,['1']);
});
test('任意の修正欄は修正時だけ送る',()=>{
 const qs=[{id:'choice',options:[{id:'edit'},{id:'skip'}]},{id:'note',options:[],allowFreeText:true,optional:true,when:{questionId:'choice',optionId:'edit'}}];
 const p={choice:{sel:['skip'],free:''}};
 assert.deepEqual(missingOf(qs,p),[]);
 assert.deepEqual(answerInputs(qs,{...p,note:{sel:[],free:'old'}}),{'sel:choice':'["skip"]'});
 const meta={multi:true,items:[{id:'choice',options:['edit','skip']},{...qs[1],free:'write'}]};
 assert.equal(questionsAnswerOf(meta,answerInputs(qs,p)).ok,true);
 assert.equal(questionsAnswerOf(meta,{...answerInputs(qs,p),'free:note':'old'}).ok,false);
});
test('正式承認を再確認し、判断基準と回答後を拾う',()=>{
 assert.ok(isGuarded({kind:'approval',risk:'internal'}));
 const f=decisionFacts({title:'選択',kind:'interaction',sections:[],options:[],actions:[],questions:[{text:'確認',help:'根拠：先方の依頼\n回答後：下書きのみ'}]});
 assert.equal(f.reason,'先方の依頼');assert.equal(f.next,'下書きのみ');
});
test('旧形式の全タブで表示情報だけを整形する。宛先・原文・送信文は変えない',async()=>{
 const {visibleCard}=await import('../apps/mobile/src/card.ts');
 const text='依頼\nmail-case: {"threadId":"internal"}';
 const c={kind:'interaction',title:text,summary:text,brief:{what:text},sections:[{kind:'body',text,fields:[{label:'詳細',value:text}]},{kind:'original',text},{kind:'outgoing',text}],questions:[{text,help:text,options:[]}]};
 const v=visibleCard(c);
 for(const s of [v.title,v.summary,v.brief.what,v.sections[0].text,v.sections[0].fields[0].value,v.questions[0].text,v.questions[0].help])assert.equal(s,'依頼');
 assert.equal(c.title,text);assert.equal(v.sections[1].text,text);assert.equal(v.sections[2].text,text);
});
test('別の質問の判断基準を混ぜない。メタデータから影響を推測しない',async()=>{
 const {consentScope}=await import('../apps/mobile/src/card.ts');
 const c={title:'規約への同意',risk:'internal',kind:'approval',summary:'契約書の閲覧と署名',actions:[],options:[],sections:[],questions:[{text:'A'},{text:'B',help:'回答後：保留'}]};
 assert.equal(decisionFacts(c).next,'');
 assert.equal(consentScope(c),false);
});
test('条件の親を自由回答に変えたら非表示の答えを破棄',async()=>{
 const {prune,setFree}=await import('../apps/mobile/src/outside-questions.ts');
 const qs=[{id:'p',allowFreeText:true,freeIsChoice:true},{id:'q',when:{questionId:'p',optionId:'yes'}}];
 const picks={p:{sel:['yes'],free:''},q:{sel:['yes'],free:''}};
 assert.equal(prune(qs,setFree(picks,qs[0],'本文')).q,undefined);
 assert.equal(questionsAnswerOf({multi:true,items:[{id:'q',options:[],optional:true}]},{}).ok,false);
});
