// End-to-end: serve.mjs + a headless browser (Playwright: Chromium and Firefox) + @mcp-b/webmcp-local-relay over stdio + an MCP client.
import { relayPortFree, startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
import { chromium, firefox } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// usage: npm test [-- chromium|firefox] [--no-isolation]
//   Runs every check in each browser in turn (default: both). Browsers come from `npx playwright install chromium firefox`.
//   CHROME=/path/to/chrome or FIREFOX=/path/to/firefox use an installed browser instead (Firefox then runs over WebDriver BiDi).
//   Uses port 8080 and relay port 9333; PORT=… RELAY_PORT=… pick others (e.g. while your own editor and relay are running).
const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const TMP = tmpDir('vignette-e2e-'),
  PHOTOS = TMP + '/photos';
fs.mkdirSync(PHOTOS + '/trip', { recursive: true });
fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/trip/field.png');
// TIFF and HEIC, for list_photos and open_photo
fs.mkdirSync(PHOTOS + '/formats');
for (const f of ['rgb16-zip-be.tif', 'rgb-lossless.heic']) fs.copyFileSync(APP + '/tests/fixtures/' + f, PHOTOS + '/formats/' + f);
// the real sample photos, for Auto: none of them has impulse noise or stripes
fs.mkdirSync(PHOTOS + '/samples');
const SAMPLES = fs.readdirSync(APP + '/samples').filter(f => /\.jpe?g$/i.test(f));
for (const f of SAMPLES) fs.copyFileSync(APP + '/samples/' + f, PHOTOS + '/samples/' + f);
// a synthetic 1200x900 photo with 10% salt-and-pepper noise, for remove_impulse_noise
import zlib from 'node:zlib';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';
// an uncompressed 16-bit RGB TIFF, little-endian (rgb: 8-bit bytes, each scaled to 16 bits)
function tiff16(w, h, rgb) {
  const n = 12,
    ifd = 8,
    ext = ifd + 2 + n * 12 + 4,
    bps = ext,
    data = bps + 6,
    out = Buffer.alloc(data + w * h * 6);
  out.write('II', 0);
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(ifd, 4);
  out.writeUInt16LE(n, ifd);
  [
    [256, 4, 1, w],
    [257, 4, 1, h],
    [258, 3, 3, bps],
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [273, 4, 1, data],
    [277, 3, 1, 3],
    [278, 4, 1, h],
    [279, 4, 1, w * h * 6],
    [282, 3, 1, 72],
    [283, 3, 1, 72],
    [284, 3, 1, 1],
  ].forEach(([t, ty, c, v], k) => {
    const o = ifd + 2 + k * 12;
    out.writeUInt16LE(t, o);
    out.writeUInt16LE(ty, o + 2);
    out.writeUInt32LE(c, o + 4);
    if (ty === 3 && c === 1) out.writeUInt16LE(v, o + 8);
    else out.writeUInt32LE(v, o + 8);
  });
  for (let c = 0; c < 3; c++) out.writeUInt16LE(16, bps + 2 * c);
  for (let i = 0; i < w * h * 3; i++) out.writeUInt16LE(rgb[i] * 257, data + 2 * i);
  return out;
}
function png(w, h, rgb) {
  const crcT = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = b => {
    let c = ~0;
    for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8);
    return ~c >>> 0;
  };
  const chunk = (t, d) => {
    const l = Buffer.alloc(4);
    l.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([l, td, c]);
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const hd = Buffer.alloc(13);
  hd.writeUInt32BE(w, 0);
  hd.writeUInt32BE(h, 4);
  hd[8] = 8;
  hd[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', hd),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
{
  const w = 1200,
    h = 900,
    b = Buffer.alloc(w * h * 3);
  let sd = 3;
  const rnd = () => (sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296;
  let noisy = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3,
        t = Math.sin(x * 0.05) * Math.cos(y * 0.04);
      b[i] = 120 + 60 * t;
      b[i + 1] = 100 + 40 * (x / w);
      b[i + 2] = 90 + 50 * (y / h);
      if (rnd() < 0.1) {
        b[i] = b[i + 1] = b[i + 2] = rnd() < 0.5 ? 0 : 255;
        noisy++;
      }
    }
  fs.writeFileSync(PHOTOS + '/specks.png', png(w, h, b));
  globalThis.SPECKS = noisy / (w * h);
}

// synthetic photos with a known clean version (under truth/), for remove_moire and remove_stripe_noise
const srgb8 = v => Math.max(0, Math.min(255, Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(Math.max(v, 0), 1 / 2.4) - 0.055) * 255)));
const fromLab = (L, a, b) => {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3,
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3,
    s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
};
fs.mkdirSync(PHOTOS + '/truth');
// moiré: a scene with real colour edges and a woven grey-blue fabric (fine lightness texture) in the box MOIRE_BOX;
// on the fabric, rainbow colour waves whose period drifts from about 7 to 18 px
/* global MOIRE_BOX */
globalThis.MOIRE_BOX = [0.3, 0.25, 0.85, 0.8];
{
  const w = 1024,
    h = 768,
    clean = Buffer.alloc(w * h * 3),
    moir = Buffer.alloc(w * h * 3),
    [bx0, by0, bx1, by1] = MOIRE_BOX;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = x / w,
        v = y / h,
        i = (y * w + x) * 3;
      let L = 0.45 + 0.25 * v,
        a = 0.02,
        b = -0.03;
      if (u < 0.22) {
        a = 0.12;
        b = 0.06;
        L = 0.55;
      } // a red panel
      else if (u < 0.26) {
        a = -0.08;
        b = 0.09;
        L = 0.7;
      } // a green stripe beside it
      if (v > 0.86) {
        a = 0.03 * Math.sin(u * 40);
        b = 0.05;
        L = 0.5 + 0.1 * Math.sin(u * 12);
      } // colourful ground
      const fab = u > bx0 && u < bx1 && v > by0 && v < by1;
      if (fab) {
        L = 0.52 + 0.05 * Math.sin(x * 1.9) * Math.sin(y * 2.1);
        a = -0.01;
        b = -0.04;
      }
      const c = fromLab(L, a, b);
      clean[i] = srgb8(c[0]);
      clean[i + 1] = srgb8(c[1]);
      clean[i + 2] = srgb8(c[2]);
      let am = a,
        bm = b;
      if (fab) {
        const per = 7 + (11 * (u - bx0)) / (bx1 - bx0),
          ph = (2 * Math.PI * (x * 0.8 + y * 0.6)) / per + 3 * Math.sin(y / 60),
          A = 0.06;
        am += A * Math.cos(ph);
        bm += A * Math.sin(ph);
      }
      const d = fromLab(L, am, bm);
      moir[i] = srgb8(d[0]);
      moir[i + 1] = srgb8(d[1]);
      moir[i + 2] = srgb8(d[2]);
    }
  fs.writeFileSync(PHOTOS + '/moire.png', png(w, h, moir));
  fs.writeFileSync(PHOTOS + '/truth/moire.png', png(w, h, clean));
}
// stripes: a dark, noisy frame (a gradient, a bright horizontal bar and a vertical post as real lines, a textured patch)
// with row offsets (random, plus bands 8 rows wide) and column offsets, as an underexposed high-ISO shot has
{
  const w = 1024,
    h = 768,
    clean = Buffer.alloc(w * h * 3),
    str = Buffer.alloc(w * h * 3);
  let sd = 11;
  const rnd = () => (sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296,
    gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const ro = Float32Array.from({ length: h }, (_, y) => 1.6 * gauss() + (Math.floor(y / 8) % 9 === 4 ? 2.5 : 0)),
    co = Float32Array.from({ length: w }, () => 1.2 * gauss());
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = x / w,
        v = y / h,
        i = (y * w + x) * 3;
      let base = 22 + 18 * u + 10 * v;
      if (v > 0.45 && v < 0.5) base = 120; // a lit horizontal bar
      if (u > 0.7 && u < 0.72) base = 90; // a vertical post
      if (u < 0.25 && v > 0.6) base += 12 * Math.sin(x * 0.7) * Math.sin(y * 0.9); // texture
      const n = 3 * gauss();
      for (let c = 0; c < 3; c++) {
        const t = base * [1, 0.95, 1.1][c] + n + gauss();
        clean[i + c] = Math.max(0, Math.min(255, Math.round(t)));
        str[i + c] = Math.max(0, Math.min(255, Math.round(t + ro[y] + co[x])));
      }
    }
  fs.writeFileSync(PHOTOS + '/stripes.png', png(w, h, str));
  fs.writeFileSync(PHOTOS + '/truth/stripes.png', png(w, h, clean));
}
// HDR look: a dark textured room (8-bit levels about 12 to 30) with a bright textured window (about 215 to 250), and a
// smooth ramp along the bottom, as one exposure of a high-contrast scene comes out
{
  const w = 1200,
    h = 800,
    b = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3,
        t = Math.sin(x * 0.31) * Math.sin(y * 0.27),
        win = x > w * 0.55 && x < w * 0.95 && y > h * 0.1 && y < h * 0.7;
      const v = y > h * 0.85 ? (255 * x) / (w - 1) : win ? 232 + 14 * t : 20 + 7 * t;
      b[i] = Math.round(v);
      b[i + 1] = Math.round(v * 0.94);
      b[i + 2] = Math.round(v * 0.86);
    }
  fs.writeFileSync(PHOTOS + '/hdr.png', png(w, h, b));
}
// banding: a sky ramp posterised to steps of 3 levels (bands about 20 px wide), with a dark wire across it, and a
// building with noisy texture below; the truth is the same frame with the ramp rounded to the nearest level
{
  const w = 1024,
    h = 768,
    clean = Buffer.alloc(w * h * 3),
    band = Buffer.alloc(w * h * 3);
  let sd = 5;
  const rnd = () => (sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = x / w,
        v = y / h,
        i = (y * w + x) * 3;
      let c = [60 + 80 * v + 10 * u, 110 + 70 * v, 200 + 40 * v - 20 * u],
        sky = true;
      if (y >= 245 && y <= 246) {
        c = [30, 32, 35];
        sky = false;
      } // a wire
      if (v > 0.7 || (u > 0.6 && u < 0.8 && v > 0.45)) {
        const n = 12 * (rnd() - 0.5);
        c = [70 + n + 15 * Math.sin(x * 0.4), 60 + n, 55 + n];
        sky = false;
      } // buildings
      for (let k = 0; k < 3; k++) {
        clean[i + k] = Math.round(c[k]);
        band[i + k] = sky ? Math.round(c[k] / 3) * 3 : Math.round(c[k]);
      }
    }
  fs.writeFileSync(PHOTOS + '/banding.png', png(w, h, band));
  fs.writeFileSync(PHOTOS + '/truth/banding.png', png(w, h, clean));
}
// a scanned magazine page, 2000x2600: white paper with scanner noise, a black headline and lines of type, a photo
// printed as a CMYK halftone (rotated screens, 6 px pitch) and a flat red block. Auto must not grey the paper or lift the ink
{
  const w = 2000,
    h = 2600,
    b = Buffer.alloc(w * h * 3);
  let sd = 11;
  const rnd = () => (sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296;
  const gs = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd()),
    ss = (a, c, x) => {
      const t = Math.min(1, Math.max(0, (x - a) / (c - a)));
      return t * t * (3 - 2 * t);
    };
  const ANG = [15, 75, 0, 45].map(a => (a * Math.PI) / 180),
    INK = [
      [0, 160, 235],
      [235, 0, 140],
      [255, 240, 0],
      [25, 22, 25],
    ];
  const dot = (x, y, u, v) => {
    let r = 120 + 100 * (1 - v),
      g = 160 + 70 * (1 - v),
      bl = 230 - 40 * v; // sky, a face, hair, foliage
    if (v > 0.65) {
      r = 50 + 40 * Math.sin(u * 20);
      g = 110 + 30 * Math.sin(u * 13 + v * 9);
      bl = 40;
    }
    const f = Math.hypot((u - 0.5) / 0.22, (v - 0.45) / 0.3);
    if (f < 1) {
      r = 225 - 50 * f;
      g = 175 - 50 * f;
      bl = 145 - 40 * f;
    }
    if (f > 0.9 && f < 1.35 && v < 0.5) {
      r = 35;
      g = 25;
      bl = 20;
    }
    r /= 255;
    g /= 255;
    bl /= 255;
    const k = 1 - Math.max(r, g, bl),
      cov = [(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - bl - k) / (1 - k), k],
      o = [250, 249, 246];
    for (let i = 0; i < 4; i++) {
      const ca = Math.cos(ANG[i]),
        sa = Math.sin(ANG[i]),
        px = (x * ca + y * sa) / 6,
        py = (-x * sa + y * ca) / 6;
      const a = 1 - ss(Math.sqrt(cov[i] / Math.PI) * 6 - 0.7, Math.sqrt(cov[i] / Math.PI) * 6 + 0.7, Math.hypot(px - Math.round(px), py - Math.round(py)) * 6);
      for (let c = 0; c < 3; c++) o[c] *= 1 - a * (1 - INK[i][c] / 255);
    }
    return o;
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const n = gs() * 1.6;
      let p;
      const head = y > 90 && y < 430 && x > 90 && x < 1910 && Math.floor((x - 90) / 150) % 4 !== 3 && (y < 380 || Math.floor((x - 90) / 75) % 2);
      const col = x > 90 && x < 1910 && y > 520 && y < 2500 && !(x > 960 && x < 1040),
        photo = x > 1060 && x < 1910 && y > 560 && y < 1600,
        block = x > 90 && x < 940 && y > 1700 && y < 2100;
      const text = col && !photo && !block && (y - 520) % 34 < 18 && (Math.floor(x / 23) * 7 + Math.floor(y / 34) * 3) % 11 !== 0;
      p =
        head || text
          ? [14 + n, 13 + n, 15 + n]
          : photo
            ? dot(x, y, (x - 1060) / 850, (y - 560) / 1040)
            : block
              ? [200 + n, 32 + n, 44 + n]
              : [250 + n, 249 + n, 246 + n];
      const i = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) b[i + c] = Math.max(0, Math.min(255, Math.round(p[c])));
    }
  fs.writeFileSync(PHOTOS + '/scan.png', png(w, h, b));
  fs.writeFileSync(PHOTOS + '/scan16.tif', tiff16(w, h, b));
}
const PORT = +process.env.PORT || 8080,
  RELAY = +process.env.RELAY_PORT || 9333,
  ORIGIN = `http://localhost:${PORT}`;
