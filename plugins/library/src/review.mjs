import { DICT } from './lib.mjs';
import { isSealKey, seal } from '../../bridge-seal.mjs';
import { memoryRoute } from './memory.mjs';
export const requestEvent = 'plugin.aioffice.mobile.library-bridge';
export const resultEvent = 'library-bridge-result';
const screen = 'library-review',
  action = 'decide';
const titleField = 'title';
function reviewDocument(items, lang) {
  const d = (lang === 'en' ? DICT.en : DICT.ja).review;
  const rows = items.map((p) => ({
    id: p.id,
    rowVersion: p.id,
    status: 'pending',
    title: p.title,
    origin: [d.kinds[p.kind], p.client, p.source].join(d.separator),
    note: [
      p.current ? d.current(p.revision, p.current) : d.empty,
      d.candidate + p.text,
      d.hint,
    ].join('\n'),
  }));
  return {
    v: 1,
    minAppVersion: 1,
    pluginKey: 'aioffice.library',
    tab: rows.length ? { label: d.title } : null,
    screens: [
      {
        id: screen,
        title: d.title,
        actions: [{ id: action, risk: 'internal' }],
        components: [
          {
            type: 'list',
            view: 'list',
            groupBy: 'status',
            groups: [{ v: 'pending', label: d.pending }],
            rows,
            facets: [],
            card: { title: titleField, meta: ['origin'], note: 'note' },
            longPress: 'review',
          },
          {
            type: 'sheet',
            id: 'review',
            actionId: action,
            field: 'status',
            risk: 'internal',
            title: d.prompt,
            options: [
              { v: 'accept', label: d.accept, note: d.accepted },
              { v: 'reject', label: d.reject, note: d.rejected },
            ],
          },
        ],
      },
    ],
  };
}
export async function handleReview(deps, e) {
  if (
    e?.eventType !== requestEvent ||
    e.actorType !== 'plugin' ||
    e.actorId !== 'aioffice.mobile' ||
    !e.companyId
  )
    return null;
  const p = e.payload;
  if (p?.v !== 1 || !p.userId || !p.bindingId || !p.requestId || !isSealKey(p.key)) return null;
  const call = (body) => memoryRoute(deps, { companyId: e.companyId, actor: { userId: p.userId }, body });
  const reply = (kind, value) => ({
    v: 1,
    requestId: p.requestId,
    bindingId: p.bindingId,
    kind,
    sealed: seal(p.key, p.requestId, value),
  });
  if (p.op?.kind === 'read') {
    const r = await call({ op: 'pending' });
    if (r.status !== 200) return reply('error', { reason: 'unavailable' });
    return reply('main', { body: reviewDocument(r.body.items, (await deps.cfgOf?.(e.companyId))?.lang), docIds: [] });
  }
  if (p.op?.kind !== 'action') return null;
  const row = p.op.row;
  const choice = row?.params?.value,
    id = row?.params?.rowId;
  if (
    !row ||
    row.bindingId !== p.bindingId ||
    row.screen !== screen ||
    row.actionId !== action ||
    typeof id !== 'string' ||
    row.rowVersion !== id ||
    !['accept', 'reject'].includes(choice)
  )
    return reply('action', { result: { ok: false, reason: 'invalid' } });
  const r = await call({ op: 'decide', id, choice });
  return reply('action', {
    clientActionId: row.clientActionId,
    result:
      r.status === 200 ? { ok: true } : { ok: false, reason: r.status === 409 ? 'conflict' : 'unavailable' },
  });
}
