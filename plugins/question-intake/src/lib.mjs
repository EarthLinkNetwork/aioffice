// 質問の受け口の中身。通信は deps（ctx・store・cfgOf）で渡し、unit（test/question-intake.test.mjs）が記憶の本体で確かめる。
// 設計: docs/design/2026-12-01-question-intake.md
// - 受けた 1 件を、担当のいない課題（todo）＋人に宛てた答えの口（ask_user_questions）にして受信箱に積む
// - 同じ id は、状態の記録 → 課題の origin → 口の idempotencyKey の 3 段で見つけ、2 件にしない
// - 送り元は id で状態（open・answered・closed）と答えを読み戻し、読み終えたら close で課題を畳む
export const ORIGIN_KIND = 'plugin:aioffice.question-intake';
export const NS = 'question-intake';
const ID_RE = /^[\x21-\x7E]{1,200}$/;
const ANSWERED = new Set(['answered', 'accepted', 'rejected']);
const GONE = new Set(['cancelled', 'expired', 'failed']);
const ISSUE_CLOSED = new Set(['done', 'cancelled']);
// 答えの自由記述は mobile の上限（20000 字・decisions-client.mjs）と揃える。
// ここで切り詰めると、答え末尾の条件や指示が送り元に届かなくなる。
const ANSWER_MAX = 20000;
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

// 会社ごとの設定。宛先の人が無い・enabled が false の会社は受けない
export function configOf(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  if (c.enabled === false) return null;
  const addresseeUserId = str(c.addresseeUserId, 128);
  return addresseeUserId ? { addresseeUserId } : null;
}

// 受けた 1 件を確かめて形をそろえる。駄目な時は { error } を返す
export function normalizeQuestion(body) {
  const b = body && typeof body === 'object' ? body : {};
  if (!ID_RE.test(String(b.id ?? ''))) return { error: 'id: 1..200 visible ASCII characters' };
  const id = String(b.id);
  const question = str(b.question, 4000);
  if (!question) return { error: 'question: required' };
  const title = str(b.title, 200) || question.slice(0, 80);
  const raw = Array.isArray(b.options) ? b.options : [];
  if (raw.length > 20) return { error: 'options: at most 20' };
  const options = [];
  const seen = new Set();
  for (const o of raw) {
    const oid = str(o?.id, 100);
    const label = str(o?.label, 200);
    if (!oid || !label) return { error: 'options: each needs id and label' };
    if (oid === 'other' || seen.has(oid)) return { error: `options: reserved or duplicate id: ${oid}` };
    seen.add(oid);
    const description = str(o?.description, 200);
    options.push({ id: oid, label, ...(description ? { description } : {}), ...(o?.recommended === true ? { recommended: true } : {}) });
  }
  const allowFreeText = b.allowFreeText !== false;
  if (!options.length && !allowFreeText) return { error: 'allowFreeText: a question with no options needs the free-text answer' };
  const link = typeof b.link === 'string' && /^https:\/\/\S+$/.test(b.link) ? b.link.slice(0, 500) : null;
  const s = b.source && typeof b.source === 'object' ? b.source : {};
  const source = Object.fromEntries([['repo', s.repo], ['machine', s.machine], ['session', s.session], ['kind', s.kind]].map(([k, v]) => [k, str(v, 200)]).filter(([, v]) => v));
  const askedAt = typeof b.askedAt === 'string' && !Number.isNaN(Date.parse(b.askedAt)) ? new Date(b.askedAt).toISOString() : null;
  return { q: { id, title, question, options, allowFreeText, link, source, askedAt } };
}

const sourceLineOf = q => {
  const names = { repo: 'repo', machine: 'マシン', session: 'セッション', kind: '種類' };
  return Object.entries(q.source).map(([k, v]) => `${names[k]}: ${v}`).join('・');
};

// 課題の本文（受信箱で人が読む形）
export function issueBodyOf(q) {
  const src = sourceLineOf(q);
  return [
    '外の仕組みからの質問です。下の答えの口で答えると、送り元が答えを読み取ります。',
    '',
    q.question,
    ...(q.options.length ? ['', '選択肢:', ...q.options.map(o => `- ${o.label}${o.recommended ? '（推奨）' : ''}${o.description ? ` — ${o.description}` : ''}`)] : []),
    ...(src ? ['', `出どころ: ${src}`] : []),
    ...(q.askedAt ? [`聞いた時刻: ${q.askedAt}`] : []),
    ...(q.link ? [`元の場所: ${q.link}`] : []),
  ].join('\n');
}

