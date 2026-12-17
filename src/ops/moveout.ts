// Move-out and the deposit return. Notice starts it; the resident leaves a forwarding
// address and picks a walk-through time; the office inspects room by room against the
// move-in report, gets the keys back, and sends the itemized deposit statement inside
// North Carolina's 30-day window. The statement is queued back to the system that owns
// the lease, like every other change.
import type { Ops, Todo } from './leasing.ts';
import { WorkflowError, unitInfo, money, fmtDate, fmtWhen, systemName, balance } from './leasing.ts';
import type { ChecklistItem, Household } from './types.ts';
import type { Lease } from '../model.ts';
import { MOVE_OUT, DEDUCTION_KINDS, DAMAGE_GUIDE, WEAR_WORDS, addDays } from './rules.ts';
import type { DeductionKind } from './rules.ts';
import type { AiImage } from '../ai/provider.ts';
import { openTurn, syncInspection } from './turns.ts';

export const ROOMS = ['Kitchen', 'Bathroom', 'Living room', 'Bedrooms', 'Floors and walls'] as const;

export interface RoomCheck {
  room: string;
  /** What the move-in report said, if there is one. */
  moveIn?: string;
  moveOut: string;
  /** How the rules read the note: normal wear (no charge), damage (a suggested charge), or unclear. */
  reading: 'wear' | 'damage' | 'unclear';
}

export interface Deduction {
  id: number;
  kind: DeductionKind;
  room?: string;
  description: string;
  cents: number;
  /** How the amount was worked out, in words, when it was prorated or suggested. */
  math?: string;
  /** Suggested by the rules or the AI, not typed by a person. Shown in gold until someone keeps it. */
  suggested?: 'rules' | 'ai';
}

export interface DepositStatement {
  kind: 'interim' | 'final';
  sentAt: string;
  by: string;
  depositCents: number;
  lines: Deduction[];
  deductedCents: number;
  refundCents: number;
  stillOwedCents: number;
  /** How the refund goes out. hold = no forwarding address, so it's held for them. */
  method: 'check' | 'bank' | 'hold';
  mailedTo?: string;
  daysAfterKeys: number;
  writeBackId?: number;
}

export interface MoveOut {
  status: 'planned' | 'out' | 'closed';
  moveOutDate: string;
  steps: ChecklistItem[];
  forwardingAddress?: string;
  walkthroughAt?: string;
  inspection?: { doneAt: string; by: string; rooms: RoomCheck[]; aiNote?: string; aiSkipped?: string };
  keysBackAt?: string;
  keysBy?: string;
  /** The deposit being held. From a lease signed here, or entered from the owning system. */
  depositCents?: number;
  depositFrom?: 'lease' | 'entered';
  deductions: Deduction[];
  interim?: DepositStatement;
  statement?: DepositStatement;
}

const fail = (msg: string): never => { throw new WorkflowError(msg); };
const load = (x: Ops, id: string) => x.ops.get(id) ?? fail('That household isn\'t on file.');
const put = (x: Ops, h: Household, who: 'renter' | 'staff' | 'system', text: string) => { x.ops.save(h); x.ops.log(h.id, x.now(), who, text); return h; };
const mo = (h: Household): MoveOut => h.moveOut ?? fail(`${h.name} hasn't given notice, so there's no move-out yet.`);
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 864e5);
export const kindLabel = (k: DeductionKind) => DEDUCTION_KINDS[k].label;

/** The day the deposit statement is due: 30 days after the keys came back. */
export const statementDue = (m: MoveOut) => m.keysBackAt ? addDays(m.keysBackAt.slice(0, 10), MOVE_OUT.returnDays) : undefined;
/** After an interim accounting, the final one is due 60 days after the keys came back. */
export const finalDue = (m: MoveOut) => m.keysBackAt ? addDays(m.keysBackAt.slice(0, 10), MOVE_OUT.finalDays) : undefined;

const RESIDENT_STEPS = (): ChecklistItem[] => [
  { key: 'address', label: 'Give a forwarding address for your deposit', who: 'renter' },
  { key: 'walkthrough', label: 'Pick a time for the walk-through (optional to attend)', who: 'renter' },
  { key: 'utilities', label: 'Set electric to end on your move-out day', who: 'renter' },
  { key: 'keys', label: 'Hand back every key, fob and garage remote', who: 'renter' },
];

