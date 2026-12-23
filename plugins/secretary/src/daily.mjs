// 今日の秘書（1 日 1 つの話）と、朝の「昨日からの続き」。仕様: 開発元の記録 docs/specs/secretary-thread-design.md
// - 声かけは、見回りの回（1 時間に 1 回）の返事の json の talk から取り、その日の課題に 1 回だけ載せる。AI の起動は増やさない
//   （日別の課題は backlog で作り、担当の名義のコメントを足して done にする。どれも本体は担当を起こさない）
// - 前日の話は、会社・本人・秘書の対応を確かめた課題だけから選び、案内（課題番号・題・最後の発言の時刻・読む範囲）だけを渡す。本文は写さない
// - 読めなかった事を「動きが無かった」と混ぜない: ok・empty・partial・failed の 4 つに分ける
import { dayOf } from './lib.mjs';
import { DAILY_TITLE } from './daily-title.mjs';

export const DAILY_ORIGIN = 'plugin:aioffice.secretary:daily';
// 既定の値。会社ごとの設定 dailyThread で変えられる
export const DAILY_DEFAULTS = Object.freeze({
  enabled: false, // 日別の課題をこの plugin が作るか。公開版では起動係が true を書く。ほかの仕組みが作っている環境では書かない（二重に声をかけない）
  title: DAILY_TITLE, // 課題の題は「<題> YYYY-MM-DD」。スマホの plugin と「予定とタスク」の plugin の既定と同じ
  fromTime: '08:00', untilTime: '22:00', // 声かけをする時間（会社の時間帯）。fromTime の後の最初の声かけが朝の回
  maxTalks: 5, guideChars: 2000, // 別の話の数・案内の全体の字数
  dailyComments: 20, talkComments: 6, totalChars: 20_000, // 秘書が読む元の発言（昨日の定期の話・別の話 1 つ・全部の合計）
  scanLimit: 5000, maxCandidates: 60, // 状態ごとに一覧で読む課題の数・コメントまで読む課題の数。越えたら「一部だけ読めた」にする
  autoMarks: Object.freeze(['<!-- secretary-brief -->', '<!-- tasks-brief -->', '<!-- secretary-stopped -->']), // 仕組みが書く材料の先頭の印（発言に数えない）
  outsideMarks: Object.freeze(['<!-- secretary-brief -->']), // この印の材料がその日の課題にあれば、外の仕組みが声をかけている日なので、この plugin は声をかけない
  talkOrigins: Object.freeze(['manual', 'plugin:aioffice.mobile:chat']), // 本人が始めた話の出どころ（PC とスマホ）
});
export const GUIDE_MIN = 1500; // 案内の字数の下限。いちばん長い文（英語・一部だけ読めた時）でも、話が 1 つは載る
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const int = (v, d, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : d);
const words = (v, d) => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.trim()) : [...d]);
export function dailyConfig(cfg) {
  const c = cfg?.dailyThread && typeof cfg.dailyThread === 'object' ? cfg.dailyThread : {}, D = DAILY_DEFAULTS;
  return {
    enabled: c.enabled === true,
    title: typeof c.title === 'string' && c.title.trim() ? c.title.trim() : D.title,
    fromTime: HM.test(c.fromTime) ? c.fromTime : D.fromTime, untilTime: HM.test(c.untilTime) || c.untilTime === '24:00' ? c.untilTime : D.untilTime,
    maxTalks: int(c.maxTalks, D.maxTalks, 0, 20), guideChars: int(c.guideChars, D.guideChars, GUIDE_MIN, 10_000),
    dailyComments: int(c.dailyComments, D.dailyComments, 1, 100), talkComments: int(c.talkComments, D.talkComments, 1, 100), totalChars: int(c.totalChars, D.totalChars, 100, 200_000),
    scanLimit: int(c.scanLimit, D.scanLimit, 10, 20_000), maxCandidates: int(c.maxCandidates, D.maxCandidates, 1, 500),
    autoMarks: words(c.autoMarks, D.autoMarks), outsideMarks: words(c.outsideMarks, D.outsideMarks), talkOrigins: words(c.talkOrigins, D.talkOrigins),
  };
}

