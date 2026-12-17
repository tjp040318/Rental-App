// Renewals: a lease is ending, the office offers new terms, the household picks one and
// signs (or gives notice), and the manager countersigns. The renewed lease is queued
// back to the system that owns the unit, the same way a new lease is.
import type { Ops, Todo } from './leasing.ts';
import { WorkflowError, unitInfo, money, fmtDate, systemName } from './leasing.ts';
import type { Household } from './types.ts';
import type { Lease, Resident } from '../model.ts';
import { RENEWAL, addDays, addMonths } from './rules.ts';
import { startMoveOut, cancelMoveOut, moveOutTodo } from './moveout.ts';

export type RenewalTerm = 12 | 6 | 0;
export interface RenewalOption { months: RenewalTerm; rentCents: number }
export interface Renewal {
  status: 'offered' | 'signed' | 'renewed' | 'notice' | 'withdrawn';
  leaseEnd: string;
  currentRentCents: number;
  /** True when the system sent no rent and the listed rent stood in for it. */
  rentGuessed?: boolean;
  marketRentCents: number;
  options: RenewalOption[];
  sentAt?: string; sentBy?: string; respondBy?: string; viewedAt?: string; remindedAt?: string;
  chosen?: RenewalTerm;
  signers: { name: string; signedAt?: string }[];
  countersignedAt?: string; countersignedBy?: string; writeBackId?: number;
  newStart?: string; newEnd?: string;
  moveOutDate?: string; reason?: string; noticeAt?: string; noticeBy?: string;
}

const fail = (msg: string): never => { throw new WorkflowError(msg); };
const load = (x: Ops, id: string) => x.ops.get(id) ?? fail('That household isn\'t on file.');
const put = (x: Ops, h: Household, who: 'renter' | 'staff' | 'system', text: string) => { x.ops.save(h); x.ops.log(h.id, x.now(), who, text); return h; };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
export const TERM_LABEL: Record<RenewalTerm, string> = { 12: '12 months', 6: '6 months', 0: 'Month to month' };

/** The lease that's running now: one signed here, or the one from the connected system. */
export function currentLease(x: Ops, h: Household): { start?: string; end?: string; rentCents: number; rentGuessed: boolean; people: string[]; system?: string } | undefined {
  const market = unitInfo(x, h.unitId)?.rentCents ?? 0;
  if (h.renewal?.status === 'renewed' && h.renewal.newStart) {
    const opt = h.renewal.options.find((o) => o.months === h.renewal!.chosen);
    return { start: h.renewal.newStart, end: h.renewal.newEnd, rentCents: opt?.rentCents ?? h.renewal.currentRentCents, rentGuessed: false, people: h.renewal.signers.map((s) => s.name) };
  }
  if (h.lease) return { start: h.lease.startDate, end: h.lease.endDate, rentCents: h.lease.rentCents, rentGuessed: false, people: h.lease.signers.filter((s) => s.role !== 'manager').map((s) => s.name) };
  if (h.syncedLeaseId) {
    const l = x.store.get<Lease>(h.syncedLeaseId);
    if (!l) return undefined;
    const people = l.residentIds.map((id) => x.store.get<Resident>(id)?.fullName).filter((n): n is string => !!n);
    return { start: l.startDate, end: l.endDate, rentCents: l.rentCents ?? market, rentGuessed: l.rentCents === undefined, people: people.length ? people : [h.name], system: l.source.system };
  }
  return undefined;
}

const round5 = (cents: number) => Math.round(cents / 500) * 500;

/** Suggested terms: a capped step toward market rent, more for shorter terms. A starting point the manager edits. */
export function renewalDraft(x: Ops, h: Household): { options: RenewalOption[]; currentRentCents: number; marketRentCents: number; rentGuessed: boolean; leaseEnd: string; respondBy: string; why: string[] } {
  const cur = currentLease(x, h) ?? fail('There\'s no lease on file to renew.');
  if (!cur.end) fail('This lease has no end date, so it rolls month to month already.');
  const market = unitInfo(x, h.unitId)?.rentCents || cur.rentCents;
  const capped = Math.round(cur.rentCents * (1 + RENEWAL.maxIncrease));
  const twelve = market > cur.rentCents ? round5(Math.min(market, capped)) : cur.rentCents;
  const respondBy = [addDays(cur.end!, -RENEWAL.noticeDays), addDays(x.today, 21)].sort()[0];
  const why = [
    market > cur.rentCents ? `Listed rent for this home is ${money(market)}; current rent is ${money(cur.rentCents)}. The 12-month offer moves toward it, capped at ${Math.round(RENEWAL.maxIncrease * 100)}%.` : `Current rent is at or above the listed rent, so the 12-month offer keeps it the same.`,
    `Shorter terms cost a little more: they risk an empty home in a slow month.`,
    `A move-out usually costs about a month of rent while the home sits empty, plus the make-ready. ${twelve > cur.rentCents ? `This increase brings in ${money((twelve - cur.rentCents) * 12)} over a year.` : ''} (Rough guide, not a forecast.)`,
  ];
  if (cur.rentGuessed) why.unshift(`${systemName(cur.system ?? '')} didn't send this lease's rent, so the listed rent stands in. Check it before sending.`);
  return {
    options: [{ months: 12, rentCents: twelve }, { months: 6, rentCents: twelve + RENEWAL.sixMonthPremiumCents }, { months: 0, rentCents: twelve + RENEWAL.monthToMonthPremiumCents }],
    currentRentCents: cur.rentCents, marketRentCents: market, rentGuessed: cur.rentGuessed, leaseEnd: cur.end!, respondBy: respondBy < addDays(x.today, 7) ? [addDays(x.today, 7), cur.end!].sort()[0] : respondBy, why,
  };
}

