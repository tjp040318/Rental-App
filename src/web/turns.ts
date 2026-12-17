// Unit turns, staff side: getting an empty home ready for the next resident.
// The list shows every home being turned, the ones about to be, and the ones finished.
// One turn page holds the steps (from the move-out inspection plus the usual list),
// who each step went to, the estimate that learns from your past turns, the AI's
// second look, and the button that marks the home ready and tells the source system.
import { turnBills } from './invoices.ts';
import type { WebContext } from './context.ts';
import { can, seesProp, staffName, userOf } from './context.ts';
import { esc, card, chip, stat, table, tabs, form, button, field, input, select } from './ui.ts';
import { WorkflowError, unitInfo, money, fmtDate, fmtWhen } from '../ops/leasing.ts';
import { work, technicians, vendors } from '../ops/maintenance.ts';
import { daysBetween } from '../ops/moveout.ts';
import {
  turns, viewTurn, comingTurns, stepState, turnFactor, averageTurnDays, TRADES, TRADE_KEYS,
  sendSteps, tickStep, skipStep, reopenStep, addStep, addAiStep, markReady,
} from '../ops/turns.ts';
import type { Turn, TurnStep, Trade } from '../ops/turns.ts';
import { actor } from './work.ts';
import { openHref } from './panel.ts';

type Tab = 'open' | 'coming' | 'ready';
const TABS: { key: Tab; label: string; empty: string }[] = [
  { key: 'open', label: 'In progress', empty: 'No homes are being turned right now.' },
  { key: 'coming', label: 'Coming up', empty: 'Nobody is moving out in the next 60 days.' },
  { key: 'ready', label: 'Ready', empty: 'No turns finished yet.' },
];

const seesTurn = (c: WebContext, t: Turn) => seesProp(c, t.propertyId);
const office = (c: WebContext, t: Turn) => can(c, 'maintenance.all') && seesTurn(c, t);
const visible = (c: WebContext) => turns(c.x).all().filter((t) => seesTurn(c, t));
const coming = (c: WebContext) => comingTurns(c.x).filter((r) => seesProp(c, unitInfo(c.x, r.unitId)?.property.id));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const short = (label: string) => label.replace(', unit', '');

/** Turns that need the office: at risk, steps not sent, or ready to mark ready. */
export function turnCount(c: WebContext): number {
  const open = visible(c).filter((t) => t.status === 'open').map((t) => viewTurn(c.x, t));
  return open.filter((v) => v.atRisk || v.canMarkReady || v.notSent.length).length + coming(c).filter((r) => r.atRisk).length;
}

