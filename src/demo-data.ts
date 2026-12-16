// Loads the sample data the demo and the web page use: a fake Rentvine API plus
// a sample report export from a "closed" system, synced into one in-memory store.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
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
export interface DemoData { store: Store; today: string; connections: Connection[]; close: () => void }

export async function loadDemo(): Promise<DemoData> {
  const mock = await startRentvineMock({ data: loadMockData(join(root, 'sample-data/rentvine/data.json')), accessKey: 'demo-key', secret: 'demo-secret' });
  const store = new Store(':memory:');
  const connectors: Connector[] = [
    new CsvImportConnector({ id: 'oakridge-export', system: 'yardi', path: join(root, 'sample-data/export-from-closed-system'), today: DEMO_TODAY }),
    new RentvineConnector({ id: 'triangle-rentvine', baseUrl: mock.baseUrl, accessKey: 'demo-key', secret: 'demo-secret', pageSize: 2, minIntervalMs: 0, today: DEMO_TODAY }),
    new StubConnector('realpage-site', CATALOG.find((c) => c.system === 'realpage')!),
  ];
  const connections: Connection[] = [];
  for (const c of connectors) connections.push({ connector: c, summary: await syncConnector(c, store) });
  return { store, today: DEMO_TODAY, connections, close: () => { mock.server.close(); store.close(); } };
}
