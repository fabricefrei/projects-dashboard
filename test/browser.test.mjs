// Klickt sich durch jede Funktion der Seite, am Rechner und am Handy. Vorher starten: siehe compose.yaml in diesem Ordner.
// GITHUB ist die Adresse des nachgebauten GitHub; ohne sie entfallen die Tests dazu. STACK ist der Name des Compose-Stacks.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { expect } from 'playwright/test';

const BASE = (process.env.BASE ?? 'http://127.0.0.1:18090').replace(/\/$/, ''), GITHUB = process.env.GITHUB, STACK = process.env.STACK ?? 'projekte-dashboard-test';
const SIZES = { desktop: { viewport: { width: 1280, height: 850 } }, phone: { viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true } };
const ANNA = { 'Tailscale-User-Login': 'anna@example.com', 'Tailscale-User-Name': 'Anna' }, NOBODY = { 'Tailscale-User-Login': 'niemand' };
const PAGES = { Start: '#start', Projekte: '#projekte', Ideen: '#ideen', Neues: '#neues' };
const SLOW = { timeout: 45_000 }; // the page asks again after 4 seconds, and then every 30
const APK = Buffer.alloc(2_000_000, 7); APK.set([0x50, 0x4b, 3, 4]);

let browser, small, large; // two real pictures: 192 and 512 pixels wide
before(async () => {
  browser = await chromium.launch();
  [small, large] = await Promise.all([192, 512].map(async n => Buffer.from(await (await fetch(`${BASE}/icon-${n}.png`)).arrayBuffer())));
});
after(() => browser?.close());

// --- Straight to the API: to prepare, to look behind the page, and to clean up ---
async function api(method, path, body, headers = {}) {
  const res = await fetch(`${BASE}/api/${path}`, { method, headers: { 'X-Dashboard': '1', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) });
  const out = await res.json();
  assert.ok(res.ok, `${method} ${path}: ${out.error}`);
  return out;
}
const state = headers => api('GET', 'state', null, headers);
const named = async name => (await state()).projects.filter(p => p.name === name);
async function add(t, kind, body, headers) {
  const { id } = await api('POST', kind, body, headers);
  t.after(() => api('DELETE', `${kind}/${id}`).catch(() => {})); // the test may have deleted it already
  return id;
}
const cleanUp = (t, kind, field, value) => t.after(async () => { for (const x of (await state())[kind]) if (x[field].startsWith(value)) await api('DELETE', `${kind}/${x.id}`); });

// --- In the browser ---
const press = l => l.page().phone ? l.tap() : l.click();
const button = (root, name) => root.getByRole('button', { name, exact: true });
const link = (root, name) => root.getByRole('link', { name, exact: true });
const dialog = page => page.locator('#dialog'), question = page => page.locator('dialog.small'), toast = page => page.locator('#toast.on'), content = page => page.locator('main');
const section = (page, title) => page.locator('main section').filter({ has: page.getByRole('heading', { name: title, exact: true, level: 2 }) });
const vote = (page, title) => page.getByRole('button', { name: new RegExp(`Stimmen für «${title}»`) });
const fact = (root, name) => root.locator('dl > div').filter({ has: root.page().locator('dt', { hasText: new RegExp(`^${name}$`) }) }).locator('dd');
const showsPicture = (img, width) => expect.poll(() => img.evaluate(e => e.complete && e.naturalWidth)).toBe(width);
const comesBack = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // as when the page is looked at again

async function fits(page) {
  const wide = await page.evaluate(() => [document.documentElement, document.getElementById('dialog')].filter(e => e.scrollWidth > e.clientWidth).map(e => `${e.tagName} ${e.scrollWidth} > ${e.clientWidth}`));
  assert.deepEqual(wide, [], `too wide: ${page.url()}`);
}
async function go(page, path) {
  await page.goto(`${BASE}/${path}`);
  await expect(content(page).locator('.wait')).toHaveCount(0);
  await fits(page);
}
async function fill(page, fields) {
  for (const [name, value] of Object.entries(fields)) {
    const input = dialog(page).locator(`[name=${name}]`);
    if (name === 'repo' && !(value && await input.isVisible())) await dialog(page).getByRole('radio', { name: value ? 'Bestehendes Repo verknüpfen' : 'Kein Repo' }).check();
    if (name === 'repo' && !value) continue;
    if (typeof value === 'object') await input.setInputFiles({ mimeType: 'application/octet-stream', ...value });
    else if (await input.evaluate(e => e.tagName === 'SELECT')) await input.selectOption({ label: value });
    else await input.fill(value);
  }
}
const closed = async page => { await expect(dialog(page)).toBeHidden(); await expect(dialog(page)).toBeEmpty(); };
async function save(page, text = 'Speichern') { await fits(page); await press(button(dialog(page), text)); await closed(page); }
async function newOne(page, what) { await press(button(page, 'Neu')); await press(button(dialog(page), what)); }
async function answer(page, text, choice) { await expect(question(page)).toContainText(text); await press(button(question(page), choice)); await expect(question(page)).toHaveCount(0); }

