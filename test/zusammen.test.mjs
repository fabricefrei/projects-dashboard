// Prüft beide Container zusammen, so wie ein Browser sie sieht. Vorher starten: siehe compose.yaml in diesem Ordner.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.BASE ?? 'http://127.0.0.1:18090';
const get = (path, headers) => fetch(BASE + path, { headers });
const send = (method, path, body, headers = {}) => {
  const raw = Buffer.isBuffer(body);
  return fetch(`${BASE}/api/${path}`, { method, headers: { 'X-Dashboard': '1', ...(raw || !body ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: raw || !body ? body : JSON.stringify(body) });
};
const state = async headers => (await get('/api/state', headers)).json();
const ANNA = { 'Tailscale-User-Login': 'anna@example.com', 'Tailscale-User-Name': 'Anna' };

test('the page and its files arrive with the right types and rules', async () => {
  for (const [path, type] of [['/', 'text/html'], ['/app.js', 'javascript'], ['/style.css', 'text/css'], ['/manifest.webmanifest', 'application/manifest+json'], ['/fonts/archivo.woff2', 'font/woff2']]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), new RegExp(type.replace('+', '\\+')), path);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/, path);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
  }
  assert.match((await get('/')).headers.get('cache-control'), /no-cache/);
  for (const path of ['/server.js', '/%2e%2e/etc/passwd', '/nginx.conf.template', '/data/dashboard.db']) assert.ok([400, 404].includes((await get(path)).status), path);
});

test('the API is reached through the frontend and knows who is visiting', async () => {
  assert.equal((await state()).me.editor, true);
  assert.deepEqual((await state(ANNA)).me, { name: 'Anna', login: 'anna@example.com', editor: false, tailscaleName: 'Anna' });
  assert.equal((await send('POST', 'projects', { name: 'x' }, ANNA)).status, 403);
  assert.equal((await get('/mcp')).status, 405);
  assert.equal((await fetch(`${BASE}/mcp`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } })).status, 401);
});

test('a large APK goes up and comes back unchanged; one that is too large is refused with a reason', async () => {
  const { id } = await (await send('POST', 'projects', { name: 'Grosse Datei' })).json();
  try {
    const apk = Buffer.alloc(60 * 1024 * 1024, 7); apk.set([0x50, 0x4b, 3, 4]);
    assert.equal((await send('PUT', `projects/${id}/apk`, apk)).status, 200);
    const back = await get((await state()).projects.find(p => p.id === id).apk.href);
    assert.ok(Buffer.from(await back.arrayBuffer()).equals(apk));
    const wrong = Buffer.alloc(apk.length, 1), larger = Buffer.concat([apk, apk]);
    for (let i = 0; i < 10; i++) { // the answer must arrive every time, although the upload is still on its way
      const refused = await send('PUT', `projects/${id}/apk`, larger);
      assert.equal(refused.status, 413);
      assert.match((await refused.json()).error, /grösser als 100 MB/);
      assert.equal((await send('PUT', `projects/${id}/apk`, wrong)).status, 415);
    }
  } finally { await send('DELETE', `projects/${id}`); }
});

test('the container status of a stack appears on its project', async () => {
  const { id } = await (await send('POST', 'projects', { name: 'Status', stack: 'projekte-dashboard-test' })).json();
  try {
    let stack;
    for (let i = 0; i < 40 && !stack; i++) { stack = (await state()).stacks.find(s => s.projectId === id); if (!stack) await new Promise(r => setTimeout(r, 1000)); }
    assert.deepEqual(stack?.containers.map(c => [c.name, c.state]), [['api', 'running'], ['container-status', 'running'], ['github', 'running'], ['web', 'running']]);
  } finally { await send('DELETE', `projects/${id}`); }
});
