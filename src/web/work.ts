// Maintenance pages: the office board, a technician's day, a vendor's jobs, one work
// order, and the resident's side (report a problem, follow it, say it's fixed).
// What each person sees and can do comes from their role and from who the job is assigned to.
import type { WebContext } from './context.ts';
import { can, userOf, seesProp } from './context.ts';
import { esc, card, chip, stat, table, form, button, field, input, select, stepper } from './ui.ts';
import { WorkflowError, unitInfo, money, fmtWhen, fmtDate } from '../ops/leasing.ts';
import type { Household } from '../ops/types.ts';
import type { Unit } from '../model.ts';
import { role } from '../auth/roles.ts';
import {
  work, BOARD, OPEN, STATUS_LABEL, CATEGORY_LABEL, PRIORITY_LABEL, FIX_TARGET_DAYS, DEFAULT_LIMIT_CENTS, alerts, isOverdue, fmtWindow,
  technicians, vendors, visibleTo, safetySteps, createRequest, assign, vendorAnswer, schedule, start, waitForParts, finish, approveInvoice,
  residentConfirm, close, cancel, note, addDaysAt, minutesOnJob,
} from '../ops/maintenance.ts';
import { fmtMinutes, shortMinutes, accuracy } from '../ops/estimates.ts';
import type { WorkOrder, WoCategory, WoPriority, Actor, Audience } from '../ops/maintenance.ts';
import { toCents } from '../model.ts';
import { turnLine } from './turns.ts';
import { billFields, linesFrom, invoiceRow, correctForm, vendorInvoices, sentMessage, flagWords } from './invoices.ts';
import { invoiceFor, submitInvoice, approve as approveBill, flags as billFlags } from '../ops/invoices.ts';

// ── Who sees what ──────────────────────────────────────────────────────────

const isAssignee = (c: WebContext, w: WorkOrder) => w.assignee?.userId === userOf(c).id;
const isOffice = (c: WebContext, w: WorkOrder) => can(c, 'maintenance.all') && seesProp(c, w.propertyId);

/** Office staff see every job at their properties; a technician or vendor sees only jobs assigned to them. */
export function seesWork(c: WebContext, w: WorkOrder): boolean {
  if ((can(c, 'maintenance.all') || can(c, 'maintenance.request')) && seesProp(c, w.propertyId)) return true;
  return (can(c, 'maintenance.assigned') || can(c, 'vendor.jobs')) && isAssignee(c, w);
}
export const workList = (c: WebContext) => work(c.x).all().filter((w) => seesWork(c, w));
export const workAlerts = (c: WebContext) => can(c, 'maintenance.all') ? alerts(c.x, workList(c)) : [];

export function actor(c: WebContext): Actor {
  const u = userOf(c);
  const kind = u.role === 'technician' ? 'tech' : u.role === 'vendor' ? 'vendor' : 'office';
  return { kind, name: u.name, userId: u.id };
}

// ── Small pieces ───────────────────────────────────────────────────────────

const PRIORITY_TONE = { emergency: 'bad', urgent: 'warn', normal: 'gray' } as const;
const statusChip = (w: WorkOrder) => chip(STATUS_LABEL[w.status], w.status === 'closed' ? 'good' : w.status === 'canceled' ? 'gray' : w.status === 'done' ? 'good' : w.status === 'waiting_parts' ? 'warn' : 'teal');
const priorityChip = (w: WorkOrder) => chip(PRIORITY_LABEL[w.priority], PRIORITY_TONE[w.priority]);
const where = (c: WebContext, w: WorkOrder) => unitInfo(c.x, w.unitId)?.label ?? '';
const stars = (n: number) => `<span aria-label="${n} of 5 stars" style="color:var(--accent);letter-spacing:1px">${'★'.repeat(n)}<span class="dim">${'★'.repeat(5 - n)}</span></span>`;
const textarea = (name: string, placeholder = '', rows = 3) => `<textarea class="input" name="${name}" rows="${rows}" placeholder="${esc(placeholder)}"></textarea>`;
const categoryOptions = (withMakeReady: boolean): [string, string][] =>
  (Object.keys(CATEGORY_LABEL) as WoCategory[]).filter((k) => withMakeReady || k !== 'make_ready').map((k) => [k, CATEGORY_LABEL[k]]);

function rowLink(c: WebContext, w: WorkOrder, extra = ''): string {
  const when = w.window && ['scheduled', 'assigned'].includes(w.status) ? fmtWindow(w.window) : '';
  return `<a class="todo" href="/work/${w.id}">${priorityChip(w)}<div><div class="t">${esc(w.title)}</div><div class="d">${esc([where(c, w), when, extra].filter(Boolean).join(' · '))}</div></div><span class="go">${statusChip(w)}</span></a>`;
}
const list = (c: WebContext, ws: WorkOrder[], empty: string, extra?: (w: WorkOrder) => string) =>
  ws.length ? `<div class="list">${ws.map((w) => rowLink(c, w, extra?.(w))).join('')}</div>` : `<p class="empty">${esc(empty)}</p>`;