// One visit in a browser of its own. Errors on the page or in the console fail the test, except those the test causes.
async function visit({ size = 'desktop', as, causes = [] }, run) {
  const context = await browser.newContext({ ...SIZES[size], locale: 'de-CH', timezoneId: 'Europe/Zurich', extraHTTPHeaders: as ?? {} });
  const page = await context.newPage(), errors = [];
  page.phone = size === 'phone';
  page.setDefaultTimeout(10_000);
  page.on('pageerror', e => errors.push(`page: ${e.message}`));
  page.on('console', m => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  try {
    await run(page);
    await fits(page);
    assert.deepEqual(errors.filter(e => !causes.some(c => c.test(e))), []);
  } finally { await context.close(); }
}
const both = (name, options, run) => { for (const size of Object.keys(SIZES)) test(`${name} (${size})`, t => visit({ size, ...options }, page => run(page, t))); };

// --- Start page ---
both('the start page shows the newest news, a few projects together and many in rows', {}, async (page, t) => {
  const id = await add(t, 'projects', { name: 'Startprojekt', status: 'building', summary: 'Ein Satz.' });
  await api('POST', `projects/${id}/updates`, { title: 'Ganz neu', body: 'Mehr dazu steht hier.' });
  await go(page, '');
  const lead = page.locator('.lead'), total = (await state()).projects.length;
  assert.ok(total <= 6, 'this test needs a stack with few projects');
  await expect(lead).toContainText('Neu bei Startprojekt, heute');
  await expect(lead).toContainText('Mehr dazu steht hier.');
  await expect(section(page, 'Projekte').locator('.tile')).toHaveCount(total);
  await expect(section(page, 'Projekte').locator('.tile').filter({ hasText: 'Startprojekt' })).toContainText('Im Bau');
  await press(link(page, `Alle ${total}`));
  await expect(page.locator('.card')).toHaveCount(total);
  await page.goBack();
  await press(link(lead, 'Mehr dazu'));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Startprojekt');

  for (const [i, status] of ['building', 'live', 'idea', 'paused', 'idea', 'live'].entries()) await add(t, 'projects', { name: `Reihe ${i}`, status, summary: `Satz ${i}` });
  await page.reload();
  await press(link(page.locator('nav'), 'Start'));
  const { projects } = await state();
  await expect(section(page, 'Daran wird gearbeitet').locator('.tile').filter({ hasText: 'Startprojekt' })).toContainText('Neu: Ganz neu');
  await expect(section(page, 'Pausiert').locator('.tile')).toContainText('Reihe 3');
  for (const [row, status, chip] of [['Daran wird gearbeitet', 'building', 'Im Bau'], ['Läuft und lässt sich benutzen', 'live', 'Läuft'], ['Geplant', 'idea', 'Ideen']]) {
    const n = projects.filter(p => p.status === status).length;
    await press(link(section(page, row), `Alle ${n}`));
    await expect(button(page, `${chip} ${n}`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.card')).toHaveCount(n);
    await page.goBack();
  }
  await press(link(section(page, 'Geplant'), 'Reihe 4'));
  await expect(section(page, 'Auch geplant').locator('.tile')).toHaveCount(1);
});

// --- Projects ---
both('a project is added, changed in every field and deleted', {}, async (page, t) => {
  cleanUp(t, 'projects', 'name', 'Klickprojekt');
  await go(page, '');
  await newOne(page, 'Projekt');
  await fill(page, { name: 'Klickprojekt', summary: 'In einem Satz.', status: 'Läuft', version: '1.0', url: 'web:8090', people: 'Mia und Anna', description: 'Lang und breit.\nSiehe https://example.com/mehr.', repo: 'test/gibtesnicht' });
  await press(dialog(page).getByText('Mehr Einstellungen'));
  await fill(page, { color: '#6F1FA8', changes: 'Nie', apkUrl: 'https://example.com/eins.apk' });
  await save(page);
  await expect(toast(page)).toHaveText('Gespeichert.');
  const lead = page.locator('.lead'), facts = section(page, 'Übersicht'), [{ id }] = await named('Klickprojekt');
  assert.equal(new URL(page.url()).hash, `#projekt-${id}`);
  await expect(page).toHaveTitle('Klickprojekt, Projekte');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Klickprojekt');
  await expect(lead).toContainText('In einem Satz.');
  await expect(link(lead, 'Öffnen')).toHaveAttribute('href', 'http://web:8090');
  await expect(link(lead, 'Öffnen')).toHaveCSS('background-color', 'rgb(111, 31, 168)');
  await expect(link(lead, 'Öffnen')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(link(lead, 'APK laden')).toHaveAttribute('href', 'https://example.com/eins.apk');
  for (const [name, value] of [['Version', '1.0'], ['Adresse', 'web:8090'], ['APK', 'vorhanden'], ['Daran arbeitet', 'Mia und Anna']]) await expect(fact(facts, name)).toHaveText(value);
  await expect(link(section(page, 'Worum es geht'), 'https://example.com/mehr')).toHaveAttribute('href', 'https://example.com/mehr');
  await expect(lead.locator('.status')).toHaveText('Online', SLOW); // the light, asked by the server

  await press(button(page, 'Bearbeiten'));
  for (const [name, value] of Object.entries({ name: 'Klickprojekt', summary: 'In einem Satz.', status: 'live', version: '1.0', url: 'http://web:8090', repo: 'https://github.com/test/gibtesnicht', people: 'Mia und Anna', color: '#6f1fa8', changes: 'hide', apkUrl: 'https://example.com/eins.apk' }))
    await expect(dialog(page).locator(`[name=${name}]`)).toHaveValue(value);
  await press(dialog(page).getByText('Mehr Einstellungen'));
  await fill(page, { name: 'Klickprojekt zwei', summary: 'Anders.', version: '2.0', people: '', repo: '', description: '', checkUrl: 'web:9', color: '', changes: 'Immer', apkUrl: '' });
  await save(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Klickprojekt zwei');
  await expect(lead.locator('.status')).toHaveText('Offline', SLOW); // the address to check counts, not the one shown
  await expect(link(lead, 'APK laden')).toHaveCount(0);
  for (const name of ['APK', 'Code', 'Daran arbeitet']) await expect(fact(facts, name)).toHaveCount(0);
  await expect(section(page, 'Worum es geht')).toHaveCount(0);
  const [p] = await named('Klickprojekt zwei');
  assert.deepEqual([p.id, p.color, p.repo, p.version, p.edit], [id, '', '', '2.0', { checkUrl: 'http://web:9', changes: 'show', apkUrl: '', apkFile: false, stack: '' }]);

  await press(button(page, 'Bearbeiten'));
  await fill(page, { status: 'Pausiert' });
  await save(page);
  await expect(lead.locator('.status')).toHaveText('Pausiert');
  await press(button(page, 'Bearbeiten'));
  await press(button(dialog(page), 'Projekt löschen'));
  await answer(page, '«Klickprojekt zwei» mit Neuigkeiten, Bild und APK löschen?', 'Abbrechen');
  await expect(dialog(page)).toBeVisible();
  await press(button(dialog(page), 'Projekt löschen'));
  await answer(page, '«Klickprojekt zwei»', 'Löschen');
  await expect(page).toHaveURL(/#projekte$/);
  assert.deepEqual(await named('Klickprojekt zwei'), []);
  await go(page, `#projekt-${id}`).catch(() => {});
  await expect(content(page)).toContainText('Dieses Projekt gibt es nicht (mehr)');
  await go(page, '#neues');
  for (const text of ['Neues Projekt: Klickprojekt', 'Klickprojekt zwei: Pausiert', 'Klickprojekt zwei wurde entfernt']) await expect(content(page).locator('.entry').filter({ hasText: text }).first()).toBeVisible();
});

both('what the server refuses is said in the dialog, and nothing typed is lost', { causes: [/status of 400/] }, async (page, t) => {
  cleanUp(t, 'projects', 'name', 'Falsch');
  await go(page, '');
  await newOne(page, 'Projekt');
  await press(button(dialog(page), 'Speichern')); // no name: the browser holds it back
  await expect(dialog(page).locator('[name=name]')).toBeFocused();
  const error = dialog(page).getByRole('alert');
  for (const [url, message] of [['ftp://nas', 'Adresse: muss mit http:// oder https:// beginnen.'], ['http://nas nebenan', 'Adresse: keine gültige Adresse.'], ['https://ich:geheim@nas', 'Adresse: bitte ohne Passwort in der Adresse.']]) {
    await fill(page, { name: 'Falsch', url });
    await press(button(dialog(page), 'Speichern'));
    await expect(error).toHaveText(message);
  }
  await press(dialog(page).getByText('Mehr Einstellungen'));
  await fill(page, { url: '', color: 'violett' });
  await press(button(dialog(page), 'Speichern'));
  assert.equal(await dialog(page).locator('[name=color]').evaluate(e => e.validity.patternMismatch), true);
  await dialog(page).locator('[name=color]').evaluate(e => e.removeAttribute('pattern')); // what if the browser lets it through
  await press(button(dialog(page), 'Speichern'));
  await expect(error).toHaveText('Farbe: bitte so angeben: #6f1fa8.');
  await expect(dialog(page).locator('[name=name]')).toHaveValue('Falsch');
  assert.deepEqual(await named('Falsch'), []);
  await fill(page, { color: '#00aa00' });
  await save(page);
  assert.equal((await named('Falsch'))[0].color, '#00aa00');
});

test('a wrong colour in the folded settings does not make «Speichern» do nothing', async t => {
  cleanUp(t, 'projects', 'name', 'Zugeklappt');
  await visit({ causes: [/status of 400/] }, async page => {
    await go(page, '');
    await newOne(page, 'Projekt');
    const settings = dialog(page).getByText('Mehr Einstellungen');
    await press(settings);
    await fill(page, { name: 'Zugeklappt', color: 'violett' });
    await press(settings);
    await press(button(dialog(page), 'Speichern'));
    // Either the field is shown again or a message says what is wrong
    await expect(dialog(page).locator('[name=color]:visible, .error:not(:empty)').first()).toBeVisible();
  });
});

both('a picture is uploaded, replaced and removed', {}, async (page, t) => {
  const id = await add(t, 'projects', { name: 'Bildprojekt' });
  await go(page, `#projekt-${id}`);
  const picture = page.locator('.lead img.cover');
  await expect(page.locator('.lead svg.cover')).toBeVisible();
  await press(button(page, 'Bearbeiten'));
  await fill(page, { cover: { name: 'text.png', buffer: Buffer.from('kein Bild') } });
  await press(button(dialog(page), 'Speichern'));
  await expect(dialog(page).getByRole('alert')).toHaveText('Dieses Bild lässt sich nicht lesen. Bitte JPEG, PNG oder WebP nehmen.');
  await fill(page, { cover: { name: 'klein.png', buffer: small } });
  await save(page);
  await showsPicture(picture, 192);
  await press(button(page, 'Bearbeiten'));
  await fill(page, { cover: { name: 'gross.png', buffer: large } });
  await save(page);
  await showsPicture(picture, 512);
  await press(button(page, 'Bearbeiten'));
  await press(button(dialog(page), 'Bild entfernen'));
  await expect(toast(page)).toHaveText('Bild entfernt.');
  await expect(button(dialog(page), 'Bild entfernen')).toHaveCount(0);
  await press(button(dialog(page), 'Abbrechen'));
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('.lead svg.cover')).toBeVisible();
});

both('an APK is uploaded, comes back unchanged and is removed; a second try adds no second project', { causes: [/status of 415/] }, async (page, t) => {
  cleanUp(t, 'projects', 'name', 'APK Projekt');
  await go(page, '');
  await newOne(page, 'Projekt');
  await fill(page, { name: 'APK Projekt', version: '1.2', apk: { name: 'falsch.apk', buffer: Buffer.from('das ist kein Archiv') } });
  await press(button(dialog(page), 'Speichern'));
  await expect(dialog(page).getByRole('alert')).toHaveText('Das ist keine APK-Datei.');
  await fill(page, { apk: { name: 'app.apk', buffer: APK } });
  await save(page);
  assert.equal((await named('APK Projekt')).length, 1);
  await expect(fact(section(page, 'Übersicht'), 'APK')).toContainText('1.9 MB, vom');
  const [download] = await Promise.all([page.waitForEvent('download'), press(link(page, 'APK laden'))]);
  assert.equal(download.suggestedFilename(), 'APK-Projekt-1.2.apk');
  assert.ok((await readFile(await download.path())).equals(APK));
  await press(button(page, 'Bearbeiten'));
  await press(button(dialog(page), 'APK entfernen'));
  await expect(toast(page)).toHaveText('APK entfernt.');
  await press(button(dialog(page), 'Schliessen'));
  await expect(link(page, 'APK laden')).toHaveCount(0);
  await go(page, '#neues');
  await expect(content(page)).toContainText('Neue APK für APK Projekt, Version 1.2');
});

// --- Containers ---
both('the containers of a stack are shown, each with its details; an unknown stack gets a hint', {}, async (page, t) => {
  const id = await add(t, 'projects', { name: 'Stackprojekt', status: 'live' });
  await go(page, `#projekt-${id}`);
  await press(button(page, 'Bearbeiten'));
  await press(dialog(page).getByText('Mehr Einstellungen'));
  await fill(page, { stack: 'gibt-es-nicht' });
  await save(page);
  const box = section(page, 'Container');
  await expect(box).toContainText('Auf dem NAS gibt es gerade keinen Stack «gibt-es-nicht».', SLOW);
  await press(button(page, 'Bearbeiten'));
  await expect(page.locator(`#stacks option[value="${STACK}"]`)).toHaveCount(1);
  await press(dialog(page).getByText('Mehr Einstellungen'));
  await fill(page, { stack: STACK });
  await save(page);
  const rows = box.locator('.container'), n = (await state()).stacks.find(s => s.projectId === id).containers.length;
  await expect(rows).toHaveCount(n);
  await expect(box.locator('header')).toContainText(`alle ${n} laufen`);
  await press(rows.filter({ hasText: 'web' }));
  await expect(dialog(page).getByRole('heading')).toHaveText('web');
  for (const [name, value] of [['Stand', /^läuft seit /], ['Projekt', 'Stackprojekt'], ['Compose-Stack', STACK], ['Image', /web/], ['Port', /:\d+$/], ['Neustarts', '0']]) await expect(fact(dialog(page), name)).toHaveText(value);
  await fits(page);
  await press(button(dialog(page), 'Schliessen'));
  await expect(dialog(page)).toBeHidden();
});

both('a container that has stopped is seen on the project, the start page and under Neues', {}, async (page, t) => {
  const id = await add(t, 'projects', { name: 'Steht still', status: 'live', stack: STACK });
  await page.route('**/api/state', async route => { // one container of the real answer is made to stand
    const res = await route.fetch(), s = await res.json(), c = s.stacks.find(x => x.projectId === id).containers.find(x => x.name === 'web');
    Object.assign(c, { state: 'exited', since: Date.now() });
    s.events.unshift({ id: 'x', at: c.since, who: '', via: '', kind: 'container_down', projectId: id, ideaId: null, title: 'Steht still', detail: 'web' });
    await route.fulfill({ response: res, json: s });
  });
  await go(page, '');
  await expect(page.locator('.tile').filter({ hasText: 'Steht still' })).toContainText('1 Container steht');
  await go(page, `#projekt-${id}`);
  await expect(page.locator('.lead .status')).toHaveText('1 Container steht');
  await expect(section(page, 'Container').locator('header')).toContainText(/\d von \d laufen/);
  await expect(section(page, 'Container').locator('.container').filter({ hasText: 'web' })).toContainText('steht seit');
  await go(page, '#neues');
  await expect(content(page)).toContainText('Steht still: Container «web» steht');
});

// --- News ---
both('news is written from the project and from «Neu», shown everywhere and deleted', {}, async (page, t) => {
  const id = await add(t, 'projects', { name: 'Newsprojekt' });
  await go(page, `#projekt-${id}`);
  const news = section(page, 'Neues');
  await expect(news).toContainText('Noch keine Neuigkeiten.');
  await press(button(news, 'Neuigkeit schreiben'));
  await expect(dialog(page).locator('[name=projectId]')).toHaveValue(String(id));
  await fill(page, { title: 'Erste Nachricht', body: 'Siehe https://example.com/eins.' });
  await save(page, 'Veröffentlichen');
  await expect(toast(page)).toHaveText('Veröffentlicht.');
  await expect(link(news, 'https://example.com/eins')).toBeVisible();
  await go(page, '');
  await newOne(page, 'Neuigkeit zu einem Projekt');
  await fill(page, { projectId: 'Newsprojekt', title: 'Zweite Nachricht' });
  await save(page, 'Veröffentlichen');
  await expect(page.locator('.lead')).toContainText('Zweite Nachricht');
  await go(page, '#neues');
  await expect(content(page).locator('.entry').filter({ hasText: 'Newsprojekt: Erste Nachricht' })).toContainText('Siehe https://example.com/eins. Von Mia.');
  await press(link(page, 'Newsprojekt: Zweite Nachricht'));
  await expect(news.locator('.entry h3')).toHaveText(['Zweite Nachricht', 'Erste Nachricht']);
  await press(button(news, 'Neuigkeit «Zweite Nachricht» löschen'));
  await answer(page, 'Neuigkeit «Zweite Nachricht» löschen?', 'Abbrechen');
  await expect(news.locator('.entry')).toHaveCount(2);
  await press(button(news, 'Neuigkeit «Zweite Nachricht» löschen'));
  await answer(page, 'Neuigkeit «Zweite Nachricht» löschen?', 'Löschen');
  await expect(news.locator('.entry h3')).toHaveText(['Erste Nachricht']);
});

// --- Ideas ---
both('an idea is added, voted on, changed, taken, given back, solved, reopened and deleted', {}, async (page, t) => {
  cleanUp(t, 'ideas', 'title', 'Klickidee');
  const id = await add(t, 'projects', { name: 'Ideenprojekt' });
  const tab = name => press(content(page).getByRole('button', { name: new RegExp(`^${name} \\d+$`) }));
  const idea = page.locator('.idea').filter({ hasText: 'Klickidee' }), inDialog = async name => { await press(button(page, 'Klickidee zwei')); await fits(page); await press(button(dialog(page), name)); };
  await go(page, `#projekt-${id}`);
  await press(button(page, 'Idee aufschreiben'));
  await expect(dialog(page).locator('[name=projectId]')).toHaveValue(String(id));
  await fill(page, { title: 'Klickidee', body: 'Wäre schön.' });
  await save(page, 'Senden');
  await expect(toast(page)).toHaveText('Danke, deine Idee ist da.');
  await expect(section(page, 'Ideen').locator('.idea')).toContainText('Klickidee');

  await go(page, '#ideen');
  await expect(idea).toContainText('Ideenprojekt, Offen, von Mia');
  await expect(vote(page, 'Klickidee')).toHaveAttribute('aria-pressed', 'true'); // who has an idea wants it
  await press(vote(page, 'Klickidee'));
  await expect(vote(page, 'Klickidee')).toHaveText('0');
  await press(vote(page, 'Klickidee'));
  await expect(vote(page, 'Klickidee')).toHaveText('1');
  await press(button(page, 'Klickidee'));
  await expect(dialog(page)).toContainText('Wäre schön.');
  await press(button(dialog(page), 'Bearbeiten'));
  await expect(dialog(page).locator('[name=body]')).toHaveValue('Wäre schön.');
  await fill(page, { title: 'Klickidee zwei', body: 'Noch schöner.', projectId: 'Keinem Projekt' });
  await save(page);
  await expect(button(page, 'Klickidee zwei')).toBeVisible();
  await expect(idea).not.toContainText('Ideenprojekt');

  await press(button(idea, 'Übernehme ich'));
  await expect(toast(page)).toHaveText('Du arbeitest jetzt daran.');
  await expect(idea).toHaveCount(0);
  await tab('In Arbeit');
  await expect(idea).toContainText('In Arbeit, Mia');
  await inDialog('Abgeben');
  await expect(toast(page)).toHaveText('Wieder frei für andere.');
  await expect(idea).toHaveCount(0);
  await tab('Gefragt');
  await inDialog('Übernehme ich');
  await tab('In Arbeit');
  await press(button(idea, 'Gelöst'));
  await expect(toast(page)).toHaveText('Gelöst.');
  await tab('Gelöst');
  await inDialog('Wieder öffnen');
  await expect(toast(page)).toHaveText('Wieder offen.');
  await tab('In Arbeit'); // somebody still works on it
  await inDialog('Gelöst');
  await tab('Gelöst');
  await inDialog('Löschen');
  await answer(page, 'Idee «Klickidee zwei» löschen?', 'Abbrechen');
  await press(button(dialog(page), 'Löschen'));
  await answer(page, 'Idee «Klickidee zwei» löschen?', 'Löschen');
  await expect(dialog(page)).toBeHidden();
  await expect(idea).toHaveCount(0);
  assert.equal((await state()).ideas.some(i => i.title.startsWith('Klickidee')), false);
});

both('a project is started from an idea, which then belongs to it', {}, async (page, t) => {
  cleanUp(t, 'projects', 'name', 'Aus Idee'); cleanUp(t, 'ideas', 'title', 'Aus Idee');
  const id = await add(t, 'ideas', { title: 'Aus Idee geboren', body: 'Ein Plan für den Garten.' });
  await api('POST', `ideas/${id}/take`, { on: true }, ANNA);
  await go(page, '');
  await press(button(page, 'Aus Idee geboren'));
  await fits(page);
  await press(button(dialog(page), 'Projekt daraus machen'));
  for (const [name, value] of Object.entries({ name: 'Aus Idee geboren', description: 'Ein Plan für den Garten.', people: 'Anna', status: 'building' })) await expect(dialog(page).locator(`[name=${name}]`)).toHaveValue(value);
  await press(button(dialog(page), 'Schliessen')); // nothing was typed, so nothing is asked, and nothing has happened
  await expect(dialog(page)).toBeHidden();
  assert.equal((await named('Aus Idee geboren')).length, 0);

  await press(button(page, 'Aus Idee geboren'));
  await press(button(dialog(page), 'Projekt daraus machen'));
  await fill(page, { name: 'Aus Idee: Garten', summary: 'Zeigt, was wann gesät wird.' });
  await save(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Aus Idee: Garten');
  await expect(content(page)).toContainText('Ein Plan für den Garten.');
  await expect(section(page, 'Ideen').locator('.idea')).toContainText('Aus Idee geboren');
  const idea = (await state()).ideas.find(i => i.id === id);
  assert.deepEqual([idea.votes, idea.taker, idea.status], [1, 'Anna', 'progress']);
  await press(button(page, 'Aus Idee geboren'));
  await expect(button(dialog(page), 'Bearbeiten')).toBeVisible();
  await expect(button(dialog(page), 'Projekt daraus machen')).toHaveCount(0); // it has one now
});

test('a long idea is cut at a word for the name and kept whole; who may not add projects gets no button', async t => {
  const long = `Eine Idee mit sehr langem Titel ${'der immer weitergeht '.repeat(4)}`.trim();
  await add(t, 'ideas', { title: long });
  await visit({}, async page => {
    await go(page, '#ideen');
    await press(button(page, long));
    await press(button(dialog(page), 'Projekt daraus machen'));
    const name = await dialog(page).locator('[name=name]').inputValue();
    assert.ok(name.length <= 80 && long.startsWith(`${name} `), name);
    await expect(dialog(page).locator('[name=summary]')).toHaveValue(long);
  });
  await visit({ as: ANNA }, async page => {
    await go(page, '#ideen');
    await press(button(page, long));
    await expect(button(dialog(page), 'Übernehme ich')).toBeVisible();
    await expect(button(dialog(page), 'Projekt daraus machen')).toHaveCount(0);
  });
});

test('ideas on the start page are the most wanted, and one that somebody else took meanwhile is refused with the reason', async t => {
  const id = await add(t, 'ideas', { title: 'Begehrt' });
  await visit({ causes: [/status of 409/] }, async page => {
    await go(page, '');
    await expect(section(page, 'Gefragte Ideen')).toContainText('Begehrt');
    await press(link(section(page, 'Gefragte Ideen'), 'Alle ansehen'));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ideen');
    await api('POST', `ideas/${id}/take`, { on: true }, ANNA);
    await press(button(page.locator('.idea').filter({ hasText: 'Begehrt' }), 'Übernehme ich'));
    await expect(toast(page)).toHaveText('Anna arbeitet schon daran.');
  });
});

// --- Finding ---
for (const [name, path] of [...Object.entries(PAGES), ['Einstellungen', '#einstellungen'], ['a project', '#projekt-']])
  test(`a word typed into the search on ${name} arrives whole and finds the project (desktop)`, async t => {
    const id = await add(t, 'projects', { name: 'Suchprojekt', people: 'Zwetschge' });
    await visit({}, async page => {
      await go(page, path.endsWith('-') ? path + id : path);
      await press(page.locator('#search'));
      await page.keyboard.type('zwetschge', { delay: 30 });
      await expect(page.locator('#search')).toHaveValue('zwetschge');
      await expect(page.locator('.card h3')).toHaveText(['Suchprojekt']);
    });
  });

both('projects are searched, filtered, sorted and shown as pictures or a list', {}, async (page, t) => {
  for (const [name, status] of [['Suche Ärger', 'live'], ['Suche Zebra', 'paused'], ['Suche Affe', 'live']]) await add(t, 'projects', { name, status, summary: 'Fundstück' });
  await go(page, '#projekte');
  const field = page.locator(page.phone ? '#find' : '#search'), cards = page.locator('.card h3'), rows = page.locator('.row h3');
  await press(field);
  await page.keyboard.type('fundstück', { delay: 30 });
  await expect(field).toHaveValue('fundstück');
  await expect(field).toBeFocused();
  await expect(cards).toHaveText(['Suche Affe', 'Suche Zebra', 'Suche Ärger']); // the last one touched first
  await page.locator('#sort').selectOption('Name');
  await expect(cards).toHaveText(['Suche Affe', 'Suche Ärger', 'Suche Zebra']);
  await press(button(page, 'Läuft 2'));
  await expect(cards).toHaveText(['Suche Affe', 'Suche Ärger']);
  await press(button(page, 'Liste'));
  await expect(rows).toHaveText(['Suche Affe', 'Suche Ärger']);
  await fits(page);
  await press(button(page, 'Bilder'));
  await press(button(page, 'Pausiert 1'));
  await expect(cards).toHaveText(['Suche Zebra']);
  await press(button(page, 'Alle 3'));
  await field.fill('gibt es sicher nicht');
  await expect(content(page)).toContainText('Kein Projekt passt dazu.');
  await field.fill('');
  await expect(cards).toHaveCount((await state()).projects.length);
  await press(link(page, 'Suche Zebra'));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Suche Zebra');
});

test('on the phone a search word can be corrected in the middle', () => visit({ size: 'phone' }, async page => {
  await go(page, '#projekte');
  await press(page.locator('#find'));
  await page.keyboard.type('Spt');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('or', { delay: 30 });
  await expect(page.locator('#find')).toHaveValue('Sport');
}));

// --- Keys ---
both('a key is made, works for Claude and other apps, and is refused once deleted', {}, async (page, t) => {
  cleanUp(t, 'keys', 'name', 'Testapp');
  const id = await add(t, 'projects', { name: 'Schlüsselprojekt' });
  await go(page, '');
  await press(link(page, 'Mia, Einstellungen'));
  await expect(section(page, 'Du')).toContainText('mia@example.com, darf Projekte ändern');
  await press(button(page, 'App verbinden'));
  await fill(page, { name: 'Testapp' });
  await press(button(dialog(page), 'Weiter'));
  await expect(dialog(page).getByRole('heading', { level: 1 })).toHaveText('Testapp verbinden');
  await expect(dialog(page)).toContainText(`${BASE}/mcp`);
  await press(dialog(page).getByText('Eine andere App'));
  const note = dialog(page).locator('.code').filter({ hasText: /^pd_/ }), key = await note.locator('code').innerText(), row = page.locator('.key').filter({ hasText: 'Testapp' });
  assert.match(key, /^pd_[\w-]{40,}$/);
  await expect(dialog(page)).toContainText(`Authorization: Bearer ${key}`);
  await fits(page);
  await press(button(note, 'Kopieren'));
  await expect(toast(page)).toHaveText(/^(Kopiert|Kopieren geht hier nicht)/); // the clipboard needs https or localhost
  await press(button(dialog(page), 'Fertig'));
  await expect(row).toContainText('erstellt heute, noch nie benutzt');

  const call = (path, body, method = 'POST') => fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: body && JSON.stringify(body) });
  const mcp = params => call('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params });
  assert.equal((await (await mcp({ name: 'post_update', arguments: { project: 'Schlüsselprojekt', title: 'Von Claude' } })).json()).result.isError, undefined);
  assert.equal((await call(`/api/projects/${id}`, { version: '3.0' }, 'PATCH')).status, 200);
  await press(link(page.locator('nav'), 'Neues'));
  await comesBack(page);
  await expect(content(page).locator('.entry').filter({ hasText: 'Schlüsselprojekt: Von Claude' })).toContainText('Mia über Testapp');
  await page.goBack();
  await expect(content(page)).not.toContainText(key); // shown only once
  await expect(row).toContainText('zuletzt benutzt heute');
  await press(button(row, 'Testapp trennen'));
  await answer(page, '«Testapp» trennen?', 'Abbrechen');
  await press(button(row, 'Testapp trennen'));
  await answer(page, '«Testapp» trennen?', 'Trennen');
  await expect(row).toHaveCount(0);
  assert.equal((await mcp({ name: 'list_projects' })).status, 401);
  assert.equal((await call('/api/state', null, 'GET')).status, 401);
});

// --- Dialogs ---
both('typed text is not thrown away without asking', {}, async page => {
  await go(page, '#ideen');
  const title = dialog(page).locator('[name=title]'), open = () => press(button(page, 'Idee aufschreiben'));
  await open();
  await page.keyboard.press('Escape'); // nothing typed, nothing asked
  await expect(dialog(page)).toBeHidden();
  await open();
  await title.fill('Fast verloren');
  for (const leave of [() => page.keyboard.press('Escape'), () => press(button(dialog(page), 'Abbrechen')), () => press(button(dialog(page), 'Schliessen'))]) {
    await leave();
    await answer(page, 'Deine Eingaben sind noch nicht gespeichert.', 'Abbrechen');
    await expect(title).toHaveValue('Fast verloren');
  }
  await page.keyboard.press('Escape');
  await expect(question(page)).toBeVisible();
  await page.keyboard.press('Escape'); // closes only the question
  await expect(question(page)).toHaveCount(0);
  await expect(title).toHaveValue('Fast verloren');
  await page.keyboard.press('Escape');
  await answer(page, 'Deine Eingaben sind noch nicht gespeichert.', 'Verwerfen');
  await expect(dialog(page)).toBeHidden();
  await open();
  await expect(title).toHaveValue('');
});

test('closing the file picker without a choice does not ask about unsaved input', () => visit({}, async page => {
  await go(page, '');
  await newOne(page, 'Projekt');
  await fill(page, { name: 'Bleibt offen' });
  await dialog(page).locator('[name=cover]').evaluate(e => e.dispatchEvent(new Event('cancel', { bubbles: true }))); // what browsers send then
  await page.waitForTimeout(300);
  await expect(question(page)).toHaveCount(0);
  await expect(dialog(page).locator('[name=name]')).toHaveValue('Bleibt offen');
}));

test('a change refused inside a dialog says so above the dialog, not behind it', t => visit({ size: 'phone', causes: [/status of 500/] }, async page => {
  const id = await add(t, 'projects', { name: 'Bleibt stehen' }), message = 'Auf dem Server ist etwas schiefgegangen.';
  await go(page, `#projekt-${id}`);
  await page.route(`**/api/projects/${id}`, route => route.fulfill({ status: 500, json: { error: message } }));
  await press(button(page, 'Bearbeiten'));
  await press(button(dialog(page), 'Projekt löschen'));
  await answer(page, '«Bleibt stehen»', 'Löschen');
  await expect(dialog(page)).toBeVisible();
  // An open dialog covers the whole page; only what is in it or in the top layer like it can be read
  await expect(page.locator('dialog[open], :popover-open').filter({ hasText: message })).toHaveCount(1);
}));

// --- Who may do what ---
both('a guest sees everything, has ideas and votes, but changes no projects', { as: ANNA }, async (page, t) => {
  cleanUp(t, 'ideas', 'title', 'Annas Idee');
  const id = await add(t, 'projects', { name: 'Fremdes Projekt', stack: 'gibt-es-nicht' }), other = await add(t, 'ideas', { title: 'Mias Idee', projectId: id });
  await api('POST', `projects/${id}/updates`, { title: 'Für alle' });
  await go(page, `#projekt-${id}`);
  await expect(content(page)).toContainText('Für alle');
  for (const name of ['Bearbeiten', 'Neuigkeit schreiben', 'Neuigkeit «Für alle» löschen']) await expect(button(page, name)).toHaveCount(0);
  await expect(section(page, 'Container')).toHaveCount(0); // the hint is for those who can correct it
  await press(vote(page, 'Mias Idee'));
  await expect(vote(page, 'Mias Idee')).toHaveText('2');
  await press(button(page, 'Mias Idee'));
  await expect(dialog(page).locator('section button')).toHaveText(['Übernehme ich']);
  await press(button(dialog(page), 'Übernehme ich'));
  await expect(dialog(page)).toBeHidden();
  await press(button(page, 'Mias Idee'));
  await expect(dialog(page).locator('section button')).toHaveText(['Gelöst', 'Abgeben']);
  await press(button(dialog(page), 'Abgeben'));
  await expect.poll(async () => (await state()).ideas.find(i => i.id === other).status).toBe('open');
  await expect(dialog(page)).toBeHidden();

  await press(button(page, 'Neu')); // straight to the idea
  await expect(dialog(page).getByRole('heading')).toHaveText('Neue Idee');
  await fill(page, { title: 'Annas Idee' });
  await save(page, 'Senden');
  await go(page, '#ideen');
  await press(button(page, 'Annas Idee'));
  await expect(dialog(page).locator('section button')).toHaveText(['Übernehme ich', 'Gelöst', 'Bearbeiten', 'Löschen']);
  await press(button(dialog(page), 'Löschen'));
  await answer(page, 'Idee «Annas Idee» löschen?', 'Löschen');
  await expect(button(page, 'Annas Idee')).toHaveCount(0);
  await press(link(page, 'Anna, Einstellungen'));
  await expect(content(page)).toContainText('darf Ideen erfassen und abstimmen');
});

both('a visitor without a name can look around only, and is told why', { as: NOBODY }, async (page, t) => {
  const id = await add(t, 'projects', { name: 'Zum Ansehen' });
  await add(t, 'ideas', { title: 'Nur lesen', body: 'Mehr davon.', projectId: id });
  for (const path of ['', '#ideen', '#einstellungen']) { await go(page, path); await expect(page.locator('main .note')).toContainText('Tailscale hat nicht gesagt, wer du bist.'); }
  for (const path of ['', '#projekte', '#ideen', '#neues', '#einstellungen', `#projekt-${id}`]) {
    await go(page, path);
    for (const name of ['Neu', 'Bearbeiten', 'Neuigkeit schreiben', 'Idee aufschreiben', 'Übernehme ich', 'Erstellen']) await expect(button(page, name)).toHaveCount(0);
    await expect(page.locator('#who')).toBeHidden();
  }
  await expect(vote(page, 'Nur lesen')).toBeDisabled();
  await press(button(page, 'Nur lesen'));
  await expect(dialog(page)).toContainText('Mehr davon.');
  await expect(dialog(page).getByRole('button')).toHaveCount(1); // close
});

// --- Connection ---
both('without the API the page says so, keeps what it has and recovers', { causes: [/ERR_FAILED/] }, async page => {
  await page.route('**/api/**', route => route.abort());
  await page.goto(BASE);
  await expect(content(page)).toHaveText('Das Dashboard antwortet nicht. Ist Tailscale an?');
  await page.unroute('**/api/**');
  await comesBack(page);
  await expect(page.locator('.tile').first()).toBeVisible();
  await expect(toast(page)).toHaveText('Wieder verbunden.');
  await page.route('**/api/**', route => route.abort());
  await comesBack(page);
  await expect(toast(page)).toHaveText('Keine Verbindung. Du siehst den letzten Stand.');
  await expect(page.locator('.tile').first()).toBeVisible();
  await newOne(page, 'Idee');
  await fill(page, { title: 'Kommt nicht an' });
  await press(button(dialog(page), 'Senden'));
  await expect(dialog(page).getByRole('alert')).toHaveText('Keine Verbindung zum Dashboard.');
  await expect(dialog(page).locator('[name=title]')).toHaveValue('Kommt nicht an');
  await page.unroute('**/api/**');
  await press(button(dialog(page), 'Abbrechen'));
  await answer(page, 'noch nicht gespeichert', 'Verwerfen');
  await comesBack(page);
  await expect(toast(page)).toHaveText('Wieder verbunden.');
});

both('what somebody else changed appears when the page is looked at again, but never under open typing', {}, async (page, t) => {
  await go(page, '#ideen');
  await add(t, 'ideas', { title: 'Von Anna' }, ANNA);
  await expect(button(page, 'Von Anna')).toHaveCount(0);
  await comesBack(page);
  await expect(button(page, 'Von Anna')).toBeVisible();
  await press(button(page, 'Idee aufschreiben'));
  await fill(page, { title: 'Mitten im Satz' });
  await add(t, 'ideas', { title: 'Noch eine von Anna' }, ANNA);
  await Promise.all([page.waitForResponse('**/api/state'), comesBack(page)]);
  await expect(dialog(page).locator('[name=title]')).toHaveValue('Mitten im Satz');
  await press(button(dialog(page), 'Abbrechen'));
  await answer(page, 'noch nicht gespeichert', 'Verwerfen');
  await expect(button(page, 'Noch eine von Anna')).toBeVisible();
});

// --- Pages ---
both('every page survives a reload, and the back button leads back through them', {}, async (page, t) => {
  const id = await add(t, 'projects', { name: 'Zurückprojekt' });
  await go(page, '#start');
  const heading = page.getByRole('heading', { level: 1 }), nav = page.locator('nav');
  const steps = [['#start', 'Projekte'], ['#projekte', 'Alle Projekte', () => press(link(nav, 'Projekte'))], [`#projekt-${id}`, 'Zurückprojekt', () => press(link(page, 'Zurückprojekt'))],
    ['#ideen', 'Ideen', () => press(link(nav, 'Ideen'))], ['#neues', 'Neues', () => press(link(nav, 'Neues'))], ['#einstellungen', 'Einstellungen', () => press(page.locator('#who'))]];
  const isAt = async ([hash, title]) => { await expect(heading).toHaveText(title); assert.equal(new URL(page.url()).hash, hash); };
  for (const step of steps) { await step[2]?.(); await isAt(step); await page.reload(); await isAt(step); await fits(page); }
  for (const step of steps.slice(0, -1).reverse()) { await page.goBack(); await isAt(step); }
  await page.goForward();
  await isAt(steps[1]);
  await press(link(nav, 'Start'));
  await expect(nav.locator('[aria-current=page]')).toHaveText('Start');
});

both('no page gets too wide, even with the longest words', {}, async (page, t) => {
  cleanUp(t, 'keys', 'name', 'WWWW');
  const w = n => 'W'.repeat(n), id = await add(t, 'projects', { name: w(80), summary: w(200), description: `https://example.com/${w(300)}`, people: w(200), version: w(40), status: 'live', url: `http://${'w'.repeat(60)}.example.com`, stack: STACK, repo: 'test/gibtesnicht' });
  await api('POST', `projects/${id}/updates`, { title: w(100), body: w(500) });
  await add(t, 'ideas', { title: w(120), body: w(500), projectId: id });
  await api('POST', 'keys', { name: w(40) });
  const wide = [], look = what => fits(page).catch(e => wide.push(`${what}: ${e.actual}`)); // go through all of it, then say everything that is too wide
  for (const path of [...Object.values(PAGES), '#einstellungen', `#projekt-${id}`]) { await page.goto(`${BASE}/${path}`); await expect(content(page).locator('.wait')).toHaveCount(0); await look(path); }
  // Events instead of clicks: on a page that is too wide a finger would miss
  await page.getByRole('button', { name: w(120), exact: true }).dispatchEvent('click');
  await look('the idea');
  await button(dialog(page), 'Bearbeiten').dispatchEvent('click');
  await look('the form of the idea');
  await button(dialog(page), 'Abbrechen').dispatchEvent('click');
  await closed(page);
  await button(page, 'Bearbeiten').dispatchEvent('click');
  await look('the form of the project');
  await button(dialog(page), 'Abbrechen').dispatchEvent('click');
  await closed(page);
  await page.goto(`${BASE}/#projekte`);
  await button(page, 'Liste').dispatchEvent('click');
  await look('the list');
  assert.deepEqual(wide, []);
});

// --- Repositories ---
const github = { skip: !GITHUB && 'GITHUB is not set' };
const base64 = b => Buffer.from(b).toString('base64');
async function repo(name, { files = {}, ...rest }) {
  const res = await fetch(`${GITHUB}/_test/${name}`, { method: 'PUT', body: JSON.stringify({ files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, base64(v)])), apk: null, down: false, ...rest }) });
  assert.equal(res.status, 200);
}
async function addWithRepo(page, t, name, repository) {
  cleanUp(t, 'projects', 'name', name);
  await go(page, '');
  await newOne(page, 'Projekt');
  await fill(page, { name, repo: repository });
  await save(page);
  return (await named(name))[0].id;
}
if (GITHUB) both('a new repository is prepared on GitHub, found again, and people are invited', {}, async (page, t) => {
  const repo = `neuland${page.phone ? 'phone' : 'desktop'}`, setName = (login, name) => api('PUT', 'person', { login, github: name });
  await state(ANNA); await setName('mia@example.com', 'test');
  t.after(() => Promise.all([setName('mia@example.com', ''), setName('anna@example.com', ''), fetch(`${GITHUB}/_test/${repo}`, { method: 'DELETE' })]));
  cleanUp(t, 'projects', 'name', 'Neuland');
  await page.context().route('https://github.com/**', r => r.fulfill({ body: 'GitHub', contentType: 'text/html' }));
  await go(page, '#projekte');
  await newOne(page, 'Projekt');
  const box = dialog(page).locator('[name=repo]'), choose = name => dialog(page).getByRole('radio', { name }).check();
  await fill(page, { name: 'Neuland Ä' });
  await choose('Neues Repo anlegen');
  await expect(box).toHaveValue('test/neuland-ae');
  await fill(page, { name: 'Neulanddesktop' }); // follows the name until somebody writes something else
  await expect(box).toHaveValue('test/neulanddesktop');
  await choose('Kein Repo');
  await expect(box).toBeHidden();
  await choose('Neues Repo anlegen');
  await fill(page, { repo: 'ohne-namen', name: 'Neuland', summary: 'Karten & Wege' });
  await press(button(dialog(page), 'Speichern'));
  await expect(dialog(page).locator('.error')).toContainText('bitte als name/repo angeben');
  await fill(page, { repo: `test/${repo}` });
  await press(button(dialog(page), 'Speichern'));
  await expect(dialog(page).getByRole('heading', { level: 1 })).toHaveText('Repo auf GitHub anlegen');
  await fits(page);
  const make = link(dialog(page), 'Auf GitHub anlegen'), url = new URL(await make.getAttribute('href'));
  assert.equal(url.origin + url.pathname, 'https://github.com/new');
  assert.deepEqual(Object.fromEntries(url.searchParams), { owner: 'test', name: repo, description: 'Karten & Wege', visibility: 'private' });
  await press(button(dialog(page), 'Nochmals nachsehen'));
  await expect(toast(page)).toHaveText('Noch nicht zu sehen.');

  const opened = page.waitForEvent('popup');
  await press(make);
  await (await opened).close();
  assert.ok((await fetch(`${GITHUB}/_test/${repo}`, { method: 'PUT', body: JSON.stringify({ private: true }) })).ok);
  await page.evaluate(() => dispatchEvent(new Event('focus'))); // back from GitHub
  await expect(dialog(page).getByRole('heading', { level: 1 })).toHaveText('Leute ins Repo einladen');
  await expect(dialog(page)).toContainText(`test/${repo} ist da`);
  await press(button(dialog(page), 'GitHub-Namen von Anna eintragen'));
  await fill(page, { github: '@anna-m' });
  await press(button(dialog(page), 'Speichern'));
  await expect(button(dialog(page), 'GitHub-Namen von Anna kopieren')).toBeVisible();
  await expect(dialog(page)).toContainText('anna-m');
  assert.equal(await link(dialog(page), 'Auf GitHub einladen').getAttribute('href'), `https://github.com/test/${repo}/settings/access`);
  await fits(page);
  await press(button(dialog(page), 'Schliessen'));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Neuland');
  await press(button(page, 'Leute einladen'));
  await expect(dialog(page)).toContainText('Anna');
});

both('everybody sets their own name and GitHub name', { as: ANNA, causes: [/status of 400/] }, async (page, t) => {
  t.after(() => api('PUT', 'person', { name: '', github: '' }, ANNA));
  await go(page, '#verbindungen'); // the address from before still works
  const you = section(page, 'Du');
  await expect(content(page)).not.toContainText('Mia');
  await expect(section(page, 'Projekte und ihre GitHub-Repos')).toHaveCount(0);
  await press(button(you, 'Deinen Namen ändern'));
  await expect(dialog(page).locator('[name=name]')).toHaveValue('Anna');
  await fill(page, { name: 'Änni' });
  await save(page);
  await expect(you).toContainText('Änni');
  await expect(page.locator('#who')).toHaveText('Ä');
  await page.reload();
  await expect(you).toContainText('Änni');
  await press(button(you, 'Deinen Namen ändern'));
  await fill(page, { name: '' });
  await save(page);
  await expect(you).toContainText('Anna');
  await press(button(you, 'Deinen GitHub-Namen eintragen'));
  await fill(page, { github: 'anna m' });
  await press(button(dialog(page), 'Speichern'));
  await expect(dialog(page).locator('.error')).toContainText('so, wie er auf GitHub steht');
  await fill(page, { github: 'anna-m' });
  await save(page);
  await expect(you).toContainText('anna-m');
});

if (GITHUB) both('a repository is linked in the settings, chosen from those the token sees, and taken away again', {}, async (page, t) => {
  await add(t, 'projects', { name: 'Linkprojekt' });
  await go(page, '#einstellungen');
  const row = page.locator('.key').filter({ hasText: 'Linkprojekt' });
  await expect(row).toContainText('Kein Repo');
  await press(button(row, 'Repo von Linkprojekt verknüpfen'));
  await dialog(page).getByRole('radio', { name: 'Bestehendes Repo verknüpfen' }).check();
  await expect(dialog(page).locator('datalist option[value="test/privat"]')).toHaveCount(1);
  await fits(page);
  await fill(page, { repo: 'test/privat' });
  await save(page);
  await expect(row).toContainText('test/privat, privat', SLOW);
  await press(button(row, 'Repo von Linkprojekt ändern'));
  await dialog(page).getByRole('radio', { name: 'Kein Repo' }).check();
  await save(page);
  await expect(row).toContainText('Kein Repo');
});

test('the bar on top stays in the same place on short and long pages', async () => {
  const browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'Tailscale-User-Login': 'mia@example.com', 'Tailscale-User-Name': 'Mia' } })).newPage(), places = new Set();
    for (const path of ['', '#projekte', '#ideen', '#neues', '#einstellungen']) {
      await page.goto(`${BASE}/${path}`); await expect(content(page).locator('.wait')).toHaveCount(0);
      places.add(JSON.stringify([await page.locator('#title').boundingBox(), await page.locator('#new').boundingBox()]));
    }
    assert.equal(places.size, 1, [...places].join(' '));
  } finally { await browser.close(); }
});

