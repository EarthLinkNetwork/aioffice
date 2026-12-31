// 仲立ちの口（スマホアプリ）。仕様 2 の 29（口の表の「仲立ちの口」）・46〜50、口の約束 2.4。
// 呼べるのは同じ instance の mobile の plugin だけ: 本体の plugin 同士の出来事で受ける。本体は出し手の plugin の id を
// 出来事の名前（plugin.<id>.<名前>）と actor（actorType plugin・actorId <id>）に付けるので、ほかの plugin は mobile を名乗れない。
// 人は mobile の plugin が持つ結びつけの人の userId（通知 API が token の人を確かめた結びつけ）。アプリが送った userId は使わない。
// 決めた userId は dispatch.mjs の runAs で人の口と同じ中身（同じ scopeOf・同じ store の関数・同じ仕様 24 の表）を通る。
// 答えは頼みに載った鍵で封をして出す（bridge-seal.mjs）。出来事を購読したほかの plugin には中身が読めない。
// 文書の形（アプリの src/tasks/doc.ts が読む）: 主の文書（今日・プロジェクトの並び・完了率・しまった物）とプロジェクトごとの文書。
// 完了率は plugin の 1 つの関数（lib/tree.mjs）で数えた物を書き、端末は数え直さない（仕様 11）。
import { createHash } from 'node:crypto';
import { seal, isSealKey, newOpener } from '../../bridge-seal.mjs';
import { todayGroups, aiWaiting } from './lib/filter.mjs';
import { appItem, progressOut, askCompleteOf } from './lib/app-item.mjs';
import { isStale, laterByOther } from './lib/history.mjs';
import { workView, syncWork } from './work.mjs';
import { isUserId } from './lib/guard.mjs';
import { eventOccurrences } from './lib/recur.mjs';
import { jstDate, addDays, isDate, isTime } from './lib/dates.mjs';
import { isId } from './lib/shape.mjs';

export const MOBILE_PLUGIN_ID = 'aioffice.mobile';
export const BRIDGE_REQUEST = 'tasks-bridge'; // mobile → tasks
export const BRIDGE_RESULT = 'tasks-bridge-result'; // tasks → mobile
export const BRIDGE_REQUEST_TYPE = `plugin.${MOBILE_PLUGIN_ID}.${BRIDGE_REQUEST}`;
// 通知 API の 1 文書の上限は 300KB。封と出来事の包みの分を残す
export const DOC_BUDGET = 280 * 1024;
export const ITEMS_PAGE = 500;
export const ITEMS_PAGES = 20;
export const DETAIL_MAX = 60; // 中身（メモの全文・コメント・履歴）を載せる物の数（プロジェクトごと）
export const DETAIL_ROWS = 20; // コメント・履歴の行の数（1 件ごと・新しい物から）
export const DETAIL_TTL_MS = 5 * 60 * 1000; // 中身の覚えの長さ（変更印のない情報も定期的に読み直す）
const DETAIL_CACHE_MAX = 5000;
export const TODAY_MAX = 100;
export const KEEP_DONE_DAYS = 30; // 入りきらない時に残す完了の日数（仕様 5 の 4 行目）
export const OCC_BACK_DAYS = 31;
export const OCC_AHEAD_DAYS = 186;
export const projectDocId = projectId => `p-${projectId}`;
// アプリが押せる操作（仕様 47 の「できる」の行だけ）。文書の screens にこの id を宣言し、通知 API はここに無い操作を受けない
export const APP_ACTIONS = Object.freeze(['create', 'patch', 'comment']);
export const PATCH_KEYS = Object.freeze(['status', 'dueDate', 'dueTime', 'assigneeUserId', 'priority', 'labelIds', 'archived', 'startsAt', 'endsAt', 'allDay']);
const REQ_ID_RE = /^[A-Za-z0-9_.:-]{8,128}$/;
const BINDING_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const bytes = v => Buffer.byteLength(JSON.stringify(v), 'utf8');
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

