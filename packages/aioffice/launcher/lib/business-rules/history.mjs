// ルールごとの履歴と、1 ファイルだけの書き戻し（設計 3.3）。
// skill の版の番号は会社で 1 本なので、版の列のうち、そのファイルの中身の hash が変わった所だけを出す。
// 戻す時は、その版の中のその 1 ファイルの中身だけを書く（新しい版になる。ほかのルールは巻き戻さない）。書く道は人の保存（reconcile.mjs の saveRule）と同じ。
import { parseRule, sha256 } from './rule-file.mjs';

const fileIn = (version, path) => {
  const e = Array.isArray(version?.fileInventory) ? version.fileInventory.find(x => x.path === path) : null;
  return e ? String(e.content ?? '') : null;
};
const noteOf = (content, path) => { try { return parseRule(content, path).meta.note; } catch { return null; } };

// versions: 本体の /versions の応答（新しい順でも古い順でも可）。reconcileMarks: 照合が書いた版の印（記録の marks.versions の { id, path }）
// 照合が戻した版は、中身が前の承認と同じ（hash が変わらない）でも「照合が戻した」として出す（版の authorUserId は機械の鍵の持ち主になるため印で見分ける）
// 返り値は新しい順の [{ versionId, revisionNumber, createdAt, authorUserId, authorAgentId, hash, deleted, note, byReconcile }]
export function ruleHistory(versions, path, reconcileMarks = []) {
  const marks = new Set(reconcileMarks.filter(m => m && m.path === path).map(m => m.id));
  const asc = [...(versions || [])].sort((a, b) => a.revisionNumber - b.revisionNumber);
  const out = [];
  let prev; // undefined: まだ見ていない。null: その版には無い
  for (const v of asc) {
    const content = fileIn(v, path), hash = sha256(content);
    if (hash === (prev === undefined ? null : prev) && !marks.has(v.id)) { prev = hash; continue; } // 最初の版で無い物は出さない
    out.push({ versionId: v.id, revisionNumber: v.revisionNumber, createdAt: v.createdAt ?? null, authorUserId: v.authorUserId ?? null, authorAgentId: v.authorAgentId ?? null, hash, deleted: content == null, note: content == null ? null : noteOf(content, path), byReconcile: marks.has(v.id) });
    prev = hash;
  }
  return out.reverse();
}

// 版の中のその 1 ファイルの中身（無ければ null = その版ではルールが無かった）
export async function ruleAtVersion(client, { companyId, skillId, versionId, path }) {
  const v = await client.version(companyId, skillId, versionId);
  return fileIn(v, path);
}

// 1 ファイルだけを版の中身に戻す。save は reconcile.mjs の saveRule を部分適用した物（記録を先に書き、その後に PATCH）。
// その版でルールが無かった時は消す（deleted: true で save に渡す）
export async function restoreRule(client, save, { companyId, skillId, versionId, path, expectedHash }) {
  const content = await ruleAtVersion(client, { companyId, skillId, versionId, path });
  return save({ path, content, expectedHash, restoredFrom: versionId });
}
