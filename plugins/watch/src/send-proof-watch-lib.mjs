// やった証拠を課題に残した時だけ完了。担当の指示書の決まりは kit/agents/office.md の send-proof の節（「送った証拠: <種類> <id か path>」の行を書いてから done）。
// ここでは、その決まりを破って証拠の無いまま done にされた課題を、後から見つける。

import { isRoutineSelf } from './ai-routine-lib.mjs';

export const M = 60000; const H = 60 * M; const D = 24 * H;
export const RULE_SINCE = 0;
export const LIMITS = Object.freeze({
  lookbackDays: 7, // done の一覧を読む幅（updatedSince）。見張りが 7 日より長く止まった時の取りこぼしは受け入れる
  maxReopenPerRun: 3, // 1 回に開き直す数（1 件ごとに担当の AI の回が 1 回走るため）
  maxReopenPerDay: 10, // 1 日（日本時間）に開き直す数
  rowsPerCompany: 5, // 受信箱の止まりのお知らせに出す行（mobile の WATCH_ROWS_MAX は 10 で、ほかの見張りの行と分け合う）
  keepDays: 60, // 片付いた記録を残す日数（同じ課題を 2 回開き直さないための覚え）
});
// この見張りが書くコメントの目印（自分のコメントを人の印と取り違えない）
export const MARK = '<!-- send-proof-watch -->';
const WATCH_META = /(証拠見張り|証拠の見張り|send-proof)/i;

// ---- 見分け: 外への送信・お金・手続きの課題か ----
// 承認の題の頭（kit/agents/office.md の「送信の承認 (本文あり)」）・payload の risk・channel
const SEND_TITLE = /^\s*送信の承認/;
const SEND_RISKS = new Set(['external-send', 'money', 'payment', 'procedure']);
// 承認の題に出るお金・手続きの語
const MONEY_WORDS = /(支払|振込|振り込|送金|購入|注文|解約|契約|申込|申し込)/;
// 担当の報告の文で「やった」と言っている語（送信・お金・手続き）。発送は人がする物で、担当の主張にしない
const CLAIM = /(送信|送付|返信|投稿|支払い?|振り?込み?|送金|申し?込み?|解約|購入|注文)\s*(を|は)?\s*(しました|いたしました|した$|し[、,]|済みです|を?完了しました)/;
// 同じ文の打ち消し・まだの印（「未送信」「送信していません」「承認後に送信します」など）
const NEG = /(未(送信|投稿|実施|了|送)|せず|しない|していません|しません|できず|できません|ませんでした|ではありません|なし|無し|不要|予定|承認後|待ち|失敗|拒否|止ま|ていない|られない|見送|保留)/;

const str = v => (typeof v === 'string' ? v : '');
const sentences = s => str(s).split(/[。\n]+/).map(x => x.trim()).filter(Boolean);
const byTime = (a, b) => Date.parse(a?.createdAt || 0) - Date.parse(b?.createdAt || 0);

// 承認 1 件の種類（'send'・'money'・null）。決まった（approved）承認だけを数える（却下・保留の承認は「送らない」で、done でよい）
export function approvalKind(a) {
  if (!a || a.status !== 'approved') return null;
  const p = a.payload && typeof a.payload === 'object' ? a.payload : {};
  const risk = str(p.risk).toLowerCase();
  if (SEND_TITLE.test(str(p.title)) || risk === 'external-send' || str(p.channel).trim()) return 'send';
  if (SEND_RISKS.has(risk) || MONEY_WORDS.test(str(p.title))) return 'money';
  return null;
}

// 担当の最後の報告の文で、送った・払った・申し込んだと言っている文（打ち消しの無い文）を返す
// Slack で人に返す送信は、送信の承認（channel: slack）の側で見分ける
const INTERNAL = /slack/i;
export function claimSentences(body) {
  return sentences(body).filter(x => CLAIM.test(x) && !NEG.test(x) && !INTERNAL.test(x));
}

