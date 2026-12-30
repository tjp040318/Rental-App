// Shared look and building blocks, in the Hai design language (from the Hai-Trust
// and Haiyus code): warm paper planes, white cards lifted off them, teal as the one
// brand accent, Inter served from this app, hairlines only where planes meet.
// Gold is kept for anything an AI wrote, and nothing else, as in the Hai apps.

export const APP_NAME = 'HaiRent'; // working name; change here to rename everywhere

export function esc(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export interface NavItem { href: string; label: string; match?: (path: string) => boolean; count?: number; icon?: string }
export interface NavGroup { title?: string; items: NavItem[]; soon?: string[] }

export function flash(url: URL): string {
  const ok = url.searchParams.get('ok');
  const err = url.searchParams.get('err');
  const t = (kind: string, role: string, msg: string) => `<div class="toasts"><div class="flash toast ${kind}" role="${role}" data-toast><span class="tmark" aria-hidden="true">${kind === 'good' ? '✓' : '!'}</span><span>${esc(msg)}</span><button type="button" class="tclose" data-dismiss aria-label="Dismiss">×</button></div></div>`;
  if (err) return t('bad', 'alert', err);
  if (ok) return t('good', 'status', ok);
  return '';
}

// Command K focuses search; Escape closes whatever is open on top (a sheet, a pop-up or the side panel).
// The rest is polish that the pages work without: toasts that fade, buttons that show they're busy
// and can't be pressed twice, message templates, picking rows, and numbers that count up.
const KEYS = `<script type="module">
var reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
addEventListener('keydown',function(e){if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){var q=document.getElementById('q');if(q){e.preventDefault();q.focus();q.select()}}
if(e.key==='Escape'){var t=location.hash&&document.getElementById(location.hash.slice(1));if(t&&t.classList.contains('overlay')){location.hash='';return}var x=document.querySelector('[data-close]');if(x)location.href=x.getAttribute('href')}});
var u=new URL(location.href);if(u.searchParams.has('ok')||u.searchParams.has('err')){u.searchParams.delete('ok');u.searchParams.delete('err');history.replaceState(null,'',u.pathname+(u.search||'')+u.hash)}
document.querySelectorAll('[data-toast]').forEach(function(t){function go(){t.classList.add('out');setTimeout(function(){t.remove()},260)}
t.querySelector('[data-dismiss]').addEventListener('click',go);if(t.classList.contains('good'))setTimeout(go,4200)});
document.addEventListener('submit',function(e){var f=e.target;if(f.dataset.sent){e.preventDefault();return}f.dataset.sent='1';
var b=e.submitter||f.querySelector('button[type=submit],button:not([type])');if(b){b.classList.add('busy');b.setAttribute('aria-busy','true');if(b.dataset.busy){b.dataset.label=b.textContent;b.textContent=b.dataset.busy}}
setTimeout(function(){delete f.dataset.sent;if(b){b.classList.remove('busy');b.removeAttribute('aria-busy');if(b.dataset.label)b.textContent=b.dataset.label}},8000)});
document.addEventListener('click',function(e){var t=e.target.closest&&e.target.closest('[data-fill]');if(t){var ta=document.getElementById(t.dataset.fill);if(ta){ta.value=t.dataset.text;ta.focus();ta.setSelectionRange(ta.value.length,ta.value.length);t.parentNode.querySelectorAll('.tpl').forEach(function(x){x.classList.toggle('on',x===t)})}}
if(e.target.closest&&e.target.closest('[data-print]'))print()});
document.querySelectorAll('.bulkform').forEach(function(f){var all=f.querySelector('[data-all]'),n=f.querySelector('[data-count]');
function boxes(){return [].slice.call(f.querySelectorAll('input[name=ids]'))}
function sync(){var b=boxes(),k=b.filter(function(x){return x.checked}).length;if(n)n.textContent=k+' picked';if(all){all.checked=k===b.length&&k>0;all.indeterminate=k>0&&k<b.length}
b.forEach(function(x){var r=x.closest('tr');if(r)r.classList.toggle('picked',x.checked)})}
if(all)all.addEventListener('change',function(){boxes().forEach(function(x){x.checked=all.checked});sync()});f.addEventListener('change',sync);sync()});
if(!reduce){document.querySelectorAll('.statvalue').forEach(function(el){var m=el.textContent.match(/^([^0-9-]*)(-?[0-9][0-9,]*)(\\.[0-9]+)?(.*)$/);if(!m)return;
var end=parseFloat((m[2]+(m[3]||'')).replace(/,/g,'')),dp=m[3]?m[3].length-1:0,t0=performance.now();if(!isFinite(end)||Math.abs(end)<2)return;
function f(n){return m[1]+n.toLocaleString('en-US',{minimumFractionDigits:dp,maximumFractionDigits:dp})+m[4]}
(function step(t){var p=Math.min(1,(t-t0)/700);p=1-Math.pow(1-p,3);el.textContent=f(end*p);if(p<1)requestAnimationFrame(step)})(t0)})}
</script>`;

const head = (title: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0E1A19"><title>${esc(title)} · ${APP_NAME}</title><style>${CSS}</style></head>`;

const mark = `<span class="mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 11.5 12 5l8 6.5V20a1 1 0 0 1-1 1h-4.5v-5.5h-5V21H5a1 1 0 0 1-1-1z" fill="currentColor"/></svg></span>`;

const ICON_PATHS: Record<string, string> = {
  today: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  leasing: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
  residents: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  homes: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  work: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>',
  accounting: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 14h3M8 17h6"/>',
  messages: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  reports: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
  setup: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  pay: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
  doc: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  invoice: '<path d="M5 3h14v18l-2.5-1.5L14 21l-2-1.5L10 21l-2.5-1.5L5 21z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  renewals: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  'move-out': '<path d="M10 17l5-5-5-5M15 12H3M21 3v18"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
};
export const icon = (name: string, size = 17) => ICON_PATHS[name] ? `<svg class="ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>` : '';

export const initials = (name: string) => name.split(/[\s&]+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
export const avatar = (name: string, cls = '') => `<span class="avatar ${cls}" aria-hidden="true">${esc(initials(name))}</span>`;

export function staffPage(opts: { path: string; title: string; sub?: string; eyebrow?: string; actions?: string; tabs?: string; panel?: string; body: string; url: URL; nav: NavGroup[]; today: string; who?: string; userName?: string; viewAs?: string; search?: boolean; signedIn?: boolean; preview?: boolean }): string {
  const groups = opts.nav.map((g) => `<div class="navgroup">${g.title ? `<div class="navtitle">${esc(g.title)}</div>` : ''}${
    g.items.map((i) => {
      const on = i.match ? i.match(opts.path) : opts.path === i.href;
      return `<a href="${i.href}" class="navitem${on ? ' on' : ''}"${on ? ' aria-current="page"' : ''}><span class="navlabel">${icon(i.icon ?? '')}${esc(i.label)}</span>${i.count ? `<span class="navcount">${i.count}</span>` : ''}</a>`;
    }).join('')}${(g.soon ?? []).map((s) => `<div class="navitem soon"><span class="navlabel">${icon(s.toLowerCase())}${esc(s)}</span><span class="soontag">soon</span></div>`).join('')}</div>`).join('');
  const search = opts.search ? `<form class="search" action="/search" method="get" role="search"><label class="sr" for="q">Search</label>${icon('search', 15)}<input id="q" name="q" placeholder="Search people, homes, jobs" autocomplete="off" value="${esc(opts.path === '/search' ? opts.url.searchParams.get('q') ?? '' : '')}"><kbd>⌘K</kbd></form>` : '';
  return `${head(opts.title)}<body class="staff">
<aside class="rail"><a class="brand" href="/">${mark}<span>${APP_NAME}</span></a>${search}<nav class="railnav" aria-label="Main menu">${groups}</nav>
<div class="railfoot"><div class="whocard">${avatar(opts.userName ?? opts.who ?? 'Office', 'dark')}<div><div class="wname">${esc(opts.userName ?? 'Leasing office')}</div><div class="wrole">${esc((opts.who ?? '').split(' · ').slice(1).join(' · '))}</div></div></div>
${opts.viewAs ?? ''}${opts.preview === false ? '' : `<a class="swap" href="/renter">Open the resident portal →</a>`}${opts.signedIn ? signOutForm('railout') : ''}</div></aside>
<main class="desk"><div class="top"><div>${opts.eyebrow ? `<div class="eyebrow">${esc(opts.eyebrow)}</div>` : ''}<h1>${esc(opts.title)}</h1>${opts.sub ? `<div class="sub">${opts.sub}</div>` : ''}</div>${opts.actions ? `<div class="topact">${opts.actions}</div>` : ''}</div>
${opts.tabs ?? ''}${flash(opts.url)}${opts.body}
<footer>Sample data on your computer, as of ${esc(new Date(`${opts.today}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }))}. Payments, screening and messages are simulated: nothing is charged or sent.</footer></main>
${opts.panel ?? ''}${KEYS}</body></html>`;
}

/** One link in the renter app's top menu (and its phone tab bar). */
export interface RenterNav { href: string; label: string; icon: string; on?: boolean; count?: number; short?: string }

/** `resident` means a resident signed in: no switching people, no way to the staff side, and a Sign out button.
 * The page fills the screen: a dark band on top holds the menu and, with `band`, the page's own heading;
 * the body sits on the paper below it. On a phone the menu moves to a tab bar at the bottom. */
export function renterPage(opts: { title: string; body: string; url: URL; who?: string; back?: string; bar?: string; resident?: boolean; home?: string; band?: string; nav?: RenterNav[]; place?: string }): string {
  const links = opts.resident ? signOutForm('ghostout') : `<a href="/renter" class="ghostlink">Switch person</a><a href="/" class="ghostlink">Staff view</a>`;
  const nav = opts.nav?.length ? `<nav class="rnav" aria-label="Menu">${opts.nav.map((n) => `<a href="${esc(n.href)}"${n.on ? ' class="on" aria-current="page"' : ''}>${esc(n.label)}${n.count ? `<span class="rcount" aria-label="${n.count} new">${n.count}</span>` : ''}</a>`).join('')}</nav>` : '';
  const bar = opts.bar ?? (opts.nav && opts.nav.length > 1 ? renterTabbar(opts.nav) : '');
  return `${head(opts.title)}<body class="renter${bar ? ' hasbar' : ''}${opts.band ? ' banded' : ''}">
