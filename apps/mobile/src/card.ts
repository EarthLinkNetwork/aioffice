// card の型（v1）。plugin の plugins/mobile/src/cards.mjs が作るものと同じ形。
// アプリは中身の意味を知らず、この型を描くだけにする（新しい種類が増えてもアプリの版を上げない）。
export type Risk = 'internal' | 'external-send' | 'money' | 'irreversible';
export type CardKind = 'approval' | 'decision' | 'interaction' | string;

// fields: 差出人・件名・宛先などの見出しと値（mock の .kv）。url: その欄から元を開く（例: メールで開く）
// full: brief に収まらない詳細を全文で送った body（plugin が付ける）。brief があっても落とさず、押すボタンより上に出す
export type CardSection = { kind: 'outgoing' | 'body' | 'field' | 'original' | 'caution' | string; label: string; text: string; full?: boolean; fields?: { label: string; value: string }[]; url?: { label: string; href: string } };
export type CardOption = { id: string; label: string; style?: 'primary' | 'default' | 'destructive'; note?: string };
// placeholder: 欄に何を書くか（plugin が欄ごとに付ける）。付いている欄は、label を見出しとしてそのまま出す（「<選択肢>を選ぶ時だけ: …」の形）
export type CardInput = { id: string; label: string; required: boolean; maxLength: number; placeholder?: string };
// needsNote: 理由が要る（空なら送らない）。noteOptional: 理由の欄つきのシートを挟むが、空でも送れる（取り下げなど・1 回のタップで送らない）
// description: 選ぶとどうなるかの一行（plugin が付ける・80 字まで）。ボタンの下に出す
export type CardAction = { id: string; label: string; needsNote?: boolean; noteOptional?: boolean; description?: string };
// サーバーが付ける見出しの札（例: 「SNS の通知」）。アプリは色の種類だけを知る。
export type CardTag = { tone: 'urgent' | 'money' | 'sns' | 'ok'; label: string };

export type Card = {
  recommendationReason?: string;
  v: 1;
  id: string;
  kind: CardKind;
  risk: Risk;
  title: string;
  summary: string;
  recommendation: string;
  options: CardOption[];
  inputs?: CardInput[];
  deadline: string | null;
  sections: CardSection[];
  approvalReadingOrder?: boolean; // 相手の説明から始まる送信承認の表示順
  links: { label: string; url: string }[];
  createdAt: string | null;
  actions: CardAction[];
  tags?: CardTag[];
  ref?: string; // 元の課題の番号など（一覧の 2 行目に出す）
  bindingId?: string; // サーバーが付ける。どの会社の結びつけの件か（押す・見たにする時の宛先）
  requestVersion?:string;
  failureAt?:number;
  requestedBy?: { agentId: string } | { userId: string } | null; // 件を作った・依頼した担当（「決められない — 担当と話す」の相手）
  // 出どころ（plugin が付ける 'secretary' | 'report' | 外の仕組みの名前）。古い plugin は元の課題 { issueId } をこの欄に入れている。
  // どちらの形でも読めるよう originOf で読む（文字でなければ card の id と種類から推し量る）
  origin?: CardOrigin | { issueId: string } | string | null;
  brief?: CardBrief | null; // 元の課題・ここまで・今・決めてほしい事（plugin が付ける。briefOf で読む）
  // 送る card の飾り（plugin が人ごとに付ける・docs/design/2026-11-22-app-card-ux.md 2.0）
  from?: string | null; // 「会社 · 担当」
  summaryDerived?: boolean; // 要約が本文の先頭から作ったもの（画面では本文と 2 回出さない）
  status?: CardStatus | null; // 未解決・話の結論・最新にしています
  thread?: { id: string; agentId: string | null } | null; // この人がこの件で始めた話
  day?: string | null; // お知らせの日（閉じても翌日また出る形の印）
  // 外の質問（plugin の outside-questions.mjs・別の plugin が出した質問）: 1 問は answerMode 'single'、2〜4 問は questions（1 問 1 画面で答え、全部そろえて 1 回で送る）
  answerMode?: 'single' | string;
  questions?: CardQuestion[];
};
// 課題の質問の連問（plugin の cards.mjs の questionsToCard）も同じ形で届く。足した欄（無い版の plugin は送らない・アプリは無くても描ける）:
// help: 問いの説明・options[].description: 選ぶとどうなるかの一行・freeLabel / freePlaceholder: 書く欄の見出しと何を書くか・
// freeIsChoice: 書く欄も選択肢の 1 つ（1 つを選ぶ問いでは、選ぶ物と書いた文のどちらか一方だけ）
export type CardQuestion = {
  exclusiveIds?: string[]; optional?: boolean; when?: {questionId:string; optionId:string};
  id: string; text: string; options: { id: string; label: string; description?: string }[]; multiSelect: boolean; allowFreeText: boolean; recommended?: string;
  recommendationReason?: string; recommendFree?: boolean;
  help?: string; freeLabel?: string; freePlaceholder?: string; freeIsChoice?: boolean;
};

