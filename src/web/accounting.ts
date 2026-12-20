// Accounting: the money side of every property in one place, in layers. The overview
// shows the month at a glance; tabs hold receivables, payments, late fees, ledgers and
// the month-end close; a pop-up holds one resident's full ledger.
import type { WebContext } from './context.ts';
import { can, households, feeIssues, seesPropName, seesProp, propertyOfRecord } from './context.ts';
import { esc, card, chip, stat, table, tabs, overlay, avatar, APP_NAME, form, field, input, button } from './ui.ts';
import { balance, unitInfo, money, fmtDate, fmtWhen, METHOD_LABEL } from '../ops/leasing.ts';
import { rentRoll, delinquency, dataChecks } from '../product/reports.ts';
import { openHref } from './panel.ts';
import { statementDraft, statementDue, finalDue, daysBetween } from '../ops/moveout.ts';
import { repairsFor, pendingFor } from '../ops/invoices.ts';
import { rentPostingCard } from './moves.ts';
import type { Property, Unit, Lease, LedgerEntry } from '../model.ts';

import { contractFor, managementFee, feeLabel } from '../ops/owners.ts';
import type { OwnerContract } from '../ops/owners.ts';

export interface OwnerStatement { propertyId: string; name: string; month: string; billedCents: number; collectedCents: number; collectedHereCents: number; feeCents: number; repairsCents: number; repairs: { title: string; cents: number }[]; netCents: number; owedCents: number; units: number; occupied: number; estimated: boolean; contract: OwnerContract; contractIsDefault: boolean; leases: number; leasingFeesCents: number; markupCents: number; pendingCents: number; pending: number }

/** One statement per property for the month that holds `today`: what was billed, collected, spent and sent on. */
export function ownerStatements(c: WebContext): OwnerStatement[] {
  const { x, store } = c;
  const month = c.today.slice(0, 7);
  const props = store.all<Property>('property').filter((p) => seesProp(c, p.id));
  const units = store.all<Unit>('unit');
  const leases = new Map(store.all<Lease>('lease').map((l) => [l.id, l]));
  const allLedger = store.all<LedgerEntry>('ledger_entry');
  const ledger = allLedger.filter((e) => e.date.slice(0, 7) === month);
  const rr = rentRoll(store);
  const dq = delinquency(store, c.today);
  const pays = x.ops.payments().filter((p) => p.at.slice(0, 7) === month);
  return props.map((p) => {
    const mine = units.filter((u) => u.propertyId === p.id);
    const rows = rr.filter((r) => r.property === p.name);
    const occ = rows.filter((r) => r.status.startsWith('occupied'));
    const billedCents = occ.reduce((s, r) => s + r.rentCents, 0);
    const ofProp = (e: LedgerEntry) => leases.get(e.leaseId)?.propertyId === p.id;
    // Some systems only send what is still owed, not the payments themselves. Then we
    // estimate collections as rent billed minus this month's charges still unpaid, and say so.
    const estimated = !allLedger.some((e) => e.kind === 'payment' && ofProp(e));
    const unpaid = ledger.filter((e) => e.kind === 'charge' && ofProp(e)).reduce((s, e) => s + Math.max(0, e.amountCents - (e.paidCents ?? 0)), 0);
    const synced = estimated ? Math.max(0, billedCents - unpaid) : ledger.filter((e) => e.kind === 'payment' && ofProp(e)).reduce((s, e) => s + Math.abs(e.amountCents), 0);
    const here = pays.filter((pay) => { const h = x.ops.get(pay.householdId); return !!h && unitInfo(x, h.unitId)?.property.id === p.id; }).reduce((s, pay) => s + pay.amountCents, 0);
    const collectedCents = synced + here;
    // Only vendor bills the office approved count; bills still in review are noted, not deducted.
    const repairs = repairsFor(x, p.id, month).map((r) => ({ title: r.vendor ? `${r.title} · ${r.vendor}` : r.title, cents: r.cents }));
    const held = pendingFor(x, p.id, month);
    const repairsCents = repairs.reduce((s, r) => s + r.cents, 0);
    const { contract, isDefault } = contractFor(x, p);
    const feeCents = managementFee(contract, collectedCents, occ.length);
    const newLeases = x.ops.all().filter((h) => h.lease?.countersignedAt?.slice(0, 7) === month && unitInfo(x, h.unitId)?.property.id === p.id).length;
    const leasingFeesCents = newLeases * contract.leasingFeeCents;
    const markupCents = Math.round((repairsCents * contract.repairMarkup) / 10000);
    const owedCents = dq.filter((d) => d.property === p.name).reduce((s, d) => s + d.owedCents, 0);
    return { propertyId: p.id, name: p.name, month, billedCents, collectedCents, collectedHereCents: here, feeCents, repairsCents, repairs, netCents: collectedCents - feeCents - leasingFeesCents - repairsCents - markupCents, owedCents, units: mine.length, occupied: occ.length, estimated, contract, contractIsDefault: isDefault, leases: newLeases, leasingFeesCents, markupCents, pendingCents: held.reduce((t, i) => t + i.totalCents, 0), pending: held.length };
  });
}

