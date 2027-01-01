import {versionOf} from '../tasks/receipt.ts';
import {replyExcerpt} from '../chat/taskScope.ts';
// 画面の確かめ用の fake。中身は架空の会社の見本（どの会社の語も入れない・test/no-company-words.test.mjs）。
import { isUrgent, type Card } from '../card.ts';
import { checkText } from '../chat/logic.ts';
import type { AgentDirectory, Binding, BoardIssue, ChatMessage, DecisionRule, Me, NotifyClient, Office, Overview, Prefs, ResolvedCard, RuleAtVersion, RuleDraft, RuleItem, RuleSaveResult, Routine, ScreenActionResult, Thread } from './client';
import { SAMPLE_ROWS, SAMPLE_SCREEN_DOC, SAMPLE_PLUGIN_KEY } from '../plugin-ui/sample.ts';
import { BOARD_UNAVAILABLE } from '../board/logic.ts';
import { CONFLICT, RULES_UNAVAILABLE } from '../rules/logic.ts';
import { sampleApply, sampleMain, sampleProject, sampleTasks } from '../tasks/sample.ts';
import { TASKS_PLUGIN_KEY } from '../tasks/logic.ts';

const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
const inDays = (d: number) => new Date(Date.now() + d * 24 * 60 * 60000).toISOString();
// 見本のカードは「自分」の会社（o1）の物（本物はサーバーが bindingId を付ける）
const base = { v: 1 as const, bindingId: 'o1', summary: '', recommendation: '', options: [], deadline: null, sections: [], links: [], tags: [] };

const SAMPLE: Card[] = [
  {
    ...base, id: 'c1', kind: 'approval', risk: 'external-send', title: '返信の承認：Example Cloud への返事', ref: 'OPS-101', requestedBy: { agentId: 'a-office' },
    summary: 'Example Cloud（hello@example.com）から GPU の貸し出しの提携の問い合わせ。担当が返事の案を作った。',
    recommendation: '承認してよい。事実だけを書き、約束をしていない。', deadline: inDays(1), createdAt: ago(0),
    sections: [
      { kind: 'original', label: '元のメール', fields: [{ label: '差出人', value: 'Example Cloud <hello@example.com>' }, { label: '件名', value: 'Partnership inquiry – GPU capacity' }, { label: '受信', value: '11/1 18:04' }], url: { label: 'メールで開く', href: 'https://mail.example.com/' }, text: 'Hi,\n\nWe run a GPU cloud and noticed your work on AI agents. Would you be open to a short call?\n\nBest,\nExample Cloud team' },
      { kind: 'outgoing', label: 'Outgoing text', fields: [{ label: '宛先', value: 'hello@example.com' }, { label: '差出人', value: '自分（me@example.org）' }], text: 'Example Cloud team 様\n\nご連絡ありがとうございます。\n\n現在は社内の GPU で足りており、外部の GPU の利用は検討していません。料金表をお送りいただければ、必要になった時に拝見します。\n\n今後ともよろしくお願いいたします。' },
    ],
    actions: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject', needsNote: true }],
  },
  {
    ...base,id:'contract-demo',createdAt:ago(30),kind:'decision',risk:'internal',title:'契約期間と金額は、どの方法で確認しますか？',
    requestedBy:{agentId:'a-office'},from:'事務担当',summary:'契約書の最新版が届きました。前回の契約と比較する方法を選んでください。',
    options:[{id:'compare',label:'変更点をまとめてもらう',style:'default',note:'事務担当が前回との差分を表にします。'},
      {id:'myself',label:'原文を自分で確認する',style:'default',note:'契約書の確認箇所を案内します。'}],
    actions:[{id:'compare',label:'変更点をまとめてもらう'},{id:'myself',label:'原文を自分で確認する'}],
  },
  {
    ...base, id: 'c2', kind: 'approval', risk: 'external-send', title: '返信の承認：技術ブログのコメントへの返事', ref: 'OPS-103',
    summary: '相手の招待コードの宣伝だった。', recommendation: '却下（返信しない）', createdAt: ago(8),
    tags: [{ tone: 'sns', label: 'SNS の通知' }],
    sections: [{ kind: 'outgoing', label: 'Outgoing text', text: 'コメントありがとうございます。' }],
    actions: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject', needsNote: true }],
  },
  {
    ...base, id: 'c3', kind: 'decision', risk: 'internal', title: '判断カード：サービス名の投票に参加する?', from: '自分 · 秘書',
    summary: '取引先から、新しいサービスの名前の投票への参加の依頼がメールで来た。締切は 2 日後。', recommendation: '参加しない', deadline: inDays(2), createdAt: ago(5),
    options: [
      { id: 'no', label: '参加しない', style: 'primary', note: '社外の投票に会社の名前を出さない' },
      { id: 'yes', label: '参加する', style: 'default', note: '自分の名前で投票する' },
    ],
    inputs: [{ id: 'note', label: 'ひとこと（任意）', required: false, maxLength: 2000 }],
    sections: [{ kind: 'caution', label: '注意', text: '参加すると自分の名前が投票の一覧に出る。' }],
    actions: [{ id: 'no', label: '参加しない' }, { id: 'yes', label: '参加する' }],
  },
  {
    ...base, id: 'c4', kind: 'approval', risk: 'money', title: 'クラウドの費用の上限の決め', summary: '月の上限の値を決めてほしい（今は 1 日 $12）。',
    recommendation: '月 $400 で承認', createdAt: ago(60 * 26), tags: [{ tone: 'urgent', label: '急ぎ' }],
    actions: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject', needsNote: true }],
  },
  {
    ...base, id: 'c5', kind: 'approval', risk: 'internal', title: '週次の点検の手順を変える', ref: 'OPS-98', summary: '点検を月曜の朝に移す案。',
    recommendation: '承認', createdAt: ago(60 * 50),
    actions: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject', needsNote: true }],
  },
];

