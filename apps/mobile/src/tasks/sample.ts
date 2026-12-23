// 予定とタスクの見本（fake の client が置く・画面の確かめ用。plugin の文書と同じ形）。
// 名前は架空の物だけ。自分の物 2 つ（1 つは公開中）・公開された物 1 つ（見るだけ・自分が担当のタスクがある）・受け皿。
import { addDays, jstDate, jstIso, type Can, type Status, type TItem } from './logic.ts';

const CAN_ALL: Can = { status: true, edit: true, comment: true, archive: true, labels: true, assign: true, add: true };
const CAN_VIEW: Can = { status: false, edit: false, comment: false, archive: false, labels: false, assign: false, add: false };
const CAN_ASSIGNEE: Can = { ...CAN_VIEW, status: true, comment: true };

export function sampleTasks(now: number) {
  const today = jstDate(now);
  const t = (id: string, projectId: string, title: string, o: Partial<TItem> = {}): TItem => ({
    id, projectId, parentId: null, kind: 'task', title, note: '', status: 'todo', priority: 'medium', startDate: null, dueDate: null, dueTime: null, startsAt: null, endsAt: null, allDay: false, location: '',
    assigneeUserId: 'me', assigneeName: 'わたし', recur: null, labelIds: [], sortKey: 0, completedAt: null, updatedAt: '2026-12-10T00:00:00.000Z', archived: false, handoff: null, reminder: null,
    progress: null, role: 'owner', assignee: true, can: CAN_ALL, ...o,
  });
  const prog = (done: number, total: number, leafDone = done, leafTotal = total) => ({ done, total, percent: Math.round((done / total) * 100), leafDone, leafTotal, leafPercent: Math.round((leafDone / leafTotal) * 100), bar: true, parentDoneOpen: 0, askComplete: false });
  const items: TItem[] = [
    t('itemExpo01', 'projExpo01', '展示会の準備', { status: 'doing', dueDate: addDays(today, 40), priority: 'high', progress: prog(2, 5, 3, 6), labelIds: ['labExpo001'] }),
    t('itemExpo02', 'projExpo01', '会場を押さえる', { parentId: 'itemExpo01', status: 'done', completedAt: '2026-12-05T00:00:00.000Z', dueDate: addDays(today, -12) }),
    t('itemExpo03', 'projExpo01', '印刷物を作る', { parentId: 'itemExpo01', status: 'doing', dueDate: addDays(today, 7), priority: 'high', progress: prog(1, 2), labelIds: ['labExpo001', 'labPrint01'], sortKey: 1,
      detail: { note: 'チラシ 500 部とパネル 2 枚。', comments: [{ by: '相手', at: '2026-12-12T07:20:00.000Z', body: '原稿を置きました。', via: 'screen' }], history: [{ by: 'わたし', at: '2026-12-15T00:02:00.000Z', action: 'status', via: 'screen', oldValue: { status: 'todo' }, newValue: { status: 'doing' } }], files: [{ name: 'チラシ_初稿.pdf', size: 2500000, kind: 'file' }] } }),
    t('itemExpo04', 'projExpo01', 'チラシの原稿', { parentId: 'itemExpo03', status: 'done', completedAt: '2026-12-12T00:00:00.000Z', assigneeName: '相手', assigneeUserId: 'mate', assignee: false }),
    t('itemExpo05', 'projExpo01', '印刷の入稿', { work:{key:'demo-print',state:'working',threadId:'demo'}, parentId: 'itemExpo03', dueDate: today, sortKey: 1, labelIds: ['labPrint01'] }),
    t('itemExpo06', 'projExpo01', '印刷会社と打ち合わせ', { parentId: 'itemExpo03', kind: 'event', status: undefined, priority: undefined, cancelled: false, startsAt: jstIso(addDays(today, 1), '14:00'), endsAt: jstIso(addDays(today, 1), '15:00'), location: '印刷会社', sortKey: 2 }),
    t('itemExpo10', 'projExpo01', '返信の下書きを確認する', {parentId:'itemExpo01',dueDate:today,dueTime:'16:00',work:{key:'demo-reply',state:'review',cardId:'c1',threadId:'demo'}}),
    t('itemExpo07', 'projExpo01', '当日の段取り表', { parentId: 'itemExpo01', status: 'waiting', dueDate: addDays(today, 9), sortKey: 2 }),
    t('itemExpo08', 'projExpo01', 'のぼりを作る', { parentId: 'itemExpo01', status: 'cancelled', sortKey: 3 }),
    t('itemExpo09', 'projExpo01', '出展料の支払い', { status: 'done', completedAt: '2026-12-10T00:00:00.000Z', sortKey: 1 }),
    t('itemFlow01','projBox001','業務委託契約の更新',{dueDate:today,work:{key:'demo-flow',state:'todo',plan:{mode:'flow',steps:[
      {title:'閲覧方法を選ぶ',done:true},{title:'契約内容を確認する',issueId:'demo-review',checks:['契約期間','契約金額','支払条件']},
      {title:'契約への合意を承認する'},{title:'先方への送付記録を確認する'},{title:'先方の更新完了を確認する'},{title:'本人へ完了を知らせる'}
    ]}}}),
    t('itemFlow02','projBox001','契約書の条件を確認してください',{parentId:'itemFlow01',dueDate:today,work:{key:'demo-check',state:'review',issueId:'demo-review',cardId:'contract-demo'},
      detail:{note:'契約期間と金額、支払日を前回の条件と照らし合わせます。',comments:[],history:[],files:[{kind:'file',name:'個別契約書（見本）.pdf',size:12345}]}}),
    t('itemSale01', 'projSale01', 'A 社へ提案書を送る', { status: 'doing', dueDate: addDays(today, -1), priority: 'high' }),
    t('itemSale02', 'projSale01', 'A 社との打ち合わせ', { kind: 'event', status: undefined, priority: undefined, cancelled: false, startsAt: jstIso(today, '10:00'), endsAt: jstIso(today, '11:00'), location: 'A 社 会議室', sortKey: 1 }),
    t('itemSale03', 'projSale01', '週の定例', { kind: 'event', status: undefined, priority: undefined, cancelled: false, startsAt: jstIso(addDays(today, -7), '09:00'), endsAt: jstIso(addDays(today, -7), '09:30'), recur: { freq: 'weekly', every: 1 }, sortKey: 2,
      occ: Array.from({ length: 12 }, (_, i) => ({ date: addDays(today, -7 + i * 7), startsAt: jstIso(addDays(today, -7 + i * 7), '09:00'), endsAt: jstIso(addDays(today, -7 + i * 7), '09:30') })) }),
    t('itemHire01', 'projHire01', '面接の日程を決める', { dueDate: addDays(today, 5), role: 'view', can: CAN_ASSIGNEE }),
    t('itemHire02', 'projHire01', '求人の文面を直す', { dueDate: addDays(today, 1), role: 'view', can: CAN_VIEW, assigneeUserId: 'mate', assigneeName: '相手', assignee: false }),
    t('itemBox001', 'projBox001', '名刺を頼む', { dueDate: addDays(today, 3) }),
  ];
  return { today, items };
}

