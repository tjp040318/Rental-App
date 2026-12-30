// Round 14: the resident portal fills the screen. A dark band holds the menu and the page heading,
// the page sits in two columns that stack on a phone, and a resident gets Payments, Repairs,
// Messages and Lease pages. Reports gain small charts, and the staff menu fits a phone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebDemo, render } from '../src/web.ts';
import type { WebContext } from '../src/web.ts';
import { findUser } from '../src/auth/roles.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
before(async () => { ctx = await loadWebDemo(); });
after(() => ctx.close());
const as = (id: string): WebContext => ({ ...ctx, user: findUser(id)! });
const page = (path: string) => render(as('avery'), path);
const text = (b: unknown) => String(b).replace(/<style[\s\S]*?<\/style>/, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const hid = (name: string) => ctx.x.ops.all().find((h) => h.name === name)!.id;

test('a resident gets the full portal: band, menu, two columns and every page', () => {
  const id = hid('Morgan Diaz');
  const home = String(page(`/renter/${id}`).body);
  assert.ok(home.includes('class="rband"') && home.includes('class="rnav"') && home.includes('class="rgrid"') && home.includes('class="rside"'));
  assert.match(text(home), /Welcome home, Morgan/);
  assert.match(text(home), /Next rent, due/);
  for (const [p, words] of [['payments', /What makes up your balance/], ['repairs', /Report a problem/], ['documents', /Keeping copies/], ['messages', /The leasing office/]] as const) {
    const o = page(`/renter/${id}/${p}`);
    assert.equal(o.status, 200, p);
    assert.match(text(o.body), words, p);
    assert.ok(String(o.body).includes(`href="/renter/${id}/${p}" class="on" aria-current="page"`), `${p} is marked in the menu`);
  }
});

test('the renewal offer shows each term as a choice with its monthly price', () => {
  const t = text(page(`/renter/${hid('Morgan Diaz')}`).body);
  assert.match(t, /12 months \$1,870 a month, all in · \$25 more than now Best price/);
});

test('someone still looking sees their steps, and pages that are not theirs are not found', () => {
  const id = hid('Maya Thompson');
  const o = String(page(`/renter/${id}`).body);
  assert.ok(o.includes('class="rsteps"') && o.includes('aria-current="step"'));
  assert.ok(!o.includes(`/renter/${id}/payments`), 'no Payments in the menu before a lease');
  assert.equal(page(`/renter/${id}/payments`).status, 404);
  assert.equal(page(`/renter/${id}/repairs`).status, 404);
});

test('reports show occupancy, how old the debt is and leases ending, with every value written out', () => {
  const t = text(page('/reports').body);
  assert.match(t, /Occupancy by property .*Oak Ridge Apartments 5 of 6 \(83%\)/);
  assert.match(t, /Who owes, by how old the charge is/);
  assert.match(t, /Leases ending, by month/);
});

test('the staff menu is one row that a phone can scroll', () => {
  assert.ok(String(page('/').body).includes('<nav class="railnav" aria-label="Main menu">'));
});

test('staff Messages has filters and a column about the person; Users and roles has three tabs', () => {
  const sofia = hid('Sofia Ramirez');
  const msgs = String(page(`/messages?open=${sofia}`).body);
  assert.ok(msgs.includes('class="inbox three"') && msgs.includes('class="ctx"'));
  assert.match(text(page('/messages?f=residents').body), /Residents/);
  for (const t of ['', '?tab=roles', '?tab=compare']) assert.equal(page(`/users${t}`).status, 200);
  assert.match(text(page('/users?tab=roles').body), /Leasing agent .*Can do 7 of 20 things/);
});
