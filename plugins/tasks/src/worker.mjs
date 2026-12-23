// 予定とタスクの worker。口の約束は開発元の記録 docs/design/2026-12-18-tasks-api.md（4.1 の形）。
// 振り分けと人の決め方は dispatch.mjs、SQL は store.mjs、人の口は routes-human.mjs、秘書の口は routes-agent.mjs、
// 見張りの口は tick.mjs、AI の手伝いは assist.mjs。
import { definePlugin, runWorker } from '@paperclipai/plugin-sdk';
import { createHash, randomUUID } from 'node:crypto';
import { sidebarData } from '../../sidebar-gate.mjs';
import { rosterOf, scopeOf } from './lib/guard.mjs';
import { createStore } from './store.mjs';
import { createApi, registerBridge, NOT_READY } from './dispatch.mjs';
import { registerHumanRoutes } from './routes-human.mjs';
import { registerTalkRoutes } from './routes-agent.mjs';
import { registerTick } from './tick.mjs';
import { registerAssist } from './assist.mjs';
import { createBridge, BRIDGE_REQUEST_TYPE, BRIDGE_RESULT } from './bridge.mjs';

let api = null;

const plugin = definePlugin({
  async setup(ctx) {
    ctx.data.register('sidebar', sidebarData(ctx)); // 左メニューの行を会社ごとに隠す設定（sidebar-gate.mjs）
    const deps = {
      ctx,
      store: createStore(ctx.db),
      now: () => Date.now(),
      hash: s => createHash('sha256').update(String(s)).digest('hex'),
      newId: () => randomUUID().replace(/-/g, ''),
      cfgOf: async companyId => (await ctx.config.get(companyId).catch(() => ({}))) || {},
      rosterOf,
      scopeOf,
      warn: (msg, meta) => { try { ctx.logger?.warn?.(msg, meta); } catch { /* ログが出せなくても止めない */ } },
      info: (msg, meta) => { try { ctx.logger?.info?.(msg, meta); } catch { /* ログが出せなくても止めない */ } },
    };
    api = createApi(deps, [registerHumanRoutes, registerTalkRoutes, registerTick, registerAssist, registerBridge]);
    // 仲立ちの口（スマホアプリ・bridge.mjs）: mobile の plugin の出来事だけを受け、封をした答えを出来事で返す
    const bridge = createBridge({ runAs: api.runAs, store: deps.store, now: deps.now, hash: deps.hash });
    ctx.events.on(BRIDGE_REQUEST_TYPE, async e => {
      try {
        for (const payload of await bridge.handle(e)) await ctx.events.emit(BRIDGE_RESULT, e.companyId, payload);
      } catch (err) { deps.warn('tasks: bridge failed', { error: String(err?.message || err).slice(0, 200) }); }
    });
  },
  async onApiRequest(input) {
    if (!api) return NOT_READY;
    return api(input);
  },
  async onHealth() { return { status: api ? 'ok' : 'error', message: api ? 'tasks ready' : 'not set up' }; },
});

export default plugin;
runWorker(plugin, import.meta.url);