/** Called when notice is given. Safe to call again. */
export function startMoveOut(x: Ops, h: Household, moveOutDate: string): void {
  if (h.moveOut && h.moveOut.status !== 'planned') return;
  const deposit = h.lease?.depositCents;
  h.moveOut = {
    ...(h.moveOut ?? { steps: RESIDENT_STEPS(), deductions: [] }),
    status: 'planned', moveOutDate,
    ...(deposit !== undefined && h.moveOut?.depositCents === undefined ? { depositCents: deposit, depositFrom: 'lease' as const } : {}),
  };
}

/** Notice withdrawn before the keys came back: the move-out goes away with it. */
export function cancelMoveOut(h: Household): void {
  if (h.moveOut?.status === 'planned') h.moveOut = undefined;
}

export function saveForwardingAddress(x: Ops, id: string, address: string, who: 'renter' | 'staff'): Household {
  const h = load(x, id);
  const m = mo(h);
  if (m.status === 'closed') fail('The deposit statement already went out.');
  const a = address.trim().replace(/\s+/g, ' ');
  if (a.length < 10 || !/\d/.test(a)) fail('Add the full mailing address: street, city, state and ZIP.');
  m.forwardingAddress = a.slice(0, 200);
  done(x, m, 'address');
  return put(x, h, who, who === 'renter' ? 'Added a forwarding address for the deposit' : 'Office added a forwarding address for the deposit');
}

export function bookWalkthrough(x: Ops, id: string, at: string, who: 'renter' | 'staff'): Household {
  const h = load(x, id);
  const m = mo(h);
  if (m.status !== 'planned') fail('The walk-through is already done.');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(at)) fail('Pick a time.');
  if (at.slice(0, 10) < x.today) fail('That time has passed.');
  if (at.slice(0, 10) > addDays(m.moveOutDate, 1)) fail(`Pick a time on or before your move-out day, ${fmtDate(m.moveOutDate)}.`);
  m.walkthroughAt = at.slice(0, 16);
  done(x, m, 'walkthrough');
  return put(x, h, who, `Walk-through booked for ${fmtWhen(m.walkthroughAt)}`);
}

export function markMoveOutStep(x: Ops, id: string, key: string, who: 'renter' | 'staff'): Household {
  const h = load(x, id);
  const m = mo(h);
  const s = m.steps.find((v) => v.key === key) ?? fail('No such step.');
  if (key === 'address' || key === 'walkthrough') fail('Fill in the form for this step.');
  if (key === 'keys') fail('The office marks this when they have the keys.');
  if (s.doneAt) return h;
  s.doneAt = x.now();
  return put(x, h, who, `Done: ${s.label}`);
}

function done(x: Ops, m: MoveOut, key: string) {
  const s = m.steps.find((v) => v.key === key);
  if (s && !s.doneAt) s.doneAt = x.now();
}

