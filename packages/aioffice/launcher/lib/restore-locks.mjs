import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// 復元は全テーブルを同じ取引で置き換える。内蔵DBの既定のロック枠だけを広げる。
const setting = '\nmax_locks_per_transaction = 256\n';
const stock = /^#max_locks_per_transaction\s*=\s*64\b/m;
const custom = /^\s*(?:max_locks_per_transaction|include(?:_dir|_if_exists)?)\b/im;
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const read = file => fs.readFileSync(file, 'utf8');

export function prepareTemplate(file) {
  const text = read(file);
  if (!stock.test(text) || custom.test(text)) throw new Error('Unexpected embedded database template');
  fs.appendFileSync(file, setting);
}

export function prepareRestoreLocks(root) {
  let dir = root;
  for (const part of ['', 'paperclip', 'instances', 'default', 'db']) {
    dir = path.join(dir, part);
    if (!stat(dir)?.isDirectory()) return false;
  }
  const config = path.join(dir, '../config.json');
  if (!stat(config)?.isFile()) return false;
  const db = JSON.parse(read(config)).database;
  if (db?.mode !== 'embedded-postgres' || db.embeddedPostgresDataDir !== dir) return false;
  const file = path.join(dir, 'postgresql.conf');
  const backup = file + '.before-restore-locks';
  const auto = path.join(dir, 'postgresql.auto.conf');
  const version = path.join(dir, 'PG_VERSION');
  if (stat(path.join(dir, 'postmaster.pid')) || stat(backup)) return false;
  if (!stat(version)?.isFile() || read(version).trim() !== '18') return false;
  const info = stat(file);
  if (!info?.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600) return false;
  if (stat(auto) && (!stat(auto).isFile() || custom.test(read(auto)))) return false;
  const text = read(file);
  if (!stock.test(text) || custom.test(text)) return false;
  const tmp = file + '.' + randomUUID();
  fs.writeFileSync(tmp, text + setting, { flag: 'wx', mode: 0o600, flush: true });
  try {
    fs.linkSync(file, backup);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return true;
}
