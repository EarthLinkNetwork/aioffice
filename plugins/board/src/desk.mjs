// 秘書の画面（タスクボードの「秘書」の表示）。いちばん上に入力欄「秘書に話す」、その下に「いま決めてほしい件」を件カードで、下に「進めている件」を 1 行ずつ出す。
// 設計: docs/design/2026-11-24-secretary-conversation-kanban.md §4.1・§4.2。モック: docs/mocks/secretary-board.html の「秘書」
// 件カードは 件の名前 → 概要 → 決めてほしい事 → 私なら → なぜなら → ボタン。どの件も課題で、札を押すと件のページ（担当との会話）が開く
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react';
import { DICT } from '../../office/src/i18n.mjs';
import { Button, Link } from '../../office/src/controls.mjs';
import { AskBox, PastTalks, TalksSection, ASK_CSS } from './ask.mjs';
import { dayAt, loadThreads, threadList, todayThread } from './thread-lib.mjs';
import { askGate, isTalk, talkRows, settleDesk, makeReads } from './ask-lib.mjs';
import { headingTable, pickCase, excerptOf, proposalsOf, doComment, deskSplit, laterAfter, DESK_STEP, goPatch, goDone, isOpenAsk, canDrop, dropPatch, dropDone, caseChoices, pickComment } from './case-lib.mjs';

const TABLE = headingTable(DICT);
const LATER_KEY = 'aioffice.board.later';
const DESK_WAIT_MS = 3000;
const THREADS_MS = 60_000, PAST_ROWS = 30; // 話の記録の読み直しの間・出す数
const CARD_ROWS = ['summary', 'ask', 'rec', 'why'];
const readLater = () => { try { return laterAfter(JSON.parse(globalThis.localStorage?.getItem(LATER_KEY) || '{}')); } catch { return {}; } };
const writeLater = v => { try { globalThis.localStorage?.setItem(LATER_KEY, JSON.stringify(v)); } catch { /* 覚えられなくても動く */ } };

export const DESK_CSS = `
.aiod-h { font-size: 13px; color: var(--aio-muted); font-weight: 600; margin: 22px 0 10px; }
.aiod-card { background: var(--aio-card); border: 1px solid var(--aio-line); border-radius: 14px; padding: 14px 16px; margin: 0 0 16px; max-width: 780px; }
.aiod-top { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
.aiod-title { font-size: 16px; font-weight: 700; line-height: 1.45; overflow-wrap: anywhere; }
.aiod-card .aioc-box { border: 0; padding: 0; margin: 10px 0 4px; background: transparent; }
.aiod-acts { display: flex; gap: 14px; flex-wrap: wrap; align-items: center; margin-top: 12px; }
.aiod-acts .aio-btn { padding-top: 6px; padding-bottom: 6px; }
.aiod-prop { border-top: 1px solid var(--aio-line); padding: 12px 0; display: grid; gap: 6px; justify-items: start; }
.aiod-prop:first-child { border-top: 0; }
.aiod-prop-t { font-weight: 700; overflow-wrap: anywhere; }
.aiod-prop-e { font-size: 12.5px; overflow-wrap: anywhere; }
.aiod-line { display: flex; gap: 10px; align-items: baseline; padding: 7px 0; border-top: 1px solid var(--aio-line); max-width: 780px; }
.aiod-line:first-of-type { border-top: 0; }
` + ASK_CSS;

