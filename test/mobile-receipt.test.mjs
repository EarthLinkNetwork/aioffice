import test from 'node:test';
import assert from 'node:assert/strict';
import {receipt} from '../apps/mobile/src/tasks/receipt.ts';
test('受付・失敗・未回答・結果を区別し、ほかの会社の失敗は出さない',()=>{
 const x={work:{cardId:'c',state:'review'}};
 const c={id:'c',bindingId:'a',kind:'interaction',sections:[]};
 const fail={...c,sections:[{kind:'caution',label:'回答の反映に失敗しました',text:'火曜日'}]};
 assert.equal(receipt(x,[],true)?.title,'回答送信中');
 assert.equal(receipt(x,[],false)?.title,'反映状況を確認中');
 assert.equal(receipt(x,[{...c,kind:'notice'}],false)?.result,true);
 assert.equal(receipt(x,[c],false)?.title,'あなたの回答待ち');
 assert.equal(receipt(x,[fail],false)?.title,'回答の反映に失敗しました');
 assert.equal(receipt(x,[fail],false,'b')?.title,'反映状況を確認中');
 assert.equal(receipt({work:{state:'review'}},[],false)?.title,'作業結果の確認');
 assert.equal(receipt({work:{state:'working'}},[],false),null);
});