// 出来事 → 頼み。mobile の plugin が出した物でなければ { ok: false }（ほかの plugin の名乗り・形の違う頼みは捨てる）
export function bridgeRequestOf(e) {
  if (e?.eventType !== BRIDGE_REQUEST_TYPE) return { ok: false, reason: 'not-bridge' };
  if (e.actorType !== 'plugin' || e.actorId !== MOBILE_PLUGIN_ID) return { ok: false, reason: 'spoofed' };
  const p = e.payload;
  if (!isObj(p) || p.v !== 1) return { ok: false, reason: 'bad-request' };
  if (typeof p.requestId !== 'string' || !REQ_ID_RE.test(p.requestId)) return { ok: false, reason: 'bad-request' };
  if (typeof p.bindingId !== 'string' || !BINDING_RE.test(p.bindingId)) return { ok: false, reason: 'bad-request' };
  if (!isUserId(p.userId)) return { ok: false, reason: 'bad-user' };
  if (!isSealKey(p.key)) return { ok: false, reason: 'bad-key' };
  const op = isObj(p.op) ? p.op : null;
  if (!op || (op.kind !== 'read' && op.kind !== 'action')) return { ok: false, reason: 'bad-op' };
  return { ok: true, requestId: p.requestId, bindingId: p.bindingId, userId: p.userId, key: p.key, op, companyId: typeof e.companyId === 'string' ? e.companyId : '' };
}

// ---- 文書の形 ----
// 繰り返しの予定の回（見ている範囲の回を決まりから数える。仕様 3 の 3 つ目）。端末は前後の月だけを並べる
export function occurrencesOf(items, today) {
  const split = new Map();
  for (const i of items) if (i.kind === 'event' && i.recurOriginId && i.recurDate) split.set(i.recurOriginId, (split.get(i.recurOriginId) || new Set()).add(i.recurDate));
  const from = addDays(today, -OCC_BACK_DAYS); const to = addDays(today, OCC_AHEAD_DAYS);
  const out = new Map();
  for (const i of items) {
    if (i.kind !== 'event' || !i.recur || i.archivedAt || i.cancelled) continue;
    out.set(i.id, eventOccurrences(i, from, to, split.get(i.id)).slice(0, 200).map(o => ({ date: o.date, startsAt: o.startsAt, endsAt: o.endsAt })));
  }
  return out;
}
const activity = item => [item.updatedAt, item.latestComment, item.detail?.comments?.[0]?.at].filter(Boolean).sort().at(-1) || '';
const commentOut = c => ({ by: c.authorName ?? null, at: c.createdAt ?? null, body: str(c.body, 2000), via: c.via ?? 'screen' });
const eventOut = e => ({ by: e.actorName ?? null, at: e.createdAt ?? null, action: e.action, via: e.via ?? 'screen', oldValue: e.oldValue ?? null, newValue: e.newValue ?? null });

// 入りきらない時の絞り方（仕様 5 の 4 行目）: 中身 → 古い完了 → 完了の全部 → 閉じていない物の後ろ。どれも、残る物の親は残す
function dropLeaves(items, pick) {
  let list = items;
  for (;;) {
    const parents = new Set(list.map(i => i.parentId).filter(Boolean));
    const next = list.filter(i => !(pick(i) && !parents.has(i.id)));
    if (next.length === list.length) return list;
    list = next;
  }
}
const closed = i => (i.kind === 'event' ? i.cancelled : i.status === 'done' || i.status === 'cancelled');
export function fitProjectDoc(doc, { now, budget = DOC_BUDGET } = {}) {
  if (bytes(doc) <= budget) return doc;
  let d = { ...doc, items: doc.items.map(i => ({ ...i })) };
  // 1) 中身（メモの全文・コメント・履歴）を、動いた時刻の古い物から外す
  const withDetail = d.items.filter(i => i.detail).sort((a, b) => activity(a).localeCompare(activity(b)));
  for (const i of withDetail) { if (bytes(d) <= budget) return d; delete i.detail; d.detailTrimmed = true; }
  // 2) 30 日より前の完了・取りやめ 3) 完了・取りやめの全部
  const since = new Date(now - KEEP_DONE_DAYS * 86400000).toISOString();
  for (const pick of [i => closed(i) && String(i.completedAt || i.updatedAt || '') < since, closed]) {
    if (bytes(d) <= budget) return d;
    d = { ...d, items: dropLeaves(d.items, pick), trimmed: true };
  }
  // 4) 閉じていない物を、期日の遠い物・動いていない物から 1 つずつ（葉から）
  const order = [...d.items].sort((a, b) => String(b.dueDate || '9999').localeCompare(String(a.dueDate || '9999')) || String(a.updatedAt).localeCompare(String(b.updatedAt)));
  for (const victim of order) {
    if (bytes(d) <= budget) return d;
    const parents = new Set(d.items.map(i => i.parentId).filter(Boolean));
    if (parents.has(victim.id)) continue;
    d = { ...d, items: d.items.filter(i => i.id !== victim.id), trimmed: true };
  }
  return d;
}

