// 業務ルールをスマホアプリへ渡す部品（写しを送る・アプリが頼んだ書き込みを会社の Paperclip に反映する）。
// 設計: docs/design/2026-11-29-mobile-rules-relay.md（通知 API の口の形・ボードと同じ「写し＋中継」）。
// 本体の plugin の SDK は skill のファイルと routine を読めないので、これを回すのは機械の鍵を持つ定期の node script（照合と同じ置き場）。
// ここは鍵を持たない: 本体の口（rules: business-rules/client.mjs）・記録の口（store: 照合と同じ store.get/set）・通知 API の口（notify）を呼ぶ側が渡す。
// 書く道は人の保存（reconcile.mjs の saveRule・saveRoutine）と同じ: 記録を先に書き、その後に本体へ書く（照合が人の直しを戻さない）。
import { createHash } from 'node:crypto';
import { sha256, isRulePath, splitRulePath, parseRule, formatRule, RuleFormatError } from '../../../packages/aioffice/launcher/lib/business-rules/rule-file.mjs';
import { ruleHistory } from '../../../packages/aioffice/launcher/lib/business-rules/history.mjs';
import { saveRule, saveRoutine, createRoutine, patchRecord, routineHash } from '../../../packages/aioffice/launcher/lib/business-rules/reconcile.mjs';
import { inventoryPaths } from '../../../packages/aioffice/launcher/lib/business-rules/client.mjs';

