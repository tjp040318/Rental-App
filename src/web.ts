// The local web app. Run `npm run web`, then open the address it prints.
// Staff side at /, renter side at /renter. Plain HTML built on the server:
// no packages, no build step, nothing sent anywhere.
import { createServer } from 'node:http';
import type { Server, IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { WebContext } from './web/context.ts';
import { STAFF_NAME } from './web/context.ts';
import { esc, staffPage, renterPage } from './web/ui.ts';
import type { NavGroup } from './web/ui.ts';
import { todayPage, pipelinePage, householdPage, homesPage, rentPage, residentsPage } from './web/staff.ts';
import { pickerPage, homesListing, renterHome } from './web/renter.ts';
import { overview, rentRollPage, delinquencyPage, expiringPage, checksPage, connectionsPage, sendBackCsv, systemsIn, sysName } from './web/reports.ts';
import {
  WorkflowError, createInquiry, reply, bookTour, markTour, submitApplication, decide, sendLease, sign, remind, countersign,
  completeItem, handOverKeys, markLost, pay, setAutopay, nextStep, makeOps,
} from './ops/leasing.ts';
import type { ApplicationInput } from './ops/leasing.ts';
import { seedWorkflows } from './ops/seed.ts';
import { toCents } from './model.ts';
import { root, loadDemo } from './demo-data.ts';

export type { WebContext } from './web/context.ts';
export { esc } from './web/ui.ts';

const FONT_DIR = join(root, 'public/fonts');

function nav(c: WebContext): NavGroup[] {
  const all = c.x.ops.all();
  const open = all.filter((h) => !['resident', 'denied', 'lost'].includes(h.stage)).length;
  const needs = all.map((h) => nextStep(c.x, h)).filter((t) => t && t.who === 'staff' && t.urgency !== 'soon').length;
  const under = (p: string) => (path: string) => path === p || path.startsWith(p + '/');
  return [
    { items: [{ href: '/', label: 'Today', count: needs }] },
    { title: 'Leasing', items: [{ href: '/leasing', label: 'Pipeline', count: open, match: under('/leasing') }, { href: '/homes', label: 'Available homes' }] },
    { title: 'Residents', items: [{ href: '/rent', label: 'Rent' }, { href: '/residents', label: 'Residents' }] },
    { title: 'Reports', items: [{ href: '/reports', label: 'Overview' }, { href: '/rent-roll', label: 'Rent roll' }, { href: '/delinquency', label: 'Who owes' },
      { href: '/expiring', label: 'Leases ending' }, { href: '/checks', label: 'Data problems' }] },
    { title: 'Setup', items: [{ href: '/connections', label: 'Connections' }] },
    { title: 'Coming next', items: [], soon: ['Maintenance', 'Renewals', 'Move-out and deposits', 'Messages', 'Accounting'] },
  ];
}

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
const redirect = (to: string): Out => ({ status: 303, type: 'text/plain', body: '', headers: { Location: to } });

/** Builds the response for a GET. Exported so tests can call it without a server. */
export function render(c: WebContext, rawUrl: string): Out {
  const url = new URL(rawUrl, 'http://local');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const staff = (title: string, body: string, sub?: string, actions?: string) => html(staffPage({ path, title, sub, actions, body, url, nav: nav(c), today: c.today }));
  const notFound = () => html(staffPage({ path, title: 'Page not found', body: '<p>Nothing here. <a href="/">Go to Today</a>.</p>', url, nav: nav(c), today: c.today }), 404);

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
  if (path === '/connections') return staff('Connections', connectionsPage(c), 'The systems this reads from and writes back to');
  if (path === '/send-back.csv') {
    const conn = url.searchParams.get('connection') ?? '';
    if (!c.connections.some((x) => x.connector.id === conn)) return notFound();
    return { status: 200, type: 'text/csv; charset=utf-8', body: sendBackCsv(c, conn), headers: { 'Content-Disposition': `attachment; filename="${conn}-changes.csv"` } };
  }
  if (path === '/renter') return html(renterPage({ title: 'Renter app', body: pickerPage(c), url }));
  if (path === '/renter/homes') return html(renterPage({ title: 'Find a home', body: homesListing(c), url, back: '/renter' }));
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
      decide(x, id, d, STAFF_NAME, { reason: str(f, 'reason'), condition: str(f, 'condition') || undefined });
      return { ok: d === 'approve' ? 'Approved.' : d === 'conditional' ? 'Approved with a condition. Notice sent (simulated).' : 'Denied. Notice sent (simulated).' };
    }
    case 'send_lease': {
      const term = str(f, 'term') === 'month_to_month' ? 'month_to_month' : 'fixed';
      sendLease(x, id, { startDate: str(f, 'startDate'), rentCents: dollars(f, 'rent', 'the rent'), depositCents: dollars(f, 'deposit', 'the deposit'), term, months: term === 'fixed' ? 12 : undefined }, STAFF_NAME);
      return { ok: 'Lease sent for signing (simulated email).' };
    }
    case 'sign': sign(x, id, str(f, 'signer'), str(f, 'typed'), f.get('agree') === 'yes'); return { ok: 'Signed.' };
    case 'remind': remind(x, id, str(f, 'signer')); return { ok: 'Reminder sent (simulated).' };
    case 'countersign': countersign(x, id, STAFF_NAME); return { ok: 'Countersigned. The move-in checklist is open.' };
    case 'item': {
      const key = str(f, 'key');
      let detail = str(f, 'detail');
      if (key === 'inspection') detail = [...f.entries()].filter(([k]) => k.startsWith('room_')).map(([k, v]) => `${k.slice(5)}: ${v.trim() || 'looks fine'}`).join('; ');
      completeItem(x, id, key, detail || undefined, fromRenter(f));
      return { ok: 'Done.' };
    }
    case 'keys': handOverKeys(x, id, STAFF_NAME); return { ok: 'Keys handed over. They\'re a resident now.' };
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
export function post(c: WebContext, rawUrl: string, body: string): Out {
  const m = new URL(rawUrl, 'http://local').pathname.match(/^\/do\/([a-z_]+)$/);
  if (!m) return html('<p>Not found</p>', 404);
  const f = new URLSearchParams(body);
  const back = safeBack(f.get('back'));
  try {
    const r = act(c, m[1], f);
    return redirect(withMsg(r.to ?? back, 'ok', r.ok));
  } catch (e) {
    if (e instanceof WorkflowError) return redirect(withMsg(back, 'err', e.message));
    throw e;
  }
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
      req.on('end', () => { try { send(res, post(ctx, req.url ?? '/', body)); } catch (e) { fail(res, e); } });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, { status: 405, type: 'text/plain', body: 'Method not allowed' });
    try { send(res, render(ctx, req.url ?? '/')); } catch (e) { fail(res, e); }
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
