// 予定とタスク（mock docs/mocks/tasks-app.html・仕様 docs/design/2026-12-17-secretary-task-manager.md の 2 の 46〜51）の RN に依らない部分。
// 中身は plugin（aioffice.tasks）が結びつけ（人）ごとに置いた文書: 主の文書（今日・プロジェクトの並び・しまった物・操作の結果）と
// プロジェクトごとの文書（物の並び・ラベル・担当の候補）。完了率は plugin が数えた物をそのまま出す（端末は数え直さない・仕様 11）。
// 押した操作は「送りました」の印つきで先に見せ（手元の重ね）、主の文書の結果で消す・断られた理由を出す（仕様 50）。
export const TASKS_PLUGIN_KEY = 'aioffice.tasks';
export const TASKS_SCREEN = 'tasks';

export type Status = 'todo' | 'doing' | 'waiting' | 'done' | 'cancelled';
export type Priority = 'high' | 'medium' | 'low';
export type Progress = { done: number; total: number; percent: number; leafDone: number; leafTotal: number; leafPercent: number; bar: boolean; parentDoneOpen: number; askComplete: boolean };
export type Can = { status: boolean; edit: boolean; comment: boolean; archive: boolean; labels: boolean; assign: boolean; add: boolean };
export type Detail = {
  note: string;
  comments: { by: string | null; at: string | null; body: string; via: string }[];
  history: { by: string | null; at: string | null; action: string; via: string; oldValue: unknown; newValue: unknown }[];
  files: { name: string; size: number; kind: 'file' | 'url' }[];
};
const workStates = ['queued', 'working', 'review', 'done', 'failed', 'todo'] as const;
type Work = { plan?: WorkPlan; key: string; state: typeof workStates[number]; issueId?: string; cardId?: string; requestVersion?:string; threadId?: string };
export type TItem = {
  work?: Work;
  id: string; projectId: string; parentId: string | null; kind: 'task' | 'event'; title: string; note: string;
  status?: Status; priority?: Priority; cancelled?: boolean;
  startDate: string | null; dueDate: string | null; dueTime: string | null; startsAt: string | null; endsAt: string | null; allDay: boolean; location: string;
  assigneeUserId: string | null; assigneeName: string | null; recur: { freq: string; every?: number } | null; labelIds: string[]; sortKey: number;
  completedAt: string | null; updatedAt: string | null; archived: boolean;
  handoff: { state: string; agentName: string | null } | null;
  reminder: { remindAt: string | null; minutesBefore: number | null } | null;
  progress: Progress | null; role: 'owner' | 'edit' | 'view'; assignee: boolean; can: Can;
  occ?: { date: string; startsAt: string; endsAt: string | null }[];
  detail?: Detail;
  occurrence?: string | null; // 今日の予定の回（繰り返しの時）
};
export type Counts = { tasks: number; events: number; dueToday: number; late: number; cancelled: number; handoff: number; mine: number };
export type TProject = {
  id: string; name: string; color: string; ownerUserId: string; ownerName: string | null; role: 'owner' | 'edit' | 'view'; isInbox: boolean;
  audience: { userId: string; name: string | null; role: string }[]; progress: Progress | null; counts: Counts; docId: string; trimmed: boolean;
};
export type ActionResult = { clientActionId: string | null; ok: boolean; reason: string | null; at: string };
export type Assigned={canToggle?:boolean;updatedAt?:string;id:string;title:string;status:string;ref?:string;project?:string;due?:string;ai?:boolean};
export type AssignmentBoard={current:string;incomplete:boolean;personal:Assigned[];companies:{id:string;name:string;expires:number;items:Assigned[]}[]};
function parseAssignments(v:unknown): AssignmentBoard|undefined {
  if(!isObj(v)||!sn(v.current)||!Array.isArray(v.companies))return undefined;
  const row=(i:any):Assigned|null=>isObj(i)&&sn(i.id)&&sn(i.title)&&sn(i.status)?{
    canToggle:i.local===true&&i.ai===false&&i.canToggle===true&&!!sn(i.updatedAt),updatedAt:s(i.updatedAt),
    id:i.id,title:i.title,status:i.status,ref:s(i.ref),project:s(i.project),due:s(i.due),ai:i.ai===true
  }:null;
  return {current:v.current,incomplete:v.incomplete===true,personal:arr(v.personal,row),
    companies:arr(v.companies,c=>isObj(c)&&sn(c.id)&&sn(c.name)&&Number.isFinite(c.expires)&&Array.isArray(c.items)?
      {id:c.id,name:c.name,expires:c.expires,items:arr(c.items,row)}:null)};
}
export type MainDoc = {
  assignments?:AssignmentBoard;
  workFailed?: boolean;
  me: { userId: string; name: string | null; inboxProjectId: string | null };
  today: { carry?: TItem[]; ai?: TItem[]; date: string; events: TItem[]; due: TItem[]; doing: TItem[]; mine: TItem[]; askComplete: { itemId: string; projectId: string; title: string; done: number; total: number }[] };
  projects: TProject[];
  archived: { items: { id: string; projectId: string; kind: string; title: string; canRestore: boolean }[] };
  results: ActionResult[];
};
export type Label = { id: string; name: string; color: string; ownerName: string | null };
export type ProjectDoc = { projectId: string; items: TItem[]; labels: Label[]; toggleLabelIds: string[]; people: { userId: string; name: string | null }[]; trimmed: boolean; detailTrimmed: boolean };

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = <T>(v: unknown, f: (x: any) => T | null): T[] => (Array.isArray(v) ? v.map(f).filter((x): x is T => x !== null) : []);
const s = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const sn = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const STATUSES: Status[] = ['todo', 'doing', 'waiting', 'done', 'cancelled'];
const NO_CAN: Can = { status: false, edit: false, comment: false, archive: false, labels: false, assign: false, add: false };

