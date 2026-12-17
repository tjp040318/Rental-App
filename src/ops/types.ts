import type { Renewal } from './renewals.ts';
import type { MoveOut } from './moveout.ts';
// The renter journey, from first inquiry to paying rent, kept per household.
// A household is everyone moving in together. Synced residents from an operator's
// system get a household too, so new and existing renters use the same portal.

export type Stage =
  | 'inquiry'      // asked about a home
  | 'tour_booked'
  | 'toured'
  | 'applied'      // application in; screening done; may need a manager's review
  | 'approved'     // approved (or approved with conditions accepted); lease not sent yet
  | 'lease_sent'   // out for signatures
  | 'moving_in'    // everyone signed; move-in checklist open
  | 'resident'     // keys handed over, or an existing resident from a connected system
  | 'moved_out'    // keys are back; the deposit statement may still be open
  | 'denied'
  | 'lost';

export const PIPELINE: { stage: Stage; label: string }[] = [
  { stage: 'inquiry', label: 'New inquiries' },
  { stage: 'tour_booked', label: 'Tours booked' },
  { stage: 'toured', label: 'Toured' },
  { stage: 'applied', label: 'Applied' },
  { stage: 'approved', label: 'Approved' },
  { stage: 'lease_sent', label: 'Signing lease' },
  { stage: 'moving_in', label: 'Moving in' },
];

/** The steps a renter sees, in order. */
export const RENTER_STEPS = ['Tour', 'Apply', 'Decision', 'Sign lease', 'Move in', 'Pay rent'] as const;

export interface Tour { at: string; kind: 'in_person' | 'self_guided' | 'video'; status: 'booked' | 'done' | 'no_show' }

export interface Applicant { name: string; email?: string; role: 'applicant' | 'co_applicant' | 'guarantor' }

export interface Application {
  submittedAt: string;
  applicants: Applicant[];
  monthlyIncomeCents: number;          // combined household income (guarantor not included)
  employer?: string;
  incomeCheck: 'payroll_link' | 'documents';
  pets: { kind: string; weightLbs?: number }[];
  vehicles: number;
  occupants: number;                   // children or other people not on the lease
  feePaidCents: number;
}

export interface Screening {
  ranAt: string;
  creditScore: number;
  evictionsInLookback: number;
  decision: 'approve' | 'conditional' | 'deny';
  incomeRatio: number;
  reasons: string[];
  conditions: string[];
  needsReview: boolean;                // conditional, denied, or documents to check
  reviewNotes: string[];
  final?: { decision: 'approve' | 'conditional' | 'deny'; by: string; at: string; reason?: string; condition?: string };
  notice?: string;                     // FCRA adverse action notice, when one was sent
}

export interface Signer { name: string; role: Applicant['role'] | 'manager'; signedAt?: string; remindedAt?: string }

export interface LocalLease {
  sentAt: string;
  startDate: string;
  endDate: string;
  term: 'fixed' | 'month_to_month';
  rentCents: number;
  depositCents: number;
  depositCapCents: number;
  packet: { key: string; title: string; why: string }[];
  signers: Signer[];
  countersignedAt?: string;
  writeBackId?: number;                // outbox id for create_lease
}

export interface ChecklistItem { key: string; label: string; who: 'renter' | 'staff'; doneAt?: string; detail?: string }

export interface Household {
  id: string;
  stage: Stage;
  name: string;                        // primary contact
  email?: string;
  phone?: string;
  source: string;                      // Zillow, Apartments.com, Website, Walk-in, Phone, or the connected system
  unitId?: string;                     // canonical unit id
  desiredMoveIn?: string;
  createdAt: string;
  repliedAt?: string;
  tour?: Tour;
  application?: Application;
  screening?: Screening;
  lease?: LocalLease;
  moveIn?: ChecklistItem[];
  syncedLeaseId?: string;              // existing resident: their lease in the connected system
  autopay?: { method: 'bank' | 'card'; on: boolean };
  lostReason?: string;
  /** The lease renewal or move-out notice, once one is in motion. */
  renewal?: Renewal;
  /** Move-out and the deposit return, from notice to the final statement. */
  moveOut?: MoveOut;
}

export interface Charge { id: number; householdId: string; date: string; amountCents: number; description: string; kind: 'rent' | 'deposit' | 'fee' | 'credit' }
export interface Payment { id: number; householdId: string; at: string; amountCents: number; feeCents: number; method: 'bank' | 'card' | 'check' | 'money_order'; status: 'paid' | 'processing'; writeBackId?: number; by?: string; note?: string }
export interface Event { id: number; householdId: string; at: string; who: 'renter' | 'staff' | 'system'; text: string }
