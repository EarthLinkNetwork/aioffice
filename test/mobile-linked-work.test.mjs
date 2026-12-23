import test from 'node:test';
import assert from 'node:assert/strict';
import { createLinkedWork, requestTitle } from '../plugins/mobile/src/linked-work.mjs';

function fixture() {
  const db = new Map();
  const ctx = { state: {
    get: async k => structuredClone(db.get(JSON.stringify(k))),
    set: async (k,v) => db.set(JSON.stringify(k),structuredClone(v)),
  }};
  return createLinkedWork({ ctx });
}
const msg = { id:'m', bindingId:'b', threadId:'t', text:'見積もりを作ってください' };
const user = ['c','b','u'];
test('本人の依頼と質問・引用・取り消しを分ける', () => {
  for (const s of ['ありがとう','送った？','やめてください','「手配してください」','確認してくださいか？','何もしないでください']) assert.equal(requestTitle(s),null);
  assert.equal(requestTitle('【タスク依頼】資料を用意'),'資料を用意');
  assert.ok(requestTitle(msg.text));
});
test('配信再試行・別会社・別の人・古い受領確認・障害からの回復', async () => {
  const w=fixture();
  await Promise.all([1,2].map(()=>w.request('c','u',msg,'i')));
  const q=await w.batch(...user);
  assert.equal(q.length,1);
  assert.equal(q[0].state,'queued');
  assert.deepEqual(await w.batch('c','b','other'),[]);
  assert.deepEqual(await w.batch('other','b','u'),[]);
  await w.progress('c','i','m','working');
  await w.ack(...user,q,[q[0].key]);
  assert.equal((await w.batch(...user))[0].state,'working');
  await w.progress('c','i','m','failed');
  assert.equal((await w.batch(...user))[0].state,'failed');
  await w.progress('c','i','m','review');
  const latest=await w.batch(...user);
  await w.ack(...user,latest,[latest[0].key]);
  await w.request('c','u',msg,'i');
  assert.deepEqual(await w.batch(...user),[]);
});
test('宛先付きの判断だけが子になり、回答しても親を閉じない', async () => {
  const w=fixture();
  await w.request('c','u',msg,'i');
  const it={kind:'interaction',issueId:'i',card:{title:'下書きの確認',kind:'question'}};
  const send = (item,cardId) => ({bindingId:'b',userId:'u',item,cardId});
  await w.cards('c',[send(it,'all'),send({...it,addressee:'u',card:{kind:'notice'}},'n'),send({...it,addressee:'u'},'decision')]);
  const q=await w.batch(...user);
  assert.equal(q.length,2);
  assert.equal(q[1].parentKey,q[0].key);
  await w.answer(...user,'decision');
  await w.cards('c',[send({...it,addressee:'u'},'decision')]);
  assert.deepEqual((await w.batch(...user)).map(x=>x.state),['queued','done']);
});
test('同じ話の補足・日次の複数依頼で、先の依頼をAI待ちのままにしない',async()=>{
  const w=fixture();
  await w.request('c','u',msg,'i',true);
  await w.request('c','u',{...msg,id:'m2'},'i',true);
  await w.progress('c','i','supplement','review');
  assert.deepEqual((await w.batch(...user)).map(x=>x.state),['review','review']);
  await w.progress('c','i','later','failed');
  assert.deepEqual((await w.batch(...user)).map(x=>x.state),['review','review']);
});
test('判断の「あとで」と同じカード上の次の項目は、回答済みにしない',async()=>{
  const w=fixture();
  const show=items=>w.cards('c',[{bindingId:'b',userId:'u',cardId:'a',item:{kind:'verdicts',addressee:'u',
    card:{title:'選択'},question:{items:items.map(itemId=>({ref:{issueId:'i',interactionId:'x',itemId},text:itemId}))}}}]);
  await show(['a','b']);
  await w.answer(...user,'a',[{interactionId:'x',itemId:'a'}]);
  await show(['b','c']);
  assert.deepEqual((await w.batch(...user)).map(x=>x.state),['done','review','review']);
});

