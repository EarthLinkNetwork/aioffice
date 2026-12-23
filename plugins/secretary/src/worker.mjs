// 秘書の気づきの plugin の worker。範囲: docs/review/2026-11-21-secretary-awareness-scope.md（開発元の記録）の「作り方」の部品 2〜10
// - event は表への 1 行の追記だけ（待ち行列で 1 本ずつ・処理はすぐ返す）
// - 会社の物は見回りの口（/tick）の中だけで書き換える。メール照合は読み取り専用。同時に 1 つ・20 秒の枠
// 見回りの順: 秘書を確かめる → これまでの見回りの片付け（取り込み・止まった回・起こし直し・古い in_review を閉じる）→ たまった出来事を読み直す → 見回りを作る → 古い行を片付ける
import { mailParent } from './mail-parent.mjs';
import { gateRoute, fromOwnerOrAssignee } from '../../owner-gate.mjs';
import { deliverTalks, handleHandoff, rememberTalk, talkPlan } from './daily.mjs';
import { definePlugin, runWorker } from '@paperclipai/plugin-sdk';
import { makeBudget, singleFlight, serialQueue, validTimeZone } from '../../notify/src/lib.mjs';
import { EVENT_TYPES, ROUND, ROUND_ORIGIN, roundEveryOf, ANSWERED, OPEN_ROUND, LANGS, eventRow, eventLine, isRoundIssue, isReaction, isHumanComment, pickRound, fitLines, shouldStartRound, isStalled, roundBody, roundTitle, proposalsFrom, proposalQuestion, proposalQuestionState, refreshHow, dayOf, PROPOSAL_ORIGIN, proposalBody, NOTICE_ORIGIN, shouldNotice, noticeText, REMIND, REMIND_ORIGIN, askedAtOf, proposalBacklog, shouldRemind, remindText, remindQuestion, REWRITE, isRewriteRound, rootOriginOf, rewriteCountOf, unauthoredQuestion, returnedReason, proposalProblems, bodyProblems, problemText, rewriteTitle, rewriteBody, rewritesFrom, rewriteNote, firstAskedOf, WORK_ORIGIN, pickAgent, workText, oldWithdrawReason, JUDGE_ORIGIN, JUDGE_OPEN, isOpenJudge } from './lib.mjs';

const S = (companyId, stateKey) => ({ scopeKind: 'company', scopeId: companyId, stateKey });
const SECRETARY = c => S(c, 'secretary'), ROUNDS = c => S(c, 'rounds');
const ms = t => { const n = Date.parse(t || ''); return Number.isFinite(n) ? n : 0; };
const ID = /^[A-Za-z0-9-]{1,64}$/;
// 本体の一覧を 1 回で全部（上限 limit 件）読む（0.2.5・範囲 docs/review/2026-12-08-brief-thread-paging-scope.md）。
// 本体の一覧は limit で切って返し、並びは作った日の順でないので、少しだけ読んで探すと、件数が増えた時に開いた物を取りこぼす。
// 本体の plugin の口は offset を 2 回掛ける（SQL の offset の後に rows.slice(offset, offset + limit)・2026.1001.0）ので、offset で頁を読まない。
// 読めない時は投げる（呼び出し側の「読めなければ失敗」を変えない）。上限に届いた時は capped を立てる
const LIST_ALL_LIMIT = 2000;
async function listAll(deps, query, { limit = LIST_ALL_LIMIT } = {}) {
  const got = (await deps.issues.list({ ...query, limit })) || [];
  const out = [];
  const seen = new Set();
  for (const i of got) if (i && !seen.has(i.id)) { seen.add(i.id); out.push(i); }
  if (got.length >= limit) out.capped = true;
  return out;
}
const DAY = 24 * 3600_000;
// 表の行を残す日数（終わった行・こだま・落ちは 14 日・持ち主の返事は 90 日・渡したまま取り込めなかった行は 7 日・独立レビュー P3-5）
const KEEP = { closedDays: 14, prefDays: 90, sentDays: 7 };
const ROUND_STATUSES = ['backlog', 'todo', 'in_progress', 'blocked', 'done', 'in_review', 'cancelled'];

// plugin の表への読み書き（SQL はここだけ・どれも会社の id で絞る）
export function dbStore(db) {
  const t = `${db.namespace}.events`;
  const idList = ids => ids.map(Number).filter(Number.isFinite).join(',');
  const textList = ids => ids.filter(x => ID.test(String(x))).join(',');
  return {
    addEvent: r => db.execute(`INSERT INTO ${t} (company_id, kind, event_type, entity_id, issue_id, run_id, actor_type, occurred_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (company_id, event_type, entity_id, occurred_at) DO NOTHING`, [r.companyId, r.kind, r.eventType, r.entityId, r.issueId || '', r.runId || '', r.actorType, r.occurredAt]),
    pending: (companyId, limit = 1000) => db.query(`SELECT id, kind, event_type AS "eventType", entity_id AS "entityId", issue_id AS "issueId", actor_type AS "actorType", occurred_at AS "occurredAt", attempts FROM ${t} WHERE company_id = $1 AND state = 'pending' ORDER BY id LIMIT ${Number(limit)}`, [companyId]),
    setState: (companyId, ids, state) => ids.length ? db.execute(`UPDATE ${t} SET state = $2, updated_at = now() WHERE company_id = $1 AND id = ANY(string_to_array($3, ',')::bigint[])`, [companyId, state, idList(ids)]) : null,
    // 持ち主の返事: 本文（400 字まで）を残し、次の回の本文の柵に入れる（独立レビュー P2-2）
    setPref: (companyId, id, note) => db.execute(`UPDATE ${t} SET state = 'pref', note = $3, updated_at = now() WHERE company_id = $1 AND id = $2`, [companyId, Number(id), String(note).slice(0, ROUND.lineChars)]),
    prefs: (companyId, n = ROUND.prefN) => db.query(`SELECT note, occurred_at AS "at" FROM ${t} WHERE company_id = $1 AND state = 'pref' ORDER BY occurred_at DESC, id DESC LIMIT ${Number(n)}`, [companyId]),
    // 読み直しに失敗した行: 数えて pending に残す。累計が maxAttempts で落ち（一時の失敗でこだまにしない・独立レビュー P3-2）
    retry: (companyId, ids) => ids.length ? db.execute(`UPDATE ${t} SET state = CASE WHEN attempts + 1 >= ${ROUND.maxAttempts} THEN 'dropped' ELSE 'pending' END, attempts = attempts + 1, updated_at = now() WHERE company_id = $1 AND id = ANY(string_to_array($2, ',')::bigint[])`, [companyId, idList(ids)]) : null,
    send: (companyId, ids, roundIssueId) => ids.length ? db.execute(`UPDATE ${t} SET state = 'sent', round_issue_id = $2, updated_at = now() WHERE company_id = $1 AND id = ANY(string_to_array($3, ',')::bigint[])`, [companyId, roundIssueId, idList(ids)]) : null,
    finishRound: (companyId, roundIssueId) => db.execute(`UPDATE ${t} SET state = 'done', updated_at = now() WHERE company_id = $1 AND round_issue_id = $2 AND state = 'sent'`, [companyId, roundIssueId]),
    // 失敗した回の出来事を戻す。見回りの失敗（秘書が答えない）は出来事のせいではないので、数えず・落とさない（設計 2026-11-24 §3.4）
    failRound: (companyId, roundIssueId) => db.execute(`UPDATE ${t} SET state = 'pending', round_issue_id = NULL, updated_at = now() WHERE company_id = $1 AND round_issue_id = $2 AND state = 'sent'`, [companyId, roundIssueId]),
    // 落ちにした行を pending に戻す（前の版の決まりで落ちた出来事を、持ち主の指示で戻す時）。落ちの行は掃除まで表に残っている
    requeue: (companyId) => db.execute(`UPDATE ${t} SET state = 'pending', attempts = 0, round_issue_id = NULL, updated_at = now() WHERE company_id = $1 AND state = 'dropped'`, [companyId]),
    // その run たちが作った課題の id（違反を数える・独立レビュー P2-3）
    issuesByRuns: async (companyId, runIds) => {
      const list = textList(runIds);
      if (!list) return [];
      const rows = await db.query(`SELECT DISTINCT entity_id AS "id" FROM ${t} WHERE company_id = $1 AND kind = 'issue' AND run_id = ANY(string_to_array($2, ','))`, [companyId, list]);
      return (rows || []).map(r => r.id);
    },
    prune: (companyId, now) => db.execute(`DELETE FROM ${t} WHERE company_id = $1 AND ((state IN ('done', 'echo', 'dropped') AND updated_at < $2) OR (state = 'pref' AND occurred_at < $3) OR (state = 'sent' AND updated_at < $4))`, [companyId, new Date(now - KEEP.closedDays * DAY).toISOString(), new Date(now - KEEP.prefDays * DAY).toISOString(), new Date(now - KEEP.sentDays * DAY).toISOString()]),
    counts: async companyId => {
      const rows = await db.query(`SELECT state, count(*)::int AS n FROM ${t} WHERE company_id = $1 GROUP BY state`, [companyId]);
      return Object.fromEntries((rows || []).map(r => [r.state, Number(r.n)]));
    },
    // いちばん新しく受け取った出来事（id は bigserial で増える一方。古い行を消しても減らないので、受け取りが止まったかの見張りに使う）
    lastEvent: async companyId => {
      // 別名を id にすると ORDER BY が文字の並びになる（"999" > "1431"・2026-12-03 に開発元の実物で 98・999 と出た）。数の id で並べ、文字にするのは JS で
      const rows = await db.query(`SELECT id AS eid, occurred_at FROM ${t} WHERE company_id = $1 ORDER BY id DESC LIMIT 1`, [companyId]);
      const r = rows && rows[0];
      return r ? { id: String(r.eid), at: new Date(r.occurred_at).toISOString() } : null;
    },
  };
}