const NOTICE: Card = {
  ...base, id: 'n1', kind: 'notice', risk: 'internal', title: 'お知らせ：会社ごとの判断を受けるには承認が要ります', createdAt: ago(60 * 72),
  summary: '全社の会社ごとの判断を受けるには、Paperclip で 1 回承認が要ります。今は承認・判断カードだけが届いています。',
  sections: [{ kind: 'steps', label: 'すること', text: 'Paperclip の「AI Office」の画面を開く\n「判断を受けるために承認する」を押し、出てきた画面で承認する', url: { label: 'Paperclip で開く', href: 'https://paperclip.example.com/' } }],
  actions: [],
};

// 話の見本（担当の一覧・会社のサマリー・号）。返事は発言の少し後に「見本の返事」を返す
const DIRECTORY: AgentDirectory = {
  secretaryId: 'a-sec',
  departments: [
    { key: 'office', name: '事務', agents: [{ id: 'a-sec', name: '秘書', role: 'secretary', blurb: '話を聞いて担当に回す' }, { id: 'a-office', name: '事務担当', role: 'office', blurb: 'メールとカレンダー' }] },
    { key: 'pr', name: '広報（SNS・Blog）', agents: [{ id: 'a-sns', name: 'SNS', role: 'sns', blurb: '投稿と確認・残件 2' }, { id: 'a-blog', name: 'Blog', role: 'blog', blurb: '記事の予定と公開' }] },
    { key: 'tech', name: '技術（PR Review・Alerts）', agents: [{ id: 'a-security', name: 'セキュリティ', role: 'security', blurb: '秘密の扱いと漏えいの確かめ' }] },
  ],
};
const OVERVIEW = (): Overview => ({
  whole: { summary: '担当 5 人のうち 1 人が作業中。判断待ち 3 件。止まっている課題 1 件。' },
  departments: [
    { key: 'office', name: '事務', summary: 'メール 4 件を片付け・カレンダーに 1 件登録', working: ['事務担当'] },
    { key: 'pr', name: '広報（SNS・Blog）', summary: '今週の記事 2 本を公開。SNS は 1 つだけ失敗が続く。', caution: '投稿が 3 回続けて API_ERROR。記事 1 本が公開待ち', working: [] },
    { key: 'tech', name: '技術（PR Review・Alerts）', summary: 'PR 2 本をレビュー・警報 0', working: [] },
  ],
  dailyTimes: { edition: `${new Date().getMonth() + 1}/${new Date().getDate()}`, url: 'https://news.example.com/', today: ['料金の確認（期限きょう）', '投票（あと 2 日）', '請求書の確認', '会議の準備'], news: ['クラウドの請求の案内', '展示会の案内', 'a', 'b', 'c', 'd'], events: ['記事 1 本を公開', 'PR 2 本をレビュー'] },
  at: new Date().toISOString(),
});

