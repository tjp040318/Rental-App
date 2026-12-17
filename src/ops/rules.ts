// The rules the leasing workflow runs on: fees, written screening criteria, and
// North Carolina limits. Pure functions, so they're easy to test and to change.
// Sources for the NC numbers are in docs/MODULES.md. This is not legal advice:
// have NC counsel confirm before real use.

/** Every fee a renter can be charged, shown in full before they pay anything (FTC guidance on hidden fees). */
export const FEES = {
  applicationPerAdultCents: 5000,   // $50 per adult, paid when applying
  adminCents: 15000,                // $150 one time, due before move-in
  petFeeCents: 30000,               // $300 one time, non-refundable (NC G.S. 42-53 allows a reasonable pet fee)
  monthly: [                        // required monthly fees, always shown with rent as one total
    { label: 'Trash and recycling', cents: 1500 },
    { label: 'Pest control', cents: 500 },
  ],
  cardFeeRate: 0.0295,              // card payments only; bank (ACH) payments are free
};

export const monthlyFeesCents = () => FEES.monthly.reduce((s, f) => s + f.cents, 0);
export const fullMonthlyCents = (rentCents: number) => rentCents + monthlyFeesCents();
export const cardFeeCents = (amountCents: number) => Math.round(amountCents * FEES.cardFeeRate);

/** Written screening criteria. The same rules run for every applicant; overrides are logged with a reason. */
export const CRITERIA = {
  incomeMeets: 3,          // household monthly income at least 3x rent
  incomeConditional: 2.5,  // 2.5x to 3x: approve with a guarantor or extra deposit
  creditMeets: 650,
  creditConditional: 600,
  evictionLookbackYears: 5,
};

export const CRITERIA_TEXT = [
  `Household income of at least ${CRITERIA.incomeMeets} times the monthly rent. Between ${CRITERIA.incomeConditional} and ${CRITERIA.incomeMeets} times, we can approve with a guarantor or an extra deposit.`,
  `Credit score of ${CRITERIA.creditMeets} or higher. Between ${CRITERIA.creditConditional} and ${CRITERIA.creditMeets - 1}, we can approve with an extra deposit or a guarantor.`,
  `No eviction judgment in the last ${CRITERIA.evictionLookbackYears} years.`,
  'Every adult applies and is checked the same way. A guarantor is checked against the same income rule.',
];

export interface ScreeningInput {
  rentCents: number;
  monthlyIncomeCents: number;
  creditScore: number;
  evictionsInLookback: number;
  hasGuarantor: boolean;
}
export type Decision = 'approve' | 'conditional' | 'deny';
export interface ScreeningResult {
  decision: Decision;
  incomeRatio: number;
  reasons: string[];         // plain words, one per criterion not fully met
  conditions: string[];      // what would turn a conditional into an approval
  usedCreditReport: boolean; // true whenever the decision rests even partly on the report
}

export function screen(i: ScreeningInput): ScreeningResult {
  const ratio = i.rentCents > 0 ? Math.round((i.monthlyIncomeCents / i.rentCents) * 100) / 100 : 0;
  const reasons: string[] = [];
  let worst: Decision = 'approve';
  const lower = (d: Decision) => { if (d === 'deny' || (d === 'conditional' && worst === 'approve')) worst = d; };

  if (ratio < CRITERIA.incomeConditional) {
    reasons.push(`Income is ${ratio} times the rent; the rule is ${CRITERIA.incomeMeets} times.`);
    lower(i.hasGuarantor ? 'conditional' : 'deny');
  } else if (ratio < CRITERIA.incomeMeets) {
    reasons.push(`Income is ${ratio} times the rent; the rule is ${CRITERIA.incomeMeets} times.`);
    lower('conditional');
  }
  if (i.creditScore < CRITERIA.creditConditional) {
    reasons.push(`Credit score ${i.creditScore} is below ${CRITERIA.creditConditional}.`);
    lower('deny');
  } else if (i.creditScore < CRITERIA.creditMeets) {
    reasons.push(`Credit score ${i.creditScore} is below ${CRITERIA.creditMeets}.`);
    lower('conditional');
  }
  if (i.evictionsInLookback > 0) {
    reasons.push(`Eviction judgment in the last ${CRITERIA.evictionLookbackYears} years.`);
    lower('deny');
  }
  const conditions = worst === 'conditional' ? ['Add a guarantor who meets the income rule, or', 'Pay an extra deposit (total stays within the NC limit)'] : [];
  return { decision: worst, incomeRatio: ratio, reasons, conditions, usedCreditReport: true };
}

