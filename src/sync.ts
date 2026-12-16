// Sync engine: pull every entity a connector can read, map, check, store,
// then push queued writes back. Same loop for every system.
import { ENTITY_TYPES } from './model.ts';
import type { EntityType } from './model.ts';
import type { Connector } from './connector.ts';
import type { Store } from './store.ts';
import { validate } from './validate.ts';

export interface EntityCounts { created: number; updated: number; unchanged: number; removed: number; rejected: number }
export interface SyncSummary {
  connectorId: string;
  runId: number;
  status: 'ok' | 'partial' | 'failed';
  entities: Partial<Record<EntityType, EntityCounts>>;
  writes: { done: number; failed: number };
  failures: string[];
}

export async function syncConnector(connector: Connector, store: Store, now = () => new Date().toISOString()): Promise<SyncSummary> {
  const runId = store.startRun(connector.id, now());
  const summary: SyncSummary = { connectorId: connector.id, runId, status: 'ok', entities: {}, writes: { done: 0, failed: 0 }, failures: [] };

  const health = await connector.check().catch((e: Error) => ({ ok: false, detail: e.message }));
  if (!health.ok) {
    summary.status = 'failed';
    summary.failures.push(`check failed: ${health.detail}`);
    store.logError(runId, null, null, `check failed: ${health.detail}`);
    store.finishRun(runId, 'failed', summary, now());
    return summary;
  }

  // Parents before children so references resolve in order.
  const order = ENTITY_TYPES.filter((e) => connector.capabilities.read.includes(e));
  for (const entity of order) {
    const counts: EntityCounts = { created: 0, updated: 0, unchanged: 0, removed: 0, rejected: 0 };
    summary.entities[entity] = counts;
    try {
      for await (const record of connector.read(entity)) {
        if (record.entity !== entity) {
          counts.rejected++;
          store.logError(runId, entity, record.source?.externalId ?? null, `connector returned a ${record.entity} while reading ${entity}`);
          continue;
        }
        const issues = validate(record);
        if (issues.length) {
          counts.rejected++;
          store.logError(runId, entity, record.source?.externalId ?? null, issues.join('; '));
          continue;
        }
        counts[store.upsert(record, runId, now())]++;
      }
      // Only a complete pull may mark missing records as removed.
      counts.removed = store.markUnseenRemoved(connector.id, entity, runId, now());
    } catch (e) {
      summary.status = 'partial';
      const msg = `${entity}: ${(e as Error).message}`;
      summary.failures.push(msg);
      store.logError(runId, entity, null, msg);
    }
  }

  // Write-back: product features queue changes; the connector delivers them.
  for (const item of store.pendingWrites(connector.id)) {
    if (!connector.write || !connector.capabilities.write.includes(item.request.op)) {
      store.completeWrite(item.id, { ok: false, error: `${connector.system} connector can't do ${item.request.op}` }, now());
      summary.writes.failed++;
      continue;
    }
    const result = await connector.write(item.request).catch((e: Error) => ({ ok: false, error: e.message }));
    store.completeWrite(item.id, result, now());
    if (result.ok) summary.writes.done++; else summary.writes.failed++;
  }

  if (summary.status === 'ok' && Object.values(summary.entities).some((c) => c && c.rejected > 0)) summary.status = 'partial';
  store.finishRun(runId, summary.status, summary, now());
  return summary;
}