const saveAgain = async page => { await press(button(page, 'Bearbeiten')); await save(page); }; // the server then reads GitHub at once

for (const size of Object.keys(SIZES)) {
  test(`a repository fills its project: texts, news, colour, picture and screenshots, seen large (${size})`, github, t => visit({ size }, async page => {
    const file = { status: 'live', version: '4.2', summary: 'Aus dem Repo.', description: 'Beschrieben im Repo.', people: 'Claude', color: '#006633', cover: 'docs/titel.png', screenshots: [{ file: 'docs/start.png', title: 'Startseite' }, { file: 'docs/zwei.png' }],
      news: [{ date: '2026-12-01', title: 'Erster Stand', body: 'Mit einem Satz.' }, { date: '2026-12-02', title: 'Zweiter Stand' }] };
    const files = { 'docs/titel.png': small, 'docs/start.png': large, 'docs/zwei.png': small };
    await repo('offen', { files: { ...files, 'dashboard.json': JSON.stringify(file) }, apk: base64(APK) });
    await addWithRepo(page, t, 'Repoprojekt', 'test/offen');
    const lead = page.locator('.lead'), facts = section(page, 'Übersicht');
    await expect(page.locator('.shots button')).toHaveCount(2, SLOW);
    await expect(lead).toContainText('Aus dem Repo.');
    await expect(lead.locator('.status')).toHaveText('Läuft');
    assert.equal(await lead.evaluate(e => e.style.getPropertyValue('--main')), '#006633');
    await showsPicture(lead.locator('img.cover'), 192);
    await expect(section(page, 'Worum es geht')).toContainText('Beschrieben im Repo.');
    await expect(section(page, 'Neues').locator('.entry h3')).toHaveText(['Zweiter Stand', 'Erster Stand']);
    await expect(section(page, 'Letzte Änderungen am Code')).toContainText(/Änderung \d+/);
    for (const [name, value] of [['Version', '4.2'], ['Daran arbeitet', 'Claude'], ['Code', 'GitHub'], ['Geändert', /Dezember|gestern|vor/]]) await expect(fact(facts, name)).toHaveText(value);
    await expect(link(lead, 'APK laden')).toHaveAttribute('href', /releases\/assets\/1$/);
    await fits(page);
    await press(button(page, 'Startseite gross zeigen'));
    await expect(dialog(page).getByRole('heading')).toHaveText('Startseite');
    await showsPicture(dialog(page).locator('img.full'), 512);
    await fits(page);
    await press(button(dialog(page), 'Schliessen'));
    await press(button(page, 'Bild 2 gross zeigen'));
    await expect(dialog(page).getByRole('heading')).toHaveText('Repoprojekt');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();

    // Another picture, one screenshot fewer; the news stays as it was
    await repo('offen', { files: { ...files, 'docs/titel.png': large, 'dashboard.json': JSON.stringify({ ...file, screenshots: ['docs/start.png'] }) } });
    await saveAgain(page);
    await expect(page.locator('.shots button')).toHaveCount(1, SLOW);
    await showsPicture(lead.locator('img.cover'), 512);
    await expect(link(lead, 'APK laden')).toHaveCount(0);
    await expect(section(page, 'Neues').locator('.entry')).toHaveCount(2);
  }));

  test(`a private repository keeps its commits to itself, but its APK can be loaded (${size})`, github, t => visit({ size }, async page => {
    await repo('privat', { apk: base64(APK) });
    const id = await addWithRepo(page, t, 'Privatprojekt', 'test/privat'), changes = section(page, 'Letzte Änderungen am Code');
    await expect(fact(section(page, 'Übersicht'), 'Code')).toHaveText('GitHub (privat)', SLOW);
    await expect(changes).toHaveCount(0);
    await visit({ size, as: ANNA }, async guest => {
      await go(guest, `#projekt-${id}`);
      const [download] = await Promise.all([guest.waitForEvent('download'), press(link(guest, 'APK laden'))]);
      assert.ok((await readFile(await download.path())).equals(APK));
    });
    await press(button(page, 'Bearbeiten'));
    await press(dialog(page).getByText('Mehr Einstellungen'));
    await fill(page, { changes: 'Immer' });
    await save(page);
    await expect(changes).toContainText(/Änderung \d+/);
  }));

  test(`a missing picture and a broken dashboard.json are reported under Neues (${size})`, github, t => visit({ size }, async page => {
    await repo('offen', { files: { 'dashboard.json': JSON.stringify({ cover: 'docs/fehlt.png' }) } });
    await addWithRepo(page, t, 'Lückenprojekt', 'test/offen');
    const reported = async kind => expect.poll(async () => (await state()).events.some(e => e.title === 'Lückenprojekt' && e.kind === kind), SLOW).toBe(true);
    await reported('picture_error');
    await expect(page.locator('.lead svg.cover')).toBeVisible();
    await repo('offen', { files: { 'dashboard.json': '{ kaputt' } });
    await saveAgain(page);
    await reported('file_error');
    await go(page, '#neues');
    await expect(content(page).locator('.entry').filter({ hasText: 'Lückenprojekt: Ein Bild aus dem Repo fehlt' }).first()).toContainText('docs/fehlt.png fehlt im Repo.');
    await expect(content(page).locator('.entry').filter({ hasText: 'Lückenprojekt: dashboard.json lässt sich nicht lesen' }).first()).toBeVisible();
  }));
}

