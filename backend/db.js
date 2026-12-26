import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'idea', people TEXT NOT NULL DEFAULT '', version TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '', check_url TEXT NOT NULL DEFAULT '',
  stack TEXT NOT NULL DEFAULT '', repo TEXT NOT NULL DEFAULT '', changes TEXT NOT NULL DEFAULT 'auto', apk_url TEXT NOT NULL DEFAULT '',
  cover TEXT, apk_file TEXT, apk_size INTEGER, apk_at INTEGER,
  file_sha TEXT, color TEXT NOT NULL DEFAULT '', repo_head TEXT, cover_sha TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS shots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', sha TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  at INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  who TEXT NOT NULL, via TEXT NOT NULL DEFAULT '', source TEXT UNIQUE
);
CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
  author TEXT NOT NULL, author_name TEXT NOT NULL, taker TEXT, taker_name TEXT,
  created_at INTEGER NOT NULL, solved_at INTEGER
);
CREATE TABLE IF NOT EXISTS votes (
  idea_id INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  login TEXT NOT NULL, PRIMARY KEY (idea_id, login)
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, who TEXT NOT NULL, via TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL, project_id INTEGER, idea_id INTEGER, title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS people (login TEXT PRIMARY KEY, name TEXT NOT NULL, github TEXT NOT NULL DEFAULT '', shown TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  login TEXT NOT NULL, person TEXT NOT NULL, created_at INTEGER NOT NULL, used_at INTEGER
);`;

export function openDb(dataDir, seedDir) {
  const files = join(dataDir, 'files');
  mkdirSync(files, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'dashboard.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // Data from version 1.0
  const columns = db.prepare('PRAGMA table_info(projects)').all().map(c => c.name);
  for (const [name, type] of [['stack', "TEXT NOT NULL DEFAULT ''"], ['color', "TEXT NOT NULL DEFAULT ''"], ['repo_head', 'TEXT'], ['cover_sha', 'TEXT']])
    if (!columns.includes(name)) db.exec(`ALTER TABLE projects ADD COLUMN ${name} ${type}`);
  if (!db.prepare('PRAGMA table_info(people)').all().some(c => c.name === 'shown')) db.exec("ALTER TABLE people ADD COLUMN shown TEXT NOT NULL DEFAULT ''"); // from 2.1
  seed(db, files, seedDir);
  tidy(db, files);
  return { db, files };
}

// Uploads that a restart broke off, and files whose project was gone before they could be deleted
function tidy(db, files) {
  const used = new Set(db.prepare('SELECT cover AS f FROM projects UNION SELECT apk_file FROM projects UNION SELECT file FROM shots').all().map(r => r.f));
  for (const name of readdirSync(files)) if (/^(upload-)?[0-9a-f]{16}(\.\w+)?$/.test(name) && !used.has(name)) rmSync(join(files, name), { force: true });
}

// The first start adds the projects in seed/projects.json, if there is such a folder (the tests bring one). Later starts never touch the data.
function seed(db, files, seedDir) {
  const file = seedDir && join(seedDir, 'projects.json');
  if (!file || !existsSync(file) || db.prepare("SELECT 1 FROM meta WHERE key = 'seeded'").get()) return;
  const add = db.prepare(`INSERT INTO projects
    (name, summary, description, status, people, version, url, stack, repo, apk_url, cover, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const post = db.prepare('INSERT INTO updates (project_id, at, title, body, who) VALUES (?, ?, ?, ?, ?)');
  const now = Date.now();
  for (const p of JSON.parse(readFileSync(file, 'utf8'))) {
    if (p.cover) copyFileSync(join(seedDir, p.cover), join(files, p.cover));
    const { lastInsertRowid } = add.run(p.name, p.summary ?? '', p.description ?? '', p.status ?? 'idea', p.people ?? '',
      p.version ?? '', p.url ?? '', p.stack ?? '', p.repo ?? '', p.apkUrl ?? '', p.cover ?? null, now, now);
    for (const u of p.updates ?? []) post.run(lastInsertRowid, Date.parse(u.at), u.title, u.body ?? '', u.who ?? '');
  }
  db.prepare("INSERT INTO meta VALUES ('seeded', '1')").run();
}
