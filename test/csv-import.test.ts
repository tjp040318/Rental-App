import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CsvImportConnector } from '../src/connectors/csv-import.ts';
import type { Lease, Unit, LedgerEntry } from '../src/model.ts';
import { root, TODAY } from './helpers.ts';

const conn = () => new CsvImportConnector({ id: 'x', system: 'yardi', path: join(root, 'sample-data/export-from-closed-system'), today: TODAY });

async function collect<T>(it: AsyncIterable<unknown>): Promise<T[]> { const out: T[] = []; for await (const r of it) out.push(r as T); return out; }

test('finds the files named in mapping.json', async () => {
  const c = conn();
  assert.deepEqual(c.capabilities.read, ['property', 'unit', 'resident', 'lease', 'ledger_entry']);
  assert.equal((await c.check()).ok, true);
});

test('maps renamed columns and value labels', async () => {
  const units = await collect<Unit>(conn().read('unit'));
  assert.equal(units.length, 6, 'total row is skipped');
  const u = units.find((x) => x.name === '102')!;
  assert.equal(u.id, 'x/unit/oak1-102');
  assert.equal(u.propertyId, 'x/property/oak1');
  assert.equal(u.marketRentCents, 182500);
  assert.equal(u.status, 'occupied');
  assert.equal(units.find((x) => x.name === '103')!.status, 'vacant');

  const leases = await collect<Lease>(conn().read('lease'));
  const l = leases.find((x) => x.source.externalId === 'L-5002')!;
  assert.deepEqual(l.residentIds, ['x/resident/r101', 'x/resident/r102']);
  assert.equal(l.startDate, '2026-07-15');
  assert.equal(l.status, 'current');
  assert.equal(leases.find((x) => x.source.externalId === 'L-5004')!.status, 'current', 'Notice maps to current');
  assert.equal(leases.find((x) => x.source.externalId === 'L-5004')!.balanceCents, -5000);

  const ledger = await collect<LedgerEntry>(conn().read('ledger_entry'));
  const charges = ledger.filter((e) => e.kind === 'charge');
  assert.equal(charges[0].leaseId, 'x/lease/L-5002');
  assert.equal(charges[0].date, '2026-11-01');
  const paid = ledger.filter((e) => e.kind === 'payment');
  assert.equal(paid.length, 8, 'the receipts report comes in as payments');
  assert.deepEqual([paid[0].leaseId, paid[0].date, paid[0].amountCents, paid[0].description], ['x/lease/L-5001', '2026-11-01', 142500, 'ACH']);
});

test('check fails clearly on a missing folder', async () => {
  const c = new CsvImportConnector({ id: 'y', path: '/nope' });
  const h = await c.check();
  assert.equal(h.ok, false);
  assert.match(h.detail, /not found/);
});