export function turnsPage(c: WebContext, url: URL): string {
  const { x } = c;
  const all = visible(c);
  const open = all.filter((t) => t.status === 'open').map((t) => viewTurn(x, t)).sort((a, b) => (a.readyBy ?? '9999').localeCompare(b.readyBy ?? '9999'));
  const done = all.filter((t) => t.status === 'ready').map((t) => viewTurn(x, t)).sort((a, b) => b.t.readyAt!.localeCompare(a.t.readyAt!));
  const next = coming(c);
  const counts: Record<Tab, number> = { open: open.length, coming: next.length, ready: done.length };
  const want = url.searchParams.get('tab') as Tab | null;
  const tab: Tab = TABS.some((t) => t.key === want) ? want! : open.length ? 'open' : next.length ? 'coming' : 'ready';

  let rows: string[][] = [];
  let headers: string[] = [];
  if (tab === 'open') {
    headers = ['Home', 'Steps done', 'Next resident', 'Ready around', 'Empty so far', 'Where it stands'];
    rows = open.map((v) => [
      `<a class="plink" href="/turns/${v.t.id}"><strong>${esc(short(v.label))}</strong></a><div class="small muted">${esc(v.t.fromName ? `${v.t.fromName} left` : 'Empty')}, keys back ${esc(fmtDate(v.t.startedAt.slice(0, 10)))}</div>`,
      `${v.done} of ${v.total}`,
      v.next ? `${esc(v.next.h.name)}<div class="small muted">Moves in ${esc(fmtDate(v.next.date))}</div>` : '<span class="dim">Nobody yet</span>',
      `${esc(fmtDate(v.projected))}${v.slack !== undefined ? ` ${v.atRisk ? chip(`${-v.slack} day${v.slack === -1 ? '' : 's'} late`, 'bad') : chip(`${v.slack} to spare`, v.slack <= 2 ? 'warn' : 'good')}` : ''}`,
      `${plural(v.daysEmpty, 'day')}<div class="small muted">${esc(money(v.lostCents))} rent</div>`,
      `<span class="small">${esc(standing(c, v.t))}</span>`,
    ]);
  } else if (tab === 'coming') {
    headers = ['Home', 'Moving out', 'Next resident', 'Days between', 'Turn usually takes'];
    rows = next.map((r) => [
      `<strong>${esc(short(r.label))}</strong>`,
      `<a href="${openHref('/moveouts', r.h.id)}">${esc(r.h.name)}</a><div class="small muted">${esc(fmtDate(r.moveOut))}</div>`,
      r.next ? `${esc(r.next.h.name)}<div class="small muted">Moves in ${esc(fmtDate(r.next.date))}</div>` : '<span class="dim">Nobody yet</span>',
      r.gapDays !== undefined ? `${plural(Math.max(0, r.gapDays), 'day')} ${r.atRisk ? chip('Too tight', 'bad') : chip('Enough', 'good')}` : '<span class="dim">Open</span>',
      `About ${plural(r.estimate.days, 'day')}`,
    ]);
  } else {
    headers = ['Home', 'Keys back', 'Marked ready', 'Took', 'Estimate at the start'];
    rows = done.map((v) => {
      const took = Math.max(1, daysBetween(v.t.startedAt, v.t.readyAt!));
      return [
        `<a class="plink" href="/turns/${v.t.id}"><strong>${esc(short(v.label))}</strong></a>${v.t.fromName ? `<div class="small muted">After ${esc(v.t.fromName)}</div>` : ''}`,
        esc(fmtDate(v.t.startedAt.slice(0, 10))), esc(fmtDate(v.t.readyAt!.slice(0, 10))), plural(took, 'day'),
        `${plural(v.t.openedEstimateDays, 'day')} ${chip(took <= v.t.openedEstimateDays ? 'On time' : `${took - v.t.openedEstimateDays} over`, took <= v.t.openedEstimateDays ? 'good' : 'gray')}`,
      ];
    });
  }

  const atRisk = open.filter((v) => v.atRisk).length + next.filter((r) => r.atRisk).length;
  const avg = averageTurnDays(x);
  const f = turnFactor(x);
  return `<div class="stats">
    ${stat('Being turned', String(open.length), open.length ? `${open.reduce((s, v) => s + v.left.length, 0)} steps left in all` : 'none open', '/turns?tab=open')}
    ${stat('At risk', String(atRisk), atRisk ? 'won\'t be ready for the next move-in' : 'every move-in is covered', atRisk ? (open.some((v) => v.atRisk) ? '/turns?tab=open' : '/turns?tab=coming') : '')}
    ${stat('Average turn', avg ? `${Math.round(avg * 10) / 10} days` : '—', avg ? `keys back to ready, last ${Math.min(12, turns(x).history().length)}` : 'no finished turns yet', '/turns?tab=ready')}
    ${stat('Rent lost while empty', money(open.reduce((s, v) => s + v.lostCents, 0)), 'homes being turned, so far')}
  </div>
  ${tabs(TABS.map((t) => ({ label: t.label, href: `/turns?tab=${t.key}`, on: t.key === tab, count: counts[t.key] || undefined })))}
  ${table(headers, rows, { empty: TABS.find((t) => t.key === tab)!.empty })}
  <p class="small muted" style="margin-top:12px">A turn opens on its own when the keys come back. Damage from the move-out inspection becomes steps, then the usual paint, floors, clean, locks and safety checks. The estimate starts from built-in days per step and learns from how long your turns really take${f.basedOn ? `: so far they run ${f.factor.toFixed(2)} times the built-in days, from ${plural(f.basedOn, 'finished turn')}` : ''}. Sample days, to set from your own crews.</p>`;
}

