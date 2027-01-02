// カードの詳細の画面の並び（どの種類のカードでも同じ型・範囲 docs/review/2026-12-04-card-layout-scope.md）:
//   聞いている事（太字 1〜2 行）→ 前提（3 行まで・続きは畳む）→ 送る物（宛先・件名・本文の箱）→ 選択肢 → 詳しく（根拠・経緯・過去の判断・URL は畳んだ箱）
// 持ち主の感想（2026-12-04）「文字がぎゅうぎゅうで、頭に入ってこない」「とにかく見辛い」: 要約の 1 段落に経緯・根拠・宛先・件名・送る本文・過去の判断まで
// 詰まっていた。担当が書く形が変わる前でも、今の書き方の見出し（「宛先:」「件名:」「本文:」「根拠:」「推奨理由:」「過去の近い判断:」）で箱に分ける。
// 見出しが無ければ分けず、全文を前提に残す（隠さない。3 行を超える分は「続きを見る」で開く）。
// 守る件（外への送信・お金・取り消せない）で送る物の箱が作れない時は、見出しがあっても分けず、全文を前提に畳まずに出す（「詳しく」に何も隠さない）。
// 画面の部品（React Native）を読まない純粋な関数だけにする（node の試験から読む）。
import { BRIEF_PARTS, briefOf, dedupeSections, shownSummary, type Card, type CardSection } from './card.ts';

export type DetailItem = { label: string; text: string };
export type Outgoing = { sender?:string; channel?:string; cc?:string; bcc?:string; to: string; subject: string; body: string; cut: boolean };
export type SummarySplit = { lead: string; to: string; subject: string; body: string; details: DetailItem[]; cut: boolean };

// 要約の中の見出し。送る物の 3 つ（宛先・件名・本文）と、畳む箱に入れる物
export const SEND_HEADS = ['宛先', '件名', '本文'] as const;
export const DETAIL_HEADS = ['根拠', '推奨理由', '過去の近い判断'] as const;
const HEADS = [...SEND_HEADS, ...DETAIL_HEADS];
// 見出しは、文の頭・空白・句点・閉じ括弧の直後にある「見出し:」だけ（「本文の根拠: 」のような文の途中の語は見出しにしない）
const HEAD_RE = new RegExp(`(^|[\\s。．、）)」])(${HEADS.join('|')})\\s*[:：]`, 'g');
// plugin の cards.mjs は要約を 2000 字で切り、末尾に「…」を付ける（切れた時の印）
export const SUMMARY_CUT_AT = 2000;
const isCut = (t: string) => t.length >= SUMMARY_CUT_AT - 1 && t.endsWith('…');

const tidy = (t: string) => t.replace(/^[\s。．、]+/, '').replace(/\s+$/, '');

// 要約を見出しで分ける。見出しが 1 つも無ければ null（今のまま全部を前提に出す）
export function splitSummary(text: string): SummarySplit | null {
  const src = text || '';
  const hits: { head: string; at: number; end: number }[] = [];
  for (const m of src.matchAll(HEAD_RE)) {
    const at = (m.index ?? 0) + m[1].length;
    hits.push({ head: m[2], at, end: (m.index ?? 0) + m[0].length });
  }
  if (!hits.length) return null;
  // 送る本文を途中で切って「このまま送られます」の箱に一部だけ出さないため、迷う形は分けずに全文を前提に出す（隠さない・レビュー P2 12-04）:
  //   - 同じ見出しが 2 回出る（元のメールの引用の「宛先: 件名: 本文:」など）
  //   - 「本文:」の後に「過去の近い判断:」以外の見出しが来る（担当の書き方は 根拠・推奨理由・宛先・件名・本文・過去の近い判断 の順。本文の後の「根拠:」は本文の中の語かもしれない）
  const heads = hits.map(h => h.head);
  if (new Set(heads).size !== heads.length) return null;
  const b = heads.indexOf('本文');
  if (b >= 0 && heads.slice(b + 1).some(h => h !== '過去の近い判断')) return null;
  // 切れた印は、本文が要約の最後の部分の時だけ（本文の後の過去の判断で切れたのなら本文は全部ある）
  const out: SummarySplit = { lead: tidy(src.slice(0, hits[0].at)), to: '', subject: '', body: '', details: [], cut: b >= 0 && b === hits.length - 1 && isCut(src) };
  hits.forEach((h, i) => {
    const value = tidy(src.slice(h.end, i + 1 < hits.length ? hits[i + 1].at : src.length));
    if (!value) return;
    if (h.head === '宛先') out.to = value;
    else if (h.head === '件名') out.subject = value;
    else if (h.head === '本文') out.body = value;
    else out.details.push({ label: h.head, text: value });
  });
  return out;
}

