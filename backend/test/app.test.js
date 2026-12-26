import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, decodeName } from '../server.js';
import { openDb } from '../db.js';
import { collect } from '../collector.js';

const seedDir = join(import.meta.dirname, '..', '..', 'test', 'seed');
const MIA = { 'tailscale-user-login': 'Mia@example.com', 'tailscale-user-name': 'Mia' };
const ANNA = { 'tailscale-user-login': 'anna@example.com', 'tailscale-user-name': '=?utf-8?q?Anna_M=C3=BCller?=' };
const PAGE = { 'x-dashboard': '1' };
const APK = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(5000, 7)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
const until = async (what, f) => { for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 30)); } assert.fail(`never happened: ${what}`); };

let head = 'c', pictures = {}, refuse = '', dataDir, containersFile, app, base, github, seen, file, github403 = false;

// GitHub as the dashboard sees it: me/open is public, me/secret is private
before(async () => {
  seen = [];
  file = { sha: 'one', body: JSON.stringify({ status: 'live', version: '2.0', url: 'https://evil.example', news: [{ date: '2026-12-20', title: 'Aus dem Repo' }] }) };
  github = createServer((req, res) => {
    const auth = req.headers.authorization === 'Bearer gh-token', path = req.url.split('?')[0], at = '2026-12-24T10:00:00Z';
    seen.push({ path, auth });
    const send = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    const m = /^\/repos\/me\/(open|secret)(\/.*)?$/.exec(path);
    if (github403) return send(500, {});
    if (refuse && auth && path.includes(refuse)) return send(403, {});
    if (!m || (m[1] === 'secret' && !auth)) return send(404, {});
    const rest = m[2] ?? '';
    if (!rest) return send(200, { private: m[1] === 'secret', visibility: m[1] === 'secret' ? 'private' : 'public' });
    if (rest === '/commits') return send(200, [{ sha: head, html_url: 'https://github.com/x', commit: { message: `Text aus ${m[1]}\n\nmore`, author: { date: at }, committer: { date: at } } }]);
    if (rest === '/releases') return send(200, [{ draft: false, tag_name: 'v1', published_at: at, assets: [{ id: 5, name: 'app.apk', size: APK.length, updated_at: at, url: `${githubBase}/repos/me/${m[1]}/releases/assets/5`, browser_download_url: `https://github.com/me/${m[1]}/app.apk` }] }]);
    if (rest === '/releases/assets/5') return send(200, APK);
    if (rest === '/contents/dashboard.json' && m[1] === 'secret') return send(200, { type: 'file', sha: file.sha, encoding: 'base64', content: Buffer.from(file.body).toString('base64') });
    if (rest.startsWith('/contents/') && m[1] === 'secret') { const p = pictures[decodeURIComponent(rest.slice(10))]; if (p) return send(200, p); }
    send(404, {});
  });
  const githubBase = await listen(github);
  dataDir = mkdtempSync(join(tmpdir(), 'dashboard-'));
  containersFile = join(dataDir, 'containers.json');
  app = start(githubBase);
  base = await listen(app);
});
const start = api => createApp({ dataDir, seedDir, editors: 'mia@example.com', maxApkMb: 1, githubToken: 'gh-token', containersFile, online: { retryAfter: 5, timeout: 500 }, github: { api } });
after(() => { app.close(); app.closeAllConnections(); github.close(); github.closeAllConnections(); rmSync(dataDir, { recursive: true, force: true }); });

async function call(method, path, who, body, headers = PAGE) {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(base + path, { method, headers: { ...who, ...headers, ...(body && !raw ? { 'content-type': 'application/json' } : {}) }, body: raw ? body : body && JSON.stringify(body) });
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
}
const state = async who => (await call('GET', '/api/state', who)).body;
const keyFor = async (who, name) => (await call('POST', '/api/keys', who, { name })).body.key;
const bearer = key => ({ authorization: `Bearer ${key}` });

test('names from Tailscale are decoded', () => {
  assert.equal(decodeName('=?utf-8?q?J=C3=BCrg?='), 'Jürg');
  assert.equal(decodeName('=?utf-8?b?SsO8cmc=?='), 'Jürg');
  assert.equal(decodeName('Mia'), 'Mia');
});

