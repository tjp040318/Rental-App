// Local web page for the sample data. Run `npm run web`, then open the address it prints.
// Plain HTML built on the server: no packages, no build step, nothing sent anywhere.
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import type { Store } from './store.ts';
import type { Connection } from './demo-data.ts';
import { rentRoll, delinquency, expiringLeases, dataChecks, money } from './product/reports.ts';
import type { Property, Unit } from './model.ts';
import { CATALOG } from './connectors/catalog.ts';

export interface WebContext { store: Store; today: string; connections: Connection[] }

const PAGES = [
  { path: '/', label: 'Overview' },
  { path: '/rent-roll', label: 'Rent roll' },
  { path: '/delinquency', label: 'Who owes' },
  { path: '/expiring', label: 'Leases ending' },
  { path: '/checks', label: 'Data problems' },
  { path: '/connections', label: 'Connections' },
];

const SYSTEM_NAMES: Record<string, string> = Object.fromEntries(CATALOG.map((c) => [c.system, c.name.replace(/ \(.*\)$/, '')]));
SYSTEM_NAMES.yardi = 'Yardi (export)';
SYSTEM_NAMES.csv = 'File import';
const sysName = (s: string) => SYSTEM_NAMES[s] ?? s;

export function esc(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function systemsIn(store: Store): string[] {
  return [...new Set(store.all<Unit>('unit').map((u) => u.source.system))].sort();
}

function layout(ctx: WebContext, path: string, system: string, title: string, body: string): string {
  const q = system === 'all' ? '' : `?system=${encodeURIComponent(system)}`;
  const nav = PAGES.map((p) => `<a href="${p.path}${p.path === '/connections' ? '' : q}" class="${p.path === path ? 'on' : ''}">${esc(p.label)}</a>`).join('');
  const options = ['all', ...systemsIn(ctx.store)].map((s) => `<option value="${esc(s)}"${s === system ? ' selected' : ''}>${esc(s === 'all' ? 'All systems' : sysName(s))}</option>`).join('');
  const filter = path === '/connections' ? '' : `<form method="get" action="${esc(path)}" class="filter"><label>Show <select name="system" onchange="this.form.submit()">${options}</select></label><noscript><button>Go</button></noscript></form>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Rental Connect</title><style>${CSS}</style></head><body>
<header><div class="brand">Rental Connect <span>sample data · as of ${esc(ctx.today)}</span></div><nav>${nav}</nav></header>
<main><div class="head"><h1>${esc(title)}</h1>${filter}</div>${body}</main>
<footer>Everything here is fake sample data from two systems, loaded on your computer. Nothing is sent anywhere.</footer>
</body></html>`;
}

function table(headers: string[], rows: string[][], opts: { numeric?: number[]; foot?: string[] } = {}): string {
  if (rows.length === 0) return '<p class="empty">Nothing to show.</p>';
  const cls = (i: number) => (opts.numeric?.includes(i) ? ' class="num"' : '');
  return `<div class="tablewrap"><table><thead><tr>${headers.map((h, i) => `<th${cls(i)}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr>${r.map((c, i) => `<td${cls(i)}>${c}</td>`).join('')}</tr>`).join('')}</tbody>${
    opts.foot ? `<tfoot><tr>${opts.foot.map((c, i) => `<td${cls(i)}>${c}</td>`).join('')}</tr></tfoot>` : ''}</table></div>`;
}

const badge = (system: string) => `<span class="badge sys-${esc(system)}">${esc(sysName(system))}</span>`;
const match = (system: string) => (s: string) => system === 'all' || s === system;

function overview(ctx: WebContext, system: string): string {
  const m = match(system);
  const units = ctx.store.all<Unit>('unit').filter((u) => m(u.source.system));
  const props = ctx.store.all<Property>('property').filter((p) => m(p.source.system));
  const rr = rentRoll(ctx.store).filter((r) => m(r.system));
  const occupied = rr.filter((r) => r.status.startsWith('occupied')).length;
  const owed = delinquency(ctx.store, ctx.today).filter((d) => m(d.system));
  const ending = expiringLeases(ctx.store, ctx.today).filter((e) => m(e.system));
  const problems = dataChecks(ctx.store).filter((f) => m(f.system));
  const occ = units.length ? Math.round((occupied / units.length) * 1000) / 10 : 0;
  const q = system === 'all' ? '' : `?system=${encodeURIComponent(system)}`;
  const card = (label: string, value: string, href: string, note = '') => `<a class="card" href="${href}${q}"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div>${note ? `<div class="note">${esc(note)}</div>` : ''}</a>`;
  const cards = `<div class="cards">
    ${card('Properties', String(props.length), '/rent-roll')}
    ${card('Units', String(units.length), '/rent-roll', `${occupied} occupied`)}
    ${card('Occupancy', `${occ}%`, '/rent-roll')}
    ${card('Owed', money(owed.reduce((s, d) => s + d.owedCents, 0)), '/delinquency', `${owed.length} leases`)}
    ${card('Leases ending in 90 days', String(ending.length), '/expiring', 'no renewal on file')}
    ${card('Data problems', String(problems.length), '/checks', `${problems.filter((p) => p.severity === 'high').length} high`)}
  </div>`;
  const bySystem = systemsIn(ctx.store).filter(m).map((s) => {
    const u = rr.filter((r) => r.system === s);
    return [badge(s), esc(new Set(u.map((r) => r.property)).size), esc(u.length), esc(u.filter((r) => r.status.startsWith('occupied')).length)];
  });
  return cards + '<h2>By source system</h2>' + table(['System', 'Properties', 'Units', 'Occupied'], bySystem, { numeric: [1, 2, 3] });
}

function rentRollPage(ctx: WebContext, system: string): string {
  const rows = rentRoll(ctx.store).filter((r) => match(system)(r.system));
  return table(['System', 'Property', 'Unit', 'Status', 'Residents', 'Lease start', 'Lease end', 'Rent', 'Balance'],
    rows.map((r) => [badge(r.system), esc(r.property), esc(r.unit), `<span class="st ${r.status === 'vacant' ? 'vac' : r.status === 'occupied' ? 'occ' : 'warn'}">${esc(r.status)}</span>`,
      esc(r.residents), esc(r.leaseStart ?? ''), esc(r.leaseEnd ?? ''), esc(money(r.rentCents)), esc(money(r.balanceCents))]),
    { numeric: [7, 8] });
}

function delinquencyPage(ctx: WebContext, system: string): string {
  const rows = delinquency(ctx.store, ctx.today).filter((r) => match(system)(r.system));
  const sum = (f: (r: (typeof rows)[number]) => number) => money(rows.reduce((s, r) => s + f(r), 0));
  const cell = (c: number) => (c ? esc(money(c)) : '<span class="dim">–</span>');
  return '<p class="lede">Open charges grouped by how many days ago they were posted.</p>' +
    table(['System', 'Property', 'Unit', 'Residents', 'Owed', '0–30 days', '31–60', '61–90', 'Over 90'],
      rows.map((r) => [badge(r.system), esc(r.property), esc(r.unit), esc(r.residents), `<strong>${esc(money(r.owedCents))}</strong>`, cell(r.aging.current), cell(r.aging.d31_60), cell(r.aging.d61_90), cell(r.aging.over90)]),
      { numeric: [4, 5, 6, 7, 8], foot: ['', '<strong>Total</strong>', '', '', `<strong>${esc(sum((r) => r.owedCents))}</strong>`, esc(sum((r) => r.aging.current)), esc(sum((r) => r.aging.d31_60)), esc(sum((r) => r.aging.d61_90)), esc(sum((r) => r.aging.over90))] });
}

function expiringPage(ctx: WebContext, system: string): string {
  const rows = expiringLeases(ctx.store, ctx.today).filter((r) => match(system)(r.system));
  return '<p class="lede">Current leases ending in the next 90 days with no renewal or new lease on file.</p>' +
    table(['System', 'Property', 'Unit', 'Residents', 'Ends', 'Days left'],
      rows.map((r) => [badge(r.system), esc(r.property), esc(r.unit), esc(r.residents), esc(r.endDate), `<span class="st ${r.daysLeft <= 30 ? 'warn' : 'occ'}">${esc(r.daysLeft)}</span>`]),
      { numeric: [5] });
}

function checksPage(ctx: WebContext, system: string): string {
  const rows = dataChecks(ctx.store).filter((r) => match(system)(r.system));
  return '<p class="lede">Problems found in the data each system sent us. Each one is something to fix in that system.</p>' +
    table(['Severity', 'System', 'Problem', 'Record'],
      rows.map((f) => [`<span class="sev ${esc(f.severity)}">${esc(f.severity)}</span>`, badge(f.system), esc(f.message), `<code>${esc(f.recordId)}</code>`]));
}

function connectionsPage(ctx: WebContext): string {
  const live = ctx.connections.map(({ connector: c, summary: s }) => {
    const counts = Object.entries(s.entities).map(([e, n]) => `${n!.created + n!.updated + n!.unchanged} ${e.replace('_', ' ')}s`).join(', ');
    return [esc(c.label.replace(/ from \/.*$/, '').replace(/\(http:\/\/127\.0\.0\.1[^)]*\)/, '(local stand-in)')), esc(c.route.replace('_', ' ')),
      `<span class="st ${s.status === 'ok' ? 'occ' : s.status === 'partial' ? 'warn' : 'bad'}">${esc(s.status)}</span>`, esc(counts || s.failures.join('; '))];
  });
  const catalog = CATALOG.map((c) => [esc(c.name), esc(c.route.replace('_', ' ')), esc(`${c.openness}/5`), esc(c.access), esc(c.cost)]);
  return '<h2>This sample</h2>' + table(['Connection', 'How', 'Last sync', 'What came in'], live) +
    '<h2>What each system takes to connect</h2><p class="lede">"(3P)" means the figure comes from an integration vendor, not the system itself.</p>' +
    table(['System', 'Way in', 'Openness', 'Access', 'Cost'], catalog);
}

