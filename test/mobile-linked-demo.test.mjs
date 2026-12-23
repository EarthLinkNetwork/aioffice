import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleTasks, sampleMain } from '../apps/mobile/src/tasks/sample.ts';
import { parseMain, personalWork, linkedCardTask } from '../apps/mobile/src/tasks/logic.ts';

test('デモの依頼、確認結果、元の会話は同じ仕事を指す。親の配下からAI作業も開ける', () => {
  const now = Date.parse('2026-12-25T08:00:00+09:00');
  const { items } = sampleTasks(now);
  const main = parseMain(sampleMain(now,items,[]));
  const flow = personalWork(main);
  const result = linkedCardTask(main,'c1');
  assert.equal(result.work.threadId,'demo');
  assert.equal(flow.review[0].id,result.id);
  assert.equal(flow.groups.find(g=>g.items.some(x=>x.id===result.id)).parent.id,result.parentId);
  assert.equal(flow.ai.length,1);
  assert.ok(flow.mine.every(i=>i.id!==flow.ai[0].id));
  assert.ok(flow.late.every(i=>i.dueDate<main.today.date));
  assert.ok(flow.all.every(i=>i.assigneeUserId==='me'));
});
test('前日の開始予定を引き継ぎ、本人以外・終了済み・AIに引き渡したものは催促しない',()=>{
  const item=(id,fields)=>({ id,kind:'task',projectId:'p',assigneeUserId:'m',...fields });
  const carry=[item('own'),item('other',{assigneeUserId:'other'}),item('done',{status:'done'}),item('ai',{work:{key:'k',state:'working'}})];
  const main=parseMain({kind:'aioffice.tasks',me:{userId:'m'},today:{date:'2026-12-25',carry}});
  assert.deepEqual(personalWork(main).late.map(i=>i.id),['own']);
});
