import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createGateway } from './gateway.mjs';

const opaque = () => randomBytes(32).toString('base64url');
const digest = (x) => createHash('sha256').update(x).digest('hex');
const callback = 'https://example.test/oauth/callback';
async function fixture(t) {
  const appServer = (await import('node:http')).createServer();
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  t.after(() => appServer.close());
  const origin = 'http://127.0.0.1:' + appServer.address().port;
  const dot = opaque(),
    muse = opaque(),
    read = opaque(),
    calls = [];
  const gateway = createGateway({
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
  });
  appServer.on('request', gateway.app);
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
  return { origin, dot, muse, read, calls, connect, post, gateway };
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
