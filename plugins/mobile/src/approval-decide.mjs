// アプリで押された承認・却下を本体に反映し、依頼した担当を「元の課題つきで」起こす（試験: test/mobile-approval-decide.test.mjs）。
// 本体の SDK の approvals.decide は、担当を課題なしで起こす（2026.1001.0 の plugin-host-services）。課題の無い回は課題に書き込めず、
// 承認された物が送られないまま止まる（2026-12-24 の実物）。そこで、押した人の key があれば画面と同じ口（POST /api/approvals/:id/approve）で決める。
// - 本体は、結び付いた先頭の課題つきで 1 回起こす。ただし、その課題に未完了の blocker がある・閉じている・担当が依頼した担当と違う時は動かない。却下では起こさない
// - その時だけ、押した人の名義で課題に 1 行書いて起こす（人のコメントだけは blocker があっても担当が起きる）
// - key が無い・画面の口が使えない・起こせる課題が無い時は、SDK で決めるだけにする。SDK は課題なしの回を必ず起こすので、
//   課題にも書くと同じ承認で 2 つの回が並んで動き、外への送信が 2 回になりうる（止まるより悪い）
const OPEN_TO_DECIDE = new Set(['pending', 'revision_requested']);
const CLOSED = new Set(['done', 'cancelled']);
const err = e => String(e?.message || e).slice(0, 200);
const oneLine = (v, n) => { const t = String(v || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// 頭の「[自動]」は、仕組みが書いた文の印（人の判断を集める記録は、この印の文を本人の言葉として数えない）
export function decidedComment(approval, action, note) {
  const title = oneLine(approval?.payload?.title, 200);
  const what = `${title ? `「${title}」・` : ''}承認の id: ${approval.id}`;
  const said = oneLine(note, 2000);
  return `[自動] アプリで${action === 'approve' ? '承認' : '却下'}されました（${what}）。${said ? `\n${action === 'approve' ? 'ひとこと' : '理由'}: ${said}` : ''}`;
}

export async function decideApproval({ ctx, dc = null, key = null, companyId, approvalId, action, userId, note = null, warn = () => {} }) {
  // key の口は会社を見ないので、この会社の承認かを先に確かめる
  const approval = await ctx.approvals.get(approvalId, companyId);
  if (!approval) throw new Error('approval not found');
  const viaSdk = async () => !!(await ctx.approvals.decide(approvalId, { action, actorUserId: userId, decisionNote: note || null }, companyId))?.applied;
  // もう決まっている承認は、画面の口だと 200 が返って見分けられないので、SDK に答えさせる（同じ結果なら applied: false・違えば例外）
  if (!dc || !key || !OPEN_TO_DECIDE.has(approval.status)) return { applied: await viaSdk() };

  // 読むのは決める前に済ませる（決めた後に時間切れになると、起こしだけが失われて誰もやり直さない）
  let plan = null;
  try { plan = await wakePlan({ ctx, dc, key, companyId, approval, action }); }
  catch (e) { warn('mobile: issues of an approval could not be read; using the SDK', { approvalId, error: err(e) }); }
  if (!plan) return { applied: await viaSdk() };

  let write = plan.write;
  try {
    const r = await dc.decideApproval(approvalId, action, { note }, key);
    if (r?.decidedByUserId && r.decidedByUserId !== userId) return { applied: false }; // ほぼ同時に別の人が決めた（起こしも済んでいる）
  } catch (e) {
    warn('mobile: approval could not be decided through the page route; using the SDK', { approvalId, status: e?.status ?? null });
    if (await viaSdk()) return { applied: true }; // SDK が決めた＝課題なしの回を起こした。課題には書かない
    // SDK の答えが「もう決まっている」: 画面の口の反映は済んでいて、返事だけが失敗した。5xx は本体が起こす前の失敗もあるので、課題に書いて起こす
    if (e?.status >= 500) write = true;
  }
  if (write) {
    try { await ctx.issues.createComment(plan.issueId, decidedComment(approval, action, note), companyId, { actorUserId: userId }); }
    catch (e) { warn('mobile: the issue of a decided approval could not be woken', { approvalId, issueId: plan.issueId, error: err(e) }); }
  }
  return { applied: true };
}

// 起こす課題と、課題に書く必要があるか。依頼した担当が受け持つ開いた課題が無ければ null
async function wakePlan({ ctx, dc, key, companyId, approval, action }) {
  if (!approval.requestedByAgentId) return null;
  const linked = await dc.approvalIssues(approval.id, key);
  const issue = linked.find(i => i?.id && !CLOSED.has(i.status) && i.assigneeAgentId === approval.requestedByAgentId);
  if (!issue) return null;
  if (action !== 'approve' || linked[0].id !== issue.id) return { issueId: issue.id, write: true };
  const s = await ctx.issues.summaries.getOrchestration({ issueId: issue.id, companyId });
  return { issueId: issue.id, write: (s?.relations?.[issue.id]?.blockedBy || []).some(b => b?.status !== 'done') };
}
