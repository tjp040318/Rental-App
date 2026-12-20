// Round 13: ready to demo. Changes are saved and a reset starts over; the sample's dates move to
// the current month; each property is Connected or Running on HaiRent; a property moves off Yardi
// through its report exports, a check of every balance, the owner's decisions and a cutover; the
// owner's Today shows the team; a demo guide walks one story.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWebDemo, render, post, resetDemo } from '../src/web.ts';
import type { WebContext, Out } from '../src/web.ts';
import { findUser } from '../src/auth/roles.ts';
import { shiftText, monthsToShift, shiftIso } from '../src/demo-clock.ts';
import { moves, systemOf, runsOnHaiRent } from '../src/ops/moves.ts';
import { parseMultipart } from '../src/web/moves.ts';
import { balance } from '../src/ops/leasing.ts';
import { work } from '../src/ops/maintenance.ts';
import type { Lease, LedgerEntry } from '../src/model.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
before(async () => { ctx = await loadWebDemo(); });
after(() => ctx.close());
const as = (id: string): WebContext => ({ ...ctx, user: findUser(id)! });
const msg = (o: Out) => { const u = new URL(String(o.headers!.Location), 'http://local'); return { ok: u.searchParams.get('ok'), err: u.searchParams.get('err'), to: u.pathname }; };
const act = (who: string, action: string, fields: Record<string, string> | [string, string][]) => msg(post(as(who), `/do/${action}`, new URLSearchParams(fields).toString()));
const text = (b: unknown) => String(b).replace(/<style[\s\S]*?<\/style>/, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const page = (who: string, path: string) => render(as(who), path);
const OAK = 'oakridge-export/property/oak1';
const outbox = (status: string) => (ctx.x.store.db.prepare('SELECT COUNT(*) AS n FROM outbox WHERE status = ?').get(status) as { n: number }).n;

test('sample dates move by whole months, so the 16th stays the 16th and weekdays are worked out again', () => {
  assert.equal(monthsToShift('2026-12-16', '2026-12-20'), 0);
  assert.equal(monthsToShift('2026-12-16', '2027-01-10'), 0, 'not yet the 16th, so it stays a month back');
  assert.equal(monthsToShift('2026-12-16', '2027-03-16'), 3);
  assert.equal(shiftIso('2026-12-31T09:00', 2), '2027-02-28T09:00', 'a day past the month\'s end becomes its last day');
  assert.equal(shiftText('Due 2026-12-30; billed 12/14/2026; Visit Fri, Dec 11, 1 PM; Marked fixed Dec 11, 2026; December 2026', 1),
    'Due 2027-01-30; billed 01/14/2027; Visit Mon, Jan 11, 1 PM; Marked fixed Jan 11, 2027; January 2027');
  assert.equal(shiftText('May 3 people came', 0), 'May 3 people came');
});

test('a demo seeded later reads the same, a few months on', async () => {
  const later = await loadWebDemo({ realToday: '2027-03-20' });
  try {
    assert.equal(later.today, '2027-03-16');
    const t = (c: WebContext, who: string, p: string) => text(render({ ...c, user: findUser(who)! }, p).body);
    for (const [who, p, re] of [['avery', '/?tab=needs', /21 things are open across the team, 4 of them now/], ['ray', '/invoices', /To review 3 \$1,354\.00/], ['lena', '/accounting', /\$5,600\.00/]] as const) {
      assert.match(t(ctx, who, p), re);
      assert.match(t(later, who, p), re);
    }
    assert.match(t(later, 'avery', '/'), /Today · Mar 16, 2027/);
    assert.doesNotMatch(t(later, 'avery', '/?tab=needs'), /Dec \d+, 2026/, 'nothing still dated December 2026 on Today');
  } finally { later.close(); }
});

test('changes are saved in a file and survive a restart; a reset starts over', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hairent-'));
  const file = join(dir, 'demo.db');
  try {
    let c = await loadWebDemo({ file });
    assert.match(msg(post({ ...c, user: findUser('ray')! }, '/do/inv_dispute', new URLSearchParams({ id: 'i4', reason: 'Our rate is $110 an hour.', back: '/invoices/i4' }).toString())).ok ?? '', /Sent back/);
    c.close();
    c = await loadWebDemo({ file, realToday: '2027-06-20' });
    assert.equal(c.today, '2026-12-16', 'a saved demo keeps its dates until it is reset');
    assert.match(text(render({ ...c, user: findUser('ray')! }, '/invoices/i4').body), /Sent back to Polar Air HVAC/);
    assert.equal(await resetDemo(c, '2027-06-20'), '2027-06-16');
    assert.equal(c.x.today, '2027-06-16');
    assert.doesNotMatch(text(render({ ...c, user: findUser('ray')! }, '/invoices/i4').body), /Sent back to Polar Air HVAC/);
    c.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('only the owner resets the demo, from the demo guide', async () => {
  assert.match(act('lena', 'demo_reset', { back: '/accounting' }).err ?? '', /Only the owner/);
  assert.equal(page('lena', '/demo').status, 403);
  const g = text(page('avery', '/demo').body);
  assert.match(g, /1\. They keep their system/);
  assert.match(g, /3\. Then they move over/);
  assert.match(g, /An overcharge caught as Ray Ortiz/);
});

test('every property starts Connected, and the owner sees which system is its record', () => {
  for (const p of ['oakridge-export/property/oak1', 'triangle-rentvine/property/11']) assert.equal(systemOf(ctx.x, p).mode, 'connected');
  const t = text(page('avery', '/move').body);
  assert.match(t, /Oak Ridge Apartments 6 homes Connected to Yardi/);
  assert.match(t, /Maple Court 3 homes Connected to Rentvine/);
  assert.equal(page('kim', '/move').status, 403);
  assert.equal(page('lena', '/move').status, 403);
  assert.equal(page('ray', '/move').status, 403);
});

test('a multipart upload is read into its fields and one file', () => {
  const B = '----b';
  const body = `--${B}\r\nContent-Disposition: form-data; name="id"\r\n\r\nm1\r\nContent-Disposition: x\r\n--${B}\r\nContent-Disposition: form-data; name="file"; filename="Rent Roll.csv"\r\nContent-Type: text/csv\r\n\r\na,b\r\n1,2\r\n--${B}--\r\n`;
  const r = parseMultipart(body);
  assert.equal(r.fields.get('id'), 'm1\r\nContent-Disposition: x');
  assert.deepEqual(r.file, { name: 'Rent Roll.csv', content: 'a,b\r\n1,2' });
});

test('moving Oak Ridge off Yardi: exports, a check that adds every balance up, two decisions, then the cutover', () => {
  assert.equal(act('lena', 'move_start', { id: OAK, back: '/move' }).err, 'Only the owner moves a property between systems.');
  const s = act('avery', 'move_start', { id: OAK, back: '/move' });
  assert.equal(s.to, '/move/m1');
  assert.equal(act('avery', 'move_start', { id: OAK, back: '/move' }).to, '/move/m1', 'one open move per property');
  // Uploading a report: the columns are checked.
  const up = (name: string, report: string, csv: string) => {
    const B = '----x';
    const body = `--${B}\r\nContent-Disposition: form-data; name="id"\r\n\r\nm1\r\n--${B}\r\nContent-Disposition: form-data; name="back"\r\n\r\n/move/m1\r\n--${B}\r\nContent-Disposition: form-data; name="report"\r\n\r\n${report}\r\n--${B}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n${csv}\r\n--${B}--\r\n`;
    return msg(post(as('avery'), '/do/move_upload', body));
  };
  assert.match(up('Wrong.csv', 'rentroll', 'Foo,Bar\n1,2\n').err ?? '', /doesn't look like the Rent Roll/);
  assert.match(up('Property List.csv', 'properties', 'Property Code,Property Name,Address,City,State,Zip\noak1,Oak Ridge Apartments,100 Oak Ridge Dr,Cary,NC,27519\n').ok ?? '', /Added Property List\.csv/);
  const early = act('avery', 'move_dryrun', { id: 'm1', back: '/move/m1' });
  assert.match(early.ok ?? '', /0 leases.*problems to decide/, 'missing reports stop the move');
  assert.match(act('avery', 'move_sample', { id: 'm1', back: '/move/m1' }).ok ?? '', /Added 10 sample exports/);
  assert.equal(act('avery', 'move_over', [['id', 'm1'], ['back', '/move/m1'], ['asOf', ctx.today]]).err, 'Run the dry run first.', 'a new file means the check runs again');
  assert.match(act('avery', 'move_dryrun', { id: 'm1', back: '/move/m1' }).ok ?? '', /5 leases, 86 ledger lines\. 2 problems to decide/);
  const m = moves(ctx.x).get('m1')!;
  assert.deepEqual(m.dryRun!.problems.filter((p) => p.level === 'blocks').map((p) => p.id), ['balance-L-5003', 'rent-L-5005']);
  assert.deepEqual(m.dryRun!.problems.filter((p) => p.level === 'later').map((p) => p.id).sort(), ['contact-r102', 'doc-L-5004', 'insurance-v11', 'jobvendor-WO-3318', 'taxid-v12', 'vacant-oak1-201']);
  assert.equal(m.dryRun!.amounts.deposits, 862500);
  const t = text(page('avery', '/move/m1').body);
  assert.match(t, /Balances that add up 3 of 5/);
  assert.match(t, /Blake Brooks, unit 202: the Rent Roll says they owe \$150\.00, but the ledger adds up to \$75\.00/);
  assert.equal(runsOnHaiRent(ctx.x, OAK), false, 'the check changes nothing');

  assert.match(act('avery', 'move_over', [['id', 'm1'], ['back', '/move/m1'], ['asOf', ctx.today], ['confirm', 'last-rent'], ['confirm', 'final-export'], ['confirm', 'freeze']]).err ?? '', /Decide the 2 problems/);
  assert.match(act('lena', 'move_decide', { id: 'm1', back: '/move/m1', problem: 'balance-L-5003', choice: 'rentroll' }).err ?? '', /Only the owner/);
  assert.match(act('avery', 'move_decide', { id: 'm1', back: '/move/m1', problem: 'balance-L-5003', choice: 'nope' }).err ?? '', /Pick one of the choices/);
  assert.match(act('avery', 'move_decide', { id: 'm1', back: '/move/m1', problem: 'balance-L-5003', choice: 'rentroll' }).ok ?? '', /1 more to go/);
  assert.match(act('avery', 'move_decide', { id: 'm1', back: '/move/m1', problem: 'rent-L-5005', choice: 'rentroll' }).ok ?? '', /Nothing stops the move/);
  assert.match(act('avery', 'move_over', [['id', 'm1'], ['back', '/move/m1'], ['asOf', ctx.today], ['confirm', 'last-rent']]).err ?? '', /Tick all three/);
  assert.match(act('avery', 'move_over', [['id', 'm1'], ['back', '/move/m1'], ['asOf', '2099-01-01'], ['confirm', 'last-rent'], ['confirm', 'final-export'], ['confirm', 'freeze']]).err ?? '', /today or earlier/);

  const pendingBefore = outbox('pending');
  const jobsBefore = work(ctx.x).all().length;
  const done = act('avery', 'move_over', [['id', 'm1'], ['back', '/move/m1'], ['asOf', ctx.today], ['confirm', 'last-rent'], ['confirm', 'final-export'], ['confirm', 'freeze']]);
  assert.match(done.ok ?? '', /Oak Ridge Apartments runs on HaiRent now\. 87 ledger lines and 2 open jobs came over/, done.err ?? '');
  assert.equal(runsOnHaiRent(ctx.x, OAK), true);
  assert.equal(work(ctx.x).all().length, jobsBefore + 2, 'open Yardi jobs are on the work order board');
  assert.equal(outbox('pending'), pendingBefore, 'the new work orders don\'t queue a write back to Yardi');
  assert.ok(outbox('kept') >= 2);

  // The money after the move: the ledger history replaced the export's open charges, with the decided adjustment.
  const lease = (ext: string) => ctx.x.store.get<Lease>(`oakridge-export/lease/${ext}`)!;
  assert.equal(lease('L-5003').balanceCents, 15000, 'the rent roll\'s $150 was kept, with a $75 adjustment');
  assert.equal(lease('L-5002').balanceCents, 187500);
  const oakLines = ctx.x.store.all<LedgerEntry>('ledger_entry').filter((e) => e.leaseId.startsWith('oakridge-export/lease/'));
  assert.ok(oakLines.every((e) => e.source.system === 'hairent'), 'only the moved history is live for Oak Ridge');
  const sam = ctx.x.ops.all().find((h) => h.name === 'Sam Patel and Riley Chen')!;
  assert.equal(balance(ctx.x, sam).owedCents, 187500, 'what a resident owes reads the same after the move');
  assert.match(text(page('avery', '/move/m1').body), /Blake Brooks: charge of \$75\.00 to match the rent roll/);
  assert.match(text(page('ray', '/invoices?tab=vendors').body), /Vendors on file .*Triangle Turf .*Landscaping Missing/);
});

test('after the move: accounting posts the rent HaiRent now bills, once a month', () => {
  assert.match(text(page('lena', '/accounting').body), /Oak Ridge Apartments : HaiRent bills the rent here/);
  assert.match(act('kim', 'move_rent', { id: OAK, back: '/move/m1', month: '2027-01' }).err ?? '', /Accounting posts the rent/);
  const r = act('lena', 'move_rent', { id: OAK, back: '/accounting', month: '2027-01' });
  assert.match(r.ok ?? '', /Posted January 2027 rent for Oak Ridge Apartments: 4 charges, \$6,525\.00/, r.err ?? '');
  assert.match(act('lena', 'move_rent', { id: OAK, back: '/accounting', month: '2027-01' }).err ?? '', /already posted/);
  const casey = ctx.x.store.all<LedgerEntry>('ledger_entry').find((e) => e.leaseId === 'oakridge-export/lease/L-5005' && e.date === '2027-01-01')!;
  assert.equal(casey.amountCents, 147500, 'the rent the owner decided on, not the recurring charge');
  assert.match(act('lena', 'move_rent', { id: 'triangle-rentvine/property/11', back: '/accounting', month: '2027-01' }).err ?? '', /connected to its old system/);
});

test('a payment at a property that runs on HaiRent is kept here, not queued back', () => {
  const jordan = ctx.x.ops.all().find((h) => h.name === 'Jordan Ellis')!;
  const before = outbox('pending');
  const r = act('lena', 'record_payment', { id: jordan.id, back: '/rent', amount: '100', method: 'check' });
  assert.ok(r.ok, r.err ?? '');
  assert.equal(outbox('pending'), before);
});

test('switching back makes Yardi the record again', () => {
  assert.match(act('avery', 'move_back', { id: OAK, back: '/move/m1' }).ok ?? '', /connected to Yardi again/);
  assert.equal(runsOnHaiRent(ctx.x, OAK), false);
  assert.match(text(page('avery', '/move').body), /Oak Ridge Apartments 6 homes Connected to Yardi/);
});

test('the owner\'s Today groups the team\'s work by area and who it waits on', () => {
  const t = text(page('avery', '/').body);
  assert.match(t, /things are open across the team/);
  assert.match(t, /Leads and tours \d+ Reply to Maya Thompson/);
  assert.match(t, /Vendor bills/);
  assert.match(text(page('kim', '/').body), /things? needs? you today/, 'everyone else keeps their own list');
  assert.doesNotMatch(text(page('avery', '/').body), /Avery Brooks/, 'the resident who shared the owner\'s first name was renamed');
});

test('Accounting no longer says vendor bills and owner statements are still to come', () => {
  const t = text(page('lena', '/accounting').body);
  assert.doesNotMatch(t, /vendor bills, the general ledger and owner statements come next/);
  assert.match(t, /Bank accounts, reconciliation and the general ledger come next/);
});
