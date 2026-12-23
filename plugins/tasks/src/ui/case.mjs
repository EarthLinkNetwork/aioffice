// 仕事の工程: 今日とリストに出すまとめ（題・進み・今の工程・下の物）と、中身の板の上に出す 今の作業・全工程・元の情報。
// 計算は day-model（アプリと同じ logic.ts）。順番の守りは画面だけの物で、承認や実行の許可には使わない
import { createElement as h, useEffect, useState } from 'react';
import { Button } from '../../../office/src/controls.mjs';
import { Go } from './parts.mjs';
import { fill, workLinksOf } from './view-lib.mjs';
import { checksOf, checkKey, readChecks, writeChecks } from './day-model.mjs';

const DOTS = 7; // これより多い工程は、数字の無い小さな点にする
const stepState = (view, i) => (view.rows[i].done ? 'done' : view.sequential && i === view.current ? 'now' : 'next');
const mark = (view, i) => (view.rows[i].done ? '✓' : view.sequential ? String(i + 1) : '□');

// 工程に結び付いた物を開く: 受信箱に在ればその行・もう無ければ元の仕事か会話・カードの無い物は中身の板
function Open({ x, item, className = 'aio-link', children }) {
  if (x.shut(item)) return h('span', { className: 'aiot-muted' }, children);
  const go = workLinksOf(item.work, x.companyId, x.host?.hasInbox);
  if (go.inbox) return h(Go, { x, inbox: go.inbox, className }, children);
  if (item.work?.cardId && (go.talk || go.issue)) return h(Go, { x, talk: go.talk, issue: go.issue, className }, children);
  return h('button', { type: 'button', className: className === 'aio-link' ? 'aiot-tt' : className, 'data-open-item': item.id, onClick: () => x.open(item.id) }, children);
}

// まとめ。inline: リストの行の下（題と下の物は、リストの行が出している）
export function CaseSummary({ x, view, inline = false }) {
  const t = x.t; const { root, rows, sequential, current, done } = view;
  const small = rows.length > DOTS;
  return h('div', { className: 'aiot-case', 'data-case': root.id, 'data-inline': inline ? 'true' : 'false' },
    inline ? null : h('div', { className: 'aiot-case-h' }, h('button', { type: 'button', className: 'aiot-tt', 'data-open-item': root.id, onClick: () => x.open(root.id) }, root.title),
      h('span', { className: 'aiot-muted' }, fill(t('tasks_case_rate'), { m: done, n: rows.length }))),
    sequential ? h('div', { className: 'aiot-steps', 'aria-hidden': 'true' }, ...rows.flatMap((r, i) => [
      h('span', { key: `s${i}`, className: 'aiot-step', 'data-st': stepState(view, i), 'data-dot': small ? 'true' : 'false' }, small ? '' : mark(view, i)),
      i < rows.length - 1 ? h('i', { key: `l${i}`, 'data-done': r.done ? 'true' : 'false' }) : null])) : null,
    h('div', { className: 'aiot-case-now' }, sequential ? `${rows[current]?.title ?? t('tasks_case_closing')}` : fill(t('tasks_case_left'), { n: rows.length - done }),
      inline ? h('span', { className: 'aiot-muted' }, ` ${fill(t('tasks_case_rate'), { m: done, n: rows.length })}`) : null),
    ...(inline ? [] : view.children.map(k => h('div', { key: k.id, className: 'aiot-case-kid', 'data-case-kid': k.id },
      h('button', { type: 'button', className: 'aiot-tt', disabled: !!x.shut(k), 'data-open-item': k.id, onClick: () => x.open(k.id) }, k.title), x.shut(k) ? h('span', { className: 'aiot-muted' }, t(x.shut(k))) : null))));
}

// 確認の印（この browser だけのメモ。正本へは送らない）
function Checks({ x, view }) {
  const t = x.t; const labels = checksOf(view);
  const store = () => { try { return window.localStorage; } catch { return null; } };
  const key = checkKey({ companyId: x.companyId, userId: x.me.userId, view });
  const [picked, setPicked] = useState(() => readChecks(store(), key, labels.length));
  const [failed, setFailed] = useState(false);
  const toggle = i => { const next = picked.includes(i) ? picked.filter(n => n !== i) : [...picked, i]; const ok = writeChecks(store(), key, next); setFailed(!ok); if (ok) setPicked(next); };
  return h('div', { className: 'aiot-box', 'data-case-checks': `${picked.length}/${labels.length}` }, h('h3', null, fill(t('tasks_case_checks'), { m: picked.length, n: labels.length })),
    ...labels.map((l, i) => h('label', { key: i, className: 'aiot-check' }, h('input', { type: 'checkbox', checked: picked.includes(i), 'data-check': String(i), onChange: () => toggle(i) }), h('span', null, l))),
    h('div', { className: failed ? 'aiot-err' : 'aiot-muted', role: failed ? 'alert' : undefined }, t(failed ? 'tasks_case_checks_err' : 'tasks_case_checks_note')));
}

