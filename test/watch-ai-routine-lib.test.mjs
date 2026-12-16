// AI の定期の仕事の見分け（ops/ai-routine-lib.mjs）の試験。例は 2026-12-22 に サーバー で読んだ実物の形（EX-32169・32181・31593）
// Tier A: 見分けを間違えると、持ち主に期限の問い・「止まっています」が出続ける（2026-12-22 の持ち主の指摘）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRoutineSelf, isAiRoutine, missingParents, PARENT_DEPTH } from '../plugins/watch/src/ai-routine-lib.mjs';

const sec = new Set(['sec']);
const routineRun = { id: 'R', identifier: 'EX-32169', title: '定期集計 のメールを書き出す', originKind: 'routine_execution', originId: 'rt1', parentId: null, assigneeAgentId: 'mail' };
const child = { id: 'C', identifier: 'EX-32181', title: '定期集計 12月22日号の未収録メールを確認する', originKind: 'manual', parentId: 'R', assigneeAgentId: 'mail', createdByAgentId: 'mail' };
const brief = { id: 'B', identifier: 'EX-31593', title: '今日の秘書 2026-12-21', originKind: 'manual', parentId: null, assigneeAgentId: 'sec' };

test('routine の回（originKind routine_execution）と今日の秘書（題の形 + 秘書の担当）は定期の仕事', () => {
  assert.equal(isRoutineSelf(routineRun, sec), true);
  assert.equal(isRoutineSelf(brief, sec), true);
  assert.equal(isRoutineSelf({ ...brief, assigneeAgentId: 'mail' }, sec), false, '秘書でない担当の同じ題は数えない');
  assert.equal(isRoutineSelf({ ...brief, title: '今日の秘書 2026-12-21 のメモ' }, sec), false, '題の形が違えば数えない');
  assert.equal(isRoutineSelf({ id: 'W', title: 'Qiita の枠へ記事を登録', originKind: 'plugin:aioffice.secretary:work', assigneeAgentId: 'blog' }, sec), false, '秘書が回した仕事は持ち主の依頼');
  assert.equal(isRoutineSelf({ id: 'M', title: '要対応: [Qiita] リマインダー', originKind: 'manual', assigneeAgentId: 'blog' }, sec), false);
  assert.equal(isRoutineSelf(null, sec), false);
});

test('routine の回の子（親をたどる）は定期の仕事・親が読めない時は決めない（null）', () => {
  const known = new Map([['R', routineRun]]);
  assert.equal(isAiRoutine(child, { secretaryIds: sec, parentOf: id => known.get(id) }), true);
  assert.equal(isAiRoutine(child, { secretaryIds: sec, parentOf: () => undefined }), null, '親が読めない');
  assert.equal(isAiRoutine(child, { secretaryIds: sec, parentOf: () => null }), false, '親が消えた');
  const grand = { id: 'G', parentId: 'C', originKind: 'manual', title: '孫' };
  assert.equal(isAiRoutine(grand, { secretaryIds: sec, parentOf: id => ({ C: child, R: routineRun })[id] }), true, '孫も');
  const ext = { id: 'E', parentId: 'P', originKind: 'manual', title: 'Qiita の枠へ記事を登録' };
  assert.equal(isAiRoutine(ext, { secretaryIds: sec, parentOf: () => ({ id: 'P', originKind: 'manual', parentId: null, title: 'メール' }) }), false, '親が人の依頼なら違う');
});

