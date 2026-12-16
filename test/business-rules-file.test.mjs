// 業務ルールの 1 ファイルの形（launcher/lib/business-rules/rule-file.mjs）の試験。範囲: docs/review/2026-11-28-business-rules-core-scope.md（開発元の記録）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRule, formatRule, checkRule, rulePath, splitRulePath, appliesTo, sha256, RuleFormatError } from '../packages/aioffice/launcher/lib/business-rules/rule-file.mjs';

const meta = { title: 'Where requests go', kind: 'routing', agents: [], sources: ['chat'], timing: 'always', note: 'first version', routes: [{ channel: '#ops', agent: 'a1' }] };
const body = 'Send requests from #ops to the desk.';
const P = rulePath('routing', 'requests');

test('書いて読むと同じ物に戻り、同じ中身は同じ字（hash が揺れない）', () => {
  const t = formatRule({ meta, body }, P);
  const back = parseRule(t, P);
  assert.deepEqual(back, { meta, body });
  assert.equal(formatRule(back, P), t);
  assert.equal(sha256(formatRule({ meta: { ...meta }, body: `${body}\n\n` }, P)), sha256(t));
  assert.match(t, /^---\ntitle: Where requests go\nkind: routing\nagents: \[\]\nsources: \["chat"\]\ntiming: always\nnote: first version\nroutes: \[\{"channel":"#ops","agent":"a1"\}\]\n---\n\n/);
});

test('置き場は rules/<種類>/<名前>.md だけ', () => {
  assert.equal(P, 'rules/routing/requests.md');
  assert.deepEqual(splitRulePath(P), { kind: 'routing', name: 'requests' });
  for (const bad of ['rules/routing.md', 'rules/a/b/c.md', 'other/routing/x.md', 'rules/Routing/x.md', 'rules/../x/y.md', 'SKILL.md']) assert.equal(splitRulePath(bad), null, bad);
});

const reject = (text, code, path = P) => assert.throws(() => parseRule(text, path), e => e instanceof RuleFormatError && e.code === code, code);
const head = lines => `---\n${lines.join('\n')}\n---\n\nbody\n`;
const base = ['title: T', 'kind: routing', 'agents: []', 'sources: []', 'timing: on-demand', 'note: n'];

test('形の合わない物を断る', () => {
  reject('no head', 'no-frontmatter');
  reject('---\ntitle: x\n', 'no-frontmatter');
  reject(head([...base, 'color: red']), 'unknown-field');
  reject(head([...base, 'title: again']), 'duplicate-field');
  reject(head(base.filter(l => !l.startsWith('title'))), 'missing-field');
  reject(head(base.map(l => (l.startsWith('timing') ? 'timing: sometimes' : l))), 'bad-field');
  reject(head(base.map(l => (l.startsWith('agents') ? 'agents: [1]' : l))), 'bad-field');
  reject(head(base.map(l => (l.startsWith('agents') ? 'agents: [nope' : l))), 'bad-json');
  reject(head([...base, 'routes: [{"channel":"#a"}]']), 'bad-field');
  reject(head([...base, 'routes: [{"channel":"#a","agent":"x","extra":1}]']), 'bad-field');
  reject(head(base), 'kind-mismatch', 'rules/other/x.md');
  reject(head(base), 'bad-path', 'rules/x.md');
  reject(head(base).replace('body', ''), 'empty-body');
  reject(head(['bad line', ...base]), 'bad-line');
  assert.throws(() => formatRule({ meta: { ...meta, note: 'two\nlines' }, body }, P), RuleFormatError);
  // title も 1 行だけ（改行を入れると頭の 1 行の形が壊れる。iPhone の画面の確かめと同じ・PR #233 のレビュー）
  assert.throws(() => formatRule({ meta: { ...meta, title: 'two\nlines' }, body }, P), RuleFormatError);
  assert.throws(() => checkRule({ meta: { ...meta, title: 'a\r\nb' }, body }), RuleFormatError);
  assert.ok(checkRule(parseRule(head(base), P), P));
});

test('agents が空なら全員に効き、並べた時は並べた担当だけ', () => {
  assert.ok(appliesTo({ agents: [] }, 'x'));
  assert.ok(appliesTo({ agents: ['a1'] }, 'a1'));
  assert.ok(!appliesTo({ agents: ['a1'] }, 'a2'));
});
