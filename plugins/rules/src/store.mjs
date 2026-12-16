// 業務ルールの記録の口の中身（worker から呼ぶ・試験は偽の state で回す）。
// 値は会社ごとの plugin の state に { value, version } で置く。version は書くたびに 1 増え、無い key は値 null・版 0。
// 書く口は ifVersion を受け、今の版と違えば書かずに 409（人の保存を古い記録で消さない）。ifVersion の無い書き込みは版を照らさない（読まずに書く key 用）。
// 1 つの worker の中で、同じ会社・同じ key の「読む・比べる・書く」は 1 本ずつ順に行う（重なった 2 つの書き込みが同じ版を照らして両方通らない）。

export const STORE_KEYS = Object.freeze(['record', 'lock', 'quarantine', 'heartbeat']);
export const MAX_VALUE_CHARS = 8_000_000; // 記録はルールの全文を持つので大きめ。これを超える書き込みは断る

const stateKey = (companyId, key) => ({ scopeKind: 'company', scopeId: companyId, stateKey: `store:${key}` });
const one = v => (Array.isArray(v) ? v[0] : v);

// key ごとの直列の口。run(id, fn) は同じ id の前の fn が終わってから fn を始める
export function keyedSerial() {
  const tails = new Map();
  return {
    get size() { return tails.size; },
    run(id, fn) {
      const prev = tails.get(id) || Promise.resolve();
      const next = prev.catch(() => {}).then(fn);
      const tail = next.catch(() => {});
      tails.set(id, tail);
      tail.then(() => { if (tails.get(id) === tail) tails.delete(id); });
      return next;
    },
  };
}

const keyOf = input => {
  const k = one(input?.query?.key) ?? (input?.body && typeof input.body === 'object' ? input.body.key : undefined);
  return typeof k === 'string' && STORE_KEYS.includes(k) ? k : null;
};

async function readCell(state, companyId, key) {
  const cur = await state.get(stateKey(companyId, key));
  if (cur && typeof cur === 'object' && Number.isInteger(cur.version)) return { value: cur.value ?? null, version: cur.version };
  return { value: null, version: 0 };
}

// deps: { state: ctx.state, serial: keyedSerial() }。input: 本体の口の入力（gateRoute を通った後）
export async function handleStore(deps, input) {
  const companyId = input?.companyId;
  if (typeof companyId !== 'string' || !companyId) return { status: 400, body: { error: 'company_required' } };
  const key = keyOf(input);
  if (!key) return { status: 400, body: { error: 'unknown_key', keys: STORE_KEYS } };
  if (input.routeKey === 'store-get') {
    return deps.serial.run(`${companyId}\n${key}`, async () => {
      const c = await readCell(deps.state, companyId, key);
      return { status: 200, body: { key, value: c.value, version: c.version } };
    });
  }
  if (input.routeKey === 'store-set') {
    const body = input.body && typeof input.body === 'object' && !Array.isArray(input.body) ? input.body : null;
    if (!body || !('value' in body)) return { status: 400, body: { error: 'value_required' } };
    const has = body.ifVersion !== undefined && body.ifVersion !== null;
    if (has && !(Number.isInteger(body.ifVersion) && body.ifVersion >= 0)) return { status: 400, body: { error: 'bad_if_version' } };
    let size = 0;
    try { size = JSON.stringify(body.value ?? null).length; } catch { return { status: 400, body: { error: 'bad_value' } }; }
    if (size > MAX_VALUE_CHARS) return { status: 413, body: { error: 'value_too_large', limit: MAX_VALUE_CHARS } };
    return deps.serial.run(`${companyId}\n${key}`, async () => {
      const c = await readCell(deps.state, companyId, key);
      if (has && body.ifVersion !== c.version) return { status: 409, body: { error: 'version_conflict', key, version: c.version } };
      const version = c.version + 1;
      await deps.state.set(stateKey(companyId, key), { value: body.value ?? null, version });
      return { status: 200, body: { key, version } };
    });
  }
  return { status: 404, body: { error: 'unknown route' } };
}
