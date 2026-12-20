// Vendor invoices, staff side. The maintenance office reviews each bill against its job
// and the vendor's agreed rates, approves it or sends it back; accounting pays what's
// approved (simulated). The vendor sends and corrects their bills from the job page.
import type { Todo } from '../ops/leasing.ts';
import type { WebContext } from './context.ts';
import { can, seesProp, staffName, userOf } from './context.ts';
import { esc, card, chip, stat, table, tabs, form, button, field, input, select } from './ui.ts';
import { WorkflowError, unitInfo, money, fmtDate, fmtWhen } from '../ops/leasing.ts';
import { work, DEFAULT_LIMIT_CENTS, vendors } from '../ops/maintenance.ts';
import type { WorkOrder } from '../ops/maintenance.ts';
import { fmtMinutes } from '../ops/estimates.ts';
import { toCents } from '../model.ts';
import {
  invoices, invoiceFor, flags, heldBackCents, vendorSummary, termsFor, saveTerms, submitInvoice, approve, dispute, voidInvoice, pay, readBill,
  INVOICE_STATUS, LINE_LABEL, METHOD, turnSpend,
} from '../ops/invoices.ts';
import { invoiceTodos, useAiReading } from '../ops/invoices.ts';
import type { Invoice, InvoiceLine, InvoiceStatus, InvoiceCheck, PayMethod } from '../ops/invoices.ts';
import { turns } from '../ops/turns.ts';
import { moves } from '../ops/moves.ts';

// ── Who sees what ──────────────────────────────────────────────────────────

/** The maintenance office reviews; accounting pays. Both see invoices at their properties. */
const office = (c: WebContext) => can(c, 'maintenance.all');
const payer = (c: WebContext) => can(c, 'accounting');
const seesInv = (c: WebContext, i: Invoice) => (office(c) || payer(c)) && (i.propertyId ? seesProp(c, i.propertyId) : userOf(c).properties === 'all');
const visible = (c: WebContext) => invoices(c.x).all().filter((i) => seesInv(c, i));

type Tab = 'review' | 'approved' | 'paid' | 'disputed' | 'vendors';
const TABS: { key: Tab; label: string; empty: string }[] = [
  { key: 'review', label: 'To review', empty: 'Nothing waiting. Clean invoices are approved on their own.' },
  { key: 'approved', label: 'To pay', empty: 'Nothing approved and waiting to be paid.' },
  { key: 'paid', label: 'Paid', empty: 'Nothing paid yet.' },
  { key: 'disputed', label: 'Sent back', empty: 'Nothing sent back or voided.' },
  { key: 'vendors', label: 'Vendors', empty: 'No vendors yet.' },
];
const inTab = (i: Invoice, t: Tab) => t === 'review' ? i.status === 'review' : t === 'approved' ? i.status === 'approved' : t === 'paid' ? i.status === 'paid' : ['disputed', 'void', 'replaced'].includes(i.status);

const TONE: Record<InvoiceStatus, 'warn' | 'teal' | 'good' | 'bad' | 'gray'> = { review: 'warn', approved: 'teal', paid: 'good', disputed: 'bad', void: 'gray', replaced: 'gray' };
export const statusChip = (i: Invoice) => chip(INVOICE_STATUS[i.status], TONE[i.status]);
const short = (label: string) => label.replace(', unit', '');
const home = (c: WebContext, i: Invoice) => i.unitId ? short(unitInfo(c.x, i.unitId)?.label ?? '') : '';
const checkMark = (k: InvoiceCheck) => k.tone === 'ok' ? '<span class="ck ok" aria-label="Passed">✓</span>' : k.tone === 'warn' ? '<span class="ck warn" aria-label="Look at this">!</span>' : '<span class="ck bad" aria-label="Doesn\'t match">✕</span>';
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const pct = (bp: number) => `${bp / 100}%`;

/** How many invoices wait on this person: to review for the office, to pay for accounting. */
export function invoiceCount(c: WebContext): number {
  const v = visible(c);
  return (office(c) ? v.filter((i) => i.status === 'review').length : 0) + (payer(c) ? v.filter((i) => i.status === 'approved' && i.approvedBy !== staffName(c)).length : 0);
}

/** Invoice to-dos for Today and the morning brief: review for the office, pay for accounting. */
export function myInvoiceTodos(c: WebContext): Todo[] {
  if (!office(c) && !payer(c)) return [];
  return invoiceTodos(c.x, visible(c), { review: office(c), pay: payer(c), userName: staffName(c) });
}

/** The flags in a few words, for a list or a message. */
const FLAG_WORDS: Record<string, string> = {
  job: 'not matched to the job', done: 'billed before the job was fixed', math: 'the lines don\'t add up', itemized: 'not itemized', terms: 'no agreed rates on file',
  rate: 'labor above the agreed rate', unread: 'lines it couldn\'t read', trip: 'trip charge', parts: 'parts', hours: 'more hours than the job clock', limit: 'over the limit', duplicate: 'looks like a second copy',
};
export const flagWords = (i: Invoice) => [...new Set(flags(i).map((k) => FLAG_WORDS[k.key] ?? k.key))].join(', ');

