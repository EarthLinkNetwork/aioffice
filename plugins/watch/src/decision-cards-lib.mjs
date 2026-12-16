export const isNotice = c => !!c && (/^通知[:：]/.test(c.title || '') || ((c.options || []).length === 1 && c.options[0]?.id === 'read'));
export const cardsOfIssue = (open = [], issueId) => open.filter(c => c && c.status === 'open' && issueId && c.originIssueId === issueId && !isNotice(c));