// タスクボードの見本（架空の会社の課題）
const day = (d: number) => { const t = new Date(Date.now() + d * 24 * 60 * 60000); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
const ISSUES = (): BoardIssue[] => [
  { id: 'i1', title: 'クラウドの予算 80% の通知を切り分ける', column: 'doing', labels: ['費用', 'インフラ'], agentId: 'a-infra', agentName: 'インフラ担当', due: day(0), updatedAt: ago(30) },
  { id: 'i2', title: '契約を年払いに変えるか決める', column: 'review', labels: ['費用'], agentName: '代表', due: day(1), mine: true, updatedAt: ago(60) },
  { id: 'i3', title: '取引先の 11 月分の請求を台帳に書く', column: 'todo', labels: ['請求'], agentId: 'a-office', agentName: '事務担当', due: day(2), updatedAt: ago(90) },
  { id: 'i4', title: '料金の質問への返事の文', column: 'review', labels: ['問い合わせ'], agentName: 'サポート窓口', mine: true, updatedAt: ago(120) },
  { id: 'i5', title: 'アプリの受信箱に「片付いた」を足す', column: 'doing', labels: ['製品'], agentName: '開発部', updatedAt: ago(150) },
  { id: 'i6', title: 'ディスクの空きが前の日から 12% 減った理由', column: 'todo', labels: ['インフラ'], agentId: 'a-infra', agentName: 'インフラ担当', updatedAt: ago(200) },
  { id: 'i7', title: '投稿の下書き（今月の新しい機能）', column: 'back', labels: ['SNS'], agentId: 'a-sns', agentName: 'SNS', note: '差し戻し: 料金の数字を消す', updatedAt: ago(240) },
  { id: 'i8', title: '障害の通知のチャンネルに bot を入れる', column: 'blocked', labels: ['インフラ'], agentId: 'a-infra', agentName: 'インフラ担当', note: '持ち主の権限が要る', updatedAt: ago(300) },
  { id: 'i9', title: '10 月分の請求書の PDF を書架に入れる', column: 'done', labels: ['請求'], agentId: 'a-office', agentName: '事務担当', doneAt: ago(60 * 26), updatedAt: ago(60 * 26) },
  { id: 'i10', title: '製品の一覧の止めている物を見直す', column: 'todo', labels: ['製品'], agentName: '代表', assigneeUserId: 'u-owner', updatedAt: ago(400) },
  { id: 'i11', title: '費用の週のまとめ', column: 'done', labels: ['費用'], agentId: 'a-infra', agentName: 'インフラ担当', doneAt: ago(60 * 5), updatedAt: ago(60 * 5) },
  { id: 'i12', title: 'サポートの返事の型を 3 つ作る', column: 'doing', labels: ['問い合わせ'], agentName: 'サポート窓口', updatedAt: ago(500) },
  { id: 'i13', title: '別の SNS の投稿の adapter を試す', column: 'blocked', labels: ['SNS', '製品'], agentName: '開発部', note: '先方の審査待ち', updatedAt: ago(600) },
  { id: 'i14', title: 'メールの振り分けを見直す', column: 'done', labels: [], agentId: 'a-sec', agentName: '秘書', doneAt: ago(60 * 50), updatedAt: ago(60 * 50) },
  { id: 'i15', title: '見積書の期日をカレンダーに入れる', column: 'review', labels: ['請求'], agentId: 'a-office', agentName: '事務担当', due: day(4), mine: true, updatedAt: ago(700) },
  { id: 'i16', title: '毎朝のまとめに費用の 1 行を足す', column: 'todo', labels: ['費用'], agentId: 'a-sec', agentName: '秘書', updatedAt: ago(800) },
];

// 受信箱の片付いた分の見本（架空の会社の判断）。期間を区切らないことをページ送りで確かめられるよう、40 日ぶん並べる
const RESOLVED_SEED: Omit<ResolvedCard, 'id' | 'bindingId' | 'decidedAt'>[] = [
  { title: '費用のチャンネルの週のまとめを出す', agentName: 'インフラ担当', decidedBy: 'ai', decidedByName: 'インフラ担当', decision: 'いつもの数字だけなので課題にせず、秘書のまとめに 1 行で載せた' },
  { title: '請求書のメールを台帳に書くルールを作るか', agentName: '秘書', decidedBy: 'human', decidedByName: '自分', decision: '作る（判断のルール・バージョン 1）' },
  { title: '毎朝のまとめの記事', agentName: '秘書', decidedBy: 'ai', decidedByName: '秘書', decision: '決まりどおり 9:00 に出した' },
  { title: 'クラウドの予算 80% の通知', agentName: 'インフラ担当', decidedBy: 'human', decidedByName: '自分', decision: '止めない。来月の予算を 1.2 倍にする（推奨のとおり）' },
  { title: '投稿の下書き（今月の新しい機能）', agentName: 'SNS', decidedBy: 'human', decidedByName: '自分', decision: '差し戻し: 料金の数字を消してから出す' },
  { title: '取引先のメールの分類', agentName: '秘書', decidedBy: 'ai', decidedByName: '秘書', decision: '請求として事務担当に回した（判断のルールのとおり）' },
  { title: 'ディスクの空きの急な減り', agentName: 'インフラ担当', decidedBy: 'ai', decidedByName: 'インフラ担当', decision: '古い build の置き場を消して戻した。人の判断は要らない' },
  { title: 'サポートの返事（請求の締め日）', agentName: 'サポート窓口', decidedBy: 'human', decidedByName: '自分', decision: 'この文のまま送る' },
  { title: 'メールの振り分けを見直す', agentName: '秘書', decidedBy: 'human', decidedByName: '自分', decision: '推奨のとおりに進める' },
  { title: '別の SNS の投稿の adapter を試すか', agentName: '開発部', decidedBy: 'human', decidedByName: '自分', decision: '試す。審査が通るまで止めておく' },
  { title: '問い合わせの自動の返事', agentName: 'サポート窓口', decidedBy: 'ai', decidedByName: '代表の担当', decision: '取り下げた（同じ中身が前の週に片付いていた）' },
];
const RESOLVED = (bindingId: string): ResolvedCard[] => {
  const out: ResolvedCard[] = [];
  for (let d = 0; d < 40; d++) for (let k = 0; k < 3; k++) {
    const s = RESOLVED_SEED[(d * 3 + k) % RESOLVED_SEED.length];
    out.push({ ...s, id: `r${d}-${k}`, bindingId, decidedAt: ago(d * 24 * 60 + 60 + k * 170) });
  }
  return out;
};
const FAKE_LIMIT = 50;

// 業務ルールの見本（架空の会社の決まり）。判断のルールと定期実行を同じ一覧に並べる。版はルールごとに中身の写しで持つ（戻すの確かめ用）
const RULE_AGENTS = [
  { id: 'a-ceo', name: '代表の担当' }, { id: 'a-sec', name: '秘書' }, { id: 'a-office', name: '事務担当' },
  { id: 'a-dev', name: '開発部' }, { id: 'a-infra', name: 'インフラ担当' }, { id: 'a-desk', name: 'サポート窓口' },
];
const RULE_SOURCES = ['メール', 'Slack', 'カレンダー', '秘書との会話', '請求・費用'];
const RULE_KINDS = [{ key: 'routing', label: '回し先' }, { key: 'format', label: '書き方' }, { key: 'office', label: '事務' }];
// 中身の hash の代わり（見本なので短い印で足りる）
const fakeHash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return `h${(h >>> 0).toString(16)}`; };
type RuleHist = { versionId: string; version: number; at: string; byName: string; note: string | null; snap: RuleItem | null; byReconcile?: boolean };
const contentOf = (x: RuleItem) => JSON.stringify(x.type === 'rule'
  ? [x.kind, x.title, x.agents, x.sources, x.timing, x.note, x.body, x.routes ?? null]
  : [x.title, x.agentId, x.sources, x.body, x.status, x.cron, x.timezone, x.concurrency, x.catchUp]);