<header class="rband"><div class="rbar"><div class="rbrand"><a class="brand" href="${opts.home ?? '/renter'}">${mark}<span>${APP_NAME}</span></a>${opts.place ? `<span class="rplace">${esc(opts.place)}</span>` : ''}</div>
${nav}<div class="rtopr">${opts.who ? `<span class="rwho">${avatar(opts.who, 'band')}<span class="rwhoname">${esc(opts.who)}</span></span>` : ''}${links}</div></div>
${opts.band ? `<div class="rbandin">${opts.back ? `<a class="backlink" href="${opts.back}">← Back</a>` : ''}${opts.band}</div>` : ''}</header>
<main class="rmain">${opts.back && !opts.band ? `<a class="backlink" href="${opts.back}">← Back</a>` : ''}${flash(opts.url)}${opts.body}
<footer>Demo with made-up people. Payments, screening and messages are simulated.</footer></main>${bar}${KEYS}</body></html>`;
}

/** The same menu as a tab bar along the bottom of a phone. */
export function renterTabbar(items: RenterNav[]): string {
  return `<nav class="tabbar" aria-label="Menu" style="grid-template-columns:repeat(${Math.min(items.length, 5)},1fr)">${items.slice(0, 5).map((n) => `<a href="${esc(n.href)}"${n.on ? ' class="on" aria-current="page"' : ''}>${icon(n.icon, 20)}<span>${esc(n.short ?? n.label)}</span>${n.count ? `<i class="dot" aria-label="${n.count} new">${n.count}</i>` : ''}</a>`).join('')}</nav>`;
}

/** A page heading in the dark band: a small line on top, the title in serif, a sentence under it. */
export function bandHead(eyebrow: string, title: string, sub = '', side = '', extra = ''): string {
  return `<div class="rhero"><div class="greet">${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ''}<h1>${esc(title)}</h1>${sub ? `<p class="rsub">${sub}</p>` : ''}${extra}</div>${side}</div>`;
}

const signOutForm = (cls: string) => `<form method="post" action="/signout" class="${cls}"><button class="linkbtn" type="submit">Sign out</button></form>`;

/** One sample sign-in button for the demo. */
export interface DemoAccount { email: string; name: string; group: string; note?: string }

/** The sign-in page. With `demo`, sample accounts sign in with one click. */
export function signinPage(o: { error?: string; email?: string; next?: string; demo?: DemoAccount[]; demoPassword?: string }): string {
  const next = o.next ? `<input type="hidden" name="next" value="${esc(o.next)}">` : '';
  const groups = [...new Set((o.demo ?? []).map((d) => d.group))];
  const demo = o.demo?.length ? `<section class="demoacc"><div class="dahead"><span class="eyebrow">Sample accounts</span><span class="small dim">Made-up people. Each one sees only what their role allows.</span></div>
    ${groups.map((g) => `<div class="dagroup"><div class="dalabel">${esc(g)}</div><div class="dagrid">${(o.demo ?? []).filter((d) => d.group === g).map((d) =>
      `<form method="post" action="/signin">${next}<input type="hidden" name="email" value="${esc(d.email)}"><input type="hidden" name="password" value="${esc(o.demoPassword ?? '')}"><button class="dabtn" type="submit">${avatar(d.name)}<span><strong>${esc(d.name.split(',')[0])}</strong><span class="dim">${esc(d.note ?? '')}</span></span></button></form>`).join('')}</div></div>`).join('')}
    <p class="small dim" style="margin:10px 0 0">Or type any sample email above. Every sample password is <code>${esc(o.demoPassword ?? '')}</code>.</p></section>` : '';
  return `${head('Sign in')}<body class="signin"><aside class="signside" aria-label="About ${APP_NAME}"><div class="signbrand">${mark}<span>${APP_NAME}</span></div>
<div class="signpitch"><div class="eyebrow">For apartment companies and their residents</div><h2>Everything you run, in one calm place.</h2>
<ul><li>Leasing, rent, repairs and move-outs, start to finish</li><li>Connects to the system you use today, then moves you over when you're ready</li><li>A resident portal people actually like using</li></ul></div>
<div class="signfoot">Sample data. Payments, screening and messages are simulated.</div></aside><main class="signbox">
<h1>Welcome back</h1><p class="sub">Sign in to your company or resident account.</p>
${o.error ? `<div class="flash bad signerr" role="alert"><span class="tmark" aria-hidden="true">!</span><span>${esc(o.error)}</span></div>` : ''}
<form method="post" action="/signin" class="signform">${next}
${field('Email', `<input class="input" type="email" name="email" autocomplete="username" required autofocus value="${esc(o.email ?? '')}">`)}
${field('Password', `<input class="input" type="password" name="password" autocomplete="current-password" required>`)}
<button class="btn primary signgo" type="submit" data-busy="Signing in…">Sign in</button></form>
${demo}
<footer>Sessions end after 12 hours or when you sign out.</footer></main>${KEYS}</body></html>`;
}

/** A row of tabs. Each tab is a plain link, so the page works without scripts and every view has its own address. */
export interface Tab { label: string; href: string; on?: boolean; count?: number }
export function tabs(items: Tab[], cls = ''): string {
  return `<nav class="tabs ${cls}" aria-label="Sections">${items.map((t) => `<a class="tab${t.on ? ' on' : ''}" href="${esc(t.href)}"${t.on ? ' aria-current="page"' : ''}>${esc(t.label)}${t.count !== undefined ? `<span class="tabcount">${t.count}</span>` : ''}</a>`).join('')}</nav>`;
}

/** The side panel: the full record of one thing, opened over the page it came from. */
export function drawer(o: { close: string; fresh?: boolean; eyebrow?: string; title: string; sub?: string; head?: string; tabs?: string; body: string; foot?: string }): string {
  return `<a class="scrim${o.fresh ? ' fresh' : ''}" href="${esc(o.close)}" aria-label="Close" tabindex="-1"></a>
