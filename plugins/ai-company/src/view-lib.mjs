// AI カンパニーの画面の計算（画面も API も持たない純粋な関数だけ）。
import { statusKey } from '../../office/src/api.mjs';
import { threadList } from '../../board/src/thread-lib.mjs';

const JST = 9 * 3600000;
export const jstDay = ms => new Date(ms + JST).toISOString().slice(0, 10);
// 12/17 の形（日本時間）
export const shortDay = at => { const ms = Date.parse(at || ''); if (!Number.isFinite(ms)) return ''; const [, m, d] = jstDay(ms).split('-'); return `${Number(m)}/${Number(d)}`; };

// ── 決めてほしい事（承認・判断・問い）
// 本体の attention は、止まり・失敗なども 1 つの列に混ぜる。人が決める 3 種類だけを取る（止まりは部署ごとの仕事で見る）
export const DECIDE_KINDS = { approval: '承認', decision: '判断', issue_thread_interaction: '問い' };
export function decideRow(item) {
  if (!Object.hasOwn(DECIDE_KINDS, item?.sourceKind) || !item.subject?.id) return null;
  const d = item.detail || {};
  return {
    key: `${item.sourceKind}:${item.subject.id}`, kind: item.sourceKind, id: String(item.subject.id),
    label: DECIDE_KINDS[item.sourceKind], title: String(item.subject.title || item.relatedIssue?.title || DECIDE_KINDS[item.sourceKind]),
    excerpt: String(d.firstQuestionText || d.promptExcerpt || d.summaryExcerpt || ''),
    issueId: item.relatedIssue?.id || item.subject.metadata?.issueId || null, issueRef: item.relatedIssue?.identifier || null, issueTitle: item.relatedIssue?.title || null,
    from: item.originAgentName || null, at: item.createdAt || item.activityAt || null, addressee: item.resolverAudience?.addresseeUserId || null,
  };
}
// 別の人あての問いは数えない
export const decideRows = (items, me = null) => {
  const seen = new Set();
  return (items || []).map(decideRow).filter(r => r && (!r.addressee || !me || r.addressee === me) && !seen.has(r.key) && seen.add(r.key))
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
};
const brief = v => { const s = String(v || ''); return s.length > 160 ? `${s.slice(0, 159)}…` : s; };
// attention の口が無い本体での代わり（承認と判断の一覧だけ。問いは読めない）
export const fallbackRows = (approvals, decisions) => [
  ...(approvals || []).map(a => ({ key: `approval:${a.id}`, kind: 'approval', id: String(a.id), label: DECIDE_KINDS.approval, title: String(a.payload?.title || a.payload?.subject || '承認の依頼'), excerpt: brief(a.payload?.summary), issueId: null, issueRef: null, issueTitle: null, from: null, at: a.createdAt || null, addressee: null })),
  ...(decisions || []).map(d => ({ key: `decision:${d.id}`, kind: 'decision', id: String(d.id), label: DECIDE_KINDS.decision, title: String(d.title || '判断'), excerpt: brief(d.body), issueId: d.originIssueId || null, issueRef: null, issueTitle: null, from: null, at: d.createdAt || null, addressee: null })),
];

// 問いの種類。画面で答えられる形か（知らない形は Paperclip で開く）
export function askShape(i) {
  const p = i?.payload || {};
  if (i?.kind === 'ask_user_questions') {
    const qs = Array.isArray(p.questions) ? p.questions : [];
    return qs.length && qs.every(q => q && typeof q.id === 'string' && ['single', 'multi'].includes(q.selectionMode) && Array.isArray(q.options) && q.options.length) ? 'questions' : 'link';
  }
  if (i?.kind === 'request_checkbox_confirmation') return Array.isArray(p.options) && p.options.length ? 'checkbox' : 'link';
  // 道具の実行の許可（toolAction）は影響が画面で読めないので、本体で開いて決める
  if (i?.kind === 'request_confirmation') return p.toolAction || p.secretProposal ? 'link' : 'confirm';
  return 'link';
}
// 答えの中身を本体の respond の形にする。picks: { [問いの id]: [選んだ id] }・texts: { [問いの id]: 文 }。足りない時は { error }
export function questionAnswers(payload, picks = {}, texts = {}) {
  const answers = [];
  for (const q of payload?.questions || []) {
    const chosen = (picks[q.id] || []).filter(id => q.options.some(o => o.id === id));
    const text = String(texts[q.id] || '').trim();
    const free = q.options.filter(o => o.freeText && chosen.includes(o.id));
    if (free.length && !text) return { error: `「${free[0].label}」を選んだ時は、文を書いてください。` };
    if (!chosen.length && !(q.allowOther && text)) { if (q.required) return { error: `「${String(q.prompt).slice(0, 40)}」に答えてください。` }; continue; }
    answers.push({ questionId: q.id, optionIds: chosen, ...(text && (free.length || q.allowOther) ? { otherText: text } : {}) });
  }
  return answers.length ? { answers } : { error: '答えを選んでください。' };
}
export const togglePick = (q, cur = [], id) => (q.selectionMode === 'single' ? [id] : cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]);
export function checkboxError(p, picked) {
  const min = Number(p?.minSelected) || 0, max = Number(p?.maxSelected) || 0;
  if (picked.length < min) return `${min} 個以上を選んでください。`;
  return max && picked.length > max ? `${max} 個までにしてください。` : null;
}

