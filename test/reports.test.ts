import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { syncConnector } from '../src/sync.ts';
import { CsvImportConnector } from '../src/connectors/csv-import.ts';
import { RentvineConnector } from '../src/connectors/rentvine.ts';
import { startRentvineMock, loadMockData } from '../mock/rentvine-mock.ts';
import { rentRoll, delinquency, expiringLeases, dataChecks, portfolioSummary } from '../src/product/reports.ts';
import { root, TODAY } from './helpers.ts';

async function loaded() {
  const mock = await startRentvineMock({ data: loadMockData(join(root, 'sample-data/rentvine/data.json')), accessKey: 'k', secret: 's' });
  const store = new Store();
  await syncConnector(new CsvImportConnector({ id: 'oak', system: 'yardi', path: join(root, 'sample-data/export-from-closed-system'), today: TODAY }), store);
  await syncConnector(new RentvineConnector({ id: 'rv', baseUrl: mock.baseUrl, accessKey: 'k', secret: 's', minIntervalMs: 0, today: TODAY }), store);
  mock.server.close();
  return store;
}

test('one rent roll across both systems', async () => {
  const store = await loaded();
  const rr = rentRoll(store);
  assert.equal(rr.length, 11);
  assert.deepEqual(new Set(rr.map((r) => r.system)), new Set(['yardi', 'rentvine']));
  assert.equal(rr.find((r) => r.property === 'Oak Ridge Apartments' && r.unit === '102')!.residents, 'Sam Patel, Riley Chen');
  const s = portfolioSummary(store);
  assert.equal(s.units, 11);
  assert.equal(s.properties, 3);
});

test('delinquency ages open charges by days past posting', async () => {
  const store = await loaded();
  const d = delinquency(store, TODAY);
  const oak102 = d.find((r) => r.unit === '102')!;
  assert.equal(oak102.owedCents, 187500);
  assert.equal(oak102.aging.d31_60, 187500); // posted Nov 1 and Nov 6, 40-45 days before Dec 16
  const a2 = d.find((r) => r.unit === 'A2')!;
  assert.equal(a2.aging.over90, 145000); // Sept charges
  assert.equal(d[0].owedCents, 220000, 'largest first');
});

test('expirations skip units with a future lease already signed', async () => {
  const store = await loaded();
  const e = expiringLeases(store, TODAY, 30);
  assert.deepEqual(e.map((x) => x.unit), ['202', '1']);
});

test('data checks find the planted problems', async () => {
  const store = await loaded();
  const f = dataChecks(store).map((x) => x.message);
  assert.ok(f.some((m) => m.includes("balance $150.00 doesn't match open charges $75.00")));
  assert.ok(f.some((m) => m.includes('unit 201 marked vacant but has a current lease')));
  assert.ok(f.some((m) => m.includes('unit A2 marked occupied but has no current lease')));
  assert.ok(f.some((m) => m.includes('Riley Chen has no email or phone')));
});
