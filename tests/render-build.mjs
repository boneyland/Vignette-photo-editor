// Runs the static site's buildCommand from render.yaml into a temporary folder and checks what Render would publish:
// every file the page loads (index.html, JS imports, workers and new URL(…) paths, CSS url(), the manifest's icons) and the service worker precaches is there, relay.json is valid JSON naming the relay (or
// absent when RELAY_URL is empty), and a RELAY_URL that would break the JSON stops the build.  node tests/render-build.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, ok, info) => {
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || info == null ? '' : '  ' + info));
  if (!ok) failures++;
};

const yaml = fs.readFileSync(path.join(ROOT, 'render.yaml'), 'utf8');
const cmd = (/^\s*buildCommand:\s*(rm -rf public.+)$/m.exec(yaml) || [])[1];
check('render.yaml has the static site build command', !!cmd);
// the build filter lists each name the build copies (a folder as name/**), so a change to anything published triggers a deploy
const copied = ((/\bcp -R ([^&]+?) public\//.exec(cmd || '') || [, ''])[1] || '').split(/\s+/).filter(Boolean);
const filter = [...(/^\s*buildFilter:\s*\n\s*paths:\s*\n((?:\s*- .+\n)+)/m.exec(yaml) || [, ''])[1].matchAll(/- (\S+)/g)].map(m => m[1]);
const unfiltered = copied.filter(f => !filter.includes(fs.statSync(path.join(ROOT, f)).isDirectory() ? f + '/**' : f));
check('the build filter names every file and folder the build command copies', copied.length > 5 && unfiltered.length === 0, unfiltered.join(', '));
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const precache = [...(/const PRECACHE = \[([^\]]*)\]/.exec(sw) || [, ''])[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './');
check('sw.js lists files to precache', precache.length > 20, precache.length);
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const loaded = [...html.matchAll(/(?:src|href)="([^"#?:]+)"/g)].map(m => m[1]).filter(f => !f.startsWith('/'));
// files the page's files refer to, found by a regex scan of what we ship (a path counts when it is a literal that exists in the repo; routes such as api/photos do not)
const rel = p => path.relative(ROOT, p).split(path.sep).join('/');
const walk = d => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]));
const refs = (file, text, re, base) =>
  [...text.matchAll(re)]
    .map(m => m[1])
    .filter(r => r && !/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(r))
    .map(r => rel(path.resolve(path.join(ROOT, base ?? path.dirname(file)), r.split(/[?#]/)[0])))
    .filter(f => !f.startsWith('..') && fs.existsSync(path.join(ROOT, f)) && fs.statSync(path.join(ROOT, f)).isFile());
const found = [];
for (const f of [...walk('js'), ...walk('agent'), 'sw.js'].filter(f => f.endsWith('.js'))) {
  const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
  found.push(...refs(f, t, /(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)); // static and literal dynamic imports, relative to the file
  found.push(...refs(f, t, /new Worker\(\s*['"]([^'"]+)['"]/g));
  found.push(...refs(f, t, /new URL\(\s*['"]([^'"]+)['"]\s*,\s*(?:document\.baseURI|location\.href|self\.location\.href|self\.registration\.scope)/g, '.')); // relative to the page
  found.push(...refs(f, t, /new URL\(\s*['"](\.\.?\/[^'"]+)['"]\s*,\s*import\.meta\.url/g));
}
for (const f of walk('css').filter(f => f.endsWith('.css')))
  found.push(...refs(f, fs.readFileSync(path.join(ROOT, f), 'utf8'), /url\(\s*['"]?([^'")]+)['"]?\s*\)/g));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'));
found.push(
  ...refs('manifest.webmanifest', JSON.stringify((manifest.icons || []).concat(manifest.screenshots || [], manifest.shortcuts || [])), /"src":"([^"]+)"/g, '.'),
);
const referenced = [...new Set(found)];
check(
  'the scan of JS, CSS and the manifest finds the files they refer to',
  referenced.length > 40 && referenced.includes('js/formats-worker.js') && referenced.includes('icons/icon-512.png'),
  referenced.length,
);

function build(relayUrl, commit = '') {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'vignette-render-'));
  // the command is written for Render's checkout, where the output folder is ./public: point it at the temp folder
  const r = spawnSync('sh', ['-c', cmd.replace(/\bpublic\b/g, out + '/public')], {
    cwd: ROOT,
    env: { ...process.env, RELAY_URL: relayUrl, RENDER_GIT_COMMIT: commit },
    encoding: 'utf8',
  });
  return { dir: out + '/public', status: r.status, err: r.stderr, done: () => fs.rmSync(out, { recursive: true, force: true }) };
}
const URL_OK = 'https://vignette-relay.onrender.com';
let b = build(URL_OK);
try {
  check('the build succeeds', b.status === 0, b.err);
  const missing = [...new Set([...precache, ...loaded, ...referenced])].filter(f => !fs.existsSync(path.join(b.dir, f)));
  check('every precached file and every file the page, its scripts, styles and manifest refer to is published', missing.length === 0, missing.join(', '));
  check('sw.js itself is published', fs.existsSync(path.join(b.dir, 'sw.js')));
  let rj;
  try {
    rj = JSON.parse(fs.readFileSync(path.join(b.dir, 'relay.json'), 'utf8'));
  } catch {}
  check('relay.json is valid JSON naming the relay', rj && rj.url === URL_OK, JSON.stringify(rj));
  const allowed = new Set([...(/\bcp -R ([^&]+?) public\//.exec(cmd) || [, ''])[1].split(/\s+/), 'relay.json']);
  const extra = fs.readdirSync(b.dir).filter(f => !allowed.has(f));
  check(
    'nothing but the files the build command names is published (not photos, exports, node_modules, tests, relay, docs)',
    allowed.size > 5 && extra.length === 0,
    extra.join(', '),
  );
} finally {
  b.done();
}
b = build('');
try {
  check('with an empty RELAY_URL the build succeeds and has no relay.json', b.status === 0 && !fs.existsSync(path.join(b.dir, 'relay.json')), b.err);
} finally {
  b.done();
}
const SHA = '0123456789abcdef0123456789abcdef01234567';
for (const [commit, want] of [
  [SHA, html.replace('<meta name="commit" content="">', `<meta name="commit" content="${SHA}">`)],
  ['', html],
  ['"><script>', html],
]) {
  b = build(URL_OK, commit);
  try {
    const got = b.status === 0 && fs.readFileSync(path.join(b.dir, 'index.html'), 'utf8');
    check('index.html names the commit only when it is a hash: ' + (commit || '(none)'), got === want && (commit !== SHA || got !== html), b.err);
  } finally {
    b.done();
  }
}
for (const bad of ['https://x.example/"}', 'https://x.example/%s', 'https://x.example/a b']) {
  b = build(bad);
  try {
    check('a RELAY_URL that would break the JSON stops the build: ' + bad, b.status !== 0 && !fs.existsSync(path.join(b.dir, 'relay.json')), b.status);
  } finally {
    b.done();
  }
}
console.log(failures ? failures + ' failed' : 'all passed');
process.exit(failures ? 1 : 0);
