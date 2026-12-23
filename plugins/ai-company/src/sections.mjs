// ダッシュボードと受信箱のほかの画面（AI オフィス・秘書・タスクボード・日刊・会社・設定）。どれも全画面の中に出す。
// 中身は、正本を持つ plugin の部品をそのまま使う（秘書 = board の「秘書に話す」と話のページ・タスクボード = tasks の画面・AI の仕事 = board の Kanban）。
import { createElement as h, useState } from 'react';
import { OfficePage } from '../../office/src/ui.mjs';
import { OFFICE_CSS } from '../../office/src/controls.mjs';
import { BoardPage, BOARD_CSS } from '../../board/src/board.mjs';
import { CasePage, CASE_CSS } from '../../board/src/case.mjs';
import { AskBox, ASK_CSS } from '../../board/src/ask.mjs';
import { askGate } from '../../board/src/ask-lib.mjs';
import { todayThread } from '../../board/src/thread-lib.mjs';
import { TasksPage } from '../../tasks/src/ui/page.mjs';
import { dailyLabel } from '../../product-labels.mjs';
import { KEYS } from './api.mjs';
import { pluginDataHook } from './plugin-data.mjs';
import { deptRows, shortDay, talkList } from './view-lib.mjs';
import { Rules } from './rules.mjs';
import { Btn, Muted, Pill, t, useLoad, View, waiting } from './parts.mjs';

const useBoardData = pluginDataHook(KEYS.board), useOfficeData = pluginDataHook(KEYS.office);
const card = (...kids) => h('div', { className: 'ac-card' }, ...kids);
// 話のページの「戻る」は、この画面では秘書に戻る
const talkT = k => (k === 'case_back' ? '← 秘書に戻る' : t(k));

export function Office({ x }) {
  const probe = useLoad(() => (x.settings.officeUrl ? true : x.api.officeReady()), [x.api, x.settings.officeUrl], 0);
  if (x.settings.officeUrl) return h(View, { src: x.settings.officeUrl, title: 'AI オフィス' });
  if (probe.data === undefined) return waiting(probe);
  return probe.data ? h(OfficePage, { useData: useOfficeData }) : card(h(Muted, null, 'AI オフィスの plugin（aioffice.office）が入っていません。別のオフィスの画面を使う会社は、この plugin の設定 officeUrl に置き場を書きます。'));
}

// 秘書: 入力欄 → 話の記録（返事あり・返事待ちだけ）。話を押すと、その話のページ（会話と入力欄）
export function Secretary({ x, talkId }) {
  const s = x.secretary;
  const gate = askGate({ loading: s.data === undefined && !s.error, error: s.error, data: s.data });
  const css = h('style', null, OFFICE_CSS + BOARD_CSS + ASK_CSS + CASE_CSS);
  const go = id => e => { if (e && (e.metaKey || e.ctrlKey || e.shiftKey || e.button)) return; e?.preventDefault?.(); x.open('secretary', id); if (!id) x.talks.reload(); };
  if (talkId) {
    return h('div', { className: 'aio ac-talk', key: talkId }, css, h(CasePage, {
      api: x.api.base, t: talkT, issueId: talkId, companyId: x.companyId, companyPrefix: x.prefix, agents: x.agents.data || [], labels: [],
      backHref: `${x.path}#secretary`, onBack: go(null), hrefOf: id => `${x.path}#secretary/${encodeURIComponent(id)}`, goCase: go,
    }));
  }
  const ctx = { secretaryId: s.data?.id, dailyTitle: s.data?.dailyTitle, timeZone: s.data?.timeZone };
  const list = talkList(x.talks.data, { ...ctx, me: x.me?.id });
  // 本人が分からない間は送らせない（今日の話があるのに、新しい話を作ってしまう）
  const thread = { status: x.talks.data !== undefined && x.me?.id ? 'ok' : x.talks.error || x.meFailed ? 'error' : 'loading', today: () => todayThread(x.talks.data, { ...ctx, myUserId: x.me?.id }) };
  return h('div', { className: 'aio' }, css,
    h(AskBox, { api: x.api.base, t, companyId: x.companyId, gate, thread, onReload: () => x.talks.reload(), onOpen: id => x.open('secretary', id) }),
    h('div', { className: 'ac-card', style: { marginTop: 18 } }, h('h2', null, '秘書との話'),
      !s.data?.id && s.data !== undefined ? h(Muted, null, '秘書の相手が決まっていません（タスクボードの plugin の設定 secretaryAgentId）。')
        : x.talks.data === undefined ? waiting(x.talks)
          : list.length ? list.map(r => h('div', { key: r.id, className: 'ac-row', 'data-talk': r.id },
            h('button', { type: 'button', className: 'ac-t', title: r.title, onClick: go(r.id) }, r.title),
            h('span', { className: 'ac-when' }, shortDay(r.at)), h(Pill, { pill: r.replied ? { text: '返事あり', tone: 'ok' } : { text: '返事待ち', tone: 'warn' } })))
            : h(Muted, null, 'まだ話はありません。上の欄に書いて送ると、秘書が返事をします。')));
}