// 秘書の id: 見回りの body から受け、会社の一致と状態を本体で確かめる（N-P3-4）
async function secretaryOf(deps, companyId, body) {
  const given = typeof body?.secretaryAgentId === 'string' && ID.test(body.secretaryAgentId) ? body.secretaryAgentId : null;
  const cur = await deps.state.get(SECRETARY(companyId));
  if ((cur?.id || null) !== given) await deps.state.set(SECRETARY(companyId), { id: given });
  if (!given) return null;
  const a = await deps.agents.get(given, companyId).catch(() => null);
  if (!a || a.companyId !== companyId || a.status === 'terminated') return null;
  return a;
}

const freshRounds = r => ({ day: null, roundsToday: 0, deepUsed: 0, lastRoundAt: null, imported: [], woke: [], closedReview: [], toReview: [], toChildren: {}, children: 0, toCancel: [], closeTries: {}, stalls: 0, stallStreak: 0, lastNoticeAt: null, noticeError: null, lastRemindAt: null, remindError: null, lastRewriteAt: null, rewrites: {}, rwSent: {}, rewritten: 0, withdrawn: 0, routed: 0, refused: 0, rwBack: {}, wdReview: null, daily: null, dailyError: null, held: 0, dropped: 0, violations: 0, lastViolations: 0, proposals: 0, errors: 0, lastError: null, ...(r || {}) });

// 見回りの run が作った課題を数える（保証 4）: その回の run（取り込みまでに始まった物）が作った課題と、見回りの子孫で秘書が作った課題を合わせる
async function countViolations(deps, companyId, round, secretaryId, importedAt) {
  const orch = await deps.issues.summaries.getOrchestration({ issueId: round.id, companyId }).catch(() => null);
  const runIds = (orch?.runs || []).filter(r => r && r.agentId === secretaryId && (!r.startedAt || ms(r.startedAt) <= ms(importedAt))).map(r => r.id);
  const byRun = await deps.store.issuesByRuns(companyId, runIds);
  const sub = await deps.issues.getSubtree(round.id, companyId, { includeRoot: false }).catch(() => null);
  const bySub = (sub?.issues || []).filter(i => i.originKind !== PROPOSAL_ORIGIN && i.createdByAgentId === secretaryId && ms(i.createdAt) <= ms(importedAt)).map(i => i.id);
  return new Set([...byRun, ...bySub].filter(id => id !== round.id)).size;
}

// 作って 30 分以内のカードの確かめの束が開いているか（lib.mjs の isOpenJudge）。読めない時は false
async function openJudgeOf(deps, companyId, now) {
  try {
    const lists = await Promise.all([...JUDGE_OPEN].map(status => listAll(deps, { companyId, originKind: JUDGE_ORIGIN, status })));
    return lists.flat().some(i => i && i.companyId === companyId && isOpenJudge(i, now));
  } catch { return false; }
}
// 見回りの課題を状態ごとに読む（本体の一覧は優先度と最近の動きの順なので、1 つの一覧だと古い in_review や取り込み前の回が漏れる・独立レビュー P2-2）
async function listRounds(deps, companyId) {
  // 1 つでも読めなければ見回り全体を失敗にする（開いた回を見落として 2 つ目を作らない・再レビュー P3-2）
  const lists = await Promise.all(ROUND_STATUSES.map(status => listAll(deps, { companyId, originKind: ROUND_ORIGIN, status })));
  const byId = new Map();
  for (const i of lists.flat()) if (isRoundIssue(i) && i.companyId === companyId && ID.test(String(i.id))) byId.set(i.id, i);
  return [...byId.values()].sort((a, b) => ms(b.createdAt) - ms(a.createdAt));
}

const errText = e => String(e?.message || e).slice(0, 200);

const findKid = async (deps, companyId, originId) => ((await deps.issues.list({ companyId, originKind: PROPOSAL_ORIGIN, originId, limit: 5 })) || []).find(i => i && i.originKind === PROPOSAL_ORIGIN && i.originId === originId) || null;

// 聞かずに進める仕事（do・work）を、担当宛ての課題にして起こす（範囲: 開発元の記録 docs/review/2026-12-04-withdraw-routes-work-scope.md）。
// 課題は originId で探してから作る（二度作らない）。who に当たる担当が決まらない時は秘書（fallbackId）に渡す（誰にも渡らないままにしない）。
// 起こすのは課題の id つき（requestWakeup）。起こすのが落ちても課題は残る（担当つきの todo なので、本体が担当を起こす）
async function routeWork(deps, companyId, { originId, work, lang, source, fallbackId, agentsOf }) {
  const have = ((await deps.issues.list({ companyId, originKind: WORK_ORIGIN, originId, limit: 5 })) || []).find(i => i && i.originKind === WORK_ORIGIN && i.originId === originId);
  if (have) return { issue: have, made: false, who: work.who };
  const agent = pickAgent(await agentsOf(), work.who);
  const assigneeAgentId = agent?.id || fallbackId || null;
  if (!assigneeAgentId) throw new Error('work: no agent to hand it to');
  const issue = await deps.issues.create({ companyId, ...workText({ work, lang, source, unmatched: !agent }), status: 'todo', priority: 'medium', assigneeAgentId, originKind: WORK_ORIGIN, originId });
  await Promise.resolve().then(() => deps.issues.requestWakeup(issue.id, companyId, { idempotencyKey: `secretary-work:${issue.id}`, reason: 'secretary handed over work' })).catch(() => {});
  return { issue, made: true, who: agent?.name || work.who };
}

