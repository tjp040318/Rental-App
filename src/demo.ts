// One command, no setup: loads the sample data from two systems and prints the combined view.
import { loadDemo } from './demo-data.ts';
import { syncConnector } from './sync.ts';
import { queueWorkOrder } from './product/actions.ts';
import { printAll } from './views.ts';

const demo = await loadDemo();
console.log('Syncing...');
for (const { connector: c, summary: s } of demo.connections) {
  const counts = Object.entries(s.entities).map(([e, n]) => `${e} ${n!.created}`).join(', ');
  console.log(`  ${c.label}: ${s.status}${counts ? ` (${counts})` : ''}${s.failures.length ? `\n    ${s.failures.join('\n    ')}` : ''}`);
}

printAll(demo.store, demo.today);

// Write-back: queue a work order on a unit that came from the file export.
queueWorkOrder(demo.store, 'oakridge-export/unit/oak1-102', 'Leaking kitchen faucet', 'Reported by resident', 'normal', demo.today);
const again = await syncConnector(demo.connections[0].connector, demo.store);
console.log(`\nWrite-back test: queued a work order for Oak Ridge 102. Done ${again.writes.done}, failed ${again.writes.failed}`);
console.log('  (expected to fail: a file export is read-only. On Rentvine or AppFolio Max it would post through their API.)');
console.log('\nTo see this in your browser instead, run: npm run web');

demo.close();
