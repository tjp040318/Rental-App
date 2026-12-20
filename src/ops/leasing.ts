// The leasing-to-rent workflow: inquiry, tour, application, screening, lease,
// move-in, rent. Every step is logged on the household's timeline. Anything that
// belongs in the operator's own system (a new lease, a payment) is queued as a
// write-back to whichever connector owns that unit, the same way work orders are.
import type { Store } from '../store.ts';
import type { Lease, LedgerEntry, Property, Resident, Unit } from '../model.ts';
import { OpsStore } from './store.ts';
import type { Application, ChecklistItem, Household, Applicant, Stage, Payment } from './types.ts';
import {
  FEES, screen, simulatedReport, adverseActionNotice, ncDepositCapCents, ncLateFeeCapCents, NC_LATE_FEE_GRACE_DAYS,
  proratedRentCents, addMonths, addDays, leasePacket, cardFeeCents, fullMonthlyCents,
} from './rules.ts';

export interface Ops { store: Store; ops: OpsStore; today: string; now: () => string; /** AI helper; absent or unavailable means rules and history only. */ ai?: AiProvider }

import type { AiProvider } from '../ai/provider.ts';
import { renewalTodo } from './renewals.ts';
import { moveOutTodo } from './moveout.ts';

export function makeOps(store: Store, today: string): Ops {
  // `now` reads `today` off the object, so moving the demo's day (a reset) moves the clock too.
  const o: Ops = { store, ops: new OpsStore(store.db), today, now: () => `${o.today}T${new Date().toTimeString().slice(0, 5)}` };
  return o;
}

export class WorkflowError extends Error {}
const fail = (msg: string): never => { throw new WorkflowError(msg); };

/** Facts about each building that the source systems don't send. Editable per customer. */
export const PROPERTY_PROFILES: Record<string, { yearBuilt?: number; officePhone?: string }> = {
  'oakridge-export/property/oak1': { yearBuilt: 1974 },
  'triangle-rentvine/property/11': { yearBuilt: 1998 },
  'triangle-rentvine/property/12': { yearBuilt: 2009 },
};

export interface UnitInfo { unit: Unit; property: Property; label: string; rentCents: number; system: string; connectorId: string; yearBuilt?: number }

export function unitInfo(x: Ops, unitId: string | undefined): UnitInfo | undefined {
  if (!unitId) return undefined;
  const unit = x.store.get<Unit>(unitId);
  if (!unit) return undefined;
  const property = x.store.get<Property>(unit.propertyId)!;
  return {
    unit, property, label: unitLabel(property?.name ?? '?', unit.name), rentCents: unit.marketRentCents ?? 0,
    system: unit.source.system, connectorId: unit.source.connectorId, yearBuilt: PROPERTY_PROFILES[unit.propertyId]?.yearBuilt,
  };
}
export const unitLabel = (property: string, unit: string) => `${property}, unit ${unit}`;

// ── Availability ────────────────────────────────────────────────────────────

export interface Availability {
  unitId: string; label: string; property: string; beds?: number; baths?: number; sqft?: number;
  rentCents: number; monthlyTotalCents: number; availableFrom: string; heldBy?: string; interested: number;
}

const HOLDING: Stage[] = ['approved', 'lease_sent', 'moving_in'];

/** Vacant units, plus units whose lease ends in the next 75 days with nothing lined up after. */
export function availability(x: Ops): Availability[] {
  const leases = x.store.all<Lease>('lease');
  const households = x.ops.all();
  const out: Availability[] = [];
  for (const unit of x.store.all<Unit>('unit')) {
    const current = leases.find((l) => l.unitId === unit.id && l.status === 'current');
    const future = leases.find((l) => l.unitId === unit.id && l.status === 'future');
    let from: string | undefined;
    if (!current && !future && unit.status !== 'occupied') from = x.today;
    // A lease past its end date that's still current is a holdover (month to month): still occupied.
    else if (current?.endDate && !future && current.endDate >= x.today && current.endDate <= addDays(x.today, 75)) from = addDays(current.endDate, 1);
    if (!from) continue;
    const info = unitInfo(x, unit.id)!;
    const holder = households.find((h) => h.unitId === unit.id && (HOLDING.includes(h.stage) || (h.stage === 'resident' && h.lease)));
    out.push({
      unitId: unit.id, label: info.label, property: info.property.name, beds: unit.beds, baths: unit.baths, sqft: unit.sqft,
      rentCents: info.rentCents, monthlyTotalCents: fullMonthlyCents(info.rentCents), availableFrom: from, heldBy: holder?.name,
      interested: households.filter((h) => h.unitId === unit.id && !['denied', 'lost', 'resident', 'moved_out'].includes(h.stage)).length,
    });
  }
  return out.sort((a, b) => a.availableFrom.localeCompare(b.availableFrom) || a.label.localeCompare(b.label));
}