// 書き直しの回の結果を取り込む（仕様 2026-12-04 5 節）。plan: 回を作った時に覚えた [{ n, kidId, root, tries }]。
// 返った提案ごとに新しい子の課題（originId は <最初の originId>:r<回数>）を作り、古い子の課題に一言を書いて done にする。取り下げは、理由を書いて done にする。
// 古い問いには触らない（SDK に取り下げの口が無い。開いた課題の問いだけがカードになるので、課題を閉じれば古いカードは消える）。
// 持ち主が先に答えた提案・もう閉じた提案・返事に無い提案は、そのままにする。途中で止まっても、次の見回りで同じ所から続けられる（子は originId で探してから作る）
async function importRewrites(deps, companyId, round, plan, { st, lang, now, budget, agentsOf }) {
  const res = rewritesFrom(await deps.issues.listComments(round.id, companyId), round.assigneeAgentId) || [];
  let failed = false;
  // 持ち主が先に答えた提案は置き換えない・閉じない。確かめは、作る前と閉じる直前の 2 回（間に答えが入った時は古い提案を残す）
  const answered = async id => ((await deps.issues.listInteractions(id, companyId)) || []).some(x => x && (x.status === 'answered' || x.status === 'accepted'));
  // 受けなかった返事（形の揃わない取り下げ・do）: 提案はそのままにし、理由を覚えて次の書き直しの回に載せる。同じ回の取り込みのやり直しで二度数えない
  const refuse = (root, code) => {
    if (st.rwBack?.[root]?.round !== round.id) st.refused = (st.refused || 0) + 1;
    st.rwBack = Object.fromEntries([...Object.entries(st.rwBack || {}).filter(([k]) => k !== root), [root, { code, round: round.id }]].slice(-200));
  };
  for (const item of plan) {
    if (budget.over()) return false;
    const rw = res.find(x => x.n === item.n);
    if (!rw) continue;
    try {
      const old = await deps.issues.get(item.kidId, companyId);
      if (!old || old.companyId !== companyId) continue;
      // 前の版で取り下げて閉じた提案の見直し（1 回だけ）: 仕事が残るなら担当に回す。承認の要る事なら開き直して持ち主に出す側に倒す。
      // 取り下げのまま（withdraw）・形の揃わない返事は、閉じたままにする。書き直しが返った時は、下の道で新しい提案を作る
      if (item.review) {
        if (old.status !== 'done') continue;
        if (rw.do) {
          const w = await routeWork(deps, companyId, { originId: `${item.root}:do`, work: rw.do, lang, source: old, fallbackId: round.assigneeAgentId, agentsOf });
          if (w.made) { st.routed = (st.routed || 0) + 1; await deps.issues.createComment(old.id, rewriteNote({ lang, routed: true, review: true, next: w.issue.identifier || w.issue.id, who: w.who }), companyId); }
          continue;
        }
        if (rw.refused === 'do-needs-approval') {
          await deps.issues.createComment(old.id, rewriteNote({ lang, reopened: true }), companyId);
          await deps.issues.update(old.id, { status: 'in_review' }, companyId);
          refuse(item.root, rw.refused);
          continue;
        }
        if (rw.withdraw || rw.refused) continue;
      } else {
        if (!['in_review', 'backlog'].includes(old.status)) continue;
        if (await answered(old.id)) continue;
        if (rw.refused) { refuse(item.root, rw.refused); continue; }
        if (rw.do) {
          // 聞かずに進める: 仕事の課題を担当宛てに作って起こし、提案は行き先つきの一言で閉じる（課題は originId で探してから作るので、やり直しで二度作らない）
          const w = await routeWork(deps, companyId, { originId: `${item.root}:do`, work: rw.do, lang, source: old, fallbackId: round.assigneeAgentId, agentsOf });
          if (w.made) st.routed = (st.routed || 0) + 1;
          // 作っている間に持ち主が答えた時は、提案を残す（閉じない）。回した仕事の方に、その事を書く
          if (await answered(old.id)) { await deps.issues.createComment(w.issue.id, rewriteNote({ lang, answeredFirst: true, next: old.identifier || old.id }), companyId); continue; }
          await deps.issues.createComment(old.id, rewriteNote({ lang, routed: true, next: w.issue.identifier || w.issue.id, who: w.who }), companyId);
          await deps.issues.update(old.id, { status: 'done' }, companyId);
          continue;
        }
        if (rw.withdraw) {
          await deps.issues.createComment(old.id, rewriteNote({ lang, withdrawn: true, reason: rw.reason, because: rw.because }), companyId);
          await deps.issues.update(old.id, { status: 'done' }, companyId);
          st.withdrawn++;
          continue;
        }
      }
      const originId = `${item.root}:r${item.tries + 1}`;
      let kid = await findKid(deps, companyId, originId), fresh = false;
      if (!kid) {
        const p = { ...rw.proposal, title: rw.proposal.title || String(old.title || '') };
        // まだ出せる形でない書き直しは、書き直しの回数が残っている間だけ、出さずに次の回に載せる
        const hold = proposalProblems(p).length > 0 && item.tries + 1 < REWRITE.max;
        const firstAt = firstAskedOf(old.description) || ms(old.createdAt) || now;
        const base = { companyId, title: p.title, description: proposalBody(p, lang, { firstAt }), priority: 'medium', assigneeAgentId: old.assigneeAgentId || round.assigneeAgentId || undefined, parentId: old.parentId || undefined, originKind: PROPOSAL_ORIGIN, originId };
        kid = hold ? await deps.issues.create({ ...base, status: 'backlog' })
          // 確認待ちで作るのが落ちた時は、本体では作れていた（返事だけが落ちた）場合があるので探し直してから、backlog で作って動かす（二度作らない）
          : await deps.issues.create({ ...base, status: 'in_review' }).catch(async () => { const k = (await findKid(deps, companyId, originId)) || await deps.issues.create({ ...base, status: 'backlog' }); if (k.status === 'backlog') await deps.issues.update(k.id, { status: 'in_review' }, companyId).catch(() => {}); return k; });
        st.rewritten++; fresh = true;
      }
      // 見直しで書き直しが返った時: 古い提案は閉じたまま、行き先だけを書く（新しく作れた回に 1 回）
      if (item.review) { if (fresh) await deps.issues.createComment(old.id, rewriteNote({ lang, review: true, next: kid.identifier || kid.id }), companyId); continue; }
      // 作っている間に持ち主が古い問いに答えた時は、古い提案を残し（答えた先を閉じない）、新しい提案の方を一言つきで閉じる
      if (await answered(old.id)) {
        if (['in_review', 'backlog'].includes(kid.status) && !(await answered(kid.id))) {
          await deps.issues.createComment(kid.id, rewriteNote({ lang, answeredFirst: true, next: old.identifier || old.id }), companyId);
          await deps.issues.update(kid.id, { status: 'done' }, companyId);
          if (fresh) st.rewritten--;
        }
        continue;
      }
      await deps.issues.createComment(old.id, rewriteNote({ lang, next: kid.identifier || kid.id }), companyId);
      await deps.issues.update(old.id, { status: 'done' }, companyId);
    } catch (e) { st.errors++; st.lastError = errText(e); failed = true; }
  }
  // 例外で落ちた提案がある回は、取り込み済みにしない（古い提案と新しい提案が両方開いたまま残るのを、次の見回りでやり直して閉じる。
  // 子は originId で探すので二重に作らない）。同じ回のやり直しは 3 回まで（直らない失敗で回を開いたままにしない）
  if (failed) {
    st.importTries = st.importTries || {};
    st.importTries[round.id] = (st.importTries[round.id] || 0) + 1;
    if (st.importTries[round.id] < 3) return false;
  }
  if (st.importTries) { const { [round.id]: _, ...rest } = st.importTries; st.importTries = rest; }
  return true;
}

// 提案 1 つ = 子の課題 1 つ（確認待ち・担当は秘書・親は見回りの課題）。本文は件の形の見出しで書くので、タスクボードの件カードにそのまま出る。
// 本体の create には冪等の鍵が無いので、originId で探してから作る。途中で失敗・時間切れになっても、次の見回りで続きから作れる
async function makeChildren(deps, companyId, round, proposals, lang, budget) {
  const r = { made: 0, found: 0, held: 0, failed: 0, left: false, error: null };
  for (let n = 0; n < proposals.length; n++) {
    if (budget.over()) { r.left = true; break; }
    // 1 つの提案の失敗で、後ろの提案を止めない（失敗した分は次の見回りでもう一度）
    try {
      const p = proposals[n], originId = `${round.id}:${n + 1}`;
      // 出せる形でない提案（選択肢が 2 つに満たない・問いの文が挙げた答えが選択肢に無い）は、確認待ちにしない。
      // 担当を起こさない backlog で置き、書き直しの回に載せる（handleTick。書き直しが尽きた・24 時間たった物は、そこで確認待ちに動かす）
      const hold = proposalProblems(p).length > 0;
      const have = await findKid(deps, companyId, originId);
      if (have) {
        r.found++;
        if (have.status === 'backlog' && !hold) await deps.issues.update(have.id, { status: 'in_review' }, companyId);
        continue;
      }
      const base = { companyId, title: p.title, description: proposalBody(p, lang), priority: 'medium', assigneeAgentId: round.assigneeAgentId || undefined, parentId: round.id, originKind: PROPOSAL_ORIGIN, originId };
      if (hold) { await deps.issues.create({ ...base, status: 'backlog' }); r.made++; r.held++; continue; }
      // 確認待ちで直に作る。失敗した時は、本体では作れていた（返事だけが落ちた）場合があるので探し直し、
      // 無ければ担当を起こさない backlog で作ってから確認待ちに動かす（作れた時点で数える。動かすのが失敗しても、次の見回りが backlog の子を見つけて動かす）
      let kid = await deps.issues.create({ ...base, status: 'in_review' }).catch(() => null);
      if (!kid) {
        kid = await findKid(deps, companyId, originId);
        if (kid) r.found++;
        else { kid = await deps.issues.create({ ...base, status: 'backlog' }); r.made++; }
        if (kid.status === 'backlog') await deps.issues.update(kid.id, { status: 'in_review' }, companyId);
      } else r.made++;
    } catch (e) { r.failed++; r.error = e; }
  }
  return r;
}

