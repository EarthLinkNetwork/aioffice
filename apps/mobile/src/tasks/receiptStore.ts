import type {Card} from '../card';
import type {ActResult,ResolvedCard} from '../notify/client';
import {reconcile,restore,versionOf,failureOf,type Entry} from './receipt.ts';

type Storage={
  read:()=>Promise<string|null>;
  write:(data:string)=>Promise<void>;
  clear:()=>Promise<void>;
};

// 同じ接続の全画面で一つだけ持つ。保存順と送信順を独立させ、遅れて返った一件で別の回答を失わない。
export function receiptStore(office:string,storage:Storage,failed:()=>void,recheckDelay=45_000){
  const listeners=new Set<()=>void>();
  let rows:Entry[]=[];
  let writes=Promise.resolve();
  // GET /cards は未読だけを返す。受付時は同じ版に既読が付く。
  // 送信と取得が行き違うため、時間を離した再取得で同じ未読が続く時だけ再選択を許す。
  const unread=new WeakMap<Entry,number>();
  let closed=false;
  let loading:Promise<void>|undefined;
  const publish=(next:Entry[])=>{
    rows=next;
    for(const fn of listeners)fn();
  };
  function save(next:Entry[]){
    if(closed)return writes;
    publish(next);
    const data=JSON.stringify(next);
    writes=writes.then(()=>storage.write(data)).catch(failed);
    return writes;
  }
  const ready=()=>loading??=storage.read().then(raw=>{
    if(!closed)publish(restore(raw,office));
  }).catch(failed);
  return {
    snapshot:()=>rows,
    subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn);};},
    ready,
    sync(cards:Card[],history:ResolvedCard[]|null,now=Date.now()){
      const next=reconcile(rows,cards,history??[],office).filter(row=>{
        if(row.state!=='uncertain')return true;
        const card=cards.find(c=>c.bindingId===office&&c.id===row.id&&versionOf(c)===row.requestVersion);
        if(!history||!card||failureOf(card)?.label==='回答の反映を確認できません'){
          unread.delete(row);
          return true;
        }
        const first=unread.get(row);
        if(first===undefined||now<first){unread.set(row,now);return true;}
        return now-first<recheckDelay;
      });
      if(JSON.stringify(rows)!==JSON.stringify(next))void save(next);
    },
    async submit(entry:Entry,send:()=>Promise<ActResult>,notice=false):Promise<ActResult>{
      await ready();
      if(closed||entry.bindingId!==office)return {ok:false,message:'接続を確認してください'};
      const same=(r:Entry)=>r.id===entry.id&&r.requestVersion===entry.requestVersion;
      if(rows.some(same))return {ok:false,message:'受付状況を確認しています。再送は不要です'};
      // 書き込み中に終了しても、次回は照合に戻る。自由記述・添付は保持しない。
      // 既読は冪等で、通信断が起きても未確認の回答として復元しない。
      if(notice)publish([...rows,entry]);
      else void save([...rows,entry]);
      let result:ActResult;
      try {result=await send();}
      catch {result={ok:false,uncertain:!notice,message:'通信できませんでした。受付を確認してください'};}
      if(closed||!rows.includes(entry))return result;
      const next=rows.filter(r=>r!==entry);
      if(result.ok)next.push({...entry,state:notice?'seen':'accepted'});
      else if(result.uncertain)next.push({...entry,state:'uncertain'});
      await save(next);
      return result;
    },
    async clear(){
      closed=true;
      publish([]);
      await writes;
      await storage.clear();
    }
  };
}
