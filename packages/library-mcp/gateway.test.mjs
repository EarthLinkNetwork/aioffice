import { mkdtempSync, readdirSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createGateway } from './gateway.mjs';

const opaque = () => randomBytes(32).toString('base64url');
const digest = (x) => createHash('sha256').update(x).digest('hex');
const callback = 'https://example.test/oauth/callback';
async function fixture(t, state) {
  const appServer = (await import('node:http')).createServer();
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  t.after(() => appServer.close());
  const origin = 'http://127.0.0.1:' + appServer.address().port;
  const dot = opaque(),
    muse = opaque(),
    read = opaque(),
    calls = [];
  const options = {
    state,
    origin,
    clients: [
      { label: 'dot', write: true, learning: false, hash: digest(dot), callback },
      { label: 'muse', write: true, hash: digest(muse) },
      { label: 'viewer', write: false, hash: digest(read) },
    ],
    invoke: async (body) => {
      calls.push(body);
      return { status: 200, body: { id: 'sample', revision: 1 } };
    },
  };
  let gateway = createGateway(options);
  appServer.on('request', gateway.app);
  t.after(() => gateway.close?.());
  function restart(clients = options.clients) {
    appServer.off('request', gateway.app);
    gateway.close?.();
    gateway = createGateway({ ...options, clients });
    appServer.on('request', gateway.app);
    return gateway;
  }
  const post = (path, data, token) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(data),
    });
  const connect = async (token) => {
    const c = new Client({ name: 'tester', version: '1' });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
        requestInit: { headers: { authorization: 'Bearer ' + token } },
      }),
    );
    t.after(() => c.close());
    return c;
  };
  return { origin, dot, muse, read, calls, connect, post, gateway, restart, options };
}
const note = { key: 'item1', title: '会議', text: '月曜', source: '予定表' };
test('MCP SDK で初期化し登録。API と共通の権限、接続名、入力の制限', async (t) => {
  const { connect, dot, muse, read, calls, post } = await fixture(t);
  assert.equal((await post('/mcp', {})).status, 401);
  assert.equal((await post('/v1/search', { query: 'test' }, opaque())).status, 401);
  const client = await connect(dot);
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    ['search', 'fetch', 'remember', 'correct'],
  );
  const result = await client.callTool({ name: 'remember', arguments: note });
  assert.equal(result.structuredContent.revision, 1);
  assert.equal(calls[0].client, 'dot');
  assert.equal((await post('/v1/remember', note, muse)).status, 200);
  assert.equal(calls[1].client, 'muse');
  assert.equal((await post('/v1/remember', { ...note, client: 'dot' }, muse)).status, 400);
  assert.equal((await post('/v1/remember', note, read)).status, 403);
  const viewer = await connect(read);
  assert.equal((await viewer.listTools()).tools.length, 2);
  assert.equal((await viewer.callTool({ name: 'remember', arguments: note })).isError, true);
  assert.equal(
    (await client.callTool({ name: 'search', arguments: { query: 'test', userId: 'other' } })).isError,
    true,
  );
  assert.equal(calls.length, 2);
});
test('OAuthは登録された返送先、端末承認、PKCE、単回利用を要求する', async (t) => {
  const { post, origin, gateway, connect } = await fixture(t);
  const metadata = await (await fetch(origin + '/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(metadata.resource, origin + '/mcp');
  const issuer = await (await fetch(origin + '/.well-known/oauth-authorization-server')).json();
  assert.equal(issuer.authorization_response_iss_parameter_supported, true);
  const register = (redirect) =>
    post('/register', {
      redirect_uris: [redirect],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
  assert.equal((await register('https://other.example.test')).status, 400);
  const { client_id } = await (await register(callback)).json();
  const verifier = opaque(),
    state = opaque();
  const query = new URLSearchParams({
    client_id,
    redirect_uri: callback,
    state,
    response_type: 'code',
    scope: 'library.read',
    resource: metadata.resource,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const writable = new URLSearchParams(query);
  writable.set('scope', 'library.read library.write');
  const off = await fetch(origin + '/authorize?' + writable);
  assert.doesNotMatch(await off.text(), /自動記録/);
  const page = await fetch(origin + '/authorize?' + query);
  assert.doesNotMatch(await page.clone().text(), /自動記録/);
  assert.equal(page.headers.get('referrer-policy'), 'strict-origin');
  const request = (await page.text()).match(/approve ([0-9a-f]{24})/)?.[1];
  assert.ok(request);
  const form = (path, args, from = origin) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { origin: from },
      redirect: 'manual',
      body: new URLSearchParams(args),
    });
  assert.equal((await form('/continue', { request })).status, 403);
  assert.equal(gateway.approve(request), true);
  assert.equal((await form('/continue', { request }, 'null')).status, 403);
  assert.equal((await form('/continue', { request }, 'https://other.example.test')).status, 403);
  const redirect = await form('/continue', { request });
  assert.equal(redirect.status, 303);
  const params = new URL(redirect.headers.get('location')).searchParams;
  assert.ok(params.get('state') === state);
  assert.equal(params.get('iss'), issuer.issuer);
  const grant = {
    grant_type: 'authorization_code',
    client_id,
    code: params.get('code'),
    redirect_uri: callback,
    code_verifier: verifier,
  };
  assert.equal((await form('/token', { ...grant, code_verifier: opaque() })).status, 400);
  const response = await form('/token', grant);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal((await form('/token', grant)).status, 400);
  const client = await connect(result.access_token);
  assert.equal((await client.listTools()).tools.length, 2);
  const refresh = { grant_type: 'refresh_token', client_id, refresh_token: result.refresh_token };
  assert.equal((await form('/token', refresh)).status, 200);
  assert.equal((await form('/token', refresh)).status, 400);
});
test('異なるOrigin、本文のなりすまし、Cookieだけの要求を拒否', async (t) => {
  const { origin, dot, post, calls } = await fixture(t);
  const req = (opts) =>
    fetch(origin + '/v1/remember', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...opts },
      body: JSON.stringify(note),
    });
  assert.equal(
    (await req({ origin: 'https://other.example.test', authorization: 'Bearer ' + dot })).status,
    403,
  );
  assert.equal((await req({ cookie: 'session=' + dot })).status, 401);
  assert.equal((await post('/v1/remember', { ...note, userId: 'a' }, dot)).status, 400);
  assert.equal((await post('/v1/remember', { ...note, companyId: 'a' }, dot)).status, 400);
  assert.equal(calls.length, 0);
});

test('プロキシ配下でも転送元ヘッダーを信用せず接続元単位で登録を制限する', async (t) => {
  const { origin, gateway } = await fixture(t);
  assert.equal(gateway.app.get('trust proxy'), false);
  const warnings = t.mock.method(console, 'error', () => {});
  const res = await fetch(origin + '/register', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': '192.0.2.1',
      forwarded: 'for=192.0.2.1',
    },
    body: JSON.stringify({ redirect_uris: [callback], token_endpoint_auth_method: 'none' }),
  });
  assert.equal(res.status, 201);
  assert.deepEqual(
    warnings.mock.calls.map((c) => c.arguments[0]?.code),
    [],
  );
});
test('自動記録は有効な接続だけ。MCPから本人の採否を呼べない', async (t) => {
  const { connect, dot, muse, read, post, calls } = await fixture(t);
  const args = { title: '見積期限', text: '30日', source: '本人', kind: 'decision', intent: 'record' };
  const c = await connect(muse);
  assert.match(c.getInstructions(), /search/);
  assert.match(c.getInstructions(), /learn/);
  assert.match(c.getInstructions(), /proposed replacement/);
  const learn = (await c.listTools()).tools.find((t) => t.name === 'learn');
  assert.match(learn.description, /proposed replacement/);
  assert.equal((await post('/v1/learn', args, dot)).status, 403);
  assert.equal((await post('/v1/learn', args, read)).status, 403);
  assert.equal((await post('/v1/decide', {}, muse)).status, 404);
  assert.equal((await post('/v1/learn', { ...args, client: 'other' }, muse)).status, 400);
  assert.ok(!(await c.callTool({ name: 'learn', arguments: args })).isError);
  assert.equal(calls[0].client, 'muse');
});

