import type {Thread,CreateThreadResult} from '../notify/client';

export const taskScope=(binding:string,user:string,item:string)=>JSON.stringify([binding,user,item]);
export const taskMarker=(hash:string)=>'【個別相談 '+hash.slice(0,24)+'】';
const prefix=/^【個別相談 [a-f0-9]{24}】/;
export const taskFirst=(mark:string,title:string,body:string)=>
  mark+' '+title.replace(/[\r\n]+/g,' ')+'\n\n'+body;
export function visibleTaskText(text:string){
 const end=text.indexOf('\n\n');
 return prefix.test(text)&&end>=0?text.slice(end+2):text;
}
export const regularThreads=(threads:Thread[])=>threads.filter(t=>!prefix.test(t.title)&&!/^判断(?:カード|の件)から: /.test(t.title));
export function taskThread(threads:Thread[],mark:string,agent:string){
 const found=threads.filter(t=>t.agentId===agent&&t.title.startsWith(mark));
 if(found.length>1)throw new Error('ambiguous task conversation');
 return found[0];
}
const creating=new Set<string>();
export async function createOnce(key:string,make:()=>Promise<CreateThreadResult>):Promise<CreateThreadResult>{
 if(creating.has(key))return {ok:false,message:'このタスクの会話を開始しています。少し待ってから開き直してください'};
 creating.add(key);
 try{return await make()}finally{creating.delete(key)}
}
export const visibleAttachments=(text:string)=>text.replace(/(添付「[^\r\n]*?」) \[chat-file:[a-zA-Z0-9_-]+\]/g,'$1');
export const replyExcerpt=(text:string)=>visibleAttachments(visibleTaskText(text)).split('\n')[0].slice(0,30);
