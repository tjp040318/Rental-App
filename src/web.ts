// The local web app. Run `npm run web`, then open the address it prints.
// Staff side at /, renter side at /renter. Plain HTML built on the server:
// no packages, no build step, nothing sent anywhere.
import { createServer } from 'node:http';
import type { Server, IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { WebContext } from './web/context.ts';
import { userOf, can, staffName, seesHousehold, seesProp, viewAsAllowed } from './web/context.ts';
import type { Property } from './model.ts';
import { saveContract, seedOwners } from './ops/owners.ts';
import { usersPage, viewAs } from './web/people.ts';
import { workHome, workOrderPage, seesWork, workAct, workAlerts, reportPage, residentWorkPage } from './web/work.ts';
import { work } from './ops/maintenance.ts';
import { role, findUser, ACTION_PERM, whoCan, USERS } from './auth/roles.ts';
import type { Perm } from './auth/roles.ts';
import { esc, staffPage, renterPage, tabs, signinPage, bandHead } from './web/ui.ts';
import type { DemoAccount } from './web/ui.ts';
import { Auth, SESSION_COOKIE, SESSION_HOURS, cookie, sessionUser, seedDemoAccounts, demoStaffEmail } from './auth/session.ts';
import type { Session } from './auth/session.ts';
import { accountingPage } from './web/accounting.ts';
import { searchPage } from './web/search.ts';
import { inboxPage, renterMessagesPage, unreadForRenter } from './web/messages.ts';
import { unreadFromRenters } from './ops/messages.ts';
import type { NavGroup } from './web/ui.ts';
import { households } from './web/context.ts';
import { todayPage, pipelinePage, householdPage, homesPage, rentPage, residentsPage } from './web/staff.ts';
import { pickerPage, pickerBand, homesListing, homesBand, renterHome, renterNav, placeOf, paymentsPage, repairsPage, documentsPage } from './web/renter.ts';
import { renewalsPage, renewalCount } from './web/renewals.ts';
import { seedRenewals, sendRenewal, remindRenewal, withdrawRenewal, countersignRenewal, acceptRenewal, giveNotice, markRenewalViewed } from './ops/renewals.ts';
import type { RenewalOption, RenewalTerm } from './ops/renewals.ts';
import { overview, rentRollPage, delinquencyPage, expiringPage, checksPage, connectionsPage, sendBackCsv, systemsIn, sysName } from './web/reports.ts';
import {
  WorkflowError, createInquiry, reply, bookTour, markTour, submitApplication, decide, sendLease, sign, remind, countersign,
  completeItem, handOverKeys, markLost, pay, setAutopay, nextStep, makeOps, fmtDate, fmtWhen, recordPayment, postAdjustment, unitInfo, money,
} from './ops/leasing.ts';
import { sendMessage, TEMPLATES, personalize, seedMessages } from './ops/messages.ts';
import type { ApplicationInput } from './ops/leasing.ts';
import { seedWorkflows } from './ops/seed.ts';
import { seedWork } from './ops/maintenance.ts';
import { seedMoveOuts, saveForwardingAddress, bookWalkthrough, markMoveOutStep, recordInspection, keysBack, setDeposit, addDeduction, keepDeduction, removeDeduction, sendStatement, ROOMS } from './ops/moveout.ts';
import { moveOutsPage, moveOutCount } from './web/moveouts.ts';
import { turnsPage, turnPage, turnAct, turnCount } from './web/turns.ts';
import { seedTurns, seedTurnHistory, turns } from './ops/turns.ts';
import { seedInvoices, invoices } from './ops/invoices.ts';
import { invoicesPage, invoicePage, invoiceAct, invoiceCount } from './web/invoices.ts';
import type { DeductionKind } from './ops/rules.ts';
import { toCents } from './model.ts';
import { aiFromEnv, noAi } from './ai/provider.ts';
import type { AiProvider } from './ai/provider.ts';
import { root, loadDemo, demoMeta, DEMO_TODAY } from './demo-data.ts';
import { movePage, moveDetail, moveAct, parseMultipart } from './web/moves.ts';
import { demoPage } from './web/demo.ts';
import { moves, systemLabel, runsOnHaiRent } from './ops/moves.ts';
/** What happens to a change: queued back to the old system, or kept here for a property that runs on HaiRent. */
const goesBack = (c: WebContext, unitId?: string) => runsOnHaiRent(c.x, unitInfo(c.x, unitId)?.property.id) ? 'It stays in HaiRent, the record for this property now.' : 'It\'s queued back to their system.';
import { monthsToShift, shiftDatabase, shiftIso } from './demo-clock.ts';
import { syncConnector } from './sync.ts';
import type { Store } from './store.ts';
import type { Ops } from './ops/leasing.ts';

export type { WebContext } from './web/context.ts';
export { esc } from './web/ui.ts';

const FONT_DIR = join(root, 'public/fonts');

function nav(c: WebContext): NavGroup[] {
  const r = role(userOf(c).role);
  const under = (...ps: string[]) => (path: string) => ps.some((p) => path === p || path.startsWith(p + '/'));
  if (r.portal === 'maintenance') return [{ items: [
    { href: '/work', label: workTitle(c), icon: 'work', match: under('/work'), count: r.id === 'maintenance_supervisor' ? workAlerts(c).length : undefined },
    ...(can(c, 'maintenance.all') ? [{ href: '/turns', label: 'Unit turns', icon: 'homes', match: under('/turns'), count: turnCount(c) }] : []),
    ...(can(c, 'maintenance.all') ? [{ href: '/invoices', label: 'Vendor invoices', icon: 'invoice', match: under('/invoices'), count: invoiceCount(c) || undefined }] : []),
  ] }];
  const all = households(c);
  const open = all.filter((h) => !['resident', 'moved_out', 'denied', 'lost'].includes(h.stage)).length;
  const leasing = can(c, 'leasing.view');
  const needs = leasing ? all.map((h) => nextStep(c.x, h)).filter((t) => t && t.who === 'staff' && t.urgency !== 'soon').length : 0;
  const setupHref = can(c, 'setup.connections') ? '/connections' : can(c, 'users.manage') ? '/users' : '';
  const items = [
    can(c, 'leasing.view') || can(c, 'money.view') || can(c, 'reports.view') ? { href: '/', label: 'Today', icon: 'today', count: needs } : undefined,
    leasing ? { href: '/leasing', label: 'Leasing', icon: 'leasing', count: open, match: under('/leasing') } : undefined,
    can(c, 'residents.view') ? { href: '/residents', label: 'Residents', icon: 'residents', match: under('/residents', '/rent') } : undefined,
    leasing ? { href: '/renewals', label: 'Renewals', icon: 'doc', count: renewalCount(c) } : undefined,
    leasing || can(c, 'deposits.return') ? { href: '/moveouts', label: 'Move-outs', icon: 'homes', count: moveOutCount(c) } : undefined,
    leasing ? { href: '/homes', label: 'Homes', icon: 'homes' } : undefined,
    leasing || can(c, 'maintenance.all') ? { href: '/turns', label: 'Unit turns', icon: 'homes', match: under('/turns'), count: can(c, 'maintenance.all') ? turnCount(c) : undefined } : undefined,
    can(c, 'maintenance.all') || can(c, 'maintenance.request') ? { href: '/work', label: 'Maintenance', icon: 'work', match: under('/work'), count: workAlerts(c).length } : undefined,
    can(c, 'maintenance.all') || can(c, 'accounting') ? { href: '/invoices', label: 'Vendor invoices', icon: 'invoice', match: under('/invoices'), count: invoiceCount(c) || undefined } : undefined,
    can(c, 'messages') ? { href: '/messages', label: 'Messages', icon: 'messages', count: unreadCount(c) } : undefined,
    can(c, 'money.view') ? { href: '/accounting', label: 'Accounting', icon: 'accounting', match: under('/accounting') } : undefined,
    can(c, 'reports.view') ? { href: '/reports', label: 'Reports', icon: 'reports', match: under('/reports', '/rent-roll', '/delinquency', '/expiring', '/checks') } : undefined,
    setupHref ? { href: setupHref, label: 'Setup', icon: 'setup', match: under('/connections', '/users', '/move', '/demo') } : undefined,
  ].filter((i): i is NonNullable<typeof i> => !!i);
  return [{ items }];
}

/** The tabs across the top of a section, for pages that belong together. Hidden when a role sees only one. */
function sectionTabs(c: WebContext, path: string, url: URL): string {
  const q = url.searchParams.get('system');
  const keep = q && q !== 'all' ? `?system=${encodeURIComponent(q)}` : '';
  const sets: { paths: string[]; items: { href: string; label: string; show: boolean }[] }[] = [
    { paths: ['/residents', '/rent'], items: [{ href: '/residents', label: 'Residents', show: can(c, 'residents.view') }, { href: '/rent', label: 'Rent and balances', show: can(c, 'money.view') }] },
    { paths: ['/reports', '/rent-roll', '/delinquency', '/expiring', '/checks'], items: [['/reports', 'Overview'], ['/rent-roll', 'Rent roll'], ['/delinquency', 'Who owes'], ['/expiring', 'Leases ending'], ['/checks', 'Data problems']].map(([h, l]) => ({ href: h + keep, label: l, show: true })) },
    { paths: ['/connections', '/move', '/users', '/demo'], items: [{ href: '/connections', label: 'Connections', show: can(c, 'setup.connections') }, { href: '/move', label: 'Move to HaiRent', show: can(c, 'setup.connections') }, { href: '/users', label: 'Users and roles', show: can(c, 'users.manage') }, { href: '/demo', label: 'Demo guide', show: can(c, 'setup.connections') && (!c.session || !!c.demo) }] },
  ];
  const set = sets.find((s) => s.paths.includes(path));
  const items = set?.items.filter((i) => i.show) ?? [];
  return items.length > 1 ? tabs(items.map((i) => ({ label: i.label, href: i.href, on: i.href.split('?')[0] === path }))) : '';
}

function unreadCount(c: WebContext): number {
  const seen = new Set(households(c).map((h) => h.id));
  let n = 0;
  for (const [id, k] of unreadFromRenters(c.x)) if (seen.has(id)) n += k;
  return n;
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
  [/^\/accounting$/, ['money.view']],
  [/^\/messages$/, ['messages']],
  [/^\/search$/, ['leasing.view', 'money.view', 'reports.view', 'residents.view']],
  [/^\/residents$/, ['residents.view']],
  [/^\/renewals$/, ['leasing.view']],
  [/^\/moveouts$/, ['leasing.view', 'deposits.return']],
  [/^\/turns(\/t\d+)?$/, ['maintenance.all', 'leasing.view']],
  [/^\/invoices(\/i\d+)?$/, ['maintenance.all', 'accounting']],
  [/^\/(reports|rent-roll|delinquency|expiring|checks)$/, ['reports.view']],
  [/^\/(connections|send-back\.csv)$/, ['setup.connections']],
  [/^\/users$/, ['users.manage']],
  [/^\/(move(\/m\d+)?|demo)$/, ['setup.connections']],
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

export interface Out { status: number; type: string; body: string | Buffer; headers?: Record<string, string | string[]>; /** Work that has to finish before the answer goes out (a demo reset, a file read). */ later?: Promise<Out> }
const html = (body: string, status = 200): Out => ({ status, type: 'text/html; charset=utf-8', body });
const USER_COOKIE = 'hairent_as';
/** How the renter pages look for whoever is signed in: a resident gets Sign out and no way to other people. */
const rmode = (c: WebContext) => c.session?.kind === 'resident' ? { resident: true, home: `/renter/${c.session.subject}` } : {};
const redirect = (to: string): Out => ({ status: 303, type: 'text/plain', body: '', headers: { Location: to } });

/** Builds the response for a GET. Exported so tests can call it without a server. */
export function render(c: WebContext, rawUrl: string): Out {
  const url = new URL(rawUrl, 'http://local');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const u = userOf(c);
  const r = role(u.role);
  const company = r.portal === 'company';
  const page = (title: string, body: string, status = 200, sub?: string, actions?: string, more: { panel?: string; tabs?: string; eyebrow?: string } = {}) =>
    html(staffPage({ path, title, sub, actions, body, url, nav: nav(c), today: c.today, who: `${u.name} · ${r.label}${u.title ? ` · ${u.title}` : ''}`, userName: u.name, viewAs: viewAs(c, path),
      signedIn: !!c.session, preview: !c.session || !!c.demo, search: company, tabs: more.tabs ?? sectionTabs(c, path, url), panel: more.panel, eyebrow: more.eyebrow }), status);
  const staff = (title: string, body: string, sub?: string, actions?: string, more: { panel?: string; tabs?: string; eyebrow?: string } = {}) => page(title, body, 200, sub, actions, more);
  const notFound = () => page('Page not found', `<p>Nothing here. <a href="${r.home}">Go to your start page</a>.</p>`, 404);

  if (path === '/as') {
    if (!viewAsAllowed(c)) return page('Not available', `<p>"View as" is a demo switch for the owner. <a href="${r.home}">Go to your start page</a>.</p>`, 403);
    const next = findUser(url.searchParams.get('user') ?? '');
    if (!next) return notFound();
    const back = url.searchParams.get('back') ?? '/';
    const nr = role(next.role);
    const rule = PAGE_PERM.find(([re]) => re.test(back));
    const allowed = rule ? rule[1].some((p) => nr.perms.includes(p)) : nr.portal === 'company';
    const to = /^\/[\w/.-]*(\?[\w=&%.-]*)?$/.test(back) && !back.startsWith('//') && allowed && !back.startsWith('/leasing/') ? back : nr.home;
    return { status: 303, type: 'text/plain', body: '', headers: { Location: withMsg(to, 'ok', `Now viewing as ${next.name}, ${role(next.role).label.toLowerCase()}.`), 'Set-Cookie': `${USER_COOKIE}=${next.id}; Path=/; SameSite=Lax; HttpOnly` } };
  }
  const rule = PAGE_PERM.find(([re]) => re.test(path));
  if (rule && !rule[1].some((p) => can(c, p)) && !path.startsWith('/fonts/')) {
    if (path === '/' && r.home !== '/') return { status: 303, type: 'text/plain', body: '', headers: { Location: r.home } };
    return page('Not part of this role', `<p>${esc(u.name)} is a ${esc(r.label.toLowerCase())}, and that role doesn't see this page. <a href="${r.home}">Go to their start page</a>${viewAsAllowed(c) ? ', or use "View as" to switch' : ''}.</p>`, 403);
  }

  if (path.startsWith('/fonts/')) {
    const name = basename(path);
    const file = join(FONT_DIR, name);
    if (!/^[\w.-]+\.woff2$/.test(name) || !existsSync(file)) return notFound();
    return { status: 200, type: 'font/woff2', body: readFileSync(file), headers: { 'Cache-Control': 'max-age=86400' } };
  }
  if (path === '/') {
    const t = todayPage(c, url);
    return staff(t.title, t.body, t.sub, undefined, { panel: t.panel, eyebrow: `Today · ${fmtDate(c.today)}` });
  }
  if (path === '/leasing') {
    const p = pipelinePage(c, url);
    return staff('Leasing', p.body, 'Every renter from first question to move-in. Click anyone to open their file.', `<a class="btn secondary" href="/homes">Available homes</a>`, { panel: p.panel });
  }
  if (path === '/accounting') {
    const a = accountingPage(c, url);
    return staff('Accounting', a.body, `Every property's money, as of ${esc(fmtDate(c.today))}`, undefined, { tabs: a.tabs });
  }
  if (path === '/messages') {
    const m = inboxPage(c, url);
    return staff('Messages', m.body, m.unread ? `${m.unread} unread from renters and residents` : 'Every conversation with renters and residents', undefined, { tabs: m.tabs });
  }
  if (path === '/search') return staff('Search', searchPage(c, url.searchParams.get('q') ?? ''), url.searchParams.get('q') ? `Results for "${esc(url.searchParams.get('q'))}"` : undefined);
  const hm = path.match(/^\/leasing\/(h\d+)$/);
  if (hm) {
    const h = c.x.ops.get(hm[1]);
    if (h && !seesHousehold(c, h)) return page('Not one of your properties', `<p>${esc(h.name)} is at a property ${esc(u.name)} isn't assigned to.</p>`, 403);
    return h ? staff(h.name, householdPage(c, h, path), undefined, `<a class="btn secondary" href="/renter/${h.id}">See their view</a>`) : notFound();
  }
  if (path === '/homes') return staff('Available homes', homesPage(c), 'Open now or soon, with the full monthly price renters see');
  if (path === '/rent') return staff('Rent', rentPage(c), 'Who owes, payments made here, and late fees to fix');
  if (path === '/residents') {
    const p = residentsPage(c, url);
    return staff('Residents', p.body, 'Everyone living here or moving in. Click anyone to open their file.', undefined, { panel: p.panel });
  }
  if (path === '/renewals') {
    const p = renewalsPage(c, url);
    return staff('Renewals', p.body, 'Leases coming up, offers out, and who is staying. Click anyone to open their renewal.', undefined, { panel: p.panel });
  }
  if (path === '/moveouts') {
    const p = moveOutsPage(c, url);
    return staff('Move-outs', p.body, 'Who is leaving, the walk-through, and the deposit statement inside the NC deadline. Click anyone to open their move-out.', undefined, { panel: p.panel });
  }
  if (path === '/turns') return staff('Unit turns', turnsPage(c, url), 'Getting each empty home ready for the next resident, and how long it really takes');
  const tm = path.match(/^\/turns\/(t\d+)$/);
  if (tm) {
    const t = turns(c.x).get(tm[1]);
    if (!t) return notFound();
    if (!seesProp(c, t.propertyId)) return page('Not one of your properties', `<p>This home is at a property ${esc(u.name)} isn't assigned to.</p>`, 403);
    return staff(`Turn: ${(unitInfo(c.x, t.unitId)?.label ?? t.unitId).replace(', unit', '')}`, turnPage(c, t), t.status === 'ready' ? 'Ready for the next resident' : 'Getting the home ready for the next resident');
  }
  if (path === '/invoices') return staff('Vendor invoices', invoicesPage(c, url), 'Each vendor bill checked against its job and the agreed rates, then approved and paid');
  const im = path.match(/^\/invoices\/(i\d+)$/);
  if (im) {
    const i = invoices(c.x).get(im[1]);
    if (!i) return notFound();
    if (i.propertyId ? !seesProp(c, i.propertyId) : u.properties !== 'all') return page('Not one of your properties', `<p>This invoice is for a property ${esc(u.name)} isn't assigned to.</p>`, 403);
    return staff(`${i.vendorName} ${i.number}`, invoicePage(c, i), `Invoice ${i.id.toUpperCase()} · ${money(i.totalCents)}`);
  }
  if (REPORTS[path]) {
    const raw = url.searchParams.get('system') ?? 'all';
    const system = raw === 'all' || systemsIn(c.store).includes(raw) ? raw : 'all';
    const r = REPORTS[path];
    return staff(r.title, r.page(c, system), r.sub, systemFilter(c, path, system));
  }
  if (path === '/users') { const u = usersPage(c, url); return staff('Users and roles', u.body, 'Who works here, what they can see, and what they can do', undefined, { tabs: u.tabs }); }
  if (path === '/work') return staff(workTitle(c), workHome(c), r.portal === 'maintenance' ? `Maintenance portal · ${esc(u.name)}` : 'Every repair at your properties, from report to fixed');
  const wm = path.match(/^\/work\/(w\d+)$/);
  if (wm) {
    const w = work(c.x).get(wm[1]);
    if (!w) return notFound();
    if (!seesWork(c, w)) return page('Not one of your jobs', `<p>This work order isn't assigned to ${esc(u.name)}.</p>`, 403);
    return staff(w.title, workOrderPage(c, w));
  }
  if (path === '/connections') return staff('Connections', connectionsPage(c), 'The systems this reads from and writes back to');
  if (path === '/move') return staff('Move to HaiRent', movePage(c), 'Which system is the record for each property, and moving them over one at a time');
  const mm = path.match(/^\/move\/(m\d+)$/);
  if (mm) {
    const mv = moves(c.x).get(mm[1]);
    if (!mv) return notFound();
    if (!seesProp(c, mv.propertyId)) return page('Not part of this role', '<p>That property isn\'t one of yours.</p>', 403);
    const pn = c.store.get<Property>(mv.propertyId)?.name ?? '';
    return staff(`Moving ${pn}`, moveDetail(c, mv), `From ${systemLabel(mv.system)} to HaiRent`);
  }
  if (path === '/demo') {
    if (c.session && !c.demo) return notFound();
    return staff('Demo guide', demoPage(c), 'Ten minutes, one story: keep their system, see it work better, then move over');
  }
  if (path === '/send-back.csv') {
    const conn = url.searchParams.get('connection') ?? '';
    if (!c.connections.some((x) => x.connector.id === conn)) return notFound();
    return { status: 200, type: 'text/csv; charset=utf-8', body: sendBackCsv(c, conn), headers: { 'Content-Disposition': `attachment; filename="${conn}-changes.csv"` } };
  }
  if (path === '/renter') return html(renterPage({ ...rmode(c), title: 'Resident portal', band: pickerBand(), body: pickerPage(c), url }));
  if (path === '/renter/homes') return html(renterPage({ ...rmode(c), title: 'Find a home', band: homesBand(), body: homesListing(c), url, back: '/renter' }));
  const rr = path.match(/^\/renter\/(h\d+)(?:\/(messages|payments|repairs|documents))?(?:\/(new|w\d+))?$/);
  if (rr) {
    const h = c.x.ops.get(rr[1]);
    if (!h) return notFound();
    const page = (o: { title: string; band: string; body: string; tab: Parameters<typeof renterNav>[2]; back?: string }) =>
      html(renterPage({ ...rmode(c), title: o.title, band: o.band, body: o.body, url, who: h.name, back: o.back, nav: renterNav(c, h, o.tab), place: placeOf(c, h) }));
    const [, , section, sub] = rr;
    const lived = ['resident', 'moving_in'].includes(h.stage);
    if (section === 'repairs' && sub === 'new') return lived ? page({ title: 'Report a problem', tab: 'repairs', back: `/renter/${h.id}/repairs`, band: bandHead('Repairs', 'What needs fixing?', 'Tell us in a few words. We\'ll text you when it\'s booked.'), body: `<div class="rnarrow">${reportPage(c, h)}</div>` }) : notFound();
    if (section === 'repairs' && sub) {
      const w = work(c.x).get(sub);
      if (!w || w.householdId !== h.id) return notFound();
      return page({ title: w.title, tab: 'repairs', back: `/renter/${h.id}/repairs`, band: bandHead('Repair', w.title, `Reported ${esc(fmtWhen(w.createdAt))}`), body: `<div class="rnarrow">${residentWorkPage(c, h, w)}</div>` });
    }
    if (sub) return notFound();
    if (section === 'repairs') { if (!lived) return notFound(); const p = repairsPage(c, h); return page({ title: 'Repairs', tab: 'repairs', ...p }); }
    if (section === 'messages') {
      const body = renterMessagesPage(c, h);
      return page({ title: 'Messages', tab: 'messages', band: bandHead('Messages', 'The leasing office', 'We usually answer within a few hours on weekdays.'), body: `<div class="rnarrow">${body}</div>` });
    }
    if (section === 'payments') { if (!['resident', 'moved_out'].includes(h.stage)) return notFound(); const p = paymentsPage(c, h); return page({ title: 'Payments', tab: 'payments', ...p }); }
    if (section === 'documents') { const p = documentsPage(c, h); return page({ title: 'Lease and documents', tab: 'documents', ...p }); }
    // A resident opening their own home counts as seeing the renewal offer. Staff previews don't.
    if (c.session?.kind === 'resident' && c.session.subject === h.id) markRenewalViewed(c.x, h.id);
    const p = renterHome(c, h);
    return page({ title: h.name, tab: 'home', ...p });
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
    case 'sign': if (fromRenter(f) !== 'renter') throw new WorkflowError('People sign their own lease, from their portal.');
      sign(x, id, str(f, 'signer'), str(f, 'typed'), f.get('agree') === 'yes'); return { ok: 'Signed.' };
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
    case 'record_payment': {
      const h = recordPayment(x, id, dollars(f, 'amount', 'the amount received'), str(f, 'method') === 'money_order' ? 'money_order' : 'check', staffName(c), str(f, 'note'));
      return { ok: `Payment recorded for ${h.name}. ${goesBack(c, h.unitId)}` };
    }
    case 'adjust': {
      const kind = str(f, 'kind') === 'credit' ? 'credit' : 'charge';
      postAdjustment(x, id, kind, dollars(f, 'amount', 'the amount'), str(f, 'description'), staffName(c));
      return { ok: kind === 'credit' ? 'Credit posted.' : 'Charge posted.' };
    }
    case 'message': {
      const h = x.ops.get(id) ?? (() => { throw new WorkflowError('That person isn\'t on file.'); })();
      const asRenter = (f.get('back') ?? '').startsWith('/renter');
      const ch = str(f, 'channel');
      sendMessage(x, h, asRenter ? 'renter' : 'staff', asRenter ? h.name : staffName(c), str(f, 'body'), ch === 'email' || ch === 'text' || ch === 'app' ? ch : undefined);
      return { ok: asRenter ? 'Sent. The office usually answers within a few hours.' : `Message sent to ${h.name} (simulated).` };
    }
    case 'start_convo': {
      const h = x.ops.get(str(f, 'to'));
      if (!h || !seesHousehold(c, h)) throw new WorkflowError('Pick someone to message.');
      return { ok: '', to: `/messages?open=${h.id}` };
    }
    case 'bulk': {
      const ids = [...new Set(f.getAll('ids'))];
      const hs = ids.map((i) => x.ops.get(i)).filter((h): h is NonNullable<typeof h> => !!h && seesHousehold(c, h));
      if (!hs.length) throw new WorkflowError('Tick at least one household first.');
      const tpl = TEMPLATES.find((t) => t.key === str(f, 'template'));
      const typed = str(f, 'body');
      if (!tpl && !typed) throw new WorkflowError('Pick a message or write one.');
      let sent = 0, skipped = 0;
      for (const h of hs) {
        if (tpl && !typed && !tpl.fits(x, h)) { skipped++; continue; }
        sendMessage(x, h, 'staff', staffName(c), typed ? personalize(x, h, typed) : tpl!.body(x, h));
        sent++;
      }
      if (!sent) throw new WorkflowError(`That message doesn't fit anyone you picked${tpl ? ` (${tpl.label.toLowerCase()})` : ''}.`);
      return { ok: `Sent to ${sent} household${sent > 1 ? 's' : ''} (simulated)${skipped ? `. Skipped ${skipped} it didn't fit` : ''}.` };
    }
    case 'owner_contract': {
      const p = c.store.get<Property>(id);
      if (!p || !seesProp(c, p.id)) throw new WorkflowError('That property isn\'t one you look after.');
      const kind = str(f, 'feeKind') === 'per_home' ? 'per_home' : 'percent';
      const pctNum = (k: string, label: string) => { const v = Number(str(f, k).replace(/[%\s]/g, '') || '0'); if (!Number.isFinite(v)) throw new WorkflowError(`Enter ${label} as a number.`); return Math.round(v * 100); };
      saveContract(x, { propertyId: p.id, owner: str(f, 'owner'), feeKind: kind, feeRate: kind === 'percent' ? pctNum('feeRate', 'the fee') : dollars(f, 'feeRate', 'the fee per home'),
        minimumCents: str(f, 'minimum') ? dollars(f, 'minimum', 'the minimum') : 0, leasingFeeCents: str(f, 'leasingFee') ? dollars(f, 'leasingFee', 'the leasing fee') : 0,
        repairMarkup: pctNum('repairMarkup', 'the repair markup') }, staffName(c));
      return { ok: `Saved the owner's terms for ${p.name}.` };
    }
    case 'send_renewal': {
      const opts: RenewalOption[] = [];
      for (const m of [12, 6, 0] as RenewalTerm[]) if (str(f, `rent${m}`)) opts.push({ months: m, rentCents: dollars(f, `rent${m}`, 'each rent') });
      const h = sendRenewal(x, id, opts, staffName(c), str(f, 'respondBy') || undefined);
      return { ok: `Renewal offer sent to ${h.name} (simulated).` };
    }
    case 'remind_renewal': remindRenewal(x, id, staffName(c)); return { ok: 'Reminder sent (simulated).' };
    case 'withdraw_renewal': { const h = withdrawRenewal(x, id, staffName(c)); return { ok: `Withdrawn. ${h.name} no longer sees it.` }; }
    case 'countersign_renewal': { const h = countersignRenewal(x, id, staffName(c)); return { ok: `Countersigned. ${h.name} is renewed.` }; }
    case 'renew': {
      if (fromRenter(f) !== 'renter') throw new WorkflowError('Residents sign their own renewal, from their portal.');
      const m = Number(str(f, 'term'));
      if (m !== 12 && m !== 6 && m !== 0) throw new WorkflowError('Pick one of the options.');
      const h = acceptRenewal(x, id, m as RenewalTerm, str(f, 'signer'), str(f, 'typed'), f.get('agree') === 'yes');
      return { ok: h.renewal?.status === 'signed' ? 'Signed. The office countersigns next, and you\'ll get a copy.' : 'Signed. Everyone on the lease signs too.' };
    }
    case 'give_notice': {
      const renter = fromRenter(f) === 'renter';
      const h0 = x.ops.get(id);
      giveNotice(x, id, str(f, 'moveOut'), str(f, 'reason'), renter ? 'renter' : 'staff', renter ? (h0?.name ?? 'Resident') : staffName(c));
      return { ok: renter ? 'Got it. We\'ll send your move-out steps (simulated).' : 'Notice recorded.' };
    }
    case 'mo_address': saveForwardingAddress(x, id, str(f, 'address'), fromRenter(f) === 'renter' ? 'renter' : 'staff'); return { ok: 'Forwarding address saved.' };
    case 'mo_walk': {
      const h = bookWalkthrough(x, id, str(f, 'at'), fromRenter(f) === 'renter' ? 'renter' : 'staff');
      return { ok: `Walk-through booked for ${fmtWhen(h.moveOut!.walkthroughAt!)}.` };
    }
    case 'mo_step': markMoveOutStep(x, id, str(f, 'key'), fromRenter(f) === 'renter' ? 'renter' : 'staff'); return { ok: 'Done.' };
    case 'mo_inspect': {
      const notes: Record<string, string> = {};
      for (const r of ROOMS) notes[r] = str(f, `room_${r}`);
      const h = recordInspection(x, id, notes, staffName(c));
      const n = h.moveOut!.deductions.filter((d) => d.suggested).length;
      return { ok: n ? `Inspection saved. ${n} suggested charge${n > 1 ? 's' : ''} to check.` : 'Inspection saved. No damage found.' };
    }
    case 'mo_keys': { const h = keysBack(x, id, staffName(c)); return { ok: `Keys are back. The deposit statement for ${h.name} is due in 30 days.` }; }
    case 'mo_deposit': setDeposit(x, id, dollars(f, 'amount', 'the deposit held'), staffName(c)); return { ok: 'Deposit saved.' };
    case 'mo_add': addDeduction(x, id, str(f, 'kind') as DeductionKind, dollars(f, 'amount', 'the amount'), str(f, 'description'), str(f, 'room') || undefined, staffName(c)); return { ok: 'Charge added.' };
    case 'mo_keep': keepDeduction(x, id, Number(str(f, 'line')), staffName(c)); return { ok: 'Kept.' };
    case 'mo_remove': removeDeduction(x, id, Number(str(f, 'line')), staffName(c)); return { ok: 'Removed.' };
    case 'mo_send': {
      const kind = str(f, 'kind') === 'interim' ? 'interim' : 'final';
      const h = sendStatement(x, id, kind, staffName(c), str(f, 'method') === 'bank' ? 'bank' : 'check');
      return { ok: kind === 'interim' ? 'Interim accounting sent (simulated).' : `Deposit statement sent to ${h.name} (simulated). ${goesBack(c, h.unitId)}` };
    }
    case 'autopay': {
      const on = f.get('on') === 'yes';
      setAutopay(x, id, on, str(f, 'method') === 'card' ? 'card' : 'bank');
      return { ok: on ? 'Autopay is on.' : 'Autopay is off.' };
    }
    default: throw new WorkflowError('That action isn\'t known.');
  }
}

/** Where to send the browser after a step: a page on this site, keeping its tabs and open panel but not an old message. */
const safeBack = (v: string | null) => {
  if (!v || v.startsWith('//') || !/^\/[\w/-]*(\?[\w=&%.+-]*)?$/.test(v)) return '/';
  const [p, q] = v.split('?');
  const params = new URLSearchParams(q ?? '');
  params.delete('ok'); params.delete('err');
  const rest = params.toString();
  return rest ? `${p}?${rest}` : p;
};
const withMsg = (to: string, key: 'ok' | 'err', msg: string) => `${to}${to.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(msg)}`;

/** Handles a posted form: run the step, then send the browser back with a short message. */
const RESIDENT_ACTIONS = new Set(['book_new', 'apply', 'sign', 'pay', 'autopay', 'book_tour', 'item', 'message', 'renew', 'give_notice', 'mo_address', 'mo_walk', 'mo_step']);
/** Repair steps a signed-in resident can take on their own requests. The repair code checks the request is theirs. */
const RESIDENT_WORK = new Set(['wo_report', 'wo_confirm', 'wo_reopen', 'wo_note', 'wo_cancel']);

export function post(c: WebContext, rawUrl: string, body: string): Out {
  const m = new URL(rawUrl, 'http://local').pathname.match(/^\/do\/([a-z_]+)$/);
  if (!m) return html('<p>Not found</p>', 404);
  const f = new URLSearchParams(body);
  const back = safeBack(f.get('back'));
  if (m[1].startsWith('turn_')) {
    // Turn steps check the role and the property themselves.
    try {
      const r = turnAct(c, m[1], f);
      return redirect(withMsg(r.to ?? back, 'ok', r.ok));
    } catch (e) {
      if (e instanceof WorkflowError) return redirect(withMsg(back, 'err', e.message));
      throw e;
    }
  }
  if (m[1] === 'demo_reset') {
    if (!can(c, 'setup.connections') || (c.session && !c.demo)) return redirect(withMsg(back, 'err', 'Only the owner can reset the demo.'));
    return { ...redirect(back), later: resetDemo(c).then((day) => redirect(withMsg('/demo', 'ok', `The demo is back to the start, with sample dates as of ${fmtDate(day)}.`))) };
  }
  if (m[1].startsWith('move_')) {
    // Moving a property checks the role and the property itself. An export comes as a file upload.
    try {
      let fields = f, file: { name: string; content: string } | undefined;
      if (body.startsWith('--')) { const mp = parseMultipart(body); fields = mp.fields; file = mp.file; }
      const r = moveAct(c, m[1], fields, file);
      return redirect(withMsg(r.to ?? safeBack(fields.get('back')), 'ok', r.ok));
    } catch (e) {
      if (e instanceof WorkflowError) {
        const b = body.startsWith('--') ? safeBack(parseMultipart(body).fields.get('back')) : back;
        return redirect(withMsg(b, 'err', e.message));
      }
      throw e;
    }
  }
  if (m[1].startsWith('inv_')) {
    // Invoice steps check the role, the property and the vendor themselves.
    try {
      const r = invoiceAct(c, m[1], f);
      return redirect(withMsg(r.to ?? back, 'ok', r.ok));
    } catch (e) {
      if (e instanceof WorkflowError) return redirect(withMsg(back, 'err', e.message));
      throw e;
    }
  }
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
    return redirect(r.ok ? withMsg(r.to ?? back, 'ok', r.ok) : r.to ?? back);
  } catch (e) {
    if (e instanceof WorkflowError) return redirect(withMsg(back, 'err', e.message));
    throw e;
  }
}

/**
 * The password gate for a copy that is online. When DEMO_PASSWORD is set, every page asks for it
 * (any user name works). Comparing hashes keeps the check constant-time whatever the guess's length.
 */
export function gateOk(authHeader: string | undefined, password: string | undefined): boolean {
  if (!password) return true;
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/.exec(authHeader ?? '');
  if (!m) return false;
  const given = Buffer.from(m[1], 'base64').toString('utf8');
  const pass = given.includes(':') ? given.slice(given.indexOf(':') + 1) : '';
  const h = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(h(pass), h(password));
}

const SECURITY_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' };

function send(res: ServerResponse, out: Out): void {
  res.writeHead(out.status, { 'Content-Type': out.type, 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...out.headers });
  res.end(out.body);
}

// ---------------------------------------------------------------- Sign-in and the gate in front of every page

export interface Req { method: string; url: string; headers: Record<string, string | string[] | undefined>; body?: string; ip?: string }
export interface Gate {
  auth: Auth;
  /** Sample-data conveniences: one-click sample sign-ins, "View as" for the owner, staff previews of the renter app. */
  demo: boolean;
  /** The password shown on the sign-in page for sample accounts (demo only). */
  demoPassword?: string;
  /** Mark cookies Secure. Also turned on per request when a proxy says the visit came over https. */
  secure?: boolean;
}

/** Sets up sign-in for a context: makes the tables and, for the sample data, one account per person. */
export function makeGate(ctx: WebContext, o: { demo: boolean; accountPassword: string }): Gate {
  const auth = new Auth(ctx.store.db);
  seedDemoAccounts(auth, ctx.x.ops.all(), o.accountPassword);
  return { auth, demo: o.demo, demoPassword: o.demo ? o.accountPassword : undefined };
}

const DEMO_RESIDENT_STAGES = ['resident', 'moving_in', 'lease_sent', 'approved', 'applied'];
export function demoAccounts(ctx: WebContext): DemoAccount[] {
  const staff = USERS.map((u) => ({ email: demoStaffEmail(u), name: u.name, group: role(u.role).portal === 'maintenance' ? 'Maintenance' : 'Company', note: role(u.role).label }));
  const seen = new Set<string>();
  const res = ctx.x.ops.all().filter((h) => h.email && DEMO_RESIDENT_STAGES.includes(h.stage))
    .sort((a, b) => DEMO_RESIDENT_STAGES.indexOf(a.stage) - DEMO_RESIDENT_STAGES.indexOf(b.stage))
    .filter((h) => (seen.has(h.stage) && h.stage !== 'resident' ? false : (seen.add(h.stage), true))).slice(0, 6)
    .map((h) => ({ email: h.email!, name: h.name, group: 'Residents and applicants', note: STAGE_NOTE[h.stage] ?? '' }));
  return [...staff, ...res];
}
const STAGE_NOTE: Record<string, string> = { resident: 'Lives here', moving_in: 'Moving in', lease_sent: 'Lease to sign', approved: 'Approved', applied: 'Applied' };

/** Where someone lands after signing in. */
const homeOf = (s: Session) => s.kind === 'resident' ? `/renter/${s.subject}` : role(sessionUser(s)?.role ?? 'owner').home;

/** Only send people back to a page inside the app. */
const safeNext = (v: string | null | undefined) => v && /^\/[\w/.?=&%-]*$/.test(v) && !v.startsWith('//') && !v.startsWith('/signin') ? v : undefined;

const forbidden = (msg: string, home: string): Out => html(`<!doctype html><meta charset="utf-8"><title>Not part of your account</title><p style="font:15px system-ui;margin:40px">${esc(msg)} <a href="${esc(home)}">Go to your start page</a>.</p>`, 403);

/**
 * Every request goes through here: sign-in, then who may see what, then the page itself.
 * A resident session reaches only its own household's pages. A staff session gets exactly its own role;
 * only the owner, and only in the demo, can "View as" someone else.
 */
export function serve(ctx: WebContext, g: Gate, req: Req): Out {
  ctx.today = ctx.x.today; // a demo reset moves the day
  const url = new URL(req.url, 'http://local');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const hdr = (n: string) => { const v = req.headers[n]; return Array.isArray(v) ? v[0] : v; };
  const token = cookie(hdr('cookie'), SESSION_COOKIE);
  const session = g.auth.session(token);
  const secure = g.secure || hdr('x-forwarded-proto') === 'https';
  const sessionCookie = (v: string, maxAge: number) => `${SESSION_COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  const clearAs = `${USER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  const post_ = req.method === 'POST';

  if (path.startsWith('/fonts/') && !post_) return render(ctx, req.url);

  // A form posted from another site is refused, so no other page can act as a signed-in person.
  if (post_) {
    const origin = hdr('origin');
    const host = hdr('host');
    if (origin && host) {
      let same = false;
      try { same = new URL(origin).host === host; } catch { same = false; }
      if (!same) return { status: 403, type: 'text/plain', body: 'This form came from another site, so it was refused.' };
    }
  }

  if (path === '/signin') {
    if (!post_) {
      if (session) return redirect(homeOf(session));
      return html(signinPage({ next: safeNext(url.searchParams.get('next')), demo: g.demo ? demoAccounts(ctx) : undefined, demoPassword: g.demoPassword }));
    }
    const f = new URLSearchParams(req.body ?? '');
    const email = (f.get('email') ?? '').slice(0, 200);
    const r = g.auth.signIn(email, (f.get('password') ?? '').slice(0, 200), req.ip ?? '');
    const next = safeNext(f.get('next'));
    if ('error' in r) {
      const error = r.error === 'locked' ? 'Too many wrong tries. Wait 15 minutes, then try again.' : "That email and password don't match an account.";
      return html(signinPage({ error, email, next, demo: g.demo ? demoAccounts(ctx) : undefined, demoPassword: g.demoPassword }), r.error === 'locked' ? 429 : 401);
    }
    const to = next && (r.session.kind === 'staff' || next.startsWith(homeOf(r.session))) ? next : homeOf(r.session);
    return { status: 303, type: 'text/plain', body: '', headers: { Location: to, 'Set-Cookie': [sessionCookie(r.token, SESSION_HOURS * 3600), clearAs] } };
  }
  if (path === '/signout') {
    if (!post_) return redirect(session ? homeOf(session) : '/signin');
    g.auth.signOut(token);
    return { status: 303, type: 'text/plain', body: '', headers: { Location: '/signin', 'Set-Cookie': [sessionCookie('', 0), clearAs] } };
  }

  if (!session) return redirect(post_ ? '/signin' : `/signin${path === '/' ? '' : `?next=${encodeURIComponent(path + url.search)}`}`);

  if (session.kind === 'resident') {
    const own = `/renter/${session.subject}`;
    const mine = (p: string) => p === own || p.startsWith(own + '/');
    const c: WebContext = { ...ctx, user: undefined, session, demo: g.demo };
    if (!post_) {
      if (path === '/' || path === '/renter') return redirect(own);
      return mine(path) ? render(c, req.url) : forbidden("This page isn't part of your account.", own);
    }
    const m = path.match(/^\/do\/([a-z_]+)$/);
    const f = new URLSearchParams(req.body ?? '');
    const back = f.get('back') ?? '';
    const action = m?.[1] ?? '';
    const allowed = m && mine(back.split('?')[0]) && (action.startsWith('wo_') ? RESIDENT_WORK.has(action) : RESIDENT_ACTIONS.has(action) && action !== 'book_new' && f.get('id') === session.subject);
    return allowed ? post(c, req.url, req.body ?? '') : forbidden("That isn't something your account can do.", own);
  }

  const real = sessionUser(session);
  if (!real) { g.auth.signOut(token); return redirect('/signin'); }
  const base: WebContext = { ...ctx, user: real, session, demo: g.demo };
  // The owner can look through anyone's eyes in the demo. Everyone else is always themselves.
  const as = viewAsAllowed(base) ? findUser(cookie(hdr('cookie'), USER_COOKIE)) : undefined;
  const c: WebContext = as ? { ...base, user: as } : base;
  const renterSide = path === '/renter' || path.startsWith('/renter/');
  if (!post_) {
    // Staff can preview the renter app with sample data; with real residents that's their private space.
    if (renterSide && !g.demo) return redirect(role(real.role).home);
    return render(c, req.url);
  }
  const back = new URLSearchParams(req.body ?? '').get('back') ?? '';
  if (back.startsWith('/renter') && !g.demo) return forbidden('Staff act from the company side, not as a resident.', role(real.role).home);
  return post(c, req.url, req.body ?? '');
}

export function startWeb(ctx: WebContext, port = 3000, host = '127.0.0.1', password?: string, gate?: Gate): Promise<{ server: Server; url: string; gate: Gate }> {
  const g = gate ?? makeGate(ctx, { demo: true, accountPassword: 'demo' });
  const fail = (res: ServerResponse, e: unknown) => { console.error(e); send(res, { status: 500, type: 'text/plain', body: 'Something broke on our side. The details are in the server log.' }); };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/healthz') return send(res, { status: 200, type: 'text/plain', body: 'ok' });
    if (!gateOk(req.headers.authorization, password)) {
      return send(res, { status: 401, type: 'text/plain; charset=utf-8', body: 'This demo needs the password.', headers: { 'WWW-Authenticate': 'Basic realm="HaiRent demo", charset="UTF-8"' } });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') return send(res, { status: 405, type: 'text/plain', body: 'Method not allowed' });
    const r: Req = { method: req.method, url: req.url ?? '/', headers: req.headers, ip: req.socket.remoteAddress ?? '' };
    if (req.method === 'POST') {
      let body = '';
      req.setEncoding('utf8');
      // Uploaded report exports can be a few megabytes; every other form is small.
      const limit = /^\/do\/move_upload\b/.test(req.url ?? '') ? 8_000_000 : 100_000;
      req.on('data', (chunk: string) => { body += chunk; if (body.length > limit) req.destroy(); });
      req.on('end', () => {
        try {
          const out = serve(ctx, g, { ...r, body });
          if (out.later) out.later.then((o) => send(res, o), (e) => fail(res, e)); else send(res, out);
        } catch (e) { fail(res, e); }
      });
      return;
    }
    try { send(res, serve(ctx, g, r)); } catch (e) { fail(res, e); }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const p = typeof addr === 'object' && addr ? addr.port : port;
      resolve({ server, url: `http://${host === '127.0.0.1' ? 'localhost' : host}:${p}`, gate: g });
    });
  });
}

