import test from 'node:test';
import assert from 'node:assert/strict';
import {kanbanColumns,planView,overlay,lockedStep,personalItems} from '../apps/mobile/src/tasks/logic.ts';
import {casePlan} from '../plugins/mobile/src/case-plan.mjs';
const rows=Array.from({length:14},(_,i)=>({id:'t'+i,projectId:'p',title:'例'+i,status:'todo',kind:'task',assigneeUserId:'u',sortKey:i,can:{status:true},updatedAt:'v1'}));
const root={id:'g',companyId:'c',title:'契約延長',identifier:'TEST-9'};
const stages=['閲覧','確認','合意','送付','更新','本人通知'];
const record=(count=2)=>'office-plan: '+JSON.stringify({mode:'flow',steps:stages.map((title,i)=>({
 title,issue:'TEST-'+(i?i:1),...(i<count?{done:true,evidence:'記録'+i}:{}),
 ...(i===2?{owner:'担当',material:'契約書',reason:'条件変更',deadline:'2027-01-04T00:23:00Z'}:{})}))});

const checked={companyId:'c',parentId:'g',id:'one',title:'個別契約書の確認依頼',identifier:'TEST-1',status:'done',completedAt:'2026-01-01T00:00:00Z'};
const consent={companyId:'c',parentId:'g',id:'two',title:'個別契約書に合意する',identifier:'TEST-2',status:'blocked'};
test('旧契約の確認実績から次の承認へ。子の回答数で完了させない',()=>{
 const plan=casePlan({...root,description:record()},[consent],new Set(['TEST-2']));
 assert.equal(plan.steps[2].material,'契約書');
 assert.ok(!casePlan(root,[consent],new Set(['TEST-2']),[checked]).steps[1].done);
 const parent={...rows[0],work:{plan}};
 const child={...rows[1],parentId:parent.id,work:{issueId:'two',state:'review',cardId:'pending'}};
 const view=planView(parent,[parent,child]);
 assert.equal(view.done,2);assert.equal(view.current,2);
 assert.equal(view.decision,child);assert.equal(lockedStep(child,[parent,child]),false);
 for(const invalid of [{...checked,status:'cancelled'},{...checked,companyId:'other'},{...checked,parentId:'other'},{...checked,completedAt:null}]){
   assert.equal(casePlan(root,[consent],new Set(),[invalid]).steps[0].done,false);
 }
 assert.equal(casePlan(root,[consent],new Set(['TEST-1']),[checked]).steps[0].done,false);
 assert.equal(casePlan(root,[consent],new Set(),[]).steps[0].done,false);
});
test('14件を4列に描き、7回の移動・端の自動送り・取消・拒否・更新競合を扱う',async()=>{
 const {boardMove,dropColumn,edgeSpeed}=await import('../apps/mobile/src/tasks/board.ts');
 let items=rows;
 assert.deepEqual(kanbanColumns(items).map(x=>x.items.length),[14,0,0,0]);
 assert.equal(dropColumn(250,0,240,300),1);assert.equal(dropColumn(-1,0,240,300),null);
 assert.equal(dropColumn(235,0,240,300),null);assert.equal(dropColumn(25,240,240,300),1);
 assert.ok(edgeSpeed(297,300)>0&&edgeSpeed(4,300)<0);assert.equal(edgeSpeed(150,300),0);
 for(let i=0;i<7;i++){
   const x=items[i], action=boardMove(x,x,'doing',items);
   assert.equal(action.rowVersion,'v1');
   const result=overlay(items,[{...action,clientActionId:String(i)}]);
   assert.equal(result[i].status,'doing');assert.equal(overlay(items,[])[i].status,'todo');
   items=items.map(t=>t.id===x.id?{...t,status:action.input.status}:t);
 }
 assert.deepEqual(kanbanColumns(JSON.parse(JSON.stringify(items))).map(x=>x.items.length),[7,7,0,0]);
 const x=items[0];
 for(const other of [undefined,{...x,sent:true},{...x,updatedAt:'v2'},{...x,work:{state:'review'}},{...x,can:{status:false}},{...x,archived:true}])assert.equal(boardMove(x,other,'done',items),null);
 assert.equal(boardMove(x,x,'doing',items),null);
 assert.equal(boardMove(x,x,'cancelled',items),null);
});

