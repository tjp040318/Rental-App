// Move-outs, staff side: the list of everyone leaving, and the Move-out tab in the side
// panel where the office books the walk-through, inspects room by room, gets the keys
// back, settles the deductions and sends the itemized deposit statement.
import type { WebContext } from './context.ts';
import { can, households, seesHousehold } from './context.ts';
import { whoCan } from '../auth/roles.ts';
import { esc, card, chip, stat, table, tabs, form, button, field, input, select } from './ui.ts';
import { unitInfo, money, fmtDate, fmtWhen } from '../ops/leasing.ts';
import type { Household } from '../ops/types.ts';
import { DEDUCTION_KINDS, MOVE_OUT } from '../ops/rules.ts';
import type { DeductionKind } from '../ops/rules.ts';
import { ROOMS, moveOutBucket, moveOutTodo, statementDraft, statementDue, finalDue, daysBetween, kindLabel, moveInReport } from '../ops/moveout.ts';
import type { MoveOutBucket, DepositStatement, Deduction, RoomCheck } from '../ops/moveout.ts';
import { householdDrawer, openHref, personCell } from './panel.ts';
import { turns, viewTurn } from '../ops/turns.ts';

/** After the keys are back: where the home's turn stands, for anyone who can open it. */
function turnLink(c: WebContext, h: Household): string {
  const t = turns(c.x).all().find((r) => r.fromHouseholdId === h.id);
  if (!t || !(can(c, 'leasing.view') || can(c, 'maintenance.all'))) return '';
  const v = viewTurn(c.x, t);
  return `<div class="small"><a href="/turns/${t.id}">${t.status === 'ready' ? 'Home turned and ready' : `Turn under way, ${v.done} of ${v.total} steps`}</a>${v.atRisk ? ` ${chip('At risk', 'bad')}` : ''}</div>`;
}

const BUCKETS: { key: MoveOutBucket; label: string; empty: string }[] = [
  { key: 'upcoming', label: 'Moving out', empty: 'Nobody has given notice.' },
  { key: 'inspect', label: 'To inspect', empty: 'No homes waiting on an inspection.' },
  { key: 'statement', label: 'Deposit statement due', empty: 'No deposit statements waiting.' },
  { key: 'done', label: 'Closed', empty: 'No deposits returned yet.' },
];

/** How many move-outs need the office now: inspections, statements, and keys that are late. */
export function moveOutCount(c: WebContext): number {
  return households(c).filter((h) => { const b = moveOutBucket(h); return b === 'inspect' || b === 'statement' || (b === 'upcoming' && moveOutTodo(c.x, h)?.urgency === 'now'); }).length;
}

