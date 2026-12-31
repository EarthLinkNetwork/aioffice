import { schedule } from '../../defaults.mjs';
// 承認を card の型（v1）にする（通信しない・test は ops/test/mobile-plugin.test.mjs）。
// card: { v, id, kind, risk, title, summary, recommendation, options[], deadline, sections[], links[], createdAt, requestedBy }
// risk: internal | external-send | money | irreversible。payload.risk があればそれ、無ければ送る本文・宛先の項目（sendKeys）があれば external-send。
import { readable, sectionsBeside } from './brief.mjs';
import { caseChoices } from '../../board/src/case-lib.mjs';

export const RISKS = ['internal', 'external-send', 'money', 'irreversible'];
export const DEFAULT_SEND_KEYS = ['replyBody', 'body', 'to', 'targetUrl', 'channel'];
const str = (v, n = 4000) => (typeof v === 'string' ? v : v == null ? '' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '').slice(0, n);
// お金の判定。担当が risk を書き忘れても、費用の判断を通知のボタンで押させない。
// 金額の形（$1・5 米ドル・300 円）は題・本文・選択肢のどこでも見る。言葉（費用・購入など）は題と選択肢だけ見る（本文の「購入できません」「費用の記載はありません」で誤って当たったため・2026-11-10）。
export const AMOUNT_RE = /[$¥€£]\s?\d|\d[\d,.]*\s?(USD|JPY|EUR|ドル|米ドル|円)/i;
export const MONEY_WORD_RE = /費用|課金|請求|支払|購入|料金|cost|price|billing|purchase|payment/i;
const moneyIn = (heads, bodies) => heads.some(x => AMOUNT_RE.test(str(x, 20000)) || MONEY_WORD_RE.test(str(x, 2000))) || bodies.some(x => AMOUNT_RE.test(str(x, 20000)));
const COMMON = new Set(['title', 'summary', 'recommendation', 'options', 'deadline', 'risk']);
// 実行に使う内部の id（slackChannelId・threadTs・draftId など）。持ち主は読んでも確かめられないので、カードの欄に出さない（承認の payload と PC の画面の全文には残る）。
// 外すのは、名前が id の形で、値も空白の無い短い英数字の時だけ。文・メールアドレスは出す。宛先（to）が無い承認では、送り先の手がかりなので外さない
const INTERNAL_KEY_RE = /[a-z0-9](?:Id|Ids|Ts|Sha|Sha256|Seq)$/;
const isInternalId = (k, t) => INTERNAL_KEY_RE.test(k) && /^[\x21-\x7e]{1,200}$/.test(t) && !t.includes('@');
// 欄の名前（payload の英語の名前のまま出さない）
const FIELD_LABELS = { to: '宛先', cc: 'CC', bcc: 'BCC', subject: '件名', channel: '送る手段', recommendedAction: 'おすすめ', risks: '危ない点' };
const ACTION_DESC_MAX = 80; // 選択肢の説明（選ぶとどうなるかの一行）の長さ（アプリとの約束）

export function riskOf(payload, sendKeys = DEFAULT_SEND_KEYS) {
  if (RISKS.includes(payload?.risk)) return payload.risk;
  if (sendKeys.some(k => str(payload?.[k]).trim())) return 'external-send';
  return moneyIn([payload?.title, JSON.stringify(payload?.options || '')], [payload?.summary, payload?.recommendation]) ? 'money' : 'internal';
}

// 送信の承認で、画面と判定の先頭に置く相手の元の文の項目名
const OPENING_KEYS = ['相手の説明', '元の回答'];
export function approvalToCard(a, { sendKeys = DEFAULT_SEND_KEYS } = {}) {
  const p = a.payload && typeof a.payload === 'object' ? a.payload : {};
  const risk = riskOf(p, sendKeys);
  const sections = [];
  const sendBody = sendKeys.map(k => [k, str(p[k])]).find(([k, v]) => v.trim() && !/^https?:\/\//.test(v) && k !== 'to' && k !== 'channel');
  if (risk !== 'internal' && sendBody) sections.push({ kind: 'outgoing', label: 'Outgoing text', text: sendBody[1] });
  const hidden = [], keyOf = new Map(); // keyOf: 節 → payload の項目名（名前の同じ別の項目を取り違えないため）
  for (const [k, v] of Object.entries(p)) {
    if (COMMON.has(k) || (sendBody && k === sendBody[0])) continue;
    const t = str(v, 600);
    if (!t.trim()) continue;
    if (str(p.to).trim() && isInternalId(k, t)) { hidden.push([k, t]); continue; }
    if (!/^https?:\/\//.test(t)) { const s = { kind: 'field', label: Object.hasOwn(FIELD_LABELS, k) ? FIELD_LABELS[k] : k, text: t }; keyOf.set(s, k); sections.push(s); }
  }
  // 相手の元の文（相手の説明・元の回答）を持つ送信承認は、保存時の payload のキー順に依存させない。
  // この並びはアプリと判定の両方で使う。実行用 payload には書き戻さない。
  const opening = OPENING_KEYS.find(k => typeof p[k] === 'string' && p[k].trim());
  const approvalReadingOrder = risk !== 'internal' && !!sendBody && !!opening;
  if (approvalReadingOrder) {
    const remaining = [...sections], used = new Set();
    sections.length = 0;
    const field = (key, label = key) => {
      const text = typeof p[key] === 'string' ? p[key] : '';
      if (text.trim()) { sections.push({ kind: 'field', label, text }); used.add(key); }
    };
    field(opening);
    field('summary', '承認内容');
    for (const key of ['to', 'cc', 'bcc', 'subject', 'channel']) field(key, FIELD_LABELS[key] || key);
    sections.push({ kind: 'outgoing', label: '本文', text: p[sendBody[0]] });
    for (const key of ['日本語訳', '根拠', '経緯']) field(key);
    sections.push(...remaining.filter(s => s.kind !== 'outgoing' && !used.has(keyOf.get(s))));
  }
  const links = Object.entries(p).filter(([, v]) => typeof v === 'string' && /^https?:\/\//.test(v)).map(([k, v]) => ({ label: k, url: v }));
  const options = Array.isArray(p.options) ? p.options.map(o => (typeof o === 'string' ? { id: o, label: o } : { id: str(o?.id ?? o?.value ?? o?.label, 80), label: str(o?.label ?? o?.id, 120) })).filter(o => o.id) : [];
  // 要約が 2000 字を超える時だけ、1 行にしてから 2000 字で切り、切った時は末尾に「…」を付ける（アプリが「送る本文が切れています」と出す印・interaction と同じ切り方）。
  // 前は「…」なしで切っていたので、要約の中の送る本文が切れても警告が出なかった（PR #325 のレビュー P2）。2000 字までの要約は前のまま（改行を残す・判定とカードの版を変えない・レビュー P3）
  const rawSummary = str(p.summary, 20000);
  return {
    v: 1, id: a.id, kind: 'approval', risk,
    // 題は title → subject → 要約の 1 行目。型の名前（request_board_approval など）は持ち主に読めないので題にしない（2026-12-17 の受信箱）
    title: str(p.title, 200) || str(p.subject, 200) || clip(oneLine(str(rawSummary.split('\n').find(l => l.trim()) || '', 400)), 80) || 'Approval request', summary: rawSummary.length <= 2000 ? rawSummary : clip(oneLine(rawSummary), 2000), recommendation: str(p.recommendation, 1000),
    options, deadline: str(p.deadline, 40) || null, sections, links,
    ...(approvalReadingOrder ? { approvalReadingOrder: true } : {}),
    createdAt: a.createdAt || null, requestedBy: a.requestedByAgentId ? { agentId: a.requestedByAgentId } : a.requestedByUserId ? { userId: a.requestedByUserId } : null,
    actions: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject', needsNote: true }],
    // 欄に出さない id も、カードの版（relay.mjs の cardVersion）には入れる。見た後に送り先の id だけが変わった承認を、古いカードの押しで通さないため
    ...(hidden.length ? { internalIds: Object.fromEntries(hidden) } : {}),
  };
}

// 新しい順・期限の近い順は app 側でも並べ替えられるよう、ここでは作成の新しい順だけにする。
export const inbox = (approvals, opts) => approvals.filter(a => a.status === 'pending').map(a => approvalToCard(a, opts)).sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)));

// 判断カード（Paperclip 本体の decisions・選択肢と入力欄つき）を card の型（v1）にする。
// 本体の SDK には判断カードを読む口が無いので、アプリは本体の口（GET /api/companies/:id/decisions?status=open・POST /api/decisions/:id/decide）を
// ログインした本人の名義でそのまま呼び、この関数で card にする（plugin とアプリで同じ部品を使う）。
// risk: metadata.risk があればそれ、無ければお金の言葉があれば money、それ以外は internal（効き目は課題へのコメント・担当を起こすなど社内のもの）。
export function decisionToCard(d) {
  const m = d.metadata && typeof d.metadata === 'object' ? d.metadata : {};
  const opts = Array.isArray(d.options) ? d.options : [];
  const inputs = Array.isArray(d.inputs) ? d.inputs : [];
  return {
    v: 1, id: d.id, kind: 'decision', risk: RISKS.includes(m.risk) ? m.risk : moneyIn([d.title, opts.map(o => o.label).join(' ')], [d.body]) ? 'money' : 'internal',
    title: str(d.title, 200), summary: '', recommendation: str(m.recommendation, 1000),
    options: opts.map(o => ({ id: str(o.id, 120), label: str(o.label, 200), style: ['primary', 'default', 'destructive'].includes(o.style) ? o.style : 'default' })).filter(o => o.id),
    inputs: inputs.map(i => ({ id: str(i.id, 120), label: str(i.label, 200), required: !!i.required, maxLength: Number.isFinite(i.maxLength) ? i.maxLength : 20000, ...(str(i.placeholder).trim() ? { placeholder: str(i.placeholder, 200) } : {}) })).filter(i => i.id),
    deadline: d.expiresAt || null,
    sections: str(d.body).trim() ? [{ kind: 'body', label: 'Details', text: str(d.body, 20000) }] : [],
    links: [], createdAt: d.createdAt || null,
    requestedBy: d.originAgentId ? { agentId: d.originAgentId } : null,
    origin: d.originIssueId ? { issueId: d.originIssueId } : null,
    // 選ぶとどうなるかの一行（判断の選択肢の description・アプリはボタンの下に出す。card-judge の q が「あとで」の時刻を読む）
    actions: opts.map(o => ({ id: str(o.id, 120), label: str(o.label, 200), ...(str(o.description).trim() ? { description: clipDesc(o.description) } : {}) })).filter(a => a.id),
  };
}