// 答えの口（ask_user_questions）。idempotencyKey は質問の id なので、作り直しても本体が同じ口を返す
export function interactionOf(q, addresseeUserId) {
  const help = [sourceLineOf(q), q.askedAt ? `聞いた時刻: ${q.askedAt}` : ''].filter(Boolean).join(' / ');
  const options = [
    ...q.options.map(o => ({ id: o.id, label: o.label, ...(o.description ? { description: o.description } : {}), ...(o.recommended ? { recommended: true } : {}) })),
    ...(q.allowFreeText ? [{ id: 'other', label: q.options.length ? 'その他（文字で答える）' : '回答', freeText: true }] : []),
  ];
  return {
    addresseeUserId,
    resolverPolicy: 'human_only',
    continuationPolicy: 'none',
    idempotencyKey: `qi:${q.id}`,
    title: q.title.slice(0, 240),
    kind: 'ask_user_questions',
    payload: { version: 1, questions: [{ id: 'q', prompt: q.question, ...(help ? { helpText: help } : {}), selectionMode: 'single', required: true, options }] },
  };
}

// 答えを読み取る（選んだ選択肢の id と label・自由記述）
export function answerOf(it) {
  const a = (it?.result?.answers || [])[0] || {};
  const labels = new Map(((it?.payload?.questions || [])[0]?.options || []).map(o => [o.id, o.label]));
  const optionIds = (Array.isArray(a.optionIds) ? a.optionIds : []).filter(x => typeof x === 'string' && x !== 'other');
  const freeText = str(a.otherText, ANSWER_MAX) || null;
  const text = [...optionIds.map(x => labels.get(x) || x), freeText].filter(Boolean).join(' / ');
  return { optionIds, freeText, text: text || '（答えの文なし）', by: it?.resolvedByUserId || null, at: it?.resolvedAt || null };
}

// 今の状態。answered と closed は終わりなので記録に書き戻して以後は読みに行かない
async function currentStatus(deps, companyId, known) {
  if (known.status === 'answered' || known.status === 'closed') return { status: known.status, answer: known.answer || null };
  const its = await deps.ctx.issues.listInteractions(known.issueId, companyId);
  const it = its.find(x => x.id === known.interactionId) || null;
  if (it && ANSWERED.has(it.status)) return { status: 'answered', answer: answerOf(it), save: true };
  const issue = await deps.ctx.issues.get(known.issueId, companyId);
  if (!it || GONE.has(it.status) || !issue || ISSUE_CLOSED.has(issue.status)) return { status: 'closed', answer: null, save: true };
  return { status: 'open', answer: null };
}

const stateKeyOf = id => `q:${id}`;
const saveStatus = (deps, companyId, id, known, st) => deps.store.set(companyId, stateKeyOf(id), { ...known, status: st.status, ...(st.answer ? { answer: st.answer } : {}) });

// POST /v1/questions: 1 件を受けて受信箱に積む。同じ id は作らずに今の状態を返す
export async function postQuestion(deps, companyId, body) {
  const cfg = configOf(await deps.cfgOf(companyId));
  if (!cfg) return { status: 409, body: { error: 'not-configured', detail: 'set addresseeUserId in the plugin config for this company' } };
  const n = normalizeQuestion(body);
  if (n.error) return { status: 400, body: { error: 'invalid-question', detail: n.error } };
  const q = n.q;
  const known = await deps.store.get(companyId, stateKeyOf(q.id));
  if (known?.issueId) {
    const st = await currentStatus(deps, companyId, known);
    if (st.save) await saveStatus(deps, companyId, q.id, known, st);
    return { status: 200, body: { ok: true, id: q.id, duplicate: true, status: st.status, issueId: known.issueId, ...(st.answer ? { answer: st.answer } : {}) } };
  }
  // 記録を書く前に落ちた回の課題を origin で見つけ直す（課題の作成に idempotencyKey が無いための守り）
  const { ctx } = deps;
  let issue = (await ctx.issues.list({ companyId, originKind: ORIGIN_KIND, originId: q.id, limit: 5 }))[0] || null;
  const reused = !!issue;
  if (!issue) issue = await ctx.issues.create({ companyId, title: `質問: ${q.title}`.slice(0, 240), description: issueBodyOf(q), status: 'todo', originKind: ORIGIN_KIND, originId: q.id });
  const it = await ctx.issues.createInteraction(issue.id, interactionOf(q, cfg.addresseeUserId), companyId);
  const base = { issueId: issue.id, interactionId: it.id, title: q.title, createdAt: deps.now(), status: 'open' };
  // 落ちた回から拾い直した課題（reused）は、記録が無い間に答えが付く・人が畳む事があるので、open と決めつけず実際の状態を見る。
  const st = reused ? await currentStatus(deps, companyId, base) : { status: 'open', answer: null };
  await deps.store.set(companyId, stateKeyOf(q.id), { ...base, status: st.status, ...(st.answer ? { answer: st.answer } : {}) });
  return { status: reused ? 200 : 201, body: { ok: true, id: q.id, duplicate: reused, status: st.status, issueId: issue.id, ...(st.answer ? { answer: st.answer } : {}) } };
}

