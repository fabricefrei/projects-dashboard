// Asks each project's address whether it answers.
// Results stay in memory: they are cheap to ask for again after a restart.
export function startOnlineChecks(db, { every = 60_000, retryAfter = 1500, timeout = 8000 } = {}) {
  const results = new Map(); // project id -> { key, up, at }
  const all = () => db.prepare('SELECT id, url, check_url FROM projects').all();

  async function answers(url) {
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeout) });
      await res.body?.cancel();
      return res.status < 500;
    } catch { return false; }
  }

  async function check(p) {
    const key = p.check_url || p.url;
    if (!key) return void results.delete(p.id);
    let up = await answers(key);
    if (!up) { await new Promise(r => setTimeout(r, retryAfter)); up = await answers(key); } // one hiccup is not an outage
    results.set(p.id, { key, up, at: Date.now() });
  }

  const run = () => Promise.all(all().map(check));
  run();
  const timer = setInterval(run, every);
  return {
    of(p) { const r = results.get(p.id); return r && r.key === (p.check_url || p.url) ? r : null; },
    async refresh(id) { const p = all().find(x => x.id === id); if (p) await check(p); },
    stop() { clearInterval(timer); },
  };
}
