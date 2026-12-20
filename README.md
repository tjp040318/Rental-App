# rental-connect (working name HaiRent)

A property management system that plugs into whatever software an operator already
runs, the way Hai-Trust plugs into Veeva, Kneat and SharePoint. The aim is one place
for everything an apartment business does, for staff and renters, built around each
step being quick and clear. See [docs/MODULES.md](docs/MODULES.md) for every module,
how they connect, and the build order.

Every system is read through a **connector** into one **shared data model**
(properties, units, residents, leases, ledger entries, work orders). Features are
built once on the shared model and work for every connected system.

## Run it

Needs Node 22.5 or newer. No packages to install.

```
npm run web      # see it in your browser: open http://localhost:3000 (Ctrl+C to stop)
npm run demo     # same sample data, printed in the terminal
npm test         # 57 tests
npm run cli -- connectors                 # what each system takes to connect
npm run cli -- sync   my.config.json      # pull configured connectors into SQLite
npm run cli -- report my.config.json      # rent roll, delinquency, expirations, data checks
```

Copy `rental-connect.config.example.json` to `rental-connect.config.json` to set up real connections.
API keys come from environment variables (`RENTVINE_ACCESS_KEY`, `RENTVINE_SECRET`), never the file.

## See it in your browser

`npm run web` loads the sample data (a fake Rentvine account and a sample report
export standing in for Yardi), adds made-up renters at every step, and starts the app
on your own computer. If port 3000 is busy, run `PORT=3001 npm run web`.

Changes are saved in `data/hairent.db`, so they're still there after a restart. The first
start moves the sample's dates to the current month. To start over, sign in as the owner
(avery) and open Setup, Demo guide, Reset the demo. The Demo guide is a ten-minute walk
through one story: keep Yardi, see HaiRent work on top, then move a property off Yardi.

**Sign in: http://localhost:3000**

Every page needs an account. The sign-in page lists sample accounts: click one to
sign in as that person, or type a sample email. Every sample password is `demo`.
Staff accounts are `<name>@hairent.example` (avery, morgan, dev, kim, lena, ray,
tomas, quinn, acme, polar). Residents and applicants sign in with their sample email,
for example `jordan.ellis@example.com`. Sessions end after 12 hours or on Sign out.

**Leasing office** (sign in as Avery, the owner, to see everything)

The staff side is built in layers, so everything is there without crowding the screen:
a glance (key numbers and what needs you), tabs, a side panel with one person's whole
file, and pop-ups for the deepest detail. Press Command K (Control K on Windows) on
any page to search people, homes and repair jobs. Escape closes whatever is open.

- **Today:** a short brief at the top, written the way a colleague would say it: the most
  urgent thing first with how long it's been waiting, then up to three more, and one
  button to start (written by rules from your data, not by an AI), the key numbers, then tabs: Needs you,
  Waiting on renters, Maintenance and Money. Click a person to open their file in a side
  panel (Overview, Application, Lease, Money, Messages, History). Every step can be done
  right there: reply, book or move a tour, approve or deny with the numbers in front of
  you, send the lease, remind signers, countersign, hand over keys, record a check,
  post a charge or credit.
- **Renewals:** leases coming up in the next 120 days, sorted into To offer, Waiting on
  residents, To countersign, Moving out and Renewed. Open anyone to draft the offer (a
  suggested rent for 12 months, 6 months and month to month, which you can change),
  send it, remind, withdraw, record a notice, or countersign. The resident sees each
  choice at its full monthly price, picks one and signs; everyone on the lease signs the
  same term. The countersigned renewal is queued back to the system that owns the lease.
- **Move-outs:** everyone leaving, sorted into Moving out, To inspect, Deposit statement
  due and Closed. Open anyone for the checklist, the room-by-room inspection next to the
  move-in report, and the deposit statement: suggested charges (prorated for age, never
  for normal wear), the 30-day North Carolina deadline counted from the keys, and Send.
  The resident sees their steps and the itemized statement.
- **Unit turns:** a turn opens when the keys come back, with the inspection's damage as
  repair steps plus the usual make-ready list. Send steps to a technician or vendor as
  work orders, see the estimate (it learns from how long your turns really took), the
  move-in it has to beat and the rent lost while empty, then mark the home ready.
