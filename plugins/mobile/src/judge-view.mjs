// カード（relay.mjs の items の 1 つ）を、機械の判定（../../card-judge.mjs）が読む 1 つの形（view）に写す（通信しない）。
// 仕様: docs/design/2026-12-04-question-judge-gate.md の 1（形の表）。試験: test/card-judge.test.mjs
// it: { kind, id, card, ask, brief, briefRead, refs, dups, deadlineWatch }（kind は plugin の中の種類・card は飾る前の元の card）
// - お知らせ（報告・止まり・あなたの番・key の知らせ・朝のまとめ）は問いではないので null（判定しない・数えない）
// - 表に無い形は form: 'unknown'（判定せずに出し、unjudged に数える）
import { isHollow, fieldsOf, recipientText } from '../../card-judge.mjs';
import { CASE_ACTIONS, CHECKBOX_NONE, CHECKBOX_REJECT, QUESTION_SYNTH_ANSWERS } from './cards.mjs';

const str = v => (typeof v === 'string' ? v : v == null ? '' : String(v));
const NOT_QUESTIONS = new Set(['notice', 'stopped', 'report', 'report-digest', 'stuck-digest', 'mine']);
// 問いの文・選択肢の説明そのものの節（前提に数えない。問いの文は ask で別に渡す）
const ASK_LABELS = new Set(['Question', 'Questions', 'Options', '決めてほしい事', '選択肢']);
const PLACEHOLDER = /^（.*(?:ありません|分かりません)）$/;

export function formOf(it) {
  const c = it?.card || {};
  // 報告のうち、持ち主の操作を待つ物（relay.mjs の reportItems が ownerWait を付ける）だけは判定する（押せないお知らせで出さない・card-judge の s）
  if (it?.kind === 'report') return it.ownerWait ? 'report' : null;
  if (NOT_QUESTIONS.has(it?.kind)) return null;
  if (it.kind === 'approval') return 'approval';
  if (it.kind === 'decision') return 'decision';
  if (it.kind === 'case') return 'case';
  if (it.kind === 'verdicts') return c.kind === 'notice' ? 'link' : 'verdicts';
  if (it.kind === 'oq') return c.kind === 'notice' ? 'link' : Array.isArray(c.questions) ? 'questions' : c.answerMode === 'single' ? 'question' : 'unknown';
  if (it.kind === 'interaction') {
    if (c.answerOnWeb || c.kind === 'notice') return 'link';
    if (c.question?.verdicts) return 'verdicts';
    if (Array.isArray(c.questions)) return 'questions';
    if (c.question) return 'question';
    if (Array.isArray(c.actions) && c.actions.some(a => a?.id === 'accept') && c.actions.some(a => a?.id === 'reject')) return 'confirm';
    return 'unknown';
  }
  return 'unknown';
}

const descOf = (c, id) => str((c.actions || []).find(a => a?.id === id)?.description);

function optionsOf(form, it) {
  const c = it.card || {};
  if (form === 'approval') return (c.actions || []).map(a => ({ id: a.id, label: str(a.label), effect: '', authored: false }));
  // 確認: 既定の Accept・Reject は仕組みの操作。担当が名前を書いた時だけ担当の選択肢（押すと起きる事は、問いの文に答える事）
  if (form === 'confirm') return (c.actions || []).map(a => ({ id: a.id, label: str(a.label), effect: `問い「${str(it.ask).slice(0, 80)}」に ${a.id === 'accept' ? '同意する' : '同意しない'}`, authored: !['Accept', 'Reject'].includes(str(a.label)) }));
  if (form === 'question' && it.kind === 'oq') return (c.actions || []).map(a => ({ id: a.id, label: str(a.label), effect: str(a.description), authored: true }));
  if (form === 'question') return (c.options || []).map(o => ({ id: o.id, label: str(o.label), effect: descOf(c, o.id), authored: !Object.hasOwn(QUESTION_SYNTH_ANSWERS, o.id), free: !!c.question?.free && o.id === c.question.free }));
  if (form === 'decision') return (c.options || []).map(o => ({ id: o.id, label: str(o.label), effect: descOf(c, o.id), authored: true }));
  if (form === 'case') return (c.options || []).map(o => {
    const note = str(o.note);
    // 「推奨で進める」の中身は「私なら」の文。その文も中身の無い語（「進めます」だけ）なら、押すと何が起きるかは書かれていない
    if (o.id === CASE_ACTIONS.go) return { id: o.id, label: str(o.label), effect: isHollow(note) ? '' : note, authored: true };
    return { id: o.id, label: str(o.label), effect: note, authored: str(o.id).startsWith(CASE_ACTIONS.opt) };
  });
  return [];
}

