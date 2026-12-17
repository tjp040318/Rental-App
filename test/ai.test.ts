// The AI layer: one swappable provider, a clear "off" when no key is set, and repair
// estimates that learn from real job times with or without AI.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { aiFromEnv, anthropicProvider, noAi } from '../src/ai/provider.ts';
import type { AiProvider, AiRequest } from '../src/ai/provider.ts';
import { estimate, matchRule, jobTimes, aiFactor, withAi, parseAi, accuracy, fmtMinutes } from '../src/ops/estimates.ts';
import { loadWebDemo, render, post } from '../src/web.ts';
import type { WebContext } from '../src/web.ts';
import { findUser } from '../src/auth/roles.ts';
import { work, createRequest, assign, start, waitForParts, finish, refineWithAi } from '../src/ops/maintenance.ts';
import type { Ops } from '../src/ops/leasing.ts';

let ctx: Awaited<ReturnType<typeof loadWebDemo>>;
before(async () => { ctx = await loadWebDemo(); });
after(() => ctx.close());
const as = (id?: string): WebContext => (id ? { ...ctx, user: findUser(id)! } : ctx);
const page = (id: string | undefined, path: string) => String(render(as(id), path).body);
const at = (t: string, ai?: AiProvider): Ops => ({ ...ctx.x, now: () => t, ai });
const office = { kind: 'office' as const, name: 'Ray Ortiz' };
const tech = { kind: 'tech' as const, name: 'Tomas Reyes', userId: 'tomas' };
const hid = (name: string) => ctx.x.ops.all().find((h) => h.name === name)!.id;

// ── Provider ───────────────────────────────────────────────────────────────

test('with no key, AI is off and says why; it needs a model name too', () => {
  assert.equal(aiFromEnv({}).available, false);
  assert.match(aiFromEnv({}).why!, /No AI key/);
  const noModel = aiFromEnv({ ANTHROPIC_API_KEY: 'k' });
  assert.equal(noModel.available, false);
  assert.match(noModel.why!, /AI_MODEL/);
  assert.equal(aiFromEnv({ AI_PROVIDER: 'other', ANTHROPIC_API_KEY: 'k', AI_MODEL: 'm' }).available, false);
  assert.equal(aiFromEnv({ AI_PROVIDER: 'none', ANTHROPIC_API_KEY: 'k', AI_MODEL: 'm' }).available, false);
  assert.equal(aiFromEnv({ ANTHROPIC_API_KEY: 'k', AI_MODEL: 'some-model' }).available, true);
});

const req: AiRequest = { system: 'sys', text: 'Toilet runs', images: [{ mediaType: 'image/jpeg', base64: 'AAAA' }], schema: { type: 'object' } };
function fakeFetch(reply: { status?: number; body: unknown }, seen: { url?: string; init?: { headers: Record<string, string>; body: string } } = {}) {
  return async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    seen.url = url; seen.init = init;
    const status = reply.status ?? 200;
    return { ok: status < 300, status, json: async () => reply.body, text: async () => JSON.stringify(reply.body) };
  };
}

