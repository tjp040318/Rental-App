// Turns report rows into printable rows (shared by the CLI and the demo).
import type { Store } from './store.ts';
import { rentRoll, delinquency, expiringLeases, dataChecks, portfolioSummary, money } from './product/reports.ts';
import { table } from './print.ts';

export function printAll(store: Store, today: string, out: (s: string) => void = console.log): void {
  const s = portfolioSummary(store);
  out(`\nPortfolio: ${s.properties} properties, ${s.units} units, ${s.occupied} occupied (${s.occupancyPct}%)`);
  out(`Units by source system: ${Object.entries(s.unitsBySystem).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  out('\nRent roll (all systems)');
  out(table(rentRoll(store).map((r) => ({ system: r.system, property: r.property, unit: r.unit, status: r.status, residents: r.residents, 'lease end': r.leaseEnd ?? '', rent: money(r.rentCents), balance: money(r.balanceCents) }))));
  out('\nDelinquency with aging');
  out(table(delinquency(store, today).map((d) => ({ system: d.system, property: d.property, unit: d.unit, residents: d.residents, owed: money(d.owedCents), '0-30': money(d.aging.current), '31-60': money(d.aging.d31_60), '61-90': money(d.aging.d61_90), '90+': money(d.aging.over90) }))));
  out('\nLeases ending in the next 90 days with no renewal on file');
  out(table(expiringLeases(store, today).map((e) => ({ system: e.system, property: e.property, unit: e.unit, residents: e.residents, ends: e.endDate, 'days left': e.daysLeft }))));
  out('\nData checks (problems found in the source systems)');
  out(table(dataChecks(store).map((f) => ({ severity: f.severity, system: f.system, record: f.recordId, problem: f.message }))));
}