function itemOf(x: any): TItem | null {
  if (!isObj(x) || typeof x.id !== 'string' || typeof x.projectId !== 'string' || (x.kind !== 'task' && x.kind !== 'event')) return null;
  const can = isObj(x.can) ? Object.fromEntries(Object.keys(NO_CAN).map(k => [k, x.can[k] === true])) as Can : NO_CAN;
  return {
    id: x.id, projectId: x.projectId, parentId: sn(x.parentId), kind: x.kind, title: s(x.title), note: s(x.note),
    ...(x.kind === 'task' ? { status: STATUSES.includes(x.status) ? x.status : 'todo', priority: x.priority === 'high' || x.priority === 'low' ? x.priority : 'medium' } : { cancelled: !!x.cancelled }),
    startDate: sn(x.startDate), dueDate: sn(x.dueDate), dueTime: sn(x.dueTime), startsAt: sn(x.startsAt), endsAt: sn(x.endsAt), allDay: !!x.allDay, location: s(x.location),
    assigneeUserId: sn(x.assigneeUserId), assigneeName: sn(x.assigneeName), recur: isObj(x.recur) ? { freq: s(x.recur.freq), every: Number(x.recur.every) || 1 } : null,
    labelIds: arr(x.labelIds, v => (typeof v === 'string' ? v : null)), sortKey: Number(x.sortKey) || 0,
    completedAt: sn(x.completedAt), updatedAt: sn(x.updatedAt), archived: !!x.archived,
    ...(isObj(x.work) && sn(x.work.key) && workStates.includes(x.work.state) ? { work: {
      key: x.work.key, ...(x.work.plan ? {plan:parsePlan(x.work.plan)}:{}), state: x.work.state, issueId: sn(x.work.issueId) ?? undefined,
      cardId: sn(x.work.cardId) ?? undefined, threadId: sn(x.work.threadId) ?? undefined,
      ...(sn(x.work.requestVersion)?{requestVersion:x.work.requestVersion}:{}),
    } } : {}),
    handoff: isObj(x.handoff) ? { state: s(x.handoff.state), agentName: sn(x.handoff.agentName) } : null,
    reminder: isObj(x.reminder) ? { remindAt: sn(x.reminder.remindAt), minutesBefore: typeof x.reminder.minutesBefore === 'number' ? x.reminder.minutesBefore : null } : null,
    progress: isObj(x.progress) ? x.progress as Progress : null,
    role: x.role === 'owner' || x.role === 'edit' ? x.role : 'view', assignee: !!x.assignee, can,
    ...(Array.isArray(x.occ) ? { occ: arr(x.occ, o => (isObj(o) && typeof o.date === 'string' && typeof o.startsAt === 'string' ? { date: o.date, startsAt: o.startsAt, endsAt: sn(o.endsAt) } : null)) } : {}),
    ...(isObj(x.detail) ? { detail: {
      note: s(x.detail.note),
      comments: arr(x.detail.comments, c => (isObj(c) ? { by: sn(c.by), at: sn(c.at), body: s(c.body), via: s(c.via, 'screen') } : null)),
      history: arr(x.detail.history, h => (isObj(h) ? { by: sn(h.by), at: sn(h.at), action: s(h.action), via: s(h.via, 'screen'), oldValue: h.oldValue ?? null, newValue: h.newValue ?? null } : null)),
      files: arr(x.detail.files, f => (isObj(f) ? { name: s(f.name), size: Number(f.size) || 0, kind: f.kind === 'url' ? 'url' as const : 'file' as const } : null)),
    } } : {}),
    ...(x.occurrence !== undefined ? { occurrence: sn(x.occurrence) } : {}),
  };
}

