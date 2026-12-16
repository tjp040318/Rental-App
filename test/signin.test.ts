import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebDemo, makeGate, serve } from '../src/web.ts';
import type { Gate, Req, Out } from '../src/web.ts';
import { hashPassword, verifyPassword, Auth } from '../src/auth/session.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
let gate: Gate;
before(async () => { ctx = await loadWebDemo(); gate = makeGate(ctx, { demo: true, accountPassword: 'demo' }); });
after(() => ctx.close());

const hid = (name: string) => ctx.x.ops.all().find((h) => h.name === name)!.id;
const emailOf = (name: string) => ctx.x.ops.all().find((h) => h.name === name)!.email!;
const cookies = (o: Out) => ([] as string[]).concat(o.headers?.['Set-Cookie'] ?? []);
const go = (g: Gate, method: string, url: string, o: { cookie?: string; body?: Record<string, string>; ip?: string; headers?: Req['headers'] } = {}) =>
  serve(ctx, g, { method, url, headers: { cookie: o.cookie, host: 'app.test', ...o.headers }, body: o.body ? new URLSearchParams(o.body).toString() : undefined, ip: o.ip ?? '1.2.3.4' });
function signIn(g: Gate, email: string, password = 'demo'): string {
  const o = go(g, 'POST', '/signin', { body: { email, password } });
  assert.equal(o.status, 303, `${email} signs in`);
  return cookies(o).map((c) => c.split(';')[0]).find((c) => c.startsWith('hairent_session='))!;
}
const loc = (o: Out) => String(o.headers?.Location ?? '');

test('passwords are stored as salted scrypt hashes', () => {
  const a = hashPassword('correct horse');
  const b = hashPassword('correct horse');
  assert.ok(a.startsWith('scrypt$'));
  assert.notEqual(a, b, 'a fresh salt each time');
  assert.ok(verifyPassword('correct horse', a));
  assert.ok(!verifyPassword('correct hors', a));
  const rows = ctx.store.db.prepare('SELECT password_hash FROM accounts').all() as { password_hash: string }[];
  assert.ok(rows.length > 10 && rows.every((r) => r.password_hash.startsWith('scrypt$') && !r.password_hash.includes('demo')));
});

test('nothing is visible without signing in', () => {
  const o = go(gate, 'GET', '/leasing');
  assert.equal(o.status, 303);
  assert.equal(loc(o), '/signin?next=%2Fleasing');
  assert.equal(loc(go(gate, 'GET', '/renter/h8')), '/signin?next=%2Frenter%2Fh8');
  assert.equal(loc(go(gate, 'POST', '/do/pay', { body: { id: 'h8', back: '/renter/h8' } })), '/signin');
  const page = go(gate, 'GET', '/signin');
  assert.equal(page.status, 200);
  assert.match(String(page.body), /Welcome back/);
  assert.match(String(page.body), /avery@hairent\.example/, 'demo mode lists the sample accounts');
  assert.equal(go(gate, 'GET', '/fonts/nope.woff2').status, 404, 'fonts are public');
});

