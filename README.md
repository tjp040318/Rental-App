# rental-connect

A first working version of a property management system that plugs into whatever
software an operator already runs, the way Hai-Trust plugs into Veeva, Kneat and SharePoint.

Every system is read through a **connector** into one **shared data model**
(properties, units, residents, leases, ledger entries, work orders). Features are
built once on the shared model and work for every connected system.

## Run it

Needs Node 22.5 or newer. No packages to install.

```
npm run demo     # fake Rentvine API + a sample report export, synced and reported together
npm test         # 19 tests
npm run cli -- connectors                 # what each system takes to connect
npm run cli -- sync   my.config.json      # pull configured connectors into SQLite
npm run cli -- report my.config.json      # rent roll, delinquency, expirations, data checks
```

Copy `rental-connect.config.example.json` to `rental-connect.config.json` to set up real connections.
API keys come from environment variables (`RENTVINE_ACCESS_KEY`, `RENTVINE_SECRET`), never the file.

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
- Rentvine ledger reads only open charges; payments and work orders come next.
- Every sync is a full pull. Change tracking is by content hash. Incremental pulls come later.
- No web UI yet; reports print to the terminal.
