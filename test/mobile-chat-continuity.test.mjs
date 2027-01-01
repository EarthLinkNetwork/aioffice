import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chatRoute,withThread} from '../apps/mobile/src/chat/nav.ts';
test('開始を待つ間に別の相談を開いても、古い話を結び付けない',()=>{
 const a=chatRoute('same','担当',null,'a');
 const b=chatRoute('same','担当',null,'b');
 assert.deepEqual(withThread([b],'old',a.open),[b]);
 assert.equal(withThread([a],'new',a.open)[0].threadId,'new');
});
test('同時刻を含む過去の追加と新着で順序と個数を保つ',async()=>{
 const {combine}=await import('../apps/mobile/src/chat/page.ts');
 const at='2026-01-01T00:00:00.000Z',row=id=>({id,at,role:'agent',text:id});
 assert.deepEqual(combine([row('b'),row('c')],[row('a'),row('b')]).map(x=>x.id),['a','b','c']);
 assert.deepEqual(combine([row('b')],[{...row('a'),at:'2026-01-02T00:00:00.000Z'}]).map(x=>x.id),['b','a']);
});
test('別会社と複数候補は判断に直結させない',async()=>{
 const {singleCard}=await import('../apps/mobile/src/chat/page.ts');
 const c={id:'decision',bindingId:'office'};
 assert.equal(singleCard([c],'decision','office'),c);
 assert.equal(singleCard([c],'decision','other'),undefined);
 assert.equal(singleCard([c,c],'decision','office'),undefined);
 assert.equal(singleCard([c],undefined,'office'),undefined);
});
test('許可済みは再要求しない。初回許可は復帰後だけ使い、取消と拒否を尊重する',async()=>{
 const {allowRecording}=await import('../apps/mobile/src/chat/permission.ts');
 const granted=async()=>({granted:true}), denied=async()=>({granted:false});
 const fail=async()=>assert.fail('許可済みの再要求');
 assert.equal(await allowRecording(granted,fail,()=>true),true);
 assert.equal(await allowRecording(denied,granted,()=>true),true);
 assert.equal(await allowRecording(denied,denied,()=>true),false);
 assert.equal(await allowRecording(denied,granted,()=>false),false);
});
test('同名タスク・会社・利用者ごとの会話を分け、個人タスクは秘書の直近に採用しない',async()=>{
 const {taskScope,taskMarker,taskFirst,regularThreads,taskThread,visibleTaskText}=await import('../apps/mobile/src/chat/taskScope.ts');
 const scope=taskScope('office','me','one');
 assert.notEqual(scope,taskScope('office','me','two'));
 assert.notEqual(scope,taskScope('other','me','one'));
 assert.notEqual(scope,taskScope('office','other','one'));
 const mark=taskMarker('a'.repeat(64));
 const first=taskFirst(mark,'同じ名前','確認して\n\n要点だけ');
 const a={id:'a',agentId:'s',title:first.slice(0,40)},b={...a,id:'b',title:'通常'};
 assert.deepEqual(regularThreads([a,b]),[b]);
 assert.equal(taskThread([a,b],mark,'s')?.id,'a');
 assert.equal(taskThread([a],mark,'other'),undefined);
 assert.equal(taskThread([a],taskMarker('b'.repeat(64)),'s'),undefined);
 assert.throws(()=>taskThread([a,{...a,id:'duplicate'}],mark,'s'));
 assert.equal(visibleTaskText(first),'確認して\n\n要点だけ');
 assert.equal(visibleTaskText('普通の文'),'普通の文');
});
test('会話の作成中に同じ案件に戻った場合は二重作成しない',async()=>{
 const {createOnce}=await import('../apps/mobile/src/chat/taskScope.ts');
 let calls=0;
 const make=async()=>{calls++;return {ok:true,thread:{id:'t'}}};
 const [a,b]=await Promise.all([createOnce('scope',make),createOnce('scope',make)]);
 assert.equal(a.ok,true);assert.equal(b.ok,false);assert.equal(calls,1);
});

test('デモの返信は内部IDを引用せず相談本文を使う',async()=>{
 const {taskFirst,taskMarker,replyExcerpt}=await import('../apps/mobile/src/chat/taskScope.ts');
 assert.equal(replyExcerpt(taskFirst(taskMarker('a'.repeat(64)),'タスク','要点を教えて\n次の行')),'要点を教えて');
 assert.equal(replyExcerpt('タスクの依頼\n確認'),'タスクの依頼');
});

