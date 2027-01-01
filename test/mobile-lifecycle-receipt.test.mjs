import test from 'node:test';
import assert from 'node:assert/strict';
import {inboxScope} from '../apps/mobile/src/screens/lifecycle.ts';
import * as lifecycle from '../apps/mobile/src/tasks/receipt.ts';
import {mergePage} from '../apps/mobile/src/inbox/history.ts';
import {receiptStore} from '../apps/mobile/src/tasks/receiptStore.ts';
import {createRelay,cardVersion} from '../plugins/mobile/src/relay.mjs';
import {createLinkedWork} from '../plugins/mobile/src/linked-work.mjs';

// 通知と本体の境界だけを差し替える。タスクの作成・受付・元への反映・履歴は実装を通す。
const company='example', binding='one', user='reader';
const times=[1,9,15,25,31,36,41];
const when=seconds=>new Date(Date.UTC(2026,0,1,9,40,seconds)).toISOString();
function setup(){
  const state=new Map([['bindings',{one:{userId:user,status:'active'}}]]);
  const calls=[], pending=[], history=[], sent=[], results=new Map();
  const faults={};
  const interactions=times.map((_,i)=>({id:'q'+i,issueId:'issue',kind:'request_confirmation',status:'pending',title:'依頼 '+i,
    addresseeUserId:user,payload:{version:1,prompt:'内容を確認しますか？'},createdAt:when(0)}));
  const ctx={
    state:{get:async x=>structuredClone(state.get(x.stateKey)),set:async(x,v)=>{
      if(faults.queue && x.stateKey==='answerHistory')throw Error('storage');
      state.set(x.stateKey,structuredClone(v));
    }},
    access:{members:{list:async()=>[{principalType:'user',principalId:user,status:'active',membershipRole:'owner'}]}},
    companies:{get:async()=>({name:'Example'})}, agents:{list:async()=>[]}, approvals:{list:async()=>[]},
    issues:{list:async({status})=>status==='in_progress'?[{id:'issue',status}]:[],listInteractions:async()=>interactions,
      listComments:async()=>[],get:async()=>({id:'issue',status:'in_progress'}),
      respondInteraction:async(issue,id)=>{calls.push(id);return {applied:true};}}, // 次の同期でも未回答を返す
  };
  const notify={putCard:async row=>{if(faults.put===row.cardId)throw Error('offline');sent.push(row);},deleteCard:async()=>{},pendingActions:async()=>pending.filter(a=>!results.has(a.id)),
    reportAction:async(id,r)=>{if(faults.report)throw Error('offline');results.set(id,r);},
    putResolved:async(bindingId,id,body)=>{if(faults.history)throw Error('unavailable');history.push({bindingId,id,...body});}};
  const now=()=>Date.parse(when(180));
  const work=createLinkedWork({ctx,now});
  const make=()=>createRelay({ctx,notifyFor:async()=>notify,work,now,judgeCards:false});
  const relay=make();
  const start=async()=>{
    await relay.syncCompany(company);
    assert.equal(sent.length,7);
    for(const [i,row] of sent.entries())pending.push({id:'a'+i,cardId:row.cardId,bindingId:binding,version:row.version,
      actionId:row.card.actions[0].id,pressedAt:when(times[i]),values:{note:'private-free-text'}});
  };
  return {start,relay,make,calls,pending,history,sent,results,faults,interactions,state,work};
}
test('7件連続、履歴キューと保存先が同時に停止。再起動で履歴だけを復旧し古い同期も再通知しない',async()=>{
  const h=setup();
  await h.start();
  Object.assign(h.faults,{queue:true,history:true});
  await h.relay.pollActions(company);
  assert.equal(h.calls.length,7);
  assert.equal(h.history.length,0);
  Object.assign(h.faults,{queue:false,history:false});
  const next=h.make();
  await next.pollActions(company);
  await next.pollActions(company);
  assert.equal(h.history.length,7);
  assert.deepEqual(h.history.map(x=>x.decidedAt).sort(),times.map(when));
  assert.ok(h.history.every(x=>x.decision && x.ref && x.bindingId===binding));
  assert.ok(!JSON.stringify(h.history).includes('private-free-text'));
  await next.syncCompany(company);
  assert.equal(h.sent.length,7);
  assert.equal(h.calls.length,7);
  h.interactions[0].title='別の内容';
  h.interactions[0].payload.prompt='新しい判断ですか？';
  await next.syncCompany(company);
  assert.equal(h.sent.length,8);
  assert.notEqual(h.sent[7].card.requestVersion,h.sent[0].card.requestVersion);
  const batch=()=>h.work.batch(company,binding,user);
  const rows=(await batch()).filter(x=>x.cardId===h.sent[0].cardId);
  assert.equal(rows.length,2);
  assert.equal(rows[0].state,'done');
  assert.equal(rows[1].state,'review');
  assert.notEqual(rows[1].key,rows[0].key);
  assert.equal(rows[1].requestVersion,h.sent[7].card.requestVersion);
  await h.work.answer(company,binding,user,rows[0].cardId,undefined,rows[0].requestVersion);
  await next.syncCompany(company);
  assert.equal((await batch()).filter(x=>x.state==='review').length,1,'古い完了は新しい依頼に反映しない');
  await h.work.answer(company,binding,user,rows[1].cardId,undefined,rows[1].requestVersion);
  assert.equal((await batch()).filter(x=>x.state==='review').length,0);
});
test('配信済みの旧版だけ同じ版で通知せず補い、失敗した一件だけを再同期する',async()=>{
  const h=setup();
  await h.start();
  for(const s of Object.values(h.state.get('sent')))delete s.versioned;
  h.faults.put=h.sent[0].cardId;
  await h.make().syncCompany(company);
  assert.equal(h.sent.length,13);
  h.faults.put=null;
  await h.make().syncCompany(company);
  await h.make().syncCompany(company);
  assert.equal(h.sent.length,14);
  for(const row of h.sent.slice(7)){
    const original=h.sent.find(x=>x.cardId===row.cardId);
    assert.equal(row.version,original.version);
    assert.equal(row.push,false);
    assert.equal(row.card.requestVersion,original.card.requestVersion);
  }
});
test('受付後に期限切れで不受理の場合は同じ版の失敗を本人に戻し、別版に引き継がない',async()=>{
  const h=setup();
  await h.start();
  h.pending.length=1;
  h.pending[0].pressedAt=when(-90000);
  await h.relay.pollActions(company);
  assert.equal(h.results.get('a0').reason,'expired');
  await h.relay.syncCompany(company);
  assert.equal(h.sent.length,8);
  const failed=h.sent[7];
  assert.match(lifecycle.failureOf(failed.card).text,/期限/);
  assert.equal(failed.push,false);
  assert.equal(h.calls.length,0);
  assert.equal(h.history.length,0);
  h.interactions[0].payload.prompt='別の版';
  await h.relay.syncCompany(company);
  assert.equal(lifecycle.failureOf(h.sent.at(-1).card),undefined);
});
test('操作結果の応答だけが失われた場合に、再実行も失敗への反転もしない',async()=>{
  const h=setup();
  await h.start();
  h.faults.report=true;
  await h.relay.pollActions(company);
  await h.relay.pollActions(company);
  h.faults.report=false;
  const next=h.make();
  await next.pollActions(company);
  assert.equal(h.calls.length,7);
  assert.equal(h.history.length,7);
  assert.deepEqual([...h.results.values()],times.map(()=>({ok:true})));
});
test('7件の古いカード・タスク、反対順の受付、送信中の再起動、履歴の遅着と他端末を分ける',async()=>{
  const h=setup();
  await h.start();
  const cards=h.sent.map(x=>({...x.card,id:x.cardId,bindingId:binding}));
  for(const delivery of h.sent){
    const {requestVersion,...legacy}=delivery.card;
    assert.equal(delivery.version,cardVersion(legacy),'照合の版を添えただけでは既読を解除しない');
  }
  const tasks=(await h.work.batch(company,binding,user)).map(work=>({work}));
  assert.equal(tasks.length,7);
  assert.ok(cards.every(c=>c.requestVersion && tasks.some(x=>x.work.cardId===c.id&&x.work.requestVersion===c.requestVersion)));
  const rows=cards.map((c,i)=>lifecycle.entryFor(c,c.actions[0].id,{},when(times[i])));
  const read=(x,marks)=>lifecycle.receipt(x,cards,marks,binding);
  assert.ok(read(tasks[0],rows).sending);
  assert.ok(read(tasks[0],lifecycle.restore(JSON.stringify(rows),binding)).uncertain);
  const accepted=rows.reverse().map(x=>({...x,state:'accepted'}));
  assert.equal(lifecycle.visibleCards(cards,accepted).length,0);
  const restored=lifecycle.restore(JSON.stringify(accepted),binding);
  assert.equal(inboxScope(tasks,lifecycle.visibleCards(cards,restored)).answers.length,0);
  assert.equal(inboxScope(tasks,[]).answers.length,0);
  assert.ok(tasks.every(x=>lifecycle.receipt(x,[],restored,binding).accepted));
  assert.ok(tasks.every(x=>read(x,restored).accepted && !read(x,restored).sending));
  await h.relay.pollActions(company);
  const second=lifecycle.reconcile([],cards,h.history,binding);
  assert.ok(tasks.every(x=>read(x,second).accepted));
  assert.equal(mergePage(h.history,lifecycle.localHistory(restored)).length,7);
  assert.equal(lifecycle.restore(JSON.stringify(accepted),'other').length,0);
  const c=cards[0];
  for(const changed of [{bindingId:'other'},{requestVersion:'new'},{id:'interaction:else:q0'},{id:'interaction:example:new'}]){
    assert.equal(lifecycle.visibleCards([{...c,...changed}],restored).length,1);
  }
  const failure={...c,sections:[{kind:'caution',label:'回答の反映に失敗しました',text:'再確認'}]};
  const failed=lifecycle.reconcile(restored,[failure],[],binding);
  assert.equal(lifecycle.visibleCards([failure],failed).length,1);
  assert.ok(lifecycle.receipt(tasks[0],[failure],failed,binding).failed);
  assert.equal(lifecycle.localHistory(failed).length,6);
});