export function TaskBoard({ x }) {
  if (x.today.data === undefined) return waiting(x.today);
  return x.today.data === null ? card(h(Muted, null, '「予定とタスク」の plugin（aioffice.tasks）が入っていません。')) : h('div', null,
    h(Muted, null, 'あなた個人のタスクです。スマホのアプリの「予定とタスク」と同じ中身です。自分で足したタスクは、どの会社を開いても出ます。AI の担当の仕事の写しは、その会社を開いた時に出ます。担当の仕事の全部は「会社」の「AI の仕事」にあります。'), h(TasksPage, { host: jumps(x) }));
}
// タスクの画面からの飛び先（この画面の受信箱・秘書の話）。hasInbox は、一覧を読めていない・一部だけの時は null（在るか分からない）
const jumps = x => ({
  openInbox: key => x.open('inbox', key), openThread: id => x.open('secretary', id), dailyTitle: x.secretary.data?.dailyTitle,
  hasInbox: key => { const d = x.decide.data; return !d ? null : d.rows.some(r => r.key === key) || (d.partial ? null : false); },
});

export function Daily({ x }) {
  const { dailyUrl, dailyEmbed } = x.settings;
  if (!dailyUrl) return card(h('h2', null, dailyLabel), h(Muted, null, 'この会社には号がありません（この plugin の設定 dailyUrl に置き場を書くと出ます）。'));
  if (dailyEmbed) return h(View, { src: dailyUrl, title: dailyLabel });
  return card(h('h2', null, '今日の号'), h(Muted, null, '号の画面は、ほかの画面の枠の中に出せない設定なので、別のタブで開きます。'), h('a', { className: 'ac-btn pri', href: dailyUrl, target: '_blank', rel: 'noopener' }, '今日の号を開く ↗'));
}

