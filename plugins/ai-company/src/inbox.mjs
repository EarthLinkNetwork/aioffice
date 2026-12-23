// 受信箱: 承認・判断・問いの一覧と、その場で答える欄。答えは開いている人の名義で本体の口に書く。
// 画面で答えられない形（道具の実行の許可・課題の提案・項目ごとの判定など）は、Paperclip の課題を開く
import { createElement as h, useEffect, useRef, useState } from 'react';
import { decisionToCard } from '../../mobile/src/cards.mjs';
import { approvalDetail, decisionDetail, targetOf } from './detail-lib.mjs';
import { askShape, checkboxError, questionAnswers, shortDay, togglePick } from './view-lib.mjs';
import { Btn, Muted, Pill, useLoad, waiting } from './parts.mjs';

const RISK = { 'external-send': '外へ送る', money: 'お金', irreversible: '取り消せない' };
const Text = ({ k, children }) => (children ? h('div', null, k ? h('div', { className: 'ac-k' }, k) : null, h('div', { className: 'ac-text' }, children)) : null);
const Note = ({ value, onChange, placeholder }) => h('textarea', { className: 'ac-in', rows: 2, value, placeholder, 'aria-label': placeholder, onChange: e => onChange(e.target.value) });

const Fields = ({ list }) => h('div', null, list.map(f => (f.url ? h('p', { key: f.key, className: 'ac-muted' }, `${f.label || f.key}: `, h('a', { href: f.url, target: '_blank', rel: 'noopener noreferrer' }, f.url)) : h(Text, { key: f.key, k: f.label }, f.text))));

function Approval({ a, api, prefix, done, fail }) {
  const [note, setNote] = useState(''), [pick, setPick] = useState(null);
  const c = approvalDetail(a);
  if (a.status !== 'pending') return h(Muted, null, 'この承認は、もう片付いています。');
  const why = [pick ? `選択: ${pick.label}` : '', note.trim()].filter(Boolean).join('\n');
  return h('div', null,
    h('div', { className: 'ac-pills' }, c.typeLabel ? h(Pill, { pill: { text: c.typeLabel, tone: 'bad' } }) : null, c.risk !== 'internal' ? h(Pill, { pill: { text: RISK[c.risk], tone: 'bad' } }) : null),
    h(Fields, { list: c.fields }),
    c.options.length ? h('div', { role: 'radiogroup', 'aria-label': '選択肢' }, c.options.map(o => h('label', { key: o.id, className: 'ac-opt' }, h('input', { type: 'radio', name: a.id, checked: pick?.id === o.id, onChange: () => setPick(o) }), h('span', null, o.label, o.detail ? h('small', { style: { whiteSpace: 'pre-wrap' } }, o.detail) : null)))) : null,
    h(Note, { value: note, onChange: setNote, placeholder: 'ひとこと（却下の時は理由を書く）' }),
    h('div', { className: 'ac-acts' },
      h(Btn, { primary: true, disabled: c.options.length > 0 && !pick, onError: fail, onClick: () => api.base.approve(a.id, why).then(() => done('承認しました。')) }, '承認'),
      h(Btn, { disabled: !note.trim(), onError: fail, onClick: () => api.base.reject(a.id, note.trim()).then(() => done('却下しました。')) }, '却下'),
      h('a', { href: `/${encodeURIComponent(prefix)}/approvals/${encodeURIComponent(a.id)}` }, 'Paperclip で開く ↗')));
}