const byWindow = (a: WorkOrder, b: WorkOrder) => (a.window?.start ?? '9').localeCompare(b.window?.start ?? '9');
const estChip = (w: WorkOrder) => w.estimate ? `<span class="aichip" title="Estimated time on the job">~${esc(shortMinutes(w.estimate.minutes))}</span>` : '';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The gold estimate card: how long, who, what parts, and where the number came from. */
function estimateCard(c: WebContext, w: WorkOrder, office: boolean): string {
  const e = w.estimate;
  if (!e) return '';
  const ai = c.x.ai;
  const learned = e.basedOn ? `Learned from ${plural(e.basedOn, 'finished job')} like this one here` : 'Built-in starting point. It learns from every finished job';
  const aiLine = e.source === 'ai' ? `AI read the request${e.aiFactor ? `, then adjusted ×${e.aiFactor} for how it has done on your jobs` : ''}${e.aiNote ? `: ${e.aiNote}` : ''}`
    : ai?.available ? (e.aiSkipped ? `AI didn't help on this one: ${e.aiSkipped}` : 'AI is reading the request. Refresh in a moment.')
    : 'AI is off, so this uses built-in rules and your own job history.';
  const done = w.actualMinutes ? `<dt>Took</dt><dd>${esc(fmtMinutes(w.actualMinutes))} ${chip(Math.abs(w.actualMinutes - e.minutes) <= e.minutes * 0.25 ? 'Close to the estimate' : w.actualMinutes > e.minutes ? 'Longer than estimated' : 'Quicker than estimated', Math.abs(w.actualMinutes - e.minutes) <= e.minutes * 0.25 ? 'good' : 'gray')}</dd>`
    : w.clock?.since || w.clock?.minutes ? `<dt>On the job</dt><dd>${esc(fmtMinutes(minutesOnJob(c.x, w)))} so far${w.clock?.since ? '' : ' (paused)'}</dd>` : '';
  return `<section class="est"><div class="bhead"><span class="spark">✦</span><strong>Estimate</strong><span class="bnote">${esc(e.confidence === 'high' ? 'High confidence' : e.confidence === 'medium' ? 'Medium confidence' : 'Rough until more jobs finish')}</span></div>
    <div class="big">About ${esc(fmtMinutes(e.minutes))}</div><div class="rng">Usually ${esc(fmtMinutes(e.low))} to ${esc(fmtMinutes(e.high))} on site · ${esc(e.label)}</div>
    <dl class="kv">${office ? `<dt>Best fit</dt><dd>${e.who === 'vendor' ? 'An outside vendor' : 'Your own technician'}</dd>` : ''}${e.parts.length ? `<dt>Likely parts</dt><dd>${esc(e.parts.join(', '))}</dd>` : ''}${done}</dl>
    <p class="src">${esc(learned)}. ${esc(aiLine)}</p></section>`;
}

/** Smallest visit window that fits the estimate's high end. */
const windowHours = (w: WorkOrder) => {
  const need = Math.ceil((w.estimate?.high ?? 90) / 60);
  return [1, 2, 3, 4, 8].find((h) => h >= need) ?? 8;
};

// ── /work: one page, shaped by role ────────────────────────────────────────

export function workHome(c: WebContext): string {
  if (can(c, 'maintenance.all')) return officeBoard(c);
  if (can(c, 'maintenance.assigned')) return techDay(c);
  if (can(c, 'vendor.jobs')) return vendorJobs(c);
  return requestList(c);
}

function officeBoard(c: WebContext): string {
  const all = workList(c);
  const open = all.filter((w) => OPEN.includes(w.status));
  const al = alerts(c.x, all);
  const rated = all.filter((w) => w.rating);
  const avg = rated.length ? (rated.reduce((s, w) => s + w.rating!.stars, 0) / rated.length).toFixed(1) : '';
  const cols = BOARD.map(({ status, label }) => {
    const items = all.filter((w) => w.status === status).sort((a, b) => ['emergency', 'urgent', 'normal'].indexOf(a.priority) - ['emergency', 'urgent', 'normal'].indexOf(b.priority));
    return `<div class="col"><div class="colhead"><span>${esc(label)}</span><span>${items.length}</span></div>${items.map((w) => `<a class="pcard${w.priority === 'emergency' || isOverdue(c.x, w) ? ' needs' : ''}" href="/work/${w.id}">
      <div class="n">${esc(w.title)}</div><div class="u">${esc(where(c, w))}</div>
      <div class="s">${w.priority !== 'normal' ? `${priorityChip(w)} ` : ''}${isOverdue(c.x, w) ? `${chip('Late', 'bad')} ` : ''}${esc(w.assignee?.name ?? 'Nobody yet')}${w.window && status === 'scheduled' ? ` · ${esc(fmtWindow(w.window))}` : ''} ${estChip(w)}</div></a>`).join('') || '<div class="dim small" style="padding:4px">None</div>'}</div>`;
  }).join('');
  const people = [...technicians(), ...vendors()].filter((u) => u.role === 'vendor' || u.properties === 'all' || u.properties.some((p) => seesProp(c, p)));
  const load = table(['Who', 'Kind', 'Open jobs', 'Booked today'], people.map((u) => {
    const mine = open.filter((w) => w.assignee?.userId === u.id);
    return [esc(u.name), esc(u.role === 'vendor' ? `Vendor${u.title ? `, ${u.title.toLowerCase()}` : ''}` : 'Technician'), String(mine.length), String(mine.filter((w) => w.window?.start.startsWith(c.today)).length)];
  }), { numeric: [2, 3] });
  const recent = all.filter((w) => w.status === 'closed' || w.status === 'canceled').reverse();
  return `<div class="stats">
    ${stat('Open work orders', String(open.length), `${open.filter((w) => w.status === 'new').length} new`)}
    ${stat('Emergencies open', String(open.filter((w) => w.priority === 'emergency').length), 'paged to the on-call tech')}
    ${stat('Past fix-by time', String(open.filter((w) => isOverdue(c.x, w)).length), `targets: ${FIX_TARGET_DAYS.emergency} day emergency, ${FIX_TARGET_DAYS.urgent} urgent, ${FIX_TARGET_DAYS.normal} normal`)}
    ${stat('Resident rating', avg ? `${avg} of 5` : 'None yet', `${rated.length} rated`)}
  </div>
  ${estimateStrip(c)}
  ${al.length ? `<h2>Needs you</h2><div class="list">${al.map((a) => `<a class="todo" href="/work/${a.woId}">${chip(a.tone === 'bad' ? 'Now' : 'Today', a.tone)}<div><div class="t">${esc(a.title)}</div><div class="d">${esc(a.detail)}</div></div><span class="go">Open →</span></a>`).join('')}</div>` : ''}
  ${newOrderForm(c, '/work')}
  <h2>Board</h2><div class="board">${cols}</div>
  <div class="grid2"><div><h2>Technicians and vendors</h2>${load}</div><div><h2>Recently closed</h2>${table(['Job', 'Home', 'Rating'], recent.slice(0, 6).map((w) => [`<a href="/work/${w.id}">${esc(w.title)}</a>`, esc(where(c, w)), w.rating ? stars(w.rating.stars) : w.status === 'canceled' ? chip('Canceled', 'gray') : '<span class="dim">Not rated</span>']), { empty: 'Nothing closed yet.' })}</div></div>`;
}

