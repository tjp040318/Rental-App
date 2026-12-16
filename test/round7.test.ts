// Round 7: acting in the panel, one history, Messages, the morning brief, bulk messages,
// owner statements and the password gate for an online copy.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebDemo, render, post, gateOk } from '../src/web.ts';
import type { WebContext } from '../src/web.ts';
import { findUser } from '../src/auth/roles.ts';
import { ownerStatements } from '../src/web/accounting.ts';
import { managementFee } from '../src/ops/owners.ts';
import { messages } from '../src/ops/messages.ts';
import { balance } from '../src/ops/leasing.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
before(async () => { ctx = await loadWebDemo(); });
after(() => ctx.close());

const as = (id: string): WebContext => ({ ...ctx, user: findUser(id)! });
const page = (id: string, path: string) => String(render(as(id), path).body);
const idOf = (name: string) => ctx.x.ops.all().find((h) => h.name === name)!.id;
const send = (who: string, action: string, fields: Record<string, string | string[]>) => {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) for (const one of [v].flat()) body.append(k, one);
  const o = post(as(who), `/do/${action}`, body.toString());
  return new URL(o.headers!.Location, 'http://local');
};

test('the panel lets you decide an application without leaving the list', () => {
  const dana = idOf('Dana Wright');
  const html = page('avery', `/?tab=needs&open=${dana}&ptab=overview`);
  for (const label of ['Approve', 'Deny']) assert.ok(html.includes(label), `has ${label}`);
  assert.ok(html.includes('class="decide"'), 'shows income, credit and evictions before deciding');
  // A leasing agent can't decide screenings, so the buttons aren't there for them.
  assert.ok(!page('kim', `/leasing?open=${dana}&ptab=overview`).includes('id="approve-'), 'no approve pop-up for a leasing agent');
});

test('recording a check and posting a credit change the balance', () => {
  const jordan = idOf('Jordan Ellis');
  const h = ctx.x.ops.get(jordan)!;
  const before = balance(ctx.x, h).owedCents;
  const ok = send('lena', 'record_payment', { id: jordan, back: '/rent', amount: '100', method: 'check', note: 'Check 1042' });
  assert.match(ok.searchParams.get('ok') ?? '', /Payment recorded/);
  assert.equal(balance(ctx.x, h).owedCents, Math.max(0, before - 10000));
  const credit = send('lena', 'adjust', { id: jordan, back: '/rent', kind: 'credit', amount: '25', description: 'Goodwill for the water outage' });
  assert.match(credit.searchParams.get('ok') ?? '', /Credit posted/);
  const noReason = send('lena', 'adjust', { id: jordan, back: '/rent', kind: 'charge', amount: '25', description: '' });
  assert.ok(noReason.searchParams.get('err'), 'a charge needs a description');
  const tech = send('tomas', 'record_payment', { id: jordan, back: '/rent', amount: '5', method: 'check' });
  assert.ok(tech.searchParams.get('err'), 'a technician can\'t record money');
});

test('one history per person mixes leasing, money, messages and repairs, with filters', () => {
  const jordan = idOf('Jordan Ellis');
  const html = page('avery', `/residents?open=${jordan}&ptab=history`);
  assert.ok(html.includes('class="history"'));
  assert.ok(html.includes('hitem k-messages'), 'messages are in the history');
  const money = page('avery', `/residents?open=${jordan}&ptab=history&hf=money`);
  assert.ok(!money.includes('hitem k-messages') && money.includes('hitem k-money'), 'the money filter hides messages');
});

