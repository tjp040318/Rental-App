// Messages: one inbox for every conversation with renters and residents, and the
// renter's side of the same conversation. A message sent from a household's side
// panel, from this inbox, or in bulk all land in the same thread.
import type { WebContext } from './context.ts';
import { households } from './context.ts';
import { esc, avatar, chip, tabs, form, button, select, field, icon } from './ui.ts';
import { unitInfo, fmtDate, fmtWhen, balance, money, nextStep } from '../ops/leasing.ts';
import { currentLease } from '../ops/renewals.ts';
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
  const fp = url.searchParams.get('f') ?? '';
  const f = (['unread', 'residents', 'applicants'] as const).find((k) => k === fp) ?? 'all';
  const group = (h: Household) => ['resident', 'moving_in', 'moved_out'].includes(h.stage) ? 'residents' : 'applicants';
  const openId = url.searchParams.get('open') ?? '';
  const open = byId.get(openId);
  if (open) messages(x).markRead(open.id, 'staff', x.now());
  const convos = [...last.values()].sort((a, b) => b.at.localeCompare(a.at)).filter((m) => m.householdId === openId || f === 'all' || (f === 'unread' ? (unread.get(m.householdId) ?? 0) > 0 : group(byId.get(m.householdId)!) === f));
  const base = f === 'all' ? '/messages' : `/messages?f=${f}`;
  const totalUnread = [...unread.entries()].filter(([id]) => byId.has(id)).reduce((s, [, n]) => s + n, 0);

  const list = convos.length ? convos.map((m) => {
    const h = byId.get(m.householdId)!;
    const n = open?.id === h.id ? 0 : unread.get(h.id) ?? 0;
    return `<a class="convo${h.id === openId ? ' on' : ''}${n ? ' unread' : ''}" href="${esc(openHref(base, h.id))}">${avatar(h.name)}<div style="min-width:0"><div class="ctop"><span class="cname">${esc(h.name)}</span><span class="ctime">${esc(shortWhen(m.at, c.today))}</span></div>
      <div class="cprev">${m.from === 'staff' ? '<span class="dim">You: </span>' : ''}${esc(m.body)}</div></div>${n ? `<span class="cdot" aria-label="${n} unread">${n}</span>` : ''}</a>`;
  }).join('') : `<p class="empty" style="margin:14px">${f === 'unread' ? 'You\'re all caught up.' : 'No conversations here yet.'}</p>`;

  const starters = hs.filter((h) => !['denied', 'lost'].includes(h.stage) && !last.has(h.id));
  const start = starters.length ? `<details class="newmsg"><summary>+ New conversation</summary>${form('start_convo', '', '/messages', `${field('Who', select('to', starters.map((h): [string, string] => [h.id, `${h.name} · ${STAGE_CHIP[h.stage][0]}`])))}<div class="btnrow">${button('Start', 'secondary')}</div>`)}</details>` : '';

  const pane = open ? `<div class="pane"><div class="phead">${avatar(open.name)}<div style="min-width:0;flex:1"><div class="cname">${esc(open.name)}</div><div class="small muted">${chip(STAGE_CHIP[open.stage][0], STAGE_CHIP[open.stage][1])} ${esc(unitInfo(x, open.unitId)?.label ?? 'No home picked')}</div></div>
      <a class="btn ghost" href="${esc(fileHref(open))}">Open their file</a></div>
      <div class="pbody">${bubbles(messages(x).thread(open.id), 'staff')}</div>${composer(c, open, openHref(base, open.id))}</div>${contextCard(c, open)}`
    : `<div class="pane empty-pane"><div><div class="bigico">${icon('messages', 24)}</div><h3 style="margin:0 0 4px">Pick a conversation</h3><p class="small muted" style="margin:0;max-width:320px">Texts, emails and app messages with every renter land in one place, and your replies go out the way they prefer (simulated in this demo).</p></div></div>`;

  return {
    unread: totalUnread,
    tabs: tabs([{ label: 'All', href: '/messages', on: f === 'all', count: f === 'all' && convos.length ? convos.length : undefined }, { label: 'Unread', href: '/messages?f=unread', on: f === 'unread', count: totalUnread || undefined },
      { label: 'Residents', href: '/messages?f=residents', on: f === 'residents' }, { label: 'Applicants', href: '/messages?f=applicants', on: f === 'applicants' }]),
    body: `<div class="inbox${open ? ' three' : ''}"><div class="convos">${start}${list}</div>${pane}</div>`,
  };
}

/** The third column: who this is, their home, what they owe and what happens next, so a reply needs no other screen. */
function contextCard(c: WebContext, h: Household): string {
  const info = unitInfo(c.x, h.unitId);
  const cur = currentLease(c.x, h);
  const b = ['resident', 'moving_in', 'moved_out'].includes(h.stage) ? balance(c.x, h) : undefined;
  const nx = nextStep(c.x, h);
  const row = (k: string, v: string) => v ? `<dt>${esc(k)}</dt><dd>${v}</dd>` : '';
  return `<aside class="ctx" aria-label="About ${esc(h.name)}"><div class="ctxhead">${avatar(h.name, 'lg')}<div class="cname">${esc(h.name)}</div><div class="small muted">${esc(STAGE_CHIP[h.stage][0])}</div></div>
    <dl class="facts" style="grid-template-columns:1fr">${row('Home', esc(info?.label.replace(', unit', ', Unit') ?? ''))}${row('Owes', b ? (b.owedCents ? `<strong>${esc(money(b.owedCents))}</strong>` : 'Nothing') : '')}${row('Lease', cur?.start ? esc(`${fmtDate(cur.start)}${cur.end ? ` to ${fmtDate(cur.end)}` : ''}`) : '')}${row('Reach them by', esc([h.phone ? 'Text' : '', h.email ? 'Email' : '', 'App'].filter(Boolean).join(', ')))}</dl>
    ${nx ? `<div class="ctxnext"><div class="eyebrow">Next step</div><div style="font-weight:600">${esc(nx.title)}</div><div class="small muted">${esc(nx.detail)}</div></div>` : ''}</aside>`;
}

const fileHref = (h: Household) => h.stage === 'moved_out' ? openHref('/moveouts', h.id, 'moveout') : h.stage === 'resident' || h.stage === 'moving_in' ? openHref('/residents', h.id, 'overview') : openHref('/leasing', h.id, 'overview');

/** The renter's side of the conversation. */
export function renterMessagesPage(c: WebContext, h: Household): string {
  messages(c.x).markRead(h.id, 'renter', c.x.now());
  return `<div class="card">${bubbles(messages(c.x).thread(h.id), 'renter')}${composer(c, h, `/renter/${h.id}/messages`, { asRenter: true })}</div>`;
}

/** Messages from the office the renter hasn't opened yet. */
export const unreadForRenter = (c: WebContext, h: Household) => messages(c.x).thread(h.id).filter((m) => m.from === 'staff' && !m.readAt).length;
