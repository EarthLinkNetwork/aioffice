import type { Me } from './client';
import { devicePattern } from './bind-link.ts';
import type { Pkce } from './pkce';

type Response = { status: number; body: any };
export type PendingPair = {
  company: string;
  comparison: string;
  expiresAt: string;
  check(): Promise<Me | null>;
};
type PairDeps = {
  post(body: Record<string, string>, signal: AbortSignal): Promise<Response>;
  pkce(): Promise<Pkce>;
  occupied(): Promise<string | null>;
  save(value: string, signal: AbortSignal): Promise<boolean>;
  timeout: number;
};

const expired = '接続を確認できませんでした。パソコンで新しいQRコードを表示してください。';
const valid = (s: unknown): s is string => typeof s === 'string' && !!s.trim();

export async function pairDevice(
  deps: PairDeps,
  deviceCode: string,
  signal: AbortSignal,
): Promise<PendingPair> {
  if (!devicePattern.test(deviceCode) || (await deps.occupied())) throw Error(expired);
  async function request(data: Record<string, string>) {
    if (signal.aborted) throw Error(expired);
    const c = new AbortController();
    const stop = () => c.abort();
    signal.addEventListener('abort', stop);
    const timer = setTimeout(stop, deps.timeout);
    try {
      const response = await deps.post(data, c.signal);
      if (c.signal.aborted) throw Error(expired);
      return response;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  }
  const { verifier, challenge } = await deps.pkce();
  const start = await request({ deviceCode, challenge });
  const { bindingId, projectId, company, comparison, expiresAt } = start.body ?? {};
  if (
    start.status !== 201 ||
    !valid(bindingId) ||
    !valid(projectId) ||
    !valid(company) ||
    !valid(comparison) ||
    !/^\d{6}$/.test(comparison) ||
    !valid(expiresAt) ||
    !(Date.parse(expiresAt) > Date.now())
  )
    throw Error(expired);
  let available = true;
  return {
    company,
    comparison,
    expiresAt,
    async check() {
      if (!available || Date.now() >= Date.parse(expiresAt)) throw Error(expired);
      available = false;
      const r = await request({ projectId, bindingId, verifier });
      if (r.status === 202) {
        available = true;
        return null;
      }
      const { token, me } = r.body ?? {};
      if (
        r.status !== 200 ||
        !valid(token) ||
        !valid(me?.email) ||
        me.provider !== 'QR' ||
        signal.aborted ||
        !(await deps.save(token, signal))
      )
        throw Error(expired);
      return { email: me.email, provider: me.provider, ...(valid(me.sub) ? { sub: me.sub } : {}) };
    },
  };
}
