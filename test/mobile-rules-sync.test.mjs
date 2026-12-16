// スマホの業務ルールの写しと書き込みの中継（plugins/mobile/src/rules-sync.mjs）の試験。設計: docs/design/2026-11-29-mobile-rules-relay.md
// 偽の本体（fake-paperclip-rules）と偽の通知 API で、写しの形・送る物・書き込みの反映を確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRulesClient } from '../packages/aioffice/launcher/lib/business-rules/client.mjs';
import { formatRule, rulePath, sha256 } from '../packages/aioffice/launcher/lib/business-rules/rule-file.mjs';
import { initRecord, routineHash, runReconcile } from '../packages/aioffice/launcher/lib/business-rules/reconcile.mjs';
import { buildSnapshot, pushSnapshot, applyRequest, applyPending, reportResults, syncRules, ruleItemOf, routineItemOf, capHistory, ruleContentOf, REQUEST_TTL_MS } from '../plugins/mobile/src/rules-sync.mjs';
import { createNotifyClient, NOTIFY_API } from '../plugins/mobile/src/notify-client.mjs';
import { toRuleItem, toRuleVersion } from '../apps/mobile/src/notify/http.ts';
import { fakePaperclip, fakeAgents, memStore } from './fixtures/fake-paperclip-rules.mjs';

const P = rulePath('routing', 'requests');
const ruleText = (title, { note = '最初', body = '依頼は受付へ回す' } = {}) => formatRule({ meta: { title, kind: 'routing', agents: ['a1'], sources: ['gmail'], timing: 'on-demand', note }, body }, P);

async function setup() {
  const pc = fakePaperclip();
  pc.agentList = [{ id: 'a1', name: '受付', status: 'idle' }, { id: 'a2', name: '経理', status: 'idle' }, { id: 'a9', name: '退職', status: 'terminated' }];
  const s = pc.addSkill('c1', 'business-rules', { [P]: ruleText('依頼の回し先') });
  const routine = pc.addRoutine('c1');
  const rules = createRulesClient({ base: 'http://pc', fetchFn: pc.fetchFn });
  const record = await initRecord(rules, 'c1', s.id);
  // 業務ルールに入れた routine（記録の routines にある物だけが一覧に出る）
  record.routines[routine.id] = { approvedHash: null, deployedHash: null, fields: {}, approvedRevisionId: null };
  const store = memStore({ record });
  const sent = [], reports = [], seq = [];
  const requests = [];
  const notify = {
    putRules: async (cid, body) => { if (w.failPut) throw Object.assign(new Error('down'), { status: 503 }); sent.push(['rules', cid, body]); seq.push('rules'); },
    putRuleHistory: async (cid, body) => { sent.push(['history', cid, body]); seq.push('history'); },
    pendingRuleRequests: async () => requests.filter(r => !reports.some(x => x[0] === r.id)),
    reportRuleRequest: async (id, result) => { if (w.failReport) { w.failReport--; throw Object.assign(new Error('down'), { status: 503 }); } reports.push([id, result]); seq.push(`report:${id}`); },
  };
  const w = { pc, s, routine, rules, store, notify, sent, reports, requests, seq, failPut: false, failReport: 0 };
  return w;
}

test('写し: 判断のルールと記録に入れた定期実行を、アプリの形（toRuleItem が damaged にしない形）で 1 つの一覧にする', async () => {
  const w = await setup();
  const snap = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  const [r, rt] = snap.rules.items;
  assert.equal(r.type, 'rule');
  assert.equal(r.id, P);
  assert.equal(r.hash, sha256(ruleText('依頼の回し先')), 'hash はファイルの全文の sha256（保存の expectedHash に使う）');
  assert.equal(r.version, 1);
  assert.equal(rt.type, 'routine');
  assert.equal(rt.revisionId, w.routine.latestRevisionId, 'revisionId は本体の latestRevisionId（保存の baseRevisionId）');
  assert.equal(rt.cron, '30 8 * * *');
  assert.equal(rt.timezone, 'Asia/Tokyo');
  for (const x of snap.rules.items) { const y = toRuleItem(x); assert.ok(y, `${x.type} は描ける`); assert.equal(y.damaged, undefined, `${x.type} は damaged にならない`); }
  assert.deepEqual(snap.rules.agents, [{ id: 'a1', name: '受付' }, { id: 'a2', name: '経理' }], '辞めた担当は選択肢に出さない');
  assert.deepEqual(snap.rules.sources, ['gmail']);
  assert.deepEqual(snap.rules.kinds, [{ key: 'routing', label: 'routing' }]);
});

