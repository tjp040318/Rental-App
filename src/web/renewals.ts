// Renewals, staff side: the list of leases coming up, and the Renewal tab in the side panel
// where the office drafts terms, sends them, follows up, and countersigns.
import type { WebContext } from './context.ts';
import { can, households, seesHousehold } from './context.ts';
import { whoCan } from '../auth/roles.ts';
import { esc, card, chip, stat, table, tabs, form, button, field, input } from './ui.ts';
import { unitInfo, money, fmtDate, fmtWhen } from '../ops/leasing.ts';
import type { Household } from '../ops/types.ts';
import { fullMonthlyCents, RENEWAL, addDays } from '../ops/rules.ts';
import { currentLease, renewalDraft, renewalTodo, renewalBucket, TERM_LABEL } from '../ops/renewals.ts';
import type { RenewalBucket, RenewalTerm } from '../ops/renewals.ts';
import { householdDrawer, openHref, personCell } from './panel.ts';

const BUCKETS: { key: RenewalBucket; label: string; empty: string }[] = [
  { key: 'to_offer', label: 'To offer', empty: 'No leases in the offer window without an offer.' },
  { key: 'waiting', label: 'Waiting on residents', empty: 'No offers out right now.' },
  { key: 'to_sign', label: 'To countersign', empty: 'Nothing waiting for a countersignature.' },
  { key: 'moving_out', label: 'Moving out', empty: 'Nobody has given notice.' },
  { key: 'renewed', label: 'Renewed', empty: 'No renewals finished yet.' },
];

const daysTo = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);

/** How many renewals need the office: offers to make and renewals to countersign. Shown on the menu. */
export function renewalCount(c: WebContext): number {
  return households(c).filter((h) => { const b = renewalBucket(c.x, h); return b === 'to_offer' || b === 'to_sign'; }).length;
}

export function renewalsPage(c: WebContext, url: URL): { body: string; panel: string } {
  const { x } = c;
  const openId = url.searchParams.get('open') ?? undefined;
  const openH = openId ? x.ops.get(openId) : undefined;
  const panel = openH && seesHousehold(c, openH) ? householdDrawer(c, openH, '/renewals', url.searchParams.get('ptab'), url.searchParams.get('hf') ?? 'all') : '';
  const all = households(c).map((h) => ({ h, b: renewalBucket(x, h) })).filter((r): r is { h: Household; b: RenewalBucket } => !!r.b);
  const count = (k: RenewalBucket) => all.filter((r) => r.b === k).length;
  const want = url.searchParams.get('tab') as RenewalBucket | null;
  const first = BUCKETS.find((b) => count(b.key))?.key ?? 'to_offer';
  const tab = BUCKETS.some((b) => b.key === want) ? want! : first;
  const rows = all.filter((r) => r.b === tab).map(({ h }) => {
    const cur = currentLease(x, h);
    const r = h.renewal;
    const end = r?.leaseEnd ?? cur?.end ?? '';
    const left = end ? daysTo(c.today, end) : 0;
    const twelve = r?.options.find((o) => o.months === 12);
    const status = statusLine(c, h);
    return [`<a class="plink" href="${openHref('/renewals', h.id)}">${personCell(h.name, unitInfo(x, h.unitId)?.label ?? '')}</a>`,
      end ? `${esc(fmtDate(end))}${tab === 'renewed' ? '' : ` <span class="chip ${left <= 45 ? 'warn' : 'gray'}">${left} days</span>`}` : '<span class="dim">—</span>',
      cur ? `${esc(money(r?.currentRentCents ?? cur.rentCents))}${cur.rentGuessed && !r ? ' <span class="chip warn" title="The system didn\'t send this lease\'s rent">check</span>' : ''}` : '—',
      tab === 'moving_out' ? esc(r?.moveOutDate ? fmtDate(r.moveOutDate) : '') : twelve ? esc(money(twelve.rentCents)) : tab === 'to_offer' ? `<span class="dim">${esc(money(renewalDraft(x, h).options[0].rentCents))} suggested</span>` : '—',
      `<span class="small">${status}</span>`];
  });
  const headers = ['Household', tab === 'renewed' ? 'Old lease ended' : 'Lease ends', 'Rent now', tab === 'moving_out' ? 'Moving out' : '12-month offer', 'Where it stands'];
  const kept = all.filter((r) => r.b === 'renewed').length;
  const decided = kept + all.filter((r) => r.b === 'moving_out').length;
  const body = `<div class="stats">
    ${stat('To offer', String(count('to_offer')), `leases ending in ${RENEWAL.windowDays} days`, '/renewals?tab=to_offer')}
    ${stat('Waiting on residents', String(count('waiting')), 'offers out', '/renewals?tab=waiting')}
    ${stat('To countersign', String(count('to_sign')), count('to_sign') ? 'everyone else signed' : 'none waiting', '/renewals?tab=to_sign')}
    ${stat('Staying', decided >= 3 ? `${Math.round((kept / decided) * 100)}%` : '—', `${kept} renewed, ${count('moving_out')} moving out${decided < 3 ? ' so far' : ''}`)}
  </div>
  ${tabs(BUCKETS.map((b) => ({ label: b.label, href: `/renewals?tab=${b.key}`, on: b.key === tab, count: count(b.key) })))}
  ${table(headers, rows, { empty: BUCKETS.find((b) => b.key === tab)!.empty })}
  <p class="small muted" style="margin-top:12px">Offers open ${RENEWAL.windowDays} days before a lease ends. Suggested terms move toward the listed rent, capped at ${Math.round(RENEWAL.maxIncrease * 100)}% a year. You change any of it before it goes out. These rules are a starting point to check with a lawyer.</p>`;
  return { body, panel };
}