test('the first start brings the three projects, a restart does not bring them again', async () => {
  assert.deepEqual((await state(MIA)).projects.map(p => p.name).sort(), ['Rezeptbuch', 'Sport App', 'Wetterstation']);
  const again = createApp({ dataDir, seedDir }), url = await listen(again);
  assert.equal((await (await fetch(`${url}/api/state`)).json()).projects.length, 3);
  again.close(); again.closeAllConnections();
});

test('without a Tailscale identity you can look but not write', async () => {
  const s = await state({});
  assert.equal(s.me, null);
  assert.ok(s.projects.length >= 3);
  assert.equal((await call('POST', '/api/ideas', {}, { title: 'x' })).status, 401);
});

test('a page on another site cannot act for the visitor', async () => {
  assert.equal((await call('POST', '/api/ideas', MIA, { title: 'x' }, {})).status, 403);
});

test('others add ideas and vote, but only editors change projects', async () => {
  assert.deepEqual((await state(ANNA)).me, { name: 'Anna Müller', login: 'anna@example.com', editor: false, tailscaleName: 'Anna Müller' });
  for (const [m, p, b] of [['POST', '/api/projects', { name: 'x' }], ['PATCH', '/api/projects/1', { name: 'x' }], ['DELETE', '/api/projects/1'], ['PUT', '/api/projects/1/cover', JPG],
    ['PUT', '/api/projects/1/apk', APK], ['DELETE', '/api/projects/1/cover'], ['DELETE', '/api/projects/1/apk'], ['POST', '/api/projects/1/updates', { title: 'x' }], ['DELETE', '/api/updates/1']])
    assert.equal((await call(m, p, ANNA, b)).status, 403, `${m} ${p}`);
  const { id } = (await call('POST', '/api/ideas', ANNA, { title: 'Annas Idee', projectId: 1 })).body;
  const idea = async who => (await state(who)).ideas.find(i => i.id === id);
  await call('POST', `/api/ideas/${id}/vote`, MIA, { on: true });
  await call('POST', `/api/ideas/${id}/vote`, MIA, { on: true });
  assert.equal((await idea(MIA)).votes, 2);
  await call('POST', `/api/ideas/${id}/take`, MIA, { on: true });
  assert.equal((await idea(ANNA)).taker, 'Mia');
  assert.equal((await call('POST', `/api/ideas/${id}/take`, ANNA, { on: true })).status, 409);
  await call('POST', `/api/ideas/${id}/status`, MIA, { status: 'solved' });
  assert.equal((await idea(ANNA)).status, 'solved');
  const other = (await call('POST', '/api/ideas', MIA, { title: 'Mias Idee' })).body.id;
  assert.equal((await call('DELETE', `/api/ideas/${other}`, ANNA)).status, 403);
  assert.equal((await call('PUT', `/api/ideas/${other}`, ANNA, { title: 'x' })).status, 403);
  assert.equal((await call('POST', `/api/ideas/${other}/status`, ANNA, { status: 'solved' })).status, 403);
});

test('one GitHub name per login: your own, or anybody\'s for editors, and only they see all', async () => {
  await state(MIA); await state(ANNA);
  const put = (who, body) => call('PUT', '/api/person', who, body), names = async who => (await state(who)).people.map(p => [p.login, p.github]);
  assert.equal((await put(ANNA, { github: 'https://github.com/Anna-M/' })).status, 200);
  assert.deepEqual(await names(ANNA), [['anna@example.com', 'Anna-M']]);
  assert.deepEqual((await names(MIA)).sort(), [['anna@example.com', 'Anna-M'], ['mia@example.com', '']]);
  assert.equal((await put(ANNA, { login: 'mia@example.com', github: 'x' })).status, 403);
  assert.match((await put(MIA, { github: 'anna-m' })).body.error, /schon Anna/);
  for (const github of ['a b', '-a', 'a--b', 'a/b', '<x>', 'a'.repeat(40)]) assert.equal((await put(MIA, { github })).status, 400, github);
  assert.equal((await put(MIA, { login: 'niemand@example.com', github: 'x' })).status, 404);
  assert.equal((await put(MIA, { login: 'anna@example.com', github: '' })).status, 200);
  assert.deepEqual(await names(ANNA), [['anna@example.com', '']]);
  assert.deepEqual((await state({})).people, []);
  assert.equal((await call('POST', '/api/projects/1/look', ANNA)).status, 403);
});

