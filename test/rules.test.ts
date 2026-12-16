import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ncDepositCapCents, ncLateFeeCapCents, proratedRentCents, screen, leasePacket, adverseActionNotice, addMonths, addDays, fullMonthlyCents, cardFeeCents } from '../src/ops/rules.ts';

test('NC deposit limits follow the lease length', () => {
  assert.equal(ncDepositCapCents('fixed', 150000), 300000);          // 2 months
  assert.equal(ncDepositCapCents('month_to_month', 150000), 225000); // 1.5 months
  assert.equal(ncDepositCapCents('weekly', 130000), 60000);           // 2 weeks
});

test('NC late fee cap is the greater of $15 or 5% of rent', () => {
  assert.equal(ncLateFeeCapCents(150000), 7500);
  assert.equal(ncLateFeeCapCents(20000), 1500);
});

test('first month is prorated by days lived there', () => {
  assert.equal(proratedRentCents(160000, '2026-12-01'), 160000);
  assert.equal(proratedRentCents(160000, '2026-12-20'), Math.round(160000 * 12 / 31));
  assert.equal(proratedRentCents(155000, '2027-02-15'), Math.round(155000 * 14 / 28));
});

test('dates roll over months and years', () => {
  assert.equal(addMonths('2027-01-02', 12), '2028-01-02');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('full monthly price includes every monthly fee, and card fees are shown', () => {
  assert.equal(fullMonthlyCents(160000), 162000);
  assert.equal(cardFeeCents(100000), 2950);
});

test('screening applies the written rules the same way every time', () => {
  const base = { rentCents: 200000, creditScore: 700, evictionsInLookback: 0, hasGuarantor: false };
  assert.equal(screen({ ...base, monthlyIncomeCents: 600000 }).decision, 'approve');
  assert.equal(screen({ ...base, monthlyIncomeCents: 540000 }).decision, 'conditional');
  assert.equal(screen({ ...base, monthlyIncomeCents: 400000 }).decision, 'deny');
  assert.equal(screen({ ...base, monthlyIncomeCents: 400000, hasGuarantor: true }).decision, 'conditional');
  assert.equal(screen({ ...base, monthlyIncomeCents: 600000, creditScore: 620 }).decision, 'conditional');
  assert.equal(screen({ ...base, monthlyIncomeCents: 600000, creditScore: 580 }).decision, 'deny');
  assert.equal(screen({ ...base, monthlyIncomeCents: 600000, evictionsInLookback: 1 }).decision, 'deny');
});

test('a denial notice has every part federal law asks for', () => {
  const r = screen({ rentCents: 200000, monthlyIncomeCents: 400000, creditScore: 640, evictionsInLookback: 0, hasGuarantor: false });
  const n = adverseActionNotice('Test Person', r, 640, '2026-12-16');
  for (const part of ['Sample Screening Co.', '(800) 555-0100', 'did not make this decision', '60 days', 'dispute', '640']) assert.ok(n.includes(part), part);
});

test('the lease packet adds the documents each home and household needs', () => {
  const keys = (o: Parameters<typeof leasePacket>[0]) => leasePacket(o).map((d) => d.key);
  assert.ok(keys({ yearBuilt: 1974, pets: 0, vehicles: 0 }).includes('lead'));
  assert.ok(!keys({ yearBuilt: 1998, pets: 0, vehicles: 0 }).includes('lead'));
  assert.ok(keys({ yearBuilt: 2009, pets: 1, vehicles: 2 }).includes('pet'));
  assert.ok(keys({ yearBuilt: 2009, pets: 1, vehicles: 2 }).includes('parking'));
});
