// File-import connector. The way in for systems that are closed or costly to
// connect to (Yardi, RealPage, MRI...): the customer exports reports, drops
// them in a folder (later: SFTP or a scheduled report email), and we map them.
// A mapping.json in the folder says which file holds what and what the columns are called.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Connector, HealthResult } from '../connector.ts';
import type { CanonicalRecord, EntityType, LeaseStatus, UnitStatus, WorkOrderStatus, LedgerKind } from '../model.ts';
import { canonicalId, source, toCents, toDate, statusFromDates, todayIso } from '../model.ts';
import { parseCsv } from '../csv.ts';

export interface CsvMapping {
  /** File per entity. Defaults below. */
  files?: Partial<Record<EntityType, string>>;
  /** Canonical column name -> column header in the export. Unlisted columns use the canonical name. */
  columns?: Partial<Record<EntityType, Record<string, string>>>;
  /** Value maps, e.g. { "lease.status": { "Notice": "current" } }. */
  values?: Record<string, Record<string, string>>;
  /** Separator for multi-value cells such as resident_ids. */
  listSeparator?: string;
  /**
   * A receipts (payments) report, read as ledger payments. Many systems export open charges
   * and receipts as separate reports; with both, statements show real collections.
   * Columns: external_id, lease_id, date, amount, method.
   */
  payments?: { file: string; columns?: Record<string, string> };
}

const DEFAULT_FILES: Record<EntityType, string> = {
  property: 'properties.csv', unit: 'units.csv', resident: 'residents.csv',
  lease: 'leases.csv', ledger_entry: 'ledger.csv', work_order: 'work_orders.csv',
};

export interface CsvConfig { id: string; path: string; system?: string; today?: string }

export class CsvImportConnector implements Connector {
  id: string;
  system: string;
  label: string;
  route = 'file_import' as const;
  capabilities: Connector['capabilities'];
  private dir: string;
  private mapping: CsvMapping;
  private today: string;

  constructor(cfg: CsvConfig) {
    this.id = cfg.id;
    this.dir = cfg.path;
    this.system = cfg.system ?? 'csv';
    this.label = `File import (${this.system}) from ${cfg.path}`;
    this.today = cfg.today ?? todayIso();
    const mappingPath = join(this.dir, 'mapping.json');
    this.mapping = existsSync(mappingPath) ? JSON.parse(readFileSync(mappingPath, 'utf8')) : {};
    const read = (Object.keys(DEFAULT_FILES) as EntityType[]).filter((e) => existsSync(this.fileFor(e)) || (e === 'ledger_entry' && this.paymentsFile() !== undefined));
    this.capabilities = { read, write: [] };
  }

  private paymentsFile(): string | undefined {
    const f = this.mapping.payments?.file;
    return f && existsSync(join(this.dir, f)) ? join(this.dir, f) : undefined;
  }

  private fileFor(e: EntityType): string { return join(this.dir, this.mapping.files?.[e] ?? DEFAULT_FILES[e]); }

  async check(): Promise<HealthResult> {
    if (!existsSync(this.dir)) return { ok: false, detail: `folder not found: ${this.dir}` };
    if (this.capabilities.read.length === 0) return { ok: false, detail: 'no known export files in folder' };
    return { ok: true, detail: `found ${this.capabilities.read.join(', ')}` };
  }

  private col(e: EntityType, row: Record<string, string>, name: string): string | undefined {
    const header = this.mapping.columns?.[e]?.[name] ?? name;
    const v = row[header];
    return v === undefined || v === '' ? undefined : v;
  }

  private mapValue(key: string, raw: string | undefined): string | undefined {
    if (raw === undefined) return undefined;
    const table = this.mapping.values?.[key];
    if (table && raw in table) return table[raw];
    return raw.toLowerCase().replace(/[\s-]+/g, '_');
  }

  private ref(e: EntityType, ext: string | undefined): string {
    return ext ? canonicalId(this.id, e, ext) : '';
  }

