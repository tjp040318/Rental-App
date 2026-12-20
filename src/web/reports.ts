// Read-only reports across every connected system (the first version's pages).
import type { WebContext } from './context.ts';
import { seesPropName, seesProp, propertyOfRecord } from './context.ts';
import { esc, table, stat } from './ui.ts';
import { rentRoll, delinquency, expiringLeases, dataChecks, money } from '../product/reports.ts';
import type { Property, Unit } from '../model.ts';
import type { Store } from '../store.ts';
import { CATALOG } from '../connectors/catalog.ts';

const SYSTEM_NAMES: Record<string, string> = Object.fromEntries(CATALOG.map((c) => [c.system, c.name.replace(/ \(.*\)$/, '')]));
SYSTEM_NAMES.yardi = 'Yardi (export)';
SYSTEM_NAMES.csv = 'File import';
SYSTEM_NAMES.hairent = 'HaiRent';
export const sysName = (s: string) => SYSTEM_NAMES[s] ?? s;

export function systemsIn(store: Store): string[] {
  return [...new Set(store.all<Unit>('unit').map((u) => u.source.system))].sort();
}

const badge = (system: string) => `<span class="chip ${system === 'rentvine' ? 'teal' : system === 'yardi' ? 'indigo' : 'gray'}">${esc(sysName(system))}</span>`;
const match = (system: string) => (s: string) => system === 'all' || s === system;

export function overview(ctx: WebContext, system: string): string {
  const m = match(system);
  const pn = seesPropName(ctx);
  const units = ctx.store.all<Unit>('unit').filter((u) => m(u.source.system) && seesProp(ctx, u.propertyId));
  const props = ctx.store.all<Property>('property').filter((p) => m(p.source.system) && seesProp(ctx, p.id));
  const rr = rentRoll(ctx.store).filter((r) => m(r.system) && pn(r.property));
  const occupied = rr.filter((r) => r.status.startsWith('occupied')).length;
  const owed = delinquency(ctx.store, ctx.today).filter((d) => m(d.system) && pn(d.property));
  const ending = expiringLeases(ctx.store, ctx.today).filter((e) => m(e.system) && pn(e.property));
  const problems = dataChecks(ctx.store).filter((f) => m(f.system) && seesProp(ctx, propertyOfRecord(ctx, f.recordId)));
  const occ = units.length ? Math.round((occupied / units.length) * 1000) / 10 : 0;
  const q = system === 'all' ? '' : `?system=${encodeURIComponent(system)}`;
  const card = (label: string, value: string, href: string, note = '') => stat(label, value, note, href + q);
  const cards = `<div class="stats">
    ${card('Properties', String(props.length), '/rent-roll')}
    ${card('Units', String(units.length), '/rent-roll', `${occupied} occupied`)}
    ${card('Occupancy', `${occ}%`, '/rent-roll')}
    ${card('Owed', money(owed.reduce((s, d) => s + d.owedCents, 0)), '/delinquency', `${owed.length} leases`)}
    ${card('Leases ending in 90 days', String(ending.length), '/expiring', 'no renewal on file')}
    ${card('Data problems', String(problems.length), '/checks', `${problems.filter((p) => p.severity === 'high').length} high`)}
  </div>`;
  const bySystem = systemsIn(ctx.store).filter(m).filter((s) => rr.some((r) => r.system === s)).map((s) => {
    const u = rr.filter((r) => r.system === s);
    return [badge(s), esc(new Set(u.map((r) => r.property)).size), esc(u.length), esc(u.filter((r) => r.status.startsWith('occupied')).length)];
  });
  return cards + '<h2>By source system</h2>' + table(['System', 'Properties', 'Units', 'Occupied'], bySystem, { numeric: [1, 2, 3] });
}

export function rentRollPage(ctx: WebContext, system: string): string {
  const rows = rentRoll(ctx.store).filter((r) => match(system)(r.system) && seesPropName(ctx)(r.property));
  return table(['System', 'Property', 'Unit', 'Status', 'Residents', 'Lease start', 'Lease end', 'Rent', 'Balance'],
    rows.map((r) => [badge(r.system), esc(r.property), esc(r.unit), `<span class="chip ${r.status === 'vacant' ? 'gray' : r.status === 'occupied' ? 'good' : 'warn'}">${esc(r.status)}</span>`,
      esc(r.residents), esc(r.leaseStart ?? ''), esc(r.leaseEnd ?? ''), esc(money(r.rentCents)), esc(money(r.balanceCents))]),
    { numeric: [7, 8] });
}

