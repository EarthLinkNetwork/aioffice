// 予定とタスク: 階層の木と完了率（仕様 2 の 1・8〜12。10 の例の表をそのまま入力と期待にする）
import test from 'node:test';
import assert from 'node:assert/strict';
import { indexItems, progressOfItem, progressOfProject, progressOf, counts, depthOf, heightOf, subtreeIds, ancestorsOf, checkPlacement, flattenTreeInput, duplicatePlan, sortKeyBetween, sortKeyAtEnd, listRows, kanbanColumns } from '../plugins/tasks/src/lib/tree.mjs';

let n = 0;
const P = 'proj0001';
const t = (status, extra = {}) => ({ id: `it${String(n++).padStart(6, '0')}`, projectId: P, parentId: null, kind: 'task', status, sortKey: n, archivedAt: null, ...extra });
const ev = (extra = {}) => t('todo', { kind: 'event', startsAt: '2026-12-20T01:00:00Z', ...extra });

// 10 の例の表: [例, 8 の数字, 9 の数字, 併せて出す物]
test('例 あ: 子 5（完了 2・未着手 2・進行中 1）・孫なし → 2/5（40%）・孫まで 2/5（40%）・併せて出す物なし', () => {
  const root = t('todo');
  const kids = ['done', 'done', 'todo', 'todo', 'doing'].map(s => t(s, { parentId: root.id }));
  const p = progressOfItem(indexItems([root, ...kids]), root.id);
  assert.deepEqual([p.done, p.total, p.percent], [2, 5, 40]);
  assert.deepEqual([p.leafDone, p.leafTotal, p.leafPercent], [2, 5, 40]);
  assert.equal(p.bar, true);
  assert.equal(p.parentDoneOpen, 0);
  assert.equal(p.askComplete, false);
});

test('例 い: 未着手の 1 つに孫 2（完了 1・未着手 1）→ 親 2/5（40%）・その子 1/2（50%）・孫まで 親 3/6（50%）', () => {
  const root = t('todo');
  const kids = ['done', 'done', 'todo', 'todo', 'doing'].map(s => t(s, { parentId: root.id }));
  const grand = ['done', 'todo'].map(s => t(s, { parentId: kids[2].id }));
  const idx = indexItems([root, ...kids, ...grand]);
  const p = progressOfItem(idx, root.id);
  assert.deepEqual([p.done, p.total, p.percent], [2, 5, 40]);
  assert.deepEqual([p.leafDone, p.leafTotal, p.leafPercent], [3, 6, 50]);
  const c = progressOfItem(idx, kids[2].id);
  assert.deepEqual([c.done, c.total, c.percent], [1, 2, 50]);
  assert.equal(p.parentDoneOpen, 0);
});

test('例 う: 子 5（完了 2・進行中 1・取りやめ 1（下に孫 2）・しまった 1）と予定 1 → 2/3（67%）・孫まで 2/3（67%）', () => {
  const root = t('doing');
  const done1 = t('done', { parentId: root.id }); const done2 = t('done', { parentId: root.id });
  const doing = t('doing', { parentId: root.id });
  const cancelled = t('cancelled', { parentId: root.id });
  const g = ['done', 'todo'].map(s => t(s, { parentId: cancelled.id }));
  const archived = t('todo', { parentId: root.id, archivedAt: '2026-12-01T00:00:00Z' });
  const e = ev({ parentId: root.id });
  const p = progressOfItem(indexItems([root, done1, done2, doing, cancelled, ...g, archived, e]), root.id);
  assert.deepEqual([p.done, p.total, p.percent], [2, 3, 67]);
  assert.deepEqual([p.leafDone, p.leafTotal, p.leafPercent], [2, 3, 67]);
  assert.equal(p.parentDoneOpen, 0);
});

test('例 え: 親が完了・子 3（完了 1・未着手 1・待ち 1）→ 1/3（33%）・孫まで 1/3・「親は完了・子が 2 つ残っています」', () => {
  const root = t('done');
  const kids = ['done', 'todo', 'waiting'].map(s => t(s, { parentId: root.id }));
  const p = progressOfItem(indexItems([root, ...kids]), root.id);
  assert.deepEqual([p.done, p.total, p.percent], [1, 3, 33]);
  assert.deepEqual([p.leafDone, p.leafTotal, p.leafPercent], [1, 3, 33]);
  assert.equal(p.bar, true);
  assert.equal(p.parentDoneOpen, 2);
  assert.equal(p.askComplete, false);
});

