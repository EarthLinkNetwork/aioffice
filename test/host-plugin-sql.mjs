// 本体（@paperclipai/server 2026.1001.0）の plugin の表の SQL の検査を写す（試験用。services/plugin-database.js の
// derivePluginDatabaseNamespace・splitSqlStatements・validatePluginMigrationStatement・validatePluginRuntimeQuery・validatePluginRuntimeExecute）。
// 本体の package は手元の node_modules に無いので、決まりだけを写す。本体の版を上げた時は、本体の file と見比べて直す。
import { createHash } from 'node:crypto';

export const HOST_VERSION = '2026.1001.0';
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function derivePluginDatabaseNamespace(pluginKey, namespaceSlug) {
  const hash = createHash('sha256').update(pluginKey).digest('hex').slice(0, 10);
  const slug = (namespaceSlug ?? pluginKey).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').replace(/_+/g, '_').slice(0, 36) || 'plugin';
  return `plugin_${slug}_${hash}`.slice(0, 63);
}

export function splitSqlStatements(input) {
  const statements = [];
  let start = 0; let quote = null; let lineComment = false; let blockComment = false;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i]; const next = input[i + 1];
    if (lineComment) { if (char === '\n') lineComment = false; continue; }
    if (blockComment) { if (char === '*' && next === '/') { blockComment = false; i += 1; } continue; }
    if (quote) { if (char === quote) { if (next === quote) i += 1; else quote = null; } continue; }
    if (char === '-' && next === '-') { lineComment = true; i += 1; continue; }
    if (char === '/' && next === '*') { blockComment = true; i += 1; continue; }
    if (char === "'" || char === '"') { quote = char; continue; }
    if (char === ';') { const s = input.slice(start, i).trim(); if (s) statements.push(s); start = i + 1; }
  }
  const trailing = input.slice(start).trim();
  if (trailing) statements.push(trailing);
  return statements;
}
const strip = input => input.replace(/'([^']|'')*'/g, "''").replace(/"([^"]|"")*"/g, '""').replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
const normalise = input => strip(input).replace(/\s+/g, ' ').trim().toLowerCase();
function refsOf(statement) {
  const refs = [];
  const pats = [
    [/\b(from|join|references|into|update)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\."?([A-Za-z_][A-Za-z0-9_]*)"?/gi, 'kst'],
    [/\b(alter\s+table|create\s+table|create\s+view|drop\s+table|truncate\s+table)\s+(?:if\s+(?:not\s+)?exists\s+)?"?([A-Za-z_][A-Za-z0-9_]*)"?\."?([A-Za-z_][A-Za-z0-9_]*)"?/gi, 'kst'],
    [/\bcreate\s+(?:unique\s+)?index(?:\s+concurrently)?\s+(?:if\s+not\s+exists\s+)?"?[A-Za-z_][A-Za-z0-9_]*"?\s+on\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\."?([A-Za-z_][A-Za-z0-9_]*)"?/gi, 'st'],
  ];
  for (const [re, g] of pats) for (const m of statement.matchAll(re)) refs.push(g === 'kst' ? { keyword: m[1].toLowerCase(), schema: m[2], table: m[3] } : { keyword: 'create index', schema: m[1], table: m[2] });
  return refs;
}
const BANNED = [/\bcreate\s+extension\b/, /\bcreate\s+(?:event\s+)?trigger\b/, /\bcreate\s+(?:or\s+replace\s+)?function\b/, /\bcreate\s+language\b/, /\bgrant\b/, /\brevoke\b/, /\bsecurity\s+definer\b/, /\bcopy\b/, /\bcall\b/, /\bdo\s+(?:\$\$|language\b)/];
function noBanned(statement) {
  const n = normalise(statement);
  const hit = BANNED.find(p => p.test(n));
  if (hit) throw new Error(`Plugin SQL contains a disallowed statement or clause: ${hit.source}`);
}

export function validatePluginMigrationStatement(statement, namespace) {
  if (!IDENTIFIER_RE.test(namespace)) throw new Error('Unsafe SQL namespace');
  noBanned(statement);
  const n = normalise(statement);
  if (/^\s*(drop|truncate)\b/.test(n)) throw new Error('Destructive plugin migrations are not allowed in Phase 1');
  if (/\bdelete\s+from\b/.test(n)) throw new Error('Plugin migrations cannot delete data');
  const ok = /^(create|alter|comment)\b/.test(n) || /^(insert\s+into|update)\b/.test(n) || (n.startsWith('with ') && /\b(insert\s+into|update)\b/.test(n));
  if (!ok) throw new Error('Plugin migrations may contain DDL or namespace-scoped backfill statements only');
  const refs = refsOf(statement);
  const objectKw = new Set(['alter table', 'create index', 'create table', 'create view', 'drop table', 'into', 'truncate table', 'update']);
  if (!refs.some(r => objectKw.has(r.keyword)) && !n.startsWith('comment ')) throw new Error('Plugin migration objects must use fully qualified schema names');
  for (const r of refs) if (r.schema !== namespace) throw new Error(`Plugin SQL references schema "${r.schema}" outside namespace "${namespace}"`);
}
export function validatePluginRuntimeQuery(query, namespace) {
  const st = splitSqlStatements(query);
  if (st.length !== 1) throw new Error('Plugin runtime SQL must contain exactly one statement');
  noBanned(st[0]);
  const n = normalise(st[0]);
  if (!n.startsWith('select ') && !n.startsWith('with ')) throw new Error('ctx.db.query only allows SELECT statements');
  if (/\b(insert|update|delete|alter|create|drop|truncate)\b/.test(n)) throw new Error('ctx.db.query cannot contain mutation or DDL keywords');
  for (const r of refsOf(st[0])) if (r.schema !== namespace) throw new Error(`ctx.db.query cannot read schema "${r.schema}"`);
}
export function validatePluginRuntimeExecute(query, namespace) {
  const st = splitSqlStatements(query);
  if (st.length !== 1) throw new Error('Plugin runtime SQL must contain exactly one statement');
  noBanned(st[0]);
  const n = normalise(st[0]);
  if (!/^(insert\s+into|update|delete\s+from)\b/.test(n)) throw new Error('ctx.db.execute only allows INSERT, UPDATE, or DELETE');
  if (/\b(alter|create|drop|truncate)\b/.test(n)) throw new Error('ctx.db.execute cannot contain DDL keywords');
  const refs = refsOf(st[0]);
  const target = refs.find(r => ['into', 'update', 'from'].includes(r.keyword));
  if (!target || target.schema !== namespace) throw new Error(`ctx.db.execute target must be inside plugin namespace "${namespace}"`);
  for (const r of refs) if (r.schema !== namespace) throw new Error('ctx.db.execute cannot reference public or other non-plugin schemas');
}
// $n と値の数が合うか（本体の bindSql と同じ: 使わない値・足りない値は断る）
export function checkParams(statement, params = []) {
  if (!params.length) return;
  const seen = new Set();
  for (const m of statement.matchAll(/\$(\d+)/g)) { const i = Number(m[1]); if (!Number.isInteger(i) || i < 1 || i > params.length) throw new Error(`SQL placeholder $${m[1]} has no matching parameter`); seen.add(i); }
  if (seen.size !== params.length) throw new Error('Every ctx.db parameter must be referenced by a $n placeholder');
}
