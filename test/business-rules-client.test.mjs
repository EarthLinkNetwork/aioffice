// 業務ルールの本体の口（launcher/lib/business-rules/client.mjs）の試験。送る method・path・body を確かめる（形は本体 2026.1001.0 の routes を読んで合わせた）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRulesClient, PaperclipError, inventoryPaths } from '../packages/aioffice/launcher/lib/business-rules/client.mjs';
import { fakePaperclip } from './fixtures/fake-paperclip-rules.mjs';

const spy = (status = 200, body = {}) => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers }); return { ok: status < 400, status, text: async () => JSON.stringify(body) }; };
  return { calls, fetchFn };
};

test('口ごとの method・path・body', async () => {
  const s = spy();
  const c = createRulesClient({ base: 'http://pc:3100', fetchFn: s.fetchFn, headers: { cookie: 'k=v' } });
  await c.skills('c1');
  await c.skill('c1', 's1');
  await c.createSkill('c1', { name: 'N', slug: 'business-rules', markdown: '# x' });
  await c.readFile('c1', 's1', 'rules/a/b.md');
  await c.writeFile('c1', 's1', 'rules/a/b.md', 'text');
  await c.deleteFile('c1', 's1', 'rules/a/b.md');
  await c.versions('c1', 's1');
  await c.version('c1', 's1', 'v1');
  await c.routines('c1');
  await c.routine('r1');
  await c.routineRevisions('r1');
  await c.restoreRoutine('r1', 'rev1');
  await c.updateRoutine('r1', { title: 'T' }, 'rev2');
  const got = s.calls.map(x => [x.method, x.url.replace('http://pc:3100', ''), x.body]);
  assert.deepEqual(got, [
    ['GET', '/api/companies/c1/skills', undefined],
    ['GET', '/api/companies/c1/skills/s1', undefined],
    ['POST', '/api/companies/c1/skills', { name: 'N', slug: 'business-rules', description: null, markdown: '# x' }],
    ['GET', '/api/companies/c1/skills/s1/files?path=rules%2Fa%2Fb.md', undefined],
    ['PATCH', '/api/companies/c1/skills/s1/files', { path: 'rules/a/b.md', content: 'text' }], // label は受けない口なので送らない
    ['DELETE', '/api/companies/c1/skills/s1/files', { path: 'rules/a/b.md', target: 'file' }],
    ['GET', '/api/companies/c1/skills/s1/versions', undefined],
    ['GET', '/api/companies/c1/skills/s1/versions/v1', undefined],
    ['GET', '/api/companies/c1/routines', undefined],
    ['GET', '/api/routines/r1', undefined],
    ['GET', '/api/routines/r1/revisions', undefined],
    ['POST', '/api/routines/r1/revisions/rev1/restore', {}],
    ['PATCH', '/api/routines/r1', { title: 'T', baseRevisionId: 'rev2' }],
  ]);
  assert.equal(s.calls[0].headers.cookie, 'k=v', '書いた人の名義を呼ぶ側が渡す');
});

test('409 は conflict で、本体の details.currentRevisionId を持つ。届かない時は unreachable', async () => {
  const s = spy(409, { error: 'Routine was updated by someone else', details: { currentRevisionId: 'rev9' } });
  const c = createRulesClient({ base: 'http://pc', fetchFn: s.fetchFn });
  await assert.rejects(c.updateRoutine('r1', {}, 'rev1'), e => e instanceof PaperclipError && e.code === 'conflict' && e.currentRevisionId === 'rev9');
  const down = createRulesClient({ base: 'http://pc', fetchFn: async () => { throw new Error('ECONNREFUSED'); } });
  await assert.rejects(down.skills('c1'), e => e.code === 'unreachable');
  const nf = createRulesClient({ base: 'http://pc', fetchFn: spy(404, { error: 'Skill not found' }).fetchFn });
  await assert.rejects(nf.skill('c1', 'x'), e => e.code === 'not-found' && e.status === 404);
});

test('偽の本体で: 中身が変わった時だけ版ができ、版は全文の写しを持つ', async () => {
  const pc = fakePaperclip();
  const s = pc.addSkill('c1', 'business-rules');
  const c = createRulesClient({ base: 'http://pc', fetchFn: pc.fetchFn });
  await c.writeFile('c1', s.id, 'rules/a/x.md', 'one');
  await c.writeFile('c1', s.id, 'rules/a/x.md', 'one');
  const vs = await c.versions('c1', s.id);
  assert.equal(vs.length, 2, '作った時の版 + 1 回の直し（同じ中身では版を作らない）');
  assert.equal(vs[0].fileInventory.find(f => f.path === 'rules/a/x.md').content, 'one');
  assert.deepEqual(inventoryPaths(await c.skill('c1', s.id)), ['SKILL.md', 'rules/a/x.md']);
});
