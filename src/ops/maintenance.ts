// Maintenance: a resident reports a problem, the office triages it, a technician or
// an outside vendor does the work, and the resident confirms it's fixed. Every step
// is on the work order's timeline, and the order itself is queued back to whichever
// system owns that unit, the same way leases and payments are.
import type { DatabaseSync } from 'node:sqlite';
import type { Ops } from './leasing.ts';
import { WorkflowError, unitInfo, money, fmtDate } from './leasing.ts';
import { addDays } from './rules.ts';
import type { WorkOrderStatus } from '../model.ts';
import { USERS, findUser } from '../auth/roles.ts';
import type { User } from '../auth/roles.ts';
import { estimate, withAi, parseAi, jobTimes, minutesBetween, seedJobHistory, fmtMinutes, AI_SCHEMA } from './estimates.ts';
import type { Estimate } from './estimates.ts';
import type { AiImage } from '../ai/provider.ts';

export type WoStatus = 'new' | 'assigned' | 'scheduled' | 'in_progress' | 'waiting_parts' | 'done' | 'closed' | 'canceled';
export type WoPriority = 'emergency' | 'urgent' | 'normal';
export type WoCategory = 'plumbing' | 'electrical' | 'heating_cooling' | 'appliance' | 'doors_locks' | 'pests' | 'make_ready' | 'other';
/** Who can read a timeline entry. Everyone includes the resident; team adds the assigned tech or vendor; office is company staff only. */
export type Audience = 'everyone' | 'team' | 'office';
export type Actor = { kind: 'resident' | 'office' | 'tech' | 'vendor' | 'system'; name: string; userId?: string };

export interface WorkOrder {
  id: string;
  householdId?: string;
  unitId: string;
  propertyId: string;
  category: WoCategory;
  title: string;
  description: string;
  priority: WoPriority;
  status: WoStatus;
  createdAt: string;
  createdBy: Actor['kind'];
  fixBy: string;
  enterOk: boolean;
  pets?: string;
  preferredTimes?: string;
  photos: string[];
  assignee?: { kind: 'tech' | 'vendor'; userId: string; name: string };
  accepted?: boolean;
  limitCents?: number;
  window?: { start: string; end: string };
  partsNote?: string;
  resolution?: string;
  invoiceCents?: number;
  invoiceApproved?: boolean;
  doneAt?: string;
  closedAt?: string;
  rating?: { stars: number; comment?: string };
  cancelReason?: string;
  writeBackId?: number;
  lastSentStatus?: WorkOrderStatus;
  /** How long it should take. Set when the request comes in, refined by AI when a key is set. */
  estimate?: Estimate;
  /** Time on the job: running since `since`, plus minutes already banked (paused while waiting on parts). */
  clock?: { since?: string; minutes: number };
  /** Minutes the job really took, recorded when it's marked fixed. Feeds the next estimate. */
  actualMinutes?: number;
  /** The unit turn this job is part of, when it's work between residents. */
  turnId?: string;
}
export interface WoEvent { id: number; woId: string; at: string; kind: Actor['kind']; by: string; text: string; audience: Audience }

export const STATUS_LABEL: Record<WoStatus, string> = {
  new: 'New', assigned: 'Assigned', scheduled: 'Scheduled', in_progress: 'In progress', waiting_parts: 'Waiting on parts', done: 'Fixed, resident to confirm', closed: 'Closed', canceled: 'Canceled',
};
export const CATEGORY_LABEL: Record<WoCategory, string> = {
  plumbing: 'Plumbing', electrical: 'Electrical', heating_cooling: 'Heating or air', appliance: 'Appliance', doors_locks: 'Doors, locks, windows', pests: 'Pests', make_ready: 'Make-ready', other: 'Something else',
};
export const PRIORITY_LABEL: Record<WoPriority, string> = { emergency: 'Emergency', urgent: 'Urgent', normal: 'Normal' };
export const OPEN: WoStatus[] = ['new', 'assigned', 'scheduled', 'in_progress', 'waiting_parts'];
/** The board's columns, in order. */
export const BOARD: { status: WoStatus; label: string }[] = [
  { status: 'new', label: 'New' }, { status: 'assigned', label: 'Assigned' }, { status: 'scheduled', label: 'Scheduled' },
  { status: 'in_progress', label: 'In progress' }, { status: 'waiting_parts', label: 'Waiting on parts' }, { status: 'done', label: 'Resident to confirm' },
];

