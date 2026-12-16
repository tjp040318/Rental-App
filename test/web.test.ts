import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadDemo } from '../src/demo-data.ts';
import type { DemoData } from '../src/demo-data.ts';
import { startWeb, esc } from '../src/web.ts';
import type { Server } from 'node:http';

let demo: DemoData;
let server: Server;
let base: string;

before(async () => {
  demo = await loadDemo();
  const s = await startWeb(demo, 0);
  server = s.server;
  base = s.url;
});
after(() => { server.close(); demo.close(); });

const get = async (path: string) => { const r = await fetch(base + path); return { status: r.status, html: await r.text() }; };

test('every page loads', async () => {
  for (const [path, text] of [['/', 'Occupancy'], ['/rent-roll', 'Oak Ridge Apartments'], ['/delinquency', '$5,600.00'], ['/expiring', 'Avery Brooks'], ['/checks', "doesn&#39;t match open charges"], ['/connections', 'Yardi']]) {
    const { status, html } = await get(path);
    assert.equal(status, 200, path);
    assert.ok(html.includes(text), `${path} should show ${text}`);
  }
});

test('overview shows the combined numbers', async () => {
  const { html } = await get('/');
  assert.match(html, /<div class="label">Units<\/div><div class="value">11<\/div>/);
  assert.match(html, /<div class="label">Owed<\/div><div class="value">\$5,600.00<\/div>/);
});

test('system filter narrows every page', async () => {
  const { html } = await get('/rent-roll?system=rentvine');
  assert.ok(html.includes('Maple Court'));
  assert.ok(!html.includes('Oak Ridge Apartments'));
  const yardi = await get('/delinquency?system=yardi');
  assert.ok(yardi.html.includes('$1,950.00'), 'Oak Ridge total owed');
  assert.ok(!yardi.html.includes('Pine Hollow'));
});

test('an unknown system falls back to all, unknown pages 404', async () => {
  const { html } = await get('/rent-roll?system=%3Cscript%3E');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('Maple Court') && html.includes('Oak Ridge Apartments'));
  assert.equal((await get('/nope')).status, 404);
});

test('escapes text from source systems', () => {
  assert.equal(esc('<b>"Tom\'s" & co</b>'), '&lt;b&gt;&quot;Tom&#39;s&quot; &amp; co&lt;/b&gt;');
});
