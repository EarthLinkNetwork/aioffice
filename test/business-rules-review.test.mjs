// PR #232 の独立レビューの差し戻し（Blocking 4 つと P3）の再現。直す前の形では落ち、直した後に通る
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatRule, rulePath, sha256 } from '../packages/aioffice/launcher/lib/business-rules/rule-file.mjs';
import { extractRulesSection, RULES_MARK } from '../packages/aioffice/launcher/lib/business-rules/agents-md.mjs';
import { saveRule, saveRoutine, runReconcile, LOCK_MS, routineHash } from '../packages/aioffice/launcher/lib/business-rules/reconcile.mjs';
import { ruleHistory } from '../packages/aioffice/launcher/lib/business-rules/history.mjs';
import { rulesWorld } from './fixtures/fake-paperclip-rules.mjs';

const rule = (title, { kind = 'routing', timing = 'on-demand', agents = [], note = 'n' } = {}) => formatRule({ meta: { title, kind, agents, sources: [], timing, note }, body: `${title} body` });
const P = rulePath('routing', 'requests'), Q = rulePath('routing', 'other');
const reverted = w => w.notes.filter(n => n.type === 'reverted' || n.type === 'stopped');

// 業務ルールに入れた routine を 1 つ持つ世界
async function withRoutine() {
  const w = await rulesWorld();
  const rid = w.routine.id;
  assert.equal((await saveRoutine({ client: w.human, store: w.store, now: w.t }, { routineId: rid, patch: { title: 'Daily check' }, baseRevisionId: w.pc.routines[rid].latestRevisionId })).ok, true);
  await w.run();
  w.notes.length = 0;
  return { w, rid };
}

test('Blocking 1: routine の一覧が読めなかった回は routine を判定せず、失敗だけを鳴らす', async () => {
  const { w, rid } = await withRoutine();
  const before = w.pc.routines[rid].latestRevisionId;
  w.pc.failNext = (m, p) => m === 'GET' && p === '/api/companies/c1/routines';
  const out = await w.run();
  assert.equal(out.reverted, 0);
  assert.deepEqual(reverted(w), []);
  assert.equal(w.pc.routines[rid].latestRevisionId, before, '戻す書き込みをしない');
  assert.deepEqual(w.notes.map(n => n.type), ['failed']);
});

test('Blocking 1: 1 件の routine の詳細が読めなかった時は、その routine を判定しない', async () => {
  const { w, rid } = await withRoutine();
  const before = w.pc.routines[rid].latestRevisionId;
  w.pc.failNext = (m, p) => m === 'GET' && p === `/api/routines/${rid}`;
  await w.run();
  assert.deepEqual(reverted(w), []);
  assert.equal(w.pc.routines[rid].latestRevisionId, before);
  assert.deepEqual(w.notes.map(n => [n.type, n.key]), [['failed', rid]]);
});

test('Blocking 1: 1 ファイルが読めなかった時は、そのファイルだけを外し、ほかのファイルは照らす', async () => {
  const w = await rulesWorld();
  await w.save(P, rule('Requests'), null);
  await w.save(Q, rule('Other'), null);
  await w.run();
  w.pc.disk.write(w.s.id, Q, 'agent');
  w.pc.failNext = (m, p, q) => m === 'GET' && p.endsWith('/files') && q.get('path') === P;
  const out = await w.run();
  assert.equal(out.reverted, 1);
  assert.equal(w.file(Q), rule('Other'));
  assert.equal(w.file(P), rule('Requests'), '読めなかったファイルには触らない');
  assert.deepEqual(w.notes.map(n => [n.type, n.key]).sort(), [['failed', P], ['reverted', Q]]);
});

