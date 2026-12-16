// 事後報告つきで閉じる。この見張りが見るのは、外の事実を機械で読める 3 つの型だけ:
//       持ち主でない人の承認は、閉じずにコメントで知らせる（1 つの承認につき 1 回）。
//   (b) 判断カードが決まった（答えが出た）のに、課題が 24 時間 blocked のまま・担当がその後に何も書いていない → 担当を issueId つきで起こし直す（1 枚のカードにつき 1 回）。
//   (c) 同じ担当・同じ題・同じ本文（本文が無ければ同じ宛先）の承認待ちの重なり → 新しい 1 枚を残して古い方を取り下げる。
import { isNotice } from './decision-cards-lib.mjs';
import { TKT_RE, ticketOfPayload, summarize } from './desk-ticket.mjs';

export const OPEN_STATUSES = Object.freeze(['blocked', 'in_review']);
export const DAY = 24 * 3600_000;
export const STALE_CARD_MS = DAY;
// 閉じた記録（秘書の語りかけの材料）を残す日数・件数
export const KEEP_DAYS = 14;
export const KEEP_MAX = 200;
// 取り下げ・事後報告のコメントの頭（担当の指示書がこの頭を見て「何もしない」で終える・kit/agents/review.md・office.md）
export const WITHDRAW_HEAD = '外で片付いた:';

const str = v => (v == null ? '' : String(v));
const ms = s => { const t = Date.parse(s || ''); return Number.isFinite(t) ? t : null; };

// 日本時間の「MM-DD HH:MM」
export function jstLabel(iso) {
  const t = ms(iso);
  if (t === null) return '時刻不明';
  const d = new Date(t + 9 * 3600_000);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

// PR のレビューの課題か（題に「PR レビュー」・開いている状態だけ。in_progress・todo は担当が動いている最中なので触らない）
export const isPrReviewIssue = i => !!i && OPEN_STATUSES.includes(i.status) && /PR\s*レビュー/.test(str(i.title));

// 課題の PR の参照: 承認の payload の repo・prNumber → 題の PR の URL・「<owner>/<repo>#<番号>」→ 本文の PR の URL の順。読めなければ null。
// 題を本文より先に見る: 本文には依存先・関連の別の PR の URL が載ることがあり、それを読むと別の PR の merge で課題を閉じてしまう。
export function prRefOf(issue, approvals = []) {
  const ok = (repo, n) => (/^[\w.-]+\/[\w.-]+$/.test(str(repo)) && Number.isInteger(Number(n)) && Number(n) > 0 ? { repo: str(repo), number: Number(n), url: `https://github.com/${repo}/pull/${Number(n)}` } : null);
  for (const a of approvals || []) {
    const p = a?.payload || {};
    const r = ok(p.repo, p.prNumber);
    if (r) return r;
  }
  const URL_RE = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/;
  const title = str(issue?.title);
  const t = URL_RE.exec(title) || /([\w.-]+\/[\w.-]+)#(\d+)/.exec(title);
  if (t) return ok(t[1], t[2]);
  const u = URL_RE.exec(str(issue?.description));
  return u ? ok(u[1], u[2]) : null;
}

// 1 人の最後の効く review（COMMENTED・PENDING は承認の状態を変えない＝GitHub の見方と同じ）
const DECISIVE = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);
function latestDecisive(reviews, login) {
  return (reviews || []).filter(r => str(r?.user?.login).toLowerCase() === login.toLowerCase() && DECISIVE.has(r?.state))
    .sort((a, b) => (ms(b.submitted_at) ?? 0) - (ms(a.submitted_at) ?? 0))[0] || null;
}

// 閉じる時のコメント（1 行目が事後報告。末尾の印で担当の指示書が「整合の見張りが閉じた」と分かる）
export const CLOSE_MARK = '（整合の見張り）';
export const closeComment = (fact, url) => `${fact}なので閉じました（${str(url)}）${CLOSE_MARK}`;

