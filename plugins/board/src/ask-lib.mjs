// 「秘書に話す」の計算（入力欄・秘書の状態・秘書との話の欄・「いま決めてほしい」からの振り分け）。画面も API も持たない純粋な関数だけ。
// 設計: docs/design/2026-11-24-secretary-conversation-kanban.md「PC の入口」。モック: docs/mocks/secretary-board.html の「秘書」の表示の入力欄
// 話 1 つ = 課題 1 つ。秘書に割り当てた todo の課題を作ると、本体が秘書を起こす。秘書は課題に comment で返事して in_review にする
import { movePatch } from './board-lib.mjs';
import { isThread } from './thread-lib.mjs';

export const TITLE_CHARS = 40; // スマホのアプリの話（plugins/mobile/src/chat.mjs titleOf）と同じ
// 本体が起こせる担当の状態（本体の写しの shared/dist/agent-eligibility.js:4 の INVOKABLE_AGENT_STATUSES）。error は直近の回が失敗しただけで起こせる。
// これ以外（paused・terminated・pending_approval・知らない状態）は本体が起こすのを断る（server/dist/services/agent-invokability.js:45-51・heartbeat.js:19255-19268）
export const INVOKABLE_STATUSES = ['active', 'idle', 'running', 'error'];
export const CLOSED_STATUSES = ['done', 'cancelled'];

// 課題の題: 文の先頭 40 字（空白は 1 つにまとめる）
export const askTitle = text => [...String(text ?? '').replace(/\s+/g, ' ').trim()].slice(0, TITLE_CHARS).join('');

// 会社の設定の秘書の id と、担当の一覧から、秘書の状態を決める（worker の data「secretary」の本体）。
// 名前「秘書」で探す代わりの手は持たない。設定の型が違う・担当の一覧が配列でない時は、握りつぶさず throw する
//   unset: 設定に秘書の id が無い／ missing: 担当の一覧に居ない／ stopped: 居るが、本体が起こせない状態（INVOKABLE_STATUSES 以外。error は起こせるので ok）／ ok
export function secretaryStateOf(configured, agents) {
  if (configured !== undefined && configured !== null && typeof configured !== 'string') throw new Error('secretaryAgentId must be a string');
  const id = String(configured ?? '').trim();
  if (!id) return { state: 'unset', id: null, name: null };
  if (!Array.isArray(agents)) throw new Error('agents must be a list');
  const a = agents.find(x => x && String(x.id) === id);
  if (!a) return { state: 'missing', id, name: null };
  const name = typeof a.name === 'string' ? a.name : null;
  return { state: !INVOKABLE_STATUSES.includes(String(a.status || '')) ? 'stopped' : 'ok', id, name };
}

// 入力欄が押せるか、押せない理由の辞書の key。loading: 状態を読んでいる最中／ error: 状態を読めなかった
export function askGate(query) {
  if (!query || query.loading) return { open: false, why: 'ask_off_loading' };
  if (query.error || !query.data || typeof query.data !== 'object') return { open: false, why: 'ask_off_error' };
  const s = query.data.state;
  if (s === 'ok' && query.data.id) return { open: true, why: null, secretaryId: String(query.data.id), name: query.data.name || null };
  if (s === 'unset' || s === 'missing' || s === 'stopped') return { open: false, why: `ask_off_${s}` };
  return { open: false, why: 'ask_off_error' };
}

