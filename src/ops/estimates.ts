// How long a repair will take, and who should do it. Three layers, each optional:
//   1. Built-in rules: what kind of job this reads like, from the words used.
//   2. Your own history: every finished job records how long it really took, and
//      the next estimate for that kind of job moves toward what actually happens.
//   3. AI (when a key is set): reads the description and photos for detail the
//      rules miss. Its past misses are measured too, and its answer is corrected
//      by how far off it has been on your jobs.
// Layers 1 and 2 work with no outside service at all.
import type { DatabaseSync } from 'node:sqlite';
import type { WoCategory } from './maintenance.ts';

export type Confidence = 'low' | 'medium' | 'high';

export interface Estimate {
  minutes: number;
  low: number;
  high: number;
  who: 'tech' | 'vendor';
  parts: string[];
  /** The kind of job, e.g. "toilet_running". History is pooled by this. */
  key: string;
  label: string;
  /** Finished jobs of this kind the estimate learned from. */
  basedOn: number;
  confidence: Confidence;
  source: 'rules' | 'history' | 'ai';
  ruleMinutes: number;
  aiMinutes?: number;
  aiNote?: string;
  /** Actual ÷ AI guess on your past jobs, when there are enough to tell. */
  aiFactor?: number;
  /** Why the AI wasn't used, when it was tried. */
  aiSkipped?: string;
  at: string;
}

interface Rule { key: string; label: string; re?: RegExp; cat?: WoCategory; minutes: number; low: number; high: number; who: 'tech' | 'vendor'; parts: string[] }

/** Starting points. Rough industry norms for an in-house tech; your own history replaces them quickly. */
const RULES: Rule[] = [
  { key: 'make_ready', label: 'Make-ready turn', cat: 'make_ready', minutes: 480, low: 360, high: 720, who: 'tech', parts: ['paint', 'filters', 'smoke detector batteries'] },
  { key: 'smoke_detector', label: 'Smoke detector', re: /smoke (detector|alarm)|chirp/i, minutes: 15, low: 10, high: 30, who: 'tech', parts: ['9V battery', 'detector'] },
  { key: 'water_heater', label: 'Water heater', re: /water heater|no hot water|lukewarm|hot water/i, minutes: 150, low: 90, high: 240, who: 'vendor', parts: ['heating element', 'thermostat'] },
  { key: 'toilet_running', label: 'Running toilet', re: /toilet.{0,40}(run|refill|keeps)|running toilet/i, minutes: 45, low: 30, high: 75, who: 'tech', parts: ['flapper', 'fill valve'] },
  { key: 'toilet_clog', label: 'Clogged toilet', re: /toilet.{0,40}(clog|overflow|back(ed)? up)/i, minutes: 40, low: 20, high: 90, who: 'tech', parts: [] },
  { key: 'disposal', label: 'Garbage disposal', re: /disposal/i, minutes: 30, low: 15, high: 60, who: 'tech', parts: [] },
  { key: 'dishwasher', label: 'Dishwasher', re: /dishwasher/i, minutes: 60, low: 30, high: 120, who: 'tech', parts: ['drain hose', 'filter'] },
  { key: 'fridge', label: 'Fridge or freezer', re: /fridge|refrigerator|freezer/i, minutes: 75, low: 45, high: 150, who: 'tech', parts: [] },
  { key: 'sink_leak', label: 'Sink or faucet leak', re: /(sink|faucet|vanity).{0,40}(leak|drip)|(leak|drip).{0,40}(sink|faucet|vanity)/i, minutes: 60, low: 30, high: 120, who: 'tech', parts: ['supply line', 'P-trap washer'] },
  { key: 'slow_drain', label: 'Slow or clogged drain', re: /(drain|tub|shower).{0,30}(slow|clog)/i, minutes: 45, low: 20, high: 90, who: 'tech', parts: [] },
  { key: 'no_heat', label: 'No heat (furnace)', re: /no heat|igniter|furnace|heat (is )?(out|not working)/i, minutes: 75, low: 45, high: 150, who: 'tech', parts: ['igniter', 'flame sensor'] },
  { key: 'hvac_vendor', label: 'Heat pump or AC', re: /heat pump|air condition|\bac\b|a\/c/i, minutes: 120, low: 60, high: 240, who: 'vendor', parts: [] },
  { key: 'bath_fan', label: 'Bath or exhaust fan', re: /(bath(room)?|exhaust) fan|fan.{0,30}(grind|noise|loud)/i, minutes: 60, low: 40, high: 120, who: 'tech', parts: ['fan motor'] },
  { key: 'electrical_small', label: 'Outlet, switch or light', re: /outlet|switch|breaker|light fixture|no power/i, minutes: 45, low: 20, high: 90, who: 'tech', parts: [] },
  { key: 'lock', label: 'Lock or door', re: /\block|deadbolt|door (won|will not|doesn)|\bkeys?\b/i, minutes: 40, low: 20, high: 75, who: 'tech', parts: ['lock cylinder'] },
  { key: 'window_blind', label: 'Window or blinds', re: /window|blind/i, minutes: 45, low: 20, high: 90, who: 'tech', parts: [] },
];
const BY_CATEGORY: Record<WoCategory, Omit<Rule, 'key' | 'label'>> = {
  plumbing: { minutes: 60, low: 30, high: 120, who: 'tech', parts: [] },
  electrical: { minutes: 45, low: 20, high: 90, who: 'tech', parts: [] },
  heating_cooling: { minutes: 90, low: 45, high: 180, who: 'tech', parts: [] },
  appliance: { minutes: 60, low: 30, high: 120, who: 'tech', parts: [] },
  doors_locks: { minutes: 40, low: 20, high: 75, who: 'tech', parts: [] },
  pests: { minutes: 60, low: 30, high: 90, who: 'vendor', parts: [] },
  make_ready: { minutes: 480, low: 360, high: 720, who: 'tech', parts: [] },
  other: { minutes: 60, low: 30, high: 120, who: 'tech', parts: [] },
};
const CAT_LABEL: Record<WoCategory, string> = { plumbing: 'Plumbing', electrical: 'Electrical', heating_cooling: 'Heating or air', appliance: 'Appliance', doors_locks: 'Doors and locks', pests: 'Pests', make_ready: 'Make-ready', other: 'Other repair' };

