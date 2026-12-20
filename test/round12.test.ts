// Round 12: vendor invoices. Every bill is checked against its work order and the vendor's
// agreed rates; anything that doesn't match waits for the office, which approves it with a
// reason, sends it back, or voids it; accounting pays approved bills (simulated). Approved
// bills feed the owner statement, turn bills show on the turn, and both steps are queued
// back to the system that owns the property. AI reads messy bills and takes a second look.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebDemo, render, post } from '../src/web.ts';
import type { WebContext, Out } from '../src/web.ts';
import { findUser } from '../src/auth/roles.ts';
import { work } from '../src/ops/maintenance.ts';
import { invoices, invoiceFor, readBill, flags, pay, billableHours, repairsFor, vendorSummary, turnSpend } from '../src/ops/invoices.ts';
import { ownerStatements } from '../src/web/accounting.ts';
import type { AiProvider } from '../src/ai/provider.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
before(async () => { ctx = await loadWebDemo(); });
after(() => ctx.close());
const as = (id: string): WebContext => ({ ...ctx, user: findUser(id)! });
const msg = (o: Out) => { const u = new URL(String(o.headers!.Location), 'http://local'); return { ok: u.searchParams.get('ok'), err: u.searchParams.get('err'), to: u.pathname }; };
const act = (who: string, action: string, fields: Record<string, string>) => msg(post(as(who), `/do/${action}`, new URLSearchParams(fields).toString()));
const page = (who: string, path: string) => render(as(who), path);
const text = (b: unknown) => String(b).replace(/<style[\s\S]*?<\/style>/, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
const inv = (id: string) => invoices(ctx.x).get(id)!;
const keys = (id: string, tone: string) => inv(id).checks.filter((k) => k.tone === tone).map((k) => k.key).sort();
const outbox = (op: string) => (ctx.x.store.db.prepare('SELECT COUNT(*) AS n FROM outbox WHERE request LIKE ?').get(`%"op":"${op}"%`) as { n: number }).n;

test('the sample bills come out of the checks the way a careful office would sort them', () => {
  assert.equal(invoices(ctx.x).all().length, 6);
  assert.equal(inv('i1').status, 'review');
  assert.deepEqual(keys('i1', 'warn'), ['limit'], 'the water heater is only over the job limit');
  assert.deepEqual(keys('i2', 'bad'), ['duplicate'], 'the same bill typed in by the office is caught as a copy');
  assert.equal(inv('i3').status, 'paid');
  assert.deepEqual(keys('i4', 'bad'), ['rate']);
  assert.deepEqual(keys('i4', 'warn'), ['hours', 'limit']);
  assert.equal(inv('i4').fairCents, 8500 + Math.round(billableHours(95) * 11000) + 2400, 'the agreed trip, the job clock at the agreed rate, the filter');
  assert.equal(inv('i5').status, 'approved');
  assert.equal(inv('i6').turnId, 't2');
  assert.equal(flags(inv('i3')).length, 0, 'a clean bill was approved on its own');
  assert.match(text(render(as('avery'), '/?tab=needs').body), /Review 3 vendor invoices \$1,354\.00 in all; Polar Air HVAC PA-10466: Labor at \$135\.00 an hour/, 'Today leads with the worst mismatch, not the copy');
});

test('quarter hours with a one-hour minimum', () => {
  assert.equal(billableHours(20), 1);
  assert.equal(billableHours(95), 1.75);
  assert.equal(billableHours(120), 2);
});

test('the reader pulls lines from a pasted bill and lists what it couldn\'t read', () => {
  const r = readBill(`Bright Line Plumbing\nInvoice #: BL-2300\nDate: 12/14/2026\nLabor 2.5 hrs @ $95.00   $237.50\nService call  $65.00\nFill valve and flapper  $32.00\nSubtotal $334.50\nTax $2.10\nTotal due $336.60\nLabor, second visit .... one hour`);
  assert.equal(r.number, 'BL-2300');
  assert.equal(r.date, '2026-12-14');
  assert.deepEqual(r.lines.map((l) => [l.kind, l.cents]), [['labor', 23750], ['trip', 6500], ['parts', 3200]]);
  assert.equal(r.lines[0].hours, 2.5);
  assert.equal(r.lines[0].rateCents, 9500);
  assert.equal(r.taxCents, 210);
  assert.equal(r.totalCents, 33660);
  assert.deepEqual(r.unread, ['Labor, second visit .... one hour'], 'a charge with no amount it can read is flagged, not dropped');
  assert.equal(readBill('No invoice # given\nTotal 10.00').number, undefined, 'a word after "invoice" isn\'t an invoice number');
});

test('approving: a copy is blocked, a mismatch needs a reason, a warning only needs the OK', () => {
  assert.match(act('ray', 'inv_approve', { id: 'i2' }).err ?? '', /second copy/);
  assert.match(act('ray', 'inv_approve', { id: 'i4' }).err ?? '', /Say why/);
  assert.match(act('acme', 'inv_approve', { id: 'i1' }).err ?? '', /Only the maintenance office/, 'a vendor can\'t approve its own bill');
  assert.match(act('lena', 'inv_approve', { id: 'i1' }).err ?? '', /Only the maintenance office/, 'accounting pays, the office approves');
  assert.match(act('ray', 'inv_approve', { id: 'i1' }).ok ?? '', /Approved \$420/);
  assert.equal(inv('i1').approvedBy, 'Ray Ortiz');
  assert.equal(work(ctx.x).get('w8')!.invoiceApproved, true, 'the work order sees the approval, so it can close');
  assert.ok(act('ray', 'inv_void', { id: 'i2', reason: 'Second copy of BL-2291' }).ok);
  assert.equal(inv('i2').status, 'void');
});

test('the owner statement takes off approved bills only, and notes the ones still in review', () => {
  const oak = ownerStatements(as('avery')).find((s) => s.propertyId === 'oakridge-export/property/oak1')!;
  assert.ok(oak.repairs.some((r) => /Only lukewarm water · Bright Line Plumbing/.test(r.title) && r.cents === 42000), 'I1, now approved');
  assert.equal(oak.repairsCents, repairsFor(ctx.x, oak.propertyId, oak.month).reduce((s, r) => s + r.cents, 0));
  assert.equal(oak.netCents, oak.collectedCents - oak.feeCents - oak.leasingFeesCents - oak.repairsCents - oak.markupCents);
  const maple = ownerStatements(as('avery')).find((s) => s.propertyId === 'triangle-rentvine/property/11')!;
  assert.equal(maple.pending, 1, 'the furnace tune-up waits for review');
  assert.equal(maple.pendingCents, 51400);
  assert.ok(!maple.repairs.some((r) => /Furnace tune-up/.test(r.title)), 'and isn\'t taken off yet');
  assert.match(text(page('avery', '/accounting?tab=owners').body), /1 vendor invoice for \$514\.00 still in review/);
});

test('sent back with a reason and an offer, the vendor corrects it, and the corrected bill passes', () => {
  assert.match(act('ray', 'inv_dispute', { id: 'i4', reason: 'Our rate with you is $110 an hour and the clock shows 1 hr 35 min.', offer: '301.50' }).ok ?? '', /Sent back to Polar Air HVAC/);
  assert.equal(inv('i4').status, 'disputed');
  assert.equal(inv('i4').offerCents, 30150);
  assert.match(text(page('polar', '/work/w12').body), /Our rate with you is \$110/, 'the vendor sees why on the job');
  assert.match(act('acme', 'inv_correct', { id: 'i4', number: 'X', invoice: '1' }).err ?? '', /Only the vendor/);
  const r = act('polar', 'inv_correct', { id: 'i4', number: 'PA-10466-R', trip: '85', hours: '1.5', rate: '110', parts: '24', partsWhat: 'Pleated filter' });
  assert.match(r.ok ?? '', /approved/, r.err ?? '');
  assert.equal(inv('i4').status, 'replaced');
  const fixed = invoiceFor(ctx.x, 'w12')!;
  assert.equal(fixed.replaces, 'i4');
  assert.equal(fixed.totalCents, 8500 + 16500 + 2400);
  assert.equal(fixed.status, 'approved');
});

test('a vendor finishing a job sends an itemized bill, and a clean one is approved on its own', () => {
  assert.ok(act('acme', 'wo_start', { id: 'w4', back: '/work/w4' }).ok);
  const r = act('acme', 'wo_finish', { id: 'w4', back: '/work/w4', resolution: 'Replaced the fill valve and flapper.', minutes: '50', number: 'BL-2310', trip: '65', hours: '1', rate: '95', parts: '30', partsWhat: 'Fill valve and flapper', receipt: '27.50' });
  assert.match(r.ok ?? '', /Marked fixed\. Invoice BL-2310 for \$190\.00 approved/, r.err ?? '');
  const i = invoiceFor(ctx.x, 'w4')!;
  assert.equal(i.source, 'portal');
  assert.equal(i.approvedBy, 'Automatic: every check passed');
  assert.equal(work(ctx.x).get('w4')!.invoiceCents, 19000);
  assert.match(act('acme', 'inv_correct', { id: i.id, invoice: '200' }).err ?? '', /sent back/, 'only a bill the office sent back can be corrected');
});

test('a bill above the agreed rate waits for the office and tells the vendor so', () => {
  // w9 is the heat pump job sent to Polar Air; finish it with a higher rate than agreed.
  assert.ok(act('polar', 'wo_accept', { id: 'w9', back: '/work/w9' }).ok);
  assert.ok(act('polar', 'wo_start', { id: 'w9', back: '/work/w9' }).ok);
  const r = act('polar', 'wo_finish', { id: 'w9', back: '/work/w9', resolution: 'Tightened the fan shroud.', minutes: '60', number: 'PA-10500', hours: '1', rate: '140' });
  assert.match(r.ok ?? '', /office will look at it first: labor above the agreed rate/, r.err ?? '');
  const i = invoiceFor(ctx.x, 'w9')!;
  assert.equal(i.status, 'review');
  assert.match(act('polar', 'wo_finish', { id: 'w9', back: '/work/w9', resolution: 'x', invoice: '100' }).err ?? '', /.+/, 'a finished job can\'t be billed twice through the finish form');
});

test('paying: accounting pays approved bills; whoever approved a bill can\'t also pay it', () => {
  const before = outbox('vendor_payment');
  assert.ok(act('avery', 'inv_approve', { id: invoiceFor(ctx.x, 'w9')!.id, note: 'Emergency rate on a Sunday, agreed by phone.' }).ok);
  const mine = invoiceFor(ctx.x, 'w9')!.id;
  assert.throws(() => pay(ctx.x, [mine], 'Avery Stone', 'ach'), /You approved PA-10500, so someone else has to pay it/);
  assert.match(act('ray', 'inv_pay', { ids: 'i1', method: 'ach' }).err ?? '', /can't|not/i, 'the maintenance office doesn\'t pay');
  const r = act('lena', 'inv_pay', { ids: 'i1', method: 'check' });
  assert.match(r.ok ?? '', /Paid|paid/, r.err ?? '');
  assert.equal(inv('i1').status, 'paid');
  assert.equal(inv('i1').method, 'check');
  assert.match(inv('i1').paidRef ?? '', /^SIM-/, 'the payment is simulated');
  assert.equal(outbox('vendor_payment'), before + 1, 'and queued back to the property\'s system');
  assert.match(act('lena', 'inv_pay', { ids: 'i1', method: 'ach' }).err ?? '', /.+/, 'a paid bill can\'t be paid twice');
  assert.match(act('ray', 'inv_void', { id: 'i1', reason: 'oops' }).err ?? '', /paid/i);
  assert.ok(outbox('vendor_bill') >= 3, 'approvals go back too');
});

test('who sees what', () => {
  assert.equal(page('lena', '/invoices').status ?? 200, 200);
  assert.equal(page('lena', '/work').status, 403, 'accounting pays bills but doesn\'t run the repair board');
  assert.equal(page('kim', '/invoices').status, 403);
  assert.equal(page('acme', '/invoices').status, 403, 'vendors see their own bills on their jobs, not the office list');
  assert.equal(page('acme', '/invoices/i5').status, 403);
  assert.match(text(page('acme', '/work').body), /BL-2274/, 'a vendor sees its own invoices');
  assert.doesNotMatch(text(page('acme', '/work').body), /PA-10418/, 'and not another vendor\'s');
  assert.doesNotMatch(text(page('polar', '/work/w12').body), /office only|for the office to look at/, 'office notes stay with the office');
  assert.equal(page('dev', '/invoices/i5').status, 200, 'Oak Ridge is Dev\'s');
  assert.equal(page('dev', '/invoices/i3').status, 403, 'Pat Kim\'s AC is at a property Dev doesn\'t look after');
  const nav = text(page('lena', '/').body);
  assert.match(nav, /Vendor invoices/);
  assert.doesNotMatch(nav, /Coming next/);
});

test('turn bills on the turn, vendor totals on the vendors tab, and the to-dos on Today', () => {
  assert.deepEqual(turnSpend(ctx.x, 't2'), { cents: 21700, count: 1, open: 0 });
  assert.match(text(page('ray', '/turns/t2').body), /Vendor bills \$217\.00 on 1 invoice/);
  const v = vendorSummary(ctx.x).find((s) => s.vendorId === 'polar')!;
  assert.ok(v.flagged >= 2 && v.heldBackCents > 0, 'Polar Air\'s overcharge is counted');
  assert.match(text(page('ray', '/invoices?tab=vendors').body), /\$110\.00 an hour/);
  assert.match(text(page('avery', '/?tab=needs').body), /Pay \d approved vendor invoices? \$/, 'Avery approves and pays, so sees what is left to pay');
  assert.match(text(page('lena', '/?tab=money').body), /Pay \d approved vendor invoice/);
  assert.doesNotMatch(text(page('kim', '/').body), /vendor invoice/);
});

test('the office enters a bill that came by email; AI reads what the reader couldn\'t, and only the office can use it', async () => {
  const calls: string[] = [];
  const fake: AiProvider = { name: 'Fake', available: true, json: async (r) => {
    calls.push(r.system.slice(0, 12));
    if (r.system.startsWith('You read')) return { ok: true, json: { number: 'BL-3001', lines: [{ kind: 'labor', description: 'Labor', hours: 1, rate: 95, amount: 95 }, { kind: 'trip', description: 'Service call', amount: 65 }, { kind: 'parts', description: 'Drain snake rental', amount: 18 }, { kind: 'rocket', description: 'bad', amount: 5 }], tax: 0, total: 178 } };
    return { ok: true, json: { summary: 'Looks normal for a clogged drain.', concerns: [{ text: 'A snake rental is unusual for a plumber who owns one.', kind: 'price' }, { text: 'no kind', kind: 'nope' }] } };
  } };
  const original = ctx.x.ai;
  (ctx.x as { ai?: AiProvider }).ai = fake;
  // W13's bill is already approved, so this is a second bill for the same job: the copy check stays quiet because the total differs.
  const r = act('ray', 'inv_enter', { wo: 'w13', text: 'Bright Line Plumbing\nNo invoice # given\nLabor one hour .......... ninety five\nService call 65.00\nDrain snake rental 18.00\nTOTAL DUE $178.00' });
  assert.match(r.ok ?? '', /Couldn't read 1 line; check the bill\. AI is reading it too\./, r.err ?? '');
  const id = r.to.split('/').pop()!;
  assert.ok(keys(id, 'warn').includes('unread'));
  assert.ok(keys(id, 'bad').includes('math'), 'the line it missed shows up in the math');
  await new Promise((res) => setTimeout(res, 20));
  const i = inv(id);
  assert.equal(i.aiRead!.lines.length, 3, 'a line of an unknown kind is dropped');
  assert.equal(i.ai!.concerns.length, 1, 'a concern of an unknown kind is dropped');
  assert.equal(i.status, 'review', 'the AI never approves or changes a bill by itself');
  assert.equal(i.lines.length, 2);
  assert.match(text(page('ray', `/invoices/${id}`).body), /The AI read the bill as 3 lines, \$178\.00/);
  assert.match(act('lena', 'inv_ai_read', { id }).err ?? '', /Only the maintenance office/, 'accounting can\'t change the lines');
  const u = act('ray', 'inv_ai_read', { id });
  assert.match(u.ok ?? '', /Using the AI's reading: 3 lines, \$178\.00/, u.err ?? '');
  assert.equal(inv(id).number, 'BL-3001', 'the AI found the number the reader didn\'t');
  assert.ok(!keys(id, 'bad').includes('math') && !keys(id, 'warn').includes('unread'), 'the checks ran again on the new lines');
  assert.ok(calls.some((c) => c.startsWith('You read')) && calls.some((c) => c.startsWith('You review')));
  // With the AI failing, the bill still goes through the checks and says why AI didn't help.
  const broken: AiProvider = { name: 'Fake', available: true, json: async () => ({ ok: false, reason: 'The AI service answered 401.' }) };
  (ctx.x as { ai?: AiProvider }).ai = broken;
  const r2 = act('ray', 'inv_enter', { wo: 'w8', text: 'Invoice BL-2999\nLabor 1 hr @ $95.00 $95.00\nsomething odd, replaced part, ask Joe\nTotal $95.00' });
  await new Promise((res) => setTimeout(res, 20));
  const i2 = inv(r2.to.split('/').pop()!);
  assert.match(i2.aiSkipped ?? '', /401/);
  assert.match(i2.aiReadSkipped ?? '', /401/);
  (ctx.x as { ai?: AiProvider }).ai = original;
});