test('例 お: 子 0（下に予定 2 だけ）→ 棒なし・状態だけ', () => {
  const root = t('todo');
  const p = progressOfItem(indexItems([root, ev({ parentId: root.id }), ev({ parentId: root.id })]), root.id);
  assert.equal(p.bar, false);
  assert.equal(p.total, 0);
  assert.equal(p.percent, null);
  assert.equal(p.leafPercent, null);
  assert.equal(p.parentDoneOpen, 0);
});

test('端の決まり: 完了にした親の下の開いた末端は未完了のまま数える・子が全部終わった親は「完了にしますか」・プロジェクトも同じ関数', () => {
  const a = t('done'); const a1 = t('todo', { parentId: a.id }); const b = t('todo'); const b1 = t('done', { parentId: b.id });
  const idx = indexItems([a, a1, b, b1]);
  const pr = progressOfProject(idx, P);
  assert.deepEqual([pr.done, pr.total, pr.percent], [1, 2, 50]);
  assert.deepEqual([pr.leafDone, pr.leafTotal], [1, 2], 'a は完了だが下の a1 は開いた末端');
  assert.equal(progressOfItem(idx, b.id).askComplete, true);
  assert.equal(progressOfItem(idx, a.id).parentDoneOpen, 1);
  assert.equal(counts({ kind: 'task', status: 'waiting', archivedAt: null }), true, '待ちは未完了として分母に入る');
  assert.equal(counts({ kind: 'event', status: 'todo' }), false);
  // 絞り込みは効かない: 同じ index から数える（呼ぶ側が絞った並びを渡しても、子は index から引く）
  assert.deepEqual(progressOf(idx, idx.rootsOf(P)).total, 2);
});

test('段・高さ・下の木・上の親', () => {
  const a = t('todo'); const b = t('todo', { parentId: a.id }); const c = t('todo', { parentId: b.id }); const d = t('todo', { parentId: a.id });
  const idx = indexItems([a, b, c, d]);
  assert.equal(depthOf(idx, c.id), 3);
  assert.equal(heightOf(idx, a.id), 3);
  assert.deepEqual(subtreeIds(idx, a.id), [a.id, b.id, c.id, d.id]);
  assert.deepEqual(ancestorsOf(idx, c.id).map(x => x.id), [b.id, a.id]);
});

test('置けるか: 子は親と同じプロジェクト・予定は子を持たない・自分の下へ動かせない・段は 12 まで', () => {
  const chain = [t('todo')];
  for (let i = 1; i < 12; i++) chain.push(t('todo', { parentId: chain[i - 1].id }));
  const e = ev();
  const other = t('todo', { projectId: 'proj0002' });
  const idx = indexItems([...chain, e, other]);
  assert.equal(checkPlacement({ index: idx, item: { kind: 'task' }, parentId: chain[10].id, projectId: P }).ok, true, '12 段目');
  assert.equal(checkPlacement({ index: idx, item: { kind: 'task' }, parentId: chain[11].id, projectId: P }).code, 'too_deep', '13 段目は断る');
  assert.equal(checkPlacement({ index: idx, item: { kind: 'task' }, parentId: e.id, projectId: P }).code, 'event_has_no_children');
  assert.equal(checkPlacement({ index: idx, item: { kind: 'task' }, parentId: other.id, projectId: P }).code, 'parent_other_project');
  assert.equal(checkPlacement({ index: idx, item: chain[0], parentId: chain[3].id, projectId: P, height: 12 }).code, 'cycle');
  assert.equal(checkPlacement({ index: idx, item: { kind: 'event' }, parentId: null, projectId: P, height: 2 }).code, 'event_has_no_children');
  assert.equal(checkPlacement({ index: idx, item: { kind: 'task' }, parentId: 'missing1', projectId: P }).status, 404);
  assert.equal(checkPlacement({ index: idx, item: { kind: 'task' }, parentId: chain[0].id, projectId: P, height: 12 }).code, 'too_deep', '木ごと動かす時は高さも数える');
});

