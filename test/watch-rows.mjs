import fs from 'node:fs';
import { mergeRows } from '../plugins/watch/src/heartbeat-lib.mjs';
const [company, out, ...paths] = process.argv.slice(2);
fs.writeFileSync(out, JSON.stringify(mergeRows(company, paths.filter(p => fs.existsSync(p)).map(p => JSON.parse(fs.readFileSync(p))))));