function statusLine(c: WebContext, h: Household): string {
  const r = h.renewal;
  const t = renewalTodo(c.x, h);
  if (r?.status === 'offered') {
    const signed = r.signers.filter((s) => s.signedAt);
    const late = r.respondBy && r.respondBy < c.today;
    return `${esc(signed.length ? `${signed.map((s) => s.name).join(', ')} signed for ${TERM_LABEL[r.chosen!].toLowerCase()}` : r.viewedAt ? `Opened ${fmtDate(r.viewedAt.slice(0, 10))}` : 'Not opened yet')}. ${late ? chip(`Answer was due ${fmtDate(r.respondBy!)}`, 'warn') : esc(`Answer by ${fmtDate(r.respondBy!)}`)}`;
  }
  if (r?.status === 'renewed') return esc(`${TERM_LABEL[r.chosen!]} from ${fmtDate(r.newStart!)}`);
  if (r?.status === 'notice') return esc(r.reason ? `Gave notice: ${r.reason}` : 'Gave notice');
  return esc(t?.detail ?? '');
}

/** The Renewal tab in the side panel. */
export function renewalPanel(c: WebContext, h: Household, here: string, pop: (id: string, title: string, body: string) => string): string {
  const { x } = c;
  const r = h.renewal;
  const cur = currentLease(x, h);
  const fact = (label: string, value: string) => value ? `<div><dt>${esc(label)}</dt><dd>${value}</dd></div>` : '';
  const busy = (label: string, kind: 'primary' | 'secondary' | 'ghost' | 'danger' = 'primary') => button(label, kind, 'data-busy="Working"');
  const out: string[] = [];
  const end = r?.leaseEnd ?? cur?.end;
  out.push(card(`<dl class="facts">${fact('Lease ends', end ? `${esc(fmtDate(end))} <span class="small muted">${daysTo(c.today, end) >= 0 ? `in ${daysTo(c.today, end)} days` : `${-daysTo(c.today, end)} days ago`}</span>` : 'No end date')}
    ${fact('On the lease', esc((r?.signers.map((s) => s.name) ?? cur?.people ?? [h.name]).join(', ')))}${fact('Rent now', cur ? esc(money(r?.currentRentCents ?? cur.rentCents)) + (cur.rentGuessed ? ' <span class="chip warn">listed rent, not from the lease</span>' : '') : '')}
    ${fact('Listed rent for this home', esc(money(unitInfo(x, h.unitId)?.rentCents ?? 0)))}</dl>`));

  const noticeBtn = () => {
    if (!can(c, 'leasing.work') || r?.status === 'signed' || r?.status === 'notice' || r?.status === 'renewed') return '';
    const box = form('give_notice', h.id, here, `<div class="fields">${field('Move-out day', input('moveOut', { type: 'date', value: end ?? addDays(c.today, 30), required: true }))}${field('Why they\'re leaving', input('reason', { placeholder: 'Optional: bought a house, job move, price' }))}</div>
      <p class="small muted">Use this when they told you by phone, email or letter. It closes any open offer and starts the move-out.</p><div class="btnrow">${busy('Record notice')}<a class="btn ghost" href="#">Cancel</a></div>`);
    return `<a class="btn ghost" href="${pop(`m-notice-${h.id}`, `Record ${h.name}'s notice`, box)}">They're moving out</a>`;
  };

  if (!r || r.status === 'withdrawn') {
    if (!cur?.end) return out.join('') + `<p class="note">This lease has no end date, so there's nothing to renew.</p>`;
    const left = daysTo(c.today, cur.end);
    if (left > RENEWAL.windowDays) return out.join('') + `<p class="note">Offers open ${RENEWAL.windowDays} days before the lease ends, on ${esc(fmtDate(addDays(cur.end, -RENEWAL.windowDays)))}. It'll show up on Today then.</p><div class="btnrow">${noticeBtn()}</div>`;
    if (left < 0) return out.join('') + `<p class="note">This lease ended ${esc(fmtDate(cur.end))} and nothing new is on file. Check the system it came from.</p>`;
    const d = renewalDraft(x, h);
    if (!can(c, 'lease.send')) {
      out.push(`<p class="note">A ${esc(whoCan('lease.send'))} sends renewal offers. Suggested: 12 months at ${esc(money(d.options[0].rentCents))}.</p><div class="btnrow">${noticeBtn()}</div>`);
      return out.join('');
    }
    const opt = (m: RenewalTerm) => d.options.find((o) => o.months === m)!;
    const rentField = (m: RenewalTerm, label: string, hint: string) => field(label, input(`rent${m}`, { value: (opt(m).rentCents / 100).toFixed(2), required: m === 12 }), hint);
    out.push(card(`<div class="eyebrow" style="color:var(--accent)">${r?.status === 'withdrawn' ? 'Offer again' : 'Draft offer'}</div><h3>Offer ${esc(h.name)} a renewal</h3>
      ${d.rentGuessed ? `<p class="note warn">${esc(d.why[0])}</p>` : ''}
      ${form('send_renewal', h.id, here, `<div class="fields">${rentField(12, '12-month rent', `Rent now ${money(d.currentRentCents)}`)}${rentField(6, '6-month rent', 'Clear it to leave this out')}${rentField(0, 'Month-to-month rent', 'Clear it to leave this out')}
        ${field('Answer by', input('respondBy', { type: 'date', value: d.respondBy, required: true }), `Lease ends ${fmtDate(d.leaseEnd)}`)}</div>
        <ul class="small muted" style="margin:6px 0 10px;padding-left:18px">${d.why.slice(d.rentGuessed ? 1 : 0).map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
        <p class="small muted">Everyone on the lease gets it by email and text, with the full monthly price for each choice (simulated). They pick and sign in their portal.</p>
        <div class="btnrow">${busy('Send the offer')}${noticeBtn()}</div>`)}`, 'next'));
    return out.join('');
  }

  const optRows = r.options.map((o) => `<tr${r.chosen === o.months ? ' class="total"' : ''}><td>${esc(TERM_LABEL[o.months])}${r.chosen === o.months ? ' · picked' : ''}</td><td class="num">${esc(money(o.rentCents))}</td><td class="num">${o.rentCents > r.currentRentCents ? `+${esc(money(o.rentCents - r.currentRentCents))}` : 'same'}</td></tr>`).join('');
  const optTable = r.options.length ? `<table class="lines"><tr><td class="small muted">Term</td><td class="num small muted">Rent</td><td class="num small muted">Change</td></tr>${optRows}</table>` : '';
  const signers = `<ul class="checklist">${r.signers.map((s) => `<li><div class="checkrow"><span class="tick${s.signedAt ? ' on' : ''}">${s.signedAt ? '✓' : ''}</span><span>${esc(s.name)}</span><span class="small muted" style="margin-left:auto">${s.signedAt ? `signed ${esc(fmtWhen(s.signedAt))}` : 'waiting'}</span></div></li>`).join('')}</ul>`;

  if (r.status === 'offered') {
    const late = r.respondBy && r.respondBy < c.today;
    const withdraw = can(c, 'lease.send') ? `<a class="btn ghost" href="${pop(`m-wd-${h.id}`, `Withdraw the offer to ${h.name}?`, form('withdraw_renewal', h.id, here, `<p>They'll no longer see it in their portal. You can send a new one after (simulated notice to them).</p><div class="btnrow">${busy('Withdraw offer', 'danger')}<a class="btn ghost" href="#">Keep it</a></div>`))}">Withdraw</a>` : '';
    out.push(card(`<div class="eyebrow" style="color:var(--accent)">Offer out</div><h3>Sent ${esc(fmtDate(r.sentAt!.slice(0, 10)))}${r.sentBy ? ` by ${esc(r.sentBy)}` : ''}</h3>
      <p class="small muted" style="margin-top:0">${r.viewedAt ? `Opened ${esc(fmtWhen(r.viewedAt))}` : 'Not opened yet'}${r.remindedAt ? ` · reminded ${esc(fmtWhen(r.remindedAt))}` : ''} · ${late ? `<strong>answer was due ${esc(fmtDate(r.respondBy!))}</strong>` : `answer by ${esc(fmtDate(r.respondBy!))}`}</p>
      ${optTable}<h3 style="margin-top:14px">Signatures</h3>${signers}
      <div class="btnrow">${can(c, 'leasing.work') ? form('remind_renewal', h.id, here, busy('Send a reminder', 'secondary')) : ''}${withdraw}${noticeBtn()}</div>`, 'next'));
  } else if (r.status === 'signed') {
    const opt = r.options.find((o) => o.months === r.chosen)!;
    out.push(card(`<div class="eyebrow" style="color:var(--accent)">Ready for you</div><h3>Everyone signed: ${esc(TERM_LABEL[opt.months].toLowerCase())} at ${esc(money(opt.rentCents))}</h3>
      <p class="small muted" style="margin-top:0">New lease from ${esc(fmtDate(addDays(r.leaseEnd, 1)))}. All in, ${esc(money(fullMonthlyCents(opt.rentCents)))} a month.</p>${signers}
      <div class="btnrow">${can(c, 'lease.countersign') ? form('countersign_renewal', h.id, here, busy('Countersign the renewal')) : `<span class="small muted">Waiting on a ${esc(whoCan('lease.countersign'))} to countersign.</span>`}</div>`, 'next'));
  } else if (r.status === 'renewed') {
    const opt = r.options.find((o) => o.months === r.chosen)!;
    const sync = r.writeBackId ? (c.store.db.prepare('SELECT status FROM outbox WHERE id = ?').get(r.writeBackId) as { status: string } | undefined)?.status : undefined;
    out.push(card(`<h3>${chip('Renewed', 'good')} ${esc(TERM_LABEL[opt.months])} at ${esc(money(opt.rentCents))}</h3>
      <dl class="facts">${fact('New dates', `${esc(fmtDate(r.newStart!))}${r.newEnd ? ` to ${esc(fmtDate(r.newEnd))}` : ', month to month'}`)}${fact('Countersigned', `${esc(fmtWhen(r.countersignedAt!))} by ${esc(r.countersignedBy ?? '')}`)}
      ${fact('Sent to their system', sync ? esc(sync === 'pending' ? 'Queued' : sync === 'kept' ? 'Not needed: this property runs on HaiRent' : sync) : 'Not connected')}</dl>`) + signers);
  } else if (r.status === 'notice') {
    const left = daysTo(c.today, r.moveOutDate!);
    out.push(card(`<div class="eyebrow">Moving out</div><h3>${esc(fmtDate(r.moveOutDate!))} <span class="small muted">${left >= 0 ? `in ${left} days` : 'passed'}</span></h3>
      <p class="small muted" style="margin-top:0">Notice given ${esc(fmtWhen(r.noticeAt!))}${r.noticeBy ? ` by ${esc(r.noticeBy)}` : ''}${r.reason ? `. Reason: ${esc(r.reason)}` : ''}.</p>
      <p class="note">The move-out checklist, walk-through and deposit statement are on the <a href="${esc(here.replace(/ptab=renewal/, 'ptab=moveout'))}">Move-out tab</a>.</p>
      <div class="btnrow">${can(c, 'lease.send') ? form('withdraw_renewal', h.id, here, busy('They changed their mind', 'ghost')) : ''}</div>`));
  }
  return out.join('');
}
