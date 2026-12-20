// Staff side: what needs doing today, the leasing pipeline, each household's file,
// available homes, rent, and residents.
import type { WebContext } from './context.ts';
import { can, households, homes, feeIssues, seesPropName, userOf, seesHousehold, seesProp } from './context.ts';
import { whoCan } from '../auth/roles.ts';
import { esc, card, chip, stat, table, form, button, field, input, select, stepper, APP_NAME, tabs, drawer, avatar, icon } from './ui.ts';
import {
  availability, nextStep, balance, METHOD_LABEL, lateFeeIssues, unitInfo, money, fmtDate, fmtWhen, tourKindLabel, leaseDraft, systemName,
} from '../ops/leasing.ts';
import type { Todo } from '../ops/leasing.ts';
import { PIPELINE, RENTER_STEPS } from '../ops/types.ts';
import type { Household, Stage } from '../ops/types.ts';
import { CRITERIA_TEXT, FEES, ncLateFeeCapCents, fullMonthlyCents, addDays } from '../ops/rules.ts';
import { unreadFromRenters, TEMPLATES } from '../ops/messages.ts';
import { householdRepairs, workAlerts } from './work.ts';
import { turnChip } from './turns.ts';
import { turns, turnTodos, comingTurns } from '../ops/turns.ts';
import { morningBrief } from './brief.ts';
import { myInvoiceTodos } from './invoices.ts';
import { householdDrawer, openHref, STEP_INDEX, STAGE_CHIP, history, historyList, personCell } from './panel.ts';
export { householdDrawer, openHref, STEP_INDEX } from './panel.ts';
import { rentRoll } from '../product/reports.ts';
import type { Unit } from '../model.ts';

const urgencyChip = (u: Todo['urgency']) => u === 'now' ? chip('Now', 'bad') : u === 'today' ? chip('Today', 'warn') : chip('Soon', 'gray');

const ORDER = { now: 0, today: 1, soon: 2 } as const;

/** Renders a queue of to-dos. Rows about a household open its side panel on this page. */
function queue(c: WebContext, todos: Todo[], base: string, openId: string | undefined, empty: string): string {
  if (!todos.length) return `<p class="empty">${esc(empty)}</p>`;
  return `<div class="queue">${todos.map((t) => {
    const h = t.householdId ? c.x.ops.get(t.householdId) : undefined;
    const href = h && (can(c, 'leasing.view') || can(c, 'money.view')) ? openHref(base, h.id) : t.href;
    const where = h ? unitInfo(c.x, h.unitId)?.label.replace(', unit', ' ') ?? '' : '';
    return `<a class="q${h && h.id === openId ? ' on' : ''}" href="${esc(href)}">${avatar(h?.name ?? t.title)}<div style="min-width:0"><div class="t">${esc(t.title)}</div><div class="d">${esc(t.detail)}</div></div><div class="m">${urgencyChip(t.urgency)}${where ? `<div style="margin-top:4px">${esc(where)}</div>` : ''}</div>${icon('chevron', 16)}</a>`;
  }).join('')}</div>`;
}

const AREAS: { label: string; who: string; href: string; re: RegExp }[] = [
  { label: 'Leads and tours', who: 'Leasing agents', href: '/leasing', re: /^(Reply to|Follow up|Self-guided tour|In-person tour|Video tour|Tour)/ },
  { label: 'Renewals', who: 'Property managers', href: '/renewals', re: /renewal/i },
  { label: 'Applications, leases and keys', who: 'Property managers and leasing', href: '/leasing', re: /^(Decide on|Send .* lease|Countersign|Hand .* keys)/ },
  { label: 'Move-outs and deposits', who: 'Property managers', href: '/moveouts', re: /(moves out|deposit|^Inspect|keys back)/i },
  { label: 'Unit turns', who: 'Maintenance supervisor', href: '/turns', re: /turn/i },
  { label: 'Vendor bills', who: 'Maintenance office and accounting', href: '/invoices', re: /vendor invoice/ },
];

/** The owner's view of the day: what's open in each area, the most pressing item, and who it waits on. */
function teamSummary(mine: Todo[], repairs: { title: string; detail: string; tone: string }[], moneyN: number, owedN: number): string {
  const used = new Set<Todo>();
  const rows = AREAS.map((a) => {
    const items = mine.filter((t) => !used.has(t) && a.re.test(t.title));
    items.forEach((t) => used.add(t));
    return { ...a, items };
  });
  const other = mine.filter((t) => !used.has(t));
  const line = (label: string, href: string, n: number, now: number, top: string, who: string) =>
    `<a class="q" href="${esc(href)}">${avatar(label)}<div style="min-width:0"><div class="t">${esc(label)} <span class="dim">${n}</span></div><div class="d">${esc(top)}</div></div><div class="m">${now ? chip(`${now} now`, 'bad') : chip('On track', 'good')}<div style="margin-top:4px">${esc(who)}</div></div>${icon('chevron', 16)}</a>`;
  const out = rows.filter((r) => r.items.length).map((r) => {
    const sorted = r.items.slice().sort((a, b) => ORDER[a.urgency] - ORDER[b.urgency]);
    return line(r.label, r.href, r.items.length, r.items.filter((t) => t.urgency === 'now').length, `${sorted[0].title}${sorted.length > 1 ? `, and ${sorted.length - 1} more` : ''}`, r.who);
  });
  if (repairs.length) out.push(line('Repairs', '/work', repairs.length, repairs.filter((a) => a.tone === 'bad').length, `${repairs[0].title}: ${repairs[0].detail}`, 'Maintenance supervisor'));
  if (moneyN) out.push(line('Money', '/accounting', moneyN, 0, owedN ? `${owedN} household${owedN > 1 ? 's' : ''} owe rent` : 'Late fees to fix', 'Accounting'));
  if (other.length) out.push(line('Other', '/?tab=needs', other.length, other.filter((t) => t.urgency === 'now').length, other[0].title, 'The team'));
  return out.length ? `<div class="queue">${out.join('')}</div><p class="small muted" style="margin-top:10px">Each person sees their own list. Open Every step for all of it in one place.</p>` : '<p class="empty">Nothing open across the team.</p>';
}

