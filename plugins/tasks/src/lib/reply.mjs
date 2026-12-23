// 口の答えの形（どの口も同じ形で返す）。DB も通信も使わない。
// 通った時: { status: 200, body: { ok: true, ...中身 } }
// 断る時: { status, body: { ok: false, error: code, reason, ...補い } }（lib の判定が返す { ok: false, status, code, reason, ... } をそのまま渡せる）
export const ok = (body = {}, status = 200) => ({ status, body: { ok: true, ...body } });
export function fail(d) {
  const { ok: _ok, status = 400, code = 'bad_input', reason = '', ...extra } = d || {};
  return { status, body: { ok: false, error: code, reason, ...extra } };
}
// 仲立ちの口（スマホアプリの写し）は呼び方が決まるまで作らない
export const NOT_IMPLEMENTED = Object.freeze({ status: 501, body: { ok: false, error: 'not_implemented', reason: 'this route is not built yet' } });
// 見えない物は、在るかどうかも返さない
export const NOT_FOUND = Object.freeze({ status: 404, body: { ok: false, error: 'not_found', reason: 'not found' } });
// 口の種類（worker.mjs が manifest の口の並びから引く）
export const ROUTE_KINDS = Object.freeze(['human', 'talk', 'system']);
