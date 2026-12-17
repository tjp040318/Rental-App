// The short brief at the top of Today. Written by rules from the data, not by an AI model,
// so it says so. It aims to read like a note from a colleague: the most urgent thing first,
// people by name, times in plain words, and wording that changes from day to day.
import type { WebContext } from './context.ts';
import { can, seesHousehold } from './context.ts';
import type { Todo } from '../ops/leasing.ts';
import type { Household } from '../ops/types.ts';
import { money } from '../ops/leasing.ts';
import { unreadFromRenters } from '../ops/messages.ts';
import { addDays } from '../ops/rules.ts';
import { esc } from './ui.ts';

export interface BriefRepair { woId: string; title: string; detail: string; tone: string }
export interface BriefInput { mine: Todo[]; tours: Household[]; moving: Household[]; owed: { h: Household; b: { owedCents: number } }[]; fees: unknown[]; repairs: BriefRepair[]; base: string; openHref: (base: string, id: string) => string }
interface Item { weight: number; lead: string; next: string; href: string; start: string }

const first = (name: string) => name.split(/\s+/)[0];
const list = (names: string[]) => names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const hash = (s: string) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
/** Picks one wording for the day, so it changes each morning but not on every page load. */
const pick = (today: string, key: string, options: string[]) => options[hash(today + key) % options.length];

const partOfDay = (hour: number) => hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
const clock = (hour: number, min = 0) => `${hour % 12 || 12}${min ? `:${String(min).padStart(2, '0')}` : ''} ${hour < 12 ? 'AM' : 'PM'}`;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 864e5);
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "since 9 this morning", "since yesterday afternoon", "for 3 days". */
export function since(at: string, now: string): string {
  const days = dayDiff(at, now);
  const hour = Number(at.slice(11, 13) || 9);
  if (days <= 0) return `since ${clock(hour)} this ${partOfDay(hour) === 'evening' ? 'evening' : partOfDay(hour)}`;
  if (days === 1) return `since yesterday ${partOfDay(hour)}`;
  return `for ${days} days`;
}