/** Company targets for having it fixed. Each customer sets their own; these are a starting point. */
export const FIX_TARGET_DAYS: Record<WoPriority, number> = { emergency: 1, urgent: 2, normal: 5 };
/** Most a vendor can bill without a manager's OK (the "not to exceed" amount). */
export const DEFAULT_LIMIT_CENTS = 35000;
/** Who gets paged for an emergency at each property. */
export const ON_CALL: Record<string, string> = {
  'oakridge-export/property/oak1': 'tomas', 'triangle-rentvine/property/11': 'quinn', 'triangle-rentvine/property/12': 'quinn',
};

/** Problems that can't wait for the next business day. Matched on what the resident writes, as well as their own "emergency" tick. */
const EMERGENCY_WORDS = /\b(flood|flooding|burst|gushing|water (is )?(pouring|everywhere|coming through)|leak(ing)? (from|through) (the )?ceiling|gas smell|smell(s)? (like )?gas|no heat|heat (is )?(out|not working)|no power|sparks?|sparking|smoke(?! (detector|alarm))|burning smell|sewage|sewer back|locked out|break.?in|door won.?t lock)\b/i;
export const looksLikeEmergency = (text: string) => EMERGENCY_WORDS.test(text);

/** Safety steps shown to a resident the moment they report an emergency. */
export function safetySteps(category: WoCategory, text: string): string[] {
  const t = text.toLowerCase();
  if (/gas/.test(t)) return ['Leave the home now. Don\'t flip switches or use anything that could spark.', 'Once you\'re outside, call 911 and your gas company.', 'We\'ve paged our on-call technician too.'];
  if (/smoke(?! (detector|alarm))|spark|burning/.test(t)) return ['If there\'s fire or heavy smoke, leave and call 911.', 'If it\'s safe, switch off that circuit at the breaker panel.'];
  if (category === 'plumbing' || /water|leak|flood|burst|sewage/.test(t)) return ['If it\'s safe, turn off the water at the valve under the sink or behind the toilet, or the main shut-off.', 'Move things off the floor and away from the water.', 'Take a photo; it helps the technician and your renters insurance.'];
  if (/heat/.test(t)) return ['Check the thermostat is on Heat and the breaker hasn\'t tripped.', 'Use space heaters only with care, away from anything that can burn.'];
  return ['Stay safe. If anyone is in danger, call 911.'];
}

const fail = (msg: string): never => { throw new WorkflowError(msg); };

// ── Storage ────────────────────────────────────────────────────────────────

