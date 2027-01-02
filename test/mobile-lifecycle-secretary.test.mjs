import test from 'node:test';
import assert from 'node:assert/strict';
import {createFakeClient} from '../apps/mobile/src/notify/fake.ts';
import {entryFor,localHistory,visibleCards} from '../apps/mobile/src/tasks/receipt.ts';
import {receiptStore} from '../apps/mobile/src/tasks/receiptStore.ts';
import {inboxScope} from '../apps/mobile/src/screens/lifecycle.ts';
import * as measurements from '../apps/mobile/src/screens/coveredHeight.ts';

const office='o1';
const task=(id,cardId)=>({id,projectId:'p',work:{state:'review',cardId}});
const demo=()=>createFakeClient({demo:true,history:true});
const ids=rows=>rows.map(c=>c.id);

test('カードが消えた後に版のない古いタスクだけが残っても、秘書と受信箱に復活しない',async()=>{
 const client=demo(), cards=await client.listCards(office);
 const c=cards.find(x=>x.id==='contract-demo');
 const work=[task('t',c.id),task('t2'),{...task('w'),status:'waiting',work:{state:'working'}}];
 let saved=null;
 const open=()=>receiptStore(office,{read:async()=>saved,write:async x=>{saved=x}},assert.fail);
 const book=open();
 await book.ready();
 const pending=rows=>inboxScope(work,visibleCards(rows,book.snapshot())).answers;
 assert.deepEqual(ids(pending([c])),[c.id]);
 assert.ok((await book.submit(entryFor(c,'compare'),()=>client.act(c,'compare'))).ok);
 assert.deepEqual(pending([c]),[]);
 assert.deepEqual(pending([]),[]);
 assert.equal(localHistory(book.snapshot())[0].decision,'受付済み · 変更点をまとめてもらう');
 const reopened=open();
 await reopened.ready();
 reopened.sync(cards,null);
 assert.ok(!ids(inboxScope(work,visibleCards(cards,reopened.snapshot())).answers).includes(c.id));
 assert.ok(!ids(pending(await client.listCards(office))).includes(c.id));
 assert.ok((await client.listResolved(office)).cards.some(x=>x.title===c.title&&x.decision===c.actions[0].label));
});

test('受付照合中・結果・操作のない通知を要対応と分け、新しい版と失敗は残す',async()=>{
 const c={...(await demo().listCards(office))[0],requestVersion:'v1'};
 const row={...entryFor(c,'approve'),state:'accepted'};
 const newer={...c,requestVersion:'v2'};
 const other={...c,id:'other'};
 const results=[{...c,id:'n',kind:'notice'},{...c,id:'r',kind:'report'},
  {...c,id:'missing',actions:[]},{...c,id:'waiting',sections:[{kind:'caution',label:'回答の反映を確認できません'}]}];
 const view=inboxScope([],visibleCards([c,newer,other,...results],[row]));
 assert.deepEqual(ids(view.answers),[newer.id,other.id]);
 assert.deepEqual(ids(view.updates),ids(results));
 assert.deepEqual(ids(inboxScope([],visibleCards([{...c,failureAt:123,sections:[{kind:'caution',label:'回答の反映に失敗しました'}]}],[row])).answers),[c.id]);
});

test('複数行は上限で欄内スクロールし、拡大時にもキーボード上に操作列を確保する',()=>{
 const {inputHeight}=measurements;
 assert.equal(inputHeight(16,385,false),46);
 assert.equal(inputHeight(88,385,false),88);
 assert.equal(inputHeight(800,385,false),120);
 assert.equal(inputHeight(800,385,true),385);
 assert.equal(inputHeight(800,83,true),83);
 assert.equal(inputHeight(800,83,false),83);
});

test('案の送信者と手段は元メールから推定しない。送信案に値があればそのまま出す',async()=>{
 const {detailLayout}=await import('../apps/mobile/src/layout.ts');
 const c=(await demo().listCards(office))[0];
 const outgoing=c.sections.find(x=>x.kind==='outgoing');
 const header=[{label:'差出人',value:'管理担当'},{label:'送信方法',value:'メール'}];
 const withHeader=detailLayout({...c,sections:[{...outgoing,fields:header}]}).outgoing;
 assert.equal(withHeader.sender,'管理担当');
 assert.equal(withHeader.channel,'メール');
 const blank=detailLayout({...c,sections:c.sections.map(s=>s.kind==='outgoing'?{...s,fields:[]}:s)}).outgoing;
 assert.equal(blank.sender,undefined);
 assert.equal(blank.channel,undefined);
});

