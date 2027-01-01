// 照らして戻す（設計 4 節）。正しい中身は人が承認した版だけで、実物をその記録と照らし、違えば戻して鳴らす。
// 範囲: docs/review/2026-11-28-business-rules-core-scope.md（開発元の記録）。
//
// 記録（会社ごと・plugin の state に置く想定。ここでは store.get/set の口だけを使う）:
//   { skillId,
//     files:    { [path]: { approvedHash, deployedHash, content } }  content が null は「人が消した」
//     agents:   { [agentId]: { approvedHash, deployedHash } }        AGENTS.md の目印の間（目印を含む）の hash
//     routines: { [routineId]: { approvedHash, deployedHash, fields, approvedRevisionId } }
//     routinesSeen: [routineId]                                     業務ルールに入れていない、知っている routine
//     reverts:  { [item key]: 続けて戻した回数 }
//     brokenMarks: { [agentId]: 鳴らした時の指示書の hash }
//     marks:    { versions: [{ id: skill の版の id, path }], routineRevisions: [routine の revision の id] }   照合が戻した印 }
// approvedHash は人が承認した中身（人の保存だけが変える）。deployedHash は照合が実物で確かめた・配り終えた中身（照合だけが変える）。
// 判定（物ごと）: 実物 == approved → 合う / 実物 == deployed（≠ approved）→ 未配布（黙って写す）/ それ以外 → 承認の無い変更（戻して鳴らす）。
// revision の id は比べない（restore は新しい id を作るため）。中身の hash で比べるので、戻した次の回は「合う」になる。
// 記録は 1 件ずつ書く: 書く直前に store から最新を読み、その 1 件の結果だけを足して書く（照合と人の保存が重なっても、ほかの物の結果を消さない）。
import { randomUUID } from 'node:crypto';
import { sha256, isRulePath, parseRule } from './rule-file.mjs';
import { rulesBlock, extractRulesSection, upsertRules, RULES_SKILL_KEY } from './agents-md.mjs';
import { isAiAgent } from '../case-format.mjs';
import { inventoryPaths } from './client.mjs';

export const LOCK_MS = 2 * 60_000; // 期限を過ぎた lock は外して進む（保存が途中で落ちても照合を止めない）
export const HEARTBEAT_LIMIT_MS = 45 * 60_000;
export const MAX_REVERTS = 2; // 同じ物を 2 回続けて戻したら、3 回目は戻さずに止めて人に鳴らす

// routine のうち比べる欄（モックの項目に当たる欄）。id・latestRevisionId・次の時刻など本体が自分で動かす欄は入れない。
// どの欄を比べるかは、動かす所の実物で確かめて決め直す（範囲の文書の前提）
export const ROUTINE_FIELDS = Object.freeze(['title', 'description', 'assigneeAgentId', 'priority', 'status', 'concurrencyPolicy', 'catchUpPolicy', 'variables']);
export const TRIGGER_FIELDS = Object.freeze(['kind', 'label', 'enabled', 'cronExpression', 'timezone']);

const stable = v => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
// routine の詳細（GET /routines/:id）か revision の snapshot（{ routine, triggers }）から、比べる中身
export function routineContent(x) {
  const r = x?.routine ?? x ?? {};
  const triggers = (x?.triggers ?? r.triggers ?? []).filter(t => !t.archived).map(t => Object.fromEntries(TRIGGER_FIELDS.map(k => [k, t[k] ?? null])));
  triggers.sort((a, b) => (stable(a) < stable(b) ? -1 : 1));
  return { ...Object.fromEntries(ROUTINE_FIELDS.map(k => [k, r[k] ?? null])), triggers };
}
export const routineHash = x => sha256(stable(routineContent(x)));

export const emptyRecord = (skillId, routinesSeen = []) => ({ skillId, files: {}, agents: {}, routines: {}, routinesSeen: [...routinesSeen], reverts: {}, brokenMarks: {}, marks: { versions: [], routineRevisions: [] } });
const clone = r => JSON.parse(JSON.stringify(r));
export const itemKey = (kind, key) => `${kind}:${key}`;
const tableOf = (record, kind) => (kind === 'file' ? record.files : kind === 'agents' ? record.agents : record.routines);

// 記録の 1 件を書く: 最新を読み、mutate（その 1 件だけを変える純関数）をかけて書く
export async function patchRecord(store, mutate) {
  const latest = await store.get('record');
  if (!latest) return null;
  const next = mutate(clone(latest)) ?? latest;
  await store.set('record', next);
  return next;
}