// ── Steps ───────────────────────────────────────────────────────────────────

function load(x: Ops, id: string): Household { return x.ops.get(id) ?? fail('That person isn\'t on file.'); }
function put(x: Ops, h: Household, who: 'renter' | 'staff' | 'system', text: string): Household {
  x.ops.save(h); x.ops.log(h.id, x.now(), who, text); return h;
}

export interface NewInquiry {
  name: string; email?: string; phone?: string; source: string; unitId?: string; desiredMoveIn?: string;
  tour?: { at: string; kind: 'in_person' | 'self_guided' | 'video' };
}

export function createInquiry(x: Ops, input: NewInquiry, who: 'renter' | 'staff' = 'renter'): Household {
  const name = input.name.trim();
  if (!name) fail('Add a name.');
  if (!input.email?.trim() && !input.phone?.trim()) fail('Add an email or a phone number so we can reach them.');
  const h: Household = {
    id: x.ops.nextId(), stage: 'inquiry', name, email: input.email?.trim() || undefined, phone: input.phone?.trim() || undefined,
    source: input.source, unitId: input.unitId || undefined, desiredMoveIn: input.desiredMoveIn || undefined, createdAt: x.now(),
  };
  const where = unitInfo(x, h.unitId)?.label;
  put(x, h, who, `Asked about ${where ?? 'a home'} (from ${h.source})`);
  if (input.tour) {
    h.repliedAt = x.now();
    return bookTour(x, h.id, input.tour.at, input.tour.kind, who);
  }
  return h;
}

export function reply(x: Ops, id: string): Household {
  const h = load(x, id);
  h.repliedAt = x.now();
  return put(x, h, 'staff', 'Sent a reply with open tour times and the self-scheduling link (simulated message)');
}

const TOUR_KIND = { in_person: 'In-person tour', self_guided: 'Self-guided tour', video: 'Video tour' } as const;
export const tourKindLabel = (k: keyof typeof TOUR_KIND) => TOUR_KIND[k];

export function bookTour(x: Ops, id: string, at: string, kind: 'in_person' | 'self_guided' | 'video', who: 'renter' | 'staff'): Household {
  const h = load(x, id);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at)) fail('Pick a day and time for the tour.');
  if (at.slice(0, 10) < x.now().slice(0, 10)) fail('Pick a time that hasn\'t passed.');
  const again = h.tour ? 'Moved the tour' : 'Booked';
  h.tour = { at, kind, status: 'booked' };
  if (['inquiry', 'toured', 'tour_booked'].includes(h.stage)) h.stage = 'tour_booked';
  h.repliedAt ??= x.now();
  const extra = kind === 'self_guided' ? '. ID check and door code sent by text (simulated)' : '. Confirmation and reminder texts set (simulated)';
  return put(x, h, who, `${again} ${TOUR_KIND[kind].toLowerCase()} for ${fmtWhen(at)}${extra}`);
}

export function markTour(x: Ops, id: string, outcome: 'done' | 'no_show'): Household {
  const h = load(x, id);
  if (!h.tour) fail('No tour is booked.');
  h.tour!.status = outcome;
  if (outcome === 'done') { if (h.stage === 'tour_booked') h.stage = 'toured'; return put(x, h, 'staff', 'Toured. Application link sent (simulated message)'); }
  h.stage = 'inquiry';
  return put(x, h, 'staff', 'Missed the tour. Sent a text offering new times (simulated)');
}

export interface ApplicationInput {
  coApplicants: { name: string; email?: string }[];
  guarantor?: { name: string; email?: string; monthlyIncomeCents?: number };
  monthlyIncomeCents: number;
  employer?: string;
  incomeCheck: 'payroll_link' | 'documents';
  pets: { kind: string; weightLbs?: number }[];
  vehicles: number;
  occupants: number;
  desiredMoveIn?: string;
  consent: boolean;
  unitId?: string;
  report?: { creditScore: number; evictionsInLookback: number }; // seed data only; otherwise simulated
}