/** Every made-up renter, job, bill and turn, in the order they depend on each other. */
function seedAll(x: Ops): void {
  seedWorkflows(x);
  seedWork(x);
  seedMessages(x);
  seedOwners(x);
  seedRenewals(x);
  // Past turns first, so a turn that opens while the move-outs are seeded starts from a learned estimate.
  seedTurnHistory(x);
  seedMoveOuts(x);
  seedTurns(x);
  // Vendor bills last: they check against finished jobs and turns.
  seedInvoices(x);
}

/** Seeds the sample, moves its dates to this month when asked, and notes it as seeded. */
function seedDemo(ctx: { store: Store; x: Ops }, realToday?: string): string {
  const ai = ctx.x.ai;
  ctx.x.ai = undefined; // the sample never calls (or bills) the AI service
  ctx.x.today = DEMO_TODAY;
  seedAll(ctx.x);
  const months = realToday ? monthsToShift(DEMO_TODAY, realToday) : 0;
  if (months) shiftDatabase(ctx.store.db, months);
  const today = shiftIso(DEMO_TODAY, months);
  const meta = demoMeta(ctx.store);
  meta.set('seeded', 'yes'); meta.set('today', today); meta.set('seeded_at', new Date().toISOString());
  ctx.x.today = today;
  ctx.x.ai = ai;
  return today;
}

