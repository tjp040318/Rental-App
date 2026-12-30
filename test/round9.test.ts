// Round 9: renewals. The office offers terms, everyone on the lease picks and signs,
// the manager countersigns, and the new lease is queued back to the system that owns it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebDemo, render, post, makeGate, serve } from '../src/web.ts';
import type { WebContext, Gate, Out } from '../src/web.ts';
import { findUser } from '../src/auth/roles.ts';
import { renewalDraft, renewalBucket, renewalTodo, sendRenewal, acceptRenewal, countersignRenewal, giveNotice, withdrawRenewal } from '../src/ops/renewals.ts';
import { nextStep } from '../src/ops/leasing.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
let gate: Gate;
before(async () => { ctx = await loadWebDemo(); gate = makeGate(ctx, { demo: true, accountPassword: 'demo' }); });
after(() => ctx.close());
const as = (id: string): WebContext => ({ ...ctx, user: findUser(id)! });
const hid = (name: string) => ctx.x.ops.all().find((h) => h.name === name)!.id;
const h = (name: string) => ctx.x.ops.get(hid(name))!;
const msg = (o: Out) => { const u = new URL(String(o.headers!.Location), 'http://local'); return { ok: u.searchParams.get('ok'), err: u.searchParams.get('err') }; };
const act = (who: string, action: string, fields: Record<string, string>) => msg(post(as(who), `/do/${action}`, new URLSearchParams(fields).toString()));

test('suggested terms move toward listed rent, capped, and shorter terms cost more', () => {
  const d = renewalDraft(ctx.x, h('Jordan Ellis'));
  assert.equal(d.currentRentCents, 142500);
  assert.equal(d.options[0].rentCents, 145000, 'listed rent is under the 4% cap, so the offer is the listed rent');
  assert.equal(d.options[1].rentCents, 150000, '6 months adds $50');
  assert.equal(d.options[2].rentCents, 160000, 'month to month adds $150');
  assert.ok(d.respondBy <= d.leaseEnd && d.respondBy >= ctx.today);
  const taylor = renewalDraft(ctx.x, h('Taylor Nguyen'));
  assert.equal(taylor.rentGuessed, true, 'Rentvine sent no rent for this lease, so the draft says so');
  assert.match(taylor.why[0], /didn't send this lease's rent/);
});

test('the demo has a renewal at every step, sorted into the right lists', () => {
  assert.equal(renewalBucket(ctx.x, h('Jordan Ellis')), 'to_offer');
  assert.equal(renewalBucket(ctx.x, h('Morgan Diaz')), 'waiting');
  assert.equal(renewalBucket(ctx.x, h('Jamie Ortiz and Drew Ortiz')), 'to_sign');
  assert.equal(renewalBucket(ctx.x, h('Blake Brooks')), 'moving_out');
  assert.equal(renewalBucket(ctx.x, h('Casey Morgan')), undefined, 'a lease ending in September is outside the window');
  assert.equal(nextStep(ctx.x, h('Jamie Ortiz and Drew Ortiz'))?.title, "Countersign Jamie Ortiz and Drew Ortiz's renewal");
  assert.equal(renewalTodo(ctx.x, h('Morgan Diaz'))?.who, 'renter');
});