test('コンテナの名義か会社が変わったらオフィスへ送る前に拒否する', async () => {
  const { readFileSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const helper = readFileSync(new URL('./inside-office.mjs', import.meta.url), 'utf8');
  const run = (companyId, token, input) => {
    const program = helper.replace("import { readFileSync } from 'node:fs';", `
      const readFileSync = path => path === 0 ? process.env.INPUT :
        JSON.stringify({ companyId: process.env.CO, token: process.env.MOCK });
      globalThis.fetch = async () => ({ok:true, status:200, json:async()=>({})});`);
    return spawnSync(process.execPath, ['--input-type=module', '-e', program], {
      encoding: 'utf8', env: { CO: companyId, MOCK: token, INPUT: JSON.stringify(input) },
    });
  };
  const owner = opaque();
  const binding = run('one', owner, { bind: true }).stdout;
  assert.match(binding, /^[a-f0-9]{64}$/);
  const input = { binding, body: { op: 'pending' } };
  assert.equal(run('one', owner, input).status, 0);
  assert.equal(run('two', owner, input).status, 1);
  assert.equal(run('one', opaque(), input).status, 1);
});

test('再起動で承認済みの接続だけを復元し、更新・期限・権限変更を守る', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'office-auth-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const state = { directory, binding: opaque() };
  const { origin, post, gateway, restart, muse, options } = await fixture(t, state);
  const register = async () => (await (await post('/register', {
    redirect_uris: [callback], token_endpoint_auth_method: 'client_secret_post',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  })).json());
  const { client_id, client_secret } = await register();
  const waiting = await register();
  const verifier = opaque();
  const authorize = (id) => fetch(origin + '/authorize?' + new URLSearchParams({
    client_id: id, state: opaque(), redirect_uri: callback, response_type: 'code',
    scope: 'library.read library.write', resource: origin + '/mcp', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }), { redirect: 'manual' });
  const request = async () => (await (await authorize(client_id)).text()).match(/approve ([0-9a-f]{24})/)[1];
  const form = (path, args) => fetch(origin + path, {
    method: 'POST', headers: { origin }, redirect: 'manual', body: new URLSearchParams(args),
  });
  const code = async () => {
    const id = await request();
    assert.ok(gateway.approve(id));
    const res = await form('/continue', { request: id });
    return new URL(res.headers.get('location')).searchParams.get('code');
  };
  const exchange = (code) => form('/token', {
    grant_type: 'authorization_code', client_id, client_secret, code, redirect_uri: callback, code_verifier: verifier,
  });
  const pending = await request(), unfinished = await code();
  const issued = await exchange(await code());
  assert.equal(issued.status, 200);
  const first = await issued.json();
  const search = async (token) => (await post('/v1/search', { query: '確認' }, token)).status;
  const rotate = (token) => form('/token', {
    grant_type: 'refresh_token', client_id, client_secret, refresh_token: token,
  });
  const next = restart();
  assert.equal(await search(first.access_token), 200);
  assert.equal(await search(muse), 200);
  assert.equal(await search(opaque()), 401);
  assert.equal(next.approve(pending), false);
  assert.equal((await authorize(waiting.client_id)).status, 400);
  assert.equal((await exchange(unfinished)).status, 400);
  const response = await rotate(first.refresh_token);
  assert.equal(response.status, 200);
  const second = await response.json();
  restart();
  assert.equal((await rotate(first.refresh_token)).status, 400);
  assert.equal(await search(second.access_token), 200);
  for (const file of readdirSync(directory)) {
    const bytes = readFileSync(join(directory, file));
    assert.equal(file.startsWith('grants.sqlite'), true);
    for (const value of [client_secret, first.access_token, second.refresh_token, state.binding, muse])
      assert.equal(bytes.includes(value), false);
  }
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3601 * 1000);
  restart();
  assert.equal(await search(second.access_token), 401);
  const rotated = await rotate(second.refresh_token);
  assert.equal(rotated.status, 200);
  const third = await rotated.json();
  restart(options.clients.map((c) => c.callback ? { ...c, write: false } : c));
  assert.equal(await search(third.access_token), 401);
  restart();
  assert.equal((await rotate(third.refresh_token)).status, 400);
  assert.equal(await search(muse), 200);
  assert.throws(() => createGateway({ ...options, state: { directory, binding: opaque() } }));
  chmodSync(directory, 0o755);
  assert.throws(() => createGateway(options));
});