/**
 * The sample data plus the made-up renters, ready for the web app. `file` keeps it in a SQLite
 * file so changes survive a restart; `currentDates` moves the sample's dates to this month.
 * Tests use neither, so every number reads the same.
 */
export async function loadWebDemo(opts: { ai?: AiProvider; file?: string; currentDates?: boolean; realToday?: string } = {}): Promise<WebContext & { close: () => void }> {
  const demo = await loadDemo({ file: opts.file });
  const x = makeOps(demo.store, demo.today);
  const ctx = { store: demo.store, today: demo.today, connections: demo.connections, x, close: demo.close };
  if (!demo.saved) ctx.today = seedDemo(ctx, opts.currentDates || opts.realToday ? opts.realToday ?? new Date().toISOString().slice(0, 10) : undefined);
  // Set after seeding, so the sample requests never call (or bill) the AI service.
  x.ai = opts.ai ?? noAi();
  return ctx;
}

/**
 * Starts the demo over: every change is wiped, the samples are synced again and reseeded with
 * this month's dates. Sign-in accounts and who is signed in are kept.
 */
export async function resetDemo(ctx: WebContext, realToday = new Date().toISOString().slice(0, 10)): Promise<string> {
  const db = ctx.store.db;
  const keep = ['accounts', 'sessions', 'sqlite_sequence'];
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name).filter((t) => !keep.includes(t));
  for (const t of tables) db.exec(`DELETE FROM "${t}"`);
  db.exec("DELETE FROM sqlite_sequence WHERE name <> 'accounts'");
  for (const c of ctx.connections) c.summary = await syncConnector(c.connector, ctx.store);
  ctx.today = seedDemo(ctx, realToday);
  return ctx.today;
}

