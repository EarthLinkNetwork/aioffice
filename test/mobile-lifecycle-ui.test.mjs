import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMain, personalWork } from '../apps/mobile/src/tasks/logic.ts';

const ui = () => import('../apps/mobile/src/screens/lifecycle.ts');
const src = path => readFileSync(new URL('../apps/mobile/src/'+path,import.meta.url),'utf8');
const item = (id,parentId,work,more={})=>({id,parentId,title:id,projectId:'p',kind:'task',role:'owner',work:{key:id,...work},...more});
const all = items=>personalWork(parseMain({kind:'aioffice.tasks',me:{userId:'me'},today:{mine:items,date:'2026-12-27'}})).all;
const card = fields=>({id:'a',title:'部品交換',kind:'interaction',risk:'internal',options:[{id:'wait',label:'再入荷を待つ'}],actions:[],sections:[],summary:'',...fields});
const plan = mode=>({mode,steps:[{title:'方針を決める',issueId:'policy'},{title:'手配する',issueId:'order'}]});
const cases = mode=>all([item('root',null,{state:'todo',plan:plan(mode)}),item('sub','root',{state:'working'}),item('order','root',{state:'review',issueId:'order',cardId:'b'}),item('policy','sub',{state:'review',issueId:'policy',cardId:'a'})]);
const lookup = t=>t.work.cardId ? card({id:t.work.cardId}) : null;

test('今日と秘書で担当が動いている親子・孫を1件にまとめ、先着した後続依頼を数えない',async()=>{
  const {caseGroups}=await ui();
  const list=caseGroups(cases('flow'),lookup);
  assert.equal(list.length,1);
  assert.equal(list[0].root.id,'root');
  assert.deepEqual(list[0].children.map(x=>x.id),['sub','order','policy']);
  assert.deepEqual(list[0].requests.map(x=>x.id),['policy']);
  assert.equal(list[0].section,'answer');
  assert.equal(caseGroups(cases('checklist'),lookup)[0].requests.length,2);
});
test('回答済み、確認中、担当待ちには回答を促さない。別プロジェクト、作業失敗、別の問いは消さない',async()=>{
  const {caseGroups}=await ui();
  const [waiting]=caseGroups(cases('flow'),x=>x.work.cardId==='b'?lookup(x):null);
  assert.equal(waiting.section,'waiting');
  assert.deepEqual(waiting.requests,[]);
  const rows=caseGroups(all([item('a',null,{state:'working'}),item('b','a',{state:'failed'}),item('c','a',{state:'working'},{projectId:'another'}),item('d',null,{state:'review',cardId:'d'})]),lookup);
  assert.deepEqual(rows.map(g=>[g.root.id,g.section]),[['a','mine'],['c','waiting'],['d','answer']]);
});
test('通信断で結果を照合中の依頼では決定を促さず、再取得と会話は残す',async()=>{
  const {caseGroups}=await ui();
  const [g]=caseGroups(cases('flow'),t=>t.work.cardId?card({sections:[{kind:'caution',label:'回答の反映を確認できません',text:'確認中'}]}):null);
  assert.equal(g.section,'waiting');
  assert.deepEqual(g.requests,[]);
  const s=src('screens/Detail.tsx');
  const blocked=s.slice(s.indexOf('{uncertain?'),s.indexOf(':card.questions?.length'));
  assert.match(blocked,/最新の状態を取得/);
  assert.match(blocked,/担当に相談する/);
  assert.doesNotMatch(blocked,/onAct/);
});
test('判断の要点は元の文を使い、質問や長い原文の重複を避け、理由や次の動きを推測しない',async()=>{
  const {decisionFacts}=await ui();
  const c=card({brief:{what:'交換が必要です。',now:'欠品中です。',ask:'再入荷を待ちますか？'},summary:'交換が必要です。',sections:[{kind:'body',full:true,label:'全文',text:'長文'.repeat(200)},{kind:'field',label:'判断基準',text:'予算を超えます。'},{kind:'field',label:'次の動き',text:'担当が在庫を確認します。'}]});
  assert.deepEqual(decisionFacts(c),{context:'交換が必要です。 欠品中です。',reason:'予算を超えます。',next:'担当が在庫を確認します。'});
  assert.deepEqual(decisionFacts(card({summary:'部品交換'})),{context:'',reason:'',next:''});
  assert.equal(decisionFacts(card({summary:'状況です。 推奨理由: 送料が不要です。'})).reason,'送料が不要です。');
  assert.equal(decisionFacts(card({summary:'現在: 購入者の評価待ち\n確認日時: 2026-12-27T10:00:00Z\n根拠: https://example.org'})).context,'購入者の評価待ち');
});
test('確認済みは日付付きのお知らせ・報告だけ。判断や承認操作に転用しない',async()=>{
  const {canAcknowledge}=await ui();
  for(const kind of ['notice','report']){
    assert.ok(canAcknowledge(card({kind,day:'2026-12-27',options:[]})));
    assert.ok(!canAcknowledge(card({kind,options:[]})));
    assert.ok(!canAcknowledge(card({kind,day:'2026-12-27',actions:[{id:'approve'}]})));
  }
  assert.ok(!canAcknowledge(card({kind:'approval',day:'2026-12-27'})));
});
test('1つの会話入力と明示送信。回答履歴は同期の成否と独立に端末の受付を含む',()=>{
  const detail=src('screens/Detail.tsx'), chat=src('screens/Chat.tsx'), composer=src('chat/Conversation.tsx');
  assert.ok(!/keyboardVerticalOffset=\{(?:120|insets.top)|>⋯</.test(detail+chat));
  assert.match(composer,/submitBehavior="newline"/);
  assert.match(composer,/写真・ファイル・カメラ/);
  assert.match(chat,/資料とひな形/);
  assert.match(detail,/回答を送る/);
  assert.match(detail,/確認しました/);
  assert.match(src('screens/History.tsx'),/mergePage\(s.rows,\s*history\)/);
});

test('受信箱でもフローの後続は開けない。チェックリストと単独依頼は残す',async()=>{
  const {inboxScope}=await ui();
  const cards=['a','b','c'].map(id=>card({id}));
  const view=inboxScope(cases('flow'),cards);
  assert.deepEqual(view.cards.map(x=>x.id),['a','c']);
  assert.deepEqual(view.work.map(x=>x.work.cardId),['a']);
  assert.equal(inboxScope(cases('checklist'),cards).cards.length,3);
});

test('通知で直接開いても送信直前にも、同じ工程制御を適用する',async()=>{
  const {stepMessage}=await ui();
  const second=card({id:'b'});
  assert.match(stepMessage('ready',cases('flow'),second),/前の工程/);
  assert.ok(stepMessage('loading',[],second));
  assert.ok(stepMessage('failed',[],second));
  assert.equal(stepMessage('none',[],second),'');
  assert.equal(stepMessage('ready',cases('checklist'),second),'');
  assert.equal(stepMessage('ready',cases('flow'),card({id:'a'})),'');
  const app=src('../App.tsx');
  assert.ok(app.indexOf('stepMessage(tasks.state')>0 && app.indexOf('stepMessage(tasks.state')<app.indexOf('client.act(openCard'));
  assert.match(app.slice(app.indexOf('const renderCard =')), /stepMessage\(tasks.state/);
});