/** How the repair-time estimates are doing, for the maintenance supervisor. */
function estimateStrip(c: WebContext): string {
  const a = accuracy(c.x.store.db);
  if (!a.jobs) return '';
  const ai = c.x.ai;
  return `<section class="est" style="padding:12px 18px"><div class="bhead"><span class="spark">✦</span><strong>Repair time estimates</strong><span class="bnote">${esc(ai?.available ? `AI on: ${ai.name}` : 'AI off: rules and your history')}</span></div>
    <p style="margin:0;font-size:14px;color:#3D3218">Within 25% on <b>${a.within25} of the last ${a.jobs}</b> finished jobs, typically ${a.medianOffPct}% off. Every finished job sharpens the next estimate${a.real < a.jobs ? ` (${plural(a.jobs - a.real, 'job')} here ${a.jobs - a.real === 1 ? 'is' : 'are'} sample history)` : ''}.</p></section>`;
}

/** Log a request for a resident (a phone call, a walk-in) or for an empty home. */
function newOrderForm(c: WebContext, back: string, h?: Household): string {
  const units = c.store.all<Unit>('unit').filter((u) => seesProp(c, u.propertyId)).map((u): [string, string] => [u.id, unitInfo(c.x, u.id)!.label]).sort((a, b) => a[1].localeCompare(b[1]));
  const office = can(c, 'maintenance.all');
  return `<details class="card"><summary>+ ${h ? `Log a repair for ${esc(h.name)}` : 'New work order (a call, a walk-in, or an empty home)'}</summary>${form('wo_create', h?.id ?? '', back, `
    <div class="fields">${h ? '' : field('Home', select('unitId', units))}${field('Kind of problem', select('category', categoryOptions(office)))}
    ${office ? field('Priority', select('priority', [['normal', 'Normal'], ['urgent', 'Urgent'], ['emergency', 'Emergency: page the on-call tech']])) : ''}${field('Short title', input('title', { placeholder: 'e.g. Bathroom sink clogged' }))}</div>
    ${field('What\'s wrong', textarea('description', 'What the resident told you'))}
    <label class="check"><input type="checkbox" name="enterOk" value="yes" checked><span class="small">OK to enter if nobody is home</span></label>
    <div class="btnrow">${button('Create work order')}</div>`)}</details>`;
}

function techDay(c: WebContext): string {
  const mine = workList(c);
  const today = mine.filter((w) => OPEN.includes(w.status) && (w.status === 'in_progress' || w.window?.start.startsWith(c.today) || w.priority === 'emergency')).sort(byWindow);
  const ids = new Set(today.map((w) => w.id));
  const later = mine.filter((w) => !ids.has(w.id) && ['assigned', 'scheduled'].includes(w.status)).sort(byWindow);
  const parts = mine.filter((w) => !ids.has(w.id) && w.status === 'waiting_parts');
  const done = mine.filter((w) => w.status === 'done' || w.status === 'closed').reverse().slice(0, 5);
  return `<p class="muted" style="margin-top:-6px">Only the jobs assigned to ${esc(userOf(c).name)}. Tap one for the details, entry permission and the buttons to update it.</p>
    <h2>Today</h2>${list(c, today, 'Nothing booked today.', (w) => w.status === 'in_progress' ? 'started' : w.enterOk ? 'OK to enter' : 'resident will be home')}
    <h2>Coming up</h2>${list(c, later, 'Nothing else booked.', (w) => w.window ? '' : 'needs a time')}
    <h2>Waiting on parts</h2>${list(c, parts, 'Nothing waiting on parts.', (w) => w.partsNote ?? '')}
    <h2>Recently finished</h2>${list(c, done, 'Nothing finished yet.', (w) => w.rating ? `rated ${w.rating.stars} of 5` : '')}`;
}

function vendorJobs(c: WebContext): string {
  const mine = workList(c);
  const offers = mine.filter((w) => w.status === 'assigned' && !w.accepted);
  const active = mine.filter((w) => OPEN.includes(w.status) && w.accepted).sort(byWindow);
  return `<p class="muted" style="margin-top:-6px">Jobs ${esc(userOf(c).name)} has been sent. You see the address, the problem and entry instructions. Residents' phone numbers and accounts stay with the office; message through the job.</p>
    <h2>New jobs to accept</h2>${list(c, offers, 'No new jobs.', (w) => `up to ${money(w.limitCents ?? DEFAULT_LIMIT_CENTS)} without approval`)}
    <h2>Your schedule</h2>${list(c, active, 'Nothing scheduled.', (w) => w.window ? '' : 'pick a time')}
    <h2>Invoices</h2>${vendorInvoices(c)}
    <p class="small muted">An invoice at your agreed rates, in line with the time on the job and under the job's limit, is approved on its own. Anything else goes to the office first.</p>`;
}