const sample={id:'interaction:example:sample',bindingId:binding,title:'見本',requestVersion:'v1',sections:[],
  actions:[{id:'pick',label:'選択'}],questions:[{id:'q',options:[{id:'a',label:'あ'},{id:'b',label:'い'}]}]};
const local=()=>{
  let raw=null;
  const make=()=>receiptStore(binding,{read:async()=>raw,write:async data=>{raw=data;},clear:async()=>{raw=null;}},assert.fail);
  return {make,raw:()=>raw};
};
test('端末で7回順に送信し逆順に受付、通信中だけ送信中。重複・再起動・別の版を照合する',async()=>{
  const store=local(),book=store.make();
  await book.ready();
  const cards=times.map(i=>({...sample,id:sample.id+i}));
  const delays=times.map(()=>Promise.withResolvers());
  const rows=cards.map((c,i)=>lifecycle.entryFor(c,'pick',{'sel:q':'["a","b"]','free:q':'private-free-text'},when(times[i])));
  const jobs=rows.map((r,i)=>book.submit(r,()=>delays[i].promise));
  let duplicates=0;
  assert.equal((await book.submit(rows[0],async()=>{duplicates++;return {ok:true};})).ok,false);
  assert.equal(duplicates,0);
  assert.ok(book.snapshot().every(row=>row.state==='sending'));
  for(let i=rows.length-1;i>=0;i--){
    delays[i].resolve({ok:true});
    await jobs[i];
    assert.equal(book.snapshot().filter(x=>x.state==='sending').length,i);
  }
  assert.ok(!store.raw().includes('private-free-text'));
  const next=store.make();
  await next.ready();
  next.sync(cards,[]);
  assert.equal(lifecycle.visibleCards(cards,next.snapshot()).length,0);
  assert.equal(lifecycle.localHistory(next.snapshot()).length,7);
  assert.ok(lifecycle.localHistory(next.snapshot()).every(x=>x.decision.includes('あ、い')));
  assert.equal(lifecycle.visibleCards([{...cards[0],requestVersion:'v2'}],next.snapshot()).length,1);
  await next.clear();
  assert.equal(store.raw(),null);
});
test('お知らせの既読失敗は残し、受付時だけ確認済み履歴にする。承認や作業完了は呼ばない',async()=>{
  const {make}=local(),book=make();
  const notice={...sample,kind:'notice',day:'2026-01-01',options:[],actions:[],questions:[]};
  const entry=lifecycle.entryFor(notice,'');
  await book.submit(entry,async()=>({ok:false,message:'通信できません'}),true);
  assert.equal(lifecycle.localHistory(book.snapshot()).length,0);
  assert.equal(lifecycle.visibleCards([notice],book.snapshot()).length,1);
  await book.submit(entry,async()=>({ok:true}),true);
  const next=make();
  await next.ready();
  assert.equal(lifecycle.localHistory(next.snapshot())[0].decision,'確認済み');
  assert.equal(lifecycle.visibleCards([notice],next.snapshot()).length,0);
});
test('通信断で成功とせず未確認のまま自動送信しない。本人・会社・版の一致した履歴で復帰',async()=>{
  const book=local().make();
  const entry=lifecycle.entryFor(sample,'pick');
  await book.submit(entry,async()=>{throw Error('offline');});
  assert.equal(lifecycle.localHistory(book.snapshot()).length,0);
  assert.ok(lifecycle.failureOf(lifecycle.visibleCards([sample],book.snapshot())[0]));
  const resolved={...entry,decidedBy:'human'};
  for(const diff of [{bindingId:'other'},{id:'interaction:other:sample'},{requestVersion:'v2'},{decidedBy:'ai'}]){
    book.sync([], [{...resolved,...diff}]);
    assert.equal(book.snapshot().find(x=>x.id===sample.id&&x.requestVersion==='v1').state,'uncertain');
  }
  book.sync([], [resolved]);
  assert.equal(lifecycle.visibleCards([sample],book.snapshot()).length,0);
});
test('端末が読んだ版と押された時の版が違えば本体へ送らない',async()=>{
  const h=setup();
  await h.start();
  h.pending.length=1;
  h.pending[0].values.inputs={'aio:requestVersion':'stale'};
  await h.relay.pollActions(company);
  assert.deepEqual(h.results.get('a0'),{ok:false,reason:'stale'});
  assert.equal(h.calls.length,0);
  assert.equal(h.history.length,0);
  await h.relay.syncCompany(company);
  assert.equal(h.sent.length,8);
  assert.equal(h.sent[7].push,false);
  assert.ok(lifecycle.failureOf(h.sent[7].card));
});