test('a wrong password fails the same way as an unknown email, and five tries lock it for a while', () => {
  const g = { ...gate, auth: new Auth(ctx.store.db) };
  const wrong = go(g, 'POST', '/signin', { body: { email: 'kim@hairent.example', password: 'nope' }, ip: '9.9.9.9' });
  const unknown = go(g, 'POST', '/signin', { body: { email: 'nobody@hairent.example', password: 'nope' }, ip: '9.9.9.9' });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.match(String(wrong.body), /don&#39;t match an account/);
  assert.equal(String(wrong.body).match(/don&#39;t match/g)!.length, String(unknown.body).match(/don&#39;t match/g)!.length);
  for (let i = 0; i < 4; i++) go(g, 'POST', '/signin', { body: { email: 'kim@hairent.example', password: 'nope' }, ip: '9.9.9.9' });
  const locked = go(g, 'POST', '/signin', { body: { email: 'kim@hairent.example', password: 'demo' }, ip: '9.9.9.9' });
  assert.equal(locked.status, 429, 'even the right password waits');
  assert.equal(go(g, 'POST', '/signin', { body: { email: 'kim@hairent.example', password: 'demo' }, ip: '5.5.5.5' }).status, 303, 'another address is not locked');
  const t = Date.now();
  g.auth.now = () => t + 16 * 60_000;
  assert.equal(go(g, 'POST', '/signin', { body: { email: 'kim@hairent.example', password: 'demo' }, ip: '9.9.9.9' }).status, 303, 'after 15 minutes it works');
});

test('the session cookie is HttpOnly, SameSite and Secure behind https; sign out ends it', () => {
  const o = go(gate, 'POST', '/signin', { body: { email: 'dev@hairent.example', password: 'demo' }, headers: { 'x-forwarded-proto': 'https' } });
  const c = cookies(o).find((x) => x.startsWith('hairent_session='))!;
  assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Lax/); assert.match(c, /Secure/); assert.match(c, /Max-Age=43200/);
  const jar = c.split(';')[0];
  assert.ok(!JSON.stringify(ctx.store.db.prepare('SELECT * FROM sessions').all()).includes(jar.split('=')[1]), 'only a hash of the token is stored');
  assert.equal(go(gate, 'GET', '/leasing', { cookie: jar }).status, 200);
  const out = go(gate, 'POST', '/signout', { cookie: jar });
  assert.equal(loc(out), '/signin');
  assert.equal(go(gate, 'GET', '/leasing', { cookie: jar }).status, 303, 'the old cookie no longer works');
});

test('sessions expire after 12 hours', () => {
  const g = { ...gate, auth: new Auth(ctx.store.db) };
  const jar = signIn(g, 'lena@hairent.example');
  assert.equal(go(g, 'GET', '/accounting', { cookie: jar }).status, 200);
  const t = Date.now();
  g.auth.now = () => t + 12 * 3600_000 + 1000;
  assert.equal(go(g, 'GET', '/accounting', { cookie: jar }).status, 303);
});

test('staff get exactly their own role, and only the owner can "View as" in the demo', () => {
  const kim = signIn(gate, 'kim@hairent.example');
  assert.equal(go(gate, 'GET', '/accounting', { cookie: kim }).status, 403, 'a leasing agent never sees accounting');
  // Kim can't become the owner by setting the old switch cookie or using the switch.
  assert.equal(go(gate, 'GET', '/accounting', { cookie: `${kim}; hairent_as=avery` }).status, 403);
  assert.equal(go(gate, 'GET', '/as?user=avery&back=/accounting', { cookie: kim }).status, 403);
  assert.doesNotMatch(String(go(gate, 'GET', '/leasing', { cookie: kim }).body), /View as/);
  const post = go(gate, 'POST', '/do/owner_contract', { cookie: kim, body: { id: 'oakridge-export/property/oak1', back: '/accounting?tab=owners', owner: 'X', feeKind: 'percent', feeRate: '1' } });
  assert.match(decodeURIComponent(loc(post)), /can't do that/);

  const avery = signIn(gate, 'avery@hairent.example');
  assert.match(String(go(gate, 'GET', '/leasing', { cookie: avery }).body), /View as/);
  const sw = go(gate, 'GET', '/as?user=kim&back=/leasing', { cookie: avery });
  assert.equal(sw.status, 303);
  assert.equal(go(gate, 'GET', '/accounting', { cookie: `${avery}; hairent_as=kim` }).status, 403, 'viewing as Kim shows what Kim sees');

  const real = { ...gate, demo: false };
  assert.doesNotMatch(String(go(real, 'GET', '/leasing', { cookie: avery }).body), /View as/, 'outside the demo nobody switches');
  assert.equal(go(real, 'GET', '/accounting', { cookie: `${kim}; hairent_as=avery` }).status, 403);
  assert.equal(go(real, 'GET', '/renter/h8', { cookie: avery }).status, 303, 'outside the demo staff stay out of residents\' pages');
});

test('a resident sees only their own household', () => {
  const jordan = hid('Jordan Ellis');
  const jar = signIn(gate, emailOf('Jordan Ellis'));
  assert.equal(loc(go(gate, 'GET', '/', { cookie: jar })), `/renter/${jordan}`);
  assert.equal(loc(go(gate, 'GET', '/renter', { cookie: jar })), `/renter/${jordan}`);
  const home = go(gate, 'GET', `/renter/${jordan}`, { cookie: jar });
  assert.equal(home.status, 200);
  assert.match(String(home.body), /Sign out/);
  assert.doesNotMatch(String(home.body), /Staff view|Switch person/);
  assert.equal(go(gate, 'GET', `/renter/${jordan}/messages`, { cookie: jar }).status, 200);
  const other = hid('Sofia Ramirez');
  for (const p of ['/leasing', '/accounting', `/leasing/${jordan}`, `/renter/${other}`, '/renter/homes', '/users', `/renter/${jordan}x`]) {
    assert.equal(go(gate, 'GET', p, { cookie: jar }).status, 403, p);
  }
  // Their own steps work; anything for another household, or a staff step, is refused.
  assert.equal(go(gate, 'POST', '/do/message', { cookie: jar, body: { id: jordan, back: `/renter/${jordan}/messages`, body: 'Hi there' } }).status, 303);
  assert.equal(go(gate, 'POST', '/do/pay', { cookie: jar, body: { id: other, back: `/renter/${jordan}`, method: 'bank' } }).status, 403);
  assert.equal(go(gate, 'POST', '/do/pay', { cookie: jar, body: { id: jordan, back: `/renter/${other}`, method: 'bank' } }).status, 403);
  assert.equal(go(gate, 'POST', '/do/decide', { cookie: jar, body: { id: jordan, back: `/renter/${jordan}`, decision: 'approve' } }).status, 403);
  assert.equal(go(gate, 'POST', '/do/wo_assign', { cookie: jar, body: { id: 'w1', back: `/renter/${jordan}` } }).status, 403);
});

test('a form posted from another site is refused', () => {
  const jar = signIn(gate, 'avery@hairent.example');
  const o = go(gate, 'POST', '/do/owner_contract', { cookie: jar, headers: { origin: 'https://evil.example' }, body: { id: 'oakridge-export/property/oak1', back: '/accounting' } });
  assert.equal(o.status, 403);
  assert.equal(go(gate, 'POST', '/signin', { headers: { origin: 'null' }, body: { email: 'avery@hairent.example', password: 'demo' } }).status, 403);
});

test('after sign-in people go back where they were headed, but never off the app', () => {
  const o = go(gate, 'POST', '/signin', { body: { email: 'lena@hairent.example', password: 'demo', next: '/accounting?tab=owners' } });
  assert.equal(loc(o), '/accounting?tab=owners');
  assert.equal(loc(go(gate, 'POST', '/signin', { body: { email: 'lena@hairent.example', password: 'demo', next: '//evil.example' } })), '/accounting');
  const jordan = hid('Jordan Ellis');
  assert.equal(loc(go(gate, 'POST', '/signin', { body: { email: emailOf('Jordan Ellis'), password: 'demo', next: '/leasing' } })), `/renter/${jordan}`);
});
