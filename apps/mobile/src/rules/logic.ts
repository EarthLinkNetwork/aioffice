// 業務ルールの画面の計算（RN に依らない部分）。言葉と動きは mock docs/mocks/mobile-board-history-rules.html の「業務ルール」と
// docs/mocks/business-rules.html（Web）に合わせる。判断のルールの欄は launcher/lib/business-rules/rule-file.mjs と同じ。
// 一覧の絞り込みはボードと同じ「折りたたみ＋選んだ物だけのチップ 1 行」。中身は 種類・担当・情報源。数の少ない物から並べ、0 の物は出さない。
import type { DecisionRule, RuleDraft, RuleItem, RuleTiming, RuleVersion, Routine, RoutineCatchUp, RoutineConcurrency, RulesPage } from '../notify/client';

export type ItemType = RuleItem['type'];
export const TYPE_LABEL: Record<ItemType, string> = { rule: '判断のルール', routine: '定期実行' };
export const TIMING_LABEL: Record<RuleTiming, string> = { always: '毎回（担当が作業を始めるたびに必ず読む）', 'on-demand': '関係する時だけ' };
export const TIMING_SHORT: Record<RuleTiming, string> = { always: '毎回', 'on-demand': '関係する時だけ' };
export const ALL_AGENTS = '全員';

export const RULES_UNAVAILABLE = '業務ルールはまだ使えません。通知の中継が業務ルールに対応すると、ここに出ます';
export const RULES_LEAD = 'AI の担当が従う決まりと、決まった時刻に担当を動かす定期実行。直すと次の作業から担当に効きます。直せるのは人だけで、担当は読むだけです。';
export const EMPTY = '合うものはありません';
export const ALWAYS_NOTE = '「毎回」のルールは、保存すると次の作業から使う担当の指示書（AGENTS.md）に入ります。「関係する時だけ」のルールは、担当が関係すると判じた時だけ読みます。';
export const CONFLICT = 'ほかの人が直しました。読み直してから直してください（書きかけは保存していません）';
export const DAMAGED = 'サーバーの値の形が合わないので保存できません（直すと値が消えるため）。Web の画面で直してください';
export const RULE_GONE = 'このルールは消されています';
export const VERSION_NO_RULE = 'この版にはルールがありませんでした。この版には戻せません';
// 「このバージョンに戻す」は版の中身を欄に開くだけ（mock 803 行）。書くのは人が「保存」を押した時
export const openedVersionToast = (v: Pick<RuleVersion, 'version'>): string => `バージョン ${v.version} の中身を開きました。保存すると新しいバージョンとして戻ります`;

// 右上の「＋ 手で作る」（一覧を読めていない時は出さない: 担当・情報源・分類の選択肢が無いため）
export const rulesBarActions = (page: RulesPage | null, onNew: () => void): { label: string; onPress: () => void; a11y: string }[] =>
  (page ? [{ label: '＋ 手で作る', onPress: onNew, a11y: '業務ルールを手で作る' }] : []);
// 一覧に無い担当の id（消された担当など）。編集の画面で「不明の担当」として出し、外せるようにする
export const unknownAgents = (page: Pick<RulesPage, 'agents'>, ids: string[]): string[] => ids.filter(id => !page.agents.some(a => a.id === id));
export const unknownAgentLabel = (id: string): string => `不明の担当（${id}）`;
// 会社の画面の「業務ルール」の行の「新しい」の印: 7 日の内に直された・作られた物がある時
export const NEW_DAYS = 7;
export const hasNew = (page: RulesPage | null, now: number): boolean =>
  !!page && page.items.some(x => { const t = Date.parse(x.updatedAt ?? ''); return Number.isFinite(t) && now - t <= NEW_DAYS * 86400000; });

// 担当の名前（一覧に無い id はそのまま出す）
export const agentName = (page: Pick<RulesPage, 'agents'>, id: string): string => page.agents.find(a => a.id === id)?.name ?? id;
// 一覧の札に出す担当の名前（判断のルールの空の列は「全員」）
export const agentNames = (page: Pick<RulesPage, 'agents'>, x: RuleItem): string[] =>
  x.type === 'rule' ? (x.agents.length ? x.agents.map(id => agentName(page, id)) : [ALL_AGENTS]) : (x.agentId ? [agentName(page, x.agentId)] : []);
