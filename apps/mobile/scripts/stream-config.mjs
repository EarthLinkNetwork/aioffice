// 逐次表示だけ探索幅を絞り、90ms単位で処理する。全文確定は従来のモデルを使う。
export function configure(source){
 if(!/^--frame-subsampling-factor=3$/m.test(source))throw Error('未対応の日本語モデルです');
 return source.replace(/^--min-active=.*$/m,'--min-active=100')
  .replace(/^--max-active=.*$/m,'--max-active=1200')
  .replace(/^--beam=.*$/m,'--beam=8.0')
  .replace(/^--frames-per-chunk=.*\n?/gm,'').trimEnd()+'\n--frames-per-chunk=9\n';
}