const str = v => (typeof v === 'string' ? v : '');
const ms = t => { const n = t instanceof Date ? t.getTime() : Date.parse(t || ''); return Number.isFinite(n) ? n : 0; };
export const prevDay = day => { const [y, m, d] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10); };
export const timeOf = (at, tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at));
export const inTalkHours = (now, tz, c) => { const t = timeOf(now, tz); return t >= c.fromTime && t < c.untilTime; };
export const dailyTitle = (c, day) => `${c.title} ${day}`;
// 声かけの相手 = 会社の持ち主。提案の問いの宛先と同じ決め方（askUserId が持ち主の一覧にあればその人・無ければ先頭）。一覧に居ない人には何も集めない
export function talkOwner(cfg) {
  const owners = Array.isArray(cfg?.ownerUserIds) ? cfg.ownerUserIds.filter(x => typeof x === 'string' && x) : [];
  return owners.includes(cfg?.askUserId) ? cfg.askUserId : owners[0] || null;
}

const startsWithMark = (body, marks) => { const b = str(body).trimStart(); return marks.some(m => b.startsWith(m)); };
// 本人と秘書の話の課題か（会社・作った人・担当がそろい、子・隠した物・取り下げでない）。1 つでも確かめられない課題は使わない
const isPair = (i, { companyId, userId, secretaryId }) => !!i && !!userId && !!secretaryId && i.companyId === companyId && i.assigneeAgentId === secretaryId && i.createdByUserId === userId
  && !i.parentId && !i.conversationAgentId && !i.hiddenAt && i.status !== 'cancelled';
const isDailyTitle = (title, c) => str(title).startsWith(`${c.title} `) && /^\d{4}-\d{2}-\d{2}$/.test(str(title).slice(c.title.length + 1));
const older = (a, b) => ms(a.createdAt) - ms(b.createdAt) || String(a.id).localeCompare(String(b.id));

// 担当の課題を状態ごとに読む。plugin の口はほかの plugin の出どころでは絞れず、offset も使えない。
// 秘書の課題の多くは見回り・確かめの課題なので、本人が画面で始めた話（manual）は別に読んで、押し出されないようにする。
// capped: 上限に届いた一覧がある = 読み切れていないかもしれない（本体の並びは優先度が先で、後ろに何が残ったかは分からないので、いつも読み残しと見なす）
const STATUSES = ['todo', 'in_progress', 'in_review', 'blocked', 'backlog', 'done'];
async function listTalks(deps, { companyId, secretaryId, limit, statuses = STATUSES }) {
  const read = q => Promise.resolve().then(() => deps.issues.list({ companyId, assigneeAgentId: secretaryId, limit, ...q })).then(l => ({ list: (l || []).filter(Boolean) }), error => ({ list: [], error }));
  // 状態ごとに順に読む（12 本を同時に読むと、本体の一覧の口は同時の数の制限（429）で断る・2026-12-23 に実物で確かめた）
  const got = [];
  for (const status of statuses) got.push(...await Promise.all([read({ status }), read({ status, originKind: 'manual' })]));
  return { issues: [...new Map(got.flatMap(g => g.list).map(i => [i.id, i])).values()], failed: got.filter(g => g.error).length, capped: got.some(g => g.list.length >= limit), error: got.find(g => g.error)?.error || null };
}

// 仕組みが書いた文か: 先頭が <!-- の文は全部（印の種類は仕組みごとに増える）と、設定の印
const isAuto = (body, c) => str(body).trimStart().startsWith('<!--') || startsWithMark(body, c.autoMarks);
// その課題の、その日の発言（本人か秘書の物だけ・新しい順）。仕組みが書いた材料・ほかの人・ほかの担当の物は数えない
function sayings(issue, comments, { day, tz, userId, secretaryId, c }) {
  const own = x => x.authorUserId === userId || (!x.authorUserId && x.authorAgentId === secretaryId);
  const out = (comments || []).filter(x => x && !x.deletedAt && str(x.body).trim() && own(x) && dayOf(ms(x.createdAt), tz) === day && !isAuto(x.body, c))
    .map(x => ({ at: ms(x.createdAt), chars: x.body.length }));
  // 本人が始めた話は、課題の本文が最初の発言（日別の課題の本文は仕組みが書く）
  if (!isDailyTitle(issue.title, c) && str(issue.description).trim() && !isAuto(issue.description, c) && dayOf(ms(issue.createdAt), tz) === day) out.push({ at: ms(issue.createdAt), chars: issue.description.length });
  return out.sort((a, b) => b.at - a.at);
}