test('the Anthropic provider sends one Messages request with photos first and a JSON schema', async () => {
  const seen: { url?: string; init?: { headers: Record<string, string>; body: string } } = {};
  const p = anthropicProvider({ apiKey: 'test-key', model: 'model-from-env', fetch: fakeFetch({ body: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"minutes":40}' }] } }, seen) });
  const r = await p.json(req);
  assert.deepEqual(r, { ok: true, json: { minutes: 40 } });
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen.init!.headers['x-api-key'], 'test-key');
  assert.ok(seen.init!.headers['anthropic-version']);
  const body = JSON.parse(seen.init!.body);
  assert.equal(body.model, 'model-from-env');
  assert.equal(body.system, 'sys');
  assert.equal(body.messages[0].content[0].type, 'image');
  assert.equal(body.messages[0].content[1].text, 'Toilet runs');
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.equal(body.thinking, undefined, 'never sends a thinking setting');
});

test('refusals, errors, bad JSON and network failures all come back as "not ok" instead of throwing', async () => {
  const mk = (reply: { status?: number; body: unknown }) => anthropicProvider({ apiKey: 'k', model: 'm', fetch: fakeFetch(reply) });
  assert.equal((await mk({ body: { stop_reason: 'refusal', content: [] } }).json(req)).ok, false);
  const err = await mk({ status: 529, body: { error: { message: 'Overloaded' } } }).json(req);
  assert.ok(!err.ok && /529: Overloaded/.test(err.reason));
  assert.equal((await mk({ body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] } }).json(req)).ok, false);
  const down = anthropicProvider({ apiKey: 'k', model: 'm', fetch: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal((await down.json(req)).ok, false);
  assert.equal((await noAi().json(req)).ok, false);
});

// ── Estimates that learn ───────────────────────────────────────────────────

test('rules read the words: a running toilet, a water heater, a make-ready', () => {
  assert.equal(matchRule('plumbing', 'The upstairs toilet keeps running').key, 'toilet_running');
  assert.equal(matchRule('plumbing', 'Only lukewarm water in the shower').who, 'vendor');
  assert.equal(matchRule('make_ready', 'paint and clean, test smoke detector').key, 'make_ready');
  assert.equal(matchRule('pests', 'ants in the kitchen').key, 'cat_pests');
  assert.equal(matchRule('doors_locks', 'the door is blocked by a shelf').key, 'cat_doors_locks', '"blocked" is not "lock"');
});

test('with no history an estimate is the rule; real job times pull it toward what actually happens', () => {
  const db = new DatabaseSync(':memory:');
  const first = estimate(db, 'plumbing', 'Toilet runs', '2026-12-16T09:00');
  assert.equal(first.minutes, 45);
  assert.equal(first.source, 'rules');
  assert.equal(first.confidence, 'low');
  for (let i = 0; i < 9; i++) jobTimes(db).record({ woId: `t${i}`, category: 'plumbing', key: 'toilet_running', ruleMin: 45, estMin: 45, actualMin: 90, at: `2026-11-0${i + 1}T10:00`, sample: false });
  const later = estimate(db, 'plumbing', 'Toilet runs', '2026-12-16T09:00');
  assert.ok(later.minutes > 75 && later.minutes < 90, `moved toward 90: ${later.minutes}`);
  assert.equal(later.confidence, 'high');
  assert.equal(later.basedOn, 9);
  assert.equal(estimate(db, 'plumbing', 'Sink drips', 'x').minutes, 60, 'other kinds of job are unaffected');
});

test('the AI answer is corrected by how far off the AI has been on your own jobs', () => {
  const db = new DatabaseSync(':memory:');
  assert.equal(aiFactor(db), undefined);
  for (let i = 0; i < 5; i++) jobTimes(db).record({ woId: `a${i}`, category: 'appliance', key: 'dishwasher', ruleMin: 60, aiMin: 50, estMin: 50, actualMin: 75, at: `2026-11-0${i + 1}T10:00`, sample: false });
  assert.equal(aiFactor(db), 1.5);
  const base = estimate(db, 'appliance', 'Dishwasher not draining', 'x');
  const ai = parseAi({ minutes: 40, low: 30, high: 60, who: 'tech', parts: ['drain pump'], note: 'Standing water points to a clogged filter or pump.' })!;
  const e = withAi(db, base, ai, 'y');
  assert.equal(e.source, 'ai');
  assert.equal(e.aiMinutes, 40);
  assert.equal(e.aiFactor, 1.5);
  assert.deepEqual(e.parts, ['drain pump']);
  assert.ok(e.minutes >= 60 && e.minutes <= 70, `40 × 1.5 = 60, blended with history: ${e.minutes}`);
  assert.equal(parseAi({ minutes: -3 }), undefined, 'nonsense is ignored');
  assert.equal(fmtMinutes(75), '1 hr 15 min');
});

test('a new request gets an estimate; the clock pauses on parts; the real time teaches the next one', () => {
  const before = estimate(ctx.store.db, 'electrical', 'Light switch dead', 'x');
  const w = createRequest(at('2026-12-16T08:00'), { householdId: hid('Morgan Diaz'), category: 'electrical', title: 'Light switch dead', description: 'The hall light switch does nothing.', enterOk: true }, { kind: 'resident', name: 'Morgan Diaz' });
  assert.equal(w.estimate!.key, 'electrical_small');
  assert.equal(w.estimate!.minutes, before.minutes);
  assign(at('2026-12-16T08:10'), w.id, 'tomas', office);
  start(at('2026-12-16T09:00'), w.id, tech);
  waitForParts(at('2026-12-16T09:20'), w.id, 'Switch ordered', tech);
  start(at('2026-12-17T09:00'), w.id, tech);
  const done = finish(at('2026-12-17T09:25'), w.id, 'Replaced the switch.', tech);
  assert.equal(done.actualMinutes, 45, '20 + 25 minutes, not the night in between');
  assert.ok(work(ctx.x).events(w.id).some((e) => /Time on the job: 45 min/.test(e.text)));
  const w2 = createRequest(at('2026-12-17T10:00'), { unitId: w.unitId, category: 'electrical', description: 'Outlet in the bedroom is loose.', enterOk: true }, office);
  assign(at('2026-12-17T10:05'), w2.id, 'tomas', office);
  const d2 = finish(at('2026-12-17T11:00'), w2.id, 'Tightened the outlet.', tech, undefined, 30);
  assert.equal(d2.actualMinutes, 30, 'the time typed in wins');
  assert.equal(jobTimes(ctx.store.db).forKey('electrical_small').length, 2);
  assert.throws(() => finish(at('2026-12-17T11:00'), w2.id, 'x', tech, undefined, 0));
});

test('AI refinement: a working provider sharpens the estimate; a failing one leaves it and says why', async () => {
  const good: AiProvider = { name: 'Fake', available: true, json: async (r) => {
    assert.match(r.text, /Dishwasher/);
    assert.match(r.text, /photo\(s\), but they are not available/);
    return { ok: true, json: { minutes: 50, low: 30, high: 80, who: 'tech', parts: ['drain pump'], note: 'Likely a clogged filter.' } };
  } };
  const w = createRequest(at('2026-12-16T10:00'), { householdId: hid('Morgan Diaz'), category: 'appliance', description: 'Dishwasher leaves standing water.', enterOk: true, photos: ['dw.jpg'] }, { kind: 'resident', name: 'Morgan Diaz' });
  const r = await refineWithAi(at('2026-12-16T10:01', good), w.id);
  assert.equal(r!.estimate!.source, 'ai');
  assert.match(page(undefined, `/work/${w.id}`), /AI read the request/);
  const bad: AiProvider = { name: 'Fake', available: true, json: async () => ({ ok: false, reason: 'The AI service answered 401.' }) };
  const w3 = createRequest(at('2026-12-16T10:00'), { householdId: hid('Morgan Diaz'), category: 'plumbing', description: 'Toilet runs all night.', enterOk: true }, { kind: 'resident', name: 'Morgan Diaz' });
  const r3 = await refineWithAi(at('2026-12-16T10:01', bad), w3.id);
  assert.equal(r3!.estimate!.source, 'history');
  assert.match(r3!.estimate!.aiSkipped!, /401/);
  assert.equal((await refineWithAi(at('2026-12-16T10:01'), w3.id))!.estimate!.aiSkipped, r3!.estimate!.aiSkipped, 'no provider: nothing called');
});

test('the office sees the gold estimate, a tech sees the time, a vendor sees neither; the board shows accuracy', () => {
  const sink = work(ctx.x).all().find((w) => w.title.startsWith('Kitchen sink'))!;
  const o = page('ray', `/work/${sink.id}`);
  assert.match(o, /class="est"/);
  assert.match(o, /Best fit/);
  assert.match(o, /AI is off, so this uses built-in rules/);
  const t = page('tomas', `/work/${sink.id}`);
  assert.match(t, /About 1 hr/);
  assert.doesNotMatch(t, /Best fit/);
  const toilet = work(ctx.x).all().find((w) => w.title === 'Toilet runs nonstop')!;
  assert.doesNotMatch(page('acme', `/work/${toilet.id}`), /class="est"/);
  const board = page('ray', '/work');
  assert.match(board, /Repair time estimates/);
  assert.match(board, /aichip/);
  assert.ok(accuracy(ctx.store.db).jobs > 0);
  const heat = work(ctx.x).all().find((w) => w.title === 'No heat')!;
  assert.match(page('quinn', `/work/${heat.id}`), /name="minutes"/, 'finish form asks for the time');
});

test('finishing from the web records the minutes typed in', () => {
  const heat = work(ctx.x).all().find((w) => w.title === 'No heat')!;
  const o = post(as('quinn'), '/do/wo_finish', new URLSearchParams({ id: heat.id, back: `/work/${heat.id}`, resolution: 'Replaced the igniter.', minutes: '70' }).toString());
  assert.match(o.headers!.Location, /ok=/);
  assert.equal(work(ctx.x).get(heat.id)!.actualMinutes, 70);
});
