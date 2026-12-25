// Runs as a service of its own, without any network: it is the only part that can reach Docker, and nobody can reach it.
// It writes down which containers run, and the API reads that file. Environment variables of containers are never written.
import { request } from 'node:http';
import { renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function ask(socketPath, path) {
  return new Promise((done, failed) => {
    const req = request({ socketPath, path, timeout: 10_000 }, res => {
      const parts = [];
      res.on('data', c => parts.push(c)).on('error', failed).on('end', () => {
        if (res.statusCode !== 200) return failed(new Error(`Docker answered ${res.statusCode}`));
        try { done(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch (e) { failed(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Docker does not answer'))).on('error', failed).end();
  });
}

export async function collect(socketPath) {
  const stacks = new Map();
  for (const { Id, Labels } of await ask(socketPath, '/containers/json?all=1')) {
    const stack = Labels?.['com.docker.compose.project'];
    if (!stack || Labels['com.docker.compose.oneoff'] === 'True') continue;
    const x = await ask(socketPath, `/containers/${Id}/json`).catch(() => null); // removed in the meantime
    if (!x) continue;
    const restart = x.HostConfig?.RestartPolicy?.Name || 'no', state = x.State.Status;
    if (state === 'exited' && x.State.ExitCode === 0 && ['no', 'on-failure'].includes(restart)) continue; // a job that did its work, such as a migration
    const since = Date.parse(state === 'running' ? x.State.StartedAt : x.State.FinishedAt);
    stacks.set(stack, [...stacks.get(stack) ?? [], {
      name: Labels['com.docker.compose.service'] ?? x.Name.slice(1), image: x.Config.Image, state, restarts: x.RestartCount ?? 0,
      since: since > 0 ? since : Date.parse(x.Created), // Docker writes the year 1 for "never"
      ports: [...new Set(Object.values(x.NetworkSettings?.Ports ?? {}).flatMap(p => p ?? []).map(p => `${p.HostIp}:${p.HostPort}`))],
    }]);
  }
  return [...stacks].map(([name, containers]) => ({ name, containers: containers.sort((a, b) => a.name.localeCompare(b.name)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const socket = process.env.DOCKER_SOCKET || '/var/run/docker.sock', file = process.env.STATUS_FILE || '/status/containers.json';
  let last = '';
  const run = async () => {
    try {
      writeFileSync(`${file}.new`, JSON.stringify({ at: Date.now(), stacks: await collect(socket) }), { mode: 0o644 });
      renameSync(`${file}.new`, file); // the API never sees half a file
      if (last !== 'ok') console.log('Container status is being written.');
      last = 'ok';
    } catch (e) { if (last !== e.message) console.error(last = e.message); }
    setTimeout(run, 15_000);
  };
  run();
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
}
