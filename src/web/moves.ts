// Setup → Move to HaiRent. Every property shows which system is its record: Connected (HaiRent
// reads from Yardi or Rentvine and writes back) or Running on HaiRent. A move walks the owner
// through it: add the old system's report exports, run the check, decide what would make the
// books wrong, then move over. Accounting posts the rent for properties that run on HaiRent.
import type { WebContext } from './context.ts';
import { can, staffName, seesProp } from './context.ts';
import { esc, card, chip, stat, table, form, button, field, input, stepper } from './ui.ts';
import { WorkflowError, money, fmtDate, fmtWhen } from '../ops/leasing.ts';
import type { Property, Unit, Lease } from '../model.ts';
import {
  moves, systemOf, MOVE_REPORTS, startMove, addFile, addSampleFiles, dryRun, decide, moveOver, cancelMove, switchBack, postRent,
  nextRentMonth, monthLabel, systemLabel, blocking, undecided,
} from '../ops/moves.ts';
import type { Move, Problem } from '../ops/moves.ts';

const deny = (msg: string): never => { throw new WorkflowError(msg); };
const owner = (c: WebContext) => can(c, 'setup.connections');
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const pending = (c: WebContext, pid: string) => {
  const conns = c.store.db.prepare("SELECT request FROM outbox WHERE status = 'pending'").all() as { request: string }[];
  return conns.filter((r) => { const t = (JSON.parse(r.request) as { target: Record<string, string> }).target; const of = (id?: string) => (id ? c.store.get<Unit | Lease>(id)?.propertyId : undefined); return (t.propertyId ?? of(t.unitId) ?? of(t.leaseId)) === pid; }).length;
};

/** The chip that says which system a property's records live in. */
export function systemChip(c: WebContext, p: Property): string {
  const s = systemOf(c.x, p.id);
  return s.mode === 'hairent' ? chip('Runs on HaiRent', 'good') : chip(`Connected to ${systemLabel(p.source.system)}`, 'teal');
}

// ── The list ───────────────────────────────────────────────────────────

export function movePage(c: WebContext): string {
  const props = c.store.all<Property>('property').filter((p) => seesProp(c, p.id));
  const units = c.store.all<Unit>('unit');
  const all = moves(c.x).all();
  const rows = props.map((p) => {
    const s = systemOf(c.x, p.id);
    const open = all.find((m) => m.propertyId === p.id && (m.status === 'started' || m.status === 'checked'));
    const n = units.filter((u) => u.propertyId === p.id).length;
    const action = s.mode === 'hairent'
      ? `<a class="btn secondary" href="/move/${esc(s.moveId ?? '')}">See the move</a>`
      : open ? `<a class="btn primary" href="/move/${esc(open.id)}">Continue moving</a>`
      : owner(c) ? form('move_start', p.id, '/move', button(`Move to HaiRent`, 'secondary')) : '';
    const since = s.mode === 'hairent' ? `Since ${fmtDate(s.since!)}` : `${plural(pending(c, p.id), 'change')} waiting to go back`;
    return [`<strong>${esc(p.name)}</strong><div class="small muted">${plural(n, 'home')}</div>`, systemChip(c, p), `<span class="small">${esc(since)}</span>`, action];
  });
  const hai = props.filter((p) => systemOf(c.x, p.id).mode === 'hairent').length;
  return `<div class="stats">${stat('Connected', String(props.length - hai), 'their old system is the record')}${stat('Running on HaiRent', String(hai), 'HaiRent is the record')}${stat('Moves', String(all.filter((m) => m.status === 'done').length), `${plural(all.filter((m) => m.status === 'started' || m.status === 'checked').length, 'move')} under way`)}</div>
  <div class="split"><div>
    ${table(['Property', 'System of record', 'Now', ''], rows, { empty: 'No properties yet.' })}
  </div><div>
    ${card(`<div class="eyebrow">Connected first, then moved over</div>
      <p style="margin-top:0"><strong>Connected</strong> is how a company starts. HaiRent reads from the system they already use, Yardi, Rentvine or another, and writes the changes made here back to it. Nothing about their books changes.</p>
      <p><strong>Running on HaiRent</strong> is where they end up. The ledger history, rent, deposits, vendors and open jobs come over from the old system's reports, HaiRent bills the rent, and nothing more goes back.</p>
      <p class="small muted" style="margin-bottom:0">A company can move one property at a time. Each move checks the money before it happens: every balance has to add up, and every rent has to match what will be billed.</p>`)}
  </div></div>`;
}