// お知らせの行に付ける番号。行の頭にもう番号（「1.」「2)」「３．」）があれば付けない（plugin が付けた番号と重ねない・TestFlight の指摘 2026-12-01 G3）
const NUMBERED_RE = /^\s*[0-9０-９]+\s*[.)．、）]\s*/;
export const numberedLines = (text: string): string[] => text.split('\n').map((line, k) => (NUMBERED_RE.test(line) ? line : `${k + 1}. ${line}`));
// 判断に要る 4 つ（元の課題は何か・ここまでの経緯・今の状態・決めてほしい事。各 400 字まで）
export type CardBrief = { what: string; history: string; now: string; ask: string };
// 受信箱の出どころ: 秘書（個人の判断）・開発（外の仕組みが出した質問）・報告
export type CardOrigin = 'secretary' | 'outside' | 'report';
export type CardStatus = { state: 'open' | 'talked' | 'refreshing' | string; text: string };

// 共通の操作（どれでもない・解決にする・判断を最新にする）。本体の選択肢と混ぜずに別の並びに出す
export const isCommonAction = (id: string) => id.startsWith('aio:');
export const commonActions = (c: Card): CardAction[] => c.actions.filter(a => isCommonAction(a.id));
// 画面に出す要約: 頭の「会社 · 担当」は別の行に出すので外す。本文の先頭から作った要約は出さない（本文と 2 回出さない）
export function shownSummary(c: Card): string {
  if (c.summaryDerived) return '';
  const s = c.risk === 'external-send' ? c.summary || '' : readable(c.summary || '');
  return c.from && s.startsWith(`${c.from}\n`) ? s.slice(c.from.length + 1) : c.from && s === c.from ? '' : s;
}

// 外への送信・お金・取り消せない件は、開いて全文を見てから決める（一覧から見たにしない・確かめの画面を挟む）
export const isGuarded = (c: Card) => c.kind === 'approval' || c.risk !== 'internal';
// お知らせ（ボタンで決める件ではない）は一覧から払わない。開いて「閉じる」で見たにする（承認するまでは翌日また出る）
export const isNotice = (c: Card) => c.kind === 'notice';

const DAY = 24 * 60 * 60 * 1000;
const dayOf = (t: number) => { const d = new Date(t); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY; };
// 急ぎ: サーバーが急ぎの札を付けたもの、または期限が今日か明日のもの（mock: 期限 11/11 は急ぎ・締切 11/12 は急ぎでない・11/10 の時点）
export const isUrgent = (c: Card, now = Date.now()) => {
  if (c.tags?.some(t => t.tone === 'urgent')) return true;
  const t = c.deadline ? Date.parse(c.deadline) : NaN;
  return Number.isFinite(t) && dayOf(t) - dayOf(now) <= 1;
};
export const shortDate = (iso: string | null) => { const t = iso ? Date.parse(iso) : NaN; if (!Number.isFinite(t)) return ''; const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };

export const pillsOf = (c: Card, now = Date.now()): CardTag[] => {
  const p: CardTag[] = [];
  if (isUrgent(c, now)) p.push({ tone: 'urgent', label: '急ぎ' });
  if (c.risk === 'external-send') p.push({ tone: 'money', label: '外への送信' });
  if (c.risk === 'money') p.push({ tone: 'money', label: 'お金' });
  if (c.risk === 'irreversible') p.push({ tone: 'money', label: '取り消せない' });
  for (const t of c.tags ?? []) if (!p.some(x => x.label === t.label)) p.push(t);
  return p;
};