export function render(ctx: WebContext, url: URL): { status: number; html: string } {
  const raw = url.searchParams.get('system') ?? 'all';
  const system = raw === 'all' || systemsIn(ctx.store).includes(raw) ? raw : 'all';
  const page = PAGES.find((p) => p.path === url.pathname);
  if (!page) return { status: 404, html: layout(ctx, url.pathname, 'all', 'Not found', '<p>That page doesn\'t exist. <a href="/">Go to the overview</a>.</p>') };
  const body = {
    '/': () => overview(ctx, system),
    '/rent-roll': () => rentRollPage(ctx, system),
    '/delinquency': () => delinquencyPage(ctx, system),
    '/expiring': () => expiringPage(ctx, system),
    '/checks': () => checksPage(ctx, system),
    '/connections': () => connectionsPage(ctx),
  }[page.path]!();
  return { status: 200, html: layout(ctx, page.path, system, page.label, body) };
}

export function startWeb(ctx: WebContext, port = 3000, host = '127.0.0.1'): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    try {
      const { status, html } = render(ctx, new URL(req.url ?? '/', 'http://localhost'));
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(`Something broke: ${(e as Error).message}`);
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const p = typeof addr === 'object' && addr ? addr.port : port;
      resolve({ server, url: `http://localhost:${p}` });
    });
  });
}