// 記録の中の、形の合うルール（AGENTS.md に写す元）
export function recordRules(record) {
  const out = [];
  for (const [path, e] of Object.entries(record.files)) {
    if (!isRulePath(path) || e.content == null) continue;
    try { out.push({ path, ...parseRule(e.content, path) }); } catch { /* 記録に入る時に確かめている */ }
  }
  return out;
}

// 担当ごとの AGENTS.md の節の承認の hash を、記録のルールから作り直す（approvedHash だけを変える）。純関数
export function refreshAgentTargets(record, agentIds, lang = 'ja') {
  const next = clone(record), rules = recordRules(next);
  for (const id of agentIds) {
    const approvedHash = sha256(rulesBlock(rules, id, lang));
    if (!next.agents[id]) next.agents[id] = { approvedHash, deployedHash: null }; // 初めての担当: 節が無い（null）時は未配布
    else next.agents[id].approvedHash = approvedHash;
  }
  return next;
}

// 1 つの物の判定。entry: { approvedHash, deployedHash }、actual: 実物の hash（無ければ null）
export function verdictOf(entry, actual) {
  if (actual === (entry.approvedHash ?? null)) return 'match';
  if (actual === (entry.deployedHash ?? null)) return 'undistributed';
  return 'unapproved';
}

// 目印が片方だけ・2 組以上・順が逆（upsertSection が触らない形）
const brokenMarks = text => text != null && extractRulesSection(text) == null && upsertRules(text, RULES_SKILL_KEY) == null;

// 照合の計画（純関数）。actual: { files, agents, routines, unreadable }
//   files: { [path]: content } か null（skill が読めなかった）、agents: { [agentId]: AGENTS.md の全文 } か null、routines: { [id]: 詳細 } か null（一覧が読めなかった）
//   unreadable: 読めなかった物の item key の Set（その回は判定しない）
// 返り値: [{ kind, key, verdict, action, notify, observed, target }]
//   action: none・copy（黙って写す）・revert（戻して鳴らす）・move-out（dir の外へ移して鳴らす）・notify（鳴らすだけ）・halt（戻さずに止めて鳴らす）・broken（目印が壊れている）
export function planReconcile(record, actual) {
  const items = [], skip = new Set(actual.unreadable || []);
  const decide = (kind, key, verdict, observed) => {
    const target = tableOf(record, kind)[key]?.approvedHash ?? null;
    const base = { kind, key, verdict, observed, target };
    if (verdict === 'match') return { ...base, action: 'none', notify: false };
    if (verdict === 'undistributed') return { ...base, action: 'copy', notify: false };
    const n = record.reverts[itemKey(kind, key)] || 0;
    if (n >= MAX_REVERTS) return { ...base, verdict: 'stopped', action: 'halt', notify: n === MAX_REVERTS }; // 止めた知らせは 1 回だけ
    return { ...base, action: verdict === 'unrecorded-file' ? 'move-out' : 'revert', notify: true };
  };
  if (actual.files) {
    for (const [path, e] of Object.entries(record.files)) {
      if (skip.has(itemKey('file', path))) continue;
      const h = sha256(actual.files[path] ?? null);
      items.push(decide('file', path, verdictOf(e, h), h));
    }
    for (const path of Object.keys(actual.files)) if (!record.files[path]) items.push(decide('file', path, 'unrecorded-file', sha256(actual.files[path])));
  }
  if (actual.agents) {
    for (const [id, text] of Object.entries(actual.agents)) {
      const e = record.agents[id];
      if (!e || text == null || skip.has(itemKey('agents', id))) continue; // 指示書の無い担当は照らさない（作らない）
      if (brokenMarks(text)) { const h = sha256(text); items.push({ kind: 'agents', key: id, verdict: 'broken-marks', action: 'broken', notify: record.brokenMarks?.[id] !== h, observed: h, target: e.approvedHash }); continue; }
      const h = sha256(extractRulesSection(text));
      items.push(decide('agents', id, verdictOf(e, h), h));
    }
  }
  if (actual.routines) {
    const routines = actual.routines;
    for (const [id, e] of Object.entries(record.routines)) {
      if (skip.has(itemKey('routine', id))) continue;
      const h = routines[id] ? routineHash(routines[id]) : null;
      items.push(decide('routine', id, verdictOf(e, h), h));
    }
    const seen = new Set(record.routinesSeen);
    for (const id of Object.keys(routines)) if (!record.routines[id] && !seen.has(id)) items.push({ kind: 'routine', key: id, verdict: 'unrecorded-routine', action: 'notify', notify: true, observed: null, target: null });
  }
  return items;
}

