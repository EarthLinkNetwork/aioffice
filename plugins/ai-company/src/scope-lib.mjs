// 「見る範囲」と会社の member の判定（純関数・画面の外・本体を呼ばない）。
// 認可は Paperclip の会社の member の仕組みをそのまま使う（新しい権限の仕組みは作らない・仕様 §決まった事 2）。
// member = principalType 'user'・status 'active'・principalId がその人の userId（mobile の board-sync.mjs と同じ見方）。

// 押した人が、その会社の active な user member か。members は ctx.access.members.list の結果
export function isActiveUserMember(members, userId) {
  const uid = String(userId || '');
  if (!uid) return false;
  return (Array.isArray(members) ? members : []).some(
    m => m && m.principalType === 'user' && m.status === 'active' && String(m.principalId) === uid,
  );
}

// 本体のログインで決まった、信用できる見る人。params の人は使わない（なりすまし防止・mobile worker の who(c) と同じ）。
// context は action の第 2 引数。user のログインでなければ userId は null。
export function trustedViewer(context) {
  const actor = context?.actor || null;
  return {
    companyId: context?.companyId || actor?.companyId || null,
    userId: actor?.type === 'user' ? (actor.userId || null) : null,
  };
}

// ログインした user か（ログインしていない・agent などは false）
export function isUserViewer(context) {
  return !!trustedViewer(context).userId;
}

// 見る範囲の一覧を組み立てる。companiesWithMembers = [{ company, members }]（company は {id, name}）。
// その人が active member の会社だけを返す（ある人に、その人が member でない別の人の会社を出さない）。prefixes = { [companyId]: urlPrefix }（任意・運用の設定）。
// activeCompanyId は今開いている会社（印を付ける）。
export function viewScopes({ companiesWithMembers, userId, prefixes = {}, activeCompanyId = null }) {
  const uid = String(userId || '');
  if (!uid) return [];
  const out = [];
  for (const row of Array.isArray(companiesWithMembers) ? companiesWithMembers : []) {
    const c = row?.company;
    if (!c || !c.id) continue;
    if (!isActiveUserMember(row.members, uid)) continue;
    out.push({
      companyId: c.id,
      name: c.name || c.id,
      prefix: prefixes[c.id] || null,
      active: activeCompanyId != null && c.id === activeCompanyId,
    });
  }
  return out;
}
