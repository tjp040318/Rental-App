// Unit turns: getting a home ready for the next resident. When the keys come back the
// turn opens by itself, with the usual make-ready steps plus one step for every bit of
// damage the move-out inspection found. The office sends steps to a technician or a
// vendor as work orders, and a step is done when its work order is fixed. Once every
// step is done or skipped, the office marks the home ready, which is queued back to the
// system that owns the unit.
//
// How long a turn takes is estimated the same way repairs are: rules first, then pulled
// toward how long your own past turns really took. AI (when a key is set) reads the turn
// and suggests steps the rules missed. It never changes the turn by itself.
import type { DatabaseSync } from 'node:sqlite';
import type { Ops, Todo } from './leasing.ts';
import { WorkflowError, unitInfo, fmtDate } from './leasing.ts';
import { addDays } from './rules.ts';
import type { Household } from './types.ts';
import { createRequest, assign, work } from './maintenance.ts';
import type { Actor, WoCategory, WorkOrder } from './maintenance.ts';
import { readNote, daysBetween } from './moveout.ts';
import { findUser } from '../auth/roles.ts';

export type Trade = 'check' | 'repair' | 'paint' | 'flooring' | 'clean' | 'locks' | 'appliance' | 'inspect';

/**
 * Each kind of step, the order it happens in (steps in the same phase can run on the same
 * days), and the kind of work order it becomes when it's sent to someone.
 */
export const TRADES: Record<Trade, { label: string; phase: number; category: WoCategory }> = {
  check: { label: 'Look again', phase: 0, category: 'other' },
  repair: { label: 'Repairs', phase: 1, category: 'other' },
  paint: { label: 'Paint', phase: 2, category: 'make_ready' },
  flooring: { label: 'Floors and carpet', phase: 3, category: 'make_ready' },
  clean: { label: 'Cleaning', phase: 4, category: 'make_ready' },
  locks: { label: 'Locks', phase: 5, category: 'doors_locks' },
  appliance: { label: 'Appliances and safety', phase: 5, category: 'appliance' },
  inspect: { label: 'Final walk', phase: 5, category: 'other' },
};
export const TRADE_KEYS = Object.keys(TRADES) as Trade[];

export interface TurnStep {
  key: string;
  label: string;
  trade: Trade;
  /** Where the step came from: the usual list, the move-out inspection, someone in the office, or an AI suggestion they added. */
  source: 'standard' | 'inspection' | 'added' | 'ai';
  room?: string;
  detail?: string;
  /** Working days the step usually takes, for the estimate. */
  days: number;
  woId?: string;
  doneAt?: string;
  doneBy?: string;
  skipped?: string;
}

export interface TurnAi { at: string; days?: number; note: string; suggestions: { label: string; trade: Trade; why: string; added?: boolean }[] }

export interface Turn {
  id: string;
  unitId: string;
  propertyId: string;
  fromHouseholdId?: string;
  fromName?: string;
  /** When the keys came back. The turn clock and the empty-home clock both start here. */
  startedAt: string;
  status: 'open' | 'ready';
  readyAt?: string;
  readyMarkedBy?: string;
  steps: TurnStep[];
  /** What the estimate said when the turn opened, kept to measure it against what happened. */
  openedEstimateDays: number;
  ai?: TurnAi;
  aiSkipped?: string;
  writeBackId?: number;
}
export interface TurnEvent { id: number; turnId: string; at: string; by: string; text: string }

const fail = (msg: string): never => { throw new WorkflowError(msg); };

// ── Storage ────────────────────────────────────────────────────────────────

