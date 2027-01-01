// 画面下のタブと OS がすでに避けた空間は含めない。単位は画面座標の dp。
export function coveredHeight(top:number, height:number, keyboardTop?:number):number {
  if (!keyboardTop || !Number.isFinite(keyboardTop) || keyboardTop<0) return 0;
  return Math.min(height,Math.max(0,top+height-keyboardTop));
}

// 入力欄と操作列を別に置く。上限以降のカーソル追従はネイティブの複数行入力に任せる。
export function inputHeight(content:number,available:number,expanded:boolean) {
  return expanded?available:Math.min(available,Math.max(46,Math.min(120,Math.ceil(content))));
}
