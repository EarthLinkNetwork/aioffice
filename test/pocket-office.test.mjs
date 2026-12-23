import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { brief, groupToday, schedule, references, parentOf } from '../apps/mobile/src/chat/desk.ts';
test('本人の予定を二重に数えず、別の人と取りやめた仕事を出さない', () => {
  const a = { id: '1', kind: 'task', status: 'waiting', assigneeUserId: 'me' },
    b = { ...a, id: '2', assigneeUserId: 'other' };
  const t = groupToday(
    { due: [a, b], mine: [a, { ...a, id: '4', archived: true }], doing: [{ ...a, id: '5', status: 'done' }] },
    'me',
  );
  assert.deepEqual(
    t.flatMap((g) => g.items.map((i) => i.id)),
    ['1'],
  );
  assert.equal(t[0].title, '返事・確認待ち');
});
test('完了は明示された工程だけ。引用文や本人発言を提案にしない', () => {
  const a = { role: 'agent', text: '## 来週の会議\n- [x] 予定を照合\n- [ ] 見積もり\n提案：日程を決める' };
  assert.deepEqual(
    brief(a).steps.map((s) => s.done),
    [true, false],
  );
  assert.equal(brief(a).proposal, '日程を決める');
  assert.equal(brief({ ...a, role: 'me' }), null);
  assert.equal(brief({ ...a, text: '> 提案：送る' }).proposal, '');
  assert.equal(brief({ ...a, text: '了解です' }).steps.length, 0);
});
test('資料は表示可能な会話と明示された親だけを使う', () => {
  const msg = { id: 'm1', role: 'agent', text: '資料：日程の比較\n親タスクID: abc123\n本文' };
  assert.equal(references([msg, msg, { ...msg, id: 'm2', role: 'me' }]).length, 1);
  assert.equal(parentOf(msg, [{ id: 'abc123', kind: 'task' }]).id, 'abc123');
  assert.equal(parentOf({ ...msg, text: '日程の比較' }, [{ id: 'abc123', title: '日程の比較' }]), undefined);
});
test('曜日、時刻を検証し、設定には依頼内容だけを使う', () => {
  assert.equal(schedule(5, '17:05'), '5 17 * * 5');
  for (const a of [
    [7, '17:05'],
    [1, '24:00'],
    [0, '01:70'],
    [0, '* *'],
  ])
    assert.equal(schedule(...a), null);
});
test('公開READMEに製品マークと初回導入手順がある', () => {
  const s = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(s, /docs\/assets\/ai-office.svg/);
  assert.match(s, /127\.0\.0\.1:3100:3100/);
  assert.match(s, /docker logs aioffice/);
});
test('資料は見出しとチェック欄を描画し、参照用のIDを紙面に出さない', async () => {
  const { paper } = await import('../apps/mobile/src/chat/desk.ts');
  assert.deepEqual(paper('## 来週の会議\n- [X] 済み\n- [ ] 見積もり\n親タスクID: abc123\n本文'), [
    ['heading', '来週の会議'],
    ['done', '済み'],
    ['todo', '見積もり'],
    ['text', '本文'],
  ]);
});
test('仮確保と依頼済みを区別し作業開始を推測しない', () => {
  const make = (state) => ({
    id: state,
    kind: 'task',
    assigneeUserId: 'me',
    handoff: { state, agentName: '秘書' },
  });
  const g = groupToday({ due: [], doing: [], mine: [make('claimed'), make('open')] }, 'me');
  assert.deepEqual(
    g.map((a) => a.title),
    ['依頼手続き中', '担当に依頼中'],
  );
});
test('同名の別の定期実行と反映途中の項目を編集しない', async () => {
  const { weeklyMatch } = await import('../apps/mobile/src/chat/desk.ts');
  const row = { id: 'a', title: '週報 [office-123]', agentId: 'agent', type: 'routine' };
  assert.equal(weeklyMatch([row], [], 'agent', '456'), undefined);
  assert.equal(weeklyMatch([row], [], 'agent', '123'), row);
  assert.equal(weeklyMatch([row], ['a'], 'agent', '123'), 'pending');
  assert.equal(weeklyMatch([row, row], [], 'agent', '123'), 'ambiguous');
});
test('送信は画面間で排他、デモの連携リンクを開かない', () => {
  const src = (f) => readFileSync(new URL('../apps/mobile/' + f, import.meta.url), 'utf8');
  const desk = src('src/screens/Desk.tsx');
  assert.match(desk, /inFlight\.has/);
  assert.match(desk, /SecureStore\.getItemAsync/);
  assert.doesNotMatch(desk, /定期実行を停止しました/);
  assert.match(src('App.tsx'), /if \(demo\) return;\s+const take/);
});
test('送信前の失敗ならやり直せる。定期依頼も二重起動を防ぐ', () => {
  const src = (f) => readFileSync(new URL('../apps/mobile/src/' + f, import.meta.url), 'utf8');
  const desk = src('screens/Desk.tsx');
  assert.match(desk, /r\.notSent/);
  assert.match(desk, /weeklyBusy\.has/);
  assert.match(desk, /weeklyBusy\.delete/);
  assert.equal((src('screens/Tasks.tsx').match(/依頼手続き中/g) || []).length, 3);
});
test('端末のアイコンもサイトの深緑に統一し、配布版を取り違えない', () => {
  const a = JSON.parse(readFileSync(new URL('../apps/mobile/app.json', import.meta.url), 'utf8')).expo;
  assert.equal(a.android.adaptiveIcon.backgroundColor, '#192723');
  assert.equal(a.android.versionCode, 1001009);
  assert.equal(a.android.adaptiveIcon.backgroundImage, undefined);
});
test('週次設定の識別は報告ではなく依頼単位。デモ終了は実アカウントに触れない', async () => {
  const { originatingRequest } = await import('../apps/mobile/src/chat/desk.ts');
  const me = { id: 'mine', role: 'me' },
    a = { id: 'a', role: 'agent' },
    b = { id: 'b', role: 'agent' };
  for (const report of [a, b]) assert.equal(originatingRequest([me, a, b], report), me);
  assert.equal(originatingRequest([me, a], b), undefined);
  assert.match(
    readFileSync(new URL('../apps/mobile/App.tsx', import.meta.url), 'utf8'),
    /if\s*\(demo\)\s*\{\s*setDemo\(false\);\s*return;/,
  );
});
