// 予定とタスク: 守りの芯（仕様 2 の 23〜29）。1 つの共通の条件（持ち主が自分、または自分への公開がある）と、だれが何をできるかの表
import test from 'node:test';
import assert from 'node:assert/strict';
import { viewerOf, rosterOf, scopeOf, audienceOf, PERMISSIONS, ACTIONS, can, statusAction, moveCheck, assignCheck, shareCheck, unassignOnShareEnd, allowedMentions, isUserId, DENY_NO_USER } from '../plugins/tasks/src/lib/guard.mjs';

const roster = rosterOf({ people: { owner1: { name: 'Owner' }, mate1: { name: 'Mate' }, mate2: { name: 'Other' }, 'bad id!': { name: 'x' } }, companyOwners: { c1: 'owner1', c2: 'nobody', c3: 'mate1' } });
const proj = { id: 'proj0001', ownerUserId: 'owner1', isInbox: false };
const inbox = { id: 'inbox001', ownerUserId: 'owner1', isInbox: true };
const shares = [{ projectId: 'proj0001', userId: 'mate1', role: 'edit' }, { projectId: 'proj0001', userId: 'mate2', role: 'view' }];

test('見ている人は actor の userId だけ: userId の無い actor・文字 board・local-board・担当は 403', () => {
  assert.deepEqual(viewerOf({ actorType: 'user', userId: 'owner1' }), { ok: true, userId: 'owner1' });
  for (const a of [null, {}, { actorType: 'user' }, { actorType: 'user', userId: 'board' }, { actorType: 'user', userId: 'local-board' }, { actorType: 'user', userId: '' }, { actorType: 'agent', agentId: 'a1', userId: 'owner1' }, { actorType: 'user', userId: 'a b' }]) {
    const r = viewerOf(a);
    assert.equal(r.ok, false, JSON.stringify(a));
    assert.equal(r.status, 403);
  }
  assert.equal(DENY_NO_USER.code, 'no_user');
  assert.equal(isUserId('board'), false);
});

test('名簿: 形の違う id は載らない・会社の持ち主は名簿に在る人だけ', () => {
  assert.deepEqual(roster.ids().sort(), ['mate1', 'mate2', 'owner1']);
  assert.equal(roster.nameOf('mate1'), 'Mate');
  assert.equal(roster.companyOwner('c1'), 'owner1');
  assert.equal(roster.companyOwner('c2'), null);
  assert.equal(rosterOf({}).ids().length, 0);
});

test('1 つの共通の条件: 行の判定（role・sees・writes）', () => {
  const as = u => scopeOf(u, roster);
  assert.equal(as('owner1').role(proj, shares), 'owner');
  assert.equal(as('mate1').role(proj, shares), 'edit');
  assert.equal(as('mate2').role(proj, shares), 'view');
  assert.equal(as('mate2').writes(proj, shares), false);
  assert.equal(as('mate1').writes(proj, shares), true);
  assert.equal(as('stranger').sees(proj, shares), false, '公開の無い人');
  assert.equal(as('mate1').sees(inbox, [{ projectId: 'inbox001', userId: 'mate1', role: 'edit' }]), false, '受け皿は持ち主だけ');
  assert.equal(as('owner1').sees(inbox, []), true);
  // 名簿から外れた人への公開は無い物として扱う
  const gone = scopeOf('mate1', rosterOf({ people: { owner1: {} } }));
  assert.equal(gone.shareKey, '');
  assert.equal(gone.sees(proj, shares), false);
  assert.throws(() => scopeOf('board', roster));
  assert.throws(() => scopeOf('owner1', null));
});

test('1 つの共通の条件: SQL の断片は値を埋めず $n で渡す・名簿から外れた人は公開の key が空になる', () => {
  const s = scopeOf('mate1', roster);
  assert.deepEqual(s.params, ['mate1', 'mate1']);
  assert.deepEqual(s.editParams, ['mate1', 'mate1', 'edit']);
  const w = s.where('ns', 'p', 3);
  assert.match(w, /p\.owner_user_id = \$3/);
  assert.match(w, /gs\.user_id = \$4/);
  assert.ok(!w.includes('mate1'));
  assert.match(s.whereEdit('ns', 'p', 1), /gs\.role = \$3/);
  assert.match(s.roleSql('ns', 'p', 1), /CASE WHEN p\.owner_user_id = \$1 THEN 'owner'/);
  assert.deepEqual(scopeOf('mate1', rosterOf({ people: {} })).params, ['mate1', '']);
});

