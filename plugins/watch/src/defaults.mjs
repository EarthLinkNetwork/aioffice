import { LIMITS as deadline } from './deadline-watch-lib.mjs';
import { LIMITS as proof } from './send-proof-watch-lib.mjs';
export const defaults = {
  common: { maxAgeMs: 3600000, replyMs: 20000, decisionLimit: 100, pageSize: 500, secretaryName: '秘書', supportName: 'サポート窓口', maxRecords: 500, timeoutMs: 30000 },
  deadline,
  'send-proof': proof,
  'external-done': { close: 5, notify: 5, wake: 3, wakeDay: 10, reject: 5, prRead: 10, linkRead: 20, deskRead: 30, recheck: 3, recheckDay: 8 },
};
export const schedules = { deadline: '7,22,37,52 * * * *', 'send-proof': '*/15 * * * *', 'external-done': '7,37 * * * *' };
