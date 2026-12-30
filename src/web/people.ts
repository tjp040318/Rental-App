// Users and roles (company portal) and the maintenance portal's first screen.
import type { WebContext } from './context.ts';
import { userOf, can, viewAsAllowed } from './context.ts';
import { esc, card, chip, table, tabs, avatar, stat } from './ui.ts';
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

/** Users and roles, in three layers: the people, what each role is for, and the full comparison. */
export function usersPage(c: WebContext, url: URL): { body: string; tabs: string } {
  const t = (['people', 'roles', 'compare'] as const).find((k) => k === url.searchParams.get('tab')) ?? 'people';
  const staffRoles = ROLES.filter((r) => r.portal !== 'resident');
  const bar = tabs([{ label: 'People', href: '/users', on: t === 'people', count: USERS.length }, { label: 'Roles', href: '/users?tab=roles', on: t === 'roles', count: staffRoles.length }, { label: 'Compare roles', href: '/users?tab=compare', on: t === 'compare' }]);
  const can = (r: (typeof ROLES)[number]) => PERM_ORDER.filter((p) => r.perms.includes(p));
  let body = '';
  if (t === 'people') {
    const inPortal = (p: Portal) => USERS.filter((u) => role(u.role).portal === p);
    const person = (u: User) => {
      const r = role(u.role);
      return `<div class="ucard">${avatar(u.name, 'lg')}<div style="min-width:0;flex:1"><div class="uname">${esc(u.name)}</div><div class="small muted">${esc(r.label)}${u.title ? ` · ${esc(u.title)}` : ''}</div>
        <div class="small" style="margin-top:8px">${chip(propertyNames(c, u), u.properties === 'all' ? 'teal' : 'gray')}</div></div>
        ${viewAsAllowed(c) ? `<a class="btn secondary" href="/as?user=${esc(u.id)}&amp;back=/">View as</a>` : ''}</div>`;
    };
    body = `<div class="stats">${stat('People', String(USERS.length), 'with a company or maintenance sign-in')}${stat('Roles', String(staffRoles.length), 'each with its own screens')}${stat('Properties', String(c.store.all<Property>('property').length), 'people see only theirs')}</div>
      ${(['company', 'maintenance'] as Portal[]).map((p) => `<h2>${esc(PORTAL_LABEL[p])}</h2><div class="ugrid">${inPortal(p).map(person).join('')}</div>`).join('')}
      <div class="note" style="margin-top:20px">Residents and applicants sign in to the resident portal and see only their own household. Adding people, changing a role and inviting by email come next; for now, View as shows the app exactly as each person sees it.</div>`;
  } else if (t === 'roles') {
    body = `<div class="rgrid2">${staffRoles.map((r) => card(`<div style="display:flex;justify-content:space-between;gap:10px;align-items:baseline"><h3 style="font-family:var(--serif);font-weight:400;font-size:24px;margin:0">${esc(r.label)}</h3>${chip(PORTAL_LABEL[r.portal].replace(' portal', ''), r.portal === 'company' ? 'teal' : 'indigo')}</div>
      <p class="muted" style="margin:6px 0 12px">${esc(r.why)}</p><div class="small dim" style="margin-bottom:6px">Can do ${can(r).length} of ${PERM_ORDER.length} things</div>
      <ul class="perms">${can(r).map((p) => `<li>${esc(PERM_LABEL[p])}</li>`).join('')}</ul>
      <div class="small muted" style="margin-top:10px">${esc(USERS.filter((u) => u.role === r.id).map((u) => u.name).join(', ') || 'Nobody yet')}</div>`)).join('')}</div>`;
  } else body = `<p class="muted" style="margin-top:0">Every role side by side. A tick means people in that role can do it, at the properties they're assigned to.</p>${permissionMatrix()}`;
  return { body, tabs: bar };
}

export const userById = findUser;
