// 本人が依頼した仕事の写し。端末の操作やHTTPからは受けず、mobileの封を開けた後だけ通す。
// 物の作成と完了は人の口を使う。人の覚えには会社と元の識別子・状態だけを置き、題や本文は置かない。
import { LIMITS } from './lib/shape.mjs';
import { rowId } from './lib/keys.mjs';

const MAX_BATCH = 100;
const MAX_KEY = 512;
const STATES = new Set(['todo', 'queued', 'working', 'review', 'done', 'failed']);
const ref = s => typeof s === 'string' && s.length <= MAX_KEY && !!s.trim() && !/[\x00-\x1f\x7f]/.test(s);
const refs = ['issueId', 'threadId', 'cardId', 'requestVersion'];
const valid = r => ref(r?.key) && STATES.has(r.state) && typeof r.title === 'string' && r.title.trim() &&
  typeof r.updatedAt === 'string' && Number.isFinite(Date.parse(r.updatedAt)) &&
  [...refs, 'parentKey'].every(k => r[k] == null || ref(r[k])) && r.parentKey !== r.key;

// 持ち主あての確認を見せてよい人か: 会社の持ち主本人で、共有の場でない時だけ（アプリの文書と PC の画面の 1 つの決まり）
export const isWorkOwner = ({ roster, cfg }, companyId, userId) => roster.companyOwner(companyId) === userId && !cfg?.sharedTalk;

export function workView(links, companyId, owner = false) {
  const current = new Map();
  const hidden = new Set();
  for (const row of links) {
    if (row.companyId !== companyId || row.pending || row.inactive || (row.ownerOnly && !owner)) {
      if (!row.handoff) hidden.add(row.itemId);
      continue;
    }
    const prev = current.get(row.itemId);
    if (!prev || row.at > prev.at) current.set(row.itemId, row);
  }
  // 件との接続は子の件数を集計した後にも付く。PC と端末に古い完了候補を返さない。
  const attach = (item,work) => ({
    ...item, work,
    ...(item.progress ? {progress:{...item.progress,askComplete:false}} : {}),
  });
  const view = {
    visible: i => !hidden.has(i.id),
    // 隠すことと結び付きを付けることは、いつもこの 1 つの手順で掛ける（片方だけだと、別の会社の仕事の id が出る）
    apply: list => list.filter(view.visible).map(view.decorate),
    decorate(i) {
      const record = current.get(i.id);
      const h = i.handoff;
      // 引き渡しは本人分だけを追い、以前の依頼の結果を新しい依頼に付けない。
      if (h?.mine && h.companyId === companyId) {
        const issueId = h.issueId;
        const match = record?.work.issueId === issueId && !!issueId;
        const work = match ? record.work : { key: issueId ? 'issue:' + issueId : 'handoff:' + h.id, ...(issueId ? { issueId } : {}) };
        const state = h.state === 'finished' ? 'review' : h.state === 'cancelled' ? 'failed'
          : work.state || (h.state === 'claimed' ? 'queued' : 'working');
        return attach(i,{ ...work, state });
      }
      if (!record || record.handoff) return i;
      return attach(i,record.work);
    },
  };
  return view;
}

