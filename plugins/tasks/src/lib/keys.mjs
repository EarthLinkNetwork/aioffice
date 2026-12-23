// 二重にならない鍵。DB も通信も使わない。
// plugin の表への書き込みは 1 文ずつで、文をまたぐ取引が無い。2 文以上の操作は、同じ操作をもう 1 回送っても二重にならない鍵で作る:
//   - 画面・スマホアプリ・秘書の操作: 操作の id（opId。送る側が 1 回の操作に 1 つ作る）。表 ops の (user_id, op_id) が一意
//   - その操作で作る行の id: opId から決まる（同じ操作をやり直すと同じ id になり、2 回目の INSERT は当たって何もしない）
//   - 繰り返しの次の回: 元のタスクの id + 回の日付（items の一意の索引）
//   - AI の担当に渡す課題: タスクの id（開いている handoffs は 1 つまで）
//   - 添付の切れ: 添付の id + 切れの番号（file_chunks の主 key）
//   - お知らせ: お知らせの id + 回（reminder_fires の主 key）
import { ID_RE } from './shape.mjs';
import { isDate } from './dates.mjs';

export const isOpId = v => typeof v === 'string' && ID_RE.test(v);
// opId から、その操作の n 番目の行の id を作る材料。worker が sha256 に掛け、idFromHash で id にする
// 人の id を混ぜるので、別の人が同じ opId を送っても同じ id にならない
export const idSeed = (userId, opId, n, what = 'row') => `tasks|${what}|${userId}|${opId}|${n}`;
export const idFromHash = hex => { const h = String(hex).toLowerCase(); if (!/^[0-9a-f]{32,}$/.test(h)) throw new Error('tasks keys: a hex hash is needed'); return h.slice(0, 32); };
// hash: 文字 → 16 進の文字（worker は node:crypto の sha256 を渡す）
export const rowId = (hash, userId, opId, n, what) => idFromHash(hash(idSeed(userId, opId, n, what)));

// 繰り返しの次の回の鍵（元の id は最初の 1 件。次の回も同じ元を持つ）
export function recurKey(task, date) {
  if (!isDate(date)) throw new Error('tasks keys: a date is needed');
  return { recurOriginId: task.recurOriginId || task.id, recurDate: date };
}
export const chunkKey = (fileId, seq) => `${fileId}:${seq}`;
export const fireKey = (reminderId, occurrence = '') => `${reminderId}|${occurrence}`;
// 人の受け皿の id（人ごとに 1 つ。何回作ろうとしても同じ id）
export const inboxSeed = userId => `tasks|inbox|${userId}`;
// 語りかけの課題の鍵（会社・人・日ごとに 1 つ）
export const talkKey = (companyId, userId, day) => `${companyId}|${userId}|${day}`;
