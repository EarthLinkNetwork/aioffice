// always のルールを AGENTS.md の目印の間に写す（launcher/lib/business-rules/agents-md.mjs）の試験。形は判断の書き方（case-format.mjs）と同じ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rulesBlock, extractRulesSection, upsertRules, syncBusinessRules, RULES_MARK } from '../packages/aioffice/launcher/lib/business-rules/agents-md.mjs';
import { CASE_MARK, upsertCase } from '../packages/aioffice/launcher/lib/case-format.mjs';
import { WORDS, ANY_CASE } from './company-words.mjs';
import { fakeAgents } from './fixtures/fake-paperclip-rules.mjs';

const r = (path, title, timing, agents = []) => ({ path, meta: { title, kind: 'k', agents, sources: [], timing, note: '' }, body: `${title} body` });
const rules = [r('rules/k/b.md', 'Second', 'always'), r('rules/k/a.md', 'First', 'always'), r('rules/k/c.md', 'Later', 'on-demand'), r('rules/k/d.md', 'Only a2', 'always', ['a2'])];

test('節は always のルールだけを path の順で持ち、担当に効く物だけ。on-demand は読む先の一行だけ', () => {
  const b = rulesBlock(rules, 'a1');
  assert.ok(b.startsWith(RULES_MARK.begin) && b.endsWith(RULES_MARK.end));
  assert.ok(b.indexOf('### First') < b.indexOf('### Second'));
  assert.ok(!b.includes('Later body'));
  assert.ok(!b.includes('Only a2'));
  assert.ok(rulesBlock(rules, 'a2').includes('### Only a2'));
  assert.ok(b.includes('business-rules'));
  assert.ok(rulesBlock([], 'a1').includes('（毎回守るルールは今はありません）'));
  assert.ok(rulesBlock([], 'a1', 'en').includes('No always-apply rules'));
  for (const lang of ['ja', 'en']) { const t = rulesBlock(rules, 'a1', lang); for (const w of WORDS) assert.ok(ANY_CASE.has(w) ? !t.toLowerCase().includes(w.toLowerCase()) : !t.includes(w), w); }
});

test('目印の間だけを差し替え、外と判断の書き方の節には触らない。壊れた目印は触らない', () => {
  const caseBlock = `${CASE_MARK.begin}\ncase\n${CASE_MARK.end}`;
  const cur = upsertCase('# Agent\n\nmine\n', caseBlock);
  const one = upsertRules(cur, rulesBlock(rules, 'a1'));
  assert.ok(one.startsWith('# Agent\n\nmine\n'));
  assert.ok(one.includes(caseBlock));
  assert.equal(extractRulesSection(one), rulesBlock(rules, 'a1'));
  const two = upsertRules(one, rulesBlock([], 'a1'));
  assert.equal(two.split(RULES_MARK.begin).length, 2, '目印は 1 組のまま');
  assert.ok(two.includes(caseBlock));
  assert.equal(upsertRules(`x\n${RULES_MARK.begin}\nhalf\n`, rulesBlock(rules, 'a1')), null);
  assert.equal(extractRulesSection(`x\n${RULES_MARK.begin}\nhalf\n`), null);
  assert.equal(upsertRules(null, 'b'), null, '指示書が無い担当には作らない');
});

test('担当を揃える: 1 回だけ入り、2 回目は書かない。process とやめた担当は書かない。1 人の失敗はほかを止めない', async () => {
  const pc = fakeAgents([{ id: 'a1', adapterType: 'codex_local' }, { id: 'a2', adapterType: 'codex_local' }, { id: 'p', adapterType: 'process' }, { id: 't', adapterType: 'codex_local', status: 'terminated' }, { id: 'n', adapterType: 'codex_local' }], { a1: '# A1\n', a2: '# A2\n', p: '# P\n', t: '# T\n' });
  const first = await syncBusinessRules(pc, { companyId: 'c1', rules });
  assert.deepEqual(first, { insert: 2, replace: 0, same: 0, 'no-agents-md': 1, 'broken-marks': 0, failed: 0 });
  assert.deepEqual(pc.writes, ['a1', 'a2']);
  const second = await syncBusinessRules(pc, { companyId: 'c1', rules });
  assert.equal(second.same, 2);
  assert.equal(pc.writes.length, 2);
  const third = await syncBusinessRules(pc, { companyId: 'c1', rules: rules.slice(0, 1) });
  assert.equal(third.replace, 2);
  pc.putInstructionsFile = async () => { throw Object.assign(new Error('x'), { status: 500 }); };
  const fourth = await syncBusinessRules(pc, { companyId: 'c1', rules: [] });
  assert.equal(fourth.failed, 2);
});