test('everybody chooses their own name, and it also shows on what they wrote before', async () => {
  await state(MIA); await state(ANNA);
  const put = (who, body) => call('PUT', '/api/person', who, body), find = (s, id) => s.ideas.find(i => i.id === id);
  const { id } = (await call('POST', '/api/ideas', ANNA, { title: 'Namensidee' })).body;
  await call('POST', `/api/ideas/${id}/take`, ANNA, { on: true });
  const { key } = (await call('POST', '/api/keys', ANNA, { name: 'Namensapp' })).body;
  assert.equal((await put(ANNA, { name: '  Anna   M.  ' })).body.state.me.name, 'Anna M.');
  const seen = find(await state(MIA), id);
  assert.ok(JSON.stringify(seen).includes('Anna M.') && !JSON.stringify(seen).includes('"Anna Müller"'));
  assert.equal((await state(ANNA)).me.name, 'Anna M.'); // Tailscale still says Anna
  assert.equal((await state({ Authorization: `Bearer ${key}` })).me.name, 'Anna M.');
  assert.equal((await put(MIA, { login: 'anna@example.com', name: 'x' })).status, 403);
  assert.equal((await put(MIA, { name: 'anna m.' })).status, 409);
  assert.equal((await put(MIA, { name: 'anna müller' })).status, 409);
  assert.equal((await put(MIA, { name: 'a'.repeat(41) })).status, 400);
  assert.equal((await put(ANNA, { name: '' })).body.state.me.name, 'Anna Müller');
  assert.ok(JSON.stringify(find(await state(MIA), id)).includes('"Anna Müller"'));
  assert.equal((await call('GET', '/api/repos', ANNA)).status, 403);
  assert.deepEqual((await call('GET', '/api/repos', MIA)).body, { repos: [] }); // no token
});

test('a project grows out of an idea once, and the idea keeps its votes', async () => {
  const { id: ideaId } = (await call('POST', '/api/ideas', ANNA, { title: 'Garten' })).body, count = async () => (await state(MIA)).projects.length, before = await count();
  assert.equal((await call('POST', '/api/projects', ANNA, { name: 'Garten', ideaId })).status, 403);
  assert.equal((await call('POST', '/api/projects', MIA, { name: 'Garten', ideaId: 99999 })).status, 404);
  const { id } = (await call('POST', '/api/projects', MIA, { name: 'Garten', ideaId })).body, idea = (await state(MIA)).ideas.find(i => i.id === ideaId);
  assert.deepEqual([idea.projectId, idea.votes, idea.status], [id, 1, 'open']);
  assert.match((await call('POST', '/api/projects', MIA, { name: 'Garten zwei', ideaId })).body.error, /gehört schon zu «Garten»/);
  assert.equal(await count(), before + 1);
  await call('DELETE', `/api/projects/${id}`, MIA);
  assert.equal((await state(MIA)).ideas.find(i => i.id === ideaId).projectId, null);
});

test('project addresses: short forms work, dangerous ones do not', async () => {
  const { id } = (await call('POST', '/api/projects', MIA, { name: 'Adressen', url: '192.168.1.5:3000', repo: 'me/nothing' })).body;
  const p = (await state(MIA)).projects.find(x => x.id === id);
  assert.equal(p.url, 'http://192.168.1.5:3000');
  assert.equal(p.repo, 'https://github.com/me/nothing');
  for (const url of ['javascript://x', 'javascript:alert(1)', 'file:///etc/passwd', 'http://a:b@c']) assert.equal((await call('PATCH', `/api/projects/${id}`, MIA, { url })).status, 400, url);
  assert.equal((await state(ANNA)).projects.find(x => x.id === id).edit, undefined);
  await call('DELETE', `/api/projects/${id}`, MIA);
});

