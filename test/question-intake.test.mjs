// 質問の受け口（public/plugins/question-intake）の unit。記憶の本体（DB の代わり）で、
// 「1 件積むと受信箱の形（担当のいない課題＋人に宛てた答えの口）になる」「同じ id は 2 件にならない」を確かめる。
// 設計: docs/design/2026-12-01-question-intake.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { postQuestion, getStatus, closeQuestion, normalizeQuestion, configOf, answerOf, ORIGIN_KIND } from '../plugins/question-intake/src/lib.mjs';
import manifest from '../plugins/question-intake/src/manifest.mjs';
import { ROUTES } from '../plugins/owner-gate.mjs';

const C = 'C1';

// 本体の代わり。本物と同じく、課題の origin での検索・口の idempotencyKey の再利用だけを持つ
function host() {
  const h = { issues: new Map(), interactions: [], comments: [], n: 0 };
  const ctx = {
    issues: {
      get: async (id, c) => { const i = h.issues.get(id); return i && i.companyId === c ? structuredClone(i) : null; },
      list: async ({ companyId, originKind, originId }) => [...h.issues.values()].filter(i => i.companyId === companyId && i.originKind === originKind && i.originId === originId).map(i => structuredClone(i)),
      create: async input => { const id = `I${++h.n}`; const i = { id, ...structuredClone(input) }; h.issues.set(id, i); return structuredClone(i); },
      update: async (id, patch, c) => { const i = h.issues.get(id); assert.equal(i.companyId, c); Object.assign(i, structuredClone(patch)); return structuredClone(i); },
      createComment: async (id, body, c) => { assert.equal(h.issues.get(id).companyId, c); h.comments.push({ id, body }); return { id: `cm${h.comments.length}` }; },
      createInteraction: async (issueId, it, c) => {
        assert.equal(h.issues.get(issueId).companyId, c);
        const dup = h.interactions.find(x => x.issueId === issueId && x.idempotencyKey === it.idempotencyKey);
        if (dup) return structuredClone(dup);
        const x = { id: `it${h.interactions.length + 1}`, issueId, companyId: c, status: 'pending', ...structuredClone(it) };
        h.interactions.push(x);
        return structuredClone(x);
      },
      listInteractions: async (issueId, c) => h.interactions.filter(x => x.issueId === issueId && x.companyId === c).map(x => structuredClone(x)),
    },
  };
  // 人が画面で答える
  h.answer = (issueId, by, optionIds, otherText) => {
    const x = h.interactions.filter(i => i.issueId === issueId && i.status === 'pending').pop();
    assert.ok(x, `${issueId} に答える口がない`);
    x.status = 'answered';
    x.resolvedByUserId = by;
    x.resolvedAt = '2026-12-01T01:00:00Z';
    x.result = { version: 1, answers: [{ questionId: 'q', optionIds, otherText: otherText ?? null }] };
  };
  return { h, ctx };
}

function setup(cfg = { addresseeUserId: 'owner-1' }) {
  const { h, ctx } = host();
  const mem = new Map();
  const deps = {
    ctx,
    now: () => '2026-12-01T00:00:00Z',
    cfgOf: async () => cfg,
    store: {
      get: async (c, k) => (mem.has(`${c}|${k}`) ? structuredClone(mem.get(`${c}|${k}`)) : null),
      set: async (c, k, v) => { mem.set(`${c}|${k}`, structuredClone(v)); },
    },
  };
  return { h, deps, mem };
}

const Q = {
  v: 1,
  id: 'mac1:sess-a:q1',
  title: 'DB の移行を先にやるか',
  question: '移行を先に流してからデプロイしますか？',
  options: [{ id: 'yes', label: '先に移行', recommended: true, description: '安全側' }, { id: 'no', label: 'デプロイを先に' }],
  source: { repo: 'acme/app', machine: 'mac1', session: 'sess-a' },
  askedAt: '2026-11-30T20:00:00Z',
};