export function todayPage(c: WebContext, url: URL): { body: string; panel: string; title: string; sub: string } {
  const { x } = c;
  const leasing = can(c, 'leasing.view');
  const hs = leasing ? households(c) : [];
  const money_ = can(c, 'money.view');
  const todos = hs.map((h) => nextStep(x, h)).filter((t): t is Todo => !!t).sort((a, b) => ORDER[a.urgency] - ORDER[b.urgency]);
  // A decision or countersignature only shows as "yours" to someone who can do it.
  const mineOk = (t: Todo) => (!/^Decide on/.test(t.title) || can(c, 'screening.decide')) && (!/^Countersign/.test(t.title) || can(c, 'lease.countersign')) && (!/^Offer .* a renewal/.test(t.title) || can(c, 'lease.send')) && (!/deposit (statement|accounting)$/.test(t.title) || can(c, 'deposits.return')) && (!/^Get the keys back/.test(t.title) || can(c, 'keys'));
  // Vendor invoices to review or pay. Without the leasing queue they sit with the money.
  const bills = myInvoiceTodos(c);
  const turnWork: Todo[] = can(c, 'maintenance.all') ? [
    ...turnTodos(x, turns(x).all().filter((t) => seesProp(c, t.propertyId))),
    // A move-out with a move-in right behind it: worth planning before the keys are back.
    ...comingTurns(x).filter((r) => r.atRisk && r.next && seesProp(c, unitInfo(x, r.unitId)?.property.id)).map((r): Todo => ({
      title: `Plan the turn at ${r.label.replace(', unit', '')}`, detail: `${Math.max(0, r.gapDays!)} day${r.gapDays === 1 ? '' : 's'} between ${r.h.name} moving out ${fmtDate(r.moveOut)} and ${r.next!.h.name} moving in; a turn usually takes ${r.estimate.days} days`,
      urgency: 'today', href: '/turns?tab=coming', who: 'staff' })),
  ] : [];
  const mine = [...todos.filter((t) => t.who === 'staff' && mineOk(t)), ...turnWork, ...(leasing ? bills : [])].sort((a, b) => ORDER[a.urgency] - ORDER[b.urgency]);
  const theirs = todos.filter((t) => t.who === 'renter' || (t.who === 'staff' && !mineOk(t)));
  const owed = money_ ? households(c).filter((h) => h.stage === 'resident').map((h) => ({ h, b: balance(x, h) })).filter((r) => r.b.owedCents > 0) : [];
  const fees = money_ ? feeIssues(c) : [];
  const rr = rentRoll(c.store).filter((r) => seesPropName(c)(r.property));
  const occ = rr.length ? Math.round((rr.filter((r) => r.status.startsWith('occupied')).length / rr.length) * 100) : 0;
  const open = homes(c).filter((a) => !a.heldBy);
  const decide = hs.filter((h) => h.stage === 'applied' && h.screening?.needsReview).length;
  const repairs = workAlerts(c);

  const moneyRows: string[] = [];
  if (fees.length) moneyRows.push(`<a class="q" href="/accounting?tab=fees">${avatar('NC')}<div style="min-width:0"><div class="t">${fees.length === 1 ? 'A late fee breaks' : `${fees.length} late fees break`} North Carolina's rules</div><div class="d">${esc(fees.map((f) => `${f.residents}, ${money(f.feeCents)}`).join('; '))}. The limit is the greater of $15 or 5% of rent.</div></div><div class="m">${chip('Fix', 'bad')}</div>${icon('chevron', 16)}</a>`);
  if (!leasing) for (const b of bills) moneyRows.push(`<a class="q" href="${esc(b.href)}">${avatar(b.title)}<div style="min-width:0"><div class="t">${esc(b.title)}</div><div class="d">${esc(b.detail)}</div></div><div class="m">${urgencyChip(b.urgency)}</div>${icon('chevron', 16)}</a>`);
  if (owed.length) moneyRows.push(`<a class="q" href="/accounting?tab=receivables">${avatar('$ R')}<div style="min-width:0"><div class="t">${owed.length} households owe ${money(owed.reduce((s, r) => s + r.b.owedCents, 0))}</div><div class="d">Biggest: ${esc(owed.slice().sort((a, b) => b.b.owedCents - a.b.owedCents).slice(0, 2).map((r) => `${r.h.name} ${money(r.b.owedCents)}`).join(', '))}</div></div><div class="m">${chip('Rent', 'warn')}</div>${icon('chevron', 16)}</a>`);

  // The owner sees the whole team's work, so their Today starts with it grouped by area and by
  // who it waits on, not as one long list of other people's steps.
  const isOwner = userOf(c).role === 'owner';
  const tabList = [
    ...(isOwner ? [{ key: 'team', label: 'Across the team', count: undefined }] : []),
    ...(leasing ? [{ key: 'needs', label: isOwner ? 'Every step' : 'Needs you', count: mine.length }, { key: 'waiting', label: 'Waiting on renters', count: theirs.length }] : []),
    ...(repairs.length ? [{ key: 'maintenance', label: 'Maintenance', count: repairs.length }] : []),
    ...(money_ ? [{ key: 'money', label: 'Money', count: moneyRows.length }] : []),
  ];
  const want = url.searchParams.get('tab') ?? '';
  const tab = tabList.some((t) => t.key === want) ? want : tabList[0]?.key ?? 'needs';
  const base = `/?tab=${tab}`;
  const openId = url.searchParams.get('open') ?? undefined;
  const openH = openId ? x.ops.get(openId) : undefined;
  const panel = openH && seesHousehold(c, openH) && (leasing || money_) ? householdDrawer(c, openH, base, url.searchParams.get('ptab'), url.searchParams.get('hf') ?? 'all') : '';

  let list = '';
  if (tab === 'team') list = teamSummary(mine, repairs, moneyRows.length, owed.length);
  else if (tab === 'needs') list = queue(c, mine, base, openId, 'Nothing needs you right now. Enjoy it.');
  else if (tab === 'waiting') list = queue(c, theirs, base, openId, 'Nobody owes you anything.');
  else if (tab === 'maintenance') list = `<div class="queue">${repairs.map((a) => `<a class="q" href="/work/${a.woId}">${avatar(a.title)}<div style="min-width:0"><div class="t">${esc(a.title)}</div><div class="d">${esc(a.detail)}</div></div><div class="m">${chip(a.tone === 'bad' ? 'Now' : 'Today', a.tone)}</div>${icon('chevron', 16)}</a>`).join('')}</div>`;
  else list = moneyRows.length ? `<div class="queue">${moneyRows.join('')}</div>` : '<p class="empty">Nothing about money needs you.</p>';

  // The side column: what's coming, so the day has a shape.
  const tours = hs.filter((h) => h.stage === 'tour_booked' && h.tour).sort((a, b) => a.tour!.at.localeCompare(b.tour!.at)).slice(0, 5);
  const moving = hs.filter((h) => h.stage === 'moving_in' || (h.stage === 'lease_sent' && h.lease)).sort((a, b) => a.lease!.startDate.localeCompare(b.lease!.startDate)).slice(0, 5);
  const side = leasing ? `${card(`<div class="eyebrow">Tours coming up</div>${tours.length ? `<ul class="closelist">${tours.map((h) => `<li>${avatar(h.name)}<div style="min-width:0"><a href="${esc(openHref(base, h.id))}"><strong>${esc(h.name)}</strong></a><div class="small muted">${esc(fmtWhen(h.tour!.at))} · ${esc(tourKindLabel(h.tour!.kind))}</div></div></li>`).join('')}</ul>` : '<p class="muted" style="margin:0">No tours booked.</p>'}`)}
    ${card(`<div class="eyebrow">Move-ins coming up</div>${moving.length ? `<ul class="closelist">${moving.map((h) => `<li>${avatar(h.name)}<div style="min-width:0"><a href="${esc(openHref(base, h.id))}"><strong>${esc(h.name)}</strong></a><div class="small muted">${esc(fmtDate(h.lease!.startDate))} · ${esc(unitInfo(x, h.unitId)?.label.replace(', unit', ' ') ?? '')}</div></div></li>`).join('')}</ul>` : '<p class="muted" style="margin:0">None scheduled.</p>'}`)}` : '';

  const brief = morningBrief(c, { mine: leasing ? mine : [...mine, ...bills], tours, moving, owed, fees, repairs, base, openHref });
  const first = userOf(c).name.split(' ')[0];
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const n = mine.length + (money_ ? moneyRows.length : 0) + repairs.length;
  const nowN = mine.filter((t) => t.urgency === 'now').length + repairs.filter((a) => a.tone === 'bad').length;
  const sub = isOwner ? (n ? `${n} thing${n > 1 ? 's are' : ' is'} open across the team${nowN ? `, ${nowN} of them now` : ''}.` : 'Nothing is open across the team.')
    : n ? `${n} thing${n > 1 ? 's' : ''} need${n > 1 ? '' : 's'} you today.` : 'Nothing needs you right now.';
  const body = `${brief}<div class="stats">
    ${stat('Occupancy', `${occ}%`, `${rr.length} homes you look after`, can(c, 'reports.view') ? '/reports' : '')}
    ${leasing ? stat('Homes open to rent', String(open.length), open.length ? `next: ${open[0].label.replace(', unit', '')}` : 'all held', '/homes') : ''}
    ${leasing ? stat('Applications to decide', String(decide), decide ? (can(c, 'screening.decide') ? 'waiting on you' : 'waiting on a manager') : 'none waiting', '/leasing') : ''}
    ${money_ ? stat('Rent owed', money(owed.reduce((s, r) => s + r.b.owedCents, 0)), `${owed.length} households`, '/accounting?tab=receivables') : ''}
  </div>
  <div style="margin-top:22px">${tabs(tabList.map((t) => ({ label: t.label, href: `/?tab=${t.key}`, on: t.key === tab, count: t.count })))}</div>
  <div class="${side ? 'split' : ''}"><div>${list}</div>${side ? `<div>${side}</div>` : ''}</div>`;
  return { body, panel, title: `${hello}, ${first}`, sub };
}

