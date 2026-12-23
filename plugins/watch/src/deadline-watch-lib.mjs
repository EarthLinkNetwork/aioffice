import { stripBriefAll } from './library-brief-mark.mjs';

export const M = 60000; const H = 60 * M;
export const LIMITS = Object.freeze({ highMin: 360, criticalMin: 120, idleMin: 60, wakeGapMin: 60, maxWakes: 2, unacceptedMin: 60, unacceptedMaxDays: 7, maxCardsPerRun: 5, stuckGapMin: 60, ownWriteSec: 10, partialStreakMax: 3, urgentMin: 240, inferStaleMin: 1440, maxInferPerRun: 10 });
export const OPEN = Object.freeze(['backlog', 'todo', 'in_progress', 'blocked', 'in_review']);
export const CLOSED = Object.freeze(['done', 'cancelled']);
const RANK = { low: 0, medium: 1, high: 2, critical: 3 };
// 期限の 2 段（extend で数え直す段）と、期限に依らない段
export const DEADLINE_STAGES = Object.freeze(['risk', 'overdue']);
export const STAGES = Object.freeze(['risk', 'overdue', 'unaccepted']);

const LINE = /^期限: (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;
// 日本時間の「YYYY-MM-DD HH:MM」を ms に。繰り上がる日時（24:00・2 月 30 日）は読まない（作った時刻を日本時間に戻して同じ時だけ使う）
export function parseJst(s) {
  const m = LINE.exec(`期限: ${String(s ?? '').trim()}`);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const ms = Date.UTC(y, mo - 1, d, h, mi) - 9 * H;
  const b = new Date(ms + 9 * H);
  if (b.getUTCFullYear() !== y || b.getUTCMonth() !== mo - 1 || b.getUTCDate() !== d || b.getUTCHours() !== h || b.getUTCMinutes() !== mi) return null;
  return ms;
}
// 本文の 1 行目だけを読む（2 行目より後はメールの要約など外の人の文が入るため読まない）
export function parseDeadline(description) {
  const first = String(description ?? '').split('\n', 1)[0].replace(/\r$/, '');
  const m = LINE.exec(first);
  return m ? parseJst(first.slice(4)) : null;
}
export const jstText = ms => { const d = new Date(ms + 9 * H); const p = n => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };
// 1 行目を新しい期限にする。1 行目が期限の行なら置き換え、そうでなければ先頭に 1 行足す（元の本文を消さない・レビューの P3-a）
export function setDeadlineLine(description, ms) {
  const line = `期限: ${jstText(ms)}`;
  const s = String(description ?? '');
  const lines = s.split('\n');
  if (LINE.test(lines[0].replace(/\r$/, ''))) { lines[0] = line; return lines.join('\n'); }
  return s ? `${line}\n${s}` : line;
}

const ts = v => (typeof v === 'number' ? v : Date.parse(v ?? '')) || 0;
// 課題が最後に動いた時刻。見張り自身の書き込み（ownWriteAt）から 10 秒以内の updatedAt は動いたと見なさず、前に見た時刻を使う（改訂 1 の 4）
export function movedAt(issue, st = {}, lim = LIMITS) {
  const u = ts(issue?.updatedAt);
  if (st.ownWriteAt && u >= st.ownWriteAt && u - st.ownWriteAt <= lim.ownWriteSec * 1000) return st.seenMoveAt || 0;
  return u;
}
const leftText = min => (min >= 60 ? `${Math.floor(min / 60)} 時間${min % 60 ? `${min % 60} 分` : ''}` : `${Math.max(0, min)} 分`);

// 新しい段 stage を出す前に取り消す、開いているカードの段（stage が null なら取り消さない・改訂 1 の 1）
export const openStages = (st, stage) => (stage ? STAGES.filter(x => x !== stage && st?.open?.[x] && st?.cards?.[x]) : []);
export const hasOpenCard = st => STAGES.some(x => st?.open?.[x]);
// 1 つの課題の計画。st: state の課題の欄（無ければ {}）。stuckAt: stuck-issues が最後に起こした時刻（ms・無ければ 0）
// 返り値: { priority: 上げる先 | null, wake: bool, stage: 出す段 | null, cancel: 先に取り消すカードの id の配列 }
// due: 1 行目に期限の行が無い課題の推定の期限（inferDue の返り値の due）。1 行目の期限の行があればそちらを使う
export function planDeadline({ issue, st = {}, now, waiting = new Set(), stuckAt = 0, lim = LIMITS, due: given = null }) {
  const out = { priority: null, wake: false, stage: null, cancel: [] };
  const due = parseDeadline(issue?.description) ?? given;
  if (due == null || !OPEN.includes(issue.status) || st.stopped) return out;
  const leftMin = Math.floor((due - now) / M);
  // 優先度: 6 時間前で high・2 時間前で critical。下げない・同じなら書かない
  const want = leftMin < lim.criticalMin ? 'critical' : leftMin < lim.highMin ? 'high' : null;
  if (want && (RANK[issue.priority] ?? 1) < RANK[want]) out.priority = want;
  const done = st.done || {};
  // 期限を過ぎた段: 前の段のカードが開いていれば取り消してから出す（開いているかは state の open の印・答えを読んだら消える）
  if (leftMin < 0) {
    if (!done.overdue) out.stage = 'overdue';
    out.cancel = openStages(st, out.stage);
    return out;
  }
  if (leftMin >= lim.highMin) return out;
  // 起こし直し: blocked、または todo・in_progress で実行中の回が無く最後の更新から 60 分
  const wakes = st.wakes || 0; const wokeAt = st.wokeAt || 0;
  const idle = issue.status === 'blocked' || (['todo', 'in_progress'].includes(issue.status) && !issue.executionRunId && now - movedAt(issue, st, lim) >= lim.idleMin * M);
  const exempt = waiting.has(issue.id) || !!issue.executionRunId || (stuckAt && now - stuckAt < lim.stuckGapMin * M) || !issue.assigneeAgentId;
  if (idle && !exempt && wakes < lim.maxWakes && now - wokeAt >= lim.wakeGapMin * M) out.wake = true;
  // 間に合わない見込み: 2 時間前を切っても閉じていない、または 2 回起こしても動かない（最後の更新が 2 回目の起こしより前）
  const noMove = wakes >= lim.maxWakes && movedAt(issue, st, lim) <= wokeAt;
  if (!done.risk && (leftMin < lim.criticalMin || noMove)) out.stage = 'risk';
  out.cancel = openStages(st, out.stage);
  return out;
}

// 受けられていない課題: todo・作り手が秘書の担当か人・担当が作り手と別・作られて 60 分・まだ段を出していない
// （担当のコメントが無いかは、呼び手がこの関数で絞った後にコメントを読んで決める）
export const APP_CHAT_ORIGIN = 'plugin:aioffice.mobile:chat';
export function unacceptedCandidate({ issue, st = {}, now, secretaryIds = new Set(), lim = LIMITS }) {
  if (!issue || issue.status !== 'todo' || st.stopped || st.done?.unaccepted) return false;
  if (issue.originKind === APP_CHAT_ORIGIN) return false;
  if (!issue.assigneeAgentId) return false;
  const byAgent = issue.createdByAgentId; const byUser = issue.createdByUserId;
  if (!(byUser || (byAgent && secretaryIds.has(byAgent)))) return false;
  if (byAgent && byAgent === issue.assigneeAgentId) return false;
  if (hasOpenCard(st)) return false;
  const age = now - ts(issue.createdAt);
  return age >= lim.unacceptedMin * M && age <= lim.unacceptedMaxDays * 24 * H;
}
export const assigneeCommented = (issue, comments) => (comments || []).some(c => c && c.authorAgentId && c.authorAgentId === issue.assigneeAgentId);

// カードの中身（改訂 1 の 1）: 担当のいない課題（POST /companies/:id/issues）と、その上の問い（POST /issues/:id/interactions）
export const QUESTION_ID = 'deadline';
export const cardKey = (issueId, stage, n = 1) => `deadline-card:${issueId}:${stage}:${n}`.slice(0, 255);
// inferred: 推定の期限（inferDue の返り値・1 行目に期限の行がある時は使わない）
export function cardFor({ stage, issue, now, lastComment = '', uiBase = '', n = 1, inferred = null }) {
  const line = parseDeadline(issue.description);
  const guess = line == null && inferred?.due != null;
  const due = guess ? inferred.due : line;
  const prefix = (issue.identifier || '').split('-')[0] || '';
  const link = `${uiBase}/${prefix}/issues/${issue.identifier}`;
  // 題は切らずに全文で出す（「要対応: [Action Required]…」で切ると、何の依頼かが分からない・12-10 の TestFlight の AFjR_g4L。
  // mobile の確かめ（card-judge の truncated-ask）は「…」で切れた題・問いを差し戻す）
  const t = fullTitle(issue.title);
  const req = requestLines(issue.description);
  const title = stage === 'overdue' ? `期限を過ぎた: ${t}` : stage === 'risk' ? `期限まで${leftText(Math.floor((due - now) / M))}: ${t}` : `受けられていない: ${t}`;
  const why = String(lastComment || '').replace(/\s+/g, ' ').slice(0, 200) || '（担当のコメントはまだ無い）';
  const rec = recommendOf({ stage, issue, lastComment });
  const lead = leadOf({ stage, issue, now, due, guess, lastComment });
  // 前提（問いの helpText・アプリでは選択肢より上に出る）: 推奨とその理由・元の課題・期限の推定の訳・最後のコメントの続き。
  // 冒頭の文（lead・問いの文に置く）に出ている期限・状態・最後のコメントの頭は繰り返さない（同じ文が 2 回出ない・TestFlight の指摘 F2）。
  // 見張りの決まり文句は課題の本文（Paperclip の画面）にだけ置き、問いの前提には入れない
  const said = String(lastComment || '').replace(/\s+/g, ' ').trim();
  const detail = [
    `推奨: ${REC_LABEL[rec]}（${REC_WHY[rec]}）`,
    `元の課題: [${issue.identifier}](${link})（${String(issue.title || '').slice(0, 80)}）`,
    due == null ? '期限: 書かれていない' : guess ? `期限は推定: 本文の 1 行目に期限の行が無く、題と本文の「${inferred.word}」から見張りが出した` : '',
    [...said].length > LEAD_COMMENT_MAX ? `担当の最後のコメント（頭の 200 字）: ${why}` : '',
  ].filter(x => x !== '').join('\n');
  const footer = 'この課題は期限の見張りが作りました。下の問いに答えると、見張りが次の回（15 分以内）に扱い、この課題を閉じます。';
  // カードの課題の本文: 冒頭の文から始める（Paperclip の画面で開いた人にも、何が起きて何を聞いているかを先に出す）
  const description = `${lead}\n${detail}\n${footer}`;
  return {
    issue: { title, description, status: 'todo', assigneeAgentId: null, idempotencyKey: cardKey(issue.id, stage, n), allowDuplicate: true },
    interaction: {
      kind: 'ask_user_questions', title, continuationPolicy: 'none',
      // 問いの文: 冒頭の文 → 元の依頼の 1〜3 行（何を頼まれているか）→ 何を答えるか
      payload: { version: 1, questions: [{ id: QUESTION_ID, prompt: [lead, req.length ? `元の依頼: ${req.join(' / ')}` : '', `${issue.identifier}「${t}」をどうしますか`].filter(Boolean).join('\n'), helpText: detail.slice(0, 4000), selectionMode: 'single', required: true,
        options: [
          // 選ぶとどうなるかの一行（description・mobile の plugin がボタンの下の説明にする・80 字まで）
          { id: 'wait', label: REC_LABEL.wait + (rec === 'wait' ? '（推奨）' : ''), description: stage === 'overdue' ? REC_DO.waitOverdue : REC_DO.wait },
          { id: 'self', label: REC_LABEL.self + (rec === 'self' ? '（推奨）' : ''), description: REC_DO.self },
          // 候補に無い日時だけ自由記述の欄で書く。ラベルの括弧は「何を書くか」として入力欄の見出しになる（mobile の cards.mjs）
          ...extendChoices({ due, now }).map(x => ({ id: x.id, label: x.label, description: REC_DO.extendTo })),
          { id: 'extend', label: '別の日時に延ばす（例 12/25 18:00）', freeText: true, description: REC_DO.extend },
        ] }] },
    },
  };
}
// 状態の語（問いの冒頭の 1 行）
const STATUS_JA = { backlog: '未着手（backlog）', todo: '未着手（todo）', in_progress: '作業中（in_progress）', blocked: '止まっている（blocked）', in_review: '確認待ち（in_review）' };
const REC_LABEL = { wait: '担当に任せて待つ', self: '自分でやる' };
// 選択肢を選ぶとどうなるか（applyAnswer の扱いと同じ中身・各 80 字まで）
export const REC_DO = Object.freeze({
  wait: '担当に任せる。見張りはこの段の知らせを止め、次の段（期限切れなど）でまた聞く',
  waitOverdue: '担当に任せる。見張りはこの課題の期限切れの知らせをもう出さない',
  self: '見張りの起こし直しと知らせを止める。元の課題はあなたが進める',
  extend: '書いた日時に元の課題の期限を書き換え、見張りを数え直す。相手との約束に間に合うかを先に確かめる',
  extendTo: '元の課題の期限をこの日時に書き換え、見張りを数え直す。相手との約束に間に合うかを先に確かめる',
});
// 「期限を延ばす」の候補（選べる選択肢）。時刻は今の期限の時刻（期限が無ければ 18:00）、日は今日（日本時間）から 明日・3 日後・1 週間後。
// 今より前・今の期限より前になる候補は出さない。選択肢の id は延ばす先の日時（extend-YYYYMMDDHHMM・日本時間）で、答えた時にそのまま書く
export const EXTEND_PREFIX = 'extend-';
const WDAY_JA = '日月火水木金土';
export function extendChoices({ due = null, now }) {
  const t = due != null ? new Date(due + 9 * H) : null;
  const h = t ? t.getUTCHours() : 18; const mi = t ? t.getUTCMinutes() : 0;
  const d0 = new Date(now + 9 * H);
  const out = [];
  for (const [days, word] of [[1, '明日'], [3, '3 日後'], [7, '1 週間後']]) {
    const ms = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate() + days, h, mi) - 9 * H;
    if (ms <= now || (due != null && ms <= due)) continue;
    const d = new Date(ms + 9 * H); const p = n => String(n).padStart(2, '0');
    const id = `${EXTEND_PREFIX}${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
    out.push({ id, at: ms, label: `${word}（${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WDAY_JA[d.getUTCDay()]}）${p(d.getUTCHours())}:${p(d.getUTCMinutes())}）まで延ばす` });
  }
  return out;
}
// 選択肢の id（extend-YYYYMMDDHHMM）から延ばす先の日時（ms）。読めなければ null
export function extendChoiceAt(id) {
  const m = /^extend-(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(id ?? ''));
  return m ? parseJst(`${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`) : null;
}
// 自由記述の延ばす先: 「YYYY-MM-DD HH:MM」に加えて「YYYY/MM/DD HH:MM」「12/25 18:00」「12月25日 18時」「12/25」（時刻が無ければ今の期限の時刻・無ければ 23:59）。
// 年の無い日付は今年、今より前なら来年。「明日」などの言葉は読まない（候補の選択肢で選ぶ）
export function parseExtendText(raw, now, due = null) {
  const s = String(raw ?? '').normalize('NFKC').trim();
  if (!s) return null;
  const exact = parseJst(s);
  if (exact != null) return exact;
  const m = /^(?:(\d{4})\s*[-/年.]\s*)?(\d{1,2})\s*[-/月.]\s*(\d{1,2})\s*日?(?:\s*\([^)]*\))?(?:\s+|\s*の\s*)?(?:(\d{1,2})\s*(?::|時)\s*(\d{1,2})?\s*分?)?\s*(?:まで)?$/.exec(s);
  if (!m) return null;
  const t = due != null ? new Date(due + 9 * H) : null;
  const h = m[4] != null ? Number(m[4]) : t ? t.getUTCHours() : 23;
  const mi = m[4] != null ? Number(m[5] ?? 0) : t ? t.getUTCMinutes() : 59;
  const p = n => String(n).padStart(2, '0');
  const at = y => parseJst(`${y}-${p(Number(m[2]))}-${p(Number(m[3]))} ${p(h)}:${p(mi)}`);
  if (m[1] != null) return at(Number(m[1]));
  const y = new Date(now + 9 * H).getUTCFullYear();
  const ms = at(y);
  return ms != null && ms <= now ? at(y + 1) : ms;
}
// 冒頭の文に入れる担当の最後のコメントの長さ（これより長い時だけ、前提に頭の 200 字を出す）
const LEAD_COMMENT_MAX = 60;
const REC_WHY = {
  wait: '担当が動いているか、起こし直せば進む見込みがある',
  self: '担当が止まっていて、人の操作が要る見込みがある',
};
// 推奨の選び方: 担当の回が動いていれば「担当に任せて待つ」。止まっている（blocked）か、担当の最後のコメントが人の操作を求めている
// （「〇〇がやること: …」で「なし」以外）時は「自分でやる」。それ以外は「担当に任せて待つ」
export function recommendOf({ stage, issue, lastComment = '' }) {
  if (stage === 'unaccepted') return 'wait';
  if (issue?.executionRunId) return 'wait';
  if (issue?.status === 'blocked' || ownerTodoIn(lastComment)) return 'self';
  return 'wait';
}
// 問いの冒頭の文: 「期限 <日時> を<推定で>過ぎました。<担当の今の状態 1 行>」
export function leadOf({ stage, issue, now, due, guess = false, lastComment = '' }) {
  const head = stage === 'overdue' ? `期限 ${jstText(due)} を${guess ? '推定で' : ''}過ぎました。`
    : stage === 'risk' ? `期限 ${jstText(due)}${guess ? '（推定）' : ''}まで${leftText(Math.floor((due - now) / M))}で、間に合わない見込みです。`
      : '担当に割り当てられてから 60 分たっても、担当が何も書いていません。';
  const said = String(lastComment || '').replace(/\s+/g, ' ').trim();
  // 長いコメントは問いの文で切らない（切った文は「…」で終わり、何の話かが分からない）。前提（helpText）に頭の 200 字を出す
  const note = !said ? '・担当のコメントはまだ無い' : [...said].length <= LEAD_COMMENT_MAX ? `・最後のコメント「${said}」` : '・最後のコメントは下の前提に';
  return `${head}担当の今の状態: ${STATUS_JA[issue?.status] || issue?.status || '不明'}${note}`;
}
// 題の全文（空白を 1 つにそろえるだけで切らない）
export const fullTitle = title => String(title ?? '').replace(/\s+/g, ' ').trim();
// 元の依頼の 1〜3 行: 本文から、1 行目の期限の行・図書室の節・見張りの推定の節・引用・見出しの記号だけの行・空行を除いた先頭の行。
// 1 行が 160 字を超える時は、160 字の内の最後の「。」で切り、無ければ 160 字で切って「（以下略）」を付ける（「…」で終わらせない）
export const REQUEST_LINE_MAX = 160;
export function requestLines(description, n = 3) {
  const out = [];
  let inNote = false;
  const lines = stripBriefAll(description).split('\n');
  for (const [i, raw] of lines.entries()) {
    const l = raw.replace(/\r$/, '').trim();
    if (l === NOTE_BEGIN) { inNote = true; continue; }
    if (l === NOTE_END) { inNote = false; continue; }
    if (inNote || !l || (i === 0 && LINE.test(l)) || l.startsWith('>') || /^[#\-*_=|`\s]+$/.test(l) || /^<!--.*-->$/.test(l)) continue;
    const s = l.replace(/^#+\s*/, '');
    const cs = [...s];
    let line = s;
    if (cs.length > REQUEST_LINE_MAX) {
      const head = cs.slice(0, REQUEST_LINE_MAX).join('');
      const k = head.lastIndexOf('。');
      line = k >= REQUEST_LINE_MAX / 2 ? head.slice(0, k + 1) : `${head}（以下略）`;
    }
    out.push(line);
    if (out.length >= n) break;
  }
  return out;
}
// comments: 元の課題のコメント（どの順でもよい）。返り値: 'ask'（頼む）| 'wait'（頼んで 60 分の内）| null（今までどおり問いを出す）
export const REWRITE_WAIT_MIN = 60;
export const ownerNoneLatest = comments => {
  const c = (comments || []).filter(x => x && x.authorAgentId && todoLines(x.body).some(t => t.who === OWNER))
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))[0];
  return !!c && noAskNeeded(c.body);
};
export function rewriteFirst({ stage, issue, comments = [], lastComment = '', st = {}, now, lim = { rewriteWaitMin: REWRITE_WAIT_MIN } }) {
  if (stage === 'unaccepted' || !issue?.assigneeAgentId) return null;
  if (recommendOf({ stage, issue, lastComment }) !== 'self' || !ownerNoneLatest(comments)) return null;
  if (!st.rewriteAskedAt) return 'ask';
  return now - st.rewriteAskedAt < lim.rewriteWaitMin * M ? 'wait' : null;
}
// 書き直しの依頼（G5）を「やること: なし」の早期終了より先に見る（止まっている課題の最後のコメントが「なし」の時こそ食い違い・codex の 12-10 の P2）。
// 頼んで 60 分たっても「自分でやる」の推奨と「なし」が食い違ったままなら、早期終了で遮らずに問いを出す。推奨が「待つ」の時の「なし」は今までどおり問いを出さない
export function askGate({ stage, issue, comments = [], lastComment = '', st = {}, now, lim = { rewriteWaitMin: REWRITE_WAIT_MIN } }) {
  const rw = rewriteFirst({ stage, issue, comments, lastComment, st, now, lim });
  if (rw) return rw;
  const unresolved = !!st.rewriteAskedAt && stage !== 'unaccepted' && !!issue?.assigneeAgentId && recommendOf({ stage, issue, lastComment }) === 'self' && ownerNoneLatest(comments);
  if (!unresolved && noAskNeeded(lastComment)) return 'no-ask';
  return 'card';
}
export const REWRITE_ASK = [
  '期限の見張り: この課題は期限を過ぎた（または間に合わない見込みの）まま止まっています。担当の報告には「持ち主がやること: なし」とありますが、止まっているので見張りは持ち主に「自分でやる」を勧めようとしています。',
  '持ち主の操作が要るなら、何を・どこで（URL）・なぜ・期限・元の依頼の要点を全文で書いた判断カードを、この課題に出してください。要らないなら、理由と次にすることを書いて進めるか閉じてください。',
  '60 分たっても書き直されなければ、見張りが持ち主に問いを出します（期限の見張り）。',
].join('\n');
// 期限のある外の作業（Qiita のアドベントカレンダーの枠への記事の登録など）が期限を過ぎた・近い時は、持ち主に聞く前に担当へ
// 「相手の画面や API で済んだかを確かめ、済んでいれば証拠を書いて閉じる」を頼む（元の課題へのコメント・本体が担当を課題つきで起こす）。
// 担当を起こせない（先に片付ける課題がある・コメントが断られた）・返事が無い・持ち主の操作は要らないと書いた時は、持ち主へ知らせず
export const VERIFY_WAIT_MIN = 60;
// GET /issues/:id の blockedBy の状態で見る
export const cannotWake = issue => (Number(issue?.blockerAttention?.unresolvedBlockerCount) || 0) > 0
  || (Array.isArray(issue?.blockedBy) && issue.blockedBy.some(b => b && !CLOSED.includes(b.status)));
