// Realistic fake renters at every step, so the workflow has something to show.
// Names, emails and numbers are made up. Screening results are simulated.
import type { Ops } from './leasing.ts';
import { createInquiry, bookTour, markTour, submitApplication, sendLease, sign, countersign, completeItem, seedResidents } from './leasing.ts';

const U = {
  oak103: 'oakridge-export/unit/oak1-103',
  oak202: 'oakridge-export/unit/oak1-202',
  oak203: 'oakridge-export/unit/oak1-203',
  mapleB1: 'triangle-rentvine/unit/103',
  pine1: 'triangle-rentvine/unit/201',
};

export function seedWorkflows(x: Ops): void {
  if (x.ops.all().length) return;
  const at = (t: string): Ops => ({ ...x, now: () => t });
  const app = (o: Partial<Parameters<typeof submitApplication>[2]> & { monthlyIncomeCents: number }) => ({
    coApplicants: [], pets: [], vehicles: 1, occupants: 0, consent: true, incomeCheck: 'payroll_link' as const, ...o,
  });

  // New inquiry nobody has answered yet.
  createInquiry(at('2026-12-15T21:40'), { name: 'Maya Thompson', email: 'maya.thompson@example.com', phone: '919-555-0311', source: 'Zillow', unitId: U.pine1, desiredMoveIn: '2027-01-15' });

  // Booked a self-guided tour on their own, after hours.
  createInquiry(at('2026-12-15T19:05'), { name: 'Luis Herrera', email: 'luis.herrera@example.com', phone: '919-555-0322', source: 'Website', unitId: U.oak203, desiredMoveIn: '2027-02-01',
    tour: { at: '2026-12-17T10:00', kind: 'self_guided' } });

  // Toured two days ago, hasn't applied.
  const priya = createInquiry(at('2026-12-12T11:15'), { name: 'Priya Shah', email: 'priya.shah@example.com', phone: '919-555-0333', source: 'Apartments.com', unitId: U.pine1, desiredMoveIn: '2027-01-15' }, 'renter');
  bookTour(at('2026-12-12T11:30'), priya.id, '2026-12-14T14:00', 'in_person', 'staff');
  markTour(at('2026-12-14T14:40'), priya.id, 'done');

  // Applied with a payroll connection and meets every rule: approved automatically.
  const ben = createInquiry(at('2026-12-10T16:20'), { name: 'Ben Carter', email: 'ben.carter@example.com', phone: '919-555-0344', source: 'Walk-in', unitId: U.oak103, desiredMoveIn: '2027-01-01' }, 'staff');
  bookTour(at('2026-12-10T16:25'), ben.id, '2026-12-12T15:00', 'in_person', 'staff');
  markTour(at('2026-12-12T15:45'), ben.id, 'done');
  submitApplication(at('2026-12-15T09:30'), ben.id, app({ coApplicants: [{ name: 'Ana Carter', email: 'ana.carter@example.com' }], monthlyIncomeCents: 600000,
    employer: 'Triangle Health', pets: [{ kind: 'Cat' }], report: { creditScore: 712, evictionsInLookback: 0 } }));

  // Income between 2.5x and 3x, and pay stubs uploaded: a manager has to decide.
  const dana = createInquiry(at('2026-12-13T08:50'), { name: 'Dana Wright', email: 'dana.wright@example.com', phone: '919-555-0355', source: 'Zillow', unitId: U.pine1, desiredMoveIn: '2027-01-15' });
  submitApplication(at('2026-12-15T16:10'), dana.id, app({ monthlyIncomeCents: 610000, employer: 'Self-employed (design)', incomeCheck: 'documents', vehicles: 2,
    report: { creditScore: 688, evictionsInLookback: 0 } }));

  // Lease out for signature; one of two signers is done.
  const marcus = createInquiry(at('2026-12-06T10:00'), { name: 'Marcus Lee', email: 'marcus.lee@example.com', phone: '919-555-0366', source: 'Website', unitId: U.oak202, desiredMoveIn: '2027-01-02',
    tour: { at: '2026-12-08T17:30', kind: 'video' } });
  markTour(at('2026-12-08T18:00'), marcus.id, 'done');
  submitApplication(at('2026-12-12T12:00'), marcus.id, app({ coApplicants: [{ name: 'Jess Lee', email: 'jess.lee@example.com' }], monthlyIncomeCents: 800000,
    employer: 'NC State University', report: { creditScore: 741, evictionsInLookback: 0 } }));
  sendLease(at('2026-12-13T09:15'), marcus.id, { startDate: '2027-01-02', rentCents: 215000, depositCents: 215000, term: 'fixed', months: 12 }, 'Kim (leasing)');
  sign(at('2026-12-13T20:02'), marcus.id, 'Marcus Lee', 'Marcus Lee', true);

  // Signed and countersigned; moving in Sunday with steps left.
  const sofia = createInquiry(at('2026-12-01T13:00'), { name: 'Sofia Ramirez', email: 'sofia.ramirez@example.com', phone: '919-555-0377', source: 'Apartments.com', unitId: U.mapleB1, desiredMoveIn: '2026-12-20',
    tour: { at: '2026-12-03T11:00', kind: 'in_person' } });
  markTour(at('2026-12-03T11:40'), sofia.id, 'done');
  submitApplication(at('2026-12-05T19:20'), sofia.id, app({ monthlyIncomeCents: 520000, employer: 'Red Hat', pets: [{ kind: 'Dog', weightLbs: 40 }], report: { creditScore: 702, evictionsInLookback: 0 } }));
  sendLease(at('2026-12-09T10:00'), sofia.id, { startDate: '2026-12-20', rentCents: 160000, depositCents: 160000, term: 'fixed', months: 12 }, 'Kim (leasing)');
  sign(at('2026-12-09T21:14'), sofia.id, 'Sofia Ramirez', 'Sofia Ramirez', true);
  countersign(at('2026-12-10T08:30'), sofia.id, 'Kim (leasing)');
  completeItem(at('2026-12-12T18:05'), sofia.id, 'insurance', 'Example Mutual, policy RI-20418', 'renter');

  seedResidents(x);
}
