// Builds connectors from a config file. Secrets come from environment variables, never the file.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Connector } from './connector.ts';
import { CsvImportConnector } from './connectors/csv-import.ts';
import { RentvineConnector } from './connectors/rentvine.ts';
import { CATALOG, StubConnector } from './connectors/catalog.ts';

export interface ConnectorConfig {
  id: string;
  type: string;                  // "csv" | "rentvine" | a catalog system name
  path?: string;                 // csv
  system?: string;               // csv: which system the files came from, e.g. "yardi"
  account?: string;              // rentvine
  baseUrl?: string;              // rentvine (mock)
  keyEnv?: string;               // rentvine: env var holding the access key
  secretEnv?: string;            // rentvine: env var holding the secret
  minIntervalMs?: number;
  today?: string;
}

export interface AppConfig { database: string; connectors: ConnectorConfig[] }

export function loadConfig(path: string): AppConfig {
  const cfg = JSON.parse(readFileSync(path, 'utf8')) as AppConfig;
  const base = dirname(resolve(path));
  cfg.database = resolve(base, cfg.database ?? 'rental-connect.db');
  for (const c of cfg.connectors) if (c.path) c.path = resolve(base, c.path);
  return cfg;
}

export function buildConnector(c: ConnectorConfig, env: NodeJS.ProcessEnv = process.env): Connector {
  switch (c.type) {
    case 'csv':
      return new CsvImportConnector({ id: c.id, path: c.path!, system: c.system, today: c.today });
    case 'rentvine': {
      const accessKey = env[c.keyEnv ?? 'RENTVINE_ACCESS_KEY'] ?? '';
      const secret = env[c.secretEnv ?? 'RENTVINE_SECRET'] ?? '';
      return new RentvineConnector({ id: c.id, account: c.account, baseUrl: c.baseUrl, accessKey, secret, minIntervalMs: c.minIntervalMs, today: c.today });
    }
    default: {
      const info = CATALOG.find((s) => s.system === c.type);
      if (!info) throw new Error(`unknown connector type: ${c.type}`);
      return new StubConnector(c.id, info);
    }
  }
}