test('見回り・受信箱の整理の routine が作った外の作業の子（メールから・要対応）は定期の仕事に数えない（EX-29547・29863 の形）', () => {
  const triage = { id: 'T', identifier: 'EX-29545', title: '受信箱の整理 (8〜20 時の 2 時間おき・受信箱 0 を維持)', originKind: 'routine_execution', assigneeAgentId: 'mail' };
  const parentOf = id => ({ T: triage, R: routineRun })[id];
  const qiita = { id: 'Q', parentId: 'T', originKind: 'manual', createdByAgentId: 'mail', assigneeAgentId: 'blog', title: '要対応: [Qiita] MLOps アドベントカレンダー担当日のリマインダー', labels: [{ name: '要対応' }], description: '期限: 2026-12-20 23:59\n差出人: Qiita <noreply@example.test>\nGmail message id: abc0000000000006\n担当日の記事の準備状況を確認してください。' };
  assert.equal(isAiRoutine(qiita, { secretaryIds: sec, parentOf }), false);
  assert.equal(isAiRoutine({ ...qiita, labels: [] }, { secretaryIds: sec, parentOf }), false, 'ラベルが無くても本文の差出人・message id で外の作業');
  const mercari = { id: 'A', parentId: 'T', originKind: 'manual', createdByAgentId: 'ga', assigneeAgentId: 'ga', title: '総務: AirPods Pro発送期限12月20日', description: 'メルカリ発送依頼（Gmail abc0000000000007）、受信2026年12月17日21:2' };
  assert.equal(isAiRoutine(mercari, { secretaryIds: sec, parentOf }), false, '同じ担当が作った子でも、メールから来た依頼は外の作業');
  const briefMark = { ...child, description: '親課題 EX-32169 の続き。\n<!-- library-brief:begin v1 2026-12-21T21:10:10.854Z -->\n- 記録 abc0000000000006\n<!-- library-brief:end -->' };
  assert.equal(isAiRoutine(briefMark, { secretaryIds: sec, parentOf }), true, '図書室の添え書きの中の id は見ない');
  const cut = { ...child, description: '親課題 EX-32169 の続き。\n\n## 図書室から（自動で添えた写し）\n<!-- library-brief:begin v1 2026-12-21T21:10:10.854Z -->\n- 記録 abc0000000000006 の' };
  assert.equal(isAiRoutine(cut, { secretaryIds: sec, parentOf }), true, '一覧で切られて終わりの印の無い添え書きも見ない');
  assert.equal(isAiRoutine({ ...routineRun, description: 'Gmail message id: abc0000000000006' }, { secretaryIds: sec, parentOf }), true, 'routine の回そのものは印があっても定期の仕事');
});

// レビューの P3: 外の印で子を外すのは見回り・受信箱の整理の routine の子だけ。定期集計 の子の本文に message id が並んでも定期の仕事のまま（本文の偶然に頼らない）
test('定期集計 の子は本文に Gmail の message id・差出人が並んでも定期の仕事のまま（外の印は見回り・受信箱の整理の子だけで見る）', () => {
  const ids = { ...child, labels: [{ name: '要対応' }], description: '未収録のメール:\n- 差出人: 日経 <news@example.test> message id abc0000000000006\n- abc0000000000007' };
  assert.equal(isAiRoutine(ids, { secretaryIds: sec, parentOf: id => ({ R: routineRun })[id] }), true);
  const patrol = { id: 'T2', title: '総務の見回り（毎朝）', originKind: 'routine_execution', assigneeAgentId: 'ga' };
  assert.equal(isAiRoutine({ ...ids, parentId: 'T2' }, { secretaryIds: sec, parentOf: id => ({ T2: patrol })[id] }), false, '見回りの子なら外の作業');
});

test('親の読み残しを 1 つずつ返す（手元にある親は飛ばす・深さの上限）', () => {
  assert.deepEqual(missingParents(child, new Map()), ['R']);
  assert.deepEqual(missingParents(child, new Map([['R', routineRun]])), []);
  assert.deepEqual(missingParents(routineRun, new Map()), []);
  const chain = new Map(Array.from({ length: 10 }, (_, k) => [`p${k}`, { id: `p${k}`, parentId: `p${k + 1}` }]));
  assert.deepEqual(missingParents({ id: 'x', parentId: 'p0' }, chain), [], `深さ ${PARENT_DEPTH} より先は読まない`);
});