/** One line on where a turn stands, for the list. */
function standing(c: WebContext, t: Turn): string {
  const v = viewTurn(c.x, t);
  if (v.canMarkReady) return 'Every step is done. Ready to mark ready';
  const withSomeone = v.left.map((s) => stepState(c.x, s)).filter((s) => s.state === 'sent').map((s) => s.wo!.assignee?.name).filter(Boolean);
  const parts = [v.notSent.length ? `${plural(v.notSent.length, 'step')} not sent` : '', withSomeone.length ? `with ${[...new Set(withSomeone)].join(', ')}` : ''].filter(Boolean);
  return parts.join(', ') || `${plural(v.left.length, 'step')} left`;
}

const SOURCE: Record<TurnStep['source'], string> = { standard: '', inspection: 'From the inspection', added: 'Added', ai: 'AI suggested' };

export function turnPage(c: WebContext, t: Turn): string {
  const { x } = c;
  const v = viewTurn(x, t);
  const can_ = office(c, t) && t.status === 'open';
  const back = `/turns/${t.id}`;
  const info = unitInfo(x, t.unitId);
  const from = t.fromHouseholdId ? x.ops.get(t.fromHouseholdId) : undefined;

  const warn = t.status === 'open' && v.atRisk ? `<div class="note warn" style="margin-bottom:14px"><strong>Won't be ready for ${esc(v.next!.h.name)}.</strong> At the current pace it's done ${esc(fmtDate(v.projected))}, and they move in ${esc(fmtDate(v.next!.date))}. Send the open steps now, or split them between a technician and a vendor so they run at the same time.</div>`
    : v.canMarkReady ? `<div class="note" style="margin-bottom:14px"><strong>Every step is done.</strong> Mark it ready to tell ${esc(info?.system ?? 'the source system')} and close the turn.</div>` : '';

  const summary = card(`<h3>The home</h3><dl class="kv">
    <dt>Home</dt><dd>${esc(v.label)}${info?.unit.beds ? ` · ${info.unit.beds} bed${info.unit.baths ? `, ${info.unit.baths} bath` : ''}` : ''}</dd>
    <dt>Last resident</dt><dd>${from ? (can(c, 'leasing.view') ? `<a href="${openHref('/moveouts', from.id)}">${esc(from.name)}</a>` : esc(from.name)) : '<span class="dim">Nobody on file</span>'}</dd>
    <dt>Keys back</dt><dd>${esc(fmtWhen(t.startedAt))}</dd>
    <dt>Next resident</dt><dd>${v.next ? `${can(c, 'leasing.view') ? `<a href="${openHref('/leasing', v.next.h.id)}">${esc(v.next.h.name)}</a>` : esc(v.next.h.name)}, moves in ${esc(fmtDate(v.next.date))}` : '<span class="dim">Nobody yet</span>'}</dd>
    ${v.readyBy ? `<dt>Ready by</dt><dd>${esc(fmtDate(v.readyBy))}</dd>` : ''}
    <dt>${t.status === 'ready' ? 'Was empty' : 'Empty so far'}</dt><dd>${plural(v.daysEmpty, 'day')}, about ${esc(money(v.lostCents))} in rent</dd>
    ${turnBills(c, t.id)}
    ${t.status === 'ready' ? `<dt>Marked ready</dt><dd>${esc(fmtWhen(t.readyAt!))}${t.readyMarkedBy ? ` · ${esc(t.readyMarkedBy)}` : ''}</dd>` : ''}
  </dl>`);

  const est = v.estimate;
  const learned = est.basedOn ? `Built-in days for the steps left come to ${est.ruleDays}. Your turns run ${est.factor.toFixed(2)} times that, from ${plural(est.basedOn, 'finished turn')}` : `Built-in days for the steps left. It learns from every turn you finish`;
  const estimate = t.status === 'open' ? `<section class="est"><div class="bhead"><span class="spark">✦</span><strong>Estimate</strong><span class="bnote">${esc(est.confidence === 'high' ? 'High confidence' : est.confidence === 'medium' ? 'Medium confidence' : 'Rough until more turns finish')}</span></div>
    <div class="big">${v.left.length ? `About ${plural(est.days, 'day')} left` : 'Nothing left'}</div><div class="rng">Ready around ${esc(fmtDate(v.projected))}${v.readyBy ? `, ${v.atRisk ? `${-v.slack!} day${v.slack === -1 ? '' : 's'} after it's needed` : `${plural(v.slack!, 'day')} to spare`}` : ''}</div>
    <p class="src">${esc(learned)}. When it opened it said ${plural(t.openedEstimateDays, 'day')} in all.</p>${aiPart(c, t, back)}</section>`
    : `<section class="est"><div class="bhead"><span class="spark">✦</span><strong>How it went</strong></div><div class="big">${plural(Math.max(1, daysBetween(t.startedAt, t.readyAt!)), 'day')}</div><div class="rng">The estimate at the start was ${plural(t.openedEstimateDays, 'day')}${t.ai?.days ? `; the AI said ${plural(t.ai.days, 'day')}` : ''}. This turn now counts toward the next estimate.</div></section>`;

  const people: [string, string][] = [['', 'Pick who does it'], ...technicians().filter((u) => u.properties === 'all' || u.properties.includes(t.propertyId)).map((u): [string, string] => [u.id, `${u.name}, technician`]), ...vendors().map((u): [string, string] => [u.id, `${u.name}, vendor`])];
  const sendId = `send-${t.id}`;
  const ordered = t.steps.map((s, i) => ({ s, i })).sort((a, b) => TRADES[a.s.trade].phase - TRADES[b.s.trade].phase || a.i - b.i).map((r) => r.s);
  const stepRows = ordered.map((s) => {
    const st = stepState(x, s);
    const pickBox = can_ && st.state === 'todo' ? `<input type="checkbox" name="keys" value="${esc(s.key)}" form="${sendId}" aria-label="Pick ${esc(s.label)}">` : '';
    const what = `<strong>${esc(s.label)}</strong>${SOURCE[s.source] ? ` ${s.source === 'ai' ? '<span class="aichip">✦ AI suggested</span>' : chip(SOURCE[s.source], s.source === 'inspection' ? 'indigo' : 'gray')}` : ''}${s.detail ? `<div class="small muted">${esc(s.detail)}</div>` : ''}`;
    const woLink = st.wo ? (can(c, 'maintenance.all') || st.wo.assignee?.userId === userOf(c).id ? `<a href="/work/${st.wo.id}">${esc(st.wo.id.toUpperCase())}</a>` : esc(st.wo.id.toUpperCase())) : '';
    const status = st.state === 'done' ? `${chip('Done', 'good')}<div class="small muted">${s.doneAt ? `${esc(fmtDate(s.doneAt.slice(0, 10)))}${s.doneBy ? ` · ${esc(s.doneBy)}` : ''}` : `${woLink} finished`}</div>`
      : st.state === 'skipped' ? `${chip('Skipped', 'gray')}<div class="small muted">${esc(s.skipped!)}</div>`
      : st.state === 'sent' ? `${chip(`With ${st.wo!.assignee?.name ?? 'someone'}`, 'teal')}<div class="small muted">${woLink}${st.wo!.scheduledFor ? `, ${esc(fmtDate(st.wo!.scheduledFor.slice(0, 10)))}` : ''}</div>`
      : chip(s.trade === 'check' ? 'Look again' : 'Not sent', s.trade === 'check' ? 'warn' : 'gray');
    const acts = !can_ ? '' : st.state === 'todo'
      ? `<div class="rowacts">${form('turn_tick', t.id, back, `<input type="hidden" name="key" value="${esc(s.key)}">${button('Done', 'secondary', 'type="submit"')}`)}<details class="inline"><summary class="btn ghost">Skip</summary>${form('turn_skip', t.id, back, `<input type="hidden" name="key" value="${esc(s.key)}">${input('reason', { placeholder: 'Why it isn\'t needed', required: true })}${button('Skip it', 'secondary', 'type="submit"')}`)}</details></div>`
      : st.state === 'sent' ? '<span class="small muted">Done when the job is</span>'
      : s.doneAt || s.skipped ? form('turn_reopen', t.id, back, `<input type="hidden" name="key" value="${esc(s.key)}">${button('Reopen', 'ghost', 'type="submit"')}`) : '';
    return [pickBox, what, esc(TRADES[s.trade].label), `${s.days}`, status, acts];
  });
  const steps = `<h2>Steps</h2>
    ${can_ ? `<form method="post" action="/do/turn_send" id="${sendId}" class="sendbar"><input type="hidden" name="id" value="${esc(t.id)}"><input type="hidden" name="back" value="${esc(back)}"><span class="small muted">Tick steps, then send them as one work order:</span>${select('assignee', people)}${button('Send', 'primary', 'type="submit"')}</form>` : ''}
    ${table([can_ ? 'Pick' : '', 'Step', 'Kind', 'Days', 'Status', ''], stepRows.map((r) => can_ ? r : ['', ...r.slice(1, 5), '']), { numeric: [3] })}
    ${can_ ? `<details class="addstep"><summary class="btn ghost">Add a step</summary>${form('turn_add', t.id, back, `<div class="formrow">${field('Step', input('label', { placeholder: 'For example: replace the bathroom fan', required: true }))}${field('Kind', select('trade', TRADE_KEYS.filter((k) => k !== 'check').map((k): [string, string] => [k, TRADES[k].label]), 'repair'))}</div>${button('Add step', 'secondary', 'type="submit"')}`)}</details>` : ''}`;

  const ready = t.status !== 'open' ? '' : can_
    ? (v.canMarkReady ? form('turn_ready', t.id, back, button(`Mark ${short(v.label)} ready`, 'primary', 'type="submit"'), 'readybar')
      : `<p class="small muted readybar">Mark ready unlocks when every step is done or skipped. ${plural(v.left.length, 'step')} left.</p>`)
    : office(c, t) ? '' : `<p class="small muted readybar">The maintenance office runs turns. You can see where this one stands.</p>`;

  const timeline = turns(x).events(t.id).slice().reverse().map((e) => `<li class="${e.by === 'system' || e.by === 'AI' ? 'system' : ''}"><div class="when">${esc(fmtWhen(e.at))} · ${esc(e.by)}</div><div class="what">${esc(e.text)}</div></li>`).join('');
  return `${warn}<div class="split"><div>${steps}${ready}<h2>What happened</h2><ul class="timeline">${timeline}</ul></div><div>${summary}${estimate}</div></div>`;
}

