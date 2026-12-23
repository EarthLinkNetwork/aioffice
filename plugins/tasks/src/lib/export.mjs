// 書き出し（CSV）。DB も通信も使わない。
// 中身は守りの条件（lib/guard.mjs）を通った物だけ。画面が口からページごとに読んで、ここで 1 つにする（plugin の口は 1 回 1MB まで）。
import { jstDate, jstTime } from './dates.mjs';
import { isCancelled } from './shape.mjs';

// 列（key は行の欄・label は辞書の key。見出しの文言は画面が辞書から引いて渡す）
export const CSV_COLUMNS = Object.freeze(['project', 'path', 'kind', 'title', 'status', 'priority', 'startDate', 'dueDate', 'dueTime', 'startsAt', 'endsAt', 'assignee', 'labels', 'progress', 'note']);

// 1 つの升。" と改行と , を含む升は " で囲む。表計算ソフトが式として読む頭の字（= + - @ タブ 改行）には ' を付ける
export function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvLine = cells => cells.map(csvCell).join(',');

// 物の並びを書き出しの行に。ctx: { projectName(id), nameOf(userId), labelOf(id), pathOf(item)（上の親の題の並び）, progressOf(item) }
export function exportRows(items, ctx = {}) {
  const name = (f, v) => (typeof f === 'function' ? f(v) : null) ?? '';
  return (items || []).map(i => {
    const p = typeof ctx.progressOf === 'function' ? ctx.progressOf(i) : null;
    const at = v => (v ? `${jstDate(v)} ${jstTime(v)}` : '');
    return {
      project: name(ctx.projectName, i.projectId),
      path: (typeof ctx.pathOf === 'function' ? ctx.pathOf(i) : []).join(' > '),
      kind: i.kind, title: i.title, status: i.kind === 'event' ? (isCancelled(i) ? 'cancelled' : '') : i.status, priority: i.kind === 'event' ? '' : i.priority ?? '',
      startDate: i.startDate ?? '', dueDate: i.dueDate ?? '', dueTime: i.dueTime ?? '',
      startsAt: at(i.startsAt), endsAt: at(i.endsAt),
      assignee: i.assigneeUserId ? name(ctx.nameOf, i.assigneeUserId) : '',
      labels: (i.labelIds || []).map(l => name(ctx.labelOf, l)).filter(Boolean).join(' / '),
      progress: p && p.bar ? `${p.done}/${p.total} (${p.percent}%)` : '',
      note: i.note ?? '',
    };
  });
}
// CSV の文字にする。headers: 列の key → 見出し。頭に BOM を付ける（表計算ソフトが文字の種類を読み違えない）
export function toCsv(rows, { columns = CSV_COLUMNS, headers = {}, bom = true } = {}) {
  const lines = [csvLine(columns.map(c => headers[c] ?? c)), ...(rows || []).map(r => csvLine(columns.map(c => r[c])))];
  return (bom ? '﻿' : '') + lines.join('\r\n') + '\r\n';
}
// ページごとに読んだ行を 1 つにする（同じ id が 2 回来ても 1 行）
export function mergePages(pages) {
  const seen = new Set(); const out = [];
  for (const page of pages || []) for (const item of page?.items || []) { if (seen.has(item.id)) continue; seen.add(item.id); out.push(item); }
  return out;
}