/** The move-in condition report, split by room, so move-out can be compared to it. */
export function moveInReport(h: Household): Record<string, string> | undefined {
  const d = h.moveIn?.find((i) => i.key === 'inspection')?.detail;
  if (!d) return undefined;
  const out: Record<string, string> = {};
  for (const part of d.split(/;\s*/)) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/** How the rules read one room's note. */
export function readNote(note: string): { reading: RoomCheck['reading']; guide?: (typeof DAMAGE_GUIDE)[number] } {
  const n = note.toLowerCase();
  // Take out the wear-and-tear phrases first, so "small nail holes from pictures" isn't read as holes.
  const rest = n.replace(new RegExp(WEAR_WORDS.source, 'g'), ' ');
  const guide = DAMAGE_GUIDE.find((g) => g.words.test(rest));
  if (guide) return { reading: 'damage', guide };
  if (!n.trim() || WEAR_WORDS.test(n)) return { reading: 'wear' };
  return { reading: 'unclear' };
}

/** How long they lived there, in years, for prorating things that wear out. */
export function yearsLived(x: Ops, h: Household, until: string): number | undefined {
  const start = h.lease?.startDate ?? (h.syncedLeaseId ? x.store.get<Lease>(h.syncedLeaseId)?.startDate : undefined);
  if (!start) return undefined;
  return Math.max(0, daysBetween(start, until)) / 365;
}

/** Price one damage line from the guide, prorated by how long the thing normally lasts. */
export function priceDamage(guide: (typeof DAMAGE_GUIDE)[number], years: number | undefined): { cents: number; math: string } {
  if (!guide.lifeYears) return { cents: guide.cents, math: `${guide.label}: ${money(guide.cents)} from the price guide` };
  if (years === undefined) return { cents: guide.cents, math: `${guide.label}: ${money(guide.cents)}. How long they lived here isn't on file, so it isn't prorated. Check it` };
  const left = Math.max(0, 1 - years / guide.lifeYears);
  const cents = Math.round((guide.cents * left) / 500) * 500;
  return { cents, math: `${guide.label} costs ${money(guide.cents)} and lasts about ${guide.lifeYears} years. They lived here ${years.toFixed(1)} years, so ${Math.round(left * 100)}% of its life was left: ${money(cents)}` };
}

/**
 * Record the move-out inspection, room by room. The rules sort each note into normal
 * wear (never charged), damage (a suggested, prorated charge from the price guide) or
 * unclear (a person decides). Suggested charges replace earlier suggestions; anything a
 * person typed or kept stays. With AI on, a second reading runs in the background.
 */
export function recordInspection(x: Ops, id: string, notes: Record<string, string>, by: string): Household {
  const h = load(x, id);
  const m = mo(h);
  if (m.statement) fail('The deposit statement already went out.');
  const before = moveInReport(h);
  const rooms: RoomCheck[] = ROOMS.map((room) => {
    const note = (notes[room] ?? '').trim().slice(0, 300) || 'Looks fine';
    return { room, moveIn: before?.[room], moveOut: note, reading: readNote(note).reading };
  });
  m.inspection = { doneAt: x.now(), by, rooms };
  const years = yearsLived(x, h, m.keysBackAt?.slice(0, 10) ?? m.moveOutDate);
  m.deductions = m.deductions.filter((d) => d.suggested !== 'rules' || d.kind !== 'damage');
  for (const r of rooms) {
    const { guide } = readNote(r.moveOut);
    if (!guide) continue;
    if (r.moveIn && readNote(r.moveIn).guide?.key === guide.key) continue; // it was already like that at move-in
    const p = priceDamage(guide, years);
    if (p.cents <= 0) continue;
    addLine(m, { kind: 'damage', room: r.room, description: `${r.room}: ${r.moveOut}`, cents: p.cents, math: p.math, suggested: 'rules' });
  }
  syncUnpaid(x, h, m);
  const dmg = rooms.filter((r) => r.reading === 'damage').length;
  const unclear = rooms.filter((r) => r.reading === 'unclear').length;
  put(x, h, 'staff', `${by} did the move-out inspection: ${dmg ? `${dmg} room${dmg > 1 ? 's' : ''} with damage` : 'no damage found'}${unclear ? `, ${unclear} to look at again` : ''}${before ? '' : '. No move-in report on file to compare against'}`);
  if (m.keysBackAt) syncInspection(x, h, by);
  if (x.ai?.available) void readInspectionWithAi(x, id).catch(() => undefined);
  return h;
}

function addLine(m: MoveOut, d: Omit<Deduction, 'id'>): Deduction {
  const line = { ...d, id: m.deductions.reduce((n, v) => Math.max(n, v.id), 0) + 1 };
  m.deductions.push(line);
  return line;
}

/** Unpaid rent and charges on the ledger come off the deposit first. Kept as one line that follows the balance. */
function syncUnpaid(x: Ops, h: Household, m: MoveOut) {
  const owed = balance(x, h).owedCents;
  const i = m.deductions.findIndex((d) => d.kind === 'rent' && d.suggested === 'rules');
  if (owed <= 0) { if (i >= 0) m.deductions.splice(i, 1); return; }
  const line = { kind: 'rent' as const, description: 'Unpaid balance on the ledger', cents: owed, math: 'From the ledger on the day the statement is drafted', suggested: 'rules' as const };
  if (i >= 0) m.deductions[i] = { ...m.deductions[i], ...line };
  else addLine(m, line);
}

/** The keys are back. This is the delivery of possession that starts NC's 30-day clock. */
export function keysBack(x: Ops, id: string, by: string): Household {
  const h = load(x, id);
  const m = mo(h);
  if (m.status !== 'planned') fail('The keys are already back.');
  if (x.today < addDays(m.moveOutDate, -14)) fail(`The move-out day is ${fmtDate(m.moveOutDate)}. Mark the keys back when you have them.`);
  m.status = 'out';
  m.keysBackAt = x.now();
  m.keysBy = by;
  done(x, m, 'keys');
  h.stage = 'moved_out';
  syncUnpaid(x, h, m);
  put(x, h, 'staff', `${by} got the keys back. The deposit statement is due by ${fmtDate(statementDue(m)!)} (30 days)`);
  // The home is empty now: the turn to get it ready for the next resident starts.
  const t = openTurn(x, h, by);
  if (t) x.ops.log(h.id, x.now(), 'system', `Unit turn ${t.id.toUpperCase()} opened to get the home ready for the next resident`);
  return h;
}

/** The deposit on file in the owning system, when the lease wasn't signed here. */
export function setDeposit(x: Ops, id: string, cents: number, by: string): Household {
  const h = load(x, id);
  const m = mo(h);
  if (m.statement) fail('The deposit statement already went out.');
  if (!(cents >= 0) || cents > 2_000_000) fail('Enter the deposit held, in dollars.');
  m.depositCents = cents;
  m.depositFrom = 'entered';
  return put(x, h, 'staff', `${by} entered the deposit held: ${money(cents)}`);
}

export function addDeduction(x: Ops, id: string, kind: DeductionKind, cents: number, description: string, room: string | undefined, by: string): Household {
  const h = load(x, id);
  const m = mo(h);
  if (m.statement) fail('The final statement already went out.');
  if (!(kind in DEDUCTION_KINDS)) fail('Pick a reason NC allows.');
  if (!(cents > 0)) fail('Enter an amount.');
  const what = description.trim();
  if (what.length < 4) fail('Say what the charge is for, in words the renter will understand.');
  if (kind === 'damage' && readNote(what).reading === 'wear') fail('That reads like normal wear and tear, which NC doesn\'t allow you to charge. Describe the damage if it is more than that.');
  addLine(m, { kind, room: room || undefined, description: what.slice(0, 200), cents });
  return put(x, h, 'staff', `${by} added a deposit deduction: ${what} (${money(cents)})`);
}

/** Keep a suggested line as is, so a new inspection won't replace it. */
export function keepDeduction(x: Ops, id: string, lineId: number, by: string): Household {
  const h = load(x, id);
  const m = mo(h);
  const d = m.deductions.find((v) => v.id === lineId) ?? fail('That line isn\'t there anymore.');
  if (!d.suggested) return h;
  d.suggested = undefined;
  return put(x, h, 'staff', `${by} kept the suggested charge: ${d.description} (${money(d.cents)})`);
}

export function removeDeduction(x: Ops, id: string, lineId: number, by: string): Household {
  const h = load(x, id);
  const m = mo(h);
  if (m.statement) fail('The final statement already went out.');
  const i = m.deductions.findIndex((v) => v.id === lineId);
  if (i < 0) fail('That line isn\'t there anymore.');
  const [d] = m.deductions.splice(i, 1);
  return put(x, h, 'staff', `${by} removed a deposit deduction: ${d.description} (${money(d.cents)})`);
}

/** What the statement would say if it went out now. */
export function statementDraft(x: Ops, h: Household): { depositCents?: number; lines: Deduction[]; deductedCents: number; refundCents: number; stillOwedCents: number; dueBy?: string; daysLeft?: number; problems: string[] } {
  const m = mo(h);
  const lines = m.deductions.slice().sort((a, b) => (a.kind === 'rent' ? -1 : 0) - (b.kind === 'rent' ? -1 : 0) || a.id - b.id);
  const deducted = lines.reduce((s, d) => s + d.cents, 0);
  const dep = m.depositCents;
  const problems: string[] = [];
  if (!m.keysBackAt) problems.push('The keys aren\'t back yet.');
  if (dep === undefined) problems.push(`Enter the deposit held. ${h.syncedLeaseId ? `${systemName(x.store.get<Lease>(h.syncedLeaseId)?.source.system ?? '')} didn't send it.` : ''}`.trim());
  if (!m.inspection) problems.push('Do the move-out inspection first.');
  const due = statementDue(m);
  return { depositCents: dep, lines, deductedCents: deducted, refundCents: Math.max(0, (dep ?? 0) - deducted), stillOwedCents: Math.max(0, deducted - (dep ?? 0)), dueBy: due, daysLeft: due ? daysBetween(x.today, due) : undefined, problems };
}

/**
 * Send the itemized deposit statement. Final: the refund goes out (simulated), anything
 * still owed goes on their ledger, and the result is queued to the owning system. Interim:
 * for when the damage can't be priced in 30 days. It lists what's known and promises the
 * final accounting by day 60.
 */
export function sendStatement(x: Ops, id: string, kind: 'interim' | 'final', by: string, method: 'check' | 'bank' = 'check'): Household {
  const h = load(x, id);
  const m = mo(h);
  if (m.statement) fail('The final statement already went out.');
  if (kind === 'interim' && m.interim) fail('An interim accounting already went out. The final one is next.');
  syncUnpaid(x, h, m);
  const d = statementDraft(x, h);
  if (d.problems.length) fail(d.problems.join(' '));
  const dep = d.depositCents!;
  const after = daysBetween(m.keysBackAt!, x.today);
  if (kind === 'interim' && after > MOVE_OUT.returnDays) fail(`An interim accounting has to go out within ${MOVE_OUT.returnDays} days of getting the keys back. Send the final statement now.`);
  const how = m.forwardingAddress ? method : 'hold';
  const stmt: DepositStatement = {
    kind, sentAt: x.now(), by, depositCents: dep, lines: d.lines.map((l) => ({ ...l })), deductedCents: d.deductedCents,
    refundCents: kind === 'final' ? d.refundCents : 0, stillOwedCents: kind === 'final' ? d.stillOwedCents : 0,
    method: how, mailedTo: m.forwardingAddress, daysAfterKeys: after,
  };
  if (kind === 'interim') {
    m.interim = stmt;
    return put(x, h, 'staff', `${by} sent an interim deposit accounting${m.forwardingAddress ? ` to ${m.forwardingAddress}` : ''}: ${money(d.deductedCents)} in charges known so far. Final accounting due by ${fmtDate(finalDue(m)!)} (simulated mail and email)`);
  }
  // Money on the ledger: the deposit covers the unpaid balance first, then the rest.
  const rentLines = d.lines.filter((l) => l.kind === 'rent').reduce((s, l) => s + l.cents, 0);
  const toLedger = Math.min(dep, rentLines);
  if (toLedger > 0) x.ops.addCharge({ householdId: h.id, date: x.today, amountCents: -toLedger, description: 'Credit: security deposit applied to the unpaid balance', kind: 'credit' });
  const other = d.deductedCents - rentLines;
  const newOwed = Math.max(0, other - (dep - toLedger));
  if (newOwed > 0) x.ops.addCharge({ householdId: h.id, date: x.today, amountCents: newOwed, description: 'Charges over the deposit, from the move-out statement', kind: 'fee' });
  const info = unitInfo(x, h.unitId);
  const lease = h.syncedLeaseId ? x.store.get<Lease>(h.syncedLeaseId) : undefined;
  const connectorId = lease?.source.connectorId ?? info?.connectorId;
  if (connectorId) {
    stmt.writeBackId = x.store.enqueueWrite(connectorId, {
      op: 'deposit_disposition',
      target: { householdId: h.id, unitId: info?.unit.id ?? '', unitExternalId: info?.unit.source.externalId ?? '', leaseId: lease?.id ?? '', leaseExternalId: lease?.source.externalId ?? '' },
      payload: { depositCents: dep, deductions: stmt.lines.map((l) => ({ reason: kindLabel(l.kind), description: l.description, amountCents: l.cents })), refundCents: stmt.refundCents, stillOwedCents: stmt.stillOwedCents, method: how, date: x.today },
    }, x.now());
  }
  m.statement = stmt;
  m.status = 'closed';
  const late = after > (m.interim ? MOVE_OUT.finalDays : MOVE_OUT.returnDays);
  const refundText = stmt.refundCents ? (how === 'hold' ? `${money(stmt.refundCents)} refund held for them for at least ${MOVE_OUT.holdUnclaimedMonths} months (no forwarding address)` : `${money(stmt.refundCents)} refunded by ${how === 'bank' ? 'bank transfer' : `check mailed to ${m.forwardingAddress}`}`) : 'no refund';
  return put(x, h, 'staff', `${by} sent the final deposit statement: ${money(dep)} deposit, ${money(d.deductedCents)} in deductions, ${refundText}${stmt.stillOwedCents ? `, ${money(stmt.stillOwedCents)} still owed` : ''}. ${after} days after the keys came back${late ? ', which is past the deadline' : ''}. (Simulated.)${stmt.writeBackId && connectorId ? ` Queued to send to ${systemName(lease?.source.system ?? info?.system ?? '')}` : ''}`);
}

/** What the move-out needs next, if anything. */
export function moveOutTodo(x: Ops, h: Household): Todo | undefined {
  const m = h.moveOut;
  if (!m || m.status === 'closed') return undefined;
  const href = `/moveouts?open=${h.id}&ptab=moveout`;
  if (m.status === 'planned') {
    const days = daysBetween(x.today, m.moveOutDate);
    if (days <= 0) return { householdId: h.id, title: `Get the keys back from ${h.name}`, detail: `Move-out day was ${fmtDate(m.moveOutDate)}. The 30-day deposit clock starts when you have them`, urgency: 'now', href, who: 'staff' };
    const left = m.steps.filter((s) => s.who === 'renter' && !s.doneAt && s.key !== 'keys');
    return { householdId: h.id, title: `${h.name} moves out ${fmtDate(m.moveOutDate)}`, detail: `${m.walkthroughAt ? `Walk-through ${fmtWhen(m.walkthroughAt)}` : 'No walk-through booked yet'}${left.length ? `. ${left.length} step${left.length > 1 ? 's' : ''} left for them` : '. Their steps are done'}`, urgency: days <= 7 ? 'today' : 'soon', href, who: 'staff' };
  }
  if (!m.inspection) return { householdId: h.id, title: `Inspect ${h.name}'s home`, detail: `Keys back ${fmtDate(m.keysBackAt!.slice(0, 10))}. The deposit statement is due ${fmtDate(statementDue(m)!)}`, urgency: 'now', href, who: 'staff' };
  const final = !!m.interim;
  const due = final ? finalDue(m)! : statementDue(m)!;
  const days = daysBetween(x.today, due);
  return {
    householdId: h.id, title: final ? `Send ${h.name}'s final deposit accounting` : `Send ${h.name}'s deposit statement`,
    detail: days >= 0 ? `Due ${fmtDate(due)}, in ${days} day${days === 1 ? '' : 's'}. NC counts from the day the keys came back` : `Was due ${fmtDate(due)}, ${-days} day${days === -1 ? '' : 's'} ago`,
    urgency: days <= 7 ? 'now' : days <= 14 ? 'today' : 'soon', href, who: 'staff',
  };
}

export type MoveOutBucket = 'upcoming' | 'inspect' | 'statement' | 'done';
export function moveOutBucket(h: Household): MoveOutBucket | undefined {
  const m = h.moveOut;
  if (!m) return undefined;
  if (m.status === 'planned') return 'upcoming';
  if (m.status === 'closed') return 'done';
  return m.inspection ? 'statement' : 'inspect';
}

// ── AI: a second reading of the inspection ──────────────────────────────────

export const MOVEOUT_AI_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['rooms', 'note'],
  properties: {
    rooms: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['room', 'reading', 'why'], properties: {
      room: { type: 'string' }, reading: { type: 'string', enum: ['wear', 'damage', 'unclear'] }, why: { type: 'string', description: 'One short sentence' },
    } } },
    note: { type: 'string', description: 'One sentence for the manager about the deposit' },
  },
} as const;

