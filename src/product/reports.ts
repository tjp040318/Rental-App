// First product layer: one view across every connected system.
// Read-only reports first (rent roll, delinquency, expirations, data checks),
// because they work with any connector and need no write access.
import type { Store } from '../store.ts';
import type { Lease, LedgerEntry, Property, Resident, Unit } from '../model.ts';

export interface RentRollRow {
  system: string; property: string; unit: string; status: string;
  residents: string; leaseStart?: string; leaseEnd?: string; rentCents?: number; balanceCents?: number;
}

function index<T extends { id: string }>(items: T[]): Map<string, T> { return new Map(items.map((i) => [i.id, i])); }

export function rentRoll(store: Store): RentRollRow[] {
  const props = index(store.all<Property>('property'));
  const residents = index(store.all<Resident>('resident'));
  const leases = store.all<Lease>('lease').filter((l) => l.status === 'current');
  const leaseByUnit = new Map<string, Lease>();
  for (const l of leases) leaseByUnit.set(l.unitId, l);
  return store.all<Unit>('unit').map((u) => {
    const l = leaseByUnit.get(u.id);
    return {
      system: u.source.system,
      property: props.get(u.propertyId)?.name ?? '(unknown property)',
      unit: u.name,
      status: l ? 'occupied' : u.status === 'occupied' ? 'occupied (no lease found)' : 'vacant',
      residents: l ? l.residentIds.map((id) => residents.get(id)?.fullName ?? '?').join(', ') : '',
      leaseStart: l?.startDate, leaseEnd: l?.endDate,
      rentCents: l?.rentCents ?? u.marketRentCents,
      balanceCents: l?.balanceCents,
    };
  }).sort((a, b) => a.property.localeCompare(b.property) || a.unit.localeCompare(b.unit, undefined, { numeric: true }));
}

export interface AgingBuckets { current: number; d31_60: number; d61_90: number; over90: number }
export interface DelinquencyRow { system: string; property: string; unit: string; residents: string; owedCents: number; aging: AgingBuckets }

export function delinquency(store: Store, today: string): DelinquencyRow[] {
  const props = index(store.all<Property>('property'));
  const units = index(store.all<Unit>('unit'));
  const residents = index(store.all<Resident>('resident'));
  const charges = store.all<LedgerEntry>('ledger_entry').filter((e) => e.kind === 'charge');
  const byLease = new Map<string, LedgerEntry[]>();
  for (const c of charges) byLease.set(c.leaseId, [...(byLease.get(c.leaseId) ?? []), c]);
  const rows: DelinquencyRow[] = [];
  for (const l of store.all<Lease>('lease')) {
    const aging: AgingBuckets = { current: 0, d31_60: 0, d61_90: 0, over90: 0 };
    let fromLedger = 0;
    for (const c of byLease.get(l.id) ?? []) {
      const open = c.amountCents - (c.paidCents ?? 0);
      if (open <= 0) continue;
      fromLedger += open;
      const days = daysBetween(c.date, today);
      if (days <= 30) aging.current += open; else if (days <= 60) aging.d31_60 += open; else if (days <= 90) aging.d61_90 += open; else aging.over90 += open;
    }
    const owed = fromLedger || l.balanceCents || 0;
    if (owed <= 0) continue;
    if (!fromLedger) aging.current = owed; // no charge detail from this system: show the balance unaged
    rows.push({ system: l.source.system, property: props.get(l.propertyId)?.name ?? '?', unit: units.get(l.unitId)?.name ?? '?',
      residents: l.residentIds.map((id) => residents.get(id)?.fullName ?? '?').join(', '), owedCents: owed, aging });
  }
  return rows.sort((a, b) => b.owedCents - a.owedCents);
}

export interface ExpiringRow { system: string; property: string; unit: string; residents: string; endDate: string; daysLeft: number }