test('Messages: staff and renter talk in one thread, and reading clears unread', () => {
  const marcus = idOf('Marcus Lee');
  assert.ok(page('kim', '/messages').includes('class="inbox"'));
  assert.ok(page('kim', '/messages?f=unread').includes('Marcus Lee'), 'Marcus has an unread message');
  page('kim', `/messages?open=${marcus}`);
  assert.ok(!page('kim', '/messages?f=unread').includes(`open=${marcus}`), 'opening it marks it read');
  const r = send('kim', 'message', { id: marcus, back: `/messages?open=${marcus}`, body: 'Spot 14 is yours.', channel: 'text' });
  assert.match(r.searchParams.get('ok') ?? '', /Message sent/);
  const renter = page('avery', `/renter/${marcus}/messages`);
  assert.ok(renter.includes('Spot 14 is yours.'), 'the renter sees the reply');
  const back = send('avery', 'message', { id: marcus, back: `/renter/${marcus}/messages`, body: 'Thank you!' });
  assert.match(back.searchParams.get('ok') ?? '', /Sent/);
  assert.equal(messages(ctx.x).thread(marcus).at(-1)?.from, 'renter');
  assert.ok(send('kim', 'message', { id: marcus, back: '/messages', body: '' }).searchParams.get('err'), 'an empty message is refused');
  assert.ok(page('tomas', '/messages').includes('Page not found') || !page('tomas', '/messages').includes('class="inbox"'), 'technicians have no inbox');
});

test('Today opens with a morning brief written from the data, and says it is automatic', () => {
  const html = page('avery', '/');
  assert.ok(html.includes('class="brief"'));
  assert.ok(html.includes('Written automatically from your data'));
  assert.match(html, /Start with:/);
});

test('bulk messages go to everyone picked who fits, and skip who it doesn\'t fit', () => {
  const res = page('avery', '/residents');
  assert.ok(res.includes('class="bulkbar"') && res.includes('name="ids"'));
  const residents = ctx.x.ops.all().filter((h) => h.stage === 'resident');
  const before = residents.map((h) => messages(ctx.x).thread(h.id).length);
  const r = send('avery', 'bulk', { id: '', back: '/residents', ids: residents.map((h) => h.id), template: 'rent_due' });
  const ok = r.searchParams.get('ok') ?? '';
  const owing = residents.filter((h) => balance(ctx.x, h).owedCents > 0).length;
  assert.match(ok, new RegExp(`Sent to ${owing} household`));
  const after = residents.map((h) => messages(ctx.x).thread(h.id).length);
  assert.equal(after.reduce((a, b) => a + b, 0) - before.reduce((a, b) => a + b, 0), owing);
  assert.ok(send('avery', 'bulk', { id: '', back: '/residents', template: 'rent_due' }).searchParams.get('err'), 'nothing picked is refused');
  assert.ok(!page('tomas', '/residents').includes('class="bulkbar"'));
});

test('owner statements: collected minus fee and repairs is what the owner gets', () => {
  const sts = ownerStatements(as('avery'));
  assert.ok(sts.length >= 3);
  for (const s of sts) {
    assert.equal(s.feeCents, managementFee(s.contract, s.collectedCents, s.occupied));
    assert.equal(s.netCents, s.collectedCents - s.feeCents - s.leasingFeesCents - s.repairsCents - s.markupCents);
  }
  assert.ok(page('lena', '/accounting?tab=owners').includes('class="statement"'));
  assert.ok(!page('kim', '/accounting?tab=owners').includes('class="statement"'), 'only people with the books see statements');
  assert.ok(ownerStatements(as('dev')).every((s) => s.name.startsWith('Oak')), 'a property manager sees only their property');
});

test('success messages fade, errors stay, and buttons show they are busy', () => {
  const html = page('avery', '/?ok=Saved');
  assert.ok(html.includes('class="flash toast good"') && html.includes('data-dismiss'));
  assert.ok(html.includes('@view-transition') && html.includes('prefers-reduced-motion'));
  assert.ok(html.includes("dataset.sent"), 'a second press of a busy button is ignored');
});

test('the password gate for an online copy', () => {
  const basic = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
  assert.equal(gateOk(undefined, undefined), true, 'no password set means no gate');
  assert.equal(gateOk(undefined, 'pw'), false);
  assert.equal(gateOk(basic('anyone', 'wrong'), 'pw'), false);
  assert.equal(gateOk(basic('anyone', 'pw'), 'pw'), true);
  assert.equal(gateOk('Bearer pw', 'pw'), false);
});