- **Vendor invoices:** every vendor bill checked against its work order and the
  vendor's agreed rates, the job clock and the job's limit, and copies sent twice. Clean
  bills approve themselves; the rest wait for the office to approve with a reason, send
  back, or void. Accounting pays approved bills (simulated). Approved bills feed the
  owner statement. Paste a bill that came by email and it's read line by line.
- **Repair time estimates:** every repair request gets an estimate of time on site, with
  a range and how sure it is. It starts from rules by kind of job and moves toward your
  own job times as techs record them when they finish. With an AI key set, the AI reads
  the request too, and its misses are measured and corrected.
- **Messages:** one inbox for every renter and resident, with unread counts, templates
  (rent reminder, autopay, lease signing, move-in) and a choice of text, email or app.
- **Leasing:** every renter from first question to move-in, as a board. Click a card
  for the side panel; "Open the full file" has every form.
- **Residents** (with Rent and balances), **Homes**. Tick people on Residents or on
  Rent's "Who owes" list to message them all at once; each message fills in the person's
  name and balance, and people a template doesn't fit are skipped.
- **Maintenance:** the work order board. New requests, emergencies, vendors who
  haven't accepted, invoices over the limit and late jobs come first.
- **Accounting:** rent each month, who owes and for how long, payments taken here and
  whether they went back to their system, late fees that break NC rules, every
  resident's ledger (opens in a pop-up), deposits, and a month-end close checklist
  that checks your data live, and owner statements per property (rent billed and
  collected, the management fee from each owner's terms, leasing fees, repairs and the
  repair markup, net to the owner) that print or save as PDF. "Edit the owner's terms"
  sets the fee (a percent with a minimum, or a flat amount per rented home), the leasing
  fee and the repair markup. Collections come from payments the connected systems report.
  Bank and bills are marked as not connected yet.
- **Reports:** overview, rent roll, who owes, leases ending, data problems.
- **Setup:** connections (and changes waiting to go back to them) and users and roles.

**View as** (demo only, owner only): the menu at the bottom left switches between made-up staff (owner,
regional manager, property manager, leasing agent, accountant, maintenance supervisor,
technician, vendor). Each sees only their role's pages and buttons, and only their
properties. Pick Tomas or Quinn (technicians) to see "My jobs", or Bright Line
Plumbing or Polar Air HVAC (vendors) to accept a job, book it and send an invoice. **Users and roles** (as the owner) shows the full permission table.

**Resident portal**

Sign in as a resident to see their phone view (they see only their own home). In the
demo, staff can also open http://localhost:3000/renter and pick anyone. A dark card on top shows where they are on the
path (tour, apply, decision, sign, move in, pay rent) and the one next step comes
right under it. Everything else (costs, lease, documents, balance, autopay, history)
is a row that opens a sheet from the bottom. Residents get a menu bar at the bottom:
Home, Pay, Repairs, Messages. Book a tour, apply, sign the lease, finish
move-in steps, pay rent, set up autopay, report a repair and confirm it's fixed. Every step works and shows up on the staff
side right away. Changes last until you stop the app.

Payments, screening reports and messages are simulated: nothing is charged or sent.

## Put it online

See [docs/DEPLOY.md](docs/DEPLOY.md). Short version: it runs anywhere that runs Docker
or Node 22, and it won't start on a public address without `DEMO_PASSWORD` set.
`npm start` is the same as `npm run web`.

## Layout