// 段 stage の確かめの依頼をいつ出したか。ほかの段の依頼が待つ時間の内なら、それを使う（risk の依頼の直後に期限を過ぎた時に 2 回頼まない）
export function verifyAskedAt(st = {}, stage, now, lim = { verifyWaitMin: VERIFY_WAIT_MIN }) {
  const v = st.verify || {};
  if (v[stage]) return v[stage];
  const recent = Object.values(v).filter(t => typeof t === 'number' && now - t < lim.verifyWaitMin * M).sort((a, b) => b - a)[0];
  return recent ?? null;
}
// 段 stage を出す前の扱い。返り値 { act, why }:
//   act 'card'（今までどおり問いを出す）・'ask'（担当に確かめを頼む）・'wait'（頼んで待つ時間の内・担当の回が動いている）・
//   'ai-log'（持ち主に聞かず AI の見張りの記録に残す。why: 'cannot-wake' | 'no-reply' | 'no-owner-op'）
// comments: 元の課題のコメント（頼んだ後の担当のコメントを見る時だけ要る）
export function verifyStep({ stage, issue, st = {}, comments = [], now, lim = { verifyWaitMin: VERIFY_WAIT_MIN } }) {
  if (!DEADLINE_STAGES.includes(stage) || !issue?.assigneeAgentId) return { act: 'card', why: null };
  const askedAt = verifyAskedAt(st, stage, now, lim);
  if (askedAt == null) return cannotWake(issue) ? { act: 'ai-log', why: 'cannot-wake' } : { act: 'ask', why: null };
  if (now - askedAt < lim.verifyWaitMin * M || issue.executionRunId) return { act: 'wait', why: null };
  const after = (comments || []).filter(c => c && c.authorAgentId && c.authorAgentId === issue.assigneeAgentId && (Date.parse(c.createdAt) || 0) > askedAt)
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  if (!after.length) return { act: 'ai-log', why: 'no-reply' };
  return ownerTodoIn(after[0].body) ? { act: 'card', why: null } : { act: 'ai-log', why: 'no-owner-op' };
}
export const VERIFY_MARK = '<!-- deadline-watch:verify -->';
export function verifyAsk({ stage, due }) {
  const when = due == null ? '' : stage === 'overdue' ? `期限 ${jstText(due)} を過ぎました` : `期限 ${jstText(due)} に間に合わない見込みです`;
  return [
    `期限の見張り: この課題は${when || '期限が近い・過ぎています'}。持ち主に聞く前に、担当が確かめてください。`,
    '1. 相手の画面・API・メール（相手のサイトの登録の画面・受付の画面・Gmail の送信済みなど）で、この作業がもう済んでいるかを確かめる。',
    '2. 済んでいれば、確かめた証拠（URL・受付番号・Gmail の message id・画面の path）を「済んだ証拠: …」の 1 行で書いて done にする（送信なら「送った証拠: …」）。',
    '3. 済んでいなければ、自分でできる所まで進める。持ち主の操作が本当に要る時だけ「持ち主がやること: <何を・どこで（URL）・なぜ>」を書く（要らなければ「持ち主がやること: なし」）。',
    `${VERIFY_WAIT_MIN} 分たって持ち主の操作が要ると書かれていなければ、見張りは持ち主に聞かず、AI の見張りの記録に残します（期限の見張り）。`,
    VERIFY_MARK,
  ].join('\n');
}
export const AI_LOG_WHY = Object.freeze({
  routine: 'AI の定期の仕事（持ち主に聞かず AI が直して報告する・決まり L1c3d0ff0）',
  'cannot-wake': '担当を起こしても動けない（先に片付ける課題が開いている）',
  'verify-failed': '担当に確かめを頼むコメントが断られた',
  'no-reply': `確かめを頼んで ${VERIFY_WAIT_MIN} 分、担当の返事が無い`,
  'no-owner-op': '担当の返事に、持ち主の操作が要るとは書かれていない',
  unaccepted: '担当に割り当てられてから返事が無い（持ち主に聞かず担当を起こし直す）',
  fixed: 'AI に回した課題が閉じた（直した報告の跡）',
});
export function aiLogRecord({ issue, companyId, stage, why, due = null, now, detail = '' }) {
  return { at: new Date(now).toISOString(), companyId, issueId: issue.id, identifier: issue.identifier, title: String(issue.title || '').slice(0, 80), status: issue.status, stage, why, reason: AI_LOG_WHY[why] || why, due: due == null ? null : jstText(due), ...(detail ? { detail: String(detail).slice(0, 200) } : {}) };
}

