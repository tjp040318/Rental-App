// Maintenance: resident request, triage, technician and vendor work, invoices over the
// limit, the resident's confirmation, write-back, and who can see and do what.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebDemo, render, post } from '../src/web.ts';
import type { WebContext } from '../src/web.ts';
import { findUser } from '../src/auth/roles.ts';
import { work, looksLikeEmergency } from '../src/ops/maintenance.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
before(async () => { ctx = await loadWebDemo(); });
after(() => ctx.close());

const as = (id?: string): WebContext => (id ? { ...ctx, user: findUser(id)! } : ctx);
const page = (id: string | undefined, path: string) => { const o = render(as(id), path); return { status: o.status, html: String(o.body) }; };
const act = (id: string | undefined, action: string, fields: Record<string, string>) => {
  const o = post(as(id), `/do/${action}`, new URLSearchParams(fields).toString());
  const loc = new URL(o.headers!.Location, 'http://local');
  return { ok: loc.searchParams.get('ok'), err: loc.searchParams.get('err'), path: loc.pathname };
};
const hid = (name: string) => ctx.x.ops.all().find((h) => h.name === name)!.id;
const wo = (id: string) => work(ctx.x).get(id)!;
const outbox = (op: string) => (ctx.store.db.prepare('SELECT request FROM outbox WHERE request LIKE ?').all(`%"op":"${op}"%`) as { request: string }[]).map((r) => JSON.parse(r.request));

test('emergency words are caught, and smoke detectors are not emergencies', () => {
  assert.ok(looksLikeEmergency('I smell gas in the kitchen'));
  assert.ok(looksLikeEmergency('Water leaking through the ceiling'));
  assert.ok(looksLikeEmergency('no heat since last night'));
  assert.ok(!looksLikeEmergency('Smoke detector chirping'));
  assert.ok(!looksLikeEmergency('Dishwasher not draining'));
});

test('a resident reports a leak; it reaches the office, the tech, the resident and the owning system', () => {
  const h = hid('Morgan Diaz'); // Oak Ridge 203
  const back = `/renter/${h}/repairs/new`;
  const r = act(undefined, 'wo_report', { id: h, back, category: 'plumbing', title: 'Bathtub drain clogged', description: 'Water stands in the tub for an hour.', enter: 'yes', pets: '' });
  assert.ok(r.ok, r.err ?? '');
  const id = r.path.split('/').pop()!;
  assert.equal(wo(id).status, 'new');
  assert.ok(page(undefined, `/renter/${h}`).html.includes('Bathtub drain clogged'), 'on the resident home page');
  assert.ok(outbox('create_work_order').some((w) => w.target.workOrderId === id && w.target.unitExternalId === 'oak1-203'), 'queued to the Yardi export connection');

  // Ray triages and sends it to Tomas; Tomas books, starts, finishes.
  assert.ok(act('ray', 'wo_assign', { id, back: `/work/${id}`, assignee: 'tomas', priority: 'normal' }).ok);
  assert.ok(act('tomas', 'wo_schedule', { id, back: `/work/${id}`, start: '2026-12-17T10:00', hours: '2' }).ok);
  assert.ok(page(undefined, `/renter/${h}/repairs/${id}`).html.includes('Thu, Dec 17, 10 AM to 12 PM'), 'the resident sees the window');
  assert.ok(act('tomas', 'wo_start', { id, back: `/work/${id}` }).ok);
  assert.ok(act('tomas', 'wo_finish', { id, back: `/work/${id}`, resolution: 'Cleared hair from the drain and the trap.' }).ok);
  assert.equal(wo(id).status, 'done');
  assert.ok(outbox('update_work_order_status').some((w) => w.target.workOrderId === id && w.payload.status === 'completed'));

  // The resident confirms and rates it.
  const c = act(undefined, 'wo_confirm', { id, back: `/renter/${h}/repairs/${id}`, stars: '4', comment: 'Quick' });
  assert.ok(c.ok, c.err ?? '');
  assert.equal(wo(id).status, 'closed');
  assert.equal(wo(id).rating!.stars, 4);
});

test('an emergency pages the on-call tech straight away and shows safety steps', () => {
  const h = hid('Chris Romero'); // Maple Court
  const r = act(undefined, 'wo_report', { id: h, back: `/renter/${h}/repairs/new`, category: 'other', title: 'Gas smell', description: 'I smell gas near the stove.', enter: 'no' });
  assert.match(r.ok ?? '', /Emergency request sent/);
  const id = r.path.split('/').pop()!;
  assert.equal(wo(id).priority, 'emergency');
  assert.equal(wo(id).assignee!.userId, 'quinn', 'Quinn is on call for Maple Court');
  assert.match(page(undefined, r.path).html, /Leave the home now/);
});

