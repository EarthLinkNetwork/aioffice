import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { paperclip, localOffice } from './office.mjs';
import { createGateway } from './gateway.mjs';

const { LIBRARY_CONFIG, LIBRARY_BOARD_KEY_FILE } = process.env;
const config = JSON.parse(readFileSync(LIBRARY_CONFIG, 'utf8'));

const { origin, clients, base, companyId, port } = config;
const invoke = config.container
  ? localOffice(config.container)
  : paperclip({ base, companyId, boardKey: JSON.parse(readFileSync(LIBRARY_BOARD_KEY_FILE, 'utf8')).token });
const { app, approve } = createGateway({ origin, clients, invoke });
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('invalid port');
app.listen(port, '127.0.0.1', () => console.log('AI Office Library ready'));
createInterface({ input: process.stdin }).on('line', (line) => {
  const request = /^approve ([0-9a-f]{24})$/.exec(line)?.[1];
  console.log(request && approve(request) ? 'Approved' : 'Unknown or expired request');
});
