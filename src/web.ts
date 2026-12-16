// The local web app. Run `npm run web`, then open the address it prints.
// Staff side at /, renter side at /renter. Plain HTML built on the server:
// no packages, no build step, nothing sent anywhere.
import { createServer } from 'node:http';
import type { Server, IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { WebContext } from './web/context.ts';
import { userOf, can, staffName, seesHousehold } from './web/context.ts';
import { usersPage, viewAs } from './web/people.ts';
import { workHome, workOrderPage, seesWork, workAct, workAlerts, reportPage, residentWorkPage } from './web/work.ts';
import { work } from './ops/maintenance.ts';
import { role, findUser, ACTION_PERM, whoCan } from './auth/roles.ts';
import type { Perm } from './auth/roles.ts';
import { esc, staffPage, renterPage } from './web/ui.ts';
import type { NavGroup } from './web/ui.ts';
import { households } from './web/context.ts';
import { todayPage, pipelinePage, householdPage, homesPage, rentPage, residentsPage } from './web/staff.ts';
import { pickerPage, homesListing, renterHome } from './web/renter.ts';
import { overview, rentRollPage, delinquencyPage, expiringPage, checksPage, connectionsPage, sendBackCsv, systemsIn, sysName } from './web/reports.ts';
import {
  WorkflowError, createInquiry, reply, bookTour, markTour, submitApplication, decide, sendLease, sign, remind, countersign,
  completeItem, handOverKeys, markLost, pay, setAutopay, nextStep, makeOps,
} from './ops/leasing.ts';
import type { ApplicationInput } from './ops/leasing.ts';
import { seedWorkflows } from './ops/seed.ts';
import { seedWork } from './ops/maintenance.ts';
import { toCents } from './model.ts';
import { root, loadDemo } from './demo-data.ts';

export type { WebContext } from './web/context.ts';
export { esc } from './web/ui.ts';

const FONT_DIR = join(root, 'public/fonts');

function nav(c: WebContext): NavGroup[] {
  const r = role(userOf(c).role);
  const under = (p: string) => (path: string) => path === p || path.startsWith(p + '/');
  if (r.portal === 'maintenance') return [{ title: 'Maintenance portal', items: [{ href: '/work', label: workTitle(c), match: under('/work'), count: r.id === 'maintenance_supervisor' ? workAlerts(c).length : undefined }] }];
  const all = households(c);
  const open = all.filter((h) => !['resident', 'denied', 'lost'].includes(h.stage)).length;
  const leasing = can(c, 'leasing.view');
  const needs = leasing ? all.map((h) => nextStep(c.x, h)).filter((t) => t && t.who === 'staff' && t.urgency !== 'soon').length : 0;
  const groups: NavGroup[] = [
    { items: [{ href: '/', label: 'Today', count: needs }] },
    { title: 'Leasing', items: leasing ? [{ href: '/leasing', label: 'Pipeline', count: open, match: under('/leasing') }, { href: '/homes', label: 'Available homes' }] : [] },
    { title: 'Residents', items: [...(can(c, 'money.view') ? [{ href: '/rent', label: 'Rent' }] : []), ...(can(c, 'residents.view') ? [{ href: '/residents', label: 'Residents' }] : [])] },
    { title: 'Maintenance', items: can(c, 'maintenance.all') || can(c, 'maintenance.request') ? [{ href: '/work', label: workTitle(c), match: under('/work'), count: workAlerts(c).length }] : [] },
    { title: 'Reports', items: can(c, 'reports.view') ? [{ href: '/reports', label: 'Overview' }, { href: '/rent-roll', label: 'Rent roll' }, { href: '/delinquency', label: 'Who owes' },
      { href: '/expiring', label: 'Leases ending' }, { href: '/checks', label: 'Data problems' }] : [] },
    { title: 'Setup', items: [...(can(c, 'setup.connections') ? [{ href: '/connections', label: 'Connections' }] : []), ...(can(c, 'users.manage') ? [{ href: '/users', label: 'Users and roles' }] : [])] },
    { title: 'Coming next', items: [], soon: ['Renewals', 'Move-out and deposits', 'Messages', 'Accounting'] },
  ];
  return groups.filter((g) => g.items.length || g.soon?.length);
}

function workTitle(c: WebContext): string {
  if (can(c, 'maintenance.all')) return 'Work orders';
  if (can(c, 'maintenance.assigned')) return 'My jobs';
  if (can(c, 'vendor.jobs')) return 'Jobs';
  return 'Repair requests';
}

/** What each page needs. Pages not listed are open to every staff role. */
const PAGE_PERM: [RegExp, Perm[]][] = [
  [/^\/leasing$|^\/homes$/, ['leasing.view']],
  [/^\/leasing\/h\d+$/, ['leasing.view', 'money.view']],
  [/^\/rent$/, ['money.view']],
  [/^\/residents$/, ['residents.view']],
  [/^\/(reports|rent-roll|delinquency|expiring|checks)$/, ['reports.view']],
  [/^\/(connections|send-back\.csv)$/, ['setup.connections']],
  [/^\/users$/, ['users.manage']],
  [/^\/work(\/w\d+)?$/, ['maintenance.all', 'maintenance.request', 'maintenance.assigned', 'vendor.jobs']],
  [/^\/$/, ['leasing.view', 'money.view', 'reports.view']],
];

const REPORTS: Record<string, { title: string; sub: string; page: (c: WebContext, system: string) => string }> = {
  '/reports': { title: 'Overview', sub: 'Every connected system in one place', page: overview },
  '/rent-roll': { title: 'Rent roll', sub: 'Every unit, who lives there and what they pay', page: rentRollPage },
  '/delinquency': { title: 'Who owes', sub: 'Open balances by age', page: delinquencyPage },
  '/expiring': { title: 'Leases ending', sub: 'Leases ending in the next 90 days with no renewal on file', page: expiringPage },
  '/checks': { title: 'Data problems', sub: 'Things in your systems that don\'t add up', page: checksPage },
};

function systemFilter(c: WebContext, path: string, system: string): string {
  const options = ['all', ...systemsIn(c.store)].map((s) => `<option value="${esc(s)}"${s === system ? ' selected' : ''}>${esc(s === 'all' ? 'All systems' : sysName(s))}</option>`).join('');
  return `<form method="get" action="${esc(path)}" class="filter"><label class="small muted">Show <select class="input" name="system" onchange="this.form.submit()">${options}</select></label><noscript><button class="btn secondary">Go</button></noscript></form>`;
}

export interface Out { status: number; type: string; body: string | Buffer; headers?: Record<string, string> }
const html = (body: string, status = 200): Out => ({ status, type: 'text/html; charset=utf-8', body });
const USER_COOKIE = 'hairent_as';
const redirect = (to: string): Out => ({ status: 303, type: 'text/plain', body: '', headers: { Location: to } });

/** Builds the response for a GET. Exported so tests can call it without a server. */
export function render(c: WebContext, rawUrl: string): Out {
  const url = new URL(rawUrl, 'http://local');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const u = userOf(c);
  const r = role(u.role);
  const page = (title: string, body: string, status = 200, sub?: string, actions?: string) =>
    html(staffPage({ path, title, sub, actions, body, url, nav: nav(c), today: c.today, who: `${u.name} · ${r.label}`, viewAs: viewAs(c, path) }), status);
  const staff = (title: string, body: string, sub?: string, actions?: string) => page(title, body, 200, sub, actions);
  const notFound = () => page('Page not found', `<p>Nothing here. <a href="${r.home}">Go to your start page</a>.</p>`, 404);

  if (path === '/as') {
    const next = findUser(url.searchParams.get('user') ?? '');
    if (!next) return notFound();
    const back = url.searchParams.get('back') ?? '/';
    const nr = role(next.role);
    const rule = PAGE_PERM.find(([re]) => re.test(back));
    const allowed = nr.portal === 'company' && (!rule || rule[1].some((p) => nr.perms.includes(p)));
    const to = /^\/[\w/.-]*$/.test(back) && allowed && !back.startsWith('/leasing/') ? back : nr.home;
    return { status: 303, type: 'text/plain', body: '', headers: { Location: withMsg(to, 'ok', `Now viewing as ${next.name}, ${role(next.role).label.toLowerCase()}.`), 'Set-Cookie': `${USER_COOKIE}=${next.id}; Path=/; SameSite=Lax; HttpOnly` } };
  }
  const rule = PAGE_PERM.find(([re]) => re.test(path));
  if (rule && !rule[1].some((p) => can(c, p)) && !path.startsWith('/fonts/')) {
    if (path === '/' && r.home !== '/') return { status: 303, type: 'text/plain', body: '', headers: { Location: r.home } };
    return page('Not part of this role', `<p>${esc(u.name)} is a ${esc(r.label.toLowerCase())}, and that role doesn't see this page. <a href="${r.home}">Go to their start page</a>, or use "View as" to switch.</p>`, 403);
  }

  if (path.startsWith('/fonts/')) {
    const name = basename(path);
    const file = join(FONT_DIR, name);
    if (!/^[\w.-]+\.woff2$/.test(name) || !existsSync(file)) return notFound();
    return { status: 200, type: 'font/woff2', body: readFileSync(file), headers: { 'Cache-Control': 'max-age=86400' } };
  }
  if (path === '/') return staff('Today', todayPage(c), 'What needs you right now');
  if (path === '/leasing') return staff('Leasing pipeline', pipelinePage(c), 'Every renter from first question to move-in');
  const hm = path.match(/^\/leasing\/(h\d+)$/);
  if (hm) {
    const h = c.x.ops.get(hm[1]);
    if (h && !seesHousehold(c, h)) return page('Not one of your properties', `<p>${esc(h.name)} is at a property ${esc(u.name)} isn't assigned to.</p>`, 403);
    return h ? staff(h.name, householdPage(c, h, path), undefined, `<a class="btn secondary" href="/renter/${h.id}">See their view</a>`) : notFound();
  }
  if (path === '/homes') return staff('Available homes', homesPage(c), 'Open now or soon, with the full monthly price renters see');
  if (path === '/rent') return staff('Rent', rentPage(c), 'Who owes, payments made here, and late fees to fix');
  if (path === '/residents') return staff('Residents', residentsPage(c));
  if (REPORTS[path]) {
    const raw = url.searchParams.get('system') ?? 'all';
    const system = raw === 'all' || systemsIn(c.store).includes(raw) ? raw : 'all';
    const r = REPORTS[path];
    return staff(r.title, r.page(c, system), r.sub, systemFilter(c, path, system));
  }
  if (path === '/users') return staff('Users and roles', usersPage(c), 'Who works here, what they can see, and what they can do');
  if (path === '/work') return staff(workTitle(c), workHome(c), r.portal === 'maintenance' ? `Maintenance portal · ${esc(u.name)}` : 'Every repair at your properties, from report to fixed');
  const wm = path.match(/^\/work\/(w\d+)$/);
  if (wm) {
    const w = work(c.x).get(wm[1]);
    if (!w) return notFound();
    if (!seesWork(c, w)) return page('Not one of your jobs', `<p>This work order isn't assigned to ${esc(u.name)}.</p>`, 403);
    return staff(w.title, workOrderPage(c, w));
  }
  if (path === '/connections') return staff('Connections', connectionsPage(c), 'The systems this reads from and writes back to');
  if (path === '/send-back.csv') {
    const conn = url.searchParams.get('connection') ?? '';
    if (!c.connections.some((x) => x.connector.id === conn)) return notFound();
    return { status: 200, type: 'text/csv; charset=utf-8', body: sendBackCsv(c, conn), headers: { 'Content-Disposition': `attachment; filename="${conn}-changes.csv"` } };
  }
  if (path === '/renter') return html(renterPage({ title: 'Renter app', body: pickerPage(c), url }));
  if (path === '/renter/homes') return html(renterPage({ title: 'Find a home', body: homesListing(c), url, back: '/renter' }));
  const rp = path.match(/^\/renter\/(h\d+)\/repairs\/(new|w\d+)$/);
  if (rp) {
    const h = c.x.ops.get(rp[1]);
    const w = rp[2] === 'new' ? undefined : work(c.x).get(rp[2]);
    if (h && ['resident', 'moving_in'].includes(h.stage) && rp[2] === 'new') return html(renterPage({ title: 'Report a problem', body: reportPage(c, h), url, who: h.name, back: `/renter/${h.id}` }));
    if (h && w && w.householdId === h.id) return html(renterPage({ title: w.title, body: residentWorkPage(c, h, w), url, who: h.name, back: `/renter/${h.id}` }));
    return notFound();
  }
  const rm = path.match(/^\/renter\/(h\d+)$/);
  if (rm) {
    const h = c.x.ops.get(rm[1]);
    if (h) return html(renterPage({ title: h.name, body: renterHome(c, h), url, who: h.name }));
  }
  return notFound();
}

const str = (f: URLSearchParams, k: string) => (f.get(k) ?? '').trim();
const dollars = (f: URLSearchParams, k: string, label: string) => {
  const v = toCents(str(f, k).replace(/[$,]/g, ''));
  if (v === undefined || v < 0) throw new WorkflowError(`Enter ${label} as a dollar amount.`);
  return v;
};
const tourKind = (v: string) => (v === 'in_person' || v === 'video' ? v : 'self_guided') as 'in_person' | 'self_guided' | 'video';
const fromRenter = (f: URLSearchParams) => (f.get('back') ?? '').startsWith('/renter') ? 'renter' : 'staff';

/** Runs one workflow step from a posted form. Returns the message to show, and where to go if not back. */
export function act(c: WebContext, action: string, f: URLSearchParams): { ok: string; to?: string } {
  const x = c.x;
  const id = str(f, 'id');
  switch (action) {
    case 'add_lead': {
      const h = createInquiry(x, { name: str(f, 'name'), email: str(f, 'email'), phone: str(f, 'phone'), source: str(f, 'source') || 'Phone',
        unitId: str(f, 'unitId'), desiredMoveIn: str(f, 'desiredMoveIn') }, 'staff');
      return { ok: `Added ${h.name}.`, to: `/leasing/${h.id}` };
    }
    case 'book_new': {
      const h = createInquiry(x, { name: str(f, 'name'), email: str(f, 'email'), phone: str(f, 'phone'), source: 'Our website', unitId: str(f, 'unitId'),
        tour: { at: str(f, 'at'), kind: tourKind(str(f, 'kind')) } }, 'renter');
      return { ok: 'Your tour is booked. We sent a confirmation (simulated).', to: `/renter/${h.id}` };
    }
    case 'reply': reply(x, id); return { ok: 'Reply sent (simulated).' };
    case 'book_tour': bookTour(x, id, str(f, 'at'), tourKind(str(f, 'kind')), fromRenter(f)); return { ok: 'Tour booked.' };
    case 'tour_done': markTour(x, id, 'done'); return { ok: 'Marked as toured. Application link sent (simulated).' };
    case 'no_show': markTour(x, id, 'no_show'); return { ok: 'Marked as a no-show. New times offered (simulated).' };
    case 'apply': {
      const pet = str(f, 'pet');
      const input: ApplicationInput = {
        unitId: str(f, 'unitId') || undefined, desiredMoveIn: str(f, 'desiredMoveIn') || undefined,
        coApplicants: str(f, 'co1') ? [{ name: str(f, 'co1'), email: str(f, 'co1email') }] : [],
        guarantor: str(f, 'guarantor') ? { name: str(f, 'guarantor'), email: str(f, 'guarantorEmail') || undefined } : undefined,
        monthlyIncomeCents: toCents(str(f, 'income').replace(/[$,]/g, '')) ?? 0, employer: str(f, 'employer'),
        incomeCheck: str(f, 'incomeCheck') === 'documents' ? 'documents' : 'payroll_link',
        pets: pet ? [{ kind: pet, weightLbs: Number(str(f, 'petWeight')) || undefined }] : [],
        vehicles: Math.max(0, Number(str(f, 'vehicles')) || 0), occupants: Math.max(0, Number(str(f, 'occupants')) || 0),
        consent: f.get('consent') === 'yes',
      };
      const h = submitApplication(x, id, input);
      return { ok: h.stage === 'approved' ? 'Application sent and approved.' : 'Application sent. The leasing office will review it.' };
    }
    case 'decide': {
      const d = str(f, 'decision');
      if (d !== 'approve' && d !== 'conditional' && d !== 'deny') throw new WorkflowError('Pick a decision.');
      decide(x, id, d, staffName(c), { reason: str(f, 'reason'), condition: str(f, 'condition') || undefined });
      return { ok: d === 'approve' ? 'Approved.' : d === 'conditional' ? 'Approved with a condition. Notice sent (simulated).' : 'Denied. Notice sent (simulated).' };
    }
    case 'send_lease': {
      const term = str(f, 'term') === 'month_to_month' ? 'month_to_month' : 'fixed';
      sendLease(x, id, { startDate: str(f, 'startDate'), rentCents: dollars(f, 'rent', 'the rent'), depositCents: dollars(f, 'deposit', 'the deposit'), term, months: term === 'fixed' ? 12 : undefined }, staffName(c));
      return { ok: 'Lease sent for signing (simulated email).' };
    }
    case 'sign': sign(x, id, str(f, 'signer'), str(f, 'typed'), f.get('agree') === 'yes'); return { ok: 'Signed.' };
    case 'remind': remind(x, id, str(f, 'signer')); return { ok: 'Reminder sent (simulated).' };
    case 'countersign': countersign(x, id, staffName(c)); return { ok: 'Countersigned. The move-in checklist is open.' };
    case 'item': {
      const key = str(f, 'key');
      let detail = str(f, 'detail');
      if (key === 'inspection') detail = [...f.entries()].filter(([k]) => k.startsWith('room_')).map(([k, v]) => `${k.slice(5)}: ${v.trim() || 'looks fine'}`).join('; ');
      completeItem(x, id, key, detail || undefined, fromRenter(f));
      return { ok: 'Done.' };
    }
    case 'keys': handOverKeys(x, id, staffName(c)); return { ok: 'Keys handed over. They\'re a resident now.' };
    case 'lost': markLost(x, id, str(f, 'reason')); return { ok: 'Lead closed.' };
    case 'pay': pay(x, id, str(f, 'method') === 'card' ? 'card' : 'bank'); return { ok: 'Payment sent (simulated).' };
    case 'autopay': {
      const on = f.get('on') === 'yes';
      setAutopay(x, id, on, str(f, 'method') === 'card' ? 'card' : 'bank');
      return { ok: on ? 'Autopay is on.' : 'Autopay is off.' };
    }
    default: throw new WorkflowError('That action isn\'t known.');
  }
}

const safeBack = (v: string | null) => (v && /^\/[\w/-]*$/.test(v) ? v : '/');
const withMsg = (to: string, key: 'ok' | 'err', msg: string) => `${to}${to.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(msg)}`;

/** Handles a posted form: run the step, then send the browser back with a short message. */
const RESIDENT_ACTIONS = new Set(['book_new', 'apply', 'sign', 'pay', 'autopay', 'book_tour', 'item']);

export function post(c: WebContext, rawUrl: string, body: string): Out {
  const m = new URL(rawUrl, 'http://local').pathname.match(/^\/do\/([a-z_]+)$/);
  if (!m) return html('<p>Not found</p>', 404);
  const f = new URLSearchParams(body);
  const back = safeBack(f.get('back'));
  if (m[1].startsWith('wo_')) {
    // Maintenance steps check the role, the property and who the job is assigned to themselves.
    const residentOf = back.match(/^\/renter\/(h\d+)(\/|$)/)?.[1];
    try {
      const r = workAct(c, m[1], f, residentOf);
      return redirect(withMsg(r.to ?? back, 'ok', r.ok));
    } catch (e) {
      if (e instanceof WorkflowError) return redirect(withMsg(back, 'err', e.message));
      throw e;
    }
  }
  // Steps a renter takes from the resident portal. Everything else is a staff step and needs the role and the property.
  const asResident = back.startsWith('/renter') && RESIDENT_ACTIONS.has(m[1]);
  if (!asResident) {
    const need = ACTION_PERM[m[1]];
    const h = c.x.ops.get(f.get('id') ?? '');
    if (need && !can(c, need)) return redirect(withMsg(back, 'err', `A ${role(userOf(c).role).label.toLowerCase()} can't do that. Ask a ${whoCan(need)}.`));
    if (h && !seesHousehold(c, h)) return redirect(withMsg(back, 'err', 'That household is at a property you aren\'t assigned to.'));
  }
  try {
    const r = act(c, m[1], f);
    return redirect(withMsg(r.to ?? back, 'ok', r.ok));
  } catch (e) {
    if (e instanceof WorkflowError) return redirect(withMsg(back, 'err', e.message));
    throw e;
  }
}

/** Who is viewing, from the "View as" cookie. In the real app this comes from sign-in. */
function withUser(ctx: WebContext, req: IncomingMessage): WebContext {
  const id = (req.headers.cookie ?? '').split(/;\s*/).find((p) => p.startsWith(USER_COOKIE + '='))?.slice(USER_COOKIE.length + 1);
  const u = findUser(id);
  return u ? { ...ctx, user: u } : ctx;
}

function send(res: ServerResponse, out: Out): void {
  res.writeHead(out.status, { 'Content-Type': out.type, 'Cache-Control': 'no-store', ...out.headers });
  res.end(out.body);
}

export function startWeb(ctx: WebContext, port = 3000, host = '127.0.0.1'): Promise<{ server: Server; url: string }> {
  const fail = (res: ServerResponse, e: unknown) => { console.error(e); send(res, { status: 500, type: 'text/plain', body: `Something broke: ${(e as Error).message}` }); };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method === 'POST') {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk: string) => { body += chunk; if (body.length > 100_000) req.destroy(); });
      req.on('end', () => { try { send(res, post(withUser(ctx, req), req.url ?? '/', body)); } catch (e) { fail(res, e); } });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, { status: 405, type: 'text/plain', body: 'Method not allowed' });
    try { send(res, render(withUser(ctx, req), req.url ?? '/')); } catch (e) { fail(res, e); }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const p = typeof addr === 'object' && addr ? addr.port : port;
      resolve({ server, url: `http://${host === '127.0.0.1' ? 'localhost' : host}:${p}` });
    });
  });
}

/** The sample data plus the made-up renters, ready for the web app. */
export async function loadWebDemo(): Promise<WebContext & { close: () => void }> {
  const demo = await loadDemo();
  const x = makeOps(demo.store, demo.today);
  seedWorkflows(x);
  seedWork(x);
  return { store: demo.store, today: demo.today, connections: demo.connections, x, close: demo.close };
}

// Run directly: load the sample data and serve it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ctx = await loadWebDemo();
  const port = Number(process.env.PORT ?? 3000);
  try {
    const { url } = await startWeb(ctx, port);
    console.log(`\nThe app is running. Open this in your browser:\n\n    ${url}          (leasing office)\n    ${url}/renter   (renter app)\n\nPress Ctrl+C to stop.`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') console.error(`Port ${port} is busy. Try: PORT=3001 npm run web`);
    else console.error((e as Error).message);
    ctx.close();
    process.exit(1);
  }
}