// E2E_DEBUG_DIR: where a failing Before/After check saves its screenshots (CI uploads the folder)
const DEBUG_DIR = process.env.E2E_DEBUG_DIR;
const ISO = !process.argv.includes('--no-isolation');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
let current = '';
// SOFTWARE_GL=1 (CI: no GPU, Chromium and Firefox on Mesa llvmpipe, see chrome-gl.mjs) tolerates the image-quality checks listed in
// tests/software-gl-known-failures.txt: they still run and print, as KNOWN, but do not fail the run. Only the exact name is tolerated, and only
// while the caller's `within` bound holds (a size llvmpipe stays under): a bigger failure, or an error from the tool, is a FAIL
const KNOWN =
  process.env.SOFTWARE_GL === '1'
    ? fs
        .readFileSync(new URL('software-gl-known-failures.txt', import.meta.url), 'utf8')
        .split('\n')
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#'))
    : [];
const isKnown = full => KNOWN.includes(full);
const check = (name, ok, info, within = true) => {
  const full = current + ': ' + name,
    known = !ok && within && isKnown(full);
  results.push({ name: full, ok: ok || known, known });
  console.log((ok ? 'PASS ' : known ? 'KNOWN FAIL (software GL) ' : 'FAIL ') + '[' + current + '] ' + name + (info ? '  ' + info : ''));
};

// WebGL2 without a GPU: Chromium uses SwiftShader, or llvmpipe with SOFTWARE_GL=1 (tests/chrome-gl.mjs, which picks the GPU where there is one). Headless Firefox needs a GPU (or Mesa render node) for WebGL;
// on a machine without one, run headed under a virtual display: HEADED=1 xvfb-run -a npm test
const HEADED = !!process.env.HEADED;
const FF_PREFS = { 'webgl.force-enabled': true };
async function launch(name) {
  if (name === 'chromium') return chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] });
  return firefox.launch({
    headless: !HEADED,
    firefoxUserPrefs: FF_PREFS,
    ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}),
  });
}

