import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import old from './agent-042.json' with {type:'json'};
import {syncManaged,restoreManaged} from '../packages/aioffice/launcher/lib/managed-templates.mjs';
import {templateText} from '../packages/aioffice/launcher/lib/templates.mjs';
import {caseText} from '../packages/aioffice/launcher/lib/case-format.mjs';

const fixture=(lang='ja')=>old['secretary.'+lang]+'\n\n追加の指示\n\n'+old['case-format.'+lang]+'\n末尾';
function setup(files) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'templates-'));
  const writes=[];
  const pc={companies:async()=>[{id:'c'}],agents:async()=>Object.keys(files).map(id=>({id,name:'Secretary'})),
    instructionsFile:async id=>({content:files[id]}),putInstructionsFile:async(id,v)=>{writes.push(id);files[id]=v;}};
  const opts={dir,lang:'ja',roles:{a:'secretary',b:'secretary'},companyId:'c'};
  return {writes,pc,opts,sync:(extra={})=>syncManaged(pc,{...opts,...extra})};
}
test('0.4.2 を日英混在で更新し、追記を保持。再起動では書かず、復元後も維持',async()=>{
  const f={a:fixture(),b:fixture('en')}, {pc,opts,writes,sync}=setup(f);
  await sync({dryRun:true});assert.equal(writes.length,0);
  assert.equal((await sync()).failed,0);
  for(const [id,l] of [['a','ja'],['b','en']])assert.equal(f[id],templateText('secretary',l).trimEnd()+'\n\n追加の指示\n\n'+caseText(l)+'\n末尾');
  await sync();assert.deepEqual(writes,['a','b']);
  await restoreManaged(pc,opts,'c','a');assert.equal(f.a,fixture());
  await sync();assert.equal(f.a,fixture());
});
test('本文を変えた役割と判断の節はそれぞれ保留し、名前だけで役割を決めない',async()=>{
  const f={a:'編集'+fixture(),b:fixture().replace('<!-- case-format:begin -->','<!-- case-format:begin -->\n独自'),other:fixture()};
  const {sync}=setup(f);const r=await sync();
  assert.ok(f.a.startsWith('編集'+old['secretary.ja']));assert.ok(f.a.includes(caseText('ja')));
  assert.ok(f.b.includes('独自'));assert.ok(f.b.startsWith(templateText('secretary','ja').trimEnd()));
  assert.ok(f.other.startsWith(old['secretary.ja']));
  assert.ok(r.rows.filter(x=>x.held.length).length>=2);
  const prior={...f};await sync();assert.deepEqual(f,prior);
});
test('書き込み直前に本人が変更したら中止。障害復旧後は失敗した担当だけ更新',async()=>{
  const f={a:fixture(),b:fixture()}, {pc,sync,writes}=setup(f);
  const get=pc.instructionsFile;let n=0;
  pc.instructionsFile=id=>{if(id==='a'&&++n===2)f.a+='変更';return get(id);};
  assert.equal((await sync()).failed,1);assert.deepEqual(writes,['b']);
  assert.equal((await sync()).failed,0);assert.deepEqual(writes,['b','a']);assert.ok(f.a.endsWith('変更'));
});
test('読み戻し不一致は成功と数えない。変更後の復元も拒否',async()=>{
  const f={a:fixture()}, {pc,opts,sync}=setup(f);
  pc.putInstructionsFile=async(id,v)=>{f[id]=v+'変更';};
  assert.equal((await sync()).failed,1);
  await assert.rejects(restoreManaged(pc,opts,'c','a'));
  assert.ok(f.a.endsWith('変更'));
});
test('復元時の失敗は再試行でき、成功まで復元済みとしない',async()=>{
  const f={a:fixture()}, {pc,sync,opts}=setup(f);
  await sync();
  const put=pc.putInstructionsFile;
  pc.putInstructionsFile=async()=>{throw Error('offline');};
  await assert.rejects(restoreManaged(pc,opts,'c','a'));
  assert.ok(!(await sync()).rows[0].held.includes('restored'));
  pc.putInstructionsFile=put;
  await restoreManaged(pc,opts,'c','a');
  assert.equal(f.a,fixture());
});
test('最後の照合時の追記を保持し再試行。適用版と保留差分を記録',async()=>{
  const f={a:fixture()}, {pc,sync,opts}=setup(f);
  const get=pc.instructionsFile;let n=0;
  pc.instructionsFile=id=>{if(++n===3)f.a+='変更';return get(id);};
  assert.equal((await sync()).failed,1);
  assert.equal((await sync()).rows[0].held.length,0);
  assert.ok(f.a.endsWith('変更'));
  const data=JSON.parse(fs.readFileSync(path.join(opts.dir,fs.readdirSync(opts.dir)[0])));
  assert.ok(data.managed.role.version&&data.managed.common.version);
  f.a='編集'+f.a;
  const r=(await sync()).rows[0];
  assert.equal(r.diffs[0].line,1);
  assert.ok(!JSON.stringify(r).includes('追加の指示'));
});
test('配布本文の完全一致でのみ社内の役割を特定。独自役割を維持',async()=>{
  for(const k of ['design','research','secretary'])for(const l of ['ja','en']){
    const f={x:old[k+'.'+l]+'\n追記',y:'私の指示  \n'};
    const {sync}=setup(f);
    const cfg={recognizeDistributedRoles:true};
    await sync(cfg);
    assert.ok(f.x.startsWith(templateText(k,l).trimEnd()+'\n追記'));
    assert.ok(f.x.includes(caseText(l)));assert.ok(f.y.startsWith('私の指示  \n'));
    assert.deepEqual((await sync(cfg)).rows.flatMap(r=>r.changes),[]);
  }
});
test('復元が済んで応答だけ失ったら再送なしで復元を確定',async()=>{
  const f={a:fixture()}, {pc,sync,opts,writes}=setup(f);
  await sync();
  const put=pc.putInstructionsFile;
  pc.putInstructionsFile=async(...args)=>{await put(...args);throw Error('offline');};
  await assert.rejects(restoreManaged(pc,opts,'c','a'));
  await restoreManaged(pc,opts,'c','a');
  assert.deepEqual(writes,['a','a']);assert.equal(f.a,fixture());
});

test('直前の配布済み判断手順を日英とも更新し追記は保持する',async()=>{
  const prior=lang=>caseText(lang).split('\n').filter(line=>!/^- (契約の合意・署名|For a contract, skip)/.test(line)).join('\n');
  for(const before of [prior,lang=>prior(lang).split('\n').filter(line=>!/^- (設問ごとに、根拠|子が全部終わっても親の目的|For each question with a supported|Track the owner's decision)/.test(line)).join('\n')]){
  const f={a:'独自\n'+before('ja'),b:'Custom\n'+before('en')};
  const {sync,writes}=setup(f);
  await sync();
  assert.equal(f.a,'独自\n'+caseText('ja'));
  assert.equal(f.b,'Custom\n'+caseText('en'));
  await sync();
  assert.equal(writes.length,2);
  }
});
