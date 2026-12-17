// The one shape every connector follows, whatever system it talks to.
import type { CanonicalRecord, EntityType } from './model.ts';

export type WriteOperation = 'create_work_order' | 'post_charge' | 'update_work_order_status' | 'create_lease' | 'post_payment' | 'renew_lease' | 'deposit_disposition' | 'unit_ready' | 'vendor_bill' | 'vendor_payment';

export interface WriteRequest {
  op: WriteOperation;
  /** Canonical ids the write refers to, e.g. { leaseId } or { propertyId, unitId }. */
  target: Record<string, string>;
  payload: Record<string, unknown>;
}

export interface WriteResult {
  ok: boolean;
  externalId?: string;   // id the target system gave the new record
  error?: string;
}

export interface HealthResult {
  ok: boolean;
  detail: string;
}

/** How we reach the system. Shown in `connectors` so it's clear what each one really is. */
export type Route = 'public_api' | 'partner_api' | 'file_import' | 'not_built';

export interface Connector {
  id: string;            // configured connection id, unique per customer connection
  system: string;        // "rentvine", "csv", "yardi", ...
  label: string;
  route: Route;
  capabilities: { read: EntityType[]; write: WriteOperation[] };
  /** Cheap check that credentials and reachability are fine. */
  check(): Promise<HealthResult>;
  /** Stream every record of one entity type, already mapped into the shared model. */
  read(entity: EntityType): AsyncIterable<CanonicalRecord>;
  /** Push a change back into the source system. Only called for ops listed in capabilities.write. */
  write?(req: WriteRequest): Promise<WriteResult>;
}

export class NotConfiguredError extends Error {}
