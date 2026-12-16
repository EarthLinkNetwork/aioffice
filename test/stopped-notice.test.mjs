// 担当が止まっているお知らせの中身（public/plugins/mobile/src/stopped.mjs・範囲 docs/review/2026-12-04-writer-format-scope.md 保証 B1〜B6）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stopReasonOf, stoppedRows, stoppedVisible, stoppedCard, stoppedChoicesOf, sanitizeGist, talkDownOf, STOPPED_AUTO_GRACE_MS, STOPPED_ERROR_GRACE_MS, STOPPED_CHOICES, stoppedFixPlan, stoppedFixIssue, STOPPED_FIX_COOLDOWN_MS } from '../plugins/mobile/src/stopped.mjs';

const T0 = Date.parse('2026-12-04T06:52:00Z'); // 日本時間 15:52

test('理由: 決まった型は決まった文・型に無い error は秘密と道を伏せた要点・空は「残っていません」', () => {
  assert.deepEqual(stopReasonOf({ status: 'error', errorReason: 'AI Office guard: 枠が近い (token=abc)' }).kind, 'guard');
  assert.equal(stopReasonOf({ status: 'error', errorReason: 'Claude usage limit reached' }).kind, 'quota');
  assert.equal(stopReasonOf({ status: 'error', errorReason: 'HTTP 401 Unauthorized' }).gist, 'ログインか鍵が切れていて、AI に入れません');
  const odd = stopReasonOf({ status: 'error', errorReason: 'adapter crashed: api_key=sk-ant-0123456789abcdef at /home/masa/.codex/run.js line 3' });
  assert.equal(odd.kind, 'error');
  assert.match(odd.gist, /^エラーで止まりました（エラーの文の要点: adapter crashed/);
  assert.doesNotMatch(odd.gist, /sk-ant|0123456789abcdef|\/home\/masa/, '秘密と道は出さない');
  assert.equal(stopReasonOf({ status: 'error', errorReason: '' }).gist, 'エラーで止まりました（理由の文は残っていません）');
  assert.ok(sanitizeGist('x'.repeat(300)).length <= 80);
  // 日本語・空白を含む道・直下のファイル・囲みの中の道も伏せる（codex P2）
  for (const p of ['/home/test/顧客資料/run.js', '/tmp/private report.txt', '/secret.txt', '~/秘密/メモ.md', './conf/a b.json']) {
    const g = sanitizeGist(`failed at ${p}`);
    assert.equal(g, 'failed at [道]', p);
  }
  assert.equal(sanitizeGist("ENOENT: open '/tmp/顧客 一覧.csv' failed"), 'ENOENT: open [道] failed');
  assert.equal(sanitizeGist('(see /var/log/x.log) then retry'), '(see [道]) then retry');
  assert.equal(sanitizeGist('Process exited with code 1 over HTTP/1.1'), 'Process exited with code 1 over HTTP/1.1', '道でない / は残す');
});

test('出す行: error は最初に見てから 30 分（0.18.0・次の回で戻る物を出さない）・自動で戻る物は 6 時間たってから。戻った担当の時刻は忘れる', () => {
  const rows = stoppedRows([{ id: 'a', name: 'Blog', status: 'error', errorReason: 'spawn E2BIG' }, { id: 'b', name: '秘書', status: 'error', errorReason: 'AI Office guard: x' }], T0);
  let v = stoppedVisible(rows, {}, T0);
  assert.deepEqual(v.visible.map(r => r.name), [], '止まった直後は出さない');
  v = stoppedVisible(rows, v.seen, T0 + STOPPED_ERROR_GRACE_MS - 1);
  assert.deepEqual(v.visible.map(r => r.name), []);
  v = stoppedVisible(rows, v.seen, T0 + STOPPED_ERROR_GRACE_MS);
  assert.deepEqual(v.visible.map(r => r.name), ['Blog']);
  v = stoppedVisible(rows, v.seen, T0 + STOPPED_AUTO_GRACE_MS);
  assert.deepEqual(v.visible.map(r => r.name), ['Blog', '秘書']);
  v = stoppedVisible(rows.slice(0, 1), v.seen, T0 + STOPPED_AUTO_GRACE_MS + 1);
  assert.deepEqual(Object.keys(v.seen), ['a'], '戻った担当は覚えない');
});