test('Blocking 2: 人が always のルールを 2 回続けて保存しても、配る前の節は未配布のまま（鳴らさない）', async () => {
  const w = await rulesWorld();
  const A = rulePath('routing', 'always-one');
  await w.save(A, rule('Always one', { timing: 'always' }), null);
  await w.run();
  w.notes.length = 0;
  // 2 回の保存の間に照合が回らない（節の中身が 2 回変わる）
  await w.save(A, rule('Always two', { timing: 'always' }), sha256(w.file(A)));
  await w.save(A, rule('Always three', { timing: 'always' }), sha256(w.file(A)));
  const out = await w.run();
  assert.deepEqual(w.notes, []);
  assert.equal(out.copied, 2, 'a1 と a2 の節を黙って写す');
  assert.ok(extractRulesSection(w.agents.files.a1).includes('### Always three'));
});

test('Blocking 2: 本体への書き込みが落ちたまま 2 回保存しても、照合は鳴らさずに写す（節もファイルも）', async () => {
  const w = await rulesWorld();
  const A = rulePath('routing', 'always-one');
  const down = { ...w.human, writeFile: async () => { throw Object.assign(new Error('down'), { status: 503 }); } };
  await w.save(A, rule('Always one', { timing: 'always' }), null, { client: down });
  await w.save(A, rule('Always two', { timing: 'always' }), null, { client: down });
  const out = await w.run();
  assert.deepEqual(w.notes, []);
  assert.equal(w.file(A), rule('Always two', { timing: 'always' }));
  assert.ok(extractRulesSection(w.agents.files.a1).includes('### Always two'));
  assert.ok(out.copied >= 3);
});

test('Blocking 3: lock が切れて重なっても、照合は別の物への人の保存を消さない', async () => {
  const w = await rulesWorld();
  await w.save(P, rule('Requests'), null);
  await w.run();
  w.pc.disk.write(w.s.id, P, 'agent');
  let once = false;
  await w.run({ beforeWrite: async () => { if (once) return; once = true; await w.save(Q, rule('Other'), null, { now: w.t + LOCK_MS + 1 }); } });
  const rec = await w.store.get('record');
  assert.ok(rec.files[Q], '人が足したルールが記録に残る');
  assert.equal(w.file(P), rule('Requests'), '照合は P を戻した');
  const next = await w.run();
  assert.equal(next.movedOut, 0, '人が足したルールを記録に無いファイルとして移さない');
  assert.equal(w.file(Q), rule('Other'));
});

// PR #244 のレビュー P2 で形を変えた: PATCH が落ちたら ok:false を返し、記録は読み直した実物に揃える（照合は trigger を書けず、
// 書けなかった分を承認に残すと revision-mismatch が鳴り続けるため）。人には失敗と返るので、人がもう一度保存する
test('Blocking 4: routine の人の保存で PATCH が落ちたら失敗と返し、記録は実物に揃う（照合は戻さず鳴らさない・担当の書き換えは実物の版へ戻す）', async () => {
  const { w, rid } = await withRoutine();
  const flaky = { ...w.human, updateRoutine: async () => { throw Object.assign(new Error('down'), { status: 503 }); } };
  const r = await saveRoutine({ client: flaky, store: w.store, now: w.t }, { routineId: rid, patch: { title: 'Human v2' }, baseRevisionId: w.pc.routines[rid].latestRevisionId });
  assert.deepEqual([r.ok, r.code], [false, 'write-failed']);
  assert.equal((await w.store.get('record')).routines[rid].approvedHash, routineHash(await w.human.routine(rid)), '承認の hash = 読み直した実物');
  await w.run();
  assert.equal(w.pc.routines[rid].title, 'Daily check', '書けなかった直しを照合が写さない');
  assert.deepEqual(w.notes, []);
  w.pc.agentEditsRoutine(rid, { title: 'Agent' });
  await w.run();
  assert.equal(w.pc.routines[rid].title, 'Daily check', '戻し先は実物の版（承認の版）');
  assert.equal(reverted(w).length, 1);
  assert.ok(!w.notes.some(n => n.code === 'revision-mismatch'));
});