// 1 つの物の結果を記録に入れる（純関数・その 1 件の欄だけを変える）。
// ok: 書けたか、wrote: 照合が実物に書いた中身の hash、mark: 照合が戻した版・revision の id、revisionId: routine の承認の中身の版
export function applyOutcome(record, item, { ok = true, wrote = null, mark = null, revisionId = null } = {}) {
  const next = clone(record), k = itemKey(item.kind, item.key), e = tableOf(next, item.kind)[item.key];
  if (!ok) return next;
  if (item.action === 'none') { delete next.reverts[k]; if (e) e.deployedHash = item.observed; }
  else if (item.action === 'copy') { delete next.reverts[k]; if (e) e.deployedHash = wrote; }
  else if (item.action === 'revert') { next.reverts[k] = (next.reverts[k] || 0) + 1; if (e) e.deployedHash = wrote; }
  else if (item.action === 'move-out') next.reverts[k] = (next.reverts[k] || 0) + 1;
  else if (item.action === 'halt') next.reverts[k] = MAX_REVERTS + 1;
  else if (item.action === 'notify') { if (!next.routinesSeen.includes(item.key)) next.routinesSeen.push(item.key); }
  else if (item.action === 'broken') { next.brokenMarks = next.brokenMarks || {}; next.brokenMarks[item.key] = item.observed; }
  if (item.kind === 'agents' && item.action !== 'broken' && next.brokenMarks) delete next.brokenMarks[item.key];
  if (item.kind === 'routine' && e && revisionId) e.approvedRevisionId = revisionId;
  if (mark) { if (item.kind === 'routine') next.marks.routineRevisions.push(mark); else next.marks.versions.push({ id: mark, path: item.key }); }
  return next;
}

// lock（会社ごと）。期限 2 分。持ち主は呼ぶたびに一意（newOwner）で、持ち主しか外せない
export const newOwner = kind => `${kind}:${randomUUID()}`;
export async function acquireLock(store, owner, now) {
  const cur = await store.get('lock');
  if (cur && cur.owner !== owner && cur.until > now) return false;
  await store.set('lock', { owner, until: now + LOCK_MS });
  return true;
}
export async function releaseLock(store, owner) { const cur = await store.get('lock'); if (cur?.owner === owner) await store.set('lock', null); }

// 照合の見張り: 最後に回った時刻から 45 分を超えたら鳴らす
export const heartbeatAlarm = (lastAt, now) => lastAt == null || now - lastAt > HEARTBEAT_LIMIT_MS;

const readOr404 = async fn => { try { return await fn(); } catch (e) { if (e.status === 404) return null; throw e; } };

// 人の保存（画面・iPhone・秘書の案の承認）。名義は client の headers（その人の cookie か中継）。
// 順番: 形を確かめる → lock → 開いた時の hash と今の中身を照らす → 記録（approvedHash だけ）を先に書く → PATCH。
// PATCH が落ちても記録は残り、照合が「未配布」として写す（人の直しを戻さない）。deployedHash は変えない（新しい物だけ、今見た中身を入れる）
export async function saveRule(ctx, { path, content, expectedHash, restoredFrom = null }) {
  const { client, store, companyId, now = Date.now(), agentIds = [], lang = 'ja' } = ctx;
  if (!isRulePath(path)) return { ok: false, code: 'bad-path' };
  if (content != null) { try { parseRule(content, path); } catch (e) { return { ok: false, code: 'bad-format', detail: e.code }; } }
  const owner = newOwner('save');
  if (!(await acquireLock(store, owner, now))) return { ok: false, code: 'busy' };
  try {
    const record = await store.get('record');
    if (!record) return { ok: false, code: 'no-record' };
    const cur = await readOr404(() => client.readFile(companyId, record.skillId, path));
    if (sha256(cur?.content ?? null) !== (expectedHash ?? null)) return { ok: false, code: 'conflict' }; // ほかの人が直しました
    await patchRecord(store, r => {
      const old = r.files[path];
      r.files[path] = { approvedHash: sha256(content ?? null), deployedHash: old ? old.deployedHash : sha256(cur?.content ?? null), content: content ?? null };
      delete r.reverts[itemKey('file', path)];
      return refreshAgentTargets(r, agentIds, lang);
    }); // 記録が先
    try {
      if (content == null) { if (cur) await client.deleteFile(companyId, record.skillId, path); }
      else await client.writeFile(companyId, record.skillId, path, content);
    } catch (e) { return { ok: true, pending: true, code: 'write-failed', status: e.status, restoredFrom }; } // 照合が写す
    return { ok: true, pending: false, restoredFrom };
  } finally { await releaseLock(store, owner); }
}