function Decision({ d, api, prefix, done, fail }) {
  const [vals, setVals] = useState({});
  const c = decisionToCard(d), full = decisionDetail(d);
  if (d.status && d.status !== 'open') return h(Muted, null, 'この判断は、もう片付いています。');
  const short = c.inputs.some(i => i.required && !String(vals[i.id] || '').trim()), risk = full.options.some(o => o.destructive) ? 'irreversible' : c.risk;
  return h('div', null, risk !== 'internal' ? h(Pill, { pill: { text: RISK[risk], tone: 'bad' } }) : null,
    h(Text, null, full.body), h(Fields, { list: full.fields }), h(Text, { k: '期限' }, c.deadline ? new Date(c.deadline).toLocaleString('ja-JP') : ''),
    h('div', { className: 'ac-k' }, '選ぶとどうなるか'),
    full.options.map(o => h('div', { key: o.id, className: 'ac-text' }, h('b', null, o.label), o.description ? `\n${o.description}` : null, o.effects.length ? o.effects.map(e => `\n→ ${e}`).join('') : '\n→ 答えを記録する')),
    c.inputs.map(i => h('div', { key: i.id }, h('div', { className: 'ac-k' }, `${i.label}${i.required ? '（必須）' : ''}`), h(Note, { value: vals[i.id] || '', placeholder: i.placeholder || i.label, onChange: v => setVals(m => ({ ...m, [i.id]: v })) }))),
    h('div', { className: 'ac-acts' }, full.options.map((o, n) => h(Btn, { key: o.id, primary: n === 0 && !o.destructive, disabled: short, onError: fail, onClick: () => api.decideOption(d.id, o.id, vals).then(() => done(`「${o.label}」で決めました。`)) }, o.label)),
      h('a', { href: `/${encodeURIComponent(prefix)}/decisions` }, 'Paperclip の判断の一覧 ↗')));
}

function Ask({ i, row, api, href, done, fail }) {
  const p = i.payload || {}, shape = askShape(i);
  const [picks, setPicks] = useState(shape === 'checkbox' ? { one: p.defaultSelectedOptionIds || [] } : {}), [texts, setTexts] = useState({}), [why, setWhy] = useState('');
  if (i.status !== 'pending') return h(Muted, null, 'この問いは、もう片付いています。');
  const no = p.rejectLabel || 'いいえ', refuse = () => api.refuse(row.issueId, i.id, why.trim()).then(() => done(`「${no}」で返しました。`));
  const target = targetOf(p, href);
  const head = [h(Text, { key: 't' }, p.title === i.title ? '' : p.title), h(Text, { key: 's' }, i.summary), h(Text, { key: 'p' }, shape === 'questions' || p.prompt === i.title ? '' : p.prompt), h(Text, { key: 'd' }, p.detailsMarkdown),
    target ? h('p', { key: 'g', className: 'ac-text' }, '対象: ', h('a', { href: target.href, target: '_blank', rel: 'noopener noreferrer' }, `${target.label} ↗`)) : null];
  if (shape === 'link') return h('div', null, head, h(Muted, null, 'この形の問いは、Paperclip の課題で答えます。'), h('a', { className: 'ac-btn', href }, 'Paperclip で開く ↗'));
  if (shape === 'questions') {
    return h('div', null, head, p.questions.map(q => h('fieldset', { key: q.id, style: { border: 0, padding: 0, margin: '8px 0' } },
      h('legend', { className: 'ac-text', style: { fontWeight: 600, padding: 0 } }, q.prompt), q.helpText ? h(Muted, null, q.helpText) : null,
      q.options.map(o => h('label', { key: o.id, className: 'ac-opt' },
        h('input', { type: q.selectionMode === 'single' ? 'radio' : 'checkbox', name: `${i.id}:${q.id}`, checked: (picks[q.id] || []).includes(o.id), onChange: () => setPicks(m => ({ ...m, [q.id]: togglePick(q, m[q.id], o.id) })) }),
        h('span', null, o.label, o.description ? h('small', null, o.description) : null))),
      q.allowOther || q.options.some(o => o.freeText && (picks[q.id] || []).includes(o.id)) ? h(Note, { value: texts[q.id] || '', placeholder: '文で答える', onChange: v => setTexts(m => ({ ...m, [q.id]: v })) }) : null)),
    h('div', { className: 'ac-acts' }, h(Btn, { primary: true, onError: fail, onClick: () => { const r = questionAnswers(p, picks, texts); if (r.error) { fail(r.error); return null; } return api.respond(row.issueId, i.id, r.answers).then(() => done('答えを送りました。')); } }, '答えを送る')));
  }
  const box = shape === 'checkbox';
  return h('div', null, head,
    box ? p.options.map(o => h('label', { key: o.id, className: 'ac-opt' }, h('input', { type: 'checkbox', checked: picks.one.includes(o.id), onChange: () => setPicks(m => ({ one: togglePick({ selectionMode: 'multi' }, m.one, o.id) })) }), h('span', null, o.label, o.description ? h('small', null, o.description) : null))) : null,
    h(Note, { value: why, onChange: setWhy, placeholder: p.rejectReasonLabel || `「${no}」の時の理由${p.rejectRequiresReason ? '（必須）' : ''}` }),
    h('div', { className: 'ac-acts' },
      h(Btn, { primary: true, onError: fail, onClick: () => { const e = box ? checkboxError(p, picks.one) : null; if (e) { fail(e); return null; } return api.accept(row.issueId, i.id, box ? picks.one : null).then(() => done(`「${p.acceptLabel || 'はい'}」で返しました。`)); } }, p.acceptLabel || 'はい'),
      h(Btn, { disabled: !!p.rejectRequiresReason && !why.trim(), onError: fail, onClick: refuse }, no)));
}