// ---- 記録した後に AI が直す・直らなければ鳴らす（独立レビューの P2・決まり L1c3d0ff0「AI が直して報告する」） ----
// 持ち主に聞かない代わりに、見張りは次のように AI を動かす（記録のファイルを置くだけで終わらない）:
// - 定期の仕事・返事が無い・持ち主の操作は要らない・受けられていない: 元の課題へ「AI の直し」のコメントを今の状態のまま付ける（本体が担当を課題つきで起こす）。
// - 起こせない（先に片付ける課題が開いている）: 止めている課題（blockerAttention.terminalBlockerIssueId など）の担当に、止めている課題を片付けるか、
//   元の課題の作業が相手の画面で済んでいるかを確かめて閉じるよう頼む（止めている課題 1 つに 24 時間に 1 回・元の課題を並べて）。段の印は立てず、
//   止めている課題が閉じれば次の回に元の課題へ確かめを頼み直す（verifyStep の 'ask'）。
// - 頼んで AI_FIX_RING_H 時間たっても元の課題が開いたまま（受けられていないは todo のまま動かない）・頼めなかった時は、heartbeat の記録
// - 元の課題が閉じたら、AI の見張りの記録に why 'fixed' の行を足す（直した報告の跡）。
export const AI_FIX_RING_H = 24;
export const AI_FIX_MARK = '<!-- deadline-watch:ai-fix -->';
const AI_FIX_BODY = {
  routine: 'この課題は AI の定期の仕事です。持ち主には聞きません。この回の仕事を終えて done にしてください。後の回に置き換わって要らなければ、理由を書いて cancelled にしてください。',
  'no-reply': '確かめの依頼に返事がありませんでした。持ち主には聞きません。相手の画面・API で済んだかを確かめ、済んでいれば「済んだ証拠: …」を書いて done に、済んでいなければ自分で進めてください。',
  'no-owner-op': '持ち主の操作は要らないとの返事でした。持ち主には聞きません。自分で進めて閉じてください（済んでいれば「済んだ証拠: …」を書いて done）。',
  unaccepted: '担当に割り当てられてから返事がありません。持ち主には聞きません。受けて着手し、進み具合をこの課題にコメントで書いてください。',
};
export function aiFixAsk({ stage, why, due = null }) {
  const when = due == null ? '' : stage === 'overdue' ? `期限 ${jstText(due)} を過ぎています。` : stage === 'risk' ? `期限 ${jstText(due)} に間に合わない見込みです。` : '';
  return [
    `期限の見張り（AI の直し）: ${when}${AI_FIX_BODY[why] || AI_FIX_BODY['no-reply']}`,
    '終えられない理由があれば「AI の直し: できない: <理由>」を書いてください。',
    `${AI_FIX_RING_H} 時間たってもこの課題が${stage === 'unaccepted' ? '動かなければ' : '開いていれば'}、見張りは AI の止まりとして鳴らし、管理者 が直します（期限の見張り）。`,
    AI_FIX_MARK,
  ].join('\n');
}
// 止めている課題の id（一覧の blockerAttention の根の課題 → 直の課題 → GET /issues/:id の blockedBy の開いた物の順）。無ければ null
export const blockerIdOf = issue => issue?.blockerAttention?.terminalBlockerIssueId || issue?.blockerAttention?.directBlockerIssueId
  || (Array.isArray(issue?.blockedBy) ? issue.blockedBy.find(b => b && !CLOSED.includes(b.status))?.id : null) || null;
