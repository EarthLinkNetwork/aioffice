// 照らして戻す（launcher/lib/business-rules/reconcile.mjs）の試験。範囲: docs/review/2026-11-28-business-rules-core-scope.md（開発元の記録）
// 設計（開発元の記録 docs/design/2026-11-27-business-rules-scope.md）の 4 節の判定と 7 節の保証を、偽の本体で確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRulesClient } from '../packages/aioffice/launcher/lib/business-rules/client.mjs';
import { formatRule, rulePath, sha256 } from '../packages/aioffice/launcher/lib/business-rules/rule-file.mjs';
import { extractRulesSection, RULES_MARK } from '../packages/aioffice/launcher/lib/business-rules/agents-md.mjs';
import { verdictOf, planReconcile, emptyRecord, initRecord, runReconcile, saveRule, saveRoutine, acquireLock, releaseLock, heartbeatAlarm, LOCK_MS, HEARTBEAT_LIMIT_MS, routineHash, ensureRulesSkill } from '../packages/aioffice/launcher/lib/business-rules/reconcile.mjs';
import { fakePaperclip, fakeAgents, memStore } from './fixtures/fake-paperclip-rules.mjs';

const rule = (title, { kind = 'routing', timing = 'on-demand', agents = [], note = 'n', body = `${title} body` } = {}) => formatRule({ meta: { title, kind, agents, sources: [], timing, note }, body }, rulePath(kind, title.toLowerCase().replace(/\s+/g, '-')));
const P = rulePath('routing', 'requests');

async function setup() {
  const pc = fakePaperclip();
  const s = pc.addSkill('c1', 'business-rules');
  const routine = pc.addRoutine('c1');
  const human = createRulesClient({ base: 'http://pc', fetchFn: pc.fetchFn, headers: { 'x-user': 'u1' } });
  const machine = createRulesClient({ base: 'http://pc', fetchFn: pc.fetchFn });
  const store = memStore({ record: await initRecord(machine, 'c1', s.id) });
  const agents = fakeAgents([{ id: 'a1', adapterType: 'codex_local' }, { id: 'a2', adapterType: 'codex_local' }, { id: 'p1', adapterType: 'process' }], { a1: '# A1\n\nkeep me\n', a2: '# A2\n', p1: '# P1\n' });
  const notes = [];
  const w = { pc, s, routine, human, machine, store, agents, notes, t: 1_000_000 };
  w.run = (extra = {}) => runReconcile({ client: machine, pc: agents, store, companyId: 'c1', now: (w.t += 60_000), notify: async e => { notes.push(e); }, ...extra });
  w.save = (path, content, expectedHash, { client = human, now = w.t } = {}) => saveRule({ client, store, companyId: 'c1', now, agentIds: ['a1', 'a2'] }, { path, content, expectedHash });
  w.file = path => pc.skills[s.id].files[path];
  return w;
}

test('判定: 承認の hash は合う・配り終えた hash（承認と違う）は未配布・どちらでもないのは承認の無い変更', () => {
  assert.equal(verdictOf({ approvedHash: 'b', deployedHash: 'a' }, 'b'), 'match');
  assert.equal(verdictOf({ approvedHash: 'b', deployedHash: 'a' }, 'a'), 'undistributed');
  assert.equal(verdictOf({ approvedHash: 'b', deployedHash: 'a' }, 'x'), 'unapproved');
  assert.equal(verdictOf({ approvedHash: 'b', deployedHash: 'b' }, 'a'), 'unapproved', '配り終えた後に前の中身へ戻ったのは承認の無い変更');
  assert.equal(verdictOf({ approvedHash: 'b', deployedHash: null }, null), 'undistributed', '人が新しいルールを作った直後（実物がまだ無い）は未配布');
  assert.equal(verdictOf({ approvedHash: null, deployedHash: 'a' }, 'a'), 'undistributed', '人が消した直後（実物がまだある）も未配布');
  const items = planReconcile({ ...emptyRecord('s'), files: { 'rules/a/x.md': { approvedHash: sha256('x'), deployedHash: sha256('x'), content: 'x' } } }, { files: { 'rules/a/x.md': 'x', 'rules/a/y.md': 'y' }, routines: { r9: { id: 'r9' } } });
  assert.deepEqual(items.map(i => [i.key, i.verdict, i.action, i.notify]), [['rules/a/x.md', 'match', 'none', false], ['rules/a/y.md', 'unrecorded-file', 'move-out', true], ['r9', 'unrecorded-routine', 'notify', true]]);
});