test('news from a repository names GitHub in proper German', github, t => visit({}, async page => {
  await repo('offen', { files: { 'dashboard.json': JSON.stringify({ news: [{ date: new Date().toISOString(), title: 'Mit Satz', body: 'Ein Satz.' }] }) } });
  const id = await addWithRepo(page, t, 'Grammatikprojekt', 'test/offen');
  await expect.poll(async () => (await state()).updates.some(u => u.projectId === id), SLOW).toBe(true);
  await go(page, '#neues');
  await page.reload();
  const entry = content(page).locator('.entry').filter({ hasText: 'Grammatikprojekt: Mit Satz' });
  await expect(entry).toContainText('GitHub');
  await expect(entry).not.toContainText('Von über'); // «Von über GitHub.»
}));

test('of two news entries with the same date in dashboard.json, the upper one is the newer', github, t => visit({}, async page => {
  await repo('offen', { files: { 'dashboard.json': JSON.stringify({ news: [{ date: '2026-12-04', title: 'Oben' }, { date: '2026-12-04', title: 'Darunter' }] }) } });
  await addWithRepo(page, t, 'Reihenfolge', 'test/offen');
  await expect(section(page, 'Neues').locator('.entry')).toHaveCount(2, SLOW);
  await expect(section(page, 'Neues').locator('.entry h3')).toHaveText(['Oben', 'Darunter']);
}));

// --- Nothing may jump, get lost or stay unsaid ---
both('newer data arrives without moving the rows or taking the focus', {}, async (page, t) => {
  for (let i = 0; i < 8; i++) await add(t, 'projects', { name: `Ruhe ${i}`, status: 'building' });
  await page.setViewportSize({ width: 390, height: 800 });
  await go(page, '');
  const rail = page.locator('.rail').first(), left = () => rail.evaluate(e => Math.round(e.scrollLeft));
  await rail.evaluate(e => { e.scrollLeft = 480; });
  const at = await left(), name = await rail.locator('h3 a').nth(3).evaluate(a => { a.focus({ preventScroll: true }); return a.textContent; });
  assert.ok(at > 200);
  await add(t, 'ideas', { title: 'Kommt dazwischen' });
  await comesBack(page);
  await expect(content(page)).toContainText('Kommt dazwischen');
  assert.ok(Math.abs(await left() - at) < 5, `the row moved from ${at} to ${await left()}`);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), name);
});

both('going back with a half-filled form asks first and stays on the page', {}, async page => {
  await go(page, '#neues');
  await press(link(page.locator('nav'), 'Ideen'));
  await newOne(page, 'Idee');
  await fill(page, { title: 'Fast vergessen' });
  await page.goBack();
  await answer(page, 'noch nicht gespeichert', 'Abbrechen');
  await expect(dialog(page).locator('[name=title]')).toHaveValue('Fast vergessen');
  await page.goBack();
  await answer(page, 'noch nicht gespeichert', 'Verwerfen');
  await closed(page);
  assert.equal(new URL(page.url()).hash, '#ideen');
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Neues');
});

