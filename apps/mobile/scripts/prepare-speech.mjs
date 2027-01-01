// ビルド機だけで取得し、配布物に格納する。端末では通信しない。
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import plugin from '../plugins/with-speech-model.js';
fs.mkdirSync(new URL('../.expo/speech/',import.meta.url),{recursive:true});
const target=new URL('../.expo/speech/office-ja.bin',import.meta.url);
const valid=buf=>createHash('sha256').update(buf).digest('hex')===plugin.digest;
if(!fs.existsSync(target)||!valid(fs.readFileSync(target))){
  const r=await fetch('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin');
  if(!r.ok) throw new Error('モデルの取得失敗');
  const data=new Uint8Array(await r.arrayBuffer());
  if(!valid(data))throw new Error('音声モデルのハッシュが一致しません');
  fs.writeFileSync(target,data);
}
if(process.platform==='darwin'&&process.env.SPEECH_ANDROID_ONLY!=='1')await import('./prepare-stream.mjs');
