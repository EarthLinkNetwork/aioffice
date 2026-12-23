// This helper runs only inside the launcher container. No URL, credential or
// company supplied by an external client is used here.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const { token } = JSON.parse(readFileSync('/data/aioffice/board-key.json', 'utf8'));
const { companyId } = JSON.parse(readFileSync('/data/aioffice/state.json', 'utf8'));
if (!companyId || !token) process.exit(1);
const binding = createHash('sha256').update(JSON.stringify([companyId, token])).digest('hex');
const input = JSON.parse(readFileSync(0, 'utf8'));
if (input.bind === true) {
  process.stdout.write(binding);
  process.exit(0);
}
if (input.binding !== binding) process.exit(1);
const endpoint = new URL('/api/plugins/aioffice.library/api/memory', 'http://127.0.0.1:3101');
endpoint.searchParams.set('companyId', companyId);
const res = await fetch(endpoint, {
  method: 'POST',
  redirect: 'error',
  signal: AbortSignal.timeout(20000),
  headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
  body: JSON.stringify(input.body),
});
const body = res.ok
  ? await res.json()
  : {
      error:
        { 400: 'bad_request', 403: 'forbidden', 404: 'not_found', 409: 'conflict' }[res.status] || 'office_error',
    };
process.stdout.write(JSON.stringify({ status: res.status, body }));