const open = (r?: Renewal) => !!r && r.status !== 'withdrawn' && r.status !== 'renewed';

export function sendRenewal(x: Ops, id: string, options: RenewalOption[], by: string, respondBy?: string): Household {
  const h = load(x, id);
  if (h.stage !== 'resident') fail('Renewals are for current residents.');
  if (open(h.renewal)) fail(h.renewal!.status === 'notice' ? `${h.name} gave notice. Withdraw it first if they changed their mind.` : 'A renewal is already out.');
  const d = renewalDraft(x, h);
  if (daysBetween(x.today, d.leaseEnd) < 0) fail('This lease has already ended.');
  if (daysBetween(x.today, d.leaseEnd) > RENEWAL.windowDays) fail(`This lease ends ${fmtDate(d.leaseEnd)}. Offers open ${RENEWAL.windowDays} days before.`);
  const opts = options.filter((o) => o.rentCents > 0);
  if (!opts.some((o) => o.months === 12)) fail('Include a 12-month option.');
  if (opts.some((o) => o.rentCents > d.currentRentCents * 1.5)) fail('One of the rents is more than 50% above current rent. Check it.');
  const people = currentLease(x, h)!.people;
  h.renewal = {
    status: 'offered', leaseEnd: d.leaseEnd, currentRentCents: d.currentRentCents, rentGuessed: d.rentGuessed || undefined, marketRentCents: d.marketRentCents,
    options: opts.sort((a, b) => b.months - a.months), sentAt: x.now(), sentBy: by, respondBy: respondBy && respondBy >= x.today && respondBy <= d.leaseEnd ? respondBy : d.respondBy,
    signers: people.map((name) => ({ name })),
  };
  const twelve = opts.find((o) => o.months === 12)!;
  return put(x, h, 'staff', `${by} sent a renewal offer: 12 months at ${money(twelve.rentCents)}${opts.length > 1 ? ` and ${opts.length - 1} more option${opts.length > 2 ? 's' : ''}` : ''}. Answer by ${fmtDate(h.renewal.respondBy!)} (simulated email and text)`);
}

export function remindRenewal(x: Ops, id: string, by: string): Household {
  const h = load(x, id);
  if (h.renewal?.status !== 'offered') fail('There\'s no renewal waiting on them.');
  h.renewal.remindedAt = x.now();
  return put(x, h, 'staff', `${by} sent a reminder about the renewal offer (simulated)`);
}

export function markRenewalViewed(x: Ops, id: string): void {
  const h = x.ops.get(id);
  if (h?.renewal?.status !== 'offered' || h.renewal.viewedAt) return;
  h.renewal.viewedAt = x.now();
  put(x, h, 'renter', 'Opened the renewal offer');
}

/** One person on the lease picks a term and signs. Everyone on the lease signs the same term. */
export function acceptRenewal(x: Ops, id: string, months: RenewalTerm, signerName: string, typedName: string, agreed: boolean): Household {
  const h = load(x, id);
  const r = h.renewal;
  if (!r || (r.status !== 'offered')) fail('There\'s no renewal offer waiting on you.');
  const opt = r.options.find((o) => o.months === months) ?? fail('Pick one of the options.');
  if (r.chosen !== undefined && r.chosen !== months) fail(`${r.signers.find((s) => s.signedAt)?.name ?? 'Someone'} already signed for ${TERM_LABEL[r.chosen].toLowerCase()}. Everyone signs the same term; message the office to change it.`);
  const s = r.signers.find((v) => v.name === signerName) ?? fail('Pick who is signing.');
  if (s.signedAt) fail(`${s.name} already signed.`);
  if (!agreed) fail('Agree to sign electronically first.');
  if (typedName.trim().toLowerCase() !== s.name.toLowerCase()) fail(`Type your full name exactly as shown: ${s.name}.`);
  r.chosen = months;
  s.signedAt = x.now();
  const waiting = r.signers.filter((v) => !v.signedAt);
  if (!waiting.length) r.status = 'signed';
  return put(x, h, 'renter', `${s.name} signed the renewal: ${TERM_LABEL[months].toLowerCase()} at ${money(opt.rentCents)}${waiting.length ? `. Still waiting on ${waiting.map((v) => v.name).join(', ')}` : '. Ready for the manager to countersign'}`);
}

