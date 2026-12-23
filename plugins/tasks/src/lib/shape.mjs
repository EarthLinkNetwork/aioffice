// 値の形と上限。DB も通信も使わない。表の CHECK と同じ決まりを、書く口が先に確かめて理由を返すために持つ。
import { isDate, isTime, toMs } from './dates.mjs';
import { isUserId } from './guard.mjs';

export const KINDS = Object.freeze(['task', 'event']);
// 状態: 未着手・進行中・待ち・完了・取りやめ
export const STATUSES = Object.freeze(['todo', 'doing', 'waiting', 'done', 'cancelled']);
export const OPEN_STATUSES = Object.freeze(['todo', 'doing', 'waiting']);
export const KANBAN_COLUMNS = Object.freeze(['todo', 'doing', 'waiting', 'done']);
export const PRIORITIES = Object.freeze(['high', 'medium', 'low']);
export const RECUR_FREQS = Object.freeze(['daily', 'weekly', 'monthly']);
// 取りやめか。表の行（status）と口の答えの予定（cancelled の印）のどちらでも読める
export const isCancelled = i => !!i && (i.status === 'cancelled' || i.cancelled === true);
// 口の答えの状態の欄。予定は状態も優先度も持たない（仕様 2 の 3: 取りやめだけ）ので、取りやめの印だけを出す。
// 表は予定の行にも既定の todo・medium を持つ（migration は変えない）が、答えには出さない
export const stateFields = i => (i.kind === 'event' ? { cancelled: isCancelled(i) } : { status: i.status, priority: i.priority });
export const SHARE_ROLES = Object.freeze(['view', 'edit']);
export const VIAS = Object.freeze(['screen', 'secretary', 'bridge', 'system']);
export const NOTE_KINDS = Object.freeze(['answer', 'suggestion', 'ai_hint', 'result']);
// 提案の中身（payload）に、取り入れるとタスクが変わる物があるか（assist.mjs の suggestionPlan と同じ 3 つ）。
// 無い提案（{}・null・空の patch・空の children）は、画面で「取り入れる」を出さず「わかった」だけにする
const PATCH_FIELDS = Object.freeze(['title', 'note', 'priority', 'recur', 'startDate', 'dueDate', 'dueTime', 'startsAt', 'endsAt', 'allDay', 'location']);
export function suggestionHasChange(payload) {
  const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const patch = p.patch && typeof p.patch === 'object' ? p.patch : {};
  return PATCH_FIELDS.some(k => Object.hasOwn(patch, k)) || (Array.isArray(p.children) && p.children.length > 0) || Object.hasOwn(p, 'assigneeUserId');
}

export const LIMITS = Object.freeze({
  maxDepth: 12, // プロジェクトの直下が 1 段目
  titleMax: 300,
  noteMax: 20000,
  commentMax: 10000,
  locationMax: 300,
  nameMax: 200,
  labelMax: 60,
  treeMax: 200, // まとめて登録の 1 回の件数
  bulkMax: 200, // まとめて変えるの 1 回の件数
  pageMax: 500, // 一覧の 1 ページ
  projectItemsChecked: 5000, // 1 つのプロジェクトで確かめる件数（受け入れる限界）
  fileMaxBytes: 10 * 1024 * 1024,
  userQuotaBytes: 1024 * 1024 * 1024,
  chunkBytes: 700000, // 1 切れ（base64 にすると 933,336 字。本体の 1 回 1MB の内）
  chunkStaleMs: 24 * 60 * 60 * 1000, // 途中で止まった添付を片付けるまで
  remindBeforeMaxMin: 7 * 24 * 60,
  confirmTtlMs: 24 * 60 * 60 * 1000,
});
export const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const isId = v => typeof v === 'string' && ID_RE.test(v);
export const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const bad = (field, reason) => ({ ok: false, status: 400, code: 'bad_input', field, reason });
const str = v => (typeof v === 'string' ? v : null);
const has = (o, k) => Object.hasOwn(o, k);

