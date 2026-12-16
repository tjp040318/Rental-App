// Who sees what: roles, property assignments, and the three portals.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebDemo, render, post } from '../src/web.ts';
import type { WebContext } from '../src/web.ts';
import { findUser, ROLES, can } from '../src/auth/roles.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
before(async () => { ctx = await loadWebDemo(); });
after(() => ctx.close());

const as = (id: string): WebContext => ({ ...ctx, user: findUser(id)! });
const page = (id: string, path: string) => { const o = render(as(id), path); return { status: o.status, html: String(o.body), location: o.headers?.Location }; };
const idOf = (name: string) => ctx.x.ops.all().find((h) => h.name === name)!.id;

test('every role has a home page it can open', () => {
  for (const r of ROLES.filter((r) => r.portal !== 'resident')) {
    const u = ['avery', 'morgan', 'dev', 'kim', 'lena', 'ray', 'tomas', 'acme'].map(findUser).find((x) => x!.role === r.id)!;
    assert.equal(page(u.id, r.home).status, 200, r.label);
  }
});

test('a leasing agent works leads but sees no credit or income, and can\'t decide or countersign', () => {
  const dana = idOf('Dana Wright'); // Pine Hollow, which Kim isn't assigned to
  assert.equal(page('kim', `/leasing/${dana}`).status, 403);
  const ben = page('kim', `/leasing/${idOf('Ben Carter')}`); // Oak Ridge
  assert.equal(ben.status, 200);
  assert.ok(!ben.html.includes('<dt>Credit</dt>'), 'no credit score');
  assert.ok(ben.html.includes('shown only to people who decide applications'));
  assert.ok(ben.html.includes('Send for e-signature'), 'a leasing agent can send the lease');
  const marcus = idOf('Marcus Lee');
  const r = post(as('kim'), '/do/countersign', new URLSearchParams({ id: marcus, back: `/leasing/${marcus}` }).toString());
  assert.match(decodeURIComponent(r.headers!.Location), /can't do that/);
  assert.equal(ctx.x.ops.get(marcus)!.stage, 'lease_sent', 'nothing changed');
  assert.equal(page('kim', '/rent').status, 403);
});

test('a property manager decides applications, but only at their own properties', () => {
  assert.ok(can(findUser('dev')!, 'screening.decide'));
  const dana = idOf('Dana Wright');
  assert.equal(page('dev', `/leasing/${dana}`).status, 403, 'Dev runs Oak Ridge, Dana applied at Pine Hollow');
  const r = post(as('dev'), '/do/decide', new URLSearchParams({ id: dana, back: '/leasing', decision: 'deny' }).toString());
  assert.match(decodeURIComponent(r.headers!.Location), /aren't assigned/);
  const morgan = page('morgan', `/leasing/${dana}`); // regional manager over Pine Hollow
  assert.ok(morgan.html.includes('<dt>Credit</dt>') && morgan.html.includes('Your decision'));
});

test('lists and reports only show assigned properties', () => {
  const dev = page('dev', '/rent-roll');
  assert.ok(dev.html.includes('Oak Ridge Apartments') && !dev.html.includes('Maple Court'));
  const pipe = page('dev', '/leasing');
  assert.ok(pipe.html.includes('Ben Carter') && !pipe.html.includes('Dana Wright'));
  assert.ok(page('avery', '/leasing').html.includes('Dana Wright'), 'the owner sees every property');
});

test('the accountant sees money, not leasing', () => {
  assert.equal(page('lena', '/rent').status, 200);
  assert.equal(page('lena', '/leasing').status, 403);
  assert.equal(page('lena', '/').status, 200);
});

test('maintenance roles land in the maintenance portal and see nothing else', () => {
  for (const id of ['ray', 'tomas', 'acme']) {
    assert.equal(page(id, '/').status, 303, `${id} goes to their jobs`);
    assert.equal(page(id, '/').location, '/work');
    assert.equal(page(id, '/work').status, 200);
    for (const p of ['/leasing', '/rent', '/residents', '/reports', '/users']) assert.equal(page(id, p).status, 403, `${id} ${p}`);
  }
  assert.ok(!page('tomas', '/work').html.includes('href="/rent"'), 'no money links in the rail');
});

test('only the owner manages users and connections, and the matrix lists every role', () => {
  const users = page('avery', '/users');
  assert.equal(users.status, 200);
  for (const r of ROLES.filter((r) => r.portal !== 'resident')) assert.ok(users.html.includes(r.label), r.label);
  assert.equal(page('morgan', '/users').status, 403);
  assert.equal(page('morgan', '/connections').status, 403);
});

test('"View as" switches the person and lands somewhere they can see', () => {
  const o = render(ctx, '/as?user=lena&back=/leasing');
  assert.equal(o.status, 303);
  assert.match(o.headers!['Set-Cookie'], /hairent_as=lena/);
  assert.ok(o.headers!.Location.startsWith('/accounting'), 'the accountant can\'t see the pipeline, so the switch lands on Accounting');
  assert.ok(render(ctx, '/as?user=dev&back=/leasing').headers!.Location.startsWith('/leasing'));
  assert.equal(render(ctx, '/as?user=nobody').status, 404);
});
