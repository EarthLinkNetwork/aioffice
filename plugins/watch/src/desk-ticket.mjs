export const TKT_RE = /^TKT-[A-Za-z0-9-]{1,40}$/;
// 返信しないで片付いたチケットの状態
export const DONE_STATUSES = Object.freeze(['spam', 'closed', 'resolved']);
// 承認の payload のチケットの番号: ticketId（あれば）か、to の最初の語（「TKT-1234 <アドレス>」）。部分一致では見ない
export const ticketOfPayload = p => { const id = String(p?.ticketId || String(p?.to || '').trim().split(/\s+/)[0] || ''); return TKT_RE.test(id) ? id : null; };
const cut = (s, n = 200) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
export function summarize(detail) {
  const t = detail?.ticket || {};
  const msgs = Array.isArray(detail?.messages) ? detail.messages : [];
  const last = role => [...msgs].reverse().find(m => m.role === role);
  const cust = last('user'), reply = last('agent');
  const customerSeq = Number(t.customerSeq ?? 0), repliedCustomerSeq = Number(t.repliedCustomerSeq ?? 0);
  return {
    ticketId: t.ticketId ?? null, status: t.status ?? null, subject: cut(t.subject, 120), email: t.email ?? null,
    customerSeq, repliedCustomerSeq, dismissedCustomerSeq: Number(t.dismissedCustomerSeq ?? 0),
    // お客さまの最後の発言まで返信済みか（desk の repliedCustomerSeq は、その番号の発言まで返信を送ったことを表す）
    replied: customerSeq > 0 && repliedCustomerSeq >= customerSeq,
    // 片付いているか: 返信済み・desk の画面で「返信不要」にした（dismissedCustomerSeq がお客さまの最後の発言まで）・チケットが閉じた
    handled: (customerSeq > 0 && (repliedCustomerSeq >= customerSeq || Number(t.dismissedCustomerSeq ?? 0) >= customerSeq)) || DONE_STATUSES.includes(t.status),
    lastCustomer: cust ? { at: cust.createdAt ?? null, text: cut(cust.contentTranslatedJa || cust.content) } : null,
    lastReply: reply ? { at: reply.createdAt ?? null, text: cut(reply.content) } : null,
  };
}