const agentIds = (x: RuleItem): string[] | 'all' => (x.type === 'rule' ? (x.agents.length ? x.agents : 'all') : (x.agentId ? [x.agentId] : []));

// ---- 絞り込み（種類・担当・情報源。種類の中は「どれか」、種類の間は「どれも」）
export type Group = 'type' | 'agent' | 'src';
export const GROUPS: { key: Group; label: string }[] = [
  { key: 'type', label: '種類' },
  { key: 'agent', label: '担当' },
  { key: 'src', label: '情報源' },
];
export type Filter = Record<Group, string[]>;
export const emptyFilter = (): Filter => ({ type: [], agent: [], src: [] });
export const filterSize = (f: Filter): number => f.type.length + f.agent.length + f.src.length;
export const toggle = (f: Filter, g: Group, v: string): Filter => ({ ...f, [g]: f[g].includes(v) ? f[g].filter(x => x !== v) : [...f[g], v] });

// 担当で絞る時、全員のルールはどの担当にも入る（mock と同じ）
const inGroup = (x: RuleItem, g: Group, v: string): boolean => {
  if (g === 'type') return x.type === v;
  if (g === 'src') return x.sources.includes(v);
  const ids = agentIds(x);
  return ids === 'all' || ids.includes(v);
};
export function matches(x: RuleItem, f: Filter, skip?: Group): boolean {
  for (const { key: g } of GROUPS) {
    if (g === skip || !f[g].length) continue;
    if (!f[g].some(v => inGroup(x, g, v))) return false;
  }
  return true;
}
export const visible = (xs: RuleItem[], f: Filter): RuleItem[] => xs.filter(x => matches(x, f));

export type Opt = { v: string; label: string; n: number; on: boolean };
export function options(page: RulesPage, f: Filter, g: Group): Opt[] {
  const xs = page.items;
  const vals = g === 'type' ? (['rule', 'routine'] as string[])
    : g === 'agent' ? [...new Set([...page.agents.map(a => a.id), ...xs.flatMap(x => { const ids = agentIds(x); return ids === 'all' ? [] : ids; })])]
    : [...new Set([...page.sources, ...xs.flatMap(x => x.sources)])];
  const label = (v: string) => (g === 'type' ? TYPE_LABEL[v as ItemType] : g === 'agent' ? agentName(page, v) : v);
  // 数は「その選択肢を押した後に見える数」（足す時も外す時も、押した後の絞り込みで数える）
  return vals
    .map((v, i) => ({ v, i, label: label(v), n: visible(xs, toggle(f, g, v)).length, on: f[g].includes(v) }))
    .filter(o => o.n > 0 || o.on)
    .sort((a, b) => a.n - b.n || a.i - b.i)
    .map(({ i: _i, ...o }) => o);
}
export type SelChip = { g: Group; v: string; label: string };
export const selectedChips = (page: Pick<RulesPage, 'agents'>, f: Filter): SelChip[] =>
  GROUPS.flatMap(({ key: g }) => f[g].map(v => ({ g, v, label: g === 'type' ? TYPE_LABEL[v as ItemType] ?? v : g === 'agent' ? agentName(page, v) : v })));
export const filterButton = (open: boolean, n: number): string => `絞り込み ${open ? '▴' : '▾'}${n ? ` ${n}` : ''}`;
export const noFilterNote = (total: number): string => `絞り込みなし・${total}`;
export const closeLabel = (n: number): string => `閉じる（${n}）`;

// 会社の画面の「業務ルール」の行の小さい文字
export const countLine = (page: RulesPage | null): string =>
  page ? `判断のルール ${page.items.filter(x => x.type === 'rule').length}・定期実行 ${page.items.filter(x => x.type === 'routine').length}` : 'まだ使えません';

