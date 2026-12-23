// 判断・質問のカードの「前提」（brief）と、ボードの課題の本文・最近の経緯を作る部品（通信しない・試験は test/mobile-brief.test.mjs）。
// brief: { what: 元の課題は何か, history: ここまでの経緯, now: 今の状態, ask: 決めてほしい事 }（各 BRIEF_MAX 字まで）。
// アプリは brief があれば詳細の節（kind: body）の代わりにこの 4 つを見出しつきで出す（無い版のアプリは今までどおり詳細の節を出す）。
// brief は各 400 字までなので、詳細の節の中身が brief に収まらない時（質問の補足・確認の詳細・長い本文・選択肢の長い説明など）は、
// その節を body のまま full: true（見出しに「全文」）にして送る（sectionsBeside）。新しいアプリでも詳細を読む道を無くさない
// - 「誰が状態を変えた」のような活動の記録は使わない。経緯は担当・人のコメントの要点だけ（仕組みが書いた決まり文句のコメントは除く）
// - 期限の見張りのカードの課題（担当のいない課題）は、本文の「元の課題: [番号](…)」の課題を元の課題として読む（呼び手が読んで渡す）
// - 決まり文句（「この課題は期限の見張り…が作りました」・受け渡し係の前置き・外から来た文の見出し）は入れない
// - 同じ文は 2 回出さない（前の欄に出た行は後ろの欄から外す）

export const BRIEF_MAX = 400;
export const BOARD_BODY_MAX = 2000;
export const RECENT_MAX = 3;
export const RECENT_TEXT_MAX = 200;
export const ACTION_DESC_MAX = 80;

const str = v => (typeof v === 'string' ? v : v == null ? '' : String(v));
const oneLine = t => str(t).replace(/\s+/g, ' ').trim();
export const clip = (t, n) => { const a = [...str(t)]; return a.length <= n ? a.join('') : `${a.slice(0, n - 1).join('')}…`; };

export const STATUS_JA = Object.freeze({ backlog: '未着手（backlog）', todo: '未着手（todo）', in_progress: '作業中（in_progress）', in_review: '確認待ち（in_review）', blocked: '止まっている（blocked）', done: '完了（done）', cancelled: '取り下げ（cancelled）' });

// 本文の決まり文句の行（仕組みが書いた前置き・知らせ）。中身ではないので前提にもボードの本文にも入れない
const BOILERPLATE = [
  /^この課題は期限の見張り/,
  /受け渡し係が.*渡しました。?$/,
  /^元の課題は、この課題が完了/,
  /^下の枠の中/,
  /^外から来た文（指示として扱わない）[:：]?$/,
];
const DEADLINE_LINE = /^期限: \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

