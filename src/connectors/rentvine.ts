// Rentvine connector: a real REST API that any Rentvine customer can open to a
// vendor by making an API key (no partner fee or approval). Built from
// Rentvine's public docs (docs.rentvine.com), read Dec 16, 2026:
//   base URL  https://{account}.rentvine.com/api/manager
//   auth      HTTP Basic, access key as user, secret as password
//   paging    ?page=&pageSize=, totals in pagination-* response headers
//   limit     120 requests per minute per key
//   values    numbers and ids come back as strings ("1600.00"), times in UTC
// Not yet verified against a live account: needs one customer's key or a trial.
import type { Connector, HealthResult } from '../connector.ts';
import type { CanonicalRecord, EntityType, LeaseStatus } from '../model.ts';
import { canonicalId, source, toCents, toDate, statusFromDates, todayIso } from '../model.ts';

export interface RentvineConfig {
  id: string;
  account?: string;          // subdomain, e.g. "acmeproperties"
  baseUrl?: string;          // override (used for the local mock server)
  accessKey: string;
  secret: string;
  pageSize?: number;
  minIntervalMs?: number;    // spacing between calls to stay under 120/min
  /** Rentvine lease status ids -> our statuses. Unmapped ids fall back to lease dates. */
  leaseStatusMap?: Record<string, LeaseStatus>;
  today?: string;
}

type Json = Record<string, any>;

export class RentvineConnector implements Connector {
  id: string;
  system = 'rentvine';
  label: string;
  route = 'public_api' as const;
  capabilities: Connector['capabilities'] = {
    read: ['property', 'unit', 'resident', 'lease', 'ledger_entry'],
    // Rentvine's API supports creating charges and work orders, but the request
    // shapes weren't in what I could read, so writes stay off until checked on a live key.
    write: [],
  };
  private base: string;
  private auth: string;
  private pageSize: number;
  private minInterval: number;
  private lastCall = 0;
  private leaseCache?: Promise<Json[]>;
  private cfg: RentvineConfig;

  constructor(cfg: RentvineConfig) {
    if (!cfg.baseUrl && !cfg.account) throw new Error('rentvine: set account (subdomain) or baseUrl');
    this.cfg = cfg;
    this.id = cfg.id;
    this.base = (cfg.baseUrl ?? `https://${cfg.account}.rentvine.com/api/manager`).replace(/\/$/, '');
    this.label = `Rentvine API (${cfg.account ?? this.base})`;
    this.auth = 'Basic ' + Buffer.from(`${cfg.accessKey}:${cfg.secret}`).toString('base64');
    this.pageSize = cfg.pageSize ?? 100;
    this.minInterval = cfg.minIntervalMs ?? 550;
  }

  private async get(path: string, params: Record<string, string | number> = {}): Promise<{ body: any; headers: Headers }> {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    for (let attempt = 0; ; attempt++) {
      const wait = this.lastCall + this.minInterval - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastCall = Date.now();
      const res = await fetch(url, { headers: { Authorization: this.auth, Accept: 'application/json' } });
      if (res.status === 429 && attempt < 4) { await sleep(2000 * (attempt + 1)); continue; }
      if (res.status === 401) throw new Error('Rentvine refused the API key (401)');
      if (!res.ok) throw new Error(`Rentvine ${path} returned ${res.status}`);
      return { body: await res.json(), headers: res.headers };
    }
  }

  /** Walks every page of a list/export endpoint. */
  private async all(path: string): Promise<Json[]> {
    const out: Json[] = [];
    for (let page = 1; page < 10_000; page++) {
      const { body, headers } = await this.get(path, { page, pageSize: this.pageSize });
      const rows: Json[] = Array.isArray(body) ? body : [];
      out.push(...rows);
      const last = Number(headers.get('pagination-total-pages') ?? headers.get('pagination-last-page'));
      if (Number.isFinite(last) && last > 0 ? page >= last : rows.length < this.pageSize) break;
    }
    return out;
  }

  private async payments(): Promise<Json[]> {
    try {
      const rows = await this.all('/accounting/transactions/search');
      return rows.map((r) => r.transaction ?? r).filter((t) => /payment/i.test(String(t.transactionType ?? '')) || String(t.transactionTypeID) === '2');
    } catch (e) {
      if (/returned (403|404)/.test((e as Error).message)) return []; // not allowed on this account, or not there
      throw e;
    }
  }

  private leases(): Promise<Json[]> {
    this.leaseCache ??= this.all('/leases/export');
    return this.leaseCache;
  }

  async check(): Promise<HealthResult> {
    this.leaseCache = undefined; // fresh data for each sync
    try {
      await this.get('/properties', { page: 1, pageSize: 1 });
      return { ok: true, detail: 'API key accepted' };
    } catch (e) {
      return { ok: false, detail: (e as Error).message };
    }
  }