// ---- 時刻の見せ方
const pad = (n: number) => String(n).padStart(2, '0');
// ISO → 「11-27 10:12」（端末の時刻）
export const shortAt = (iso?: string | null): string => {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// ---- 定期実行の間隔（mock の 間隔・曜日・毎時の何分・何時から・何時まで・何日・時刻・cron の形）
export type Freq = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'cron';
export const FREQS: { key: Freq; label: string }[] = [
  { key: 'hourly', label: '1 時間に 1 回' },
  { key: 'daily', label: '毎日（1 日に 1 回）' },
  { key: 'weekly', label: '週に 1 回' },
  { key: 'monthly', label: '月に 1 回' },
  { key: 'cron', label: '自分で書く（cron の形）' },
];
export const DAY_NAMES = ['日', '月', '火', '水', '木', '金', '土'];
export const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // 月曜から並べる
export const MINUTES = [0, 10, 15, 20, 30, 45];
export type Sched = { freq: Freq; days: number[]; min: number; h1: number; h2: number; time: string; dom: number; cron: string };
export const defaultSched = (): Sched => ({ freq: 'daily', days: [1, 2, 3, 4, 5], min: 0, h1: 8, h2: 20, time: '09:00', dom: 1, cron: '' });

const num = (s: string): number | null => (/^\d{1,2}$/.test(s) ? Number(s) : null);
const parseDow = (s: string): number[] | null => {
  if (s === '*') return [0, 1, 2, 3, 4, 5, 6];
  const out = new Set<number>();
  for (const part of s.split(',')) {
    const r = /^(\d)-(\d)$/.exec(part);
    if (r) { const a = Number(r[1]), b = Number(r[2]); if (a > b || b > 7) return null; for (let i = a; i <= b; i++) out.add(i % 7); continue; }
    const n = num(part); if (n === null || n > 7) return null; out.add(n % 7);
  }
  return out.size ? [...out].sort((a, b) => a - b) : null;
};
const dowOf = (days: number[]): string => {
  const d = [...new Set(days)].sort((a, b) => a - b);
  return d.length === 7 ? '*' : d.join() === '1,2,3,4,5' ? '1-5' : d.join(',');
};

// cron → 画面の欄。画面で作れない形は「自分で書く」にする（中身は変えない）
export function parseCron(cron: string): Sched {
  const base = defaultSched();
  const f = cron.trim().split(/\s+/);
  const asCron = { ...base, freq: 'cron' as Freq, cron: cron.trim() };
  if (f.length !== 5) return asCron;
  const [mi, hr, dom, mon, dow] = f;
  if (mon !== '*') return asCron;
  const m = num(mi);
  if (m === null || m > 59) return asCron;
  const range = /^(\d{1,2})-(\d{1,2})$/.exec(hr);
  if (range && dom === '*') {
    const days = parseDow(dow); const h1 = Number(range[1]), h2 = Number(range[2]);
    if (days && h1 <= h2 && h2 < 24 && MINUTES.includes(m)) return { ...base, freq: 'hourly', days, min: m, h1, h2 };
    return asCron;
  }
  if (hr === '*' && dom === '*') { const days = parseDow(dow); if (days && MINUTES.includes(m)) return { ...base, freq: 'hourly', days, min: m, h1: 0, h2: 23 }; return asCron; }
  const h = num(hr);
  if (h === null || h > 23) return asCron;
  const time = `${pad(h)}:${pad(m)}`;
  if (dom !== '*') { const d = num(dom); if (d !== null && d >= 1 && d <= 28 && dow === '*') return { ...base, freq: 'monthly', dom: d, time }; return asCron; }
  const days = parseDow(dow);
  if (!days) return asCron;
  if (days.length === 1) return { ...base, freq: 'weekly', days, time };
  return { ...base, freq: 'daily', days, time };
}

// 画面の欄 → cron（本体の routine の trigger に入る形）
export function cronOf(s: Sched): string {
  const [hh, mm] = s.time.split(':').map(Number);
  switch (s.freq) {
    case 'hourly': return s.h1 === 0 && s.h2 === 23 ? `${s.min} * * * ${dowOf(s.days)}` : `${s.min} ${s.h1}-${s.h2} * * ${dowOf(s.days)}`;
    case 'daily': case 'weekly': return `${mm} ${hh} * * ${dowOf(s.days)}`;
    case 'monthly': return `${mm} ${hh} ${s.dom} * *`;
    case 'cron': return s.cron.trim();
  }
}

const daysText = (days: number[]): string => {
  const d = [...new Set(days)].sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b));
  return d.length === 7 ? '毎日' : d.join() === '1,2,3,4,5' ? '平日（月〜金）' : `${d.map(i => DAY_NAMES[i]).join('・')}曜`;
};
// 「毎日の 8 時〜20 時、毎時 10 分」「平日（月〜金） 09:00」など（mock の schedText と同じ言い方）
export function schedText(s: Sched): string {
  switch (s.freq) {
    case 'hourly': return `${daysText(s.days)}の ${s.h1} 時〜${s.h2} 時、毎時 ${s.min} 分`;
    case 'daily': return `${daysText(s.days)} ${s.time}`;
    case 'weekly': return `毎週 ${[...s.days].sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b)).map(i => DAY_NAMES[i]).join('・')}曜 ${s.time}`;
    case 'monthly': return `毎月 ${s.dom} 日 ${s.time}`;
    case 'cron': return `自分で書いた形: ${s.cron.trim() || '（まだ空）'}`;
  }
}
// 間隔を変えた時の曜日の直し（mock と同じ: 週に 1 回は月曜だけ、毎時・毎日で 1 日しか無ければ毎日）
export const withFreq = (s: Sched, freq: Freq): Sched => ({
  ...s, freq,
  days: freq === 'weekly' ? (s.days.length === 1 ? s.days : [1]) : (freq === 'hourly' || freq === 'daily') && s.days.length < 2 ? [0, 1, 2, 3, 4, 5, 6] : s.days,
  cron: freq === 'cron' && !s.cron ? cronOf(s) : s.cron,
});
// 曜日を押した時（最後の 1 つは外さない）
export const toggleDay = (s: Sched, d: number): Sched => {
  const days = s.days.includes(d) ? s.days.filter(x => x !== d) : [...s.days, d];
  return { ...s, days: days.length ? days : [d] };
};
export const DAY_PRESETS: { label: string; days: number[] }[] = [
  { label: '平日', days: [1, 2, 3, 4, 5] },
  { label: '毎日', days: [0, 1, 2, 3, 4, 5, 6] },
  { label: '土日', days: [0, 6] },
];
export const CONCURRENCY: { key: RoutineConcurrency; label: string }[] = [
  { key: 'skip_if_active', label: '今回は動かさない' },
  { key: 'coalesce_if_active', label: '前の回にまとめる' },
  { key: 'always_enqueue', label: '毎回動かす（重ねる）' },
];
export const CATCH_UP: { key: RoutineCatchUp; label: string }[] = [
  { key: 'skip_missed', label: '飛ばす' },
  { key: 'enqueue_missed_with_cap', label: 'あとでまとめて動かす（上限つき）' },
];

