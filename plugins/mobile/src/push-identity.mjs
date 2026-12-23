// 返事を保存すると通知 API が鳴らす。カードの発生元が同じ発言なら、会話を先に送り、
// 受信箱にはその結びつけだけ無音で残す。課題の題・本文や時刻だけでは照合しない。
export function replyGuard({ serial, st, activeBindings, deliverReplies, warn }) {
  return (companyId, notify, issueId, bindingId, commentId) => serial(companyId, async () => {
    const getEntry = async () => (await st.get(companyId, 'chatIssues', {}))[issueId];
    const target = entry => entry?.threads?.length
      ? entry.threads.find(t => t.bindingId === bindingId)
      : entry?.bindingId === bindingId ? entry : null;
    const entry = await getEntry();
    const thread = target(entry);
    if (!thread?.threadId || !(await activeBindings(companyId, entry)).has(bindingId)) return false;
    if (thread.replied?.includes(commentId)) return true;
    // chat の通常の送信処理と同じ直列化・権限・発言者の検査を通す。
    return (await deliverReplies(companyId, notify, issueId, { only: { bindingId, commentId } })) > 0;
  }).catch(() => {
    // 会話を届けられなければ受信箱の通知は止めない。
    warn('mobile: chat delivery unconfirmed, keeping inbox push');
    return false;
  });
}

// 秘書の見張り用。本人の現行の結びつけに push 付きで渡せた判断のうち、
// 問い合わせた ID だけを返す。本文・別の人の宛先・保留中の ID は返さない。
export async function decisionPushStatus(ctx, { companyId, actor, body }, canReceive) {
  const user = actor?.actorType === 'user' && actor.userId;
  if (!companyId || !user || user !== body?.owner) return { status: 403, body: { ok: false } };
  if (!Array.isArray(body.ids) || body.ids.some(id => typeof id !== 'string' || !id)) return { status: 400, body: { ok: false } };
  const read = stateKey => ctx.state.get({ scopeKind: 'company', scopeId: companyId, namespace: 'mobile', stateKey });
  const [bindings, sent] = await Promise.all([read('bindings'), read('sent')]);
  const mine = Object.keys(bindings || {}).filter(b => bindings[b]?.status === 'active' && bindings[b].userId === user);
  const ids = body.ids.filter(id => {
    const card = sent?.['decision:' + companyId + ':' + id];
    return mine.length > 0 && mine.every(b => card?.recipients?.[b] && card.pushedTo?.includes(b));
  });
  // 未同期で、本人に判断を届けられる時だけ次の巡回まで待てる。既に無音で置いたカードは待たない。
  const unsent = body.ids.filter(id => !sent?.['decision:' + companyId + ':' + id]);
  const pending = unsent.length && mine.length && await canReceive(companyId, user) ? unsent : [];
  return { status: 200, body: { ok: true, ids, pending } };
}
