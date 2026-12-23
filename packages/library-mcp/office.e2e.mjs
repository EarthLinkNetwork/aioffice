// 隔離した試験用の AI Office 内から実行。既存データを変更しない。
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { paperclip, localOffice } from './office.mjs';
import { createGateway } from './gateway.mjs';
import { libraryTurn, mcpCall } from './turn.mjs';
import { digest } from './oauth.mjs';

const container = process.env.LIBRARY_CONTAINER;
const { token: boardKey } = container
  ? {}
  : JSON.parse(readFileSync(process.env.LIBRARY_BOARD_KEY_FILE, 'utf8'));
const { companyId } = container ? {} : JSON.parse(readFileSync(process.env.LIBRARY_OFFICE_FILE, 'utf8'));
const base = process.env.LIBRARY_BASE;
const invoke = container ? localOffice(container) : paperclip({ base, companyId, boardKey });
const http = createServer();
await new Promise((r) => http.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + http.address().port;
const clients = ['sdk-a', 'sdk-b'].map((label) => ({
  label,
  write: true,
  key: randomBytes(32).toString('hex'),
}));
http.on(
  'request',
  createGateway({
    origin,
    invoke,
    clients: clients.map(({ label, write, key }) => ({ label, write, hash: digest(key) })),
  }).app,
);
const [first, second] = clients;
const mcp = new Client({ name: first.label, version: '1' });
const api = async (name, body) => {
  const response = await fetch(origin + '/v1/' + name, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + second.key, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  return response.json();
};
const tool = async (name, args) => {
  const result = await mcp.callTool({ name, arguments: args });
  assert.ok(!result.isError, result.structuredContent?.error);
  return result.structuredContent;
};
try {
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      requestInit: { headers: { authorization: 'Bearer ' + first.key } },
    }),
  );
  const marker = 'sample' + Array.from(randomBytes(12), (x) => String.fromCharCode(97 + (x % 26))).join('');
  const note = { title: marker, text: '読書会は日曜', source: '会報' };
  const { id, revision } = await tool('remember', { ...note, key: marker });
  assert.equal((await api('search', { query: marker })).results[0].id, id);
  assert.equal((await api('fetch', { id })).client, first.label);
  const b = await api('correct', { ...note, id, revision, text: '読書会は水曜' });
  assert.equal(b.revision, 2);
  const revised = await tool('fetch', { id });
  assert.equal(revised.text, '読書会は水曜');
  assert.equal(revised.client, second.label);
  const another = await api('remember', { ...note, key: marker });
  assert.ok((await tool('search', { query: marker })).results.some((x) => x.id === another.id));
  const wide = marker.replace(/[a-z]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0xfee0));
  await api('remember', { ...note, key: 'wide' + marker, title: '幅' + wide });
  const matched = await api('learn', {
    title: '幅' + marker, text: note.text, kind: 'decision', intent: 'record', source: note.source,
  });
  assert.equal(matched.state, 'unchanged');
  const topic = '期限' + marker;
  const turn = (message, call) =>
    libraryTurn({
      message,
      query: topic,
      call,
      source: '本人の会話',
      answer: async (rows) => rows.find((r) => r.title === topic)?.text,
    });
  const firstTurn = await turn('今後、' + topic + 'は30日に決定。', mcpCall(mcp));
  assert.equal(firstTurn.changes[0].state, 'created');
  const secondTurn = await turn('訂正、' + topic + 'は45日に変更。', api);
  assert.equal(secondTurn.answer, '30日');
  assert.equal(secondTurn.changes[0].state, 'updated');
  const conflict = await turn('今後、' + topic + 'は60日に決定。', mcpCall(mcp));
  assert.equal(conflict.answer, '45日');
  assert.equal(conflict.changes[0].state, 'pending');
  const reviewId = conflict.changes[0].id;
  const pending = await invoke({ op: 'pending' });
  assert.ok(
    pending.body.items.some((p) => p.id === reviewId && p.current.text === '45日' && p.text === '60日'),
  );
  assert.equal((await turn(topic + 'は？', api)).answer, '45日');
  const decision = { op: 'decide', id: reviewId, choice: 'accept' };
  assert.equal((await invoke(decision)).body.revision, 3);
  assert.equal((await invoke(decision)).body.revision, 3);
  assert.equal((await turn(topic + 'は？', mcpCall(mcp))).answer, '60日');
  console.log(
    'PASS recall, automatic capture, explicit update, pending isolation, board acceptance and retry, revision 3',
  );
  if (!container) {
    const res = await fetch(
      base + '/api/plugins/aioffice.library/api/search?' + new URLSearchParams({ companyId, q: marker }),
      { headers: { authorization: 'Bearer ' + boardKey } },
    );
    assert.equal(res.status, 200);
    assert.ok((await res.json()).results.some((x) => x.id === id && x.revision === 2));
    console.log('PASS authenticated office search');
  }
  console.log('PASS MCP → REST → MCP, REST → MCP, revision 2');
} finally {
  await mcp.close();
  http.close();
}
