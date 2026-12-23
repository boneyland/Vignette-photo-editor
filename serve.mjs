#!/usr/bin/env node
// Local server for Vignette: serves the app, shares one photos folder (read-only) and one exports folder
// (write, no overwrite). Listens on 127.0.0.1 only. No dependencies: node serve.mjs --help
import { pipeline } from 'node:stream';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';

const APP = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, d) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(
    'node serve.mjs [--port 8080] [--photos ./photos] [--exports ./exports] [--no-isolation]\n' +
      '  Open http://localhost:<port>/ ; agents reach the editor through the WebMCP relay (see AGENTS.md).',
  );
  process.exit(0);
}
const PORT = Number(opt('port', process.env.PORT || 8080));
const PHOTOS = path.resolve(opt('photos', process.env.VIGNETTE_PHOTOS || path.join(APP, 'photos')));
const EXPORTS = path.resolve(opt('exports', process.env.VIGNETTE_EXPORTS || path.join(APP, 'exports')));
const ISOLATE = !argv.includes('--no-isolation'); // COOP/COEP: lets the RAW decoder use threads
// room for the largest export: 100 MP of 16-bit RGBA is 800 MB of samples, and a PNG or TIFF of them may not compress
const MAX_UPLOAD = 1024 * 1024 * 1024;
const TOO_LARGE = { error: 'too large: an export may be at most 1 GiB' };
fs.mkdirSync(PHOTOS, { recursive: true });
fs.mkdirSync(EXPORTS, { recursive: true });
// uploads a stopped server left behind: only regular files named as saveExport() names them, and untouched for an hour,
// as another server on this folder may be writing one now
const TEMP_NAME = /^\.upload-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;
function removeStaleUploads() {
  try {
    for (const n of fs.readdirSync(EXPORTS)) {
      if (!TEMP_NAME.test(n)) continue;
      try {
        const f = path.join(EXPORTS, n),
          st = fs.lstatSync(f);
        if (st.isFile() && Date.now() - st.mtimeMs > 3600e3) fs.unlinkSync(f);
      } catch {} // gone already, or not ours to remove
    }
  } catch {} // a folder that cannot be listed must not stop the start
}
removeStaleUploads();

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.hif': 'image/heif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};
const PHOTO_EXT =
  /\.(jpe?g|png|webp|gif|avif|bmp|svg|tiff?|heic|heif|hif|dng|cr2|cr3|crw|nef|nrw|arw|srf|sr2|raf|orf|rw2|rwl|pef|srw|x3f|3fr|iiq|erf|mef|mos|kdc|dcr)$/i;
const HIDDEN = /(^|\/)\.|^\/(serve\.mjs|package(-lock)?\.json|node_modules|photos|exports|relay|render\.yaml)(\/|$)/;
const HIDDEN_PART = /(^|\/)\./; // a dotfile or dot folder in the photos folder: the listing skips them, so a link must not reach them either