<aside class="drawer${o.fresh ? ' fresh' : ''}" role="dialog" aria-label="${esc(o.title)}"><div class="dhead"><div class="dtop">${o.eyebrow ? `<div class="eyebrow">${esc(o.eyebrow)}</div>` : '<span></span>'}<a class="dclose" href="${esc(o.close)}" data-close aria-label="Close">${icon('close', 18)}</a></div>
<h2 class="dname">${esc(o.title)}</h2>${o.sub ? `<div class="sub">${o.sub}</div>` : ''}${o.head ?? ''}</div>${o.tabs ?? ''}<div class="dbody">${o.body}</div>${o.foot ? `<div class="dfoot">${o.foot}</div>` : ''}</aside>`;
}

/** A sheet (slides up, for the phone) or a pop-up (centred), opened by linking to #id. Works without scripts. */
export function overlay(id: string, title: string, body: string, kind: 'sheet' | 'modal' = 'sheet', closeHref = '#'): string {
  return `<div class="overlay ${kind}" id="${esc(id)}" role="dialog" aria-label="${esc(title)}"><a class="scrim" href="${esc(closeHref)}" aria-label="Close" tabindex="-1"></a><div class="obox"><div class="ohead"><h3>${esc(title)}</h3><a class="dclose" href="${esc(closeHref)}" aria-label="Close">${icon('close', 18)}</a></div><div class="obody">${body}</div></div></div>`;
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
export const button = (label: string, kind: 'primary' | 'secondary' | 'ghost' | 'danger' | 'bright' | 'outline' = 'primary', extra = '') => `<button class="btn ${kind}" ${extra}>${esc(label)}</button>`;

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
.pcard.needs{border-left:3px solid var(--accent)}.pcard.on{box-shadow:0 0 0 2px var(--accent)}.col{background:#E9E8E1}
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
/* ---- Version 2: premium, layered. Dark navigation, serif headlines, tabs, side panel, sheets and pop-ups. ---- */
@font-face{font-family:'Instrument Serif';font-style:normal;font-display:swap;font-weight:400;src:url('/fonts/instrument-serif-latin-normal.woff2') format('woff2')}
@font-face{font-family:'Instrument Serif';font-style:italic;font-display:swap;font-weight:400;src:url('/fonts/instrument-serif-latin-italic.woff2') format('woff2')}
:root{--nav:#0E1A19;--nav-ink:#DCE5E2;--nav-ink-2:#B9C8C4;--nav-ink-3:#8FA39E;--nav-teal:#5EC4B6;
  --ink:#16201F;--ink-2:#55544E;--ink-3:#6B6A64;--hair:rgba(14,26,25,.07);--hair-2:rgba(14,26,25,.13);--sunk:#ECEBE5;--rail:#F7F6F2;
  --lift:0 1px 2px rgba(14,26,25,.05),0 14px 30px -20px rgba(14,26,25,.3);--lift-2:0 2px 6px rgba(14,26,25,.06),0 22px 40px -22px rgba(14,26,25,.38);
  --serif:'Instrument Serif',Georgia,'Times New Roman',serif;--warn-ink:#9A3412}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.ico{flex:none}
.rail{background:var(--nav);color:var(--nav-ink);border-right:0;width:252px;padding:20px 14px 16px}
.rail .brand{color:#fff;font-size:17px}.rail .mark{background:var(--accent);box-shadow:none}
.search{position:relative;display:flex;align-items:center;gap:8px;margin:16px 0 6px;padding:0 10px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.08);border-radius:10px;color:var(--nav-ink-3)}
.search input{flex:1;min-width:0;background:none;border:0;color:#fff;font:inherit;font-size:13px;padding:9px 0}.search input::placeholder{color:var(--nav-ink-3)}.search input:focus{outline:none}
.search:focus-within{border-color:var(--nav-teal);box-shadow:0 0 0 3px rgba(94,196,182,.18)}
.search kbd{font:inherit;font-size:11px;color:var(--nav-ink-3);border:1px solid rgba(255,255,255,.14);border-radius:6px;padding:0 6px}
.navgroup{margin-top:10px}.navtitle{color:var(--nav-ink-3);font-size:11px;padding:6px 10px 4px}
.navitem{color:var(--nav-ink-2);border-left:0;padding:8px 10px;border-radius:9px;font-weight:500}
.navlabel{display:flex;align-items:center;gap:11px}.navitem .ico{opacity:.75}
.navitem:hover{background:rgba(255,255,255,.05);color:#fff}
.navitem.on{background:rgba(255,255,255,.09);color:#fff;box-shadow:inset 2px 0 0 var(--nav-teal)}.navitem.on .ico{opacity:1;color:var(--nav-teal)}
.navcount{background:rgba(94,196,182,.15);color:var(--nav-teal)}
.navitem.soon{color:var(--nav-ink-3)}.navitem.soon:hover{background:none;color:var(--nav-ink-3)}.soontag{border-color:rgba(255,255,255,.16);color:var(--nav-ink-3)}
.railfoot{margin-top:auto;padding-top:14px;border-top:1px solid rgba(255,255,255,.08)}
.whocard{display:flex;gap:10px;align-items:center;padding:4px 6px 10px}.wname{color:#fff;font-weight:600;font-size:13px}.wrole{color:var(--nav-ink-3);font-size:12px}
.viewas{margin-top:0;border-top:0;padding:4px 6px}.viewas label{color:var(--nav-ink-3)}.viewas .rolehint{color:var(--nav-ink-3)}
.viewas select.input{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.12);color:#fff}.viewas select.input option{color:var(--ink);background:#fff}
.rail .swap{color:var(--nav-teal);display:block;padding:10px 6px 2px}
.avatar{display:inline-grid;place-items:center;flex:none;width:34px;height:34px;border-radius:50%;background:#E1EEEB;color:var(--accent);font-weight:650;font-size:12.5px;letter-spacing:.02em}
.avatar.dark{background:rgba(94,196,182,.16);color:var(--nav-teal)}.avatar.lg{width:46px;height:46px;font-size:15px}
.desk{padding:34px 44px 48px;max-width:1340px}
.eyebrow{font-size:11.5px;font-weight:650;text-transform:uppercase;letter-spacing:.08em;color:var(--ink-3);margin-bottom:6px}
.top{align-items:flex-end;margin-bottom:22px}
.top h1{font-family:var(--serif);font-weight:400;font-size:40px;line-height:1.05;letter-spacing:-.01em}
.top .sub{font-size:14.5px;margin-top:6px}
h2{font-size:12px;font-weight:650;text-transform:uppercase;letter-spacing:.08em;color:var(--ink-3);margin:30px 0 12px}
.card,.stat,.tablewrap,.list,.empty{border-radius:14px;border-color:rgba(14,26,25,.06);box-shadow:var(--lift)}
.empty{box-shadow:none}
.stats{grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:14px;margin-bottom:6px}
.stat{padding:18px 20px}
.statlabel{font-size:11.5px;font-weight:650;text-transform:uppercase;letter-spacing:.07em;color:var(--ink-3)}
.statvalue{font-size:30px;font-weight:600;margin-top:6px;letter-spacing:-.02em}.statnote{margin-top:2px}
a.stat:hover{transform:translateY(-2px);box-shadow:var(--lift-2)}
.stat.warn .statvalue{color:var(--warn-ink)}.stat.bad .statvalue{color:var(--bad)}
th{background:#FAF9F6}tfoot td{background:#FAF9F6}
.tabs{display:flex;gap:2px;border-bottom:1px solid var(--hair-2);margin:0 0 22px;overflow-x:auto;scrollbar-width:none}
.tab{display:inline-flex;align-items:center;gap:7px;padding:10px 14px;color:var(--ink-2);font-weight:550;text-decoration:none;border-bottom:2px solid transparent;margin-bottom:-1px;white-space:nowrap;transition:color 140ms var(--ease)}
.tab:hover{color:var(--ink)}.tab.on{color:var(--ink);border-bottom-color:var(--accent)}
.tabcount{font-size:11px;font-weight:650;background:var(--sunk);color:var(--ink-2);border-radius:99px;padding:0 7px}.tab.on .tabcount{background:var(--accent-air);color:var(--accent)}
.tabs.small .tab{padding:8px 12px;font-size:13px}
.queue{background:var(--raised);border-radius:14px;box-shadow:var(--lift);overflow:hidden;border:1px solid rgba(14,26,25,.06)}
.q{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;gap:14px;align-items:center;padding:14px 18px;border-bottom:1px solid var(--hair);text-decoration:none;color:inherit;transition:background 140ms var(--ease)}
.q:last-child{border-bottom:0}.q:hover{background:var(--hover)}.q.on{background:var(--accent-air)}
.q .t{font-weight:600}.q .d{color:var(--ink-2);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.q .m{font-size:12.5px;color:var(--ink-3);text-align:right;white-space:nowrap}.q .ico{color:var(--ink-3)}
.split{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(280px,1fr);gap:22px;align-items:start}
@media (max-width:1100px){.split{grid-template-columns:1fr}}
.scrim{position:fixed;inset:0;background:rgba(14,26,25,.3);z-index:20;backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px)}.scrim.fresh{animation:fade 220ms var(--ease)}
.drawer{position:fixed;top:0;right:0;bottom:0;width:min(500px,100vw);background:#fff;z-index:21;box-shadow:-24px 0 60px -24px rgba(14,26,25,.45);display:flex;flex-direction:column}.drawer.fresh{animation:slidein 320ms var(--ease)}
.dhead{padding:22px 26px 14px}.dtop{display:flex;justify-content:space-between;align-items:center}
.dclose{display:inline-grid;place-items:center;width:32px;height:32px;border-radius:50%;color:var(--ink-2);background:var(--sunk)}.dclose:hover{color:var(--ink);background:var(--hair-2)}
.dname{font-family:var(--serif);font-weight:400;font-size:32px;line-height:1.1;letter-spacing:-.01em;text-transform:none;color:var(--ink);margin:4px 0 2px}
.drawer .tabs{padding:0 18px;margin:0}
.dbody{flex:1;overflow-y:auto;padding:20px 26px 26px;background:#FBFAF7}
.dbody .card{box-shadow:none;border:1px solid var(--hair)}
.dfoot{padding:14px 26px;border-top:1px solid var(--hair);display:flex;gap:8px;flex-wrap:wrap;align-items:center;background:#fff}
.track{display:grid;grid-template-columns:repeat(6,1fr);gap:4px;margin:14px 0 2px}
.track span{height:4px;border-radius:99px;background:var(--sunk)}.track span.done{background:var(--accent)}.track span.now{background:linear-gradient(90deg,var(--accent) 50%,var(--sunk) 50%)}
.track.stopped span.now{background:var(--bad)}
.tracklabel{display:flex;justify-content:space-between;font-size:12px;color:var(--ink-3);margin-top:6px}
.facts{display:grid;grid-template-columns:1fr 1fr;gap:14px 18px;margin:0}.facts div{min-width:0}.facts dt{font-size:11px;font-weight:650;text-transform:uppercase;letter-spacing:.07em;color:var(--ink-3)}.facts dd{margin:2px 0 0;font-weight:500;overflow-wrap:anywhere}
.overlay{display:none;position:fixed;inset:0;z-index:30}.overlay:target{display:block}
.overlay .scrim{position:absolute}
.obox{position:absolute;left:50%;background:#fff;overflow:auto;box-shadow:0 -20px 60px -20px rgba(14,26,25,.45)}
.sheet .obox{bottom:0;transform:translateX(-50%);width:min(560px,100vw);max-height:88vh;border-radius:22px 22px 0 0;animation:sheetup 260ms var(--ease)}
.modal .obox{top:50%;transform:translate(-50%,-50%);width:min(680px,94vw);max-height:86vh;border-radius:18px;animation:fade 200ms var(--ease)}
.ohead{display:flex;justify-content:space-between;align-items:center;padding:20px 22px 10px;position:sticky;top:0;background:#fff;z-index:1}
.ohead h3{font-family:var(--serif);font-weight:400;font-size:26px;margin:0}.obody{padding:4px 22px 24px}
.sheet .ohead::before{content:'';position:absolute;top:8px;left:50%;width:36px;height:4px;margin-left:-18px;border-radius:99px;background:var(--hair-2)}
@keyframes slidein{from{transform:translateX(40px);opacity:0}to{transform:none;opacity:1}}
@keyframes sheetup{from{transform:translate(-50%,30px);opacity:0}to{transform:translateX(-50%);opacity:1}}
@keyframes fade{from{opacity:0}to{opacity:1}}
@media (prefers-reduced-motion:reduce){.drawer,.scrim,.obox{animation:none}}
.note{background:var(--rail);border:1px solid var(--hair);border-radius:12px;padding:12px 14px;font-size:13px;color:var(--ink-2)}
.ai{background:#FBF3E0;border:1px solid rgba(122,82,0,.15);color:#6B4700;border-radius:12px;padding:12px 14px;font-size:13px}.ai strong{color:#7A5200}
.res{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
.rescard{display:flex;gap:12px;align-items:center;background:#fff;border-radius:14px;padding:14px 16px;box-shadow:var(--lift);text-decoration:none;color:inherit;border:1px solid rgba(14,26,25,.06)}.rescard:hover{box-shadow:var(--lift-2)}
.rescard .t{font-weight:600}.rescard .d{font-size:12.5px;color:var(--ink-2)}
.closelist{list-style:none;margin:0;padding:0}.closelist li{display:flex;gap:12px;align-items:center;padding:11px 0;border-bottom:1px solid var(--hair)}.closelist li:last-child{border-bottom:0}
.meter{height:8px;border-radius:99px;background:var(--sunk);overflow:hidden;margin:10px 0 4px}.meter span{display:block;height:100%;background:var(--accent);border-radius:99px}
/* renter app, version 2 */
.renter .rtop{background:rgba(242,241,236,.86);backdrop-filter:saturate(1.4) blur(12px);-webkit-backdrop-filter:saturate(1.4) blur(12px)}
.renter.hasbar .phone{padding-bottom:110px}
.hero{background:var(--nav);color:var(--nav-ink);border-radius:22px;padding:22px 22px 20px;margin:4px 0 16px;box-shadow:0 24px 40px -26px rgba(14,26,25,.6);position:relative;overflow:hidden}
.hero::after{content:'';position:absolute;right:-60px;top:-60px;width:220px;height:220px;border-radius:50%;background:radial-gradient(circle,rgba(94,196,182,.22),transparent 70%)}
.hero .eyebrow{color:var(--nav-teal)}.hero h1{font-family:var(--serif);font-weight:400;font-size:36px;line-height:1.05;color:#fff;margin:0}
.hero .where{color:var(--nav-ink-2);margin-top:4px}
.hero .bar{height:6px;border-radius:99px;background:rgba(255,255,255,.12);margin:18px 0 8px;overflow:hidden}.hero .bar span{display:block;height:100%;border-radius:99px;background:var(--nav-teal)}
.hero .barlabel{display:flex;justify-content:space-between;font-size:12.5px;color:var(--nav-ink-2)}.hero .barlabel strong{color:#fff;font-weight:600}
.hero.stopped .bar span{background:#E0877F}
.rows{background:#fff;border-radius:16px;box-shadow:var(--lift);overflow:hidden;border:1px solid rgba(14,26,25,.06);margin-bottom:14px}
.row{display:flex;gap:12px;align-items:center;padding:14px 16px;border-bottom:1px solid var(--hair);text-decoration:none;color:inherit}.row:last-child{border-bottom:0}.row:hover{background:var(--hover)}
.row .rico{display:inline-grid;place-items:center;width:36px;height:36px;border-radius:11px;background:var(--accent-air);color:var(--accent);flex:none}
.row .t{font-weight:600}.row .d{font-size:12.5px;color:var(--ink-2)}.row .v{margin-left:auto;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}.row>.ico:last-child{color:var(--ink-3)}
.renter h2{margin-top:22px}
.tabbar{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);width:min(528px,calc(100vw - 24px));display:grid;grid-template-columns:repeat(4,1fr);background:rgba(14,26,25,.94);backdrop-filter:blur(12px);border-radius:20px;padding:8px;z-index:10;box-shadow:0 18px 40px -18px rgba(14,26,25,.6)}
.tabbar a{display:flex;flex-direction:column;align-items:center;gap:3px;padding:6px 0;border-radius:14px;color:var(--nav-ink-3);text-decoration:none;font-size:11.5px;font-weight:550}
.tabbar a.on{color:#fff;background:rgba(255,255,255,.08)}.tabbar a.on .ico{color:var(--nav-teal)}
@media (max-width:760px){.desk{padding:22px 16px}.top h1{font-size:32px}.rail{width:auto}.drawer{width:100vw}}
/* ── Motion and feel ───────────────────────────────────────────── */
@view-transition{navigation:auto}
.rail{view-transition-name:rail}.top h1{view-transition-name:title}
::view-transition-old(root),::view-transition-new(root){animation-duration:180ms}
.btn{position:relative;overflow:hidden;transition:transform 140ms var(--ease),background 140ms var(--ease),box-shadow 180ms var(--ease),border-color 140ms}
.btn:active{transform:scale(.97)}
.btn.primary{background:linear-gradient(180deg,#14857C,var(--accent));box-shadow:0 1px 0 rgba(255,255,255,.18) inset,0 1px 2px rgba(15,23,42,.16)}
.btn.primary::after{content:'';position:absolute;inset:0;background:linear-gradient(105deg,transparent 35%,rgba(255,255,255,.28) 50%,transparent 65%);transform:translateX(-120%);pointer-events:none}
.btn.primary:hover::after{transform:translateX(120%);transition:transform 650ms var(--ease)}
.btn.busy{pointer-events:none;opacity:.85;padding-right:2.4em}
.btn.busy::before{content:'';position:absolute;right:.9em;top:50%;width:12px;height:12px;margin-top:-6px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:spin 700ms linear infinite}
.btn.busy.primary::after{display:none}
:where(a,button,input,select,textarea,summary,.tab,.navitem):focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}
.rail :focus-visible{outline-color:var(--nav-teal)}
.card,.stat,.statement{animation:rise 420ms var(--ease) both}
.stats>*:nth-child(2),.split>div>*:nth-child(2){animation-delay:40ms}.stats>*:nth-child(3),.split>div>*:nth-child(3){animation-delay:80ms}.stats>*:nth-child(4){animation-delay:120ms}.stats>*:nth-child(5){animation-delay:160ms}
.dbody .card,.dbody .stat{animation:none}
.stat:hover{transform:translateY(-2px);box-shadow:var(--lift-2)}
tbody tr{transition:background 120ms}
.tab{position:relative}.tab.on{view-transition-name:tabline}
@keyframes rise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes toastin{from{opacity:0;transform:translateY(-10px) scale(.98)}to{opacity:1;transform:none}}
/* Toasts */
.toasts{position:fixed;top:18px;right:18px;z-index:60;display:flex;flex-direction:column;gap:8px;max-width:min(420px,calc(100vw - 36px))}
.flash.toast{display:flex;align-items:center;gap:10px;margin:0;padding:11px 12px 11px 14px;border-radius:12px;background:rgba(14,26,25,.94);color:#fff;backdrop-filter:blur(10px);box-shadow:0 18px 40px -18px rgba(14,26,25,.6),0 0 0 1px rgba(255,255,255,.06) inset;font-weight:500;animation:toastin 320ms var(--ease);transition:opacity 260ms,transform 260ms}
.flash.toast.out{opacity:0;transform:translateY(-8px)}
.tmark{display:inline-grid;place-items:center;flex:none;width:22px;height:22px;border-radius:50%;font-size:12px;font-weight:700}
.toast.good .tmark{background:rgba(94,196,182,.2);color:#7FDCCD}.toast.bad .tmark{background:rgba(255,120,110,.2);color:#FFB1A8}
.toast.bad{background:#3A1513}
.tclose{margin-left:auto;background:none;border:0;color:rgba(255,255,255,.6);font-size:18px;line-height:1;cursor:pointer;padding:2px 4px;border-radius:6px}.tclose:hover{color:#fff}
.renter .toasts{top:auto;bottom:96px;left:50%;right:auto;transform:translateX(-50%);width:min(480px,calc(100vw - 24px))}
/* Morning brief: written by rules, so it carries the gold "automated" color */
.brief{position:relative;background:linear-gradient(135deg,#FBF4E2,#FFFDF7 60%);border:1px solid rgba(129,101,32,.18);border-radius:16px;padding:18px 22px;margin-bottom:18px;box-shadow:var(--lift);animation:rise 420ms var(--ease) both}
.bhead{display:flex;align-items:center;gap:8px;margin-bottom:6px}.bhead strong{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--ai)}
.spark{color:var(--ai);font-size:15px}.bnote{margin-left:auto;font-size:11.5px;color:var(--ai);opacity:.8}
.brief p{margin:0;font-family:var(--serif);font-size:21px;line-height:1.35;color:#3D3218;max-width:68ch}
.bstart{display:inline-flex;align-items:center;gap:6px;margin-top:12px;font-weight:600;color:var(--ai);text-decoration:none;padding:6px 12px;border-radius:99px;background:rgba(129,101,32,.1);transition:background 140ms}.bstart:hover{background:rgba(129,101,32,.18)}
/* Repair estimate: automated, so it carries the same gold */
.est{background:linear-gradient(135deg,#FBF4E2,#FFFDF7 60%);border:1px solid rgba(129,101,32,.18);border-radius:16px;padding:16px 20px;margin-bottom:14px;box-shadow:var(--lift)}
.est .bhead{margin-bottom:2px}.est .big{font-family:var(--serif);font-size:30px;line-height:1.15;color:#3D3218}.est .rng{color:#6B5A2E;font-size:13px;margin:2px 0 10px}
.est dl.kv{margin:0}.est dt{color:#7A6838}.est .src{margin:10px 0 0;font-size:12px;color:var(--ai)}
.sendbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 10px}.sendbar select{width:auto;min-width:220px}
.rowacts{display:flex;gap:6px;align-items:flex-start;flex-wrap:wrap}.rowacts form{margin:0}
details.inline>summary,details.addstep>summary{list-style:none;cursor:pointer;display:inline-flex}details.inline>summary::-webkit-details-marker,details.addstep>summary::-webkit-details-marker{display:none}
details.inline[open]{flex-basis:100%}details.inline[open] form{display:flex;gap:6px;margin-top:6px}details.inline[open] .input{min-width:180px}
details.addstep{margin-top:10px}details.addstep[open] form{margin-top:10px;padding:12px 14px;background:var(--raised);border:1px solid var(--hair);border-radius:12px}
.formrow{display:grid;grid-template-columns:2fr 1fr;gap:10px}
.readybar{margin:14px 0 4px}
.aisug{margin:8px 0 0;padding-left:18px;font-size:12.5px;color:#5B4A1E}.aisug li{margin:0 0 8px}.aisug form{display:inline;margin-left:6px}
.aichip{display:inline-flex;align-items:center;gap:3px;padding:.1em .55em;border-radius:99px;font-size:11px;font-weight:600;background:rgba(129,101,32,.12);color:var(--ai);white-space:nowrap}
/* History */
.hfilter{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 14px}
.hchip{padding:5px 11px;border-radius:99px;font-size:12.5px;font-weight:550;color:var(--ink-2);background:var(--sunk);text-decoration:none;transition:background 140ms,color 140ms}.hchip:hover{color:var(--ink)}.hchip.on{background:var(--ink);color:#fff}
.history{list-style:none;margin:0;padding:0;position:relative}
.hday{font-size:11px;font-weight:650;text-transform:uppercase;letter-spacing:.07em;color:var(--ink-3);padding:14px 0 6px}.hday:first-child{padding-top:0}
.hitem{display:grid;grid-template-columns:28px 1fr;gap:10px;padding:7px 0;align-items:start}
.hico{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:50%;background:var(--sunk);color:var(--ink-2);font-size:12px}
.k-money .hico{background:var(--good-air);color:var(--good)}.k-messages .hico{background:var(--brand-2-air);color:var(--brand-2)}.k-repairs .hico{background:var(--warn-air);color:var(--warn)}.k-leasing .hico{background:var(--accent-air);color:var(--accent)}
.htext{min-width:0;overflow-wrap:anywhere}.hmeta{font-size:12px;color:var(--ink-3)}
/* Conversations */
.thread{display:flex;flex-direction:column;gap:6px;padding:4px 0 12px}
.tday{align-self:center;font-size:11px;font-weight:600;color:var(--ink-3);background:var(--sunk);padding:2px 10px;border-radius:99px;margin:8px 0 4px}
.bub{max-width:82%;padding:9px 13px;border-radius:16px;animation:rise 300ms var(--ease) both}
.bub.them{align-self:flex-start;background:#fff;border:1px solid var(--hair);border-bottom-left-radius:5px}
.bub.me{align-self:flex-end;background:linear-gradient(180deg,#14857C,var(--accent));color:#fff;border-bottom-right-radius:5px}
.btext{white-space:pre-wrap;overflow-wrap:anywhere}.bmeta{font-size:11px;opacity:.7;margin-top:3px}
.composer{border:1px solid var(--hair-2);border-radius:14px;background:#fff;padding:10px;transition:border-color 140ms,box-shadow 140ms}
.composer:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-air)}
.compose{border:0;box-shadow:none!important;resize:vertical;min-height:70px;padding:4px 6px}
.tpls{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}
.tpl{font:inherit;font-size:12px;font-weight:550;padding:4px 10px;border-radius:99px;border:1px solid var(--hair-2);background:var(--rail);color:var(--ink-2);cursor:pointer;transition:all 140ms}.tpl:hover{border-color:var(--accent);color:var(--accent)}.tpl.on{background:var(--accent-air);border-color:var(--accent);color:var(--accent)}
.composer .btnrow{display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap}.composer .btnrow .input{width:auto}
/* Messages inbox */
.inbox{display:grid;grid-template-columns:minmax(240px,320px) 1fr;min-height:560px;background:#fff;border:1px solid var(--hair);border-radius:16px;overflow:hidden;box-shadow:var(--lift)}
.convos{border-right:1px solid var(--hair);overflow-y:auto;max-height:72vh;background:var(--rail)}
.convo{display:flex;gap:10px;padding:12px 14px;text-decoration:none;color:inherit;border-bottom:1px solid var(--hair);transition:background 120ms;position:relative}
.convo:hover{background:var(--hover)}.convo.on{background:#fff;box-shadow:inset 3px 0 0 var(--accent)}
.ctop{display:flex;justify-content:space-between;gap:8px;align-items:baseline}.cname{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.ctime{font-size:11.5px;color:var(--ink-3);flex:none}
.cprev{font-size:12.5px;color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.convo>div{min-width:0;flex:1}
.convo.unread .cname,.convo.unread .cprev{color:var(--ink);font-weight:650}
.cdot,.newdot{display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 5px;border-radius:99px;background:var(--accent);color:#fff;font-size:10.5px;font-weight:700}
.cdot{position:absolute;right:12px;bottom:12px}
.pane{display:flex;flex-direction:column;min-width:0}.phead{padding:16px 20px;border-bottom:1px solid var(--hair);display:flex;gap:12px;align-items:center}
.pbody{flex:1;overflow-y:auto;padding:16px 20px;background:#FBFAF7;max-height:56vh}.pane .composer{margin:12px 16px 16px}
.empty-pane{display:grid;place-items:center;text-align:center;color:var(--ink-2);padding:40px}.bigico{display:inline-grid;place-items:center;width:56px;height:56px;border-radius:50%;background:var(--accent-air);color:var(--accent);margin-bottom:10px}
.newmsg summary{list-style:none;cursor:pointer}.newmsg summary::-webkit-details-marker{display:none}.newmsg[open]>div{margin-top:10px}
.convos .newmsg{padding:12px 14px;border-bottom:1px solid var(--hair)}
@media (max-width:860px){.inbox{grid-template-columns:1fr}.convos{max-height:none;border-right:0}}
/* Decisions, notes, small pieces */
.decide{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:0 0 14px}.decide div{background:var(--rail);border-radius:10px;padding:10px 12px}.decide dt{font-size:11px;color:var(--ink-3);font-weight:600;text-transform:uppercase;letter-spacing:.06em}.decide dd{margin:2px 0 0;font-weight:650;font-size:16px}
.note.warn{background:var(--warn-air);border-color:rgba(150,80,15,.18);color:var(--warn-ink,var(--warn))}
.note.bad{background:var(--bad-air);border-color:rgba(160,40,40,.18);color:var(--bad)}
/* Vendor invoices: the checks, the bill fields, a pasted bill */
ul.checks{list-style:none;margin:0;padding:0}ul.checks li{display:flex;gap:10px;align-items:flex-start;padding:7px 0;border-bottom:1px solid var(--hair);line-height:1.4}ul.checks li:last-child{border-bottom:0}
.ck{flex:none;width:20px;height:20px;border-radius:99px;display:grid;place-items:center;font-size:11px;font-weight:800;margin-top:1px}
.ck.ok{background:var(--good-air);color:var(--good)}.ck.warn{background:var(--warn-air);color:var(--warn)}.ck.bad{background:var(--bad-air);color:var(--bad)}
.billgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px 12px;margin:6px 0 10px}.billgrid .wide{grid-column:1/-1}
pre.billtext{white-space:pre-wrap;font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--sunk);border:1px solid var(--hair);border-radius:10px;padding:10px 12px;margin:8px 0 0;max-height:260px;overflow:auto}
.decide-form{margin:6px 0 2px;display:flex;flex-wrap:wrap;gap:4px 14px;align-items:center}.decide-form .check{margin:0}
ol.guide{padding-left:22px;margin:0 0 18px}ol.guide li{margin:0 0 12px}ol.guide .gstep{display:inline-flex;gap:10px;align-items:baseline;text-decoration:none;color:var(--ink)}ol.guide .gstep strong{color:var(--accent-dark,var(--accent))}ol.guide .gstep:hover strong{text-decoration:underline}
textarea.billtext{min-height:150px;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
.unreadnote{display:flex;gap:8px;align-items:center;padding:10px 12px;border-radius:10px;background:var(--brand-2-air);color:var(--brand-2);text-decoration:none;font-weight:550;margin-bottom:12px}
form.inline{display:inline}
.tabbar .dot{position:absolute;top:2px;right:calc(50% - 20px);min-width:16px;height:16px;padding:0 4px;border-radius:99px;background:var(--accent-fill);color:#fff;font-size:10px;font-weight:700;display:grid;place-items:center;font-style:normal}.tabbar a{position:relative}
.hero.slim{padding-bottom:6px}
.person{display:flex;gap:10px;align-items:center;min-width:0}.pname{font-weight:600}.psub{font-size:12px;color:var(--ink-3)}.avatar.sm{width:28px;height:28px;font-size:11px}
.plink{text-decoration:none;color:inherit;display:inline-flex}.plink:hover .pname{color:var(--accent)}
.newdot{vertical-align:middle;margin-left:4px}
/* Picking rows to act on together */
.bulkform{position:relative}
.pick{width:16px;height:16px;accent-color:var(--accent);cursor:pointer;vertical-align:middle}
tr.picked{background:var(--accent-air)}tr.picked:hover{background:var(--accent-air)}
.bulkbar{position:sticky;bottom:16px;z-index:5;display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px;padding:10px 12px;border-radius:14px;background:rgba(14,26,25,.95);color:#fff;backdrop-filter:blur(10px);box-shadow:0 18px 40px -16px rgba(14,26,25,.55)}
.bulkbar .input{width:auto;background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.14);color:#fff}.bulkbar .input::placeholder{color:rgba(255,255,255,.5)}.bulkbar select.input option{color:var(--ink)}
.bulkbar #bulk-body{flex:1;min-width:200px}.bcount{font-weight:600;font-size:13px;white-space:nowrap}
.bulkbar .check{display:inline-flex;gap:6px;align-items:center;font-size:13px;color:rgba(255,255,255,.8)}
/* Owner statements */
.printbar{display:flex;justify-content:space-between;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:16px}
.statements{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:16px}
.statement{background:#fff;border:1px solid var(--hair);border-radius:16px;padding:20px 22px;box-shadow:var(--lift)}
.statement header{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;margin-bottom:12px;padding-bottom:12px;border-bottom:1px solid var(--hair)}
.statement h3{font-family:var(--serif);font-weight:400;font-size:24px;margin:2px 0}.snet{text-align:right}.snet .statvalue{font-size:24px}
.sline{display:flex;justify-content:space-between;gap:12px;padding:6px 0}.sline .num,.srepairs .num{font-variant-numeric:tabular-nums}
.sline.minus .num{color:var(--ink-2)}.sline.total{border-top:1px solid var(--hair-2);margin-top:6px;padding-top:10px;font-weight:650;font-size:15px}
.srepairs{list-style:none;margin:0 0 4px;padding:0 0 0 14px;font-size:12.5px;color:var(--ink-3)}.srepairs li{display:flex;justify-content:space-between;padding:2px 0}
/* Sign-in */
body.signin{min-height:100vh;display:grid;place-items:center;padding:40px 16px;background:radial-gradient(1200px 600px at 15% -10%,rgba(94,196,182,.16),transparent 60%),radial-gradient(900px 500px at 110% 110%,rgba(14,26,25,.10),transparent 60%),var(--ground)}
.signbox{width:100%;max-width:460px;background:var(--raised);border:1px solid var(--hair);border-radius:20px;padding:34px 32px 22px;box-shadow:var(--lift-2);animation:rise .5s cubic-bezier(.2,.8,.2,1) both}
.signbrand{display:flex;align-items:center;gap:10px;font-weight:700;letter-spacing:-.01em;margin-bottom:26px}
.signbox h1{font-family:var(--serif);font-weight:400;font-size:38px;line-height:1.05;letter-spacing:-.015em}.signbox .sub{color:var(--ink-2);margin:6px 0 20px}
.signform .input{width:100%}.signgo{width:100%;justify-content:center;margin-top:6px;padding:11px 14px}
.signerr{margin:0 0 14px;display:flex;gap:10px;align-items:center}
.demoacc{margin-top:24px;padding-top:18px;border-top:1px solid var(--hair)}.dahead{display:flex;flex-direction:column;gap:2px;margin-bottom:10px}
.dagroup{margin-top:10px}.dalabel{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-3);margin-bottom:6px}
.dagrid{display:grid;grid-template-columns:1fr 1fr;gap:6px}.dagrid form{margin:0}
.dabtn{width:100%;display:flex;gap:9px;align-items:center;text-align:left;font:inherit;font-size:12.5px;background:var(--raised);border:1px solid var(--hair-2);border-radius:12px;padding:7px 9px;cursor:pointer;transition:border-color .15s,transform .15s,box-shadow .15s}
.dabtn:hover{border-color:var(--accent);transform:translateY(-1px);box-shadow:var(--lift)}.dabtn>span:last-child{display:flex;flex-direction:column;line-height:1.25;min-width:0}.dabtn .dim{font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dabtn .avatar{flex:none}
.signbox footer{margin-top:18px;text-align:center;font-size:12px;color:var(--ink-3)}
.linkbtn{background:none;border:0;padding:0;font:inherit;color:inherit;cursor:pointer}
.ghostout .linkbtn{color:var(--ink-2)}.ghostout .linkbtn:hover{color:var(--accent)}
.railout{padding:4px 6px 2px}.railout .linkbtn{color:var(--nav-ink-3);font-size:13px;font-weight:600}.railout .linkbtn:hover{color:#fff}
@media (max-width:480px){.signbox{padding:26px 20px 18px}.dagrid{grid-template-columns:1fr}}
/* Staff side on a phone: the menu becomes one row that scrolls sideways, so the page starts at the top */
.railnav{display:contents}
@media (max-width:760px){.staff .rail{position:sticky;top:0;z-index:20;height:auto;flex-direction:row;flex-wrap:wrap;align-items:center;gap:8px 10px;padding:10px 14px;border-right:0;border-bottom:1px solid rgba(255,255,255,.08)}
.staff .rail .search{flex:1 1 160px;margin:0}.railnav{display:flex;gap:4px;overflow-x:auto;width:100%;scrollbar-width:none;-webkit-overflow-scrolling:touch}.railnav::-webkit-scrollbar{display:none}
.railnav .navgroup{display:contents}.railnav .navtitle,.railnav .navitem.soon{display:none}.railnav .navitem{flex:none;white-space:nowrap;border-left:0;margin:0;gap:8px}
.railfoot{width:100%;display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;margin:0;padding:6px 0 0}.railfoot .whocard{display:none}.railfoot .viewas{border:0;padding:0;margin:0;flex:1 1 220px}.railfoot .viewas .rolehint{display:none}}
/* Messages: list, conversation and who it is, side by side on a wide screen */
.inbox.three{grid-template-columns:minmax(240px,320px) minmax(0,1fr) 280px}
.ctx{border-left:1px solid var(--hair);background:var(--rail);padding:22px 20px;display:flex;flex-direction:column;gap:18px}
.ctxhead{display:flex;flex-direction:column;align-items:center;text-align:center;gap:6px}.avatar.lg{width:56px;height:56px;font-size:18px}
.ctxnext{background:#fff;border:1px solid var(--hair);border-radius:14px;padding:12px 14px}.ctxnext .eyebrow{color:var(--accent)}
@media (max-width:1240px){.inbox.three{grid-template-columns:minmax(240px,320px) minmax(0,1fr)}.inbox.three .ctx{display:none}}
@media (max-width:860px){.inbox.three{grid-template-columns:1fr}}
/* Users and roles */
.ugrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}.rgrid2{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:16px}.rgrid2>.card{margin:0}
.ucard{display:flex;gap:14px;align-items:flex-start;background:#fff;border:1px solid var(--hair);border-radius:16px;padding:16px 18px;box-shadow:var(--lift)}.uname{font-weight:650;font-size:15px}
.perms{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px;font-size:13px}.perms li{display:flex;gap:8px}.perms li::before{content:'✓';color:var(--accent);font-weight:700}
/* Sign-in, version 2: the story on a dark panel, the form beside it */
body.signin{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);place-items:stretch;padding:0;background:var(--ground)}
.signside{background:var(--nav);color:var(--nav-ink);padding:44px 56px;display:flex;flex-direction:column;justify-content:space-between;gap:40px;position:relative;overflow:hidden;min-height:100vh}
.signside::after{content:'';position:absolute;left:-160px;bottom:-200px;width:560px;height:560px;border-radius:50%;background:radial-gradient(circle,rgba(94,196,182,.18),transparent 68%);pointer-events:none}
.signside .signbrand{color:#fff;margin:0}.signpitch{position:relative;z-index:1;max-width:520px}.signpitch .eyebrow{color:var(--nav-teal)}
.signpitch h2{font-family:var(--serif);font-style:italic;font-weight:400;font-size:clamp(40px,4.6vw,60px);line-height:1.04;color:#fff;margin:10px 0 22px}
.signpitch ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px;color:var(--nav-ink-2);font-size:15.5px}.signpitch li{display:flex;gap:12px}.signpitch li::before{content:'';flex:none;width:8px;height:8px;border-radius:50%;background:var(--nav-teal);margin-top:8px}
.signfoot{font-size:12.5px;color:var(--nav-ink-3);position:relative;z-index:1}
body.signin .signbox{align-self:center;justify-self:center;margin:40px 24px;box-shadow:none;border:0;background:transparent;padding:0 8px;animation:none}
body.signin .signbox .signbrand{display:none}
@media (max-width:900px){body.signin{grid-template-columns:1fr}.signside{min-height:0;padding:28px 22px;gap:18px}.signpitch h2{font-size:36px;margin-bottom:14px}.signpitch ul,.signfoot{display:none}body.signin .signbox{margin:28px 16px 40px}}
/* Report charts: thin single-hue bars on a quiet track, values always written out */
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;margin:6px 0 4px}.chart{margin:0}.chart figcaption p{margin:2px 0 12px}
.hbars{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px}.hbars li{display:grid;grid-template-columns:1fr auto;gap:4px 10px;align-items:center;font-size:13px}
.hbars .hl{color:var(--ink-2)}.hbars .hv{font-weight:600;font-variant-numeric:tabular-nums;text-align:right}.hbars .ht{grid-column:1/-1;height:8px;border-radius:99px;background:var(--sunk);overflow:hidden}
.hbars .hb{display:block;height:100%;border-radius:4px;background:var(--accent-fill)}.hbars li:hover .hb{background:var(--accent)}
/* Renter app, version 3: fills the screen. A dark band holds the menu and the page heading; the
   page sits on paper below it in two columns, which stack on a phone. */
.renter .rtop{display:none}
.rband{background:var(--nav);color:var(--nav-ink);position:relative;overflow:hidden}
.rband::after{content:'';position:absolute;right:-140px;top:-160px;width:520px;height:520px;border-radius:50%;background:radial-gradient(circle,rgba(94,196,182,.16),transparent 68%);pointer-events:none}
.rbar{max-width:1240px;margin:0 auto;padding:16px 32px;display:flex;align-items:center;justify-content:space-between;gap:18px;position:relative;z-index:1}
.rbrand{display:flex;align-items:center;gap:12px;min-width:0}.rband .brand{color:#fff;padding:0}.rplace{color:var(--nav-ink-2);font-size:14px;padding-left:12px;border-left:1px solid rgba(255,255,255,.16);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rnav{display:flex;gap:2px;flex-wrap:wrap}.rnav a{color:var(--nav-ink-2);text-decoration:none;font-weight:550;font-size:14px;padding:8px 13px;border-radius:10px;display:flex;gap:7px;align-items:center;transition:background 140ms var(--ease),color 140ms var(--ease)}
.rnav a:hover{color:#fff;background:rgba(255,255,255,.06)}.rnav a.on{color:#fff;background:rgba(255,255,255,.10)}
.rcount{background:var(--nav-teal);color:var(--nav);font-size:11px;font-weight:700;border-radius:99px;padding:0 7px;line-height:18px}
.rband .rtopr{display:flex;gap:14px;align-items:center;font-size:13px}.rband .ghostlink,.rband .ghostout .linkbtn{color:var(--nav-ink-3);text-decoration:none}.rband .ghostlink:hover,.rband .ghostout .linkbtn:hover{color:#fff}
.rwho{display:flex;gap:9px;align-items:center;color:var(--nav-ink)}.avatar.band{background:#1E2E2C;color:var(--nav-teal);width:32px;height:32px;font-size:12px}
.rbandin{max-width:1240px;margin:0 auto;padding:28px 32px 44px;position:relative;z-index:1}
.renter.banded .rbandin{padding-bottom:110px}
.rbandin .backlink{color:var(--nav-ink-2);margin-bottom:14px}.rbandin .backlink:hover{color:#fff}
.rhero{display:flex;gap:36px;flex-wrap:wrap;align-items:flex-end}.rhero .greet{flex:999 1 520px;min-width:0}
.rhero .eyebrow{color:var(--nav-teal);font-size:12px;font-weight:700;letter-spacing:.08em}
.rhero h1{font-family:var(--serif);font-style:italic;font-weight:400;font-size:clamp(40px,5.4vw,64px);line-height:1.02;color:#fff;margin:8px 0 0;letter-spacing:-.01em}
.rsub{color:var(--nav-ink-2);font-size:16.5px;margin:12px 0 0;max-width:620px}.rsub a{color:var(--nav-teal)}
.rmain{max-width:1240px;margin:0 auto;padding:28px 32px 56px}
.renter.banded .rmain{margin-top:-76px;position:relative;z-index:2}
.rmain>footer{margin-top:40px}
.rgrid{display:flex;gap:24px;flex-wrap:wrap;align-items:flex-start}
.rcol{flex:999 1 620px;min-width:0;display:flex;flex-direction:column;gap:20px}.rside{flex:1 1 320px;min-width:0;display:flex;flex-direction:column;gap:20px}
.rcol>.card,.rside>.card,.rcol>.rows,.rside>.rows,.rcol>h2,.rside>h2{margin:0}
.renter .card{border-radius:20px;padding:22px 24px;border:1px solid rgba(14,26,25,.05)}
.renter .card h3{font-size:17px;font-weight:650}
.renter .next{border:1px solid rgba(14,26,25,.05);box-shadow:0 1px 2px rgba(14,26,25,.05),0 26px 50px -30px rgba(14,26,25,.42);padding:26px 28px}
.renter .next .eyebrow{font-size:12px;letter-spacing:.08em}.renter .next>h3{font-family:var(--serif);font-style:italic;font-weight:400;font-size:clamp(28px,3vw,34px);line-height:1.1;margin:2px 0 6px}
.renter .rows{border-radius:20px}
.rmoney{flex:1 1 320px;max-width:420px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.10);border-radius:20px;padding:20px 22px}
.rmoney .ml{font-size:13px;color:var(--nav-ink-2)}.rmoney .mv{font-size:40px;font-weight:650;color:#fff;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.15}.rmoney .mn{font-size:13px;color:var(--nav-ink-3)}
.rmoney .btnrow{margin-top:16px}.rmoney .btnrow>*{flex:1 1 140px}.rmoney form{display:flex}.rmoney .btn{width:100%;justify-content:center;min-height:46px;border-radius:12px;font-size:15px}
.btn.bright{background:var(--nav-teal);color:var(--nav);font-weight:650}.btn.bright:hover{background:#7DD3C7;transform:translateY(-1px)}
.btn.outline{background:transparent;color:#fff;border-color:rgba(255,255,255,.24)}.btn.outline:hover{border-color:#fff;background:rgba(255,255,255,.05)}
.rmoney .dim{color:var(--nav-ink-3)}
.rlease{margin-top:24px;max-width:560px}.rlease .bl{display:flex;justify-content:space-between;gap:12px;font-size:13px;color:var(--nav-ink-3)}
.rlease .bt{height:6px;border-radius:99px;background:rgba(255,255,255,.12);margin-top:8px;overflow:hidden}.rlease .bt span{display:block;height:100%;border-radius:99px;background:var(--nav-teal)}
.rsteps{list-style:none;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px;margin:28px 0 0;padding:0;max-width:820px}
.rsteps li{font-size:12.5px;color:var(--nav-ink-3);font-weight:550}.rsteps li::before{content:'';display:block;height:5px;border-radius:99px;background:rgba(255,255,255,.12);margin-bottom:8px}
.rsteps li.done{color:var(--nav-ink-2)}.rsteps li.done::before{background:var(--nav-teal)}.rsteps li.now{color:#fff;font-weight:650}.rsteps li.now::before{background:linear-gradient(90deg,var(--nav-teal) 55%,rgba(255,255,255,.12) 55%)}
.rsteps.stopped li.now::before{background:#E0877F}
.shortcuts{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:14px}
.shortcut{background:#fff;border-radius:18px;padding:16px 18px;text-decoration:none;color:var(--ink);box-shadow:var(--lift);border:1px solid rgba(14,26,25,.05);display:flex;flex-direction:column;gap:8px;transition:transform 240ms var(--ease),box-shadow 240ms var(--ease)}
.shortcut:hover{transform:translateY(-2px);box-shadow:var(--lift-2)}.shortcut .rico{display:inline-grid;place-items:center;width:40px;height:40px;border-radius:12px;background:var(--accent-air);color:var(--accent)}
.shortcut .t{font-weight:600}.shortcut .d{font-size:13px;color:var(--ink-2)}
.radio.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}
.radio.tiles label{flex-direction:column;gap:2px;padding:16px 18px;border-radius:16px;position:relative}.radio.tiles input{position:absolute;top:16px;right:16px;margin:0}
.radio.tiles .tt{font-weight:600}.radio.tiles .tv{font-size:28px;font-weight:650;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.2}.radio.tiles .td{font-size:13px;color:var(--ink-2)}
.radio.tiles .tb{align-self:flex-start;font-size:11.5px;font-weight:700;color:var(--accent);background:var(--accent-air);border-radius:99px;padding:1px 9px;margin-top:6px}
.homebox{background:var(--sunk);margin:-22px -24px 16px;padding:22px 24px;border-radius:20px 20px 0 0;display:flex;justify-content:space-between;align-items:flex-end;gap:12px}
.homebox .num{font-family:var(--serif);font-size:60px;line-height:1;margin-top:4px}.homebox .eyebrow{margin:0}
.kv{display:grid;grid-template-columns:auto 1fr;gap:9px 16px;margin:0;font-size:14px}.kv dt{color:var(--ink-2)}.kv dd{margin:0;text-align:right;font-weight:500}
.preview{display:flex;gap:12px;text-decoration:none;color:inherit}.preview .avatar{flex:none;background:var(--brand-2-air);color:var(--brand-2)}.preview .w{font-size:13px}.preview .b{font-size:14px;color:#3A3D3C}
.rnarrow{max-width:780px}
.homes{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:20px}.homes>.card{margin:0}
.homes .plan{background:var(--sunk);margin:-22px -24px 16px;padding:22px 24px 18px;border-radius:20px 20px 0 0;display:flex;justify-content:space-between;align-items:flex-end;color:var(--accent)}
.homes .plan .dim{color:var(--ink-2)}
.people{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px}
.pcardr{display:flex;gap:12px;align-items:center;background:#fff;border-radius:16px;padding:14px 16px;text-decoration:none;color:inherit;box-shadow:var(--lift);border:1px solid rgba(14,26,25,.05);transition:transform 240ms var(--ease),box-shadow 240ms var(--ease)}
.pcardr:hover{transform:translateY(-2px);box-shadow:var(--lift-2)}.pcardr .t{font-weight:600}.pcardr .d{font-size:12.5px;color:var(--ink-2)}.pcardr .go{margin-left:auto;color:var(--accent)}
.renter .tabbar{display:none}
@media (min-width:761px){.renter .sheet .obox{top:50%;bottom:auto;transform:translate(-50%,-50%);border-radius:22px;width:min(640px,94vw);max-height:86vh;animation:fade 200ms var(--ease)}.renter .sheet .ohead::before{display:none}}
@media (max-width:760px){
.rbar{padding:14px 18px}.rnav,.rwhoname,.rplace{display:none}.rbandin{padding:12px 18px 34px}.renter.banded .rbandin{padding-bottom:92px}
.rmain{padding:20px 16px 40px}.renter.banded .rmain{margin-top:-70px}.renter.hasbar .rmain{padding-bottom:118px}
.renter .tabbar{display:grid}.rhero{gap:20px}.rmoney{max-width:none}.rsteps{grid-template-columns:repeat(3,minmax(0,1fr));row-gap:14px}
.renter .card{padding:20px}.renter .next{padding:22px 20px}.homebox,.homes .plan{margin:-20px -20px 16px;padding:20px}
.shortcuts{grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.shortcut{padding:12px 4px;align-items:center;text-align:center;border-radius:16px;gap:6px}.shortcut .t{font-size:12px}.shortcut .d{display:none}
}
@media print{.rail,.tabs,.printbar,.toasts,footer,.top .topact,.scrim,.drawer{display:none!important}.desk{padding:0}body{background:#fff}.statements{display:block}.statement{box-shadow:none;break-inside:avoid;margin-bottom:18px;animation:none}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:1ms!important;animation-delay:0ms!important;transition-duration:1ms!important}@view-transition{navigation:none}}
`;