// ---- 一覧の札
export type ItemTag = { label: string; tone: 'rule' | 'routine' | 'on' | 'off' | 'plain' };
export function itemTags(page: Pick<RulesPage, 'agents'>, x: RuleItem): ItemTag[] {
  const tags: ItemTag[] = [{ label: TYPE_LABEL[x.type], tone: x.type }];
  if (x.type === 'rule') tags.push({ label: TIMING_SHORT[x.timing], tone: x.timing === 'always' ? 'on' : 'plain' });
  else tags.push(x.status === 'active' ? { label: '動いている', tone: 'on' } : { label: '止めている', tone: 'off' });
  for (const n of agentNames(page, x)) tags.push({ label: n, tone: 'plain' });
  return tags;
}
export const nextText = (x: Routine): string => (x.status === 'paused' ? '止めています' : shortAt(x.nextRunAt) || '保存すると決まる');
// 札の下の一行（定期実行: 間隔・次、判断のルール: バージョン・いつ・誰が）
export const itemSub = (x: RuleItem): string =>
  x.type === 'routine' ? `${schedText(parseCron(x.cron))}・次 ${nextText(x)}`
  : [`バージョン ${x.version}`, shortAt(x.updatedAt), x.updatedByName].filter(Boolean).join('・');

// ---- 編集の下書き
export type Edit =
  | { type: 'rule'; kind: string; title: string; agents: string[]; sources: string[]; timing: RuleTiming; note: string; body: string; routes?: DecisionRule['routes'] }
  // cronRaw: 開いた時の cron。間隔の欄を触るまではこれをそのまま送る（画面の欄から作り直すと 7→0・09→9 などの書き換えが起きるため）
  | { type: 'routine'; title: string; agentId: string; sources: string[]; body: string; status: 'active' | 'paused'; sched: Sched; cronRaw: string | null; timezone: string; concurrency: RoutineConcurrency; catchUp: RoutineCatchUp; note: string };

