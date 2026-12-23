// 口の振り分け（worker.mjs の入口の中身）。SDK を読まないので試験から直に使える。
// 決まり（口の約束 4.1）:
//   - 同じ routeKey を 2 回登録したら起動で落とす。manifest の口のうち登録されていない物も起動で落とす
//   - どの口も先に owner-gate を通す
//   - 人の口: 見ている人は本体が認証から作った actor の userId だけ（viewerOf）。決めた人を scopeOf に渡し、その scope だけを handler に渡す
//   - 手の中の誤りは 500 にして中身を返さない（warn に残す）
import { gateRoute } from '../../owner-gate.mjs';
import { HUMAN_ROUTES, TALK_ROUTES, SYSTEM_ROUTES } from './manifest.mjs';
import { viewerOf, rosterOf, scopeOf } from './lib/guard.mjs';
import { fail, NOT_IMPLEMENTED } from './lib/reply.mjs';

export const PLUGIN_ID = 'aioffice.tasks';
export const NOT_READY = Object.freeze({ status: 503, body: { ok: false, error: 'not_ready', reason: 'the worker is not set up yet' } });
const INTERNAL = Object.freeze({ status: 500, body: { ok: false, error: 'internal', reason: 'something went wrong' } });

const KIND_OF = new Map([
  ...HUMAN_ROUTES.map(r => [r.routeKey, 'human']),
  ...TALK_ROUTES.map(r => [r.routeKey, 'talk']),
  ...SYSTEM_ROUTES.map(r => [r.routeKey, 'system']),
]);
export const routeKindOf = routeKey => KIND_OF.get(routeKey) ?? null;

// 仲立ちの口（スマホアプリ）は HTTP では受けない。HTTP の呼び手は mobile の plugin だと確かめられず、人を名乗る口にしないため。
// 本物の口は plugin 同士の出来事（bridge.mjs・本体が出し手の plugin の id を名前と actor に付ける）。HTTP の /v1/bridge は断るだけ
export const BRIDGE_HTTP_REFUSED = Object.freeze({ status: 403, body: { ok: false, error: 'forbidden', reason: 'bridge_by_plugin_event_only' } });
export function registerBridge(router) { router.system('bridge', async () => BRIDGE_HTTP_REFUSED); }
export { NOT_IMPLEMENTED };

// 仲立ちの口が人の口の中身を通る時に使ってよい口（仕様 47 の iPhone でできる操作の分だけ）。ほかの口は名乗りでは通さない
export const BRIDGE_ROUTE_KEYS = Object.freeze(['me', 'projects', 'today', 'items', 'labels', 'comments', 'history', 'archived', 'item', 'item-create', 'item-patch', 'comment-create']);

// registrars: [(router, deps) => void, ...]。返す物: onApiRequest(input)
export function createApi(deps, registrars) {
  const handlers = new Map();
  const add = kind => (routeKey, fn) => {
    if (KIND_OF.get(routeKey) !== kind) throw new Error(`tasks worker: ${routeKey} is not a ${kind} route`);
    if (handlers.has(routeKey)) throw new Error(`tasks worker: ${routeKey} is registered twice`);
    if (typeof fn !== 'function') throw new Error(`tasks worker: ${routeKey} needs a function`);
    handlers.set(routeKey, fn);
  };
  const router = Object.freeze({ human: add('human'), talk: add('talk'), system: add('system') });
  for (const r of registrars) r(router, deps);
  const missing = [...KIND_OF.keys()].filter(k => !handlers.has(k));
  if (missing.length) throw new Error(`tasks worker: routes without a handler: ${missing.join(', ')}`);

  // 仲立ちの口（bridge.mjs）から: 人の口と同じ中身を、mobile の plugin が持つ結びつけの人の userId で通す。
  // 人は bridge.mjs が出来事の出し手（mobile の plugin）を確かめた後に渡す userId だけ。scopeOf は人の口と同じ 1 つの条件
  async function runAs(userId, companyId, routeKey, { params = {}, query = {}, body = null } = {}) {
    if (!BRIDGE_ROUTE_KEYS.includes(routeKey)) return { status: 403, body: { ok: false, error: 'forbidden', reason: 'unknown_action' } };
    const fn = handlers.get(routeKey);
    const v = viewerOf({ actorType: 'user', actorId: String(userId ?? ''), userId });
    if (!v.ok) return fail(v);
    const cfg = (await Promise.resolve().then(() => deps.cfgOf(companyId)).catch(() => ({}))) || {};
    const roster = rosterOf(cfg);
    const scope = scopeOf(v.userId, roster);
    const input = { routeKey, method: 'BRIDGE', path: '', params, query, body, actor: { actorType: 'user', actorId: v.userId, userId: v.userId }, companyId, headers: {} };
    try { return await fn({ input, cfg, roster, viewer: v, scope, via: 'bridge' }, deps); }
    catch (e) {
      try { deps.warn?.('tasks: a bridge call failed', { routeKey, error: String(e?.message || e).slice(0, 300) }); } catch { /* 残せなくても止めない */ }
      return INTERNAL;
    }
  }

  async function onApiRequest(input) {
    try {
      const g = await gateRoute(PLUGIN_ID, input, deps.cfgOf);
      if (g.deny) return g.deny;
      const kind = KIND_OF.get(input.routeKey);
      const fn = handlers.get(input.routeKey);
      if (!kind || !fn) return { status: 404, body: { ok: false, error: 'not_found', reason: 'unknown route' } };
      if (kind === 'human') {
        const v = viewerOf(input.actor);
        if (!v.ok) return fail(v);
        const cfg = (await Promise.resolve().then(() => deps.cfgOf(input.companyId)).catch(() => ({}))) || {};
        const roster = rosterOf(cfg);
        const scope = scopeOf(v.userId, roster);
        return await fn({ input, cfg, roster, viewer: v, scope }, deps);
      }
      const cfg = (await Promise.resolve().then(() => deps.cfgOf(input.companyId)).catch(() => ({}))) || {};
      return await fn({ input, cfg, roster: rosterOf(cfg) }, deps);
    } catch (e) {
      try { deps.warn?.('tasks: a route failed', { routeKey: input?.routeKey, error: String(e?.message || e).slice(0, 300) }); } catch { /* 残せなくても止めない */ }
      return INTERNAL;
    }
  }
  // 入口は HTTP の口（onApiRequest）。仲立ちの口は runAs を同じ関数に付けて渡す（HTTP からは呼べない）
  onApiRequest.runAs = runAs;
  return onApiRequest;
}