// secretary: usePluginData('secretary') の答え（{ data: { state, id, name }, loading, error }）。companyId: 話を作る会社
// listLoading: 課題の一覧をまだ読んでいない（読み込み中の間も入力欄だけは上に出す）
export function DeskView({ api, t, rows, agents, hrefOf, openCase, onChanged, secretary, companyId, listLoading = false }) {
  const [later, setLater] = useState(readLater);
  // 開いている本人の id（話の欄・振り分けに使う）。undefined = 読み中、'' = 読めなかった（振り分けず今までどおり）
  const [myId, setMyId] = useState(undefined);
  useEffect(() => { let on = true; api.me().then(s => { if (on) setMyId(String(s?.user?.id || '')); }, () => { if (on) setMyId(''); }); return () => { on = false; }; }, [api]);
  const gate = askGate(secretary);
  // 振り分けの材料がそろうまで、決めてほしい物を出さない（出してから動かない）。ただし待つのは DESK_WAIT_MS まで。
  // 過ぎたら振り分けずに出す（worker や session の返事が遅い時に、決めてほしい件を隠さない）。一度出した会社では、読み直しの間も消さない
  const settled = myId !== undefined && !secretary?.loading;
  const [waited, setWaited] = useState(null);
  useEffect(() => { const id = setTimeout(() => setWaited(companyId), DESK_WAIT_MS); return () => clearTimeout(id); }, [companyId]);
  const seen = useRef(null);
  if (settled) seen.current = companyId;
  const ready = settled || waited === companyId || seen.current === companyId;
  const tctx = useMemo(() => ({ secretaryId: secretary?.data?.id || '', myUserId: myId || '', dailyTitle: secretary?.data?.dailyTitle, timeZone: secretary?.data?.timeZone }), [secretary?.data?.id, secretary?.data?.dailyTitle, secretary?.data?.timeZone, myId]);
  // 話の記録（今日の定期の話と、終わった話も）。会社か秘書が替わったら、前の答えは使わない（key で見分け、後から届いた古い答えも捨てる）
  const threadKey = tctx.secretaryId && myId ? `${companyId}|${tctx.secretaryId}|${myId}` : '';
  const [threads, setThreads] = useState({ key: null, list: [], failed: false });
  const [threadTick, setThreadTick] = useState(0);
  useEffect(() => {
    if (!threadKey) return undefined;
    let on = true;
    const read = () => loadThreads({ companyId, secretaryId: tctx.secretaryId, fetchFn: (...args) => fetch(...args) }).then(list => { if (on) setThreads({ key: threadKey, list, failed: false }); }, () => { if (on) setThreads(s => (s.key === threadKey && !s.failed ? { ...s, stale: true } : { key: threadKey, list: [], failed: true })); });
    read();
    const id = setInterval(() => { if (globalThis.document?.visibilityState !== 'hidden') read(); }, THREADS_MS);
    return () => { on = false; clearInterval(id); };
  }, [threadKey, threadTick]);
  const known = threads.key === threadKey && !!threadKey;
  const thread = { status: known ? (threads.failed ? 'error' : 'ok') : myId === '' ? 'error' : 'loading', today: () => (known ? todayThread(threads.list, tctx) : null) };
  const [shown, setShown] = useState(DESK_STEP);
  const [cases, setCases] = useState({});   // 課題の id → { kase（件の中身・無ければ null）, at（読んだ時の課題の更新時刻） }
  const [busyId, setBusyId] = useState(null);
  const [errId, setErrId] = useState(null);
  const [dropId, setDropId] = useState(null); // 「取り下げる」を 1 回押した件（もう 1 回押すと取り下げる）
  const [dropErr, setDropErr] = useState(null);
  const gone = useRef(new Set()); // 取り下げが通った件（一覧の読み直しが効かなかった時に、同じ件をもう一度取り下げさせない）
  const reads = useRef(null); if (!reads.current) reads.current = makeReads();
  const [again, setAgain] = useState(0); // 読んでいる間に更新された課題を読み直す合図
  const base = useMemo(() => deskSplit(rows, later), [rows, later]);
  // 秘書との普通の話（件の形・提案の無い返事）は、決めてほしい物からも進めている物からも外し、話の欄にだけ出す
  const split = useMemo(() => settleDesk(base, tctx, cases), [base, tctx, cases]);
  const talks = useMemo(() => talkRows(rows, tctx), [rows, tctx]);
  const past = useMemo(() => (known ? threadList(threads.list, tctx).filter(r => !talks.some(x => String(x.id) === r.id)).slice(0, PAST_ROWS) : []), [known, threads, tctx, talks]);
  const visible = split.decide.slice(0, shown);
  // 「止まっている」の件のうち、担当が件の形で書いた物（持ち主の番）だけを足す
  const heldShown = split.held.filter(r => cases[r.id]?.open);
  const heldReading = split.reading || split.held.some(r => !cases[r.id]);
  // 話の確認待ちは、件の形があるかを見分けるために、決めてほしい物に出す前にコメントを読む
  const talkReview = base.decide.filter(r => isTalk(r.issue, tctx));
  const toRead = [...new Map([...visible, ...split.held, ...talkReview].map(r => [r.id, r])).values()];
  const agentName = id => (agents || []).find(a => String(a.id) === String(id))?.name || t('board_no_agent');

  // 見えている件だけ、コメントを読んで件の中身を取り出す。課題が更新されたら読み直す。
  // 読みの結果は、途中で一覧が変わっても捨てない（捨てると、読み中の印だけが残って「読み込み中」のままになる）
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    for (const r of toRead) {
      const at = String(r.issue.updatedAt || '');
      if (!reads.current.start(r.id, at, cases[r.id]?.at)) continue;
      const put = (cs, okAt, failed = false) => { const missed = reads.current.end(r.id); if (!mounted.current) return; if (missed) setAgain(n => n + 1); setCases(m => ({ ...m, [r.id]: (k => ({ kase: k, open: isOpenAsk(k, cs), props: proposalsOf(r.issue, cs), text: excerptOf(r.issue, cs), at: okAt, failed }))(pickCase(r.issue, cs, TABLE)) })); };
      // 読めなかった時は本文だけで出し、次に一覧が変わった時にまた読む（at を覚えない）
      api.comments(r.id).then(cs => put(Array.isArray(cs) ? cs : cs?.items || [], at), () => put([], null, true));
    }
  }, [api, again, toRead.map(r => `${r.id}@${r.issue.updatedAt}`).join('|')]);

  const snooze = id => { setDropId(null); const v = laterAfter(later, id); setLater(v); writeLater(v); };
  const unsnooze = () => { setLater({}); writeLater({}); };
  // 推奨で進める: 持ち主の一言と未着手に戻す更新を 1 回で送る（件のページの同じボタンと同じ動き）
  async function go(r, body = t('case_go_comment'), key = r.id) {
    if (busyId) return;
    setBusyId(key); setErrId(null); setDropId(null);
    try { if (!goDone(await api.patchIssue(r.id, goPatch(body)))) throw new Error('not moved'); await onChanged?.(); }
    catch { setErrId(r.id); }
    finally { setBusyId(null); }
  }

  // 取り下げる: 取り消しと持ち主の一言を 1 回の更新で送る。
  // 取り消した後に別でコメントを書くと、本体が「閉じた件への人のコメント」として件を未着手に戻し、担当を起こす
  async function drop(r) {
    if (busyId) return;
    setBusyId(`drop:${r.id}`); setDropErr(null);
    try { if (!dropDone(await api.patchIssue(r.id, dropPatch(t('desk_drop_comment'))))) throw new Error('not cancelled'); gone.current.add(r.id); setDropId(null); await onChanged?.(); }
    catch { setDropErr(r.id); }
    finally { setBusyId(null); }
  }

  const row = (k, v) => h('div', { key: k, className: `aioc-row aioc-row-${k}` }, h('div', { className: 'aioc-k' }, t(`case_h_${k}`)), h('div', { className: 'aioc-v' }, v));
  const card = r => {
    const c = cases[r.id], kase = c?.kase;
    return h('article', { key: r.id, className: 'aiod-card', 'data-desk-card': r.id },
      h('div', { className: 'aiod-top' },
        h(Link, { className: 'aiod-title aiob-title', href: hrefOf(r.issue), onClick: openCase(r.id) }, r.issue.title),
        h('span', { className: 'aioc-st' }, t(r.column === 'blocked' ? 'board_col_blocked' : 'board_col_review'))),
      h('div', { className: 'aiob-meta' }, h('span', { className: 'aiob-muted' }, t('board_agents'), ' ', r.agentId ? agentName(r.agentId) : t('board_no_agent'))),
      !c ? h('p', { className: 'aiob-muted' }, t('loading'))
        // 秘書の見回りの提案は、1 つずつ（題 → 中身 → 根拠 → これを進める）で出す
        : c.props ? h('div', { 'data-desk-shape': 'proposals' }, ...c.props.map((x, i) => h('div', { key: i, className: 'aiod-prop', 'data-desk-prop': `${r.id}:${i + 1}` },
          h('div', { className: 'aiod-prop-t' }, `${i + 1}. ${x.title}`),
          // 決めてほしい事のある提案は、件カードの形（概要 → 決めてほしい事 → 私なら → なぜなら）で出す。古い形の提案は中身だけ
          (x.ask || x.recommend || x.why) ? h('div', { className: 'aioc-box', style: { width: '100%' } }, ...[['summary', x.detail], ['ask', x.ask], ['rec', x.recommend], ['why', x.why]].filter(([, v]) => v).map(([k, v]) => row(k, v)))
            : x.detail ? h('div', { className: 'aioc-v' }, x.detail) : null,
          x.evidence.length ? h('div', { className: 'aiob-muted aiod-prop-e' }, t('case_h_evidence'), ': ', x.evidence.join(' / ')) : null,
          // 決めてほしい事だけで推奨の無い提案は、進めるボタンを出さない（何を進めるかが決まっていない。開いて話す）
          x.ask && !x.recommend ? null : h(Button, { kind: 'tab', small: true, busy: busyId === `${r.id}:${i + 1}`, disabled: !!busyId, onClick: () => go(r, doComment(t('desk_do_comment'), i + 1, x.title), `${r.id}:${i + 1}`), 'data-desk-do': `${r.id}:${i + 1}` }, x.recommend ? t('case_go') : t('desk_do')))))
        : kase ? h('div', { className: 'aioc-box', 'data-desk-shape': kase.from }, ...CARD_ROWS.filter(k => kase[k]).map(k => row(k, kase[k])))
          : c.text ? h('div', { className: 'aioc-box', 'data-desk-shape': 'text' }, row('summary', c.text))
            : h('p', { className: 'aiob-muted', 'data-desk-shape': 'none' }, t('case_no_shape')),
      errId === r.id ? h('p', { className: 'aiob-err', role: 'alert' }, t('case_err_go')) : null,
      dropErr === r.id ? h('p', { className: 'aiob-err', role: 'alert' }, t('desk_err_drop')) : null,
      h('div', { className: 'aiod-acts' },
        // 担当が節「選択肢」に書いた選択肢があれば、それを押せるようにする（押すと、選んだ名前の一言つきで担当に戻す）。「推奨で進める」は caseChoices の決まりで出す
        ...(kase ? caseChoices(kase).picks.map((o, n) => h(Button, { key: `opt${n}`, kind: o.recommended ? 'primary' : 'tab', busy: busyId === `${r.id}:o${n + 1}`, disabled: !!busyId, title: o.effect || undefined, onClick: () => go(r, pickComment(t('case_pick_comment'), o.label), `${r.id}:o${n + 1}`), 'data-desk-pick': `${r.id}:${n + 1}` }, o.label)) : []),
        kase && caseChoices(kase).go ? h(Button, { kind: 'primary', busy: busyId === r.id, disabled: !!busyId, onClick: () => go(r), 'data-desk-go': r.id }, t('case_go')) : null,
        h(Link, { kind: kase?.rec ? 'link' : 'button', href: hrefOf(r.issue), onClick: openCase(r.id), 'data-desk-open': r.id }, t('desk_open')),
        h(Button, { kind: 'linkish', onClick: () => snooze(r.id), 'data-desk-later': r.id }, t('desk_later')),
        // 取り下げは 2 回押す（1 回の押し間違いで件を消さない）。2 回目のボタンは 1 回目と別の位置に出す（ダブルクリックで通さない）
        !canDrop(r, c) || gone.current.has(r.id) ? null : dropId === r.id
          ? [h(Button, { key: 'n', kind: 'linkish', disabled: !!busyId, onClick: () => setDropId(null), 'data-desk-drop-no': r.id }, t('desk_drop_no')),
            h(Button, { key: 'y', kind: 'secondary', busy: busyId === `drop:${r.id}`, disabled: !!busyId, onClick: () => drop(r), 'data-desk-drop-yes': r.id }, t('desk_drop_yes'))]
          : h(Button, { kind: 'linkish', disabled: !!busyId, onClick: () => { setDropId(r.id); setDropErr(null); }, 'data-desk-drop': r.id }, t('desk_drop'))));
  };

  // 入力欄「秘書に話す」は画面のいちばん上（「いま決めてほしいタスク」より前）。読み込み中も同じ場所に出し続け、
  // 読み終わっても作り直さない（根の div と最初の子の位置が変わらないので、入力中の文や focus が消えない）
  const askBox = h(AskBox, { api, t, companyId, gate, thread, onReload: () => { setThreadTick(n => n + 1); return onChanged?.(); }, onOpen: id => openCase(id)() });
  // 開いている本人・秘書の状態・一覧を読んでいる間（本人・秘書は長くて DESK_WAIT_MS）は、一覧を出さずに読み込み中と出す（一度出した物が話の欄へ動かない）
  if (!ready || listLoading) return h('div', { 'data-board-desk': 'loading' }, askBox, h('p', { className: 'aiob-muted' }, t('loading')));
  const nDecide = split.decide.length + heldShown.length;
  return h('div', { 'data-board-desk': String(nDecide), 'data-desk-reading': heldReading ? '1' : '0' },
    askBox,
    h('div', { className: 'aiod-h' }, t('desk_decide'), ' ', nDecide),
    nDecide ? [...visible, ...heldShown].map(card) : h('p', { className: 'aiob-muted' }, t(heldReading ? 'loading' : 'desk_none')),
    split.decide.length > shown ? h(Button, { kind: 'linkish', onClick: () => setShown(n => n + DESK_STEP) }, t('board_more'), split.decide.length - shown) : null,
    split.later.length ? h('p', { className: 'aiob-muted', 'data-desk-later-count': String(split.later.length) }, t('desk_later_n'), split.later.length, ' ', h(Button, { kind: 'linkish', onClick: unsnooze }, t('desk_later_undo'))) : null,
    h('div', { className: 'aiod-h' }, t('desk_going'), ' ', split.going.length),
    split.going.length ? split.going.slice(0, 30).map(r => h('div', { key: r.id, className: 'aiod-line', 'data-desk-going': r.id },
      h(Link, { className: 'aiob-title', href: hrefOf(r.issue), onClick: openCase(r.id) }, r.issue.title),
      h('span', { className: 'aiob-muted' }, r.agentId ? agentName(r.agentId) : t('board_no_agent'))))
      : h('p', { className: 'aiob-muted' }, t('desk_going_none')),
    // 秘書との話（入力欄は上へ移した・2026-12-16 の決め）
    h(TalksSection, { api, t, rows: talks, pending: !settled && !talks.length, unknownMe: !myId, unknownSec: !tctx.secretaryId, hrefOf, openCase, onChanged }),
    h(PastTalks, { t, rows: past, failed: known && threads.failed, dayOf: at => (at ? dayAt(at, tctx.timeZone) : ''), hrefOf, openCase }));
}
