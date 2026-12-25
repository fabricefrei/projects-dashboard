// Misst, wie schnell das Dashboard mit vielen Projekten antwortet. Legt Testprojekte an und räumt sie wieder weg.
const BASE = process.env.BASE ?? 'http://127.0.0.1:18090', N = Number(process.env.N) || 200;
const send = (method, path, body) => fetch(`${BASE}/api/${path}`, { method, headers: { 'X-Dashboard': '1', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then(r => r.json());
const ids = [];
async function measure(name, path, { users = 10, times = 300 } = {}) {
  const took = []; let left = times;
  const start = performance.now();
  await Promise.all(Array.from({ length: users }, async () => {
    while (left-- > 0) { const t = performance.now(), res = await fetch(BASE + path); await res.arrayBuffer(); if (!res.ok) throw new Error(`${path}: ${res.status}`); took.push(performance.now() - t); }
  }));
  took.sort((a, b) => a - b);
  console.log(`${name}: Mitte ${took[took.length >> 1].toFixed(1)} ms, 95 % unter ${took[Math.floor(took.length * .95)].toFixed(1)} ms, ${Math.round(times / (performance.now() - start) * 1000)} pro Sekunde`);
}
try {
  await measure('Seite', '/'); await measure('Stand, wenige Projekte', '/api/state');
  const t = performance.now();
  for (let i = 0; i < N; i++) {
    const { id } = await send('POST', 'projects', { name: `Tempo ${i}`, summary: 'Ein Satz zum Projekt.', description: 'Text. '.repeat(100), status: ['live', 'building', 'idea', 'paused'][i % 4] });
    ids.push(id);
    await send('POST', `projects/${id}/updates`, { title: 'Neu' });
  }
  console.log(`${N} Projekte mit Neuigkeit anlegen: ${((performance.now() - t) / 1000).toFixed(1)} s`);
  await measure(`Stand, ${N} Projekte mehr`, '/api/state');
} finally { for (const id of ids) await send('DELETE', `projects/${id}`); }
