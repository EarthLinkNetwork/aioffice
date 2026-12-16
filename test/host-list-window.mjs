// 本体（@paperclipai/server 2026.1001.0）の plugin の口 issues.list の切り方を写す（試験用）。
// 本体は SQL で limit・offset を掛けた後（services/issues.js の pageQuery）、plugin の口でもう一度 offset で切る
// （plugin-host-services.js の applyWindow = rows.slice(offset, offset + limit)）。offset が 2 回掛かるので、
// offset > 0 の頁はほぼ空になる（12-08 に本番の本体で確かめた）。plugin は offset で頁を読まず、1 回の大きな limit で読む。
export function hostWindow(rows, { limit, offset } = {}) {
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const lim = num(limit) === undefined ? undefined : Math.max(1, Math.floor(limit));
  const off = num(offset) === undefined ? 0 : Math.max(0, Math.floor(offset));
  const sql = lim === undefined ? rows.slice(off) : rows.slice(off, off + lim);
  return lim === undefined ? sql.slice(off) : sql.slice(off, off + lim);
}