/**
 * A short read of the day, written from the data in plain sentences: what matters most,
 * what's coming, and where to start. In this demo it's written by rules, not a model,
 * so it never says anything the data doesn't support.
 */
export function pipelinePage(c: WebContext, url: URL): { body: string; panel: string } {
  const { x } = c;
  const openId = url.searchParams.get('open') ?? undefined;
  const hs = households(c);
  const cols = PIPELINE.map(({ stage, label }) => {
    const items = hs.filter((h) => h.stage === stage);
    return `<div class="col"><div class="colhead"><span>${esc(label)}</span><span>${items.length}</span></div>${items.map((h) => {
      const t = nextStep(x, h);
      const info = unitInfo(x, h.unitId);
      return `<a class="pcard${t?.who === 'staff' ? ' needs' : ''}${h.id === openId ? ' on' : ''}" href="${openHref('/leasing', h.id)}"><div class="n">${esc(h.name)}</div><div class="u">${esc(info?.label ?? 'No home picked')}</div>${t ? `<div class="s">${t.who === 'staff' ? chip('You', 'teal') : chip('Them', 'gray')} ${esc(t.title.replace(h.name, '').replace(/^\s*with\s*/, '').trim() || t.title)}</div>` : ''}</a>`;
    }).join('') || '<div class="dim small" style="padding:4px">None</div>'}</div>`;
  }).join('');
  const closed = hs.filter((h) => h.stage === 'denied' || h.stage === 'lost');
  const avail = homes(c);
  const unitOpts: [string, string][] = [['', 'Not sure yet'], ...avail.map((a): [string, string] => [a.unitId, `${a.label} (${a.availableFrom <= c.today ? 'now' : fmtDate(a.availableFrom)})`])];
  const addLead = `<details class="card"><summary>+ Add a lead (phone call or walk-in)</summary>${form('add_lead', '', '/leasing', `
    <div class="fields">${field('Name', input('name', { required: true }))}${field('Email', input('email', { type: 'email' }))}${field('Phone', input('phone', { type: 'tel' }))}
    ${field('Came from', select('source', [['Phone', 'Phone call'], ['Walk-in', 'Walk-in'], ['Referral', 'Referral'], ['Zillow', 'Zillow'], ['Apartments.com', 'Apartments.com'], ['Website', 'Our website']]))}
    ${field('Interested in', select('unitId', unitOpts))}${field('Wants to move in', input('desiredMoveIn', { type: 'date' }))}</div>
    <div class="btnrow">${button('Add lead')}</div>`)}</details>`;
  const openH = openId ? x.ops.get(openId) : undefined;
  const panel = openH && seesHousehold(c, openH) ? householdDrawer(c, openH, '/leasing', url.searchParams.get('ptab'), url.searchParams.get('hf') ?? 'all') : '';
  return { panel, body: `${can(c, 'leasing.work') ? addLead : ''}<div class="board">${cols}</div>
  <h2>Closed</h2>${table(['Name', 'Home', 'Outcome'], closed.map((h) => [`<a href="${openHref('/leasing', h.id)}">${esc(h.name)}</a>`, esc(unitInfo(x, h.unitId)?.label ?? ''), h.stage === 'denied' ? chip('Denied, notice sent', 'bad') : chip(h.lostReason ?? 'Lost', 'gray')]), { empty: 'Nobody closed out yet.' })}` };
}