function requestList(c: WebContext): string {
  const all = workList(c).reverse();
  return `<p class="muted" style="margin-top:-6px">Repair requests at your properties, so you can answer residents who ask. The maintenance team assigns and schedules them.</p>
    ${newOrderForm(c, '/work')}
    ${table(['Request', 'Home', 'Status', 'Visit'], all.map((w) => [`<a href="/work/${w.id}">${esc(w.title)}</a>`, esc(where(c, w)), statusChip(w), esc(w.window && OPEN.includes(w.status) ? fmtWindow(w.window) : '')]), { empty: 'No requests yet.' })}`;
}

// ── One work order ─────────────────────────────────────────────────────────

export function workOrderPage(c: WebContext, w: WorkOrder): string {
  const here = `/work/${w.id}`;
  const office = isOffice(c, w);
  const mine = isAssignee(c, w);
  const team = mine && !office;
  const vendor = mine && w.assignee?.kind === 'vendor';
  const h = w.householdId ? c.x.ops.get(w.householdId) : undefined;
  const panels: string[] = [];

  // The problem
  panels.push(card(`<h3>The problem</h3><p style="margin-top:0">${esc(w.description)}</p>
    <dl class="kv"><dt>Kind</dt><dd>${esc(CATEGORY_LABEL[w.category])}</dd><dt>Reported</dt><dd>${esc(fmtWhen(w.createdAt))}${w.createdBy === 'resident' ? ' by the resident in the app' : ' by the office'}</dd>
    <dt>Fix by</dt><dd>${esc(fmtWhen(w.fixBy))}${isOverdue(c.x, w) ? ` ${chip('Late', 'bad')}` : ''}</dd>
    <dt>Entry</dt><dd>${w.enterOk ? 'OK to enter if nobody is home' : 'Resident wants to be home'}</dd>${w.pets ? `<dt>Pets</dt><dd>${esc(w.pets)}</dd>` : ''}${w.preferredTimes ? `<dt>Best times</dt><dd>${esc(w.preferredTimes)}</dd>` : ''}
    ${w.photos.length ? `<dt>Photos</dt><dd>${w.photos.map((p) => `<span class="chip gray">${esc(p)} (sample)</span>`).join(' ')}</dd>` : ''}</dl>`));

  if (office || (mine && w.assignee?.kind === 'tech')) panels.push(estimateCard(c, w, office));

  // Where and who. Phone and email only for the office.
  const unit = unitInfo(c.x, w.unitId);
  const residentLine = !h ? 'Nobody lives here right now' : vendor ? `${h.name.split(' ')[0]} (contact through the office)` : h.name;
  panels.push(card(`<h3>Where</h3><dl class="kv"><dt>Home</dt><dd>${esc(unit?.label ?? '')}</dd>${turnLine(c, w.turnId)}<dt>Resident</dt><dd>${office && h ? `<a href="/leasing/${h.id}">${esc(residentLine)}</a>` : esc(residentLine)}</dd>
    ${office && h ? `<dt>Phone</dt><dd>${esc(h.phone ?? 'Not on file')}</dd><dt>Email</dt><dd>${esc(h.email ?? 'Not on file')}</dd>` : ''}
    <dt>Assigned to</dt><dd>${esc(w.assignee?.name ?? 'Nobody yet')}${w.assignee?.kind === 'vendor' ? ` (vendor${w.accepted ? '' : ', not accepted yet'})` : ''}</dd>
    ${w.window ? `<dt>Visit</dt><dd>${esc(fmtWindow(w.window))}</dd>` : ''}${w.limitCents !== undefined && (office || vendor) ? `<dt>Limit</dt><dd>${money(w.limitCents)} without approval</dd>` : ''}
    ${invoiceRow(c, w, { office, vendor })}
    ${w.resolution ? `<dt>What was done</dt><dd>${esc(w.resolution)}</dd>` : ''}${w.rating ? `<dt>Rating</dt><dd>${stars(w.rating.stars)}${w.rating.comment ? ` "${esc(w.rating.comment)}"` : ''}</dd>` : ''}</dl>`));

  // What this person can do next
  const acts: string[] = [];
  const open = OPEN.includes(w.status);
  if (office && ['new', 'assigned', 'scheduled', 'waiting_parts'].includes(w.status)) {
    const opts = [...technicians().filter((u) => u.properties === 'all' || u.properties.includes(w.propertyId)).map((u): [string, string] => [u.id, `${u.name}, technician`]),
      ...vendors().map((u): [string, string] => [u.id, `${u.name}, vendor${u.title ? ` (${u.title.toLowerCase()})` : ''}`])];
    acts.push(`<h3>${w.assignee ? 'Reassign' : 'Assign'}</h3>${form('wo_assign', w.id, here, `<div class="fields">${field('Who does it', select('assignee', opts, w.assignee?.userId))}
      ${field('Priority', select('priority', [['normal', 'Normal'], ['urgent', 'Urgent'], ['emergency', 'Emergency']], w.priority))}
      ${field('Vendor limit', input('limit', { value: ((w.limitCents ?? DEFAULT_LIMIT_CENTS) / 100).toFixed(0) }), 'Most a vendor can bill without your OK')}</div>
      <div class="btnrow">${button(w.assignee ? 'Reassign' : 'Assign', w.assignee ? 'secondary' : 'primary')}</div>`)}`);
  }
  if (vendor && w.status === 'assigned' && !w.accepted) {
    acts.push(`<h3>Take this job?</h3><p class="small muted" style="margin-top:0">Up to ${money(w.limitCents ?? DEFAULT_LIMIT_CENTS)} without the office's OK.</p><div class="btnrow">${form('wo_accept', w.id, here, button('Accept the job'))}</div>
      <details style="margin-top:8px"><summary>Turn it down</summary>${form('wo_decline', w.id, here, `${field('Why', input('reason', { placeholder: 'e.g. Booked solid this week' }))}${button('Turn down', 'secondary')}`)}</details>`);
  }
  const doer = (office || mine) && open && w.assignee && (w.assignee.kind === 'tech' || w.accepted);
  if (doer) {
    const def = w.window?.start ?? `${addDaysAt(`${c.today}T09:00`, 1)}`;
    if (w.status !== 'in_progress') acts.push(`<h3>${w.window ? 'Move the visit' : 'Book the visit'}</h3>${form('wo_schedule', w.id, here, `<div class="fields">${field('Arrive between', input('start', { type: 'datetime-local', value: def, required: true }))}
      ${field('Window', select('hours', [['1', '1 hour'], ['2', '2 hours'], ['3', '3 hours'], ['4', '4 hours'], ['8', 'All day']], w.window ? String(Math.round((Date.parse(`${w.window.end}:00Z`) - Date.parse(`${w.window.start}:00Z`)) / 3600000)) : String(windowHours(w))))}</div>
      <p class="small muted" style="margin:0 0 8px">The resident sees the window in their app right away (text and email simulated).</p><div class="btnrow">${button(w.window ? 'Move it' : 'Book it', w.window ? 'secondary' : 'primary')}</div>`)}`);
    const btns = [
      w.status !== 'in_progress' ? form('wo_start', w.id, here, button(w.status === 'waiting_parts' ? 'Parts are in, back on it' : 'Start work')) : '',
    ].filter(Boolean).join('');
    acts.push(`<h3>Update</h3>${btns ? `<div class="btnrow">${btns}</div>` : ''}
      ${w.status !== 'waiting_parts' ? `<details style="margin-top:8px"><summary>Waiting on a part</summary>${form('wo_parts', w.id, here, `${field('What part, and when it arrives', input('note', { placeholder: 'e.g. Fan motor ordered, due Friday' }))}${button('Save', 'secondary')}`)}</details>` : ''}
      <details style="margin-top:8px"${w.status === 'in_progress' ? ' open' : ''}><summary>Finished</summary>${form('wo_finish', w.id, here, `${field('What you did', textarea('resolution', 'Shown to the resident and the office'))}
        ${w.assignee?.kind === 'vendor' ? `<p class="small" style="margin:4px 0 6px"><strong>Your invoice.</strong> At your agreed rates and under ${money(w.limitCents ?? DEFAULT_LIMIT_CENTS)}, it's approved on its own.</p>${billFields(c, w)}` : ''}
        ${field('Time on the job, in minutes', input('minutes', { type: 'number', value: minutesOnJob(c.x, w) ? String(minutesOnJob(c.x, w)) : '', placeholder: w.estimate ? `Estimate was ${w.estimate.minutes}` : '' }), 'Filled in from the clock when you pressed Start. Fix it if it\'s off. It teaches the next estimate.')}
        <p class="small muted" style="margin:0 0 8px">In the real app you add before and after photos here.</p>${button('Mark fixed')}`)}</details>`);
  }
  if (office && w.status === 'done') {
    const bill = invoiceFor(c.x, w.id);
    const inv = w.invoiceCents !== undefined && !w.invoiceApproved;
    const pending = bill && bill.status === 'review';
    const quick = inv && (!bill || (pending && !billFlags(bill).some((k) => k.tone === 'bad')));
    const say = !inv ? `<p class="small muted" style="margin-top:0">Waiting for the resident to confirm it's fixed. You can close it if they don't answer.</p>`
      : bill && pending ? `<p class="small" style="margin-top:0">${esc(bill.vendorName)} billed ${money(bill.totalCents)}: ${esc(flagWords(bill))}. <a href="/invoices/${bill.id}">Review the invoice</a></p>`
      : bill && bill.status === 'disputed' ? `<p class="small" style="margin-top:0">The invoice was sent back to ${esc(bill.vendorName)}. Waiting for a corrected one.</p>`
      : `<p class="small" style="margin-top:0">${esc(w.assignee?.name ?? '')} billed ${money(w.invoiceCents!)}, over the ${money(w.limitCents ?? DEFAULT_LIMIT_CENTS)} limit.</p>`;
    acts.push(`<h3>Wrap up</h3>${say}
      <div class="btnrow">${quick ? form('wo_approve', w.id, here, button(`Approve ${money(w.invoiceCents!)}`)) : ''}${form('wo_close', w.id, here, button('Close it', inv ? 'secondary' : 'primary'))}</div>`);
  }
  if (vendor && (w.status === 'done' || w.status === 'closed')) { const fix = correctForm(c, w); if (fix) acts.push(fix); }
  if (office && ['new', 'assigned', 'scheduled', 'waiting_parts'].includes(w.status)) acts.push(`<details><summary>Cancel this work order</summary>${form('wo_cancel', w.id, here, `${field('Why', input('reason', { placeholder: 'e.g. Duplicate, or the resident fixed it' }))}${button('Cancel work order', 'danger')}`)}</details>`);
  if (acts.length) panels.push(card(acts.join('<hr style="border:0;border-top:1px solid var(--hair);margin:16px 0">'), 'next'));
  else if (!office && !mine) panels.push(card(`<p class="muted" style="margin:0">The maintenance team handles this one. You can add a note for them below.</p>`));

  const viewer = office || can(c, 'maintenance.request') && !mine ? 'office' : 'team';
  const ev = work(c.x).events(w.id).filter(visibleTo(viewer)).reverse();
  const audience: [string, string][] = viewer === 'office' ? [['team', 'Office and whoever does the job'], ['everyone', 'Also the resident'], ['office', 'Office only']] : [['team', 'The office'], ['everyone', 'The office and the resident']];
  const timeline = `<ul class="timeline">${ev.map((e) => `<li class="${e.kind === 'resident' ? 'renter' : e.kind === 'system' ? 'system' : 'staff'}"><div class="when">${esc(fmtWhen(e.at))} · ${esc(vendor && e.kind === 'resident' ? 'Resident' : e.by)}${e.audience === 'office' ? ' · office only' : e.audience === 'team' && viewer === 'office' ? ' · not shown to resident' : ''}</div><div class="what">${esc(e.text)}</div></li>`).join('')}</ul>`;
  const noteForm = form('wo_note', w.id, here, `${field('Add a note', textarea('text', '', 2))}${field('Who sees it', select('audience', audience, 'team'))}${button('Add note', 'secondary')}`);
  const top = `<p style="margin-top:-6px">${statusChip(w)} ${priorityChip(w)} ${chip(CATEGORY_LABEL[w.category], 'gray')} <span class="dim small">${esc(w.id.toUpperCase())}</span></p>`;
  return `${top}<div class="grid3"><div>${panels.join('')}</div><div>${card(`<h3>Timeline</h3>${timeline}${noteForm}`)}<p class="small"><a href="/work">← All ${office ? 'work orders' : 'jobs'}</a></p></div></div>`;
}

