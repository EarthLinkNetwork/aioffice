import {fileReader,prepareFiles,fileTool} from './chat-files.mjs';
// アプリの話（チャット）を本体の課題と通知 API の間で受け渡す。仕様: docs/review/2026-11-14-app-chat-spec.md（保証 1〜8・12・15・16）
// - poll（15 秒おき）: 通知 API の未送の発言を取り、新しい話は担当つき todo の課題（本文 = 最初の発言）に、続きは結びつけの持ち主の名前の comment にする
//   （閉じた課題は先に todo へ戻す）。書く前に state に「発言の id → 課題の id・comment の id」を書き、やり直しでも 1 つしか作らない
// - 出来事 issue.comment.created: 話の索引にある課題の、担当（課題の担当）が書いた comment だけを返事として通知 API に渡す
// - sync（毎分）: 直近 24 時間に発言のあった話（最大 20）の comment を読み直して未送の返事を渡す・発言から 3 分たって返事も実行も無い時だけ 1 回起こす・
//   最後の実行が失敗なら system の返事「返事できませんでした」・話の状態（waiting / done / failed・回した先）・担当の一覧（変わった時だけ）
// - 今日の秘書（sync・毎分）: 見張りが秘書に作る課題「今日の秘書 <日>」を、その課題の本人（課題を作った人 = 見張りの鍵の持ち主）の結びつけだけで
//   通知 API の POST /bindings/:b/threads で話にして索引に入れる（key で冪等）。あとは上の道で秘書のコメントが返事として push される。
//   秘書の話は個人の予定を含むので、本人以外（同じ会社の持ち主を含む）には送らない（0.10.7）
// - 返事の後は持ち主が読むまで話の課題を閉じない（0.15.8・docs/review/2026-12-07-card-chat-notify-scope.md）: 渡した返事の後に担当が done にしたら、
//   sync が in_review に開け直す（返事 1 つにつき 1 回）。アプリへは返事の後の in_review を「済み」（done）で送る（「考えています…」を出さない）。
//   閉じる（done）のは、既読（readAt・通知 API の既読の口が入ってから）が返事より後になった時か、最後のやり取りから 7 日たった時。
//   持ち主の次の発言は前の返事を読んだ印として扱い、担当の次の番にする（in_review の課題には開き直しをせず comment だけで起こす）
// 状態は plugin の状態（会社ごと・namespace mobile）に置く。発言の全文と鍵はログ・例外の文言に出さない。
import { replyGuard } from './push-identity.mjs';
import { createHash } from 'node:crypto';

export const CHAT_ORIGIN_KIND = 'plugin:aioffice.mobile:chat';
export const WAKE_AFTER_MS = 3 * 60_000;
export const RECENT_MS = 24 * 60 * 60_000;
export const MAX_SYNC_THREADS = 20;
export const FAILED_TEXT = '返事できませんでした';
export const OTHER_DEPARTMENT = Object.freeze({ key: 'other', name: 'その他' });
export const TITLE_CHARS = 40;
// 通知 API の発言の上限（仕様 11）に合わせて、返事もこの長さで切る
export const REPLY_MAX_CHARS = 4000;
// 今日の秘書（ops/secretary-brief-lib.mjs の briefTitle・MARK と同じ形）
export const BRIEF_TITLE_RE = /^今日の秘書 (\d{4}-\d{2}-\d{2})$/;
export const BRIEF_MARK = '<!-- secretary-brief -->';
// 秘書が止まっている時に、見張り（AI なし）が今日の秘書の課題に持ち主の名義で書く知らせの先頭（0.16.2）。system の返事としてアプリへ渡す
export const STOP_MARK = '<!-- secretary-stopped -->';
// 今日の秘書の課題を探す一覧の読み方（1 回で読む上限の件数・全部を読み直す間）。
// 本体の plugin の口は offset を 2 回掛ける（SQL の offset の後に rows.slice(offset, offset + limit)・2026.1001.0）ので、offset で頁を読まず、1 回の大きな limit で読む
export const BRIEF_SCAN_LIMIT = 2000;
export const BRIEF_SCAN_MS = 5 * 60_000;
// 返事の後、持ち主が読むまで話の課題を開けておく状態と、読まれないまま閉じるまでの長さ
export const HELD_STATUS = 'in_review';
export const READ_WAIT_MS = 7 * 24 * 60 * 60_000;
const CLOSED = new Set(['done', 'cancelled']);
const FAILED_RUNS = new Set(['failed', 'timed_out']);
const NS = 'mobile';
const DAY_MS = 24 * 60 * 60_000;
const MESSAGE_KEEP_MS = 7 * DAY_MS; // 「発言の id → 課題」の記録を残す長さ（通知 API がやり直す間より十分長く）
const INDEX_KEEP_MS = 90 * DAY_MS; // 話の索引を残す長さ（通知 API の発言の写しの寿命と同じ）
const REPLIED_KEEP = 200;
const CLOCK_SKEW_MS = 60_000;

