// タスクボードの worker。担当の名前と、「秘書に話す」の相手の状態だけを渡す（課題とラベルは画面が本体の /api から読む）。会社は本体が認可した params.companyId だけを使う
import { definePlugin, runWorker } from '@paperclipai/plugin-sdk';
import { sidebarData } from '../../sidebar-gate.mjs';
import { secretaryStateOf } from './ask-lib.mjs';

export function createHandlers(ctx) {
  return {
    sidebar: sidebarData(ctx),
    async agents(p) {
      const companyId = String(p?.companyId || '');
      if (!companyId) throw new Error('companyId is required');
      const list = await ctx.agents.list({ companyId });
      return list.map(a => ({ id: a.id, name: a.name, title: a.title ?? null }));
    },
    // 「秘書に話す」の相手: 会社の設定（secretaryAgentId）と担当の一覧から { state: 'ok'|'unset'|'missing'|'stopped', id, name }。
    // 設定や担当の一覧を読めない時は握りつぶさず throw する（画面は「読めなかった」と出して送らせない）。名前「秘書」で探す代わりの手は持たない
    async secretary(p) {
      const companyId = String(p?.companyId || '');
      if (!companyId) throw new Error('companyId is required');
      const cfg = await ctx.config.get(companyId);
      const configured = cfg && typeof cfg === 'object' ? cfg.secretaryAgentId : undefined;
      // 設定が無い会社は担当の一覧を読まずに unset を返す
      if (configured === undefined || configured === null || configured === '') return secretaryStateOf(configured, []);
      const word = k => (typeof cfg[k] === 'string' && cfg[k].trim() ? { [k]: cfg[k].trim() } : {});
      return { ...secretaryStateOf(configured, await ctx.agents.list({ companyId })), ...word('timeZone'), ...word('dailyTitle') };
    },
  };
}

const plugin = definePlugin({
  async setup(ctx) { for (const [key, fn] of Object.entries(createHandlers(ctx))) ctx.data.register(key, fn); },
  async onHealth() { return { status: 'ok' }; },
});
export default plugin;
runWorker(plugin, import.meta.url);
