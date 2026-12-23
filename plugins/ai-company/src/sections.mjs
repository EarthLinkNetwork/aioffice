// 画面の中の section（in-page）の中身の記述子（純関数・画面の外・React を使わない）。
// 仕様: docs/design/2026-12-19-ai-company-console.md §作る順 3・4。
// section は、既にある画面（board の Kanban など）への導線を出す。まだ画面が無い物（日刊の号・まとめた設定）は正直に「準備中」。
// 行き先の href は会社の prefix を頭に付ける（本体の resolveHref と同じ形）。prefix が無い時は導線を出さない（作れないため）。

import { MENU } from './menu.mjs';

// section の見出しは左メニューのラベルと 1 つの正本（menu.mjs）で揃える（表記のぶれ・重複を避ける）
function menuLabel(id) {
  const item = MENU.find(m => m.id === id);
  return item ? item.label : String(id || '');
}

// 会社の prefix を頭に付けた href（prefix 無しは null）
function at(prefix, path) {
  const p = String(prefix || '');
  return p ? `/${encodeURIComponent(p)}/${path}` : null;
}

// in-page の section の id（dashboard は枠の画面なので別・nav 項目は別画面へ移るので別）
export const SECTION_IDS = ['inbox', 'dailytimes', 'company', 'settings'];
export function isSectionId(id) { return SECTION_IDS.includes(id); }

// section の中身。id ごとに、説明（desc）と、既にある画面への導線（links = [{label, href}]）と、備考（note）。
// inbox は worker の frame.inbox（判断待ちの件数）を出す（dataKey）。
export function sectionView(id, prefix) {
  switch (id) {
    case 'inbox':
      return {
        title: '受信箱',
        desc: 'AI から人への知らせ（承認・判断・問い・報告）。ここに「決めてほしい事」が集まります。',
        dataKey: 'frame.inbox',
        links: [],
        note: '一覧と片付けは iPhone の受信箱アプリが本体です（承認・判断はそこで行います）。',
      };
    case 'company':
      // 作る順 4: 全部の課題の Kanban（AI の担当の仕事）を「会社」の中に置く（board の ?view=kanban）。
      return {
        title: '会社',
        desc: '部署・担当・業務ルール。AI の担当の仕事（Paperclip の課題）はここで見ます。',
        links: [{ label: 'AI の仕事（全部の課題の Kanban）を開く ↗', href: at(prefix, 'board?view=kanban') }].filter(l => l.href),
        note: '部署・担当の様子は「AI オフィス」と iPhone の会社の画面にあります。',
      };
    case 'dailytimes':
      return {
        title: menuLabel('dailytimes'),
        desc: '今日の号。',
        links: [],
        note: 'この画面はこれから用意します（まだ号を出す画面がありません）。',
      };
    case 'settings':
      return {
        title: '設定',
        desc: 'つないでいる会社・通知・秘書の見回りの間隔など。',
        links: [],
        note: '設定は各 plugin が持ちます（通知は notify、秘書は board の設定など）。まとめた設定の画面はこれから用意します。',
      };
    default:
      return { title: String(id || ''), desc: '', links: [], note: '' };
  }
}