// 課題ごとの判断カード（issue-thread interactions）を card の型（v1）にする。
// 確認（request_confirmation）は SDK の respondInteraction（accept / reject）で答える。
// 質問（ask_user_questions）は、問いが 1 つで 1 つを選ぶ形だけを card にし、答えは押した本人の会社ごとの key で本体の respond の口に渡す
// （SDK に答えの中身を渡す口が無いため・回覧の設計 docs/design/2026-11-21-office-relay.md 2.1-3・3 節 P3）。問いが 2 つ以上・複数を選ぶ形は連問の card（questionsToCard）にする。
// 選んで返す確認（request_checkbox_confirmation）は、複数を選べる問い 1 つの連問の card（checkboxToCard）にし、押した本人の key で本体の accept（selectedOptionIds）・reject の口に渡す
// （SDK の respondInteraction は選んだ id を渡せず、本体が初めの選び（defaultSelectedOptionIds）で受けてしまうため）。
// ここに無い種類（課題の提案・接続の依頼・これから増える種類）は「Paperclip で開いて答える」お知らせ（questionLinkCard）にする
export const INTERACTION_KINDS = ['request_confirmation', 'ask_user_questions', 'request_checkbox_confirmation'];
export const QUESTION_OTHER = 'otherText'; // 自由に書く選択肢の入力欄の id
export function questionOf(i) {
  const qs = Array.isArray(i?.payload?.questions) ? i.payload.questions : [];
  if (qs.length !== 1) return null;
  const q = qs[0];
  if (!q || q.selectionMode !== 'single' || typeof q.id !== 'string' || !q.id.trim() || q.id.length > 160 || !Array.isArray(q.options) || !q.options.length) return null;
  return q;
}
export function interactionToCard(i) {
  if (!INTERACTION_KINDS.includes(i?.kind)) return null; // 知らない種類を「はい・いいえ」の確認として描かない
  if (i.kind === 'ask_user_questions') return questionToCard(i) || questionsToCard(i);
  if (i.kind === 'request_checkbox_confirmation') return checkboxToCard(i);
  const p = i.payload && typeof i.payload === 'object' ? i.payload : {};
  const title = str(i.title, 200) || str(p.prompt, 200);
  const details = str(p.detailsMarkdown, 20000);
  const prompt = str(p.prompt, 4000);
  const sections = [];
  if (prompt && prompt !== title) sections.push({ kind: 'body', label: 'Question', text: prompt });
  if (details.trim()) sections.push({ kind: 'body', label: 'Details', text: details });
  const accept = str(p.acceptLabel, 120) || 'Accept';
  const reject = str(p.rejectLabel, 120) || 'Reject';
  return {
    v: 1, id: i.id, kind: 'interaction',
    risk: moneyIn([title, accept, reject], [prompt, details]) ? 'money' : 'internal',
    title, summary: str(i.summary, 2000), recommendation: '',
    options: [], deadline: null, sections, links: [],
    createdAt: i.createdAt ? new Date(i.createdAt).toISOString() : null,
    requestedBy: i.createdByAgentId ? { agentId: i.createdByAgentId } : null,
    origin: i.issueId ? { issueId: i.issueId } : null,
    actions: [{ id: 'accept', label: accept }, { id: 'reject', label: reject, ...(p.rejectRequiresReason ? { needsNote: true } : {}) }],
  };
}

const RECOMMENDED_RE = /\s*[（(](?:推奨|recommended)[）)]\s*$/i;
// 自由に書く選択肢の入力欄の見出しと placeholder。ラベルの終わりの括弧（「期限を延ばす（新しい期限を YYYY-MM-DD HH:MM で書く）」）を「何を書くか」として読み、
// 「<選択肢>を選ぶ時だけ: <何を書くか>」の見出しにする（選択肢の文をそのまま見出しにすると、何を聞いているのか分からない）。
// 括弧が無ければ説明（description）、それも無ければ「答えの文を書く」。選択肢がそれだけの時（only）は「文で答えてください」
export function freeInputOf(opt, only = false) {
  const label = str(opt?.label, 200).replace(RECOMMENDED_RE, '').trim();
  const m = /^(.+?)\s*[（(]([^（）()]+)[）)]$/.exec(label);
  const choice = m ? m[1].trim() : label;
  const what = (m ? m[2] : str(opt?.description, 200)).trim() || '答えの文を書く';
  if (only) return { label: '文で答えてください', placeholder: what };
  return { label: `「${choice}」を選ぶ時だけ: ${what}`, placeholder: what };
}

function questionToCard(i) {
  const q = questionOf(i);
  if (!q) return null;
  const title = str(i.title, 200) || str(q.prompt, 200);
  // カードにできない形は web に回す: id が長い・空・共通の操作（aio:）と重なる、ラベルが空、自由に書く選択肢が 2 つ以上（入力欄は 1 つだけ・PR #108 のレビュー）
  const raw = q.options;
  if (raw.some(o => typeof o?.id !== 'string' || !o.id.trim() || o.id.length > 160 || o.id.startsWith('aio:') || !str(o?.label).trim())) return null;
  if (raw.filter(o => o?.freeText).length > 1) return null;
  const own = raw.map(o => ({ id: o.id, label: str(o.label, 200), free: !!o.freeText, description: str(o?.description, 600) }));
  const free = own.find(o => o.free) || null;
  // 記述だけの問い（選択肢が自由に書く 1 つだけ）には「担当に任せる」「自分でやる」を補う（答えは自由に書く選択肢に決まった文で返す・relay.mjs）。
  // 受信箱のカードが「答えを書く」だけにならないようにする（選択肢の無い判断を出さない）
  const synth = own.length === 1 && free && !Object.hasOwn(QUESTION_SYNTH_ANSWERS, free.id);
  const opts = synth ? [...QUESTION_SYNTH, ...own] : own;
  // 推奨の印: ラベルの終わりの「（推奨）」（担当・見張りが付ける）。その選択肢を推奨の形（primary）で出し、推奨の欄にも書く
  const selected = recommendationFor(q,raw);
  const rec = opts.find(o => o.id === selected?.id);
  const sections = [];
  if (str(q.prompt) && str(q.prompt) !== title) sections.push({ kind: 'body', label: 'Question', text: str(q.prompt, 4000) });
  if (str(q.helpText).trim()) sections.push({ kind: 'body', label: 'Details', text: str(q.helpText, 4000) });
  const described = opts.filter(o => o.description).map(o => `${o.label}: ${o.description}`).join('\n');
  if (described) sections.push({ kind: 'body', label: 'Options', text: described });
  return {
    v: 1, id: i.id, kind: 'interaction',
    risk: moneyIn([title, opts.map(o => o.label).join(' ')], [q.prompt, q.helpText]) ? 'money' : 'internal',
    title, summary: str(i.summary, 2000), recommendation: rec ? rec.label.replace(RECOMMENDED_RE, '') : '',
    ...(reasonOf(q,selected) ? { recommendationReason: reasonOf(q,selected) } : {}),
    options: opts.map(o => ({ id: o.id, label: o.label, style: o === rec ? 'primary' : 'default' })),
    // 自由に書く選択肢があれば入力欄を 1 つ付ける（選択肢がそれだけなら必須）。見出しは選択肢の文をそのまま使わない（freeInputOf）
    inputs: free ? [{ id: QUESTION_OTHER, ...freeInputOf(free, opts.length === 1), required: opts.length === 1, maxLength: 20000 }] : [],
    question: { id: q.id, free: free ? free.id : null, ...(synth ? { synth: true } : {}) },
    deadline: null, sections, links: [],
    createdAt: i.createdAt ? new Date(i.createdAt).toISOString() : null,
    requestedBy: i.createdByAgentId ? { agentId: i.createdByAgentId } : null,
    origin: i.issueId ? { issueId: i.issueId } : null,
    addressee: i.addresseeUserId || null,
    // 選ぶとどうなるかの一行（選択肢の説明・ACTION_DESC_MAX 字まで）。アプリはボタンの下に出す（無い版のアプリは読まない）
    actions: opts.map(o => ({ id: o.id, label: o.label, ...(o.description ? { description: clipDesc(o.description) } : {}) })),
  };
}

// 記述だけの問いに補う選択肢と、その答えの文（自由に書く選択肢に、この文を入れて返す）
export const QUESTION_SYNTH_ANSWERS = Object.freeze({
  'q:delegate': '担当に任せます。担当の判断で進めてください。',
  'q:self': '自分でやります。この課題は担当の手を止めて待ってください。',
});
const QUESTION_SYNTH = [
  { id: 'q:delegate', label: '担当に任せる', free: false, description: '答えを書かずに、担当の判断で進めてもらう' },
  { id: 'q:self', label: '自分でやる', free: false, description: '担当は手を止め、あなたが進める' },
];
const clipDesc = t => { const s = str(t, 2000).replace(/\s+/g, ' ').trim(); return [...s].length <= ACTION_DESC_MAX ? s : `${[...s].slice(0, ACTION_DESC_MAX - 1).join('')}…`; };