export const BLOCKER_ASK_GAP_H = 24;
export const BLOCKER_MARK = '<!-- deadline-watch:blocker -->';
// 止めている課題の担当への依頼（blocked: 待たされている期限の課題の配列 [{ identifier, title, due, stage }]）
export function blockerAsk({ blocked }) {
  const rows = blocked.map(b => `- ${b.identifier}「${fullTitle(b.title)}」${b.due == null ? '' : `（期限 ${jstText(b.due)}${b.stage === 'overdue' ? ' を過ぎた' : ''}）`}`);
  return [
    '期限の見張り（AI の直し）: この課題が開いているため、下の期限のある課題の担当を起こせません。持ち主には聞きません。',
    ...rows,
    '1. この課題を進めて片付ける（片付けば、見張りが次の回に上の課題の担当へ確かめを頼み直します）。',
    '2. 上の課題の作業が、この課題を待たずに相手の画面・API で済んでいるかを確かめる。済んでいれば、その課題に「済んだ証拠: …」を書いて done にする。この課題を待つ必要が無ければ、その課題の先に片付ける課題からこの課題を外す。',
    `片付けられない理由があれば「AI の直し: できない: <理由>」を書いてください。${AI_FIX_RING_H} 時間たっても上の課題が止まったままなら、見張りは AI の止まりとして鳴らし、管理者 が直します（期限の見張り）。`,
    BLOCKER_MARK,
  ].join('\n');
}
// 止めている課題に今頼むか（同じ課題へは BLOCKER_ASK_GAP_H 時間に 1 回。前に頼んだ時に無かった期限の課題が増えた時は頼み直す）
export function blockerAskDue({ prev, identifiers, now, gapH = BLOCKER_ASK_GAP_H }) {
  if (!prev?.at) return true;
  if (now - prev.at >= gapH * H) return true;
  const asked = new Set(prev.identifiers || []);
  return identifiers.some(x => !asked.has(x));
}
// AI に回した後の積み残し（鳴らす物）。st: state の課題の欄・due: 今の期限（ms・無ければ null）。
// 返り値: [{ identifier, stage, why, since, failed }]
export function aiPendingOf({ issue, st = {}, now, due = null, lim = LIMITS, ringH = AI_FIX_RING_H }) {
  if (!issue || !OPEN.includes(issue.status)) return [];
  const out = [];
  const late = at => now - at >= ringH * H;
  for (const [s, f] of Object.entries(st.aiFix || {})) {
    if (!f || typeof f.at !== 'number') continue;
    if (s === 'unaccepted') { if (issue.status !== 'todo' || movedAt(issue, st, lim) > f.at) continue; }
    // 期限が延びて段に当たらなくなった（overdue は期限より前・risk は 6 時間より前）物は鳴らさない
    else if (due == null || (s === 'overdue' ? due > now : due - now >= lim.highMin * M)) continue;
    if (f.failed || late(f.at)) out.push({ identifier: issue.identifier, stage: s, why: f.why, since: f.at, failed: !!f.failed });
  }
  for (const [s, b] of Object.entries(st.blockerAsk || {})) {
    if (!b || typeof b.at !== 'number' || !cannotWake(issue)) continue;
    if (b.failed || late(b.at)) out.push({ identifier: issue.identifier, stage: s, why: 'cannot-wake', since: b.at, failed: !!b.failed, blocker: b.blockerIdentifier || null });
  }
  return out;
}
export const aiPendingText = (p, now) => `${p.identifier} ${p.stage} ${p.why}${p.blocker ? `（止めている課題 ${p.blocker}）` : ''} ${p.failed ? '頼めなかった' : `頼んで ${Math.floor((now - p.since) / H)} 時間`}`;

