import { schedule, answerRetry } from '../../defaults.mjs';
// 判断待ちを通知 API へ送り、押された操作を取りに行って本体に反映する。
// - 送る: 承認（approval.created の出来事と 30 秒ごと）・課題ごとの判断カード（30 秒ごと）・会社ごとの判断（key がある人の分だけ・30 秒ごと）・件カード（件の形で書かれた確認待ちの課題・key がある人の分だけ）
// - 消す: 片付いた件（2 回続けて見えなかった件）・宛先から外れた人の card
// - 初めて入れる回は受信箱に入れるだけで push しない（push は入れた後に新しく出た件から）
// - 反映する: 片付いていない card がある間（と最後の card が片付いた後の 1 回）だけ 15 秒ごとに取りに行き、許可の一覧 1〜6 を全部満たすものだけ
// - card の id は `<種類>:<会社の id>:<件の id>`。同じ通知 API のキーをほかの会社と使っても、自分の会社の分の操作だけを扱う
// - 会社ごとの判断の key: 結びついた本人が承認して出す（CLI のログインの依頼）・持ち主を確かめる・期限の 7 日前に入れ替える・外れたら失効させる。
//   key の無い人には、その人の受信箱にだけ「承認が要ります」のお知らせ（押す操作なし・push しない）を置く
// 状態は plugin の状態（会社ごと・namespace mobile）に置く。key・通知 API のキーはログ・戻り値に出さない。
import { createHash } from 'node:crypto';
import { decideApproval } from './approval-decide.mjs';
import { approvalToCard, decisionToCard, interactionToCard, caseToCard, CASE_ACTIONS, casePickLabel, keyNoticeCard, reportCard, reportDigestCard, stuckDigestCard, fixCard, checkboxAnswerOf, QUESTION_OTHER, QUESTION_SYNTH_ANSWERS, QUESTIONS_ACTION, questionsAnswerOf, questionLinkCard, verdictsCard, unresolvedItemsOf, VERDICTS_ACTION, VERDICT_PICK, laterKeyOf, mineCard, MINE_STATUSES, DEFAULT_SEND_KEYS, decorate, conclusionOf, isCommonAction, AIO, jstDay, ensureClosable } from './cards.mjs';
import { briefOf, deadlineRefOf, splitPrompt } from './brief.mjs';
import { stoppedRows, stoppedVisible, stoppedCard, talkDownOf, watchRowsOf, watchVisible, watchPushOf, watchStoppedCard, stoppedFixPlan, stoppedFixIssue, STOPPED_FIX_ORIGIN } from './stopped.mjs';
import { pickCase, headingTable, pickComment } from '../../board/src/case-lib.mjs';
import { DICT } from '../../office/src/i18n.mjs';
import { KEY_TTL_MS } from './host-auth-client.mjs';
import { delegatesOf, talkAgentOf } from './board-sync.mjs';
import { judgeStage, applyMark, JUDGE_EVENTS, answeredElsewhere } from './judge-stage.mjs';
import { openAi, applyAdd, JUDGE_ORIGIN, AI_EVENT } from './ai-judge.mjs';
import { CHAT_ORIGIN_KIND } from './chat.mjs';
import { outsideItemToCard, oqCardId, metaOf as oqMetaOf, answerOf as oqAnswerOf, resultOutcome as oqResultOutcome, itemsOfSnapshot, returnsOfSnapshot, RESULTS as OQ_RESULTS, OQ_EVENTS, UNSURE_REASON as OQ_UNSURE_REASON } from './outside-questions.mjs';

export const ACTION_TTL_MS = 24 * 60 * 60 * 1000;
const USED_KEEP_MS = 2 * ACTION_TTL_MS;
function retryTime(header, count, at) {
  const value = String(header ?? '').trim();
  const fallback = at + answerRetry.waitMs * 2 ** (count - 1);
  const after = /^\d+$/.test(value) ? at + Math.min(Number(value) * 1000, ACTION_TTL_MS) : Date.parse(value);
  return Number.isFinite(after) ? Math.max(fallback, after) : fallback;
}
// 本体が決まった時刻に担当を起こす課題（executionPolicy.monitor）で、その時刻がまだ来ていない物か
export const waitsForClock = (is, at) => { const t = new Date(is?.monitorNextCheckAt ?? NaN).getTime(); return Number.isFinite(t) && t > at; };
const OPEN_ISSUE_STATUSES = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked'];
// 開いた課題を状態ごとに読む一覧の、1 回で読む上限の件数（受信箱の見回り・件を押した時の同じ定期実行の回・0.16.1）。
// 本体の plugin の口は offset を 2 回掛ける（SQL の offset の後に rows.slice(offset, offset + limit)・2026.1001.0）ので、
// offset で頁を読むと 2 頁目から空になる。頁に分けず、1 回の大きな limit で読み、上限に届いた時は warn を出す
const OPEN_LIST_LIMIT = 2000;
// 親子（2026-12-22 持ち主「子の作業が動いているのに親を聞き直した」）: 子の課題が動いている間は、親の課題の問い・判断・件を受信箱に出さない。
// 「動いている子」は、閉じていない子（OPEN_ISSUE_STATUSES のどれか）のうち、AI の担当が付いた todo・in_progress だけ（AI が進めている・これから拾う）。
// blocked・in_review・backlog の子は数えない: 子が持ち主の答えか親の決めを待っているかもしれず、隠すと誰も動かない（保守的に出す）。人の担当の子も数えない
const CHILD_MOVING_STATUSES = new Set(['todo', 'in_progress']);
// 子が動いていても隠さない: 期限（card の deadline）が 24 時間以内の物（隠したまま切れるのを防ぐ）
const PARENT_HIDE_SOON_MS = 24 * 60 * 60 * 1000;
const PARENT_HIDE_KINDS = new Set(['interaction', 'decision', 'case', 'approval']);
// 子が動いていると数えるのは、子の更新時刻がこの時間の内の物だけ（todo のまま起こされずに止まった子が、親の問いを持ち主に永久に届けなくするのを防ぐ）
// 持ち主の返事（コメント）で古い問いが終わった課題か。終わってから OWNER_REPLY_MS の間に出し直したカードは、持ち主が待っているので、
// 確かめの束の待ち（既定 15 分）を待たずに読む（ai-judge.mjs の ownerWaiting・0.23.5）。担当や script が取り下げただけの問いは数えない。
// 終わった理由の置き場は、質問（ask_user_questions）が expirationReason・確認（request_confirmation）が outcome
export const OWNER_REPLY_MS = 60 * 60 * 1000;
export const ownerJustReplied = (interactions, at) => (Array.isArray(interactions) ? interactions : []).some(i => {
  if (i?.status !== 'expired' || ![i.result?.expirationReason, i.result?.outcome].includes('superseded_by_comment') || !i.resolvedByUserId) return false;
  const t = new Date(i.resolvedAt ?? NaN).getTime();
  return Number.isFinite(t) && at - t >= 0 && at - t <= OWNER_REPLY_MS;
});
export const CHILD_FRESH_MS = 24 * 60 * 60 * 1000;
// 担当の AI が止まっている状態（ensureAgent と同じ: 辞めた・承認待ち・一時停止）
const CHILD_AGENT_DOWN = new Set(['terminated', 'pending_approval', 'paused']);
// 動いている子を持つ課題の id（issues: 読めた開いている課題）。
// nowMs: 今の時刻（子の更新時刻が CHILD_FRESH_MS の内でなければ数えない・更新時刻の無い子も数えない）。
// agents: 会社の担当の一覧（読めた回だけ）。読めた回は、担当が一覧に居て止まっていない子だけを数える。
// waiting: 持ち主の答えを待っている課題の id（承認の中身に書かれた課題など）。その子は動いていない扱い
export function parentsWithMovingChildren(issues, { nowMs = Date.now(), agents = null, waiting = null } = {}) {
  const out = new Set();
  const list = Array.isArray(agents) ? agents : null;
  for (const c of Array.isArray(issues) ? issues : []) {
    if (!c || c.parentId == null || !CHILD_MOVING_STATUSES.has(c.status) || !c.assigneeAgentId) continue;
    if (String(c.parentId) === String(c.id)) continue;
    const t = Date.parse(isoOf(c.updatedAt));
    if (!(Number.isFinite(t) && nowMs - t <= CHILD_FRESH_MS)) continue;
    if (list && !list.some(a => a?.id === c.assigneeAgentId && !CHILD_AGENT_DOWN.has(a.status))) continue;
    if (waiting && waiting.has(String(c.id))) continue;
    out.add(String(c.parentId));
  }
  return out;
}
// 受信箱から外す項目か（親の課題の問い・判断・件・承認で、子が動いていて、期限が 24 時間より先か無い物）。
// issueIds: 項目が結び付く課題の id（既定は it.issueId。承認は中身に書かれた課題・inApprovalOf）。全部が動いている子を持つ親の時だけ外す
export function hiddenForMovingChild(it, moving, nowMs, issueIds = it?.issueId ? [it.issueId] : []) {
  if (!it || !PARENT_HIDE_KINDS.has(it.kind) || !issueIds.length || !issueIds.every(id => moving.has(String(id)))) return false;
  const dl = Date.parse(it.card?.deadline || '');
  return !(Number.isFinite(dl) && dl - nowMs <= PARENT_HIDE_SOON_MS);
}
const NS = 'mobile';
export const RENEW_BEFORE_MS = 7 * 24 * 60 * 60 * 1000; // 期限の 7 日前に入れ替える
const DAY_MS = 24 * 60 * 60 * 1000;
const VERDICTS_LATER_KEEP_MS = 30 * DAY_MS; // 「あとで」の覚えは 30 日で捨てる（片付いた依頼の覚えを溜めない）
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
// 読めないと card を消さない種類（notice は plugin が自分で決めるので、毎回確か）
const READ_KINDS = ['approval', 'interaction', 'decision'];
// 件カード: 1 回の同期でコメントを読み直す課題の数・「件なし」と覚えた課題を読み直す間隔（担当のコメントで更新時刻が動かない場合に備える）
export const CASE_READS_MAX = 30;
export const CASE_RECHECK_MS = 60 * 60 * 1000;
// 判断の前提（brief.mjs）: 作る種類・1 回に読む課題の数・読み直す間隔
const BRIEF_KINDS = new Set(['interaction', 'decision', 'case']);
export const BRIEF_READS_MAX = 20;
export const BRIEF_RECHECK_MS = 60 * 60 * 1000;
// 課題の判断カードの問いの文（前提の「決めてほしい事」）。質問は 1 つ目の問い、確認は prompt
// 受信箱の出どころ（アプリとの約束の origin）: お知らせ・報告・止まりは report、外の質問は付けない（アプリが card の id で推し量る）、それ以外は secretary
const REPORT_KINDS = new Set(['notice', 'stopped', 'report', 'report-digest', 'stuck-digest', 'fix']);
const originOfItem = it => (it.kind === 'oq' ? null : REPORT_KINDS.has(it.kind) ? 'report' : 'secretary');
const askOfInteraction = i => { const p = i?.payload && typeof i.payload === 'object' ? i.payload : {}; const q = Array.isArray(p.questions) ? p.questions[0] : null; return String((i?.kind === 'ask_user_questions' ? q?.prompt : p.prompt) || i?.title || '').slice(0, 4000); };
const CASE_TABLE = headingTable(DICT);
// 押した時に残す一言（タスクボードの同じボタンと同じ文。図書室の「件の判断」がこの文で拾う・ops/rag/case-record.mjs）
const CASE_GO_COMMENT = DICT.ja.case_go_comment;
const CASE_DROP_COMMENT = DICT.ja.desk_drop_comment;
// 担当が書いた選択肢を押した時に残す一言（{label} = 選択肢の名前）。担当はこの文で、選ばれた選択肢を知る
const CASE_PICK_COMMENT = DICT.ja.case_pick_comment;
const isoOf = v => { if (v instanceof Date) return v.toISOString(); const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
// 件の形を読む（コメントの時刻を ISO の文字にそろえてから。本体は Date で返すことがある）
const caseOf = (issue, comments) => {
  const k = pickCase(issue, (Array.isArray(comments) ? comments : []).map(c => ({ ...c, createdAt: isoOf(c?.createdAt) })), CASE_TABLE);
  return k ? { commentId: k.commentId || null, summary: k.summary || '', ask: k.ask || '', options: k.options || '', rec: k.rec || '', why: k.why || '', evidence: k.evidence || '' } : null;
};

const sortKeys = v => (Array.isArray(v) ? v.map(sortKeys) : v instanceof Date ? v.toISOString() : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v);
// card の版: 送った中身の hash（見た後で本文が変わった件には反映しない）
export const cardVersion = card => createHash('sha256').update(JSON.stringify(sortKeys(card))).digest('hex').slice(0, 32);
// 件カードの id は `interaction:<会社>:case.<課題の id>`。通知 API が受け付ける id の頭は approval・interaction・decision の 3 つだけ（ELN Platform の notify の MOBILE_CARD_KINDS）なので、
// 判断カードの頭を借り、plugin の中でだけ種類（case）を見分ける。本体の interaction の id は uuid で、`case.` では始まらない
// key の無い人へのお知らせ（notice）も同じ理由で、`interaction:<会社>:notice.<user の id>` にする（`notice:` で始めると 400 で断られ、1 枚も届いていなかった）
// 通知の報告（report）と朝のまとめ（report-digest）も同じ（範囲 docs/review/2026-11-28-alert-report-inbox-scope.md の 6）
// 項目ごとの可否をまとめた card（verdicts）と「あなたの番」のお知らせ（mine）も同じ（0.10.5）
// 止まっている問いの一覧（stuck-digest・`interaction:<会社>:stuck-digest.<日>.<user の id>`）も同じ（0.14.0）
// 担当に戻せなかった問いの「直してほしい」カード（fix・`interaction:<会社>:fix.<元の hash>.<user の id>`）も同じ（0.16.0）
const INNER_KINDS = new Set(['case', 'notice', 'stopped', 'report', 'report-digest', 'stuck-digest', 'fix', 'oq', 'verdicts', 'mine']);
export const cardKeyOf = (kind, companyId, id) => (INNER_KINDS.has(kind) ? `interaction:${companyId}:${kind}.${id}` : `${kind}:${companyId}:${id}`);
// card の id から plugin の中の種類を取り出す
export const kindOfCardKey = key => { const m = String(key).match(/^interaction:[^:]+:(case|notice|stopped|report-digest|report|stuck-digest|fix|oq|verdicts|mine)\./); return m ? m[1] : String(key).split(':')[0]; };
// 種類のまとめの id（題・担当などの値から作る・同じ種類なら回が変わっても同じ id）
const groupIdOf = (...parts) => createHash('sha256').update(parts.map(p => String(p ?? '')).join('\n')).digest('hex').slice(0, 16);
// 項目ごとの可否の依頼の種類: 依頼を作った担当（無ければ課題の担当）・題の終わりの括弧（「(毎時・5 件)」など）を除いた題・宛先の人
export const titleStemOf = title => String(title || '').replace(/\s+/g, ' ').trim().replace(/\s*[（(][^（）()]*[）)]\s*$/, '').trim();
export function verdictGroupOf(issue, i) {
  const agent = i?.createdByAgentId || issue?.assigneeAgentId || '';
  const label = titleStemOf(issue?.title) || titleStemOf(i?.title) || '項目の確認';
  const addressee = i?.addresseeUserId || null;
  return { id: groupIdOf('verdicts', agent, label, addressee || ''), label, addressee };
}
// 「あなたの番」の種類: 題の頭が決まった語（MINE_HEADS）の時はその語・それ以外（時刻の「09:30」・URL・「fix(api)」など）は
// 出どころの種類（originKind・決まった語に置き換えられる物だけ）・どちらも無ければ「そのほか」。
// 1 人に出す種類は MINE_KINDS_MAX まで（超えた分は「そのほか」にまとめる・mineCapOf）
export const MINE_HEADS = ['要対応', '確認', '返信', '承認', '依頼', '期限', '通知', '重複'];
export const MINE_OTHER = 'そのほか';
export const MINE_KINDS_MAX = 6;
const ORIGIN_WORD = { routine_execution: '定期の仕事', task_watchdog: '見張り' };
export function mineGroupOf(issue) {
  const m = /^\s*[[【]?([^:：\s\]】]{1,16})[\]】]?\s*[:：]/.exec(String(issue?.title || ''));
  if (m && MINE_HEADS.includes(m[1])) return m[1];
  const k = typeof issue?.originKind === 'string' ? issue.originKind.trim() : '';
  return (k && Object.hasOwn(ORIGIN_WORD, k) && ORIGIN_WORD[k]) || MINE_OTHER;
}
// 種類ごとの件数（{ 種類: 件数 }）から、残す種類の集まりを返す。MINE_KINDS_MAX を超える時は、件数の多い順（同じなら語の順）に
// MINE_KINDS_MAX - 1 種類を残し、残りは「そのほか」にまとめる（「そのほか」を入れて MINE_KINDS_MAX 枚まで）
export function mineCapOf(counts) {
  const labels = Object.keys(counts || {});
  if (labels.length <= MINE_KINDS_MAX) return new Set(labels);
  const named = labels.filter(l => l !== MINE_OTHER).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
  return new Set(named.slice(0, MINE_KINDS_MAX - 1));
}
// 承認の中身に課題の id か番号が書かれているか（SDK に承認と課題を結ぶ口が無いため・件カードと「あなたの番」で同じ照合）
export function inApprovalOf(approvalText, is) {
  const n = String(is?.identifier || '').replace(/[^A-Za-z0-9-]/g, '');
  return (!!is?.id && approvalText.includes(is.id)) || (!!n && new RegExp(`(^|[^A-Za-z0-9-])${n}([^A-Za-z0-9]|$)`).test(approvalText));
}
export const approvalTextOf = approvals => (Array.isArray(approvals) ? approvals : []).map(a => { try { return JSON.stringify(a); } catch { return ''; } }).join('\n');
// 止まっている担当の行は stopped.mjs（範囲 docs/review/2026-12-04-writer-format-scope.md）。試験と古い呼び手のためにここからも出す
export { stoppedRows, STOPPED_PAUSE_DAYS } from './stopped.mjs';
// ---- 通知の報告（範囲 docs/review/2026-11-28-alert-report-inbox-scope.md） ----
// 担当が通知の課題を閉じる時に書く 6 行のコメント（ops/company-report.mjs が書く形）:
//   ## 通知の報告 / 来た物: / した事: / 結果: / 今の状態: <4 語のどれか> / まとまりの鍵:
export const REPORT_HEAD = '## 通知の報告';
export const REPORT_STATES = Object.freeze(['直った', '直らない', '止まったまま', '判断が要る']);
const REPORT_RING = new Set(['直らない', '止まったまま', '判断が要る']);
const REPORT_FIELDS = [['came', '来た物'], ['did', 'した事'], ['result', '結果'], ['state', '今の状態'], ['key', 'まとまりの鍵']];
export const REPORT_LINE_MAX = 300;
export const REPORT_KEYS_MAX = 200; // まとまりの鍵の数の上限（reportState・reportLatest・受信箱の card）
export const REPORT_FIXED_KEEP_MS = 7 * DAY_MS; // 「直った」の報告を受信箱に置く長さ
export const REPORT_STATE_KEEP_MS = 30 * DAY_MS; // reportState を最後に見てから残す長さ
export const REPORT_CHECKS_MAX = 10; // 回ごとに課題が消えたかを確かめる数
export const REPORT_DIGEST_MIN = schedule.digestMinute; // 朝のまとめを作る日本時間（分）
// 保証 9: 書き手が担当（agent）で、6 行の形・状態の 4 語・各行 300 字までに合うコメントだけを報告にする。合わない物は null
export function parseReport(c) {
  if (!c || typeof c !== 'object' || c.authorType !== 'agent' || c.deletedAt || typeof c.body !== 'string') return null;
  const createdAt = isoOf(c.createdAt);
  if (!createdAt || c.id == null) return null;
  const lines = c.body.split('\n').map(l => l.replace(/\r$/, ''));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length !== 1 + REPORT_FIELDS.length || lines[0].trim() !== REPORT_HEAD) return null;
  const out = { commentId: String(c.id), createdAt, agentId: c.authorAgentId ? String(c.authorAgentId) : null };
  for (const [i, [name, label]] of REPORT_FIELDS.entries()) {
    const m = lines[i + 1].match(new RegExp(`^\\s*${label}\\s*[:：]\\s*(.*)$`));
    const v = m ? m[1].trim() : '';
    if (!v || [...v].length > REPORT_LINE_MAX) return null;
    out[name] = v;
  }
  return REPORT_STATES.includes(out.state) ? out : null;
}
// 保証 6: 鳴らすのは、前に見た報告の状態から「鳴らす状態」（直らない・止まったまま・判断が要る）に変わった時だけ。「直った」は鳴らさない
export const reportPush = (prevState, state) => REPORT_RING.has(state) && prevState !== state;
export const reportKeyHash = key => createHash('sha256').update(String(key)).digest('hex').slice(0, 24);
// 鍵の数の上限を超えたら、最後に見た時刻の古い物から消す
const capByLastSeen = (map, max) => {
  const keys = Object.keys(map);
  if (keys.length <= max) return map;
  const keep = new Set(keys.sort((a, b) => (map[b]?.seenAt || 0) - (map[a]?.seenAt || 0)).slice(0, max));
  return Object.fromEntries(Object.entries(map).filter(([k]) => keep.has(k)));
};
// 保証 10: 受信箱に置く報告。「直った」は 7 日で消す。「止まったまま」等は期限なし（鍵の数の上限 200 を超えた時の古い物は除く）
// 戻り値の latest は残す物、items は card（push は reportState の鳴らすのを待つ印）
// 0.17.0（範囲 docs/review/2026-12-10-cards-judgeable-scope.md の G7）: 鳴らす状態の報告は、元の課題が done・cancelled（回ごとの確かめで読んだ issueStatus）なら出さない（覚えは残す）。
// 持ち主の操作を待つ報告（結果の語 REPORT_OWNER_WAIT）には ownerWait を付け、判定の段（card-judge の s）で、押せないお知らせのまま出さずに担当へ戻す
export const REPORT_OWNER_WAIT = /持ち主|あなたの(?:画面|操作|判断)|画面から|アプリから|投稿待ち|操作待ち|判断待ち|送れていない/;
const REPORT_ISSUE_CLOSED = new Set(['done', 'cancelled']);
export function reportItems({ latest = {}, state = {}, nowMs }) {
  const kept = {};
  for (const [key, e] of Object.entries(latest || {})) {
    if (!e || typeof e !== 'object' || !REPORT_STATES.includes(e.state)) continue;
    if (e.state === '直った' && nowMs - Date.parse(e.createdAt || 0) > REPORT_FIXED_KEEP_MS) continue;
    kept[key] = e;
  }
  const next = capByLastSeen(kept, REPORT_KEYS_MAX);
  const items = Object.entries(next)
    .filter(([, e]) => !(REPORT_RING.has(e.state) && REPORT_ISSUE_CLOSED.has(e.issueStatus)))
    .map(([key, e]) => ({ kind: 'report', id: reportKeyHash(key), reportKey: key, sourceCommentId: e.commentId, issueId: e.issueId || null, state: e.state, push: !!state?.[key]?.pending,
      ...(REPORT_RING.has(e.state) && REPORT_OWNER_WAIT.test(String(e.result || '')) ? { ownerWait: true } : {}), card: reportCard({ ...e, key }) }));
  return { latest: next, items };
}
// 同じ課題に答えを待つ問い（判断・確認・質問・承認・件）が出ている回は、鳴らす状態の報告を外す（押せる方のカードで足りる・G7）
const ASK_KINDS = new Set(['decision', 'interaction', 'approval', 'case', 'verdicts']);
// 承認の項目には issueId が無い（SDK に承認と課題を結ぶ口が無い）ので、件カードと「あなたの番」と同じに、承認の中身に課題の id か番号が書かれているかで結ぶ（inApprovalOf）。
// issueOf(id): 読んだ開いている課題（番号を引く・無ければ id だけで見る）。項目ごとの可否は issueIds（複数の課題）で結ぶ（codex の 12-10 の P2）
export function reportsBeside(reports, items, { issueOf = null } = {}) {
  const asks = (items || []).filter(it => it && ASK_KINDS.has(it.kind));
  const asked = new Set(asks.flatMap(it => [it.issueId, ...(Array.isArray(it.issueIds) ? it.issueIds : [])]).filter(Boolean).map(String));
  const approvalText = approvalTextOf(asks.filter(it => it.kind === 'approval').map(it => it.approval));
  const inAsk = id => asked.has(String(id)) || (!!approvalText && inApprovalOf(approvalText, (issueOf && issueOf(String(id))) || { id: String(id) }));
  return (reports || []).filter(r => !(r.kind === 'report' && REPORT_RING.has(r.state) && r.issueId && inAsk(r.issueId)));
}
// reportState の片付け: 最後に見てから 30 日で消し、鍵の数が 200 を超えたら古い物から消す
export function pruneReportState(state = {}, nowMs) {
  const kept = Object.fromEntries(Object.entries(state || {}).filter(([, v]) => v && typeof v === 'object' && nowMs - (v.seenAt || 0) <= REPORT_STATE_KEEP_MS));
  return capByLastSeen(kept, REPORT_KEYS_MAX);
}
const jstMinutes = ms => { const d = new Date(ms + schedule.jstOffsetMs); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
// 保証 7: 朝のまとめ。日本時間 8:30 の後の最初の回に、前のまとめから後に「直った」を見た数を 1 つにし、その日のうちに 1 回だけ鳴らす。0 なら出さない。
// その日の残りの回（と次のまとめまで）は同じ card を鳴らさずに出し続ける（出さないと 2 回で消えるため）
export function digestItem({ state = {}, digest = {}, nowMs }) {
  const today = jstDay(nowMs);
  const d = digest && typeof digest === 'object' ? digest : {};
  let next = d, push = false;
  if (jstMinutes(nowMs) >= REPORT_DIGEST_MIN && d.pushedDay !== today) {
    const since = Number(d.lastAt) || 0;
    const count = Object.values(state || {}).filter(v => Number(v?.fixedAt) > since).length;
    next = { lastAt: nowMs, pushedDay: today, day: today, count };
    push = count > 0;
  }
  const item = next.day && next.count > 0 ? { kind: 'report-digest', id: next.day, push, card: reportDigestCard({ day: next.day, count: next.count }) } : null;
  return { item, digest: next };
}
// 止まっている問いの一覧（持ち主の裁定 2026-12-04「出さず 1 日 1 回の一覧に」・範囲 docs/review/2026-12-04-stuck-digest-scope.md）:
// 朝のまとめと同じ時刻（日本時間 8:30 の後の最初の回）に、判定の段が「直らない」で止めているカード（stuck）を、受け取るはずだった人ごとに 1 枚にする。
// 作るのは日本時間の日ごとに 1 回（state.day）。その日の残りの回は同じ中身を鳴らさずに出し続ける（版を変えない＝既読にした物が戻らない・出さないと 2 回で消える）。
// 0 件の人・0 件の日は出さない。判定の段が落ちた回（stuck が null）は作らず、次の回に作る。
// userOf(row) → その行のカードを受け取るはずだった人（user の id）の一覧
// 0.16.0（持ち主の指摘 2026-12-07「12 件が 1 つのカードになっている・まとまったり残ったりしない仕組みに」）: 行は回ごとに今の stuck から作り直し、
// stuck でなくなった行（答えた・片付いた・置き換え済みになった）はその回に落とす。鳴らすのは今までどおり日本時間 8:30 の後に 1 日 1 回（人ごと）。
// 行の「止めてから」の時間は、その日の一覧を作った時刻（state.at）で数える（毎時版が変わって既読が戻らないように）。中身が変わらない回は版を変えない
export function stuckDigestPlan({ state = {}, stuck = null, nowMs, userOf = () => [] }) {
  const today = jstDay(nowMs);
  const after = jstMinutes(nowMs) >= REPORT_DIGEST_MIN;
  const s = state && typeof state === 'object' ? state : {};
  let next = s, fresh = false;
  // 新しい日の一覧は 8:30 の後に始める。それまでは前の日の一覧の行を今の stuck に合わせて直す（鳴らさない）
  if (Array.isArray(stuck) && (s.day || after)) {
    const newDay = after && s.day !== today;
    const at = newDay ? nowMs : Number(s.at) || nowMs;
    const users = {};
    for (const row of [...stuck].sort((a, b) => (a.since || 0) - (b.since || 0))) {
      const line = { key: row.key, title: row.title || '', identifier: row.identifier || null, lack: row.lack || '', returns: Number(row.returns) || 0, hours: Math.max(0, Math.floor((at - (row.since || at)) / 3600000)) };
      for (const u of new Set(userOf(row))) (users[u] = users[u] || []).push(line);
    }
    // pushed: その日に届けて鳴らし終えた人。送りが落ちた人だけ、次の回に鳴らし直す（送れた人はその日は鳴らし直さない）
    const cand = { day: newDay ? today : s.day, at, users, pushed: newDay ? {} : (s.pushed && typeof s.pushed === 'object' ? s.pushed : {}) };
    if (newDay || JSON.stringify(cand.users) !== JSON.stringify(s.users || {})) { next = cand; fresh = true; }
  }
  const pushed = next.pushed && typeof next.pushed === 'object' ? next.pushed : {};
  // 鳴らすのは、その日の一覧（8:30 の後に作った日）だけ。前の日の一覧を直した回・夜中に行が増えた回は鳴らさない
  const ringDay = next.day === today && after;
  const items = next.day ? Object.entries(next.users || {}).filter(([, rows]) => Array.isArray(rows) && rows.length).map(([user, rows]) => ({ kind: 'stuck-digest', id: `${next.day}.${user}`, user, push: ringDay && !pushed[user], card: stuckDigestCard({ day: next.day, at: next.at, rows }) })) : [];
  return { items, state: next, fresh };
}
// 差し戻しで担当を起こせなかった元（judge-stage.mjs の unreachable）を、受け取るはずだった人ごとに「直してほしい」カードにする（元ごとに 1 枚・0.16.0）。
// id は元から作るので、同じ止まりで重ねない（入れた後に新しく出た時だけ鳴らす）。起こせるようになって差し戻しが届いた回に消える
export const fixIdOf = rootId => createHash('sha256').update(String(rootId)).digest('hex').slice(0, 16);
export function fixPlan({ unreachable = null, userOf = () => [], hrefOf = () => null }) {
  if (!Array.isArray(unreachable)) return null;
  const items = [];
  for (const u of unreachable) {
    const users = new Set((u.its || []).flatMap(it => userOf(it)));
    for (const user of users) items.push({ kind: 'fix', id: `${fixIdOf(u.rootId)}.${user}`, user, issueId: u.issueId || null, card: fixCard({ ...u, href: hrefOf(u) }) });
  }
  return items;
}
// 一覧を送った後: 送れた人を pushed に入れた state を返す（変わらなければ同じ物）
export function stuckDigestDelivered(state, items, failed = () => false) {
  const done = items.filter(it => it.push && !failed(it)).map(it => it.user);
  if (!done.length) return state;
  return { ...state, pushed: { ...(state.pushed || {}), ...Object.fromEntries(done.map(u => [u, true])) } };
}

// card の id から会社の id を取り出す（形が違えば null）
export const companyOfCardKey = cardId => {
  const m = typeof cardId === 'string' ? cardId.match(/^(approval|interaction|decision|notice):([^:]+):./) : null;
  return m ? m[2] : null;
};
// ---- 持ち主の答えで、押せないお知らせを取り下げる（0.21.0・README の「持ち主の答えでお知らせを取り下げる」） ----
// 持ち主が受信箱の外（AI との対話など）で「閉じる」と答えたお知らせを、持ち主の鍵で呼ぶ口（POST /v1/dismiss）で消す。
// 消してよいのは押す口の無いお知らせの種類だけ。問い・判断・承認・件・外の質問は、答えを元の口で返す（ここでは消さない）
export const DISMISSABLE_KINDS = Object.freeze(['notice', 'stopped', 'report', 'report-digest', 'stuck-digest', 'fix', 'mine', 'verdicts']);
export const DISMISSED_MAX = 500; // 取り下げた印（key → その時の版）の数の上限
export const DISMISS_LOG_MAX = 200; // 取り下げた記録の数の上限
export const DISMISS_KEEP_MS = 90 * DAY_MS; // 印と記録を残す長さ
export const DISMISS_REASON_MAX = 200;
// 呼び手が渡す key を、この会社の card の key にする。形は 3 つ: 全部の key（interaction:<会社>:report.<hash>）・短い形（report.<hash>）・報告のまとまりの鍵（reportKey）
export function dismissKeyOf(companyId, { key, reportKey } = {}) {
  if (typeof reportKey === 'string' && reportKey.trim()) return cardKeyOf('report', companyId, reportKeyHash(reportKey.trim()));
  const k = typeof key === 'string' ? key.trim() : '';
  if (!k || k.length > 400) return null;
  const full = /^(approval|interaction|decision):/.test(k) ? k : /^[a-z-]+\.[^:]+$/.test(k) ? `interaction:${companyId}:${k}` : null;
  return full && companyOfCardKey(full) === companyId ? full : null;
}
// 印の新しさ: 取り下げた時（at）か、同じ版がまだ出ようとしていた最後の回（seenAt）の新しい方。今も出ようとしている印は古くならない
const markFresh = v => Math.max(Number(v?.at) || 0, Number(v?.seenAt) || 0);
// 印と記録の掃除: 古い物（DISMISS_KEEP_MS）を消し、数の上限を超えたら古い物から消す。記録は新しい順
export function pruneDismissed({ dismissed = {}, log = [], nowMs }) {
  const kept = Object.entries(dismissed || {}).filter(([, v]) => v && typeof v === 'object' && nowMs - markFresh(v) <= DISMISS_KEEP_MS)
    .sort(([, a], [, b]) => markFresh(b) - markFresh(a)).slice(0, DISMISSED_MAX);
  const lg = (Array.isArray(log) ? log : []).filter(e => e && nowMs - (Date.parse(e.at || 0) || 0) <= DISMISS_KEEP_MS)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, DISMISS_LOG_MAX);
  return { dismissed: Object.fromEntries(kept), log: lg };
}
// ---- 消せなかったカード（通知 API の削除が落ちた送り先）。送った記録から外した後も、消えるまで毎回の sync でやり直す（0.21.0） ----
// 形: { [card の key]: { [bindingId]: 最初に落ちた時刻 } }。消えた・404/410（もう無い）・同じ key を新しく送れた送り先は外す
export const UNDELETED_KEEP_MS = 7 * DAY_MS; // これより長く消せない送り先は諦める（結びつけが壊れた等）
export const UNDELETED_MAX = 500; // 残す key の数の上限（古い物から外す）
export function pruneUndeleted(undeleted = {}, nowMs) {
  const rows = Object.entries(undeleted || {}).map(([key, bids]) => [key, Object.fromEntries(Object.entries(bids || {}).filter(([, at]) => nowMs - (Number(at) || 0) <= UNDELETED_KEEP_MS))])
    .filter(([, bids]) => Object.keys(bids).length)
    .sort(([, a], [, b]) => Math.max(...Object.values(b)) - Math.max(...Object.values(a))).slice(0, UNDELETED_MAX);
  return Object.fromEntries(rows);
}
// 送り先ごとの版 { bindingId: version }（前の形 recipients: [bindingId] と version は読み替える）
const recipsOf = s => (Array.isArray(s?.recipients) ? Object.fromEntries(s.recipients.map(b => [b, s.version])) : { ...(s?.recipients || {}) });
// 片付いたとみなすまでに続けて見えなかった回数（課題は状態ごと・offset で読むので、並びが変わると 1 回取りこぼすことがある）
export const MISSES_TO_RESOLVE = 2;
export const REFRESHING_MS = 60 * 60 * 1000; // 「最新にしています」を出しておく長さ
const BASES_KEEP = 16; // 送る版 → 元の版 の対応を持つ数（card ごと）

