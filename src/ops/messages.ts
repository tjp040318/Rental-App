// Messages between the office and a household, kept next to everything else about them.
// Sending is simulated: a message is stored and shown in both apps, and would go out by
// the household's preferred channel (in-app, email or text) once a provider is connected.
import type { DatabaseSync } from 'node:sqlite';
import type { Ops } from './leasing.ts';
import { WorkflowError, unitInfo, money, balance, fmtDate } from './leasing.ts';
import type { Household } from './types.ts';

export type Channel = 'app' | 'email' | 'text';
export interface Message { id: number; householdId: string; at: string; from: 'staff' | 'renter'; author: string; channel: Channel; body: string; readAt?: string }

export class MessageStore {
  db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, household_id TEXT NOT NULL, at TEXT NOT NULL, sender TEXT NOT NULL,
      author TEXT NOT NULL, channel TEXT NOT NULL, body TEXT NOT NULL, read_at TEXT)`);
  }
  add(m: Omit<Message, 'id'>): number {
    return Number(this.db.prepare('INSERT INTO messages (household_id, at, sender, author, channel, body, read_at) VALUES (?,?,?,?,?,?,?)')
      .run(m.householdId, m.at, m.from, m.author, m.channel, m.body, m.readAt ?? null).lastInsertRowid);
  }
  private rows(sql: string, ...args: string[]): Message[] {
    return (this.db.prepare(sql).all(...args) as Record<string, never>[]).map((r) => ({
      id: r.id, householdId: r.household_id, at: r.at, from: r.sender, author: r.author, channel: r.channel, body: r.body, readAt: r.read_at ?? undefined,
    }));
  }
  thread(householdId: string): Message[] { return this.rows('SELECT * FROM messages WHERE household_id = ? ORDER BY at, id', householdId); }
  all(): Message[] { return this.rows('SELECT * FROM messages ORDER BY at, id'); }
  /** Marks what the other side sent as read, when one side opens the conversation. */
  markRead(householdId: string, reader: 'staff' | 'renter', at: string): void {
    this.db.prepare('UPDATE messages SET read_at = ? WHERE household_id = ? AND sender != ? AND read_at IS NULL').run(at, householdId, reader);
  }
}

const stores = new WeakMap<object, MessageStore>();
export function messages(x: Ops): MessageStore {
  let s = stores.get(x.store.db);
  if (!s) { s = new MessageStore(x.store.db); stores.set(x.store.db, s); }
  return s;
}

/** Unread messages from renters, per household. */
export function unreadFromRenters(x: Ops): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of messages(x).all()) if (m.from === 'renter' && !m.readAt) out.set(m.householdId, (out.get(m.householdId) ?? 0) + 1);
  return out;
}

export const CHANNEL_LABEL: Record<Channel, string> = { app: 'In the app', email: 'Email', text: 'Text' };

/** How a household hears from us: text if we have a phone, else email, else only in the app. */
export const preferredChannel = (h: Household): Channel => (h.phone ? 'text' : h.email ? 'email' : 'app');

export function sendMessage(x: Ops, h: Household, from: 'staff' | 'renter', author: string, body: string, channel?: Channel): Message {
  const text = body.trim();
  if (!text) throw new WorkflowError('Write a message first.');
  if (text.length > 2000) throw new WorkflowError('Keep it under 2,000 characters.');
  const m: Omit<Message, 'id'> = { householdId: h.id, at: x.now(), from, author, channel: from === 'renter' ? 'app' : channel ?? preferredChannel(h), body: text };
  const id = messages(x).add(m);
  // Writing back counts as reading what they sent.
  messages(x).markRead(h.id, from, x.now());
  return { id, ...m };
}

/** Ready-made messages. Each fills in the household's own details, so a bulk send still reads personal. */
export interface Template { key: string; label: string; fits: (x: Ops, h: Household) => boolean; body: (x: Ops, h: Household) => string }

const first = (h: Household) => h.name.split(' ')[0];

export const TEMPLATES: Template[] = [
  { key: 'rent_due', label: 'Rent reminder', fits: (x, h) => h.stage === 'resident' && balance(x, h).owedCents > 0,
    body: (x, h) => `Hi ${first(h)}, a friendly reminder that your balance is ${money(balance(x, h).owedCents)}. You can pay in the app in under a minute, and bank transfers are free. Reply here if anything is off.` },
  { key: 'autopay', label: 'Autopay nudge', fits: (_x, h) => h.stage === 'resident' && !h.autopay?.on,
    body: (_x, h) => `Hi ${first(h)}, you can turn on autopay in the app so rent pays itself on the 1st. Bank transfers are free and you get a reminder 3 days before.` },
  { key: 'sign', label: 'Lease signing reminder', fits: (_x, h) => h.stage === 'lease_sent',
    body: (_x, h) => `Hi ${first(h)}, your lease is ready to sign in the app. It takes about 5 minutes, and everything it costs is listed up front.` },
  { key: 'apply', label: 'Application link', fits: (_x, h) => ['toured', 'tour_booked', 'inquiry'].includes(h.stage),
    body: (x, h) => `Hi ${first(h)}, thanks for your interest in ${unitInfo(x, h.unitId)?.label ?? 'our homes'}. You can apply in the app in about 10 minutes and usually hear back the same day.` },
  { key: 'move_in', label: 'Move-in checklist', fits: (_x, h) => h.stage === 'moving_in',
    body: (_x, h) => `Hi ${first(h)}, you're almost home. Finish the steps left in the app before ${h.lease ? fmtDate(h.lease.startDate) : 'move-in'} and your keys will be ready.` },
  { key: 'general', label: 'Blank message', fits: () => true, body: (_x, h) => `Hi ${first(h)}, ` },
];