// 見本の文書（主・プロジェクト）。items は fake の client が持ち、押した操作で書き換える
export function sampleMain(now: number, items: TItem[], results: { clientActionId: string; ok: boolean; reason: string | null; at: string }[]) {
  const today = jstDate(now);
  const live = items.filter(i => !i.archived);
  const open = (i: TItem) => i.kind === 'task' && (i.status === 'todo' || i.status === 'doing' || i.status === 'waiting');
  const proj = (id: string, name: string, color: string, o: Record<string, unknown> = {}) => {
    const mine = live.filter(i => i.projectId === id);
    const roots = mine.filter(i => !i.parentId && i.kind === 'task' && i.status !== 'cancelled');
    const done = roots.filter(i => i.status === 'done').length;
    return {
      id, name, color, ownerUserId: 'me', ownerName: 'わたし', role: 'owner', isInbox: false, audience: [], docId: `p-${id}`, trimmed: false,
      progress: roots.length ? { done, total: roots.length, percent: Math.round((done / roots.length) * 100), leafDone: done, leafTotal: roots.length, leafPercent: Math.round((done / roots.length) * 100), bar: true, parentDoneOpen: 0, askComplete: false } : null,
      counts: { tasks: mine.filter(i => i.kind === 'task').length, events: mine.filter(i => i.kind === 'event').length, dueToday: mine.filter(i => open(i) && i.dueDate === today).length, late: mine.filter(i => open(i) && i.dueDate && i.dueDate < today).length, cancelled: mine.filter(i => i.status === 'cancelled').length, handoff: 0, mine: mine.filter(i => open(i) && i.assignee).length },
      ...o,
    };
  };
  return {
    v: 1, kind: 'aioffice.tasks', at: new Date(now).toISOString(), screens: [{ id: 'tasks', title: 'Plans and tasks', components: [], actions: [{ id: 'create' }, { id: 'patch' }, { id: 'comment' }] }],
    me: { userId: 'me', name: 'わたし', inboxProjectId: 'projBox001' },
    today: {
      date: today,
      events: live.filter(i => i.kind === 'event' && !i.cancelled && (i.occ ? i.occ.some(o => o.date === today) : i.startsAt && jstDate(Date.parse(i.startsAt)) === today))
        .map(i => { const o = i.occ?.find(x => x.date === today); return o ? { ...i, startsAt: o.startsAt, endsAt: o.endsAt, occurrence: o.date } : i; }),
      due: live.filter(i => open(i) && i.dueDate && i.dueDate <= today),
      doing: live.filter(i => open(i) && i.status === 'doing' && i.assignee && !(i.dueDate && i.dueDate <= today)),
      ai: live.filter(i=>open(i)&&i.work?.state==='working'), mine: [], askComplete: [],
    },
    projects: [
      proj('projExpo01', '春の展示会', '#2c6bed', { audience: [{ userId: 'me', name: 'わたし', role: 'owner' }, { userId: 'mate', name: '相手', role: 'edit' }] }),
      proj('projSale01', '営業', '#2f8a57'),
      proj('projHire01', '採用', '#7a4fd0', { ownerUserId: 'mate', ownerName: '相手', role: 'view' }),
      proj('projBox001', '受け皿', '', { isInbox: true }),
    ],
    archived: { items: items.filter(i => i.archived).map(i => ({ id: i.id, projectId: i.projectId, kind: i.kind, title: i.title, canRestore: i.can.archive })) },
    results,
  };
}
export function sampleProject(projectId: string, items: TItem[]) {
  return {
    v: 1, kind: 'aioffice.tasks.project', projectId, items: items.filter(i => i.projectId === projectId && !i.archived),
    labels: [{ id: 'labExpo001', name: '展示会', color: '#2c6bed', ownerName: 'わたし' }, { id: 'labPrint01', name: '印刷', color: '#7a4fd0', ownerName: 'わたし' }],
    toggleLabelIds: projectId === 'projExpo01' ? ['labExpo001', 'labPrint01'] : [],
    people: projectId === 'projHire01' ? [{ userId: 'mate', name: '相手' }, { userId: 'me', name: 'わたし' }] : [{ userId: 'me', name: 'わたし' }, ...(projectId === 'projExpo01' ? [{ userId: 'mate', name: '相手' }] : [])],
  };
}
// 見本の操作（plugin の表を真似る: 見るだけで担当でなければ断る）
export function sampleApply(items: TItem[], actionId: string, params: Record<string, string>, input: Record<string, unknown>, now: number): { items: TItem[]; ok: boolean; reason: string | null } {
  if (actionId === 'create') {
    const id = `itemNew${String(items.length).padStart(3, '0')}`;
    const kind = input.kind === 'event' ? 'event' : 'task';
    const base = sampleTasks(now).items[0];
    const item: TItem = { ...base, id, projectId: typeof input.projectId === 'string' ? input.projectId : 'projBox001', parentId: null, kind, title: String(input.title ?? ''), status: kind === 'task' ? 'todo' : undefined, priority: kind === 'task' ? 'medium' : undefined, progress: null, labelIds: [],
      dueDate: typeof input.dueDate === 'string' ? input.dueDate : null, startsAt: typeof input.startsAt === 'string' ? input.startsAt : null, endsAt: typeof input.endsAt === 'string' ? input.endsAt : null, allDay: !!input.allDay, updatedAt: new Date(now).toISOString() };
    return { items: [...items, item], ok: true, reason: null };
  }
  const x = items.find(i => i.id === params.itemId);
  if (!x) return { items, ok: false, reason: 'not_found:not found' };
  if (actionId === 'comment') return x.can.comment ? { items, ok: true, reason: null } : { items, ok: false, reason: 'forbidden:view_only' };
  const onlyStatus = Object.keys(input).every(k => k === 'status');
  if (!(x.can.edit || (onlyStatus && x.can.status))) return { items, ok: false, reason: x.role === 'view' ? 'forbidden:view_only_not_assignee' : 'forbidden:view_only' };
  const patch: Partial<TItem> = { ...(input as Partial<TItem>), updatedAt: new Date(now).toISOString() };
  if (x.kind === 'event' && input.status === 'cancelled') { delete patch.status; patch.cancelled = true; }
  if (input.status) patch.status = input.status as Status;
  return { items: items.map(i => (i.id === x.id ? { ...i, ...patch } : i)), ok: true, reason: null };
}