// ---- 問いが 2 つ以上・複数を選ぶ形の質問（TestFlight の指摘 2026-12-01 G1） ----
// 1 問 1 画面で答え、全部そろえて「答えを送る」で 1 回だけ本体の respond に渡す（アプリの Questions 画面・外の質問の連問と同じ形）。
// 押した値は inputs の sel:<問いの id>（選んだ選択肢の id の JSON の配列）と free:<問いの id>（自由に書く選択肢の文）。
// 自由に書く選択肢（freeText）は選択肢の並びから外して書く欄にし、文があれば答えの optionIds にその id を足して otherText にする。
// 1 つを選ぶ問いでは、書く欄も選択肢の 1 つ（freeIsChoice・選ぶ物と文の両方は送れない）。
// カードにできない形（問いが 5 つ以上・選択肢が多すぎる・自由に書く選択肢が 2 つ以上・id の形が違う）は、従来の「Paperclip で答える」お知らせに残す
export const QUESTIONS_ACTION = 'oq:answers'; // アプリの outside-questions.ts の ANSWERS_ACTION と同じ（アプリは連問をこの操作で送る）
export const QUESTIONS_SEL = 'sel:';
export const QUESTIONS_FREE = 'free:';
export const QUESTIONS_MAX = 4; // 外の質問の連問と同じ上限（通知 API の inputs の数を増やさない）
const QUESTION_OPTIONS_MAX = 20;
const QUESTION_INPUT_MAX = 5000; // 通知 API の inputs の値の上限
const recommendedOf = o => o?.recommended === true || RECOMMENDED_RE.test(str(o?.label));

// 明示された一意な候補だけを表示。先頭の選択肢や別の設問から推測しない。
function recommendationFor(q, options) {
  const id = typeof q.recommended==='string' ? q.recommended.trim() : '';
  if (id && !options.some(o=>o.id===id)) return null;
  const matches = options.filter(o=>recommendedOf(o) || (!!id && o.id===id));
  return matches.length===1 ? matches[0] : null;
}
const reasonOf = (q,rec) => rec ? str(q.recommendationReason,600).trim() || str(rec.recommendationReason,600).trim() : '';
export const standalone = id => /^(?:none|none_of_above|not_started)$/i.test(id);
export function questionsOf(i) {
  const qs = Array.isArray(i?.payload?.questions) ? i.payload.questions : [];
  if (!qs.length || qs.length > QUESTIONS_MAX) return null;
  const out = [];
  for (const q of qs) {
    if (!q || typeof q.id !== 'string' || !q.id.trim() || q.id.length > 160 || !['single', 'multi'].includes(q.selectionMode)) return null;
    const raw = Array.isArray(q.options) ? q.options : [];
    if (!raw.length || raw.length > QUESTION_OPTIONS_MAX) return null;
    if (raw.some(o => typeof o?.id !== 'string' || !o.id.trim() || o.id.length > 160 || !str(o?.label).trim())) return null;
    if (new Set(raw.map(o => o.id)).size !== raw.length) return null;
    const frees = raw.filter(o => o?.freeText);
    if (frees.length > 1) return null;
    const free = frees[0] || null;
    const opts = raw.filter(o => !o?.freeText);
    // 選んだ物の JSON の配列が通知 API の inputs の値に収まる形だけ
    if (JSON.stringify(opts.map(o => o.id)).length > QUESTION_INPUT_MAX) return null;
    const rec = recommendationFor(q,raw);
    const reason = reasonOf(q,rec) || (rec && rec===free ? str(free.description,600).trim() : '');
    const fi = free ? freeInputOf(free, !opts.length) : null;
    const exclusiveIds = opts.filter(o => o.exclusive === true || standalone(o.id) || /^(?:まだ何もしていない|該当なし|どれもない)(?:$|[。 　])/.test(o.label)).map(o=>o.id);
    const optional = q.required === false || (!!free && !opts.length && /[（(]任意[）)]/.test(q.prompt));
    const prev = out.at(-1);
    const when = q.when ?? (optional && /修正|直し/.test(q.prompt) && prev?.options.some(o=>o.id==='edit') ? {questionId:prev.id,optionId:'edit'} : undefined);
    if (when && !out.some(p=>p.id===when.questionId && p.options.some(o=>o.id===when.optionId))) return null;
    out.push({
      ...(exclusiveIds.length && q.selectionMode==='multi' ? {exclusiveIds} : {}),
      ...(optional ? {optional} : {}), ...(when ? {when} : {}),
      id: q.id, text: str(q.prompt, 4000), ...(str(q.helpText).trim() ? { help: str(q.helpText, 4000) } : {}),
      options: opts.map(o => ({ id: o.id, label: str(o.label, 200).replace(RECOMMENDED_RE, '').trim(), ...(str(o?.description).trim() ? { description: clipDesc(o.description) } : {}) })),
      multiSelect: q.selectionMode === 'multi', allowFreeText: !!free,
      ...(free ? { freeLabel: fi.label, freePlaceholder: fi.placeholder, ...(q.selectionMode === 'single' ? { freeIsChoice: true } : {}) } : {}),
      ...(rec && rec!==free ? { recommended: rec.id } : {}),
      ...(rec && rec===free ? { recommendFree: true } : {}),
      ...(reason ? { recommendationReason: reason } : {}),
      free: free ? free.id : null,
    });
  }
  if (new Set(out.map(q => q.id)).size !== out.length) return null;
  return out;
}

function questionsToCard(i) {
  const qs = questionsOf(i);
  if (!qs) return null;
  const title = str(i.title, 200) || str(qs[0].text, 200);
  const labels = qs.flatMap(q => q.options.map(o => o.label));
  const risk = moneyIn([title, labels.join(' ')], qs.flatMap(q => [q.text, q.help])) ? 'money' : 'internal';
  const rec0 = qs[0].recommended ? qs[0].options.find(o => o.id === qs[0].recommended) : null;
  const summary = str(i.summary, 2000) || [`質問 ${qs.length} 問: ${clipDesc(qs[0].text)}`, rec0 ? `推奨: ${rec0.label}` : ''].filter(Boolean).join('\n');
  return {
    v: 1, id: i.id, kind: 'interaction', risk, title, summary, recommendation: '',
    options: [], inputs: [],
    // アプリに描かせる問い（free は答えを組む時に使う id なので送らない）
    questions: qs.map(({ free, ...q }) => q),
    // 押した時の照合に使う覚え（relay.mjs が sent に残す）
    question: { multi: true, items: qs.map(q => ({ id: q.id, options: q.options.map(o => o.id), multiSelect: q.multiSelect, free: q.free, ...(q.exclusiveIds ? {exclusiveIds:q.exclusiveIds}:{}), ...(q.optional ? {optional:true}:{}), ...(q.when ? {when:q.when}:{}) })) },
    deadline: null,
    sections: [{ kind: 'body', label: 'Questions', text: qs.map(q => q.text.replace(/\s+/g, ' ').trim()).join('\n') }],
    links: [],
    createdAt: i.createdAt ? new Date(i.createdAt).toISOString() : null,
    requestedBy: i.createdByAgentId ? { agentId: i.createdByAgentId } : null,
    origin: i.issueId ? { issueId: i.issueId } : null,
    addressee: i.addresseeUserId || null,
    actions: [{ id: QUESTIONS_ACTION, label: '答えを送る' }],
  };
}

const parseSel = v => { if (v === undefined || v === '') return []; if (typeof v !== 'string') return null; try { const a = JSON.parse(v); return Array.isArray(a) && a.every(x => typeof x === 'string') ? a : null; } catch { return null; } };

// 押された値から本体の respond の答え（[{ questionId, optionIds, otherText? }]）を組む（通信しない）。
// meta: card.question（{ multi, items }）。足りない・形が違う時は { ok: false, reason }
export function questionsAnswerOf(meta, inputs) {
  const values = inputs && typeof inputs === 'object' ? inputs : {};
  const items = Array.isArray(meta?.items) ? meta.items : [];
  if (!meta?.multi || !items.length) return { ok: false, reason: 'unknown-action' };
  const answers = [];
  for (const q of items) {
    const sel = parseSel(values[QUESTIONS_SEL + q.id]);
    if (sel === null) return { ok: false, reason: 'invalid-answers' };
    if (sel.some(x => !q.options.includes(x)) || new Set(sel).size !== sel.length) return { ok: false, reason: 'invalid-answers' };
    if (!q.multiSelect && sel.length > 1) return { ok: false, reason: 'invalid-answers' };
    const freeRaw = values[QUESTIONS_FREE + q.id];
    const free = typeof freeRaw === 'string' ? freeRaw.trim().slice(0, 20000) : '';
    if (free && !q.free) return { ok: false, reason: 'invalid-answers' };
    if (free && !q.multiSelect && sel.length) return { ok: false, reason: 'invalid-answers' }; // 1 つを選ぶ問いで、選ぶ物と書いた文の両方は送れない
    const active = !q.when || answers.some(a=>a.questionId===q.when.questionId && a.optionIds.includes(q.when.optionId));
    if (!active && (sel.length || free)) return {ok:false,reason:'invalid-answers'};
    if (sel.length + Number(!!free) > 1 && sel.some(id=>q.exclusiveIds?.includes(id) || standalone(id))) return {ok:false,reason:'invalid-answers'};
    if (!sel.length && !free && (!active || q.optional)) continue;
    if (!sel.length && !free) return { ok: false, reason: 'incomplete-answers' }; // 全部の問いをそろえて 1 回で送る
    answers.push({ questionId: q.id, optionIds: free ? [...sel, q.free] : sel, ...(free ? { otherText: free } : {}) });
  }
  return answers.length ? { ok: true, answers } : {ok:false,reason:'incomplete-answers'};
}

