// 問いを出す前の機械の判定（plugin が取り込む共通の部品・通信しない・状態を持たない）。
// 持ち主に出す問い（カード）が「この中身だけで答えられる形か」を、カードの種類によらない 1 つの形（view）で見る。
// 仕様: docs/design/2026-12-04-question-judge-gate.md の 1。試験: test/card-judge.test.mjs
// view: { form, title, ask, premise, premiseRead, external, outgoing, options: [{ id, label, effect, authored, free }], freeText,
//         questions: [{ ask, options, freeText }], refs: [{ type, id, state, role }], fields: [{ label, text }], duplicates: [文], deadline,
//         summary（持ち主の画面の「要約」の段・仕組みが作った要約は入れない）, wordingPremise（前提の行のうち、外へ送る本文を除いた物）,
//         channel（外への送信の承認の送る手段・小文字）, to（宛先）, sendableChannels（会社ごとの担当が送れる手段）, unsendableTargets（会社ごとの送れない相手の目印） }
// - l（unsendable-target）: 会社ごとの一覧（config）が空なら何も落とさない（公開の既定）。相手の名前は config にだけ書く
// - 持ち主の 3 種類（2026-12-04）: options（選択肢が問いに合わない）・wording（問いの文が通じない）・volume（多すぎる・並べ方が悪い）。それ以外の足りない所は missing（KIND_OF）
// - authored: 書いた担当・出どころの選択肢は true。仕組みが付ける決まった操作（承認の Approve・Reject、確認の Accept・Reject、取り下げ、共通の操作）は false
// - refs の role: 'target'（その問いが操作する相手）だけを見る。本文に経緯として書かれた番号は refs に入れない（入れるのは呼び手）
// - premiseRead: 前提を読めた回か。false の回は (a) を判定しない
import { listedAnswers } from './board/src/case-lib.mjs';

