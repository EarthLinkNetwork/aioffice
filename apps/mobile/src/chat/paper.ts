import type { DailyTimes } from '../notify/client';

export type DeadlineFilter = 'all' | 'late' | 'today' | 'dated';
export type PaperTask = {
  title: string;
  source: string | null;
  kind: 'late' | 'today' | 'future' | 'none';
  due: string;
};

export function editionDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const date = new Date(value + 'T00:00:00Z');
  if (isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return value;
  return match[1] + '年' + Number(match[2]) + '月' + Number(match[3]) + '日（' + '日月火水木金土'[date.getUTCDay()] + '）';
}

// 配信側が付ける定型の末尾のみ。本文中の日付や括弧、同じ件名の別の行はそのまま残す。
const carried = /（((?:[1-9]|1[0-2])\/(?:[1-9]|[12]\d|3[01])) の号から）$/;
const deadline = /（(?:期限きょう|あと ([1-7]) 日|期限 ((?:[1-9]|1[0-2])\/(?:[1-9]|[12]\d|3[01]))( を過ぎた)?)）$/;
export function splitTask(text: string): PaperTask {
  const previous = carried.exec(text);
  const source = previous?.index ? previous[1] : null;
  const subject = previous?.index ? text.slice(0, previous.index) : text;
  const match = deadline.exec(subject);
  if (!match?.index) return { title: subject, source, kind: 'none', due: '期限なし' };
  const row = { title: subject.slice(0, match.index), source };
  if (match[1]) return { ...row, kind: 'future', due: 'あと ' + match[1] + ' 日' };
  if (match[3]) return { ...row, kind: 'late', due: match[2] + ' 期限超過' };
  if (match[2]) return { ...row, kind: 'future', due: '期限 ' + match[2] };
  return { ...row, kind: 'today', due: '今日まで' };
}

export function filterTasks(tasks: PaperTask[], filter: DeadlineFilter) {
  const rows = tasks.map((task, index) => ({ ...task, index }));
  if (filter === 'all') return rows;
  return rows.filter(row => filter === 'dated' ? row.kind !== 'none' : row.kind === filter);
}

export function makePaper(d: DailyTimes) {
  const rows = d.today.map(splitTask);
  const notice = d.news[0] === '取り込み途中です。未確認のメールがあります。' ? d.news[0] : null;
  return {
    fresh: rows.filter(x => !x.source),
    carried: rows.filter(x => x.source),
    dated: rows.filter(x => x.kind !== 'none').length,
    events: d.events,
    notice,
    news: notice ? d.news.slice(1) : d.news,
  };
}