// 開いた物から下書きを作る。note（何を変えたか）は毎回空から書く
export function editOf(x: RuleItem): Edit {
  if (x.type === 'rule') return { type: 'rule', kind: x.kind, title: x.title, agents: [...x.agents], sources: [...x.sources], timing: x.timing, note: '', body: x.body, ...(x.routes ? { routes: x.routes.map(r => ({ ...r })) } : {}) };
  return { type: 'routine', title: x.title, agentId: x.agentId, sources: [...x.sources], body: x.body, status: x.status, sched: parseCron(x.cron), cronRaw: x.cron, timezone: x.timezone, concurrency: x.concurrency, catchUp: x.catchUp, note: '' };
}
// 前の版の中身を欄に開く（何を変えたかは「バージョン N に戻した」を入れておく。人が直してよい）
export const versionEdit = (x: RuleItem, v: Pick<RuleVersion, 'version'>): Edit => ({ ...editOf(x), note: `バージョン ${v.version} に戻した` });
type RoutineEdit = Extract<Edit, { type: 'routine' }>;
// 間隔の欄を触った時（ここから先は画面の欄から cron を作る）
export const withSched = (e: RoutineEdit, sched: Sched): RoutineEdit => ({ ...e, sched, cronRaw: null });
export const editCron = (e: RoutineEdit): string => e.cronRaw ?? cronOf({ ...e.sched, time: normTime(e.sched.time) });
// 編集の画面の「次は …」: 間隔と状態が今のままなら今の次の時刻、変えたら「保存すると決まる」
export const nextPreview = (e: RoutineEdit, cur: Routine | null): string =>
  (cur && editCron(e) === cur.cron && e.status === cur.status ? nextText(cur) : e.status === 'paused' ? '止めています' : '保存すると決まる');
// 手で作る時の最初の下書き（mock: 判断のルールは全員・関係する時だけ、定期実行は秘書・平日 9:00）
export function newEdit(type: ItemType, page: RulesPage, secretaryId?: string): Edit {
  if (type === 'rule') return { type: 'rule', kind: page.kinds[0]?.key ?? '', title: '', agents: [], sources: [], timing: 'on-demand', note: '', body: '' };
  const agentId = (secretaryId && page.agents.some(a => a.id === secretaryId) ? secretaryId : page.agents[0]?.id) ?? '';
  const tz = page.items.find((x): x is Routine => x.type === 'routine')?.timezone ?? 'UTC';
  return { type: 'routine', title: '', agentId, sources: [], body: '', status: 'active', sched: defaultSched(), cronRaw: null, timezone: tz, concurrency: 'skip_if_active', catchUp: 'skip_missed', note: '' };
}
// 判断のルールの担当を押した時（「全員」を押すと空の列 = 全員）
export const toggleAgent = (e: Extract<Edit, { type: 'rule' }>, id: string | null): Extract<Edit, { type: 'rule' }> =>
  ({ ...e, agents: id === null ? [] : e.agents.includes(id) ? e.agents.filter(a => a !== id) : [...e.agents, id] });
