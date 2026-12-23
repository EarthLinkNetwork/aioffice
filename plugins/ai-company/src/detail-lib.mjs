// 答える前に読む中身（純関数）。スマホ用の札（mobile の approvalToCard・decisionToCard）は長い文と表の形の欄を落とすので、
// PC の画面では元の payload から全部の欄を切らずに出す。落とした欄があるまま「中身を読んだ上での承認」にしないため。
import { DEFAULT_SEND_KEYS, riskOf } from '../../mobile/src/cards.mjs';

export const KNOWN_TYPE = 'request_board_approval';
const TYPE_LABEL = { hire_agent: '担当の採用', approve_ceo_strategy: '方針の承認', budget_override_required: '予算の上限を超える承認' };
const LABEL = { title: '題', summary: '', subject: '件名', recommendation: 'おすすめ', recommendedAction: 'おすすめ', deadline: '期限', to: '宛先', cc: 'CC', bcc: 'BCC', channel: '送り先のチャンネル', targetUrl: '送り先の URL', replyBody: '送る本文', body: '本文', risks: '危ない点', options: '選択肢' };
const FIRST = ['title', 'summary', 'recommendation', 'recommendedAction', 'deadline', 'to', 'cc', 'bcc', 'channel', 'subject', 'targetUrl', 'replyBody', 'body'];
const one = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const flat = v => typeof v !== 'object' || v === null;
const empty = v => v == null || (typeof v === 'string' && !v.trim()) || (typeof v === 'object' && !Object.keys(v).length);

// 値を切らずに文にする。文字の並びは「・」の行、表の形は字下げした JSON
export function fullText(v) {
  if (flat(v)) return String(v ?? '');
  return Array.isArray(v) && v.every(flat) ? v.map(x => `・${x}`).join('\n') : JSON.stringify(v, null, 2);
}
const field = (key, v) => ({ key, label: Object.hasOwn(LABEL, key) ? LABEL[key] : key, text: fullText(v), url: typeof v === 'string' && /^https?:\/\/\S+$/.test(v.trim()) ? v.trim() : null });
const lines = o => Object.entries(o).filter(([, v]) => !empty(v)).map(([k, v]) => `${k}: ${fullText(v)}`);

// 選べる形の選択肢。1 つでも選べない形があれば null（欄としてそのまま出す）。id と label のほかの欄は detail に全部入れる
function choicesOf(raw) {
  if (!Array.isArray(raw) || !raw.length) return null;
  const out = raw.map(o => {
    if (typeof o === 'string') return { id: o, label: o, detail: '' };
    const { id, value, label, description, ...rest } = obj(o) || {};
    const key = id ?? value ?? label;
    if (key == null || !flat(key) || !flat(label ?? '')) return null;
    return { id: String(key), label: String(label ?? key), detail: [empty(description) ? '' : fullText(description), ...lines(rest)].filter(Boolean).join('\n') };
  });
  return out.every(o => o?.id) && new Set(out.map(o => o.id)).size === out.length ? out : null;
}

export function approvalDetail(a) {
  const p = obj(a?.payload), type = String(a?.type || KNOWN_TYPE), options = choicesOf(p?.options);
  const rank = k => { const n = FIRST.indexOf(k); return n < 0 ? FIRST.length : n; };
  const fields = p ? Object.keys(p).filter(k => !empty(p[k]) && k !== 'risk' && !(k === 'options' && options)).sort((x, y) => rank(x) - rank(y)).map(k => field(k, p[k]))
    : empty(a?.payload) ? [] : [field('payload', a.payload)];
  const risk = type === 'budget_override_required' ? 'money' : riskOf(p || {});
  if (risk === 'external-send' && empty(p?.replyBody)) for (const f of fields) if (f.key === 'body') f.label = LABEL.replyBody;
  return { typeLabel: type === KNOWN_TYPE ? null : TYPE_LABEL[type] || type, risk, fields, options: options || [] };
}