const iso = t => new Date(t).toISOString();
const ms = v => { const t = Date.parse(v instanceof Date ? v.toISOString() : String(v ?? '')); return Number.isFinite(t) ? t : NaN; };
const errText = e => String(e?.message ?? e).slice(0, 200);
export const titleOf = text => [...String(text).replace(/\s+/g, ' ').trim()].slice(0, TITLE_CHARS).join('');
const clip = text => { const a = [...String(text ?? '')]; return a.length > REPLY_MAX_CHARS ? `${a.slice(0, REPLY_MAX_CHARS - 1).join('')}…` : a.join(''); };
// 返事 = その課題に、課題の担当（agent）が書いた comment
// （見張りが書く材料のコメント = 先頭が BRIEF_MARK は、書き手に依らず返事にしない）
export const isReply = (c, issueId, agentId) => !!c && c.authorType === 'agent' && !!agentId && c.authorAgentId === agentId && (!c.issueId || c.issueId === issueId) && !c.deletedAt && !!String(c.body ?? '').trim() && !String(c.body).trimStart().startsWith(BRIEF_MARK);
// 止まりの知らせ = 今日の秘書の課題に、その課題の本人（e.briefUser）の名義で書かれた、先頭が STOP_MARK の comment（ほかの人の名義は渡さない）
const isStopNotice = (c, issueId, e) => !!c && !!e?.brief && typeof e.briefUser === 'string' && !!e.briefUser && c.authorType === 'user' && c.authorUserId === e.briefUser
  && (!c.issueId || c.issueId === issueId) && !c.deletedAt && String(c.body ?? '').trimStart().startsWith(STOP_MARK) && !!String(c.body).trimStart().slice(STOP_MARK.length).trim();
const stopText = c => String(c.body).trimStart().slice(STOP_MARK.length).trim();
// 索引の 1 件が渡す先の話（結びつけ × 話）。アプリから始まった話は 1 つ、今日の秘書は持ち主の結びつけごと（threads）
const threadsOf = e => (Array.isArray(e?.threads) && e.threads.length ? e.threads : [{ bindingId: e?.bindingId, threadId: e?.threadId }]);
const hasThread = (e, bindingId, threadId) => threadsOf(e).some(x => x.bindingId === bindingId && x.threadId === threadId);
// 送り先が無くなった（結びつけが失効・話が無い）断り。その送り先だけを外して、ほかの送り先へは渡し続ける
const goneErr = err => (err?.status === 410 && err?.code === 'binding-not-active') || (err?.status === 404 && err?.code === 'thread-not-found');
const briefMark = issueId => `brief:${issueId}`;

