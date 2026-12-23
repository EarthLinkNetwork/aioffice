// 取引先の名前や接続手段を知らない判定。履歴は親の課題で保持し、当回の読み取りとは分ける。
const keys = ['companyId', 'ownerId', 'connectionId', 'accountId', 'service', 'transactionId', 'role'];
const nonempty = s => typeof s === 'string' && s.trim() !== '' && s === s.trim();
export const validScope = scope => keys.every(k => nonempty(scope?.[k])) && ['seller', 'buyer', 'delivery'].includes(scope.role);
const same = (scope, row) => validScope(scope) && keys.every(k => row?.[k] === scope[k]);
export function instant(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(s)) return NaN;
  // Date.parse は存在しない月末の日付を翌月へ繰り上げる場合がある。
  const date = s.slice(0, 10);
  const value = Date.parse(s);
  return Number.isFinite(value) && new Date(date).toISOString().slice(0, 10) === date ? value : NaN;
}
const at = e => instant(e.observedAt);
const progress = ['awaiting_payment', 'awaiting_shipping', 'shipped', 'in_transit', 'delivered', 'awaiting_buyer_review', 'awaiting_seller_review', 'completed'];
const staleStages = new Set(['preparation', 'pickup_time', 'shipping', 'shipping_notice']);
const pickupEvents = ['pickup_scheduled', 'pickup_rescheduled', 'pickup_cancelled'];
const usable = (scope, e) => same(scope, e) && nonempty(e.ref) && Number.isFinite(at(e))
  && (e.occurredAt == null || instant(e.occurredAt) <= at(e))
  && ((e.source === 'service' && progress.includes(e.kind))
    || (['owner', 'notification', 'calendar'].includes(e.source) && pickupEvents.includes(e.kind))
    || (e.source === 'owner' && ['handed_over', 'dropped_off', 'waiting_pickup'].includes(e.kind)));

function currentSlot(history) {
  const slots = history.filter(e => pickupEvents.includes(e.kind));
  const reset = slots.findLast(e => e.kind !== 'pickup_scheduled');
  const cleared = reset && (reset.kind === 'pickup_cancelled' || reset.until == null);
  const active = slots.filter(e => !reset || at(e) > at(reset) || (!cleared && at(e) === at(reset)));
  if (cleared && slots.some(e => at(e) === at(reset) && e.until != null)) return null;
  const last = active.at(-1);
  if (!last || !Number.isFinite(instant(last.until))) return null;
  // 日時の違いだけで変更とはみなさない。変更の明示がなければ両方を保存し、催促は止める。
  if (active.some(e => e.kind === 'pickup_cancelled' || instant(e.until) !== instant(last.until))) return null;
  return last;
}

export function commerceDecision({ scope, question, facts = [], history = [] }) {
  const entries = new Map();
  for (const e of [...history, ...facts]) {
    if (!usable(scope, e)) continue;
    const key = JSON.stringify([e.source, e.kind, e.ref, e.observedAt, e.occurredAt, e.until]);
    entries.set(key, e);
  }
  const records = [...entries.values()].sort((a, b) => at(a) - at(b));
  const pickup = currentSlot(records);
  const lastReport = records.findLast(e => ['handed_over', 'dropped_off', 'waiting_pickup'].includes(e.kind));
  const handover = lastReport?.kind === 'waiting_pickup' ? null : lastReport ?? null;
  const current = facts.filter(e => e?.source === 'service');
  const latest = current.length === 1 && usable(scope, current[0]) ? current[0] : null;
  // 取得失敗・逆行・同時刻での矛盾ではキャッシュから確定しない。
  const conflict = latest && records.some(e => e.source === 'service' && (at(e) > at(latest)
    || (at(e) === at(latest) && e.kind !== latest.kind) || progress.indexOf(e.kind) > progress.indexOf(latest.kind)));
  const waiting = lastReport?.kind === 'waiting_pickup';
  const disagrees = latest && waiting && at(lastReport) >= at(latest) && progress.indexOf(latest.kind) >= progress.indexOf('shipped');
  const service = conflict || disagrees ? null : latest;
  const state = service?.kind ?? 'unverified';
  const seller = scope?.role === 'seller';
  const suppressPreparation = seller && progress.indexOf(state) >= progress.indexOf('shipped');
  const closeQuestion = suppressPreparation && same(scope, question) && nonempty(question.id)
    && Number.isSafeInteger(question.version) && question.version > 0
    && question.status === 'pending' && !question.isParent && !question.requiresOwner
    && staleStages.has(question.stage) && instant(question.createdAt) <= at(service);
  const mayAskHandover = seller && state === 'awaiting_shipping' && !handover && !!pickup
    && (!waiting || at(lastReport) < instant(pickup.until))
    && at(pickup) <= at(service) && instant(pickup.until) < at(service);
  return { state, service, pickup, handover, history: records, closeQuestion, suppressPreparation, mayAskHandover,
    parentDone: state === 'completed' };
}
