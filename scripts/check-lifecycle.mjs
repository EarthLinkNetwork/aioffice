// どの入口で実行しても、一つの試験ファイルの未実行を別の成功で埋めない。
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readdirSync} from 'node:fs';

const root=fileURLToPath(new URL('../',import.meta.url));
export function verify(result){
 const {status,stdout,error}=result;
 if(error)throw error;
 if(status!==0)throw Error('試験が異常終了しました');
 const count=name=>Number(stdout.match(new RegExp('^# '+name+' ([0-9]+)$','m'))?.[1]);
 const total=count('tests');
 if(!(total>0)||count('pass')!==total||['fail','cancelled','skipped','todo'].some(key=>count(key)!==0))
  throw Error('未実行または失敗した試験があります');
 return total;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const files=new Set(['mobile-lifecycle-receipt','mobile-lifecycle-ui','commerce-lifecycle','mobile-linked-ui','mobile-linked-work','mobile-dual','mobile-device-qr','mobile-receipt','mobile-chat-continuity'].map(x=>x+'.test.mjs'));
 for(const file of readdirSync(root+'test'))if(file.includes('lifecycle')&&file.endsWith('.test.mjs'))files.add(file);
 let failed=false;
 for(const file of files){
  const r=spawnSync(process.execPath,['--test','--test-reporter=tap','test/'+file],{cwd:root,encoding:'utf8',maxBuffer:8*1024*1024});
  try{console.log(file,verify(r),'件合格')}catch(e){failed=true;console.error(file,e.message,r.stderr,r.stdout?.slice(-3000));}
 }
 if(failed)process.exitCode=1;
}
