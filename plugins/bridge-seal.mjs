// plugin 同士の出来事で人の中身を渡す時の封（mobile の plugin と tasks の plugin の仲立ちの口が使う）。
// 本体の出来事は、その名前を購読したどの plugin にも届く。中身（人の予定とタスク）を、頼んだ plugin だけが読める形にする:
// - 頼む側は、呼ぶたびに作った x25519 の公開鍵を頼みに載せる（秘密の鍵は頼む側の process の中だけ・保存しない）
// - 答える側は、その鍵と使い捨ての鍵で共有の鍵を作り（HKDF・頼みの id を混ぜる）、AES-256-GCM で封をする
// 出し手の確かめ（本体が付けた plugin の id）は呼び手が別に行う。ここは中身を読めなくするだけ。
import { generateKeyPairSync, createPublicKey, diffieHellman, hkdfSync, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

const INFO = 'aioffice-bridge-seal-v1';
const der = key => key.export({ type: 'spki', format: 'der' }).toString('base64');
const keyOf = (secret, requestId) => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), Buffer.from(`${INFO}|${requestId}`, 'utf8'), 32));
const PUB_RE = /^[A-Za-z0-9+/=]{40,200}$/;
export const isSealKey = v => typeof v === 'string' && PUB_RE.test(v);

// 頼む側: 鍵の組を作る。pub は頼みに載せる。open(sealed, requestId) は封を開けて中身を返す（開けない時は null）
export function newOpener() {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return {
    pub: der(publicKey),
    open(sealed, requestId) {
      try {
        if (!sealed || typeof sealed !== 'object') return null;
        const peer = createPublicKey({ key: Buffer.from(String(sealed.epk), 'base64'), format: 'der', type: 'spki' });
        const key = keyOf(diffieHellman({ privateKey, publicKey: peer }), String(requestId));
        const d = createDecipheriv('aes-256-gcm', key, Buffer.from(String(sealed.iv), 'base64'), { authTagLength: 16 });
        d.setAuthTag(Buffer.from(String(sealed.tag), 'base64'));
        const text = Buffer.concat([d.update(Buffer.from(String(sealed.data), 'base64')), d.final()]).toString('utf8');
        return JSON.parse(text);
      } catch { return null; }
    },
  };
}

// 答える側: 頼みの公開鍵で封をする。鍵の形が違う時は例外（呼び手は答えを出さない）
export function seal(pub, requestId, value) {
  if (!isSealKey(pub)) throw new Error('bad seal key');
  const peer = createPublicKey({ key: Buffer.from(pub, 'base64'), format: 'der', type: 'spki' });
  if (peer.asymmetricKeyType !== 'x25519') throw new Error('bad seal key');
  const eph = generateKeyPairSync('x25519');
  const key = keyOf(diffieHellman({ privateKey: eph.privateKey, publicKey: peer }), String(requestId));
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return { epk: der(eph.publicKey), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
