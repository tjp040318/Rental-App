# Module map

The goal is one place that runs an apartment business from a renter's first question
to the day they move out, for the staff and for the renter, the way Yardi Voyager plus
RentCafe (or RealPage, Entrata) do, but built around each step being quick and clear.

Everything sits on one shared model. Connectors underneath read from and write back to
whatever system an operator already runs, so a company can start using one module
without switching off its current software.

## How the pieces connect

```
 Renter app (/renter)                  Staff app (/)
 tour · apply · sign · move in ·       Today · pipeline · household file ·
 pay · request repairs · renew ·       rent · work orders · renewals ·
 move out · messages                   move-outs · accounting · reports
            \                            /
             \                          /
          Workflows (src/ops): one household record that moves through stages,
          a timeline of every step, charges and payments, rules that check each step
                              |
          Shared model (src/model.ts): properties, units, residents, leases,
          ledger entries, work orders, each tagged with the system it came from
                              |
          Connectors (src/connectors): read from each system; changes made here
          queue in the outbox and go back to the system that owns the home
          (by API where it allows writes, by an import file where it doesn't)
```

A household is the thread that ties it together: the same record is a lead, then an
applicant, then a resident with a balance, work orders, a renewal and a move-out.

## Modules, in the order we're building them

| # | Module | Staff side | Renter side | Status |
|---|--------|------------|-------------|--------|
| 1 | **Leasing to rent** | Today list, pipeline board, household file, screening decision, lease sending and countersigning, move-in checklist, rent and late-fee checks | Find a home with the full monthly price, book a tour, apply, see the decision, sign, move-in steps, pay, autopay | **Built (round 4)** |
| 2 | **Maintenance and work orders** | Work order board, assign to staff or a vendor, schedule, parts and cost, emergency path, make-ready between residents | Report a problem with photos, permission to enter, track it, rate it | Next |
| 3 | **Renewals** | Leases ending list, renewal offers with the new rent, follow-ups, notice to vacate | See the offer, compare terms, sign, or give notice | Planned |
| 4 | **Move-out and deposits** | Move-out inspection against the move-in report, itemized deductions, deposit return within NC's 30 days | Give notice, book the walk-through, see deductions, get the refund | Planned |
| 5 | **Messages** | One inbox per household (text, email, portal), templates, bulk notices | Message the office, get notices in one place | Planned |
| 6 | **Accounting basics** | Ledger per household, deposit trust account, bank deposits, owner statements, payables for vendors | Statement and payment history | Planned |
| 7 | **Reports and owner view** | Rent roll, who owes, leases ending, occupancy, leasing funnel, work order times, owner reports | — | Partly built (rounds 1 to 3) |
| 8 | **Connectors** | Connections page, sync, write-back outbox and import files | — | Built: Rentvine API, file import for closed systems, stubs for the rest |

Why this order: leasing and rent touch every renter and every dollar, so they come
first. Maintenance is what residents use most once they live there, and it's the
most common complaint about the big systems. Renewals and move-outs finish the
lifecycle. Messages and accounting run underneath all of it, so they get built out
once the steps they serve exist. Reports grow with each module.

## What round 4 built (leasing to rent)

- **Inquiry and tour:** leads from any source, an unanswered lead goes to the top of
  Today (most renters tour within 3 hours of asking), self-booked tours at any hour,
  in person, self-guided or video, no-show handling.
- **Application and screening:** one form for the household, payroll-verified or
  uploaded income, written criteria shown to the renter up front, the same rules
  applied to everyone, automatic approval only when every rule is met and income is
  verified, a person decides anything else, and a reason is required to approve
  outside the rules. Denials and conditional approvals produce the federal adverse
  action notice.
- **Lease and documents:** numbers pre-filled from the home, deposit checked against
  NC's limit before it can be sent, the document packet picked by rules (lead paint
  disclosure for buildings before 1978, pet and parking addenda), e-signature for each
  adult, reminders, countersigning.
- **Move-in:** every move-in cost shown up front (deposit, prorated first month,
  one-time fees), a checklist the renter finishes from their phone (pay, insurance
  from any company, electric, condition report), keys unlock when it's done, and the
  new lease is queued back to the system that owns the home.
- **Rent:** balance across the connected system's ledger and payments made here,
  bank transfer free or card with the fee shown, autopay, payments queued back to the
  owning system, and late fees in connected systems checked against NC's limit.

Payments, screening reports and messages are simulated. Nothing is charged or sent.

## Rules used (check with a North Carolina attorney before real use)

- Security deposit limits, trust account and 30-day return: NC G.S. 42-50 to 42-52.
- Pet fee: G.S. 42-53. Renters insurance, renter picks the company: G.S. 42-46(l).
- Late fees: no fee until 5 days late, capped at the greater of $15 or 5% of rent: G.S. 42-46.
- Adverse action notice for a denial or a condition: Fair Credit Reporting Act, 15 U.S.C. 1681m.
- Lead-based paint disclosure for housing built before 1978: 42 U.S.C. 4852d.
- Full monthly price shown up front: the FTC is looking at rental junk fees, and
  hiding required fees has led to large settlements.

## Look and feel

The styling follows Tucker's Hai apps (Hai-Trust and Haiyus): warm paper background,
white cards, teal as the one accent color, Inter served from the app, hairline borders,
a light left rail with the active page marked by a teal edge. Gold is kept only for
anything an AI wrote, as in the Hai apps. "HaiRent" is a working name, set in one place
(`src/web/ui.ts`).
