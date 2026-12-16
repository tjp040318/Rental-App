// One command, no setup: starts a fake Rentvine API, loads a sample report export
// from a "closed" system, syncs both into one store, and prints the combined view.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Store } from './store.ts';
import { syncConnector } from './sync.ts';
import { CsvImportConnector } from './connectors/csv-import.ts';
import { RentvineConnector } from './connectors/rentvine.ts';
import { StubConnector, CATALOG } from './connectors/catalog.ts';
import { startRentvineMock, loadMockData } from '../mock/rentvine-mock.ts';
import { queueWorkOrder } from './product/actions.ts';
import { printAll } from './views.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TODAY = '2026-12-16'; // fixed so the sample numbers always read the same

const mock = await startRentvineMock({ data: loadMockData(join(root, 'sample-data/rentvine/data.json')), accessKey: 'demo-key', secret: 'demo-secret' });
const store = new Store(':memory:');
const connectors = [
  new CsvImportConnector({ id: 'oakridge-export', system: 'yardi', path: join(root, 'sample-data/export-from-closed-system'), today: TODAY }),
  new RentvineConnector({ id: 'triangle-rentvine', baseUrl: mock.baseUrl, accessKey: 'demo-key', secret: 'demo-secret', pageSize: 2, minIntervalMs: 0, today: TODAY }),
  new StubConnector('realpage-site', CATALOG.find((c) => c.system === 'realpage')!),
];

console.log('Syncing...');
for (const c of connectors) {
  const s = await syncConnector(c, store);
  const counts = Object.entries(s.entities).map(([e, n]) => `${e} ${n!.created}`).join(', ');
  console.log(`  ${c.label}: ${s.status}${counts ? ` (${counts})` : ''}${s.failures.length ? `\n    ${s.failures.join('\n    ')}` : ''}`);
}

printAll(store, TODAY);

// Write-back: queue a work order on a unit that came from the file export.
queueWorkOrder(store, 'oakridge-export/unit/oak1-102', 'Leaking kitchen faucet', 'Reported by resident', 'normal', TODAY);
const again = await syncConnector(connectors[0], store);
console.log(`\nWrite-back test: queued a work order for Oak Ridge 102. Done ${again.writes.done}, failed ${again.writes.failed}`);
console.log('  (expected to fail: a file export is read-only. On Rentvine or AppFolio Max it would post through their API.)');

mock.server.close();
store.close();