// Run directly: load the sample data and serve it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Changes are kept in data/hairent.db (HAIRENT_DATA=memory to start fresh every time), and the
  // sample's dates move to this month the first time it's seeded (HAIRENT_DATES=fixed keeps Dec 16, 2026).
  const dataFile = process.env.HAIRENT_DATA === 'memory' ? undefined : process.env.HAIRENT_DATA || join(root, 'data', 'hairent.db');
  const ctx = await loadWebDemo({ ai: aiFromEnv(), file: dataFile, currentDates: process.env.HAIRENT_DATES !== 'fixed' });
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST || '127.0.0.1';
  const password = process.env.DEMO_PASSWORD || undefined;
  const local = host === '127.0.0.1' || host === 'localhost';
  const demo = process.env.HAIRENT_DEMO !== 'off';
  const stop = (msg: string) => { console.error(msg); ctx.close(); process.exit(1); };
  // Never put an open copy on the internet by accident: the sample sign-ins are listed on the sign-in page.
  if (!local && demo && !password && process.env.ALLOW_OPEN !== '1') stop('Refusing to start on a public address in demo mode without DEMO_PASSWORD. Set DEMO_PASSWORD (or ALLOW_OPEN=1 if you really mean it).');
  // Outside the demo, the sample accounts need a real password instead of "demo".
  const accountPassword = demo ? 'demo' : process.env.ACCOUNT_PASSWORD ?? '';
  if (!demo && accountPassword.length < 12) stop('With HAIRENT_DEMO=off, set ACCOUNT_PASSWORD (12 characters or more) for the accounts.');
  try {
    const gate = makeGate(ctx, { demo, accountPassword });
    gate.secure = process.env.COOKIE_SECURE === '1';
    const { url } = await startWeb(ctx, port, host, password, gate);
    if (password) console.log('Password gate is on (DEMO_PASSWORD).');
    console.log(dataFile ? `Changes are saved in ${dataFile}. Sample data is as of ${ctx.today}; Setup, Demo guide, Reset the demo starts it over.` : 'Changes are kept in memory and lost when it stops (HAIRENT_DATA=memory).');
    console.log(ctx.x.ai?.available ? `AI help is on (${ctx.x.ai.name}).` : `AI help is off. ${ctx.x.ai?.why ?? ''}`);
    console.log(`\nThe app is running. Open this in your browser:\n\n    ${url}\n\n${demo ? 'Pick a sample account on the sign-in page (every sample password is "demo").' : 'Demo conveniences are off (HAIRENT_DEMO=off).'}\nPress Ctrl+C to stop.`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') stop(`Port ${port} is busy. Try: PORT=3001 npm run web`);
    else stop((e as Error).message);
  }
}
