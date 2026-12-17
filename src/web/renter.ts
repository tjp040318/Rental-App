// Renter side: one page per household that always shows where they are and the
// one thing to do next. Built for a phone.
import type { WebContext } from './context.ts';
import { esc, card, chip, form, button, field, input, select, overlay, icon } from './ui.ts';
import { availability, balance, unitInfo, money, fmtDate, fmtWhen, tourKindLabel, METHOD_LABEL } from '../ops/leasing.ts';
import { RENTER_STEPS } from '../ops/types.ts';
import type { Household } from '../ops/types.ts';
import { CRITERIA_TEXT, FEES, cardFeeCents, fullMonthlyCents, proratedRentCents, addDays } from '../ops/rules.ts';
import { STEP_INDEX } from './panel.ts';
import { repairsCard } from './work.ts';
import { unreadForRenter } from './messages.ts';
import { currentLease, TERM_LABEL } from '../ops/renewals.ts';
import type { RenewalTerm } from '../ops/renewals.ts';
import { statementDue, finalDue } from '../ops/moveout.ts';
import { MOVE_OUT } from '../ops/rules.ts';
import { statementTable } from './moveouts.ts';

export function pickerPage(c: WebContext): string {
  const hs = c.x.ops.all();
  const group = (title: string, list: Household[]) => list.length ? `<h2>${esc(title)}</h2><div class="list">${list.map((h) => {
    const info = unitInfo(c.x, h.unitId);
    return `<a class="todo" href="/renter/${h.id}"><div><div class="t">${esc(h.name)}</div><div class="d">${esc(info?.label ?? 'Looking')}</div></div><span class="go">View as →</span></a>`;
  }).join('')}</div>` : '';
  return `<p class="hello">Pick someone to see their view</p><p class="muted">Everyone here is made up. In the real app each renter signs in and sees only their own page.</p>
    ${card(`<h3>Looking for a place?</h3><p class="muted" style="margin-top:0">See open homes with the full monthly price and book a tour in a minute, day or night.</p><a class="btn primary big" href="/renter/homes">Find a home</a>`)}
    ${group('Looking and applying', hs.filter((h) => ['inquiry', 'tour_booked', 'toured', 'applied', 'approved', 'lease_sent', 'denied'].includes(h.stage)))}
    ${group('Moving in', hs.filter((h) => h.stage === 'moving_in'))}
    ${group('Residents', hs.filter((h) => h.stage === 'resident'))}
    ${group('Moved out', hs.filter((h) => h.stage === 'moved_out'))}`;
}

function tourSlots(today: string): [string, string][] {
  const out: [string, string][] = [];
  for (let d = 1; d <= 6; d++) {
    const day = addDays(today, d);
    for (const t of ['10:00', '13:00', '16:30', '18:00']) out.push([`${day}T${t}`, fmtWhen(`${day}T${t}`)]);
  }
  return out;
}
const KINDS: [string, string][] = [['self_guided', 'Self-guided: we text you a door code after a quick ID check'], ['in_person', 'In person with our leasing team'], ['video', 'Video call']];

function radios(name: string, options: [string, string][], checked: string): string {
  return `<div class="radio">${options.map(([v, l]) => `<label><input type="radio" name="${name}" value="${esc(v)}"${v === checked ? ' checked' : ''}><span>${esc(l)}</span></label>`).join('')}</div>`;
}

export function homesListing(c: WebContext): string {
  const homes = availability(c.x).filter((a) => !a.heldBy);
  if (!homes.length) return '<p class="empty">No homes open right now.</p>';
  return `<p class="hello">Open homes</p><p class="muted">Every price below is the full monthly cost: rent plus required fees. No surprises later.</p>` +
    homes.map((a) => card(`<div class="home"><div class="dim small">${esc(a.property)}</div><h3 style="margin:0">${esc(a.label.split(', ').slice(1).join(', ').replace(/^unit/, 'Unit'))} · ${esc([a.beds ? `${a.beds} bed` : '', a.baths ? `${a.baths} bath` : '', a.sqft ? `${a.sqft} sq ft` : ''].filter(Boolean).join(' · '))}</h3>
      <div class="price">${esc(money(a.monthlyTotalCents))}<span class="muted small" style="font-weight:400"> a month all in</span></div>
      <div class="small muted">${esc(money(a.rentCents))} rent + ${esc(FEES.monthly.map((f) => `${money(f.cents)} ${f.label.toLowerCase()}`).join(' + '))} · ${a.availableFrom <= c.today ? 'Available now' : `Available ${esc(fmtDate(a.availableFrom))}`}</div></div>
      <details style="margin-top:12px"><summary>Book a tour</summary>${form('book_new', '', '/renter/homes', `<input type="hidden" name="unitId" value="${esc(a.unitId)}">
        ${field('Your name', input('name', { required: true }))}${field('Email', input('email', { type: 'email' }))}${field('Phone', input('phone', { type: 'tel' }), 'For the tour reminder text. Email or phone is fine.')}
        ${field('When', select('at', tourSlots(c.today)))}${radios('kind', KINDS, 'self_guided')}
        ${button('Book my tour', 'primary', 'style="width:100%;justify-content:center"')}`)}</details>`)).join('');
}

