// AI カンパニーの画面の小さい部品（読み込みの hook・札・ボタン・状態の文）と見た目。
import { createElement as h, useCallback, useEffect, useRef, useState } from 'react';
import { translator } from '../../office/src/i18n.mjs';

export const t = translator('ja'); // この画面は日本語（board・office の部品の文言もそろえる）

// 読む hook。every ms ごとに読み直し、画面が見えていない間は休む。失敗しても前の値を残す。新しい読みの後に返った古い答えは捨てる
export function useLoad(fn, deps, every = 30000) {
  const [state, setState] = useState({ data: undefined, error: null, loading: true });
  const seq = useRef(0);
  const load = useCallback(async () => {
    const my = ++seq.current;
    try { const data = await fn(); if (my === seq.current) setState({ data, error: null, loading: false }); }
    catch (error) { if (my === seq.current) setState(s => ({ ...s, error, loading: false })); }
  }, deps);
  useEffect(() => {
    setState({ data: undefined, error: null, loading: true }); load();
    const id = every ? setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, every) : null;
    return () => { seq.current++; if (id) clearInterval(id); };
  }, [load, every]);
  return { ...state, reload: load };
}

export const Pill = ({ pill }) => (pill ? h('span', { className: `ac-pill ac-p-${pill.tone}` }, pill.text) : null);
export const Muted = ({ children, ...rest }) => h('p', { className: 'ac-muted', ...rest }, children);

// 押したら終わるまで押せないボタン（2 重に送らない）。失敗の文は onError に渡す
export function Btn({ primary = false, onClick, onError, disabled = false, children, ...rest }) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const click = async () => {
    if (busy) return;
    setBusy(true);
    try { await onClick?.(); } catch (e) { onError?.(failText(e)); } finally { if (alive.current) setBusy(false); }
  };
  return h('button', { type: 'button', className: `ac-btn${primary ? ' pri' : ''}`, disabled: disabled || busy, 'aria-busy': busy ? 'true' : undefined, onClick: click, ...rest }, children);
}
export const failText = e => (e?.status === 403 ? 'あなたの権限ではできません。' : e?.status === 409 || e?.status === 422 ? `受け付けられませんでした（${String(e.body?.error || e.message).slice(0, 160)}）` : `できませんでした（${String(e?.message || e).slice(0, 160)}）`);
// 読んでいる・読めない・無い を分けて出す（読めない物を 0 件と書かない）
export const waiting = q => (q.data !== undefined ? null : q.error ? h(Muted, { role: 'alert' }, `読めませんでした（${String(q.error.message || '').slice(0, 120)}）`) : h(Muted, null, '読み込み中…'));

// 同じ origin の画面を枠で出す
export const View = ({ src, title }) => h('iframe', { src, title, className: 'ac-view' });