// 時刻の trigger（archived でない最初の schedule）
const scheduleTrigger = detail => (detail?.triggers ?? []).find(t => t && t.kind === 'schedule' && !t.archived) ?? null;
// schedule（{ cronExpression, timezone }）を当てた後の trigger の列。変わらなければ null
function triggersWith(detail, schedule) {
  if (!schedule) return null;
  const cur = scheduleTrigger(detail), list = detail?.triggers ?? [];
  if (cur && cur.cronExpression === schedule.cronExpression && cur.timezone === schedule.timezone) return null;
  if (cur) return list.map(t => (t === cur ? { ...t, cronExpression: schedule.cronExpression, timezone: schedule.timezone } : t));
  return [...list, { kind: 'schedule', label: null, enabled: true, cronExpression: schedule.cronExpression, timezone: schedule.timezone }];
}
// 時刻の trigger を書く（ある時は直す・無い時は足す）
async function writeSchedule(client, routineId, detail, schedule) {
  const cur = scheduleTrigger(detail);
  if (cur) await client.updateTrigger(cur.id, { cronExpression: schedule.cronExpression, timezone: schedule.timezone });
  else await client.createTrigger(routineId, { kind: 'schedule', label: null, enabled: true, cronExpression: schedule.cronExpression, timezone: schedule.timezone });
}

