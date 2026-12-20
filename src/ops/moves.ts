// Connected first, then moved over. Each property is either Connected (its old system, such as
// Yardi, is the record and HaiRent reads from it and writes back) or Running on HaiRent (HaiRent
// is the record: nothing goes back, and HaiRent bills the rent). A move takes a property from one
// to the other: the old system's report exports come in, a dry run maps them and lists every
// problem, the owner decides the ones that would make the books wrong, and then the cutover
// brings over the ledger history, recurring charges, deposits, vendors, open jobs and the
// document list in one step.
//
// The report names and columns follow Yardi's usual reports, but the sample files are made up.
// A real customer's export is needed to confirm the exact columns.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { parseCsv } from '../csv.ts';
import { toCents, toDate, canonicalId, source } from '../model.ts';
import type { Property, Unit, Lease, LedgerEntry, Resident } from '../model.ts';
import type { Ops } from './leasing.ts';
import { WorkflowError, money, fmtDate } from './leasing.ts';
import { createRequest } from './maintenance.ts';
import type { WoCategory } from './maintenance.ts';
import { monthsToShift, shiftText } from '../demo-clock.ts';
import { root, DEMO_TODAY } from '../demo-data.ts';

const fail = (msg: string): never => { throw new WorkflowError(msg); };

// ── Each property's system of record ──────────────────────────────────────

export type Mode = 'connected' | 'hairent';
export interface PropertySystem { propertyId: string; mode: Mode; since?: string; by?: string; moveId?: string; rentPosted: string[] }

export interface ReportDef { key: string; name: string; what: string; needed: boolean; columns: Record<string, string> }
/** The Yardi reports a move reads, in the order the office exports them. */
export const MOVE_REPORTS: ReportDef[] = [
  { key: 'properties', name: 'Property List', what: 'The property, its code and address', needed: true, columns: { 'Property Code': 'Property code', 'Property Name': 'Name', Address: 'Street', City: 'City', State: 'State', Zip: 'ZIP' } },
  { key: 'units', name: 'Unit Directory', what: 'Every unit with beds, baths, size, market rent and status', needed: true, columns: { 'Unit Code': 'Unit code', 'Property Code': 'Property', Unit: 'Unit name', Bedrooms: 'Beds', Baths: 'Baths', 'Sq Ft': 'Square feet', 'Market Rent': 'Market rent', 'Unit Status': 'Status' } },
  { key: 'rentroll', name: 'Rent Roll', what: 'Every lease: who is on it, the dates, the rent and the balance', needed: true, columns: { 'Lease Code': 'Lease code', 'Unit Code': 'Unit', 'Resident Codes': 'Residents', 'Lease Status': 'Status', 'Lease From': 'Start', 'Lease To': 'End', 'Lease Rent': 'Rent', Balance: 'Balance', 'Past Due': 'Past due' } },
  { key: 'residents', name: 'Resident Directory', what: 'Names, email and phone, for the resident app invites', needed: true, columns: { 'Resident Code': 'Resident code', Name: 'Name', Email: 'Email', Phone: 'Phone' } },
  { key: 'recurring', name: 'Recurring Charges', what: 'What each lease is billed every month, which HaiRent bills from now on', needed: true, columns: { 'Lease Code': 'Lease', 'Charge Code': 'Charge', Description: 'Description', Amount: 'Amount', From: 'From', To: 'To' } },
  { key: 'ledger', name: 'Tenant Ledger', what: 'Every charge, payment and credit since each resident moved in', needed: true, columns: { 'Lease Code': 'Lease', 'Trans No': 'Transaction', Date: 'Date', 'Charge Code': 'Charge code', Description: 'Description', Charges: 'Charge amount', Payments: 'Payment or credit' } },
  { key: 'deposits', name: 'Security Deposits', what: 'Deposits held for each lease, for the trust account', needed: true, columns: { 'Lease Code': 'Lease', 'Deposit Type': 'Type', 'Amount Held': 'Held', 'Date Received': 'Received' } },
  { key: 'vendors', name: 'Vendor Directory', what: 'Vendors with tax ID and insurance on file', needed: false, columns: { 'Vendor Code': 'Vendor code', 'Vendor Name': 'Name', Trade: 'Trade', Phone: 'Phone', Email: 'Email', 'Tax ID on File': 'Tax ID on file', 'Insurance Expires': 'Insurance expires' } },
  { key: 'workorders', name: 'Work Order Listing', what: 'Open jobs to carry on, and past jobs for the history', needed: false, columns: { 'WO Number': 'Work order', 'Unit Code': 'Unit', Category: 'Kind', Description: 'Description', Vendor: 'Vendor', Status: 'Status', Created: 'Opened', Completed: 'Finished' } },
  { key: 'documents', name: 'Document Index', what: 'Signed leases, inspections and other files on record', needed: false, columns: { Document: 'Document', Type: 'Type', 'Lease Code': 'Lease', 'Unit Code': 'Unit', 'File Name': 'File', Uploaded: 'Uploaded' } },
];
const SAMPLE_DIR = join(root, 'sample-data', 'yardi-move');

