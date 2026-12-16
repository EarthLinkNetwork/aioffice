// 業務ルールの 1 ファイル（rules/<種類>/<名前>.md）の形を読み書きし、形の合わない物を断る。
// 設計: 開発元の記録 docs/design/2026-11-27-business-rules-scope.md の 3.1。範囲: docs/review/2026-11-28-business-rules-core-scope.md
// 頭（frontmatter）の 1 行は `key: 値`。値は JSON（[ { " で始まる物）か、行末までの文字。書く時は欄の順を固定し、同じ中身は同じ字になる（hash が揺れない）。
// 機械が使う欄（routes など）は本文の外に構造で持ち、日本語の本文からは決めない。
import { createHash } from 'node:crypto';

export const sha256 = text => (text == null ? null : createHash('sha256').update(text, 'utf8').digest('hex'));
export const TIMINGS = Object.freeze(['always', 'on-demand']);
export const RULES_DIR = 'rules';
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const strList = v => Array.isArray(v) && v.every(x => typeof x === 'string' && x.trim() !== '');

// 欄の表（書く順もこの順）。check は通れば null、断る時は理由の code を返す
export const FIELDS = Object.freeze([
  { key: 'title', required: true, check: v => (typeof v === 'string' && v.trim() && v.length <= 120 && !/[\r\n]/.test(v) ? null : 'title') }, // 1 行だけ（頭の 1 行の形を壊さない）
  { key: 'kind', required: true, check: v => (typeof v === 'string' && SLUG.test(v) ? null : 'kind') },
  { key: 'agents', required: true, check: v => (strList(v) ? null : 'agents') }, // 担当の id の列。空なら全員
  { key: 'sources', required: true, check: v => (strList(v) ? null : 'sources') },
  { key: 'timing', required: true, check: v => (TIMINGS.includes(v) ? null : 'timing') },
  { key: 'note', required: true, check: v => (typeof v === 'string' && !v.includes('\n') && v.length <= 200 ? null : 'note') },
  // 回し先（例）。channel と agent の 2 つの欄だけを持つ物の列
  { key: 'routes', required: false, check: v => (Array.isArray(v) && v.every(r => r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).sort().join() === 'agent,channel' && typeof r.channel === 'string' && r.channel && typeof r.agent === 'string' && r.agent) ? null : 'routes') },
]);
const KNOWN = new Set(FIELDS.map(f => f.key));

export class RuleFormatError extends Error {
  constructor(code, detail = '') { super(`business-rules: ${code}${detail ? ` (${detail})` : ''}`); this.code = code; this.detail = detail; }
}

// ファイルの置き場: rules/<種類>/<名前>.md。種類は頭の kind と同じでなければ断る
export const rulePath = (kind, name) => `${RULES_DIR}/${kind}/${name}.md`;
export function splitRulePath(p) {
  const m = /^rules\/([a-z0-9][a-z0-9-]{0,63})\/([a-z0-9][a-z0-9-]{0,63})\.md$/.exec(String(p || ''));
  return m ? { kind: m[1], name: m[2] } : null;
}
export const isRulePath = p => splitRulePath(p) !== null;

const parseValue = raw => {
  const s = raw.trim();
  if (/^[[{"]/.test(s)) { try { return JSON.parse(s); } catch { throw new RuleFormatError('bad-json', s.slice(0, 40)); } }
  return s;
};

// 文字列 → { meta, body }。形が合わなければ RuleFormatError
export function parseRule(text, path) {
  if (typeof text !== 'string') throw new RuleFormatError('not-text');
  const t = text.replace(/\r\n/g, '\n');
  if (!t.startsWith('---\n')) throw new RuleFormatError('no-frontmatter');
  const end = t.indexOf('\n---\n', 3);
  if (end < 0) throw new RuleFormatError('no-frontmatter');
  const meta = {};
  for (const line of t.slice(4, end).split('\n')) {
    if (!line.trim()) continue;
    const m = /^([a-z][a-zA-Z0-9]*):(.*)$/.exec(line);
    if (!m) throw new RuleFormatError('bad-line', line.slice(0, 40));
    if (!KNOWN.has(m[1])) throw new RuleFormatError('unknown-field', m[1]);
    if (Object.hasOwn(meta, m[1])) throw new RuleFormatError('duplicate-field', m[1]);
    meta[m[1]] = parseValue(m[2]);
  }
  const body = t.slice(end + 5).replace(/^\n+/, '').replace(/\s+$/, '');
  checkRule({ meta, body }, path);
  return { meta, body };
}

// 形を確かめる（parse の後と、書く前の両方で使う）
export function checkRule({ meta, body }, path) {
  if (!meta || typeof meta !== 'object') throw new RuleFormatError('no-meta');
  for (const k of Object.keys(meta)) if (!KNOWN.has(k)) throw new RuleFormatError('unknown-field', k);
  for (const f of FIELDS) {
    if (!Object.hasOwn(meta, f.key)) { if (f.required) throw new RuleFormatError('missing-field', f.key); continue; }
    const bad = f.check(meta[f.key]);
    if (bad) throw new RuleFormatError('bad-field', bad);
  }
  if (typeof body !== 'string' || !body.trim()) throw new RuleFormatError('empty-body');
  if (path !== undefined) {
    const sp = splitRulePath(path);
    if (!sp) throw new RuleFormatError('bad-path', String(path));
    if (sp.kind !== meta.kind) throw new RuleFormatError('kind-mismatch', `${sp.kind} != ${meta.kind}`);
  }
  return true;
}

const fmt = v => (typeof v === 'string' && v === v.trim() && v !== '' && !/^[[{"]/.test(v) ? v : JSON.stringify(v));
// { meta, body } → 文字列（形を確かめてから書く）
export function formatRule({ meta, body }, path) {
  checkRule({ meta, body }, path);
  const lines = FIELDS.filter(f => Object.hasOwn(meta, f.key)).map(f => `${f.key}: ${fmt(meta[f.key])}`);
  return `---\n${lines.join('\n')}\n---\n\n${body.trim()}\n`;
}

// 担当にこのルールが効くか（agents が空なら全員）
export const appliesTo = (meta, agentId) => !meta.agents.length || meta.agents.includes(agentId);