test('まとめて登録: 親が先の平らな並び・段と件数の上限・予定の子は断る', () => {
  const r = flattenTreeInput([{ title: '準備', children: [{ title: '会場' }, { title: '印刷', children: [{ title: '入稿' }] }, { title: '集客' }] }]);
  assert.ok(r.ok);
  assert.deepEqual(r.rows.map(x => [x.n, x.parentN, x.depth, x.input.title]), [[0, null, 1, '準備'], [1, 0, 2, '会場'], [2, 0, 2, '印刷'], [3, 2, 3, '入稿'], [4, 0, 2, '集客']]);
  assert.equal(flattenTreeInput([{ title: 'a', kind: 'event', children: [{ title: 'b' }] }]).code, 'event_has_no_children');
  assert.equal(flattenTreeInput([]).code, 'bad_input');
  assert.equal(flattenTreeInput(Array.from({ length: 3 }, () => ({ title: 'x' })), { max: 2 }).code, 'too_many');
  let deep = { title: 'x' }; for (let i = 0; i < 12; i++) deep = { title: 'x', children: [deep] };
  assert.equal(flattenTreeInput([deep]).code, 'too_deep');
});

test('複製: 題・メモ・ラベル・優先度・階層・繰り返しを写し、状態は未着手・担当は写さない・しまった物と取りやめは写さない', () => {
  const a = t('done', { title: 'A', note: 'n', priority: 'high', labelIds: ['lab00001'], assigneeUserId: 'u2', recur: { freq: 'weekly', every: 1, until: null } });
  const b = t('doing', { parentId: a.id, title: 'B' });
  const c = t('cancelled', { parentId: a.id, title: 'C' });
  const d = t('todo', { parentId: a.id, title: 'D', archivedAt: '2026-12-01T00:00:00Z' });
  const plan = duplicatePlan(indexItems([a, b, c, d]), a.id, { newId: i => `new${String(i).padStart(5, '0')}`, projectId: 'proj0009', titleOf: x => `${x} (copy)` });
  assert.deepEqual(plan.map(x => [x.id, x.parentId, x.title, x.status]), [['new00000', null, 'A (copy)', 'todo'], ['new00001', 'new00000', 'B', 'todo']]);
  assert.equal(plan[0].priority, 'high');
  assert.deepEqual(plan[0].labelIds, ['lab00001']);
  assert.equal(plan[0].assigneeUserId, undefined);
  assert.equal(plan[0].projectId, 'proj0009');
});

test('手で並べた順の鍵', () => {
  assert.equal(sortKeyBetween(1, 2), 1.5);
  assert.equal(sortKeyBetween(null, 2), 1);
  assert.equal(sortKeyBetween(3, null), 4);
  assert.equal(sortKeyBetween(null, null), 0);
  assert.equal(sortKeyAtEnd([{ sortKey: 3 }, { sortKey: 7 }]), 8);
  assert.equal(sortKeyAtEnd([]), 0);
});

test('リストの行: 閉じた行の下は出さない・絞り込みに当たった物と上の親だけ・完了をたたむ', () => {
  const a = t('todo', { title: 'A' }); const a1 = t('done', { parentId: a.id }); const a2 = t('todo', { parentId: a.id, title: 'hit' }); const b = t('todo');
  const idx = indexItems([a, a1, a2, b]);
  assert.deepEqual(listRows(idx, { roots: idx.rootsOf(P) }).rows.map(r => r.item.id), [a.id, a1.id, a2.id, b.id]);
  assert.deepEqual(listRows(idx, { roots: idx.rootsOf(P), collapsed: new Set([a.id]) }).rows.map(r => r.item.id), [a.id, b.id]);
  const m = listRows(idx, { roots: idx.rootsOf(P), match: new Set([a2.id]) });
  assert.deepEqual(m.rows.map(r => [r.item.id, r.dim]), [[a.id, true], [a2.id, false]]);
  const f = listRows(idx, { roots: idx.rootsOf(P), foldDone: true });
  assert.deepEqual(f.rows.map(r => r.item.id), [a.id, a2.id, b.id]);
  assert.equal(f.rows[0].foldedDone, 1);
  assert.equal(f.rows[0].progress.total, 2, '畳んでも完了率は全部で数える');
});

test('カンバン: 列は状態・予定と取りやめとしまった物は出さない・札に親の名前と完了率', () => {
  const a = t('doing', { title: 'Parent' }); const a1 = t('todo', { parentId: a.id }); const e = ev(); const c = t('cancelled'); const z = t('done', { archivedAt: '2026-12-01T00:00:00Z' });
  const items = [a, a1, e, c, z];
  const k = kanbanColumns(indexItems(items), items);
  assert.deepEqual(Object.keys(k), ['todo', 'doing', 'waiting', 'done']);
  assert.deepEqual(k.doing.map(x => x.item.id), [a.id]);
  assert.equal(k.todo[0].parentTitle, 'Parent');
  assert.equal(k.doing[0].progress.total, 1);
  assert.equal(k.done.length, 0);
});