test('更新専用の操作は要対応に含めず、自由記述の依頼は残す',async()=>{
 const c={...(await demo().listCards(office))[1],options:[]};
 const refresh={...c,actions:[{id:'aio:refresh',label:'更新'}]};
 const text={...c,id:'text',actions:[{id:'aio:answer',label:'回答',needsNote:true}]};
 assert.deepEqual(ids(inboxScope([],[refresh,text]).answers),['text']);
});

test('デモの回答も本物と同じように履歴の受付と確定が重複しない',async()=>{
 const client=demo();
 const c=(await client.listCards(office)).find(x=>x.id==='contract-demo');
 const accepted={...entryFor(c,'compare'),state:'accepted'};
 await client.act(c,'compare');
 const {mergePage}=await import('../apps/mobile/src/inbox/history.ts');
 const rows=mergePage((await client.listResolved(office)).cards,localHistory([accepted]));
 assert.equal(rows.filter(x=>x.title===c.title).length,1);
});

test('履歴を開いている間に受付が確定しても空白にならず、再取得後に同じ回答は一行だけ',async()=>{
 const {mergePage}=await import('../apps/mobile/src/inbox/history.ts');
 const {reconcile,restore}=await import('../apps/mobile/src/tasks/receipt.ts');
 const c={...(await demo().listCards(office))[1],requestVersion:'new'};
 const accepted={...entryFor(c,'compare'),state:'accepted'};
 const fresh={id:c.id,requestVersion:'new',bindingId:office,decidedAt:accepted.decidedAt,decidedBy:'human',
   decidedByName:'回答者',agentName:'事務担当',decision:c.actions[0].label,title:c.title};
 const openPage=[];
 assert.equal(mergePage(openPage,localHistory([accepted])).length,1);
 const updated=reconcile([accepted],[],[fresh],office);
 const rows=localHistory(updated);
 assert.equal(mergePage(openPage,rows).length,1);
 assert.equal(rows[0].decision,fresh.decision);
 assert.equal(rows[0].local,undefined);
 assert.deepEqual(mergePage([fresh],rows),[fresh]);
 assert.deepEqual(localHistory(restore(JSON.stringify(updated),'other')),[]);
});

test('承認 plugin から届く宛先・CC・件名・送る手段を案の要約や原文と取り違えない',async()=>{
 const {approvalToCard,decorate}=await import('../plugins/mobile/src/cards.mjs');
 const {visibleCard}=await import('../apps/mobile/src/card.ts');
 const {detailLayout}=await import('../apps/mobile/src/layout.ts');
 for (const extra of [{},{相手の説明:'先方からのお知らせ'}]) {
   const payload={to:'a@example.org',cc:'b@example.org',bcc:'c@example.org',channel:'メール',subject:'契約更新',replyBody:'更新が完了しました。',summary:'宛先: old@example.org\n件名: 更新前\n本文: 以前の文',...extra};
   const card=visibleCard(decorate(approvalToCard({id:'test',payload})));
   const out=detailLayout(card).outgoing;
   assert.equal(out.to,payload.to);
   assert.equal(out.cc,payload.cc);
   assert.equal(out.bcc,payload.bcc);
   assert.equal(out.subject,payload.subject);
   assert.equal(out.channel,payload.channel);
   assert.equal(out.sender,undefined);
   assert.equal(out.body,payload.replyBody);
 }
});

test('工程を確認中・失敗した時も受信箱の回答可能数を水増ししない',async()=>{
 const cards=await demo().listCards(office);
 for(const state of ['loading','failed']){
   const view=inboxScope([],cards,state);
   assert.equal(view.answers.length,0);
   assert.ok(view.blocked);
   assert.ok(view.updates.some(c=>c.kind==='notice'));
 }
 assert.equal(inboxScope([],cards,'ready').answers.length,6);
 assert.equal(inboxScope([],cards,'none').answers.length,6);
});
