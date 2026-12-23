import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judgeCard } from '../plugins/card-judge.mjs';
import { viewOf } from '../plugins/mobile/src/judge-view.mjs';
import { interactionToCard } from '../plugins/mobile/src/cards.mjs';

const scope = { companyId: 'co', ownerId: 'user', connectionId: 'line', accountId: 'me', service: 'mercari', transactionId: 'm12', role: 'seller' };
const createdAt = '2026-12-27T18:46:00+09:00';
const observedAt = '2026-12-27T19:11:22+09:00';
const question = { ...scope, id: 'pending-id', version: 1, status: 'pending', stage: 'pickup_time', createdAt };
const ref = 'https://example.test/transaction/m12';
const fact = (kind, extra) => ({ ...scope, kind, observedAt, source: 'service', ref, ...extra });
const shipped = fact('awaiting_buyer_review');
const decide = async (facts, patch, options) => (await import('../plugins/secretary/src/commerce.mjs')).commerceDecision({
  scope, facts, question: { ...question, ...patch }, ...options,
});
const item = { listing_id: 'm12', transaction_status: 'wait_review', transaction_url: ref };
const page = { as_of: observedAt, transactions: [item] };
const profile = { id: 'me' };
const read = async extra => (await import('../plugins/secretary/src/mercari.mjs')).readMercari({
  scope, getProfile: async () => profile, listMyTransactions: async () => page, ...extra,
});

test('本人が開いた任意の記録は早く渡した場合も選べる。催促と発送通知は引き続き止める', () => {
  const check = (prompt, extra = []) => {
    const labels = ['集荷で渡した', '自分で持ち込んだ', '集荷待ち', '予定変更', ...extra];
    const i = { id: 'q', issueId: 'i', kind: 'ask_user_questions', status: 'pending', createdAt, title: '発送の記録',
      payload: { version: 1, questions: [{ id: 'record', prompt, selectionMode: 'single', options: labels.map((label, n) => ({ id: String(n), label, description: '取引に記録します' })) }] } };
    const card = interactionToCard(i);
    const result = judgeCard(viewOf({ kind: 'interaction', id: i.id, issueId: i.issueId, card, question: card.question, ask: prompt, createdAt }));
    return result.fails.some(f => f.code === 'before-pickup');
  };
  assert.equal(check('発送の記録（任意）'), false);
  assert.equal(check('発送の記録（任意）\n集荷予定: 2026-12-28 12:00〜18:00'), false);
  assert.equal(check('集荷で渡しましたか？'), true);
  assert.equal(check('発送の記録（任意）\n集荷で渡しましたか？'), true);
  assert.equal(check('発送の記録（任意）', ['発送通知した']), true);
});

test('別の依頼IDで再度出た3件は同じ取引の発送を再確認した時だけ取り下げる。親・回答・評価・新しい依頼は維持', async () => {
  for (const [id, stage] of [['a','pickup_time'], ['b','shipping'], ['c','pickup_time'], ['d','preparation'], ['e','shipping_notice']]) {
    const r = await decide([shipped], { id, stage });
    assert.equal(r.closeQuestion, true);
    assert.equal(r.state, 'awaiting_buyer_review');
    assert.equal(r.parentDone, false);
    assert.equal(r.handover, null);
  }
  for (const patch of [{ id: '' }, { version: null }, { stage: 'review' }, { stage: 'verify_identity' }, { status: 'answered' },
    { createdAt: '2026-12-27T19:12:00+09:00' }, { createdAt: 'invalid' }, { isParent: true }, { requiresOwner: true }]) {
    assert.equal((await decide([shipped], patch)).closeQuestion, false, JSON.stringify(patch));
  }
  for (const key of Object.keys(scope)) {
    assert.equal((await decide([shipped], { [key]: 'other' })).closeQuestion, false, key);
    assert.equal((await decide([{ ...shipped, [key]: 'other' }])).closeQuestion, false, key);
    const incomplete = { ...scope, [key]: '' };
    assert.equal((await decide([{ ...shipped, ...incomplete }], incomplete, { scope: incomplete })).closeQuestion, false, key);
  }
});

test('送り状・本人申告・過去の証跡・矛盾・取得失敗で発送や完了を作らない', async () => {
  for (const facts of [[], [fact('label_created')], [fact('handed_over', { source: 'owner' })], [{ ...shipped, source: 'owner' }],
    [{ ...shipped, ref: '' }], [{ ...shipped, observedAt: 'invalid' }], [shipped, fact('awaiting_shipping')],
    [shipped, fact('awaiting_shipping', { observedAt: '2026-12-27T19:12:00+09:00' })]]) {
    assert.equal((await decide(facts)).closeQuestion, false);
  }
  assert.equal((await decide([], {}, { history: [shipped] })).closeQuestion, false);
  assert.equal((await decide([fact('awaiting_shipping')], {}, { history: [shipped] })).state, 'unverified');
});