// 同じ下書きの送り直しは同じ key、別の文・成功した後は新しい key。
// prev: { body, key } か null。make: 新しい key を作る関数。本体は「最近の同じ題」を重複とみなすので、
// 送るたびに key を替え（allowDuplicate も付ける）、通信が切れた後の送り直しだけが同じ課題を指すようにする
export function draftKey(prev, body, make) {
  if (prev && prev.body === body && prev.key) return prev;
  return { body, key: make() };
}
// 課題を作る本体への中身。秘書に割り当てた todo の課題（作ると本体が秘書を起こす）。originKind は外から渡せない（本体が決める）
export function askPayload({ body, secretaryId, key }) {
  return { title: askTitle(body) || '…', description: body, status: 'todo', assigneeAgentId: secretaryId, idempotencyKey: key, allowDuplicate: true };
}
// 課題ができた後の始末。送った時と同じ画面に居る時だけ、その課題のページをすぐ開く（別の札・別の表示・別の会社へ移った人の画面を奪わない）。
// 一覧の読み直しは待たない（遅い・失敗しても、ページは開く）。戻り値: 開いたか
export function afterCreate(id, { here, reload, open }) {
  if (!here()) return false;
  Promise.resolve().then(() => reload?.()).catch(() => { /* 一覧は定期の読み直しと、件のページから戻った時にまた読む */ });
  open(id);
  return true;
}
// 待つのは ms まで。過ぎたら失敗にする（返事が来ないまま、送信中で固まらない）
const LATE = new Error('timeout');
export function within(promise, ms) {
  let id;
  return Promise.race([promise, new Promise((_, no) => { id = setTimeout(() => no(LATE), ms); })]).finally(() => clearTimeout(id));
}
// 会社ごとの下書き（文・送り直しの key・送信中か・エラー）。入力欄が画面から外れても消えないよう、画面の部品の外に持つ（browser の tab を閉じる・読み直すと消える）
// fresh: 「新しい話」を選んでいるか・reply: 今日の話に続けた時の控え { issueId, body, requestId }（送り直しは同じ requestId。文を書き換えたら捨てる）
const BLANK = Object.freeze({ text: '', draft: null, busy: false, err: null, fresh: false, reply: null });
export function makeAskStore() {
  const m = new Map(), subs = new Set();
  return {
    get: cid => m.get(cid) || BLANK,
    set(cid, patch) { m.set(cid, { ...(m.get(cid) || BLANK), ...patch }); for (const f of [...subs]) f(); },
    sub(f) { subs.add(f); return () => { subs.delete(f); }; },
  };
}
export const SEND_WAIT_MS = 30000;
// 送る。できた課題の id を返す（送信中・失敗は null）。文を消すのは課題ができた時だけで、失敗は下書きに残す（欄を離れていても、戻れば文とエラーが見える）
export async function sendAsk(store, cid, { body, secretaryId, make, create, waitMs = SEND_WAIT_MS }) {
  if (store.get(cid).busy) return null; // 連打・Enter の重ね打ち・欄を出し直した後の 2 回目を送らない
  store.set(cid, { busy: true, err: null });
  let made = { id: null }, late = false;
  try {
    const draft = draftKey(store.get(cid).draft, body, make);
    store.set(cid, { draft });
    made = await createAsk(() => within(create(askPayload({ body, secretaryId, key: draft.key })), waitMs).catch(e => { late = e === LATE; throw e; }));
  } catch { /* key を作れない環境など。送らず失敗にする */ }
  store.set(cid, made.id ? BLANK : { busy: false, err: late ? 'ask_err_late' : 'ask_err_send' }); // 打ち切った時は、後から課題ができている事がある
  return made.id;
}
// 今日の話に続ける（課題を作らずに書き足す）。返りは続けた話の id（失敗は null で、文と控えは残る）。
// 送りは 1 回だけで、2 度書かない事は本体の clientRequestId に任せる（時間切れの後に裏の送りが届いても、送り直しは同じ 1 件になる）。
// 本体がコメントの id を返した時だけ成功にする（書けたか分からない時に、文を消さない）
export async function sendReply(store, cid, { body, issueId, make, add, waitMs = SEND_WAIT_MS }) {
  if (store.get(cid).busy) return null;
  store.set(cid, { busy: true, err: null });
  let err = null;
  try {
    const old = store.get(cid).reply;
    const reply = old?.issueId === issueId && old.body === body ? old : { issueId, body, requestId: make() };
    store.set(cid, { reply });
    const made = await within(add(issueId, body, { clientRequestId: reply.requestId }), waitMs);
    if (!createdIdOf(made?.comment || made)) throw new Error('not confirmed');
  } catch (e) { err = e === LATE ? 'ask_err_late' : 'ask_err_send'; }
  store.set(cid, err ? { busy: false, err } : BLANK);
  return err ? null : issueId;
}
// 課題を作る。作れた時だけ { id }、作れなかった時は { id: null }（作る呼び出しの失敗と、返事の形が違う時の両方）
export async function createAsk(create) {
  try { return { id: createdIdOf(await create()) }; } catch { return { id: null }; }
}
// 本体の返事から、作られた課題の id を取り出す（無い・形が違う時は null）
export const createdIdOf = res => { const i = res?.issue || res; return i && typeof i.id === 'string' && i.id ? i.id : null; };