// 会社ごとの送信の決まり（worker.mjs の sendRulesOf の形）: { sendableChannels: [小文字], unsendableTargets: [小文字] }。無い・空なら judgeCard の l は何も落とさない
const lowerList = a => (Array.isArray(a) ? a : []).map(x => str(x).trim().toLowerCase()).filter(Boolean);
// 送信の承認を判定へ渡す時の節の順（無い物は飛ばし、ここに無い節は後ろに元の順で置く）
const SEND_ORDER = ['宛先', 'CC', 'BCC', '件名', '送る手段', '本文', '日本語訳', '根拠', '経緯'];
export function viewOf(it, rules = null) {
  const form = formOf(it);
  if (!form) return null;
  const c = it.card || {};
  const title = str(c.title);
  const oq = it.kind === 'oq';
  const askSection = (c.sections || []).find(s => s?.label === 'Question');
  const ask = str(it.ask) || str(askSection?.text) || title;
  const multi = form === 'questions' ? (c.questions || []).map(q => ({
    ask: str(q?.text),
    options: (Array.isArray(q?.options) ? q.options : []).map(o => ({
      id: o?.id, label: str(o?.label),
      // 選んで返す確認の選択肢は「当てはまる」の印なので、説明が無くても選ぶと起きる事は決まっている。仕組みが足した 2 つは担当の選択肢に数えない
      effect: str(o?.description) || (c.question?.checkbox ? `「${str(o?.label)}」が当てはまると返す` : ''),
      authored: !(c.question?.checkbox && [CHECKBOX_NONE, CHECKBOX_REJECT].includes(o?.id)),
    })),
    freeText: q?.allowFreeText === true,
  })) : null;
  // 前提の行: 節（問いの文・選択肢の説明・操作の手順を除く）・要約・推奨・前提（brief）の元の課題と経緯と今の状態・連問の補足
  const lines = []; const sent = [];
  // 承認の欄の名前（行の番号 → 名前）。AI に渡す前提にだけ付ける（機械の判定は値だけを見る: 名前の字数や「概要:」の形を中身として数えないため）
  const labels = new Map();
  const push = (t, out = lines) => { for (const l of str(t).split('\n')) { const x = l.trim(); if (x && !PLACEHOLDER.test(x) && !/^状態[:：]/.test(x)) out.push(x); } };
  // 外の質問・連問の要約は、問いと選択肢から仕組みが作った文なので数えない。判断の本文は ask に入っている
  if (!oq && !Array.isArray(c.questions)) push(c.summary);
  push(c.recommendation);
  // 外へ送る本文は前提の長さには数えるが、問いの文の切れ端（judgeCard の i）には当てない（送る本文は引用・コードを含みうる）
  if (form !== 'decision') for (const s of c.sections || []) if (s && s.kind !== 'steps' && !ASK_LABELS.has(str(s.label))) {
    const at = lines.length;
    push(s.text, s.kind === 'outgoing' ? sent : lines);
    if (form === 'approval' && s.kind === 'field' && str(s.label) && lines.length > at) labels.set(at, str(s.label));
  }
  for (const q of c.questions || []) push(q?.help);
  // 書いた担当の文（ここまで）と、仕組みが元の課題・コメントから付ける写し（brief・持ち主の画面では選択肢の下の「詳しく」に出る）を分けて持つ。
  // AI の確かめには分けて渡し、写しの量・書き方で書いた担当を差し戻させない（書いた担当は写しを変えられない・12-05 ブログの候補 1625 の実物）
  const defaultAuthoredPremise = [...lines.map((l, i) => (labels.has(i) ? `${labels.get(i)}: ${l}` : l)), ...sent].join('\n');
  // 送る本文のある承認は、担当の書いた順でなく決まった順（SEND_ORDER）と見出しで判定へ渡す。並べ替えと見出しの欠けを、直せない担当のせいにしない
  // （2026-12-26: 本文の見出しが無い・相手の回答が後ろ、という同じ差し戻しが 2 回続いた）
  const sections = (c.sections || []).filter(s => s && s.kind !== 'steps' && str(s.text));
  const headed = s => `${s.kind === 'outgoing' ? '本文（全文）' : str(s.label)}:\n${str(s.text)}`;
  const rank = s => { const i = SEND_ORDER.indexOf(s.kind === 'outgoing' ? '本文' : str(s.label)); return i < 0 ? SEND_ORDER.length : i; };
  const authoredPremise = form !== 'approval' || !sent.length ? defaultAuthoredPremise
    : [...(c.approvalReadingOrder === true ? sections.map(headed)
      : [str(c.summary) && `承認内容:\n${str(c.summary)}`, ...sections.map((s, i) => [rank(s), i, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => headed(x[2]))]),
    str(c.recommendation) && `推奨:\n${str(c.recommendation)}`].filter(Boolean).join('\n\n');
  const details = [];
  const b = it.brief && typeof it.brief === 'object' ? it.brief : null;
  if (b) { push(b.what); push(b.history); push(b.now); push(b.what, details); push(b.history, details); push(b.now, details); }
  const wordingPremise = lines.join('\n');
  const premise = [...lines, ...sent].join('\n');
  // 前提を読む種類（課題つきの問い・判断・件）で、まだ読めていない回は (a) を判定しない。元の画面で答える形は前提を作らないので、いつも判定しない
  const premiseRead = form === 'link' && !oq ? false : it.briefRead !== false;
  return {
    form, title, ask, premise, premiseRead, wordingPremise, authoredPremise, details: details.join('\n'),
    // 持ち主の画面の「要約」の段（judgeCard の j が 1 段落の長さを見る）。外の問い・連問の要約は仕組みが問いから作った文なので入れない。判断書は本文で、要約ではない
    summary: !oq && !Array.isArray(c.questions) && form !== 'decision' ? str(c.summary) : '',
    external: form === 'approval' && c.risk === 'external-send',
    outgoing: (c.sections || []).some(s => s?.kind === 'outgoing' && str(s.text).trim()),
    // 送る手段と宛先（承認の payload のまま）と、会社ごとの決まり（judgeCard の l が読む）
    ...(form === 'approval' ? (() => {
      const p = it.approval?.payload && typeof it.approval.payload === 'object' ? it.approval.payload : {};
      return { channel: str(p.channel).trim().toLowerCase(), to: recipientText(p.to), sendableChannels: lowerList(rules?.sendableChannels), unsendableTargets: lowerList(rules?.unsendableTargets) };
    })() : {}),
    options: optionsOf(form, it),
    freeText: form === 'question' ? (oq ? c.allowOther === true : !!c.question?.free) : form === 'decision' ? (c.inputs || []).length > 0 : false,
    ...(multi ? { questions: multi } : {}),
    refs: Array.isArray(it.refs) ? it.refs : [],
    fields: fieldsOf(`${ask}\n${premise}`),
    duplicates: Array.isArray(it.dups) ? it.dups : [],
    deadline: c.deadline || null,
    // カードを作った時刻（card-judge の q が「N 週間後」の起点にする）
    createdAt: c.createdAt || it.createdAt || null,
  };
}