test('会社の持ち主向けは回答が必要なカードのみ。閲覧だけの通知、AI宛て、他人宛てを含めない',async()=>{
  const w=fixture();
  w.setOwner('c','u',true);
  const send=(cardId,fields={},card={})=>({cardId,bindingId:'b',userId:'u',item:{
    kind:'interaction',card:{title:'確認',kind:'interaction',actions:[{id:'accept'}],...card},...fields}});
  await w.cards('c',[send('web',{},{kind:'notice',actions:[],answerOnWeb:true}),
    send('notice',{},{kind:'notice'}),send('agent',{agentOnly:true}),
    send('other',{addressee:'other'}),send('mine',{addressee:'u'}),send('case',{kind:'case'})]);
  const q=await w.batch(...user);
  assert.deepEqual(q.map(x=>[x.cardId,!!x.ownerOnly]),[['web',true],['mine',false],['case',true]]);
  await w.ack(...user,q,q.map(x=>x.key));
  await w.cards('c',[],{complete:false});
  assert.deepEqual(await w.batch(...user),[]);
  await w.cards('c',[],{resolvedCards:new Set(['web'])});
  assert.deepEqual((await w.batch(...user)).map(x=>[x.cardId,x.inactive]),[['web',true]]);
});

test('同じ回の本人課題を確認の親にして、回答は端末の再接続をまたぐ',async()=>{
  const w=fixture();
  const row={bindingId:'b',userId:'u',cardId:'a',item:{kind:'interaction',addressee:'u',issueId:'i',card:{title:'review'}}};
  await w.cards('c',[row,{bindingId:'b',userId:'u',item:{kind:'mine',only:['b'],rows:[{id:'i',title:'assignment'}]}}]);
  const q=await w.batch(...user);
  assert.equal(q.find(x=>x.cardId==='a').parentKey,'issue:i');
  await w.answer('c','another','u','a');
  assert.equal((await w.batch('c','new','u')).find(x=>x.cardId==='a').state,'done');
  assert.deepEqual(await w.batch('c','new','someone'),[]);
});

test('一括判断の親は項目の課題。同期前の担当変更で作られなかった親を待ち続けない',async()=>{
  const w=fixture();
  const link={bindingId:'b',userId:'u'};
  const approval={...link,cardId:'group',item:{kind:'verdicts',addressee:'u',card:{title:'Review'},workItems:[
    {ref:{issueId:'i',interactionId:'a',itemId:'x'},text:'A'},
    {ref:{issueId:'j',interactionId:'a',itemId:'y'},text:'B'}]}};
  const mine={...link,item:{kind:'mine',only:['b'],rows:[{id:'i',title:'Work'}]}};
  await w.cards('c',[approval,mine],{complete:true});
  assert.deepEqual((await w.batch(...user)).filter(x=>x.cardId==='group').sort((a,b)=>a.title.localeCompare(b.title)).map(x=>x.parentKey),['issue:i',undefined]);
  await w.cards('c',[approval],{complete:true});
  assert.deepEqual((await w.batch(...user)).filter(x=>x.cardId==='group').sort((a,b)=>a.title.localeCompare(b.title)).map(x=>x.parentKey),[undefined,undefined]);
});

test('本人の確認から会社の親へ。同じ確認は一つ、別の担当や本文は取り込まない',async()=>{
  const w=fixture();
  w.setOwner('c','u',true);
  const item={kind:'interaction',issueId:'i',card:{title:'閲覧方法を選ぶ',actions:[{}]}};
  const delivery={bindingId:'b',userId:'u',cardId:'a',item};
  await w.cards('c',[delivery]);
  const first=await w.batch(...user);
  await w.ack(...user,first,['card:a']);
  const issues=new Map([['i',{id:'i',parentId:'p'}],['p',{id:'p',companyId:'c',title:'契約延長',description:'private'}],['s',{id:'s',parentId:'p',title:'他の仕事',assigneeUserId:'someone'}]]);
  await w.cards('c',[delivery,delivery],{complete:true,issues});
  const q=await w.batch(...user);
  assert.deepEqual(q.map(x=>x.key),['issue:p','card:a']);
  assert.equal(q[1].parentKey,'issue:p');
  assert.equal(q[0].ownerOnly,true);
  assert.ok(!JSON.stringify(q).includes('private'));
  const doc={today:{mine:[{work:{key:'issue:p'}}]}};
  await w.enrich('c','b','u',doc,10000);
  assert.equal(doc.today.mine[0].work.plan.steps.length,6);
  await w.ack(...user,q,q.map(x=>x.key));
  await w.cards('c',[delivery],{complete:true,issues});
  assert.deepEqual(await w.batch(...user),[]);
  await w.answer(...user,'a');
  await w.cards('c',[],{complete:true,issues});
  assert.deepEqual((await w.batch(...user)).map(x=>x.key),['card:a']);
  w.setOwner('c','u',false);
  await w.cards('c',[],{complete:true,issues});
  assert.ok((await w.batch(...user)).some(x=>x.key==='issue:p' && x.inactive));
});

