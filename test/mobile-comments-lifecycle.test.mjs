import test from 'node:test';
import assert from 'node:assert/strict';
import * as logic from '../apps/mobile/src/tasks/logic.ts';

test('コメントの受付と確定を分け、別タスクや確定済みの文を重ねない',()=>{
 const drafts=Array.from({length:7},(_,n)=>({clientActionId:'a'+n,itemId:n===6?'other':'item',patch:{},at:0,comment:'text'+n}));
 assert.equal(logic.commentRows(drafts,'item').length,6);
 const results=[{clientActionId:'a0',ok:true},{clientActionId:'a1',ok:false,reason:'unavailable'}];
 const s=logic.settle(drafts,results,500);
 assert.deepEqual(logic.commentRows(s.pending,'item').map(r=>r.comment),['text2','text3','text4','text5']);
 assert.equal(s.denied[0].comment,'text1');
 assert.equal(logic.settle(s.pending,results,601000).denied.length,5);
});

test('保存確認は最初の20秒を待たず、確認後と別の接続では再読込を止める',()=>{
 assert.ok(logic.COMMENT_CHECK_MS[0]<=2000);
 const op={clientActionId:'op',itemId:'it',comment:'hey',at:0,patch:{}};
 assert.equal(logic.checkComment('a','a',[op],'op'),true);
 assert.equal(logic.checkComment('a','b',[op],'op'),false);
 assert.equal(logic.checkComment('a','a',[],'op'),false);
});