const AI_SYSTEM = `You help a property manager in North Carolina sort move-out findings. For each room, compare the move-out note (and photos, when given) with the move-in note, and say whether the change is normal wear and tear (which can't be charged), damage beyond normal wear and tear, or unclear. Age and ordinary use are wear: faded paint, light scuffs, small nail holes, worn carpet in walkways. Holes, burns, stains, pet damage, broken fixtures and things left behind are damage. If something was already noted at move-in, it is not new damage. You never set amounts and you never decide; the manager does.`;

/** Ask the AI for a second reading of the inspection. Rules stay in charge; the AI only adds notes. */
export async function readInspectionWithAi(x: Ops, id: string, photos: AiImage[] = []): Promise<void> {
  const ai = x.ai;
  const h0 = x.ops.get(id);
  if (!ai?.available || !h0?.moveOut?.inspection) return;
  const text = h0.moveOut.inspection.rooms.map((r) => `${r.room}\n  Move-in: ${r.moveIn ?? 'no move-in report'}\n  Move-out: ${r.moveOut}`).join('\n');
  const res = await ai.json({ system: AI_SYSTEM, text, images: photos, schema: MOVEOUT_AI_SCHEMA as unknown as Record<string, unknown>, maxTokens: 800 });
  const h = x.ops.get(id);
  const insp = h?.moveOut?.inspection;
  if (!h || !insp) return;
  const j = res.ok ? res.json as { rooms?: { room: string; reading: string; why: string }[]; note?: string } : undefined;
  if (!j || !Array.isArray(j.rooms)) { insp.aiSkipped = res.ok ? 'The AI answer didn\'t make sense, so it was ignored.' : res.reason; x.ops.save(h); return; }
  const disagree = j.rooms.filter((a) => { const r = insp.rooms.find((v) => v.room === a.room); return r && ['wear', 'damage', 'unclear'].includes(a.reading) && a.reading !== r.reading; });
  insp.aiNote = [typeof j.note === 'string' ? j.note.slice(0, 300) : '', ...disagree.map((a) => `${a.room}: AI reads this as ${a.reading === 'wear' ? 'normal wear' : a.reading}. ${String(a.why).slice(0, 160)}`)].filter(Boolean).join(' ');
  x.ops.save(h);
  x.ops.log(h.id, x.now(), 'system', `AI read the move-out inspection${disagree.length ? `: ${disagree.length} room${disagree.length > 1 ? 's' : ''} to look at again` : ': agrees with the rules'}`);
}