test('P3: 人が新しいルールを作った直後は鳴らさずに未配布に分ける（記録が先・PATCH の前に lock の切れた照合が入っても黙って写す）', async () => {
  const w = await setup();
  const content = rule('Requests');
  let mid, fileAfterMid;
  const slow = { ...w.human, writeFile: async (...a) => { mid = await w.run({ now: w.t + LOCK_MS + 1 }); fileAfterMid = w.file(P); return w.human.writeFile(...a); } };
  const r = await w.save(P, content, null, { client: slow });
  assert.equal(r.ok, true);
  assert.equal(fileAfterMid, content, '照合は未配布として写した');
  assert.ok(mid.copied >= 1);
  assert.equal(mid.reverted, 0);
  assert.deepEqual(w.notes.filter(n => n.type !== 'new-routine'), [], '鳴らさない');
  assert.equal(w.file(P), content);
  assert.equal((await w.run()).match >= 1, true, '次の回は合う');
  assert.deepEqual(w.notes, []);
});

test('保存の lock を持っている間は照合が入らない（期限 2 分）', async () => {
  const store = memStore();
  assert.equal(await acquireLock(store, 'save', 0), true);
  assert.equal(await acquireLock(store, 'reconcile', LOCK_MS - 1), false);
  assert.equal(await acquireLock(store, 'reconcile', LOCK_MS + 1), true, '期限を過ぎた lock は外して進む');
  await releaseLock(store, 'save'); // 持ち主でない者は外せない
  assert.equal((await store.get('lock')).owner, 'reconcile');
  const w = await setup();
  await acquireLock(w.store, 'save', w.t + 60_000);
  assert.deepEqual(await w.run(), { skipped: 'locked' });
});

test('承認の無い変更（disk への直接の書き込み）は戻して鳴らし、戻す前の中身を知らせに付ける。次の回は合う', async () => {
  const w = await setup();
  const content = rule('Requests');
  await w.save(P, content, null);
  await w.run();
  w.pc.disk.write(w.s.id, P, 'agent wrote this');
  const out = await w.run();
  assert.equal(out.reverted, 1);
  assert.equal(w.file(P), content);
  assert.deepEqual(w.notes.map(n => [n.type, n.kind, n.key, n.before]), [['reverted', 'file', P, 'agent wrote this']]);
  const rec = await w.store.get('record');
  assert.equal(rec.files[P].approvedHash, sha256(content), '記録の承認の hash はそのまま');
  assert.ok(rec.marks.versions.some(m => m.id === w.pc.skills[w.s.id].currentVersionId && m.path === P), '照合が書いた版の印が残る');
  const again = await w.run();
  assert.equal(again.reverted, 0);
  assert.equal(w.notes.length, 1, '戻し続けない');
});

test('同じ物を 2 回続けて戻したら、3 回目は戻さずに止めて人に鳴らす（鳴らすのは 1 回）。人が保存すると数え直す', async () => {
  const w = await setup();
  const content = rule('Requests');
  await w.save(P, content, null);
  await w.run();
  for (const x of ['X1', 'X2']) { w.pc.disk.write(w.s.id, P, x); assert.equal((await w.run()).reverted, 1); }
  w.pc.disk.write(w.s.id, P, 'X3');
  const third = await w.run();
  assert.equal(third.stopped, 1);
  assert.equal(third.reverted, 0);
  assert.equal(w.file(P), 'X3', '3 回目は戻さない');
  assert.deepEqual(w.notes.map(n => n.type), ['reverted', 'reverted', 'stopped']);
  await w.run();
  assert.equal(w.notes.length, 3, '止めた知らせは 1 回だけ');
  const fixed = rule('Requests', { note: 'human fixed' });
  assert.equal((await w.save(P, fixed, sha256('X3'))).ok, true);
  assert.equal((await w.run()).stopped, 0);
  assert.equal(w.file(P), fixed);
});