test('manifest と口の表: 3 つの口は board ＋ query の会社で、表では持ち主だけ・設定に ownerUserIds・worker は入口で gateRoute', () => {
  const t = ROUTES[manifest.id];
  assert.ok(t, `${manifest.id} が owner-gate の表にある`);
  for (const r of manifest.apiRoutes) {
    assert.equal(r.auth, 'board');
    assert.deepEqual(r.companyResolution, { from: 'query', key: 'companyId' });
    assert.ok(t.owner.includes(r.routeKey), `${r.routeKey} は持ち主だけ`);
  }
  for (const rk of t.owner) assert.ok(manifest.apiRoutes.some(r => r.routeKey === rk), `表の ${rk} は manifest にある`);
  assert.ok(manifest.instanceConfigSchema.properties.ownerUserIds);
  const w = readFileSync(new URL('../plugins/question-intake/src/worker.mjs', import.meta.url), 'utf8');
  assert.match(w, /gateRoute\('aioffice\.question-intake'/);
});

test('1 件積むと受信箱の形になる: 担当のいない todo の課題＋宛先の人への pending の答えの口（選択肢と自由記述つき）', async () => {
  const { h, deps } = setup();
  const r = await postQuestion(deps, C, Q);
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, { ok: true, id: Q.id, duplicate: false, status: 'open', issueId: 'I1' });
  const issue = h.issues.get('I1');
  assert.equal(issue.status, 'todo');
  assert.equal(issue.assigneeUserId, undefined, '担当のいない課題（受信箱に出る形）');
  assert.equal(issue.originKind, ORIGIN_KIND);
  assert.equal(issue.originId, Q.id);
  assert.match(issue.title, /^質問: DB の移行を先にやるか$/);
  assert.match(issue.description, /移行を先に流してから/);
  assert.match(issue.description, /先に移行（推奨） — 安全側/);
  assert.match(issue.description, /repo: acme\/app・マシン: mac1・セッション: sess-a/);
  const it = h.interactions[0];
  assert.equal(it.kind, 'ask_user_questions');
  assert.equal(it.status, 'pending');
  assert.equal(it.addresseeUserId, 'owner-1');
  assert.equal(it.resolverPolicy, 'human_only');
  assert.equal(it.idempotencyKey, `qi:${Q.id}`);
  assert.deepEqual(it.payload.questions[0].options.map(o => o.id), ['yes', 'no', 'other']);
  assert.equal(it.payload.questions[0].options[2].freeText, true);
});

test('同じ id をもう一度積んでも 2 件にならない（duplicate: true で今の状態が返る）', async () => {
  const { h, deps } = setup();
  await postQuestion(deps, C, Q);
  const r = await postQuestion(deps, C, { ...Q, title: '文言を変えて出し直しても' });
  assert.equal(r.status, 200);
  assert.equal(r.body.duplicate, true);
  assert.equal(r.body.issueId, 'I1');
  assert.equal(h.issues.size, 1, '課題は 1 件のまま');
  assert.equal(h.interactions.length, 1, '答えの口も 1 つのまま');
});

test('記録を書く前に落ちた回でも 2 件にならない: 課題を origin で見つけ直し、口は idempotencyKey で同じ物を使う', async () => {
  const { h, deps, mem } = setup();
  await postQuestion(deps, C, Q);
  mem.clear(); // 課題と口はできたのに記録を書く前に落ちた、という形
  const r = await postQuestion(deps, C, Q);
  assert.equal(r.status, 200);
  assert.equal(r.body.duplicate, true);
  assert.equal(h.issues.size, 1);
  assert.equal(h.interactions.length, 1);
  assert.equal((await getStatus(deps, C, Q.id)).body.issueId, 'I1', '記録も戻る');
});

