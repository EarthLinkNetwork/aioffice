import { dailyLabel } from '../../product-labels.mjs';
// AI カンパニーの画面の左メニュー（純関数・画面の外）。並びはモックと仕様に合わせる:
// ダッシュボード → AI オフィス → 受信箱 → 秘書 → タスクボード → 日刊 → 会社 → 設定（仕様 2026-12-19 §決まった事 4）。
// 8 つとも、別の画面へ移らず、この全画面の中に出す（中身は sections.mjs が各 plugin の部品で出す）。
// 「タスクボード」は人がやる事（予定とタスク）。全部の課題の Kanban は「会社」の中の「AI の仕事」（仕様 §言葉の分け方）。
// icon はモック（docs/mocks/paperclip-ai-company-console.html v2）の各行の絵文字に合わせる（見た目の契約）。
export const MENU = [
  { id: 'dashboard', label: 'ダッシュボード', icon: '📊' },
  { id: 'office', label: 'AI オフィス', icon: '🖼️' },
  { id: 'inbox', label: '受信箱', icon: '📥' },
  { id: 'secretary', label: '秘書', icon: '💬' },
  { id: 'taskboard', label: 'タスクボード', icon: '🗂️' },
  { id: 'dailytimes', label: dailyLabel, icon: '📰' },
  { id: 'company', label: '会社', icon: '🏢' },
  { id: 'settings', label: '設定', icon: '⚙️' },
];

export const DEFAULT_MENU_ID = 'dashboard';

// 開けない時の文。member でない・ログインしていない以外の失敗を「member でない」と書かない（0.1.1 まで、権限の申告漏れの失敗をそう出していた）。
// 本体の橋は worker の err.code を落とし message だけを渡すことがあるので、文でも見る
export function deniedText({ code, message } = {}) {
  const m = String(message || '');
  if (code === 'NOT_LOGGED_IN' || /ログインしていません/.test(m)) return 'ログインすると見られます。';
  if (code === 'NOT_A_MEMBER' || /member ではありません/.test(m)) return 'この会社は、あなたが member の時だけ見られます。';
  return `画面を開けませんでした。設定か plugin の不具合です（${m.slice(0, 200) || '理由の記録なし'}）。`;
}

// メニューの id が既知か
export function isMenuId(id) {
  return MENU.some(m => m.id === id);
}

// 開いている画面と URL の # の行き来（#inbox・#secretary/<id>）。知らない # はダッシュボード
export const hashOf = (id, arg = null) => `#${id}${arg ? `/${encodeURIComponent(arg)}` : ''}`;
export function parseHash(hash) {
  const [id, ...rest] = String(hash || '').replace(/^#/, '').split('/');
  if (!isMenuId(id)) return { id: DEFAULT_MENU_ID, arg: null };
  let arg = null; try { arg = decodeURIComponent(rest.join('/')) || null; } catch { arg = null; }
  return { id, arg };
}