// 題を n 字までにする。語の途中（英数字・# の続き）では切らず、区切り（空白・句読点・括弧）で切って「…」を付ける
const BREAK = /[\s、。・,，:：;；「」『』()（）［］\[\]【】/|！!？?]/u;
const WORDCH = /[A-Za-z0-9#_.\-]/;
export function shortTitle(title, n = 30) {
  const s = String(title ?? '').replace(/\s+/g, ' ').trim();
  const all = [...s];
  if (all.length <= n) return s;
  const cs = all.slice(0, n - 1);
  let end = cs.length;
  // 区切りがあれば、その手前で切る（後ろ半分にある時だけ・前すぎると題が読めないため）
  for (let k = cs.length - 1; k >= Math.floor(n / 2); k--) if (BREAK.test(cs[k])) { end = k; break; }
  // 区切りが無く英数字の語の途中なら、その語の頭まで戻る（語が先頭から続く時は戻れないのでそのまま）
  if (end === cs.length && WORDCH.test(cs[end - 1]) && WORDCH.test(all[end])) {
    let k = end; while (k > 0 && WORDCH.test(cs[k - 1])) k--;
    if (k > 0) end = k;
  }
  return `${cs.slice(0, end).join('').replace(/[\s、・,，:：]+$/u, '')}…`;
}
// 担当のコメントが、人の操作を求めている（「〇〇がやること: …」で「なし」以外）か・要らないと言っている（「〇〇がやること: なし」）か。
const TODO_LINE = /^(?:\*\*)?([^\s:：*]{1,12})がやること(?:\*\*)?[:：]\s*(.*)$/;
const todoLines = c => String(c || '').split('\n').map(x => TODO_LINE.exec(x.trim())).filter(Boolean).map(r => ({ who: r[1], what: r[2].replace(/\*\*/g, '').trim() }));
export const ownerTodoIn = c => todoLines(c).some(x => x.what && !/^なし/.test(x.what));
const OWNER = '持ち主';
export const noAskNeeded = c => {
  const mine = todoLines(c).filter(x => x.who === OWNER);
  return mine.some(x => /^なし/.test(x.what)) && !mine.some(x => x.what && !/^なし/.test(x.what));
};
export const RESOLVED = new Set(['answered', 'accepted', 'rejected']);
export const GONE = new Set(['cancelled', 'expired', 'failed', 'withdrawn', 'skipped']);

// 答えの扱い（改訂 1 の 1）。it: カードの課題の問い（GET /issues/:id/interactions の 1 件・無ければ null）。closed: カードの課題が人に閉じられた
// 返り値: { st: 新しい課題の欄, settled: 答えが決まったか（カードの課題を閉じる）, extendTo?: 延ばした期限（ms）, description?: 元の課題の新しい本文（渡した issue の本文から作る。
//   本体は一覧の切られた本文で書かないよう、GET /issues/:id の全文に setDeadlineLine(全文, extendTo) をかけ直して書く）, comment?: 元の課題に書く文, said?: カードの課題に書く文 }
export function applyAnswer({ st, stage, it, closed = false, issue, now }) {
  const next = { ...st, open: { ...(st.open || {}) }, done: { ...(st.done || {}) }, cards: { ...(st.cards || {}) } };
  const status = it?.status;
  if (!closed && !RESOLVED.has(status) && !GONE.has(status)) return { st, settled: false };
  delete next.open[stage];
  if (closed || GONE.has(status)) return { st: next, settled: true, said: `問いが答えられずに終わった（${closed ? 'この課題が閉じられた' : status}）ので、担当に任せて待つと同じに扱います。期限を延ばす時は、元の課題の本文の 1 行目を新しい期限に書き換えてください（見張りは新しい期限で優先度を上げ直します。起こし直しの回数と、前の期限で出した段の知らせは数え直しません）。` };
  const a = (Array.isArray(it.result?.answers) ? it.result.answers : [])[0] || {};
  const choice = (Array.isArray(a.optionIds) ? a.optionIds : [])[0];
  if (choice === 'self') { next.stopped = true; return { st: next, settled: true, said: '自分でやる: この課題の起こし直しと知らせを止めました。' }; }
  const picked = typeof choice === 'string' && choice.startsWith(EXTEND_PREFIX);
  if (choice === 'extend' || picked) {
    // 選んだ候補（extend-YYYYMMDDHHMM）はその日時、自由記述は parseExtendText で読む（時刻の無い日付は今の期限の時刻）
    const raw = picked ? choice : String(a.otherText ?? '').trim();
    const ms = picked ? extendChoiceAt(choice) : parseExtendText(raw, now, parseDeadline(issue?.description));
    if (ms == null || ms <= now) return { st: next, settled: true, said: `期限を延ばす答えの日時が${picked && ms != null ? 'もう過ぎていた' : '読めなかった'}（「${raw.slice(0, 40)}」・日本時間で今より後の日時）。担当に任せて待つと同じに扱います。`, comment: `期限を延ばす答えの日時が${picked && ms != null ? 'もう過ぎていた' : '読めなかった'}（「${raw.slice(0, 40)}」）。期限はそのままです（期限の見張り）。` };
    // 数え直すのは期限の 2 段だけ（受けられていないの段は残す）。担当への確かめの依頼・AI の記録の印も数え直す
    for (const x of DEADLINE_STAGES) { delete next.done[x]; delete next.cards[x]; delete next.open[x]; }
    delete next.verify; delete next.aiLogged;
    next.wakes = 0; next.wokeAt = 0; next.round = (next.round || 1) + 1;
    return { st: next, settled: true, extendTo: ms, description: setDeadlineLine(issue?.description, ms), comment: `持ち主の答えで期限を ${jstText(ms)} に延ばしました（期限の見張り）。`, said: `期限を ${jstText(ms)} に延ばしました。` };
  }
  return { st: next, settled: true, said: '担当に任せて待つ: この段の知らせはもう出しません。' };
}


// ---- 1 行目に期限の行が無い課題の期限の推定（台帳 deadline-line-infer-v1） ----
// 担当が 1 行目の期限の行を書き忘れた課題を、題と本文の期限の言葉から拾う。基準の「今日」は課題の作成日（日本時間）。
// - 「今日中」「本日中」「今日まで」「EOD」「COB」→ 作成日の 23:59。指示書（kit/agents/mail.md ほかの「## 期限の行」）の「今日中 = その日の 23:59」と揃える
//   （業務の終わり 18:00 にすると、担当が書く期限の行と推定とで同じ言葉の期限が食い違う。6 時間前（17:59）で high・2 時間前（21:59）で
//   critical とカードになるので、23:59 でも夕方には動き出す）
// - 「明日中」「明日まで」→ 翌日の 23:59。「明後日中」「明後日まで」→ 2 日後の 23:59
// - 「今週中」「今週まで」「今週末まで」→ 作成した週（月曜始まり）の金曜の 23:59（土日に作った課題はその週の日曜の 23:59）
// - 「月末まで」「今月末まで」「今月中」→ 作成月の末日の 23:59
// - 「中旬」（今月中旬・今週中旬・12月中旬まで）は読まない。中旬は 11〜20 日の幅の言い方で、期限の日を 1 つに決められない
//   （20 日に決めると早めの依頼を遅く、10 日に決めると早く見張る）。「今月中旬に打ち合わせ」のような予定の言い方も多い。
//   読まなければ、これまでどおり見張りに乗らないだけで、誤ったカードは出ない。期限が要る仕事は担当が 1 行目に期限の行を書く
// - 曜日（「金曜まで」「来週の月曜日中」）→ その曜日の 23:59（作成日がその曜日なら当日）。「金曜の17時まで」はその曜日の時刻
// - 日付・時刻は、後ろに「まで・迄・中・必着・厳守・締切」、または前に「締切・〆切・期限・納期・期日」がある時だけ読む
//   （「11/30 の打ち合わせ」のような予定の日付を期限と取り違えない）。日付だけなら 23:59、時刻だけなら作成日のその時刻。
//   日付の後ろの曜日の括弧（「12月3日（水）17時」「12/3(水) 17:00」）は飛ばして読む。「期限:12/3」のように区切りの後に空白が無くても読む
// - 「至急」「大至急」「急ぎ」「ASAP」→ 作成から 4 時間（LIMITS.urgentMin）。2 時間前のカード（criticalMin）より前に、
//   起こし直し 2 回（60 分おき）の間が取れる長さ。急ぎの仕事を夜中まで待たない
// - 読まない: 引用の行（> で始まる）・署名の区切り（「--」や 4 字以上の線「----」「━━━━」など）より下・見張りが足した知らせの節・
//   作成より前の日時・否定（急ぎません・今日中でなくて・急ぎの用件ではありません）・条件（お急ぎの場合は・急ぎの際は）・
//   「お急ぎ」（メールの決まり文句）・過去の意味の「今日まで」（今日までありがとうございました・本日まで大変お世話になりました）
// 返り値: { due: ms, word: 拾った言葉 } | null（いくつもあれば、いちばん早い期限）
const SIG = /^\s*(?:--\s*|[-ー―─━=＝_*]{4,}\s*)$/;
// 見張りが本文の終わりに足す知らせの節（推定の対象にしない・1 課題 1 回の印）
export const NOTE_BEGIN = '<!-- deadline-infer:begin -->';
export const NOTE_END = '<!-- deadline-infer:end -->';
// 言葉の直後の否定（今日中でなくて・至急ではございません・今日中の対応は不要）
const NEG = /^\s*(?:で(?:は|も)?な|じゃな|でなく|でなけれ|では(?:ありません|ございません)|でございません|じゃありません|ません|ない|(?:の(?:対応|返信|返事|提出|回答))?(?:は)?(?:不要|いりません|要りません))/;
// 急ぎの言葉の直後の否定と条件。「の」の後の名詞（漢字・カタカナ 6 字まで）を挟んでもよい（急ぎの用件ではありません・急ぎの場合は・急ぎの返信は不要です）
const URGENT_NOT = /^\s*(?:の[おご]?[\p{Script=Han}\p{Script=Katakana}ー]{1,6})?\s*(?:(?:は|も)?(?:不要|いりません|要りません)|で(?:は|も)?な|じゃな|では(?:ありません|ございません)|でございません|じゃありません|ません|ない|の?(?:場合|際|時|とき|折)|なら|でしたら|であれば|でなけれ)/u;
// 過去の意味の「今日まで」（後ろがお礼・続けてきたこと・過去の形）
const PAST = /^\s*[、,]?\s*(?:\(\s*)?(?:大変|本当に|長らく|長い間|色々|いろいろ)?\s*(?:ありがと|お世話|お疲れ|続け|続い|頑張|がんば|努め|勤め|働い|働き|過ごし|生き|やって|来ま|来た|来られ|でした|ました|の(?:経緯|経過|ご支援|お付き合い|ご愛顧|間))/;
const AFTER = /^\s*(?:の|頃|ごろ)?\s*(?:まで|迄|中(?!旬)|必着|厳守|締切|締め切り|〆切)/;
const BEFORE = /(?:締切|締め切り|〆切|期限|納期|期日)\s*(?:は|[:：])?\s*$/;
const DATE = String.raw`(?:(?:(\d{4})[年/.-])?(\d{1,2})[月/-](\d{1,2})日?|(\d{1,2})日)`;
const WDAY = String.raw`(?:\s*\(\s*[月火水木金土日](?:曜日?)?\s*\))?`;
const TIME = String.raw`(?:(午前|午後|AM|PM|am|pm)\s*)?(\d{1,2})(?:時(?:(\d{1,2})分|(半))?|:(\d{2}))`;
// 前が数字・区切り（/ . -）なら読まない。コロンは前が数字の時だけ（「12:30」の中の「30」は読まず、「期限:12/3」は読む）
const STAMP = new RegExp(String.raw`(?<![\d/.-])(?<!\d:)(?:${DATE}${WDAY}(?:\s*(?:の\s*)?${TIME})?|${TIME})`, 'g');
const WD = '日月火水木金土'; // getUTCDay の順
const WEEKDAY = /(?:(来週|今週)\s*の?\s*)?([月火水木金土日])曜(?:日)?/g;
const WEEKDAY_BEFORE = /(?:(来週|今週)\s*の?\s*)?([月火水木金土日])曜(?:日)?\s*の?\s*$/;
const WORDS = [
  { re: /(?:今日|本日)(?:中|まで)/g, at: b => dayAfter(b, 0, 23, 59), past: true },
  { re: /明日(?:中|まで)/g, at: b => dayAfter(b, 1, 23, 59) },
  { re: /明後日(?:中|まで)/g, at: b => dayAfter(b, 2, 23, 59) },
  { re: /\b(?:EOD|E\.O\.D\.?|COB)\b/gi, at: b => dayAfter(b, 0, 23, 59) },
  // 今週: 金曜の 23:59（土日に作ったらその週の日曜）
  { re: /今週末?(?:中(?!旬)|まで|迄)/g, at: b => dayAfter(b, b.dow === 6 ? 1 : b.dow === 0 ? 0 : 5 - b.dow, 23, 59) },
  // 月末: 作成月の末日（翌月 1 日の前の日）
  { re: /(?:今月末|月末)(?:まで|迄|中|締め|締切|〆)|今月(?:中(?!旬)|いっぱい)/g, at: b => Date.UTC(b.y, b.mo, 0, 23, 59) - 9 * H },
];
const URGENT = /大至急|至急|(?<!お)急ぎ|ASAP|asap/g;
// 引用・署名・見張りの知らせの節を除いた文（題を先頭の行として足す）。全角の数字・コロン・括弧は NFKC で半角にする
export function deadlineText(issue) {
  const out = [String(issue?.title ?? '')];
  let inNote = false;
  for (const raw of stripBriefAll(issue?.description).split('\n')) {
    const l = raw.replace(/\r$/, '');
    if (l.trim() === NOTE_BEGIN) { inNote = true; continue; }
    if (l.trim() === NOTE_END) { inNote = false; continue; }
    if (inNote) continue;
    if (SIG.test(l)) break;
    if (/^\s*[>＞]/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').normalize('NFKC');
}
const jstParts = ms => { const d = new Date(ms + 9 * H); return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), dow: d.getUTCDay() }; };
// 日本時間の年月日時分を ms に（2 月 30 日のような繰り上がる日は null）
const mk = (y, mo, d, h, mi) => { const ms = Date.UTC(y, mo - 1, d, h, mi) - 9 * H; const p = jstParts(ms); return p.y === y && p.mo === mo && p.d === d ? ms : null; };
// 作成日から days 日後の日本時間 h:mi（月末の繰り上がりは暦どおり）
const dayAfter = (base, days, h, mi) => Date.UTC(base.y, base.mo - 1, base.d + days, h, mi) - 9 * H;
// 作成日から、その曜日（「来週」なら次の週の月曜始まりの週の）までの日数。作成日がその曜日なら 0
const daysTo = (base, wd, week) => {
  const target = WD.indexOf(wd);
  if (week !== '来週') return (target - base.dow + 7) % 7;
  const toMonday = (8 - base.dow) % 7 || 7;
  return toMonday + ((target + 6) % 7);
};
// 保証すること（ADR-0162 の進め方で範囲を狭めた・日本語の言い回しは兄弟が無限にあるので、語の形を足して塞がない）:
//      句 = 読点・句点・カンマ・改行で区切った範囲。括弧の中は別の句（括弧の中が印だけの「（済）」「（完了済み）」は外の句に数える）。
//  (2) その時、題と本文のほかの行から、同じ日（日本時間）の日付（STAMP）も拾わない。
//  (3) それ以外（1 行目に印が無い・印と日付が別の句・今日中・至急・曜日などの言葉）は、この印を入れる前と同じに読む。
// 保証しないこと: 1 行目以外の行の終わった印（今までどおり読む・終わった仕事の日付を期限と読むことはあり得る・受け入れる限界）。
// 終わった印の一覧（小さく保つ）: 「完了済み」「完了済」「済み」「（済）」「完了しました」「発送完了」「受取完了」。
// 印のすぐ後ろが「に」「と」など（「対応済みにしてください」）は依頼の形として数えない。「完了しました」以外は、すぐ前が「に」（「12/3中に発送完了」）でも数えない
// 「完了しました」に「ら」「か」が続く形（「完了しましたら12/3までに連絡」「完了しましたか確認」）は依頼・問いとして数えない。
// そのため「完了しましたから確認ください」「完了しましたらしい」も印から外れ、期限として読む（終わった仕事に問いが 1 回出うる・受け入れる限界・語の形を足して塞がない）
const DONE_MARK = /(?:完了しました(?![らか])|[(（](?:完了済み?|済み?)[)）]|(?<!に\s*)(?:完了済み?|(?<![返決経弁救共未完])済み|発送完了|受取完了)(?=$|\s|の|で[すし]|[)）」』】・:!?]))/u;
const DONE_ONLY = /^\s*(?:完了済み?|済み?|完了しました|発送完了|受取完了)\s*$/u;
// 1 行目を句に分ける。ids は文字ごとの句の番号（区切り・括弧そのものは -1）、text(id) はその句の文（ほかの句の文字は空白）
function clausesOf(line) {
  const chars = [...line];
  const ids = new Array(chars.length).fill(-1);
  let next = 0; const stack = [next++];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === '(' || ch === '（') {
      const close = chars.slice(i + 1).findIndex(c => c === ')' || c === '）');
      // 括弧の中が印だけなら外の句のまま（「12/3まで（完了済み）」）
      if (close >= 0 && DONE_ONLY.test(chars.slice(i + 1, i + 1 + close).join(''))) { for (let k = i; k <= i + 1 + close; k++) ids[k] = stack[stack.length - 1]; i += 1 + close; continue; }
      stack.push(next++); continue;
    }
    if (ch === ')' || ch === '）') { if (stack.length > 1) stack.pop(); continue; }
    if (/[、。,，]/.test(ch)) { stack[stack.length - 1] = next++; continue; }
    ids[i] = stack[stack.length - 1];
  }
  return { chars, ids, text: id => chars.map((c, i) => (ids[i] === id ? c : ' ')).join('') };
}
// 1 行目の from..to（文字の位置）の日付が、終わった印と同じ句にあるか
function doneInFirstLine(cl, from, to) {
  const id = cl.ids[from];
  if (id == null || id < 0) return false;
  for (let k = from; k < to; k++) if (cl.ids[k] !== id) return false;
  return DONE_MARK.test(cl.text(id));
}
const jstDay = ms => { const p = jstParts(ms); return `${p.y}-${p.mo}-${p.d}`; };
// STAMP の 1 つを日本時間の ms に（読めない日付・時刻は null）。lead は時刻の前の曜日（「金曜の」）
function stampAt(m, before, base, created) {
  // 組は 日付(4)・日付に続く時刻(5)・時刻だけ(5) の順。時刻は どちらか読めた方
  const [, y0, mo0, d0, dOnly, ...t] = m;
  const [ap, h0, mi0, half, mi1] = t[1] != null ? t.slice(0, 5) : t.slice(5, 10);
  let h = 23, mi = 59;
  if (h0 != null) {
    h = Number(h0); mi = mi1 != null ? Number(mi1) : mi0 != null ? Number(mi0) : half ? 30 : 0;
    if (/午後|pm/i.test(ap || '') && h < 12) h += 12;
    if (h > 23 || mi > 59) return null;
  }
  let ms = null; let lead = '';
  if (mo0 != null) {
    const mo = Number(mo0); const d = Number(d0);
    if (y0 != null) ms = mk(Number(y0), mo, d, h, mi);
    else {
      ms = mk(base.y, mo, d, h, mi);
      // 年をまたぐ（12 月に作った課題の「1/5 まで」）時だけ翌年（半年以内）。それ以外の作成より前の日付は過去の話として読まない
      if (ms != null && ms < created && mo < base.mo) { const n = mk(base.y + 1, mo, d, h, mi); ms = n != null && n - created <= 183 * 24 * H ? n : null; }
    }
  } else if (dOnly != null) {
    // 「30日まで」: 作成月のその日。作成日より前の日なら翌月（11/28 に書いた「5日まで」は 12/5）
    const d = Number(dOnly);
    ms = d >= base.d ? mk(base.y, base.mo, d, h, mi) : mk(base.mo === 12 ? base.y + 1 : base.y, base.mo === 12 ? 1 : base.mo + 1, d, h, mi);
  } else {
    // 時刻だけ: 作成日のその時刻。直前が「明日の」「明後日の」ならその日、曜日（「金曜の」「来週月曜日」）ならその曜日
    const wd = WEEKDAY_BEFORE.exec(before);
    const shift = /明後日の?\s*$/.test(before) ? 2 : /明日の?\s*$/.test(before) ? 1 : wd ? daysTo(base, wd[2], wd[1]) : 0;
    if (wd && !/明後?日の?\s*$/.test(before)) lead = wd[0].trim();
    ms = dayAfter(base, shift, h, mi);
  }
  return ms == null ? null : { ms, lead };
}
export function inferDeadline(issue, lim = LIMITS) {
  const created = ts(issue?.createdAt);
  if (!created) return null;
  const text = deadlineText(issue);
  const base = jstParts(created);
  const found = [];
  const add = (ms, word, stamp = false) => { if (ms != null && ms >= created) found.push({ due: ms, word, stamp }); };
  // 本文の 1 行目（text の 2 行目・1 行目は題）。引用・署名などで本文の 1 行目が text に入っていない時は見ない
  const lines = text.split('\n');
  const l1 = lines.length > 1 && lines[1] === String(issue?.description ?? '').split('\n', 1)[0].replace(/\r$/, '').normalize('NFKC') ? lines[1] : null;
  const l1s = lines[0].length + 1;
  const cl = l1 != null ? clausesOf(l1) : null;
  // 位置（UTF-16）を 1 行目の文字の位置に（サロゲートの字があってもずれない）
  const charAt = off => [...l1.slice(0, off)].length;
  const doneDays = new Set();
  const rest = m => text.slice(m.index + m[0].length);
  for (const w of WORDS) for (const m of text.matchAll(w.re)) {
    const after = rest(m);
    if (NEG.test(after)) continue;
    if (w.past && /まで$/.test(m[0]) && PAST.test(after)) continue;
    add(w.at(base), m[0]);
  }
  for (const m of text.matchAll(URGENT)) if (!URGENT_NOT.test(rest(m))) add(created + lim.urgentMin * M, m[0]);
  // 曜日だけ（「金曜まで」「来週の月曜日中」）。後ろに時刻が続く形（「金曜の17時まで」）は下の時刻で読む
  for (const m of text.matchAll(WEEKDAY)) {
    const after = rest(m); const before = text.slice(Math.max(0, m.index - 12), m.index);
    const tail = after.match(AFTER)?.[0];
    if (!(tail || BEFORE.test(before))) continue;
    if (NEG.test(after.slice(tail?.length ?? 0))) continue;
    add(dayAfter(base, daysTo(base, m[2], m[1]), 23, 59), `${m[0]}${tail ?? ''}`.trim());
  }
  for (const m of text.matchAll(STAMP)) {
    const after = rest(m); const before = text.slice(Math.max(0, m.index - 12), m.index);
    // 1 行目で終わった印と同じ句にある日付: 推定に使わず、その日を覚えておく（下で、ほかの行の同じ日の日付も外す）
    if (cl && m.index >= l1s && m.index + m[0].length <= l1s + l1.length
      && doneInFirstLine(cl, charAt(m.index - l1s), charAt(m.index - l1s + m[0].length))) {
      const r = stampAt(m, before, base, created);
      if (r) doneDays.add(jstDay(r.ms));
      continue;
    }
    const tail = after.match(AFTER)?.[0];
    if (!(tail || BEFORE.test(before))) continue;
    const behind = after.slice(tail?.length ?? 0);
    if (NEG.test(behind)) continue;
    if (/まで|迄/.test(tail ?? '') && PAST.test(behind)) continue;
    const r = stampAt(m, before, base, created);
    if (!r) continue;
    add(r.ms, `${r.lead}${m[0]}${tail ?? ''}`.trim(), true);
  }
  // 1 行目の終わった日付と同じ日の日付（STAMP）は、題・ほかの行からも拾わない
  const left = found.filter(f => !(f.stamp && doneDays.has(jstDay(f.due))));
  if (!left.length) return null;
  const { due, word } = left.sort((a, b) => a.due - b.due)[0];
  return { due, word };
}
// 見張りに乗せる推定の期限（無ければ null）。推定しない課題: 1 行目に期限の行がある・閉じている・担当がいない（人の受信箱のカード）・
// 「今日の秘書」（材料に他の課題の題が並ぶ）。st.inferred（前の回に推定した期限）があれば、それを使い続ける（見張りの途中で外さない）。
// 初めて推定する時に期限を 24 時間（LIMITS.inferStaleMin）より前に過ぎていれば乗せない（入れた日に、古い課題の「期限を過ぎた」が一度に出ないように）
// 推定しない題: 「今日の秘書」（材料に他の課題の題が並ぶ）と、期限の仕組みが作る再通知の子の課題（「期限: … <日付>」「再通知: …」「再通知実行: …」）。
export const NO_INFER_TITLE = /^\s*(?:今日の秘書|期限\s*[:：]|再通知(?:実行)?\s*[:：])/;
export const NO_INFER_AGENT_NAMES = Object.freeze(['通知担当', 'Alerts']);
// 期限の再通知の子課題（通知担当が持つ・親あり・題が「期限: 」）: 1 行目に期限の行が書かれていても見張りに乗せない（本当の期限は親の課題にあり、親で見張る。
export const REMINDER_TITLE = /^\s*期限\s*[:：]/;
export const isReminderChild = (issue, skipAgents) => !!issue?.parentId && !!skipAgents?.has?.(issue.assigneeAgentId) && REMINDER_TITLE.test(String(issue?.title || ''));
const skipInfer = (issue, skipAgents) => NO_INFER_TITLE.test(String(issue?.title || '')) || (!!issue?.parentId && !!skipAgents?.has?.(issue.assigneeAgentId));
// 本文の 1 行目（推定した時の 1 行目と比べ、書き換えられたら推定し直す）
export const firstLineOf = description => String(description ?? '').split('\n', 1)[0].replace(/\r$/, '').trim().slice(0, 300);
// 前に推定した期限を使い続けてよいか: 推定した時の 1 行目（st.inferred.firstLine）と今の 1 行目が同じ時だけ。
// 1 行目を覚えていない古い state は、1 回だけ推定し直す（完了・済の日付を使わない決まりを、見張りの途中の課題にも効かせる）
export const inferredStillValid = (issue, st = {}) => st.inferred?.due != null && typeof st.inferred.firstLine === 'string' && st.inferred.firstLine === firstLineOf(issue?.description);
// 返り値: { due, word, firstLine, fresh: 初めての推定, redone?: 1 行目が変わって推定し直した } | null。
// 推定し直して期限の言葉が無くなった時も null（呼び手は st.inferred を外し、問いを出さない・開いている期限の問いは取り下げる）
export function inferDue({ issue, st = {}, now, lim = LIMITS, skipAgents }) {
  if (parseDeadline(issue?.description) != null) return null;
  if (!issue?.assigneeAgentId || !OPEN.includes(issue.status) || skipInfer(issue, skipAgents)) return null;
  const firstLine = firstLineOf(issue.description);
  if (inferredStillValid(issue, st)) return { due: st.inferred.due, word: st.inferred.word, firstLine, fresh: false };
  const r = inferDeadline(issue, lim);
  // 見張りの途中の推定し直しは、24 時間より前に過ぎた期限でも外さない（同じ期限のまま見張りを続ける）
  if (st.inferred?.due != null) return r ? { ...r, firstLine, fresh: false, redone: true } : null;
  if (!r || now - r.due > lim.inferStaleMin * M) return null;
  return { ...r, firstLine, fresh: true };
}
// 前に推定した期限があるのに inferDue が null の理由（呼び手が取り下げの文と、state を保つかを分ける）:
// 'line' 1 行目に期限の行が書かれた・'unassigned' 担当が外れた・'closed' 閉じた・'skip' 推定しない課題（skipInfer）・
// 'rewritten' 1 行目が書き換えられ、推定し直して期限が無くなった（終わった印が付いた）・null 前の推定が無い・推定は残っている
export function inferGoneReason({ issue, st = {}, now, lim = LIMITS, skipAgents }) {
  if (st.inferred?.due == null) return null;
  if (parseDeadline(issue?.description) != null) return 'line';
  if (!issue?.assigneeAgentId) return 'unassigned';
  if (!OPEN.includes(issue.status)) return 'closed';
  if (skipInfer(issue, skipAgents)) return 'skip';
  return inferDue({ issue, st, now, lim, skipAgents }) == null ? 'rewritten' : null;
}
// 一覧（GET /companies/:id/issues）の本文は 1200 字で切られる（@paperclipai/server の services/issues.js の ISSUE_LIST_DESCRIPTION_MAX_CHARS・印は descriptionTruncated）。
// 推定を始める前に全文を読む課題: 切られていて・まだ推定していなくて・推定の対象になりうる（1 行目の期限の行・担当・状態・題は切られた本文でも決まる）。
// 切られた本文で推定すると、1200 字より後の期限の言葉を見落とす（誤った期限は付かないが、見張りに乗らない）
export const needsFullText = ({ issue, st = {}, skipAgents }) => !!issue?.descriptionTruncated && !inferredStillValid(issue, st) && parseDeadline(issue.description) == null
  && !!issue.assigneeAgentId && OPEN.includes(issue.status) && !skipInfer(issue, skipAgents);
