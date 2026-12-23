// TestFlight の指摘（2026-12-01）を受けたアプリの直し。RN に依らない部分と、画面の並びを確かめる。
// F1・F2: 判断の材料（brief）の 4 つ・同じ文の重なりを取り除く。F3: 受信箱の出どころの絞り込みと並び・急ぎは必ず出す。
// F4: 課題の画面の本文と最近の経緯。F5: 推奨を一番上・選択肢の説明・「担当と話す」は選択肢の後ろ。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { briefOf, dedupeSections, originOf, originLabel, sectionTitle, shownSections } from '../apps/mobile/src/card.ts';
import { inboxRows, originCount, shownBecauseUrgent, toggleKind, ORIGIN_SEGS, KIND_SEGS } from '../apps/mobile/src/inbox/order.ts';
import { choiceLayout, isPremiseSection, optionDescription, optionLabel, orderedOptions, recommendedId, showRecommendationText } from '../apps/mobile/src/decide.ts';
import { toIssue } from '../apps/mobile/src/notify/http.ts';
import { detailLayout } from '../apps/mobile/src/layout.ts';
import { commentHead, hasIssueText } from '../apps/mobile/src/board/logic.ts';

process.env.TZ = 'Asia/Tokyo';
const NOW = Date.parse('2026-12-01T09:00:00+09:00');
const card = o => ({ v: 1, id: 'x', kind: 'decision', risk: 'internal', title: 't', summary: '', recommendation: '', options: [], deadline: null, sections: [], links: [], createdAt: null, actions: [], ...o });
const src = f => readFileSync(new URL(`../apps/mobile/src/${f}`, import.meta.url), 'utf8');

// ---- F3: 出どころ ----
test('出どころ: plugin が付けた secretary・report はそのまま、ほかの文字（外の仕組みの名前）は開発', () => {
  assert.equal(originOf(card({ origin: 'secretary' })), 'secretary');
  assert.equal(originOf(card({ origin: 'report' })), 'report');
  assert.equal(originOf(card({ origin: 'dev-system' })), 'outside');
  assert.equal(originLabel('outside'), '開発');
});

test('出どころ: 付いていない・古い形（{ issueId }）の時は id と種類で推し量る', () => {
  assert.equal(originOf(card({ id: 'interaction:co1:oq.ab12', kind: 'interaction' })), 'outside');
  assert.equal(originOf(card({ id: 'notice:co1:x', kind: 'notice' })), 'report');
  assert.equal(originOf(card({ id: 'r1', kind: 'report' })), 'report');
  assert.equal(originOf(card({ id: 'decision:co1:d1', origin: { issueId: 'i1' } })), 'secretary');
  assert.equal(originOf(card({ id: 'a1', kind: 'approval', origin: null })), 'secretary');
  assert.equal(originOf(card({ id: 'a1', origin: '  ' })), 'secretary', '空の文字は付いていないのと同じ');
});

const S1 = card({ id: 's1' }), S2 = card({ id: 's2' });
const C1 = card({ id: 'interaction:co:oq.01', kind: 'interaction' });
const R1 = card({ id: 'n1', kind: 'notice' });
const U = card({ id: 'u-report', kind: 'notice', deadline: '2026-12-01T18:00:00+09:00' }); // 急ぎの報告
const M = card({ id: 'mail', risk: 'external-send' });
const ALL = [R1, C1, S1, U, M, S2];
const ids = xs => xs.map(x => x.id);

test('並びの既定: 急ぎ → 秘書 → 開発 → 報告、同じ出どころの中はサーバーの並び', () => {
  assert.deepEqual(ids(inboxRows(ALL, 'all', 'all', NOW)), ['u-report', 's1', 'mail', 's2', 'interaction:co:oq.01', 'n1']);
});

test('出どころで絞っても、急ぎの物は必ず一番上に出る（見逃さない）', () => {
  assert.deepEqual(ids(inboxRows(ALL, 'secretary', 'all', NOW)), ['u-report', 's1', 'mail', 's2']);
  assert.deepEqual(ids(inboxRows(ALL, 'outside', 'all', NOW)), ['u-report', 'interaction:co:oq.01']);
  assert.deepEqual(ids(inboxRows(ALL, 'report', 'all', NOW)), ['u-report', 'n1']);
  assert.equal(shownBecauseUrgent(U, 'secretary', 'all', NOW), true);
  assert.equal(shownBecauseUrgent(U, 'report', 'all', NOW), false);
});