const seedRule = (id: string, kind: string, title: string, agents: string[], sources: string[], timing: DecisionRule['timing'], body: string, note: string, minAgo: number, by: string): DecisionRule => {
  const x: DecisionRule = { type: 'rule', id, kind, title, agents, sources, timing, note, body, hash: '', version: 1, updatedAt: ago(minAgo), updatedByName: by };
  return { ...x, hash: fakeHash(contentOf(x)) };
};
const seedRoutine = (id: string, title: string, agentId: string, sources: string[], status: Routine['status'], cron: string, body: string, minAgo: number, next: number | null, last: string): Routine =>
  ({ type: 'routine', id, title, agentId, sources, body, status, cron, timezone: 'Asia/Tokyo', concurrency: 'skip_if_active', catchUp: 'skip_missed', revisionId: `${id}-rev1`, version: 1, updatedAt: ago(minAgo), updatedByName: '自分', ...(next !== null ? { nextRunAt: new Date(Date.now() + next * 60000).toISOString() } : {}), lastRunAt: ago(60), lastRunStatus: last });
const RULE_SEED = (): RuleItem[] => [
  seedRule('rules/routing/cost-alerts.md', 'routing', '費用の通知はインフラ担当が切り分け、判断が要る時だけ代表の担当', ['a-infra', 'a-ceo'], ['Slack', '請求・費用'], 'always',
    '費用の通知はインフラ担当が受け、切り分け（何が・いくら・いつから・止める手）を書く。\n費用を止める・契約を変える判断が要る時だけ代表の担当に回し、代表の担当が持ち主に知らせる。\nいつもの数字だけなら課題にせず、秘書のまとめに 1 行で載せる。', '回し先を代表の担当からインフラ担当に変えた', 60 * 5, '自分'),
  seedRule('rules/routing/infra-alerts.md', 'routing', 'インフラの通知はインフラ担当が受ける', ['a-infra'], ['Slack'], 'always', '障害の通知はインフラ担当が受ける。\n止まっている時間が 10 分を超えたら持ち主に知らせる。', '移した時', 60 * 50, '自分'),
  seedRule('rules/routing/inquiries.md', 'routing', '問い合わせはサポート窓口が受け、返事は承認にする', ['a-desk'], ['メール', 'Slack'], 'always', '問い合わせのメールと通知はサポート窓口が受ける。\n返事の文は送らずに承認のカードにする。', '移した時', 60 * 50, '自分'),
  seedRule('rules/format/choices.md', 'format', '選択肢は問いの種類に合わせ、推奨を付ける', [], ['秘書との会話'], 'always', '人に聞く時は、問いの種類に合わせた選択肢を出し、推奨を 1 つ付ける。\n承認は「承認する／承認しない」にする。', '移した時', 60 * 50, '自分'),
  seedRule('rules/office/on-hold-products.md', 'office', '止まっている製品の表示ゼロは作業のカードにしない', ['a-dev'], ['Slack'], 'on-demand', '製品の一覧で止めている物は、表示ゼロの通知が来てもカードにしない。', '最初に書いた', 60 * 24 * 7, '自分'),
  seedRoutine('rt-watch', '秘書の見張り（変わった事だけ語りかける）', 'a-sec', ['Slack', 'メール', 'カレンダー'], 'active', '10 8-20 * * *', '前の回から変わった事（新しい判断待ち・止まった作業・急ぎの通知）だけを持ち主に語りかける。\n変わった事が無ければ何も送らない。', 60 * 6, 40, '終わった'),
  seedRoutine('rt-disk', 'ディスクの空きを毎朝確かめる', 'a-infra', ['Slack'], 'active', '30 8 * * *', 'ディスクの記録を読み、前の日から急に減っていたら内訳を調べて通知のチャンネルに書く。', 60 * 24 * 30, 60 * 18, '終わった'),
  seedRoutine('rt-cost', '先週の費用をまとめて月曜の朝に出す', 'a-infra', ['請求・費用'], 'paused', '0 9 * * 1', '先週の費用をサービスごとにまとめ、前の週と比べて増えた物を上に書く。止める・契約を変える判断が要る物だけ代表の担当に回す。', 60 * 24 * 4, null, '終わった'),
];