test('確定した履歴は再回答直前の古い失敗表示に勝つ。別端末と再起動でも戻さない',()=>{
  const c={id:'r',bindingId:binding,requestVersion:'rev',failureAt:1,sections:[{kind:'caution',label:'回答の反映に失敗しました'}]};
  const h={...c,decidedBy:'human',title:'依頼',decision:'選択',decidedAt:when(10)};
  const rows=lifecycle.reconcile([], [c],[h],binding);
  assert.deepEqual(lifecycle.visibleCards([c],rows),[]);
  assert.equal(lifecycle.reconcile(rows,[c],[],binding).length,1);
});

test('通信断後に未読の同じ版が二度返った時だけ本人の再選択に戻す。勝手に再送しない',async()=>{
  const book=receiptStore(binding,{read:async()=>null,write:async()=>{},clear:async()=>{}},assert.fail);
  const c={id:'r',title:'依頼',bindingId:binding,requestVersion:'rev',sections:[],actions:[]};
  let sent=0;
  await book.submit(lifecycle.entryFor(c,'pick'),async()=>{sent++;throw Error('offline')});
  const start=Date.now();
  book.sync([c],[],start);
  book.sync([],[],start+90000);
  book.sync([{...c,requestVersion:'other'}],[],start+90001);
  assert.equal(book.snapshot()[0].state,'uncertain');
  book.sync([c],[],start+120000);
  book.sync([c],[],start+240000);
  assert.equal(book.snapshot().length,0);
  assert.equal(sent,1);
});

test('復旧中に履歴の取得が失敗したら、連続して同じカードが返っても再回答を許可しない',async()=>{
  const c={id:'r',title:'依頼',bindingId:binding,requestVersion:'rev',sections:[],actions:[]};
  const book=receiptStore(binding,{read:async()=>JSON.stringify([lifecycle.entryFor(c,'pick')]),write:async()=>{},clear:async()=>{}},assert.fail);
  await book.ready();
  book.sync([c],[],0);
  book.sync([c],null,90000);
  book.sync([c],[],180000);
  assert.equal(book.snapshot()[0].state,'uncertain');
  let sent=0;
  const result=await book.submit(lifecycle.entryFor(c,'pick'),async()=>{sent++;return {ok:true}});
  assert.equal(result.ok,false);
  assert.equal(sent,0);
  book.sync([c],[{id:c.id,bindingId:binding,requestVersion:'rev',title:'依頼',decision:'選択',decidedBy:'human',decidedAt:when(10)}],270000);
  assert.equal(book.snapshot()[0].state,'confirmed');
  assert.deepEqual(lifecycle.visibleCards([c],book.snapshot()),[]);
});