function Detail({ row, x, done }) {
  const { api, prefix } = x;
  const [err, setErr] = useState(null);
  const q = useLoad(() => (row.kind === 'approval' ? api.approval(row.id) : row.kind === 'decision' ? api.decision(row.id) : api.interaction(row.issueId, row.id)), [api, row.key], 0);
  if (q.data === undefined) return waiting(q);
  if (!q.data) return h(Muted, null, '見つかりませんでした（片付いたか、消えています）。');
  const href = `/${encodeURIComponent(prefix)}/issues/${encodeURIComponent(row.issueRef || row.issueId || '')}`;
  const p = { api, done, fail: setErr, row, href, prefix };
  return h('div', null,
    row.kind === 'approval' ? h(Approval, { ...p, a: q.data }) : row.kind === 'decision' ? h(Decision, { ...p, d: q.data }) : h(Ask, { ...p, i: q.data }),
    err ? h('p', { className: 'ac-err', role: 'alert' }, err) : null,
    row.issueId ? h('p', { className: 'ac-muted' }, '元の課題: ', h('a', { href }, `${row.issueRef || ''} ${row.issueTitle || '課題を開く'}`)) : null);
}

export function Inbox({ x, focus }) {
  const q = x.decide;
  const [openKey, setOpenKey] = useState(focus || null), [note, setNote] = useState(null);
  const at = useRef(null);
  useEffect(() => { setOpenKey(focus || null); }, [focus]);
  const ready = q.data !== undefined;
  useEffect(() => { if (ready && focus) at.current?.scrollIntoView?.({ block: 'start' }); }, [ready, focus]);
  if (!ready) return waiting(q);
  const { rows, partial, questions } = q.data;
  return h('div', null,
    h(Muted, null, `AI からの承認・判断・問い ${rows.length} 件${partial ? '（多いので一部だけ）' : ''}。答えは、あなたの名前で記録されます。`),
    questions ? null : h(Muted, null, 'この版の Paperclip では、問いの一覧を読めません（承認と判断だけ）。'),
    q.error ? h('p', { className: 'ac-err', role: 'alert' }, '読み直せませんでした。前に読んだ一覧を出しています。') : null,
    note ? h('p', { className: 'ac-done', role: 'status' }, note) : null,
    rows.length ? rows.map(r => h('article', { key: r.key, ref: r.key === openKey ? at : null, className: 'ac-card', 'data-inbox': r.key },
      h('div', { className: 'ac-row' }, h(Pill, { pill: { text: r.label, tone: 'warn' } }), h('h3', { style: { flex: 1, minWidth: 0 } }, r.title), h('span', { className: 'ac-when' }, [r.from, shortDay(r.at)].filter(Boolean).join(' · ')),
        h(Btn, { 'aria-expanded': r.key === openKey ? 'true' : 'false', onClick: () => { setNote(null); setOpenKey(k => (k === r.key ? null : r.key)); } }, r.key === openKey ? '閉じる' : '開く')),
      r.key === openKey ? h(Detail, { row: r, x, done: m => { setNote(`${r.title}: ${m}`); setOpenKey(null); return q.reload(); } }) : r.excerpt ? h('p', { className: 'ac-muted' }, r.excerpt) : null))
      : h('div', { className: 'ac-card' }, h(Muted, null, '決めてほしい事はありません。')));
}
