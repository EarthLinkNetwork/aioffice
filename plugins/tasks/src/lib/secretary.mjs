// 秘書の口の判定。DB も通信も使わない。
// (1) 振り分け: 人の物として登録するか・担当に頼むか・聞くか  (2) 候補: 同じ言葉に 2 つ以上当たる時は変えずに聞く
// (3) 頼んだ人: 話の課題の種類ごとに口が決める（秘書が名乗る人は使わない）  (4) 秘書の口を通してよいか（条件を全部満たす時だけ）
// (5) 会話に書いてよい物: 会話は会社の member 全員が読めるので、共有の場では全員に見える物だけを題つきで返す
import { isUserId } from './guard.mjs';
import { fold } from './filter.mjs';

export const DEFAULT_BRIEF_TITLE = '今日の秘書';
const CLOSED = ['done', 'cancelled'];

// ── (1) 振り分け
const TO_TASKS = /登録し|タスクに|予定に(?:入れ|追加|登録)|覚えてお|メモして|リマインドして|\b(?:add (?:a |this )?(?:task|event)|remember (?:this|to)|put (?:it|this) on my (?:list|calendar))\b/i;
const TO_AGENT = /やってお|やっとい|調べて|担当に(?:頼|回|依頼|お願い|渡)|\b(?:look into|please do|ask (?:the |an )?agent)\b/i;
// 返す物: tasks（予定とタスクに入れる）・agent（今までどおり担当への課題にする）・ask（決めきれないので、作らずに聞く）・other（登録の頼みではない: 問い合わせなど）
export function routeUtterance(text) {
  const t = String(text ?? '').normalize('NFKC');
  const a = TO_TASKS.test(t); const b = TO_AGENT.test(t);
  if (a && b) return 'ask';
  if (a) return 'tasks';
  if (b) return 'agent';
  return /(?:して|お願い|頼む|頼みます|ください)[。.!！\s]*$/.test(t) ? 'ask' : 'other';
}

// ── (2) 候補。items は頼んだ人に見える物だけ（守りの条件を通った後の並び）を渡す
// 当たり方: 題が同じ 3・題の頭が同じ 2・言葉を全部含む 1。しまった物は includeArchived の時だけ
export function findItems(query, items, { limit = 8, includeArchived = false, kinds = null } = {}) {
  const q = fold(query);
  if (!q) return [];
  const words = q.split(' ').filter(Boolean);
  const out = [];
  for (const item of items || []) {
    if (!includeArchived && item.archivedAt) continue;
    if (kinds && !kinds.includes(item.kind)) continue;
    const title = fold(item.title);
    const score = title === q ? 3 : title.startsWith(q) ? 2 : words.every(w => title.includes(w)) ? 1 : 0;
    if (score) out.push({ item, score });
  }
  out.sort((a, b) => b.score - a.score || Number(a.item.status === 'done') - Number(b.item.status === 'done') || String(b.item.updatedAt ?? '').localeCompare(String(a.item.updatedAt ?? '')) || String(a.item.id).localeCompare(String(b.item.id)));
  return out.slice(0, limit);
}
// どれのことか。one = 1 つに決まった・many = 2 つ以上当たった（変えずに「どれですか」と聞く）・none = 当たらない
// 題が同じ物が 1 つだけなら、それに決める。ほかは、当たりが 1 つの時だけ決める
export function resolveItem(query, items, opts = {}) {
  const hits = findItems(query, items, opts);
  if (!hits.length) return { kind: 'none', candidates: [] };
  const exact = hits.filter(h => h.score === 3);
  if (exact.length === 1) return { kind: 'one', item: exact[0].item, candidates: [] };
  if (hits.length === 1) return { kind: 'one', item: hits[0].item, candidates: [] };
  return { kind: 'many', candidates: hits.map(h => h.item) };
}
// プロジェクトも同じ決まりで決める（名前で当てる）
export const resolveProject = (query, projects, opts = {}) => {
  const r = resolveItem(query, (projects || []).map(p => ({ ...p, title: p.name, kind: 'project' })), opts);
  return r.kind === 'one' ? { kind: 'one', project: projects.find(p => p.id === r.item.id), candidates: [] } : { kind: r.kind, candidates: r.candidates.map(c => projects.find(p => p.id === c.id)) };
};