/** How strongly the starting rule counts, in "jobs". After about this many real jobs, history outweighs it. */
const PRIOR_WEIGHT = 3;

export function matchRule(category: WoCategory, text: string): Rule {
  const byCat = RULES.find((r) => r.cat && r.cat === category);
  if (byCat) return byCat;
  const hit = RULES.find((r) => r.re?.test(text));
  if (hit) return hit;
  return { key: `cat_${category}`, label: CAT_LABEL[category] ?? 'Repair', ...BY_CATEGORY[category] ?? BY_CATEGORY.other };
}

export const KEY_LABELS = (): Record<string, string> => Object.fromEntries([...RULES.map((r) => [r.key, r.label]), ...Object.entries(CAT_LABEL).map(([k, v]) => [`cat_${k}`, v])]);

// ── History ────────────────────────────────────────────────────────────────

export interface JobTime { woId: string; category: string; key: string; ruleMin: number; aiMin?: number; estMin: number; actualMin: number; at: string; sample: boolean }

export class JobTimes {
  db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS job_times (wo_id TEXT PRIMARY KEY, category TEXT NOT NULL, key TEXT NOT NULL, rule_min INTEGER NOT NULL, ai_min INTEGER, est_min INTEGER NOT NULL, actual_min INTEGER NOT NULL, at TEXT NOT NULL, sample INTEGER NOT NULL DEFAULT 0)');
  }
  record(j: JobTime): void {
    this.db.prepare('INSERT INTO job_times (wo_id, category, key, rule_min, ai_min, est_min, actual_min, at, sample) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(wo_id) DO UPDATE SET actual_min = excluded.actual_min, est_min = excluded.est_min, ai_min = excluded.ai_min, at = excluded.at')
      .run(j.woId, j.category, j.key, j.ruleMin, j.aiMin ?? null, j.estMin, j.actualMin, j.at, j.sample ? 1 : 0);
  }
  forKey(key: string): JobTime[] { return this.rows('WHERE key = ?', key); }
  all(): JobTime[] { return this.rows(''); }
  count(): number { return (this.db.prepare('SELECT COUNT(*) AS n FROM job_times').get() as { n: number }).n; }
  private rows(where: string, ...args: string[]): JobTime[] {
    return (this.db.prepare(`SELECT * FROM job_times ${where} ORDER BY at`).all(...args) as Record<string, never>[]).map((r) => ({
      woId: r.wo_id, category: r.category, key: r.key, ruleMin: r.rule_min, aiMin: r.ai_min ?? undefined, estMin: r.est_min, actualMin: r.actual_min, at: r.at, sample: r.sample === 1,
    }));
  }
}
const cache = new WeakMap<object, JobTimes>();
export function jobTimes(db: DatabaseSync): JobTimes {
  let t = cache.get(db);
  if (!t) { t = new JobTimes(db); cache.set(db, t); }
  return t;
}

