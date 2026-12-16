// Storage for the workflows, next to the synced data in the same SQLite file.
import type { DatabaseSync } from 'node:sqlite';
import type { Household, Charge, Payment, Event } from './types.ts';

export class OpsStore {
  db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS households (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, household_id TEXT NOT NULL, at TEXT NOT NULL, who TEXT NOT NULL, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS charges (id INTEGER PRIMARY KEY AUTOINCREMENT, household_id TEXT NOT NULL, date TEXT NOT NULL, amount_cents INTEGER NOT NULL, description TEXT NOT NULL, kind TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY AUTOINCREMENT, household_id TEXT NOT NULL, at TEXT NOT NULL, amount_cents INTEGER NOT NULL, fee_cents INTEGER NOT NULL, method TEXT NOT NULL, status TEXT NOT NULL, write_back_id INTEGER, by TEXT, note TEXT);
    `);
  }

  nextId(): string {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM households').get() as { n: number };
    return `h${row.n}`;
  }

  save(h: Household): void {
    const seq = Number(h.id.replace(/^h/, '')) || 0;
    this.db.prepare('INSERT INTO households (id, seq, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(h.id, seq, JSON.stringify(h));
  }
  get(id: string): Household | undefined {
    const row = this.db.prepare('SELECT data FROM households WHERE id = ?').get(id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : undefined;
  }
  all(): Household[] {
    return (this.db.prepare('SELECT data FROM households ORDER BY seq').all() as { data: string }[]).map((r) => JSON.parse(r.data));
  }

  log(householdId: string, at: string, who: Event['who'], text: string): void {
    this.db.prepare('INSERT INTO events (household_id, at, who, text) VALUES (?,?,?,?)').run(householdId, at, who, text);
  }
  events(householdId: string): Event[] {
    return (this.db.prepare('SELECT id, household_id, at, who, text FROM events WHERE household_id = ? ORDER BY at, id').all(householdId) as Record<string, never>[])
      .map((r) => ({ id: r.id, householdId: r.household_id, at: r.at, who: r.who, text: r.text }));
  }

  addCharge(c: Omit<Charge, 'id'>): number {
    return Number(this.db.prepare('INSERT INTO charges (household_id, date, amount_cents, description, kind) VALUES (?,?,?,?,?)').run(c.householdId, c.date, c.amountCents, c.description, c.kind).lastInsertRowid);
  }
  charges(householdId: string): Charge[] {
    return (this.db.prepare('SELECT * FROM charges WHERE household_id = ? ORDER BY date, id').all(householdId) as Record<string, never>[])
      .map((r) => ({ id: r.id, householdId: r.household_id, date: r.date, amountCents: r.amount_cents, description: r.description, kind: r.kind }));
  }

  addPayment(p: Omit<Payment, 'id'>): number {
    return Number(this.db.prepare('INSERT INTO payments (household_id, at, amount_cents, fee_cents, method, status, write_back_id, by, note) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(p.householdId, p.at, p.amountCents, p.feeCents, p.method, p.status, p.writeBackId ?? null, p.by ?? null, p.note ?? null).lastInsertRowid);
  }
  payments(householdId?: string): Payment[] {
    const rows = (householdId
      ? this.db.prepare('SELECT * FROM payments WHERE household_id = ? ORDER BY at, id').all(householdId)
      : this.db.prepare('SELECT * FROM payments ORDER BY at, id').all()) as Record<string, never>[];
    return rows.map((r) => ({ id: r.id, householdId: r.household_id, at: r.at, amountCents: r.amount_cents, feeCents: r.fee_cents, method: r.method, status: r.status, writeBackId: r.write_back_id ?? undefined, by: r.by ?? undefined, note: r.note ?? undefined }));
  }
}
