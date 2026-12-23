// AI カンパニーの worker の認可（enter で member でない会社を断る・ログインしていないと断る）と、
// 見る範囲（scopes）が会社をまたぐ覚え書きから member の会社だけ返すことの単体テスト。
// 仕様: docs/design/2026-12-19-ai-company-console.md §完了の条件。本体を呼ばない fake ctx で確かめる（board のテストと同じ方式）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHandlers, NotAMemberError, NotLoggedInError } from '../plugins/ai-company/src/worker.mjs';
import { isActiveUserMember, viewScopes } from '../plugins/ai-company/src/scope-lib.mjs';

function makeCtx({ members = {}, companies = {} } = {}) {
  const store = new Map();
  const key = p => `${p.scopeKind}:${p.scopeId}:${p.namespace}:${p.stateKey}`;
  return {
    _store: store,
    state: {
      get: async p => (store.has(key(p)) ? store.get(key(p)) : null),
      set: async (p, v) => { store.set(key(p), v); },
      delete: async p => { store.delete(key(p)); },
    },
    access: { members: { list: async ({ companyId }) => members[companyId] || [] } },
    companies: { get: async companyId => companies[companyId] || null },
  };
}
const user = (uid, status = 'active') => ({ principalType: 'user', status, principalId: uid });
const ctxOf = (companyId, userId) => ({ companyId, actor: userId ? { type: 'user', userId } : { type: 'agent', agentId: 'a1' } });

test('enter: member の会社には入れて、覚え書きに足される', async () => {
  const ctx = makeCtx({ members: { CO1: [user('u-a'), user('u-other')] }, companies: { CO1: { id: 'CO1', name: '会社A' } } });
  const h = createHandlers(ctx);
  const r = await h.actions.enter({ prefix: '1e807f4c' }, ctxOf('CO1', 'u-a'));
  assert.equal(r.ok, true);
  assert.equal(r.company.name, '会社A');
  assert.equal(r.company.prefix, '1e807f4c');
  const scopes = await h.actions.scopes({}, ctxOf('CO1', 'u-a'));
  assert.deepEqual(scopes.companies.map(c => c.companyId), ['CO1']);
  assert.equal(scopes.companies[0].active, true);
});

test('enter: member でない会社は worker の口で断る（画面で隠すだけでない）', async () => {
  const ctx = makeCtx({ members: { CO_A: [user('u-a')] }, companies: { CO_A: { id: 'CO_A', name: '会社A' } } });
  const h = createHandlers(ctx);
  await assert.rejects(() => h.actions.enter({ prefix: 'x' }, ctxOf('CO_A', 'u-b')), NotAMemberError);
});

test('enter: ログインしていない（user の actor でない）と断る', async () => {
  const ctx = makeCtx({ members: { CO1: [user('u-a')] } });
  const h = createHandlers(ctx);
  await assert.rejects(() => h.actions.enter({}, ctxOf('CO1', null)), NotLoggedInError);
});

test('enter: 一度 member だった会社から外れたら、覚え書きから消えて断られる', async () => {
  const ctx = makeCtx({ members: { CO1: [user('u-a')] }, companies: { CO1: { id: 'CO1', name: '会社A' } } });
  const h = createHandlers(ctx);
  await h.actions.enter({ prefix: 'p1' }, ctxOf('CO1', 'u-a'));
  let s = await h.actions.scopes({}, ctxOf('CO1', 'u-a'));
  assert.equal(s.companies.length, 1);
  ctx.access.members.list = async () => [];
  await assert.rejects(() => h.actions.enter({ prefix: 'p1' }, ctxOf('CO1', 'u-a')), NotAMemberError);
  s = await h.actions.scopes({}, ctxOf('CO1', 'u-a'));
  assert.equal(s.companies.length, 0);
});

test('scopes: 複数の会社を開くと、見る範囲が会社をまたいで増える（収束）', async () => {
  const ctx = makeCtx({
    members: { CO_A: [user('u-a')], CO_B: [user('u-a'), user('u-b')], CO_ALL: [user('u-a'), user('u-b')] },
    companies: { CO_A: { id: 'CO_A', name: '会社A' }, CO_B: { id: 'CO_B', name: '会社B' }, CO_ALL: { id: 'CO_ALL', name: '全社' } },
  });
  const h = createHandlers(ctx);
  await h.actions.enter({ prefix: 'a' }, ctxOf('CO_A', 'u-a'));
  await h.actions.enter({ prefix: 'b' }, ctxOf('CO_B', 'u-a'));
  await h.actions.enter({ prefix: 'all' }, ctxOf('CO_ALL', 'u-a'));
  const s = await h.actions.scopes({}, ctxOf('CO_ALL', 'u-a'));
  assert.deepEqual(s.companies.map(c => c.name).sort(), ['会社A', '会社B', '全社']);
  await h.actions.enter({ prefix: 'b' }, ctxOf('CO_B', 'u-b'));
  const sn = await h.actions.scopes({}, ctxOf('CO_B', 'u-b'));
  assert.deepEqual(sn.companies.map(c => c.name), ['会社B']);
});

test('settings: 会社の設定を、画面に要る形だけにして返す（会社が要る）', async () => {
  const ctx = makeCtx();
  ctx.config = { get: async companyId => (companyId === 'CO1' ? { officeUrl: '/x/?co=a', secretThing: '出さない', departments: [{ name: '管理', agentIds: ['a1'] }] } : null) };
  const h = createHandlers(ctx);
  assert.deepEqual(await h.data.settings({ companyId: 'CO1' }), { officeUrl: '/x/?co=a', dailyUrl: null, dailyEmbed: false, departments: [{ name: '管理', agentIds: ['a1'] }], frames: [], hiddenFrames: [] });
  assert.deepEqual((await h.data.settings({ companyId: 'CO2' })).frames, [], '設定の無い会社は空の形');
  await assert.rejects(() => h.data.settings({}), /companyId is required/);
});

test('scope-lib: isActiveUserMember は active な user だけを認める', () => {
  const ms = [user('u1'), user('u2', 'suspended'), { principalType: 'agent', status: 'active', principalId: 'u1' }];
  assert.equal(isActiveUserMember(ms, 'u1'), true);
  assert.equal(isActiveUserMember(ms, 'u2'), false);
  assert.equal(isActiveUserMember(ms, 'nope'), false);
  assert.equal(isActiveUserMember(ms, ''), false);
});

test('scope-lib: viewScopes は member の会社だけ・prefix と active を付ける', () => {
  const rows = [
    { company: { id: 'A', name: '会社A' }, members: [user('u')] },
    { company: { id: 'B', name: '会社B' }, members: [user('other')] },
  ];
  const out = viewScopes({ companiesWithMembers: rows, userId: 'u', prefixes: { A: 'pa' }, activeCompanyId: 'A' });
  assert.deepEqual(out, [{ companyId: 'A', name: '会社A', prefix: 'pa', active: true }]);
});