// ── Resident side ──────────────────────────────────────────────────────────

const RESIDENT_STEPS = ['Reported', 'Assigned', 'Visit booked', 'Being fixed', 'Fixed'] as const;
const residentStep = (w: WorkOrder) => ({ new: 0, assigned: 1, scheduled: 2, in_progress: 3, waiting_parts: 3, done: 4, closed: 5, canceled: 0 }[w.status]);
const residentStatus = (w: WorkOrder) => w.status === 'waiting_parts' ? 'Waiting on a part' : w.status === 'done' ? 'Fixed? Let us know' : w.status === 'assigned' ? `With ${w.assignee?.kind === 'vendor' ? w.assignee.name : 'our maintenance team'}` : STATUS_LABEL[w.status];

/** The card on a resident's home page. */
export function repairsCard(c: WebContext, h: Household): string {
  const mine = work(c.x).all().filter((w) => w.householdId === h.id).reverse();
  const open = mine.filter((w) => OPEN.includes(w.status) || w.status === 'done');
  const rows = (ws: WorkOrder[]) => ws.map((w) => `<a class="todo" href="/renter/${h.id}/repairs/${w.id}"><div><div class="t">${esc(w.title)}</div><div class="d">${esc(residentStatus(w))}${w.window && ['scheduled', 'assigned'].includes(w.status) ? ` · ${esc(fmtWindow(w.window))}` : ''}</div></div><span class="go">→</span></a>`).join('');
  const past = mine.filter((w) => w.status === 'closed' || w.status === 'canceled').slice(0, 3);
  return card(`<h3>Repairs</h3>${open.length ? `<div class="list">${rows(open)}</div>` : '<p class="muted" style="margin-top:0">Nothing open.</p>'}
    <a class="btn ${open.length ? 'secondary' : 'primary'}" style="margin-top:12px" href="/renter/${h.id}/repairs/new">Report a problem</a>
    ${past.length ? `<details style="margin-top:12px"><summary>Past requests</summary><div class="list">${rows(past)}</div></details>` : ''}`);
}

