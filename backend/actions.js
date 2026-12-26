// Everything that changes data. The pages, the API for apps and the MCP tools all go through here,
// so rules and limits are the same on every way in.
export class Refused extends Error { constructor(status, message) { super(message); this.status = status; } }
export const fail = (status, message) => { throw new Refused(status, message); };

export const PROJECT_STATUS = { idea: 'Idee', building: 'Im Bau', live: 'Läuft', paused: 'Pausiert' };
export const IDEA_STATUS = { open: 'Offen', progress: 'In Arbeit', solved: 'Gelöst' };

export function text(value, label, max, required = false) {
  if (value !== undefined && value !== null && typeof value !== 'string') fail(400, `${label}: Text erwartet.`);
  const out = (value ?? '').trim();
  if (required && !out) fail(400, `${label} fehlt.`);
  if (out.length > max) fail(400, `${label}: höchstens ${max} Zeichen.`);
  return out;
}

function link(value, label) {
  const out = text(value, label, 500);
  if (!out) return '';
  const full = /^[a-z][a-z\d+.-]*:\/\//i.test(out) ? out : `http://${out}`; // "192.168.1.5:8080" is enough
  let url;
  try { url = new URL(full); } catch { fail(400, `${label}: keine gültige Adresse.`); }
  if (!['http:', 'https:'].includes(url.protocol)) fail(400, `${label}: muss mit http:// oder https:// beginnen.`);
  if (url.username || url.password) fail(400, `${label}: bitte ohne Passwort in der Adresse.`);
  return full;
}

const oneOf = (value, list, label) => list.includes(value) ? value : fail(400, `${label}: ungültiger Wert.`);
const repoLink = v => link(typeof v === 'string' && /^[\w.-]+\/[\w.-]+$/.test(v.trim()) ? `https://github.com/${v.trim()}` : v, 'GitHub-Repo');