export function expiringLeases(store: Store, today: string, withinDays = 90): ExpiringRow[] {
  const props = index(store.all<Property>('property'));
  const units = index(store.all<Unit>('unit'));
  const residents = index(store.all<Resident>('resident'));
  const leases = store.all<Lease>('lease');
  const futureByUnit = new Set(leases.filter((l) => l.status === 'future').map((l) => l.unitId));
  return leases
    .filter((l) => l.status === 'current' && l.endDate && !futureByUnit.has(l.unitId))
    .map((l) => ({ l, days: daysBetween(today, l.endDate!) }))
    .filter(({ days }) => days >= 0 && days <= withinDays)
    .map(({ l, days }) => ({ system: l.source.system, property: props.get(l.propertyId)?.name ?? '?', unit: units.get(l.unitId)?.name ?? '?',
      residents: l.residentIds.map((id) => residents.get(id)?.fullName ?? '?').join(', '), endDate: l.endDate!, daysLeft: days }))
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

export interface Finding { severity: 'high' | 'medium' | 'low'; system: string; recordId: string; message: string }

/** Problems in the source data. Useful on day one, and the same checks guard a later migration. */
export function dataChecks(store: Store): Finding[] {
  const out: Finding[] = [];
  const props = index(store.all<Property>('property'));
  const units = index(store.all<Unit>('unit'));
  const residents = index(store.all<Resident>('resident'));
  const leases = store.all<Lease>('lease');
  const ledger = store.all<LedgerEntry>('ledger_entry');
  const leaseIds = new Set(leases.map((l) => l.id));
  const currentByUnit = new Map<string, Lease[]>();
  for (const u of units.values()) if (!props.has(u.propertyId)) out.push({ severity: 'high', system: u.source.system, recordId: u.id, message: `unit ${u.name} points to a property we don't have` });
  for (const l of leases) {
    if (!units.has(l.unitId)) out.push({ severity: 'high', system: l.source.system, recordId: l.id, message: 'lease points to a unit we don\'t have' });
    if (l.residentIds.length === 0) out.push({ severity: 'medium', system: l.source.system, recordId: l.id, message: 'lease has no residents' });
    for (const r of l.residentIds) if (!residents.has(r)) out.push({ severity: 'medium', system: l.source.system, recordId: l.id, message: `lease names a resident we don't have (${r})` });
    if (l.status === 'current') currentByUnit.set(l.unitId, [...(currentByUnit.get(l.unitId) ?? []), l]);
    const open = ledger.filter((e) => e.leaseId === l.id && e.kind === 'charge').reduce((s, e) => s + e.amountCents - (e.paidCents ?? 0), 0);
    if (l.balanceCents !== undefined && open > 0 && open !== l.balanceCents) {
      out.push({ severity: 'high', system: l.source.system, recordId: l.id, message: `balance ${money(l.balanceCents)} doesn't match open charges ${money(open)}` });
    }
  }
  for (const [unitId, ls] of currentByUnit) if (ls.length > 1) out.push({ severity: 'high', system: ls[0].source.system, recordId: unitId, message: `${ls.length} current leases on one unit` });
  for (const u of units.values()) {
    const occupied = currentByUnit.has(u.id);
    if (u.status === 'vacant' && occupied) out.push({ severity: 'medium', system: u.source.system, recordId: u.id, message: `unit ${u.name} marked vacant but has a current lease` });
    if (u.status === 'occupied' && !occupied) out.push({ severity: 'medium', system: u.source.system, recordId: u.id, message: `unit ${u.name} marked occupied but has no current lease (holdover or stale status?)` });
  }
  for (const e of ledger) if (!leaseIds.has(e.leaseId)) out.push({ severity: 'medium', system: e.source.system, recordId: e.id, message: 'charge points to a lease we don\'t have' });
  for (const r of residents.values()) if (!r.email && !r.phone) out.push({ severity: 'low', system: r.source.system, recordId: r.id, message: `${r.fullName} has no email or phone` });
  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export function portfolioSummary(store: Store) {
  const units = store.all<Unit>('unit');
  const rr = rentRoll(store);
  const occupied = rr.filter((r) => r.status.startsWith('occupied')).length;
  const bySystem: Record<string, number> = {};
  for (const u of units) bySystem[u.source.system] = (bySystem[u.source.system] ?? 0) + 1;
  return {
    properties: store.all<Property>('property').length,
    units: units.length,
    occupied,
    occupancyPct: units.length ? Math.round((occupied / units.length) * 1000) / 10 : 0,
    unitsBySystem: bySystem,
  };
}

export function money(cents: number | undefined): string {
  if (cents === undefined) return '';
  const sign = cents < 0 ? '-' : '';
  return `${sign}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000);
}