test('カード: 要約は「誰が・いつから」と「何を決めるか」の 2 文・理由の要点・選べる事と押した後に起きる事・別の画面へ行かせない', () => {
  const rows = stoppedRows([{ id: 'a', name: 'Blog Schedule', status: 'error', errorReason: 'spawn codex E2BIG' }], T0);
  const c = stoppedCard({ rows, seen: { a: T0 }, since: T0, day: '2026-12-04' });
  assert.equal(c.title, '担当 1 人が止まっています');
  assert.equal(c.summary, 'Blog Schedule が止まっています（12/4 15:52 から）。秘書に直させるか、止めたままにするかを決めてください。');
  assert.equal(c.sections[0].text, 'Blog Schedule: 起動の時に渡す中身が大きすぎて、担当を起動できません（12/4 15:52 から戻っていません）');
  assert.equal(c.sections[1].label, '選べること');
  assert.deepEqual(c.sections[1].text.split('\n'), [STOPPED_CHOICES.fix, STOPPED_CHOICES.keep]);
  for (const line of c.sections[1].text.split('\n')) assert.match(line, /「(閉じる|秘書と話す)」を押/, '押す口はカードに今ある 2 つだけ');
  assert.doesNotMatch(JSON.stringify(c), /オフィスの担当の画面|再開する/, '別の画面へ行かせない・無い口（再開）を出さない');
  assert.equal(c.kind, 'notice');
  assert.deepEqual(c.actions, []);
});

test('選べる事は止まりの種類で決まる: 枠だけ = 待つ・別の手、止めている = 理由を調べる・止めたまま、混ざれば重ねず並べる', () => {
  assert.deepEqual(stoppedChoicesOf([{ kind: 'guard' }, { kind: 'quota' }]), ['wait', 'other']);
  assert.deepEqual(stoppedChoicesOf([{ kind: 'paused' }]), ['ask', 'keep']);
  assert.deepEqual(stoppedChoicesOf([{ kind: 'error' }, { kind: 'paused' }]), ['fix', 'keep', 'ask']);
  const c = stoppedCard({ rows: stoppedRows([{ id: 'p', name: '総務', status: 'paused', pausedAt: new Date(T0).toISOString() }], T0), seen: { p: T0 }, day: 'd' });
  assert.match(c.summary, /止めたままにするか、秘書に理由を調べさせるかを決めてください。$/);
  assert.match(c.sections[0].text, /総務: 止められています.*（12\/4 15:52 から戻っていません）/);
});

test('秘書も止まっている時: 秘書に頼む選択肢を出さず、秘書が止まっている事と返事が来ない事を書く（error・利用枠・止めている・辞めた・居ない）', () => {
  const T = T0 + STOPPED_AUTO_GRACE_MS;
  const sec = st => ({ id: 's', name: '秘書', ...st });
  const variants = [
    [sec({ status: 'error', errorReason: 'spawn E2BIG' }), /起動の時に渡す中身が大きすぎ/],
    [sec({ status: 'error', errorReason: 'Claude usage limit reached' }), /利用枠の上限/],
    [sec({ status: 'error', errorReason: 'AI Office guard: x' }), /守りが担当の起動を止めて/],
    [sec({ status: 'paused', pausedAt: new Date(T0 - 10 * 86400000).toISOString() }), /止められています/], // 3 日より前に止めた（止まりの行には出ない）秘書も見る
    [sec({ status: 'terminated' }), /辞めた/],
    [null, /見つかりません/],
  ];
  for (const [s, gistRe] of variants) {
    const agents = [{ id: 'a', name: 'Blog', status: 'error', errorReason: 'spawn E2BIG' }, ...(s ? [s] : [])];
    const down = talkDownOf(agents, 's');
    assert.ok(down, `秘書が動けない: ${s?.status ?? '居ない'}`);
    assert.match(down.gist, gistRe);
    const c = stoppedCard({ rows: stoppedRows(agents, T), seen: { a: T0, s: T0 }, since: T0, day: 'd', talkDown: down });
    const lines = c.sections[1].text.split('\n');
    assert.match(lines[0], /^秘書も止まっています（.+）。今「秘書と話す」で送っても、秘書が戻るまで返事はありません。/);
    for (const k of ['fix', 'other', 'ask']) assert.ok(!lines.includes(STOPPED_CHOICES[k]), `秘書に頼む選択肢 ${k} は出さない`);
    assert.ok(lines.includes(STOPPED_CHOICES.keep));
    assert.match(c.summary, /秘書も止まっているので/);
  }
  // 利用枠だけで秘書も枠: 待つだけ
  const q = [{ id: 'a', name: 'Blog', status: 'error', errorReason: 'usage limit reached' }, sec({ status: 'error', errorReason: 'usage limit reached' })];
  const cq = stoppedCard({ rows: stoppedRows(q, T), seen: { a: T0, s: T0 }, since: T0, day: 'd', talkDown: talkDownOf(q, 's') });
  assert.deepEqual(cq.sections[1].text.split('\n').slice(1), [STOPPED_CHOICES.wait]);
  assert.match(cq.summary, /枠が戻るのを待ってください。$/);
  // 秘書が動いている・相手が分からない時は今までどおり
  assert.equal(talkDownOf([sec({ status: 'idle' })], 's'), null);
  assert.equal(talkDownOf([sec({ status: 'error' })], null), null);
});