const BIND_TTL_MS = 10 * 60 * 1000; // code の寿命（通知 API 側と同じ 10 分）
// 外の質問の口（outside-questions.mjs・README.md）:
// outsideFor(companyId): 受け付ける出どころ { sources: { <plugin の id>: { members: [本体の user id], label } } } か null（worker.mjs が設定から作る）
// emitEvent(name, companyId, payload): この plugin の出来事を出す（本体が `plugin.<この plugin の id>.<name>` にする）
export const OQ_STALE_MS = 5 * 60 * 1000; // 出どころの質問の一覧がこれより古ければ、読めなかった回と同じに扱う（足さず消さない）
export const OQ_WAIT_MS = 3 * 60 * 1000; // 答えを渡してから出どころの結果を待つ長さ（過ぎたら「今は送れない」で返す・card は残す）
export const OQ_RESEND_MS = 30 * 1000; // 結果が来ない間、同じ答え（同じ answerId）を出し直す間隔（出どころは answerId で二重を止める）
export const OQ_HIDE_MS = 15 * 60 * 1000; // 答えが済んだ質問を、出どころの一覧が遅れて残していても出さない長さ
// 待ちの答え（oqPending）・届いた結果（oqResults）・見た質問（oqSeen）を覚えておく長さ。押してから 24 時間（ACTION_TTL_MS）を過ぎた操作は期限切れで断るので、待ちを捨てても二重に渡らない
export const OQ_KEEP_MS = ACTION_TTL_MS;
// 出どころが「送れたか分からない」（unknown）と返した質問の card に出す状態の行（出どころの名前は設定の label。無ければ「元」）。
// card は残す（出どころの一覧に残っていれば押し直せる・押し直しは新しい答え）。OQ_KEEP_MS か、次の答えの結果で消す
export const unsureText = label => { const l = String(label || '').trim(); return `送れたか分かりません。${l ? `${l} の` : '元の'}画面で確かめてください`; };
export const OQ_RETRY_MS = 10 * 60 * 1000; // 一覧が古い・設定が読めない間に、押された操作を返さずにやり直す長さ（過ぎたら「今は送れない」で返す）
export function createRelay({ work, ensureReply = null, ctx, notifyFor, decisionsFor = async () => null, hostAuthFor = async () => null, pageUrlFor = async () => null, now = Date.now, sendKeysFor = async () => DEFAULT_SEND_KEYS, outsideFor = async () => null, emitEvent = async () => {}, issueUrlFor = async () => null, briefReadsMax = BRIEF_READS_MAX, judgeCards = true, judgeFor = async () => null, talkFor = async () => null, sendRulesFor = async () => null }) {
  const st = {
    get: async (companyId, key, dflt) => (await ctx.state.get({ scopeKind: 'company', scopeId: companyId, namespace: NS, stateKey: key })) ?? dflt,
    set: (companyId, key, v) => ctx.state.set({ scopeKind: 'company', scopeId: companyId, namespace: NS, stateKey: key }, v),
  };
  const warn = (msg, meta) => { try { ctx.logger?.warn?.(msg, meta); } catch { /* ログが出せなくても止めない */ } };
  // 会社ごとに 1 本ずつ順に回す（出来事と定期の処理が重ならないように）
  const locks = new Map();
  const serial = (companyId, fn) => { const p = (locks.get(companyId) || Promise.resolve()).then(fn, fn); locks.set(companyId, p.catch(() => {})); return p; };

  const isAdmin = role => role === 'owner' || role === 'admin';
  const validKey = (keys, userId) => { const k = keys[userId]; return k && k.key && (!k.expiresAt || Date.parse(k.expiresAt) > now()) ? k : null; };

  async function activeMembers(companyId) {
    const list = await ctx.access.members.list({ companyId });
    const m = new Map();
    for (const x of list) if (x.principalType === 'user' && x.status === 'active') m.set(x.principalId, x.membershipRole || null);
    return m;
  }

  // 課題に担当の AI を確かにする（差し戻し・件の「推奨で進める」・担当の選択肢の前・0.16.0・範囲 docs/review/2026-12-07-stuck-not-pile-scope.md）。
  // 本体の起こし（requestWakeup）は担当の AI が居ない課題では断られ、件を未着手に戻しても誰も拾わない（ボードに To Do のまま残る）。
  // 担当の AI が居れば（辞めていなければ）その担当。居なければ、作った担当の順に付け直す:
  //   カードを書いた担当（判断の originAgentId・承認の requestedByAgentId・質問の createdByAgentId = card.requestedBy）→ 課題を作った担当 → 最後にコメントした担当
  //   → 定期実行の担当（routine_execution の課題: plugin から routine は読めないので、同じ routine（originId）の開いた回の担当で代える・siblings）→ 会社の秘書（設定 secretaryId）
  // 付け直す時は人の担当（assigneeUserId）を外す。戻り値 { agentId, reassigned, detail }（付けられなければ agentId は null）
  const AGENT_DOWN = new Set(['terminated', 'pending_approval']);
  async function ensureAgent(companyId, is, { items: its = [], agents = null, siblings = [] } = {}) {
    if (!is?.id) return { agentId: null, detail: '課題が読めません' };
    const list = Array.isArray(agents) ? agents : await Promise.resolve().then(() => ctx.agents?.list?.({ companyId, limit: 500 })).then(a => (Array.isArray(a) ? a : null), () => null);
    const usable = id => typeof id === 'string' && !!id && (!list || list.some(a => a?.id === id && !AGENT_DOWN.has(a.status) && a.status !== 'paused'));
    const cur = is.assigneeAgentId || null;
    if (cur && (!list || list.some(a => a?.id === cur && !AGENT_DOWN.has(a.status)))) return { agentId: cur, reassigned: false };
    const cands = [];
    for (const it of its) { const id = it?.card?.requestedBy?.agentId || it?.approval?.requestedByAgentId || null; if (id) cands.push(id); }
    if (is.createdByAgentId) cands.push(is.createdByAgentId);
    const comments = await Promise.resolve().then(() => ctx.issues.listComments(is.id, companyId)).catch(() => []);
    const byNew = (Array.isArray(comments) ? comments : []).filter(c => c && c.authorAgentId && !c.deletedAt).sort((a, b) => String(isoOf(b.createdAt)).localeCompare(String(isoOf(a.createdAt))));
    for (const c of byNew) cands.push(String(c.authorAgentId));
    if (is.originKind === 'routine_execution' && is.originId) {
      const runs = [...siblings].filter(x => x && x.id !== is.id && x.originKind === is.originKind && x.originId === is.originId && x.assigneeAgentId)
        .sort((a, b) => String(isoOf(b.createdAt)).localeCompare(String(isoOf(a.createdAt))));
      for (const x of runs) cands.push(String(x.assigneeAgentId));
    }
    const sec = await Promise.resolve().then(() => talkFor(companyId)).catch(() => null);
    if (sec) cands.push(sec);
    const pick = cands.find(usable);
    if (!pick) return { agentId: null, detail: cur ? '担当の AI が辞めていて、付け直せる担当が見つかりません' : '課題に担当の AI が居らず、付け直せる担当（作った担当・コメントした担当・秘書）が見つかりません' };
    try { await ctx.issues.update(is.id, { assigneeAgentId: pick, assigneeUserId: null }, companyId); }
    catch (e) { warn('mobile: issue agent could not be assigned', { error: String(e?.message || e).slice(0, 200) }); return { agentId: null, detail: `担当を付け直せませんでした（${String(e?.message || e).slice(0, 120)}）` }; }
    is.assigneeAgentId = pick; is.assigneeUserId = null;
    return { agentId: pick, reassigned: true };
  }

  // 今の判断待ちを集める。読めなかった種類は ok に入れない（読めなかった種類の card は消さない）
  // sure: 無いことが確かな種類（誰も key を持たない会社の判断）。1 回で消す
  async function collect(companyId, keys, activeUsers) {
    const items = []; const ok = new Set(); const sure = new Set();
    const index = { byId: new Map(), byIdent: new Map() }; // 読んだ開いている課題（前提の元の課題を引く）
    const sendKeys = await sendKeysFor(companyId);
    const inReview = []; const pendingApprovals = [];
    try {
      for (const a of await ctx.approvals.list({ companyId, status: 'pending' })) {
        if (a.status !== 'pending') continue;
        pendingApprovals.push(a);
        items.push({ kind: 'approval', id: a.id, approval: a, addressee:a.requestedToUserId || null, card: approvalToCard(a, { sendKeys }) });
      }
      ok.add('approval');
    } catch (e) { warn('mobile: approvals could not be read', { error: String(e?.message || e) }); }
    try {
      const seen = new Set();
      // 質問の答えは本体の口（会社ごとの key）で渡すので、口が無い会社（hostUrl の設定が無い）には質問のカードを送らない（PR #108 のレビュー）
      const canAnswer = !!(await decisionsFor(companyId).catch(() => null));
      const urlBase = await issueUrlFor(companyId).catch(() => null);
      const verdictGroups = new Map();
      const verdictsLater = await st.get(companyId, 'verdictsLater', {});
      // 状態ごとに 1 回の一覧で全部（上限 OPEN_LIST_LIMIT 件）読む（offset の頁は本体の口で 2 頁目から空になる・0.16.1）。
      // 上限に届いた状態がある回は、読めなかった課題のカードを消さないよう「全部読めた」にしない
      let capped = false;
      for (const status of OPEN_ISSUE_STATUSES) {
        const page = await ctx.issues.list({ companyId, status, limit: OPEN_LIST_LIMIT });
        if (page.length >= OPEN_LIST_LIMIT) { capped = true; warn('mobile: open issues were not all read', { status, limit: OPEN_LIST_LIMIT }); }
        for (const is of page) {
          if (seen.has(is.id)) continue; seen.add(is.id);
          index.byId.set(is.id, is);
          if (is.identifier) index.byIdent.set(String(is.identifier), is);
          // 見直しの時刻がまだ先の課題は、その時刻を待っているだけなので件にしない（課題に出した明示の問いは下で今までどおり出す）
          if (status === 'in_review' && !waitsForClock(is, now())) inReview.push(is);
          const interactions = await ctx.issues.listInteractions(is.id, companyId);
          const ownerWaiting = ownerJustReplied(interactions, now());
          for (const i of interactions) {
            // 項目ごとの可否の依頼は、種類ごとに 1 枚にまとめる（下で card にする・0.10.5）
            if (i.status === 'pending' && i.kind === 'request_item_verdicts') {
              if ((i.addresseeAgentId && !i.addresseeUserId) || !unresolvedItemsOf(i).length) continue;
              const g = verdictGroupOf(is, i);
              const grp = verdictGroups.get(g.id) || verdictGroups.set(g.id, { ...g, entries: [] }).get(g.id);
              const ident = String(is.identifier || '').trim();
              grp.entries.push({ issueId: is.id, identifier: ident, interaction: i, href: urlBase && ident ? `${urlBase}/issues/${encodeURIComponent(ident)}` : null });
              continue;
            }
            if (i.status !== 'pending') continue;
            // 担当の AI に宛てた問いは人の受信箱に出さない（0.22.0 から扱う種類だけ。前からの 2 つの種類の動きは変えない）
            if (!['request_confirmation', 'ask_user_questions'].includes(i.kind) && i.addresseeAgentId && !i.addresseeUserId) continue;
            let card = interactionToCard(i);
            // アプリで答えられない形の質問（問いが 5 つ以上など・連問の card は cards.mjs の questionsToCard）と、アプリで扱えない種類の問い
            // （interactionToCard が null）と、答えを渡す口の無い会社の質問は、捨てずに「Paperclip で答える」お知らせにする（受信箱から取りこぼさない・押す操作なし）
            if (!card || (card.question && !canAnswer)) {
              const ident = String(is.identifier || '').trim();
              card = questionLinkCard({ ...i, issueId: i.issueId || is.id }, { identifier: ident, href: urlBase && ident ? `${urlBase}/issues/${encodeURIComponent(ident)}` : null });
            }
            if (!card) continue;
            items.push({ kind: 'interaction', id: i.id, issueId: is.id, card, question: card.question || null, addressee: i.addresseeUserId || card.addressee || null, agentOnly: !!i.addresseeAgentId && !i.addresseeUserId, ask: askOfInteraction(i), ...(ownerWaiting ? { ownerWaiting } : {}) });
          }
        }
      }
      // 項目ごとの可否の依頼を種類ごとに 1 枚にする。並びは作られた順（同じなら id）。押した時に同じ並びで読み直せるよう、覚えに課題と依頼の id を残す
      for (const g of verdictGroups.values()) {
        const t = e => { const x = Date.parse(e.interaction?.createdAt); return Number.isFinite(x) ? x : 0; };
        g.entries.sort((a, b) => t(a) - t(b) || String(a.interaction.id).localeCompare(String(b.interaction.id)));
        const href = g.entries.find(e => e.href)?.href || null;
        const card = verdictsCard({ id: g.id, label: g.label, href, canAnswer, entries: g.entries, later: verdictsLater });
        if (!card) continue;
        const meta = { label: g.label, href, canAnswer, members: g.entries.map(e => ({ issueId: e.issueId, id: e.interaction.id, identifier: e.identifier })) };
        // タスクはページに載った先頭の数件だけでなく、未回答の全項目を照合する。
        const workItems = g.entries.flatMap(e => unresolvedItemsOf(e.interaction).map(x => ({
          ref:{issueId:e.issueId,interactionId:e.interaction.id,itemId:x.id}, text:x.label || x.description || g.label,
        })));
        items.push({ kind: 'verdicts', id: g.id, card, workItems, verdicts: meta, question: card.question || null, addressee: g.addressee, quiet: true, issueIds: g.entries.map(e => e.issueId) });
      }
      // 「話す」の相手: 質問を作った担当でなく課題の担当（board-sync.mjs の talkAgentOf）。期限の見張りの元の課題の担当（briefsFor）がそれより先
      const open = [...index.byId.values()];
      const rel = { routed: delegatesOf(open), anyChild: delegatesOf(open, { routedOnly: false }) };
      for (const it of items) if (it.kind === 'interaction') it.talk = talkAgentOf(index.byId.get(it.issueId), rel);
      if (!capped) { ok.add('interaction'); ok.add('verdicts'); }
    } catch (e) { warn('mobile: interactions could not be read', { error: String(e?.message || e) }); }
    // 会社ごとの判断: 有効な key を持つ人の誰か 1 人の key で読む（読めなければ次の人）
    const dc = await decisionsFor(companyId);
    const holders = [...activeUsers].filter(u => validKey(keys, u));
    let decisionsListed = null; // 開いている判断を読めた回の件数（読めなかった・読まなかった回は null）
    if (dc && holders.length) {
      for (const u of holders) {
        try {
          const list = await dc.listOpen(companyId, keys[u].key);
          decisionsListed = Array.isArray(list) ? list.length : null;
          for (const d of list) items.push({ kind: 'decision', id: d.id, addressee: d.addresseeUserId || null, issueId: d.originIssueId || null, wakes: d.continuationPolicy === 'wake_origin_agent', card: decisionToCard(d), createdAt: d.createdAt, ask: [d.title, d.body].map(x => String(x ?? '').trim()).filter(Boolean).join('\n') });
          ok.add('decision'); break;
        } catch (e) { warn('mobile: decisions could not be read with one key', { status: e?.status ?? null }); }
      }
    } else { ok.add('decision'); sure.add('decision'); } // 誰も key を持たない会社は判断を送らない（送った判断の card も消す）
    // 件カードの読みが落ちても、ほかの 3 種の送りは止めない（その回は件カードを足さず消さない）
    const caseAll = await collectCases(companyId, { items, ok, sure, inReview, pendingApprovals, canMove: !!dc && holders.length > 0 })
      .catch(e => { ok.delete('case'); sure.delete('case'); warn('mobile: case cards could not be collected', { error: String(e?.message || e).slice(0, 200) }); return false; });
    // 子の課題が動いている親の問い・判断・件は出さない（出した card は「見えない」として次の回からの片付けで取り下がる・子が片付けば次の回に出る）。
    // 件カードを集めた後で外す（先に外すと、同じ親に件カードが代わりに出る）
    // 承認は課題の id を持たないので、中身に書かれた課題（inApprovalOf・件カードと「あなたの番」と同じ照合）に結ぶ。
    // 結んだ課題が全部「動いている子を持つ親」の時だけ外す（子の課題が出した承認は、子が持ち主を待っているので外さない・子も動いていない扱い）
    const open = [...index.byId.values()];
    const approvalIssues = new Map();
    for (const it of items) if (it.kind === 'approval') { const text = approvalTextOf([it.approval]); approvalIssues.set(it, open.filter(is => inApprovalOf(text, is)).map(is => String(is.id))); }
    const waiting = new Set([...approvalIssues.values()].flat());
    // 担当の止まり（辞めた・一時停止）は、担当の一覧を読めた回だけ見る（読めない回は止まりを見ずに数える）
    const hasChildren = open.some(c => c && c.parentId != null && CHILD_MOVING_STATUSES.has(c.status) && c.assigneeAgentId);
    const agents = hasChildren ? await Promise.resolve().then(() => ctx.agents?.list?.({ companyId, limit: 500 })).then(a => (Array.isArray(a) ? a : null), () => null) : null;
    const moving = parentsWithMovingChildren(open, { nowMs: now(), agents, waiting });
    if (moving.size) {
      const keep = items.filter(it => !hiddenForMovingChild(it, moving, now(), it.kind === 'approval' ? approvalIssues.get(it) || [] : undefined));
      items.splice(0, items.length, ...keep);
    }
    return { items, ok, sure, caseAll, index, pendingApprovals, decisionsListed, moving };
  }

  // 判断・質問のカードの前提（brief.mjs）。元の課題とそのコメントを読み、課題の更新時刻・問いの文が変わった時か 1 時間たった時だけ読み直す。
  // 1 回に BRIEF_READS_MAX 件まで読む（読み切れない件は前に作った前提か、前提なしで送る＝アプリは今の詳細を出す）。
  // 前提は送る card の飾り（decorate）にだけ入れ、押した時の照合（元の版）には入れない（コメントが増えても押せなくならない）
  async function briefsFor(companyId, items, index, nameOf) {
    const memo = await st.get(companyId, 'briefMemo', {});
    const next = {}; let reads = 0;
    for (const it of items) {
      if (!BRIEF_KINDS.has(it.kind) || !it.issueId || it.card?.answerOnWeb) continue;
      const key = cardKeyOf(it.kind, companyId, it.id);
      const own = index?.byId?.get(it.issueId) || null;
      const u = own ? isoOf(own.updatedAt) : '';
      const ask = String(it.ask || it.card?.title || '');
      let m = memo[key];
      const fresh = m && m.u === u && m.ask === ask && now() - (m.at || 0) < BRIEF_RECHECK_MS;
      if (!fresh && reads < briefReadsMax) {
        reads++;
        try {
          const issue = own || await ctx.issues.get(it.issueId, companyId);
          // 期限の見張りのカードの課題（担当のいない課題）は、本文の「元の課題」の課題を元の課題にする
          const ref = deadlineRefOf(issue?.description);
          const subject = ref ? index?.byIdent?.get(ref) || await ctx.issues.get(ref, companyId).catch(() => null) || issue : issue;
          const comments = subject?.id ? await ctx.issues.listComments(subject.id, companyId) : [];
          // 1 行目が状態・最後の行が問いの形は期限の見張りの問いだけ。普通の問いは全文を決めてほしい事にする（前の行は問いの本体・比べる材料）
          const { lead, ask: q } = it.kind === 'interaction' && ref ? splitPrompt(ask) : { lead: '', ask };
          m = { u, at: now(), ask, brief: subject ? briefOf({ subject, comments, ask: q, lead, nameOf }) : null, talk: ref && subject?.assigneeAgentId ? String(subject.assigneeAgentId) : null,
            // 判定の段（judge-stage.mjs）が読む: 元の課題の状態・期限の見張りの問いか・その元の課題
            own: issue?.status ? String(issue.status) : null, ...(ref ? { watch: true, subj: subject && subject !== issue ? { id: String(subject.id || ''), identifier: String(subject.identifier || ref), status: String(subject.status || '') } : null } : {}) };
        } catch (e) { warn('mobile: brief could not be read', { error: String(e?.message || e).slice(0, 200) }); }
      }
      if (m) next[key] = m;
    }
    await st.set(companyId, 'briefMemo', next);
    for (const it of items) { const m = next[cardKeyOf(it.kind, companyId, it.id)]; if (m) { it.brief = m.brief || null; it.talk = m.talk || it.talk || null; it.briefRead = true; it.own = m.own || null; it.deadlineWatch = !!m.watch; it.subj = m.subj || null; } }
  }

  // 件カード: 確認待ちの課題のうち、件の形のある物（設計 4.4）。戻り値は「確認待ちを全部読み終えたか」
  // - 答えるのに会社ごとの key が要るので、口の無い会社・誰も key を持たない会社には送らない（送った件カードも消す）
  // - 承認・判断カード・判断を読めなかった回は、何も足さず何も消さない（重複を見分けられないため）
  // - 同じ課題に答え待ちの判断カード・判断・承認がある件は出さない（1 つの件に card を 2 つ出さない）
  // - コメントは、課題の更新時刻が変わった時だけ読み直す。読み直しが済むまでは覚えている中身で出し続ける
  async function collectCases(companyId, { items, ok, sure, inReview, pendingApprovals, canMove }) {
    // key が戻った時に、今ある件を一度に push しない（初回の印を外し、全部読み終えた回に立て直す）
    if (!canMove) { if (await st.get(companyId, 'caseReady', false)) await st.set(companyId, 'caseReady', false); ok.add('case'); sure.add('case'); return false; }
    if (!['approval', 'interaction', 'decision'].every(k => ok.has(k))) return false;
    const memo = await st.get(companyId, 'caseMemo', {});
    const busy = new Set(items.flatMap(it => [it.issueId, ...(it.issueIds || [])]).filter(Boolean));
    // SDK に承認と課題を結ぶ口が無いので、承認の中身に課題の id か番号が書かれているかで見る
    const approvalText = approvalTextOf(pendingApprovals);
    const inApproval = is => inApprovalOf(approvalText, is);
    const next = {}; const found = []; let reads = 0, left = 0, failed = false;
    for (const is of inReview) {
      // 話の課題（担当との会話）は、本体が人の一言つきの更新を断るので出さない。
      // アプリの話の課題（返事の後に持ち主が読むまで in_review で開けておく・0.15.8）も件ではないので、本文もコメントも読まずに飛ばす
      if (is.conversationAgentId || is.originKind === CHAT_ORIGIN_KIND) continue;
      const u = isoOf(is.updatedAt);
      let m = memo[is.id];
      const stale = !m || m.u !== u || (!m.kase && now() - (m.at || 0) > CASE_RECHECK_MS);
      if (stale && reads >= CASE_READS_MAX) left++;
      else if (stale) {
        reads++;
        // 一覧は本文を途中で切って返すので、件の形は課題を 1 件で読んだ全文から取る（押した時の読み直しと同じ中身にする）
        try { const full = await ctx.issues.get(is.id, companyId); m = { u, at: now(), kase: full ? caseOf(full, await ctx.issues.listComments(is.id, companyId)) : null, title: full?.title ?? is.title, agentId: full?.assigneeAgentId || null }; }
        catch (e) { failed = true; warn('mobile: case comments could not be read', { error: String(e?.message || e).slice(0, 200) }); }
      }
      if (!m) continue;
      next[is.id] = m;
      if (!m.kase || busy.has(is.id) || inApproval(is)) continue;
      // 題と担当も、件の形と同じ読み（1 件で読んだ課題）の値を使う（押した時の読み直しと同じ中身にする）
      found.push({ kind: 'case', id: is.id, issueId: is.id, sourceCommentId: m.kase.commentId, ask: m.kase.ask || m.kase.summary || '', card: caseToCard({ id: is.id, title: m.title ?? is.title, assigneeAgentId: m.agentId ?? is.assigneeAgentId ?? null }, m.kase) });
    }
    await st.set(companyId, 'caseMemo', next);
    // 最後まで通った時だけ足す（途中で落ちた回は、件カードを 1 つも足さない）
    items.push(...found);
    if (left) warn('mobile: case cards are not fully read yet', { left });
    if (!failed) ok.add('case');
    return !failed && left === 0;
  }

  // 飾りの材料（会社と担当の名前・その人の話・話の結論・「最新にする」の時刻）を 1 回の送りの分だけ読む。
  // 名前は最後に読めた値を残し、読めない回もそれを使う（読みの揺れで送る版を変えない）
  async function lookups(companyId, items, sent = {}, agentsRead = null) {
    const names = await st.get(companyId, 'names', { company: null, agents: {} });
    const co = await ctx.companies?.get?.(companyId).catch(() => null);
    if (co?.name) names.company = co.name;
    const agents = agentsRead || await ctx.agents?.list?.({ companyId, limit: 500 }).catch(() => null);
    if (Array.isArray(agents)) for (const a of agents) if (a?.id && a?.name) names.agents[a.id] = a.name;
    const threads = await st.get(companyId, 'cardThreads', {}); // 書くのは chat.mjs だけ（ここは読むだけ）
    const refreshing = await st.get(companyId, 'refreshing', {});
    const oqUnsure = await st.get(companyId, 'oqUnsure', {});
    const keys = new Set(items.map(it => cardKeyOf(it.kind, companyId, it.id)));
    const said = {}; // 話の課題 → 結論の行（同じ課題は 1 回だけ読む）
    for (const key of keys) {
      for (const link of Object.values(threads[key] || {})) {
        if (!link?.issueId || Object.hasOwn(said, link.issueId)) continue;
        said[link.issueId] = await ctx.issues.listComments(link.issueId, companyId).then(conclusionOf, () => undefined); // 読めない回は undefined（前の回の結論を使う）
      }
    }
    const talk = {};
    return {
      decorate(key, bid, it, base) {
        const link = threads[key]?.[bid] || null;
        const got = link ? said[link.issueId] : null;
        const conclusion = got === undefined ? sent[key]?.talk?.[bid] || null : got || null; // 読めない回に結論を消して版を揺らさない
        if (conclusion) (talk[key] = talk[key] || {})[bid] = conclusion;
        const r = refreshing[key]?.[bid];
        const live = r && r.base === base && now() - r.at < REFRESHING_MS;
        return decorate(it.card, {
          companyName: names.company,
          agentName: it.talk ? names.agents[it.talk] || null : it.card.requestedBy?.agentId ? names.agents[it.card.requestedBy.agentId] || null : null,
          thread: link ? { id: link.threadId, agentId: link.agentId } : null,
          conclusion,
          refreshingAt: live ? r.at : null,
          unsure: it.kind === 'oq' && oqUnsure[it.id] ? unsureText(it.card.fromLabel) : null,
          origin: originOfItem(it),
          brief: it.brief || null,
          talkAgentId: it.talk || null,
        });
      },
      talkOf: key => talk[key] || null,
      async save(sent) {
        await st.set(companyId, 'names', names);
        // 「最新にしています」は、元の版が変わったか 60 分たったら消す。card の無い件の分も消す
        let dirty = false;
        for (const [key, per] of Object.entries(refreshing)) {
          for (const [bid, r] of Object.entries(per || {})) {
            if (!sent[key] || r.base !== sent[key].version || now() - r.at >= REFRESHING_MS) { delete per[bid]; dirty = true; }
          }
          if (!Object.keys(per || {}).length) { delete refreshing[key]; dirty = true; }
        }
        if (dirty) await st.set(companyId, 'refreshing', refreshing);
      },
    };
  }

  // ---- 通知の報告（範囲 docs/review/2026-11-28-alert-report-inbox-scope.md の 5〜9） ----
  // 出来事 issue.comment.created で拾う。本文の頭（bodySnippet）が「## 通知の報告」の物だけ、その課題のコメントを 1 回読む（ほかは本体を読まない）。
  // 回と同じ会社ごとの鍵（serial）の中で動かし、回と同じ state を上書きし合わない
  async function onReportComment(event) {
    const companyId = event?.companyId;
    const issueId = event?.payload?.issueId || event?.entityId;
    const commentId = event?.payload?.commentId;
    const snippet = event?.payload?.bodySnippet;
    if (!companyId || !issueId || commentId == null || typeof snippet !== 'string' || !snippet.trimStart().startsWith(REPORT_HEAD)) return { ignored: true };
    return serial(companyId, async () => {
      const comments = await ctx.issues.listComments(issueId, companyId);
      const r = parseReport((Array.isArray(comments) ? comments : []).find(c => String(c?.id) === String(commentId)));
      if (!r) return { ignored: true };
      const latest = await st.get(companyId, 'reportLatest', {});
      const prev = latest[r.key];
      // 新しさはコメントの createdAt で決める（古い報告の出来事が後から来ても置き換えない・同じコメントの 2 回目も何もしない）
      if (prev && (prev.commentId === r.commentId || Date.parse(prev.createdAt) > Date.parse(r.createdAt))) return { ignored: true, stale: true };
      const state = await st.get(companyId, 'reportState', {});
      const was = state[r.key] || {};
      const ring = reportPush(was.state, r.state);
      // 鳴らすのを待つ印: 鳴らす状態に変わった時に立てる。まだ鳴らしていない間に「直った」が来たら下ろす（直った物を鳴らさない）
      state[r.key] = { ...was, state: r.state, pending: ring || (REPORT_RING.has(r.state) && !!was.pending), seenAt: now(), ...(r.state === '直った' ? { fixedAt: now() } : {}) };
      latest[r.key] = { issueId: String(issueId), commentId: r.commentId, state: r.state, createdAt: r.createdAt, came: r.came, did: r.did, result: r.result, agentId: r.agentId, seenAt: now(), checkedAt: now() };
      await st.set(companyId, 'reportLatest', capByLastSeen(latest, REPORT_KEYS_MAX));
      await st.set(companyId, 'reportState', pruneReportState(state, now()));
      return { report: r.key, ring };
    });
  }

  // 回ごとの確かめ: reportLatest の課題を、前に確かめた時刻の古い順に 1 回 10 まで issues.get で読み、消えた物（null）だけ片付ける。読めなかった課題は消さない
  async function checkReports(companyId, latest) {
    let reads = 0;
    const order = Object.entries(latest).sort(([, a], [, b]) => (a.checkedAt || 0) - (b.checkedAt || 0)).slice(0, REPORT_CHECKS_MAX);
    for (const [key, e] of order) {
      reads++;
      try {
        const is = await ctx.issues.get(e.issueId, companyId);
        // 課題の状態も覚える（done・cancelled の課題の鳴らす状態の報告は reportItems が出さない・0.17.0）
        if (!is) delete latest[key]; else { e.checkedAt = now(); if (is.status) e.issueStatus = String(is.status); }
      } catch (err) { warn('mobile: report issue could not be read', { error: String(err?.message || err).slice(0, 200) }); }
    }
    return { reads };
  }

  // 回の中で報告の card を集める（課題の一覧は読まない）。save は送り終えた後に呼び、鳴らした印を下ろして state を書く
  async function collectReports(companyId) {
    const latest = await st.get(companyId, 'reportLatest', {});
    const state = await st.get(companyId, 'reportState', {});
    const digest = await st.get(companyId, 'reportDigest', {});
    await checkReports(companyId, latest);
    const r = reportItems({ latest, state, nowMs: now() });
    const d = digestItem({ state, digest, nowMs: now() });
    return {
      items: [...r.items, ...(d.item ? [d.item] : [])],
      async save(putFailed) {
        for (const it of r.items) {
          const s = state[it.reportKey];
          if (s?.pending && !putFailed.has(cardKeyOf('report', companyId, it.id))) { s.pending = false; s.pushedAt = now(); }
        }
        await st.set(companyId, 'reportLatest', r.latest);
        await st.set(companyId, 'reportState', pruneReportState(state, now()));
        // 朝のまとめの送りが失敗した回は前のまとめを残し、次の回に送り直す（レビューの P3-1）
        const digestFailed = d.item?.push && putFailed.has(cardKeyOf('report-digest', companyId, d.item.id));
        if (d.digest !== digest && !digestFailed) await st.set(companyId, 'reportDigest', d.digest);
      },
    };
  }

  // ---- 判定の段（judge-stage.mjs・仕様 docs/design/2026-12-04-question-judge-gate.md の 1・2） ----
  // 操作する相手（refs）と同じ課題の二重（dups）を仕組みが知っている範囲で付け、段を 1 回呼ぶ。差し戻し（コメント・未着手に戻す・起こす）は plugin の名義で行う
  const DECISION_LINK_RE = /\/decisions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
  const DECISIONS_PAGE = 100; // 開いている判断の一覧の 1 回の上限（decisions-client の listOpen）。上限まで読んだ回は「一覧に無い」と言えない
  async function judgeItems(companyId, items, { sent, ok, index, decisionsListed, agents = null }) {
    const indexComplete = ok.has('interaction');
    const openDecisions = new Set(items.filter(it => it.kind === 'decision').map(it => String(it.id).toLowerCase()));
    const decisionsKnown = Number.isFinite(decisionsListed) && decisionsListed < DECISIONS_PAGE;
    const watchers = items.filter(it => it.kind === 'interaction' && it.deadlineWatch && it.subj);
    for (const it of items) {
      const refs = [];
      if (it.kind === 'decision' && it.issueId) {
        const is = index.byId.get(it.issueId);
        const state = is?.status || (indexComplete ? it.own : null);
        if (state) refs.push({ type: 'issue', id: it.issueId, label: is?.identifier || '', state: String(state), role: 'target' });
      }
      // 期限の見張りの問い: 元の課題（本文の「元の課題」）が相手
      if (it.kind === 'interaction' && it.deadlineWatch && it.subj) {
        const live = index.byIdent.get(it.subj.identifier) || index.byId.get(it.subj.id);
        const state = live?.status || (indexComplete ? it.subj.status : null);
        if (state) refs.push({ type: 'issue', id: it.subj.id, label: it.subj.identifier, state: String(state), role: 'target' });
      }
      // 件: 「決めてほしい事」「私なら」「選択肢」が判断への link（/decisions/<id>）で「この判断に答える」と指している時、その判断が相手。
      // 開いている判断の一覧を読めた回に、そこに無ければ済み（答えた・取り消された）。経緯（根拠・概要）に書かれた link は引かない
      if (it.kind === 'case') {
        const text = (it.card?.sections || []).filter(s => ['決めてほしい事', '私なら', '選択肢'].includes(s?.label)).map(s => String(s?.text || '')).join('\n');
        for (const m of text.matchAll(DECISION_LINK_RE)) {
          const id = m[1].toLowerCase();
          refs.push({ type: 'decision', id, label: id.slice(0, 8), state: openDecisions.has(id) ? 'open' : decisionsKnown ? 'closed' : 'unknown', role: 'target' });
        }
        // 同じ課題の二重: この件の課題を元にした期限の見張りの問いが、もう出ている
        const dup = watchers.filter(w => w.subj.id === it.issueId);
        if (dup.length) it.dups = dup.map(w => String(w.card?.title || ''));
      }
      // 外の問い: 出どころが名乗った相手だけ
      if (it.kind === 'oq' && Array.isArray(it.oqItem?.refs)) {
        for (const r of it.oqItem.refs.slice(0, 10)) if (r && r.role === 'target' && typeof r.state === 'string') refs.push({ type: String(r.type || 'ref').slice(0, 40), id: String(r.id || '').slice(0, 120), state: r.state, role: 'target' });
      }
      it.refs = refs;
    }
    // 承認の題を丸ごと（空白だけ揃える）・宛てた相手（payload の to・channel。無ければ null）
    const fullTitleOf = t => String(t || '').replace(/\s+/g, ' ').trim();
    const targetOf = p => { try { return JSON.stringify([p?.to ?? null, p?.channel ?? null]); } catch { return '[null,null]'; } };
    const approvalIssueOf = it => {
      let text = ''; try { text = JSON.stringify(it.approval || {}); } catch { /* 読めない承認 */ }
      for (const is of index.byId.values()) if (inApprovalOf(text, is)) return is.id;
      return null;
    };
    // 承認の置き換え済みの確かめ（approvalGone）: 承認済みの承認の一覧は、当たっている承認がある回にだけ 1 回読む
    let approvedList = null; const closedRead = new Map(); const GONE_READS_MAX = 3; const CLOSED_STATUSES = new Set(['done', 'cancelled']);
    const approvedOf = async () => (approvedList ??= await Promise.resolve().then(() => ctx.approvals.list({ companyId, status: 'approved' })).then(l => (Array.isArray(l) ? l : []), e => { warn('mobile: approved approvals could not be read', { error: String(e?.message || e).slice(0, 200) }); return null; }));
    const prefixes = [...new Set([...index.byIdent.keys()].map(k => (String(k).match(/^([A-Za-z][A-Za-z0-9]*)-\d+$/) || [])[1]).filter(Boolean))];
    const identsOf = text => {
      if (!prefixes.length) return [];
      const re = new RegExp(`(?:^|[^A-Za-z0-9-])((?:${prefixes.map(p => p.replace(/[^A-Za-z0-9]/g, '')).join('|')})-\\d+)(?![0-9])`, 'g');
      return [...new Set([...String(text).matchAll(re)].map(m => m[1]))];
    };
    const io = {
      warn,
      // 差し戻し: 課題に担当の AI が居なければ作った担当に付け直し（ensureAgent）、理由のコメントを 1 つ書き（plugin の名義）、件は未着手に戻し、担当を課題の id つきで起こす。
      // 担当を付けられない時はコメントを書かずに { unreachable: 'no-agent' }、起こしが断られた時（担当なし・blocker・予算の止まり・backlog など）は { unreachable: 'wake-failed' } を返す:
      // どちらも「送った」に数えず、判定の段が持ち主に「直してほしい」カードで出す（黙って一覧に沈めない・0.16.0）
      async returnTo({ root, body, moveTodo, wake, n, items: its = [] }) {
        let agent = null;
        if (wake) {
          const is = index.byId.get(root.issueId) || await Promise.resolve().then(() => ctx.issues.get(root.issueId, companyId)).catch(() => null);
          const got = await ensureAgent(companyId, is, { items: its, agents, siblings: index.byId.values() });
          if (!got.agentId) return { sent: false, unreachable: 'no-agent', detail: got.detail || '' };
          agent = got.agentId;
        }
        await ctx.issues.createComment(root.issueId, body, companyId);
        let moved = false;
        if (moveTodo) await Promise.resolve().then(() => ctx.issues.update(root.issueId, { status: 'todo' }, companyId)).then(() => { moved = true; }, e => warn('mobile: returned case could not be moved to todo', { error: String(e?.message || e).slice(0, 200) }));
        if (wake) {
          let miss = null;
          try {
            // 返事の queued:false（runId なし）は断りとみなさない: 課題に走っている回がある時、本体は起こしを後回し（deferred）にして null を返し、その回の後に起こす。
            // 本当の断り（担当なし・状態・blocker・予算）は throw で来る（本体の plugin-host-services の requestWakeup・2026.1001.0 で確かめた）
            await ctx.issues.requestWakeup(root.issueId, companyId, { idempotencyKey: `card-return:${root.issueId}:${n}:${now()}`, reason: 'card returned: not answerable as written' });
          } catch (e) {
            miss = String(e?.message || e).slice(0, 200);
            warn('mobile: agent could not be woken for a returned card', { error: miss });
          }
          if (miss) {
            // 起こせなかった件は未着手のまま置かない（誰も拾わず To Do に残る）。確認待ちに戻し、カードを持ち主の受信箱に残す
            if (moved) await Promise.resolve().then(() => ctx.issues.update(root.issueId, { status: 'in_review' }, companyId)).catch(e => warn('mobile: unwoken case could not be put back to review', { error: String(e?.message || e).slice(0, 200) }));
            return { sent: false, unreachable: 'wake-failed', detail: miss, agent };
          }
        }
        return true;
      },
      async approvalGone(it) {
        const a = it.approval || {};
        let text = ''; try { text = JSON.stringify(a); } catch { /* 読めない承認 */ }
        const idents = identsOf(text);
        const linked = approvalIssueOf(it);
        // 同じ担当が後から出した承認が承認済みで、同じ相手（payload の to・channel）に宛てたもの。そのうえで、
        // 題があれば括弧まで丸ごと同じ題・題がどちらにも無ければ同じ種類（type）で結び付く開いた課題が同じ。
        // 題の終わりの括弧は宛先・対象を書く所（「送信の承認（Zenn）」と「（Amazon）」）なので削らない。本文に出る課題の番号が重なるだけでは比べない
        // （同じ定期実行の回の課題・同じ親の課題を引く別の送信が、互いを置き換え済みにしてしまう）
        if (a.requestedByAgentId) {
          const list = await approvedOf();
          const title = fullTitleOf(a.payload?.title);
          const target = targetOf(a.payload);
          const t0 = Date.parse(a.createdAt || 0) || 0;
          const newer = (list || []).find(b => b && b.id !== a.id && b.requestedByAgentId === a.requestedByAgentId && (Date.parse(b.createdAt || 0) || 0) > t0
            && targetOf(b.payload) === target
            && (title ? fullTitleOf(b.payload?.title) === title
              : (!fullTitleOf(b.payload?.title) && !!linked && b.type === a.type && approvalIssueOf({ approval: b }) === linked)));
          if (newer) return 'superseded';
        }
        // 結び付く課題が閉じた: 本文に会社の課題の番号があり、開いた課題を全部読めた回に、そのどれも開いていない。
        // 開いた課題の一覧に無いだけでは閉じたと言えない（別の会社の番号・読みの欠け）ので、番号ごとに課題を読み、全部が done・cancelled の時だけ（読みは 3 件まで・回ごとに覚える）
        if (!linked && indexComplete && idents.length && idents.length <= GONE_READS_MAX && idents.every(x => !index.byIdent.has(x))) {
          for (const x of idents) {
            if (!closedRead.has(x)) closedRead.set(x, await Promise.resolve().then(() => ctx.issues.get(x, companyId)).then(is => (is && typeof is === 'object' ? String(is.status || '') : ''), () => ''));
            if (!CLOSED_STATUSES.has(closedRead.get(x))) return null;
          }
          return 'closed';
        }
        return null;
      },
      // 未着手に戻したまま 24 時間カードが戻らない件を、確認待ちに戻す（次の回から直らない物として 1 日 1 回の一覧に載る・0.14.0）
      async restoreCase({ issueId }) { await ctx.issues.update(issueId, { status: 'in_review' }, companyId); return true; },
      // 外の問い: 出どころが「出さなかった問いを受け取る」と名乗った時だけ、出来事で渡す
      async emitWithheld(p) { await emitEvent(JUDGE_EVENTS.withheld, companyId, { v: 1, ...p }); return true; },
    };
    // 保存できなかった回の判定の覚え（止め始めた時刻・差し戻しの回数）は、この process の中に持ち、次の回に使う:
    // 保存が落ち続けても、24 時間・3 回の上限と 30 分の間隔が効く（毎回 1 回目に戻って隠し続けない・毎回差し戻さない）
    const judge = unsavedJudge.get(companyId) || await st.get(companyId, 'judge', {});
    const keyOf = it => cardKeyOf(it.kind, companyId, it.id), baseOf = it => cardVersion(it.card), isSent = key => !!sent[key], okKinds = key => ok.has(kindOfCardKey(key));
    // AI の判定（ai-judge.mjs・仕様の 3）: 判定の担当（設定 judgeAgentId・既定は秘書）がいる会社だけ。開いた束の結果を先に取り込み、return は下の段が同じ道で戻す。
    // 判定の担当に渡すのは束の課題 1 つと起こし 1 回だけ。Paperclip の問いに答える口・選択肢を押す口は、ここから呼ばない
    const aiCfg = await judgeFor(companyId);
    let ai = null;
    if (aiCfg?.agentId) {
      const agent = Array.isArray(agents) ? agents.find(a => a?.id === aiCfg.agentId) : null;
      // 判定の担当が居ない・止まっている会社では待たせない（開いた束の取り込みと片付けだけ行う）
      const active = aiCfg.enabled !== false && (Array.isArray(agents) ? !!agent && agent.status !== 'paused' : true);
      const aiIo = {
        warn,
        readBatch: async issueId => ({ status: (await ctx.issues.get(issueId, companyId))?.status || '', comments: await ctx.issues.listComments(issueId, companyId) }),
        async closeBatch({ issueId, status, comment }) {
          if (comment) await Promise.resolve().then(() => ctx.issues.createComment(issueId, comment, companyId)).catch(e => warn('mobile: judge batch comment could not be written', { error: String(e?.message || e).slice(0, 200) }));
          await ctx.issues.update(issueId, { status }, companyId);
        },
        // 束の課題を作り、判定の担当を課題の id つきで起こす（付けないと担当の書き込みが断られる）
        // 判定の担当が codex_local の時だけ、この束の課題の run の model を替える（担当の設定・同じ担当の話の model は変えない・既定の judge.model は空で替えない・0.17.1）
        async createBatch({ title, body, agentId, originId }) {
          const model = aiCfg.model && agent?.adapterType === 'codex_local' ? aiCfg.model : null;
          const issue = await ctx.issues.create({ companyId, title, description: body, status: 'todo', priority: 'high', assigneeAgentId: agentId, originKind: JUDGE_ORIGIN, originId, ...(model ? { assigneeAdapterOverrides: { adapterConfig: { model } } } : {}) });
          if (!issue?.id) return null;
          await Promise.resolve().then(() => ctx.issues.requestWakeup(issue.id, companyId, { idempotencyKey: `card-judge:${issue.id}`, reason: 'cards to check before they reach the owner' })).catch(e => warn('mobile: judge could not be woken', { error: String(e?.message || e).slice(0, 200) }));
          return issue.id;
        },
        emitAnswer: p => emitEvent(AI_EVENT, companyId, p),
      };
      ai = await openAi({ state: unsavedAi.get(companyId) || await st.get(companyId, 'aiJudge', {}), now: now(), cfg: { ...aiCfg, active }, io: aiIo, baseOf });
    }
    // 会社ごとの送信の決まり（設定 sendableChannelsByCompany・unsendableTargetsByCompany・worker.mjs の sendRulesOf）。読めない回は決まり無し（項目 l は何も落とさない・受信箱を止めない）
    const sendRules = await Promise.resolve().then(() => sendRulesFor(companyId)).catch(e => { warn('mobile: send rules could not be read', { error: String(e?.message || e).slice(0, 200) }); return null; });
    const out = await judgeStage({ items, judge, now: now(), io, index, indexComplete, approvalIssueOf, keyOf, baseOf, isSent, okKinds, ai: ai ? { failOf: ai.failOf, settled: ai.settled } : null, sendRules });
    let show = out.show;
    if (ai) {
      // AI の段が落ちた回は、機械の判定だけで出す（受信箱を止めない）
      try {
        const r = await ai.stage({ items: items.filter(it => !answeredElsewhere(it)), show: out.show, keyOf, isSent, okKinds, index });
        show = r.show; out.status.ai = r.status;
        // 判定を待たせているカードも、通知の側が先に知らせないように「止めている物」に入れる
        out.withheldRefs.issueIds = [...new Set([...out.withheldRefs.issueIds, ...r.held.map(it => it.issueId).filter(Boolean)])];
        out.withheldRefs.interactionIds = [...new Set([...out.withheldRefs.interactionIds, ...r.held.filter(it => it.kind === 'interaction' || it.kind === 'decision').map(it => it.id).filter(Boolean)])];
        await st.set(companyId, 'aiJudge', r.state).then(() => unsavedAi.delete(companyId), e => { unsavedAi.set(companyId, r.state); warn('mobile: ai judge state could not be saved', { error: String(e?.message || e).slice(0, 200) }); });
      } catch (e) { warn('mobile: cards could not be handed to the ai judge', { error: String(e?.message || e).slice(0, 200) }); }
    }
    if (out.pendingReview.size) show = show.filter(it => !out.pendingReview.has(keyOf(it)));
    // 判定は済んでいる。この後の保存・出来事が落ちても、判定の結果（出す物・印）はそのまま使う（止めると決めたカードを印なしで出さない）
    await saveJudged(companyId, out).then(() => unsavedJudge.delete(companyId), e => { unsavedJudge.set(companyId, out.judge); warn('mobile: judge state could not be saved', { error: String(e?.message || e).slice(0, 200) }); });
    // 上限到達は一覧の読み落としと区別して、以前届けた版も直ちに撤回する。
    // unreachable: 差し戻しで担当を起こせなかった元（持ち主に「直してほしい」カードで出す・一覧には載せない）
    const limited = new Set([...out.pendingReview, ...out.stuck.filter(x => x.why === 'limit').map(x => x.key)]);
    return { show, stuck: out.stuck, unreachable: out.unreachable, limited };
  }
  const unsavedJudge = new Map();
  const unsavedAi = new Map();
  async function saveJudged(companyId, out) {
    await st.set(companyId, 'judge', out.judge);
    // 止めている物の一覧（通知の側が同じ物を知らせないための出来事）。中身が変わった回と、止めている物がある回に出す
    const refsSig = JSON.stringify(out.withheldRefs);
    const lastRefs = String((await st.get(companyId, 'judgeRefs', {})).sig || '');
    const anyHeld = out.withheldRefs.issueIds.length > 0 || out.withheldRefs.interactionIds.length > 0;
    if (anyHeld || lastRefs) {
      await emitEvent(JUDGE_EVENTS.cards, companyId, { v: 1, ...out.withheldRefs }).catch(e => warn('mobile: withheld cards could not be announced', { error: String(e?.message || e).slice(0, 200) }));
    }
    // 止めている物が無くなった回は、空の一覧を 1 回出して止める
    if ((anyHeld ? refsSig : '') !== lastRefs) await st.set(companyId, 'judgeRefs', { sig: anyHeld ? refsSig : '' });
    const before = await st.get(companyId, 'judgeStatus', {});
    await st.set(companyId, 'judgeStatus', { ...out.status, returned: (Number(before.returned) || 0) + out.stats.returned });
  }
  // 状態の口（what=judge）: 止めているカードの数・印つきで出した数・一番古い時刻・足りない項目・判定していない形の数
  // ai: AI の判定の数（pass・add・return・時間切れ・閉じた束・今待たせている枚数・開いた束）。判定の担当のいない会社には無い
  const judgeStatus = async companyId => {
    const s = await st.get(companyId, 'judgeStatus', null);
    const j = await st.get(companyId, 'judge', {});
    const cards = Object.entries(j.cards || {}).map(([key, c]) => ({ key, stage: c.stage, why: c.why || null, fails: c.fails || [], root: c.root || null, since: c.since || null })).slice(0, 100);
    const rootRows = Object.entries(j.roots || {}).map(([id, r]) => ({ id, returns: r.returns, firstAt: r.firstAt, lastAt: r.lastAt })).slice(0, 100);
    // digestDay: 止まっている問いの一覧を最後に作った日（0 件で出さなかった日も入る）・digestCards: その日の一覧に載せた枚数（人をまたいで重ねない）
    const dg = await st.get(companyId, 'stuckDigest', {});
    const digest = { digestDay: dg?.day || null, digestCards: new Set(Object.values(dg?.users || {}).flat().map(r => r?.key)).size };
    return { stuck: 0, ...(s || { at: null, withheld: 0, marked: 0, superseded: 0, waiting: 0, unjudged: 0, oldestAt: null, codes: {}, roots: 0, away: 0, awayIssueIds: [], returned: 0 }), ...digest, cards, rootRows };
  };

  // 外の見張りの止まりの行を受け取る（what=watch・0.16.0）。形が違えば断る。時刻は見張りが一覧を作った時刻（今より先は今に丸める）で持ち、
  // 見張りが止まって一覧が WATCH_FRESH_MS より古くなったら、止まりの行に「見張りの知らせが届いていない」の行を足して出し続ける（stopped.mjs の watchVisible）。鳴らし終えた印（pushed）は、今も残る行の分だけ持ち越す
  const setWatch = async (companyId, body) => {
    const rows = watchRowsOf(body);
    if (!rows) return { ok: false, reason: 'bad-body' };
    const t = Date.parse(body.at || '');
    const at = Number.isFinite(t) ? Math.min(t, now()) : now();
    return serial(companyId, async () => {
      const cur = (await st.get(companyId, 'watchStopped', null)) || {};
      const keep = Object.fromEntries(Object.entries(cur.pushed || {}).filter(([k]) => rows.some(r => r.key === k)));
      await st.set(companyId, 'watchStopped', { at, rows, pushed: keep });
      return { ok: true, rows: rows.length };
    });
  };

  async function syncCompany(companyId) {
    return serial(companyId, async () => {
      const notify = await notifyFor(companyId);
      if (!notify) return { skipped: true };
      const members = await activeMembers(companyId);
      const bindings = await st.get(companyId, 'bindings', {});
      const sent = await st.get(companyId, 'sent', {});
      const primed = !!(await st.get(companyId, 'primed', false));
      const known = await st.get(companyId, 'known', {});
      const missing = await st.get(companyId, 'missing', {});
      const cleared = await st.get(companyId, 'cleared', {});
      // 持ち主の答えで取り下げたお知らせ（key → 取り下げた時の版）。同じ版は出さない・版が変われば出して印を外す・片付いたら印を外す
      const dismissed = await st.get(companyId, 'dismissed', {});
      const dismissedBefore = JSON.stringify(dismissed);
      const iso = () => new Date(now()).toISOString();
      // この回の日本時間の日付（あなたの番・見張りの止まりの「閉じる」用。午前 0 時をまたいだ回でもカードごとに日付がずれない・0.17.2）
      const syncDay = jstDay(now());
      // メンバーから外れた人の結びつけを失効させる（その人宛ての card を下で消してから、通知 API の結びつけを外す）
      const toRevoke = [];
      for (const [bid, b] of Object.entries(bindings)) {
        if (b.status === 'active' && !members.has(b.userId)) { b.status = 'revoked'; b.updatedAt = iso(); toRevoke.push(bid); }
      }
      const active = Object.entries(bindings).filter(([, b]) => b.status === 'active');
      const activeUsers = new Set(active.map(([, b]) => b.userId));
      // 判断の key の手入れ（承認された依頼の確かめ・入れ替え・外れた人の失効）。失敗しても送る処理は続ける
      const keys = await maintainKeys(companyId, { members, activeUsers, bindings }).catch(e => { warn('mobile: decision keys could not be maintained', { error: String(e?.message || e).slice(0, 200) }); return null; }) ?? await st.get(companyId, 'decisionKeys', {});
      const { items, ok, sure, caseAll, index, pendingApprovals, decisionsListed, moving } = await collect(companyId, keys, activeUsers);
      // 件カードの初回（この版を入れた後、確認待ちを全部読み終えるまで）は push しない
      const casePrimed = !!(await st.get(companyId, 'caseReady', false));
      // 「Paperclip で答える」お知らせ（0.10.3 から）は、入れた時より後に出た質問だけ push する（入れた時に溜まっていた質問を一度に鳴らさない）
      let linkSince = await st.get(companyId, 'questionLinkSince', 0);
      if (!linkSince) { linkSince = now(); await st.set(companyId, 'questionLinkSince', linkSince); }
      // 項目ごとの可否のまとめと「あなたの番」（0.10.5 から）も同じ: 入れた時より後に始まった種類だけ push する。
      // 項目ごとの可否はいちばん古い依頼の作られた時刻、「あなたの番」は課題が人に渡された時（課題の更新時刻のいちばん新しい物）で見る
      let gapsSince = await st.get(companyId, 'gapsSince', 0);
      if (!gapsSince) { gapsSince = now(); await st.set(companyId, 'gapsSince', gapsSince); }
      // 「あなたの番」: 結びついた人が担当の課題（見直し待ち・未着手・止まり）を、題の頭か出どころの種類ごとに 1 枚にする。
      // 判断のカード・承認がある課題（承認は件カードと同じ照合）と話の課題は除く。課題の一覧と承認が読めた回だけ作る（読めない回は足さず消さない）。
      // 種類は 1 人に MINE_KINDS_MAX まで（超えた分は「そのほか」）。
      // 子の課題が動いている親（collect の moving）も除く（親の問いを隠した代わりに「あなたの番」が出ないように）
      if (ok.has('interaction') && ok.has('approval') && index) {
        const busy = new Set(items.flatMap(it => [it.issueId, ...(it.issueIds || [])]).filter(Boolean));
        const approvalText = approvalTextOf(pendingApprovals);
        const urlBase = await issueUrlFor(companyId).catch(() => null);
        const byUser = new Map();
        for (const is of index.byId.values()) {
          const u = is.assigneeUserId;
          if (!u || !activeUsers.has(u) || !MINE_STATUSES.includes(is.status) || is.conversationAgentId || busy.has(is.id) || moving?.has(String(is.id)) || inApprovalOf(approvalText, is)) continue;
          (byUser.get(u) || byUser.set(u, []).get(u)).push({ is, label: mineGroupOf(is) });
        }
        const groups = new Map();
        for (const [u, list] of byUser) {
          const counts = {};
          for (const x of list) counts[x.label] = (counts[x.label] || 0) + 1;
          const keep = mineCapOf(counts);
          for (const { is, label: raw } of list) {
            const label = keep.has(raw) ? raw : MINE_OTHER;
            const id = groupIdOf('mine', u, label);
            const g = groups.get(id) || groups.set(id, { id, u, label, rows: [] }).get(id);
            const ident = String(is.identifier || '').trim();
            // 人に渡された時: 課題の更新時刻（無ければ作られた時刻）。push の判定に使う（本文には出さない）
            g.rows.push({ identifier: ident, title: is.title, status: is.status, createdAt: isoOf(is.createdAt) || null, handedAt: isoOf(is.updatedAt) || isoOf(is.createdAt) || null, id: is.id, href: urlBase && ident ? `${urlBase}/issues/${encodeURIComponent(ident)}` : null });
          }
        }
        for (const g of groups.values()) {
          const t = r => Date.parse(r.createdAt || 0) || 0;
          g.rows.sort((a, b) => t(b) - t(a) || String(a.id).localeCompare(String(b.id)));
          const card = mineCard({ id: g.id, label: g.label, rows: g.rows.map(({ id, handedAt, ...r }) => r), day: syncDay });
          const handedAt = Math.max(0, ...g.rows.map(r => Date.parse(r.handedAt || 0) || 0));
          if (card) items.push({ kind: 'mine', id: g.id, rows: g.rows, only: active.filter(([, b]) => b.userId === g.u).map(([bid]) => bid), card, quiet: true, handedAt });
        }
        ok.add('mine');
      }
      // key の無い人（入れ替えに失敗して期限が近い人も）へのお知らせ: 会社ごとの判断を読む設定がある会社だけ
      // 結びつけの画面が無い（pageUrlFor が null）間は、押す所が無いのでお知らせも出さない
      const href = (await decisionsFor(companyId)) && (await hostAuthFor(companyId)) ? await pageUrlFor(companyId).catch(() => null) : null;
      if (href) {
        const co = await ctx.companies?.get?.(companyId).catch(() => null);
        for (const u of activeUsers) {
          const n = keyNoticeOf(keys[u]);
          if (n) items.push({ kind: 'notice', id: u, only: active.filter(([, b]) => b.userId === u).map(([bid]) => bid), card: keyNoticeCard({ id: `key:${u}`, state: n.state, daysLeft: n.daysLeft, companyName: co?.name || null, href, day: jstDay(now()) }) });
        }
      }
      ok.add('notice'); sure.add('notice');
      // 担当が止まっているお知らせ（範囲 2026-11-25-app-agent-stopped-notice 保証 1〜7）。一覧は 1 回だけ読み、名前の飾りにも使う
      let agentsRead = null;
      try { const a = await ctx.agents?.list?.({ companyId, limit: 500 }); if (Array.isArray(a)) agentsRead = a; } catch { /* 読めない回 */ }
      const stoppedKey = cardKeyOf('stopped', companyId, 'agents');
      const stoppedState = (await st.get(companyId, 'stopped', null)) || {};
      const stoppedPrimedRaw = await st.get(companyId, 'stoppedPrimed', false);
      const stoppedPrimed = !!stoppedPrimedRaw;
      // 初回の印（0.18.0 から { at, keys }）。エラーを 30 分待ってから出すので、入れた回にもう止まっていた担当（keys）だけの止まりは最初の 1 回を鳴らさない（前の版の true は keys なし）
      const stoppedPrimedKeys = Array.isArray(stoppedPrimedRaw?.keys) ? stoppedPrimedRaw.keys : [];
      const stoppedPrimedAt = Number.isFinite(stoppedPrimedRaw?.at) ? stoppedPrimedRaw.at : 0;
      let stoppedSeenNow = {};
      const today = jstDay(now());
      if (agentsRead) {
        ok.add('stopped'); // sure には入れない（1 回の 0 人では消さない・MISSES_TO_RESOLVE に任せる）
        // 担当ごとの最初に見た時刻は、card が出ていない間も覚える（止まりの state は card が無いと空に戻るので別に持つ）
        const seenBefore = (await st.get(companyId, 'stoppedSeen', {})) || {};
        // 実行中の担当は、まだ戻ったと数えない（最初に見た時刻を持ち続ける・0.18.0）
        const running = agentsRead.filter(a => a && (a.status === 'running' || a.status === 'queued')).map(a => String(a.id || ''));
        const vis = stoppedVisible(stoppedRows(agentsRead, now()), seenBefore, now(), { hold: running });
        stoppedSeenNow = vis.seen;
        if (JSON.stringify(vis.seen) !== JSON.stringify(seenBefore)) await st.set(companyId, 'stoppedSeen', vis.seen); // 変わった回だけ書く
        const rows = vis.visible;
        // 30 分たっても戻らないエラーの担当は、秘書あての課題を作って直させる（0.18.0・stoppedFixPlan の決まり。秘書が動けない・作れない時は今までの選べる事を出す）
        const fixesBefore = (await st.get(companyId, 'stoppedFix', {})) || {};
        const fixes = JSON.parse(JSON.stringify(fixesBefore));
        const open = {};
        for (const [k, f] of Object.entries(fixes)) {
          if (!f || typeof f !== 'object') continue;
          try {
            // 作りかけ（作った後に落ちた・作る途中で時間切れ）: 出どころの id で探し、あれば結び付ける
            if (f.pending && !f.issueId && f.originId) {
              const got = ((await ctx.issues.list({ companyId, originKind: STOPPED_FIX_ORIGIN, originId: f.originId, limit: 5 })) || []).find(i => i.originId === f.originId);
              if (got) fixes[k] = { ...f, pending: false, issueId: got.id, identifier: got.identifier || null };
              else if (now() - (Number(f.at) || 0) > 10 * 60 * 1000) fixes[k] = { ...f, pending: false }; // 10 分たっても見つからない作りかけは作れなかった物とする
            }
            const id = fixes[k].issueId;
            if (id) { const is = await ctx.issues.get(id, companyId); open[k] = is ? !['done', 'cancelled'].includes(is.status) : false; }
          } catch { open[k] = null; } // 読めない回は開いている扱い（作り直さない）
        }
        const fixPlan = stoppedFixPlan({ rows, fixes, open, nowMs: now() });
        const fixState = { ...fixPlan.keep };
        const fixing = { ...fixPlan.fixing };
        const talkIdFix = fixPlan.create.length ? await Promise.resolve().then(() => talkFor(companyId)).catch(() => null) : null;
        if (fixPlan.create.length && typeof talkIdFix === 'string' && talkIdFix && !talkDownOf(agentsRead, talkIdFix)) {
          for (const r of fixPlan.create) {
            const at = now();
            const originId = `${r.key}:${vis.seen[r.key]}`;
            // 作る前に記録する（作った後に落ちても、次の回に出どころの id で見つける・記録できない回は作らない）
            const rec = { at, originId, pending: true, issueId: null, identifier: null };
            const saved = await st.set(companyId, 'stoppedFix', { ...fixState, [r.key]: rec }).then(() => true, e => { warn('mobile: stopped fix state could not be saved', { error: String(e?.message || e).slice(0, 200) }); return false; });
            if (!saved) continue;
            fixState[r.key] = rec;
            try {
              const body = stoppedFixIssue(r, vis.seen[r.key]);
              const is = await ctx.issues.create({ companyId, title: body.title, description: body.description, status: 'todo', priority: 'high', assigneeAgentId: talkIdFix, originKind: STOPPED_FIX_ORIGIN, originId });
              fixState[r.key] = { ...rec, pending: false, issueId: is?.id || null, identifier: is?.identifier || null };
            } catch (e) { warn('mobile: stopped agent fix issue could not be created', { error: String(e?.message || e).slice(0, 200) }); }
            fixing[r.key] = fixState[r.key];
          }
        }
        if (JSON.stringify(fixState) !== JSON.stringify(fixesBefore)) await st.set(companyId, 'stoppedFix', fixState).catch(e => warn('mobile: stopped fix state could not be saved', { error: String(e?.message || e).slice(0, 200) }));
        const fixingAll = rows.length > 0 && rows.every(r => r.kind === 'error' && fixing[r.key]);
        if (rows.length) {
          if (!stoppedState.since) stoppedState.since = Math.min(now(), ...rows.map(r => vis.seen[r.key]).filter(Number.isFinite));
          // push は止まりの始まりと、日本時間の日が変わった最初の回だけ（専用の初回の印が立つ前は出さない）
          // 秘書が全部を直している時は、持ち主がする事が無いので鳴らさない（カードは出す）
          const pushNow = stoppedPrimed && !fixingAll && stoppedState.pushedDay !== today && !(!stoppedState.pushedDay && rows.every(r => stoppedPrimedKeys.includes(r.key) && vis.seen[r.key] <= stoppedPrimedAt));
          stoppedState.pushedDay = today;
          // 「秘書と話す」の相手（設定の secretaryId）が動けない時は、秘書に頼む選択肢を出さない（読めない回は動いている扱い）
          const talkId = await Promise.resolve().then(() => talkFor(companyId)).catch(() => null);
          items.push({ kind: 'stopped', id: 'agents', push: pushNow, card: stoppedCard({ rows, seen: vis.seen, since: stoppedState.since, day: today, talkDown: talkDownOf(agentsRead, talkId), fixing }) });
        }
      }
      // 担当の状態に出ない止まり（外の見張りが what=watch で渡した行・stopped.mjs の watchRowsOf）。担当の一覧が読めない回も出す（担当の止まりとは別のカード）
      const watchState = (await st.get(companyId, 'watchStopped', null)) || {};
      const watchRows = watchVisible(watchState, now());
      let watchItem = null;
      if (watchRows.length) {
        watchItem = { kind: 'stopped', id: 'watch', push: watchPushOf(watchRows, watchState.pushed), card: watchStoppedCard({ rows: watchRows, day: syncDay }) };
        items.push(watchItem);
      }
      // 「読めた種類」（ok の stopped）は担当の一覧が読めた回だけ（読めない回に担当の止まりのカードを消さない）。見張りのカードが消えるのも、その回まで待つ
      // 通知の報告と朝のまとめ（sure には入れない。1 回見えないだけで消さない）。集められない回は足さず消さない
      const reports = await collectReports(companyId).catch(e => { warn('mobile: reports could not be collected', { error: String(e?.message || e).slice(0, 200) }); return null; });
      // 外の質問（outside-questions.mjs）。送り先は設定の出どころごとの答える人の結びつけだけ。新しい一覧に無い質問は 2 回続けて無ければ消す（1 回の欠けでは消さない）。
      // 一覧がまだ届いていない・古い出どころ（OQ_STALE_MS）は足さず消さない。設定が読めない回は外の質問の card を全部そのまま残す。設定から外した出どころの card は消す
      // 一度見た質問（oqSeen・OQ_KEEP_MS の間）は、消えた後にまた出ても push しない
      let oqCfgRead = true;
      const oqCfg = await outsideFor(companyId).catch(e => { oqCfgRead = false; warn('mobile: outside questions config could not be read', { error: String(e?.message || e).slice(0, 200) }); return null; });
      const oqSources = oqCfg?.sources || {};
      const oqSnap = await st.get(companyId, 'oqSnap', {});
      const oqPrimed = await st.get(companyId, 'oqPrimed', {});
      const oqHidden = await st.get(companyId, 'oqHidden', {});
      const oqSeen = await st.get(companyId, 'oqSeen', {});
      const oqUnread = new Set();
      const oqRead = [];
      for (const [src, sc] of Object.entries(oqSources)) {
        const snap = oqSnap[src];
        if (!snap || now() - snap.at > OQ_STALE_MS) { oqUnread.add(src); continue; }
        const only = active.filter(([, b]) => sc.members.includes(b.userId)).map(([bid]) => bid);
        for (const item of snap.items) {
          const id = oqCardId(src, item.id);
          if (oqHidden[id] && now() - oqHidden[id] < OQ_HIDE_MS) continue;
          const card = outsideItemToCard(src, item, { label: sc.label });
          if (!card) continue;
          const seenKey = cardKeyOf('oq', companyId, id);
          items.push({ kind: 'oq', id, only, oq: oqMetaOf(src, item), oqItem: item, oqReturns: snap.returns === true && item.returns !== false, oqPush: !!oqPrimed[src] && !oqSeen[seenKey], card });
          oqSeen[seenKey] = now();
        }
        oqRead.push(src);
      }
      if (oqCfgRead) ok.add('oq');
      if (reports) { items.push(...reportsBeside(reports.items, items, { issueOf: id => index.byId.get(id) || null })); ok.add('report'); ok.add('report-digest'); }
      // 判断の前提（元の課題・経緯・今の状態・決めてほしい事）。作れなくても送る処理は止めない
      const agentName = id => (Array.isArray(agentsRead) ? agentsRead.find(a => a?.id === id)?.name : '') || '';
      // 前提を読む種類は、読めるまで「まだ読めていない」（判定の段が (a) を飛ばす）
      for (const it of items) if (BRIEF_KINDS.has(it.kind) && it.issueId && !it.card?.answerOnWeb) it.briefRead = false;
      await briefsFor(companyId, items, index, agentName).catch(e => warn('mobile: briefs could not be made', { error: String(e?.message || e).slice(0, 200) }));
      // 判定の段（judge-stage.mjs）: 送る直前に全部のカードを機械の判定に通し、当たった物は直させる間だけ出さない。判定不能の回は配信も削除もせず次の同期を待つ
      // judgeCards: false は試験用（判定の段より前からある試験の見本は、前提の無い短い問い）。worker はいつも判定する
      const judged = !judgeCards ? { show: items, stuck: null } : await judgeItems(companyId, items, { sent, ok, index, decisionsListed, agents: agentsRead }).catch(e => { warn('mobile: cards could not be judged', { error: String(e?.message || e).slice(0, 200) }); return null; });
      if (!judged) return { skipped: true, reason: 'judge-unavailable' };
      const linked = [];
      const audiences = new Map();
      const shown = judged.show;
      const putFailed = new Set();
      const look = await lookups(companyId, shown, sent, agentsRead);
      // 判断と質問は、答えに会社ごとの key が要るので key を持つ人だけ。宛先のある質問は宛先の人だけ
      // 項目ごとの可否のまとめ（押せる形）も、答えに会社ごとの key が要るので key を持つ人だけ
      const needsKey = it => it.kind === 'decision' || it.kind === 'case' || !!it.question || (it.kind === 'verdicts' && it.card.kind !== 'notice');
      const recipientsOf = it => (it.only ? it.only : active.filter(([, b]) => !needsKey(it) || validKey(keys, b.userId))
        .filter(([, b]) => !it.addressee || b.userId === it.addressee).map(([bid]) => bid));
      // 止まっている問いの一覧（stuckDigestPlan）: 1 日 1 回、直らないで止めたカードを、受け取るはずだった人ごとに 1 枚のお知らせにする。
      // 0.18.0: 直らない問いは印つきで元の問いのまま出す（judge-stage の park）ので、一覧の行は渡さない（空の一覧で前の日の一覧のカードも消える）
      // 判定の段が落ちた回も、その日の一覧はそのまま出し続ける（state から作る・読めた種類として数える）
      const stuckDigestState = await st.get(companyId, 'stuckDigest', {});
      const sd = stuckDigestPlan({ state: stuckDigestState, stuck: judged.stuck ? [] : null, nowMs: now(), userOf: row => recipientsOf(row.it).map(bid => bindings[bid]?.userId).filter(Boolean) });
      // 作った回は、送る前に中身を固めて書く（この後で回が落ちても、次の回に作り直して版を変え鳴らし直さない）
      let stuckDigestSaved = stuckDigestState;
      if (sd.fresh) stuckDigestSaved = await st.set(companyId, 'stuckDigest', sd.state).then(() => sd.state, e => { warn('mobile: stuck digest could not be saved', { error: String(e?.message || e).slice(0, 200) }); return stuckDigestState; });
      for (const it of sd.items) shown.push({ ...it, only: active.filter(([, b]) => b.userId === it.user).map(([bid]) => bid) });
      ok.add('stuck-digest');
      // 担当に戻せなかった問い（judge-stage.mjs の unreachable）: 一覧に沈めず、受け取るはずだった人ごとに「直してほしい」カードで出す。判定の段が落ちた回は足さず消さない
      const fixUrlBase = await issueUrlFor(companyId).catch(() => null);
      const fixes = fixPlan({ unreachable: judged.unreachable, userOf: it => recipientsOf(it).map(bid => bindings[bid]?.userId).filter(Boolean), hrefOf: u => (fixUrlBase && u.identifier ? `${fixUrlBase}/issues/${encodeURIComponent(u.identifier)}` : null) });
      if (fixes) { for (const it of fixes) shown.push({ ...it, only: active.filter(([, b]) => b.userId === it.user).map(([bid]) => bid) }); ok.add('fix'); }
      const stats = { put: 0, pushed: 0, deleted: 0 };
      // 前の回までに消せなかったカードを、新しく送る前に消し直す（送った記録から外れているので、ここでしか消えない）
      const undeleted = await st.get(companyId, 'undeleted', {});
      const undeletedBefore = JSON.stringify(undeleted);
      stats.deleted += await retryUndeleted(notify, undeleted);
      const receipts = await st.get(companyId, 'answerFailures', {});
      const applied = Object.values(await st.get(companyId,'appliedAnswers',{}));
      // 鍵が切れた時はカードを配らない。同期直前に押された回答を照合するため、
      // 旧版の宛先と版だけを cleared の既存の保持期間中に残す。
      const suspended=(key,prev,bid)=>{
        const version=recipsOf(prev)[bid];
        const user=bindings[bid]?.userId;
        if(!version||!user||bindings[bid].status!=='active')return;
        const hold=cleared[key]?.reason==='key-required'?cleared[key].hold??{}:{};
        hold[bid]={user,version,base:prev.bases?.[version]??prev.version};
        cleared[key]={at:now(),reason:'key-required',hold};
      };
      const current = new Set();
      for (const it of shown) {
        const key = cardKeyOf(it.kind, companyId, it.id); current.add(key); delete missing[key];
        const base = cardVersion(it.card);
        if (dismissed[key]) {
          if (dismissed[key].version === base) { // 取り下げた版のまま: 出さない（送った記録は取り下げの時に外した）
            known[key] = known[key] || iso();
            // 今も出ようとしている印は掃除で消さない（1 日に 1 回だけ「最後に見た」を書く・毎分は書かない）
            if (now() - (Number(dismissed[key].seenAt) || 0) >= DAY_MS) dismissed[key] = { ...dismissed[key], seenAt: now() };
            continue;
          }
          delete dismissed[key]; // 中身が変わった: また出す
        }
        const prev = sent[key];
        const bases = { ...(prev?.bases || {}) };
        // 前の形の記録（bases なし）から移る最初の回: 送っていた版はそのまま元の版だった
        if (prev && !prev.bases) for (const v of Object.values(recipsOf(prev))) if (v) bases[v] = v;
        const prevR = recipsOf(prev);
        // 前の回までに見ていない件だけが「新しく出た件」（宛先がまだ居なかった件も、見たことにする）
        const isNew = !known[key];
        known[key] = known[key] || iso();
        // 担当側の一覧が回答前のままでも、同じ本人の同じ依頼・版を配り直さない。
        // 別の宛先や一括判断の残りに、以前の回答を使わない。
        const want = recipientsOf(it).filter(bid=>!applied.some(r=>r.cardId===key && r.base===base &&
          r.issueId===(it.issueId||null) && r.bindingId===bid && r.userId===bindings[bid]?.userId && now()-r.at<=USED_KEEP_MS));
        if (work) audiences.set(key,new Set(want.map(b=>bindings[b]?.userId)));
        const nextR = {}; // 送り先ごとに、その人の受信箱にある版
        const versioned=[];
        const pushedTo = new Set(it.kind === 'decision' && prev?.version === base ? prev.pushedTo || [] : []);
        for (const bid of want) {
          const had = Object.hasOwn(prevR, bid);
          // 受け取る人ごとの飾り（docs/design/2026-11-22-app-card-ux.md 2.0）。照合は元の版（base）で行う
          // 判定の段が付けた印（足りない所）は飾りに足す。照合の元の版（base）には入れない（押せる操作は変えない）
          let card = ensureClosable(applyMark(applyAdd(look.decorate(key, bid, it, base), it.aiAdd), it.mark));
          // 現在も開いている同じ質問・同じ宛先だけ。送る版が変わり、旧版の既読印は引き継がれない。
          const receipt = receipts[JSON.stringify([bid,key])];
          const failed = receipt && receipt.base===base && receipt.user===bindings[bid]?.userId;
          if (failed) {
            const label = card.actions.find(x=>x.id===receipt.choice)?.label;
            const text = [label ? '前回の選択「'+label+'」' : '前回の回答', receipt.hint, receipt.uncertain ? '元の仕事で未反映と確認できるまで再送しないでください。' : '内容を確かめ、もう一度下から選んでください。'].filter(Boolean).join('。');
            card = { ...card, failureAt:receipt.at, sections: [{kind:'caution', label:receipt.uncertain?'回答の反映を確認できません':'回答の反映に失敗しました', text}, ...(card.sections || [])] };
          }
          const version = cardVersion(failed ? {card,attempt:receipt.at} : card);
          // 照合の情報だけを追加した時に、既読印を解除したり再通知したりしない。
          card = {...card, requestVersion:base};
          bases[version] = base;
          const metadataOnly=had && prevR[bid]===version;
          if (metadataOnly && prev.versioned?.includes(bid)) { nextR[bid]=version; versioned.push(bid); continue; }
          // push するのは、入れた後に新しく出た件だけ（初回・中身の更新・後から結びついた人・key を承認した時点で open の判断には push しない）
          const k = it.kind === 'decision' ? validKey(keys, bindings[bid].userId) : null;
          // 外の質問は、その出どころの一覧を最初に読み終えた後に新しく出た件だけ push する（入れた時に開いていた件は受信箱に入れるだけ）
          const wantsPush = it.kind === 'oq' ? it.oqPush && isNew : it.kind === 'stopped' || it.kind === 'report' || it.kind === 'report-digest' || it.kind === 'stuck-digest' ? !!it.push : primed && isNew && it.kind !== 'notice' && (it.kind !== 'case' || casePrimed) && (it.kind !== 'decision' || !k?.grantedAt || Date.parse(it.createdAt || 0) >= Date.parse(k.grantedAt)) && (!it.card?.answerOnWeb || it.quiet || Date.parse(it.card.createdAt || 0) >= linkSince) && (!it.quiet || (it.kind === 'mine' ? it.handedAt || 0 : Date.parse(it.card.createdAt || 0) || 0) >= gapsSince);
          try {
            const announce = !metadataOnly && !failed && wantsPush;
            const shared = announce && it.sourceCommentId && ensureReply && await ensureReply(companyId, notify, it.issueId, bid, it.sourceCommentId);
            const push = announce && !shared;
            await notify.putCard({ bindingId: bid, cardId: key, version, push, card });
            versioned.push(bid);
            nextR[bid] = version; stats.put++; if (push) stats.pushed++;
            if (it.kind === 'decision' && push) pushedTo.add(bid);
            if (undeleted[key]?.[bid]) { delete undeleted[key][bid]; if (!Object.keys(undeleted[key]).length) delete undeleted[key]; } // 新しく送れた: 古いカードは上書きされた（消し直すと新しい方を消す）
          } catch (e) {
            putFailed.add(key);
            if (e?.status === 404 || e?.status === 410) { bindings[bid].status = 'revoked'; bindings[bid].updatedAt = iso(); }
            else if (had) nextR[bid] = prevR[bid]; // 古い版のまま残っている（その人には次の回に送り直す・押されても版の違いで反映しない）
            warn('mobile: card could not be sent', { status: e?.status ?? null });
          }
        }
        if (work) for (const bid of want) {
          if (nextR[bid] && bindings[bid]?.status === 'active') linked.push({ bindingId: bid, userId: bindings[bid].userId, item: it, cardId: key, requestVersion:bases[nextR[bid]] });
        }
        for (const bid of Object.keys(prevR)) {
          if (want.includes(bid)) continue;
          if(needsKey(it)&&!validKey(keys,bindings[bid]?.userId))suspended(key,prev,bid);
          if (await deleteOne(notify, bid, key)) stats.deleted++; else noteUndeleted(undeleted, key, [bid]);
        }
        const shown = decorate(it.card).actions || [];
        const actions = shown.map(a => a.id);
        const needsNote = shown.filter(a => a.needsNote).map(a => a.id);
        // 今配っている版（nextR）は必ず残し、ほかの版を新しい方から残す
        const live = new Set(Object.values(nextR));
        const keep = [...live, ...Object.keys(bases).filter(v => !live.has(v)).slice(-Math.max(0, BASES_KEEP - live.size))];
        const inputs = (it.card.inputs || []).map(i => i.id);
        if (Object.keys(nextR).length) sent[key] = { kind: it.kind, id: it.id, issueId: it.issueId || null, wakes: !!it.wakes, ...(it.question ? { question: it.question } : {}), ...(it.oq ? { oq: it.oq } : {}), ...(it.verdicts ? { verdicts: it.verdicts } : {}), version: base, bases: Object.fromEntries(keep.map(v => [v, bases[v]])), talk: look.talkOf(key), actions, needsNote, inputs, recipients: nextR, firstSentAt: prev?.firstSentAt || iso() };
        else delete sent[key];
        if(sent[key])sent[key].versioned=versioned;
        if (sent[key] && pushedTo.size) {
          const activePush = [...pushedTo].filter(bid => nextR[bid]);
          if (activePush.length) sent[key].pushedTo = activePush;
        }
      }
      const resolvedCards = new Set();
      // 片付いた件（読めた種類で、2 回続けて見えなかったもの）を消す。無いことが確かな種類と前の形の id は 1 回で消す
      for (const key of new Set([...Object.keys(sent), ...Object.keys(known), ...Object.keys(missing)])) {
        if (current.has(key)) continue;
        const kind = kindOfCardKey(key);
        if (!ok.has(kind)) continue;
        // 外の質問: 一覧が届いていない・古い出どころの card は消さない（設定から外した出どころの card は消す）
        if (kind === 'oq' && oqUnread.has(sent[key]?.oq?.source)) continue;
        const miss = (missing[key] || 0) + 1;
        if (!judged.limited?.has(key) && miss < MISSES_TO_RESOLVE && !sure.has(kind) && companyOfCardKey(key) === companyId) { missing[key] = miss; continue; }
        if (sent[key]) {
          if (!sure.has(kind)) resolvedCards.add(key);
          const r = await removeCard(notify, key, sent[key]);
          stats.deleted += r.deleted; noteUndeleted(undeleted, key, r.failed);
          if (sure.has(kind) && ['decision','case'].includes(kind)) {
            for(const bid of Object.keys(recipsOf(sent[key])))suspended(key,sent[key],bid);
          } else cleared[key]={at:now(),reason:'already-resolved'};
          delete sent[key];
        }
        delete known[key]; delete missing[key]; delete dismissed[key];
      }
      if (work) {
        // 「あなたの番」は通知のための要約。通知しない状態も、本人のタスクには必要。
        const assigned = [...index.byId.values()].filter(i =>
          i.assigneeUserId && !i.conversationAgentId && OPEN_ISSUE_STATUSES.includes(i.status));
        for (const [bindingId, { userId }] of active) {
          const rows = assigned.filter(i => i.assigneeUserId === userId);
          if (rows.length) linked.push({bindingId, userId, item:{kind:'mine', only:[bindingId], rows}});
        }
        await work.cards(companyId, linked, { issues:index.byId, complete:ok.has('interaction'), resolvedCards, audiences });
      }
      for (const [k, v] of Object.entries(cleared)) if (now() - v.at > USED_KEEP_MS) delete cleared[k];
      // 送れた人を「鳴らし終えた」にする。送りが落ちた人は、次の回に同じ版で送り直して鳴らす（作り直さない・同じ日に 2 枚にしない: id は日と人で決まる）。
      // ほかの状態の保存（look.save・reports.save）より先に書く（それらが落ちた回に、次の回でもう 1 回鳴らさないように）
      if (stuckDigestSaved === sd.state) {
        const delivered = stuckDigestDelivered(sd.state, sd.items, it => putFailed.has(cardKeyOf('stuck-digest', companyId, it.id)));
        if (delivered !== sd.state) await st.set(companyId, 'stuckDigest', delivered).catch(e => warn('mobile: stuck digest could not be saved', { error: String(e?.message || e).slice(0, 200) }));
      }
      // 止まりの行を鳴らし終えた印（同じ止まりで重ねない）。送りが落ちた回は次の回に鳴らし直す。行が無くなったら印も消す（また止まったら鳴らす）
      const watchPushed = watchItem && !putFailed.has(cardKeyOf('stopped', companyId, 'watch')) ? Object.fromEntries(watchRows.map(r => [r.key, true])) : watchItem ? (watchState.pushed || {}) : {};
      if (JSON.stringify(watchPushed) !== JSON.stringify(watchState.pushed || {})) await st.set(companyId, 'watchStopped', { ...watchState, pushed: watchPushed }).catch(e => warn('mobile: watch state could not be saved', { error: String(e?.message || e).slice(0, 200) }));
      await look.save(sent);
      if (reports) await reports.save(putFailed);
      for (const bid of toRevoke) await notify.revokeBinding(bid).catch(e => warn('mobile: revoke failed', { status: e?.status ?? null }));
      await st.set(companyId, 'bindings', bindings);
      await st.set(companyId, 'sent', sent);
      let pruned=false;
      for (const id of Object.keys(receipts)) {
        const [bid,cardId]=JSON.parse(id);
        if (receipts[id].waitForKey && bindings[bid]?.status==='active' && bindings[bid]?.userId===receipts[id].user &&
            (!validKey(keys,receipts[id].user)||putFailed.has(cardId)||!ok.has(kindOfCardKey(cardId)))) continue;
        if (!recipsOf(sent[cardId])[bid] || sent[cardId].version !== receipts[id].base) {
          delete receipts[id]; pruned=true;
        }
      }
      if(pruned) await st.set(companyId,'answerFailures',receipts);
      await st.set(companyId, 'known', known);
      await st.set(companyId, 'missing', missing);
      await st.set(companyId, 'cleared', cleared);
      const dismissedNow = pruneDismissed({ dismissed, nowMs: now() }).dismissed;
      if (JSON.stringify(dismissedNow) !== dismissedBefore) await st.set(companyId, 'dismissed', dismissedNow);
      const undeletedNow = pruneUndeleted(undeleted, now());
      if (JSON.stringify(undeletedNow) !== undeletedBefore) await st.set(companyId, 'undeleted', undeletedNow);
      // card がある間は、最後の card が片付いた後にも 1 回は押された操作を取りに行く印を立てる
      if (Object.values(sent).some(x => x.actions.length) && !(await st.get(companyId, 'drain', false))) await st.set(companyId, 'drain', true);
      if (ok.has('stopped')) {
        // card が消えた（2 回続けて 0 人）ら止まりを終える。続いている間は始まりの時刻と push した日を覚える
        // 終わった止まりは空の {} で書く（本体の状態の値に null を書くと sync ごと落ちた・2026-11-25 止まりの無い会社で）
        await st.set(companyId, 'stopped', sent[stoppedKey] || current.has(stoppedKey) ? stoppedState : {});
        if (!stoppedPrimed) await st.set(companyId, 'stoppedPrimed', { at: now(), keys: Object.keys(stoppedSeenNow) });
      }
      if (!primed && READ_KINDS.every(k => ok.has(k))) await st.set(companyId, 'primed', true);
      if (!casePrimed && caseAll) await st.set(companyId, 'caseReady', true);
      if (oqRead.some(src => !oqPrimed[src])) await st.set(companyId, 'oqPrimed', { ...Object.fromEntries(Object.keys(oqPrimed).filter(k => Object.hasOwn(oqSources, k)).map(k => [k, true])), ...Object.fromEntries(oqRead.map(k => [k, true])) });
      for (const [k, v] of Object.entries(oqHidden)) if (now() - v >= OQ_HIDE_MS) delete oqHidden[k];
      await st.set(companyId, 'oqHidden', oqHidden);
      for (const [k, v] of Object.entries(oqSeen)) if (now() - v > OQ_KEEP_MS) delete oqSeen[k];
      await st.set(companyId, 'oqSeen', oqSeen);
      await pruneOq(companyId);
      return stats;
    });
  }

  // 1 枚を消す。消えた・もう無い（404/410）は true。落ちた時は false（呼び手が「消せなかったカード」に残し、次の回にやり直す）
  const deleteOne = (notify, bid, key) => notify.deleteCard({ bindingId: bid, cardId: key }).then(() => true, e => {
    if (e?.status === 404 || e?.status === 410) return true;
    warn('mobile: card could not be deleted', { status: e?.status ?? null });
    return false;
  });
  const noteUndeleted = (undeleted, key, bids) => { if (bids.length) undeleted[key] = { ...(undeleted[key] || {}), ...Object.fromEntries(bids.map(b => [b, undeleted[key]?.[b] || now()])) }; };
  // 送った記録の送り先全部から消す。戻り値 { deleted: 消せた数, failed: [消せなかった bindingId] }
  async function removeCard(notify, key, s) {
    let deleted = 0; const failed = [];
    for (const bid of Object.keys(recipsOf(s))) { if (await deleteOne(notify, bid, key)) deleted++; else failed.push(bid); }
    return { deleted, failed };
  }
  // 消せなかったカードを消し直す（undeleted を書き換える）。戻り値: 消せた数
  async function retryUndeleted(notify, undeleted) {
    let n = 0;
    for (const [key, bids] of Object.entries(undeleted)) {
      for (const bid of Object.keys(bids || {})) if (await deleteOne(notify, bid, key)) { delete bids[bid]; n++; }
      if (!Object.keys(bids || {}).length) delete undeleted[key];
    }
    return n;
  }

  // 持ち主の答えで、押せないお知らせを取り下げる（0.21.0）。持ち主 = 会社の有効な member で役割が owner の人（本体の actor の userId）。
  // 消してよいのは送った記録で押す口（actions）が空で、種類が DISMISSABLE_KINDS の物だけ。取り下げた時の版を印に残し、同じ版は二度と出さない
  // 戻り値: { ok: true, key, version } か { ok: false, reason: owner-only | bad-key | not-found | not-dismissable | not-configured }
  async function dismiss(companyId, { userId = null, key = null, reportKey = null, reason = '' } = {}) {
    if (typeof userId !== 'string' || !userId) return { ok: false, reason: 'owner-only' };
    const role = (await activeMembers(companyId)).get(userId);
    if (role !== 'owner') return { ok: false, reason: 'owner-only' };
    const cardKey = dismissKeyOf(companyId, { key, reportKey });
    if (!cardKey) return { ok: false, reason: 'bad-key' };
    return serial(companyId, async () => {
      const sent = await st.get(companyId, 'sent', {});
      const s = sent[cardKey];
      if (!s) {
        const mark = (await st.get(companyId, 'dismissed', {}))[cardKey];
        return mark ? redismiss(companyId, cardKey, mark) : { ok: false, reason: 'not-found' };
      }
      const kind = kindOfCardKey(cardKey);
      if (!DISMISSABLE_KINDS.includes(kind) || !Array.isArray(s.actions) || s.actions.length) return { ok: false, reason: 'not-dismissable' };
      const notify = await notifyFor(companyId);
      if (!notify) return { ok: false, reason: 'not-configured' };
      const undeleted = await st.get(companyId, 'undeleted', {});
      const { failed } = await removeCard(notify, cardKey, s);
      // 消せなかった送り先は「消せなかったカード」に残し、毎回の sync で消し直す。印は書く（次の sync で出し直さない）が、答えは失敗にする（持ち主に「閉じた」と言わせない）
      noteUndeleted(undeleted, cardKey, failed);
      delete sent[cardKey];
      const at = now();
      const p = pruneDismissed({
        dismissed: { ...(await st.get(companyId, 'dismissed', {})), [cardKey]: { version: s.version, at } },
        log: [{ at: new Date(at).toISOString(), key: cardKey, kind, version: s.version, userId, reason: String(reason || '').replace(/\s+/g, ' ').trim().slice(0, DISMISS_REASON_MAX), ...(failed.length ? { pending: failed.length } : {}) }, ...(await st.get(companyId, 'dismissLog', []))],
        nowMs: at,
      });
      await st.set(companyId, 'sent', sent);
      await st.set(companyId, 'dismissed', p.dismissed);
      await st.set(companyId, 'dismissLog', p.log);
      if (failed.length) await st.set(companyId, 'undeleted', pruneUndeleted(undeleted, at));
      return failed.length ? { ok: false, reason: 'notify-failed', key: cardKey, version: s.version, pending: failed.length } : { ok: true, key: cardKey, version: s.version };
    });
  }
  // 取り下げ済みの key をもう一度呼んだ時: 消せなかった送り先が残っていれば今消し直す。残りが無ければ取り下げ済みとして ok
  async function redismiss(companyId, cardKey, mark) {
    const undeleted = await st.get(companyId, 'undeleted', {});
    if (!undeleted[cardKey]) return { ok: true, key: cardKey, version: mark.version, already: true };
    const notify = await notifyFor(companyId);
    if (!notify) return { ok: false, reason: 'not-configured' };
    await retryUndeleted(notify, { [cardKey]: undeleted[cardKey] }).then(() => { if (!Object.keys(undeleted[cardKey]).length) delete undeleted[cardKey]; });
    await st.set(companyId, 'undeleted', undeleted);
    const pending = Object.keys(undeleted[cardKey] || {}).length;
    return pending ? { ok: false, reason: 'notify-failed', key: cardKey, version: mark.version, pending } : { ok: true, key: cardKey, version: mark.version, already: true };
  }

  // 押す操作のある card だけを数える（お知らせしか無い間は取りに行かない）
  const hasOpenCards = async companyId => Object.values(await st.get(companyId, 'sent', {})).some(s => Array.isArray(s.actions) && s.actions.length > 0);

  // 読み直した項目ごとの可否のまとめの card → その中身の依頼（card の hash に入れないよう、card の外に持つ）
  const verdictEntries = new WeakMap();
  // 今の件を読み直して card にする（片付いていれば null）
  async function currentCard(companyId, s, presserKey, oqSource = null) {
    if (s.kind === 'oq') {
      if (!oqSource || !s.oq?.itemId) return null;
      const snap = (await st.get(companyId, 'oqSnap', {}))[s.oq.source];
      if (!snap || now() - snap.at > OQ_STALE_MS) { const e = new Error('outside questions are stale'); e.status = 0; throw e; }
      const item = snap.items.find(x => x?.id === s.oq.itemId);
      return item ? outsideItemToCard(s.oq.source, item, { label: oqSource.label }) : null;
    }
    if (s.kind === 'approval') {
      const a = await ctx.approvals.get(s.id, companyId);
      return a && a.status === 'pending' ? approvalToCard(a, { sendKeys: await sendKeysFor(companyId) }) : null;
    }
    if (s.kind === 'interaction') {
      const i = (await ctx.issues.listInteractions(s.issueId, companyId)).find(x => x.id === s.id);
      return i && i.status === 'pending' ? interactionToCard(i) : null;
    }
    if (s.kind === 'decision') {
      const dc = await decisionsFor(companyId);
      if (!dc || !presserKey) return null;
      const d = (await dc.listOpen(companyId, presserKey)).find(x => x.id === s.id);
      return d ? decisionToCard(d) : null;
    }
    if (s.kind === 'verdicts') {
      // 送った時のまとめ（覚えの課題と依頼）だけを、送った時と同じ並びで読み直す。後から増えた依頼は入れない（見た物だけを認める）
      const m = s.verdicts;
      if (!m || !Array.isArray(m.members) || !m.members.length) return null;
      const lists = new Map(); const entries = [];
      for (const x of m.members) {
        if (!lists.has(x.issueId)) lists.set(x.issueId, await ctx.issues.listInteractions(x.issueId, companyId));
        const i = lists.get(x.issueId).find(y => y.id === x.id);
        if (i && i.status === 'pending') entries.push({ issueId: x.issueId, identifier: x.identifier, interaction: i });
      }
      const card = verdictsCard({ id: s.id, label: m.label, href: m.href, canAnswer: m.canAnswer, entries, later: await st.get(companyId, 'verdictsLater', {}) });
      if (card) verdictEntries.set(card, entries);
      return card;
    }
    if (s.kind === 'case') {
      const is = await ctx.issues.get(s.id, companyId);
      if (!is || is.status !== 'in_review' || is.conversationAgentId || is.originKind === CHAT_ORIGIN_KIND) return null;
      const k = caseOf(is, await ctx.issues.listComments(s.id, companyId));
      return k ? caseToCard({ id: is.id, title: is.title, assigneeAgentId: is.assigneeAgentId || null }, k) : null;
    }
    return null;
  }

  // 件の課題の担当の AI を確かにする（押した時）。件を書いた担当（最後にコメントした担当）が先に当たる
  async function ensureCaseAgent(companyId, issueId) {
    const is = await Promise.resolve().then(() => ctx.issues.get(issueId, companyId)).catch(() => null);
    // 定期実行の回で担当の AI が居ない時だけ、同じ routine の開いた回を読む（押した時だけなので回ごとの費用は無い）。
    // 一覧は originId で絞れない（plugin の口の originKind は plugin の物だけ）ので、状態ごとに 1 回の一覧で全部（上限 OPEN_LIST_LIMIT 件）読む。
    // 200 件だけだと、開いた課題が 200 件を超える会社（12-08 に blocked が 198 件の会社があった）で同じ routine の回を取りこぼす（0.16.1）
    const siblings = [];
    if (is && !is.assigneeAgentId && is.originKind === 'routine_execution' && is.originId) {
      for (const status of OPEN_ISSUE_STATUSES) {
        const page = await Promise.resolve().then(() => ctx.issues.list({ companyId, status, limit: OPEN_LIST_LIMIT })).catch(() => null);
        if (!Array.isArray(page)) { warn('mobile: routine runs could not be listed', { status }); continue; }
        siblings.push(...page.filter(x => x?.originId === is.originId && !siblings.some(y => y.id === x.id)));
        if (page.length >= OPEN_LIST_LIMIT) warn('mobile: routine runs were not all read', { status, limit: OPEN_LIST_LIMIT });
      }
    }
    return ensureAgent(companyId, is, { siblings });
  }
  // 付け直した担当を課題の id つきで起こす（人の名義の一言の起こしは、付け直す前の担当の有無で本体が決めるため、付け直した時だけ重ねる）。
  // 起こしが断られても反映は済んでいるので、ログだけ残す（担当を付けた課題は、本体の割り当ての起こしでも拾われる）
  async function wakeCase(companyId, issueId, actionId) {
    await Promise.resolve().then(() => ctx.issues.requestWakeup(issueId, companyId, { idempotencyKey: `case-go:${issueId}:${actionId}`, reason: 'owner answered the case card' }))
      .catch(e => warn('mobile: agent could not be woken after the case was answered', { error: String(e?.message || e).slice(0, 200) }));
  }

  // 承認・却下を押した人の名義で決め、依頼した担当を元の課題つきで起こす（approval-decide.mjs）。key が無い人は SDK の口で決める
  async function decideApprovalAs(companyId, { approvalId, action, userId, note }) {
    const key = validKey(await st.get(companyId, 'decisionKeys', {}), userId)?.key || null;
    const dc = key ? await decisionsFor(companyId).catch(() => null) : null;
    return decideApproval({ ctx, dc, key, companyId, approvalId, action, userId, note, warn });
  }

  // 共通の操作を本体に反映する（押した人の名義）。docs/design/2026-11-22-app-card-ux.md 2.1
  async function applyCommon(companyId, s, a, b, note, key, cur, base) {
    const issueId = s.issueId || cur.origin?.issueId || null;
    // 人の名義のコメントは、課題が開いていて担当がいれば本体が担当を 1 回起こす（明示の requestWakeup は重ねない）。
    // 本体が起こす判断（wake_origin_agent）では、人の名義にせず plugin の名義で書く（2 回起こさない）
    const comment = (text, asUser) => (issueId ? ctx.issues.createComment(issueId, text, companyId, asUser ? { actorUserId: b.userId } : undefined).catch(e => warn('mobile: comment could not be written', { error: String(e?.message || e).slice(0, 200) })) : null);
    if (a.actionId === AIO.refresh) {
      if (!issueId) return { ok: false, reason: 'no-issue' };
      await comment('アプリから: この判断を最新にしてください。課題のコメントと、後から届いたメールを読み直し、判断が変わるなら今の判断を取り消して作り直してください。要らなくなったなら取り消してください。変わらないなら「変わりません」と返してください。', true);
      const refreshing = await st.get(companyId, 'refreshing', {});
      (refreshing[a.cardId] = refreshing[a.cardId] || {})[a.bindingId] = { at: now(), base };
      await st.set(companyId, 'refreshing', refreshing);
      return { ok: true, applied: true, keep: true }; // card は消さない（担当が作り直すまで残す）
    }
    if (a.actionId === AIO.none || a.actionId === AIO.resolve) {
      const talked = s.talk?.[a.bindingId] || '';
      const reason = a.actionId === AIO.none ? `どれでもない: ${note}` : `話で解決: ${note || talked || '（理由なし）'}`;
      // 件カード: 理由を押した人の名義の一言にして、担当に返す（未着手に戻す・1 回の更新）
      if (s.kind === 'case' && a.actionId === AIO.none && key) {
        const got = await ensureCaseAgent(companyId, s.id);
        if (!got.agentId) return { ok: false, reason: 'no-agent' };
        await (await decisionsFor(companyId)).moveIssue(s.id, { status: 'todo', comment: reason }, key);
        if (got.reassigned) await wakeCase(companyId, s.id, a.id);
        return { ok: true, applied: true };
      }
      if (s.kind === 'decision' && key) {
        await (await decisionsFor(companyId)).dismiss(s.id, { reason }, key);
        await comment(`アプリから「${a.actionId === AIO.none ? 'どれでもない' : '解決にする'}」で閉じました。${reason}`, !s.wakes);
        return { ok: true, applied: true };
      }
      if (s.kind === 'interaction' && s.question && a.actionId === AIO.none && s.question.free && key) {
        await (await decisionsFor(companyId)).respond(s.issueId, s.id, { questionId: s.question.id, optionId: s.question.free, otherText: reason }, key);
        return { ok: true, applied: true };
      }
      if (s.kind === 'interaction' && !s.question && a.actionId === AIO.none) {
        const r = await ctx.issues.respondInteraction(s.issueId, s.id, { action: 'reject', actorUserId: b.userId, reason }, companyId);
        return { ok: true, applied: !!r?.applied };
      }
    }
    return { ok: false, reason: 'unknown-action' };
  }

  // ---- 外の質問の答えの受け渡し（outside-questions.mjs）----
  // 回ごとの片付け（serial の中から呼ぶ）: 待ちの答え・届いた結果・やり直しの印は OQ_KEEP_MS で捨てる（押された操作が二度と来なくても残り続けない）。
  // 待ちの答えが無くなった結果も捨てる。変わった物だけ書く
  async function pruneOq(companyId) {
    const pending = await st.get(companyId, 'oqPending', {});
    const results = await st.get(companyId, 'oqResults', {});
    const retry = await st.get(companyId, 'oqRetry', {});
    const unsure = await st.get(companyId, 'oqUnsure', {});
    let dp = false, dr = false, dt = false, du = false;
    for (const [k, v] of Object.entries(pending)) if (!(now() - (v?.at || 0) <= OQ_KEEP_MS)) { delete pending[k]; dp = true; }
    for (const [k, v] of Object.entries(results)) if (!pending[k] || !(now() - (v?.at || 0) <= OQ_KEEP_MS)) { delete results[k]; dr = true; }
    for (const [k, v] of Object.entries(retry)) if (!(now() - (v || 0) <= OQ_KEEP_MS)) { delete retry[k]; dt = true; }
    for (const [k, v] of Object.entries(unsure)) if (!(now() - (v || 0) <= OQ_KEEP_MS)) { delete unsure[k]; du = true; }
    if (dp) await st.set(companyId, 'oqPending', pending);
    if (dr) await st.set(companyId, 'oqResults', results);
    if (dt) await st.set(companyId, 'oqRetry', retry);
    if (du) await st.set(companyId, 'oqUnsure', unsure);
  }
  // 一覧が古い・設定が読めない間のやり直し: 最初にやり直した時刻を覚え、OQ_RETRY_MS を過ぎたら「今は送れない」で返す（card は残り、押し直せる）
  async function oqRetryOrGiveUp(companyId, a) {
    const retry = await st.get(companyId, 'oqRetry', {});
    if (!retry[a.id]) { retry[a.id] = now(); await st.set(companyId, 'oqRetry', retry); return { ok: false, reason: 'unavailable', retry: true }; }
    if (now() - retry[a.id] < OQ_RETRY_MS) return { ok: false, reason: 'unavailable', retry: true };
    delete retry[a.id]; await st.set(companyId, 'oqRetry', retry);
    return { ok: false, reason: 'unavailable' };
  }
  const answeredPayload = (a, b, s, answer) => ({ v: 1, source: s.oq.source, answerId: a.id, itemId: s.oq.itemId, userId: b.userId, answer });
  // 1 回目: 待ちの記録を残してから出来事を出す（出せなくても待ちのまま。次の回に出し直す）
  async function oqHandOver(companyId, a, b, s, answer) {
    const pending = await st.get(companyId, 'oqPending', {});
    const payload = answeredPayload(a, b, s, answer);
    pending[a.id] = { at: now(), sentAt: now(), cardId: a.cardId, payload };
    await st.set(companyId, 'oqPending', pending);
    await emitEvent(OQ_EVENTS.answered, companyId, payload).catch(e => warn('mobile: outside answer could not be handed over', { error: String(e?.message || e).slice(0, 200) }));
    return { ok: false, reason: 'pending', retry: true };
  }
  // 2 回目から: 結果が届いていれば返す。届かないまま OQ_WAIT_MS を過ぎたら「今は送れない」で返す。待つ間は OQ_RESEND_MS ごとに出し直す
  async function oqFollow(companyId, a, pending) {
    const results = await st.get(companyId, 'oqResults', {});
    const r = results[a.id];
    const finish = async out => {
      const p = await st.get(companyId, 'oqPending', {}); delete p[a.id]; await st.set(companyId, 'oqPending', p);
      const rs = await st.get(companyId, 'oqResults', {}); delete rs[a.id]; await st.set(companyId, 'oqResults', rs);
      const used = await st.get(companyId, 'used', {}); used[a.id] = now(); await st.set(companyId, 'used', used);
      const unsure = await st.get(companyId, 'oqUnsure', {});
      const uid = oqCardId(pending.payload.source, pending.payload.itemId);
      if (out.reason === OQ_UNSURE_REASON) unsure[uid] = now(); else delete unsure[uid];
      await st.set(companyId, 'oqUnsure', unsure);
      if (out.ok || out.drop) { const hidden = await st.get(companyId, 'oqHidden', {}); hidden[oqCardId(pending.payload.source, pending.payload.itemId)] = now(); await st.set(companyId, 'oqHidden', hidden); }
      return out;
    };
    if (r) return finish(oqResultOutcome(r.status));
    if (now() - pending.at > OQ_WAIT_MS) return finish({ ok: false, reason: 'unavailable' });
    if (now() - pending.sentAt >= OQ_RESEND_MS) {
      const p = await st.get(companyId, 'oqPending', {});
      if (p[a.id]) { p[a.id].sentAt = now(); await st.set(companyId, 'oqPending', p); }
      await emitEvent(OQ_EVENTS.answered, companyId, pending.payload).catch(e => warn('mobile: outside answer could not be handed over', { error: String(e?.message || e).slice(0, 200) }));
    }
    return { ok: false, reason: 'pending', retry: true };
  }
  // 出来事の受け手（worker.mjs が、本体の付けた出どころの id と一緒に呼ぶ）
  const outsideApi = {
    // 質問の一覧: 設定にある出どころの物だけを覚える（形の違う一覧は捨てる・前の一覧を残す）
    async onSnapshot(companyId, source, payload) {
      const cfg = await outsideFor(companyId).catch(() => null);
      if (!cfg?.sources?.[source]) return { ok: false, reason: 'unknown-source' };
      const items = itemsOfSnapshot(payload);
      if (!items) { warn('mobile: outside questions payload rejected', { source }); return { ok: false, reason: 'invalid' }; }
      return serial(companyId, async () => {
        const snap = await st.get(companyId, 'oqSnap', {});
        for (const k of Object.keys(snap)) if (!Object.hasOwn(cfg.sources, k)) delete snap[k];
        snap[source] = { at: now(), items, ...(returnsOfSnapshot(payload) ? { returns: true } : {}) };
        await st.set(companyId, 'oqSnap', snap);
        return { ok: true, items: items.length };
      });
    },
    // 答えの結果: その出どころに渡した待ちの答えの物だけを覚える（ほかの plugin が結果を名乗っても使わない）
    async onResult(companyId, source, payload) {
      if (!payload || payload.v !== 1 || typeof payload.answerId !== 'string' || !OQ_RESULTS.has(payload.status)) return { ok: false, reason: 'invalid' };
      return serial(companyId, async () => {
        const pending = (await st.get(companyId, 'oqPending', {}))[payload.answerId];
        if (!pending || pending.payload.source !== source) return { ok: false, reason: 'unknown-answer' };
        const results = await st.get(companyId, 'oqResults', {});
        results[payload.answerId] = { status: payload.status, at: now() };
        await st.set(companyId, 'oqResults', results);
        return { ok: true };
      });
    },
  };

  // 許可の一覧 1〜6。満たさない時は { ok: false, reason }
  async function applyAction(companyId, a, capture = null) {
    const used = await st.get(companyId, 'used', {});
    if (!a || typeof a.id !== 'string' || !a.id) return { ok: false, reason: 'invalid' };
    // 5（後半）: 操作の id で二重の反映を止める
    if (used[a.id]) return { ok: false, reason: 'duplicate' };
    // 外の質問の出どころへ渡した答え: 確かめは渡す前に済んでいる。結果を待つ・返すだけ（済んだ質問は card が先に消えていることがある）
    const oqPend = (await st.get(companyId, 'oqPending', {}))[a.id];
    if (oqPend) return oqFollow(companyId, a, oqPend);
    const sent = await st.get(companyId, 'sent', {});
    const bindings = await st.get(companyId, 'bindings', {});
    // 1: plugin 自身が送った card
    const s = sent[a.cardId];
    if (!s) return { ok: false, reason: (await st.get(companyId, 'cleared', {}))[a.cardId]?.reason || 'unknown-card' }; // 片付いた件は「もう決まっている」
    const recips = recipsOf(s);
    // 2: 宛先の本人で、結びつけが有効
    const b = bindings[a.bindingId];
    if (!b || b.status !== 'active') return { ok: false, reason: 'binding-inactive' };
    if (!Object.hasOwn(recips, a.bindingId)) return { ok: false, reason: 'not-recipient' };
    const members = await activeMembers(companyId);
    if (!members.has(b.userId)) return { ok: false, reason: 'binding-inactive' };
    // 5（前半）: 押してから 24 時間以内
    const t = Date.parse(a.pressedAt);
    if (!Number.isFinite(t) || now() - t > ACTION_TTL_MS || t - now() > 5 * 60 * 1000) return { ok: false, reason: 'expired' };
    // 旧版からの試行回数を引き継ぐ。待機中は送信先への問い合わせも増やさない。
    if (s.kind === 'interaction' && s.question) {
      const retry = (await st.get(companyId, 'dnsRetries', {}))[a.id];
      if (retry?.nextAt > now()) return {ok:false,reason:'unavailable',retry:true};
    }
    // 4: card の actions[] にある操作
    if (!s.actions.includes(a.actionId)) return { ok: false, reason: 'unknown-action' };
    const note = typeof a.values?.note === 'string' ? a.values.note.trim().slice(0, 2000) : '';
    if (s.needsNote.includes(a.actionId) && !note) return { ok: false, reason: 'note-required' };
    let key = null;
    if (s.kind === 'decision' || s.kind === 'case' || s.question || s.kind === 'verdicts') {
      key = validKey(await st.get(companyId, 'decisionKeys', {}), b.userId)?.key || null;
      if (!key) return { ok: false, reason: 'key-required' }; // 承認し直してください
    }
    if ((s.kind === 'case' || s.kind === 'verdicts') && !(await decisionsFor(companyId).catch(() => null))) return { ok: false, reason: 'unavailable', retry: true };
    // 外の質問: 答える人は設定の出どころの members の本人だけ。答えを、使った印を付ける前に組んで確かめる。
    // 出どころへ渡した答え（oqPending）は、出どころの結果（oqResults）が届くまで返さずに次の回へ回す（版の照合より先に見る: 済んだ質問は一覧から消えるため）
    let oqSource = null, oqAnswer = null;
    if (s.kind === 'oq') {
      let cfgFailed = false;
      const oqCfg = await outsideFor(companyId).catch(() => { cfgFailed = true; return null; });
      if (cfgFailed) return oqRetryOrGiveUp(companyId, a);
      oqSource = oqCfg?.sources?.[s.oq?.source] || null;
      if (!oqSource) return { ok: false, reason: 'unavailable' };
      if (!oqSource.members.includes(b.userId)) return { ok: false, reason: 'not-answerer' };
      const built = oqAnswerOf(s.oq, a);
      if (!built.ok) return built;
      oqAnswer = built.answer;
    }
    // 質問: 本体の口が無い・自由に書く選択肢の文が空なら、使った印を付ける前に断る（印の後だと、やり直しが二重押しで断られる・PR #108 のレビュー）
    let multiAnswers = null, checkboxAnswer = null;
    if (s.question) {
      if (!(await decisionsFor(companyId).catch(() => null))) return { ok: false, reason: 'unavailable', retry: true };
      // 連問（問いが 2 つ以上・複数を選ぶ形）: 全部の問いの答えを、使った印を付ける前に組んで確かめる
      if (s.question.multi) {
        const built = questionsAnswerOf(s.question, a.values?.inputs);
        if (!built.ok) return built;
        multiAnswers = built.answers;
        if (s.question.checkbox) {
          checkboxAnswer = checkboxAnswerOf(s.question, multiAnswers);
          if (!checkboxAnswer.ok) return checkboxAnswer;
        }
      }
      const other = typeof a.values?.inputs?.[QUESTION_OTHER] === 'string' ? a.values.inputs[QUESTION_OTHER].trim() : '';
      if (a.actionId === s.question.free && !other) return { ok: false, reason: 'note-required' };
    }
    // 3: 中身の hash が今の件と一致（片付いていれば反映しない）
    let cur;
    try { cur = await currentCard(companyId, s, key, oqSource); } catch { return s.kind === 'oq' ? oqRetryOrGiveUp(companyId, a) : { ok: false, reason: 'unavailable', retry: true }; }
    if (!cur) return { ok: false, reason: 'already-resolved' };
    // 押した時の送る版 → 元の版。飾り（状態の行・名前・話）だけが変わった時は断らず、中身が変わった時だけ断る
    const base = s.bases ? s.bases[a.version] : a.version === recips[a.bindingId] ? a.version : undefined;
    if (!base || cardVersion(cur) !== base) return { ok: false, reason: 'stale' };
    // 通知サービスは POST 時の最新版を付ける。端末が読んだ版とも一致する時だけ反映する。
    const displayed = a.values?.inputs?.['aio:requestVersion'];
    if (displayed != null && displayed !== base) return {ok:false,reason:'stale',redisplay:true};
    // 送る前に照合した元の依頼の見出しと選択肢だけ。下書き・入力欄・理由は履歴に転記しない。
    if (capture && ['interaction','decision','approval','case','verdicts'].includes(s.kind)) {
      // 複数選択の「答えを送る」は操作名。質問ごとの選択肢名を残し、記述欄は読み出さない。
      const selections = multiAnswers?.flatMap(answer => {
        const question=cur.questions?.find(q=>q.id===answer.questionId);
        if (s.kind==='verdicts' && answer.optionIds.includes(VERDICT_PICK.reject)) return ['認めない'];
        if (checkboxAnswer?.action==='reject') return ['断る'];
        return question?.options?.filter(o=>answer.optionIds?.includes(o.id)).map(o=>o.label) ?? [];
      });
      const label = multiAnswers ? selections.join('、') : decorate(cur).actions?.find(x=>x.id===a.actionId)?.label;
      capture({bindingId:a.bindingId, userId:b.userId, cardId:a.cardId, base, issueId:s.issueId||null, body:{
        ref:'answer:'+base,
        title:String(cur.title || '回答').slice(0,500), decision:String(label || '回答済み').slice(0,5000),
        decidedAt:new Date(t).toISOString(), decidedBy:'human'
      }});
    }
    // 外の質問: 答えを出どころへ渡し（出来事）、結果が届くまでこの操作は返さない（使った印は結果を返す時に付ける）
    if (s.kind === 'oq') return oqHandOver(companyId, a, b, s, oqAnswer);
    // 反映の前に使った印を残す（本体の呼び出しの途中で止まっても 2 回目を反映しない）
    used[a.id] = now();
    for (const [k, v] of Object.entries(used)) if (now() - v > USED_KEEP_MS) delete used[k];
    await st.set(companyId, 'used', used);
    // 共通の操作（どれでもない・解決にする・最新にする）は種類より先に分ける（本体の選択肢の id と混ぜない）
    // 6: 本体が押した人の名義で確かめ直す
    try {
      if (isCommonAction(a.actionId)) return await applyCommon(companyId, s, a, b, note, key, cur, base);
      if (s.kind === 'approval') {
        return { ok: true, ...(await decideApprovalAs(companyId, { approvalId: s.id, action: a.actionId, userId: b.userId, note })) };
      }
      if (s.kind === 'interaction' && s.question?.multi) {
        if (a.actionId !== QUESTIONS_ACTION || !multiAnswers) return { ok: false, reason: 'unknown-action' };
        if (checkboxAnswer) {
          const dc = await decisionsFor(companyId);
          const r = checkboxAnswer.action === 'accept' ? await dc.acceptSelected(s.issueId, s.id, checkboxAnswer.selectedOptionIds, key) : await dc.rejectInteraction(s.issueId, s.id, { reason: checkboxAnswer.reason }, key);
          return { ok: true, applied: r?.status !== 'expired' }; // 確かめる相手の文書が古い時、本体は 200 で expired を返す
        }
        await (await decisionsFor(companyId)).respondAnswers(s.issueId, s.id, multiAnswers, key);
        return { ok: true, applied: true };
      }
      if (s.kind === 'interaction' && s.question) {
        const raw = typeof a.values?.inputs?.[QUESTION_OTHER] === 'string' ? a.values.inputs[QUESTION_OTHER].trim() : '';
        // 記述だけの問いに補った選択肢（担当に任せる・自分でやる）は、自由に書く選択肢に決まった文を入れて返す
        const synth = s.question.synth && s.question.free && Object.hasOwn(QUESTION_SYNTH_ANSWERS, a.actionId) ? QUESTION_SYNTH_ANSWERS[a.actionId] : null;
        const otherText = synth || (a.actionId === s.question.free ? raw : '');
        const dc = await decisionsFor(companyId);
        await dc.respond(s.issueId, s.id, { questionId: s.question.id, optionId: synth ? s.question.free : a.actionId, otherText }, key);
        return { ok: true, applied: true };
      }
      if (s.kind === 'interaction') {
        const r = await ctx.issues.respondInteraction(s.issueId, s.id, { action: a.actionId, actorUserId: b.userId, reason: note || null }, companyId);
        return { ok: true, applied: !!r?.applied };
      }
      if (s.kind === 'verdicts' && s.question?.verdicts) {
        // 0.10.8: 5 つの項目の答え。認める・認めない（理由つき）は依頼ごとにまとめて押した人の key で本体へ、あとでは plugin の状態に覚えて後ろに回す
        if (a.actionId !== QUESTIONS_ACTION || !multiAnswers) return { ok: false, reason: 'unknown-action' };
        const byReq = new Map(); const later = []; const answered = [];
        for (const ans of multiAnswers) {
          const q = s.question.items.find(x => x.id === ans.questionId);
          const ref = q?.ref;
          if (!ref) return { ok: false, reason: 'invalid-answers' };
          const pick = ans.optionIds.includes(VERDICT_PICK.reject) ? VERDICT_PICK.reject : ans.optionIds.includes(VERDICT_PICK.approve) ? VERDICT_PICK.approve : ans.optionIds.includes(VERDICT_PICK.later) ? VERDICT_PICK.later : null;
          if (!pick) return { ok: false, reason: 'invalid-answers' };
          if (pick === VERDICT_PICK.later) { later.push(laterKeyOf(ref.interactionId, ref.itemId)); continue; }
          const k = `${ref.issueId}|${ref.interactionId}`;
          const g = byReq.get(k) || byReq.set(k, { issueId: ref.issueId, id: ref.interactionId, list: [] }).get(k);
          g.list.push({ id: ref.itemId, verdict: pick, ...(pick === VERDICT_PICK.reject && ans.otherText ? { reason: ans.otherText } : {}) });
        }
        if (later.length) {
          const lt = await st.get(companyId, 'verdictsLater', {});
          for (const k of later) lt[k] = now();
          for (const [k, v] of Object.entries(lt)) if (!Number.isFinite(v) || now() - v > VERDICTS_LATER_KEEP_MS) delete lt[k];
          await st.set(companyId, 'verdictsLater', lt);
        }
        const dc = await decisionsFor(companyId);
        let failed = null;
        for (const g of byReq.values()) {
          try {
            await dc.verdicts(g.issueId, g.id, g.list, key);
            for (const x of g.list) answered.push({ interactionId: g.id, itemId: x.id });
          }
          catch (err) { failed = failed || err; warn('mobile: verdicts could not be sent', { status: err?.status ?? null }); }
        }
        if (failed) return { ok: false, reason: 'host-refused', status: failed?.status ?? null, answered };
        return { ok: true, applied: true, answered };
      }
      if (s.kind === 'verdicts') {
        // 全部認める（0.10.7 までに送った card の押し）: 0.10.8 からは読み直した card が 5 つずつの形になるので、照合（stale）で必ず断られる。古い sent の形を読めるよう残している: 読み直した依頼ごとに、まだ答えの無い項目の全部を approve で、押した人の key で渡す。
        // 途中で断られた依頼があれば「断られた」で返す（認めた分は本体に残り、card は次の回に残りの分で作り直される）
        if (a.actionId !== VERDICTS_ACTION) return { ok: false, reason: 'unknown-action' };
        const dc = await decisionsFor(companyId);
        let failed = null;
        for (const e of verdictEntries.get(cur) || []) {
          const ids = unresolvedItemsOf(e.interaction).map(x => x.id);
          if (!ids.length) continue;
          try { await dc.verdicts(e.issueId, e.interaction.id, ids.map(id => ({ id, verdict: 'approve' })), key); }
          catch (err) { failed = failed || err; warn('mobile: verdicts could not be sent', { status: err?.status ?? null }); }
        }
        if (failed) return { ok: false, reason: 'host-refused', status: failed?.status ?? null };
        return { ok: true, applied: true };
      }
      if (s.kind === 'case') {
        // 状態と一言を 1 回で送る（押した人の key・本体が権限を確かめ、一言はその人の名義になる）
        // 担当が書いた選択肢（case:opt:<番号>）: 今の card（版を照合済み）の名前で一言を残し、未着手に戻す（「推奨で進める」と同じ口）
        const picked = casePickLabel(cur, a.actionId);
        const patch = a.actionId === CASE_ACTIONS.go ? { status: 'todo', comment: CASE_GO_COMMENT }
          : picked ? { status: 'todo', comment: pickComment(CASE_PICK_COMMENT, picked) }
          : a.actionId === CASE_ACTIONS.drop ? { status: 'cancelled', comment: note ? `${CASE_DROP_COMMENT}\n理由: ${note}` : CASE_DROP_COMMENT } : null;
        if (!patch) return { ok: false, reason: 'unknown-action' };
        // 未着手に戻す前に、課題に担当の AI を確かにする（居ないまま戻すと誰も拾わず To Do に残る・0.16.0）。付けられない時は反映せずに断る（card は残る）
        const got = patch.status === 'todo' ? await ensureCaseAgent(companyId, s.id) : null;
        if (got && !got.agentId) return { ok: false, reason: 'no-agent' };
        await (await decisionsFor(companyId)).moveIssue(s.id, patch, key);
        if (got?.reassigned) await wakeCase(companyId, s.id, a.id);
        return { ok: true, applied: true };
      }
      if (s.kind === 'decision') {
        const raw = a.values?.inputs && typeof a.values.inputs === 'object' ? a.values.inputs : {};
        const inputValues = Object.fromEntries(Object.entries(raw).filter(([k, v]) => s.inputs.includes(k) && typeof v === 'string').map(([k, v]) => [k, v.slice(0, 20000)]));
        const dc = await decisionsFor(companyId);
        await dc.decide(s.id, { optionId: a.actionId, inputValues, idempotencyKey: a.id }, key);
        return { ok: true, applied: true };
      }
    } catch (e) {
      // 1 回の POST に限る。複数の依頼をまとめて処理した場合や応答不明時に使用済み印を外さない。
      const limited = e?.status === 429;
      if ((e?.beforeConnect || limited) && e.op==='respond' && s.kind==='interaction' && s.question) {
        const attempts = await st.get(companyId, 'dnsRetries', {});
        for (const [id,row] of Object.entries(attempts)) if (now()-row.at>USED_KEEP_MS) delete attempts[id];
        const count = (attempts[a.id]?.count || 0)+1;
        const at = now();
        attempts[a.id] = { at, count, nextAt: limited ? retryTime(e.retryAfter, count, at) : at };
        await st.set(companyId,'dnsRetries',attempts);
        if (count < answerRetry.attempts) {
          delete used[a.id];
          await st.set(companyId,'used',used);
          return {ok:false,reason:'unavailable',retry:true};
        }
        if (limited) return {ok:false,reason:'host-refused',status:429};
        return {ok:false,reason:'host-unreachable',status:0};
      }
      return {ok:false,reason:'host-refused',status:e?.status ?? null};
    }
    return { ok: false, reason: 'unknown-kind' };
  }

  // 片付いていない card がある間（と最後の card が片付いた後の 1 回）だけ、押された操作を取りに行く
  // 本体での操作とタスク更新を分ける。後者だけ失敗した時は次の巡回で記録だけを再試行。
  async function finishLinked(companyId, addition) {
    const pending = await st.get(companyId, 'workAnswers', []);
    if (!pending.length && !addition) return;
    const left = [];
    if (addition) pending.push(addition);
    for (const row of pending) {
      try { await work.answer(companyId, row.bindingId, row.userId, row.cardId, row.answered, row.base); }
      catch { left.push(row); }
    }
    if (left.length || pending.length > (addition ? 1 : 0)) await st.set(companyId, 'workAnswers', left);
  }

  // 履歴のキーは宛先・件・回答時刻で固定する。履歴だけが失敗した時に元の回答を再実行しない。
  async function queueHistory(companyId, notify, entry) {
    // 書込後に応答だけ失われる場合もある。再読込し、同じ履歴は二重に積まない。
    for (let attempt=0; attempt<2; attempt++) {
      try {
        const pending=await st.get(companyId,'answerHistory',[]);
        if (!pending.some(x=>x.bindingId===entry.bindingId && x.userId===entry.userId &&
            x.cardId===entry.cardId && x.body.decidedAt===entry.body.decidedAt)) {
          await st.set(companyId,'answerHistory',[...pending,entry]);
        }
        return;
      } catch { warn('mobile: history queue write interrupted'); }
    }
    // キューの障害が続く間も、名義を確認できれば同じキーで履歴だけを保存。
    const b=(await st.get(companyId,'bindings',{}))[entry.bindingId];
    if (b?.status==='active' && b.userId===entry.userId) {
      await notify.putResolved(entry.bindingId,entry.cardId,entry.body);
    }
  }

  async function flushHistory(companyId,notify) {
    const pending=await st.get(companyId,'answerHistory',[]);
    if(!pending.length)return;
    const bindings=await st.get(companyId,'bindings',{});
    const remaining=[];
    for(const entry of pending){
      const b=bindings[entry.bindingId];
      if(b?.status!=='active'||b.userId!==entry.userId)continue;
      try { await notify.putResolved(entry.bindingId,entry.cardId,entry.body); }
      catch {
        // 通信障害時はこの回に残りを連続送信しない。
        remaining.push(...pending.slice(pending.indexOf(entry)+1),entry);
        warn('mobile: answer history pending');
        break;
      }
    }
    await st.set(companyId,'answerHistory',remaining);
  }

  // 回答反映と履歴の配送は別々に確定する。再開時は本体を呼ばず、同じ時刻の写しだけを渡す。
  async function recordApplied(companyId,notify,a,receipt) {
    const journal=await st.get(companyId,'appliedAnswers',{});
    const {bindingId,userId,cardId,base,issueId}=receipt;
    journal[a.id]={at:now(),bindingId,userId,cardId,base,issueId,version:a.version,receipt};
    for(const [id,x] of Object.entries(journal)) if(!x.receipt && now()-x.at>USED_KEEP_MS) delete journal[id];
    try { await st.set(companyId,'appliedAnswers',journal); }
    catch { warn('mobile: applied answer checkpoint interrupted'); }
    try {
      await queueHistory(companyId,notify,receipt);
      delete journal[a.id].receipt;
    } catch { warn('mobile: history retained for recovery'); }
    await st.set(companyId,'appliedAnswers',journal);
  }

  async function recoverHistory(companyId,notify) {
    const journal=await st.get(companyId,'appliedAnswers',{});
    let changed=false;
    for(const row of Object.values(journal)) {
      if(!row.receipt) continue;
      try {
        await queueHistory(companyId,notify,row.receipt);
        delete row.receipt;
        changed=true;
      } catch { warn('mobile: history still unavailable'); break; }
    }
    if(changed) await st.set(companyId,'appliedAnswers',journal);
  }

  async function pollActions(companyId) {
    if (work) await serial(companyId, () => finishLinked(companyId)).catch(() => warn('mobile: linked answer pending'));
    const idle = { polled: false, applied: 0, refused: 0, skipped: 0 };
    const open = await hasOpenCards(companyId);
    const recovery=Object.values(await st.get(companyId,'appliedAnswers',{})).some(x=>x.receipt);
    const pendingHistory=recovery || (await st.get(companyId,'answerHistory',[])).length;
    if (!open && !(await st.get(companyId, 'drain', false)) && !pendingHistory) return idle;
    const notify = await notifyFor(companyId);
    if (!notify) return idle;
    if(pendingHistory) await serial(companyId,async()=>{
      if(recovery)await recoverHistory(companyId,notify);
      await flushHistory(companyId,notify);
    });
    const list = await notify.pendingActions();
    let applied = 0, refused = 0, skipped = 0, reportFailed = false;
    for (const a of list) {
      // 同じキーをほかの会社と使う時: 自分の会社の card でない操作は、結果を返さずに飛ばす（その会社が返す）
      if (companyOfCardKey(a?.cardId) !== companyId) { skipped++; continue; }
      const r = await serial(companyId, async () => {
        const prior=(await st.get(companyId,'appliedAnswers',{}))[a.id];
        if (prior && prior.cardId===a.cardId && prior.bindingId===a.bindingId && prior.version===a.version
            && prior.userId===(await st.get(companyId,'bindings',{}))[a.bindingId]?.userId)
          return {ok:true,replay:true};
        let receipt;
        const result = await applyAction(companyId, a, row=>{receipt=row;});
        if (receipt && result.ok && result.applied && !result.keep) {
          await recordApplied(companyId,notify,a,receipt);
        }
        if (!result.ok && !result.retry && (result.redisplay || ['host-refused','host-unreachable','expired','key-required','not-recipient'].includes(result.reason))) {
          const s = (await st.get(companyId,'sent',{}))[a.cardId];
          const b = (await st.get(companyId,'bindings',{}))[a.bindingId];
          const hold=(await st.get(companyId,'cleared',{}))[a.cardId]?.hold?.[a.bindingId];
          const suspended=hold && hold.user===b?.userId && hold.version===a.version;
          if (suspended && result.reason==='not-recipient')result.reason='key-required';
          const delivered=recipsOf(s)[a.bindingId];
          const base=delivered && (s.bases?.[a.version]??(delivered===a.version?s.version:null));
          if ((base||suspended) && b?.status==='active' && result.reason!=='not-recipient') {
            const receipts = await st.get(companyId,'answerFailures',{});
            const hint = result.redisplay ? '依頼の版が変わったため送信しませんでした'
              : result.reason==='expired' ? '送信期限を過ぎたため回答を反映できませんでした'
              : result.reason==='key-required' ? '回答時に再承認が必要だったため反映できませんでした'
              : result.reason==='host-unreachable' ? '通信できず送信できませんでした'
              : result.status===429 ? '通信制限が続いたため回答を反映できませんでした'
              : result.status>=400 && result.status<500 ? '担当側が回答を受け付けませんでした' : '反映を確認できませんでした';
            receipts[JSON.stringify([a.bindingId,a.cardId])] = {
              base:base||hold.base, choice:result.redisplay?null:a.actionId, user:b.userId, hint,
              waitForKey:result.reason==='key-required',
              uncertain:result.reason==='host-refused' && !(result.status>=400 && result.status<500), at:now()
            };
            await st.set(companyId,'answerFailures',receipts);
          }
        }
        if (work && ((result.ok && result.applied) || result.answered?.length) && !result.keep && !isCommonAction(a.actionId)) {
          try {
            const b = (await st.get(companyId, 'bindings', {}))[a.bindingId];
            if (b?.status === 'active') await finishLinked(companyId, { bindingId: a.bindingId, userId: b.userId, cardId: a.cardId, answered: result.answered, base:receipt?.base });
          } catch { warn('mobile: linked answer could not be recorded'); }
        }
        return result;
      });
      if (r.retry) continue; // 本体が読めない時は返さず、次の回にやり直す
      const out = r.ok ? { ok: true } : { ok: false, reason: r.reason };
      await notify.reportAction(a.id, out).catch(e => {
        reportFailed=true;
        warn('mobile: result could not be returned', { status: e?.status ?? null });
      });
      if (r.replay) continue;
      if (r.ok && r.keep) applied++; // 「最新にする」は card を残す
      else if (r.ok || r.drop) { // drop: 外の質問の出どころが「もう答えられない」（gone）と返した card も消す
        if (r.ok) applied++; else refused++;
        await serial(companyId, async () => { // 片付いた card を消す
          const sent = await st.get(companyId, 'sent', {});
          const s = sent[a.cardId];
          if (s && s.bases && s.bases[a.version]!==s.version) return;
          if (s) {
            const { failed } = await removeCard(notify, a.cardId, s); delete sent[a.cardId]; await st.set(companyId, 'sent', sent);
            if (failed.length) { const undeleted = await st.get(companyId, 'undeleted', {}); noteUndeleted(undeleted, a.cardId, failed); await st.set(companyId, 'undeleted', pruneUndeleted(undeleted, now())); }
            const cleared = await st.get(companyId, 'cleared', {});
            cleared[a.cardId] = { at: now(), reason: 'already-resolved' };
            await st.set(companyId, 'cleared', cleared);
          }
        });
      } else refused++;
    }
    // 始めから card が無かった回（片付いた後の 1 回）を済ませたら、次の card が出るまで取りに行かない
    if (!reportFailed && !open && !(await hasOpenCards(companyId))) await st.set(companyId, 'drain', false);
    if(applied && !pendingHistory) await serial(companyId,()=>flushHistory(companyId,notify)).catch(()=>warn('mobile: answer history delayed'));
    return { polled: true, applied, refused, skipped };
  }

  // 結びつけ（画面は ui.mjs。ここは本体のログインで決まった人 userId だけを受ける）
  const bindingsApi = {
    async start(companyId, userId) {
      if (!userId) throw new Error('only a signed-in member can link');
      const notify = await notifyFor(companyId);
      if (!notify) return { ok: false, reason: 'not-configured' };
      // 3 秒の読みの合間に相手が code を入れていたら、捨てずに確認の表示に戻す（新しい code は作らない）
      for (const [oid, o] of Object.entries(await st.get(companyId, 'bindings', {}))) {
        if (o.userId !== userId || o.status !== 'waiting') continue;
        const cur = await notify.bindingState(oid).catch(() => null);
        if (cur?.state === 'claimed') return { claimed: true, bindingId: oid, email: cur.email || null };
      }
      const r = await notify.createBindCode();
      await serial(companyId, async () => {
        const bindings = await st.get(companyId, 'bindings', {});
        // 出し直しで、この人の古い待ち（waiting / claimed）を通知 API と記録の両方で捨てる（取り残しを作らない）
        for (const [oid, o] of Object.entries(bindings)) {
          if (o.userId !== userId || o.status !== 'waiting') continue;
          await notify.revokeBinding(oid).catch(e => warn('mobile: stale binding revoke failed', { status: e?.status ?? null }));
          o.status = 'revoked'; o.updatedAt = new Date(now()).toISOString();
        }
        // code 自体は記録しない（10 分で切れる秘密。画面は出した時だけ持つ）
        bindings[r.bindingId] = { userId, status: 'waiting', email: null, createdAt: new Date(now()).toISOString(), expiresAt: r.expiresAt || null };
        await st.set(companyId, 'bindings', bindings);
      });
      return { bindingId: r.bindingId, code: r.code, ...(r.deviceCode ? { deviceCode: r.deviceCode } : {}), expiresAt: r.expiresAt || null };
    },
    async status(companyId, userId, bindingId) {
      const b = (await st.get(companyId, 'bindings', {}))[bindingId];
      if (!b || b.userId !== userId) return { state: 'unknown' };
      const r = await (await notifyFor(companyId)).bindingState(bindingId);
      return { state: r?.state || 'unknown', email: r?.email || null };
    },
    // code を出した本人だけが確認できる（管理者の代わりの承認はできない）
    async confirm(companyId, userId, bindingId, accept) {
      const notify = await notifyFor(companyId);
      return serial(companyId, async () => {
        const bindings = await st.get(companyId, 'bindings', {});
        const b = bindings[bindingId];
        if (!b || !userId || b.userId !== userId) return { ok: false, reason: 'not-issuer' };
        if (!(await activeMembers(companyId)).has(userId)) return { ok: false, reason: 'not-member' };
        const cur = await notify.bindingState(bindingId);
        if (cur?.state !== 'claimed') return { ok: false, reason: `not-claimed:${cur?.state || 'unknown'}` };
        const r = await notify.confirmBinding(bindingId, accept);
        b.status = accept && r?.state === 'active' ? 'active' : 'rejected';
        b.email = cur.email || null; b.updatedAt = new Date(now()).toISOString();
        await st.set(companyId, 'bindings', bindings);
        return { ok: b.status === 'active', state: b.status };
      });
    },
    // 本人の「待っている / 名乗り出た」結びつけ（画面を開き直した時に確認を戻す）。切れたものは返さない（記録も閉じる）
    async pending(companyId, userId) {
      if (!userId) return [];
      const notify = await notifyFor(companyId);
      if (!notify) return [];
      const bindings = await st.get(companyId, 'bindings', {});
      const out = []; let dirty = false;
      for (const [bindingId, b] of Object.entries(bindings)) {
        if (b.userId !== userId || b.status !== 'waiting') continue;
        const until = Date.parse(b.expiresAt) || (Date.parse(b.createdAt) + BIND_TTL_MS);
        const live = until > now() ? await notify.bindingState(bindingId).catch(() => null) : null;
        // 切れの判定は期限（expiresAt）。通知 API を読めなかっただけの件は state: 'unknown' で返し、画面の表示を保つ
        if (until > now() && !live) { out.push({ bindingId, state: 'unknown', email: null, expiresAt: new Date(until).toISOString(), createdAt: b.createdAt }); continue; }
        const state = live?.state;
        if (state !== 'waiting' && state !== 'claimed') { b.status = 'expired'; b.updatedAt = new Date(now()).toISOString(); dirty = true; continue; }
        out.push({ bindingId, state, email: live.email || null, expiresAt: new Date(until).toISOString(), createdAt: b.createdAt });
      }
      if (dirty) await serial(companyId, async () => { // 閉じるのは今も waiting のものだけ（確認と競合させない）
        const cur = await st.get(companyId, 'bindings', {});
        for (const [id, b] of Object.entries(bindings)) if (b.status === 'expired' && cur[id]?.status === 'waiting') cur[id] = { ...cur[id], status: 'expired', updatedAt: b.updatedAt };
        await st.set(companyId, 'bindings', cur);
      });
      return out.sort((a, c) => Date.parse(c.createdAt) - Date.parse(a.createdAt));
    },
    // 本人の分（管理者は会社の全員の分）
    async list(companyId, userId) {
      const role = (await activeMembers(companyId)).get(userId);
      const admin = isAdmin(role);
      return Object.entries(await st.get(companyId, 'bindings', {})).filter(([, b]) => b.status === 'active' && (admin || b.userId === userId)).map(([bindingId, b]) => ({ bindingId, email: b.email, mine: b.userId === userId, createdAt: b.createdAt }));
    },
    // 画面の人が会社の管理者か（全員の結びつけと「全員の判断の承認を取り消す」を出すため）
    async role(companyId, userId) { return { admin: isAdmin((await activeMembers(companyId)).get(userId)) }; },
    // 本人と会社の管理者が外せる
    async remove(companyId, userId, bindingId) {
      const notify = await notifyFor(companyId);
      const role = (await activeMembers(companyId)).get(userId);
      return serial(companyId, async () => {
        const bindings = await st.get(companyId, 'bindings', {});
        const b = bindings[bindingId];
        if (!b || !(b.userId === userId || role === 'owner' || role === 'admin')) return { ok: false, reason: 'forbidden' };
        // 中継側の失効に成功するまで接続を隠さず、本人が同じ端末を再試行できるようにする。
        const result = await notify?.revokeBinding(bindingId).catch(e => {
          warn('mobile: revoke failed', { status: e?.status ?? null });
          return null;
        });
        if (result?.ok !== true) return { ok: false, reason: 'revoke-failed' };
        b.status = 'revoked'; b.updatedAt = new Date(now()).toISOString();
        const sent = await st.get(companyId, 'sent', {});
        for (const [key, s] of Object.entries(sent)) {
          const r = recipsOf(s);
          if (!Object.hasOwn(r, bindingId)) continue;
          await notify.deleteCard({ bindingId, cardId: key }).catch(() => {});
          delete r[bindingId]; s.recipients = r;
          if (!Object.keys(r).length) delete sent[key];
        }
        await st.set(companyId, 'bindings', bindings);
        await st.set(companyId, 'sent', sent);
        // その人の有効な結びつけが無くなったら、判断の key を本体で失効させて消す（依頼も捨てる）
        if (!Object.values(bindings).some(x => x.status === 'active' && x.userId === b.userId)) await retireUser(companyId, b.userId);
        return { ok: true };
      });
    },
  };

  // ---- 会社ごとの判断の key ----
  // 状態 decisionKeys[userId]: 有効な時 { key, keyId, expiresAt, grantedAt, renewFailedAt? }・無い時 { key: null, reason, lostAt? }
  // 状態 keyRequests[userId]: 承認待ちの依頼 { id, token, pendingKey, approvalPath, expiresAt, createdAt }（承認か 10 分で消える）
  // 状態 keyAbandoned: 捨てた依頼（上書き・外した・外れた・切れた）。本体の期限まで見張り、後から承認されたらその key を失効させる
  // 状態 keyRevokeQueue: 失効させる key。失効できるまで（か key の期限まで）毎回やり直す（失効に失敗しても追跡を失わない）
  const LOST_REASONS = ['expired', 'revoked'];
  const RENEW_RETRY_MS = 60 * 60 * 1000; // 入れ替えに失敗したら 1 時間おいてやり直す
  const ABANDON_GRACE_MS = 60 * 60 * 1000; // 捨てた依頼は期限の後 1 時間まで見張る（時計のずれ）
  const ABANDON_MAX_MS = 24 * 60 * 60 * 1000; // 本体が答えない（401/403 以外）ままでも、期限の 24 時間後には捨てる
  const iso = t => new Date(t).toISOString();
  const nameFor = email => `AI Office: ${email || 'mobile'} との結びつけ`;
  const authFail = e => e?.status === 401 || e?.status === 403;

  // 失効の列を処理する（key の期限が過ぎたもの・本体がもう受けないもの（401/403）は列から外す）
  async function processRevokes(companyId) {
    const queue = await st.get(companyId, 'keyRevokeQueue', []);
    if (!queue.length) return 0;
    const ha = await hostAuthFor(companyId);
    const left = [];
    let n = 0;
    for (const q of queue) {
      if (q.expiresAt && Date.parse(q.expiresAt) <= now()) continue;
      if (!ha) { left.push(q); continue; }
      try { await ha.revokeCurrent(q.key); n++; } catch (e) { if (!authFail(e)) { left.push(q); warn('mobile: decision key could not be revoked; retrying later', { status: e?.status ?? null }); } }
    }
    await st.set(companyId, 'keyRevokeQueue', left);
    return n;
  }
  const retireKey = (queue, k) => { if (k?.key) queue.push({ key: k.key, expiresAt: k.expiresAt || iso(now() + KEY_TTL_MS) }); };
  const abandonReq = (abandoned, r) => { if (r?.id) abandoned.push({ id: r.id, token: r.token, pendingKey: r.pendingKey, expiresAt: r.expiresAt }); };

  // お知らせの種類（null ならお知らせ不要）
  function keyNoticeOf(k) {
    if (!k) return { state: 'none' };
    if (!k.key) return { state: LOST_REASONS.includes(k.reason) ? 'lost' : 'none' };
    if (!k.expiresAt) return null;
    const left = Date.parse(k.expiresAt) - now();
    if (left <= 0) return { state: 'lost' };
    if (k.renewFailedAt) return { state: 'expiring', daysLeft: Math.max(1, Math.ceil(left / DAY_MS)) };
    return null;
  }

  // 承認された依頼の確かめ・捨てた依頼の見張り・期限の 7 日前の入れ替え・切れた key の始末・外れた人の失効（serial の中から呼ぶ）
  async function maintainKeys(companyId, { members, activeUsers, bindings }) {
    const keys = await st.get(companyId, 'decisionKeys', {});
    const reqs = await st.get(companyId, 'keyRequests', {});
    const abandoned = await st.get(companyId, 'keyAbandoned', []);
    const queue = await st.get(companyId, 'keyRevokeQueue', []);
    const ha = await hostAuthFor(companyId);
    const emailOf = u => Object.values(bindings || {}).find(b => b.userId === u && b.status === 'active')?.email || null;
    // 外れた人（メンバーでない・有効な結びつけが無い）: key は失効の列へ、依頼は捨てた依頼へ
    for (const u of Object.keys(keys)) if (!members.has(u) || !activeUsers.has(u)) { retireKey(queue, keys[u]); delete keys[u]; }
    for (const u of Object.keys(reqs)) if (!members.has(u) || !activeUsers.has(u)) { abandonReq(abandoned, reqs[u]); delete reqs[u]; }
    // 承認待ちの依頼。本体は承認された依頼も 10 分を過ぎると expired と返す（services/board-auth.js の challengeStatusForRow）ので、
    // pending 以外は依頼の key そのもので持ち主を読んで確かめる（読めれば承認されている・401/403 なら承認されていない）
    for (const [u, r] of Object.entries(reqs)) {
      if (!ha) { if (now() >= Date.parse(r.expiresAt || 0)) { abandonReq(abandoned, r); delete reqs[u]; if (!keys[u]?.key) keys[u] = { key: null, reason: 'request-expired' }; } continue; }
      let state = 'unknown';
      if (now() < Date.parse(r.expiresAt || 0)) {
        try { state = await ha.challengeState(r.id, r.token); } catch (e) { warn('mobile: key request could not be read', { status: e?.status ?? null }); continue; }
        if (state === 'pending') continue;
      }
      // 持ち主の確かめ: 承認した人（key の持ち主）が依頼した本人でなければ、その key を失効させて使わない
      let me;
      try { me = await ha.me(r.pendingKey); } catch (e) {
        if (!authFail(e)) { warn('mobile: key owner could not be read; retrying later', { status: e?.status ?? null }); if (now() >= Date.parse(r.expiresAt || 0) + ABANDON_GRACE_MS) { abandonReq(abandoned, r); delete reqs[u]; } continue; } // 一時的な失敗はやり直す
        me = null;
      }
      delete reqs[u];
      if (!me && state !== 'approved') { if (!keys[u]?.key) keys[u] = { key: null, reason: state === 'cancelled' ? 'request-cancelled' : 'request-expired' }; continue; } // 承認されていない
      if (!me || me.userId !== u) {
        retireKey(queue, { key: r.pendingKey });
        if (!keys[u]?.key) keys[u] = { key: null, reason: me ? 'owner-mismatch' : 'owner-unknown' };
        warn('mobile: approved key does not belong to the requester; revoking', { reason: me ? 'owner-mismatch' : 'owner-unknown' });
        continue;
      }
      const expiresAt = (await ha.expiresAtOf(r.pendingKey, me.keyId).catch(() => null)) || iso(now() + KEY_TTL_MS - DAY_MS);
      retireKey(queue, keys[u]); // 承認し直した時は前の key を失効させる
      keys[u] = { key: r.pendingKey, keyId: me.keyId, expiresAt, grantedAt: iso(now()) };
    }
    // 捨てた依頼: 依頼の key で持ち主を読めたら承認されているので、その key を失効させる（期限の後は承認できないので、期限の 1 時間後まで見張る）
    for (let i = abandoned.length - 1; i >= 0; i--) {
      const a = abandoned[i];
      if (!ha) { if (now() > Date.parse(a.expiresAt || 0) + ABANDON_GRACE_MS) abandoned.splice(i, 1); continue; }
      try { await ha.me(a.pendingKey); retireKey(queue, { key: a.pendingKey }); abandoned.splice(i, 1); } catch (e) {
        const over = now() - Date.parse(a.expiresAt || 0);
        if ((over > ABANDON_GRACE_MS && authFail(e)) || over > ABANDON_MAX_MS) { if (!authFail(e)) warn('mobile: abandoned key request dropped without an answer from the host', { status: e?.status ?? null }); abandoned.splice(i, 1); }
      }
    }
    // 切れた key と、期限の 7 日前の入れ替え
    for (const [u, k] of Object.entries(keys)) {
      if (!k.key || !k.expiresAt) continue;
      const left = Date.parse(k.expiresAt) - now();
      if (left <= 0) { keys[u] = { key: null, reason: 'expired', lostAt: iso(now()) }; continue; }
      if (left > RENEW_BEFORE_MS || !ha) continue;
      if (k.renewFailedAt && now() - Date.parse(k.renewFailedAt) < RENEW_RETRY_MS) continue;
      try {
        const n = await ha.createKey(k.key, { name: nameFor(emailOf(u)), expiresAt: iso(now() + KEY_TTL_MS), companyId });
        retireKey(queue, k); // 新しい key を状態に置いてから古い key を失効させる（下の processRevokes）
        keys[u] = { key: n.key, keyId: n.keyId, expiresAt: n.expiresAt, grantedAt: k.grantedAt || iso(now()) };
      } catch (e) {
        warn('mobile: decision key could not be renewed', { status: e?.status ?? null });
        keys[u] = authFail(e) ? { key: null, reason: 'revoked', lostAt: iso(now()) } : { ...k, renewFailedAt: iso(now()) };
      }
    }
    await st.set(companyId, 'decisionKeys', keys);
    await st.set(companyId, 'keyRequests', reqs);
    await st.set(companyId, 'keyAbandoned', abandoned);
    await st.set(companyId, 'keyRevokeQueue', queue);
    await processRevokes(companyId);
    return keys;
  }

  async function keyContext(companyId) {
    const members = await activeMembers(companyId);
    const bindings = await st.get(companyId, 'bindings', {});
    const activeUsers = new Set(Object.values(bindings).filter(b => b.status === 'active' && members.has(b.userId)).map(b => b.userId));
    return { members, bindings, activeUsers };
  }

  // その人の key を失効の列へ・依頼を捨てた依頼へ移して、すぐ失効させる（結びつけを外した時など）
  async function retireUser(companyId, userId) {
    const keys = await st.get(companyId, 'decisionKeys', {});
    const reqs = await st.get(companyId, 'keyRequests', {});
    const abandoned = await st.get(companyId, 'keyAbandoned', []);
    const queue = await st.get(companyId, 'keyRevokeQueue', []);
    retireKey(queue, keys[userId]); delete keys[userId];
    abandonReq(abandoned, reqs[userId]); delete reqs[userId];
    await st.set(companyId, 'decisionKeys', keys);
    await st.set(companyId, 'keyRequests', reqs);
    await st.set(companyId, 'keyAbandoned', abandoned);
    await st.set(companyId, 'keyRevokeQueue', queue);
    await processRevokes(companyId);
  }

  const decisionKeysApi = {
    // 「判断を受けるために承認する」: 結びつけが有効な本人だけ。承認の URL はこの戻り値（本人の画面）にだけ出す。
    // 承認待ちの依頼が期限内にあれば、新しく作らず同じ依頼を返す（二重に押しても依頼は 1 つ）
    request: (companyId, userId) => serial(companyId, async () => {
      const ha = await hostAuthFor(companyId);
      if (!ha || !(await decisionsFor(companyId))) return { ok: false, reason: 'not-configured' };
      const { bindings, activeUsers } = await keyContext(companyId);
      if (!userId || !activeUsers.has(userId)) return { ok: false, reason: 'not-linked' };
      const reqs = await st.get(companyId, 'keyRequests', {});
      const cur = reqs[userId];
      if (cur && Date.parse(cur.expiresAt) - now() > 60_000) return { ok: true, approvalUrl: ha.approvalUrl(cur.approvalPath), expiresAt: cur.expiresAt };
      const email = Object.values(bindings).find(b => b.userId === userId && b.status === 'active')?.email || null;
      const ch = await ha.createChallenge({ clientName: nameFor(email), companyId });
      if (cur) { const abandoned = await st.get(companyId, 'keyAbandoned', []); abandonReq(abandoned, cur); await st.set(companyId, 'keyAbandoned', abandoned); }
      const expiresAt = ch.expiresAt && Date.parse(ch.expiresAt) <= now() + CHALLENGE_TTL_MS ? ch.expiresAt : iso(now() + CHALLENGE_TTL_MS);
      reqs[userId] = { id: ch.id, token: ch.token, pendingKey: ch.pendingKey, approvalPath: ch.approvalPath, expiresAt, createdAt: iso(now()) };
      await st.set(companyId, 'keyRequests', reqs);
      return { ok: true, approvalUrl: ha.approvalUrl(ch.approvalPath), expiresAt };
    }),
    // 本人の状態（承認待ちなら先に本体へ確かめに行く）。none | pending | active | expiring | lost
    status: async (companyId, userId) => {
      if (!userId) return { state: 'none' };
      if ((await st.get(companyId, 'keyRequests', {}))[userId]) await decisionKeysApi.maintain(companyId).catch(e => warn('mobile: decision keys could not be maintained', { error: String(e?.message || e).slice(0, 200) }));
      const k = (await st.get(companyId, 'decisionKeys', {}))[userId];
      const r = (await st.get(companyId, 'keyRequests', {}))[userId];
      const n = keyNoticeOf(k);
      if (!n) return { state: 'active', expiresAt: k.expiresAt, renewAt: k.expiresAt ? iso(Date.parse(k.expiresAt) - RENEW_BEFORE_MS) : null };
      if (n.state === 'expiring') return { state: 'expiring', expiresAt: k.expiresAt, daysLeft: n.daysLeft };
      if (r) {
        const ha = await hostAuthFor(companyId);
        return { state: 'pending', approvalUrl: ha ? ha.approvalUrl(r.approvalPath) : null, expiresAt: r.expiresAt };
      }
      return { state: n.state, ...(k?.reason ? { reason: k.reason } : {}) };
    },
    maintain: companyId => serial(companyId, async () => maintainKeys(companyId, await keyContext(companyId)).then(() => true)),
    // 会社の管理者が、全員の判断の key を失効させる（plugin を外す前など。本体に外す時の呼び出しが無いため）
    revokeAll: (companyId, userId) => serial(companyId, async () => {
      const role = (await activeMembers(companyId)).get(userId);
      if (!userId || !isAdmin(role)) return { ok: false, reason: 'forbidden' };
      const keys = await st.get(companyId, 'decisionKeys', {});
      const reqs = await st.get(companyId, 'keyRequests', {});
      const abandoned = await st.get(companyId, 'keyAbandoned', []);
      const queue = await st.get(companyId, 'keyRevokeQueue', []);
      let n = 0;
      for (const [u, k] of Object.entries(keys)) { if (!k.key) continue; n++; retireKey(queue, k); keys[u] = { key: null, reason: 'revoked', lostAt: iso(now()) }; }
      for (const r of Object.values(reqs)) abandonReq(abandoned, r);
      await st.set(companyId, 'decisionKeys', keys);
      await st.set(companyId, 'keyRequests', {});
      await st.set(companyId, 'keyAbandoned', abandoned);
      await st.set(companyId, 'keyRevokeQueue', queue);
      await processRevokes(companyId);
      const left = (await st.get(companyId, 'keyRevokeQueue', [])).length;
      return { ok: true, revoked: n, pending: left };
    }),
    set: (companyId, userId, { key, expiresAt, grantedAt }) => serial(companyId, async () => {
      const keys = await st.get(companyId, 'decisionKeys', {});
      keys[userId] = { key, expiresAt: expiresAt || null, grantedAt: grantedAt || new Date(now()).toISOString() };
      await st.set(companyId, 'decisionKeys', keys);
    }),
    remove: (companyId, userId) => serial(companyId, async () => {
      const keys = await st.get(companyId, 'decisionKeys', {});
      delete keys[userId];
      await st.set(companyId, 'decisionKeys', keys);
    }),
    has: async (companyId, userId) => !!validKey(await st.get(companyId, 'decisionKeys', {}), userId),
  };

  return { syncCompany, pollActions, applyAction, decideApprovalAs, hasOpenCards, onReportComment, judgeStatus, setWatch, dismiss, outside: outsideApi, bindings: bindingsApi, decisionKeys: decisionKeysApi };
}