// (a) PR の状態と review から、課題をどうするか。
// 入力: issue（Paperclip）・pr（GitHub の GET /repos/:o/:r/pulls/:n）・reviews（GET …/reviews）・ownerLogin（鍵の持ち主の login）・ownerName（会社の持ち主の名前）・
//       notified（前に知らせた review の id の集合）
// 返り: { action: 'close', how: 'merged'|'closed'|'approved', by, at, url, comment } / { action: 'notify', items: [{ id, login, at, url }], comment } / { action: 'none', why }
// closedBy: merge せずに close した PR を閉じた人の login（GitHub の issue の closed_by・分からなければ空）
export function judgePr({ issue, pr, reviews = [], ownerLogin = '', ownerName = '持ち主', notified = new Set(), closedBy = '' }) {
  if (!issue || !pr) return { action: 'none', why: 'no-pr' };
  const created = ms(issue.createdAt) ?? 0;
  const nameOf = login => (ownerLogin && str(login).toLowerCase() === ownerLogin.toLowerCase() ? ownerName : str(login) || '誰か');
  if (pr.merged_at || pr.merged === true) {
    const by = nameOf(pr.merged_by?.login);
    const at = pr.merged_at || pr.closed_at || null;
    const fact = `${by} が GitHub で ${jstLabel(at)} に merge 済み`;
    return { action: 'close', how: 'merged', by, at, url: str(pr.html_url), note: fact, comment: closeComment(fact, pr.html_url) };
  }
  if (str(pr.state).toLowerCase() === 'closed') {
    const at = pr.closed_at || null;
    const by = str(closedBy) ? nameOf(closedBy) : 'PR を閉じた人';
    const fact = str(closedBy) ? `${by} が GitHub で ${jstLabel(at)} に PR を merge せずに close 済み` : `PR は GitHub で ${jstLabel(at)} に merge されずに close 済み`;
    return { action: 'close', how: 'closed', by, at, url: str(pr.html_url), note: fact, comment: closeComment(fact, pr.html_url) };
  }
  if (ownerLogin) {
    const r = latestDecisive(reviews, ownerLogin);
    if (r && r.state === 'APPROVED' && (ms(r.submitted_at) ?? 0) > created) {
      const url = str(r.html_url) || str(pr.html_url);
      const fact = `${ownerName}が GitHub で ${jstLabel(r.submitted_at)} に承認済み`;
      return { action: 'close', how: 'approved', by: ownerName, at: r.submitted_at, url, note: fact, comment: closeComment(fact, url) };
    }
  }
  // 持ち主でない人の承認（課題ができた後・まだ知らせていない物）。人ごとの最後の効く review が APPROVED の時だけ
  const others = new Map();
  for (const r of reviews || []) {
    const login = str(r?.user?.login);
    if (!login || (ownerLogin && login.toLowerCase() === ownerLogin.toLowerCase()) || /\[bot\]$/.test(login)) continue;
    const last = latestDecisive(reviews, login);
    if (last && last.state === 'APPROVED' && (ms(last.submitted_at) ?? 0) > created && !notified.has(String(last.id))) others.set(login, last);
  }
  if (others.size) {
    const items = [...others.values()].map(r => ({ id: String(r.id), login: str(r.user?.login), at: r.submitted_at, url: str(r.html_url) || str(pr.html_url) }));
    const who = items.map(x => `${x.login} が ${jstLabel(x.at)} に`).join('、');
    return { action: 'notify', items, comment: `GitHub の知らせ: ${who}承認しました（${items[0].url}）。${ownerName}の承認・merge ではないので、この課題は閉じていません。` };
  }
  return { action: 'none', why: 'open' };
}

