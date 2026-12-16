// Shared data model. Every connector maps its system's records into these shapes.
// Money is stored as integer cents. Dates are ISO strings (YYYY-MM-DD).

export type EntityType = 'property' | 'unit' | 'resident' | 'lease' | 'ledger_entry' | 'work_order';

export const ENTITY_TYPES: EntityType[] = ['property', 'unit', 'resident', 'lease', 'ledger_entry', 'work_order'];

/** Where a record came from. Kept on every record so we can always trace and write back. */
export interface SourceRef {
  system: string;       // e.g. "rentvine", "csv", "yardi"
  connectorId: string;  // the configured connection, e.g. "acme-yardi-export"
  externalId: string;   // the record's id inside that system
}

interface Base {
  id: string;           // canonical id: `${connectorId}/${entity}/${externalId}`
  source: SourceRef;
}

export interface Address { line1?: string; line2?: string; city?: string; state?: string; postalCode?: string }

export interface Property extends Base {
  entity: 'property';
  name: string;
  address: Address;
  active: boolean;
}

export type UnitStatus = 'occupied' | 'vacant' | 'unknown';
export interface Unit extends Base {
  entity: 'unit';
  propertyId: string;
  name: string;
  beds?: number;
  baths?: number;
  sqft?: number;
  marketRentCents?: number;
  status: UnitStatus;
}

export interface Resident extends Base {
  entity: 'resident';
  fullName: string;
  email?: string;
  phone?: string;
}

export type LeaseStatus = 'current' | 'future' | 'past' | 'unknown';
export interface Lease extends Base {
  entity: 'lease';
  propertyId: string;
  unitId: string;
  residentIds: string[];
  status: LeaseStatus;
  startDate?: string;
  endDate?: string;
  rentCents?: number;
  balanceCents?: number;   // total owed now
  pastDueCents?: number;   // part of the balance that is late
}

export type LedgerKind = 'charge' | 'payment' | 'credit';
export interface LedgerEntry extends Base {
  entity: 'ledger_entry';
  leaseId: string;
  kind: LedgerKind;
  date: string;
  amountCents: number;
  paidCents?: number;      // for charges: how much has been paid against it
  category?: string;       // e.g. "Rent", "Late fee"
  description?: string;
  isRent?: boolean;
}

export type WorkOrderStatus = 'open' | 'in_progress' | 'completed' | 'canceled' | 'unknown';
export interface WorkOrder extends Base {
  entity: 'work_order';
  propertyId: string;
  unitId?: string;
  title: string;
  description?: string;
  status: WorkOrderStatus;
  priority?: 'low' | 'normal' | 'high' | 'emergency';
  createdAt?: string;
  completedAt?: string;
}

export type CanonicalRecord = Property | Unit | Resident | Lease | LedgerEntry | WorkOrder;

export function canonicalId(connectorId: string, entity: EntityType, externalId: string | number): string {
  return `${connectorId}/${entity}/${String(externalId)}`;
}

export function source(system: string, connectorId: string, externalId: string | number): SourceRef {
  return { system, connectorId, externalId: String(externalId) };
}

/** "1,600.00", "$1600", 1600 -> 160000. Returns undefined for blank or bad input. */
export function toCents(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 100) : undefined;
  let s = String(value).trim();
  if (s === '') return undefined;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); } // accounting style (12.00)
  s = s.replace(/[$,\s]/g, '');
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1); }
  if (!/^\d+(\.\d+)?$/.test(s)) return undefined;
  const cents = Math.round(parseFloat(s) * 100);
  return negative ? -cents : cents;
}

/** Accepts YYYY-MM-DD, "YYYY-MM-DD HH:MM:SS", or M/D/YYYY. Returns YYYY-MM-DD or undefined. */
export function toDate(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const s = String(value).trim();
  if (s === '' || s.startsWith('0000-00-00')) return undefined;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return undefined;
}

/** Lease status from dates, used when a system's own status codes aren't mapped. */
export function statusFromDates(start: string | undefined, end: string | undefined, today: string): LeaseStatus {
  if (start && start > today) return 'future';
  if (end && end < today) return 'past';
  if (start) return 'current';
  return 'unknown';
}

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}