test('種類で絞る（急ぎだけ・返信だけ）は出どころと重ねられ、返信だけでも急ぎは出る。もう一度押すと外れる', () => {
  assert.deepEqual(ids(inboxRows(ALL, 'all', 'urgent', NOW)), ['u-report']);
  assert.deepEqual(ids(inboxRows(ALL, 'all', 'mail', NOW)), ['u-report', 'mail']);
  assert.deepEqual(ids(inboxRows(ALL, 'outside', 'mail', NOW)), ['u-report']);
  assert.equal(toggleKind('all', 'urgent'), 'urgent');
  assert.equal(toggleKind('urgent', 'urgent'), 'all');
  assert.equal(toggleKind('urgent', 'mail'), 'mail');
  assert.deepEqual(ORIGIN_SEGS.map(s => s.label), ['すべて', '秘書', '開発', '報告']);
  assert.deepEqual(KIND_SEGS.map(s => s.label), ['急ぎだけ', '返信だけ']);
});

test('出どころの数', () => {
  assert.equal(originCount(ALL, 'all'), 6);
  assert.equal(originCount(ALL, 'secretary'), 3);
  assert.equal(originCount(ALL, 'outside'), 1);
  assert.equal(originCount(ALL, 'report'), 2);
});

test('受信箱の画面: 出どころの札・急ぎの物は絞り込みに合わなくても出す印', () => {
  const s = src('screens/Inbox.tsx');
  assert.match(s, /inboxRows\(cards, origin, kind\)/);
  assert.match(s, /originLabel\(originOf\(card\)\)/);
  assert.match(s, /urgentOnly=\{shownBecauseUrgent\(x, origin, kind\)\}/);
});

// ---- F1・F2: 判断の材料 ----
test('brief: 4 つを読み、各 400 字で切る。形が違う・全部空なら null', () => {
  const b = briefOf(card({ brief: { what: ' 元 ', history: 'h', now: 'n'.repeat(500), ask: 'a' } }));
  assert.deepEqual({ ...b, now: b.now.length }, { what: '元', history: 'h', now: 400, ask: 'a' });
  assert.equal(briefOf(card({})), null);
  assert.equal(briefOf(card({ brief: 'x' })), null);
  assert.equal(briefOf(card({ brief: { what: '', history: ' ', now: 1, ask: null } })), null);
  assert.deepEqual(briefOf(card({ brief: { ask: '延ばすか' } })), { what: '', history: '', now: '', ask: '延ばすか' });
});

test('同じ文の重なりを取り除く: 2 つの箱に同じ期限・止まっている・最後のコメントの文が出ない', () => {
  const secs = [
    { kind: 'body', label: '詳細', text: '期限: 12/3\n止まっている: 返事待ち\n最後のコメント: 先方に確認中' },
    { kind: 'field', label: '状況', text: '期限: 12/3。\n止まっている:  返事待ち\n担当: 秘書' },
    { kind: 'body', label: '経緯', text: '最後のコメント: 先方に確認中' },
  ];
  const out = dedupeSections(secs);
  assert.deepEqual(out.map(s => s.text), ['期限: 12/3\n止まっている: 返事待ち\n最後のコメント: 先方に確認中', '担当: 秘書']);
});

test('重なりの除去: 要約と同じ行も落とす・送る本文と元の文は全文を残す・項目のある節は残す', () => {
  const out = dedupeSections([
    { kind: 'body', label: '詳細', text: '会議を延ばすか決める' },
    { kind: 'outgoing', label: '', text: '会議を延ばすか決める' },
    { kind: 'field', label: '項目', text: '会議を延ばすか決める', fields: [{ label: '期限', value: '12/3' }] },
  ], ['会議を延ばすか決める']);
  assert.deepEqual(out.map(s => [s.kind, s.text]), [['outgoing', '会議を延ばすか決める'], ['field', '']]);
});

test('brief がある時は詳細（body）の代わりに 4 つを出し、ほかの節は brief と重なる行を落とす', () => {
  const c = card({
    brief: { what: '取引先との定例', history: '先週から返事待ち', now: '期限は 12/3', ask: '期限を 12/10 に延ばすか' },
    sections: [{ kind: 'body', label: '詳細', text: 'X がブロックにした' }, { kind: 'field', label: '状況', text: '期限は 12/3\n担当: 秘書' }, { kind: 'caution', label: '', text: '先方の都合' }],
  });
  assert.deepEqual(shownSections(c).map(s => [s.kind, s.text]), [['field', '担当: 秘書'], ['caution', '先方の都合']]);
  const plain = card({ sections: [{ kind: 'body', label: '詳細', text: 'X がブロックにした' }] });
  assert.deepEqual(shownSections(plain).map(s => s.text), ['X がブロックにした'], 'brief が無ければ今の詳細');
});