// 色と寸法はモック（docs/mocks/paperclip-ai-company-console.html v2）の :root と .frame に合わせる。
// 全画面: 本体の枠（左メニュー・上の帯）の上に、画面いっぱいに重ねる（本体は変えない）。
// .ac-talk: 秘書の話のページには、タスクの札（課題の状態）を出さない（仕様 §言葉の分け方）
// 本体が暗い画面でも、この画面はモックの明るい色で出す。中で使う board・office・tasks の部品の色の変数もここで決める
export const AC_CSS = `
.acframe { --accent:#c4501e; --ink:#1d2421; --sub:#5f6b66; --line:#e3e0d8; --panel:#fff; --bg:#f7f6f2; --ok:#2e7d4f; --warn:#b7791f; --bad:#b3261e;
  --foreground:var(--ink); --card:var(--panel); --border:var(--line); --muted-foreground:var(--sub); --background:#fff; color-scheme:light;
  position:fixed; inset:0; z-index:45; display:grid; grid-template-columns:220px minmax(0,1fr); background:var(--bg); color:var(--ink);
  font:14px/1.6 -apple-system,"Hiragino Sans","Noto Sans JP",sans-serif; }
.acframe.acframe .aio { --aio-accent:#c4501e; --aio-accent-fg:#fff; --aio-link:#a8430f; --aio-ok:#2e7d4f; --aio-err:#b3261e; --aio-warn:#8a5a00; --aio-hover:rgba(0,0,0,.05); --aio-ring:#c4501e; }
.acframe * { box-sizing:border-box; }
.ac-nav { background:#fbfaf7; border-right:1px solid var(--line); padding:14px 10px; display:flex; flex-direction:column; overflow-y:auto; }
.ac-brand { font-weight:700; padding:4px 8px 10px; border-bottom:1px solid var(--line); margin-bottom:8px; }
.ac-brand small { display:block; font-weight:400; font-size:11px; color:var(--sub); }
.ac-link { display:flex; align-items:center; gap:8px; padding:8px; border-radius:8px; color:var(--ink); background:none; border:0; font:inherit; text-align:left; cursor:pointer; width:100%; }
.ac-link:hover { background:#f3efe8; }
.ac-link.on { background:#f1e4dc; color:var(--accent); font-weight:600; }
.acframe button:focus-visible, .acframe a:focus-visible, .acframe summary:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.ac-b { margin-left:auto; background:var(--accent); color:#fff; border-radius:10px; font-size:11px; padding:0 7px; }
.ac-foot { margin-top:auto; font-size:11px; color:var(--sub); padding:8px; border-top:1px solid var(--line); }
.ac-foot a { color:var(--sub); text-decoration:underline; }
.ac-main { padding:18px 22px; overflow:auto; min-width:0; display:flex; flex-direction:column; }
.ac-top { display:flex; align-items:center; gap:12px; margin-bottom:14px; }
.ac-top h1 { font-size:20px; margin:0; font-weight:700; }
.ac-who { margin-left:auto; display:flex; gap:10px; align-items:center; font-size:12px; color:var(--sub); position:relative; }
.ac-sel { border:1px solid var(--line); background:#fff; border-radius:8px; padding:5px 12px; font:inherit; font-size:13px; color:var(--ink); cursor:pointer; }
.ac-menu-pop { position:absolute; right:0; top:34px; background:#fff; border:1px solid var(--line); border-radius:8px; box-shadow:0 4px 12px rgba(0,0,0,.12); width:220px; z-index:5; overflow:hidden; }
.ac-menu-pop button { display:block; width:100%; text-align:left; border:0; background:none; font:inherit; font-size:13px; color:var(--ink); padding:7px 12px; cursor:pointer; }
.ac-menu-pop button:hover { background:#f7f3ec; }
.ac-menu-pop button.on { background:#f1e4dc; color:var(--accent); font-weight:600; }
.ac-menu-pop small { display:block; color:var(--sub); padding:6px 12px; border-top:1px solid var(--line); font-size:11px; }
.ac-slots { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px; grid-auto-flow:row dense; }
.ac-slot { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:12px 14px; position:relative; min-width:0; }
.ac-slot.wide { grid-column:span 2; }
.ac-slot h3 { margin:0 0 6px; font-size:13px; color:var(--sub); font-weight:600; padding-right:84px; }
.ac-src { position:absolute; right:10px; top:10px; font-size:10px; color:#8b9692; border:1px dashed #c9c5bb; border-radius:4px; padding:0 5px; }
.ac-big { font-size:24px; font-weight:700; line-height:1.5; }
.ac-pills { display:flex; gap:6px; flex-wrap:wrap; }
.ac-pill { display:inline-block; line-height:1.7; font-size:11px; border-radius:10px; padding:0 8px; white-space:nowrap; }
.ac-p-warn { background:#fbefd9; color:#8a5a00; } .ac-p-bad { background:#f8e1df; color:var(--bad); } .ac-p-ok { background:#e2f1e8; color:#246640; } .ac-p-muted { background:#eee; color:#555; }
.ac-btn { display:inline-block; border:1px solid var(--line); border-radius:6px; padding:2px 10px; background:#fff; color:var(--ink); font:inherit; font-size:12px; cursor:pointer; white-space:nowrap; text-decoration:none; }
.ac-btn:hover:not(:disabled) { border-color:var(--sub); }
.ac-btn.pri { background:var(--accent); border-color:var(--accent); color:#fff; }
.ac-btn:disabled { opacity:.55; cursor:default; }
.ac-row { padding:7px 0; border-top:1px solid var(--line); display:flex; gap:8px; align-items:baseline; font-size:13px; }
.ac-row:first-child { border-top:0; }
.ac-row > .ac-t { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ac-row button.ac-t { border:0; background:none; font:inherit; color:inherit; text-align:left; padding:0; cursor:pointer; }
.ac-row button.ac-t:hover { text-decoration:underline; }
.ac-when { color:var(--sub); font-size:11px; white-space:nowrap; }
.ac-muted { color:var(--sub); font-size:13px; margin:4px 0; }
.ac-err { color:var(--bad); font-size:13px; margin:6px 0; }
.ac-done { color:var(--ok); font-size:13px; margin:6px 0; }
.ac-trend { margin:10px 0 6px; } .ac-trend figcaption { font-size:13px; font-weight:600; } .ac-trend figcaption .ac-when { font-weight:400; }
.ac-trend-key { display:flex; flex-wrap:wrap; gap:2px 14px; font-size:12px; margin:2px 0 4px; font-variant-numeric:tabular-nums; }
.ac-trend-key i { display:inline-block; width:14px; height:3px; border-radius:2px; margin-right:5px; vertical-align:middle; } .ac-trend-key i.dash { height:0; border-top:1px dashed var(--sub); border-radius:0; }
.ac-trend-plot { position:relative; padding-left:46px; } .ac-trend-plot svg { display:block; width:100%; height:120px; overflow:visible; }
.ac-trend-plot svg:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.ac-trend-plot span { position:absolute; left:0; font-size:11px; color:var(--sub); } .ac-trend-plot .hi { top:0; } .ac-trend-plot .lo { bottom:0; }
.ac-trend-x { display:flex; justify-content:space-between; padding-left:46px; }
.ac-trend summary { font-size:12px; color:var(--sub); cursor:pointer; min-height:24px; } .ac-trend-tbl { max-height:220px; overflow:auto; }
.ac-trend table { border-collapse:collapse; font-size:12px; font-variant-numeric:tabular-nums; } .ac-trend th, .ac-trend td { text-align:right; padding:2px 12px 2px 0; border-bottom:1px solid var(--line); font-weight:400; } .ac-trend th:first-child, .ac-trend td:first-child { text-align:left; }
.ac-office { position:relative; height:240px; border-radius:8px; overflow:hidden; background:linear-gradient(135deg,#e9e4d8,#d7e3dc); }
.ac-office iframe { width:250%; height:250%; border:0; transform:scale(.4); transform-origin:0 0; pointer-events:none; }
.ac-office > button { position:absolute; inset:0; width:100%; height:100%; border:0; background:none; cursor:pointer; }
.ac-view { flex:1; width:100%; min-height:520px; border:0; border-radius:8px; background:#fff; }
.ac-gate { grid-column:1/-1; align-self:center; justify-self:center; padding:48px 24px; max-width:520px; text-align:center; }
.ac-card { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:12px 16px; margin:0 0 12px; max-width:860px; }
.ac-card h2 { font-size:15px; margin:0 0 6px; }
.ac-card h3 { font-size:14px; margin:0; font-weight:700; overflow-wrap:anywhere; }
.ac-text { white-space:pre-wrap; overflow-wrap:anywhere; margin:6px 0; font-size:13.5px; }
.ac-k { font-size:12px; color:var(--sub); margin:10px 0 0; }
.ac-opt { display:flex; gap:8px; align-items:flex-start; padding:5px 0; cursor:pointer; }
.ac-opt small { display:block; color:var(--sub); }
.ac-in { width:100%; min-height:38px; border:1px solid var(--line); border-radius:8px; padding:7px 10px; font:inherit; background:#fff; color:var(--ink); resize:vertical; }
.ac-acts { display:flex; gap:8px; flex-wrap:wrap; margin-top:10px; align-items:center; }
.ac-acts .ac-btn { padding:5px 14px; font-size:13px; }
.ac-talk .aioc-top .aioc-st { display:none; }
.ac-tabs { display:flex; gap:8px; margin:0 0 12px; }
.ac-tabs .ac-btn[aria-pressed="true"] { background:#f1e4dc; color:var(--accent); border-color:var(--accent); font-weight:600; }
@media (max-width: 900px) {
  .ac-slots { grid-template-columns:minmax(0,1fr); } .ac-slot.wide { grid-column:auto; } .ac-row > span.ac-t { white-space:normal; overflow-wrap:anywhere; }
}
@media (max-width: 720px) {
  .acframe { grid-template-columns:minmax(0,1fr); grid-template-rows:auto minmax(0,1fr); }
  .ac-nav { border-right:0; border-bottom:1px solid var(--line); padding:8px; overflow:visible; }
  .ac-brand { padding:0 4px 6px; margin-bottom:6px; }
  .ac-menu { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:4px; } .ac-link { justify-content:center; text-align:center; font-size:12px; line-height:1.35; padding:6px 2px; min-height:44px; flex-wrap:wrap; gap:2px 4px; } .ac-b { margin-left:0; }
  .ac-foot { border:0; padding:4px; margin:0; } .ac-main { padding:12px; }
}
`;