test('写し: routinesSeen の「知っているだけ」の routine は一覧に出さない', async () => {
  const w = await setup();
  const other = w.pc.addRoutine('c1', { title: '業務ルールでない' });
  const rec = await w.store.get('record');
  rec.routinesSeen.push(other.id);
  await w.store.set('record', rec);
  const snap = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  assert.ok(!snap.rules.items.some(x => x.id === other.id));
});

test('写し: 記録が無い会社は送らずに失敗にする（黙って空の一覧を送らない）', async () => {
  const w = await setup();
  await w.store.set('record', null);
  await assert.rejects(buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' }), e => e.code === 'no-record');
});

test('履歴: そのファイルが変わった版だけを新しい順に出し、版の中身を入れる（アプリの toRuleVersion の形）', async () => {
  const w = await setup();
  w.pc.addSkill; // 同じ skill に別のファイルの版を作る（このルールの履歴には出ない）
  await w.rules.writeFile('c1', w.s.id, rulePath('routing', 'other'), formatRule({ meta: { title: '別', kind: 'routing', agents: [], sources: [], timing: 'always', note: 'x' }, body: 'b' }, rulePath('routing', 'other')));
  await w.rules.writeFile('c1', w.s.id, P, ruleText('依頼の回し先', { note: '直した', body: '依頼は経理へ回す' }));
  const snap = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  const h = snap.histories.find(x => x.type === 'rule' && x.id === P);
  assert.deepEqual(h.versions.map(v => [v.version, v.note, v.current]), [[3, '直した', true], [1, '最初', false]]);
  assert.equal(h.versions[1].item.body, '依頼は受付へ回す', '前の版の中身（このバージョンに戻す で欄に開く物）');
  for (const v of h.versions) assert.ok(toRuleVersion(v));
  const rt = snap.histories.find(x => x.type === 'routine');
  assert.equal(rt.versions.length, 1);
  assert.equal(rt.versions[0].item.revisionId, w.routine.latestRevisionId);
});

test('履歴: 上限を超える時は古い版の中身から落とす（版の行は残す）', () => {
  const big = 'x'.repeat(1000);
  const vs = [0, 1, 2, 3].map(i => ({ versionId: `v${i}`, version: 4 - i, item: { body: big } }));
  const out = capHistory(vs, 2600);
  assert.deepEqual(out.map(v => [v.versionId, !!v.item]), [['v0', true], ['v1', true], ['v2', false], ['v3', false]]);
});

test('送る: 中身が変わった物だけを送り、消えたルールの覚えを外す', async () => {
  const w = await setup();
  const snap = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  const a = await pushSnapshot({ notify: w.notify, companyId: 'c1', snapshot: snap });
  assert.equal(a.put, 3, '履歴 2 つと一覧 1 つ');
  assert.deepEqual(w.sent.map(x => x[0]), ['history', 'history', 'rules'], '履歴を先に送る');
  const b = await pushSnapshot({ notify: w.notify, companyId: 'c1', snapshot: snap, sent: a.sent });
  assert.equal(b.put, 0, '同じ中身は送らない');
  const fewer = { rules: { ...snap.rules, items: snap.rules.items.slice(0, 1) }, histories: snap.histories.slice(0, 1) };
  const c = await pushSnapshot({ notify: w.notify, companyId: 'c1', snapshot: fewer, sent: b.sent });
  assert.equal(c.put, 1);
  assert.equal(Object.keys(c.sent.history).length, 1);
});

const req = (o) => ({ id: 'q1', companyId: 'c1', bindingId: 'b1', requestedBy: 'u@example.org', requestedAt: new Date(1_000_000).toISOString(), status: 'pending', ...o });
const draftOf = item => ({ type: 'rule', kind: item.kind, title: item.title, agents: item.agents, sources: item.sources, timing: item.timing, note: '直した', body: '依頼は経理へ回す' });

test('反映: 判断のルールの保存は記録を先に書いてから skill に書く（照合が戻さない）・開いた後に変わっていたら conflict', async () => {
  const w = await setup();
  const snap = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  const item = snap.rules.items[0];
  const ok = await applyRequest(req({ kind: 'save', ruleType: 'rule', ruleId: P, draft: draftOf(item), expectedHash: item.hash }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 });
  assert.deepEqual(ok, { ok: true });
  const content = w.pc.skills[w.s.id].files[P];
  assert.match(content, /依頼は経理へ回す/);
  assert.equal((await w.store.get('record')).files[P].approvedHash, sha256(content), '記録の承認の hash が新しい中身');
  const again = await applyRequest(req({ id: 'q2', kind: 'save', ruleType: 'rule', ruleId: P, draft: { ...draftOf(item), body: '依頼は総務へ回す' }, expectedHash: item.hash }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 });
  assert.deepEqual(again, { ok: false, reason: 'conflict' }, '古い hash の保存は断る');
  const n = w.pc.skills[w.s.id].versions.length;
  const same = await applyRequest(req({ kind: 'save', ruleType: 'rule', ruleId: P, draft: draftOf(item), expectedHash: item.hash }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 });
  assert.deepEqual(same, { ok: true }, '同じ書き込みの 2 回目（反映した後に落ちた）は反映済みとして ok');
  assert.equal(w.pc.skills[w.s.id].versions.length, n, '2 回目は書かない（版を増やさない）');
});

test('反映: 作るは同じ名前のファイルが無い時だけ・分類を変える保存と形の合わない下書きは bad-rule', async () => {
  const w = await setup();
  const NP = rulePath('routing', 'm-abc123');
  const d = { type: 'rule', kind: 'routing', title: '新しい', agents: [], sources: [], timing: 'always', note: 'iPhone で作った', body: '本文' };
  assert.deepEqual(await applyRequest(req({ kind: 'create', ruleType: 'rule', ruleId: NP, draft: d }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }), { ok: true });
  assert.ok(w.pc.skills[w.s.id].files[NP]);
  assert.deepEqual(await applyRequest(req({ id: 'q2', kind: 'create', ruleType: 'rule', ruleId: NP, draft: { ...d, body: '別の本文' } }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }), { ok: false, reason: 'conflict' });
  assert.deepEqual(await applyRequest(req({ id: 'q3', kind: 'save', ruleType: 'rule', ruleId: NP, draft: { ...d, kind: 'billing' }, expectedHash: 'x' }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }), { ok: false, reason: 'bad-rule' });
  assert.deepEqual(await applyRequest(req({ id: 'q4', kind: 'create', ruleType: 'rule', ruleId: rulePath('routing', 'm-x'), draft: { ...d, body: '' } }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }), { ok: false, reason: 'bad-rule' });
});

test('反映: 定期実行の保存は baseRevisionId で照らす・今すぐ動かすは前の回が動いていたら run-already-active', async () => {
  const w = await setup();
  const r = w.routine;
  const d = { type: 'routine', title: '朝の確認（直した）', agentId: 'a2', sources: [], body: '見る', status: 'paused', cron: '30 8 * * *', timezone: 'Asia/Tokyo', concurrency: 'skip_if_active', catchUp: 'skip_missed', note: '' };
  const base = r.latestRevisionId;
  assert.deepEqual(await applyRequest(req({ kind: 'save', ruleType: 'routine', ruleId: r.id, draft: d, baseRevisionId: base }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }), { ok: true });
  assert.equal(w.pc.routines[r.id].title, '朝の確認（直した）');
  assert.equal(w.pc.routines[r.id].assigneeAgentId, 'a2');
  assert.equal(w.pc.routines[r.id].status, 'paused');
  assert.deepEqual(await applyRequest(req({ id: 'q2', kind: 'save', ruleType: 'routine', ruleId: r.id, draft: d, baseRevisionId: base }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }), { ok: false, reason: 'conflict' });
  assert.deepEqual(await applyRequest(req({ id: 'q3', kind: 'run', ruleType: 'routine', ruleId: r.id }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }), { ok: true });
  assert.equal(w.pc.routines[r.id].runs, 1);
  w.pc.routines[r.id].runActive = true;
  assert.deepEqual(await applyRequest(req({ id: 'q4', kind: 'run', ruleType: 'routine', ruleId: r.id }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }), { ok: false, reason: 'run-already-active' });
});

test('反映: 定期実行の間隔と時間帯は時刻の trigger に書き、承認の hash にも入れる（照合が戻さない）', async () => {
  const w = await setup();
  const r = w.routine;
  const d = { type: 'routine', title: r.title, agentId: 'a1', sources: [], body: r.description, status: 'active', cron: '0 9 * * 1', timezone: 'UTC', concurrency: 'coalesce_if_active', catchUp: 'skip_missed', note: '' };
  assert.deepEqual(await applyRequest(req({ kind: 'save', ruleType: 'routine', ruleId: r.id, draft: d, baseRevisionId: r.latestRevisionId }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }), { ok: true });
  const t = w.pc.routines[r.id].triggers[0];
  assert.deepEqual([t.cronExpression, t.timezone], ['0 9 * * 1', 'UTC']);
  assert.equal((await w.store.get('record')).routines[r.id].approvedHash, routineHash(await w.rules.routine(r.id)), '承認の hash = 書いた後の本体（trigger を含む）');
});

test('反映: 定期実行を作ると、時刻の trigger を足し、承認済みとして記録に入れる（照合が知らない routine として鳴らさない）', async () => {
  const w = await setup();
  const d = { type: 'routine', title: '夕方の確認', agentId: 'a2', sources: [], body: '見る', status: 'active', cron: '0 17 * * *', timezone: 'Asia/Tokyo', concurrency: 'skip_if_active', catchUp: 'skip_missed', note: '' };
  assert.deepEqual(await applyRequest(req({ kind: 'create', ruleType: 'routine', ruleId: 'new-q1', draft: d }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }), { ok: true });
  const made = Object.values(w.pc.routines).find(x => x.title === '夕方の確認');
  assert.ok(made);
  assert.equal(made.assigneeAgentId, 'a2');
  assert.deepEqual(made.triggers.map(t => [t.kind, t.cronExpression, t.timezone]), [['schedule', '0 17 * * *', 'Asia/Tokyo']]);
  const rec = await w.store.get('record');
  assert.equal(rec.routines[made.id].approvedHash, routineHash(await w.rules.routine(made.id)));
  const snap = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  assert.ok(snap.rules.items.some(x => x.id === made.id && x.cron === '0 17 * * *'), '次の写しの一覧に出る');
});

test('反映: 24 時間を過ぎた書き込みは反映せず expired・lock が取れない時は次の回にもう一度（結果を返さない）', async () => {
  const w = await setup();
  const old = req({ kind: 'run', ruleType: 'routine', ruleId: w.routine.id });
  assert.deepEqual(await applyRequest(old, { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 + REQUEST_TTL_MS + 1 }), { ok: false, reason: 'expired' });
  assert.equal(w.pc.routines[w.routine.id].runs, undefined);
  await w.store.set('lock', { owner: 'reconcile:x', until: 1_000_000 + 60_000 }); // 照合が lock を持っている
  const snap = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  const item = snap.rules.items[0];
  assert.equal(await applyRequest(req({ kind: 'save', ruleType: 'rule', ruleId: P, draft: draftOf(item), expectedHash: item.hash }), { rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }), null);
});

test('1 回: ほかの会社の書き込みは触らず、反映してから写しを送る（反映した中身が送る一覧に入る）', async () => {
  const w = await setup();
  const snap0 = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  const item = snap0.rules.items[0];
  w.requests.push(req({ id: 'mine', kind: 'save', ruleType: 'rule', ruleId: P, draft: draftOf(item), expectedHash: item.hash }));
  w.requests.push(req({ id: 'other', companyId: 'c2', kind: 'run', ruleType: 'routine', ruleId: 'r-x' }));
  const out = await syncRules({ notify: w.notify, rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 });
  assert.deepEqual(w.reports, [['mine', { ok: true }]]);
  assert.deepEqual(out.applied, { done: 1, retry: 0, failed: 0 });
  const sentRules = w.sent.find(x => x[0] === 'rules')[2];
  assert.equal(sentRules.items[0].body, '依頼は経理へ回す');
  assert.deepEqual(w.seq.slice(-2), ['rules', 'report:mine'], '写しを送ってから報告する（報告で重ねが外れた時に一覧が古く見えない）');
});

test('1 回: 本体の失敗は 1 件だけ失敗にして、ほかの書き込みは進める（結果を返さない＝次の回にもう一度）', async () => {
  const w = await setup();
  w.requests.push(req({ id: 'bad', kind: 'run', ruleType: 'routine', ruleId: w.routine.id }));
  w.requests.push(req({ id: 'good', kind: 'run', ruleType: 'routine', ruleId: w.routine.id, requestedAt: new Date(1_000_001).toISOString() }));
  let n = 0;
  w.pc.failNext = (method, p) => method === 'POST' && p.endsWith('/run') && n++ === 0;
  const logs = [];
  const out = await applyPending({ notify: w.notify, rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000, log: m => logs.push(m) });
  assert.deepEqual([out.done, out.retry, out.failed], [1, 0, 1]);
  assert.deepEqual(out.reports.map(x => x.id), ['good']);
  assert.deepEqual(w.reports, [], 'applyPending は報告しない（写しの後に reportResults が送る）');
  await reportResults({ notify: w.notify, reports: out.reports });
  assert.deepEqual(w.reports.map(x => x[0]), ['good']);
  assert.ok(logs.every(m => !/Bearer|key/i.test(m)), 'ログに鍵を出さない');
});

test('PR #244 P2: 反映は通ったが報告が落ちた次の回は、反映せずに報告だけを送り直す（2 回効かない）', async () => {
  const w = await setup();
  w.requests.push(req({ id: 'r1', kind: 'run', ruleType: 'routine', ruleId: w.routine.id }));
  w.failReport = 1;
  const a = await syncRules({ notify: w.notify, rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 });
  assert.deepEqual(a.reported, { reported: 0, failed: 1 });
  assert.equal(w.pc.routines[w.routine.id].runs, 1);
  assert.deepEqual((await w.store.get('record')).appResults.r1, { at: 1_000_000, ok: true }, '反映した結果を記録に覚える');
  const b = await syncRules({ notify: w.notify, rules: w.rules, store: w.store, companyId: 'c1', now: 1_060_000, sent: a.sent, cache: a.cache });
  assert.equal(w.pc.routines[w.routine.id].runs, 1, '2 回目は動かさない');
  assert.deepEqual(b.reported, { reported: 1, failed: 0 });
  assert.deepEqual(w.reports, [['r1', { ok: true }]]);
});

test('PR #244 P3: 写しを送れなかった回は報告もしない（次の回に写しを送ってから報告する）', async () => {
  const w = await setup();
  const snap0 = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  const item = snap0.rules.items[0];
  w.requests.push(req({ id: 'mine', kind: 'save', ruleType: 'rule', ruleId: P, draft: draftOf(item), expectedHash: item.hash }));
  w.failPut = true;
  await assert.rejects(syncRules({ notify: w.notify, rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 }));
  assert.deepEqual(w.reports, []);
  w.failPut = false;
  await syncRules({ notify: w.notify, rules: w.rules, store: w.store, companyId: 'c1', now: 1_060_000 });
  assert.deepEqual(w.reports, [['mine', { ok: true }]]);
  assert.deepEqual(w.seq.slice(-2), ['rules', 'report:mine']);
});

const routineDraft = o => ({ type: 'routine', title: '夕方の確認', agentId: 'a2', sources: ['gmail'], body: '見る', status: 'active', cron: '0 17 * * *', timezone: 'Asia/Tokyo', concurrency: 'skip_if_active', catchUp: 'skip_missed', note: '', ...o });
const ctxOf = (w, o = {}) => ({ rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000, ...o });

test('PR #244 P2: 定期実行を作った後に読み直しが落ちても、次の回にもう一度作らない（作った id を先に記録する）', async () => {
  const w = await setup();
  const before = Object.keys(w.pc.routines).length;
  let failed = false;
  w.pc.failNext = (method, p) => { if (!failed && method === 'GET' && /^\/api\/routines\/routine-\d+$/.test(p) && Object.keys(w.pc.routines).length > before) { failed = true; return true; } return false; };
  await assert.rejects(applyRequest(req({ kind: 'create', ruleType: 'routine', ruleId: 'new-q1', draft: routineDraft() }), ctxOf(w)));
  assert.equal(Object.keys(w.pc.routines).length, before + 1);
  const made = Object.values(w.pc.routines).find(x => x.title === '夕方の確認');
  assert.equal((await w.store.get('record')).routines[made.id].requestId, 'q1', '作った id を書き込みの id と一緒に記録した');
  assert.deepEqual(await applyRequest(req({ kind: 'create', ruleType: 'routine', ruleId: 'new-q1', draft: routineDraft() }), ctxOf(w)), { ok: true });
  assert.equal(Object.keys(w.pc.routines).length, before + 1, '作り直さない');
  assert.deepEqual(made.triggers.map(t => t.cronExpression), ['0 17 * * *'], 'trigger は 1 つ');
  assert.equal((await w.store.get('record')).routines[made.id].approvedHash, routineHash(await w.rules.routine(made.id)));
});

test('PR #244 P2: 作った直後（id を記録する前）に落ちた時は、印から記録に無い同じ題の routine を見つけて使う', async () => {
  const w = await setup();
  const before = Object.keys(w.pc.routines).length;
  const real = w.store.set;
  let n = 0;
  w.store.set = async (k, v) => { if (k === 'record' && v?.routines && Object.values(v.routines).some(e => e.requestId === 'q1') && n++ === 0) throw new Error('store down'); return real(k, v); };
  await assert.rejects(applyRequest(req({ kind: 'create', ruleType: 'routine', ruleId: 'new-q1', draft: routineDraft() }), ctxOf(w)));
  w.store.set = real;
  assert.ok((await w.store.get('record')).pendingCreates.q1, '作る前の印は残る');
  assert.deepEqual(await applyRequest(req({ kind: 'create', ruleType: 'routine', ruleId: 'new-q1', draft: routineDraft() }), ctxOf(w)), { ok: true });
  assert.equal(Object.keys(w.pc.routines).length, before + 1, '作り直さない');
  const rec = await w.store.get('record');
  assert.equal(rec.pendingCreates.q1, undefined, '印を外す');
});

test('PR #244 P3: 定期実行を作った後に trigger が書けなければ失敗と返し、routine は消さずに「時刻なし」で承認済みに記録する', async () => {
  const w = await setup();
  w.pc.failNext = (method, p) => method === 'POST' && p.endsWith('/triggers');
  const r = await applyRequest(req({ kind: 'create', ruleType: 'routine', ruleId: 'new-q1', draft: routineDraft() }), ctxOf(w));
  w.pc.failNext = null;
  assert.deepEqual(r, { ok: false, reason: 'trigger-write-failed' });
  const made = Object.values(w.pc.routines).find(x => x.title === '夕方の確認');
  assert.deepEqual(made.triggers, []);
  const e = (await w.store.get('record')).routines[made.id];
  assert.equal(e.noSchedule, true);
  assert.equal(e.approvedHash, routineHash(await w.rules.routine(made.id)), '承認 = 実物（照合が鳴らさない）');
  const snap = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  assert.equal(snap.rules.items.find(x => x.id === made.id).cron, '', '一覧に時刻なしで出る');
});

test('PR #244 P3: 定期実行の保存と今すぐ動かすは、会社の記録（record.routines）に入っている routine だけ', async () => {
  const w = await setup();
  const other = w.pc.addRoutine('c1', { title: '業務ルールでない' });
  const d = routineDraft({ title: 'x' });
  assert.deepEqual(await applyRequest(req({ kind: 'save', ruleType: 'routine', ruleId: other.id, draft: d, baseRevisionId: other.latestRevisionId }), ctxOf(w)), { ok: false, reason: 'routine-not-found' });
  assert.deepEqual(await applyRequest(req({ kind: 'run', ruleType: 'routine', ruleId: other.id }), ctxOf(w)), { ok: false, reason: 'routine-not-found' });
  assert.equal(w.pc.routines[other.id].title, '業務ルールでない');
  assert.equal(w.pc.routines[other.id].runs, undefined);
});

test('PR #244 P3: 定期実行の sources は記録に持ち、写しの一覧と履歴の各版に出す・形の合わない sources は bad-rule', async () => {
  const w = await setup();
  const r = w.routine;
  const d = routineDraft({ title: r.title, agentId: 'a1', body: r.description, cron: '30 8 * * *', sources: ['gmail', 'slack'] });
  assert.deepEqual(await applyRequest(req({ kind: 'save', ruleType: 'routine', ruleId: r.id, draft: d, baseRevisionId: r.latestRevisionId }), ctxOf(w)), { ok: true });
  assert.deepEqual((await w.store.get('record')).routines[r.id].sources, ['gmail', 'slack']);
  const snap = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  assert.deepEqual(snap.rules.items.find(x => x.id === r.id).sources, ['gmail', 'slack']);
  assert.ok(snap.histories.find(h => h.id === r.id).versions.every(v => !v.item || v.item.sources.join() === 'gmail,slack'));
  assert.ok(snap.rules.sources.includes('slack'), '絞り込みの選択肢にも出る');
  assert.deepEqual(await applyRequest(req({ id: 'q2', kind: 'save', ruleType: 'routine', ruleId: r.id, draft: { ...d, sources: ['a\nb'] }, baseRevisionId: r.latestRevisionId }), ctxOf(w)), { ok: false, reason: 'bad-rule' });
  // 定期実行を作る時も持つ
  assert.deepEqual(await applyRequest(req({ id: 'q3', kind: 'create', ruleType: 'routine', ruleId: 'new-q3', draft: routineDraft({ sources: ['drive'] }) }), ctxOf(w)), { ok: true });
  const made = Object.values(w.pc.routines).find(x => x.title === '夕方の確認');
  assert.deepEqual((await w.store.get('record')).routines[made.id].sources, ['drive']);
});

test('PR #244 P3: 写しは skill の版と routine の版が前の回と同じなら、ファイル・版・revision を読み直さない', async () => {
  const w = await setup();
  const a = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1' });
  const mark = w.pc.calls.length;
  const b = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1', cache: a.cache });
  const reads = w.pc.calls.slice(mark).map(c => c.path);
  assert.ok(!reads.some(p => /\/versions|\/files|\/revisions/.test(p)), `読み直さない: ${reads.join(' ')}`);
  assert.deepEqual(b.rules, a.rules, '同じ写し');
  assert.deepEqual(b.histories, a.histories);
  // 変わったら読み直す
  await w.rules.writeFile('c1', w.s.id, P, ruleText('依頼の回し先', { note: '直した', body: '依頼は経理へ回す' }));
  w.pc.agentEditsRoutine(w.routine.id, { title: '担当が直した' });
  const c = await buildSnapshot({ rules: w.rules, store: w.store, companyId: 'c1', cache: b.cache });
  assert.equal(c.rules.items.find(x => x.type === 'rule').body, '依頼は経理へ回す');
  assert.equal(c.rules.items.find(x => x.type === 'routine').title, '担当が直した');
  assert.equal(c.histories.find(h => h.type === 'routine').versions.length, 2);
});

test('形: ruleItemOf は形の合わないファイルを出さない・routineItemOf は版の id が無ければ出さない', () => {
  assert.equal(ruleItemOf(P, '---\ntitle: x\n---\n\nb'), null);
  assert.equal(ruleItemOf('notes/x.md', ruleText('a')), null);
  assert.equal(routineItemOf({ id: 'r1', title: 't', triggers: [] }), null);
  assert.equal(routineItemOf({ id: 'r1', title: 't', triggers: [], latestRevisionId: 'v1' }).cron, '', 'schedule の trigger が無い時は空の cron');
  assert.throws(() => ruleContentOf(P, { kind: 'routing', title: 'a\nb', agents: [], sources: [], timing: 'always', note: '', body: 'x' }));
});

test('通知 API の口: path と送る形（鍵はヘッダーだけ・ルールの id は path に載せない）', async () => {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.authorization }); return { ok: true, status: 200, text: async () => JSON.stringify({ requests: [{ id: 'q1' }] }) }; };
  const n = createNotifyClient({ baseUrl: 'https://n.example', getKey: async () => 'k', fetch });
  await n.putRules('c1', { items: [], agents: [], sources: [], kinds: [], extra: 1 });
  await n.putRuleHistory('c1', { type: 'rule', id: P, versions: [] });
  assert.deepEqual(await n.pendingRuleRequests(), [{ id: 'q1' }]);
  await n.reportRuleRequest('q1', { ok: false, reason: 'conflict' });
  assert.deepEqual(calls.map(c => [c.method, c.url.replace('https://n.example', ''), c.body]), [
    ['PUT', '/api/v1/plugin/companies/c1/rules', { items: [], agents: [], sources: [], kinds: [] }],
    ['PUT', '/api/v1/plugin/companies/c1/rules/history', { type: 'rule', id: P, versions: [] }],
    ['GET', '/api/v1/plugin/rule-requests?status=pending', undefined],
    ['POST', '/api/v1/plugin/rule-requests/q1/result', { ok: false, reason: 'conflict' }],
  ]);
  assert.ok(calls.every(c => c.auth === 'Bearer k'));
  assert.ok(NOTIFY_API.putRules('c/1')[1].includes('c%2F1'));
});

