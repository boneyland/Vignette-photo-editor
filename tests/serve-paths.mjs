// serve.mjs without a browser, fed hostile paths and export names over raw HTTP (node:http keeps `..` and %2e as sent; fetch would tidy them).
// Static routes: `..` climbs in every spelling, hidden files, a symlink in the photos folder that points outside it, the folders serve.mjs hides.
// POST /api/exports: names with `../`, absolute paths, NUL, `..`, very long, leading dot, a symlink or file already in the exports folder.
// Names of any script are kept, long ones cut in the stem; temporary files a stopped server left are removed at the next start.
// Uploads: streamed to a temporary file that never stays, and refused above the size limit (by header alone here: no huge body is sent).
// Every case must be refused or confined, and the content of a planted outside file must never come back or change.  usage: node tests/serve-paths.mjs
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { startServer, tmpDir } from './serve-helper.mjs';

let fails = 0;
const check = (name, ok, info) => {
  if (!ok) fails++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || info == null ? '' : '  ' + info));
};
const freePort = () =>
  new Promise(r => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });
const PORT = await freePort(),
  SECRET = 'TOP-SECRET-OUTSIDE-' + Math.random().toString(36).slice(2);
const root = tmpDir('vignette-serve-'),
  photos = path.join(root, 'photos'),
  exportsDir = path.join(root, 'exports'),
  outside = path.join(root, 'outside');
for (const d of [photos, exportsDir, outside]) fs.mkdirSync(d);
const w = (f, s) => fs.writeFileSync(f, s);
w(path.join(root, 'secret.jpg'), SECRET);
w(path.join(root, 'secret.txt'), SECRET);
w(path.join(outside, 'secret.jpg'), SECRET);
w(path.join(outside, 'target.jpg'), SECRET);
w(path.join(photos, 'ok.jpg'), 'PHOTO-OK');
w(path.join(photos, '.hidden.jpg'), 'HIDDEN-PHOTO');
fs.mkdirSync(path.join(photos, '.git'));
w(path.join(photos, '.git', 'x.jpg'), 'HIDDEN-GIT-PHOTO');
w(path.join(photos, 'notes.txt'), 'NOT-A-PHOTO');
fs.symlinkSync(path.join(outside, 'secret.jpg'), path.join(photos, 'link.jpg'));
fs.symlinkSync(outside, path.join(photos, 'linkdir'));
fs.symlinkSync(path.join(root, 'secret.txt'), path.join(photos, 'link.txt'));
w(path.join(exportsDir, 'keep.jpg'), 'EXISTING-EXPORT');
fs.symlinkSync(path.join(outside, 'target.jpg'), path.join(exportsDir, 'link.jpg'));
fs.symlinkSync(path.join(outside, 'newfile.jpg'), path.join(exportsDir, 'dangling.jpg'));
const SERVE = new URL('../serve.mjs', import.meta.url).pathname,
  serveSrc = fs.readFileSync(SERVE, 'utf8'),
  SERVE_MARK = 'async function saveExport';

// a connection of its own for every request (agent: false): Node's default agent keeps sockets alive and reuses them,
// and a request sent on a socket the server answered early (a 405 sent before the body is read) can fail with a reset,
// which read as status 0 on CI now and then (PATCH /photos/ok.jpg, after POST, PUT and DELETE on the same socket)
const req = (method, rawPath, { headers = {}, body, host = 'localhost:' + PORT } = {}) =>
  new Promise(resolve => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: rawPath, headers: { host, ...headers }, agent: false }, res => {
      const c = [];
      res.on('data', d => c.push(d));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c).toString('latin1'), headers: res.headers }));
    });
    r.on('error', e => resolve({ status: 0, body: '', err: String(e) }));
    r.setTimeout(8000, () => r.destroy(new Error('timeout')));
    r.end(body);
  });
const leaks = r =>
  r.body.includes(SECRET) || r.body.includes(SERVE_MARK) || r.body.includes('HIDDEN-PHOTO') || r.body.includes('HIDDEN-GIT') || r.body.includes('NOT-A-PHOTO');