export class WorkStore {
  db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS work_orders (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_events (id INTEGER PRIMARY KEY AUTOINCREMENT, wo_id TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, by TEXT NOT NULL, text TEXT NOT NULL, audience TEXT NOT NULL);
    `);
  }
  nextId(): string {
    const r = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM work_orders').get() as { n: number };
    return `w${r.n}`;
  }
  save(w: WorkOrder): void {
    this.db.prepare('INSERT INTO work_orders (id, seq, data) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(w.id, Number(w.id.slice(1)), JSON.stringify(w));
  }
  get(id: string): WorkOrder | undefined {
    const r = this.db.prepare('SELECT data FROM work_orders WHERE id = ?').get(id) as { data: string } | undefined;
    return r ? JSON.parse(r.data) : undefined;
  }
  all(): WorkOrder[] {
    return (this.db.prepare('SELECT data FROM work_orders ORDER BY seq').all() as { data: string }[]).map((r) => JSON.parse(r.data));
  }
  log(woId: string, at: string, a: Actor, text: string, audience: Audience): void {
    this.db.prepare('INSERT INTO work_events (wo_id, at, kind, by, text, audience) VALUES (?,?,?,?,?,?)').run(woId, at, a.kind, a.name, text, audience);
  }
  events(woId: string): WoEvent[] {
    return (this.db.prepare('SELECT * FROM work_events WHERE wo_id = ? ORDER BY at, id').all(woId) as Record<string, never>[])
      .map((r) => ({ id: r.id, woId: r.wo_id, at: r.at, kind: r.kind, by: r.by, text: r.text, audience: r.audience }));
  }
}

const stores = new WeakMap<object, WorkStore>();
export function work(x: Ops): WorkStore {
  let s = stores.get(x.store.db);
  if (!s) { s = new WorkStore(x.store.db); stores.set(x.store.db, s); }
  return s;
}

// ── Helpers ────────────────────────────────────────────────────────────────

/** "2026-12-16T09:30" plus whole days. */
export const addDaysAt = (at: string, days: number) => `${addDays(at.slice(0, 10), days)}${at.slice(10)}`;
export const isOverdue = (x: Ops, w: WorkOrder) => OPEN.includes(w.status) && x.now() > w.fixBy;
export const technicians = () => USERS.filter((u) => u.role === 'technician');
export const vendors = () => USERS.filter((u) => u.role === 'vendor');

function load(x: Ops, id: string): WorkOrder { return work(x).get(id) ?? fail('That work order isn\'t on file.'); }
function put(x: Ops, w: WorkOrder, a: Actor, text: string, audience: Audience = 'everyone'): WorkOrder {
  work(x).save(w); work(x).log(w.id, x.now(), a, text, audience); sendStatus(x, w); return w;
}
const need = (w: WorkOrder, ok: WoStatus[], msg: string) => { if (!ok.includes(w.status)) fail(msg); };

/** The status the operator's own system understands. */
const SYSTEM_STATUS: Record<WoStatus, WorkOrderStatus> = {
  new: 'open', assigned: 'open', scheduled: 'open', in_progress: 'in_progress', waiting_parts: 'in_progress', done: 'completed', closed: 'completed', canceled: 'canceled',
};

/** Queue the new order, then any change of status the source system would track, to the connector that owns the unit. */
function sendStatus(x: Ops, w: WorkOrder): void {
  const info = unitInfo(x, w.unitId);
  if (!info) return;
  if (!w.writeBackId) {
    w.writeBackId = x.store.enqueueWrite(info.connectorId, {
      op: 'create_work_order',
      target: { propertyId: info.property.id, unitId: info.unit.id, propertyExternalId: info.property.source.externalId, unitExternalId: info.unit.source.externalId, workOrderId: w.id },
      payload: { title: w.title, description: w.description, priority: w.priority === 'emergency' ? 'emergency' : w.priority === 'urgent' ? 'high' : 'normal', category: CATEGORY_LABEL[w.category] },
    }, x.now());
    w.lastSentStatus = 'open';
    work(x).save(w);
    return;
  }
  const s = SYSTEM_STATUS[w.status];
  if (s === w.lastSentStatus) return;
  x.store.enqueueWrite(info.connectorId, {
    op: 'update_work_order_status',
    target: { unitId: info.unit.id, unitExternalId: info.unit.source.externalId, workOrderId: w.id, createWriteId: String(w.writeBackId) },
    payload: { status: s, title: w.title, date: x.now().slice(0, 10) },
  }, x.now());
  w.lastSentStatus = s;
  work(x).save(w);
}

// ── Steps ──────────────────────────────────────────────────────────────────

export interface NewRequest {
  householdId?: string; unitId?: string; category: WoCategory; title?: string; description: string;
  emergency?: boolean; priority?: WoPriority; enterOk: boolean; pets?: string; preferredTimes?: string; photos?: string[];
}

/** A resident's report, or one the office logs for them (a call, a walk-in) or for an empty home. */
export function createRequest(x: Ops, r: NewRequest, by: Actor): WorkOrder {
  const h = r.householdId ? x.ops.get(r.householdId) ?? fail('That household isn\'t on file.') : undefined;
  if (h && !['resident', 'moving_in'].includes(h.stage)) fail('Repair requests are for residents and people moving in.');
  const unitId = h?.unitId ?? r.unitId ?? fail('Pick the home.');
  const info = unitInfo(x, unitId) ?? fail('That home isn\'t on file.');
  const description = r.description.trim();
  if (description.length < 5) fail('Tell us a little about the problem.');
  if (!CATEGORY_LABEL[r.category]) fail('Pick what kind of problem it is.');
  // The office sets its own priority; a resident's words can raise it to an emergency.
  const emergency = r.emergency || (by.kind === 'resident' && looksLikeEmergency(`${r.title ?? ''} ${description}`));
  const priority: WoPriority = emergency ? 'emergency' : r.priority ?? 'normal';
  const now = x.now();
  const w: WorkOrder = {
    id: work(x).nextId(), householdId: h?.id, unitId, propertyId: info.property.id, category: r.category,
    title: (r.title?.trim() || firstWords(description)).slice(0, 80), description, priority, status: 'new', createdAt: now, createdBy: by.kind,
    fixBy: addDaysAt(now, FIX_TARGET_DAYS[priority]), enterOk: r.enterOk, pets: r.pets?.trim() || undefined, preferredTimes: r.preferredTimes?.trim() || undefined,
    photos: r.photos ?? [],
  };
  w.estimate = estimate(x.store.db, w.category, `${w.title} ${description}`, now);
  put(x, w, by, by.kind === 'resident' ? `Reported: ${w.title}${w.enterOk ? '. OK to enter if nobody is home' : '. Wants to be home for the visit'}`
    : `Logged ${h ? `for ${h.name}` : `for ${info.label}`}: ${w.title}`);
  if (h) x.ops.log(h.id, now, by.kind === 'resident' ? 'renter' : 'staff', `Repair request ${w.id}: ${w.title}`);
  if (priority === 'emergency') {
    const tech = findUser(ON_CALL[w.propertyId]);
    if (tech) {
      w.status = 'assigned';
      w.assignee = { kind: 'tech', userId: tech.id, name: tech.name };
      put(x, w, { kind: 'system', name: 'System' }, `Emergency: paged ${tech.name}, on call tonight (simulated text and call)`);
    }
  }
  if (x.ai?.available) void refineWithAi(x, w.id).catch(() => undefined);
  return w;
}

/** Banks the running time on the clock. */
function stopClock(x: Ops, w: WorkOrder): void {
  if (w.clock?.since) { w.clock.minutes += minutesBetween(w.clock.since, x.now()); w.clock.since = undefined; }
}
/** Minutes on the job so far, counting a clock that's still running. */
export function minutesOnJob(x: Ops, w: WorkOrder): number {
  return (w.clock?.minutes ?? 0) + (w.clock?.since ? minutesBetween(w.clock.since, x.now()) : 0);
}

const AI_SYSTEM = `You estimate apartment maintenance jobs for a property management company's maintenance supervisor.
Given a resident's repair request (and photos when attached), estimate the hands-on minutes for one visit by a typical in-house maintenance technician, a realistic low and high, whether it needs a licensed outside vendor instead, and the parts likely needed.
Base it on what the text and photos actually show. If they are vague, widen the range rather than guess narrowly. The note is one plain sentence on what you noticed that matters for scheduling.`;

/**
 * Ask the AI to read the request (and photos, when they're stored as files) and fold
 * its answer into the estimate. Never blocks the request: it runs after the work order
 * is saved, and any failure leaves the rules-and-history estimate in place.
 */
export async function refineWithAi(x: Ops, id: string, photos: AiImage[] = []): Promise<WorkOrder | undefined> {
  const ai = x.ai;
  const w0 = work(x).get(id);
  if (!w0?.estimate) return w0;
  if (!ai?.available) return w0;
  const base = w0.estimate;
  const history = base.basedOn ? `This company has ${base.basedOn} finished jobs of this kind on record; they took about ${fmtMinutes(base.minutes)} on average after weighting.` : 'This company has no finished jobs of this kind on record yet.';
  const text = [
    `Kind of problem (picked by the resident or office): ${CATEGORY_LABEL[w0.category]}`,
    `Title: ${w0.title}`,
    `Description: ${w0.description}`,
    history,
    w0.photos.length && !photos.length ? `The resident attached ${w0.photos.length} photo(s), but they are not available to you here.` : '',
  ].filter(Boolean).join('\n');
  const r = await ai.json({ system: AI_SYSTEM, text, images: photos, schema: AI_SCHEMA as unknown as Record<string, unknown>, maxTokens: 1024 });
  const w = work(x).get(id);
  if (!w?.estimate) return w;
  const reading = r.ok ? parseAi(r.json) : undefined;
  if (!reading) {
    w.estimate = { ...w.estimate, aiSkipped: r.ok ? 'The AI answer didn\'t make sense, so it was ignored.' : r.reason };
    work(x).save(w);
    return w;
  }
  w.estimate = withAi(x.store.db, w.estimate, reading, x.now());
  work(x).save(w);
  work(x).log(w.id, x.now(), { kind: 'system', name: 'Estimate' }, `AI read the request${photos.length ? ' and photos' : ''}: about ${fmtMinutes(w.estimate.minutes)}${reading.note ? `. ${reading.note}` : ''}`, 'team');
  return w;
}

const firstWords = (s: string) => s.split(/[.!?\n]/)[0].trim();

/** The office sets the priority and sends it to a technician or a vendor. */
export function assign(x: Ops, id: string, assigneeId: string, by: Actor, opts: { priority?: WoPriority; limitCents?: number } = {}): WorkOrder {
  const w = load(x, id);
  need(w, ['new', 'assigned', 'scheduled', 'waiting_parts'], 'This work order is past the point of reassigning.');
  const u = findUser(assigneeId) ?? fail('Pick who should do it.');
  if (u.role !== 'technician' && u.role !== 'vendor') fail('Pick a technician or a vendor.');
  if (u.role === 'technician' && u.properties !== 'all' && !u.properties.includes(w.propertyId)) fail(`${u.name} doesn't work at this property.`);
  if (opts.priority && opts.priority !== w.priority) {
    w.priority = opts.priority;
    w.fixBy = addDaysAt(w.createdAt, FIX_TARGET_DAYS[w.priority]);
  }
  const prev = w.assignee?.name;
  w.assignee = { kind: u.role === 'vendor' ? 'vendor' : 'tech', userId: u.id, name: u.name };
  w.accepted = u.role === 'technician';
  w.limitCents = u.role === 'vendor' ? opts.limitCents ?? DEFAULT_LIMIT_CENTS : undefined;
  w.window = undefined;
  w.status = 'assigned';
  return put(x, w, by, `${prev && prev !== u.name ? `Moved from ${prev} to` : 'Sent to'} ${u.name}${u.role === 'vendor' ? `, up to ${money(w.limitCents!)} without approval` : ''}. Priority: ${PRIORITY_LABEL[w.priority].toLowerCase()}`, u.role === 'vendor' ? 'team' : 'everyone');
}

const isAssignee = (w: WorkOrder, u: User | undefined) => !!u && w.assignee?.userId === u.id;

/** A vendor takes the job (or turns it down, which sends it back to the office). */
export function vendorAnswer(x: Ops, id: string, vendor: User, accept: boolean, reason = ''): WorkOrder {
  const w = load(x, id);
  if (!isAssignee(w, vendor)) fail('This job isn\'t assigned to your company.');
  need(w, ['assigned'], 'This job has already been answered.');
  const a: Actor = { kind: 'vendor', name: vendor.name, userId: vendor.id };
  if (accept) { w.accepted = true; return put(x, w, a, 'Accepted the job', 'team'); }
  w.assignee = undefined; w.accepted = undefined; w.limitCents = undefined; w.status = 'new';
  return put(x, w, a, `Turned the job down${reason ? `: ${reason}` : ''}. Back with the office`, 'team');
}

/** Book a visit window. The resident sees it straight away. */
export function schedule(x: Ops, id: string, start: string, hours: number, by: Actor): WorkOrder {
  const w = load(x, id);
  need(w, ['assigned', 'scheduled', 'waiting_parts'], 'This work order can\'t be scheduled right now.');
  if (!w.assignee) fail('Assign it first.');
  if (w.assignee.kind === 'vendor' && !w.accepted) fail('The vendor needs to accept the job first.');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(start)) fail('Pick a day and time.');
  if (start.slice(0, 10) < x.now().slice(0, 10)) fail('That day has passed.');
  const end = addHours(start, Math.min(8, Math.max(1, hours || 2)));
  const re = w.status === 'scheduled';
  w.window = { start, end };
  w.status = 'scheduled';
  return put(x, w, by, `${re ? 'Moved the visit to' : 'Visit booked for'} ${fmtWindow(w.window)}${w.enterOk ? '' : '. Resident wants to be home'}`);
}