export function submitApplication(x: Ops, id: string, input: ApplicationInput): Household {
  const h = load(x, id);
  if (['applied', 'approved', 'lease_sent', 'moving_in', 'resident'].includes(h.stage)) fail('An application is already in.');
  if (!input.consent) fail('Agree to the screening check to send the application.');
  if (input.unitId) h.unitId = input.unitId;
  const info = unitInfo(x, h.unitId) ?? fail('Pick the home you\'re applying for.');
  if (!(input.monthlyIncomeCents > 0)) fail('Add your household\'s monthly income before taxes.');
  const applicants: Applicant[] = [{ name: h.name, email: h.email, role: 'applicant' },
    ...input.coApplicants.filter((c) => c.name.trim()).map((c) => ({ name: c.name.trim(), email: c.email?.trim() || undefined, role: 'co_applicant' as const }))];
  if (input.guarantor?.name.trim()) applicants.push({ name: input.guarantor.name.trim(), email: input.guarantor.email, role: 'guarantor' });
  const adults = applicants.filter((a) => a.role !== 'guarantor').length;
  const app: Application = {
    submittedAt: x.now(), applicants, monthlyIncomeCents: input.monthlyIncomeCents, employer: input.employer?.trim() || undefined,
    incomeCheck: input.incomeCheck, pets: input.pets, vehicles: input.vehicles, occupants: input.occupants,
    feePaidCents: FEES.applicationPerAdultCents * adults,
  };
  if (input.desiredMoveIn) h.desiredMoveIn = input.desiredMoveIn;
  h.application = app;
  h.stage = 'applied';
  put(x, h, 'renter', `Applied for ${info.label}: ${adults} adult${adults > 1 ? 's' : ''}${input.guarantor?.name ? ' and a guarantor' : ''}. Paid ${money(app.feePaidCents)} application fee (simulated)`);

  const report = input.report ?? simulatedReport(h.email ?? h.name);
  const r = screen({ rentCents: info.rentCents, monthlyIncomeCents: app.monthlyIncomeCents, creditScore: report.creditScore,
    evictionsInLookback: report.evictionsInLookback, hasGuarantor: applicants.some((a) => a.role === 'guarantor') });
  const reviewNotes: string[] = [];
  if (app.incomeCheck === 'documents') reviewNotes.push('Income is from uploaded pay stubs, not a payroll connection. Check them before approving: fake pay stubs are the most common kind of application fraud.');
  const needsReview = r.decision !== 'approve' || reviewNotes.length > 0;
  h.screening = { ranAt: x.now(), creditScore: report.creditScore, evictionsInLookback: report.evictionsInLookback, decision: r.decision,
    incomeRatio: r.incomeRatio, reasons: r.reasons, conditions: r.conditions, needsReview, reviewNotes };
  const outcome = { approve: 'meets every rule', conditional: 'meets the rules only with a condition', deny: 'doesn\'t meet the rules' }[r.decision];
  put(x, h, 'system', `Screening done (simulated): income ${r.incomeRatio}x rent, credit ${report.creditScore}, ${outcome}`);
  if (!needsReview) return decide(x, id, 'approve', 'Automatic');
  return load(x, id);
}

export function decide(x: Ops, id: string, decision: 'approve' | 'conditional' | 'deny', by: string, opts: { reason?: string; condition?: string } = {}): Household {
  const h = load(x, id);
  const s = h.screening ?? fail('No screening on file yet.');
  if (h.stage !== 'applied') fail('This application has already been decided.');
  const override = decision === 'approve' && s.decision !== 'approve' && by !== 'Automatic';
  if (override && !opts.reason?.trim()) fail('Write why you\'re approving outside the rules. It\'s kept on file so decisions stay consistent.');
  if (decision === 'conditional' && !opts.condition) fail('Pick the condition: a guarantor or an extra deposit.');
  s.final = { decision, by, at: x.now(), reason: opts.reason?.trim() || undefined, condition: opts.condition };
  s.needsReview = false;
  const info = unitInfo(x, h.unitId);
  if (decision !== 'approve') {
    s.notice = adverseActionNotice(h.name, { decision, incomeRatio: s.incomeRatio, reasons: s.reasons, conditions: s.conditions, usedCreditReport: true }, s.creditScore, x.today);
  }
  if (decision === 'deny') {
    h.stage = 'denied';
    return put(x, h, 'staff', `${by} denied the application. Adverse action notice sent (required by the FCRA)`);
  }
  h.stage = 'approved';
  if (decision === 'conditional') {
    const what = opts.condition === 'guarantor' ? 'a guarantor' : 'an extra deposit';
    return put(x, h, 'staff', `${by} approved with ${what}. Adverse action notice sent (required by the FCRA when a condition rests on the report)`);
  }
  return put(x, h, by === 'Automatic' ? 'system' : 'staff', by === 'Automatic'
    ? `Approved automatically: meets every written rule. ${info ? info.label + ' is held for them' : ''}`.trim()
    : `${by} approved${override ? ` outside the rules. Reason: ${opts.reason!.trim()}` : ''}`);
}