// 主の文書を読む（plugin が置く文書は信じない。形の違う所は捨てる）。読めない時は null
export function parseMain(body: unknown): MainDoc | null {
  if (!isObj(body) || body.kind !== 'aioffice.tasks' || !isObj(body.me) || typeof body.me.userId !== 'string') return null;
  const t = isObj(body.today) ? body.today : {};
  // 旧同期の完了候補も照合する。一覧の上限を超えた親は、通常親と判定済みの場合だけ表示。
  const local = new Map<string,string>();
  const linked = new Set<string>();
  for (const list of [t.carry,t.ai,t.due,t.doing,t.mine]) {
    for (const item of arr(list,itemOf)) {
      if (item.work) linked.add(item.id);
      else if (item.can.status && !item.archived && item.progress?.askComplete) local.set(item.id,item.projectId);
    }
  }
  const counts = (c: any): Counts => ({ tasks: Number(c?.tasks) || 0, events: Number(c?.events) || 0, dueToday: Number(c?.dueToday) || 0, late: Number(c?.late) || 0, cancelled: Number(c?.cancelled) || 0, handoff: Number(c?.handoff) || 0, mine: Number(c?.mine) || 0 });
  return {
    assignments:parseAssignments(body.assignments),
    workFailed: body.workFailed === true,
    me: { userId: body.me.userId, name: sn(body.me.name), inboxProjectId: sn(body.me.inboxProjectId) },
    today: {
      carry: arr(t.carry, itemOf), ai: arr(t.ai, itemOf), date: s(t.date), events: arr(t.events, itemOf), due: arr(t.due, itemOf), doing: arr(t.doing, itemOf), mine: arr(t.mine, itemOf),
      askComplete: arr(t.askComplete, a => (isObj(a) && typeof a.itemId === 'string' && !linked.has(a.itemId) && (a.localOnly===true || local.get(a.itemId)===s(a.projectId)) ? { itemId: a.itemId, projectId: s(a.projectId), title: s(a.title), done: Number(a.done) || 0, total: Number(a.total) || 0 } : null)),
    },
    projects: arr(body.projects, p => (isObj(p) && typeof p.id === 'string' && typeof p.docId === 'string' ? {
      id: p.id, name: s(p.name), color: s(p.color), ownerUserId: s(p.ownerUserId), ownerName: sn(p.ownerName), role: p.role === 'owner' || p.role === 'edit' ? p.role : 'view', isInbox: !!p.isInbox,
      audience: arr(p.audience, a => (isObj(a) && typeof a.userId === 'string' ? { userId: a.userId, name: sn(a.name), role: s(a.role) } : null)),
      progress: isObj(p.progress) ? p.progress as Progress : null, counts: counts(p.counts), docId: p.docId, trimmed: !!p.trimmed,
    } : null)),
    archived: { items: arr(body.archived?.items, a => (isObj(a) && typeof a.id === 'string' ? { id: a.id, projectId: s(a.projectId), kind: s(a.kind), title: s(a.title), canRestore: !!a.canRestore } : null)) },
    results: arr(body.results, r => (isObj(r) ? { clientActionId: sn(r.clientActionId), ok: !!r.ok, reason: sn(r.reason), at: s(r.at) } : null)),
  };
}
export function parseProject(body: unknown): ProjectDoc | null {
  if (!isObj(body) || typeof body.projectId !== 'string' || !Array.isArray(body.items)) return null;
  return {
    projectId: body.projectId, items: arr(body.items, itemOf),
    labels: arr(body.labels, l => (isObj(l) && typeof l.id === 'string' ? { id: l.id, name: s(l.name), color: s(l.color), ownerName: sn(l.ownerName) } : null)),
    toggleLabelIds: arr(body.toggleLabelIds, v => (typeof v === 'string' ? v : null)),
    people: arr(body.people, p => (isObj(p) && typeof p.userId === 'string' ? { userId: p.userId, name: sn(p.name) } : null)),
    trimmed: !!body.trimmed, detailTrimmed: !!body.detailTrimmed,
  };
}

// ---- 言葉 ----
export const STATUS_LABEL: Record<Status, string> = { todo: '未着手', doing: '進行中', waiting: '待ち', done: '完了', cancelled: '取りやめ' };
export const PRIORITY_LABEL: Record<Priority, string> = { high: '高', medium: '中', low: '低' };
export const KANBAN_COLUMNS: Status[] = ['todo', 'doing', 'waiting', 'done'];
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
const DAY = 86400000;
const JST = 9 * 3600000;
const p2 = (n: number) => String(n).padStart(2, '0');
// 日付の計算は日本時間（plugin と同じ）
export const jstDate = (ms: number): string => { const d = new Date(ms + JST); return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`; };
const dayNo = (date: string): number => { const [y, m, d] = date.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY); };
const fromNo = (n: number): string => { const d = new Date(n * DAY); return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`; };
export const addDays = (date: string, n: number): string => fromNo(dayNo(date) + n);
export const weekdayOf = (date: string): number => new Date(dayNo(date) * DAY).getUTCDay();
// 12/16（水）
export const dateLabel = (date: string): string => { const [, m, d] = date.split('-').map(Number); return `${m}/${d}（${WEEK[weekdayOf(date)]}）`; };
const jstTime = (iso: string): string => { const d = new Date(Date.parse(iso) + JST); return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; };
const jstDateOf = (iso: string): string => jstDate(Date.parse(iso));

