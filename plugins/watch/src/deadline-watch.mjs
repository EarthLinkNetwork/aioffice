import * as L from './deadline-watch-lib.mjs';
import { waitingParents } from './stuck-issues-lib.mjs';
import { isAiRoutine, missingParents } from './ai-routine-lib.mjs';

export async function run(runtime) {
  const { api, log, readJson, writeJson, companies: COMPANIES, dry: DRY, config, now, limits } = runtime;
  const stamp = () => new Date(now).toISOString();
  const STATE = 'state', HEARTBEAT = 'heartbeat';
  const PAGE = config.pageSize;
  const beat = (ok, code, aiPending = null) => { if (DRY) return; const prev = readJson(HEARTBEAT, {}); const at = stamp(); writeJson(HEARTBEAT, { lastRunAt: at, okAt: ok ? at : prev.okAt ?? null, lastError: code ? { code, at } : null, ...(aiPending ? { aiPending } : {}) }); };
  const LIST = runtime.inferList;
  const STUCK_STATE = 'stuck';

  const list = runtime.list;
  // 課題の本文の全文（GET /issues/:id）。一覧の本文は 1200 字で切られる（descriptionTruncated）ので、本文を書く前と、切られた本文で推定する前に読む。
  // 応答に切られた印がある・本文が文字列でない時は null（その本文では書かない・推定しない）。読めない時（404 など）は投げる
  const fullIssue = async id => { const i = await api('GET', `/issues/${id}`); return L.isFullIssue(i) ? i : null; };
  // 推定の前に、切られた本文を全文に差し替える（L.needsFullText の課題だけ）。全文が読めなければ false（この回は推定しない）
  const withFullText = async (issue, st, skipAgents, key) => {
    if (!L.needsFullText({ issue, st, skipAgents })) return true;
    const full = await fullIssue(issue.id).catch(e => { log(`本文の全文を読めない ${issue.identifier}: ${e.message}`); return undefined; });
    if (full === null) log(`本文の全文を読めない ${issue.identifier}: GET /issues/:id の本文も切られている`);
    if (!full) return false;
    const same = key && full.id === issue.id && full.companyId === issue.companyId &&
      full.updatedAt === issue.updatedAt && full.createdAt === issue.createdAt && full.title === issue.title &&
      typeof full.description === 'string' && full.description.startsWith(issue.description);
    issue.description = full.description ?? ''; issue.descriptionTruncated = false;
    if (same && L.parseDeadline(issue.description) == null && !L.inferDeadline(issue, limits)) {
      if (runtime.noDeadline.size >= config.maxRecords) runtime.noDeadline.delete(runtime.noDeadline.keys().next().value);
      runtime.noDeadline.set(key, now);
    }
    return true;
  };
  // 状態ごとに offset で全部読む（上限で切れた課題を「閉じた」と取り違えない・改訂 1 の 3）
  const listAll = async (c, status) => {
    const out = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = list(await api('GET', `/companies/${c}/issues?status=${status}&limit=${PAGE}&offset=${offset}`), 'issues');
      out.push(...page);
      if (page.length < PAGE) return out;
    }
  };


  const state = readJson(STATE, { issues: {} }); state.issues ||= {};
  const stuckWoke = readJson(STUCK_STATE, { woke: {} }).woke || {};
  const counts = { priority: 0, wake: 0, card: 0, cancel: 0, answer: 0, closed: 0, failed: 0, notice: 0, deferred: 0, verify: 0, ailog: 0, aifix: 0, blocker: 0 };
  const aiPending = []; // AI に回した後の積み残し（heartbeat に載せて鳴らす）
  // AI の見張りの記録に 1 行足す（dry-run では書かずにログだけ）
  const aiLog = rec => { counts.ailog++; log('ai-log ' + rec.identifier + ' ' + rec.stage + ' ' + rec.why); if (!DRY) runtime.record(rec); };
  const listed = { fresh: 0, kept: 0 };
  let freshThisRun = 0; // この回に新しく推定して乗せた課題の数（会社をまたいで数える・LIMITS.maxInferPerRun まで）
  const save = () => { if (!DRY) writeJson(STATE, state); };
  const setSt = (id, v) => { if (!DRY) state.issues[id] = v; };

  // カードの課題の問いを読む（無ければ null）
  const readCard = async ref => {
    // カードの課題が消された（404）時は閉じたと見なす（片付けが毎回失敗し続けないように・レビューの P3-3）
    const gone = e => { if (e?.status === 404) return null; throw e; };
    const [il, ci] = await Promise.all([api('GET', `/issues/${ref.issueId}/interactions`).catch(gone), api('GET', `/issues/${ref.issueId}`).catch(gone)]);
    if (ci == null) { log(`カードの課題 ${ref.issueId} が見つからない（404）ので、消えたと見なす`); return { it: null, closed: true }; }
    const it = ref.interactionId ? list(il, 'interactions').find(x => x?.id === ref.interactionId) || null : null;
    return { it, closed: L.CLOSED.includes(ci?.status) };
  };
  // カードを取り下げて閉じる
  const withdraw = async (ref, why) => {
    if (DRY) { log(`dry withdraw ${ref.issueId}`); return; }
    if (ref.interactionId) await api('POST', `/issues/${ref.issueId}/interactions/${ref.interactionId}/withdraw`, { reason: why }).catch(() => { /* 終わった問いは取り下げられない。課題を閉じれば受信箱から消える */ });
    await api('PATCH', `/issues/${ref.issueId}`, { status: 'cancelled', comment: why });
    counts.cancel++;
  };

  let fatal = null;
  for (const c of COMPANIES) {
    let open = [], agents = [];
    try {
      for (const s of L.OPEN) open.push(...await listAll(c, s));
      agents = list(await api('GET', `/companies/${c}/agents`), 'agents');
    } catch (e) { fatal = e; log(`会社 ${c.slice(0, 8)} の一覧を読めない（この会社は飛ばす）: ${e.message}`); continue; }
    const byId = new Map(open.map(i => [i.id, i]));
    const cardIssueIds = new Set(Object.values(state.issues).flatMap(v => Object.values(v.cards || {}).map(r => r?.issueId)).filter(Boolean));
    const secretaryIds = new Set(agents.filter(a => config.secretaryIds?.includes(a.id) || a.name === config.secretaryName).map(a => a.id));
    const skipAgents = new Set(agents.filter(a => (config.skipAgentNames ?? L.NO_INFER_AGENT_NAMES).includes(a.name)).map(a => a.id)); // 推定しない担当（通知担当の子の課題）
    const waiting = waitingParents(open);
    const parents = new Set(open.map(i => i.parentId).filter(Boolean));
    const known = new Map(open.map(i => [i.id, i]));
    const routineOf = async issue => {
      for (let k = 0; k <= (config.routine?.depth ?? 3); k++) {
        const miss = missingParents(issue, known, config.routine?.depth);
        if (!miss.length) break;
        for (const id of miss) known.set(id, await api('GET', `/issues/${id}`).catch(e => { if (e?.status === 404) return null; throw e; }));
      }
      return isAiRoutine(issue, { ...config.routine, secretaryIds, parentOf: id => (known.has(id) ? known.get(id) : undefined) }) === true;
    };

    // --infer-list: 推定の対象の一覧だけを出す（ほかの段は回さない・何も書かない）
    if (LIST) {
      for (const issue of open) {
        if (cardIssueIds.has(issue.id) || L.parseDeadline(issue.description) != null) continue;
        if (!await withFullText(issue, state.issues[issue.id] || {}, skipAgents)) continue;
        const r = L.inferDue({ lim: limits, issue, st: state.issues[issue.id] || {}, now, skipAgents });
        if (!r) continue;
        listed[r.fresh ? 'fresh' : 'kept']++;
        log(`infer-target ${issue.identifier} ${L.jstText(r.due)} 「${r.word}」 ${r.fresh ? '新規' : '続き'} 担当=${agents.find(a => a.id === issue.assigneeAgentId)?.name || issue.assigneeAgentId} 「${String(issue.title || '').slice(0, 40)}」`);
      }
      continue;
    }

    // 1. 元の課題が閉じた: 開いているカードを取り下げて state から消す。読み・取り下げに失敗した時は消さず次の回にやり直す
    for (const [id, v] of Object.entries(state.issues).filter(([, v]) => v.companyId === c)) {
      if (byId.has(id)) continue;
      try {
        for (const [s, ref] of Object.entries(v.cards || {})) {
          if (!v.open?.[s]) continue;
          // 人が先にカードの課題を閉じていれば取り下げない（閉じた課題への PATCH の失敗で片付けが毎回止まらないように・レビューの P3-b）
          if ((await readCard(ref)).closed) continue;
          await withdraw(ref, `元の課題 ${v.identifier} が閉じたので、この知らせを閉じました（期限の見張り）。`);
        }
        // AI に回した課題が閉じた: 直した報告の跡を AI の見張りの記録に残す
        if (v.aiLogged || v.aiFix || v.blockerAsk) aiLog(L.aiLogRecord({ issue: { id, identifier: v.identifier, title: v.title || '', status: 'closed' }, companyId: c, stage: Object.keys({ ...(v.aiFix || {}), ...(v.aiLogged || {}) })[0] || null, why: 'fixed', now }));
        if (!DRY) delete state.issues[id];
        counts.closed++;
      } catch (e) { counts.failed++; log(`閉じた課題 ${v.identifier} を片付けられない（次の回にやり直す）: ${e.message}`); }
    }
    save();

    // 2. 答えを読む（開いているカードだけ）・問いを付け損ねたカードに問いを付け直す
    for (const [id, v] of Object.entries(state.issues).filter(([, v]) => v.companyId === c)) {
      const issue = byId.get(id); if (!issue) continue;
      for (const [s, ref] of Object.entries(v.cards || {})) {
        if (!v.open?.[s]) continue;
        try {
          if (!ref.interactionId) {
            if (DRY) continue;
            const card = L.cardFor({ uiBase: config.uiBase, stage: s, issue, now, n: v.round || 1, inferred: v.inferred });
            const it = await api('POST', `/issues/${ref.issueId}/interactions`, { ...card.interaction, addresseeUserId: config.ownerUserId });
            state.issues[id].cards[s] = { ...ref, interactionId: it.id }; save(); continue;
          }
          const { it, closed } = await readCard(ref);
          const r = L.applyAnswer({ st: state.issues[id], stage: s, it, closed, issue, now });
          if (!r.settled) continue;
          counts.answer++;
          if (DRY) { log(`dry answer ${issue.identifier} ${s} ${it?.status ?? 'closed'}`); continue; }
          // 延ばした期限の行は、GET /issues/:id で読み直した本文の全文に書く（一覧の本文は 1200 字で切られ、それで書くと後ろが消える）。
          // 全文が読めない時は書かず、答えも扱わずに次の回にやり直す
          if (r.extendTo != null) {
            const full = await fullIssue(id);
            if (!full) throw new Error('本文の全文が読めない（GET /issues/:id の本文も切られている）');
            r.description = L.setDeadlineLine(full.description, r.extendTo);
          }
          if (r.description != null) { await api('PATCH', `/issues/${id}`, { description: r.description }); issue.description = r.description; r.st.ownWriteAt = Date.now(); r.st.seenMoveAt = L.movedAt(issue, v); }
          if (r.comment) await api('POST', `/issues/${id}/comments`, { body: r.comment }).catch(e => log(`元の課題にコメントを書けない ${issue.identifier}: ${e.message}`));
          state.issues[id] = r.st; save();
          if (!closed) await api('PATCH', `/issues/${ref.issueId}`, { status: 'done', comment: r.said || '扱いました（期限の見張り）。' }).catch(e => log(`カードの課題を閉じられない ${issue.identifier}: ${e.message}`));
        } catch (e) { counts.failed++; log(`答えを読めない ${issue.identifier} ${s}（次の回にやり直す）: ${e.message}`); }
      }
    }

    // カードを出す（新しい段の前に、開いているカードを取り下げる）。課題を作れて問いを付けられなかった時は、次の回に付け直す
    let cardsThisRun = 0;
    const comments = async issue => list(await api('GET', `/issues/${issue.id}/comments`), 'comments');
    const lastAgentComment = cs => cs.filter(x => x.authorAgentId).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]?.body || '';
    // 期限の 2 段（risk・overdue）の開いている問いを取り下げる（推定が消えた・変わった時）。返り値は新しい課題の欄
    const dropDeadlineCards = async (st, why) => {
      let next = { ...st, open: { ...(st.open || {}) } };
      for (const s of L.DEADLINE_STAGES) {
        if (!next.open[s] || !next.cards?.[s]) continue;
        if (!(await readCard(next.cards[s])).closed) await withdraw(next.cards[s], why);
        next = { ...next, open: { ...next.open, [s]: false } };
      }
      return next;
    };
    const issueCard = async (issue, stage, st, cancelStages, cs) => {
      // この依頼は「やること: なし」の早期終了より先に見る（最後のコメントが「なし」でも止まっていれば頼む・60 分たっても食い違ったままなら問いを出す）。
      const rw = L.askGate({ stage, issue, comments: cs, lastComment: lastAgentComment(cs), st, now });
      if (rw === 'no-ask') { log(`no-ask ${issue.identifier} ${stage}: 担当の最後のコメントが「やること: なし」なので問いを出さない`); return st; }
      if (rw === 'wait') return st;
      if (rw === 'ask') {
        if (DRY) { log(`dry rewrite-ask ${issue.identifier} ${stage}`); return st; }
        await api('POST', `/issues/${issue.id}/comments`, { body: L.REWRITE_ASK });
        const run = await api('POST', `/agents/${issue.assigneeAgentId}/wakeup`, { reason: '期限の見張り: 持ち主の操作が要るかの書き直し（期限の見張り）', payload: { issueId: issue.id, taskId: issue.id } }).catch(e => ({ error: e.message }));
        if (run?.error) log(`書き直しの依頼で担当を起こせない ${issue.identifier}: ${run.error}`);
        log(`rewrite-ask ${issue.identifier} ${stage}: 「持ち主がやること: なし」と止まりが食い違うので、担当に書き直しを頼んだ`);
        st = { ...st, rewriteAskedAt: now, ownWriteAt: Date.now() }; setSt(issue.id, st); save();
        return st;
      }
      for (const s of cancelStages) { await withdraw(st.cards[s], `新しい知らせ（${stage}）を出すので、前の知らせを閉じました（期限の見張り）。`); st = { ...st, open: { ...st.open, [s]: false } }; setSt(issue.id, st); save(); }
      const card = L.cardFor({ uiBase: config.uiBase, stage, issue, now, lastComment: lastAgentComment(cs), n: st.round || 1, inferred: st.inferred });
      cardsThisRun++; counts.card++;
      if (DRY) { log(`dry card ${issue.identifier} ${stage} 「${card.issue.title}」`); return st; }
      const ci = await api('POST', `/companies/${c}/issues`, card.issue);
      st = { ...st, cards: { ...(st.cards || {}), [stage]: { issueId: ci.id, interactionId: null } }, done: { ...(st.done || {}), [stage]: true }, open: { ...(st.open || {}), [stage]: true } };
      setSt(issue.id, st); save();
      const it = await api('POST', `/issues/${ci.id}/interactions`, { ...card.interaction, addresseeUserId: config.ownerUserId });
      st = { ...st, cards: { ...st.cards, [stage]: { issueId: ci.id, interactionId: it.id } } };
      setSt(issue.id, st); save();
      log(`card ${issue.identifier} ${stage} ${ci.identifier || ci.id}`);
      return st;
    };

    // AI の直しを頼む（元の課題へ今の状態のまま PATCH でコメント・本体が担当を課題つきで起こす・lib の aiFixAsk）。頼めない（担当がいない・コメントが断られた）時は
    // failed の印を付け、積み残しとしてすぐ鳴らす（lib の aiPendingOf）。返り値は新しい課題の欄
    const aiFix = async (issue, stage, why, st, due, seen) => {
      const mark = f => { st = { ...st, aiFix: { ...(st.aiFix || {}), [stage]: { at: now, why, ...f } } }; setSt(issue.id, st); save(); return st; };
      if (why === 'verify-failed' || !issue.assigneeAgentId) { log(`ai-fix ${issue.identifier} ${stage}: 頼めない（${why === 'verify-failed' ? 'コメントが断られた' : '担当がいない'}）ので鳴らす`); return mark({ failed: true }); }
      counts.aifix++;
      if (DRY) { log(`dry ai-fix ${issue.identifier} ${stage} ${why}`); return st; }
      const ok = await api('PATCH', `/issues/${issue.id}`, { status: issue.status, comment: L.aiFixAsk({ stage, why, due }) }).then(() => true, e => { log(`AI の直しを頼めない ${issue.identifier}: ${e.message}`); return false; });
      if (ok) { st = { ...st, ownWriteAt: Date.now(), seenMoveAt: seen }; log(`ai-fix ${issue.identifier} ${stage} ${why}`); }
      return mark(ok ? {} : { failed: true });
    };
    const blockedQueue = []; // 起こせない期限の課題（止めている課題ごとにまとめて、その担当へ頼む）

    // 3. 期限のある課題（1 行目の期限の行、無ければ題と本文の期限の言葉から推定した期限・台帳 deadline-line-infer-v1）
    for (const issue of open) {
      if (cardIssueIds.has(issue.id)) continue;
      // 通知担当の「期限: 」の子課題は、1 行目に期限の行があっても見張らない（期限は親の課題で見張る・L.isReminderChild）
      if (L.isReminderChild(issue, skipAgents)) continue;
      const line = L.parseDeadline(issue.description);
      // 切られた本文で推定しない（1200 字より後の期限の言葉を見落とさない）。全文が読めなければこの回は推定しない
      // 期限が一つも見つからなかった全文だけ、同じ版なら次回の推定を省く。
      // 親の判定、未着手の処理、追跡中の課題、書き込み前の再読には使わない。
      let key;
      if (!DRY && runtime.noDeadline && config.apiUrl && issue.companyId === c && issue.id &&
          issue.descriptionTruncated && typeof issue.description === 'string' && !state.issues[issue.id] &&
          !parents.has(issue.id) && !L.unacceptedCandidate({ lim: limits, issue, now, secretaryIds }) &&
          Number.isFinite(Date.parse(issue.updatedAt)) && Number.isFinite(Date.parse(issue.createdAt)) &&
          L.needsFullText({ issue, skipAgents })) {
        key = JSON.stringify([config.apiUrl, c, issue.id, issue.createdAt, issue.updatedAt, limits.urgentMin]);
        const at = runtime.noDeadline.get(key);
        if (Number.isFinite(at) && now >= at && now - at < config.maxAgeMs) continue;
        runtime.noDeadline.delete(key);
      }
      if (line == null && !await withFullText(issue, state.issues[issue.id] || {}, skipAgents, key)) { counts.failed++; continue; }
      const inferred = line == null ? L.inferDue({ lim: limits, issue, st: state.issues[issue.id] || {}, now, skipAgents }) : null;
      if (line == null && !inferred) {
        // 前に推定した期限があるのに推定が出ない: 理由ごとに分ける
        const prev = state.issues[issue.id];
        const why = L.inferGoneReason({ issue, st: prev || {}, now, skipAgents });
        if (why === 'unassigned' || why === 'skip' || why === 'closed') {
          // 担当が外れた・推定しない課題・閉じた: 今までどおり state を保つ（推定も問いもそのまま・担当が戻れば続きから見る）
          log(`推定を止める ${issue.identifier}: ${why === 'unassigned' ? '担当が外れた' : why === 'skip' ? '推定しない課題（skipInfer）' : '閉じた'}ので、この回は見ない（state は保つ）`);
        } else if (why === 'rewritten') {
          // 1 行目が書き換えられ、推定し直して期限が無くなった（終わった印が付いた）: 推定を外し、開いている期限の問いを取り下げる（もう聞かない）
          // 前の記録に 1 行目の控えが無い（古い版の見張りが残した記録）時は、書き換えではなく読み直しで消えたと書く
          const old = prev?.inferred?.firstLine == null;
          try {
            log(`推定が消えた ${issue.identifier}（${old ? '古い記録を読み直した' : '1 行目が書き換えられた'}）ので、推定を外して期限の問いを出さない`);
            const st = await dropDeadlineCards(prev, old
              ? `元の課題 ${issue.identifier} を見張りの新しい読み方で読み直したところ、期限の推定が無くなったので、この問いを閉じました（期限の見張り）。`
              : `元の課題 ${issue.identifier} の本文の 1 行目が書き換えられ、期限の推定が消えた（終わった印が付いた）ので、この問いを閉じました（期限の見張り）。`);
            const { inferred: _drop, ...rest } = st;
            setSt(issue.id, rest); save();
          } catch (e) { counts.failed++; log(`推定の消えた課題 ${issue.identifier} の問いを取り下げられない（次の回にやり直す）: ${e.message}`); }
        }
        continue;
      }
      // 新しく推定して乗せるのは 1 回に maxInferPerRun 件まで（配った日に優先度の PATCH・起こし直し・知らせが一度に走らないように）。残りは次の回に乗せる
      if (inferred?.fresh) {
        if (freshThisRun >= limits.maxInferPerRun) { counts.deferred++; continue; }
        runtime.consume?.('maxInferPerRun'); freshThisRun++; counts.inferred = freshThisRun;
      }
      try {
        let st = { companyId: c, identifier: issue.identifier, ...(state.issues[issue.id] || {}) };
        // 推定である印を state に残す（1 行目に期限の行が書かれたら推定を外す。知らせた印は残し、2 回目を書かない）
        if (inferred) {
          if (inferred.fresh) log(`inferred ${issue.identifier} ${L.jstText(inferred.due)}（${inferred.word}）`);
          // 1 行目が書き換えられて推定し直した期限が前と違う: 前の期限で出した問いを取り下げ、期限の 2 段を数え直す
          if (inferred.redone && st.inferred?.due != null && st.inferred.due !== inferred.due) {
            log(`reinferred ${issue.identifier} ${L.jstText(st.inferred.due)} → ${L.jstText(inferred.due)}（${inferred.word}）`);
            // 前の記録に 1 行目の控えが無い（古い版の見張りが残した記録）時は、書き換えではなく読み直しで変わったと書く
            st = await dropDeadlineCards(st, st.inferred.firstLine == null
              ? `元の課題 ${issue.identifier} を見張りの新しい読み方で読み直したところ、推定の期限が ${L.jstText(inferred.due)} に変わったので、前の期限の問いを閉じました（期限の見張り）。`
              : `元の課題 ${issue.identifier} の 1 行目が書き換えられ、推定の期限が ${L.jstText(inferred.due)} に変わったので、前の期限の問いを閉じました（期限の見張り）。`);
            st = { ...st, done: Object.fromEntries(Object.entries(st.done || {}).filter(([k]) => !L.DEADLINE_STAGES.includes(k))) };
          }
          st = { ...st, inferred: { due: inferred.due, word: inferred.word, firstLine: inferred.firstLine, at: (inferred.redone && st.inferred?.due !== inferred.due ? null : st.inferred?.at) || new Date(now).toISOString() } };
        } else if (st.inferred) { const { inferred: _drop, ...rest } = st; st = rest; log(`line ${issue.identifier} 1 行目に期限の行が書かれたので推定を外す`); }
        const due = inferred?.due ?? null;
        const p = L.planDeadline({ lim: limits, issue, st, now, waiting, stuckAt: stuckWoke[issue.id]?.at || 0, due });
        const seen = L.movedAt(issue, st);
        const dueMs = line ?? due;
        // AI の定期の仕事（routine の回・その子・今日の秘書）: 持ち主に期限の問いを出さない（決まり L1c3d0ff0）。前に出した問いが開いていれば取り下げる
        // 親の読み（一覧に無い親の GET）は、段を出す時か問いが開いている時だけ（段の無い課題で毎回読まない・親の読みの失敗で段の無い課題を失敗に数えない・レビューの P3）
        const routine = (p.stage || L.hasOpenCard(st)) ? await routineOf(issue) : false;
        if (routine) {
          for (const s of L.STAGES) {
            if (!st.open?.[s] || !st.cards?.[s]) continue;
            if (!(await readCard(st.cards[s])).closed) await withdraw(st.cards[s], `元の課題 ${issue.identifier} は AI の定期の仕事なので、持ち主に聞かず AI が直して報告します。この知らせを閉じました（期限の見張り・決まり L1c3d0ff0）。`);
            st = { ...st, open: { ...st.open, [s]: false } }; setSt(issue.id, st); save();
          }
        }
        // 期限のある外の作業: 持ち主に聞く前に、担当に確かめを頼む（lib の verifyStep）。頼んだ後の担当のコメントは、待つ時間を過ぎた時だけ読む
        let step = null;
        if (p.stage && !routine) {
          const asked = L.verifyAskedAt(st, p.stage, now) != null;
          step = L.verifyStep({ stage: p.stage, issue, st, comments: asked && !issue.executionRunId ? await comments(issue) : [], now });
        }
        // 止めている課題が閉じた（もう起こせる）: 止めている課題への依頼の印を外す（後でまた止まった時に、古い時刻ですぐ鳴らさない）
        if (st.blockerAsk && !L.cannotWake(issue)) { const { blockerAsk: _b, ...rest } = st; st = rest; setSt(issue.id, st); }
        // 確かめ・AI の直しを頼むコメントが担当を課題つきで起こすので、同じ回の起こし直しは重ねない
        const fixNow = (p.stage && routine) || (step?.act === 'ai-log' && step.why !== 'cannot-wake');
        if (p.wake && (step?.act === 'ask' || fixNow)) p.wake = false;
        if (p.priority) {
          counts.priority++;
          if (DRY) log(`dry priority ${issue.identifier} → ${p.priority}`);
          else { await api('PATCH', `/issues/${issue.id}`, { priority: p.priority }); st = { ...st, ownWriteAt: Date.now(), seenMoveAt: seen }; setSt(issue.id, st); save(); log(`priority ${issue.identifier} → ${p.priority}`); }
        }
        if (p.wake) {
          counts.wake++;
          if (DRY) log(`dry wake ${issue.identifier}`);
          else {
            // 起こした回数は、起こした直後に書き戻す（同じ回の後の処理が失敗しても残す・改訂 1 の 2）
            st = { ...st, wakes: (st.wakes || 0) + 1, wokeAt: now }; setSt(issue.id, st); save();
            const run = await api('POST', `/agents/${issue.assigneeAgentId}/wakeup`, { reason: '期限の前に止まっている課題の起こし直し（期限の見張り）', payload: { issueId: issue.id, taskId: issue.id } }).catch(e => ({ error: e.message }));
            log(`wake ${issue.identifier} ${run?.error ? `ng ${run.error}` : 'ok'}`);
          }
        }
        // 推定の課題に、1 行目に期限の行を書くよう 1 回だけ知らせる。コメントは本体が担当を起こす（@paperclipai/server の routes/issues.js の
        // issue_commented・作り手には届かず担当の AI の回が 1 回増える）ので使わず、本文の終わりに節を足す（本文だけの PATCH は本体が誰も起こさない）。
        // 担当の回が動いている間は本文を書かない（担当の書き込みと取り違えて上書きしない・次の回にやり直す）。印は書く前に残す（失敗しても 2 回目を書かない）。
        // 本文の PATCH で課題の updatedAt が進むので、優先度を書いた時と同じに見張り自身の書き込みとして記録する（ownWriteAt・seenMoveAt）
        // 書く前に GET /issues/:id で本文の全文を読み直し、それに節を足す（一覧の本文は 1200 字で切られ、それで書くと後ろが消える）。
        // 全文が読めない（切られた印がある・読めない）時は書かず、印も残さない（次の回にやり直す）。全文に 1 行目の期限の行があれば書かない
        if (inferred && !st.inferNoticed && !st.stopped && !issue.executionRunId) {
          const full = await fullIssue(issue.id).catch(e => { counts.failed++; log(`推定の知らせの前に本文の全文を読めない ${issue.identifier}: ${e.message}`); return undefined; });
          const next = full ? L.withInferNote(full.description, inferred) : null;
          if (full === null) log(`推定の知らせを書かない ${issue.identifier}: GET /issues/:id の本文も切られている（次の回にやり直す）`);
          else if (full && L.parseDeadline(full.description) != null) log(`推定の知らせを書かない ${issue.identifier}: 全文の 1 行目に期限の行がある`);
          else if (full) {
            counts.notice++;
            if (DRY) log(`dry notice ${issue.identifier}${next == null ? '（節はもうある）' : ''}`);
            else {
              st = { ...st, inferNoticed: true }; setSt(issue.id, st); save();
              if (next != null) {
                const ok = await api('PATCH', `/issues/${issue.id}`, { description: next }).then(() => true, e => { log(`推定の知らせを書けない ${issue.identifier}: ${e.message}`); return false; });
                if (ok) { issue.description = next; st = { ...st, ownWriteAt: Date.now(), seenMoveAt: seen }; setSt(issue.id, st); save(); log(`notice ${issue.identifier}`); }
              }
            }
          }
        }
        // 段ごとに 1 回だけ記録する印（done）を付ける（planDeadline はその段をもう出さない・延ばすの答えで数え直す）
        // 記録した後は、元の課題の担当へ「AI の直し」を頼む（記録だけで終えない・レビューの P2）。頼めなかった時は積み残しとしてすぐ鳴らす
        const logged = async why => {
          aiLog(L.aiLogRecord({ issue, companyId: c, stage: p.stage, why, due: dueMs, now }));
          st = { ...st, title: String(issue.title || '').slice(0, 80), done: { ...(st.done || {}), [p.stage]: true }, aiLogged: { ...(st.aiLogged || {}), [p.stage]: why } }; setSt(issue.id, st); save();
          st = await aiFix(issue, p.stage, why, st, dueMs, seen);
        };
        if (p.stage && routine) await logged('routine');
        else if (step?.act === 'ai-log' && step.why === 'cannot-wake') {
          // 起こせない: 段の印は立てない（止めている課題が閉じたら確かめを頼み直す）。止めている課題の担当への依頼は会社ごとにまとめて後で出す
          if (st.aiLogged?.[p.stage] !== 'cannot-wake') {
            aiLog(L.aiLogRecord({ issue, companyId: c, stage: p.stage, why: 'cannot-wake', due: dueMs, now, detail: issue.blockerAttention?.sampleBlockerIdentifier ? `止めている課題 ${issue.blockerAttention.sampleBlockerIdentifier}` : '' }));
            st = { ...st, title: String(issue.title || '').slice(0, 80), aiLogged: { ...(st.aiLogged || {}), [p.stage]: 'cannot-wake' } }; setSt(issue.id, st); save();
          }
          blockedQueue.push({ issue, stage: p.stage, due: dueMs, blockerId: L.blockerIdOf(issue) });
        }
        else if (step?.act === 'ask') {
          counts.verify++;
          if (DRY) log(`dry verify-ask ${issue.identifier} ${p.stage}`);
          else {
            const ok = await api('PATCH', `/issues/${issue.id}`, { status: issue.status, comment: L.verifyAsk({ stage: p.stage, due: dueMs }) }).then(() => true, e => { log(`確かめの依頼を書けない ${issue.identifier}: ${e.message}`); return false; });
            if (ok) { st = { ...st, verify: { ...(st.verify || {}), [p.stage]: now }, ownWriteAt: Date.now(), seenMoveAt: seen }; setSt(issue.id, st); save(); log(`verify-ask ${issue.identifier} ${p.stage}`); }
            else await logged('verify-failed');
          }
        } else if (step?.act === 'wait') {
          // ほかの段の依頼を使っている時は、この段の依頼の時刻として覚える（待つ時間を過ぎても、その依頼の後のコメントで決める）
          if (!st.verify?.[p.stage]) { st = { ...st, verify: { ...(st.verify || {}), [p.stage]: L.verifyAskedAt(st, p.stage, now) } }; setSt(issue.id, st); save(); }
        } else if (step?.act === 'ai-log') await logged(step.why);
        else if (p.stage && cardsThisRun < limits.maxCardsPerRun) st = await issueCard(issue, p.stage, st, p.cancel, await comments(issue));
        if (state.issues[issue.id] || p.stage || inferred) setSt(issue.id, st);
      } catch (e) { counts.failed++; log(`課題 ${issue.identifier} を扱えない（次の課題へ進む）: ${e.message}`); }
    }
    save();

    // 3b. 起こせない期限の課題: 止めている課題の担当に、止めている課題を片付けるか、元の課題の作業が相手の画面で済んでいるかを確かめて閉じるよう頼む
    //     （止めている課題 1 つに 1 回のコメントで、待たされている期限の課題を並べる・24 時間に 1 回・lib の blockerAsk・blockerAskDue）。
    //     止めている課題が分からない・担当がいない・コメントが断られた時は、元の課題に failed の印を付けてすぐ鳴らす
    state.blockers ||= {};
    const groups = new Map();
    for (const q of blockedQueue) { const k = q.blockerId || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(q); }
    for (const [bid, qs] of groups) {
      const markAll = f => { for (const q of qs) { const st = state.issues[q.issue.id] || { companyId: c, identifier: q.issue.identifier }; if (!DRY) state.issues[q.issue.id] = { ...st, blockerAsk: { ...(st.blockerAsk || {}), [q.stage]: { at: st.blockerAsk?.[q.stage]?.blockerId === (bid || null) && !f.failed ? st.blockerAsk[q.stage].at : now, blockerId: bid || null, ...f } } }; } save(); };
      try {
        const blocker = bid ? (byId.get(bid) || await api('GET', `/issues/${bid}`).catch(e => { if (e?.status === 404) return null; throw e; })) : null;
        if (blocker && L.CLOSED.includes(blocker.status)) continue; // 閉じた: 次の回に元の課題へ確かめを頼み直す
        if (!blocker?.assigneeAgentId) { log(`blocker ${qs.map(q => q.issue.identifier).join(',')}: 止めている課題${blocker ? ` ${blocker.identifier} に担当がいない` : 'が分からない'}ので鳴らす`); markAll({ failed: true, blockerIdentifier: blocker?.identifier || null }); continue; }
        const identifiers = qs.map(q => q.issue.identifier);
        if (!L.blockerAskDue({ prev: state.blockers[bid], identifiers, now })) { markAll({ blockerIdentifier: blocker.identifier }); continue; }
        counts.blocker++;
        if (DRY) { log(`dry blocker-ask ${blocker.identifier} for ${identifiers.join(',')}`); continue; }
        const body = L.blockerAsk({ blocked: qs.map(q => ({ identifier: q.issue.identifier, title: q.issue.title, due: q.due, stage: q.stage })) });
        const ok = await api('PATCH', `/issues/${bid}`, { status: blocker.status, comment: body }).then(() => true, e => { log(`止めている課題 ${blocker.identifier} に頼めない: ${e.message}`); return false; });
        if (ok) { state.blockers[bid] = { at: now, identifier: blocker.identifier, identifiers }; log(`blocker-ask ${blocker.identifier} for ${identifiers.join(',')}`); }
        markAll(ok ? { blockerIdentifier: blocker.identifier } : { failed: true, blockerIdentifier: blocker.identifier });
      } catch (e) { counts.failed++; log(`止めている課題 ${bid} を扱えない（次の回にやり直す）: ${e.message}`); }
    }
    // 閉じた・7 日より古い止めている課題の記録は消す
    for (const [bid, b] of Object.entries(state.blockers)) if (!byId.has(bid) && now - (b?.at || 0) > 7 * 24 * 3600e3 && !DRY) delete state.blockers[bid];
    save();

    //    持ち主に問いを出さず、元の課題の担当へ「AI の直し」を頼み（コメントが担当を起こす）、24 時間たっても todo のまま動かなければ鳴らす
    for (const issue of open) {
      if (cardIssueIds.has(issue.id)) continue;
      let st = { companyId: c, identifier: issue.identifier, ...(state.issues[issue.id] || {}) };
      if (!L.unacceptedCandidate({ lim: limits, issue, st, now, secretaryIds })) continue;
      try {
        // AI の定期の仕事は「受けられていない」も扱わない（起こし直しは stuck-issues の役目）
        if (await routineOf(issue)) continue;
        const cs = await comments(issue); // 読めなければ catch へ（読めないのをコメントが無いと取り違えない・改訂 1 の 5）
        if (L.assigneeCommented(issue, cs)) continue;
        aiLog(L.aiLogRecord({ issue, companyId: c, stage: 'unaccepted', why: 'unaccepted', now }));
        st = { ...st, title: String(issue.title || '').slice(0, 80), done: { ...(st.done || {}), unaccepted: true }, aiLogged: { ...(st.aiLogged || {}), unaccepted: 'unaccepted' } }; setSt(issue.id, st); save();
        await aiFix(issue, 'unaccepted', 'unaccepted', st, null, L.movedAt(issue, st));
      } catch (e) { counts.failed++; log(`受けられていない課題 ${issue.identifier} を扱えない: ${e.message}`); }
    }
    save();

    // 5. AI に回した後の積み残し（頼んで 24 時間たっても開いたまま・頼めなかった）を集め、heartbeat に載せて鳴らす
    for (const issue of open) {
      const st = state.issues[issue.id]; if (!st) continue;
      const due = L.parseDeadline(issue.description) ?? st.inferred?.due ?? null;
      for (const x of L.aiPendingOf({ issue, st, now, due })) aiPending.push(L.aiPendingText(x, now));
    }
  }

  state.lastRunAt = new Date(now).toISOString();
  save();
  const code = fatal ? `api:${String(fatal.message).slice(0, 40)}` : counts.failed ? `partial:${counts.failed}` : null;
  // 課題ごとの失敗が 3 回続いたら okAt を進めない（heartbeat-watch が止まりとして鳴らす・レビューの P3-c）
  state.partialStreak = counts.failed ? (state.partialStreak || 0) + 1 : 0;
  save();
  beat(!fatal && state.partialStreak < limits.partialStreakMax, code, LIST ? null : aiPending);
  for (const x of aiPending) log(`ai-pending ${x}`);
  if (LIST) { log(`infer-total ${listed.fresh + listed.kept}（新規 ${listed.fresh}・続き ${listed.kept}）・1 回に新しく乗せる上限 ${limits.maxInferPerRun}（新規が上限より多い分は次の回から 15 分ごとに上限ずつ乗る）`); if (fatal) throw fatal; return counts; }
  log(`priority=${counts.priority} wake=${counts.wake} card=${counts.card} cancel=${counts.cancel} answer=${counts.answer} notice=${counts.notice} verify=${counts.verify} ailog=${counts.ailog} aifix=${counts.aifix} blocker=${counts.blocker} pending=${aiPending.length} deferred=${counts.deferred} closed=${counts.closed} failed=${counts.failed} tracked=${Object.keys(state.issues).length}${DRY ? ' (dry-run)' : ''}`);
  if (fatal) throw fatal;
  return counts;

}