const round5 = (n: number) => Math.max(5, Math.round(n / 5) * 5);
function quantile(sorted: number[], q: number): number {
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}
const median = (xs: number[]) => quantile([...xs].sort((a, b) => a - b), 0.5);

/** Rules, pulled toward what this kind of job has really taken here. */
export function estimate(db: DatabaseSync, category: WoCategory, text: string, at: string): Estimate {
  const rule = matchRule(category, text);
  const past = jobTimes(db).forKey(rule.key).map((j) => j.actualMin).sort((a, b) => a - b);
  const n = past.length;
  const k = PRIOR_WEIGHT;
  const blend = (prior: number, observed: number) => (k * prior + n * observed) / (k + n);
  const mean = n ? past.reduce((s, v) => s + v, 0) / n : rule.minutes;
  const minutes = round5(blend(rule.minutes, mean));
  const low = n >= 3 ? round5(blend(rule.low, quantile(past, 0.2))) : rule.low;
  const high = n >= 3 ? round5(blend(rule.high, quantile(past, 0.8))) : rule.high;
  return {
    minutes, low: Math.min(low, minutes), high: Math.max(high, minutes), who: rule.who, parts: rule.parts, key: rule.key, label: rule.label,
    basedOn: n, confidence: n >= 8 ? 'high' : n >= 3 ? 'medium' : 'low', source: n ? 'history' : 'rules', ruleMinutes: rule.minutes, at,
  };
}

/** How far off the AI has been on your finished jobs: actual ÷ AI guess. Needs 5 jobs before it's trusted. */
export function aiFactor(db: DatabaseSync): number | undefined {
  const ratios = jobTimes(db).all().filter((j) => j.aiMin && j.aiMin > 0).map((j) => j.actualMin / j.aiMin!);
  if (ratios.length < 5) return undefined;
  return Math.min(3, Math.max(0.33, median(ratios)));
}

export interface AiReading { minutes: number; low: number; high: number; who: 'tech' | 'vendor'; parts: string[]; note: string }

/** Fold an AI reading into the history-based estimate. */
export function withAi(db: DatabaseSync, base: Estimate, ai: AiReading, at: string): Estimate {
  const f = aiFactor(db) ?? 1;
  const aiMin = ai.minutes * f;
  // With solid history for this kind of job, split the difference; otherwise lean on the AI.
  const w = base.basedOn >= 3 ? 0.5 : 0.8;
  const minutes = round5(w * aiMin + (1 - w) * base.minutes);
  return {
    ...base, minutes, low: Math.min(round5(ai.low * f), minutes), high: Math.max(round5(ai.high * f), minutes),
    who: ai.who, parts: ai.parts.length ? ai.parts.slice(0, 5) : base.parts, source: 'ai', aiMinutes: Math.round(ai.minutes), aiNote: ai.note.slice(0, 300),
    aiFactor: f === 1 ? undefined : Math.round(f * 100) / 100, aiSkipped: undefined, at,
  };
}

