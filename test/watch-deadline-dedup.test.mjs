import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../plugins/watch/src/deadline-watch.mjs';
import { LIMITS } from '../plugins/watch/src/deadline-watch-lib.mjs';

function fixture() {
  const start = Date.parse('2026-11-25T00:00:00Z');
  const prefix = '本文'.repeat(600);
  const issue = { id: 'a', identifier: 'T-1', title: '整理', companyId: 'red', status: 'backlog',
    createdAt: new Date(start).toISOString(), updatedAt: new Date(start).toISOString(),
    description: prefix, descriptionTruncated: true, assigneeAgentId: 'agent' };
  const memo = new Map();
  const f = { issue, memo, reads: 0, writes: [], tail: '終わり', now: start, extra: [], full: {}, state: {}, fail: false };
  f.step = () => run({
    companies: [issue.companyId], now: f.now, dry: false, config: { pageSize: 50, apiUrl: 'https://example.test/api',
      maxRecords: 10, maxAgeMs: 3600000, owners: {} }, limits: LIMITS, noDeadline: memo,
    list: x => x, log() {}, record() {}, readJson: (k, d) => f.state[k] ?? d, writeJson: (k, v) => { f.state[k] = v; },
    api: async (method, path, body) => {
      if (method === 'PATCH' && path === '/issues/a') { f.writes.push(body); return {}; }
      if (method !== 'GET') throw Error('unexpected write');
      if (path.includes('issues?status=' + issue.status + '&')) return [{ ...issue }, ...f.extra];
      if (path === '/issues/a') {
        f.reads++;
        if (f.fail) throw Error('unavailable');
        return { ...issue, descriptionTruncated: false, description: prefix + f.tail, ...f.full };
      }
      if (path.endsWith('/comments')) return [{ authorAgentId: 'agent' }];
      return [];
    },
  });
  return f;
}

test('同じ版の期限なしだけを再利用し、末尾に期限が加われば再推定して書込前にも読む', async () => {
  const f = fixture();
  await f.step();
  await f.step();
  assert.equal(f.reads, 1);
  assert.equal(JSON.stringify([...f.memo]).includes('本文'), false);
  f.now += 60000;
  f.issue.updatedAt = new Date(f.now).toISOString();
  f.tail = '\n2026-12-03 15:00 までに整理する';
  await f.step();
  assert.ok(f.state.state.issues.a?.inferred?.due);
  assert.equal(f.reads, 3);
  assert.equal(f.writes.length, 1);
  assert.ok(f.writes[0].description.includes(f.tail));
});

test('別会社・有効期間・更新時刻なし・親・失敗・版違いでは省略しない', async () => {
  const f = fixture();
  await f.step();
  f.issue.companyId = 'blue';
  await f.step();
  f.now += 3600000;
  await f.step();
  f.extra = [{ id: 'b', status: 'backlog', parentId: 'a' }];
  await f.step();
  assert.equal(f.reads, 4);
  f.extra = [];
  f.issue.updatedAt = undefined;
  await f.step();
  await f.step();
  f.issue.updatedAt = new Date(f.now).toISOString();
  f.fail = true;
  assert.equal((await f.step()).failed, 1);
  f.fail = false;
  f.full.updatedAt = f.issue.createdAt;
  await f.step();
  await f.step();
  assert.equal(f.reads, 9);
});

test('一覧の全文が省略されたままの応答・未着手の判定・追跡済みは毎回確認する', async () => {
  const f = fixture();
  f.full.descriptionTruncated = true;
  assert.equal((await f.step()).failed, 1);
  f.full = {};
  await f.step();
  f.issue.status = 'todo';
  f.issue.createdByUserId = 'owner';
  f.now += 2 * 3600000;
  await f.step();
  await f.step();
  assert.equal(f.reads, 4);
  f.issue.status = 'backlog';
  f.state.state.issues.a = { companyId: 'red' };
  await f.step();
  await f.step();
  assert.equal(f.reads, 6);
});
