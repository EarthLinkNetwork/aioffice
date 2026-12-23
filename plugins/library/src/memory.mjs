import { proposalStore, learn, review } from './learning.mjs';
import { EMBED, VectorStore, normalize, f32ToB64, b64ToF32 } from './embed.mjs';
import { LIMITS, rank, redactSecrets, sha, words } from './lib.mjs';

export const bounds = Object.freeze({
  title: 200,
  text: 4000,
  source: 400,
  key: 100,
  client: 64,
  query: LIMITS.query,
  intent: 16,
  kind: 16,
  choice: 8,
});
const fields = {
  learn: ['title', 'text', 'source', 'client', 'kind', 'intent'],
  pending: [],
  decide: ['id', 'choice'],
  search: ['query'],
  fetch: ['id'],
  remember: ['key', 'title', 'text', 'source', 'client'],
  correct: ['id', 'revision', 'title', 'text', 'source', 'client'],
};
const string = (x) => typeof x === 'string' && !!x.trim() && !x.includes('\0');
const ok = (body) => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });
const columns = 'note_id AS id, revision, title, body AS text, source, client, created_at AS date';
const scope = 'company_id = $1 AND owner_user_id = $2';
const match = (terms, column) =>
  terms.map((_, i) => 'strpos(lower(title || chr(10) || ' + column + '), $' + (i + 3) + ') > 0').join(' OR ');

// private records never enter company-wide embeddings, automatic briefs or counts.
export function memoryStore(db) {
  const notes = db.namespace + '.personal_notes',
    chunks = db.namespace + '.chunks';
  return {
    ...proposalStore(db),
    latest: async (c, u, id) =>
      (
        await db.query(
          'SELECT ' +
            columns +
            ' FROM ' +
            notes +
            ' WHERE ' +
            scope +
            ' AND note_id = $3 ORDER BY revision DESC LIMIT 1',
          [c, u, id],
        )
      )[0],
    insert: async (c, u, r, vector) => {
      const result = await db.execute(
        'INSERT INTO ' +
          notes +
          " (company_id,owner_user_id,note_id,revision,title,body,source,client,model_digest,vec) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,decode($10,'base64')) ON CONFLICT DO NOTHING",
        [
          c,
          u,
          r.id,
          r.revision,
          r.title,
          r.text,
          r.source,
          r.client,
          vector ? EMBED.modelDigest : null,
          vector,
        ],
      );
      return Number(result.rowCount) === 1;
    },
    matchingTitle: (c, u, title) =>
      db.query(
        'SELECT * FROM (SELECT DISTINCT ON (note_id) ' + columns + ' FROM ' + notes +
          ' WHERE ' + scope + ' ORDER BY note_id, revision DESC) AS current_notes ' +
          "WHERE lower(btrim(regexp_replace(normalize(title, NFKC), '[[:space:]]+', ' ', 'g'))) = $3 LIMIT 2",
        [c, u, title],
      ),
    // 古い版は文字の一致を調べる前に外す
    candidates: (c, u, terms) =>
      db.query(
        'SELECT * FROM (SELECT DISTINCT ON (note_id) ' +
          columns +
          ' FROM ' +
          notes +
          ' WHERE ' +
          scope +
          ' ORDER BY note_id, revision DESC) AS current_notes WHERE (' +
          match(terms, 'text') +
          ') ORDER BY date DESC, id LIMIT ' +
          LIMITS.candidates,
        [c, u, ...terms],
      ),
    semantic: (c, u) =>
      db.query(
        "SELECT id,revision,title,text,source,client,date,encode(vec,'base64') AS vec FROM (SELECT DISTINCT ON (note_id) " +
          columns +
          ' ,model_digest,vec FROM ' +
          notes +
          ' WHERE ' +
          scope +
          ' ORDER BY note_id, revision DESC) AS latest WHERE model_digest = $3 AND vec IS NOT NULL ORDER BY date DESC,id LIMIT ' +
          LIMITS.candidates,
        [c, u, EMBED.modelDigest],
      ),
    shared: (c, ids, terms, id) =>
      db.query(
        'SELECT id,title,text,date,src_id AS source FROM ' +
          chunks +
          " WHERE company_id = $1 AND kind = 'doc' AND src_id = ANY(string_to_array($2, chr(10))) AND " +
          (id ? 'id = $3' : '(' + match(terms, 'text') + ')') +
          ' ORDER BY date DESC,id LIMIT ' +
          LIMITS.candidates,
        [c, ids.join('\n'), ...(id ? [id] : terms)],
      ),
  };
}

