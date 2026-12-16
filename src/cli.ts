// rental-connect command line.
//   npm run cli -- connectors [config]   what each system takes to connect
//   npm run cli -- sync [config]         pull every configured connector into the local store
//   npm run cli -- report [config]       rent roll, delinquency, expirations, data checks
import { Store } from './store.ts';
import { loadConfig, buildConnector } from './registry.ts';
import { syncConnector } from './sync.ts';
import { CATALOG } from './connectors/catalog.ts';
import { table } from './print.ts';
import { printAll } from './views.ts';
import { todayIso } from './model.ts';

const [cmd = 'help', configPath = 'rental-connect.config.json'] = process.argv.slice(2);

async function main() {
  switch (cmd) {
    case 'connectors':
      console.log(table(CATALOG.map((c) => ({ system: c.name, route: c.route, openness: `${c.openness}/5`, cost: c.cost }))));
      return;
    case 'sync': {
      const cfg = loadConfig(configPath);
      const store = new Store(cfg.database);
      for (const c of cfg.connectors) {
        const conn = buildConnector(c);
        const s = await syncConnector(conn, store);
        console.log(`${conn.id} (${conn.label}): ${s.status}`);
        for (const [entity, n] of Object.entries(s.entities)) console.log(`  ${entity}: +${n!.created} new, ${n!.updated} changed, ${n!.unchanged} same, ${n!.removed} gone, ${n!.rejected} rejected`);
        for (const f of s.failures) console.log(`  ! ${f}`);
        for (const e of store.errors(s.runId).slice(0, 10)) if (e.external_id) console.log(`  rejected ${e.entity} ${e.external_id}: ${e.message}`);
      }
      store.close();
      return;
    }
    case 'report': {
      const cfg = loadConfig(configPath);
      const store = new Store(cfg.database);
      printAll(store, todayIso());
      store.close();
      return;
    }
    default:
      console.log('usage: npm run cli -- <connectors|sync|report> [config.json]\n       npm run demo   (runs everything on sample data, no setup)');
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
