import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import manifest from '../plugins/mobile/src/manifest.mjs';

test('標準版のモバイルは設定未取得なら全APIを拒否する', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'standard-mobile-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const worker = join(dir,'worker.mjs');
  const output = await build({
    entryPoints: [fileURLToPath(new URL('../plugins/mobile/src/worker.mjs',import.meta.url))],
    platform:'node', format:'esm', bundle:true, write:false, define:{ AIOFFICE_STANDARD:'true' }
  });
  await writeFile(worker, output.outputFiles[0].contents);
  const plugin = (await import(pathToFileURL(worker))).default;
  assert.ok(manifest.apiRoutes.length);
  for (const {routeKey} of manifest.apiRoutes) {
    const result = await plugin.definition.onApiRequest({companyId:'demo',routeKey,actor:{type:'user',userId:'visitor'}});
    assert.equal(result.status,403,routeKey);
  }
});
