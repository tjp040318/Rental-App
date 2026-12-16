import type { Store } from '../store.ts';
import type { Connection } from '../demo-data.ts';
import type { Ops, Availability, LateFeeIssue } from '../ops/leasing.ts';
import { availability, lateFeeIssues, unitInfo } from '../ops/leasing.ts';
import type { Household } from '../ops/types.ts';
import type { User, Perm } from '../auth/roles.ts';
import { DEFAULT_USER, can as userCan, seesProperty, findUser } from '../auth/roles.ts';
import type { Property, Unit, Lease } from '../model.ts';
import type { Session } from '../auth/session.ts';

/**
 * `session` is who signed in (set by the server; tests that call render directly leave it out).
 * `demo` turns on the sample-data conveniences: one-click sample sign-ins, "View as" for the owner,
 * and staff previews of the renter app.
 */
export interface WebContext { store: Store; today: string; connections: Connection[]; x: Ops; user?: User; session?: Session; demo?: boolean }

export const userOf = (c: WebContext): User => c.user ?? DEFAULT_USER;
export const can = (c: WebContext, p: Perm) => userCan(userOf(c), p);
export const staffName = (c: WebContext) => userOf(c).name;

/** "View as" is a demo switch for the owner only. Without a session (tests, scripts) it stays on. */
export const viewAsAllowed = (c: WebContext) => !c.session || (!!c.demo && c.session.kind === 'staff' && findUser(c.session.subject)?.role === 'owner');

/** The property a household belongs to. Leads with no home picked yet are visible to anyone who works leads. */
export const householdProperty = (c: WebContext, h: Household) => unitInfo(c.x, h.unitId)?.property.id;
export const seesHousehold = (c: WebContext, h: Household) => {
  const p = householdProperty(c, h);
  return p === undefined || seesProperty(userOf(c), p);
};
export const seesProp = (c: WebContext, propertyId: string | undefined) => seesProperty(userOf(c), propertyId);

/** Property names this person can see, for filtering report rows (which carry the property name). */
export function seesPropName(c: WebContext): (name: string) => boolean {
  const ok = new Set(c.store.all<Property>('property').filter((p) => seesProp(c, p.id)).map((p) => p.name));
  return (name) => ok.has(name);
}

/** The property behind any record (a unit, lease, property or ledger entry). */
export function propertyOfRecord(c: WebContext, recordId: string): string | undefined {
  const r = c.store.get<{ propertyId?: string; leaseId?: string; unitId?: string }>(recordId);
  if (!r) return undefined;
  if (recordId.includes('/property/')) return recordId;
  if (r.propertyId) return r.propertyId;
  if (r.leaseId) return c.store.get<Lease>(r.leaseId)?.propertyId;
  if (r.unitId) return c.store.get<Unit>(r.unitId)?.propertyId;
  return undefined;
}

export const households = (c: WebContext): Household[] => c.x.ops.all().filter((h) => seesHousehold(c, h));
export const homes = (c: WebContext): Availability[] => availability(c.x).filter((a) => seesProp(c, unitInfo(c.x, a.unitId)?.property.id));
export const feeIssues = (c: WebContext): LateFeeIssue[] => lateFeeIssues(c.x).filter((f) => seesProp(c, c.store.get<Lease>(f.leaseId)?.propertyId));
