// with-android-release-signing の書き換え: release を upload の鍵で署名し、鍵が無い release の build を止める
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { apply } = require('../apps/mobile/plugins/with-android-release-signing.js');

const GRADLE = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            signingConfig signingConfigs.debug
            minifyEnabled false
        }
    }
}
`;

test('release は release の署名に変わり、debug は debug のまま', () => {
  const o = apply(GRADLE);
  assert.match(o, /release \{ \/\/ with-android-release-signing[\s\S]*?findProperty\('AIOFFICE_UPLOAD_STORE_FILE'\)/);
  assert.match(o, /buildTypes[\s\S]*release \{\s*signingConfig signingConfigs\.release/);
  assert.match(o, /debug \{\s*signingConfig signingConfigs\.debug/);
  assert.match(o, /throw new GradleException/);
});

test('二度当てても変わらない', () => {
  const o = apply(GRADLE);
  assert.equal(apply(o), o);
});

test('雛形の形が変わって当てられない時は止める（黙って抜けない）', () => {
  assert.throws(() => apply('android { }'), /signingConfigs\.debug/);
  assert.throws(() => apply(GRADLE.replace(/release \{\s*signingConfig signingConfigs\.debug/, 'release {')), /buildTypes\.release/);
});

test('android-local-publish.sh: 本体を { } で囲み、流している最中の編集で読み取りがずれない', () => {
  const s = readFileSync(new URL('../apps/mobile/scripts/android-local-publish.sh', import.meta.url), 'utf8');
  assert.match(s, /set -euo pipefail\n(#[^\n]*\n)*\{\n/);
  assert.match(s, /\nexit\n\}\n$/);
});

test('android-local-publish.sh: google-services.json の後始末と前の回の残りの削除は、どの照らしよりも先にある', () => {
  const s = readFileSync(new URL('../apps/mobile/scripts/android-local-publish.sh', import.meta.url), 'utf8');
  const cleanup = s.indexOf(`trap 'rm -f "$GSERV"' EXIT\nrm -f "$GSERV"`);
  assert.ok(cleanup > 0, '後始末と削除の 2 行がある');
  for (const check of ['知らない引数です', '$v がありません。upload の鍵', 'Android SDK がありません']) {
    assert.ok(s.indexOf(check) > cleanup, `${check} の照らしより前に後始末がある`);
  }
});