// ダッシュボードの 1 押しで承認してよい時だけ、その行に出す全文を返す（それ以外は null = 受信箱で中身を読む）。
// 条件: 普通の承認（採用・予算・知らない type は不可）・社内だけで閉じる・全部の欄がこの 1 行に出し切れる
// 担当が risk: 'internal' と書いた物だけ。さらに、題・要約・おすすめに外へ出る・お金・人・取り消せない事の語があれば、中身を読んでもらう
const NOT_QUICK = /[0-9０-９][0-9０-９,，.]*\s*(万|億|千)?\s*(円|ドル|USD)|[¥￥$€]|費用|料金|課金|支払|請求|購入|予算|見積|送信|送っ|送る|送付|返信|返事|メール|投稿|公開|採用|雇用|契約|削除|消し|消す|破棄|解約|取り消|本番|配備|デプロイ|権限|\b(send|email|mail|reply|post|publish|pay|purchase|buy|invoice|budget|cost|price|hire|contract|delete|remove|drop|deploy|production|permission)/i;
const QUICK_KEYS = ['title', 'summary', 'recommendation', 'risk'], QUICK_MAX = 300;
export function quickText(a) {
  const p = obj(a?.payload);
  if (!p || a.type !== KNOWN_TYPE || a.status !== 'pending' || empty(p.title)) return null;
  if (!Object.keys(p).filter(k => !empty(p[k])).every(k => QUICK_KEYS.includes(k) && typeof p[k] === 'string')) return null;
  if (p.risk !== 'internal' || riskOf({ ...p, risk: undefined }) !== 'internal') return null;
  const text = [one(p.title), one(p.summary), empty(p.recommendation) ? '' : `おすすめ: ${one(p.recommendation)}`].filter(Boolean).join(' — ');
  return text.length <= QUICK_MAX && !NOT_QUICK.test(text) ? text : null;
}

// 判断の選択肢を押すと本体が行う事（effects）。知らない種類は中身をそのまま出す
const join = (...xs) => xs.filter(x => !empty(x)).join('\n');
const EFFECT = {
  comment_on_issue: e => join('課題にコメントを書く:', e.bodyMarkdown),
  create_issue: e => { const { title, description, ...rest } = e.draft || {}; return join(`課題を作る: ${title || ''}`, description, ...lines(rest)); },
  update_issue_status: e => join(`課題の状態を ${e.status} にする`, e.comment),
  assign_issue: e => join(`課題の担当を ${e.assigneeAgentId || e.assigneeUserId || ''} に替える`, e.comment),
  cancel_issue_tree: e => join('課題と、その子の課題を全部取りやめる', e.reasonComment),
  resolve_blocker: e => `止めている課題 ${(e.removeBlockedByIssueIds || []).length} 件を外す`,
};
export function decisionDetail(d) {
  const m = obj(d?.metadata) || {};
  const options = (Array.isArray(d?.options) ? d.options : []).filter(o => o?.id).map(o => ({
    id: String(o.id), label: String(o.label || o.id), destructive: o.style === 'destructive', description: String(o.description || ''),
    effects: (Array.isArray(o.effects) ? o.effects : []).map(e => (Object.hasOwn(EFFECT, e?.type) ? EFFECT[e.type](e) : fullText(e))),
  }));
  return { body: String(d?.body || ''), fields: Object.keys(m).filter(k => k !== 'risk' && !empty(m[k])).map(k => field(k, m[k])), options };
}

// 問いが指す物（計画の文書など）へのリンク。# だけの物は、元の課題の # として開く
export function targetOf(payload, issueHref) {
  const g = obj(payload?.target);
  if (!g) return null;
  const raw = String(g.href || ''), href = raw.startsWith('#') ? `${issueHref}${raw}` : /^(https?:\/\/|\/(?![/\\]))/i.test(raw) ? raw : issueHref;
  return { label: `${g.label || g.key || '対象'}${g.revisionNumber ? `（第 ${g.revisionNumber} 版）` : ''}`, href };
}