// ---- 選んで返す確認（request_checkbox_confirmation・0.22.0） ----
// 今のアプリの連問の画面は、何も選ばないと「答えを送る」を押せず、断る操作も出ない。アプリの版を上げずに済むよう、
// 0 件で返す（minSelected が 0 の時だけ）と断る（reject）を、選択肢として足す。担当の選択肢の id と重ならないよう 'cb:' で始める
export const CHECKBOX_NONE = 'cb:none';
export const CHECKBOX_REJECT = 'cb:reject';
const CHECKBOX_Q = 'checkbox';
const NONE_LABEL = 'どれも選ばない（0 件）';
const HELP_MAX = 4000; // アプリの問いの説明の長さ（questionsOf の help と同じ）
const HELP_CUT = '\n…（長いので途中まで。続きは Paperclip の課題で読めます）';
// カードにできない形（選択肢が多すぎる・id や名前の形が違う・決まりどおりの答えが作れない）は null（呼び手がお知らせにする）
function checkboxToCard(i) {
  const p = i.payload && typeof i.payload === 'object' ? i.payload : {};
  const raw = Array.isArray(p.options) ? p.options : [];
  if (!str(p.prompt).trim() || !raw.length || raw.length > QUESTION_OPTIONS_MAX) return null;
  if (raw.some(o => typeof o?.id !== 'string' || !o.id.trim() || o.id.length > 160 || o.id.startsWith('cb:') || !str(o?.label).trim())) return null;
  if (new Set(raw.map(o => o.id)).size !== raw.length) return null;
  if (JSON.stringify([...raw.map(o => o.id), CHECKBOX_NONE, CHECKBOX_REJECT]).length > QUESTION_INPUT_MAX) return null;
  const min = Number.isInteger(p.minSelected) && p.minSelected > 0 ? p.minSelected : 0;
  const max = Number.isInteger(p.maxSelected) && p.maxSelected >= 0 ? p.maxSelected : null;
  if (min > raw.length || (max !== null && min > max)) return null;
  const accept = str(p.acceptLabel, 80).trim() || '送る';
  const reject = str(p.rejectLabel, 80).trim() || '断る';
  const reasonRequired = p.rejectRequiresReason === true;
  const reasonOk = reasonRequired || p.allowDeclineReason !== false;
  const options = [
    ...raw.map(o => ({ id: o.id, label: str(o.label, 200), ...(str(o.description).trim() ? { description: clipDesc(o.description) } : {}) })),
    ...(min === 0 ? [{ id: CHECKBOX_NONE, label: NONE_LABEL, description: clipDesc(`何も選ばずに「${accept}」で返す`) }] : []),
    // 理由が要る時は、書く欄だけで断る（理由の無い「断る」を押させない）
    ...(reasonRequired ? [] : [{ id: CHECKBOX_REJECT, label: reject, description: '選んだ物は送らずに、この返事だけを返す' }]),
  ];
  const labelOf = new Map(raw.map(o => [o.id, str(o.label, 200)]));
  const first = (Array.isArray(p.defaultSelectedOptionIds) ? p.defaultSelectedOptionIds : []).map(id => labelOf.get(id)).filter(Boolean);
  const count = [min > 0 ? `${min} 件以上` : '', max !== null && max < raw.length ? `${max} 件まで` : ''].filter(Boolean).join('・');
  const rules = clip([
    `選んだ物を「${accept}」で返します${count ? `（選べるのは ${count}・数が合わないと届きません）` : ''}。`,
    // 今のアプリは、plugin が断った答えにも「答えを送った」と出して閉じる。送る前に読めるよう、届かない組み合わせを書く
    `送れるのは次のどれか 1 つだけです: ${['選んだ物', ...(min === 0 ? [`「${NONE_LABEL}」`] : []), `「${reject}」${reasonOk ? '（理由の文を書くとこの返事になります）' : ''}`].join('／')}。混ぜて送ると届かず、この確認が受信箱に残ります。`,
    first.length ? `担当が初めに選んでいた物: ${first.join('、')}` : '', // アプリは初めの選びを付けられないので、文で見せる
  ].filter(Boolean).join('\n'), 1000);
  const details = str(p.detailsMarkdown, 20000).trim();
  const room = HELP_MAX - rules.length - 2;
  const help = [details.length > room ? details.slice(0, room - HELP_CUT.length) + HELP_CUT : details, rules].filter(Boolean).join('\n\n');
  const prompt = str(p.prompt, 4000);
  const title = str(i.title, 200).trim() || str(prompt, 200);
  return {
    v: 1, id: i.id, kind: 'interaction',
    risk: moneyIn([title, accept, reject, ...raw.map(o => o.label)], [prompt, details, ...raw.map(o => o.description)]) ? 'money' : 'internal',
    title, summary: str(i.summary, 2000) || `当てはまる物を選ぶ問い: ${clipDesc(prompt)}`, recommendation: '',
    options: [], inputs: [],
    questions: [{
      id: CHECKBOX_Q, text: prompt, help, options, multiSelect: true, allowFreeText: reasonOk,
      ...(reasonOk ? { freeLabel: `「${reject}」で返す時だけ: ${str(p.rejectReasonLabel, 160).trim() || '理由を書く'}`, freePlaceholder: str(p.declineReasonPlaceholder, 240).trim() || `書くと「${reject}」と理由を返します` } : {}),
    }],
    // 押した時の照合に使う覚え（relay.mjs が sent に残す）。理由の文があれば「断る」になる（questionsAnswerOf の free）
    question: { multi: true, checkbox: { min, max, reasonRequired }, items: [{ id: CHECKBOX_Q, options: options.map(o => o.id), multiSelect: true, free: reasonOk ? CHECKBOX_REJECT : null }] },
    deadline: null,
    sections: [{ kind: 'body', label: 'Questions', text: prompt.replace(/\s+/g, ' ').trim() }],
    links: [],
    createdAt: i.createdAt ? new Date(i.createdAt).toISOString() : null,
    requestedBy: i.createdByAgentId ? { agentId: i.createdByAgentId } : null,
    origin: i.issueId ? { issueId: i.issueId } : null,
    addressee: i.addresseeUserId || null,
    actions: [{ id: QUESTIONS_ACTION, label: '答えを送る' }],
  };
}
// questionsAnswerOf が組んだ答えを、本体の accept（選んだ id）か reject（理由）にする（通信しない）。
// 食い違う答え（選んだ物と「どれも選ばない」・選んだ物と「断る」）は、どちらかに決めつけずに断る（card は残り、選び直せる）
export function checkboxAnswerOf(meta, answers) {
  const rule = meta?.checkbox;
  const a = Array.isArray(answers) && answers.length === 1 ? answers[0] : null;
  if (!rule || !a) return { ok: false, reason: 'unknown-action' };
  const ids = [...new Set(a.optionIds)];
  const none = ids.includes(CHECKBOX_NONE), reject = ids.includes(CHECKBOX_REJECT);
  const picked = ids.filter(x => x !== CHECKBOX_NONE && x !== CHECKBOX_REJECT);
  if ([none, reject, picked.length > 0].filter(Boolean).length !== 1) return { ok: false, reason: 'invalid-answers' };
  if (reject) {
    const reason = str(a.otherText).trim();
    return rule.reasonRequired && !reason ? { ok: false, reason: 'note-required' } : { ok: true, action: 'reject', reason };
  }
  if (picked.length < rule.min || (rule.max !== null && picked.length > rule.max)) return { ok: false, reason: 'invalid-answers' };
  return { ok: true, action: 'accept', selectedOptionIds: picked };
}

// 種類ごとの題と、中身の行（questionLinkCard が使う）。知らない種類は prompt と選択肢の名前だけを使う
function linkTextOf(i) {
  const p = i.payload && typeof i.payload === 'object' ? i.payload : {};
  const list = v => (Array.isArray(v) ? v : []);
  if (i.kind === 'ask_user_questions') return { title: str(list(p.questions)[0]?.prompt, 200), lines: list(p.questions).map(q => q?.prompt) };
  if (i.kind === 'suggest_tasks') return { title: `課題の提案 ${list(p.tasks).length} 件`, lines: list(p.tasks).map(t => t?.title) };
  if (i.kind === 'connection_intent') return { title: `${str(p.serviceName, 160).trim() || '外のサービス'} の接続の依頼`, lines: [] };
  return { title: str(p.prompt, 200), lines: [p.prompt, ...list(p.options).map(o => o?.label)] };
}

