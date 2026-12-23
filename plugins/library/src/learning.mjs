import { redactSecrets, sha, words } from './lib.mjs';

const scope = 'company_id = $1 AND owner_user_id = $2';
const columns =
  'proposal_id AS id, note_id AS target, base_revision AS revision, title, body AS text, source, client, category AS kind, choice';
const REVIEW_PAGE = 5; // 2 件の本文・出典を並べてもアプリの文書上限内に収める
export function proposalStore(db) {
  const table = db.namespace + '.personal_proposals';
  return {
    propose: (c, u, p) =>
      db.execute(
        'INSERT INTO ' +
          table +
          ' (company_id,owner_user_id,proposal_id,note_id,base_revision,title,body,source,client,category) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING',
        [c, u, p.id, p.target, p.revision, p.title, p.text, p.source, p.client, p.kind],
      ),
    proposal: async (c, u, id) =>
      (
        await db.query('SELECT ' + columns + ' FROM ' + table + ' WHERE ' + scope + ' AND proposal_id=$3', [
          c,
          u,
          id,
        ])
      )[0],
    pending: (c, u) =>
      db.query(
        'SELECT ' +
          columns +
          ' FROM ' +
          table +
          ' p WHERE ' +
          scope +
          " AND (choice IS NULL OR choice='accept') AND NOT EXISTS (SELECT 1 FROM " +
          db.namespace +
          '.personal_notes n WHERE n.company_id=$1 AND n.owner_user_id=$2 AND n.note_id=p.note_id AND n.revision>p.base_revision) ORDER BY created_at,proposal_id LIMIT ' +
          REVIEW_PAGE,
        [c, u],
      ),
    choose: async (c, u, id, choice) =>
      Number(
        (
          await db.execute(
            'UPDATE ' +
              table +
              ' SET choice=$4,decided_at=COALESCE(decided_at,now()) WHERE ' +
              scope +
              ' AND proposal_id=$3 AND (choice IS NULL OR choice=$4)',
            [c, u, id, choice],
          )
        ).rowCount,
      ) === 1,
  };
}
const norm = (s) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const same = (a, b) => a && norm(a.title) === norm(b.title) && a.text.trim() === b.text.trim();
const ok = (body) => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });
const stale = () => fail(409, 'stale_revision');
const result = (state, row) => ok({ state, id: row.id, revision: row.revision, verified: false });
const secret = (s) =>
  redactSecrets(s) !== s ||
  /パスワード|暗証番号|秘密鍵|認証コード|保存しないで|記録しないで|覚えないで|https?:\/\/|@|[a-z0-9_-]{48,}|[\r\n]|\b(?:password|passphrase|bearer|api[_ -]?key|secret|token)\b/i.test(
    s,
  );

export async function learn(store, c, u, b, save) {
  if (
    !['decision', 'preference', 'lesson'].includes(b.kind) ||
    !['record', 'correction', 'review'].includes(b.intent) ||
    [b.title, b.text, b.source, b.client].some(secret) ||
    b.id?.startsWith('shared:') ||
    !/^[\w.-]{1,64}$/.test(b.client) ||
    (b.intent === 'correction' && !b.id)
  )
    return fail(400, 'invalid_observation');
  const title = b.title.trim(),
    text = b.text.trim();
  const stable = sha(JSON.stringify(['topic', c, u, norm(title)]));
  let current = await store.latest(c, u, b.id || stable);
  if (b.id && !current) return fail(404, 'not_found');
  // 手で入れたメモも同じ題なら照合する。類似するだけのメモは自動訂正しない。
  if (!current) {
    const terms = words(title);
    const rows = store.matchingTitle
      ? await store.matchingTitle(c, u, norm(title))
      : await store.candidates(c, u, terms.length ? terms : [norm(title)]);
    const found = rows.filter((r) => norm(r.title) === norm(title));
    if (found.length > 1) return fail(409, 'select_note');
    current = found[0];
  }
  const target = current?.id || stable,
    revision = current?.revision || 0;
  if (same(current, b)) return result('unchanged', current);
  if (b.id && revision !== b.revision) return stale();
  const row = { id: target, revision: revision + 1, title, text, source: b.source.trim(), client: b.client };
  const id = sha(JSON.stringify([c, u, target, revision, norm(title), text]));
  const prior = await store.proposal(c, u, id);
  if (prior) return ok({ state: prior.choice === 'reject' ? 'rejected' : 'pending', id });
  if (
    b.intent === 'review' ||
    (current && (b.intent !== 'correction' || norm(current.title) !== norm(title)))
  ) {
    await store.propose(c, u, { ...row, id, target, revision, kind: b.kind });
    const p = await store.proposal(c, u, id);
    return ok({ state: p.choice === 'reject' ? 'rejected' : 'pending', id });
  }
  if (await save(row)) return result(current ? 'updated' : 'created', row);
  const latest = await store.latest(c, u, target);
  return same(latest, row) ? result('unchanged', latest) : stale();
}

export async function review(store, c, u, b, save) {
  if (b.op === 'pending') {
    const items = [];
    for (const p of await store.pending(c, u)) {
      const current = await store.latest(c, u, p.target);
      if ((current?.revision || 0) === p.revision) items.push({ ...p, current: current || null });
    }
    return ok({ items });
  }
  if (!['accept', 'reject'].includes(b.choice)) return fail(400, 'bad_choice');
  const p = await store.proposal(c, u, b.id);
  if (!p) return fail(404, 'not_found');
  if (p.choice && p.choice !== b.choice) return stale();
  const old = await store.latest(c, u, p.target);
  if (p.choice === 'accept' && old?.revision === p.revision + 1 && same(old, p))
    return result('accepted', old);
  if ((old?.revision || 0) !== p.revision) return stale();
  // 先に一方の判断だけを確保する。書き込み中断時は同じ判断で再開できる。
  if (!(await store.choose(c, u, b.id, b.choice))) return stale();
  if (b.choice === 'reject') return ok({ state: 'rejected', id: b.id });
  const row = {
    id: p.target,
    revision: p.revision + 1,
    title: p.title,
    text: p.text,
    client: p.client,
    source: p.source,
  };
  if (!(await save(row))) {
    const latest = await store.latest(c, u, p.target);
    if (latest?.revision !== row.revision || !same(latest, row)) return stale();
  }
  return result('accepted', row);
}
