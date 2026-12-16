// タスクボードをスマホアプリへ渡す部品（課題の写しを送る・アプリが頼んだ状態の変更を本体に反映する）。
// 通知 API の口: PUT /plugin/bindings/:b/issues（写しの上書き）・GET /plugin/issue-moves?status=pending・POST /plugin/issue-moves/:id/result
// （通知 API の mobile-board。通知 API は会社の本体を読まず、列・mine は plugin が決めて送る）。
// 列の決まりは Web のタスクボードと同じ（board-lib.mjs の columnOf・movePatch・moveRefusal）。読み方も Web のボードと同じ口を使い、
// 結びついた本人の判断の key で読む・動かす（本人の名義。key の無い人のボードは送らない）。
// 状態は relay と同じ置き場（会社ごと・namespace mobile）。bindings・decisionKeys は読むだけ、boardSent（結びつけ → { h: 送った写しの hash, at: 送った時刻 }）だけを書く。
import { createHash } from 'node:crypto';
import { COLUMNS, DONE_DAYS, columnOf, findRejectLabel, hiddenOnApp, movePatch, moveRefusal, serverRefusal, isIssueShape } from '../../board/src/board-lib.mjs';
import { DICT } from '../../office/src/i18n.mjs';
import { boardBodyOf, recentOf, routedRefOf } from './brief.mjs';