export const kindIcon = (c: Card) =>
  c.kind === 'notice' ? 'ℹ️' : c.kind === 'decision' || c.kind === 'interaction' ? '🗳' : c.risk === 'money' ? '💰' : c.risk === 'external-send' ? '📧' : '✅';

export const kindTitle = (c: Card) =>
  c.kind === 'notice' ? 'お知らせ' : c.kind === 'decision' || c.kind === 'interaction' ? '判断カード' : c.risk === 'external-send' ? '送信の承認' : '承認';

export function relTime(iso: string | null, now = Date.now()) {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  const m = Math.floor((now - t) / 60000);
  if (m < 1) return '今';
  if (m < 60) return `${m}分前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}時間前`;
  const d = Math.floor(h / 24);
  return d === 1 ? '昨日' : `${d}日前`;
}

export const sectionTitle = (s: CardSection) =>
  s.kind === 'outgoing' ? (s.label === '本文' ? '本文（全文）' : '送る本文（全文）') : s.kind === 'original' ? s.label || '元の文' : s.kind === 'caution' ? '注意' : s.kind === 'steps' ? s.label || 'すること' : s.kind === 'body' ? (s.full === true && s.label ? s.label : '詳細') : s.label;

// ---- 出どころ（秘書・開発・報告）と、判断に要る 4 つ（TestFlight の指摘 F1・F2・F3） ----
export const ORIGINS: { key: CardOrigin; label: string }[] = [
  { key: 'secretary', label: '秘書' },
  { key: 'outside', label: '開発' },
  { key: 'report', label: '報告' },
];
export const originLabel = (o: CardOrigin): string => ORIGINS.find(x => x.key === o)?.label ?? '';
// plugin が付けた出どころ: 'secretary'・'report' はそのまま、ほかの文字（外の仕組みの名前）は開発。
// 文字で付いていない（古い plugin は { issueId } を入れる）時は推し量る: id に ':oq.' を含む（外の質問）= 開発、お知らせ・報告 = 報告、それ以外 = 秘書
export function originOf(c: Pick<Card, 'id' | 'kind' | 'origin'>): CardOrigin {
  if (typeof c.origin === 'string' && c.origin.trim()) return c.origin === 'secretary' || c.origin === 'report' ? c.origin : 'outside';
  if (c.id.includes(':oq.')) return 'outside';
  if (c.kind === 'notice' || c.kind === 'report') return 'report';
  return 'secretary';
}

