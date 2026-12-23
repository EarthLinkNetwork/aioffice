// 判定の段: 送る直前に、全部のカードを機械の判定（../../card-judge.mjs）に通し、当たった物を「直させる間だけ」止める。
// 仕様: docs/design/2026-12-04-question-judge-gate.md の 0〜2。試験: test/mobile-judge.test.mjs
// - 毎回当て直す（判定の結果は持ち越さない）。持ち越すのは「差し戻しを送ったか」と回数だけ
// - 差し戻しは 1 つの元（root）に 1 つずつ・同じ中身（sig）に 1 回・次は RETURN_GAP_MS あける
// - 期限が近い時は、足りない所の印つきで出す（期限切れを防ぐ）
// - 回数・時間の上限後は不合格の問いを内部に保持し、期限が近づいても本人に出さない
// - 操作する相手が済んだと状態で読めた物（target-closed）と、出し直した後の古い問い（superseded）は、上限を越えても出さない
// - 承認は、結び付く課題が閉じた物・同じ担当が出した新しい版が承認済みの物（io.approvalGone）を、一覧に回さず置き換え済み（superseded）にする（0.16.0）。
//   Paperclip の承認は reject しない（reject は結び付く課題の担当を起こすため）
// - 差し戻しで担当を起こせなかった元（課題に担当の AI が居ない・付け直せない・起こしが断られた）は「送った」に数えず、
//   1 日 1 回の一覧にも回さず、持ち主の受信箱に「直してほしい」カード（unreachable）で出す（0.16.0・範囲 docs/review/2026-12-07-stuck-not-pile-scope.md）
// AI の判定（ai-judge.mjs・仕様の 3）は、この段に ai の口でつなぐ: return の判定は機械の当たりと同じ道（同じ見出し・同じ元の表）で戻す
// 通信は io（呼び手の relay.mjs が渡す）だけ。状態（judge）は呼び手が読み書きする:
//   judge.cards: カードの key → { stage, fails, root, since, miss }（止めている・直らないで止めている（stuck）・印つきで出している・置き換え済みの物）
//   judge.roots: 元 → { returns, firstAt, lastSig, lastAt, issueId, moved, restoredAt, restoreTryAt }
//     行は、その元を指して当たっているカードの覚え（judge.cards）が残っている間は消さない（消すと次の回に 1 回目から送り直す輪になる）。
//     当たるカードが無くなり通るカードだけになった時は、行を消さずに数え直す（returns 0・firstAt null）。lastSig・lastAt は残すので、
//     読めない回に一時的に通ったカードが同じ中身で当たり直しても、差し戻しは送り直さない
//     moved: 件を未着手に戻した（カードが消える差し戻し）。そのまま HOLD_MAX_MS たってもカードが戻らない元は away に数え、まだ未着手なら確認待ちに戻す（次の回から直らない物として一覧に載る・0.14.0）
//   judge.waiting: 前提を読めるのを待っているカードの key → 最初に見た時刻
import { createHash } from 'node:crypto';
import { judgeCard, FAIL_NAME, FAIL_FIX, CODES, KIND_OF, KIND_NAME } from '../../card-judge.mjs';
import { viewOf } from './judge-view.mjs';

export const RETURN_HEAD = '## カードの差し戻し';
export const RETURNS_MAX = 3;
export const RETURN_GAP_MS = 30 * 60 * 1000;
export const HOLD_MAX_MS = 24 * 60 * 60 * 1000;
export const DEADLINE_NEAR_MS = 24 * 60 * 60 * 1000;
export const PREMISE_WAIT_MS = 10 * 60 * 1000;
export const ROOT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const CARD_MISSES = 2; // 続けて見えなかった回数（読めた種類で）がこれになったら、カードの覚えを消す
export const MARK_LABEL = '確かめで足りなかった所';
const PROPOSAL_ORIGIN = 'plugin:aioffice.secretary:proposal';
export const JUDGE_EVENTS = { withheld: 'question-withheld', cards: 'cards-withheld' };