  private async *readPayments(): AsyncIterable<CanonicalRecord> {
    const file = this.paymentsFile();
    if (!file) return;
    const cols = this.mapping.payments?.columns ?? {};
    const get = (row: Record<string, string>, name: string) => { const v = row[cols[name] ?? name]; return v === undefined || v === '' ? undefined : v; };
    for (const row of parseCsv(readFileSync(file, 'utf8'))) {
      const ext = get(row, 'external_id');
      if (!ext) continue;
      yield { id: this.ref('ledger_entry', ext), source: source(this.system, this.id, ext), entity: 'ledger_entry',
        leaseId: this.ref('lease', get(row, 'lease_id')), kind: 'payment', date: toDate(get(row, 'date')) ?? '', amountCents: toCents(get(row, 'amount')) ?? NaN,
        category: 'Payment', description: get(row, 'method') };
    }
  }

  async *read(entity: EntityType): AsyncIterable<CanonicalRecord> {
    if (entity === 'ledger_entry') yield* this.readPayments();
    if (!existsSync(this.fileFor(entity))) return;
    const rows = parseCsv(readFileSync(this.fileFor(entity), 'utf8'));
    for (const row of rows) {
      const c = (name: string) => this.col(entity, row, name);
      const ext = c('external_id');
      if (!ext || /^(grand\s+)?totals?:?$/i.test(ext)) continue; // skip blank and total rows common in report exports
      const base = { id: canonicalId(this.id, entity, ext), source: source(this.system, this.id, ext) };
      switch (entity) {
        case 'property':
          yield { ...base, entity, name: c('name') ?? '', active: (c('active') ?? 'true').toLowerCase() !== 'false',
            address: { line1: c('address_line1'), city: c('city'), state: c('state'), postalCode: c('postal_code') } };
          break;
        case 'unit': {
          const st = this.mapValue('unit.status', c('status'));
          yield { ...base, entity, propertyId: this.ref('property', c('property_id')), name: c('name') ?? '',
            beds: num(c('beds')), baths: num(c('baths')), sqft: num(c('sqft')), marketRentCents: toCents(c('market_rent')),
            status: (['occupied', 'vacant'].includes(st ?? '') ? st : 'unknown') as UnitStatus };
          break;
        }
        case 'resident':
          yield { ...base, entity, fullName: c('full_name') ?? '', email: c('email'), phone: c('phone') };
          break;
        case 'lease': {
          const start = toDate(c('start_date'));
          const end = toDate(c('end_date'));
          const mapped = this.mapValue('lease.status', c('status'));
          const status = (['current', 'future', 'past'].includes(mapped ?? '') ? mapped : statusFromDates(start, end, this.today)) as LeaseStatus;
          const sep = this.mapping.listSeparator ?? ';';
          yield { ...base, entity, propertyId: this.ref('property', c('property_id')), unitId: this.ref('unit', c('unit_id')),
            residentIds: (c('resident_ids') ?? '').split(sep).map((x) => x.trim()).filter(Boolean).map((x) => this.ref('resident', x)),
            status, startDate: start, endDate: end, rentCents: toCents(c('rent')), balanceCents: toCents(c('balance')), pastDueCents: toCents(c('past_due')) };
          break;
        }
        case 'ledger_entry': {
          const kind = this.mapValue('ledger.kind', c('kind')) ?? 'charge';
          yield { ...base, entity, leaseId: this.ref('lease', c('lease_id')), kind: kind as LedgerKind, date: toDate(c('date')) ?? '',
            amountCents: toCents(c('amount')) ?? NaN, paidCents: toCents(c('paid')), category: c('category'), description: c('description'),
            isRent: c('is_rent') ? ['true', 'yes', '1', 'y'].includes(c('is_rent')!.toLowerCase()) : undefined };
          break;
        }
        case 'work_order': {
          const st = this.mapValue('work_order.status', c('status'));
          yield { ...base, entity, propertyId: this.ref('property', c('property_id')), unitId: c('unit_id') ? this.ref('unit', c('unit_id')) : undefined,
            title: c('title') ?? '', description: c('description'),
            status: (['open', 'in_progress', 'completed', 'canceled'].includes(st ?? '') ? st : 'unknown') as WorkOrderStatus,
            priority: this.mapValue('work_order.priority', c('priority')) as never, createdAt: toDate(c('created_at')), completedAt: toDate(c('completed_at')) };
          break;
        }
      }
    }
  }
}

function num(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v.replace(/,/g, ''));
  return Number.isFinite(n) ? n : undefined;
}
