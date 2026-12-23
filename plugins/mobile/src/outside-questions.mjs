// 外の質問の口（汎用の拡張の口）。別の Paperclip の plugin（質問の出どころ）が人に聞きたい質問を、受信箱の card にしてアプリへ届け、
// 答える人に決めた本人がアプリで押した答えだけを、その plugin に返す。
// 受け渡しは Paperclip の plugin どうしの出来事（events.emit / events.on・本体が `plugin.<plugin の id>.<名前>` と名前を付ける）で行う:
// - 出どころ → この plugin: `plugin.<出どころの id>.questions`（payload: { v: 1, items: [...] }・今開いている質問の全部・毎分など）
// - この plugin → 出どころ: `plugin.aioffice.mobile.question-answered`（payload: { v: 1, source, answerId, itemId, userId, answer }）
// - 出どころ → この plugin: `plugin.<出どころの id>.answer-result`（payload: { v: 1, answerId, status: applied | gone | rejected | unavailable | unknown }）
// 出どころの id は本体が付けた名前（出来事の種類と actorId）から取る。payload に書かれた id は使わない（ほかの plugin を名乗れない）。
// 受け付ける出どころと、その質問を受け取り答えてよい人は、この plugin の設定（outsideQuestions.sources）だけで決める。
// 通信しない部分（形の確かめ・card の形・答えの組み立て）は純関数。試験は test/mobile-outside-questions.test.mjs、書き方は README.md。
import { createHash } from 'node:crypto';
import { standalone, AMOUNT_RE, MONEY_WORD_RE } from './cards.mjs';

export const OQ_EVENTS = { questions: 'questions', answered: 'question-answered', result: 'answer-result' };
export const OQ = { answers: 'oq:answers', other: 'aio:none' }; // 2〜4 問の送る操作・1 問の「その他（文字で答える）」
export const SEL_PREFIX = 'sel:'; // 押した値の inputs の名前: sel:<問いの id> = 選んだ選択肢の id の JSON の配列
export const FREE_PREFIX = 'free:'; // free:<問いの id> = 自由記述の文
export const MAX_QUESTIONS = 4;
export const MAX_ITEMS = 100; // 1 回の質問の一覧の上限（超えた分は捨てる）
export const RESULTS = new Set(['applied', 'gone', 'rejected', 'unavailable', 'unknown']);
export const UNSURE_REASON = 'outcome-unknown'; // unknown の操作の結果（card に「送れたか分からない」を出す）
export const SOURCE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/; // plugin の id の形
export const ITEM_ID_RE = /^[\x21-\x7e]{1,200}$/; // 出どころの質問の id（見える ASCII）
const ACTION_ID_MAX = 100; // 通知 API の actionId の上限
const INPUT_MAX = 5000; // 通知 API の inputs の値の上限
// push の本文（通知 API は 題 と「要約 + 改行 + 推奨」を 1 行にまとめ、300 字で切る）の各部分の長さ
export const PUSH_QUESTION_MAX = 90;
export const PUSH_REC_MAX = 40;

const str = (v, n = 4000) => (typeof v === 'string' ? v : '').slice(0, n);
const one = t => str(t, 20000).replace(/\s+/g, ' ').trim();
const clip = (t, n) => (t.length <= n ? t : `${t.slice(0, n - 1)}…`);
// card の id（出どころと質問の id の hash）。同じ出どころの同じ質問は同じ id
export const oqCardId = (source, itemId) => createHash('sha256').update(`${source}\n${itemId}`).digest('hex').slice(0, 24);

// 出来事の種類から出どころの plugin の id を取る（`plugin.<id>.<名前>`）。本体が付けた actorId と食い違えば null
export function sourceOfEvent(e, name) {
  const t = typeof e?.eventType === 'string' ? e.eventType : '';
  const tail = `.${name}`;
  if (!t.startsWith('plugin.') || !t.endsWith(tail)) return null;
  const id = t.slice('plugin.'.length, -tail.length);
  if (!SOURCE_ID_RE.test(id)) return null;
  if (e.actorType !== 'plugin' || e.actorId !== id) return null;
  return id;
}