// 差し戻しのラベルの名前（英語と日本語のどちらで作られていても同じ物・Web のボードと同じ）
export const REJECT_NAMES = [DICT.en.board_label_returned, DICT.ja.board_label_returned];
// 通知 API の上限（課題 1000 件・写し 200KB）より少し小さく収める
export const BOARD_MAX_ISSUES = 1000;
export const BOARD_MAX_BYTES = 190 * 1024;
// 状態の変更の有効期間（通知 API の MOBILE_ISSUE_MOVE_TTL_MS と同じ 24 時間）。過ぎた物は反映せず「期限切れ」と返す
export const MOVE_TTL_MS = 24 * 60 * 60 * 1000;
// 中身が同じでも、この時間が過ぎたら写しを送り直す（通知 API の側で写しが消えた時に、アプリが「まだ使えません」のまま残らない）
export const BOARD_RESEND_MS = 6 * 60 * 60 * 1000;
// 課題の最近のコメント（ボードの課題の画面に出す）: 1 回に読む課題の数・読み直す間隔
export const BOARD_RECENT_READS = 20;
export const BOARD_RECENT_RECHECK_MS = 60 * 60 * 1000;
const NS = 'mobile';
const DAY_MS = 24 * 60 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
const iso = v => { if (v == null || v === '') return null; const t = Date.parse(v instanceof Date ? v.toISOString() : v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const bytes = v => Buffer.byteLength(JSON.stringify(v), 'utf8');
export const boardHash = issues => createHash('sha256').update(JSON.stringify(issues)).digest('hex');
const labelIdsOf = issue => (Array.isArray(issue?.labelIds) && issue.labelIds.length ? issue.labelIds : (Array.isArray(issue?.labels) ? issue.labels.map(l => l?.id) : [])).filter(x => x != null).map(String);

// 本体の課題 1 件 → 写しの 1 件（通知 API の zod の形）。ボードに出ない課題（取り下げ・7 日より古い完了・形の合わない id）は null。
// アプリだけ、担当の居ない backlog（置き場）と plugin の内部の課題の完了も出さない（board-lib.mjs の hiddenOnApp・docs/review/2026-12-07-board-shrinks-scope.md）
// labelTitle: ラベルの id → 名前。agentName: 担当の id → 名前。urlBase: `<本体の URL>/<会社の prefix>`（無ければ url を付けない）
// mine（自分が決める）: 確認待ちの列で、人の担当が無いか、見る本人が担当の課題（Web のボードの「持ち主が決める件」を見る人ごとに絞った物）
export function boardIssueOf(issue, { rejectLabelId = null, userId = null, labelTitle = () => '', agentName = () => '', urlBase = null, now = Date.now() } = {}) {
  if (!issue || issue.id == null) return null;
  const id = String(issue.id);
  if (!ID_RE.test(id)) return null;
  const column = columnOf(issue, { rejectLabelId, now });
  if (!column || hiddenOnApp(issue, column)) return null;
  const title = String(issue.title || '').trim() || String(issue.identifier || '').trim() || id;
  const rid = rejectLabelId ? String(rejectLabelId) : null;
  const labels = [...new Set(labelIdsOf(issue).filter(x => x !== rid).map(x => String(labelTitle(x) || '').trim()).filter(Boolean).map(n => n.slice(0, 200)))].slice(0, 50);
  const x = { id, title: title.slice(0, 500), column, labels, agentName: '' };
  const agentId = issue.assigneeAgentId ? String(issue.assigneeAgentId) : '';
  if (agentId && ID_RE.test(agentId)) { x.agentId = agentId; x.agentName = String(agentName(agentId) || '').slice(0, 200); }
  const assigneeUserId = issue.assigneeUserId ? String(issue.assigneeUserId) : '';
  if (assigneeUserId && ID_RE.test(assigneeUserId)) x.assigneeUserId = assigneeUserId;
  if (column === 'review' && (!assigneeUserId || assigneeUserId === userId)) x.mine = true;
  if (column === 'done') { const d = iso(issue.completedAt) || iso(issue.updatedAt); if (d) x.doneAt = d; }
  const up = iso(issue.updatedAt);
  if (up) x.updatedAt = up;
  const ident = String(issue.identifier || '').trim();
  if (urlBase && ident) { const u = `${urlBase}/issues/${encodeURIComponent(ident)}`; if (u.length <= 1000) x.url = u; }
  return x;
}

// 写しの全体: 閉じていない物を先に（新しく動いた順）、完了を後に（新しく片付いた順）。件数と大きさの上限を超えたら後ろ（古い完了から）を落とす
// 本文（body）と最近のコメント（recent・opts.recentOf: 課題の id → 配列）は、件数を落とさずに入る分だけ、並びの先頭（閉じていない新しい物）から足す。
// 別の会社から受け渡し係が渡した課題で、受けた担当が子の課題を別の担当に回している時は、その担当を「話す」の相手（agentId）にする（F5）
export function boardOf(issues, opts = {}) {
  const list = Array.isArray(issues) ? issues : [];
  const delegate = delegatesOf(list);
  const seen = new Set(), open = [], done = [];
  const src = new Map();
  for (const issue of list) {
    const x = boardIssueOf(issue, opts);
    if (!x || seen.has(x.id)) continue;
    seen.add(x.id);
    const d = delegate.get(x.id);
    if (d && ID_RE.test(d) && d !== x.agentId) { x.agentId = d; x.agentName = String(opts.agentName?.(d) || '').slice(0, 200); }
    src.set(x.id, issue);
    (x.column === 'done' ? done : open).push(x);
  }
  const by = k => (a, b) => String(b[k] || '').localeCompare(String(a[k] || ''));
  open.sort(by('updatedAt'));
  done.sort(by('doneAt'));
  const out = [...open, ...done].slice(0, BOARD_MAX_ISSUES);
  while (out.length && bytes({ issues: out }) > BOARD_MAX_BYTES) out.pop();
  let total = bytes({ issues: out });
  for (let k = 0; k < out.length; k++) {
    const x = out[k];
    const body = boardBodyOf(src.get(x.id)?.description);
    const recent = typeof opts.recentOf === 'function' ? opts.recentOf(x.id) : null;
    const y = { ...x, ...(body ? { body } : {}), ...(Array.isArray(recent) && recent.length ? { recent } : {}) };
    const grow = bytes(y) - bytes(x);
    if (grow > 0 && total + grow <= BOARD_MAX_BYTES) { out[k] = y; total += grow; }
  }
  return out;
}

// 受け渡し係が渡した課題 → 回した先の担当（閉じていない子の課題のうち、親と別の担当で、いちばん新しく動いた物）
// routedOnly: false にすると、受け渡し係が渡した課題でなくても子の課題の担当を返す（担当のいない課題の「話す」の相手・relay.mjs の talkAgentOf）
export function delegatesOf(list, { routedOnly = true } = {}) {
  const byId = new Map(list.filter(i => i?.id != null).map(i => [String(i.id), i]));
  const best = new Map();
  for (const c of list) {
    const pid = c?.parentId != null ? String(c.parentId) : null;
    const p = pid ? byId.get(pid) : null;
    if (!p || !c.assigneeAgentId || ['done', 'cancelled'].includes(c.status) || String(c.assigneeAgentId) === String(p.assigneeAgentId || '')) continue;
    if (routedOnly && !routedRefOf(p.description)) continue;
    const prev = best.get(pid);
    if (!prev || String(c.updatedAt || '') > String(prev.updatedAt || '')) best.set(pid, c);
  }
  return new Map([...best].map(([pid, c]) => [pid, String(c.assigneeAgentId)]));
}

// 判断のカード（課題の質問・確認）の「話す」の相手（TestFlight の指摘 2026-12-01 G2）。質問を作った担当（受け付けの担当のことが多い）ではなく、課題の担当と話す:
// 1. 受け渡し係が渡した課題で、受けた担当が子の課題を別の担当に回している → 回した先の担当（boardOf と同じ）
// 2. 課題の担当がいる → その担当
// 3. 課題に担当がいない → 閉じていない子の課題の担当（いちばん新しく動いた物）
// どれも無ければ null（呼び手は質問を作った担当に戻す）。routed・anyChild: delegatesOf の結果（課題の一覧から 1 回だけ作る）
export function talkAgentOf(issue, { routed = new Map(), anyChild = new Map() } = {}) {
  if (!issue || issue.id == null) return null;
  const id = String(issue.id);
  const ok = x => (x && ID_RE.test(String(x)) ? String(x) : null);
  return ok(routed.get(id)) || ok(issue.assigneeAgentId) || ok(anyChild.get(id)) || null;
}

// 通知 API の断り（code）に合わせた理由の語（moveRefusal は blocked_rule・need_owner を返す）
const REFUSAL_REASON = { blocked_rule: 'blocked-rule', need_owner: 'need-owner' };

// ctx: 本体（state・access.members・agents・logger）。notifyFor・decisionsFor: worker と同じ口。urlBaseFor: 会社 → `<本体の URL>/<prefix>` か null
export function createBoardSync({ ctx, notifyFor, decisionsFor = async () => null, urlBaseFor = async () => null, now = Date.now }) {
  const st = {
    get: async (companyId, key, dflt) => (await ctx.state.get({ scopeKind: 'company', scopeId: companyId, namespace: NS, stateKey: key })) ?? dflt,
    set: (companyId, key, v) => ctx.state.set({ scopeKind: 'company', scopeId: companyId, namespace: NS, stateKey: key }, v),
  };
  const warn = (msg, meta) => { try { ctx.logger?.warn?.(msg, meta); } catch { /* ログが出せなくても止めない */ } };
  // 会社ごとに 1 本ずつ順に回す（毎分の写しと 15 秒ごとの変更の反映が重ならないように）
  const locks = new Map();
  const syncing = new Set();
  const serial = (companyId, fn) => { const p = (locks.get(companyId) || Promise.resolve()).then(fn, fn); locks.set(companyId, p.catch(() => {})); return p; };
  const validKey = (keys, userId) => { const k = keys?.[userId]; return k && k.key && (!k.expiresAt || Date.parse(k.expiresAt) > now()) ? k.key : null; };
  async function activeMembers(companyId) {
    const list = await ctx.access.members.list({ companyId });
    return new Set(list.filter(x => x.principalType === 'user' && x.status === 'active').map(x => x.principalId));
  }

  // 写しを作って送る（中身が前に送った物と同じ結びつけには送らない）
  async function syncOnce(companyId) {
    const notify = await notifyFor(companyId);
    const dc = await decisionsFor(companyId).catch(() => null);
    if (!notify || !dc) return { ok: true, skipped: 'not-configured' };
    const bindings = await st.get(companyId, 'bindings', {});
    const members = await activeMembers(companyId);
    const keys = await st.get(companyId, 'decisionKeys', {});
    const prev = await st.get(companyId, 'boardSent', {});
    const active = Object.entries(bindings).filter(([, b]) => b && b.status === 'active' && members.has(b.userId));
    const sent = Object.fromEntries(Object.entries(prev).filter(([bid]) => active.some(([id]) => id === bid)));
    const out = { ok: true, put: 0, same: 0, noKey: 0, failed: 0 };
    let recentSave = null;
    if (active.length) {
      const agents = await ctx.agents.list({ companyId, limit: 500 }).catch(() => []);
      const agentNames = new Map((Array.isArray(agents) ? agents : []).map(a => [String(a.id), String(a.name || '')]));
      const urlBase = await urlBaseFor(companyId).catch(() => null);
      const doneSince = new Date(now() - DONE_DAYS * DAY_MS).toISOString();
      const read = new Map(); // 同じ人の結びつけが 2 つ以上ある時は 1 回だけ読む
      // 最近のコメント（課題の画面に出す）: 課題の更新時刻が変わった時か 1 時間たった時だけ、1 回に BOARD_RECENT_READS 課題まで読む（会社で 1 つの覚え）
      const recentMemo = await st.get(companyId, 'boardRecent', {});
      const recentNext = {}; let recentReads = 0;
      const fillRecent = async issues => {
        for (const i of issues) {
          if (!i?.id || ['done', 'cancelled'].includes(i.status)) continue;
          const id = String(i.id); const u = iso(i.updatedAt) || '';
          let m = recentNext[id] || recentMemo[id];
          const fresh = m && m.u === u && now() - (Number(m.at) || 0) < BOARD_RECENT_RECHECK_MS;
          if (!fresh && recentReads < BOARD_RECENT_READS && typeof ctx.issues?.listComments === 'function') {
            recentReads++;
            try { m = { u, at: now(), recent: recentOf(await ctx.issues.listComments(id, companyId), { nameOf: x => agentNames.get(String(x)) }) }; }
            catch (e) { warn('mobile: board comments could not be read', { error: String(e?.message || e).slice(0, 200) }); }
          }
          if (m) recentNext[id] = m;
        }
      };
      for (const [bid, b] of active) {
        const key = validKey(keys, b.userId);
        if (!key) { out.noKey++; delete sent[bid]; continue; } // 判断の key を承認していない人のボードは送らない（本人の名義で読めない）
        if (!read.has(b.userId)) {
          read.set(b.userId, (async () => {
            const [issues, labels] = await Promise.all([dc.boardIssues(companyId, doneSince, key), dc.labels(companyId, key)]);
            return { issues, labels };
          })().catch(e => { warn('mobile: board issues could not be read', { status: e?.status ?? null }); return null; }));
        }
        const got = await read.get(b.userId);
        if (!got) { out.failed++; continue; }
        const names = new Map(got.labels.map(l => [String(l?.id), String(l?.name || '')]));
        await fillRecent(got.issues);
        const issues = boardOf(got.issues, { rejectLabelId: findRejectLabel(got.labels, REJECT_NAMES)?.id ?? null, userId: b.userId, labelTitle: id => names.get(id), agentName: id => agentNames.get(id), urlBase, now: now(), recentOf: id => recentNext[id]?.recent || null });
        const hash = boardHash(issues);
        // 前の版は hash の文字だけを覚えていた（時刻が無いので 1 回送り直す）
        const was = sent[bid] && typeof sent[bid] === 'object' ? sent[bid] : null;
        const age = now() - (Number(was?.at) || 0);
        if (was && was.h === hash && age >= 0 && age < BOARD_RESEND_MS) { out.same++; continue; } // 時計が戻って未来の時刻になった覚えも送り直す
        try { await notify.putIssues(bid, { issues }); sent[bid] = { h: hash, at: now() }; out.put++; }
        catch (e) {
          // 通知 API の側で結びつけが無い・外れた: 覚えを捨てる（戻ったら送り直す）
          delete sent[bid]; out.failed++;
          warn('mobile: board could not be sent', { status: e?.status ?? null, code: e?.code ?? null });
        }
      }
      // 読めた課題の分だけ覚えを残す（ボードから外れた課題の覚えは捨てる）
      if (JSON.stringify(recentNext) !== JSON.stringify(recentMemo)) recentSave = recentNext;
    }
    if (JSON.stringify(sent) !== JSON.stringify(prev)) await st.set(companyId, 'boardSent', sent);
    if (recentSave) await st.set(companyId, 'boardRecent', recentSave);
    return out;
  }

  // 頼まれた状態の変更 1 件を反映する。返り値は通知 API へ返す結果 { ok, reason? }。null は「今は反映できないので次の回にもう一度」
  async function applyMove(companyId, m, { bindings, members, keys, dc }) {
    const t = Date.parse(m?.requestedAt);
    if (!Number.isFinite(t) || t + MOVE_TTL_MS < now()) return { ok: false, reason: 'expired' };
    const b = bindings[m.bindingId];
    if (!b || b.status !== 'active' || !members.has(b.userId)) return { ok: false, reason: 'binding-inactive' };
    if (!COLUMNS.includes(m.to) || typeof m.issueId !== 'string' || !m.issueId) return { ok: false, reason: 'bad-move' };
    const key = validKey(keys, b.userId);
    if (!key) return { ok: false, reason: 'key-required' };
    if (!dc) return { ok: false, reason: 'unavailable' };
    let issue, labels;
    try { [issue, labels] = await Promise.all([dc.issue(m.issueId, key), dc.labels(companyId, key)]); }
    catch (e) {
      if (e?.status === 404) return { ok: false, reason: 'issue-not-found' };
      if (e?.status === 401 || e?.status === 403) return { ok: false, reason: 'host-refused' };
      return null; // 本体に届かない・一時の失敗
    }
    if (!isIssueShape(issue, m.issueId)) return null;
    if (issue.companyId && String(issue.companyId) !== String(companyId)) return { ok: false, reason: 'issue-not-found' };
    const refusal = moveRefusal(issue, m.to);
    if (refusal) return { ok: false, reason: REFUSAL_REASON[refusal] || refusal };
    const rejectLabelId = findRejectLabel(labels, REJECT_NAMES)?.id ?? null;
    if (m.to === 'back' && !rejectLabelId) return { ok: false, reason: 'no-reject-label' }; // ラベルは Web のボードで最初に差し戻した時に作られる
    const patch = movePatch(issue, m.to, { rejectLabelId, now: now() });
    if (!patch) return { ok: true }; // もうその列（2 回目の反映も同じ）
    try { await dc.boardMove(m.issueId, patch, key); return { ok: true }; }
    catch (e) {
      if (e?.status === 0) return null;
      if (e?.status === 404) return { ok: false, reason: 'issue-not-found' };
      // 本体の 422 のうち、担当が要る・止める決まりは Web のボードと同じ理由で返す（写しが古く担当が外れていた時など）
      const r = serverRefusal(e);
      return { ok: false, reason: (r && REFUSAL_REASON[r]) || 'host-refused' };
    }
  }

  // 未反映の変更を古い順に反映 → 反映した物があれば写しを送り直す → 結果を返す（返った時にはアプリの写しが新しい列になっている）
  // 同じ通知 API のキーをほかの会社と使う時: この会社の結びつけでない変更は、結果を返さずに飛ばす（その会社が返す）
  async function pollOnce(companyId) {
    const idle = { polled: false, applied: 0, refused: 0, skipped: 0, retry: 0 };
    // 結びつけが 1 つも無い会社だけ取りに行かない。写しを送れていない（全員の key が切れたなど）時も取りに行き、key-required などの結果を返す
    // （返さないと通知 API が同じ課題に 24 時間 move-already-pending を返し続ける）
    const bindings = await st.get(companyId, 'bindings', {});
    if (!Object.values(bindings).some(b => b && b.status === 'active')) return idle;
    const notify = await notifyFor(companyId);
    if (!notify) return idle;
    const moves = await notify.listIssueMoves();
    const out = { ...idle, polled: true };
    const mine = moves.filter(m => m && Object.hasOwn(bindings, m.bindingId));
    out.skipped = moves.length - mine.length;
    if (!mine.length) return out;
    const ctxs = { bindings, members: await activeMembers(companyId), keys: await st.get(companyId, 'decisionKeys', {}), dc: await decisionsFor(companyId).catch(() => null) };
    const reports = [];
    for (const m of mine.sort((a, b) => String(a.requestedAt).localeCompare(String(b.requestedAt)))) {
      let r;
      try { r = await applyMove(companyId, m, ctxs); } catch (e) { warn('mobile: board move failed', { error: String(e?.message || e).slice(0, 200) }); r = null; }
      if (r === null) { out.retry++; continue; }
      if (r.ok) out.applied++; else out.refused++;
      reports.push({ id: m.id, result: r });
    }
    if (out.applied) await syncOnce(companyId).catch(e => warn('mobile: board resync failed', { error: String(e?.message || e).slice(0, 200) }));
    for (const { id, result } of reports) await notify.reportIssueMove(id, result).catch(e => warn('mobile: board move result could not be returned', { status: e?.status ?? null }));
    return out;
  }

  return {
    // 前の写しの作成がまだ走っている会社は飛ばす（tick が待たずに返すので、毎分の回が後ろに積み上がらないように）
    sync: companyId => {
      if (syncing.has(companyId)) return Promise.resolve({ ok: true, skipped: 'busy' });
      syncing.add(companyId);
      return serial(companyId, () => syncOnce(companyId)).finally(() => syncing.delete(companyId));
    },
    poll: companyId => serial(companyId, () => pollOnce(companyId)),
    applyMove,
  };
}
