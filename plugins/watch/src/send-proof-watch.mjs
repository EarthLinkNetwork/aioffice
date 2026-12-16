import * as L from './send-proof-watch-lib.mjs';
import { isAiRoutine, missingParents } from './ai-routine-lib.mjs';

export async function run(runtime) {
  const { api, log, readJson, writeJson, companies: COMPANIES, dry: DRY, config, now, limits } = runtime;
  const stamp = () => new Date(now).toISOString();
  const STATE = 'state', HEARTBEAT = 'heartbeat';
  const PAGE = config.pageSize;
  const beat = (ok, code, extra = {}) => { if (DRY) return; const prev = readJson(HEARTBEAT, {}); const at = stamp(); writeJson(HEARTBEAT, { lastRunAt: at, okAt: ok ? at : prev.okAt ?? null, lastError: code ? { code, at } : null, ...extra }); };
  const { owners: OWNER, reopen: REOPEN } = config;
  const ROWS = 'rows';

  const list = runtime.list;
  const listDone = async (c, since) => {
    const out = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = list(await api('GET', `/companies/${c}/issues?status=done&updatedSince=${encodeURIComponent(since)}&limit=${PAGE}&offset=${offset}`), 'issues');
      out.push(...page);
      if (page.length < PAGE) return out;
    }
  };
  // 課題に結び付いた判断カードは、本体の targetIssueId の絞り（選択肢の効果の comment_on_issue の先・全部の状態・新しい順に 100 件）で読む。
  // 効果を付け忘れたカードは targetIssueId に出ないので、会社の最近のカード（状態ごとに新しい 100 件・会社ごとに 1 回）から originIssueId で拾って足す
  const recentCards = {};
  const loadRecentCards = async c => {
    const by = {};
    for (const st of ['open', 'decided', 'cancelled', 'expired']) {
      for (const d of list(await api('GET', `/companies/${c}/decisions?status=${st}&limit=100`), 'decisions')) if (d?.originIssueId) (by[d.originIssueId] ||= []).push(d);
    }
    recentCards[c] = by;
  };
  const secretaryByCo = {};
  // 親をたどって AI の定期の仕事（routine の回の子）かを見る。親は GET /issues/:id で読み、回ごとに覚える（404 は親なし）
  const parents = new Map();
  const routineChild = async (issue, co) => {
    if (!issue?.parentId) return false;
    for (let k = 0; k <= (config.routine?.depth ?? 3); k++) {
      const miss = missingParents(issue, parents, config.routine?.depth);
      if (!miss.length) break;
      for (const id of miss) parents.set(id, await api('GET', `/issues/${id}`).catch(e => { if (e?.status === 404) return null; throw e; }));
    }
    return isAiRoutine(issue, { ...config.routine, secretaryIds: secretaryByCo[co] || new Set(), parentOf: id => (parents.has(id) ? parents.get(id) : undefined) }) === true;
  };
  const judgeOf = async (issue, companyId) => {
    const co = issue.companyId || companyId;
    const secretaryIds = secretaryByCo[co] || new Set();
    const [ap, cs, ds] = await Promise.all([
      api('GET', `/issues/${issue.id}/approvals`),
      api('GET', `/issues/${issue.id}/comments`),
      api('GET', `/companies/${co}/decisions?targetIssueId=${encodeURIComponent(issue.id)}&limit=100`),
    ]);
    const cards = list(ds, 'decisions');
    for (const d of recentCards[co]?.[issue.id] || []) if (!cards.some(x => x?.id === d.id)) cards.push(d);
    const input = { since: config.since, issue, approvals: list(ap, 'approvals'), comments: list(cs, 'comments'), decisions: cards, secretaryIds };
    const j = L.judgeIssue(input);
    if (j.verdict !== 'missing') return j;
    // 証拠の無い課題だけ、親をたどって routine の回の子（AI の定期の仕事）かを見る（親の GET は証拠の無い課題の分だけ）
    if (await routineChild(issue, co)) return L.judgeIssue({ since: config.since, ...input, routine: true });
    // 証拠の無い課題だけ、だれが done にしたかを活動の記録で見る（人・plugin が閉じた課題は担当の偽りの完了でないので戻さない）。
    // 読めない時は投げて次の回にやり直す（人が閉じた課題を読み損ねで開き直さない）
    return L.judgeIssue({ since: config.since, ...input, activity: list(await api('GET', `/issues/${issue.id}/activity`), 'activity') });
  };


  let state = L.pruneState(readJson(STATE, { reopened: {}, checked: {} }), now, limits);
  state.checked ||= {};
  const counts = { listed: 0, judged: 0, missing: 0, reopened: 0, again: 0, held: 0, failed: 0 };
  const save = () => { if (!DRY) writeJson(STATE, state); };
  let fatal = null;
  const since = L.listSince(now, limits, config.since);
  const found = [];
  const checkedNext = {};

  for (const c of COMPANIES) {
    let done, skipAgents;
    try {
      done = await listDone(c, since);
      const agents = list(await api('GET', `/companies/${c}/agents`), 'agents');
      skipAgents = new Set(agents.filter(a => a.adapterType === 'process').map(a => a.id));
      secretaryByCo[c] = new Set(agents.filter(a => config.secretaryIds?.includes(a.id) || a.name === config.secretaryName).map(a => a.id));
      await loadRecentCards(c);
    } catch (e) { fatal = e; log(`会社 ${c.slice(0, 8)} の done の一覧を読めない（この会社は飛ばす）: ${e.message}`); continue; }
    counts.listed += done.length;
    for (const issue of done) {
      // 前の回に「外への送信でない・証拠あり」と見た課題は、更新されていなければ読み直さない（GET を減らす）
      const seen = state.checked[issue.id];
      if (seen && seen === issue.updatedAt && !state.reopened[issue.id]) { checkedNext[issue.id] = seen; continue; }
      const quick = L.judgeIssue({ since: config.since, issue, approvals: [], comments: [], skipAgents, secretaryIds: secretaryByCo[c] });
      if (quick.verdict === 'skip') continue;
      try {
        const j = await judgeOf(issue, c);
        counts.judged++;
        if (j.verdict === 'missing') { counts.missing++; found.push({ issue, judge: j, companyId: c }); log(`${DRY ? 'dry ' : ''}missing ${issue.identifier} 「${String(issue.title || '').slice(0, 40)}」 ${j.signals.join(' / ').slice(0, 160)}`); }
        else if (!state.reopened[issue.id]) checkedNext[issue.id] = issue.updatedAt;
      } catch (e) { counts.failed++; log(`課題 ${issue.identifier} を読めない（次の回にやり直す）: ${e.message}`); }
    }
  }
  state.checked = checkedNext;

  // 開き直す・2 回目を記録する
  const plan = L.planRun({ found, state, now, limits });
  for (const f of plan.reopen) {
    const { issue, judge, companyId } = f;
    if (DRY || !REOPEN) { log(`${DRY ? 'dry ' : '(開き直しは止めてある) '}reopen ${issue.identifier}`); continue; }
    // 開き直す前に印を残す（PATCH の応答が失われても、同じ課題を 2 回開き直さない）
    runtime.consume?.('maxReopenPerRun');
    state.reopened[issue.id] = { at: new Date(now).toISOString(), identifier: issue.identifier, title: String(issue.title || '').slice(0, 80), companyId, state: 'open', why: judge.signals.slice(0, 2) };
    save();
    try {
      await api('PATCH', `/issues/${issue.id}`, L.reopenPatch({ issue, signals: judge.signals, owner: OWNER[companyId] || '持ち主' }));
      counts.reopened++; log(`reopen ${issue.identifier}`);
    } catch (e) { counts.failed++; state.reopened[issue.id].error = String(e.message).slice(0, 120); save(); log(`課題 ${issue.identifier} を開き直せない: ${e.message}`); }
  }
  counts.held = plan.held.length;
  for (const f of plan.held) log(`held ${f.issue.identifier}（開き直しの上限・次の回に）`);

  // 開き直した課題の今の様子を読み、行を作る
  const againIds = new Set(plan.again.map(f => f.issue.id));
  for (const [id, r] of Object.entries(state.reopened)) {
    // 片付いた（blocked・取り下げ・証拠つき）記録でも、また証拠なしで done になった課題は 2 回目にする（先に見る。片付きで飛ばすと、
    // 「送れない → blocked → 後で送ったことにして done」の事故の型を 60 日の間ログだけで落とす）
    if (againIds.has(id)) { if (!DRY) { const { resolvedAt: _r, ...rest } = r; state.reopened[id] = { ...rest, state: 'again' }; } counts.again++; continue; }
    if (r.state === 'resolved') continue;
    try {
      const issue = await api('GET', `/issues/${id}`).catch(e => { if (e.status === 404) return null; throw e; });
      const judge = issue?.status === 'done' ? await judgeOf(issue, r.companyId) : null;
      const next = L.followUp({ issue, judge });
      if (next === 'again') counts.again++;
      if (!DRY) state.reopened[id] = { ...r, state: next === 'gone' ? 'resolved' : next, ...(next === 'resolved' || next === 'gone' ? { resolvedAt: new Date(now).toISOString() } : {}) };
    } catch (e) { counts.failed++; log(`開き直した課題 ${r.identifier} を読めない: ${e.message}`); }
  }
  save();

  const records = Object.entries(state.reopened).filter(([, r]) => r.state === 'open' || r.state === 'again').map(([id, r]) => ({ id, ...r }));
  const rows = L.watchRows(records, limits);
  const companies = Object.fromEntries(COMPANIES.map(c => [c, rows[c] || []]));
  if (DRY) log(JSON.stringify({ rows: companies }, null, 2));
  // 読めなかった会社がある回は行を書かない（前の行のまま・mobile 側は 1 時間で「見張りの知らせが届いていない」を足す）
  else if (!fatal) writeJson(ROWS, { v: 1, at: new Date(now).toISOString(), companies });

  const code = fatal ? `api:${String(fatal.message).slice(0, 40)}` : counts.failed ? `partial:${counts.failed}` : null;
  beat(!fatal, code, { counts, open: records.filter(r => r.state === 'open').length, again: records.filter(r => r.state === 'again').length });
  log(`listed=${counts.listed} judged=${counts.judged} missing=${counts.missing} reopened=${counts.reopened} again=${counts.again} held=${counts.held} failed=${counts.failed} tracked=${Object.keys(state.reopened).length}${DRY ? ' (dry-run)' : ''}${REOPEN ? '' : ' (開き直しは止めてある)'}`);
  if (fatal) throw fatal;
  return counts;

}