test('会社境界・担当・個人の持ち主を検証。宛先があっても無関係な親の題を複製しない',async()=>{
  for(const [owner,extra] of [[false,{}],[true,{companyId:'another'}],[true,{assigneeUserId:'else'}],[true,{conversationAgentId:'a'}]]){
    const w=fixture(); w.setOwner('c','u',owner);
    const issues=new Map([['p',{id:'p',title:'hidden',...extra}],['child',{id:'child',parentId:'p'}]]);
    await w.cards('c',[{userId:'u',bindingId:'b',cardId:'r',item:{kind:'interaction',issueId:'child',addressee:'u',card:{title:'visible'}}}],{issues,complete:true});
    const rows=await w.batch(...user);
    assert.deepEqual(rows.map(x=>x.title),['visible']);
    assert.equal(rows[0].parentKey,undefined);
  }
});
test('進捗表示は親の工程と実際の子を照合。未完や証拠なしは済みにしない', async()=>{
  const {casePlan}=await import('../plugins/mobile/src/case-plan.mjs');
  const parent=steps=>({description:'office-plan: '+JSON.stringify({mode:'checklist',steps})});
  const live={title:'出力',issue:'X-2',done:true,evidence:'receipt'};
  const plan=casePlan(parent([{title:'確認',done:true},live,{title:'準備',done:true,evidence:'file'}]),[{id:'id2',identifier:'X-2'}]);
  assert.deepEqual(plan.steps.map(x=>x.done),[false,false,true]);
  assert.equal(plan.steps[1].issueId,'id2');
  assert.equal(casePlan(parent([null]),[]),null);
  assert.equal(casePlan({description:'office-plan: not-json'},[]),null);
});

test('一部取得の時に工程を進めず、プロジェクト文書・上限超過時には工程を足さない',async()=>{
  const w=fixture();w.setOwner('c','u',true);
  const issues=new Map([['p',{id:'p',title:'契約更新'}],['i',{id:'i',parentId:'p',title:'契約書の確認依頼'}]]);
  const d={bindingId:'b',userId:'u',cardId:'a',item:{kind:'interaction',issueId:'i',card:{title:'閲覧',actions:[{}]}}};
  await w.cards('c',[d],{complete:true,issues});
  issues.get('p').description='office-plan: '+JSON.stringify({mode:'flow',steps:[{title:'確認',done:true,evidence:'r'}]});
  await w.cards('c',[d],{complete:false,issues});
  const item=()=>({work:{key:'issue:p'}});
  const project={items:[item()]};
  await w.enrich(...user,project);
  assert.equal(project.items[0].work.plan,undefined);
  const doc={today:{mine:[item()]}};
  await w.enrich(...user,doc,100);
  assert.equal(doc.today.mine[0].work.plan,undefined);
  await w.enrich(...user,doc,10000);
  assert.equal(doc.today.mine[0].work.plan.steps[0].done,false);
  w.setOwner('c','u',false);
  const denied={today:{mine:[item()]}};
  await w.enrich(...user,denied,10000);
  assert.equal(denied.today.mine[0].work.plan,undefined);
});

test('本人が親も担当する時は子が先に来ても初回から計画を表示し、最後の子の終了後にも更新する',async()=>{
  const w=fixture();w.setOwner('c','u',true);
  const description='office-plan: '+JSON.stringify({mode:'flow',steps:[{title:'作成',issue:'X-1',done:true,evidence:'record'}]});
  const p={id:'p',title:'作業',description,assigneeUserId:'u'};
  const i={id:'i',parentId:'p',title:'作成',identifier:'X-1',assigneeUserId:'u'};
  for(const rows of [[i,p],[p]]){
    const issues=new Map(rows.map(x=>[x.id,x]));
    await w.cards('c',[{bindingId:'b',userId:'u',item:{kind:'mine',only:['b'],rows}}],{issues,complete:true});
    const doc={today:{mine:[{work:{key:'issue:p'}}]}};
    await w.enrich(...user,doc,10000);
    assert.equal(doc.today.mine[0].work.plan.steps[0].done,rows.length===1);
  }
});
test('別担当へ差し戻した子は未完のまま。識別子を配らない',async()=>{
  const {casePlan}=await import('../plugins/mobile/src/case-plan.mjs');
  const p={description:'office-plan: {"mode":"flow","steps":[{"title":"準備","issue":"X-1","done":true,"evidence":"stale"}]}'};
  const plan=casePlan(p,[],new Set(['X-1']));
  assert.deepEqual(plan.steps,[{title:'準備',done:false}]);
});