test('id で状態を読み戻せる: open → 人が答えると answered（選んだ選択肢と文・答えた人つき）→ 終わりの状態は記録から返す', async () => {
  const { h, deps } = setup();
  await postQuestion(deps, C, Q);
  assert.equal((await getStatus(deps, C, Q.id)).body.status, 'open');
  h.answer('I1', 'owner-1', ['yes'], 'まず staging で');
  const r = await getStatus(deps, C, Q.id);
  assert.equal(r.body.status, 'answered');
  assert.deepEqual(r.body.answer.optionIds, ['yes']);
  assert.equal(r.body.answer.freeText, 'まず staging で');
  assert.equal(r.body.answer.text, '先に移行 / まず staging で');
  assert.equal(r.body.answer.by, 'owner-1');
  h.interactions.length = 0; // 以後は本体を読まずに記録から返せる
  assert.equal((await getStatus(deps, C, Q.id)).body.status, 'answered');
  // 答え済みの同じ id を積み直しても作らず answered を返す（送り元は答えを拾って close できる）
  const again = await postQuestion(deps, C, Q);
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.status, 'answered');
});

test('長い自由記述の答えを切り詰めない（mobile の上限 20000 字まで全文を送り元へ返す）', async () => {
  const { h, deps } = setup();
  await postQuestion(deps, C, Q);
  const long = 'あ'.repeat(12000) + '…末尾の条件: staging で先に確かめること'; // 4000 字超・末尾に指示
  h.answer('I1', 'owner-1', ['yes'], long);
  const r = await getStatus(deps, C, Q.id);
  assert.equal(r.body.status, 'answered');
  assert.equal(r.body.answer.freeText, long, '答え全文が保持される');
  assert.match(r.body.answer.text, /末尾の条件: staging で先に確かめること$/, '末尾の指示が送り元に届く');
  // 上限（20000 字）を超える分だけは落ちる
  const b = setup();
  await postQuestion(b.deps, C, Q);
  const over = 'x'.repeat(20050);
  b.h.answer('I1', 'owner-1', [], over);
  assert.equal((await getStatus(b.deps, C, Q.id)).body.answer.freeText.length, 20000);
});

test('記録が無い間に答えが付いた回を積み直すと、open でなく answered と答えを返す（復旧時も実際の状態を見る）', async () => {
  const { h, deps, mem } = setup();
  await postQuestion(deps, C, Q);
  h.answer('I1', 'owner-1', ['no'], 'デプロイ優先で'); // 人が答えた
  mem.clear(); // 記録を書く前・または記録を失った形
  const r = await postQuestion(deps, C, Q);
  assert.equal(r.status, 200);
  assert.equal(r.body.duplicate, true);
  assert.equal(r.body.status, 'answered', 'open と決めつけない');
  assert.equal(r.body.answer.text, 'デプロイを先に / デプロイ優先で');
  assert.equal(h.issues.size, 1);
  assert.equal(h.interactions.length, 1, '口は idempotencyKey で同じ物（2 件にならない）');
  // 記録も answered で戻る
  assert.equal((await getStatus(deps, C, Q.id)).body.status, 'answered');
});

test('記録が無い間に人が課題を畳んだ回を積み直すと closed を返す（復旧時も実際の状態を見る）', async () => {
  const { h, deps, mem } = setup();
  await postQuestion(deps, C, Q);
  h.issues.get('I1').status = 'done'; // 人が画面で畳んだ
  mem.clear();
  const r = await postQuestion(deps, C, Q);
  assert.equal(r.body.duplicate, true);
  assert.equal(r.body.status, 'closed');
  assert.equal(h.issues.size, 1);
});

test('close: 答えの前は取り下げ（cancelled ＋理由のコメント）・答えの後は done。課題が人の手で畳まれていれば closed', async () => {
  const { h, deps } = setup();
  await postQuestion(deps, C, Q);
  const r1 = await closeQuestion(deps, C, { id: Q.id, reason: 'もう答えは要らない' });
  assert.equal(r1.body.status, 'closed');
  assert.equal(h.issues.get('I1').status, 'cancelled');
  assert.match(h.comments[0].body, /取り下げました。理由: もう答えは要らない/);
  assert.equal((await getStatus(deps, C, Q.id)).body.status, 'closed');

  const b = setup();
  await postQuestion(b.deps, C, Q);
  b.h.answer('I1', 'owner-1', ['no']);
  const r2 = await closeQuestion(b.deps, C, { id: Q.id });
  assert.equal(r2.body.status, 'answered');
  assert.equal(r2.body.answer.text, 'デプロイを先に');
  assert.equal(b.h.issues.get('I1').status, 'done');
  assert.match(b.h.comments[0].body, /答えを受け取りました/);

  const c = setup();
  await postQuestion(c.deps, C, Q);
  c.h.issues.get('I1').status = 'done'; // 人が画面で畳んだ
  assert.equal((await getStatus(c.deps, C, Q.id)).body.status, 'closed');
});

