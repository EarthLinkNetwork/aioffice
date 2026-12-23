// 「秘書に話す」の入力欄と「秘書との話」の欄（タスクボードの「秘書」の表示）。計算は ask-lib.mjs。
// 設計: docs/design/2026-11-24-secretary-conversation-kanban.md「PC の入口」。モック: docs/mocks/secretary-board.html の「秘書」の表示のいちばん上の入力欄
// 入力欄は秘書の画面のいちばん上に置く（下に貼りつけない・2026-12-16 の決め。docs/ops/agent-runtime.md）。話 1 つ = 課題 1 つ。送ると、秘書に割り当てた todo の課題ができ、本体が秘書を起こす。成功したら、その課題の件のページ（返事と回した先が見える所）を開く
import { createElement as h, useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react';
import { Button, Link } from '../../office/src/controls.mjs';
import { checkSay, enterSends } from './case-lib.mjs';
import { makeAskStore, newAskKey, sendAsk, afterCreate, hasReply, donePatch, doneOk } from './ask-lib.mjs';

const TOUCH = '(pointer: coarse)';
const TA_MAX = 160;

export const ASK_CSS = `
.aioa-talks { max-width: 780px; }
.aioa-line { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; padding: 8px 0; border-top: 1px solid var(--aio-line); }
.aioa-line:first-of-type { border-top: 0; }
.aioa-line .aiob-title { flex: 1 1 14em; min-width: 0; }
.aioa-reply { font-size: 12px; font-weight: 600; color: var(--aio-accent); border: 1px solid var(--aio-accent); border-radius: 999px; padding: 0 8px; white-space: nowrap; }
.aioa-box { margin: 14px 0 4px; max-width: 780px; }
.aioa-row { display: flex; gap: 8px; align-items: flex-end; max-width: 780px; }
.aioa-row textarea { flex: 1; min-width: 0; resize: none; min-height: 44px; max-height: ${TA_MAX}px; overflow-y: auto; padding: 10px 12px; border: 1px solid var(--aio-line); border-radius: 12px; background: var(--background, var(--aio-card)); color: var(--aio-fg); font: inherit; line-height: 1.5; box-sizing: border-box; }
.aioa-row textarea:disabled { opacity: .6; cursor: not-allowed; }
.aioa-row .aio-btn { min-height: 44px; }
.aioa-hint { font-size: 11.5px; color: var(--aio-muted); margin-top: 4px; max-width: 780px; }
.aioa-off { font-size: 13px; color: var(--aio-muted); margin: 0 0 8px; max-width: 780px; }
`;

function useMedia(q) {
  const mq = useMemo(() => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(q) : null), [q]);
  const [on, setOn] = useState(!!mq?.matches);
  useEffect(() => { if (!mq) return undefined; const f = () => setOn(mq.matches); mq.addEventListener('change', f); return () => mq.removeEventListener('change', f); }, [mq]);
  return on;
}
const newKey = () => newAskKey(globalThis.crypto);

// 下書きの置き場。部品の外に 1 つ（札を開く・表示や会社を切り替えると AskBox は画面から外れる）
const store = makeAskStore();