// (c) 承認待ちの重なり。同じ担当・同じ題（空白をそろえる）・同じ本文（payload.replyBody。無ければ to と channel）の pending を 1 組にし、
const norm = s => str(s).replace(/\s+/g, ' ').trim();
export function dupApprovals(pending = []) {
  const groups = new Map();
  for (const a of pending) {
    if (!a || a.status !== 'pending' || a.type !== 'request_board_approval' || !a.requestedByAgentId) continue;
    const p = a.payload || {};
    const title = norm(p.title);
    if (!title || /^メール整理の提案/.test(title)) continue;
    const body = norm(p.replyBody);
    const k = JSON.stringify([a.requestedByAgentId, title, body || JSON.stringify([p.to ?? null, p.channel ?? null])]);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(a);
  }
  const out = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((x, y) => (ms(y.createdAt) ?? 0) - (ms(x.createdAt) ?? 0));
    out.push({ keep: g[0], drop: g.slice(1) });
  }
  return out;
}

// (c') 元の課題が閉じた承認待ち: 結び付いた課題（GET /approvals/:id/issues）が 1 つ以上あり、全部が承認を出した後に done・cancelled になった物。
// 担当の整合の見回り（kit/agents/office.md）で「<誰> が返信済み」と閉じた課題・人が Slack の「対応済み」で閉じた課題に残った承認を取り下げる。
// issuesOf: 承認の id → 課題の配列（読めなかった時は null で、取り下げない）。返り: [{ approval, issue（閉じた課題の 1 つ目） }]
const CLOSED_ST = new Set(['done', 'cancelled']);
export function closedOriginApprovals(pending = [], issuesOf = () => null) {
  const out = [];
  for (const a of pending) {
    if (!a || a.status !== 'pending' || a.type !== 'request_board_approval' || /^メール整理の提案/.test(norm(a.payload?.title))) continue;
    const issues = issuesOf(a.id);
    if (!Array.isArray(issues) || !issues.length) continue;
    const created = ms(a.createdAt) ?? 0;
    if (issues.every(i => i && CLOSED_ST.has(i.status) && (ms(i.completedAt || i.cancelledAt || i.updatedAt) ?? 0) >= created)) out.push({ approval: a, issue: issues[0] });
  }
  return out;
}

// (b) 決まったのに動かない課題の候補。issue ごとに最後に決まったカードを見る。
// 入力: decided（status=decided のカード）・open（status=open のカード）・issues（id → 課題）・now・woken（前に起こしたカードの id → 記録）
// 除く: 通知のカード（読みました）・「あとで」（later・持ち主が待つと決めた）・課題が blocked でない・担当がいない・決まって 24 時間たっていない・
//       同じ課題に開いたカードがある（新しい問いを待っている）・同じカードで前に起こした
export function staleDecisions({ decided = [], open = [], issues = new Map(), now = Date.now(), woken = {} }) {
  const openFor = new Set(open.filter(c => c && c.status === 'open').map(c => c.originIssueId || c.targetIssueId).filter(Boolean));
  const latest = new Map();
  for (const d of decided) {
    if (!d || d.status !== 'decided' || isNotice(d)) continue;
    const iid = d.originIssueId || d.targetIssueId;
    if (!iid) continue;
    const prev = latest.get(iid);
    if (!prev || (ms(d.decidedAt) ?? 0) > (ms(prev.decidedAt) ?? 0)) latest.set(iid, d);
  }
  const out = [];
  for (const [iid, card] of latest) {
    const issue = issues.get(iid);
    const at = ms(card.decidedAt);
    if (!issue || issue.status !== 'blocked' || !issue.assigneeAgentId || at === null) continue;
    if (str(card.chosenOptionId) === 'later') continue;
    if (now - at < STALE_CARD_MS || openFor.has(iid) || woken[card.id]) continue;
    out.push({ card, issue });
  }
  return out.sort((a, b) => (ms(a.card.decidedAt) ?? 0) - (ms(b.card.decidedAt) ?? 0));
}
// 担当（AI）が、その時刻の後に課題へ書いたか（書いていれば答えを読んで、理由があって止めている）
export const agentSpokeAfter = (comments = [], atMs) => (comments || []).some(c => c && c.authorAgentId && (ms(c.createdAt) ?? 0) > atMs);

