// worker が呼ぶ本体の口の権限を、manifest が全部申告しているか（2026-12-23: plugin.state.* の申告が無く、画面が誰にも開けなかった）
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import manifest from '../plugins/ai-company/src/manifest.mjs';
import { deniedText } from '../plugins/ai-company/src/menu.mjs';

const src = readFileSync(new URL('../plugins/ai-company/src/worker.mjs', import.meta.url), 'utf8');
const factory = readFileSync(new URL('./host-client-factory.js', import.meta.resolve('@paperclipai/plugin-sdk')), 'utf8');
const capOf = m => factory.match(new RegExp(`"${m.replaceAll('.', '\\.')}":\\s*(null|"([^"]+)")`));

test('worker が呼ぶ口の capability は全部 manifest にある', () => {
  const used = [...new Set([...src.matchAll(/\bctx\.((?:[a-z]+\.)+[a-zA-Z]+)\(/g)].map(m => m[1]))].filter(m => !/^(data|actions)\.register$/.test(m));
  assert.ok(used.includes('state.get') && used.includes('access.members.list'), used.join());
  for (const m of used) {
    const c = capOf(m);
    assert.ok(c, `SDK の表に ${m} が無い`);
    if (c[2]) assert.ok(manifest.capabilities.includes(c[2]), `${m} に要る ${c[2]} が manifest に無い`);
  }
});

test('不具合で開けない時に「member でない」と書かない', () => {
  assert.match(deniedText({ code: 'NOT_A_MEMBER' }), /member の時だけ/);
  assert.match(deniedText({ code: 'WORKER_ERROR', message: 'この会社は見られません（member ではありません）' }), /member の時だけ/);
  assert.match(deniedText({ code: 'NOT_LOGGED_IN' }), /ログイン/);
  const t = deniedText({ code: 'CAPABILITY_DENIED', message: 'missing required capability "plugin.state.read"' });
  assert.doesNotMatch(t, /member の時だけ/); assert.match(t, /plugin\.state\.read/);
});