// 人が定期実行を直す。本体の baseRevisionId の照合で同時の直しを断る（409 ならこの routine の記録だけを元に戻す）
// schedule（{ cronExpression, timezone }・省略可）は時刻の trigger。承認の hash に trigger も入れ、routine の PATCH の後に trigger の口で書く
// sources（省略可）は本体の routine に欄が無いので記録の中だけに持つ（照合は比べない・アプリの一覧に出す）。省略した時は今の記録のまま
// requestId（省略可）はアプリの書き込みの id。記録の件に残し、同じ書き込みをもう一度反映しようとした時に「反映済み」と分かるようにする
// PATCH か trigger の書き込みが落ちた時は ok:false を返し、記録は本体を読み直した実物に揃える（照合は trigger を書けないので、
// 書けなかった分を承認に残すと「承認の無い変更」と revision-mismatch が鳴り続ける）。読み直した実物が承認の中身と同じなら書けていたので ok:true
export async function saveRoutine(ctx, { routineId, patch, baseRevisionId, schedule = null, sources = undefined, requestId = null }) {
  const { client, store, now = Date.now() } = ctx;
  const owner = newOwner('save');
  if (!(await acquireLock(store, owner, now))) return { ok: false, code: 'busy' };
  try {
    const record = await store.get('record');
    if (!record) return { ok: false, code: 'no-record' };
    const curDetail = await client.routine(routineId);
    const fields = { ...Object.fromEntries(ROUTINE_FIELDS.map(k => [k, curDetail[k] ?? null])), ...patch };
    const nextTriggers = triggersWith(curDetail, schedule);
    const approvedHash = routineHash({ ...curDetail, ...fields, ...(nextTriggers ? { triggers: nextTriggers } : {}) });
    const prevEntry = record.routines[routineId] ?? null, wasSeen = record.routinesSeen.includes(routineId);
    await patchRecord(store, r => {
      const old = r.routines[routineId];
      r.routines[routineId] = entryWith(old, { approvedHash, deployedHash: old ? old.deployedHash : routineHash(curDetail), fields, approvedRevisionId: old?.approvedRevisionId ?? null }, { sources, requestId });
      r.routinesSeen = r.routinesSeen.filter(x => x !== routineId);
      delete r.reverts[itemKey('routine', routineId)];
      return r;
    }); // 記録が先
    const restore = () => patchRecord(store, r => { if (prevEntry) r.routines[routineId] = prevEntry; else delete r.routines[routineId]; if (wasSeen && !r.routinesSeen.includes(routineId)) r.routinesSeen.push(routineId); return r; });
    // 書けなかった時: 実物を読み直して記録をそれに揃える（読めなければ前の記録に戻す）
    const settle = async (code, status) => {
      let actual = null;
      try { actual = await client.routine(routineId); } catch { /* 下で前の記録に戻す */ }
      if (!actual) { await restore(); return { ok: false, code, status }; }
      const h = routineHash(actual);
      await patchRecord(store, r => {
        const old = r.routines[routineId];
        if (old?.approvedHash !== approvedHash) return r; // その間に別の保存が入った
        if (h === approvedHash) { r.routines[routineId] = { ...old, deployedHash: h, approvedRevisionId: actual.latestRevisionId ?? old.approvedRevisionId ?? null }; return r; }
        // 書けなかった（実物 ≠ 承認）: この書き込みの requestId は残さない（残すと次の回の「反映済み」の照らしが、書けなかった物を反映済みと誤りうる）
        const e = entryWith(prevEntry, { approvedHash: h, deployedHash: h, fields: Object.fromEntries(ROUTINE_FIELDS.map(k => [k, actual[k] ?? null])), approvedRevisionId: actual.latestRevisionId ?? null });
        if (requestId && e.requestId === requestId) delete e.requestId;
        r.routines[routineId] = e;
        return r;
      });
      return h === approvedHash ? { ok: true, pending: false, revisionId: actual.latestRevisionId ?? null } : { ok: false, code, status };
    };
    let updated;
    try { updated = await client.updateRoutine(routineId, patch, baseRevisionId); }
    catch (e) {
      if (e.code === 'conflict') { await restore(); return { ok: false, code: 'conflict', currentRevisionId: e.currentRevisionId }; }
      return settle('write-failed', e.status);
    }
    let latest = updated?.latestRevisionId ?? null;
    if (nextTriggers) {
      try { await writeSchedule(client, routineId, curDetail, schedule); } catch (e) { return settle('trigger-write-failed', e.status); }
      try { latest = (await client.routine(routineId))?.latestRevisionId ?? latest; } catch { /* 版の id は次の照合で揃う */ } // trigger の変更で版が進む時のため読み直す
    }
    // 承認の中身の版 = 人の直しでできた版
    if (latest) await patchRecord(store, r => { if (r.routines[routineId]?.approvedHash === approvedHash) r.routines[routineId].approvedRevisionId = latest; return r; });
    return { ok: true, pending: false, revisionId: latest };
  } finally { await releaseLock(store, owner); }
}

// 記録の routine の 1 件を作る（sources・requestId は渡された時だけ入れ替え、ほかは前の件から持ち越す）
function entryWith(old, base, { sources, requestId } = {}) {
  const e = { ...base };
  const src = sources !== undefined ? sources : old?.sources;
  if (Array.isArray(src)) e.sources = [...src];
  const rid = requestId ?? old?.requestId ?? null;
  if (rid) e.requestId = rid;
  return e;
}

export const PENDING_CREATE_KEEP_MS = 48 * 3600_000;
const prunePendingCreates = (m, now) => Object.fromEntries(Object.entries(m ?? {}).filter(([, v]) => v && now - v.at <= PENDING_CREATE_KEEP_MS));
const listOf = j => (Array.isArray(j) ? j : j?.items || []);

