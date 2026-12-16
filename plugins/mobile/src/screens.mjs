// アプリの画面の口の仲立ち（仕様 docs/design/2026-11-29-mobile-plugin-screens.md の 2-1・2-5）。
// 会社の Paperclip の plugin（画面の出どころ）が出来事で出した画面の文書を、notify の画面の置き場に置き、
// アプリで押された画面の操作を、その画面を出した plugin にだけ出来事で渡し、その plugin が返した結果だけを notify に返す。
// 受け渡しは本体の出来事（events.emit / events.on・本体が `plugin.<plugin の id>.<名前>` と名前を付ける）で行う:
// - 出どころ → この plugin: `plugin.<出どころの id>.screens`（payload: { v: 1, doc }・doc が null なら画面を消す）
// - この plugin → 出どころ: `plugin.aioffice.mobile.screen-action`（payload: { v: 1, pluginKey, requestId, screen, actionId, params, input, rowVersion, userId }）
// - 出どころ → この plugin: `plugin.<出どころの id>.screen-action-result`（payload: { v: 1, requestId, result: { status, toast?, navigate?, replaceScreen?, fieldErrors?, conflict? } }）
// 画面の持ち主（pluginKey）は本体が付けた出来事の出し手の id で決める。文書の中に書かれた pluginKey は使わない（ほかの plugin を名乗れない）。
// 受け付ける出どころは、この plugin の会社ごとの設定（screens.sources）だけで決める。出来事の会社が設定の会社と合う時だけ置く。
// 業務ルールの画面（aioffice.rules）は定期の script（rules-sync.mjs）が置き、操作も rule-requests の箱で取るので、ここでは扱わない（取り合いにしない）。
// 通信しない部分（形の確かめ・置く文書の組み立て・操作と結果の照らし）は純関数。試験は test/mobile-screens.test.mjs。
import { createHash } from 'node:crypto';
import { sourceOfEvent } from './outside-questions.mjs';

export const SCREEN_EVENTS = { screens: 'screens', action: 'screen-action', result: 'screen-action-result' };
export const RULES_PLUGIN_KEY = 'aioffice.rules'; // rules-sync が置く・ここでは置かない・操作も取らない
export const SELF_PLUGIN_KEY = 'aioffice.mobile'; // この plugin 自身は画面の出どころにしない
export const DOC_MAX_BYTES = 300 * 1024; // notify の 1 文書の上限（仕様 2-2）
// 中核のタブの名前（アプリの public/apps/mobile/src/plugin-ui/doc.ts の RESERVED_TAB_LABELS と同じ並び）。似た名前のタブは置かない
export const RESERVED_TAB_LABELS = ['受信箱', '秘書', '号', '会社', '設定', 'その他'];
export const RESULT_STATUSES = new Set(['applied', 'pending', 'conflict', 'rejected', 'unavailable']);
const ID_MAX = 200;
const INPUT_MAX = 5000;
const PARAMS_MAX_BYTES = 5000; // params は文字・数・真偽の値だけ・合わせてこの大きさまで

const str = (v, n = 4000) => (typeof v === 'string' ? v : '').slice(0, n);
export const docHash = doc => createHash('sha256').update(JSON.stringify(doc)).digest('hex');
const bytesOf = v => Buffer.byteLength(JSON.stringify(v), 'utf8');

// 会社ごとの設定 screens.sources を { companyId: Set(plugin の id) } にする。形が違う所は捨てる（受け付けない側に倒す）
export function sourcesOf(config) {
  const raw = config?.screens?.sources;
  const out = new Map();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [companyId, ids] of Object.entries(raw)) {
    if (!Array.isArray(ids)) continue;
    const ok = ids.filter(id => typeof id === 'string' && id !== RULES_PLUGIN_KEY && id !== SELF_PLUGIN_KEY);
    if (ok.length) out.set(companyId, new Set(ok));
  }
  return out;
}

// タブの名前が中核の名前と同じか、2 文字以上の中核の名前を含む時は断る（「会社の設定」も断る・「番号表」は使える・doc.ts の reservedTab と同じ決まり）
export const reservedTab = label => {
  if (typeof label !== 'string') return false;
  const t = label.trim();
  return RESERVED_TAB_LABELS.some(r => t === r || (r.length >= 2 && t.includes(r)));
};

// 画面の出来事を置く文書にする。置けない時は { ok: false, reason }。
// reason: not-screens（別の出来事）・spoofed（種類と出し手が食い違う）・not-allowed（会社の設定に無い出どころ）・no-company・bad-doc・too-large・reserved-tab
export function screenPutOf(e, sources) {
  const pluginKey = sourceOfEvent(e, SCREEN_EVENTS.screens);
  if (!pluginKey) {
    const t = typeof e?.eventType === 'string' ? e.eventType : '';
    return { ok: false, reason: t.startsWith('plugin.') && t.endsWith(`.${SCREEN_EVENTS.screens}`) ? 'spoofed' : 'not-screens' };
  }
  const companyId = typeof e?.companyId === 'string' && e.companyId ? e.companyId : null;
  if (!companyId) return { ok: false, reason: 'no-company' };
  if (pluginKey === RULES_PLUGIN_KEY || pluginKey === SELF_PLUGIN_KEY || !sources.get(companyId)?.has(pluginKey)) return { ok: false, reason: 'not-allowed' };
  const p = e.payload;
  if (!p || typeof p !== 'object' || p.v !== 1 || !('doc' in p)) return { ok: false, reason: 'bad-doc' };
  if (p.doc === null) return { ok: true, op: 'delete', companyId, pluginKey };
  const doc = p.doc;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.screens)) return { ok: false, reason: 'bad-doc' };
  if (doc.tab != null && (typeof doc.tab !== 'object' || reservedTab(doc.tab.label))) return { ok: false, reason: 'reserved-tab' };
  const { pluginKey: _claimed, ...body } = doc; // 文書の中の自称は使わない
  if (bytesOf(body) > DOC_MAX_BYTES) return { ok: false, reason: 'too-large' };
  return { ok: true, op: 'put', companyId, pluginKey, doc: body, hash: docHash(body) };
}

