// 入れ直しの前後の比べ方（G1・G2）。reinstall-check.mjs が使い、unit（test/reinstall-compare.test.mjs）が欠けた応答で落ちることを確かめる
// 返り値は食い違いの一覧（空なら合格）
export function compareStates(before, after) {
  const bad = [];
  if (!before.roster || JSON.stringify(before.roster) !== JSON.stringify(after.roster)) bad.push('担当のIDか退職区分が違う');
  if (after.cid !== before.cid) bad.push('会社が違う');
  if (JSON.stringify(after.docs) !== JSON.stringify(before.docs)) bad.push(`置いた文書が違う (${before.docs.join(',')} → ${after.docs.join(',')})`);
  if (!(after.chunks >= before.chunks)) bad.push(`所蔵が減った (${before.chunks} → ${after.chunks})`);
  if (after.briefs !== before.briefs) bad.push(`添え書きの comment の数が違う (${before.briefs} → ${after.briefs})`);
  for (const k of before.read) if (!after.read.includes(k)) bad.push(`読んだ知らせ ${k} が既読に残っていない`);
  for (const k of before.unread) if (!after.unread.includes(k)) bad.push(`未読の知らせ ${k} が未読に残っていない`);
  return bad;
}
// 検索の結果に、置いた文書そのもの（srcId が doc:<名前>）が入っているか
export const searchHitsDoc = (results, name) => (results || []).some(r => r.srcId === `doc:${name}`);

// 退職済みの担当も履歴の一部。API の並び順や実行中/待機中の変化は比較しない。
export function rosterOf(agents, cid) {
  if (!Array.isArray(agents) || !cid) throw new Error('担当一覧か会社がない');
  const seen = new Set(), current = [], retired = [];
  for (const a of agents) {
    if (a.companyId !== cid || typeof a.id !== 'string' || !a.id || seen.has(a.id) || !a.status) throw new Error('担当の会社・ID・状態が不正');
    seen.add(a.id);
    (a.status === 'terminated' ? retired : current).push(a.id);
  }
  return { current: current.sort(), retired: retired.sort() };
}
