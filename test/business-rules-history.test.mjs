// ルールごとの履歴と 1 ファイルだけの書き戻し（launcher/lib/business-rules/history.mjs）の試験
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRulesClient } from '../packages/aioffice/launcher/lib/business-rules/client.mjs';
import { formatRule, rulePath, sha256 } from '../packages/aioffice/launcher/lib/business-rules/rule-file.mjs';
import { initRecord, saveRule, runReconcile } from '../packages/aioffice/launcher/lib/business-rules/reconcile.mjs';
import { ruleHistory, restoreRule } from '../packages/aioffice/launcher/lib/business-rules/history.mjs';
import { fakePaperclip, fakeAgents, memStore } from './fixtures/fake-paperclip-rules.mjs';

const A = rulePath('routing', 'a'), B = rulePath('choices', 'b');
const rule = (kind, title, note) => formatRule({ meta: { title, kind, agents: [], sources: [], timing: 'on-demand', note }, body: `${title} (${note})` });

async function setup() {
  const pc = fakePaperclip();
  const s = pc.addSkill('c1', 'business-rules');
  const human = createRulesClient({ base: 'http://pc', fetchFn: pc.fetchFn, headers: { 'x-user': 'u1' } });
  const machine = createRulesClient({ base: 'http://pc', fetchFn: pc.fetchFn });
  const store = memStore({ record: await initRecord(machine, 'c1', s.id) });
  const ctx = { client: human, store, companyId: 'c1', agentIds: [], now: 1 };
  const cur = p => pc.skills[s.id].files[p] ?? null;
  const save = (p, content) => saveRule(ctx, { path: p, content, expectedHash: sha256(cur(p)) });
  return { pc, s, human, machine, store, ctx, cur, save };
}

test('履歴は、版の列のうちそのファイルの hash が変わった所だけ（新しい順・note・消した版・照合の印）', async () => {
  const w = await setup();
  await w.save(A, rule('routing', 'A', 'a1'));
  await w.save(B, rule('choices', 'B', 'b1')); // A は変わらない版
  await w.save(A, rule('routing', 'A', 'a2'));
  await w.save(B, rule('choices', 'B', 'b2'));
  w.pc.disk.write(w.s.id, A, 'agent');
  await runReconcile({ client: w.machine, pc: fakeAgents([], {}), store: w.store, companyId: 'c1', now: 2 });
  await w.save(A, null);
  const vs = await w.human.versions('c1', w.s.id);
  const marks = (await w.store.get('record')).marks.versions;
  const h = ruleHistory(vs, A, marks);
  assert.deepEqual(h.map(x => [x.deleted, x.note, x.byReconcile]), [[true, null, false], [false, 'a2', true], [false, 'a2', false], [false, 'a1', false]],
    '消した版・照合が戻した版（中身は a2 のまま。disk の書き込みは版を作らないので、戻した版は印で出す）・a2・a1');
  assert.equal(new Set(h.map(x => x.versionId)).size, h.length);
  assert.equal(h.at(-1).authorUserId, 'u1');
  assert.deepEqual(ruleHistory(vs, B, marks).map(x => x.note), ['b2', 'b1'], 'A を戻した版は B の履歴に出ない');
});

test('1 ファイルだけを前の版に戻す（新しい版になり、ほかのルールは巻き戻さない）。消したルールも作り直せる', async () => {
  const w = await setup();
  await w.save(A, rule('routing', 'A', 'a1'));
  const vA1 = w.pc.skills[w.s.id].currentVersionId;
  await w.save(B, rule('choices', 'B', 'b1'));
  await w.save(A, rule('routing', 'A', 'a2'));
  await w.save(B, rule('choices', 'B', 'b2'));
  const n = w.pc.skills[w.s.id].versions.length;
  const save = args => saveRule(w.ctx, args);
  const r = await restoreRule(w.human, save, { companyId: 'c1', skillId: w.s.id, versionId: vA1, path: A, expectedHash: sha256(w.cur(A)) });
  assert.equal(r.ok, true);
  assert.equal(r.restoredFrom, vA1);
  assert.equal(w.cur(A), rule('routing', 'A', 'a1'));
  assert.equal(w.cur(B), rule('choices', 'B', 'b2'), 'ほかのルールはそのまま');
  assert.equal(w.pc.skills[w.s.id].versions.length, n + 1, '新しい版になる');
  assert.equal((await w.store.get('record')).files[A].approvedHash, sha256(rule('routing', 'A', 'a1')), '記録も戻した中身（照合が戻さない）');
  await w.save(A, null);
  const r2 = await restoreRule(w.human, save, { companyId: 'c1', skillId: w.s.id, versionId: vA1, path: A, expectedHash: null });
  assert.equal(r2.ok, true);
  assert.equal(w.cur(A), rule('routing', 'A', 'a1'), '消したルールをその版の中身で作り直す');
  const vFirst = w.pc.skills[w.s.id].versions[0].id; // A が無かった版
  await restoreRule(w.human, save, { companyId: 'c1', skillId: w.s.id, versionId: vFirst, path: A, expectedHash: sha256(w.cur(A)) });
  assert.equal(w.cur(A), null, 'その版で無かったルールは消す');
});