export const BRIEF_MAX = 400;
export const BRIEF_PARTS: { key: keyof CardBrief; label: string }[] = [
  { key: 'what', label: '元の課題' },
  { key: 'history', label: 'ここまで' },
  { key: 'now', label: '今' },
  { key: 'ask', label: '決めてほしい事' },
];
// 表示直前だけで照合情報を外す。引用符内の括弧・入れ子・旧版の途中で切れた JSON に対応。
export function readable(text: string) {
  let s = text;
  const marker = /\bmail-(?:case|batch)\s*[:：]\s*(?=[{[]|$)/im;
  let match;
  while ((match = marker.exec(s))) {
    let end = match.index + match[0].length;
    let depth = 0, quote = false;
    for (; end < s.length; end++) {
      const ch = s[end];
      if (quote && ch === '\\') { end++; continue; }
      if (ch === '"') quote = !quote;
      if (quote) continue;
      if (ch === '{' || ch === '[') depth++;
      if ((ch === '}' || ch === ']') && --depth === 0) { end++; break; }
    }
    s = s.slice(0, match.index).trimEnd() + '\n' + s.slice(end).trimStart();
  }
  return s.replace(/(?:元の通知\s*)?-\s*経路[:：]\s*Slack\s+[^（\n]+（[A-Z0-9]{8,}）/gi,'')
    .replace(/(?:-\s*)?ID[:：]\s*[A-Z0-9]{8,}:\d{9,}\.\d+(?:#\d+)?/gi,'')
    .replace(/(?:題[:：]\s*)?\[Slack\]\s*[A-Z0-9]{8,}:\d{9,}\.\d+(?:#\d+)?\s*/gi, '').trim();
}

const briefText = (v: unknown): string => (typeof v === 'string' ? readable(v).slice(0, BRIEF_MAX) : '');
// サーバーの brief を描ける形にそろえる。形が違う・4 つとも空なら null（今の詳細を出す）
export function briefOf(c: Pick<Card, 'brief'>): CardBrief | null {
  const b = c.brief as Record<string, unknown> | null | undefined;
  if (!b || typeof b !== 'object') return null;
  const out: CardBrief = { what: briefText(b.what), history: briefText(b.history), now: briefText(b.now), ask: briefText(b.ask) };
  return out.what || out.history || out.now || out.ask ? out : null;
}

// 同じ文の重なりを取り除く（同じ期限・止まっている・最後のコメントの文が 2 つの箱に 2 回出ていた）。
// 前に出た行（seen: 要約など、上に出す文）と同じ行は落とし、行が全部消えた節（項目・リンクも無い）は出さない。
// 送る本文・元の文は全文を見せる約束なので、行を落とさない（ほかの節の重なりを数える元にもしない）
const keyOf = (line: string) => line.trim().replace(/\s+/g, ' ').replace(/[。．.]$/, '');
export function dedupeSections(sections: CardSection[], seen: string[] = []): CardSection[] {
  const done = new Set<string>();
  for (const t of seen) for (const l of (t || '').split('\n')) { const k = keyOf(l); if (k) done.add(k); }
  const out: CardSection[] = [];
  for (const s of sections) {
    // full（brief に収まらず全文で送った詳細）も「全文」の見出しのまま行を落とさない
    if (s.kind === 'outgoing' || s.kind === 'original' || (s.kind === 'body' && s.full === true)) { out.push(s); continue; }
    const lines = (s.text || '').split('\n').filter(l => {
      const k = keyOf(l);
      if (!k) return true;
      if (done.has(k)) return false;
      done.add(k);
      return true;
    });
    const text = lines.join('\n').replace(/^\n+|\n+$/g, '').replace(/\n{3,}/g, '\n\n');
    if (!text.trim() && !s.fields?.length && !s.url) continue;
    out.push(text === s.text ? s : { ...s, text });
  }
  return out;
}

// 画面に出す節: brief があれば詳細（body）は 4 つに置き換える（全文の body = full は残す）。残りは要約と重なる行を落とす
// summaryShown: その画面が要約を上に出すか。出さない画面（判断の画面で brief.ask がある時）は要約の行を落とさない（落とすと画面のどこにも出なくなる）
export function shownSections(c: Card, opts: { summaryShown?: boolean } = {}): CardSection[] {
  const brief = briefOf(c);
  const base = brief ? c.sections.filter(s => s.kind !== 'body' || s.full === true) : c.sections;
  const summary = opts.summaryShown === false ? '' : shownSummary(c);
  const seen = [summary, ...(brief ? BRIEF_PARTS.map(p => brief[p.key]) : [])];
  return dedupeSections(base, seen);
}

// 受信時の表示用コピー。原文、実際の送信内容と照合・操作キーは変更しない。
export function visibleCard(c:Card):Card {
  const clean = (s:string) => readable(s || '');
  const sections = c.sections.map(s => {
    if (s.kind==='original'||s.kind==='outgoing'||/^(本文|送信本文|宛先|件名|文案|差出人|送信者|from|送る手段|送信方法|CC|BCC)$/.test(s.label)) return s;
    return {...s,text:clean(s.text),fields:s.fields?.map(f=>/^(宛先|件名|本文)$/.test(f.label)?f:{...f,value:clean(f.value)})};
  });
  return {...c,sections,title:clean(c.title),brief:briefOf(c),
    summary:c.risk==='external-send'?c.summary:clean(c.summary),
    questions:c.questions?.map(q=>({...q,text:clean(q.text),help:q.help&&clean(q.help)}))};
}

// 承認対象は差出人の明示だけを使う。類似する表題だけで署名・送信範囲を推測しない。
export function consentScope(c:Card) {
  return c.kind==='approval' && c.risk==='internal' && !c.sections.some(s=>s.kind==='outgoing') &&
    /規約同意の承認/.test(c.title) && /契約書閲覧に必要な/.test(c.summary) &&
    /同意して契約書を取得・確認します/.test(c.summary) &&
    c.sections.some(s=>s.label==='経緯' && /個別契約への合意は別.+承認を求めます/.test(s.text)) &&
    c.sections.some(s=>s.label==='前の答え' && /規約同意の承認へ進む.+選択/.test(s.text));
}
