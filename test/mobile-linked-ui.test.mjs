import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMain, parseProject, personalWork, linkedCardTask } from '../apps/mobile/src/tasks/logic.ts';

const item = (id, fields) => ({ id, kind: 'task', projectId: 'p', role: 'owner', ...fields });
const read = today => parseMain({ kind:'aioffice.tasks', me:{ userId:'self' }, workFailed:true, today:{ date:'2026-12-25', ...today } });
test('今日と秘書は本人の未完了を一度だけ数え、AI待ちを催促しない', () => {
  const pending = item('a', { work:{key:'a',state:'queued'}, dueDate:'2026-12-24' });
  const review = item('b', { parentId:'c', work:{key:'b',state:'review',cardId:'result',threadId:'t'}, dueDate:'2026-12-25' });
  const parent = item('c', {progress:{total:2,done:1}});
  const failed = item('f', { work:{key:'f',state:'failed'}, dueDate:'2026-12-24' });
  const m = read({ due:[pending,review,failed], mine:[parent,review,item('other',{assigneeUserId:'other'}),item('off',{status:'done'})], ai:[pending,item('w',{work:{key:'w',state:'working'}})] });
  assert.equal(m.workFailed,true);
  const flow = personalWork(m);
  assert.deepEqual(flow.ai.map(x=>x.id),['a','w']);
  assert.deepEqual(flow.mine.map(x=>x.id),['b','f']);
  assert.deepEqual(flow.late.map(x=>x.id),['f']);
  assert.equal(flow.groups[0].parent.id,'c');
  assert.equal(linkedCardTask(m,'result').work.threadId,'t');
  assert.equal(linkedCardTask(m,'wrong'),null);
  assert.equal(parseProject({projectId:'p',items:[review]}).items[0].work.cardId,'result');
});
test('重複する受信カードは推測で結ばず、旧版の担当依頼もAIに分ける', () => {
  const review = {work:{state:'review',key:'x',cardId:'k'}};
  const m = read({mine:[item('1',review),item('2',review),item('3',{handoff:{state:'open'}}),item('4',{work:{state:'bogus'}})]});
  assert.equal(linkedCardTask(m,'k'),null);
  assert.deepEqual(personalWork(m).ai.map(x=>x.id),['3']);
  assert.deepEqual(personalWork(m).mine.map(x=>x.id),['1','2','4']);
});
test('共有の中でもサーバーが本人の依頼と判断した行は表示する',()=>{
  const shared=item('shared',{role:'editor',handoff:{state:'open'}});
  const other=item('other',{role:'editor',handoff:{state:'open'}});
  assert.deepEqual(personalWork(read({ai:[shared],mine:[other]})).ai.map(x=>x.id),['shared']);
});
test('AI待ちの子は本人の期限超過の親を隠さない。共有の依頼結果も残る',()=>{
  const parent=item('p1',{dueDate:'2026-12-22'});
  const child=item('c1',{parentId:'p1',work:{key:'child',state:'queued'}});
  const shared=item('shared',{role:'edit',handoff:{state:'finished'},work:{key:'job',state:'review'}});
  const flow=personalWork(read({ai:[child],due:[parent],mine:[shared]}));
  assert.deepEqual(flow.late.map(x=>x.id),['p1']);
  assert.deepEqual(flow.review.map(x=>x.id),['shared']);
});

test('同じ親の判断は1件。工程の順序と独立した確認を区別し、不正な計画は無視する',async()=>{
  const {planView}=await import('../apps/mobile/src/tasks/logic.ts');
  const steps=[{title:'確認',checks:['期間','金額'],issueId:'i'},{title:'送付',issueId:'n'}];
  const row=(id,issueId)=>item(id,{parentId:'p1',work:{key:id,state:'review',issueId,cardId:id}});
  const doc=mode=>read({mine:[item('p1',{work:{key:'p',state:'todo',plan:{mode,steps}}}),row('r2','n'),row('r1','i')]});
  const f=personalWork(doc('flow'));
  assert.equal(f.groups.length,1);
  const view=planView(f.groups[0].parent,f.mine);
  assert.equal(view.rows[0].target.id,'r1');
  assert.equal(view.rows[1].locked,true);
  assert.equal(view.rows[1].target,undefined);
  assert.equal(view.rows[0].checks.length,2);
  assert.equal(linkedCardTask(doc('flow'),'r1').id,'p1');
  const list=personalWork(doc('checklist'));
  assert.equal(planView(list.groups[0].parent,list.mine).rows[1].target.id,'r2');
  assert.equal(personalWork(doc('junk')).all[0].work.plan,undefined);
});
test('以前の自動親の配下のカードも元の全体と照合し、他プロジェクトの子を混ぜない',async()=>{
  const {planView}=await import('../apps/mobile/src/tasks/logic.ts');
  const root=item('root',{work:{key:'root',state:'todo',plan:{mode:'flow',steps:[{title:'確認',issueId:'i'}]}}});
  const original=item('old',{parentId:'root',work:{key:'orig',state:'todo',issueId:'i'}});
  const card=item('child',{parentId:'old',work:{key:'ask',state:'review',issueId:'i',cardId:'r'}});
  const m=read({mine:[root,original,card]});
  const f=personalWork(m);
  assert.equal(f.groups[0].parent.id,'root');
  assert.equal(linkedCardTask(m,'r').id,'root');
  assert.equal(planView(f.all[0],f.all).rows[0].target.id,'child');
  assert.equal(linkedCardTask(read({mine:[root,original,{...card,projectId:'other'}]}),'r').id,'child');
});