// rules: false は口がまだ無いサーバーの見本（画面は「まだ使えません」）
export function createFakeClient(opts: { demo?: boolean; replyAfterMs?: number; board?: boolean; history?: boolean; rules?: boolean; screens?: boolean } = {}): NotifyClient {
  let stock = SAMPLE_ROWS();
  let screenRev = 1;
  // 予定とタスクの見本（結びつけの人の文書。押した操作は見本の表で受け、結果を主の文書の results に載せる）
  let taskItems = sampleTasks(Date.now()).items;
  let taskRev = 1;
  const taskResults: { clientActionId: string; ok: boolean; reason: string | null; at: string }[] = [];
  const doneActions = new Set<string>();
  let issues = ISSUES();
  let rules = RULE_SEED();
  const ruleHist = new Map<string, RuleHist[]>(rules.map(x => [x.id, [{ versionId: `${x.id}@1`, version: 1, at: x.updatedAt ?? ago(0), byName: x.updatedByName ?? '', note: x.type === 'rule' ? x.note : '最初に書いた', snap: { ...x } }]]));
  let ruleSeq = 0;
  // 書く: 版を 1 つ足し、hash（定期実行は revisionId）を新しくする。中身が同じなら版を足さない（本体の PATCH files と同じ）
  const writeRule = (prev: RuleItem | null, next: RuleItem | null, note: string, extra: Partial<RuleHist> = {}): RuleItem | null => {
    const id = (next ?? prev)!.id;
    const hs = ruleHist.get(id) ?? [];
    const v = (hs[hs.length - 1]?.version ?? 0) + 1;
    const at = new Date().toISOString();
    const item = next ? (next.type === 'rule'
      ? { ...next, version: v, updatedAt: at, updatedByName: '自分', hash: fakeHash(contentOf(next)) }
      : { ...next, version: v, updatedAt: at, updatedByName: '自分', revisionId: `${id}-rev${v}` }) as RuleItem : null;
    ruleHist.set(id, [...hs, { versionId: `${id}@${v}`, version: v, at, byName: '自分', note, snap: item ? { ...item } : null, ...extra }]);
    rules = item ? (prev ? rules.map(x => (x.id === id ? item : x)) : [item, ...rules]) : rules.filter(x => x.id !== id);
    return item;
  };
  const fromDraft = (id: string, d: RuleDraft, base?: RuleItem): RuleItem => (d.type === 'rule'
    ? { type: 'rule', id, kind: d.kind, title: d.title, agents: [...d.agents], sources: [...d.sources], timing: d.timing, note: d.note, body: d.body, ...(d.routes ? { routes: d.routes } : {}), hash: '', version: 0 }
    : { type: 'routine', id, title: d.title, agentId: d.agentId, sources: [...d.sources], body: d.body, status: d.status, cron: d.cron, timezone: d.timezone, concurrency: d.concurrency, catchUp: d.catchUp, revisionId: '', version: 0,
      ...(base?.type === 'routine' && base.lastRunAt ? { lastRunAt: base.lastRunAt, lastRunStatus: base.lastRunStatus } : {}),
      ...(d.status === 'active' ? { nextRunAt: new Date(Date.now() + 60 * 60000).toISOString() } : {}) });
  // 開いた時の中身から変わっていれば断る（判断のルールは hash・定期実行は版の id）
  const stale = (item: RuleItem): RuleItem | null | 'gone' => {
    const cur = rules.find(x => x.id === item.id);
    if (!cur) return 'gone';
    if (cur.type === 'rule' && item.type === 'rule') return cur.hash === item.hash ? null : cur;
    if (cur.type === 'routine' && item.type === 'routine') return cur.revisionId === item.revisionId ? null : cur;
    return cur;
  };
  const NOT_FOUND = { ok: false as const, message: 'このルールは見つかりません（消されたか、名前が変わりました）' };
  const CHANGED = { ok: false as const, message: CONFLICT, conflict: true };
  const unavailable = { ok: false as const, message: RULES_UNAVAILABLE };
  const copyItem = (x: RuleItem): RuleItem => (x.type === 'rule' ? { ...x, agents: [...x.agents], sources: [...x.sources] } : { ...x, sources: [...x.sources] });
  // 見本の中で、ほかの人が直したことにする（試験で 409 を確かめる）
  const touchRule = (id: string) => { const cur = rules.find(x => x.id === id); if (cur) writeRule(cur, { ...cur, title: `${cur.title}（ほかの人が直した）` } as RuleItem, 'ほかの人が直した'); };
  let resolved = RESOLVED('o1');
  let cards = [...SAMPLE, NOTICE];
  let me: Me | null = opts.demo?{email:'demo@example.org',provider:'デモ'}:null;
  let bindings: Binding[] = [
    { id: 'b1', company: '自分', decisions: 'approved', keyDaysLeft: 23 },
    { id: 'b2', company: '全社', decisions: 'pending' },
  ];
  let prefs: Prefs = { approvals: true, decisions: true, quiet: { from: '23:00', to: '7:00' } };
  const pending = new Map<string, { company: string; at: number }>();
  let done = { ai: 9, me: 3 };
  const offices = (): Office[] => [
    { id: 'o1', name: '自分', pending: cards.length, canView: true },
    { id: 'o2', name: '全社', pending: 2, canView: true },
    { id: 'o3', name: '別の部署', pending: 0, canView: false },
  ];
  // 片付けた物は、片付いた分の今日の所に移る（mock と同じ）
  const remove = (id: string, decision = '見た') => {
    const c = cards.find(x => x.id === id);
    cards = cards.filter(x => x.id !== id); done = { ...done, me: done.me + 1 };
    // 会社と担当はカードの物を使う（担当: 件を頼んだ担当、無ければ「会社 · 担当」の担当、どちらも無ければ空）
    const agentName = c?.requestedBy && 'agentId' in c.requestedBy ? nameOf(c.requestedBy.agentId) : c?.from?.split(' · ').pop()?.trim() ?? '';
    if (c?.bindingId) resolved = [{ id: c.id, requestVersion:versionOf(c), bindingId: c.bindingId, title: c.title, decision, decidedBy: 'human', decidedByName: '自分', decidedAt: new Date().toISOString(), agentName, ...(c.ref ? { ref: c.ref } : {}) }, ...resolved];
  };
  // デモでは選んだファイルを外に出さない。再試行・宛先の検査に必要な識別子だけを保持。
  const uploads=new Map<string,{scope:string;used:boolean}>();
  const retries=new Map<string,string>();
  const address=(office:string,thread:string|null,card?:string,agent?:string)=>
    JSON.stringify([office,thread,thread?null:card,thread||card?null:agent]);
  function attach(text:string,scope:string){
    const refs=[...text.matchAll(/\[chat-file:([\w-]+)\]/g)].map(m=>uploads.get(m[1]));
    if(refs.length>8||refs.some(f=>!f||f.used||f.scope!==scope))return false;
    for(const f of refs)if(f)f.used=true;
    return true;
  }
  const owners=new Map<string,string>([['demo','o1']]);
  const threads: Thread[] = [];
  const messages = new Map<string, ChatMessage[]>();
  if(opts.demo){
    const at=new Date().toISOString();
    threads.push({id:'demo',agentId:'a-sec',title:'展示会の準備',lastMessageAt:at,status:'done'});
    messages.set('demo',[
      {id:'request',role:'me',at:new Date(Date.parse(at)-1).toISOString(),text:'展示会の準備と、次の締切をまとめて。'},
      {id:'report',role:'agent',at,text:['## 展示会の準備メモ','- [x] 会場確認','- [x] 原稿作成','- [ ] 入稿','- [ ] 最終確認','会場と原稿の準備ができました。今日の締切は印刷の入稿です。部数と納品先をご確認ください。','親タスクID: itemExpo01','提案：印刷会社ごとの納期を比較する'].join('\n')}
    ])
  }
  let seq = 0;
  const now = () => new Date().toISOString();
  const nameOf = (id: string) => DIRECTORY.departments.flatMap(d => d.agents).find(a => a.id === id)?.name ?? '担当';
  // 発言を足し、少し後に見本の返事を足して「済み」にする
  const say = (t: Thread, text: string): ChatMessage => {
    const m: ChatMessage = { id: `m${++seq}`, role: 'me', text, at: now() };
    messages.set(t.id, [...(messages.get(t.id) ?? []), m]);
    t.status = 'waiting'; t.lastMessageAt = m.at;
    setTimeout(() => {
      const r: ChatMessage = { id: `m${++seq}`, role: 'agent', text: `（見本の返事）${nameOf(t.agentId)}です。「${replyExcerpt(text)}」について調べて答えます。`, at: now() };
      messages.set(t.id, [...(messages.get(t.id) ?? []), r]);
      t.status = 'done'; t.lastMessageAt = r.at;
    }, opts.replyAfterMs ?? 3000);
    return m;
  };
  const client: NotifyClient = {
    async authProvider() { return 'サンプル ID'; },
    async me() { return me; },
    async signIn() { me = { email: 'me@example.org', provider: 'サンプル ID' }; return me; },
    async signOut() { me = null; },
    async listBindings() { return bindings; },
    async startBind(code) {
      if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code.trim().toUpperCase())) return { ok: false, message: 'code の形が違います（XXXX-XXXX-XXXX）' };
      const id = `b${Date.now()}`; pending.set(id, { company: '別の会社', at: Date.now() });
      return { ok: true, bindingId: id, company: '別の会社' };
    },
    // 見本: 入れてから 4 秒で「確かめられた」になる
    async bindState(id) {
      const p = pending.get(id); if (!p) return 'expired';
      if (Date.now() - p.at < 4000) return 'waiting';
      pending.delete(id); bindings = [...bindings, { id, company: p.company, decisions: 'pending' }]; return 'bound';
    },
    async unbind(id) { bindings = bindings.filter(b => b.id !== id); return { ok: true }; },
    async prefs() { return prefs; },
    async setPrefs(p) { prefs = p; },
    async listOffices() { return offices(); },
    async listCards(officeId) { return officeId === 'o1' ? cards : []; },
    async summary(officeId) {
      if (officeId !== 'o1') return { pending: 0, urgent: 0 };
      return { pending: cards.length, urgent: cards.filter(c => isUrgent(c)).length, resolvedToday: done };
    },
    async act(card, actionId, values) {
      const a = card.actions.find(x => x.id === actionId);
      if (!a) return { ok: false, message: 'この操作はできません' };
      if (a.needsNote && !values?.note?.trim()) return { ok: false, message: '理由を書いてください' };
      remove(card.id, [a.label, values?.note?.trim()].filter(Boolean).join(': '));
      return { ok: true };
    },
    async markSeen(card) { remove(card.id); return { ok: true }; },
    // history: false は口がまだ無いサーバーの見本（画面は「まだ見られません」）。新しい順に before より前の 50 枚
    async listResolved(officeId, before) {
      if (opts.history === false) return null;
      const all = resolved.filter(x => x.bindingId === officeId && (!before || Date.parse(x.decidedAt) < Date.parse(before)))
        .sort((a, b) => Date.parse(b.decidedAt) - Date.parse(a.decidedAt));
      const page = all.slice(0, FAKE_LIMIT);
      return { cards: page.map(x => ({ ...x })), next: all.length > FAKE_LIMIT ? page[page.length - 1].decidedAt : null };
    },
    async chatAgents() { return DIRECTORY; },
    async listThreads(_b, agentId) { return threads.filter(t => owners.get(t.id)===_b && t.agentId === agentId).sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt)); },
    async putChatFile(office,file,{threadId,cardId,agentId}){
      if(!office||(!threadId&&!cardId&&!agentId)||!file.key||!file.base64||file.base64.length>4*1024*1024)
        throw new Error('invalid-demo-upload');
      const scope=address(office,threadId,cardId,agentId);
      const key=JSON.stringify([scope,file.key]);
      const old=retries.get(key);
      if(old)return old;
      const id='demo-'+(uploads.size+1);
      uploads.set(id,{scope,used:false});
      retries.set(key,id);
      return id;
    },
    async createThread(_b, input) {
      const bad = checkText(input.text); if (bad) return { ok: false, message: bad };
      if(!attach(input.text,address(_b,null,input.cardId,input.agentId)))return {ok:false,message:'添付の宛先を確認してください'};
      const t: Thread = { id: `t${++seq}`, agentId: input.agentId, title: input.text.slice(0, 40), status: 'waiting', lastMessageAt: now() };
      owners.set(t.id,_b); threads.push(t); say(t, input.text);
      if(input.cardId)cards=cards.map(c=>c.id===input.cardId&&c.bindingId===_b?{...c,thread:{id:t.id,agentId:t.agentId}}:c);
      return { ok: true, thread: { ...t } };
    },
    async listMessages(_b, threadId, after,page) {
      const t = threads.find(x => x.id === threadId && owners.get(x.id)===_b); if (!t) throw new Error('thread-not-found');
      const all = messages.get(threadId) ?? [];
      const end=page?.before?all.findIndex(m=>m.id===page.before):all.length;
      const start=Math.max(0,end-(page?.limit??end));
      return {messages:after?all.filter(m=>m.at>after):all.slice(start,end),status:t.status,...(start>0?{before:all[start].id}:{})};
    },
    async sendMessage(_b, threadId, text) {
      const bad = checkText(text); if (bad) return { ok: false, message: bad };
      const t = threads.find(x => x.id === threadId && owners.get(x.id)===_b); if (!t) return { ok: false, message: 'この話は見つかりません' };
      if(!attach(text,address(_b,threadId)))return {ok:false,message:'添付の宛先を確認してください'};
      return { ok: true, sent: say(t, text) };
    },
    async overview() { return OVERVIEW(); },
    // board: false は口がまだ無いサーバーの見本（画面は「まだ使えません」）
    async listIssues() { return opts.board === false ? null : { issues: issues.map(x => ({ ...x, labels: [...x.labels] })), at: now() }; },
    async moveIssue(_b, issueId, to) {
      if (opts.board === false) return { ok: false, message: BOARD_UNAVAILABLE };
      const x = issues.find(i => i.id === issueId);
      if (!x) return { ok: false, message: 'この課題は見つかりません（消されたか、ほかで動いています）' };
      // Web のボードの moveRefusal（plugins/board/src/board-lib.mjs）と同じ断り
      if (to === 'blocked') return { ok: false, message: '止まっているにするには、止めている課題か承認が要ります。Web の課題のページで付けてください' };
      if (to === 'doing' && !x.agentId && !x.assigneeUserId) return { ok: false, message: '担当のいない課題は進行中にできません。Web の課題のページで担当を決めてください' };
      issues = issues.map(i => (i.id !== issueId ? i : { ...i, column: to, updatedAt: now(), ...(to === 'done' ? { doneAt: now() } : {}) }));
      return { ok: true, applied: true };
    },
    // screens: false は口がまだ無いサーバーの見本（plugin のタブを出さない）。試しの plugin の画面を 1 つ置く
    async listScreens() {
      if (opts.screens === false) return null;
      return { docs: [{ pluginKey: SAMPLE_PLUGIN_KEY, version: `v${screenRev}`, doc: SAMPLE_SCREEN_DOC(stock) }, { pluginKey: TASKS_PLUGIN_KEY, version: `t${taskRev}`, doc: sampleMain(Date.now(), taskItems, taskResults) }], at: now() };
    },
    async screenDoc(_b, pluginKey, docId) {
      if (opts.screens === false || pluginKey !== TASKS_PLUGIN_KEY || !docId.startsWith('p-')) return null;
      return { body: sampleProject(docId.slice(2), taskItems), version: `t${taskRev}`, at: now() };
    },
    async screenAction(_b, pluginKey, a): Promise<ScreenActionResult> {
      if (opts.screens === false) return { ok: false, message: 'この画面の操作はまだ使えません' };
      if (pluginKey === TASKS_PLUGIN_KEY) {
        // 本物と同じく受けるだけ（202）。結果は次に読んだ主の文書の results で分かる
        if (!taskResults.some(r => r.clientActionId === a.clientActionId)) {
          const r = sampleApply(taskItems, a.actionId, a.params, (a.input ?? {}) as Record<string, unknown>, Date.now());
          taskItems = r.items; taskRev += 1;
          taskResults.push({ clientActionId: a.clientActionId, ok: r.ok, reason: r.reason, at: now() });
        }
        return { ok: true, applied: false };
      }
      if (pluginKey !== SAMPLE_PLUGIN_KEY || a.actionId !== 'stock.move') return { ok: false, message: 'この操作は使えません' };
      if (doneActions.has(a.clientActionId)) return { ok: true, applied: true };
      const x = stock.find(r => r.id === a.params.rowId);
      if (!x) return { ok: false, message: 'この行は見つかりません' };
      if (a.rowVersion && a.rowVersion !== x.rowVersion) return { ok: false, conflict: true, message: 'ほかで変わりました。読み直してからもう一度' };
      doneActions.add(a.clientActionId);
      stock = stock.map(r => (r.id !== x.id ? r : { ...r, state: a.params.value, rowVersion: `${Number(r.rowVersion) + 1}` }));
      screenRev += 1;
      return { ok: true, applied: true, toast: '変えました' };
    },
    async listRules() {
      if (opts.rules === false) return null;
      return { items: rules.map(copyItem), agents: RULE_AGENTS.map(a => ({ ...a })), sources: [...RULE_SOURCES], kinds: RULE_KINDS.map(k => ({ ...k })), at: now() };
    },
    async ruleHistory(_b, item) {
      if (opts.rules === false) return null;
      const hs = ruleHist.get(item.id);
      if (!hs || !rules.some(x => x.id === item.id)) return 'gone';
      const last = hs[hs.length - 1]?.versionId;
      return [...hs].reverse().map(h => ({ versionId: h.versionId, version: h.version, at: h.at, byName: h.byName, note: h.note, deleted: !h.snap, byReconcile: !!h.byReconcile, current: h.versionId === last }));
    },
    async saveRule(_b, item, draft): Promise<RuleSaveResult> {
      if (opts.rules === false) return unavailable;
      if (draft.type !== item.type) return { ok: false, message: '種類は変えられません。新しく作ってください' };
      const s = stale(item);
      if (s === 'gone') return NOT_FOUND;
      if (s) return CHANGED;
      const cur = rules.find(x => x.id === item.id)!;
      const next = fromDraft(item.id, draft, cur);
      if (contentOf(next) === contentOf(cur)) return { ok: true, item: copyItem(cur) }; // 中身が同じなら版は増えない
      return { ok: true, item: copyItem(writeRule(cur, next, draft.note)!) };
    },
    async createRule(_b, draft): Promise<RuleSaveResult> {
      if (opts.rules === false) return unavailable;
      const id = draft.type === 'rule' ? `rules/${draft.kind}/new-${++ruleSeq}.md` : `rt-new-${++ruleSeq}`;
      return { ok: true, item: copyItem(writeRule(null, fromDraft(id, draft), draft.note)!) };
    },
    // 版の中身を読むだけ（書かない）。戻すのは、欄に開いた後の普通の保存
    async ruleAtVersion(_b, item, versionId): Promise<RuleAtVersion> {
      if (opts.rules === false) return unavailable;
      const h = (ruleHist.get(item.id) ?? []).find(x => x.versionId === versionId);
      if (!h) return { ok: false, message: 'この版は見つかりません。履歴を読み直してください' };
      return h.snap ? { ok: true, item: copyItem(h.snap) } : { ok: true, deleted: true };
    },
    async runRoutine(_b, item) {
      if (opts.rules === false) return unavailable;
      const cur = rules.find(x => x.id === item.id);
      if (!cur || cur.type !== 'routine') return { ok: false, message: 'この定期実行は見つかりません（消されたか、ほかで動いています）' };
      rules = rules.map(x => (x.id === item.id && x.type === 'routine' ? { ...x, lastRunAt: now(), lastRunStatus: '動かしている' } : x));
      return { ok: true };
    },
    async askRuleDraft(_b, text, item) {
      if (opts.rules === false) return unavailable;
      const t = text.trim();
      if (!t) return { ok: false, message: '頼みたいことを書いてください' };
      const bad = checkText(t); if (bad) return { ok: false, message: bad };
      const th: Thread = { id: `t${++seq}`, agentId: DIRECTORY.secretaryId, title: t.slice(0, 40), status: 'waiting', lastMessageAt: now() };
      owners.set(th.id,_b); threads.push(th); say(th, item ? `「${item.title}」について: ${t}` : t);
      return { ok: true, threadId: th.id, agentId: th.agentId };
    },
  };
  // touchRule は試験の見本だけで使う（ほかの人が直した時の 409 を作る）
  return Object.assign(client, { touchRule });
}
