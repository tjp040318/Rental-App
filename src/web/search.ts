// Search across people, homes and repair jobs (Command K). Shows only what this role can see.
import type { WebContext } from './context.ts';
import { can, households, seesPropName } from './context.ts';
import { esc, avatar, chip } from './ui.ts';
import { unitInfo, money } from '../ops/leasing.ts';
import { rentRoll } from '../product/reports.ts';
import { workList } from './work.ts';
import { openHref } from './staff.ts';

export function searchPage(c: WebContext, q: string): string {
  const term = q.trim().toLowerCase();
  if (!term) return '<p class="empty">Type a name, a unit number, a property or a repair. Press Command K (Control K on Windows) from any page to jump here.</p>';
  const has = (...vals: (string | undefined)[]) => vals.some((v) => (v ?? '').toLowerCase().includes(term));
  const peopleOk = can(c, 'leasing.view') || can(c, 'residents.view') || can(c, 'money.view');
  const people = peopleOk ? households(c).filter((h) => has(h.name, h.email, h.phone, unitInfo(c.x, h.unitId)?.label)).slice(0, 24) : [];
  const base = can(c, 'leasing.view') ? '/leasing' : '/residents';
  const homes = can(c, 'reports.view') || can(c, 'leasing.view') ? rentRoll(c.store).filter((r) => seesPropName(c)(r.property) && has(r.property, r.unit, r.residents, `${r.property} ${r.unit}`)).slice(0, 24) : [];
  const jobs = workList(c).filter((w) => has(w.title, w.description, unitInfo(c.x, w.unitId)?.label)).slice(0, 24);
  const group = (title: string, items: string[]) => items.length ? `<h2>${esc(title)} · ${items.length}</h2><div class="res">${items.join('')}</div>` : '';
  const out = [
    group('People', people.map((h) => `<a class="rescard" href="${openHref(base, h.id)}">${avatar(h.name)}<div style="min-width:0"><div class="t">${esc(h.name)}</div><div class="d">${esc(unitInfo(c.x, h.unitId)?.label ?? 'No home picked')}</div></div></a>`)),
    group('Homes', homes.map((r) => `<a class="rescard" href="${can(c, 'reports.view') ? '/rent-roll' : '/homes'}">${avatar(r.unit)}<div style="min-width:0"><div class="t">${esc(r.property)} ${esc(r.unit)}</div><div class="d">${esc(r.residents || 'Empty')} · ${esc(money(r.rentCents))}</div></div></a>`)),
    group('Repair jobs', jobs.map((w) => `<a class="rescard" href="/work/${w.id}">${avatar(w.title)}<div style="min-width:0"><div class="t">${esc(w.title)}</div><div class="d">${esc(unitInfo(c.x, w.unitId)?.label ?? '')} ${w.priority === 'emergency' ? chip('Emergency', 'bad') : ''}</div></div></a>`)),
  ].join('');
  return out || `<p class="empty">Nothing matches "${esc(q)}". Try part of a name or a unit number.</p>`;
}
