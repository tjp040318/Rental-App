// Owner contracts: what the management company charges each property's owner. Statements use
// these instead of one flat rate. Sample owners and terms are made up; set real ones per owner.
import type { DatabaseSync } from 'node:sqlite';
import type { Ops } from './leasing.ts';
import { WorkflowError } from './leasing.ts';
import type { Property } from '../model.ts';

export type FeeKind = 'percent' | 'per_home';
export interface OwnerContract {
  propertyId: string;
  owner: string;
  feeKind: FeeKind;
  /** Percent of rent collected, in hundredths of a percent (600 = 6%), or cents per rented home. */
  feeRate: number;
  minimumCents: number;
  /** Charged once for each new lease signed in the month. */
  leasingFeeCents: number;
  /** Added on top of repair bills, in hundredths of a percent (1000 = 10%). */
  repairMarkup: number;
  updatedBy?: string;
  updatedAt?: string;
}

export class OwnerStore {
  db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS owner_contracts (property_id TEXT PRIMARY KEY, owner TEXT NOT NULL, fee_kind TEXT NOT NULL, fee_rate INTEGER NOT NULL,
      minimum_cents INTEGER NOT NULL, leasing_fee_cents INTEGER NOT NULL, repair_markup INTEGER NOT NULL, updated_by TEXT, updated_at TEXT)`);
  }
  get(propertyId: string): OwnerContract | undefined {
    const r = this.db.prepare('SELECT * FROM owner_contracts WHERE property_id = ?').get(propertyId) as Record<string, never> | undefined;
    return r && { propertyId: r.property_id, owner: r.owner, feeKind: r.fee_kind, feeRate: r.fee_rate, minimumCents: r.minimum_cents, leasingFeeCents: r.leasing_fee_cents, repairMarkup: r.repair_markup, updatedBy: r.updated_by ?? undefined, updatedAt: r.updated_at ?? undefined };
  }
  save(k: OwnerContract): void {
    this.db.prepare(`INSERT INTO owner_contracts VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(property_id) DO UPDATE SET owner=excluded.owner, fee_kind=excluded.fee_kind, fee_rate=excluded.fee_rate,
      minimum_cents=excluded.minimum_cents, leasing_fee_cents=excluded.leasing_fee_cents, repair_markup=excluded.repair_markup, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .run(k.propertyId, k.owner, k.feeKind, k.feeRate, k.minimumCents, k.leasingFeeCents, k.repairMarkup, k.updatedBy ?? null, k.updatedAt ?? null);
  }
}

const stores = new WeakMap<object, OwnerStore>();
export function owners(x: Ops): OwnerStore {
  let s = stores.get(x.store.db);
  if (!s) { s = new OwnerStore(x.store.db); stores.set(x.store.db, s); }
  return s;
}

/** Used when a property has no contract yet, and said so on the statement. */
export const DEFAULT_CONTRACT: Omit<OwnerContract, 'propertyId' | 'owner'> = { feeKind: 'percent', feeRate: 800, minimumCents: 0, leasingFeeCents: 0, repairMarkup: 0 };

export function contractFor(x: Ops, p: Property): { contract: OwnerContract; isDefault: boolean } {
  const k = owners(x).get(p.id);
  return k ? { contract: k, isDefault: false } : { contract: { propertyId: p.id, owner: 'Owner not set', ...DEFAULT_CONTRACT }, isDefault: true };
}

/** The management fee for a month, from a contract. */
export function managementFee(k: OwnerContract, collectedCents: number, rentedHomes: number): number {
  const raw = k.feeKind === 'percent' ? Math.round((collectedCents * k.feeRate) / 10000) : k.feeRate * rentedHomes;
  return Math.max(raw, k.minimumCents);
}

export function saveContract(x: Ops, k: OwnerContract, by: string): OwnerContract {
  if (!k.owner.trim()) throw new WorkflowError('Enter the owner\'s name.');
  if (k.feeKind === 'percent' && (k.feeRate < 0 || k.feeRate > 3000)) throw new WorkflowError('A management fee over 30% looks like a typo. Check it and try again.');
  if (k.feeKind === 'per_home' && (k.feeRate < 0 || k.feeRate > 100000)) throw new WorkflowError('A fee over $1,000 per home looks like a typo. Check it and try again.');
  if (k.repairMarkup < 0 || k.repairMarkup > 5000) throw new WorkflowError('A repair markup over 50% looks like a typo.');
  if (k.minimumCents < 0 || k.leasingFeeCents < 0) throw new WorkflowError('Amounts can\'t be negative.');
  const saved = { ...k, owner: k.owner.trim(), updatedBy: by, updatedAt: x.now() };
  owners(x).save(saved);
  return saved;
}

/** Made-up owners and terms for the sample properties, by name, so the demo shows each kind of contract. */
export function seedOwners(x: Ops): void {
  const sample: Record<string, Omit<OwnerContract, 'propertyId'>> = {
    'Oak Ridge Apartments': { owner: 'Oak Ridge Holdings LLC', feeKind: 'percent', feeRate: 700, minimumCents: 50000, leasingFeeCents: 25000, repairMarkup: 1000 },
    'Maple Court': { owner: 'Triangle Owners LLC', feeKind: 'per_home', feeRate: 9500, minimumCents: 0, leasingFeeCents: 30000, repairMarkup: 0 },
    'Pine Hollow Townhomes': { owner: 'Triangle Owners LLC', feeKind: 'percent', feeRate: 850, minimumCents: 25000, leasingFeeCents: 0, repairMarkup: 500 },
  };
  for (const p of x.store.all<Property>('property')) {
    const s = sample[p.name];
    if (s && !owners(x).get(p.id)) owners(x).save({ propertyId: p.id, ...s, updatedBy: 'Sample data', updatedAt: `${x.today}T08:00` });
  }
}

export const feeLabel = (k: OwnerContract) => k.feeKind === 'percent' ? `${k.feeRate / 100}% of rent collected` : `$${(k.feeRate / 100).toFixed(2)} per rented home`;
