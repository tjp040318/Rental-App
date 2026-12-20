// Setup → Demo guide: a ten-minute walk through one story, in three acts. First HaiRent works on
// top of the systems a company already has, then it shows what's better, then it moves a property
// off Yardi. Each step opens the right screen as the right person (the owner's "View as").
import type { WebContext } from './context.ts';
import { esc, card, form, button } from './ui.ts';
import { fmtDate } from '../ops/leasing.ts';
import { USERS } from '../auth/roles.ts';
import { moves, systemOf } from '../ops/moves.ts';

interface Step { who: string; path: string; title: string; say: string }

export function demoPage(c: WebContext): string {
  const hh = (name: string) => c.x.ops.all().find((h) => h.name === name);
  const jordan = hh('Jordan Ellis');
  const oak = 'oakridge-export/property/oak1';
  const moved = systemOf(c.x, oak).mode === 'hairent';
  const openMove = moves(c.x).all().find((m) => m.propertyId === oak && m.status !== 'canceled');
  const acts: { name: string; minutes: number; lead: string; steps: Step[] }[] = [
    { name: 'They keep their system', minutes: 2, lead: 'Nothing to switch on day one. HaiRent reads what they already use and writes changes back.', steps: [
      { who: 'avery', path: '/connections', title: 'Connections', say: 'Oak Ridge comes from a Yardi export. Maple Court and Pine Hollow come from Rentvine. RealPage is listed with what it takes to connect.' },
      { who: 'avery', path: '/rent-roll', title: 'One rent roll', say: 'Every unit from both systems in one list. Then Data problems: their own data has holes, like a unit marked vacant with a current lease.' },
    ] },
    { name: 'Better on top', minutes: 5, lead: 'The same data, with the work done for them.', steps: [
      { who: 'avery', path: '/', title: 'The owner\'s morning', say: 'A short read of the day and what\'s open across the team, by who it waits on. Each person gets their own list.' },
      { who: 'morgan', path: '/', title: 'A manager\'s Today', say: 'Dana Wright\'s screening is back and waiting for a decision. Everything to act on opens in the side panel.' },
      { who: 'ray', path: '/turns', title: 'A turn at risk', say: 'Oak Ridge 202: the next resident moves in right after the move-out. HaiRent flagged it before the keys are even back.' },
      { who: 'ray', path: '/invoices/i4', title: 'An overcharge caught', say: 'Polar Air billed $514.00. At the agreed rate and the hours on the job clock it comes to $301.50. Send it back with one click.' },
      { who: 'lena', path: '/accounting?tab=owners', title: 'The owner statement', say: 'Rent collected, the fee from the owner\'s terms, and only approved repair bills taken off.' },
      ...(jordan ? [{ who: 'avery', path: `/renter/${jordan.id}`, title: 'The resident app', say: 'What a resident sees on their phone: the balance, pay, autopay, report a problem.' }] : []),
    ] },
    { name: 'Then they move over', minutes: 3, lead: 'When they\'re ready, one property at a time, with the money checked first.', steps: [
      { who: 'avery', path: openMove ? `/move/${openMove.id}` : '/move', title: 'Move Oak Ridge off Yardi', say: moved ? 'Oak Ridge already runs on HaiRent in this demo. Reset the demo to show the move again.' : 'Start the move, then Use the sample Yardi export: the ten reports an office would export.' },
      { who: 'avery', path: openMove ? `/move/${openMove.id}` : '/move', title: 'Run the check', say: 'Every lease added up against its ledger. Two problems to decide: a balance $75.00 apart and a rent that doesn\'t match what Yardi bills. Six to fix after the move.' },
      { who: 'avery', path: openMove ? `/move/${openMove.id}` : '/move', title: 'Move it', say: 'Decide the two, tick the three checks and move. The ledger, deposits, vendors and open jobs come over; nothing more goes back to Yardi, and HaiRent bills next month\'s rent.' },
    ] },
  ];
  let n = 0;
  const who = (id: string) => USERS.find((u) => u.id === id);
  const body = acts.map((a, i) => `<h2>${i + 1}. ${esc(a.name)} <span class="dim small">about ${a.minutes} minutes</span></h2><p class="muted" style="margin-top:-6px">${esc(a.lead)}</p>
    <ol class="guide" start="${n + 1}">${a.steps.map((s) => { n++; const u = who(s.who); return `<li><a class="gstep" href="/as?user=${esc(s.who)}&amp;back=${encodeURIComponent(s.path)}"><strong>${esc(s.title)}</strong><span class="small muted">as ${esc(u?.name ?? s.who)}</span></a><div class="small">${esc(s.say)}</div></li>`; }).join('')}</ol>`).join('');
  return `<div class="split"><div>${body}</div><div>
    ${card(`<div class="eyebrow">The story in one line</div><p style="margin:0">Keep Yardi on day one, see it work better on top, then move over when you're ready, one property at a time.</p>`)}
    ${card(`<div class="eyebrow">Before each demo</div><p class="small" style="margin-top:0">The sample data is as of ${esc(fmtDate(c.today))}. Changes are saved, so whatever the last demo did is still there. Start over to put everything back and move the dates to this month.</p>
      ${form('demo_reset', '', '/demo', `${button('Reset the demo', 'secondary', 'onclick="return confirm(\'Start the demo over? Every change is wiped.\')"')}`)}`)}
    ${card(`<div class="eyebrow">Say plainly</div><ul class="small" style="margin:0;padding-left:18px"><li>The people and numbers are made up.</li><li>Payments, screening, signing, texts and email are simulated.</li><li>Yardi is read from report exports; its paid interface program is the other way in.</li></ul>`)}
  </div></div>`;
}