// 答えの無い提案の催促（範囲: 開発元の記録 docs/review/2026-12-03-secretary-proposal-remind-scope.md）。
// rows: 答えを待つ問いの付いた提案 [{ issue, askedAt }]・complete: 提案の一覧と問いを全部読めた回か（読み切れなかった回は、数が足りないので新しい催促を作らず、0 件でも閉じない）
// 開いた催促は本体の課題の一覧（originKind）で探す。前の催促は課題を done にするだけ（開いた課題だけを読む受信箱・通知から消える）。提案とその問いには触らない
async function remindProposals(deps, companyId, { st, out, owner, lang, now, rows, complete, save }) {
  const close = i => deps.issues.update(i.id, { status: 'done' }, companyId);
  const opens = (await Promise.all(['in_review', 'backlog'].map(status => listAll(deps, { companyId, originKind: REMIND_ORIGIN, status })))).flat()
    .filter(i => i && i.originKind === REMIND_ORIGIN && i.companyId === companyId).sort((a, b) => ms(b.createdAt) - ms(a.createdAt));
  // 開いたままにするのは一番新しい 1 つだけ。古い物（前の回に閉じ損ねた物）は閉じる
  let cur = opens[0] || null, needQ = false, lastErr = null;
  for (const old of opens.slice(1)) await close(old).catch(e => { lastErr = e; });
  if (cur) {
    const qs = (await deps.issues.listInteractions(cur.id, companyId)) || [];
    if (cur.status === 'backlog') await deps.issues.update(cur.id, { status: 'in_review' }, companyId).catch(e => { lastErr = e; });
    // 問いが無い = 課題を作れて問いを付け損ねた回（下で同じ key で付け直す）。答えを待つ問いが無い = 持ち主が「見た」と答えた・答えなしで終わった → 閉じる
    if (!qs.length) needQ = true;
    if (qs.length && !qs.some(x => x && x.status === 'pending')) { await close(cur); cur = null; }
  }
  const backlog = proposalBacklog(rows, now);
  if (complete && backlog.waiting === 0) {
    if (cur) await close(cur);
    if (lastErr) throw lastErr;
    return;
  }
  const lastAt = Math.max(st.lastRemindAt || 0, cur ? ms(cur.createdAt) : 0) || null;
  if (complete && shouldRemind({ now, backlog, lastRemindAt: lastAt })) {
    const base = { companyId, ...remindText({ lang, backlog }), priority: 'medium', originKind: REMIND_ORIGIN, originId: `remind:${now}` };
    let made;
    // 確認待ちで作れない本体では、backlog で作ってから動かす（知らせの課題と同じ逃げ道）。作れなかった時は 1 時間あけてもう一度
    try { made = await deps.issues.create({ ...base, status: 'in_review' }).catch(async () => { const m = await deps.issues.create({ ...base, status: 'backlog' }); await deps.issues.update(m.id, { status: 'in_review' }, companyId).catch(e => { lastErr = e; }); return m; }); }
    catch (e) { st.lastRemindAt = now - REMIND.everyMs + REMIND.retryMs; await save().catch(() => {}); throw e; }
    st.lastRemindAt = now; await save();
    out.reminded = made?.identifier ?? made?.id ?? true;
    const prev = cur; cur = made; needQ = true;
    if (prev) await close(prev).catch(e => { lastErr = e; });
  }
  if (cur && needQ) await deps.issues.createInteraction(cur.id, remindQuestion(cur, lang, owner), companyId);
  if (lastErr) throw lastErr;
}