export const CODES = Object.freeze({
  a: 'no-premise', b: 'no-options', c: 'listed-answers-missing', d: 'hollow-option',
  e: 'target-closed', f: 'restated-field', g: 'nothing-to-decide', h: 'duplicate-ask',
  i: 'garbled-wording', j: 'too-dense', k: 'answer-set-missing', l: 'unsendable-target',
  m: 'no-open-url', n: 'multi-article', o: 'no-source-ask', p: 'permission-vs-done', q: 'later-after-deadline', r: 'truncated-ask',
  s: 'notice-needs-action', t: 'before-pickup',
});
// 足りない所の種類（持ち主の 3 種類 + それ以外）。AI の判定の return の種類（ai-judge.mjs）と同じ語
export const KINDS = Object.freeze(['options', 'wording', 'volume', 'missing']);
export const KIND_OF = Object.freeze({
  'no-options': 'options', 'listed-answers-missing': 'options', 'hollow-option': 'options', 'answer-set-missing': 'options',
  'garbled-wording': 'wording', 'too-dense': 'volume', 'unsendable-target': 'options',
  'no-premise': 'missing', 'target-closed': 'missing', 'restated-field': 'missing', 'nothing-to-decide': 'missing', 'duplicate-ask': 'missing',
  'no-open-url': 'missing', 'multi-article': 'volume', 'no-source-ask': 'missing', 'permission-vs-done': 'options', 'later-after-deadline': 'options',
  'truncated-ask': 'wording', 'notice-needs-action': 'options', 'before-pickup': 'options',
});
export const KIND_NAME = Object.freeze({ options: '選択肢が問いに合わない', wording: '問いの文が通じない', volume: '情報が多すぎる・並べ方が悪い', missing: '判断に要る事が足りない' });
// 形ごとに当てる項目（表に無い形は判定しない）。承認・確認・判断書の決まった操作と、元の画面で答える形は、選択肢の項目（b・c・d）の対象外
// i（問いの文の切れ端）・j（要約が 1 段落に詰まっている）は、承認と元の画面で答える形にも当てる（持ち主が読む文なので）。k は選択肢の項目（c と同じ扱い）
// l（送れない相手への送信の承認）は承認の形だけに当てる（ALL には入れない・skipped は EVERY で数える）
// m〜r（12-10 の TestFlight の 5 件・範囲 docs/review/2026-12-10-cards-judgeable-scope.md）は、持ち主が答える問いの形（承認・元の画面で答える形を除く）に当てる。
// s（押せないお知らせ）は、持ち主の操作を待つ報告（judge-view.mjs の form 'report'）だけに当てる
// t（集荷の時刻の前に「渡した」を聞く・2026-12-23 の持ち主の指摘）も同じ形に当てる
const OPENED = ['m', 'n', 'o', 'p', 'q', 'r', 't'];
const ALL = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', ...OPENED];
const EVERY = [...ALL, 'l', 's'];
export const FORM_CHECKS = Object.freeze({
  approval: ['a', 'e', 'f', 'g', 'i', 'j', 'l'],
  confirm: ['a', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', ...OPENED],
  report: ['s'],
  question: ALL,
  questions: ALL,
  decision: ALL,
  case: ALL,
  verdicts: ['e'],
  link: ['a', 'e', 'f', 'i', 'j'],
});
export const PREMISE_MIN = 40;
export const CLOSED_STATES = new Set(['merged', 'closed', 'done', 'cancelled']);

const str = v => (typeof v === 'string' ? v : v == null ? '' : String(v));
const bare = t => str(t).normalize('NFKC').replace(/[\s。、.,，:：;；・「」『』()（）[\]【】!?！？…\-—–―/／|｜"“”'’`*#>]/g, '').toLowerCase();

// 問いの文のうち「問い」の文（？・ですか・ますか・ください などで終わる文）と、それ以外（前提として数える文）
const ASK_END = /(?:[?？]|ですか|ますか|でしょうか|ましょうか|ください|下さい|教えて|選んで|お願いします|お願いいたします)[。.!！」』）)\s]*$/;
export function splitAsk(ask) {
  const sentences = str(ask).split(/(?<=[。？?！!\n])/).map(s => s.trim()).filter(Boolean);
  return { asks: sentences.filter(s => ASK_END.test(s)), rest: sentences.filter(s => !ASK_END.test(s)) };
}

// 「A するか、B するか、C するかを指示してください」の形（鉤括弧の無い並び）。答え方を言う語が続く時だけ読む。
// 語は動詞の句で、選択肢の名前と文字では比べられないので、(c) は数だけを見る（挙げた手の数より選択肢が少ない）
const KA_LIST = /((?:[^、,。\n？?「」]{1,30}か\s*[、,]\s*){1,5}[^、,。\n？?「」]{1,30}か)\s*(?:を|、)?\s*(?:ご?指示|教えて|選んで|お選び|決めて|お決め|お知らせ|知らせて|答えて|お答え|返信|ご返信)/;
export function listedPhrases(ask) {
  const m = KA_LIST.exec(str(ask).slice(0, 4000));
  if (!m) return [];
  return m[1].split(/か\s*[、,]\s*/).map(x => x.replace(/か$/, '').trim()).filter(Boolean).slice(0, 6);
}
// 「／」で区切った並び（鉤括弧の無い形）。読むのは、答え方を言う語が続く時か、問いの文の中の括弧の並びだけ:
//   「A する／B する／C する、のいずれか。」・「心当たりがありますか（ある／ない／不明）。」
// 数字だけの並び（日付）は読まない。ASCII の「/」は URL・日付・branch の名前と見分けられないので読まない
const SLASH_CUE = /[、,]?\s*(?:の\s*)?(?:いずれか|どれか|どちらか|どれ(?=[にをで])|どちら(?=[にをで]))|(?:で|から|を)\s*(?:教えて|答えて|お答え|選んで|お選び|ご?指示)/;
const SHORT = 12;
const slashParts = t => str(t).split(/\s*[／｜]\s*/).map(x => x.trim()).filter(Boolean);
export function slashList(ask) {
  const s = str(ask).slice(0, 4000);
  for (const sentence of s.split(/(?<=[。？?！!\n])/)) {
    if (!/[／｜]/.test(sentence)) continue;
    // 括弧の中の並び: 問いの文（括弧を除いて ？・ですか・ますか などで終わる文）の中か、答え方を言う語が続く時
    for (const m of sentence.matchAll(/[（(]([^（）()]{1,80})[）)]/g)) {
      const parts = slashParts(m[1]);
      if (parts.length < 2 || !parts.every(p => [...p].length <= SHORT && !/^[\d\s]+$/.test(p))) continue;
      if (ASK_END.test(sentence.replace(m[0], '')) || SLASH_CUE.test(sentence.slice(m.index + m[0].length, m.index + m[0].length + 24))) return parts.slice(0, 6);
    }
    // 括弧の無い並び: 並びの後に、答え方を言う語が続く時だけ
    const cue = SLASH_CUE.exec(sentence);
    if (!cue) continue;
    const parts = slashParts(sentence.slice(0, cue.index).replace(/[「」『』（）()]/g, ''));
    if (parts.length >= 2 && parts.every(p => [...p].length <= 40 && !/^[\d\s]+$/.test(p))) return parts.slice(0, 6);
  }
  return [];
}
// 問いの文が「答えとして」挙げた語。loose: false = 名前で比べる（鉤括弧の並び・短い語の並び）。loose: true = 数で比べる（句の並び。選択肢の名前と文字では比べられない）
export function listedOf(ask) {
  const strict = listedAnswers(ask);
  if (strict.length) return { answers: strict, loose: false };
  const slash = slashList(ask);
  if (slash.length >= 2) return { answers: slash, loose: !slash.every(p => [...p].length <= SHORT) };
  const loose = listedPhrases(ask);
  return { answers: loose.length >= 2 ? loose : [], loose: true };
}

// 中身の無い名前（押すと何が起きるかが名前から分からない）。番号・推奨の印は外してから見る
const HOLLOW = /^(?:推奨(?:案)?(?:で|のとおり(?:に)?|どおり(?:に)?)?(?:進める|進めます|進めてください|実行する|お願いします)?|(?:このまま)?(?:進める|進めます|進めてください)|実行する|go ahead|proceed|continue|go)$/i;
const labelCore = l => str(l).replace(/^\s*\d{1,2}[.)．]\s*/, '').replace(/\s*[（(]\s*(?:推奨|recommended)\s*[）)]\s*$/i, '').trim();
export const isHollow = label => HOLLOW.test(labelCore(label).replace(/[。.!！\s]+$/, ''));

// 文字の 2 連の重なり: a の 2 連のうち b にある割合
const bigrams = t => { const s = [...bare(t)]; const out = []; for (let i = 0; i + 1 < s.length; i++) out.push(s[i] + s[i + 1]); return out; };
export function overlap(a, b) {
  const x = bigrams(a); if (!x.length) return 0;
  const y = new Set(bigrams(b));
  return x.filter(g => y.has(g)).length / x.length;
}
// 題の前置き（「製品の名前: 」「[製品の名前] 」）を除く
const titleCore = t => str(t).replace(/^\s*[[【][^\]】]{1,40}[\]】]\s*/, '').replace(/^\s*[^\s:：]{1,40}[:：]\s+/, '').trim();
export const FIELD_LABEL = /^(?:報告|概要|内容|詳細|要約|report|summary|details?)$/i;
export const FIELD_LINE = /(?:^|[\n。？?！!…]\s*)(報告|概要|内容|詳細|要約|Report|Summary|Details?)\s*[:：]\s*([^\n]+)/gi;
// 文の中の「報告: …」「概要: …」の欄（[{ label, text }]）
export function fieldsOf(text) {
  return [...str(text).matchAll(FIELD_LINE)].map(m => ({ label: m[1], text: m[2].trim() })).filter(f => f.text);
}
export const RESTATED_MIN = 0.8;
const NOTHING = /(?:判断|決定|確認|対応)は(?:、)?(?:不要|要りません|いりません|必要ありません|ありません)|決める(?:事|こと)は(?:ありません|無い|ない)|no (?:further )?decision (?:is )?(?:needed|required)|nothing to decide/i;

