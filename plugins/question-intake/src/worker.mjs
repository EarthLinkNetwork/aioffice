// 質問の受け口の worker。中身は lib.mjs（通信は deps で渡す）。設計: docs/design/2026-12-01-question-intake.md
import { definePlugin, runWorker } from '@paperclipai/plugin-sdk';
import { gateRoute } from '../../owner-gate.mjs';
import { NS, postQuestion, getStatus, closeQuestion } from './lib.mjs';

let D = null;
// 同じ会社×同じ id の受け付けを重ねない（重なった 2 回目は busy で返し、送り元が少し待って出し直す）
const busy = new Set();

const plugin = definePlugin({
  async setup(ctx) {
    D = {
      ctx,
      now: () => new Date().toISOString(),
      cfgOf: async companyId => (await ctx.config.get(companyId).catch(() => ({}))) || {},
      store: {
        get: async (companyId, key) => (await ctx.state.get({ scopeKind: 'company', scopeId: companyId, namespace: NS, stateKey: key })) ?? null,
        set: (companyId, key, v) => ctx.state.set({ scopeKind: 'company', scopeId: companyId, namespace: NS, stateKey: key }, v),
      },
    };
  },
  async onApiRequest(input) {
    if (!D) return { status: 503, body: { error: 'not ready' } };
    const g = await gateRoute('aioffice.question-intake', input, D.cfgOf);
    if (g.deny) return g.deny;
    const body = input.body && typeof input.body === 'object' ? input.body : {};
    // 外から直接叩かれる口なので、本体側のエラーを素通しせず 502 ＋ 切り詰めた detail で返す（library・notify・rules と同じ規約）
    try {
      if (input.routeKey === 'post') {
        const lock = `${input.companyId}|${String(body.id ?? '')}`;
        if (busy.has(lock)) return { status: 409, body: { error: 'busy' } };
        busy.add(lock);
        try { return await postQuestion(D, input.companyId, body); } finally { busy.delete(lock); }
      }
      if (input.routeKey === 'status') return await getStatus(D, input.companyId, String(input.query?.id ?? ''));
      if (input.routeKey === 'close') return await closeQuestion(D, input.companyId, body);
      return { status: 404, body: { error: 'unknown route' } };
    } catch (e) {
      return { status: 502, body: { error: 'question_intake_failed', detail: String(e?.message || e).slice(0, 200) } };
    }
  },
  async onValidateConfig(config) {
    const c = config && typeof config === 'object' ? config : {};
    if (c.addresseeUserId != null && typeof c.addresseeUserId !== 'string') return { ok: false, errors: ['addresseeUserId: a userId string'] };
    return { ok: true };
  },
  async onHealth() {
    return { status: D ? 'ok' : 'error', message: D ? 'question intake ready' : 'not set up' };
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