test('PR #244 P2: routine の PATCH の後に trigger の書き込みが落ちたら失敗と返し、記録は書けた分（実物）に揃える', async () => {
  const { w, rid } = await withRoutine();
  const flaky = { ...w.human, updateTrigger: async () => { throw Object.assign(new Error('down'), { status: 503 }); } };
  const r = await saveRoutine({ client: flaky, store: w.store, now: w.t }, { routineId: rid, patch: { title: 'Human v3' }, baseRevisionId: w.pc.routines[rid].latestRevisionId, schedule: { cronExpression: '0 9 * * 1', timezone: 'UTC' } });
  assert.deepEqual([r.ok, r.code], [false, 'trigger-write-failed']);
  const actual = await w.human.routine(rid);
  assert.equal(actual.title, 'Human v3', 'routine の欄は書けている');
  const e = (await w.store.get('record')).routines[rid];
  assert.equal(e.approvedHash, routineHash(actual));
  assert.equal(e.approvedRevisionId, actual.latestRevisionId);
  await w.run();
  await w.run();
  assert.deepEqual(w.notes, [], '照合は合う（revision-mismatch が鳴り続けない）');
});

test('Blocking 4: 戻し先の版の中身が承認の中身と違えば、戻さずに鳴らす', async () => {
  const { w, rid } = await withRoutine();
  const rec = await w.store.get('record');
  rec.routines[rid].approvedRevisionId = w.pc.routines[rid].revisions[0].id; // 承認と違う版を指す
  await w.store.set('record', rec);
  w.pc.agentEditsRoutine(rid, { title: 'Agent' });
  await w.run();
  assert.equal(w.pc.routines[rid].title, 'Agent', '違う版には戻さない');
  assert.deepEqual(w.notes.map(n => [n.type, n.code]), [['failed', 'revision-mismatch']]);
});

test('P3: lock の持ち主は呼ぶたびに一意で、人どうしの保存も重ならない', async () => {
  const w = await rulesWorld();
  let inner;
  const slow = { ...w.human, writeFile: async (...a) => { inner = await w.save(Q, rule('Other'), null); return w.human.writeFile(...a); } };
  assert.equal((await w.save(P, rule('Requests'), null, { client: slow })).ok, true);
  assert.equal(inner.code, 'busy');
});

test('P3: 写した（copy）版は「照合が戻した」にせず、戻した版だけを印にする', async () => {
  const w = await rulesWorld();
  const down = { ...w.human, writeFile: async () => { throw Object.assign(new Error('down'), { status: 503 }); } };
  await w.save(P, rule('Requests'), null, { client: down });
  await w.run();
  assert.deepEqual((await w.store.get('record')).marks.versions, []);
  w.pc.disk.write(w.s.id, P, 'agent');
  await w.run();
  const rec = await w.store.get('record');
  const h = ruleHistory(await w.human.versions('c1', w.s.id), P, rec.marks.versions);
  assert.deepEqual(h.map(x => x.byReconcile), [true, false]);
});

test('P3: 移す物は消せた時だけ退避に足し、同じ物は 1 件にまとめる', async () => {
  const w = await rulesWorld();
  const X = 'rules/routing/agent-added.md';
  w.pc.disk.write(w.s.id, X, 'agent rule');
  w.pc.failNext = (m) => m === 'DELETE';
  await w.run();
  assert.equal(await w.store.get('quarantine'), null, '消せなかった時は足さない');
  assert.deepEqual(w.notes.map(n => n.type), ['failed']);
  w.pc.failNext = null;
  await w.run();
  w.pc.disk.write(w.s.id, X, 'agent rule');
  await w.run();
  const q = await w.store.get('quarantine');
  assert.equal(q.length, 1);
  assert.equal(q[0].content, 'agent rule');
});

test('P3: 目印の壊れた担当は、同じ形の間は 1 回だけ鳴らし、形が変わればまた鳴らす', async () => {
  const w = await rulesWorld();
  w.agents.files.a1 = `# A1\n${RULES_MARK.begin}\nhalf\n`;
  await w.run();
  await w.run();
  const broken = () => w.notes.filter(n => n.kind === 'agents' && n.key === 'a1');
  assert.equal(broken().length, 1);
  assert.equal(broken()[0].type, 'broken-marks');
  w.agents.files.a1 = `# A1 edited\n${RULES_MARK.begin}\nhalf\n`;
  await w.run();
  assert.equal(broken().length, 2);
});