/** "today", "tomorrow", "on Friday", or "on Jan 4" for anything a week or more away. */
export function whenDay(date: string, today: string): string {
  const d = dayDiff(today, date);
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  if (d > 1 && d < 7) return `on ${WEEKDAY[new Date(`${date.slice(0, 10)}T12:00:00Z`).getUTCDay()]}`;
  return `on ${new Date(`${date.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
}

function items(c: WebContext, d: BriefInput): Item[] {
  const { x } = c;
  const now = x.now();
  const t = c.today;
  const out: Item[] = [];
  const open = (id: string) => d.openHref(d.base, id);
  const hh = (todo: Todo) => (todo.householdId ? x.ops.get(todo.householdId) : undefined);

  const decide = d.mine.filter((m) => /^Decide on/.test(m.title));
  if (decide.length) {
    const h = hh(decide[0])!;
    const s = since(h.application?.submittedAt ?? now, now);
    const more = decide.length > 1 ? ` ${decide.length - 1} more ${decide.length === 2 ? 'is' : 'are'} behind it.` : '';
    out.push({ weight: 10, href: open(h.id), start: `Decide on ${first(h.name)}'s application`,
      lead: pick(t, 'decide', [
        `${h.name}'s application has been waiting ${s}, so that's the first decision of the day.${more}`,
        `Start with ${h.name}: their application has been waiting on you ${s}.${more}`,
        `${h.name} applied and has been waiting ${s}. The screening is in, so it's ready for your decision.${more}`,
      ]),
      next: `${h.name}'s application is still waiting on you (${s}).${more}` });
  }

  const replies = d.mine.filter((m) => /^Reply to/.test(m.title)).map(hh).filter((h): h is Household => !!h);
  if (replies.length) {
    const h = replies[0];
    const s = since(h.createdAt, now);
    const others = replies.length > 1 ? ` and ${replies.length - 1} other${replies.length > 2 ? 's' : ''}` : '';
    out.push({ weight: 9, href: open(h.id), start: `Reply to ${first(h.name)}`,
      lead: pick(t, 'reply', [
        `${h.name}${others} asked about a home ${s} and ${others ? 'haven\'t' : 'hasn\'t'} heard back. A quick reply makes a tour far more likely.`,
        `${h.name}${others} reached out ${s.replace(/^since /, 'back ').replace(/^for (.*)$/, '$1 ago')} and ${others ? 'are' : 'is'} still waiting on a reply.`,
      ]),
      next: `${h.name}${others} ${others ? 'are' : 'is'} still waiting on a first reply.` });
  }

  const urgent = d.repairs.filter((r) => r.tone === 'bad');
  if (urgent.length) {
    const r = urgent[0];
    const what = r.title.replace(/^(Emergency|Past its fix-by time): /, '');
    const where = r.detail.split('.')[0];
    const emergency = /^Emergency/.test(r.title);
    const more = urgent.length > 1 ? ` ${urgent.length - 1} other urgent job${urgent.length > 2 ? 's need' : ' needs'} a look too.` : '';
    out.push({ weight: emergency ? 11 : 9.5, href: `/work/${r.woId}`, start: `Check on the ${what.toLowerCase()}`,
      lead: emergency ? `There's an emergency at ${where}: ${what.toLowerCase()}.${more}` : `The ${what.toLowerCase()} at ${where} is past the time it was meant to be fixed.${more}`,
      next: emergency ? `There's also an emergency at ${where}: ${what.toLowerCase()}.` : `The ${what.toLowerCase()} at ${where} is overdue.${more}` });
  }
  const other = d.repairs.length - urgent.length;
  if (other > 0) out.push({ weight: 5.5, href: '/work', start: 'Look at maintenance', lead: `Maintenance has ${other} job${other > 1 ? 's' : ''} to look at, nothing urgent.`, next: `${other} other repair job${other > 1 ? 's need' : ' needs'} a look, nothing urgent.` });

  for (const m of d.mine) {
    const h = hh(m);
    if (!h) {
      // Unit turns: about a home, not a household.
      const home = m.title.replace(/^Send the turn work for /, '').replace(/ (won't be ready for .*|is ready to mark ready)$/, '');
      if (/ won't be ready for /.test(m.title)) out.push({ weight: 9.2, href: m.href, start: `Speed up the turn at ${home}`, lead: `${m.title}. ${m.detail.replace(/;/, ', with')}.`, next: `${m.title}.` });
      else if (/is ready to mark ready$/.test(m.title)) out.push({ weight: 6.5, href: m.href, start: `Mark ${home} ready`, lead: `Every step of the turn at ${home} is done, so it can be marked ready.`, next: `${home} is ready to be marked ready.` });
      else if (/^Plan the turn at /.test(m.title)) out.push({ weight: 7.5, href: m.href, start: `Plan the turn at ${m.title.replace(/^Plan the turn at /, '')}`, lead: `${m.title.replace(/^Plan the turn at /, '')} has ${m.detail.replace(/; a turn usually takes /, ', and a turn here usually takes ')}. Line up the crew or a vendor now.`, next: `${m.title.replace(/^Plan the turn at /, '')} has a tight gap between residents.` });
      else if (/^Review \d+ vendor invoice/.test(m.title)) out.push({ weight: 6.8, href: m.href, start: 'Review vendor invoices', lead: `${m.title.replace(/^Review (\d+) vendor invoices?/, (_, n) => `${n} vendor invoice${n === '1' ? ' is' : 's are'} waiting for review`)}. ${m.detail.replace(/^./, (ch) => ch.toUpperCase())}.`, next: `${m.title.replace(/^Review (\d+) vendor invoices?/, (_, n) => `${n} vendor invoice${n === '1' ? ' is' : 's are'} waiting for review`)}.` });
      else if (/^Pay \d+ approved vendor invoice/.test(m.title)) { const what = `${m.title.replace(/^Pay /, '')} ${/^Pay 1 /.test(m.title) ? 'is' : 'are'} ready to pay`; out.push({ weight: 5.2, href: m.href, start: 'Pay vendor invoices', lead: `${what}: ${m.detail}.`, next: `${what}.` }); }
      else if (/^Send the turn work/.test(m.title)) out.push({ weight: 7, href: m.href, start: `Send the turn work for ${home}`, lead: `The turn at ${home} has ${m.detail.replace(/ not sent to anyone yet/, ' nobody is on yet')}.`, next: `The turn at ${home} still has work nobody is on.` });
      continue;
    }
    if (/^Send .* the lease/.test(m.title)) out.push({ weight: 8, href: open(h.id), start: `Send ${first(h.name)} the lease`, lead: `${h.name} is approved and ready for the lease.`, next: pick(t, 'lease' + h.id, [`${h.name} is approved and ready for the lease.`, `${first(h.name)}'s lease is ready to send.`]) });
    else if (/^Countersign .*renewal/.test(m.title)) out.push({ weight: 8.5, href: `/renewals?open=${h.id}&ptab=renewal`, start: `Countersign ${first(h.name)}'s renewal`, lead: `${h.name} signed to stay another term, and the renewal only needs your signature.`, next: `${first(h.name)}'s renewal is signed and needs your countersignature.` });
    else if (/^Offer .* a renewal/.test(m.title)) out.push({ weight: 6, href: `/renewals?open=${h.id}&ptab=renewal`, start: `Offer ${first(h.name)} a renewal`, lead: `${h.name}'s lease ${m.detail.replace(/^Lease /, '').replace(/, in (\d+) days/, ' ($1 days away)')}, and no renewal offer has gone out yet.`, next: `${first(h.name)}'s lease ends soon with no renewal offer out.` });
    else if (/ moves out /.test(m.title)) out.push({ weight: 5, href: `/moveouts?open=${h.id}&ptab=moveout`, start: `Plan ${first(h.name)}'s move-out`, lead: `${m.title}. The home can be listed now.`, next: `${m.title}.` });
    else if (/deposit (statement|accounting)$/.test(m.title)) out.push({ weight: m.urgency === 'now' ? 9 : 6, href: `/moveouts?open=${h.id}&ptab=moveout`, start: `Send ${first(h.name)}'s deposit statement`, lead: `${h.name}'s deposit statement is ${m.detail.replace(/^Due /, 'due ').replace(/\. NC counts.*$/, '')}. North Carolina counts from the day the keys came back.`, next: `${first(h.name)}'s deposit statement is ${m.detail.replace(/^Due /, 'due ').replace(/\. NC counts.*$/, '')}.` });
    else if (/^Inspect .*home$/.test(m.title)) out.push({ weight: 8, href: `/moveouts?open=${h.id}&ptab=moveout`, start: `Inspect ${first(h.name)}'s home`, lead: `${h.name} handed back the keys and the home hasn't been inspected yet. The deposit statement depends on it.`, next: `${first(h.name)}'s home still needs its move-out inspection.` });
    else if (/^Get the keys back/.test(m.title)) out.push({ weight: 7, href: `/moveouts?open=${h.id}&ptab=moveout`, start: `Get ${first(h.name)}'s keys`, lead: `${h.name}'s move-out day has come. Mark the keys back to start the deposit clock.`, next: `${first(h.name)}'s keys aren't marked back yet.` });
    else if (/^Countersign/.test(m.title)) out.push({ weight: 8.5, href: open(h.id), start: `Countersign ${first(h.name)}'s lease`, lead: `Everyone on ${h.name}'s lease has signed, and it only needs your signature.`, next: `${h.name}'s lease just needs your countersignature.` });
    else if (/^Hand .* the keys/.test(m.title)) out.push({ weight: 8, href: open(h.id), start: `Hand ${first(h.name)} the keys`, lead: `${h.name} has finished the move-in steps and is ready for keys.`, next: `${first(h.name)} is ready for keys.` });
  }

  if (can(c, 'messages')) {
    const waiting = [...unreadFromRenters(x)].map(([id]) => x.ops.get(id)).filter((h): h is Household => !!h && seesHousehold(c, h));
    if (waiting.length) out.push({ weight: 7, href: `/messages?open=${waiting[0].id}`, start: `Answer ${first(waiting[0].name)}`,
      lead: `${list(waiting.map((h) => first(h.name)))} wrote in and ${waiting.length === 1 ? 'is' : 'are'} waiting to hear back.`,
      next: pick(t, 'msg', [`${list(waiting.map((h) => first(h.name)))} ${waiting.length === 1 ? 'has a message' : 'have messages'} waiting in Messages.`, `There ${waiting.length === 1 ? 'is a message' : `are ${waiting.length} messages`} waiting from ${list(waiting.map((h) => first(h.name)))}.`]) });
  }

  const soon = d.moving.filter((h) => h.lease && h.lease.startDate <= addDays(t, 6));
  if (soon.length) out.push({ weight: 6.5, href: open(soon[0].id), start: `Get ready for ${first(soon[0].name)}'s move-in`,
    lead: `${list(soon.map((h) => `${first(h.name)} moves in ${whenDay(h.lease!.startDate, t)}`))}.`,
    next: `${list(soon.map((h) => `${first(h.name)} moves in ${whenDay(h.lease!.startDate, t)}`))}.` });

  if (d.tours.length) {
    const today = d.tours.filter((h) => h.tour!.at.slice(0, 10) === t);
    const tAt = (h: Household) => clock(Number(h.tour!.at.slice(11, 13)), Number(h.tour!.at.slice(14, 16)));
    const text = today.length
      ? `You have ${today.length === 1 ? 'a tour' : `${today.length} tours`} today, ${today.length === 1 ? `with ${first(today[0].name)} at ${tAt(today[0])}` : `the first with ${first(today[0].name)} at ${tAt(today[0])}`}.`
      : `The next tour is with ${first(d.tours[0].name)} ${whenDay(d.tours[0].tour!.at, t)} at ${tAt(d.tours[0])}.`;
    out.push({ weight: today.length ? 6 : 4.5, href: open(d.tours[0].id), start: `Look at ${first(d.tours[0].name)}'s tour`, lead: text, next: text });
  }

  if (d.fees.length) out.push({ weight: 7.5, href: '/accounting?tab=fees', start: 'Fix the late fees',
    lead: `${d.fees.length === 1 ? 'A late fee' : `${d.fees.length} late fees`} in a connected system ${d.fees.length === 1 ? 'goes' : 'go'} over North Carolina's limit and should be fixed there.`,
    next: `${d.fees.length === 1 ? 'One late fee goes' : `${d.fees.length} late fees go`} over North Carolina's limit.` });

  if (d.owed.length) {
    const total = d.owed.reduce((s, r) => s + r.b.owedCents, 0);
    const text = `${d.owed.length === 1 ? `${d.owed[0].h.name} owes` : `${d.owed.length} households owe`} ${money(total)} in rent and fees.`;
    out.push({ weight: 4, href: '/rent', start: 'Look at rent', lead: text, next: text });
  }
  return out;
}

/** The brief's words and where "Start with" goes. Exported for tests. */
export function briefText(c: WebContext, d: BriefInput): { text: string; start?: { label: string; href: string } } | null {
  const all = items(c, d).sort((a, b) => b.weight - a.weight);
  if (!all.length) return { text: pick(c.today, 'calm', ['Nothing needs you right now. Leasing, rent and repairs are all on track.', 'A quiet start: nothing is waiting on you.']) };
  const [top, ...rest] = all;
  // If nothing pressing, say so first, so a calm day reads as calm.
  if (top.weight < 6) return { text: `Nothing urgent this morning. ${[top, ...rest].slice(0, 3).map((i) => i.next).join(' ')}` };
  const follow = rest.slice(0, 3).map((i) => i.next);
  const joiner = pick(c.today, 'join', ['After that, ', 'Then, ', 'Next, ']);
  const lower = (s: string) => /^(The|There|Maintenance|Everyone|A |You |Nothing)/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
  const body = follow.length ? ` ${joiner}${lower(follow[0])}${follow.slice(1).map((f) => ` ${f}`).join('')}` : '';
  return { text: top.lead + body, start: { label: top.start, href: top.href } };
}

export function morningBrief(c: WebContext, d: BriefInput): string {
  const b = briefText(c, d);
  if (!b) return '';
  return `<section class="brief"><div class="bhead"><span class="spark" aria-hidden="true">✦</span><strong>Today in brief</strong><span class="bnote">Written automatically from your data</span></div>
    <p>${esc(b.text)}</p>${b.start ? `<a class="bstart" href="${esc(b.start.href)}">Start with: ${esc(b.start.label)} →</a>` : ''}</section>`;
}
