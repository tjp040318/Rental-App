// Who can see and do what. Three portals share one data model:
//   company portal   (staff at the management company)
//   maintenance portal (in-house technicians and outside vendors)
//   resident portal  (renters and applicants, each sees only their own household)
// Every role is also limited to the properties it's assigned to.

export type Portal = 'company' | 'maintenance' | 'resident';

export type Perm =
  | 'leasing.view'        // pipeline, household files, available homes
  | 'leasing.work'        // add leads, reply, book and mark tours, reminders, close leads, move-in steps
  | 'screening.details'   // income, credit score, evictions, adverse action notices
  | 'screening.decide'    // approve, approve with a condition, deny
  | 'lease.send'          // send a lease for signature
  | 'lease.countersign'   // sign for the owner
  | 'keys'                // hand over keys at move-in
  | 'residents.view'      // resident list and contact details
  | 'money.view'          // balances, payments, rent page, late-fee checks
  | 'money.edit'          // post charges and credits, fix late fees, refunds (next rounds)
  | 'deposits.return'     // approve move-out deductions and deposit refunds (next rounds)
  | 'accounting'          // ledger, trust account, owner statements, paying approved vendor bills
  | 'messages'            // message renters and residents, one at a time or in bulk
  | 'reports.view'        // rent roll, who owes, leases ending, data problems
  | 'maintenance.all'     // every work order: assign, schedule, approve vendor costs
  | 'maintenance.request' // log a repair request for a resident (a call or a walk-in) and see its status
  | 'maintenance.assigned'// work orders assigned to me
  | 'vendor.jobs'         // an outside vendor's own jobs, invoices and photos
  | 'setup.connections'   // connect systems, see what's waiting to go back
  | 'users.manage';       // add people, set roles and properties

export const PERM_LABEL: Record<Perm, string> = {
  'leasing.view': 'See leads, applicants and available homes',
  'leasing.work': 'Work leads: reply, tours, reminders, move-in steps',
  'screening.details': 'See income, credit and screening details',
  'screening.decide': 'Approve or deny applications',
  'lease.send': 'Send leases for signature',
  'lease.countersign': 'Countersign leases for the owner',
  'keys': 'Hand over keys',
  'residents.view': 'See residents and their contact details',
  'money.view': 'See balances, payments and rent',
  'money.edit': 'Post charges and credits, fix late fees',
  'deposits.return': 'Approve deposit deductions and refunds',
  'accounting': 'Ledger, trust account, owner statements, paying vendor bills',
  'messages': 'Message renters and residents',
  'reports.view': 'See reports',
  'maintenance.all': 'See and assign every work order, approve vendor costs',
  'maintenance.request': 'Log repair requests for residents and see their status',
  'maintenance.assigned': 'See and update work orders assigned to them',
  'vendor.jobs': 'See their own jobs, send invoices and photos',
  'setup.connections': 'Connect systems and see what goes back to them',
  'users.manage': 'Add people and set their roles',
};

export const PERM_ORDER = Object.keys(PERM_LABEL) as Perm[];

export type RoleId = 'owner' | 'regional' | 'property_manager' | 'leasing_agent' | 'accountant' | 'maintenance_supervisor' | 'technician' | 'vendor' | 'resident';

export interface Role { id: RoleId; label: string; portal: Portal; perms: Perm[]; home: string; why: string }

const ALL_COMPANY: Perm[] = PERM_ORDER.filter((p) => p !== 'maintenance.assigned' && p !== 'vendor.jobs');

export const ROLES: Role[] = [
  { id: 'owner', label: 'Owner or executive', portal: 'company', home: '/', perms: ALL_COMPANY,
    why: 'Runs the company: sees everything, sets up systems and people.' },
  { id: 'regional', label: 'Regional manager', portal: 'company', home: '/',
    perms: ALL_COMPANY.filter((p) => p !== 'users.manage' && p !== 'setup.connections'),
    why: 'Oversees several properties and their managers; approves exceptions.' },
  { id: 'property_manager', label: 'Property manager', portal: 'company', home: '/',
    perms: ['leasing.view', 'leasing.work', 'screening.details', 'screening.decide', 'lease.send', 'lease.countersign', 'keys', 'residents.view',
      'money.view', 'money.edit', 'deposits.return', 'messages', 'reports.view', 'maintenance.all', 'maintenance.request'],
    why: 'Runs one or two properties day to day; decides applications and signs leases.' },
  { id: 'leasing_agent', label: 'Leasing agent', portal: 'company', home: '/',
    perms: ['leasing.view', 'leasing.work', 'lease.send', 'keys', 'residents.view', 'messages', 'maintenance.request'],
    why: 'Works leads, tours and move-ins. Sees the screening result but not credit or income details, and a manager makes the decision.' },
  { id: 'accountant', label: 'Accountant', portal: 'company', home: '/accounting',
    perms: ['residents.view', 'money.view', 'money.edit', 'deposits.return', 'messages', 'accounting', 'reports.view'],
    why: 'Handles money and books across every property; no leasing or screening.' },
  { id: 'maintenance_supervisor', label: 'Maintenance supervisor', portal: 'maintenance', home: '/work',
    perms: ['maintenance.all'],
    why: 'Assigns and schedules all work orders, manages vendors and make-ready.' },
  { id: 'technician', label: 'Maintenance technician', portal: 'maintenance', home: '/work',
    perms: ['maintenance.assigned'],
    why: 'Sees only the jobs assigned to them: the home, the problem, entry permission and a way to reach the resident through the app.' },
  { id: 'vendor', label: 'Outside vendor', portal: 'maintenance', home: '/work',
    perms: ['vendor.jobs'],
    why: 'A plumber or HVAC company: only their own jobs, no resident phone numbers or balances.' },
  { id: 'resident', label: 'Resident or applicant', portal: 'resident', home: '/renter',
    perms: [],
    why: 'Sees only their own household: tour, application, lease, payments, requests.' },
];