export async function handleTick(deps, companyId, body) {
  // その会社の plugin の設定（ownerUserIds）。1 回の tick で 1 度だけ読む。試験の deps に無ければ {}（前の版と同じに全部の人のコメントを数える）
  let cfgP = null; const cfgOf = () => (cfgP ||= deps.cfgOf ? deps.cfgOf(companyId) : Promise.resolve({}));
  const r = await deps.flight.run(async () => {
    const budget = makeBudget(deps.now);
    const now = deps.now();
    const lang = LANGS.includes(body?.lang) ? body.lang : 'en';
    const tz = validTimeZone(body?.timeZone) || 'UTC';
    const day = dayOf(now, tz);
    const st = freshRounds(await deps.state.get(ROUNDS(companyId)));
    if (st.day !== day) Object.assign(st, { day, roundsToday: 0, deepUsed: 0 });
    const save = () => deps.state.set(ROUNDS(companyId), st);
    const out = { v: 1, created: null, imported: 0, stalled: 0, partial: false, secretary: false };
    // 前の回までに秘書の id が渡っていたか（secretaryOf が状態を書き直す前に読む）
    const hadSecretary = !!(await deps.state.get(SECRETARY(companyId)).catch(() => ({ id: 'unknown' })))?.id;
    const sec = await secretaryOf(deps, companyId, body);
    out.secretary = !!sec;
    const markImported = id => { st.imported = [...st.imported, id].slice(-500); };
    // 会社の担当の一覧（do・work の who から担当を選ぶ・指示の本文に名前を並べる）。1 回の tick で 1 度だけ読む。読めない時は []（who が決まらず、仕事は秘書に渡る）
    let agentsP = null;
    const agentsOf = () => (agentsP ||= Promise.resolve().then(() => (typeof deps.agents?.list === 'function' ? deps.agents.list({ companyId, limit: 500 }) : [])).then(l => (Array.isArray(l) ? l : []).filter(a => a && (!a.companyId || a.companyId === companyId)), () => []));
    // 前の版で取り下げた提案の見直しの覚え: done = 閉じた提案を全部見た・seen = 見た（載せ終えた）提案の id・queue = 見直しに載せる提案 { [id]: { puts, reason, originId, createdAt } }
    const rv = st.wdReview = { done: false, seen: [], queue: {}, ...(st.wdReview || {}) };
    const reviewed = id => { const { [id]: _, ...rest } = rv.queue; rv.queue = rest; if (!rv.seen.includes(id)) rv.seen = [...rv.seen, id].slice(-1000); };

    // 1. これまでの見回りを片付ける。1 つの回の失敗で見回り全体を止めない。印は副作用の前に付けて残す（二度数えない・独立レビュー P3-1）
    const cancelStalled = async round => {
      await deps.issues.createComment(round.id, lang === 'ja' ? 'この見回りは 2 時間たっても終わらなかったので、閉じて次の回に回します。' : 'This round did not finish in 2 hours, so it is closed and its events go to the next round.', companyId);
      await deps.issues.update(round.id, { status: 'cancelled' }, companyId);
    };
    const dropChildren = id => { const { [id]: _, ...rest } = st.toChildren; st.toChildren = rest; };
    const placeProposals = async (round, proposals, work = []) => {
      // 見回りの返事の work（聞かずに担当に回す仕事）を先に課題にする。作れなかった・時間切れの分は、提案の子と同じ覚え（toChildren）で次の見回りに続ける
      let workLeft = false;
      for (const w of work) {
        if (budget.over()) { workLeft = true; break; }
        try {
          const x = await routeWork(deps, companyId, { originId: `${round.id}:w${w.k + 1}`, work: w, lang, source: round, fallbackId: round.assigneeAgentId, agentsOf });
          if (x.made) { st.routed = (st.routed || 0) + 1; out.routed = (out.routed || 0) + 1; }
        } catch (e) { workLeft = true; st.errors++; st.lastError = errText(e); }
      }
      const r = await makeChildren(deps, companyId, round, proposals, lang, budget);
      if (workLeft) r.left = true;
      st.children += r.made; st.held += r.held;
      if (r.held) out.held = (out.held || 0) + r.held;
      if (r.error) { st.errors++; st.lastError = errText(r.error); }
      // その回で子が 1 つでもできた事は状態に残す（続きの見回りで検索が 1 回落ちただけで、前の形に戻して二重に見せない）
      const mark = { ...(st.toChildren[round.id] || {}), kids: !!st.toChildren[round.id]?.kids || r.made + r.found > 0 };
      if (r.error && !mark.kids) {
        // 子の課題を 1 つも作れない本体では、前の形（見回りの課題を確認待ちにして提案をまとめて見せる）に戻す
        dropChildren(round.id); st.toReview = [...st.toReview, round.id].slice(-100); await save();
        await deps.issues.update(round.id, { status: 'in_review' }, companyId);
        st.toReview = st.toReview.filter(x => x !== round.id); await save();
        return;
      }
      if (r.left) out.partial = true;
      if (!r.error && !r.left) dropChildren(round.id);
      else st.toChildren = { ...st.toChildren, [round.id]: mark };
      await save();
    };
    // 一覧が読めない時は理由を状態に残してから見回り全体を失敗にする（再レビュー 2 回目の観察）
    const rounds = await listRounds(deps, companyId).catch(async e => { st.errors++; st.lastError = errText(e); await save().catch(() => {}); throw e; });
    for (const round of rounds) {
      if (budget.over()) { out.partial = true; break; }
      const imported = st.imported.includes(round.id);
      try {
        if (isRewriteRound(round) && !imported && ANSWERED.has(round.status)) {
          // 書き直しの回の結果を取り込む。時間切れで途中になった回は、印を付けずに次の見回りで続ける
          const plan = Array.isArray(st.rewrites[round.id]) ? st.rewrites[round.id] : [];
          const all = await importRewrites(deps, companyId, round, plan, { st, lang, now, budget, agentsOf });
          // 見直しに載せた取り下げ済みの提案は、返事の有無・中身に関係なく、答えの返った回で印を付ける（二度載せない）
          if (all) { markImported(round.id); out.imported++; st.stallStreak = 0; const { [round.id]: _, ...rest } = st.rewrites; st.rewrites = rest; for (const it of plan) if (it?.review) reviewed(it.kidId); }
          else out.partial = true;
          await save();
          continue;
        }
        if (!imported && ANSWERED.has(round.status)) {
          // 結果を取り込む（1 つの見回りで 1 回だけ・作り方 8）
          const comments = await deps.issues.listComments(round.id, companyId);
          const res = proposalsFrom(comments, round.assigneeAgentId);
          const v = round.assigneeAgentId ? await countViolations(deps, companyId, round, round.assigneeAgentId, res?.at || new Date(now).toISOString()) : 0;
          const deep = res ? res.proposals.filter(p => p.deep).length : ROUND.deepPerDay; // json が取れない回は使い切りとして数える（P2-4）
          st.deepUsed = Math.min(ROUND.deepPerDay, st.deepUsed + deep);
          st.proposals += res ? res.proposals.length : 0;
          st.lastViolations = v; st.violations += v;
          markImported(round.id); out.imported++; st.stallStreak = 0;
          await save();
          await deps.store.finishRound(companyId, round.id);
          // 提案のある回は、提案 1 つずつを子の課題（確認待ち）にして持ち主に見せる。見回りの課題は done のまま
          if (res && (res.proposals.length || res.work.length) && round.status === 'done') {
            st.toChildren = Object.fromEntries([...Object.entries(st.toChildren), [round.id, { c: res.commentId || '', kids: false }]].slice(-50)); await save();
            await placeProposals(round, res.proposals, res.work);
          }
          continue;
        }
        if (imported && round.id in st.toChildren) {
          // 子の課題を作り切れなかった回の続き。元にしたコメントが無くなった・2 日たった回はあきらめる
          const want = st.toChildren[round.id]?.c || '';
          const src = round.status === 'done' && now - ms(round.createdAt) < ROUND.closeReviewMs ? proposalsFrom(await deps.issues.listComments(round.id, companyId), round.assigneeAgentId) : null;
          if (src && (src.proposals.length || src.work.length) && (!want || src.commentId === want)) await placeProposals(round, src.proposals, src.work);
          else { dropChildren(round.id); await save(); }
          continue;
        }
        // 出来事を先に戻す（failRound は sent の行だけに当たるので何度でも同じ）。戻せないまま印を付けて出来事を失わない（再レビュー P3-1）
        if (!imported && round.status === 'cancelled') { await deps.store.failRound(companyId, round.id); markImported(round.id); await save(); continue; }
        if (!imported && isStalled(round, now)) {
          // 2 時間たっても答えの無い回は失敗として閉じ、渡した出来事を戻す（B2・何回でも戻す）
          await deps.store.failRound(companyId, round.id);
          markImported(round.id); st.stalls++; st.stallStreak = (st.stallStreak || 0) + 1; out.stalled++;
          st.toCancel = [...st.toCancel, round.id].slice(-100);
          await save();
          await cancelStalled(round);
          st.toCancel = st.toCancel.filter(x => x !== round.id); await save();
          continue;
        }
        if (!imported && OPEN_ROUND.has(round.status) && now - ms(round.createdAt) >= ROUND.wakeAfterMs && !st.woke.includes(round.id)) {
          // 作ってから 2 分たっても run が無ければ 1 回だけ起こし直す（B2）
          st.woke = [...st.woke, round.id].slice(-100);
          await save();
          const runs = await deps.issues.summaries.getOrchestration({ issueId: round.id, companyId }).then(x => (Array.isArray(x?.runs) ? x.runs : []), () => null);
          if (runs && !runs.length) await deps.issues.requestWakeup(round.id, companyId, { idempotencyKey: `secretary-round:${round.id}`, reason: 'secretary round has no run' });
          continue;
        }
        if (imported && st.toReview.includes(round.id)) {
          // 提案のある回を in_review に動かす。失敗したら次の見回りでもう一度（再レビュー P3-3）
          if (round.status === 'done' && now - ms(round.createdAt) < ROUND.closeReviewMs) await deps.issues.update(round.id, { status: 'in_review' }, companyId);
          st.toReview = st.toReview.filter(x => x !== round.id); await save();
          continue;
        }
        if (imported && st.toCancel.includes(round.id)) {
          // 止まった回を閉じる。コメントか更新が失敗したら次の見回りでもう一度（再レビュー 2 回目 P3-3）
          if (OPEN_ROUND.has(round.status)) await cancelStalled(round);
          st.toCancel = st.toCancel.filter(x => x !== round.id); await save();
          continue;
        }
        if (round.status === 'in_review' && now - ms(round.createdAt) >= ROUND.closeReviewMs && !st.closedReview.includes(round.id)) {
          // in_review の回は 2 日で done（受信箱にたまらないように・N-B1）
          // 何度でも同じ更新なので、うまくいってから印を付ける（失敗したら次の見回りでもう一度・再レビュー P3-3）
          // 3 回失敗したらあきらめて印を付ける（毎回失敗する更新を見回りごとに繰り返さない・再レビュー 2 回目 P3-2）
          const tries = (st.closeTries[round.id] || 0) + 1;
          st.closeTries = { ...st.closeTries, [round.id]: tries };
          await save();
          if (tries <= 3) await deps.issues.update(round.id, { status: 'done' }, companyId);
          st.closedReview = [...st.closedReview, round.id].slice(-500);
          const { [round.id]: _, ...rest } = st.closeTries; st.closeTries = rest;
          await save();
        }
      } catch (e) { st.errors++; st.lastError = errText(e); await save().catch(() => {}); }
    }
    // 答えの返った回の声かけを、今日の秘書の課題に 1 回だけ載せる（daily.mjs）。失敗しても見回りは続け、次の見回りで同じ所からやり直す
    if (st.daily) {
      st.dailyError = await Promise.resolve().then(async () => deliverTalks(deps, companyId, { st, cfg: await cfgOf(), sec, rounds, now, tz, lang, answered: ANSWERED, open: OPEN_ROUND, save, over: budget.over })).then(() => null, errText);
      if (st.dailyError) { st.errors++; st.lastError = st.dailyError; out.partial = true; }
      await save();
    }

    // 提案の課題は自動では閉じない。持ち主が決める（進める・取り下げる）まで確認待ちに残す
    // （前は 2 日で done にしていたが、知らせも無く「いま決めてほしい件」から消えて取りこぼしになる）

    // 確認待ちの提案に、答えられる問いを付ける（仕様 2026-12-03-secretary-reach-user 作るもの 1）。前からある提案にも付ける。
    // 毎回、本体の問いの様子を読んで決める: 答えを待つ・答えた問いがあれば付けない。答えなしで終わった（コメント・skip・期限切れ）なら新しい key で付け直す。
    // 届け先は会社の持ち主。設定の askUserId（ownerUserIds の中の人だけ）があればその人、無ければ ownerUserIds の先頭（持ち主が 1 人の office）。
    // 持ち主が 2 人以上いる会社では先頭が持ち主とは限らない（持ち主の一覧は文字の順に並ぶことがあり、別の持ち主宛てになった 12-03）ので askUserId を置く。
    // 持ち主が決まっていない会社では作らない（宛先の無い問いで持ち主以外に出さない）
    let rewriteStarted = false; const cands = new Map();
    if (typeof deps.issues.createInteraction === 'function' && typeof deps.issues.listInteractions === 'function') {
      try {
        const cfg = (await cfgOf()) || {}; const owners = Array.isArray(cfg.ownerUserIds) ? cfg.ownerUserIds : [];
        const askOk = typeof cfg.askUserId === 'string' && owners.includes(cfg.askUserId);
        // 宛先の設定が持ち主の一覧に無い時は、黙って先頭に倒さず記録に残す（宛先の取り違えが見えなくなる・独立レビュー P3）
        if (typeof cfg.askUserId === 'string' && !askOk) { st.errors++; st.lastError = 'proposal question: askUserId not in ownerUserIds'; }
        const owner = askOk ? cfg.askUserId : owners[0] || null;
        // 書き直しに載せる提案（鍵は最初の提案の originId・同じ提案は 1 回だけ）。載せられるのは、秘書が動いていて、書き直しの回数（REWRITE.max）が残っている間だけ
        const secOk = !!sec && sec.status !== 'paused';
        const triesOf = kid => { const root = rootOriginOf(kid.originId) || String(kid.id); return { root, tries: Math.max(rewriteCountOf(kid.originId), Number(st.rwSent?.[root]) || 0) }; };
        const canRewrite = kid => secOk && triesOf(kid).tries < REWRITE.max;
        // 結果をまだ取り込んでいない書き直しの回に載っている提案（答えを待っている間は、載せ直さず・出さずに待つ）。取り込んだ・閉じた回の覚えは捨てる
        st.rewrites = Object.fromEntries(Object.entries(st.rewrites || {}).filter(([id]) => !st.imported.includes(id)));
        const inFlight = new Set(Object.values(st.rewrites).flat().map(x => x?.root).filter(Boolean));
        // 前の書き直しの回で受けなかった返事（形の揃わない取り下げ・do）の理由。次の回の「戻った理由」の先頭に書く
        const backOf = kid => { const b = st.rwBack?.[triesOf(kid).root]; return b?.code ? [{ code: b.code, missing: [] }] : []; };
        const addCand = (kid, problems, first = false) => { const t = triesOf(kid); if (!cands.has(t.root) && !inFlight.has(t.root)) cands.set(t.root, { kid, problems: [...backOf(kid), ...problems], first, ...t }); };
        // 出さずに置いてある提案（backlog）: 書き直しを待つ間だけ置く。出せる形になった・書き直しが尽きた・秘書が動いていない・24 時間たった物は、確認待ちに動かす（誰にも出ないままにしない）
        const held = (await listAll(deps, { companyId, originKind: PROPOSAL_ORIGIN, status: 'backlog' })).filter(i => i && i.originKind === PROPOSAL_ORIGIN && i.companyId === companyId);
        for (const kid of held) {
          if (budget.over()) { out.partial = true; break; }
          try {
            const full = (await deps.issues.get(kid.id, companyId).catch(() => null)) || kid;
            const problems = bodyProblems(full.description, lang);
            if ((problems.length || backOf(kid).length) && secOk && (inFlight.has(triesOf(kid).root) || canRewrite(kid)) && now - ms(kid.createdAt) < REWRITE.holdMs) { addCand(kid, problems, true); continue; }
            await deps.issues.update(kid.id, { status: 'in_review' }, companyId);
          } catch (e) { st.errors++; st.lastError = errText(e); }
        }
        const openAll = await listAll(deps, { companyId, originKind: PROPOSAL_ORIGIN, status: 'in_review' });
        const open = openAll.filter(i => i && i.originKind === PROPOSAL_ORIGIN && i.companyId === companyId).sort((a, b) => ms(b.createdAt) - ms(a.createdAt));
        // 上限（2000 件）で読み切れない回は、催促の「全部読めた」にしない（数が足りないまま 0 件で閉じない）
        if (openAll.capped) { st.errors++; st.lastError = 'proposal list: not all read'; }
        // 全部（一覧の全部）を新しい順に見る。上限 20 は問いを新しく作る数にだけ掛ける（答え待ちの古い提案がたまっても新しい提案が飢えない・独立レビュー r2 P2）
        let made = 0;
        // 催促のために、答えを待つ問いの付いた提案を集める。途中で抜けた回・読めなかった提案のある回は「全部読めた」にしない
        let complete = !openAll.capped; const waits = [];
        if (!owner) { if (open.length) { st.errors++; st.lastError = 'proposal question: no ownerUserIds'; } }
        else for (const kid of open) {
          if (budget.over() || made >= 20) { out.partial = true; complete = false; break; }
          try {
            const list = await deps.issues.listInteractions(kid.id, companyId);
            const q = proposalQuestionState(list, kid);
            // 前の版の進め方の文は、問いの有無に関係なく新しい文に書き換える（答えなしで終わった問いで閉じない、を担当に届ける・12-03 に CMP-2078〜2080 を閉じた）
            const desc = refreshHow(kid.description);
            if (desc !== String(kid.description || '')) await deps.issues.update(kid.id, { description: desc }, companyId);
            if (q.live) {
              const at = askedAtOf(list, kid); if (at) waits.push({ issue: kid, askedAt: at });
              // 書いた選択肢の無い問い（前の版の決め打ちの 2 択・自由に書く欄だけ）が答えを待っている提案は、問いを出したまま書き直しに載せる
              const why = unauthoredQuestion(list);
              if (why && canRewrite(kid)) addCand(kid, [{ code: why, missing: [] }]);
              // 前の回の返事を受けなかった提案（取り下げ・do の形が揃わない）は、理由つきでもう一度載せる
              else if (backOf(kid).length && canRewrite(kid)) addCand(kid, []);
              // 受信箱の判定の段が差し戻した提案（今の問いより新しい「## カードの差し戻し」のコメント）も、同じ書き直しの回に載せる（同じ提案は 1 回だけ・addCand の鍵）
              else if (canRewrite(kid)) { const ret = returnedReason(await deps.issues.listComments(kid.id, companyId).catch(() => []), list); if (ret) addCand(kid, [{ code: 'returned', missing: [], reason: ret }]); }
              continue;
            }
            // 選択肢は本文の節から作るので、課題を 1 件で読んだ全文を使う（一覧は本文を途中で切って返す事がある）
            const full = (await deps.issues.get(kid.id, companyId).catch(() => null)) || kid;
            // 出せる形でない提案も、問いは付ける（選択肢が無ければ自由に書ける問い）。書き直しの回数が残っていれば、書き直しにも載せる
            const problems = bodyProblems(full.description, lang);
            await deps.issues.createInteraction(kid.id, proposalQuestion(full, lang, owner, q.ended), companyId);
            made++; out.asked = (out.asked || 0) + 1; waits.push({ issue: kid, askedAt: now });
            if ((problems.length || backOf(kid).length) && canRewrite(kid)) addCand(kid, problems);
          } catch (e) { complete = false; st.errors++; st.lastError = errText(e); }
        }
        // 前の版で取り下げて閉じた提案を探す（1 回だけの見直しのため）。閉じた提案（1 回の一覧で 300 件まで・offset の頁は本体の口で空になるので使わない・0.2.5）のコメントを 1 回の見回りで 20 件ずつ読み、
        // 前の版の取り下げの一言（「残る仕事: なし」の印が無い物）が付いた提案を覚える。全部見たら、二度と探さない（この版からの取り下げには印が付く）
        if (secOk && !rv.done && !budget.over()) {
          try {
            const closed = (await listAll(deps, { companyId, originKind: PROPOSAL_ORIGIN, status: 'done' }, { limit: 300 }))
              .filter(i => i && i.originKind === PROPOSAL_ORIGIN && i.companyId === companyId && ID.test(String(i.id)));
            const fresh = closed.filter(i => !rv.seen.includes(i.id) && !(i.id in rv.queue));
            let left = fresh.length;
            for (const kid of fresh.slice(0, 20)) {
              if (budget.over()) break;
              const reason = oldWithdrawReason(await deps.issues.listComments(kid.id, companyId));
              if (reason === null) reviewed(kid.id);
              else rv.queue = { ...rv.queue, [kid.id]: { puts: 0, reason, originId: String(kid.originId || ''), createdAt: kid.createdAt || null } };
              left--;
            }
            if (left === 0) rv.done = true;
          } catch (e) { st.errors++; st.lastError = errText(e); }
        }
        // 見直しに載せる取り下げ済みの提案。載せるのは 1 回（答えの返った回で印）。回が答え無しで閉じた時だけ、もう 1 回載せる（2 回まで）
        for (const [id, q] of Object.entries(rv.queue)) {
          const root = rootOriginOf(q.originId) || id;
          if (inFlight.has(root)) continue;
          if ((Number(q.puts) || 0) >= 2) { reviewed(id); continue; }
          if (!cands.has(root)) cands.set(root, { kid: { id, originId: q.originId, createdAt: q.createdAt }, problems: [{ code: 'withdrawn-review', missing: [], reason: q.reason }], first: false, review: true, root, tries: Math.max(rewriteCountOf(q.originId), Number(st.rwSent?.[root]) || 0) });
        }
        await save();
        // 書き直しの回を作る: 1 社 1 時間に 1 回・開いた回（見回り・書き直し）が無い時だけ・20 件まで（出さずに置いてある提案を先に）
        const anyOpen = rounds.some(i => !st.imported.includes(i.id) && OPEN_ROUND.has(i.status));
        if (cands.size && secOk && !anyOpen && !budget.over() && (!st.lastRewriteAt || now - st.lastRewriteAt >= REWRITE.everyMs)) {
          const sorted = [...cands.values()].sort((a, b) => Number(b.first) - Number(a.first) || ms(a.kid.createdAt) - ms(b.kid.createdAt)).slice(0, REWRITE.perRound);
          const items = [], picked = [];
          for (const c of sorted) {
            const got = await deps.issues.get(c.kid.id, companyId).then(i => i || null, () => null);
            // 見直しの提案が読めなかった時（一時の失敗）は、印を付けずに残して次の回に読み直す。5 回つづけて読めない物（消えた提案）だけ打ち切る（codex P2）
            if (c.review && !got) {
              const q = rv.queue[c.kid.id], miss = (Number(q?.miss) || 0) + 1;
              if (!q || miss >= 5) reviewed(c.kid.id); else rv.queue = { ...rv.queue, [c.kid.id]: { ...q, miss } };
              continue;
            }
            // 読めた回で、読めなかった回数を 0 に戻す（数えるのは つづけて読めなかった回だけ）
            if (c.review && rv.queue[c.kid.id]?.miss) { const { miss: _m, ...q } = rv.queue[c.kid.id]; rv.queue = { ...rv.queue, [c.kid.id]: q }; }
            const full = got || c.kid;
            // 見直しの提案が、もう閉じた提案でない（誰かが開き直した）時は、載せずに印を付ける
            if (c.review && full.status !== 'done') { reviewed(c.kid.id); continue; }
            picked.push(c);
            items.push({ n: picked.length, identifier: full.identifier || '', title: full.title, reason: problemText(c.problems, lang), body: full.description });
          }
          if (items.length) {
            const issue = await deps.issues.create({ companyId, title: `${rewriteTitle(lang)} (${items.length})`, description: rewriteBody({ items, lang, agents: await agentsOf() }), status: 'todo', priority: 'medium', assigneeAgentId: sec.id, originKind: ROUND_ORIGIN, originId: `rewrite:${now}` });
            st.lastRewriteAt = now;
            st.rewrites = Object.fromEntries([...Object.entries(st.rewrites || {}), [issue.id, picked.map((c, k) => ({ n: k + 1, kidId: c.kid.id, root: c.root, tries: c.tries, ...(c.review ? { review: true } : {}) }))]].slice(-5));
            // 書き直しの回数（3 回まで）は、開いた提案の分だけ数える（見直しは 1 回だけの別の道）。受けなかった返事の理由は、載せた所で捨てる
            const counted = picked.filter(c => !c.review);
            st.rwSent = Object.fromEntries([...Object.entries(st.rwSent || {}).filter(([root]) => !counted.some(c => c.root === root)), ...counted.map(c => [c.root, c.tries + 1])].slice(-500));
            st.rwBack = Object.fromEntries(Object.entries(st.rwBack || {}).filter(([root]) => !picked.some(c => c.root === root)));
            for (const c of picked) if (c.review && rv.queue[c.kid.id]) rv.queue = { ...rv.queue, [c.kid.id]: { ...rv.queue[c.kid.id], puts: (Number(rv.queue[c.kid.id].puts) || 0) + 1 } };
            rewriteStarted = true;
            const reviews = picked.filter(c => c.review).length;
            out.rewrite = { id: issue.id, identifier: issue.identifier ?? null, proposals: items.length, ...(reviews ? { review: reviews } : {}) };
          }
          await save();
        }
        // 答えの無い提案を 24 時間ごとに催促する（宛先は提案の問いと同じ持ち主）。失敗しても見回りは続ける。理由は状態（remindError）に残す
        if (owner) {
          const err = await remindProposals(deps, companyId, { st, out, owner, lang, now, rows: waits, complete, save }).then(() => null, e => errText(e));
          if (err) { st.errors++; st.lastError = err; }
          st.remindError = err;
          await save();
        }
      } catch (e) { st.errors++; st.lastError = errText(e); await save().catch(() => {}); }
    }

    // 落ちた出来事を戻す（呼び出しの body に requeueDropped: true がある回だけ。手で 1 回呼ぶ用で、起動係は送らない）
    if (body?.requeueDropped === true) {
      const n = (await deps.store.counts(companyId)).dropped || 0;
      if (n) await deps.store.requeue(companyId);
      out.requeued = n;
    }
    // 2. たまった出来事を読み直し、こだま・持ち主の返事を分ける
    const openRound = rounds.find(i => !st.imported.includes(i.id) && OPEN_ROUND.has(i.status)) || null;
    const pend = await deps.store.pending(companyId);
    // 秘書を置いていない会社（id が渡らない）は、渡す相手が居ないので、24 時間より古い出来事を落とす（表を増やし続けない）。
    // 秘書が居る会社（止めてある・確かめられない時も）は落とさない
    // 1 回だけ id が渡らなかった回（設定の一時の誤り・手での呼び出し）では落とさない: 前の回にも id が無かった時だけ
    const configured = hadSecretary || (typeof body?.secretaryAgentId === 'string' && ID.test(body.secretaryAgentId));
    let rest = pend;
    if (!configured) {
      const old = pend.filter(r => r.occurredAt && now - ms(r.occurredAt) > ROUND.unassignedMaxAgeMs);
      if (old.length) { await deps.store.setState(companyId, old.map(x => x.id), 'dropped'); st.dropped += old.length; rest = pend.filter(r => !old.includes(r)); }
    }
    const { take, more, oldestAt } = pickRound(rest);
    // 追いついていない時は、持ち主に知らせる課題を 1 つ作る（開いた知らせがある間・間隔の内は作らない）。失敗しても見回りは続ける
    // 落ちを戻した回は、古い出来事が戻っただけなので知らせない
    if (!out.requeued && shouldNotice({ now, pending: rest.length, stallStreak: st.stallStreak || 0, oldestAt, lastNoticeAt: st.lastNoticeAt || null })) {
      let moveErr = null; // backlog で作れたが確認待ちへ動かせなかった時（作れた物として扱うが、状態に出す）
      try {
        // 開いた知らせ（確認待ち。動かせずに backlog に残った物も）がある間は作らない
        const open = [...((await deps.issues.list({ companyId, originKind: NOTICE_ORIGIN, status: 'in_review', limit: 1 })) || []), ...((await deps.issues.list({ companyId, originKind: NOTICE_ORIGIN, status: 'backlog', limit: 1 })) || [])];
        if (!open.some(i => i && i.originKind === NOTICE_ORIGIN && i.companyId === companyId)) {
          moveErr = null;
          const why = !sec ? 'missing' : sec.status === 'paused' ? 'paused' : 'stalled';
          const base = { companyId, ...noticeText({ lang, why, pending: rest.length, stallStreak: st.stallStreak || 0, oldestAt, now }), priority: 'high', originKind: NOTICE_ORIGIN, originId: `notice:${now}` };
          // 確認待ちで作れない本体では、backlog で作ってから動かす（提案の課題と同じ逃げ道）
          const n = await deps.issues.create({ ...base, status: 'in_review' }).catch(async () => { const m = await deps.issues.create({ ...base, status: 'backlog' }); await deps.issues.update(m.id, { status: 'in_review' }, companyId).catch(e => { moveErr = `not moved to in_review: ${errText(e)}`; }); return m; });
          out.notice = n?.identifier ?? n?.id ?? true;
          st.noticeError = moveErr; // 作れた回にだけ書き直す（開いた知らせがある回で消さない）
        }
        st.lastNoticeAt = now; await save();
      } catch (e) {
        // 作れなかった時は 1 時間あけてもう一度（毎回の見回りで試し続けない）
        st.errors++; st.lastError = errText(e); st.noticeError = errText(e); st.lastNoticeAt = now - ROUND.noticeEveryMs + ROUND.noticeRetryMs; await save().catch(() => {});
      }
    }
    let lines = [];
    // skipWait: 持ち主の権限（board）の呼び出しで間隔の待ちを飛ばす（e2e と手での見回し用・起動係は送らない）。1 日の上限（設定の間隔から決まる・既定 48 回）・出来事がある時だけ・開いた回が無い時だけ、は残る
    // （本体は plugin の worker に env を渡さないので、env の試験の口は使えない）
    const skipWait = body?.skipWait === true;
    // この回に書き直しの回を作った時は、見回りを作らない（開いた回は 1 つ）
    // カードの確かめの束（mobile の plugin が判定の担当に渡した課題）が、作って 30 分以内で開いている間は、新しい見回りを始めない（確かめを先に通す）。
    // 一覧を読めない回は「開いていない」に倒す（読めないだけで見回りを止めない）
    const openJudge = !rewriteStarted && take.length > 0 && !!sec && await openJudgeOf(deps, companyId, now);
    const startable = !rewriteStarted && shouldStartRound({ now, lastRoundAt: skipWait ? null : st.lastRoundAt, openRound, pending: take.length, secretaryOk: !!sec && sec.status !== 'paused', roundsToday: st.roundsToday, more, openJudge, everyMs: roundEveryOf(await cfgOf()) });
    if (startable) {
      const echo = [], failed = [];
      const issueCache = new Map(), commentCache = new Map();
      // 読めなかった時は undefined（一時の失敗）・無い/別の会社の時は null
      const getIssue = async id => {
        if (!id || !ID.test(id)) return null;
        if (!issueCache.has(id)) issueCache.set(id, await deps.issues.get(id, companyId).then(x => x ?? null, () => undefined));
        const i = issueCache.get(id);
        return i === undefined ? undefined : i && i.companyId === companyId ? i : null;
      };
      const getComments = async id => { if (!commentCache.has(id)) commentCache.set(id, await deps.issues.listComments(id, companyId).catch(() => undefined)); return commentCache.get(id); };
      for (const row of take) {
        if (budget.left() < 5000) { out.partial = true; break; }
        if (row.kind === 'approval') {
          const approval = await deps.approvals.get(row.entityId, companyId).then(x => x ?? null, () => undefined);
          if (approval === undefined) { failed.push(row.id); continue; }
          const line = approval && approval.companyId === companyId ? eventLine(row, { approval }) : null;
          if (line) lines.push({ id: row.id, line }); else echo.push(row.id);
          continue;
        }
        const issue = await getIssue(row.kind === 'issue' ? row.entityId : row.issueId);
        if (issue === undefined) { failed.push(row.id); continue; }
        if (!issue) { echo.push(row.id); continue; }
        const ancestors = [];
        let broken = false;
        for (let p = issue.parentId, d = 0; p && d < ROUND.parentDepth; d++) { const a = await getIssue(p); if (a === undefined) { broken = true; break; } ancestors.push(a); p = a?.parentId; }
        if (broken) { failed.push(row.id); continue; }
        let comment = null;
        if (row.kind === 'comment') {
          const list = await getComments(issue.id);
          if (list === undefined) { failed.push(row.id); continue; }
          comment = list.find(c => c.id === row.entityId) || null;
          // 見回りの課題（とその子孫）への人のコメントは、持ち主の返事として表に残す（保証 5・独立レビュー P2-2・P3-4）
          // 持ち主（ownerUserIds）か課題の宛先の人のコメントだけ（招いた人のコメントは持ち主の返事にしない・設計 2.7）
          if (isReaction(issue, ancestors)) { if (isHumanComment(comment) && fromOwnerOrAssignee(await cfgOf(), issue, comment)) await deps.store.setPref(companyId, row.id, String(comment.body).replace(/\s+/g, ' ').trim()); else echo.push(row.id); continue; }
        }
        const line = eventLine(row, { issue, comment, ancestors, secretaryId: sec?.id || null });
        if (line) lines.push({ id: row.id, line }); else echo.push(row.id);
      }
      if (echo.length) await deps.store.setState(companyId, echo, 'echo');
      if (failed.length) await deps.store.retry(companyId, failed);
      lines = fitLines(lines);
    }

    // 3. 見回りを作る（読んだ結果、渡す物が残っている時だけ）
    if (startable && lines.length) {
      const prefs = await deps.store.prefs(companyId);
      const deepLeft = Math.max(0, ROUND.deepPerDay - st.deepUsed);
      // 声かけを頼む回か（朝の最初の声かけには、前日の話の案内も渡す）。見回りの回そのものは増やさない
      const plan = await talkPlan(deps, companyId, { st, cfg: await cfgOf(), sec, now, tz, day, lang, over: () => budget.left() < 6000 });
      const talk = plan && { how: plan.handoff?.how || '', list: plan.handoff?.list || '' };
      const description = roundBody({ lines: lines.map(x => x.line), prefs, deepLeft, violations: st.lastViolations, lang, agents: await agentsOf(), talk });
      const issue = await deps.issues.create({ companyId, title: `${roundTitle(lang)} (${lines.length})`, description, status: 'todo', priority: 'medium', assigneeAgentId: sec.id, originKind: ROUND_ORIGIN, originId: `round:${day}:${st.roundsToday + 1}` });
      Object.assign(st, { lastRoundAt: now, roundsToday: st.roundsToday + 1, lastViolations: 0 });
      rememberTalk(st, issue.id, plan, now);
      await save();
      await deps.store.send(companyId, lines.map(x => x.id), issue.id);
      out.created = { id: issue.id, identifier: issue.identifier ?? null, events: lines.length };
    }
    await deps.store.prune(companyId, now).catch(e => { st.lastError = errText(e); });
    await save();
    return out;
  });
  if (r.busy) return { status: 409, body: { error: 'secretary_busy' } };
  return { status: 200, body: r.value };
}