export function delinquencyPage(ctx: WebContext, system: string): string {
  const rows = delinquency(ctx.store, ctx.today).filter((r) => match(system)(r.system) && seesPropName(ctx)(r.property));
  const sum = (f: (r: (typeof rows)[number]) => number) => money(rows.reduce((s, r) => s + f(r), 0));
  const cell = (c: number) => (c ? esc(money(c)) : '<span class="dim">–</span>');
  return '<p class="muted">Open charges grouped by how many days ago they were posted.</p>' +
    table(['System', 'Property', 'Unit', 'Residents', 'Owed', '0–30 days', '31–60', '61–90', 'Over 90'],
      rows.map((r) => [badge(r.system), esc(r.property), esc(r.unit), esc(r.residents), `<strong>${esc(money(r.owedCents))}</strong>`, cell(r.aging.current), cell(r.aging.d31_60), cell(r.aging.d61_90), cell(r.aging.over90)]),
      { numeric: [4, 5, 6, 7, 8], foot: ['', '<strong>Total</strong>', '', '', `<strong>${esc(sum((r) => r.owedCents))}</strong>`, esc(sum((r) => r.aging.current)), esc(sum((r) => r.aging.d31_60)), esc(sum((r) => r.aging.d61_90)), esc(sum((r) => r.aging.over90))] });
}

export function expiringPage(ctx: WebContext, system: string): string {
  const rows = expiringLeases(ctx.store, ctx.today).filter((r) => match(system)(r.system) && seesPropName(ctx)(r.property));
  return '<p class="muted">Current leases ending in the next 90 days with no renewal or new lease on file.</p>' +
    table(['System', 'Property', 'Unit', 'Residents', 'Ends', 'Days left'],
      rows.map((r) => [badge(r.system), esc(r.property), esc(r.unit), esc(r.residents), esc(r.endDate), `<span class="chip ${r.daysLeft <= 30 ? 'warn' : 'good'}">${esc(r.daysLeft)}</span>`]),
      { numeric: [5] });
}

export function checksPage(ctx: WebContext, system: string): string {
  const rows = dataChecks(ctx.store).filter((r) => match(system)(r.system) && seesProp(ctx, propertyOfRecord(ctx, r.recordId)));
  return '<p class="muted">Problems found in the data each system sent us. Each one is something to fix in that system.</p>' +
    table(['Severity', 'System', 'Problem', 'Record'],
      rows.map((f) => [`<span class="chip ${f.severity === 'high' ? 'bad' : f.severity === 'medium' ? 'warn' : 'gray'}">${esc(f.severity)}</span>`, badge(f.system), esc(f.message), `<code>${esc(f.recordId)}</code>`]));
}