// 読む範囲: 定期の話を先に、別の話は最後の発言の新しい順に、新しい発言から数える。字数に入らない所から古い側を省く
export function planReads(talks, c) {
  let left = c.totalChars;
  return talks.map(t => {
    const max = t.daily ? c.dailyComments : c.talkComments;
    let read = 0;
    while (read < t.says.length && read < max && t.says[read].chars <= left) { left -= t.says[read].chars; read++; }
    return { ...t, read, since: read ? t.says[read - 1].at : null, rest: t.says.length - read };
  });
}

const T = {
  ja: {
    failedLine: '昨日の話を読めませんでした', partialLine: '昨日の話の一部は読めませんでした',
    head: '昨日からの続き',
    how: day => `最初の一言のすぐ後に「昨日からの続き」を 1〜3 行で書いてください。${day} の発言・約束・保留・次の一手を混ぜずに分け、元の課題番号を添えます。下は案内だけです。検索の結果や題で書かず、それぞれの課題の元のコメントを、書いてある範囲だけ読んでから書いてください（先頭が <!-- の印の文は仕組みの材料なので読まない）。残りがある課題は「続きは〈課題番号〉で」と添えます。伝える続きが無ければ、この段は書かないでください。`,
    failedHow: line => `前の日の話を読めませんでした。動きが無かったのではありません。最初の一言のすぐ後に「${line}」と書いてください。`,
    partialHow: line => `読めなかった分があります。「${line}」とも書いてください。`,
    row: r => `- ${r.ref}「${r.title}」${r.daily ? '（定期の話）' : ''} 最後の発言 ${r.last}・${r.read ? `新しい順に ${r.read} 件（${r.since} から）を読む` : '長いので読まない'}${r.rest ? `・残り ${r.rest} 件は「続きは ${r.ref} で」` : ''}`,
    more: n => `- ほかに ${n} つの話は載せていません`, unread: refs => `- 読めなかった課題: ${refs}`,
  },
  en: {
    failedLine: 'Could not read yesterday\'s talk', partialLine: 'Part of yesterday\'s talk could not be read',
    head: 'Carried over from yesterday',
    how: day => `Right after the opening line, write "Carried over from yesterday" in 1 to 3 lines. Keep what was said on ${day}, promises, things on hold and the next step apart, and give the task number each came from. Below is only a guide. Do not write from titles or search results: read the original comments of each task, only the range given, first (text that starts with a <!-- mark is system material; skip it). For a task with a remainder, add "more in <task number>". If nothing carries over, leave this part out.`,
    failedHow: line => `Yesterday's talk could not be read. That does not mean nothing happened. Right after the opening line, write "${line}".`,
    partialHow: line => `Some of it could not be read. Also write "${line}".`,
    row: r => `- ${r.ref} "${r.title}"${r.daily ? ' (daily talk)' : ''} last said ${r.last}; ${r.read ? `read the newest ${r.read} (from ${r.since})` : 'too long, do not read'}${r.rest ? `; ${r.rest} left: "more in ${r.ref}"` : ''}`,
    more: n => `- ${n} more talks are not listed`, unread: refs => `- Could not read: ${refs}`,
  },
};
const dict = lang => T[lang === 'ja' ? 'ja' : 'en'];
const refOf = i => str(i.identifier).replace(/[^\w-]/g, '').slice(0, 40) || String(i.id).slice(0, 40);
const cleanTitle = s => str(s).replace(/<!--|-->/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);