// 選択肢の id がそのまま操作の id になる。通知 API に渡せない・共通の操作（aio:・oq:）と重なる id は使えない
const usableId = id => typeof id === 'string' && id.trim() === id && id.length > 0 && id.length <= ACTION_ID_MAX && !id.startsWith('aio:') && !id.startsWith('oq:');
const optionsOf = v => (Array.isArray(v) ? v : []);
const moneyOf = (heads, bodies) => heads.some(x => AMOUNT_RE.test(x) || MONEY_WORD_RE.test(x)) || bodies.some(x => AMOUNT_RE.test(x) || MONEY_WORD_RE.test(x));

// 2〜4 問の質問の問い。形が違えば null（link の card にする）
export function questionsOf(item) {
  const qs = Array.isArray(item?.questions) ? item.questions : null;
  if (!qs || qs.length < 2 || qs.length > MAX_QUESTIONS) return null;
  const out = [];
  for (const q of qs) {
    if (!q || typeof q.id !== 'string' || !q.id || q.id.length > 160) return null;
    const opts = optionsOf(q.options);
    if (opts.some(o => !o || typeof o.id !== 'string' || !o.id || o.id.length > 200 || !str(o.label).trim())) return null;
    if (!opts.length && q.allowFreeText !== true) return null; // 選ぶ物も書く欄も無い問いは答えられない
    const rec = typeof q.recommended === 'string' && opts.some(o => o.id === q.recommended) ? q.recommended : null;
    const exclusiveIds=opts.filter(o=>o.exclusive===true || standalone(o.id) || (Array.isArray(q.exclusiveIds)&&q.exclusiveIds.includes(o.id))).map(o=>o.id);
    out.push({ ...(q.multiSelect && exclusiveIds.length ? {exclusiveIds}:{}), id: q.id, text: str(q.text, 4000), options: opts.map(o => ({ id: o.id, label: str(o.label, 200) })), multiSelect: q.multiSelect === true, allowFreeText: q.allowFreeText === true, ...(rec ? { recommended: rec } : {}) });
  }
  if (new Set(out.map(q => q.id)).size !== out.length) return null;
  return out;
}

// 質問の形: single（1 問）| multi（2〜4 問・1 回でまとめて答える）| link（アプリでは答えられない・元の画面を開く）| null（card にしない）
export function shapeOf(item) {
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !ITEM_ID_RE.test(item.id) || !one(item.title)) return null;
  if (item.answerable === false) return 'link';
  if (Array.isArray(item.questions)) return questionsOf(item) ? 'multi' : 'link';
  const opts = optionsOf(item.options);
  if (opts.some(o => !usableId(o?.id) || !str(o?.label).trim())) return 'link';
  if (new Set(opts.map(o => o.id)).size !== opts.length) return 'link';
  if (!opts.length && item.allowOther !== true) return 'link';
  return 'single';
}

// 元の画面の link（https の URL だけ）
const linkOf = item => { try { const u = new URL(str(item.link, 1000)); return u.protocol === 'https:' ? u.href : null; } catch { return null; } };

// 質問の一覧（出来事の payload）を確かめて、使える質問だけを返す。形が違えば null（その回は読めなかった扱い）
export function itemsOfSnapshot(payload) {
  if (!payload || typeof payload !== 'object' || payload.v !== 1 || !Array.isArray(payload.items)) return null;
  const seen = new Set();
  const out = [];
  for (const it of payload.items.slice(0, MAX_ITEMS)) {
    if (!shapeOf(it) || seen.has(it.id)) continue;
    seen.add(it.id);
    out.push(it);
  }
  return out;
}

// 一覧が「出さなかった問いを受け取って片付ける」と名乗っているか（returns: true）。名乗らない出どころの問いと、名乗った一覧の中で項目が returns: false と書いた問い
// （出どころが直せない形: 承認待ち・お知らせ）は、機械の判定に当たると戻す先が無いので、受信箱に出さず 1 日 1 回の一覧に載せる（judge-stage.mjs・0.14.0）。
// ただし項目に出どころの時間切れ（expiresAt・ISO の時刻）があり 24 時間以内なら、足りない所の印つきで出す（期限切れを防ぐ）。
// expiresAt は card の期限（deadline）には入れない: 判定の段（judge-stage.mjs）だけが読み、AI の判定の急ぎ・アプリの期限の表示は変えない
export const returnsOfSnapshot = payload => !!payload && typeof payload === 'object' && payload.returns === true;
// 質問の元の中身（context: 出どころが付ける文・前提として出す）
const contextOf = item => { const t = str(item?.context, 8000).trim(); return t ? [{ kind: 'body', label: 'Context', text: t }] : []; };

