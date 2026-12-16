import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWeb, loadWebDemo, esc } from '../src/web.ts';
import type { Server } from 'node:http';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
let server: Server;
let base: string;
let jar = '';

before(async () => {
  ctx = await loadWebDemo();
  const s = await startWeb(ctx, 0);
  server = s.server;
  base = s.url;
  // Sign in as the owner, the way a person would.
  const r = await fetch(`${base}/signin`, { method: 'POST', body: new URLSearchParams({ email: 'avery@hairent.example', password: 'demo' }), redirect: 'manual' });
  assert.equal(r.status, 303);
  jar = r.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('=')).join('; ');
  assert.match(jar, /hairent_session=/);
});
after(() => { server.close(); ctx.close(); });

const get = async (path: string) => { const r = await fetch(base + path, { headers: { cookie: jar } }); return { status: r.status, html: await r.text(), type: r.headers.get('content-type') }; };
const post = async (action: string, fields: Record<string, string>) => {
  const r = await fetch(`${base}/do/${action}`, { method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { cookie: jar } });
  assert.equal(r.status, 303, action);
  return new URL(r.headers.get('location')!, base);
};
const idOf = (name: string) => ctx.x.ops.all().find((h) => h.name === name)!.id;

test('every page loads', async () => {
  const pages: [string, string][] = [
    ['/', 'Reply to Maya Thompson'], ['/leasing', 'Tours booked'], [`/leasing/${idOf('Dana Wright')}`, 'Your decision'], ['/homes', 'Maple Court'],
    ['/rent', 'NC limit'], ['/residents', 'Jordan Ellis'], ['/reports', 'Occupancy'], ['/rent-roll', 'Oak Ridge Apartments'], ['/delinquency', '$5,600.00'],
    ['/expiring', 'Avery Brooks'], ['/checks', "doesn&#39;t match open charges"], ['/connections', 'Changes waiting to go back'],
    ['/renter', 'Find a home'], ['/renter/homes', 'Book a tour'], [`/renter/${idOf('Sofia Ramirez')}`, 'Move in'],
  ];
  for (const [path, text] of pages) {
    const { status, html } = await get(path);
    assert.equal(status, 200, path);
    assert.ok(html.includes(text), `${path} should show ${text}`);
    assert.ok(html.includes('HaiRent'), `${path} uses the shared layout`);
  }
});

test('fonts are served from the app, and unknown pages 404', async () => {
  const f = await get('/fonts/inter-latin-opsz-normal.woff2');
  assert.equal(f.status, 200);
  assert.equal(f.type, 'font/woff2');
  assert.equal((await get('/fonts/../package.json')).status, 404);
  assert.equal((await get('/nope')).status, 404);
  assert.equal((await get('/leasing/h999')).status, 404);
});

test('system filter narrows the reports, and bad values fall back to all', async () => {
  const { html } = await get('/rent-roll?system=rentvine');
  assert.ok(html.includes('Maple Court') && !html.includes('Oak Ridge Apartments'));
  const bad = await get('/rent-roll?system=%3Cscript%3E');
  assert.ok(!bad.html.includes('<script>'));
  assert.ok(bad.html.includes('Maple Court') && bad.html.includes('Oak Ridge Apartments'));
});

test('a renter books a tour from the listing page', async () => {
  const unit = ctx.x.ops.get(idOf('Luis Herrera'))!.unitId!;
  const to = await post('book_new', { unitId: unit, name: 'Web Renter', email: 'web.renter@example.com', at: '2026-12-19T13:00', kind: 'in_person', back: '/renter/homes' });
  assert.match(to.pathname, /^\/renter\/h\d+$/);
  assert.ok(to.searchParams.get('ok'));
  const page = await get(to.pathname + to.search);
  assert.ok(page.html.includes('Web Renter'));
});

test('mistakes come back as a plain message on the same page', async () => {
  const id = idOf('Marcus Lee');
  const to = await post('sign', { id, back: `/renter/${id}`, signer: 'Jess Lee', typed: 'Jess', agree: 'yes' });
  assert.equal(to.pathname, `/renter/${id}`);
  assert.match(to.searchParams.get('err') ?? '', /Type your full name/);
  const page = await get(to.pathname + to.search);
  assert.ok(page.html.includes('class="flash toast bad"') && page.html.includes('role="alert"'), 'errors show as a toast that stays');
});

test('signing, countersigning, paying and keys work through the pages', async () => {
  const id = idOf('Marcus Lee');
  assert.ok((await post('sign', { id, back: `/renter/${id}`, signer: 'Jess Lee', typed: 'Jess Lee', agree: 'yes' })).searchParams.get('ok'));
  assert.ok((await post('countersign', { id, back: `/leasing/${id}` })).searchParams.get('ok'));
  assert.equal(ctx.x.ops.get(id)!.stage, 'moving_in');
  assert.ok((await post('pay', { id, back: `/renter/${id}`, method: 'card' })).searchParams.get('ok'));
  for (const [key, detail] of [['insurance', 'Example Mutual, policy 9'], ['electric', 'Duke Energy, conf. 9']]) await post('item', { id, back: `/renter/${id}`, key, detail });
  await post('item', { id, back: `/renter/${id}`, key: 'inspection', room_Kitchen: 'scratch on counter' });
  assert.ok(ctx.x.ops.get(id)!.moveIn!.find((i) => i.key === 'inspection')!.detail!.includes('Kitchen: scratch on counter'));
  assert.ok((await post('keys', { id, back: `/leasing/${id}` })).searchParams.get('ok'));
  assert.equal(ctx.x.ops.get(id)!.stage, 'resident');
  const conn = await get('/connections');
  assert.ok(conn.html.includes('Marcus Lee, Jess Lee'), 'the new lease shows as waiting to go back to Yardi');
  const csv = await get('/send-back.csv?connection=oakridge-export');
  assert.match(csv.html, /create_lease/);
  assert.match(csv.html, /post_payment/);
});

test('a redirect never leaves the app', async () => {
  const to = await post('reply', { id: idOf('Maya Thompson'), back: 'https://example.com/' });
  assert.equal(to.origin, base);
  assert.equal(to.pathname, '/');
});

test('escapes text from source systems', () => {
  assert.equal(esc('<b>"Tom\'s" & co</b>'), '&lt;b&gt;&quot;Tom&#39;s&quot; &amp; co&lt;/b&gt;');
});
