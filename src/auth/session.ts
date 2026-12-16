// Sign-in: accounts, passwords and sessions.
//
// Passwords are stored only as scrypt hashes with a salt per account. A session is a long random
// token kept in an HttpOnly cookie; the database keeps only a hash of it, so a copied database
// can't be used to sign in. Sessions end after 12 hours or on sign-out.
//
// Two kinds of account:
//   staff     signs in as one of the people in roles.ts and gets exactly that person's role
//   resident  signs in to one household and sees only that household's pages
import type { DatabaseSync } from 'node:sqlite';
import { scryptSync, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { findUser, USERS, role } from './roles.ts';
import type { User } from './roles.ts';

export type AccountKind = 'staff' | 'resident';
export interface Account { email: string; kind: AccountKind; subject: string; name: string }
export interface Session { kind: AccountKind; subject: string; email: string; expiresAt: number }

export const SESSION_COOKIE = 'hairent_session';
export const SESSION_HOURS = 12;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

/** scrypt$N$r$p$salt$hash, so the cost can be raised later without breaking old hashes. */
export function hashPassword(password: string, salt = randomBytes(16)): string {
  const key = scryptSync(password.normalize('NFKC'), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = scryptSync(password.normalize('NFKC'), Buffer.from(salt, 'base64'), want.length, { N: Number(n), r: Number(r), p: Number(p) });
  return got.length === want.length && timingSafeEqual(got, want);
}

// Checked against when the email is unknown, so a wrong email takes as long as a wrong password.
let decoy: string | undefined;
const decoyHash = () => (decoy ??= hashPassword(randomBytes(12).toString('hex')));

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const normEmail = (e: string) => e.trim().toLowerCase();

export class Auth {
  db: DatabaseSync;
  private failures = new Map<string, { count: number; first: number }>();
  /** Five wrong tries per email and address in 15 minutes, then a wait. */
  limit = { tries: 5, windowMs: 15 * 60_000 };
  now: () => number = Date.now;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS accounts (email TEXT PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, name TEXT NOT NULL, password_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, email TEXT NOT NULL, expires_at INTEGER NOT NULL)`);
  }

  addAccount(a: Account, password: string): void {
    if (a.kind === 'staff' && !findUser(a.subject)) throw new Error(`No staff member called ${a.subject}`);
    if (password.length < 4) throw new Error('Password too short');
    this.db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?) ON CONFLICT(email) DO UPDATE SET kind=excluded.kind, subject=excluded.subject, name=excluded.name, password_hash=excluded.password_hash')
      .run(normEmail(a.email), a.kind, a.subject, a.name, hashPassword(password));
  }

  accounts(): Account[] {
    return (this.db.prepare('SELECT email, kind, subject, name FROM accounts ORDER BY kind, name').all() as unknown as Account[]);
  }

  /** Signs in. Returns the new session token, or a reason it failed. `who` is the caller's address, for the try limit. */
  signIn(email: string, password: string, who = ''): { token: string; session: Session } | { error: 'wrong' | 'locked' } {
    const key = `${normEmail(email)}|${who}`;
    const f = this.failures.get(key);
    const t = this.now();
    if (f && t - f.first < this.limit.windowMs && f.count >= this.limit.tries) return { error: 'locked' };
    const row = this.db.prepare('SELECT * FROM accounts WHERE email = ?').get(normEmail(email)) as { email: string; kind: AccountKind; subject: string; password_hash: string } | undefined;
    const ok = verifyPassword(password, row?.password_hash ?? decoyHash()) && !!row;
    if (!ok) {
      const fresh = !f || t - f.first >= this.limit.windowMs;
      this.failures.set(key, fresh ? { count: 1, first: t } : { count: f.count + 1, first: f.first });
      return { error: 'wrong' };
    }
    this.failures.delete(key);
    const token = randomBytes(32).toString('base64url');
    const session: Session = { kind: row.kind, subject: row.subject, email: row.email, expiresAt: t + SESSION_HOURS * 3600_000 };
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(t);
    this.db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?)').run(tokenHash(token), session.kind, session.subject, session.email, session.expiresAt);
    return { token, session };
  }

  session(token: string | undefined): Session | undefined {
    if (!token || token.length > 100) return undefined;
    const r = this.db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash(token)) as { kind: AccountKind; subject: string; email: string; expires_at: number } | undefined;
    if (!r) return undefined;
    if (r.expires_at <= this.now()) { this.signOut(token); return undefined; }
    return { kind: r.kind, subject: r.subject, email: r.email, expiresAt: r.expires_at };
  }

  signOut(token: string | undefined): void {
    if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
  }
}

/** The staff person a session belongs to, if it's a staff session. */
export const sessionUser = (s: Session | undefined): User | undefined => (s?.kind === 'staff' ? findUser(s.subject) : undefined);

/** Sample sign-ins for the demo: every staff member, and every household that has an email. */
export function seedDemoAccounts(auth: Auth, households: { id: string; name: string; email?: string }[], password: string): void {
  for (const u of USERS) auth.addAccount({ email: demoStaffEmail(u), kind: 'staff', subject: u.id, name: `${u.name}, ${role(u.role).label.toLowerCase()}` }, password);
  for (const h of households) if (h.email) auth.addAccount({ email: h.email, kind: 'resident', subject: h.id, name: h.name }, password);
}
export const demoStaffEmail = (u: User) => `${u.id}@hairent.example`;

/** Reads one cookie from a Cookie header. */
export function cookie(header: string | undefined, name: string): string | undefined {
  const part = (header ?? '').split(/;\s*/).find((p) => p.startsWith(name + '='));
  return part ? decodeURIComponent(part.slice(name.length + 1)) : undefined;
}