// アプリで答えられない形の質問（問いが 5 つ以上・選択肢が多すぎるなど）と、アプリで扱えない種類の問い（課題の提案・接続の依頼・知らない種類）を、
// 受信箱から取りこぼさないためのお知らせ（押す操作なし・元の画面で答える）。
// 問いの行には番号を付けない（アプリのお知らせの画面が行ごとに番号を付ける・「1. 1.」と重ねない・TestFlight の指摘 2026-12-01 G3）。
// link: { identifier, href }（href は https だけ）
export function questionLinkCard(i, link = {}) {
  if (!i?.kind) return null;
  const asks = i.kind === 'ask_user_questions';
  const own = linkTextOf(i);
  if (asks && !own.lines.length) return null; // 問いの無い質問は答えようが無いので出さない
  const title = str(i.title, 200) || own.title || '答えを待っている質問';
  const listed = own.lines.slice(0, 10).map(t => str(t, 300).replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  const href = typeof link.href === 'string' && /^https:\/\//.test(link.href) ? link.href : null;
  const ident = str(link.identifier, 40).trim();
  const steps = { kind: 'steps', label: 'すること', text: `この質問はアプリでは答えられない形です${asks ? `（問い ${own.lines.length} つ）` : ''}。Paperclip の課題${ident ? ` ${ident}` : ''}を開いて答えてください`, ...(href ? { url: { label: 'Paperclip で開く', href } } : {}) };
  return {
    v: 1, id: i.id, kind: 'notice', risk: moneyIn([title], [listed]) ? 'money' : 'internal', title,
    summary: str(i.summary, 2000), recommendation: '', options: [], inputs: [], deadline: null,
    sections: [...(listed ? [{ kind: 'body', label: 'Questions', text: listed }] : []), steps], links: [],
    createdAt: i.createdAt ? new Date(i.createdAt).toISOString() : null,
    requestedBy: i.createdByAgentId ? { agentId: i.createdByAgentId } : null,
    origin: i.issueId ? { issueId: i.issueId } : null,
    addressee: i.addresseeUserId || null,
    answerOnWeb: true,
    actions: [],
  };
}

// ---- 項目ごとの可否の依頼（request_item_verdicts）を種類ごとに 1 枚にまとめた判断カード（0.10.5） ----
// 担当が候補ごとに判断書（項目の label・description）を付けて人の確認を待つ依頼を、同じ種類（relay.mjs の verdictGroupOf）ごとに 1 枚にする。
// 押す操作は「全部認める」だけ（各項目を approve で返す）。推奨の語は付けない（推奨にする種類は docs/ops/inbox-answers.md で決まるが、plugin では種類を見分けられないため）。「一覧で見る」は Paperclip の最初の課題への https の link。
// entries: [{ issueId, identifier, interaction }]（作られた順）。答えの済んだ項目（result.items）は数えない。押した時の照合に使うので、読んだ時刻は入れない
export const VERDICTS_ACTION = 'verdicts:approve';
export const VERDICTS_SHOWN_MAX = 5;
export const unresolvedItemsOf = i => {
  const p = i?.payload && typeof i.payload === 'object' ? i.payload : {};
  const done = new Set((Array.isArray(i?.result?.items) ? i.result.items : []).map(x => x?.id));
  return (Array.isArray(p.items) ? p.items : []).filter(x => x && typeof x.id === 'string' && x.id && !done.has(x.id));
};
// 1 ページに出す項目の数（利用者の指摘で 5・10 は多い）
export const VERDICTS_PAGE = 5;
export const VERDICT_PICK = { approve: 'approve', reject: 'reject', later: 'later' };
export const laterKeyOf = (interactionId, itemId) => `${interactionId}:${itemId}`;
const verdictsOfReq = i => { const p = i?.payload && typeof i.payload === 'object' ? i.payload : {}; return Array.isArray(p.verdicts) ? p.verdicts : ['approve', 'reject']; };
const reasonsOfReq = i => { const p = i?.payload && typeof i.payload === 'object' ? i.payload : {}; return Array.isArray(p.requireReasonOn) ? p.requireReasonOn : ['reject']; };
// アプリで 1 つずつ答えられる依頼か: 認めるのに理由が要らない（認めない時の理由は欄で書ける）
export const itemAnswerable = i => verdictsOfReq(i).includes('approve') && !reasonsOfReq(i).includes('approve');
// アプリで「全部認める」を押せる依頼か: 一括の承認を断っていない（allowBulkApprove: false でない）・認めるのに理由が要らない
export const bulkApprovable = i => {
  const p = i?.payload && typeof i.payload === 'object' ? i.payload : {};
  const verdicts = Array.isArray(p.verdicts) ? p.verdicts : ['approve', 'reject'];
  const reasons = Array.isArray(p.requireReasonOn) ? p.requireReasonOn : ['reject'];
  return p.allowBulkApprove !== false && verdicts.includes('approve') && !reasons.includes('approve');
};
const minIso = list => list.map(v => { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }).filter(t => t !== null).sort((a, b) => a - b).map(t => new Date(t).toISOString())[0] || null;
// 0.10.8: 1 枚に出すのは、まだ答えの無い項目のうち VERDICTS_PAGE（5）つだけ。各項目は 1 問 1 画面で「認める・認めない・あとで」を選ぶ（連問の card と同じ形・アプリは作り直さない）。
// 「あとで」にした項目（later: { '<依頼の id>:<項目の id>': 時刻 }）は後ろに回る。答えを送ると、次の回に残りの項目で次の 5 つの card に作り直される
export function verdictsCard({ id, label, href = null, canAnswer = true, entries = [], later = {} }) {
  const rows = (Array.isArray(entries) ? entries : []).map(e => ({ e, items: unresolvedItemsOf(e?.interaction) })).filter(r => r.items.length);
  if (!rows.length) return null;
  const items = rows.flatMap(r => r.items);
  const laterAt = (e, x) => { const v = later && typeof later === 'object' ? later[laterKeyOf(e?.interaction?.id, x.id)] : undefined; return Number.isFinite(v) ? v : null; };
  const flat = rows.flatMap(r => r.items.map((x, k) => ({ e: r.e, x, at: laterAt(r.e, x), k })));
  const ordered = flat.map((f, n) => ({ ...f, n })).sort((a, b) => (a.at === null ? 0 : 1) - (b.at === null ? 0 : 1) || (a.at ?? 0) - (b.at ?? 0) || a.n - b.n);
  // アプリで答えられない項目（認めるのに理由が要る依頼）は、答えられる項目のページを止めないよう後ろに回す。答えられる項目が無い時だけ、その項目をお知らせにする
  const answerable = canAnswer ? ordered.filter(f => itemAnswerable(f.e.interaction)) : [];
  const page = (answerable.length ? answerable : ordered).slice(0, VERDICTS_PAGE);
  const n = items.length;
  const name = str(label, 120).trim() || '項目の確認';
  const title = `確認待ちの項目 ${n} 件 — ${name}`;
  const link = typeof href === 'string' && /^https:\/\//.test(href) ? href : null;
  const ident = str(rows[0].e?.identifier, 40).trim();
  const press = answerable.length > 0;
  const lines = page.map(p => p.x).map(x => { const d = oneLine(x.description); return `${oneLine(x.label)}${d ? ` — ${clip(d, 120)}` : ''}`; });
  const more = n - lines.length;
  const listed = [...lines, ...(more > 0 ? [`ほか ${more} 件`] : [])].join('\n');
  const prompt = oneLine(rows[0].e?.interaction?.payload?.prompt);
  const summary = `担当が項目ごとに判断書を付けて、確認を待っています（課題 ${rows.length} 件・項目 ${n} 件）。${prompt ? clip(prompt, 300) : ''}`.trim();
  // お金の札は、このページの 5 つだけでなく、まとめた依頼の項目の文字の全部で決める（危ない側に倒す・Paperclip の requestItemVerdictsPayloadSchema の文字の欄）。
  // 題（interaction.title）と項目の label は言葉でも当てる側（判断カードの選択肢の label と同じ）、prompt・detailsMarkdown・reasonLabel・項目の description・previewMarkdown は
  // 金額の形で当てる側（interactionToCard の request_confirmation と同じ扱い）
  const reqs = rows.map(r => r.e?.interaction || {});
  const pay = i => (i.payload && typeof i.payload === 'object' ? i.payload : {});
  const heads = [title, ...reqs.map(i => i.title), ...items.map(x => x.label)];
  const bodies = [...reqs.flatMap(i => [pay(i).prompt, pay(i).detailsMarkdown, pay(i).reasonLabel]), ...items.flatMap(x => [x.description, x.previewMarkdown])];
  const risk = moneyIn(heads, bodies) ? 'money' : 'internal';
  const base = {
    v: 1, id, risk, title, summary, recommendation: '', inputs: [], deadline: null, links: [],
    createdAt: minIso(rows.map(r => r.e?.interaction?.createdAt)),
    requestedBy: rows[0].e?.interaction?.createdByAgentId ? { agentId: rows[0].e.interaction.createdByAgentId } : null,
    addressee: rows[0].e?.interaction?.addresseeUserId || null,
  };
  if (!press) {
    // 一括で答えられない依頼（理由が要る・一括を断っている）と、答えを渡す口の無い会社は、押す操作の無い「Paperclip で答える」お知らせにする
    const steps = { kind: 'steps', label: 'すること', text: `Paperclip の課題${ident ? ` ${ident}` : ''}を開いて、項目ごとに答えてください`, ...(link ? { url: { label: '一覧で見る', href: link } } : {}) };
    return { ...base, kind: 'notice', options: [], sections: [{ kind: 'body', label: '判断書の要点', text: listed }, steps], answerOnWeb: true, actions: [] };
  }
  const pages = Math.ceil(n / VERDICTS_PAGE);
  const rest = n - page.length;
  const qs = page.map((p, k) => {
    const canReject = verdictsOfReq(p.e.interaction).includes('reject');
    const rejectNeedsReason = canReject && reasonsOfReq(p.e.interaction).includes('reject');
    const d = oneLine(p.x.description);
    const pid = str(p.e?.identifier, 40).trim();
    const help = [d ? clip(d, 600) : '担当の判断書に理由が書かれていません', pid ? `課題 ${pid}` : ''].filter(Boolean).join('\n');
    const options = [
      { id: VERDICT_PICK.approve, label: '認める', description: '担当の判断書のとおりにします' },
      ...(canReject && !rejectNeedsReason ? [{ id: VERDICT_PICK.reject, label: '認めない', description: '担当の判断書を認めません' }] : []),
      { id: VERDICT_PICK.later, label: 'あとで', description: '今は決めず、後ろに回します' },
    ];
    return {
      id: `q${k}`, text: `${k + 1}/${page.length}　${clip(oneLine(p.x.label), 200)}`, help, options, multiSelect: false,
      allowFreeText: rejectNeedsReason,
      ...(rejectNeedsReason ? { freeLabel: '認めない時の理由', freePlaceholder: '認めない理由を書くと「認めない」で送ります', freeIsChoice: true } : {}),
      free: rejectNeedsReason ? VERDICT_PICK.reject : null,
      ref: { issueId: p.e.issueId, interactionId: p.e.interaction.id, itemId: p.x.id },
    };
  });
  const head = `今は ${page.length} つを 1 つずつ決めてください${rest > 0 ? `（残り ${rest}・あと ${pages - 1} ページ）` : ''}。「あとで」にした物は後ろに回ります。`;
  return {
    ...base, kind: 'interaction',
    title: `${title}${pages > 1 ? `（1/${pages} ページ）` : ''}`,
    summary: `${summary}\n${head}`,
    options: [], inputs: [],
    questions: qs.map(({ free, ref, ...q }) => q),
    question: { multi: true, verdicts: true, items: qs.map(q => ({ id: q.id, options: q.options.map(o => o.id), multiSelect: false, free: q.free, ref: q.ref })) },
    sections: [
      { kind: 'body', label: `このページの ${page.length} つ`, text: lines.join('\n') },
      { kind: 'body', label: '一覧', text: `課題 ${rows.length} 件${ident ? `（最初の課題 ${ident}）` : ''}・項目 ${n} 件`, ...(link ? { url: { label: '一覧で見る', href: link } } : {}) },
    ],
    actions: [{ id: QUESTIONS_ACTION, label: '答えを送る' }],
  };
}

// ---- 結びついた人が担当の課題（見直し待ち・未着手・止まり）を種類ごとに 1 枚にまとめた「あなたの番」のお知らせ（0.10.5） ----
// 押す操作は無い（各課題を開く link と、アプリの「あとで」だけ）。状態を変える操作は、一覧の操作が危ないので入れない。
// rows: [{ identifier, title, status, href, createdAt }]（新しい順）。本文に出すのは MINE_SHOWN_MAX 件まで・件数は全部
export const MINE_SHOWN_MAX = 5;
export const MINE_STATUSES = ['in_review', 'todo', 'blocked'];
const MINE_WORD = { in_review: '見直し待ち', todo: '未着手', blocked: '止まり' };
// day: 日本時間の今日（YYYY-MM-DD）。付けるとアプリに「閉じる」が出る（閉じても、課題が残れば翌日また出る・2026-12-12 持ち主「クローズする選択肢がない」）
export function mineCard({ id, label, rows = [], day = null }) {
  const list = (Array.isArray(rows) ? rows : []).filter(r => MINE_STATUSES.includes(r?.status));
  if (!list.length) return null;
  const n = list.length;
  const name = str(label, 60).trim() || 'そのほか';
  const counts = MINE_STATUSES.map(s => [s, list.filter(r => r.status === s).length]).filter(([, c]) => c).map(([s, c]) => `${MINE_WORD[s]} ${c}`).join('・');
  const shown = list.slice(0, MINE_SHOWN_MAX);
  const lineOf = r => `${[str(r.identifier, 40).trim(), oneLine(r.title).slice(0, 160)].filter(Boolean).join(' ')}（${MINE_WORD[r.status]}）`;
  const linkOf = r => (typeof r.href === 'string' && /^https:\/\//.test(r.href) ? r.href : null);
  const first = shown.find(linkOf);
  const more = n - shown.length;
  const steps = { kind: 'steps', label: 'すること', text: `Paperclip で課題を開いて進めてください${more > 0 ? `（本文は新しい ${shown.length} 件・ほか ${more} 件）` : ''}`, ...(first ? { url: { label: '最新の課題を開く', href: linkOf(first) } } : {}) };
  const title = `あなたの番: ${name} ${n} 件`;
  return {
    v: 1, id, kind: 'notice', risk: moneyIn([title], list.map(r => oneLine(r.title))) ? 'money' : 'internal', title,
    summary: `あなたが担当の課題です（${counts}）。`, recommendation: '', options: [], inputs: [], deadline: null,
    sections: [{ kind: 'body', label: '新しい課題', text: shown.map(lineOf).join('\n') }, steps],
    // 「最新の課題を開く」（steps の url）と同じ課題を開くボタンを 2 つ並べない
    links: shown.filter(r => linkOf(r) && linkOf(r) !== (first ? linkOf(first) : null)).map(r => ({ label: `${str(r.identifier, 40).trim() || '課題'} を開く`, url: linkOf(r) })),
    createdAt: minIso(list.map(r => r.createdAt)), requestedBy: null, actions: [],
    day: typeof day === 'string' ? day : null,
  };
}

// ---- 件カード（docs/design/2026-11-24-secretary-conversation-kanban.md 4.4） ----
// 担当が件の形（概要・決めてほしい事・私なら・なぜなら・根拠）で書いた確認待ちの課題を、判断カードの形で送る。
// アプリに渡す kind は 'interaction'（今の版のアプリが選択肢つきの判断カードとして描く）。plugin の中の種類は 'case'（relay.mjs）。
// opt: 担当が節「選択肢」に書いた選択肢（id は case:opt:<番号>・番号は 1 から）
export const CASE_ACTIONS = { go: 'case:go', drop: 'case:drop', opt: 'case:opt:' };
const CASE_DROP_LABEL = '取り下げる'; // 理由が任意なことはシートの題で伝える（ボタンの名前に足すとシートの文が重なる）
const CASE_SECTIONS = [['summary', '概要'], ['ask', '決めてほしい事'], ['options', '選択肢'], ['rec', '私なら'], ['why', 'なぜなら'], ['evidence', '根拠']];
// 押した選択肢の名前（今の card の actions から。担当が書いた選択肢だけ）。無ければ ''
export const casePickLabel = (card, actionId) => (typeof actionId === 'string' && actionId.startsWith(CASE_ACTIONS.opt) ? str((card?.actions || []).find(a => a?.id === actionId)?.label, 200) : '');
// issue: { id, title, assigneeAgentId }・kase: 判断の形から取った欄。読んだ時刻・課題の更新時刻は入れない（版が揺れると押せなくなる）
// 選択肢は、担当が節「選択肢」に書いた物（名前・押すと起きる事・推奨）をそのまま出す（仕様 2026-12-04「問いを出す前の判定」5 節）。
// 決め打ちの「推奨で進める」は、節が無く、問いの文が答えを挙げていない（「ある／ない／不明」などの形でない）時にだけ残す。
// 問いの文が答えを挙げているのに節が無い時は「推奨で進める」を出さない（挙げた答えと合わない 1 つのボタンで答えさせない）
export function caseToCard(issue, kase) {
  const k = kase && typeof kase === 'object' ? kase : {};
  const f = name => str(k[name], 4000).trim();
  const title = str(issue?.title, 200), rec = f('rec');
  // 選択肢の決まりは、タスクボードの画面と同じ関数で決める（caseChoices）
  const choice = caseChoices({ options: f('options'), rec, ask: f('ask') });
  const picks = choice.picks.map((o, n) => ({ ...o, id: `${CASE_ACTIONS.opt}${n + 1}` })), go = choice.go;
  // お金の話・金額の形のある物は、要約と推奨に中身を入れない（ロック画面に出るため）。中身は節で読む
  const risk = moneyIn([title, rec, ...picks.map(p => p.label)], [f('summary'), f('ask'), f('why'), ...picks.map(p => p.effect)]) ? 'money' : 'internal';
  const open = risk === 'internal';
  const one = t => t.replace(/\s+/g, ' ').trim();
  const cut = (t, n) => (t.length <= n ? t : `${t.slice(0, n - 1)}…`);
  const picked = picks.find(p => p.recommended) || null;
  return {
    v: 1, id: issue.id, kind: 'interaction', risk, title,
    summary: open ? cut(f('summary') || f('ask'), 2000) : '', recommendation: open ? cut(rec || (picked ? picked.label : ''), 2000) : '',
    options: [
      ...picks.map(p => ({ id: p.id, label: p.label, style: p.recommended ? 'primary' : 'default', ...(p.effect ? { note: cut(one(p.effect), 200) } : {}) })),
      ...(go ? [{ id: CASE_ACTIONS.go, label: '推奨で進める', style: 'primary', note: cut(one(rec), 200) }] : []),
      { id: CASE_ACTIONS.drop, label: CASE_DROP_LABEL, style: 'destructive' },
    ],
    inputs: [], deadline: null,
    // 節の題が label になる種類にする（kind 'body' はアプリが全部「詳細」と描く）
    sections: CASE_SECTIONS.filter(([name]) => f(name)).map(([name, label]) => ({ kind: 'field', label, text: f(name) })),
    links: [], createdAt: null,
    requestedBy: issue.assigneeAgentId ? { agentId: issue.assigneeAgentId } : null,
    origin: { issueId: issue.id },
    actions: [
      // 選ぶとどうなるかの一行（担当が書いた「押すと起きる事」）をボタンの下に出す
      ...picks.map(p => ({ id: p.id, label: p.label, ...(p.effect ? { description: clipDesc(p.effect) } : {}) })),
      ...(go ? [{ id: CASE_ACTIONS.go, label: '推奨で進める' }] : []),
      // 取り下げは元に戻すボタンが無いので、理由の欄つきのシートを挟む（1 回のタップで送らない）。
      // 理由は書かなくてよい（時間切れなどで理由を書かずに取り下げたい時がある）。needsNote は付けない（付けると通知 API が空の理由を 400 で断る）
      { id: CASE_ACTIONS.drop, label: CASE_DROP_LABEL, noteOptional: true },
    ],
  };
}

// 会社ごとの判断の key が無い人へのお知らせ（押す操作なし・その人の受信箱にだけ置く・push しない）。
// state: none（まだ承認していない）| expiring（自動の更新に失敗し、期限が近い）| lost（切れた・失効した）
export function keyNoticeCard({ id, state, daysLeft, companyName, href, day = null }) {
  const co = companyName ? `${str(companyName, 120)} の` : 'この会社の';
  const title = state === 'expiring' ? `お知らせ：あと ${daysLeft} 日で会社ごとの判断を受けられなくなります`
    : state === 'lost' ? 'お知らせ：判断を受けるには承認し直してください'
      : 'お知らせ：会社ごとの判断を受けるには承認が要ります';
  const summary = state === 'expiring' ? `${co}会社ごとの判断を受けるための承認の自動の更新に失敗しました。Paperclip で承認し直してください。`
    : state === 'lost' ? `${co}会社ごとの判断を受けるための承認が切れました。今は承認・判断カードだけが届いています。`
      : `${co}会社ごとの判断を受けるには、Paperclip で 1 回承認が要ります。今は承認・判断カードだけが届いています。`;
  const steps = { kind: 'steps', label: 'すること', text: 'Paperclip の「AI Office」の画面を開く\n「判断を受けるために承認する」を押し、出てきた画面で承認する', ...(typeof href === 'string' && /^https:\/\//.test(href) ? { url: { label: 'Paperclip で開く', href } } : {}) };
  return {
    v: 1, id, kind: 'notice', risk: 'internal', title, summary, recommendation: '',
    options: [], deadline: null, sections: [steps], links: [], createdAt: null, requestedBy: null, actions: [],
    // 日本時間の日。閉じても（見たにしても）翌日は版が変わって受信箱に戻る（承認するまで毎日 1 回出す）
    day: typeof day === 'string' ? day : null,
  };
}

// ---- 送る card の飾り（docs/design/2026-11-22-app-card-ux.md 2.0〜2.6） ----
// 元の card（本体の中身だけ）に、受け取る人ごとの飾りを足す。押した操作が古いかの照合は元の card の hash で行う（relay.mjs）。
// 共通の操作の id は 'aio:' で始め、本体の選択肢（担当が自由に付ける id）と分ける。
export const AIO = { none: 'aio:none', resolve: 'aio:resolve', refresh: 'aio:refresh' };
export const isCommonAction = id => typeof id === 'string' && id.startsWith('aio:');
const RISK_WORD = { 'external-send': '外への送信', money: 'お金', irreversible: '取り消せない' };
const SUMMARY_MAX = 160;
const oneLine = t => str(t, 20000).replace(/\s+/g, ' ').trim();
const clip = (t, n) => (t.length <= n ? t : `${t.slice(0, n - 1)}…`);

// 要約の中身の行: 本体の要約、無ければ本文の最初の節の先頭。外への送信・お金・取り消せない件は本文を入れない（ロック画面に出るため）
export function summaryLineOf(base) {
  const own = oneLine(base.summary);
  if (own) return { text: clip(own, 2000), derived: false };
  if (base.risk && base.risk !== 'internal') return { text: `（${RISK_WORD[base.risk] || '確かめの要る'}に関わる判断です。開いて確かめてください）`, derived: true };
  // 本文の節（kind 'body'）だけを使う。承認の項目（field）や送る本文（outgoing）は使わない。金額の形があれば伏せる（ロック画面に出るため）
  const first = (base.sections || []).filter(x => x?.kind === 'body').map(x => oneLine(x?.text)).find(Boolean) || '';
  if (first && AMOUNT_RE.test(first)) return { text: '（お金に関わる判断です。開いて確かめてください）', derived: true };
  return { text: clip(first, SUMMARY_MAX), derived: !!first };
}

// 日本時間の「HH:MM」（同じ入力なら同じ出力）
const jstHm = ms => { const d = new Date(ms + schedule.jstOffsetMs); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
// 担当が止まっているお知らせ（範囲 docs/review/2026-11-25-app-agent-stopped-notice-scope.md 保証 5）。
// 担当の error の文は載せず、決まった理由の語だけ。題は push の本文にもなる（名前・理由は載せない）
export const STOPPED_SHOWN_MAX = 10;
export function stoppedCard({ rows, since, companyName, day = null }) {
  const list = Array.isArray(rows) ? rows : [];
  const shown = list.slice(0, STOPPED_SHOWN_MAX).map(r => `${str(r.name, 80)}（${r.reason}）`);
  const more = list.length - shown.length;
  const co = companyName ? `${str(companyName, 120)} の` : 'この会社の';
  const steps = { kind: 'steps', label: 'すること', text: 'オフィスの担当の画面で理由を見てください。利用枠の時は、枠が戻ると自動で動きます' };
  const who = { kind: 'body', label: '止まっている担当', text: [...shown, ...(more > 0 ? [`ほか ${more} 人`] : [])].join('\n') };
  return {
    v: 1, id: 'stopped:agents', kind: 'notice', risk: 'internal', title: `担当 ${list.length} 人が止まっています`,
    summary: `${co}担当が止まっています${since ? `（${jstClock(since)} から）` : ''}。止まっている間は仕事が進みません。`, recommendation: '',
    options: [], deadline: null, sections: [who, steps], links: [], createdAt: null, requestedBy: null, actions: [],
    // 日本時間の日。閉じても翌日は版が変わって受信箱に戻る（片付くまで毎日 1 回出す・裁定 L9a308154）
    day: typeof day === 'string' ? day : null,
  };
}
const jstClock = ms => { const d = new Date(Number(ms) + schedule.jstOffsetMs).toISOString(); return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))} ${d.slice(11, 16)}`; };

export const jstDay = ms => new Date(ms + schedule.jstOffsetMs).toISOString().slice(0, 10);
// 閉じる口の日付: 時刻（ms か ISO の文字）があればその日本時間の日、無ければ固定の '1970-01-01'（今日にしない＝閉じた物が翌日に戻らない）
// 押す口の無いお知らせに日付が無ければ付ける（送る直前の守り・新しい種類のお知らせが増えても閉じられない物を出さない）
export function ensureClosable(card) {
  if (!card || typeof card !== 'object') return card;
  const acts = Array.isArray(card.actions) ? card.actions : [];
  if (acts.length || typeof card.day === 'string') return card;
  return { ...card, day: closeDayOf(card.createdAt) };
}
export function closeDayOf(at) {
  const ms = typeof at === 'number' ? at : Date.parse(String(at || ''));
  return Number.isFinite(ms) && ms > 0 ? jstDay(ms) : '1970-01-01';
}

export function commonActionsOf(base) {
  const issue = !!base.origin?.issueId;
  if (base.kind === 'decision') return [
    { id: AIO.none, label: 'どれでもない（理由を書いて返す）', needsNote: true },
    { id: AIO.resolve, label: '解決にする' },
    ...(issue ? [{ id: AIO.refresh, label: '判断を最新にする' }] : []),
  ];
  // 確認の件には「最新にする」を付けない（担当が古い確認を取り消す口が無く、古い確認と新しい確認が並んで残るため）
  // 質問は、自由に書く選択肢がある時だけ「どれでもない」（理由をその答えの文にする）。無い時は選択肢から選ぶ
  // 外の質問（outside-questions.mjs）: 1 問は、出どころが許した時だけ「その他（文字で答える）」を足す。2〜4 問は全部の問いを 1 回で送るので足さない
  // 項目ごとの可否をまとめた card は「全部認める」だけ（別の答えは Paperclip で項目ごとに・「どれでもない」を全部の項目に返さない）
  if (Array.isArray(base.actions) && base.actions.some(a => a?.id === VERDICTS_ACTION)) return [];
  if (base.answerMode === 'single') return base.allowOther ? [{ id: AIO.none, label: 'その他（文字で答える）', needsNote: true }] : [];
  if (Array.isArray(base.questions)) return [];
  if (base.kind === 'interaction' && base.question) return base.question.free ? [{ id: AIO.none, label: 'どれでもない（理由を書いて返す）', needsNote: true }] : [];
  if (base.kind === 'interaction') return [
    { id: AIO.none, label: 'どれでもない（理由を書いて返す）', needsNote: true },
  ];
  return [];
}

// thread: その人の話 { id, agentId }・conclusion: その人の話の「結論:」の行・refreshingAt: 「最新にする」を押した時刻（ms）
// unsure: 答えを渡したが、出どころから「送れたか分からない」と返った時の文（外の質問・relay.mjs が出す）
// origin: 受信箱の出どころ（'secretary' | 'report'。外の質問は付けない＝アプリが card の id の ':oq.' で推し量る）。無ければ base から決める
// brief: 判断の前提（brief.mjs の briefOf）。talkAgentId: 「担当と話す」の相手（期限の見張りのカードは元の課題の担当）
// 本体の課題の id（base.origin.issueId）は originIssueId に移す（origin の欄はアプリとの約束で出どころの語にした）
export const originOf = base => (String(base?.id || '').startsWith('oq:') ? null : base?.kind === 'notice' && !base?.answerOnWeb ? 'report' : 'secretary');
export function decorate(base, { companyName = null, agentName = null, thread = null, conclusion = null, refreshingAt = null, unsure = null, origin, brief = null, talkAgentId = null } = {}) {
  // fromLabel: 会社の担当でない出どころ（外の質問など）。会社の名前の代わりに出す（push の本文が短くて済む）
  const from = base.fromLabel ? oneLine(base.fromLabel) : [oneLine(companyName), base.kind === 'notice' ? '' : oneLine(agentName)].filter(Boolean).join(' · ');
  if (base.kind==='interaction' || base.kind==='decision') {
    const clean = t => typeof t==='string' ? readable(t) : t;
    base={...base,title:clean(base.title),summary:base.risk==='external-send'?base.summary:clean(base.summary),
      sections:base.sections?.map(s=>!['body','field'].includes(s.kind)||/^(本文|宛先|送信本文|件名|文案)$/.test(s.label)?s:{
        ...s,text:clean(s.text),...(s.fields?{fields:s.fields.map(f=>/^(宛先|件名|本文)$/.test(f.label)?f:{...f,value:clean(f.value)})}:{})}),
      ...(base.questions?{questions:base.questions.map(q=>({...q,text:clean(q.text),...(q.help?{help:clean(q.help)}:{})}))}:{})};
  }
  const line = summaryLineOf(base);
  const summary = [from, line.text].filter(Boolean).join('\n');
  const status = base.kind === 'notice' ? null
    : unsure ? { state: 'unsure', text: clip(oneLine(unsure), 200) }
    : Number.isFinite(refreshingAt) ? { state: 'refreshing', text: `最新にしています（${jstHm(refreshingAt)} に頼みました）` }
      : conclusion ? { state: 'talked', text: `話の結論: ${clip(oneLine(conclusion), 200)}` }
        : { state: 'open', text: '未解決' };
  const { origin: baseOrigin, ...rest } = base;
  const src = origin === undefined ? originOf(base) : origin;
  const issueId = baseOrigin && typeof baseOrigin === 'object' && baseOrigin.issueId ? String(baseOrigin.issueId) : null;
  const talk = typeof talkAgentId === 'string' && talkAgentId ? talkAgentId : null;
  return {
    ...rest,
    ...(src ? { origin: src } : {}),
    ...(issueId ? { originIssueId: issueId } : {}),
    ...(brief && typeof brief === 'object' ? { brief, sections: sectionsBeside(base.sections, brief, base.actions) } : {}),
    ...(talk ? { requestedBy: { agentId: talk } } : {}),
    from: from || null,
    summary,
    summaryDerived: line.derived,
    status,
    thread: thread && thread.id ? { id: String(thread.id), agentId: thread.agentId ? String(thread.agentId) : null } : null,
    actions: [...(base.actions || []), ...commonActionsOf(base)],
  };
}

// 話の課題のコメントから、担当の最後の「結論:」の行を取る。人の最後の発言より前の結論は出さない（人が続きを書いたら、結論はまだ）。無ければ null
export const CONCLUSION_RE = /^\s*結論\s*[:：]\s*(.+)/;
// 本体の plugin の listComments は新しい順で返すので、作った時刻（同じなら id）で古い順に並べ直してから見る
export function conclusionOf(comments) {
  const t = c => { const x = Date.parse(c?.createdAt); return Number.isFinite(x) ? x : 0; };
  const list = (Array.isArray(comments) ? comments : []).map((c, i) => ({ c, i })).sort((a, b) => t(a.c) - t(b.c) || String(a.c?.id ?? '').localeCompare(String(b.c?.id ?? '')) || a.i - b.i).map(x => x.c);
  for (let i = list.length - 1; i >= 0; i--) {
    const c = list[i];
    if (c?.authorType === 'user') return null;
    if (c?.authorType !== 'agent' || typeof c.body !== 'string') continue;
    const m = c.body.split('\n').map(l => l.match(CONCLUSION_RE)).find(Boolean);
    if (m) return clip(oneLine(m[1]), 200);
  }
  return null;
}

// ---- 通知の報告（範囲 docs/review/2026-11-28-alert-report-inbox-scope.md の 6・8） ----
// 担当が通知を片付けた後に書いた報告（来た物・した事・結果・今の状態）を、まとまりの鍵ごとに 1 つのお知らせにする（押す操作なし）。
// 元の課題へはアプリの中の行き先（origin.issueId・ボードのタブの課題の画面）だけを付け、https の href は作らない。
// report: { issueId, commentId, state, createdAt, came, did, result, key, agentId }。読んだ時刻は入れない（版が揺れると送り直しになる）
export function reportCard(report) {
  const r = report && typeof report === 'object' ? report : {};
  const one = t => str(t, 300).replace(/\s+/g, ' ').trim();
  return {
    v: 1, id: `report:${str(r.commentId, 120)}`, kind: 'notice', risk: 'internal',
    title: `報告：${one(r.state)}　${clip(one(r.came), 80)}`,
    summary: clip(`結果: ${one(r.result)}`, 2000), recommendation: '',
    options: [], deadline: null,
    sections: [['来た物', r.came], ['した事', r.did], ['結果', r.result], ['今の状態', r.state], ['まとまりの鍵', r.key]]
      .map(([label, text]) => ({ kind: 'field', label, text: one(text) })).filter(s => s.text),
    links: [], createdAt: str(r.createdAt, 40) || null,
    requestedBy: r.agentId ? { agentId: str(r.agentId, 120) } : null,
    origin: r.issueId ? { issueId: str(r.issueId, 120) } : null,
    actions: [],
    // 押す口の無いお知らせは必ず閉じられる（アプリは day のある物にだけ「閉じる」を出す・持ち主 2026-12-15「消せないチケットを出すのはやめて」）。
    // 日付は報告が書かれた日（今日にすると、閉じても翌日に版が変わって戻る）
    day: closeDayOf(r.createdAt),
  };
}
// 朝のまとめ: 前のまとめから後に「直った」の報告を見たまとまりの数（日本時間の日ごとに 1 つ）
export function reportDigestCard({ day, count }) {
  const n = Number(count) || 0;
  return {
    v: 1, id: `report-digest:${str(day, 10)}`, kind: 'notice', risk: 'internal',
    title: `朝のまとめ：直った報告 ${n} 件`,
    summary: `前のまとめから後に、担当が「直った」と報告した通知が ${n} 件あります。個々の報告は受信箱にあります（7 日で消えます）。`, recommendation: '',
    options: [], deadline: null, sections: [], links: [], createdAt: null, requestedBy: null, actions: [],
    day: typeof day === 'string' ? day : null,
  };
}
// 「直してほしい」カード（0.16.0・範囲 docs/review/2026-12-07-stuck-not-pile-scope.md）: 出す前の確かめで落ちたカードを担当に差し戻そうとしたが、
// 課題に担当の AI が居ない（付け直せる担当も見つからない）か、起こしが断られて、担当に届かなかった元を 1 枚にする（押す操作なし・閉じられる）。
// 黙って 1 日 1 回の一覧に沈めない。課題に担当を付ける・課題を閉じると、次の差し戻しが届いた回か、カードが片付いた回に消える
const FIX_WHY = {
  'no-agent': '課題に担当の AI が居らず、付け直せる担当（カードを書いた担当・課題を作った担当・コメントした担当・秘書）も見つかりませんでした',
  'wake-failed': '担当の AI を起こせませんでした（本体が断りました: 担当が居ない・止まっている・先に片付ける課題がある・予算の止まり など）',
};
export function fixCard({ rootId = '', identifier = null, issueTitle = '', why = '', detail = '', since = null, rows = [], href = null }) {
  const list = Array.isArray(rows) ? rows : [];
  const ident = identifier ? oneLine(identifier) : '';
  const what = ident ? `${ident}${issueTitle ? ` ${clip(oneLine(issueTitle), 60)}` : ''}` : clip(oneLine(issueTitle), 60) || '元の課題';
  const sections = [
    { kind: 'field', label: '届かなかった理由', text: [FIX_WHY[why] || '担当に届きませんでした', detail ? `本体の返事: ${clip(oneLine(detail), 200)}` : ''].filter(Boolean).join('\n') },
    ...list.slice(0, 10).map(r => ({ kind: 'field', label: clip(oneLine(r.title) || '（題なし）', 80), text: `足りない所: ${clip(oneLine(r.lack) || '-', 300)}` })),
    { kind: 'steps', label: 'すること', text: [
      why === 'wake-failed'
        ? `課題（${what}）の担当の AI が止まっていないか・予算で止まっていないか・先に片付ける課題が残っていないかを確かめて直してください。課題の担当か状態が変わると、30 分以内に差し戻しを送り直します。`
        : `課題（${what}）に担当の AI を付けてください。付けると、30 分以内に差し戻しを送り直し、担当が書き直します。`,
      'もう要らない問いなら、課題を閉じてください。このカードも消えます。',
    ].join('\n'), ...(href ? { url: { label: '課題を開く', href: String(href).slice(0, 1000) } } : {}) },
  ];
  return {
    v: 1, id: `fix:${str(rootId, 120)}`, kind: 'notice', risk: 'internal',
    title: clip(`直してほしい: ${what} の問いが担当に戻せません`, 120),
    summary: `出す前の確かめで、答えられる形になっていない問いが ${list.length} 件ありました。担当に書き直させようとしましたが、${why === 'no-agent' ? '課題に担当の AI が居ません' : '担当を起こせませんでした'}。担当を付けるか、要らなければ課題を閉じてください。`,
    recommendation: '', options: [], deadline: null, sections, links: [], createdAt: since ? new Date(Number(since)).toISOString() : null, requestedBy: null, actions: [],
    // 閉じられる（日付は止まった日・中身が変わった時だけまた出る）
    day: closeDayOf(since),
  };
}
// 止まっている問いの一覧（持ち主の裁定 2026-12-04「出さず 1 日 1 回の一覧に」・範囲 docs/review/2026-12-04-stuck-digest-scope.md）:
// 直らない（差し戻し 3 回・24 時間・戻す先が無い）で受信箱に出していないカードを、日本時間の日ごとに 1 枚のお知らせにする（押す操作なし・答えを求めない）。
// rows: [{ title, identifier, lack, returns, hours }]（judge-stage.mjs の stuck・作った時の時点で固める。同じ日のうちは版を変えない）
export const STUCK_DIGEST_ROWS_MAX = 30;
export function stuckDigestCard({ day, at = null, rows = [] }) {
  const list = Array.isArray(rows) ? rows : [];
  const n = list.length;
  const shown = list.slice(0, STUCK_DIGEST_ROWS_MAX);
  const sections = shown.map(r => ({
    kind: 'field', label: clip(oneLine(r.title) || '（題なし）', 80),
    text: [r.identifier ? `元の課題: ${oneLine(r.identifier)}` : '元の課題: なし', `足りない所: ${clip(oneLine(r.lack) || '-', 300)}`, `差し戻し: ${Number(r.returns) || 0} 回`, `止めてから: ${Number(r.hours) || 0} 時間`].join('\n'),
  }));
  if (n > shown.length) sections.push({ kind: 'field', label: 'ほか', text: `ほかに ${n - shown.length} 件あります（状態の口 what=judge の cards で見られます）。` });
  return {
    v: 1, id: `stuck-digest:${str(day, 10)}`, kind: 'notice', risk: 'internal',
    title: `止まっている問い ${n} 件`,
    summary: `担当が書き直しても答えられる形にならなかった問い（差し戻し 3 回・24 時間・戻す先が無い）が ${n} 件あり、受信箱には出していません${at ? `（${jstClock(at)} 時点）` : ''}。担当が直して確かめを通れば、普通に受信箱に出ます。この一覧に答える必要はありません。`,
    recommendation: '', options: [], deadline: null, sections, links: [], createdAt: null, requestedBy: null, actions: [],
    day: typeof day === 'string' ? day : null,
  };
}