// ── 秘書との話の欄
// 話 = thread-lib の isThread（本人が作り、秘書が担当する、親の無い課題。スマホで始めた話・日別の話も入る）のうち、閉じていない課題。
// secretaryId・myUserId のどちらかが分からない時は、話と判定しない（振り分けず今までどおり）
export const isTalk = (issue, ctx = {}) => isThread(issue, ctx) && !CLOSED_STATUSES.includes(String(issue.status || ''));
// 話の行（新しく動いた順）。row は board-lib の boardRows の行。完了の列は出さない
export function talkRows(rows, ctx) {
  return (rows || []).filter(r => r.column !== 'done' && isTalk(r.issue, ctx))
    .sort((a, b) => String(b.issue.updatedAt || b.issue.createdAt || '').localeCompare(String(a.issue.updatedAt || a.issue.createdAt || '')));
}
// 確認待ち = 秘書が返事を書いて持ち主の番になった状態
export const hasReply = row => row.column === 'review';

// 「いま決めてほしい」と「進めている」から、秘書との普通の話を外す。
//   decide: 話は、件の形（kase）か提案（props）がある物だけ残す。まだコメントを読んでいない話は、読み終わるまで出さない（出してから消えて見えない）。
//           コメントを読めなかった話（failed）は外さず残す
//   going: 話は話の欄にだけ出す
// split は deskSplit の答え、cases は課題の id → { kase, props, failed }（読んだ結果）
export function settleDesk(split, ctx, cases = {}) {
  const talk = r => isTalk(r.issue, ctx);
  const keep = r => { if (!talk(r)) return true; const c = cases[r.id]; return !!c && (!!c.failed || !!c.kase || !!c.props); };
  return {
    ...split,
    decide: split.decide.filter(keep),
    going: split.going.filter(r => !talk(r)),
    // 読み終わっていない話があるか（空の表示を「ありません」にせず「読み込み中」にする）
    reading: split.decide.some(r => talk(r) && !cases[r.id]),
  };
}

// 「済みにする」: 確認待ちの話を done に動かす変更（board の札を動かすのと同じ作り方）。動かせない時は null
export const donePatch = issue => movePatch(issue, 'done');
// 本体の返事で、done になった事を確かめる
export const doneOk = res => (res?.issue || res)?.status === 'done';

// 送るたびに替わる key（同じ下書きの送り直しでは同じ key を使う）。randomUUID は https か localhost の画面にしか無く、
// LAN の http で開いた画面では必ず送れなくなるので、どちらでも使える getRandomValues で作る。それも無ければ投げる（送らず失敗にする）
// 同じ理由で UUID（v4）もここで作る（コメントの口の clientRequestId は UUID だけを受ける）
export function newRequestId(crypto) {
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
export function newAskKey(crypto) {
  return `ask-${[...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')}`;
}

// コメントの読みの控え。同じ課題は 1 つずつ読む。読んでいる間に課題が更新されたら、終わった時に読み直す
// （読み直さないと、古い読みの結果のまま「普通の話」と見なされ、決めてほしい件に出てこない）
export function makeReads() {
  const on = new Map(), missed = new Set();
  return {
    // 読み始めてよければ true。doneAt は最後に読み終えた版
    start(id, at, doneAt) {
      if (on.has(id)) { if (on.get(id) !== at) missed.add(id); return false; }
      if (doneAt === at) return false;
      on.set(id, at); return true;
    },
    // 読み終えた。読んでいる間に更新されていたら true（もう一度読む）
    end(id) { on.delete(id); return missed.delete(id); },
  };
}