// ── One move ───────────────────────────────────────────────────────────

const LEVEL: Record<Problem['level'], string> = { blocks: 'Decide before the move', later: 'Fix after the move', fyi: 'Good to know' };

export function moveDetail(c: WebContext, m: Move): string {
  const p = c.store.get<Property>(m.propertyId)!;
  const back = `/move/${m.id}`;
  const sys = systemLabel(m.system);
  const ev = moves(c.x).events(m.id);
  const timeline = `<h2>What happened</h2><ul class="timeline">${ev.slice().reverse().map((e) => `<li><div class="small muted">${esc(fmtWhen(e.at))} · ${esc(e.by)}</div>${esc(e.text)}</li>`).join('')}</ul>`;
  const added = MOVE_REPORTS.filter((r) => m.files[r.key]).length;
  const step = m.status === 'done' ? 3 : m.status === 'checked' ? (undecided(m).length ? 1 : 2) : added ? 0 : 0;
  const head = `${stepper(['Add the exports', 'Check and decide', 'Move over', 'Runs on HaiRent'], m.status === 'done' ? 3 : step, { stopped: m.status === 'canceled' })}`;

  if (m.status === 'done') return head + doneView(c, m, p) + timeline;
  if (m.status === 'canceled') return head + `<div class="note">This move was canceled. ${esc(p.name)} is still connected to ${esc(sys)}.</div>` + timeline;

  const can_ = owner(c);
  // 1. The exports
  const fileRows = MOVE_REPORTS.map((r) => {
    const f = m.files[r.key];
    return [`<strong>${esc(r.name)}</strong>${r.needed ? '' : ' <span class="dim small">optional</span>'}<div class="small muted">${esc(r.what)}</div>`,
      f ? `${chip('Added', 'good')}<div class="small muted">${esc(f.name)}, ${plural(f.rows, 'row')}${f.from === 'sample' ? ', sample' : ''}</div>` : r.needed ? chip('Needed', 'warn') : chip('Not added', 'gray'),
      can_ ? `<form method="post" action="/do/move_upload" enctype="multipart/form-data" class="inline"><input type="hidden" name="id" value="${esc(m.id)}"><input type="hidden" name="back" value="${esc(back)}"><input type="hidden" name="report" value="${esc(r.key)}"><input type="file" name="file" accept=".csv,text/csv" class="small" required> ${button(f ? 'Replace' : 'Add', 'ghost')}</form>` : ''];
  });
  const files = `<h2>1. The exports from ${esc(sys)}</h2>
    <p class="muted small" style="margin-top:-4px">Run each report in ${esc(sys)} for ${esc(p.name)} and save it as CSV. Report names vary a little between setups; the columns are checked when you add each one.</p>
    ${can_ ? `<div style="margin:0 0 10px">${form('move_sample', m.id, back, `${button(`Use the sample ${sys} export`, 'secondary')} <span class="small muted">Fills all ten from made-up files, for the demo.</span>`)}</div>` : ''}
    ${table(['Report', 'Status', ''], fileRows)}`;

  // 2. The check
  const d = m.dryRun;
  const stale = d && Object.values(m.files).some((f) => f.at > d.at);
  let check = `<h2>2. Check it before anything moves</h2>`;
  if (!d) check += `<p class="muted">The check reads every file, maps it to HaiRent, adds up every balance and lists what's wrong. It changes nothing.</p>${can_ ? form('move_dryrun', m.id, back, button('Run the check', added ? 'primary' : 'secondary')) : ''}`;
  else {
    const t = d.tie;
    const ok = t.filter((r) => r.ledgerBalanceCents === r.rentRollBalanceCents && (r.recurringRentCents === undefined || r.recurringRentCents === r.rentRollRentCents)).length;
    check += `${stale ? `<div class="note warn" style="margin-bottom:12px">A file changed since this check. Run it again before moving.</div>` : ''}
      <p class="small muted" style="margin-top:-4px">Checked ${esc(fmtWhen(d.at))}. ${can_ ? form('move_dryrun', m.id, back, button('Run it again', 'ghost'), 'inline') : ''}</p>
      <div class="stats">${stat('Leases', String(d.counts.leases), `${plural(d.counts.residents, 'resident')}, ${plural(d.counts.units, 'unit')}`)}${stat('Ledger lines', String(d.counts.ledger), d.firstLedgerDate ? `since ${fmtDate(d.firstLedgerDate)}` : '')}${stat('Owed today', money(d.amounts.balance), `${plural(d.counts.deposits, 'deposit')} held: ${money(d.amounts.deposits)}`)}${stat('Balances that add up', `${ok} of ${t.length}`, ok === t.length ? 'every lease ties out' : 'see below')}</div>
      <h3>Every lease, added up</h3>
      ${table(['Lease', 'Rent roll rent', 'Billed each month', 'Rent roll balance', 'Ledger adds up to', ''], t.map((r) => {
        const rentOk = r.recurringRentCents === undefined || r.recurringRentCents === r.rentRollRentCents;
        const balOk = r.ledgerBalanceCents === r.rentRollBalanceCents;
        return [`<strong>${esc(r.residents)}</strong><div class="small muted">Unit ${esc(r.unit)} · ${esc(r.leaseExt)}</div>`, money(r.rentRollRentCents), r.recurringRentCents === undefined ? '<span class="dim">None</span>' : money(r.recurringRentCents), money(r.rentRollBalanceCents), money(r.ledgerBalanceCents),
          rentOk && balOk ? '<span class="ck ok" aria-label="Adds up">✓</span>' : '<span class="ck bad" aria-label="Doesn\'t add up">✕</span>'];
      }), { numeric: [1, 2, 3, 4] })}
      ${(['blocks', 'later', 'fyi'] as const).map((lv) => {
        const list = d.problems.filter((q) => q.level === lv);
        if (!list.length) return lv === 'blocks' ? `<h3>${LEVEL.blocks}</h3><p class="muted">Nothing. Every balance and rent adds up.</p>` : '';
        return `<h3>${esc(LEVEL[lv])} <span class="dim small">${list.length}</span></h3>${lv === 'blocks' ? `<p class="small muted" style="margin-top:-4px">These would make the books wrong after the move, so someone has to decide them. Or fix them in ${esc(sys)}, export again and rerun the check.</p>` : ''}
          <ul class="checks">${list.map((q) => problemRow(c, m, q, back)).join('')}</ul>`;
      }).join('')}
      <details style="margin-top:14px"><summary class="small">How each report maps to HaiRent</summary>${MOVE_REPORTS.filter((r) => d.columns[r.key]).map((r) => `<h4 style="margin:12px 0 4px">${esc(r.name)}</h4>${table([`${sys} column`, 'HaiRent field', ''], Object.entries(r.columns).map(([k, v]) => [esc(k), esc(v), d.columns[r.key].missing.includes(k) ? chip('Missing', 'bad') : chip('Found', 'good')]))}`).join('')}</details>`;
  }

  // 3. The cutover
  const left = m.status === 'checked' ? undecided(m) : [];
  const cut = `<h2>3. Move ${esc(p.name)} over</h2>${!d ? '<p class="muted">Run the check first.</p>' : left.length || stale ? `<p class="muted">${stale ? 'Run the check again first.' : `Decide the ${plural(left.length, 'problem')} above first.`}</p>` : can_ ? form('move_over', m.id, back, `
      <p style="margin-top:0">This brings over ${plural(d.counts.ledger, 'ledger line')}, ${plural(d.counts.recurring, 'recurring charge')}, ${plural(d.counts.deposits, 'deposit')} (${money(d.amounts.deposits)}), ${plural(d.counts.vendors, 'vendor')}, ${plural(d.counts.openJobs, 'open job')} and the list of ${plural(d.counts.documents, 'document')}. From then on HaiRent bills the rent and nothing more goes back to ${esc(sys)}.</p>
      ${field(`The day these exports were taken`, input('asOf', { type: 'date', value: c.today }), `The last day ${sys} was the record`)}
      <label class="check"><input type="checkbox" name="confirm" value="last-rent"><span class="small">The last month's rent is posted in ${esc(sys)}.</span></label>
      <label class="check"><input type="checkbox" name="confirm" value="final-export"><span class="small">The exports were taken after that, so nothing is missing.</span></label>
      <label class="check"><input type="checkbox" name="confirm" value="freeze"><span class="small">The team has stopped entering payments and charges in ${esc(sys)} for ${esc(p.name)}.</span></label>
      <div style="margin-top:12px">${button(`Move ${p.name} to HaiRent`)}</div>
      <p class="small muted">Residents keep paying the same way in the demo. In real use they'd get a new payment link and autopay would move with them.</p>`) : '<p class="muted">The owner moves it.</p>'}`;

  return head + `<div class="split"><div>${files}${check}${cut}</div><div>
    ${card(`<div class="eyebrow">${esc(p.name)}</div><dl class="kv"><dt>Now</dt><dd>${systemChip(c, p)}</dd><dt>Started</dt><dd>${esc(fmtWhen(m.createdAt))} · ${esc(m.by)}</dd><dt>Exports added</dt><dd>${added} of ${MOVE_REPORTS.length}</dd>${d ? `<dt>To decide</dt><dd>${left.length ? chip(String(left.length), 'warn') : chip('None', 'good')}</dd>` : ''}</dl>
      ${can_ ? form('move_cancel', m.id, '/move', button('Cancel this move', 'ghost')) : ''}`)}
    ${card(`<div class="eyebrow">What needs a real ${esc(sys)} export</div><p class="small" style="margin:0">The sample files use made-up columns shaped like ${esc(sys)}'s usual reports. The first real customer's exports confirm the columns; the mapping above changes, not the steps. Document files themselves come from ${esc(sys)}'s document export, not these reports.</p>`)}
    ${timeline}</div></div>`;
}

function problemRow(c: WebContext, m: Move, q: Problem, back: string): string {
  const mark = q.level === 'blocks' ? '<span class="ck bad" aria-label="Decide">✕</span>' : q.level === 'later' ? '<span class="ck warn" aria-label="Later">!</span>' : '<span class="ck ok" aria-label="Note">i</span>';
  const chosen = m.decisions[q.id];
  const pick = q.choices && owner(c) ? form('move_decide', m.id, back, `<input type="hidden" name="problem" value="${esc(q.id)}">${q.choices.map((ch) => `<label class="check"><input type="radio" name="choice" value="${esc(ch.key)}"${chosen?.choice === ch.key ? ' checked' : ''}><span class="small">${esc(ch.label)}</span></label>`).join('')}${button(chosen ? 'Change' : 'Decide', chosen ? 'ghost' : 'secondary')}`, 'decide-form') : '';
  const done = chosen ? `<div class="small" style="color:var(--good)">Decided by ${esc(chosen.by)}: ${esc(q.choices?.find((ch) => ch.key === chosen.choice)?.label ?? '')}</div>` : '';
  return `<li>${mark} <span><span class="dim small">${esc(q.report)}</span><br>${esc(q.text)}${done}${pick}</span></li>`;
}

function doneView(c: WebContext, m: Move, p: Property): string {
  const r = m.result!;
  const s = systemOf(c.x, p.id);
  const month = nextRentMonth(c.x, p.id);
  const live = s.mode === 'hairent' && s.moveId === m.id;
  const rent = live && (can(c, 'accounting') || owner(c)) ? form('move_rent', p.id, `/move/${m.id}`, `<input type="hidden" name="month" value="${esc(month)}">${button(`Post ${monthLabel(month)} rent`, 'secondary')}`, 'inline') : '';
  return `<div class="note" style="margin-bottom:14px"><strong>${esc(p.name)} ${live ? 'runs on HaiRent' : 'moved to HaiRent'}</strong> as of ${esc(fmtDate(m.asOf!))}. ${live ? `Nothing more goes back to ${esc(systemLabel(m.system))}, and HaiRent bills the rent.` : `It was switched back to ${esc(systemLabel(m.system))} on ${esc(fmtDate(s.since ?? c.today))}.`}</div>
    <div class="stats">${stat('Ledger lines', String(r.ledgerLines), 'history and balances')}${stat('Billed each month', String(r.recurring), 'recurring charges')}${stat('Deposits held', money(r.depositsCents), plural(r.deposits, 'lease'))}${stat('Open jobs', String(r.openJobs.length), r.openJobs.length ? 'now work orders' : '')}</div>
    <div class="split"><div>
      ${r.adjustments.length ? `<h2>Adjustments made at the move</h2><ul>${r.adjustments.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
      ${s.rentPosted.length ? `<p>Rent posted here: ${esc(s.rentPosted.map(monthLabel).join(', '))}.</p>` : ''}
      ${rent ? `<p>${rent} <span class="small muted">Bills every current lease its recurring charges, dated the 1st. In real use this runs by itself each month.</span></p>` : ''}
      ${r.openJobs.length ? `<h2>Open jobs, now on the work order board</h2><p>${esc(r.openJobs.join(', '))}. <a href="/work">Open the board</a></p>` : ''}
      <h2>Past jobs from ${esc(systemLabel(m.system))}</h2>${table(['Work order', 'Home', 'What', 'Who', 'Finished'], r.pastJobs.map((j) => [esc(j.wo), esc(j.unit), esc(j.description), esc(j.vendor), esc(j.completed ? fmtDate(j.completed) : '')]), { empty: 'None in the export.' })}
      <h2>Documents on record</h2>${table(['Document', 'Lease', 'File'], r.documents.map((d) => [esc(d.name), esc(d.lease), esc(d.file)]), { empty: 'No document list in the export.' })}
      <p class="small muted">The files themselves come with ${esc(systemLabel(m.system))}'s document export. This is the list, so you know what to expect.</p>
    </div><div>
      ${card(`<div class="eyebrow">Moved</div><dl class="kv"><dt>When</dt><dd>${esc(fmtWhen(m.doneAt!))}</dd><dt>By</dt><dd>${esc(m.doneBy ?? '')}</dd><dt>Data as of</dt><dd>${esc(fmtDate(m.asOf!))}</dd><dt>Vendors on file</dt><dd>${r.vendors} <a href="/invoices?tab=vendors">See them</a></dd></dl>
        ${live && owner(c) ? form('move_back', p.id, `/move/${m.id}`, `${button(`Switch back to ${systemLabel(m.system)}`, 'ghost')}<p class="small muted" style="margin:6px 0 0">Anything entered in HaiRent since the move would have to be entered there too.</p>`) : ''}`)}
    </div></div>`;
}

/** Accounting overview: post rent for the properties that run on HaiRent. */
export function rentPostingCard(c: WebContext): string {
  const props = c.store.all<Property>('property').filter((p) => seesProp(c, p.id) && systemOf(c.x, p.id).mode === 'hairent');
  if (!props.length) return '';
  return card(`<div class="eyebrow">Runs on HaiRent</div>${props.map((p) => {
    const s = systemOf(c.x, p.id);
    const month = nextRentMonth(c.x, p.id);
    return `<p style="margin:0 0 8px"><strong>${esc(p.name)}</strong>: HaiRent bills the rent here.${s.rentPosted.length ? ` Posted: ${esc(s.rentPosted.map(monthLabel).join(', '))}.` : ''}</p>${can(c, 'accounting') ? form('move_rent', p.id, '/accounting', `<input type="hidden" name="month" value="${esc(month)}">${button(`Post ${monthLabel(month)} rent`, 'secondary')}`) : ''}`;
  }).join('')}`);
}

// ── Actions ────────────────────────────────────────────────────────────

export function moveAct(c: WebContext, action: string, f: URLSearchParams, upload?: { name: string; content: string }): { ok: string; to?: string } {
  const x = c.x;
  const by = staffName(c);
  const id = f.get('id') ?? '';
  const ownerOnly = () => { if (!owner(c)) deny('Only the owner moves a property between systems.'); };
  const one = (): Move => {
    const m = moves(x).get(id) ?? deny('That move isn\'t on file.');
    if (!seesProp(c, m.propertyId)) deny('That property isn\'t one of yours.');
    return m;
  };
  const prop = () => {
    const p = c.store.get<Property>(id) ?? deny('Pick the property.');
    if (!seesProp(c, p.id)) deny('That property isn\'t one of yours.');
    return p;
  };
  switch (action) {
    case 'move_start': { ownerOnly(); const p = prop(); const m = startMove(x, p.id, by); return { ok: `Started moving ${p.name}. Add the exports from ${systemLabel(m.system)}.`, to: `/move/${m.id}` }; }
    case 'move_sample': { ownerOnly(); const m = addSampleFiles(x, one().id, by); return { ok: `Added ${Object.keys(m.files).length} sample exports. Run the check next.`, to: `/move/${m.id}` }; }
    case 'move_upload': {
      ownerOnly();
      const m = one();
      if (!upload || !upload.content.trim()) deny('Pick the CSV file to add.');
      if (!/\.(csv|txt)$/i.test(upload!.name)) deny('Save the report as CSV, then add that file.');
      const done = addFile(x, m.id, f.get('report') ?? '', upload!.content, upload!.name.replace(/^.*[\\/]/, '').slice(0, 120), 'upload', by);
      return { ok: `Added ${upload!.name}.`, to: `/move/${done.id}` };
    }
    case 'move_dryrun': {
      ownerOnly();
      const m = dryRun(x, one().id, by);
      const b = blocking(m).length;
      return { ok: `Checked: ${plural(m.dryRun!.counts.leases, 'lease')}, ${plural(m.dryRun!.counts.ledger, 'ledger line')}. ${b ? `${plural(b, 'problem')} to decide before the move.` : 'Nothing stops the move.'}`, to: `/move/${m.id}` };
    }
    case 'move_decide': { ownerOnly(); const m = decide(x, one().id, f.get('problem') ?? '', f.get('choice') ?? '', by); const l = undecided(m).length; return { ok: l ? `Decided. ${plural(l, 'more')} to go.` : 'Decided. Nothing stops the move now.', to: `/move/${m.id}` }; }
    case 'move_over': {
      ownerOnly();
      const m = moveOver(x, one().id, f.get('asOf') ?? '', by, f.getAll('confirm'));
      const p = c.store.get<Property>(m.propertyId)!;
      return { ok: `${p.name} runs on HaiRent now. ${plural(m.result!.ledgerLines, 'ledger line')} and ${plural(m.result!.openJobs.length, 'open job')} came over.`, to: `/move/${m.id}` };
    }
    case 'move_cancel': { ownerOnly(); cancelMove(x, one().id, by); return { ok: 'Move canceled. Nothing changed.', to: '/move' }; }
    case 'move_back': { ownerOnly(); const p = prop(); switchBack(x, p.id, by); return { ok: `${p.name} is connected to ${systemLabel(p.source.system)} again.` }; }
    case 'move_rent': {
      if (!can(c, 'accounting') && !owner(c)) deny('Accounting posts the rent.');
      const p = prop();
      const r = postRent(x, p.id, f.get('month') ?? '', by);
      return { ok: `Posted ${monthLabel(f.get('month')!)} rent for ${p.name}: ${plural(r.count, 'charge')}, ${money(r.cents)}.` };
    }
  }
  return deny('Unknown step.');
}

/** Reads a multipart/form-data body (one file and a few fields). Text files only. */
export function parseMultipart(body: string): { fields: URLSearchParams; file?: { name: string; content: string } } {
  const fields = new URLSearchParams();
  const boundary = body.slice(0, body.indexOf('\r\n'));
  if (!boundary.startsWith('--')) return { fields };
  let file: { name: string; content: string } | undefined;
  for (const part of body.split(boundary).slice(1)) {
    if (part.startsWith('--')) break;
    const sep = part.indexOf('\r\n\r\n');
    if (sep < 0) continue;
    const head = part.slice(0, sep);
    const value = part.slice(sep + 4).replace(/\r\n$/, '');
    const name = /name="([^"]*)"/.exec(head)?.[1];
    const filename = /filename="([^"]*)"/.exec(head)?.[1];
    if (!name) continue;
    if (filename !== undefined) { if (filename) file = { name: filename, content: value }; }
    else fields.append(name, value);
  }
  return { fields, file };
}