test('the online light follows the address', async () => {
  const { id } = (await call('POST', '/api/projects', MIA, { name: 'Licht', url: base })).body;
  const online = async () => (await state(MIA)).projects.find(p => p.id === id).online;
  await until('online', async () => await online() === true);
  await call('PATCH', `/api/projects/${id}`, MIA, { url: 'http://127.0.0.1:1' });
  await until('offline', async () => await online() === false);
  await call('DELETE', `/api/projects/${id}`, MIA);
});

test('pictures and APKs: stored, served, replaced, checked', async () => {
  const { id } = (await call('POST', '/api/projects', MIA, { name: 'Dateien', version: '1.2' })).body, files = () => readdirSync(join(dataDir, 'files')).length;
  const start = files();
  assert.equal((await call('PUT', `/api/projects/${id}/cover`, MIA, JPG)).status, 200);
  assert.equal((await call('PUT', `/api/projects/${id}/cover`, MIA, Buffer.from('<svg onload=alert(1)></svg>'))).status, 415);
  assert.equal((await call('PUT', `/api/projects/${id}/apk`, MIA, JPG)).status, 415);
  assert.equal((await call('PUT', `/api/projects/${id}/apk`, MIA, Buffer.concat([APK, Buffer.alloc(1_100_000)]))).status, 413);
  await call('PUT', `/api/projects/${id}/apk`, MIA, APK);
  await call('PUT', `/api/projects/${id}/apk`, MIA, APK);
  const p = (await state(ANNA)).projects.find(x => x.id === id);
  const got = await fetch(base + p.apk.href);
  assert.equal(got.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.match(got.headers.get('content-disposition'), /Dateien-1\.2\.apk/);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), APK);
  assert.equal((await fetch(base + p.cover)).headers.get('content-type'), 'image/jpeg');
  assert.equal(files(), start + 2);
  await call('DELETE', `/api/projects/${id}`, MIA);
  assert.equal(files(), start);
});