// 添付の切れの数
export const chunkCount = size => Math.ceil(size / LIMITS.chunkBytes);
// 添付を足せるか（1 つ 10MB・1 人 1GB）
export function checkFile({ size, usedBytes }) {
  if (!Number.isInteger(size) || size < 1) return bad('size', 'size must be a positive whole number');
  if (size > LIMITS.fileMaxBytes) return { ok: false, status: 413, code: 'file_too_large', reason: 'one file is at most 10MB', max: LIMITS.fileMaxBytes };
  if ((usedBytes || 0) + size > LIMITS.userQuotaBytes) return { ok: false, status: 413, code: 'quota_exceeded', reason: 'one person can keep at most 1GB', max: LIMITS.userQuotaBytes, used: usedBytes || 0 };
  return { ok: true, chunks: chunkCount(size) };
}
// 切れの番号と大きさ（最後の切れだけ短い）
export function checkChunk({ size, seq, bytes }) {
  const total = chunkCount(size);
  if (!Number.isInteger(seq) || seq < 0 || seq >= total) return bad('seq', 'no such chunk');
  const want = seq === total - 1 ? size - LIMITS.chunkBytes * (total - 1) : LIMITS.chunkBytes;
  return bytes === want ? { ok: true, total } : bad('bytes', `chunk ${seq} must be ${want} bytes`);
}
// URL の添付は http と https だけ
export const isHttpUrl = v => typeof v === 'string' && v.length <= 2000 && /^https?:\/\/[^\s<>"']+$/i.test(v);

// 繰り返しの決まり（無しは null）
export function checkRecur(v) {
  if (v == null) return { ok: true, value: null };
  if (typeof v !== 'object' || !RECUR_FREQS.includes(v.freq)) return bad('recur', 'freq must be daily, weekly or monthly');
  const every = v.every == null ? 1 : v.every;
  if (!Number.isInteger(every) || every < 1 || every > 99) return bad('recur', 'every must be 1 to 99');
  if (v.until != null && !isDate(v.until)) return bad('recur', 'until must be a date');
  return { ok: true, value: { freq: v.freq, every, until: v.until ?? null } };
}

// タスク・予定の入力（足す時は create: true で題を必須にする）。通った値だけを value に入れる（知らない欄は捨てる）
export function checkItemInput(input, { kind = 'task', create = false } = {}) {
  if (!input || typeof input !== 'object') return bad('body', 'an object is needed');
  if (!KINDS.includes(kind)) return bad('kind', 'kind must be task or event');
  const v = {};
  if (create || has(input, 'title')) {
    const t = str(input.title)?.trim();
    if (!t) return bad('title', 'a title is needed');
    if (t.length > LIMITS.titleMax) return bad('title', 'the title is too long');
    v.title = t;
  }
  if (has(input, 'note')) { const n = str(input.note); if (n == null || n.length > LIMITS.noteMax) return bad('note', 'the note is too long'); v.note = n; }
  if (has(input, 'priority')) { if (!PRIORITIES.includes(input.priority)) return bad('priority', 'priority must be high, medium or low'); v.priority = input.priority; }
  if (has(input, 'recur')) { const r = checkRecur(input.recur); if (!r.ok) return r; v.recur = r.value; }
  if (kind === 'task') {
    if (has(input, 'status')) { if (!STATUSES.includes(input.status)) return bad('status', 'unknown status'); v.status = input.status; }
    for (const k of ['startDate', 'dueDate']) if (has(input, k)) { if (input[k] != null && !isDate(input[k])) return bad(k, 'a date like 2026-01-31 is needed'); v[k] = input[k] ?? null; }
    if (has(input, 'dueTime')) { if (input.dueTime != null && !isTime(input.dueTime)) return bad('dueTime', 'a time like 14:30 is needed'); v.dueTime = input.dueTime ?? null; }
    if (v.dueTime && has(v, 'dueDate') && v.dueDate == null) return bad('dueTime', 'a time needs a date');
    if (has(input, 'assigneeUserId')) { if (input.assigneeUserId != null && !isUserId(input.assigneeUserId)) return bad('assigneeUserId', 'unknown person'); v.assigneeUserId = input.assigneeUserId ?? null; }
    for (const k of ['startsAt', 'endsAt', 'allDay', 'location']) if (has(input, k)) return bad(k, 'only an event has this');
  }
  if (kind === 'event') {
    if (has(input, 'status')) { if (input.status !== 'todo' && input.status !== 'cancelled') return bad('status', 'an event can only be cancelled'); v.status = input.status; }
    for (const k of ['startsAt', 'endsAt']) if (has(input, k)) { const m = input[k] == null ? null : toMs(input[k]); if (input[k] != null && m == null) return bad(k, 'a date and time is needed'); v[k] = m == null ? null : new Date(m).toISOString(); }
    if (create && !v.startsAt) return bad('startsAt', 'an event needs a start');
    if (has(v, 'startsAt') && v.startsAt == null) return bad('startsAt', 'an event needs a start');
    if (v.startsAt && v.endsAt && Date.parse(v.endsAt) < Date.parse(v.startsAt)) return bad('endsAt', 'the end is before the start');
    if (has(input, 'allDay')) { if (typeof input.allDay !== 'boolean') return bad('allDay', 'true or false'); v.allDay = input.allDay; }
    if (has(input, 'location')) { const l = str(input.location); if (l == null || l.length > LIMITS.locationMax) return bad('location', 'the place is too long'); v.location = l; }
    for (const k of ['startDate', 'dueDate', 'dueTime', 'assigneeUserId']) if (has(input, k)) return bad(k, 'an event does not have this');
  }
  return { ok: true, value: v };
}

// 名前と色（プロジェクト・ラベル）
export function checkNameColor(input, { max = LIMITS.nameMax, create = false } = {}) {
  const v = {};
  if (create || has(input || {}, 'name')) { const n = str(input?.name)?.trim(); if (!n) return bad('name', 'a name is needed'); if (n.length > max) return bad('name', 'the name is too long'); v.name = n; }
  if (has(input || {}, 'color')) { const c = input.color ?? ''; if (c !== '' && !COLOR_RE.test(c)) return bad('color', 'a color like #1a2b3c is needed'); v.color = c; }
  return { ok: true, value: v };
}
