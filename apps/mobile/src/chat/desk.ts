import type { ChatMessage, Routine, RuleItem } from '../notify/client';
import type { TItem, MainDoc } from '../tasks/logic';

export function groupToday(t: Pick<MainDoc['today'], 'due' | 'mine' | 'doing'>, me: string) {
  const unique = new Map<string, TItem>();
  for (const x of [...t.due, ...t.doing, ...t.mine]) {
    if (
      x.kind !== 'task' ||
      x.archived ||
      x.status === 'done' ||
      x.status === 'cancelled' ||
      (x.assigneeUserId && x.assigneeUserId !== me) ||
      (!x.assigneeUserId && x.role !== 'owner')
    )
      continue;
    if (!unique.has(x.id)) unique.set(x.id, x);
  }
  const groups: Record<string, TItem[]> = {
    '返事・確認待ち': [],
    自分のタスク: [],
    依頼手続き中: [],
    担当に依頼中: [],
  };
  for (const x of unique.values()) {
    const key =
      x.handoff?.state === 'claimed'
        ? '依頼手続き中'
        : x.handoff?.state === 'open'
          ? '担当に依頼中'
          : x.status === 'waiting'
            ? '返事・確認待ち'
            : '自分のタスク';
    groups[key].push(x);
  }
  return Object.entries(groups)
    .filter(([, items]) => items.length)
    .map(([title, items]) => ({ title, items }));
}
export function schedule(d: number, time: string) {
  if (!Number.isInteger(d) || d < 0 || d > 6 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const [h, m] = time.split(':').map(Number);
  return [m, h, '*', '*', d].join(' ');
}
// 本文は常に元のまま保持。発言中の明示的な見出し、チェックリストのみ構造化する。
export function brief(m: ChatMessage) {
  if (m.role !== 'agent' || !m.text.trim()) return null;
  const text = m.text.trim(),
    lines = text.split(/\r?\n/);
  const steps = lines.flatMap((s) => {
    const a = s.match(/^\s*[-*] \[([xX ])\]\s+(.+)/);
    return a ? [{ done: a[1] !== ' ', label: a[2] }] : [];
  });
  const proposal = text.match(/^提案[：:][ \t]*([^\n]+)/m)?.[1]?.trim() || '';
  const heading = text.match(/^(?:#{1,3}\s+|(?:資料|メモ|報告|下書き)[：:][ \t]*)([^\n]+)/m)?.[1]?.trim();
  const title = (heading || lines[0]).slice(0, 80);
  return {
    steps,
    proposal,
    title,
    material: !!heading || steps.length > 0 || lines.length >= 3 || text.length >= 120,
  };
}
export function references(messages: ChatMessage[]) {
  return Array.from(new Map(messages.filter((m) => brief(m)?.material).map((m) => [m.id, m])).values()).sort(
    (a, b) => b.at.localeCompare(a.at),
  );
}
export function parentOf(m: ChatMessage, items: TItem[]) {
  if (m.role !== 'agent') return;
  const id = m.text.match(/^親タスクID[：:][ \t]*([\w-]+)[ \t]*$/m)?.[1];
  return id ? items.find((x) => x.id === id && x.kind === 'task' && !x.archived) : undefined;
}

export function paper(text: string) {
  const rows: [string, string][] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || /^親タスクID[：:][ \t]*[\w-]+[ \t]*$/.test(line)) continue;
    const heading = line.match(/^#{1,3}\s+(.+)/),
      step = line.match(/^\s*[-*] \[([xX ])\]\s+(.+)/);
    if (heading) rows.push(['heading', heading[1]]);
    else if (step) rows.push([step[1] === ' ' ? 'todo' : 'done', step[2]]);
    else rows.push(['text', line]);
  }
  return rows;
}

export function weeklyMatch(items: RuleItem[], pending: string[], agent: string, key: string) {
  const rows = items.filter(
    (x): x is Routine =>
      x.type === 'routine' && x.agentId === agent && x.title.endsWith(' [office-' + key + ']'),
  );
  if (rows.length > 1) return 'ambiguous' as const;
  const row = rows[0];
  if (row && (pending.includes(row.id) || row.revisionId?.startsWith('pending-'))) return 'pending' as const;
  return row;
}

export function originatingRequest(messages: ChatMessage[], report?: ChatMessage) {
  const pos = messages.findIndex((x) => x.id === report?.id);
  if (pos < 1) return;
  return messages
    .slice(0, pos)
    .reverse()
    .find((x) => x.role === 'me');
}
