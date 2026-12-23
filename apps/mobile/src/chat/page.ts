import type {ChatMessage} from '../notify/client';
import type {Card} from '../card';

export const PAGE_SIZE = 20;
export function combine(old:ChatMessage[], fresh:ChatMessage[]) {
  const unique=new Map([...old,...fresh].map(m=>[m.id,m]));
  return Array.from(unique.values()).sort((a,b)=>a.at===b.at
    ? (a.id<b.id?-1:a.id>b.id?1:0) : (a.at<b.at?-1:1));
}
export function singleCard(cards:Card[],id?:string,office?:string|null) {
  if (!id || !office) return;
  const matches=cards.filter(x=>x.id===id && (!x.bindingId||x.bindingId===office));
  if(matches.length===1)return matches[0];
}

// 新旧両方の API で、初回の描画と上端での追加を同じ件数にする。
export function historyPage(page:{messages:ChatMessage[];before?:string},previous?:string){
  const rows=combine([],page.messages);
  return {visible:rows.slice(-PAGE_SIZE),held:rows.slice(0,-PAGE_SIZE),
    cursor:page.before===previous?undefined:page.before};
}
export const uploadScope=(binding:string,thread:string|null,agent?:string,card?:string)=>
  JSON.stringify([binding,thread,agent,card]);
export function attachmentLine(name:string,id:string){
  if(!/^[a-zA-Z0-9_-]+$/.test(id))throw new Error('invalid attachment');
  return '添付「'+name.replace(/[\r\n]/g,' ').replace(/\[chat-file:/g,'［chat-file:')+'」 [chat-file:'+id+']';
}

// 同じタスクを他端末が先に開始した時だけ、未送信の添付を次の送信操作で再登録する。
// 新規相談用の参照は既存の話には使えない。別の話や確認依頼のファイルは移さない。
export function rebindDraft<T extends {key:string;scope?:string;id?:string}>(
  file:T,binding:string,thread:string|null,agent:string|undefined,card:string|undefined,
  resolved:string|undefined,nextKey:()=>string,
):T {
  if(!thread || thread!==resolved || !agent || card!==undefined ||
     file.scope!==uploadScope(binding,null,agent))return file;
  const copy={...file,key:nextKey()};
  delete copy.scope;
  delete copy.id;
  return copy;
}

// 標準 2-4: 一番下まで読んだ発言（seen）より後に来た、自分以外の発言の数。
export function unseen(messages:ChatMessage[],seen?:string){
  return messages.slice(messages.findIndex(m=>m.id===seen)+1).filter(m=>m.role!=='me').length;
}