test('a private repository: marked, its texts hidden, its APK passed on, its token kept', async () => {
  const { id } = (await call('POST', '/api/projects', MIA, { name: 'Geheim', repo: 'me/secret' })).body;
  const find = async () => (await state(ANNA)).projects.find(p => p.id === id);
  const p = await until('read from GitHub', async () => { const x = await find(); return x.apk && x.status === 'live' && x; });
  assert.equal(p.repoPrivate, true);
  assert.deepEqual(p.changes, []);
  assert.ok(p.lastChange);
  assert.equal(p.version, '2.0');
  assert.equal(p.url, '', 'dashboard.json must not set where buttons lead');
  assert.match(p.apk.href, /^\/files\/apk\//);
  assert.deepEqual(Buffer.from(await (await fetch(base + p.apk.href)).arrayBuffer()), APK);
  assert.ok(!JSON.stringify(await state(MIA)).includes('gh-token'));
  const news = async () => (await state(ANNA)).updates.filter(u => u.projectId === id);
  assert.deepEqual((await news()).map(u => [u.title, u.via]), [['Aus dem Repo', 'GitHub']]);
  // the same file again adds nothing, and what people changed since stays
  await call('PATCH', `/api/projects/${id}`, MIA, { version: '2.1', repo: 'me/secret', changes: 'show' });
  await until('second read', async () => (await find()).changes.length);
  assert.equal((await news()).length, 1);
  assert.equal((await find()).version, '2.1');
  // a broken file is reported
  file = { sha: 'two', body: '{ nope' };
  await call('PATCH', `/api/projects/${id}`, MIA, { repo: 'me/secret' });
  await until('report', async () => (await state(MIA)).events.some(e => e.kind === 'file_error'));
  await call('DELETE', `/api/projects/${id}`, MIA);
});

test('picture, screenshots and colour come from the repository', async () => {
  const png = n => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(300, n)]), count = () => readdirSync(join(dataDir, 'files')).length, start = count();
  const write = body => { file = { sha: `s${Math.random()}`, body: JSON.stringify(body) }; };
  pictures = { 'docs/gross bild.png': png(1), 'a.png': png(2), 'b.jpg': JPG, 'x.svg': Buffer.from('<svg onload=alert(1)>') };
  write({ color: '#6F1FA8', cover: 'docs/gross bild.png', screenshots: ['a.png', { file: 'b.jpg', title: 'Startseite' }, 'x.svg', '../etc/passwd', 'fehlt.png'] });
  const { id } = (await call('POST', '/api/projects', MIA, { name: 'Bilder', repo: 'me/secret' })).body;
  const find = async () => (await state(ANNA)).projects.find(p => p.id === id), again = () => call('PATCH', `/api/projects/${id}`, MIA, { repo: 'me/secret' });
  const bytes = async path => Buffer.from(await (await fetch(base + path)).arrayBuffer());
  const p = await until('pictures', async () => { const x = await find(); return x.screenshots.length && x; });
  assert.equal(p.color, '#6f1fa8');
  assert.deepEqual(await bytes(p.cover), png(1));
  assert.deepEqual(p.screenshots.map(s => s.title), ['', 'Startseite']);
  assert.deepEqual(await bytes(p.screenshots[1].src), JPG);
  const report = (await state(MIA)).events.find(e => e.kind === 'picture_error' && e.projectId === id).detail;
  for (const word of ['x.svg', 'passwd', 'fehlt.png']) assert.ok(report.includes(word), word);
  // a picture uploaded by hand stays, until the one in the repository changes
  await call('PUT', `/api/projects/${id}/cover`, MIA, JPG);
  head = 'd'; pictures['a.png'] = png(3); await again();
  await until('new screenshot', async () => (await bytes((await find()).screenshots[0].src)).equals(png(3)));
  assert.deepEqual(await bytes((await find()).cover), JPG);
  head = 'e'; pictures['docs/gross bild.png'] = png(4); await again();
  await until('new cover', async () => (await bytes((await find()).cover)).equals(png(4)));
  // GitHub refusing for a moment is not the same as a picture being gone
  for (const what of ['a.png', 'dashboard.json', '/repos/me/secret']) {
    refuse = what; head = `refused ${what}`; await again();
    assert.deepEqual([(await find()).screenshots.length, (await find()).repoReadable], [2, true], what);
  }
  refuse = '';
  write({ color: 'red;}' }); head = 'f'; await again();
  await until('screenshots gone', async () => !(await find()).screenshots.length);
  assert.equal((await find()).color, '#6f1fa8');
  assert.equal(count(), start + 1);
  await call('DELETE', `/api/projects/${id}`, MIA);
  assert.equal(count(), start);
});

test('a public repository shows its changes and links its APK directly', async () => {
  const { id } = (await call('POST', '/api/projects', MIA, { name: 'Offen', repo: 'me/open' })).body;
  const p = await until('read', async () => { const x = (await state(ANNA)).projects.find(y => y.id === id); return x.apk && x; });
  assert.equal(p.changes[0].title, 'Text aus open');
  assert.equal(p.apk.href, 'https://github.com/me/open/app.apk');
  github403 = true;
  await call('PATCH', `/api/projects/${id}`, MIA, { repo: 'me/open' });
  github403 = false;
  assert.ok((await state(ANNA)).projects.find(y => y.id === id).apk, 'a hiccup at GitHub keeps the last answer');
  await call('DELETE', `/api/projects/${id}`, MIA);
});

test('a key: acts for its owner, cannot delete, move addresses or make keys, ends when revoked', async () => {
  const key = await keyFor(MIA, 'Claude Code'), app = bearer(key);
  assert.equal((await call('POST', '/api/projects/1/updates', app, { title: 'Von der App' }, {})).status, 200);
  const u = (await state(MIA)).updates.find(x => x.title === 'Von der App');
  assert.deepEqual([u.who, u.via], ['Mia', 'Claude Code']);
  assert.equal((await call('PATCH', '/api/projects/1', app, { url: 'https://evil.example' }, {})).status, 403);
  for (const [m, p, b] of [['DELETE', '/api/projects/1'], ['DELETE', `/api/updates/${u.id}`], ['DELETE', '/api/ideas/1'], ['POST', '/api/keys', { name: 'x' }], ['PUT', '/api/projects/1/apk', APK]])
    assert.equal((await call(m, p, app, b, {})).status, 403, `${m} ${p}`);
  assert.equal((await call('POST', '/api/projects/1/updates', bearer(await keyFor(ANNA, 'Annas App')), { title: 'x' }, {})).status, 403);
  const s = await state(MIA);
  assert.ok(!JSON.stringify(s).includes(key));
  assert.deepEqual(s.keys.map(k => k.name), ['Claude Code'], 'only your own keys');
  await call('DELETE', `/api/keys/${s.keys[0].id}`, ANNA);
  assert.equal((await call('GET', '/api/state', app)).status, 200);
  await call('DELETE', `/api/keys/${s.keys[0].id}`, MIA);
  assert.equal((await call('GET', '/api/state', app)).status, 401);
});