async function vectorFor(deps, text) {
  if (!deps.memoryEmbed) return null;
  try {
    return normalize(await deps.memoryEmbed(text));
  } catch {
    return null;
  } // 埋め込みが止まっても語の検索と登録は残す
}

async function semanticNotes(deps, c, u, query) {
  const q = await vectorFor(deps, query);
  if (!q) return null;
  const rows = await deps.memory.semantic(c, u);
  const index = new VectorStore();
  index.set(
    u,
    rows.map((r) => ({ id: r.id, vec: b64ToF32(r.vec) })),
  );
  const cos = new Map(index.top(u, q).map((h) => [h.id, h.cos]));
  return { cos, rows: rows.filter((r) => cos.has(r.id)).map(({ vec, ...r }) => r) };
}

function valid(b) {
  if (!b || !Object.hasOwn(fields, b.op) || typeof b.op !== 'string') return false;
  const keys =
    b.op === 'learn' && ('id' in b || 'revision' in b) ? [...fields.learn, 'id', 'revision'] : fields[b.op];
  return (
    Object.keys(b).every((k) => k === 'op' || keys.includes(k)) &&
    keys.every((k) => {
      if (k === 'revision') return Number.isSafeInteger(b[k]) && b[k] > 0 && b[k] < 2147483647;
      if (!string(b[k])) return false;
      if (k === 'id') return /^(?:[0-9a-f]{32}|shared:.{1,300})$/.test(b[k]);
      return b[k].length <= bounds[k];
    })
  );
}
const asNote = (r) => ({ ...r, kind: 'note', srcId: r.id, verified: false });
const asShared = (r) => ({ ...r, kind: 'doc', id: 'shared:' + r.id, srcId: r.source });
export async function memoryRoute(deps, input) {
  const c = input.companyId,
    u = input.actor?.userId,
    b = input.body,
    store = deps.memory;
  if (!string(c) || !string(u)) return fail(403, 'identity_required');
  if (!valid(b)) return fail(400, 'bad_request');
  const save = async (row) => {
    const vector = await vectorFor(deps, row.title + '\n' + row.text);
    return store.insert(c, u, row, vector ? f32ToB64(vector) : null);
  };
  if (['learn', 'decide', 'pending'].includes(b.op)) {
    const run = () => (b.op === 'learn' ? learn(store, c, u, b, save) : review(store, c, u, b, save));
    if (deps.memoryChain && b.op !== 'pending') return deps.memoryChain(c, u, run);
    return run();
  }
  const missing = fail(404, 'not_found');
  if (b.op === 'search' || b.op === 'fetch') {
    const cfg = await deps.cfgOf(c);
    const docs = Array.isArray(cfg?.externalDocuments)
      ? cfg.externalDocuments.filter((x) => string(x) && !/[\r\n]/.test(x)).map((x) => 'doc:' + x)
      : [];
    if (b.op === 'fetch') {
      if (b.id.startsWith('shared:')) {
        const row = docs.length && (await store.shared(c, docs, [], b.id.slice(7)))[0];
        return row ? ok(asShared(row)) : missing;
      }
      const row = await store.latest(c, u, b.id);
      return row ? ok(asNote(row)) : missing;
    }
    const terms = words(b.query);
    if (!terms.length) terms.push(b.query.trim().toLowerCase());
    const sem = await semanticNotes(deps, c, u, b.query);
    const mine = await store.candidates(c, u, terms);
    const seen = new Set(mine.map((r) => r.id));
    for (const row of sem?.rows || []) {
      if (seen.has(row.id)) continue;
      const latest = await store.latest(c, u, row.id);
      if (latest && latest.revision === row.revision) mine.push(latest);
    }
    const shared = docs.length ? await store.shared(c, docs, terms) : [];
    const rows = [...mine.map(asNote), ...shared.map(asShared)];
    const results = rank(rows, b.query, { now: deps.now(), cos: sem?.cos, fallbackTerm: terms[0] });
    return ok({ results });
  }
  const create = b.op === 'remember';
  const id = create ? sha(JSON.stringify([c, u, b.client, b.key])) : b.id;
  if (id.startsWith('shared:')) return missing;
  const row = { id, revision: create ? 1 : b.revision + 1 };
  for (const k of ['title', 'text', 'source', 'client']) row[k] = redactSecrets(b[k].trim());
  if (!create) {
    const old = await store.latest(c, u, id);
    if (!old) return missing;
    if (old.revision !== b.revision) return fail(409, 'stale_revision');
  }
  if (!(await save(row))) {
    const current = await store.latest(c, u, id);
    if (!create || !Object.keys(row).every((k) => current?.[k] === row[k])) return fail(409, 'conflict');
  }
  return ok({ id, revision: row.revision, verified: false });
}