export const toggleSource = <E extends Edit>(e: E, s: string): E => ({ ...e, sources: e.sources.includes(s) ? e.sources.filter(x => x !== s) : [...e.sources, s] });

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const CRON = /^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/;
// 保存の前の確かめ（rule-file.mjs の checkRule と同じ上限）。通れば null、だめなら画面に出す文
export function checkEdit(e: Edit, isNew: boolean): string | null {
  if (!e.title.trim()) return 'タイトルを書いてください';
  if (/[\r\n]/.test(e.title)) return 'タイトルは 1 行で書いてください';
  if (e.title.length > 120) return 'タイトルは 120 字までです';
  if (!e.body.trim()) return '中身（指示の内容）を書いてください';
  if (e.note.includes('\n')) return '何を変えたかは 1 行で書いてください';
  if (e.note.length > 200) return '何を変えたかは 200 字までです';
  if (e.type === 'rule') {
    if (isNew && !e.kind) return '分類を選んでください';
    return null;
  }
  if (!e.agentId) return '使う担当を選んでください';
  if (e.cronRaw !== null) return null; // 間隔を触っていない時は今の cron をそのまま送る
  const s = e.sched;
  if (s.freq === 'cron') return CRON.test(s.cron.trim()) ? null : 'cron の形は「分 時 日 月 曜日」の 5 つで書いてください';
  if ((s.freq === 'daily' || s.freq === 'weekly' || s.freq === 'monthly') && !TIME.test(s.time)) return '時刻は 9:00 の形で書いてください';
  if (s.freq === 'hourly' && !(s.h1 >= 0 && s.h2 <= 23 && s.h1 <= s.h2)) return '何時から・何時までは 0〜23 で、から ≦ まで にしてください';
  if (s.freq === 'monthly' && !(s.dom >= 1 && s.dom <= 28)) return '何日は 1〜28 にしてください';
  if (!s.days.length && s.freq !== 'monthly') return '曜日を 1 つ以上選んでください';
  return null;
}
// 時刻の欄（9:00 → 09:00 にそろえる）
export const normTime = (t: string): string => { const m = TIME.exec(t.trim()); return m ? `${pad(Number(m[1]))}:${m[2]}` : t.trim(); };

// 下書き → 送る中身。note が空なら既定の一行（mock: 「iPhone で直した」「iPhone で作った」）
export function draftOf(e: Edit, isNew: boolean): RuleDraft {
  const note = e.note.trim() || (isNew ? 'iPhone で作った' : 'iPhone で直した');
  // 本文は削らずに送る（触っていない本文の字と hash を変えず、版を増やさない）。空かどうかは checkEdit が trim で確かめる
  if (e.type === 'rule') return { type: 'rule', kind: e.kind, title: e.title.trim(), agents: e.agents, sources: e.sources, timing: e.timing, note, body: e.body, ...(e.routes ? { routes: e.routes } : {}) };
  return { type: 'routine', title: e.title.trim(), agentId: e.agentId, sources: e.sources, body: e.body, status: e.status, cron: editCron(e), timezone: e.timezone, concurrency: e.concurrency, catchUp: e.catchUp, note };
}
// 保存のボタンの字（既にある物は新しいバージョンになる）
export const saveLabel = (isNew: boolean): string => (isNew ? '保存' : '保存（新しいバージョンになる）');
export const savedToast = (x: RuleItem, names: string[], isNew: boolean): string =>
  (isNew ? `作りました（バージョン ${x.version}）` : `保存しました（バージョン ${x.version}）。次の作業から${names.join('・')}に効きます`);

// ---- 履歴
export const versionLine = (v: RuleVersion): string =>
  [`バージョン ${v.version}`, shortAt(v.at), v.byReconcile ? '照合が戻した' : v.byName, v.deleted ? '（消した）' : ''].filter(Boolean).join(' ');

// ---- 秘書に頼む
export const ASK_TITLE = '秘書に頼んで作る';
export const ASK_EDIT_TITLE = '秘書に直させる';
export const ASK_HINT = '何をどう決めたいかを書くと、秘書が判断のルールか定期実行の案を作り、承認を頼みます。';
export const askedToast = (hasThread: boolean): string =>
  (hasThread ? '秘書に頼みました。案は秘書の話に届きます' : '秘書に頼みました。案は受信箱に判断カードで届きます');