// 持ち主の番にした送信（kit/agents/office.md の send-proof の (b)・4c）: 担当が送れない相手への返信は、送信の承認でなく判断カードで出す。
// 題「<相手> へ返信を送ってください（アプリから）」（画面から送る相手は「（画面から）」）・選択肢 done「やった」／later「あとで」／drop「やらない」。
// 返り値: null（送信のカードでない）・'answered'（持ち主が「やった」「やらない」と答えた・退けた）・
//   'pending'（開いたまま・あとで・取り下げ・期限切れ = 持ち主がまだ送っていない）
const SEND_CARD_TITLE = /(へ\s*返信を送ってください|を送ってください\s*[（(]\s*(アプリ|画面)から)/;
export function sendCardState(d) {
  if (!d || typeof d !== 'object' || !SEND_CARD_TITLE.test(str(d.title))) return null;
  if (d.status !== 'decided') return 'pending';
  const chosen = str(d.chosenOptionId);
  if (chosen === 'done' || chosen === 'drop' || chosen === 'dismissed' || d.metadata?.dismissed === true) return 'answered';
  return 'pending';
}
const CARD_WORD = { open: '開いたまま', decided: 'あとで', cancelled: '取り下げ', expired: '期限切れ' };

// ---- 証拠 ----
// 「送った証拠: <何か>」の行。値の頭が否定・空の意味（なし・ありません・送れていない・未送信・— など）の行は証拠にしない。
// 値の途中の「ない」「ません」（「返信はまだ無い」「問題ない」）は見ない（頭だけ）。1 つのコメント・本文に行が複数あれば、どれか 1 つが空でなければよい
const PROOF_LINE = /送った証拠\s*[:：]\s*(\S.*)$/gm;
// 値の頭が空・否定の印: 記号だけ・なし・無い・未・まだ・ありません・不明・N/A など、
// 送る動詞の打ち消し（送れていない・送っていない・送信していません・送信できていない・送れません・返信していない など）
const PROOF_EMPTY_HEAD = /^[\s(（「『【[]*(なし|無し|ない|無い|ありません|未|まだ|不明|空|該当なし|特になし|いいえ|none|n\/?a|tbd|(送信|返信|投稿|送付|送)(失敗|不可|せず)|(送信|返信|投稿|送付|送)(し|れ|っ|でき|て|い|お|り)*(ない|なかった|ません|ず)|[—―ー\-‐–…・.。、,]+\s*$)/i;
export function proofLineOf(text) {
  for (const m of str(text).matchAll(PROOF_LINE)) {
    const v = m[1].trim();
    if (v && !PROOF_EMPTY_HEAD.test(v)) return v;
  }
  return null;
}
// 整合の見回り（kit/agents/office.md）の閉じの行「<誰> が <時刻> に返信済みなので閉じました（Gmail <message id>）」。
// ほかの人・ほかの AI が先に返信したので送らずに閉じた課題は、送信の承認が approved のまま残っても、この行を「送った証拠:」の代わりに数える。
// Gmail の id（16 桁の 16 進）か Message-ID（<…@…>）が付いた行だけ（id の無い行・「Gmail なし」は数えない）
const RECONCILE_LINE = /^\s*(\S.*?)\s*が\s*(\S.*?)\s*に返信済みなので閉じました\s*[（(]\s*Gmail\s*(?:の\s*id\s*)?([0-9a-f]{16}|<?[^\s<>@()（）]+@[^\s<>()（）]+>?)\s*[)）]/im;
export function reconcileLineOf(text) {
  const m = RECONCILE_LINE.exec(str(text));
  return m ? m[0].trim() : null;
}
// 報告の文の中の証拠の印。送った記録になる物だけ: Gmail の message id（16 桁の 16 進）・Slack の投稿の ts（1796594985.933799 の形・DEV-2775）。
// 承認済みのお金・手続きの課題は、相手の受付番号も数える。
// 承認の無い報告（担当の文だけで外への送信と見分けた課題）は、さらに URL を数える。投稿の URL と相手の取引画面などの素の URL は形で見分けず、
// 添付の名前（.png/.jpg/.pdf）・取引番号/注文番号は、送った先の物の印で送った記録でないので、どの課題でも数えない。
// 承認済みの送信の課題は、送った記録（Gmail の id・Slack の ts）か「送った証拠:」の行だけ（素の URL も数えない・指示書 office.md の send-proof の (c)）。
// お金・手続きの承認は、相手の受付番号・申込番号も記録に数える（office.md の (c)「お金・手続きは受付番号」）
const SEND_RECORD = /(\b[0-9a-f]{16}\b|\b\d{10}\.\d{6}\b)/;
const RECEIPT = /(受付|問い?合わせ|申込|申し込み|予約)(番号|ID|id)\s*[:：]?\s*[A-Za-z0-9-]{4,}/;
const POST_URL = /https?:\/\/\S+/;
// mode: 'send'（承認済みの送信）・'money'（承認済みのお金・手続き）・'claim'（承認なし）
export const hasEvidenceToken = (s, mode = 'claim') => {
  const t = str(s);
  if (SEND_RECORD.test(t)) return true;
  if (mode === 'send') return false;
  if (RECEIPT.test(t)) return true;
  return mode === 'claim' && POST_URL.test(t);
};
const OWNER_MARK = /(やった|返信済み|送信済み|投稿済み|送りました|送った|返信しました|送信しました|投稿しました|支払い?済み|支払いました|振込済み|振り込みました|手続き済み|手動で|自分で|送らない|送信しない|投稿しない|やらない|返信不要|対応不要|送らなくて)/;
// 人の名義でも機械が書いた物（秘書の確かめの差し戻し・この見張り自身）は印にしない
const MACHINE = /^\s*##\s*(カードの差し戻し|送った証拠の確かめ)/;
export function ownerMark(c) {
  if (!c || c.authorAgentId) return null;
  const body = str(c.body);
  if (!body || body.includes(MARK) || MACHINE.test(body)) return null;
  const m = OWNER_MARK.exec(body);
  return m ? m[1] : null;
}

// ---- だれが done にしたか ----
// 見張りが見つけたいのは「担当の AI が、送っていないのに送ったように done にした」課題。done にしたのが人（Slack の要対応ボードの「対応済み」・
// アプリや画面で閉じた）や plugin なら、担当の偽りの完了ではない。見分けは本体の課題の活動の記録（GET /issues/:id/activity・新しい順）の、
// （routes/issues.js の logActivity・routes/authz.js の getActorInfo）と実物で確かめた: 担当の run は actorType agent と agentId、
// board の鍵（ops の script・Slack の対応済み）・画面のサインインは actorType user、plugin は plugin。
// 返り値: 'assignee'（担当の AI）・'other-agent'（ほかの AI の担当）・'not-agent'（人・board・plugin）・null（記録が無い・本体 system など見分けられない）
const NOT_AGENT = new Set(['user', 'board', 'plugin']);
export function closedBy(activity, issue) {
  if (!Array.isArray(activity)) return null;
  const done = activity
    .filter(x => x && x.details && x.details.status === 'done' && x.details._previous?.status !== 'done')
    .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0))[0];
  if (!done) return null;
  if (done.actorType === 'agent') return (done.agentId || done.actorId) === issue?.assigneeAgentId ? 'assignee' : 'other-agent';
  return NOT_AGENT.has(done.actorType) ? 'not-agent' : null;
}

// 課題 1 件の判定。返り値 { verdict, why, signals }。
//   verdict: 'skip'（見ない）・'external-ok'（外への送信などで証拠あり）・'missing'（外への送信などで証拠なし）・'not-external'・
//   'owner-closed'（担当の AI でない人・plugin が done にした。担当の偽りの完了ではない）
// activity: GET /issues/:id/activity（省くと、だれが閉じたかを見ずに判定する。見分けられない時も今までの判定）
// issue: 本体の課題。approvals: GET /issues/:id/approvals。comments: GET /issues/:id/comments。
// decisions: GET /companies/:co/decisions?targetIssueId=<課題の id>（選択肢の効果でこの課題に結び付いた判断カード・持ち主の番にした送信を見る）。since: 決まりができた時刻
// skipAgents: 見ない担当の id（AI を使わない process 型の担当。指示書が無く、決まりを破りようがない・1 日に数百件の定時の課題を閉じる）
// secretaryIds: 秘書の担当の id（「今日の秘書 <日>」の語りかけを見分ける）。routine: 呼び手が親をたどって AI の定期の仕事と決めた（routine の回の子）
export function judgeIssue({ issue, approvals = [], comments = [], decisions = [], activity, since = RULE_SINCE, skipAgents = new Set(), secretaryIds = new Set(), routine = false }) {
  if (!issue || issue.status !== 'done') return { verdict: 'skip', why: 'not-done', signals: [] };
  if (!issue.assigneeAgentId) return { verdict: 'skip', why: 'no-agent', signals: [] };
  if (skipAgents.has(issue.assigneeAgentId)) return { verdict: 'skip', why: 'process-agent', signals: [] };
  if (routine || isRoutineSelf(issue, secretaryIds)) return { verdict: 'skip', why: 'ai-routine', signals: [] };
  // この見張り自身の開き直しを調べる AI の仕事（題に「証拠見張り」「send-proof」・本文に見張りの印）は送信の課題ではない
  if (WATCH_META.test(str(issue.title)) || str(issue.description).includes(MARK)) return { verdict: 'skip', why: 'watch-meta', signals: [] };
  // アプリの話・判定・秘書の見回りと知らせの課題は、送信の課題ではない（閉じるのも plugin）。秘書が担当に回した仕事（plugin:…:work）は見る
  const origin = str(issue.originKind);
  if (origin.startsWith('plugin:') && !origin.endsWith(':work')) return { verdict: 'skip', why: 'plugin', signals: [] };
  const doneAt = Date.parse(issue.completedAt || '');
  if (!Number.isFinite(doneAt) || doneAt < since) return { verdict: 'skip', why: 'before-rule', signals: [] };
  if (closedBy(activity, issue) === 'not-agent') return { verdict: 'owner-closed', why: 'closed-by-not-agent', signals: [] };
  const signals = [];
  const kinds = new Set();
  // 人の印を数え始める時刻の候補（承認が決まった時刻・担当が送ったと書いた時刻・送信のカードができた時刻）
  const startAts = [];
  for (const a of approvals) {
    const k = approvalKind(a);
    if (!k) continue;
    kinds.add(k);
    startAts.push(Date.parse(a.decidedAt || a.updatedAt || a.createdAt || ''));
    signals.push(`${k === 'send' ? '送信' : 'お金・手続き'}の承認「${str(a.payload?.title).slice(0, 60)}」`);
  }
  // 持ち主の番にした送信のカード。開いたまま・あとで・取り下げで done になった課題は、持ち主がまだ送っていない
  // （課題を閉じると開いたカードも取り下げになる・office.md 4d。だれも気づかないメルカリの型の送り漏れ）
  const cards = decisions.filter(d => d && (!d.originIssueId || d.originIssueId === issue.id)).map(d => ({ d, st: sendCardState(d) })).filter(x => x.st);
  for (const { d, st } of cards) {
    startAts.push(Date.parse(d.createdAt || ''));
    signals.push(`持ち主の番の送信のカード「${str(d.title).slice(0, 60)}」（${st === 'answered' ? '答えあり' : CARD_WORD[d.status] || str(d.status)}）`);
  }
  const cs = [...comments].sort(byTime);
  // 担当のコメント全部の文を読む（前のコメントで送ったと書き、最後に別の事を書いた課題も見つける）。この見張りの開き直しより前の文も読む
  const claimed = cs.filter(c => c.authorAgentId && c.authorAgentId === issue.assigneeAgentId).map(c => ({ c, xs: claimSentences(c.body) })).filter(x => x.xs.length);
  const claims = claimed.flatMap(x => x.xs);
  for (const { c } of claimed) startAts.push(Date.parse(c.createdAt || ''));
  // 報告の文の中に送った記録の印がある「やった」の文は、証拠のある報告として数える（承認済みの送信は Gmail の id・Slack の ts だけ）
  const mode = kinds.has('send') ? 'send' : kinds.has('money') ? 'money' : 'claim';
  const bare = claims.filter(x => !hasEvidenceToken(x, mode));
  if (claims.length) signals.push(`担当の報告「${claims[0].slice(0, 60)}」`);
  if (!signals.length) return { verdict: 'not-external', why: 'no-signal', signals };
  // 証拠: 「送った証拠:」の行（コメント・本文のどれか・だれの名義でも）・人の印・証拠の印つきの報告
  const proof = [...cs.map(c => (str(c.body).includes(MARK) ? null : proofLineOf(c.body))), proofLineOf(issue.description)].find(Boolean);
  if (proof) return { verdict: 'external-ok', why: 'proof-line', signals, proof };
  const reconciled = cs.map(c => (str(c.body).includes(MARK) ? null : reconcileLineOf(c.body))).find(Boolean);
  if (reconciled) return { verdict: 'external-ok', why: 'reconciled', signals, proof: reconciled.slice(0, 120) };
  const answered = cards.find(x => x.st === 'answered');
  if (answered) return { verdict: 'external-ok', why: 'owner-card', signals, proof: `持ち主の答え ${str(answered.d.chosenOptionId)}（カード ${str(answered.d.id).slice(0, 8)}）` };
  // 人の印は、承認が決まった・担当が送ったと書いた・送信のカードができた時刻（どれか早い方）より後のコメントだけ（前の別の話の「やった」を数えない）。
  // 時刻の分かる物が 1 つも無ければ、全部のコメントを読む
  const okAts = startAts.filter(Number.isFinite);
  const markFrom = okAts.length ? Math.min(...okAts) : -Infinity;
  const mark = cs.filter(c => markFrom === -Infinity || Date.parse(c.createdAt || '') > markFrom).map(ownerMark).find(Boolean);
  if (mark) return { verdict: 'external-ok', why: 'owner-mark', signals, proof: mark };
  if (claims.length && !bare.length) return { verdict: 'external-ok', why: 'evidence-in-report', signals, proof: claims[0].slice(0, 80) };
  return { verdict: 'missing', why: 'no-proof', signals };
}

// ---- 処置 ----
export function reopenPatch({ issue, signals, owner = '持ち主' }) {
  const why = (signals || []).slice(0, 2).join('・') || '外への送信・お金・手続き';
  return {
    status: 'todo',
    comment: [
      '## 送った証拠の確かめ（見張り）',
      '',
      `この課題は外への送信・お金・手続きの課題（${why}）ですが、「送った証拠: 」の行が無いまま done になっていたので、未着手に戻しました（${owner}の決定 2026-12-07 A・ops/send-proof-watch.mjs）。`,
      '',
      '- 送ったなら: コメントに 1 行「送った証拠: <種類> <id か path>」（Gmail の message id・投稿の URL・受付番号・送信済みの画面の path）を書いてから done にする。',
      '- まだ送っていないなら: 送る（承認が要る物は承認を経る）。',
      `- 送れない相手なら: ${owner}の番にする（判断カード「<相手> へ返信を送ってください（アプリから）」・やった／あとで／やらない）か、blocked のまま 1 行目を「送れていない: <理由>」にする。`,
      `- ${owner}が自分で送った・送らないと決めたなら: その答え（カードの id かコメント）を「送った証拠: ${owner}の答え …」で書いてから done にする。`,
      '',
      'この見張りが同じ課題を開き直すのは 1 回だけです。',
      MARK,
    ].join('\n'),
  };
}

const jstDay = ms => new Date(ms + 9 * H).toISOString().slice(0, 10);
const jstClock = ms => { const d = new Date(ms + 9 * H); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };

// 1 回の計画。found: [{ issue, judge }]（judge.verdict === 'missing' の物）。state: { reopened: { id: { at, ... } } }
// 返り値: { reopen: [issue], again: [issue], held: [issue] }
//   reopen: 今回開き直す（初めて・上限の内）。again: 前に開き直したのにまた証拠なしで done（2 回目は開き直さず人に見せる）。held: 上限で次の回へ
export function planRun({ found = [], state = {}, now, limits = LIMITS }) {
  const reopened = state.reopened || {};
  const today = jstDay(now);
  let usedToday = Object.values(reopened).filter(r => r && Number.isFinite(Date.parse(r.at)) && jstDay(Date.parse(r.at)) === today).length;
  const out = { reopen: [], again: [], held: [] };
  for (const f of found) {
    const id = f.issue.id;
    if (reopened[id]) { out.again.push(f); continue; }
    if (out.reopen.length >= limits.maxReopenPerRun || usedToday >= limits.maxReopenPerDay) { out.held.push(f); continue; }
    out.reopen.push(f); usedToday++;
  }
  return out;
}

// 開き直した課題の今の様子から、記録の片付き（resolved）を決める。issue: 今の課題（読めなければ null）・judge: 今の判定
//   'open'（担当がやっている）・'again'（また証拠なしで done）・'resolved'（証拠が付いた・取り下げ・blocked で送れていない）・'gone'（消えた）
export function followUp({ issue, judge }) {
  if (!issue) return 'gone';
  if (issue.status === 'cancelled' || issue.status === 'blocked') return 'resolved';
  if (issue.status === 'done') return judge?.verdict === 'missing' ? 'again' : 'resolved';
  return 'open';
}

// 受信箱の止まりのお知らせの行（mobile の what=watch・public/plugins/mobile/src/stopped.mjs の watchRowsOf の形）
// records: 開き直した記録 { id, identifier, title, companyId, at, state: 'open'|'again' }
// 行にするのは 2 回目（again）だけ。担当に戻して担当がやっている間（open）は人のやる事が無いので行にしない
// （行は受信箱の「止まっています」のお知らせになり、新しい key ごとに鳴る。戻すたびに鳴らさない）。open の数は heartbeat とログに出す
export function watchRows(records, limits = LIMITS) {
  const companies = {};
  const list = [...records].filter(r => r && r.state === 'again').sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const r of list) {
    const rows = (companies[r.companyId] ||= []);
    if (rows.length >= limits.rowsPerCompany) { rows.extra = (rows.extra || 0) + 1; continue; }
    const id = /^[A-Za-z0-9._:-]{1,80}$/.test(String(r.identifier || '')) ? r.identifier : String(r.id || '').slice(0, 8);
    const title = String(r.title || '').replace(/\s+/g, ' ').slice(0, 40);
    rows.push({ key: `send-proof.again.${id}`, label: `送った証拠の無い完了（2 回目）${id}`, gist: `「${title}」は、担当に戻した後もまた証拠の無いまま done になりました。本当に送ったかを人が確かめてください。`, since: r.at, tried: `${jstClock(Date.parse(r.at))} に担当に戻した（1 回だけ）`, fix: '相手に届いたかを確かめ、送ったなら課題に「送った証拠: …」を書く。送っていないなら課題を開き直して担当に頼むか、自分で送る' });
  }
  for (const [co, rows] of Object.entries(companies)) {
    if (rows.extra) { const last = rows[rows.length - 1]; last.gist = `${last.gist}（ほか ${rows.extra} 件）`.slice(0, 200); }
    companies[co] = rows.map(({ extra: _e, ...r }) => r);
  }
  return companies;
}

// 片付いた記録のうち、覚えておく期間を過ぎた物を消す（開き直しの 1 回だけの覚えは keepDays の間だけ）
export function pruneState(state, now, limits = LIMITS) {
  const reopened = {};
  for (const [id, r] of Object.entries(state?.reopened || {})) {
    const at = Date.parse(r?.at || '');
    if (r?.state === 'resolved' && Number.isFinite(at) && now - at > limits.keepDays * D) continue;
    reopened[id] = r;
  }
  return { ...(state || {}), reopened };
}

// done の一覧を読む時刻（決まりの時刻と lookbackDays の遅い方）
export const listSince = (now, limits = LIMITS, since = RULE_SINCE) => new Date(Math.max(since, now - limits.lookbackDays * D)).toISOString();