// ── The list ───────────────────────────────────────────────────────────────

export function invoicesPage(c: WebContext, url: URL): string {
  const all = visible(c);
  const want = url.searchParams.get('tab') as Tab | null;
  const counts = Object.fromEntries(TABS.map((t) => [t.key, t.key === 'vendors' ? 0 : all.filter((i) => inTab(i, t.key)).length])) as Record<Tab, number>;
  const tab: Tab = TABS.some((t) => t.key === want) ? want! : office(c) && counts.review ? 'review' : payer(c) && counts.approved ? 'approved' : office(c) ? 'review' : 'approved';
  const month = c.today.slice(0, 7);
  const paidMonth = all.filter((i) => i.status === 'paid' && i.paidAt!.slice(0, 7) === month);
  const held = all.reduce((s, i) => s + heldBackCents(i), 0) + all.filter((i) => i.status === 'review').reduce((s, i) => s + Math.min(i.totalCents, flags(i).reduce((t, k) => t + (k.overCents ?? 0), 0)), 0);
  const stats = `<div class="stats">
    ${stat('To review', String(counts.review), counts.review ? money(all.filter((i) => i.status === 'review').reduce((s, i) => s + i.totalCents, 0)) : 'nothing waiting', '/invoices?tab=review')}
    ${stat('Approved to pay', String(counts.approved), counts.approved ? money(all.filter((i) => i.status === 'approved').reduce((s, i) => s + i.totalCents, 0)) : 'nothing waiting', '/invoices?tab=approved')}
    ${stat('Paid this month', money(paidMonth.reduce((s, i) => s + i.totalCents, 0)), plural(paidMonth.length, 'invoice'), '/invoices?tab=paid')}
    ${stat('Caught by the checks', money(held), 'billed above the job or the terms, held or sent back')}
  </div>`;
  const tabBar = tabs(TABS.map((t) => ({ label: t.label, href: `/invoices?tab=${t.key}`, on: t.key === tab, count: counts[t.key] || undefined })));
  if (tab === 'vendors') return `${stats}${tabBar}${vendorsTab(c)}`;

  const list = all.filter((i) => inTab(i, tab)).sort((a, b) => tab === 'paid' ? b.paidAt!.localeCompare(a.paidAt!) : a.submittedAt.localeCompare(b.submittedAt));
  const link = (i: Invoice) => `<a class="plink" href="/invoices/${i.id}"><strong>${esc(i.vendorName)}</strong></a><div class="small muted">${esc(i.number)} · ${esc(fmtDate(i.date))}${i.source === 'office' ? ' · entered by the office' : ''}</div>`;
  const job = (i: Invoice) => {
    const w = i.woId ? work(c.x).get(i.woId) : undefined;
    return w ? `${esc(w.title)}<div class="small muted">${esc(home(c, i))}${w.turnId ? ' · unit turn' : ''}</div>` : '<span class="dim">No job</span>';
  };
  const payable = tab === 'approved' && payer(c);
  const formId = 'payrun';
  let headers: string[];
  let rows: string[][];
  if (tab === 'review') {
    headers = ['Vendor', 'Job', 'Billed', 'What the checks found'];
    rows = list.map((i) => [link(i), job(i), money(i.totalCents), flags(i).map((k) => `<div class="small">${checkMark(k)} ${esc(k.text)}</div>`).join('')]);
  } else if (tab === 'approved') {
    headers = [payable ? 'Pay' : '', 'Vendor', 'Job', 'Amount', 'Approved'];
    rows = list.map((i) => {
      const self = i.approvedBy === staffName(c);
      return [payable && !self ? `<input type="checkbox" name="ids" value="${esc(i.id)}" form="${formId}" checked aria-label="Pay ${esc(i.number)}">` : '',
        link(i), job(i), money(i.totalCents), `${esc(fmtDate(i.approvedAt!.slice(0, 10)))}<div class="small muted">${esc(i.approvedBy ?? '')}${self && payable ? '. You approved it, so someone else pays it' : ''}</div>`];
    });
  } else if (tab === 'paid') {
    headers = ['Vendor', 'Job', 'Amount', 'Paid'];
    rows = list.map((i) => [link(i), job(i), money(i.totalCents), `${esc(fmtDate(i.paidAt!.slice(0, 10)))}<div class="small muted">${esc(METHOD[i.method!])}, ${esc(i.paidRef ?? '')}</div>`]);
  } else {
    headers = ['Vendor', 'Job', 'Billed', 'Why'];
    rows = list.map((i) => [link(i), job(i), money(i.totalCents), `${statusChip(i)}<div class="small muted">${esc(i.status === 'void' ? i.voidReason ?? '' : i.status === 'replaced' ? `Corrected as ${i.replacedBy?.toUpperCase()}` : `${i.disputeReason ?? ''}${i.offerCents ? `. We'd pay ${money(i.offerCents)}` : ''}`)}</div>`]);
  }
  const payBar = payable && list.some((i) => i.approvedBy !== staffName(c))
    ? `<form method="post" action="/do/inv_pay" id="${formId}" class="sendbar"><input type="hidden" name="back" value="/invoices?tab=approved"><span class="small muted">Pay the ticked invoices by</span>${select('method', [['ach', METHOD.ach], ['check', METHOD.check]], 'ach')}${button('Pay', 'primary', 'type="submit"')}<span class="small muted">Simulated. No money moves.</span></form>`
    : tab === 'approved' && !payer(c) && list.length ? '<p class="small muted">Accounting pays approved invoices.</p>' : '';
  const enter = tab === 'review' && office(c) ? enterForm(c) : '';
  return `${stats}${tabBar}${payBar}${table(headers, rows, { numeric: tab === 'approved' ? [3] : [2], empty: TABS.find((t) => t.key === tab)!.empty })}${enter}
    <p class="small muted" style="margin-top:12px">Every invoice is checked against its work order: the vendor it went to, whether the job is fixed, the agreed hourly rate, trip charge and parts markup, the hours on the job clock, the limit set when it was sent, the math, and copies sent twice. A clean one is approved on its own. Anything else waits here. Sample rates; each company sets its own under Vendors.</p>`;
}