export const AI_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['minutes', 'low', 'high', 'who', 'parts', 'note'],
  properties: {
    minutes: { type: 'integer', description: 'Most likely hands-on minutes for one visit' },
    low: { type: 'integer' },
    high: { type: 'integer' },
    who: { type: 'string', enum: ['tech', 'vendor'], description: 'tech = in-house maintenance technician; vendor = licensed outside trade' },
    parts: { type: 'array', items: { type: 'string' }, description: 'Parts likely needed, short names' },
    note: { type: 'string', description: 'One sentence for the maintenance supervisor: what the text or photos suggest' },
  },
} as const;

export function parseAi(json: unknown): AiReading | undefined {
  const j = json as Partial<AiReading> | undefined;
  if (!j || typeof j.minutes !== 'number' || !(j.minutes > 0) || j.minutes > 24 * 60) return undefined;
  const low = typeof j.low === 'number' && j.low > 0 ? j.low : j.minutes * 0.6;
  const high = typeof j.high === 'number' && j.high >= j.minutes ? j.high : j.minutes * 1.6;
  return {
    minutes: j.minutes, low: Math.min(low, j.minutes), high, who: j.who === 'vendor' ? 'vendor' : 'tech',
    parts: Array.isArray(j.parts) ? j.parts.filter((p): p is string => typeof p === 'string').map((p) => p.slice(0, 40)) : [], note: typeof j.note === 'string' ? j.note : '',
  };
}

// ── How good the estimates are ─────────────────────────────────────────────

export interface Accuracy { jobs: number; within25: number; medianOffPct: number; real: number }
export function accuracy(db: DatabaseSync, last = 30): Accuracy {
  const rows = jobTimes(db).all().slice(-last);
  if (!rows.length) return { jobs: 0, within25: 0, medianOffPct: 0, real: 0 };
  const off = rows.map((r) => Math.abs(r.actualMin - r.estMin) / Math.max(1, r.actualMin));
  return { jobs: rows.length, within25: off.filter((o) => o <= 0.25).length, medianOffPct: Math.round(median(off) * 100), real: rows.filter((r) => !r.sample).length };
}

export function fmtMinutes(m: number): string {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} hr ${r} min` : `${h} hr`;
}
export const shortMinutes = (m: number) => m < 60 ? `${m}m` : `${Math.round(m / 30) / 2}h`.replace('.0h', 'h');

/** Minutes between two "YYYY-MM-DDTHH:MM" times. */
export const minutesBetween = (a: string, b: string) => Math.max(0, Math.round((Date.parse(`${b}:00Z`) - Date.parse(`${a}:00Z`)) / 60000));

// ── Sample history so the demo has something to learn from ────────────────

/** About 40 finished jobs from the fall, marked as sample history. Real jobs add to it as they finish. */
export function seedJobHistory(db: DatabaseSync): void {
  const t = jobTimes(db);
  if (t.count()) return;
  let s = 7;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  // [key, category, jobs, typical real minutes, spread]. Sink leaks run long here; disposals run short.
  const plan: [string, WoCategory, number, number, number][] = [
    ['toilet_running', 'plumbing', 7, 40, 15], ['sink_leak', 'plumbing', 6, 85, 25], ['disposal', 'appliance', 4, 22, 8],
    ['dishwasher', 'appliance', 4, 70, 20], ['smoke_detector', 'electrical', 6, 15, 5], ['no_heat', 'heating_cooling', 4, 80, 25],
    ['water_heater', 'plumbing', 3, 175, 40], ['bath_fan', 'electrical', 3, 65, 15], ['lock', 'doors_locks', 3, 35, 10],
  ];
  let day = 0;
  for (const [key, category, jobs, typical, spread] of plan) {
    const rule = RULES.find((r) => r.key === key)!;
    for (let i = 0; i < jobs; i++) {
      day = (day + 3) % 70;
      const date = new Date(Date.UTC(2026, 8, 20 + day)).toISOString().slice(0, 10);
      const actual = round5(typical + (rnd() * 2 - 1) * spread);
      t.record({ woId: `sample-${key}-${i + 1}`, category, key, ruleMin: rule.minutes, estMin: rule.minutes, actualMin: actual, at: `${date}T12:00`, sample: true });
    }
  }
}