// GET /issues/:id の応答が本文の全文か（切られた印が無く、本文が文字列か空）。全文でなければ本文を書かない
export const isFullIssue = i => !!i && typeof i === 'object' && !i.descriptionTruncated && (i.description == null || typeof i.description === 'string');
// 知らせ（課題ごとに 1 回）。コメントは本体が担当を起こす（routes/issues.js の issue_commented・AI の回が 1 回走る）ので使わず、
// 本文の終わりに節を足す（本文だけの PATCH は本体が誰も起こさない）。次にこの課題を読む担当（作り手が直しに来ても、担当が次の回に読んでも）が見る
export function inferNote({ inferred }) {
  return [
    NOTE_BEGIN,
    `（期限の見張り 期限の見張り が足した知らせ・この課題を扱う担当へ）この課題の本文の 1 行目に期限の行がありません。題と本文の「${inferred.word}」から、期限を ${jstText(inferred.due)}（推定）として見張っています。`,
    '期限のある仕事なら、本文の 1 行目に `期限: YYYY-MM-DD HH:MM`（日本時間・ほかの文字を足さない）を書いてください（推定よりそちらを使います）。推定が違う時も 1 行目に正しい期限を書いてください。期限の無い仕事なら、このままで構いません。この節は消してもかまいません（見張りは足し直しません）。',
    NOTE_END,
  ].join('\n');
}
// 本文に知らせの節を足した新しい本文。すでに節があれば null（state が消えても 2 回目を足さない）
export function withInferNote(description, inferred) {
  const s = String(description ?? '');
  if (s.includes(NOTE_BEGIN)) return null;
  const note = inferNote({ inferred });
  return s ? `${s.replace(/\s+$/, '')}\n\n${note}` : note;
}
