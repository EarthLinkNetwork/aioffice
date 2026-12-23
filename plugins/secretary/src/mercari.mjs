// 出品者の取引を読む追加手順。本人の接続の get_profile / list_my_transactions だけを渡す。
import { commerceDecision, instant, validScope } from './commerce.mjs';

const stages = new Map([
  ['wait_payment', 'awaiting_payment'], ['wait_shipping', 'awaiting_shipping'],
  ['wait_review', 'awaiting_buyer_review'], ['wait_done', 'awaiting_seller_review'],
]);

export async function readMercari({ scope, getProfile, listMyTransactions }) {
  if (!validScope(scope) || scope.role !== 'seller' || scope.service !== 'mercari') return [];
  try {
    if ((await getProfile({})).id !== scope.accountId) return [];
    const seen = new Set();
    let cursor, match;
    do {
      const page = await listMyTransactions(cursor ? { cursor } : {});
      if (!Array.isArray(page.transactions) || !Number.isFinite(instant(page.as_of))) return [];
      for (const row of page.transactions) {
        if (row.listing_id !== scope.transactionId) continue;
        const kind = stages.get(row.transaction_status);
        if (match || !kind || typeof row.transaction_url !== 'string') return [];
        const url = new URL(row.transaction_url);
        if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
          || url.pathname !== '/transaction/' + scope.transactionId) return [];
        match = { ...scope, source: 'service', kind, observedAt: page.as_of, ref: row.transaction_url };
      }
      cursor = page.next_cursor;
      if (cursor != null && (typeof cursor !== 'string' || !cursor.trim() || seen.has(cursor))) return [];
      seen.add(cursor);
    } while (cursor);
    if (!match || (await getProfile({})).id !== scope.accountId) return [];
    return [match];
  } catch {
    // 生のエラーには接続情報や取引の内容が入り得る。
    return [];
  }
}

// 道具を直接渡せない担当は、その場で取った同一接続の応答を標準入力で渡す。
// 古い証跡、予定、本人の申告を「今回の取引先の応答」として受け付けない。
async function inspect({ scope, before, after, pages, question, history = [], events = [] }) {
  if (!Array.isArray(pages) || !Array.isArray(events) || events.some(e => e.source === 'service')) return null;
  let index = 0, checked = false;
  const facts = await readMercari({ scope,
    getProfile: () => { if (checked) return after; checked = true; return before; },
    listMyTransactions: () => pages[index++],
  });
  if (!facts.length || index !== pages.length) return null;
  const result = commerceDecision({ scope, question, history, facts: [...events, ...facts] });
  return result.service ? result : null;
}

if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  let result;
  try {
    const input = await import('node:fs');
    result = await inspect(JSON.parse(input.readFileSync(0, 'utf8')));
  } catch { /* 不完全な入力は取引未確認と同じ扱い */ }
  process.stdout.write(JSON.stringify(result ?? { state: 'unverified', closeQuestion: false }) + '\n');
  if (!result) process.exitCode = 1;
}