// ---- F5: 推奨・選択肢の説明 ----
test('推奨: primary の選択肢、無ければ推奨の文と同じ名前の選択肢。一番上に「（推奨）」で出す', () => {
  const c = card({ options: [{ id: 'a', label: '延ばさない' }, { id: 'b', label: '12/10 に延ばす', style: 'primary' }] });
  assert.equal(recommendedId(c), 'b');
  assert.deepEqual(orderedOptions(c).map(o => o.id), ['b', 'a']);
  assert.deepEqual(choiceLayout(c).opts.map(o => o.id), ['b', 'a']);
  assert.equal(optionLabel(c.options[1], true), '（推奨）12/10 に延ばす');
  assert.equal(optionLabel(c.options[0], false), '延ばさない');
  const byText = card({ recommendation: '推奨: 延ばさない', options: [{ id: 'a', label: '12/10 に延ばす' }, { id: 'b', label: '延ばさない' }] });
  assert.equal(recommendedId(byText), 'b');
  assert.equal(showRecommendationText(byText), false, 'ボタンの（推奨）で足りる');
  const unknown = card({ recommendation: '先方の返事を待つ', options: [{ id: 'a', label: 'はい' }] });
  assert.equal(recommendedId(unknown), null);
  assert.equal(showRecommendationText(unknown), true, '推奨の選択肢が分からない時は文を出す');
});

test('選択肢の説明: actions の description（80 字まで）、無ければ選択肢の note', () => {
  const c = card({ options: [{ id: 'a', label: 'A', note: '古い説明' }, { id: 'b', label: 'B', note: 'n' }, { id: 'c', label: 'C' }], actions: [{ id: 'a', label: 'A', description: '期限を 12/10 にして担当に知らせる' }, { id: 'c', label: 'C', description: 'x'.repeat(100) }] });
  assert.equal(optionDescription(c, c.options[0]), '期限を 12/10 にして担当に知らせる');
  assert.equal(optionDescription(c, c.options[1]), 'n');
  assert.equal(optionDescription(c, c.options[2]).length, 80);
});

test('要約を出さない画面（判断の画面で決めてほしい事がある時）は、要約と同じ行を節から落とさない（画面から消えない）', () => {
  const c = card({
    summary: '先方は 12/10 なら出られる',
    brief: { what: '定例', history: '', now: '', ask: '延ばすか' },
    sections: [{ kind: 'field', label: '状況', text: '先方は 12/10 なら出られる\n担当: 秘書' }],
  });
  assert.deepEqual(shownSections(c, { summaryShown: false }).map(s => s.text), ['先方は 12/10 なら出られる\n担当: 秘書'], '要約を出さない時は残す');
  assert.deepEqual(shownSections(c).map(s => s.text), ['担当: 秘書'], '要約を出す画面（既定）は重なりを落とす');
  assert.deepEqual(shownSections(c, { summaryShown: true }).map(s => s.text), ['担当: 秘書']);
  // 2026-12-04 から判断の画面は、決めてほしい事（聞いている事）がある時も要約を前提に出す（layout.ts）。前提に出すので重なりは落としてよい
  const lay = detailLayout(c);
  assert.equal(lay.ask, '延ばすか');
  assert.equal(lay.premise, '先方は 12/10 なら出られる', '要約は前提に出る（画面から消えない）');
  assert.deepEqual(lay.sections.map(x => x.text), ['担当: 秘書']);
  const s = src('screens/Detail.tsx');
  const choice = s.slice(s.indexOf('function Choice('), s.indexOf('function Questions('));
  assert.match(choice, /const lay = detailLayout\(card\);\s*const secs = lay\.sections;/);
  assert.ok(choice.includes('numberOfLines={lay.premiseFold?PREMISE_LINES:undefined}'));
});

test('判断と元の情報と相談を分ける。推奨は未選択で、確定時だけ送信の段へ進む', () => {
  const s = src('screens/Detail.tsx');
  const choice = s.slice(s.indexOf('function Choice('), s.indexOf('function Questions('));
  const at = k => { const i = choice.indexOf(k); assert.ok(i >= 0, k); return i; };
  assert.ok(at('lay.ask||card.title') < at('lay.premiseFold'));
  assert.ok(at('lay.premiseFold') < at('secs.filter(isPremiseSection)'));
  assert.ok(at('secs.filter(isPremiseSection)') < at('回答を選択'));
  assert.ok(at('lay.outgoing') < at('回答を選択'));
  assert.ok(choice.includes('isGuarded(card)?secs.filter(isPremiseSection)'), '外部送信、金銭、取り消せない判断は選択前に全文を表示');
  assert.ok(choice.includes('isGuarded(card)?lay.premise:facts.context'), '通常の依頼は短い前提を先に出す');
  assert.ok(at('onPress={source}') < at('回答を選択'), '元の情報を選択前に開ける');
  assert.ok(choice.includes('pick(checked?null:o)'));
  assert.ok(choice.includes('onPress={()=>selected&&press(selected)}'));
  assert.ok(choice.includes('disabled={!selected||missing||!!sending}'));
  assert.ok(choice.includes('optionDescription(card,o)'));
  assert.ok(s.includes("pane==='source'") && s.includes("pane==='chat'"));
  assert.equal(s.match(/<CardTalk /g)?.length,1);
  assert.doesNotMatch(choice, /<TalkButton|<CardTalk/);
  assert.match(choice, /optionLabel\(o, o\.id === rec\)/);
  assert.match(choice, /この判断には押す選択肢が付いていません/, '文で答える時はそう書く');
  assert.doesNotMatch(choice, /<TalkButton talk=\{talk\} \/>/, '担当と話すを選択肢より目立たせない');
});