  private ref(e: EntityType, ext: unknown): string { return ext === undefined || ext === null || ext === '' ? '' : canonicalId(this.id, e, String(ext)); }
  private src(ext: unknown) { return source(this.system, this.id, String(ext)); }

  async *read(entity: EntityType): AsyncIterable<CanonicalRecord> {
    const today = this.cfg.today ?? todayIso();
    switch (entity) {
      case 'property':
        for (const row of await this.all('/properties/export')) {
          const p = row.property ?? row;
          yield { id: this.ref('property', p.propertyID), source: this.src(p.propertyID), entity, name: p.name ?? '',
            active: p.isActive === undefined ? true : truthy(p.isActive),
            address: { line1: p.address, line2: p.address2, city: p.city, state: p.stateID, postalCode: p.postalCode } };
        }
        return;
      case 'unit':
        for (const row of await this.all('/properties/units/export')) {
          const u = row.unit ?? row;
          const propertyID = u.propertyID ?? row.property?.propertyID;
          yield { id: this.ref('unit', u.unitID), source: this.src(u.unitID), entity, propertyId: this.ref('property', propertyID),
            name: u.name ?? '', beds: numOrUndef(u.beds), baths: numOrUndef(u.fullBaths ?? u.baths), sqft: numOrUndef(u.size ?? u.sqft),
            marketRentCents: toCents(u.rent),
            status: u.isVacant === undefined ? 'unknown' : truthy(u.isVacant) ? 'vacant' : 'occupied' };
        }
        return;
      case 'lease':
        for (const row of await this.leases()) {
          const l = row.lease ?? {};
          const start = toDate(l.startDate);
          const end = toDate(l.endDate);
          const mapped = this.cfg.leaseStatusMap?.[String(l.primaryLeaseStatusID)];
          yield { id: this.ref('lease', l.leaseID), source: this.src(l.leaseID), entity,
            propertyId: this.ref('property', l.propertyID ?? row.property?.propertyID), unitId: this.ref('unit', l.unitID ?? row.unit?.unitID),
            residentIds: (l.tenants ?? []).map((t: Json) => this.ref('resident', t.contactID)).filter(Boolean),
            status: mapped ?? statusFromDates(start, end, today), startDate: start, endDate: end,
            rentCents: toCents(l.rent), // may be absent in the export; rent roll falls back to unit rent
            balanceCents: toCents(row.balances?.unpaidTotalAmount), pastDueCents: toCents(row.balances?.pastDueTotalAmount) };
        }
        return;
      case 'resident': {
        const seen = new Set<string>();
        for (const row of await this.leases()) {
          for (const t of row.lease?.tenants ?? []) {
            const key = String(t.contactID);
            if (seen.has(key)) continue;
            seen.add(key);
            yield { id: this.ref('resident', key), source: this.src(key), entity, fullName: t.name ?? '', email: t.email || undefined, phone: t.phone || undefined };
          }
        }
        return;
      }
      case 'ledger_entry':
        // Open (unpaid) charges come from the lease export. Payments come from the transaction
        // search, so owner statements show real collections. The search's field names are our
        // best reading of the docs and need confirming on a live account; if the account doesn't
        // allow it, we keep the open charges and statements fall back to an estimate.
        for (const t of await this.payments()) {
          const amount = toCents(t.amount);
          if (!amount || amount <= 0 || !t.leaseID) continue;
          yield { id: this.ref('ledger_entry', t.transactionID), source: this.src(t.transactionID), entity, leaseId: this.ref('lease', t.leaseID), kind: 'payment',
            date: toDate(t.datePosted) ?? '', amountCents: amount, category: 'Payment', description: t.description || undefined };
        }
        for (const row of await this.leases()) {
          for (const ch of row.unpaidCharges ?? []) {
            yield { id: this.ref('ledger_entry', ch.transactionID), source: this.src(ch.transactionID), entity,
              leaseId: this.ref('lease', row.lease?.leaseID), kind: 'charge', date: toDate(ch.datePosted) ?? '',
              amountCents: toCents(ch.amount) ?? NaN, paidCents: toCents(ch.amountPaid), category: ch.accountName,
              description: ch.description, isRent: ch.isRent === undefined ? undefined : truthy(ch.isRent) };
          }
        }
        return;
      default:
        return; // work orders: endpoint exists (/maintenance/work-orders); field mapping still to confirm
    }
  }
}

function truthy(v: unknown): boolean { return v === true || v === 1 || v === '1' || v === 'true'; }
function numOrUndef(v: unknown): number | undefined { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) ? undefined : n; }
function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }
