const $ = id => document.getElementById(id);
const main = $('main'), dialog = $('dialog');
const STATUS = { live: 'Läuft', building: 'Im Bau', idea: 'Idee', paused: 'Pausiert' };
const IDEA = { open: 'Offen', progress: 'In Arbeit', solved: 'Gelöst' };
let S = null, known = '', filter = 'all', ideaFilter = 'wanted', query = '', offline = false;

// --- Building blocks. Text always goes in as text, never as markup. ---
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(3).filter(x => x !== null && x !== undefined && x !== false));
  return e;
}
// Each state has its own shape, so nobody has to tell colours apart
const SHAPES = {
  live: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm3.7 5.3-4.4 4.5a.9.9 0 0 1-1.3 0L4.3 9.1l1.2-1.2 1.2 1.2 3.8-4Z',
  building: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm0 1.8v10.4A5.2 5.2 0 0 1 8 2.8Z',
  idea: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm0 1.8a5.2 5.2 0 1 1 0 10.4A5.2 5.2 0 0 1 8 2.8Z',
  paused: 'M3.5 2h3v12h-3Zm6 0h3v12h-3Z',
  off: 'M8 .8 15.6 15H.4Zm-.9 5 .2 4.4h1.4l.2-4.4Zm.9 5.4a.95.95 0 1 0 0 1.9.95.95 0 0 0 0-1.9Z',
  bin: 'M6 1h4l.7 1.3H14V4H2V2.300h3.300ZM3 5h10l-.7 10H3.700Zm3 2v6h1.200V7Zm2.800 0v6H10V7Z',
};
function icon(shape, cls = `i-${shape}`) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('class', `icon ${cls}`); svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', SHAPES[shape]); path.setAttribute('fill-rule', 'evenodd'); svg.append(path);
  return svg;
}
const DAY = 86_400_000;
const midnight = t => new Date(t).setHours(0, 0, 0, 0);
function when(t) {
  const days = Math.round((midnight(Date.now()) - midnight(t)) / DAY);
  if (days <= 0) return 'heute';
  if (days === 1) return 'gestern';
  if (days < 7) return `vor ${days} Tagen`;
  return new Date(t).toLocaleDateString('de-CH', { day: 'numeric', month: 'long', ...(new Date(t).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}
const by = x => x.who && x.via ? `${x.who} über ${x.via}` : x.who || (x.via ? `über ${x.via}` : '');
const line = (...parts) => parts.filter(Boolean).join(', ');
const megabytes = n => n ? `${(n / 1048576).toLocaleString('de-CH', { maximumFractionDigits: n < 10485760 ? 1 : 0 })} MB` : '';
const project = id => S.projects.find(p => p.id === id);
const host = url => { try { const u = new URL(url); return u.port ? u.host : `${u.hostname}:${u.protocol === 'https:' ? 443 : 80}`; } catch { return url; } };
function linked(text) {
  return text.split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)])/).map((part, i) => i % 2 ? h('a', { href: part, target: '_blank', rel: 'noopener' }, part) : part);
}
let toastTimer;
function toast(text) {
  const t = $('toast');
  t.hidePopover(); t.showPopover(); // last in, on top: an open dialog would cover it
  t.textContent = text; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 4000);
}