```
src/model.ts                  shared data model + money/date helpers
src/connector.ts              the connector interface (check, read, write)
src/connectors/rentvine.ts    real REST connector, built from Rentvine's public docs
src/connectors/csv-import.ts  file import with column/value mapping (the way into closed systems)
src/connectors/catalog.ts     what each system takes to connect + placeholders for unbuilt ones
src/sync.ts                   sync engine: check, pull, validate, upsert, mark removed, push queued writes
src/store.ts                  SQLite store (node:sqlite), sync runs, errors, write outbox
src/validate.ts               per-entity checks before anything is stored
src/product/reports.ts        rent roll, delinquency aging, expiring leases, data checks
src/product/actions.ts        queue work orders and charges back to the owning system
src/ops/rules.ts              fees, screening criteria, NC deposit and late-fee limits, proration, lease packet
src/ops/leasing.ts            the leasing-to-rent workflow: each step, what's next, balances, payments
src/ops/store.ts, types.ts    households, charges, payments and timeline (SQLite)
src/ops/seed.ts               made-up renters at every step
src/ops/maintenance.ts        work orders: report, emergency path, assign, schedule, parts, finish, invoices, confirm
src/web.ts                    the web app: routes and form actions (npm run web)
src/web/ui.ts                 shared layout and the Hai look
src/web/staff.ts, renter.ts   staff pages (Today, pipeline, side panel) and renter pages (hero, sheets)
src/web/accounting.ts         Accounting area: overview, receivables, payments, late fees, ledgers, deposits, close
src/web/search.ts             search (Command K)
src/web/reports.ts            report and connection pages
src/web/people.ts             users and roles page, View as menu
src/web/brief.ts              the morning brief, written from your data
src/web/work.ts               maintenance board, technician and vendor views, work order page, resident repair pages
src/auth/roles.ts             roles, permissions, property limits, demo staff
src/auth/session.ts           sign-in: password hashes, sessions, try limits
src/ops/owners.ts             owner terms: management fee, leasing fee, repair markup
src/ops/renewals.ts           renewals: suggested terms, offer, everyone signs, countersign, notice
src/ops/estimates.ts          repair time estimates: rules, learning from real job times, the AI's correction
src/ai/provider.ts            the one AI interface (swap companies here); off unless a key is set
src/web/renewals.ts           Renewals page and the Renewal tab in the side panel
public/fonts/                 Inter and Instrument Serif (SIL Open Font License), served from the app
docs/MODULES.md               module map and build order
src/demo-data.ts              loads the sample data for the demo and the web page
mock/rentvine-mock.ts         local stand-in for Rentvine's API
sample-data/                  fake Rentvine data and a sample report export with mapping.json
```

## Adding a connector

Implement `Connector` in `src/connectors/<system>.ts`: `check()` for credentials,
`read(entity)` yielding shared-model records with canonical ids
(`connectorId/entity/externalId`), and optionally `write()` for the operations listed
in `capabilities.write`. Register it in `src/registry.ts` and add tests against a mock.

## Known limits (v0.1)

- Rentvine connector is built from public docs and tested against a mock, not a live account yet.
- Rentvine ledger reads only open charges; payments and work orders come next. Work
  orders already in a connected system aren't read in yet, only ones made here.
- Repair photos and invoice files aren't stored yet; the forms say where they go.
- Every sync is a full pull. Change tracking is by content hash. Incremental pulls come later.
- The web app runs on sample data and keeps changes in memory, so an online copy resets
  every time it restarts. It isn't wired to a real config yet.
- AI help is off unless `ANTHROPIC_API_KEY` and `AI_MODEL` are set; everything runs on
  rules and history without them. Repair photos aren't uploaded yet, so the AI reads the
  request's words only for now.
- Renewal terms (the 120-day window, the 4% cap, the short-term premiums) are a starting
  point, not advice. Rent increase notice rules vary by place and lease; check them with
  a lawyer.
- Move-out follows North Carolina's deposit statutes (G.S. 42-50 to 42-55) as we read
  them, and the damage price guide is sample numbers. Both need a lawyer's review. Refunds
  are simulated, and inspection photos aren't uploaded yet.
- Unit turn days per step are sample numbers, to be set from your own crews. Turn
  photos aren't uploaded yet, and the AI's second look is off until a key is set.
- The morning brief is written by rules, not an AI model. A real AI summary needs a
  pay-per-use API key (a Claude subscription can't power a hosted app).
- Owner terms are sample terms. Where a connected system sends no payments, collections
  are estimated (and labeled as estimated). The Rentvine payment fields are a best guess
  and need checking against a live account.
- Payments, screening, e-signature and messages are simulated. Real ones need partners
  (a payment processor, a screening company, an e-signature service), each with its own account.
- The North Carolina rules in `src/ops/rules.ts` come from the statutes but need a
  lawyer's review before real use.
- Sign-in is email and password only. Google or Microsoft sign-in, password reset by
  email, two-step codes and a staff invite screen come later. Accounts live in the
  sample database, so they reset when the app restarts.