const str = v => (typeof v === 'string' ? v : v == null ? '' : String(v));
const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24);
const ms = v => { const t = Date.parse(v); return Number.isFinite(t) ? t : 0; };
// 出どころの画面で片付ける外の問い（項目が answerable: false と atSource: true を名乗った物・承認待ちなど）: 確かめ（機械・AI）にも受信箱にも一覧にも入れない（0.16.0）。
// answerable: false だけの物（止まりの知らせなど）は今までどおり（受信箱に知らせる道を消さない）
export const answeredElsewhere = it => it?.kind === 'oq' && it.oqItem?.answerable === false && it.oqItem?.atSource === true;
// 起こせなかった元のやり直しの印: 課題の担当の AI・担当の人・状態（どれかが変われば、持ち主か担当が直したとみなす）
const issueStateOf = is => `${str(is?.assigneeAgentId)}|${str(is?.assigneeUserId)}|${str(is?.status)}`;
const clip = (t, n) => { const s = str(t).replace(/\s+/g, ' ').trim(); return [...s].length <= n ? s : `${[...s].slice(0, n - 1).join('')}…`; };
// 出来事 question-withheld の fails: 出どころの plugin（外の問いを渡した側）が読む { code, detail } に、3 種類の kind を足す。
// AI の return は code が ai-return だけなので、どの種類を直すかは kind と detail の［種類］で分かる
export const withheldFails = fails => (Array.isArray(fails) ? fails : []).map(f => {
  const kind = f.kind || KIND_OF[f.code] || 'missing';
  const detail = str(f.detail);
  return { code: f.code, kind, detail: clip(detail.startsWith('［') ? detail : `［${KIND_NAME[kind] || kind}］${detail}`, 200) };
});

// 元（root）: 数える単位。作り直すと key（問いの id）が変わるので、key では数えない
// mode: case（件: コメント・未着手に戻す・起こす）| issue（問い・判断・承認: コメント・起こす）| proposal（秘書の提案: コメントだけ）| oq（外の問い: 出来事）| none（戻す先が無い）
export function rootOf(it, { index, approvalIssueOf = () => null } = {}) {
  if (it.kind === 'oq') {
    const source = str(it.oq?.source), itemId = str(it.oq?.itemId);
    const rootId = typeof it.oqItem?.rootId === 'string' && it.oqItem.rootId ? it.oqItem.rootId : itemId;
    return { id: `oq:${source}:${rootId}`, mode: it.oqReturns ? 'oq' : 'none', source, itemId };
  }
  const issueId = it.kind === 'approval' ? approvalIssueOf(it) : it.issueId;
  if (!issueId) return { id: null, mode: 'none' };
  const is = index?.byId?.get(issueId) || null;
  if (is?.originKind === PROPOSAL_ORIGIN) return { id: `proposal:${str(is.originId).replace(/(?::r\d+)+$/, '') || issueId}`, issueId, mode: 'proposal' };
  return { id: `issue:${issueId}`, issueId, mode: it.kind === 'case' ? 'case' : 'issue' };
}

// 差し戻しの鍵に入れる、カードに出る中身（課題の更新時刻・前提の文は入れない: 起こした担当の run が課題を触るだけで変わるため）
const sigPart = (it, view, fails, base) => ({
  base, ask: view.ask,
  options: (view.options || []).map(o => o.label), questions: (view.questions || []).map(q => [q.ask, (q.options || []).map(o => o.label)]),
  codes: fails.map(f => f.code).sort(), refs: (view.refs || []).map(r => `${r.type}:${r.id}:${r.state}`).sort(),
});

const WATCH_ASK = 'これは、期限の見張りがこの課題について持ち主に出そうとした問いです。見張りの問いは書き直せないので、出していません。この課題の担当として、持ち主に要る事（何を・どこで・なぜ・期限・元の依頼の要点）を全文で書いた判断カードを、この課題に出してください。持ち主の操作が要らないなら、理由を書いて進めるか閉じてください。';
// watch: 同じ元に期限の見張りの問いがまざっている（元の課題の自分の問いと同じ元にまとまった時も、見張りの直し方を書く）
export function returnBody({ cards, n, mode, watch = false }) {
  const out = [RETURN_HEAD, '', `このカードは、持ち主がこの中身だけで答えられる形になっていないので、受信箱に出していません（機械の確かめ・${n} 回目）。`, ''];
  for (const c of cards) {
    out.push(`- ${clip(c.title, 120)}${c.ask && c.ask !== c.title ? `（問い: ${clip(c.ask, 160)}）` : ''}`);
    for (const f of c.fails) out.push(`  - 足りない所（${f.code}）: ${f.detail}`, `    直し方: ${FAIL_FIX[f.code] || f.fix || '足りない事を調べて書き直す。'}`);
  }
  out.push('', '出す前の 4 問（この中身だけで答えられるか・判断に要る事実が全部あるか・選択肢が取りうる手を尽くしているか・自分が調べれば分かる事を聞いていないか）を自分で確かめ、足りない事は自分で調べて書き直してください。聞く事が無くなったなら、理由を書いて閉じてください。');
  out.push(mode === 'case' ? 'この課題は未着手に戻しました。書き直したら、確認待ちに戻してください（新しい課題は作らない）。'
    : mode === 'proposal' ? '提案は、次の書き直しの回で選択肢つきに書き直してください。'
      : mode === 'watch' ? WATCH_ASK
        : '直した問いを同じ課題に出し直してください。古い問いは出さないまま持ちます。');
  if (watch && mode !== 'watch') out.push(WATCH_ASK);
  return out.join('\n');
}