// ---- F4: 課題の本文と最近の経緯 ----
test('課題の本文（2000 字まで）と最近のコメント（最大 3 つ・200 字まで）を読む。形の違う物は落とす', () => {
  const x = toIssue({ id: 'i1', title: 't', column: 'todo', body: ' 本文 '.repeat(1) + 'b'.repeat(2500), recent: [
    { author: '秘書', at: '2026-12-01T08:05:00+09:00', text: 'c'.repeat(300) },
    { author: 1, at: null, text: '名前と時は無くてよい' },
    { text: '' }, null, 'x',
    { author: 'a', at: '', text: '3 つ目' },
    { author: 'b', at: '', text: '4 つ目は出さない' },
  ] });
  assert.equal(x.body.length, 2000);
  assert.ok(x.body.startsWith('本文'));
  assert.equal(x.recent.length, 3);
  assert.equal(x.recent[0].text.length, 200);
  assert.deepEqual(x.recent[1], { author: '', at: '', text: '名前と時は無くてよい' });
  assert.equal(x.recent[2].text, '3 つ目');
  const old = toIssue({ id: 'i2', title: 't', column: 'todo' });
  assert.equal(old.body, undefined); assert.equal(old.recent, undefined);
  assert.equal(hasIssueText(old), false);
  assert.equal(hasIssueText(x), true);
});

test('コメントの見出し: 書いた人 · 月/日 時:分（時が読めなければ名前だけ）', () => {
  assert.equal(commentHead({ author: '秘書', at: '2026-12-01T08:05:00+09:00', text: '' }), '秘書 · 12/1 8:05');
  assert.equal(commentHead({ author: '', at: 'x', text: '' }), '—');
});

test('課題の画面: 本文と最近の経緯を出し、無い時は今のまま Web で開く', () => {
  const s = src('screens/Board.tsx');
  const issue = s.slice(s.indexOf('export function Issue('));
  assert.match(issue, /<Sec title="本文">/);
  assert.match(issue, /<Sec title="最近の経緯">/);
  assert.match(issue, /commentHead\(r\)/);
  assert.match(issue, /hasIssueText\(issue\) \? 'Web の課題のページで全部を見る' : 'Web の課題のページで開く'/);
});

test('brief があっても全文の body（full）は落とさず前提として残す（PR #267 のレビュー P2）', () => {
  const c = card({
    brief: { what: '仕入れ先', history: '', now: '状態: 作業中', ask: 'どちらにしますか' },
    sections: [{ kind: 'body', label: 'Question', text: 'どちらにしますか' }, { kind: 'body', label: '詳細（全文）', text: '先方は月曜に使う。B 社だと間に合わない', full: true }],
  });
  const out = shownSections(c);
  assert.deepEqual(out.map(s => [s.kind, s.text]), [['body', '先方は月曜に使う。B 社だと間に合わない']]);
  assert.ok(isPremiseSection(out[0]), '押すボタンより上に出す');
});

test('全文の body（full）は重なり取りで行を落とさず、見出しは送られた label を出す（レビュー P3）', () => {
  const full = { kind: 'body', label: '詳細（全文）', text: 'どちらにしますか\nB 社だと間に合わない', full: true };
  const c = card({ brief: { what: '仕入れ先', history: '', now: '', ask: 'どちらにしますか' }, sections: [{ kind: 'body', label: 'Question', text: 'どちらにしますか' }, full] });
  const out = shownSections(c);
  assert.deepEqual(out, [full], 'full の無い body は落ち、full の body は全文のまま');
  assert.equal(sectionTitle(full), '詳細（全文）');
  assert.equal(sectionTitle({ kind: 'body', label: 'Details', text: 'x' }), '詳細');
});
