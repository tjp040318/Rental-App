// Messages: one inbox for every conversation with renters and residents, and the
// renter's side of the same conversation. A message sent from a household's side
// panel, from this inbox, or in bulk all land in the same thread.
import type { WebContext } from './context.ts';
import { households } from './context.ts';
import { esc, avatar, chip, tabs, form, button, select, field } from './ui.ts';
import { unitInfo, fmtDate, fmtWhen } from '../ops/leasing.ts';
import type { Household } from '../ops/types.ts';
import { messages, unreadFromRenters } from '../ops/messages.ts';
import { bubbles, composer, openHref, STAGE_CHIP } from './panel.ts';

const shortWhen = (at: string, today: string) => at.slice(0, 10) === today ? (fmtWhen(at).split(' at ')[1] ?? '') : fmtDate(at.slice(0, 10)).replace(/, \d{4}$/, '');

export function inboxPage(c: WebContext, url: URL): { body: string; tabs: string; unread: number } {
  const { x } = c;
  const hs = households(c);
  const byId = new Map(hs.map((h) => [h.id, h]));
  const all = messages(x).all().filter((m) => byId.has(m.householdId));
  const last = new Map<string, typeof all[number]>();
  for (const m of all) last.set(m.householdId, m);
  const unread = unreadFromRenters(x);
  const f = url.searchParams.get('f') === 'unread' ? 'unread' : 'all';
  const openId = url.searchParams.get('open') ?? '';
  const open = byId.get(openId);
  if (open) messages(x).markRead(open.id, 'staff', x.now());
  const convos = [...last.values()].sort((a, b) => b.at.localeCompare(a.at)).filter((m) => f === 'all' || (unread.get(m.householdId) ?? 0) > 0 || m.householdId === openId);
  const base = f === 'unread' ? '/messages?f=unread' : '/messages';
  const totalUnread = [...unread.entries()].filter(([id]) => byId.has(id)).reduce((s, [, n]) => s + n, 0);

  const list = convos.length ? convos.map((m) => {
    const h = byId.get(m.householdId)!;
    const n = open?.id === h.id ? 0 : unread.get(h.id) ?? 0;
    return `<a class="convo${h.id === openId ? ' on' : ''}${n ? ' unread' : ''}" href="${esc(openHref(base, h.id))}">${avatar(h.name)}<div style="min-width:0"><div class="ctop"><span class="cname">${esc(h.name)}</span><span class="ctime">${esc(shortWhen(m.at, c.today))}</span></div>
      <div class="cprev">${m.from === 'staff' ? '<span class="dim">You: </span>' : ''}${esc(m.body)}</div></div>${n ? `<span class="cdot" aria-label="${n} unread">${n}</span>` : ''}</a>`;
  }).join('') : `<p class="empty">${f === 'unread' ? 'You\'re all caught up.' : 'No conversations yet.'}</p>`;

  const starters = hs.filter((h) => !['denied', 'lost'].includes(h.stage) && !last.has(h.id));
  const start = starters.length ? `<details class="newmsg"><summary>+ New conversation</summary>${form('start_convo', '', '/messages', `${field('Who', select('to', starters.map((h): [string, string] => [h.id, `${h.name} · ${STAGE_CHIP[h.stage][0]}`])))}<div class="btnrow">${button('Start', 'secondary')}</div>`)}</details>` : '';

  const pane = open ? `<div class="pane"><div class="phead">${avatar(open.name)}<div style="min-width:0"><div class="cname">${esc(open.name)}</div><div class="small muted">${chip(STAGE_CHIP[open.stage][0], STAGE_CHIP[open.stage][1])} ${esc(unitInfo(x, open.unitId)?.label ?? 'No home picked')}</div></div>
      <a class="btn ghost" href="${esc(fileHref(open))}">Open their file</a></div>
      <div class="pbody">${bubbles(messages(x).thread(open.id), 'staff')}</div>${composer(c, open, openHref(base, open.id))}</div>`
    : `<div class="pane empty-pane"><div><div class="bigico">✉</div><p class="muted">Pick a conversation on the left.</p><p class="small muted">Messages go out by text or email from one place, and replies land back here (simulated in this demo).</p></div></div>`;

  return {
    unread: totalUnread,
    tabs: tabs([{ label: 'All', href: '/messages', on: f === 'all', count: convos.length && f === 'all' ? convos.length : undefined }, { label: 'Unread', href: '/messages?f=unread', on: f === 'unread', count: totalUnread || undefined }]),
    body: `<div class="inbox"><div class="convos">${start}${list}</div>${pane}</div>`,
  };
}

const fileHref = (h: Household) => h.stage === 'moved_out' ? openHref('/moveouts', h.id, 'moveout') : h.stage === 'resident' || h.stage === 'moving_in' ? openHref('/residents', h.id, 'overview') : openHref('/leasing', h.id, 'overview');

/** The renter's side of the conversation. */
export function renterMessagesPage(c: WebContext, h: Household): string {
  messages(c.x).markRead(h.id, 'renter', c.x.now());
  return `<div class="hero slim"><div class="eyebrow">Messages</div><h1>The leasing office</h1><p>We usually answer within a few hours on weekdays.</p></div>
    <div class="card">${bubbles(messages(c.x).thread(h.id), 'renter')}${composer(c, h, `/renter/${h.id}/messages`, { asRenter: true })}</div>`;
}

/** Messages from the office the renter hasn't opened yet. */
export const unreadForRenter = (c: WebContext, h: Household) => messages(c.x).thread(h.id).filter((m) => m.from === 'staff' && !m.readAt).length;