test('PR #244 P2（2 回目）: 作った直後に落ちた後、次の回の前に照合が回って routinesSeen に入っても、印から見つけて作り直さない', async () => {
  const w = await setup();
  // 印を書く前から知っている同じ題の routine（候補に入れない）
  const old = w.pc.addRoutine('c1', { title: '夕方の確認' });
  await w.store.set('record', { ...(await w.store.get('record')), routinesSeen: [old.id] });
  const before = Object.keys(w.pc.routines).length;
  const real = w.store.set;
  let n = 0;
  w.store.set = async (k, v) => { if (k === 'record' && v?.routines && Object.values(v.routines).some(e => e.requestId === 'q1') && n++ === 0) throw new Error('store down'); return real(k, v); };
  await assert.rejects(applyRequest(req({ kind: 'create', ruleType: 'routine', ruleId: 'new-q1', draft: routineDraft() }), ctxOf(w)));
  w.store.set = real;
  const made = Object.values(w.pc.routines).find(x => x.title === '夕方の確認' && x.id !== old.id);
  assert.ok(made);
  // 間に照合が回る: 作った routine は「知らない routine」として routinesSeen に入る
  await runReconcile({ client: w.rules, pc: fakeAgents([], {}), store: w.store, companyId: 'c1', now: 1_000_500 });
  assert.ok((await w.store.get('record')).routinesSeen.includes(made.id), '照合が routinesSeen に入れた');
  assert.deepEqual(await applyRequest(req({ kind: 'create', ruleType: 'routine', ruleId: 'new-q1', draft: routineDraft() }), ctxOf(w, { now: 1_001_000 })), { ok: true });
  assert.equal(Object.keys(w.pc.routines).length, before + 1, '作り直さない（重複しない）');
  const rec = await w.store.get('record');
  assert.equal(rec.routines[made.id].requestId, 'q1', '作った routine を記録に入れる');
  assert.equal(rec.routines[old.id], undefined, '前から知っていた同じ題の routine は使わない');
  assert.ok(!rec.routinesSeen.includes(made.id), 'routinesSeen から外す');
  assert.ok(rec.routinesSeen.includes(old.id));
  assert.equal(rec.pendingCreates.q1, undefined, '印を外す');
});

