// Version 2 layout: tabs, the side panel, sheets on the renter's phone, Accounting, and search.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebDemo, render, post } from '../src/web.ts';
import type { WebContext } from '../src/web.ts';
import { findUser } from '../src/auth/roles.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
before(async () => { ctx = await loadWebDemo(); });
after(() => ctx.close());

const as = (id: string): WebContext => ({ ...ctx, user: findUser(id)! });
const page = (id: string, path: string) => { const o = render(as(id), path); return { status: o.status, html: String(o.body), location: o.headers?.Location }; };
const idOf = (name: string) => ctx.x.ops.all().find((h) => h.name === name)!.id;

test('Today opens a renter\'s file in a side panel, with its own tabs', () => {
  const maya = idOf('Maya Thompson');
  const today = page('avery', '/?tab=needs');
  assert.ok(today.html.includes(`/?tab=needs&amp;open=${maya}`) || today.html.includes(`/?tab=needs&open=${maya}`), 'rows open the panel on Today');
  const open = page('avery', `/?tab=needs&open=${maya}`);
  assert.ok(open.html.includes('class="drawer') && open.html.includes('Maya Thompson'));
  assert.ok(open.html.includes('Open the full file'));
  const act = page('avery', `/?tab=needs&open=${maya}&ptab=activity`);
  assert.ok(act.html.includes('class="history"'), 'the Activity tab shows the history');
});

test('the side panel hides what a role can\'t see', () => {
  const dana = idOf('Dana Wright'); // Pine Hollow, not Kim's
  assert.ok(!page('kim', `/?open=${dana}`).html.includes('class="drawer'));
  const ben = idOf('Ben Carter');
  const app = page('kim', `/leasing?open=${ben}&ptab=application`).html;
  assert.ok(app.includes('class="drawer') && !app.includes('<dt>Credit</dt>'), 'a leasing agent sees no credit score in the panel');
  assert.ok(page('dev', `/leasing?open=${ben}&ptab=application`).html.includes('<dt>Credit</dt>'), 'a manager does');
});

test('a step taken in the side panel comes back to the same panel', () => {
  const back = `/?tab=needs&open=${idOf('Maya Thompson')}`;
  const o = post(as('avery'), '/do/reply', new URLSearchParams({ id: idOf('Maya Thompson'), back }).toString());
  assert.equal(o.status, 303);
  assert.ok(o.headers!.Location.startsWith(back + '&ok='), o.headers!.Location);
  const evil = post(as('avery'), '/do/reply', new URLSearchParams({ id: idOf('Maya Thompson'), back: '//evil.example/?x=1' }).toString());
  assert.ok(evil.headers!.Location.startsWith('/?'), 'still never leaves the app');
  for (const b of ['//evil/?x=1', '//evil']) {
    const o2 = post(as('avery'), '/do/reply', new URLSearchParams({ id: idOf('Luis Herrera'), back: b }).toString());
    assert.ok(!o2.headers!.Location.startsWith('//'), b);
  }
  assert.ok(!render(ctx, '/as?user=dev&back=//evil').headers!.Location.startsWith('//'), 'View as never leaves the app either');
});

test('Accounting: tabs for each part of the books, by role', () => {
  const lena = page('lena', '/accounting');
  assert.equal(lena.status, 200);
  for (const t of ['Receivables', 'Payments', 'Late fees', 'Resident ledgers', 'Deposits', 'Month-end close']) assert.ok(lena.html.includes(t), t);
  assert.ok(page('lena', '/accounting?tab=receivables').html.includes('$5,600.00'));
  assert.ok(page('lena', '/accounting?tab=close').html.includes('Bank accounts matched to the books'));
  const dev = page('dev', '/accounting');
  assert.equal(dev.status, 200);
  assert.ok(!dev.html.includes('tab=close'), 'a property manager sees money but not the books');
  assert.equal(page('kim', '/accounting').status, 403, 'a leasing agent doesn\'t see money');
  const ledgers = page('lena', '/accounting?tab=ledgers').html;
  assert.ok(ledgers.includes('class="overlay modal"') && ledgers.includes('Open charges'), 'each ledger opens in a pop-up');
});

test('search finds people, homes and jobs, only where the role can see them', () => {
  assert.ok(page('avery', '/search?q=maya').html.includes('Maya Thompson'));
  assert.ok(!page('kim', '/search?q=dana').html.includes('Dana Wright'), 'Kim isn\'t assigned to Pine Hollow');
  assert.ok(page('avery', '/search?q=oak').html.includes('Homes'));
  assert.equal(page('ray', '/search?q=a').status, 403, 'the maintenance portal has its own pages');
  assert.ok(page('avery', '/search?q=%3Cb%3E').html.includes('&lt;b&gt;'), 'what you type is escaped');
});

test('the renter app opens details in sheets, and residents get a menu on top and along the bottom of a phone', () => {
  const lease = render(ctx, `/renter/${idOf('Marcus Lee')}`);
  const html = String(lease.body);
  if (html.includes('Review and sign your lease')) assert.ok(html.includes('id="s-costs"') && html.includes('Due before you get keys'));
  const res = String(render(ctx, `/renter/${idOf('Jordan Ellis')}`).body);
  assert.ok(res.includes('class="rband"') && res.includes('class="tabbar"') && res.includes('id="s-autopay"') && res.includes('class="rnav"'));
});

test('the headline font is served from the app, not the internet', () => {
  const o = render(ctx, '/fonts/instrument-serif-latin-normal.woff2');
  assert.equal(o.status, 200);
  assert.equal(o.type, 'font/woff2');
  assert.ok(!String(render(ctx, '/').body).includes('fonts.googleapis.com'));
});