// name in requests -> [column, check]
const FIELDS = {
  name: ['name', v => text(v, 'Name', 80, true)],
  summary: ['summary', v => text(v, 'Kurzbeschreibung', 200)],
  description: ['description', v => text(v, 'Beschreibung', 10_000)],
  status: ['status', v => oneOf(v, Object.keys(PROJECT_STATUS), 'Stand')],
  people: ['people', v => text(v, 'Wer daran arbeitet', 200)],
  version: ['version', v => text(v, 'Version', 40)],
  color: ['color', v => { const out = text(v, 'Farbe', 7).toLowerCase(); return /^(#[0-9a-f]{6})?$/.test(out) ? out : fail(400, 'Farbe: bitte so angeben: #6f1fa8.'); }],
  url: ['url', v => link(v, 'Adresse')],
  checkUrl: ['check_url', v => link(v, 'Prüfadresse')],
  stack: ['stack', v => text(v, 'Compose-Stack', 80)],
  repo: ['repo', repoLink],
  changes: ['changes', v => oneOf(v, ['auto', 'show', 'hide'], 'Änderungen zeigen')],
  apkUrl: ['apk_url', v => link(v, 'APK-Link')],
};
// Apps keep a project current, but where its buttons lead stays in people's hands
export const APP_FIELDS = ['summary', 'description', 'status', 'people', 'version', 'color'];

export function createActions(db) {
  const names = new Map(); // login -> name as last written, because every look at the page asks
  const project = id => db.prepare('SELECT * FROM projects WHERE id = ?').get(id) ?? fail(404, 'Dieses Projekt gibt es nicht mehr.');
  const idea = id => db.prepare('SELECT * FROM ideas WHERE id = ?').get(id) ?? fail(404, 'Diese Idee gibt es nicht mehr.');
  const editorOnly = me => { if (!me.editor) fail(403, 'Projekte ändern dürfen nur Bearbeiter.'); };

  function log(me, kind, { projectId = null, ideaId = null, title, detail = '' }) {
    db.prepare('INSERT INTO events (at, who, via, kind, project_id, idea_id, title, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Date.now(), me.name, me.via ?? '', kind, projectId, ideaId, title, detail);
  }

  function columns(body, me) {
    const out = {};
    for (const [key, [column, check]] of Object.entries(FIELDS)) {
      if (body[key] === undefined) continue;
      if (me.app && !APP_FIELDS.includes(key)) fail(403, `«${key}» lässt sich nur auf der Seite ändern.`);
      out[column] = check(body[key]);
    }
    return out;
  }

  function moveIdea(me, row, status) {
    if (row.status === status) return;
    db.prepare('UPDATE ideas SET status = ?, solved_at = ? WHERE id = ?').run(status, status === 'solved' ? Date.now() : null, row.id);
    log(me, { open: 'idea_reopened', progress: 'idea_progress', solved: 'idea_solved' }[status], { projectId: row.project_id, ideaId: row.id, title: row.title });
  }

  return {
    project, idea, log, editorOnly,

    addProject(me, body) {
      editorOnly(me);
      const f = columns({ status: 'idea', ...body, name: body.name ?? '' }, me), now = Date.now(), names = Object.keys(f);
      const from = body.ideaId ? idea(Number(body.ideaId)) : null; // the idea this project grew out of belongs to it from now on
      if (from?.project_id) fail(409, `Diese Idee gehört schon zu «${project(from.project_id).name}».`);
      const id = Number(db.prepare(`INSERT INTO projects (${names.join(', ')}, created_at, updated_at) VALUES (${names.map(() => '?').join(', ')}, ?, ?)`)
        .run(...Object.values(f), now, now).lastInsertRowid);
      if (from) db.prepare('UPDATE ideas SET project_id = ? WHERE id = ?').run(id, from.id);
      log(me, 'project_added', { projectId: id, title: f.name, detail: f.status });
      return id;
    },
    changeProject(me, id, body) {
      editorOnly(me);
      const before = project(id), f = columns(body, me), names = Object.keys(f);
      if (!names.length) return;
      if (f.repo !== undefined && f.repo !== before.repo) { names.push('file_sha', 'repo_head', 'cover_sha'); Object.assign(f, { file_sha: null, repo_head: null, cover_sha: null }); }
      db.prepare(`UPDATE projects SET ${names.map(n => `${n} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...names.map(n => f[n]), Date.now(), id);
      if (f.status && f.status !== before.status) log(me, 'project_status', { projectId: id, title: f.name ?? before.name, detail: f.status });
    },
    addUpdate(me, projectId, body, { at = Date.now(), source = null } = {}) {
      editorOnly(me);
      project(projectId);
      const title = text(body.title, 'Neuigkeit', 100, true), more = text(body.body, 'Mehr dazu', 5000);
      const { changes, lastInsertRowid } = db.prepare('INSERT OR IGNORE INTO updates (project_id, at, title, body, who, via, source) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(projectId, at, title, more, me.name, me.via ?? '', source);
      return changes ? Number(lastInsertRowid) : null;
    },
    addIdea(me, body) {
      const title = text(body.title, 'Idee', 120, true), more = text(body.body, 'Mehr dazu', 5000);
      const projectId = body.projectId ? project(Number(body.projectId)).id : null;
      const id = Number(db.prepare('INSERT INTO ideas (project_id, title, body, author, author_name, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(projectId, title, more, me.login, me.name, Date.now()).lastInsertRowid);
      db.prepare('INSERT INTO votes VALUES (?, ?)').run(id, me.login);
      log(me, 'idea_added', { projectId, ideaId: id, title });
      return id;
    },
    changeIdea(me, id, body) {
      const row = idea(id);
      if (!me.editor && row.author !== me.login) fail(403, 'Ändern dürfen nur die Person, die die Idee hatte, und Bearbeiter.');
      const title = text(body.title, 'Idee', 120, true), more = text(body.body, 'Mehr dazu', 5000);
      db.prepare('UPDATE ideas SET title = ?, body = ?, project_id = ? WHERE id = ?').run(title, more, body.projectId ? project(Number(body.projectId)).id : null, id);
    },
    // Whoever has opened the page is known by name, so that others can invite them to a repository
    met({ login, tailscaleName }) {
      if (names.get(login) === tailscaleName) return;
      names.set(login, tailscaleName);
      db.prepare('INSERT INTO people (login, name) VALUES (?, ?) ON CONFLICT (login) DO UPDATE SET name = excluded.name WHERE name <> excluded.name').run(login, tailscaleName);
    },
    // The name someone chose for themselves, or else the one Tailscale gives
    nameOf: (login, otherwise) => db.prepare("SELECT COALESCE(NULLIF(shown, ''), name) AS name FROM people WHERE login = ?").get(login)?.name ?? otherwise,
    changePerson(me, login, body) {
      if (login !== me.login) { editorOnly(me); if (body.name !== undefined) fail(403, 'Den Namen ändert jede Person selbst.'); }
      const p = db.prepare('SELECT * FROM people WHERE login = ?').get(login) ?? fail(404, 'Diese Person war noch nie hier.');
      const taken = (where, value) => value && db.prepare(`SELECT COALESCE(NULLIF(shown, ''), name) AS name FROM people WHERE login <> ? AND (${where})`).get(login, ...value)?.name;
      let { github } = p, now = p.shown || p.name, next = now;
      if (body.github !== undefined) {
        github = text(body.github, 'GitHub-Name', 100).replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '').replace(/^@|\/$/g, '');
        if (github && !/^[a-z\d](-?[a-z\d]){0,38}$/i.test(github)) fail(400, 'GitHub-Name: bitte so, wie er auf GitHub steht, etwa anna-muster.');
        const other = taken('github = ? COLLATE NOCASE', github && [github]);
        if (other) fail(409, `Diesen GitHub-Namen hat schon ${other}.`);
      }
      if (body.name !== undefined) {
        next = text(body.name, 'Name', 40).replace(/\s+/g, ' ') || p.name; // empty: back to the name from Tailscale
        if (next !== p.name && taken('name = ? COLLATE NOCASE OR shown = ? COLLATE NOCASE', [next, next])) fail(409, 'So heisst hier schon jemand anderes.');
      }
      db.exec('BEGIN');
      try {
        db.prepare('UPDATE people SET github = ?, shown = ? WHERE login = ?').run(github, next === p.name ? '' : next, login);
        if (next !== now) {
          db.prepare('UPDATE ideas SET author_name = ? WHERE author = ?').run(next, login);
          db.prepare('UPDATE ideas SET taker_name = ? WHERE taker = ?').run(next, login);
          // News and events keep only the name. If two people had the same one, nobody can tell whose they are, so they stay
          if (!taken("COALESCE(NULLIF(shown, ''), name) = ?", [now])) for (const t of ['updates', 'events']) db.prepare(`UPDATE ${t} SET who = ? WHERE who = ?`).run(next, now);
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    voteIdea(me, id, on) {
      idea(id);
      db.prepare(on ? 'INSERT OR IGNORE INTO votes VALUES (?, ?)' : 'DELETE FROM votes WHERE idea_id = ? AND login = ?').run(id, me.login);
    },
    takeIdea(me, id, on) {
      const row = idea(id);
      if (on) {
        if (row.status === 'solved') fail(409, 'Diese Idee ist schon gelöst.');
        if (row.taker && row.taker !== me.login) fail(409, `${row.taker_name} arbeitet schon daran.`);
        db.prepare('UPDATE ideas SET taker = ?, taker_name = ? WHERE id = ?').run(me.login, me.name, id);
        moveIdea(me, row, 'progress');
      } else {
        if (!me.editor && row.taker !== me.login) fail(403, 'Jemand anderes arbeitet an dieser Idee.');
        db.prepare('UPDATE ideas SET taker = NULL, taker_name = NULL WHERE id = ?').run(id);
        if (row.status === 'progress') moveIdea(me, row, 'open');
      }
    },
    setIdeaStatus(me, id, status) {
      oneOf(status, Object.keys(IDEA_STATUS), 'Stand');
      const row = idea(id);
      if (!me.editor && row.author !== me.login && row.taker !== me.login) fail(403, 'Das dürfen nur die Person, die die Idee hatte, wer daran arbeitet, und Bearbeiter.');
      if (status === 'open') db.prepare('UPDATE ideas SET taker = NULL, taker_name = NULL WHERE id = ?').run(id); // open means free for everyone
      moveIdea(me, row, status);
    },
  };
}