// 中身の板の上。detail: 親の中身（口の item の答え）・onFile: 添付を開く・onConsult: 「AI に相談」
export function CaseFlow({ x, view, detail, onFile, onConsult }) {
  const t = x.t; const { root, rows, sequential, current, done, remaining } = view;
  const active = rows[current]; const target = active?.target;
  const [src, setSrc] = useState(null); // 今の作業の中身（資料とメモ）
  const load = id => { setSrc(null); return x.api.item(id).then(setSrc, () => setSrc({ failed: true })); };
  useEffect(() => {
    let on = true; setSrc(null);
    if (target && target.id !== root.id) x.api.item(target.id).then(d => { if (on) setSrc(d); }, () => { if (on) setSrc({ failed: true }); });
    return () => { on = false; };
  }, [target?.id]);
  const files = [...new Map([...(src?.files || []), ...(detail.files || [])].filter(f => !f.removedAt).map(f => [f.id, f])).values()];
  const note = src?.item?.note || detail.item.note;
  const from = target?.work?.issueId ? target : root;
  const issue = workLinksOf(from.work, x.companyId);
  const N = { n: rows.length, m: done };
  const now = h('div', { className: 'aiot-box', 'data-now': active ? 'true' : 'false', 'data-case-now': active ? String(current + 1) : 'done' },
    h('h3', null, t(sequential ? 'tasks_case_now' : 'tasks_case_now_list')),
    !active ? h('div', null, t('tasks_case_all_done')) : h('div', null,
      h('div', { className: 'aiot-muted' }, sequential ? fill(t('tasks_case_step'), { k: current + 1, n: rows.length }) : fill(t('tasks_case_rate_done'), N)),
      sequential ? h('b', null, active.title) : null, sequential && target ? h('div', null, target.title) : null,
      ...(sequential ? [] : rows.filter(r => r.target).map((r, i) => h('div', { key: i, className: 'aiot-row' }, h(Open, { x, item: r.target }, r.title))))),
    h('div', { className: 'aiot-acts' },
      sequential && target ? h(Open, { x, item: target, className: 'aio-btn aio-btn-primary' }, t('tasks_case_open_target')) : issue.issue || issue.talk ? h(Go, { x, ...issue, inbox: null, className: 'aio-btn' }, t('tasks_case_open_issue')) : null,
      h(Button, { onClick: onConsult, 'data-case-consult': '1' }, t('tasks_ai_consult'))),
    ...remaining.map(k => h('div', { key: k.id, className: 'aiot-case-kid', 'data-case-kid': k.id }, h(Open, { x, item: k }, k.title), x.shut(k) ? h('span', { className: 'aiot-muted' }, t(x.shut(k))) : null)));
  const source = h('div', { className: 'aiot-box', 'data-case-source': String(files.length) }, h('h3', null, t('tasks_case_source')),
    src?.failed ? h('div', { className: 'aiot-err', role: 'alert' }, t('tasks_case_source_err'), ' ', h(Button, { kind: 'linkish', onClick: () => load(target.id) }, t('retry'))) : null,
    ...files.map(f => h('div', { key: f.id }, f.kind === 'url' ? h('a', { className: 'aio-link', href: /^https?:\/\//i.test(f.url || '') ? f.url : undefined, target: '_blank', rel: 'noopener noreferrer' }, f.name || f.url)
      : h(Button, { kind: 'linkish', 'data-case-file': f.id, onClick: () => onFile(f) }, f.name))),
    note ? h('div', { style: { whiteSpace: 'pre-wrap' } }, note) : null,
    !files.length && !note && !src?.failed ? h('div', { className: 'aiot-muted' }, t('tasks_case_source_none')) : null,
    issue.issue || issue.talk ? h('div', { className: 'aiot-row' }, h(Go, { x, ...issue, inbox: null }, t(issue.talk ? 'tasks_go_talk' : 'tasks_go_issue'))) : null);
  const all = h('div', { className: 'aiot-box', 'data-case-steps': `${done}/${rows.length}` }, h('h3', null, t(sequential ? 'tasks_case_steps' : 'tasks_case_steps_list'), ' ', fill(t('tasks_case_rate_done'), N)),
    ...rows.map((r, i) => {
      const st = stepState(view, i);
      const sub = st === 'now' ? t(r.target ? 'tasks_case_here_you' : 'tasks_case_here_wait') : (r.checks || []).join(', ');
      return h('div', { key: i, className: 'aiot-all', 'data-step': String(i + 1), 'data-st': st, 'aria-current': st === 'now' ? 'step' : undefined }, h('span', { className: 'aiot-step', 'data-st': st, 'data-box': sequential ? 'false' : 'true' }, mark(view, i)),
        h('div', { style: { minWidth: 0 } }, r.target ? h(Open, { x, item: r.target }, r.title) : h('span', null, r.title), sub ? h('div', { className: 'aiot-muted' }, sub) : null));
    }));
  return h('div', { className: 'aiot-flow', 'data-case-flow': root.id }, h('div', null, now, checksOf(view).length ? h(Checks, { key: checkKey({ companyId: x.companyId, userId: x.me.userId, view }), x, view }) : null, source), h('div', null, all));
}