export async function handleStatus(deps, companyId) {
  const [st, counts, sec, last] = await Promise.all([deps.state.get(ROUNDS(companyId)), deps.store.counts(companyId), deps.state.get(SECRETARY(companyId)), deps.store.lastEvent ? deps.store.lastEvent(companyId) : null]);
  const s = freshRounds(st);
  return { status: 200, body: { v: 1, secretary: !!sec?.id, pending: counts.pending || 0, sent: counts.sent || 0, done: counts.done || 0, echo: counts.echo || 0, dropped: counts.dropped || 0, prefs: counts.pref || 0, lastEventId: last ? last.id : null, lastEventAt: last ? last.at : null, day: s.day, roundsToday: s.roundsToday, deepUsed: s.deepUsed, deepPerDay: ROUND.deepPerDay, lastRoundAt: s.lastRoundAt ? new Date(s.lastRoundAt).toISOString() : null, stalls: s.stalls, stallStreak: s.stallStreak || 0, lastNoticeAt: s.lastNoticeAt ? new Date(s.lastNoticeAt).toISOString() : null, noticeError: s.noticeError || null, lastRemindAt: s.lastRemindAt ? new Date(s.lastRemindAt).toISOString() : null, remindError: s.remindError || null, lastRewriteAt: s.lastRewriteAt ? new Date(s.lastRewriteAt).toISOString() : null, rewritten: s.rewritten || 0, withdrawn: s.withdrawn || 0, routed: s.routed || 0, refused: s.refused || 0, review: { done: !!s.wdReview?.done, queued: Object.keys(s.wdReview?.queue || {}).length, seen: (s.wdReview?.seen || []).length }, held: s.held || 0, violations: s.violations, proposals: s.proposals, errors: s.errors, lastError: s.lastError,
    // 今日の秘書: 朝の声かけを載せた日とその時の前日の読み（ok・empty・partial・failed）・外の仕組みが声をかけていたので休んだ日・載せ終えていない回の数
    daily: s.daily ? { morning: s.daily.morning ? { day: s.daily.morning.day, handoff: s.daily.morning.handoff } : null, outside: s.daily.outside || null, waiting: Object.keys(s.daily.rounds || {}).length, error: s.dailyError || null } : null } };
}