export function countersignRenewal(x: Ops, id: string, by: string): Household {
  const h = load(x, id);
  const r = h.renewal;
  if (r?.status !== 'signed') fail(r?.status === 'offered' ? `Still waiting on ${r.signers.filter((s) => !s.signedAt).map((s) => s.name).join(', ')}.` : 'There\'s no signed renewal to countersign.');
  const opt = r.options.find((o) => o.months === r.chosen)!;
  r.status = 'renewed';
  r.countersignedAt = x.now();
  r.countersignedBy = by;
  r.newStart = addDays(r.leaseEnd, 1);
  r.newEnd = opt.months ? addDays(addMonths(r.newStart, opt.months), -1) : undefined;
  const info = unitInfo(x, h.unitId);
  if (info) {
    r.writeBackId = x.store.enqueueWrite(info.connectorId, {
      op: 'renew_lease',
      target: { unitId: info.unit.id, unitExternalId: info.unit.source.externalId, householdId: h.id, leaseId: h.syncedLeaseId ?? '', leaseExternalId: (h.syncedLeaseId && x.store.get<Lease>(h.syncedLeaseId)?.source.externalId) || '' },
      payload: { residents: r.signers.map((s) => s.name), startDate: r.newStart, endDate: r.newEnd ?? null, term: opt.months ? `${opt.months} months` : 'month to month', rentCents: opt.rentCents },
    }, x.now());
  }
  return put(x, h, 'staff', `${by} countersigned the renewal: ${TERM_LABEL[opt.months].toLowerCase()} from ${fmtDate(r.newStart)} at ${money(opt.rentCents)}.${info ? ` Queued to send to ${systemName(info.system)}` : ''}`);
}

