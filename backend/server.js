import { createServer } from 'node:http';
import { createReadStream, createWriteStream, rmSync, statSync, writeFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { PassThrough, Readable, Transform } from 'node:stream';
import { createHash, randomBytes } from 'node:crypto';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDb } from './db.js';
import { startOnlineChecks } from './checks.js';
import { TooLarge, startGithub } from './github.js';
import { readContainers } from './containers.js';
import { APP_FIELDS, Refused, createActions, fail, text } from './actions.js';
import { createMcp } from './mcp.js';

const HERE = import.meta.dirname;
const MB = 1024 * 1024;
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
const APK_TYPE = 'application/vnd.android.package-archive';
const sha256 = s => createHash('sha256').update(s).digest('hex');

// Tailscale writes names with special characters as =?utf-8?q?J=C3=BCrg?= (RFC 2047)
export function decodeName(value) {
  return value.replace(/=\?utf-8\?([qb])\?([^?]*)\?=(\s+(?==\?))?/gi, (_, how, s) => how.toLowerCase() === 'b'
    ? Buffer.from(s, 'base64').toString('utf8')
    : Buffer.from(s.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8'));
}

export function createApp({ dataDir, seedDir, editors = '', title = 'Projekte', maxApkMb = 500, githubToken = '', containersFile = '', online = {}, github = {} }) {
  const { db, files } = openDb(dataDir, seedDir);
  const actions = createActions(db);
  const checks = startOnlineChecks(db, online);
  const repos = startGithub(db, { token: githubToken, onFile: applyFile, onPictures: applyPictures, ...github });
  const mcp = createMcp({ actions, state });
  const editorList = editors.split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
  const isEditor = login => editorList.includes('*') || editorList.includes(login);

  // Tailscale Serve sets these headers and removes any a visitor sends; the frontend passes them on, and both listen on localhost only
  function visitor(req) {
    const login = String(req.headers['tailscale-user-login'] ?? '').trim().toLowerCase();
    if (!login) return null;
    const tailscaleName = decodeName(String(req.headers['tailscale-user-name'] ?? '')).trim() || login.split('@')[0];
    return { login, tailscaleName, name: actions.nameOf(login, tailscaleName), editor: isEditor(login) };
  }

  // An app acts for the person who made its key, with that person's rights as they are now
  function appFrom(req) {
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
    const row = m && db.prepare('SELECT * FROM keys WHERE hash = ?').get(sha256(m[1]));
    if (!row) return null;
    db.prepare('UPDATE keys SET used_at = ? WHERE id = ?').run(Date.now(), row.id);
    return { login: row.login, name: actions.nameOf(row.login, row.person), via: row.name, app: true, editor: isEditor(row.login) };
  }

  function apkOf(p, gh) {
    if (p.apk_file) return { href: `/files/apk/${p.id}/${apkName(p)}`, size: p.apk_size, at: p.apk_at, from: 'file' };
    if (gh?.apk) return { href: gh.hidden ? `/files/apk/${p.id}/${apkName(p)}` : gh.apk.href, size: gh.apk.size, at: gh.apk.at, from: 'release' };
    return p.apk_url ? { href: p.apk_url, size: null, at: null, from: 'link' } : null;
  }

  function state(me) {
    const shots = db.prepare('SELECT id, project_id, title, sha FROM shots ORDER BY id').all();
    const projects = db.prepare('SELECT * FROM projects ORDER BY updated_at DESC, id').all().map(p => {
      const up = checks.of(p), gh = repos.of(p);
      const showChanges = p.changes === 'show' || (p.changes === 'auto' && gh && !gh.hidden);
      return {
        id: p.id, name: p.name, summary: p.summary, description: p.description, status: p.status, people: p.people, version: p.version, color: p.color,
        url: p.url, repo: p.repo, cover: p.cover ? `/files/cover/${p.id}?v=${encodeURIComponent(p.cover)}` : null, apk: apkOf(p, gh),
        screenshots: shots.filter(s => s.project_id === p.id).map(s => ({ src: `/files/shot/${s.id}?v=${s.sha.slice(0, 12)}`, title: s.title })),
        online: up?.up ?? null, checkedAt: up?.at ?? null,
        repoPrivate: gh?.hidden ?? false, repoReadable: gh?.readable ?? null,
        lastChange: gh?.changes[0]?.at ?? null, changes: showChanges ? gh?.changes ?? [] : [],
        createdAt: p.created_at, updatedAt: p.updated_at,
        ...(me?.editor && !me.app ? { edit: { checkUrl: p.check_url, changes: p.changes, apkUrl: p.apk_url, apkFile: !!p.apk_file, stack: p.stack } } : {}),
      };
    });
    const ideas = db.prepare(`SELECT i.*, (SELECT COUNT(*) FROM votes v WHERE v.idea_id = i.id) AS votes,
      EXISTS (SELECT 1 FROM votes v WHERE v.idea_id = i.id AND v.login = ?) AS voted
      FROM ideas i ORDER BY votes DESC, i.created_at DESC`).all(me?.login ?? '').map(i => ({
      id: i.id, projectId: i.project_id, title: i.title, body: i.body, status: i.status, author: i.author_name, taker: i.taker_name,
      votes: i.votes, voted: !!i.voted, mine: !!me && i.taker === me.login,
      canEdit: !!me && (me.editor || i.author === me.login),
      canMove: !!me && (me.editor || i.author === me.login || i.taker === me.login),
      createdAt: i.created_at, solvedAt: i.solved_at,
    }));
    const running = readContainers(containersFile), stacks = [], stops = [];
    for (const p of db.prepare("SELECT id, name, stack FROM projects WHERE stack <> ''").all()) {
      const found = running?.find(s => s.name === p.stack);
      if (!found) continue;
      stacks.push({ name: p.stack, projectId: p.id, containers: found.containers.map(({ ports, ...c }) => me?.editor ? { ...c, ports } : c) });
      for (const c of found.containers) if (c.state !== 'running')
        stops.push({ id: `${p.id}-${c.name}`, at: c.since, who: '', via: '', kind: 'container_down', projectId: p.id, ideaId: null, title: p.name, detail: c.name });
    }
    return {
      title, projects, ideas, stacks, stackNames: me?.editor && running ? running.map(s => s.name) : null, me: me && { name: me.name, login: me.login, editor: me.editor, tailscaleName: me.tailscaleName }, hasEditors: editorList.length > 0,
      github: repos.hasToken,
      // GitHub names: your own, and everybody's for those who invite
      people: !me || me.app ? [] : db.prepare("SELECT login, COALESCE(NULLIF(shown, ''), name) AS name, github FROM people WHERE ? OR login = ? ORDER BY 2 COLLATE NOCASE").all(me.editor ? 1 : 0, me.login),
      updates: db.prepare('SELECT id, project_id AS projectId, at, title, body, who, via FROM updates ORDER BY at DESC, id DESC LIMIT 200').all(),
      events: [...stops, ...db.prepare('SELECT id, at, who, via, kind, project_id AS projectId, idea_id AS ideaId, title, detail FROM events ORDER BY id DESC LIMIT 100').all()],
      keys: me && !me.app ? db.prepare('SELECT id, name, created_at AS createdAt, used_at AS usedAt FROM keys WHERE login = ? ORDER BY id').all(me.login) : [],
    };
  }

  // dashboard.json from a repository: who can push there may keep the project current
  function applyFile(id, repo, sha, content) {
    const p = db.prepare('SELECT name, file_sha FROM projects WHERE id = ? AND repo = ?').get(id, repo);
    if (!p || p.file_sha === sha) return; // changed while GitHub was answering, or read before
    const me = { login: '', name: '', via: 'GitHub', app: true, editor: true };
    const seen = () => db.prepare('UPDATE projects SET file_sha = ? WHERE id = ?').run(sha, id);
    db.exec('BEGIN'); // all of the file or nothing, also when the power goes
    try {
      seen();
      const data = JSON.parse(content);
      if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'an object is expected');
      actions.changeProject(me, id, Object.fromEntries(APP_FIELDS.filter(k => data[k] !== undefined).map(k => [k, data[k]])));
      for (const n of Array.isArray(data.news) ? data.news.slice(0, 50).reverse() : []) { // the newest is on top in the file, so it goes in last
        const at = Date.parse(n?.date), now = Date.now();
        if (!at) fail(400, `news needs a date such as 2026-12-31: ${JSON.stringify(n)?.slice(0, 100)}`);
        const today = /^\d{4}-\d\d-\d\d$/.test(n.date) && now - at < 24 * 60 * 60_000; // a day has no time, and midnight would put it below everything else of today
        actions.addUpdate(me, id, n, { at: today ? now : Math.min(at, now), source: `file:${id}:${sha256(`${n.date}\n${n.title}`)}` });
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      console.error(`dashboard.json in ${repo}: ${e.message}`);
      seen(); // a file with a mistake is reported once, not every few minutes
      actions.log(me, 'file_error', { projectId: id, title: p.name, detail: e.message.slice(0, 200) });
    }
  }

  // Picture and screenshots that dashboard.json names, taken from the same repository
  async function applyPictures(id, repo, head, content, get) {
    let data = {};
    try { data = JSON.parse(content) ?? {}; } catch { if (content) return; } // applyFile has reported the mistake
    const wrong = [];
    const fetched = async path => {
      if (typeof path !== 'string' || !path || path.length > 300 || path.split('/').some(s => ['', '.', '..'].includes(s))) return void wrong.push(`${JSON.stringify(path)} ist kein Pfad im Repo`);
      let bytes;
      try { bytes = await get(path); } catch (e) { if (!(e instanceof TooLarge)) throw e; return void wrong.push(`${path} ist grösser als 15 MB`); }
      if (!bytes) return void wrong.push(`${path} fehlt im Repo`);
      const ending = isPicture(bytes.subarray(0, 12));
      return ending ? { bytes, ending, sha: sha256(bytes) } : void wrong.push(`${path} ist kein JPEG, PNG oder WebP`);
    };
    const cover = data.cover ? await fetched(data.cover) : null, shots = [];
    for (const s of Array.isArray(data.screenshots) ? data.screenshots.slice(0, 12) : []) {
      const got = await fetched(typeof s === 'string' ? s : s?.file);
      if (got) shots.push({ ...got, title: typeof s?.title === 'string' ? s.title.trim().slice(0, 200) : '' });
    }
    const p = db.prepare('SELECT * FROM projects WHERE id = ? AND repo = ?').get(id, repo);
    if (!p) return; // changed while GitHub was answering
    const save = ({ bytes, ending }) => { const name = `${randomBytes(8).toString('hex')}${ending}`; writeFileSync(join(files, name), bytes); return name; };
    // Only a new picture in the repository replaces the present one; one uploaded by hand stays until then
    if (cover && cover.sha !== p.cover_sha) { db.prepare('UPDATE projects SET cover = ?, cover_sha = ? WHERE id = ?').run(save(cover), cover.sha, id); drop(p.cover); }
    const before = db.prepare('SELECT * FROM shots WHERE project_id = ? ORDER BY id').all(id), key = list => JSON.stringify(list.map(s => [s.sha, s.title]));
    if (key(before) !== key(shots)) {
      db.prepare('DELETE FROM shots WHERE project_id = ?').run(id);
      for (const s of shots) db.prepare('INSERT INTO shots (project_id, file, title, sha) VALUES (?, ?, ?, ?)').run(id, save(s), s.title, s.sha);
      for (const s of before) drop(s.file);
    }
    db.prepare('UPDATE projects SET repo_head = ? WHERE id = ?').run(head, id);
    if (wrong.length) actions.log({ name: '', via: 'GitHub' }, 'picture_error', { projectId: id, title: p.name, detail: `${wrong.join('. ')}.`.slice(0, 300) });
  }

  // Writes the request body to a file; the first bytes decide whether it is what it claims to be
  async function store(req, limitMb, what, accept) {
    const max = limitMb * MB;
    if (Number(req.headers['content-length']) > max) fail(413, `Die Datei ist grösser als ${limitMb} MB.`);
    const temp = join(files, `upload-${randomBytes(8).toString('hex')}`);
    let size = 0, head = Buffer.alloc(0), ending = null, checked = false;
    const check = () => { checked = true; ending = accept(head); if (!ending) fail(415, `Das ist ${what}.`); };
    const guard = new Transform({
      transform(chunk, _, done) {
        try {
          size += chunk.length;
          if (size > max) fail(413, `Die Datei ist grösser als ${limitMb} MB.`);
          if (!checked) { head = Buffer.concat([head, chunk]); if (head.length >= 12) check(); }
          done(null, chunk);
        } catch (e) { done(e); }
      },
      flush(done) { try { if (!checked) check(); done(); } catch (e) { done(e); } },
    });
    // pipeline() ends everything it holds when it fails; the request must live on to carry the answer
    const body = new PassThrough();
    req.on('close', () => { if (!req.complete) body.destroy(new Error('the upload was broken off')); });
    req.pipe(body);
    try { await pipeline(body, guard, createWriteStream(temp)); } catch (e) { rmSync(temp, { force: true }); throw e; }
    const name = `${randomBytes(8).toString('hex')}${ending}`;
    await rename(temp, join(files, name));
    return { name, size };
  }
  const drop = name => { if (name) rmSync(join(files, name), { force: true }); };
  const isApk = h => h.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4])) ? '.apk' : null;
  const isPicture = h => h.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? '.jpg'
    : h.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? '.png'
    : h.toString('latin1', 0, 4) === 'RIFF' && h.toString('latin1', 8, 12) === 'WEBP' ? '.webp' : null;

  // [method, path, may an app use it, what it does]
  const APPS = true, PAGE = false;
  const routes = [
    ['POST', /^\/api\/projects$/, PAGE, async ({ me, body }) => {
      const id = actions.addProject(me, await body());
      checks.refresh(id); repos.refresh(id);
      return { id };
    }],
    ['PATCH', /^\/api\/projects\/(\d+)$/, APPS, async ({ me, id, body }) => {
      const b = await body();
      actions.changeProject(me, id, b);
      if (b.url !== undefined || b.checkUrl !== undefined) checks.refresh(id);
      if (b.repo !== undefined) repos.refresh(id);
    }],
    ['POST', /^\/api\/projects\/(\d+)\/look$/, PAGE, async ({ me, id }) => { actions.editorOnly(me); actions.project(id); await repos.refresh(id); }], // somebody has just made the repository
    ['PUT', /^\/api\/person$/, PAGE, async ({ me, body }) => { const b = await body(); actions.changePerson(me, text(b.login, 'Login', 200) || me.login, b); }],
    ['DELETE', /^\/api\/projects\/(\d+)$/, PAGE, ({ me, id }) => {
      actions.editorOnly(me);
      const p = actions.project(id);
      for (const s of db.prepare('SELECT file FROM shots WHERE project_id = ?').all(id)) drop(s.file);
      db.prepare('DELETE FROM projects WHERE id = ?').run(id);
      drop(p.cover); drop(p.apk_file);
      actions.log(me, 'project_removed', { title: p.name });
    }],
    ['PUT', /^\/api\/projects\/(\d+)\/cover$/, PAGE, async ({ me, id, req }) => {
      actions.editorOnly(me); actions.project(id);
      const { name } = await store(req, 15, 'kein Bild als JPEG, PNG oder WebP', isPicture);
      const old = db.prepare('SELECT cover FROM projects WHERE id = ?').get(id);
      if (!old) { drop(name); actions.project(id); }
      db.prepare('UPDATE projects SET cover = ? WHERE id = ?').run(name, id);
      drop(old.cover);
    }],
    ['DELETE', /^\/api\/projects\/(\d+)\/cover$/, PAGE, ({ me, id }) => {
      actions.editorOnly(me);
      const p = actions.project(id);
      db.prepare('UPDATE projects SET cover = NULL WHERE id = ?').run(id);
      drop(p.cover);
    }],
    ['PUT', /^\/api\/projects\/(\d+)\/apk$/, PAGE, async ({ me, id, req }) => {
      actions.editorOnly(me); actions.project(id);
      const { name, size } = await store(req, maxApkMb, 'keine APK-Datei', isApk);
      const old = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
      if (!old) { drop(name); actions.project(id); }
      db.prepare('UPDATE projects SET apk_file = ?, apk_size = ?, apk_at = ?, updated_at = ? WHERE id = ?').run(name, size, Date.now(), Date.now(), id);
      drop(old.apk_file);
      actions.log(me, 'apk', { projectId: id, title: old.name, detail: old.version });
    }],
    ['DELETE', /^\/api\/projects\/(\d+)\/apk$/, PAGE, ({ me, id }) => {
      actions.editorOnly(me);
      const p = actions.project(id);
      db.prepare('UPDATE projects SET apk_file = NULL, apk_size = NULL, apk_at = NULL WHERE id = ?').run(id);
      drop(p.apk_file);
    }],
    ['POST', /^\/api\/projects\/(\d+)\/updates$/, APPS, async ({ me, id, body }) => ({ id: actions.addUpdate(me, id, await body()) })],
    ['DELETE', /^\/api\/updates\/(\d+)$/, PAGE, ({ me, id }) => {
      actions.editorOnly(me);
      db.prepare('DELETE FROM updates WHERE id = ?').run(id);
    }],
    ['POST', /^\/api\/ideas$/, APPS, async ({ me, body }) => ({ id: actions.addIdea(me, await body()) })],
    ['PUT', /^\/api\/ideas\/(\d+)$/, PAGE, async ({ me, id, body }) => { actions.changeIdea(me, id, await body()); }],
    ['DELETE', /^\/api\/ideas\/(\d+)$/, PAGE, ({ me, id }) => {
      if (!me.editor && actions.idea(id).author !== me.login) fail(403, 'Löschen dürfen nur die Person, die die Idee hatte, und Bearbeiter.');
      db.prepare('DELETE FROM ideas WHERE id = ?').run(id);
      db.prepare('DELETE FROM events WHERE idea_id = ?').run(id);
    }],
    ['POST', /^\/api\/ideas\/(\d+)\/vote$/, PAGE, async ({ me, id, body }) => { actions.voteIdea(me, id, !!(await body()).on); }],
    ['POST', /^\/api\/ideas\/(\d+)\/take$/, APPS, async ({ me, id, body }) => { actions.takeIdea(me, id, !!(await body()).on); }],
    ['POST', /^\/api\/ideas\/(\d+)\/status$/, APPS, async ({ me, id, body }) => { actions.setIdeaStatus(me, id, (await body()).status); }],
    ['POST', /^\/api\/keys$/, PAGE, async ({ me, body }) => {
      const name = text((await body()).name, 'Name der App', 40, true), key = `pd_${randomBytes(32).toString('base64url')}`;
      db.prepare('INSERT INTO keys (hash, name, login, person, created_at) VALUES (?, ?, ?, ?, ?)').run(sha256(key), name, me.login, me.name, Date.now());
      return { key };
    }],
    ['DELETE', /^\/api\/keys\/(\d+)$/, PAGE, ({ me, id }) => { db.prepare('DELETE FROM keys WHERE id = ? AND login = ?').run(id, me.login); }],
  ];

  async function readJson(req) {
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) fail(415, 'JSON erwartet.');
    const parts = []; let size = 0;
    for await (const c of req.iterator({ destroyOnReturn: false })) { size += c.length; if (size > 100_000) fail(413, 'Zu viel Text.'); parts.push(c); }
    let out;
    try { out = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { fail(400, 'Kein gültiges JSON.'); }
    if (!out || typeof out !== 'object' || Array.isArray(out)) fail(400, 'Kein gültiges JSON.');
    return out;
  }

  function sendFile(req, res, name, headers) {
    let size;
    try { size = statSync(join(files, name)).size; } catch { fail(404, 'Die Datei fehlt.'); }
    // One range is enough for a phone that goes on with a broken-off download
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? ''), etag = `"${name}"`;
    const start = m && (!req.headers['if-range'] || req.headers['if-range'] === etag) ? Number(m[1]) : 0, end = start && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    headers = { ...headers, ETag: etag, 'Accept-Ranges': 'bytes' };
    if (start > end) return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
    res.writeHead(start ? 206 : 200, { ...headers, 'Content-Length': end - start + 1, ...(start ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) });
    if (req.method === 'HEAD') return res.end();
    pipeline(createReadStream(join(files, name), { start, end }), res).catch(() => res.destroy());
  }

  async function sendApk(req, res, id) {
    const p = actions.project(id), gh = repos.of(p);
    const headers = { 'Content-Type': APK_TYPE, 'Cache-Control': 'no-cache', 'Content-Disposition': `attachment; filename="${apkName(p)}"` };
    if (p.apk_file) return sendFile(req, res, p.apk_file, headers);
    if (!gh?.apk) fail(404, 'Hier gibt es keine APK.');
    if (gh.apk.size) headers['Content-Length'] = gh.apk.size;
    if (req.method === 'HEAD') return res.writeHead(200, headers).end();
    const stop = new AbortController();
    res.on('close', () => stop.abort());
    const from = await repos.download(gh.apk, stop.signal).catch(() => null);
    if (!from?.ok) { await from?.body?.cancel(); fail(502, 'GitHub gibt die APK gerade nicht heraus.'); }
    res.writeHead(200, headers);
    pipeline(Readable.fromWeb(from.body), res).catch(() => res.destroy());
  }

  async function handle(req, res) {
    const path = URL.parse(req.url, 'http://x')?.pathname ?? fail(400, 'Keine gültige Adresse.');
    const app = req.headers.authorization ? appFrom(req) ?? fail(401, 'Dieser Schlüssel gilt nicht (mehr).') : null;
    if (path === '/mcp') {
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); fail(405, 'Only POST.'); }
      if (!app) fail(401, 'A key is needed, as "Authorization: Bearer pd_…".');
      let msg;
      try { msg = await readJson(req); } catch (e) { // an MCP client expects a JSON-RPC answer, also to nonsense
        if (e.status !== 400) throw e;
        return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'One JSON-RPC message per request is expected.' } });
      }
      const out = mcp(app, msg);
      return out ? json(res, 200, out) : res.writeHead(202).end();
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (path === '/healthz') { db.prepare('SELECT 1 FROM meta').get(); return res.end('ok'); }
      if (path === '/api/state') {
        const me = app ?? visitor(req);
        if (me && !app) actions.met(me);
        return json(res, 200, state(me));
      }
      if (path === '/api/repos') { // to choose from when a project is linked
        const me = visitor(req);
        if (app || !me) fail(403, 'Das geht nur auf der Seite selbst.');
        actions.editorOnly(me);
        return json(res, 200, { repos: await repos.list() });
      }
      let m = /^\/files\/cover\/(\d+)$/.exec(path);
      if (m) {
        const { cover } = actions.project(Number(m[1]));
        if (!cover) fail(404, 'Kein Bild.');
        return sendFile(req, res, cover, { 'Content-Type': TYPES[extname(cover)], 'Cache-Control': 'private, max-age=31536000, immutable' });
      }
      m = /^\/files\/shot\/(\d+)$/.exec(path);
      if (m) {
        const { file } = db.prepare('SELECT file FROM shots WHERE id = ?').get(Number(m[1])) ?? fail(404, 'Kein Bild.');
        return sendFile(req, res, file, { 'Content-Type': TYPES[extname(file)], 'Cache-Control': 'private, max-age=31536000, immutable' });
      }
      m = /^\/files\/apk\/(\d+)\/[^/]+$/.exec(path);
      if (m) return sendApk(req, res, Number(m[1]));
      fail(404, 'Nicht gefunden.');
    }
    for (const [method, pattern, forApps, run] of routes) {
      const m = method === req.method && pattern.exec(path);
      if (!m) continue;
      if (app && !forApps) fail(403, 'Das geht nur auf der Seite selbst, nicht mit einem Schlüssel.');
      // A page on another site cannot send this header, so it cannot act in the visitor's name
      if (!app && req.headers['x-dashboard'] !== '1') fail(403, 'Die Anfrage kommt nicht vom Dashboard.');
      const me = app ?? visitor(req) ?? fail(401, 'Tailscale hat nicht gesagt, wer du bist. Du kannst dich nur umsehen.');
      if (!app) actions.met(me);
      const out = await run({ me, req, id: m[1] && Number(m[1]), body: () => readJson(req) });
      return json(res, 200, app ? { ok: true, ...out } : { ...out, state: state(visitor(req)) }); // asked again: the name may just have changed
    }
    fail(404, 'Nicht gefunden.');
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(e => {
      const status = e instanceof Refused ? e.status : 500;
      if (res.headersSent || res.destroyed) return res.destroy();
      if (status === 500) console.error(e);
      if (!req.complete) req.resume(); // the rest of a refused upload is thrown away; hanging up instead would cost the visitor the answer
      json(res, status, { error: status === 500 ? 'Auf dem Server ist etwas schiefgegangen.' : e.message });
    });
  });
  server.requestTimeout = 60 * 60_000; // a large APK over a slow connection
  server.on('close', () => { checks.stop(); repos.stop(); db.close(); });
  return server;
}

function apkName(p) {
  const clean = s => s.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${clean(p.name) || 'app'}${p.version ? `-${clean(p.version)}` : ''}.apk`;
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(value));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const env = process.env, host = env.HOST || '127.0.0.1', port = Number(env.PORT) || 8091;
  const server = createApp({
    dataDir: env.DATA_DIR || join(HERE, 'data'), seedDir: join(HERE, 'seed'), editors: env.EDITORS || '',
    title: env.TITLE || 'Projekte', maxApkMb: Number(env.MAX_APK_MB) || 500, githubToken: env.GITHUB_TOKEN || '',
    containersFile: env.STATUS_FILE || '',
    github: env.GITHUB_API ? { api: env.GITHUB_API } : {}, // an imitation, for tests
  });
  server.listen(port, host, () => console.log(`API on http://${host}:${port}`));
  if (!env.EDITORS) console.log('EDITORS is empty: nobody can change projects yet. See .env.example.');
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
}
