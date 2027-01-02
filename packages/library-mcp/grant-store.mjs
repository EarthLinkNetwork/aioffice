// Durable OAuth client registrations and grants. Requests and codes stay process-local.
import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { AccessDeniedError, InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

function storage(directory) {
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const privateMode = (s) => s.uid === process.getuid() && !(s.mode & 0o077);
  const dir = lstatSync(directory);
  if (!dir.isDirectory() || !privateMode(dir)) throw Error('OAuth directory must be private (0700)');
  const file = join(directory, 'grants.sqlite');
  const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || !privateMode(stat)) throw Error('Unsafe OAuth database');
  } finally {
    closeSync(fd);
  }
  return file;
}

export function openGrants(state, origin, callbacks, ttl) {
  if (state && (!state.directory || typeof state.binding !== 'string' || state.binding.length < 32))
    throw Error('Missing office binding or OAuth directory');
  const key = hkdfSync('sha256', state?.binding ?? randomBytes(32), origin, 'library/oauth/v1', 32);
  const db = new DatabaseSync(state ? storage(state.directory) : ':memory:');
  function encrypt(aad, value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(aad));
    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }
  function decrypt(aad, bytes) {
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 });
    cipher.setAAD(Buffer.from(aad));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  const policy = JSON.stringify([...callbacks.values()].map((c) =>
    [c.callback, c.label, c.write, c.learning]).sort(([a], [b]) => a.localeCompare(b)));
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, policy BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS grants (
        kind TEXT NOT NULL, id TEXT NOT NULL, expires INTEGER NOT NULL, value BLOB NOT NULL,
        PRIMARY KEY (kind, id)
      );`);
    transaction(() => {
      const saved = db.prepare('SELECT policy FROM settings WHERE id=1').get();
      if (!saved && db.prepare('SELECT 1 FROM grants LIMIT 1').get())
        throw Error('Missing OAuth policy');
      if (saved && decrypt('policy', saved.policy) !== policy)
        db.exec("DELETE FROM grants WHERE kind != 'client'");
      db.prepare('INSERT OR REPLACE INTO settings VALUES (1,?)').run(encrypt('policy', policy));
      db.prepare('DELETE FROM grants WHERE expires<=?').run(Date.now());
      for (const row of db.prepare('SELECT * FROM grants').iterate())
        decrypt(JSON.stringify([row.kind, row.id, row.expires]), row.value);
    });
  } catch {
    db.close();
    throw Error('Cannot restore OAuth state. Check office identity and storage.');
  }

  const read = db.prepare('SELECT expires,value FROM grants WHERE kind=? AND id=? AND expires>?');
  const put = db.prepare('INSERT OR REPLACE INTO grants VALUES (?,?,?,?)');
  const count = db.prepare('SELECT count(*) AS n FROM grants WHERE kind=?');
  const prune = db.prepare('DELETE FROM grants WHERE expires<=?');
  const consume = db.prepare("DELETE FROM grants WHERE kind='refresh' AND id=? AND expires>?");
  function get(kind, id) {
    const row = read.get(kind, id, Date.now());
    if (row) return decrypt(JSON.stringify([kind, id, row.expires]), row.value);
  }
  function set(kind, id, value, seconds) {
    const expires = Date.now() + seconds * 1000;
    put.run(kind, id, expires, encrypt(JSON.stringify([kind, id, expires]), value));
    if (count.get(kind).n > 1000) throw new AccessDeniedError();
  }
  return {
    close: () => db.close(),
    client: (id) => get('client', id),
    access: (id) => get('access', id),
    refresh: (id) => get('refresh', id),
    issue(client, grant, accessId, refreshId, previous) {
      transaction(() => {
        const now = Date.now();
        prune.run(now);
        if (previous && consume.run(previous, now).changes !== 1) throw new InvalidGrantError();
        set('client', client.client_id, client, ttl.refresh);
        set('access', accessId, grant.client, ttl.access);
        set('refresh', refreshId, grant, ttl.refresh);
      });
    },
  };
}