test('the renewals page and panel show each step, and only the right people can act', () => {
  const page = String(render(as('avery'), '/renewals').body);
  assert.match(page, /To countersign/);
  assert.match(page, /Jordan Ellis/);
  assert.match(page, /\$1,450\.00 suggested/);
  assert.doesNotMatch(page, /undefined|NaN/);
  assert.match(String(render(as('avery'), '/renewals?tab=to_sign').body), /Jamie Ortiz/);
  const panel = String(render(as('avery'), `/renewals?open=${hid('Jamie Ortiz and Drew Ortiz')}&ptab=renewal`).body);
  assert.match(panel, /Everyone signed: 12 months/);
  assert.match(panel, /Countersign the renewal/);
  const offer = String(render(as('avery'), `/renewals?open=${hid('Jordan Ellis')}&ptab=renewal`).body);
  assert.match(offer, /name="rent12" type="text" value="1450.00"/);
  assert.match(offer, /Send the offer/);
  // The leasing agent drafts offers but doesn't countersign; the accountant sees no renewals at all.
  const kimMorgan = String(render(as('kim'), `/renewals?open=${hid('Morgan Diaz')}&ptab=renewal`).body);
  assert.match(kimMorgan, /Send a reminder/);
  assert.equal(render(as('lena'), '/renewals').status, 403);
  assert.match(String(render(as('avery'), '/').body), /Jamie(&#39;|')s renewal is signed/);
});

test('an offer goes out, everyone signs the same term, and the countersignature queues the new lease', () => {
  const id = hid('Jordan Ellis');
  assert.match(act('lena', 'send_renewal', { id, back: '/renewals', rent12: '1450' }).err ?? '', /accountant can't/);
  assert.match(act('kim', 'send_renewal', { id, back: '/renewals', rent6: '1500' }).err ?? '', /12-month option/);
  assert.match(act('kim', 'send_renewal', { id, back: '/renewals', rent12: '1450', rent6: '1500', rent0: '', respondBy: '2027-01-20' }).ok ?? '', /sent to Jordan Ellis/);
  const r = h('Jordan Ellis').renewal!;
  assert.equal(r.status, 'offered');
  assert.deepEqual(r.options.map((o) => o.months), [12, 6], 'a cleared rent leaves that option out');
  assert.equal(r.respondBy, '2027-01-20');
  assert.match(act('kim', 'send_renewal', { id, back: '/renewals', rent12: '1450' }).err ?? '', /already out/);

  // The resident sees the offer with all-in prices and signs.
  const mine = String(render(ctx, `/renter/${id}`).body);
  assert.match(mine, /Want to stay\? Pick how long/);
  assert.match(mine.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), /12 months \$1,470 a month, all in · \$25 more than now/);
  assert.match(act('kim', 'renew', { id, back: `/renter/${id}`, term: '6', signer: 'Jordan Ellis', typed: 'Jordan', agree: 'yes' }).err ?? '', /Type your full name/);
  assert.match(act('kim', 'renew', { id, back: `/renter/${id}`, term: '6', signer: 'Jordan Ellis', typed: 'jordan ellis', agree: 'yes' }).ok ?? '', /office countersigns next/);
  assert.equal(h('Jordan Ellis').renewal!.status, 'signed');

  // The leasing agent can't countersign; the manager can, and the change is queued to Yardi.
  assert.match(act('kim', 'countersign_renewal', { id, back: '/renewals' }).err ?? '', /can't do that/);
  assert.match(act('dev', 'countersign_renewal', { id, back: '/renewals' }).ok ?? '', /renewed/);
  const done = h('Jordan Ellis').renewal!;
  assert.equal(done.status, 'renewed');
  assert.equal(done.newStart, '2027-03-01');
  assert.equal(done.newEnd, '2027-08-31');
  const row = ctx.store.db.prepare('SELECT request, status FROM outbox WHERE id = ?').get(done.writeBackId!) as { request: string; status: string };
  const req = JSON.parse(row.request);
  assert.equal(req.op, 'renew_lease');
  assert.equal(req.payload.rentCents, 150000);
  assert.equal(req.payload.term, '6 months');
  assert.equal(renewalBucket(ctx.x, h('Jordan Ellis')), 'renewed');
  assert.match(String(render(ctx, `/renter/${id}`).body), /Your renewal/);
});

test('a couple must both sign, and for the same term', () => {
  // The sample couple, Sam and Riley, with time moved forward into their window.
  const sam = hid('Sam Patel and Riley Chen');
  const later = { ...ctx.x, today: '2027-04-01', now: () => '2027-04-01T10:00' };
  assert.equal(renewalBucket(later, ctx.x.ops.get(sam)!), 'to_offer');
  sendRenewal(later, sam, renewalDraft(later, ctx.x.ops.get(sam)!).options, 'Kim Alvarez');
  acceptRenewal(later, sam, 12, 'Sam Patel', 'Sam Patel', true);
  assert.equal(ctx.x.ops.get(sam)!.renewal!.status, 'offered', 'one of two signed is not done');
  assert.throws(() => acceptRenewal(later, sam, 6, 'Riley Chen', 'Riley Chen', true), /same term/);
  assert.throws(() => countersignRenewal(later, sam, 'Dev Patel'), /Still waiting on Riley Chen/);
  acceptRenewal(later, sam, 12, 'Riley Chen', 'Riley Chen', true);
  assert.equal(ctx.x.ops.get(sam)!.renewal!.status, 'signed');
});

test('notice and withdrawing', () => {
  const id = hid('Morgan Diaz');
  assert.throws(() => giveNotice(ctx.x, id, '2026-12-01', '', 'renter', 'Morgan Diaz'), /passed/);
  giveNotice(ctx.x, id, '2027-01-31', 'Moving closer to work', 'renter', 'Morgan Diaz');
  assert.equal(renewalBucket(ctx.x, h('Morgan Diaz')), 'moving_out');
  assert.match(nextStep(ctx.x, h('Morgan Diaz'))!.title, /moves out Jan 31, 2027/);
  assert.match(String(render(ctx, `/renter/${id}`).body), /Moving out/);
  withdrawRenewal(ctx.x, id, 'Kim Alvarez');
  assert.equal(renewalBucket(ctx.x, h('Morgan Diaz')), 'to_offer', 'after a mistaken notice, the lease is back to needing an offer');
});

test('a signed-in resident can sign and give notice for their own home only', () => {
  const cookieFor = (email: string) => {
    const o = serve(ctx, gate, { method: 'POST', url: '/signin', headers: { host: 'app.test' }, body: new URLSearchParams({ email, password: 'demo' }).toString(), ip: '9.9.9.9' });
    return ([] as string[]).concat(o.headers?.['Set-Cookie'] ?? []).map((c) => c.split(';')[0]).find((c) => c.startsWith('hairent_session='))!;
  };
  const taylor = h('Taylor Nguyen');
  sendRenewal(ctx.x, taylor.id, renewalDraft(ctx.x, taylor).options, 'Kim Alvarez');
  const ck = cookieFor(taylor.email!);
  // Opening the home marks the offer as seen; a staff preview doesn't.
  serve(ctx, gate, { method: 'GET', url: `/renter/${taylor.id}`, headers: { cookie: ck, host: 'app.test' } });
  assert.ok(h('Taylor Nguyen').renewal!.viewedAt);
  const other = hid('Pat Kim');
  const no = serve(ctx, gate, { method: 'POST', url: '/do/give_notice', headers: { cookie: ck, host: 'app.test' }, body: new URLSearchParams({ id: other, back: `/renter/${other}`, moveOut: '2027-05-31' }).toString() });
  assert.equal(no.status, 403);
  const yes = serve(ctx, gate, { method: 'POST', url: '/do/renew', headers: { cookie: ck, host: 'app.test' }, body: new URLSearchParams({ id: taylor.id, back: `/renter/${taylor.id}`, term: '12', signer: 'Taylor Nguyen', typed: 'Taylor Nguyen', agree: 'yes' }).toString() });
  assert.equal(yes.status, 303);
  assert.equal(h('Taylor Nguyen').renewal!.status, 'signed');
});

test('staff cannot sign for a resident from the company side', () => {
  const id = hid('Casey Morgan');
  assert.match(act('avery', 'renew', { id, back: '/renewals', term: '12', signer: 'Casey Morgan', typed: 'Casey Morgan', agree: 'yes' }).err ?? '', /sign their own renewal/);
  assert.match(act('avery', 'sign', { id, back: '/leasing', signer: 'Casey Morgan', typed: 'Casey Morgan', agree: 'yes' }).err ?? '', /sign their own lease/);
});