export function reportPage(c: WebContext, h: Household): string {
  const radios = (name: string, options: [string, string][]) => `<div class="radio">${options.map(([v, l], i) => `<label><input type="radio" name="${name}" value="${esc(v)}"${i === 0 ? ' checked' : ''}><span>${esc(l)}</span></label>`).join('')}</div>`;
  return `<p class="hello">What needs fixing?</p>
    ${card(`<p style="margin:0"><strong>Emergency?</strong> Water you can't stop, no heat, no power, a gas smell, sparks or smoke, or you can't lock your door. Tick the box below and we page the on-call technician right away, day or night. If anyone is in danger, call 911 first.</p>`, 'next')}
    ${card(form('wo_report', h.id, `/renter/${h.id}/repairs/new`, `
      ${field('What kind of problem', select('category', categoryOptions(false)))}
      ${field('In a few words', input('title', { placeholder: 'e.g. Kitchen sink leaking', required: true }))}
      ${field('Tell us more', textarea('description', 'What happened, where in the home, since when', 4))}
      <label class="check"><input type="checkbox" name="emergency" value="yes"><span class="small"><strong>This is an emergency</strong></span></label>
      <h3 style="margin-top:14px">Getting in</h3>
      ${radios('enter', [['yes', 'OK to come in if I\'m not home'], ['no', 'I want to be home for the visit']])}
      ${field('Pets we should know about', input('pets', { placeholder: 'e.g. Friendly cat, or a dog that will be crated' }))}
      ${field('Best times', input('preferred', { placeholder: 'e.g. Weekdays after 9' }))}
      <p class="small muted">In the real app you can add photos or a short video here. It helps the technician bring the right part.</p>
      ${button('Send request', 'primary', 'style="width:100%;justify-content:center"')}`))}`;
}