export interface LeaseInput { startDate: string; rentCents: number; depositCents: number; term: 'fixed' | 'month_to_month'; months?: number }

/** What a lease would hold before it's sent, so staff see the numbers and the NC limit first. */
export function leaseDraft(x: Ops, h: Household): LeaseInput & { capCents: number; packet: ReturnType<typeof leasePacket> } {
  const info = unitInfo(x, h.unitId);
  const rent = info?.rentCents ?? 0;
  const start = h.desiredMoveIn && h.desiredMoveIn >= x.today ? h.desiredMoveIn : addDays(x.today, 7);
  const extra = h.screening?.final?.condition === 'extra_deposit';
  return {
    startDate: start, rentCents: rent, term: 'fixed', months: 12,
    depositCents: extra ? Math.round(rent * 1.5) : rent,
    capCents: ncDepositCapCents('fixed', rent),
    packet: leasePacket({ yearBuilt: info?.yearBuilt, pets: h.application?.pets.length ?? 0, vehicles: h.application?.vehicles ?? 0 }),
  };
}

export function sendLease(x: Ops, id: string, input: LeaseInput, by: string): Household {
  const h = load(x, id);
  if (h.stage !== 'approved') fail('Approve the application before sending a lease.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate)) fail('Pick a move-in date.');
  if (!(input.rentCents > 0)) fail('Enter the monthly rent.');
  const cap = ncDepositCapCents(input.term, input.rentCents);
  if (input.depositCents > cap) fail(`The deposit is over North Carolina's limit for this lease: ${money(cap)} (G.S. 42-51).`);
  const info = unitInfo(x, h.unitId) ?? fail('No home picked.');
  const months = input.months ?? 12;
  const app = h.application!;
  h.lease = {
    sentAt: x.now(), startDate: input.startDate, term: input.term,
    endDate: input.term === 'fixed' ? addDays(addMonths(input.startDate, months), -1) : '',
    rentCents: input.rentCents, depositCents: input.depositCents, depositCapCents: cap,
    packet: leasePacket({ yearBuilt: info.yearBuilt, pets: app.pets.length, vehicles: app.vehicles }),
    signers: [...app.applicants.map((a) => ({ name: a.name, role: a.role })), { name: by, role: 'manager' as const }],
  };
  h.stage = 'lease_sent';
  const n = h.lease.signers.length - 1;
  return put(x, h, 'staff', `${by} sent the lease for e-signature to ${n} ${n === 1 ? 'person' : 'people'}: ${h.lease.packet.length} documents, chosen by the rules`);
}

export function sign(x: Ops, id: string, signerName: string, typedName: string, agreed: boolean): Household {
  const h = load(x, id);
  const lease = h.lease ?? fail('No lease has been sent.');
  if (h.stage !== 'lease_sent') fail('This lease isn\'t waiting on signatures.');
  const signer = lease.signers.find((s) => s.name === signerName && s.role !== 'manager') ?? fail('Pick who is signing.');
  if (signer.signedAt) fail(`${signer.name} already signed.`);
  if (!agreed) fail('Agree to sign electronically first.');
  if (typedName.trim().toLowerCase() !== signer.name.toLowerCase()) fail(`Type your full name exactly as shown: ${signer.name}.`);
  signer.signedAt = x.now();
  const waiting = lease.signers.filter((s) => s.role !== 'manager' && !s.signedAt);
  return put(x, h, 'renter', `${signer.name} signed the lease${waiting.length ? `. Still waiting on ${waiting.map((s) => s.name).join(', ')}` : '. Everyone has signed; ready for the manager to countersign'}`);
}

export function remind(x: Ops, id: string, signerName: string): Household {
  const h = load(x, id);
  const s = h.lease?.signers.find((v) => v.name === signerName) ?? fail('No such signer.');
  s.remindedAt = x.now();
  return put(x, h, 'staff', `Sent ${s.name} a reminder to sign (simulated text and email)`);
}

export function countersign(x: Ops, id: string, by: string): Household {
  const h = load(x, id);
  const lease = h.lease ?? fail('No lease has been sent.');
  if (h.stage !== 'lease_sent') fail('This lease isn\'t waiting on signatures.');
  const waiting = lease.signers.filter((s) => s.role !== 'manager' && !s.signedAt);
  if (waiting.length) fail(`Still waiting on ${waiting.map((s) => s.name).join(', ')}.`);
  const mgr = lease.signers.find((s) => s.role === 'manager')!;
  mgr.signedAt = x.now(); mgr.name = by;
  lease.countersignedAt = x.now();
  const info = unitInfo(x, h.unitId)!;

  // Move-in money: deposit, first month (prorated), one-time fees. All shown up front.
  const dueBy = addDays(lease.startDate, -1) < x.today ? x.today : addDays(lease.startDate, -1);
  const pro = proratedRentCents(lease.rentCents, lease.startDate);
  x.ops.addCharge({ householdId: h.id, date: dueBy, amountCents: lease.depositCents, description: 'Security deposit (refundable)', kind: 'deposit' });
  x.ops.addCharge({ householdId: h.id, date: dueBy, amountCents: pro, description: pro === lease.rentCents ? `First month's rent` : `First month's rent, prorated from ${fmtDate(lease.startDate)}`, kind: 'rent' });
  x.ops.addCharge({ householdId: h.id, date: dueBy, amountCents: FEES.adminCents, description: 'Admin fee (one time)', kind: 'fee' });
  if (h.application?.pets.length) x.ops.addCharge({ householdId: h.id, date: dueBy, amountCents: FEES.petFeeCents, description: 'Pet fee (one time, non-refundable)', kind: 'fee' });

  h.moveIn = [
    { key: 'funds', label: 'Pay move-in costs', who: 'renter' },
    { key: 'insurance', label: 'Add renters insurance (any company you choose)', who: 'renter' },
    { key: 'electric', label: 'Put electric service in your name', who: 'renter' },
    { key: 'inspection', label: 'Note the condition of each room at move-in', who: 'renter' },
    { key: 'keys', label: 'Hand over keys and fobs', who: 'staff' },
  ];
  // The operator's own system stays the record of truth: queue the new lease to whichever system owns the unit.
  lease.writeBackId = x.store.enqueueWrite(info.connectorId, {
    op: 'create_lease',
    target: { unitId: info.unit.id, unitExternalId: info.unit.source.externalId, householdId: h.id },
    payload: { residents: h.application!.applicants.filter((a) => a.role !== 'guarantor').map((a) => a.name), startDate: lease.startDate, endDate: lease.endDate, rentCents: lease.rentCents, depositCents: lease.depositCents },
  }, x.now());
  h.stage = 'moving_in';
  return put(x, h, 'staff', `${by} countersigned. Lease queued to send to ${systemName(info.system)}. Move-in checklist opened`);
}

export function completeItem(x: Ops, id: string, key: string, detail: string | undefined, who: 'renter' | 'staff'): Household {
  const h = load(x, id);
  const item = h.moveIn?.find((i) => i.key === key) ?? fail('No such step.');
  if (item.doneAt) return h;
  if (key === 'keys') return handOverKeys(x, id, 'Leasing office');
  if (key === 'funds') fail('This one finishes by itself once move-in costs are paid.');
  if ((key === 'insurance' || key === 'electric') && !detail?.trim()) fail(key === 'insurance' ? 'Add the insurance company and policy number.' : 'Add the electric company and your account confirmation.');
  item.doneAt = x.now(); item.detail = detail?.trim() || undefined;
  return put(x, h, who, `Done: ${item.label}${item.detail ? ` (${item.detail})` : ''}`);
}

export function handOverKeys(x: Ops, id: string, by: string): Household {
  const h = load(x, id);
  const open = (h.moveIn ?? []).filter((i) => i.who === 'renter' && !i.doneAt);
  if (open.length) fail(`Keys unlock once these are done: ${open.map((i) => i.label.toLowerCase()).join('; ')}.`);
  const keys = h.moveIn!.find((i) => i.key === 'keys')!;
  keys.doneAt = x.now();
  h.stage = 'resident';
  return put(x, h, 'staff', `${by} handed over keys. Welcome home`);
}

export function markLost(x: Ops, id: string, reason: string): Household {
  const h = load(x, id);
  h.stage = 'lost'; h.lostReason = reason.trim() || 'No reason given';
  return put(x, h, 'staff', `Closed: ${h.lostReason}`);
}

// ── Money ───────────────────────────────────────────────────────────────────

export interface BalanceLine { date: string; description: string; openCents: number; from: string }
export interface Balance { lines: BalanceLine[]; paidHereCents: number; owedCents: number }

export function balance(x: Ops, h: Household): Balance {
  const lines: BalanceLine[] = [];
  if (h.syncedLeaseId) {
    const lease = x.store.get<Lease>(h.syncedLeaseId);
    const entries = x.store.all<LedgerEntry>('ledger_entry').filter((e) => e.leaseId === h.syncedLeaseId && e.kind === 'charge');
    for (const e of entries) {
      const open = e.amountCents - (e.paidCents ?? 0);
      if (open > 0) lines.push({ date: e.date, description: e.description || e.category || 'Charge', openCents: open, from: systemName(e.source.system) });
    }
    if (!entries.length && lease && (lease.balanceCents ?? 0) > 0) lines.push({ date: x.today, description: 'Balance', openCents: lease.balanceCents!, from: systemName(lease.source.system) });
  }
  for (const c of x.ops.charges(h.id)) lines.push({ date: c.date, description: c.description, openCents: c.amountCents, from: 'here' });
  const paid = x.ops.payments(h.id).reduce((s, p) => s + p.amountCents, 0);
  const total = lines.reduce((s, l) => s + l.openCents, 0);
  return { lines: lines.sort((a, b) => a.date.localeCompare(b.date)), paidHereCents: paid, owedCents: Math.max(0, total - paid) };
}

export function pay(x: Ops, id: string, method: 'bank' | 'card'): Household {
  const h = load(x, id);
  const owed = balance(x, h).owedCents;
  if (owed <= 0) fail('Nothing is owed right now.');
  const fee = method === 'card' ? cardFeeCents(owed) : 0;
  let writeBackId: number | undefined;
  if (h.syncedLeaseId) {
    const lease = x.store.get<Lease>(h.syncedLeaseId)!;
    writeBackId = x.store.enqueueWrite(lease.source.connectorId, { op: 'post_payment', target: { leaseId: lease.id, leaseExternalId: lease.source.externalId },
      payload: { amountCents: owed, method, date: x.today } }, x.now());
  } else if (h.unitId) {
    const info = unitInfo(x, h.unitId)!;
    writeBackId = x.store.enqueueWrite(info.connectorId, { op: 'post_payment', target: { unitId: info.unit.id, householdId: h.id },
      payload: { amountCents: owed, method, date: x.today, note: 'Lease is new; match to the lease created from this household' } }, x.now());
  }
  x.ops.addPayment({ householdId: h.id, at: x.now(), amountCents: owed, feeCents: fee, method, status: method === 'bank' ? 'processing' : 'paid', writeBackId });
  const funds = h.moveIn?.find((i) => i.key === 'funds');
  if (funds && !funds.doneAt) { funds.doneAt = x.now(); funds.detail = `${money(owed)} by ${method === 'bank' ? 'bank transfer' : 'card'}`; }
  return put(x, h, 'renter', `Paid ${money(owed)} by ${method === 'bank' ? 'bank transfer (free)' : `card (plus ${money(fee)} card fee)`} (simulated payment)`);
}

export function setAutopay(x: Ops, id: string, on: boolean, method: 'bank' | 'card'): Household {
  const h = load(x, id);
  h.autopay = { on, method };
  return put(x, h, 'renter', on ? `Turned on autopay by ${method === 'bank' ? 'bank transfer' : 'card'}, on the 1st of each month` : 'Turned off autopay');
}

export const METHOD_LABEL: Record<Payment['method'], string> = { bank: 'Bank transfer', card: 'Card', check: 'Check', money_order: 'Money order' };

/** A payment taken at the office (a check or money order). Queued back to the system that owns the lease, like any other. */
export function recordPayment(x: Ops, id: string, amountCents: number, method: 'check' | 'money_order', by: string, note = ''): Household {
  const h = load(x, id);
  if (!(amountCents > 0)) fail('Enter the amount received.');
  if (amountCents > 5_000_000) fail('That amount looks too large. Check it and try again.');
  let writeBackId: number | undefined;
  const target = h.syncedLeaseId ? x.store.get<Lease>(h.syncedLeaseId) : undefined;
  if (target) writeBackId = x.store.enqueueWrite(target.source.connectorId, { op: 'post_payment', target: { leaseId: target.id, leaseExternalId: target.source.externalId }, payload: { amountCents, method, date: x.today } }, x.now());
  else if (h.unitId) {
    const info = unitInfo(x, h.unitId)!;
    writeBackId = x.store.enqueueWrite(info.connectorId, { op: 'post_payment', target: { unitId: info.unit.id, householdId: h.id }, payload: { amountCents, method, date: x.today } }, x.now());
  }
  x.ops.addPayment({ householdId: h.id, at: x.now(), amountCents, feeCents: 0, method, status: 'paid', writeBackId, by, note: note.trim() || undefined });
  const funds = h.moveIn?.find((i) => i.key === 'funds');
  if (funds && !funds.doneAt && balance(x, h).owedCents === 0) { funds.doneAt = x.now(); funds.detail = `${money(amountCents)} by ${METHOD_LABEL[method].toLowerCase()} at the office`; }
  return put(x, h, 'staff', `${by} recorded a ${METHOD_LABEL[method].toLowerCase()} for ${money(amountCents)}${note.trim() ? ` (${note.trim()})` : ''}`);
}

/** A one-off charge (like a lockout fee) or a credit (like a concession), with the reason kept on file. */
export function postAdjustment(x: Ops, id: string, kind: 'charge' | 'credit', amountCents: number, description: string, by: string): Household {
  const h = load(x, id);
  if (!(amountCents > 0)) fail('Enter an amount.');
  if (!description.trim()) fail(kind === 'charge' ? 'Say what the charge is for.' : 'Say why you\'re giving the credit.');
  x.ops.addCharge({ householdId: h.id, date: x.today, amountCents: kind === 'credit' ? -amountCents : amountCents, description: `${kind === 'credit' ? 'Credit' : 'Charge'}: ${description.trim()}`, kind: kind === 'credit' ? 'credit' : 'fee' });
  return put(x, h, 'staff', `${by} posted a ${kind} of ${money(amountCents)}: ${description.trim()}`);
}

/** Late fees in the synced ledgers that are over North Carolina's cap, or charged too early. */
export interface LateFeeIssue { leaseId: string; label: string; residents: string; feeCents: number; capCents: number; date: string; problem: string; system: string }

export function lateFeeIssues(x: Ops): LateFeeIssue[] {
  const out: LateFeeIssue[] = [];
  const residents = new Map(x.store.all<Resident>('resident').map((r) => [r.id, r.fullName]));
  for (const e of x.store.all<LedgerEntry>('ledger_entry')) {
    if (e.kind !== 'charge' || !/late/i.test(`${e.category ?? ''} ${e.description ?? ''}`)) continue;
    const lease = x.store.get<Lease>(e.leaseId);
    if (!lease) continue;
    const rent = lease.rentCents ?? x.store.get<Unit>(lease.unitId)?.marketRentCents;
    if (!rent) continue;
    const cap = ncLateFeeCapCents(rent);
    const info = unitInfo(x, lease.unitId);
    const day = Number(e.date.slice(8, 10));
    const problems: string[] = [];
    if (e.amountCents > cap) problems.push(`${money(e.amountCents)} is over the NC limit of ${money(cap)} for ${money(rent)} rent`);
    if (day <= NC_LATE_FEE_GRACE_DAYS) problems.push(`charged on day ${day}, before rent was ${NC_LATE_FEE_GRACE_DAYS} days late`);
    if (problems.length) out.push({ leaseId: lease.id, label: info?.label ?? '?', residents: lease.residentIds.map((r) => residents.get(r) ?? '?').join(', '),
      feeCents: e.amountCents, capCents: cap, date: e.date, problem: problems.join('; '), system: e.source.system });
  }
  return out;
}

// ── What needs doing ────────────────────────────────────────────────────────

export interface Todo { householdId?: string; title: string; detail: string; urgency: 'now' | 'today' | 'soon'; href: string; who: 'staff' | 'renter' }

export function nextStep(x: Ops, h: Household): Todo | undefined {
  const href = `/leasing/${h.id}`;
  const hours = (from: string) => Math.max(0, Math.round((Date.parse(x.now()) - Date.parse(from)) / 36e5));
  switch (h.stage) {
    case 'inquiry':
      if (!h.repliedAt) return { householdId: h.id, title: `Reply to ${h.name}`, detail: `Asked ${hours(h.createdAt)} hours ago. Most renters book a tour within 3 hours of asking`, urgency: 'now', href, who: 'staff' };
      return { householdId: h.id, title: `${h.name} hasn't booked a tour`, detail: 'Replied; waiting on them', urgency: 'soon', href, who: 'renter' };
    case 'tour_booked': {
      const day = h.tour!.at.slice(0, 10);
      return { householdId: h.id, title: `${tourKindLabel(h.tour!.kind)} with ${h.name}`, detail: fmtWhen(h.tour!.at), urgency: day <= x.today ? 'today' : 'soon', href, who: 'staff' };
    }
    case 'toured': return { householdId: h.id, title: `Follow up with ${h.name}`, detail: `Toured ${fmtDate(h.tour!.at.slice(0, 10))}, no application yet`, urgency: 'today', href, who: 'staff' };
    case 'applied': return h.screening?.needsReview
      ? { householdId: h.id, title: `Decide on ${h.name}'s application`, detail: h.screening.decision === 'approve' ? 'Meets the rules; pay stubs to check' : h.screening.decision === 'conditional' ? 'Meets the rules only with a condition' : 'Doesn\'t meet the rules', urgency: 'now', href, who: 'staff' }
      : undefined;
    case 'approved': return { householdId: h.id, title: `Send ${h.name} the lease`, detail: `Approved ${h.screening?.final ? fmtDate(h.screening.final.at.slice(0, 10)) : ''}`.trim(), urgency: 'today', href, who: 'staff' };
    case 'lease_sent': {
      const waiting = h.lease!.signers.filter((s) => s.role !== 'manager' && !s.signedAt);
      return waiting.length
        ? { householdId: h.id, title: `Waiting on ${waiting.map((s) => s.name).join(', ')} to sign`, detail: `Lease sent ${fmtDate(h.lease!.sentAt.slice(0, 10))}`, urgency: 'soon', href, who: 'renter' }
        : { householdId: h.id, title: `Countersign ${h.name}'s lease`, detail: 'Everyone else has signed', urgency: 'now', href, who: 'staff' };
    }
    case 'moving_in': {
      const open = h.moveIn!.filter((i) => !i.doneAt);
      const renterOpen = open.filter((i) => i.who === 'renter');
      return renterOpen.length
        ? { householdId: h.id, title: `${h.name} moves in ${fmtDate(h.lease!.startDate)}`, detail: `${renterOpen.length} move-in step${renterOpen.length > 1 ? 's' : ''} left for them`, urgency: h.lease!.startDate <= addDays(x.today, 3) ? 'today' : 'soon', href, who: 'renter' }
        : { householdId: h.id, title: `Hand ${h.name} the keys`, detail: 'Every move-in step is done', urgency: 'now', href, who: 'staff' };
    }
    case 'resident': return renewalTodo(x, h);
    case 'moved_out': return moveOutTodo(x, h);
    default: return undefined;
  }
}

// ── Existing residents ──────────────────────────────────────────────────────

/** Give every current resident from a connected system a household, so they can use the portal too. */
export function seedResidents(x: Ops): void {
  const have = new Set(x.ops.all().map((h) => h.syncedLeaseId).filter(Boolean));
  const residents = new Map(x.store.all<Resident>('resident').map((r) => [r.id, r]));
  for (const l of x.store.all<Lease>('lease')) {
    if (have.has(l.id) || l.status === 'future' || !l.residentIds.length) continue;
    const ended = l.status === 'past' || (l.endDate !== undefined && l.endDate < x.today);
    if (ended && !(l.balanceCents && l.balanceCents > 0)) continue;
    const people = l.residentIds.map((id) => residents.get(id)).filter((r): r is Resident => !!r);
    const first = people[0];
    if (!first) continue;
    const h: Household = { id: x.ops.nextId(), stage: 'resident', name: people.map((p) => p.fullName).join(' and '), email: first.email, phone: first.phone,
      source: systemName(l.source.system), unitId: l.unitId, createdAt: x.now(), syncedLeaseId: l.id };
    x.ops.save(h);
    x.ops.log(h.id, x.now(), 'system', `Resident since ${l.startDate ? fmtDate(l.startDate) : '?'} (from ${systemName(l.source.system)})`);
  }
}

// ── Formatting shared with the pages ────────────────────────────────────────

export function money(cents: number): string {
  const s = (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${cents < 0 ? '-' : ''}$${s}`;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDate(iso: string): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}
export function fmtWhen(at: string): string {
  const [date, time] = at.split('T');
  if (!time) return fmtDate(date);
  let [hh, mm] = time.split(':').map(Number);
  const ampm = hh >= 12 ? 'PM' : 'AM';
  hh = hh % 12 || 12;
  return `${fmtDate(date)} at ${hh}:${String(mm).padStart(2, '0')} ${ampm}`;
}
const SYSTEMS: Record<string, string> = { hairent: 'HaiRent', rentvine: 'Rentvine', yardi: 'Yardi', csv: 'your file import', realpage: 'RealPage' };
export const systemName = (s: string) => SYSTEMS[s] ?? s;