// 通知 API の上限（写し 1 件 300KB・履歴 1 件 300KB）より少し小さく収める
export const SNAPSHOT_MAX_BYTES = 280 * 1024;
export const HISTORY_MAX_BYTES = 280 * 1024;
// 書き込みの有効期間（通知 API の MOBILE_RULE_REQUEST_TTL_MS と同じ 24 時間）。過ぎた物は反映せず「期限切れ」と返す
export const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
const CONCURRENCY = ['skip_if_active', 'coalesce_if_active', 'always_enqueue'];
const CATCH_UP = ['skip_missed', 'enqueue_missed_with_cap'];
const list = j => (Array.isArray(j) ? j : Array.isArray(j?.items) ? j.items : []);
const str = v => (typeof v === 'string' ? v : '');
const strs = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);
const iso = v => { if (v == null || v === '') return null; const t = Date.parse(v instanceof Date ? v.toISOString() : v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const bytes = v => Buffer.byteLength(JSON.stringify(v), 'utf8');
export const contentHash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');

// ---- 写し: 1 件の形（アプリの client.ts の RuleItem と同じ欄） ----

// 判断のルールのファイル 1 つ → 1 件。形の合わないファイルは null（アプリに出さない・照合が鳴らす）
export function ruleItemOf(path, content, { version = 0, updatedAt = null, updatedByName = '' } = {}) {
  if (!isRulePath(path) || content == null) return null;
  let parsed;
  try { parsed = parseRule(content, path); } catch { return null; }
  const { meta, body } = parsed;
  const x = { type: 'rule', id: path, kind: meta.kind, title: meta.title, agents: [...meta.agents], sources: [...meta.sources], timing: meta.timing, note: meta.note, body, hash: sha256(content), version };
  if (Array.isArray(meta.routes)) x.routes = meta.routes.map(r => ({ channel: r.channel, agent: r.agent }));
  if (updatedAt) x.updatedAt = updatedAt;
  if (updatedByName) x.updatedByName = updatedByName;
  return x;
}

const scheduleOf = triggers => (Array.isArray(triggers) ? triggers : []).find(t => t && t.kind === 'schedule' && !t.archived) ?? null;

// routine の詳細（GET /routines/:id）か revision の snapshot を広げた物 → 1 件
// sources は記録に持つ物を呼ぶ側が渡す（本体の routine に欄が無い）
export function routineItemOf(r, { revisionId = r?.latestRevisionId ?? null, version = 0, updatedAt = null, updatedByName = '', sources = [] } = {}) {
  if (!r || typeof r.id !== 'string' || !revisionId) return null;
  const t = scheduleOf(r.triggers);
  const x = {
    type: 'routine', id: r.id, title: str(r.title), agentId: str(r.assigneeAgentId), sources: [...sources],
    body: str(r.description), status: r.status === 'paused' ? 'paused' : 'active', cron: str(t?.cronExpression), timezone: str(t?.timezone) || 'UTC',
    concurrency: CONCURRENCY.includes(r.concurrencyPolicy) ? r.concurrencyPolicy : 'skip_if_active',
    catchUp: CATCH_UP.includes(r.catchUpPolicy) ? r.catchUpPolicy : 'skip_missed',
    revisionId, version,
  };
  const next = iso(t?.nextRunAt ?? r.nextRunAt), last = iso(r.lastRunAt ?? r.lastRun?.createdAt);
  if (next) x.nextRunAt = next;
  if (last) x.lastRunAt = last;
  const lastStatus = str(r.lastRunStatus ?? r.lastRun?.status);
  if (lastStatus) x.lastRunStatus = lastStatus;
  if (updatedAt) x.updatedAt = updatedAt;
  if (updatedByName) x.updatedByName = updatedByName;
  return x;
}

// 履歴の列を上限に収める: 新しい版から中身（item）を残し、収まらない古い版は中身を落とす（版の行は残す）
export function capHistory(versions, maxBytes = HISTORY_MAX_BYTES) {
  const out = versions.map(v => ({ ...v }));
  for (let i = out.length - 1; i >= 0 && bytes(out) > maxBytes; i--) delete out[i].item;
  while (out.length && bytes(out) > maxBytes) out.pop(); // 中身を落としても収まらない時は古い版の行から外す
  return out;
}

// ---- 写しを作る ----
// rules: createRulesClient の口（agents・runRoutine を含む）。store: 記録（照合と同じ）。companyId。
// cache: 前の回の返り値の cache（省略可）。skill の currentVersionId と routine の latestRevisionId が前の回と同じなら、
//   ファイルの全文・版の列・revision の列を読み直さずに前の回の物を使う（毎分全部の版の全文を読まない）。
//   担当の名前（byName）と照合の印（byReconcile）も中身に入るので、担当の一覧と記録の marks が変わった時も読み直す。
// 返り値: { rules: { items, agents, sources, kinds }, histories: [{ type, id, versions }], cache }
export async function buildSnapshot({ rules, store, companyId, cache = null }) {
  const record = await store.get('record');
  if (!record?.skillId) throw Object.assign(new Error('業務ルールの記録が無い'), { code: 'no-record' });
  const agentList = list(await rules.agents(companyId)).filter(a => a && a.status !== 'terminated' && typeof a.id === 'string');
  const nameOf = id => (id ? str(agentList.find(a => a.id === id)?.name) : '');
  const items = [], histories = [];
  const basis = contentHash({ agents: agentList.map(a => [a.id, str(a.name)]), marks: record.marks ?? null, skillId: record.skillId });
  const old = cache && cache.basis === basis ? cache : null;
  const next = { basis, skill: null, routines: {} };

  // 判断のルール: skill のファイル（rules/ の下）と、版の列から履歴
  const skill = await rules.skill(companyId, record.skillId);
  const vid = skill?.currentVersionId ?? null;
  if (vid && old?.skill?.versionId === vid) {
    items.push(...old.skill.items);
    histories.push(...old.skill.histories);
    next.skill = old.skill;
  } else {
    const ruleItems = [], ruleHists = [];
    const versions = list(await rules.versions(companyId, record.skillId));
    const marks = record.marks?.versions ?? [];
    const byVid = new Map(versions.map(v => [v.id, v]));
    for (const path of inventoryPaths(skill).filter(isRulePath).sort()) {
      const content = (await rules.readFile(companyId, record.skillId, path))?.content ?? null;
      const hist = ruleHistory(versions, path, marks);
      const head = hist[0] ?? null;
      const item = ruleItemOf(path, content, { version: head?.revisionNumber ?? 0, updatedAt: iso(head?.createdAt), updatedByName: nameOf(head?.authorAgentId) });
      if (!item) continue;
      ruleItems.push(item);
      const vs = hist.map((h, i) => {
        const fileContent = byVid.get(h.versionId)?.fileInventory?.find(e => e.path === path)?.content ?? null;
        const vItem = h.deleted ? null : ruleItemOf(path, fileContent, { version: h.revisionNumber, updatedAt: iso(h.createdAt) });
        return { versionId: h.versionId, version: h.revisionNumber, at: iso(h.createdAt), byName: nameOf(h.authorAgentId), note: h.note, deleted: h.deleted, byReconcile: h.byReconcile, current: i === 0, ...(vItem ? { item: vItem } : {}) };
      });
      ruleHists.push({ type: 'rule', id: path, versions: capHistory(vs) });
    }
    items.push(...ruleItems);
    histories.push(...ruleHists);
    if (vid) next.skill = { versionId: vid, items: ruleItems, histories: ruleHists };
  }

  // 定期実行: 記録に入れた routine だけ（routinesSeen の「知っているだけ」の routine は業務ルールではない）
  // 詳細（次の時刻・最後の実行が版を作らずに動く）は毎回読み、revision の列は latestRevisionId が変わった時だけ読む
  // sources は本体の routine に欄が無いので記録（record.routines[id].sources）から出す。版ごとの sources は持たないので、履歴の各版にも今の sources を出す
  const revMarks = new Set(record.marks?.routineRevisions ?? []);
  for (const id of Object.keys(record.routines ?? {}).sort()) {
    let detail;
    try { detail = await rules.routine(id); } catch (e) { if (e.status === 404) continue; throw e; }
    const sources = strs(record.routines[id]?.sources);
    const latest = detail.latestRevisionId ?? null;
    let head, vs;
    const hit = latest && old?.routines?.[id]?.revisionId === latest ? old.routines[id] : null;
    if (hit) ({ head, vs } = hit);
    else {
      const revs = list(await rules.routineRevisions(id)).slice().sort((a, b) => b.revisionNumber - a.revisionNumber);
      const h0 = revs.find(r => r.id === latest) ?? revs[0] ?? null;
      head = h0 ? { revisionNumber: h0.revisionNumber, createdAt: h0.createdAt } : null;
      vs = revs.map(rev => {
        const snap = rev.snapshot ?? {};
        const vItem = routineItemOf({ ...(snap.routine ?? {}), id, triggers: snap.triggers ?? [] }, { revisionId: rev.id, version: rev.revisionNumber, updatedAt: iso(rev.createdAt) });
        return { versionId: rev.id, version: rev.revisionNumber, at: iso(rev.createdAt), byName: nameOf(rev.createdByAgentId), note: null, deleted: false, byReconcile: revMarks.has(rev.id), current: rev.id === latest, ...(vItem ? { item: vItem } : {}) };
      });
    }
    if (latest) next.routines[id] = { revisionId: latest, head, vs };
    const item = routineItemOf(detail, { version: head?.revisionNumber ?? 0, updatedAt: iso(head?.createdAt), sources });
    if (!item) continue;
    items.push(item);
    histories.push({ type: 'routine', id, versions: capHistory(vs.map(v => (v.item ? { ...v, item: { ...v.item, sources } } : v))) });
  }

  const sources = [...new Set(items.flatMap(x => x.sources))].sort();
  const kinds = [...new Set(items.filter(x => x.type === 'rule').map(x => x.kind))].sort().map(key => ({ key, label: key }));
  const snapshot = { items, agents: agentList.map(a => ({ id: a.id, name: str(a.name) || a.id })), sources, kinds };
  if (bytes(snapshot) > SNAPSHOT_MAX_BYTES) throw Object.assign(new Error('業務ルールの写しが上限を超えた'), { code: 'snapshot-too-large' });
  return { rules: snapshot, histories, cache: next };
}

// ---- 写しを送る（中身が変わった物だけ） ----
// sent: 前に送った物の hash（{ rules, history: { 'rule:<id>': hash } }）。呼ぶ側が覚えて次に渡す。返り値は次の sent と送った数
export async function pushSnapshot({ notify, companyId, snapshot, sent = {} }) {
  const next = { rules: sent.rules ?? null, history: { ...(sent.history ?? {}) } };
  let put = 0;
  // 履歴を先に送る（一覧に出たルールの履歴が無い時間を短くする）
  const live = new Set();
  for (const h of snapshot.histories) {
    const key = `${h.type}:${h.id}`, hash = contentHash(h);
    live.add(key);
    if (next.history[key] === hash) continue;
    await notify.putRuleHistory(companyId, h);
    next.history[key] = hash; put++;
  }
  for (const k of Object.keys(next.history)) if (!live.has(k)) delete next.history[k];
  const rh = contentHash(snapshot.rules);
  if (next.rules !== rh) { await notify.putRules(companyId, snapshot.rules); next.rules = rh; put++; }
  return { sent: next, put };
}

// ---- アプリが頼んだ書き込みを反映する ----

// 下書き（アプリの RuleDraft）→ ファイルの全文。形が合わなければ RuleFormatError
export function ruleContentOf(path, draft) {
  const meta = { title: draft.title, kind: draft.kind, agents: draft.agents ?? [], sources: draft.sources ?? [], timing: draft.timing, note: draft.note ?? '' };
  if (Array.isArray(draft.routes)) meta.routes = draft.routes.map(r => ({ channel: r.channel, agent: r.agent }));
  return formatRule({ meta, body: String(draft.body ?? '') }, path);
}

// 定期実行の下書き → PATCH /routines/:id の欄（間隔と時間帯は trigger の欄なので scheduleOfDraft で別に渡す）
export const routinePatchOf = draft => ({
  title: draft.title, description: draft.body ?? '', assigneeAgentId: draft.agentId || null, status: draft.status === 'paused' ? 'paused' : 'active',
  concurrencyPolicy: draft.concurrency, catchUpPolicy: draft.catchUp,
});
// 下書きの間隔と時間帯 → 時刻の trigger の欄。cron が空なら trigger に触らない
export const scheduleOfDraft = draft => (typeof draft.cron === 'string' && draft.cron.trim() ? { cronExpression: draft.cron.trim(), timezone: draft.timezone || 'UTC' } : null);
// 下書きの sources（定期実行は記録だけに持つ）。形が合わなければ null（bad-rule）
export const MAX_ROUTINE_SOURCES = 20;
export function routineSourcesOf(draft) {
  const s = draft.sources ?? [];
  if (!Array.isArray(s) || s.length > MAX_ROUTINE_SOURCES || !s.every(x => typeof x === 'string' && x.trim() && x.length <= 60 && !/[\r\n]/.test(x))) return null;
  return [...new Set(s.map(x => x.trim()))];
}

// 1 件を反映する。返り値は通知 API へ返す結果 { ok, reason? }。null は「今は反映できないので次の回にもう一度」（lock が取れない等）
// どの反映も、同じ書き込みを 2 回目に反映しようとした時（反映した後・結果を覚える前に落ちた時）に「反映済み」と分かる:
//   判断のルール: 今の中身と記録の承認が下書きの中身と同じ / 定期実行の保存: 記録の件の requestId が同じで実物が承認と同じ /
//   定期実行を作る: createRoutine が requestId で作った routine を探す / 今すぐ動かす: 2 回目は本体が 409 か 2 回動く（下の「保証しないこと」）
export async function applyRequest(req, { rules, store, companyId, agentIds = [], now = Date.now() }) {
  if (Date.parse(req.requestedAt) + REQUEST_TTL_MS < now) return { ok: false, reason: 'expired' };
  const ctx = { client: rules, store, companyId, now, agentIds };
  if (req.ruleType === 'rule' && (req.kind === 'save' || req.kind === 'create')) {
    const sp = splitRulePath(req.ruleId);
    if (!sp || !req.draft) return { ok: false, reason: 'bad-rule' };
    if (req.draft.kind !== sp.kind) return { ok: false, reason: 'bad-rule' }; // 分類（置き場の folder）は作った後に変えない
    let content;
    try { content = ruleContentOf(req.ruleId, req.draft); } catch (e) { if (e instanceof RuleFormatError) return { ok: false, reason: 'bad-rule' }; throw e; }
    if (await alreadySavedRule({ rules, store, companyId }, req.ruleId, content)) return { ok: true };
    // 作る時は「まだ無い」（hash null）を照らす（同じ名前のファイルが先にできていたら断る）
    const r = await saveRule(ctx, { path: req.ruleId, content, expectedHash: req.kind === 'create' ? null : (req.expectedHash ?? '') });
    if (r.ok) return { ok: true };
    if (r.code === 'busy') return null;
    return { ok: false, reason: r.code === 'conflict' ? 'conflict' : r.code === 'bad-format' ? 'bad-rule' : r.code };
  }
  if (req.ruleType === 'routine' && req.kind === 'save') {
    if (!req.draft || !req.baseRevisionId) return { ok: false, reason: 'bad-rule' };
    const sources = routineSourcesOf(req.draft);
    if (!sources) return { ok: false, reason: 'bad-rule' };
    const record = await store.get('record');
    const entry = record?.routines?.[req.ruleId];
    if (!entry) return { ok: false, reason: 'routine-not-found' }; // 業務ルールに入れた routine だけ（写しに出る物と同じ）
    if (entry.requestId === req.id) { // 前の回に反映した後で落ちた
      const actual = await rules.routine(req.ruleId).catch(() => null);
      if (actual && routineHash(actual) === entry.approvedHash) return { ok: true };
    }
    const r = await saveRoutine(ctx, { routineId: req.ruleId, patch: routinePatchOf(req.draft), baseRevisionId: req.baseRevisionId, schedule: scheduleOfDraft(req.draft), sources, requestId: req.id });
    if (r.ok) return { ok: true };
    if (r.code === 'busy') return null;
    return { ok: false, reason: r.code === 'conflict' ? 'conflict' : r.code };
  }
  if (req.ruleType === 'routine' && req.kind === 'create') {
    if (!req.draft || !String(req.draft.title ?? '').trim()) return { ok: false, reason: 'bad-rule' };
    const sources = routineSourcesOf(req.draft);
    if (!sources) return { ok: false, reason: 'bad-rule' };
    const r = await createRoutine(ctx, { body: { ...routinePatchOf(req.draft), priority: 'medium' }, schedule: scheduleOfDraft(req.draft), sources, requestId: req.id });
    if (r.ok) return { ok: true };
    if (r.code === 'busy') return null;
    return { ok: false, reason: r.code };
  }
  if (req.ruleType === 'routine' && req.kind === 'run') {
    const record = await store.get('record');
    if (!record?.routines?.[req.ruleId]) return { ok: false, reason: 'routine-not-found' }; // 業務ルールでない routine はアプリから動かさない
    try { await rules.runRoutine(req.ruleId); return { ok: true }; } catch (e) {
      if (e.status === 409) return { ok: false, reason: 'run-already-active' };
      if (e.status === 404) return { ok: false, reason: 'routine-not-found' };
      throw e;
    }
  }
  return { ok: false, reason: 'unsupported' };
}

// 判断のルールが下書きの中身で保存済みか（本体の中身と記録の承認の両方が同じ）
async function alreadySavedRule({ rules, store, companyId }, path, content) {
  const record = await store.get('record');
  if (!record) return false;
  const h = sha256(content);
  if (record.files?.[path]?.approvedHash !== h) return false;
  try { return sha256((await rules.readFile(companyId, record.skillId, path))?.content ?? null) === h; } catch (e) { if (e.status === 404) return false; throw e; }
}

// 反映した結果の覚え（記録の appResults = { [書き込みの id]: { at, ok, reason? } }）。報告が落ちた時、次の回は反映せずに報告だけを送り直す
export const RESULT_KEEP_MS = 2 * REQUEST_TTL_MS;
const pruneResults = (m, now) => Object.fromEntries(Object.entries(m ?? {}).filter(([, v]) => v && now - v.at <= RESULT_KEEP_MS));

// その会社の未反映の書き込みを古い順に反映し、結果を記録に覚える（報告はしない・reportResults が送る）。1 件の失敗はほかを止めない
// 返り値: { done, retry, failed, reports: [{ id, result }] }（failed は本体・記録の失敗で、次の回にもう一度取る）
export async function applyPending({ notify, rules, store, companyId, agentIds = [], now = Date.now(), log = () => {} }) {
  const out = { done: 0, retry: 0, failed: 0, reports: [] };
  for (const req of (await notify.pendingRuleRequests()).filter(r => r && r.companyId === companyId)) {
    const memo = (await store.get('record'))?.appResults?.[req.id];
    if (memo) { out.reports.push({ id: req.id, result: memo.reason ? { ok: memo.ok, reason: memo.reason } : { ok: memo.ok } }); continue; } // 反映済み: 報告だけ
    let result;
    try { result = await applyRequest(req, { rules, store, companyId, agentIds, now }); }
    catch (e) {
      // lock の 409（acquireLock の set が照合・人の保存と重なった）は lock が取れない回と同じ: 失敗にせず次の回にもう一度
      if (e?.code === 'record-conflict' && e.key === 'lock') { out.retry++; continue; }
      out.failed++; log(`mobile rules: apply failed (${req.kind} ${req.ruleType}): ${e.code || e.status || 'error'}`); continue; }
    if (result === null) { out.retry++; continue; }
    try { await patchRecord(store, r => { r.appResults = pruneResults(r.appResults, now); r.appResults[req.id] = { at: now, ...result }; return r; }); }
    catch (e) { log(`mobile rules: result not kept: ${e.code || e.status || 'error'}`); } // 覚えられなくても報告は送る（次の回の重ねは反映済みの照らしで止まる）
    out.done++;
    out.reports.push({ id: req.id, result });
  }
  return out;
}

// 結果を通知 API へ送る。返り値: { reported, failed }（落ちた物は記録に覚えてあるので、次の回に送り直す）
export async function reportResults({ notify, reports, log = () => {} }) {
  const out = { reported: 0, failed: 0 };
  for (const { id, result } of reports) {
    try { await notify.reportRuleRequest(id, result); out.reported++; }
    catch (e) { out.failed++; log(`mobile rules: report failed: ${e.status || 'error'}`); }
  }
  return out;
}

// 1 回: 書き込みを先に反映 → 写しを作って送る → 結果を報告する（報告で一覧の重ねが外れる時には、反映した中身の写しが届いている）
// 写しを作れない・送れない回は報告もしない（結果は記録に覚えてあり、次の回に写しを送ってから報告する）。その時は失敗を投げる
export async function syncRules({ notify, rules, store, companyId, agentIds = [], sent = {}, cache = null, now = Date.now(), log = () => {} }) {
  const applied = await applyPending({ notify, rules, store, companyId, agentIds, now, log });
  const snapshot = await buildSnapshot({ rules, store, companyId, cache });
  const pushed = await pushSnapshot({ notify, companyId, snapshot, sent });
  const reported = await reportResults({ notify, reports: applied.reports, log });
  const { reports, ...counts } = applied;
  return { applied: counts, reported, put: pushed.put, sent: pushed.sent, cache: snapshot.cache, items: snapshot.rules.items.length };
}
