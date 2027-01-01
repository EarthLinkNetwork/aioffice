import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const version = '2026.1221.0';
const original = '88b1e162a423de2812446244d5f131dc0654a743ca003109aa543591ecef99c8';
const patched = '9d6c65c097c088e6ba88d36320abdccf6f557e3f8714ebaaf2e92fec60a41624';
const hash = s => createHash('sha256').update(s).digest('hex');

// @paperclipai/server (MIT). Only replace the bounded section of this exact release.
export function transform(source) {
  if (hash(source) !== original) throw Error('Unexpected decision-retention source');
  const start = source.indexOf('        const sourceIds = unique.map');
  const end = source.indexOf('            const byKey = new Map', start);
  if (start < 0 || end < start) throw Error('Missing syncItems anchors');
  return source.slice(0, start) + `        // AI Office: bound parameters across all reads and writes (4 per insert).
        const batchSize = 2048;
        const sourceIds = [...new Set(unique.map(item => item.subject.id))];
        async function select(connection) {
            const result = [];
            for (let i = 0; i < sourceIds.length; i += batchSize) {
                const ids = sourceIds.slice(i, i + batchSize);
                const part = await connection.select().from(decisionRetention).where(and(
                    eq(decisionRetention.companyId, companyId), inArray(decisionRetention.sourceId, ids)));
                for (const row of part) result.push(row);
            }
            return result;
        }
        // Preserve the single snapshot of the original query across pages.
        const initialRows = sourceIds.length <= batchSize ? await select(db)
            : await db.transaction(select, { isolationLevel: "repeatable read", accessMode: "read only" });
` + source.slice(source.indexOf('        const initialByKey', start), source.indexOf('            const select = ()', start)) +
`            // Serialize sync writers before signalling work, including reversed input order.
            await tx.execute(sql\`select pg_advisory_xact_lock(hashtextextended('decision-retention-sync:' || \${companyId}::uuid::text, 0))\`);
            let rows = await select(tx);
            const existing = new Set(rows.map(row => sourceKey(row.sourceKind, row.sourceId)));
            const missing = unique.filter(item => !existing.has(itemSourceKey(item)));
            for (let i = 0; i < missing.length; i += batchSize) {
                const part = missing.slice(i, i + batchSize);
                for (const item of part)
                    await notifyRetentionWork(tx, item.sourceKind, { companyId, sourceId: item.subject.id });
                await tx.insert(decisionRetention).values(part.map(item => ({
                    companyId, sourceKind: item.sourceKind, sourceId: item.subject.id, sourceActivityAt: new Date(item.activityAt),
                }))).onConflictDoNothing({ target: [decisionRetention.companyId, decisionRetention.sourceKind, decisionRetention.sourceId] });
            }
            if (missing.length) rows = await select(tx);
` + source.slice(end);
}

export function verifyRuntime(root, expectedVersion, apply = false, read = readFileSync) {
  if (expectedVersion !== version) throw Error('Unsupported retention version');
  for (const name of ['paperclipai', '@paperclipai/server']) {
    const pkg = JSON.parse(read(join(root, name, 'package.json'), 'utf8'));
    if (pkg.name !== name || pkg.version !== version) throw Error('Runtime package mismatch');
  }
  const file = join(root, '@paperclipai/server/dist/services/decision-retention.js');
  const source = read(file, 'utf8');
  const result = apply ? transform(source) : source;
  if (hash(result) !== patched) throw Error('Retention digest mismatch');
  if (apply) writeFileSync(file, result);
  return patched;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(verifyRuntime(process.argv[2], version, process.argv[3] === '--apply'));
}