export type ProblemLevel = 'blocks' | 'later' | 'fyi';
export interface Problem { id: string; level: ProblemLevel; report: string; text: string; choices?: { key: string; label: string }[] }
export interface TieRow { leaseExt: string; leaseId?: string; unit: string; residents: string; rentRollRentCents: number; recurringRentCents?: number; rentRollBalanceCents: number; ledgerBalanceCents: number }
export interface DryRun { at: string; counts: Record<string, number>; amounts: Record<string, number>; tie: TieRow[]; problems: Problem[]; columns: Record<string, { found: string[]; missing: string[] }>; firstLedgerDate?: string }
export interface MoveFile { name: string; from: 'sample' | 'upload'; rows: number; at: string }
export type MoveStatus = 'started' | 'checked' | 'done' | 'canceled';
export interface Move {
  id: string; propertyId: string; system: string; status: MoveStatus; createdAt: string; by: string;
  files: Record<string, MoveFile>; dryRun?: DryRun; decisions: Record<string, { choice: string; by: string; at: string }>;
  asOf?: string; doneAt?: string; doneBy?: string;
  result?: { ledgerLines: number; recurring: number; depositsCents: number; deposits: number; vendors: number; openJobs: string[]; pastJobs: { wo: string; unit: string; description: string; vendor: string; completed: string }[]; documents: { name: string; lease: string; file: string }[]; adjustments: string[] };
}
export interface MoveEvent { id: number; at: string; by: string; text: string }
export interface VendorOnFile { id: string; name: string; trade: string; phone?: string; email?: string; taxIdOnFile: boolean; insuranceExpires?: string; from: string }
export interface RecurringCharge { leaseId: string; code: string; description: string; amountCents: number; from?: string; to?: string }