// TSX の画面とハンドルのイベントを動かす。RN のレイアウトと時計だけ固定する。
test('画面で横4列に描画し空列へ移動、移動中止、権限なし、完了後の再同期', async()=>{
 const {transformSync}=await import('esbuild');
 const fs=await import('node:fs');
 const logic=await import('../apps/mobile/src/tasks/logic.ts');
 const board=await import('../apps/mobile/src/tasks/board.ts');
 const receipt=await import('../apps/mobile/src/tasks/receipt.ts');
 const jsx=(type,props)=>({type,props});
 const imports={'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'Fragment'},'react-native':{View:'View',ScrollView:'ScrollView',Pressable:'Pressable'},
   react:{useMemo:f=>f(),useState:v=>[typeof v==='function'?v():v,()=>{}],useRef:v=>({current:v}),useEffect(){}},
   '../ui':{T:'T',Btn:'Btn',Sheet:'Sheet'},'../tasks/receipt':receipt,'../tasks/logic':logic,'../tasks/board':board,
   '../tasks/ReceiptContext':{useReceipts:()=>({read:()=>null})},'../theme':{useColors:()=>({})}};
 const screen=name=>{
   const code=fs.readFileSync(new URL('../apps/mobile/src/screens/'+name+'.tsx',import.meta.url),'utf8');
   const mod={exports:{}};
   new Function('module','require',transformSync(code,{loader:'tsx',jsx:'automatic',format:'cjs'}).code)(mod,key=>imports[key]??{});
   return mod.exports;
 };
 const {TaskBoard}=imports['./TaskBoard']=screen('TaskBoard');
 const {TasksProject}=screen('Tasks');
 const walk=v=>Array.isArray(v)?v.flatMap(walk):!v||typeof v!=='object'||v.type==='Sheet'?[]:[v,...walk(v.props?.children)];
 const tasks={main:{projects:[{id:'p'}],me:{userId:'u'},today:{date:'2026-12-29',mine:rows,doing:[],due:[]}},docs:{p:{items:[...rows,{...rows[0],id:'other',assigneeUserId:'v'}],labels:[],people:[]}},denied:[],pending:[]};
 const sent=[];
 const project=walk(TasksProject({personal:'kanban',projectId:'all',tasks,nav:{},onSend:a=>sent.push(a)}));
 const props=project.find(x=>x.type===TaskBoard).props;
 assert.equal(props.items.length,14);
 imports.react.useState=v=>[v===0?300:v,()=>{}];
 const nodes=walk(TaskBoard(props));
 assert.ok(nodes.some(n=>n.type==='ScrollView'&&n.props.horizontal));
 assert.deepEqual(nodes.filter(n=>n.props.testID).map(n=>n.props.testID),['lane-todo','lane-doing','lane-waiting','lane-done']);
 const handles=nodes.filter(n=>n.props.onResponderGrant);
 assert.equal(handles.length,14);
 const frame=nodes.find(n=>n.props.collapsable===false);
 frame.props.ref.current={measureInWindow:cb=>cb(10,10,300,620)};
 const ev=pageX=>({nativeEvent:{pageX,pageY:100}});
 const h=handles[0].props;
 h.onResponderGrant(ev(60));h.onResponderMove(ev(276));h.onResponderTerminate();
 assert.equal(sent.length,0);
 h.onResponderGrant(ev(60));h.onResponderMove(ev(276));h.onResponderRelease(ev(276));
 assert.equal(sent.length,0);
 h.onResponderGrant(ev(60));await new Promise(r=>setTimeout(r,420));h.onResponderMove(ev(276));h.onResponderRelease(ev(276));
 assert.equal(sent.length,1);assert.equal(sent[0].input.status,'doing');
 assert.equal(walk(TaskBoard({...props,items:[{...rows[0],can:{status:false}}]})).filter(n=>n.props.onResponderGrant).length,0);
 const done={...rows[0],status:'done',completedAt:'2026-12-29T04:00:00Z'};
 assert.equal(personalItems([done],tasks.main).length,0);
 assert.equal(personalItems([done],tasks.main,true).length,1);
});
test('承認待ち・進行中は元の未着手列と分け、案件は一枚で現在の工程に合わせる',()=>{
 const parent={...rows[0],work:{state:'todo',plan:{mode:'flow',steps:[{title:'確認',done:true},{title:'合意',issueId:'q'}]}}};
 const child={...rows[1],parentId:parent.id,work:{issueId:'q',cardId:'a',state:'review'}};
 const queued={...rows[2],work:{state:'working'}};
 assert.deepEqual(kanbanColumns([parent,queued],[parent,child,queued]).map(l=>l.items.length),[0,1,1,0]);
 assert.deepEqual(kanbanColumns([parent]).map(l=>l.items.length),[0,1,0,0]);
});

