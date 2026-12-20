// Loads the sample data the demo and the web page use: a fake Rentvine API plus
// a sample report export from a "closed" system, synced into one in-memory store.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { Store } from './store.ts';
import { syncConnector } from './sync.ts';
import type { SyncSummary } from './sync.ts';
import type { Connector } from './connector.ts';
import { CsvImportConnector } from './connectors/csv-import.ts';
import { RentvineConnector } from './connectors/rentvine.ts';
import { StubConnector, CATALOG } from './connectors/catalog.ts';
import { startRentvineMock, loadMockData } from '../mock/rentvine-mock.ts';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEMO_TODAY = '2026-12-16'; // fixed so the sample numbers always read the same

export interface Connection { connector: Connector; summary: SyncSummary }
export interface DemoData { store: Store; today: string; connections: Connection[]; close: () => void; /** True when the store already held a seeded demo (a saved file), so nothing was synced again. */ saved: boolean }

/** A little key-value table for the demo itself: whether it's seeded and what day it's on. */
export function demoMeta(store: Store) {
  store.db.exec('CREATE TABLE IF NOT EXISTS demo_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  return {
    get: (k: string) => (store.db.prepare('SELECT value FROM demo_meta WHERE key = ?').get(k) as { value: string } | undefined)?.value,
    set: (k: string, v: string) => { store.db.prepare('INSERT INTO demo_meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v); },
  };
}

/** The last sync summary saved for a connection, for a demo loaded from a saved file. */
function lastSummary(store: Store, connectorId: string): SyncSummary {
  const row = store.db.prepare("SELECT summary FROM sync_runs WHERE connector_id = ? AND summary IS NOT NULL ORDER BY id DESC LIMIT 1").get(connectorId) as { summary: string } | undefined;
  return row ? JSON.parse(row.summary) : { connectorId, runId: 0, status: 'ok', entities: {}, writes: { done: 0, failed: 0 }, failures: [] };
}

/**
 * Loads the sample data. With `file`, it's kept in a SQLite file so changes survive a restart:
 * the first start syncs the samples into it; later starts open it as it was left.
 */
export async function loadDemo(opts: { file?: string } = {}): Promise<DemoData> {
  const mock = await startRentvineMock({ data: loadMockData(join(root, 'sample-data/rentvine/data.json')), accessKey: 'demo-key', secret: 'demo-secret' });
  if (opts.file && opts.file !== ':memory:') mkdirSync(dirname(opts.file), { recursive: true });
  const store = new Store(opts.file ?? ':memory:');
  const meta = demoMeta(store);
  const saved = meta.get('seeded') === 'yes';
  const connectors: Connector[] = [
    new CsvImportConnector({ id: 'oakridge-export', system: 'yardi', path: join(root, 'sample-data/export-from-closed-system'), today: DEMO_TODAY }),
    new RentvineConnector({ id: 'triangle-rentvine', baseUrl: mock.baseUrl, accessKey: 'demo-key', secret: 'demo-secret', pageSize: 2, minIntervalMs: 0, today: DEMO_TODAY }),
    new StubConnector('realpage-site', CATALOG.find((c) => c.system === 'realpage')!),
  ];
  const connections: Connection[] = [];
  for (const c of connectors) connections.push({ connector: c, summary: saved ? lastSummary(store, c.id) : await syncConnector(c, store) });
  return { store, today: (saved && meta.get('today')) || DEMO_TODAY, connections, saved, close: () => { mock.server.close(); store.close(); } };
}
