import {test} from 'node:test';
import {mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

test('本体の内側に入った配布不可のSDKとネイティブ部品も残さない',t=>{
  const root=mkdtempSync(join(tmpdir(),'nested-deps-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const nested=join(root,'@paperclipai/server/node_modules');
  const targets=['@anthropic-ai/claude-agent-sdk','@anthropic-ai/claude-agent-sdk-linux-arm64','@cursor/sdk'];
  for(const name of targets){
    mkdirSync(join(nested,name),{recursive:true});
    writeFileSync(join(nested,name,'vendor.bin'),'fixture');
  }
  execFileSync(process.execPath,[fileURLToPath(new URL('../packages/aioffice/runtime/stubs/apply.mjs',import.meta.url)),root]);
  for(const name of targets) assert.equal(existsSync(join(nested,name,'vendor.bin')),false);
  assert.ok(existsSync(join(root,targets[0],'index.js')));
});
