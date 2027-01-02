// 16 kHz mono PCM16。値は認識の成否を表さない。
export const RATE=16000;
export const MAX_MS=30000;
export const BUFFER_BYTES=1280; // 40 ms。Android は端末の最小サイズが優先される。
export const SPEECH_PEAK=300;
const QUIET_RMS=120;
export function level(frame:Uint8Array){
 const samples=new DataView(frame.buffer,frame.byteOffset,frame.byteLength);
 let sum=0,peak=0;
 for(let i=0;i+1<frame.length;i+=2){
  const sample=samples.getInt16(i,true);
  sum+=sample**2;
  peak=Math.max(peak,Math.abs(sample));
 }
 const rms=Math.sqrt(sum/Math.max(1,Math.floor(frame.length/2)));
 return {
  volume:rms===0?0:Math.max(1/26,Math.min(1,Math.log2(rms/QUIET_RMS+1)/7)),
  quiet:rms<QUIET_RMS,
  peak, rms
 };
}

// PCM16 は1サンプル2バイト。無音は認識時だけ付け、録音の30秒には数えない。
const LEADING_BYTES=RATE*2*200/1000;
const TRAILING_BYTES=RATE*2*250/1000;

export function recorded(padded:Uint8Array,length:number){
 return length===padded.length?padded:padded.subarray(LEADING_BYTES,LEADING_BYTES+length);
}

export function prepare(frames:Uint8Array[]){
 const length=frames.reduce((n,f)=>n+f.length,0);
 if(length<RATE/2)return;
 // 30秒を超える入力で認識が悪化したため、長い録音は元のまま渡す。
 const paddedLength=LEADING_BYTES+length+TRAILING_BYTES;
 const pad=paddedLength<=RATE*2*MAX_MS/1000;
 const padded=new Uint8Array(pad?paddedLength:length);
 // 入力判定の20ms区間は録音した部分だけで計算する。
 const raw=pad?padded.subarray(LEADING_BYTES,LEADING_BYTES+length):padded;
 let offset=0;
 for(const f of frames){raw.set(f,offset);offset+=f.length}
 // 一瞬のクリックだけでは変換しない。先頭と末尾の音は切らない。
 let sustained=0,peak=0;
 for(let i=0;i<length;i+=640){
  const window=level(raw.subarray(i,i+640));
  peak=Math.max(peak,window.peak);
  if(window.rms>=20)sustained++;
 }
 if(peak<=SPEECH_PEAK||sustained<3){raw.fill(0);return}
 return padded;
}
