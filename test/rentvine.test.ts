import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { RentvineConnector } from '../src/connectors/rentvine.ts';
import { startRentvineMock, loadMockData } from '../mock/rentvine-mock.ts';
import type { Lease, Unit, Resident, LedgerEntry, Property } from '../src/model.ts';
import { root, TODAY } from './helpers.ts';

const data = loadMockData(join(root, 'sample-data/rentvine/data.json'));
async function collect<T>(it: AsyncIterable<unknown>): Promise<T[]> { const out: T[] = []; for await (const r of it) out.push(r as T); return out; }

test('reads and maps every page from the documented export endpoints', async () => {
  const mock = await startRentvineMock({ data, accessKey: 'k', secret: 's' });
  try {
    const c = new RentvineConnector({ id: 'rv', baseUrl: mock.baseUrl, accessKey: 'k', secret: 's', pageSize: 1, minIntervalMs: 0, today: TODAY });
    assert.equal((await c.check()).ok, true);
    const props = await collect<Property>(c.read('property'));
    assert.equal(props.length, 2);
    assert.deepEqual(props[0].address, { line1: '200 Maple Ct', line2: '', city: 'Raleigh', state: 'NC', postalCode: '27606' });
    const units = await collect<Unit>(c.read('unit'));
    assert.equal(units.length, 5);
    assert.equal(mock.calls.filter((p) => p.startsWith('/api/manager/properties/units/export')).length, 5, 'one call per page at pageSize 1');
    const b1 = units.find((u) => u.name === 'B1')!;
    assert.equal(b1.status, 'vacant');
    assert.equal(b1.marketRentCents, 160000);
    assert.equal(b1.propertyId, 'rv/property/11');

    const leases = await collect<Lease>(c.read('lease'));
    const l502 = leases.find((l) => l.source.externalId === '502')!;
    assert.equal(l502.status, 'past', 'status from dates when Rentvine status ids are not mapped');
    assert.equal(l502.balanceCents, 145000);
    assert.equal(l502.pastDueCents, 145000);

    const residents = await collect<Resident>(c.read('resident'));
    assert.equal(residents.length, 5);
    assert.equal(residents.find((r) => r.fullName === 'Drew Ortiz')!.email, undefined, 'empty strings become missing');

    const ledger = await collect<LedgerEntry>(c.read('ledger_entry'));
    const charges = ledger.filter((e) => e.kind === 'charge');
    assert.equal(charges.length, 3);
    const paid = ledger.filter((e) => e.kind === 'payment');
    assert.equal(paid.length, 5, 'payments come from the transaction search; a $0 void is skipped');
    assert.equal(paid.find((p) => p.source.externalId === '80003')!.amountCents, 160000);
    assert.equal(charges.find((x) => x.source.externalId === '70001')!.isRent, true);
    assert.equal(mock.calls.filter((p) => p.startsWith('/api/manager/leases/export')).length, 4, 'lease export fetched once and reused');
  } finally { mock.server.close(); }
});

test('a bad key fails the check instead of syncing nothing', async () => {
  const mock = await startRentvineMock({ data, accessKey: 'k', secret: 's' });
  try {
    const c = new RentvineConnector({ id: 'rv', baseUrl: mock.baseUrl, accessKey: 'k', secret: 'wrong', minIntervalMs: 0 });
    const h = await c.check();
    assert.equal(h.ok, false);
    assert.match(h.detail, /401/);
  } finally { mock.server.close(); }
});

test('backs off and retries when rate limited', async () => {
  const mock = await startRentvineMock({ data, accessKey: 'k', secret: 's', rateLimitFirstCalls: 1 });
  try {
    const c = new RentvineConnector({ id: 'rv', baseUrl: mock.baseUrl, accessKey: 'k', secret: 's', minIntervalMs: 0 });
    assert.equal((await c.check()).ok, true);
    assert.equal(mock.calls.length, 2);
  } finally { mock.server.close(); }
});

test('status ids can be mapped when the customer tells us what they mean', async () => {
  const mock = await startRentvineMock({ data, accessKey: 'k', secret: 's' });
  try {
    const c = new RentvineConnector({ id: 'rv', baseUrl: mock.baseUrl, accessKey: 'k', secret: 's', minIntervalMs: 0, leaseStatusMap: { '2': 'current' } });
    const leases = await collect<Lease>(c.read('lease'));
    assert.ok(leases.every((l) => l.status === 'current'));
  } finally { mock.server.close(); }
});