// 1 つの質問を card の型（v1）にする。読むたびに変わる欄は入れない（版が揺れると押せなくなる）。
// 題: 出どころが付けた題。要約（push の本文になる）: 質問 → 推奨 → 選択肢 の順で、ロック画面で頭から読める長さに切る。
// 通知 API は「要約 + 推奨」を本文にするので、推奨は要約の中に入れ、card の recommendation は空にする（推奨が選択肢の後ろに回らないように）。
// お金の語・金額の形がある質問は、要約に中身を入れない（ロック画面に出るため・cards.mjs の caseToCard と同じ）。link の card も同じ。
// label: 出どころの名前（設定・「会社 · 担当」の代わりに出す）
export function outsideItemToCard(source, item, { label = '' } = {}) {
  const shape = shapeOf(item);
  if (!shape) return null;
  const title = clip(one(item.title), 200);
  const question = str(item.question, 4000).trim();
  const href = linkOf(item);
  const from = one(label).slice(0, 60);
  const base = { v: 1, id: `oq:${oqCardId(source, item.id)}`, deadline: null, links: [], createdAt: str(item.askedAt, 40) || null, requestedBy: null, ...(from ? { fromLabel: from } : {}) };
  const steps = href ? [{ kind: 'steps', label: 'すること', text: '元の画面で開いて答える', url: { label: '元の画面で開く', href } }] : [];
  if (shape === 'link') {
    const risk = moneyOf([title], [question]) ? 'money' : 'internal';
    return {
      ...base, kind: 'notice', risk, title,
      summary: risk === 'internal' ? clip(one(question), 2000) : '', recommendation: '', options: [], inputs: [],
      sections: [...(question ? [{ kind: 'body', label: 'Question', text: question }] : []), ...contextOf(item), ...steps], actions: [],
    };
  }
  if (shape === 'multi') {
    const qs = questionsOf(item);
    const risk = moneyOf([title, ...qs.flatMap(q => q.options.map(o => o.label))], [question, ...qs.map(q => q.text)]) ? 'money' : 'internal';
    const rec0 = qs[0].recommended ? qs[0].options.find(o => o.id === qs[0].recommended) : null;
    const summary = risk === 'internal'
      ? [`質問 ${qs.length} 問: ${clip(one(qs[0].text), PUSH_QUESTION_MAX)}`, rec0 ? `推奨: ${clip(one(rec0.label), PUSH_REC_MAX)}` : ''].filter(Boolean).join('\n') : '';
    return {
      ...base, kind: 'interaction', risk, title, summary, recommendation: '',
      options: [], inputs: [],
      // 1 問 1 画面で答え、全部そろえて「答えを送る」で 1 回送る。questions を描けない版のアプリでは元の画面で答える
      questions: qs,
      sections: [{ kind: 'body', label: 'Questions', text: qs.map((q, i) => `${i + 1}. ${one(q.text)}`).join('\n') }, ...contextOf(item), ...steps],
      actions: [{ id: OQ.answers, label: '答えを送る' }],
    };
  }
  const opts = optionsOf(item.options).map(o => ({ id: o.id, label: str(o.label, 200) }));
  const rec = typeof item.recommended === 'string' ? opts.find(o => o.id === item.recommended) || null : null;
  const risk = moneyOf([title, ...opts.map(o => o.label)], [question]) ? 'money' : 'internal';
  const listed = opts.map((o, i) => `${i + 1} ${one(o.label)}`).join(' / ');
  const summary = risk === 'internal'
    ? clip([clip(one(question), PUSH_QUESTION_MAX), rec ? `推奨: ${clip(one(rec.label), PUSH_REC_MAX)}` : '', listed ? `選択肢: ${listed}` : ''].filter(Boolean).join('\n'), 2000) : '';
  return {
    ...base, kind: 'interaction', risk, title, summary, recommendation: '',
    options: opts.map((o, i) => ({ id: o.id, label: `${i + 1}. ${o.label}${rec && rec.id === o.id ? '（推奨）' : ''}`, style: rec && rec.id === o.id ? 'primary' : 'default' })),
    inputs: [],
    sections: [...(question ? [{ kind: 'body', label: 'Question', text: question }] : []), ...contextOf(item), ...steps],
    // 「その他（文字で答える）」は共通の操作の並び（cards.mjs の commonActionsOf）が足す
    actions: opts.map((o, i) => ({ id: o.id, label: `${i + 1}. ${o.label}` })),
    answerMode: 'single',
    allowOther: item.allowOther === true,
  };
}

