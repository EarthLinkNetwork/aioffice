import { schedule, dayEndParts } from '../../../defaults.mjs';
// 期日の言葉の読み（来週金曜まで・月末まで・12/3 17時まで など）。DB も通信も使わない。日本時間。
// 期限の見張りの読み（開発元の運用の script）と同じ決まりを、この plugin の中に持つ（plugin は外の script を取り込めない）。
// 同じ例で両方の試験を通し、同じ答えになることを試験で照らす。決まりを直す時は両方を同じ変更で直す。
// 読む形: 「期限: YYYY-MM-DD HH:MM」の行（parseDeadline）と、文の中の期限の言葉（inferDeadline）。
// 読まない物: 作った時刻より前の日時・否定（急ぎません・今日中でなくて）・条件（お急ぎの場合は）・過去の意味の「今日まで」・引用の行・署名より後。
const M = 60000; const H = 60 * M;
export const URGENT_MIN = 240; // 「至急」「急ぎ」は作った時刻の 4 時間後

const LINE = /^期限: (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;
// 日本時間の「YYYY-MM-DD HH:MM」を ms に。繰り上がる日時（24:00・2 月 30 日）は読まない
export function parseJst(s) {
  const m = LINE.exec(`期限: ${String(s ?? '').trim()}`);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const ms = Date.UTC(y, mo - 1, d, h, mi) - schedule.jstOffsetMs;
  const b = new Date(ms + schedule.jstOffsetMs);
  if (b.getUTCFullYear() !== y || b.getUTCMonth() !== mo - 1 || b.getUTCDate() !== d || b.getUTCHours() !== h || b.getUTCMinutes() !== mi) return null;
  return ms;
}
// 本文の 1 行目だけを読む
export function parseDeadline(description) {
  const first = String(description ?? '').split('\n', 1)[0].replace(/\r$/, '');
  const m = LINE.exec(first);
  return m ? parseJst(first.slice(4)) : null;
}
export const jstText = ms => { const d = new Date(ms + schedule.jstOffsetMs); const p = n => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };
// 担当に渡す課題の本文の 1 行目（時刻の無い期日は 18:00。期日の無いタスクは行を書かない = null）
export const deadlineLine = (dueDate, dueTime) => (dueDate ? `期限: ${dueDate} ${dueTime || schedule.handoff}` : null);

const ts = v => (typeof v === 'number' ? v : Date.parse(v ?? '')) || 0;
const SIG = /^\s*(?:--\s*|[-ー―─━=＝_*]{4,}\s*)$/;
// 言葉の直後の否定（今日中でなくて・至急ではございません・今日中の対応は不要）
const NEG = /^\s*(?:で(?:は|も)?な|じゃな|でなく|でなけれ|では(?:ありません|ございません)|でございません|じゃありません|ません|ない|(?:の(?:対応|返信|返事|提出|回答))?(?:は)?(?:不要|いりません|要りません))/;
// 急ぎの言葉の直後の否定と条件（急ぎの用件ではありません・急ぎの場合は・急ぎの返信は不要です）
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
const jstParts = ms => { const d = new Date(ms + schedule.jstOffsetMs); return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), dow: d.getUTCDay() }; };
// 日本時間の年月日時分を ms に（2 月 30 日のような繰り上がる日は null）
const mk = (y, mo, d, h, mi) => { const ms = Date.UTC(y, mo - 1, d, h, mi) - schedule.jstOffsetMs; const p = jstParts(ms); return p.y === y && p.mo === mo && p.d === d ? ms : null; };
// 作った日から days 日後の日本時間 h:mi
const dayAfter = (base, days, h, mi) => Date.UTC(base.y, base.mo - 1, base.d + days, h, mi) - schedule.jstOffsetMs;
// 作った日から、その曜日（「来週」なら次の週の月曜始まりの週の）までの日数。作った日がその曜日なら 0
const daysTo = (base, wd, week) => {
  const target = WD.indexOf(wd);
  if (week !== '来週') return (target - base.dow + 7) % 7;
  const toMonday = (8 - base.dow) % 7 || 7;
  return toMonday + ((target + 6) % 7);
};
const WORDS = [
  { re: /(?:今日|本日)(?:中|まで)/g, at: b => dayAfter(b, 0, ...dayEndParts), past: true },
  { re: /明日(?:中|まで)/g, at: b => dayAfter(b, 1, ...dayEndParts) },
  { re: /明後日(?:中|まで)/g, at: b => dayAfter(b, 2, ...dayEndParts) },
  { re: /\b(?:EOD|E\.O\.D\.?|COB)\b/gi, at: b => dayAfter(b, 0, ...dayEndParts) },
  // 今週: 金曜の 23:59（土日に作ったらその週の日曜）
  { re: /今週末?(?:中(?!旬)|まで|迄)/g, at: b => dayAfter(b, b.dow === 6 ? 1 : b.dow === 0 ? 0 : 5 - b.dow, ...dayEndParts) },
  // 月末: 作った月の末日
  { re: /(?:今月末|月末)(?:まで|迄|中|締め|締切|〆)|今月(?:中(?!旬)|いっぱい)/g, at: b => Date.UTC(b.y, b.mo, 0, ...dayEndParts) - schedule.jstOffsetMs },
];
const URGENT = /大至急|至急|(?<!お)急ぎ|ASAP|asap/g;

