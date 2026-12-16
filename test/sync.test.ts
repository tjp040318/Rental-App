import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { syncConnector } from '../src/sync.ts';
import type { Connector, WriteRequest } from '../src/connector.ts';
import type { CanonicalRecord, EntityType, Property, Unit } from '../src/model.ts';
import { queueWorkOrder, queueCharge } from '../src/product/actions.ts';

/** In-memory connector whose data we can change between syncs. */
class FakeConnector implements Connector {
  id = 'fake'; system = 'fake'; label = 'fake'; route = 'public_api' as const;
  capabilities = { read: ['property', 'unit'] as EntityType[], write: ['create_work_order'] as WriteRequest['op'][] };
  props: Property[] = [];
  units: Unit[] = [];
  written: WriteRequest[] = [];
  async check() { return { ok: true, detail: '' }; }
  async *read(e: EntityType): AsyncIterable<CanonicalRecord> { yield* (e === 'property' ? this.props : this.units); }
  async write(req: WriteRequest) { this.written.push(req); return { ok: true, externalId: 'wo-1' }; }
}
const prop = (id: string, name: string): Property => ({ id: `fake/property/${id}`, entity: 'property', source: { system: 'fake', connectorId: 'fake', externalId: id }, name, active: true, address: {} });
const unit = (id: string, propId: string, name = id): Unit => ({ id: `fake/unit/${id}`, entity: 'unit', source: { system: 'fake', connectorId: 'fake', externalId: id }, propertyId: `fake/property/${propId}`, name, status: 'vacant' });

test('second sync sees no change; edits and removals are tracked', async () => {
  const store = new Store();
  const c = new FakeConnector();
  c.props = [prop('1', 'A'), prop('2', 'B')];
  c.units = [unit('u1', '1'), unit('u2', '2')];
  let s = await syncConnector(c, store);
  assert.deepEqual(s.entities.property, { created: 2, updated: 0, unchanged: 0, removed: 0, rejected: 0 });

  s = await syncConnector(c, store);
  assert.equal(s.entities.property!.unchanged, 2);

  c.props = [prop('1', 'A renamed')];
  s = await syncConnector(c, store);
  assert.equal(s.entities.property!.updated, 1);
  assert.equal(s.entities.property!.removed, 1);
  assert.deepEqual(store.all<Property>('property').map((p) => p.name), ['A renamed']);
  assert.equal(store.all<Property>('property', { includeRemoved: true }).length, 2, 'removed records are kept, just hidden');
});

test('invalid records are rejected and logged, the rest still load', async () => {
  const store = new Store();
  const c = new FakeConnector();
  c.props = [prop('1', 'A'), prop('2', '')];
  const s = await syncConnector(c, store);
  assert.equal(s.status, 'partial');
  assert.equal(s.entities.property!.created, 1);
  assert.equal(s.entities.property!.rejected, 1);
  assert.match(store.errors(s.runId)[0].message, /no name/);
});

test('a failed check stops the sync before anything is touched', async () => {
  const store = new Store();
  const c = new FakeConnector();
  c.check = async () => ({ ok: false, detail: 'bad key' });
  const s = await syncConnector(c, store);
  assert.equal(s.status, 'failed');
  assert.equal(store.all('property').length, 0);
});

test('queued writes go to the owning system; unsupported ones fail cleanly', async () => {
  const store = new Store();
  const c = new FakeConnector();
  c.props = [prop('1', 'A')];
  c.units = [unit('u1', '1', '101')];
  await syncConnector(c, store);
  queueWorkOrder(store, 'fake/unit/u1', 'Leak', 'Under sink', 'high');
  store.enqueueWrite('fake', { op: 'post_charge', target: {}, payload: {} }, new Date().toISOString());
  const s = await syncConnector(c, store);
  assert.deepEqual(s.writes, { done: 1, failed: 1 });
  assert.equal(c.written[0].target.unitExternalId, 'u1');
  assert.equal(c.written[0].target.propertyExternalId, '1');
  assert.deepEqual(store.pendingWrites('fake'), []);
  assert.throws(() => queueCharge(store, 'fake/lease/none', 100, 'Rent', '2026-12-01'));
});
