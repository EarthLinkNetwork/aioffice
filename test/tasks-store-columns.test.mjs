// 予定とタスク: 書く層（src/store.mjs）の文の中の、修飾の無い列名のあいまいを見つける。
// 本体の SQL の検査の写し（host-plugin-sql.mjs）は表の名前と文の種類だけを見るので、列のあいまいは本物の DB でしか出ない
// （0.1.0 の「しまう」: UPDATE items i … FROM projects p の SET archived_at = COALESCE(archived_at, …) を DB が断り、500 になった）。
// ここでは移行の file から表ごとの列を読み、文に出る 2 つ以上の表に共通の列名が、修飾（x.列）なしで使われていないかを調べる。
// SET の左辺・INSERT の列の並び・ON CONFLICT の列・VALUES の別名の列・AS の別名は、列を指す読みではないので外す。
// 本物の Postgres で全部の文を流す確かめは ops/test/tasks-store-pg.e2e.mjs（手元に Postgres がある時に流す）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStore } from '../plugins/tasks/src/store.mjs';
import { NS, CALLS } from './tasks-store-calls.mjs';

const MIGRATION = readFileSync(new URL('../plugins/tasks/migrations/001_init.sql', import.meta.url), 'utf8');
const stripStrings = s => s.replace(/'([^']|'')*'/g, "''").replace(/--.*$/gm, '');

// 表 → 列の名前の集まり（CREATE TABLE の括弧の中の、制約でない行の頭の名前）
export function tableColumns(sql) {
  const out = new Map();
  const text = stripStrings(sql);
  const re = /CREATE TABLE IF NOT EXISTS\s+\w+\.(\w+)\s*\(/gi;
  let m;
  while ((m = re.exec(text))) {
    let depth = 1; let i = re.lastIndex; let part = ''; const parts = [];
    for (; i < text.length && depth > 0; i++) {
      const c = text[i];
      if (c === '(') depth++;
      if (c === ')') { depth--; if (depth === 0) break; }
      if (c === ',' && depth === 1) { parts.push(part); part = ''; continue; }
      part += c;
    }
    parts.push(part);
    const cols = new Set();
    for (const p of parts) {
      const w = p.trim().match(/^([a-z_][a-z0-9_]*)\s+/i);
      if (w && !/^(CHECK|UNIQUE|PRIMARY|FOREIGN|CONSTRAINT|EXCLUDE)$/i.test(w[1])) cols.add(w[1].toLowerCase());
    }
    out.set(m[1].toLowerCase(), cols);
  }
  return out;
}

// 括弧の深さ 0 の位置で、start から次の語（stops のどれか）までを区切る
function untilTopLevel(text, start, stops) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') { if (depth === 0) return i; depth--; }
    else if (depth === 0) for (const s of stops) if (text.slice(i, i + s.length).toUpperCase() === s && /\W/.test(text[i - 1] ?? ' ') && /\W/.test(text[i + s.length] ?? ' ')) return i;
  }
  return text.length;
}

// 列を指す読みでない所を消した文
export function readsOf(sql) {
  let t = stripStrings(sql);
  // SET の左辺（UPDATE … SET と ON CONFLICT … DO UPDATE SET）: 深さ 0 の , で区切り、頭の「列 =」を消す
  for (let at = t.search(/\bSET\b/i); at >= 0; at = t.slice(at + 3).search(/\bSET\b/i) >= 0 ? at + 3 + t.slice(at + 3).search(/\bSET\b/i) : -1) {
    const from = at + 3;
    const end = untilTopLevel(t, from, ['FROM', 'WHERE', 'RETURNING']);
    const body = t.slice(from, end);
    let depth = 0; let last = 0; const pieces = [];
    for (let i = 0; i < body.length; i++) { const c = body[i]; if (c === '(') depth++; if (c === ')') depth--; if (c === ',' && depth === 0) { pieces.push(body.slice(last, i)); last = i + 1; } }
    pieces.push(body.slice(last));
    const rhs = pieces.map(p => p.replace(/^\s*[a-z_][a-z0-9_]*\s*=/i, ' ')).join(',');
    t = t.slice(0, from) + rhs + t.slice(end);
  }
  return t
    .replace(/\bINSERT INTO\s+[\w.]+\s*\([^)]*\)/gi, 'INSERT INTO x ')
    .replace(/\bON CONFLICT\s*\([^)]*\)/gi, 'ON CONFLICT ')
    .replace(/\bAS\s+\w+\s*\([^)]*\)/gi, 'AS v ')
    .replace(/\bAS\s+[a-z_][a-z0-9_]*/gi, ' ')
    .replace(/::\s*[a-z_][a-z0-9_]*(\[\])?/gi, ' ')
    .replace(/\$\d+/g, ' ');
}

