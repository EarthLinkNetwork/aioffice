import {test} from 'node:test';
import assert from 'node:assert/strict';
import {askCompleteOf,appItem} from '../plugins/tasks/src/lib/app-item.mjs';
import {questionsOf} from '../plugins/mobile/src/cards.mjs';
import {parseMain} from '../apps/mobile/src/tasks/logic.ts';
import {answerInputs,missingOf,setFree,toggle} from '../apps/mobile/src/outside-questions.ts';

const parent={id:'p',kind:'task',status:'todo',projectId:'a',assigneeUserId:'u',title:'更新',my:{can:{item_status:true}},progress:{done:3,total:3,askComplete:true}};
const local=appItem({...parent,id:'local'});
const who={userId:'u',ownProjectIds:new Set(['a'])};
const linked=appItem({...parent,work:{key:'issue:p',state:'review',issueId:'p'}});
test('方針回答の直後、実行承認の同期前にも子の数だけで親の完了を促さない',()=>{
 assert.deepEqual(askCompleteOf([linked,local],who).map(x=>x.itemId),['local']);
 assert.equal(linked.progress.askComplete,false);
});
test('旧文書に残る完了案内を初回と再同期で除く。手元のチェックリストは残す',()=>{
 const stale=[linked,local].map(x=>({itemId:x.id,projectId:x.projectId,done:3,total:3}));
 for(const group of ['mine','ai','due','doing','carry']){
  const doc=parseMain({kind:'aioffice.tasks',me:{userId:'u'},today:{mine:[local],[group]:group==='mine'?[linked,local]:[linked],askComplete:stale}});
  assert.deepEqual(doc.today.askComplete.map(x=>x.itemId),['local']);
 }
});
const options=[{id:'yes',label:'含める',description:'照会を残す'},{id:'no',label:'省く'},{id:'edit',label:'修正する',freeText:true}];
const build=(fields={})=>questionsOf({payload:{questions:[{id:'a',selectionMode:'single',prompt:'文案を選ぶ',options,...fields}]}})[0];
test('設問ごとに推奨の根拠を伝える。初期選択なし、別案を入力できる',()=>{
 const q=build({recommended:'yes',recommendationReason:'範囲の確認が必要'});
 assert.equal(q.recommended,'yes');
 assert.equal(q.recommendationReason,'範囲の確認が必要');
 assert.deepEqual(missingOf([q],{}),[0]);
 const picks=setFree(toggle({},q,'yes'),q,'別の文面');
 assert.deepEqual(missingOf([q],picks),[]);
 assert.deepEqual(Object.values(answerInputs([q],picks)),['[]','別の文面']);
 assert.equal(build().recommended,undefined);
 assert.equal(build({recommended:'missing'}).recommended,undefined);
 assert.equal(build({options:options.map(o=>({...o,recommended:true}))}).recommended,undefined);
});

test('新規・既存担当と日英の共通手順に、設問別の推奨理由と締結後の証拠を配る',async()=>{
 const {caseText}=await import('../packages/aioffice/launcher/lib/case-format.mjs');
 for(const lang of ['ja','en']){
  const text=caseText(lang);
  assert.ok(text.includes('（推奨）') && text.includes('description'));
  assert.match(text,/締結済みPDF|signed PDF/);
 }
});

test('PCの一覧もリンクを付ける前に集計した完了候補は使わない',async()=>{
 const {workView}=await import('../plugins/tasks/src/work.mjs');
 const {listModel}=await import('../plugins/tasks/src/ui/view-lib.mjs');
 const [item]=workView([{companyId:'c',itemId:parent.id,work:linked.work}],'c',true).apply([parent]);
 const [group]=listModel([item],{projectIds:['a']});
 assert.equal(group.rows[0].progress.askComplete,false);
 assert.equal(group.rows[0].progress.total,3);
 assert.equal(parent.progress.askComplete,true);
});

test('通常親が一覧の上限からあふれても判定済みの候補を残す。不明な旧候補は保留',()=>{
 const candidates=askCompleteOf([local],who);
 const today={mine:[],askComplete:[...candidates,{...candidates[0],itemId:'other',localOnly:undefined}]};
 assert.deepEqual(parseMain({kind:'aioffice.tasks',me:{userId:'u'},today}).today.askComplete.map(x=>x.itemId),['local']);
});
test('修正する案の根拠はプレースホルダーと別に保持',()=>{
 const q=build({options:[...options.slice(0,2),{id:'edit',freeText:true,label:'修正する（新しい文）（推奨）',description:'費用を確認する文が必要です'}]});
 assert.equal(q.recommendFree,true);
 assert.equal(q.recommendationReason,'費用を確認する文が必要です');
});