export function start(x: Ops, id: string, by: Actor): WorkOrder {
  const w = load(x, id);
  need(w, ['assigned', 'scheduled', 'waiting_parts'], 'This work order can\'t be started.');
  if (w.assignee?.kind === 'vendor' && !w.accepted) fail('Accept the job first.');
  const resumed = w.status === 'waiting_parts';
  w.status = 'in_progress';
  w.clock = { minutes: w.clock?.minutes ?? 0, since: x.now() };
  return put(x, w, by, resumed ? 'Parts are in. Back on it' : 'On site and working on it');
}

export function waitForParts(x: Ops, id: string, note: string, by: Actor): WorkOrder {
  const w = load(x, id);
  need(w, ['in_progress', 'scheduled', 'assigned'], 'Only a job in progress can wait on parts.');
  if (!note.trim()) fail('Say what part, and when it should arrive.');
  stopClock(x, w);
  w.status = 'waiting_parts';
  w.partsNote = note.trim();
  return put(x, w, by, `Waiting on a part: ${w.partsNote}`);
}

/** Finished. A vendor adds the invoice; over the agreed limit, a manager has to OK it. */
export function finish(x: Ops, id: string, resolution: string, by: Actor, invoiceCents?: number, minutes?: number): WorkOrder {
  const w = load(x, id);
  need(w, ['in_progress', 'scheduled', 'assigned', 'waiting_parts'], 'This job isn\'t open.');
  if (!resolution.trim()) fail('Say what you did, so the resident and the office know.');
  if (w.assignee?.kind === 'vendor') {
    if (!w.accepted) fail('Accept the job first.');
    if (invoiceCents === undefined || invoiceCents < 0) fail('Enter your invoice amount.');
    w.invoiceCents = invoiceCents;
    w.invoiceApproved = invoiceCents <= (w.limitCents ?? DEFAULT_LIMIT_CENTS);
  }
  if (minutes !== undefined && (!Number.isFinite(minutes) || minutes < 1 || minutes > 24 * 60)) fail('Enter the time on the job in minutes, between 1 and 1440.');
  stopClock(x, w);
  w.status = 'done';
  w.doneAt = x.now();
  w.resolution = resolution.trim();
  const actual = minutes !== undefined ? Math.round(minutes) : w.clock?.minutes;
  if (actual && actual > 0 && w.estimate) {
    w.actualMinutes = actual;
    jobTimes(x.store.db).record({ woId: w.id, category: w.category, key: w.estimate.key, ruleMin: w.estimate.ruleMinutes, aiMin: w.estimate.aiMinutes, estMin: w.estimate.minutes, actualMin: actual, at: x.now(), sample: false });
  }
  put(x, w, by, `Fixed: ${w.resolution}`);
  if (w.actualMinutes) work(x).log(w.id, x.now(), by, `Time on the job: ${fmtMinutes(w.actualMinutes)} (estimate was ${fmtMinutes(w.estimate!.minutes)})`, 'team');
  if (w.invoiceCents !== undefined) work(x).log(w.id, x.now(), by, `Invoice ${money(w.invoiceCents)}${w.invoiceApproved ? '' : `, over the ${money(w.limitCents ?? DEFAULT_LIMIT_CENTS)} limit: needs a manager's OK`}`, 'team');
  return w;
}

export function approveInvoice(x: Ops, id: string, by: Actor): WorkOrder {
  const w = load(x, id);
  if (w.invoiceCents === undefined || w.invoiceApproved) fail('There\'s no invoice waiting for approval.');
  w.invoiceApproved = true;
  return put(x, w, by, `Approved the ${money(w.invoiceCents)} invoice`, 'team');
}

/** The resident says it's fixed (with a rating), or that it isn't, which reopens it with the same person. */
export function residentConfirm(x: Ops, id: string, householdId: string, fixed: boolean, stars?: number, comment = ''): WorkOrder {
  const w = load(x, id);
  if (w.householdId !== householdId) fail('This request isn\'t yours.');
  need(w, ['done'], 'This request isn\'t waiting on you.');
  const h = x.ops.get(householdId)!;
  const a: Actor = { kind: 'resident', name: h.name };
  if (fixed) {
    w.status = 'closed';
    w.closedAt = x.now();
    if (stars) w.rating = { stars: Math.min(5, Math.max(1, Math.round(stars))), comment: comment.trim() || undefined };
    return put(x, w, a, `Confirmed it's fixed${w.rating ? `. Rated ${w.rating.stars} of 5${w.rating.comment ? `: "${w.rating.comment}"` : ''}` : ''}`);
  }
  if (!comment.trim()) fail('Tell us what\'s still wrong.');
  w.status = 'assigned';
  w.window = undefined;
  w.doneAt = undefined;
  return put(x, w, a, `Still not fixed: ${comment.trim()}. Reopened with ${w.assignee?.name ?? 'the office'}`);
}

/** The office closes a fixed job (for example when the resident hasn't answered in a few days). */
export function close(x: Ops, id: string, by: Actor): WorkOrder {
  const w = load(x, id);
  need(w, ['done'], 'Only a fixed job can be closed.');
  if (w.invoiceCents !== undefined && !w.invoiceApproved) fail('Approve or dispute the vendor\'s invoice first.');
  w.status = 'closed';
  w.closedAt = x.now();
  return put(x, w, by, 'Closed');
}

export function cancel(x: Ops, id: string, reason: string, by: Actor): WorkOrder {
  const w = load(x, id);
  need(w, ['new', 'assigned', 'scheduled', 'waiting_parts'], 'This work order can\'t be canceled now.');
  if (by.kind === 'resident' && !['new', 'assigned', 'scheduled'].includes(w.status)) fail('Someone is already working on this. Send the office a note instead.');
  w.status = 'canceled';
  w.cancelReason = reason.trim() || undefined;
  return put(x, w, by, `Canceled${w.cancelReason ? `: ${w.cancelReason}` : ''}`);
}

export function note(x: Ops, id: string, text: string, by: Actor, audience: Audience): WorkOrder {
  const w = load(x, id);
  if (!text.trim()) fail('Write a note first.');
  if (by.kind === 'resident') audience = 'everyone';
  if ((by.kind === 'tech' || by.kind === 'vendor') && audience === 'office') audience = 'team';
  work(x).log(w.id, x.now(), by, text.trim(), audience);
  return w;
}

// ── Reading ────────────────────────────────────────────────────────────────

/** Which timeline entries a viewer may read. */
export function visibleTo(viewer: 'office' | 'team' | 'resident'): (e: WoEvent) => boolean {
  if (viewer === 'office') return () => true;
  if (viewer === 'team') return (e) => e.audience !== 'office';
  return (e) => e.audience === 'everyone';
}

export function addHours(at: string, h: number): string {
  const d = new Date(`${at}:00Z`);
  d.setUTCHours(d.getUTCHours() + h);
  return d.toISOString().slice(0, 16);
}
export function fmtWindow(w: { start: string; end: string }): string {
  const t = (at: string) => { const [hh, mm] = at.slice(11, 16).split(':').map(Number); return `${hh % 12 || 12}${mm ? `:${String(mm).padStart(2, '0')}` : ''} ${hh < 12 ? 'AM' : 'PM'}`; };
  const day = new Date(`${w.start.slice(0, 10)}T12:00:00Z`).getUTCDay();
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][day]}, ${fmtDate(w.start.slice(0, 10)).replace(/, \d{4}$/, '')}, ${t(w.start)} to ${t(w.end)}`;
}

/** Anything the office should act on now. */
export interface WorkAlert { woId: string; tone: 'bad' | 'warn'; title: string; detail: string }
export function alerts(x: Ops, list: WorkOrder[]): WorkAlert[] {
  const out: WorkAlert[] = [];
  for (const w of list) {
    const where = unitInfo(x, w.unitId)?.label ?? '';
    if (w.priority === 'emergency' && OPEN.includes(w.status) && w.status !== 'in_progress') out.push({ woId: w.id, tone: 'bad', title: `Emergency: ${w.title}`, detail: `${where}. ${w.assignee ? `${w.assignee.name} is paged` : 'Nobody assigned yet'}.` });
    else if (w.status === 'new') out.push({ woId: w.id, tone: 'warn', title: `New request: ${w.title}`, detail: `${where}. Needs a priority and someone to do it.` });
    else if (w.assignee?.kind === 'vendor' && w.status === 'assigned' && !w.accepted) out.push({ woId: w.id, tone: 'warn', title: `${w.assignee.name} hasn't accepted yet`, detail: `${w.title}, ${where}.` });
    if (w.invoiceCents !== undefined && !w.invoiceApproved) out.push({ woId: w.id, tone: 'warn', title: `Invoice over the limit: ${money(w.invoiceCents)}`, detail: `${w.assignee?.name}, ${w.title}. The limit was ${money(w.limitCents ?? DEFAULT_LIMIT_CENTS)}.` });
    else if (isOverdue(x, w)) out.push({ woId: w.id, tone: 'bad', title: `Past its fix-by time: ${w.title}`, detail: `${where}. ${STATUS_LABEL[w.status]}${w.partsNote && w.status === 'waiting_parts' ? ` (${w.partsNote})` : ''}.` });
  }
  return out.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'bad' ? -1 : 1));
}