function aiPart(c: WebContext, t: Turn, back: string): string {
  const ai = c.x.ai;
  if (t.ai) {
    const can_ = office(c, t) && t.status === 'open';
    const sug = t.ai.suggestions.map((s, i) => `<li><strong>${esc(s.label)}</strong> <span class="small">(${esc(TRADES[s.trade].label)})</span>${s.why ? `<div class="small">${esc(s.why)}</div>` : ''}${s.added ? ' <span class="small">Added</span>' : can_ ? form('turn_ai_add', t.id, back, `<input type="hidden" name="index" value="${i}">${button('Add', 'ghost', 'type="submit"')}`, 'inline') : ''}</li>`).join('');
    return `<p class="src"><strong>AI's second look</strong>${t.ai.days ? `, about ${plural(t.ai.days, 'day')} in all` : ''}: ${esc(t.ai.note)}</p>${sug ? `<ul class="aisug">${sug}</ul><p class="src">Suggestions only. Nothing is added until someone presses Add.</p>` : ''}`;
  }
  if (!ai?.available) return '<p class="src">AI is off, so this uses the built-in days and your own turn history.</p>';
  return `<p class="src">${esc(t.aiSkipped ? `AI didn't help on this one: ${t.aiSkipped}` : 'AI is reading the inspection and the plan. Refresh in a moment.')}</p>`;
}