class MoveStore {
  db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS property_systems (property_id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS moves (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS move_files (move_id TEXT NOT NULL, report TEXT NOT NULL, name TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY (move_id, report));
      CREATE TABLE IF NOT EXISTS move_events (id INTEGER PRIMARY KEY AUTOINCREMENT, move_id TEXT NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS recurring_charges (lease_id TEXT NOT NULL, code TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (lease_id, code));
      CREATE TABLE IF NOT EXISTS deposits_held (lease_id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS vendors_on_file (id TEXT PRIMARY KEY, data TEXT NOT NULL);`);
  }
  system(pid: string): PropertySystem {
    const r = this.db.prepare('SELECT data FROM property_systems WHERE property_id = ?').get(pid) as { data: string } | undefined;
    return r ? JSON.parse(r.data) : { propertyId: pid, mode: 'connected', rentPosted: [] };
  }
  saveSystem(s: PropertySystem) { this.db.prepare('INSERT INTO property_systems VALUES (?, ?) ON CONFLICT(property_id) DO UPDATE SET data = excluded.data').run(s.propertyId, JSON.stringify(s)); }
  nextId() { return `m${(this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM moves').get() as { n: number }).n}`; }
  get(id: string): Move | undefined { const r = this.db.prepare('SELECT data FROM moves WHERE id = ?').get(id) as { data: string } | undefined; return r ? JSON.parse(r.data) : undefined; }
  all(): Move[] { return (this.db.prepare('SELECT data FROM moves ORDER BY seq').all() as { data: string }[]).map((r) => JSON.parse(r.data)); }
  save(m: Move) { this.db.prepare('INSERT INTO moves VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(m.id, Number(m.id.slice(1)), JSON.stringify(m)); }
  log(id: string, at: string, by: string, text: string) { this.db.prepare('INSERT INTO move_events (move_id, at, by, text) VALUES (?,?,?,?)').run(id, at, by, text); }
  events(id: string): MoveEvent[] { return this.db.prepare('SELECT id, at, by, text FROM move_events WHERE move_id = ? ORDER BY id').all(id) as unknown as MoveEvent[]; }
  putFile(id: string, report: string, name: string, content: string) { this.db.prepare('INSERT INTO move_files VALUES (?,?,?,?) ON CONFLICT(move_id, report) DO UPDATE SET name = excluded.name, content = excluded.content').run(id, report, name, content); }
  file(id: string, report: string): string | undefined { return (this.db.prepare('SELECT content FROM move_files WHERE move_id = ? AND report = ?').get(id, report) as { content: string } | undefined)?.content; }
  recurring(leaseId?: string): RecurringCharge[] {
    const rows = (leaseId ? this.db.prepare('SELECT data FROM recurring_charges WHERE lease_id = ?').all(leaseId) : this.db.prepare('SELECT data FROM recurring_charges').all()) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data));
  }
  vendors(): VendorOnFile[] { return (this.db.prepare('SELECT data FROM vendors_on_file ORDER BY id').all() as { data: string }[]).map((r) => JSON.parse(r.data)); }
  deposits(): { leaseId: string; amountCents: number; received?: string }[] { return (this.db.prepare('SELECT data FROM deposits_held').all() as { data: string }[]).map((r) => JSON.parse(r.data)); }
}
const STORES = new WeakMap<DatabaseSync, MoveStore>();
export function moves(x: Ops): MoveStore {
  let s = STORES.get(x.store.db);
  if (!s) { s = new MoveStore(x.store.db); STORES.set(x.store.db, s); }
  return s;
}
export const systemOf = (x: Ops, propertyId: string) => moves(x).system(propertyId);
export const runsOnHaiRent = (x: Ops, propertyId: string | undefined) => !!propertyId && systemOf(x, propertyId).mode === 'hairent';

// ── Reading the exports ──────────────────────────────────────────────────

/** The sample files are dated like the rest of the sample, so they move with it. */
function sampleText(x: Ops, name: string): string | undefined {
  const p = join(SAMPLE_DIR, `${name}.csv`);
  if (!existsSync(p)) return undefined;
  return shiftText(readFileSync(p, 'utf8'), monthsToShift(DEMO_TODAY, x.today));
}
function rowsOf(x: Ops, m: Move, key: string): Record<string, string>[] {
  const t = moves(x).file(m.id, key);
  return t ? parseCsv(t) : [];
}
const load = (x: Ops, id: string) => moves(x).get(id) ?? fail('That move isn\'t on file.');
const put = (x: Ops, m: Move, by: string, text: string) => { moves(x).save(m); moves(x).log(m.id, x.now(), by, text); };

// ── Steps ────────────────────────────────────────────────────────────────

/** Starts moving a connected property. One open move per property. */
export function startMove(x: Ops, propertyId: string, by: string): Move {
  const p = x.store.get<Property>(propertyId) ?? fail('Pick the property to move.');
  if (runsOnHaiRent(x, propertyId)) fail(`${p.name} already runs on HaiRent.`);
  const open = moves(x).all().find((m) => m.propertyId === propertyId && (m.status === 'started' || m.status === 'checked'));
  if (open) return open;
  const m: Move = { id: moves(x).nextId(), propertyId, system: p.source.system, status: 'started', createdAt: x.now(), by, files: {}, decisions: {} };
  put(x, m, by, `Started moving ${p.name} off ${systemLabel(p.source.system)}`);
  return m;
}

/** Adds one report export, uploaded or from the sample set. A new file means the dry run has to run again. */
export function addFile(x: Ops, id: string, report: string, content: string, name: string, from: 'sample' | 'upload', by: string): Move {
  const m = load(x, id);
  if (m.status === 'done' || m.status === 'canceled') fail('This move is finished.');
  const def = MOVE_REPORTS.find((r) => r.key === report) ?? fail('Pick which report this is.');
  const text = content.replace(/^\uFEFF/, '');
  const rows = parseCsv(text);
  if (!rows.length) fail(`${name} has no rows. Check it's the ${def.name} report saved as CSV.`);
  const found = Object.keys(def.columns).filter((c) => c in rows[0]);
  if (found.length < Math.min(2, Object.keys(def.columns).length)) fail(`${name} doesn't look like the ${def.name} report: none of its usual columns (${Object.keys(def.columns).slice(0, 3).join(', ')}) are there.`);
  moves(x).putFile(m.id, report, name, text);
  m.files[report] = { name, from, rows: rows.length, at: x.now() };
  if (m.status === 'checked') m.status = 'started';
  put(x, m, by, `Added ${def.name} (${rows.length} rows${from === 'sample' ? ', sample export' : ''})`);
  return m;
}

/** For the demo: every report from the sample Yardi export at once. */
export function addSampleFiles(x: Ops, id: string, by: string): Move {
  let m = load(x, id);
  for (const r of MOVE_REPORTS) {
    const t = sampleText(x, r.name);
    if (t) m = addFile(x, id, r.key, t, `${r.name}.csv`, 'sample', by);
  }
  return m;
}

const cents = (v: string | undefined) => (v ? toCents(v) ?? NaN : 0);
const CATEGORY: Record<string, WoCategory> = { plumbing: 'plumbing', hvac: 'heating_cooling', heating: 'heating_cooling', electrical: 'electrical', appliance: 'appliance', doors: 'doors_locks', locks: 'doors_locks', pests: 'pests' };

/** Reads every file, maps it, ties the money out and lists what's wrong. Changes nothing outside the move. */
export function dryRun(x: Ops, id: string, by: string): Move {
  const m = load(x, id);
  if (m.status === 'done' || m.status === 'canceled') fail('This move is finished.');
  const prop = x.store.get<Property>(m.propertyId)!;
  const problems: Problem[] = [];
  const add = (p: Problem) => problems.push(p);
  const columns: DryRun['columns'] = {};
  for (const r of MOVE_REPORTS) {
    const rows = rowsOf(x, m, r.key);
    if (!rows.length) { if (r.needed) add({ id: `missing-${r.key}`, level: 'blocks', report: r.name, text: `No ${r.name} yet. Export it from ${systemLabel(m.system)} as CSV and add it.` }); continue; }
    const have = Object.keys(rows[0]);
    columns[r.key] = { found: Object.keys(r.columns).filter((c) => have.includes(c)), missing: Object.keys(r.columns).filter((c) => !have.includes(c)) };
    if (columns[r.key].missing.length) add({ id: `columns-${r.key}`, level: r.needed ? 'blocks' : 'later', report: r.name, text: `${r.name} is missing ${columns[r.key].missing.join(', ')}. Add those columns to the report in ${systemLabel(m.system)} and export it again.` });
  }

  // Property and units
  const propRows = rowsOf(x, m, 'properties');
  const code = prop.source.externalId;
  if (propRows.length && !propRows.some((r) => r['Property Code'] === code)) add({ id: 'property', level: 'blocks', report: 'Property List', text: `The Property List has no ${code}, the code ${prop.name} has in ${systemLabel(m.system)}. Check the export is for this property.` });
  const units = rowsOf(x, m, 'units').filter((u) => u['Property Code'] === code);
  const unitCodes = new Set(units.map((u) => u['Unit Code']));
  const rr = rowsOf(x, m, 'rentroll').filter((r) => !r['Property Code'] || r['Property Code'] === code);
  const residents = new Map(rowsOf(x, m, 'residents').map((r) => [r['Resident Code'], r]));
  const recurring = rowsOf(x, m, 'recurring');
  const ledger = rowsOf(x, m, 'ledger');
  const deposits = rowsOf(x, m, 'deposits');
  const vendors = rowsOf(x, m, 'vendors');
  const jobs = rowsOf(x, m, 'workorders').filter((w) => !w['Property Code'] || w['Property Code'] === code);
  const docs = rowsOf(x, m, 'documents');
  const leaseIds = new Set(rr.map((r) => r['Lease Code']));
  const current = rr.filter((r) => !/former|past/i.test(r['Lease Status'] ?? ''));

  for (const l of rr) {
    if (!unitCodes.has(l['Unit Code'])) add({ id: `unit-${l['Lease Code']}`, level: 'blocks', report: 'Rent Roll', text: `Lease ${l['Lease Code']} is for unit ${l['Unit Code']}, which isn't in the Unit Directory.` });
    for (const rc of (l['Resident Codes'] ?? '').split('|').filter(Boolean)) if (!residents.has(rc)) add({ id: `resident-${rc}`, level: 'blocks', report: 'Rent Roll', text: `Resident ${rc} on lease ${l['Lease Code']} isn't in the Resident Directory.` });
  }
  for (const u of units) {
    const leased = current.some((l) => l['Unit Code'] === u['Unit Code']);
    if (/vacant/i.test(u['Unit Status'] ?? '') && leased) add({ id: `vacant-${u['Unit Code']}`, level: 'later', report: 'Unit Directory', text: `Unit ${u.Unit} shows ${u['Unit Status']} but has a current lease. HaiRent will show it as rented.` });
  }
  for (const [rc, r] of residents) {
    if (!rr.some((l) => (l['Resident Codes'] ?? '').split('|').includes(rc))) continue;
    if (!r.Email && !r.Phone) add({ id: `contact-${rc}`, level: 'later', report: 'Resident Directory', text: `${r.Name} has no email or phone, so they can't be invited to the resident app. Ask the office for one.` });
  }

  // Money: rent against recurring charges, and the balance against the ledger
  const tie: TieRow[] = [];
  const firstDates: string[] = [];
  for (const l of rr) {
    const lc = l['Lease Code'];
    const lines = ledger.filter((e) => e['Lease Code'] === lc);
    for (const e of lines) { const d = toDate(e.Date); if (d) firstDates.push(d); }
    const ledgerBal = lines.reduce((s, e) => s + cents(e.Charges) - cents(e.Payments), 0);
    const rent = recurring.find((c) => c['Lease Code'] === lc && /^rent$/i.test(c['Charge Code'] ?? ''));
    const names = (l['Resident Codes'] ?? '').split('|').map((rc) => residents.get(rc)?.Name ?? rc).join(', ');
    const unit = units.find((u) => u['Unit Code'] === l['Unit Code'])?.Unit ?? l['Unit Code'];
    const row: TieRow = { leaseExt: lc, leaseId: canonicalId(prop.source.connectorId, 'lease', lc), unit, residents: names, rentRollRentCents: cents(l['Lease Rent']), recurringRentCents: rent ? cents(rent.Amount) : undefined, rentRollBalanceCents: cents(l.Balance), ledgerBalanceCents: ledgerBal };
    tie.push(row);
    if (current.includes(l) && !rent) add({ id: `norent-${lc}`, level: 'blocks', report: 'Recurring Charges', text: `Lease ${lc} (${names}, unit ${unit}) has no recurring rent charge, so HaiRent wouldn't know what to bill.` });
    if (rent && row.recurringRentCents !== row.rentRollRentCents) add({ id: `rent-${lc}`, level: 'blocks', report: 'Recurring Charges', text: `${names}, unit ${unit}: the Rent Roll says ${money(row.rentRollRentCents)} a month, but the recurring rent charge is ${money(row.recurringRentCents!)}. HaiRent bills one of them from the move on.`,
      choices: [{ key: 'rentroll', label: `Bill ${money(row.rentRollRentCents)}, the Rent Roll` }, { key: 'recurring', label: `Bill ${money(row.recurringRentCents!)}, the recurring charge` }] });
    if (row.ledgerBalanceCents !== row.rentRollBalanceCents) add({ id: `balance-${lc}`, level: 'blocks', report: 'Tenant Ledger', text: `${names}, unit ${unit}: the Rent Roll says they owe ${money(row.rentRollBalanceCents)}, but the ledger adds up to ${money(row.ledgerBalanceCents)}, ${money(Math.abs(row.rentRollBalanceCents - row.ledgerBalanceCents))} apart.`,
      choices: [{ key: 'ledger', label: `Use the ledger: ${money(row.ledgerBalanceCents)}` }, { key: 'rentroll', label: `Use the Rent Roll: add a ${money(row.rentRollBalanceCents - row.ledgerBalanceCents)} adjustment` }] });
    if (current.includes(l) && deposits.length && !deposits.some((d) => d['Lease Code'] === lc)) add({ id: `deposit-${lc}`, level: 'later', report: 'Security Deposits', text: `No deposit on file for ${names}, unit ${unit}. If they paid one, enter it after the move.` });
    if (current.includes(l) && docs.length && !docs.some((d) => d['Lease Code'] === lc && /lease/i.test(d.Type ?? ''))) add({ id: `doc-${lc}`, level: 'later', report: 'Document Index', text: `No signed lease on file for ${names}, unit ${unit}. Find it before you need it.` });
  }
  for (const e of ledger) if (!leaseIds.has(e['Lease Code'])) { add({ id: `ledger-lease-${e['Lease Code']}`, level: 'later', report: 'Tenant Ledger', text: `The ledger has lines for lease ${e['Lease Code']}, which isn't on the Rent Roll. They stay out of the move.` }); }

  // Vendors and jobs
  const vendorNames = new Set(vendors.map((v) => v['Vendor Name']));
  for (const v of vendors) {
    if (!/^y/i.test(v['Tax ID on File'] ?? '')) add({ id: `taxid-${v['Vendor Code']}`, level: 'later', report: 'Vendor Directory', text: `${v['Vendor Name']} has no tax ID on file. You need it for their 1099 at year end.` });
    const exp = toDate(v['Insurance Expires']);
    if (exp && exp < x.today) add({ id: `insurance-${v['Vendor Code']}`, level: 'later', report: 'Vendor Directory', text: `${v['Vendor Name']}'s insurance certificate expired ${fmtDate(exp)}. Ask for a new one before their next job.` });
  }
  for (const w of jobs) if (w.Vendor && !vendorNames.has(w.Vendor) && /open|progress/i.test(w.Status ?? '')) add({ id: `jobvendor-${w['WO Number']}`, level: 'later', report: 'Work Order Listing', text: `Open job ${w['WO Number']} names ${w.Vendor}, who isn't in the Vendor Directory. It comes over unassigned for the office to send.` });
  const first = firstDates.sort()[0];
  if (first) add({ id: 'history', level: 'fyi', report: 'Tenant Ledger', text: `Ledger history starts ${fmtDate(first)}. Keep the export files: anything older stays in ${systemLabel(m.system)}.` });

  const sum = (rows: Record<string, string>[], col: string) => rows.reduce((s, r) => s + cents(r[col]), 0);
  m.dryRun = {
    at: x.now(), problems, tie, columns, firstLedgerDate: first,
    counts: { units: units.length, leases: rr.length, residents: new Set(rr.flatMap((l) => (l['Resident Codes'] ?? '').split('|').filter(Boolean))).size, recurring: recurring.filter((c) => leaseIds.has(c['Lease Code'])).length, ledger: ledger.filter((e) => leaseIds.has(e['Lease Code'])).length, deposits: deposits.filter((d) => leaseIds.has(d['Lease Code'])).length, vendors: vendors.length, openJobs: jobs.filter((w) => /open|progress/i.test(w.Status ?? '')).length, pastJobs: jobs.filter((w) => /complete/i.test(w.Status ?? '')).length, documents: docs.length },
    amounts: { balance: sum(rr, 'Balance'), deposits: sum(deposits.filter((d) => leaseIds.has(d['Lease Code'])), 'Amount Held'), rent: sum(current, 'Lease Rent') },
  };
  // A decision on a problem that's gone no longer counts.
  for (const k of Object.keys(m.decisions)) if (!problems.some((p) => p.id === k)) delete m.decisions[k];
  m.status = 'checked';
  const blocks = problems.filter((p) => p.level === 'blocks').length;
  put(x, m, by, `Dry run: ${m.dryRun.counts.leases} leases, ${m.dryRun.counts.ledger} ledger lines; ${blocks} to decide, ${problems.filter((p) => p.level === 'later').length} to fix later`);
  return m;
}

export const blocking = (m: Move) => (m.dryRun?.problems ?? []).filter((p) => p.level === 'blocks');
export const undecided = (m: Move) => blocking(m).filter((p) => !p.choices || !m.decisions[p.id]);

/** The owner decides a problem that would make the books wrong. */
export function decide(x: Ops, id: string, problemId: string, choice: string, by: string): Move {
  const m = load(x, id);
  if (m.status !== 'checked') fail('Run the dry run first.');
  const p = m.dryRun!.problems.find((q) => q.id === problemId) ?? fail('That problem isn\'t on this dry run any more.');
  const c = p.choices?.find((q) => q.key === choice) ?? fail('Pick one of the choices.');
  m.decisions[p.id] = { choice: c.key, by, at: x.now() };
  put(x, m, by, `Decided: ${c.label} (${p.text.split(':')[0]})`);
  return m;
}

/**
 * The cutover. Everything comes over in one step and the property runs on HaiRent from here:
 * the ledger history replaces what the export sync had, recurring charges are what HaiRent bills,
 * deposits, vendors and the document list are kept, open jobs become work orders, and nothing
 * more is written back to the old system.
 */
export function moveOver(x: Ops, id: string, asOf: string, by: string, confirmed: string[]): Move {
  const m = load(x, id);
  if (m.status !== 'checked' || !m.dryRun) fail('Run the dry run first.');
  const left = undecided(m);
  if (left.length) fail(left.some((p) => !p.choices) ? `Fix the ${left.length === 1 ? 'problem' : `${left.length} problems`} that stop the move first: ${left[0].text}` : `Decide the ${left.length === 1 ? 'problem' : `${left.length} problems`} marked "Decide" first.`);
  const changed = Object.values(m.files).some((f) => f.at > m.dryRun!.at);
  if (changed) fail('A file changed after the dry run. Run it again.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || asOf > x.today) fail('Pick the day the exports were taken: today or earlier.');
  const need = ['last-rent', 'final-export', 'freeze'];
  if (!need.every((k) => confirmed.includes(k))) fail('Tick all three: the last rent is posted, the exports are from after it, and the team has stopped entering in the old system.');
  const prop = x.store.get<Property>(m.propertyId)!;
  const conn = prop.source.connectorId;
  const now = x.now();

  // From here, nothing goes back to the old system.
  const sys = systemOf(x, m.propertyId);
  moves(x).saveSystem({ ...sys, mode: 'hairent', since: asOf, by, moveId: m.id });

  const runId = x.store.startRun('hairent', new Date().toISOString());
  const ledger = rowsOf(x, m, 'ledger');
  const tie = m.dryRun.tie;
  const leaseIds = new Set(tie.map((t) => t.leaseId!));
  // The export sync's open charges and receipts are a subset of the full ledger: retire them.
  const old = x.store.all<LedgerEntry>('ledger_entry').filter((e) => leaseIds.has(e.leaseId) && e.source.connectorId === conn);
  for (const e of old) x.store.db.prepare('UPDATE records SET removed_at = ? WHERE id = ?').run(new Date().toISOString(), e.id);
  let lines = 0;
  const adjustments: string[] = [];
  for (const t of tie) {
    const rows = ledger.filter((e) => e['Lease Code'] === t.leaseExt);
    const entries: LedgerEntry[] = rows.map((e) => {
      const charge = cents(e.Charges), payment = cents(e.Payments);
      const code = e['Charge Code'] ?? '';
      const kind: LedgerEntry['kind'] = charge ? 'charge' : /payment|receipt/i.test(code) ? 'payment' : 'credit';
      const ext = `${m.id}-${e['Trans No']}`;
      return { id: canonicalId('hairent', 'ledger_entry', ext), source: source('hairent', 'hairent', ext), entity: 'ledger_entry', leaseId: t.leaseId!, kind, date: toDate(e.Date) ?? asOf, amountCents: charge || payment, category: code || undefined, description: e.Description || undefined, isRent: /^rent$/i.test(code) };
    });
    const bal = m.decisions[`balance-${t.leaseExt}`];
    if (bal?.choice === 'rentroll') {
      const diff = t.rentRollBalanceCents - t.ledgerBalanceCents;
      const ext = `${m.id}-adj-${t.leaseExt}`;
      entries.push({ id: canonicalId('hairent', 'ledger_entry', ext), source: source('hairent', 'hairent', ext), entity: 'ledger_entry', leaseId: t.leaseId!, kind: diff > 0 ? 'charge' : 'credit', date: asOf, amountCents: Math.abs(diff), category: 'Adjustment', description: `Balance adjustment at the move, to match the ${systemLabel(m.system)} rent roll` });
      adjustments.push(`${t.residents}: ${diff > 0 ? 'charge' : 'credit'} of ${money(Math.abs(diff))} to match the rent roll`);
    }
    // Payments and credits pay the oldest charges first, so "open" means the same thing it did before.
    let pool = entries.filter((e) => e.kind !== 'charge').reduce((s, e) => s + e.amountCents, 0);
    for (const e of entries.filter((q) => q.kind === 'charge').sort((a, b) => a.date.localeCompare(b.date))) {
      const pay = Math.min(pool, e.amountCents); e.paidCents = pay; pool -= pay;
    }
    for (const e of entries) { x.store.upsert(e, runId, new Date().toISOString()); lines++; }
    const lease = x.store.get<Lease>(t.leaseId!);
    if (lease) {
      const balance = entries.reduce((s, e) => s + (e.kind === 'charge' ? e.amountCents : -e.amountCents), 0);
      const pastDue = entries.filter((e) => e.kind === 'charge' && e.date.slice(0, 7) < x.today.slice(0, 7)).reduce((s, e) => s + e.amountCents - (e.paidCents ?? 0), 0);
      x.store.upsert({ ...lease, balanceCents: balance, pastDueCents: Math.max(0, pastDue) }, runId, new Date().toISOString());
    }
  }

  // What HaiRent bills from now on
  const recurring = rowsOf(x, m, 'recurring').filter((c) => tie.some((t) => t.leaseExt === c['Lease Code']));
  for (const c of recurring) {
    const t = tie.find((q) => q.leaseExt === c['Lease Code'])!;
    const isRent = /^rent$/i.test(c['Charge Code'] ?? '');
    const pick = m.decisions[`rent-${t.leaseExt}`];
    const amount = isRent && pick?.choice === 'rentroll' ? t.rentRollRentCents : cents(c.Amount);
    const rc: RecurringCharge = { leaseId: t.leaseId!, code: c['Charge Code'] || 'Rent', description: c.Description || c['Charge Code'] || 'Rent', amountCents: amount, from: toDate(c.From), to: toDate(c.To) };
    moves(x).db.prepare('INSERT INTO recurring_charges VALUES (?,?,?) ON CONFLICT(lease_id, code) DO UPDATE SET data = excluded.data').run(rc.leaseId, rc.code, JSON.stringify(rc));
  }
  // Deposits for the trust account
  let depositsCents = 0, deposits = 0;
  for (const d of rowsOf(x, m, 'deposits')) {
    const t = tie.find((q) => q.leaseExt === d['Lease Code']);
    if (!t) continue;
    const amt = cents(d['Amount Held']); depositsCents += amt; deposits++;
    moves(x).db.prepare('INSERT INTO deposits_held VALUES (?, ?) ON CONFLICT(lease_id) DO UPDATE SET data = excluded.data').run(t.leaseId!, JSON.stringify({ leaseId: t.leaseId, amountCents: amt, received: toDate(d['Date Received']) }));
  }
  // Vendors
  let vendors = 0;
  for (const v of rowsOf(x, m, 'vendors')) {
    const vf: VendorOnFile = { id: `${m.system}-${v['Vendor Code']}`, name: v['Vendor Name'], trade: v.Trade ?? '', phone: v.Phone || undefined, email: v.Email || undefined, taxIdOnFile: /^y/i.test(v['Tax ID on File'] ?? ''), insuranceExpires: toDate(v['Insurance Expires']), from: systemLabel(m.system) };
    moves(x).db.prepare('INSERT INTO vendors_on_file VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(vf.id, JSON.stringify(vf));
    vendors++;
  }
  // Open jobs carry on as work orders; finished ones are kept as history on the move.
  const openJobs: string[] = [];
  const pastJobs: NonNullable<Move['result']>['pastJobs'] = [];
  const unitName = (code: string) => rowsOf(x, m, 'units').find((u) => u['Unit Code'] === code)?.Unit ?? code;
  for (const w of rowsOf(x, m, 'workorders')) {
    if (/complete/i.test(w.Status ?? '')) { pastJobs.push({ wo: w['WO Number'], unit: w['Unit Code'] ? unitName(w['Unit Code']) : 'Common area', description: w.Description, vendor: w.Vendor || 'In house', completed: toDate(w.Completed) ?? '' }); continue; }
    if (!/open|progress/i.test(w.Status ?? '') || !w['Unit Code']) continue;
    const unitId = canonicalId(conn, 'unit', w['Unit Code']);
    if (!x.store.get<Unit>(unitId)) continue;
    const wo = createRequest(x, { unitId, category: CATEGORY[(w.Category ?? '').toLowerCase()] ?? 'other', title: w.Description, description: `${w.Description}. Moved from ${systemLabel(m.system)} ${w['WO Number']}${w.Vendor ? `; it named ${w.Vendor}` : ''}.`, enterOk: false }, { kind: 'office', name: `Moved from ${systemLabel(m.system)}` });
    openJobs.push(`${wo.id.toUpperCase()} (was ${w['WO Number']})`);
  }
  const documents = rowsOf(x, m, 'documents').map((d) => ({ name: d.Document, lease: d['Lease Code'], file: d['File Name'] }));
  x.store.finishRun(runId, 'ok', { connectorId: 'hairent', runId, status: 'ok', entities: {}, writes: { done: 0, failed: 0 }, failures: [] }, new Date().toISOString());

  m.status = 'done'; m.asOf = asOf; m.doneAt = now; m.doneBy = by;
  m.result = { ledgerLines: lines, recurring: recurring.length, depositsCents, deposits, vendors, openJobs, pastJobs, documents, adjustments };
  put(x, m, by, `Moved ${prop.name} to HaiRent as of ${fmtDate(asOf)}: ${lines} ledger lines, ${recurring.length} recurring charges, ${deposits} deposits (${money(depositsCents)}), ${vendors} vendors, ${openJobs.length} open jobs. Nothing more goes back to ${systemLabel(m.system)}.`);
  return m;
}

export function cancelMove(x: Ops, id: string, by: string): Move {
  const m = load(x, id);
  if (m.status === 'done') fail('This property already moved. Switch it back from its page instead.');
  m.status = 'canceled';
  put(x, m, by, 'Canceled the move. Nothing changed.');
  return m;
}

/** Goes back to the old system being the record. What was entered here since has to be entered there. */
export function switchBack(x: Ops, propertyId: string, by: string): PropertySystem {
  const s = systemOf(x, propertyId);
  if (s.mode !== 'hairent') fail('This property is already connected to its old system.');
  const p = x.store.get<Property>(propertyId)!;
  const next = { ...s, mode: 'connected' as const, since: x.today, by };
  moves(x).saveSystem(next);
  if (s.moveId) moves(x).log(s.moveId, x.now(), by, `Switched ${p.name} back to ${systemLabel(p.source.system)}. Enter anything done in HaiRent since ${fmtDate(s.since ?? x.today)} there too.`);
  return next;
}

/** Bills a month's recurring charges for every current lease of a property that runs on HaiRent. Runs once a month. */
export function postRent(x: Ops, propertyId: string, month: string, by: string): { count: number; cents: number } {
  const s = systemOf(x, propertyId);
  if (s.mode !== 'hairent') fail('This property is connected to its old system, which bills the rent.');
  if (!/^\d{4}-\d{2}$/.test(month)) fail('Pick the month.');
  if (s.rentPosted.includes(month)) fail(`Rent for ${monthLabel(month)} is already posted.`);
  const runId = x.store.startRun('hairent', new Date().toISOString());
  let count = 0, total = 0;
  const day = `${month}-01`;
  for (const lease of x.store.all<Lease>('lease').filter((l) => l.propertyId === propertyId && l.status === 'current')) {
    if (lease.endDate && lease.endDate < day) continue;
    let added = 0;
    for (const rc of moves(x).recurring(lease.id)) {
      if ((rc.from && rc.from.slice(0, 7) > month) || (rc.to && rc.to < day)) continue;
      const ext = `rent-${lease.source.externalId}-${rc.code}-${month}`;
      const e: LedgerEntry = { id: canonicalId('hairent', 'ledger_entry', ext), source: source('hairent', 'hairent', ext), entity: 'ledger_entry', leaseId: lease.id, kind: 'charge', date: day, amountCents: rc.amountCents, paidCents: 0, category: rc.code, description: `${monthLabel(month)} ${rc.description.toLowerCase()}`, isRent: /^rent$/i.test(rc.code) };
      x.store.upsert(e, runId, new Date().toISOString());
      added += rc.amountCents; count++;
    }
    if (added) { total += added; x.store.upsert({ ...lease, balanceCents: (lease.balanceCents ?? 0) + added }, runId, new Date().toISOString()); }
  }
  x.store.finishRun(runId, 'ok', { connectorId: 'hairent', runId, status: 'ok', entities: {}, writes: { done: 0, failed: 0 }, failures: [] }, new Date().toISOString());
  moves(x).saveSystem({ ...s, rentPosted: [...s.rentPosted, month].sort() });
  if (s.moveId) moves(x).log(s.moveId, x.now(), by, `Posted ${monthLabel(month)} rent: ${count} charges, ${money(total)}`);
  return { count, cents: total };
}

export const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const SYSTEM_LABEL: Record<string, string> = { yardi: 'Yardi', rentvine: 'Rentvine', realpage: 'RealPage', csv: 'the file import', hairent: 'HaiRent' };
export const systemLabel = (s: string) => SYSTEM_LABEL[s] ?? s;
/** The next month that has no rent posted, for the Post rent button. */
export function nextRentMonth(x: Ops, propertyId: string): string {
  const s = systemOf(x, propertyId);
  const [y, mo] = x.today.split('-').map(Number);
  const cur = `${y}-${String(mo).padStart(2, '0')}`;
  const next = `${mo === 12 ? y + 1 : y}-${String(mo === 12 ? 1 : mo + 1).padStart(2, '0')}`;
  // The ledger history usually already has this month's rent from the old system.
  const hasCurrent = x.store.all<LedgerEntry>('ledger_entry').some((e) => e.isRent && e.date.slice(0, 7) === cur && x.store.get<Lease>(e.leaseId)?.propertyId === propertyId);
  return !hasCurrent && !s.rentPosted.includes(cur) ? cur : next;
}
export function residentsOf(x: Ops, lease: Lease): string { return lease.residentIds.map((id) => x.store.get<Resident>(id)?.fullName ?? '').filter(Boolean).join(', '); }
