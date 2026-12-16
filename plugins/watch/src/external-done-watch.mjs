import * as L from './external-done-watch-lib.mjs';
import { cardsOfIssue } from './decision-cards-lib.mjs';

export async function run(runtime) {
  const { api, log, readJson, writeJson, companies: COMPANIES, dry: DRY, config, now, limits } = runtime;
  const stamp = () => new Date(now).toISOString();
  const STATE = 'state', HEARTBEAT = 'heartbeat';
  const PAGE = config.pageSize;
  const beat = (ok, code, extra = {}) => { if (DRY) return; const prev = readJson(HEARTBEAT, {}); const at = stamp(); writeJson(HEARTBEAT, { lastRunAt: at, okAt: ok ? at : prev.okAt ?? null, lastError: code ? { code, at } : null, failStreak: code ? (Number(prev.failStreak) || 0) + 1 : 0, ...extra }); };
  const { gh, desk } = runtime;
  const { owners: OWNER, githubOwner: GH_OWNER_NAME, slackCompanies: SLACK_COMPANIES, write: WRITE } = config;
  const CAP = limits, CLOSED = 'closed';

  const list = runtime.list;
  const issuesOf = async (c, status) => {
    const out = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = list(await api('GET', `/companies/${c}/issues?status=${status}&limit=${PAGE}&offset=${offset}`), 'issues');
      out.push(...page);
      if (page.length < PAGE) return out;
    }
  };


  const day = new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
  const state = readJson(STATE, {});
  state.notified ||= {}; state.woken ||= {}; state.wakesByDay ||= {}; state.withdraw ||= {}; state.resumeOwed ||= {}; state.rechecked ||= {}; state.recheckByDay ||= {};
  // 古い覚え（60 日より前）は落とす
  for (const k of ['notified', 'woken', 'rechecked']) for (const [id, v] of Object.entries(state[k])) if (now - (Date.parse(v?.at || v) || 0) > 60 * L.DAY) delete state[k][id];
  for (const k of ['wakesByDay', 'recheckByDay']) for (const d of Object.keys(state[k])) if (d !== day) delete state[k][d];
  const save = () => { if (!DRY && WRITE) writeJson(STATE, state); };
  const counts = { prIssues: 0, prRead: 0, closed: 0, notified: 0, staleCards: 0, woken: 0, dups: 0, closedOrigin: 0, rejected: 0, cardsCancelled: 0, skippedBusy: 0, failed: 0, deskTickets: 0, deskRead: 0, deskClosed: 0, slackWaiting: 0, rechecked: 0 };
  const closedNow = [];
  const gone = new Set(); // この回に取り下げた承認
  // partials: 会社の一覧は読めたが一部が失敗した印（heartbeat の lastError.code に空白区切りで書き、heartbeat-lib の externalDoneWatchChecks が okAt の新しさと別に鳴らす）
  let fatal = null; const partials = new Set();
  const act = DRY ? 'dry ' : WRITE ? '' : '(書かない) ';
  const doWrite = !DRY && WRITE;

  async function quietReject(c, a, note, agents) {
    const agentId = a.requestedByAgentId;
    const live = list(await api('GET', `/companies/${c}/live-runs`), 'runs');
    if (live.some(r => !r?.agentId || r.agentId === agentId)) { counts.skippedBusy++; log(`承認 ${a.id.slice(0, 8)} は担当が動いているので次の回に取り下げる`); return false; }
    const ag = agents.find(x => x.id === agentId);
    if (!ag) throw Error('unknown agent');
    const wasPaused = ag.status === 'paused';
    if (!wasPaused) {
      state.resumeOwed[agentId] = {at:new Date(now).toISOString(), companyId:c};
      save();
      await api('POST', `/agents/${agentId}/pause`, {});
    }
    try { await api('POST', `/approvals/${a.id}/reject`, { decisionNote: note }); }
    finally {
      if (!wasPaused) {
        await api('POST', `/agents/${agentId}/resume`, {}).then(() => { delete state.resumeOwed[agentId]; save(); }).catch(e => {
          // 戻せなかった担当は覚えに積み、次の回から戻し直す（戻せるまで heartbeat の resume-failed で鳴り続ける）
          partials.add('resume-failed'); state.resumeOwed[agentId] = { at: new Date(now).toISOString(), companyId: c }; save();
          log(`担当 ${String(agentId).slice(0, 8)} を戻せなかった（次の回に戻し直す・続けば手で resume する）: ${e.message}`);
        });
      }
    }
    counts.rejected++; gone.add(a.id);
    return true;
  }

  let ghLogin = null;
  if (gh) { try { ghLogin = (await gh('/user'))?.login || null; } catch (e) { partials.add(`gh:${e.status || 'net'}`); log(`GitHub の鍵の持ち主を読めない（PR の課題は飛ばす）: ${e.message}`); } }
  else if (config.githubEnabled) { partials.add('gh:no-token'); log('GitHub の設定 が無いので PR の課題は見ない'); }

  let budget = { close: CAP.close, notify: CAP.notify, wake: Math.min(CAP.wake, CAP.wakeDay - (state.wakesByDay[day] || 0)), reject: CAP.reject, prRead: CAP.prRead, deskRead: CAP.deskRead, recheck: Math.min(CAP.recheck, CAP.recheckDay - (state.recheckByDay[day] || 0)) };
  const wokenNow = new Set(); // この回に起こした・閉じた課題（(e) で 2 回起こさない）

  for (const c of COMPANIES) {
    let open, agents, openCards, decided, pending;
    try {
      agents = list(await api('GET', `/companies/${c}/agents`), 'agents');
    } catch (e) { fatal = e; log(`会社 ${c.slice(0, 8)} を読めない（この会社は飛ばす）: ${e.message}`); continue; }
    // 前の回に止めて戻せなかった担当を戻し直す（この見張りが止めた担当だけ。もう止まっていない・いない担当は覚えから消す）
    for (const [agentId, owed] of Object.entries(state.resumeOwed)) {
      if (owed?.companyId !== c) continue;
      const ag = agents.find(x => x.id === agentId);
      if (!ag || ag.status !== 'paused') { delete state.resumeOwed[agentId]; save(); continue; }
      log(`${act}resume ${agentId.slice(0, 8)}（${L.jstLabel(owed.at)} に止めて戻せなかった担当）`);
      if (!doWrite) { partials.add('resume-failed'); continue; }
      try { await api('POST', `/agents/${agentId}/resume`, {}); delete state.resumeOwed[agentId]; save(); }
      catch (e) { partials.add('resume-failed'); log(`担当 ${agentId.slice(0, 8)} をまた戻せなかった（手で resume する）: ${e.message}`); }
    }
    try {
      open = [...await issuesOf(c, 'blocked'), ...await issuesOf(c, 'in_review')];
      openCards = list(await api('GET', `/companies/${c}/decisions?status=open&limit=100`), 'decisions');
      decided = list(await api('GET', `/companies/${c}/decisions?status=decided&limit=100`), 'decisions');
      pending = list(await api('GET', `/companies/${c}/approvals?status=pending`), 'approvals').filter(a => a.status === 'pending');
    } catch (e) { fatal = e; log(`会社 ${c.slice(0, 8)} を読めない（この会社は飛ばす）: ${e.message}`); continue; }
    const ownerName = OWNER[c] || '持ち主';
    const ownerLogin = ownerName === GH_OWNER_NAME ? ghLogin : null;

    // (a) PR のレビューの課題
    const prIssues = open.filter(L.isPrReviewIssue);
    counts.prIssues += prIssues.length;
    for (const issue of prIssues) {
      if (!ghLogin || budget.prRead <= 0) break;
      try {
        const approvals = list(await api('GET', `/issues/${issue.id}/approvals`), 'approvals');
        const ref = L.prRefOf(issue, approvals);
        if (!ref) { log(`${issue.identifier} の PR を本文・題から読めない`); continue; }
        runtime.consume?.('prRead'); budget.prRead--; counts.prRead++;
        const [pr, reviews] = await Promise.all([gh(`/repos/${ref.repo}/pulls/${ref.number}`), gh(`/repos/${ref.repo}/pulls/${ref.number}/reviews?per_page=100`)]);
        const notified = new Set(Object.keys(state.notified));
        let closedBy = '';
        if (!(pr?.merged_at || pr?.merged === true) && String(pr?.state || '').toLowerCase() === 'closed') {
          try { closedBy = (await gh(L.prIssuePath(ref)))?.closed_by?.login || ''; } catch (e) { log(`${issue.identifier} の PR を閉じた人を読めない（名前なしで書く）: ${e.message}`); }
        }
        const j = L.judgePr({ issue, pr, reviews, ownerLogin, ownerName, notified, closedBy });
        if (j.action === 'close') {
          if (budget.close <= 0) { log(`${issue.identifier} は閉じる上限（次の回）`); continue; }
          runtime.consume?.('close'); budget.close--;
          log(`${act}close ${issue.identifier}（${ref.repo}#${ref.number}・${j.how}・${j.by}）`);
          if (!doWrite) continue;
          await api('PATCH', `/issues/${issue.id}`, { status: 'done', comment: j.comment });
          counts.closed++;
          closedNow.push({ at: new Date(now).toISOString(), doneAt: j.at, companyId: c, issueId: issue.id, identifier: issue.identifier, title: String(issue.title || '').slice(0, 80), by: j.by, how: j.how, url: j.url });
          // 承認待ちの取り下げは覚えに積んで下で行う（担当が動いていて今回取り下げられなくても、閉じた課題は次の回の一覧に出ないため）
          for (const a of approvals.filter(x => x.status === 'pending')) state.withdraw[a.id] = { at: new Date(now).toISOString(), companyId: c, agentId: a.requestedByAgentId, note: L.withdrawNote(j.note), identifier: issue.identifier };
          save();
          for (const card of cardsOfIssue(openCards, issue.id)) {
            await api('POST', `/decisions/${card.id}/cancel`, {}).then(() => { counts.cardsCancelled++; }).catch(e => { counts.failed++; log(`カード ${String(card.id).slice(0, 8)} を取り消せない: ${e.message}`); });
          }
        } else if (j.action === 'notify') {
          if (budget.notify <= 0) continue;
          runtime.consume?.('notify'); budget.notify--;
          log(`${act}notify ${issue.identifier}（${j.items.map(x => x.login).join('・')} の承認）`);
          if (!doWrite) continue;
          await api('PATCH', `/issues/${issue.id}`, { status: issue.status, comment: j.comment });
          for (const x of j.items) state.notified[x.id] = { at: new Date(now).toISOString(), identifier: issue.identifier };
          counts.notified++;
          save();
        }
      } catch (e) { counts.failed++; log(`${issue.identifier} を扱えない（次の回にやり直す）: ${e.message}`); }
    }

    // (c') 元の課題が閉じた承認待ち（担当の整合の見回り・人の「対応済み」で閉じた課題に残った物）を取り下げの覚えに積む
    let linkReads = 0;
    const linked = {};
    for (const a of pending) {
      if (state.withdraw[a.id] || linkReads >= CAP.linkRead) continue;
      runtime.consume?.('linkRead'); linkReads++;
      try { linked[a.id] = list(await api('GET', `/approvals/${a.id}/issues`), 'issues'); } catch (e) { counts.failed++; log(`承認 ${a.id.slice(0, 8)} の課題を読めない: ${e.message}`); }
    }
    // desk・slack の承認は、上の 20 件の枠の外でも結び付いた課題を読む（数が少ない・(d)・(e) に要る）
    const linkedOf = async a => {
      if (!(a.id in linked)) { try { linked[a.id] = list(await api('GET', `/approvals/${a.id}/issues`), 'issues'); } catch (e) { counts.failed++; linked[a.id] = null; log(`承認 ${a.id.slice(0, 8)} の課題を読めない: ${e.message}`); } }
      return linked[a.id] || [];
    };
    const openById = new Map(open.map(i => [i.id, i]));
    const closedIds = new Set();

    const deskWork = new Map(); // チケットの番号 → { issues: Map(id → 課題), approvals: [] }
    const deskOf = tkt => { if (!deskWork.has(tkt)) deskWork.set(tkt, { issues: new Map(), approvals: [] }); return deskWork.get(tkt); };
    for (const a of pending) {
      if (!config.deskEnabled || L.channelOf(a) !== 'desk' || state.withdraw[a.id]) continue;
      const tkt = L.deskRefOf(null, [a]);
      if (!tkt) continue;
      const w = deskOf(tkt); w.approvals.push(a);
      for (const i of await linkedOf(a)) if (openById.has(i?.id)) w.issues.set(i.id, openById.get(i.id));
    }
    const agentName = id => agents.find(x => x.id === id)?.name || '';
    for (const i of open) {
      if (!config.deskEnabled || !L.isSupportReplyIssue(i, agentName(i.assigneeAgentId), config.supportName)) continue;
      const tkt = L.deskRefOf(i);
      if (tkt) deskOf(tkt).issues.set(i.id, i);
    }
    counts.deskTickets += deskWork.size;
    if (deskWork.size && !desk) { partials.add('desk:no-token'); log(`窓口の設定 が無いので サポート窓口 のチケット ${deskWork.size} 件を読まない`); }
    for (const [tkt, w] of desk ? deskWork : []) {
      if (budget.deskRead <= 0) { log('サポート窓口 を読む上限（残りは次の回）'); break; }
      runtime.consume?.('deskRead'); budget.deskRead--; counts.deskRead++;
      try {
        const done = L.deskDone(await desk(`/admin/tickets/${encodeURIComponent(tkt)}`), tkt);
        if (!done) continue;
        for (const issue of w.issues.values()) {
          if (budget.close <= 0) { log(`${issue.identifier} は閉じる上限（次の回）`); break; }
          runtime.consume?.('close'); budget.close--;
          log(`${act}close ${issue.identifier}（${done.note}）`);
          if (!doWrite) continue;
          await api('PATCH', `/issues/${issue.id}`, { status: 'done', comment: L.deskCloseComment(done, tkt) });
          counts.closed++; counts.deskClosed++; closedIds.add(issue.id);
          closedNow.push({ at: new Date(now).toISOString(), doneAt: done.at, companyId: c, issueId: issue.id, identifier: issue.identifier, title: String(issue.title || '').slice(0, 80), by: '窓口', how: done.how, url: tkt });
          for (const a of list(await api('GET', `/issues/${issue.id}/approvals`), 'approvals').filter(x => x.status === 'pending')) state.withdraw[a.id] = { at: new Date(now).toISOString(), companyId: c, agentId: a.requestedByAgentId, note: L.withdrawNote(done.note), identifier: issue.identifier };
          save();
          for (const card of cardsOfIssue(openCards, issue.id)) {
            await api('POST', `/decisions/${card.id}/cancel`, {}).then(() => { counts.cardsCancelled++; }).catch(e => { counts.failed++; log(`カード ${String(card.id).slice(0, 8)} を取り消せない: ${e.message}`); });
          }
        }
        // 課題が無い・上限で閉じなかった時も、片付いたチケットの送信の承認待ちは取り下げる（送るとお客さまに 2 通目が出る形になる）
        for (const a of w.approvals) {
          log(`${act}withdraw ${a.id.slice(0, 8)}（${done.note}）`);
          if (doWrite) state.withdraw[a.id] = { at: new Date(now).toISOString(), companyId: c, agentId: a.requestedByAgentId, note: L.withdrawNote(done.note), identifier: tkt };
        }
        save();
      } catch (e) {
        if (e.desk && [401, 403].includes(e.status)) partials.add(`desk:${e.status}`);
        counts.failed++; log(`サポート窓口 ${tkt} を扱えない（次の回にやり直す）: ${e.message}`);
      }
    }
    for (const { approval: a, issue: i } of L.closedOriginApprovals(pending.filter(a => !state.withdraw[a.id]), id => linked[id] ?? null)) {
      counts.closedOrigin++;
      log(`${act}withdraw ${a.id.slice(0, 8)}（元の課題 ${i.identifier || ''} が閉じた）`);
      if (doWrite) state.withdraw[a.id] = { at: new Date(now).toISOString(), companyId: c, agentId: a.requestedByAgentId, note: L.withdrawNote(`元の課題 ${i.identifier || ''} が閉じたので取り下げた`), identifier: i.identifier || '' };
    }
    save();

    // (a) の続き: 閉じた課題の承認待ちを取り下げる（今も pending の物だけ・取り下げたら覚えから消す）
    const pendingIds = new Set(pending.map(a => a.id));
    for (const [id, w] of Object.entries(state.withdraw)) {
      if (w.companyId !== c) continue;
      if (!pendingIds.has(id)) { delete state.withdraw[id]; continue; }
      if (budget.reject <= 0) break;
      runtime.consume?.('reject'); budget.reject--;
      try { if (await quietReject(c, { id, requestedByAgentId: w.agentId }, w.note, agents)) delete state.withdraw[id]; }
      catch (e) { counts.failed++; log(`承認 ${id.slice(0, 8)} を取り下げられない（${w.identifier}）: ${e.message}`); }
      save();
    }

    // (b) 決まったのに動かない課題
    const byId = new Map(open.map(i => [i.id, i]));
    const stale = L.staleDecisions({ decided, open: openCards, issues: byId, now, woken: state.woken });
    counts.staleCards += stale.length;
    for (const s of stale) {
      if (budget.wake <= 0) { log(`起こし直しの上限（残り ${stale.length} 件は次の回）`); break; }
      try {
        const comments = list(await api('GET', `/issues/${s.issue.id}/comments`), 'comments');
        if (L.agentSpokeAfter(comments, Date.parse(s.card.decidedAt))) {
          // 担当は答えの後に書いている（理由があって止めている）。同じカードを毎回読み直さない
          if (doWrite) state.woken[s.card.id] = { at: new Date(now).toISOString(), identifier: s.issue.identifier, skip: 'agent-spoke' };
          continue;
        }
        const ag = agents.find(x => x.id === s.issue.assigneeAgentId);
        if (!ag || ['paused', 'terminated'].includes(ag.status)) { log(`${s.issue.identifier} の担当が止まっている（${ag?.status || '不明'}）ので起こさない`); continue; }
        runtime.consume?.('wake'); budget.wake--;
        log(`${act}wake ${s.issue.identifier}（カード ${String(s.card.id).slice(0, 8)}・答え ${s.card.chosenOptionId || ''}・${L.jstLabel(s.card.decidedAt)}）`);
        if (!doWrite) continue;
        state.woken[s.card.id] = { at: new Date(now).toISOString(), identifier: s.issue.identifier };
        state.wakesByDay[day] = (state.wakesByDay[day] || 0) + 1;
        save();
        await api('POST', `/agents/${s.issue.assigneeAgentId}/wakeup`, L.wakeBody(s));
        counts.woken++; wokenNow.add(s.issue.id);
      } catch (e) { counts.failed++; log(`${s.issue.identifier} を起こし直せない: ${e.message}`); }
    }

    // (e) Slack の返事・送信を待つ課題: 担当を issueId つきで起こし、相手の場所を読み直させる（12 時間に 1 回・1 回 3 件・1 日 8 件まで）
    if (SLACK_COMPANIES.includes(c)) {
      const slackIds = new Set();
      for (const a of pending) if (L.channelOf(a) === 'slack' && !gone.has(a.id)) for (const i of await linkedOf(a)) if (i?.id) slackIds.add(i.id);
      const due = open.filter(i => !closedIds.has(i.id) && !wokenNow.has(i.id) && L.isSlackWaitIssue(i, { slackApprovalIssueIds: slackIds }) && L.slackRecheckDue(i, { now, rechecked: state.rechecked }));
      counts.slackWaiting += due.length;
      // 持ち主が今聞かれている課題（答え待ちの問い・開いた判断カード・slack の承認待ち）を先に起こす。問いは起こしてよい課題だけ読む（GET・Paperclip の中）
      const asking = new Set([...slackIds, ...openCards.filter(x => x?.status === 'open').map(x => x.originIssueId || x.targetIssueId).filter(Boolean)]);
      if (budget.recheck > 0) {
        for (const i of due) {
          if (asking.has(i.id)) continue;
          try { if (list(await api('GET', `/issues/${i.id}/interactions`), 'interactions').some(L.isPendingInteraction)) asking.add(i.id); } catch (e) { log(`${i.identifier} の問いを読めない（順番だけ後ろ）: ${e.message}`); }
        }
      }
      const cands = L.slackRecheckOrder(due, { rechecked: state.rechecked, asking });
      let live = null;
      for (const i of cands) {
        if (budget.recheck <= 0) { log(`Slack の読み直しの上限（残り ${cands.length} 件の一部は次の回）`); break; }
        const ag = agents.find(x => x.id === i.assigneeAgentId);
        if (!ag || ['paused', 'terminated'].includes(ag.status)) continue;
        try {
          live ??= list(await api('GET', `/companies/${c}/live-runs`), 'runs');
          if (live.some(r => r?.agentId === ag.id)) { counts.skippedBusy++; continue; }
          runtime.consume?.('recheck'); budget.recheck--;
          log(`${act}recheck ${i.identifier}（Slack の返事待ち・${asking.has(i.id) ? '持ち主に聞いている・' : ''}${L.jstLabel(i.updatedAt)} から動きなし）`);
          if (!doWrite) continue;
          state.rechecked[i.id] = { at: new Date(now).toISOString(), identifier: i.identifier };
          state.recheckByDay[day] = (state.recheckByDay[day] || 0) + 1;
          save();
          await api('POST', `/agents/${ag.id}/wakeup`, L.recheckBody(i));
          counts.rechecked++;
        } catch (e) { counts.failed++; log(`${i.identifier} を起こせない（Slack の読み直し）: ${e.message}`); }
      }
    }

    // (c) 承認待ちの重なり
    for (const g of L.dupApprovals(pending.filter(a => !gone.has(a.id)))) {
      counts.dups += g.drop.length;
      for (const a of g.drop) {
        if (budget.reject <= 0) break;
        log(`${act}withdraw ${a.id.slice(0, 8)}（「${String(a.payload?.title || '').slice(0, 40)}」・新しい ${g.keep.id.slice(0, 8)} を残す）`);
        if (!doWrite) continue;
        runtime.consume?.('reject'); budget.reject--;
        await quietReject(c, a, L.withdrawNote(`同じ題・同じ本文の新しい承認 ${g.keep.id.slice(0, 8)} を残し、古い方を取り下げた`), agents).catch(e => { counts.failed++; log(`承認 ${a.id.slice(0, 8)} を取り下げられない: ${e.message}`); });
      }
    }
  }

  save();
  if (doWrite && closedNow.length) { const f = readJson(CLOSED, { v: 1, items: [] }); writeJson(CLOSED, { v: 1, at: new Date(now).toISOString(), items: L.addClosed(f.items, closedNow, now) }); }
  const code = fatal ? `api:${String(fatal.message).slice(0, 40)}` : [counts.failed ? `partial:${counts.failed}` : null, ...partials].filter(Boolean).join(' ') || null;
  beat(!fatal, code, { counts, resumeOwed: Object.keys(state.resumeOwed).length });
  log(`prIssues=${counts.prIssues} prRead=${counts.prRead} closed=${counts.closed} notified=${counts.notified} staleCards=${counts.staleCards} woken=${counts.woken} dups=${counts.dups} closedOrigin=${counts.closedOrigin} rejected=${counts.rejected} cardsCancelled=${counts.cardsCancelled} deskTickets=${counts.deskTickets} deskRead=${counts.deskRead} deskClosed=${counts.deskClosed} slackWaiting=${counts.slackWaiting} rechecked=${counts.rechecked} busy=${counts.skippedBusy} failed=${counts.failed}${DRY ? ' (dry-run)' : ''}${WRITE ? '' : ' (書かない)'}`);
  if (fatal) throw fatal;
  return counts;

}
