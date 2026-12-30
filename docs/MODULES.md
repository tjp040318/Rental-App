# Module map

The goal is one place that runs an apartment business from a renter's first question
to the day they move out, for the staff and for the renter, the way Yardi Voyager plus
RentCafe (or RealPage, Entrata) do, but built around each step being quick and clear.

Everything sits on one shared model. Connectors underneath read from and write back to
whatever system an operator already runs, so a company can start using one module
without switching off its current software.

## How the pieces connect

```
 Resident portal (/renter)             Company portal (/)   Maintenance portal (/work)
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

## Three portals, one system

Everyone signs in to the same system and sees one of three portals. What they see is
set by their **role** and by the **properties** they're assigned to. A property
manager at Oak Ridge never sees Pine Hollow's applicants; a vendor never sees a
resident's phone number or balance.

### Company portal (staff at the management company)

Main screens: **Today** (what needs this person now), **Leasing pipeline** and each
household's file, **Available homes**, **Rent**, **Residents**, **Work orders**,
**Reports**, **Connections**, **Users and roles**. Each role sees only the screens and
buttons its permissions allow, so a leasing agent's Today shows tours and follow-ups,
and an accountant's shows money.

### Resident portal (applicants and residents)

One page per household that always shows where they are and the one next step: find
a home with the full monthly price, book a tour, apply, see the decision, sign, finish
move-in steps, pay and set up autopay, report a repair and follow it to fixed. Next rounds add renewal offers,
giving notice, move-out and deposit return, and messages. A resident sees only their
own household.

### Maintenance portal (technicians and outside vendors)

Built in round 5, at `/work`. A **supervisor** gets the work order board (new,
assigned, scheduled, in progress, waiting on parts, resident to confirm), a "needs
you" list (emergencies, new requests, vendors who haven't accepted, invoices over the
limit, jobs past their fix-by time), assigning and scheduling, invoice approval and
make-ready jobs. A **technician** gets today's jobs in time order with the problem,
photos, pets and permission to enter, and buttons to book, start, wait on a part and
finish. A **vendor** gets only the jobs sent to their company: accept or turn down,
book a time, finish with an invoice. A vendor sees the resident's first name only,
never a phone number, email or balance, and messages go through the job.

### Roles and what each can do

| Can | Owner or executive | Regional manager | Property manager | Leasing agent | Accountant | Maintenance supervisor | Maintenance technician | Outside vendor |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| See leads, applicants and available homes | ✓ | ✓ | ✓ | ✓ |   |   |   |   |
| Work leads: reply, tours, reminders, move-in steps | ✓ | ✓ | ✓ | ✓ |   |   |   |   |
| See income, credit and screening details | ✓ | ✓ | ✓ |   |   |   |   |   |
| Approve or deny applications | ✓ | ✓ | ✓ |   |   |   |   |   |
| Send leases for signature | ✓ | ✓ | ✓ | ✓ |   |   |   |   |
| Countersign leases for the owner | ✓ | ✓ | ✓ |   |   |   |   |   |
| Hand over keys | ✓ | ✓ | ✓ | ✓ |   |   |   |   |
| See residents and their contact details | ✓ | ✓ | ✓ | ✓ | ✓ |   |   |   |
| See balances, payments and rent | ✓ | ✓ | ✓ |   | ✓ |   |   |   |
| Post charges and credits, fix late fees | ✓ | ✓ | ✓ |   | ✓ |   |   |   |
| Approve deposit deductions and refunds | ✓ | ✓ | ✓ |   | ✓ |   |   |   |
| Ledger, trust account, owner statements, pay approved vendor bills | ✓ | ✓ |   |   | ✓ |   |   |   |
| See reports | ✓ | ✓ | ✓ |   | ✓ |   |   |   |
| See and assign every work order, review vendor invoices | ✓ | ✓ | ✓ |   |   | ✓ |   |   |
| Log repair requests for residents and see their status | ✓ | ✓ | ✓ | ✓ |   |   |   |   |
| See and update work orders assigned to them |   |   |   |   |   |   | ✓ |   |
| See their own jobs, send invoices and photos |   |   |   |   |   |   |   | ✓ |
| Connect systems and see what goes back to them | ✓ |   |   |   |   |   |   |   |
| Add people and set their roles | ✓ |   |   |   |   |   |   |   |

The owner can also set up connections and manage people. Credit, income and rental
history are shown only to people who decide applications, which keeps screening
information to those with a reason to use it, as the Fair Credit Reporting Act expects.

Each person is also limited to their assigned properties (or all of them). In the
demo:

| Person | Role | Properties |
|---|---|---|
| Avery Stone | Owner or executive | All |
| Morgan Reyes | Regional manager | Maple Court, Pine Hollow Townhomes |
| Dev Patel | Property manager | Oak Ridge Apartments |
| Kim Alvarez | Leasing agent | Oak Ridge Apartments, Maple Court |
| Lena Brooks | Accountant | All |
| Ray Ortiz | Maintenance supervisor | All |
| Tomas Silva | Maintenance technician | Oak Ridge Apartments |
| Quinn Harper | Maintenance technician | Maple Court, Pine Hollow Townhomes |
| Bright Line Plumbing | Outside vendor | Only jobs sent to them |
| Polar Air HVAC | Outside vendor | Only jobs sent to them |

All made up. Use **View as** at the bottom of the left rail to switch between them.
The roles live in `src/auth/roles.ts`; real sign-in, adding people and custom roles
come later.

## Modules, in the order we're building them

| # | Module | Staff side | Renter side | Status |
|---|--------|------------|-------------|--------|
| 1 | **Leasing to rent** | Today list, pipeline board, household file, screening decision, lease sending and countersigning, move-in checklist, rent and late-fee checks | Find a home with the full monthly price, book a tour, apply, see the decision, sign, move-in steps, pay, autopay | **Built (round 4)** |
| 2 | **Maintenance and work orders** | Work order board, assign to staff or a vendor, schedule, parts and cost, emergency path, make-ready between residents | Report a problem, permission to enter, track it, confirm it's fixed and rate it | **Built (round 5)** |
| 3 | **Renewals** | Leases ending list, renewal offers with the new rent, follow-ups, notice to vacate | See the offer, compare terms, sign, or give notice | **Built (round 9)** |
| 4 | **Move-out and deposits** | Move-out inspection against the move-in report, itemized deductions, deposit return within NC's 30 days | Give notice, book the walk-through, see deductions, get the refund | **Built (round 10)** |
| 4b | **Unit turns** | Opens when the keys come back: inspection damage plus the usual steps, sent to technicians and vendors as work orders, an estimate that learns from past turns, at-risk warnings before the next move-in, ready written back | — (the next resident just gets a home that's ready) | **Built (round 11)** |
| 4c | **Vendor invoices** | Every bill checked against its work order and the vendor's agreed rates (hourly, trip, parts markup), the job clock and the job's limit, plus copies sent twice. Clean bills approve themselves; the rest wait for the office, which approves with a reason, sends back with an offer, or voids. Accounting pays approved bills. Approvals and payments go back to the property's system | — (vendors send itemized bills from their job and correct ones sent back) | **Built (round 12)**, payment simulated |
| 5 | **Messages** | One inbox per household (text, email, portal), templates, bulk notices | Message the office, get notices in one place | **Built (round 7)**, sending simulated |
| 6 | **Accounting basics** | Ledger per household, deposit trust account, bank deposits, owner statements, payables for vendors | Statement and payment history | Partly built: ledgers, checks and money orders, charges and credits, owner statements (round 7). Bank and payables later |
| 7 | **Reports and owner view** | Rent roll, who owes, leases ending, occupancy, leasing funnel, work order times, owner reports | — | Partly built (rounds 1 to 3) |
| 8 | **Users, roles and portals** | Users and roles page, role and property limits on every page and button | Each household sees only its own page | **Built: roles, limits and View as.** Sign-in and adding people come later |
| 9 | **Connectors** | Connections page, sync, write-back outbox and import files | — | Built: Rentvine API, file import for closed systems, stubs for the rest |
| 9b | **Move to HaiRent** | Each property is Connected (its old system is the record) or Running on HaiRent. A move reads the old system's report exports, checks every balance and rent, has the owner decide what would make the books wrong, then brings over the ledger, recurring charges, deposits, vendors, open jobs and the document list. Accounting then posts the rent | — | **Built (round 13)** for Yardi report exports; sample files are made up |

Why this order: leasing and rent touch every renter and every dollar, so they come
first. Maintenance is what residents use most once they live there, and it's the
most common complaint about the big systems. Renewals and move-outs finish the
lifecycle. Messages and accounting run underneath all of it, so they get built out
once the steps they serve exist. Reports grow with each module.

## AI layer (runs through every module)

AI is a helper behind the screens, not a separate module. Every feature that uses it
asks one small interface (`src/ai/provider.ts`) for a JSON answer, so the AI company
can be swapped without touching the features. Three rules hold everywhere:

1. **It works with AI off.** Every AI feature has a rules-and-history version that runs
   with no key and no outside service. AI makes it sharper; it is never required.
2. **It learns from what really happens.** Each estimate or prediction is saved next to
   the real outcome (how long the job took, whether the rent came in), and the next one
   moves toward the truth. The AI's own misses are measured and corrected the same way.
3. **People decide.** AI drafts, sorts, estimates and flags. It never sends, charges,
   approves or denies on its own. Anything automated shows in gold so it's never
   mistaken for a person's work.

| Module | Where AI helps | Without a key | Status |
|--------|----------------|---------------|--------|
| Maintenance | Reads the request and photos: time on site, tech or vendor, likely parts, a one-line note for the supervisor. Learns from the real time on every finished job | Rules by kind of job, pulled toward your own job times | **Built (round 9)**. Photos need real uploads first |
| Maintenance | Triage: spots emergencies and safety risks in the wording, picks the kind of job, merges duplicates in the same building | Keyword emergency check (built round 5) | Planned |
| Vendor invoices | Reads a pasted bill the line-by-line reader couldn't, and takes a second look at every bill for prices high for the work or work that doesn't match the job. Suggestions only: the office decides whether to use the reading, and AI never approves or pays | Checks against the agreed rates, the job clock, the limit, the math and copies; a rules reader for pasted bills (built round 12) | **Built (round 12)** |
| Leasing | Answers inquiries and books tours after hours, drafts follow-ups for leads that went quiet | Message templates | Planned |
| Screening | Summarizes an application for the manager (income, history, what's missing). It never decides, and never sees or infers anything the fair housing rules protect | Rule checks (built round 4) | Planned, needs a fair housing review first |
| Rent | Delinquency risk: who is likely to pay late this month, so the office reaches out early and kindly | Aging buckets and late-fee rules | Planned |
| Move-out | Compares the move-in and move-out notes and photos room by room and flags what reads as damage vs normal wear. It never sets an amount or sends anything; the manager decides every charge | Rules sort each note into wear, damage or look again, and price damage from your guide, prorated for age (built round 10) | **Built (round 10)** for notes. Photo comparison needs real uploads and a key |
| Unit turns | Reads the inspection and the planned steps and suggests what's missing, with its own day count. Suggestions only, added by a person | Built-in days per step, pulled toward how long your turns really took (built round 11) | **Built (round 11)** |
| Renewals | Suggests the renewal rent from market, the home's history and the chance this household leaves | A capped step toward listed rent (built round 9) | Planned |
| Messages | Drafts replies in the office's voice, sorts the inbox by urgency, translates | Templates (built round 7) | Planned |
| Accounting | Flags odd entries: a payment on the wrong ledger, a charge twice | Data checks (built rounds 1 to 3) | Planned |
| Owner reports | Writes the month's story for each owner from the numbers | Owner statement (built round 7) | Planned |
| Morning brief | Writes the brief from the day's facts | Written by rules (round 8) | Ready to switch on with a key |

**What it costs to switch on.** Reading text and photos in a live product needs a
pay-per-use API key from an AI company, billed per request to whoever runs the app. A
personal Claude plan (Pro or Max) can't power a product other people use. Set
`ANTHROPIC_API_KEY` and `AI_MODEL` and the features above turn on; leave them out and
the app runs on rules and history. A repair estimate is one short request: roughly a cent
on a mid-priced model, a few cents with several photos (depends on the model chosen).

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

## What round 5 built (maintenance and work orders)

- **Report:** a resident picks the kind of problem, says what's wrong, whether we can
  come in when they're out, pets and best times. In the real app they add photos.
- **Emergency path:** a tick box, or words like "no heat", "gas smell", "water
  through the ceiling", make it an emergency. The on-call technician for that
  property is paged at once (simulated), and the resident sees what to do while they
  wait (leave and call 911 for gas, shut off the water for a leak).
- **Triage:** the office sets the priority and sends it to a technician or a vendor.
  Every job gets a fix-by time (emergency 1 day, urgent 2, normal 5; each company sets
  its own) and anything past it goes to the top.
- **The work:** book a visit window the resident sees right away, start, wait on a
  part with the reason shown to the resident, finish with what was done.
- **Vendors:** a vendor accepts or turns down each job, with a limit they can bill
  without approval (the "not to exceed" amount, $350 by default). An invoice over the
  limit waits for a manager's OK before the job can close.
- **Resident confirms:** they say it's fixed and rate it, or say it isn't, which
  reopens it with the same person. The office can close a fixed job if they don't answer.
- **Notes with three audiences:** everyone (including the resident), the office plus
  whoever does the job, or the office only. A note like "behind on rent" never
  reaches a vendor or the resident.
- **Write-back:** each new work order, and each change the source system tracks
  (open, in progress, completed, canceled), is queued to the system that owns the
  home. Closed systems get it in the import file from Connections.
- **Leasing agents** can log a request for a resident who calls or walks in, and see
  where it stands, without assigning it.

## What round 7 built (act anywhere, one history, Messages, polish)

- **Act in the panel:** every next step, with its pop-up, lives in the side panel. A
  decision shows income to rent, credit and evictions next to the buttons. Approving
  anyway or denying needs a reason.
- **One history per person:** leasing steps, money, messages and repairs in one list,
  grouped by day, with filters.
- **Messages:** an inbox (`/messages`) with unread counts, templates, a channel choice and
  "New conversation"; residents get a Messages tab. New permission: "Message renters and
  residents" (property manager, leasing agent, accountant, owner, regional manager).
- **Morning brief:** the top of Today, weighted toward what's urgent, with one place to start.
- **Bulk messages:** tick rows on Residents or Rent, pick a template or write one.
  `{first}` and `{balance}` fill in per person.
- **Owner statements:** Accounting, Owner statements tab, printable.
- **Money in the panel:** record a check or money order, post a charge or credit (with a
  reason), queued back to the source system.
- **Feel:** page changes cross-fade, buttons press in and show a spinner while saving
  (and can't be pressed twice), success messages fade away on their own while errors
  stay, numbers count up, cards rise in, the panel only slides in when first opened.
  All of it turns off for people who ask their device for less motion.
- **Online-ready:** `Dockerfile`, `render.yaml`, a password gate and a health check. See
  `docs/DEPLOY.md`.

## What round 8 built (sign-in, owner terms, real payments, a better brief)

- **Sign-in:** every page needs an account. Passwords are stored as salted scrypt
  hashes, sessions are random tokens in an HttpOnly cookie (only a hash is stored) that
  end after 12 hours or on Sign out. Five wrong tries lock that email from that address
  for 15 minutes. Forms posted from another site are refused. Staff get exactly their
  own role. A resident reaches only their own household's pages and steps. "View as" is
  a demo switch for the owner only; `HAIRENT_DEMO=off` turns it off.
- **Owner terms:** each property has its owner's contract: a percent of rent collected
  with a minimum, or a flat amount per rented home; a leasing fee per new lease; a
  repair markup. Accounting (and the owner) can edit them from the statement. Only the
  accounting permission can change them.
- **Real payments:** the file import reads a payments file (the sample has
  `Receipts.csv`), and the Rentvine connector reads transactions. Statements use these
  instead of estimating. The Rentvine field names need checking on a live account.
- **Brief:** written like a person: who, what, how long it's been waiting, then the next
  few, with the wording changing a little each day.

## What round 9 built (AI layer, repair estimates, renewals)

- **AI layer:** one small interface for any AI company (`src/ai/provider.ts`). Off
  without a key; on with `ANTHROPIC_API_KEY` and `AI_MODEL`. Requests ask for a fixed
  JSON shape, time out, and fall back quietly when the AI is slow, refuses or errs.
- **Repair time estimates:** each request gets time on site, a range and how sure it is.
  Rules by kind of job are the starting point; every finished job records the real time
  (the clock runs from Start, pauses while waiting on parts, and the tech can correct it),
  and estimates move toward your own history. With AI on, its reading is blended in and
  its own misses are measured: if it runs 30% short, it gets nudged up. The office board
  shows how close estimates have been. Vendors don't see internal estimates.
- **Renewals:** Renewals page and a Renewal tab in every resident's panel. Suggested
  terms (a capped step toward listed rent, small premiums for shorter terms), the office
  edits and sends, the resident compares all-in prices and signs, everyone on the lease
  signs the same term, the manager countersigns, and the new lease is queued back to the
  owning system. Notice to move out can come from the resident or be recorded by staff.
  Offers, countersignatures and move-outs show up on Today and in the brief.
- **Fix:** staff can no longer sign a lease or renewal on a resident's behalf from the
  company side.

## What round 10 built (move-out and deposit returns)

- **Move-outs page** with Moving out, To inspect, Deposit statement due and Closed, and a
  Move-out tab in every resident's panel. Notice (from the resident or the office) starts
  a checklist: forwarding address, walk-through time, utilities, keys.
- **The 30-day clock:** marking the keys back is the day North Carolina counts from. The
  page, the panel, Today and the brief all show the due date and days left.
- **Inspection:** a note per room next to what the move-in report said. The rules read
  each note as normal wear (never charged), damage, or look again. Damage gets a
  suggested charge from a price guide, prorated for age where things wear out (carpet,
  paint, blinds). Something already noted at move-in isn't charged again.
- **Deposit statement:** suggested lines in gold until someone keeps or removes them,
  each with the reason the law allows. Unpaid rent and bills on the ledger come off
  first. Send the final statement (refund by check or bank transfer, simulated), or an
  interim one inside 30 days when damage can't be priced yet, with the final by day 60.
  The deposit credit and anything still owed go on the ledger, and the result is queued
  back to the system that owns the lease.
- **Resident side:** their move-out steps, the date the statement is due, and the
  itemized statement with the refund once it's sent.
- **Permissions:** leasing staff run the checklist and the inspection; only people who
  approve deposits (manager, accountant, owner) change charges or send the statement.
- **AI:** with a key, a second reading of the inspection notes flags rooms where it
  disagrees with the rules. It never changes a charge.

## What round 11 built (unit turns)

- **A turn opens on its own** when the keys come back. Damage from the move-out
  inspection becomes repair steps (a wall patch, a carpet), rooms marked look again
  become checks, then the usual paint, floors, clean, locks, alarms and a final walk. If
  the inspection changes later, the turn picks up the new steps and keeps what's sent.
- **Unit turns page** with In progress, Coming up and Ready. Coming up flags a move-out
  whose next move-in is too close before the keys are even back (Oak Ridge 202 has one
  day between Blake Brooks and Marcus Lee).
- **Steps go to people as work orders.** Tick steps and send them to a technician at
  that property or a vendor as one work order, marked urgent when the turn is at risk. A
  step is done when its work order is fixed, so nobody ticks things twice. Steps the
  office does itself get Done; a skip needs a reason.
- **Estimate that learns.** Steps in the same phase overlap, phases add up, and the
  total is stretched by how long your turns really took against the built-in days. Every
  turn marked ready is saved and moves the next estimate. Each turn shows the date it'll
  be ready, the move-in it has to beat, days empty and rent lost so far.
- **Mark ready** only when every step is done or skipped. It's queued back to the
  system that owns the home.
- **Everywhere else:** a chip on Homes, a line on each work order, a link from the
  move-out, to-dos on Today and in the morning brief, and a count in the menu.
- **Permissions:** the maintenance office (owner, property manager, supervisor) runs
  turns at their properties. Leasing staff can look. Technicians and vendors see only
  their work order, with a line saying which turn it's for.
- **AI:** with a key, a second look at the plan suggests missing steps in gold. Nothing
  is added until someone presses Add.

## What round 12 built (vendor invoices)

- **Every bill is checked against its job.** Was the job sent to this vendor and marked
  fixed; do the lines and tax add up; is labor at the agreed hourly rate; is the trip
  charge the agreed one, and only one; are parts within the agreed markup over the
  receipt, and is there a receipt for parts over $100; do the hours fit the job clock;
  is it over the job's limit; is it a second copy of a bill already in. The page shows
  what the job comes to at the agreed rates next to what was billed.
- **Clean bills approve themselves.** Anything flagged waits on the Vendor invoices page.
  A warning (over the limit, not itemized) needs only the OK. A mismatch with the job or
  the rates needs a reason, which goes on the record. A copy can't be approved, only
  voided.
- **Send back** with what's wrong (drafted from the checks) and what the company would
  pay. The vendor sees why on the job and sends a corrected invoice, which is checked
  again and replaces the old one.
- **Pay** approved bills in one run, by bank transfer or check (simulated, reference
  SIM-...). Whoever approved a bill can't also pay it. Approvals and payments are queued
  back to the system that owns the property.
- **Vendors** finish a job with an itemized bill (their agreed rates filled in), see each
  bill's state on their jobs, and never see the office's notes. The office keeps each
  vendor's rates on the Vendors tab, with what they billed and how often a check caught
  something.
- **Bills that came by email:** paste the text and it's read line by line. Lines it can't
  read are flagged, not dropped.
- **Everywhere else:** the owner statement takes off approved bills only and notes bills
  still in review; a turn shows its vendor bills; Today and the morning brief say what's
  to review or pay; the menu shows a count.
- **Permissions:** the maintenance office (owner, regional and property managers,
  supervisor) reviews; accounting (owner, regional manager, accountant) pays. The
  accountant sees invoices but not the repair board.
- **AI:** with a key, it reads a pasted bill the rules couldn't, offered to the office to
  use or not, and takes a second look at every bill for prices that look high for the
  work. It never approves, changes or pays a bill.

## What round 13 built (ready to demo, and the move off Yardi)

- **The story: connect first, then move over.** Every property is either **Connected**
  (Yardi, Rentvine or another system is the record; HaiRent reads from it and writes
  changes back) or **Running on HaiRent** (HaiRent is the record; nothing goes back).
  Setup → Move to HaiRent shows which, for each property.
- **Moving a property off Yardi** (one at a time):
  1. Add ten report exports as CSV: Property List, Unit Directory, Rent Roll, Resident
     Directory, Recurring Charges, Tenant Ledger and Security Deposits (needed), plus
     Vendor Directory, Work Order Listing and Document Index. Each file's columns are
     checked when it's added. The demo has a button for made-up sample exports.
  2. Run the check. It maps every column, adds up each lease's ledger against the Rent
     Roll balance, compares the rent with what Yardi bills, and lists problems in three
     groups: decide before the move (the books would be wrong), fix after, good to know.
     It changes nothing.
  3. Decide the blocking ones (use the ledger or keep the Rent Roll with an adjustment;
     bill the Rent Roll rent or the recurring charge), tick that the last rent is posted,
     the exports are from after it and the team has stopped entering in Yardi, and move.
  4. The ledger history replaces what the export sync had, payments pay the oldest charges
     first, recurring charges become what HaiRent bills, deposits and vendors (with tax ID
     and insurance) are kept, open jobs become work orders, and the document list is kept.
     From then on every change at that property is kept in HaiRent, not queued to Yardi.
  5. Accounting posts each month's rent from the recurring charges. Switching back is one
     button, with a note that anything entered since has to be entered in Yardi too.
- **Changes are saved** in a SQLite file (`data/hairent.db`) and survive a restart.
  **Reset the demo** (owner, Setup → Demo guide) wipes them and reseeds.
- **Sample dates stay current.** The first start, and every reset, moves every sample
  date forward by whole months so "today" is the 16th of this month or last month. Rent
  stays due on the 1st, and weekdays are worked out again.
- **The owner's Today** groups the team's open work by area and who it waits on, with
  Every step one tab over. Everyone else keeps their own list.
- **Demo guide**: ten minutes in three acts, each step opening the right screen as the
  right person.
- **Fixes**: the resident who shared the owner's first name is now Blake Brooks; Accounting
  no longer says vendor bills and owner statements are still to come.

What still needs a real customer: the exact column names of their Yardi reports (the
sample's are made up, shaped like the usual reports), the document files themselves
(they come from Yardi's document export, not these reports), late fees and bank
accounts after the move, and Yardi's paid interface program if a customer wants a live
connection instead of exports.

## Rules used (check with a North Carolina attorney before real use)

- Security deposit limits, trust account and 30-day return: NC G.S. 42-50 to 42-52.
- Move-out (round 10): deposits held in a trust account or bonded (G.S. 42-50); only the
  uses in G.S. 42-51 can be deducted; an itemized statement and any refund within 30
  days after the tenancy ends and possession is delivered, or an interim accounting with
  the final within 60 days; no deductions for normal wear and tear; with no forwarding
  address, hold the balance at least 6 months (G.S. 42-52). Willfully missing these can
  cost the right to keep any of the deposit, plus damages (G.S. 42-55). The price guide
  and the proration are our own sample numbers, not law.
  Source: https://www.ncleg.gov/enactedlegislation/statutes/html/byarticle/chapter_42/article_6.html
- Pet fee: G.S. 42-53. Renters insurance, renter picks the company: G.S. 42-46(l).
- Late fees: no fee until 5 days late, capped at the greater of $15 or 5% of rent: G.S. 42-46.
- Adverse action notice for a denial or a condition: Fair Credit Reporting Act, 15 U.S.C. 1681m.
- Lead-based paint disclosure for housing built before 1978: 42 U.S.C. 4852d.
- Repairs: a landlord must keep plumbing, heating, electrical and supplied appliances
  working once told in writing (a request in the app is in writing), and fix
  imminently dangerous conditions in a reasonable time: G.S. 42-42(a)(4) and (a)(8).
- Full monthly price shown up front: the FTC is looking at rental junk fees, and
  hiding required fees has led to large settlements.

## Look and feel

The styling follows Tucker's Hai apps (Hai-Trust and Haiyus): warm paper background
(#F2F1EC), white cards with a soft long shadow, teal (#0F766E) as the one accent color,
Inter for text and Instrument Serif for headlines, both served from the app so nothing
loads from the internet. Gold is kept only for anything an AI wrote, as in the Hai apps.
"HaiRent" is a working name, set in one place (`src/web/ui.ts`).

Version 2 (round 6) answers "show everything, but don't overwhelm" with four layers:

1. **Glance:** a serif headline, four key numbers, and what needs you.
2. **Tabs:** each area splits into tabs (Today: Needs you, Waiting on renters,
   Maintenance, Money. Accounting: Receivables, Payments, Late fees, Ledgers, Deposits,
   Month-end close). Every tab is its own address, so it can be bookmarked or shared.
3. **Side panel:** click a person anywhere and their whole file slides in from the right
   with its own tabs, and the next step can be done there. Forms come back to the panel.
4. **Pop-ups and sheets:** the deepest detail (one resident's ledger; on the phone, the
   costs, lease and documents) opens on top and closes with Escape.

The navigation is dark (#0E1A19) with a search box (Command K). Nothing needs
JavaScript to work: tabs, panels and sheets are plain links. A small script adds
polish on top: keyboard shortcuts, toasts, busy buttons, templates, select all and
numbers that count up.

## What round 14 built (Dec 30): the resident portal fills the screen

- **One shell for every renter page.** A dark band across the top holds the menu (Home, Payments, Repairs, Messages, Lease and documents) and the page's own heading. The page sits on paper below it in two columns: the next step on the left, the home, the newest message and everything else on the right. On a phone the columns stack, the menu moves to a tab bar along the bottom, and pop-up details open as sheets; on a computer they open centered.
- **Every stage gets its band.** Someone looking or applying sees their six steps (tour to rent) and the home's full monthly price. A resident sees how far into the lease they are and next month's rent with Pay or Autopay. Someone moved out sees where their deposit stands.
- **New resident pages.** Payments (what the balance is made of, paying, autopay, every payment), Repairs (open and past requests, report a new one) and Lease and documents (the lease, what was signed with it, a renewal, a deposit statement). The menu only shows the pages that fit the stage, and the rest answer "not found".
- **Renewal choices as tiles.** Each term shows its monthly price with fees, how much more than now, and which is the best price.
- **Staff side.** Reports open on three small charts (occupancy by property, who owes by how old the charge is, leases ending by month) with every value written out. On a phone the staff menu is one row that scrolls sideways, so a page starts at the top instead of under the whole menu.
- **Staff design pass.** Messages: filters for unread, residents and applicants, and on a wide screen a third column about the person (home, what they owe, lease, how to reach them, next step). Users and roles: people as cards with View as, a Roles tab that says what each role is for and can do, and a Compare roles tab. Sign in: the story on a dark panel beside the form, stacked on a phone.
- **Not checked yet:** nobody has looked at these screens in a browser. Layout is checked in code only.