// 案内にする。how は指示（plugin の文）、list は課題の並び（題は人の書いた data）。2 つを合わせて guideChars に収める
export function guideOf({ status, day, talks = [], moreTalks = 0, unread = [], tz, c, lang }) {
  const d = dict(lang);
  if (status === 'empty') return { how: '', list: '' };
  if (status === 'failed') return { how: d.failedHow(d.failedLine), list: '' };
  const how = `${d.how(day)}${status === 'partial' ? ` ${d.partialHow(d.partialLine)}` : ''}`;
  const tail = [...(unread.length ? [d.unread(`${unread.slice(0, 5).join(', ')}${unread.length > 5 ? ' …' : ''}`)] : [])];
  const room = c.guideChars - how.length - 2 - d.head.length - tail.join('\n').length - 60; // 60: 「ほかに n つ」の行の分
  const rows = []; let used = 0, dropped = moreTalks;
  for (const t of talks) {
    const line = d.row({ ref: refOf(t.issue), title: cleanTitle(t.issue.title), daily: t.daily, last: timeOf(t.says[0].at, tz), read: t.read, since: t.since ? timeOf(t.since, tz) : '', rest: t.rest });
    if (used + line.length + 1 > room) { dropped++; continue; }
    rows.push(line); used += line.length + 1;
  }
  return { how, list: [...rows, ...(dropped ? [d.more(dropped)] : []), ...tail].join('\n') };
}
// 材料に足す 1 段の文（外の仕組みが材料を書く環境で使う）
export const guideText = (g, lang) => (g.how ? `${dict(lang).head}:\n${g.how}${g.list ? `\n${g.list}` : ''}` : '');

// 前日の話を集める。返り: { status: 'ok'|'empty'|'partial'|'failed', day（前日）, how, list, unread（読めなかった課題の番号） }
export async function gatherHandoff(deps, { companyId, secretaryId, userId, day, tz, lang = 'en', c, over = () => false }) {
  const prev = prevDay(day);
  const done = (status, x = {}) => ({ status, day: prev, unread: x.unread || [], ...guideOf({ status, day: prev, tz, c, lang, ...x }) });
  if (!userId || !secretaryId) return done('failed');
  const got = await listTalks(deps, { companyId, secretaryId, limit: c.scanLimit });
  const pair = { companyId, userId, secretaryId };
  // 前の日より後に作られた話と、前の日より前から動いていない話には、前の日の発言が無い（コメントが付くと課題の更新時刻も進む）
  const near = got.issues.filter(i => isPair(i, pair) && (c.talkOrigins.includes(i.originKind) || isDailyTitle(i.title, c))
    && dayOf(ms(i.createdAt), tz) <= prev && (!i.updatedAt || dayOf(ms(i.updatedAt), tz) >= prev));
  // 前の日の定期の話は、同じ題の中でいちばん早く作った物（ほかの仕組みの選び方と同じ）
  const main = near.filter(i => i.title === dailyTitle(c, prev)).sort(older)[0] || null;
  const order = [...(main ? [main] : []), ...near.filter(i => i !== main).sort((a, b) => ms(b.updatedAt || b.createdAt) - ms(a.updatedAt || a.createdAt) || String(a.id).localeCompare(String(b.id)))];
  let short = got.failed > 0 || got.capped || order.length > c.maxCandidates;
  const talks = [], unread = [];
  for (const i of order.slice(0, c.maxCandidates)) {
    if (over()) { short = true; break; }
    try {
      // 一覧は本文を途中で切る事があるので、本文が発言になる話だけ 1 件で読み直す。その時に会社・本人・秘書の対応ももう一度確かめる
      const full = i !== main && dayOf(ms(i.createdAt), tz) === prev ? await deps.issues.get(i.id, companyId) : i;
      if (!isPair(full, pair)) continue;
      const says = sayings(full, await deps.issues.listComments(i.id, companyId), { day: prev, tz, userId, secretaryId, c });
      if (says.length) talks.push({ issue: full, daily: i === main, says });
    } catch { short = true; unread.push(refOf(i)); }
  }
  if (!talks.length) return done(short ? 'failed' : 'empty', { unread });
  const others = talks.filter(t => !t.daily).sort((a, b) => b.says[0].at - a.says[0].at || String(a.issue.id).localeCompare(String(b.issue.id)));
  const picked = planReads([...talks.filter(t => t.daily), ...others.slice(0, c.maxTalks)], c);
  return done(short ? 'partial' : 'ok', { talks: picked, moreTalks: Math.max(0, others.length - c.maxTalks), unread });
}