test('close: 人が答えた後に課題を cancelled に畳んでいたら、close は done に上書きしない（人の取り下げを尊重・答えは返す）', async () => {
  const { h, deps } = setup();
  await postQuestion(deps, C, Q);
  h.answer('I1', 'owner-1', ['yes']); // 人が答えた
  assert.equal((await getStatus(deps, C, Q.id)).body.status, 'answered'); // 送り元が読み戻して記録は answered（closedAt なし）
  h.issues.get('I1').status = 'cancelled'; // その後、人が画面で課題を取り下げた
  const r = await closeQuestion(deps, C, { id: Q.id });
  assert.equal(h.issues.get('I1').status, 'cancelled', '人の取り下げを done に上書きしない');
  assert.equal(h.comments.length, 0, '上書きのコメントも付けない');
  assert.equal(r.body.answer.text, '先に移行', '答えは送り元に返る');
});

test('close は idempotent: 2 回目はコメント・課題の更新を重ねない', async () => {
  const { h, deps } = setup();
  await postQuestion(deps, C, Q);
  const r1 = await closeQuestion(deps, C, { id: Q.id, reason: '1 回目' });
  assert.equal(r1.body.status, 'closed');
  const comments1 = h.comments.length;
  const r2 = await closeQuestion(deps, C, { id: Q.id, reason: '2 回目' });
  assert.equal(r2.body.status, 'closed');
  assert.equal(h.comments.length, comments1, 'コメントは増えない');
  assert.equal(h.issues.get('I1').status, 'cancelled');
});

test('入口の確かめ: 形の悪い物は 400・設定の無い会社は 409・知らない id は 404', async () => {
  const { deps } = setup();
  assert.equal((await postQuestion(deps, C, { id: '日本語のid', question: 'q' })).status, 400);
  assert.equal((await postQuestion(deps, C, { id: 'a', question: '' })).status, 400);
  assert.equal((await postQuestion(deps, C, { id: 'a', question: 'q', options: [{ id: 'x', label: 'x' }, { id: 'x', label: 'y' }] })).status, 400, '選択肢の id の重なり');
  assert.equal((await postQuestion(deps, C, { id: 'a', question: 'q', options: [{ id: 'other', label: 'x' }] })).status, 400, 'other は自由記述に取ってある');
  assert.equal((await postQuestion(deps, C, { id: 'a', question: 'q', allowFreeText: false })).status, 400, '選択肢も自由記述も無い質問');
  assert.equal((await getStatus(deps, C, 'nobody')).status, 404);
  assert.equal((await closeQuestion(deps, C, { id: 'nobody' })).status, 404);
  const off = setup({});
  assert.equal((await postQuestion(off.deps, C, Q)).status, 409);
  const disabled = setup({ addresseeUserId: 'owner-1', enabled: false });
  assert.equal((await postQuestion(disabled.deps, C, Q)).status, 409);
  assert.equal(configOf({ addresseeUserId: 'u' }).addresseeUserId, 'u');
  assert.equal(configOf({}), null);
  // 選択肢の無い質問は自由記述 1 つの口になる
  const n = normalizeQuestion({ id: 'b', question: '自由に答えて' });
  assert.equal(n.q.options.length, 0);
  assert.equal(n.q.allowFreeText, true);
  // 答えの読み取り: 選ばず文だけでも text が立つ
  assert.equal(answerOf({ payload: { questions: [{ options: [{ id: 'other', label: '回答' }] }] }, result: { answers: [{ optionIds: ['other'], otherText: '文だけ' }] } }).text, '文だけ');
});