// ── (3) 頼んだ人（話の課題の種類ごと）。表に無い課題は断る
// issue: 本体の課題（id・title・status・parentId・assigneeAgentId・originKind・createdByUserId・conversationAgentId）
// ctx: { secretaryAgentId, companyId, roster, briefTitle, systemTitlePrefixes }
// スマホアプリの会話の課題の出どころ（mobile の plugin が課題を作る時に付ける。public/plugins/mobile/src/chat.mjs の CHAT_ORIGIN_KIND と同じ値）
export const APP_TALK_ORIGIN = 'plugin:aioffice.mobile:chat';
const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 語りかけの課題の題（「<題> YYYY-MM-DD」だけ。頭が同じだけの題は語りかけとして扱わない）
export const briefTitleRe = (briefTitle = DEFAULT_BRIEF_TITLE) => new RegExp(`^${escapeRe(briefTitle || DEFAULT_BRIEF_TITLE)} (\\d{4}-\\d{2}-\\d{2})$`);
// その日の語りかけの課題の題。外の語りかけの見張り（会社の運用の script）も同じ決まり「<題> YYYY-MM-DD」で作るので、
// 同じ日の課題は、どちらが先に作っても同じ 1 つになる（見張りの側の決まりと同じかは、開発元の運用の試験が確かめる）
export const briefTitleFor = (briefTitle, day) => `${briefTitle || DEFAULT_BRIEF_TITLE} ${day}`;
// その日の語りかけの課題に当たるか: 題がちょうど同じ・担当が秘書・作り手がその人（秘書の口が頼んだ人を決める条件と同じ）・子でない・取りやめでない
export const briefFits = (i, { title, secretaryAgentId, userId }) => !!i && i.title === title && !!secretaryAgentId && i.assigneeAgentId === secretaryAgentId
  && i.createdByUserId === userId && i.status !== 'cancelled' && !i.parentId && !i.conversationAgentId;
// 当たる物のうち、いちばん早く作った物（同じ時刻は id の順）。外の見張りも、いちばん早く作った物を選ぶ
export function pickBriefIssue(issues, want) {
  const at = i => { const t = Date.parse(String(i.createdAt ?? '')); return Number.isFinite(t) ? t : Infinity; };
  return (issues || []).filter(i => briefFits(i, want)).sort((a, b) => at(a) - at(b) || String(a.id).localeCompare(String(b.id)))[0] ?? null;
}
const no = reason => ({ ok: false, reason });
export function requesterOf(issue, ctx) {
  if (!issue || !ctx?.secretaryAgentId) return no('no_secretary');
  if (String(issue.assigneeAgentId || '') !== String(ctx.secretaryAgentId)) return no('not_assigned_to_secretary');
  if (issue.parentId) return no('child_issue');
  const title = String(issue.title ?? '');
  const creator = isUserId(issue.createdByUserId) ? issue.createdByUserId : null;
  // 本体の会話の印のある課題は、どの種類の話でもない
  if (issue.conversationAgentId) return no('not_a_talk');
  // 定期の語りかけの課題: 名簿の、その会社の持ち主。課題の作り手もその人であること
  if (briefTitleRe(ctx.briefTitle).test(title)) {
    const owner = ctx.roster?.companyOwner?.(ctx.companyId) ?? null;
    if (!owner) return no('company_has_no_owner');
    return creator === owner ? { ok: true, userId: owner, source: 'brief' } : no('brief_creator_mismatch');
  }
  // 仕組み（定期の job）が作った印のある課題
  if ((ctx.systemTitlePrefixes || []).some(p => typeof p === 'string' && p && title.startsWith(p))) return no('system_issue');
  // スマホアプリの会話の課題: 結びつけの人が作り手として入っている物だけ（入っていない前の話は「新しい話で話してください」）
  if (issue.originKind === APP_TALK_ORIGIN) return creator ? { ok: true, userId: creator, source: 'app' } : no('app_talk_without_person');
  // PC の「秘書に話す」の課題: 出どころが manual で、人が作った物
  if (issue.originKind === 'manual' && creator) return { ok: true, userId: creator, source: 'pc' };
  return no('not_a_talk');
}

// ── (4) 秘書の口を通してよいか。1 つでも外れたら 403 で、理由のほかは何も返さない
// 口に届く値（actor・課題・コメントの一覧）だけで決める。今動いている run がその課題の物かは、本体が口の入口で確かめる（checkoutPolicy）
// comments: その課題のコメント（authorUserId・createdAt）
export function talkGate({ actor, issue, comments = [], ctx }) {
  const refuse = reason => ({ ok: false, status: 403, code: 'talk_refused', reason });
  if (!actor || actor.actorType !== 'agent' || !actor.agentId) return refuse('not_an_agent');
  if (!ctx?.secretaryAgentId || String(actor.agentId) !== String(ctx.secretaryAgentId)) return refuse('not_the_secretary');
  if (!actor.runId) return refuse('no_run');
  if (!issue) return refuse('no_issue');
  if (String(issue.assigneeAgentId || '') !== String(actor.agentId)) return refuse('not_assigned_to_secretary');
  if (CLOSED.includes(String(issue.status || ''))) return refuse('issue_closed');
  const who = requesterOf(issue, ctx);
  if (!who.ok) return refuse(who.reason);
  // いちばん新しい人のコメントの書き手が、頼んだ人と同じ（別の member がコメントして秘書を起こした回は断る）。人のコメントが無い回は作り手で足りる
  // 人のコメントは「書き手の userId が空でない物」全部（本体が userId の無い呼び出しに付ける board・local-board も含める。頼んだ人でないので断る）
  const human = comments.filter(c => c && typeof c.authorUserId === 'string' && c.authorUserId !== '').sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
  if (human.length && human[human.length - 1].authorUserId !== who.userId) return refuse('last_comment_by_another_person');
  return { ok: true, userId: who.userId, source: who.source };
}
// 見える人が増える操作（公開の相手を足す・AI の担当に渡す・公開中のプロジェクトへ移す）を秘書の口から受けてよいか。
// 仕組みが作る課題の全部に印が付いたと確かめた会社だけ（設定の talkMayShare）
export const talkMayGrowAudience = cfg => cfg?.talkMayShare === true;