/** The household is moving out. A resident gives it here; staff record one given another way. */
export function giveNotice(x: Ops, id: string, moveOutDate: string, reason: string, who: 'renter' | 'staff', by: string): Household {
  const h = load(x, id);
  if (h.stage !== 'resident') fail('Only a current resident can give notice.');
  if (h.renewal?.status === 'signed' || h.renewal?.status === 'notice') fail(h.renewal.status === 'notice' ? 'Notice is already on file.' : 'The renewal is signed. Message the office to undo it.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(moveOutDate)) fail('Pick the move-out day.');
  if (moveOutDate < x.today) fail('That day has passed.');
  const cur = currentLease(x, h);
  const end = cur?.end ?? addDays(x.today, 365);
  if (moveOutDate > addDays(end, 60)) fail('That\'s more than two months after the lease ends. Pick an earlier day or talk to the office.');
  const base: Renewal = h.renewal && h.renewal.status !== 'renewed' ? h.renewal : { status: 'notice', leaseEnd: end, currentRentCents: cur?.rentCents ?? 0, marketRentCents: unitInfo(x, h.unitId)?.rentCents ?? 0, options: [], signers: (cur?.people ?? [h.name]).map((name) => ({ name })) };
  h.renewal = { ...base, status: 'notice', moveOutDate, reason: reason.trim().slice(0, 200) || undefined, noticeAt: x.now(), noticeBy: by };
  startMoveOut(x, h, moveOutDate);
  const short = daysBetween(x.today, moveOutDate) < RENEWAL.noticeDays;
  return put(x, h, who, `${who === 'renter' ? `${by} gave notice` : `${by} recorded ${h.name}'s notice`}: moving out ${fmtDate(moveOutDate)}${h.renewal.reason ? ` (${h.renewal.reason})` : ''}${short ? `. Less than ${RENEWAL.noticeDays} days away; the lease decides what that means` : ''}`);
}

/** Take back an offer that wasn't signed, or a notice that was given by mistake. */
export function withdrawRenewal(x: Ops, id: string, by: string): Household {
  const h = load(x, id);
  const r = h.renewal;
  if (r?.status !== 'offered' && r?.status !== 'notice') fail('There\'s nothing to withdraw.');
  if (r.status === 'notice' && h.moveOut && h.moveOut.status !== 'planned') fail('The keys are already back, so the move-out can\'t be undone here.');
  const was = r.status;
  if (was === 'notice') cancelMoveOut(h);
  h.renewal = { ...r, status: 'withdrawn' };
  return put(x, h, 'staff', was === 'notice' ? `${by} withdrew the move-out notice` : `${by} withdrew the renewal offer`);
}

/** What the renewal needs next, if anything. */
export function renewalTodo(x: Ops, h: Household): Todo | undefined {
  if (h.stage !== 'resident') return undefined;
  const href = `/renewals?open=${h.id}&ptab=renewal`;
  const r = h.renewal;
  if (r?.status === 'offered') {
    const waiting = r.signers.filter((s) => !s.signedAt).map((s) => s.name);
    const late = r.respondBy && r.respondBy < x.today;
    return { householdId: h.id, title: `Waiting on ${waiting.join(', ')} to answer the renewal`, detail: `Offered ${fmtDate(r.sentAt!.slice(0, 10))}${r.viewedAt ? `, opened ${fmtDate(r.viewedAt.slice(0, 10))}` : ', not opened yet'}. ${late ? 'Answer was due' : 'Answer by'} ${fmtDate(r.respondBy!)}`, urgency: late || (r.respondBy && r.respondBy <= addDays(x.today, 3)) ? 'today' : 'soon', href, who: 'renter' };
  }
  if (r?.status === 'signed') return { householdId: h.id, title: `Countersign ${h.name}'s renewal`, detail: `Everyone signed for ${TERM_LABEL[r.chosen!].toLowerCase()}. Lease ends ${fmtDate(r.leaseEnd)}`, urgency: 'now', href, who: 'staff' };
  if (r?.status === 'notice') return moveOutTodo(x, h) ?? { householdId: h.id, title: `${h.name} moves out ${fmtDate(r.moveOutDate!)}`, detail: `Gave notice ${fmtDate(r.noticeAt!.slice(0, 10))}`, urgency: daysBetween(x.today, r.moveOutDate!) <= 14 ? 'today' : 'soon', href, who: 'staff' };
  if (r?.status === 'renewed') return undefined;
  const cur = currentLease(x, h);
  if (!cur?.end) return undefined;
  const left = daysBetween(x.today, cur.end);
  if (left < 0 || left > RENEWAL.windowDays) return undefined;
  return { householdId: h.id, title: `Offer ${h.name} a renewal`, detail: `Lease ends ${fmtDate(cur.end)}, in ${left} days${r?.status === 'withdrawn' ? '. The last offer was withdrawn' : ''}`, urgency: left <= 45 ? 'now' : left <= RENEWAL.offerByDays ? 'today' : 'soon', href, who: 'staff' };
}

export type RenewalBucket = 'to_offer' | 'waiting' | 'to_sign' | 'renewed' | 'moving_out';
export function renewalBucket(x: Ops, h: Household): RenewalBucket | undefined {
  if (h.stage !== 'resident') return undefined;
  const r = h.renewal;
  if (r?.status === 'offered') return 'waiting';
  if (r?.status === 'signed') return 'to_sign';
  if (r?.status === 'renewed') return 'renewed';
  if (r?.status === 'notice') return 'moving_out';
  return renewalTodo(x, h) ? 'to_offer' : undefined;
}

/** Sample renewals at every step, so the pages have something to show. */
export function seedRenewals(x: Ops): void {
  const all = x.ops.all();
  if (all.some((h) => h.renewal)) return;
  const at = (t: string): Ops => ({ ...x, now: () => t, today: t.slice(0, 10) });
  const by = (n: string) => all.find((h) => h.name === n);
  const avery = by('Avery Brooks');
  if (avery) giveNotice(at('2026-12-01T18:20'), avery.id, '2026-12-31', 'Bought a house', 'renter', 'Avery Brooks');
  const ortiz = by('Jamie Ortiz and Drew Ortiz');
  if (ortiz) {
    const o = renewalDraft(at('2026-11-10T10:00'), ortiz).options;
    sendRenewal(at('2026-11-10T10:00'), ortiz.id, o, 'Kim (leasing)', '2026-12-15');
    markRenewalViewed(at('2026-11-12T20:15'), ortiz.id);
    acceptRenewal(at('2026-12-14T21:02'), ortiz.id, 12, 'Jamie Ortiz', 'Jamie Ortiz', true);
    acceptRenewal(at('2026-12-15T07:40'), ortiz.id, 12, 'Drew Ortiz', 'Drew Ortiz', true);
  }
  const morgan = by('Morgan Diaz');
  if (morgan) {
    sendRenewal(at('2026-12-01T09:30'), morgan.id, renewalDraft(at('2026-12-01T09:30'), morgan).options, 'Kim (leasing)');
    markRenewalViewed(at('2026-12-03T19:05'), morgan.id);
  }
}