async function runSuite(name) {
  current = name;
  const cleanup = [];
  try {
    const EXPORTS = TMP + '/exports-' + name;
    fs.mkdirSync(EXPORTS);
    const srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS, args: ISO ? [] : ['--no-isolation'] });
    cleanup.push(() => srv.stop());

    await relayPortFree(RELAY);
    const transport = new StdioClientTransport({
      command: new URL('../node_modules/.bin/webmcp-local-relay', import.meta.url).pathname,
      args: ['--port', String(RELAY), '--widget-origin', `${ORIGIN},http://127.0.0.1:${PORT}`],
      stderr: 'pipe',
    });
    const client = new Client({ name: 'e2e', version: '1.0.0' });
    await client.connect(transport);
    cleanup.push(() => client.close());
    transport.stderr?.on('data', d => process.env.DEBUG && process.stderr.write('[relay] ' + d));

    const browser = await launch(name);
    cleanup.push(() => browser.close());
    const context = await browser.newContext();
    const page = await context.newPage();
    await exposeHooks(page);
    const errs = [];
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    page.on('console', m => {
      if (/vignette-agent|webmcp/i.test(m.text())) console.log('[page]', m.text());
    });
    await page.goto(ORIGIN + (RELAY !== 9333 ? '/?relay=' + RELAY : '/'), { waitUntil: 'load' });
    const env = await page.evaluate(() => ({
      iso: crossOriginIsolated,
      sab: typeof SharedArrayBuffer === 'function',
      gl2: !!document.createElement('canvas').getContext('webgl2'),
    }));
    // which GPU (or SwiftShader, llvmpipe) drew this run
    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      return gl ? String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : 'none';
    });
    console.log(name + ' ' + browser.version() + '  crossOriginIsolated:', env.iso, ' webgl2:', env.gl2, ' renderer:', renderer);
    check('page is cross-origin isolated (RAW decoder threads)', !ISO || (env.iso && env.sab), JSON.stringify(env));
    check(
      'WebGL2 is available',
      env.gl2,
      env.gl2
        ? ''
        : 'no WebGL2: masks and impulse removal need it' +
            (name === 'firefox' && !HEADED ? ' (headless Firefox without a GPU: try HEADED=1 xvfb-run -a npm test)' : ''),
    );

    let names = [];
    for (let i = 0; i < 60; i++) {
      const t = await client.listTools();
      names = t.tools.map(x => x.name);
      if (names.includes('open_photo')) break;
      await sleep(500);
    }
    check(
      'relay lists the page tools',
      [
        'open_photo',
        'set_adjustments',
        'get_preview',
        'export_photo',
        'add_mask',
        'remove_impulse_noise',
        'remove_moire',
        'remove_banding',
        'remove_stripe_noise',
        'remove_halftone',
        'apply_hdr_look',
      ].every(n => names.includes(n)),
      names.join(','),
    );

    const call = async (name, args) => {
      const r = await client.callTool({ name, arguments: args || {} });
      const t = (r.content || [])
        .filter(c => c.type === 'text')
        .map(c => c.text)
        .join(' ');
      return { r, t };
    };

    let x;

    x = await call('list_photos');
    const x0 = x;
    check('list_photos', /trip\/field\.png/.test(x.t), x.t.slice(0, 160));

    x = await call('open_photo', { path: '../serve.mjs' });
    check('open_photo refuses paths outside the photos folder', x.r.isError, x.t.slice(0, 120));
    check('list_photos includes TIFF and HEIC files', /formats\/rgb16-zip-be\.tif/.test(x0.t) && /formats\/rgb-lossless\.heic/.test(x0.t), x0.t.slice(0, 300));
    for (const f of ['formats/rgb16-zip-be.tif', 'formats/rgb-lossless.heic']) {
      x = await call('open_photo', { path: f });
      const stem = f
        .split('/')
        .pop()
        .replace(/\.[a-z]+$/, '');
      check('open_photo opens ' + f, !x.r.isError && x.t.includes('"name":"' + stem + '"'), x.t.slice(0, 200));
    }

    x = await call('open_photo', { path: 'trip/field.png' });
    check('open_photo', !x.r.isError && /"name":"field"/.test(x.t), x.t.slice(0, 200));

    x = await call('set_adjustments', { values: { exposure: 0.6, temp: 20, shadows: 25 }, why: 'Brighter and warmer.' });
    check('set_adjustments', !x.r.isError && /applied/.test(x.t), x.t.slice(0, 160));

    {
      // Fade lifts the blacks and softens the whites; undo restores the frame; export carries it.
      // hi is the 99.9th percentile of luma, not the brightest pixel: on a GPU a few pixels stay at 255 after Fade 60
      const ext = () =>
        page.evaluate(async () => {
          const bl = await window.__vignetteAgent.preview(512),
            bm = await createImageBitmap(bl),
            c = new OffscreenCanvas(bm.width, bm.height),
            g = c.getContext('2d');
          g.drawImage(bm, 0, 0);
          const d = g.getImageData(0, 0, bm.width, bm.height).data;
          const L = new Float32Array(d.length / 4);
          for (let i = 0; i < d.length; i += 4) L[i / 4] = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
          L.sort();
          return { lo: L[0], hi: L[Math.floor(0.999 * (L.length - 1))] };
        });
      const f0 = await ext();
      x = await call('set_adjustments', { values: { fade: 60 } });
      const f1 = await ext();
      check(
        'set_adjustments accepts fade and lifts the blacks',
        !x.r.isError && /"fade":60/.test(x.t) && f1.lo >= f0.lo + 20 && f1.hi < f0.hi,
        JSON.stringify({ f0, f1 }),
      );
      await page.evaluate(() => window.__app.undo());
      const f2 = await ext();
      check('undo takes the fade off again', Math.abs(f2.lo - f0.lo) <= 1 && Math.abs(f2.hi - f0.hi) <= 1, JSON.stringify({ f0, f2 }));
    }

    x = await call('add_mask', { type: 'linear', name: 'Top', from: [0.5, 0], to: [0.5, 0.5], adjustments: { exposure: -0.4, saturation: 15 } });
    check('add_mask', !x.r.isError, x.t.slice(0, 160));

    x = await call('get_photo_state');
    check('get_photo_state reflects the edit', /"exposure":0\.6/.test(x.t) && /Top/.test(x.t), x.t.slice(0, 200));

    const hist = await page.evaluate(() => window.__vignetteAgent.current().history_step);
    check('edits land in the editor History', hist >= 2, 'history step ' + hist);

    x = await call('get_preview', { long_edge: 640 });
    const img = (x.r.content || []).find(c => c.type === 'image');
    let ok = false,
      info = '';
    if (img) {
      const b = Buffer.from(img.data, 'base64');
      ok = b[0] === 0xff && b[1] === 0xd8 && img.mimeType === 'image/jpeg';
      info = img.mimeType + ' ' + b.length + ' bytes';
    }
    check('get_preview returns an image through the relay', ok, info || x.t.slice(0, 160));

    x = await call('export_photo', { name: 'field-edit', format: 'jpg', quality: 90 });
    const saved = /"saved":"([^"]+)"/.exec(x.t);
    check(
      'export_photo writes a file',
      !!saved && fs.existsSync(EXPORTS + '/' + saved[1]) && fs.statSync(EXPORTS + '/' + saved[1]).size > 1000,
      x.t.slice(0, 200),
    );
    x = await call('export_photo', { name: 'field-edit', format: 'jpg' });
    check('export_photo never overwrites', /field-edit \(1\)\.jpg/.test(x.t), x.t.slice(0, 120));
    x = await call('export_photo', { name: 'Trip 10.30', format: 'jpg' });
    check('export_photo keeps a name that ends in a number', /"saved":"Trip 10\.30\.jpg"/.test(x.t), x.t.slice(0, 120));
    x = await call('export_photo', { name: 'field-edit.JPG', format: 'jpg' });
    check('export_photo drops the extension a name already has', /"saved":"field-edit \(2\)\.jpg"/.test(x.t), x.t.slice(0, 120));

    // impulse noise: a clean photo is barely touched, a speckled one is restored, and the preview waits for it
    x = await call('remove_impulse_noise', { strength: 50 });
    let jr = {};
    try {
      jr = JSON.parse(x.t);
    } catch (e) {}
    check('remove_impulse_noise leaves a clean photo almost untouched', !x.r.isError && jr.percent_of_pixels < 1, x.t.slice(0, 200));
    x = await call('remove_impulse_noise', { strength: 0 });
    x = await call('open_photo', { path: 'specks.png' });
    check('open_photo (speckled)', !x.r.isError, x.t.slice(0, 120));
    // an unedited full-size render keeps every pixel: no driver blur on the way (anisotropic filtering at 1:1 on Mesa did)
    const blur = await page.evaluate(async () => {
      const px = async b => {
        const bm = await createImageBitmap(b),
          c = new OffscreenCanvas(bm.width, bm.height),
          g = c.getContext('2d');
        g.drawImage(bm, 0, 0);
        return g.getImageData(0, 0, bm.width, bm.height).data;
      };
      const a = await px(await (await fetch('photos/specks.png')).blob()),
        r = await window.__vignetteAgent.render({ fmt: 'png', sharp: 0, frame: false, exif: false }),
        b = await px(r.blob);
      if (a.length !== b.length) return 100;
      let n = 0;
      for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 6 || Math.abs(a[i + 1] - b[i + 1]) > 6 || Math.abs(a[i + 2] - b[i + 2]) > 6) n++;
      return (n / (a.length / 4)) * 100;
    });
    check('unedited full-size render matches the photo', blur < 0.5, blur.toFixed(3) + '% of pixels differ');
    // the view as shown: with Before on or off (Space), and how far two such screenshots are apart (mean levels)
    const shot = async on => {
      await page.evaluate(() => {
        window.__vignetteAgent.setInstant(true);
        document.activeElement && document.activeElement.blur();
      });
      if ((await page.evaluate(() => document.querySelector('#b-before').classList.contains('on'))) !== on) await page.keyboard.press(' ');
      await sleep(700);
      // the Before / After labels, the agent's caption (its dot blinks) and the hint line are not the photo; the hint ("Drag any slider. Fix it
      // with Auto.") shows for 3.6 s after the intro and then fades, so on a slow software-GL runner the first screenshot at Fit caught it
      await page.evaluate(() => {
        for (const l of document.querySelectorAll('#lab-a, #lab-b, #cap, #hint')) l.style.visibility = 'hidden';
      });
      return (await page.locator('#view').screenshot()).toString('base64');
    };
    const diff = (a, b) =>
      page.evaluate(
        async ([a, b]) => {
          const px = async s => {
            const bm = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()),
              c = new OffscreenCanvas(bm.width, bm.height),
              g = c.getContext('2d');
            g.drawImage(bm, 0, 0);
            return g.getImageData(0, 0, bm.width, bm.height).data;
          };
          const p = await px(a),
            q = await px(b);
          let d = 0,
            n = 0,
            m = 0,
            k = 0,
            x0 = 1e9,
            x1 = -1,
            y0 = 1e9,
            y1 = -1;
          const rows = new Set(),
            at = [],
            W = await (async () => (await createImageBitmap(await (await fetch('data:image/png;base64,' + a)).blob())).width)();
          for (let i = 0; i < p.length; i += 4) {
            const e = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
            d += e;
            if (e > 2) n++;
            if (e && k++ < 4) at.push([(i / 4) % W, Math.floor(i / 4 / W)]);
            if (e) {
              const px_ = (i / 4) % W,
                py_ = Math.floor(i / 4 / W);
              rows.add(py_);
              if (px_ < x0) x0 = px_;
              if (px_ > x1) x1 = px_;
              if (py_ < y0) y0 = py_;
              if (py_ > y1) y1 = py_;
            }
            if (e > m) m = e;
          }
          return {
            mean: +(d / (p.length / 4)).toFixed(3),
            over2_pct: +((n / (p.length / 4)) * 100).toFixed(3),
            differing: k,
            max: m,
            at,
            box: k ? [x0, y0, x1, y1] : null,
            rows: rows.size,
          };
        },
        [a, b],
      );
    // an unedited photo is the same pixels in Before and After, zoomed out and at 100% (Before was mipmapped in linear light, so specks looked
    // different; After lost saturation in strong colours and drifted a level here and there through the develop maths)
    const vb = await page.locator('#view').boundingBox();
    for (const z of ['fit', 'one', 'in', 'out']) {
      // Fit, 100%, and two zooms in between (a full-size frame shown smaller, so mipmapped)
      await page.evaluate(z => document.querySelector(z === 'one' || z === 'in' ? '#b-one' : '#b-fit').click(), z);
      await sleep(400);
      if (z === 'in' || z === 'out') {
        await page.mouse.move(vb.x + vb.width / 2, vb.y + vb.height / 2);
        await page.mouse.wheel(0, z === 'in' ? -300 : -120);
        await sleep(500);
      }
      const zl = await page.evaluate(() => document.querySelector('#zoomv').textContent);
      const a = await shot(false),
        b = await shot(true),
        a2 = await shot(false);
      const d = await diff(a, b);
      if (d.differing) {
        // Before against Before (no toggle between): if these differ too, the screenshots catch a half-drawn frame, not a Before/After difference
        d.beforeVsBefore = await diff(a, a2);
        d.beforeVsBefore.at = undefined;
        if (DEBUG_DIR) {
          fs.mkdirSync(DEBUG_DIR, { recursive: true });
          for (const [n, v] of [
            ['before', a],
            ['after', b],
            ['before2', a2],
          ])
            fs.writeFileSync(`${DEBUG_DIR}/${current}-${zl.replace(/\W/g, '')}-${n}.png`, Buffer.from(v, 'base64'));
        }
      }
      check('unedited: Before and After are pixel-identical on screen at ' + zl, d.differing === 0, JSON.stringify(d));
    }
    await page.evaluate(() => {
      document.querySelector('#b-fit').click();
      window.__vignetteAgent.setInstant(false);
    });
    // the rendered Before and After frames, pixel by pixel: every sample photo (strong reds, yellows and blues among them), unedited and
    // straightened (framing is not an edit to the colours); then a tiny exposure change, which must not move a colour by more than a level or two
    {
      const ba = () =>
        page.evaluate(() => {
          const x = window.__vignetteAgent.beforeAfter();
          if (!x) return null;
          const { before: B, after: A } = x;
          let n = 0,
            m = 0;
          for (let i = 0; i < A.length; i += 4) {
            const e = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2]));
            if (e) n++;
            if (e > m) m = e;
          }
          return { size: x.w + 'x' + x.h, differing: n, max: m };
        });
      const settle = () => sleep(600);
      for (const f of ['specks.png', 'trip/field.png', ...SAMPLES.map(f => 'samples/' + f)]) {
        x = await call('open_photo', { path: f });
        await settle();
        let r = await ba();
        check('unedited ' + f + ': Before and After frames are pixel-identical', !x.r.isError && r && r.differing === 0, JSON.stringify(r));
        if (f !== 'samples/' + SAMPLES[0]) continue;
        await call('set_geometry', { straighten: 3, aspect: '4:5' });
        await settle();
        r = await ba();
        check('straightened and cropped, no other edits: Before and After frames are pixel-identical', r && r.differing === 0, JSON.stringify(r));
        {
          // straightening keeps a crop someone placed; naming an aspect makes a new one
          const crop = () => page.evaluate(() => window.__app.P.geo.crop.slice());
          await call('set_geometry', { straighten: 0, aspect: 'orig' });
          await page.evaluate(() => (window.__app.P.geo.crop = [0.1, 0.2, 0.3, 0.4]));
          await call('set_geometry', { straighten: 2 });
          const c1 = await crop();
          await call('set_geometry', { aspect: 'orig' });
          const c2 = await crop();
          check(
            'set_geometry straighten keeps a placed crop, and an aspect replaces it',
            Math.abs(c1[0] - 0.1) < 0.01 && Math.abs(c1[2] - 0.3) < 0.01 && c2[2] > 0.8,
            JSON.stringify([c1, c2]),
          );
        }
        await call('set_geometry', { straighten: 0, aspect: 'orig' });
        await call('set_adjustments', { values: { exposure: 0.01 } });
        await settle();
        r = await ba();
        check("a tiny edit keeps the photo's colours (After within 2 levels of Before)", r && r.max <= 2 && r.differing > 0, JSON.stringify(r));
        await call('set_adjustments', { values: { exposure: 0 } });
        await settle();
        r = await ba();
        check('the edit undone: Before and After frames are pixel-identical again', r && r.differing === 0, JSON.stringify(r));
      }
      x = await call('open_photo', { path: 'specks.png' });
      await settle();
    }
    x = await call('remove_impulse_noise', { strength: 50, window: 3 });
    jr = {};
    try {
      jr = JSON.parse(x.t);
    } catch (e) {}
    const want = globalThis.SPECKS * 100;
    check(
      'remove_impulse_noise restores the specks',
      !x.r.isError && Math.abs(jr.percent_of_pixels - want) < 2,
      `${jr.percent_of_pixels}% restored (noise ${want.toFixed(1)}%), ${jr.ms} ms at ${jr.size}`,
    );
    x = await call('get_photo_state');
    check('impulse setting shows in the photo state', /"impulse":50/.test(x.t), x.t.slice(0, 160));
    x = await call('remove_impulse_noise', { strength: 70, window: 5 });
    jr = {};
    try {
      jr = JSON.parse(x.t);
    } catch (e) {}
    check('remove_impulse_noise 5x5', !x.r.isError && jr.pixels_restored > 0, `${jr.percent_of_pixels}% restored, ${jr.ms} ms`);
    // the rendered preview has no black or white specks left (a speckled render would have ~5% of each)
    const specks = await page.evaluate(async () => {
      const b = await window.__vignetteAgent.preview(1200),
        bm = await createImageBitmap(b),
        c = new OffscreenCanvas(bm.width, bm.height),
        g = c.getContext('2d');
      g.drawImage(bm, 0, 0);
      const d = g.getImageData(0, 0, bm.width, bm.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) {
        const s = d[i] + d[i + 1] + d[i + 2];
        if (s < 30 || s > 735) n++;
      }
      return (n / (d.length / 4)) * 100;
    });
    check('preview shows the cleaned photo', specks < 0.2, specks.toFixed(3) + '% near-black or near-white pixels');

    // Before shows the untouched photo, with or without the source clean-ups (it used to show the cleaned copy)
    {
      await call('remove_stripe_noise', { strength: 60 });
      const b1 = await shot(true),
        a1 = await shot(false);
      await call('remove_impulse_noise', { strength: 0 });
      await call('remove_stripe_noise', { strength: 0 });
      const b0 = await shot(true);
      await shot(false);
      await page.evaluate(() => window.__vignetteAgent.setInstant(false));
      const dB = (await diff(b1, b0)).mean,
        dA = (await diff(a1, b0)).mean;
      check(
        'Before shows the original, not the cleaned photo',
        dB < 0.5 && dA > 3,
        `Before with and without salt-and-pepper and stripe removal differs by ${dB.toFixed(3)} levels; the cleaned After differs from Before by ${dA.toFixed(2)}`,
      );
    }

    // a snapshot in the split view: the left of the line shows the snapshot, the right the current edit, each as it looks on its own
    {
      const snapAt = 'samples/' + SAMPLES[0];
      await call('open_photo', { path: snapAt });
      await sleep(600);
      await call('set_adjustments', { values: { exposure: 0.8, saturation: 30 } });
      await sleep(400);
      await page.evaluate(() => {
        const i = document.querySelector('#snap-name');
        i.value = 'Bright';
        i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await call('set_adjustments', { values: { exposure: -0.5, saturation: -40 } });
      await sleep(400);
      const cmpBtn = () =>
        page.evaluate(() => {
          const b = document.querySelector('#snap-list .snap-cmp');
          if (!b) return false;
          b.click();
          return true;
        });
      check('a snapshot offers a split-view compare button', await cmpBtn());
      const st = await page.evaluate(() => ({
        split: document.querySelector('#b-split').classList.contains('on'),
        lb: document.querySelector('#lab-b').textContent,
        la: document.querySelector('#lab-a').textContent,
        pressed: document.querySelector('#snap-list .snap-cmp').getAttribute('aria-pressed'),
      }));
      await sleep(300);
      const lab = await page.evaluate(() => [document.querySelector('#lab-b').textContent, document.querySelector('#lab-a').textContent]);
      check(
        'comparing a snapshot turns the split on and labels its sides',
        st.split && st.pressed === 'true' && lab[0] === 'Bright' && lab[1] === 'Current',
        JSON.stringify({ st, lab }),
      );
      const fr = () =>
        page.evaluate(() => {
          const x = window.__vignetteAgent.snapCompare();
          if (!x) return null;
          let n = 0,
            m = 0;
          for (let i = 0; i < x.snap.length; i += 4) {
            const e = Math.max(Math.abs(x.snap[i] - x.after[i]), Math.abs(x.snap[i + 1] - x.after[i + 1]), Math.abs(x.snap[i + 2] - x.after[i + 2]));
            if (e) n++;
            if (e > m) m = e;
          }
          return { size: x.w + 'x' + x.h, differing: n, max: m };
        });
      let r = await fr();
      check('the snapshot side is rendered from the snapshot, not the current edit', r && r.max > 20, JSON.stringify(r));
      // the screen: left of the line as the snapshot alone, right of it as the current edit alone (a band around the line is left out)
      const shotV = async () => {
        await page.evaluate(() => {
          window.__vignetteAgent.setInstant(true);
          for (const l of document.querySelectorAll('#lab-a, #lab-b, #cap, #hint')) l.style.visibility = 'hidden';
        });
        await sleep(700);
        return (await page.locator('#view').screenshot()).toString('base64');
      };
      const band = (a, b, x0, x1) =>
        page.evaluate(
          async ([a, b, x0, x1]) => {
            const px = async s => {
              const bm = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()),
                c = new OffscreenCanvas(bm.width, bm.height),
                g = c.getContext('2d');
              g.drawImage(bm, 0, 0);
              return [g.getImageData(0, 0, bm.width, bm.height).data, bm.width, bm.height];
            };
            const [p, W, H] = await px(a),
              [q] = await px(b);
            let d = 0,
              n = 0,
              m = 0;
            for (let y = 0; y < H; y++)
              for (let x = Math.round(x0 * W); x < Math.round(x1 * W); x++) {
                const i = (y * W + x) * 4,
                  e = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
                d += e;
                n++;
                if (e > m) m = e;
              }
            return { mean: +(d / n).toFixed(3), max: m };
          },
          [a, b, x0, x1],
        );
      const vr = await page.evaluate(() => {
        const r = document.querySelector('#view').getBoundingClientRect();
        return [r.width, r.height];
      });
      const split = await shotV();
      await cmpBtn();
      const off = await page.evaluate(() => [document.querySelector('#b-split').classList.contains('on'), document.querySelector('#lab-b').textContent]);
      check('a second press stops comparing and turns the split off', !off[0], JSON.stringify(off));
      const cur = await shotV();
      await page.evaluate(() => document.querySelector('#snap-list .li').click());
      await sleep(800);
      const snapOnly = await shotV();
      // the photo sits centred in the view, so its middle third is either side of the line at 0.5: take 20-42% and 58-80% of the view's width
      const L = await band(split, snapOnly, 0.2, 0.42),
        R = await band(split, cur, 0.58, 0.8),
        X = await band(split, cur, 0.2, 0.42);
      check(
        'split view: left of the line looks as the snapshot does on its own',
        L.mean < 0.5 && L.max <= 3 && X.mean > 10,
        `left vs snapshot ${JSON.stringify(L)}, left vs current ${JSON.stringify(X)}, view ${vr.join('x')}`,
      );
      check('split view: right of the line looks as the current edit does on its own', R.mean < 0.5 && R.max <= 3, JSON.stringify(R));
      r = await fr();
      check('the snapshot applied: nothing compared any more', r === null, JSON.stringify(r));
      await page.evaluate(() => window.__vignetteAgent.setInstant(false));
      await call('open_photo', { path: 'specks.png' });
      await sleep(400);
    }

    // ---- moiré and stripes: measured against the clean versions of the synthetic photos ----
    // q(): renders the open photo at full size and compares it with truth/<name>.png and with the photo as it came in:
    // OKLab chroma and lightness error (x100) inside and outside a box, and the row and column stripe energy; block_err:
    // the error of 8x8 block means, in 8-bit levels, which sees banding and not the fine dither of the output
    const q = (name, box) =>
      page.evaluate(
        async ([name, box]) => {
          const px = async b => {
            const bm = await createImageBitmap(b),
              c = new OffscreenCanvas(bm.width, bm.height),
              g = c.getContext('2d');
            g.drawImage(bm, 0, 0);
            return [g.getImageData(0, 0, bm.width, bm.height).data, bm.width, bm.height];
          };
          const [T, w, h] = await px(await (await fetch('photos/truth/' + name + '.png')).blob()),
            [I] = await px(await (await fetch('photos/' + name + '.png')).blob());
          const [R] = await px((await window.__vignetteAgent.render({ fmt: 'png', sharp: 0, frame: false, exif: false })).blob);
          const lin = v => ((v /= 255) <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
          const lab = (d, i) => {
            const r = lin(d[i]),
              g = lin(d[i + 1]),
              b = lin(d[i + 2]),
              l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
              m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
              s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
            return [
              0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
              1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
              0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
            ];
          };
          const acc = () => ({ c: 0, l: 0, n: 0, moved: 0, blk: new Map() }),
            A = { in: acc(), out: acc() },
            rowE = new Float64Array(h),
            colE = new Float64Array(w);
          let se = 0;
          for (let y = 0; y < h; y++)
            for (let x = 0; x < w; x++) {
              const i = (y * w + x) * 4,
                t = lab(T, i),
                r = lab(R, i),
                inb = box && x >= box[0] * w && x < box[2] * w && y >= box[1] * h && y < box[3] * h,
                a = A[inb ? 'in' : 'out'];
              a.c += Math.hypot(r[1] - t[1], r[2] - t[2]) * 100;
              a.l += Math.abs(r[0] - t[0]) * 100;
              a.n++;
              if (Math.abs(R[i] - I[i]) > 2 || Math.abs(R[i + 1] - I[i + 1]) > 2 || Math.abs(R[i + 2] - I[i + 2]) > 2) a.moved++;
              const e = (R[i] + R[i + 1] + R[i + 2] - T[i] - T[i + 1] - T[i + 2]) / 3;
              {
                const k = (y >> 3) * 4096 + (x >> 3),
                  v = a.blk.get(k) || [0, 0];
                v[0] += e;
                v[1]++;
                a.blk.set(k, v);
              }
              rowE[y] += e / w;
              colE[x] += e / h;
              se += e * e;
            }
          const rms = a => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length),
            f = a => {
              let bs = 0,
                bn = 0;
              for (const [s, n] of a.blk.values())
                if (n === 64) {
                  bs += Math.abs(s / n);
                  bn++;
                }
              return {
                chroma_err: +(a.c / a.n).toFixed(3),
                light_err: +(a.l / a.n).toFixed(3),
                block_err: +(bn ? bs / bn : 0).toFixed(3),
                moved_pct: +((a.moved / a.n) * 100).toFixed(2),
              };
            };
          return {
            in: f(A.in),
            out: f(A.out),
            row_rms: +rms(rowE).toFixed(3),
            col_rms: +rms(colE).toFixed(3),
            psnr: +(10 * Math.log10((255 * 255) / (se / (w * h)))).toFixed(2),
          };
        },
        [name, box],
      );
    const jp = t => {
      try {
        return JSON.parse(t);
      } catch (e) {
        return {};
      }
    };

    // clean photo: both tools at their usual strength leave it essentially as it was
    x = await call('open_photo', { path: 'trip/field.png' });
    const cleanMoved = async () =>
      page.evaluate(async () => {
        const px = async b => {
          const bm = await createImageBitmap(b),
            c = new OffscreenCanvas(bm.width, bm.height),
            g = c.getContext('2d');
          g.drawImage(bm, 0, 0);
          return g.getImageData(0, 0, bm.width, bm.height).data;
        };
        const a = await px((await window.__vignetteAgent.render({ fmt: 'png', sharp: 0, frame: false, exif: false })).blob);
        window.__ref = window.__ref || a;
        const r = window.__ref;
        let n = 0,
          s = 0;
        for (let i = 0; i < a.length; i += 4) {
          const d = Math.max(Math.abs(a[i] - r[i]), Math.abs(a[i + 1] - r[i + 1]), Math.abs(a[i + 2] - r[i + 2]));
          s += d;
          if (d > 2) n++;
        }
        return { moved_pct: +((n / (a.length / 4)) * 100).toFixed(3), mean_abs: +(s / (a.length / 4)).toFixed(3) };
      });
    await page.evaluate(() => {
      window.__ref = null;
    });
    await cleanMoved();
    x = await call('remove_moire', { strength: 50 });
    const cm = await cleanMoved();
    check('remove_moire leaves a clean photo almost untouched', !x.r.isError && cm.moved_pct < 2, JSON.stringify(cm));
    x = await call('remove_moire', { strength: 0 });
    x = await call('remove_stripe_noise', { strength: 50 });
    const cs = await cleanMoved();
    check('remove_stripe_noise leaves a clean photo almost untouched', !x.r.isError && cs.moved_pct < 1, JSON.stringify(cs) + ' ' + x.t.slice(0, 200));
    x = await call('remove_stripe_noise', { strength: 0 });
    x = await call('remove_banding', { strength: 50 });
    const cb = await cleanMoved();
    check('remove_banding leaves a clean photo almost untouched', !x.r.isError && cb.moved_pct < 2, JSON.stringify(cb));
    x = await call('remove_banding', { strength: 0 });

    // moiré, globally
    x = await call('open_photo', { path: 'moire.png' });
    const m0 = await q('moire', MOIRE_BOX);
    x = await call('remove_moire', { strength: 60 });
    const m1 = await q('moire', MOIRE_BOX);
    check(
      'remove_moire takes the colour waves out',
      !x.r.isError && m1.in.chroma_err < m0.in.chroma_err * 0.35 && m1.in.light_err < 1.0,
      `fabric chroma error ${m0.in.chroma_err} > ${m1.in.chroma_err} (${(100 - (m1.in.chroma_err / m0.in.chroma_err) * 100).toFixed(0)}% less), lightness error ${m0.in.light_err} > ${m1.in.light_err}`,
    );
    check(
      'remove_moire keeps real colour edges',
      m1.out.chroma_err < m0.out.chroma_err + 0.4 && m1.out.moved_pct < 3,
      `outside the fabric: chroma error ${m0.out.chroma_err} > ${m1.out.chroma_err}, ${m1.out.moved_pct}% of pixels moved`,
    );
    x = await call('get_photo_state');
    check('moiré setting shows in the photo state', /"moire":60/.test(x.t), x.t.slice(0, 160));
    // moiré, painted in with a mask over the fabric only
    x = await call('remove_moire', { strength: 0 });
    x = await call('add_mask', { type: 'radial', name: 'Fabric', center: [0.575, 0.525], radius: [0.55, 0.33], feather: 10, adjustments: { moire: 100 } });
    const m2 = await q('moire', MOIRE_BOX);
    check(
      'a mask with moire removes it locally',
      !x.r.isError && m2.in.chroma_err < m0.in.chroma_err * 0.5 && m2.out.moved_pct < 3,
      `fabric chroma error ${m0.in.chroma_err} > ${m2.in.chroma_err}, outside ${m2.out.moved_pct}% of pixels moved`,
    );

    // gradient banding: the sky between the top and the wire becomes a smooth ramp; the wire and the buildings stay
    x = await call('open_photo', { path: 'banding.png' });
    const SKY = [0, 0.02, 0.58, 0.3],
      WIRE = [0, 0.315, 0.58, 0.326],
      BLD = [0, 0.72, 1, 1];
    const bk0 = await q('banding', SKY),
      wr0 = await q('banding', WIRE),
      bl0 = await q('banding', BLD);
    x = await call('remove_banding', { strength: 50 });
    const bk1 = await q('banding', SKY),
      wr1 = await q('banding', WIRE),
      bl1 = await q('banding', BLD);
    check('remove_banding runs', !x.r.isError, x.t.slice(0, 120));
    check(
      'remove_banding smooths the steps of a posterised sky',
      bk1.in.block_err < bk0.in.block_err * 0.4 && bk1.in.chroma_err < bk0.in.chroma_err * 0.6,
      `sky 8x8 block error ${bk0.in.block_err} > ${bk1.in.block_err} levels, lightness error ${bk0.in.light_err} > ${bk1.in.light_err}, chroma error ${bk0.in.chroma_err} > ${bk1.in.chroma_err}`,
      bk1.in.block_err < bk0.in.block_err * 0.4 && bk1.in.chroma_err <= bk0.in.chroma_err,
    ); // llvmpipe: the chroma error may miss the 0.6x limit, but must not grow
    check(
      'remove_banding keeps a thin wire and textured buildings',
      wr1.in.light_err < wr0.in.light_err + 0.5 && bl1.in.light_err < bl0.in.light_err + 0.15 && bl1.in.moved_pct < 5,
      `wire lightness error ${wr0.in.light_err} > ${wr1.in.light_err}; buildings ${bl0.in.light_err} > ${bl1.in.light_err}, ${bl1.in.moved_pct}% of pixels moved`,
    );
    // right up to the frame's edges too: a band along the top and the left edge of the sky
    const TOP = [0, 0, 0.58, 0.03],
      LEFT = [0, 0.02, 0.03, 0.3];
    x = await call('remove_banding', { strength: 0 });
    const te0 = await q('banding', TOP),
      le0 = await q('banding', LEFT);
    x = await call('remove_banding', { strength: 50 });
    const te1 = await q('banding', TOP),
      le1 = await q('banding', LEFT);
    // (the first rows of an edge the ramp runs into keep some steps: no pair there spans them; before the fix: 0.77x, 0.35x)
    check(
      'remove_banding smooths the sky up to the frame edges',
      te1.in.block_err < te0.in.block_err * 0.6 && le1.in.block_err < le0.in.block_err * 0.5,
      `top edge block error ${te0.in.block_err} > ${te1.in.block_err}, left edge ${le0.in.block_err} > ${le1.in.block_err}`,
    );
    check('remove_banding reports the strength applied', !x.r.isError && JSON.parse(x.t).applied.strength === 50, x.t.slice(0, 120));
    x = await call('get_photo_state');
    check('debanding shows in the photo state', /"deband":50/.test(x.t), x.t.slice(0, 160));
    x = await call('remove_banding', { strength: 0 });

    // stripes
    x = await call('open_photo', { path: 'stripes.png' });
    const s0 = await q('stripes', [0, 0.44, 1, 0.51]);
    x = await call('remove_stripe_noise', { strength: 50 });
    const js = jp(x.t);
    const s1 = await q('stripes', [0, 0.44, 1, 0.51]);
    check(
      'remove_stripe_noise removes row and column offsets',
      !x.r.isError && s1.row_rms < s0.row_rms * 0.45 && s1.col_rms < s0.col_rms * 0.45 && s1.psnr > s0.psnr + 3,
      `row stripes ${s0.row_rms} > ${s1.row_rms}, column ${s0.col_rms} > ${s1.col_rms} levels rms; PSNR ${s0.psnr} > ${s1.psnr} dB; ${js.ms} ms; found ${JSON.stringify({ rows: js.rows, columns: js.columns })}`,
    );
    check(
      'remove_stripe_noise keeps the real lines',
      s1.in.light_err < s0.in.light_err + 0.3,
      `on the lit bar: lightness error ${s0.in.light_err} > ${s1.in.light_err}`,
    );
    x = await call('remove_stripe_noise', { strength: 50, direction: 'rows' });
    const s2 = await q('stripes');
    const jr2 = jp(x.t);
    check(
      'remove_stripe_noise rows only',
      !x.r.isError && s2.row_rms < s0.row_rms * 0.45 && s2.col_rms > s0.col_rms * 0.7 && jr2.rows && !jr2.columns,
      `rows ${s2.row_rms}, columns ${s2.col_rms} (untouched ${s0.col_rms})`,
    );
    x = await call('remove_stripe_noise', { strength: 0 });

    // HDR look: shadows come up, the window comes down, texture survives in both, the ramp stays smooth, 0 undoes it
    x = await call('open_photo', { path: 'hdr.png' });
    const hq = () =>
      page.evaluate(async () => {
        const bm = await createImageBitmap((await window.__vignetteAgent.render({ fmt: 'png', sharp: 0, frame: false, exif: false })).blob),
          c = new OffscreenCanvas(bm.width, bm.height),
          g = c.getContext('2d');
        g.drawImage(bm, 0, 0);
        const w = bm.width,
          h = bm.height,
          d = g.getImageData(0, 0, w, h).data,
          G = (x, y) => d[(y * w + x) * 4 + 1];
        const box = (x0, x1, y0, y1) => {
          let s = 0,
            t = 0,
            n = 0;
          for (let y = Math.round(y0 * h); y < y1 * h; y++)
            for (let x = Math.round(x0 * w); x < x1 * w; x++) {
              const v = G(x, y);
              s += v;
              t += Math.abs(v - (G(x - 1, y) + G(x + 1, y) + G(x, y - 1) + G(x, y + 1)) / 4);
              n++;
            }
          return { mean: +(s / n).toFixed(2), texture: +(t / n).toFixed(3) };
        };
        const rev = [];
        let drop = 0;
        // the ramp is the same in every row but for the export's dither, half a level either way, which alone can make a step
        // back of two levels in one row: the mean of 40 rows is without it, so a step back of half a level is one of the picture's
        const ramp = Array.from({ length: w }, (_, x) => {
          let s = 0;
          for (let y = Math.round(h * 0.93) - 20, k = 0; k < 40; k++) s += G(x, y + k);
          return s / 40;
        });
        for (let x = 1; x < w; x++)
          if (ramp[x] < ramp[x - 1] - 0.5) {
            rev.push(x + ':' + ramp[x - 1].toFixed(2) + '>' + ramp[x].toFixed(2));
            drop = Math.max(drop, ramp[x - 1] - ramp[x]);
          }
        return { dark: box(0.05, 0.45, 0.15, 0.65), bright: box(0.62, 0.88, 0.2, 0.6), reversals: rev, drop, px: Array.from(d.filter((_, i) => i % 97 === 0)) };
      });
    const h0 = await hq();
    x = await call('apply_hdr_look', { strength: 65, detail: 30, contrast: 10, colour: 15 });
    const jh = jp(x.t);
    const h1 = await hq();
    check(
      'apply_hdr_look lifts the shadows and brings the window down',
      !x.r.isError && h1.dark.mean > h0.dark.mean + 8 && h1.bright.mean < h0.bright.mean - 8,
      `room ${h0.dark.mean} > ${h1.dark.mean}, window ${h0.bright.mean} > ${h1.bright.mean}; ${jh.pyramid_levels} levels, ${jh.ms} ms`,
    );
    check(
      'apply_hdr_look keeps the texture in both',
      h1.dark.texture > h0.dark.texture * 1.2 && h1.bright.texture > h0.bright.texture * 0.8,
      `room texture ${h0.dark.texture} > ${h1.dark.texture}, window ${h0.bright.texture} > ${h1.bright.texture}`,
    );
    check(
      'apply_hdr_look keeps a smooth ramp smooth',
      !h1.reversals.length,
      `steps backwards along the ramp: ${h1.reversals.join(' ') || 'none'}`,
      h1.drop <= 3,
    ); // llvmpipe: a step back of one or two levels
    // pushed hard, an 8-bit photo must not be clipped flat at white, and the edges must not reverse into halos
    x = await call('apply_hdr_look', { strength: 65, detail: 30, brightness: 60, contrast: 100, colour: 15 });
    const h3 = await hq();
    check(
      'apply_hdr_look with strong S-curves keeps the window from clipping',
      !x.r.isError && h3.bright.mean < 252 && h3.bright.texture > h0.bright.texture * 0.6,
      `window ${h0.bright.mean} > ${h3.bright.mean}, texture ${h0.bright.texture} > ${h3.bright.texture}`,
    );
    x = await call('apply_hdr_look', { strength: 100, detail: 100, brightness: 0, contrast: 0, colour: 0 });
    const h4 = await hq();
    check(
      'apply_hdr_look at full strength and detail keeps the ramp smooth',
      !x.r.isError && !h4.reversals.length,
      `steps backwards along the ramp: ${h4.reversals.join(' ') || 'none'}`,
    );
    // strength 0 turns the look off whatever its other settings
    x = await call('apply_hdr_look', { strength: 0, detail: 30, brightness: 20, contrast: 10, colour: 15 });
    const h5 = await hq();
    check(
      'apply_hdr_look at strength 0 turns it off',
      !x.r.isError && h5.px.every((v, i) => v === h0.px[i]),
      `${h5.px.filter((v, i) => v !== h0.px[i]).length} sampled values differ`,
    );
    x = await call('apply_hdr_look', { strength: 0, detail: 0, brightness: 0, contrast: 0, colour: 0 });
    const h2 = await hq();
    check(
      'apply_hdr_look at 0 gives back the photo',
      !x.r.isError && h2.px.every((v, i) => v === h0.px[i]),
      `${h2.px.filter((v, i) => v !== h0.px[i]).length} sampled values differ`,
    );
    x = await call('open_photo', { path: 'stripes.png' }); // back to the striped photo, for Auto below

    // Auto finds the clean-up a photo needs: stripes, impulse noise; and leaves clean photos alone
    const autoOf = () =>
      page.evaluate(() => {
        const a = window.__app,
          t = a.autoParams(a.S.cur.stats);
        return {
          stripes: t.stripes || 0,
          stripeDir: t.stripeDir,
          impulse: t.impulse || 0,
          impulseWin: t.impulseWin,
          sharpen: t.sharpen || 0,
          descreen: t.descreen || 0,
        };
      });
    let au = await autoOf();
    check('Auto finds stripes in both directions', au.stripes > 0 && au.stripeDir === 0, JSON.stringify(au));
    x = await call('open_photo', { path: 'specks.png' });
    au = await autoOf();
    check('Auto finds impulse noise', au.impulse > 0 && !au.stripes, JSON.stringify(au));
    await page.evaluate(async () => {
      const a = window.__app;
      a.runAuto();
      await new Promise(r => setTimeout(r, 900));
      await a.idle();
    });
    au = await page.evaluate(() => ({ impulse: window.__app.P.impulse, hist: window.__app.S.cur.hist.at(-1).label }));
    check('Auto sets impulse noise removal', au.impulse > 0 && au.hist === 'Auto tone', JSON.stringify(au));
    await page.evaluate(() => window.__app.undo());
    await page.evaluate(async () => {
      const a = window.__app;
      await a.developShow();
      await a.idle();
    });
    au = await page.evaluate(() => ({ impulse: window.__app.P.impulse, hist: window.__app.S.cur.hist.at(-1).label }));
    check('Fix it sets impulse noise removal too', au.impulse > 0 && /^Fix it/.test(au.hist), JSON.stringify(au));
    await page.evaluate(() => window.__app.undo());
    await page.evaluate(() => window.__app.undo());

    // pasting with Masks ticked used to throw (syncMasks() was called with no arguments) before the tween and commit
    const pm = await page.evaluate(async () => {
      const a = window.__app;
      a.addMask('linear', true);
      const n0 = a.P.masks.length;
      a.copySettings(['masks', 'light'], a.S.cur);
      a.P.masks.length = 0;
      const n1 = 0;
      let err = null;
      try {
        await a.pasteGroups(['masks', 'light'], 'Paste edits');
      } catch (e) {
        err = String(e);
      }
      return { err, n0, n1, n2: a.P.masks.length, hist: a.S.cur.hist.at(-1).label };
    });
    check('pasting with Masks ticked adds the masks and commits', !pm.err && pm.n0 > pm.n1 && pm.n2 === pm.n0 && pm.hist === 'Paste edits', JSON.stringify(pm));
    await page.evaluate(() => window.__app.undo());

    // Paste and Sync copy mask groups whole, keep the photo's own groups with the selection on its mask, and let a running
    // paste land and commit first (it used to be dropped, or to go on writing over what was synced)
    const pg = await page.evaluate(async () => {
      const a = window.__app,
        I = a.S.cur,
        hi0 = I.hi,
        fill = list => {
          a.P.masks.length = 0;
          for (const [type, op] of list) {
            a.addMask(type, true);
            if (op) a.P.masks.at(-1).op = op;
          }
        },
        show = () => a.P.masks.map(m => (m.op ? m.op + ' ' : '') + m.type).join(', '),
        labels = n => I.hist.slice(-n).map(h => h.label);
      fill([['radial'], ['linear', 'sub'], ['brush'], ['linear', 'int']]);
      a.P.exposure = 0.7;
      a.copySettings(['masks', 'light'], I);
      const from = { P: JSON.parse(JSON.stringify(a.S.clipP)), name: 'copy' };
      const own = [['linear'], ['brush'], ['linear', 'add']];
      fill(own);
      a.S.sel = 1;
      a.P.exposure = 0;
      await a.pasteGroups(['masks'], 'Paste masks');
      const pasted = show(),
        sel = a.P.masks[a.S.sel].type;
      a.pasteGroups(['light'], 'First'); // still gliding when the next one starts
      const gliding = a.tweening() > 0;
      a.S.clipP.exposure = 0.2;
      await a.pasteGroups(['light'], 'Second');
      const two = labels(2),
        second = a.P.exposure;
      a.S.clipP.exposure = 1;
      a.pasteGroups(['light'], 'Third');
      fill(own);
      const n = a.applySync(from, [I], ['masks', 'light'], 'Synced');
      await new Promise(r => setTimeout(r, 600));
      const r = { pasted, sel, gliding, two, second, n, synced: show(), last: labels(2), exposure: a.P.exposure, left: a.tweening() };
      while (I.hi > hi0) a.undo();
      return r;
    });
    const merged = 'brush, add linear, radial, sub linear';
    check('Paste copies whole mask groups and keeps the selection on its mask', pg.pasted === merged && pg.sel === 'brush', JSON.stringify(pg));
    check(
      'a paste still gliding lands and commits before the next one',
      pg.gliding && pg.two.join() === 'First,Second' && pg.second === 0.2,
      JSON.stringify(pg),
    );
    check(
      'Sync onto the open photo copies whole mask groups and is not written over by a running paste',
      pg.n === 1 && pg.synced === merged && pg.last.join() === 'Third,Synced' && pg.exposure === 0.7 && !pg.left,
      JSON.stringify(pg),
    );

    // tapping an object when the photo already has the most masks it can carry used to throw a TypeError after the toast
    // (objectAt() called .then() on the null placeGrown() returns): try points until one finds an object
    const om = await page.evaluate(() => {
      const a = window.__app;
      if (!a.gl()) return { gl: false };
      const hi0 = a.S.cur.hi,
        t = /** @type {HTMLElement} */ (document.getElementById('toast'));
      while (a.addMask('linear', true));
      const n = a.P.masks.length;
      let err = null,
        toast = '';
      for (const [u, v] of [
        [0.5, 0.5],
        [0.3, 0.6],
        [0.7, 0.6],
        [0.5, 0.75],
        [0.3, 0.3],
        [0.7, 0.3],
        [0.5, 0.25],
      ]) {
        t.textContent = '';
        try {
          a.objectAt(u, v);
        } catch (e) {
          err = String(e);
          break;
        }
        toast = t.textContent;
        if (/masks/.test(toast)) break;
      }
      const out = { gl: true, err, toast, n, n2: a.P.masks.length };
      while (a.S.cur.hi > hi0) a.undo();
      return out;
    });
    check(
      'tapping an object with every mask slot taken only says so',
      !om.gl || (!om.err && /can carry \d+ masks/.test(om.toast) && om.n2 === om.n && om.n > 0),
      JSON.stringify(om),
    );
    for (const f of ['trip/field.png', ...SAMPLES.map(f => 'samples/' + f)]) {
      x = await call('open_photo', { path: f });
      au = await autoOf();
      const lv = await page.evaluate(() => {
        const a = window.__app,
          info = {},
          r = a.findHorizon(a.S.cur, info);
        return (r == null ? 'none' : r) + ' conf ' + (info.conf || 0).toFixed(2);
      });
      check(
        'Auto leaves ' + f + ' without impulse, stripe or halftone removal',
        !x.r.isError && !au.impulse && !au.stripes && !au.descreen,
        JSON.stringify(au) + '; horizon ' + lv,
      );
      // not a print, as shot or pushed one and two stops over (a blown sky or skin piles up at 255 like paper)
      const pf = await page.evaluate(async () => {
        const a = window.__app,
          I = a.S.cur,
          out = [a.printRange(I.stats) ? 'as shot' : null];
        const src = a.readSource(I, I.src.w, I.src.h || Math.round((I.src.w * I.h) / I.w)),
          n = src.length / 4;
        for (const ev of [1, 2]) {
          const hs = new Uint32Array(256),
            k = 2 ** ev,
            f = v => {
              v /= 255;
              const l = Math.min(1, (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * k);
              return l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;
            };
          for (let i = 0; i < src.length; i += 4) hs[Math.round(255 * (0.2126 * f(src[i]) + 0.7152 * f(src[i + 1]) + 0.0722 * f(src[i + 2])))]++;
          if (a.printLevels(a.printPeaks(hs, n))) out.push('+' + ev + ' EV');
        }
        return out.filter(Boolean);
      });
      check('Auto does not take ' + f + ' for a print', !pf.length, pf.length ? 'taken for a print: ' + pf.join(', ') : 'as shot, +1 EV and +2 EV all photos');
    }
    // a scanned print: Auto keeps the white paper white and the ink black, and finds no impulse noise in the halftone
    for (const scan of ['scan.png', 'scan16.tif']) {
      x = await call('open_photo', { path: scan });
      const is16 = /tif$/.test(scan),
        sfx = is16 ? ' (a 16-bit TIFF, float source)' : '';
      if (is16)
        check('a 16-bit TIFF scan opens as a float source', !x.r.isError && (await page.evaluate(() => !!window.__app.S.cur.src.hdr)), x.t.slice(0, 200));
      {
        const lum = () =>
          page.evaluate(async () => {
            const bl = await window.__vignetteAgent.preview(1024),
              bm = await createImageBitmap(bl),
              c = new OffscreenCanvas(bm.width, bm.height),
              g = c.getContext('2d');
            g.drawImage(bm, 0, 0);
            const d = g.getImageData(0, 0, bm.width, bm.height).data,
              hs = new Uint32Array(256),
              n = d.length / 4;
            for (let i = 0; i < d.length; i += 4) hs[Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2])]++;
            const pc = p => {
              let acc = 0;
              for (let i = 0; i < 256; i++) {
                acc += hs[i];
                if (acc >= n * p) return i;
              }
              return 255;
            };
            return { p02: pc(0.02), p10: pc(0.1), p90: pc(0.9) };
          });
        const t = await page.evaluate(() => {
          const a = window.__app,
            t = a.autoParams(a.S.cur.stats);
          return {
            exposure: t.exposure,
            whites: t.whites,
            blacks: t.blacks,
            highlights: t.highlights,
            shadows: t.shadows,
            contrast: t.contrast,
            impulse: t.impulse || 0,
            stripes: t.stripes || 0,
            descreen: t.descreen || 0,
          };
        });
        check('Auto finds the halftone screen of the picture on a scanned page' + sfx, t.descreen > 0, JSON.stringify(t));
        check(
          'Auto on a scanned page does not flatten it' + sfx,
          !x.r.isError && t.contrast >= 0 && t.blacks <= 0 && t.whites >= 0 && t.exposure >= 0 && t.highlights > -20 && !t.impulse && !t.stripes,
          JSON.stringify(t),
        );
        const l0 = await lum();
        await page.evaluate(async () => {
          const a = window.__app;
          a.runAuto();
          await new Promise(r => setTimeout(r, 900));
          await a.idle();
        });
        const l1 = await lum();
        check(
          "Auto keeps a scanned page's paper white and its range" + sfx,
          l1.p90 >= l0.p90 - 3 && l1.p90 - l1.p10 >= l0.p90 - l0.p10 - 3,
          `p10 to p90 of the preview ${l0.p10}-${l0.p90} before, ${l1.p10}-${l1.p90} after Auto`,
        );
        // the full range: the paper at white, the ink at black (the page's paper is 249 and its type 14 before)
        check(
          'Auto stretches a scanned page to the full range' + sfx,
          l1.p90 >= 254 && l1.p02 <= 3,
          `paper (p90) ${l0.p90} to ${l1.p90}, ink (p2) ${l0.p02} to ${l1.p02}`,
        );
        await page.evaluate(() => window.__app.undo());
        // Fix it does the same for a print: no highlight recovery, vignette, masks or look on top
        await page.evaluate(async () => {
          const a = window.__app;
          await a.developShow();
          await a.idle();
        });
        const l2 = await lum();
        const fx = await page.evaluate(() => {
          const P = window.__app.P;
          return {
            hist: window.__app.S.cur.hist.at(-1).label,
            look: P.look,
            vignette: P.vignette,
            highlights: P.highlights,
            shadows: P.shadows,
            masks: P.masks.length,
            descreen: P.descreen,
          };
        });
        check(
          'Fix it stretches a scanned page to the full range too, and descreens it' + sfx,
          /^Fix it: full range/.test(fx.hist) &&
            fx.descreen > 0 &&
            fx.look === 'none' &&
            !fx.vignette &&
            !fx.highlights &&
            !fx.shadows &&
            !fx.masks &&
            l2.p90 >= 254 &&
            l2.p02 <= 3,
          JSON.stringify(fx) + `; paper ${l2.p90}, ink ${l2.p02}`,
        );
        await page.evaluate(() => window.__app.undo());
        // descreen by hand: the screen of the picture (6 px) is found and its dots removed; the type and paper stay as they were
        x = await call('remove_halftone', { strength: 60 });
        const jd = jp(x.t);
        const dq = await page.evaluate(() => {
          const a = window.__app,
            I = a.S.cur,
            w = I.src.w,
            h = I.src.h,
            s0 = a.E.readSource(I.src, w, h),
            s1 = a.E.readSource(I.imp.out, w, h),
            k = w / 2000;
          const box = b => b.map(v => Math.round(v * k));
          const fine = (px, [x0, y0, x1, y1]) => {
            let s = 0,
              n = 0;
            for (let y = y0 + 4; y < y1 - 4; y += 2)
              for (let x = x0 + 4; x < x1 - 4; x += 2) {
                let m = 0;
                for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) m += px[((y + j) * w + x + i) * 4 + 1];
                const d = px[(y * w + x) * 4 + 1] - m / 49;
                s += d * d;
                n++;
              }
            return Math.sqrt(s / n);
          };
          const diff = ([x0, y0, x1, y1]) => {
            let s = 0,
              n = 0;
            for (let y = y0; y < y1; y++)
              for (let x = x0; x < x1; x++)
                for (let c = 0; c < 3; c++) {
                  const i = (y * w + x) * 4 + c;
                  s += Math.abs(s1[i] - s0[i]);
                  n++;
                }
            return s / n;
          };
          const ph = box([1100, 600, 1870, 1560]);
          return {
            before: +fine(s0, ph).toFixed(1),
            after: +fine(s1, ph).toFixed(1),
            type: +diff(box([100, 600, 900, 1650])).toFixed(3),
            headline: +diff(box([90, 90, 1910, 430])).toFixed(3),
          };
        });
        check(
          'remove_halftone finds the screen of a scanned picture and removes its dots' + sfx,
          !x.r.isError && jd.screen_found && Math.abs(jd.screen_pitch_px - 6) < 0.4 && dq.after < dq.before * 0.35,
          `pitch ${jd.screen_pitch_px} px, ${jd.screens} screen(s), ${jd.ms} ms at ${jd.size}; fine detail in the picture ${dq.before} to ${dq.after} levels rms`,
        );
        check(
          'remove_halftone leaves the type beside it as it was' + sfx,
          dq.type < 0.3 && dq.headline < 0.3,
          `mean change on the column of type ${dq.type}, on the headline ${dq.headline} levels`,
        );
        x = await call('remove_halftone', { strength: 0 });
      }
    }
    x = await call('open_photo', { path: 'samples/' + SAMPLES[0] });
    x = await call('remove_halftone', { strength: 60 });
    check('remove_halftone finds no screen in a photo and changes nothing', !x.r.isError && jp(x.t).screen_found === false, x.t.slice(0, 200));
    x = await call('remove_halftone', { strength: 0 });
    x = await call('open_photo', { path: 'specks.png' });
    // 100% must stay selectable when it is within a hair of Fit (it used to snap back to Fit and stick there)
    {
      const vp = page.viewportSize();
      await page.setViewportSize({ width: 2200, height: 1400 });
      await sleep(300);
      const v0 = await page.evaluate(() => {
        const v = document.querySelector('#view');
        return [v.clientWidth, v.clientHeight];
      });
      await page.setViewportSize({ width: 2200 - v0[0] + Math.round(1200 * 1.01 + 52), height: 1400 });
      await sleep(300); // Fit = 1.01 for the 1200x900 photo
      const zoomv = () => page.evaluate(() => document.querySelector('#zoomv').textContent);
      const one = async () => {
        await page.evaluate(() => document.querySelector('#b-one').click());
        await sleep(250);
        return zoomv();
      };
      await page.evaluate(() => document.querySelector('#b-fit').click());
      await sleep(250);
      const a = await zoomv(),
        b = await one(),
        c = await one(),
        d = await one();
      check('100% and Fit toggle when they are nearly equal', a === 'Fit' && b === '100%' && c === 'Fit' && d === '100%', [a, b, c, d].join(' > '));
      await page.evaluate(() => document.querySelector('#b-fit').click());
      await page.setViewportSize(vp);
      await sleep(300);
    }
    x = await call('open_photo', { path: 'trip/field.png' });

    // instant mode: off, a step lasts at least 1.25 s so a person can follow it; on, it applies at once
    {
      const timed = async v => {
        const t0 = Date.now();
        const y = await call('set_adjustments', { values: { contrast: v } });
        return { ms: Date.now() - t0, ok: !y.r.isError };
      };
      const off = await timed(5);
      x = await call('set_instant', { on: true });
      check('set_instant turns instant mode on', !x.r.isError && /"instant":true/.test(x.t), x.t.slice(0, 120));
      const on = await timed(10),
        st = await page.evaluate(() => window.__vignetteAgent.state().settings_changed_from_neutral || {});
      check(
        'instant mode applies steps without the pause',
        off.ok && on.ok && off.ms >= 1200 && on.ms < 900 && st.contrast === 10,
        off.ms + ' ms animated, ' + on.ms + ' ms instant, contrast ' + st.contrast,
      );
      x = await call('set_instant', { on: false });
      check('set_instant turns instant mode off', !x.r.isError && /"instant":false/.test(x.t), x.t.slice(0, 120));
      x = await call('set_instant', { on: 'yes' });
      check('set_instant refuses a non-boolean', x.r.isError, x.t.slice(0, 120));
    }

    // the six tools no other check calls: tone curve, colour mixer, colour grading, looks, select_region, update_mask. Each changes the
    // recipe (read through window.__app.P) and the rendered preview; a bad argument is refused where the tool validates it
    {
      await call('set_instant', { on: true });
      const rp = () =>
        page.evaluate(() => {
          const P = window.__app.P;
          return JSON.parse(
            JSON.stringify({
              curve: P.curve,
              hsl: P.hsl,
              grade: P.grade,
              look: P.look,
              lookAmt: P.lookAmt,
              masks: P.masks.map(m => ({ name: m.name, type: m.type, invert: m.invert, opacity: m.opacity, adj: m.adj, raster: !!m.raster })),
            }),
          );
        });
      // mean colour of the whole preview, and of a box (fractions of the frame): [r, g, b, luma]
      const pv = (box = [0, 0, 1, 1]) =>
        page.evaluate(async box => {
          const bm = await createImageBitmap(await window.__vignetteAgent.preview(256)),
            c = new OffscreenCanvas(bm.width, bm.height),
            g = c.getContext('2d');
          g.drawImage(bm, 0, 0);
          const d = g.getImageData(0, 0, bm.width, bm.height).data,
            s = [0, 0, 0],
            W = bm.width,
            H = bm.height;
          let n = 0;
          for (let y = Math.floor(box[1] * H); y < box[3] * H; y++)
            for (let xx = Math.floor(box[0] * W); xx < box[2] * W; xx++) {
              const i = (y * W + xx) * 4;
              s[0] += d[i];
              s[1] += d[i + 1];
              s[2] += d[i + 2];
              n++;
            }
          const m = s.map(v => v / n);
          return [...m, 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]];
        }, box);
      const dist = (a, b) => Math.max(...[0, 1, 2].map(k => Math.abs(a[k] - b[k])));
      const jt = t => {
        try {
          return JSON.parse(t);
        } catch (e) {
          return {};
        }
      };
      x = await call('open_photo', { path: 'samples/' + SAMPLES[0] });
      await sleep(600);
      const r0 = await rp(),
        p0 = await pv();
      // tone curve: a matte lift of the blacks raises the darkest tones of the render; the other channels' curves stay as they were
      x = await call('set_tone_curve', {
        channel: 'rgb',
        points: [
          [0, 0.25],
          [1, 1],
        ],
      });
      let r1 = await rp(),
        p1 = await pv();
      check(
        'set_tone_curve sets the curve and the preview shows it (blacks lifted)',
        !x.r.isError && JSON.stringify(r1.curve.rgb) === '[[0,0.25],[1,1]]' && JSON.stringify(r1.curve.r) === JSON.stringify(r0.curve.r) && p1[3] > p0[3] + 3,
        x.t.slice(0, 100) + ' mean luma ' + p0[3].toFixed(1) + ' > ' + p1[3].toFixed(1),
      );
      x = await call('set_tone_curve', {
        channel: 'b',
        points: [
          [0, 0],
          [0.5, 0.2],
          [1, 1],
        ],
      });
      r1 = await rp();
      const p1b = await pv();
      check(
        'set_tone_curve on one channel (b) darkens only blue',
        !x.r.isError &&
          r1.curve.b[1][1] === 0.2 &&
          JSON.stringify(r1.curve.g) === JSON.stringify(r0.curve.g) &&
          p1b[2] < p1[2] - 5 &&
          Math.abs(p1b[1] - p1[1]) < 1,
        'rgb ' + p1.map(Math.round) + ' > ' + p1b.map(Math.round),
      );
      for (const [what, args] of [
        ['one point', { channel: 'rgb', points: [[0.5, 0.2]] }],
        ['no points', { channel: 'rgb', points: [] }],
        ['points that are not pairs', { channel: 'rgb', points: ['a', 'b', 'c'] }],
      ]) {
        x = await call('set_tone_curve', args);
        check('set_tone_curve refuses ' + what, x.r.isError && JSON.stringify((await rp()).curve.b) === JSON.stringify(r1.curve.b), x.t.slice(0, 100));
      }
      x = await call('set_tone_curve', {
        channel: 'rgb',
        points: [
          [0, 0],
          [1, 1],
        ],
      });
      await call('set_tone_curve', {
        channel: 'b',
        points: [
          [0, 0],
          [1, 1],
        ],
      });
      check('set_tone_curve with the identity points puts the curve back', !x.r.isError && dist(await pv(), p0) <= 1, '');
      // colour mixer: the band's hue, saturation and luminance land in P.hsl at that band's index and nowhere else (names are not case sensitive); strong shifts move the render
      x = await call('set_color_mixer', { band: 'Blue', hue: 40, saturation: -100, luminance: 30 });
      r1 = await rp();
      const pm = await pv();
      check(
        'set_color_mixer stores the band and moves the render',
        !x.r.isError &&
          JSON.stringify(r1.hsl[5]) === '[40,-100,30]' &&
          r1.hsl.every((b, k) => k === 5 || JSON.stringify(b) === JSON.stringify(r0.hsl[k])) &&
          dist(pm, p0) >= 1,
        JSON.stringify(jt(x.t)) + ' max channel change ' + dist(pm, p0).toFixed(1),
      );
      x = await call('set_color_mixer', { band: 'blue', saturation: 20 });
      r1 = await rp();
      check('set_color_mixer keeps the values it was not given', !x.r.isError && JSON.stringify(r1.hsl[5]) === '[40,20,30]', JSON.stringify(r1.hsl[5]));
      x = await call('set_color_mixer', { band: 'blue', hue: 500, luminance: -500 });
      r1 = await rp();
      check('set_color_mixer clamps to -100..100', !x.r.isError && r1.hsl[5][0] === 100 && r1.hsl[5][2] === -100, JSON.stringify(r1.hsl[5]));
      x = await call('set_color_mixer', { band: 'cyan', hue: 10 });
      check('set_color_mixer refuses an unknown band', x.r.isError && JSON.stringify((await rp()).hsl) === JSON.stringify(r1.hsl), x.t.slice(0, 100));
      for (let b = 0; b < 8; b++)
        await call('set_color_mixer', {
          band: ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'][b],
          hue: 0,
          saturation: 0,
          luminance: 0,
        });
      // colour grading: each zone's hue, saturation and luminance, blending and balance; shadows tinted blue-ish pull the dark pixels towards blue
      const pd = await pv();
      x = await call('set_color_grading', { shadows: { hue: 256, saturation: 80, luminance: 0 }, blending: 30, balance: -20 });
      r1 = await rp();
      const pg = await pv();
      check(
        'set_color_grading stores the zones, blending and balance',
        !x.r.isError && JSON.stringify(r1.grade) === JSON.stringify({ sh: [256, 80, 0], mid: [0, 0, 0], hi: [0, 0, 0], blend: 30, balance: -20 }),
        JSON.stringify(r1.grade),
      );
      check(
        'set_color_grading tints the preview (more blue-over-red than before)',
        pg[2] - pg[0] > pd[2] - pd[0] + 2,
        'blue minus red ' + (pd[2] - pd[0]).toFixed(1) + ' > ' + (pg[2] - pg[0]).toFixed(1),
      );
      x = await call('set_color_grading', { midtones: { hue: -90, saturation: 500, luminance: 500 } });
      r1 = await rp();
      check(
        'set_color_grading wraps hue to 0..360, clamps the rest and keeps the other zones',
        !x.r.isError && JSON.stringify(r1.grade.mid) === '[270,100,100]' && JSON.stringify(r1.grade.sh) === '[256,80,0]' && r1.grade.blend === 30,
        JSON.stringify(r1.grade),
      );
      await call('set_color_grading', {
        shadows: { hue: 0, saturation: 0, luminance: 0 },
        midtones: { hue: 0, saturation: 0, luminance: 0 },
        highlights: { hue: 0, saturation: 0, luminance: 0 },
        blending: 50,
        balance: 0,
      });
      check('set_color_grading with every zone at 0 puts the render back', dist(await pv(), p0) <= 1, '');
      // looks: apply_look sets the look id and strength, by id or by name, and the render follows the strength; 0 % is the photo again
      const lt = (await client.listTools()).tools.find(t => t.name === 'apply_look'),
        lk =
          lt.description
            .replace(/^.*Looks: /, '')
            .split(', ')
            .map(l => l.split(' ')[0])
            .find(l => l !== 'none') || 'verde'; // the first look the tool lists after none
      x = await call('apply_look', { look: lk, strength: 100 });
      r1 = await rp();
      const pl = await pv();
      check(
        'apply_look sets the look and its strength, and the render changes',
        !x.r.isError && r1.look === lk && r1.lookAmt === 100 && dist(pl, p0) >= 3,
        lk + ' ' + JSON.stringify(jt(x.t).applied) + ' change ' + dist(pl, p0).toFixed(1),
      );
      x = await call('apply_look', { look: lk, strength: 30 });
      r1 = await rp();
      const pl3 = await pv();
      check(
        'apply_look at a lower strength moves the render less',
        !x.r.isError && r1.lookAmt === 30 && dist(pl3, p0) < dist(pl, p0),
        'change ' + dist(pl, p0).toFixed(1) + ' at 100, ' + dist(pl3, p0).toFixed(1) + ' at 30',
      );
      x = await call('apply_look', { look: lk.toUpperCase(), strength: 900 });
      r1 = await rp();
      check(
        'apply_look takes the look in any case and clamps the strength to 100',
        !x.r.isError && r1.look === lk && r1.lookAmt === 100,
        JSON.stringify([r1.look, r1.lookAmt]),
      );
      x = await call('apply_look', { look: 'no-such-look' });
      check('apply_look refuses an unknown look and keeps the current one', x.r.isError && (await rp()).look === lk, x.t.slice(0, 100));
      x = await call('apply_look', { look: 'none', strength: 100 });
      check('apply_look none gives back the photo', !x.r.isError && (await rp()).look === 'none' && dist(await pv(), p0) <= 1, '');
      // select_region on the bright window of hdr.png (x 55..95 %, y 10..70 % of the frame): a mask grown from a box and points, with an exposure cut
      x = await call('open_photo', { path: 'hdr.png' });
      await sleep(600);
      const WIN = [0.62, 0.2, 0.88, 0.6],
        ROOM = [0.05, 0.15, 0.45, 0.65],
        w0 = await pv(WIN),
        o0 = await pv(ROOM),
        n0 = (await rp()).masks.length;
      x = await call('select_region', {
        name: 'Window',
        boxes: [[550, 100, 950, 700]],
        inside: [
          [750, 400],
          [650, 200],
          [850, 500],
        ],
        outside: [
          [250, 400],
          [300, 200],
        ],
        adjustments: { exposure: -1.5 },
      });
      let jr3 = jt(x.t),
        r3 = await rp(),
        m3 = r3.masks[jr3.index];
      const w1 = await pv(WIN),
        o1 = await pv(ROOM);
      check(
        'select_region adds a grown mask with its coverage and adjustments',
        !x.r.isError &&
          r3.masks.length === n0 + 1 &&
          jr3.index === n0 &&
          m3 &&
          m3.name === 'Window' &&
          m3.raster &&
          jr3.coverage_percent >= 12 &&
          jr3.coverage_percent <= 40 &&
          jr3.applied.exposure === -1.5 &&
          m3.adj.exposure === -1.5,
        x.t.slice(0, 200),
      );
      check(
        'select_region darkens the window and leaves the room alone',
        w1[3] < w0[3] - 15 && Math.abs(o1[3] - o0[3]) < 3,
        'window luma ' + w0[3].toFixed(1) + ' > ' + w1[3].toFixed(1) + ', room ' + o0[3].toFixed(1) + ' > ' + o1[3].toFixed(1),
      );
      x = await call('select_region', { name: 'Nothing' });
      check('select_region refuses a call with no points and no box', x.r.isError && (await rp()).masks.length === n0 + 1, x.t.slice(0, 100));
      // update_mask: adjustments, amount, invert, remove on the mask just made
      x = await call('update_mask', { index: n0, adjustments: { exposure: -3 } });
      r3 = await rp();
      const w2 = await pv(WIN);
      check(
        "update_mask changes the mask's adjustments and the render follows",
        !x.r.isError && r3.masks[n0].adj.exposure === -3 && w2[3] < w1[3] - 5,
        'window luma ' + w1[3].toFixed(1) + ' > ' + w2[3].toFixed(1) + ' ' + x.t.slice(0, 80),
      );
      x = await call('update_mask', { index: n0, amount: 0 });
      r3 = await rp();
      const w3 = await pv(WIN);
      check(
        'update_mask amount 0 switches the mask off',
        !x.r.isError && r3.masks[n0].opacity === 0 && Math.abs(w3[3] - w0[3]) <= 1,
        'window luma ' + w0[3].toFixed(1) + ' > ' + w3[3].toFixed(1),
      );
      x = await call('update_mask', { index: n0, amount: 100, invert: true });
      r3 = await rp();
      const w4 = await pv(WIN),
        o4 = await pv(ROOM);
      check(
        'update_mask invert moves the effect from the window to the rest of the photo',
        !x.r.isError && r3.masks[n0].invert === true && r3.masks[n0].opacity === 100 && Math.abs(w4[3] - w0[3]) < 3 && o4[3] < o0[3] - 3,
        'window luma ' + w0[3].toFixed(1) + ' > ' + w4[3].toFixed(1) + ', room ' + o0[3].toFixed(1) + ' > ' + o4[3].toFixed(1),
      );
      for (const [what, args] of [
        ['an index past the last mask', { index: 99, amount: 50 }],
        ['a negative index', { index: -1, remove: true }],
        ['an index that is not a number', { index: 'x' }],
      ]) {
        x = await call('update_mask', args);
        check('update_mask refuses ' + what, x.r.isError && (await rp()).masks.length === n0 + 1, x.t.slice(0, 100));
      }
      x = await call('update_mask', { index: n0, remove: true });
      r3 = await rp();
      check(
        'update_mask remove deletes the mask and the render is the photo again',
        !x.r.isError && /"removed":true/.test(x.t) && r3.masks.length === n0 && dist(await pv(WIN), w0) <= 1,
        x.t.slice(0, 100),
      );
      await call('set_instant', { on: false });
      await call('open_photo', { path: 'trip/field.png' });
    }

    // the in-app Claude panel builds its prompt and sends it (a mocked Claude: no network, no key)
    {
      const r = await page.evaluate(async () => {
        const a = window.__app,
          rec = a.mock({ text: 'Done.' });
        await a.ask('make it a little warmer');
        const c = rec.calls.find(c => !c.check);
        return {
          n: rec.calls.length,
          asks: !!(c && typeof c.input === 'string' && c.input.includes('The viewer asks: "make it a little warmer"')),
          outcome: a.last && a.last.ask && a.last.ask.outcome,
        };
      });
      check('the Claude panel builds and sends its prompt', r.n >= 1 && r.asks, r.n + ' calls, ' + r.outcome);
    }

    // a hidden tab gets no animation frames: the tools must still finish
    // (headless browsers never hide a tab, so the page is made to report hidden, which is all the tools look at)
    await page.evaluate(() => {
      for (const [k, v] of [
        ['hidden', true],
        ['visibilityState', 'hidden'],
      ])
        Object.defineProperty(document, k, { configurable: true, get: () => v });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const vis = await page.evaluate(() => document.visibilityState);
    check('the tab is hidden for the background check', vis === 'hidden' && (await page.evaluate(() => document.hidden)), vis);
    try {
      const t0 = Date.now();
      x = await Promise.race([call('set_adjustments', { values: { contrast: 15 } }), sleep(20000).then(() => ({ r: { isError: true }, t: 'timeout' }))]);
      check('works while the tab is in the background', !x.r.isError, Date.now() - t0 + ' ms ' + x.t.slice(0, 80));
    } finally {
      await page.evaluate(() => {
        delete document.hidden;
        delete document.visibilityState;
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }

    // another site may not save files through the server
    const r = await fetch(ORIGIN + '/api/exports?name=x.jpg', { method: 'POST', headers: { origin: 'https://evil.example' }, body: 'x' });
    check('exports refuse other origins', r.status === 403, 'HTTP ' + r.status);
    const http = await import('node:http');
    const code = await new Promise(res =>
      http
        .get({ host: '127.0.0.1', port: PORT, path: '/', headers: { host: 'evil.example:' + PORT } }, r => {
          r.resume();
          res(r.statusCode);
        })
        .on('error', () => res(0)),
    );
    check('server refuses foreign Host headers (DNS rebinding)', code === 421, 'HTTP ' + code);

    // ?instant=1 starts the page in instant mode (relay=1: this tab must not join the relay)
    {
      const p2 = await (await browser.newContext()).newPage();
      await exposeHooks(p2);
      const mode = async q => {
        await p2.goto(ORIGIN + '/?relay=1' + q, { waitUntil: 'load' });
        return p2.evaluate(() => window.__vignetteAgent.instantMode().instant);
      };
      const a = await mode(''),
        b = await mode('&instant=1'),
        c = await mode('&instant'),
        d = await mode('&instant=0');
      check('?instant=1 starts in instant mode', !a && b && c && !d, [a, b, c, d].join(' '));
      await p2.close();
    }

    check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } finally {
    for (const f of cleanup.reverse()) await f().catch(() => {});
  }
}

const ALL = ['chromium', 'firefox'];
const pick = process.argv.slice(2).filter(a => ALL.includes(a));
for (const name of pick.length ? pick : ALL) {
  try {
    await runSuite(name);
  } catch (e) {
    check(
      'suite ran to the end',
      false,
      String((e && e.stack) || e)
        .split('\n')
        .slice(0, 3)
        .join(' | '),
    );
  }
}
const failed = results.filter(r => !r.ok),
  known = results.filter(r => r.known);
if (known.length) console.log('\nKnown software-GL failures (tolerated, see tests/software-gl-known-failures.txt):\n  ' + known.map(r => r.name).join('\n  '));
if (failed.length) console.log('\nFailed:\n  ' + failed.map(r => r.name).join('\n  '));
console.log(
  `\n${results.length - failed.length - known.length}/${results.length} passed` +
    (known.length ? `, ${known.length} known software-GL failure(s) tolerated` : ''),
);
process.exit(failed.length ? 1 : 0);