/** Simulated screening report. Stands in for a real screening company; same inputs always give the same result. */
export function simulatedReport(seed: string): { creditScore: number; evictionsInLookback: number } {
  let h = 0;
  for (const ch of seed.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { creditScore: 600 + (h % 190), evictionsInLookback: 0 };
}

export const SCREENING_COMPANY = {
  name: 'Sample Screening Co. (simulated)',
  address: '100 Example Street, Raleigh, NC 27601',
  phone: '(800) 555-0100',
};

/** FCRA adverse action notice. Required whenever a denial or a condition rests even partly on a consumer report. */
export function adverseActionNotice(applicant: string, result: ScreeningResult, creditScore: number, date: string): string {
  const action = result.decision === 'deny' ? 'we can\'t approve your application' : 'we can approve your application only with a condition (a guarantor or an extra deposit)';
  return [
    `Date: ${date}`,
    `To: ${applicant}`,
    `After reviewing your application, ${action}. This decision was based in whole or in part on information in a consumer report.`,
    `The report came from ${SCREENING_COMPANY.name}, ${SCREENING_COMPANY.address}, ${SCREENING_COMPANY.phone}. The screening company did not make this decision and can't tell you why it was made.`,
    `You have the right to a free copy of your report from the screening company if you ask within 60 days, and the right to dispute anything in it that is wrong or incomplete.`,
    `Your credit score: ${creditScore} (scores range from 300 to 850). Key factors: ${result.reasons.join(' ')}`,
  ].join('\n\n');
}

export type LeaseTerm = 'weekly' | 'month_to_month' | 'fixed';

/** NC G.S. 42-51: deposit limit is 2 weeks' rent (week to week), 1.5 months (month to month), 2 months (longer terms). */
export function ncDepositCapCents(term: LeaseTerm, monthlyRentCents: number): number {
  if (term === 'weekly') return Math.round((monthlyRentCents * 12) / 52 * 2);
  if (term === 'month_to_month') return Math.round(monthlyRentCents * 1.5);
  return monthlyRentCents * 2;
}

/** NC G.S. 42-46: no late fee until rent is 5 days late; the fee can't be more than the greater of $15 or 5% of monthly rent. */
export function ncLateFeeCapCents(monthlyRentCents: number): number {
  return Math.max(1500, Math.round(monthlyRentCents * 0.05));
}
export const NC_LATE_FEE_GRACE_DAYS = 5;

export function daysInMonth(isoDate: string): number {
  const [y, m] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Rent for the first partial month: monthly rent x days lived there / days in that month. */
export function proratedRentCents(monthlyRentCents: number, moveIn: string): number {
  const dim = daysInMonth(moveIn);
  const day = Number(moveIn.slice(8, 10));
  if (day === 1) return monthlyRentCents;
  return Math.round((monthlyRentCents * (dim - day + 1)) / dim);
}

export function addMonths(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  return dt.toISOString().slice(0, 10);
}
export function addDays(isoDate: string, days: number): string {
  const dt = new Date(isoDate + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export interface Addendum { key: string; title: string; why: string }

/** Rules pick the lease packet, so nothing gets missed by hand. */
export function leasePacket(opts: { yearBuilt?: number; pets: number; vehicles: number }): Addendum[] {
  const docs: Addendum[] = [
    { key: 'lease', title: 'Lease agreement', why: 'Rent, dates, deposit, who lives here, and both sides\' duties.' },
    { key: 'policies', title: 'Community policies', why: 'Quiet hours, guests, trash, shared spaces.' },
    { key: 'utilities', title: 'Utilities and fees addendum', why: 'Who pays which utility, and every monthly fee in one place.' },
    { key: 'insurance', title: 'Renters insurance addendum', why: 'Insurance is required; you choose the company (NC G.S. 42-46(l)).' },
    { key: 'mold', title: 'Mold and moisture addendum', why: 'How to prevent and report leaks and mold.' },
    { key: 'bedbug', title: 'Bed bug addendum', why: 'How to report and how treatment works.' },
    { key: 'alarms', title: 'Smoke and carbon monoxide alarm form', why: 'Confirms the alarms work at move-in.' },
  ];
  if (opts.yearBuilt !== undefined && opts.yearBuilt < 1978) docs.push({ key: 'lead', title: 'Lead-based paint disclosure and EPA pamphlet', why: `Required by federal law because the building was built in ${opts.yearBuilt}, before 1978.` });
  if (opts.pets > 0) docs.push({ key: 'pet', title: 'Pet addendum', why: 'Pet rules and the one-time pet fee.' });
  if (opts.vehicles > 0) docs.push({ key: 'parking', title: 'Parking addendum', why: 'Parking spots and permits for your vehicles.' });
  return docs;
}

/**
 * Renewals. Starting points the operator edits, not legal advice: NC has no rent control
 * and no statute setting renewal notice for a fixed-term lease; the lease itself decides.
 * Have a North Carolina attorney check these and the renewal letter before real use.
 */
export const RENEWAL = {
  /** Leases ending within this many days show up to offer. */
  windowDays: 120,
  /** Offers usually go out about this far ahead. */
  offerByDays: 90,
  /** Most a renewal raises rent, as a share of current rent, even when market is higher. */
  maxIncrease: 0.04,
  /** Shorter terms cost more because they risk an empty home in a slow month. */
  sixMonthPremiumCents: 5000,
  monthToMonthPremiumCents: 15000,
  /** Notice the sample lease asks for before moving out. The lease decides; check yours. */
  noticeDays: 30,
} as const;

/**
 * Move-out and the security deposit. North Carolina rules (check with an NC attorney
 * before real use): within 30 days after the tenancy ends and the keys are back, mail or
 * deliver the deposit with an itemized list of any deductions. If the damage can't be
 * priced in 30 days, send an interim accounting in that time and the final one within
 * 60 days (G.S. 42-52). Deductions only for the reasons in G.S. 42-51, never for normal
 * wear and tear, and never more than the actual damage. If the renter's address is
 * unknown, apply the deposit after 30 days and hold the rest for them for at least six
 * months. Willfully missing these rules can cost the right to keep any of it and the
 * renter's lawyer fees (G.S. 42-55).
 */
export const MOVE_OUT = {
  returnDays: 30,
  finalDays: 60,
  holdUnclaimedMonths: 6,
} as const;

/** The only reasons NC lets a landlord keep deposit money (G.S. 42-51). */
export const DEDUCTION_KINDS = {
  rent: { label: 'Unpaid rent or utilities', law: 'G.S. 42-51(a)(1)' },
  damage: { label: 'Damage beyond normal wear and tear', law: 'G.S. 42-51(a)(2)' },
  lease_break: { label: 'Lease not finished', law: 'G.S. 42-51(a)(3)' },
  lien: { label: 'Unpaid bill that became a lien on the property', law: 'G.S. 42-51(a)(4)' },
  rerent: { label: 'Cost to re-rent after the lease was broken', law: 'G.S. 42-51(a)(5)' },
  storage: { label: 'Moving and storing belongings after an eviction', law: 'G.S. 42-51(a)(6)' },
  court: { label: 'Court costs', law: 'G.S. 42-51(a)(7)' },
  fee: { label: 'A fee the lease allows under G.S. 42-46', law: 'G.S. 42-51(a)(8)' },
} as const;
export type DeductionKind = keyof typeof DEDUCTION_KINDS;

/**
 * A starting price list for common damage, with how long each thing normally lasts.
 * Charges for things that wear out are prorated: a renter who lived somewhere 2 years
 * pays only for the carpet life they cut short, not for new carpet. Edit to your costs.
 */
export const DAMAGE_GUIDE: { key: string; label: string; cents: number; lifeYears: number; words: RegExp }[] = [
  { key: 'drywall', label: 'Patch and paint holes in a wall', cents: 12500, lifeYears: 0, words: /\b(hole|holes|drywall|dent|gouge)\b/ },
  { key: 'carpet', label: 'Replace carpet in one room', cents: 65000, lifeYears: 7, words: /\b(carpet)\b.*\b(stain|burn|tear|torn|ruined|pet|urine|bleach)\b|\b(stain|burn|tear|torn|pet|urine|bleach)\b.*\bcarpet\b/ },
  { key: 'paint', label: 'Repaint one room', cents: 30000, lifeYears: 3, words: /\b(crayon|marker|ink|smoke|nicotine|unapproved paint|painted .* (dark|black|red))\b/ },
  { key: 'blinds', label: 'Replace a set of blinds', cents: 4500, lifeYears: 5, words: /\b(blind|blinds)\b.*\b(broken|bent|missing|torn)\b|\b(broken|bent|missing)\b.*\bblinds?\b/ },
  { key: 'appliance', label: 'Repair a damaged appliance', cents: 18000, lifeYears: 0, words: /\b(oven|stove|fridge|refrigerator|dishwasher|microwave|washer|dryer)\b.*\b(broken|cracked|burn|dent)\b/ },
  { key: 'door', label: 'Repair or replace a damaged door', cents: 22000, lifeYears: 0, words: /\bdoor\b.*\b(broken|cracked|hole|kicked|off)\b|\b(broken|cracked|kicked)\b.*\bdoor\b/ },
  { key: 'clean', label: 'Clean what was left very dirty or full of trash', cents: 20000, lifeYears: 0, words: /\b(trash|garbage|left behind|grease build|filthy|very dirty|mold from)\b/ },
  { key: 'keys', label: 'Rekey after keys or fobs not returned', cents: 9500, lifeYears: 0, words: /\b(keys?|fobs?)\b.*\b(not returned|missing|lost|kept)\b/ },
  { key: 'alarm', label: 'Replace a missing or broken smoke alarm', cents: 4000, lifeYears: 0, words: /\b(smoke|carbon monoxide|co) (alarm|detector)\b.*\b(missing|removed|broken)\b/ },
];

/** Phrases that describe normal wear and tear, which can't be charged in NC. */
export const WEAR_WORDS = /\b(small nail holes( from pictures)?|nail holes from pictures|normal wear|normal|minor|faded|fading|light scuffs?|small scuffs?|worn|wear and tear|looks fine|looks good|fine|ok|okay|clean|good shape|no damage)\b/;