// 人が定期実行を作る（iPhone・画面）。作った routine を承認済みとして記録に入れる（照合が「知らない routine」として鳴らさない）。
// body は本体の POST /companies/:cid/routines の欄、schedule は時刻の trigger（省略可）、sources は記録だけに持つ欄（省略可）。
// requestId（アプリの書き込みの id）を渡すと、同じ書き込みでもう一度作らない:
//   - 作る前に記録の pendingCreates に印を書き、作った直後（trigger・読み直しの前）に作った id を記録に入れる
//   - 次の回: 記録にその requestId の routine があれば作らずに続きから（trigger を足す・読み直す）。印だけ残っていれば
//     （作った後・id を記録する前に落ちた）、記録に無い同じ題の routine を 1 つだけ見つけた時にそれを使う
// trigger が書けなかった時は、作った routine を消さずに「時刻なし」（trigger の無い実物）を承認済みとして記録し、ok:false trigger-write-failed を返す。
//   理由: 本体の routine を消す口は確かめていない・消すのは戻せない。時刻の無い routine は自分では動かず、一覧に時刻なし（cron が空）で出るので人が直せる
export async function createRoutine(ctx, { body, schedule = null, sources = undefined, requestId = null }) {
  const { client, store, companyId, now = Date.now() } = ctx;
  const owner = newOwner('save');
  if (!(await acquireLock(store, owner, now))) return { ok: false, code: 'busy' };
  try {
    const record = await store.get('record');
    if (!record) return { ok: false, code: 'no-record' };
    let routineId = requestId ? Object.entries(record.routines).find(([, e]) => e?.requestId === requestId)?.[0] ?? null : null;
    let created = null;
    const pending = requestId ? record.pendingCreates?.[requestId] : null;
    if (!routineId && pending) {
      // 印を書いた時に知っていた routine（seenBefore）だけを外す。今の routinesSeen では外さない:
      // 落ちた回と次の回の間に照合が回ると、作った routine は「知らない routine」として routinesSeen に入っている（外すともう一度作って重複する）
      const known = new Set([...Object.keys(record.routines), ...(Array.isArray(pending.seenBefore) ? pending.seenBefore : [])]);
      const orphans = listOf(await client.routines(companyId)).filter(r => r && !known.has(r.id) && r.title === body.title);
      if (orphans.length === 1) routineId = orphans[0].id;
    }
    if (!routineId) {
      if (requestId) await patchRecord(store, r => { r.pendingCreates = prunePendingCreates(r.pendingCreates, now); r.pendingCreates[requestId] = { at: now, title: body.title ?? '', seenBefore: [...r.routinesSeen] }; return r; });
      created = await client.createRoutine(companyId, body);
      routineId = created?.id ?? created?.routine?.id;
      if (!routineId) return { ok: false, code: 'create-failed' };
    }
    // 作った id を先に記録（読み直しが落ちても、次の回にもう一度作らない・知らない routine として鳴らさない）
    const firstHash = created && created.title !== undefined ? routineHash(created) : null;
    await patchRecord(store, r => {
      if (!r.routines[routineId]) r.routines[routineId] = entryWith(null, { approvedHash: firstHash, deployedHash: firstHash, fields: {}, approvedRevisionId: created?.latestRevisionId ?? null }, { sources, requestId });
      r.routinesSeen = r.routinesSeen.filter(x => x !== routineId);
      if (requestId && r.pendingCreates) delete r.pendingCreates[requestId];
      return r;
    });
    let code = null;
    if (schedule) {
      let cur = null;
      try { cur = created ? { triggers: [] } : await client.routine(routineId); } catch { cur = null; }
      const t = scheduleTrigger(cur);
      if (!t || t.cronExpression !== schedule.cronExpression || t.timezone !== schedule.timezone) {
        try { await writeSchedule(client, routineId, cur ?? { triggers: [] }, schedule); } catch { code = 'trigger-write-failed'; }
      }
    }
    const detail = await client.routine(routineId);
    const h = routineHash(detail);
    await patchRecord(store, r => {
      r.routines[routineId] = entryWith(r.routines[routineId], { approvedHash: h, deployedHash: h, fields: Object.fromEntries(ROUTINE_FIELDS.map(k => [k, detail[k] ?? null])), approvedRevisionId: detail.latestRevisionId ?? null }, { sources, requestId });
      if (code) r.routines[routineId].noSchedule = true; // 時刻を書けなかった（一覧には時刻なしで出る）
      return r;
    });
    return code ? { ok: false, code, routineId } : { ok: true, routineId, revisionId: detail.latestRevisionId ?? null };
  } finally { await releaseLock(store, owner); }
}

// 会社の業務ルールの skill を探す（無ければ作る）。本体の一覧は配列か { items }
export async function ensureRulesSkill(client, companyId, { name = 'Business rules', description = null, markdown } = {}) {
  const j = await client.skills(companyId), list = Array.isArray(j) ? j : j?.items || [];
  const hit = list.find(s => s.slug === RULES_SKILL_KEY || s.key === RULES_SKILL_KEY || String(s.key || '').endsWith(`/${RULES_SKILL_KEY}`));
  if (hit) return { skill: hit, created: false };
  const md = markdown ?? `---\nname: ${name}\ndescription: Company business rules. One rule per file under rules/<kind>/<name>.md.\n---\n\n# ${name}\n\nRules live under rules/. Edit them from the office screen; direct edits are reverted.\n`;
  return { skill: await client.createSkill(companyId, { name, slug: RULES_SKILL_KEY, description, markdown: md }), created: true };
}