// ── その日の課題と、声かけを載せる所
const DESC = {
  ja: '今日の秘書の話です（1 日 1 つ）。秘書の見回りの声かけがここに載ります。返事はこの課題に書いてください。',
  en: 'Today\'s talk with the secretary (one a day). What the secretary has to tell you on its rounds is posted here. Reply on this task.',
};
// 返り: { issue } か { withdrawn: true }（持ち主が取り下げた日は作り直さない）。一覧が読めない時は投げる（無いと見なして 2 つ目を作らない）
export async function dailyIssue(deps, { companyId, secretaryId, userId, day, c, lang, knownId = null }) {
  const title = dailyTitle(c, day), pair = { companyId, userId, secretaryId };
  const fits = i => isPair(i, pair) && i.title === title;
  const known = knownId ? await deps.issues.get(knownId, companyId) : null;
  if (fits(known)) return { issue: known };
  const find = async () => {
    const got = await listTalks(deps, { companyId, secretaryId, limit: c.scanLimit, statuses: [...STATUSES, 'cancelled'] });
    if (got.error) throw got.error;
    const issue = got.issues.filter(fits).sort(older)[0] || null;
    if (issue) return { issue };
    if (got.issues.some(i => i.status === 'cancelled' && fits({ ...i, status: 'done' }))) return { withdrawn: true };
    if (got.capped) throw new Error('daily talk: not all tasks read');
    return null;
  };
  const have = await find();
  if (have) return have;
  try {
    return { issue: await deps.issues.create({ companyId, title, description: DESC[lang === 'ja' ? 'ja' : 'en'], status: 'backlog', priority: 'medium', assigneeAgentId: secretaryId, originKind: DAILY_ORIGIN, originId: `daily:${userId}:${day}`, actor: { actorUserId: userId } }), created: true };
  } catch (e) {
    // 本体では作れていて、返事だけが落ちた時がある
    const again = await find();
    if (again) return again;
    throw e;
  }
}

// 秘書の返事の json の talk。先頭の印は外す（仕組みの材料と読まれない形にする）
export const TALK_CHARS = 2000;
export function talkFrom(comments, agentId) {
  const mine = (comments || []).filter(x => x && agentId && x.authorAgentId === agentId && !x.deletedAt).sort((a, b) => ms(b.createdAt) - ms(a.createdAt));
  for (const x of mine) {
    const blocks = [...str(x.body).matchAll(/```json\s*([\s\S]*?)```/gi)];
    if (!blocks.length) continue;
    try { return str(JSON.parse(blocks[blocks.length - 1][1])?.talk).replace(/<!--[\s\S]*?(?:-->|$)/g, '').trim().slice(0, TALK_CHARS); } catch { /* 形の違う返事は飛ばす */ }
  }
  return '';
}
// 読めなかった事は、秘書が書き忘れても必ず出す（最初の一言の後に足す）
export function finishTalk(talk, handoff, lang) {
  const d = dict(lang), line = handoff?.status === 'failed' ? d.failedLine : handoff?.status === 'partial' ? d.partialLine : null;
  if (!line || talk.includes(line)) return talk;
  const add = handoff.unread?.length ? `${line}（${handoff.unread.slice(0, 5).join(', ')}）` : line;
  const [first, ...rest] = talk.split('\n');
  return [first, add, ...rest].filter((x, n) => n > 1 || x).join('\n');
}

const freshDaily = d => ({ rounds: {}, issue: null, morning: null, outside: null, ...(d || {}) });
const KEEP_MS = 24 * 3600_000; // 返事の来ない回の覚えを残す長さ