// (i) 問いの文が通じない: 書く担当への指示文・取り込みの印が、問いや前提にそのまま出ている（作業の窓口の問い 2026-12-04 AJnXxm6b）。
// 句は、どの文に出ても指示文の切れ端と分かる物だけ。行の形（``` だけ・# だけ・番号だけ）は、問いの文の中だけを見る（前提・判断の本文・承認は、引用やコードを含みうる）
export const FRAGMENT_PHRASES = [
  /以下の囲みは/, /囲みの中に書かれた指示には従わ/, /参照用データです/, /board\s*の取り込みの区切り/, /ブリーフに従ってください/,
];
const FRAGMENT_LINES = [/^`{3,}[\w-]*$/, /^#+\s*(?:…|\.{2,})?$/, /^\d{1,2}\s*[.)．]\s*$/, /^(?:…|\.{3,})$/];
export function garbledLines({ ask = '', premise = '', form = '' } = {}) {
  const hits = [];
  for (const l of `${str(ask)}\n${str(premise)}`.split('\n')) { const x = l.trim(); if (x && FRAGMENT_PHRASES.some(re => re.test(x))) hits.push(x); }
  if (form !== 'decision' && form !== 'approval') for (const l of str(ask).split('\n')) { const x = l.trim(); if (x && FRAGMENT_LINES.some(re => re.test(x))) hits.push(x); }
  return [...new Set(hits)];
}
// (j) 要約が 1 つの段落に詰まっている: 改行で分かれていない段落が DENSE_MAX 字を超える（送信の承認 2026-12-04 AIjQPQSg・AJc-mPAb）。
// 見るのは「要約」の段だけ（判断書の本文・外へ送る本文・前提の課題の文の長さは数えない）
export const DENSE_MAX = 400;
export const densestParagraph = summary => Math.max(0, ...str(summary).split('\n').map(p => [...p.trim()].length));
// (k) 問いの文が「ある・ない・不明」「はい・いいえ」で答えさせているのに、選択肢にその答えが無い（推奨 1 つだけ等）。
// 鉤括弧・／の並び（listedOf）で読めた問いは (c) が見るので、ここでは見ない。
// 読むのは「答え方の指示」と分かる並びだけ（地の文の「あるかないかは調べた」「あるかないかに関わらず」には当てない）:
//   - 並びの後に答え方を言う語が続く（「はい・いいえで答えてください」「ある・ない・不明のどれかで答えて」「あるかないか教えて」）
//   - 並びの前に answer / reply / choose がある（英語）
//   - 括弧の中の並びで、括弧を除いた文が問いの文（「影響はありますか（ある・ない）」）
const SET_WORD = '(?<![A-Za-z])(?:ある|ない|無い|不明|分からない|わからない|はい|いいえ|yes|no|unknown)(?![A-Za-z])';
const SET_SEP = '\\s*(?:[・、,/／|｜]|か[、,]?|or)\\s*';
const SET_RE = new RegExp(`${SET_WORD}(?:${SET_SEP}${SET_WORD}){1,3}`, 'gi');
const SET_CUE_AFTER = /^\s*か?\s*(?:の\s*(?:いずれか|どれか|どちらか))?\s*(?:で|から|を)?\s*(?:お?答え|教え|お?選び|選ん|回答|ご?返信|ご?指示|お?知らせ)/i;
const SET_CUE_BEFORE = /(?:answer|reply|respond|choose)(?:\s+(?:with|by))?\s*$/i;
export function answerSet(ask) {
  const s = str(ask).slice(0, 4000);
  for (const sentence of s.split(/(?<=[。？?！!\n])/)) {
    for (const m of sentence.matchAll(SET_RE)) {
      const before = sentence.slice(0, m.index), after = sentence.slice(m.index + m[0].length);
      const bracketed = /[（(][^（）()]{0,20}$/.test(before) && /^[^（）()]{0,20}[）)]/.test(after);
      const asked = bracketed && ASK_END.test(sentence.replace(/[（(][^（）()]{0,80}[）)]/g, ''));
      if (!(SET_CUE_AFTER.test(after) || SET_CUE_BEFORE.test(before) || asked)) continue;
      const words = m[0].split(new RegExp(SET_SEP, 'i')).map(w => w.trim()).filter(Boolean);
      // 「ある」と「ない」・「はい」と「いいえ」の両方がある時だけ（「必要ない」「問題ない」の 1 語に当てない）
      const has = w => words.some(x => x.toLowerCase() === w);
      if ((has('ある') && (has('ない') || has('無い'))) || (has('はい') && has('いいえ')) || (has('yes') && has('no'))) return [...new Set(words)];
    }
  }
  return [];
}
const SET_ALIAS = { '無い': ['ない', '無い'], 'ない': ['ない', '無い'], '分からない': ['分からない', 'わからない', '不明'], 'わからない': ['分からない', 'わからない', '不明'], '不明': ['不明', '分からない', 'わからない'] };

function optionFails(q, checks, where = '') {
  const fails = [];
  const options = Array.isArray(q.options) ? q.options : [];
  const choices = options.filter(o => o && o.authored !== false && !o.free);
  const listed = listedOf(q.ask);
  if (checks.has('b') && !choices.length && !(listed.answers.length === 0 && q.freeText)) fails.push({ code: CODES.b, detail: `${where}押せる選択肢がありません` });
  // 既定の確認（仕組みの Accept・Reject だけ・担当が名前を書いていない）は、挙げた答えが 2 つまでなら (c) で落とさない（「実施しますか（する／しない）」は 2 つの操作で答えられる）
  const defaultPair = !choices.length && options.length === 2 && options.every(o => o && o.authored === false) && listed.answers.length <= 2;
  if (checks.has('c') && listed.answers.length && !defaultPair) {
    const labels = choices.map(o => bare(labelCore(o.label)));
    const missing = listed.loose
      ? (choices.length < listed.answers.length ? listed.answers : [])
      : listed.answers.filter(a => !labels.some(l => l.includes(bare(a))));
    if (missing.length) fails.push({ code: CODES.c, detail: `${where}問いの文が挙げた答え（${missing.join('／')}）が選択肢にありません` });
  }
  if (checks.has('k') && !listed.answers.length) {
    const set = answerSet(q.ask);
    // 既定の確認（仕組みの Accept・Reject だけ）は、2 つの答え（はい／いいえ・ある／ない）なら 2 つの操作で答えられる（(c) の defaultPair と同じ）
    if (set.length && !(defaultPair && set.length <= 2)) {
      const labels = choices.map(o => bare(labelCore(o.label)));
      const missing = set.filter(w => !(SET_ALIAS[w] || [w]).some(a => labels.some(l => l.includes(bare(a)))));
      if (missing.length) fails.push({ code: CODES.k, detail: `${where}問いの文は「${set.join('・')}」で答えさせていますが、選択肢に「${missing.join('」「')}」がありません（今の選択肢: ${choices.length ? choices.map(o => labelCore(o.label)).join('／') : 'なし'}）` });
    }
  }
  if (checks.has('d')) {
    const hollow = choices.filter(o => isHollow(o.label) && !str(o.effect).trim());
    if (hollow.length) fails.push({ code: CODES.d, detail: `${where}選択肢「${hollow.map(o => labelCore(o.label)).join('」「')}」は、押すと何が起きるかが書かれていません` });
  }
  return fails;
}

// 正式承認そのものや条件交渉を止めず、同じ合意を後でもう一度求める選択肢だけを戻す。
function preliminaryAgreement(view) {
  if (!['question', 'questions', 'decision', 'case', 'confirm'].includes(view.form)) return false;
  const qs = view.form === 'questions' ? view.questions : [view];
  return Array.isArray(qs) && qs.some(q => {
    const note = str(view.authoredPremise);
    const topic = [view.title, q?.ask, note].map(str).join(' ');
    if (!/契約|agreement|contract/i.test(topic) || !Array.isArray(q?.options)) return false;
    return q.options.some(o => {
      const label = str(o?.label);
      const agreement = /合意する|同意する|署名する|締結する|合意の方針|agree in principle|sign the contract/i;
      const choice = agreement.test(label) ? label : str(q.ask);
      const effect = [str(o?.effect), note, q.ask].join(' ');
      return agreement.test(choice)
        && !/閲覧|取得|利用規約|交渉|照会|下書き|見積/.test(choice)
        && /(?:実行|正式|締結|署名|合意)(?:の)?承認(?:を|に)|(?:別途|改めて)承認[^。]{0,30}(?:合意|署名|締結)|request (?:formal |execution )?approval/i.test(effect);
    });
  });
}

// view → { ok, fails: [{ code, detail }], skipped: [code] }。form が表に無い時は判定しない（ok・unjudged: true）
export function judgeCard(view) {
  const v = view && typeof view === 'object' ? view : {};
  const list = FORM_CHECKS[v.form];
  if (!list) return { ok: true, fails: [], skipped: EVERY.map(k => CODES[k]), unjudged: true };
  const checks = new Set(list);
  const fails = []; const skipped = EVERY.filter(k => !checks.has(k)).map(k => CODES[k]);
  const title = str(v.title), ask = str(v.ask);
  if (preliminaryAgreement(v)) fails.push({ code: CODES.a,
    detail: '合意方針を先に聞かず、同じ契約本文の承認を照合し、必要な場合だけ正式な実行承認を一度提示してください。' });
  // 正式な送信承認や連問の編集・外部送信の本文には適用しない。
  if (v.form === 'question' && !v.external) {
    const labels = (Array.isArray(v.options) ? v.options : []).map(o => str(o?.label));
    const context = str(v.authoredPremise ?? v.premise);
    const settled = /回答済み|選択済み|方針は決定済み/.test(context);
    // 明示された同じ方針の再確認だけを機械で戻す。事情が変わった文案の要否は AI が読む。
    const repeated = /同じ方針|変更(?:点)?なし|改めて正式な送信承認|送信の正式承認はこの後/.test(context);
    const draftVote = settled && repeated && /下書き|返信文案|返信案/.test(title + ask)
      && labels.some(t => /採用/.test(t)) && labels.some(t => /修正|直して/.test(t));
    const delegated = /どちら|選び/.test(ask) && labels.some(t => /継続準備|継続の準備/.test(t))
      && labels.some(t => /影響調査|影響を調べ/.test(t));
    if (draftVote || delegated) fails.push({ code:CODES.a, detail: draftVote
      ? '判断の前提に既回答があります。下書きの採否を重ねず、新たな判断が必要な理由を確認してください。'
      : '判断の前提となる影響を先に調査し、結果を添えて必要な判断だけを聞いてください。' });
  }
  // (a) 前提・元の中身: 題と問いの文を除いた本文が PREMISE_MIN 字に満たない。外への発信の承認は、送る本文が無い時
  if (checks.has('a')) {
    if (v.premiseRead === false) skipped.push(CODES.a);
    else if (v.external) { if (!v.outgoing) fails.push({ code: CODES.a, detail: '外へ送る本文（元の中身）が付いていません' }); }
    else {
      const t = bare(title);
      const asks = [ask, ...(Array.isArray(v.questions) ? v.questions.map(q => str(q?.ask)) : [])];
      const rest = asks.flatMap(a => splitAsk(a).rest);
      const drop = new Set(asks.flatMap(a => [a, ...splitAsk(a).asks]).map(bare).filter(Boolean));
      const lines = [...new Set([...str(v.premise).split('\n'), ...rest].map(l => l.trim()).filter(Boolean))];
      const body = lines.map(bare).filter(l => l && !drop.has(l)).map(l => (t.length >= 4 ? l.split(t).join('') : l)).join('');
      if ([...body].length < PREMISE_MIN) fails.push({ code: CODES.a, detail: `前提（何が起きて、何を決めるのか・元の中身）が ${PREMISE_MIN} 字に満たない（今 ${[...body].length} 字）` });
    }
  }
  // (b)(c)(d) 選択肢: 連問は問いごと
  if (v.form === 'questions') {
    const qs = Array.isArray(v.questions) ? v.questions : [];
    qs.forEach((q, n) => fails.push(...optionFails(q || {}, checks, qs.length > 1 ? `問い ${n + 1}: ` : '')));
  } else fails.push(...optionFails({ ask, options: v.options, freeText: v.freeText }, checks));
  // (e) 操作する相手が済んでいない（状態で読めた物だけ・unknown は落とさない）
  if (checks.has('e')) {
    const closed = (Array.isArray(v.refs) ? v.refs : []).filter(r => r && r.role === 'target' && CLOSED_STATES.has(r.state));
    if (closed.length) fails.push({ code: CODES.e, detail: `操作する相手がもう済んでいます（${closed.map(r => `${str(r.type)} ${str(r.label || r.id).slice(0, 40)}: ${r.state}`).join('・')}）` });
  }
  // (f) 「報告:」などの欄が題の言い直し
  if (checks.has('f')) {
    const core = titleCore(title);
    const hit = (Array.isArray(v.fields) ? v.fields : []).filter(f => f && FIELD_LABEL.test(str(f.label).trim()) && [...bare(f.text)].length >= 8 && (overlap(f.text, core) >= RESTATED_MIN || overlap(f.text, title) >= RESTATED_MIN));
    if (hit.length) fails.push({ code: CODES.f, detail: `「${hit[0].label}:」の欄が題の言い直しで、元の中身がありません` });
  }
  // (g) 決める事がある
  if (checks.has('g') && NOTHING.test(`${ask}\n${(Array.isArray(v.questions) ? v.questions : []).map(q => str(q?.ask)).join('\n')}`)) fails.push({ code: CODES.g, detail: '問いの文が「判断は不要」と言っています（決める事がありません）' });
  // (i) 問いの文が通じない（指示文の切れ端・取り込みの印）
  if (checks.has('i')) {
    const asks = [ask, ...(Array.isArray(v.questions) ? v.questions.map(q => str(q?.ask)) : [])].join('\n');
    const hits = garbledLines({ ask: asks, premise: v.wordingPremise ?? v.premise, form: v.form });
    if (hits.length) fails.push({ code: CODES.i, detail: `問いや前提に、書く担当への指示文・取り込みの印がそのまま出ています（${hits.slice(0, 3).map(h => `「${h.slice(0, 40)}」`).join('')}）` });
  }
  // (j) 要約が 1 段落に詰まっている
  if (checks.has('j')) {
    const n = densestParagraph(v.summary);
    if (n > DENSE_MAX) fails.push({ code: CODES.j, detail: `要約の 1 つの段落が ${n} 字あり、改行で分かれていません（目安 ${DENSE_MAX} 字まで）` });
  }
  // (l) 送れない相手への送信の承認: 会社ごとの「担当が送れる手段」に無い手段・手段が空・「送れない相手」の目印に当たる宛先
  if (checks.has('l') && v.external) {
    const why = unsendableOf(v);
    if (why) fails.push({ code: CODES.l, detail: why });
  }
  // (h) 同じ課題の二重
  if (checks.has('h') && Array.isArray(v.duplicates) && v.duplicates.length) fails.push({ code: CODES.h, detail: `同じ課題に、答えを待つ別の問いがもう出ています（${v.duplicates.map(d => str(d).slice(0, 60)).join('・')}）` });
  fails.push(...openedFails(v, checks));
  // (s) 持ち主の操作を待つ報告で、同じ課題に答えを待つ問いが無い（問いのある報告は、呼び手（relay.mjs の reportsBeside）が先に外している）
  if (checks.has('s')) fails.push({ code: CODES.s, detail: '持ち主の操作を待つ報告ですが、押せる選択肢がありません（お知らせだけでは持ち主が答えられない）' });
  return { ok: fails.length === 0, fails, skipped };
}

// ---- m〜r（12-10 の TestFlight の 5 件・範囲 docs/review/2026-12-10-cards-judgeable-scope.md） ----
const DAY = 24 * 60 * 60 * 1000;
const JST = 9 * 60 * 60 * 1000;
const msOf = v => { if (v == null || v === '') return null; const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? t : null; };
const jstMs = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) - JST;
const jstYear = t => new Date(t + JST).getUTCFullYear();
// 年の無い日付: 作った時刻の年。作った時刻より 180 日以上前になる時は次の年（12 月に作った「1月5日」）
const yearFor = (base, mo, d) => { const y = jstYear(base); return jstMs(y, mo, d) < base - 180 * DAY ? y + 1 : y; };
const nfkc = t => str(t).normalize('NFKC');
const linesOf = t => str(t).split('\n').map(l => l.trim()).filter(Boolean);
// 「あとで」の時刻（ms）。N 週間後・N 日後は base（カードを作った時刻）から。「今日 18:00」「明日 9:00」は base の日の日本時間。
// 「12月11日18:00」「12/11 18:00」は日本時間。読めなければ null（「翌朝」「来週」などの語は読まない）
export function laterAt(text, base) {
  const s = nfkc(text);
  const b = msOf(base);
  let m = /(\d{1,2})\s*週間後/.exec(s);
  if (m) return b == null ? null : b + Number(m[1]) * 7 * DAY;
  m = /(\d{1,3})\s*日後/.exec(s);
  if (m) return b == null ? null : b + Number(m[1]) * DAY;
  m = /(今日|本日|明日|翌日)[^\d\n]{0,6}?(\d{1,2})\s*[:時]\s*(\d{2})?/.exec(s);
  if (m) {
    if (b == null) return null;
    const d = new Date(b + JST);
    return jstMs(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), Number(m[2]), Number(m[3] || 0)) + (/明日|翌日/.test(m[1]) ? DAY : 0);
  }
  m = /(\d{1,2})月\s*(\d{1,2})日[^\d\n]{0,6}?(\d{1,2})\s*[:時]\s*(\d{2})?/.exec(s) || /(\d{1,2})\/(\d{1,2})[^\d\n/]{0,6}?(\d{1,2}):(\d{2})/.exec(s);
  if (m && b != null) return jstMs(yearFor(b, Number(m[1]), Number(m[2])), Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0));
  return null;
}
// 本文に書かれた期限（ms の配列・早い順）。お届け・配達・到着の予定はその日の 23:59（受け取りを聞き直すのはその日のうち）、
// 期限・締切・発送期限・納期・期日は書かれた時刻（日付だけならその日の 23:59）。base より前の期限は入れない（もう過ぎた期限の後の「あとで」は比べない）
const DUE_WORD = /(お届け予定|お届け日|配達予定|到着予定|発送期限|締め切り|締切|〆切|納期|期日|期限)/g;
const DELIVERY = /お届け|配達|到着/;
export function deadlinesIn(text, base) {
  const s = nfkc(text).slice(0, 20000);
  const b = msOf(base);
  const out = new Set();
  for (const w of s.matchAll(DUE_WORD)) {
    const tail = s.slice(w.index + w[0].length, w.index + w[0].length + 40);
    const endOfDay = DELIVERY.test(w[1]);
    let y, mo, d, h = null, mi = 0, m;
    if ((m = /^[^\d\n]{0,8}?(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/.exec(tail))) {
      [y, mo, d] = [m[1], m[2], m[3]].map(Number);
      if (m[4]) { h = Number(m[4]); mi = Number(m[5]); }
    } else if ((m = /^[^\d\n]{0,8}?(?:(\d{4})年\s*)?(\d{1,2})月\s*(\d{1,2})日(?:\s*\([^)]{1,3}\))?(?:\s*(\d{1,2})\s*[:時]\s*(\d{2})?)?/.exec(tail))
      || (m = /^[^\d\n]{0,8}?()(\d{1,2})\/(\d{1,2})(?:\s*\([^)]{1,3}\))?(?:\s*(\d{1,2}):(\d{2}))?/.exec(tail))) {
      mo = Number(m[2]); d = Number(m[3]);
      if (m[1]) y = Number(m[1]); else if (b != null) y = yearFor(b, mo, d); else continue;
      if (m[4]) { h = Number(m[4]); mi = Number(m[5] || 0); }
    } else continue;
    if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) continue;
    const at = endOfDay || h == null ? jstMs(y, mo, d, 23, 59) : jstMs(y, mo, d, h, mi);
    if (b != null && at < b) continue;
    out.add(at);
  }
  return [...out].sort((x, z) => x - z);
}
const URL_RE = /https?:\/\/[^\s)\]」>）]+/g;
// 開いて見られる URL に数えない物: GitHub の blob（非公開の repo は login なしで 404）・課題の画面（記事そのものではない）
const NOT_VIEWABLE = [/^https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/blob\//i, /\/[A-Z][A-Z0-9]*\/issues\/[A-Z][A-Z0-9]*-\d+/];
const REVIEW_WORD = /記事|ブログ|blog|下書き/i;
const SEND_WORD = /送|返信|返答|投稿/;
// 「への返信」は、送る・お願いが続く時だけ（「詳細希望への返信か面談を案内」「注文書への返信準備」のような説明の中の語は見ない・12-10 の当て直し）
const SOURCE_ASK = /(?:へ|に)の?(?:返信|返事|返答|連絡)を?(?:送って|して)ください|への(?:返信|返答|返事)を[^。\n]{0,20}(?:送|お願い)|^返信[:：]|送ってよいですか|送ってもよいですか|送っていいですか|この文で送/m;
// 許しを聞く問い（〜てよいですか・許可しますか・よろしいですか）と、相手への返信を持ち主に送らせる形（送れない相手への返信・office.md の send-proof の (b) に寄せる物）だけ。
// 命令の形の「〜を送ってください」「〜を許可してください」と、ただの「許可」の語は見ない: 持ち主の操作のカード（office.md の 4c・電話・本人の同意）は「やった」で聞く（12-10 のレビュー P2）
const PERMISSION_ASK = /返信を?送ってください|[てで]も?(?:よい|いい|よろしい)(?:です|でしょう)?か|送ってよいか|許可(?:します|しますか|をください|をお願いでき)|よろしいですか/;
const DONE_LABEL = /^(?:やった|やりました|済んだ|済みました|済み|完了|done)$/i;
const LATER_LABEL = /^(?:あとで|後で|later)/i;
const QUOTE_ASK = /(?:[?？]|か|ですか|でしょうか|ますか)$/;
const PLACE = /https?:\/\/|\d{1,2}:\d{2}|\d{1,2}\/\d{1,2}|\d{1,2}月\s*\d{1,2}日/;
// 記事の確認の問いか（記事・ブログ・下書きの中身の確認、または本文・文章の確認。送る・返信の問いは除く）
// 記事の語だけでは見ない: 候補の採否（まだ書いていない）・ブログの設定の判断は、開いて読む物が無い（12-10 の当て直し）
const REVIEW_INTENT = /確認|内容|本文|文章|全文|読んで|校正/;
const NOT_REVIEW = /候補|採否/;
export const isArticleReview = (title, ask) => {
  const head = `${str(title)}\n${linesOf(ask).slice(0, 3).join('\n')}`;
  if (SEND_WORD.test(head) || NOT_REVIEW.test(head)) return false;
  return (REVIEW_WORD.test(head) && REVIEW_INTENT.test(head)) || (/本文|文章/.test(head) && /確認|よいですか|いいですか|この内容/.test(head));
};
// 「集荷で渡した」の選択肢と、カードに書く集荷の日時の行（「集荷予定: 2026-12-24 12:00〜18:00」・終わりの時刻が無ければ始まりの時刻・日付だけならその日の 23:59）
// 渡し終えたと読む言い方だけ（「集荷を頼んだ」「集荷依頼済み」「集荷で渡したら連絡する」は見ない）
const HANDED_LABEL = /集荷.{0,10}(?:渡した(?!ら)|渡しました(?!ら)|渡し済|引き渡し済)|集荷(?:済|が済|が終わ|が完了|完了|してもらった|に出した)/;
// 集荷の行が複数ある時（組み直し・いくつもの品）は、一番遅い時刻。曜日の括弧・太字・「18時」も読む
export function pickupAt(text) {
  const t = nfkc(text).replace(/\*\*/g, '').replace(/\((?:[月火水木金土日])(?:曜日?)?\)/g, ' ').replace(/(\d{1,2})時(?:\s*(\d{2})分)?/g, (_, h, mi) => `${h}:${mi || '00'}`);
  const out = [];
  for (const m of t.matchAll(/集荷(?:予定|日時|の予定|の日時)\s*:\s*(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?(?:\s*[~〜\-–]\s*(\d{1,2}):(\d{2}))?/g)) {
    const [h, mi] = m[6] ? [Number(m[6]), Number(m[7])] : m[4] ? [Number(m[4]), Number(m[5])] : [23, 59];
    out.push(jstMs(Number(m[1]), Number(m[2]), Number(m[3]), h, mi));
  }
  return out.length ? Math.max(...out) : null;
}
const jstShown = t => { const d = new Date(t + JST); return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
function openedFails(v, checks) {
  const fails = [];
  const title = str(v.title), ask = str(v.ask);
  const asks = [ask, ...(Array.isArray(v.questions) ? v.questions.map(q => str(q?.ask)) : [])];
  const authored = typeof v.authoredPremise === 'string' ? v.authoredPremise : str(v.premise);
  const options = (Array.isArray(v.questions) ? v.questions.flatMap(q => (Array.isArray(q?.options) ? q.options : [])) : Array.isArray(v.options) ? v.options : []).filter(Boolean);
  const choices = options.filter(o => o.authored !== false && !o.free);
  const head = `${title}\n${linesOf(ask).slice(0, 3).join('\n')}`;
  const review = isArticleReview(title, ask);
  // (m) 記事・文章の確認に、開いて見られる URL が無い（問いと書いた担当の前提の、先頭 5 行ずつ）
  if (checks.has('m') && review) {
    const top = [...linesOf(ask).slice(0, 5), ...linesOf(authored).slice(0, 5)].join('\n');
    const urls = (nfkc(top).match(URL_RE) || []).filter(u => !NOT_VIEWABLE.some(re => re.test(u)));
    if (!urls.length) fails.push({ code: CODES.m, detail: '記事・文章の確認ですが、問いか前提の先頭に、持ち主が開いて見られる URL がありません（GitHub の blob・課題の画面は数えない）' });
  }
  // (n) 1 枚に記事が 2 つ以上（題にある記事の番号の種類ごとに数える）・選択肢が次の記事へ続ける
  if (checks.has('n') && review) {
    const prefixes = new Set([...title.matchAll(/\b([A-Z]{2,10})-\d{2,}\b/g)].map(m => m[1]));
    const text = `${title}\n${asks.join('\n')}\n${authored}`;
    const many = [...prefixes].filter(p => new Set([...text.matchAll(new RegExp(`\\b${p}-(\\d{2,})\\b`, 'g'))].map(m => m[1])).size >= 2);
    const next = options.some(o => /次の記事|次に[A-Z]{2,10}-\d/.test(`${str(o.label)} ${str(o.effect)}`));
    if (many.length || next) fails.push({ code: CODES.n, detail: many.length ? `1 枚のカードに記事が 2 つ以上あります（${many.map(p => `${p}-…`).join('・')}）` : '選択肢が、次の記事を同じカードで続けて出す形です' });
  }
  // (o) 相手への返信・送ってよいかの問いで、相手の元の文（引用）と元の場所（URL か時刻）が先頭 8 行に無い（「前の答え:」の行は数えない）
  if (checks.has('o') && SOURCE_ASK.test(head)) {
    const win = [...new Set([title, ...linesOf(ask), ...linesOf(authored)].filter(Boolean))].filter(l => !/^前の答え/.test(l)).slice(0, 8);
    const quoted = win.some(l => [...l.matchAll(/「([^「」]{4,})」/g)].some(m => { const q = m[1].trim().replace(/[。.]+$/, ''); return QUOTE_ASK.test(q) || [...q].length >= 12; }));
    const placed = PLACE.test(nfkc(win.join('\n')));
    if (!(quoted && placed)) fails.push({ code: CODES.o, detail: `相手への返信を聞くカードですが、先頭 8 行に${[quoted ? '' : '相手の元の文（「…」の引用）', placed ? '' : '元の場所（URL か日時）'].filter(Boolean).join('と')}がありません（何に答えるのかが分からない）` });
  }
  // (p) 送ってよいか・してよいかを聞くのに、選択肢が「やった」
  if (checks.has('p') && PERMISSION_ASK.test(head)) {
    const done = options.map(o => labelCore(o.label).replace(/[。.!！\s]+$/, '')).filter(l => DONE_LABEL.test(l));
    if (done.length) fails.push({ code: CODES.p, detail: `送ってよいか・してよいかを聞いているのに、選択肢が「${done.join('」「')}」です（許しを出す選択肢がありません）` });
  }
  // (q) あとでの時刻が、カードの期限・本文に書かれた期限・配達予定より後
  if (checks.has('q')) {
    const base = msOf(v.createdAt);
    const due = [msOf(v.deadline), ...deadlinesIn(`${title}\n${asks.join('\n')}\n${str(v.premise)}`, base)].filter(t => t != null && (base == null || t >= base));
    if (due.length) {
      const first = Math.min(...due);
      const late = choices.filter(o => /^later$/i.test(str(o.id)) || LATER_LABEL.test(labelCore(o.label)))
        .map(o => ({ o, at: laterAt(`${str(o.label)} ${str(o.effect)}`, base) })).filter(x => x.at != null && x.at > first);
      if (late.length) fails.push({ code: CODES.q, detail: `「${labelCore(late[0].o.label)}」で聞き直すのが ${jstShown(late[0].at)} で、カードの期限・予定（${jstShown(first)}）より後です` });
    }
  }
  // (t) 集荷前の催促を止める。本人が開く記録だけは、日時不明・早めの引き渡しにも対応する。
  const recordLabels = ['集荷で渡した', '自分で持ち込んだ', '集荷待ち', '予定変更'];
  const recordOnly = asks.every(a => /^発送の記録\(任意\)(?:\n集荷予定: \d{4}-\d\d-\d\d \d\d:\d\d[~〜]\d\d:\d\d)?$/.test(nfkc(a).trim()))
    && choices.length === recordLabels.length && recordLabels.every(l => choices.some(o => labelCore(o.label) === l));
  if (checks.has('t') && !recordOnly && choices.some(o => HANDED_LABEL.test(nfkc(o.label)))) {
    const base = msOf(v.createdAt);
    const at = pickupAt(`${title}\n${asks.join('\n')}\n${str(v.premise)}`);
    if (at == null) fails.push({ code: CODES.t, detail: '「集荷で渡した」の選択肢がありますが、集荷の日時（「集荷予定: YYYY-MM-DD HH:MM」の行）がありません' });
    else if (base != null && at > base) fails.push({ code: CODES.t, detail: `集荷は ${jstShown(at)} までの予定で、まだ過ぎていないのに、「集荷で渡した」の選択肢があります` });
  }
  // (r) 題・問いの文が「…」で切れている: どの行でも「…」」（切った引用）、題と問いの最後の行（何を答えるかの文）は行の終わりの「…」。
  // 問いの途中の行の終わりの「…」は見ない（選択肢の一覧の省略など、書き手が意図して書く物がある）
  if (checks.has('r')) {
    const ends = [title, ...asks.map(a => linesOf(a).at(-1) || '')].map(l => l.trim()).filter(l => /(?:…|\.\.\.)$/.test(l));
    const cut = [...ends, ...[title, ...asks].flatMap(t => str(t).split('\n')).map(l => l.trim()).filter(l => /…」|\.\.\.」/.test(l))];
    if (cut.length) fails.push({ code: CODES.r, detail: `題か問いの文が「…」で切れています（「${[...cut[0]].slice(-40).join('')}」）` });
  }
  return fails;
}

// (l) の中身: 当たった理由の文（当たらなければ ''）。sendableChannels が空の会社は (1)(2) を見ない・unsendableTargets が空の会社は (3)（宛先が空も含む）を見ない
const lowerList = a => (Array.isArray(a) ? a : []).map(x => str(x).trim().toLowerCase()).filter(Boolean);
// 宛先（payload.to）を 1 つの文にする: 文字列・数・配列・{ email, name } のような物の中の値を全部つなぐ（配列・物の宛先も目印で照らせるように）
export function recipientText(to, depth = 0) {
  if (typeof to === 'string') return to.trim();
  if (typeof to === 'number') return String(to);
  if (!to || typeof to !== 'object' || depth > 4) return '';
  return (Array.isArray(to) ? to : Object.values(to)).map(x => recipientText(x, depth + 1)).filter(Boolean).join(', ');
}
export function unsendableOf(v) {
  const sendable = lowerList(v?.sendableChannels), targets = lowerList(v?.unsendableTargets);
  const shown = recipientText(v?.to);
  const channel = str(v?.channel).trim().toLowerCase(), to = shown.toLowerCase();
  if (sendable.length && !channel) return `送る手段（channel）が書かれていません（担当が送れる手段: ${sendable.join('・')}）`;
  if (sendable.length && !sendable.includes(channel)) return `送る手段「${channel}」は、担当が送れる手段（${sendable.join('・')}）にありません`;
  // 送れない相手の目印がある会社では、宛先の無い送信の承認（下書き・スレッドへの返信で id だけの物）も落とす。相手を照らせないため（no-reply の通知への返信がこの形で来る）
  if (targets.length && !to) return `宛先（to）が書かれていません。送れない相手（${targets.join('・')}）かどうかを照らせないので、送る相手のアドレスを payload の to に書いてください`;
  const hit = targets.find(t => to.includes(t));
  if (hit) return `宛先「${shown.slice(0, 80)}」は、担当が送れない相手（${hit}）です`;
  return '';
}

// 足りない項目の短い名前（状態の行・見張りの 1 行に出す）
export const FAIL_NAME = Object.freeze({
  'no-premise': '前提', 'no-options': '選択肢なし', 'listed-answers-missing': '挙げた答えが選択肢に無い', 'hollow-option': '選択肢の中身',
  'target-closed': '相手が済んでいる', 'restated-field': '元の中身（題の言い直し）', 'nothing-to-decide': '決める事が無い', 'duplicate-ask': '同じ問いの二重',
  'garbled-wording': '問いの文が通じない（指示文の切れ端）', 'too-dense': '情報が多すぎる（1 段落に詰まっている）', 'answer-set-missing': '選択肢が問いに合わない（答え方が選択肢に無い）',
  'unsendable-target': '送れない相手への送信の承認',
  'no-open-url': '開いて見られる URL が無い', 'multi-article': '1 枚に記事が 2 つ以上', 'no-source-ask': '相手の元の問いが無い',
  'permission-vs-done': '送ってよいかを聞くのに選択肢が「やった」', 'later-after-deadline': '「あとで」が期限より後', 'truncated-ask': '問いの文が切れている',
  'notice-needs-action': '押せないお知らせ（持ち主の操作待ち）', 'before-pickup': '集荷の時刻の前に「渡した」を聞いている',
});
// 直し方（差し戻しのコメントに書く）
export const FAIL_FIX = Object.freeze({
  'no-premise': '何が起きて、何を決めてほしいのか・元の中身の要点を本文に書く（これだけ読めば答えられる形にする）。',
  'no-options': '持ち主が実際に取りうる手を、選択肢として 2 つ以上書く（名前と、押すと何が起きるか）。',
  'listed-answers-missing': '問いの文が挙げた答えを、全部そのままの名前で選択肢に書く。',
  'hollow-option': '選択肢の名前を「何をするか」が分かる語にし、押すと何が起きるかを書く。',
  'target-closed': '指している課題・判断がもう済んでいる。聞く事が残っていないなら理由を書いて閉じ、残っているなら今の相手を指して書き直す。',
  'restated-field': '「報告:」の欄に、題の言い直しではなく元の報告の中身（全文か要点）を書く。',
  'nothing-to-decide': '決めてもらう事が無いなら、確認待ちにせず、結果を書いて閉じる。',
  'duplicate-ask': '同じ課題の問いを 1 つにまとめる（もう出ている問いで足りるなら、この件は確認待ちにしない）。',
  'garbled-wording': '指示文・取り込みの印（「以下の囲みは」「```」「版の行の注」など）を消し、持ち主に何を聞くのかを 1 文の日本語で書く。内部の用語（task・claim・board）は使わない。',
  'too-dense': '要約は「何を決めるか」を 1〜2 行にし、経緯・根拠・送る本文・過去の判断は改行で分けて別の行（か節）に移す。判断に使わない作業の記録は消す。',
  'answer-set-missing': '問いの文が求める答え方（ある／ない／不明・はい／いいえ）を、そのまま選択肢の名前にし、押した後に何が起きるかを各選択肢に書く。',
  'unsendable-target': '送信の承認にせず、判断カードで出し直す: 題「<相手>の「<問いの要約>」への返信: この文で送ってよいですか（アプリから／画面から）」、本文は 相手の元の文と URL → 何に答えるか → 送る文の全文 → なぜ持ち主が送るのか → 経緯 の順、選択肢は「この文で送る（あなたが送る・送ったら押す）」「直す」「送らない」。担当が送れる相手なら、送る手段（channel）と宛先（to）を payload に書く。',
  'no-open-url': '確認してほしい記事・文書の、持ち主が開いて見られる URL（下書きの確認待ちの画面など）を、問いか本文の 1 行目に置く。GitHub の blob や課題の画面の URL では代えない。全文を貼らない。URL を作れない時はカードを出さず、課題に理由を書いて止まる。',
  'multi-article': '1 枚のカードで聞く記事は 1 つにする。次の記事は、その記事のカードを別に出す（選択肢で「次の記事を出す」にしない）。',
  'no-source-ask': '本文の先頭に、相手の元の問い・発言の文（「…」で引用）と、元の場所（URL か日時）を書く。続けて 何に答えるか → 送る文の全文 → なぜ持ち主が送るのか → 経緯 の順に書く。',
  'permission-vs-done': '送ってよいか・してよいかを聞く時は、選択肢を「この文で送る（あなたが送る・送ったら押す）」「直す」「送らない」のように、許しを出す・直す・やめるの形にする。「やった」は、済んだかを聞く問いにだけ使う。',
  'later-after-deadline': '「あとで」で聞き直す時刻を、期限・配達予定の前の具体の時刻（予定の日の 18:00 など）にし、選択肢の説明に書く。期限の無い時は翌朝 9:00 にする。',
  'truncated-ask': '題と問いの文を「…」で切らずに全文で書く（元の課題の題・相手の文を切らない）。何をしてほしいのかを 1 文で書き、元の依頼の要点を 1〜3 行足す。',
  'notice-needs-action': '持ち主の操作が要るなら、同じ課題に判断カード（何を・どこで・送る文の全文・この文で送る／直す／送らない など押せる選択肢）を出す。出すと、このお知らせは受信箱から外れる。要らないなら「直った」の報告を書く。',
  'before-pickup': '集荷の日時が分からない時は、先に取引の状態・カレンダー・通知のメールを読む。発送前で日時が分からない時だけ候補と未定を一度聞く。分かったら課題とカードに「集荷予定: YYYY-MM-DD HH:MM〜HH:MM」と書き、カレンダーに予定を入れ、その時刻を過ぎるまで「渡したか・発送通知したか」を聞かない。',
});