test('見える人: 持ち主と名簿に在る公開の相手・受け皿は持ち主だけ', () => {
  assert.deepEqual(audienceOf(proj, [...shares, { projectId: 'proj0001', userId: 'gone1', role: 'view' }], roster), [{ userId: 'owner1', role: 'owner' }, { userId: 'mate1', role: 'edit' }, { userId: 'mate2', role: 'view' }]);
  assert.deepEqual(audienceOf(inbox, shares, roster), [{ userId: 'owner1', role: 'owner' }]);
});

// 仕様 24 の表（持ち主・編集もできる相手・見るだけの相手・担当になった人）。'mine' = 自分が足した物だけ
const TABLE = {
  see: [true, true, true, true], export: [true, true, true, true],
  item_add: [true, true, false, false], item_duplicate: [true, true, false, false], item_edit: [true, true, false, false],
  item_status: [true, true, false, true], comment_add: [true, true, false, true],
  note_add: [true, true, false, true], note_decide: [true, true, false, false],
  file_add: [true, true, false, false], file_remove: [true, 'mine', false, false],
  label_toggle: [true, true, false, false], label_manage: [true, false, false, false],
  assign_user: [true, true, false, false], handoff_ai: [true, true, false, false], item_archive: [true, true, false, false],
  item_reparent: [true, true, false, false], item_move: [true, true, false, false],
  share_manage: [true, false, false, false], project_manage: [true, false, false, false], undo: [true, true, false, true],
};
test('だれが何をできるか: 仕様 24 の表と同じ（行の数も同じ）', () => {
  assert.deepEqual([...ACTIONS].sort(), Object.keys(TABLE).sort());
  for (const [a, [o, e, v, as]] of Object.entries(TABLE)) assert.deepEqual([PERMISSIONS[a].owner, PERMISSIONS[a].edit, PERMISSIONS[a].view, PERMISSIONS[a].assignee], [o, e, v, as], a);
});

test('can: 表に無い操作・役は断る・見るだけでも自分が担当なら状態とコメントはできる・添付を外すのは自分が足した物だけ', () => {
  assert.equal(can('nope', { role: 'owner' }).reason, 'unknown_action');
  assert.equal(can('see', { role: null }).status, 404, '見えない物は在るかどうかも返さない');
  assert.equal(can('item_status', { role: 'view' }).ok, false);
  assert.equal(can('item_status', { role: 'view', assignee: true }).ok, true);
  assert.equal(can('comment_add', { role: 'view', assignee: true }).ok, true);
  assert.equal(can('item_edit', { role: 'view', assignee: true }).ok, false);
  assert.equal(can('file_remove', { role: 'edit', mine: false }).reason, 'not_yours');
  assert.equal(can('file_remove', { role: 'edit', mine: true }).ok, true);
  assert.equal(can('share_manage', { role: 'edit' }).reason, 'owner_only');
  assert.equal(can('item_add', { role: 'view' }).reason, 'view_only');
  assert.equal(can('item_status', { role: 'view' }).reason, 'view_only_not_assignee');
  for (const [a, row] of Object.entries(TABLE)) for (const [i, role] of ['owner', 'edit', 'view'].entries()) {
    const want = row[i] === true;
    if (row[i] === 'mine') continue;
    assert.equal(can(a, { role }).ok, want, `${a} ${role}`);
  }
  assert.equal(statusAction('todo', 'cancelled'), 'item_archive', '取りやめは「しまう」と同じ行');
  assert.equal(statusAction('cancelled', 'todo'), 'item_archive');
  assert.equal(statusAction('todo', 'done'), 'item_status');
});

test('別のプロジェクトへ移す: 元と先の両方に書ける人だけ・見えなくなる人が出る移動は元の持ち主だけ・見える人が増える移動は確かめる', () => {
  const A = [{ userId: 'owner1' }, { userId: 'mate1' }];
  const B = [{ userId: 'mate1' }];
  assert.equal(moveCheck({ srcRole: 'view', dstRole: 'owner', srcAudience: A, dstAudience: B }).reason, 'move_needs_write_on_both');
  assert.equal(moveCheck({ srcRole: 'edit', dstRole: 'owner', srcAudience: A, dstAudience: B }).reason, 'move_hides_from_others', '相手が持ち主のタスクを自分だけのプロジェクトへ持ち出す');
  const ok = moveCheck({ srcRole: 'owner', dstRole: 'owner', srcAudience: B, dstAudience: A });
  assert.deepEqual([ok.ok, ok.needsConfirm, ok.gained], [true, true, ['owner1']]);
  assert.equal(moveCheck({ srcRole: null, dstRole: 'owner', srcAudience: A, dstAudience: A }).status, 404);
  assert.equal(moveCheck({ srcRole: 'owner', dstRole: 'owner', srcAudience: A, dstAudience: A }).needsConfirm, false);
});