/** Fills {first} and {balance} in a message written for many people at once. */
export function personalize(x: Ops, h: Household, body: string): string {
  return body.replace(/\{first\}/g, first(h)).replace(/\{balance\}/g, money(balance(x, h).owedCents));
}

/** A few conversations, so the inbox has something real in it. */
export function seedMessages(x: Ops): void {
  const s = messages(x);
  if (s.all().length) return;
  const by = (n: string) => x.ops.all().find((h) => h.name === n || h.name.startsWith(n + ' and'));
  const put = (name: string, at: string, from: 'staff' | 'renter', author: string, body: string, read = true) => {
    const h = by(name);
    if (h) s.add({ householdId: h.id, at, from, author, channel: from === 'renter' ? 'app' : preferredChannel(h), body, readAt: read ? at : undefined });
  };
  put('Marcus Lee', '2026-12-14T08:40', 'renter', 'Marcus Lee', 'Quick question before Jess signs: is there a second parking spot we could rent?', true);
  put('Marcus Lee', '2026-12-14T09:05', 'staff', 'Kim Alvarez', 'Hi Marcus, yes. A second spot is $35 a month and we can add it to the lease before Jess signs.');
  put('Marcus Lee', '2026-12-16T07:58', 'renter', 'Marcus Lee', 'Great, please add it. Jess will sign tonight.', false);
  put('Dana Wright', '2026-12-16T08:20', 'renter', 'Dana Wright', 'Hi! Just checking on my application. I can send more pay stubs if that helps.', false);
  put('Sofia Ramirez', '2026-12-12T18:10', 'staff', 'Kim Alvarez', 'Hi Sofia, got your insurance, thanks. Two steps left before Sunday: electric and the room-by-room condition notes.');
  put('Sofia Ramirez', '2026-12-12T18:31', 'renter', 'Sofia Ramirez', 'Perfect, I will do the electric tomorrow.');
  put('Jordan Ellis', '2026-12-15T09:10', 'staff', 'Ray Ortiz', 'Hi Jordan, Tomas will come by tomorrow between 1 and 3 PM for the sink. Okay to go in if you\'re out?');
  put('Jordan Ellis', '2026-12-15T09:22', 'renter', 'Jordan Ellis', 'Yes that\'s fine. The cat will hide.');
}
