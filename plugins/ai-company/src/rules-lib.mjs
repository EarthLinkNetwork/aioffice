// 「会社」の業務ルールの読み（読むだけ）。正本は会社の skill「business-rules」の rules/<種類>/<名前>.md と、本体の定期実行（routine）。
// 1 つの読めないルールで全部を消さず、その行だけに「読めない」と出す。
import { appliesTo, isRulePath, parseRule } from '../../../packages/aioffice/launcher/lib/business-rules/rule-format.mjs';

export const RULES_SKILL = 'business-rules';
const items = r => (Array.isArray(r) ? r : r?.items || []);
export const findRulesSkill = skills => items(skills).find(s => s.slug === RULES_SKILL || String(s.key || '').endsWith(`/${RULES_SKILL}`)) || null;
export const rulePaths = skill => (skill?.fileInventory || []).map(f => f.path).filter(isRulePath).sort();

export function ruleOf(path, content) {
  try { const { meta, body } = parseRule(content, path); return { path, title: meta.title, kind: meta.kind, always: meta.timing === 'always', agents: meta.agents, body }; }
  catch { return { path, title: path, broken: true }; }
}
// 誰に効くか。担当の一覧がまだ無い・もう居ない担当は、人数だけにする
export function whoText(rule, agents) {
  if (!rule.agents.length) return '全員';
  const names = (agents || []).filter(a => appliesTo(rule, a.id)).map(a => a.name);
  return names.length === rule.agents.length ? names.join('・') : `担当 ${rule.agents.length} 人`;
}
// 担当の名前。「担当なし」は割り当てが空の時だけ（一覧が読めない・見えない・もう居ない担当と分ける）
const runner = (id, agents) => (!id ? '担当なし' : agents === undefined ? '担当を確かめ中' : agents.find(a => a.id === id)?.name || '担当を確かめられない');
// 時刻の決まりが全部切ってある物は、routine が active でも動かない
const runs = r => r.status === 'active' && !(r.triggers?.length && r.triggers.every(t => t.enabled === false));
export function routineRows(routines, agents) {
  return items(routines).filter(r => r.status !== 'archived').map(r => ({ id: r.id, title: r.title, who: runner(r.assigneeAgentId, agents), on: runs(r), at: r.lastTriggeredAt || null }))
    .sort((a, b) => Number(b.on) - Number(a.on) || String(a.title).localeCompare(String(b.title), 'ja'));
}

const LANES = 5; // ルールのファイルを同時に読む数
async function eachLane(list, fn) {
  const out = new Array(list.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(LANES, list.length) }, async () => { while (next < list.length) { const i = next++; out[i] = await fn(list[i]); } }));
  return out;
}

// call(method, url) で会社の権限のまま読む。skill が無い会社は null（0 件と分ける）。1 つの失敗はその行だけに出す
export async function loadRules(call, companyId) {
  const co = `/api/companies/${encodeURIComponent(companyId)}`, skill = findRulesSkill(await call('GET', `${co}/skills`));
  if (!skill) return null;
  const rules = await eachLane(rulePaths(skill), async p => {
    try { return ruleOf(p, (await call('GET', `${co}/skills/${encodeURIComponent(skill.id)}/files?path=${encodeURIComponent(p)}`))?.content); }
    catch (e) { return e?.status === 404 ? null : { path: p, failed: true }; } // 404 は一覧の後に消えた物
  });
  return rules.filter(Boolean);
}
export const loadRoutines = async (call, companyId) => items(await call('GET', `/api/companies/${encodeURIComponent(companyId)}/routines`));
