// The sample data is written as of one fixed day (DEMO_TODAY). So a demo given months later
// doesn't read as stale, the web app moves every sample date forward by whole months when it
// seeds: the 16th stays the 16th, rent stays due on the 1st, and every "overdue" and "in 3 days"
// stays true. Tests keep the fixed day.
import type { DatabaseSync } from 'node:sqlite';

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-12
/** Year, month (1-12) and day moved by whole months; a day past the month's end becomes its last day. */
export function addMonths(y: number, m: number, d: number, months: number): [number, number, number] {
  const t = y * 12 + (m - 1) + months;
  const ny = Math.floor(t / 12), nm = (t % 12) + 1;
  return [ny, nm, Math.min(d, lastDay(ny, nm))];
}
export const shiftIso = (iso: string, months: number): string => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const [ny, nm, nd] = addMonths(y, m, d, months);
  return `${ny}-${pad(nm)}-${pad(nd)}${iso.slice(10)}`;
};
const weekday = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();

/** How many whole months to move the sample so its "today" lands on or just before the real date. */
export function monthsToShift(sampleToday: string, realToday: string): number {
  const [sy, sm, sd] = sampleToday.split('-').map(Number);
  const [ry, rm, rd] = realToday.split('-').map(Number);
  return Math.max(0, (ry * 12 + rm) - (sy * 12 + sm) - (rd < sd ? 1 : 0));
}

/**
 * Moves every date in a piece of stored text: ISO dates (2026-12-16, with or without a time),
 * US dates (12/14/2026), and the dates the app writes for people ("Dec 11, 2026", "Fri, Dec 11",
 * "December 16"). A weekday in front of a date is worked out again for the new date.
 * Dates written without a year are read as the sample's: July to December 2026, January to June 2027.
 */
export function shiftText(s: string, months: number): string {
  if (!months || !s) return s;
  const yearOf = (m: number) => (m >= 7 ? 2026 : 2027);
  let out = s.replace(/\b(20\d\d)-(\d\d)-(\d\d)/g, (all, y, m, d) => {
    const [ny, nm, nd] = addMonths(Number(y), Number(m), Number(d), months);
    return `${ny}-${pad(nm)}-${pad(nd)}`;
  });
  out = out.replace(/\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b/g, (all, m, d, y) => {
    const [ny, nm, nd] = addMonths(Number(y), Number(m), Number(d), months);
    return `${pad(nm)}/${pad(nd)}/${ny}`;
  });
  const names = `${LONG.join('|')}|${SHORT.join('|')}`;
  const re = new RegExp(`\\b(?:(${DAYS_LONG.join('|')}|${DAYS.join('|')}),? )?(${names}) (\\d{1,2})\\b(?:, (20\\d\\d))?`, 'g');
  out = out.replace(re, (all, wd: string | undefined, mon: string, day: string, yr: string | undefined) => {
    const long = LONG.includes(mon);
    const m = (long ? LONG : SHORT).indexOf(mon) + 1;
    const d = Number(day);
    if (d < 1 || d > 31) return all;
    const [ny, nm, nd] = addMonths(yr ? Number(yr) : yearOf(m), m, d, months);
    const w = wd ? `${(wd.length > 3 ? DAYS_LONG : DAYS)[weekday(ny, nm, nd)]}${all.slice(wd.length).startsWith(',') ? ',' : ''} ` : '';
    return `${w}${(long ? LONG : SHORT)[nm - 1]} ${nd}${yr ? `, ${ny}` : ''}`;
  });
  // A month and year alone ("December 2026", "Nov 2026"), as on a statement.
  out = out.replace(new RegExp(`\\b(${names}) (20\\d\\d)\\b`, 'g'), (all, mon: string, yr: string) => {
    const long = LONG.includes(mon);
    const [ny, nm] = addMonths(Number(yr), (long ? LONG : SHORT).indexOf(mon) + 1, 1, months);
    return `${(long ? LONG : SHORT)[nm - 1]} ${ny}`;
  });
  return out;
}

/** Sync bookkeeping uses the real clock, not the sample's, so it stays as it is. */
const KEEP_COLUMNS: Record<string, string[]> = { records: ['first_seen_at', 'last_seen_at', 'last_changed_at', 'removed_at', 'hash'] };

/** Moves every date in every text column of every table, except sign-in, sessions and sync bookkeeping. */
export function shiftDatabase(db: DatabaseSync, months: number, skip = ['accounts', 'sessions', 'demo_meta', 'sqlite_sequence', 'sync_runs', 'sync_errors']): number {
  if (!months) return 0;
  let changed = 0;
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name).filter((t) => !skip.includes(t));
  for (const t of tables) {
    const cols = (db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string; type: string; pk: number }[]).filter((c) => /TEXT/i.test(c.type) && !(KEEP_COLUMNS[t] ?? []).includes(c.name));
    if (!cols.length) continue;
    const rows = db.prepare(`SELECT rowid AS _r, ${cols.map((c) => `"${c.name}"`).join(', ')} FROM "${t}"`).all() as Record<string, unknown>[];
    for (const r of rows) {
      const sets: string[] = []; const vals: (string | number)[] = [];
      for (const c of cols) {
        const v = r[c.name];
        if (typeof v !== 'string') continue;
        const n = shiftText(v, months);
        if (n !== v) { sets.push(`"${c.name}" = ?`); vals.push(n); }
      }
      if (!sets.length) continue;
      db.prepare(`UPDATE "${t}" SET ${sets.join(', ')} WHERE rowid = ?`).run(...vals, r._r as number);
      changed++;
    }
  }
  return changed;
}
