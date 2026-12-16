// Users and roles (company portal) and the maintenance portal's first screen.
import type { WebContext } from './context.ts';
import { userOf, can, viewAsAllowed } from './context.ts';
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
  if (!viewAsAllowed(c)) return '';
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
      esc(propertyNames(c, u)), viewAsAllowed(c) ? `<a href="/as?user=${esc(u.id)}&amp;back=/">View as →</a>` : ''];
  });
  return `<p class="muted" style="margin-top:-6px">Each person has one role, and sees only the properties they're assigned to. Residents and applicants sign in to the resident portal and see only their own household.</p>
    ${table(['Person', 'Role', 'Portal', 'Properties', ''], rows)}
    <h2>What each role can do</h2>${permissionMatrix()}
    <h2>Why each role is set up this way</h2>${card(`<ul class="small" style="margin:0;padding-left:18px">${ROLES.map((r) => `<li><strong>${esc(r.label)}:</strong> ${esc(r.why)}</li>`).join('')}</ul>`)}
    <p class="small muted">Adding people, changing roles and sign-in come with the next rounds. For now, use "View as" at the bottom left to see the app as each person.</p>`;
}

export const userById = findUser;
