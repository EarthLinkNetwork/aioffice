import { parts, displayParts } from '../links.ts';
// 会話の画面の標準 3-3: 担当の書いた Markdown を塊に分ける。web の課題の会話（plugins/board/src/case-lib.mjs の mdBlocks・mdInline）と同じ分け方
// （同じ結果になることは test/app-chat-md.test.mjs で見る）。文字は全部「文字」として扱い、HTML としては解釈しない。
export type Block =
  | { type: 'code' | 'quote' | 'p'; text: string }
  | { type: 'h'; level: number; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; start: number; items: string[] }
  | { type: 'table'; rows: string[][] };
export type Inline = { t: 'text' | 'b' | 'code'; v: string } | { t: 'link'; v: string; url: string };

const FENCE = /^\s{0,3}(`{3,}|~{3,})(?!.*(?:```|~~~))/; // 記号は続く分を全部取る（閉じは同じ記号で同じ長さ以上）。1 行の中で閉じている物（```x```）は囲みにしない
export function mdBlocks(text: string): Block[] {
  const out: Block[] = [], lines = String(text ?? '').replace(/\r/g, '').split('\n');
  let i = 0;
  const isTable = (l: string) => /^\s*\|.*\|\s*$/.test(l);
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  const isSep = (l: string) => cells(l).every(c => /^:?-+:?$/.test(c)); // 全部の欄が区切りの時だけ（文の入った行を捨てない）
  const bullet = /^\s*(?:[-*+・])\s+(.*)$/, num = /^\s*\d{1,3}[.)]\s+(.*)$/;
  while (i < lines.length) {
    const l = lines[i];
    const fence = FENCE.exec(l);
    if (fence) { const info = l.trim().slice(fence[1].length).trim(), body: string[] = /^[\w.+#-]*$/.test(info) ? [] : [info]; i++; // 開始の行の言語名は出さない。文が書いてあれば中身として残す
      while (i < lines.length && !(lines[i].trim().startsWith(fence[1]) && /^(`+|~+)$/.test(lines[i].trim()))) body.push(lines[i++]); i++; out.push({ type: 'code', text: body.join('\n') }); continue; }
    if (!l.trim()) { i++; continue; }
    const hd = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(l);
    if (hd) { out.push({ type: 'h', level: hd[1].length, text: hd[2].replace(/\s+#+\s*$/, '') }); i++; continue; }
    if (isTable(l) && i + 1 < lines.length && isSep(lines[i + 1])) {
      const rows = [cells(l)]; i += 2; while (i < lines.length && isTable(lines[i])) rows.push(cells(lines[i++]));
      out.push({ type: 'table', rows }); continue;
    }
    if (bullet.test(l) || num.test(l)) {
      const kind = bullet.test(l) ? 'ul' : 'ol', re = kind === 'ul' ? bullet : num, items: string[] = [];
      while (i < lines.length && re.test(lines[i])) items.push(re.exec(lines[i++])![1]);
      out.push(kind === 'ol' ? { type: kind, start: parseInt(l.trim(), 10), items } : { type: kind, items }); continue;
    }
    if (/^\s*>\s?/.test(l)) { const q: string[] = []; while (i < lines.length && /^\s*>\s?/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, '')); out.push({ type: 'quote', text: q.join('\n') }); continue; }
    const p = [lines[i++]]; // 1 行目は必ず取る（表に見えて表でない行で止まらないように）
    while (i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !/^\s{0,3}#{1,6}\s/.test(lines[i]) && !bullet.test(lines[i]) && !num.test(lines[i]) && !/^\s*>/.test(lines[i]) && !isTable(lines[i])) p.push(lines[i++]);
    out.push({ type: 'p', text: p.join('\n') });
  }
  return out;
}

// URL 本体を先に分け、署名の一部を Markdown の記号として消費しない。
export function mdInline(text: string, compact = false, issueUrl?: string, names?: Parameters<typeof displayParts>[3]): Inline[] {
  const out: Inline[] = [];
  for (const part of compact ? displayParts(text,issueUrl,false,names) : parts(text,issueUrl)) {
    if (part.t === 'link') { out.push({t:'link',url:part.url,v:part.v}); continue; }
    let last=0;
    for (const m of part.v.matchAll(/\*\*([^*\n]+)\*\*|`([^`\n]+)`/g)) {
      if (m.index>last) out.push({t:'text',v:part.v.slice(last,m.index)});
      out.push(m[1]!=null ? {t:'b',v:m[1]} : {t:'code',v:m[2]});
      last=m.index+m[0].length;
    }
    if (last<part.v.length) out.push({t:'text',v:part.v.slice(last)});
  }
  return out;
}

// 標準 3-2: 携帯は 6 行で切る。描いた後の高さで決める（少しだけ超える物は切らない）
export const CUT_LINES = 6;
export const LINE_H = 24;
export const CUT_H = CUT_LINES * LINE_H;
export const isLong = (height: number) => height > CUT_H + LINE_H / 2;