// プロジェクトの数（主の文書の行の 2 行目。数は全部で数えた物）
export function projectCounts(items, { today, userId }) {
  const live = items.filter(i => !i.archived);
  const tasks = live.filter(i => i.kind === 'task');
  const open = tasks.filter(i => i.status === 'todo' || i.status === 'doing' || i.status === 'waiting');
  return {
    tasks: tasks.length, events: live.filter(i => i.kind === 'event').length,
    dueToday: open.filter(i => i.dueDate === today).length, late: open.filter(i => i.dueDate && i.dueDate < today).length,
    cancelled: tasks.filter(i => i.status === 'cancelled').length, handoff: tasks.filter(i => i.handoff && (i.handoff.state === 'open' || i.handoff.state === 'claimed')).length,
    mine: open.filter(i => i.assigneeUserId === userId && !aiWaiting(i)).length,
  };
}

// 主の文書。screens はアプリの操作を通知 API に受けさせる宣言（tab は付けない = 汎用の plugin のタブにしない）
export function mainDocOf({ me, projects, today, archived, at }) {
  const cut = list => (list || []).slice(0, TODAY_MAX);
  const doc = {
    v: 1, kind: 'aioffice.tasks', at,
    ...(me.assignments ? {assignments:me.assignments} : {}),
    screens: [{ id: 'tasks', title: 'Plans and tasks', components: [], actions: APP_ACTIONS.map(id => ({ id, risk: 'internal' })) }],
    me: { userId: me.userId, name: me.name ?? null, inboxProjectId: me.inboxProjectId ?? null },
    today: {
      date: today.today,
      events: cut(today.events).map(e => ({ ...appItem(e.item), startsAt: e.startsAt, endsAt: e.endsAt, occurrence: e.occurrence ?? null })),
      due: cut(today.due).map(appItem), doing: cut(today.doing).map(appItem), mine: cut(today.mine).map(appItem),
      ai: cut(today.ai).map(appItem), carry: cut(today.carry).map(appItem),
      askComplete: cut(today.askComplete),
    },
    projects,
    archived: { items: cut(archived?.items).map(o => ({ id: o.id, projectId: o.projectId, kind: o.kind, title: str(o.title, 500), canRestore: !!o.my?.can?.item_archive })) },
  };
  if (!doc.assignments || bytes(doc)<=DOC_BUDGET) return doc;
  // 結果と工程の余白を確保。担当課題を優先し、会社ごとに同じ件数まで返す。
  const board=doc.assignments;
  const companies=board.companies.map(c=>({...c,items:[...c.items].sort((a,b)=>Number(!!a.local)-Number(!!b.local))}));
  let lo=0, hi=Math.max(board.personal?.length||0,...companies.map(c=>c.items.length));
  const slice=n=>({...board,incomplete:true,personal:(board.personal||[]).slice(0,n),
    companies:companies.map(c=>({...c,items:c.items.slice(0,n)}))});
  while(lo<hi){
    const mid=Math.ceil((lo+hi)/2);
    if(bytes({...doc,assignments:slice(mid)})<=DOC_BUDGET)lo=mid;
    else hi=mid-1;
  }
  doc.assignments=slice(lo);
  if(bytes(doc)>DOC_BUDGET) delete doc.assignments;
  return doc;
}

