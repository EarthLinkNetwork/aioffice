// 条件1（設計 §2 台帳保守規則 line 37 / §3 規則2）の機械強制ガード。
// 「secrets.read-ref か http.outbound を新たに使う plugin は §2 の台帳に行が要る」を、
// 実際の manifest の capabilities 配列を parse して検査する（コメントの言及ではなく宣言で判定）。
// 新しい plugin がこれらの capability を足したのに下の EXPECTED（= 台帳 §2 の該当行）を更新していないと落ちる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);

// 台帳 §2 で secret_ref / read-ref / outbound を持つと記載済みの plugin（行番号つき）。
// mobile=#1(notifyKey)/#3(hostHeaders), notify=#4(Slack webhook), watch=#7(見回り先の鍵)。
const LEDGER_SECRET_PLUGINS = new Set(['mobile', 'notify', 'watch']);
// §3 で「secret_ref も outbound も持たない」と保証している plugin（反対側の固定）。
const LEDGER_NO_SECRET_PLUGINS = ['ai-company', 'library'];

async function capsOf(plugin) {
  const url = new URL(`plugins/${plugin}/src/manifest.mjs`, root);
  const m = await import(url.href);
  const man = m.default ?? m.manifest ?? Object.values(m).find((v) => v && Array.isArray(v.capabilities));
  assert.ok(man && Array.isArray(man.capabilities), `${plugin}: manifest に capabilities 配列が無い`);
  return man.capabilities;
}

function pluginDirs() {
  const base = fileURLToPath(new URL('plugins', root));
  return readdirSync(base).filter((name) => {
    try {
      return statSync(fileURLToPath(new URL(`plugins/${name}/src/manifest.mjs`, root))).isFile();
    } catch {
      return false;
    }
  });
}

test('条件1: secrets.read-ref / http.outbound を宣言する plugin の集合が台帳 §2 と一致（新規 secret_ref 検出）', async () => {
  const dirs = pluginDirs();
  assert.ok(dirs.length >= 10, `plugin が十分に見つからない（${dirs.length} 件）= 検査が空振りしていないか`);
  const declaring = new Set();
  for (const p of dirs) {
    const caps = await capsOf(p);
    if (caps.includes('secrets.read-ref') || caps.includes('http.outbound')) declaring.add(p);
  }
  // 台帳に無い plugin がこれらを宣言していたら落ちる（= 台帳更新を強制）
  const undocumented = [...declaring].filter((p) => !LEDGER_SECRET_PLUGINS.has(p));
  assert.deepEqual(undocumented, [], `台帳 §2 に行が無いのに secret_ref/outbound を宣言する plugin: ${undocumented.join(', ')} — 設計 §2 の表に行を足すこと`);
  // 逆に、台帳にあるのに宣言が消えた場合も台帳の見直しが要る
  const missing = [...LEDGER_SECRET_PLUGINS].filter((p) => !declaring.has(p));
  assert.deepEqual(missing, [], `台帳 §2 にあるが capability 宣言が無い plugin: ${missing.join(', ')} — 台帳の行を見直すこと`);
});

test('条件1（裏）: §3 で「持たない」と保証した plugin は read-ref も outbound も持たない', async () => {
  for (const p of LEDGER_NO_SECRET_PLUGINS) {
    const caps = await capsOf(p);
    assert.equal(caps.includes('secrets.read-ref'), false, `${p} は secrets.read-ref を持たない（§3）`);
    assert.equal(caps.includes('http.outbound'), false, `${p} は http.outbound を持たない（§3）`);
  }
});