export function createChat({ work, ctx, notifyFor, configFor = async () => ({}), now = Date.now }) {
  const st = {
    get: async (companyId, key, dflt) => (await ctx.state.get({ scopeKind: 'company', scopeId: companyId, namespace: NS, stateKey: key })) ?? dflt,
    set: (companyId, key, v) => ctx.state.set({ scopeKind: 'company', scopeId: companyId, namespace: NS, stateKey: key }, v),
  };
  const warn = (msg, meta) => { try { ctx.logger?.warn?.(msg, meta); } catch { /* ログが出せなくても止めない */ } };
  // 会社ごとに 1 本ずつ順に回す（poll・出来事・sync が同じ state を書くため）
  const locks = new Map();
  const serial = (companyId, fn) => { const p = (locks.get(companyId) || Promise.resolve()).then(fn, fn); locks.set(companyId, p.catch(() => {})); return p; };

  // ---- poll: アプリの発言を本体に書く ----
  async function deliver(companyId, m, notify) {
    if (!m || typeof m.id !== 'string' || !m.id || typeof m.threadId !== 'string' || !m.threadId) return { skip: 'shape' };
    let text = String(m.text ?? '').replace(/^【個別相談 [a-f0-9]{24}】 /,'');
    if (m.files?.length) text = text.trim() || '添付';
    if (!text.trim()) return { skip: 'empty' };
    // 発言はこの会社の active な結びつけの物だけ（同じ鍵をほかの会社と使う時は、その会社が扱う）
    const b = (await st.get(companyId, 'bindings', {}))[m.bindingId];
    if (!b || b.status !== 'active' || !b.userId) return { skip: 'binding' };
    const msgs = await st.get(companyId, 'chatMessages', {});
    const rec = msgs[m.id];
    const meta = await prepareFiles(notify,m,b,rec);
    if (meta.fileIds) {
      if (!ctx.tools?.register) throw new Error('attachment-tool-unavailable');
      text += '\n\n' + meta.fileIds.map(id => fileTool.name+' messageId='+m.id+' fileId='+id).join('\n');
    }
    if (rec?.issueId && (rec.kind === 'created' || rec.commentId)) return { issueId: rec.issueId, commentId: rec.commentId || null, kind: rec.kind };
    const idx = await st.get(companyId, 'chatIssues', {});
    const byThread = Object.keys(idx).find(id => hasThread(idx[id], m.bindingId, m.threadId)) || null;
    // 新しい話として記録した発言のやり直しは、索引に話が入っていても新しい話の道に戻す（originId で課題を見つける・comment にしない）
    if (rec?.kind === 'created') return newThread(companyId, m, text, rec, msgs, idx, { b, byThread }, meta);
    const target = rec?.issueId || m.threadIssueId || byThread;
    if (target) {
      const e = idx[target];
      // 話の課題は、その結びつけ・その話の物だけ（ほかの結びつけの課題に書かせない）
      if (!e || !hasThread(e, m.bindingId, m.threadId)) return { skip: 'thread' };
      return continueThread(companyId, m, text, b, target, rec, msgs, idx, meta);
    }
    return newThread(companyId, m, text, rec, msgs, idx, { b, byThread }, meta);
  }

  async function newThread(companyId, m, text, rec, msgs, idx, { b, byThread }, meta) {
    const agent = await ctx.agents.get(String(m.agentId || ''), companyId).catch(() => null);
    if (!agent || agent.status === 'terminated') return { skip: 'agent' };
    // 書く前に記録する（課題を作った後に落ちても、やり直しで originId から見つける）
    if (!rec) { msgs[m.id] = { ...meta, kind: 'created', threadId: m.threadId, bindingId: m.bindingId, at: iso(now()) }; await st.set(companyId, 'chatMessages', msgs); }
    let issue = null;
    if (rec) issue = (await ctx.issues.list({ companyId, originKind: CHAT_ORIGIN_KIND, originId: m.id, limit: 5 })).find(i => i.originId === m.id) || null;
    if (rec && !issue && byThread) {
      // やり直しで、この発言の課題は無いが話には既に別の課題がある（前の回にこの発言が落ちた間に、同じ話の後の発言が課題を作った）。
      // 2 つ目の課題は作らず、その課題への続きの発言にする（1 つの話に課題 1 件・担当を 2 回起こさない）
      delete msgs[m.id];
      return continueThread(companyId, m, text, b, byThread, null, msgs, idx, meta);
    }
    if (!issue) {
      // 割り当てで担当が 1 回起きる。最初の発言は comment にしない（2 回動かないように）
      // 作り手は結びつけの人（本体の createdByUserId）。予定とタスクの秘書の口は、アプリの話の頼んだ人をこの値で決める（無い話は断る）
      issue = await ctx.issues.create({ companyId, title: titleOf(text) || '…', description: text, status: 'todo', assigneeAgentId: agent.id, originKind: CHAT_ORIGIN_KIND, originId: m.id, actor: { actorUserId: b.userId } });
    }
    // 索引を先に書く（記録に課題の id が入った後は、やり直しが索引を見ずに戻るため）
    idx[issue.id] = { taskTalk: /^【個別相談 [a-f0-9]{24}】 /.test(m.text), threadId: m.threadId, bindingId: m.bindingId, agentId: agent.id, lastMessageId: m.id, lastMessageAt: Number.isFinite(ms(issue.createdAt)) ? iso(ms(issue.createdAt)) : iso(now()), replied: [], failedRuns: [], woke: null, statusKey: null };
    await st.set(companyId, 'chatIssues', idx);
    msgs[m.id] = { ...msgs[m.id], issueId: issue.id };
    await st.set(companyId, 'chatMessages', msgs);
    // 判断の件から始めた話: card と話を、その人ごとに結び付ける（書くのはここだけ・relay は読んで card に話と結論を出す）
    if (typeof m.cardId === 'string' && m.cardId) {
      const links = await st.get(companyId, 'cardThreads', {});
      (links[m.cardId] = links[m.cardId] || {})[m.bindingId] = { issueId: issue.id, threadId: m.threadId, agentId: agent.id, at: iso(now()) };
      await st.set(companyId, 'cardThreads', links);
    }
    return { issueId: issue.id, commentId: null, kind: 'created' };
  }

  async function continueThread(companyId, m, text, b, issueId, rec, msgs, idx, meta) {
    // 今日の秘書の課題に書けるのは本人（e.briefUser）の結びつけだけ。本人が分からない索引（0.10.6 の古い分）には誰も書かせない（fail closed）。
    // 続きの発言の道（deliver）と、やり直しで新しい話の道から続きに回る道（newThread）の両方がここを通る
    const be = idx[issueId];
    if (be?.brief && !(typeof be.briefUser === 'string' && be.briefUser && b.userId === be.briefUser)) return { skip: 'brief-owner' };
    const issue = await ctx.issues.get(issueId, companyId);
    if (!issue) return { skip: 'issue' };
    if (!rec) { msgs[m.id] = { ...meta, kind: 'comment', threadId: m.threadId, bindingId: m.bindingId, issueId, at: iso(now()) }; await st.set(companyId, 'chatMessages', msgs); }
    let comment = null;
    if (rec) {
      // やり直し: 前の回に書けていた comment を探す（同じ人・同じ本文・記録の後）。
      // ほかの発言の comment として記録済みの物は除く（「はい」のような同じ本文が続いても、前の発言の comment と取り違えない）。
      // 時刻の下限は、記録の時刻から時計のずれの幅を引いた所と、この話のほかの発言の記録の時刻のうち、この記録より前で最も新しい所の遅い方
      const taken = new Set();
      let since = ms(rec.at) - CLOCK_SKEW_MS;
      for (const [id, x] of Object.entries(msgs)) {
        if (id === m.id || x?.issueId !== issueId) continue;
        if (x.commentId) taken.add(x.commentId);
        const at = ms(x.at);
        if (at < ms(rec.at) && at > since) since = at;
      }
      comment = (await ctx.issues.listComments(issueId, companyId)).find(c => !taken.has(c.id) && c.authorType === 'user' && c.authorUserId === b.userId && c.body === text && !(ms(c.createdAt) < since)) || null;
    }
    if (!comment) {
      // 閉じた課題への人の comment は担当を起こさないので、先に開き直す
      if (CLOSED.has(issue.status)) await ctx.issues.update(issueId, { status: 'todo' }, companyId);
      comment = await ctx.issues.createComment(issueId, text, companyId, { actorUserId: b.userId });
    }
    const e = idx[issueId];
    e.lastMessageId = m.id;
    e.lastMessageAt = Number.isFinite(ms(comment.createdAt)) ? iso(ms(comment.createdAt)) : iso(now());
    if (!e.brief && e.repliedAt) e.settled = false; // 持ち主の番が終わった（前の返事は読んだ）。次の返事の後をまた見る
    await st.set(companyId, 'chatIssues', idx);
    msgs[m.id] = { ...msgs[m.id], issueId, commentId: comment.id };
    await st.set(companyId, 'chatMessages', msgs);
    return { issueId, commentId: comment.id, kind: 'comment' };
  }

  async function poll(companyId) {
    const out = { polled: false, created: 0, commented: 0, skipped: 0, failed: 0, deferred: 0 };
    const notify = await notifyFor(companyId);
    if (!notify) return out;
    const list = await notify.chatPending();
    out.polled = true;
    // 話（結びつけ + 話の id）の発言が失敗・skip になったら、この回はその話の後の発言を書かない（発言の順を守る・
    // 前の発言が新しい話を作れなかった間に、後の発言が別の課題を作らない）。次の回に前の発言から順にやり直す
    const held = new Set();
    for (const m of list) {
      const threadKey = JSON.stringify([m?.bindingId ?? null, m?.threadId ?? null]);
      if (held.has(threadKey)) { out.deferred++; continue; }
      const r = await serial(companyId, async () => {
        const result = await deliver(companyId, m, notify);
        if (work && result.issueId && !result.skip) {
          const b = (await st.get(companyId, 'bindings', {}))[m.bindingId];
          const entry = (await st.get(companyId, 'chatIssues', {}))[result.issueId];
          if (b?.status === 'active' && entry && !entry.taskTalk && hasThread(entry, m.bindingId, m.threadId)) {
            await work.request(companyId, b.userId, m, result.issueId, entry.brief);
          }
        }
        return result;
      }).catch(e => { warn('mobile: chat message could not be written', { error: errText(e) }); return { error: true }; });
      // 形の崩れた発言・空の発言はその発言だけの事なので、話の後の発言は止めない（止めると話がずっと進まない）
      if (r.skip && r.skip !== 'shape' && r.skip !== 'empty') held.add(threadKey);
      if (r.error) held.add(threadKey);
      if (r.skip) { out.skipped++; continue; }
      if (r.error) { out.failed++; continue; }
      try {
        await notify.chatSent(m.id, { issueId: r.issueId, commentId: r.commentId });
      } catch (e) { warn('mobile: chat message could not be marked sent', { status: e?.status ?? null }); out.failed++; continue; }
      if (r.kind === 'created') out.created++; else out.commented++;
      await serial(companyId, async () => {
        const msgs = await st.get(companyId, 'chatMessages', {});
        if (msgs[m.id]) msgs[m.id].sent = true;
        const cut = now() - MESSAGE_KEEP_MS;
        for (const [id, x] of Object.entries(msgs)) if (ms(x.at) < cut) delete msgs[id];
        await st.set(companyId, 'chatMessages', msgs);
      }).catch(e => warn('mobile: chat state could not be written', { error: errText(e) }));
    }
    return out;
  }

  // ---- 返事: 担当の comment を通知 API に渡す ----
  async function deliverReplies(companyId, notify, issueId, { issue = null, comments = null, only = null } = {}) {
    const idx = await st.get(companyId, 'chatIssues', {});
    const e = idx[issueId];
    if (!e) return 0;
    issue = issue || await ctx.issues.get(issueId, companyId);
    if (!issue) return 0;
    comments = comments || await ctx.issues.listComments(issueId, companyId);
    const active = await activeBindings(companyId, e);
    // 送り先ごとに「渡した comment」を持つ（今日の秘書は threads[i].replied・アプリの話は e.replied）
    const multi = Array.isArray(e.threads) && e.threads.length > 0;
    const targets = multi ? e.threads : [{ bindingId: e.bindingId, threadId: e.threadId, replied: e.replied || [] }];
    let n = 0;
    let dirty = false;
    let firstErr = null;
    try {
      for (const x of targets) {
        if (!active.has(x.bindingId)) continue;
        if (only && x.bindingId !== only.bindingId) continue;
        const replied = new Set(x.replied || []);
        try {
          for (const c of comments) {
            if (only && c.id !== only.commentId) continue;
            const stop = isStopNotice(c, issueId, e);
            if ((!stop && !isReply(c, issueId, issue.assigneeAgentId)) || replied.has(c.id)) continue;
            await notify.postReply(x.bindingId, x.threadId, stop ? { commentId: c.id, text: clip(stopText(c)), role: 'system' } : { commentId: c.id, text: clip(c.body), role: 'agent' });
            replied.add(c.id); x.replied = [...replied].slice(-REPLIED_KEEP); dirty = true; n++;
            // アプリから始まった話: 最後に渡した返事（時刻と comment の id）を覚える。読まれるまで課題を閉じない印（syncThread）
            if (!multi && !e.brief && Number.isFinite(ms(c.createdAt)) && !(ms(c.createdAt) < ms(e.repliedAt))) { e.repliedAt = iso(ms(c.createdAt)); e.lastReplyId = c.id; e.settled = false; }
          }
        } catch (err) {
          // 失効・話が無い送り先は外して、ほかの送り先へ進む。一時的な失敗は、ほかの送り先へ渡してから投げ直す（次の回にやり直す）
          if (goneErr(err)) { warn('mobile: chat reply target is gone', { status: err.status, code: err.code }); continue; }
          firstErr = firstErr || err;
        }
      }
    } finally {
      if (dirty) { if (!multi) e.replied = targets[0].replied; await st.set(companyId, 'chatIssues', idx); }
    }
    if (firstErr) throw firstErr;
    return n;
  }

  // 今日の秘書の話は、本人（e.briefUser）の結びつけだけに送る。本人が分からない今日の秘書の話には送らない（fail closed）
  const activeBindings = async (companyId, e) => { const b = await st.get(companyId, 'bindings', {}); return new Set(Object.keys(b).filter(id => b[id]?.status === 'active' && (!e?.brief || (typeof e.briefUser === 'string' && e.briefUser && b[id].userId === e.briefUser)))); };
  // 話の送り先（active な結びつけだけ）の全部に送る。失効・話が無い送り先は外して進み、一時的な失敗はほかへ送ってから投げ直す
  async function sendAll(companyId, e, fn) {
    const active = await activeBindings(companyId, e);
    let firstErr = null;
    for (const x of threadsOf(e)) {
      if (!active.has(x.bindingId)) continue;
      try { await fn(x); } catch (err) {
        if (goneErr(err)) { warn('mobile: chat target is gone', { status: err.status, code: err.code }); continue; }
        firstErr = firstErr || err;
      }
    }
    if (firstErr) throw firstErr;
  }

  async function onCommentCreated(event) {
    const companyId = event?.companyId;
    const issueId = event?.payload?.issueId || event?.entityId;
    if (!companyId || !issueId) return { ignored: true };
    // 話の索引に無い課題（子の課題・ほかの課題）は本体を読みに行かない
    if (!(await st.get(companyId, 'chatIssues', {}))[issueId]) return { ignored: true };
    const notify = await notifyFor(companyId);
    if (!notify) return { ignored: true };
    const replies = await serial(companyId, () => deliverReplies(companyId, notify, issueId));
    return { replies };
  }

  // ---- sync: 読み直し・起こす・失敗・状態・担当の一覧 ----
  async function syncThread(companyId, notify, issueId, out) {
    const issue = await ctx.issues.get(issueId, companyId);
    if (!issue) return;
    const comments = await ctx.issues.listComments(issueId, companyId);
    out.replies += await deliverReplies(companyId, notify, issueId, { issue, comments });
    const idx = await st.get(companyId, 'chatIssues', {});
    const e = idx[issueId];
    if (!e) return;
    const runs = await ctx.issues.summaries.getOrchestration({ issueId, companyId }).then(r => (Array.isArray(r?.runs) ? r.runs : []).filter(x => !x.issueId || x.issueId === issueId), err => { warn('mobile: chat runs could not be read', { error: errText(err) }); return null; });
    const lastMsg = ms(e.lastMessageAt);
    const agentReplies = comments.filter(c => isReply(c, issueId, issue.assigneeAgentId));
    let dirty = false;
    // 7: 発言の後の最後の実行が失敗し、その後に返事が無い
    let failed = false;
    const last = runs && [...runs].sort((a, b) => ms(b.createdAt) - ms(a.createdAt))[0];
    // 今日の秘書の話は、持ち主がアプリで書いた後の失敗だけ（見張りが起こした実行の失敗は見張りが起こし直す）
    const ownerSpoke = !e.brief || e.lastMessageId !== briefMark(issueId);
    if (ownerSpoke && last && FAILED_RUNS.has(last.status) && ms(last.createdAt) >= lastMsg && !agentReplies.some(c => ms(c.createdAt) >= ms(last.createdAt))) {
      failed = true;
      const done = new Set(e.failedRuns || []);
      if (!done.has(last.id)) {
        await sendAll(companyId, e, x => notify.postReply(x.bindingId, x.threadId, { commentId: `run-failed:${last.id}`, text: FAILED_TEXT, role: 'system' }));
        e.failedRuns = [...done, last.id].slice(-50); dirty = true; out.failed++;
      }
    }
    // 読まれるまで開けておく（アプリから始まった話・渡した返事がある時だけ。今日の秘書は見張りが開け直すので触らない）
    const repliedAt = ms(e.repliedAt);
    const answered = Number.isFinite(repliedAt) && repliedAt >= lastMsg; // 最後の持ち主の発言の後に返事を渡した
    if (!e.brief && Number.isFinite(repliedAt) && e.settled === false) {
      const read = answered && ms(e.readAt) >= repliedAt;
      const expired = now() - Math.max(Number.isFinite(lastMsg) ? lastMsg : repliedAt, repliedAt) >= READ_WAIT_MS;
      if (issue.status === 'done' && answered && !read && !expired && e.heldFor !== e.lastReplyId) {
        // 担当が返事の後に閉じた: 持ち主が読むまで開け直す。同じ返事でもう一度閉じられたら、担当の判断として閉じたままにする
        await ctx.issues.update(issueId, { status: HELD_STATUS }, companyId);
        issue.status = HELD_STATUS; e.heldFor = e.lastReplyId; dirty = true; out.held++;
      } else if (issue.status === HELD_STATUS && (read || expired)) {
        await ctx.issues.update(issueId, { status: 'done' }, companyId);
        issue.status = 'done'; e.settled = true; dirty = true; out.closed++;
      } else if (CLOSED.has(issue.status) || expired) { e.settled = true; dirty = true; }
    }
    // 2: 発言から 3 分たって、返事も担当の実行も無い時だけ 1 回起こす（実行が読めない時は起こさない）
    if (runs && !failed && !CLOSED.has(issue.status) && e.woke !== e.lastMessageId && now() - lastMsg >= WAKE_AFTER_MS
      && !agentReplies.some(c => ms(c.createdAt) >= lastMsg) && !runs.some(r => ms(r.createdAt) >= lastMsg)) {
      await ctx.issues.requestWakeup(issueId, companyId, { idempotencyKey: e.lastMessageId, reason: 'chat message has no reply' });
      e.woke = e.lastMessageId; dirty = true; out.woke++;
    }
    // 8: 話の状態と回した先
    // 返事の後に開けておく課題（in_review）も「済み」で送る（アプリが返事の後も「考えています…」を出し続けない）
    if (work && ownerSpoke) {
      // 読んだだけの done は本人の完了ではない。日次の話は依頼の後に届いた返事だけを見る。
      const stopped = failed || ['blocked', 'cancelled'].includes(issue.status);
      const running = last?.status === 'running' || issue.status === 'in_progress';
      const phase = stopped ? 'failed' : answered && (!running || e.brief) ? 'review' : running ? 'working' : null;
      if (phase) await work.progress(companyId, issueId, e.lastMessageId, phase);
    }
    const status = failed ? 'failed' : CLOSED.has(issue.status) || (!e.brief && issue.status === HELD_STATUS && answered) ? 'done' : 'waiting';
    let handedTo = null;
    if (status === 'waiting') {
      const sub = await ctx.issues.getSubtree(issueId, companyId, { includeRoot: false, includeAssignees: true }).catch(err => { warn('mobile: chat subtree could not be read', { error: errText(err) }); return null; });
      const child = (sub?.issues || []).filter(i => i.id !== issueId && i.parentId === issueId && !CLOSED.has(i.status) && i.assigneeAgentId && i.assigneeAgentId !== issue.assigneeAgentId)
        .sort((a, b) => ms(b.createdAt) - ms(a.createdAt))[0];
      handedTo = child ? (sub.assignees?.[child.assigneeAgentId]?.name || null) : null;
    }
    const key = JSON.stringify([status, handedTo]);
    if (e.statusKey !== key) {
      await sendAll(companyId, e, x => notify.putThreadStatus(x.bindingId, x.threadId, { status, handedTo }));
      e.statusKey = key; dirty = true; out.statuses++;
    }
    if (dirty) await st.set(companyId, 'chatIssues', idx);
  }

  const departmentsOf = (cfg, companyId) => { const d = cfg?.departments?.[companyId]; return Array.isArray(d) ? d : []; };
  const secretaryOf = (cfg, companyId) => (typeof cfg?.secretaryId === 'string' ? cfg.secretaryId : typeof cfg?.secretaryId?.[companyId] === 'string' ? cfg.secretaryId[companyId] : null);
  const agentView = a => ({ id: a.id, name: String(a.name ?? ''), role: String(a.title || a.role || ''), blurb: String(a.capabilities ?? '').slice(0, 200) });

  // 12: 担当の一覧（部署は設定。設定に無い担当は「その他」）と結びつけの会社の id を、結びつけごとに中身が変わった時だけ送る
  async function syncAgents(companyId, notify, out) {
    const bindings = await st.get(companyId, 'bindings', {});
    const active = Object.keys(bindings).filter(id => bindings[id].status === 'active');
    const cfg = (await configFor(companyId)) || {};
    const agents = (await ctx.agents.list({ companyId, limit: 500 })).filter(a => a && a.status !== 'terminated');
    const byId = new Map(agents.map(a => [a.id, a]));
    const placed = new Set();
    const departments = [];
    departmentsOf(cfg, companyId).forEach((d, i) => {
      const ids = Array.isArray(d?.agentIds) ? d.agentIds : [];
      const list = ids.filter(id => byId.has(id)).map(id => { placed.add(id); return agentView(byId.get(id)); });
      departments.push({ key: String(d?.key || `d${i + 1}`), name: String(d?.name || ''), agents: list });
    });
    const rest = agents.filter(a => !placed.has(a.id)).sort((a, b) => String(a.name).localeCompare(String(b.name))).map(agentView);
    if (rest.length) departments.push({ ...OTHER_DEPARTMENT, agents: rest });
    const sec = secretaryOf(cfg, companyId);
    // companyId も hash に入れる（companyId の無い形で送り済みの結びつけにも 1 回送り直す）
    const body = { departments, secretaryId: sec && byId.has(sec) ? sec : null, companyId };
    const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32);
    await serial(companyId, async () => {
      const sent = await st.get(companyId, 'chatAgents', {});
      let dirty = false;
      for (const id of Object.keys(sent)) if (!active.includes(id)) { delete sent[id]; dirty = true; }
      try {
        for (const bid of active) {
          if (sent[bid] === hash) continue;
          await notify.putAgents(bid, body);
          sent[bid] = hash; dirty = true; out.agents++;
        }
      } finally { if (dirty) await st.set(companyId, 'chatAgents', sent); }
    });
  }

  // 今日の秘書の課題を探す（0.16.1・範囲 docs/review/2026-12-08-brief-thread-paging-scope.md）。
  // 本体の一覧は題で探せず、並びも作った日の順でないので、秘書の課題を 1 回の一覧で全部（上限 BRIEF_SCAN_LIMIT 件）読んで探す
  // （12-08: 秘書の課題 352 件のうち今日の課題が先頭 100 件に無く、話が始まらなかった。offset の頁は本体の口で空になるので使わない）。
  // 全部を読むのは BRIEF_SCAN_MS ごと。間の回は前に見つけた課題を 1 件ずつ読む（毎分の sync で大きな一覧を読まない）。
  // 読み切れない（上限に達した・一覧が失敗した）時は warn を出し、読めた分と前に見つけた課題で続ける
  async function findBriefs(companyId, sec, t, isBrief) {
    const memo = await st.get(companyId, 'briefScan', null);
    const known = memo && memo.sec === sec && Array.isArray(memo.ids) ? memo.ids.filter(id => typeof id === 'string' && id) : [];
    const fresh = memo && memo.sec === sec && t - Number(memo.at) >= 0 && t - Number(memo.at) < BRIEF_SCAN_MS;
    const found = new Map();
    let scanned = false, complete = false;
    if (!fresh) {
      try {
        const got = await ctx.issues.list({ companyId, assigneeAgentId: sec, limit: BRIEF_SCAN_LIMIT });
        const list = Array.isArray(got) ? got : [];
        for (const i of list) if (isBrief(i)) found.set(i.id, i);
        complete = list.length < BRIEF_SCAN_LIMIT;
        if (!complete) warn('mobile: brief issues were not all read', { read: list.length, limit: BRIEF_SCAN_LIMIT });
        scanned = true;
      } catch (e) { warn('mobile: brief issues could not be listed', { error: errText(e) }); }
    }
    // 前に見つけた課題は 1 件ずつ読む（間の回・一覧が読めない回・上限で読み切れない回）。全部を読み切った回は、一覧に無い物を読まない
    for (const id of known) {
      if (found.has(id) || complete) continue;
      const i = await Promise.resolve().then(() => ctx.issues.get(id, companyId)).catch(() => null);
      if (isBrief(i)) found.set(i.id, i);
    }
    const ids = [...found.keys()];
    if (scanned) await st.set(companyId, 'briefScan', { sec, at: t, ids });
    else if (ids.length !== known.length || ids.some((id, n) => id !== known[n])) await st.set(companyId, 'briefScan', { ...memo, sec, ids });
    return [...found.values()];
  }

  // 今日の秘書: 秘書の担当の「今日の秘書 <日>」（作られて 24 時間の内・取り下げでない）を、会社の持ち主の active な結びつけごとに話にする。
  // 話は通知 API が key（brief:<日>:<課題の id>）で 1 つに決める（2 回目の回も同じ threadId・新しい話を作らない）。
  // 索引に入れた後は、アプリから始まった話と同じ道（出来事と sync）で秘書のコメントを返事として渡す。起こすのは見張りの仕事なので、
  // 索引の woke を最初の印にして、持ち主が話に書くまでは起こさない
  // created: 出来事（issue.created）で今できた課題。今日の秘書の課題なら、一覧を待たずにその場で話を始め、覚えた課題に足す（0.16.2）
  async function startBriefs(companyId, notify, out, created = null) {
    const cfg = (await configFor(companyId)) || {};
    const sec = secretaryOf(cfg, companyId);
    if (!sec) return;
    const t = now();
    const isBrief = i => !!i && i.assigneeAgentId === sec && i.status !== 'cancelled' && BRIEF_TITLE_RE.test(String(i.title ?? '')) && t - ms(i.createdAt) <= RECENT_MS;
    let briefs;
    if (created) {
      if (!isBrief(created)) return;
      briefs = [created];
      const memo = await st.get(companyId, 'briefScan', null);
      if (memo && memo.sec === sec && Array.isArray(memo.ids) && !memo.ids.includes(created.id)) await st.set(companyId, 'briefScan', { ...memo, ids: [...memo.ids, created.id] });
    } else briefs = await findBriefs(companyId, sec, t, isBrief);
    if (!briefs.length) return;
    await serial(companyId, async () => {
      const bindings = await st.get(companyId, 'bindings', {});
      const idx = await st.get(companyId, 'chatIssues', {});
      let dirty = false;
      try {
        for (const issue of briefs) {
          const day = BRIEF_TITLE_RE.exec(String(issue.title))[1];
          // 本人 = 課題を作った人（見張りの鍵の持ち主）。分からない課題は話にしない
          const owner = typeof issue.createdByUserId === 'string' && issue.createdByUserId ? issue.createdByUserId : null;
          if (idx[issue.id]?.brief) {
            // 0.10.6 で作った索引に本人を入れ、本人でない結びつけの話を外す
            const cur = idx[issue.id];
            const keep = (cur.threads || []).filter(x => owner && bindings[x.bindingId]?.userId === owner);
            if (cur.briefUser !== owner || keep.length !== (cur.threads || []).length) {
              cur.briefUser = owner; cur.threads = keep;
              // threads が空の時 threadsOf は上の段の bindingId / threadId に戻るので、本人の話でなければ消す
              cur.bindingId = keep[0]?.bindingId ?? null; cur.threadId = keep[0]?.threadId ?? null;
              dirty = true;
            }
          }
          if (!owner) continue;
          const targets = Object.keys(bindings).filter(id => bindings[id]?.status === 'active' && bindings[id].userId === owner);
          if (!targets.length) continue;
          const have = idx[issue.id] ? threadsOf(idx[issue.id]) : [];
          // 話を始める結びつけには、課題にある秘書の返事のうち、その日の最初の 1 件（朝の全体像）と最新の 1 件だけを渡す
          // （配った直後に溜まった返事を全部鳴らさない。朝の全体像は落とさない・0.16.2）
          let seed = null;
          for (const bid of targets) {
            if (have.some(x => x.bindingId === bid)) continue;
            if (!seed) {
              const rs = (await ctx.issues.listComments(issue.id, companyId)).filter(c => isReply(c, issue.id, sec)).sort((a, b) => ms(a.createdAt) - ms(b.createdAt));
              seed = rs.slice(1, -1).map(c => c.id).slice(-REPLIED_KEEP);
            }
            let r;
            try { r = await notify.createThread(bid, { agentId: sec, title: issue.title, key: `brief:${day}:${issue.id}` }); }
            catch (err) { warn('mobile: brief thread could not be started', { status: err?.status ?? null, code: err?.code ?? null }); continue; }
            if (typeof r?.threadId !== 'string' || !r.threadId) { warn('mobile: brief thread answer has no threadId', {}); continue; }
            const mark = briefMark(issue.id);
            const e = idx[issue.id] || (idx[issue.id] = { threadId: r.threadId, bindingId: bid, agentId: sec, threads: [], brief: true, lastMessageId: mark,
              lastMessageAt: Number.isFinite(ms(issue.createdAt)) ? iso(ms(issue.createdAt)) : iso(t), replied: [], failedRuns: [], woke: mark, statusKey: null, briefUser: owner });
            e.threads = [...(e.threads || []).filter(x => x.bindingId !== bid), { bindingId: bid, threadId: r.threadId, replied: [...seed] }];
            e.statusKey = null; // 足した話にも状態を送る
            have.push({ bindingId: bid, threadId: r.threadId });
            dirty = true; out.briefs++;
          }
        }
      } finally { if (dirty) await st.set(companyId, 'chatIssues', idx); }
    });
  }

  // 出来事 issue.created: 今日の秘書の課題ができたら、その場で話を始める（朝 8:00 の課題を、毎分の回と 5 分ごとの一覧を待たずに話にする・0.16.2）。
  // 出来事の payload に題・担当があれば、今日の秘書でない課題は本体を読まずに捨てる
  async function onIssueCreated(event) {
    const companyId = event?.companyId;
    const issueId = typeof event?.payload?.issueId === 'string' ? event.payload.issueId : event?.entityId;
    if (!companyId || !issueId) return { ignored: true };
    const p = event?.payload || {};
    if (typeof p.title === 'string' && !BRIEF_TITLE_RE.test(p.title)) return { ignored: true };
    const out = { briefs: 0 };
    const cfg = (await configFor(companyId)) || {};
    const sec = secretaryOf(cfg, companyId);
    if (!sec || (typeof p.assigneeAgentId === 'string' && p.assigneeAgentId !== sec)) return out;
    const issue = await ctx.issues.get(issueId, companyId).catch(() => null);
    if (!issue || issue.assigneeAgentId !== sec || !BRIEF_TITLE_RE.test(String(issue.title ?? ''))) return out;
    const notify = await notifyFor(companyId);
    if (!notify) return out;
    await startBriefs(companyId, notify, out, issue);
    return out;
  }

  async function sync(companyId) {
    const out = { synced: false, threads: 0, replies: 0, woke: 0, failed: 0, statuses: 0, agents: 0, briefs: 0, held: 0, closed: 0 };
    const notify = await notifyFor(companyId);
    if (!notify) return out;
    out.synced = true;
    await syncAgents(companyId, notify, out).catch(e => warn('mobile: chat agents could not be sent', { error: errText(e) }));
    await startBriefs(companyId, notify, out).catch(e => warn('mobile: brief threads could not be started', { error: errText(e) }));
    const idx = await st.get(companyId, 'chatIssues', {});
    const t = now();
    const within = Object.keys(idx).filter(id => t - ms(idx[id].lastMessageAt) <= RECENT_MS);
    // 今日の秘書の話（24 時間の内）は 20 件の枠の外で必ず読む（アプリの話が多くても秘書の語りかけを取りこぼさない）
    const recent = [...within.filter(id => idx[id].brief),
      ...within.filter(id => !idx[id].brief).sort((a, b) => ms(idx[b].lastMessageAt) - ms(idx[a].lastMessageAt)).slice(0, MAX_SYNC_THREADS)];
    // 返事の後でまだ片付いていない話（読まれるまで開けておく・7 日で閉じる）は、24 時間の窓の外でも読む（別の枠で最大 20）。
    // 古い順に読む（7 日を過ぎた話は最初の読みで片付き枠を空けるので、sync が止まっていた後でも閉じ損ねない）
    const lastOf = e => Math.max(ms(e.lastMessageAt) || 0, ms(e.repliedAt) || 0);
    const inWindow = new Set(within);
    recent.push(...Object.keys(idx).filter(id => !inWindow.has(id) && !idx[id].brief && idx[id].settled === false && Number.isFinite(ms(idx[id].repliedAt)))
      .sort((a, b) => lastOf(idx[a]) - lastOf(idx[b])).slice(0, MAX_SYNC_THREADS));
    for (const issueId of recent) {
      out.threads++;
      await serial(companyId, () => syncThread(companyId, notify, issueId, out)).catch(e => warn('mobile: chat thread could not be synced', { error: errText(e) }));
    }
    // 古い話を索引から外す（通知 API の写しが消えた後）
    await serial(companyId, async () => {
      const cur = await st.get(companyId, 'chatIssues', {});
      const old = Object.keys(cur).filter(id => !(t - ms(cur[id].lastMessageAt) <= INDEX_KEEP_MS));
      if (old.length) { for (const id of old) delete cur[id]; await st.set(companyId, 'chatIssues', cur); }
      // card と話の結び付きも、索引と同じ長さで外す
      const links = await st.get(companyId, 'cardThreads', {});
      let dirty = false;
      for (const [cardId, per] of Object.entries(links)) {
        for (const [bid, l] of Object.entries(per || {})) if (!(t - ms(l?.at) <= INDEX_KEEP_MS)) { delete per[bid]; dirty = true; }
        if (!Object.keys(per || {}).length) { delete links[cardId]; dirty = true; }
      }
      if (dirty) await st.set(companyId, 'cardThreads', links);
    }).catch(e => warn('mobile: chat state could not be written', { error: errText(e) }));
    return out;
  }

  const ensureReply = replyGuard({ serial, st, activeBindings, deliverReplies, warn });
  return { readFile:fileReader({st,ctx,notifyFor,hasThread}), poll, sync, onCommentCreated, onIssueCreated, ensureReply };
}
