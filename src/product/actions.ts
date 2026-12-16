// Write-back. A feature never calls a vendor directly: it queues a change against
// the system that owns the record, and the next sync delivers it. That keeps each
// customer's own system the record of truth while they still run it.
import type { Store } from '../store.ts';
import type { CanonicalRecord, Unit } from '../model.ts';

export function queueWorkOrder(store: Store, unitId: string, title: string, description: string, priority: 'low' | 'normal' | 'high' | 'emergency' = 'normal', now = new Date().toISOString()): number {
  const unit = store.get<Unit>(unitId);
  if (!unit) throw new Error(`no unit ${unitId}`);
  return store.enqueueWrite(unit.source.connectorId, {
    op: 'create_work_order',
    target: { propertyId: unit.propertyId, unitId: unit.id, propertyExternalId: externalOf(store, unit.propertyId), unitExternalId: unit.source.externalId },
    payload: { title, description, priority },
  }, now);
}

export function queueCharge(store: Store, leaseId: string, amountCents: number, category: string, date: string, now = new Date().toISOString()): number {
  const lease = store.get<CanonicalRecord>(leaseId);
  if (!lease) throw new Error(`no lease ${leaseId}`);
  return store.enqueueWrite(lease.source.connectorId, {
    op: 'post_charge',
    target: { leaseId, leaseExternalId: lease.source.externalId },
    payload: { amountCents, category, date },
  }, now);
}

function externalOf(store: Store, id: string): string { return store.get<CanonicalRecord>(id)?.source.externalId ?? ''; }