// inside(base, rel): the absolute path, or null when rel climbs out of base or goes through a link
async function inside(base, rel) {
  const p = path.resolve(base, '.' + path.sep + rel);
  if (p !== base && !p.startsWith(base + path.sep)) return null;
  try {
    const real = await fsp.realpath(p);
    const rb = await fsp.realpath(base);
    return real === rb || real.startsWith(rb + path.sep) ? real : null;
  } catch {
    return null;
  }
}
const hostOk = h => {
  const m = /^(localhost|127\.0\.0\.1|\[::1\]):(\d+)$/.exec(h || '');
  return !!m && Number(m[2]) === PORT;
};
function send(res, code, body, type, cache = 'no-store') {
  const h = { 'content-type': type || 'application/json', 'cache-control': cache, 'x-content-type-options': 'nosniff' };
  if (ISOLATE)
    Object.assign(h, {
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-resource-policy': 'same-origin',
    });
  res.writeHead(code, h);
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
// the checked-out commit, or '' without git or when the app is not the root of its repository (a copy inside another one)
const headCommit = () =>
  new Promise(resolve =>
    execFile('git', ['rev-parse', '--show-prefix', 'HEAD'], { cwd: APP, timeout: 2000 }, (err, out) =>
      resolve((!err && /^\n([0-9a-f]{40})\n$/.exec(out)?.[1]) || ''),
    ),
  );
// the editor page, with the commit in its <meta name="commit"> for the About dialog (render.yaml does the same when hosted)
async function sendIndex(res, file) {
  const [html, commit] = await Promise.all([fsp.readFile(file, 'utf8'), headCommit()]);
  send(res, 200, html.replace('<meta name="commit" content="">', `<meta name="commit" content="${commit}">`), TYPES['.html'], 'no-cache');
}
async function sendFile(req, res, file) {
  const seen = await fsp.stat(file).catch(() => null);
  // opened before the answer starts: a photo can be deleted, or turn out unreadable, after stat() saw it
  const fh = seen && seen.isFile() ? await fsp.open(file).catch(() => null) : null;
  if (!fh) return send(res, 404, { error: 'not found' });
  const st = await fh.stat();
  const h = {
    'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'content-length': st.size,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  };
  if (ISOLATE)
    Object.assign(h, {
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-resource-policy': 'same-origin',
    });
  res.writeHead(200, h);
  if (req.method === 'HEAD') {
    await fh.close();
    return res.end();
  }
  pipeline(fh.createReadStream(), res, () => {}); // a read that fails, or a page that goes away, ends this answer only; it closes the file
}
// unread: the folders that could not be read just now, or were left out past the limit ('' is the photos folder itself): a photo
// under one of them that is not listed is not known to be gone. A photo that could not be looked at is named there itself.
async function listPhotos(dir, unread, rel = '', depth = 0, out = []) {
  if (depth > 4) return out;
  if (out.length >= 2000) {
    unread.push(rel);
    return out;
  }
  const ents = await fsp.readdir(dir, { withFileTypes: true }).catch(() => {
    unread.push(rel);
    return [];
  });
  for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.')) continue;
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) await listPhotos(path.join(dir, e.name), unread, r, depth + 1, out);
    else if (e.isFile() && PHOTO_EXT.test(e.name)) {
      const st = await fsp.stat(path.join(dir, e.name)).catch(err => {
        if (err.code !== 'ENOENT') unread.push(r); // ENOENT: deleted since the folder was read
        return null;
      });
      if (st) out.push({ path: r, bytes: st.size, modified: st.mtime.toISOString() });
    }
  }
  return out;
}
// an export keeps letters, marks and digits of any script, as safeBase() in js/app/export.js, and nothing invisible
// (bidi overrides, zero-width and filler characters)
const UNSAFE = /(?:[^\p{L}\p{M}\p{N}_ .()-]|\p{Default_Ignorable_Code_Point})+/gu;
// at most 120 characters and 240 UTF-8 bytes, leaving room in a file name's 255 bytes for " (999)" and the extension;
// whole code points only
function cutStem(stem) {
  let out = '',
    chars = 0,
    bytes = 0;
  for (const c of stem) {
    bytes += Buffer.byteLength(c);
    if (++chars > 120 || bytes > 240) break;
    out += c;
  }
  return out;
}
async function saveExport(req, res, url) {
  // only the editor page itself may write: same-origin requests from this server's own pages
  const origin = req.headers.origin;
  if (!origin || !hostOk(origin.replace(/^http:\/\//, ''))) return send(res, 403, { error: 'exports are accepted only from the editor page' });
  const name = path.basename(String(url.searchParams.get('name') || 'export.jpg').normalize('NFC')).replace(UNSAFE, '_');
  const ext = /\.(jpe?g|png|webp|tiff?)$/i.exec(name)?.[0];
  if (!ext) return send(res, 400, { error: 'name must end in .jpg, .png, .webp, .tif or .tiff' });
  const stem = cutStem(name.slice(0, -ext.length)); // the stem alone, so a long name keeps its extension
  // Answered before the body is read; Node then reads and drops the rest, so the client gets the answer instead of a reset
  if (Number(req.headers['content-length']) > MAX_UPLOAD) return send(res, 413, TOO_LARGE);
  // streamed to a hidden file of its own, then put under its name: never held in memory, and never half there
  const tmp = path.join(EXPORTS, '.upload-' + randomUUID() + '.tmp');
  const fh = await fsp.open(tmp, 'wx');
  try {
    let size = 0,
      failed = null;
    for await (const c of req) {
      size += c.length;
      // past the limit or a failed write the body is still read to its end: leaving the loop would cut off the answer
      if (size > MAX_UPLOAD || failed) continue;
      try {
        await fh.writeFile(c);
      } catch (e) {
        failed = e;
      }
    }
    if (failed) throw failed;
    if (size > MAX_UPLOAD) return send(res, 413, TOO_LARGE);
    await fh.close();
    const n = await place(tmp, stem, ext);
    return n ? send(res, 200, { path: n, bytes: size }) : send(res, 409, { error: 'too many files with that name' });
  } finally {
    await fh.close().catch(() => {});
    await fsp.rm(tmp, { force: true });
  }
}
// gives the finished upload its name in EXPORTS, or "name (1)" and so on, never over anything; null when all are taken
async function place(tmp, stem, ext) {
  for (let i = 0; i < 1000; i++) {
    const n = i ? `${stem} (${i})${ext}` : stem + ext,
      dest = path.join(EXPORTS, n);
    try {
      // a hard link appears all at once and fails on a name in use; a filesystem without them gets an exclusive copy
      await fsp.link(tmp, dest).catch(e => {
        if (e.code === 'EEXIST') throw e;
        return fsp.copyFile(tmp, dest, fs.constants.COPYFILE_EXCL);
      });
      return n;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req.headers.host)) return send(res, 421, { error: 'use http://localhost:' + PORT + '/' }); // blocks DNS rebinding
    const url = new URL(req.url, 'http://localhost');
    let p;
    try {
      p = decodeURIComponent(url.pathname);
    } catch {
      return send(res, 400, { error: 'bad path' });
    }
    if (p === '/api/photos' && req.method === 'GET') {
      const unread = [],
        photos = await listPhotos(PHOTOS, unread);
      return send(res, 200, { folder: PHOTOS, photos, unread });
    }
    if (p === '/api/exports' && req.method === 'POST') return await saveExport(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
    if (p.startsWith('/photos/')) {
      // every answer names the folder it came from: after a restart with another --photos, a page still open must not take
      // a photo there for one of the same name in the folder it knew
      res.setHeader('x-photos-folder', encodeURIComponent(PHOTOS));
      const f = HIDDEN_PART.test(p.slice(8)) ? null : await inside(PHOTOS, p.slice(8));
      return f && PHOTO_EXT.test(f) ? sendFile(req, res, f) : send(res, 404, { error: 'not found' });
    }
    if (HIDDEN.test(p)) return send(res, 404, { error: 'not found' });
    const f = await inside(APP, p.endsWith('/') ? p + 'index.html' : p);
    if (f === path.join(APP, 'index.html')) return await sendIndex(res, f);
    return f ? sendFile(req, res, f) : send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'server error' });
    else res.destroy();
  }
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Vignette on http://localhost:${PORT}/`);
  console.log(`  photos  (read):  ${PHOTOS}`);
  console.log(`  exports (write): ${EXPORTS}`);
});