// 送った card の覚え（答えを組むのに要る物だけ）
export function metaOf(source, item) {
  const shape = shapeOf(item);
  if (shape === 'single') return { shape, source, itemId: item.id, optionIds: optionsOf(item.options).map(o => o.id), allowOther: item.allowOther === true };
  if (shape === 'multi') return { shape, source, itemId: item.id, questions: questionsOf(item).map(q => ({ id: q.id, options: q.options.map(o => ({ id: o.id })), multiSelect: q.multiSelect, allowFreeText: q.allowFreeText, ...(q.exclusiveIds ? {exclusiveIds:q.exclusiveIds}:{}) })) };
  return { shape, source, itemId: item.id };
}

const parseSel = v => { if (v === undefined || v === '') return []; if (typeof v !== 'string') return null; try { const a = JSON.parse(v); return Array.isArray(a) && a.every(x => typeof x === 'string') ? a : null; } catch { return null; } };

// 押された操作から答えを組み立てる（通信しない）。足りない・形が違う時は { ok: false, reason }。
// 答えの形: { optionId } | { text } | { answers: [{ questionId, selections, freeText? }] }（誰が答えたかは出来事の userId で別に渡す）
export function answerOf(meta, action) {
  const values = action?.values && typeof action.values === 'object' ? action.values : {};
  if (meta?.shape === 'single') {
    if (action.actionId === OQ.other) {
      if (!meta.allowOther) return { ok: false, reason: 'unknown-action' };
      const note = typeof values.note === 'string' ? values.note.trim().slice(0, INPUT_MAX) : '';
      return note ? { ok: true, answer: { text: note } } : { ok: false, reason: 'note-required' };
    }
    if (!(meta.optionIds || []).includes(action.actionId)) return { ok: false, reason: 'unknown-action' };
    return { ok: true, answer: { optionId: action.actionId } };
  }
  if (meta?.shape === 'multi') {
    if (action.actionId !== OQ.answers) return { ok: false, reason: 'unknown-action' };
    const inputs = values.inputs && typeof values.inputs === 'object' ? values.inputs : {};
    const answers = [];
    for (const q of meta.questions || []) {
      const sel = parseSel(inputs[SEL_PREFIX + q.id]);
      if (sel === null) return { ok: false, reason: 'invalid-answers' };
      const ids = new Set(q.options.map(o => o.id));
      if (sel.some(x => !ids.has(x)) || new Set(sel).size !== sel.length) return { ok: false, reason: 'invalid-answers' };
      if (!q.multiSelect && sel.length > 1) return { ok: false, reason: 'invalid-answers' };
      const free = typeof inputs[FREE_PREFIX + q.id] === 'string' ? inputs[FREE_PREFIX + q.id].trim().slice(0, INPUT_MAX) : '';
      if (sel.length + Number(!!free) > 1 && sel.some(id=>standalone(id) || q.exclusiveIds?.includes(id))) return {ok:false,reason:'invalid-answers'};
      if (free && !q.allowFreeText) return { ok: false, reason: 'invalid-answers' };
      if (!sel.length && !free) return { ok: false, reason: 'incomplete-answers' }; // 全部の問いをそろえて 1 回で送る
      answers.push({ questionId: q.id, selections: sel, ...(free ? { freeText: free } : {}) });
    }
    if (!answers.length) return { ok: false, reason: 'incomplete-answers' };
    return { ok: true, answer: { answers } };
  }
  return { ok: false, reason: 'unknown-action' };
}

// 出どころの答えの結果を、操作の結果にする。applied は済み（card を消す）。gone はもう答えられない（card を消す）。
// rejected は答えの形を断られた（card は残す・押し直せる）。unavailable は出どころが今は送れない（card は残す）。
// unknown は出どころが送ったが結果が分からない（card は残し、状態の行に「送れたか分からない・元の画面で確かめて」を出す）
export function resultOutcome(status) {
  if (status === 'applied') return { ok: true, applied: true };
  if (status === 'gone') return { ok: false, reason: 'already-resolved', drop: true };
  if (status === 'rejected') return { ok: false, reason: 'invalid-answer' };
  if (status === 'unknown') return { ok: false, reason: UNSURE_REASON };
  return { ok: false, reason: 'unavailable' };
}