test('a vendor accepts, bills over the limit, and the office approves before closing', () => {
  const id = 'w9'; // heat pump, sent to Polar Air
  assert.match(act('polar', 'wo_schedule', { id, back: `/work/${id}`, start: '2026-12-18T09:00', hours: '2' }).err ?? '', /accept the job first/);
  assert.ok(act('polar', 'wo_accept', { id, back: `/work/${id}` }).ok);
  assert.ok(act('polar', 'wo_schedule', { id, back: `/work/${id}`, start: '2026-12-18T09:00', hours: '2' }).ok);
  assert.ok(act('polar', 'wo_start', { id, back: `/work/${id}` }).ok);
  assert.match(act('polar', 'wo_finish', { id, back: `/work/${id}`, resolution: 'Tightened the fan shroud, replaced a mount.' }).err ?? '', /invoice/);
  assert.match(act('polar', 'wo_finish', { id, back: `/work/${id}`, resolution: 'Tightened the fan shroud, replaced a mount.', invoice: '480' }).ok ?? '', /over the limit/);
  assert.match(act('ray', 'wo_close', { id, back: `/work/${id}` }).err ?? '', /Approve or dispute/);
  assert.match(act('polar', 'wo_approve', { id, back: `/work/${id}` }).err ?? '', /can't do that/, 'a vendor can\'t approve its own invoice');
  assert.ok(act('ray', 'wo_approve', { id, back: `/work/${id}` }).ok);
  assert.ok(act('ray', 'wo_close', { id, back: `/work/${id}` }).ok);
  assert.equal(wo(id).status, 'closed');
});

test('technicians and vendors see only their own jobs, and no resident contact details', () => {
  assert.equal(page('tomas', '/work/w1').status, 200);
  assert.equal(page('tomas', '/work/w2').status, 403, 'w2 is Quinn\'s');
  assert.equal(page('acme', '/work/w9').status, 403, 'w9 went to another vendor');
  assert.match(act('tomas', 'wo_start', { id: 'w2', back: '/work' }).err ?? '', /isn't yours/);
  const v = page('acme', '/work/w4');
  assert.equal(v.status, 200);
  const resident = ctx.x.ops.get(wo('w4').householdId!)!;
  assert.ok(!v.html.includes(resident.phone!) && !v.html.includes(resident.email!), 'no phone or email for a vendor');
  assert.ok(!v.html.includes(resident.name), 'only a first name for a vendor');
  assert.ok(page('ray', '/work/w4').html.includes(resident.phone!), 'the office sees the phone number');
  assert.equal(page('lena', '/work').status, 403, 'the accountant has no maintenance access');
});

test('office-only notes stay with the office', () => {
  assert.ok(act('ray', 'wo_note', { id: 'w4', back: '/work/w4', text: 'Resident is behind on rent; no extra charges.', audience: 'office' }).ok);
  assert.ok(page('ray', '/work/w4').html.includes('behind on rent'));
  assert.ok(!page('acme', '/work/w4').html.includes('behind on rent'));
  const h = wo('w4').householdId!;
  assert.ok(!page(undefined, `/renter/${h}/repairs/w4`).html.includes('behind on rent'));
});

test('a leasing agent can log a request but not assign it; a resident can\'t touch someone else\'s request', () => {
  const h = hid('Jordan Ellis');
  const r = act('kim', 'wo_create', { id: h, back: `/leasing/${h}`, category: 'doors_locks', title: 'Closet door off track', description: 'Called the office: bedroom closet door came off its track.', enterOk: 'yes' });
  assert.ok(r.ok, r.err ?? '');
  const id = r.path.split('/').pop()!;
  assert.match(act('kim', 'wo_assign', { id, back: `/work/${id}`, assignee: 'tomas' }).err ?? '', /can't do that/);
  const other = hid('Taylor Nguyen');
  assert.match(act(undefined, 'wo_cancel', { id, back: `/renter/${other}/repairs/${id}` }).err ?? '', /isn't yours/);
  assert.equal(page(undefined, `/renter/${other}/repairs/${id}`).status, 404);
  assert.match(act('dev', 'wo_assign', { id: 'w2', back: '/work/w2', assignee: 'tomas' }).err ?? '', /isn't yours to see/, 'Dev runs Oak Ridge only');
});

test('every maintenance page opens for the roles that should see it', () => {
  for (const [who, path] of [['ray', '/work'], ['tomas', '/work'], ['quinn', '/work'], ['acme', '/work'], ['polar', '/work'], ['kim', '/work'], ['dev', '/work'], ['avery', '/'], ['ray', '/work/w8']] as const) {
    assert.equal(page(who, path).status, 200, `${who} ${path}`);
  }
  assert.ok(page('avery', '/?tab=maintenance').html.includes('Invoice over the limit'), 'maintenance shows on Today for the owner');
  assert.ok(String(render(as('avery'), '/send-back.csv?connection=oakridge-export').body).includes('create_work_order'));
});
