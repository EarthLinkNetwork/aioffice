import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const stub = fileURLToPath(new URL('./e2e/stubs/claude-quota-cli', import.meta.url));
function run(input, ...args) {
  return execFileSync(process.execPath, [stub, ...args], {
    input, encoding: 'utf8', env: { AIO_STUB_MODE: 'rejected' }, timeout: 10000,
  }).trim().split('\n').map(line => JSON.parse(line));
}
test('上限用の代役は本体の接続確認にだけ hello を返し、通常の課題は設定どおり失敗する', () => {
  const claude = run('Respond with hello.', '--print', '--output-format', 'stream-json');
  assert.equal(claude.at(-1).result, 'hello');
  const codex = run('Respond with hello.', 'exec', '--json', '-');
  assert.ok(codex.some(e => e.type === 'item.completed' && e.item.type === 'agent_message' && e.item.text === 'hello'));
  assert.throws(() => run('Task: Respond with hello.', '--print'), e => e.status === 1 && e.stdout.includes('rate_limit_event'));
});
