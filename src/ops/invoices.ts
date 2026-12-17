// Vendor invoices: a vendor's bill for a repair or a turn step, checked against the job
// before anyone pays it. Each invoice is matched to its work order and read line by line
// against what the company agreed with that vendor (hourly rate, trip charge, parts
// markup) and against what the job really took (the job clock and the limit set when it
// was sent). A clean invoice is approved by itself; one with a flag waits for the office,
// who approves it with a reason, sends it back to the vendor, or voids it. Someone with
// accounting rights then pays approved invoices. Payment here is simulated: no money
// moves, and the approval and payment are queued back to the system that owns the unit.
//
// AI (when a key is set) takes a second look at each invoice and the job, for prices that
// look high for the work or anything that doesn't fit. It never approves or changes one.
import type { DatabaseSync } from 'node:sqlite';
import type { Ops, Todo } from './leasing.ts';
import { WorkflowError, unitInfo, money, fmtDate } from './leasing.ts';
import { work, createRequest, assign, vendorAnswer, schedule, start, finish, residentConfirm, DEFAULT_LIMIT_CENTS } from './maintenance.ts';
import type { WorkOrder, Actor } from './maintenance.ts';
import { fmtMinutes } from './estimates.ts';
import { turns } from './turns.ts';
import { USERS, findUser } from '../auth/roles.ts';

export type LineKind = 'labor' | 'trip' | 'parts' | 'other' | 'total';
export const LINE_LABEL: Record<LineKind, string> = { labor: 'Labor', trip: 'Trip charge', parts: 'Parts', other: 'Other', total: 'Job total (not itemized)' };

export interface InvoiceLine {
  kind: LineKind;
  description: string;
  /** Labor only. */
  hours?: number;
  rateCents?: number;
  cents: number;
  /** Parts only: what the vendor paid, from their receipt, when they attach one. */
  receiptCents?: number;
}

export type CheckTone = 'ok' | 'warn' | 'bad';
export interface InvoiceCheck { key: string; tone: CheckTone; text: string; /** How much this check thinks is billed above the terms, when it can tell. */ overCents?: number }

export type InvoiceStatus = 'review' | 'approved' | 'disputed' | 'paid' | 'void' | 'replaced';
export const INVOICE_STATUS: Record<InvoiceStatus, string> = {
  review: 'Needs review', approved: 'Approved, to pay', disputed: 'Sent back to the vendor', paid: 'Paid', void: 'Voided', replaced: 'Replaced by a corrected one',
};

/** The AI's reading of a pasted bill, offered when the line-by-line reader missed something. Used only if the office says so. */
export interface InvoiceAiRead { at: string; number?: string; lines: InvoiceLine[]; taxCents: number; totalCents: number; used?: boolean }
export interface InvoiceAi { at: string; summary: string; concerns: { text: string; kind: 'price' | 'scope' | 'duplicate' | 'math' | 'other' }[] }

export interface Invoice {
  id: string;
  vendorId: string;
  vendorName: string;
  /** The vendor's own invoice number. */
  number: string;
  date: string;
  woId?: string;
  turnId?: string;
  propertyId?: string;
  unitId?: string;
  lines: InvoiceLine[];
  taxCents: number;
  totalCents: number;
  /** Sent by the vendor in their portal, or entered by the office from a bill that came by email or mail. */
  source: 'portal' | 'office';
  /** The bill's text, when the office pasted it in. */
  text?: string;
  submittedAt: string;
  submittedBy: string;
  status: InvoiceStatus;
  checks: InvoiceCheck[];
  /** What the agreed rates, the job clock and the parts come to. */
  fairCents?: number;
  approvedAt?: string;
  approvedBy?: string;
  approveNote?: string;
  disputedAt?: string;
  disputedBy?: string;
  disputeReason?: string;
  /** What the office would pay instead, shown to the vendor with the reason. */
  offerCents?: number;
  paidAt?: string;
  paidBy?: string;
  paidRef?: string;
  method?: PayMethod;
  voidReason?: string;
  replaces?: string;
  replacedBy?: string;
  ai?: InvoiceAi;
  aiSkipped?: string;
  /** Lines of a pasted bill the reader couldn't make sense of. */
  unread?: string[];
  aiRead?: InvoiceAiRead;
  aiReadSkipped?: string;
}
export interface InvoiceEvent { id: number; invoiceId: string; at: string; by: string; text: string; /** office: company staff only; vendor: also the vendor. */ audience: 'office' | 'vendor' }

export type PayMethod = 'ach' | 'check';
export const METHOD: Record<PayMethod, string> = { ach: 'Bank transfer (ACH)', check: 'Paper check' };

/** What each vendor agreed to charge. Sample terms; each company enters its own. */
export interface VendorTerms { vendorId: string; hourlyCents: number; tripCents: number; /** Most parts can be marked up over the receipt, in hundredths of a percent (1500 = 15%). */ partsMarkup: number; updatedBy?: string; updatedAt?: string }

const fail = (msg: string): never => { throw new WorkflowError(msg); };

// ── Storage ────────────────────────────────────────────────────────────────

