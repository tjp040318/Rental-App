// Round 11: unit turns. The keys coming back open a turn, the move-out inspection becomes
// repair steps, steps go out to technicians and vendors as work orders, the estimate learns
// from how long turns really take, and marking the home ready is queued back to its system.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebDemo, render, post } from '../src/web.ts';
import type { WebContext, Out } from '../src/web.ts';
import { findUser } from '../src/auth/roles.ts';
import { keysBack, recordInspection } from '../src/ops/moveout.ts';
import { work, finish } from '../src/ops/maintenance.ts';
import {
  turns, openTurnFor, viewTurn, comingTurns, ruleDays, turnFactor, turnEstimate, stepState, sendSteps, tickStep, skipStep,
  markReady, planTurnWithAi, addAiStep, turnTodos, STANDARD_STEPS,
} from '../src/ops/turns.ts';
import type { AiProvider } from '../src/ai/provider.ts';
import type { Ops } from '../src/ops/types.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
before(async () => { ctx = await loadWebDemo(); });
after(() => ctx.close());
const as = (id: string): WebContext => ({ ...ctx, user: findUser(id)! });
const h = (name: string) => ctx.x.ops.all().find((r) => r.name === name)!;
const at = (t: string, ai?: AiProvider): Ops => ({ ...ctx.x, now: () => t, today: t.slice(0, 10), ai });
const msg = (o: Out) => { const u = new URL(String(o.headers!.Location), 'http://local'); return { ok: u.searchParams.get('ok'), err: u.searchParams.get('err') }; };
const act = (who: string, action: string, fields: Record<string, string> | [string, string][]) => msg(post(as(who), `/do/${action}`, new URLSearchParams(fields).toString()));
const office = { kind: 'office' as const, name: 'Ray Ortiz', userId: 'ray' };
const text = (b: string) => b.replace(/<style[\s\S]*?<\/style>/, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
const outboxCount = () => (ctx.x.store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE request LIKE '%unit_ready%'").get() as { n: number }).n;

test('phases share days, and the phases add up', () => {
  assert.equal(ruleDays(STANDARD_STEPS), 3.5, 'paint 1, floors 1, clean 1, then locks, systems and the final walk together in half a day');
  assert.equal(ruleDays([{ trade: 'paint', days: 1 }, { trade: 'flooring', days: 2 }, { trade: 'flooring', days: 1 }]), 3, 'two floor steps in the same phase overlap');
  assert.equal(ruleDays([]), 0);
});

test('the estimate learns from finished turns, which ran longer than the built-in days', () => {
  const f = turnFactor(ctx.x);
  assert.equal(f.basedOn, 13, 'twelve sample turns plus Owen Fischer\'s old home');
  assert.ok(f.factor > 1.2 && f.factor < 1.4, `factor ${f.factor}`);
  const e = turnEstimate(ctx.x, STANDARD_STEPS);
  assert.equal(e.ruleDays, 3.5);
  assert.equal(e.days, Math.ceil(3.5 * f.factor - 0.05));
  assert.equal(e.source, 'history');
  assert.equal(e.confidence, 'high');
});

test('the sample turns: Elena Ruiz\'s old home in progress, Owen Fischer\'s ready', () => {
  const t = openTurnFor(ctx.x, h('Elena Ruiz').unitId)!;
  assert.ok(t, 'a turn opened when Elena\'s keys came back');
  assert.equal(t.fromName, 'Elena Ruiz');
  const keys = t.steps.map((s) => s.key);
  assert.ok(keys.includes('fix-living-room-drywall') && keys.includes('fix-bedrooms-carpet'), 'damage from the inspection became steps');
  assert.equal(t.steps.find((s) => s.key === 'fix-bedrooms-carpet')!.days, 2);
  const w10 = work(ctx.x).all().find((w) => w.title === 'Make-ready before Jan 1 move-in')!;
  assert.equal(w10.turnId, t.id, 'the make-ready job already booked is part of the turn');
  for (const k of ['paint', 'clean', 'locks', 'systems']) assert.equal(stepState(ctx.x, t.steps.find((s) => s.key === k)!).state, 'sent');
  assert.equal(stepState(ctx.x, t.steps.find((s) => s.key === 'floors')!).state, 'skipped');
  const v = viewTurn(ctx.x, t);
  assert.equal(v.next?.h.name, 'Ben Carter');
  assert.equal(v.readyBy, '2026-12-31');
  assert.equal(v.daysEmpty, 16);
  assert.equal(v.lostCents, Math.round(16 * 182500 / 30));
  assert.equal(v.atRisk, false);
  assert.equal(t.openedEstimateDays, 7, 'built-in days alone say 5.5; the sample history stretched it when the turn opened');
  const owen = turns(ctx.x).all().find((r) => r.fromName === 'Owen Fischer')!;
  assert.equal(owen.status, 'ready');
  assert.equal(owen.readyAt!.slice(0, 10), '2026-11-06');
});

test('a move-out with a move-in the next day shows up as at risk before the keys are back', () => {
  const c = comingTurns(ctx.x).find((r) => r.h.name === 'Avery Brooks')!;
  assert.ok(c);
  assert.equal(c.next?.h.name, 'Marcus Lee');
  assert.equal(c.gapDays, 1, 'out Dec 31, in Jan 2: one day in between');
  assert.equal(c.atRisk, true);
  const today = text(render(as('dev'), '/').body);
  assert.match(today, /Plan the turn at Oak Ridge Apartments 202/, 'the property manager sees it on Today before the keys are back');
  assert.match(today, /tight gap between residents/, 'and the morning summary mentions it');
  assert.doesNotMatch(text(render(as('kim'), '/').body), /Plan the turn at/, 'leasing agents do not plan turns');
});

test('the keys coming back open a turn, and the inspection adds repair steps', () => {
  const id = h('Avery Brooks').id;
  const before = turns(ctx.x).all().length;
  keysBack(at('2026-12-31T11:00'), id, 'Dev Patel');
  const t = openTurnFor(ctx.x, h('Avery Brooks').unitId)!;
  assert.equal(turns(ctx.x).all().length, before + 1);
  assert.equal(t.steps.filter((s) => s.source === 'inspection').length, 0, 'no inspection yet');
  assert.ok(viewTurn(at('2026-12-31T11:00'), t).atRisk, 'Marcus Lee moves in two days later');
  recordInspection(at('2026-12-31T11:30'), id, { 'Kitchen': 'Burn mark on the counter', 'Living room': 'Hole in the wall behind the door', 'Bedrooms': '', 'Floors and walls': 'Small scuffs, normal wear' }, 'Dev Patel');
  const t2 = turns(ctx.x).get(t.id)!;
  const fixes = t2.steps.filter((s) => s.source === 'inspection');
  assert.ok(fixes.some((s) => /Living room/.test(s.label)), fixes.map((s) => s.label).join(' | '));
  assert.ok(!fixes.some((s) => /Floors and walls/.test(s.label)), 'normal wear never becomes a repair');
  assert.ok(turnTodos(at('2026-12-31T12:00'), [t2]).some((d) => d.urgency === 'now' && /won't be ready for Marcus Lee/.test(d.title)));
});

test('steps go out as one work order, and finishing the job finishes the steps', () => {
  const t = openTurnFor(ctx.x, h('Avery Brooks').unitId)!;
  const fix = t.steps.find((s) => s.source === 'inspection')!;
  const w = sendSteps(at('2026-12-31T12:00'), t.id, [fix.key, 'paint'], 'tomas', office);
  assert.equal(w.turnId, t.id);
  assert.equal(w.assignee?.userId, 'tomas');
  assert.equal(w.priority, 'urgent', 'a turn at risk sends urgent work');
  assert.equal(w.category, 'make_ready');
  assert.match(w.description, /Marcus Lee moves in/);
  assert.throws(() => tickStep(ctx.x, t.id, 'paint', 'Ray'), /with Tomas Silva/);
  assert.throws(() => sendSteps(ctx.x, t.id, ['paint'], 'quinn', office), /already with/);
  assert.throws(() => sendSteps(ctx.x, t.id, ['clean'], 'quinn', office), /doesn't work at this property/);
  finish(at('2027-01-01T10:00'), w.id, 'Patched and painted the living room', { kind: 'tech', name: 'Tomas Silva', userId: 'tomas' }, undefined, 240);
  const t2 = turns(ctx.x).get(t.id)!;
  assert.equal(stepState(ctx.x, t2.steps.find((s) => s.key === 'paint')!).state, 'done');
  assert.equal(stepState(ctx.x, t2.steps.find((s) => s.key === fix.key)!).state, 'done');
});

test('a home can only be marked ready when every step is done or skipped, then it learns and writes back', () => {
  const t = openTurnFor(ctx.x, h('Avery Brooks').unitId)!;
  assert.throws(() => markReady(ctx.x, t.id, 'Ray'), /still open/);
  assert.throws(() => skipStep(ctx.x, t.id, 'clean', '  ', 'Ray'), /reason|why/i);
  const history = turns(ctx.x).history().length;
  const queued = outboxCount();
  for (const s of t.steps) if (stepState(ctx.x, s).state === 'todo') tickStep(at('2027-01-01T15:00'), t.id, s.key, 'Ray Ortiz');
  const r = markReady(at('2027-01-01T16:00'), t.id, 'Ray Ortiz');
  assert.equal(r.status, 'ready');
  assert.equal(turns(ctx.x).history().length, history + 1, 'the real time is kept for the next estimate');
  assert.equal(turns(ctx.x).history().at(-1)!.actualDays, 1);
  assert.equal(outboxCount(), queued + 1, 'ready is queued back to the system that owns the home');
  assert.throws(() => markReady(ctx.x, t.id, 'Ray'), /already marked ready/);
});

test('AI suggests missing steps but never changes the plan on its own', async () => {
  const t = openTurnFor(ctx.x, h('Elena Ruiz').unitId)!;
  const steps = JSON.stringify(t.steps);
  let asked = '';
  const fake: AiProvider = { name: 'Fake', available: true, json: async (r) => {
    asked = r.text;
    return { ok: true, json: { days: 9, note: 'Carpet replacement usually needs the pad too.', missing: [{ label: 'Replace the carpet pad: Bedrooms', trade: 'flooring', why: 'Urine soaks through to the pad.' }, { label: 'Paint touch-up', trade: 'paint', why: 'duplicate' }, { label: 'Fly to the moon', trade: 'rocket', why: 'bad trade' }] } };
  } };
  await planTurnWithAi(at('2026-12-16T10:00', fake), t.id);
  assert.match(asked, /pet urine/i, 'the AI sees the inspection notes');
  const t2 = turns(ctx.x).get(t.id)!;
  assert.equal(JSON.stringify(t2.steps), steps, 'steps are unchanged until someone adds a suggestion');
  assert.deepEqual(t2.ai!.suggestions.map((s) => s.label), ['Replace the carpet pad: Bedrooms'], 'duplicates and unknown kinds are dropped');
  assert.equal(t2.ai!.days, 9);
  addAiStep(ctx.x, t.id, 0, 'Ray Ortiz');
  const t3 = turns(ctx.x).get(t.id)!;
  assert.equal(t3.steps.at(-1)!.source, 'ai');
  assert.ok(t3.ai!.suggestions[0].added);
  assert.match(text(render(as('ray'), `/turns/${t.id}`).body), /Carpet replacement usually needs the pad too/);

  const broken: AiProvider = { name: 'Fake', available: true, json: async () => ({ ok: false, reason: 'The AI service answered 401.' }) };
  const owen = turns(ctx.x).all().find((r) => r.fromName === 'Owen Fischer')!;
  await planTurnWithAi(at('2026-12-16T10:00', broken), owen.id);
  assert.match(turns(ctx.x).get(owen.id)!.aiSkipped!, /401/);
});

test('who can see and change a turn', () => {
  const t = openTurnFor(ctx.x, h('Elena Ruiz').unitId)!;
  assert.equal(render(as('avery'), '/turns').status, 200);
  assert.equal(render(as('ray'), '/turns').status, 200, 'the maintenance supervisor runs turns');
  assert.equal(render(as('kim'), `/turns/${t.id}`).status, 200, 'a leasing agent can see where a home stands');
  assert.equal(render(as('tomas'), '/turns').status, 403, 'technicians see their jobs, not the turn board');
  assert.equal(render(as('acme'), '/turns').status, 403);
  assert.equal(render(as('lena'), '/turns').status, 403);
  assert.equal(render(as('quinn'), `/turns/${t.id}`).status, 403);
  const kim = act('kim', 'turn_tick', { id: t.id, key: 'final', back: `/turns/${t.id}` });
  assert.match(kim.err ?? '', /Only the maintenance office/);
  assert.doesNotMatch(render(as('kim'), `/turns/${t.id}`).body, /action="\/do\/turn_/, 'no buttons for a read-only role');
  const morgan = act('morgan', 'turn_tick', { id: t.id, key: 'final', back: `/turns/${t.id}` });
  assert.match(morgan.err ?? '', /isn't at a property you look after/, 'Morgan looks after Maple and Pine, not Oak Ridge');
  const ray = act('ray', 'turn_tick', { id: t.id, key: 'final', back: `/turns/${t.id}` });
  assert.equal(ray.ok, 'Step done.');
  const send = act('dev', 'turn_send', [['id', t.id], ['keys', 'fix-living-room-drywall'], ['assignee', 'acme'], ['back', `/turns/${t.id}`]]);
  assert.match(send.ok ?? '', /Sent to Bright Line Plumbing as W\d+/);
});

test('turns show up on the pages around them', () => {
  const t = openTurnFor(ctx.x, h('Elena Ruiz').unitId)!;
  const list = text(render(as('avery'), '/turns').body);
  assert.match(list, /Being turned/);
  assert.match(list, /Oak Ridge Apartments 103/);
  assert.match(text(render(as('avery'), '/turns?tab=ready').body), /After Owen Fischer/);
  const page = text(render(as('ray'), `/turns/${t.id}`).body);
  assert.match(page, /Ben Carter ?, moves in Jan 1, 2027/);
  assert.match(page, /Your turns run \d\.\d\d times that/);
  assert.match(text(render(as('avery'), '/homes').body), /Being turned/);
  const w10 = work(ctx.x).all().find((w) => w.title === 'Make-ready before Jan 1 move-in')!;
  assert.match(text(render(as('tomas'), `/work/${w10.id}`).body), /Part of the turn for Oak Ridge Apartments 103/);
  assert.doesNotMatch(render(as('tomas'), `/work/${w10.id}`).body, /href="\/turns\//, 'a technician gets the line, not a link to a page they can\'t open');
  assert.match(render(as('avery'), `/moveouts?open=${h('Elena Ruiz').id}&ptab=moveout`).body, /href="\/turns\/t\d+"/);
  assert.match(render(as('avery'), '/').body, /Unit turns/, 'in the menu');
  assert.doesNotMatch(render(as('avery'), '/').body, /Unit turns<\/span><span class="soon/, 'no longer listed as coming next');
});
