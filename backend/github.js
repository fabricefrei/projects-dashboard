// Reads each project's GitHub repository: last changes, the newest APK among its releases, and the file
// dashboard.json, with which anyone who can push (such as Claude in the cloud) keeps the project current.
const API = 'https://api.github.com';
const MAX_PICTURE = 15 * 1024 * 1024;
export class TooLarge extends Error {}

export function repoPath(url) {
  const m = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url ?? '');
  return m && `${m[1]}/${m[2]}`;
}

export function startGithub(db, { token = '', every, api = API, onFile = () => {}, onPictures = () => {} } = {}) {
  const results = new Map(); // project id -> { repo, hidden, changes, apk }
  // Without a token GitHub allows 60 questions an hour, and each repository takes four
  const interval = every ?? (token ? 5 : 60) * 60_000;
  const all = () => db.prepare("SELECT id FROM projects WHERE repo <> ''").all();
  let stopped = false;
  const row = id => stopped ? undefined : db.prepare("SELECT id, repo, repo_head FROM projects WHERE id = ? AND repo <> ''").get(id);
  const headers = (auth, accept = 'application/vnd.github+json') =>
    ({ Accept: accept, 'User-Agent': 'projects-dashboard', ...(auth ? { Authorization: `Bearer ${token}` } : {}) });

  // null when it does not exist. A refusal with the token, such as a rate limit, must not look like that:
  // without the token GitHub answers "not found" for everything private. sure = false accepts it all the same.
  async function get(path, { accept, timeout = 15_000, sure = true } = {}) {
    let res = null, refused = false;
    for (const auth of token ? [true, false] : [false]) { // a token limited to some repositories may not cover this one
      res = await fetch(`${api}${path}`, { headers: headers(auth, accept), signal: AbortSignal.timeout(timeout) });
      if (res.ok) return res;
      await res.body?.cancel();
      if (![401, 403, 404].includes(res.status)) break;
      refused ||= auth && res.status !== 404;
    }
    if ((res.status === 404 && !(refused && sure)) || res.status === 409) return null; // 409: a repository without commits
    throw new Error(refused ? 'GitHub refuses the token for now' : `GitHub answered ${res.status}`);
  }
  const ask = async (path, options) => (await get(path, options))?.json() ?? null;

  async function read(p) {
    const repo = repoPath(p.repo);
    if (!repo) return void results.delete(p.id);
    const info = await ask(`/repos/${repo}`, { sure: results.get(p.id)?.readable === true });
    const current = () => row(p.id)?.repo === p.repo; // the project may change while GitHub is answering
    if (!info) return void (current() && results.set(p.id, { repo: p.repo, hidden: true, readable: false, changes: [], apk: null }));
    // The file and the pictures are read as of this one commit, so a push in between cannot mix old and new
    const commits = await ask(`/repos/${repo}/commits?per_page=5`), head = commits?.[0]?.sha;
    const [releases, file] = await Promise.all([ask(`/repos/${repo}/releases?per_page=10`), head ? ask(`/repos/${repo}/contents/dashboard.json?ref=${head}`) : null]);
    let apk = null;
    for (const r of releases ?? []) {
      const a = !r.draft && r.assets?.find(x => /\.apk$/i.test(x.name));
      if (a) { apk = { id: a.id, api: a.url, href: a.browser_download_url, size: a.size, at: Date.parse(a.updated_at), tag: r.tag_name }; break; }
    }
    if (!current()) return;
    results.set(p.id, {
      repo: p.repo, hidden: !!info.private, readable: true, apk,
      changes: (commits ?? []).map(c => ({ title: c.commit.message.split('\n')[0].slice(0, 200), at: Date.parse(c.commit.committer?.date) })),
    });
    const content = file?.content && Buffer.from(file.content, 'base64').toString('utf8');
    if (content) onFile(p.id, p.repo, file.sha, content);
    // A picture can change without dashboard.json changing, so look again after every push
    if (head && head !== row(p.id)?.repo_head) await onPictures(p.id, p.repo, head, content, path => picture(repo, path, head));
  }

  // A file from the repository, null when it is not there
  async function picture(repo, path, head) {
    const res = await get(`/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${head}`, { accept: 'application/vnd.github.raw+json', timeout: 60_000 });
    if (!res) return null;
    const parts = []; let size = 0;
    for await (const c of res.body) { size += c.length; if (size > MAX_PICTURE) throw new TooLarge(); parts.push(c); }
    return Buffer.concat(parts);
  }

  async function refresh(id) {
    const p = row(id);
    if (p) try { await read(p); } catch (e) { if (!stopped) console.error(`GitHub, ${p.repo}: ${e.message}`); } // keep what was read before
  }
  let running = false;
  const run = async () => {
    if (running) return; // with many projects or a slow GitHub, one round may outlast the interval
    running = true;
    try { for (const { id } of all()) await refresh(id); } catch (e) { if (!stopped) throw e; } finally { running = false; }
  };
  run();
  const timer = setInterval(run, interval);

  return {
    of(p) { const r = results.get(p.id); return r && r.repo === p.repo ? r : null; },
    refresh,
    // The repositories the token can see, last changed first
    list: async () => token ? (await ask('/user/repos?per_page=100&sort=pushed').catch(() => null) ?? []).map(r => ({ name: r.full_name, hidden: !!r.private })) : [],
    // The APK of a private release, fetched with the dashboard's token
    download: (apk, signal) => fetch(apk.api, { headers: headers(!!token, 'application/octet-stream'), signal }),
    hasToken: !!token,
    stop() { stopped = true; clearInterval(timer); },
  };
}
