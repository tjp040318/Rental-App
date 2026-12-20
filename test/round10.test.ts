// Round 10: move-out and deposit returns. Notice starts a checklist, the keys coming back
// start North Carolina's 30-day clock, the inspection sorts wear from damage, and the
// itemized statement settles the ledger and is queued back to the system that owns the lease.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebDemo, render, post, makeGate, serve } from '../src/web.ts';
import type { WebContext, Gate, Out } from '../src/web.ts';
import { findUser } from '../src/auth/roles.ts';
import { readNote, priceDamage, statementDraft, statementDue, finalDue, moveOutBucket, moveOutTodo, keysBack, recordInspection, setDeposit, addDeduction, sendStatement, readInspectionWithAi } from '../src/ops/moveout.ts';
import { withdrawRenewal } from '../src/ops/renewals.ts';
import { balance } from '../src/ops/leasing.ts';
import { DAMAGE_GUIDE } from '../src/ops/rules.ts';
import type { AiProvider } from '../src/ai/provider.ts';
import type { Ops } from '../src/ops/types.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
let gate: Gate;
before(async () => { ctx = await loadWebDemo(); gate = makeGate(ctx, { demo: true, accountPassword: 'demo' }); });
after(() => ctx.close());
const as = (id: string): WebContext => ({ ...ctx, user: findUser(id)! });
const hid = (name: string) => ctx.x.ops.all().find((h) => h.name === name)!.id;
const h = (name: string) => ctx.x.ops.get(hid(name))!;
const at = (t: string, ai?: AiProvider): Ops => ({ ...ctx.x, now: () => t, today: t.slice(0, 10), ai });
const msg = (o: Out) => { const u = new URL(String(o.headers!.Location), 'http://local'); return { ok: u.searchParams.get('ok'), err: u.searchParams.get('err') }; };
const act = (who: string, action: string, fields: Record<string, string>) => msg(post(as(who), `/do/${action}`, new URLSearchParams(fields).toString()));
const guide = (key: string) => DAMAGE_GUIDE.find((g) => g.key === key)!;

test('the rules tell normal wear from damage, and never charge wear', () => {
  assert.equal(readNote('Faded paint, small nail holes from pictures').reading, 'wear');
  assert.equal(readNote('Carpet worn in the hallway').reading, 'wear');
  assert.equal(readNote('Looks fine').reading, 'wear');
  const hole = readNote('Two large holes in the wall from a TV mount');
  assert.equal(hole.reading, 'damage');
  assert.equal(hole.guide?.key, 'drywall');
  assert.equal(readNote('Large pet urine stain on the carpet').guide?.key, 'carpet');
  assert.equal(readNote('Something odd behind the fridge').reading, 'unclear');
});

test('things that wear out are prorated by how long they lived there', () => {
  assert.equal(priceDamage(guide('carpet'), 2).cents, 46500, 'carpet lasts 7 years; 5 of 7 left of $650');
  assert.equal(priceDamage(guide('carpet'), 8).cents, 0, 'a carpet past its life costs nothing to replace');
  assert.equal(priceDamage(guide('drywall'), 2).cents, 12500, 'a repair is not prorated');
  assert.match(priceDamage(guide('carpet'), 2).math, /lasts about 7 years/);
});