const CSS = `
:root{--teal:#0f766e;--teal-50:#ecfdf5;--ink:#0f172a;--muted:#64748b;--line:#e2e8f0;--bg:#f8fafc;--card:#fff;--amber:#b45309;--amber-50:#fffbeb;--red:#b91c1c;--red-50:#fef2f2;--green:#15803d;--green-50:#f0fdf4}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
header{background:var(--card);border-bottom:1px solid var(--line);padding:14px 28px 0}
.brand{font-weight:700;font-size:18px;color:var(--teal)}.brand span{font-weight:400;font-size:13px;color:var(--muted);margin-left:8px}
nav{display:flex;gap:4px;margin-top:10px;flex-wrap:wrap}nav a{padding:8px 12px;color:var(--muted);text-decoration:none;border-bottom:2px solid transparent}
nav a:hover{color:var(--ink)}nav a.on{color:var(--teal);border-bottom-color:var(--teal);font-weight:600}
main{max-width:1180px;margin:0 auto;padding:24px 28px}.head{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}
h1{font-size:24px;margin:0 0 8px}h2{font-size:16px;margin:28px 0 10px}.lede{color:var(--muted);margin:0 0 14px}
.filter select{font:inherit;padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:var(--card);margin-left:6px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px;margin-top:8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;text-decoration:none;color:inherit}
.card:hover{border-color:var(--teal)}.card .label{color:var(--muted);font-size:13px}.card .value{font-size:26px;font-weight:700;margin-top:2px}.card .note{color:var(--muted);font-size:12px}
.tablewrap{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:12px}
table{border-collapse:collapse;width:100%}th,td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--line);white-space:nowrap}
th{font-size:12px;text-transform:uppercase;letter-spacing:.03em;color:var(--muted);background:var(--bg)}tbody tr:hover{background:var(--teal-50)}
tfoot td{background:var(--bg);border-bottom:0}.num{text-align:right;font-variant-numeric:tabular-nums}.dim{color:#cbd5e1}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;background:#f1f5f9;color:#334155}
.sys-rentvine{background:#e0f2fe;color:#075985}.sys-yardi{background:#ede9fe;color:#5b21b6}
.st{display:inline-block;padding:2px 8px;border-radius:6px;font-size:12px}.st.occ{background:var(--green-50);color:var(--green)}.st.vac{background:#f1f5f9;color:var(--muted)}
.st.warn{background:var(--amber-50);color:var(--amber)}.st.bad{background:var(--red-50);color:var(--red)}
.sev{font-size:12px;font-weight:600;text-transform:uppercase}.sev.high{color:var(--red)}.sev.medium{color:var(--amber)}.sev.low{color:var(--muted)}
code{font-size:12px;color:var(--muted)}.empty{color:var(--muted)}footer{max-width:1180px;margin:0 auto;padding:8px 28px 32px;color:var(--muted);font-size:12px}
@media (max-width:640px){header,main{padding-left:14px;padding-right:14px}}
`;

// Run directly: load the sample data and serve it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadDemo } = await import('./demo-data.ts');
  const demo = await loadDemo();
  const port = Number(process.env.PORT ?? 3000);
  try {
    const { url } = await startWeb(demo, port);
    console.log(`\nRental Connect is running. Open this in your browser:\n\n    ${url}\n\nPress Ctrl+C to stop.`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') console.error(`Port ${port} is busy. Try: PORT=3001 npm run web`);
    else console.error((e as Error).message);
    demo.close();
    process.exit(1);
  }
}