export class TurnStore {
  db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS turn_events (id INTEGER PRIMARY KEY AUTOINCREMENT, turn_id TEXT NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS turn_times (turn_id TEXT PRIMARY KEY, unit_id TEXT NOT NULL, rule_days REAL NOT NULL, est_days REAL NOT NULL, ai_days REAL, actual_days INTEGER NOT NULL, at TEXT NOT NULL, sample INTEGER NOT NULL DEFAULT 0);
    `);
  }
  nextId(): string {
    const r = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM turns').get() as { n: number };
    return `t${r.n}`;
  }
  save(t: Turn): void {
    this.db.prepare('INSERT INTO turns (id, seq, data) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(t.id, Number(t.id.slice(1)), JSON.stringify(t));
  }
  get(id: string): Turn | undefined {
    const r = this.db.prepare('SELECT data FROM turns WHERE id = ?').get(id) as { data: string } | undefined;
    return r ? JSON.parse(r.data) : undefined;
  }
  all(): Turn[] {
    return (this.db.prepare('SELECT data FROM turns ORDER BY seq').all() as { data: string }[]).map((r) => JSON.parse(r.data));
  }
  log(turnId: string, at: string, by: string, text: string): void {
    this.db.prepare('INSERT INTO turn_events (turn_id, at, by, text) VALUES (?,?,?,?)').run(turnId, at, by, text);
  }
  events(turnId: string): TurnEvent[] {
    return (this.db.prepare('SELECT * FROM turn_events WHERE turn_id = ? ORDER BY at, id').all(turnId) as Record<string, never>[])
      .map((r) => ({ id: r.id, turnId: r.turn_id, at: r.at, by: r.by, text: r.text }));
  }
  record(h: TurnTime): void {
    this.db.prepare('INSERT INTO turn_times (turn_id, unit_id, rule_days, est_days, ai_days, actual_days, at, sample) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(turn_id) DO UPDATE SET actual_days = excluded.actual_days, at = excluded.at')
      .run(h.turnId, h.unitId, h.ruleDays, h.estDays, h.aiDays ?? null, h.actualDays, h.at, h.sample ? 1 : 0);
  }
  history(): TurnTime[] {
    return (this.db.prepare('SELECT * FROM turn_times ORDER BY at').all() as Record<string, never>[]).map((r) => ({
      turnId: r.turn_id, unitId: r.unit_id, ruleDays: r.rule_days, estDays: r.est_days, aiDays: r.ai_days ?? undefined, actualDays: r.actual_days, at: r.at, sample: r.sample === 1,
    }));
  }
}
export interface TurnTime { turnId: string; unitId: string; ruleDays: number; estDays: number; aiDays?: number; actualDays: number; at: string; sample: boolean }

const stores = new WeakMap<object, TurnStore>();
export function turns(x: Ops): TurnStore {
  let s = stores.get(x.store.db);
  if (!s) { s = new TurnStore(x.store.db); stores.set(x.store.db, s); }
  return s;
}

const load = (x: Ops, id: string) => turns(x).get(id) ?? fail('That turn isn\'t on file.');
function put(x: Ops, t: Turn, by: string, text: string): Turn { turns(x).save(t); turns(x).log(t.id, x.now(), by, text); return t; }
const step = (t: Turn, key: string) => t.steps.find((s) => s.key === key) ?? fail('That step isn\'t on this turn.');
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const openTurnFor = (x: Ops, unitId: string | undefined) => unitId ? turns(x).all().find((t) => t.unitId === unitId && t.status === 'open') : undefined;
export const turnOfWork = (x: Ops, w: WorkOrder) => w.turnId ? turns(x).get(w.turnId) : undefined;

// ── The steps ──────────────────────────────────────────────────────────────

/** What every turn needs, whatever the inspection found. A starting list each company edits. */
export const STANDARD_STEPS: Omit<TurnStep, 'source'>[] = [
  { key: 'paint', label: 'Paint touch-up', trade: 'paint', days: 1 },
  { key: 'floors', label: 'Clean carpets and floors', trade: 'flooring', days: 1 },
  { key: 'clean', label: 'Deep clean, kitchen and baths first', trade: 'clean', days: 1 },
  { key: 'locks', label: 'Change the locks', trade: 'locks', days: 0.5 },
  { key: 'systems', label: 'Test appliances, smoke and CO alarms, change the air filter', trade: 'appliance', days: 0.5 },
  { key: 'final', label: 'Final walk and photos', trade: 'inspect', days: 0.5 },
];

/** How each kind of damage on the move-out inspection turns into a step. */
const DAMAGE_STEP: Record<string, { trade: Trade; label: (room: string) => string; days: number }> = {
  drywall: { trade: 'repair', label: (r) => `Patch the wall: ${r}`, days: 1 },
  carpet: { trade: 'flooring', label: (r) => `Replace carpet: ${r}`, days: 2 },
  paint: { trade: 'paint', label: (r) => `Repaint: ${r}`, days: 2 },
  blinds: { trade: 'repair', label: (r) => `Replace blinds: ${r}`, days: 0.5 },
  appliance: { trade: 'appliance', label: (r) => `Repair the appliance: ${r}`, days: 1 },
  door: { trade: 'repair', label: (r) => `Repair the door: ${r}`, days: 1 },
  clean: { trade: 'clean', label: (r) => `Trash out and heavy cleaning: ${r}`, days: 1 },
  keys: { trade: 'locks', label: () => 'Rekey: keys or fobs not returned', days: 0.5 },
  alarm: { trade: 'appliance', label: (r) => `Replace the smoke alarm: ${r}`, days: 0.5 },
};

/** One step for every room the inspection marked as damaged, and one to look again where it was unclear. */
export function inspectionSteps(h: Household): TurnStep[] {
  const rooms = h.moveOut?.inspection?.rooms ?? [];
  const out: TurnStep[] = [];
  for (const r of rooms) {
    const read = readNote(r.moveOut);
    if (read.reading === 'unclear') {
      out.push({ key: `check-${slug(r.room)}`, label: `Look again: ${r.room}`, trade: 'check', source: 'inspection', room: r.room, detail: r.moveOut, days: 0 });
      continue;
    }
    if (!read.guide) continue;
    if (r.moveIn && readNote(r.moveIn).guide?.key === read.guide.key) continue; // already like that at move-in; still worth fixing, but it was on the last turn too
    const d = DAMAGE_STEP[read.guide.key];
    if (!d) continue;
    out.push({ key: `fix-${slug(r.room)}-${read.guide.key}`, label: d.label(r.room), trade: d.trade, source: 'inspection', room: r.room, detail: r.moveOut, days: d.days });
  }
  return out;
}

/** Whether a step is finished: ticked, skipped, or its work order is fixed. */
export function stepState(x: Ops, s: TurnStep): { state: 'done' | 'skipped' | 'sent' | 'todo'; wo?: WorkOrder } {
  if (s.skipped) return { state: 'skipped' };
  if (s.doneAt) return { state: 'done' };
  const wo = s.woId ? work(x).get(s.woId) : undefined;
  if (wo && (wo.status === 'done' || wo.status === 'closed')) return { state: 'done', wo };
  if (wo && wo.status !== 'canceled') return { state: 'sent', wo };
  return { state: 'todo', wo };
}
const finished = (x: Ops, s: TurnStep) => ['done', 'skipped'].includes(stepState(x, s).state);

// ── How long it takes ──────────────────────────────────────────────────────

/** How strongly the rules count, in turns. After about this many real turns, your history outweighs them. */
const PRIOR_WEIGHT = 3;

export interface TurnEstimate {
  /** Working days the rules give for these steps. */
  ruleDays: number;
  /** Days, after learning from your past turns. */
  days: number;
  /** Your past turns took this many times the rules' days. */
  factor: number;
  basedOn: number;
  confidence: 'low' | 'medium' | 'high';
  source: 'rules' | 'history';
}

/** Steps in the same phase can share days; the phases run one after another. */
export function ruleDays(steps: Pick<TurnStep, 'trade' | 'days'>[]): number {
  const phases = new Map<number, number>();
  for (const s of steps) { const p = TRADES[s.trade].phase; phases.set(p, Math.max(phases.get(p) ?? 0, s.days)); }
  return [...phases.values()].reduce((a, b) => a + b, 0);
}

/** How much longer (or shorter) your turns really run than the rules say. */
export function turnFactor(x: Ops): { factor: number; basedOn: number } {
  const past = turns(x).history().filter((h) => h.ruleDays > 0);
  const n = past.length;
  if (!n) return { factor: 1, basedOn: 0 };
  const mean = past.reduce((s, h) => s + h.actualDays / h.ruleDays, 0) / n;
  return { factor: (PRIOR_WEIGHT * 1 + n * mean) / (PRIOR_WEIGHT + n), basedOn: n };
}

export function turnEstimate(x: Ops, steps: Pick<TurnStep, 'trade' | 'days'>[]): TurnEstimate {
  const rule = ruleDays(steps);
  const { factor, basedOn } = turnFactor(x);
  const days = rule <= 0 ? 0 : Math.max(1, Math.ceil(rule * factor - 0.05));
  return { ruleDays: rule, days, factor, basedOn, confidence: basedOn >= 8 ? 'high' : basedOn >= 3 ? 'medium' : 'low', source: basedOn ? 'history' : 'rules' };
}

/** The next household moving into this home, and the day they move in. */
export function nextMoveIn(x: Ops, unitId: string, after: string): { h: Household; date: string } | undefined {
  return x.ops.all()
    .filter((h) => h.unitId === unitId && ['approved', 'lease_sent', 'moving_in'].includes(h.stage))
    .map((h) => ({ h, date: h.lease?.startDate ?? h.desiredMoveIn ?? '' }))
    .filter((r) => r.date && r.date >= after)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
}

/** Monthly rent for the home: the market rent, or failing that what the last resident paid. */
function monthlyRent(x: Ops, t: Pick<Turn, 'unitId' | 'fromHouseholdId'>): number {
  const info = unitInfo(x, t.unitId);
  if (info?.rentCents) return info.rentCents;
  const h = t.fromHouseholdId ? x.ops.get(t.fromHouseholdId) : undefined;
  return h?.lease?.rentCents ?? h?.renewal?.currentRentCents ?? 0;
}

export interface TurnView {
  t: Turn;
  label: string;
  done: number;
  total: number;
  left: TurnStep[];
  notSent: TurnStep[];
  estimate: TurnEstimate;
  /** When the remaining steps should be done, from today. */
  projected: string;
  next?: { h: Household; date: string };
  /** The day before the next move-in. */
  readyBy?: string;
  atRisk: boolean;
  /** Days short when it's at risk, days to spare otherwise. */
  slack?: number;
  daysEmpty: number;
  lostCents: number;
  canMarkReady: boolean;
}

export function viewTurn(x: Ops, t: Turn): TurnView {
  const left = t.steps.filter((s) => !finished(x, s));
  const est = turnEstimate(x, left);
  const startDay = t.startedAt.slice(0, 10);
  const from = x.today > startDay ? x.today : startDay;
  const projected = t.status === 'ready' ? t.readyAt!.slice(0, 10) : addDays(from, est.days);
  const next = nextMoveIn(x, t.unitId, startDay);
  const readyBy = next ? addDays(next.date, -1) : undefined;
  const slack = readyBy ? daysBetween(projected, readyBy) : undefined;
  const until = next && next.date < x.today ? next.date : x.today;
  const daysEmpty = Math.max(0, daysBetween(startDay, until));
  return {
    t, label: unitInfo(x, t.unitId)?.label ?? t.unitId, done: t.steps.length - left.length, total: t.steps.length, left,
    notSent: left.filter((s) => stepState(x, s).state === 'todo' && s.trade !== 'check'),
    estimate: est, projected, next, readyBy, atRisk: t.status === 'open' && slack !== undefined && slack < 0, slack,
    daysEmpty, lostCents: Math.round((daysEmpty * monthlyRent(x, t)) / 30), canMarkReady: t.status === 'open' && left.length === 0,
  };
}

/** Homes where someone is moving out soon: no turn yet, but the gap to the next move-in is already known. */
export interface ComingTurn { h: Household; unitId: string; label: string; moveOut: string; next?: { h: Household; date: string }; gapDays?: number; estimate: TurnEstimate; atRisk: boolean }
export function comingTurns(x: Ops, within = 60): ComingTurn[] {
  return x.ops.all()
    .filter((h) => h.moveOut?.status === 'planned' && h.unitId && daysBetween(x.today, h.moveOut.moveOutDate) <= within && !openTurnFor(x, h.unitId))
    .map((h) => {
      const moveOut = h.moveOut!.moveOutDate;
      const next = nextMoveIn(x, h.unitId!, moveOut);
      const estimate = turnEstimate(x, STANDARD_STEPS);
      const gapDays = next ? daysBetween(moveOut, next.date) - 1 : undefined;
      return { h, unitId: h.unitId!, label: unitInfo(x, h.unitId)?.label ?? h.unitId!, moveOut, next, gapDays, estimate, atRisk: gapDays !== undefined && gapDays < estimate.days };
    })
    .sort((a, b) => a.moveOut.localeCompare(b.moveOut));
}

// ── Steps the office takes ─────────────────────────────────────────────────

/** Open a turn when the keys come back. Called from the move-out; does nothing if one is already open. */
export function openTurn(x: Ops, h: Household, by: string): Turn | undefined {
  if (!h.unitId || openTurnFor(x, h.unitId)) return undefined;
  const info = unitInfo(x, h.unitId);
  if (!info) return undefined;
  const steps: TurnStep[] = [...inspectionSteps(h), ...STANDARD_STEPS.map((s) => ({ ...s, source: 'standard' as const }))];
  const t: Turn = {
    id: turns(x).nextId(), unitId: h.unitId, propertyId: info.property.id, fromHouseholdId: h.id, fromName: h.name, startedAt: x.now(), status: 'open',
    steps, openedEstimateDays: turnEstimate(x, steps).days,
  };
  const v = viewTurn(x, t);
  const fixes = steps.filter((s) => s.source === 'inspection').length;
  put(x, t, by, `Turn opened when the keys came back from ${h.name}. ${steps.length} steps${fixes ? `, ${fixes} from the move-out inspection` : ''}. About ${t.openedEstimateDays} days${v.next ? `; ${v.next.h.name} moves in ${fmtDate(v.next.date)}` : '; nobody is moving in yet'}`);
  if (x.ai?.available) void planTurnWithAi(x, t.id).catch(() => undefined);
  return t;
}

/** The inspection changed after the turn opened: refresh the steps it suggested, keeping anything already sent or done. */
export function syncInspection(x: Ops, h: Household, by: string): Turn | undefined {
  const t = openTurnFor(x, h.unitId);
  if (!t || t.fromHouseholdId !== h.id) return undefined;
  const keep = t.steps.filter((s) => s.source !== 'inspection' || s.woId || s.doneAt || s.skipped);
  const fresh = inspectionSteps(h).filter((s) => !keep.some((k) => k.key === s.key));
  t.steps = [...fresh, ...keep];
  return put(x, t, by, `Inspection updated: ${fresh.length ? `${fresh.length} step${fresh.length > 1 ? 's' : ''} from it now on the turn` : 'no new repair steps'}`);
}

/** Send one or more steps to a technician or vendor as a single work order. */
export function sendSteps(x: Ops, id: string, keys: string[], assigneeId: string, by: Actor): WorkOrder {
  const t = load(x, id);
  if (t.status !== 'open') fail('This home is already marked ready.');
  const picked = [...new Set(keys)].map((k) => step(t, k));
  if (!picked.length) fail('Pick at least one step to send.');
  for (const s of picked) {
    const st = stepState(x, s);
    if (st.state === 'sent') fail(`"${s.label}" is already with ${st.wo!.assignee?.name ?? 'someone'} as ${st.wo!.id.toUpperCase()}.`);
    if (st.state !== 'todo') fail(`"${s.label}" is already done.`);
  }
  const who = findUser(assigneeId) ?? fail('Pick who does it.');
  if (who.role !== 'technician' && who.role !== 'vendor') fail('Send turn work to a technician or a vendor.');
  if (who.role === 'technician' && who.properties !== 'all' && !who.properties.includes(t.propertyId)) fail(`${who.name} doesn't work at this property.`);
  const v = viewTurn(x, t);
  const category = picked.length === 1 ? TRADES[picked[0].trade].category : 'make_ready';
  const title = (picked.length === 1 ? `Turn: ${picked[0].label}` : `Turn: ${picked.map((s) => s.label.split(':')[0]).join(', ')}`).slice(0, 80);
  const description = [
    ...picked.map((s) => `- ${s.label}${s.detail ? ` (inspection: ${s.detail})` : ''}`),
    `The home is empty between residents.${v.readyBy ? ` It needs to be ready by ${fmtDate(v.readyBy)}; ${v.next!.h.name} moves in ${fmtDate(v.next!.date)}.` : ''}`,
  ].join('\n');
  const w = createRequest(x, { unitId: t.unitId, category, title, description, enterOk: true, priority: v.atRisk ? 'urgent' : 'normal' }, by);
  w.turnId = t.id;
  work(x).save(w);
  assign(x, w.id, who.id, by);
  for (const s of picked) s.woId = w.id;
  put(x, t, by.name, `Sent to ${who.name} as ${w.id.toUpperCase()}: ${picked.map((s) => s.label).join('; ')}`);
  return work(x).get(w.id)!;
}

/** Link a work order that already exists (made from the Maintenance page) to steps on the turn. */
export function linkWork(x: Ops, id: string, keys: string[], woId: string, by: string): Turn {
  const t = load(x, id);
  const w = work(x).get(woId) ?? fail('That work order isn\'t on file.');
  if (w.unitId !== t.unitId) fail('That work order is for another home.');
  for (const k of keys) { const s = step(t, k); if (stepState(x, s).state === 'todo') s.woId = w.id; }
  w.turnId = t.id;
  work(x).save(w);
  return put(x, t, by, `Linked ${w.id.toUpperCase()} (${w.title}) to ${keys.length} step${keys.length > 1 ? 's' : ''}`);
}

/** The office ticks a step it handled another way, like a cleaning crew it pays directly. */
export function tickStep(x: Ops, id: string, key: string, by: string): Turn {
  const t = load(x, id);
  const s = step(t, key);
  const st = stepState(x, s);
  if (st.state === 'sent') fail(`This step is with ${st.wo!.assignee?.name ?? 'someone'} as ${st.wo!.id.toUpperCase()}. It's done when that work order is marked fixed.`);
  if (st.state !== 'todo') fail('That step is already done.');
  s.doneAt = x.now();
  s.doneBy = by;
  return put(x, t, by, `Done: ${s.label}`);
}

export function skipStep(x: Ops, id: string, key: string, reason: string, by: string): Turn {
  const t = load(x, id);
  const s = step(t, key);
  if (stepState(x, s).state === 'sent') fail('That step is sent as a work order. Cancel the work order first.');
  if (!reason.trim()) fail('Say why it isn\'t needed, so the next person knows.');
  s.skipped = reason.trim().slice(0, 160);
  return put(x, t, by, `Skipped: ${s.label} (${s.skipped})`);
}

export function reopenStep(x: Ops, id: string, key: string, by: string): Turn {
  const t = load(x, id);
  if (t.status !== 'open') fail('This home is already marked ready.');
  const s = step(t, key);
  if (!s.doneAt && !s.skipped) fail('That step is still open.');
  s.doneAt = undefined; s.doneBy = undefined; s.skipped = undefined;
  return put(x, t, by, `Reopened: ${s.label}`);
}

export function addStep(x: Ops, id: string, trade: Trade, label: string, by: string, source: TurnStep['source'] = 'added'): Turn {
  const t = load(x, id);
  if (t.status !== 'open') fail('This home is already marked ready.');
  if (!TRADES[trade]) fail('Pick what kind of work it is.');
  const text = label.trim().slice(0, 100);
  if (text.length < 3) fail('Say what needs doing.');
  const base = `${source}-${slug(text).slice(0, 30) || 'step'}`;
  let key = base, n = 2;
  while (t.steps.some((s) => s.key === key)) key = `${base}-${n++}`;
  t.steps.push({ key, label: text, trade, source, days: trade === 'check' ? 0 : trade === 'flooring' || trade === 'paint' ? 1 : 0.5 });
  return put(x, t, by, `Added a step: ${text}`);
}

/** Add one of the AI's suggested steps. Nothing the AI suggests is on the turn until someone adds it. */
export function addAiStep(x: Ops, id: string, index: number, by: string): Turn {
  const t = load(x, id);
  const s = t.ai?.suggestions[index] ?? fail('That suggestion isn\'t on file.');
  if (s.added) fail('Already added.');
  addStep(x, id, s.trade, s.label, by, 'ai');
  const t2 = load(x, id);
  t2.ai!.suggestions[index].added = true;
  turns(x).save(t2);
  return t2;
}

/** Every step is done or skipped: the home is ready for the next resident. */
export function markReady(x: Ops, id: string, by: string): Turn {
  const t = load(x, id);
  if (t.status !== 'open') fail('This home is already marked ready.');
  const v = viewTurn(x, t);
  if (v.left.length) fail(`${v.left.length} step${v.left.length > 1 ? 's are' : ' is'} still open: ${v.left.map((s) => s.label).slice(0, 3).join('; ')}${v.left.length > 3 ? '…' : ''}. Finish or skip ${v.left.length > 1 ? 'them' : 'it'} first.`);
  t.status = 'ready';
  t.readyAt = x.now();
  t.readyMarkedBy = by;
  const actualDays = Math.max(1, daysBetween(t.startedAt, t.readyAt));
  turns(x).record({ turnId: t.id, unitId: t.unitId, ruleDays: ruleDays(t.steps.filter((s) => !s.skipped)), estDays: t.openedEstimateDays, aiDays: t.ai?.days, actualDays, at: t.readyAt, sample: false });
  const info = unitInfo(x, t.unitId);
  if (info) {
    t.writeBackId = x.store.enqueueWrite(info.connectorId, {
      op: 'unit_ready',
      target: { propertyId: info.property.id, unitId: info.unit.id, unitExternalId: info.unit.source.externalId },
      payload: { readyDate: t.readyAt.slice(0, 10), turnDays: actualDays, steps: t.steps.filter((s) => !s.skipped).map((s) => s.label) },
    }, x.now());
  }
  return put(x, t, by, `Marked ready after ${actualDays} day${actualDays > 1 ? 's' : ''} (estimate was ${t.openedEstimateDays})${v.next ? `. ${v.next.h.name} moves in ${fmtDate(v.next.date)}` : ''}${info ? `. Sent to ${info.system}` : ''}`);
}

// ── To-dos for Today and the morning summary ───────────────────────────────

export function turnTodos(x: Ops, list: Turn[]): Todo[] {
  const out: Todo[] = [];
  for (const t of list.filter((t) => t.status === 'open')) {
    const v = viewTurn(x, t);
    const href = `/turns/${t.id}`;
    if (v.canMarkReady) out.push({ title: `${v.label} is ready to mark ready`, detail: 'Every step is done', urgency: 'today', href, who: 'staff' });
    else if (v.atRisk) out.push({ title: `${v.label} won't be ready for ${v.next!.h.name}`, detail: `Moves in ${fmtDate(v.next!.date)}; ${v.left.length} steps left, about ${v.estimate.days} days`, urgency: 'now', href, who: 'staff' });
    else if (v.notSent.length) out.push({ title: `Send the turn work for ${v.label}`, detail: `${v.notSent.length} step${v.notSent.length > 1 ? 's' : ''} not sent to anyone yet${v.readyBy ? `; needs to be ready by ${fmtDate(v.readyBy)}` : ''}`, urgency: v.readyBy && daysBetween(x.today, v.readyBy) <= 14 ? 'today' : 'soon', href, who: 'staff' });
  }
  return out;
}

/** Average days from keys back to ready, over the last turns (sample history included). */
export function averageTurnDays(x: Ops, last = 12): number | undefined {
  const h = turns(x).history().slice(-last);
  return h.length ? h.reduce((s, r) => s + r.actualDays, 0) / h.length : undefined;
}

// ── AI: a second look at the plan ──────────────────────────────────────────

export const TURN_AI_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['days', 'note', 'missing'],
  properties: {
    days: { type: 'integer', description: 'Working days you expect the whole turn to take' },
    note: { type: 'string', description: 'One sentence for the maintenance supervisor' },
    missing: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['label', 'trade', 'why'], properties: {
      label: { type: 'string', description: 'The step, in a few words' }, trade: { type: 'string', enum: TRADE_KEYS }, why: { type: 'string', description: 'One short sentence' },
    } } },
  },
} as const;