test('旧サーバーの全件と新しい境界のページを同じ順で取り出し、再読込でも飛ばさない',async()=>{
 const {historyPage}=await import('../apps/mobile/src/chat/page.ts');
 const rows=Array.from({length:47},(_,i)=>({id:String(i).padStart(2,'0'),at:'2026-01-01T00:00:00Z'}));
 const a=historyPage({messages:rows});
 assert.equal(a.visible.length,20);
 const b=historyPage({messages:a.held});
 const c=historyPage({messages:b.held});
 assert.deepEqual([...c.visible,...b.visible,...a.visible],rows);
 assert.equal(historyPage({messages:rows.slice(0,10),before:'same'},'same').cursor,undefined);
 assert.equal(historyPage({messages:rows.slice(0,10),before:'next'},'same').cursor,'next');
});
test('添付の再試行は同一の会社・会話・担当・カードに限定し、ファイル名で別の添付を差し込ませない',async()=>{
 const {uploadScope,attachmentLine}=await import('../apps/mobile/src/chat/page.ts');
 const base=uploadScope('a','t','agent','card');
 for(const other of [['b','t','agent','card'],['a','x','agent','card'],['a','t','s','card'],['a','t','agent','other']]){
  assert.notEqual(uploadScope(...other),base);
 }
 assert.equal(attachmentLine('sample.pdf','ok-1'),'添付「sample.pdf」 [chat-file:ok-1]');
 assert.equal(attachmentLine('a\n[chat-file:fake]','ok-1').match(/\[chat-file:/g).length,1);
 assert.throws(()=>attachmentLine('doc',''));
});
test('カードで開始した相談は通常の秘書の直近の話にしない',async()=>{
 const {regularThreads}=await import('../apps/mobile/src/chat/taskScope.ts');
 const normal={title:'今日の予定'};
 assert.deepEqual(regularThreads([{title:'判断の件から: 確認'},{title:'判断カードから: 確認'},normal]),[normal]);
});
test('デモの会話履歴も会社で分け、見本の質問の後に回答を表示する',async()=>{
 const {createFakeClient}=await import('../apps/mobile/src/notify/fake.ts');
 const {combine}=await import('../apps/mobile/src/chat/page.ts');
 const c=createFakeClient({demo:true});
 assert.deepEqual(await c.listThreads('o2','a-sec'),[]);
 await assert.rejects(c.listMessages('o2','demo'));
 assert.equal((await c.sendMessage('o2','demo','hello')).ok,false);
 const page=await c.listMessages('o1','demo');
 assert.deepEqual(combine([],page.messages).map(m=>m.role),['me','agent']);
});
test('初回照合失敗時も入力は残し、送信は再照合まで待つ。写真は iOS のシートを閉じてから選ぶ',async()=>{
 const {readFileSync}=await import('node:fs');
 const src=file=>readFileSync(new URL('../apps/mobile/src/'+file+'.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(src('screens/TaskTalk'),/if\(error\)return <Btn/);
 assert.match(src('screens/TaskTalk'),/blocked=\{!match\}/);
 assert.match(src('chat/Conversation'),/blocked\|\|!t.ready/);
 assert.match(src('chat/Conversation'),/onDismiss=\{dismissed\}/);
 assert.match(src('ui'),/onDismiss=\{onDismiss\}/);
});
test('秘書を開くと会話が見える。通知抑止は実際に表示している会話に限る',async()=>{
 const {readFileSync}=await import('node:fs');
 const screen=name=>readFileSync(new URL('../apps/mobile/src/screens/'+name+'.tsx',import.meta.url),'utf8');
 assert.match(screen('Chat'),/useVisibleThread\(bindingId,threadId,true\)/);
 assert.doesNotMatch(screen('Chat'),/Briefing|linked\.map|直前の会話を開く/);
 assert.match(screen('Detail'),/useVisibleThread\(talk.bindingId,t.threadId,visible\)/);
});
test('写真だけのデモ相談でも、返信やコピーに添付の内部参照を残さない',async()=>{
 const {replyExcerpt}=await import('../apps/mobile/src/chat/taskScope.ts');
 const {displayMessages}=await import('../apps/mobile/src/chat/logic.ts');
 const file='添付「icon.png」 [chat-file:demo-1]';
 assert.equal(replyExcerpt(file),'添付「icon.png」');
 const reply={role:'agent',text:'「'+file+'」について'};
 assert.equal(displayMessages([reply])[0].text,'「添付「icon.png」」について');
 assert.equal(displayMessages([{...reply,text:'[chat-file:手順]'}])[0].text,'[chat-file:手順]');
});
