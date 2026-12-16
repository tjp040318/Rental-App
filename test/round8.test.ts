// Round 8: a morning summary that reads like a person, owner terms with real fees, and real payments.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebDemo, render, post } from '../src/web.ts';
import type { WebContext } from '../src/web.ts';
import { findUser } from '../src/auth/roles.ts';
import { since, whenDay } from '../src/web/brief.ts';
import { contractFor, managementFee } from '../src/ops/owners.ts';
import { ownerStatements } from '../src/web/accounting.ts';
import type { Property } from '../src/model.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
before(async () => { ctx = await loadWebDemo(); });
after(() => ctx.close());
const as = (id: string): WebContext => ({ ...ctx, user: findUser(id)! });
const OAK = 'oakridge-export/property/oak1';
const save = (who: string, fields: Record<string, string>) => {
  const o = post(as(who), '/do/owner_contract', new URLSearchParams({ id: OAK, back: '/accounting?tab=owners', ...fields }).toString());
  return new URL(String(o.headers!.Location), 'http://local');
};

test('times in the summary read the way people say them', () => {
  assert.equal(since('2026-12-16T09:10', '2026-12-16T10:00'), 'since 9 AM this morning');
  assert.equal(since('2026-12-15T15:00', '2026-12-16T10:00'), 'since yesterday afternoon');
  assert.equal(since('2026-12-12T15:00', '2026-12-16T10:00'), 'for 4 days');
  assert.equal(whenDay('2026-12-16', '2026-12-16'), 'today');
  assert.equal(whenDay('2026-12-17', '2026-12-16'), 'tomorrow');
  assert.equal(whenDay('2026-12-18', '2026-12-16'), 'on Friday');
  assert.equal(whenDay('2027-01-04', '2026-12-16'), 'on Jan 4');
});

test('the summary opens on the most important thing, and its button goes there', () => {
  const html = String(render(as('avery'), '/').body);
  const brief = html.slice(html.indexOf('class="brief'), html.indexOf('</section>', html.indexOf('class="brief')));
  assert.match(brief, /Today in brief/);
  assert.match(brief, /<p>Dana Wright applied/, 'the decision waiting longest leads');
  assert.match(brief, /Start with: Decide on Dana/);
  assert.doesNotMatch(brief, /undefined|NaN|\bnull\b/);
  const tech = String(render(as('tomas'), '/work').body);
  assert.doesNotMatch(tech, /Today in brief/, 'technicians get their job list, not the office summary');
});

test('owner terms set the fee on the statement', () => {
  const oak = ctx.store.get<Property>(OAK)!;
  const { contract } = contractFor(ctx.x, oak);
  assert.equal(contract.owner, 'Oak Ridge Holdings LLC');
  assert.equal(managementFee({ ...contract, feeRate: 700, minimumCents: 50000 }, 100000, 1), 50000, 'the minimum wins when the percent is smaller');
  assert.equal(managementFee({ ...contract, feeKind: 'per_home', feeRate: 9500, minimumCents: 0 }, 0, 3), 28500);

  assert.match(save('lena', { owner: 'Oak Ridge Holdings LLC', feeKind: 'percent', feeRate: '6.5', minimum: '400', leasingFee: '250', repairMarkup: '10' }).searchParams.get('ok') ?? '', /Saved the owner's terms/);
  const k = contractFor(ctx.x, oak).contract;
  assert.equal(k.feeRate, 650);
  assert.equal(k.minimumCents, 40000);
  assert.equal(k.updatedBy, findUser('lena')!.name);
  const st = ownerStatements(as('lena')).find((s) => s.propertyId === OAK)!;
  assert.equal(st.feeCents, managementFee(k, st.collectedCents, st.occupied));
  assert.equal(st.netCents, st.collectedCents - st.feeCents - st.leasingFeesCents - st.repairsCents - st.markupCents);
});

test('owner terms are checked, and only accounting can change them', () => {
  assert.match(save('lena', { owner: 'X', feeKind: 'percent', feeRate: '45' }).searchParams.get('err') ?? '', /30%/);
  assert.match(save('lena', { owner: '', feeKind: 'percent', feeRate: '5' }).searchParams.get('err') ?? '', /owner/i);
  assert.match(save('kim', { owner: 'X', feeKind: 'percent', feeRate: '5' }).searchParams.get('err') ?? '', /can't do that/);
  assert.match(save('dev', { owner: 'X', feeKind: 'percent', feeRate: '5' }).searchParams.get('err') ?? '', /can't do that/);
});

test('statements use payments that came in from the connected systems', () => {
  const sts = ownerStatements(as('avery'));
  const oak = sts.find((s) => s.propertyId === OAK)!;
  assert.ok(!oak.estimated, 'Oak Ridge has receipts from its export');
  assert.ok(oak.collectedCents > 0);
});
