// 毎回効かせるルール（timing: always）を、担当の指示書（AGENTS.md）の目印の間に写す。
// 形は判断の書き方（case-format.mjs の syncCaseFormat）と同じ: 目印の間だけを書き換え、目印の外には触らない。同じ中身の担当には書かない。
// on-demand のルールは skill のファイルのまま置き、節には「要る時は会社の業務ルールを読む」の一行だけを入れる。
import { upsertSection, isAiAgent, CASE_MARK } from '../case-format.mjs';
import { appliesTo, sha256 } from './rule-file.mjs';

export const RULES_SKILL_KEY = 'business-rules';
// 判断の書き方の節の後ろ（図書室の決まり・決定の節の前）に入れる
export const RULES_MARK = Object.freeze({ begin: '<!-- business-rules:begin -->', end: '<!-- business-rules:end -->', before: CASE_MARK.before });

const TEXT = {
  ja: { head: '## 会社の業務ルール（毎回守る）', none: '（毎回守るルールは今はありません）', onDemand: `ほかの業務ルールは、要る時に会社の skill「${RULES_SKILL_KEY}」の rules/ の下を読む。この節は人が承認した版から写したもので、担当が書き換えても照合が戻す。` },
  en: { head: '## Company business rules (always apply)', none: '(No always-apply rules right now.)', onDemand: `Read the other business rules under rules/ in the company skill "${RULES_SKILL_KEY}" when you need them. This section is copied from the approved version; edits by agents are reverted.` },
};

// rules: [{ path, meta, body }]。この担当に効く always のルールを path の順で並べた節（目印つき）
export function rulesBlock(rules, agentId, lang = 'ja') {
  const t = TEXT[lang === 'en' ? 'en' : 'ja'];
  const mine = rules.filter(r => r.meta.timing === 'always' && appliesTo(r.meta, agentId)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const parts = mine.length ? mine.map(r => `### ${r.meta.title}\n\n${r.body.trim()}`) : [t.none];
  return `${RULES_MARK.begin}\n${t.head}\n\n${parts.join('\n\n')}\n\n${t.onDemand}\n${RULES_MARK.end}`;
}

// 指示書から目印の間（目印を含む）を取り出す。無い・壊れている時は null
export function extractRulesSection(text) {
  if (text == null) return null;
  const re = m => new RegExp(`^${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'gm');
  const bs = [...text.matchAll(re(RULES_MARK.begin))].map(m => m.index), es = [...text.matchAll(re(RULES_MARK.end))].map(m => m.index);
  if (bs.length !== 1 || es.length !== 1 || es[0] < bs[0]) return null;
  return text.slice(bs[0], es[0] + RULES_MARK.end.length);
}
export const sectionHash = text => sha256(extractRulesSection(text));
export const upsertRules = (cur, block) => upsertSection(cur, block, RULES_MARK);

// 本体の API で会社の AI の担当の節を揃える。pc: launcher/lib/paperclip.mjs の口（agents・instructionsFile・putInstructionsFile）
// 返り値は op ごとの数（insert・replace・same・no-agents-md・broken-marks・failed）。1 人の失敗はほかの担当を止めない
export async function syncBusinessRules(pc, { companyId, rules, lang = 'ja', log = () => {} }) {
  const out = { insert: 0, replace: 0, same: 0, 'no-agents-md': 0, 'broken-marks': 0, failed: 0 };
  const list = j => (Array.isArray(j) ? j : j?.items || []);
  for (const a of list(await pc.agents(companyId)).filter(isAiAgent)) {
    let cur;
    try { cur = (await pc.instructionsFile(a.id))?.content ?? null; } catch (e) { if (e.status === 404) cur = null; else { out.failed++; log(`aioffice: business-rules read failed for an agent: ${e.status || e.message}`); continue; } }
    if (cur == null) { out['no-agents-md']++; continue; }
    const next = upsertRules(cur, rulesBlock(rules, a.id, lang));
    if (next == null) { out['broken-marks']++; continue; }
    if (next === cur) { out.same++; continue; }
    try { await pc.putInstructionsFile(a.id, next, cur); } catch (e) { out.failed++; log(`aioffice: business-rules write failed for an agent: ${e.status || e.message}`); continue; }
    out[extractRulesSection(cur) ? 'replace' : 'insert']++;
  }
  return out;
}