export async function syncWork({ rows, links, store, me, companyId, call, hash }) {
  const { userId, inboxProjectId } = me;
  if (!Array.isArray(rows) || rows.length > MAX_BATCH || !ref(companyId) || !inboxProjectId || !store) return { workFailed: true };
  const records = new Map(links.filter(x => x.companyId === companyId).map(x => [x.work.key, x]));
  const digest = (...fields) => hash(JSON.stringify([companyId, userId, ...fields])).slice(0, 48);
  async function apply(r) {
    if (!valid(r)) return false;
    const old = records.get(r.key);
    // 宛先なしの会社の確認は、管理者権限や端末数でなく会社別の名簿で限定する。
    if (r.ownerOnly && !me.workOwner && !r.inactive) {
      if (old && !old.handoff) await save({ ...old, ownerOnly:true });
      return true;
    }
    const at = Date.parse(r.updatedAt);
    if (old && !old.pending && old.at >= at) return true;
    const matches = r.issueId ? (me.sent || []).filter(h => h.issueId === r.issueId) : [];
    if (matches.length > 1) return false;
    const handoff = old?.handoff ?? !!matches.length;
    const opId = 'work_' + digest(r.key);
    const itemId = old?.itemId || matches[0]?.itemId || rowId(hash, userId, opId, 0, 'item');
    const work = { key: r.key, state: handoff && r.state === 'done' ? 'review' : r.state };
    for (const k of refs) if (r[k] || old?.work[k]) work[k] = r[k] || old.work[k];
    const title = r.title.trim().slice(0, LIMITS.titleMax);
    const next = { companyId, itemId, handoff, work, at, titleHash: hash(title), ownerOnly: !!r.ownerOnly };
    async function save(record) {
      if (await store.setTickState(userId, 'work:' + digest(r.key), record) !== 1) throw new Error('work link');
      records.set(r.key, record);
    }
    if (r.inactive) {
      // 担当変更やWebでの解決。手で作った物・引き渡しには触れない。
      if (!handoff) await save({ ...(old || next), at, pending:false, inactive:true,
        uncreated: !old || !!old.pending || !!old.uncreated });
      return true;
    }
    if (!handoff) {
      if (!old || old.pending || old.uncreated) {
        const parent = r.parentKey ? records.get(r.parentKey) : null;
        if (r.parentKey && (!parent || parent.pending || parent.handoff || parent.inactive || parent.uncreated || (parent.ownerOnly && !me.workOwner))) return false;
        // 先に元の会社を記録。書き込みの途中で止まっても別の会社への写しに混ぜない。
        if (!old) await save({ ...next, pending: true });
        const result = await call('item-create', { body: {
          opId, linkedWork: true, projectId: inboxProjectId, parentId: parent?.itemId ?? null,
          title, kind: 'task', status: 'todo',
        } });
        if (result.status !== 200 || result.body.item?.id !== itemId) return false;
      }
      // 既存の孤立した写しをIDを変えずに補修する。人が移動した物には触れない。
      if (old && !old.pending && !old.uncreated && r.parentKey && work.state!=='done') {
        const parent=records.get(r.parentKey);
        if (!parent || parent.pending || parent.handoff || parent.inactive || parent.uncreated ||
          parent.ownerOnly && !me.workOwner || parent.itemId===itemId) return false;
        const got=await call('item',{params:{itemId}});
        if (got.status!==200) return false;
        const i=got.body.item;
        if (!i.parentId && !i.archivedAt && !i.handoff && !i.recur && i.projectId===inboxProjectId &&
            !['done','cancelled'].includes(i.status)) {
          const result=await call('item-patch',{params:{itemId},body:{
            opId:'attach_'+digest(r.key,r.parentKey,at), parentId:parent.itemId, orphanAt:i.updatedAt,
          }});
          if (result.status!==200 || result.body.item?.parentId!==parent.itemId) return false;
        }
      }
      // 本人が編集した題は残す。前の同期で書いた題と同じ時だけ追従。
      if (!old?.uncreated && old?.titleHash && old.titleHash !== next.titleHash && !old.pending && work.state !== 'done') {
        const got = await call('item', { params: { itemId } });
        if (got.status !== 200) return false;
        const i = got.body.item;
        if (i.projectId === inboxProjectId && !i.archivedAt && !i.handoff && hash(i.title) === old.titleHash) {
          const patch = await call('item-patch', { params:{itemId}, body:{opId:'rename_'+digest(r.key,at), title} });
          if (patch.status !== 200 || patch.body.item?.title !== title) return false;
        }
      }
      if (work.state === 'done') {
        // 元の目的が残る親・引き渡し・繰り返しや、本人が移した物は自動完了しない。
        const got = await call('item', { params: { itemId } });
        if (got.status !== 200) return false;
        const i = got.body.item;
        if (!i.archivedAt && !['done', 'cancelled'].includes(i.status)) {
          if (i.projectId !== inboxProjectId || i.handoff || i.recur || got.body.children?.length) work.state = 'review';
          else {
            const patch = await call('item-patch', { params: { itemId }, body: { opId: 'finish_' + digest(r.key, at), status: 'done' } });
            if (patch.status !== 200 || patch.body.item?.status !== 'done') return false;
          }
        }
      }
    }
    await save(next);
    return true;
  }
  const workAck = [];
  for (const row of rows) {
    try { if (await apply(row)) workAck.push(row.key); }
    catch { /* 登録できた行だけ返す。残りは同じ操作IDで再送できる */ }
  }
  return { workAck, ...(workAck.length !== rows.length ? { workFailed: true } : {}) };
}