const AI_SYSTEM = `You help an apartment maintenance supervisor plan a unit turn: getting an empty home ready for the next resident. Given the steps already planned, the move-out inspection notes and the home, suggest only steps that are clearly missing (at most 4), and estimate the working days the whole turn will take. Don't repeat steps already planned. You never change the plan; the supervisor decides.`;

/** Ask the AI to read the turn. Its suggestions wait in gold until someone adds them. */
export async function planTurnWithAi(x: Ops, id: string): Promise<void> {
  const ai = x.ai;
  const t0 = turns(x).get(id);
  if (!ai?.available || !t0) return;
  const h = t0.fromHouseholdId ? x.ops.get(t0.fromHouseholdId) : undefined;
  const info = unitInfo(x, t0.unitId);
  const v = viewTurn(x, t0);
  const text = [
    `Home: ${info?.label ?? t0.unitId}${info ? `, ${info.unit.beds ?? '?'} bed, ${info.unit.baths ?? '?'} bath${info.unit.sqft ? `, ${info.unit.sqft} sq ft` : ''}` : ''}`,
    `Planned steps:\n${t0.steps.map((s) => `- ${s.label} (${TRADES[s.trade].label})`).join('\n')}`,
    `Move-out inspection:\n${(h?.moveOut?.inspection?.rooms ?? []).map((r) => `- ${r.room}: ${r.moveOut}${r.moveIn ? ` (at move-in: ${r.moveIn})` : ''}`).join('\n') || 'none on file'}`,
    v.readyBy ? `Next resident moves in ${v.next!.date}.` : 'Nobody is moving in yet.',
  ].join('\n\n');
  const res = await ai.json({ system: AI_SYSTEM, text, schema: TURN_AI_SCHEMA as unknown as Record<string, unknown>, maxTokens: 600 });
  const t = turns(x).get(id);
  if (!t) return;
  const j = res.ok ? res.json as { days?: unknown; note?: unknown; missing?: { label?: unknown; trade?: unknown; why?: unknown }[] } : undefined;
  if (!j || typeof j.note !== 'string' || !Array.isArray(j.missing)) {
    t.aiSkipped = res.ok ? 'The AI answer didn\'t make sense, so it was ignored.' : res.reason;
    turns(x).save(t);
    return;
  }
  const have = new Set(t.steps.map((s) => s.label.toLowerCase()));
  const suggestions = j.missing
    .filter((m) => typeof m.label === 'string' && TRADE_KEYS.includes(m.trade as Trade) && !have.has(String(m.label).toLowerCase()))
    .slice(0, 4)
    .map((m) => ({ label: String(m.label).slice(0, 100), trade: m.trade as Trade, why: String(m.why ?? '').slice(0, 160) }));
  const days = typeof j.days === 'number' && j.days > 0 && j.days < 120 ? Math.round(j.days) : undefined;
  t.ai = { at: x.now(), days, note: j.note.slice(0, 300), suggestions };
  t.aiSkipped = undefined;
  put(x, t, 'AI', `AI read the turn${suggestions.length ? `: ${suggestions.length} step${suggestions.length > 1 ? 's' : ''} to consider` : ': nothing missing'}${days ? `, about ${days} days` : ''}`);
}