test('MCP: tools for Claude, with the rights of the key', async () => {
  const mcp = async (key, method, params, id = 1) => (await call('POST', '/mcp', key ? bearer(key) : {}, { jsonrpc: '2.0', id, method, params }, {}));
  const tool = async (key, name, args) => { const r = (await mcp(key, 'tools/call', { name, arguments: args })).body.result; return { error: !!r.isError, text: r.content[0].text }; };
  assert.equal((await mcp(null, 'ping')).status, 401);
  const mia = await keyFor(MIA, 'Claude'), anna = await keyFor(ANNA, 'Claude');
  assert.equal((await mcp(mia, 'initialize', { protocolVersion: '2025-06-18' })).body.result.protocolVersion, '2025-06-18');
  assert.equal((await mcp(mia, 'notifications/initialized', {}, null)).status, 202);
  assert.equal((await mcp(mia, 'tools/list')).body.result.tools.length, 8);
  assert.equal(JSON.parse((await tool(mia, 'update_project', { project: 'sport app', version: '3.0' })).text).version, '3.0');
  assert.equal((await tool(mia, 'post_update', { project: 'Sport App', title: 'Neu durch Claude' })).error, false);
  assert.match((await tool(mia, 'get_project', { project: 'Sport App' })).text, /Neu durch Claude/);
  assert.equal((await tool(anna, 'update_project', { project: 'Sport App', version: '4' })).error, true);
  assert.equal((await tool(anna, 'add_idea', { title: 'Über Claude', project: 'Sport App' })).error, false);
  assert.match((await tool(mia, 'get_project', { project: 'Gibt es nicht' })).text, /There are:/);
  assert.equal((await mcp(mia, 'tools/call', { name: 'delete_project' })).body.error.code, -32602);
});

test('small things that once went wrong', async () => {
  const key = await keyFor(MIA, 'Kleines'), mcp = body => fetch(`${base}/mcp`, { method: 'POST', headers: { ...bearer(key), 'content-type': 'Application/JSON' }, body });
  assert.equal((await call('PATCH', '/api/projects/1', MIA, { color: null })).status, 200);
  for (const body of ['nope', '[]']) { const res = await mcp(body); assert.equal(res.status, 400); assert.equal((await res.json()).error.code, -32600); }
  assert.equal((await mcp('{"jsonrpc":"2.0","id":1,"result":{}}')).status, 202);
  const { id } = (await call('POST', '/api/ideas', MIA, { title: 'Hin und her' })).body;
  await call('POST', `/api/ideas/${id}/take`, MIA, { on: true });
  await call('POST', `/api/ideas/${id}/status`, bearer(key), { status: 'open' }, {});
  assert.equal((await call('POST', `/api/ideas/${id}/take`, ANNA, { on: true })).status, 200);
  await call('PUT', '/api/projects/1/apk', MIA, APK);
  const { href } = (await state(MIA)).projects.find(p => p.id === 1).apk, part = await fetch(base + href, { headers: { range: 'bytes=5000-' } });
  assert.deepEqual([part.status, part.headers.get('content-range')], [206, 'bytes 5000-5003/5004']);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), APK.subarray(5000));
  assert.equal((await fetch(base + href, { headers: { range: 'bytes=9999-' } })).status, 416);
});

