// The renter lifecycle end to end: tour, application, screening, lease, move-in, rent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadDemo } from '../src/demo-data.ts';
import type { DemoData } from '../src/demo-data.ts';
import {
  makeOps, availability, createInquiry, bookTour, markTour, submitApplication, sendLease, sign, countersign, completeItem,
  handOverKeys, pay, balance, lateFeeIssues, nextStep, unitInfo, WorkflowError,
} from '../src/ops/leasing.ts';
import type { Ops } from '../src/ops/leasing.ts';
import { seedWorkflows } from '../src/ops/seed.ts';
import { proratedRentCents, FEES } from '../src/ops/rules.ts';

let demo: DemoData;
let x: Ops;
before(async () => { demo = await loadDemo(); x = makeOps(demo.store, demo.today); seedWorkflows(x); });
after(() => demo.close());

const pending = (op: string) => demo.store.db.prepare("SELECT connector_id, request FROM outbox WHERE status = 'pending'").all()
  .map((r) => r as { connector_id: string; request: string }).filter((r) => JSON.parse(r.request).op === op);

test('the sample renters land at every stage', () => {
  const stages = x.ops.all().map((h) => h.stage);
  for (const s of ['inquiry', 'tour_booked', 'toured', 'approved', 'applied', 'lease_sent', 'moving_in', 'resident']) assert.ok(stages.includes(s as never), s);
  const maya = x.ops.all().find((h) => h.name === 'Maya Thompson')!;
  assert.equal(nextStep(x, maya)?.urgency, 'now', 'an unanswered inquiry is the most urgent thing');
});

test('available homes skip holdovers and show who is holding a home', () => {
  const a = availability(x);
  assert.ok(!a.some((u) => u.label.includes('A2')), 'a lease past its end date with the renter still there is not available');
  assert.ok(a.find((u) => u.label.includes('B1'))?.heldBy, 'B1 is held by the renter moving in');
});

test('a new renter goes from tour to resident', () => {
  const open = availability(x).find((u) => !u.heldBy && u.availableFrom <= '2027-02-01')!;
  assert.ok(open, 'there is a home nobody is holding');
  const info = unitInfo(x, open.unitId)!;
  let h = createInquiry(x, { name: 'Test Renter', email: 'test.renter@example.com', source: 'Website', unitId: open.unitId, tour: { at: '2026-12-18T10:00', kind: 'self_guided' } });
  assert.equal(h.stage, 'tour_booked');
  h = markTour(x, h.id, 'done');
  h = submitApplication(x, h.id, { coApplicants: [], monthlyIncomeCents: info.rentCents * 4, incomeCheck: 'payroll_link', pets: [], vehicles: 1, occupants: 0,
    consent: true, report: { creditScore: 720, evictionsInLookback: 0 } });
  assert.equal(h.stage, 'approved', 'meets every rule with verified income, so it is approved without waiting');
  const start = open.availableFrom > demo.today ? open.availableFrom : '2026-12-28';
  h = sendLease(x, h.id, { startDate: start, rentCents: info.rentCents, depositCents: info.rentCents, term: 'fixed', months: 12 }, 'Kim');
  assert.throws(() => sign(x, h.id, 'Test Renter', 'Someone Else', true), WorkflowError, 'typed name has to match');
  assert.throws(() => sign(x, h.id, 'Test Renter', 'Test Renter', false), WorkflowError, 'has to agree to sign electronically');
  h = sign(x, h.id, 'Test Renter', 'test renter', true);
  const leasesBefore = pending('create_lease').length;
  h = countersign(x, h.id, 'Kim');
  assert.equal(h.stage, 'moving_in');
  assert.equal(pending('create_lease').length, leasesBefore + 1, 'the new lease is queued back to the system that owns the home');
  assert.equal(pending('create_lease').at(-1)!.connector_id, info.connectorId);

  const owed = balance(x, h).owedCents;
  assert.equal(owed, info.rentCents + proratedRentCents(info.rentCents, start) + FEES.adminCents, 'deposit, first month and admin fee, nothing hidden');
  assert.throws(() => handOverKeys(x, h.id, 'Kim'), WorkflowError, 'keys wait for the renter steps');
  const paysBefore = pending('post_payment').length;
  h = pay(x, h.id, 'bank');
  assert.equal(pending('post_payment').length, paysBefore + 1, 'the payment is queued back too');
  assert.equal(balance(x, h).owedCents, 0);
  assert.ok(h.moveIn!.find((i) => i.key === 'funds')!.doneAt, 'paying finishes the money step');
  assert.throws(() => completeItem(x, h.id, 'insurance', '', 'renter'), WorkflowError, 'insurance needs the company and policy');
  completeItem(x, h.id, 'insurance', 'Example Mutual, policy 1', 'renter');
  completeItem(x, h.id, 'electric', 'Duke Energy, conf. 1', 'renter');
  completeItem(x, h.id, 'inspection', 'Kitchen: fine', 'renter');
  h = handOverKeys(x, h.id, 'Kim');
  assert.equal(h.stage, 'resident');
});

test('a deposit over the NC limit is stopped before the lease goes out', () => {
  const ben = x.ops.all().find((h) => h.name === 'Ben Carter')!;
  assert.equal(ben.stage, 'approved');
  assert.throws(() => sendLease(x, ben.id, { startDate: '2027-01-01', rentCents: 182500, depositCents: 400000, term: 'fixed' }, 'Kim'), /North Carolina's limit/);
});

test('booking a tour in the past is refused', () => {
  const maya = x.ops.all().find((h) => h.name === 'Maya Thompson')!;
  assert.throws(() => bookTour(x, maya.id, '2026-12-01T10:00', 'in_person', 'staff'), WorkflowError);
});

test('late fees over the NC limit in a connected system are flagged', () => {
  const issues = lateFeeIssues(x);
  const chris = issues.find((i) => i.residents.includes('Chris Romero'));
  assert.ok(chris, 'the $100 fee on $1,350 rent is over the limit');
  assert.equal(chris.feeCents, 10000);
});