export async function handleRoute(deps, input) {
  if (input.routeKey === 'mail-parent') return mailParent(deps,input,LIST_ALL_LIMIT);
  const companyId = input.companyId;
  if (input.routeKey === 'tick') return handleTick(deps, companyId, input.body);
  if (input.routeKey === 'handoff') {
    const b = input.body, budget = makeBudget(deps.now);
    const a = typeof b?.secretaryAgentId === 'string' && ID.test(b.secretaryAgentId) ? await deps.agents.get(b.secretaryAgentId, companyId).catch(() => null) : null;
    return handleHandoff(deps, companyId, { cfg: await deps.cfgOf(companyId), actorUserId: input.actor?.userId ?? null, sec: a && a.companyId === companyId && a.status !== 'terminated' ? a : null, now: deps.now(), tz: validTimeZone(b?.timeZone) || 'UTC', lang: LANGS.includes(b?.lang) ? b.lang : 'en', over: budget.over });
  }
  if (input.routeKey === 'status') return handleStatus(deps, companyId);
  return { status: 404, body: { error: 'unknown route' } };
}

let D = null, C = null;
const plugin = definePlugin({
  async setup(ctx) {
    C = ctx;
    const queue = serialQueue(e => ctx.logger.warn('secretary: event append failed', { error: errText(e) }));
    D = { store: dbStore(ctx.db), state: ctx.state, issues: ctx.issues, approvals: ctx.approvals, agents: ctx.agents, cfgOf: async c => (await ctx.config.get(c).catch(() => ({}))) || {}, now: () => Date.now(), flight: singleFlight(), queue, dropped: 0 };
    for (const name of EVENT_TYPES) {
      ctx.events.on(name, async ev => {
        const row = eventRow(ev);
        if (!row) { D.dropped++; return; }
        queue.push(() => D.store.addEvent(row));
      });
    }
  },
  async onApiRequest(input) {
    if (!C) return { status: 503, body: { error: 'not ready' } };
    const g = await gateRoute('aioffice.secretary', input, c => C.config.get(c)); if (g.deny) return g.deny;
    try { return await handleRoute(D, input); }
    catch (e) { return { status: 502, body: { error: 'secretary_failed', detail: errText(e) } }; }
  },
  async onHealth() { return { status: 'ok' }; },
});
export default plugin;
runWorker(plugin, import.meta.url);
