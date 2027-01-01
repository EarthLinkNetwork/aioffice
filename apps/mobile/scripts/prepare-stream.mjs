import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root=fileURLToPath(new URL('../.expo/speech/',import.meta.url));
const dest=path.join(root,'stream');
fs.mkdirSync(root,{recursive:true});
async function asset(name,url,digest){
 const file=path.join(root,name);
 if(!fs.existsSync(file)){
  const res=await fetch(url);
  if(!res.ok)throw Error('途中認識の配布物を取得できませんでした');
  const bytes=new Uint8Array(await res.arrayBuffer());
  if(createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('配布物の検証失敗');
  fs.writeFileSync(file,bytes);
 }
 if(createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==digest)throw Error(name+' の検証失敗');
 return file;
}
const model=await asset('ja.zip','https://alphacephei.com/vosk/models/vosk-model-small-ja-0.22.zip','efa092d280153a77615e9e0c7d7283e93e600de3d19d3bec686c57ef19d52eac');
const lib=await asset('react-native-vosk-2.2.0.tgz','https://registry.npmjs.org/react-native-vosk/-/react-native-vosk-2.2.0.tgz','2cde8569f5da2c1505dd0885594b829ef8d8f0ee72d4e3e2df0d86bf856c1db6');
fs.mkdirSync(dest,{recursive:true});
execFileSync('unzip',['-oq',model,'-d',dest]);
execFileSync('tar',['xzf',lib,'-C',dest,'--strip-components','2','package/ios/libvosk.xcframework','package/ios/Vosk-API.h']);
fs.cpSync(new URL('../plugins/stream/',import.meta.url),dest,{recursive:true});
import {configure} from './stream-config.mjs';
const conf=path.join(dest,'vosk-model-small-ja-0.22','conf','model.conf');
fs.writeFileSync(conf,configure(fs.readFileSync(conf,'utf8')));
