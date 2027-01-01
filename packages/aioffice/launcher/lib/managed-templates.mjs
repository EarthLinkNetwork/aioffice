// 役割は作成時の ID で特定し、管理部分の元の長さと本文の指紋で照合する。
// 個別の追記を含む全文は復元用のローカル控えだけに保存する。
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import previous from '../../templates/previous.json' with {type:'json'};
import {TEMPLATES,templateText} from './templates.mjs';
import {CASE_MARK,caseText,isAiAgent,upsertCase} from './case-format.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');
const signature=(key,text)=>({key,version:'sha256:'+hash(text),size:text.length,hash:hash(text)});
const current=Object.fromEntries(['ja','en'].flatMap(l=>[
  ['case-format.'+l,caseText(l)],...Object.keys(TEMPLATES).map(k=>[k+'.'+l,templateText(k,l).trimEnd()])
]));
const catalog=[...Object.entries(current).map(([key,text])=>signature(key,text)),...previous];
const disk=(dir,c,id)=>path.join(dir,hash(JSON.stringify([c,id]))+'.json');
function read(file){
  try{return JSON.parse(fs.readFileSync(file,'utf8'));}
  catch(e){if(e.code!=='ENOENT')throw e;return {};}
}
function save(file,value){
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const tmp=file+'.'+randomUUID();
  fs.writeFileSync(tmp,JSON.stringify(value),{mode:0o600,flag:'wx'});
  fs.renameSync(tmp,file);
}
function section(text){
  const hits=mark=>[...text.matchAll(new RegExp('^'+mark,'gm'))];
  const a=hits(CASE_MARK.begin),b=hits(CASE_MARK.end);
  if(!a.length&&!b.length)return null;
  if(a.length!==1||b.length!==1||a[0].index>=b[0].index)return false;
  return text.slice(a[0].index,b[0].index+CASE_MARK.end.length);
}
function plan(text,prior,role,lang){
  const diffs=[];
  // 差分の行範囲と配布側の文だけを返す。個別指示をブラウザやログへ送らない。
  const diff=(part,was,target,held)=>{
    const a=was?was.split('\n'):[],b=target.split('\n');
    let i=0,j=0;
    while(i<a.length && a[i]===b[i])i++;
    while(j<Math.min(a.length,b.length)-i && a[a.length-1-j]===b[b.length-1-j])j++;
    diffs.push({part,held,line:i+1,removed:a.length-i-j,added:b.length-i-j,proposal:b.slice(i,b.length-j).join('\n')});
  };
  const held=[], changes=[], managed={...prior};
  const candidates=(part,key)=>prior[part]?[prior[part]]:catalog.filter(x=>x.key.startsWith(key+'.'));
  const update=(part,key,was)=>{
    const target=current[key];
    if(!target)throw Error('unknown template');
    managed[part]=signature(key,target);
    if(target!==was)diff(part,was,target,false);
    if(target!==was)changes.push({part,from:was?hash(was).slice(0,12):null,to:managed[part].hash.slice(0,12),delta:target.length-was.length});
    return target;
  };
  let next=text;
  if(role||prior.role){
    const match=candidates('role',role).find(r=>r.key.startsWith(role+'.') &&
      hash(text.slice(0,r.size))===r.hash && (!text[r.size]||text[r.size]==='\n'||text.slice(r.size,r.size+2)==='\r\n'));
    if(match){
      lang=match.key.split('.')[1];
      next=update('role',match.key,text.slice(0,match.size))+text.slice(match.size);
    }else {
      held.push('role-edited');
      const key=prior.role?.key||role+'.'+lang;
      if(current[key])diff('role',text.split(CASE_MARK.begin)[0].trimEnd(),current[key],true);
    }
  }
  const block=section(next);
  if(block===false)held.push('broken-marks');
  else if(block===null && !prior.common) {
    const target=update('common','case-format.'+lang,'');
    const pos=next.split('\n').findIndex(x=>CASE_MARK.before.some(mark=>x.startsWith(mark)));
    const offset=pos<0 ? next.length : next.split('\n').slice(0,pos).join('\n').length+(pos?1:0);
    const before=next.slice(0,offset);
    next=before+(before.endsWith('\n\n')?'':before.endsWith('\n')?'\n':'\n\n')+target+(pos<0?'\n':'\n\n')+next.slice(offset);
  }else{
    const match=block && candidates('common','case-format').find(r=>r.hash===hash(block));
    if(match)next=upsertCase(next,update('common',match.key,block));
    else {
      held.push('common-edited');
      diff('common',block||'',current[prior.common?.key||'case-format.'+lang],true);
    }
  }
  return {next,managed,changes,held,diffs};
}
const list=j=>Array.isArray(j)?j:j.items;
const content=async(pc,id)=>(await pc.instructionsFile(id))?.content;
async function one(pc,opts,c,a,row){
  const file=disk(opts.dir,c,a.id);
  const state=read(file);
  const text=await content(pc,a.id);
  if(typeof text!=='string')return row.held.push('missing');
  if(state.restoring){
    if(text!==state.backup.before)return row.held.push('restore-incomplete');
    if(!opts.dryRun)save(file,{managed:state.backup.prior,paused:true});
    return row.held.push('restored');
  }
  if(state.paused)return row.held.push('restored');
  // 書き込み成功後、読戻しや記録の途中で停止した場合のみ、控えから確定する。
  if(state.pending){
    if(hash(text)===state.pending.after){
      state.managed=state.pending.managed;
      state.backup=state.pending;
    }else if(text!==state.pending.before)return row.held.push('concurrent-edit');
    delete state.pending;
    if(!opts.dryRun)save(file,state);
  }
  let role=c===opts.companyId && Object.hasOwn(opts.roles||{},a.id)?opts.roles[a.id]:null;
  if(!role && opts.recognizeDistributedRoles){
    const matches=new Set(catalog.filter(r=>!r.key.startsWith('case-format.')&&hash(text.slice(0,r.size))===r.hash&&(!text[r.size]||text[r.size]==='\n')).map(r=>r.key.split('.')[0]));
    role=state.managed?.role?.key.split('.')[0] || (matches.size===1?[...matches][0]:null);
  }
  const p=plan(text,state.managed||{},role,opts.lang);
  row.diffs=p.diffs;row.held=p.held;row.changes=p.changes;
  if(opts.dryRun)return;
  if(p.next!==text){
    if(await content(pc,a.id)!==text)throw Error('concurrent edit');
    state.pending={before:text,after:hash(p.next),managed:p.managed,prior:state.managed,at:new Date().toISOString()};
    save(file,state);
    try{
      if(await content(pc,a.id)!==text)throw Error('concurrent edit');
    }catch(e){
      delete state.pending;
      save(file,state);
      throw e;
    }
    await pc.putInstructionsFile(a.id,p.next,text);
    if(await content(pc,a.id)!==p.next)throw Error('verify failed');
    state.backup=state.pending;
    delete state.pending;
  }
  if(p.next!==text||JSON.stringify(state.managed)!==JSON.stringify(p.managed))
    save(file,{...state,managed:p.managed});
}
export async function syncManaged(pc,opts){
  const result={rows:[],failed:0};
  for(const {id:c} of list(await pc.companies())){
    const agents=list(await pc.agents(c));
    for(const a of agents.filter(isAiAgent)){
      const row={company:c,id:a.id,held:[],changes:[]};
      result.rows.push(row);
      try{await one(pc,opts,c,a,row);}
      catch(e){
        if(e.status===404 && !row.changes.length)row.held.push('missing');
        else {row.failed=true;result.failed++;row.held.push('retry');}
      }
    }
  }
  return result;
}
export async function restoreManaged(pc,opts,c,id){
  const file=disk(opts.dir,c,id),state=read(file),b=state.backup;
  if(!b||state.pending||state.paused||!list(await pc.agents(c)).some(a=>a.id===id&&isAiAgent(a)))throw Error('no matching backup');
  const now=await content(pc,id);
  if(state.restoring && now===b.before)return save(file,{managed:b.prior,paused:true});
  if(hash(now)!==b.after)throw Error('changed since update');
  save(file,{...state,restoring:true});
  if(hash(await content(pc,id))!==b.after)throw Error('changed during restore');
  await pc.putInstructionsFile(id,b.before,now);
  if(await content(pc,id)!==b.before)throw Error('restore verification failed');
  save(file,{managed:b.prior,paused:true});
}