export const role = (id: RoleId) => ROLES.find((r) => r.id === id)!;

export interface User { id: string; name: string; role: RoleId; properties: string[] | 'all'; title?: string }

// Made-up people for the demo. Property ids match the sample data.
export const PROPS = { oak: 'oakridge-export/property/oak1', maple: 'triangle-rentvine/property/11', pine: 'triangle-rentvine/property/12' };

export const USERS: User[] = [
  { id: 'avery', name: 'Avery Stone', role: 'owner', properties: 'all' },
  { id: 'morgan', name: 'Morgan Reyes', role: 'regional', properties: [PROPS.maple, PROPS.pine], title: 'Triangle region' },
  { id: 'dev', name: 'Dev Patel', role: 'property_manager', properties: [PROPS.oak] },
  { id: 'kim', name: 'Kim Alvarez', role: 'leasing_agent', properties: [PROPS.oak, PROPS.maple] },
  { id: 'lena', name: 'Lena Brooks', role: 'accountant', properties: 'all' },
  { id: 'ray', name: 'Ray Ortiz', role: 'maintenance_supervisor', properties: 'all' },
  { id: 'tomas', name: 'Tomas Silva', role: 'technician', properties: [PROPS.oak] },
  { id: 'quinn', name: 'Quinn Harper', role: 'technician', properties: [PROPS.maple, PROPS.pine] },
  { id: 'acme', name: 'Bright Line Plumbing', role: 'vendor', properties: [], title: 'Plumbing' },
  { id: 'polar', name: 'Polar Air HVAC', role: 'vendor', properties: [], title: 'Heating and air' },
];

export const DEFAULT_USER = USERS[0];
export const findUser = (id: string | undefined) => USERS.find((u) => u.id === id);
export const can = (u: User, p: Perm) => role(u.role).perms.includes(p);
export const seesProperty = (u: User, propertyId: string | undefined) =>
  u.properties === 'all' || (propertyId !== undefined && u.properties.includes(propertyId));

/** Which permission each staff action needs. Actions from the resident portal are checked separately. */
export const ACTION_PERM: Record<string, Perm> = {
  add_lead: 'leasing.work', reply: 'leasing.work', book_tour: 'leasing.work', tour_done: 'leasing.work', no_show: 'leasing.work',
  remind: 'leasing.work', lost: 'leasing.work', item: 'leasing.work',
  decide: 'screening.decide', send_lease: 'lease.send', countersign: 'lease.countersign', keys: 'keys',
  record_payment: 'money.edit', adjust: 'money.edit', message: 'messages', bulk: 'messages', start_convo: 'messages', owner_contract: 'accounting',
  send_renewal: 'lease.send', withdraw_renewal: 'lease.send', remind_renewal: 'leasing.work', countersign_renewal: 'lease.countersign',
  give_notice: 'leasing.work', renew: 'leasing.work',
  mo_address: 'leasing.work', mo_walk: 'leasing.work', mo_step: 'leasing.work', mo_inspect: 'leasing.work', mo_keys: 'keys',
  mo_deposit: 'deposits.return', mo_add: 'deposits.return', mo_keep: 'deposits.return', mo_remove: 'deposits.return', mo_send: 'deposits.return',
};

/** Who in the demo could do it instead, for a plain "ask Dev" message. */
export function whoCan(p: Perm): string {
  const roles = ROLES.filter((r) => r.portal === 'company' && r.perms.includes(p) && r.id !== 'owner').map((r) => r.label.toLowerCase());
  return roles.length ? roles.join(' or ') : 'the owner';
}