// ── Sample data ─────────────────────────────────────────────────────────────

/** Sample move-outs at each step: one coming up, one with the statement due, one finished. */
export function seedMoveOuts(x: Ops): void {
  const all = x.ops.all();
  if (all.some((h) => h.moveOut?.forwardingAddress || h.moveOut?.keysBackAt)) return;
  const at = (t: string): Ops => ({ ...x, now: () => t, today: t.slice(0, 10) });
  const avery = all.find((h) => h.name === 'Avery Brooks' && h.renewal?.status === 'notice');
  if (avery) {
    const h = x.ops.get(avery.id)!;
    if (!h.moveOut) { startMoveOut(x, h, h.renewal!.moveOutDate!); x.ops.save(h); }
    saveForwardingAddress(at('2026-12-02T08:10'), h.id, '418 Juniper Lane, Apex, NC 27502', 'renter');
    bookWalkthrough(at('2026-12-02T08:12'), h.id, '2026-12-31T10:00', 'renter');
  }
  // Two past residents whose leases were signed here, in homes that are empty now.
  const empty = vacantUnits(x);
  const mk = (name: string, unitId: string, start: string, end: string, rent: number, moveInNotes: string): Household => {
    const h: Household = { id: x.ops.nextId(), stage: 'resident', name, email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`, source: 'Our website', unitId, createdAt: `${addDays(start, -20)}T10:00`,
      lease: { sentAt: `${addDays(start, -14)}T10:00`, startDate: start, endDate: end, term: 'fixed', rentCents: rent, depositCents: rent, depositCapCents: rent * 2, packet: [], signers: [{ name, role: 'applicant', signedAt: `${addDays(start, -13)}T19:00` }, { name: 'Dev (manager)', role: 'manager', signedAt: `${addDays(start, -12)}T09:00` }], countersignedAt: `${addDays(start, -12)}T09:00` },
      moveIn: [{ key: 'inspection', label: 'Note the condition of each room at move-in', who: 'renter', doneAt: `${start}T15:00`, detail: moveInNotes }, { key: 'keys', label: 'Hand over keys and fobs', who: 'staff', doneAt: `${start}T16:00` }] };
    x.ops.save(h);
    x.ops.log(h.id, `${start}T16:00`, 'staff', 'Keys handed over. Welcome home');
    return h;
  };
  if (empty[0]) {
    const elena = mk('Elena Ruiz', empty[0], '2024-12-01', '2026-11-30', 148000, 'Kitchen: looks fine; Bathroom: looks fine; Living room: small scuff by the door; Bedrooms: looks fine; Floors and walls: looks fine');
    const r = at('2026-10-28T17:30');
    elena.renewal = { status: 'notice', leaseEnd: '2026-11-30', currentRentCents: 148000, marketRentCents: 148000, options: [], signers: [{ name: 'Elena Ruiz' }], moveOutDate: '2026-11-30', reason: 'Moving for a new job', noticeAt: r.now(), noticeBy: 'Elena Ruiz' };
    startMoveOut(r, elena, '2026-11-30');
    x.ops.save(elena);
    x.ops.log(elena.id, r.now(), 'renter', 'Elena Ruiz gave notice: moving out Nov 30, 2026 (Moving for a new job)');
    x.ops.addCharge({ householdId: elena.id, date: '2026-11-05', amountCents: 3850, description: 'Water and sewer, October', kind: 'fee' });
    saveForwardingAddress(at('2026-11-02T12:00'), elena.id, '77 Harbor Street, Apt 4, Wilmington, NC 28401', 'renter');
    bookWalkthrough(at('2026-11-02T12:01'), elena.id, '2026-11-30T15:00', 'renter');
    markMoveOutStep(at('2026-11-20T09:00'), elena.id, 'utilities', 'renter');
    recordInspection(at('2026-11-30T16:20'), elena.id, { 'Kitchen': 'Clean, normal wear', 'Bathroom': 'Looks fine', 'Living room': 'Two large holes in the wall from a TV mount', 'Bedrooms': 'Large pet urine stain on the carpet in the back bedroom', 'Floors and walls': 'Faded paint, small nail holes from pictures' }, 'Dev (manager)');
    keysBack(at('2026-11-30T16:40'), elena.id, 'Dev (manager)');
  }
  if (empty[1]) {
    const owen = mk('Owen Fischer', empty[1], '2025-10-01', '2026-10-31', 132000, 'Kitchen: looks fine; Bathroom: looks fine; Living room: looks fine; Bedrooms: looks fine; Floors and walls: looks fine');
    owen.renewal = { status: 'notice', leaseEnd: '2026-10-31', currentRentCents: 132000, marketRentCents: 132000, options: [], signers: [{ name: 'Owen Fischer' }], moveOutDate: '2026-10-31', reason: 'Bought a house', noticeAt: '2026-09-25T09:00', noticeBy: 'Owen Fischer' };
    startMoveOut(x, owen, '2026-10-31');
    x.ops.save(owen);
    saveForwardingAddress(at('2026-09-26T09:00'), owen.id, '9 Elm Court, Durham, NC 27701', 'renter');
    recordInspection(at('2026-10-31T10:30'), owen.id, { 'Kitchen': 'Looks fine', 'Bathroom': 'Looks fine', 'Living room': 'Looks fine', 'Bedrooms': 'Bedroom blinds broken and missing slats', 'Floors and walls': 'Normal wear' }, 'Kim (leasing)');
    keysBack(at('2026-10-31T11:00'), owen.id, 'Kim (leasing)');
    sendStatement(at('2026-11-18T10:00'), owen.id, 'final', 'Dev (manager)', 'check');
  }
}

/** Units with no current lease and no one living there now, for the sample past residents. */
function vacantUnits(x: Ops): string[] {
  const busy = new Set([
    ...x.store.all<Lease>('lease').filter((l) => l.status !== 'past' && (!l.endDate || l.endDate >= x.today)).map((l) => l.unitId),
    ...x.ops.all().filter((h) => h.stage === 'resident' && !h.moveOut?.keysBackAt).map((h) => h.unitId).filter(Boolean) as string[],
  ]);
  return x.store.all<{ id: string }>('unit').map((u) => u.id).filter((id) => !busy.has(id));
}