// 期日の語と色（遅れ・今日は色だけでなく語でも出す）
export function dueText(x: TItem, today: string): { text: string; tone: 'late' | 'today' | null } | null {
  if (x.kind !== 'task' || !x.dueDate) return null;
  const time = x.dueTime ? ` ${x.dueTime}` : '';
  const open = x.status !== 'done' && x.status !== 'cancelled';
  if (x.dueDate === today) return { text: `期日 今日${time}`, tone: open ? 'today' : null };
  if (open && x.dueDate < today) return { text: `期日 ${dateLabel(x.dueDate)}・${dayNo(today) - dayNo(x.dueDate)} 日遅れ`, tone: 'late' };
  return { text: open ? `期日 ${dateLabel(x.dueDate)}${time}` : dateLabel(x.dueDate), tone: null };
}
// 予定の時刻（同じ日なら 10:00〜11:00・日が違えば日付つき・終日）。withDate: 日付も付ける
export function eventWhen(x: Pick<TItem, 'startsAt' | 'endsAt' | 'allDay'>, withDate = false): string {
  if (!x.startsAt) return '';
  const d = jstDateOf(x.startsAt);
  const head = withDate ? `${dateLabel(d)} ` : '';
  if (x.allDay) return `${head}終日`;
  const end = x.endsAt ? (jstDateOf(x.endsAt) === d ? jstTime(x.endsAt) : `${dateLabel(jstDateOf(x.endsAt))} ${jstTime(x.endsAt)}`) : '';
  return `${head}${jstTime(x.startsAt)}${end ? `〜${end}` : ''}`;
}
export const progressText = (p: Progress | null): string | null => (p && p.bar ? `完了 ${p.done} / ${p.total}（${p.percent}%）` : null);
export const leafText = (p: Progress | null): string | null => (p && p.bar && p.leafTotal > 0 && (p.leafTotal !== p.total || p.leafDone !== p.done) ? `孫まで数えると ${p.leafDone} / ${p.leafTotal}（${p.leafPercent}%）` : null);
export const parentDoneText = (p: Progress | null): string | null => (p && p.parentDoneOpen > 0 ? `親は完了・子が ${p.parentDoneOpen} つ残っています` : null);
// 公開の印（語で出す。色だけにしない・仕様 23・24）
export function shareText(p: TProject, meId: string): string {
  if (p.isInbox) return '本人だけ・公開できない';
  const others = p.audience.filter(a => a.userId !== p.ownerUserId);
  const roleWord = (r: string) => (r === 'edit' ? '編集もできる' : '見るだけ');
  if (p.ownerUserId !== meId) return `${p.ownerName ?? '持ち主'}さんの物・${roleWord(p.role)}`;
  if (!others.length) return '本人だけ';
  return `公開中: ${others.map(a => `${a.name ?? a.userId}さん・${roleWord(a.role)}`).join('、')}`;
}
export function countsLine(c: Counts): string {
  const parts = [`タスク ${c.tasks}`];
  if (c.events) parts.push(`予定 ${c.events}`);
  if (c.dueToday) parts.push(`今日が期日 ${c.dueToday}`);
  if (c.late) parts.push(`遅れ ${c.late}`);
  if (c.handoff) parts.push(`依頼手続き中・依頼中 ${c.handoff}`);
  if (c.mine) parts.push(`自分が担当 ${c.mine}`);
  if (c.cancelled) parts.push(`取りやめ ${c.cancelled}（数えない）`);
  return parts.join('・');
}
// プロジェクトの並び: 自分の物・公開された物・受け皿
export function projectGroups(projects: TProject[], meId: string): { own: TProject[]; shared: TProject[]; inbox: TProject[] } {
  return { own: projects.filter(p => !p.isInbox && p.ownerUserId === meId), shared: projects.filter(p => !p.isInbox && p.ownerUserId !== meId), inbox: projects.filter(p => p.isInbox) };
}
// 今日の 1 行目と 2 行目（mock ①）
export function todaySummary(t: MainDoc['today']): { head: string; line: string } {
  const tasks = new Set([...t.due, ...t.doing, ...t.mine].map(x => x.id)).size;
  const late = t.due.filter(x => x.dueDate && x.dueDate < t.date).length;
  const dueToday = t.due.length - late;
  const times = t.events.map(e => (e.allDay ? '終日' : e.startsAt ? jstTime(e.startsAt) : '')).filter(Boolean);
  const bits = [`予定 ${t.events.length}${times.length ? `（${times.join('・')}）` : ''}`, `期日が今日 ${dueToday}`];
  if (late) bits.push(`遅れ ${late}`);
  if (t.doing.length) bits.push(`進行中 ${t.doing.length}（自分が担当の物）`);
  return { head: `今日 タスク ${tasks} 件・予定 ${t.events.length} 件`, line: bits.join('・') };
}
export function todaySections(t: MainDoc['today']): { key: string; title: string; items: TItem[] }[] {
  const late = t.due.filter(x => x.dueDate && x.dueDate < t.date);
  const today = t.due.filter(x => !(x.dueDate && x.dueDate < t.date));
  return [
    { key: 'events', title: '今日の予定', items: t.events },
    { key: 'late', title: '遅れ', items: late },
    { key: 'today', title: '今日が期日', items: today },
    { key: 'doing', title: '進行中（期日は先）', items: t.doing },
    { key: 'mine', title: '自分が担当', items: t.mine },
  ].filter(x => x.items.length);
}