export class InvoiceStore {
  db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS invoice_events (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id TEXT NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL, text TEXT NOT NULL, audience TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS vendor_terms (vendor_id TEXT PRIMARY KEY, data TEXT NOT NULL);
    `);
  }
  nextId(): string {
    const r = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM invoices').get() as { n: number };
    return `i${r.n}`;
  }
  save(i: Invoice): void {
    this.db.prepare('INSERT INTO invoices (id, seq, data) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(i.id, Number(i.id.slice(1)), JSON.stringify(i));
  }
  get(id: string): Invoice | undefined {
    const r = this.db.prepare('SELECT data FROM invoices WHERE id = ?').get(id) as { data: string } | undefined;
    return r ? JSON.parse(r.data) : undefined;
  }
  all(): Invoice[] {
    return (this.db.prepare('SELECT data FROM invoices ORDER BY seq').all() as { data: string }[]).map((r) => JSON.parse(r.data));
  }
  log(id: string, at: string, by: string, text: string, audience: InvoiceEvent['audience'] = 'vendor'): void {
    this.db.prepare('INSERT INTO invoice_events (invoice_id, at, by, text, audience) VALUES (?,?,?,?,?)').run(id, at, by, text, audience);
  }
  events(id: string): InvoiceEvent[] {
    return (this.db.prepare('SELECT * FROM invoice_events WHERE invoice_id = ? ORDER BY at, id').all(id) as Record<string, never>[])
      .map((r) => ({ id: r.id, invoiceId: r.invoice_id, at: r.at, by: r.by, text: r.text, audience: r.audience }));
  }
  terms(vendorId: string): VendorTerms | undefined {
    const r = this.db.prepare('SELECT data FROM vendor_terms WHERE vendor_id = ?').get(vendorId) as { data: string } | undefined;
    return r ? JSON.parse(r.data) : undefined;
  }
  saveTerms(t: VendorTerms): void {
    this.db.prepare('INSERT INTO vendor_terms (vendor_id, data) VALUES (?,?) ON CONFLICT(vendor_id) DO UPDATE SET data = excluded.data').run(t.vendorId, JSON.stringify(t));
  }
}

const stores = new WeakMap<object, InvoiceStore>();
export function invoices(x: Ops): InvoiceStore {
  let s = stores.get(x.store.db);
  if (!s) { s = new InvoiceStore(x.store.db); stores.set(x.store.db, s); }
  return s;
}

/** Sample terms for the two demo vendors. */
export const SAMPLE_TERMS: Record<string, Omit<VendorTerms, 'vendorId'>> = {
  acme: { hourlyCents: 9500, tripCents: 6500, partsMarkup: 1000 },
  polar: { hourlyCents: 11000, tripCents: 8500, partsMarkup: 1500 },
};
export function termsFor(x: Ops, vendorId: string): VendorTerms | undefined {
  return invoices(x).terms(vendorId);
}
export function saveTerms(x: Ops, vendorId: string, t: { hourlyCents: number; tripCents: number; partsMarkup: number }, by: string): VendorTerms {
  const v = findUser(vendorId);
  if (!v || v.role !== 'vendor') fail('Pick a vendor.');
  if (!(t.hourlyCents > 0 && t.hourlyCents <= 50000)) fail('Enter an hourly rate between $1 and $500.');
  if (!(t.tripCents >= 0 && t.tripCents <= 50000)) fail('Enter a trip charge between $0 and $500.');
  if (!(t.partsMarkup >= 0 && t.partsMarkup <= 10000)) fail('Enter a parts markup between 0% and 100%.');
  const saved: VendorTerms = { vendorId, ...t, updatedBy: by, updatedAt: x.now() };
  invoices(x).saveTerms(saved);
  return saved;
}

// ── Helpers ────────────────────────────────────────────────────────────────

const LIVE: InvoiceStatus[] = ['review', 'approved', 'paid'];
export const isLive = (i: Invoice) => LIVE.includes(i.status);
/** The invoice that stands for a job now: the newest one not voided, replaced or sent back. */
export function invoiceFor(x: Ops, woId: string): Invoice | undefined {
  const list = invoices(x).all().filter((i) => i.woId === woId && i.status !== 'void' && i.status !== 'replaced');
  // A likely second copy waiting in review isn't the job's bill: the one it copies is.
  const isCopy = (i: Invoice) => i.status === 'review' && i.checks.some((k) => k.key === 'duplicate' && k.tone === 'bad');
  return list.filter((i) => !isCopy(i)).pop() ?? list.pop();
}
const normNumber = (n: string) => n.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(INV|INVOICE|NO)/, '');
const sum = (lines: InvoiceLine[]) => lines.reduce((s, l) => s + l.cents, 0);
const hrs = (h: number) => `${Number.isInteger(h) ? h : h.toFixed(2).replace(/0$/, '')} hour${h === 1 ? '' : 's'}`;
/** Labor rounded up to the quarter hour, with a one-hour minimum, the way most trades bill. */
export const billableHours = (minutes: number) => Math.max(1, Math.ceil(minutes / 15) / 4);
const markupOf = (billed: number, cost: number) => cost > 0 ? Math.round(((billed - cost) / cost) * 10000) : 0;

function load(x: Ops, id: string): Invoice { return invoices(x).get(id) ?? fail('That invoice isn\'t on file.'); }
function put(x: Ops, i: Invoice, by: string, text: string, audience: InvoiceEvent['audience'] = 'vendor'): Invoice {
  invoices(x).save(i); invoices(x).log(i.id, x.now(), by, text, audience); return i;
}

/** Keep the work order's own invoice fields in step, so the maintenance board and closing rules see the same thing. */
function syncWork(x: Ops, i: Invoice): void {
  const w = i.woId ? work(x).get(i.woId) : undefined;
  if (!w) return;
  const live = invoiceFor(x, w.id);
  if (!live) { w.invoiceCents = undefined; w.invoiceApproved = undefined; }
  else { w.invoiceCents = live.totalCents; w.invoiceApproved = live.status === 'approved' || live.status === 'paid'; }
  work(x).save(w);
}

/** Queue a note to the system that owns the unit, so its payables match. */
function sendBack(x: Ops, i: Invoice, op: 'vendor_bill' | 'vendor_payment'): void {
  const info = i.unitId ? unitInfo(x, i.unitId) : undefined;
  if (!info) return;
  x.store.enqueueWrite(info.connectorId, {
    op,
    target: { propertyId: info.property.id, unitId: info.unit.id, propertyExternalId: info.property.source.externalId, invoiceId: i.id, ...(i.woId ? { workOrderId: i.woId } : {}) },
    payload: op === 'vendor_bill'
      ? { vendor: i.vendorName, number: i.number, date: i.date, amountCents: i.totalCents, approvedBy: i.approvedBy, lines: i.lines.map((l) => ({ kind: l.kind, description: l.description, cents: l.cents })) }
      : { vendor: i.vendorName, number: i.number, amountCents: i.totalCents, paidDate: i.paidAt!.slice(0, 10), method: i.method, reference: i.paidRef },
  }, x.now());
}

// ── Reading a bill that came by email ──────────────────────────────────────

const AMOUNT = /\$?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\d+(?:\.\d{2})?)\s*$/;
const cents = (s: string) => Math.round(Number(s.replace(/[$,\s]/g, '')) * 100);

export interface ReadBill { number?: string; date?: string; lines: InvoiceLine[]; taxCents: number; totalCents?: number; unread: string[] }

/**
 * Read a plain bill line by line: labor with hours and a rate, a trip charge, parts,
 * tax and the total. It's deliberately simple and says which lines it couldn't read,
 * so the office checks them. Messier bills are what the AI reading is for.
 */
export function readBill(text: string): ReadBill {
  const out: ReadBill = { lines: [], taxCents: 0, unread: [] };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const num = line.match(/\binvoice\s*(?:#|no\.?|number)?\s*:?\s*([A-Z0-9-]*\d[A-Z0-9-]*)\b/i);
    const numOk = num && num[1].replace(/-/g, '').length >= 3;
    if (numOk && !out.number) { out.number = num![1]; continue; }
    const date = line.match(/\b(?:date|dated)\b[^0-9]*(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})/i);
    if (date && !out.date) {
      const d = date[1];
      if (d.includes('-')) out.date = d;
      else { const [m, dd, y] = d.split('/').map(Number); out.date = `${y < 100 ? 2000 + y : y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`; }
      continue;
    }
    const amt = line.match(AMOUNT);
    if (!amt) {
      // A line that reads like a charge but has no amount the reader understands, like "ninety five": flag it, don't drop it.
      if (/\b(labor|labour|hrs?|hours?|parts?|trip|service|charge|fee|materials?|install(ed)?|replace(d)?|repair(ed)?)\b/i.test(line)) out.unread.push(line);
      continue;
    }
    const value = cents(amt[1]);
    const label = line.slice(0, amt.index).replace(/[.:\-–\s]+$/, '').trim();
    if (/\b(sub-?total)\b/i.test(label)) continue;
    if (/\b(total|amount due|balance due)\b/i.test(label)) { out.totalCents = value; continue; }
    if (/\btax\b/i.test(label)) { out.taxCents += value; continue; }
    const labor = label.match(/(\d+(?:\.\d+)?)\s*(?:hrs?|hours?)\b(?:.*?(?:@|at)\s*\$?(\d+(?:\.\d{2})?))?/i);
    if (/\b(labor|labour)\b/i.test(label) || labor) {
      const hours = labor ? Number(labor[1]) : undefined;
      const rate = labor?.[2] ? cents(labor[2]) : hours ? Math.round(value / hours) : undefined;
      out.lines.push({ kind: 'labor', description: label.replace(/\s*[-,]?\s*\d+(\.\d+)?\s*(hrs?|hours?)\b.*$/i, '') || 'Labor', hours, rateCents: rate, cents: value });
    } else if (/\b(trip|service call|dispatch|truck)\b/i.test(label)) out.lines.push({ kind: 'trip', description: label || 'Trip charge', cents: value });
    else if (/\b(part|parts|material|materials|element|thermostat|valve|filter|capacitor|motor)\b/i.test(label)) out.lines.push({ kind: 'parts', description: label || 'Parts', cents: value });
    else if (label) out.lines.push({ kind: 'other', description: label, cents: value });
    else out.unread.push(line);
  }
  return out;
}

// ── Checking an invoice against the job ────────────────────────────────────

/** Every check, in the order the office reads them. Nothing here changes the invoice. */
export function checkInvoice(x: Ops, i: Invoice): { checks: InvoiceCheck[]; fairCents?: number } {
  const c: InvoiceCheck[] = [];
  const w = i.woId ? work(x).get(i.woId) : undefined;
  const terms = termsFor(x, i.vendorId);
  const lines = i.lines;

  // The job
  if (!w) c.push({ key: 'job', tone: 'bad', text: 'Not matched to a job. Pick the work order it\'s for before paying it.' });
  else if (w.assignee?.userId !== i.vendorId) c.push({ key: 'job', tone: 'bad', text: `${w.id.toUpperCase()} was sent to ${w.assignee?.name ?? 'nobody'}, not ${i.vendorName}.` });
  else c.push({ key: 'job', tone: 'ok', text: `Matches ${w.id.toUpperCase()}, ${w.title}.` });
  if (w && w.assignee?.userId === i.vendorId) {
    if (w.status === 'done' || w.status === 'closed') c.push({ key: 'done', tone: 'ok', text: `Marked fixed ${fmtDate((w.doneAt ?? w.closedAt ?? '').slice(0, 10))}.` });
    else if (w.status === 'canceled') c.push({ key: 'done', tone: 'bad', text: 'The job was canceled.' });
    else c.push({ key: 'done', tone: 'warn', text: 'Billed before the job was marked fixed.' });
  }

  // The math
  const lineSum = sum(lines);
  if (lineSum + i.taxCents !== i.totalCents) c.push({ key: 'math', tone: 'bad', text: `The lines${i.taxCents ? ' and tax' : ''} add up to ${money(lineSum + i.taxCents)}, but the total says ${money(i.totalCents)}.`, overCents: Math.max(0, i.totalCents - lineSum - i.taxCents) });
  for (const l of lines.filter((l) => l.kind === 'labor' && l.hours && l.rateCents)) {
    const want = Math.round(l.hours! * l.rateCents!);
    if (Math.abs(want - l.cents) > 1) c.push({ key: 'math', tone: 'bad', text: `${hrs(l.hours!)} at ${money(l.rateCents!)} is ${money(want)}, but the line says ${money(l.cents)}.`, overCents: Math.max(0, l.cents - want) });
  }

  // A pasted bill with lines the reader couldn't make sense of: those amounts aren't checked.
  if (i.unread?.length) c.push({ key: 'unread', tone: 'warn', text: `${i.unread.length === 1 ? 'A line' : `${i.unread.length} lines`} on the bill couldn't be read: "${i.unread.slice(0, 2).join('", "')}"${i.unread.length > 2 ? ' and more' : ''}. Check ${i.unread.length === 1 ? 'it' : 'them'} against the bill.` });

  // Itemized
  if (lines.some((l) => l.kind === 'total')) c.push({ key: 'itemized', tone: 'warn', text: 'Not itemized, so hours, rates and parts can\'t be checked. Ask for the breakdown if it matters.' });

  // Against the agreed terms
  if (!terms) c.push({ key: 'terms', tone: 'warn', text: `No agreed rates on file for ${i.vendorName}, so rates can't be checked.` });
  else {
    for (const l of lines.filter((l) => l.kind === 'labor')) {
      const rate = l.rateCents ?? (l.hours ? Math.round(l.cents / l.hours) : undefined);
      if (rate !== undefined && rate > terms.hourlyCents) c.push({ key: 'rate', tone: 'bad', text: `Labor at ${money(rate)} an hour; the agreed rate is ${money(terms.hourlyCents)}.`, overCents: Math.round((rate - terms.hourlyCents) * (l.hours ?? 1)) });
      else if (rate !== undefined) c.push({ key: 'rate', tone: 'ok', text: `Labor at ${money(rate)} an hour, within the agreed ${money(terms.hourlyCents)}.` });
    }
    const trips = lines.filter((l) => l.kind === 'trip');
    if (trips.length > 1) c.push({ key: 'trip', tone: 'warn', text: `${trips.length} trip charges on one job. Check the vendor really came back.` });
    for (const t of trips) {
      if (t.cents > terms.tripCents) c.push({ key: 'trip', tone: 'bad', text: `Trip charge of ${money(t.cents)}; the agreed charge is ${money(terms.tripCents)}.`, overCents: t.cents - terms.tripCents });
    }
    for (const p of lines.filter((l) => l.kind === 'parts')) {
      if (p.receiptCents !== undefined) {
        const mk = markupOf(p.cents, p.receiptCents);
        if (mk > terms.partsMarkup) c.push({ key: 'parts', tone: 'bad', text: `${p.description}: billed ${money(p.cents)} on a ${money(p.receiptCents)} receipt, a ${(mk / 100).toFixed(0)}% markup. The agreed most is ${terms.partsMarkup / 100}%.`, overCents: p.cents - Math.round(p.receiptCents * (1 + terms.partsMarkup / 10000)) });
        else c.push({ key: 'parts', tone: 'ok', text: `${p.description}: receipt attached, markup within ${terms.partsMarkup / 100}%.` });
      } else if (p.cents > 10000) c.push({ key: 'parts', tone: 'warn', text: `${p.description}: ${money(p.cents)} of parts with no receipt. Ask for it before paying.` });
    }
  }

  // Against the job clock
  const laborHours = lines.filter((l) => l.kind === 'labor').reduce((s, l) => s + (l.hours ?? 0), 0);
  if (w?.actualMinutes && laborHours) {
    const allowed = billableHours(w.actualMinutes);
    if (laborHours > allowed + 0.25 && laborHours * 60 > w.actualMinutes * 1.25) c.push({ key: 'hours', tone: 'warn', text: `Billed ${hrs(laborHours)}; the job clock shows ${fmtMinutes(w.actualMinutes)}.`, overCents: terms ? Math.round((laborHours - allowed) * terms.hourlyCents) : undefined });
    else c.push({ key: 'hours', tone: 'ok', text: `Billed ${hrs(laborHours)}, in line with ${fmtMinutes(w.actualMinutes)} on the job clock.` });
  }

  // The job's limit
  const limit = w?.limitCents ?? DEFAULT_LIMIT_CENTS;
  if (w && i.totalCents > limit) c.push({ key: 'limit', tone: 'warn', text: `Over the ${money(limit)} limit set when the job was sent, so a manager has to OK it.` });

  // Duplicates
  const dup = invoices(x).all().find((o) => o.id !== i.id && o.id !== i.replaces && isLive(o) && o.vendorId === i.vendorId
    && ((normNumber(o.number) && normNumber(o.number) === normNumber(i.number)) || (i.woId && o.woId === i.woId && Math.abs(o.totalCents - i.totalCents) <= Math.max(100, o.totalCents / 100))));
  if (dup) c.push({ key: 'duplicate', tone: 'bad', text: `Looks like a second copy of ${dup.id.toUpperCase()} (${dup.number}, ${money(dup.totalCents)}, ${INVOICE_STATUS[dup.status].toLowerCase()}).`, overCents: i.totalCents });

  // What a fair bill comes to: the agreed trip, the job clock at the agreed rate, and parts at cost plus the agreed markup.
  let fairCents: number | undefined;
  if (terms && w?.actualMinutes && !lines.some((l) => l.kind === 'total')) {
    const parts = lines.filter((l) => l.kind === 'parts').reduce((s, l) => s + (l.receiptCents !== undefined ? Math.min(l.cents, Math.round(l.receiptCents * (1 + terms.partsMarkup / 10000))) : l.cents), 0);
    const other = lines.filter((l) => l.kind === 'other').reduce((s, l) => s + l.cents, 0);
    const trip = lines.some((l) => l.kind === 'trip') ? terms.tripCents : 0;
    fairCents = trip + Math.round(Math.min(laborHours || billableHours(w.actualMinutes), billableHours(w.actualMinutes)) * terms.hourlyCents) + parts + other + i.taxCents;
  }
  return { checks: c, fairCents };
}

export const flags = (i: Invoice) => i.checks.filter((k) => k.tone !== 'ok');
/** The most an invoice may be over what the checks can account for: each flag's amount, capped at the invoice. */
export const heldBackCents = (i: Invoice) => i.status === 'void' ? i.totalCents : i.status === 'disputed' || i.status === 'replaced' ? Math.max(0, i.totalCents - (i.offerCents ?? i.totalCents)) : 0;

// ── Steps ──────────────────────────────────────────────────────────────────

export interface NewInvoice {
  vendorId: string;
  woId?: string;
  number: string;
  date?: string;
  lines: InvoiceLine[];
  taxCents?: number;
  /** When missing, the lines plus tax. */
  totalCents?: number;
  source: 'portal' | 'office';
  text?: string;
  /** A corrected invoice for one that was sent back. */
  replaces?: string;
  unread?: string[];
}

function cleanLines(lines: InvoiceLine[]): InvoiceLine[] {
  const out = lines.filter((l) => l.cents || l.hours).map((l) => ({ ...l, description: (l.description || LINE_LABEL[l.kind]).trim().slice(0, 120) }));
  for (const l of out) {
    if (!Number.isFinite(l.cents) || l.cents < 0) fail(`Check the amount on "${l.description}".`);
    if (l.hours !== undefined && (!Number.isFinite(l.hours) || l.hours <= 0 || l.hours > 40)) fail('Enter labor hours between 0.25 and 40.');
    if (l.receiptCents !== undefined && (!Number.isFinite(l.receiptCents) || l.receiptCents < 0)) fail(`Check the receipt amount on "${l.description}".`);
  }
  if (!out.length) fail('Add at least one line to the invoice.');
  return out;
}

/** A vendor sends an invoice, or the office enters one that came by email. Clean invoices are approved by themselves. */
export function submitInvoice(x: Ops, n: NewInvoice, by: string): Invoice {
  const v = findUser(n.vendorId);
  if (!v || v.role !== 'vendor') fail('Pick the vendor this invoice is from.');
  const w = n.woId ? work(x).get(n.woId) ?? fail('That work order isn\'t on file.') : undefined;
  if (n.source === 'portal') {
    if (!w) fail('Pick the job this invoice is for.');
    if (w.assignee?.userId !== n.vendorId) fail('That job wasn\'t sent to you.');
  }
  const prev = n.replaces ? load(x, n.replaces) : undefined;
  if (prev && (prev.status !== 'disputed' || prev.vendorId !== n.vendorId)) fail('Only an invoice the office sent back can be corrected.');
  if (!prev && w && n.source === 'portal') {
    const live = invoiceFor(x, w.id);
    if (live && live.status !== 'disputed') fail(`You already sent ${live.number} for this job. It's ${INVOICE_STATUS[live.status].toLowerCase()}.`);
  }
  const number = n.number.trim().slice(0, 40) || fail('Enter the invoice number from the bill.');
  const lines = cleanLines(n.lines);
  const taxCents = Math.max(0, Math.round(n.taxCents ?? 0));
  const totalCents = n.totalCents ?? sum(lines) + taxCents;
  if (!Number.isFinite(totalCents) || totalCents <= 0) fail('The invoice total has to be more than $0.');
  if (totalCents > 5000000) fail('An invoice over $50,000 looks like a typo. Check it and try again.');
  const i: Invoice = {
    id: invoices(x).nextId(), vendorId: v.id, vendorName: v.name, number, date: n.date && /^\d{4}-\d{2}-\d{2}$/.test(n.date) ? n.date : x.today,
    woId: w?.id, turnId: w?.turnId, propertyId: w?.propertyId, unitId: w?.unitId,
    lines, taxCents, totalCents, source: n.source, text: n.text?.slice(0, 4000), unread: n.unread?.length ? n.unread.slice(0, 12).map((u) => u.slice(0, 120)) : undefined, submittedAt: x.now(), submittedBy: by, status: 'review', checks: [], replaces: prev?.id,
  };
  const r = checkInvoice(x, i);
  i.checks = r.checks; i.fairCents = r.fairCents;
  if (prev) { prev.status = 'replaced'; prev.replacedBy = i.id; put(x, prev, by, `Replaced by a corrected invoice, ${i.id.toUpperCase()}`); }
  put(x, i, by, `${n.source === 'portal' ? 'Sent' : 'Entered from a bill that came in'}: ${number}, ${money(totalCents)}${w ? ` for ${w.id.toUpperCase()}` : ''}${prev ? `, correcting ${prev.number}` : ''}`);
  const f = flags(i);
  if (!f.length) {
    i.status = 'approved'; i.approvedAt = x.now(); i.approvedBy = 'Automatic: every check passed';
    put(x, i, 'System', 'Approved automatically: matched to the job, at the agreed rates, within the limit');
    sendBack(x, i, 'vendor_bill');
  } else invoices(x).log(i.id, x.now(), 'System', `${f.length} thing${f.length > 1 ? 's' : ''} for the office to look at: ${f.map((k) => k.text).join(' ')}`, 'office');
  syncWork(x, i);
  if (w) work(x).log(w.id, x.now(), { kind: n.source === 'portal' ? 'vendor' : 'office', name: by }, `Invoice ${number}, ${money(totalCents)}: ${f.length ? 'with the office for review' : 'approved automatically'}`, 'team');
  if (x.ai?.available) {
    void reviewWithAi(x, i.id).catch(() => undefined);
    if (i.text && i.unread?.length) void readBillWithAi(x, i.id).catch(() => undefined);
  }
  return invoices(x).get(i.id)!;
}

/** The office takes the AI's reading of the bill in place of the line-by-line one. The checks run again on it. */
export function useAiReading(x: Ops, id: string, by: string): Invoice {
  const i = load(x, id);
  if (i.status !== 'review') fail(`This invoice is ${INVOICE_STATUS[i.status].toLowerCase()}, so its lines can't change.`);
  const r = i.aiRead ?? fail('There\'s no AI reading of this bill.');
  if (r.used) fail('The AI\'s reading is already in use.');
  const before = i.totalCents;
  i.lines = cleanLines(r.lines); i.taxCents = r.taxCents; i.totalCents = r.totalCents;
  // The reader found no invoice number, so the office's entry used the job's: take the AI's if it found one.
  if (r.number?.trim() && i.woId && i.number.startsWith(`${i.woId.toUpperCase()}-`)) i.number = r.number.trim();
  i.unread = undefined; r.used = true;
  const k = checkInvoice(x, i);
  i.checks = k.checks; i.fairCents = k.fairCents;
  put(x, i, by, `Used the AI's reading of the bill: ${i.lines.length} line${i.lines.length > 1 ? 's' : ''}, ${money(i.totalCents)}${before !== i.totalCents ? ` (was ${money(before)})` : ''}`);
  syncWork(x, i);
  // The second look was of the old lines: take it again on the new ones.
  if (x.ai?.available) { i.ai = undefined; invoices(x).save(i); void reviewWithAi(x, i.id).catch(() => undefined); }
  return i;
}

/** The office OKs an invoice. With a flag on it, they have to say why. */
export function approve(x: Ops, id: string, by: string, note = ''): Invoice {
  const i = load(x, id);
  if (i.status !== 'review') fail(i.status === 'approved' ? 'This invoice is already approved.' : `This invoice is ${INVOICE_STATUS[i.status].toLowerCase()}.`);
  const f = flags(i);
  if (f.some((k) => k.key === 'duplicate')) fail('This looks like a second copy of another invoice. Void it, or check the other one first.');
  // A warning (over the limit, not itemized) is what a manager's OK is for. A mismatch with the terms needs a reason on the record.
  const bad = f.filter((k) => k.tone === 'bad');
  if (bad.length && note.trim().length < 4) fail(`Say why you're paying it with ${bad.length === 1 ? 'a mismatch' : `${bad.length} mismatches`} against the job or the agreed rates. It goes on the record.`);
  i.status = 'approved'; i.approvedAt = x.now(); i.approvedBy = by; i.approveNote = note.trim() || undefined;
  put(x, i, by, `Approved ${money(i.totalCents)}${i.approveNote ? `: ${i.approveNote}` : ''}`);
  sendBack(x, i, 'vendor_bill');
  syncWork(x, i);
  return i;
}

/** Send it back to the vendor with the reason, and optionally what the company would pay. */
export function dispute(x: Ops, id: string, by: string, reason: string, offerCents?: number): Invoice {
  const i = load(x, id);
  if (i.status !== 'review' && i.status !== 'approved') fail(`This invoice is ${INVOICE_STATUS[i.status].toLowerCase()}, so it can't be sent back.`);
  if (reason.trim().length < 4) fail('Tell the vendor what\'s wrong, so they can send a corrected invoice.');
  if (offerCents !== undefined && (!Number.isFinite(offerCents) || offerCents <= 0 || offerCents >= i.totalCents)) fail(`What you'd pay has to be more than $0 and less than ${money(i.totalCents)}.`);
  i.status = 'disputed'; i.disputedAt = x.now(); i.disputedBy = by; i.disputeReason = reason.trim().replace(/[.\s]+$/, ''); i.offerCents = offerCents;
  i.approvedAt = undefined; i.approvedBy = undefined;
  put(x, i, by, `Sent back to ${i.vendorName}: ${i.disputeReason}${offerCents ? `. We'd pay ${money(offerCents)}` : ''}`);
  syncWork(x, i);
  if (i.woId) work(x).log(i.woId, x.now(), { kind: 'office', name: by }, `Invoice ${i.number} sent back to ${i.vendorName}: ${i.disputeReason}`, 'team');
  return i;
}

/** A copy sent twice, or a bill that isn't owed at all. */
export function voidInvoice(x: Ops, id: string, by: string, reason: string): Invoice {
  const i = load(x, id);
  if (i.status === 'paid') fail('This invoice is paid. Ask the vendor for a refund instead.');
  if (i.status === 'void') fail('This invoice is already voided.');
  if (reason.trim().length < 4) fail('Say why it\'s voided, for example "Second copy of I1".');
  i.status = 'void'; i.voidReason = reason.trim();
  put(x, i, by, `Voided: ${i.voidReason}`);
  syncWork(x, i);
  return i;
}

/**
 * Pay approved invoices. Simulated: nothing leaves a bank. The person who approved an
 * invoice can't also pay it, so every payment has two people behind it.
 */
export function pay(x: Ops, ids: string[], by: string, method: PayMethod): Invoice[] {
  const list = [...new Set(ids)].map((id) => load(x, id));
  if (!list.length) fail('Pick at least one invoice to pay.');
  if (!METHOD[method]) fail('Pick how to pay.');
  for (const i of list) {
    if (i.status !== 'approved') fail(`${i.number} from ${i.vendorName} is ${INVOICE_STATUS[i.status].toLowerCase()}, not approved.`);
    if (i.approvedBy === by) fail(`You approved ${i.number}, so someone else has to pay it.`);
  }
  const run = x.now().replace(/\D/g, '').slice(2, 12);
  return list.map((i, k) => {
    i.status = 'paid'; i.paidAt = x.now(); i.paidBy = by; i.method = method; i.paidRef = `SIM-${method.toUpperCase()}-${run}-${k + 1}`;
    put(x, i, by, `Paid ${money(i.totalCents)} by ${METHOD[method].toLowerCase()} (simulated, reference ${i.paidRef})`);
    sendBack(x, i, 'vendor_payment');
    syncWork(x, i);
    return i;
  });
}

// ── Reading ────────────────────────────────────────────────────────────────

/** For the turn page: what vendors have billed for the turn so far. */
export function turnSpend(x: Ops, turnId: string): { cents: number; count: number; open: number } {
  const list = invoices(x).all().filter((i) => i.turnId === turnId && isLive(i));
  return { cents: list.reduce((s, i) => s + i.totalCents, 0), count: list.length, open: list.filter((i) => i.status === 'review').length };
}

/** For the owner statement: approved and paid vendor invoices for jobs finished in the month. */
export function repairsFor(x: Ops, propertyId: string, month: string): { title: string; cents: number; vendor: string }[] {
  const out: { title: string; cents: number; vendor: string }[] = [];
  const billed = new Set<string>();
  for (const i of invoices(x).all()) {
    if (i.woId) billed.add(i.woId);
    if (i.propertyId !== propertyId || (i.status !== 'approved' && i.status !== 'paid')) continue;
    const w = i.woId ? work(x).get(i.woId) : undefined;
    if ((w?.doneAt ?? w?.closedAt ?? i.date).slice(0, 7) !== month) continue;
    out.push({ title: w ? w.title : `Invoice ${i.number}`, cents: i.totalCents, vendor: i.vendorName });
  }
  // Jobs billed before invoices were kept on their own (a total on the work order only).
  for (const w of work(x).all()) {
    if (billed.has(w.id) || w.propertyId !== propertyId || !w.invoiceCents || !w.invoiceApproved) continue;
    if ((w.doneAt ?? w.closedAt ?? w.createdAt).slice(0, 7) !== month) continue;
    out.push({ title: w.title, cents: w.invoiceCents, vendor: w.assignee?.name ?? '' });
  }
  return out;
}
/** Invoices still in review for a property and month: not on the owner statement yet. A likely second copy isn't counted twice. */
export const pendingFor = (x: Ops, propertyId: string, month: string) => invoices(x).all().filter((i) => i.propertyId === propertyId && i.status === 'review' && !i.checks.some((k) => k.key === 'duplicate' && k.tone === 'bad') && (i.woId ? work(x).get(i.woId)?.doneAt ?? i.date : i.date).slice(0, 7) === month);

/** One line per vendor: what they've billed, how often a check caught something, and their terms. */
export function vendorSummary(x: Ops): { vendorId: string; name: string; trade: string; terms?: VendorTerms; billedCents: number; count: number; flagged: number; heldBackCents: number }[] {
  const all = invoices(x).all();
  return USERS.filter((u) => u.role === 'vendor').map((u) => {
    const mine = all.filter((i) => i.vendorId === u.id);
    return {
      vendorId: u.id, name: u.name, trade: u.title ?? '', terms: termsFor(x, u.id),
      billedCents: mine.filter(isLive).reduce((s, i) => s + i.totalCents, 0), count: mine.length,
      flagged: mine.filter((i) => i.checks.some((k) => k.tone !== 'ok')).length,
      heldBackCents: mine.reduce((s, i) => s + heldBackCents(i), 0),
    };
  });
}

/** For Today and the morning summary. */
export function invoiceTodos(x: Ops, list: Invoice[], who: { review: boolean; pay: boolean; userName?: string }): Todo[] {
  const out: Todo[] = [];
  const review = list.filter((i) => i.status === 'review');
  if (who.review && review.length) {
    const bad = (i: Invoice, dup: boolean) => flags(i).find((k) => k.tone === 'bad' && (dup || k.key !== 'duplicate'));
    const worst = review.find((i) => bad(i, false)) ?? review.find((i) => bad(i, true)) ?? review[0];
    out.push({ title: `Review ${review.length} vendor invoice${review.length > 1 ? 's' : ''}`, detail: `${money(review.reduce((s, i) => s + i.totalCents, 0))} in all; ${worst.vendorName} ${worst.number}: ${(bad(worst, false) ?? bad(worst, true) ?? flags(worst)[0])?.text ?? 'needs a look'}`, urgency: 'today', href: '/invoices?tab=review', who: 'staff' });
  }
  const toPay = list.filter((i) => i.status === 'approved' && i.approvedBy !== who.userName);
  if (who.pay && toPay.length) out.push({ title: `Pay ${toPay.length} approved vendor invoice${toPay.length > 1 ? 's' : ''}`, detail: `${money(toPay.reduce((s, i) => s + i.totalCents, 0))}, oldest approved ${fmtDate(toPay.map((i) => i.approvedAt!).sort()[0].slice(0, 10))}`, urgency: 'soon', href: '/invoices?tab=approved', who: 'staff' });
  return out;
}

// ── AI's second look ───────────────────────────────────────────────────────

const AI_SYSTEM = `You review vendor invoices for an apartment management company's maintenance office before they're paid.
You get the job (what the resident reported and what the vendor said they did), how long the job clock ran, the invoice lines, the company's agreed rates with this vendor, and the checks the system already ran.
Point out only what those checks would miss: a part or price that looks high for the work described, work billed that doesn't match the job, or anything that looks off. Use typical US trade prices. If it looks fine, say so in the summary and list no concerns. Never invent facts that aren't in the text.`;
export const INVOICE_AI_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['summary', 'concerns'],
  properties: {
    summary: { type: 'string', description: 'One plain sentence for the office.' },
    concerns: { type: 'array', maxItems: 4, items: { type: 'object', additionalProperties: false, required: ['text', 'kind'], properties: { text: { type: 'string' }, kind: { type: 'string', enum: ['price', 'scope', 'duplicate', 'math', 'other'] } } } },
  },
} as const;

export async function reviewWithAi(x: Ops, id: string): Promise<void> {
  const ai = x.ai;
  const i0 = invoices(x).get(id);
  if (!ai?.available || !i0) return;
  const w = i0.woId ? work(x).get(i0.woId) : undefined;
  const t = termsFor(x, i0.vendorId);
  const text = [
    w ? `Job: ${w.title}. Reported: ${w.description}${w.resolution ? `\nVendor says they did: ${w.resolution}` : ''}${w.actualMinutes ? `\nJob clock: ${w.actualMinutes} minutes` : ''}` : 'Not matched to a job.',
    `Invoice ${i0.number} from ${i0.vendorName}, total ${money(i0.totalCents)}:\n${i0.lines.map((l) => `- ${LINE_LABEL[l.kind]}: ${l.description}${l.hours ? `, ${l.hours} h at ${money(l.rateCents ?? 0)}` : ''}, ${money(l.cents)}${l.receiptCents !== undefined ? ` (receipt ${money(l.receiptCents)})` : ''}`).join('\n')}${i0.taxCents ? `\n- Tax ${money(i0.taxCents)}` : ''}`,
    t ? `Agreed: ${money(t.hourlyCents)} an hour, ${money(t.tripCents)} trip charge, parts at most ${t.partsMarkup / 100}% over the receipt.` : 'No agreed rates on file.',
    `Checks already run:\n${i0.checks.map((k) => `- ${k.tone}: ${k.text}`).join('\n')}`,
    i0.text ? `The bill as it came in:\n${i0.text.slice(0, 2000)}` : '',
  ].filter(Boolean).join('\n\n');
  const res = await ai.json({ system: AI_SYSTEM, text, schema: INVOICE_AI_SCHEMA as unknown as Record<string, unknown>, maxTokens: 500 });
  const i = invoices(x).get(id);
  if (!i) return;
  const j = res.ok ? res.json as { summary?: unknown; concerns?: { text?: unknown; kind?: unknown }[] } : undefined;
  if (!j || typeof j.summary !== 'string' || !Array.isArray(j.concerns)) {
    i.aiSkipped = res.ok ? 'The AI answer didn\'t make sense, so it was ignored.' : res.reason;
    invoices(x).save(i);
    return;
  }
  const kinds = ['price', 'scope', 'duplicate', 'math', 'other'];
  i.ai = {
    at: x.now(), summary: j.summary.slice(0, 300),
    concerns: j.concerns.filter((k) => typeof k.text === 'string' && kinds.includes(String(k.kind))).slice(0, 4).map((k) => ({ text: String(k.text).slice(0, 240), kind: k.kind as InvoiceAi['concerns'][number]['kind'] })),
  };
  i.aiSkipped = undefined;
  invoices(x).save(i);
  invoices(x).log(i.id, x.now(), 'AI', `Second look: ${i.ai.summary}`, 'office');
}

const READ_SYSTEM = `You read the text of a contractor's invoice for an apartment management company and turn it into lines.
Use only what the text says. Each line is labor (with hours and an hourly rate when the bill gives them), trip (a trip or service call charge), parts, or other. Amounts are in US dollars. Leave out subtotals and the total line itself from the lines; give the total separately. If the bill gives no total, add up the lines and tax. Never invent a line or an amount.`;
export const READ_AI_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['lines', 'tax', 'total'],
  properties: {
    number: { type: 'string', description: 'The invoice number, if the bill shows one.' },
    lines: { type: 'array', maxItems: 20, items: { type: 'object', additionalProperties: false, required: ['kind', 'description', 'amount'], properties: {
      kind: { type: 'string', enum: ['labor', 'trip', 'parts', 'other'] }, description: { type: 'string' }, hours: { type: 'number' }, rate: { type: 'number' }, amount: { type: 'number' } } } },
    tax: { type: 'number' }, total: { type: 'number' },
  },
} as const;

/** When the line-by-line reader leaves lines it couldn't read, the AI reads the whole bill. Offered to the office, never applied on its own. */
export async function readBillWithAi(x: Ops, id: string): Promise<void> {
  const ai = x.ai;
  const i0 = invoices(x).get(id);
  if (!ai?.available || !i0?.text) return;
  const res = await ai.json({ system: READ_SYSTEM, text: i0.text.slice(0, 4000), schema: READ_AI_SCHEMA as unknown as Record<string, unknown>, maxTokens: 800 });
  const i = invoices(x).get(id);
  if (!i) return;
  const j = res.ok ? res.json as { number?: unknown; lines?: { kind?: unknown; description?: unknown; hours?: unknown; rate?: unknown; amount?: unknown }[]; tax?: unknown; total?: unknown } : undefined;
  const cents = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 50000 ? Math.round(v * 100) : undefined;
  const lines: InvoiceLine[] = [];
  for (const l of Array.isArray(j?.lines) ? j!.lines : []) {
    const amt = cents(l.amount);
    if (!['labor', 'trip', 'parts', 'other'].includes(String(l.kind)) || typeof l.description !== 'string' || amt === undefined) continue;
    const hours = typeof l.hours === 'number' && l.hours > 0 && l.hours <= 40 ? l.hours : undefined;
    const rate = cents(l.rate);
    lines.push({ kind: l.kind as LineKind, description: l.description.slice(0, 120), cents: amt, ...(l.kind === 'labor' && hours ? { hours, ...(rate ? { rateCents: rate } : {}) } : {}) });
  }
  const taxCents = cents(j?.tax) ?? 0;
  const totalCents = cents(j?.total) ?? sum(lines) + taxCents;
  if (!j || !lines.length || totalCents <= 0) {
    i.aiReadSkipped = res.ok ? 'The AI couldn\'t find the lines either.' : res.reason;
    invoices(x).save(i);
    return;
  }
  i.aiRead = { at: x.now(), number: typeof j.number === 'string' ? j.number.slice(0, 40) : undefined, lines, taxCents, totalCents };
  i.aiReadSkipped = undefined;
  invoices(x).save(i);
  invoices(x).log(i.id, x.now(), 'AI', `Read the bill as ${lines.length} line${lines.length > 1 ? 's' : ''}, ${money(totalCents)}. Waiting for the office to use it or not.`, 'office');
}

// ── Sample invoices ────────────────────────────────────────────────────────

const L = (kind: LineKind, description: string, dollars: number, more: Partial<InvoiceLine> = {}): InvoiceLine => ({ kind, description, cents: Math.round(dollars * 100), ...more });
const labor = (hours: number, rate: number, description = 'Labor'): InvoiceLine => ({ kind: 'labor', description, hours, rateCents: rate * 100, cents: Math.round(hours * rate * 100) });

/** A month of vendor bills: clean ones, one over the limit, an overcharge, a second copy, and one for a turn. */
export function seedInvoices(x: Ops): void {
  for (const [id, t] of Object.entries(SAMPLE_TERMS)) if (!termsFor(x, id)) invoices(x).saveTerms({ vendorId: id, ...t, updatedBy: 'Sample data', updatedAt: `${x.today}T08:00` });
  if (invoices(x).all().length) return;
  const at = (t: string): Ops => ({ ...x, now: () => t, today: t.slice(0, 10) });
  const office: Actor = { kind: 'office', name: 'Ray Ortiz' };
  const vend = (id: string): Actor => ({ kind: 'vendor', name: findUser(id)!.name, userId: id });
  const byName = (n: string) => x.ops.all().find((h) => h.name === n);
  const wos = work(x).all();

  /** A finished vendor job, for history the sample week doesn't have. */
  const pastJob = (vendor: string, h: string | undefined, unitId: string | undefined, j: { billCents: number; title: string; description: string; category: WorkOrder['category']; sent: string; start: string; minutes: number; resolution: string; turnId?: string }) => {
    const hh = h ? byName(h) : undefined;
    const unit = hh?.unitId ?? unitId;
    if (!unit) return undefined;
    const w = createRequest(at(j.sent), { unitId: unit, householdId: hh?.id, category: j.category, title: j.title, description: j.description, enterOk: true }, office);
    if (j.turnId) { w.turnId = j.turnId; work(x).save(w); }
    assign(at(j.sent), w.id, vendor, office);
    vendorAnswer(at(j.sent), w.id, findUser(vendor)!, true);
    schedule(at(j.sent), w.id, j.start, 2, vend(vendor));
    start(at(j.start), w.id, vend(vendor));
    const end = new Date(Date.parse(`${j.start}:00Z`) + j.minutes * 60000).toISOString().slice(0, 16);
    finish(at(end), w.id, j.resolution, vend(vendor), j.billCents, j.minutes);
    if (hh) residentConfirm(at(end), w.id, hh.id, true, 5);
    return work(x).get(w.id)!;
  };

  // 1. Water heater (Bright Line Plumbing): clean, but over the $350 limit, so it waits for a manager.
  const wh = wos.find((w) => w.title === 'Only lukewarm water');
  if (wh) {
    // The sample week recorded only a total on the job; the vendor's itemized bill replaces it.
    wh.invoiceCents = undefined; wh.invoiceApproved = undefined; work(x).save(wh);
    submitInvoice(at('2026-12-13T11:05'), { vendorId: 'acme', woId: wh.id, number: 'BL-2291', date: '2026-12-13', source: 'portal',
      lines: [L('trip', 'Service call', 65), labor(2.5, 95), L('parts', 'Lower heating element and thermostat, 40 gal', 117.5, { receiptCents: 10900 })] }, 'Bright Line Plumbing');
    // 2. The same bill again, emailed to the office two days later.
    submitInvoice(at('2026-12-15T16:20'), { vendorId: 'acme', woId: wh.id, number: 'BL 2291', date: '2026-12-13', source: 'office',
      text: 'Bright Line Plumbing\nInvoice # BL-2291\nDate: 12/13/2026\nService call  $65.00\nLabor 2.5 hrs @ $95.00  $237.50\nLower heating element and thermostat  $117.50\nTotal due  $420.00',
      lines: [L('trip', 'Service call', 65), labor(2.5, 95), L('parts', 'Lower heating element and thermostat', 117.5)] }, 'Ray Ortiz');
  }

  // 3. Air conditioner at Pine Hollow (Polar Air): clean, approved by itself, paid.
  const ac = pastJob('polar', 'Pat Kim', undefined, { billCents: 28500, title: 'Upstairs AC blowing warm', description: 'The upstairs air blows warm air in the afternoon.', category: 'heating_cooling', sent: '2026-12-02T08:30', start: '2026-12-03T09:00', minutes: 75, resolution: 'Replaced a failed run capacitor on the outdoor unit. Cooling normally.' });
  if (ac) {
    submitInvoice(at('2026-12-03T11:00'), { vendorId: 'polar', woId: ac.id, number: 'PA-10418', date: '2026-12-03', source: 'portal',
      lines: [L('trip', 'Trip charge', 85), labor(1.5, 110), L('parts', 'Run capacitor 45/5 MFD', 35, { receiptCents: 3100 })] }, 'Polar Air HVAC');
    const i = invoices(x).all().find((r) => r.number === 'PA-10418')!;
    pay(at('2026-12-10T14:00'), [i.id], 'Lena Brooks', 'ach');
  }

  // 4. Furnace tune-up at Maple Court (Polar Air): a higher rate than agreed and more hours than the job clock.
  const tune = pastJob('polar', 'Taylor Nguyen', undefined, { billCents: 51400, title: 'Furnace tune-up before winter', description: 'Yearly furnace check and filter change.', category: 'heating_cooling', sent: '2026-12-09T08:00', start: '2026-12-11T13:00', minutes: 95, resolution: 'Cleaned the burners, changed the filter, checked the flue and the igniter.' });
  if (tune) submitInvoice(at('2026-12-11T17:30'), { vendorId: 'polar', woId: tune.id, number: 'PA-10466', date: '2026-12-11', source: 'portal',
    lines: [L('trip', 'Trip charge', 85), labor(3, 135), L('parts', 'Pleated filter 16x25x1', 24)] }, 'Polar Air HVAC');

  // 5. Kitchen faucet at Oak Ridge (Bright Line Plumbing): clean, approved by itself, waiting to be paid.
  const faucet = pastJob('acme', 'Jordan Ellis', undefined, { billCents: 19800, title: 'Kitchen faucet loose and dripping', description: 'The kitchen faucet wobbles and drips from the base.', category: 'plumbing', sent: '2026-12-08T10:00', start: '2026-12-09T13:00', minutes: 50, resolution: 'Replaced the kitchen faucet cartridge and tightened the base.' });
  if (faucet) submitInvoice(at('2026-12-09T15:10'), { vendorId: 'acme', woId: faucet.id, number: 'BL-2274', date: '2026-12-09', source: 'portal',
    lines: [L('trip', 'Service call', 65), labor(1, 95), L('parts', 'Faucet cartridge', 38, { receiptCents: 3500 })] }, 'Bright Line Plumbing');

  // 6. Owen's turn in November (Polar Air): an HVAC service before the next resident, paid.
  const owen = turns(x).all().find((t) => t.fromName === 'Owen Fischer');
  if (owen) {
    const svc = pastJob('polar', undefined, owen.unitId, { billCents: 21700, title: 'Turn: HVAC service before move-in', description: 'Service the heat pump and change the filter before the next resident.', category: 'heating_cooling', sent: '2026-11-02T08:00', start: '2026-11-03T10:00', minutes: 60, resolution: 'Serviced the heat pump, changed the filter, cleaned the condensate line.', turnId: owen.id });
    if (svc) {
      submitInvoice(at('2026-11-03T12:00'), { vendorId: 'polar', woId: svc.id, number: 'PA-10203', date: '2026-11-03', source: 'portal',
        lines: [L('trip', 'Trip charge', 85), labor(1, 110), L('parts', 'Filter and condensate tablets', 22, { receiptCents: 1950 })] }, 'Polar Air HVAC');
      const i = invoices(x).all().find((r) => r.number === 'PA-10203')!;
      pay(at('2026-11-12T14:00'), [i.id], 'Lena Brooks', 'check');
    }
  }
}