export function moveOutsPage(c: WebContext, url: URL): { body: string; panel: string } {
  const { x } = c;
  const openId = url.searchParams.get('open') ?? undefined;
  const openH = openId ? x.ops.get(openId) : undefined;
  const panel = openH && seesHousehold(c, openH) ? householdDrawer(c, openH, '/moveouts', url.searchParams.get('ptab'), url.searchParams.get('hf') ?? 'all') : '';
  const all = households(c).map((h) => ({ h, b: moveOutBucket(h) })).filter((r): r is { h: Household; b: MoveOutBucket } => !!r.b);
  const count = (k: MoveOutBucket) => all.filter((r) => r.b === k).length;
  const want = url.searchParams.get('tab') as MoveOutBucket | null;
  const first = (['statement', 'inspect', 'upcoming'] as MoveOutBucket[]).find((k) => count(k)) ?? 'upcoming';
  const tab = BUCKETS.some((b) => b.key === want) ? want! : first;
  const rows = all.filter((r) => r.b === tab).sort((a, b) => (a.h.moveOut!.moveOutDate < b.h.moveOut!.moveOutDate ? -1 : 1)).map(({ h }) => {
    const m = h.moveOut!;
    const d = statementDraft(x, h);
    const due = m.interim ? finalDue(m) : statementDue(m);
    const left = due ? daysBetween(c.today, due) : undefined;
    const dueCell = tab === 'done' ? esc(m.statement ? `Sent ${fmtDate(m.statement.sentAt.slice(0, 10))}, day ${m.statement.daysAfterKeys}` : '')
      : due ? `${esc(fmtDate(due))} ${chip(left! < 0 ? `${-left!} days late` : `${left} days`, left! <= 7 ? 'warn' : 'gray')}` : '<span class="dim">Starts when the keys are back</span>';
    const money_ = tab === 'done' && m.statement ? `${esc(money(m.statement.refundCents))} back${m.statement.stillOwedCents ? `, ${esc(money(m.statement.stillOwedCents))} owed` : ''}`
      : d.depositCents === undefined ? chip('Deposit not on file', 'warn') : `${esc(money(d.depositCents))}${d.deductedCents ? ` <span class="dim">less ${esc(money(d.deductedCents))}</span>` : ''}`;
    return [`<a class="plink" href="${openHref('/moveouts', h.id)}">${personCell(h.name, unitInfo(x, h.unitId)?.label ?? '')}</a>`,
      esc(fmtDate(m.moveOutDate)), money_, dueCell, `<span class="small">${esc(statusLine(c, h))}</span>`];
  });
  const headers = ['Household', 'Move-out day', tab === 'done' ? 'Deposit result' : 'Deposit', tab === 'done' ? 'Statement' : 'Statement due', 'Where it stands'];
  const soon = all.filter((r) => r.b === 'upcoming' && daysBetween(c.today, r.h.moveOut!.moveOutDate) <= 30).length;
  const dues = all.filter((r) => r.b === 'inspect' || r.b === 'statement').map((r) => (r.h.moveOut!.interim ? finalDue(r.h.moveOut!) : statementDue(r.h.moveOut!))!).sort();
  const closed = all.filter((r) => r.b === 'done' && r.h.moveOut!.statement);
  const onTime = closed.filter((r) => r.h.moveOut!.statement!.daysAfterKeys <= (r.h.moveOut!.interim ? MOVE_OUT.finalDays : MOVE_OUT.returnDays)).length;
  const body = `<div class="stats">
    ${stat('Moving out soon', String(soon), 'in the next 30 days', '/moveouts?tab=upcoming')}
    ${stat('Statements due', String(count('inspect') + count('statement')), 'keys back, deposit not settled', '/moveouts?tab=statement')}
    ${stat('Next deadline', dues[0] ? fmtDate(dues[0]) : '—', dues[0] ? `${daysBetween(c.today, dues[0])} days left` : 'nothing due')}
    ${stat('Sent on time', closed.length ? `${onTime} of ${closed.length}` : '—', 'within the NC window', '/moveouts?tab=done')}
  </div>
  ${tabs(BUCKETS.map((b) => ({ label: b.label, href: `/moveouts?tab=${b.key}`, on: b.key === tab, count: count(b.key) || undefined })))}
  ${table(headers, rows, { empty: BUCKETS.find((b) => b.key === tab)!.empty })}
  <p class="small muted" style="margin-top:12px">North Carolina gives you ${MOVE_OUT.returnDays} days from the day the keys come back to send an itemized statement and any refund, or an interim one with the final by day ${MOVE_OUT.finalDays}. Normal wear and tear can't be charged. These rules are a starting point to check with a lawyer.</p>`;
  return { body, panel };
}

function statusLine(c: WebContext, h: Household): string {
  const m = h.moveOut!;
  if (m.status === 'closed') return m.statement?.method === 'hold' ? 'Refund held: no forwarding address' : 'Statement sent';
  const t = moveOutTodo(c.x, h);
  if (m.status === 'planned') return t?.detail ?? '';
  if (m.interim) return `Interim accounting sent ${fmtDate(m.interim.sentAt.slice(0, 10))}. Final next`;
  return m.inspection ? `Inspected ${fmtDate(m.inspection.doneAt.slice(0, 10))}. ${m.deductions.some((d) => d.suggested) ? 'Suggested charges to check' : 'Ready to send'}` : `Keys back ${fmtDate(m.keysBackAt!.slice(0, 10))}. Not inspected yet`;
}

const READING: Record<RoomCheck['reading'], [string, 'good' | 'bad' | 'warn']> = { wear: ['Normal wear', 'good'], damage: ['Damage', 'bad'], unclear: ['Look again', 'warn'] };
const suggestedChip = (d: Deduction) => d.suggested ? `<span class="aichip" title="${d.suggested === 'ai' ? 'Suggested by AI' : 'Suggested by the price guide rules'}">✦ suggested</span>` : '';

