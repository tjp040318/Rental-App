// Users and roles (company portal) and the maintenance portal's first screen.
import type { WebContext } from './context.ts';
import { userOf, can } from './context.ts';
import { esc, card, chip, table } from './ui.ts';
import { ROLES, USERS, PERM_LABEL, PERM_ORDER, role, findUser } from '../auth/roles.ts';
import type { Portal, User } from '../auth/roles.ts';
import type { Property } from '../model.ts';

const PORTAL_LABEL: Record<Portal, string> = { company: 'Company portal', maintenance: 'Maintenance portal', resident: 'Resident portal' };

export function propertyNames(c: WebContext, u: User): string {
  if (u.properties === 'all') return 'All properties';
  if (!u.properties.length) return 'Only jobs sent to them';
  const names = new Map(c.store.all<Property>('property').map((p) => [p.id, p.name]));
  return u.properties.map((p) => names.get(p) ?? p).join(', ');
}

/** The "View as" menu at the bottom of the left rail. */
export function viewAs(c: WebContext, path: string): string {
  const u = userOf(c);
  const groups = (['company', 'maintenance'] as Portal[]).map((p) => `<optgroup label="${esc(PORTAL_LABEL[p])}">${USERS.filter((x) => role(x.role).portal === p)
    .map((x) => `<option value="${esc(x.id)}"${x.id === u.id ? ' selected' : ''}>${esc(x.name)}, ${esc(role(x.role).label.toLowerCase())}</option>`).join('')}</optgroup>`).join('');
  return `<form class="viewas" method="get" action="/as"><label for="viewas">View as</label><input type="hidden" name="back" value="${esc(path)}">
    <select class="input" id="viewas" name="user" onchange="this.form.submit()">${groups}</select><noscript><button class="btn secondary">Switch</button></noscript>
    <div class="rolehint">${esc(propertyNames(c, u))}</div></form>`;
}

export function permissionMatrix(): string {
  const cols = ROLES.filter((r) => r.portal !== 'resident');
  return `<div class="tablewrap"><table class="matrix"><thead><tr><th>What they can do</th>${cols.map((r) => `<th class="num">${esc(r.label)}</th>`).join('')}</tr></thead><tbody>${
    PERM_ORDER.map((p) => `<tr><td style="white-space:normal">${esc(PERM_LABEL[p])}</td>${cols.map((r) => `<td class="num">${r.perms.includes(p) ? '<span class="yes" aria-label="yes">✓</span>' : '<span class="dim" aria-label="no">–</span>'}</td>`).join('')}</tr>`).join('')
  }</tbody></table></div>`;
}

export function usersPage(c: WebContext): string {
  const rows = USERS.map((u) => {
    const r = role(u.role);
    return [`<strong>${esc(u.name)}</strong>${u.title ? ` <span class="dim small">${esc(u.title)}</span>` : ''}`, esc(r.label), chip(PORTAL_LABEL[r.portal].replace(' portal', ''), r.portal === 'company' ? 'teal' : 'indigo'),
      esc(propertyNames(c, u)), `<a href="/as?user=${esc(u.id)}&amp;back=/">View as →</a>`];
  });
  return `<p class="muted" style="margin-top:-6px">Each person has one role, and sees only the properties they're assigned to. Residents and applicants sign in to the resident portal and see only their own household.</p>
    ${table(['Person', 'Role', 'Portal', 'Properties', ''], rows)}
    <h2>What each role can do</h2>${permissionMatrix()}
    <h2>Why each role is set up this way</h2>${card(`<ul class="small" style="margin:0;padding-left:18px">${ROLES.map((r) => `<li><strong>${esc(r.label)}:</strong> ${esc(r.why)}</li>`).join('')}</ul>`)}
    <p class="small muted">Adding people, changing roles and sign-in come with the next rounds. For now, use "View as" at the bottom left to see the app as each person.</p>`;
}

/** Maintenance portal. Work orders are the next module; this shows each role what it will hold. */
export function workPage(c: WebContext): string {
  const u = userOf(c);
  const screens = can(c, 'maintenance.all')
    ? ['Work order board: new, scheduled, in progress, waiting on parts, done', 'Assign to a technician or a vendor, set the time window, approve vendor costs',
      'Emergency path: water, no heat, no power, gas smell go to the on-call tech at once', 'Make-ready board for homes between residents', 'Vendors: insurance on file, rates, invoices']
    : can(c, 'vendor.jobs')
      ? ['Jobs sent to your company, with the address, the problem and photos', 'Accept a job and pick a time window', 'Upload before and after photos, send your invoice', 'Message the office through the app (resident phone numbers stay private)']
      : ['My jobs today, in route order', 'The problem, photos, and whether the resident gave permission to enter', 'Start, pause for parts, finish with photos and notes', 'Message the resident through the app'];
  return `${card(`<h3>Built next round</h3><p class="muted" style="margin-top:0">Maintenance and work orders are the next module. Here is what ${esc(u.name)} will see here:</p><ul>${screens.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`)}
    ${card(`<h3>What this role can't see</h3><p class="muted" style="margin:0">${can(c, 'maintenance.all') ? 'Applications, screening, leases and money. They see residents\' names and units so they can arrange entry.' : 'Applications, screening, leases, balances, other properties, and residents\' phone numbers and email.'}</p>`)}`;
}

export const userById = findUser;