// 前提を 3 行に畳むか（1 行はおよそ 24 字・iPhone の幅で 15 の文字）
export const PREMISE_LINES = 3;
export const LINE_CHARS = 24;
export const isLongPremise = (t: string): boolean => {
  const lines = (t || '').split('\n');
  return lines.length > PREMISE_LINES || lines.reduce((n, l) => n + Math.max(1, Math.ceil(l.length / LINE_CHARS)), 0) > PREMISE_LINES;
};

// 節の行を、番号つきの並びにするか、ただの段落にするか（画面の写し 12-04: 指示文の切れ端に 1〜9 の番号が付いて余計に読めなかった）。
// 番号にするのは「すること」（手順）で 2 行以上の時と、元から全部の行に番号がある時だけ。囲みの印（```）だけの行・空の行は出さない
const NUMBERED_RE = /^\s*[0-9０-９]+\s*[.)．、）]\s*/;
const NOISE_RE = /^\s*(```+|~~~+|#+\s*…?|…)\s*$/;
export function linesOf(s: Pick<CardSection, 'kind' | 'text'>): { numbered: boolean; lines: string[] } {
  const lines = (s.text || '').split('\n').map(l => l.trim()).filter(l => l && !NOISE_RE.test(l));
  if (lines.length >= 2 && lines.every(l => NUMBERED_RE.test(l))) return { numbered: true, lines };
  if (s.kind === 'steps' && lines.length >= 2) return { numbered: true, lines: lines.map((l, k) => `${k + 1}. ${l}`) };
  return { numbered: false, lines };
}

export type DetailLayout = {
  ask: string; // 聞いている事（1〜2 行・太字）
  premise: string; // 前提（3 行を超える分は畳む）
  premiseFold: boolean; // 前提を 3 行に畳んでよいか。守る件（外への送信・お金・取り消せない）で送る物の箱が無い時は、送る本文が前提に入っているかもしれないので畳まない
  outgoing: Outgoing | null; // 送る物（宛先・件名・本文）
  sections: CardSection[]; // 前提の下に出す節（要約・brief と重なる行は落とした物。送る本文は outgoing に移したら抜く）
  details: DetailItem[]; // 詳しく（畳む）: 根拠・推奨理由・過去の近い判断・経緯
};

// 承認の件の問いの形（「承認しますか」だけでは何を承認するか分からないので、何が起きるかを言う）
// hasBox: 送る物の箱が出るか。出ない時（要約を分けられず全文を前提に出した時）は、無い箱を「下の本文」と指さない（レビュー P2 12-04）
export function approvalQuestion(c: Card, to: string, hasBox = true): string {
  if (c.risk === 'external-send') {
    const what = hasBox ? '下の本文' : '下の前提に書かれた本文';
    return to ? `${what}を ${to} に送ってよいですか` : `${what}を送ってよいですか`;
  }
  if (c.risk === 'money') return 'お金がかかります。進めてよいですか';
  if (c.risk === 'irreversible') return '取り消せない操作です。進めてよいですか';
  return 'この内容で進めてよいですか';
}

// 押した後に起きる事（承認の件のボタンの下に 1 行）
export function approvalEffects(c: Card, to: string): { approve: string; reject: string } {
  return {
    approve: c.risk === 'external-send' ? `${to || '相手'}に、この本文が送られます` : '担当が、この内容で進めます',
    reject: c.risk === 'external-send' ? '送らずに、理由を担当に返します' : '進めずに、理由を担当に返します',
  };
}

const same = (a: string, b: string) => a.replace(/\s+/g, '') === b.replace(/\s+/g, '');

// 画面の並びを組み立てる。どの種類（送信の承認・承認・判断・問い・お知らせ）でも同じ型にする
export function detailLayout(c: Card): DetailLayout {
  const brief = briefOf(c);
  const summary = shownSummary(c);
  const split = splitSummary(summary);
  const outSec = c.sections.find(s => s.kind === 'outgoing');
  // 承認 plugin は宛先などを本文の隣の field で渡す。原文の宛先や引用からは拾わない。
  const outField = (...labels:string[]) => {
    const field=c.kind==='approval'?c.sections.find(s=>s.kind==='field'&&labels.includes(s.label)&&s.text.trim()):undefined;
    return field?.text || outSec?.fields?.find(f=>labels.includes(f.label)&&f.value.trim())?.value || '';
  };
  const sender=outField('差出人','送信者','from');
  const channel=outField('送る手段','送信方法');
  const cc=outField('CC'), bcc=outField('BCC');
  const outgoing:Outgoing|null=outSec||split?.body?{
    ...(sender?{sender}:{}),...(channel?{channel}:{}),...(cc?{cc}:{}),...(bcc?{bcc}:{}),
    to:outField('宛先')||split?.to||'',subject:outField('件名')||split?.subject||'',
    body:outSec?.text??split?.body??'',cut:!outSec&&!!split?.cut
  }:null;
  // 守る件（外への送信・お金・取り消せない）で送る物の箱が作れなかった時は、要約を節に分けず、全文を前提に畳まずに出す。
  // 書き手が別の見出しの語（「返信本文:」「送り先:」など・言い換えは無限にある）を使うと、送る本文が「件名:」などの値に混ざって
  // 「詳しく」の箱だけに入るため、語を足して追わず、何も「詳しく」に隠さない側で塞ぐ（範囲の文書の保証・レビュー P2 12-04 3 回目）
  // 正式承認には確認画面を付ける。通常の社内説明は見出しで整理する。
  const guardedNoBox = c.risk !== 'internal' && !outgoing;
  const parts = guardedNoBox ? null : split;
  const details: DetailItem[] = [];
  if (outSec && parts?.body && !same(parts.body, outSec.text)) details.push({ label: '要約の中の本文', text: parts.body });
  if (!outgoing && parts && (parts.to || parts.subject)) {
    // 本文の無い宛先・件名は、詳しくへ（隠さない）
    if (parts.to) details.push({ label: '宛先', text: parts.to });
    if (parts.subject) details.push({ label: '件名', text: parts.subject });
  }
  if (parts) details.push(...parts.details);
  // 経緯（brief の元の課題・ここまで・今）は詳しくへ。決めてほしい事は一番上の問い
  if (brief) for (const p of BRIEF_PARTS) if (p.key !== 'ask' && brief[p.key]) details.push({ label: p.label, text: brief[p.key] });

  const premiseRaw = parts ? parts.lead : summary;
  const to = outgoing?.to ?? '';
  const ask = brief?.ask || (c.kind === 'approval' ? [c.title, approvalQuestion(c, to, !!outgoing)].filter(Boolean).join('\n') : c.title || '');
  const premise = premiseRaw && !same(premiseRaw, ask) ? premiseRaw : '';
  // 節: 要約・brief と重なる行を落とす。送る本文の節は outgoing の箱に出すので抜く
  const base = (brief ? c.sections.filter(s => s.kind !== 'body' || s.full === true) : c.sections).filter(s => s.kind !== 'outgoing');
  const seen = [summary, ask, ...(brief ? BRIEF_PARTS.map(p => brief[p.key]) : [])];
  const headers=outgoing&&c.kind==='approval'?new Map([
    ['宛先',outgoing.to],['件名',outgoing.subject],['CC',cc],['BCC',bcc],['送る手段',channel],['送信方法',channel],
    ['差出人',sender],['送信者',sender],['from',sender],
  ]):null;
  const sections = dedupeSections(base.filter(s=>!(s.kind==='field'&&!s.url&&!s.fields?.length&&headers?.get(s.label)===s.text)), seen);
  // 名義で外へ出る文は全文を見て承認する約束なので、守る件で箱が無い時は前提を畳まない（範囲の文書の保証・レビュー P2 12-04）
  const premiseFold = !guardedNoBox;
  return { ask, premise, premiseFold, outgoing, sections, details };
}