test('記録に無いファイルは dir の外へ移し、中身を知らせに付けて鳴らす', async () => {
  const w = await setup();
  const extra = 'rules/routing/agent-added.md';
  w.pc.disk.write(w.s.id, extra, 'agent rule');
  const out = await w.run();
  assert.equal(out.movedOut, 1);
  assert.equal(w.file(extra), undefined, 'skill の dir から消えた');
  assert.deepEqual((await w.store.get('quarantine')).map(q => [q.path, q.content]), [[extra, 'agent rule']]);
  assert.deepEqual(w.notes.map(n => [n.type, n.key, n.before]), [['moved-out', extra, 'agent rule']]);
});

test('記録に無い routine は消さずに鳴らすだけ（1 回）', async () => {
  const w = await setup();
  const r2 = w.pc.addRoutine('c1', { title: 'Agent made' });
  const out = await w.run();
  assert.equal(out.newRoutines, 1);
  assert.ok(w.pc.routines[r2.id], '消さない');
  await w.run();
  assert.deepEqual(w.notes.map(n => [n.type, n.key]), [['new-routine', r2.id]]);
});

test('routine を戻した後、次の回で「合う」になる（restore で id が変わっても中身の hash で比べる）', async () => {
  const w = await setup();
  const rid = w.routine.id;
  const saved = await saveRoutine({ client: w.human, store: w.store, now: w.t }, { routineId: rid, patch: { title: 'Daily check' }, baseRevisionId: w.pc.routines[rid].latestRevisionId });
  assert.equal(saved.ok, true);
  assert.equal((await w.run()).reverted, 0);
  const approvedBefore = (await w.store.get('record')).routines[rid].approvedRevisionId;
  w.pc.agentEditsRoutine(rid, { title: 'Changed by agent', status: 'paused' });
  const out = await w.run();
  assert.equal(out.reverted, 1);
  assert.equal(w.pc.routines[rid].title, 'Daily check');
  assert.equal(w.pc.routines[rid].status, 'active');
  const rec = await w.store.get('record');
  assert.notEqual(w.pc.routines[rid].latestRevisionId, approvedBefore, 'restore で新しい id になった');
  assert.equal(rec.routines[rid].approvedRevisionId, w.pc.routines[rid].latestRevisionId, '戻した版を承認の中身の版として持つ');
  assert.ok(rec.marks.routineRevisions.includes(w.pc.routines[rid].latestRevisionId), '照合が書いた revision の印');
  const next = await w.run();
  assert.equal(next.reverted, 0, '次の回は合う');
  assert.equal(w.notes.filter(n => n.type === 'reverted').length, 1);
  assert.equal(routineHash(w.pc.routines[rid]), rec.routines[rid].approvedHash);
});

test('人の定期実行の直しは baseRevisionId で同時の直しを断り、記録を元に戻す', async () => {
  const w = await setup();
  const rid = w.routine.id, stale = w.pc.routines[rid].latestRevisionId;
  w.pc.agentEditsRoutine(rid, { description: 'someone else' });
  const r = await saveRoutine({ client: w.human, store: w.store, now: w.t }, { routineId: rid, patch: { title: 'Mine' }, baseRevisionId: stale });
  assert.equal(r.code, 'conflict');
  assert.equal(r.currentRevisionId, w.pc.routines[rid].latestRevisionId);
  assert.equal((await w.store.get('record')).routines[rid], undefined);
  assert.equal(w.pc.routines[rid].title, 'Morning check');
});

test('保存の途中に照合が入っても人の直しを戻さない（照合は書く前に記録を読み直し、変わっていればその回は触らない）', async () => {
  const w = await setup();
  await w.save(P, rule('Requests'), null);
  await w.run();
  w.pc.disk.write(w.s.id, P, 'agent wrote this');
  const mine = rule('Requests', { note: 'human edit' });
  let saved;
  const out = await w.run({ beforeWrite: async () => { saved = await w.save(P, mine, sha256('agent wrote this'), { now: w.t + LOCK_MS + 1 }); } });
  assert.equal(saved.ok, true);
  assert.equal(out.reverted, 0);
  assert.equal(out.skipped, 1);
  assert.equal(w.file(P), mine);
  assert.equal((await w.run()).reverted, 0);
  assert.deepEqual(w.notes.filter(n => n.type === 'reverted'), []);
});

