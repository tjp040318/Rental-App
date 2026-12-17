// The side panel for one household. Everything about them sits in tabs, and every step
// staff can take on them happens right here: reply, book a tour, decide, send the lease,
// remind signers, countersign, hand over keys, take a payment, post a charge or credit,
// and message them. Bigger steps open a pop-up over the panel so nothing is a surprise.
import type { WebContext } from './context.ts';
import { can } from './context.ts';
import { whoCan } from '../auth/roles.ts';
import { esc, card, chip, form, button, field, input, select, tabs, drawer, overlay, avatar, icon } from './ui.ts';
import {
  nextStep, balance, unitInfo, money, fmtDate, fmtWhen, tourKindLabel, leaseDraft, METHOD_LABEL,
} from '../ops/leasing.ts';
import { RENTER_STEPS } from '../ops/types.ts';
import type { Household, Stage } from '../ops/types.ts';
import { fullMonthlyCents } from '../ops/rules.ts';
import { work, STATUS_LABEL, visibleTo } from '../ops/maintenance.ts';
import { messages, TEMPLATES, CHANNEL_LABEL, preferredChannel } from '../ops/messages.ts';
import type { Message, Channel } from '../ops/messages.ts';
import { renewalPanel } from './renewals.ts';
import { renewalTodo } from '../ops/renewals.ts';
import { moveOutPanel } from './moveouts.ts';
import { moveOutTodo } from '../ops/moveout.ts';

export const STEP_INDEX: Record<Stage, number> = { inquiry: 0, tour_booked: 0, toured: 1, applied: 2, approved: 3, lease_sent: 3, moving_in: 4, resident: 5, moved_out: 5, denied: 2, lost: 0 };

export const STAGE_CHIP: Record<Stage, [string, 'teal' | 'good' | 'warn' | 'bad' | 'gray' | 'indigo']> = {
  inquiry: ['New lead', 'teal'], tour_booked: ['Tour booked', 'teal'], toured: ['Toured', 'teal'], applied: ['Applied', 'indigo'], approved: ['Approved', 'good'],
  lease_sent: ['Lease out', 'indigo'], moving_in: ['Moving in', 'good'], resident: ['Resident', 'good'], moved_out: ['Moved out', 'gray'], denied: ['Denied', 'bad'], lost: ['Closed', 'gray'],
};

/**
 * Adds the side-panel parameters to a page address. Lists leave the tab out, so the
 * panel slides in; links inside the panel name their tab, so it stays still.
 */
export function openHref(base: string, id: string, ptab?: string): string {
  return `${base}${base.includes('?') ? '&' : '?'}open=${id}${ptab ? `&ptab=${ptab}` : ''}`;
}

/** Where a household sits on the renter's path, as a thin track. */
export function track(h: Household): string {
  const i = STEP_INDEX[h.stage];
  const n = RENTER_STEPS.length;
  const stopped = h.stage === 'denied' || h.stage === 'lost';
  const label = h.stage === 'moved_out' ? 'Moved out' : h.stage === 'resident' ? (h.moveOut ? 'Moving out' : 'Living here, paying rent') : stopped ? (h.stage === 'denied' ? 'Application denied' : 'Lead closed') : RENTER_STEPS[i];
  return `<div class="track${stopped ? ' stopped' : ''}">${RENTER_STEPS.map((_, k) => `<span class="${k < i || h.stage === 'resident' || h.stage === 'moved_out' ? 'done' : k === i ? 'now' : ''}"></span>`).join('')}</div>
    <div class="tracklabel"><span>${esc(label)}</span><span>${h.stage === 'resident' || h.stage === 'moved_out' ? 'Every step done' : `Step ${i + 1} of ${n}`}</span></div>`;
}

// ── One history per person ─────────────────────────────────────────────────

export type HistoryKind = 'leasing' | 'money' | 'repairs' | 'messages';
export interface HistoryItem { at: string; kind: HistoryKind; who: string; text: string; href?: string; side: 'renter' | 'staff' | 'system' }