// ── Sample work orders ─────────────────────────────────────────────────────

/** A realistic week of requests across the three properties. Names and problems are made up. */
export function seedWork(x: Ops): void {
  seedJobHistory(x.store.db);
  if (work(x).all().length) return;
  const at = (t: string): Ops => ({ ...x, now: () => t });
  const byName = (n: string) => x.ops.all().find((h) => h.name === n)!;
  const res = (n: string): Actor => ({ kind: 'resident', name: byName(n).name });
  const office: Actor = { kind: 'office', name: 'Ray Ortiz' };
  const tech = (id: string): Actor => ({ kind: 'tech', name: findUser(id)!.name, userId: id });
  const vend = (id: string): Actor => ({ kind: 'vendor', name: findUser(id)!.name, userId: id });
  const req = (t: string, who: string, r: Omit<NewRequest, 'householdId'>) => createRequest(at(t), { ...r, householdId: byName(who).id }, res(who));

  // Leak under the sink: assigned to the Oak Ridge tech, visit booked this afternoon.
  const sink = req('2026-12-15T08:12', 'Jordan Ellis', { category: 'plumbing', title: 'Kitchen sink leaking under the cabinet', description: 'Water drips from the pipe under the kitchen sink when it runs. I put a bowl under it.', enterOk: true, pets: 'One cat, friendly', photos: ['under-sink.jpg'] });
  assign(at('2026-12-15T09:00'), sink.id, 'tomas', office, { priority: 'urgent' });
  schedule(at('2026-12-15T09:05'), sink.id, '2026-12-16T13:00', 2, tech('tomas'));

  // No heat overnight at Maple Court: paged automatically, the tech is on site.
  const heat = req('2026-12-16T06:48', 'Taylor Nguyen', { category: 'heating_cooling', title: 'No heat', description: 'No heat since last night. The thermostat says heating but only cold air comes out. It is 58 inside.', enterOk: false, preferredTimes: 'Home all morning' });
  schedule(at('2026-12-16T06:55'), heat.id, '2026-12-16T07:30', 2, tech('quinn'));
  start(at('2026-12-16T07:42'), heat.id, tech('quinn'));
  note(at('2026-12-16T07:50'), heat.id, 'Igniter on the furnace is bad. I have one on the truck, should be warm in 30 minutes.', tech('quinn'), 'everyone');

  // Dishwasher: just reported, needs triage.
  req('2026-12-15T21:30', 'Pat Kim', { category: 'appliance', title: 'Dishwasher not draining', description: 'Standing water in the bottom of the dishwasher after every cycle.', enterOk: true, preferredTimes: 'Weekdays after 9' });

  // Running toilet: sent to the plumbing vendor, accepted, booked tomorrow.
  const toilet = req('2026-12-14T19:05', 'Casey Morgan', { category: 'plumbing', title: 'Toilet runs nonstop', description: 'The upstairs toilet keeps running and refilling every few minutes.', enterOk: true, pets: 'Dog, will be crated' });
  assign(at('2026-12-15T08:40'), toilet.id, 'acme', office);
  vendorAnswer(at('2026-12-15T10:15'), toilet.id, findUser('acme')!, true);
  schedule(at('2026-12-15T10:16'), toilet.id, '2026-12-17T09:00', 2, vend('acme'));

  // Bath fan: waiting on a part, and past its fix-by time.
  const fan = req('2026-12-09T17:20', 'Chris Romero', { category: 'electrical', title: 'Bathroom fan grinding', description: 'The bathroom fan makes a loud grinding noise and barely pulls air.', enterOk: true });
  assign(at('2026-12-10T08:30'), fan.id, 'quinn', office);
  schedule(at('2026-12-10T08:35'), fan.id, '2026-12-11T10:00', 2, tech('quinn'));
  start(at('2026-12-11T10:10'), fan.id, tech('quinn'));
  waitForParts(at('2026-12-11T10:40'), fan.id, 'Replacement fan motor ordered, due Dec 18', tech('quinn'));

  // Smoke detector: fixed yesterday, waiting for the resident to confirm.
  const smoke = req('2026-12-14T22:10', 'Sam Patel and Riley Chen', { category: 'electrical', title: 'Smoke detector chirping', description: 'Hallway smoke detector chirps every minute.', enterOk: true });
  assign(at('2026-12-15T08:05'), smoke.id, 'tomas', office);
  start(at('2026-12-15T11:20'), smoke.id, tech('tomas'));
  finish(at('2026-12-15T11:35'), smoke.id, 'Replaced the battery and tested every detector in the home.', tech('tomas'));

  // Garbage disposal last week: closed with a rating.
  const disp = req('2026-12-07T12:00', 'Jamie Ortiz and Drew Ortiz', { category: 'appliance', title: 'Garbage disposal jammed', description: 'Disposal hums but does not spin.', enterOk: true });
  assign(at('2026-12-07T13:00'), disp.id, 'quinn', office);
  schedule(at('2026-12-07T13:05'), disp.id, '2026-12-08T15:00', 2, tech('quinn'));
  start(at('2026-12-08T15:05'), disp.id, tech('quinn'));
  finish(at('2026-12-08T15:25'), disp.id, 'Cleared a jammed bottle cap and reset the motor.', tech('quinn'));
  residentConfirm(at('2026-12-08T19:40'), disp.id, byName('Jamie Ortiz and Drew Ortiz').id, true, 5, 'Fast and friendly, thank you!');

  // Water heater: vendor finished, invoice is over the limit and needs a manager's OK.
  const wh = req('2026-12-12T07:15', 'Avery Brooks', { category: 'plumbing', title: 'Only lukewarm water', description: 'Shower water never gets hot, only lukewarm, since yesterday.', enterOk: true });
  assign(at('2026-12-12T08:00'), wh.id, 'acme', office, { priority: 'urgent' });
  vendorAnswer(at('2026-12-12T08:20'), wh.id, findUser('acme')!, true);
  schedule(at('2026-12-12T08:21'), wh.id, '2026-12-13T08:00', 3, vend('acme'));
  start(at('2026-12-13T08:10'), wh.id, vend('acme'));
  finish(at('2026-12-13T10:30'), wh.id, 'Replaced the lower heating element and thermostat on the water heater. Tested at 120°F.', vend('acme'), 42000);

  // Heat pump noise at Pine Hollow: sent to the HVAC vendor, not accepted yet.
  const hp = req('2026-12-15T16:40', 'Pat Kim', { category: 'heating_cooling', title: 'Heat pump rattling loudly', description: 'The outdoor heat pump unit rattles loudly when it starts. Still heats.', enterOk: true });
  assign(at('2026-12-15T17:00'), hp.id, 'polar', office);

  // Make-ready: Oak 103 between residents, before Ben and Ana Carter move in.
  const mr = createRequest(at('2026-12-14T09:00'), { unitId: 'oakridge-export/unit/oak1-103', category: 'make_ready', title: 'Make-ready before Jan 1 move-in', description: 'Paint touch-ups, replace the bedroom blinds, deep clean, change the locks, test every appliance and smoke detector.', enterOk: true }, office);
  assign(at('2026-12-14T09:05'), mr.id, 'tomas', office);
  schedule(at('2026-12-14T09:10'), mr.id, '2026-12-18T08:00', 8, tech('tomas'));
}