test('開いた後にほかの人が直していたら保存しない（記録も変えない）', async () => {
  const w = await setup();
  await w.save(P, rule('Requests'), null);
  const before = await w.store.get('record');
  const r = await w.save(P, rule('Requests', { note: 'late' }), sha256('something else'));
  assert.equal(r.code, 'conflict');
  assert.deepEqual(await w.store.get('record'), before);
  assert.equal((await w.save('rules/bad.md', 'x', null)).code, 'bad-path');
  assert.equal((await w.save(P, 'no frontmatter', sha256(w.file(P)))).code, 'bad-format');
});

test('人が消したルールは、本体への書き込みが落ちても次の照合が黙って消す', async () => {
  const w = await setup();
  const c = rule('Requests');
  await w.save(P, c, null);
  await w.run();
  const broken = { ...w.human, deleteFile: async () => { throw Object.assign(new Error('down'), { status: 503 }); } };
  const r = await w.save(P, null, sha256(c), { client: broken });
  assert.deepEqual([r.ok, r.pending], [true, true]);
  assert.equal(w.file(P), c);
  const out = await w.run();
  assert.equal(out.copied, 1);
  assert.equal(w.file(P), undefined);
  assert.deepEqual(w.notes, []);
});

test('always のルールは次の照合で担当の AGENTS.md の目印の間に入り（鳴らさない）、担当が書き換えると戻して鳴らす', async () => {
  const w = await setup();
  await w.save(rulePath('routing', 'always-one'), rule('Always one', { timing: 'always', agents: ['a1'] }), null);
  const out = await w.run();
  assert.equal(out.copied >= 2, true, 'a1 と a2 の節');
  assert.deepEqual(w.notes, []);
  const a1 = w.agents.files.a1;
  assert.ok(a1.startsWith('# A1\n\nkeep me'), '目印の外は触らない');
  assert.ok(extractRulesSection(a1).includes('### Always one'));
  assert.ok(!extractRulesSection(w.agents.files.a2).includes('Always one'), 'agents に無い担当には入らない');
  assert.equal(w.agents.files.p1, '# P1\n', 'process の担当には書かない');
  w.agents.files.a1 = a1.replace('Always one body', 'agent changed it');
  const back = await w.run();
  assert.equal(back.reverted, 1);
  assert.equal(w.agents.files.a1, a1);
  assert.deepEqual(w.notes.map(n => [n.type, n.kind, n.key]), [['reverted', 'agents', 'a1']]);
  // 全文を書く配り手が節を消した時も戻して鳴らす
  w.agents.files.a2 = '# A2 rewritten\n';
  await w.run();
  assert.ok(w.agents.files.a2.includes(RULES_MARK.begin));
  assert.equal(w.notes.at(-1).key, 'a2');
});

test('照合は回るたびに時刻を残し、45 分を超えたら鳴らす対象。読めなかった時は失敗を鳴らす', async () => {
  assert.equal(heartbeatAlarm(null, 0), true);
  assert.equal(heartbeatAlarm(0, HEARTBEAT_LIMIT_MS), false);
  assert.equal(heartbeatAlarm(0, HEARTBEAT_LIMIT_MS + 1), true);
  const w = await setup();
  w.pc.failNext = (m, p) => m === 'GET' && p === `/api/companies/c1/skills/${w.s.id}`;
  const out = await w.run();
  assert.equal(out.failed, 1);
  assert.equal(w.notes[0].type, 'failed');
  assert.equal(await w.store.get('heartbeat'), w.t, '失敗した回も時刻を残す');
  assert.equal(await w.store.get('lock'), null, 'lock は外す');
});

test('戻す書き込みが断られたら失敗を鳴らし、回数に数えない', async () => {
  const w = await setup();
  await w.save(P, rule('Requests'), null);
  await w.run();
  w.pc.disk.write(w.s.id, P, 'agent');
  w.pc.failNext = (m) => m === 'PATCH';
  const out = await w.run();
  assert.equal(out.failed, 1);
  assert.equal((await w.store.get('record')).reverts['file:' + P], undefined);
  assert.deepEqual(w.notes.map(n => n.type), ['failed']);
});

test('会社の業務ルールの skill は、あれば使い、無ければ作る', async () => {
  const pc = fakePaperclip();
  const c = createRulesClient({ base: 'http://pc', fetchFn: pc.fetchFn });
  const a = await ensureRulesSkill(c, 'c1');
  assert.equal(a.created, true);
  const b = await ensureRulesSkill(c, 'c1');
  assert.deepEqual([b.created, b.skill.id], [false, a.skill.id]);
});