// ── 秘書との話
// 話の決まりと記録は、タスクボードの「秘書」と同じ物を使う（board の thread-lib）。
// スマホの話の課題に作った人が残るのは 2026-12-18 の版から。それより前の話は誰の話か分からないので出さない（人の話を見せない）
export const talkList = (issues, { me, ...ctx }) => threadList(issues, { ...ctx, myUserId: me });

// ── 担当の動き・部署ごとの仕事
export function activityOf(agents) {
  const ks = (agents || []).filter(a => a?.status !== 'terminated').map(a => statusKey(a.status));
  const stopped = ks.filter(k => k === 'paused' || k === 'error').length;
  return { total: ks.length, ok: ks.length - stopped, stopped, running: ks.filter(k => k === 'running').length };
}
// split: 部署の設定が無い会社で、担当 1 人を 1 行にする（仕事の多い順。ダッシュボードの枠）
export function deptRows({ agents, issues, departments = [], split = false }) {
  const live = (agents || []).filter(a => a?.status !== 'terminated');
  const doing = {}, waiting = {};
  for (const i of issues || []) {
    const to = i.status === 'in_progress' ? doing : ['in_review', 'blocked'].includes(i.status) ? waiting : null;
    if (to && i.assigneeAgentId) to[i.assigneeAgentId] = (to[i.assigneeAgentId] || 0) + 1;
  }
  const row = (name, members) => ({ name, members: members.map(a => ({ id: a.id, name: a.name, title: a.title || null, state: statusKey(a.status), doing: doing[a.id] || 0, waiting: waiting[a.id] || 0 })), doing: members.reduce((n, a) => n + (doing[a.id] || 0), 0), waiting: members.reduce((n, a) => n + (waiting[a.id] || 0), 0) });
  if (split && !departments.length) return live.map(a => row(a.name, [a])).sort((a, b) => b.doing - a.doing || b.waiting - a.waiting);
  const placed = new Set();
  const out = departments.map(d => row(d.name, live.filter(a => d.agentIds.includes(a.id) && !placed.has(a.id) && placed.add(a.id)))).filter(d => d.members.length);
  const rest = live.filter(a => !placed.has(a.id));
  if (rest.length) out.push(row(out.length ? 'その他' : '担当', rest));
  return out;
}

// ── 自分のタスク（今日）。予定とタスクの今日の口（due・events・doing・mine）を 1 つの並びにする。
// 今日の口の due には、自分のプロジェクトで別の人が担当の物も入るので外す（自分がやる事だけ）
export function todayRows(today, me = null) {
  if (!today) return [];
  const mine = i => !i.assigneeUserId || !me || i.assigneeUserId === me;
  const day = today.today;
  const pill = i => (!i.dueDate ? { text: '期限なし', tone: 'muted' } : i.dueDate < day ? { text: '期限切れ', tone: 'bad' } : i.dueDate === day ? { text: '今日', tone: 'warn' } : { text: shortDay(`${i.dueDate}T12:00:00+09:00`), tone: 'muted' });
  return [
    ...(today.due || []).filter(mine).map(i => ({ id: i.id, title: i.title, pill: pill(i), item: i })),
    ...(today.events || []).map(e => ({ id: e.item.id, title: e.item.title, pill: { text: e.item.allDay ? '予定' : new Date(Date.parse(e.startsAt) + JST).toISOString().slice(11, 16), tone: 'ok' }, item: e.item })),
    ...(today.doing || []).map(i => ({ id: i.id, title: i.title, pill: { text: '進行中', tone: 'ok' }, item: i })),
    ...(today.mine || []).map(i => ({ id: i.id, title: i.title, pill: pill(i), item: i })),
  ];
}
// 注意に出す期限の行（今日まで・過ぎた物）
export const dueRows = (today, me = null) => todayRows(today, me).filter(r => (today.due || []).some(i => i.id === r.id));
