import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMain, personalWork, planView, personalItems } from '../apps/mobile/src/tasks/logic.ts';
import { selectedChoice } from '../apps/mobile/src/decide.ts';
test('本人の作業だけを全ビューに渡し、親と子を残す。日付のある予定も残す',()=>{
  const item=(id,fields={})=>({id,kind:'task',projectId:'p',role:'owner',...fields});
  const parent=item('p1',{work:{key:'plan',state:'todo',plan:{mode:'flow',steps:[{title:'読んで確認',issueId:'doc'},{title:'連絡',issueId:'send'}]}}});
  const child=item('r',{parentId:'p1',work:{key:'r',state:'review',issueId:'doc',cardId:'review'}});
  const ele=[parent,child,item('x',{assigneeUserId:'other'}),item('d',{status:'done'}),item('s',{role:'view'}),item('event',{kind:'event',startsAt:'2026-12-25T02:00:00Z'})];
  const m=parseMain({kind:'aioffice.tasks',me:{userId:'me'},today:{mine:ele.slice(0,2),date:'2026-12-25'}});
  const all=personalItems(ele,m);
  assert.deepEqual(all.map(x=>x.id),['p1','r','event']);
  const p=planView(personalWork(m).all[0],all);
  assert.equal(p.rows[0].target.id,'r');
  assert.equal(p.rows[1].locked,true);
});
test('推奨は初期選択しない。選び直し・撤回と、更新で消えた選択肢を扱う',()=>{
  const opts=[{id:'a',label:'確認',style:'primary'},{id:'b',label:'保留'}];
  assert.equal(selectedChoice(opts,null),undefined);
  assert.equal(selectedChoice(opts,opts[1]),opts[1]);
  assert.equal(selectedChoice(opts,{id:'b',label:'別の内容'}),undefined);
  assert.equal(selectedChoice(opts.slice(1),opts[0]),undefined);
});

test('今日の上限外の子もプロジェクトから補い、先着した次工程は表示だけにする',async()=>{
  const { caseItems, lockedStep }=await import('../apps/mobile/src/tasks/logic.ts');
  const make=(id,fields)=>({id,kind:'task',title:id,projectId:'p',role:'owner',...fields});
  const steps=[{title:'確認',issueId:'read'},{title:'送付',issueId:'send'}];
  const p=make('root',{work:{key:'plan',state:'todo',plan:{mode:'flow',steps}}});
  const child=(id,who)=>make(id,{parentId:'root',assigneeUserId:who,work:{key:id,issueId:id,cardId:id,state:'review'}});
  const doc=[p,child('read','me'),child('send','me'),child('other','other')];
  const m=parseMain({kind:'aioffice.tasks',me:{userId:'me'},today:{mine:[p,child('other','me')]}});
  const rows=caseItems(m,doc);
  assert.deepEqual(rows.map(x=>x.id),['root','read','send']);
  assert.equal(planView(p,rows).rows[0].target.id,'read');
  assert.equal(lockedStep(rows[1],rows),false);
  assert.equal(lockedStep(rows[2],rows),true);
  assert.equal(planView(p,rows).children.length,2);
  steps[0].done=true;
  assert.equal(lockedStep(rows[2],rows),false);
  steps[0].done=false;
  p.work.plan.mode='checklist';
  assert.equal(lockedStep(rows[2],rows),false);
});

test('今日の外の親も元情報から引ける。親をまだ読めない場合はカードを開かない',async()=>{
  const { linkedCardTask, parentPending }=await import('../apps/mobile/src/tasks/logic.ts');
  const m=parseMain({kind:'aioffice.tasks',me:{userId:'me'},today:{mine:[]}});
  const root={id:'parent',kind:'task',projectId:'proj',role:'owner',work:{plan:{mode:'flow',steps:[{title:'判断',issueId:'i'}]}}};
  const child={id:'r',kind:'task',role:'owner',parentId:'parent',projectId:'proj',work:{issueId:'i',cardId:'result'}};
  assert.equal(linkedCardTask(m,'result',[root,child])?.id,root.id);
  assert.equal(parentPending(child,[]),true);
  assert.equal(parentPending(child,[root]),false);
  assert.equal(parentPending(child,[{...root,projectId:'other'}]),true);
});

test('本番の分割配信で今日だけにある工程と詳細のメモを両方残す。別案件に引き継がない',()=>{
  const plan={mode:'flow',steps:[{title:'確認',issueId:'doc'},{title:'送付'}]};
  const root={id:'p1',kind:'task',projectId:'p',role:'owner',work:{key:'case',issueId:'origin',state:'review',plan}};
  const m=parseMain({kind:'aioffice.tasks',me:{userId:'me'},today:{mine:[root]}});
  const detail={...root,detail:{note:'メモ'},work:{key:'case',issueId:'origin',state:'review'}};
  const clipped=parseMain({kind:'aioffice.tasks',me:{userId:'me'},today:{due:[root],carry:[detail]}});
  assert.equal(personalItems([detail],clipped)[0].work.plan?.steps.length,2);
  const list=personalItems([detail],m);
  assert.equal(list[0].work.plan?.steps.length,2);
  assert.equal(list[0].detail.note,'メモ');
  assert.equal(detail.work.plan,undefined);
  for(const change of [{projectId:'other'},{work:{...detail.work,key:'unrelated'}},{work:{...detail.work,issueId:'different'}}])
    assert.equal(personalItems([{...detail,...change}],m)[0].work.plan,undefined);
});
test('同一工程に複数の確認があれば明示選択。独立した確認が1件ならその場で回答できる',()=>{
 const make=(id,fields)=>({id,kind:'task',title:id,projectId:'p',role:'owner',...fields});
 const plan={mode:'flow',steps:[{issueId:'i',title:'確認'},{issueId:'j',title:'次'}]};
 const root=make('p',{work:{key:'plan',plan}});
 const child=(id,issueId)=>make(id,{parentId:'p',work:{cardId:id,issueId,key:id,state:'review'}});
 const a=child('a','i'),b=child('b','i'),c=child('c','j');
 const flow=planView(root,[root,a,b,c]);
 assert.equal(flow.rows[0].target,undefined);
 assert.deepEqual(flow.rows[0].choices,[a,b]);
 assert.deepEqual(flow.rows[1].choices,[]);
 assert.equal(flow.decision,undefined);
 plan.mode='checklist';
 assert.equal(planView(root,[root,c]).decision,c);
 assert.equal(planView(root,[root,a,c]).decision,undefined);
});