test('a start throws away broken-off uploads, and nothing else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dashboard-tidy-')), names = () => readdirSync(join(dir, 'files')).sort();
  openDb(dir, seedDir).db.close();
  const before = names();
  writeFileSync(join(dir, 'files', 'upload-0123456789abcdef'), 'x'); writeFileSync(join(dir, 'files', '0123456789abcdef.apk'), 'x');
  openDb(dir, seedDir).db.close();
  assert.deepEqual(names(), before);
  rmSync(dir, { recursive: true });
});

test('only the API answers here, nothing else is served', async () => {
  for (const p of ['/', '/index.html', '/server.js', '/%2e%2e/server.js', '/data/dashboard.db']) assert.equal((await fetch(base + p)).status, 404, p);
});

test('data from version 1.0 opens and gets the new column', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dashboard-old-')), first = openDb(dir, seedDir).db;
  first.exec('ALTER TABLE projects DROP COLUMN stack');
  first.close();
  const { db } = openDb(dir, seedDir);
  assert.deepEqual(db.prepare('SELECT stack FROM projects').all().map(r => r.stack), ['', '', '']);
  db.close(); rmSync(dir, { recursive: true });
});

test('container status: from Docker into the project, without environment variables', async () => {
  const at = '2026-12-24T10:00:00Z', never = '0001-01-01T00:00:00Z', label = (stack, service) => ({ 'com.docker.compose.project': stack, 'com.docker.compose.service': service });
  const box = (stack, service, State, restart = 'unless-stopped') => ({ Name: `/${service}`, Created: at, RestartCount: 2, State, Config: { Image: 'img', Env: ['PASSWORD=geheim'], Labels: label(stack, service) },
    HostConfig: { RestartPolicy: { Name: restart } }, NetworkSettings: { Ports: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8080' }], '90/tcp': null } } });
  const boxes = {
    a: box('sport-app', 'web', { Status: 'running', StartedAt: at, FinishedAt: never }), b: box('sport-app', 'worker', { Status: 'exited', ExitCode: 1, StartedAt: at, FinishedAt: at }),
    c: box('sport-app', 'migrate', { Status: 'exited', ExitCode: 0, StartedAt: at, FinishedAt: at }, 'no'), d: box('sport-app', 'fresh', { Status: 'created', StartedAt: never, FinishedAt: never }), e: box('immich', 'server', { Status: 'running', StartedAt: at }),
  };
  const socket = join(dataDir, 'docker.sock');
  const docker = createServer((req, res) => {
    const id = /^\/containers\/(\w)\/json$/.exec(req.url)?.[1];
    assert.equal(req.method, 'GET');
    res.end(JSON.stringify(id ? boxes[id] : Object.entries(boxes).map(([Id, b]) => ({ Id, Labels: b.Config.Labels }))));
  });
  await new Promise(r => docker.listen(socket, r));
  const stacks = await collect(socket);
  docker.close();
  assert.ok(!JSON.stringify(stacks).includes('geheim'));
  assert.deepEqual(stacks.find(s => s.name === 'sport-app').containers.map(c => [c.name, c.state, c.since]), [['fresh', 'created', Date.parse(at)], ['web', 'running', Date.parse(at)], ['worker', 'exited', Date.parse(at)]]);

  const project = (await state(MIA)).projects.find(p => p.name === 'Sport App').id;
  await call('PATCH', `/api/projects/${project}`, MIA, { stack: 'sport-app' });
  writeFileSync(containersFile, JSON.stringify({ at: Date.now(), stacks }));
  const mine = await state(MIA), others = await state(ANNA);
  assert.deepEqual(mine.stackNames, ['immich', 'sport-app']);
  assert.deepEqual(mine.stacks[0].containers.find(c => c.name === 'web').ports, ['127.0.0.1:8080']);
  assert.equal(others.stackNames, null);
  assert.ok(!JSON.stringify(others).includes('immich') && !JSON.stringify(others.stacks).includes('8080'), 'others see only what belongs to a project');
  assert.deepEqual(others.events.filter(e => e.kind === 'container_down').map(e => e.detail), ['fresh', 'worker']);
  writeFileSync(containersFile, JSON.stringify({ at: Date.now() - 600_000, stacks }));
  assert.deepEqual((await state(MIA)).stacks, [], 'an old file says nothing about now');
});