function timeline(c: WebContext, h: Household): string {
  return historyList(history(c, h));
}

export function householdPage(c: WebContext, h: Household, back: string): string {
  const { x } = c;
  const info = unitInfo(x, h.unitId);
  const t = nextStep(x, h);
  const panels: string[] = [];
  const here = `/leasing/${h.id}`;

  if (t) panels.push(card(`<div class="eyebrow small" style="font-weight:700;color:var(--accent);text-transform:uppercase;letter-spacing:.06em">Next step · ${t.who === 'staff' ? 'yours' : 'theirs'}</div><h3 style="margin-top:4px">${esc(t.title)}</h3><p class="muted" style="margin:0">${esc(t.detail)}</p>`, 'next'));

  // Inquiry and tour
  if (h.stage === 'inquiry' || h.stage === 'tour_booked' || h.stage === 'toured') {
    const tourForm = form('book_tour', h.id, here, `<div class="fields">${field('Day and time', input('at', { type: 'datetime-local', value: h.tour?.at ?? `${c.today}T16:00`, required: true }))}
      ${field('Kind of tour', select('kind', [['in_person', 'In person with us'], ['self_guided', 'Self-guided (smart lock + ID check)'], ['video', 'Video call']], h.tour?.kind))}</div>
      <div class="btnrow">${button(h.tour ? 'Move the tour' : 'Book the tour', h.tour ? 'secondary' : 'primary')}</div>`);
    const acts = [
      !h.repliedAt ? form('reply', h.id, here, button('Send reply with tour times')) : '',
      h.stage === 'tour_booked' ? form('tour_done', h.id, here, button('They toured')) : '',
      h.stage === 'tour_booked' ? form('no_show', h.id, here, button('They didn\'t show', 'secondary')) : '',
      h.stage === 'toured' ? `<a class="btn secondary" href="/renter/${h.id}">See their application page</a>` : '',
    ].filter(Boolean).join('');
    const work = can(c, 'leasing.work');
    panels.push(card(`<h3>Tour</h3>${h.tour ? `<p>${chip(h.tour.status === 'done' ? 'Toured' : h.tour.status === 'no_show' ? 'Missed' : 'Booked', h.tour.status === 'done' ? 'good' : h.tour.status === 'no_show' ? 'warn' : 'teal')} ${esc(tourKindLabel(h.tour.kind))}, ${esc(fmtWhen(h.tour.at))}</p>` : '<p class="muted">No tour yet.</p>'}
      ${work && acts ? `<div class="btnrow">${acts}</div>` : ''}${work ? `<details style="margin-top:12px"><summary>${h.tour ? 'Move the tour' : 'Book a tour for them'}</summary>${tourForm}</details>` : ''}`));
  }

  // Application and screening
  if (h.application && h.screening) {
    const a = h.application, s = h.screening;
    const tone = s.decision === 'approve' ? 'good' : s.decision === 'conditional' ? 'warn' : 'bad';
    const words = { approve: 'Meets every rule', conditional: 'Meets the rules only with a condition', deny: 'Doesn\'t meet the rules' }[s.decision];
    let decideBox = '';
    if (h.stage === 'applied' && s.needsReview && !can(c, 'screening.decide')) {
      decideBox = `<p class="small muted" style="margin-top:14px">Waiting on a ${esc(whoCan('screening.decide'))} to decide. Your role sees the result but not the credit and income details.</p>`;
    } else if (h.stage === 'applied' && s.needsReview) {
      decideBox = `<h3 style="margin-top:16px">Your decision</h3>
        ${s.reviewNotes.map((n) => `<p class="flash bad" style="font-weight:400">${esc(n)}</p>`).join('')}
        <div class="grid2">
        ${s.decision !== 'deny' ? form('decide', h.id, here, `<input type="hidden" name="decision" value="conditional">${field('Approve with a condition', select('condition', [['extra_deposit', 'Extra deposit (stays within the NC limit)'], ['guarantor', 'Add a guarantor']]))}<div class="btnrow">${button('Approve with condition')}</div><p class="fhint">Sends the required adverse action notice automatically.</p>`) : ''}
        ${s.decision === 'approve' ? form('decide', h.id, here, `<input type="hidden" name="decision" value="approve"><p class="muted small">Pay stubs look right?</p><div class="btnrow">${button('Approve')}</div>`) : form('decide', h.id, here, `<input type="hidden" name="decision" value="approve">${field('Approve outside the rules', input('reason', { placeholder: 'Why? Kept on file' }))}<div class="btnrow">${button('Approve anyway', 'secondary')}</div>`)}
        </div>${form('decide', h.id, here, `<input type="hidden" name="decision" value="deny"><div class="btnrow">${button('Deny and send notice', 'danger')}</div>`)}`;
    }
    panels.push(card(`<h3>Application and screening</h3>
      <dl class="kv"><dt>People</dt><dd>${esc(a.applicants.map((p) => `${p.name}${p.role === 'co_applicant' ? ' (co-applicant)' : p.role === 'guarantor' ? ' (guarantor)' : ''}`).join(', '))}${a.occupants ? `, plus ${a.occupants} more living there` : ''}</dd>
      ${can(c, 'screening.details') ? `<dt>Income</dt><dd>${money(a.monthlyIncomeCents)} a month${a.employer ? `, ${esc(a.employer)}` : ''} · ${a.incomeCheck === 'payroll_link' ? chip('Verified by payroll link', 'good') : chip('Pay stubs, check them', 'warn')}</dd>
      <dt>Income vs rent</dt><dd>${s.incomeRatio} times</dd><dt>Credit</dt><dd>${s.creditScore}</dd><dt>Evictions</dt><dd>${s.evictionsInLookback ? `${s.evictionsInLookback} in 5 years` : 'None in 5 years'}</dd>` : `<dt>Details</dt><dd class="small muted">Income, credit and rental history are shown only to people who decide applications.</dd>`}
      <dt>Pets</dt><dd>${a.pets.length ? esc(a.pets.map((p) => `${p.kind}${p.weightLbs ? ` (${p.weightLbs} lbs)` : ''}`).join(', ')) : 'None'}</dd><dt>Vehicles</dt><dd>${a.vehicles}</dd>
      <dt>Result</dt><dd>${chip(words, tone)} <span class="dim small">simulated report</span></dd>
      ${s.final ? `<dt>Decision</dt><dd>${esc({ approve: 'Approved', conditional: `Approved with ${s.final.condition === 'guarantor' ? 'a guarantor' : 'an extra deposit'}`, deny: 'Denied' }[s.final.decision])} by ${esc(s.final.by)}${s.final.reason ? `: "${esc(s.final.reason)}"` : ''}</dd>` : ''}</dl>
      ${s.reasons.length && can(c, 'screening.details') ? `<p class="small muted" style="margin-bottom:0">Why: ${esc(s.reasons.join(' '))}</p>` : ''}
      ${decideBox}
      ${s.notice && can(c, 'screening.details') ? `<details style="margin-top:12px"><summary>Adverse action notice that was sent</summary><div class="notice">${esc(s.notice)}</div></details>` : ''}
      <details style="margin-top:10px"><summary>Written screening rules</summary><ul class="small">${CRITERIA_TEXT.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></details>`));
  }

  // Lease
  if (h.stage === 'approved' && !can(c, 'lease.send')) panels.push(card(`<h3>Lease</h3><p class="muted small">Approved. A ${esc(whoCan('lease.send'))} sends the lease.</p>`));
  if (h.stage === 'approved' && can(c, 'lease.send')) {
    const d = leaseDraft(x, h);
    panels.push(card(`<h3>Send the lease</h3>
      <p class="muted small">The documents are picked by rules for this home and household: ${esc(d.packet.map((p) => p.title).join(', '))}.</p>
      ${form('send_lease', h.id, here, `<div class="fields">${field('Move-in date', input('startDate', { type: 'date', value: d.startDate, required: true }))}
        ${field('Monthly rent', input('rent', { value: (d.rentCents / 100).toFixed(2), required: true }))}
        ${field('Security deposit', input('deposit', { value: (d.depositCents / 100).toFixed(2), required: true }), `NC limit for a 12-month lease: ${money(d.capCents)}`)}
        ${field('Length', select('term', [['fixed', '12 months'], ['month_to_month', 'Month to month']]))}</div>
        <div class="btnrow">${button('Send for e-signature')}</div>`)}`));
  }
  if (h.lease) {
    const l = h.lease;
    const signers = l.signers.map((s) => `<li class="checkrow" style="padding:6px 0"><span class="tick${s.signedAt ? ' on' : ''}">${s.signedAt ? '✓' : ''}</span><span>${esc(s.name)} <span class="dim small">${s.role === 'manager' ? 'manager' : s.role.replace('_', '-')}</span></span><span style="margin-left:auto" class="small muted">${s.signedAt ? `signed ${esc(fmtWhen(s.signedAt))}` : s.role === 'manager' ? '' : s.remindedAt ? `reminded ${esc(fmtWhen(s.remindedAt))}` : 'waiting'}</span>
      ${!s.signedAt && s.role !== 'manager' && h.stage === 'lease_sent' && can(c, 'leasing.work') ? form('remind', h.id, here, `<input type="hidden" name="signer" value="${esc(s.name)}">${button('Remind', 'ghost')}`) : ''}</li>`).join('');
    const ready = h.stage === 'lease_sent' && l.signers.every((s) => s.role === 'manager' || s.signedAt);
    const wb = l.writeBackId ? `<p class="small muted">Lease queued to ${esc(systemName(info?.system ?? ''))} so it stays your record of truth. <a href="/connections">See what's waiting to go back</a></p>` : '';
    panels.push(card(`<h3>Lease</h3><dl class="kv"><dt>Home</dt><dd>${esc(info?.label ?? '')}</dd><dt>Dates</dt><dd>${esc(fmtDate(l.startDate))}${l.endDate ? ` to ${esc(fmtDate(l.endDate))}` : ', month to month'}</dd>
      <dt>Rent</dt><dd>${money(l.rentCents)} a month</dd><dt>Deposit</dt><dd>${money(l.depositCents)} <span class="dim small">(NC limit ${money(l.depositCapCents)})</span></dd>
      <dt>Documents</dt><dd>${l.packet.length}: ${esc(l.packet.map((p) => p.title).join(', '))}</dd></dl>
      <h3 style="margin-top:14px">Signatures</h3><ul class="checklist">${signers}</ul>
      ${ready ? (can(c, 'lease.countersign') ? form('countersign', h.id, here, `<div class="btnrow">${button('Countersign and open move-in')}</div>`) : `<p class="small muted">Everyone has signed. Waiting on a ${esc(whoCan('lease.countersign'))} to countersign for the owner.</p>`) : ''}${wb}`));
  }

  // Move-in
  if (h.moveIn) {
    const b = balance(x, h);
    const items = h.moveIn.map((i) => `<li><div class="checkrow"><span class="tick${i.doneAt ? ' on' : ''}">${i.doneAt ? '✓' : ''}</span><span>${esc(i.label)} <span class="dim small">${i.who === 'staff' ? 'you' : 'renter'}</span></span><span class="small muted" style="margin-left:auto">${i.doneAt ? esc(i.detail ?? fmtWhen(i.doneAt)) : ''}</span></div></li>`).join('');
    const renterLeft = h.moveIn.filter((i) => i.who === 'renter' && !i.doneAt).length;
    panels.push(card(`<h3>Move-in ${h.lease ? `· ${esc(fmtDate(h.lease.startDate))}` : ''}</h3><ul class="checklist">${items}</ul>
      ${h.stage === 'moving_in' ? (renterLeft ? `<p class="small muted">Keys unlock once the renter finishes their ${renterLeft} step${renterLeft > 1 ? 's' : ''}. Move-in costs still owed: ${money(b.owedCents)}.</p>` : (can(c, 'keys') ? form('keys', h.id, here, `<div class="btnrow">${button('Hand over keys')}</div>`) : '<p class="small muted">Ready for keys.</p>')) : ''}`));
  }

  if (h.stage === 'resident' && can(c, 'money.view')) {
    const b = balance(x, h);
    panels.push(card(`<h3>Rent</h3><p>${b.owedCents ? `Owes <strong>${money(b.owedCents)}</strong>.` : 'Nothing owed.'} ${h.autopay?.on ? chip('Autopay on', 'good') : chip('No autopay', 'gray')}</p>
      ${h.syncedLeaseId ? `<p class="small muted">Lease and charges come from ${esc(h.source)}. Payments made here are queued back to it.</p>` : ''}<a class="btn secondary" href="/renter/${h.id}">See their portal</a>`));
  }

  if (!['resident', 'denied', 'lost', 'moving_in'].includes(h.stage) && can(c, 'leasing.work')) {
    panels.push(`<details class="card"><summary>Close this lead</summary>${form('lost', h.id, here, `${field('Why', select('reason', [['Rented somewhere else', 'Rented somewhere else'], ['Stopped answering', 'Stopped answering'], ['Wanted a different move-in date', 'Wanted a different move-in date'], ['Over budget', 'Over budget']]))}<div class="btnrow">${button('Close lead', 'secondary')}</div>`)}</details>`);
  }

  const contact = [h.email, h.phone].filter(Boolean).map((v) => esc(v)).join(' · ');
  const header = `<p class="muted" style="margin:-8px 0 12px">${contact} · from ${esc(h.source)} · ${esc(info?.label ?? 'no home picked')}</p>
    ${stepper(RENTER_STEPS, STEP_INDEX[h.stage], { stopped: h.stage === 'denied' || h.stage === 'lost' })}`;
  const repairs = householdRepairs(c, h);
  if (repairs) panels.push(repairs);
  return `${header}<div class="grid3"><div>${panels.join('')}</div><div>${card(`<h3>Timeline</h3>${timeline(c, h)}`)}<p class="small"><a href="${back}">← Back</a></p></div></div>`;
}