test('理由の型は広く当てない: 「line 401」「network」の語だけでは鍵切れ・つながらないにしない', () => {
  assert.match(stopReasonOf({ status: 'error', errorReason: 'TypeError at line 401 of parser' }).gist, /^エラーで止まりました（エラーの文の要点: TypeError at line 401/);
  assert.match(stopReasonOf({ status: 'error', errorReason: 'neural network config missing key' }).gist, /^エラーで止まりました（エラーの文の要点/);
  assert.equal(stopReasonOf({ status: 'error', errorReason: 'request failed with status code 403' }).gist, 'ログインか鍵が切れていて、AI に入れません');
  assert.equal(stopReasonOf({ status: 'error', errorReason: 'getaddrinfo ENOTFOUND api.example' }).gist, 'つながらない相手があって止まりました');
});

test('版: 時刻が進んでも中身が同じなら card は同じ（毎分の回で版を揺らさない）', () => {
  const rows = stoppedRows([{ id: 'b', name: '秘書', status: 'error', errorReason: 'AI Office guard: x' }], T0);
  const a = stoppedCard({ rows, seen: { b: T0 }, since: T0, day: 'd' });
  const b = stoppedCard({ rows, seen: { b: T0 }, since: T0, day: 'd' });
  assert.deepEqual(a, b);
});

