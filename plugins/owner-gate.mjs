// plugin の口の分け方（設計 docs/design/2026-11-23-public-office-multi-user.md 2.2b）。各 plugin の worker が取り込む（esbuild で 1 本に詰める）
// - 本体は plugin の口で「会社の member か」しか見ない。持ち主だけの口は、worker が actor.userId ∈ 設定の ownerUserIds を確かめる
// - ownerUserIds は起動係が会社ごとの plugin の設定に書く。無い時、持ち主だけの口は全部断る（fail-closed）
// - 表に無い口は断る（口を足したら表にも足す。試験 test/plugin-owner-gate.test.mjs が manifest の口と照らす）
export const ROUTES = {
  'aioffice.mobile': { member: [], agent: [], owner: ['tick', 'inbox', 'decide', 'dismiss', 'work-plans'] },
  'aioffice.library': { member: ['memory', 'search', 'status', 'documents', 'ask', 'ask-answer'], agent: [], owner: ['tick', 'embed', 'put', 'remove'] },
  // read は member にも開くが、member が既読にできるのは kind が decision の知らせだけ（worker が key から kind を引いて確かめる）
  'aioffice.notify': { member: ['notices', 'read'], agent: [], owner: ['tick', 'settings', 'slack', 'slack-preview', 'slack-confirm', 'slack-off', 'slack-test', 'deliver', 'mail', 'mail-preview', 'mail-pending', 'mail-result', 'limit-resume'] },
  'aioffice.watch': { member: [], agent: [], owner: ['tick', 'state-get', 'state-set'] },
  'aioffice.secretary': { member: ['status'], agent: ['mail-parent'], owner: ['tick', 'handoff'] },
  'aioffice.design': { member: ['request'], agent: [], owner: [] },
  'aioffice.relay': { member: [], agent: ['request'], owner: ['tick'] },
  // 業務ルールの記録は持ち主だけが読み書きする（担当の鍵は本体の board の口で断られ、member には記録の中身を見せない）
  'aioffice.rules': { member: [], agent: [], owner: ['store-get', 'store-set'] },
  // 外の仕組みの質問の受け口（積む・状態を読む・畳む）は持ち主（送り元が持つ本体の鍵の人）だけ
  'aioffice.question-intake': { member: [], agent: [], owner: ['post', 'status', 'close'] },
  // 予定とタスク: 人の口は会社の member に開き、中身は worker が actor の userId だけで絞る（持ち主が自分か、自分への公開がある物だけ）。
  // 秘書の口は担当の鍵（worker が設定の秘書・話の課題・頼んだ人を確かめる）。見張りの口と仲立ちの口は持ち主だけ（仲立ちの口は呼び方が決まるまで 501）
  'aioffice.tasks': {
    member: ['me', 'projects', 'project-create', 'project-patch', 'project-duplicate', 'shares', 'share-set', 'share-end',
      'today', 'items', 'item', 'item-create', 'items-tree', 'item-patch', 'item-move', 'items-bulk', 'item-duplicate', 'occurrence-split',
      'calendar', 'archived', 'comments', 'comment-create', 'file-create', 'file-chunk-put', 'file-chunk-get', 'file-remove',
      'history', 'undo-peek', 'undo', 'labels', 'label-create', 'label-patch', 'filters', 'filter-save', 'filter-remove',
      'reminder-set', 'reminder-remove', 'export', 'handoff-preview', 'handoff', 'handoff-seen', 'notes', 'note-decide', 'consult'],
    agent: ['talk-context', 'talk-query', 'talk-add', 'talk-change', 'talk-confirm', 'talk-undo', 'talk-handoff', 'talk-note', 'talk-reroute'],
    owner: ['tick', 'bridge'],
  },
};

// 設定の ownerUserIds の形（instanceConfigSchema に足す）
export const OWNER_SCHEMA = { type: 'array', title: 'Owners of this office (userIds). Set by the AI Office launcher', items: { type: 'string' } };

// 持ち主の返事として学んでよいコメントか（設計 2.7）: ownerUserIds の人か、その課題の宛先の人のコメントだけ。
// ownerUserIds が無い設定（ログインの無い前の版・起動係が書く前）は、今までどおり人のコメントを全部数える（local-board の返事を含む）
export const fromOwnerOrAssignee = (cfg, issue, comment) => {
  const uid = comment?.authorUserId; if (typeof uid !== 'string' || !uid) return false;
  if (!Array.isArray(cfg?.ownerUserIds)) return true;
  return cfg.ownerUserIds.includes(uid) || (typeof issue?.assigneeUserId === 'string' && issue.assigneeUserId === uid);
};
export const isOwner = (cfg, actor) => Array.isArray(cfg?.ownerUserIds) && typeof actor?.userId === 'string' && actor.userId !== '' && cfg.ownerUserIds.includes(actor.userId);

// 口を通してよいか。通す時は { owner } を返し、断る時は { deny: 本体へ返す答え } を返す
// getCfg: companyId → その会社の plugin の設定（読めなければ {}）
export async function gateRoute(pluginId, input, getCfg) {
  const t = ROUTES[pluginId];
  const k = input?.routeKey;
  if (!t || !k) return { deny: { status: 404, body: { error: 'unknown route' } } };
  if (t.agent.includes(k)) return { owner: false }; // 本体が auth: 'agent' で担当の鍵を確かめる
  const cfg = (await Promise.resolve().then(() => getCfg(input.companyId)).catch(() => ({}))) || {};
  const owner = isOwner(cfg, input.actor);
  if (t.member.includes(k)) return { owner };
  if (t.owner.includes(k)) return owner ? { owner } : { deny: { status: 403, body: { error: 'owner_only' } } };
  return { deny: { status: 404, body: { error: 'unknown route' } } };
}