export const markOf = fails => ({
  status: `未解決（足りない所: ${[...new Set(fails.map(f => FAIL_NAME[f.code] || f.name || f.code))].join('・')}）`,
  section: { kind: 'field', label: MARK_LABEL, text: fails.map(f => `${FAIL_NAME[f.code] || f.name || f.code}: ${f.detail}`).join('\n') },
});
// 飾った card に印を足す（押せる操作は変えない）。話の結論・最新にしている等の状態の行は残し、開いている時だけ書き換える
export function applyMark(card, mark) {
  if (!mark || !card || typeof card !== 'object') return card;
  const status = card.status && card.status.state !== 'open' ? card.status : { state: 'open', text: mark.status };
  return { ...card, status, sections: [...(card.sections || []), mark.section] };
}

// io: { returnTo({ root, body, moveTodo, wake, n, items }) → true（送った）| false（コメントが書けない等・30 分後にやり直す）|
//   { sent: false, unreachable: 'no-agent' | 'wake-failed', detail, agent }（担当を起こせなかった: 送ったに数えず、持ち主に「直してほしい」カードで出す）,
//   approvalGone(it) → 'closed' | 'superseded' | null（承認の結び付く課題が閉じた・同じ担当の新しい版が承認済み）, restoreCase({ issueId }) → 成功か, emitWithheld({ source, itemId, fails }) → 成功か, warn(msg, meta) }
// keyOf(it) → カードの key・baseOf(it) → 元の版・isSent(key) → もう出ているか・okKinds: その回に読めた種類・indexComplete: 開いた課題を全部読めた回か
// ai（ai-judge.mjs の openAi が返す口・無ければ機械の判定だけ）: failOf(it, key, view) → AI の判定が return のカードの足りない所（機械を通った物だけに当てる）・
//   settled(it, key, view) → AI が通したか（今の中身に pass・add・answer の判定がある時だけ。時間切れの印つき・載せ直しが尽きた・
//   判定の担当が止まっている間は「まだ」で、通るカードとして元の行を数え直さない）
// sendRules: 会社ごとの送信の決まり（worker.mjs の sendRulesOf・無ければ null = 送れない相手の項目 l は何も落とさない）
export async function judgeStage({ items, judge, now, keyOf, baseOf, isSent, okKinds, index, indexComplete, approvalIssueOf, io, ai = null, sendRules = null }) {
  const prev = judge && typeof judge === 'object' ? judge : {};
  const cards = { ...(prev.cards || {}) }; const roots = { ...(prev.roots || {}) }; const waiting = { ...(prev.waiting || {}) };
  const show = []; const stuck = []; const unreachable = []; const outsideIds = []; const stats = { outside: 0, unreachable: 0, withheld: 0, stuck: 0, marked: 0, superseded: 0, waiting: 0, unjudged: 0, returned: 0, restored: 0, away: 0, codes: {} };
  const seen = new Set(); const failing = []; const passingRoots = new Set(); const unsettledRoots = new Set(); const allByRoot = new Map();
  const limited = r => !!r && !r.unreachable && (r.returns >= RETURNS_MAX || (r.firstAt != null && now - r.firstAt >= HOLD_MAX_MS));
  const pendingReview = new Set();
  const ctx = { index, approvalIssueOf };
  for (const it of items) {
    const key = keyOf(it); seen.add(key);
    // 出どころの画面で片付けると名乗った外の問い（answerable: false・atSource: true・承認待ちなど）: 確かめに通さず、受信箱にも一覧にも出さない。
    // 差し戻しても出どころが書き直せず、一覧に溜まるだけになる（0.16.0・範囲 docs/review/2026-12-07-stuck-not-pile-scope.md の 5）。数だけ状態の口に出す
    if (answeredElsewhere(it)) { delete cards[key]; delete waiting[key]; stats.outside++; outsideIds.push(str(it.oq?.itemId || it.id)); continue; }
    const view = viewOf(it, sendRules);
    if (!view) { show.push(it); continue; }
    let res = judgeCard(view);
    if (res.unjudged) { stats.unjudged++; show.push(it); continue; }
    // AI の判定が return のカード（機械は通った物）: 同じ道・同じ見出し・同じ元の表で差し戻す
    const aiFail = res.ok && ai ? ai.failOf(it, key, view) : null;
    if (aiFail) res = { ok: false, fails: [aiFail] };
    // 前提をまだ読めていない新しいカードは、読めるまで待つ（最長 PREMISE_WAIT_MS）。もう出ているカードは出したまま
    if (view.premiseRead === false && it.briefRead === false && !isSent(key) && res.ok) {
      waiting[key] = waiting[key] || now;
      if (now - waiting[key] < PREMISE_WAIT_MS) { stats.waiting++; continue; }
    } else delete waiting[key];
    // 通った承認は、結び付く課題を探さない（探すのは、差し戻す先が要る時だけ）
    const root = res.ok && it.kind === 'approval' ? { id: null, mode: 'none' } : rootOf(it, ctx);
    const rootId = root.id;
    const row = { it, key, view, res, root, createdAt: ms(it.card?.createdAt) };
    if (rootId) (allByRoot.get(rootId) || allByRoot.set(rootId, []).get(rootId)).push(row);
    // 置き換え済みの印は、そのカードが片付くまで外さない
    if (cards[key]?.stage === 'superseded') { cards[key] = { ...cards[key], miss: 0 }; stats.superseded++; continue; }
    if (res.ok) {
      // pass: 機械も AI も通した（期限の見張りの問いを置き換え済みにできるのは、この新しい物だけ）
      const settled = !ai || ai.settled(it, key, view); row.pass = settled;
      // 修正版を AI の判定対象にするが、上限後は時間切れや担当停止で元の問いを公開しない。
      if (!settled && (cards[key]?.why === 'limit' || limited(roots[rootId]))) {
        pendingReview.add(key);
        cards[key] = { ...cards[key], stage:'stuck', why:'limit', root:rootId || cards[key]?.root, issueId:it.issueId, id:it.id, kind:it.kind, since:cards[key]?.since || now, miss:0 };
        stats.stuck++;
      } else delete cards[key];
      if (rootId) (settled ? passingRoots : unsettledRoots).add(rootId);
      show.push(it); continue;
    }
    failing.push(row);
  }
  // 元ごとにまとめる
  const byRoot = new Map();
  const mark = (row, why) => { row.it.mark = markOf(row.res.fails); cards[row.key] = { stage: 'marked', why, fails: row.res.fails.map(f => f.code), root: row.root?.id || null, since: cards[row.key]?.since || now, miss: 0 }; stats.marked++; show.push(row.it); };
  // 差し戻しの打ち切りは合格ではない。状態の口には理由と元を残す。
  const park = (row, why, r = null, visible = true) => {
    // 重複の問い（h）は出さない（重複は AI が片付ける）。送れない相手への送信の承認（l）は、誰にも見えなくならないよう印つきで出す（却下できる）
    const quiet = row.res.fails.some(f => f.code === CODES.h);
    if (why !== 'limit' && visible && !quiet) { row.it.mark = markOf(row.res.fails); show.push(row.it); }
    const prevSince = cards[row.key]?.since || now;
    cards[row.key] = { stage: 'stuck', why, fails: row.res.fails.map(f => f.code), root: row.root?.id || null, issueId: row.it.issueId || null, id: row.it.id, kind: row.it.kind, since: prevSince, miss: 0 };
    const issueId = row.root?.issueId || row.it.issueId || null;
    stuck.push({
      key: row.key, it: row.it, why, title: clip(row.view.title, 120), identifier: (issueId && index?.byId?.get(issueId)?.identifier) || null,
      lack: row.res.fails.map(f => `${FAIL_NAME[f.code] || f.name || f.code}: ${clip(f.detail, 120)}`).join(' / '),
      returns: r?.returns || 0, since: Math.min(prevSince, r?.firstAt || now),
    });
    stats.stuck++;
  };
  const hold = (row, stage) => { cards[row.key] = { stage, fails: row.res.fails.map(f => f.code), root: row.root?.id || null, issueId: row.it.issueId || null, id: row.it.id, kind: row.it.kind, since: cards[row.key]?.since || now, miss: 0 }; if (stage === 'superseded') stats.superseded++; else stats.withheld++; };
  for (const row of failing) {
    for (const f of row.res.fails) stats.codes[f.code] = (stats.codes[f.code] || 0) + 1;
    // 承認: 結び付く課題が閉じた・同じ担当の新しい版が承認済み → 直らない物として一覧に回さず、置き換え済みとして外す（読めない回は null で、今までどおり）
    if (row.it.kind === 'approval' && io.approvalGone) {
      let gone = null;
      try { gone = await io.approvalGone(row.it); } catch (e) { io.warn?.('mobile: approval could not be checked for a newer version', { error: str(e?.message || e).slice(0, 200) }); }
      if (gone === 'closed' || gone === 'superseded') { hold(row, 'superseded'); cards[row.key].why = gone; continue; }
    }
    const closed = row.res.fails.some(f => f.code === CODES.e);
    // 期限が近い・期限の見張りの問いは、待たずに印つきで出す（相手が済んだ物は出しても答えようが無いので出さない）
    // 外の問いの時間切れ（項目の expiresAt・出どころが直せない問いの答えの締め切りなど）も、直らない物として一覧に回さず印つきで出す（時間切れまで隠さない）
    const expires = row.it.kind === 'oq' ? ms(row.it.oqItem?.expiresAt) : 0;
    const near = !!row.it.deadlineWatch || (row.view.deadline && ms(row.view.deadline) && ms(row.view.deadline) - now <= DEADLINE_NEAR_MS) || (expires && expires - now <= DEADLINE_NEAR_MS);
    // 期限の見張りの問い（書き手のいない問い）は、印つきで出さず、元の課題（it.subj）の担当に「持ち主の判断カードを全文で出す」と差し戻す（0.17.0・G6）。
    // 差し戻しを 1 回も送れていない間（コメントが書けない・担当に届かない）と、送ってから RETURN_GAP_MS たっても元の課題に新しい問いが出ない間は、
    // 下の元ごとの所で今までどおり印つきで出す（担当が動かない時こそ見張りが鳴るので、24 時間の後の一覧に沈めない・12-10 のレビュー P1）
    if (near && !closed && row.it.deadlineWatch && row.it.subj?.id) {
      row.root = { id: `issue:${row.it.subj.id}`, issueId: String(row.it.subj.id), mode: 'watch' };
      (byRoot.get(row.root.id) || byRoot.set(row.root.id, []).get(row.root.id)).push(row);
      continue;
    }
    // 期限や担当の有無が変わっても、上限後の不合格を再公開しない。
    const previous = cards[row.key];
    if (!closed && ((previous?.why === 'limit' && previous.root !== row.root.id)
        || (row.root.mode === 'none' && (previous?.why === 'limit' || limited(roots[row.root.id]))))) {
      row.root = { ...row.root, id: previous?.root || row.root.id };
      park(row, 'limit', roots[row.root.id]);
      continue;
    }
    if (near && !closed && !limited(roots[row.root.id])) { mark(row, 'deadline'); continue; }
    // 戻す先が無い（結び付く課題の無い承認・「出さなかった問いを受け取る」と名乗っていない出どころ）
    // 直らない物として受信箱に出さず、1 日 1 回の一覧に載せる（0.14.0・持ち主の裁定 2026-12-04）。外の問いは、相手が済んでいても一覧に載せる
    // （出どころが片付けを受け取らないので、持ち主が一覧で見て元の画面で片付けられるように）
    if (row.root.mode === 'none' || !row.root.id) { if (closed && row.it.kind !== 'oq') hold(row, 'closed'); else park(row, 'no-return-target', null, !closed); continue; }
    (byRoot.get(row.root.id) || byRoot.set(row.root.id, []).get(row.root.id)).push(row);
  }
  for (const [rootId, rows] of byRoot) {
    let r = roots[rootId] || null;
    // 出し直した後の古い問い: 差し戻しを送った後に作られた問い・判断があれば、それより前に作られて当たっている物は置き換え済み
    const after = r?.lastAt ? (allByRoot.get(rootId) || []).filter(x => x.createdAt > r.lastAt) : [];
    const newest = Math.max(0, ...after.map(x => x.createdAt));
    // 期限の見張りの問いは、確かめを通った新しい物（機械も AI も通した）が出た時だけ置き換え済みにする。新しい物も当たって止まる間に
    // 見張りの問いを消すと、期限切れが受信箱に出ないまま一覧に沈む（12-10 の 2 回目のレビュー P2）。
    // 基準は見張りの問いを最初に届けた時刻（watchAt・送り直しで進めない）: 送り直しの前に出て、送り直しの後に AI の確かめを通った新しい問いも数える（codex の 12-10 の P2）
    const watchBase = r?.watchAt || r?.lastAt || 0;
    const afterWatch = watchBase ? (allByRoot.get(rootId) || []).filter(x => x.createdAt > watchBase) : [];
    const newestPass = Math.max(0, ...afterWatch.filter(x => x.pass).map(x => x.createdAt));
    const active = [];
    for (const row of rows) {
      const by = row.root.mode === 'watch' ? newestPass : newest;
      if (by && row.createdAt && row.createdAt < by) hold(row, 'superseded'); else active.push(row);
    }
    if (!active.length) continue;
    const root = active[0].root;
    const sig = hash(active.map(row => sigPart(row.it, row.view, row.res.fails, baseOf(row.it))).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)));
    // 秘書の提案は書き直しで課題が新しくなる（古い課題は閉じる）ので、課題が閉じても行を消さない（回数を最初の提案で数え続ける）
    if (!r) r = { returns: 0, firstAt: now, lastSig: null, lastAt: 0, issueId: root.mode === 'proposal' ? null : root.issueId || null };
    // 数え直した行（通るカードだけになった後）にまた当たった: 回数と 24 時間はここから。lastSig・lastAt は前のまま（同じ中身には送り直さない）
    if (!r.firstAt) r = { ...r, returns: 0, firstAt: now };
    // カードが見えている間は「戻したまま」ではない
    if (r.moved) r = { ...r, moved: false };
    // 送りが落ちた回（コメントが書けない・出来事を渡せない）も 30 分あける（毎回やり直さない）
    const gapOk = (!r.lastAt || now - r.lastAt >= RETURN_GAP_MS) && (!r.lastTryAt || now - r.lastTryAt >= RETURN_GAP_MS);
    // 担当を起こせなかった元（unreachable）: 担当に届いていないので、24 時間と 3 回の数えには入れない。やり直しは 30 分おきに RETURNS_MAX 回まで。
    // その後は、課題の担当の AI か状態が前と変わった（持ち主が担当を付けた・先に片付ける課題を閉じた等）のが見えた時だけ、さらに RETURNS_MAX 回までやり直す（上限つき・際限なく続けない）
    const unreach = r.unreachable || null;
    const changed = !!(unreach && root.issueId && index?.byId?.has(root.issueId) && issueStateOf(index.byId.get(root.issueId)) !== unreach.state);
    const retryOk = !unreach || (r.failTries || 0) < RETURNS_MAX || (changed && (r.failTries || 0) < RETURNS_MAX * 2);
    // 24 時間たった元には送らない（直らない物として一覧に載せる。件をまた未着手に戻さない）
    const canSend = unreach ? gapOk && retryOk : sig !== r.lastSig && gapOk && r.returns < RETURNS_MAX && now - r.firstAt < HOLD_MAX_MS;
    if (canSend) {
      const n = r.returns + 1;
      const body = returnBody({ cards: active.map(row => ({ title: row.view.title, ask: row.view.ask, fails: row.res.fails })), n, mode: root.mode, watch: active.some(row => row.root.mode === 'watch') });
      let sent = false; let miss = null;
      try {
        const res = root.mode === 'oq'
          ? (await Promise.all(active.map(row => io.emitWithheld({ source: row.root.source, itemId: row.root.itemId, fails: withheldFails(row.res.fails) })))).every(Boolean)
          : await io.returnTo({ root, body, moveTodo: root.mode === 'case', wake: root.mode !== 'proposal', n: unreach ? 1 : n, items: active.map(row => row.it) });
        sent = res === true;
        if (res && typeof res === 'object' && res.unreachable) miss = { why: str(res.unreachable).slice(0, 40), detail: clip(res.detail, 200), agent: str(res.agent) || null };
      } catch (e) { io.warn?.('mobile: card could not be returned', { error: str(e?.message || e).slice(0, 200) }); }
      if (sent) {
        const { unreachable: _u, failTries: _f, ...rest } = r;
        // 起こせなかった後に届いた: 回数と 24 時間はここから数える（担当に届いていなかった間は数えない）
        // watchAt: 見張りの問いを入れて最初に届けた時刻（担当がまた当たる新しい物を出して送り直しても、見張りの問いの 30 分は延ばさない）
        const watchAt = r.watchAt || (active.some(row => row.root.mode === 'watch') ? now : undefined);
        r = { ...rest, returns: unreach ? 1 : n, firstAt: unreach ? now : r.firstAt, lastSig: sig, lastAt: now, lastTryAt: null, moved: root.mode === 'case', ...(watchAt ? { watchAt } : {}) }; stats.returned++;
      } else if (miss) {
        // その時の課題の担当・状態を覚える（変わったらやり直す）。起こせなかった時に課題を読み直さない（呼び手の index は担当を付け直した後の値）
        const is = root.issueId ? index?.byId?.get(root.issueId) : null;
        r = { ...r, lastTryAt: now, failTries: (r.failTries || 0) + 1, unreachable: { ...miss, state: is ? issueStateOf(is) : null, at: unreach?.at || now } };
      }
      else r = { ...r, lastTryAt: now };
    }
    roots[rootId] = r;
    // 期限の見張りの問い: 元の課題の担当に 1 回も届いていない（送れなかった・起こせなかった）間と、届いてから RETURN_GAP_MS たっても
    // 元の課題に新しい問いが出ない（出れば上で置き換え済みになる）間は、隠したまま期限を過ぎさせず、印つきで出す。
    // 元の課題の自分の問い（issue・case）と同じ元にまとまっても、見張りの問いだけはここで見る（active[0] の mode によらない）
    const watchSent = r.watchAt || r.lastAt;
    const watchShow = !limited(r) && !!(r.unreachable || !watchSent || now - watchSent >= RETURN_GAP_MS);
    const watchRows = watchShow ? active.filter(row => row.root.mode === 'watch') : [];
    for (const row of watchRows) { if (row.res.fails.some(f => f.code === CODES.e)) hold(row, 'closed'); else mark(row, 'deadline'); }
    const rest = watchRows.length ? active.filter(row => !watchRows.includes(row)) : active;
    if (!rest.length) continue;
    // 上限: 3 回の後の 30 分・最初に止めてから 24 時間 → 本人に出さず内部で保留する（相手が済んだ物は一覧にも載せない）
    const over = (r.returns >= RETURNS_MAX && now - r.lastAt >= RETURN_GAP_MS) || now - r.firstAt >= HOLD_MAX_MS;
    // 担当を起こせなかった元: 一覧に沈めず、持ち主に「直してほしい」カードで出す（相手が済んだ物は出さない）
    if (r.unreachable) {
      const open = rest.filter(row => !row.res.fails.some(f => f.code === CODES.e));
      for (const row of rest) if (!open.includes(row)) hold(row, 'closed');
      if (open.length) {
        for (const row of open) { cards[row.key] = { stage: 'stuck', why: 'unreachable', fails: row.res.fails.map(f => f.code), root: rootId, issueId: row.it.issueId || null, id: row.it.id, kind: row.it.kind, since: cards[row.key]?.since || now, miss: 0 }; stats.unreachable++; }
        const issueId = root.issueId || null;
        const is = issueId ? index?.byId?.get(issueId) : null;
        unreachable.push({
          rootId, issueId, identifier: is?.identifier || null, issueTitle: clip(is?.title || '', 120),
          why: r.unreachable.why, detail: r.unreachable.detail || '', since: r.unreachable.at || now, its: open.map(row => row.it),
          rows: open.map(row => ({ key: row.key, title: clip(row.view.title, 120), lack: row.res.fails.map(f => `${FAIL_NAME[f.code] || f.name || f.code}: ${clip(f.detail, 120)}`).join(' / ') })),
        });
      }
      continue;
    }
    for (const row of rest) {
      const closed = row.res.fails.some(f => f.code === CODES.e);
      if (over && !closed) park(row, 'limit', r); else hold(row, closed ? 'closed' : 'withheld');
    }
  }
  // 見えなくなったカードの覚えの片付け（読めた種類で CARD_MISSES 回続けて見えない時だけ・読めない回に置き換え済みの印を落とさない）
  for (const [key, c] of Object.entries(cards)) {
    if (seen.has(key)) continue;
    if (!okKinds(key)) continue;
    const miss = (c.miss || 0) + 1;
    if (miss >= CARD_MISSES) delete cards[key]; else cards[key] = { ...c, miss };
  }
  for (const key of Object.keys(waiting)) if (!seen.has(key) && okKinds(key)) delete waiting[key];
  // 元の行の片付け（カードの覚えの片付けの後）。その元を指して当たっているカードの覚えが残っている間は、どの理由でも行を消さない:
  // 消すと、次の回に 1 回目として送り直す（閉じた課題を元にした判断・読めない回で、毎回コメントと起こしが出る輪になる）
  const pointed = new Set(Object.values(cards).filter(c => c.root && c.stage !== 'superseded').map(c => c.root));
  const away = [];
  for (const [rootId, r] of Object.entries(roots)) {
    if (pointed.has(rootId)) continue;
    // 通るカードが出ていて、当たるカードが無い: 消さずに数え直す（lastSig・lastAt は残す）
    if (passingRoots.has(rootId)) { if (r.firstAt || r.returns || r.moved) roots[rootId] = { returns: 0, firstAt: null, lastSig: r.lastSig, lastAt: r.lastAt, issueId: r.issueId }; continue; }
    // 機械は通ったが AI がまだ通していないカードが見えている（待ち・印つきで出た・判定の担当が止まっている）: 行をそのまま持つ（数え直さない・「戻したまま」でもない）
    if (unsettledRoots.has(rootId)) { if (r.moved) roots[rootId] = { ...r, moved: false }; continue; }
    if (now - (r.lastAt || r.firstAt || 0) > ROOT_KEEP_MS) { delete roots[rootId]; continue; }
    if (indexComplete && r.issueId && !index?.byId?.has(r.issueId)) { delete roots[rootId]; continue; } // 元の課題が閉じた（開いた課題の一覧に無い）
    // 件を未着手に戻したまま、カードが戻らずに HOLD_MAX_MS たった（担当が動かない・起こしが届かなかった）: 隠し続けない。
    // 数に出し（状態の口・見張り）、課題がまだ未着手なら確認待ちに戻す（次の回から、直らない物として 1 日 1 回の一覧に載る・0.14.0）。担当が別の状態に動かした課題は触らない
    if (!r.moved || !r.firstAt || now - r.firstAt < HOLD_MAX_MS) continue;
    away.push(r.issueId);
    const tryOk = !r.restoredAt && (!r.restoreTryAt || now - r.restoreTryAt >= RETURN_GAP_MS);
    if (!tryOk || !r.issueId || index?.byId?.get(r.issueId)?.status !== 'todo') continue;
    let ok = false;
    try { ok = !!(await io.restoreCase?.({ issueId: r.issueId })); } catch (e) { io.warn?.('mobile: returned case could not be put back to review', { error: str(e?.message || e).slice(0, 200) }); }
    roots[rootId] = { ...r, restoreTryAt: now, ...(ok ? { restoredAt: now } : {}) };
    if (ok) stats.restored++;
  }
  stats.away = away.length;
  const held = Object.values(cards).filter(c => c.stage === 'withheld' || c.stage === 'stuck' || c.stage === 'closed' || c.stage === 'superseded');
  // 一番古い時刻は、直らないで一覧に回した物（stuck）を入れない（行列 cards-withheld の古さに数えない・裁定で止める事にした物）
  const sinceList = Object.values(cards).filter(c => c.stage !== 'stuck').map(c => c.since).filter(Number.isFinite);
  const status = {
    at: now, withheld: stats.withheld, stuck: stats.stuck, unreachable: stats.unreachable, outside: stats.outside, outsideIds: outsideIds.slice(0, 50), marked: stats.marked, superseded: stats.superseded, waiting: stats.waiting, unjudged: stats.unjudged,
    oldestAt: sinceList.length ? Math.min(...sinceList) : null, codes: stats.codes, roots: Object.keys(roots).length,
    // 差し戻したまま戻ってこない件（未着手に戻してから 24 時間・カードが見えない）
    away: away.length, awayIssueIds: away.filter(Boolean).slice(0, 50),
  };
  // 止めている物（印つきで出した物は入れない）: 通知の側が同じ物を知らせないための一覧
  const withheldRefs = {
    issueIds: [...new Set(held.map(c => c.issueId).filter(Boolean))],
    interactionIds: [...new Set(held.filter(c => c.kind === 'interaction' || c.kind === 'decision').map(c => c.id).filter(Boolean))],
  };
  status.issueIds = withheldRefs.issueIds.slice(0, 200);
  return { show, stuck, pendingReview, unreachable, judge: { cards, roots, waiting }, status, stats, withheldRefs };
}
