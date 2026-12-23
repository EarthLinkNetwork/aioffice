// 本体の左メニューの行を、会社ごとの設定で隠す口（plugins/sidebar-gate.mjs）。既定は今までどおり出す
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { sidebarData, sidebarHidden } from '../plugins/sidebar-gate.mjs';
register('./fixtures/react-alias-hooks.mjs', import.meta.url);
const R = await import('./fixtures/mini-react.mjs');

const PLUGINS = { board: ['BoardSidebarLink', '../plugins/board/src/ui.mjs'], tasks: ['TasksSidebarLink', '../plugins/tasks/src/ui.mjs'], office: ['OfficeSidebarLink', '../plugins/office/src/ui.mjs'], mobile: ['AiOfficeSidebar', '../plugins/mobile/src/ui.mjs'] };

test('worker: 会社の設定が true の時だけ隠す。設定が無い会社は隠さない', async () => {
  const f = sidebarData({ config: { get: async id => ({ A: { hideSidebarLink: true }, B: { hideSidebarLink: 'true' } })[id] ?? null } });
  assert.deepEqual([await f({ companyId: 'A' }), await f({ companyId: 'B' }), await f({ companyId: 'C' })], [{ hidden: true }, { hidden: false }, { hidden: false }]);
  await assert.rejects(() => f({}), /companyId/);
});

test('画面の判定: 読めない時（口の無い前の版など）は出す・読んでいる間は出さない', () => {
  assert.equal(sidebarHidden({ loading: false, error: new Error('x'), data: null }), false);
  assert.equal(sidebarHidden({ loading: true, error: null, data: null }), true);
  assert.equal(sidebarHidden({ loading: false, error: null, data: { hidden: false } }), false);
});

test('行を持つ plugin は 4 つとも、設定の欄・worker の口・画面の行がそろっている', async () => {
  const prev = globalThis.fetch; globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => null });
  try {
    for (const [name, [exp, file]] of Object.entries(PLUGINS)) {
      const m = (await import(`../plugins/${name}/src/manifest.mjs`)).default;
      assert.equal(m.instanceConfigSchema.properties.hideSidebarLink.default, false, name);
      const ui = await import(file);
      const draw = q => {
        const asked = [];
        globalThis.__paperclipPluginBridge__ = { sdkUi: { useHostContext: () => ({ companyId: 'CO', companyPrefix: 'ACM' }), usePluginData: (key, p) => { asked.push([key, p.companyId]); return q; } } };
        const root = R.render(R.createElement(ui[exp], { context: { companyId: 'CO', companyPrefix: 'ACM' } }));
        const out = root.tree; root.update(null);
        assert.deepEqual(asked[0], ['sidebar', 'CO'], name);
        return out;
      };
      assert.ok(R.find(draw({ data: { hidden: false }, loading: false, error: null }), n => n.type === 'a'), `${name}: 既定は行が出る`);
      assert.ok(R.find(draw({ data: null, loading: false, error: new Error('no handler') }), n => n.type === 'a'), `${name}: 読めない時も行が出る`);
      assert.equal(draw({ data: { hidden: true }, loading: false, error: null }), null, `${name}: 設定で隠れる`);
    }
  } finally { globalThis.fetch = prev; delete globalThis.__paperclipPluginBridge__; }
});