// 同じ中身を何度も置かない。sent: { "<会社>\n<pluginKey>": hash }
export const sentKey = (companyId, pluginKey) => `${companyId}\n${pluginKey}`;
export function needsPut(put, sent) {
  const k = sentKey(put.companyId, put.pluginKey);
  return put.op === 'delete' ? k in sent : sent[k] !== put.hash;
}

// notify の操作の箱の行（kind=screen）を、宛先の plugin への出来事にする。渡せない行は { ok: false, reason }
// 行: { id, kind, pluginKey, companyId, screen, actionId, params, input, rowVersion, userId, docVersion }
// reason: not-screen・rules（rules-sync が取る）・bad-row・unknown-source（その会社の設定に無い plugin）
export function actionEventOf(row, sources) {
  if (row?.kind !== 'screen') return { ok: false, reason: 'not-screen' };
  if (row.pluginKey === RULES_PLUGIN_KEY) return { ok: false, reason: 'rules' };
  const okId = v => typeof v === 'string' && v.length > 0 && v.length <= ID_MAX;
  if (!okId(row.id) || !okId(row.pluginKey) || !okId(row.companyId) || !okId(row.screen) || !okId(row.actionId)) return { ok: false, reason: 'bad-row' };
  if (!sources.get(row.companyId)?.has(row.pluginKey)) return { ok: false, reason: 'unknown-source' };
  const params = row.params && typeof row.params === 'object' && !Array.isArray(row.params)
    ? Object.fromEntries(Object.entries(row.params).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v)))
    : {};
  if (bytesOf(params) > PARAMS_MAX_BYTES) return { ok: false, reason: 'bad-row' };
  const input = row.input && typeof row.input === 'object' && !Array.isArray(row.input)
    ? Object.fromEntries(Object.entries(row.input).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, v.slice(0, INPUT_MAX)]))
    : {};
  return {
    ok: true,
    companyId: row.companyId,
    pluginKey: row.pluginKey,
    event: SCREEN_EVENTS.action,
    payload: { v: 1, pluginKey: row.pluginKey, requestId: row.id, screen: row.screen, actionId: row.actionId, params, input, ...(row.rowVersion != null ? { rowVersion: str(String(row.rowVersion), ID_MAX) } : {}), userId: str(row.userId, ID_MAX) || null },
  };
}

// 宛先の plugin が返した結果を、notify に返す結果にする。pending: { requestId: pluginKey }（渡した操作の覚え）。
// 出し手（本体が付けた id）が渡した pluginKey と違う結果・覚えに無い requestId は捨てる（ほかの plugin の操作の結果を偽れない）
export function actionResultOf(e, pending) {
  const from = sourceOfEvent(e, SCREEN_EVENTS.result);
  if (!from) return { ok: false, reason: 'not-result' };
  const p = e.payload;
  const requestId = typeof p?.requestId === 'string' ? p.requestId : '';
  if (!p || p.v !== 1 || !requestId) return { ok: false, reason: 'bad-result' };
  if (!(requestId in pending)) return { ok: false, reason: 'unknown-request' };
  if (pending[requestId] !== from) return { ok: false, reason: 'spoofed' };
  const r = p.result && typeof p.result === 'object' ? p.result : {};
  const status = RESULT_STATUSES.has(r.status) ? r.status : 'unavailable';
  // 押した先・画面の置き換えは同じ pluginKey の画面だけ（仕様 2-5）。別の pluginKey を指す物は落とす
  const samePlugin = v => v && typeof v === 'object' && (v.pluginKey == null || v.pluginKey === from) ? { screen: str(v.screen, ID_MAX) } : undefined;
  const fieldErrors = r.fieldErrors && typeof r.fieldErrors === 'object' && !Array.isArray(r.fieldErrors)
    ? Object.fromEntries(Object.entries(r.fieldErrors).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, v.slice(0, 300)]))
    : undefined;
  const out = { status };
  if (typeof r.toast === 'string' && r.toast.trim()) out.toast = r.toast.trim().slice(0, 200);
  const nav = samePlugin(r.navigate); if (nav?.screen) out.navigate = nav;
  const rep = samePlugin(r.replaceScreen); if (rep?.screen) out.replaceScreen = rep;
  if (fieldErrors && Object.keys(fieldErrors).length) out.fieldErrors = fieldErrors;
  if (status === 'conflict') out.conflict = true;
  return { ok: true, requestId, pluginKey: from, result: out };
}
