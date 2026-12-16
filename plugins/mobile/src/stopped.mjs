import { schedule } from '../../defaults.mjs';
// 担当が止まっているお知らせ（範囲 docs/review/2026-12-04-writer-format-scope.md 保証 B1〜B6・前の範囲 2026-11-25-app-agent-stopped-notice-scope.md）。
// 2026-12-04 の持ち主の画面（「これも、どうしろっていうの？」）: 理由が「エラー」の 1 語だけで、することが「オフィスの担当の画面で理由を見てください」だった。
// ここでは、止まった理由（担当の errorReason）を読んで要点の文にし、自動で戻る物（利用枠・止めている担当）は戻らないまま 6 時間たつまで出さず、
// 持ち主が決める事を、カードに今ある 2 つの口（「閉じる」・「秘書と話す」）だけで選べる形に書く。新しい押す口は作らない（担当の再開の口は mobile に無い）。
import { QUOTA_ERROR_RE, redactSecrets } from '../../notify/src/lib.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
export const STOPPED_PAUSE_DAYS = 3;
export const STOPPED_AUTO_GRACE_MS = 6 * 60 * 60 * 1000; // 自動で戻る物を出すまで待つ長さ（5 時間の枠が戻るより長く）
// エラーも出すまで待つ長さ（0.18.0）。定期で動く担当は 1 回の失敗でエラーになり、次の回が通ると自分で戻る（2026-12-13 の公開の時計は 3 分後に戻った）。
// 戻る物を人に聞かない（持ち主 2026-12-13「動くはずのものが止まっていて、直すか止めたままにするかって、そもそも質問がおかしい」）
export const STOPPED_ERROR_GRACE_MS = 30 * 60 * 1000;
// 秘書に直させる課題の出どころ（0.18.0）。エラーが待つ長さを過ぎても戻らない担当ごと・止まりごとに 1 件
export const STOPPED_FIX_ORIGIN = 'plugin:aioffice.mobile:stopped-fix';
export const STOPPED_SHOWN_MAX = 10;
export const STOPPED_GIST_MAX = 80;
const str = (v, n = 200) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);

// 理由の種類: guard（利用枠の守り）・quota（利用枠に当たった）は自動で戻る。paused（止めている）も、枠の守りなら自動で戻り、人が止めたなら持ち主は知っている。
// error は自動では戻らないが、定期の担当は次の回で戻るので 30 分待ってから出す（STOPPED_ERROR_GRACE_MS）
export const KIND_ORDER = ['error', 'guard', 'quota', 'paused'];
const REASON_WORD = { error: 'エラー', guard: 'AI の利用枠の守り', quota: 'AI の利用枠', paused: '止めています' };
const AUTO = new Set(['guard', 'quota', 'paused']);

// error の文から要点の文を作る（決まった型に当たれば決まった文・当たらなければ秘密と道を伏せた先頭 80 字）
const ERROR_GISTS = [
  [/\bE2BIG\b|argument list too long/i, '起動の時に渡す中身が大きすぎて、担当を起動できません'],
  [/\bENOENT\b|command not found|no such file/i, '担当を動かすプログラムかファイルが見つかりません'],
  // 401・403 は HTTP の状態として書かれた時だけ当てる（「line 401」のような数では当てない）
  [/\b(?:HTTP|status(?: code)?)[ :/]*40[13]\b|\b40[13] (?:Unauthori[sz]ed|Forbidden)\b|unauthori[sz]ed|forbidden|invalid[_ ]api[_ ]key|authentication (?:failed|required|error)|not logged in|log ?in required|token (?:has )?expired/i, 'ログインか鍵が切れていて、AI に入れません'],
  [/timed? ?out|\bETIMEDOUT\b/i, '時間切れで止まりました'],
  [/\bECONNREFUSED\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bENETUNREACH\b|\bECONNRESET\b|fetch failed|network (?:error|is unreachable)/i, 'つながらない相手があって止まりました'],
];
export function sanitizeGist(text, n = STOPPED_GIST_MAX) {
  const s = redactSecrets(str(text, 2000))
    // ファイルの道は出さない（codex P2: 日本語・空白を含む道と直下のファイルも）。囲みの中に / がある物は囲みごと、
    // 囲みの無い道は / から区切り（改行・囲み・括弧・, ;）までを伏せる（後ろの語も消えるが、要点より道を伏せる方を先にする）
    .replace(/(['"`])[^'"`\n]*\/[^'"`\n]*\1/g, '[道]')
    .replace(/(^|[\s(=:,[])(?:~|\.{1,2})?\/[^\n'"`)\],;]*/g, '$1[道]')
    .replace(/\s+/g, ' ').trim();
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}
export function stopReasonOf(agent) {
  if (agent?.status === 'paused') return { kind: 'paused', gist: '止められています（人が止めたか、AI の利用枠の守りが止めました）' };
  const text = str(agent?.errorReason, 2000).trim();
  if (/^AI Office guard:/.test(text)) return { kind: 'guard', gist: '利用枠が上限に近いので、守りが担当の起動を止めています' };
  if (text && QUOTA_ERROR_RE.test(text)) return { kind: 'quota', gist: 'AI の利用枠の上限に当たりました' };
  if (!text) return { kind: 'error', gist: 'エラーで止まりました（理由の文は残っていません）' };
  const hit = ERROR_GISTS.find(([re]) => re.test(text));
  return { kind: 'error', gist: hit ? hit[1] : `エラーで止まりました（エラーの文の要点: ${sanitizeGist(text)}）` };
}