// 入力欄。gate は askGate の答え（open でなければ押せず、理由を出す）。onReload: 一覧の読み直し／ onOpen(id): 件のページを開く
// placeholderKey: 例文の辞書の鍵（既定はタスクボードの例文。予定とタスクは登録の言い方の例を渡す）
export function AskBox({ api, t, companyId, gate, onReload, onOpen, placeholderKey = null }) {
  const [, redraw] = useState(0);
  useEffect(() => store.sub(() => redraw(n => n + 1)), []);
  const { text, busy, err } = store.get(companyId);
  const alive = useRef(true), taRef = useRef(null);
  const now = useRef(null); now.current = { companyId, onReload, onOpen }; // 返事を待つ間に替わった後の物を使う
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const touch = useMedia(TOUCH);
  // 入力に合わせて欄の高さを伸ばす（上限まで）
  useLayoutEffect(() => { const ta = taRef.current; if (!ta) return; ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, TA_MAX)}px`; }, [text]);
  const open = !!gate?.open;
  async function send() {
    if (!open) return;
    const c = checkSay(text);
    if (!c.ok) { if (c.why === 'long') store.set(companyId, { err: 'case_err_long' }); return; }
    const id = await sendAsk(store, companyId, { body: c.body, secretaryId: gate.secretaryId, make: newKey, create: p => api.createIssue(companyId, p) });
    if (id) afterCreate(id, { here: () => alive.current && now.current.companyId === companyId, reload: () => now.current.onReload(), open: x => now.current.onOpen(x) });
  }
  const label = t('ask_label');
  return h('div', { className: 'aioa-box', 'data-ask-box': open ? 'open' : 'off' },
    open ? null : h('p', { className: 'aioa-off', role: 'status', id: 'aioa-off', 'data-ask-off': gate?.why || '' }, t(gate?.why || 'ask_off_error')),
    err ? h('p', { className: 'aiob-err', role: 'alert', 'data-ask-err': err }, t(err)) : null,
    h('div', { className: 'aioa-row' },
      h('textarea', {
        ref: taRef, rows: 1, value: text, placeholder: t(placeholderKey || 'ask_ph'), 'aria-label': label, 'aria-describedby': open ? 'aioa-hint' : 'aioa-off', disabled: !open || busy, 'data-ask-text': '1',
        onChange: e => store.set(companyId, { text: e.target.value }),
        onKeyDown: e => { if (enterSends(e, touch) || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); send(); } },
      }),
      h(Button, { kind: 'primary', busy, disabled: !open || !text.trim(), onClick: send, 'data-ask-send': '1' }, t('ask_send'))),
    open ? h('div', { className: 'aioa-hint', id: 'aioa-hint' }, touch ? t('ask_hint_touch') : t('ask_hint_pc')) : null);
}

// 「秘書との話」の欄。rows は ask-lib の talkRows の答え。1 行ずつ（題・状態・確認待ちは「返事が来ています」・開く）。確認待ちの行には「済みにする」
export function TalksSection({ api, t, rows, pending, unknownMe, unknownSec, hrefOf, openCase, onChanged }) {
  const [busyId, setBusyId] = useState(null);
  const [errId, setErrId] = useState(null);
  async function finish(r) {
    if (busyId) return;
    setBusyId(r.id); setErrId(null);
    try {
      const patch = donePatch(r.issue);
      if (!patch) throw new Error('nothing to change');
      if (!doneOk(await api.patchIssue(r.id, patch))) throw new Error('not done');
      await onChanged?.();
    } catch { setErrId(r.id); }
    finally { setBusyId(null); }
  }
  return h('div', { className: 'aioa-talks', 'data-talks': String(rows.length) },
    h('div', { className: 'aiod-h' }, t('talks_h'), pending || unknownMe || unknownSec ? '' : ` ${rows.length}`),
    pending ? h('p', { className: 'aiob-muted', 'data-talks-pending': '1' }, t('loading'))
      : unknownMe || unknownSec ? h('p', { className: 'aiob-muted', 'data-talks-unknown': '1' }, t(unknownMe ? 'talks_unknown_me' : 'talks_unknown_sec'))
      : rows.length ? rows.map(r => h('div', { key: r.id, className: 'aioa-line', 'data-talk': r.id },
        h('span', { className: 'aiob-title', 'data-talk-title': r.id }, r.issue.title),
        h('span', { className: 'aioc-st' }, t(`board_col_${r.column}`)),
        hasReply(r) ? h('span', { className: 'aioa-reply', 'data-talk-reply': r.id }, t('talks_reply')) : null,
        h(Link, { kind: 'link', href: hrefOf(r.issue), onClick: openCase(r.id), 'data-talk-open': r.id }, t('talks_open')),
        hasReply(r) ? h(Button, { kind: 'linkish', busy: busyId === r.id, disabled: !!busyId, onClick: () => finish(r), 'data-talk-done': r.id }, t('talks_done')) : null,
        errId === r.id ? h('span', { className: 'aiob-err', role: 'alert' }, t('talks_err_done')) : null))
        : h('p', { className: 'aiob-muted' }, t('talks_none')));
}
