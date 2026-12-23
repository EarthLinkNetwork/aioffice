import { stripBriefAll } from './library-brief-mark.mjs';

export const ROUTINE_ORIGIN = 'routine_execution';
const EXTERNAL_TEXT = /\b[0-9a-f]{16}\b|差出人\s*[:：]|message[\s-]*id/i;
// 外から来た依頼の印がある課題か（routine の子を定期の仕事から外す）
// 一覧の本文は 1200 字で切られる（descriptionTruncated）ので、終わりの印の無い添え書きも、始まりの印から後を読まない
const ownText = d => stripBriefAll(String(d ?? '')).split(/^## 図書室から|<!-- library-brief:begin/m)[0];
export const externalOrigin = (issue, label = '要対応') => (Array.isArray(issue?.labels) && issue.labels.some(l => l?.name === label))
  || EXTERNAL_TEXT.test(ownText(issue?.description));
export const BRIEF_TITLE = /^今日の秘書 \d{4}-\d{2}-\d{2}$/;
// 親をたどる段の数（routine の回 → 子 → 孫 まで。それより深い課題は定期の仕事に数えない）
export const PARENT_DEPTH = 3;

// 課題そのものの印だけで分かる定期の仕事か（親は見ない）。secretaryIds: 秘書の担当の id
export function isRoutineSelf(issue, secretaryIds = new Set()) {
  if (!issue || typeof issue !== 'object') return false;
  if (issue.originKind === ROUTINE_ORIGIN) return true;
  return BRIEF_TITLE.test(String(issue.title ?? '').trim()) && !!issue.assigneeAgentId && secretaryIds.has(issue.assigneeAgentId);
}

// 外から来た依頼の子を作る routine（見回り・受信箱の整理）の回の題。外の印で子を外すのは、この routine の子だけ
export const INTAKE_ROUTINE_TITLE = /の見回り|受信箱の整理/;

// 親をたどって定期の仕事かを決める。parentOf(id): 親の課題（読めない時は undefined・無い時は null）を返す関数（同期）。
// 返り値: true（定期の仕事）・false（違う）・null（途中の親が読めず決められない）
export function isAiRoutine(issue, { secretaryIds = new Set(), parentOf = () => null, depth = PARENT_DEPTH, intakeTitles, externalLabel, dailyTitle } = {}) {
  let cur = issue;
  const below = []; // routine の回より下の段（この課題と途中の親）
  for (let k = 0; k <= depth; k++) {
    if (isRoutineSelf(cur, secretaryIds) || (dailyTitle && secretaryIds.has(cur.assigneeAgentId) && cur.title?.startsWith(dailyTitle + " ") && /^\d{4}-\d{2}-\d{2}$/.test(cur.title.slice(dailyTitle.length+1)))) {
      // 見回り・受信箱の整理の routine の子で、下の段に外から来た依頼の印があれば、外の作業（定期の仕事でない）
      if (cur.originKind === ROUTINE_ORIGIN && (intakeTitles ? intakeTitles.some(word => cur.title?.includes(word)) : INTAKE_ROUTINE_TITLE.test(String(cur.title ?? ''))) && below.some(x => externalOrigin(x, externalLabel))) return false;
      return true;
    }
    below.push(cur);
    const pid = cur?.parentId;
    if (!pid) return false;
    const p = parentOf(pid);
    if (p === undefined) return null;
    if (!p) return false;
    cur = p;
  }
  return false;
}

// 親の id を全部集める（呼び手が先に読むため）。known: 手元にある課題の Map（id → 課題）
export function missingParents(issue, known, depth = PARENT_DEPTH) {
  const out = [];
  let cur = issue;
  for (let k = 0; k < depth && cur?.parentId; k++) {
    const p = known.get(cur.parentId);
    if (!p) { out.push(cur.parentId); break; }
    cur = p;
  }
  return out;
}