const monthName = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function statementCard(s: OwnerStatement, canEdit: boolean): string {
  const line = (label: string, cents: number, cls = '') => `<div class="sline${cls ? ' ' + cls : ''}"><span>${esc(label)}</span><span class="num">${esc(money(cents))}</span></div>`;
  return `<article class="statement" id="st-${esc(s.propertyId)}">
    <header><div><div class="eyebrow">Owner statement · ${esc(monthName(s.month))}</div><h3>${esc(s.name)}</h3><div class="small muted">${esc(s.contract.owner)} · ${s.occupied} of ${s.units} homes rented</div></div><div class="snet"><div class="statlabel">Due to owner</div><div class="statvalue">${esc(money(s.netCents))}</div></div></header>
    ${line('Rent billed', s.billedCents)}
    ${line(`Rent collected${s.estimated ? ', estimated' : ''}${s.collectedHereCents ? ` (${money(s.collectedHereCents)} taken in ${APP_NAME})` : ''}`, s.collectedCents)}
    ${line(`Management fee (${feeLabel(s.contract)}${s.contract.minimumCents ? `, at least ${money(s.contract.minimumCents)}` : ''})`, -s.feeCents, 'minus')}
    ${s.leases ? line(`Leasing fees (${s.leases} new lease${s.leases === 1 ? '' : 's'} at ${money(s.contract.leasingFeeCents)})`, -s.leasingFeesCents, 'minus') : ''}
    ${line(`Repairs${s.repairs.length ? ` (${s.repairs.length})` : ''}`, -s.repairsCents, 'minus')}
    ${s.repairs.length ? `<ul class="srepairs">${s.repairs.map((r) => `<li><span>${esc(r.title)}</span><span class="num">${esc(money(r.cents))}</span></li>`).join('')}</ul>` : ''}
    ${s.contract.repairMarkup ? line(`Repair markup (${s.contract.repairMarkup / 100}%)`, -s.markupCents, 'minus') : ''}
    ${line('Net to owner', s.netCents, 'total')}
    ${s.contractIsDefault ? `<p class="note warn small" style="margin:10px 0 0">No contract on file, so this uses an ${feeLabel(s.contract)} placeholder. Add the owner's terms to fix it.</p>` : ''}
    ${s.estimated ? `<p class="small muted" style="margin:10px 0 0">This property's system only sends what is still owed, so collections are rent billed minus this month's unpaid charges. Connect its payments for exact figures.</p>` : ''}
    ${s.pending ? `<p class="small muted" style="margin:10px 0 0">${s.pending} vendor invoice${s.pending === 1 ? '' : 's'} for ${esc(money(s.pendingCents))} still in review, so not taken off yet. <a href="/invoices?tab=review">See them</a></p>` : ''}
    ${s.owedCents ? `<p class="small muted" style="margin:10px 0 0">Residents still owe ${esc(money(s.owedCents))} here. It shows up once it's paid.</p>` : ''}
    ${canEdit ? `<div class="sfoot"><a class="btn ghost" href="#contract-${esc(s.propertyId)}">Edit the owner's terms</a>${s.contract.updatedBy ? `<span class="small muted">Last changed by ${esc(s.contract.updatedBy)}</span>` : ''}</div>` : ''}
  </article>`;
}

function contractPopup(s: OwnerStatement): string {
  const k = s.contract;
  const pct = (v: number) => String(v / 100);
  const body = form('owner_contract', s.propertyId, '/accounting?tab=owners', `
    ${field('Owner', input('owner', { value: s.contractIsDefault ? '' : k.owner, required: true }))}
    <div class="radio">${([['percent', 'Percent of rent collected'], ['per_home', 'Flat fee per rented home']] as const).map(([v, l]) => `<label><input type="radio" name="feeKind" value="${v}"${k.feeKind === v ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
    <div class="grid2">${field('Fee (percent, or dollars per home)', input('feeRate', { value: k.feeKind === 'percent' ? pct(k.feeRate) : (k.feeRate / 100).toFixed(2), required: true }))}
    ${field('Minimum each month ($)', input('minimum', { value: (k.minimumCents / 100).toFixed(2) }))}
    ${field('Fee per new lease ($)', input('leasingFee', { value: (k.leasingFeeCents / 100).toFixed(2) }))}
    ${field('Markup on repairs (%)', input('repairMarkup', { value: pct(k.repairMarkup) }))}</div>
    <p class="small muted">Statements for ${esc(s.name)} use these right away. Earlier statements aren't changed.</p>
    <div class="btnrow">${button('Save the terms', 'primary', 'data-busy="Saving"')}<a class="btn ghost" href="#">Cancel</a></div>`);
  return overlay(`contract-${s.propertyId}`, `${s.name}: owner's terms`, body, 'modal');
}


export const ACCOUNTING_TABS = ['overview', 'receivables', 'payments', 'fees', 'ledgers', 'deposits', 'close'] as const;

export function accountingPage(c: WebContext, url: URL): { body: string; tabs: string } {
  const { x } = c;
  const books = can(c, 'accounting');
  const pn = seesPropName(c);
  const rr = rentRoll(c.store).filter((r) => pn(r.property));
  const occupied = rr.filter((r) => r.status.startsWith('occupied'));
  const billed = occupied.reduce((s, r) => s + r.rentCents, 0);
  const dq = delinquency(c.store, c.today).filter((d) => pn(d.property));
  const owed = dq.reduce((s, d) => s + d.owedCents, 0);
  const hs = households(c);
  const byId = new Map(hs.map((h) => [h.id, h]));
  const pays = x.ops.payments().filter((p) => byId.has(p.householdId));
  const paid = pays.reduce((s, p) => s + p.amountCents, 0);
  const fees = feeIssues(c);
  const outbox = new Map((c.store.db.prepare('SELECT id, status FROM outbox').all() as { id: number; status: string }[]).map((r) => [r.id, r.status]));
  const waitingBack = pays.filter((p) => p.writeBackId && outbox.get(p.writeBackId) !== 'done' && outbox.get(p.writeBackId) !== 'kept').length;
  const problems = dataChecks(c.store).filter((f) => seesProp(c, propertyOfRecord(c, f.recordId)));
  const ledgerHs = hs.filter((h) => h.stage === 'resident' || h.stage === 'moving_in');
  const deposits = hs.filter((h) => h.lease && (h.stage === 'resident' || h.stage === 'moving_in'));

  const list = [
    { key: 'overview', label: 'Overview' },
    { key: 'receivables', label: 'Receivables', count: dq.length },
    { key: 'payments', label: 'Payments', count: pays.length },
    { key: 'fees', label: 'Late fees', count: fees.length },
    { key: 'ledgers', label: 'Resident ledgers' },
    { key: 'deposits', label: 'Deposits' },
    ...(books ? [{ key: 'owners', label: 'Owner statements' }, { key: 'close', label: 'Month-end close' }] : []),
  ];
  const want = url.searchParams.get('tab') ?? 'overview';
  const tab = list.some((l) => l.key === want) ? want : 'overview';
  const tabBar = tabs(list.map((l) => ({ label: l.label, href: l.key === 'overview' ? '/accounting' : `/accounting?tab=${l.key}`, on: l.key === tab, count: 'count' in l ? l.count : undefined })));

  const aging = { current: 0, d31_60: 0, d61_90: 0, over90: 0 };
  for (const d of dq) { aging.current += d.aging.current; aging.d31_60 += d.aging.d31_60; aging.d61_90 += d.aging.d61_90; aging.over90 += d.aging.over90; }
  const pct = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 10 : 0);

  // Month-end close: real checks on the data where we have it, and honest "not connected yet" where we don't.
  const steps: { label: string; done: boolean; note: string }[] = [
    { label: 'Every payment taken here is sent back to its system', done: waitingBack === 0, note: waitingBack ? `${waitingBack} still waiting in the outbox` : 'All sent' },
    { label: 'Late fees follow North Carolina\'s rules', done: fees.length === 0, note: fees.length ? `${fees.length} to fix` : 'None break the rules' },
    { label: 'No serious data problems in the connected systems', done: !problems.some((p) => p.severity === 'high'), note: `${problems.filter((p) => p.severity === 'high').length} serious, ${problems.length} in all` },
    { label: 'Deposits recorded for every new lease', done: deposits.every((h) => (h.lease?.depositCents ?? 0) > 0), note: `${deposits.length} leases started here` },
    { label: 'Bank accounts matched to the books', done: false, note: 'Needs a bank connection (not built yet)' },
    { label: 'Owner statements ready', done: books, note: books ? 'Ready to print on the Owner statements tab. Emailing them comes later' : 'Needs the accounting permission' },
  ];
  const closeDone = steps.filter((s) => s.done).length;
  const closeCard = card(`<div class="eyebrow">Month-end close</div><div style="display:flex;justify-content:space-between;align-items:baseline"><strong style="font-size:20px">${closeDone} of ${steps.length} done</strong>${books ? '<a href="/accounting?tab=close">See the steps →</a>' : ''}</div><div class="meter"><span style="width:${pct(closeDone, steps.length)}%"></span></div>`);

  let body = '';
  if (tab === 'overview') {
    const props = [...new Set(rr.map((r) => r.property))].sort();
    const propRows = props.map((p) => {
      const u = rr.filter((r) => r.property === p);
      const occ = u.filter((r) => r.status.startsWith('occupied'));
      const o = dq.filter((d) => d.property === p).reduce((s, d) => s + d.owedCents, 0);
      return [`<strong>${esc(p)}</strong>`, esc(u.length), esc(`${occ.length} (${pct(occ.length, u.length)}%)`), esc(money(occ.reduce((s, r) => s + r.rentCents, 0))), o ? `<strong>${esc(money(o))}</strong>` : '<span class="dim">$0.00</span>'];
    });
    const bar = (label: string, v: number, tone: string) => `<div style="flex:${Math.max(v, 0.0001)};background:${tone}" title="${esc(label)}: ${esc(money(v))}"></div>`;
    body = `<div class="split"><div>
      ${card(`<div class="eyebrow">Who owes, by age</div><div style="display:flex;justify-content:space-between;align-items:baseline"><strong style="font-size:26px;font-variant-numeric:tabular-nums">${esc(money(owed))}</strong><span class="muted small">${pct(owed, billed)}% of a month's rent</span></div>
        <div style="display:flex;height:10px;border-radius:99px;overflow:hidden;margin:12px 0 10px;gap:2px">${bar('0 to 30 days', aging.current, '#0F766E')}${bar('31 to 60', aging.d31_60, '#5EC4B6')}${bar('61 to 90', aging.d61_90, '#C2410C')}${bar('Over 90', aging.over90, '#A32820')}</div>
        <dl class="facts" style="grid-template-columns:repeat(4,1fr)"><div><dt>0 to 30 days</dt><dd>${esc(money(aging.current))}</dd></div><div><dt>31 to 60</dt><dd>${esc(money(aging.d31_60))}</dd></div><div><dt>61 to 90</dt><dd>${esc(money(aging.d61_90))}</dd></div><div><dt>Over 90</dt><dd>${esc(money(aging.over90))}</dd></div></dl>`)}
      <h2>By property</h2>${table(['Property', 'Homes', 'Occupied', 'Rent each month', 'Owed'], propRows, { numeric: [1, 3, 4] })}
    </div><div>${closeCard}
      ${fees.length ? card(`<div class="eyebrow" style="color:var(--bad)">Needs fixing</div><strong>${fees.length === 1 ? 'A late fee breaks' : `${fees.length} late fees break`} NC rules</strong><p class="muted small" style="margin:4px 0 8px">${esc(fees.map((f) => f.residents).join(', '))}</p><a href="/accounting?tab=fees">Review →</a>`) : ''}
      ${rentPostingCard(c)}
      ${card(`<div class="eyebrow">Not built yet</div><p class="muted small" style="margin:0">Bank accounts, reconciliation and the general ledger come next. Vendor bills are under <a href="/invoices">Vendor invoices</a> and owner statements under Owners.</p>`)}
    </div></div>`;
  } else if (tab === 'receivables') {
    const cell = (v: number) => (v ? esc(money(v)) : '<span class="dim">–</span>');
    body = `<p class="muted">Open charges in every connected system, grouped by how long ago they were posted.</p>` + table(['Property', 'Home', 'Residents', 'Owed', '0 to 30 days', '31 to 60', '61 to 90', 'Over 90'],
      dq.slice().sort((a, b) => b.owedCents - a.owedCents).map((d) => [esc(d.property), esc(d.unit), esc(d.residents), `<strong>${esc(money(d.owedCents))}</strong>`, cell(d.aging.current), cell(d.aging.d31_60), cell(d.aging.d61_90), cell(d.aging.over90)]),
      { numeric: [3, 4, 5, 6, 7], foot: ['<strong>Total</strong>', '', '', `<strong>${esc(money(owed))}</strong>`, esc(money(aging.current)), esc(money(aging.d31_60)), esc(money(aging.d61_90)), esc(money(aging.over90))], empty: 'Nobody owes anything.' });
  } else if (tab === 'payments') {
    body = table(['When', 'Household', 'Amount', 'Card fee', 'How', 'Sent back to their system'], pays.slice().reverse().map((p) => {
      const st = p.writeBackId ? outbox.get(p.writeBackId) : undefined;
      return [esc(fmtWhen(p.at)), `<a href="${openHref('/residents', p.householdId)}">${esc(byId.get(p.householdId)?.name ?? '')}</a>`, `<strong>${esc(money(p.amountCents))}</strong>`, p.feeCents ? esc(money(p.feeCents)) : '<span class="dim">–</span>', esc(METHOD_LABEL[p.method]),
        st === 'pending' ? chip('Waiting to send', 'warn') : st === 'done' ? chip('Sent', 'good') : st === 'failed' ? chip('Needs a file export', 'bad') : chip('Not needed', 'gray')];
    }), { numeric: [2, 3], foot: ['<strong>Total</strong>', '', `<strong>${esc(money(paid))}</strong>`, esc(money(pays.reduce((s, p) => s + p.feeCents, 0))), '', ''], empty: 'No payments yet. Try paying as a resident in the renter app.' });
  } else if (tab === 'fees') {
    body = `<p class="muted">North Carolina (G.S. 42-46): no late fee until rent is 5 days late, and no more than the greater of $15 or 5% of monthly rent. Fix these in the system that charged them.</p>` +
      table(['Resident', 'Home', 'Charged', 'Fee', 'Limit', 'Problem'], fees.map((f) => [esc(f.residents), esc(f.label), esc(fmtDate(f.date)), `<strong>${esc(money(f.feeCents))}</strong>`, esc(money(f.capCents)), `<span style="white-space:normal">${esc(f.problem)}</span>`]), { numeric: [3, 4], empty: 'Every late fee follows the rules.' });
  } else if (tab === 'ledgers') {
    const rows = ledgerHs.map((h) => ({ h, b: balance(x, h) }));
    body = `<p class="muted">Every resident's account. Open one to see each charge and payment.</p><div class="res">${rows.map(({ h, b }) => `<a class="rescard" href="#ledger-${h.id}">${avatar(h.name)}<div style="min-width:0"><div class="t">${esc(h.name)}</div><div class="d">${esc(unitInfo(x, h.unitId)?.label ?? '')}</div></div><div style="margin-left:auto;text-align:right"><div style="font-weight:650;font-variant-numeric:tabular-nums">${esc(money(b.owedCents))}</div><div class="small dim">${b.owedCents ? 'owed' : 'paid up'}</div></div></a>`).join('')}</div>` +
      rows.map(({ h, b }) => {
        const p = x.ops.payments(h.id);
        return overlay(`ledger-${h.id}`, h.name, `<p class="muted" style="margin-top:0">${esc(unitInfo(x, h.unitId)?.label ?? '')} · from ${esc(h.syncedLeaseId ? h.source : APP_NAME)}</p>
          <h3>Open charges</h3>${b.lines.length ? `<table class="lines">${b.lines.map((l) => `<tr><td>${esc(fmtDate(l.date))} · ${esc(l.description)} <span class="dim small">${esc(l.from === 'here' ? APP_NAME : l.from)}</span></td><td class="num">${esc(money(l.openCents))}</td></tr>`).join('')}${b.paidHereCents ? `<tr><td>Paid here</td><td class="num">-${esc(money(b.paidHereCents))}</td></tr>` : ''}<tr class="total"><td>Balance</td><td class="num">${esc(money(b.owedCents))}</td></tr></table>` : '<p class="muted">Nothing open.</p>'}
          <h3 style="margin-top:18px">Payments made here</h3>${p.length ? `<table class="lines">${p.slice().reverse().map((q) => `<tr><td>${esc(fmtWhen(q.at))} · ${q.method === 'bank' ? 'Bank transfer' : 'Card'}</td><td class="num">${esc(money(q.amountCents))}</td></tr>`).join('')}</table>` : '<p class="muted">None yet.</p>'}
          <p style="margin-top:16px"><a class="btn secondary" href="${openHref('/residents', h.id)}">Open their file</a></p>`, 'modal');
      }).join('');
  } else if (tab === 'deposits') {
    const total = deposits.reduce((s, h) => s + (h.lease?.depositCents ?? 0), 0);
    const leaving = hs.filter((h) => h.moveOut?.status === 'out');
    const returned = hs.filter((h) => h.moveOut?.statement);
    const toReturn = leaving.map((h) => ({ h, d: statementDraft(x, h), due: (h.moveOut!.interim ? finalDue(h.moveOut!) : statementDue(h.moveOut!))! }));
    body = `<div class="stats">${stat('Deposits on leases started here', money(total), `${deposits.length} leases`)}${stat('Statements due', String(leaving.length), leaving.length ? `next by ${fmtDate(toReturn.map((r) => r.due).sort()[0])}` : 'none waiting', '/moveouts?tab=statement')}${stat('Returned', money(returned.reduce((s, h) => s + h.moveOut!.statement!.refundCents, 0)), `${returned.length} statement${returned.length === 1 ? '' : 's'} sent`, '/moveouts?tab=done')}</div>
      ${toReturn.length ? `<h3>Deposits to settle</h3>${table(['Household', 'Held', 'Deductions so far', 'Due'], toReturn.map(({ h, d, due }) => [`<a href="${openHref('/moveouts', h.id, 'moveout')}">${esc(h.name)}</a>`, d.depositCents === undefined ? chip('Not on file', 'warn') : esc(money(d.depositCents)), esc(money(d.deductedCents)), `${esc(fmtDate(due))} ${chip(`${daysBetween(c.today, due)} days`, daysBetween(c.today, due) <= 7 ? 'warn' : 'gray')}`]), { numeric: [1, 2] })}<h3 style="margin-top:18px">Held on current leases</h3>` : ''}
      <p class="muted">Deposits on leases signed in ${APP_NAME}. Deposits on older leases live in the system that owns them and show here once that system's deposit report is connected.</p>` +
      table(['Household', 'Home', 'Move-in', 'Deposit', 'NC limit'], deposits.map((h) => [`<a href="${openHref('/residents', h.id)}">${esc(h.name)}</a>`, esc(unitInfo(x, h.unitId)?.label ?? ''), esc(fmtDate(h.lease!.startDate)), esc(money(h.lease!.depositCents)), esc(money(h.lease!.depositCapCents))]), { numeric: [3, 4], empty: 'No leases started here yet.' });
  } else if (tab === 'owners') {
    const sts = ownerStatements(c);
    const net = sts.reduce((t, s) => t + s.netCents, 0);
    body = `<div class="printbar"><p class="muted" style="margin:0">${sts.length} statement${sts.length === 1 ? '' : 's'} for ${esc(monthName(c.today.slice(0, 7)))} so far, ${esc(money(net))} to owners in all. Fees come from each owner's terms.</p><button type="button" class="btn secondary" data-print>Print or save as PDF</button></div>
    <div class="statements">${sts.map((st) => statementCard(st, books)).join('') || '<p class="muted">No properties you can see.</p>'}</div>${books ? sts.map(contractPopup).join('') : ''}`;
  } else if (tab === 'close') {
    body = `<div class="split"><div>${card(`<ul class="closelist">${steps.map((s) => `<li><span class="tick${s.done ? ' on' : ''}">${s.done ? '✓' : ''}</span><div><strong>${esc(s.label)}</strong><div class="small muted">${esc(s.note)}</div></div></li>`).join('')}</ul>`)}</div><div>${closeCard}<p class="note">The first four steps are checked live against your data. The last two need connections that come in later rounds.</p></div></div>`;
  }

  const kpis = `<div class="stats">
    ${stat('Rent each month', money(billed), `${occupied.length} occupied homes`)}
    <a class="stat${owed ? ' warn' : ''}" href="/accounting?tab=receivables"><div class="statlabel">Owed now</div><div class="statvalue">${esc(money(owed))}</div><div class="statnote">${dq.length} leases · ${pct(owed, billed)}% of a month</div></a>
    ${stat('Paid here', money(paid), `${pays.length} payments · ${waitingBack} waiting to go back`, '/accounting?tab=payments')}
    <a class="stat${fees.length ? ' bad' : ''}" href="/accounting?tab=fees"><div class="statlabel">Late fees to fix</div><div class="statvalue">${fees.length}</div><div class="statnote">North Carolina rules</div></a>
  </div>`;
  return { body: (tab === 'overview' ? kpis : '') + body, tabs: tabBar };
}