/** The itemized statement, for the panel, the renter's portal and the sent copy. */
export function statementTable(s: { depositCents?: number; lines: Deduction[]; refundCents: number; stillOwedCents: number }, opts: { showMath?: boolean; renter?: boolean } = {}): string {
  const lines = s.lines.map((l) => `<tr><td>${esc(l.description)}<div class="small muted">${esc(kindLabel(l.kind))} · ${esc(DEDUCTION_KINDS[l.kind].law)}${opts.showMath && l.math ? ` · ${esc(l.math)}` : ''}</div></td><td class="num">-${esc(money(l.cents))}</td></tr>`).join('');
  return `<table class="lines"><tr><td>Security deposit held</td><td class="num">${s.depositCents === undefined ? '<span class="dim">not on file</span>' : esc(money(s.depositCents))}</td></tr>${lines || `<tr><td class="muted">${opts.renter ? 'No deductions' : 'No deductions yet'}</td><td class="num">$0.00</td></tr>`}
    <tr class="total"><td>${s.stillOwedCents ? (opts.renter ? 'You still owe' : 'They still owe') : (opts.renter ? 'Coming back to you' : 'Refund')}</td><td class="num">${esc(money(s.stillOwedCents || s.refundCents))}</td></tr></table>`;
}

function sentCard(s: DepositStatement, title: string): string {
  const how = s.method === 'hold' ? `Held for at least ${MOVE_OUT.holdUnclaimedMonths} months: no forwarding address` : s.method === 'bank' ? 'Bank transfer' : `Check mailed to ${s.mailedTo}`;
  return card(`<h3>${esc(title)}</h3><p class="small muted" style="margin-top:0">Sent ${esc(fmtWhen(s.sentAt))} by ${esc(s.by)}, ${s.daysAfterKeys} days after the keys came back. ${esc(s.kind === 'final' ? how : 'Lists the charges known so far.')} (Simulated.)</p>${statementTable(s, { showMath: true })}`);
}