// ── Sample data ─────────────────────────────────────────────────────────────

/** Twelve finished turns from the fall, so the estimate has something to learn from. They ran longer than the rules say. */
export function seedTurnHistory(x: Ops): void {
  const s = turns(x);
  if (s.history().length) return;
  const plan: [number, number][] = [[4, 6], [4, 5], [6, 8], [4, 5], [5, 7], [4, 6], [7, 10], [4, 5], [5, 6], [4, 6], [6, 8], [4, 5]];
  plan.forEach(([rule, actual], i) => {
    const date = addDays('2026-08-15', i * 7);
    s.record({ turnId: `sample-turn-${i + 1}`, unitId: 'sample', ruleDays: rule, estDays: rule, actualDays: actual, at: `${date}T16:00`, sample: true });
  });
}

/**
 * Sample turns: Elena Ruiz's old home at Oak Ridge (open, linked to the make-ready job
 * already booked, with repairs from her inspection still to send) and Owen Fischer's old
 * home at Maple Court (ready in November, before Sofia moves in).
 */
export function seedTurns(x: Ops): void {
  seedTurnHistory(x);
  const all = x.ops.all();
  const at = (t: string): Ops => ({ ...x, now: () => t, today: t.slice(0, 10) });
  const office = 'Ray Ortiz';
  const elena = all.find((h) => h.name === 'Elena Ruiz' && h.moveOut?.keysBackAt);
  if (elena) {
    const t = openTurnFor(x, elena.unitId) ?? openTurn(at(elena.moveOut!.keysBackAt!), elena, elena.moveOut!.keysBy ?? office);
    const mr = work(x).all().find((w) => w.unitId === elena.unitId && w.category === 'make_ready' && !w.turnId);
    if (t && mr) linkWork(at('2026-12-14T09:06'), t.id, ['paint', 'clean', 'locks', 'systems'], mr.id, office);
    if (t) skipStep(at('2026-12-14T09:07'), t.id, 'floors', 'The back bedroom carpet is being replaced; the rest is hard floor', office);
  }
  const owen = all.find((h) => h.name === 'Owen Fischer' && h.moveOut?.keysBackAt);
  if (owen) {
    const t = openTurnFor(x, owen.unitId) ?? openTurn(at(owen.moveOut!.keysBackAt!), owen, owen.moveOut!.keysBy ?? office);
    if (t && t.status === 'open') {
      const days = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-05', '2026-11-06', '2026-11-06'];
      t.steps.forEach((s, i) => tickStep(at(`${days[Math.min(i, days.length - 1)]}T15:00`), t.id, s.key, office));
      markReady(at('2026-11-06T16:30'), t.id, office);
    }
  }
}