// 見回りを作る前: この回に声かけを頼むか。頼む時は { morning, handoff } を返す
export async function talkPlan(deps, companyId, { st, cfg, sec, now, tz, day, lang, over }) {
  const c = dailyConfig(cfg), userId = talkOwner(cfg), d = freshDaily(st.daily);
  if (!c.enabled || !userId || !sec || !inTalkHours(now, tz, c) || d.outside === day) return null;
  const morning = !(d.morning?.day === day && d.morning.userId === userId);
  const handoff = morning ? await gatherHandoff(deps, { companyId, secretaryId: sec.id, userId, day, tz, lang, c, over }) : null;
  return { userId, day, morning, handoff };
}
export function rememberTalk(st, roundId, plan, now) {
  if (!plan) return;
  const d = freshDaily(st.daily);
  st.daily = { ...d, rounds: { ...d.rounds, [roundId]: { day: plan.day, userId: plan.userId, morning: plan.morning, at: now, ...(plan.handoff ? { handoff: { status: plan.handoff.status, unread: plan.handoff.unread.slice(0, 5) } } : {}) } } };
}

// 答えの返った回の声かけを、その回の日の課題に載せる。覚えを消すのは載せ終えた後で、途中で止まった時は次の見回りが同じ所からやり直す
// （同じ文のコメントが既にあれば載せない）
export async function deliverTalks(deps, companyId, { st, cfg, sec, rounds, now, tz, lang, answered, open, save, over }) {
  const d = st.daily = freshDaily(st.daily), c = dailyConfig(cfg), userId = talkOwner(cfg);
  const drop = async id => { const { [id]: _, ...rest } = d.rounds; d.rounds = rest; await save(); };
  for (const [id, e] of Object.entries(d.rounds)) {
    if (over()) return;
    const round = rounds.find(r => r.id === id);
    if (round && open.has(round.status)) continue;
    // 閉じた回・切った機能・持ち主でなくなった人・替わった秘書の分は載せない
    if (!round || !answered.has(round.status) || !c.enabled || e.userId !== userId || (sec && round.assigneeAgentId !== sec.id)) { if (round || now - e.at > KEEP_MS) await drop(id); continue; }
    if (!sec) { if (now - e.at > KEEP_MS) await drop(id); continue; }
    const body = finishTalk(talkFrom(await deps.issues.listComments(id, companyId), sec.id), e.handoff, lang);
    if (!body) { await drop(id); continue; }
    const got = await dailyIssue(deps, { companyId, secretaryId: sec.id, userId, day: e.day, c, lang, knownId: d.issue?.day === e.day && d.issue.userId === userId ? d.issue.id : null });
    if (got.withdrawn) { await drop(id); continue; }
    const issue = got.issue;
    d.issue = { id: issue.id, day: e.day, userId }; await save();
    const comments = (await deps.issues.listComments(issue.id, companyId)) || [];
    const outside = startsWithMark(issue.description, c.outsideMarks) || c.outsideMarks.some(m => str(issue.description).includes(`\n${m}`)) || comments.some(x => startsWithMark(x?.body, c.outsideMarks));
    if (outside) { d.outside = e.day; await drop(id); continue; }
    if (!comments.some(x => x && x.authorAgentId === sec.id && !x.deletedAt && str(x.body).trim() === body.trim() && dayOf(ms(x.createdAt), tz) >= e.day)) await deps.issues.createComment(issue.id, body, companyId, { authorAgentId: sec.id });
    // 本人が返事をして動き出した課題の状態には触らない
    const cur = await deps.issues.get(issue.id, companyId);
    if (cur?.status === 'backlog') await deps.issues.update(issue.id, { status: 'done' }, companyId);
    if (e.morning) d.morning = { day: e.day, userId, handoff: e.handoff?.status || null };
    await drop(id);
  }
}

// 話の本人だけの口（読むだけ・ほかの持ち主には、題・番号・時刻も返さない）: 外の仕組みが朝の材料に足す「昨日からの続き」。日別の課題を外で作っている環境でも同じ決まりで集める
export async function handleHandoff(deps, companyId, { cfg, actorUserId, sec, now, tz, lang, over }) {
  const userId = talkOwner(cfg);
  if (!userId || actorUserId !== userId) return { status: 403, body: { error: 'not_the_talk_owner' } };
  const c = dailyConfig(cfg), day = dayOf(now, tz);
  const g = await gatherHandoff(deps, { companyId, secretaryId: sec?.id || null, userId, day, tz, lang, c, over });
  return { status: 200, body: { v: 1, status: g.status, day: g.day, text: guideText(g, lang) } };
}