test('PR #244 P3（2 回目）: 定期実行の保存が書けなかった時は記録に requestId を残さず、2 回目に「反映済み」と誤らない', async () => {
  const w = await setup();
  const r = w.routine;
  const failPatch = (method, p) => method === 'PATCH' && /^\/api\/routines\/[^/]+$/.test(p);
  const save = () => applyRequest(req({ kind: 'save', ruleType: 'routine', ruleId: r.id, draft: routineDraft({ title: '朝の確認（直した）' }), baseRevisionId: r.latestRevisionId }), ctxOf(w));
  w.pc.failNext = failPatch;
  assert.deepEqual(await save(), { ok: false, reason: 'write-failed' });
  const e = (await w.store.get('record')).routines[r.id];
  assert.notEqual(e.requestId, 'q1', '書けなかった書き込みの id は記録に残さない');
  assert.equal(e.approvedHash, routineHash(await w.rules.routine(r.id)), '記録は実物に揃える');
  assert.deepEqual(await save(), { ok: false, reason: 'write-failed' }, 'まだ書けない 2 回目を反映済み（ok）と言わない');
  w.pc.failNext = null;
  assert.deepEqual(await save(), { ok: true });
  assert.equal(w.pc.routines[r.id].title, '朝の確認（直した）');
  assert.equal((await w.store.get('record')).routines[r.id].requestId, 'q1', '書けた時は残す');
});

