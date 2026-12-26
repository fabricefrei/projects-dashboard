// Ein nachgebautes GitHub mit zwei Repos: test/offen (öffentlich) und test/privat (nur mit Token).
// Der Test ändert Inhalte, oder legt ein neues Repo an, mit PUT /_test/REPO (und löscht es mit DELETE): { "files": { "pfad": "base64" }, "private": …, "apk": …, "down": … }
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const repo = isPrivate => ({ private: isPrivate, files: {}, apk: null, down: false, head: 1, at: '2026-12-24T10:00:00Z' });
const repos = { offen: repo(false), privat: repo(true) };
const sha = b => createHash('sha1').update(b).digest('hex');
const read = async req => { const parts = []; for await (const c of req) parts.push(c); return JSON.parse(Buffer.concat(parts).toString('utf8')); };

createServer(async (req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]), json = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const set = /^\/_test\/(\w+)$/.exec(path);
  if (set && req.method === 'PUT') { Object.assign(repos[set[1]] ??= repo(true), await read(req)); repos[set[1]].head++; return json(200, {}); }
  if (set && req.method === 'DELETE') { delete repos[set[1]]; return json(200, {}); }
  if (path === '/user/repos') return req.headers.authorization === 'Bearer nur-ein-test' ? json(200, Object.entries(repos).map(([name, r]) => ({ full_name: `test/${name}`, private: r.private }))) : json(401, {});
  const m = /^\/repos\/test\/(\w+)(?:\/(.*))?$/.exec(path), r = m && repos[m[1]], rest = m?.[2] ?? '';
  if (r?.down) return json(500, {});
  if (!r || (r.private && req.headers.authorization !== 'Bearer nur-ein-test')) return json(404, {});
  if (!rest) return json(200, { private: r.private });
  if (rest === 'commits') return json(200, [{ sha: `head-${r.head}`, commit: { message: `Änderung ${r.head}\n\nmehr dazu`, committer: { date: r.at } } }]);
  const self = `http://${req.headers.host}/repos/test/${m[1]}`, apk = r.apk && Buffer.from(r.apk, 'base64');
  if (rest === 'releases') return json(200, apk ? [{ draft: false, tag_name: 'v1', assets: [{ id: 1, name: 'app.apk', size: apk.length, updated_at: r.at, url: `${self}/releases/assets/1`, browser_download_url: `${self}/releases/assets/1` }] }] : []);
  if (rest === 'releases/assets/1' && apk) return res.end(apk);
  const file = rest.startsWith('contents/') && r.files[rest.slice(9)], bytes = file && Buffer.from(file, 'base64');
  if (!bytes) return json(404, {});
  if (/raw/.test(req.headers.accept)) return res.end(bytes);
  json(200, { type: 'file', sha: sha(bytes), encoding: 'base64', content: bytes.toString('base64') });
}).listen(8092, () => console.log('GitHub-Nachbau auf 8092'));