/** Turn steps from a form. Every one needs the maintenance office at that property. */
export function turnAct(c: WebContext, action: string, f: URLSearchParams): { ok: string; to?: string } {
  const t = turns(c.x).get(f.get('id') ?? '');
  if (!t || !seesTurn(c, t)) throw new WorkflowError('That turn isn\'t at a property you look after.');
  if (!can(c, 'maintenance.all')) throw new WorkflowError('Only the maintenance office can change a turn. Ask a property manager or the maintenance supervisor.');
  const by = staffName(c);
  const key = f.get('key') ?? '';
  switch (action) {
    case 'turn_send': {
      const w = sendSteps(c.x, t.id, f.getAll('keys'), f.get('assignee') ?? '', actor(c));
      return { ok: `Sent to ${w.assignee?.name ?? 'them'} as ${w.id.toUpperCase()}.` };
    }
    case 'turn_tick': tickStep(c.x, t.id, key, by); return { ok: 'Step done.' };
    case 'turn_skip': skipStep(c.x, t.id, key, f.get('reason') ?? '', by); return { ok: 'Step skipped.' };
    case 'turn_reopen': reopenStep(c.x, t.id, key, by); return { ok: 'Step reopened.' };
    case 'turn_add': addStep(c.x, t.id, (f.get('trade') ?? 'repair') as Trade, f.get('label') ?? '', by); return { ok: 'Step added.' };
    case 'turn_ai_add': addAiStep(c.x, t.id, Number(f.get('index')), by); return { ok: 'Suggestion added as a step.' };
    case 'turn_ready': {
      const r = markReady(c.x, t.id, by);
      return { ok: `${short(unitInfo(c.x, r.unitId)?.label ?? 'The home')} is ready.` };
    }
    default: throw new WorkflowError('Unknown step.');
  }
}

/** For the work order page: the turn this job belongs to. */
export function turnLine(c: WebContext, turnId: string | undefined): string {
  const t = turnId ? turns(c.x).get(turnId) : undefined;
  if (!t) return '';
  const v = viewTurn(c.x, t);
  const text = `Part of the turn for ${short(v.label)}${v.readyBy ? `, needed by ${fmtDate(v.readyBy)}` : ''}`;
  return `<dt>Turn</dt><dd>${office(c, t) || (can(c, 'leasing.view') && seesTurn(c, t)) ? `<a href="/turns/${t.id}">${esc(text)}</a>` : esc(text)}</dd>`;
}

/** For the Homes page: a chip when the home is being turned. */
export function turnChip(c: WebContext, unitId: string): string {
  const t = turns(c.x).all().find((r) => r.unitId === unitId && r.status === 'open');
  if (!t) return '';
  const v = viewTurn(c.x, t);
  return ` <a href="/turns/${t.id}" style="text-decoration:none">${chip(v.atRisk ? 'Turn at risk' : `Being turned, ${v.done} of ${v.total}`, v.atRisk ? 'bad' : 'teal')}</a>`;
}