function nextCard(eyebrow: string, title: string, body: string): string {
  return card(`<div class="eyebrow">${esc(eyebrow)}</div><h3 style="font-size:17px">${esc(title)}</h3>${body}`, 'next');
}

function applicationForm(c: WebContext, h: Household): string {
  const info = unitInfo(c.x, h.unitId);
  const homes = availability(c.x).filter((a) => !a.heldBy || a.unitId === h.unitId);
  const fee = money(FEES.applicationPerAdultCents);
  return `${form('apply', h.id, `/renter/${h.id}`, `
    <p class="muted small" style="margin-top:0">Takes about 5 minutes. Application fee: ${fee} per adult, paid when you send it (simulated). Nothing else is due until you sign a lease.</p>
    ${field('Home', select('unitId', homes.map((a): [string, string] => [a.unitId, `${a.label} · ${money(a.monthlyTotalCents)}/mo all in`]), info?.unit.id))}
    ${field('When do you want to move in?', input('desiredMoveIn', { type: 'date', value: h.desiredMoveIn ?? '' }))}
    <h3 style="margin-top:6px">Who's moving in</h3><p class="small muted" style="margin-top:0">Every adult on the lease applies. Add them here and they'll get a link to sign later; they don't fill in a second form.</p>
    <div class="fields">${field('Second adult (optional)', input('co1', { placeholder: 'Full name' }))}${field('Their email', input('co1email', { type: 'email' }))}</div>
    ${field('Children or others living there', input('occupants', { type: 'number', value: '0', min: '0' }))}
    <h3 style="margin-top:6px">Income</h3>
    ${field('Household income before taxes, per month', input('income', { placeholder: 'e.g. 5,500', required: true }), info ? `Rent here is ${money(info.rentCents)}, so the rule is about ${money(info.rentCents * 3)} a month.` : '')}
    ${field('Employer', input('employer'))}
    ${radios('incomeCheck', [['payroll_link', 'Connect my payroll account: verified in seconds (simulated)'], ['documents', 'Upload pay stubs instead: a person checks them, which takes longer']], 'payroll_link')}
    <details style="margin-bottom:10px"><summary>Add a guarantor (optional)</summary><div class="fields">${field('Guarantor name', input('guarantor'))}${field('Guarantor email', input('guarantorEmail', { type: 'email' }))}</div></details>
    <h3>Pets and parking</h3>
    <div class="fields">${field('Pet', select('pet', [['', 'No pets'], ['Cat', 'Cat'], ['Dog', 'Dog'], ['Other', 'Other']]))}${field('Pet weight (lbs)', input('petWeight', { type: 'number', min: '0' }))}${field('Vehicles', input('vehicles', { type: 'number', value: '1', min: '0' }))}</div>
    ${FEES.petFeeCents ? `<p class="small muted" style="margin-top:-4px">Pets have a one-time ${money(FEES.petFeeCents)} fee, due at move-in.</p>` : ''}
    <details style="margin-bottom:10px"><summary>How we decide (the same rules for everyone)</summary><ul class="small">${CRITERIA_TEXT.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></details>
    <label class="check"><input type="checkbox" name="consent" value="yes"><span class="small">I agree to a credit and rental history check for everyone listed. <span class="dim">(Simulated: no real check runs, and no Social Security number is asked for here. A real screening partner would collect it on their own secure page.)</span></span></label>
    ${button(`Send application and pay ${fee}`, 'primary', 'style="width:100%;justify-content:center;margin-top:6px"')}`)}`;
}

export function renterHome(c: WebContext, h: Household): string {
  const { x } = c;
  const info = unitInfo(x, h.unitId);
  const first = h.name.split(' ')[0];
  const parts: string[] = [];
  const here = `/renter/${h.id}`;
  const more: More[] = [];
  parts.push(hero(h, first, info?.label));

  const b = balance(x, h);
  switch (h.stage) {
    case 'inquiry':
    case 'tour_booked':
    case 'toured': {
      if (h.stage === 'tour_booked' && h.tour) {
        parts.push(nextCard('Your tour', fmtWhen(h.tour.at), `<p class="muted">${esc(tourKindLabel(h.tour.kind))} at ${esc(info?.label ?? '')}. ${h.tour.kind === 'self_guided' ? 'We\'ll text your door code 15 minutes before.' : 'We\'ll text you a reminder the day before.'}</p>
          <details><summary>Change the time</summary>${form('book_tour', h.id, here, `${field('New time', select('at', tourSlots(c.today)))}${radios('kind', KINDS, h.tour.kind)}${button('Move my tour')}`)}</details>`));
        parts.push(card(`<h3>Ready to apply?</h3><p class="muted" style="margin-top:0">You can apply before or after your tour.</p><details><summary>Start my application</summary>${applicationForm(c, h)}</details>`));
      } else if (h.stage === 'toured') {
        parts.push(nextCard('Next step', 'Apply for your home', `<p class="muted">Thanks for touring. Apply now and you'll usually have an answer in minutes.</p>`));
        parts.push(card(applicationForm(c, h)));
      } else {
        parts.push(nextCard('Next step', 'Book a tour', form('book_tour', h.id, here, `${field('When', select('at', tourSlots(c.today)))}${radios('kind', KINDS, 'self_guided')}${button('Book my tour', 'primary', 'style="width:100%;justify-content:center"')}`)));
        parts.push(card(`<details><summary>Or apply now, without a tour</summary>${applicationForm(c, h)}</details>`));
      }
      break;
    }
    case 'applied':
      parts.push(nextCard('Application', 'We\'re reviewing it', `<p class="muted">Your screening is done and a manager is looking at it. You'll hear back within one business day by text and email.</p>`));
      if (h.application) more.push({ id: 'application', icon: 'doc', title: 'Your application', sub: `Sent for ${info?.label.split(', ')[1]?.replace(/^unit/, 'Unit') ?? 'your home'}`, body: `<table class="lines"><tr><td>People</td><td class="num">${esc(h.application.applicants.map((p) => p.name).join(', '))}</td></tr><tr><td>Pets</td><td class="num">${esc(h.application.pets.map((p) => p.kind).join(', ') || 'None')}</td></tr><tr><td>Vehicles</td><td class="num">${h.application.vehicles}</td></tr><tr><td>Income check</td><td class="num">${h.application.incomeCheck === 'payroll_link' ? 'Payroll link' : 'Pay stubs'}</td></tr></table>` });
      break;
    case 'approved': {
      const cond = h.screening?.final?.decision === 'conditional';
      parts.push(nextCard('You\'re approved', cond ? 'Approved, with one condition' : `${info?.label.split(', ')[1]?.replace(/^unit/, 'Unit') ?? 'Your home'} is held for you`, `<p class="muted">${cond ? `We can approve you with ${h.screening!.final!.condition === 'guarantor' ? 'a guarantor' : 'an extra deposit'}. ` : ''}Your lease is being prepared; you'll get a link to sign it here.</p>
        ${h.screening?.notice ? `<details><summary>Why there's a condition (your rights)</summary><div class="notice">${esc(h.screening.notice)}</div></details>` : ''}`));
      break;
    }
    case 'denied':
      parts.push(nextCard('Application', 'We couldn\'t approve this application', `<p class="muted">This notice explains why and what you can do. You can get a free copy of your report and dispute anything that's wrong.</p><div class="notice">${esc(h.screening?.notice ?? '')}</div>`));
      break;
    case 'lease_sent': {
      const l = h.lease!;
      const unsigned = l.signers.filter((s) => s.role !== 'manager' && !s.signedAt);
      const pro = proratedRentCents(l.rentCents, l.startDate);
      const moveInCost = l.depositCents + pro + FEES.adminCents + (h.application?.pets.length ? FEES.petFeeCents : 0);
      parts.push(nextCard('Next step', unsigned.length ? 'Review and sign your lease' : 'Signed. Waiting on the manager', unsigned.length ? `<p class="muted">Everyone on the lease signs here. ${unsigned.length > 1 || unsigned[0].name !== h.name ? `Still to sign: ${esc(unsigned.map((s) => s.name).join(', '))}.` : ''}</p><p class="small" style="margin:0"><a href="#s-costs">See what it costs</a> · <a href="#s-docs">Read the documents</a></p>` : '<p class="muted">You\'re all set. We\'ll countersign and open your move-in checklist.</p>'));
      more.push({ id: 'costs', icon: 'pay', title: 'What it costs', sub: 'Every month, and before you get keys', value: money(moveInCost), body: `<h3>Every month</h3><table class="lines"><tr><td>Home</td><td class="num">${esc(info?.label ?? '')}</td></tr><tr><td>Dates</td><td class="num">${esc(fmtDate(l.startDate))} to ${esc(fmtDate(l.endDate))}</td></tr>
        <tr><td>Rent</td><td class="num">${money(l.rentCents)}</td></tr>${FEES.monthly.map((f) => `<tr><td>${esc(f.label)}</td><td class="num">${money(f.cents)}</td></tr>`).join('')}<tr class="total"><td>Every month, all in</td><td class="num">${money(fullMonthlyCents(l.rentCents))}</td></tr></table>
        <h3 style="margin-top:16px">Due before you get keys</h3><table class="lines"><tr><td>Security deposit (you get it back, minus any damage, within 30 days of moving out)</td><td class="num">${money(l.depositCents)}</td></tr>
        <tr><td>First month's rent${pro !== l.rentCents ? `, only the days you live there in ${esc(fmtDate(l.startDate).split(' ')[0])}` : ''}</td><td class="num">${money(pro)}</td></tr><tr><td>Admin fee (one time)</td><td class="num">${money(FEES.adminCents)}</td></tr>
        ${h.application?.pets.length ? `<tr><td>Pet fee (one time)</td><td class="num">${money(FEES.petFeeCents)}</td></tr>` : ''}<tr class="total"><td>Total</td><td class="num">${money(moveInCost)}</td></tr></table>` });
      more.push(leaseSheet(h, info?.label ?? ''), docsSheet(h));
      if (unsigned.length) parts.push(card(`<h3>Sign</h3>${form('sign', h.id, here, `${field('Who is signing', select('signer', unsigned.map((s): [string, string] => [s.name, s.name])))}${field('Type your full name', input('typed', { required: true }))}
        <label class="check"><input type="checkbox" name="agree" value="yes"><span class="small">I've read the lease and the documents above, and I agree to sign electronically.</span></label>${button('Sign lease', 'primary', 'style="width:100%;justify-content:center"')}`)}`));
      break;
    }
    case 'moving_in': {
      const open = h.moveIn!.filter((i) => !i.doneAt && i.who === 'renter');
      parts.push(nextCard(`Move-in · ${fmtDate(h.lease!.startDate)}`, open.length ? `${open.length} thing${open.length > 1 ? 's' : ''} left before your keys` : 'All done. Your keys are ready', open.length ? '<p class="muted">Finish these and your keys unlock. No last-minute paperwork at the office.</p>' : '<p class="muted">Pick them up at the leasing office, or we\'ll meet you at your door.</p>'));
      const item = (key: string) => h.moveIn!.find((i) => i.key === key)!;
      const row = (key: string, body: string) => {
        const i = item(key);
        return `<li><div class="checkrow"><span class="tick${i.doneAt ? ' on' : ''}">${i.doneAt ? '✓' : ''}</span><strong>${esc(i.label)}</strong></div>${i.doneAt ? `<div class="small muted" style="margin-left:32px">${esc(i.detail ?? 'Done')}</div>` : `<div style="margin:8px 0 0 32px">${body}</div>`}</li>`;
      };
      more.push(leaseSheet(h, info?.label ?? ''), docsSheet(h));
      parts.push(card(`<ul class="checklist">
        ${row('funds', `${payBox(h, b.owedCents, here)}`)}
        ${row('insurance', form('item', h.id, here, `<input type="hidden" name="key" value="insurance">${field('Insurance company and policy number', input('detail', { placeholder: 'e.g. Example Mutual, policy 12345' }))}<p class="small muted" style="margin-top:-6px">Any company is fine. Coverage needs to start by move-in day.</p>${button('Add insurance', 'secondary')}`))}
        ${row('electric', form('item', h.id, here, `<input type="hidden" name="key" value="electric">${field('Electric company and confirmation number', input('detail', { placeholder: 'e.g. Duke Energy, conf. 778812' }))}${button('Done', 'secondary')}`))}
        ${row('inspection', form('item', h.id, here, `<input type="hidden" name="key" value="inspection">${['Kitchen', 'Bathroom', 'Living room', 'Bedrooms', 'Floors and walls'].map((r) => field(r, input(`room_${r}`, { placeholder: 'Looks good, or what you see' }))).join('')}<p class="small muted" style="margin-top:-6px">In the real app you'd add photos too. This record protects your deposit when you move out.</p>${button('Save condition report', 'secondary')}`))}
        <li><div class="checkrow"><span class="tick${item('keys').doneAt ? ' on' : ''}">${item('keys').doneAt ? '✓' : ''}</span><strong>Get your keys</strong></div><div class="small muted" style="margin-left:32px">${open.length ? 'Unlocks when everything above is done.' : 'Ready.'}</div></li>
      </ul>`));
      break;
    }
    case 'resident': {
      const rn = renewalCard(c, h, here);
      if (rn.card) parts.push(rn.card);
      if (rn.more) more.push(rn.more);
      parts.push(nextCard(b.owedCents ? 'Balance due' : 'You\'re all paid up', b.owedCents ? money(b.owedCents) : 'Nothing due', b.owedCents ? payBox(h, b.owedCents, here) : `<p class="muted">Rent is due on the 1st. ${h.autopay?.on ? 'Autopay will pay it.' : 'Turn on autopay so you never think about it.'}</p>`));
      more.push({ id: 'balance', icon: 'pay', title: 'Your balance', sub: b.owedCents ? 'What makes up what you owe' : 'Nothing open right now', value: money(b.owedCents), body: `${b.lines.length ? `<table class="lines">${b.lines.map((l) => `<tr><td>${esc(fmtDate(l.date))} · ${esc(l.description)}</td><td class="num">${money(l.openCents)}</td></tr>`).join('')}${b.paidHereCents ? `<tr><td>Paid here</td><td class="num">-${money(b.paidHereCents)}</td></tr>` : ''}<tr class="total"><td>Balance</td><td class="num">${money(b.owedCents)}</td></tr></table>` : '<p class="muted">You\'re all paid up.</p>'}${b.owedCents ? `<div style="margin-top:14px">${payBox(h, b.owedCents, here)}</div>` : ''}` });
      more.push({ id: 'autopay', icon: 'today', title: 'Autopay', sub: h.autopay?.on ? `Pays rent on the 1st by ${h.autopay.method === 'bank' ? 'bank transfer' : 'card'}` : 'Off. Turn it on and never think about rent', value: h.autopay?.on ? 'On' : 'Off', body: `${h.autopay?.on ? `<p class="muted" style="margin-top:0">On: pays your rent on the 1st by ${h.autopay.method === 'bank' ? 'bank transfer (free)' : 'card'}.</p>${form('autopay', h.id, here, `<input type="hidden" name="on" value="no">${button('Turn off', 'secondary')}`)}` :
        `<p class="muted" style="margin-top:0">Pays your rent on the 1st. You'll get a reminder 3 days before.</p>${form('autopay', h.id, here, `<input type="hidden" name="on" value="yes">${radios('method', [['bank', 'Bank transfer: free'], ['card', `Card: ${(FEES.cardFeeRate * 100).toFixed(2)}% fee each month`]], 'bank')}${button('Turn on autopay')}`)}`}` });
      const pays = x.ops.payments(h.id);
      more.push({ id: 'payments', icon: 'accounting', title: 'Payment history', sub: pays.length ? `${pays.length} payment${pays.length > 1 ? 's' : ''} made here` : 'Payments you make here show up here', body: pays.length ? `<table class="lines">${pays.slice().reverse().map((p) => `<tr><td>${esc(fmtWhen(p.at))} · ${esc(METHOD_LABEL[p.method])}${p.status === 'processing' ? ' <span class="chip gray">Processing</span>' : ''}</td><td class="num">${money(p.amountCents + p.feeCents)}</td></tr>`).join('')}</table>` : '<p class="muted">No payments yet.</p>' });
      if (h.lease) more.push(leaseSheet(h, info?.label ?? ''), docsSheet(h));
      parts.push(repairsCard(c, h));
      break;
    }
    case 'moved_out': {
      const mo = moveOutCards(c, h, here);
      parts.push(...mo.cards);
      more.push(...mo.more);
      if (b.owedCents) parts.push(nextCard('Balance due', money(b.owedCents), payBox(h, b.owedCents, here)));
      break;
    }
    case 'lost':
      parts.push(card('<p class="muted" style="margin:0">This search is closed. Find a home any time to start again.</p><a class="btn secondary" href="/renter/homes">Find a home</a>'));
  }
  if (info && !['resident', 'moved_out', 'lost'].includes(h.stage)) more.push({ id: 'home', icon: 'homes', title: 'Your home', sub: info.label, value: `${money(fullMonthlyCents(h.lease?.rentCents ?? info.rentCents))}/mo`, body: `<table class="lines"><tr><td>Home</td><td class="num">${esc(info.label)}</td></tr><tr><td>Rent</td><td class="num">${money(h.lease?.rentCents ?? info.rentCents)}</td></tr>${FEES.monthly.map((f) => `<tr><td>${esc(f.label)}</td><td class="num">${money(f.cents)}</td></tr>`).join('')}<tr class="total"><td>Every month, all in</td><td class="num">${money(fullMonthlyCents(h.lease?.rentCents ?? info.rentCents))}</td></tr></table><p class="small muted">The price you see is the price you pay. No fees show up later.</p>` });
  if (['inquiry', 'tour_booked', 'toured', 'applied', 'denied'].includes(h.stage)) more.push({ id: 'rules', icon: 'doc', title: 'How we decide', sub: 'The same written rules for everyone', body: `<ul class="small">${CRITERIA_TEXT.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` });
  more.push({ id: 'timeline', icon: 'today', title: 'Everything so far', sub: 'Your history with us, newest first', body: `<ul class="timeline">${x.ops.events(h.id).filter((e) => e.who !== 'staff').reverse().map((e) => `<li class="${e.who}"><div class="when">${esc(fmtWhen(e.at))}</div><div class="what">${esc(e.text)}</div></li>`).join('')}</ul>` });
  if (h.stage !== 'lost') {
    const n = unreadForRenter(c, h);
    more.unshift({ id: 'messages', icon: 'messages', title: 'Messages', sub: n ? `${n} new from the leasing office` : 'Ask the leasing office anything', value: n ? `${n} new` : undefined, body: '', href: `/renter/${h.id}/messages` });
  }
  const rows = more.map((m) => `<a class="row" href="${m.href ?? `#s-${m.id}`}"><span class="rico">${icon(m.icon, 18)}</span><div style="min-width:0"><div class="t">${esc(m.title)}</div><div class="d">${esc(m.sub)}</div></div>${m.value ? `<span class="v">${esc(m.value)}</span>` : ''}${icon('chevron', 16)}</a>`).join('');
  return `${parts.join('')}<h2>${h.stage === 'resident' ? 'Your home' : 'Everything about your move'}</h2><div class="rows">${rows}</div>${more.filter((m) => !m.href).map((m) => overlay(`s-${m.id}`, m.title, m.body, 'sheet')).join('')}`;
}

/** The renewal, from the resident's side: compare the options, sign, or say you're moving out. */
const DEPOSIT_TIPS = [
  'Clean the kitchen, bathroom and floors, and empty every cabinet and closet.',
  'Patch nothing big yourself. Tell us about damage and we\'ll fix it properly.',
  'Take photos of every room on your last day, like you did at move-in.',
  'Hand back every key, fob and garage remote. The 30-day clock starts then.',
  'Normal wear and tear, like faded paint or small nail holes, is never charged.',
];

/** The move-out side of the resident's page, from notice to the deposit statement. */
function moveOutCards(c: WebContext, h: Household, here: string): { cards: string[]; more: More[] } {
  const m = h.moveOut;
  const tips: More = { id: 'deposit', icon: 'pay', title: 'Getting your deposit back', sub: m?.depositCents !== undefined ? `${money(m.depositCents)} held for you` : 'How it works', body: `<ul class="small">${DEPOSIT_TIPS.map((t) => `<li>${esc(t)}</li>`).join('')}</ul><p class="small muted">We send an itemized statement, and any refund, within ${MOVE_OUT.returnDays} days of getting your keys back. Any charge comes with what it was for.</p>` };
  if (!m) return { cards: [nextCard('Moving out', fmtDate(h.renewal?.moveOutDate ?? ''), '<p class="muted">Thanks for letting us know.</p>')], more: [tips] };
  if (m.status === 'planned') {
    const step = (key: string) => m.steps.find((s) => s.key === key)!;
    const row = (key: string, body: string, doneText?: string) => {
      const s = step(key);
      return `<li><div class="checkrow"><span class="tick${s.doneAt ? ' on' : ''}">${s.doneAt ? '✓' : ''}</span><strong>${esc(s.label)}</strong></div>${s.doneAt ? `<div class="small muted" style="margin-left:32px">${esc(doneText ?? 'Done')}</div>` : `<div style="margin:8px 0 0 32px">${body}</div>`}</li>`;
    };
    const open = m.steps.filter((s) => s.key !== 'keys' && !s.doneAt).length;
    const left = Math.round((Date.parse(m.moveOutDate) - Date.parse(c.today)) / 864e5);
    return {
      cards: [nextCard(`Moving out · ${fmtDate(m.moveOutDate)}`, open ? `${open} thing${open > 1 ? 's' : ''} to do before you go` : 'You\'re all set', `<p class="muted">${left > 0 ? `${left} days to go. ` : ''}Finish these and your deposit comes back faster. Changed your mind? <a href="/renter/${h.id}/messages">Message the office</a>.</p>`),
        card(`<ul class="checklist">
          ${row('address', form('mo_address', h.id, here, `${field('Where should we mail your deposit?', input('address', { placeholder: 'Street, city, state, ZIP', required: true }))}${button('Save address', 'secondary')}`), m.forwardingAddress)}
          ${row('walkthrough', form('mo_walk', h.id, here, `${field('Pick a time', input('at', { type: 'datetime-local', value: `${m.moveOutDate}T10:00`, required: true }))}<p class="small muted" style="margin-top:-6px">You're welcome to walk through with us and see what we note in each room.</p>${button('Book it', 'secondary')}`), m.walkthroughAt ? fmtWhen(m.walkthroughAt) : undefined)}
          ${row('utilities', form('mo_step', h.id, here, `<input type="hidden" name="key" value="utilities"><p class="small muted" style="margin:0 0 8px">Call your electric company and set service to end on ${esc(fmtDate(m.moveOutDate))}.</p>${button('Done', 'secondary')}`))}
          <li><div class="checkrow"><span class="tick"></span><strong>${esc(step('keys').label)}</strong></div><div class="small muted" style="margin-left:32px">At the leasing office on your last day. The ${MOVE_OUT.returnDays}-day deposit clock starts then.</div></li>
        </ul>`)],
      more: [tips],
    };
  }
  if (m.status === 'out') {
    const due = m.interim ? finalDue(m)! : statementDue(m)!;
    const cards = [nextCard('Your deposit', `Statement by ${fmtDate(due)}`, `<p class="muted">We got your keys on ${esc(fmtDate(m.keysBackAt!.slice(0, 10)))}. ${m.interim ? 'We sent what we know so far. The final accounting comes by the date above.' : `You'll get an itemized statement and any refund ${m.forwardingAddress ? `at ${esc(m.forwardingAddress)}` : 'once you send us a forwarding address'}.`}</p>
      ${m.forwardingAddress ? '' : form('mo_address', h.id, here, `${field('Forwarding address', input('address', { placeholder: 'Street, city, state, ZIP', required: true }))}${button('Save address', 'secondary')}`)}`)];
    if (m.interim) cards.push(card(`<h3>What we know so far</h3>${statementTable(m.interim, { renter: true })}`));
    return { cards, more: [tips] };
  }
  const s = m.statement!;
  const how = s.method === 'hold' ? `We're holding it for you. Send us a forwarding address and we'll mail it.` : s.method === 'bank' ? 'Sent by bank transfer.' : `Mailed by check to ${s.mailedTo}.`;
  return {
    cards: [nextCard('Your deposit statement', s.stillOwedCents ? `${money(s.stillOwedCents)} still owed` : `${money(s.refundCents)} back to you`, `<p class="muted">Sent ${esc(fmtDate(s.sentAt.slice(0, 10)))}. ${s.refundCents ? esc(how) : ''} Questions about a charge? <a href="/renter/${h.id}/messages">Message the office</a>.</p>${statementTable(s, { renter: true })}<p class="small dim" style="margin:8px 0 0">Simulated: no money moves.</p>`)],
    more: [],
  };
}

function renewalCard(c: WebContext, h: Household, here: string): { card?: string; more?: More } {
  const r = h.renewal;
  const cur = currentLease(c.x, h);
  const end = r?.leaseEnd ?? cur?.end;
  const noticeForm = (intro: string) => form('give_notice', h.id, here, `<p class="muted" style="margin-top:0">${intro}</p>${field('Your move-out day', input('moveOut', { type: 'date', value: end ?? addDays(c.today, 30), required: true }))}
    ${field('Mind telling us why?', input('reason', { placeholder: 'Optional' }))}<p class="small muted">We'll send your move-out steps and how your deposit comes back. Your lease says how much notice it needs.</p>${button('Send my notice', 'secondary', 'style="width:100%;justify-content:center"')}`);
  const movingRow = (sub: string): More => ({ id: 'moving', icon: 'homes', title: 'Moving out?', sub, body: noticeForm('Tell us the day you\'ll hand back the keys.') });
  if (!r || r.status === 'withdrawn') return end ? { more: movingRow(`Your lease ends ${fmtDate(end)}`) } : {};
  if (r.status === 'renewed') {
    const o = r.options.find((v) => v.months === r.chosen)!;
    return { more: { id: 'renewal', icon: 'doc', title: 'Your renewal', sub: `${TERM_LABEL[o.months]} from ${fmtDate(r.newStart!)}`, value: `${money(o.rentCents)}/mo`, body: `<table class="lines"><tr><td>New dates</td><td class="num">${esc(fmtDate(r.newStart!))}${r.newEnd ? ` to ${esc(fmtDate(r.newEnd))}` : ', month to month'}</td></tr><tr><td>Rent</td><td class="num">${esc(money(o.rentCents))}</td></tr><tr class="total"><td>Every month, all in</td><td class="num">${esc(money(fullMonthlyCents(o.rentCents)))}</td></tr></table><p class="small muted">Signed by ${esc(r.signers.map((s) => s.name).join(', '))} and the manager.</p>` } };
  }
  if (r.status === 'notice') { const mo = moveOutCards(c, h, here); return { card: mo.cards.join(''), more: mo.more[0] }; }
  if (r.status === 'signed') {
    const o = r.options.find((v) => v.months === r.chosen)!;
    return { card: nextCard('Your renewal', 'Signed. The office countersigns next', `<p class="muted">${esc(TERM_LABEL[o.months])} at ${esc(money(o.rentCents))} from ${esc(fmtDate(addDays(r.leaseEnd, 1)))}. You'll get a copy once it's countersigned.</p>`) };
  }
  // An offer is out.
  const unsigned = r.signers.filter((s) => !s.signedAt);
  const allIn = (cents: number) => fullMonthlyCents(cents);
  const rows = r.options.map((o) => {
    const diff = o.rentCents - r.currentRentCents;
    return `<tr${r.chosen === o.months ? ' class="total"' : ''}><td><strong>${esc(TERM_LABEL[o.months])}</strong><div class="small muted">${diff > 0 ? `${esc(money(diff))} more than now` : 'Same as now'}</div></td><td class="num">${esc(money(allIn(o.rentCents)))}<div class="small muted">a month, all in</div></td></tr>`;
  }).join('');
  const picking = r.chosen === undefined && unsigned.length > 0;
  const label = (o: { months: RenewalTerm; rentCents: number }) => `${TERM_LABEL[o.months]} · ${money(allIn(o.rentCents))} a month, all in · ${o.rentCents > r.currentRentCents ? `${money(o.rentCents - r.currentRentCents)} more than now` : 'same as now'}`;
  const choice = picking ? radios('term', r.options.map((o): [string, string] => [String(o.months), label(o)]), '12')
    : r.chosen !== undefined ? `<input type="hidden" name="term" value="${r.chosen}"><p class="small">${esc(r.signers.find((s) => s.signedAt)?.name ?? 'Someone')} picked <strong>${esc(TERM_LABEL[r.chosen].toLowerCase())}</strong>. Everyone on the lease signs the same one.</p>` : '';
  const late = r.respondBy! < c.today;
  const signForm = unsigned.length ? form('renew', h.id, here, `${choice}${field('Who is signing', select('signer', unsigned.map((s): [string, string] => [s.name, s.name])))}${field('Type your full name', input('typed', { required: true }))}
    <label class="check"><input type="checkbox" name="agree" value="yes"><span class="small">I agree to renew on these terms and to sign electronically. Everything else in my lease stays the same.</span></label>${button('Sign my renewal', 'primary', 'style="width:100%;justify-content:center"')}`) : '';
  const signedLine = r.signers.some((s) => s.signedAt) ? `<p class="small muted">Signed: ${esc(r.signers.filter((s) => s.signedAt).map((s) => s.name).join(', '))}. Still to sign: ${esc(unsigned.map((s) => s.name).join(', '))}.</p>` : '';
  return {
    card: nextCard(`Your lease ends ${fmtDate(r.leaseEnd)}`, 'Want to stay? Pick how long', `<p class="muted">${late ? `We asked for an answer by ${esc(fmtDate(r.respondBy!))}. You can still sign below.` : `Answer by ${esc(fmtDate(r.respondBy!))}.`} Prices include every monthly fee, so this is what you'd pay.</p>
      ${picking ? '' : `<table class="lines">${rows}</table>`}${signedLine}<div style="margin-top:12px">${signForm}</div>
      <p class="small muted" style="margin:10px 0 0">Questions? <a href="/renter/${h.id}/messages">Message the office</a> · Not staying? <a href="#s-moving">Tell us your move-out day</a></p>`),
    more: movingRow('Give notice here instead of renewing'),
  };
}

interface More { id: string; icon: string; title: string; sub: string; value?: string; body: string ; href?: string }

/** The hero card: who you are, which home, and how far along you are. */
function hero(h: Household, first: string, where: string | undefined): string {
  const n = RENTER_STEPS.length;
  const i = STEP_INDEX[h.stage];
  const stopped = h.stage === 'denied' || h.stage === 'lost';
  const done = h.stage === 'resident' || h.stage === 'moved_out';
  const pct = done ? 100 : Math.round(((i + 0.5) / n) * 100);
  const eyebrow = h.stage === 'moved_out' ? 'Thanks for living with us' : done ? 'Welcome home' : stopped ? 'Your search' : i >= 4 ? 'Almost home' : 'Your move';
  return `<section class="hero${stopped ? ' stopped' : ''}"><div class="eyebrow">${esc(eyebrow)}</div><h1>Hi ${esc(first)}</h1><div class="where">${esc(where?.replace(', unit', ', Unit') ?? 'Looking for a home')}</div>
    <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="${n}" aria-valuenow="${done ? n : i}"><span style="width:${pct}%"></span></div>
    <div class="barlabel"><span><strong>${esc(h.stage === 'moved_out' ? 'Moved out' : done ? (h.moveOut ? 'Moving out' : 'Living here') : stopped ? (h.stage === 'denied' ? 'Not approved' : 'Search closed') : RENTER_STEPS[i])}</strong>${done || stopped ? '' : ` · next: ${esc(RENTER_STEPS[i + 1] ?? 'Pay rent')}`}</span><span>${done ? 'All set' : `Step ${i + 1} of ${n}`}</span></div></section>`;
}

function leaseSheet(h: Household, label: string): More {
  const l = h.lease!;
  return { id: 'lease', icon: 'doc', title: 'Your lease', sub: `${fmtDate(l.startDate)}${l.endDate ? ` to ${fmtDate(l.endDate)}` : ', month to month'}`, body: `<table class="lines"><tr><td>Home</td><td class="num">${esc(label)}</td></tr><tr><td>Dates</td><td class="num">${esc(fmtDate(l.startDate))}${l.endDate ? ` to ${esc(fmtDate(l.endDate))}` : ''}</td></tr><tr><td>Rent</td><td class="num">${money(l.rentCents)}</td></tr><tr><td>Security deposit</td><td class="num">${money(l.depositCents)}</td></tr><tr><td>Signed by</td><td class="num">${esc(l.signers.filter((s) => s.signedAt).map((s) => s.name).join(', ') || 'Nobody yet')}</td></tr></table>` };
}

function docsSheet(h: Household): More {
  const l = h.lease!;
  return { id: 'docs', icon: 'doc', title: 'Documents', sub: `${l.packet.length} documents with your lease`, value: String(l.packet.length), body: `<ul class="checklist">${l.packet.map((d) => `<li><strong>${esc(d.title)}</strong><div class="small muted">${esc(d.why)}</div></li>`).join('')}</ul><p class="small dim">Sample documents. Real lease text would come from the operator's own templates.</p>` };
}

/** The bottom bar on a resident's phone: home, pay, repairs and lease, one tap each. */
export function residentBar(h: Household, on: 'home' | 'repairs' | 'messages', unread = 0): string {
  if (h.stage !== 'resident') return '';
  const a = (href: string, ico: string, label: string, active = false, dot = 0) => `<a href="${href}"${active ? ' class="on" aria-current="page"' : ''}>${icon(ico, 20)}<span>${label}</span>${dot ? `<i class="dot" aria-label="${dot} new">${dot}</i>` : ''}</a>`;
  return `<nav class="tabbar" aria-label="Resident menu">${a(`/renter/${h.id}`, 'homes', 'Home', on === 'home')}${a(`/renter/${h.id}#s-balance`, 'pay', 'Pay')}${a(`/renter/${h.id}/repairs/new`, 'work', 'Repairs', on === 'repairs')}${a(`/renter/${h.id}/messages`, 'messages', 'Messages', on === 'messages', unread)}</nav>`;
}

function payBox(h: Household, owed: number, back: string): string {
  if (owed <= 0) return '<p class="muted small">Paid.</p>';
  const fee = cardFeeCents(owed);
  return `<div class="btnrow" style="flex-direction:column;align-items:stretch">${form('pay', h.id, back, `<input type="hidden" name="method" value="bank">${button(`Pay ${money(owed)} by bank transfer (free)`, 'primary', 'style="width:100%;justify-content:center"')}`)}
    ${form('pay', h.id, back, `<input type="hidden" name="method" value="card">${button(`Pay ${money(owed + fee)} by card (includes ${money(fee)} fee)`, 'secondary', 'style="width:100%;justify-content:center"')}`)}</div><p class="small dim" style="margin:6px 0 0">Simulated: no money moves.</p>`;
}