// ---- 0.18.0: 戻らないエラーは秘書に直させ、持ち主には聞かない（持ち主 2026-12-13「そもそも質問がおかしい」） ----
test('秘書に直させる: error の担当だけ・前の課題が開いている間と作ってから 24 時間は作り直さない・覚えは閉じて冷めてから捨てる', () => {
  const rows = stoppedRows([{ id: 'a', name: 'Blog Schedule', status: 'error', errorReason: 'Process exited with code 1' }, { id: 'p', name: '総務', status: 'paused', pausedAt: new Date(T0).toISOString() }], T0);
  let p = stoppedFixPlan({ rows, fixes: {}, nowMs: T0 });
  assert.deepEqual(p.create.map(r => r.key), ['a'], 'error の担当だけ（止めている担当は直させない）');
  const f = { at: T0, originId: 'a:1', issueId: 'i1', identifier: 'T-1' };
  p = stoppedFixPlan({ rows, fixes: { a: f }, open: { a: true }, nowMs: T0 + 2 * STOPPED_FIX_COOLDOWN_MS });
  assert.deepEqual([p.create.length, Object.keys(p.fixing)], [0, ['a']], '開いている間は作らず、その課題を直している扱い');
  p = stoppedFixPlan({ rows, fixes: { a: f }, open: { a: null }, nowMs: T0 + 2 * STOPPED_FIX_COOLDOWN_MS });
  assert.equal(p.create.length, 0, '課題が読めない回は開いている扱い');
  p = stoppedFixPlan({ rows, fixes: { a: { ...f, pending: true, issueId: null } }, nowMs: T0 + 2 * STOPPED_FIX_COOLDOWN_MS });
  assert.equal(p.create.length, 0, '作りかけの間は作らない');
  p = stoppedFixPlan({ rows, fixes: { a: { ...f, pending: false, issueId: null } }, nowMs: T0 + 1 });
  assert.deepEqual([p.create.length, Object.keys(p.fixing)], [0, []], '作れなかった記録は直している扱いにしない（冷ます間は作り直さない）');
  p = stoppedFixPlan({ rows, fixes: { a: { ...f, pending: false, issueId: null } }, nowMs: T0 + STOPPED_FIX_COOLDOWN_MS });
  assert.deepEqual(p.create.map(r => r.key), ['a'], '冷めたら作り直す');
  p = stoppedFixPlan({ rows, fixes: { a: f }, open: { a: false }, nowMs: T0 + STOPPED_FIX_COOLDOWN_MS - 1 });
  assert.deepEqual([p.create.length, Object.keys(p.fixing), Object.keys(p.keep)], [0, [], ['a']], '閉じても 24 時間は作り直さない（その間は直している扱いにもしない）');
  p = stoppedFixPlan({ rows, fixes: { a: f }, open: { a: false }, nowMs: T0 + STOPPED_FIX_COOLDOWN_MS });
  assert.deepEqual(p.create.map(r => r.key), ['a'], '冷めたら新しい課題');
  p = stoppedFixPlan({ rows: [], fixes: { a: f, b: { ...f } }, open: { a: true, b: false }, nowMs: T0 + STOPPED_FIX_COOLDOWN_MS });
  assert.deepEqual(Object.keys(p.keep), ['a'], '行に無くても開いている課題の覚えは持つ・閉じて冷めた物は捨てる');
  const is = stoppedFixIssue(rows[0], T0);
  assert.equal(is.title, '止まった担当を直す: Blog Schedule');
  assert.match(is.description, /担当の id: a/);
  assert.match(is.description, /wakeup/);
  assert.match(is.description, /「直すか止めたままにするか」は聞かない/);
});

test('出す行: 実行中の担当は戻ったと数えず、最初に見た時刻を持ち続ける（実行のたびに 30 分を数え直さない）', () => {
  const err = stoppedRows([{ id: 'a', name: 'Blog', status: 'error', errorReason: 'x' }], T0);
  let v = stoppedVisible(err, {}, T0);
  v = stoppedVisible([], v.seen, T0 + 60000, { hold: ['a'] });
  assert.deepEqual(v.seen, { a: T0 });
  v = stoppedVisible(err, v.seen, T0 + STOPPED_ERROR_GRACE_MS);
  assert.deepEqual(v.visible.map(r => r.name), ['Blog']);
  v = stoppedVisible([], v.seen, T0 + STOPPED_ERROR_GRACE_MS + 1);
  assert.deepEqual(v.seen, {}, '実行中でもエラーでもない（戻った）担当は忘れる');
});

test('秘書が直している間のカード: 決めてほしい事を書かず「秘書に直させています」の報告にする・選べる事の節を出さない', () => {
  const rows = stoppedRows([{ id: 'a', name: 'Blog Schedule', status: 'error', errorReason: 'Process exited with code 1' }], T0);
  const c = stoppedCard({ rows, seen: { a: T0 }, since: T0, day: 'd', fixing: { a: { at: T0, identifier: 'T-5' } } });
  assert.match(c.summary, /秘書に直させています。直れば、このお知らせは消えます。/);
  assert.doesNotMatch(c.summary, /決めてください/);
  assert.match(c.sections[0].text, /→ 秘書が直しています（T-5）/);
  assert.equal(c.sections.length, 1, '選べることの節は出さない');
  // 課題を作れなかった担当が混ざれば、その担当の分だけ今までの選べる事を出す
  const rows2 = stoppedRows([{ id: 'a', name: 'Blog Schedule', status: 'error', errorReason: 'x' }, { id: 'b', name: 'Mail', status: 'error', errorReason: 'y' }], T0);
  const c2 = stoppedCard({ rows: rows2, seen: { a: T0, b: T0 }, day: 'd', fixing: { a: { at: T0, identifier: 'T-5' } } });
  assert.match(c2.summary, /決めてください/);
  assert.deepEqual(c2.sections[1].text.split('\n'), [STOPPED_CHOICES.fix, STOPPED_CHOICES.keep]);
});