// ---- リスト（階層の木） ----
export type Row = { item: TItem; depth: number; hasKids: boolean; open: boolean };
export function childrenMap(items: TItem[]): Map<string | null, TItem[]> {
  const ids = new Set(items.map(i => i.id));
  const m = new Map<string | null, TItem[]>();
  for (const i of items) { const k = i.parentId && ids.has(i.parentId) ? i.parentId : null; m.set(k, [...(m.get(k) ?? []), i]); }
  for (const list of m.values()) list.sort((a, b) => a.sortKey - b.sortKey || a.title.localeCompare(b.title));
  return m;
}
// 閉じた物（closed）の子は出さない。並びは PC で決めた順（sortKey）
export function treeRows(items: TItem[], closed: Set<string>): Row[] {
  const kids = childrenMap(items.filter(i => !i.archived));
  const out: Row[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const i of kids.get(parent) ?? []) {
      const has = (kids.get(i.id)?.length ?? 0) > 0;
      const open = has && !closed.has(i.id);
      out.push({ item: i, depth, hasKids: has, open });
      if (open && depth < 12) walk(i.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
// 親の名前の道（カンバンの札のいちばん上の小さい字）
export function parentPath(items: TItem[], x: TItem, projectName: string): string {
  const byId = new Map(items.map(i => [i.id, i]));
  const names: string[] = [];
  let cur = x.parentId ? byId.get(x.parentId) : undefined;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id) && names.length < 3) { seen.add(cur.id); names.unshift(cur.title); cur = cur.parentId ? byId.get(cur.parentId) : undefined; }
  return names.length ? names.join(' › ') : projectName;
}
// カンバン: 列は状態の 4 つ。予定と取りやめ・しまった物は出さない（仕様 3・10）
export function kanbanColumns(items: TItem[], tree:TItem[]=items): { status: Status; label: string; items: TItem[] }[] {
  const tasks = items.filter(i => i.kind === 'task' && !i.archived && i.status !== 'cancelled');
  const lane=(x:TItem)=>{
    if(x.status==='done'||!x.work)return x.status;
    if(x.work.state==='review'||x.work.state==='failed')return 'waiting';
    if(isWithAI(x))return 'doing';
    const plan=planView(x,tree);
    if(plan?.rows.some(r=>r.choices.some(t=>t.work?.state==='review')))return 'waiting';
    if(plan?.done && x.status==='todo')return 'doing';
    return x.status;
  };
  const lanes=new Map(tasks.map(x=>[x.id,lane(x)]));
  return KANBAN_COLUMNS.map(st => ({ status: st, label: STATUS_LABEL[st], items: tasks.filter(i => lanes.get(i.id) === st).sort((a, b) => a.sortKey - b.sortKey) }));
}

// ---- カレンダー（月） ----
export type CalEntry = { item: TItem; startsAt?: string; endsAt?: string | null };
export function monthOf(date: string): { y: number; m: number } { const [y, m] = date.split('-').map(Number); return { y, m }; }
export function shiftMonth(ym: { y: number; m: number }, n: number): { y: number; m: number } { const i = ym.y * 12 + (ym.m - 1) + n; return { y: Math.floor(i / 12), m: (i % 12) + 1 }; }
// 升目: 日曜始まりの週ごとの並び（月の外は null）
export function monthGrid(ym: { y: number; m: number }): (string | null)[][] {
  const first = `${ym.y}-${p2(ym.m)}-01`;
  const days = new Date(Date.UTC(ym.y, ym.m, 0)).getUTCDate();
  const cells: (string | null)[] = Array(weekdayOf(first)).fill(null);
  for (let d = 1; d <= days; d++) cells.push(`${ym.y}-${p2(ym.m)}-${p2(d)}`);
  while (cells.length % 7) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
// その日の物: 予定（繰り返しは回）を時刻の順に先に、期日のタスクを後に
export function dayEntries(items: TItem[], date: string): CalEntry[] {
  const events: CalEntry[] = [];
  const tasks: CalEntry[] = [];
  for (const i of items) {
    if (i.archived) continue;
    if (i.kind === 'event') {
      if (i.cancelled || !i.startsAt) continue;
      if (i.recur && i.occ) { for (const o of i.occ) if (o.date === date) events.push({ item: i, startsAt: o.startsAt, endsAt: o.endsAt }); }
      else if (jstDateOf(i.startsAt) === date) events.push({ item: i, startsAt: i.startsAt, endsAt: i.endsAt });
    } else if (i.dueDate === date && i.status !== 'cancelled') tasks.push({ item: i });
  }
  events.sort((a, b) => Number(b.item.allDay) - Number(a.item.allDay) || String(a.startsAt).localeCompare(String(b.startsAt)));
  return [...events, ...tasks];
}
export const undated = (items: TItem[]): TItem[] => items.filter(i => i.kind === 'task' && !i.archived && !i.dueDate && i.status !== 'done' && i.status !== 'cancelled');
// 升目の点: e 予定・l 遅れ・t 今日・d 完了・空 これから
export function dayDots(entries: CalEntry[], today: string, date: string): ('e' | 'l' | 't' | 'd' | 'n')[] {
  return entries.slice(0, 4).map(({ item }) => (item.kind === 'event' ? 'e' : item.status === 'done' ? 'd' : date < today ? 'l' : date === today ? 't' : 'n'));
}

// ---- 押した操作（送りました・断られた理由） ----
export type Pending = { clientActionId: string; itemId: string | null; patch: Partial<TItem>; comment?: string; sending?: boolean; title?: string; at: number };
export const COMMENT_CHECK_MS = [1000, 2400, 4200, 7000, 11000, 18000, 30000, 60000, 130000, 300000, 600000];
export function commentRows(rows: Pending[], itemId: string) {
  return rows.filter(p => p.itemId === itemId && !!p.comment);
}
export function checkComment(binding: string, current: string | null, rows: Pending[], id: string) {
  return binding === current && rows.some(p => p.clientActionId === id && !!p.comment);
}
export type Denied = { comment?: string; clientActionId?: string; itemId: string; message: string; at: number };
// 手元の重ね: 送った変更を先に見せる（確定までの 1〜2 分）
export function overlay(items: TItem[], pend: Pending[]): (TItem & { sent?: boolean })[] {
  return items.map(i => { const ps = pend.filter(p => !p.comment && p.itemId === i.id); return ps.length ? { ...i, ...Object.assign({}, ...ps.map(p => p.patch)), sent: true } : i; });
}
// 主の文書の結果で、送った物を片付ける: 通った物と断られた物は外す（断られた物は行に理由を出す）。10 分たっても結果が無い物も外す
export function settle(pend: Pending[], results: ActionResult[], now: number): { pending: Pending[]; denied: Denied[] } {
  const byId = new Map(results.filter(r => r.clientActionId).map(r => [r.clientActionId as string, r]));
  const denied: Denied[] = [];
  const keep = pend.filter(p => {
    const r = byId.get(p.clientActionId);
    if (p.comment && p.itemId && !r?.ok && (r || now - p.at >= 600000)) {
      denied.push({ itemId: p.itemId, clientActionId: p.clientActionId, comment: p.comment, at: now,
        message: r ? reasonText(r.reason) : '保存を確認できません。再送前に履歴を確認してください' });
    } else if (r && !r.ok && p.itemId) denied.push({ itemId: p.itemId, message: reasonText(r.reason), at: now });
    if (r) return false;
    return now - p.at < 10 * 60 * 1000;
  });
  return { pending: keep, denied };
}
// 断られた理由（plugin の code → 語）
export function reasonText(reason: string | null): string {
  const r = reason ?? '';
  const [code, why = ''] = r.split(':');
  const head = '変えられませんでした: ';
  if (code === 'changed_by_other') return `${head}${why ? `${why}さんが` : 'ほかの人が'}先に変えたため。今の中身に戻しました`;
  if (code === 'forbidden' && why === 'view_only_not_assignee') return `${head}見るだけで、担当でもないため。元に戻しました`;
  if (code === 'forbidden' && why === 'view_only') return `${head}見るだけのプロジェクトのため。元に戻しました`;
  if (code === 'forbidden' && why === 'owner_only') return `${head}持ち主だけができる操作のため`;
  if (code === 'forbidden' && why === 'linked_work') return `${head}この仕事は確認依頼や工程の完了に合わせて進みます。元に戻しました`;
  if (code === 'forbidden') return `${head}この操作は iPhone ではできません。秘書に話してください`;
  if (code === 'not_found') return `${head}見えなくなったため（公開をやめられたか、しまわれた）`;
  if (code === 'assignee_cannot_see') return `${head}その人にはプロジェクトが見えません。持ち主が公開してから振ってください`;
  if (code === 'expired') return `${head}押してから時間が経ちすぎたため。もう一度押してください`;
  if (code === 'binding-inactive') return `${head}この端末の結びつけが外れているため`;
  if (code === 'bad_input') return `${head}入れた値の形が違うため（${why}）`;
  if (code === 'too_deep' || code === 'parent_other_project' || code === 'cycle') return `${head}置けない場所のため`;
  return `${head}${r || '理由が分かりません'}`;
}
// 状態を変える板の選択肢（予定は取りやめだけ）
export function statusChoices(x: TItem): { key: Status; label: string; note?: string; current: boolean }[] {
  if (x.kind === 'event') return [];
  return STATUSES.map(st => ({ key: st, label: STATUS_LABEL[st], ...(st === 'cancelled' ? { note: '完了率の分母から外れる' } : {}), current: x.status === st }));
}
// 期日の速い選択（明日・来週の同じ曜日・期日なし）
export function dueChoices(today: string): { label: string; date: string | null }[] {
  return [{ label: '今日', date: today }, { label: '明日', date: addDays(today, 1) }, { label: '来週の同じ曜日', date: addDays(today, 7) }, { label: '期日なし', date: null }];
}
// 予定の日時（日本時間の日付と時刻 → ISO）
export const jstIso = (date: string, time: string): string => new Date(Date.parse(`${date}T${time}:00.000Z`) - JST).toISOString();
// 予定を n 日動かす（長さは保つ）
export function shiftEvent(x: TItem, date: string): { startsAt: string; endsAt: string | null } | null {
  if (!x.startsAt) return null;
  const delta = (dayNo(date) - dayNo(jstDateOf(x.startsAt))) * DAY;
  return { startsAt: new Date(Date.parse(x.startsAt) + delta).toISOString(), endsAt: x.endsAt ? new Date(Date.parse(x.endsAt) + delta).toISOString() : null };
}
// 秘書に話す時の下書き（仕様 32・mock ⑦ ⑩）
export const draftFor = (title: string, what?: string): string => (what ? `「${title}」を${what}: ` : `「${title}」について: `);
// 繰り返しの語
export function recurText(r: TItem['recur']): string {
  if (!r) return 'なし';
  const every = r.every && r.every > 1 ? `${r.every} ` : '';
  return r.freq === 'daily' ? `毎${every}日` : r.freq === 'weekly' ? `毎${every}週` : r.freq === 'monthly' ? `毎${every}月` : 'あり';
}
export function sizeText(n: number): string { return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`; }
// 履歴の 1 行（「○○ が 状態 を 未着手 → 進行中 に変えた」の形）
export function historyLine(h: Detail['history'][number]): string {
  const who = h.via === 'secretary' ? `秘書（${h.by ?? ''}）` : (h.by ?? 'だれか');
  const nv = (h.newValue && typeof h.newValue === 'object' ? h.newValue : {}) as Record<string, unknown>;
  const ov = (h.oldValue && typeof h.oldValue === 'object' ? h.oldValue : {}) as Record<string, unknown>;
  const show = (k: string, v: unknown) => (v == null || v === '' ? 'なし' : k === 'status' && typeof v === 'string' && v in STATUS_LABEL ? STATUS_LABEL[v as Status] : k === 'priority' && typeof v === 'string' && v in PRIORITY_LABEL ? PRIORITY_LABEL[v as Priority] : String(v));
  const NAMES: Record<string, string> = { status: '状態', dueDate: '期日', title: '題', priority: '優先度', assigneeUserId: '担当', startsAt: '日時', note: 'メモ' };
  if (h.action === 'add') return `${who} が登録した`;
  if (h.action === 'comment') return `${who} がコメントを書いた`;
  const keys = Object.keys(nv).filter(k => k in NAMES);
  if (keys.length) return `${who} が ${keys.map(k => `${NAMES[k]} を ${show(k, ov[k])} → ${show(k, nv[k])}`).join('・')} に変えた`;
  return `${who} が変えた（${h.action}）`;
}
export const timeLabel = (iso: string | null): string => (iso ? `${dateLabel(jstDateOf(iso)).replace(/（.）/, '')} ${jstTime(iso)}` : '');
export const newClientActionId = (): string => `ta-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function isWithAI(x: TItem) {
  return x.work ? x.work.state === 'queued' || x.work.state === 'working'
    : x.handoff?.state === 'open' || x.handoff?.state === 'claimed';
}

// 旧形式では同じ依頼が複数の欄に出る。親の進捗値はサーバーの値を使い、子と親を重ねて数えない。
function plannedParent(x:TItem, byId:Map<string,TItem>){
  const seen=new Set([x.id]);
  let parent=x.parentId;
  while(parent && !seen.has(parent)){
    seen.add(parent);
    const p=byId.get(parent);
    if(!p||p.projectId!==x.projectId) return;
    if(p.work?.plan) return p;
    parent=p.parentId;
  }
}

export function personalWork(m: MainDoc) {
  const t = m.today;
  const unique = new Map<string,TItem>();
  for (const x of [...t.due, ...t.doing, ...t.mine, ...(t.carry ?? []), ...(t.ai ?? [])]) {
    if (x.kind !== 'task' || x.archived || x.status === 'done' || x.status === 'cancelled') continue;
    // today.ai は元のプロジェクトの所有者にかかわらず、依頼した本人宛て。
    const delegated = (t.ai?.includes(x) && isWithAI(x)) ||
      (!x.assigneeUserId && x.handoff && (x.work?.state==='review' || x.work?.state==='failed'));
    if (!delegated && (x.assigneeUserId ? x.assigneeUserId !== m.me.userId : x.role !== 'owner')) continue;
    unique.set(x.id,withPersonalPlan(x,unique.get(x.id)));
  }
  const all = [...unique.values()];
  const ai = all.filter(isWithAI);
  const parents = new Set(all.filter(x=>!isWithAI(x)).map(x=>x.parentId));
  const mine = all.filter(x=>!isWithAI(x) && (!parents.has(x.id) || x.work?.state === 'review' || x.work?.state === 'failed'));
  const groups = new Map<string,{parent?:TItem; items:TItem[]}>();
  for (const x of mine) {
    const p = x.parentId ? unique.get(x.parentId) : undefined;
    const parent = plannedParent(x,unique) ?? (p?.projectId === x.projectId ? p : undefined);
    const key = parent?.id ?? x.id;
    const group = groups.get(key) ?? {parent,items:[] as TItem[]};
    group.items.push(x);
    groups.set(key,group);
  }
  const carried = new Set(t.carry?.map(x=>x.id));
  const late = mine.filter(x => (x.dueDate && x.dueDate < t.date) || carried.has(x.id));
  const review = mine.filter(x=>x.work?.state === 'review' || x.work?.state === 'failed');
  return {all, ai, mine, groups:[...groups.values()], late, review};
}
export function linkedCardTask(m:MainDoc|null, id:string, project:TItem[]=[]) {
  if (!m || !id) return null;
  const all=caseItems(m,project);
  const matches=all.filter(x=>x.work?.cardId===id);
  if (matches.length!==1) return null;
  const x=matches[0];
  return plannedParent(x,new Map(all.map(i=>[i.id,i]))) ?? x;
}

export type PlanStep = {owner?:string;material?:string;reason?:string;deadline?:string;title:string; issueId?:string; done?:boolean; checks?:string[]};
export type WorkPlan = {mode:'flow'|'checklist'; steps:PlanStep[]};
function parsePlan(v:unknown):WorkPlan|undefined {
  if (!isObj(v) || !['flow','checklist'].includes(v.mode) || !Array.isArray(v.steps) || !v.steps.length || v.steps.length>20) return;
  const steps:PlanStep[]=[];
  for (const r of v.steps) {
    if (!isObj(r) || !sn(r.title) || r.title.length>80) return;
    steps.push({title:r.title,owner:sn(r.owner)??undefined,material:sn(r.material)??undefined,
      reason:sn(r.reason)??undefined,deadline:sn(r.deadline)&&Number.isFinite(Date.parse(r.deadline))?r.deadline:undefined,done:r.done===true,issueId:sn(r.issueId)??undefined,
      checks:arr(r.checks,sn).slice(0,12)});
  }
  return {mode:v.mode,steps};
}

// 正本の工程だけで順番を決める。先に届いた次工程のカードやローカルの印では解錠しない。
export function planView(root:TItem, items:TItem[]) {
  const plan=root.work?.plan;
  if (!plan) return null;
  const sequential=plan.mode==='flow';
  const current=plan.steps.findIndex(s=>!s.done);
  const byId=new Map(items.map(t=>[t.id,t]));
  byId.set(root.id,root);
  const children=items.filter(t=>plannedParent(t,byId)?.id===root.id &&
    !t.archived && t.status!=='done' && t.status!=='cancelled' && !isWithAI(t));
  const rows=plan.steps.map((s,i)=>{
    const locked=sequential && current!==-1 && i>current;
    const matches=children.filter(t=>s.issueId && t.work?.issueId===s.issueId);
    // 旧形式の同じ工程には中間の親とその確認依頼が並ぶ。回答先の一意性は確認依頼だけで決める。
    const cards=matches.filter(t=>t.work?.cardId);
    const choices=locked || s.done ? [] : cards.length?cards:matches;
    const target=choices.length===1?choices[0]:undefined;
    return {...s,locked,target,choices};
  });
  const remaining=children.filter(t=>!plan.steps.some(s=>s.issueId && s.issueId===t.work?.issueId));
  const reviews=rows.flatMap(r=>r.choices.filter(x=>x.work?.cardId));
  const decision=reviews.length===1&&rows.some(r=>r.target===reviews[0])?reviews[0]:undefined;
  return {rows,children,sequential,current,remaining,decision,done:rows.filter(s=>s.done).length};
}

// プロジェクト横断でも本人の範囲を保つ。共有予定は今日と同じく閲覧可能な分を含める。
export function personalItems(items:TItem[], m:MainDoc,board=false) {
  const assigned = new Map(personalWork(m).all.map(x=>[x.id,x]));
  return items.filter(x=>!x.archived && x.status!=='cancelled' &&
    (x.status!=='done' || (board && !x.work && !!x.completedAt && jstDate(Date.parse(x.completedAt))===m.today.date)) &&
    (x.kind==='event' || (x.assigneeUserId ? x.assigneeUserId===m.me.userId : x.role==='owner' || assigned.has(x.id))))
    .map(x=>withPersonalPlan(x,assigned.get(x.id)));
}

// 工程は本人の主文書だけに配信される。権限・担当・メモは引き続き詳細の行を使う。
export function withPersonalPlan(x:TItem, summary?:TItem):TItem {
  if (!x.work || x.work.plan || !summary?.work?.plan || x.id!==summary.id ||
      x.projectId!==summary.projectId || x.work.key!==summary.work.key ||
      x.work.issueId!==summary.work.issueId) return x;
  return {...x,work:{...x.work,plan:summary.work.plan}};
}

// 今日の要約に未収録の親子を補う。担当変更・完了の判定は詳細の行で上書きする。
export function caseItems(m: MainDoc, project: TItem[]) {
  const known = new Map(personalWork(m).all.map(t=>[t.id,t]));
  for (const t of project) known.set(t.id,t);
  return personalItems([...known.values()],m);
}

export function lockedStep(item:TItem, items:TItem[]) {
  if(!item.parentId || !item.work?.issueId) return false;
  const plan=plannedParent(item,new Map(items.map(i=>[i.id,i])))?.work?.plan;
  if(plan?.mode!=='flow') return false;
  const at=plan.steps.findIndex(s=>s.issueId===item.work?.issueId);
  const first=plan.steps.findIndex(s=>!s.done);
  return at>=0 && first>=0 && at>first;
}

// 会社の確認依頼では、親階層を読み切るまで後続の判断を開かない。
export function parentPending(item:TItem, items:TItem[]) {
  if(!item.parentId || !item.work?.issueId) return false;
  const byId=new Map(items.map(i=>[i.id,i]));
  const seen=new Set([item.id]);
  let id:string|null=item.parentId;
  while(id){
    const p=byId.get(id);
    if(!p || p.projectId!==item.projectId || seen.has(id)) return true;
    if(p.work?.plan) return false;
    seen.add(id);
    id=p.parentId;
  }
  return false;
}
