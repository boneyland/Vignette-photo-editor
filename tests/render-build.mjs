// Runs the static site's buildCommand from render.yaml into a temporary folder and checks what Render would publish:
// every file the page loads and the service worker precaches is there, relay.json is valid JSON naming the relay (or
// absent when RELAY_URL is empty), and a RELAY_URL that would break the JSON stops the build.  node tests/render-build.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, ok, info) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || info == null ? '' : '  ' + info)); if (!ok) failures++; };

const yaml = fs.readFileSync(path.join(ROOT, 'render.yaml'), 'utf8');
const cmd = (/^\s*buildCommand:\s*(rm -rf public.+)$/m.exec(yaml) || [])[1];
check('render.yaml has the static site build command', !!cmd);
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const precache = [...(/const PRECACHE = \[([^\]]*)\]/.exec(sw) || [, ''])[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './');
check('sw.js lists files to precache', precache.length > 20, precache.length);
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const loaded = [...html.matchAll(/(?:src|href)="([^"#?:]+)"/g)].map(m => m[1]).filter(f => !f.startsWith('/'));

function build(relayUrl) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'vignette-render-'));
  // the command is written for Render's checkout, where the output folder is ./public: point it at the temp folder
  const r = spawnSync('sh', ['-c', cmd.replace(/\bpublic\b/g, out + '/public')], { cwd: ROOT, env: { ...process.env, RELAY_URL: relayUrl }, encoding: 'utf8' });
  return { dir: out + '/public', status: r.status, err: r.stderr, done: () => fs.rmSync(out, { recursive: true, force: true }) };
}
const URL_OK = 'https://vignette-relay.onrender.com';
let b = build(URL_OK);
try {
  check('the build succeeds', b.status === 0, b.err);
  const missing = [...new Set([...precache, ...loaded])].filter(f => !fs.existsSync(path.join(b.dir, f)));
  check('every precached file and every file index.html loads is published', missing.length === 0, missing.join(', '));
  check('sw.js itself is published', fs.existsSync(path.join(b.dir, 'sw.js')));
  let rj; try { rj = JSON.parse(fs.readFileSync(path.join(b.dir, 'relay.json'), 'utf8')); } catch {}
  check('relay.json is valid JSON naming the relay', rj && rj.url === URL_OK, JSON.stringify(rj));
  check('nothing the server keeps local is published (photos, exports, node_modules, tests)', ['photos', 'exports', 'node_modules', 'tests', 'relay'].every(d => !fs.existsSync(path.join(b.dir, d))));
} finally { b.done(); }
b = build('');
try {
  check('with an empty RELAY_URL the build succeeds and has no relay.json', b.status === 0 && !fs.existsSync(path.join(b.dir, 'relay.json')), b.err);
} finally { b.done(); }
for (const bad of ['https://x.example/"}', 'https://x.example/%s', 'https://x.example/a b']) {
  b = build(bad);
  try { check('a RELAY_URL that would break the JSON stops the build: ' + bad, b.status !== 0 && !fs.existsSync(path.join(b.dir, 'relay.json')), b.status); } finally { b.done(); }
}
console.log(failures ? failures + ' failed' : 'all passed');
process.exit(failures ? 1 : 0);