test('一覧に収まらない工程を親の全文から読み直す。未確認・別人・別会社・復旧・完了後も照合',async()=>{
 const {createLinkedWork}=await import('../plugins/mobile/src/linked-work.mjs');
 const intro='案内'.repeat(700);
 const issues=new Map([['g',{...root,description:intro.slice(0,1200)}],['two',{...consent,description:'前の段: TEST-1'}]]);
 const ds=[{item:{kind:'approval',card:{title:'合意',summary:'TEST-2：個別契約',actions:[{}]}},bindingId:'b',userId:'u',cardId:'approval:a',requestVersion:'1'}];
 const db=new Map();
 let source;
 const ctx={state:{get:async k=>structuredClone(db.get(JSON.stringify(k))),set:async(k,v)=>db.set(JSON.stringify(k),structuredClone(v))},
   issues:{get:async (ref,c)=>{if(!source || ref!=='g'||c!=='c')throw Error('missing');return source}}};
 const w=createLinkedWork({ctx});
 w.setOwner('c','u',true);
 const full={...root,description:intro+'\n'+record()};
 const batch=()=>w.batch('c','b','u');
 const plan=async()=> (await w.plansFor('c','u')).plans[0]?.plan;
 for(source of [null,{...full,assigneeUserId:'other'},{...full,companyId:'other'},{...full,id:'wrong'}]){
   await w.cards('c',ds,{complete:true,issues});
   assert.ok(!(await batch()).some(r=>r.cardId&&!r.inactive));
 }
 source={...full,assigneeUserId:'other'};
 issues.set('g',source);
 await w.cards('c',ds,{complete:true,issues});
 assert.ok(!(await batch()).some(r=>r.cardId&&!r.inactive));
 issues.set('g',{...root,description:intro.slice(0,1200)});
 source=full;
 await w.cards('c',ds,{complete:true,issues});
 assert.equal((await batch()).find(r=>r.cardId)?.parentKey,'issue:g');
 assert.equal((await plan()).steps.filter(s=>s.done).length,2);
 await w.cards('c',ds,{complete:false,issues:new Map()});
 assert.equal((await batch()).find(r=>r.cardId)?.parentKey,'issue:g');
 source=null;
 await w.cards('c',ds,{complete:true,issues});
 assert.equal((await plan()).steps.filter(s=>s.done).length,2);
 assert.ok((await plan()).steps.every(x=>!x.material&&!x.issueId));
 assert.ok(!(await batch()).some(r=>r.cardId&&!r.inactive));
 issues.delete('two');
 for(const count of [2,3,4,5,6]){
   source={...root,description:intro+'\n'+record(count)};
   await w.cards('c',[],{complete:true,issues,resolvedCards:new Set(['approval:a'])});
   assert.ok(!(await batch()).some(r=>r.cardId&&!r.inactive&&r.state==='review'));
   assert.equal((await plan()).steps.filter(s=>s.done).length,count);
 }
});

test('本人に割当済みの親の初回も短縮されていない本文を使う',async()=>{
 const {createLinkedWork}=await import('../plugins/mobile/src/linked-work.mjs');
 const row={...root,title:'書類の準備',assigneeUserId:'u',description:'案内'.repeat(600)};
 const db=new Map();
 const ctx={state:{get:async k=>structuredClone(db.get(JSON.stringify(k))),set:async(k,v)=>db.set(JSON.stringify(k),structuredClone(v))},
   issues:{get:async id=>id===row.id?{...row,description:row.description+'続き\n'+record()}:null}};
 const w=createLinkedWork({ctx});w.setOwner('c','u',true);
 await w.cards('c',[{item:{kind:'mine',rows:[row],only:['b']},bindingId:'b',userId:'u'}],{complete:true,issues:new Map([[row.id,row]])});
 assert.equal((await w.plansFor('c','u')).plans[0].plan.steps[2].owner,'担当');
});
