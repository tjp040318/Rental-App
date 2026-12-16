// Local stand-in for Rentvine's API, serving fake data in the documented shapes
// (Basic auth, page/pageSize, pagination-* headers). Lets the demo and tests run
// with no account. Swap baseUrl for the real https://{account}.rentvine.com/api/manager.
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { readFileSync } from 'node:fs';

export interface MockOptions { data: any; accessKey: string; secret: string; rateLimitFirstCalls?: number }

export function startRentvineMock(opts: MockOptions): Promise<{ server: Server; baseUrl: string; calls: string[] }> {
  const calls: string[] = [];
  let throttleLeft = opts.rateLimitFirstCalls ?? 0;
  const expected = 'Basic ' + Buffer.from(`${opts.accessKey}:${opts.secret}`).toString('base64');
  const routes: Record<string, any[]> = {
    '/api/manager/properties': opts.data.properties.map((r: any) => r.property),
    '/api/manager/properties/export': opts.data.properties,
    '/api/manager/properties/units/export': opts.data.units,
    '/api/manager/leases/export': opts.data.leases,
    ...(opts.data.transactions ? { '/api/manager/accounting/transactions/search': opts.data.transactions } : {}),
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    calls.push(url.pathname + url.search);
    if (req.headers.authorization !== expected) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ code: 401, error: 'Access Denied' }));
    }
    if (throttleLeft > 0) { throttleLeft--; res.writeHead(429); return res.end(); }
    const rows = routes[url.pathname];
    if (!rows) { res.writeHead(404); return res.end(); }
    const pageSize = Number(url.searchParams.get('pageSize') ?? 25);
    const page = Number(url.searchParams.get('page') ?? 1);
    const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
    res.writeHead(200, {
      'content-type': 'application/json',
      'pagination-total-items': String(rows.length),
      'pagination-total-pages': String(totalPages),
      'pagination-current-page': String(page),
      'pagination-last-page': String(totalPages),
    });
    res.end(JSON.stringify(rows.slice((page - 1) * pageSize, page * pageSize)));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    resolve({ server, baseUrl: `http://127.0.0.1:${port}/api/manager`, calls });
  }));
}

export function loadMockData(path: string): any { return JSON.parse(readFileSync(path, 'utf8')); }
