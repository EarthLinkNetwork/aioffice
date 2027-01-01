import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/container.yml', import.meta.url), 'utf8');
const step = workflow.slice(workflow.indexOf('          IMAGE=ghcr.io/'))
  .replace(/^          /gm, '').replaceAll('${{ github.actor }}', 'example');

// 配布の shell をそのまま動かす。通信・待機・認証はすべて置き換える。
const fixture = `
sleep() { echo "sleep $1" >> calls; }
docker() {
  echo "$1 $2 $3 $4" >> calls
  case "$1" in
    login) cat >/dev/null ;;
    tag|logout) return 0 ;;
    buildx)
      if [ "$SCENARIO" = early404 ] || { [ "$SCENARIO" = late404 ] && [ -f tried ]; }; then
        echo 'ERROR: failed to authorize: failed to fetch oauth token: 404 Not Found'
        return 1
      fi
      if [ -f tried ]; then
        case "$SCENARIO:$4" in
          common:*:1.0.0|arch:*:1.0.0-amd64) return 0 ;;
          read:*) echo 'unauthorized'; return 1 ;;
        esac
      fi
      echo "ERROR: $4: not found"; return 1 ;;
    push)
      if [ "$SCENARIO" = once ] && [ -f tried ]; then return 0; fi
      touch tried
      echo 'layer: Pushed'
      if [ "$SCENARIO" = auth ]; then echo 'denied'; else echo 'unknown blob'; fi
      return 1 ;;
    *) exit 2 ;;
  esac
}
`;

for (const [scenario, attempts] of Object.entries({once: 2, always: 3, auth: 1, common: 1, arch: 1, read: 1, early404: 0, late404: 1})) {
  test('配布中の失敗と版の保護 ' + scenario, t => {
    const cwd = mkdtempSync(join(tmpdir(), 'upload-test-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const r = spawnSync('bash', ['-e', '-c', fixture + step], {
      cwd, encoding: 'utf8', timeout: 30000,
      env: {PATH: process.env.PATH, TAG: 'ci-tested', VERSION: '1.0.0', ARCH: 'amd64', SCENARIO: scenario},
    });
    assert.equal(r.status, scenario === 'once' ? 0 : 1, r.stderr);
    const calls = readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n').map(s => s.trim());
    const image = 'ghcr.io/earthlinknetwork/aioffice';
    assert.deepEqual(calls.filter(s => s.startsWith('tag ')), [`tag ${image}:ci-tested ${image}:1.0.0-amd64`]);
    assert.deepEqual(calls.filter(s => s.startsWith('push ')), Array(attempts).fill(`push ${image}:1.0.0-amd64`));
    assert.equal(calls.filter(s => s.startsWith('sleep ')).length, ({auth: 0, early404: 0, always: 2})[scenario] ?? 1);
  });
}