// 文に出る表（ns.表）と、2 つ以上の表に共通の列のうち、修飾なしで読まれている物
export function ambiguousColumns(sql, columns, ns = NS) {
  const tables = [...new Set([...sql.matchAll(new RegExp(`\\b${ns}\\.(\\w+)`, 'g'))].map(m => m[1].toLowerCase()))].filter(t => columns.has(t));
  if (tables.length < 2) return [];
  const seen = new Map();
  for (const t of tables) for (const c of columns.get(t)) seen.set(c, (seen.get(c) || 0) + 1);
  const shared = new Set([...seen].filter(([, n]) => n >= 2).map(([c]) => c));
  const text = readsOf(sql).replace(new RegExp(`\\b${ns}\\.\\w+`, 'g'), ' ');
  const out = new Set();
  for (const m of text.matchAll(/(?<![\w.])([a-z_][a-z0-9_]*)(?![\w.(])/gi)) if (shared.has(m[1].toLowerCase())) out.add(m[1].toLowerCase());
  return [...out];
}

const recordingDb = () => {
  const log = [];
  return { log, namespace: NS, async query(sql) { log.push(sql); return []; }, async execute(sql) { log.push(sql); return { rowCount: 1 }; } };
};

test('移行の file から表ごとの列を読める（両方の表にある archived_at・updated_at を含む）', () => {
  const cols = tableColumns(MIGRATION);
  for (const t of ['projects', 'project_shares', 'items', 'labels', 'item_labels', 'item_comments', 'item_files', 'file_chunks', 'item_events', 'item_notes', 'reminders', 'reminder_fires', 'saved_filters', 'handoffs', 'ops', 'confirms', 'talk_owners', 'tick_state']) assert.ok(cols.has(t), t);
  for (const c of ['archived_at', 'updated_at', 'created_at', 'owner_user_id']) assert.ok(cols.get('projects').has(c), c);
  for (const c of ['archived_at', 'updated_at', 'status', 'due_date', 'completed_at']) assert.ok(cols.get('items').has(c), c);
  assert.ok(!cols.get('items').has('check'), '制約の行は列でない');
});

test('検査の力: 0.1.0 の「しまう」の文（修飾の無い archived_at）を見つける・修飾した文と SET の左辺は通す', () => {
  const cols = tableColumns(MIGRATION);
  const bad = `UPDATE ${NS}.items i SET archived_at = COALESCE(archived_at, now()), updated_by = $1, updated_at = now() FROM ${NS}.projects p WHERE p.id = i.project_id AND i.id = $4`;
  assert.deepEqual(ambiguousColumns(bad, cols), ['archived_at']);
  const good = `UPDATE ${NS}.items i SET archived_at = COALESCE(i.archived_at, now()), updated_by = $1, updated_at = now() FROM ${NS}.projects p WHERE p.id = i.project_id AND i.id = $4`;
  assert.deepEqual(ambiguousColumns(good, cols), []);
  // WHERE の中の修飾の無い共通の列も見つける
  assert.deepEqual(ambiguousColumns(`SELECT i.id FROM ${NS}.items i JOIN ${NS}.projects p ON p.id = i.project_id WHERE updated_at > $1`, cols), ['updated_at']);
  // 表が 1 つの文は、修飾が無くてもあいまいでない
  assert.deepEqual(ambiguousColumns(`UPDATE ${NS}.labels SET archived_at = COALESCE(archived_at, now()) WHERE id = $1`, cols), []);
});

test('store: 2 つ以上の表を読む全部の文に、修飾の無い共通の列が無い', async () => {
  const cols = tableColumns(MIGRATION);
  let multi = 0;
  for (const [name, call] of CALLS) {
    const db = recordingDb();
    await call(createStore(db));
    for (const sql of db.log) {
      const tables = new Set([...sql.matchAll(new RegExp(`\\b${NS}\\.(\\w+)`, 'g'))].map(m => m[1]));
      if (tables.size >= 2) multi++;
      assert.deepEqual(ambiguousColumns(sql, cols), [], `${name}: ${sql}`);
    }
  }
  assert.ok(multi >= 40, `2 つ以上の表を読む文を数えた（${multi}）`);
});