const MONEY_WORDS = /\b(paid|payment|charge|credit|deposit|autopay|check|money order|fee)\b/i;

/** Everything that happened with a household, from every part of the app, newest first. */
export function history(c: WebContext, h: Household, viewer: 'staff' | 'renter' = 'staff'): HistoryItem[] {
  const out: HistoryItem[] = [];
  for (const e of c.x.ops.events(h.id)) {
    if (viewer === 'renter' && e.who === 'staff') continue;
    out.push({ at: e.at, kind: MONEY_WORDS.test(e.text) ? 'money' : 'leasing', who: e.who === 'renter' ? 'Renter' : e.who === 'staff' ? 'Office' : 'System', text: e.text, side: e.who });
  }
  for (const m of messages(c.x).thread(h.id)) {
    out.push({ at: m.at, kind: 'messages', who: m.author, text: m.body, side: m.from });
  }
  const seesRepairs = viewer === 'renter' || can(c, 'maintenance.all') || can(c, 'maintenance.request');
  if (seesRepairs) {
    for (const w of work(c.x).all().filter((o) => o.householdId === h.id)) {
      for (const e of work(c.x).events(w.id).filter(visibleTo(viewer === 'renter' ? 'resident' : 'office'))) {
        out.push({ at: e.at, kind: 'repairs', who: e.by, text: `${w.title}: ${e.text}`, href: viewer === 'staff' ? `/work/${w.id}` : `/renter/${h.id}/repairs/${w.id}`, side: e.kind === 'resident' ? 'renter' : 'staff' });
      }
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

const KIND_LABEL: Record<HistoryKind, string> = { leasing: 'Leasing', money: 'Money', repairs: 'Repairs', messages: 'Messages' };
const KIND_ICON: Record<HistoryKind, string> = { leasing: 'leasing', money: 'pay', repairs: 'work', messages: 'messages' };

export function historyList(items: HistoryItem[], filterHref?: (k: string) => string, active = 'all'): string {
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i.kind, (counts.get(i.kind) ?? 0) + 1);
  const shown = active === 'all' ? items : items.filter((i) => i.kind === active);
  const chips = filterHref ? `<div class="hfilter">${['all', ...(Object.keys(KIND_LABEL) as HistoryKind[]).filter((k) => counts.get(k))].map((k) =>
    `<a class="hchip${k === active ? ' on' : ''}" href="${esc(filterHref(k))}">${esc(k === 'all' ? 'Everything' : KIND_LABEL[k as HistoryKind])}<span>${k === 'all' ? items.length : counts.get(k)}</span></a>`).join('')}</div>` : '';
  if (!shown.length) return `${chips}<p class="empty">Nothing here yet.</p>`;
  let day = '';
  const rows = shown.map((i) => {
    const d = i.at.slice(0, 10);
    const head = d !== day ? `<li class="hday">${esc(fmtDate(d))}</li>` : '';
    day = d;
    const time = fmtWhen(i.at).split(' at ')[1] ?? '';
    const text = i.href ? `<a href="${esc(i.href)}">${esc(i.text)}</a>` : esc(i.text);
    return `${head}<li class="hitem k-${i.kind}"><span class="hico">${icon(KIND_ICON[i.kind], 14)}</span><div style="min-width:0"><div class="htext">${text}</div><div class="hmeta">${esc(time)} · ${esc(i.who)}</div></div></li>`;
  }).join('');
  return `${chips}<ul class="history">${rows}</ul>`;
}

// ── Messages ────────────────────────────────────────────────────────────────

export function bubbles(list: Message[], me: 'staff' | 'renter'): string {
  if (!list.length) return `<p class="empty">No messages yet. Say hello.</p>`;
  let day = '';
  return `<div class="thread">${list.map((m) => {
    const d = m.at.slice(0, 10);
    const head = d !== day ? `<div class="tday">${esc(fmtDate(d))}</div>` : '';
    day = d;
    const mine = m.from === me;
    const meta = `${esc(m.author)} · ${esc(fmtWhen(m.at).split(' at ')[1] ?? '')}${m.from === 'staff' ? ` · ${esc(CHANNEL_LABEL[m.channel])}` : ''}`;
    return `${head}<div class="bub ${mine ? 'me' : 'them'}"><div class="btext">${esc(m.body)}</div><div class="bmeta">${meta}</div></div>`;
  }).join('')}</div>`;
}

/** The compose box under a conversation, with ready-made messages one tap away. */
export function composer(c: WebContext, h: Household, back: string, opts: { asRenter?: boolean } = {}): string {
  if (opts.asRenter) {
    return form('message', h.id, back, `<label class="sr" for="msg-${h.id}">Message</label><textarea class="input compose" id="msg-${h.id}" name="body" rows="3" placeholder="Write to the leasing office" required></textarea>
      <div class="btnrow">${button('Send', 'primary', 'data-busy="Sending"')}</div>`, 'composer');
  }
  const fits = TEMPLATES.filter((t) => t.fits(c.x, h));
  const chans: [Channel, string][] = (['text', 'email', 'app'] as Channel[]).filter((ch) => ch === 'app' || (ch === 'text' ? !!h.phone : !!h.email)).map((ch) => [ch, CHANNEL_LABEL[ch]]);
  const id = `msg-${h.id}`;
  return form('message', h.id, back, `${fits.length ? `<div class="tpls">${fits.map((t) => `<button type="button" class="tpl" data-fill="${esc(id)}" data-text="${esc(t.body(c.x, h))}">${esc(t.label)}</button>`).join('')}</div>` : ''}
    <label class="sr" for="${esc(id)}">Message</label><textarea class="input compose" id="${esc(id)}" name="body" rows="3" placeholder="Write to ${esc(h.name.split(' ')[0])}" required></textarea>
    <div class="btnrow">${select('channel', chans, preferredChannel(h))}${button('Send', 'primary', 'data-busy="Sending"')}<span class="small muted">Simulated: nothing is sent.</span></div>`, 'composer');
}

// ── The panel ───────────────────────────────────────────────────────────────

/** The side panel. `ptab` is the raw tab from the address: missing means it was just opened. */
export function householdDrawer(c: WebContext, h: Household, base: string, ptab: string | null, hf = 'all'): string {
  const { x } = c;
  const info = unitInfo(x, h.unitId);
  const t = nextStep(x, h);
  const showMoney = can(c, 'money.view') && ['resident', 'moving_in', 'moved_out'].includes(h.stage);
  const thread = messages(x).thread(h.id);
  const unread = thread.filter((m) => m.from === 'renter' && !m.readAt).length;
  const list: { key: string; label: string; show: boolean; count?: number }[] = [
    { key: 'overview', label: 'Overview', show: true },
    { key: 'application', label: 'Application', show: !!h.application },
    { key: 'lease', label: 'Lease', show: !!h.lease },
    { key: 'renewal', label: 'Renewal', show: h.stage === 'resident' && can(c, 'leasing.view') },
    { key: 'moveout', label: 'Move-out', show: !!h.moveOut && (can(c, 'leasing.view') || can(c, 'deposits.return')) },
    { key: 'money', label: 'Money', show: showMoney },
    { key: 'messages', label: 'Messages', show: can(c, 'messages'), count: unread || undefined },
    { key: 'history', label: 'History', show: true },
  ];
  const visible = list.filter((l) => l.show);
  const want = ptab === 'activity' ? 'history' : ptab ?? 'overview';
  const active = visible.some((l) => l.key === want) ? want : 'overview';
  const here = openHref(base, h.id, active);
  const fact = (label: string, value: string) => value ? `<div><dt>${esc(label)}</dt><dd>${value}</dd></div>` : '';
  const pops: string[] = [];
  const pop = (id: string, title: string, body: string) => { pops.push(overlay(id, title, body, 'modal')); return `#${id}`; };
  let body = '';

  if (active === 'overview') {
    const acts = actions(c, h, here, base, pop);
    const b = showMoney ? balance(x, h) : undefined;
    body = `${t || acts ? card(`${t ? `<div class="eyebrow" style="color:var(--accent)">Next step · ${t.who === 'staff' ? 'yours' : 'theirs'}</div><h3 style="font-size:16px">${esc(t.title)}</h3><p class="muted" style="margin:0">${esc(t.detail)}</p>` : '<div class="eyebrow">What you can do</div>'}${acts ? `<div class="btnrow">${acts}</div>` : ''}`, 'next') : ''}
      ${card(`<dl class="facts">${fact('Home', esc(info?.label ?? 'Not picked yet'))}${fact('Every month, all in', info ? esc(money(fullMonthlyCents(h.lease?.rentCents ?? info.rentCents))) : '')}
        ${fact('Email', esc(h.email ?? ''))}${fact('Phone', esc(h.phone ?? ''))}${fact('Came from', esc(h.source))}${fact('Wants to move in', h.desiredMoveIn ? esc(fmtDate(h.desiredMoveIn)) : '')}
        ${fact('Tour', h.tour ? `${esc(tourKindLabel(h.tour.kind))}, ${esc(fmtWhen(h.tour.at))}` : '')}${fact('Move-in', h.lease ? esc(fmtDate(h.lease.startDate)) : '')}
        ${b ? fact('Owes', b.owedCents ? `<strong>${esc(money(b.owedCents))}</strong>` : '$0.00') : ''}${showMoney ? fact('Autopay', h.autopay?.on ? 'On' : 'Off') : ''}</dl>`)}
      ${unread && can(c, 'messages') ? `<a class="unreadnote" href="${esc(openHref(base, h.id, 'messages'))}">${icon('messages', 16)}<span><strong>${unread} new message${unread > 1 ? 's' : ''}</strong> · ${esc(thread.filter((m) => m.from === 'renter' && !m.readAt).slice(-1)[0].body.slice(0, 70))}${thread.slice(-1)[0].body.length > 70 ? '…' : ''}</span></a>` : ''}
      ${h.moveIn ? card(`<h3>Move-in checklist</h3><ul class="checklist">${h.moveIn.map((i) => `<li><div class="checkrow"><span class="tick${i.doneAt ? ' on' : ''}">${i.doneAt ? '✓' : ''}</span><span>${esc(i.label)} <span class="dim small">${i.who === 'staff' ? 'office' : 'renter'}</span></span></div></li>`).join('')}</ul>`) : ''}`;
  } else if (active === 'application' && h.application && h.screening) {
    const a = h.application, s = h.screening;
    const words = { approve: ['Meets every rule', 'good'], conditional: ['Meets the rules with a condition', 'warn'], deny: ['Doesn\'t meet the rules', 'bad'] }[s.decision] as [string, 'good' | 'warn' | 'bad'];
    const details = can(c, 'screening.details');
    body = card(`<dl class="facts">${fact('People', esc(a.applicants.map((p) => p.name).join(', ')))}${fact('Result', chip(words[0], words[1]))}
      ${details ? fact('Income', `${esc(money(a.monthlyIncomeCents))} a month`) + fact('Income vs rent', `${s.incomeRatio} times`) + fact('Credit', String(s.creditScore)) + fact('Evictions', s.evictionsInLookback ? `${s.evictionsInLookback} in 5 years` : 'None in 5 years') + fact('Income check', a.incomeCheck === 'payroll_link' ? 'Payroll link' : 'Pay stubs') : fact('Details', '<span class="small muted">Shown only to people who decide applications</span>')}
      ${fact('Pets', esc(a.pets.length ? a.pets.map((p) => p.kind).join(', ') : 'None'))}${fact('Vehicles', String(a.vehicles))}
      ${s.final ? fact('Decision', esc({ approve: 'Approved', conditional: 'Approved with a condition', deny: 'Denied' }[s.final.decision]) + ` by ${esc(s.final.by)}`) : ''}</dl>`)
      + (details && s.reasons.length ? `<p class="small muted">Why: ${esc(s.reasons.join(' '))}</p>` : '')
      + (h.stage === 'applied' && s.needsReview ? (can(c, 'screening.decide') ? `<p class="note">Decide on the Overview tab. <a href="${esc(openHref(base, h.id, 'overview'))}">Go there →</a></p>` : `<p class="note">Waiting on a ${esc(whoCan('screening.decide'))} to decide.</p>`) : '');
  } else if (active === 'lease' && h.lease) {
    const l = h.lease;
    const work_ = can(c, 'leasing.work') && h.stage === 'lease_sent';
    body = card(`<dl class="facts">${fact('Dates', `${esc(fmtDate(l.startDate))}${l.endDate ? ` to ${esc(fmtDate(l.endDate))}` : ', month to month'}`)}${fact('Rent', esc(money(l.rentCents)))}${fact('Deposit', esc(money(l.depositCents)))}${fact('Every month, all in', esc(money(fullMonthlyCents(l.rentCents))))}</dl>`)
      + card(`<h3>Signatures</h3><ul class="checklist">${l.signers.map((s) => `<li><div class="checkrow"><span class="tick${s.signedAt ? ' on' : ''}">${s.signedAt ? '✓' : ''}</span><span>${esc(s.name)}</span><span class="small muted" style="margin-left:auto">${s.signedAt ? `signed ${esc(fmtWhen(s.signedAt))}` : s.remindedAt ? `reminded ${esc(fmtWhen(s.remindedAt))}` : 'waiting'}</span>
        ${work_ && !s.signedAt && s.role !== 'manager' ? form('remind', h.id, here, `<input type="hidden" name="signer" value="${esc(s.name)}">${button('Remind', 'ghost', 'data-busy="Sending"')}`, 'inline') : ''}</div></li>`).join('')}</ul>`)
      + card(`<h3>Documents (${l.packet.length})</h3><ul class="checklist">${l.packet.map((d) => `<li><strong>${esc(d.title)}</strong><div class="small muted">${esc(d.why)}</div></li>`).join('')}</ul>`);
  } else if (active === 'renewal') {
    body = renewalPanel(c, h, here, pop);
  } else if (active === 'moveout' && h.moveOut) {
    body = moveOutPanel(c, h, here, pop);
  } else if (active === 'money') {
    const b = balance(x, h);
    const pays = x.ops.payments(h.id);
    const edit = can(c, 'money.edit') ? `<div class="btnrow" style="margin-top:0;margin-bottom:12px">${moneyButtons(c, h, here, pop)}</div>` : '';
    body = edit + card(`<h3>What's open</h3>${b.lines.length ? `<table class="lines">${b.lines.map((l) => `<tr><td>${esc(fmtDate(l.date))} · ${esc(l.description)}</td><td class="num">${esc(money(l.openCents))}</td></tr>`).join('')}${b.paidHereCents ? `<tr><td>Paid here</td><td class="num">-${esc(money(b.paidHereCents))}</td></tr>` : ''}<tr class="total"><td>Balance</td><td class="num">${esc(money(b.owedCents))}</td></tr></table>` : '<p class="muted" style="margin:0">Nothing open.</p>'}`)
      + card(`<h3>Payments</h3>${pays.length ? `<table class="lines">${pays.slice().reverse().map((p) => `<tr><td>${esc(fmtWhen(p.at))} · ${esc(METHOD_LABEL[p.method])}${p.by ? ` · ${esc(p.by)}` : ''}</td><td class="num">${esc(money(p.amountCents))}</td></tr>`).join('')}</table>` : '<p class="muted" style="margin:0">No payments made here yet.</p>'}`);
  } else if (active === 'messages') {
    // Opening the conversation counts as reading it.
    if (unread) messages(x).markRead(h.id, 'staff', x.now());
    body = `${bubbles(thread, 'staff')}${composer(c, h, here)}`;
  } else {
    body = historyList(history(c, h), (k) => `${openHref(base, h.id, 'history')}${k === 'all' ? '' : `&hf=${k}`}`, hf);
  }
  const foot = [
    `<a class="btn primary" href="/leasing/${h.id}">Open the full file</a>`,
    `<a class="btn secondary" href="/renter/${h.id}">See their view</a>`,
  ].join('');
  const [cl, tone] = STAGE_CHIP[h.stage];
  return drawer({ close: base, fresh: ptab === null, eyebrow: info?.property.name ?? 'Household', title: h.name, sub: `${chip(cl, tone)} <span class="muted small">${esc(info?.label.split(', ').slice(1).join(', ').replace(/^unit/, 'Unit') ?? 'No home picked')}</span>`,
    head: track(h), tabs: tabs(visible.map((v) => ({ label: v.label, href: openHref(base, h.id, v.key), on: v.key === active, count: v.count })), 'small'), body: body, foot }) + pops.join('');
}

/** The buttons for whatever step this household is on, for this person's role. */
function actions(c: WebContext, h: Household, here: string, base: string, pop: (id: string, title: string, body: string) => string): string {
  const { x } = c;
  const out: string[] = [];
  const work_ = can(c, 'leasing.work');
  const busy = (label: string, kind: 'primary' | 'secondary' | 'ghost' | 'danger' = 'primary') => button(label, kind, 'data-busy="Working"');
  const link = (href: string, label: string, kind = 'secondary') => `<a class="btn ${kind}" href="${esc(href)}">${esc(label)}</a>`;

  if (work_ && ['inquiry', 'tour_booked', 'toured'].includes(h.stage)) {
    if (!h.repliedAt) out.push(form('reply', h.id, here, busy('Send reply with tour times')));
    if (h.stage === 'tour_booked') out.push(form('tour_done', h.id, here, busy('They toured')), form('no_show', h.id, here, busy('No-show', 'secondary')));
    const tourBox = form('book_tour', h.id, here, `<div class="fields">${field('Day and time', input('at', { type: 'datetime-local', value: h.tour?.at ?? `${c.today}T16:00`, required: true }))}
      ${field('Kind of tour', select('kind', [['in_person', 'In person with us'], ['self_guided', 'Self-guided (smart lock and ID check)'], ['video', 'Video call']], h.tour?.kind))}</div>
      <p class="small muted">They get a confirmation and a reminder the day before (simulated).</p><div class="btnrow">${busy(h.tour ? 'Move the tour' : 'Book the tour')}</div>`);
    out.push(link(pop(`m-tour-${h.id}`, h.tour ? `Move ${h.name}'s tour` : `Book a tour for ${h.name}`, tourBox), h.tour ? 'Move tour' : 'Book tour'));
    const lostBox = form('lost', h.id, here, `${field('Why are you closing it?', select('reason', [['Rented somewhere else', 'Rented somewhere else'], ['Stopped answering', 'Stopped answering'], ['Price', 'Price'], ['Wanted a different move-in date', 'Wanted a different move-in date'], ['Not a fit for our rules', 'Not a fit for our rules']]))}
      <p class="small muted">They drop off the board. You can still find them in search.</p><div class="btnrow">${busy('Close the lead', 'danger')}<a class="btn ghost" href="#">Keep it open</a></div>`);
    out.push(link(pop(`m-lost-${h.id}`, `Close ${h.name}'s lead?`, lostBox), 'Close lead', 'ghost'));
  }

  const s = h.screening;
  if (h.stage === 'applied' && s?.needsReview) {
    if (!can(c, 'screening.decide')) out.push(`<span class="small muted">Waiting on a ${esc(whoCan('screening.decide'))} to decide.</span>`);
    else {
      const details = can(c, 'screening.details');
      const summary = `<div class="decide">${details ? `<div><b>${s.incomeRatio}×</b><span>income vs rent</span></div><div><b>${s.creditScore}</b><span>credit</span></div><div><b>${s.evictionsInLookback}</b><span>evictions in 5 years</span></div>` : ''}</div>
        ${s.reviewNotes.map((n) => `<p class="note warn">${esc(n)}</p>`).join('')}`;
      if (s.decision === 'approve') out.push(link(pop(`m-approve-${h.id}`, `Approve ${h.name}?`, `${summary}${form('decide', h.id, here, `<input type="hidden" name="decision" value="approve"><p class="small muted">${esc(unitInfo(x, h.unitId)?.label ?? 'The home')} is held for them and the lease step opens.</p><div class="btnrow">${busy('Approve')}<a class="btn ghost" href="#">Not yet</a></div>`)}`), 'Approve', 'primary'));
      if (s.decision !== 'deny') out.push(link(pop(`m-cond-${h.id}`, `Approve ${h.name} with a condition`, `${summary}${form('decide', h.id, here, `<input type="hidden" name="decision" value="conditional">${field('Condition', select('condition', [['extra_deposit', 'Extra deposit (stays within the NC limit)'], ['guarantor', 'Add a guarantor']]))}<p class="small muted">The required adverse action notice goes out automatically (simulated).</p><div class="btnrow">${busy('Approve with condition')}<a class="btn ghost" href="#">Cancel</a></div>`)}`), 'With a condition', s.decision === 'conditional' ? 'primary' : 'secondary'));
      if (s.decision !== 'approve') out.push(link(pop(`m-override-${h.id}`, `Approve ${h.name} outside the rules?`, `${summary}${form('decide', h.id, here, `<input type="hidden" name="decision" value="approve">${field('Why', input('reason', { placeholder: 'Kept on file so decisions stay consistent', required: true }))}<div class="btnrow">${busy('Approve anyway')}<a class="btn ghost" href="#">Cancel</a></div>`)}`), 'Approve anyway', 'ghost'));
      out.push(link(pop(`m-deny-${h.id}`, `Deny ${h.name}'s application?`, `${summary}${form('decide', h.id, here, `<input type="hidden" name="decision" value="deny"><p>This sends the adverse action notice the FCRA requires, with the reasons and their right to a free copy of the report (simulated). It can't be undone here.</p><div class="btnrow">${busy('Deny and send notice', 'danger')}<a class="btn ghost" href="#">Cancel</a></div>`)}`), 'Deny', 'ghost'));
    }
  }

  if (h.stage === 'approved') {
    if (!can(c, 'lease.send')) out.push(`<span class="small muted">A ${esc(whoCan('lease.send'))} sends the lease.</span>`);
    else {
      const d = leaseDraft(x, h);
      const leaseBox = form('send_lease', h.id, here, `<div class="fields">${field('Move-in date', input('startDate', { type: 'date', value: d.startDate, required: true }))}
        ${field('Monthly rent', input('rent', { value: (d.rentCents / 100).toFixed(2), required: true }))}
        ${field('Security deposit', input('deposit', { value: (d.depositCents / 100).toFixed(2), required: true }), `NC limit for a 12-month lease: ${money(d.capCents)}`)}
        ${field('Length', select('term', [['fixed', '12 months'], ['month_to_month', 'Month to month']]))}</div>
        <p class="small muted">${d.packet.length} documents, picked by rules for this home: ${esc(d.packet.map((p) => p.title).join(', '))}.</p>
        <div class="btnrow">${busy('Send for e-signature')}<a class="btn ghost" href="#">Cancel</a></div>`);
      out.push(link(pop(`m-lease-${h.id}`, `Send ${h.name} the lease`, leaseBox), 'Review and send lease', 'primary'));
    }
  }

  if (h.stage === 'lease_sent' && h.lease) {
    const waiting = h.lease.signers.filter((v) => v.role !== 'manager' && !v.signedAt);
    if (waiting.length && work_) for (const w of waiting) out.push(form('remind', h.id, here, `<input type="hidden" name="signer" value="${esc(w.name)}">${busy(`Remind ${w.name.split(' ')[0]}`, 'secondary')}`));
    if (!waiting.length && can(c, 'lease.countersign')) out.push(form('countersign', h.id, here, busy('Countersign and open move-in')));
  }
  if (h.stage === 'moving_in' && h.moveIn?.every((i) => i.who !== 'renter' || i.doneAt) && can(c, 'keys')) out.push(form('keys', h.id, here, busy('Hand over keys')));
  const mt = h.moveOut && (can(c, 'leasing.view') || can(c, 'deposits.return')) ? moveOutTodo(x, h) : undefined;
  const rt = h.stage === 'resident' && !h.moveOut && can(c, 'leasing.view') ? renewalTodo(x, h) : undefined;
  if (mt || (h.moveOut && (can(c, 'leasing.view') || can(c, 'deposits.return')))) out.push(link(openHref(base, h.id, 'moveout'), mt && mt.urgency !== 'soon' ? (mt.title.startsWith('Send') ? 'Deposit statement' : mt.title.startsWith('Inspect') ? 'Inspect the home' : 'Keys back') : 'See the move-out', mt && mt.urgency !== 'soon' ? 'primary' : 'secondary'));
  if (rt) out.push(link(openHref(base, h.id, 'renewal'), rt.who === 'staff' && rt.urgency !== 'soon' ? (rt.title.startsWith('Countersign') ? 'Countersign renewal' : rt.title.startsWith('Offer') ? 'Offer a renewal' : 'See the renewal') : 'See the renewal', rt.who === 'staff' && rt.urgency !== 'soon' ? 'primary' : 'secondary'));
  if (['resident', 'moving_in', 'moved_out'].includes(h.stage) && can(c, 'money.edit')) out.push(moneyButtons(c, h, here, pop));
  if (can(c, 'messages')) out.push(link(openHref(base, h.id, 'messages'), 'Message', 'ghost'));
  return out.join('');
}

/** Take a check, or post a charge or credit. Both open a pop-up. */
function moneyButtons(c: WebContext, h: Household, here: string, pop: (id: string, title: string, body: string) => string): string {
  const b = balance(c.x, h);
  const payBox = form('record_payment', h.id, here, `<div class="fields">${field('Amount received', input('amount', { value: b.owedCents ? (b.owedCents / 100).toFixed(2) : '', required: true, placeholder: '0.00' }), b.owedCents ? `They owe ${money(b.owedCents)}` : 'Nothing is owed right now')}
    ${field('How they paid', select('method', [['check', 'Check'], ['money_order', 'Money order']]))}${field('Check or receipt number', input('note', { placeholder: 'Optional' }))}</div>
    <p class="small muted">Recorded here and queued back to the system that owns the lease, so its ledger stays right.</p><div class="btnrow">${button('Record payment', 'primary', 'data-busy="Saving"')}<a class="btn ghost" href="#">Cancel</a></div>`);
  const adjBox = form('adjust', h.id, here, `<div class="radio">${[['charge', 'Charge them'], ['credit', 'Give a credit']].map(([v, l], i) => `<label><input type="radio" name="kind" value="${v}"${i === 0 ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
    <div class="fields">${field('Amount', input('amount', { required: true, placeholder: '0.00' }))}${field('What it\'s for', input('description', { required: true, placeholder: 'e.g. Lockout, or December concession' }))}</div>
    <p class="small muted">Kept on their ledger with your name and the reason.</p><div class="btnrow">${button('Post it', 'primary', 'data-busy="Saving"')}<a class="btn ghost" href="#">Cancel</a></div>`);
  return `<a class="btn secondary" href="${pop(`m-pay-${h.id}`, `Record a payment from ${h.name}`, payBox)}">Record a payment</a><a class="btn ghost" href="${pop(`m-adj-${h.id}`, `Charge or credit ${h.name}`, adjBox)}">Charge or credit</a>`;
}

/** Avatar plus name, the way people show up in lists. */
export const personCell = (name: string, sub = '') => `<span class="person">${avatar(name, 'sm')}<span><span class="pname">${esc(name)}</span>${sub ? `<span class="psub">${esc(sub)}</span>` : ''}</span></span>`;

export { STATUS_LABEL };
