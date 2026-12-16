// Renter side: one page per household that always shows where they are and the
// one thing to do next. Built for a phone.
import type { WebContext } from './context.ts';
import { esc, card, chip, form, button, field, input, select, stepper } from './ui.ts';
import { availability, balance, unitInfo, money, fmtDate, fmtWhen, tourKindLabel } from '../ops/leasing.ts';
import { RENTER_STEPS } from '../ops/types.ts';
import type { Household } from '../ops/types.ts';
import { CRITERIA_TEXT, FEES, cardFeeCents, fullMonthlyCents, proratedRentCents, addDays } from '../ops/rules.ts';
import { STEP_INDEX } from './staff.ts';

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
    ${group('Residents', hs.filter((h) => h.stage === 'resident'))}`;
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
  parts.push(`<p class="hello">Hi ${esc(first)}</p><p class="muted" style="margin-top:0">${esc(info?.label ?? 'Looking for a home')}</p>`);
  parts.push(stepper(RENTER_STEPS, STEP_INDEX[h.stage], { stopped: h.stage === 'denied' }));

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
      parts.push(nextCard('Next step', unsigned.length ? 'Review and sign your lease' : 'Signed. Waiting on the manager', unsigned.length ? `<p class="muted">Everyone on the lease signs here. ${unsigned.length > 1 || unsigned[0].name !== h.name ? `Still to sign: ${esc(unsigned.map((s) => s.name).join(', '))}.` : ''}</p>` : '<p class="muted">You\'re all set. We\'ll countersign and open your move-in checklist.</p>'));
      parts.push(card(`<h3>Your lease at a glance</h3><table class="lines"><tr><td>Home</td><td class="num">${esc(info?.label ?? '')}</td></tr><tr><td>Dates</td><td class="num">${esc(fmtDate(l.startDate))} to ${esc(fmtDate(l.endDate))}</td></tr>
        <tr><td>Rent</td><td class="num">${money(l.rentCents)}</td></tr>${FEES.monthly.map((f) => `<tr><td>${esc(f.label)}</td><td class="num">${money(f.cents)}</td></tr>`).join('')}<tr class="total"><td>Every month, all in</td><td class="num">${money(fullMonthlyCents(l.rentCents))}</td></tr></table>
        <h3 style="margin-top:16px">Due before you get keys</h3><table class="lines"><tr><td>Security deposit (you get it back, minus any damage, within 30 days of moving out)</td><td class="num">${money(l.depositCents)}</td></tr>
        <tr><td>First month's rent${pro !== l.rentCents ? `, only the days you live there in ${esc(fmtDate(l.startDate).split(' ')[0])}` : ''}</td><td class="num">${money(pro)}</td></tr><tr><td>Admin fee (one time)</td><td class="num">${money(FEES.adminCents)}</td></tr>
        ${h.application?.pets.length ? `<tr><td>Pet fee (one time)</td><td class="num">${money(FEES.petFeeCents)}</td></tr>` : ''}<tr class="total"><td>Total</td><td class="num">${money(moveInCost)}</td></tr></table>`));
      parts.push(card(`<h3>Documents (${l.packet.length})</h3><ul class="checklist">${l.packet.map((d) => `<li><strong>${esc(d.title)}</strong><div class="small muted">${esc(d.why)}</div></li>`).join('')}</ul><p class="small dim">Sample documents. Real lease text would come from the operator's own templates.</p>`));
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
      parts.push(nextCard(b.owedCents ? 'Balance due' : 'You\'re all paid up', b.owedCents ? money(b.owedCents) : 'Nothing due', b.owedCents ? payBox(h, b.owedCents, here) : `<p class="muted">Rent is due on the 1st. ${h.autopay?.on ? 'Autopay will pay it.' : 'Turn on autopay so you never think about it.'}</p>`));
      if (b.lines.length) parts.push(card(`<h3>What's open</h3><table class="lines">${b.lines.map((l) => `<tr><td>${esc(fmtDate(l.date))} · ${esc(l.description)}</td><td class="num">${money(l.openCents)}</td></tr>`).join('')}${b.paidHereCents ? `<tr><td>Paid here</td><td class="num">-${money(b.paidHereCents)}</td></tr>` : ''}<tr class="total"><td>Balance</td><td class="num">${money(b.owedCents)}</td></tr></table>`));
      parts.push(card(`<h3>Autopay</h3>${h.autopay?.on ? `<p class="muted" style="margin-top:0">On: pays your rent on the 1st by ${h.autopay.method === 'bank' ? 'bank transfer (free)' : 'card'}.</p>${form('autopay', h.id, here, `<input type="hidden" name="on" value="no">${button('Turn off', 'secondary')}`)}` :
        `<p class="muted" style="margin-top:0">Pays your rent on the 1st. You'll get a reminder 3 days before.</p>${form('autopay', h.id, here, `<input type="hidden" name="on" value="yes">${radios('method', [['bank', 'Bank transfer: free'], ['card', `Card: ${(FEES.cardFeeRate * 100).toFixed(2)}% fee each month`]], 'bank')}${button('Turn on autopay')}`)}`}`));
      const pays = x.ops.payments(h.id);
      if (pays.length) parts.push(card(`<h3>Payments</h3><table class="lines">${pays.slice().reverse().map((p) => `<tr><td>${esc(fmtWhen(p.at))} · ${p.method === 'bank' ? 'Bank' : 'Card'}${p.status === 'processing' ? ' <span class="chip gray">Processing</span>' : ''}</td><td class="num">${money(p.amountCents + p.feeCents)}</td></tr>`).join('')}</table>`));
      parts.push(card(`<h3>Need a repair?</h3><p class="muted" style="margin:0">Maintenance requests are being built next. They'll live right here.</p>`));
      break;
    }
    case 'lost':
      parts.push(card('<p class="muted" style="margin:0">This search is closed. Find a home any time to start again.</p><a class="btn secondary" href="/renter/homes">Find a home</a>'));
  }
  return parts.join('');
}

function payBox(h: Household, owed: number, back: string): string {
  if (owed <= 0) return '<p class="muted small">Paid.</p>';
  const fee = cardFeeCents(owed);
  return `<div class="btnrow" style="flex-direction:column;align-items:stretch">${form('pay', h.id, back, `<input type="hidden" name="method" value="bank">${button(`Pay ${money(owed)} by bank transfer (free)`, 'primary', 'style="width:100%;justify-content:center"')}`)}
    ${form('pay', h.id, back, `<input type="hidden" name="method" value="card">${button(`Pay ${money(owed + fee)} by card (includes ${money(fee)} fee)`, 'secondary', 'style="width:100%;justify-content:center"')}`)}</div><p class="small dim" style="margin:6px 0 0">Simulated: no money moves.</p>`;
}