test('a project that does not answer says so on the start page, also among many', t => visit({}, async page => {
  for (let i = 0; i < 5; i++) await add(t, 'projects', { name: `Viele ${i}`, status: 'live' });
  await add(t, 'projects', { name: 'Antwortet nicht', status: 'live', url: 'web:9' });
  await go(page, '');
  await expect(page.locator('.tile').filter({ hasText: 'Antwortet nicht' })).toContainText('Offline', SLOW);
}));

// --- For everyone: contrast, names, order, checked by axe ---
const axe = await readFile(new URL(import.meta.resolve('axe-core')), 'utf8');
for (const size of Object.keys(SIZES)) for (const colorScheme of ['light', 'dark']) test(`every page and form passes the accessibility check (${size}, ${colorScheme})`, t => visit({ size }, async page => {
  await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
  const id = await add(t, 'projects', { name: 'Für alle', status: 'live', color: '#ffe14d', url: 'web:8090', stack: STACK, description: 'Mit https://example.com' });
  await api('POST', `projects/${id}/updates`, { title: 'Neu', body: 'Mehr.' });
  await add(t, 'ideas', { title: 'Für alle lesbar', projectId: id });
  const check = async where => {
    await page.evaluate(axe);
    const { violations } = await page.evaluate(() => axe.run({ runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }));
    assert.deepEqual(violations.map(v => `${where}: ${v.id} ${v.nodes[0].target}`), []);
  };
  for (const path of ['', '#projekte', `#projekt-${id}`, '#projekt-999999', '#ideen', '#neues', '#einstellungen']) { await go(page, path); await check(path); }
  await go(page, `#projekt-${id}`);
  await press(button(page, 'Bearbeiten'));
  await check('the project form');
  await press(button(dialog(page), 'Schliessen'));
  await newOne(page, 'Idee');
  await check('the idea form');
}));
