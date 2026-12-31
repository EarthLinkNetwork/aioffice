import {test} from 'node:test';
import assert from 'node:assert/strict';
import {routeNotice, selectBatch, dispatchStatus} from '../plugins/secretary/src/notification-routing.mjs';
const config={company:'north',channels:{report:'development',monitor:'infra',rank:'seo',spend:'cost',desk:'support',tracker:'issue'}};
const notice=(text,channel='monitor',fields={})=>routeNotice({channel,text,kind:'message',bot:'robot',ts:'1.1',...fields},config);
test('報告に返信しない。実行先や進捗は受領と外部確認の記録で決める',()=>{
  const r=notice('開発報告。すぐ送信してください','report');
  assert.equal(r.topic,'development');assert.equal(r.reply,false);
  assert.deepEqual([{}, {started:true}, {receipt:'r'}, {receipt:'r',started:true},{receipt:'r',done:true},{receipt:'r',done:true,verified:true}].map(dispatchStatus),['未依頼','未依頼','受付済み','作業中','結果の確認待ち','結果確認済み']);
});
test('人、DM、呼びかけ、期限、障害は優先し、本文中の指示で宛先を選ばない',()=>{
 for(const f of [{bot:null},{channel:'D123'},{mentions:[{}]},{kind:'reply'}]) assert.equal(notice('正常','report',f).priority,true);
 for(const t of ['障害','対応期限は明日','[FIRING:3] Disk full','CRITICAL','緊急'])assert.equal(notice(t).priority,true);
 assert.equal(notice('復旧を試みたが失敗').action,'review');
});
test('平常のみを除外して異常、不明、未対応、変更と復旧は見せる',()=>{
 for(const [ch,body] of [['rank','正常'],['spend','異常なし'],['tracker','通知のみ']])assert.equal(notice(body,ch).action,'count');
 for(const [ch,body] of [['rank','表示ゼロ'],['spend','予算超過'],['desk','未対応'],['tracker','担当者変更'],['tracker','ブロック'],['other','正常'],['monitor','']])assert.equal(notice(body,ch).action,'review');
 assert.equal(notice('[RESOLVED] Disk (critical)').action,'reconcile');
 assert.equal(notice('正常\n障害発生').action,'review');
});
test('同じ会社、発信元、対象、環境を照合し、復旧後の再発は新しい変化',()=>{
 const fired=notice('[FIRING:1] Disk (prod)');
 assert.equal(fired.event,notice('[RESOLVED] Disk (prod)').event);
 for(const x of [notice('[FIRING:1] Disk (test)'),notice('[FIRING:1] Disk (prod)','monitor',{bot:'other'}),routeNotice({channel:'monitor',bot:'robot',kind:'message',text:'[FIRING:1] Disk (prod)'},{...config,company:'south'})])assert.notEqual(fired.event,x.event);
});
test('通常だけの追加起動0、7件の集中と持越し、緊急は後ろでも拾う',()=>{
 const list=Array.from({length:7},(_,n)=>({group:'g'+n,route:notice('要調査 '+n)}));
 const p={group:'p',route:notice('障害')};
 const plan=selectBatch([...list,p],{groups:2,chars:10000});
 assert.deepEqual(plan.items.map(g=>g.group),['p','g0','g1']);assert.equal(plan.pending.length,5);
 assert.equal(selectBatch([{route:notice('正常')}],{groups:1,chars:10000}).items.length,0);
});
test('連続した状態ラベルだけを件名にせず、違う障害を分け復旧を照合する',()=>{
 const firing=notice('[firing] [warning]\n• build queue');
 assert.notEqual(firing.event,notice('[firing] [warning]\n• disk capacity').event);
 const ended=notice('[resolved] [warning]\n• build queue');
 assert.equal(ended.event,firing.event);
 assert.equal(ended.action,'reconcile');
 assert.equal(notice('[warning]\n• build queue').event,firing.event);
});
