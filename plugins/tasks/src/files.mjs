// 添付の中身を 700KB ずつ送る・受ける時の形の確かめ。DB も通信も使わない。
// 切れの大きさと番号の決まりは lib/shape.mjs（checkFile・checkChunk）。ここは base64 の文字が bytes と合うかだけを見る。
import { LIMITS } from './lib/shape.mjs';

const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
// base64 の文字の長さから元の byte 数を出す（形が違えば null）
export function base64Bytes(body) {
  if (typeof body !== 'string' || !body.length || body.length % 4 !== 0 || !B64_RE.test(body)) return null;
  const pad = body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0;
  return (body.length / 4) * 3 - pad;
}
// 送られた切れ: { bytes, body }。bytes は決まりの大きさ（checkChunk が見る）、body はその bytes の base64
export function checkChunkBody({ bytes, body }) {
  if (!Number.isInteger(bytes) || bytes < 1 || bytes > LIMITS.chunkBytes) return { ok: false, status: 400, code: 'bad_input', field: 'bytes', reason: 'bytes must be 1 to 700000' };
  const n = base64Bytes(body);
  if (n == null) return { ok: false, status: 400, code: 'bad_input', field: 'body', reason: 'body must be base64' };
  if (n !== bytes) return { ok: false, status: 400, code: 'bad_input', field: 'body', reason: 'body does not match bytes' };
  return { ok: true };
}
// 添付の名前と MIME
export function checkFileMeta({ name, mime }) {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n || n.length > 255) return { ok: false, status: 400, code: 'bad_input', field: 'name', reason: 'a name up to 255 characters is needed' };
  if (mime != null && (typeof mime !== 'string' || mime.length > 200)) return { ok: false, status: 400, code: 'bad_input', field: 'mime', reason: 'the type is too long' };
  return { ok: true, value: { name: n, mime: typeof mime === 'string' ? mime : '' } };
}