export function residentWorkPage(c: WebContext, h: Household, w: WorkOrder): string {
  const here = `/renter/${h.id}/repairs/${w.id}`;
  const parts: string[] = [];
  if (w.status === 'canceled') parts.push(card(`<h3>${esc(w.title)}</h3><p class="muted" style="margin:0">Canceled${w.cancelReason ? `: ${esc(w.cancelReason)}` : ''}.</p>`));
  else parts.push(stepper(RESIDENT_STEPS, residentStep(w), { stopped: w.status === 'waiting_parts' }));
  if (w.priority === 'emergency' && OPEN.includes(w.status)) parts.push(card(`<div class="eyebrow">Emergency</div><h3>While you wait</h3><ul style="margin:0;padding-left:18px">${safetySteps(w.category, `${w.title} ${w.description}`).map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`, 'next'));
  const next = (() => {
    switch (w.status) {
      case 'new': return ['We have it', 'Our maintenance team will assign it and book a time. You\'ll get a text when it\'s booked.'];
      case 'assigned': return [w.priority === 'emergency' ? `${w.assignee?.name ?? 'Our on-call tech'} is on the way` : 'Assigned', w.priority === 'emergency' ? 'They\'ll call when they\'re close (simulated).' : `${w.assignee?.kind === 'vendor' ? w.assignee.name : 'Our technician'} will book a time with you next.`];
      case 'scheduled': return [`Visit: ${fmtWindow(w.window!)}`, w.enterOk ? 'You said it\'s OK to come in if you\'re not home.' : 'You said you want to be home. If that time doesn\'t work, send a note below.'];
      case 'in_progress': return ['Being fixed now', ''];
      case 'waiting_parts': return ['Waiting on a part', w.partsNote ?? ''];
      case 'done': return ['Is it fixed?', w.resolution ? `What was done: ${w.resolution}` : ''];
      case 'closed': return ['Closed', w.rating ? `You rated it ${w.rating.stars} of 5.` : ''];
      default: return ['', ''];
    }
  })();
  if (next[0]) parts.push(card(`<div class="eyebrow">${esc(w.title)}</div><h3 style="font-size:17px">${esc(next[0])}</h3>${next[1] ? `<p class="muted" style="margin:0">${esc(next[1])}</p>` : ''}`, 'next'));
  if (w.status === 'done') {
    const starRadios = `<div class="radio">${[5, 4, 3, 2, 1].map((n, i) => `<label><input type="radio" name="stars" value="${n}"${i === 0 ? ' checked' : ''}><span>${'★'.repeat(n)} ${n === 5 ? 'Great' : n === 1 ? 'Poor' : ''}</span></label>`).join('')}</div>`;
    parts.push(card(`<h3>Yes, it's fixed</h3>${form('wo_confirm', w.id, here, `${starRadios}${field('Anything to add? (optional)', input('comment'))}${button('Confirm and rate', 'primary', 'style="width:100%;justify-content:center"')}`)}
      <details style="margin-top:12px"><summary>No, it's still not right</summary>${form('wo_reopen', w.id, here, `${field('What\'s still wrong', textarea('comment', '', 2))}${button('Reopen request', 'secondary')}`)}</details>`));
  }
  const ev = work(c.x).events(w.id).filter(visibleTo('resident')).reverse();
  parts.push(card(`<h3>Updates</h3><ul class="timeline">${ev.map((e) => `<li class="${e.kind === 'resident' ? 'renter' : e.kind === 'system' ? 'system' : 'staff'}"><div class="when">${esc(fmtWhen(e.at))} · ${esc(e.kind === 'resident' ? 'You' : e.by)}</div><div class="what">${esc(e.text)}</div></li>`).join('')}</ul>
    ${OPEN.includes(w.status) ? form('wo_note', w.id, here, `${field('Send a note', textarea('text', 'e.g. Can you come after 3 instead?', 2))}${button('Send', 'secondary')}`) : ''}`));
  if (['new', 'assigned', 'scheduled'].includes(w.status)) parts.push(`<details style="margin:8px 2px"><summary class="small">Cancel this request</summary>${form('wo_cancel', w.id, here, `${field('Why (optional)', input('reason', { placeholder: 'e.g. It started working again' }))}${button('Cancel request', 'secondary')}`)}</details>`);
  return parts.join('');
}

/** On a household's staff page: their repairs, and a way to log one for them. */
export function householdRepairs(c: WebContext, h: Household): string {
  if (!['resident', 'moving_in'].includes(h.stage) || !(can(c, 'maintenance.all') || can(c, 'maintenance.request'))) return '';
  const ws = work(c.x).all().filter((w) => w.householdId === h.id).reverse();
  return card(`<h3>Repairs</h3>${ws.length ? table(['Request', 'Status', 'Opened'], ws.map((w) => [`<a href="/work/${w.id}">${esc(w.title)}</a>`, statusChip(w), esc(fmtDate(w.createdAt.slice(0, 10)))])) : '<p class="muted" style="margin-top:0">No requests yet.</p>'}
    ${newOrderForm(c, `/leasing/${h.id}`, h)}`);
}

// ── Actions ────────────────────────────────────────────────────────────────

const str = (f: URLSearchParams, k: string) => (f.get(k) ?? '').trim();
const deny = (msg: string): never => { throw new WorkflowError(msg); };
const PRIORITIES: WoPriority[] = ['normal', 'urgent', 'emergency'];
const AUDIENCES: Audience[] = ['everyone', 'team', 'office'];

/**
 * Runs one maintenance step from a posted form, after checking this person may do it.
 * `residentOf` is the household whose resident page the form came from, if any.
 */
