// 業務ルールが使う本体（Paperclip 2026.1001.0）の口を包む。fetch は差し替えられる（試験は偽の本体で行う）。
// 口の形は本体のコード（server/dist の routes/company-skills.js・routes/routines.js・services/company-skills.js・services/routines.js）で確かめた:
//   GET    /api/companies/:cid/skills                                 会社の skills の一覧
//   GET    /api/companies/:cid/skills/:sid                            skill の詳細（fileInventory・currentVersionId）
//   POST   /api/companies/:cid/skills                                 skill を作る（name・slug・description・markdown）
//   GET    /api/companies/:cid/skills/:sid/files?path=                1 ファイル（{ skillId, path, kind, content, … }）。local_path は disk から読む
//   PATCH  /api/companies/:cid/skills/:sid/files   { path, content }  書く。中身が変わった時だけ全文の写しの版ができる。label は受けない
//   DELETE /api/companies/:cid/skills/:sid/files   { path, target }   消す（target は file か folder。SKILL.md は消せない）
//   GET    /api/companies/:cid/skills/:sid/versions                   版の列（revisionNumber の大きい順・fileInventory に全文 { path, kind, content }）
//   GET    /api/companies/:cid/skills/:sid/versions/:vid              1 つの版
//   GET    /api/companies/:cid/routines                               routine の一覧
//   GET    /api/routines/:id                                          routine の詳細（triggers・latestRevisionId）
//   GET    /api/routines/:id/revisions                                版の列（{ id, revisionNumber, snapshot: { version: 1, routine, triggers } }）
//   POST   /api/routines/:id/revisions/:rid/restore                   版に戻す（新しい revision ができる。今の版と同じ物は 409）
//   PATCH  /api/routines/:id   { …欄, baseRevisionId }                直す。baseRevisionId が今の latestRevisionId と違えば 409（currentRevisionId つき）
export class PaperclipError extends Error {
  constructor(method, p, status, body) {
    super(`paperclip ${method} ${p} → ${status}`);
    this.status = status; this.body = body;
    this.code = status === 409 ? 'conflict' : status === 404 ? 'not-found' : status === 403 ? 'forbidden' : 'failed';
    this.currentRevisionId = body?.details?.currentRevisionId ?? body?.currentRevisionId ?? null;
  }
}

const enc = encodeURIComponent;
// base: 本体の URL。headers: 書いた人の名義（cookie か鍵）を呼ぶ側が渡す。fetchFn: 差し替え用
export function createRulesClient({ base, fetchFn = fetch, headers = {} }) {
  async function call(method, p, body) {
    let r;
    try { r = await fetchFn(new URL(p, base), { method, headers: { 'content-type': 'application/json', ...headers }, body: body == null ? undefined : JSON.stringify(body) }); }
    catch { throw Object.assign(new PaperclipError(method, p, 503, null), { code: 'unreachable' }); }
    const text = await r.text(); let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* 本文が JSON でない */ }
    if (!r.ok) throw new PaperclipError(method, p, r.status, json);
    return json;
  }
  const sk = (cid, sid) => `/api/companies/${enc(cid)}/skills/${enc(sid)}`;
  return {
    skills: cid => call('GET', `/api/companies/${enc(cid)}/skills`),
    skill: (cid, sid) => call('GET', sk(cid, sid)),
    createSkill: (cid, { name, slug, description = null, markdown }) => call('POST', `/api/companies/${enc(cid)}/skills`, { name, slug, description, markdown }),
    readFile: (cid, sid, path) => call('GET', `${sk(cid, sid)}/files?path=${enc(path)}`),
    writeFile: (cid, sid, path, content) => call('PATCH', `${sk(cid, sid)}/files`, { path, content }),
    deleteFile: (cid, sid, path) => call('DELETE', `${sk(cid, sid)}/files`, { path, target: 'file' }),
    versions: (cid, sid) => call('GET', `${sk(cid, sid)}/versions`),
    version: (cid, sid, vid) => call('GET', `${sk(cid, sid)}/versions/${enc(vid)}`),
    routines: cid => call('GET', `/api/companies/${enc(cid)}/routines`),
    routine: id => call('GET', `/api/routines/${enc(id)}`),
    routineRevisions: id => call('GET', `/api/routines/${enc(id)}/revisions`),
    restoreRoutine: (id, revisionId) => call('POST', `/api/routines/${enc(id)}/revisions/${enc(revisionId)}/restore`, {}),
    // 人が直す時は、開いた時の latestRevisionId を baseRevisionId に入れる（同時の直しは 409 で断られる）
    updateRoutine: (id, patch, baseRevisionId) => call('PATCH', `/api/routines/${enc(id)}`, { ...patch, baseRevisionId }),
    // 今すぐ 1 回動かす・担当の一覧（スマホの業務ルールの担当の選択肢）
    runRoutine: id => call('POST', `/api/routines/${enc(id)}/run`, {}),
    agents: cid => call('GET', `/api/companies/${enc(cid)}/agents`),
    // 定期実行を作る・時刻の trigger を足す・直す（ops/dgx/setup-*-desk.mjs と同じ口）
    createRoutine: (cid, body) => call('POST', `/api/companies/${enc(cid)}/routines`, body),
    createTrigger: (id, body) => call('POST', `/api/routines/${enc(id)}/triggers`, body),
    updateTrigger: (triggerId, patch) => call('PATCH', `/api/routine-triggers/${enc(triggerId)}`, patch),
  };
}

// skill の詳細の fileInventory からファイルの path の列（本体は { path, kind } の列で返す）
export const inventoryPaths = skill => (Array.isArray(skill?.fileInventory) ? skill.fileInventory.map(e => String(e.path)) : []);