// GET /v1/questions/status?id=: 状態と答えを読み戻す
export async function getStatus(deps, companyId, id) {
  if (!ID_RE.test(String(id ?? ''))) return { status: 400, body: { error: 'invalid-question', detail: 'id: 1..200 visible ASCII characters' } };
  const known = await deps.store.get(companyId, stateKeyOf(String(id)));
  if (!known?.issueId) return { status: 404, body: { error: 'unknown-question', id: String(id) } };
  const st = await currentStatus(deps, companyId, known);
  if (st.save) await saveStatus(deps, companyId, String(id), known, st);
  return { status: 200, body: { id: String(id), status: st.status, issueId: known.issueId, ...(st.answer ? { answer: st.answer } : {}) } };
}

// POST /v1/questions/close { id, reason? }: 送り元が読み終えた・取り下げた時に課題を畳む（answered は done・open は cancelled）
export async function closeQuestion(deps, companyId, body) {
  const b = body && typeof body === 'object' ? body : {};
  if (!ID_RE.test(String(b.id ?? ''))) return { status: 400, body: { error: 'invalid-question', detail: 'id: 1..200 visible ASCII characters' } };
  const id = String(b.id);
  const known = await deps.store.get(companyId, stateKeyOf(id));
  if (!known?.issueId) return { status: 404, body: { error: 'unknown-question', id } };
  // この口から既に畳んだ後（closedAt あり）は、コメントも課題の更新も重ねずに記録を返す（何度叩いても同じ・idempotent）
  if (known.closedAt) return { status: 200, body: { id, status: known.status, issueId: known.issueId, ...(known.answer ? { answer: known.answer } : {}) } };
  const st = await currentStatus(deps, companyId, known);
  const { ctx } = deps;
  if (st.status === 'closed') {
    await deps.store.set(companyId, stateKeyOf(id), { ...known, status: 'closed', closedAt: deps.now() });
    return { status: 200, body: { id, status: 'closed', issueId: known.issueId } };
  }
  const status = st.status === 'answered' ? 'answered' : 'closed';
  // 人がすでに課題を done・cancelled に畳んでいる時は、その判断を上書きしない（コメントも付けない）。
  // currentStatus は known.status が answered/closed の時は issue を読み直さないので、ここで実際の issue を見て確かめる。
  const issue = await ctx.issues.get(known.issueId, companyId);
  const humanClosed = !issue || ISSUE_CLOSED.has(issue.status);
  if (!humanClosed) {
    const reason = str(b.reason, 1000);
    await ctx.issues.createComment(known.issueId, st.status === 'answered' ? '送り元が答えを受け取りました。' : `送り元が取り下げました。${reason ? `理由: ${reason}` : ''}`.trim(), companyId);
    await ctx.issues.update(known.issueId, { status: st.status === 'answered' ? 'done' : 'cancelled' }, companyId);
  }
  await deps.store.set(companyId, stateKeyOf(id), { ...known, status, ...(st.answer ? { answer: st.answer } : {}), closedAt: deps.now() });
  return { status: 200, body: { id, status, issueId: known.issueId, ...(st.answer ? { answer: st.answer } : {}) } };
}