// 止まっている担当: error の担当と、pausedAt が 3 日以内の paused の担当（terminated は数えない）。理由の種類・名前の順に並べる
export function stoppedRows(agents, nowMs) {
  const rows = [];
  for (const a of Array.isArray(agents) ? agents : []) {
    if (!a || typeof a !== 'object') continue;
    if (a.status === 'paused') {
      const at = Date.parse(a.pausedAt || '');
      if (!(Number.isFinite(at) && nowMs - at <= STOPPED_PAUSE_DAYS * DAY_MS)) continue;
    } else if (a.status !== 'error') continue;
    const r = stopReasonOf(a);
    const name = str(a.name, 80);
    rows.push({ key: str(a.id, 120) || `name:${name}`, name, kind: r.kind, reason: REASON_WORD[r.kind], auto: AUTO.has(r.kind), gist: r.gist });
  }
  return rows.sort((x, y) => KIND_ORDER.indexOf(x.kind) - KIND_ORDER.indexOf(y.kind) || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
}

// 担当ごとの最初に見た時刻（seen）を今の行に合わせて進め、出す行を決める。
// error は STOPPED_ERROR_GRACE_MS、自動で戻る物は STOPPED_AUTO_GRACE_MS、最初に見てからたっても戻らない時だけ出す
// hold: 今まさに実行中の担当の key（0.18.0）。実行中はまだ戻ったと数えず、最初に見た時刻を持ち続ける（実行のたびに数え直すと、ずっと失敗していても出ない）
export function stoppedVisible(rows, seen, nowMs, { hold = [] } = {}) {
  const next = {};
  for (const k of hold) if (Number.isFinite(seen?.[k])) next[k] = seen[k];
  for (const r of rows) next[r.key] = Number.isFinite(seen?.[r.key]) ? seen[r.key] : nowMs;
  const visible = rows.filter(r => nowMs - next[r.key] >= (r.auto ? STOPPED_AUTO_GRACE_MS : STOPPED_ERROR_GRACE_MS));
  return { seen: next, visible };
}

// 「秘書と話す」の相手（設定の secretaryId）が動けるか。動けない時は { gist } を返す（相手が分からない・動いている時は null）。
// 止まりの行（stoppedRows）は 3 日より前に止めた担当と 6 時間待つ自動の物を外すので、行ではなく担当の一覧そのものを見る
export function talkDownOf(agents, talkId) {
  if (typeof talkId !== 'string' || !talkId || !Array.isArray(agents)) return null;
  const a = agents.find(x => x && x.id === talkId);
  if (!a) return { gist: '秘書が担当の一覧に見つかりません' };
  if (a.status === 'terminated') return { gist: '秘書は辞めた扱いになっています' };
  if (a.status === 'error' || a.status === 'paused') return { gist: stopReasonOf(a).gist };
  return null;
}

const jstClock = ms => { const d = new Date(Number(ms) + schedule.jstOffsetMs).toISOString(); return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))} ${d.slice(11, 16)}`; };

// 秘書に直させる（0.18.0）: 出す行のうち error の担当ごとに、秘書あての課題を 1 件。
// fixes: { [担当の key]: { at（作った時刻）, originId, issueId, identifier, pending } }。open: key → 課題が開いているか（読めない時は null = 開いている扱い）
// - 前の課題が開いている間（作りかけ pending を含む）は作らず、その課題を「直している」に使う
// - 前の課題が閉じていても、作ってから STOPPED_FIX_COOLDOWN_MS の間は作り直さない（戻してはまた落ちる担当で課題が積まれない）。その間は今までの選べる事を出す
// - 今の行に無い担当の覚えも、課題が開いている間と冷ます間は持つ（実行のたびに覚えを捨てない）
export const STOPPED_FIX_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export function stoppedFixPlan({ rows, fixes = {}, open = {}, nowMs }) {
  const keep = {};
  const create = [];
  const fixing = {};
  // 課題の id の無い記録（作れなかった・作りかけが見つからなかった）は直していない扱い（冷ます間は今までの選べる事を出し、その後に作り直す）
  const live = (k, f) => !!f.pending || (!!f.issueId && open[k] !== false);
  for (const [k, f] of Object.entries(fixes || {})) {
    if (!f || typeof f !== 'object') continue;
    if (live(k, f) || nowMs - (Number(f.at) || 0) < STOPPED_FIX_COOLDOWN_MS) keep[k] = f;
  }
  for (const r of Array.isArray(rows) ? rows : []) {
    if (r.kind !== 'error') continue;
    const f = keep[r.key];
    if (f && live(r.key, f)) fixing[r.key] = f;
    else if (!f) create.push(r);
  }
  return { keep, create, fixing };
}
export function stoppedFixIssue(row, seenAt) {
  // seenAt: この止まりを最初に見た時刻
  return {
    title: `止まった担当を直す: ${str(row.name, 80)}`.slice(0, 120),
    description: [
      `担当「${str(row.name, 80)}」がエラーで止まり、${jstClock(seenAt)} から 30 分たっても戻っていません。`,
      `止まった理由の要点: ${row.gist}`,
      `担当の id: ${row.key}`,
      '',
      'してほしい事:',
      '1. 担当の最後の実行の記録（エラーの文・出力）を読み、なぜ止まったかを確かめる。',
      '2. 直せる物は直し、担当を起こし直して（POST /api/agents/<担当の id>/wakeup）、次の実行が通ることを確かめる。',
      '3. 起こし直しが断られた・直せない時は、何が要るか（ログイン・支払い・設定など、人の操作）を持ち主への問いにする。人の操作が要らない物を持ち主に聞かない（「直すか止めたままにするか」は聞かない）。',
      '4. 結果（何が起きて・何をして・今どうか）をこの課題に書いて done にする。',
      '',
      'この課題は受信箱の仕組みが自動で作りました。担当が戻れば、受信箱の止まりのお知らせは消えます。',
    ].join('\n'),
  };
}

// 選べる事: どれも、カードに今ある口（「閉じる」・「秘書と話す」）を押した後に起きる事まで書く
export const STOPPED_CHOICES = {
  fix: '秘書に調べて直させる: 「秘書と話す」を押して「直して」と送ると、秘書が止まった理由を調べ、直せる物は直します。直せない時は、何が要るかを返します。',
  keep: '止めたままにする: 「閉じる」を押します。今日はもう出ません。止まったままなら明日また出ます。',
  wait: '枠が戻るのを待つ: 「閉じる」を押します。枠が戻ると担当は自動で動き、このお知らせも消えます。',
  other: '秘書に別の手を探させる: 「秘書と話す」を押して「別の手を探して」と送ると、秘書が別の契約や別の担当に回せるかを調べて返します。',
  ask: '秘書に止めた理由を調べさせる: 「秘書と話す」を押して「止めた理由を調べて」と送ると、秘書が誰がなぜ止めたかと、再開してよいかを調べて返します。',
};
// 秘書が動けない時（talkDown）は、秘書に頼む選択肢（fix・other・ask）を出さない。押しても秘書は動けず、画面には何も起きないため
export const STOPPED_TALK_DOWN = gist => `秘書も止まっています（${gist}）。今「秘書と話す」で送っても、秘書が戻るまで返事はありません。秘書が戻った後もこの担当が止まっていれば、明日またこのお知らせが出るので、その時に頼めます。`;
export function stoppedChoicesOf(rows, { talkDown = false } = {}) {
  const kinds = new Set(rows.map(r => r.kind));
  const out = [];
  const add = k => { if (!out.includes(k)) out.push(k); };
  if (kinds.has('error')) { if (!talkDown) add('fix'); add('keep'); }
  if (kinds.has('guard') || kinds.has('quota')) { add('wait'); if (!talkDown) add('other'); }
  if (kinds.has('paused')) { if (!talkDown) add('ask'); add('keep'); }
  return out;
}

// rows: 出す行（stoppedVisible の visible）。seen: 担当ごとの最初に見た時刻。since: この止まりを最初に見た時刻（無ければ行の最初に見た時刻の最小）
// 題は push の本文にもなる（名前・理由は載せない）。版は題・行・日が変わった時だけ変わる（「何時間たっても」は行に入れない）
// talkDown: 「秘書と話す」の相手が動けない時の { gist }（talkDownOf）。あれば秘書に頼む選択肢を外し、そのことを要約と選べる事に書く
export function stoppedCard({ rows, seen = {}, since = null, day = null, talkDown = null, fixing = {} }) {
  const list = Array.isArray(rows) ? rows : [];
  const firsts = list.map(r => seen[r.key]).filter(Number.isFinite);
  const from = Number.isFinite(since) ? since : firsts.length ? Math.min(...firsts) : null;
  const fixOf = r => (r.kind === 'error' && fixing && fixing[r.key]) || null;
  const shown = list.slice(0, STOPPED_SHOWN_MAX).map(r => `${r.name}: ${r.gist}${Number.isFinite(seen[r.key]) ? `（${jstClock(seen[r.key])} から戻っていません）` : ''}${fixOf(r) ? `\n→ 秘書が直しています${fixOf(r).identifier ? `（${str(fixOf(r).identifier, 40)}）` : ''}` : ''}`);
  const more = list.length - shown.length;
  const names = list.length ? `${list[0].name}${list.length > 1 ? ` ほか ${list.length - 1} 人` : ''}` : '';
  const needsFix = list.some(r => r.kind === 'error' && !fixOf(r));
  const fixingAll = list.length > 0 && list.every(r => r.kind === 'error' && fixOf(r));
  const quotaOnly = !needsFix && list.every(r => r.kind === 'guard' || r.kind === 'quota');
  const down = !!(talkDown && talkDown.gist);
  const ask = fixingAll
    ? '秘書に直させています。直れば、このお知らせは消えます。ログイン・支払いなど人の操作が要る時だけ、秘書が受信箱に問いを出します。'
    : down
    ? (quotaOnly ? '秘書も止まっているので、枠が戻るのを待ってください。' : '秘書も止まっているので、今は止めたままにし、秘書が戻ってから頼んでください。')
    : needsFix ? '秘書に直させるか、止めたままにするかを決めてください。'
      : quotaOnly ? '枠が戻るのを待つか、秘書に別の手を探させるかを決めてください。'
        : '止めたままにするか、秘書に理由を調べさせるかを決めてください。';
  const choices = fixingAll ? [] : [...(down ? [STOPPED_TALK_DOWN(str(talkDown.gist, 120))] : []), ...stoppedChoicesOf(list.filter(r => !fixOf(r)), { talkDown: down }).map(k => STOPPED_CHOICES[k])];
  return {
    v: 1, id: 'stopped:agents', kind: 'notice', risk: 'internal', title: `担当 ${list.length} 人が止まっています`,
    summary: `${names} が止まっています${from != null ? `（${jstClock(from)} から）` : ''}。${ask}`, recommendation: '',
    options: [], deadline: null,
    sections: [
      { kind: 'body', full: true, label: '止まっている担当と理由', text: [...shown, ...(more > 0 ? [`ほか ${more} 人`] : [])].join('\n') },
      ...(choices.length ? [{ kind: 'steps', label: '選べること', text: choices.join('\n') }] : []),
    ],
    links: [], createdAt: null, requestedBy: null, actions: [],
    // 日本時間の日。閉じても翌日は版が変わって受信箱に戻る（片付くまで毎日 1 回出す・裁定 L9a308154）
    day: typeof day === 'string' ? day : null,
  };
}

// ---- 担当の状態に出ない止まり（0.16.0・範囲 docs/review/2026-12-07-stuck-not-pile-scope.md の 6） ----
// 担当は idle のまま、plugin の出来事の受け取りや cron の段が止まった物は、担当の status・errorReason（stoppedRows）に出ない。
// 外の見張り（社内の運用の見張りなど）が、board の鍵で POST /v1/tick?what=watch に今の止まりの行を渡し、ここで受信箱の止まりのお知らせ（stopped.watch）にする。
// 行: { key, label, gist, since, tried, fix }（文は見張りが書く。この plugin は名前や社内の言葉を足さない）。空の行を渡すと「戻った」でカードを消す。
// 渡された一覧が WATCH_FRESH_MS より古い（見張りが止まった）間は、止まりの行に「見張りの知らせが届いていない」の行を足して出し続ける（watchVisible）
export const WATCH_FRESH_MS = 60 * 60 * 1000;
export const WATCH_ROWS_MAX = 10;
const WATCH_KEY_RE = /^[A-Za-z0-9._:-]{1,120}$/;
// 見張りが渡した本文を確かめて、使える行だけを返す。形が違えば null（受け取らない）
export function watchRowsOf(body) {
  if (!body || typeof body !== 'object' || body.v !== 1 || !Array.isArray(body.rows)) return null;
  const out = [];
  for (const r of body.rows.slice(0, WATCH_ROWS_MAX)) {
    if (!r || typeof r !== 'object' || !WATCH_KEY_RE.test(String(r.key || '')) || !str(r.label).trim()) continue;
    const since = Date.parse(r.since || '');
    out.push({ key: String(r.key), label: sanitizeGist(r.label, 80), gist: sanitizeGist(r.gist || '', 200), since: Number.isFinite(since) ? since : null, tried: sanitizeGist(r.tried || '', 200), fix: sanitizeGist(r.fix || '', 300) });
  }
  return out;
}
// 今出す行。見張りの一覧が新しい時はその行。古い時は、最後の一覧に止まりがあれば、その行に「見張りの知らせが届いていない」の行を足して出し続ける
// （見張りが止まっただけで「戻った」と同じにしてお知らせを消さない・独立レビュー P2）。最後の一覧が空（戻った）なら出さない
export const WATCH_STALE_KEY = 'watch.stale';
export const watchVisible = (state, nowMs) => {
  if (!state || !Array.isArray(state.rows) || !Number.isFinite(state.at)) return [];
  if (nowMs - state.at <= WATCH_FRESH_MS) return state.rows;
  const rows = state.rows.filter(r => r && r.key !== WATCH_STALE_KEY);
  if (!rows.length) return [];
  return [...rows, { key: WATCH_STALE_KEY, label: '止まりの見張り', gist: `見張りからの知らせが ${jstClock(state.at)} から届いていません。上の止まりが直ったかは確かめられていません`, since: state.at, tried: '', fix: '' }];
};
// 鳴らすか: 前に鳴らした行（pushed）に無い key がある時だけ（同じ止まりで重ねない・戻ってまた止まったら鳴らす）
export const watchPushOf = (rows, pushed) => rows.some(r => !(pushed && pushed[r.key]));
// day: 日本時間の今日。付けるとアプリに「閉じる」が出る（閉じても、止まりが残れば翌日また出る・2026-12-12 持ち主「クローズする選択肢がない」）
export function watchStoppedCard({ rows, day = null }) {
  const list = Array.isArray(rows) ? rows : [];
  const from = list.map(r => r.since).filter(Number.isFinite);
  const head = list.length ? `${list[0].label}${list.length > 1 ? ` ほか ${list.length - 1} 件` : ''}` : '';
  return {
    v: 1, id: 'stopped:watch', kind: 'notice', risk: 'internal', title: `止まっています: ${head}`.slice(0, 120),
    summary: `${head} が止まっています${from.length ? `（${jstClock(Math.min(...from))} から）` : ''}。担当の画面では動いているように見えますが、仕事が回っていません。戻ると、このお知らせは消えます。`,
    recommendation: '', options: [], deadline: null,
    sections: list.flatMap(r => [
      { kind: 'body', full: true, label: r.label, text: [r.gist, r.since ? `${jstClock(r.since)} から` : ''].filter(Boolean).join('\n') },
      ...(r.tried ? [{ kind: 'field', label: 'AI が試した事', text: r.tried }] : []),
      ...(r.fix ? [{ kind: 'steps', label: '直し方', text: r.fix }] : []),
    ]),
    links: [], createdAt: null, requestedBy: null, actions: [],
    day: typeof day === 'string' ? day : null,
  };
}