// ---- 操作（アプリが押した物 → 人の口の本文） ----
const opIdOf = (hash, key) => `app_${hash(String(key)).slice(0, 40)}`;
const refuse = (code, reason = '') => ({ ok: false, code, reason });
// row: 通知 API の操作の箱の行（kind=screen）。返す物: { ok, routeKey, params, body, itemId? } か refuse
export function actionCallOf(row, hash) {
  const actionId = row?.actionId;
  if (!APP_ACTIONS.includes(actionId)) return refuse('forbidden', 'unknown_action');
  const params = isObj(row.params) ? row.params : {};
  const input = isObj(row.input) ? row.input : {};
  const opId = opIdOf(hash, row.clientActionId || row.id);
  if (actionId === 'create') {
    const kind = input.kind === 'event' ? 'event' : 'task';
    const body = { opId, kind, title: typeof input.title === 'string' ? input.title : '' };
    if (input.placeCompanyId != null) body.placeCompanyId=input.placeCompanyId;
    if (input.projectId != null) { if (!isId(input.projectId)) return refuse('bad_input', 'projectId'); body.projectId = input.projectId; }
    if (kind === 'task') {
      if (input.dueDate != null) { if (!isDate(input.dueDate)) return refuse('bad_input', 'dueDate'); body.dueDate = input.dueDate; }
    } else {
      for (const k of ['startsAt', 'endsAt']) if (input[k] != null) body[k] = input[k];
      if (typeof input.allDay === 'boolean') body.allDay = input.allDay;
    }
    return { ok: true, routeKey: 'item-create', params: {}, body };
  }
  const itemId = params.itemId;
  if (!isId(itemId)) return refuse('bad_input', 'itemId');
  if (actionId === 'comment') return { ok: true, routeKey: 'comment-create', params: { itemId }, body: { opId, body: typeof input.body === 'string' ? input.body : '' }, itemId };
  // patch: 仕様 47 の行（状態・期日・担当・優先度・ラベル・しまう・取りやめ・戻す・予定の日時）だけ
  const body = { opId };
  for (const k of PATCH_KEYS) if (Object.hasOwn(input, k)) body[k] = input[k];
  if (Object.keys(body).length === 1) return refuse('bad_input', 'nothing to change');
  if (body.dueTime != null && !isTime(body.dueTime)) return refuse('bad_input', 'dueTime');
  return { ok: true, routeKey: 'item-patch', params: { itemId }, body, itemId };
}
// 人の口の答え → 通知 API へ返す結果（{ ok, reason }・理由は英語の code。アプリが語にする）
export function resultOf(res) {
  if (res?.status === 200 && res.body?.ok) return { ok: true };
  const b = res?.body || {};
  const code = typeof b.error === 'string' ? b.error : `status_${res?.status ?? 0}`;
  const reason = typeof b.reason === 'string' && b.reason ? `${code}:${b.reason}` : code;
  return { ok: false, reason: reason.slice(0, 200) };
}

