// ダッシュボードの「枠」（frame）の仕組み（純関数・画面の外）。仕様 §決まった事 6・§作る順 2。
// ダッシュボードは枠を差し込む容器。枠は「descriptor（記述子）」で表し、画面に直に書き込まない。
// 会社に特化した枠（費用・AIO など）は別の plugin が自分の descriptor を足す（collectFrames の extras）。
//
// 枠の記述子の形:
//   id    : 一意の文字列
//   title : 見出し（日本語）
//   src   : その枠を出している plugin の名前（モックの右上の破線タグ）
//   size  : 'normal' | 'wide'（wide は 2 列ぶん）
//   dataKey: この枠の中身を出す worker の data handler の key（任意）
//   link  : { menu: <メニューの id> } 押すと開くメニュー（任意）

// この plugin が最初から出す枠（仕様 §作る順 2 の 5 つ）。会社に特化しない物だけ。
export const BUILTIN_FRAMES = [
  { id: 'decide', title: '決めてほしい事', src: '受信箱', size: 'normal', dataKey: 'frame.inbox', link: { menu: 'inbox' } },
  { id: 'activity', title: '担当の動き', src: '会社', size: 'normal', dataKey: 'frame.activity', link: { menu: 'company' } },
  { id: 'secretary', title: '秘書との話', src: '秘書', size: 'normal', dataKey: 'frame.secretary', link: { menu: 'secretary' } },
  { id: 'mytasks', title: '自分のタスク', src: 'タスクボード', size: 'normal', dataKey: 'frame.tasks', link: { menu: 'taskboard' } },
  { id: 'deptwork', title: '部署ごとの AI の仕事', src: '会社', size: 'wide', dataKey: 'frame.depts', link: { menu: 'company' } },
];

// 枠の記述子が妥当か（id と title は必須・size は既定 normal）
export function isFrame(f) {
  return !!f && typeof f.id === 'string' && f.id !== '' && typeof f.title === 'string' && f.title !== '';
}

// 枠を集める。builtins の後に extras（別の plugin が出す会社特化の枠）を足す。
// 妥当でない物は捨て、id が重なった物は先に出た方を残す（builtins が勝つ）。順番は入った順。
export function collectFrames(builtins = BUILTIN_FRAMES, extras = []) {
  const seen = new Set();
  const out = [];
  for (const f of [...(Array.isArray(builtins) ? builtins : []), ...(Array.isArray(extras) ? extras : [])]) {
    if (!isFrame(f) || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push({ size: 'normal', ...f });
  }
  return out;
}