// 引用・署名を除いた文（題を先頭の行として足す）。全角の数字・コロン・括弧は NFKC で半角にする
export function deadlineText(issue) {
  const out = [String(issue?.title ?? '')];
  for (const raw of String(issue?.description ?? '').split('\n')) {
    const l = raw.replace(/\r$/, '');
    if (SIG.test(l)) break;
    if (/^\s*[>＞]/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').normalize('NFKC');
}

// 本文の 1 行目の終わった印（完了済み・済み・（済）・完了しました・発送完了・受取完了）。
// 1 行目で、印と日付が同じ句（読点・句点・カンマ・括弧で区切った範囲）にある時だけ、その日付を使わない。その日と同じ日の日付は、題とほかの行からも拾わない
const DONE_MARK = /(?:完了しました(?![らか])|[(（](?:完了済み?|済み?)[)）]|(?<!に\s*)(?:完了済み?|(?<![返決経弁救共未完])済み|発送完了|受取完了)(?=$|\s|の|で[すし]|[)）」』】・:!?]))/u;
const DONE_ONLY = /^\s*(?:完了済み?|済み?|完了しました|発送完了|受取完了)\s*$/u;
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
  let [h, mi] = dayEndParts;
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
      // 年をまたぐ（12 月に書いた「1/5 まで」）時だけ翌年（半年以内）。それ以外の、作った時刻より前の日付は過去の話として読まない
      if (ms != null && ms < created && mo < base.mo) { const n = mk(base.y + 1, mo, d, h, mi); ms = n != null && n - created <= 183 * 24 * H ? n : null; }
    }
  } else if (dOnly != null) {
    // 「30日まで」: 作った月のその日。作った日より前の日なら翌月
    const d = Number(dOnly);
    ms = d >= base.d ? mk(base.y, base.mo, d, h, mi) : mk(base.mo === 12 ? base.y + 1 : base.y, base.mo === 12 ? 1 : base.mo + 1, d, h, mi);
  } else {
    // 時刻だけ: 作った日のその時刻。直前が「明日の」「明後日の」ならその日、曜日（「金曜の」「来週月曜日」）ならその曜日
    const wd = WEEKDAY_BEFORE.exec(before);
    const shift = /明後日の?\s*$/.test(before) ? 2 : /明日の?\s*$/.test(before) ? 1 : wd ? daysTo(base, wd[2], wd[1]) : 0;
    if (wd && !/明後?日の?\s*$/.test(before)) lead = wd[0].trim();
    ms = dayAfter(base, shift, h, mi);
  }
  return ms == null ? null : { ms, lead };
}
// issue: { title, description, createdAt }。返す物: { due: ms, word: 拾った言葉 } か null（いくつもあれば、いちばん早い期限）
export function inferDeadline(issue, lim = { urgentMin: URGENT_MIN }) {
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
    add(dayAfter(base, daysTo(base, m[2], m[1]), ...dayEndParts), `${m[0]}${tail ?? ''}`.trim());
  }
  for (const m of text.matchAll(STAMP)) {
    const after = rest(m); const before = text.slice(Math.max(0, m.index - 12), m.index);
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
  const left = found.filter(f => !(f.stamp && doneDays.has(jstDay(f.due))));
  if (!left.length) return null;
  const { due, word } = left.sort((a, b) => a.due - b.due)[0];
  return { due, word };
}

// 秘書が聞いた言葉（「来週金曜までに見積もりを出す」）からタスクの期日を読む。now は聞いた時刻。
// 時刻を言っていない期限（その日の 23:59 と読んだ物）は、日付だけにする。返す物: { dueDate, dueTime（無ければ null）, word } か null
export function readDue(text, now) {
  const r = inferDeadline({ title: String(text ?? ''), description: '', createdAt: now });
  if (!r) return null;
  const t = jstText(r.due);
  const time = t.slice(11);
  return { dueDate: t.slice(0, 10), dueTime: time === schedule.dayEnd ? null : time, word: r.word };
}
