// 業務ルールの記録の plugin の worker。口は持ち主だけの 2 つ（store-get・store-set）。中身は store.mjs
import { gateRoute } from '../../owner-gate.mjs';
import { definePlugin, runWorker } from '@paperclipai/plugin-sdk';
import { handleStore, keyedSerial } from './store.mjs';

const errText = e => String(e?.message || e).slice(0, 200);
let C = null, D = null;
const plugin = definePlugin({
  async setup(ctx) {
    C = ctx;
    D = { state: ctx.state, serial: keyedSerial() };
  },
  async onApiRequest(input) {
    if (!C) return { status: 503, body: { error: 'not ready' } };
    const g = await gateRoute('aioffice.rules', input, c => C.config.get(c)); if (g.deny) return g.deny;
    try { return await handleStore(D, input); }
    catch (e) { return { status: 502, body: { error: 'rules_store_failed', detail: errText(e) } }; }
  },
  async onHealth() { return { status: 'ok' }; },
});
export default plugin;
runWorker(plugin, import.meta.url);