// 記録を初めて作る（会社に部品を入れた人の操作から呼ぶ）。今の skill のファイルを承認済みとし、今ある routine は「知っている」に入れる（業務ルールには入れない）
export async function initRecord(client, companyId, skillId) {
  const rec = emptyRecord(skillId);
  const skill = await client.skill(companyId, skillId);
  for (const p of inventoryPaths(skill)) { const c = (await client.readFile(companyId, skillId, p))?.content ?? ''; const h = sha256(c); rec.files[p] = { approvedHash: h, deployedHash: h, content: c }; }
  const j = await client.routines(companyId);
  rec.routinesSeen = (Array.isArray(j) ? j : j?.items || []).map(r => r.id);
  return rec;
}

const list = j => (Array.isArray(j) ? j : j?.items || []);

// 照合の 1 回（AI なし）。client は機械の鍵の口（戻す時だけ書く）、pc は担当と指示書の口（launcher/lib/paperclip.mjs と同じ形）。
// notify(event) は全社の通知の経路に渡す。event: { type: reverted・moved-out・stopped・new-routine・broken-marks・failed, kind, key, before, code }
// 読めなかった物はその回の計画から外し、失敗を鳴らすだけにする（戻さない）
export async function runReconcile(ctx) {
  const { client, pc, store, companyId, now = Date.now(), lang = 'ja', notify = async () => {}, beforeWrite = async () => {} } = ctx;
  const owner = newOwner('reconcile');
  if (!(await acquireLock(store, owner, now))) return { skipped: 'locked' };
  const out = { match: 0, copied: 0, reverted: 0, movedOut: 0, stopped: 0, newRoutines: 0, broken: 0, failed: 0, skipped: 0 };
  const fail = async (kind, key, e, code = null) => { out.failed++; await notify({ type: 'failed', kind, key, code: code ?? e?.code ?? null, status: e?.status ?? null, message: String(e?.message || e || code) }); };
  try {
    const record0 = await store.get('record');
    if (!record0) return { skipped: 'no-record' };
    const skillId = record0.skillId;
    // 実物を読む（1 件ずつ。読めなかった物は unreadable に入れて判定しない）
    const actual = { files: null, agents: null, routines: null, unreadable: new Set() };
    try {
      const skill = await client.skill(companyId, skillId);
      actual.files = {};
      for (const p of inventoryPaths(skill)) {
        try { actual.files[p] = (await client.readFile(companyId, skillId, p))?.content ?? ''; }
        catch (e) { actual.unreadable.add(itemKey('file', p)); await fail('file', p, e); }
      }
    } catch (e) { await fail('skill', skillId, e); }
    let agentIds = [];
    try {
      const agents = list(await pc.agents(companyId)).filter(isAiAgent);
      agentIds = agents.map(a => a.id);
      actual.agents = {};
      for (const id of agentIds) {
        try { actual.agents[id] = (await pc.instructionsFile(id))?.content ?? null; }
        catch (e) { if (e.status === 404) actual.agents[id] = null; else { actual.unreadable.add(itemKey('agents', id)); await fail('agents', id, e); } }
      }
    } catch (e) { await fail('agents', companyId, e); }
    try {
      const rs = list(await client.routines(companyId));
      const map = {};
      for (const r of rs) {
        if (!record0.routines[r.id]) { map[r.id] = r; continue; }
        try { map[r.id] = await client.routine(r.id); }
        catch (e) { actual.unreadable.add(itemKey('routine', r.id)); await fail('routine', r.id, e); }
      }
      actual.routines = map;
    } catch (e) { await fail('routines', companyId, e); }
    const record = await patchRecord(store, r => refreshAgentTargets(r, agentIds, lang));
    if (actual.files) await patchRecord(store, r => { for (const k of Object.keys(r.reverts)) { const p = k.startsWith('file:') ? k.slice(5) : null; if (p && !r.files[p] && !(p in actual.files)) delete r.reverts[k]; } return r; }); // 消えた「記録に無いファイル」の回数は数え直す

    for (const item of planReconcile(record, actual)) {
      if (item.action === 'none') { out.match++; await patchRecord(store, r => applyOutcome(r, item)); continue; }
      if (item.action === 'broken') {
        if (item.notify) await notify({ type: 'broken-marks', kind: 'agents', key: item.key });
        out.broken++; await patchRecord(store, r => applyOutcome(r, item)); continue;
      }
      // 書く前に記録を読み直し、計画の後に人が保存していたら、この回は触らない（人の直しを戻さない）
      await beforeWrite(item);
      const fresh = await store.get('record');
      const fe = tableOf(fresh, item.kind)[item.key];
      if (item.action === 'move-out' ? !!fe : (fe?.approvedHash ?? null) !== item.target) { out.skipped++; continue; }
      let res = { ok: true };
      try {
        if (item.kind === 'file') {
          const before = actual.files[item.key] ?? null;
          if (item.action === 'move-out') {
            await client.deleteFile(companyId, skillId, item.key); // 消せた時だけ退避に足す
            const q = (await store.get('quarantine')) || [], h = sha256(before), hit = q.find(x => x.path === item.key && x.hash === h);
            if (hit) { hit.lastAt = now; hit.count = (hit.count || 1) + 1; } else q.push({ path: item.key, hash: h, content: before, at: now, lastAt: now, count: 1 }); // dir の外（担当に渡らない置き場）
            await store.set('quarantine', q);
          } else if (item.action === 'copy' || item.action === 'revert') {
            if (fe.content == null) { if (before != null) await client.deleteFile(companyId, skillId, item.key); }
            else await client.writeFile(companyId, skillId, item.key, fe.content);
            res = { ok: true, wrote: fe.approvedHash };
            if (item.action === 'revert') res.mark = (await client.skill(companyId, skillId))?.currentVersionId ?? null; // 印は戻した時だけ
          }
          if (item.notify) await notify({ type: item.action === 'halt' ? 'stopped' : item.action === 'move-out' ? 'moved-out' : 'reverted', kind: 'file', key: item.key, before });
        } else if (item.kind === 'agents') {
          const cur = actual.agents[item.key];
          if (item.action === 'copy' || item.action === 'revert') {
            const block = rulesBlock(recordRules(fresh), item.key, lang), nextText = upsertRules(cur, block);
            if (nextText == null) throw Object.assign(new Error('broken-marks'), { code: 'broken-marks' });
            await pc.putInstructionsFile(item.key, nextText, cur);
            res = { ok: true, wrote: sha256(block) };
          }
          if (item.notify) await notify({ type: item.action === 'halt' ? 'stopped' : 'reverted', kind: 'agents', key: item.key, before: extractRulesSection(cur) });
        } else {
          const before = actual.routines[item.key] ? routineContent(actual.routines[item.key]) : null;
          if (item.action === 'copy') {
            const u = await client.updateRoutine(item.key, fe.fields, undefined);
            res = { ok: true, wrote: fe.approvedHash, revisionId: u?.latestRevisionId ?? null };
          } else if (item.action === 'revert') {
            // 戻し先の版の中身が承認の中身と同じかを確かめてから戻す（違えば戻さずに鳴らす）
            const revs = list(await client.routineRevisions(item.key));
            const target = revs.find(x => x.id === fe.approvedRevisionId);
            if (!target || routineHash(target.snapshot) !== fe.approvedHash) { await fail('routine', item.key, null, 'revision-mismatch'); continue; }
            let revisionId;
            try { const r = await client.restoreRoutine(item.key, target.id); revisionId = r?.revision?.id ?? null; }
            catch (err) { if (err.code !== 'conflict') throw err; const u = await client.updateRoutine(item.key, fe.fields, undefined); revisionId = u?.latestRevisionId ?? null; } // 承認の版が今の版（欄だけ違う）
            res = { ok: true, wrote: fe.approvedHash, revisionId, mark: revisionId };
          }
          if (item.notify) await notify({ type: item.action === 'halt' ? 'stopped' : item.action === 'notify' ? 'new-routine' : 'reverted', kind: 'routine', key: item.key, before });
        }
      } catch (err) { await fail(item.kind, item.key, err); continue; }
      await patchRecord(store, r => applyOutcome(r, item, res));
      out[{ copy: 'copied', revert: 'reverted', 'move-out': 'movedOut', halt: 'stopped', notify: 'newRoutines' }[item.action]]++;
    }
    return out;
  } finally {
    await store.set('heartbeat', now); // 回るたびに時刻を残す（失敗した回も）
    await releaseLock(store, owner);
  }
}