test('人の担当: 見える人だけ・見えない人は「先に公開しますか」（持ち主）か「持ち主に公開を頼んでください」（編集の相手）', () => {
  const aud = audienceOf(proj, [shares[0]], roster);
  assert.equal(assignCheck({ role: 'owner', audience: aud, assigneeUserId: 'mate1', roster }).ok, true);
  assert.equal(assignCheck({ role: 'owner', audience: aud, assigneeUserId: null, roster }).ok, true, '外す');
  assert.deepEqual([assignCheck({ role: 'owner', audience: aud, assigneeUserId: 'mate2', roster }).code, assignCheck({ role: 'owner', audience: aud, assigneeUserId: 'mate2', roster }).ask], ['assignee_cannot_see', 'share_first']);
  assert.equal(assignCheck({ role: 'edit', audience: aud, assigneeUserId: 'mate2', roster }).ask, 'ask_owner');
  assert.equal(assignCheck({ role: 'owner', audience: aud, assigneeUserId: 'stranger', roster }).code, 'unknown_person');
  assert.equal(assignCheck({ role: 'view', audience: aud, assigneeUserId: 'mate1', roster }).ok, false);
});

test('公開: 持ち主だけ・相手は名簿の人だけ・自分自身と受け皿は断る・新しい相手は確かめる', () => {
  const aud = audienceOf(proj, [], roster);
  const r = shareCheck({ role: 'owner', project: proj, audience: aud, targetUserId: 'mate1', shareRole: 'view', roster });
  assert.deepEqual([r.ok, r.needsConfirm, r.gained], [true, true, ['mate1']]);
  assert.equal(shareCheck({ role: 'owner', project: proj, audience: audienceOf(proj, shares, roster), targetUserId: 'mate1', shareRole: 'view', roster }).needsConfirm, false, '種類を変えるだけ');
  assert.equal(shareCheck({ role: 'edit', project: proj, audience: aud, targetUserId: 'mate2', shareRole: 'view', roster }).reason, 'owner_only');
  assert.equal(shareCheck({ role: 'owner', project: inbox, audience: aud, targetUserId: 'mate1', shareRole: 'view', roster }).code, 'inbox_not_shareable');
  assert.equal(shareCheck({ role: 'owner', project: proj, audience: aud, targetUserId: 'owner1', shareRole: 'view', roster }).code, 'self_share');
  assert.equal(shareCheck({ role: 'owner', project: proj, audience: aud, targetUserId: 'stranger', shareRole: 'view', roster }).code, 'unknown_person');
  assert.equal(shareCheck({ role: 'owner', project: proj, audience: aud, targetUserId: 'mate1', shareRole: 'admin', roster }).code, 'bad_input');
});

test('口の答えの形: 判定の断りをそのまま渡せる・501 と 404 は中身を返さない', async () => {
  const { ok, fail, NOT_IMPLEMENTED, NOT_FOUND } = await import('../plugins/tasks/src/lib/reply.mjs');
  assert.deepEqual(ok({ items: [] }), { status: 200, body: { ok: true, items: [] } });
  assert.deepEqual(fail(can('share_manage', { role: 'edit' })), { status: 403, body: { ok: false, error: 'forbidden', reason: 'owner_only' } });
  assert.deepEqual(fail(DENY_NO_USER), { status: 403, body: { ok: false, error: 'no_user', reason: 'this route needs a signed-in person' } });
  assert.equal(NOT_IMPLEMENTED.status, 501);
  assert.equal(NOT_FOUND.status, 404);
});

test('公開をやめた時に担当なしへ戻す物・名指しできるのは見える人だけ', () => {
  assert.deepEqual(unassignOnShareEnd([{ id: 'a', assigneeUserId: 'mate1' }, { id: 'b', assigneeUserId: 'owner1' }], 'mate1'), ['a']);
  assert.deepEqual(allowedMentions(['mate1', 'stranger', 'owner1', 'mate1'], audienceOf(proj, shares, roster), 'owner1'), ['mate1']);
});