// --- Server ---
async function load() {
  try {
    const res = await fetch('api/state');
    if (!res.ok) throw new Error();
    take(await res.json());
    if (offline) { offline = false; toast('Wieder verbunden.'); }
  } catch {
    if (!S) main.replaceChildren(h('p', { class: 'wait' }, 'Das Dashboard antwortet nicht. Ist Tailscale an?'));
    else if (!offline) toast('Keine Verbindung. Du siehst den letzten Stand.');
    offline = true;
  }
}
function take(state) {
  const text = JSON.stringify({ ...state, projects: state.projects.map(p => ({ ...p, checkedAt: 0 })) });
  S = state;
  if (text === known) return;
  // Never pull the page out from under someone who is typing
  const typing = main.contains(document.activeElement) && document.activeElement.matches('input, textarea') && document.activeElement.value;
  if (typing || dialog.open) return;
  known = text;
  render();
}
async function send(method, path, body) {
  let res;
  try {
    res = await fetch(`api/${path}`, { method, headers: { 'X-Dashboard': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  } catch { throw new Error('Keine Verbindung zum Dashboard.'); }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? 'Das hat nicht geklappt.');
  S = out.state; known = '';
  return out;
}
function upload(path, file, onProgress) {
  return new Promise((done, failed) => {
    const x = new XMLHttpRequest();
    x.open('PUT', `api/${path}`);
    x.setRequestHeader('X-Dashboard', '1');
    x.upload.onprogress = e => e.lengthComputable && onProgress?.(e.loaded / e.total);
    x.onerror = () => failed(new Error('Die Datei kam nicht an. Bitte noch einmal versuchen.'));
    x.onload = () => {
      let out = {}; try { out = JSON.parse(x.responseText); } catch {}
      if (x.status !== 200) return failed(new Error(out.error ?? 'Die Datei kam nicht an.'));
      S = out.state; known = ''; done(out);
    };
    x.send(file);
  });
}
function ask(question, yes = 'Löschen') {
  return new Promise(done => {
    const d = h('dialog', { class: 'small', 'aria-label': question }, h('p', {}, question), h('div', { class: 'buttons' }, h('button', { class: 'dark', onclick: () => { d.returnValue = 'yes'; d.close('yes'); } }, yes), h('button', { onclick: () => d.close('') }, 'Abbrechen')));
    d.addEventListener('close', () => { d.remove(); done(d.returnValue === 'yes'); });
    document.body.append(d); d.showModal();
  });
}
// Runs one change from a button, shows the result or says what went wrong
async function act(button, work, done) {
  if (button?.dataset.busy) return false; // "disabled" would take the focus away
  if (button) button.dataset.busy = '1';
  try { await work(); render(); if (done) toast(done); return true; } catch (e) { toast(e.message); return false; } finally { if (button) delete button.dataset.busy; }
}

// --- Parts ---
// A project without a picture gets a drawn one, always the same for the same project
const PALETTES = [['#12355b', '#f2a541', '#f4f1de'], ['#5b2333', '#f7a1a1', '#ffd9c7'], ['#0f4c3a', '#8fd694', '#f4e285'], ['#3d2c6b', '#b69cff', '#ffc857'], ['#c8553d', '#ffd8a8', '#5c1f12'],
  ['#f2c14e', '#4d2d12', '#e4572e'], ['#1b6f8a', '#bfe8f0', '#ff9f6b'], ['#d9e4dd', '#2f6f62', '#e07a5f'], ['#26283b', '#6fa8ff', '#f25f5c'], ['#e8d5ff', '#6a3fa0', '#ff8c61']];
const MOTIFS = [
  c => [['circle', { cx: 112, cy: 34, r: 18, fill: c[1] }], ['path', { d: 'M0 78Q40 44 84 74T160 62V100H0Z', fill: c[2] }]],
  c => [44, 31, 18].map((r, i) => ['circle', { cx: 80, cy: 100, r: r * 1.8, fill: i % 2 ? c[2] : c[1] }]),
  c => [0, 1, 2, 3, 4].map(i => ['rect', { x: 30 + i * 22, y: 78 - [26, 44, 34, 58, 48][i], width: 13, height: [26, 44, 34, 58, 48][i], rx: 6.5, fill: i === 3 ? c[2] : c[1] }]),
  c => [['circle', { cx: 66, cy: 50, r: 28, fill: c[1] }], ['circle', { cx: 94, cy: 50, r: 28, fill: c[2], 'fill-opacity': .85 }]],
  c => [30, 50, 70].map((y, i) => ['path', { d: `M-5 ${y}q21-18 42 0t42 0 42 0 42 0`, fill: 'none', stroke: i === 1 ? c[2] : c[1], 'stroke-width': 8 }]),
  c => [['path', { d: 'M80 16C116 34 116 66 80 86 44 66 44 34 80 16Z', fill: c[1] }], ['path', { d: 'M80 16C98 34 98 66 80 86Z', fill: c[2] }]],
  c => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(i => ['circle', { cx: 44 + i % 4 * 24, cy: 26 + Math.floor(i / 4) * 24, r: 8, fill: [2, 5, 8].includes(i) ? c[2] : c[1] }]),
];
const svgNode = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
// Black or white, whichever is easier to read on a colour (contrast as WCAG measures it)
function inkOn(color) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return r * .2126 + g * .7152 + b * .0722 > .179 ? '#16130f' : '#ffffff';
}
function cover(p) {
  if (p.cover) return h('img', { class: 'cover', src: p.cover.slice(1), alt: '', loading: 'lazy' });
  const own = PALETTES[p.id * 3 % PALETTES.length], c = p.color ? [p.color, ...(inkOn(p.color) === '#ffffff' ? ['#ffffffd9', '#ffffff73'] : ['#16130fd9', '#16130f73'])] : own, svg = svgNode('svg', { class: 'cover', viewBox: '0 0 160 100', preserveAspectRatio: 'xMidYMid slice', 'aria-hidden': 'true' });
  svg.append(svgNode('rect', { width: 160, height: 100, fill: c[0] }), ...MOTIFS[p.id % MOTIFS.length](c).map(([tag, attrs]) => svgNode(tag, attrs)));
  return svg;
}
const stackOf = p => S.stacks.find(s => s.projectId === p.id);
const stopped = s => s?.containers.filter(c => c.state !== 'running') ?? [];
const since = t => midnight(t) === midnight(Date.now()) ? `seit ${new Date(t).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' })}` : Math.round((midnight(Date.now()) - midnight(t)) / DAY) === 1 ? 'seit gestern' : `seit ${Math.round((midnight(Date.now()) - midnight(t)) / DAY)} Tagen`;
const count = s => { const n = s.containers.length, off = stopped(s).length; return off ? `${n - off} von ${n} laufen` : n === 1 ? 'läuft' : `alle ${n} laufen`; };
const stateText = p => stopped(stackOf(p)).length ? `${stopped(stackOf(p)).length} Container ${stopped(stackOf(p)).length === 1 ? 'steht' : 'stehen'}` : plainState(p);
const plainState = p => p.status === 'live' && p.online === true ? 'Online' : p.status === 'live' && p.online === false ? 'Offline' : STATUS[p.status];
const stateClass = p => stopped(stackOf(p)).length ? 'off' : plainClass(p);
const plainClass = p => p.status === 'live' && p.online === false ? 'off' : p.status;
const outside = { target: '_blank', rel: 'noopener' };
const openButton = (p, cls = 'go', text = 'Öffnen') => p.url && h('a', { class: `button ${cls}`, href: p.url, ...outside }, text);
const apkButton = (p, cls = 'go', text = 'APK laden') => p.apk && h('a', { class: `button ${cls}`, href: p.apk.href.replace(/^\//, ''), ...(p.apk.from === 'link' ? outside : {}) }, text);

// Every project shows the same four things in the same places: picture, name, sentence, then state and button
const actionOf = p => {
  const a = openButton(p, '') || apkButton(p, '', 'Laden') || h('a', { class: 'button', href: `#projekt-${p.id}`, tabindex: '-1' }, 'Ansehen');
  a.classList.add('action'); a.setAttribute('aria-label', `${p.name}: ${a.textContent}`);
  return a;
};
const status = p => h('span', { class: 'status' }, icon(stateClass(p)), stateText(p));
function card(p) {
  return h('article', { class: 'card' }, cover(p), h('h3', {}, h('a', { href: `#projekt-${p.id}` }, p.name)),
    h('p', {}, p.summary), status(p), actionOf(p));
}
function row(p) {
  return h('article', { class: 'row' }, cover(p), h('div', {}, h('h3', {}, h('a', { href: `#projekt-${p.id}` }, p.name)), h('p', {}, p.summary)),
    status(p), h('span', { class: 'meta' }, p.version ? `Version ${p.version}` : ''), h('span', { class: 'meta' }, p.lastChange ? `geändert ${when(p.lastChange)}` : ''), actionOf(p));
}
// Every block on every page: its name on the left, what you can do with it on the right
function block(title, action, ...body) {
  return h('section', { class: 'block' }, h('header', {}, h('h2', {}, title), action), body);
}
const more = (href, text = 'Alle ansehen') => h('a', { class: 'more', href }, text);
const pageHead = (title, action, lead) => h('div', { class: 'pagehead' }, h('div', {}, h('h1', {}, title), lead && h('p', { class: 'muted' }, lead)), action);
const ideaButton = projectId => S.me && h('button', { onclick: () => ideaForm(null, projectId) }, 'Idee aufschreiben');


function ideaRow(i, full = false, inProject = false) {
  const step = full && S.me && (i.status === 'open' ? h('button', { class: 'step', onclick: e => act(e.target, () => send('POST', `ideas/${i.id}/take`, { on: true }), 'Du arbeitest jetzt daran.') }, 'Übernehme ich')
    : i.status === 'progress' && i.mine ? h('button', { class: 'step', onclick: e => act(e.target, () => send('POST', `ideas/${i.id}/status`, { status: 'solved' }), 'Gelöst.') }, 'Gelöst') : null);
  return h('div', { class: `idea${full ? ' pictured' : ''}` },
    h('button', { class: 'vote', 'data-key': `vote-${i.id}`, 'aria-pressed': String(i.voted), 'aria-label': `${i.votes} Stimmen für «${i.title}»${S.me ? i.voted ? ', Stimme zurücknehmen' : ', abstimmen' : ''}`, disabled: !S.me,
      onclick: e => act(e.currentTarget, () => send('POST', `ideas/${i.id}/vote`, { on: !i.voted })) }, String(i.votes)),
    h('div', {}, h('h3', {}, h('button', { class: 'title', onclick: () => ideaDialog(i.id) }, i.title)),
      h('small', {}, line(!inProject && project(i.projectId)?.name, i.status === 'progress' && i.taker ? `In Arbeit, ${i.taker}` : IDEA[i.status], full && i.status === 'open' && `von ${i.author}`))),
    full && (project(i.projectId) ? cover(project(i.projectId)) : h('span')), step);
}

// --- Pages ---
const ROWS = { building: 'Daran wird gearbeitet', live: 'Läuft und lässt sich benutzen', idea: 'Geplant', paused: 'Pausiert' };
const ORDER = ['building', 'live', 'idea', 'paused'];
let sort = 'active', view = 'grid';
const lastActive = p => Math.max(p.lastChange ?? 0, S.updates.find(u => u.projectId === p.id)?.at ?? 0, p.updatedAt);
const troubled = p => stateClass(p) === 'off'; // a container stands still, or the address does not answer
const byActive = (a, b) => troubled(b) - troubled(a) || lastActive(b) - lastActive(a);
const all = (n, status) => h('a', { class: 'more', href: '#projekte', onclick: () => { filter = status; query = $('search').value = ''; } }, `Alle ${n}`);

// Tile in a row: the row already says the state, so the tile only speaks up when something is wrong
function tile(p, few = false) {
  const trouble = troubled(p), news = S.updates.find(u => u.projectId === p.id);
  return h('article', { class: 'tile' }, cover(p), h('h3', {}, h('a', { href: `#projekt-${p.id}` }, p.name)),
    (trouble || few) && status(p), !trouble && h('p', {}, p.status === 'building' && news ? `Neu: ${news.title}` : p.summary));
}
// The large opening of a page: the newest item on the start page, the project on its own page
function opening(p, ...body) {
  const e = h('article', { class: 'lead' }, cover(p), h('div', {}, body));
  if (p.color) { e.style.setProperty('--main', p.color); e.style.setProperty('--on-main', inkOn(p.color)); } // the main button wears the project's colour
  return e;
}
// Screenshots from the repository: a row to swipe, a tap shows one in full
const shotsRow = p => p.screenshots.length > 0 && block('Bilder', null, h('div', { class: 'shots' }, p.screenshots.map((s, i) =>
  h('button', { 'aria-label': `${s.title || `Bild ${i + 1}`} gross zeigen`, onclick: () => show(s.title || p.name, h('img', { class: 'full', src: s.src.slice(1), alt: s.title })) }, h('img', { src: s.src.slice(1), alt: '', loading: 'lazy' })))));
function highlight(u) {
  const p = project(u.projectId);
  return opening(p, h('small', {}, `Neu bei ${p.name}, ${when(u.at)}`), h('h2', {}, h('a', { href: `#projekt-${p.id}` }, u.title)), u.body && h('p', {}, u.body),
    h('div', { class: 'buttons' }, h('a', { class: 'button go', href: `#projekt-${p.id}`, tabindex: '-1' }, 'Mehr dazu')));
}
function library() {
  const q = query.trim().toLowerCase();
  const found = S.projects.filter(x => !q || `${x.name} ${x.summary} ${x.people} ${x.description}`.toLowerCase().includes(q));
  const shown = found.filter(x => filter === 'all' || x.status === filter).sort(sort === 'name' ? (a, b) => a.name.localeCompare(b.name, 'de') : byActive);
  const chip = (key, text, n) => h('button', { 'aria-pressed': String(filter === key), 'data-key': `filter-${key}`, onclick: () => { filter = key; render(); } }, `${text} ${n}`);
  const look = (key, text) => h('button', { 'aria-pressed': String(view === key), 'data-key': `view-${key}`, onclick: () => { view = key; render(); } }, text);
  return [h('h1', { class: 'spoken' }, 'Alle Projekte'), h('div', { class: 'toolbar' },
    h('input', { type: 'search', class: 'find', id: 'find', placeholder: 'Projekte suchen', 'aria-label': 'Projekte suchen', value: query, oninput: e => search(e.target) }),
    h('div', { class: 'tabs', role: 'group', 'aria-label': 'Nach Stand filtern' }, chip('all', 'Alle', found.length), ORDER.map(k => { const n = found.filter(x => x.status === k).length; return (n > 0 || filter === k) && chip(k, k === 'idea' ? 'Ideen' : STATUS[k], n); })),
    h('div', { class: 'looks' }, h('select', { 'aria-label': 'Sortieren', id: 'sort', onchange: e => { sort = e.target.value; render(); } }, h('option', { value: 'active', selected: sort === 'active' }, 'Zuletzt aktiv'), h('option', { value: 'name', selected: sort === 'name' }, 'Name')),
      h('div', { class: 'tabs', role: 'group', 'aria-label': 'Darstellung' }, look('grid', 'Bilder'), look('list', 'Liste')))),
    h('h2', { class: 'spoken' }, 'Projekte'),
    shown.length ? h('div', { class: view === 'list' ? 'rows' : 'cards' }, shown.map(view === 'list' ? row : card)) : h('p', { class: 'empty' }, S.projects.length ? 'Kein Projekt passt dazu.' : 'Noch keine Projekte.')];
}
function home() {
  const news = S.updates.filter(u => project(u.projectId)), few = S.projects.length <= 6, wanted = S.ideas.filter(i => i.status !== 'solved' && (!i.projectId || project(i.projectId))).slice(0, 3);
  const of = k => S.projects.filter(p => p.status === k).sort(byActive);
  const groups = few ? [['Projekte', [...S.projects].sort(byActive), 'all']] : Object.entries(ROWS).map(([k, t]) => [t, of(k), k]).filter(g => g[1].length);
  const rows = groups.map(([title, list, key]) => block(title, all(list.length, key), list.length ? h('div', { class: `rail${few ? ' few' : ''}` }, list.slice(0, 8).map(p => tile(p, few))) : h('p', { class: 'empty' }, `Noch keine Projekte.${S.me?.editor ? ' Mit «Neu» fügst du das erste hinzu.' : ''}`)));
  return [h('h1', { class: 'spoken' }, S.title), note(), news.length > 0 && highlight(news[0]), ...rows,
    wanted.length > 0 && block('Gefragte Ideen', more('#ideen'), h('div', { class: 'wishes' }, wanted.map(i => ideaRow(i))))];
}
function note() {
  if (!S.me) return h('p', { class: 'note' }, 'Tailscale hat nicht gesagt, wer du bist. Du kannst dich umsehen, aber keine Ideen erfassen. Öffne die Seite über ihre Tailscale-Adresse mit https.');
  if (!S.hasEditors) return h('p', { class: 'note' }, 'Noch kann niemand Projekte ändern. Trage ', h('b', {}, S.me.login), ' in der Datei .env bei EDITORS ein und starte das Dashboard neu.');
  return null;
}

function projectPage(id) {
  const p = project(id);
  if (!p) return [pageHead('Dieses Projekt gibt es nicht (mehr)'), h('p', {}, h('a', { class: 'more', href: '#projekte' }, 'Zu allen Projekten'))];
  const news = S.updates.filter(u => u.projectId === id), ideas = S.ideas.filter(i => i.projectId === id), editor = S.me?.editor, stack = stackOf(p);
  const others = S.projects.filter(x => x !== p && x.status === p.status).sort(byActive);
  const fact = (name, value) => value && h('div', {}, h('dt', {}, name), h('dd', {}, value));
  const github = p.repo && h('a', { href: p.repo, ...outside }, p.repoReadable === false ? 'GitHub (nicht lesbar)' : p.repoPrivate ? 'GitHub (privat)' : 'GitHub');
  return [
    h('a', { class: 'back', href: '#projekte' }, '← Alle Projekte'),
    opening(p, status(p), h('h1', {}, p.name), h('p', {}, p.summary),
      h('div', { class: 'buttons' }, openButton(p), apkButton(p, p.url ? '' : 'go'), editor && h('button', { onclick: () => projectDialog(p) }, 'Bearbeiten'))),
    shotsRow(p),
    h('div', { class: 'thirds' },
      h('div', {},
        block('Neues', editor && h('button', { onclick: () => updateDialog(id) }, 'Neuigkeit schreiben'), news.length ? news.map(u => entry(when(u.at), u.title, u.body, '', editor && u.id)) : h('p', { class: 'empty' }, 'Noch keine Neuigkeiten.')),
        block('Ideen', ideaButton(id), ideas.length ? ideas.map(i => ideaRow(i, false, true)) : h('p', { class: 'empty' }, 'Noch keine Ideen zu diesem Projekt.')),
        p.description && block('Worum es geht', null, h('p', { class: 'text' }, linked(p.description))),
        p.changes.length > 0 && block('Letzte Änderungen am Code', null, p.changes.map(c => entry(when(c.at), c.title)))),
      h('div', {},
        block('Übersicht', editor && repoPath(p.repo) && h('button', { onclick: () => repoDialog(id) }, p.repoReadable === false ? 'Repo einrichten' : 'Leute einladen'), h('dl', {}, fact('Stand', h('span', { class: 'status' }, icon(plainClass(p)), plainState(p))), fact('Version', p.version), fact('Adresse', p.url && host(p.url)),
          fact('APK', p.apk && (line(megabytes(p.apk.size), p.apk.at && `vom ${new Date(p.apk.at).toLocaleDateString('de-CH')}`) || 'vorhanden')), fact('Code', github), fact('Geändert', p.lastChange && when(p.lastChange)), fact('Daran arbeitet', p.people))),
        stack && block('Container', h('span', { class: 'muted' }, count(stack)), stack.containers.map(c => containerRow(c, stack))),
        !stack && p.edit?.stack && block('Container', null, h('p', { class: 'empty' }, S.stackNames ? `Auf dem NAS gibt es gerade keinen Stack «${p.edit.stack}».` : 'Der Container-Status kommt gerade nicht an.')))),
    others.length > 0 && block({ building: 'Daran wird auch gearbeitet', live: 'Läuft auch', idea: 'Auch geplant', paused: 'Auch pausiert' }[p.status], all(others.length + 1, p.status), h('div', { class: 'rail' }, others.slice(0, 8).map(p => tile(p)))),
  ];
}
// One line of news, everywhere the same: when, what, and a sentence
function entry(at, title, body, href, removable, p) {
  return h('div', { class: `entry${p === undefined ? '' : ' pictured'}` }, p ? cover(p) : p === null && h('span'), h('small', {}, at), h('div', {}, h('h3', {}, href ? h('a', { href }, title) : title), body && h('p', {}, linked(body))),
    removable && h('button', { class: 'bin', 'aria-label': `Neuigkeit «${title}» löschen`, title: 'Löschen', onclick: async () => await ask(`Neuigkeit «${title}» löschen?`) && act(null, () => send('DELETE', `updates/${removable}`)) }, icon('bin')));
}

function containerRow(c, stack) {
  const on = c.state === 'running';
  return h('button', { class: 'container', onclick: () => containerDialog(c, stack) }, icon(on ? 'live' : 'off'), h('b', {}, c.name), h('small', {}, `${on ? 'läuft' : 'steht'} ${since(c.since)}`));
}
function containerDialog(c, stack) {
  const row = (k, v) => v && h('div', {}, h('dt', {}, k), h('dd', {}, v)), on = c.state === 'running';
  show(c.name, h('dl', {}, row('Stand', `${on ? 'läuft' : 'steht'} ${since(c.since)}`), row('Projekt', project(stack.projectId)?.name ?? 'keines'), row('Compose-Stack', stack.name), row('Image', c.image),
    row('Port', c.ports?.join(', ')), row('Neustarts', String(c.restarts))),
    h('p', { class: 'muted' }, 'Nur Anzeige. Starten und stoppen geht hier nicht.'));
}
function ideasPage() {
  const kinds = { wanted: ['Gefragt', i => i.status === 'open'], progress: ['In Arbeit', i => i.status === 'progress'], solved: ['Gelöst', i => i.status === 'solved'] };
  const list = S.ideas.filter(kinds[ideaFilter][1]);
  if (ideaFilter === 'solved') list.sort((a, b) => b.solvedAt - a.solvedAt);
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Nach Stand filtern' }, Object.entries(kinds).map(([k, [t, f]]) => h('button', { 'aria-pressed': String(ideaFilter === k), 'data-key': `filter-${k}`, onclick: () => { ideaFilter = k; render(); } }, `${t} ${S.ideas.filter(f).length}`)));
  return [note(), pageHead('Ideen', ideaButton()), tabs, h('div', { class: 'block' }, h('h2', { class: 'spoken' }, kinds[ideaFilter][0]),
    list.length ? list.map(i => ideaRow(i, true)) : h('p', { class: 'empty' }, { wanted: 'Keine offenen Ideen. Schreib auf, was dir fehlt.', progress: 'Gerade arbeitet niemand an einer Idee.', solved: 'Noch keine gelöste Idee.' }[ideaFilter]))];
}

function newsPage() {
  const say = e => ({
    project_added: `Neues Projekt: ${e.title}`, project_removed: `${e.title} wurde entfernt`, project_status: `${e.title}: ${STATUS[e.detail] ?? e.detail}`,
    apk: `Neue APK für ${e.title}${e.detail ? `, Version ${e.detail}` : ''}`, idea_added: `Neue Idee: ${e.title}`, idea_progress: `In Arbeit: ${e.title}`,
    idea_solved: `Gelöst: ${e.title}`, idea_reopened: `Wieder offen: ${e.title}`, container_down: `${e.title}: Container «${e.detail}» steht`, file_error: `${e.title}: dashboard.json lässt sich nicht lesen`, picture_error: `${e.title}: Ein Bild aus dem Repo fehlt`,
  })[e.kind] ?? e.title;
  const all = [
    ...S.updates.map(u => ({ at: u.at, meta: by(u), title: `${project(u.projectId)?.name}: ${u.title}`, body: u.body, href: `#projekt-${u.projectId}`, p: project(u.projectId) })),
    ...S.events.map(e => ({ at: e.at, meta: by(e), title: say(e), body: ['file_error', 'picture_error'].includes(e.kind) ? e.detail : '', href: project(e.projectId) ? `#projekt-${e.projectId}` : '', p: project(e.projectId) ?? null })),
  ].sort((a, b) => b.at - a.at).slice(0, 100);
  return [pageHead('Neues'), h('div', { class: 'block' }, h('h2', { class: 'spoken' }, 'Verlauf'), all.length ? all.map(x => entry(when(x.at), x.title, x.body ? `${x.body}${x.meta ? ` ${x.meta.startsWith('über ') ? `Ü${x.meta.slice(1)}` : `Von ${x.meta}`}.` : ''}` : x.meta, x.href, null, x.p)) : h('p', { class: 'empty' }, 'Noch nichts passiert.'))];
}

// --- Settings: you, the repositories, the others, and apps ---
const code = text => h('div', { class: 'code' }, h('pre', { tabindex: '0', role: 'group', 'aria-label': 'Zum Kopieren' }, h('code', {}, text)), h('button', { type: 'button', onclick: () => copy(text) }, 'Kopieren'));
const setting = (name, value, button) => h('div', { class: 'key' }, h('b', {}, name), h('small', {}, value), button);
function settingsPage() {
  if (!S.me) return [pageHead('Einstellungen'), note()];
  const mine = S.people.find(x => x.login === S.me.login), others = S.people.filter(x => x !== mine), editor = S.me.editor;
  const change = (label, spoken, onclick) => h('button', { class: 'plain', 'aria-label': spoken, onclick }, label);
  return [pageHead('Einstellungen'), note(),
    block('Du', null,
      setting('Name', S.me.name, change('Ändern', 'Deinen Namen ändern', () => nameDialog())),
      setting('GitHub-Name', mine?.github || 'Noch keiner. Nötig, wenn dich jemand in ein Repo einladen will.', change(mine?.github ? 'Ändern' : 'Eintragen', `Deinen GitHub-Namen ${mine?.github ? 'ändern' : 'eintragen'}`, () => githubDialog(mine))),
      setting('Angemeldet über Tailscale', `${S.me.login}, darf ${editor ? 'Projekte ändern' : 'Ideen erfassen und abstimmen'}`)),
    editor && block('Projekte und ihre GitHub-Repos', null,
      h('p', { class: 'text' }, 'Aus einem verknüpften Repo holt das Dashboard Änderungen, APK, Texte und Bilder.', !S.github && ' Private Repos kann es noch nicht lesen, dafür fehlt GITHUB_TOKEN in der Datei .env.'),
      S.projects.length ? [...S.projects].sort((a, b) => a.name.localeCompare(b.name)).map(p => setting(p.name, p.repo ? line(repoPath(p.repo)?.join('/') ?? host(p.repo), p.repoReadable === false ? 'nicht lesbar' : p.repoReadable && (p.repoPrivate ? 'privat' : 'öffentlich')) : 'Kein Repo',
        change(p.repo ? 'Ändern' : 'Verknüpfen', `Repo von ${p.name} ${p.repo ? 'ändern' : 'verknüpfen'}`, () => linkDialog(p)))) : h('p', { class: 'empty' }, 'Noch keine Projekte.'),
      S.projects.length > 0 && h('details', {}, h('summary', {}, 'Texte und Bilder aus dem Repo übernehmen'), h('p', { class: 'text' }, 'Lege die Datei dashboard.json zuoberst ins Repo, auch Claude am Handy kann das. Alle Angaben sind freiwillig. Beim Stand gelten idea, building, live und paused, bei Bildern der Pfad im Repo.'),
        code(JSON.stringify({ status: 'building', version: '1.8', summary: 'Ein Satz zum Projekt.', color: '#6f1fa8', cover: 'docs/titelbild.jpg', screenshots: [{ file: 'docs/start.png', title: 'Startseite' }], news: [{ date: new Date().toLocaleDateString('sv'), title: 'Was neu ist', body: 'Ein Satz mehr dazu.' }] }, null, 2)))),
    editor && block('Andere Leute', null, others.length ? others.map(x => setting(x.name, x.github ? `GitHub: ${x.github}` : 'GitHub-Name fehlt', change(x.github ? 'Ändern' : 'Eintragen', `GitHub-Namen von ${x.name} ${x.github ? 'ändern' : 'eintragen'}`, () => githubDialog(x))))
      : h('p', { class: 'empty' }, 'Wer das Dashboard einmal geöffnet hat, erscheint hier.')),
    block('Claude und andere Apps', h('button', { onclick: () => appDialog() }, 'App verbinden'),
      S.keys.length ? S.keys.map(k => setting(k.name, line(`erstellt ${when(k.createdAt)}`, k.usedAt ? `zuletzt benutzt ${when(k.usedAt)}` : 'noch nie benutzt'),
        h('button', { class: 'plain warn', 'aria-label': `${k.name} trennen`, onclick: async e => await ask(`«${k.name}» trennen? Die App hat danach keinen Zugang mehr.`, 'Trennen') && act(e.target, () => send('DELETE', `keys/${k.id}`), 'Getrennt.') }, 'Trennen')))
        : h('p', { class: 'empty' }, `Noch keine App verbunden. Eine App handelt in deinem Namen: Sie kann Ideen erfassen${editor ? ', Neuigkeiten schreiben und Texte ändern' : ' und übernehmen'}, aber nichts löschen.`))];
}
function nameDialog() {
  show('Dein Name', form('Speichern', [field('Name', box('name', S.me.name, 40), `So sehen dich die anderen, auch bei dem, was du schon geschrieben hast. Leer lassen für den Namen aus Tailscale: ${S.me.tailscaleName}.`)],
    async f => { await send('PUT', 'person', { name: f.name }); dialog.close(); toast('Gespeichert.'); }));
}
function linkDialog(p) {
  const repo = repoChoice(p, () => p.name);
  show(`Repo von ${p.name}`, form('Speichern', [repo.fields], async f => {
    const { url, create } = repo.read(f);
    await send('PATCH', `projects/${p.id}`, { repo: url });
    if (create) return repoDialog(p.id);
    dialog.close(); toast(url ? 'Verknüpft.' : 'Gespeichert.');
    if (url) setTimeout(load, 3000); // by then GitHub has been asked
  }));
}
function appDialog() {
  const base = location.href.split('#')[0].replace(/\/$/, '');
  show('App verbinden', form('Weiter', [field('Wie heisst die App?', box('name', '', 40, { required: true, placeholder: 'Claude Code am Laptop' }), 'Nur für dich, damit du sie später erkennst. Das Gerät muss im selben Tailnet sein.')], async f => {
    const { key } = await send('POST', 'keys', { name: f.name });
    show(`${f.name.trim()} verbinden`, h('p', { class: 'text' }, h('b', {}, 'Kopiere jetzt, was du brauchst. Der Schlüssel wird nur einmal angezeigt.')),
      h('h2', {}, 'Claude Code'), h('p', { class: 'text' }, 'Diesen Befehl auf dem Gerät ausführen. Danach geht zum Beispiel: «Schreib eine Neuigkeit zur Sport App ins Dashboard.»'),
      code(`claude mcp add --transport http --scope user projekte ${base}/mcp --header "Authorization: Bearer ${key}"`),
      h('details', {}, h('summary', {}, 'Eine andere App'), h('p', { class: 'text' }, 'Der Schlüssel, für MCP mit der Adresse ', h('b', {}, `${base}/mcp`), ':'), code(key),
        S.me.editor && S.projects[0] && [h('p', { class: 'text' }, `Oder ohne MCP, hier eine Neuigkeit zu ${S.projects[0].name}:`), code(`curl -X POST ${base}/api/projects/${S.projects[0].id}/updates \\\n  -H "Authorization: Bearer ${key}" -H "Content-Type: application/json" \\\n  -d '{"title": "Was neu ist"}'`)]),
      h('div', { class: 'buttons' }, h('button', { class: 'go', onclick: () => dialog.close() }, 'Fertig')));
  }));
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Kopiert.'); } catch { toast('Kopieren geht hier nicht. Bitte von Hand markieren.'); }
}

// --- Dialogs ---
function show(title, ...body) {
  typed = false;
  dialog.replaceChildren(h('button', { class: 'close', 'aria-label': 'Schliessen', onclick: leave }, '×'), h('h1', { id: 'dialogTitle' }, title), ...body.flat().filter(Boolean));
  if (!dialog.open) dialog.showModal(); else (dialog.querySelector('.form :is(input, select)') ?? dialog.querySelector('button')).focus();
}
let typed = false; // something was typed in the open form
dialog.addEventListener('input', () => { typed = true; });
async function leave() { if (!typed || await ask('Deine Eingaben sind noch nicht gespeichert.', 'Verwerfen')) dialog.close(); }
dialog.addEventListener('invalid', e => { const folded = e.target.closest('details'); if (folded) folded.open = true; }, true);
dialog.addEventListener('cancel', e => { if (e.target === dialog && typed) { e.preventDefault(); leave(); } });
dialog.addEventListener('close', () => { dialog.replaceChildren(); render(); });
const field = (label, input, hint) => h('label', {}, label, input, hint && h('small', {}, hint));
const area = (name, value, max, attrs) => h('textarea', { name, maxlength: max, value, ...attrs });
const box = (name, value, max, attrs) => h('input', { name, maxlength: max, value, autocomplete: 'off', ...attrs });
const select = (name, options, value) => h('select', { name }, Object.entries(options).map(([k, t]) => h('option', { value: k, selected: String(value ?? '') === k }, t)));
const projectSelect = (value, none) =>
  h('select', { name: 'projectId' }, none && h('option', { value: '' }, none), [...S.projects].sort((a, b) => a.name.localeCompare(b.name)).map(p => h('option', { value: p.id, selected: p.id === value }, p.name)));
function form(save, fields, work) {
  const error = h('p', { class: 'error', role: 'alert' }), button = h('button', { class: 'go' }, save);
  return h('form', { class: 'form', onsubmit: async e => {
    e.preventDefault();
    error.textContent = ''; button.disabled = true;
    try { await work(Object.fromEntries(new FormData(e.target)), e.target); } catch (x) { error.textContent = x.message; } finally { button.disabled = false; }
  } }, fields, error, h('div', { class: 'buttons' }, button, h('button', { type: 'button', onclick: leave }, 'Abbrechen')));
}

function newDialog() {
  if (!S.me.editor) return ideaForm();
  show('Was ist neu?', h('div', { class: 'choice' },
    S.projects.length > 0 && h('button', { onclick: () => updateDialog(Number(location.hash.match(/^#projekt-(\d+)/)?.[1]) || null) }, 'Neuigkeit zu einem Projekt'),
    h('button', { onclick: () => ideaForm() }, 'Idee'), h('button', { onclick: () => projectDialog() }, 'Projekt')));
}
function updateDialog(projectId) {
  show('Neuigkeit', form('Veröffentlichen', [field('Projekt', projectSelect(projectId)), field('Was ist neu?', box('title', '', 100, { required: true }), 'Die neueste Neuigkeit steht gross auf der Startseite.'), field('Mehr dazu', area('body', '', 5000))],
    async f => { await send('POST', `projects/${f.projectId}/updates`, { title: f.title, body: f.body }); dialog.close(); toast('Veröffentlicht.'); }));
}
function ideaForm(i, projectId = null) {
  show(i ? 'Idee bearbeiten' : 'Neue Idee', form(i ? 'Speichern' : 'Senden', [field('Idee', box('title', i?.title, 120, { required: true })), field('Mehr dazu', area('body', i?.body, 5000)), field('Gehört zu', projectSelect(i?.projectId ?? projectId, 'Keinem Projekt'))],
    async f => { await send(i ? 'PUT' : 'POST', i ? `ideas/${i.id}` : 'ideas', { ...f, projectId: Number(f.projectId) || null }); dialog.close(); toast(i ? 'Gespeichert.' : 'Danke, deine Idee ist da.'); }));
}
function ideaDialog(id, fresh = false) {
  const i = S.ideas.find(x => x.id === id);
  if (!i) return;
  const run = (method, path, body, done) => async e => { if (await act(e.target, () => send(method, path, body), done)) dialog.close(); };
  show(i.title,
    fresh && h('p', { class: 'note' }, 'Danke, deine Idee ist da. Unter «Bearbeiten» kannst du mehr dazu schreiben.'),
    h('p', { class: 'muted' }, line(project(i.projectId)?.name, IDEA[i.status], `${i.votes} ${i.votes === 1 ? 'Stimme' : 'Stimmen'}`, `von ${i.author}, ${when(i.createdAt)}`, i.taker && `daran arbeitet ${i.taker}`)),
    i.body && h('p', { class: 'text' }, linked(i.body)),
    S.me && h('section', { class: 'buttons' },
      i.status !== 'solved' && !i.taker && h('button', { class: 'go', onclick: run('POST', `ideas/${id}/take`, { on: true }, 'Du arbeitest jetzt daran.') }, 'Übernehme ich'),
      i.canMove && i.status !== 'solved' && h('button', { class: i.taker ? 'go' : '', onclick: run('POST', `ideas/${id}/status`, { status: 'solved' }, 'Gelöst.') }, 'Gelöst'),
      i.canMove && i.status === 'solved' && h('button', { onclick: run('POST', `ideas/${id}/status`, { status: i.taker ? 'progress' : 'open' }, 'Wieder offen.') }, 'Wieder öffnen'),
      i.taker && i.status === 'progress' && (i.mine || S.me.editor) && h('button', { onclick: run('POST', `ideas/${id}/take`, { on: false }, 'Wieder frei für andere.') }, 'Abgeben'),
      S.me.editor && i.status !== 'solved' && !project(i.projectId) && h('button', { onclick: () => projectDialog(null, i) }, 'Projekt daraus machen'),
      i.canEdit && h('button', { onclick: () => ideaForm(i) }, 'Bearbeiten'),
      i.canEdit && h('button', { class: 'plain warn', onclick: async e => await ask(`Idee «${i.title}» löschen?`) && run('DELETE', `ideas/${id}`, null, 'Gelöscht.')(e) }, 'Löschen')));
}

// Phone photos are far larger than the page ever shows them
async function smaller(file) {
  const img = await createImageBitmap(file).catch(() => { throw new Error('Dieses Bild lässt sich nicht lesen. Bitte JPEG, PNG oder WebP nehmen.'); });
  const k = Math.min(1, 1600 / Math.max(img.width, img.height)), canvas = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) }), c = canvas.getContext('2d');
  c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); c.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise(done => canvas.toBlob(done, 'image/jpeg', .86));
}
function projectDialog(p, idea) { // with an idea: a new project that takes over its texts
  const long = idea?.title.length > 80, start = p ?? (idea && { name: long ? idea.title.slice(0, 80).replace(/\s+\S*$/, '') : idea.title, summary: long ? idea.title : '', description: idea.body, people: idea.taker ?? '' });
  const e = p?.edit ?? {}, bar = h('progress', { max: 1, value: 0, hidden: true, 'aria-label': 'Hochladen' });
  const name = box('name', start?.name, 80, { required: true }), repo = repoChoice(p, () => name.value);
  name.addEventListener('input', repo.suggest);
  let id = p?.id; // a second try after a failed upload must not add the project again
  const remove = p && h('div', { class: 'danger' }, h('button', { type: 'button', class: 'outline warn', onclick: async x => await ask(`«${p.name}» mit Neuigkeiten, Bild und APK löschen? Die Ideen dazu bleiben.`) && act(x.target, () => send('DELETE', `projects/${id}`), 'Gelöscht.').then(ok => { if (ok) { dialog.close(); location.hash = '#projekte'; } }) },'Projekt löschen'));
  show(p ? `${p.name} bearbeiten` : 'Neues Projekt', idea && h('p', { class: 'muted' }, 'Die Idee gehört danach zu diesem Projekt, mit allen Stimmen.'), form('Speichern', [
    field('Name', name), field('In einem Satz', box('summary', start?.summary, 200)),
    h('div', { class: 'pair' }, field('Stand', select('status', STATUS, p?.status ?? 'building')), field('Version', box('version', p?.version, 40))),
    field('Bild', h('input', { type: 'file', name: 'cover', accept: 'image/*' }), p?.cover && 'Ein neues Bild ersetzt das jetzige.'),
    field('Worum es geht', area('description', start?.description, 10000)), field('Wer daran arbeitet', box('people', start?.people, 200)),
    repo.fields,
    field('Adresse', box('url', p?.url, 500, { inputmode: 'url', placeholder: 'https://nas.….ts.net oder 192.168.1.5:3000' }), 'Leer lassen, wenn es noch nicht läuft.'),
    h('details', {}, h('summary', {}, 'Mehr Einstellungen'), h('div', { class: 'form' },
      field('Compose-Stack', box('stack', e.stack, 80, { placeholder: 'sport-app', list: 'stacks' }), 'Name des Stacks auf dem NAS. Seine Container erscheinen dann auf der Projektseite.'),
      h('datalist', { id: 'stacks' }, (S.stackNames ?? []).map(n => h('option', { value: n }))),
      field('Adresse zum Prüfen', box('checkUrl', e.checkUrl, 500, { inputmode: 'url', placeholder: 'http://127.0.0.1:8080' }), 'Falls das Dashboard die Adresse oben nicht selbst erreicht.'),
      field('APK-Datei', h('input', { type: 'file', name: 'apk', accept: '.apk,application/vnd.android.package-archive' }), e.apkFile ? 'Eine neue Datei ersetzt die jetzige.' : 'Nur nötig, wenn sie nicht als Release im GitHub-Repo liegt.'),
      field('Link zu einer APK an anderem Ort', box('apkUrl', e.apkUrl, 500, { inputmode: 'url' })),
      field('Farbe', box('color', p?.color, 7, { placeholder: '#6f1fa8', pattern: '#[0-9a-fA-F]{6}' }), 'Für den Hauptknopf und das gezeichnete Bild.'),
      field('Texte der Änderungen am Code zeigen', select('changes', { auto: 'Nur bei öffentlichen Repos', show: 'Immer', hide: 'Nie' }, e.changes ?? 'auto')))), bar,
    p && (p.cover || e.apkFile) && h('div', { class: 'buttons' },
      p.cover && h('button', { type: 'button', class: 'plain', onclick: x => act(x.target, () => send('DELETE', `projects/${id}/cover`), 'Bild entfernt.').then(ok => ok && x.target.remove()) }, 'Bild entfernen'),
      e.apkFile && h('button', { type: 'button', class: 'plain', onclick: x => act(x.target, () => send('DELETE', `projects/${id}/apk`), 'APK entfernt.').then(ok => ok && x.target.remove()) }, 'APK entfernen')),
  ], async f => {
    const { url, create } = repo.read(f), { cover: picture, apk, code: _, ...body } = f;
    body.repo = url;
    if (id) await send('PATCH', `projects/${id}`, body); else ({ id } = await send('POST', 'projects', { ...body, ideaId: idea?.id }));
    if (picture?.size) await upload(`projects/${id}/cover`, await smaller(picture));
    if (apk?.size) { bar.hidden = false; try { await upload(`projects/${id}/apk`, apk, x => { bar.value = x; }); } finally { bar.hidden = true; } }
    if (create) { // the dialog stays open and leads on to GitHub; the page behind it is already the new project
      history.pushState(null, '', lastPage = `#projekt-${id}`); render(); scrollTo(0, 0);
      return repoDialog(id);
    }
    dialog.close(); location.hash = `#projekt-${id}`; toast('Gespeichert.');
    setTimeout(load, 4000); // by then the address and GitHub have been asked
  }), remove);
}

// --- GitHub: a new repository, and who may work in it ---
// GitHub's own pages do the work, filled in beforehand. So the dashboard needs no right to change anything there.
const slug = name => name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z\d]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
const repoPath = url => /^(?:https?:\/\/(?:www\.)?github\.com\/)?([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec((url ?? '').trim())?.slice(1);
function githubOwner() { // your own name, or else the one most projects are under
  const mine = S.people.find(x => x.login === S.me.login)?.github, owners = S.projects.map(p => repoPath(p.repo)?.[0]).filter(Boolean), often = o => owners.filter(x => x === o).length;
  return mine || owners.sort((a, b) => often(b) - often(a))[0] || '';
}
// Which repository belongs to a project: none, one that is there, or a new one
function repoChoice(p, nameNow) {
  const repo = box('repo', p?.repo, 300, { inputmode: 'url', autocapitalize: 'none', spellcheck: false, placeholder: 'name/repo', list: 'repos' }), list = h('datalist', { id: 'repos' }), hint = h('small');
  const wrap = h('label', {}, 'GitHub-Repo', repo, list, hint);
  let mode = p?.repo ? 'link' : 'none', typed = !!p?.repo, many = 0;
  const suggest = () => { if (mode === 'new' && !typed) repo.value = `${githubOwner()}/${slug(nameNow())}`; };
  const draw = () => {
    wrap.hidden = mode === 'none'; repo.required = mode !== 'none';
    hint.textContent = mode === 'new' ? 'So wird es heissen. Nach dem Speichern legst du es auf GitHub an, dort ist alles ausgefüllt.' : many ? 'Tippen und aus deinen Repos wählen, oder als name/repo eingeben.' : 'Als name/repo oder als Link zum Repo.';
    mode === 'link' && many ? repo.setAttribute('list', 'repos') : repo.removeAttribute('list');
  };
  const pick = to => { if (!typed) repo.value = ''; mode = to; suggest(); draw(); };
  repo.addEventListener('input', () => { typed = !!repo.value.trim(); });
  fetch('api/repos').then(r => r.ok ? r.json() : { repos: [] }).then(({ repos }) => { // to choose from; without them one types
    const used = S.projects.filter(x => x.id !== p?.id).map(x => repoPath(x.repo)?.join('/').toLowerCase());
    const free = repos.filter(r => !used.includes(r.name.toLowerCase()));
    list.replaceChildren(...free.map(r => h('option', { value: r.name }))); many = free.length; draw();
  }).catch(() => {});
  draw();
  return {
    suggest,
    fields: h('fieldset', {}, h('legend', {}, 'Code auf GitHub'), Object.entries({ none: 'Kein Repo', link: 'Bestehendes Repo verknüpfen', new: 'Neues Repo anlegen' }).map(([k, t]) =>
      h('label', { class: 'check' }, h('input', { type: 'radio', name: 'code', value: k, checked: mode === k, onchange: () => pick(k) }), t)), wrap),
    read(f) {
      const url = mode === 'none' ? '' : f.repo.trim();
      if (url && !repoPath(url) && !(mode === 'link' && /^https?:/i.test(url))) throw new Error('GitHub-Repo: bitte als name/repo angeben, vorne der GitHub-Name.');
      return { url, create: mode === 'new' };
    },
  };
}
function repoDialog(id) {
  const p = project(id), [owner, name] = repoPath(p?.repo) ?? [];
  if (!owner) return dialog.close();
  const there = p.repoReadable, others = S.people.filter(x => x.github.toLowerCase() !== owner.toLowerCase() && x.login !== S.me.login);
  const look = async button => { if (await act(button, () => send('POST', `projects/${id}/look`)) && dialog.querySelector('.repo')) { repoDialog(id); if (button && !project(id).repoReadable) toast('Noch nicht zu sehen.'); } };
  const go = (href, text, main) => h('a', { class: `button${main ? ' go' : ''}`, href, ...outside, onclick: () => addEventListener('focus', () => { if (dialog.querySelector('.repo')) look(); }, { once: true }) }, text);
  show(there ? 'Leute ins Repo einladen' : 'Repo auf GitHub anlegen', h('div', { class: 'repo' },
    there ? h('p', {}, h('span', { class: 'status' }, icon('live'), `${owner}/${name} ist da`)) : [
      h('p', { class: 'text' }, 'Name, Beschreibung und «Private» stehen auf GitHub schon da. Dort nur noch «Create repository» drücken und hierher zurückkommen.'),
      h('div', { class: 'buttons' }, go(`https://github.com/new?${new URLSearchParams({ owner, name, description: p.summary, visibility: 'private' })}`, 'Auf GitHub anlegen', true), h('button', { onclick: e => look(e.target) }, 'Nochmals nachsehen')),
      h('p', { class: 'muted' }, S.github ? ['Schon angelegt, aber hier nicht zu sehen? Dann muss das ', h('a', { href: 'https://github.com/settings/personal-access-tokens', ...outside }, 'GitHub-Token des Dashboards'), ' dieses Repo noch lesen dürfen.'] : 'Private Repos kann das Dashboard erst lesen, wenn in der Datei .env ein GITHUB_TOKEN steht. Anlegen und einladen geht trotzdem.')],
    h('h2', {}, there ? 'Wer mitarbeiten soll' : 'Danach Leute einladen'),
    others.length ? [h('p', { class: 'text' }, 'Den GitHub-Namen kopieren, auf GitHub «Add people» drücken und einfügen. Wer eingeladen ist, bekommt eine E-Mail und muss zusagen.'),
      others.map(x => h('div', { class: 'key' }, h('b', {}, x.name), h('small', {}, x.github || 'GitHub-Name fehlt'),
        h('button', { class: 'plain', 'aria-label': x.github ? `GitHub-Namen von ${x.name} kopieren` : `GitHub-Namen von ${x.name} eintragen`, onclick: () => x.github ? copy(x.github) : githubDialog(x, () => repoDialog(id)) }, x.github ? 'Kopieren' : 'Eintragen'))),
      h('div', { class: 'buttons' }, go(`https://github.com/${owner}/${name}/settings/access`, 'Auf GitHub einladen', there))]
      : h('p', { class: 'empty' }, 'Ausser dir war noch niemand hier. Wer das Dashboard einmal geöffnet hat, erscheint in dieser Liste.')));
}
function githubDialog(person, then) {
  show(person.login === S.me.login ? 'Dein GitHub-Name' : `GitHub-Name von ${person.name}`, form('Speichern', [field('GitHub-Name', box('github', person.github, 100, { placeholder: 'anna-muster', autocapitalize: 'none', spellcheck: false }), 'So wie er auf GitHub im Profil steht. Er dient nur zum Einladen in Repos, dein Konto wird nicht verbunden. Leer lassen, um ihn zu entfernen.')],
    async f => { await send('PUT', 'person', { login: person.login, github: f.github }); toast('Gespeichert.'); if (then) then(); else dialog.close(); }));
}

// --- Frame ---
function search(input) {
  query = input.value; $('search').value = query;
  if (page()[0] !== 'projekte') { filter = 'all'; location.hash = '#projekte'; return; }
  if (input.id !== 'find') return render();
  // The field itself stays: a phone keyboard loses its place when the field it writes to is replaced
  const bar = input.parentElement, [, fresh, ...rest] = library();
  while (input.nextSibling) input.nextSibling.remove();
  bar.append(...[...fresh.children].slice(1));
  while (bar.nextSibling) bar.nextSibling.remove();
  bar.after(...rest);
}
function page() {
  const [name = '', id] = location.hash.slice(1).split('-');
  return name === 'projekt' ? ['projekt', Number(id)] : ['ideen', 'neues', 'einstellungen', 'projekte'].includes(name) ? [name] : name === 'verbindungen' ? ['einstellungen'] : ['home'];
}
const FOCUS = 'a, button, input, select, pre', SLIDES = '.rail, .shots, .tabs, pre';
let drawn = null; // the address of the page on the screen
function render() {
  if (!S) return;
  const [name, id] = page();
  document.title = name === 'projekt' && project(id) ? `${project(id).name}, ${S.title}` : S.title;
  $('title').textContent = S.title;
  $('new').hidden = !S.me;
  $('who').hidden = !S.me;
  if (S.me) { $('who').textContent = [...S.me.name][0].toUpperCase(); $('who').setAttribute('aria-label', `${S.me.name}, Einstellungen`); $('who').title = 'Einstellungen'; }
  for (const a of $('nav').children) a.dataset.page === (name === 'projekt' ? 'projekte' : name) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  // The same page again, with newer data: whoever is reading or typing must not notice
  const same = drawn === location.hash, now = document.activeElement, key = now?.dataset.key, spot = same ? [...main.querySelectorAll(FOCUS)].indexOf(now) : -1;
  const slid = same ? [...main.querySelectorAll(SLIDES)].map(e => e.scrollLeft) : [];
  drawn = location.hash;
  main.replaceChildren(...{ home, projekt: () => projectPage(id), ideen: ideasPage, neues: newsPage, projekte: library, einstellungen: settingsPage }[name]().filter(Boolean));
  main.querySelectorAll(SLIDES).forEach((e, i) => { if (slid[i]) e.scrollLeft = slid[i]; });
  if (spot >= 0) ((key && main.querySelector(`[data-key="${key}"]`)) || main.querySelectorAll(FOCUS)[spot])?.focus({ preventScroll: true });
}
$('search').addEventListener('input', e => search(e.target));
$('new').addEventListener('click', newDialog);
let lastPage = location.hash;
addEventListener('hashchange', () => {
  if (dialog.open) { history.pushState(null, '', lastPage || '#start'); leave(); return; } // "back" closes the dialog first, and asks about what was typed
  render();
  if (location.hash !== lastPage) { scrollTo(0, 0); if (document.activeElement !== $('search')) main.focus({ preventScroll: true }); }
  lastPage = location.hash;
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
setInterval(() => { if (!document.hidden) load(); }, 30_000);
load();