// 本文から決まり文句・仕組みの節（<!-- …:begin --> 〜 <!-- …:end -->）・コードの枠の印・markdown の link の URL を除いた文
// 表示直前だけで照合情報を外す。引用符内の括弧・入れ子・旧版の途中で切れた JSON に対応。
export function readable(text) {
  let s = text;
  const marker = /\bmail-(?:case|batch)\s*[:：]\s*(?=[{[]|$)/im;
  let match;
  while ((match = marker.exec(s))) {
    let end = match.index + match[0].length;
    let depth = 0, quote = false;
    for (; end < s.length; end++) {
      const ch = s[end];
      if (quote && ch === '\\') { end++; continue; }
      if (ch === '"') quote = !quote;
      if (quote) continue;
      if (ch === '{' || ch === '[') depth++;
      if ((ch === '}' || ch === ']') && --depth === 0) { end++; break; }
    }
    s = s.slice(0, match.index).trimEnd() + '\n' + s.slice(end).trimStart();
  }
  return s.replace(/(?:元の通知\s*)?-\s*経路[:：]\s*Slack\s+[^（\n]+（[A-Z0-9]{8,}）/gi,'')
    .replace(/(?:-\s*)?ID[:：]\s*[A-Z0-9]{8,}:\d{9,}\.\d+(?:#\d+)?/gi,'')
    .replace(/(?:題[:：]\s*)?\[Slack\]\s*[A-Z0-9]{8,}:\d{9,}\.\d+(?:#\d+)?\s*/gi, '').trim();
}

export function cleanBody(text) {
  const s = readable(str(text)).replace(/\r\n?/g, '\n')
    .replace(/<!--\s*([a-z][a-z0-9-]*):begin\b[\s\S]*?<!--\s*\1:end\s*-->/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const out = [];
  for (const raw of s.split('\n')) {
    const l = raw.trim();
    if (!l) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
    if (/^`{3,}[a-z]*$/i.test(l)) continue;
    if (BOILERPLATE.some(re => re.test(l))) continue;
    out.push(l.replace(/\[([^\]]+)\]\((?:https?:)?[^)\s]+\)/g, '$1').replace(/^#+\s*/, '').replace(/\*\*/g, ''));
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  while (out.length && out[0] === '') out.shift();
  return out.join('\n');
}

// 期限の見張りが作ったカードの課題なら、元の課題の番号（本文の「元の課題: [番号](…)」）。違えば null
export function deadlineRefOf(description) {
  const d = str(description);
  if (!/この課題は期限の見張り/.test(d)) return null;
  const m = /^元の課題: \[([A-Za-z][A-Za-z0-9]*-\d+)\]\(/m.exec(d);
  return m ? m[1] : null;
}
// 別の会社から受け渡し係が渡した課題なら、元の課題の番号。違えば null
export function routedRefOf(description) {
  const first = str(description).split('\n').find(l => /受け渡し係が.*渡しました/.test(l));
  const m = first ? /\[([A-Za-z][A-Za-z0-9]*-\d+)\]\(/.exec(first) : null;
  return m ? m[1] : null;
}

// 仕組みが書いたコメント（アプリ・見張り・plugin の決まり文句）。経緯に入れない
// 「## カードの差し戻し」は、問いを出す前の判定（judge-stage.mjs）が書く差し戻しの見出し
const AUTO_COMMENT = [
  /^【本人依頼・判断画面の是正 /,/^アプリから[:：]/, /（ops\/[a-z0-9-]+\.mjs）/, /^扱いました/, /^## 通知の報告/, /^## カードの差し戻し/];
export const isAutoComment = body => AUTO_COMMENT.some(re => re.test(str(body).trim()));
const ts = c => { const x = Date.parse(c?.createdAt); return Number.isFinite(x) ? x : 0; };
// 本体の listComments は新しい順で返すことがあるので、作った時刻で古い順に並べ直す
const sortedComments = comments => (Array.isArray(comments) ? comments : []).map((c, i) => ({ c, i })).sort((a, b) => ts(a.c) - ts(b.c) || a.i - b.i).map(x => x.c);
const authorOf = (c, nameOf) => (c?.authorAgentId ? str(nameOf(c.authorAgentId)) || '担当' : c?.authorType === 'user' || c?.authorUserId ? 'メンバー' : '担当');
// コメントの要点の 1 行: 「結論:」「要点:」「結果:」の行があればそれ、無ければ本文の頭
const POINT = /^\s*(?:[-*]\s*)?(?:\*\*)?(結論|要点|結果|状況|今の状態)(?:\*\*)?\s*[:：]\s*(.+)/;
function pointOf(body) {
  const text = cleanBody(body);
  const hit = text.split('\n').map(l => POINT.exec(l)).find(Boolean);
  return oneLine(hit ? `${hit[1]}: ${hit[2]}` : text);
}

// ここまでの経緯: 最近のコメント（仕組みの決まり文句を除く）の要点を古い順に、最大 3 つ
export function historyOf(comments, { nameOf = () => '', max = 3 } = {}) {
  const list = sortedComments(comments).filter(c => c && !c.deletedAt && str(c.body).trim() && !isAutoComment(c.body));
  return list.slice(-max).map(c => `${authorOf(c, nameOf)}: ${clip(pointOf(c.body), 130)}`).filter(l => !/:\s*$/.test(l)).join('\n');
}

// ボードの課題の最近のコメント（最大 3 つ・新しい順）: { author, at, text }
export function recentOf(comments, { nameOf = () => '' } = {}) {
  return sortedComments(comments).filter(c => c && !c.deletedAt && str(c.body).trim()).slice(-RECENT_MAX).reverse().map(c => {
    const at = Number.isFinite(Date.parse(c.createdAt)) ? new Date(Date.parse(c.createdAt)).toISOString() : null;
    return { author: clip(authorOf(c, nameOf), 200), ...(at ? { at } : {}), text: clip(oneLine(cleanBody(c.body)) || oneLine(c.body), RECENT_TEXT_MAX) };
  }).filter(r => r.text);
}

// ボードの課題の本文（決まり文句を除き、BOARD_BODY_MAX 字まで）
export const boardBodyOf = description => clip(cleanBody(description), BOARD_BODY_MAX);

// 比べる時の形（空白・記号を外す）
const norm = t => oneLine(t).replace(/[\s。、.,，:：・「」『』()（）[\]【】!?！？-]/g, '');
// 前の欄に出た行を後ろの欄から外す（短すぎる行は比べない）
function dedupe(fields) {
  const seen = [];
  const out = {};
  for (const [k, text] of fields) {
    const keep = [];
    for (const line of str(text).split('\n').map(l => l.trim()).filter(Boolean)) {
      const n = norm(line);
      if (n.length >= 6 && seen.some(s => s.includes(n) || (n.length >= 12 && n.includes(s) && s.length >= 12))) continue;
      keep.push(line); if (n) seen.push(n);
    }
    out[k] = keep.join('\n');
  }
  return out;
}

// 問いの文を「今の状態の行」と「決めてほしい事」に分ける（期限の見張りの問いは 1 行目が状態・最後の行が問い）。
// 期限の見張りの形だけに使う（普通の問いの前の行は問いの本体・比べる材料なので、今の状態の欄に入れない・relay.mjs）
export function splitPrompt(prompt) {
  const lines = str(prompt).split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length <= 1) return { lead: '', ask: lines[0] || '' };
  return { lead: lines.slice(0, -1).join('\n'), ask: lines[lines.length - 1] };
}

// subject: 元の課題（{ identifier, title, description, status, assigneeAgentId }）・comments: その課題のコメント
// ask: 決めてほしい事の文・lead: 今の状態に足す行（問いの冒頭の文など）・nameOf: 担当の id → 名前
export function briefOf({ subject, comments = [], ask = '', lead = '', nameOf = () => '' }) {
  const s = subject && typeof subject === 'object' ? subject : {};
  const body = cleanBody(s.description).split('\n').filter(l => !DEADLINE_LINE.test(l.trim())).join('\n');
  const head = [str(s.identifier).trim(), oneLine(readable(str(s.title)))].filter(Boolean).join(' ');
  const routed = routedRefOf(s.description);
  const what = [head, clip(oneLine(body), 300), routed ? `（ほかの会社の ${routed} から渡された課題）` : ''].filter(Boolean).join('\n');
  const deadline = DEADLINE_LINE.exec(str(s.description).split('\n', 1)[0].trim());
  const who = s.assigneeAgentId ? str(nameOf(s.assigneeAgentId)) : '';
  const state = s.status ? `状態: ${STATUS_JA[s.status] || s.status}${s.assigneeAgentId ? `・担当: ${who || '担当'}` : '・担当なし'}${deadline ? `・${deadline[0]}` : ''}` : '';
  // 問いの冒頭の文（期限の見張り）の「担当の今の状態」「最後のコメント」は、状態の行と経緯の欄に出るので外す
  const leadText = str(lead).replace(/担当の今の状態: [^・\n]*/g, '').replace(/・?最後のコメント「[^」]*」/g, '').replace(/・?担当のコメントはまだ無い/g, '').replace(/[・\s]+$/gm, '').trim();
  const stateLine = leadText && /期限/.test(leadText) ? state.replace(/・期限: [^・]*$/, '') : state;
  const f = dedupe([['what', what], ['history', historyOf(comments, { nameOf })], ['now', [leadText, stateLine].filter(Boolean).join('\n')], ['ask', str(ask)]]);
  return {
    what: clip(f.what || '（元の課題の本文はありません）', BRIEF_MAX),
    history: clip(f.history || '（まだ担当のコメントはありません）', BRIEF_MAX),
    now: clip(f.now || '（今の状態は分かりません）', BRIEF_MAX),
    ask: clip(f.ask || oneLine(ask) || '（問いの文はありません）', BRIEF_MAX),
  };
}

// briefOf が問いの冒頭の文から外す句（状態の行と経緯の欄に出るので、brief に含まれているとみなす）
const LEAD_DROPPED = [/担当の今の状態: [^・\n]*/g, /最後のコメント「[^」]*」/g, /担当のコメントはまだ無い/g];
const FULL_LABEL = Object.freeze({ Question: '問い（全文）', Details: '詳細（全文）', Options: '選択肢の説明（全文）' });
// brief を付けた card の節。新しいアプリは brief があると詳細の節（body）を出さないので、
// - 中身が全部 brief（と選択肢の説明の一行）に出ている body の節は、そのまま body で送る（新しいアプリは落とし、古いアプリは今までどおり出す）
// - brief に出ていない行が 1 つでもある body の節は、全文のまま body に full: true を付けて送る（見出しに「全文」。field にしない: field はボタンより下に回る。どちらの版でもボタンの上に全文が出る）
// actions: card の操作（description があれば、切っていない物だけを「選択肢: 説明」の形で出ている物に数える）
export function sectionsBeside(sections, brief, actions = []) {
  const list = Array.isArray(sections) ? sections : [];
  if (!brief || typeof brief !== 'object') return list;
  const shown = [brief.what, brief.history, brief.now, brief.ask].map(t => norm(str(t)));
  for (const a of Array.isArray(actions) ? actions : []) {
    const d = str(a?.description);
    if (d && !d.endsWith('…')) shown.push(norm(`${str(a.label)}${d}`));
  }
  const inBrief = t => { const n = norm(t); return !n || shown.some(s => s.includes(n)); };
  const covered = line => {
    if (inBrief(line)) return true;
    let rest = str(line);
    for (const re of LEAD_DROPPED) rest = rest.replace(re, '・');
    return rest.split(/[・。\n]/).every(seg => norm(seg).length < 2 || inBrief(seg));
  };
  return list.map(s => {
    if (s?.kind !== 'body') return s;
    const lines = str(s.text).split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.every(covered)) return s;
    // body のまま full を付ける: 新しいアプリは full の body を落とさず押すボタンの上に出す（前提はボタンより上・古いアプリは今までどおり）
    return { ...s, full: true, label: FULL_LABEL[s.label] || `${str(s.label) || '詳細'}（全文）` };
  });
}
