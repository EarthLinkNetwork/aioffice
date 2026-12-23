// ダッシュボードの「枠」（frame）の仕組み（純関数・画面の外）。仕様 §決まった事 6・§作る順 2。
// ダッシュボードは枠を差し込む容器。枠は「descriptor（記述子）」で表し、会社に特化した枠（費用など）は画面に書かず、
// 会社の設定（settings.mjs の frames）から差し込む。
//
// 枠の記述子の形:
//   id    : 一意の文字列
//   title : 見出し（日本語）
//   src   : その枠を出している所の名前（モックの右上の破線タグ）
//   size  : 'normal' | 'wide'（wide は 2 列ぶん）
//   order : 並び（小さい順。モックの並びに合わせる）

// どの会社でも出す枠（モック v2 の並び）
export const BUILTIN_FRAMES = [
  { id: 'decide', title: '決めてほしい事', src: '受信箱', size: 'normal', order: 10 },
  { id: 'activity', title: '担当の動き', src: '会社', size: 'normal', order: 20 },
  { id: 'office', title: '🖼️ AI オフィス（縮小）', src: 'AI オフィス', size: 'wide', order: 40 },
  { id: 'secretary', title: '💬 秘書との話（最近）', src: '秘書', size: 'normal', order: 50 },
  { id: 'attention', title: '注意（要約 → 決めてほしい事 → 詳細）', src: '受信箱', size: 'wide', order: 60 },
  { id: 'mytasks', title: '🗂️ 自分のタスク（今日）', src: 'タスクボード', size: 'normal', order: 70 },
  { id: 'deptwork', title: '🏢 部署ごとの AI の仕事（Paperclip の課題）', src: '会社', size: 'wide', order: 90 },
];

// 枠の記述子が妥当か（id と title は必須・size は既定 normal）
export function isFrame(f) {
  return !!f && typeof f.id === 'string' && f.id !== '' && typeof f.title === 'string' && f.title !== '';
}

// 枠を集めて並べる。妥当でない物は捨て、id が重なった物は先に出た方（builtins）を残す。hidden の id は出さない
export function collectFrames(builtins = BUILTIN_FRAMES, extras = [], hidden = []) {
  const seen = new Set(hidden);
  const out = [];
  for (const f of [...(Array.isArray(builtins) ? builtins : []), ...(Array.isArray(extras) ? extras : [])]) {
    if (!isFrame(f) || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push({ size: 'normal', order: 100, ...f });
  }
  return out.sort((a, b) => a.order - b.order);
}