export function homesPage(c: WebContext): string {
  const rows = homes(c).map((a) => [
    `<strong>${esc(a.label)}</strong>`, esc([a.beds ? `${a.beds} bed` : '', a.baths ? `${a.baths} bath` : '', a.sqft ? `${a.sqft} sq ft` : ''].filter(Boolean).join(' · ') || '—'),
    esc(money(a.rentCents)), `<strong>${esc(money(a.monthlyTotalCents))}</strong>`, a.availableFrom <= c.today ? chip('Now', 'good') : esc(fmtDate(a.availableFrom)),
    (a.heldBy ? chip(`Held for ${a.heldBy}`, 'indigo') : a.interested ? chip(`${a.interested} interested`, 'teal') : '<span class="dim">No leads yet</span>') + turnChip(c, a.unitId),
  ]);
  return `<p class="muted" style="margin-top:-6px">Empty now, or the lease ends in the next 75 days with nothing lined up. The monthly total includes every required fee (${esc(FEES.monthly.map((f) => `${f.label.toLowerCase()} ${money(f.cents)}`).join(', '))}), so the advertised price is the real price.</p>
    ${table(['Home', 'Size', 'Rent', 'Monthly total', 'Available', 'Status'], rows, { numeric: [2, 3] })}
    <p style="margin-top:14px"><a class="btn secondary" href="/renter/homes">See the listing renters see →</a></p>`;
}