test('工程の口は、アプリの文書に付ける工程と同じ物を本人にだけ返す。確かめる前は「まだ」と答える',async()=>{
  const db=new Map();
  const ctx={state:{get:async k=>structuredClone(db.get(JSON.stringify(k))),set:async(k,v)=>db.set(JSON.stringify(k),structuredClone(v))}};
  const w=createLinkedWork({ctx});
  w.setOwner('c','u',true);
  const description='private\noffice-plan: '+JSON.stringify({mode:'flow',steps:[{title:'作成',issue:'X-1'},{title:'確認',done:true,evidence:'record'}]});
  const p={id:'p',title:'親の作業',description,assigneeUserId:'u'};
  const i={id:'i',parentId:'p',title:'子の作業',identifier:'X-1',assigneeUserId:'u'};
  const send=(rows,complete=true)=>w.cards('c',[{bindingId:'b',userId:'u',item:{kind:'mine',only:['b'],rows}}],{issues:new Map(rows.map(x=>[x.id,x])),complete});
  await send([i,p]);
  const doc={today:{mine:[{work:{key:'issue:p'}},{work:{key:'issue:i'}}]}};
  await w.enrich('c','b','u',doc,10000);
  const got=await w.plansFor('c','u');
  assert.deepEqual(got,{ready:true,plans:[{key:'issue:p',issueId:'p',plan:doc.today.mine[0].work.plan}]});
  assert.equal(got.plans[0].plan.steps.length,2);
  assert.equal(doc.today.mine[1].work.plan,undefined);
  assert.ok(!/private|親の作業|子の作業/.test(JSON.stringify(got)));
  // 別の人（会社の持ち主でも）・別の会社には出ない
  w.setOwner('c','other',true); w.setOwner('c2','u',true);
  assert.deepEqual(await w.plansFor('c','other'),{ready:true,plans:[]});
  assert.deepEqual(await w.plansFor('c2','u'),{ready:true,plans:[]});
  // 持ち主でないと分かった人には、本人の行でも出ない
  w.setOwner('c','u',false);
  assert.deepEqual(await w.plansFor('c','u'),{ready:true,plans:[]});
  // 起動の直後（持ち主か不明）: 出せる工程がある人にだけ「まだ」。元から無い人は待たせない
  const again=createLinkedWork({ctx});
  assert.deepEqual(await again.plansFor('c','u'),{ready:false,plans:[]});
  assert.deepEqual(await again.plansFor('c','someone'),{ready:true,plans:[]});
  again.setOwner('c','u',true);
  assert.equal((await again.plansFor('c','u')).plans.length,1);
  // 担当が外れた仕事の工程は消える
  w.setOwner('c','u',true);
  await w.cards('c',[],{complete:true,issues:new Map()});
  assert.deepEqual(await w.plansFor('c','u'),{ready:true,plans:[]});
});
test('承認の先頭にある元課題が親の現工程と一致したら既存カードを紐付ける。経緯の別番号は使わない',async()=>{
 const w=fixture();w.setOwner('c','u',true);
 const item={kind:'approval',card:{title:'規約同意の承認',actions:[{}],summary:'依頼'}};
 const ds=[{item,bindingId:'b',userId:'u',cardId:'approval:a',requestVersion:'1'}];
 const issues=new Map([['p',{id:'p',companyId:'c',title:'契約の延長',identifier:'DEMO-1'}],['s',{id:'s',companyId:'c',parentId:'p',title:'個別契約書の確認依頼',identifier:'DEMO-2'}]]);
 await w.cards('c',ds,{complete:true,issues});
 item.card.summary='担当\nDEMO-2：閲覧規約への同意（関連 DEMO-1）';
 item.card.from='担当';
 await w.cards('c',ds,{complete:true,issues});
 const rows=await w.batch(...user);
 assert.equal(rows.find(x=>x.cardId)?.parentKey,'issue:p');
 assert.equal(rows.find(x=>x.cardId)?.issueId,'s');
});
