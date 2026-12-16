// Shared look and building blocks, in the Hai design language (from the Hai-Trust
// and Haiyus code): warm paper planes, white cards lifted off them, teal as the one
// brand accent, Inter served from this app, hairlines only where planes meet.
// Gold is kept for anything an AI wrote, and nothing else, as in the Hai apps.

export const APP_NAME = 'HaiRent'; // working name; change here to rename everywhere

export function esc(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export interface NavItem { href: string; label: string; match?: (path: string) => boolean; count?: number }
export interface NavGroup { title?: string; items: NavItem[]; soon?: string[] }

export function flash(url: URL): string {
  const ok = url.searchParams.get('ok');
  const err = url.searchParams.get('err');
  if (err) return `<div class="flash bad" role="alert">${esc(err)}</div>`;
  if (ok) return `<div class="flash good" role="status">${esc(ok)}</div>`;
  return '';
}

const head = (title: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#F2F1EC"><title>${esc(title)} · ${APP_NAME}</title><style>${CSS}</style></head>`;

const mark = `<span class="mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 11.5 12 5l8 6.5V20a1 1 0 0 1-1 1h-4.5v-5.5h-5V21H5a1 1 0 0 1-1-1z" fill="currentColor"/></svg></span>`;

export function staffPage(opts: { path: string; title: string; sub?: string; actions?: string; body: string; url: URL; nav: NavGroup[]; today: string; who?: string; viewAs?: string }): string {
  const groups = opts.nav.map((g) => `<div class="navgroup">${g.title ? `<div class="navtitle">${esc(g.title)}</div>` : ''}${
    g.items.map((i) => {
      const on = i.match ? i.match(opts.path) : opts.path === i.href;
      return `<a href="${i.href}" class="navitem${on ? ' on' : ''}"${on ? ' aria-current="page"' : ''}><span>${esc(i.label)}</span>${i.count ? `<span class="navcount">${i.count}</span>` : ''}</a>`;
    }).join('')}${(g.soon ?? []).map((s) => `<div class="navitem soon"><span>${esc(s)}</span><span class="soontag">next</span></div>`).join('')}</div>`).join('');
  return `${head(opts.title)}<body class="staff">
<aside class="rail"><a class="brand" href="/">${mark}<span>${APP_NAME}</span></a><div class="who">${esc(opts.who ?? 'Leasing office')}</div>${groups}
${opts.viewAs ?? ''}<a class="swap" href="/renter">Open the resident portal →</a></aside>
<main class="desk"><div class="top"><div><h1>${esc(opts.title)}</h1>${opts.sub ? `<div class="sub">${opts.sub}</div>` : ''}</div>${opts.actions ? `<div class="topact">${opts.actions}</div>` : ''}</div>
${flash(opts.url)}${opts.body}
<footer>Sample data on your computer, as of ${esc(opts.today)}. Payments, screening and messages are simulated: nothing is charged or sent.</footer></main></body></html>`;
}

export function renterPage(opts: { title: string; body: string; url: URL; who?: string; back?: string }): string {
  return `${head(opts.title)}<body class="renter">
<header class="rtop"><a class="brand" href="/renter">${mark}<span>${APP_NAME}</span></a><div class="rtopr">${opts.who ? `<span class="pill">${esc(opts.who)}</span>` : ''}<a href="/renter" class="ghostlink">Switch person</a><a href="/" class="ghostlink">Staff view</a></div></header>
<main class="phone">${opts.back ? `<a class="backlink" href="${opts.back}">← Back</a>` : ''}${flash(opts.url)}${opts.body}
<footer>Demo with made-up people. Payments, screening and messages are simulated.</footer></main></body></html>`;
}

export const card = (inner: string, cls = '') => `<section class="card ${cls}">${inner}</section>`;
export const chip = (text: string, tone: 'teal' | 'good' | 'warn' | 'bad' | 'gray' | 'indigo' = 'gray') => `<span class="chip ${tone}">${esc(text)}</span>`;

export function stat(label: string, value: string, note = '', href = ''): string {
  const inner = `<div class="statlabel">${esc(label)}</div><div class="statvalue">${esc(value)}</div>${note ? `<div class="statnote">${esc(note)}</div>` : ''}`;
  return href ? `<a class="stat" href="${href}">${inner}</a>` : `<div class="stat">${inner}</div>`;
}

export function table(headers: string[], rows: string[][], opts: { numeric?: number[]; foot?: string[]; empty?: string } = {}): string {
  if (rows.length === 0) return `<p class="empty">${esc(opts.empty ?? 'Nothing to show.')}</p>`;
  const cls = (i: number) => (opts.numeric?.includes(i) ? ' class="num"' : '');
  return `<div class="tablewrap"><table><thead><tr>${headers.map((h, i) => `<th${cls(i)}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr>${r.map((c, i) => `<td${cls(i)}>${c}</td>`).join('')}</tr>`).join('')}</tbody>${
    opts.foot ? `<tfoot><tr>${opts.foot.map((c, i) => `<td${cls(i)}>${c}</td>`).join('')}</tr></tfoot>` : ''}</table></div>`;
}

/** A form that posts one workflow action and comes back to `back`. */
export function form(action: string, id: string, back: string, inner: string, cls = ''): string {
  return `<form method="post" action="/do/${action}" class="${cls}"><input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="back" value="${esc(back)}">${inner}</form>`;
}
export const button = (label: string, kind: 'primary' | 'secondary' | 'ghost' | 'danger' = 'primary', extra = '') => `<button class="btn ${kind}" ${extra}>${esc(label)}</button>`;

export function field(label: string, control: string, hint = ''): string {
  return `<label class="field"><span class="flabel">${esc(label)}</span>${control}${hint ? `<span class="fhint">${esc(hint)}</span>` : ''}</label>`;
}
export const input = (name: string, opts: { type?: string; value?: string; placeholder?: string; required?: boolean; min?: string; step?: string } = {}) =>
  `<input class="input" name="${name}" type="${opts.type ?? 'text'}"${opts.value !== undefined ? ` value="${esc(opts.value)}"` : ''}${opts.placeholder ? ` placeholder="${esc(opts.placeholder)}"` : ''}${opts.required ? ' required' : ''}${opts.min ? ` min="${esc(opts.min)}"` : ''}${opts.step ? ` step="${esc(opts.step)}"` : ''}>`;
export const select = (name: string, options: [string, string][], selected?: string) =>
  `<select class="input" name="${name}">${options.map(([v, l]) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

/** Ordered steps with the current one marked. */
export function stepper(steps: readonly string[], current: number, opts: { stopped?: boolean } = {}): string {
  return `<ol class="stepper">${steps.map((s, i) => {
    const state = i < current ? 'done' : i === current ? (opts.stopped ? 'stopped' : 'now') : 'later';
    return `<li class="${state}"><span class="dot">${state === 'done' ? '✓' : i + 1}</span><span class="steplabel">${esc(s)}</span></li>`;
  }).join('')}</ol>`;
}

export const CSS = `
@font-face{font-family:'Inter';font-style:normal;font-display:swap;font-weight:100 900;src:url('/fonts/inter-latin-ext-opsz-normal.woff2') format('woff2');unicode-range:U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF}
@font-face{font-family:'Inter';font-style:normal;font-display:swap;font-weight:100 900;src:url('/fonts/inter-latin-opsz-normal.woff2') format('woff2');unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}
:root{
  --ground:#F2F1EC;--rail:#F4F3EE;--raised:#FFFFFF;--sunk:#EDECE6;
  --ink:#191C1F;--ink-2:#5A6169;--ink-3:#626970;--hair:rgba(20,26,32,.075);--hair-2:rgba(20,26,32,.13);
  --accent:#0F766E;--accent-fill:#0D9488;--accent-dark:#0B5F59;--accent-air:rgba(13,148,136,.10);--hover:rgba(13,148,136,.05);
  --ai:#816520;--ai-air:rgba(129,101,32,.09);--brand-2:#4F46B8;--brand-2-air:rgba(79,70,184,.10);
  --good:#1B7343;--good-air:rgba(27,115,67,.10);--warn:#96500F;--warn-air:rgba(150,80,15,.10);--bad:#A32820;--bad-air:rgba(163,40,32,.09);--minor:#4A6C93;--minor-air:rgba(74,108,147,.10);
  --lift:0 1px 2px -1px rgba(20,26,32,.10),0 1px 1px rgba(20,26,32,.04);--lift-2:0 3px 10px -3px rgba(20,26,32,.14),0 1px 2px rgba(20,26,32,.05);
  --ease:cubic-bezier(.22,.61,.36,1);
}
*{box-sizing:border-box}html,body{margin:0}
body{font-family:'Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.5;color:var(--ink);background:var(--ground);-webkit-font-smoothing:antialiased}
a{color:var(--accent)}h1,h2,h3{letter-spacing:-.01em;margin:0}
h2{font-size:15px;font-weight:600;margin:28px 0 10px}h3{font-size:14px;font-weight:600;margin:0 0 8px}
.staff{display:flex;min-height:100vh}
.rail{width:248px;flex:none;background:var(--rail);border-right:1px solid var(--hair);padding:18px 12px;position:sticky;top:0;height:100vh;overflow-y:auto;display:flex;flex-direction:column}
.brand{display:flex;align-items:center;gap:9px;font-weight:700;font-size:16px;color:var(--ink);text-decoration:none;padding:2px 8px}
.mark{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:8px;background:var(--accent-fill);color:#fff;box-shadow:var(--lift)}
.who{font-size:12px;color:var(--ink-3);padding:4px 8px 10px 45px}
.navgroup{margin-top:14px}.navtitle{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--ink-3);padding:0 10px 4px}
.navitem{display:flex;justify-content:space-between;align-items:center;padding:7px 10px;margin:1px 0;border-radius:8px;color:var(--ink-2);text-decoration:none;font-weight:500;border-left:3px solid transparent;transition:background 140ms var(--ease)}
.navitem:hover{background:var(--sunk);color:var(--ink)}
.navitem.on{background:var(--raised);color:var(--ink);border-left-color:var(--accent);box-shadow:var(--lift)}
.navcount{font-size:11px;font-weight:600;background:var(--accent-air);color:var(--accent);border-radius:99px;padding:0 7px}
.navitem.soon{color:var(--ink-3);font-weight:400;cursor:default}.navitem.soon:hover{background:none}
.soontag{font-size:10px;text-transform:uppercase;letter-spacing:.05em;border:1px solid var(--hair-2);border-radius:99px;padding:0 6px}
.viewas{margin-top:auto;padding:10px 8px 4px;border-top:1px solid var(--hair-2)}.viewas label{display:block;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-3);margin-bottom:6px}.viewas select{width:100%;font-size:13px;padding:6px 8px}.viewas .rolehint{font-size:11.5px;color:var(--ink-3);margin-top:6px;line-height:1.35}
.matrix .yes{color:var(--accent);font-weight:700}.matrix th.num{white-space:normal;min-width:84px;vertical-align:bottom}
.swap{padding:10px;font-weight:600;text-decoration:none;font-size:13px}
.desk{flex:1;min-width:0;padding:26px 34px 40px;max-width:1280px}
.top{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;margin-bottom:18px}
.top h1{font-size:22px;font-weight:650}.sub{color:var(--ink-2);margin-top:3px}.topact{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
footer{color:var(--ink-3);font-size:12px;margin-top:36px}
.card{background:var(--raised);border:1px solid var(--hair);border-radius:12px;padding:18px 20px;box-shadow:var(--lift);margin-bottom:14px}
.card h3+p{margin-top:0}
.muted{color:var(--ink-2)}.small{font-size:12.5px}.dim{color:var(--ink-3)}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;margin-bottom:8px}
.stat{background:var(--raised);border:1px solid var(--hair);border-radius:12px;padding:14px 16px;box-shadow:var(--lift);text-decoration:none;color:inherit;transition:transform 240ms var(--ease),box-shadow 240ms var(--ease)}
a.stat:hover{transform:translateY(-1px);box-shadow:0 4px 24px rgba(13,148,136,.12)}
.statlabel{font-size:12px;color:var(--ink-2);font-weight:500}.statvalue{font-size:26px;font-weight:650;letter-spacing:-.02em;margin-top:2px;font-variant-numeric:tabular-nums}.statnote{font-size:12px;color:var(--ink-3)}
.grid2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px}.grid3{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:18px}
@media (max-width:1000px){.grid2,.grid3{grid-template-columns:1fr}}
.btn{display:inline-flex;align-items:center;gap:.4em;padding:.5em 1em;border-radius:8px;font:inherit;font-size:13.5px;font-weight:550;cursor:pointer;border:1px solid transparent;text-decoration:none;white-space:nowrap;transition:all 140ms var(--ease)}
.btn.primary{background:var(--accent);color:#fff;box-shadow:0 1px 2px rgba(15,23,42,.12)}.btn.primary:hover{background:var(--accent-dark);transform:translateY(-1px);box-shadow:0 4px 12px rgba(15,118,110,.28)}
.btn.secondary{background:var(--raised);color:var(--ink);border-color:var(--hair-2)}.btn.secondary:hover{background:var(--hover);border-color:var(--accent)}
.btn.ghost{background:transparent;color:var(--ink-2)}.btn.ghost:hover{background:var(--hover);color:var(--ink)}
.btn.danger{background:var(--bad-air);color:var(--bad);border-color:rgba(163,40,32,.2)}.btn.danger:hover{border-color:var(--bad)}
.btn.big{padding:.75em 1.2em;font-size:15px;width:100%;justify-content:center}
.btnrow{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}
.input{background:var(--raised);border:1px solid var(--hair-2);border-radius:8px;color:var(--ink);padding:.55em .8em;font:inherit;width:100%;transition:border-color 140ms,box-shadow 140ms}
.input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-air)}
.field{display:flex;flex-direction:column;gap:4px;margin-bottom:12px}.flabel{font-size:12.5px;font-weight:550;color:var(--ink-2)}.fhint{font-size:12px;color:var(--ink-3)}
.fields{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:0 12px}
.check{display:flex;gap:8px;align-items:flex-start;margin:8px 0}.check input{margin-top:3px;accent-color:var(--accent)}
.radio{display:flex;flex-direction:column;gap:6px;margin-bottom:12px}.radio label{display:flex;gap:8px;align-items:flex-start;padding:10px 12px;border:1px solid var(--hair-2);border-radius:10px;cursor:pointer;background:var(--raised)}
.radio label:has(input:checked){border-color:var(--accent);background:var(--accent-air)}.radio input{accent-color:var(--accent);margin-top:3px}
.chip{display:inline-flex;align-items:center;padding:.15em .65em;border-radius:99px;font-size:11.5px;font-weight:600;white-space:nowrap}
.chip.teal{background:var(--accent-air);color:var(--accent)}.chip.good{background:var(--good-air);color:var(--good)}.chip.warn{background:var(--warn-air);color:var(--warn)}
.chip.bad{background:var(--bad-air);color:var(--bad)}.chip.gray{background:var(--sunk);color:var(--ink-2)}.chip.indigo{background:var(--brand-2-air);color:var(--brand-2)}
.flash{padding:10px 14px;border-radius:10px;margin-bottom:14px;font-weight:500}.flash.good{background:var(--good-air);color:var(--good)}.flash.bad{background:var(--bad-air);color:var(--bad)}
.tablewrap{overflow-x:auto;background:var(--raised);border:1px solid var(--hair);border-radius:12px;box-shadow:var(--lift)}
table{border-collapse:collapse;width:100%}th,td{padding:10px 14px;text-align:left;border-bottom:1px solid var(--hair);white-space:nowrap}
th{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--ink-3);font-weight:600;background:var(--rail)}tbody tr:hover{background:var(--hover)}tbody tr:last-child td{border-bottom:0}
tfoot td{background:var(--rail);border-top:1px solid var(--hair-2);border-bottom:0}.num{text-align:right;font-variant-numeric:tabular-nums}
.empty{color:var(--ink-3);background:var(--raised);border:1px dashed var(--hair-2);border-radius:12px;padding:16px 18px}
.todo{display:flex;align-items:center;gap:12px;padding:12px 14px;border-bottom:1px solid var(--hair);text-decoration:none;color:inherit}
.todo:last-child{border-bottom:0}.todo:hover{background:var(--hover)}.todo .t{font-weight:600}.todo .d{color:var(--ink-2);font-size:13px}.todo .go{margin-left:auto;color:var(--accent);font-weight:600}
.list{background:var(--raised);border:1px solid var(--hair);border-radius:12px;box-shadow:var(--lift);overflow:hidden}
.board{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(210px,1fr);gap:12px;overflow-x:auto;padding-bottom:8px}
.col{background:var(--sunk);border-radius:12px;padding:10px;min-height:120px}.colhead{display:flex;justify-content:space-between;font-size:12px;font-weight:600;color:var(--ink-2);padding:2px 4px 8px}
.pcard{display:block;background:var(--raised);border:1px solid var(--hair);border-radius:10px;padding:10px 12px;margin-bottom:8px;text-decoration:none;color:inherit;box-shadow:var(--lift);transition:transform 240ms var(--ease),box-shadow 240ms var(--ease)}
.pcard:hover{transform:translateY(-1px);box-shadow:var(--lift-2)}.pcard .n{font-weight:600}.pcard .u{font-size:12px;color:var(--ink-2)}.pcard .s{font-size:12px;margin-top:6px}
.pcard.needs{border-left:3px solid var(--accent)}
.stepper{display:flex;list-style:none;padding:0;margin:0 0 16px;gap:4px;flex-wrap:wrap}
.stepper li{display:flex;align-items:center;gap:7px;padding:6px 12px 6px 6px;border-radius:99px;font-size:12.5px;font-weight:550;color:var(--ink-3);background:var(--raised);border:1px solid var(--hair)}
.stepper .dot{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:50%;font-size:11px;background:var(--sunk);color:var(--ink-2)}
.stepper .done{color:var(--ink-2)}.stepper .done .dot{background:var(--accent-fill);color:#fff}
.stepper .now{color:var(--ink);border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-air)}.stepper .now .dot{background:var(--accent);color:#fff}
.stepper .stopped{color:var(--bad);border-color:rgba(163,40,32,.3)}.stepper .stopped .dot{background:var(--bad);color:#fff}
.timeline{list-style:none;margin:0;padding:0}.timeline li{position:relative;padding:0 0 14px 18px;border-left:2px solid var(--hair-2);margin-left:5px}
.timeline li:last-child{border-left-color:transparent}.timeline li::before{content:'';position:absolute;left:-6px;top:4px;width:10px;height:10px;border-radius:50%;background:var(--raised);border:2px solid var(--accent-fill)}
.timeline li.system::before{border-color:var(--ink-3)}.timeline li.renter::before{border-color:var(--brand-2)}
.timeline .when{font-size:11.5px;color:var(--ink-3)}.timeline .what{font-size:13px}
.kv{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:0}.kv dt{color:var(--ink-2)}.kv dd{margin:0;font-weight:500}
.notice{white-space:pre-wrap;background:var(--rail);border:1px solid var(--hair);border-radius:10px;padding:14px;font-size:13px}
details>summary{cursor:pointer;font-weight:600;color:var(--accent);list-style:none}details>summary::-webkit-details-marker{display:none}
details[open]>summary{margin-bottom:12px}
.pill{font-size:12px;background:var(--accent-air);color:var(--accent);padding:3px 10px;border-radius:99px;font-weight:600}
.checklist{list-style:none;padding:0;margin:0}.checklist>li{padding:12px 0;border-bottom:1px solid var(--hair)}.checklist>li:last-child{border-bottom:0}
.checkrow{display:flex;align-items:center;gap:10px}.tick{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;border:2px solid var(--hair-2);font-size:12px;flex:none}
.tick.on{background:var(--accent-fill);border-color:var(--accent-fill);color:#fff}
.money{font-variant-numeric:tabular-nums}.big-money{font-size:34px;font-weight:650;letter-spacing:-.02em}
.lines{width:100%;border-collapse:collapse}.lines td{padding:6px 0;border-bottom:1px solid var(--hair);white-space:normal}.lines td.num{text-align:right}.lines tr:last-child td{border-bottom:0}
.lines tr.total td{font-weight:650;border-top:1px solid var(--hair-2)}
/* renter app: one column, made for a phone */
.renter{background:var(--ground)}
.rtop{display:flex;justify-content:space-between;align-items:center;padding:12px 18px;background:var(--rail);border-bottom:1px solid var(--hair);position:sticky;top:0;z-index:2}
.rtopr{display:flex;gap:12px;align-items:center;font-size:13px}.ghostlink{color:var(--ink-2);text-decoration:none}.ghostlink:hover{color:var(--accent)}
.phone{max-width:560px;margin:0 auto;padding:18px 16px 40px}
.hello{font-size:24px;font-weight:650;letter-spacing:-.02em;margin:6px 0 2px}
.next{border:1px solid var(--accent);box-shadow:0 0 0 4px var(--accent-air),var(--lift)}
.next .eyebrow{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--accent);margin-bottom:6px}
.backlink{display:inline-block;margin-bottom:10px;text-decoration:none;font-weight:600}
.home{display:grid;gap:4px}.home .price{font-size:20px;font-weight:650}
.renter .stepper li{padding:5px 10px 5px 5px;font-size:12px}
@media (max-width:760px){.staff{display:block}.rail{position:static;width:auto;height:auto}.desk{padding:18px 14px}}
`;
