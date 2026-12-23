import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function paperclip({ base, companyId, boardKey }) {
  const url = new URL('/api/plugins/aioffice.library/api/memory', base);
  if (
    !boardKey ||
    !companyId ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
  )
    throw Error('invalid office configuration');
  url.searchParams.set('companyId', companyId);
  const invoke = async (body) => {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: { authorization: 'Bearer ' + boardKey, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok)
      return {
        status: res.status,
        body: {
          error:
            { 400: 'bad_request', 403: 'forbidden', 404: 'not_found', 409: 'conflict' }[res.status] ||
            'office_error',
        },
      };
    return { status: 200, body: await res.json() };
  };
  const binding = createHash('sha256').update(JSON.stringify([url.href, boardKey])).digest('hex');
  return Object.defineProperty(invoke, 'authBinding', { value: binding });
}

// Launcher installation: keep the owner's credential inside the office.
// Only the fixed program and validated container name are passed in argv.
export function localOffice(container) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(container)) throw Error('invalid container');
  const id = execFileSync('docker', ['inspect', '--type', 'container', '--format', '{{.Id}}', container], {
    encoding: 'utf8',
  }).trim();
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('invalid container id');
  const program = readFileSync(new URL('./inside-office.mjs', import.meta.url), 'utf8');
  const args = ['exec', '-i', id, 'node', '--input-type=module', '-e', program];
  const binding = execFileSync('docker', args, {
    input: JSON.stringify({ bind: true }),
    encoding: 'utf8',
    timeout: 10000,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  if (!/^[a-f0-9]{64}$/.test(binding)) throw Error('invalid office binding');
  const invoke = (body) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        'docker',
        args,
        { timeout: 25000, maxBuffer: 512 * 1024 },
        (err, stdout) => {
          if (err) return reject(Error('office unavailable'));
          try {
            resolve(JSON.parse(stdout));
          } catch {
            reject(Error('invalid office result'));
          }
        },
      );
      child.stdin.on('error', () => reject(Error('office pipe unavailable')));
      child.stdin.end(JSON.stringify({ binding, body }));
    });
  return Object.defineProperty(invoke, 'authBinding', { value: binding });
}