/** The Move-out tab in the side panel. */
export function moveOutPanel(c: WebContext, h: Household, here: string, pop: (id: string, title: string, body: string) => string): string {
  const { x } = c;
  const m = h.moveOut!;
  const fact = (label: string, value: string) => value ? `<div><dt>${esc(label)}</dt><dd>${value}</dd></div>` : '';
  const busy = (label: string, kind: 'primary' | 'secondary' | 'ghost' | 'danger' = 'primary') => button(label, kind, 'data-busy="Working"');
  const work_ = can(c, 'leasing.work');
  const money_ = can(c, 'deposits.return');
  const out: string[] = [];
  const left = daysBetween(c.today, m.moveOutDate);
  const due = m.interim ? finalDue(m) : statementDue(m);
  const dueLeft = due ? daysBetween(c.today, due) : undefined;

  // The clock, first, because it is the one thing that can't slip.
  if (m.status === 'out' && due) {
    out.push(`<div class="note${dueLeft! <= 7 ? ' warn' : ''}"><strong>${esc(m.interim ? 'Final accounting' : 'Deposit statement')} due ${esc(fmtDate(due))}</strong>, ${dueLeft! >= 0 ? `${dueLeft} day${dueLeft === 1 ? '' : 's'} left` : `${-dueLeft!} days late`}. The clock started when the keys came back on ${esc(fmtDate(m.keysBackAt!.slice(0, 10)))}.</div>`);
  }

  const addressBox = form('mo_address', h.id, here, `${field('Forwarding address', input('address', { value: m.forwardingAddress ?? '', placeholder: 'Street, city, state, ZIP', required: true }), 'Where the deposit statement and any refund go')}<div class="btnrow">${busy('Save address')}<a class="btn ghost" href="#">Cancel</a></div>`);
  const walkBox = form('mo_walk', h.id, here, `${field('Day and time', input('at', { type: 'datetime-local', value: m.walkthroughAt ?? `${m.moveOutDate}T10:00`, required: true }))}<p class="small muted">They're welcome to come. It's where you note each room against the move-in report.</p><div class="btnrow">${busy(m.walkthroughAt ? 'Move it' : 'Book it')}<a class="btn ghost" href="#">Cancel</a></div>`);
  const editable = m.status !== 'closed' && work_;
  out.push(card(`<dl class="facts">${fact('Move-out day', `${esc(fmtDate(m.moveOutDate))} <span class="small muted">${left > 0 ? `in ${left} days` : left === 0 ? 'today' : `${-left} days ago`}</span>`)}
    ${fact('Forwarding address', m.forwardingAddress ? esc(m.forwardingAddress) + (editable ? ` <a class="small" href="${pop(`m-addr-${h.id}`, `${h.name}'s forwarding address`, addressBox)}">Change</a>` : '') : `<span class="chip warn">Not given yet</span>${editable ? ` <a class="small" href="${pop(`m-addr-${h.id}`, `${h.name}'s forwarding address`, addressBox)}">Add it</a>` : ''}`)}
    ${fact('Walk-through', m.walkthroughAt ? esc(fmtWhen(m.walkthroughAt)) + (editable && m.status === 'planned' ? ` <a class="small" href="${pop(`m-walk-${h.id}`, `Walk-through with ${h.name}`, walkBox)}">Move</a>` : '') : `<span class="dim">Not booked</span>${editable && m.status === 'planned' ? ` <a class="small" href="${pop(`m-walk-${h.id}`, `Walk-through with ${h.name}`, walkBox)}">Book it</a>` : ''}`)}
    ${fact('Keys back', m.keysBackAt ? `${esc(fmtWhen(m.keysBackAt))}${m.keysBy ? ` · ${esc(m.keysBy)}` : ''}${turnLink(c, h)}` : '<span class="dim">Not yet</span>')}
    ${fact('Deposit held', m.depositCents !== undefined ? `${esc(money(m.depositCents))} <span class="small muted">${m.depositFrom === 'lease' ? 'from the lease signed here' : 'entered by the office'}</span>` : '<span class="chip warn">Not on file</span>')}</dl>
    <ul class="checklist">${m.steps.map((s) => `<li><div class="checkrow"><span class="tick${s.doneAt ? ' on' : ''}">${s.doneAt ? '✓' : ''}</span><span>${esc(s.label)} <span class="dim small">${s.key === 'keys' ? 'office marks it' : 'renter'}</span></span></div></li>`).join('')}</ul>`));

  if (m.depositCents === undefined || (m.depositFrom === 'entered' && m.status !== 'closed')) {
    if (money_ && m.status !== 'closed') out.push(card(`<h3>${m.depositCents === undefined ? 'Enter the deposit held' : 'Deposit held'}</h3><p class="small muted" style="margin-top:0">This lease came from a connected system that didn't send the deposit. Copy it from there so the statement adds up.</p>
      ${form('mo_deposit', h.id, here, `<div class="fields">${field('Deposit held', input('amount', { value: m.depositCents !== undefined ? (m.depositCents / 100).toFixed(2) : '', placeholder: '0.00', required: true }))}</div><div class="btnrow">${busy('Save deposit', m.depositCents === undefined ? 'primary' : 'secondary')}</div>`)}`, m.depositCents === undefined ? 'next' : ''));
  }

  // Inspection: before and after, room by room.
  const insp = m.inspection;
  const before = moveInReport(h);
  const inspectBox = form('mo_inspect', h.id, here, `<p class="small muted" style="margin-top:0">${before ? 'What the move-in report said is next to each room.' : 'There\'s no move-in report on file to compare against.'} Write what you see. Leave a room blank if it looks fine.</p>
    ${ROOMS.map((r) => field(r, input(`room_${r}`, { value: insp?.rooms.find((v) => v.room === r)?.moveOut ?? '', placeholder: 'e.g. Looks fine, or: large stain on the carpet' }), before?.[r] ? `At move-in: ${before[r]}` : '')).join('')}
    <p class="small muted">The rules sort each note into normal wear (never charged), damage (a suggested charge from your price guide, prorated for age) or look again. You decide every charge.</p>
    <div class="btnrow">${busy(insp ? 'Save the new inspection' : 'Save the inspection')}<a class="btn ghost" href="#">Cancel</a></div>`);
  const canInspect = work_ && !m.statement;
  if (insp) {
    const rows = insp.rooms.map((r) => `<tr><td><strong>${esc(r.room)}</strong></td><td class="small muted">${esc(r.moveIn ?? '—')}</td><td class="small">${esc(r.moveOut)}</td><td>${chip(...READING[r.reading])}</td></tr>`).join('');
    const ai = insp.aiNote ? `<div class="ai" style="margin-top:10px"><strong>✦ AI second reading</strong> ${esc(insp.aiNote)}</div>`
      : insp.aiSkipped ? `<p class="small" style="color:var(--ai);margin:10px 0 0">✦ AI second reading skipped: ${esc(insp.aiSkipped)}</p>`
      : x.ai?.available ? `<p class="small" style="color:var(--ai);margin:10px 0 0">✦ AI is reading the inspection. Refresh in a moment.</p>`
      : `<p class="small" style="color:var(--ai);margin:10px 0 0">✦ The rules read each note. An AI second reading, including move-in and move-out photo comparison, turns on when an AI key is set.</p>`;
    out.push(card(`<h3>Inspection <span class="small muted">${esc(fmtWhen(insp.doneAt))} · ${esc(insp.by)}</span></h3>
      <div class="tablewrap"><table><thead><tr><th>Room</th><th>Move-in</th><th>Move-out</th><th>Reads as</th></tr></thead><tbody>${rows}</tbody></table></div>${ai}
      ${canInspect ? `<div class="btnrow"><a class="btn ghost" href="${pop(`m-insp-${h.id}`, `Redo the inspection at ${unitInfo(x, h.unitId)?.label ?? 'the home'}`, inspectBox)}">Redo inspection</a></div>` : ''}`));
  }

  if (m.status === 'planned') {
    const btns: string[] = [];
    if (canInspect && !insp) btns.push(`<a class="btn secondary" href="${pop(`m-insp-${h.id}`, `Move-out inspection, ${unitInfo(x, h.unitId)?.label ?? ''}`, inspectBox)}">Do the walk-through</a>`);
    if (can(c, 'keys')) btns.push(form('mo_keys', h.id, here, busy('Keys are back', left <= 0 ? 'primary' : 'secondary')));
    else btns.push(`<span class="small muted">A ${esc(whoCan('keys'))} marks the keys back.</span>`);
    out.push(card(`<div class="eyebrow" style="color:var(--accent)">Next</div><h3>${left > 0 ? `They move out in ${left} days` : 'Get the keys back'}</h3><p class="small muted" style="margin-top:0">Marking the keys back starts the ${MOVE_OUT.returnDays}-day clock for the deposit statement. ${m.walkthroughAt ? `Walk-through ${esc(fmtWhen(m.walkthroughAt))}.` : 'No walk-through booked yet.'}</p><div class="btnrow">${btns.join('')}</div>`, 'next'));
    return out.join('');
  }

  if (m.status === 'out' && !insp) {
    out.push(card(`<div class="eyebrow" style="color:var(--accent)">Next</div><h3>Inspect the home</h3><p class="small muted" style="margin-top:0">Every room, against the move-in report. Suggested charges come from your price guide.</p>
      <div class="btnrow">${canInspect ? `<a class="btn primary" href="${pop(`m-insp-${h.id}`, `Move-out inspection, ${unitInfo(x, h.unitId)?.label ?? ''}`, inspectBox)}">Do the inspection</a>` : `<span class="small muted">A ${esc(whoCan('leasing.work'))} does the inspection.</span>`}</div>`, 'next'));
  }

  if (m.status === 'out') {
    const d = statementDraft(x, h);
    const lines = d.lines.map((l) => `<tr><td>${esc(l.description)} ${suggestedChip(l)}<div class="small muted">${esc(kindLabel(l.kind))} · ${esc(DEDUCTION_KINDS[l.kind].law)}</div>${l.math ? `<div class="small" style="color:var(--ai)">${esc(l.math)}</div>` : ''}
      ${money_ ? `<div class="btnrow" style="margin-top:6px">${l.suggested ? form('mo_keep', h.id, here, `<input type="hidden" name="line" value="${l.id}">${button('Keep', 'secondary')}`, 'inline') : ''}${form('mo_remove', h.id, here, `<input type="hidden" name="line" value="${l.id}">${button('Remove', 'ghost')}`, 'inline')}</div>` : ''}</td><td class="num">-${esc(money(l.cents))}</td></tr>`).join('');
    const kinds = (Object.keys(DEDUCTION_KINDS) as DeductionKind[]).map((k): [string, string] => [k, `${DEDUCTION_KINDS[k].label} (${DEDUCTION_KINDS[k].law})`]);
    const addBox = form('mo_add', h.id, here, `<div class="fields">${field('Reason NC allows', select('kind', kinds, 'damage'))}${field('Amount', input('amount', { placeholder: '0.00', required: true }))}
      ${field('Room', select('room', [['', 'Not a room'], ...ROOMS.map((r): [string, string] => [r, r])]))}${field('What it\'s for', input('description', { placeholder: 'In words they\'ll understand, e.g. Replace cracked oven glass', required: true }))}</div>
      <p class="small muted">NC doesn't allow charges for normal wear and tear, or more than the actual cost. Keep the invoice or estimate.</p><div class="btnrow">${busy('Add the charge')}<a class="btn ghost" href="#">Cancel</a></div>`);
    const suggested = d.lines.filter((l) => l.suggested).length;
    out.push(card(`<h3>Deposit statement <span class="small muted">draft</span></h3>
      ${suggested ? `<p class="small" style="color:var(--ai);margin-top:0">✦ ${suggested} line${suggested > 1 ? 's were' : ' was'} suggested from the inspection and your price guide. Keep or remove each one.</p>` : ''}
      <table class="lines"><tr><td>Security deposit held</td><td class="num">${d.depositCents === undefined ? '<span class="dim">not on file</span>' : esc(money(d.depositCents))}</td></tr>${lines || '<tr><td class="muted">No deductions</td><td class="num">$0.00</td></tr>'}
      <tr class="total"><td>${d.stillOwedCents ? 'They still owe' : 'Refund'}</td><td class="num">${esc(money(d.stillOwedCents || d.refundCents))}</td></tr></table>
      ${money_ ? `<div class="btnrow"><a class="btn ghost" href="${pop(`m-add-${h.id}`, `Add a charge to ${h.name}'s statement`, addBox)}">Add a charge</a></div>` : ''}`));
    if (m.interim) out.push(sentCard(m.interim, 'Interim accounting sent'));

    if (!money_) out.push(`<p class="note">A ${esc(whoCan('deposits.return'))} sends the deposit statement.</p>`);
    else if (d.problems.length) out.push(`<p class="note warn">${esc(d.problems.join(' '))}</p>`);
    else {
      const sinceKeys = daysBetween(m.keysBackAt!, c.today);
      const where = m.forwardingAddress ? `It goes to ${m.forwardingAddress} by mail and to their email on file (simulated).` : `There's no forwarding address, so the refund is held for them for at least ${MOVE_OUT.holdUnclaimedMonths} months, as NC requires.`;
      const sendBox = form('mo_send', h.id, here, `<input type="hidden" name="kind" value="final">${statementTable(d)}
        ${m.forwardingAddress && d.refundCents ? field('Refund by', select('method', [['check', 'Check by mail'], ['bank', 'Bank transfer']])) : ''}
        <p class="small muted">${esc(where)} Anything still owed goes on their ledger, and the result is queued back to the system that owns the lease. This can't be undone here.</p>
        <div class="btnrow">${busy('Send the final statement')}<a class="btn ghost" href="#">Not yet</a></div>`);
      const interimBox = form('mo_send', h.id, here, `<input type="hidden" name="kind" value="interim">${statementTable(d)}
        <p class="small muted">Use this when a repair can't be priced yet. It lists the charges known so far and promises the final accounting by ${esc(fmtDate(finalDue(m)!))}, day ${MOVE_OUT.finalDays}. ${esc(where)}</p>
        <div class="btnrow">${busy('Send interim accounting', 'secondary')}<a class="btn ghost" href="#">Not yet</a></div>`);
      const interimOk = !m.interim && sinceKeys <= MOVE_OUT.returnDays;
      out.push(card(`<div class="eyebrow" style="color:var(--accent)">Ready for you</div><h3>Send ${esc(h.name)}'s ${m.interim ? 'final accounting' : 'deposit statement'}</h3>
        <p class="small muted" style="margin-top:0">${d.stillOwedCents ? `The charges come to ${esc(money(d.stillOwedCents))} more than the deposit.` : `${esc(money(d.refundCents))} goes back to them.`} Due ${esc(fmtDate(due!))}.</p>
        <div class="btnrow"><a class="btn primary" href="${pop(`m-send-${h.id}`, `Send ${h.name}'s final deposit statement`, sendBox)}">Review and send</a>${interimOk ? `<a class="btn ghost" href="${pop(`m-interim-${h.id}`, `Send ${h.name} an interim accounting`, interimBox)}">Send interim instead</a>` : ''}</div>`, 'next'));
    }
    return out.join('');
  }

  // Closed.
  if (m.interim) out.push(sentCard(m.interim, 'Interim accounting'));
  if (m.statement) {
    const sync = m.statement.writeBackId ? (c.store.db.prepare('SELECT status FROM outbox WHERE id = ?').get(m.statement.writeBackId) as { status: string } | undefined)?.status : undefined;
    out.push(sentCard(m.statement, 'Final deposit statement'));
    out.push(`<p class="small muted">Sent to their system: ${esc(sync ? (sync === 'pending' ? 'queued' : sync === 'kept' ? 'not needed, this property runs on HaiRent' : sync) : 'not connected')}.</p>`);
  }
  return out.join('');
}