// ---- 頼みを処理する ----
// runAs(userId, companyId, routeKey, { params, query, body }): dispatch.mjs の runAs。now: () => ms。hash: 文字 → hex
export function createBridge({ runAs, store, now = Date.now, hash = s => createHash('sha256').update(String(s)).digest('hex') }) {
  let opener;
  const writing = new Map();
  // 同じ人・同じ会社へ端末が二つから届いても古い状態で戻さない。
  async function merge(args) {
    const key = JSON.stringify([args.companyId, args.me.userId]);
    const prev = writing.get(key);
    const current = Promise.resolve(prev).catch(() => {}).then(async () =>
      syncWork({ ...args, store, hash, links: await store.workLinks(args.me.userId) }));
    writing.set(key, current);
    try { return await current; }
    finally { if (writing.get(key) === current) writing.delete(key); }
  }
  async function pagesOf(call, projectId) {
    const out = [];
    let cursor = '0';
    for (let n = 0; n < ITEMS_PAGES && cursor != null; n++) {
      const r = await call('items', { query: { projectId, limit: String(ITEMS_PAGE), cursor } });
      if (r.status !== 200) throw Object.assign(new Error('items'), { res: r });
      out.push(...(r.body.items || []));
      cursor = r.body.nextCursor ?? null;
    }
    return out;
  }
  // 中身の覚え（会社 × 人 × 物）。本体とコメント・履歴の件数が変わらなければ DETAIL_TTL_MS の間は読み直さない（毎回の写しで 1 件ずつ読まないため）
  const cache = new Map();
  async function detailsOf(call, companyId, userId, outs) {
    // 終了後の返信も詳細に含める。コメントのない終了分だけ後回しにする。
    const defer = o => Number(!o.latestComment && closed(appItem(o)));
    const pick = outs.filter(o => !o.archivedAt).sort((a, b) => defer(a) - defer(b) || activity(b).localeCompare(activity(a))).slice(0, DETAIL_MAX);
    const map = new Map();
    for (const o of pick) {
      const key = JSON.stringify([companyId, userId, o.id]);
      const hit = cache.get(key);
      if (hit && typeof o.commentRevision === 'string' && hit.commentRevision === o.commentRevision && hit.updatedAt === o.updatedAt && now() - hit.at < DETAIL_TTL_MS && now() >= hit.at) { map.set(o.id, hit.detail); continue; }
      const [one, cm, hi] = await Promise.all([call('item', { params: { itemId: o.id } }), call('comments', { params: { itemId: o.id } }), call('history', { params: { itemId: o.id } })]);
      if (one.status !== 200) continue;
      const detail = {
        note: str(one.body.item?.note, 4000),
        comments: (cm.status === 200 ? cm.body.comments || [] : []).slice(0, DETAIL_ROWS).map(commentOut),
        // 同期用のコメントと履歴は新しい順で返す。どちらも新しい DETAIL_ROWS 行を、新しい順に載せる
        history: (hi.status === 200 ? hi.body.events || [] : []).slice(0, DETAIL_ROWS).map(eventOut),
        files: (one.body.files || []).slice(0, 50).map(f => ({ name: str(f.name, 200), size: Number(f.size) || 0, kind: f.kind === 'url' ? 'url' : 'file' })),
      };
      map.set(o.id, detail);
      if (cm.status !== 200 || hi.status !== 200) continue;
      if (cache.size >= DETAIL_CACHE_MAX) cache.delete(cache.keys().next().value);
      cache.set(key, { commentRevision: o.commentRevision, updatedAt: o.updatedAt, at: now(), detail });
    }
    return map;
  }

  async function read(userId, companyId, request) {
    const call = (k, o) => runAs(userId, companyId, k, o);
    opener ??= newOpener();
    const hasSeal = request?.op.workSeal !== undefined;
    const batch = hasSeal ? opener.open(request.op.workSeal, request.requestId) : null;
    const me = await call('me', { query: { matchWork: Array.isArray(batch) } });
    if (me.status !== 200) return { error: resultOf(me) };
    let receipt = {};
    if (hasSeal) receipt = Array.isArray(batch) && store
      ? await merge({ rows: batch, me: me.body, companyId, call }).catch(() => ({ workFailed: true }))
      : { workFailed: true };
    const [pr, ar, links] = await Promise.all([call('projects'), call('archived'), store ? store.workLinks(userId) : []]);
    const view = workView(links, companyId, me.body.workOwner);
    const all = [];
    if (pr.status !== 200) return { error: resultOf(pr) };
    const at = new Date(now()).toISOString();
    const today = jstDate(now());
    const parts = [];
    const rows = [];
    const askComplete = [];
    const own = new Set((pr.body.projects || []).filter(p => p.role === 'owner').map(p => p.id));
    for (const p of pr.body.projects || []) {
      const outs = view.apply(await pagesOf(call, p.id));
      all.push(...outs);
      const lr = await call('labels', { query: { projectId: p.id } });
      const labelsBody = lr.status === 200 ? lr.body : { labels: [], mine: [], owners: {} };
      const details = await detailsOf(call, companyId, userId, outs);
      const occ = occurrencesOf(outs, today);
      const items = outs.map(o => ({ ...appItem(o), ...(occ.has(o.id) ? { occ: occ.get(o.id) } : {}), ...(details.has(o.id) ? { detail: details.get(o.id) } : {}) }));
      askComplete.push(...askCompleteOf(items, { userId, ownProjectIds: own }));
      // 付け外しの候補: 持ち主の集まりのうち、自分の物（持ち主）か、見える物に付いている物（編集の相手）。仕様 4
      const toggle = p.role === 'owner' ? labelsBody.mine || [] : (labelsBody.owners || {})[p.ownerUserId] || [];
      const labelShape = l => ({ id: l.id, name: str(l.name, 100), color: str(l.color, 20), ownerName: l.ownerName ?? null });
      // 担当の候補: 持ち主と公開の相手（仕様 25。見えない人は出さない）
      const people = [...new Map([{ userId: p.ownerUserId, name: p.ownerName ?? null }, ...(p.audience || [])].map(a => [a.userId, { userId: a.userId, name: a.name ?? null }])).values()];
      const doc = fitProjectDoc({
        v: 1, kind: 'aioffice.tasks.project', at, projectId: p.id,
        labels: [...new Map([...(labelsBody.labels || []), ...toggle].map(l => [l.id, labelShape(l)])).values()],
        toggleLabelIds: toggle.map(l => l.id), people, items,
      }, { now: now() });
      parts.push({ docId: projectDocId(p.id), body: doc });
      rows.push({
        id: p.id, name: str(p.name, 200), color: str(p.color, 20), ownerUserId: p.ownerUserId, ownerName: p.ownerName ?? null, role: p.role, isInbox: !!p.isInbox,
        audience: (p.audience || []).map(a => ({ userId: a.userId, name: a.name ?? null, role: a.role })), progress: progressOut(p.progress),
        counts: projectCounts(items, { today, userId }), docId: projectDocId(p.id), trimmed: !!doc.trimmed,
      });
    }
    const main = mainDocOf({
      me: me.body, projects: rows, at,
      today: { ...todayGroups(all, { now: now(), userId, ownProjectIds: own }), askComplete },
      archived: { items: (ar.status === 200 ? ar.body.items || [] : []).filter(view.visible) },
    });
    Object.assign(main, { workPub: opener.pub, workOwner: me.body.workOwner === true }, receipt);
    return { parts, main };
  }

  // 相手が先に変えたか（仕様 50）: 端末が見ていた版（rowVersion = 物の updatedAt）より後に、ほかの人が変えた履歴がある時だけ断る
  async function changedByOther(call, userId, itemId, rowVersion) {
    if (typeof rowVersion !== 'string' || !rowVersion) return null;
    const one = await call('item', { params: { itemId } });
    if (one.status !== 200) return null; // 見えない・無い物は書く口が同じ答えで断る
    if (!isStale(one.body.item?.updatedAt, rowVersion)) return null;
    const hi = await call('history', { params: { itemId } });
    const later = laterByOther(hi.status === 200 ? hi.body.events : [], { userId, rowVersion });
    return later ? { ok: false, reason: `changed_by_other:${str(later.actorName ?? '', 60)}` } : null;
  }

  async function act(userId, companyId, row) {
    const call = (k, o) => runAs(userId, companyId, k, o);
    const c = actionCallOf(row, hash);
    if (!c.ok) return { ok: false, reason: `${c.code}:${c.reason}`.slice(0, 200) };
    if (c.routeKey === 'item-patch') {
      // 端末からの直接操作だけを制約。同期による確定結果の記録は syncWork で行う。
      if (Object.hasOwn(c.body,'status')) {
        const one = await call('item', { params: { itemId: c.itemId } });
        if (one.status !== 200) return resultOf(one);
        const { item, children = [] } = one.body;
        const links = store ? await store.workLinks(userId) : [];
        // カードのない単独の依頼を本人が完了する従来の操作は維持する。
        const protectedIds = new Set(links.filter(r=>r.work?.cardId ||
          r.ownerOnly || r.pending || r.inactive).map(r=>r.itemId));
        if (item?.work || ['claimed','open'].includes(item?.handoff?.state) || protectedIds.has(c.itemId) ||
            children.some(x=>x.work || links.some(r=>r.itemId===x.id && !r.inactive))) {
          return { ok:false, reason:'forbidden:linked_work' };
        }
      }
      const other = await changedByOther(call, userId, c.itemId, row.rowVersion);
      if (other) return other;
    }
    return resultOf(await call(c.routeKey, { params: c.params, body: c.body }));
  }

  // 出来事 1 つ → mobile の plugin へ返す出来事の payload の並び（封をした物）。頼みでない出来事は []
  async function handle(e) {
    const r = bridgeRequestOf(e);
    if (!r.ok) return [];
    const out = (kind, value) => ({ v: 1, requestId: r.requestId, bindingId: r.bindingId, kind, sealed: seal(r.key, r.requestId, value) });
    if (r.op.kind === 'action') {
      const row = isObj(r.op.row) ? r.op.row : {};
      const result = await act(r.userId, r.companyId, row);
      return [out('action', { actionRowId: str(row.id, 200), clientActionId: str(row.clientActionId, 200), result })];
    }
    const got = await read(r.userId, r.companyId, r);
    if (got.error) return [out('error', got.error)];
    return [...got.parts.map(p => out('doc', p)), out('main', { body: got.main, docIds: got.parts.map(p => p.docId) })];
  }
  return { handle, read, act };
}
