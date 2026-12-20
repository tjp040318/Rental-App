// Local store (SQLite, built into Node 22.5+). One generic table keeps every
// entity as JSON plus where it came from, so new systems need no schema change.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import type { CanonicalRecord, EntityType } from './model.ts';
import type { WriteRequest, WriteResult } from './connector.ts';

export type UpsertOutcome = 'created' | 'updated' | 'unchanged';

export interface OutboxItem {
  id: number;
  connectorId: string;
  request: WriteRequest;
  status: 'pending' | 'done' | 'failed' | 'kept';
  result?: WriteResult;
}

export class Store {
  db: DatabaseSync;

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY,
        entity TEXT NOT NULL,
        connector_id TEXT NOT NULL,
        system TEXT NOT NULL,
        external_id TEXT NOT NULL,
        data TEXT NOT NULL,
        hash TEXT NOT NULL,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        last_changed_at TEXT NOT NULL,
        last_run_id INTEGER,
        removed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS records_entity ON records(entity, connector_id);
      CREATE TABLE IF NOT EXISTS sync_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        connector_id TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL,
        summary TEXT
      );
      CREATE TABLE IF NOT EXISTS sync_errors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        entity TEXT,
        external_id TEXT,
        message TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        connector_id TEXT NOT NULL,
        request TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        result TEXT,
        created_at TEXT NOT NULL,
        done_at TEXT
      );
    `);
  }

  upsert(r: CanonicalRecord, runId: number, now: string): UpsertOutcome {
    const data = JSON.stringify(r);
    const hash = createHash('sha256').update(data).digest('hex');
    const existing = this.db.prepare('SELECT hash FROM records WHERE id = ?').get(r.id) as { hash: string } | undefined;
    if (!existing) {
      this.db.prepare(`INSERT INTO records (id, entity, connector_id, system, external_id, data, hash,
        first_seen_at, last_seen_at, last_changed_at, last_run_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(r.id, r.entity, r.source.connectorId, r.source.system, r.source.externalId, data, hash, now, now, now, runId);
      return 'created';
    }
    if (existing.hash === hash) {
      this.db.prepare('UPDATE records SET last_seen_at = ?, last_run_id = ?, removed_at = NULL WHERE id = ?').run(now, runId, r.id);
      return 'unchanged';
    }
    this.db.prepare(`UPDATE records SET data = ?, hash = ?, last_seen_at = ?, last_changed_at = ?,
      last_run_id = ?, removed_at = NULL WHERE id = ?`).run(data, hash, now, now, runId, r.id);
    return 'updated';
  }

  /** After a full pull, anything from this connector+entity not seen in this run is marked removed (kept, not deleted). */
  markUnseenRemoved(connectorId: string, entity: EntityType, runId: number, now: string): number {
    const res = this.db.prepare(`UPDATE records SET removed_at = ? WHERE connector_id = ? AND entity = ?
      AND removed_at IS NULL AND (last_run_id IS NULL OR last_run_id <> ?)`).run(now, connectorId, entity, runId);
    return Number(res.changes);
  }

  all<T extends CanonicalRecord>(entity: T['entity'], opts: { includeRemoved?: boolean } = {}): T[] {
    const rows = this.db.prepare(`SELECT data FROM records WHERE entity = ? ${opts.includeRemoved ? '' : 'AND removed_at IS NULL'} ORDER BY id`)
      .all(entity) as { data: string }[];
    return rows.map((row) => JSON.parse(row.data) as T);
  }

  get<T extends CanonicalRecord>(id: string): T | undefined {
    const row = this.db.prepare('SELECT data FROM records WHERE id = ?').get(id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as T) : undefined;
  }

  startRun(connectorId: string, now: string): number {
    const res = this.db.prepare("INSERT INTO sync_runs (connector_id, started_at, status) VALUES (?, ?, 'running')").run(connectorId, now);
    return Number(res.lastInsertRowid);
  }

  finishRun(runId: number, status: 'ok' | 'partial' | 'failed', summary: unknown, now: string): void {
    this.db.prepare('UPDATE sync_runs SET finished_at = ?, status = ?, summary = ? WHERE id = ?').run(now, status, JSON.stringify(summary), runId);
  }

  logError(runId: number, entity: string | null, externalId: string | null, message: string): void {
    this.db.prepare('INSERT INTO sync_errors (run_id, entity, external_id, message) VALUES (?,?,?,?)').run(runId, entity, externalId, message);
  }

  errors(runId: number): { entity: string; external_id: string; message: string }[] {
    return this.db.prepare('SELECT entity, external_id, message FROM sync_errors WHERE run_id = ?').all(runId) as never;
  }

  /**
   * Queues a change to go back to the system that owns the record. For a property that runs on
   * HaiRent (moved off its old system), nothing goes back: the change is logged as kept here.
   */
  enqueueWrite(connectorId: string, request: WriteRequest, now: string): number {
    if (this.ownsProperty(request)) {
      const res = this.db.prepare("INSERT INTO outbox (connector_id, request, status, result, created_at, done_at) VALUES (?, ?, 'kept', ?, ?, ?)")
        .run(connectorId, JSON.stringify(request), JSON.stringify({ ok: true, kept: true }), now, now);
      return Number(res.lastInsertRowid);
    }
    const res = this.db.prepare('INSERT INTO outbox (connector_id, request, created_at) VALUES (?, ?, ?)').run(connectorId, JSON.stringify(request), now);
    return Number(res.lastInsertRowid);
  }

  /** The property a write is about, from its target: the property itself, or its unit's or lease's. */
  private ownsProperty(req: WriteRequest): boolean {
    const exists = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'property_systems'").get();
    if (!exists) return false;
    const t = req.target ?? {};
    const of = (id?: string) => (id ? (this.get(id) as { propertyId?: string } | undefined)?.propertyId : undefined);
    const pid = t.propertyId ?? of(t.unitId) ?? of(t.leaseId);
    if (!pid) return false;
    const row = this.db.prepare('SELECT data FROM property_systems WHERE property_id = ?').get(pid) as { data: string } | undefined;
    return !!row && JSON.parse(row.data).mode === 'hairent';
  }

  pendingWrites(connectorId: string): OutboxItem[] {
    const rows = this.db.prepare("SELECT id, connector_id, request, status, result FROM outbox WHERE connector_id = ? AND status = 'pending' ORDER BY id")
      .all(connectorId) as { id: number; connector_id: string; request: string; status: OutboxItem['status']; result: string | null }[];
    return rows.map((r) => ({ id: r.id, connectorId: r.connector_id, request: JSON.parse(r.request), status: r.status, result: r.result ? JSON.parse(r.result) : undefined }));
  }

  completeWrite(id: number, result: WriteResult, now: string): void {
    this.db.prepare('UPDATE outbox SET status = ?, result = ?, done_at = ? WHERE id = ?').run(result.ok ? 'done' : 'failed', JSON.stringify(result), now, id);
  }

  close(): void { this.db.close(); }
}