test('the sample move-outs sit at each step with the right numbers and dates', () => {
  assert.equal(moveOutBucket(h('Blake Brooks')), 'upcoming');
  assert.equal(moveOutBucket(h('Elena Ruiz')), 'statement');
  assert.equal(moveOutBucket(h('Owen Fischer')), 'done');
  const e = h('Elena Ruiz');
  assert.equal(statementDue(e.moveOut!), '2026-12-30', '30 days from the keys coming back on Nov 30');
  assert.equal(finalDue(e.moveOut!), '2027-01-29');
  const d = statementDraft(ctx.x, e);
  assert.equal(d.depositCents, 148000);
  assert.deepEqual(d.lines.map((l) => [l.kind, l.cents]), [['rent', 3850], ['damage', 12500], ['damage', 46500]]);
  assert.equal(d.refundCents, 85150);
  assert.equal(d.daysLeft, 14);
  assert.deepEqual(d.problems, []);
  assert.ok(e.moveOut!.inspection!.rooms.filter((r) => r.reading === 'wear').some((r) => /nail holes/.test(r.moveOut)), 'small nail holes stay normal wear');
  assert.match(moveOutTodo(ctx.x, e)!.title, /Send Elena Ruiz's deposit statement/);
  const o = h('Owen Fischer').moveOut!.statement!;
  assert.equal(o.refundCents, 128500);
  assert.equal(o.daysAfterKeys, 18);
  assert.ok(o.writeBackId, 'the result was queued to the owning system');
  assert.equal(statementDraft(ctx.x, h('Blake Brooks')).depositCents, undefined, "Yardi didn't send Blake's deposit, so the office enters it");
});

test('the move-outs page, panel and resident view show each step to the right people', () => {
  const page = String(render(as('avery'), '/moveouts').body);
  assert.match(page, /Statements due/);
  assert.match(page, /Elena Ruiz/);
  assert.match(page, /check with a lawyer/);
  assert.doesNotMatch(page, /undefined|NaN/);
  const panel = String(render(as('avery'), `/moveouts?open=${hid('Elena Ruiz')}&ptab=moveout`).body);
  assert.match(panel, /Deposit statement due/);
  assert.match(panel, /71% of its life was left: \$465\.00/);
  assert.match(panel, /G\.S\. 42-51/);
  assert.match(panel, /turns on when an AI key is set/);
  assert.doesNotMatch(panel, /undefined|NaN/);
  assert.match(String(render(as('avery'), `/moveouts?tab=done&open=${hid('Owen Fischer')}&ptab=moveout`).body), /Final deposit statement/);
  assert.equal(render(as('tomas'), '/moveouts').status, 403, 'a maintenance tech has no move-outs');
  const renter = String(render(ctx, `/renter/${hid('Elena Ruiz')}`).body);
  assert.match(renter, /Thanks for living with us/);
  assert.match(renter, /Dec 30, 2026/);
  assert.doesNotMatch(renter, /undefined|NaN/);
  const upcoming = String(render(ctx, `/renter/${hid('Blake Brooks')}`).body);
  assert.match(upcoming, /418 Juniper Lane/);
  assert.match(String(render(as('avery'), '/?tab=needs').body), /Elena Ruiz/, 'the statement due shows on Today');
});

test('only people who approve deposits can change charges or send the statement', () => {
  const id = hid('Elena Ruiz');
  assert.match(act('kim', 'mo_send', { id, back: '/moveouts', kind: 'final' }).err ?? '', /can't|isn't allowed|permission/i);
  assert.match(act('kim', 'mo_add', { id, back: '/moveouts', kind: 'fee', amount: '50', description: 'Lockout fee' }).err ?? '', /can't|isn't allowed|permission/i);
  assert.match(act('lena', 'mo_add', { id, back: '/moveouts', kind: 'damage', amount: '80', description: 'Faded paint in the hall' }).err ?? '', /normal wear and tear/);
  assert.throws(() => addDeduction(ctx.x, id, 'damage', 0, 'Broken window', undefined, 'Lena'), /amount/);
  assert.throws(() => sendStatement(at('2027-01-05T09:00'), id, 'interim', 'Lena'), /within 30 days/, 'an interim accounting is only allowed inside the first 30 days');
});

test('a resident can fill in their own move-out steps, and only their own', () => {
  const cookieFor = (email: string) => {
    const o = serve(ctx, gate, { method: 'POST', url: '/signin', headers: { host: 'app.test' }, body: new URLSearchParams({ email, password: 'demo' }).toString(), ip: '9.9.9.8' });
    return ([] as string[]).concat(o.headers?.['Set-Cookie'] ?? []).map((c) => c.split(';')[0]).find((c) => c.startsWith('hairent_session='))!;
  };
  const avery = h('Blake Brooks');
  const ck = cookieFor(avery.email!);
  assert.ok(ck, 'Avery can sign in');
  const send = (action: string, id: string, fields: Record<string, string>) => serve(ctx, gate, { method: 'POST', url: `/do/${action}`, headers: { cookie: ck, host: 'app.test' }, body: new URLSearchParams({ id, back: `/renter/${id}`, ...fields }).toString() });
  assert.equal(send('mo_address', avery.id, { address: '12 Birch Road, Apex, NC 27502' }).status, 303);
  assert.equal(h('Blake Brooks').moveOut!.forwardingAddress, '12 Birch Road, Apex, NC 27502');
  assert.equal(send('mo_address', hid('Elena Ruiz'), { address: '1 Fake Street' }).status, 403, "not someone else's");
  assert.equal(send('mo_keys', avery.id, {}).status, 403, 'residents cannot mark their own keys back');
  assert.equal(send('mo_send', avery.id, { kind: 'final' }).status, 403);
});

test('the keys start the clock; notice cannot be withdrawn after that', () => {
  const id = hid('Blake Brooks');
  assert.match(act('dev', 'mo_keys', { id, back: '/moveouts' }).err ?? '', /Mark the keys back when you have them/, 'two weeks early is too soon');
  assert.throws(() => withdrawRenewal(ctx.x, hid('Elena Ruiz'), 'Dev'), /keys are already back/);
});

test('the whole move-out: keys, inspection, deposit, statement, ledger and write-back', () => {
  const id = hid('Blake Brooks');
  keysBack(at('2026-12-31T11:00'), id, 'Dev (manager)');
  const m = h('Blake Brooks').moveOut!;
  assert.equal(h('Blake Brooks').stage, 'moved_out');
  assert.equal(statementDue(m), '2027-01-30');
  assert.match(statementDraft(at('2027-01-02T09:00'), h('Blake Brooks')).problems.join(' '), /Enter the deposit held/);
  recordInspection(at('2026-12-31T11:30'), id, { 'Kitchen': 'Burn mark on the counter', 'Living room': 'Hole in the wall behind the door', 'Bedrooms': '', 'Floors and walls': 'Small scuffs, normal wear' }, 'Dev (manager)');
  const insp = h('Blake Brooks').moveOut!.inspection!;
  assert.equal(insp.rooms.find((r) => r.room === 'Bedrooms')!.moveOut, 'Looks fine', 'a blank room reads as fine');
  assert.equal(insp.rooms.find((r) => r.room === 'Floors and walls')!.reading, 'wear');
  setDeposit(at('2027-01-02T09:00'), id, 10000, 'Lena Brooks');
  const before = balance(ctx.x, h('Blake Brooks')).owedCents;
  const pending = ctx.x.store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE request LIKE '%deposit_disposition%'").get() as { n: number };
  const d = statementDraft(at('2027-01-02T09:00'), h('Blake Brooks'));
  assert.ok(d.deductedCents > 10000, 'charges are more than this small deposit');
  sendStatement(at('2027-01-02T09:00'), id, 'final', 'Lena Brooks', 'check');
  const s = h('Blake Brooks').moveOut!.statement!;
  assert.equal(s.refundCents, 0);
  assert.equal(s.stillOwedCents, d.deductedCents - 10000);
  assert.equal(s.daysAfterKeys, 2);
  assert.equal(s.mailedTo, '12 Birch Road, Apex, NC 27502');
  assert.equal(h('Blake Brooks').moveOut!.status, 'closed');
  assert.equal(moveOutBucket(h('Blake Brooks')), 'done');
  const after = balance(ctx.x, h('Blake Brooks')).owedCents;
  assert.equal(after - before, s.stillOwedCents - Math.min(10000, before > 0 ? before : 0), 'what the deposit doesn\'t cover goes on their ledger');
  const now = ctx.x.store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE request LIKE '%deposit_disposition%'").get() as { n: number };
  assert.equal(now.n, pending.n + 1, 'the statement is queued back to the owning system');
  assert.throws(() => sendStatement(at('2027-01-03T09:00'), id, 'final', 'Lena Brooks'), /already went out/);
  assert.throws(() => recordInspection(at('2027-01-03T09:00'), id, {}, 'Dev'), /already went out/);
});

test('the statement settles Elena: the deposit pays the water bill and the rest is refunded', () => {
  const id = hid('Elena Ruiz');
  assert.equal(balance(ctx.x, h('Elena Ruiz')).owedCents, 3850);
  assert.match(act('lena', 'mo_send', { id, back: '/moveouts', kind: 'final', method: 'bank' }).ok ?? '', /Deposit statement sent to Elena Ruiz/);
  const s = h('Elena Ruiz').moveOut!.statement!;
  assert.equal(s.refundCents, 85150);
  assert.equal(s.method, 'bank');
  assert.equal(s.daysAfterKeys, 16);
  assert.equal(balance(ctx.x, h('Elena Ruiz')).owedCents, 0, 'the deposit cleared the unpaid water bill');
  assert.match(String(render(ctx, `/renter/${id}`).body), /\$851\.50/);
});

test('with AI on, a second reading flags rooms where it disagrees, and never changes the charges', async () => {
  const id = hid('Owen Fischer');
  const lines = JSON.stringify(h('Owen Fischer').moveOut!.deductions);
  const fake: AiProvider = { name: 'Fake', available: true, json: async (r) => {
    assert.match(r.text, /Bedroom blinds broken/);
    assert.match(r.text, /Move-in: looks fine/);
    return { ok: true, json: { rooms: [{ room: 'Bedrooms', reading: 'damage', why: 'Broken blinds.' }, { room: 'Kitchen', reading: 'unclear', why: 'No detail given.' }], note: 'One charge looks right.' } };
  } };
  await readInspectionWithAi(at('2026-12-16T10:00', fake), id);
  const insp = h('Owen Fischer').moveOut!.inspection!;
  assert.match(insp.aiNote!, /One charge looks right/);
  assert.match(insp.aiNote!, /Kitchen: AI reads this as unclear/);
  assert.doesNotMatch(insp.aiNote!, /Bedrooms/, 'where AI agrees with the rules, nothing is added');
  assert.equal(JSON.stringify(h('Owen Fischer').moveOut!.deductions), lines);
  const broken: AiProvider = { name: 'Fake', available: true, json: async () => ({ ok: false, reason: 'The AI service answered 401.' }) };
  await readInspectionWithAi(at('2026-12-16T10:05', broken), id);
  assert.match(h('Owen Fischer').moveOut!.inspection!.aiSkipped!, /401/);
});
