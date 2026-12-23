// 本体の issues.list は offset が二重に適用される版がある。状態ごとに読み、上限では新規と判定しない。
const open = ['backlog','todo','in_progress','in_review','blocked'];
const fields = ['number','threadId','sender'];
const marker = 'mail-case:';
const maxLength = 320;
export const mailLookupSchema = {
  type:'object', additionalProperties:false, required:['agentIds','keys'],
  properties:{
    agentIds:{type:'array',minItems:1,uniqueItems:true,items:{type:'string',minLength:1}},
    keys:{type:'array',minItems:1,uniqueItems:true,items:{type:'string',enum:fields}},
  },
};

function values(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [k,v] of Object.entries(raw)) {
    if (!fields.includes(k) || typeof v !== 'string' || !v.trim() || v.length > maxLength || /[\r\n]/.test(v)) return null;
    if (k === 'sender' && !/^[^@\s]+@[^@\s]+$/.test(v.trim())) return null;
    out[k] = k === 'sender' ? v.trim().toLowerCase() : v;
  }
  return out;
}

const hold = (status = 200) => ({status,body:{result:'hold'}});
function compare(issue, query, settings) {
  const lines = (issue.description ?? '').split(/\r?\n/);
  const line = lines[0].startsWith('期限:') ? lines[1] ?? '' : lines[0];
  if (!line.startsWith(marker)) return 'ignore';
  if (lines.filter(v => v.startsWith(marker)).length !== 1) return 'hold';
  const record = values(JSON.parse(line.slice(marker.length)));
  if (!record || !Object.keys(record).length) return 'hold';
  const common = fields.filter(k => record[k] && query[k]);
  const same = common.filter(k => record[k] === query[k]);
  if (!same.length) return 'ignore';
  if (!settings.agentIds.includes(issue.createdByAgentId) || !same.some(k => k !== 'sender' && settings.keys.includes(k)) || same.length !== common.length) return 'hold';
  return 'match';
}

export async function mailParent(deps, input, limit) {
  const {companyId, actor} = input;
  const id = input.params?.issueId;
  if (!companyId || !id || actor?.actorType !== 'agent' || !actor.agentId || !actor.runId) return hold(403);
  try {
    const opt = (await deps.cfgOf(companyId))?.mailLookup;
    if (!Array.isArray(opt?.agentIds) || !opt.agentIds.includes(actor.agentId) ||
        !Array.isArray(opt.keys) || !opt.keys.every(k => fields.includes(k))) return hold(403);
    const intake = await deps.issues.get(id, companyId);
    if (intake?.id !== id || intake.companyId !== companyId || intake.status !== 'in_progress' ||
        intake.assigneeAgentId !== actor.agentId || intake.checkoutRunId !== actor.runId) return hold(403);
    const query = values(input.body);
    if (!query || !opt.keys.some(k => k !== 'sender' && query[k])) return hold(400);

    // 本体の状態別一覧は同じ瞬間の記録ではない。読み済みの状態へ移った親を逆順でも探す。
    const first = await scan(deps, companyId, id, limit, query, opt, open);
    if (first.body.result === 'hold') return first;
    const second = await scan(deps, companyId, id, limit, query, opt, [...open].reverse());
    if (second.body.result === 'hold') return second;
    if (first.body.result !== second.body.result || first.body.parentId !== second.body.parentId) return hold();
    return second;
  } catch {
    // 読み取り失敗時は例外に含まれる課題やアドレスを返さない。
    return hold(503);
  }
}

async function scan(deps, companyId, id, limit, query, opt, statuses) {
  let parentId;
  const seen = new Set();
  for (const status of statuses) {
    const rows = await deps.issues.list({companyId,status,limit});
    if (!Array.isArray(rows) || rows.length >= limit) return hold(503);
    for (let row of rows) {
      if (!row?.id || row.companyId !== companyId || row.status !== status || seen.has(row.id)) return hold(503);
      seen.add(row.id);
      if (row.id === id || row.parentId) continue;
      if (row.descriptionTruncated || row.description === undefined) {
        const full = await deps.issues.get(row.id,companyId);
        if (!full || full.id !== row.id || full.companyId !== companyId || full.parentId || full.status !== status ||
            full.descriptionTruncated || full.description === undefined) return hold(503);
        row = full;
      }
      const verdict = compare(row,query,opt);
      if (verdict === 'ignore') continue;
      if (verdict === 'hold' || parentId) return hold();
      parentId = row.id;
    }
  }
  return {status:200,body:parentId ? {result:'match',parentId} : {result:'none'}};
}