test('PR #244 P3（2 回目）: 反映の lock の 409（acquireLock の set の record-conflict）は失敗にせず次の回にもう一度', async () => {
  const w = await setup();
  const r = w.routine;
  w.requests.push(req({ kind: 'save', ruleType: 'routine', ruleId: r.id, draft: routineDraft({ title: '朝の確認（直した）' }), baseRevisionId: r.latestRevisionId }));
  const real = w.store.set;
  const conflictOn = key => async (k, v) => { if (k === key) throw Object.assign(new Error('409'), { code: 'record-conflict', key, status: 409 }); return real(k, v); };
  w.store.set = conflictOn('lock');
  const a = await applyPending({ notify: w.notify, rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 });
  assert.deepEqual([a.done, a.retry, a.failed, a.reports.length], [0, 1, 0, 0], 'lock の 409 は次の回（失敗に数えない）');
  assert.equal(w.pc.routines[r.id].title, 'Morning check', '書いていない');
  w.store.set = conflictOn('record'); // lock を取った後の記録の 409 は本当の失敗のまま
  const b = await applyPending({ notify: w.notify, rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 });
  assert.deepEqual([b.done, b.retry, b.failed], [0, 0, 1]);
  w.store.set = real;
  const c = await applyPending({ notify: w.notify, rules: w.rules, store: w.store, companyId: 'c1', now: 1_000_000 });
  assert.deepEqual([c.done, c.retry, c.failed], [1, 0, 0]);
  assert.equal(w.pc.routines[r.id].title, '朝の確認（直した）');
});
