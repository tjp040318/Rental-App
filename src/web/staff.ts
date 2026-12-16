// Staff side: what needs doing today, the leasing pipeline, each household's file,
// available homes, rent, and residents.
import type { WebContext } from './context.ts';
import { can, households, homes, feeIssues, seesPropName, userOf } from './context.ts';
import { whoCan } from '../auth/roles.ts';
import { esc, card, chip, stat, table, form, button, field, input, select, stepper, APP_NAME } from './ui.ts';
import {
  availability, nextStep, balance, lateFeeIssues, unitInfo, money, fmtDate, fmtWhen, tourKindLabel, leaseDraft, systemName,
} from '../ops/leasing.ts';
import type { Todo } from '../ops/leasing.ts';
import { PIPELINE, RENTER_STEPS } from '../ops/types.ts';
import type { Household, Stage } from '../ops/types.ts';
import { CRITERIA_TEXT, FEES, ncLateFeeCapCents } from '../ops/rules.ts';
import { householdRepairs, workAlerts } from './work.ts';
import { rentRoll } from '../product/reports.ts';
import type { Unit } from '../model.ts';

const urgencyChip = (u: Todo['urgency']) => u === 'now' ? chip('Now', 'bad') : u === 'today' ? chip('Today', 'warn') : chip('Soon', 'gray');

function todoList(todos: Todo[], empty: string): string {
  if (!todos.length) return `<p class="empty">${esc(empty)}</p>`;
  return `<div class="list">${todos.map((t) => `<a class="todo" href="${t.href}">${urgencyChip(t.urgency)}<div><div class="t">${esc(t.title)}</div><div class="d">${esc(t.detail)}</div></div><span class="go">Open →</span></a>`).join('')}</div>`;
}

const ORDER = { now: 0, today: 1, soon: 2 } as const;

export function todayPage(c: WebContext): string {
  const { x } = c;
  const hs = can(c, 'leasing.view') ? households(c) : [];
  const money_ = can(c, 'money.view');
  const todos = hs.map((h) => nextStep(x, h)).filter((t): t is Todo => !!t).sort((a, b) => ORDER[a.urgency] - ORDER[b.urgency]);
  // A decision or countersignature only shows as "yours" to someone who can do it.
  const mineOk = (t: Todo) => (!/^Decide on/.test(t.title) || can(c, 'screening.decide')) && (!/^Countersign/.test(t.title) || can(c, 'lease.countersign'));
  const mine = todos.filter((t) => t.who === 'staff' && mineOk(t));
  const theirs = todos.filter((t) => t.who === 'renter' || (t.who === 'staff' && !mineOk(t)));
  const owed = money_ ? households(c).filter((h) => h.stage === 'resident').map((h) => ({ h, b: balance(x, h) })).filter((r) => r.b.owedCents > 0) : [];
  const fees = money_ ? feeIssues(c) : [];
  const rr = rentRoll(c.store).filter((r) => seesPropName(c)(r.property));
  const occ = rr.length ? Math.round((rr.filter((r) => r.status.startsWith('occupied')).length / rr.length) * 100) : 0;
  const open = homes(c).filter((a) => !a.heldBy);
  const decide = hs.filter((h) => h.stage === 'applied' && h.screening?.needsReview).length;

  const repairs = workAlerts(c);
  const alerts: string[] = [];
  if (fees.length) alerts.push(`<a class="todo" href="/rent">${chip('Fix', 'bad')}<div><div class="t">${fees.length === 1 ? 'A late fee breaks' : `${fees.length} late fees break`} North Carolina's rules</div><div class="d">${esc(fees.map((f) => `${f.residents}, ${money(f.feeCents)}`).join('; '))}. The limit is the greater of $15 or 5% of rent.</div></div><span class="go">Open →</span></a>`);
  if (owed.length) alerts.push(`<a class="todo" href="/rent">${chip('Rent', 'warn')}<div><div class="t">${owed.length} households owe ${money(owed.reduce((s, r) => s + r.b.owedCents, 0))}</div><div class="d">Biggest: ${esc(owed.sort((a, b) => b.b.owedCents - a.b.owedCents).slice(0, 2).map((r) => `${r.h.name} ${money(r.b.owedCents)}`).join(', '))}</div></div><span class="go">Open →</span></a>`);

  return `<div class="stats">
    ${stat('Occupancy', `${occ}%`, `${rr.length} homes you look after`, can(c, 'reports.view') ? '/reports' : '')}
    ${can(c, 'leasing.view') ? stat('Homes open to rent', String(open.length), open.length ? `next: ${open[0].label.replace(', unit', '')}` : 'all held', '/homes') : ''}
    ${can(c, 'leasing.view') ? stat('Applications to decide', String(decide), decide ? (can(c, 'screening.decide') ? 'waiting on you' : 'waiting on a manager') : 'none waiting', '/leasing') : ''}
    ${money_ ? stat('Rent owed', money(owed.reduce((s, r) => s + r.b.owedCents, 0)), `${owed.length} households`, '/rent') : ''}
  </div>
  <div class="grid2">
    <div><h2>Needs you</h2>${todoList(mine, 'Nothing needs you right now.')}${repairs.length ? `<h2>Maintenance</h2><div class="list">${repairs.map((a) => `<a class="todo" href="/work/${a.woId}">${chip(a.tone === 'bad' ? 'Now' : 'Today', a.tone)}<div><div class="t">${esc(a.title)}</div><div class="d">${esc(a.detail)}</div></div><span class="go">Open →</span></a>`).join('')}</div>` : ''}${alerts.length ? `<h2>Money</h2><div class="list">${alerts.join('')}</div>` : ''}</div>
    ${can(c, 'leasing.view') ? `<div><h2>Waiting on renters</h2>${todoList(theirs, 'Nobody owes you anything.')}</div>` : ''}
  </div>`;
}

