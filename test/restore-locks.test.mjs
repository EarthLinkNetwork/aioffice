import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareRestoreLocks } from '../packages/aioffice/launcher/lib/restore-locks.mjs';

const stock = '#max_locks_per_transaction = 64\t# min 10\n';
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-locks-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'paperclip/instances/default/db');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'PG_VERSION'), '18\n');
  fs.writeFileSync(path.join(dir, '../config.json'), JSON.stringify({ database: { mode: 'embedded-postgres', embeddedPostgresDataDir: dir } }));
  const file = path.join(dir, 'postgresql.conf');
  fs.writeFileSync(file, stock, { mode: 0o600 });
  return { root, dir, file };
}
test('既定だけを一度更新し元の設定も保持する', t => {
  const { root, file } = setup(t);
  assert.equal(prepareRestoreLocks(root), true);
  assert.equal(prepareRestoreLocks(root), false);
  assert.equal(fs.readFileSync(file, 'utf8'), stock + '\nmax_locks_per_transaction = 256\n');
  assert.equal(fs.readFileSync(file + '.before-restore-locks', 'utf8'), stock);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});
for (const [name, value] of [
  ['postgresql.conf', ' MAX_LOCKS_PER_TRANSACTION 512'],
  ['postgresql.conf', " include_if_exists = 'custom.conf'"],
  ['postgresql.auto.conf', 'max_locks_per_transaction = 32'],
  ['postmaster.pid', '1'], ['postgresql.conf.before-restore-locks', 'keep'],
]) test('独自設定・稼働中・既存退避を守る ' + name, t => {
  const { root, dir, file } = setup(t);
  fs.appendFileSync(path.join(dir, name), value);
  const before = fs.readFileSync(file);
  assert.equal(prepareRestoreLocks(root), false);
  assert.deepEqual(fs.readFileSync(file), before);
});
test('リンク先を書き換えない', t => {
  const { root, file } = setup(t);
  fs.renameSync(file, file + '.real');
  fs.symlinkSync(file + '.real', file);
  assert.equal(prepareRestoreLocks(root), false);
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  assert.equal(fs.readFileSync(file, 'utf8'), stock);
});
test('外部DB設定のときに残存した内蔵DBを変えない', t => {
  const { root, dir, file } = setup(t);
  fs.writeFileSync(path.join(dir, '../config.json'), JSON.stringify({ database: { mode: 'postgres', embeddedPostgresDataDir: dir } }));
  assert.equal(prepareRestoreLocks(root), false);
  assert.equal(fs.readFileSync(file, 'utf8'), stock);
});