export function connectionsPage(ctx: WebContext): string {
  const live = ctx.connections.map(({ connector: c, summary: s }) => {
    const counts = Object.entries(s.entities).map(([e, n]) => `${n!.created + n!.updated + n!.unchanged} ${e.replace('_', ' ')}s`).join(', ');
    return [esc(c.label.replace(/ from \/.*$/, '').replace(/\(http:\/\/127\.0\.0\.1[^)]*\)/, '(local stand-in)')), esc(c.route.replace('_', ' ')),
      `<span class="chip ${s.status === 'ok' ? 'good' : s.status === 'partial' ? 'warn' : 'bad'}">${esc(s.status)}</span>`, esc(counts || s.failures.join('; '))];
  });
  const catalog = CATALOG.map((c) => [esc(c.name), esc(c.route.replace('_', ' ')), esc(`${c.openness}/5`), esc(c.access), esc(c.cost)]);
  const outbox = ctx.store.db.prepare('SELECT id, connector_id, request, status, created_at FROM outbox ORDER BY id DESC').all() as { id: number; connector_id: string; request: string; status: string; created_at: string }[];
  const byConn = new Map(ctx.connections.map(({ connector: c }) => [c.id, c]));
  const how = (connId: string) => {
    const c = byConn.get(connId);
    if (!c) return 'Unknown connection';
    if (c.route === 'file_import') return 'Read-only file import: download the file below and import it into the system';
    if (c.capabilities.write.length === 0) return 'Sends on the next sync once write access is turned on for this connection';
    return 'Sends on the next sync';
  };
  const OPS: Record<string, string> = { create_lease: 'New lease', post_payment: 'Payment', create_work_order: 'Work order', post_charge: 'Charge', update_work_order_status: 'Work order update', renew_lease: 'Lease renewal', deposit_disposition: 'Deposit statement', unit_ready: 'Home ready', vendor_bill: 'Vendor bill', vendor_payment: 'Vendor payment' };
  const waiting = outbox.map((o) => {
    const r = JSON.parse(o.request) as { op: string; payload: Record<string, unknown> };
    const what = r.op === 'vendor_bill' || r.op === 'vendor_payment' ? `${r.payload.vendor ?? ''} ${r.payload.number ?? ''}, ${money(Number(r.payload.amountCents ?? r.payload.totalCents ?? 0))}`.trim() : r.op === 'unit_ready' ? `Ready ${r.payload.readyDate}, ${r.payload.turnDays} days` : r.op === 'deposit_disposition' ? `${money(Number(r.payload.depositCents))} deposit, ${money(Number(r.payload.refundCents))} back` : r.op === 'renew_lease' ? `${(r.payload.residents as string[]).join(', ')}, ${r.payload.term} from ${r.payload.startDate}` : r.op === 'create_lease' ? `${(r.payload.residents as string[]).join(', ')}, from ${r.payload.startDate}` : r.op === 'post_payment' ? `${money(Number(r.payload.amountCents))} by ${r.payload.method}` : '';
    return [esc(OPS[r.op] ?? r.op), esc(what), esc(byConn.get(o.connector_id)?.label.replace(/ from \/.*$/, '').replace(/\(http:\/\/127\.0\.0\.1[^)]*\)/, '').trim() ?? o.connector_id), `<span class="chip ${o.status === 'pending' ? 'warn' : o.status === 'done' || o.status === 'kept' ? 'good' : 'bad'}">${esc(o.status === 'pending' ? 'Waiting' : o.status === 'kept' ? 'Kept in HaiRent' : o.status)}</span>`, `<span class="small muted" style="white-space:normal">${esc(o.status === 'kept' ? 'Nothing to send: this property runs on HaiRent now' : how(o.connector_id))}</span>`];
  });
  const files = [...new Set(outbox.filter((o) => o.status === 'pending' && byConn.get(o.connector_id)?.route === 'file_import').map((o) => o.connector_id))];
  return '<h2>Changes waiting to go back to your systems</h2><p class="muted">New leases and payments made here go back to the system that owns the home, so it stays your record of truth.</p>' +
    table(['Change', 'Details', 'Goes to', 'Status', 'How it gets there'], waiting, { empty: 'Nothing waiting. Sign a lease or pay rent in the renter app and it shows up here.' }) +
    files.map((f) => `<p><a class="btn secondary" href="/send-back.csv?connection=${encodeURIComponent(f)}">Download import file for ${esc(byConn.get(f)?.system === 'yardi' ? 'Yardi' : f)}</a></p>`).join('') +
    '<h2>This sample</h2>' + table(['Connection', 'How', 'Last sync', 'What came in'], live) +
    '<h2>What each system takes to connect</h2><p class="muted">"(3P)" means the figure comes from an integration vendor, not the system itself.</p>' +
    table(['System', 'Way in', 'Openness', 'Access', 'Cost'], catalog);
}


/** Pending write-backs for a read-only connection, as a CSV the operator can import into their own system. */
export function sendBackCsv(ctx: WebContext, connectionId: string): string {
  const rows = ctx.store.db.prepare("SELECT id, request, created_at FROM outbox WHERE connector_id = ? AND status = 'pending' ORDER BY id").all(connectionId) as { id: number; request: string; created_at: string }[];
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = ['change_id,type,unit_code,lease_code,residents,start_date,end_date,rent,deposit,amount,method,date,created_at,work_order,title,priority,status,description'];
  for (const r of rows) {
    const w = JSON.parse(r.request) as { op: string; target: Record<string, string>; payload: Record<string, unknown> };
    const p = w.payload;
    const dollars = (c: unknown) => (c === undefined ? '' : (Number(c) / 100).toFixed(2));
    lines.push([r.id, w.op, w.target.unitExternalId ?? '', w.target.leaseExternalId ?? '', Array.isArray(p.residents) ? (p.residents as string[]).join('; ') : '',
      p.startDate ?? '', p.endDate ?? '', dollars(p.rentCents), dollars(p.depositCents), w.op === 'post_payment' ? dollars(p.amountCents) : '', p.method ?? '', p.date ?? '', r.created_at,
      w.target.workOrderId ?? '', p.title ?? '', p.priority ?? '', p.status ?? '', p.description ?? ''].map(q).join(','));
  }
  return lines.join('\n') + '\n';
}
