// タスクボードの入口: URL の ?view=・左メニューの「秘書」・件のページから戻った時の URL（public/plugins/board/src/nav-lib.mjs）
// 2026-12-16 の決め（docs/ops/agent-runtime.md の「タスクボードの画面の入口」）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { VIEWS, viewFrom, resolveView, secretaryHref, searchWithoutView, closeCaseHref, openCaseHref, CASE_STATE, isPushedCase, sidebarClickPlan } from '../plugins/board/src/nav-lib.mjs';
import { caseIdFrom } from '../plugins/board/src/case-lib.mjs';
import { DICT } from '../plugins/office/src/i18n.mjs';

test('view=: VIEWS にある値だけ受け付ける', () => {
  assert.deepEqual(VIEWS, ['desk', 'kanban', 'list']);
  assert.equal(viewFrom('?view=desk'), 'desk');
  assert.equal(viewFrom('?case=a&view=list'), 'list');
  for (const bad of ['', '?view=', '?view=board', '?view=DESK', '?view=desk%20', null, undefined]) assert.equal(viewFrom(bad), null, String(bad));
});

test('出す表示: URL の view が先・無ければ覚えた表示・それも無い（知らない値）なら秘書', () => {
  assert.deepEqual(resolveView('?view=desk', 'kanban'), { view: 'desk', fromUrl: true });
  assert.deepEqual(resolveView('', 'kanban'), { view: 'kanban', fromUrl: false });
  assert.deepEqual(resolveView('?view=nope', 'list'), { view: 'list', fromUrl: false });
  assert.deepEqual(resolveView('', null), { view: 'desk', fromUrl: false });
  assert.deepEqual(resolveView('', 'zzz'), { view: 'desk', fromUrl: false });
});

test('左メニューの「秘書」の行き先は /<prefix>/board?view=desk（「タスクボード」は ?view= の無い /<prefix>/board のまま）', () => {
  assert.equal(secretaryHref('/CMP/board'), '/CMP/board?view=desk');
  assert.equal(viewFrom(new URL(secretaryHref('/CMP/board'), 'http://x').search), 'desk');
});

test('別の表示を選んだら URL の view だけを外す（ほかの印は残す）', () => {
  assert.equal(searchWithoutView('?view=desk'), '');
  assert.equal(searchWithoutView('?view=desk&x=1'), '?x=1');
  assert.equal(searchWithoutView(''), '');
});

test('件のページを閉じる時の URL: URL の指定で出していた表示は URL にも残す（表示と URL が食い違わない）', () => {
  assert.equal(closeCaseHref('/CMP/board', 'desk', true), '/CMP/board?view=desk');
  assert.equal(closeCaseHref('/CMP/board', 'kanban', false), '/CMP/board');
  assert.equal(closeCaseHref('/CMP/board', 'bad', true), '/CMP/board');
  // 件へ入る URL も同じ。再読み込みしても件が読め、戻った先の表示が決まる
  assert.equal(openCaseHref('/CMP/board', 'abc', 'desk', true), '/CMP/board?view=desk&case=abc');
  assert.equal(openCaseHref('/CMP/board', 'abc', 'kanban', false), '/CMP/board?case=abc');
  assert.equal(openCaseHref('/CMP/board', 'a b', 'bad', true), '/CMP/board?case=a%20b');
  assert.equal(caseIdFrom('?case=abc&view=desk'), 'abc');
  assert.equal(resolveView('?case=abc&view=desk', 'list').view, 'desk');
  assert.equal(resolveView('?case=abc', 'list').view, 'list');
});

test('「← 戻る」で履歴を戻すのは、画面の中で積んだ件だけ', () => {
  assert.equal(isPushedCase(CASE_STATE), true);
  for (const s of [null, undefined, {}, { key: 'x' }]) assert.equal(isPushedCase(s), false);
});

test('左メニューを押した時: ボードのページなら画面の中で切り替え・同じ URL なら何もしない・ボード以外は本体のリンクに任せる', () => {
  const b = '/CMP/board';
  assert.equal(sidebarClickPlan({ pathname: '/CMP/board', search: '', boardPath: b, href: secretaryHref(b) }), 'spa');
  assert.equal(sidebarClickPlan({ pathname: '/CMP/board/', search: '?case=x', boardPath: b, href: secretaryHref(b) }), 'spa');
  assert.equal(sidebarClickPlan({ pathname: '/CMP/board', search: '?view=desk', boardPath: b, href: secretaryHref(b) }), 'same');
  assert.equal(sidebarClickPlan({ pathname: '/CMP/board', search: '?view=desk', boardPath: b, href: b }), 'spa');
  assert.equal(sidebarClickPlan({ pathname: '/CMP/office', search: '', boardPath: b, href: secretaryHref(b) }), 'host');
  assert.equal(sidebarClickPlan({ pathname: '/EAR/board', search: '', boardPath: b, href: secretaryHref(b) }), 'host');
});

test('文言: 左メニューの「秘書」は既存の board_view_desk（英 Secretary・日 秘書）を使う', () => {
  assert.equal(DICT.en.board_view_desk, 'Secretary');
  assert.equal(DICT.ja.board_view_desk, '秘書');
  const s = fs.readFileSync(new URL('../plugins/board/src/board.mjs', import.meta.url), 'utf8');
  assert.match(s, /'data-board-nav': '1'/, '既存の印は残す');
  assert.match(s, /'data-board-nav': 'secretary'[^\n]*t\('board_view_desk'\)/);
});

test('秘書の画面: 入力欄を最初に描き、下に貼りつけない（計測の仕組みも無い）', () => {
  const desk = fs.readFileSync(new URL('../plugins/board/src/desk.mjs', import.meta.url), 'utf8');
  const ask = fs.readFileSync(new URL('../plugins/board/src/ask.mjs', import.meta.url), 'utf8');
  const lib = fs.readFileSync(new URL('../plugins/board/src/ask-lib.mjs', import.meta.url), 'utf8');
  const loading = desk.slice(desk.indexOf("if (!ready || listLoading)"));
  assert.ok(loading.indexOf('askBox') < loading.indexOf("t('desk_decide')"), '読み込み中も、決める物の見出しより前に入力欄');
  const main = desk.slice(desk.indexOf("'data-desk-reading'"));
  assert.ok(main.indexOf('askBox') < main.indexOf("t('desk_decide')"), '入力欄が「決めてほしい」の見出しより前');
  assert.ok(main.indexOf("t('desk_going')") < main.indexOf('TalksSection'), '「秘書との話」は進めている物の後');
  assert.ok(!/h\(AskBox/.test(main), '入力欄を下で作り直さない');
  assert.doesNotMatch(ask, /sticky|coverGap|setInterval|elementsFromPoint/);
  assert.doesNotMatch(lib, /coverGap/);
});