export function pipelinePage(c: WebContext): string {
  const { x } = c;
  const hs = households(c);
  const cols = PIPELINE.map(({ stage, label }) => {
    const items = hs.filter((h) => h.stage === stage);
    return `<div class="col"><div class="colhead"><span>${esc(label)}</span><span>${items.length}</span></div>${items.map((h) => {
      const t = nextStep(x, h);
      const info = unitInfo(x, h.unitId);
      return `<a class="pcard${t?.who === 'staff' ? ' needs' : ''}" href="/leasing/${h.id}"><div class="n">${esc(h.name)}</div><div class="u">${esc(info?.label ?? 'No home picked')}</div>${t ? `<div class="s">${t.who === 'staff' ? chip('You', 'teal') : chip('Them', 'gray')} ${esc(t.title.replace(h.name, '').replace(/^\s*with\s*/, '').trim() || t.title)}</div>` : ''}</a>`;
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
  return `${can(c, 'leasing.work') ? addLead : ''}<div class="board">${cols}</div>
  <h2>Closed</h2>${table(['Name', 'Home', 'Outcome'], closed.map((h) => [`<a href="/leasing/${h.id}">${esc(h.name)}</a>`, esc(unitInfo(x, h.unitId)?.label ?? ''), h.stage === 'denied' ? chip('Denied, notice sent', 'bad') : chip(h.lostReason ?? 'Lost', 'gray')]), { empty: 'Nobody closed out yet.' })}`;
}

export const STEP_INDEX: Record<Stage, number> = { inquiry: 0, tour_booked: 0, toured: 1, applied: 2, approved: 3, lease_sent: 3, moving_in: 4, resident: 5, denied: 2, lost: 0 };

function timeline(c: WebContext, h: Household): string {
  const ev = c.x.ops.events(h.id).reverse();
  return `<ul class="timeline">${ev.map((e) => `<li class="${e.who}"><div class="when">${esc(fmtWhen(e.at))} · ${e.who === 'renter' ? 'Renter' : e.who === 'staff' ? 'Staff' : 'System'}</div><div class="what">${esc(e.text)}</div></li>`).join('')}</ul>`;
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
    a.heldBy ? chip(`Held for ${a.heldBy}`, 'indigo') : a.interested ? chip(`${a.interested} interested`, 'teal') : '<span class="dim">No leads yet</span>',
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
  <h2>Who owes</h2>${table(['Household', 'Home', 'Owed', 'Oldest charge', 'Comes from'], owing.map(({ h, b }) => [`<a href="/leasing/${h.id}">${esc(h.name)}</a>`, esc(unitInfo(x, h.unitId)?.label ?? ''), `<strong>${esc(money(b.owedCents))}</strong>`, esc(b.lines[0] ? `${fmtDate(b.lines[0].date)}, ${b.lines[0].description}` : ''), esc([...new Set(b.lines.map((l) => l.from === 'here' ? APP_NAME : l.from))].join(', '))]), { numeric: [2], empty: 'Nobody owes anything.' })}
  <h2>Payments made here</h2>${table(['When', 'Household', 'Amount', 'How', 'Sent back to their system'], pays.slice().reverse().map((p) => {
    const st = p.writeBackId ? outbox.get(p.writeBackId) : undefined;
    return [esc(fmtWhen(p.at)), esc(byId.get(p.householdId)?.name ?? ''), esc(money(p.amountCents)), esc(p.method === 'bank' ? 'Bank transfer, free' : `Card, ${money(p.feeCents)} fee`), st === 'pending' ? chip('Waiting to send', 'warn') : st === 'done' ? chip('Sent', 'good') : st === 'failed' ? chip('Needs a file export', 'bad') : chip('—', 'gray')];
  }), { numeric: [2], empty: 'No payments yet. Try paying as a resident in the renter app.' })}
  <h2>The rules this follows</h2>${card(`<ul class="small" style="margin:0;padding-left:18px"><li>Rent is due on the 1st. A late fee can start once rent is 5 days late; the most it can be is the greater of $15 or 5% of rent (${money(ncLateFeeCapCents(150000))} on $1,500 rent).</li><li>Bank transfers are free. Cards carry a ${(FEES.cardFeeRate * 100).toFixed(2)}% fee, shown before the renter pays.</li><li>Payments taken here are queued back to the system that owns the lease, so its ledger stays right.</li></ul>`)}`;
}


export function residentsPage(c: WebContext): string {
  const { x } = c;
  const hs = households(c).filter((h) => h.stage === 'resident' || h.stage === 'moving_in');
  const showMoney = can(c, 'money.view');
  return table(['Household', 'Home', 'From', 'Contact', ...(showMoney ? ['Owes', 'Autopay'] : []), ''], hs.map((h) => {
    const b = balance(x, h);
    return [`<a href="/leasing/${h.id}">${esc(h.name)}</a>`, esc(unitInfo(x, h.unitId)?.label ?? ''), h.stage === 'moving_in' ? chip('Moving in', 'teal') : esc(h.source),
      `<span class="small">${esc([h.phone, h.email].filter(Boolean).join(' · ') || '—')}</span>`,
      ...(showMoney ? [b.owedCents ? `<strong>${esc(money(b.owedCents))}</strong>` : '<span class="dim">$0.00</span>', h.autopay?.on ? chip('On', 'good') : '<span class="dim">Off</span>'] : []),
      `<a href="/renter/${h.id}">Their portal →</a>`];
  }), { numeric: showMoney ? [4] : [] });
}

export function unitCount(c: WebContext): number { return c.store.all<Unit>('unit').length; }
