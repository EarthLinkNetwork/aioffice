import { definePlugin, runWorker } from '@paperclipai/plugin-sdk';
import { register } from './jobs.mjs';
let handle;
const plugin = definePlugin({
  async setup(ctx) { handle = register(ctx); },
  async onApiRequest(input) {
    return handle ? handle(input) : {status:503,body:{error:'not_ready'}};
  }
});
export default plugin;
runWorker(plugin, import.meta.url);
