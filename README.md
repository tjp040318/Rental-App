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

**Leasing office: http://localhost:3000**

The staff side is built in layers, so everything is there without crowding the screen:
a glance (key numbers and what needs you), tabs, a side panel with one person's whole
file, and pop-ups for the deepest detail. Press Command K (Control K on Windows) on
any page to search people, homes and repair jobs. Escape closes whatever is open.

- **Today:** a greeting, the key numbers, then tabs: Needs you, Waiting on renters,
  Maintenance and Money. Click a person to open their file in a side panel (Overview,
  Application, Lease, Money, Activity) and take the next step right there.
- **Leasing:** every renter from first question to move-in, as a board. Click a card
  for the side panel; "Open the full file" has every form.
- **Residents** (with Rent and balances), **Homes**.
- **Maintenance:** the work order board. New requests, emergencies, vendors who
  haven't accepted, invoices over the limit and late jobs come first.
- **Accounting:** rent each month, who owes and for how long, payments taken here and
  whether they went back to their system, late fees that break NC rules, every
  resident's ledger (opens in a pop-up), deposits, and a month-end close checklist
  that checks your data live. Bank, bills and owner statements are marked as not
  connected yet.
- **Reports:** overview, rent roll, who owes, leases ending, data problems.
- **Setup:** connections (and changes waiting to go back to them) and users and roles.

**View as:** the menu at the bottom left switches between made-up staff (owner,
regional manager, property manager, leasing agent, accountant, maintenance supervisor,
technician, vendor). Each sees only their role's pages and buttons, and only their
properties. Pick Tomas or Quinn (technicians) to see "My jobs", or Bright Line
Plumbing or Polar Air HVAC (vendors) to accept a job, book it and send an invoice. **Users and roles** (as the owner) shows the full permission table.

**Resident portal: http://localhost:3000/renter**

Pick a person to see their phone view. A dark card on top shows where they are on the
path (tour, apply, decision, sign, move in, pay rent) and the one next step comes
right under it. Everything else (costs, lease, documents, balance, autopay, history)
is a row that opens a sheet from the bottom. Residents get a menu bar at the bottom:
Home, Pay, Repairs, Lease. Book a tour, apply, sign the lease, finish
move-in steps, pay rent, set up autopay, report a repair and confirm it's fixed. Every step works and shows up on the staff
side right away. Changes last until you stop the app.

Payments, screening reports and messages are simulated: nothing is charged or sent.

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
src/web/work.ts               maintenance board, technician and vendor views, work order page, resident repair pages
src/auth/roles.ts             roles, permissions, property limits, demo staff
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
- The web app runs on sample data and keeps changes in memory; it isn't wired to a real config yet.
- Payments, screening, e-signature and messages are simulated. Real ones need partners
  (a payment processor, a screening company, an e-signature service), each with its own account.
- The North Carolina rules in `src/ops/rules.ts` come from the statutes but need a
  lawyer's review before real use.
- No sign-in yet: "View as" stands in for it, and the resident portal lets you pick any renter.