function vendorsTab(c: WebContext): string {
  const rows = vendorSummary(c.x).map((v) => {
    const t = v.terms;
    const edit = office(c) ? `<details class="inline"><summary class="btn ghost">Change rates</summary>${form('inv_terms', v.vendorId, '/invoices?tab=vendors', `<div class="formrow">
      ${field('Hourly', input('hourly', { value: t ? (t.hourlyCents / 100).toFixed(2) : '', required: true }))}
      ${field('Trip charge', input('trip', { value: t ? (t.tripCents / 100).toFixed(2) : '', required: true }))}
      ${field('Parts markup, %', input('markup', { value: t ? String(t.partsMarkup / 100) : '', required: true }))}</div>${button('Save rates', 'secondary', 'type="submit"')}`)}</details>` : '';
    return [`<strong>${esc(v.name)}</strong><div class="small muted">${esc(v.trade)}</div>`,
      t ? `${money(t.hourlyCents)} an hour, ${money(t.tripCents)} a trip, parts up to ${pct(t.partsMarkup)} over the receipt<div class="small muted">${t.updatedBy ? `Set by ${esc(t.updatedBy)}` : ''}</div>` : '<span class="dim">No agreed rates</span>',
      `${money(v.billedCents)}<div class="small muted">${plural(v.count, 'invoice')}</div>`,
      v.count ? `${v.flagged} of ${v.count}${v.heldBackCents ? `<div class="small muted">${money(v.heldBackCents)} sent back or voided</div>` : ''}` : '<span class="dim">None yet</span>',
      edit];
  });
  return `${table(['Vendor', 'Agreed rates', 'Billed', 'Flagged by a check', ''], rows, { numeric: [2] })}
    <p class="small muted" style="margin-top:12px">Rates here are what each invoice is checked against. A vendor that keeps getting flagged is worth a conversation before the next job goes out.</p>${onFile(c)}`;
}

/** Vendors brought over when a property moved off its old system, with their paperwork. */
function onFile(c: WebContext): string {
  const list = moves(c.x).vendors();
  if (!list.length) return '';
  return `<h2>Vendors on file</h2><p class="small muted" style="margin-top:-4px">Brought over when a property moved to HaiRent.</p>${table(['Vendor', 'Trade', 'Tax ID', 'Insurance', 'From'], list.map((v) => [
    `<strong>${esc(v.name)}</strong>${v.email || v.phone ? `<div class="small muted">${esc([v.email, v.phone].filter(Boolean).join(' · '))}</div>` : ''}`, esc(v.trade),
    v.taxIdOnFile ? chip('On file', 'good') : chip('Missing', 'warn'),
    v.insuranceExpires ? (v.insuranceExpires < c.today ? chip(`Expired ${fmtDate(v.insuranceExpires)}`, 'bad') : `<span class="small">Until ${esc(fmtDate(v.insuranceExpires))}</span>`) : '<span class="dim">Not on file</span>', esc(v.from)]))}`;
}

function enterForm(c: WebContext): string {
  const jobs = work(c.x).all().filter((w) => w.assignee?.kind === 'vendor' && seesProp(c, w.propertyId) && ['done', 'closed', 'in_progress', 'scheduled'].includes(w.status)).reverse();
  const opts: [string, string][] = [['', 'Pick the job'], ...jobs.map((w): [string, string] => [w.id, `${w.id.toUpperCase()} · ${w.assignee!.name} · ${w.title}`])];
  return `<details class="addstep" style="margin-top:14px"><summary class="btn ghost">Enter a bill that came by email or mail</summary>${form('inv_enter', '', '/invoices?tab=review', `
    ${field('Job', select('wo', opts))}
    ${field('The bill', `<textarea class="input" name="text" rows="7" placeholder="Paste the bill's text: invoice number, date, each line with its amount, and the total"></textarea>`, 'Read line by line: labor with hours and a rate, trip or service call, parts, tax, total. Lines it can\'t read are listed so you can check them.')}
    ${button('Read and check it', 'primary', 'type="submit"')}`)}</details>`;
}