test('保存失敗時は更新を巻き戻し、他のオリジンには認可を復元しない', async (t) => {
  const { openGrants } = await import('./grant-store.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const directory = mkdtempSync(join(tmpdir(), 'office-auth-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const state = { directory, binding: opaque() };
  const open = (origin) => openGrants(state, origin, new Map(), { access: 30, refresh: 300 });
  const store = open('https://example.test');
  const client = { client_id: 'registered' }, grant = { id: client.client_id, client: { label: 'one' } };
  store.issue(client, grant, 'a', 'b');
  const db = new DatabaseSync(join(directory, 'grants.sqlite'));
  db.exec("CREATE TRIGGER full BEFORE INSERT ON grants WHEN NEW.kind='refresh' BEGIN SELECT RAISE(ABORT,'full'); END");
  assert.throws(() => store.issue(client, grant, 'c', 'd', 'b'));
  assert.equal(store.access('c'), undefined);
  assert.deepEqual(store.refresh('b'), grant);
  db.exec('DROP TRIGGER full');
  store.issue(client, grant, 'c', 'd', 'b');
  assert.equal(store.refresh('b'), undefined);
  store.close();
  assert.throws(() => open('https://other.example.test'));
  db.exec("UPDATE grants SET value = zeroblob(40) WHERE kind='access'");
  db.close();
  assert.throws(() => open('https://example.test'));
});

test('保存値の認証タグを書き換えると復元せず拒否する（GCM 認証）', async (t) => {
  const { openGrants } = await import('./grant-store.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const directory = mkdtempSync(join(tmpdir(), 'office-auth-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const state = { directory, binding: opaque() };
  const open = () => openGrants(state, 'https://example.test', new Map(), { access: 30, refresh: 300 });
  const store = open();
  store.issue({ client_id: 'one' }, { id: 'one', client: { label: 'dot' } }, 'a', 'b');
  store.close();
  // 保存値は iv(12)+tag(16)+body。tag 領域（byte 13）を 1 byte 反転すると
  // GCM の認証が不一致になり、本文(body)は保持したまま復元が拒否される。
  // 本文を保持して tag だけを壊すので、authTagLength 無しの実装でも final() で
  // 必ず失敗する（本文ごと消す substr 切り詰めと違い、偽陽性にならない改ざん検知）。
  const db = new DatabaseSync(join(directory, 'grants.sqlite'));
  const row = db.prepare("SELECT rowid, value FROM grants WHERE kind='access'").get();
  const tampered = Buffer.from(row.value);
  tampered[13] ^= 0xff; // tag は byte 12..27（0 始まり）。その内側を反転
  db.prepare('UPDATE grants SET value=? WHERE rowid=?').run(tampered, row.rowid);
  db.close();
  assert.throws(() => open(), /Cannot restore/);
});

test('grant-store は GCM の authTagLength を 16 byte に固定する（切り詰めタグ回帰ガード）', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./grant-store.mjs', import.meta.url), 'utf8');
  // gcm-no-tag-length（secpatrol）対策。Node の現行 runtime は既定でも 16 byte
  // 以外の GCM タグを拒否するが、検査の指摘と旧 runtime 移植性のため
  // createCipheriv/createDecipheriv の双方で authTagLength:16 を明示する。
  // source を回帰ガードし、明示が外れたら（= 指摘が再発する変更）ここで落とす。
  // これは実行時挙動が fix/pre-fix で同一（実測: Node v26 は既定で非 16 byte を拒否）
  // なため behavioral テストでは判別できない回帰を、確実に判別するガードである。
  const gcm = src.split('\n').filter((l) => l.includes("'aes-256-gcm'"));
  assert.ok(gcm.length >= 2, 'aes-256-gcm の構築が 2 か所見つからない');
  for (const line of gcm) assert.match(line, /authTagLength:\s*16/, 'authTagLength:16 が無い: ' + line.trim());
});

test('保存済みの権限設定だけが失われても初期登録として扱わない', async (t) => {
  const { openGrants } = await import('./grant-store.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const directory = mkdtempSync(join(tmpdir(), 'office-auth-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const state = { directory, binding: opaque() };
  const open = (write) => openGrants(state, 'https://example.test',
    new Map([[callback, { label: 'dot', callback, write, learning: write }]]), { access: 30, refresh: 300 });
  const store = open(true);
  store.issue({ client_id: 'one' }, { id: 'one', client: { label: 'dot', write: true } }, 'a', 'b');
  store.close();
  const db = new DatabaseSync(join(directory, 'grants.sqlite'));
  db.exec('DELETE FROM settings');
  db.close();
  assert.throws(() => open(false), /Cannot restore/);
});