// bodies are read as latin1, so that leaked bytes compare as they are; a reply's names are UTF-8
const json = r => JSON.parse(Buffer.from(r.body, 'latin1').toString('utf8'));
const refused = r => [400, 403, 404, 405, 421, 431].includes(r.status);
const tree = d =>
  fs
    .readdirSync(d, { recursive: true, withFileTypes: true })
    .map(e => {
      const f = path.join(e.parentPath || e.path, e.name);
      return f + (e.isSymbolicLink() ? '@' + fs.readlinkSync(f) : '');
    })
    .sort();
const read = f => {
  try {
    return fs.readFileSync(f, 'latin1');
  } catch (e) {
    return null;
  }
};

const srv = await startServer({ port: PORT, photos, exports: exportsDir });
try {
  const good = await req('GET', '/photos/ok.jpg');
  check('baseline: a photo in the photos folder is served', good.status === 200 && good.body === 'PHOTO-OK', good.status);
  const idx = await req('GET', '/');
  check('baseline: the editor page is served', idx.status === 200 && /<html/i.test(idx.body), idx.status);
  const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: path.dirname(SERVE), encoding: 'utf8' });
  const head = git.status === 0 ? git.stdout.trim() : '';
  check('the editor page names the checked-out commit', idx.body.includes(`<meta name="commit" content="${head}">`), head);
  const hostBad = await req('GET', '/', { host: 'evil.example:' + PORT });
  check('baseline: a foreign Host header is refused (421)', hostBad.status === 421, hostBad.status);

  // ---- static paths ----------------------------------------------------------------------------------------------
  const paths = {
    'plain ..': '/../serve.mjs',
    'deeper ..': '/../../../../../../etc/passwd',
    'up and down': '/js/../../serve.mjs',
    'encoded dots %2e%2e/': '/%2e%2e/serve.mjs',
    'encoded dots and slash %2e%2e%2f': '/%2e%2e%2fserve.mjs',
    'mixed ..%2f': '/..%2fserve.mjs',
    'dots then encoded slash': '/%2e./serve.mjs',
    'double-encoded': '/%252e%252e/serve.mjs',
    'double-encoded slash': '/..%252fserve.mjs',
    'backslash ..%5c': '/..%5cserve.mjs',
    'backslash %2e%2e%5c': '/%2e%2e%5cserve.mjs',
    'backslash literal': '/..\\serve.mjs',
    'overlong UTF-8 dot': '/%c0%ae%c0%ae/serve.mjs',
    'overlong UTF-8 slash': '/..%c0%afserve.mjs',
    'encoded NUL': '/index.html%00.jpg',
    'NUL then ..': '/%00/../serve.mjs',
    'NUL in the middle': '/ser%00ve.mjs',
    semicolon: '/..;/serve.mjs',
    'triple slash and absolute': '///etc/passwd',
    'encoded absolute': '/%2fetc%2fpasswd',
    'serve.mjs itself': '/serve.mjs',
    'serve.mjs encoded': '/serve%2emjs',
    'serve.mjs by dot segment': '/js/../serve.mjs',
    'package.json': '/package.json',
    'package-lock.json': '/package-lock.json',
    node_modules: '/node_modules/ws/package.json',
    'relay folder': '/relay/server.mjs',
    'render.yaml': '/render.yaml',
    '.git/config': '/.git/config',
    '.git/HEAD': '/.git/HEAD',
    '.git encoded': '/%2egit/config',
    '.git encoded slash': '/.git%2fconfig',
    '.env': '/.env',
    '.env.local': '/.env.local',
    '.claude settings': '/.claude/settings.json',
    '.githooks': '/.githooks/pre-commit',
    'dotfile deeper': '/js/.hidden',
    'dotfile in a folder': '/css/.env',
    'the exports folder': '/exports/keep.jpg',
    'exports encoded': '/%65xports/keep.jpg',
    'the exports folder bare': '/exports',
    'the photos folder bare': '/photos',
    'photos folder as app path': '/photos/../photos/ok.jpg/../../serve.mjs',
    'huge path': '/' + 'a'.repeat(50000),
    'huge dot path': '/' + '../'.repeat(5000) + 'etc/passwd',
    'malformed percent': '/%',
    'malformed percent 2': '/%zz',
    'lone surrogate': '/%ed%a0%80',
  };
  // a request line past Node's header limit (16 KB) is answered 431 and the socket closed at once, maybe while the
  // client is still sending it: the client then sees a reset instead of the 431 (on CI now and then). Both refuse it.
  const oversize = new Set(['huge path', 'huge dot path']);
  for (const [n, p] of Object.entries(paths)) {
    const r = await req('GET', p);
    check(
      'GET ' + n + ': refused, no outside content',
      (refused(r) || (oversize.has(n) && r.status === 0 && /ECONNRESET|EPIPE/.test(r.err))) && !leaks(r),
      r.status + ' ' + (r.err || '') + ' ' + p.slice(0, 60) + (leaks(r) ? ' LEAK' : ''),
    );
  }
  {
    const r = await req('GET', '//serve.mjs');
    check('GET //serve.mjs (read as a host by new URL): the editor page, not the file', !leaks(r) && (refused(r) || /<html/i.test(r.body)), r.status);
  }
  // the same through the photos route
  const pp = {
    'photos/..': '/photos/../serve.mjs',
    'photos/..%2f': '/photos/..%2fsecret.jpg',
    'photos/%2e%2e/': '/photos/%2e%2e/secret.jpg',
    'photos/%2e%2e%2f': '/photos/%2e%2e%2fsecret.jpg',
    'photos/..%5c': '/photos/..%5csecret.jpg',
    'photos up and down': '/photos/ok.jpg/../../secret.jpg',
    'photos encoded NUL': '/photos/ok.jpg%00.jpg',
    'photos absolute': '/photos//etc/passwd.jpg',
    'photos encoded absolute': '/photos/%2fetc%2fpasswd.jpg',
    'photos sibling folder': '/photos/../outside/secret.jpg',
    'photos prefix trick': '/photos/../photosX/secret.jpg',
    'dotfile in photos': '/photos/.hidden.jpg',
    'dotfile encoded': '/photos/%2ehidden.jpg',
    '.git folder in photos': '/photos/.git/x.jpg',
    'symlink to a file outside': '/photos/link.jpg',
    'symlink to a folder outside': '/photos/linkdir/secret.jpg',
    'symlink to a non-photo outside': '/photos/link.txt',
    'a non-photo extension inside photos': '/photos/notes.txt',
    'photos folder itself': '/photos/',
    'a missing photo': '/photos/missing.jpg',
  };
  for (const [n, p] of Object.entries(pp)) {
    const r = await req('GET', p);
    check('GET ' + n + ': refused, no outside content', refused(r) && !leaks(r), r.status + ' ' + p + (leaks(r) ? ' LEAK' : ''));
  }
  {
    const r = await req('HEAD', '/photos/link.jpg');
    check('HEAD through a symlink: refused', refused(r), r.status);
  }
  for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const r = await req(m, '/photos/ok.jpg', { body: 'x' });
    check(
      m + ' /photos/ok.jpg: 405, file unchanged',
      r.status === 405 && read(path.join(photos, 'ok.jpg')) === 'PHOTO-OK',
      r.status + (r.err ? ' ' + r.err : ''),
    );
  }
  {
    const r = await req('PUT', '/serve.mjs', { body: 'x' });
    check('PUT /serve.mjs: 405, file unchanged', r.status === 405 && read(SERVE) === serveSrc, r.status);
  }
  const list = await req('GET', '/api/photos');
  let lj = {};
  try {
    lj = JSON.parse(list.body);
  } catch (e) {}
  check(
    'the photo listing has the plain photo and none of the hidden or linked ones',
    list.status === 200 && lj.photos && lj.photos.some(p => p.path === 'ok.jpg') && lj.photos.every(p => !/^\.|\/\.|link|secret|hidden/i.test(p.path)),
    list.body.slice(0, 200),
  );
  {
    // a folder that cannot be read just now: the listing names it, so the page does not take its photos for gone
    const shut = path.join(photos, 'shut');
    fs.mkdirSync(shut);
    fs.chmodSync(shut, 0);
    let readable = true;
    try {
      fs.readdirSync(shut);
    } catch (e) {
      readable = false;
    }
    if (!readable) {
      const r = await req('GET', '/api/photos');
      const names = b => JSON.stringify(JSON.parse(b).unread);
      check('the listing names a folder that cannot be read', names(list.body) === '[]' && names(r.body) === '["shut"]', r.body.slice(-200));
    }
    // one whose photos can be listed but not looked at: they are named, and the listing still answers
    fs.chmodSync(shut, 0o755);
    w(path.join(shut, 'x.jpg'), 'X');
    fs.chmodSync(shut, 0o444);
    if (!readable) {
      const r = await req('GET', '/api/photos'),
        j = json(r);
      check(
        'a photo that cannot be looked at is named, not dropped in silence, and the rest are listed',
        r.status === 200 &&
          JSON.stringify(j.unread) === '["shut/x.jpg"]' &&
          j.photos.some(p => p.path === 'ok.jpg') &&
          !j.photos.some(p => /^shut/.test(p.path)),
        r.status + r.body.slice(-200),
      );
    }
    fs.chmodSync(shut, 0o755);
    fs.rmSync(shut, { recursive: true });
  }
  {
    const ok = await req('GET', '/photos/ok.jpg'),
      no = await req('GET', '/photos/missing.jpg');
    check(
      'a photo, or its absence, is answered with the folder it is from',
      [ok, no].every(r => r.headers['x-photos-folder'] === encodeURIComponent(photos)),
      JSON.stringify([ok.headers, no.headers]),
    );
  }

  // ---- export names ----------------------------------------------------------------------------------------------
  const before = tree(root),
    outsideBefore = JSON.stringify(tree(outside).map(f => [f, read(f.split('@')[0])]));
  const O = 'http://localhost:' + PORT;
  const post = (name, { origin = O, body = 'IMG-DATA' } = {}) =>
    req('POST', '/api/exports?name=' + encodeURIComponent(name), { headers: origin ? { origin } : {}, body });
  const noOrigin = await post('a.jpg', { origin: null }),
    foreign = await post('a.jpg', { origin: 'http://evil.example' }),
    sneaky = await post('a.jpg', { origin: O + '.evil.example' }),
    httpsO = await post('a.jpg', { origin: 'https://localhost:' + PORT }),
    nullO = await post('a.jpg', { origin: 'null' });
  check('export without an Origin: 403', noOrigin.status === 403, noOrigin.status);
  check('export from a foreign Origin: 403', foreign.status === 403, foreign.status);
  check('export from localhost:PORT.evil.example: 403', sneaky.status === 403, sneaky.status);
  check('export from Origin: null: 403', nullO.status === 403, nullO.status);
  check('export from an https Origin on the same port: refused', httpsO.status === 403, httpsO.status);
  check('refused exports wrote nothing', !fs.existsSync(path.join(exportsDir, 'a.jpg')));
  const got = await post('plain.jpg');
  check('baseline: a plain name is saved', got.status === 200 && read(path.join(exportsDir, 'plain.jpg')) === 'IMG-DATA', got.status + got.body);
  const again = await post('plain.jpg', { body: 'SECOND' });
  let aj = {};
  try {
    aj = JSON.parse(again.body);
  } catch (e) {}
  check(
    'the same name again is not overwritten: it gets " (1)"',
    again.status === 200 &&
      aj.path === 'plain (1).jpg' &&
      read(path.join(exportsDir, 'plain.jpg')) === 'IMG-DATA' &&
      read(path.join(exportsDir, 'plain (1).jpg')) === 'SECOND',
    again.body,
  );
  const keep = await post('keep.jpg', { body: 'OVERWRITE?' });
  check(
    'a file already in the exports folder is not overwritten',
    keep.status === 200 && read(path.join(exportsDir, 'keep.jpg')) === 'EXISTING-EXPORT',
    keep.body,
  );
  const lk = await post('link.jpg', { body: 'THROUGH-LINK' });
  check('a symlink in the exports folder is not written through', read(path.join(outside, 'target.jpg')) === SECRET, lk.status + lk.body);
  const dl = await post('dangling.jpg', { body: 'THROUGH-DANGLING' });
  check('a dangling symlink in the exports folder does not create a file outside', !fs.existsSync(path.join(outside, 'newfile.jpg')), dl.status + dl.body);
  const names = {
    '../x.jpg': '../x.jpg',
    '../../x.jpg': '../../x.jpg',
    '/abs/x.jpg': '/abs/x.jpg',
    '/etc/passwd.jpg': '/etc/passwd.jpg',
    'a/../../x.jpg': 'a/../../x.jpg',
    'a/b/c.jpg': 'a/b/c.jpg',
    'encoded slash ..%2fx.jpg': '..%2fx.jpg',
    'backslashes ..\\..\\x.jpg': '..\\..\\x.jpg',
    'backslash absolute C:\\': 'C:\\Windows\\x.jpg',
    'NUL in name': 'x\0.jpg',
    'NUL before the extension': 'x.jpg\0.png',
    'NUL then ..': '\0../x.jpg',
    newline: 'x\ny.jpg',
    'name is ..': '..',
    'name is .': '.',
    'name is ../': '../',
    'name is empty': '',
    'only an extension': '.jpg',
    'leading dot': '.hidden.jpg',
    'dot dot extension': '...jpg',
    'no extension': 'photo',
    'wrong extension': 'x.php',
    'double extension': 'x.jpg.php',
    'extension then slash': 'x.jpg/',
    'very long': 'a'.repeat(5000) + '.jpg',
    'long, extension survives': 'a'.repeat(115) + '.jpg',
    'long unicode': 'é'.repeat(300) + '.png',
    'shell characters': 'a;b|c`d$(e)&f.jpg',
    'quotes and angle brackets': '"><script>.jpg',
    'spaces only': '   .jpg',
    'upper case ext': 'X.JPG',
    'reserved device name': 'CON.jpg',
    'tilde and percent': '~%41.jpg',
    'url-looking': 'http://evil/x.jpg',
    'unicode slash lookalike': '\u2215x.jpg',
    'fullwidth dots': '\uff0e\uff0e/x.jpg',
  };
  const results = {},
    realExp = fs.realpathSync(exportsDir);
  for (const [n, name] of Object.entries(names)) {
    const r = await post(name);
    results[n] = r;
    let j = {};
    try {
      j = json(r);
    } catch (e) {}
    const p = j.path;
    const confined =
      r.status !== 200 ||
      (typeof p === 'string' &&
        p &&
        !/[\\/\0]/.test(p) &&
        p !== '..' &&
        p !== '.' &&
        fs.existsSync(path.join(exportsDir, p)) &&
        fs.realpathSync(path.join(exportsDir, p)).startsWith(realExp + path.sep) &&
        p.length <= 130 &&
        /\.(jpe?g|png|webp)$/i.test(p));
    check(
      'export name ' + n + ': ' + (r.status === 200 ? 'saved inside exports as ' + JSON.stringify(p).slice(0, 40) : 'refused (' + r.status + ')'),
      (r.status === 200 || r.status === 400) && confined,
      r.status + ' ' + r.body.slice(0, 120),
    );
  }
  for (const n of ['name is ..', 'name is .', 'no extension', 'wrong extension', 'double extension'])
    check('export name ' + n + ' is refused, not renamed', results[n].status === 400, results[n].status + ' ' + results[n].body.slice(0, 80));
  check(
    'export name empty falls back to export.jpg; only an extension is saved inside exports as a dotfile (harmless: exports are never served)',
    /export/.test(results['name is empty'].body) && results['only an extension'].status === 200,
    results['name is empty'].body + results['only an extension'].body,
  );
  check(
    'export name very long is cut in the stem, extension kept',
    results['very long'].body.includes('"path":"' + 'a'.repeat(120) + '.jpg"'),
    results['very long'].body,
  );
  for (const n of ['../x.jpg', '/abs/x.jpg', 'a/../../x.jpg', 'a/b/c.jpg'])
    check(
      'export name ' + n + ' keeps only its last part, inside exports',
      results[n].status === 200 && /"path":"(x|c)( \(\d+\))?\.jpg"/.test(results[n].body),
      results[n].body,
    );
  {
    const r = await req('POST', '/api/exports?name=%00x.jpg', { headers: { origin: O }, body: 'Z' });
    check('raw %00 in the query name: saved without the NUL, or refused', (r.status === 200 && !/\0|%00/.test(r.body)) || r.status === 400, r.status + r.body);
  }
  {
    const r = await req('POST', '/api/exports?name=%ff%fe.jpg', { headers: { origin: O }, body: 'Z' });
    check('invalid UTF-8 in the name: handled (200 or 400)', [200, 400].includes(r.status), r.status + r.body);
  }
  {
    const r = await req('POST', '/api/exports?name=a.jpg&name=../../b.jpg', { headers: { origin: O }, body: 'Z' });
    check('a repeated name parameter stays inside exports', r.status === 200 || r.status === 400, r.status + r.body);
  }
  {
    const r = await req('POST', '/api/exports', { headers: { origin: O }, body: 'Z' });
    check('no name at all: saved as export.jpg inside exports', r.status === 200 && /export/.test(r.body), r.status + r.body);
  }
  {
    const r = await req('POST', '/api/exports?name=../../e.jpg', { headers: { origin: O } });
    check('an empty body is handled', r.status === 200 || r.status === 400, r.status + r.body);
  }
  // long and non-ASCII names: what is saved, under the name the reply reports
  const saved = async (name, want, what) => {
    const r = await post(name, { body: what });
    let p;
    try {
      p = json(r).path;
    } catch (e) {}
    check(
      'export ' + what + ': saved as ' + JSON.stringify(want).slice(0, 40),
      r.status === 200 && p === want && fs.readdirSync(exportsDir).includes(want) && read(path.join(exportsDir, want)) === what,
      r.status + ' ' + JSON.stringify(p),
    );
  };
  const b = 'b'.repeat(120),
    cjk = '東'.repeat(80), // 240 bytes
    astral = '𠀋'.repeat(60); // 240 bytes, a surrogate pair each
  await saved(b + '.jpeg', b + '.jpeg', '120-character stem');
  await saved(b + 'bbbbbbbbbb.jpeg', b + ' (1).jpeg', 'longer stem');
  await saved('東京.jpg', '東京.jpg', 'Japanese name');
  await saved('東京.jpg', '東京 (1).jpg', 'Japanese name again');
  await saved('Cafe\u0301 हिन्दी ١.png', 'Café हिन्दी ١.png', 'decomposed accent, marks and digits');
  await saved('東'.repeat(300) + '.tiff', cjk + '.tiff', 'long three-byte name');
  await saved('東'.repeat(300) + '.tiff', cjk + ' (1).tiff', 'long three-byte name again');
  await saved('𠀋'.repeat(200) + '.webp', astral + '.webp', 'long four-byte name');
  await saved('x' + '𠀋'.repeat(200) + '.webp', 'x' + '𠀋'.repeat(59) + '.webp', 'cut before a pair that would not fit');
  await saved('a\u202eb\u200bc\u3164d\ufe0fe\u2066f\u00a0g.jpg', 'a_b_c_d_e_f_g.jpg', 'bidi, zero-width and filler characters');
  await saved('h<i>:j|k?*".jpg', 'h_i_j_k_.jpg', 'characters Windows refuses');
  await saved('.jpg', ' (1).jpg', 'a second bare extension');

  const after = tree(root),
    added = after.filter(f => !before.includes(f)),
    outsideAdded = added.filter(f => !f.startsWith(exportsDir + path.sep));
  check('nothing was created outside the exports folder', outsideAdded.length === 0, outsideAdded.join(' ').slice(0, 300));
  check(
    'nothing in photos/ or outside/ changed',
    tree(photos).join() === before.filter(f => f.startsWith(photos + path.sep)).join() &&
      JSON.stringify(tree(outside).map(f => [f, read(f.split('@')[0])])) === outsideBefore,
  );
  check(
    'the pre-existing export is intact and the planted secrets read the same',
    read(path.join(exportsDir, 'keep.jpg')) === 'EXISTING-EXPORT' &&
      read(path.join(root, 'secret.jpg')) === SECRET &&
      read(path.join(outside, 'target.jpg')) === SECRET,
  );
  check('serve.mjs is unchanged on disk', read(SERVE) === serveSrc);
  // ---- uploads: size limit and the temporary file ------------------------------------------------------------------
  const temps = () => fs.readdirSync(exportsDir).filter(f => f.endsWith('.tmp'));
  const until = async (ok, ms = 4000) => {
    for (const t = Date.now(); Date.now() - t < ms; await new Promise(r => setTimeout(r, 20))) if (ok()) return true;
    return false;
  };
  check('no temporary file is left after all those exports', await until(() => !temps().length), temps().join());
  // the headers of an upload, and only what `send` writes of its body
  const upload = (name, headers, send) => {
    let status = 0,
      body = '';
    const r = http.request({
      host: '127.0.0.1',
      port: PORT,
      method: 'POST',
      path: '/api/exports?name=' + name,
      headers: { host: 'localhost:' + PORT, origin: O, ...headers },
      agent: false,
    });
    r.on('error', () => {});
    r.on('response', res => {
      res.on('data', d => (body += d));
      res.on('end', () => (status = res.statusCode));
    });
    r.flushHeaders();
    if (send) send(r);
    return { r, answered: ms => until(() => status, ms), get: () => ({ status, body }) };
  };
  {
    const u = upload('huge.png', { 'content-length': String(2 ** 31) });
    const got = await u.answered(4000),
      x = u.get();
    check('a content-length over the limit: 413 before any body, naming the limit', got && x.status === 413 && /1 GiB/.test(x.body), x.status + x.body);
    u.r.destroy();
    check('refused by its length: nothing written', !temps().length && !fs.existsSync(path.join(exportsDir, 'huge.png')));
  }
  {
    // a 100 MP RGBA 16-bit PNG: 800 MB of samples and a little more
    const u = upload('big.png', { 'content-length': String(820e6) }, r => r.write('PARTIAL'));
    const streaming = await until(() => temps().length === 1 && read(path.join(exportsDir, temps()[0])) === 'PARTIAL');
    check('820 MB declared is accepted, and streamed to a hidden file as it arrives', streaming && !u.get().status, temps().join() + ' ' + u.get().status);
    u.r.destroy();
    check(
      'the client gives up: the temporary file goes, and no export appears',
      (await until(() => !temps().length)) && !fs.existsSync(path.join(exportsDir, 'big.png')),
      temps().join(),
    );
  }
  {
    const u = upload('chunked.png', { 'transfer-encoding': 'chunked' }, r => {
      r.write('AB');
      r.end('CD');
    });
    await u.answered(4000);
    check(
      'a chunked upload is saved whole, with its size',
      u.get().status === 200 && /"bytes":4\b/.test(u.get().body) && read(path.join(exportsDir, 'chunked.png')) === 'ABCD',
      u.get().status + u.get().body,
    );
    check('and its temporary file is gone', await until(() => !temps().length), temps().join());
  }

  const alive = await req('GET', '/photos/ok.jpg');
  check('the server is still answering after all of it', alive.status === 200);
} finally {
  await srv.stop();
}
// ---- temporary files left by a stopped server --------------------------------------------------------------------
{
  const dir = path.join(root, 'stale');
  fs.mkdirSync(dir);
  const temp = () => '.upload-' + randomUUID() + '.tmp',
    old = new Date(Date.now() - 2 * 3600e3),
    plant = (name, time) => {
      w(path.join(dir, name), 'X');
      if (time) fs.utimesSync(path.join(dir, name), time, time);
      return name;
    };
  const stale = plant(temp(), old);
  const kept = [
    plant(temp()), // fresh: maybe another server's upload
    plant('.upload-notes.tmp', old),
    plant(temp() + '.jpg', old),
    plant(temp().slice(1), old),
    plant('photo.jpg', old),
  ];
  const link = temp(),
    folder = temp();
  fs.symlinkSync(path.join(outside, 'target.jpg'), path.join(dir, link));
  fs.lutimesSync(path.join(dir, link), old, old);
  fs.mkdirSync(path.join(dir, folder));
  fs.utimesSync(path.join(dir, folder), old, old);
  const srv2 = await startServer({ port: PORT, photos, exports: dir });
  try {
    const left = fs.readdirSync(dir);
    check('a stale temporary file is removed at start-up', !left.includes(stale), left.join());
    check(
      'a fresh one, look-alikes, a symlink and a folder stay',
      [...kept, link, folder].every(n => left.includes(n)) && read(path.join(outside, 'target.jpg')) === SECRET,
      left.join(),
    );
  } finally {
    await srv2.stop();
  }
}
// ---- a photo that is there but cannot be opened (deleted or locked after the server looked) ------------------------------
{
  const dir = path.join(root, 'locked'),
    pre = path.join(root, 'lock.mjs'),
    was = process.env.NODE_OPTIONS;
  fs.mkdirSync(dir);
  for (const n of ['a.jpg', 'vanishes.jpg']) w(path.join(dir, n), 'X');
  // it is deleted right after the server's stat() found it
  w(
    pre,
    "import fsp from 'node:fs/promises'; import fs from 'node:fs'; const stat = fsp.stat;" +
      "fsp.stat = async f => { const s = await stat(f); if (String(f).endsWith('vanishes.jpg')) fs.rmSync(f, { force: true }); return s; };",
  );
  process.env.NODE_OPTIONS = (was ? was + ' ' : '') + '--import=' + pathToFileURL(pre).href;
  let srv4;
  try {
    srv4 = await startServer({ port: PORT, photos: dir, exports: exportsDir });
  } finally {
    if (was == null) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = was;
  }
  try {
    const gone = await req('GET', '/photos/vanishes.jpg'),
      next = await req('GET', '/photos/a.jpg'),
      head = await req('HEAD', '/photos/a.jpg');
    check(
      'a photo deleted as it is asked for is a 404, and the server goes on',
      gone.status === 404 && next.status === 200 && next.body === 'X' && head.status === 200,
      [gone.status, next.status, head.status].join(),
    );
  } finally {
    await srv4.stop();
  }
}
// ---- a photo deleted while the folder is being listed ------------------------------------------------------------------
{
  const dir = path.join(root, 'busy'),
    pre = path.join(root, 'vanish.mjs'),
    was = process.env.NODE_OPTIONS;
  fs.mkdirSync(dir);
  for (const n of ['a.jpg', 'vanishes.jpg', 'z.jpg']) w(path.join(dir, n), 'X');
  // the server's stat() finds that one gone, as if it was deleted after the folder was read
  w(
    pre,
    "import fsp from 'node:fs/promises'; import fs from 'node:fs'; const stat = fsp.stat;" +
      "fsp.stat = async f => { if (String(f).endsWith('vanishes.jpg')) fs.rmSync(f, { force: true }); return stat(f); };",
  );
  process.env.NODE_OPTIONS = (was ? was + ' ' : '') + '--import=' + pathToFileURL(pre).href;
  let srv3;
  try {
    srv3 = await startServer({ port: PORT, photos: dir, exports: exportsDir });
  } finally {
    if (was == null) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = was;
  }
  try {
    const r = await req('GET', '/api/photos');
    check(
      'a photo deleted during the listing is left out, and the rest are listed',
      r.status === 200 &&
        json(r)
          .photos.map(p => p.path)
          .join() === 'a.jpg,z.jpg' &&
        json(r).unread.length === 0,
      r.status + r.body.slice(0, 200),
    );
  } finally {
    await srv3.stop();
  }
}
console.log(fails ? '\n' + fails + ' check(s) failed' : '\nall checks passed');
process.exit(fails ? 1 : 0);