export function workAct(c: WebContext, action: string, f: URLSearchParams, residentOf?: string): { ok: string; to?: string } {
  const x = c.x;
  const id = str(f, 'id');
  if (residentOf) {
    const h = x.ops.get(residentOf) ?? deny('That household isn\'t on file.');
    const a: Actor = { kind: 'resident', name: h.name };
    if (action === 'wo_report') {
      if (id !== h.id) deny('You can only report problems in your own home.');
      const cat = str(f, 'category') as WoCategory;
      const w = createRequest(x, { householdId: h.id, category: cat, title: str(f, 'title'), description: str(f, 'description') || str(f, 'title'), emergency: f.get('emergency') === 'yes',
        enterOk: str(f, 'enter') !== 'no', pets: str(f, 'pets'), preferredTimes: str(f, 'preferred') }, a);
      return { ok: w.priority === 'emergency' ? `Emergency request sent. We paged ${w.assignee?.name ?? 'our on-call technician'}.` : 'Request sent. We\'ll text you when a visit is booked (simulated).', to: `/renter/${h.id}/repairs/${w.id}` };
    }
    const w = work(x).get(id) ?? deny('That request isn\'t on file.');
    if (w.householdId !== h.id) deny('This request isn\'t yours.');
    switch (action) {
      case 'wo_confirm': residentConfirm(x, w.id, h.id, true, Number(str(f, 'stars')) || undefined, str(f, 'comment')); return { ok: 'Thanks. Request closed.' };
      case 'wo_reopen': residentConfirm(x, w.id, h.id, false, undefined, str(f, 'comment')); return { ok: 'Reopened. We\'ll be back in touch.' };
      case 'wo_cancel': cancel(x, w.id, str(f, 'reason'), a); return { ok: 'Request canceled.' };
      case 'wo_note': note(x, w.id, str(f, 'text'), a, 'everyone'); return { ok: 'Note sent.' };
      default: deny('That isn\'t something a resident can do.');
    }
  }

  const me = actor(c);
  const roleName = role(userOf(c).role).label.toLowerCase();
  if (action === 'wo_create') {
    if (!can(c, 'maintenance.all') && !can(c, 'maintenance.request')) deny(`A ${roleName} can't create work orders.`);
    const h = id ? x.ops.get(id) : undefined;
    const unitId = h?.unitId ?? str(f, 'unitId');
    const prop = unitInfo(x, unitId)?.property.id;
    if (!seesProp(c, prop)) deny('That home is at a property you aren\'t assigned to.');
    const pr = str(f, 'priority') as WoPriority;
    const w = createRequest(x, { householdId: h?.id, unitId, category: (str(f, 'category') || 'other') as WoCategory, title: str(f, 'title'), description: str(f, 'description') || str(f, 'title'),
      priority: can(c, 'maintenance.all') && PRIORITIES.includes(pr) ? pr : 'normal', emergency: can(c, 'maintenance.all') && pr === 'emergency', enterOk: f.get('enterOk') === 'yes' }, me);
    return { ok: `Work order ${w.id.toUpperCase()} created.`, to: `/work/${w.id}` };
  }

  const w = work(x).get(id) ?? deny('That work order isn\'t on file.');
  if (!seesWork(c, w)) deny('That work order isn\'t yours to see.');
  const office = isOffice(c, w);
  const mine = isAssignee(c, w);
  const officeOnly = () => { if (!office) deny(`A ${roleName} can't do that. The maintenance supervisor or property manager can.`); };
  const officeOrMine = () => { if (!office && !mine) deny('Only the office or whoever is assigned can update this job.'); };
  switch (action) {
    case 'wo_assign': {
      officeOnly();
      const pr = str(f, 'priority') as WoPriority;
      const limit = toCents(str(f, 'limit').replace(/[$,]/g, ''));
      const r = assign(x, w.id, str(f, 'assignee'), me, { priority: PRIORITIES.includes(pr) ? pr : undefined, limitCents: limit && limit > 0 ? limit : undefined });
      return { ok: `Sent to ${r.assignee!.name}.${r.assignee!.kind === 'vendor' ? ' They\'ll get the job to accept (simulated).' : ''}` };
    }
    case 'wo_accept': case 'wo_decline': {
      if (!mine || w.assignee?.kind !== 'vendor') deny('Only the vendor it was sent to can answer this.');
      vendorAnswer(x, w.id, userOf(c), action === 'wo_accept', str(f, 'reason'));
      return action === 'wo_accept' ? { ok: 'Accepted. Pick a time next.' } : { ok: 'Turned down. The office has it back.', to: '/work' };
    }
    case 'wo_schedule': officeOrMine(); schedule(x, w.id, str(f, 'start'), Number(str(f, 'hours')) || 2, me); return { ok: 'Visit booked. The resident can see it (text simulated).' };
    case 'wo_start': officeOrMine(); start(x, w.id, me); return { ok: 'Marked as started.' };
    case 'wo_parts': officeOrMine(); waitForParts(x, w.id, str(f, 'note'), me); return { ok: 'Marked as waiting on a part. The resident can see why.' };
    case 'wo_finish': {
      officeOrMine();
      const mins = str(f, 'minutes').trim();
      if (w.assignee?.kind !== 'vendor') {
        finish(x, w.id, str(f, 'resolution'), me, undefined, mins ? Number(mins) : undefined);
        return { ok: 'Marked fixed. The resident will be asked to confirm.' };
      }
      // A vendor finishes with their bill: itemized lines, or just a total. It's checked against the job as soon as it's in.
      const bill = linesFrom(f);
      if (!bill.lines.length) deny('Enter your invoice: the lines, or just the total.');
      const total = bill.lines.reduce((s, l) => s + l.cents, 0);
      finish(x, w.id, str(f, 'resolution'), me, total, mins ? Number(mins) : undefined);
      const i = submitInvoice(x, { vendorId: w.assignee.userId!, woId: w.id, number: bill.number || `${w.id.toUpperCase()}-${x.today}`, lines: bill.lines, source: mine ? 'portal' : 'office' }, me.name);
      return { ok: `Marked fixed. ${sentMessage(i)}` };
    }
    case 'wo_approve': {
      officeOnly();
      const bill = invoiceFor(x, w.id);
      if (bill && bill.status === 'review') approveBill(x, bill.id, me.name, str(f, 'note'));
      else approveInvoice(x, w.id, me);
      return { ok: 'Invoice approved.' };
    }
    case 'wo_close': officeOnly(); close(x, w.id, me); return { ok: 'Closed.' };
    case 'wo_cancel': officeOnly(); cancel(x, w.id, str(f, 'reason'), me); return { ok: 'Work order canceled.' };
    case 'wo_note': {
      const aud = str(f, 'audience') as Audience;
      note(x, w.id, str(f, 'text'), me, AUDIENCES.includes(aud) ? aud : 'team');
      return { ok: 'Note added.' };
    }
    default: return deny('That action isn\'t known.');
  }
}