// ── One invoice ────────────────────────────────────────────────────────────

export function invoicePage(c: WebContext, i: Invoice): string {
  const { x } = c;
  const back = `/invoices/${i.id}`;
  const w = i.woId ? work(x).get(i.woId) : undefined;
  const terms = termsFor(x, i.vendorId);
  const f = flags(i);

  const note = i.status === 'review'
    ? (f.length ? `<div class="note ${f.some((k) => k.tone === 'bad') ? 'bad' : 'warn'}" style="margin-bottom:14px"><strong>${plural(f.length, 'thing')} to look at:</strong> ${esc(flagWords(i))}.${i.fairCents !== undefined && i.fairCents < i.totalCents ? ` At the agreed rates and the job clock this job comes to ${money(i.fairCents)}, ${money(i.totalCents - i.fairCents)} less than billed.` : ''}</div>` : '')
    : i.status === 'disputed' ? `<div class="note bad" style="margin-bottom:14px"><strong>Sent back to ${esc(i.vendorName)}</strong> ${esc(fmtWhen(i.disputedAt!))}: ${esc(i.disputeReason ?? '')}${i.offerCents ? `. We'd pay ${money(i.offerCents)}` : ''}. Waiting for a corrected invoice.</div>`
    : i.status === 'replaced' ? `<div class="note" style="margin-bottom:14px">Replaced by the corrected invoice <a href="/invoices/${i.replacedBy}">${esc(i.replacedBy!.toUpperCase())}</a>.</div>`
    : i.status === 'void' ? `<div class="note" style="margin-bottom:14px"><strong>Voided:</strong> ${esc(i.voidReason ?? '')}</div>` : '';

  const lineRows = i.lines.map((l) => {
    const agreed = !terms ? '' : l.kind === 'labor' ? `${money(terms.hourlyCents)} an hour` : l.kind === 'trip' ? money(terms.tripCents) : l.kind === 'parts' ? (l.receiptCents !== undefined ? `Receipt ${money(l.receiptCents)}, up to ${money(Math.round(l.receiptCents * (1 + terms.partsMarkup / 10000)))}` : 'No receipt') : '';
    return [`<strong>${esc(LINE_LABEL[l.kind])}</strong><div class="small muted">${esc(l.description)}${l.hours ? `, ${l.hours} h at ${money(l.rateCents ?? Math.round(l.cents / l.hours))}` : ''}</div>`, `<span class="small">${esc(agreed)}</span>`, money(l.cents)];
  });
  const foot = ['<strong>Total</strong>', i.fairCents !== undefined ? `<span class="small">At the agreed rates: ${money(i.fairCents)}</span>` : '', `<strong>${money(i.totalCents)}</strong>`];
  const lines = `<h2>The bill</h2>${table(['Line', 'Agreed', 'Billed'], [...lineRows, ...(i.taxCents ? [['Tax', '', money(i.taxCents)]] : [])], { numeric: [2], foot })}
    ${i.text ? `<details style="margin-top:8px"><summary class="small">The bill as it came in</summary><pre class="billtext">${esc(i.text)}</pre></details>` : ''}`;
  const checks = `<h2>Checks</h2><ul class="checks">${i.checks.map((k) => `<li class="${k.tone}">${checkMark(k)} <span>${esc(k.text)}</span></li>`).join('')}</ul>`;

  const jobCard = card(`<h3>The job</h3><dl class="kv">
    ${w ? `<dt>Work order</dt><dd>${office(c) ? `<a href="/work/${w.id}">${esc(w.id.toUpperCase())}</a>` : esc(w.id.toUpperCase())}, ${esc(w.title)}</dd>
    <dt>Home</dt><dd>${esc(home(c, i))}</dd>
    ${w.turnId ? `<dt>Turn</dt><dd>${turnLink(c, w.turnId)}</dd>` : ''}
    <dt>What was done</dt><dd>${esc(w.resolution ?? 'Not marked fixed yet')}</dd>
    <dt>Job clock</dt><dd>${w.actualMinutes ? esc(fmtMinutes(w.actualMinutes)) : '<span class="dim">Not recorded</span>'}${w.estimate ? ` <span class="small muted">(estimate ${esc(fmtMinutes(w.estimate.minutes))})</span>` : ''}</dd>
    <dt>Limit</dt><dd>${money(w.limitCents ?? DEFAULT_LIMIT_CENTS)} without a manager's OK</dd>` : '<dt>Work order</dt><dd><span class="dim">Not matched</span></dd>'}
    <dt>Vendor</dt><dd>${esc(i.vendorName)}${terms ? `<div class="small muted">${money(terms.hourlyCents)} an hour, ${money(terms.tripCents)} a trip, parts up to ${pct(terms.partsMarkup)} over</div>` : ''}</dd>
    <dt>Status</dt><dd>${statusChip(i)}${i.approvedBy ? `<div class="small muted">Approved ${esc(fmtDate(i.approvedAt!.slice(0, 10)))} · ${esc(i.approvedBy)}${i.approveNote ? `: ${esc(i.approveNote)}` : ''}</div>` : ''}${i.paidAt ? `<div class="small muted">Paid ${esc(fmtDate(i.paidAt.slice(0, 10)))} · ${esc(i.paidBy ?? '')} · ${esc(METHOD[i.method!])}, ${esc(i.paidRef ?? '')} (simulated)</div>` : ''}</dd>
  </dl>`);

  const acts: string[] = [];
  if (office(c) && i.status === 'review') {
    const bad = f.filter((k) => k.tone === 'bad');
    const dup = f.some((k) => k.key === 'duplicate');
    acts.push(`<h3>Decide</h3>${dup ? `<p class="small" style="margin-top:0">This looks like a second copy. Void it so it can't be paid twice.</p>${form('inv_void', i.id, back, `<input type="hidden" name="reason" value="Second copy of an invoice already on file">${button('Void the copy', 'primary', 'type="submit"')}`)}` : `
      ${form('inv_approve', i.id, back, `${bad.length ? field('Why pay it anyway', input('note', { placeholder: 'e.g. Agreed the higher rate for an after-hours call', required: true }), 'Goes on the record with the approval') : field('Note, if any', input('note', { placeholder: f.length ? 'e.g. OK over the limit, the element had to be replaced' : '' }))}${button(`Approve ${money(i.totalCents)}`, bad.length ? 'secondary' : 'primary', 'type="submit"')}`)}`}
      <details style="margin-top:10px"${bad.length && !dup ? ' open' : ''}><summary>Send it back to ${esc(i.vendorName)}</summary>${form('inv_dispute', i.id, back, `${field('What to fix', input('reason', { value: disputeDraft(i), required: true }), 'The vendor sees this on the job')}
        ${field('What we\'d pay, if you know', input('offer', { value: i.fairCents !== undefined && i.fairCents < i.totalCents ? (i.fairCents / 100).toFixed(2) : '' }))}${button('Send back', 'secondary', 'type="submit"')}`)}</details>
      ${dup ? '' : `<details style="margin-top:8px"><summary>Void it</summary>${form('inv_void', i.id, back, `${field('Why', input('reason', { placeholder: 'e.g. Billed to the wrong company', required: true }))}${button('Void', 'danger', 'type="submit"')}`)}</details>`}`);
  }
  if (office(c) && i.status === 'approved') acts.push(`<h3>Changed your mind?</h3><p class="small muted" style="margin-top:0">It isn't paid yet, so you can still send it back.</p>${form('inv_dispute', i.id, back, `${field('What to fix', input('reason', { required: true }))}${button('Send back', 'secondary', 'type="submit"')}`)}`);
  if (i.status === 'approved' && payer(c)) acts.push(i.approvedBy === staffName(c)
    ? `<h3>Pay</h3><p class="small muted" style="margin-top:0">You approved this invoice, so someone else in accounting pays it. Two people stand behind every payment.</p>`
    : `<h3>Pay</h3>${form('inv_pay', '', back, `<input type="hidden" name="ids" value="${esc(i.id)}">${field('How', select('method', [['ach', METHOD.ach], ['check', METHOD.check]], 'ach'))}${button(`Pay ${money(i.totalCents)}`, 'primary', 'type="submit"')}<p class="small muted" style="margin:8px 0 0">Simulated. Nothing leaves a bank; the payment is queued back to ${esc(unitInfo(x, i.unitId)?.system ?? 'the source system')}.</p>`)}`);
  if (!acts.length && i.status === 'review' && !office(c)) acts.push('<p class="small muted" style="margin:0">The maintenance office reviews invoices. Once approved, it shows under To pay.</p>');

  const ai = aiCard(c, i);
  const ev = invoices(x).events(i.id).slice().reverse();
  const timeline = `<ul class="timeline">${ev.map((e) => `<li class="${e.by === 'System' || e.by === 'AI' ? 'system' : ''}"><div class="when">${esc(fmtWhen(e.at))} · ${esc(e.by)}${e.audience === 'office' ? ' · office only' : ''}</div><div class="what">${esc(e.text)}</div></li>`).join('')}</ul>`;
  return `${note}<div class="split"><div>${lines}${checks}<h2>What happened</h2>${timeline}</div><div>${acts.length ? card(acts.join('<hr style="border:0;border-top:1px solid var(--hair);margin:16px 0">'), 'next') : ''}${jobCard}${ai}<p class="small"><a href="/invoices">← All invoices</a></p></div></div>`;
}

const turnLink = (c: WebContext, turnId: string) => {
  const t = turns(c.x).get(turnId);
  if (!t) return '';
  const label = `Turn for ${short(unitInfo(c.x, t.unitId)?.label ?? '')}`;
  return office(c) || can(c, 'leasing.view') ? `<a href="/turns/${t.id}">${esc(label)}</a>` : esc(label);
};

/** A first draft of what to tell the vendor, from the checks that failed. */
function disputeDraft(i: Invoice): string {
  const parts = flags(i).filter((k) => ['rate', 'trip', 'parts', 'hours', 'math', 'itemized'].includes(k.key)).map((k) => k.text.replace(/\.$/, ''));
  return parts.length ? `${parts.join('. ')}. Please send a corrected invoice.` : '';
}

function aiCard(c: WebContext, i: Invoice): string {
  if (!office(c) && !payer(c)) return '';
  const body = i.ai
    ? `<p class="src">${esc(i.ai.summary)}</p>${i.ai.concerns.length ? `<ul class="aisug">${i.ai.concerns.map((k) => `<li>${esc(k.text)}</li>`).join('')}</ul>` : ''}<p class="src">A second look only. It never approves, changes or pays an invoice.</p>`
    : !c.x.ai?.available ? '<p class="src">AI is off. When it\'s on, it reads each bill against the job and points out prices that look high for the work, or work that doesn\'t match what was reported. The checks above run either way.</p>'
    : `<p class="src">${esc(i.aiSkipped ? `AI didn't help on this one: ${i.aiSkipped}` : 'AI is reading the bill. Refresh in a moment.')}</p>`;
  const r = i.aiRead;
  const reading = r && !r.used ? `<div style="margin-top:12px"><p class="src"><strong>The AI read the bill as ${plural(r.lines.length, 'line')}, ${money(r.totalCents)}:</strong></p><ul class="aisug">${r.lines.map((l) => `<li>${esc(LINE_LABEL[l.kind])}: ${esc(l.description)}${l.hours ? `, ${l.hours} h` : ''}, ${money(l.cents)}</li>`).join('')}${r.taxCents ? `<li>Tax ${money(r.taxCents)}</li>` : ''}</ul>
      ${office(c) && i.status === 'review' ? form('inv_ai_read', i.id, `/invoices/${i.id}`, `${button('Use this reading', 'secondary', 'type="submit"')}<span class="small muted" style="margin-left:8px">The checks run again on it. Compare it with the bill first.</span>`) : ''}</div>`
    : r?.used ? '<p class="src">The lines above are the AI\'s reading of the bill, used by the office.</p>'
    : i.aiReadSkipped ? `<p class="src">${esc(`AI couldn't read the bill: ${i.aiReadSkipped}`)}</p>` : '';
  return `<section class="est"><div class="bhead"><span class="spark">✦</span><strong>AI's second look</strong></div>${body}${reading}</section>`;
}

// ── Pieces for other pages ─────────────────────────────────────────────────

/** For a vendor's finish form and corrected invoice: the bill, line by line, with the agreed rates filled in. */
export function billFields(c: WebContext, w: WorkOrder, opts: { total?: boolean } = {}): string {
  const t = termsFor(c.x, w.assignee?.userId ?? '');
  const money2 = (cents: number) => (cents / 100).toFixed(2);
  return `<div class="billgrid">
    ${field('Invoice number', input('number', { placeholder: 'From your bill' }))}
    ${field('Trip charge', input('trip', { value: t ? money2(t.tripCents) : '', placeholder: '0.00' }), t ? `Agreed: ${money(t.tripCents)}` : '')}
    ${field('Labor hours', input('hours', { type: 'number', step: '0.25', min: '0', placeholder: 'e.g. 1.5' }))}
    ${field('Hourly rate', input('rate', { value: t ? money2(t.hourlyCents) : '' }), t ? `Agreed: ${money(t.hourlyCents)}` : '')}
    ${field('Parts', input('parts', { placeholder: '0.00' }))}
    ${field('What parts', input('partsWhat', { placeholder: 'e.g. Fill valve and flapper' }))}
    ${field('Parts receipt total', input('receipt', { placeholder: 'What you paid' }), t ? `Parts up to ${pct(t.partsMarkup)} over the receipt` : '')}
    ${opts.total === false ? '' : field('Or just the total', input('invoice', { placeholder: 'e.g. 185.00' }), 'If you don\'t itemize, the office checks it by hand')}
  </div>`;
}

/** Read the bill lines from a finish or correction form. */
export function linesFrom(f: URLSearchParams): { lines: InvoiceLine[]; number: string; total?: number } {
  const n = (k: string) => { const s = (f.get(k) ?? '').replace(/[$,\s]/g, ''); return s ? toCents(s) : undefined; };
  const lines: InvoiceLine[] = [];
  const trip = n('trip');
  const hours = Number(f.get('hours') ?? '') || 0;
  const rate = n('rate');
  const parts = n('parts');
  const receipt = n('receipt');
  if (hours > 0) {
    if (!rate) throw new WorkflowError('Enter your hourly rate.');
    lines.push({ kind: 'labor', description: 'Labor', hours, rateCents: rate, cents: Math.round(hours * rate) });
  }
  if (parts) lines.push({ kind: 'parts', description: (f.get('partsWhat') ?? '').trim() || 'Parts', cents: parts, ...(receipt ? { receiptCents: receipt } : {}) });
  // A trip charge alone isn't a bill: it's filled in from the agreed rate. Count it only with other lines.
  if (trip && lines.length) lines.unshift({ kind: 'trip', description: 'Trip charge', cents: trip });
  const total = n('invoice');
  if (!lines.length && total) lines.push({ kind: 'total', description: 'Job total', cents: total });
  return { lines, number: (f.get('number') ?? '').trim(), total: lines.length && lines[0].kind === 'total' ? total : undefined };
}

/** For the work order page: the invoice line, and for the vendor, a sent-back note with the form to correct it. */
export function invoiceRow(c: WebContext, w: WorkOrder, who: { office: boolean; vendor: boolean }): string {
  const i = invoiceFor(c.x, w.id) ?? invoices(c.x).all().filter((r) => r.woId === w.id).pop();
  if (!i) return w.invoiceCents !== undefined && (who.office || who.vendor) ? `<dt>Invoice</dt><dd>${money(w.invoiceCents)} ${w.invoiceApproved ? chip('Approved', 'good') : chip('Needs approval', 'warn')}</dd>` : '';
  if (!who.office && !who.vendor) return '';
  const label = `${esc(i.number)}, ${money(i.totalCents)}`;
  const link = who.office && (office(c) || payer(c)) ? `<a href="/invoices/${i.id}">${label}</a>` : label;
  const why = i.status === 'disputed' ? `<div class="small">${esc(i.disputeReason ?? '')}${i.offerCents ? `. The office would pay ${money(i.offerCents)}` : ''}.</div>` : i.status === 'review' && who.office ? `<div class="small muted">${esc(flagWords(i))}</div>` : i.status === 'paid' ? `<div class="small muted">${esc(fmtDate(i.paidAt!.slice(0, 10)))}, ${esc(i.paidRef ?? '')} (simulated)</div>` : '';
  return `<dt>Invoice</dt><dd>${link} ${statusChip(i)}${why}</dd>`;
}

/** For the vendor: correct an invoice the office sent back. */
export function correctForm(c: WebContext, w: WorkOrder): string {
  const i = invoiceFor(c.x, w.id);
  if (!i || i.status !== 'disputed') return '';
  return `<h3>Send a corrected invoice</h3><p class="small" style="margin-top:0">The office sent ${esc(i.number)} back: ${esc(i.disputeReason ?? '')}.${i.offerCents ? ` They would pay ${money(i.offerCents)}.` : ''}</p>${form('inv_correct', i.id, `/work/${w.id}`, `${billFields(c, w)}${button('Send corrected invoice', 'primary', 'type="submit"')}`)}`;
}

/** For the vendor's job list: their invoices with where each stands. */
export function vendorInvoices(c: WebContext): string {
  const me = userOf(c).id;
  const mine = invoices(c.x).all().filter((i) => i.vendorId === me && i.status !== 'replaced').reverse();
  return table(['Invoice', 'Job', 'Amount', 'Status'], mine.map((i) => {
    const w = i.woId ? work(c.x).get(i.woId) : undefined;
    return [esc(i.number), w ? `<a href="/work/${w.id}">${esc(w.title)}</a>` : '', money(i.totalCents),
      `${statusChip(i)}${i.status === 'disputed' ? `<div class="small">${esc(i.disputeReason ?? '')}.</div>` : i.status === 'paid' ? `<div class="small muted">${esc(fmtDate(i.paidAt!.slice(0, 10)))}, ${esc(i.paidRef ?? '')}</div>` : ''}`];
  }), { numeric: [2], empty: 'No invoices yet.' });
}

/** For the turn page: what vendors have billed for this turn. */
export function turnBills(c: WebContext, turnId: string): string {
  const s = turnSpend(c.x, turnId);
  if (!s.count) return '';
  return `<dt>Vendor bills</dt><dd>${money(s.cents)} on ${plural(s.count, 'invoice')}${s.open ? `, ${s.open} to review` : ''}</dd>`;
}

/** After a vendor sends a bill: what to tell them. */
export function sentMessage(i: Invoice): string {
  if (i.status === 'approved') return `Invoice ${i.number} for ${money(i.totalCents)} approved. It's in line for payment.`;
  return `Invoice ${i.number} sent. The office will look at it first: ${flagWords(i)}.`;
}

// ── Actions ────────────────────────────────────────────────────────────────

export function invoiceAct(c: WebContext, action: string, f: URLSearchParams): { ok: string; to?: string } {
  const x = c.x;
  const by = staffName(c);
  const deny = (m: string): never => { throw new WorkflowError(m); };
  const officeOnly = () => { if (!office(c)) deny('Only the maintenance office reviews invoices. Ask the maintenance supervisor or a property manager.'); };
  const id = f.get('id') ?? '';
  switch (action) {
    case 'inv_enter': {
      officeOnly();
      const w = work(x).get(f.get('wo') ?? '') ?? deny('Pick the job this bill is for.');
      if (!seesProp(c, w.propertyId)) deny('That job is at a property you aren\'t assigned to.');
      if (w.assignee?.kind !== 'vendor') deny('That job didn\'t go to a vendor.');
      const text = (f.get('text') ?? '').trim() || deny('Paste the bill\'s text.');
      const r = readBill(text);
      const lines = r.lines.length ? r.lines : r.totalCents ? [{ kind: 'total' as const, description: 'Job total', cents: r.totalCents }] : deny('Couldn\'t find any amounts in that text. Check it has a line like "Labor 2 hrs @ $95.00  $190.00".');
      const i = submitInvoice(x, { vendorId: w.assignee.userId!, woId: w.id, number: r.number ?? `${w.id.toUpperCase()}-${x.today}`, date: r.date, lines, taxCents: r.taxCents, totalCents: r.totalCents, source: 'office', text, unread: r.unread }, by);
      const unread = r.unread.length ? ` Couldn't read ${plural(r.unread.length, 'line')}; check the bill.${x.ai?.available ? ' AI is reading it too.' : ''}` : '';
      return { ok: `Read ${plural(i.lines.length, 'line')} for ${money(i.totalCents)}. ${i.status === 'approved' ? 'Every check passed, so it\'s approved.' : `To look at: ${flagWords(i)}.`}${unread}`, to: `/invoices/${i.id}` };
    }
    case 'inv_terms': {
      officeOnly();
      const cents = (k: string) => toCents((f.get(k) ?? '').replace(/[$,\s]/g, '')) ?? deny('Enter each rate as a dollar amount.');
      const mk = Number((f.get('markup') ?? '').replace('%', ''));
      if (!Number.isFinite(mk)) deny('Enter the parts markup as a percent, like 15.');
      const t = saveTerms(x, id, { hourlyCents: cents('hourly'), tripCents: cents('trip'), partsMarkup: Math.round(mk * 100) }, by);
      return { ok: `Rates saved for ${vendors().find((v) => v.id === t.vendorId)?.name ?? 'the vendor'}. New invoices are checked against them.` };
    }
    case 'inv_correct': {
      const i = invoices(x).get(id) ?? deny('That invoice isn\'t on file.');
      if (userOf(c).id !== i.vendorId) deny('Only the vendor who sent it can correct it.');
      const b = linesFrom(f);
      if (!b.lines.length) deny('Enter the corrected invoice: the lines, or the total.');
      const n = submitInvoice(x, { vendorId: i.vendorId, woId: i.woId, number: b.number || `${i.number}-R`, lines: b.lines, totalCents: b.total, source: 'portal', replaces: i.id }, by);
      return { ok: sentMessage(n) };
    }
  }
  const one = () => {
    const i = invoices(x).get(id) ?? deny('That invoice isn\'t on file.');
    if (!seesInv(c, i)) deny('That invoice is at a property you aren\'t assigned to.');
    return i;
  };
  switch (action) {
    case 'inv_ai_read': {
      officeOnly();
      const i = useAiReading(x, one().id, by);
      return { ok: `Using the AI's reading: ${plural(i.lines.length, 'line')}, ${money(i.totalCents)}. ${i.status === 'review' && flags(i).length ? `To look at: ${flagWords(i)}.` : 'Every check passed.'}`, to: `/invoices/${i.id}` };
    }
    case 'inv_approve': { officeOnly(); const i = approve(x, one().id, by, f.get('note') ?? ''); return { ok: `Approved ${money(i.totalCents)}. Accounting can pay it now.` }; }
    case 'inv_dispute': {
      officeOnly();
      const offer = (f.get('offer') ?? '').trim();
      const i = dispute(x, one().id, by, f.get('reason') ?? '', offer ? toCents(offer.replace(/[$,]/g, '')) ?? deny('Enter what you\'d pay as a dollar amount.') : undefined);
      return { ok: `Sent back to ${i.vendorName}. They'll see why on the job (message simulated).` };
    }
    case 'inv_void': { officeOnly(); one(); voidInvoice(x, id, by, f.get('reason') ?? ''); return { ok: 'Voided. It can\'t be paid.' }; }
    case 'inv_pay': {
      if (!payer(c)) deny('Only accounting pays invoices. Ask Lena or another accountant.');
      const ids = f.getAll('ids').filter(Boolean);
      for (const k of ids) { const i = invoices(x).get(k); if (!i || !seesInv(c, i)) deny('One of those invoices is at a property you aren\'t assigned to.'); }
      const paid = pay(x, ids, by, (f.get('method') ?? 'ach') as PayMethod);
      return { ok: `Paid ${plural(paid.length, 'invoice')}, ${money(paid.reduce((s, i) => s + i.totalCents, 0))} by ${METHOD[paid[0].method!].toLowerCase()} (simulated).` };
    }
    default: return deny('That action isn\'t known.');
  }
}
