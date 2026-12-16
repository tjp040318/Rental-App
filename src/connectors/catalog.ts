// What it takes to connect to each system, from research on Dec 16, 2026.
// "(3P)" = reported by an integration vendor (Propexo, Supergood, Nango), not the system's own site.
// Systems without a built connector get a stub that says what's needed. Until then,
// the file-import connector is the way in: the customer exports reports to a folder.
import type { Connector, HealthResult, Route } from '../connector.ts';
import type { CanonicalRecord, EntityType } from '../model.ts';

export interface SystemInfo {
  system: string;
  name: string;
  route: Route;
  access: string;
  cost: string;
  needFromYou: string;
  openness: number; // 1-5, how open to a new competitor building on top
}

export const CATALOG: SystemInfo[] = [
  { system: 'rentvine', name: 'Rentvine', route: 'public_api', openness: 5,
    access: 'Any customer makes an API key and gives it to us. Public OpenAPI docs. Read and write.',
    cost: 'No vendor fee.', needFromYou: 'One Rentvine customer (or trial) key to test live.' },
  { system: 'buildium', name: 'Buildium', route: 'public_api', openness: 4,
    access: 'Customer makes client id and secret in Buildium. Public docs. Read/write and webhooks (3P).',
    cost: 'No vendor fee; customer may need the Premium plan (3P).', needFromYou: 'A Buildium sandbox or customer keys.' },
  { system: 'appfolio', name: 'AppFolio', route: 'partner_api', openness: 3,
    access: 'Database API: customer creates a Developer Admin and hands over keys. Plus = read only, Max = read/write (3P). Stack partner program for a listing.',
    cost: 'Database API free; Stack about $25-50K a year plus possible revenue share (3P).', needFromYou: 'A customer on Plus or Max willing to share keys.' },
  { system: 'resman', name: 'ResMan', route: 'partner_api', openness: 3,
    access: 'Partner REST API, docs public. Each shared client must approve.',
    cost: 'About $8K a year and up with usage (3P).', needFromYou: 'Partner application and a shared client.' },
  { system: 'rentmanager', name: 'Rent Manager', route: 'partner_api', openness: 3,
    access: 'REST API with read and write, docs behind a login.',
    cost: 'About $3K a year plus $50 per client per month (3P).', needFromYou: 'Partner signup.' },
  { system: 'realpage', name: 'RealPage (OneSite)', route: 'partner_api', openness: 2.5,
    access: 'Registered Vendor (free, limited) or App Partner (paid, fuller). Every client must accept us in their Integration Marketplace. Some data by SFTP.',
    cost: 'Registered Vendor free; App Partner fee not published.', needFromYou: 'Vendor registration on developer.realpage.com, then a client to accept.' },
  { system: 'entrata', name: 'Entrata', route: 'partner_api', openness: 2,
    access: 'Paid partner API; a shared client asks their Entrata rep first. Often no sandbox (3P).',
    cost: '$5K to $60K a year by API volume (3P).', needFromYou: 'A shared client to sponsor us, then the paid agreement.' },
  { system: 'mri', name: 'MRI Software', route: 'partner_api', openness: 2,
    access: 'Partner Connect (approval, certification) or MIX on the client\'s own key. No public docs (3P).',
    cost: '$5-15K a year plus 2.5-15% revenue share, or the client pays $10K a year for MIX (3P).', needFromYou: 'A client already on MIX, or a partner application.' },
  { system: 'yardi', name: 'Yardi (Voyager / RentCafe)', route: 'partner_api', openness: 1,
    access: 'Partner program only: company 2+ years old with 3+ shared Voyager clients, agreement per interface. RentCafe API terms limit data use and ban automation.',
    cost: 'Yardi publishes no price; about $25K per interface per year (3P).', needFromYou: 'A company at least 2 years old with 3 shared Voyager clients.' },
];

/** Placeholder for a system whose connector isn't built. Fails its check with what's needed. */
export class StubConnector implements Connector {
  id: string;
  system: string;
  label: string;
  route: Route;
  capabilities = { read: [] as EntityType[], write: [] };
  private info: SystemInfo;
  constructor(id: string, info: SystemInfo) {
    this.id = id; this.system = info.system; this.info = info;
    this.label = `${info.name} (not built yet)`; this.route = 'not_built';
  }
  async check(): Promise<HealthResult> {
    return { ok: false, detail: `${this.info.name} connector not built. Needs: ${this.info.needFromYou} For now use file import.` };
  }
  async *read(_e: EntityType): AsyncIterable<CanonicalRecord> { /* nothing yet */ }
}