// ── (5) 会話に書いてよい物
// memberIds: その会話の課題を読める人（会社の member の人）。null は「読めなかった」。audienceOf(projectId): そのプロジェクトが見える人の id の並び
// 共有の場（sharedTalk）では、member 全員に見える物だけを shown に入れ、ほかは件数だけ（hiddenCount）にする
// member の一覧が読めない時は、共有の場として扱い、だれに見えるかを確かめられないので何も題を出さない（閉じる側に倒す）
// alsoReadBy: 頼んだ人のほかにこの会話を読める人（返事に「この会話は ○○ さんも読めます」の 1 行を付ける材料）
export function talkLens({ requesterId, memberIds, sharedTalk = false, audienceOf }) {
  const unreadable = memberIds == null;
  const shared = sharedTalk === true || unreadable;
  const others = unreadable ? [] : [...new Set(memberIds)].filter(u => u !== requesterId);
  const projectOk = projectId => {
    if (!shared) return true;
    if (unreadable || typeof projectId !== 'string') return false;
    const a = audienceOf(projectId) || [];
    return others.every(u => a.includes(u));
  };
  return { shared, unreadable, others, projectOk };
}
export function forTalk(items, { requesterId, memberIds = [], sharedTalk = false, audienceOf }) {
  const lens = talkLens({ requesterId, memberIds, sharedTalk, audienceOf });
  const shown = (items || []).filter(i => lens.projectOk(i.projectId));
  return { shown, hiddenCount: (items || []).length - shown.length, alsoReadBy: lens.others, titlesAllowed: !lens.shared };
}

// 秘書の口の出口（どの口の答えもここを通る）。答えの中の物・プロジェクト・写す物・候補を、会話を読める全員に見える物だけにする。
// 決まり: projectId（文字）を持つ物は、そのプロジェクトが projectOk の時だけ残す。
//   projectId を持たずに中身の欄（題・名前・メモ・プロジェクト名・期日の行・本文）を持つ物は、人・担当・会社の印（userId・agentId・companyId）が無い限り外す
//   （新しい欄を足しても、プロジェクトに結び付けない限り出ない）。答えのいちばん上の中身の欄も外す。外した数は hiddenCount に足す。
// 何度通しても同じ答えになる（projectId は残す）
const CONTENT_KEYS = Object.freeze(['title', 'name', 'note', 'titles', 'projectName', 'deadlineLine', 'body', 'summaryText']);
const PERSON_KEYS = Object.freeze(['userId', 'agentId', 'companyId']);
const DROP = Symbol('drop');
export function talkSanitize(body, projectOk) {
  let hidden = 0;
  const visit = (v, top = false) => {
    if (Array.isArray(v)) { const out = []; for (const x of v) { const r = visit(x); if (r === DROP) hidden++; else out.push(r); } return out; }
    if (!v || typeof v !== 'object') return v;
    if (!top) {
      if (typeof v.projectId === 'string') { if (!projectOk(v.projectId)) return DROP; }
      else if (CONTENT_KEYS.some(k => Object.hasOwn(v, k)) && !PERSON_KEYS.some(k => Object.hasOwn(v, k))) return DROP;
    }
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      // いちばん上の中身の欄（文字・数）は外す。物（{ … }）なら、上の決まりで中を判定する
      if (top && CONTENT_KEYS.includes(k) && (x == null || typeof x !== 'object' || Array.isArray(x))) { if (x != null) hidden++; continue; }
      const r = visit(x);
      if (r === DROP) { hidden++; o[k] = null; } else o[k] = r;
    }
    return o;
  };
  const out = visit(body && typeof body === 'object' ? body : {}, true);
  out.hiddenCount = (Number(body?.hiddenCount) || 0) + hidden;
  return out;
}
// 履歴に残す名前の材料: 秘書が変えた物は via = secretary・actor = 頼んだ人
export const talkActor = userId => ({ userId, via: 'secretary' });