export function rentPage(c: WebContext): string {
  const { x } = c;
  const hs = households(c);
  const owing = hs.map((h) => ({ h, b: balance(x, h) })).filter((r) => r.b.owedCents > 0).sort((a, b) => b.b.owedCents - a.b.owedCents);
  const fees = feeIssues(c);
  const pays = x.ops.payments().filter((p) => hs.some((h) => h.id === p.householdId));
  const byId = new Map(hs.map((h) => [h.id, h]));
  const autopay = hs.filter((h) => h.autopay?.on).length;
  const residents = hs.filter((h) => h.stage === 'resident').length;
  const outbox = new Map((c.store.db.prepare('SELECT id, status FROM outbox').all() as { id: number; status: string }[]).map((r) => [r.id, r.status]));
  return `<div class="stats">${stat('Owed now', money(owing.reduce((s, r) => s + r.b.owedCents, 0)), `${owing.length} households`)}${stat('Paid here', money(pays.reduce((s, p) => s + p.amountCents, 0)), `${pays.length} payments`)}${stat('On autopay', `${autopay} of ${residents}`, 'residents')}${stat('Late fee problems', String(fees.length), 'NC rules', '')}</div>
  ${fees.length ? `<h2>Late fees that break North Carolina's rules</h2><p class="muted small">NC G.S. 42-46: no late fee until rent is ${5} days late, and no more than the greater of $15 or 5% of monthly rent. Fix these in the system that charged them.</p>
    ${table(['Resident', 'Home', 'Charged', 'Fee', 'Limit', 'Problem'], fees.map((f) => [esc(f.residents), esc(f.label), esc(fmtDate(f.date)), esc(money(f.feeCents)), esc(money(f.capCents)), `<span style="white-space:normal">${esc(f.problem)}</span>`]), { numeric: [3, 4] })}` : ''}
  <h2>Who owes</h2>${bulkWrap(c, '/rent', table([...(can(c, 'messages') ? [''] : []), 'Household', 'Home', 'Owed', 'Oldest charge', 'Comes from'], owing.map(({ h, b }) => [...(can(c, 'messages') ? [pick(h, true)] : []), `<a href="${openHref('/residents', h.id)}">${esc(h.name)}</a>`, esc(unitInfo(x, h.unitId)?.label ?? ''), `<strong>${esc(money(b.owedCents))}</strong>`, esc(b.lines[0] ? `${fmtDate(b.lines[0].date)}, ${b.lines[0].description}` : ''), esc([...new Set(b.lines.map((l) => l.from === 'here' ? APP_NAME : l.from))].join(', '))]), { numeric: [can(c, 'messages') ? 3 : 2], empty: 'Nobody owes anything.' }), ['rent_due', 'general'])}
  <h2>Payments made here</h2>${table(['When', 'Household', 'Amount', 'How', 'Sent back to their system'], pays.slice().reverse().map((p) => {
    const st = p.writeBackId ? outbox.get(p.writeBackId) : undefined;
    return [esc(fmtWhen(p.at)), esc(byId.get(p.householdId)?.name ?? ''), esc(money(p.amountCents)), esc(p.method === 'bank' ? 'Bank transfer, free' : p.method === 'card' ? `Card, ${money(p.feeCents)} fee` : `${METHOD_LABEL[p.method]} at the office${p.by ? `, ${p.by}` : ''}`), st === 'pending' ? chip('Waiting to send', 'warn') : st === 'done' ? chip('Sent', 'good') : st === 'kept' ? chip('Kept in HaiRent', 'good') : st === 'failed' ? chip('Needs a file export', 'bad') : chip('—', 'gray')];
  }), { numeric: [2], empty: 'No payments yet. Try paying as a resident in the renter app.' })}
  <h2>The rules this follows</h2>${card(`<ul class="small" style="margin:0;padding-left:18px"><li>Rent is due on the 1st. A late fee can start once rent is 5 days late; the most it can be is the greater of $15 or 5% of rent (${money(ncLateFeeCapCents(150000))} on $1,500 rent).</li><li>Bank transfers are free. Cards carry a ${(FEES.cardFeeRate * 100).toFixed(2)}% fee, shown before the renter pays.</li><li>Payments taken here are queued back to the system that owns the lease, so its ledger stays right.</li></ul>`)}`;
}