const STATE = { running: { text: '作業中', tone: 'ok' }, idle: { text: '待機', tone: 'muted' }, paused: { text: '停止中', tone: 'bad' }, error: { text: 'エラー', tone: 'bad' }, other: { text: '確かめ中', tone: 'muted' } };
export function Company({ x, tab }) {
  const view = tab === 'work' || tab === 'rules' ? tab : 'people';
  const tabs = h('div', { className: 'ac-tabs' }, [['people', '部署と担当'], ['work', 'AI の仕事'], ['rules', '業務ルール']].map(([k, label]) => h(Btn, { key: k, 'aria-pressed': view === k ? 'true' : 'false', onClick: () => x.open('company', k === 'people' ? null : k) }, label)));
  if (view === 'work') return h('div', null, tabs, x.secretary.data === null ? card(h(Muted, null, 'タスクボードの plugin（aioffice.board）が入っていません。')) : h(BoardPage, { useData: useBoardData, views: ['kanban', 'list'] }));
  if (view === 'rules') return h('div', null, tabs, h(Rules, { x }));
  const a = x.agents, w = x.work;
  const rows = a.data && w.data ? deptRows({ agents: a.data, issues: w.data.issues, departments: x.settings.departments }) : null;
  return h('div', null, tabs,
    rows ? rows.map(d => h('div', { key: d.name, className: 'ac-card' },
      h('div', { className: 'ac-row' }, h('h2', { style: { flex: 1, margin: 0 } }, d.name), h(Pill, { pill: { text: `作業中 ${d.doing}`, tone: d.doing ? 'ok' : 'muted' } }), h(Pill, { pill: { text: `待ち ${d.waiting}`, tone: d.waiting ? 'warn' : 'muted' } })),
      d.members.map(m => h('div', { key: m.id, className: 'ac-row' }, h('span', { className: 'ac-t' }, m.name, m.title && m.title !== m.name ? h('span', { className: 'ac-when' }, ` ${m.title}`) : null),
        h('span', { className: 'ac-when' }, `作業中の課題 ${m.doing}・待ち ${m.waiting}`), h(Pill, { pill: STATE[m.state] })))))
      : waiting(a.data === undefined ? a : w));
}

export function Settings({ x }) {
  const rounds = useLoad(() => x.api.rounds().catch(e => { if (e?.status === 403) return 'denied'; throw e; }), [x.api], 0);
  const cfg = useLoad(() => x.api.pluginConfig(KEYS.secretary), [x.api], 0);
  const phone = useLoad(() => x.api.pluginConfig(KEYS.mobile), [x.api], 0);
  const at = path => `/${encodeURIComponent(x.prefix)}/${path}`;
  const r = rounds.data;
  return h('div', null,
    card(h('h2', null, 'つないでいる会社'), (x.companies.data || []).map(c => h('div', { key: c.companyId, className: 'ac-row' }, h('span', { className: 'ac-t' }, c.name), c.companyId === x.companyId ? h(Pill, { pill: { text: '今ここ', tone: 'ok' } }) : h(Btn, { onClick: () => x.goCompany(c) }, '開く'))), x.companies.data === undefined ? waiting(x.companies) : null),
    card(h('h2', null, '通知（スマホ）'), phone.data === undefined ? waiting(phone) : phone.data === null ? h(Muted, null, 'スマホの plugin（aioffice.mobile）が入っていません。')
      : [h(Muted, { key: 'p' }, phone.data.notifyUrl ? '承認・判断・問いが、つないだスマホに届きます。' : '知らせの送り先が、まだ設定されていません。'), h('a', { key: 'a', className: 'ac-btn', href: at('ai-office') }, 'スマホをつなぐ・外す（Paperclip の画面）')]),
    card(h('h2', null, '秘書の見回り'), r === undefined ? waiting(rounds) : r === null ? h(Muted, null, '秘書の見回りの plugin（aioffice.secretary）が入っていません。') : r === 'denied' ? h(Muted, null, '見回りの様子を見られるのは、この会社の持ち主だけです。')
      : h('div', null, h('p', { className: 'ac-text' }, `間隔: ${cfg.data?.roundIntervalMinutes || 60} 分・今日 ${r.roundsToday ?? 0} 回`), h(Muted, null, r.lastRoundAt ? `最後の見回り: ${new Date(r.lastRoundAt).toLocaleString('ja-JP')}` : 'まだ見回りをしていません。'))),
    card(h('h2', null, '変え方'), h(Muted, null, '間隔・部署の分け方・枠などの値は、本体の管理者が各 plugin の会社ごとの設定で変えます（この画面は読むだけ）。'), h('a', { className: 'ac-btn', href: at('company/settings') }, '会社の設定を開く（Paperclip）')));
}
