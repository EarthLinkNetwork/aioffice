// 画面下のタブと OS がすでに避けた空間は含めない。単位は画面座標の dp。
export function coveredHeight(top:number, height:number, keyboardTop?:number):number {
  if (!keyboardTop || !Number.isFinite(keyboardTop) || keyboardTop<0) return 0;
  return Math.min(height,Math.max(0,top+height-keyboardTop));
}