/** A checkbox for picking a row to act on several at once. */
const pick = (h: Household, on = false) => `<input type="checkbox" class="pick" name="ids" value="${esc(h.id)}" aria-label="Pick ${esc(h.name)}"${on ? ' checked' : ''}>`;

/** Wraps a table of households so staff can tick several and message them in one go. */
function bulkWrap(c: WebContext, back: string, inner: string, tpls: string[]): string {
  if (!can(c, 'messages')) return inner;
  const opts: [string, string][] = TEMPLATES.filter((t) => tpls.includes(t.key)).map((t) => [t.key, t.label]);
  return form('bulk', '', back, `${inner}<div class="bulkbar" role="region" aria-label="Act on the ones you picked"><label class="check selall"><input type="checkbox" data-all><span>All</span></label><span class="bcount" data-count>Picked</span>
    ${select('template', opts)}<label class="sr" for="bulk-body">Or write your own</label><input class="input" id="bulk-body" name="body" placeholder="Or write your own. {first} and {balance} fill in for each person">
    ${button('Send to everyone picked', 'primary', 'data-busy="Sending"')}</div>`, 'bulkform');
}

export function residentsPage(c: WebContext, url: URL): { body: string; panel: string } {
  const { x } = c;
  const openId = url.searchParams.get('open') ?? undefined;
  const openH = openId ? x.ops.get(openId) : undefined;
  const panel = openH && seesHousehold(c, openH) ? householdDrawer(c, openH, '/residents', url.searchParams.get('ptab'), url.searchParams.get('hf') ?? 'all') : '';
  const hs = households(c).filter((h) => h.stage === 'resident' || h.stage === 'moving_in');
  const showMoney = can(c, 'money.view');
  const bulk = can(c, 'messages');
  const unread = unreadFromRenters(x);
  const rows = hs.map((h) => {
    const b = balance(x, h);
    const n = unread.get(h.id) ?? 0;
    return [...(bulk ? [pick(h)] : []), `<a class="plink" href="${openHref('/residents', h.id)}">${personCell(h.name, unitInfo(x, h.unitId)?.label ?? '')}</a>${n ? ` <span class="newdot" title="${n} unread">${n}</span>` : ''}`, h.stage === 'moving_in' ? chip('Moving in', 'teal') : esc(h.source),
      `<span class="small">${esc([h.phone, h.email].filter(Boolean).join(' · ') || '—')}</span>`,
      ...(showMoney ? [b.owedCents ? `<strong>${esc(money(b.owedCents))}</strong>` : '<span class="dim">$0.00</span>', h.autopay?.on ? chip('On', 'good') : '<span class="dim">Off</span>'] : []),
      `<a href="/renter/${h.id}">Their portal →</a>`];
  });
  const owing = hs.filter((h) => balance(x, h).owedCents > 0).length;
  const noAuto = hs.filter((h) => h.stage === 'resident' && !h.autopay?.on).length;
  const hint = bulk ? `<p class="small muted" style="margin:0 0 10px">Tick people to message several at once.${showMoney ? ` ${owing} owe money and ${noAuto} aren't on autopay.` : ''}</p>` : '';
  return { panel, body: hint + bulkWrap(c, '/residents', table([...(bulk ? [''] : []), 'Household', 'From', 'Contact', ...(showMoney ? ['Owes', 'Autopay'] : []), ''], rows, { numeric: showMoney ? [bulk ? 4 : 3] : [] }), ['rent_due', 'autopay', 'move_in', 'general']) };
}

export function unitCount(c: WebContext): number { return c.store.all<Unit>('unit').length; }