export function wakeBody({ card, issue }) {
  const ans = str(card.chosenOptionId) || '（答えの id なし）';
  return { reason: `判断カード「${norm(card.title).slice(0, 40)}」の答え ${ans} が ${jstLabel(card.decidedAt)} に出たのに、${issue.identifier} が止まったまま（整合の見張り）`, payload: { issueId: issue.id, taskId: issue.id, decisionId: card.id } };
}

// 取り下げの note（承認の reject の decisionNote）
export const withdrawNote = why => `${WITHDRAW_HEAD} ${why}（整合の見張り・持ち主のやる事なし）`;

// 閉じた記録（秘書の語りかけの材料）: 足して、古い物（KEEP_DAYS より前）を落とし、新しい KEEP_MAX 件まで
export function addClosed(items = [], add = [], now = Date.now()) {
  const seen = new Set();
  return [...add, ...(items || [])].filter(x => x && (ms(x.at) ?? 0) >= now - KEEP_DAYS * DAY)
    .filter(x => { const k = `${x.issueId}|${x.how}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => (ms(b.at) ?? 0) - (ms(a.at) ?? 0)).slice(0, KEEP_MAX);
}

// 秘書の語りかけの材料に渡す「他で片付いた件」（その会社・since より後に閉じた物）。返り: [{ issue, title, by, how, at }]（新しい順）
export function externalDoneFor(file, { companyId, since }) {
  const items = Array.isArray(file?.items) ? file.items : [];
  return items.filter(x => x && x.companyId === companyId && (ms(x.at) ?? 0) > since)
    .sort((a, b) => (ms(b.at) ?? 0) - (ms(a.at) ?? 0))
    .map(x => ({ issueId: str(x.issueId), issue: x.identifier ?? null, title: str(x.title).slice(0, 50), by: str(x.by), how: str(x.how), at: x.at, doneAt: x.doneAt ?? null }));
}
// 閉じた記録の 1 件の鍵（同じ課題でも片付け方が違えば別の件・addClosed の重なりの鍵と同じ）
export const closedKey = x => `${str(x?.issueId)}|${str(x?.how)}`;
// まだ伝えていない件（その会社・KEEP_DAYS 以内に閉じた物・told に鍵の無い物）。前の語りかけの時刻では絞らない（語りかけが 24 時間出なかった日に落とさない）。
// 返り: externalDoneFor と同じ形に key を足した物（新しい順）
export function externalUntold(file, { companyId, told = {}, now = Date.now() }) {
  const items = Array.isArray(file?.items) ? file.items : [];
  const t = told && typeof told === 'object' ? told : {};
  return items.filter(x => x && x.companyId === companyId && (ms(x.at) ?? 0) >= now - KEEP_DAYS * DAY && !t[closedKey(x)])
    .sort((a, b) => (ms(b.at) ?? 0) - (ms(a.at) ?? 0))
    .map(x => ({ key: closedKey(x), issueId: str(x.issueId), issue: x.identifier ?? null, title: str(x.title).slice(0, 50), by: str(x.by), how: str(x.how), at: x.at, doneAt: x.doneAt ?? null }));
}
// 印の覚えが無い時（この仕組みを配った最初の回）: 前の語りかけ（until・ms）以前に閉じた件を、伝えた事にする（前の時刻の窓の仕組みで材料に載っていた）
export function seedTold(file, { companyId, until }) {
  const out = {};
  if (!Number.isFinite(until)) return out;
  for (const x of Array.isArray(file?.items) ? file.items : []) {
    if (x && x.companyId === companyId && (ms(x.at) ?? Infinity) <= until) out[closedKey(x)] = { at: new Date(until).toISOString(), via: 'seed' };
  }
  return out;
}
// 古い印（KEEP_DAYS + 1 日より前に付けた物）を消す（closed.json から落ちた件の印は要らない）
export function pruneTold(told, now = Date.now()) {
  const out = {};
  for (const [k, v] of Object.entries(told && typeof told === 'object' ? told : {})) if ((ms(v?.at) ?? 0) >= now - (KEEP_DAYS + 1) * DAY) out[k] = v;
  return out;
}
// 印を付ける（via: 'brief' 語りかけの材料・'notice' 見張りが直接書いた知らせ）
export function markTold(told, items = [], now = Date.now(), via = 'brief') {
  const out = { ...(told && typeof told === 'object' ? told : {}) };
  for (const x of items || []) if (x) out[x.key || closedKey(x)] = { at: new Date(now).toISOString(), via };
  return out;
}
// merge せずに close した PR の閉じた人を読む GitHub の GET（PR の API には閉じた人が無く、issue の API の closed_by にある）
export const prIssuePath = ref => `/repos/${ref.repo}/issues/${ref.number}`;

// 語りかけの材料での片付け方の言葉
export const HOW_WORD = Object.freeze({ merged: 'GitHub で merge', closed: 'GitHub で PR を閉じた', approved: 'GitHub で承認', 'desk-replied': 'サポート窓口 で返信', 'desk-dismissed': 'サポート窓口 で返信不要にした', 'desk-status': 'サポート窓口 でチケットが閉じた' });

// (d) サポート窓口 のチケットの返信待ち: 見張り（cron）が desk の鍵で GET だけし、返信済み・返信不要・閉じたチケットなら課題を事後報告つきで閉じる。
//     拾うのは 2 つの型だけ（チケットの番号が別の目的で題に出る課題、例えば開発に回した不具合の課題は閉じない）:
//       - サポート窓口が持つ「[問い合わせ] TKT-…」の題の課題（kit/company/support.md の「自分に回した課題」の 2〜4 の返信待ち）
// (e) Slack の返事待ち: Slack は cron の bot の鍵で DM を読めない（読めるかも未確認）ので、担当を issueId つきで起こして読み直させる。
//     同じ課題は RECHECK_MS に 1 回まで・更新が RECHECK_MS より新しい課題は起こさない（担当が読んだばかり）。
export { TKT_RE };
export const SUPPORT_AGENT_NAME = 'サポート窓口';
export const RECHECK_MS = 12 * 3600_000;
const TKT_IN = /(?<![\w-])TKT-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g;
const isOpen = i => !!i && OPEN_STATUSES.includes(i.status);
export const channelOf = a => str(a?.payload?.channel).toLowerCase();

// 課題のチケットの番号: desk の承認の payload（ticketId・to の最初の語）→ 題（番号が 1 つだけの時）。本文は見ない（関連の別のチケットが載る）
export function deskRefOf(issue, approvals = []) {
  for (const a of approvals || []) { if (channelOf(a) !== 'desk') continue; const t = ticketOfPayload(a.payload); if (t) return t; }
  const found = new Set(str(issue?.title).match(TKT_IN) || []);
  const one = found.size === 1 ? [...found][0] : null;
  return one && TKT_RE.test(one) ? one : null;
}
// サポート窓口の返信待ちの課題（担当の名前で見る・題は support.md の「[問い合わせ] TKT-… <件名>」）
export const isSupportReplyIssue = (issue, agentName, name = SUPPORT_AGENT_NAME) => isOpen(issue) && agentName === name && /^\[問い合わせ\]\s*TKT-/.test(str(issue?.title));

// チケット（GET /admin/tickets/:id の応答）が片付いたか。返り: null（まだ）か { how, at, note }
export function deskDone(detail, tkt) {
  const s = summarize(detail);
  if (!s.handled) return null;
  if (s.replied) return { how: 'desk-replied', at: s.lastReply?.at ?? null, note: `サポート窓口 で ${jstLabel(s.lastReply?.at)} に返信済み（${tkt}）` };
  if (s.customerSeq > 0 && s.dismissedCustomerSeq >= s.customerSeq) return { how: 'desk-dismissed', at: null, note: `サポート窓口 の画面で「返信不要」に済み（${tkt}）` };
  return { how: 'desk-status', at: null, note: `サポート窓口 のチケットが ${s.status}（${tkt}）` };
}
export const deskCloseComment = (done, tkt) => closeComment(done.note, `サポート窓口 ${tkt}`);

const SLACK_LINK_RE = /https:\/\/[\w.-]*slack\.com\/archives\//;
// 担当が Slack の返事を待つ時に本文に足す行（kit/usage-rules/owner-asks.md の「聞く前に相手の場所を読む」）
export const SLACK_WAIT_MARK = '返事待ち: Slack';
// Slack に関わる課題（本文・題に Slack の permalink か、題に「Slack」・本文に「返事待ち: Slack」）
export const slackRelated = issue => { const t = `${str(issue?.title)}\n${str(issue?.description)}`; return SLACK_LINK_RE.test(t) || t.includes(SLACK_WAIT_MARK) || /Slack/.test(str(issue?.title)); };
// Slack の返事・送信を待つ課題か: 開いた（blocked・in_review）・担当がいる・Slack に関わる課題か、slack の承認待ちに結び付いた課題
// （slackApprovalIssueIds: 承認待ちの payload の channel が slack の承認に結び付いた課題の id）
export const isSlackWaitIssue = (issue, { slackApprovalIssueIds = new Set() } = {}) => isOpen(issue) && !!issue.assigneeAgentId && (slackApprovalIssueIds.has(issue.id) || slackRelated(issue));
// 課題の問い（GET /issues/:id/interactions の 1 件）が持ち主の答えを待っているか
export const isPendingInteraction = x => !!x && ['pending', 'open'].includes(str(x.status).toLowerCase());
// 起こす順（1 日 8 件の枠を、持ち主が今聞かれている課題から使う・担当Aさんの件の型）:
//   1. 持ち主への問いが答え待ち・slack の承認待ち・本文に「返事待ち: Slack」 2. まだ起こしていない課題 → 前に起こした時刻の古い順 3. 更新の新しい順
// asking: 1 に当たる課題の id の集合
export function slackRecheckOrder(cands = [], { rechecked = {}, asking = new Set() } = {}) {
  const last = i => ms(rechecked[i.id]?.at || rechecked[i.id]) ?? 0;
  const mark = i => (asking.has(i.id) || `${str(i.title)}\n${str(i.description)}`.includes(SLACK_WAIT_MARK) ? 0 : 1);
  return [...cands].sort((a, b) => mark(a) - mark(b) || last(a) - last(b) || (ms(b.updatedAt) ?? 0) - (ms(a.updatedAt) ?? 0));
}
// 起こしてよいか: 前に起こしてから RECHECK_MS・課題の更新から RECHECK_MS たった物
export function slackRecheckDue(issue, { now = Date.now(), rechecked = {} } = {}) {
  const last = ms(rechecked[issue.id]?.at || rechecked[issue.id]);
  if (last !== null && now - last < RECHECK_MS) return false;
  const upd = ms(issue.updatedAt);
  return upd === null || now - upd >= RECHECK_MS;
}
export function recheckBody(issue) {
  return { reason: `${issue.identifier} の相手の場所（Slack のスレッド・DM）を読み直す: 済んでいれば状態を進めて閉じ、持ち主に「送ったか」を聞かない。変わりが無ければ何も書かずに終える（決まり L6ca4875b・整合の見張り）`, payload: { issueId: issue.id, taskId: issue.id, recheck: 'slack' } };
}