test('予約変更・予定と通知の矛盾・日時不明・本人の引渡しは個別の根拠で保持。経過時間だけで発送しない', async () => {
  const slot = fact('pickup_scheduled', { source: 'calendar', observedAt: createdAt, until: '2026-12-27T19:00:00+09:00' });
  const changed = fact('pickup_rescheduled', { source: 'notification', until: '2026-12-28T19:00:00+09:00' });
  const pending = fact('awaiting_shipping');
  const hand = fact('handed_over', { source: 'owner', ref: 'answer/1' });
  const after = await decide([pending, slot]);
  assert.equal(after.mayAskHandover, true);
  assert.equal(after.state, 'awaiting_shipping');
  for (const additions of [[], [slot, changed], [slot, { ...changed, kind: 'pickup_scheduled' }], [slot, hand], [slot, { ...changed, until: null }]]) {
    const r = await decide([pending, ...additions]);
    assert.equal(r.mayAskHandover, false);
    assert.equal(r.closeQuestion, false);
  }
  const r = await decide([slot, hand, shipped], {}, { history: [hand] });
  assert.equal(r.pickup.until, slot.until);
  assert.equal(r.handover.ref, hand.ref);
  assert.equal(r.service.observedAt, observedAt);
  assert.equal(r.history.filter(e => e.kind === 'handed_over').length, 1);
  assert.equal(r.service.occurredAt, undefined);
});

test('購入者と配送の進捗は出品者側の判断と別。評価待ちは終了しない', async () => {
  for (const [role, kind] of [['buyer', 'in_transit'], ['buyer', 'awaiting_buyer_review'], ['delivery', 'delivered']]) {
    const other = { ...scope, service: 'store', role };
    const r = await decide([fact(kind, other)], other, { scope: other });
    assert.equal(r.state, kind);
    assert.equal(r.closeQuestion, false);
    assert.equal(r.parentDone, false);
  }
  assert.equal((await decide([fact('completed')])).parentDone, true);
});

test('本人の出品取引だけを全ページ照合。似たタイトルを無視し評価待ちを区別する', async () => {
  const calls = [];
  const result = await read({ listMyTransactions: async args => {
    calls.push(args);
    return args.cursor ? page : { ...page, next_cursor: 'next', transactions: [{ ...item, listing_id: 'm123', transaction_status: 'wait_shipping' }] };
  } });
  assert.deepEqual(calls, [{}, { cursor: 'next' }]);
  assert.deepEqual(result, [shipped]);
  for (const [transaction_status, kind] of [['wait_payment','awaiting_payment'], ['wait_shipping','awaiting_shipping'], ['wait_done','awaiting_seller_review']]) {
    const facts = await read({ listMyTransactions: async () => ({ ...page, transactions: [{ ...item, transaction_status }] }) });
    assert.deepEqual(facts, [fact(kind)]);
  }
});

test('誤接続・途中の失敗・重複・欠損・未知の取引・ページ循環では確定しない', async () => {
  let reads = 0;
  assert.deepEqual(await read({ getProfile: async () => ({ id: 'else' }), listMyTransactions: async () => { reads++; return page; } }), []);
  assert.equal(reads, 0);
  let check = 0;
  assert.deepEqual(await read({ getProfile: async () => ++check === 1 ? profile : { id: 'changed' } }), []);
  for (const extra of [{ scope: { ...scope, role: 'buyer' } }, { scope: { ...scope, service: 'store' } },
    { listMyTransactions: async () => { throw Error('private'); } },
    ...[{ transactions: [item, item] }, { transactions: [] }, { transactions: null }, { transactions: [{ ...item, transaction_status: 'toString' }] },
      { as_of: '' }, { next_cursor: 'same' }].map(patch => ({ listMyTransactions: async () => ({ ...page, ...patch }) }))]) {
    assert.deepEqual(await read(extra), []);
  }
});

test('日付・参照先・予約の更新に不整合がある間は催促しない。未定の後の再予約は有効', async () => {
  for (const as_of of ['2026-02-30T12:00:00+09:00', '2026-12-27T24:00:00+09:00']) {
    assert.deepEqual(await read({ listMyTransactions: async () => ({ ...page, as_of }) }), []);
  }
  for (const transaction_url of ['https://example.test/transaction/m13', 'https://example.test/product/m12']) {
    assert.deepEqual(await read({ listMyTransactions: async () => ({ ...page, transactions: [{ ...item, transaction_url }] }) }), []);
  }
  const unconfirmed = fact('pickup_rescheduled', { source: 'owner', observedAt: createdAt });
  const slot = fact('pickup_scheduled', { source: 'calendar', observedAt: '2026-12-27T18:51:00+09:00', until: '2026-12-27T19:00:00+09:00' });
  const pending = fact('awaiting_shipping');
  assert.equal((await decide([pending, slot], {}, { history: [unconfirmed] })).mayAskHandover, true);
  assert.equal((await decide([pending, slot, { ...slot, until: null }])).mayAskHandover, false);
  const waiting = fact('waiting_pickup', { source: 'owner' });
  assert.equal((await decide([pending, slot, waiting])).mayAskHandover, false);
  assert.equal((await decide([shipped, waiting])).closeQuestion, false);
});

test('担当の標準入力から判定し、取得不完全・別の本人を非ゼロで返し原文を出さない', () => {
  const cli = fileURLToPath(new URL('../plugins/secretary/src/mercari.mjs', import.meta.url));
  const run = extra => spawnSync(process.execPath, [cli], { encoding: 'utf8', input: JSON.stringify({ scope, question, before: profile, after: profile, pages: [page], ...extra }) });
  const ok = run({});
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).closeQuestion, true);
  for (const patch of [{ before: { id: 'private' } }, { pages: [{ ...page, next_cursor: 'private' }] }, { pages: [] }]) {
    const fail = run({ ...patch, history: [shipped] });
    assert.notEqual(fail.status, 0);
    assert.equal(fail.stdout.includes('private') || fail.stderr.includes('private'), false);
  }
});
