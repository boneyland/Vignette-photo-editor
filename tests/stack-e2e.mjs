// Stacking in the browser: a synthetic handheld burst in the photos folder is stacked two ways, by an agent through the
// relay (stack_photos) and by hand in the Library (Select, Stack, Stack N photos). Checks that the stack opens as a new
// photo, that its full-size export is closer to the noise-free truth than any one frame by about √N, that a subject
// moving through one frame leaves no ghost, and that it is kept in the library.
// usage: node tests/stack-e2e.mjs [chromium|firefox]   (PORT=… RELAY_PORT=… pick other ports; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
import { relayPortFree, startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { chromium, firefox } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PORT = +process.env.PORT || 8080,
  RELAY = +process.env.RELAY_PORT || 9333,
  ORIGIN = `http://localhost:${PORT}`,
  HEADED = !!process.env.HEADED;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const which = process.argv.slice(2).filter(a => /^(chromium|firefox)$/.test(a));
const results = [];
let current = '';
const check = (name, ok, info) => {
  results.push(ok);
  console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (info ? '  ' + info : ''));
};
const launch = name =>
  name === 'chromium'
    ? chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] })
    : firefox.launch({
        headless: !HEADED,
        firefoxUserPrefs: { 'webgl.force-enabled': true },
        ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}),
      });
async function until(fn, ms = 60000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) {
    v = await fn();
    if (v) return v;
    await sleep(250);
  }
  return v;
}

// ---- PNG in and out ------------------------------------------------------------------------------------------------
const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc = b => {
  let c = -1;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
function png(w, h, rgb) {
  const chunk = (t, d) => {
    const l = Buffer.alloc(4);
    l.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]),
      c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([l, td, c]);
  };
  const hd = Buffer.alloc(13);
  hd.writeUInt32BE(w, 0);
  hd.writeUInt32BE(h, 4);
  hd[8] = 8;
  hd[9] = 2;
  const raw = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', hd),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function unpng(buf) {
  // 8-bit RGB or RGBA, not interlaced: returns RGB
  let o = 8,
    w = 0,
    h = 0,
    ch = 3;
  const idat = [];
  while (o < buf.length) {
    const n = buf.readUInt32BE(o),
      t = buf.toString('ascii', o + 4, o + 8),
      d = buf.subarray(o + 8, o + 8 + n);
    o += 12 + n;
    if (t === 'IHDR') {
      w = d.readUInt32BE(0);
      h = d.readUInt32BE(4);
      ch = d[9] === 6 ? 4 : 3;
      if (d[8] !== 8 || d[12]) throw new Error('unsupported PNG');
    } else if (t === 'IDAT') idat.push(d);
    else if (t === 'IEND') break;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)),
    bpl = w * ch,
    px = Buffer.alloc(h * bpl),
    out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (bpl + 1)],
      s = raw.subarray(y * (bpl + 1) + 1, (y + 1) * (bpl + 1)),
      r = px.subarray(y * bpl, (y + 1) * bpl),
      p = y ? px.subarray((y - 1) * bpl, y * bpl) : null;
    for (let i = 0; i < bpl; i++) {
      const a = i >= ch ? r[i - ch] : 0,
        b = p ? p[i] : 0,
        c = p && i >= ch ? p[i - ch] : 0;
      let v = s[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const q = a + b - c,
          pa = Math.abs(q - a),
          pb = Math.abs(q - b),
          pc = Math.abs(q - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      r[i] = v & 255;
    }
  }
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = px[i * ch + c];
  return { w, h, px: out };
}

// ---- the burst -----------------------------------------------------------------------------------------------------
let seed = 11;
const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
let nseed = 5;
const nrnd = () => {
  let t = (nseed += 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}; // mulberry32: the noise is the same every run
const gauss = () => {
  let u = 0;
  while (!u) u = nrnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * nrnd());
};
const GW = 1400,
  GH = 1000,
  gt = new Float32Array(GW * GH * 3);
const shapes = Array.from({ length: 120 }, () => ({
  x: rnd() * GW,
  y: rnd() * GH,
  r: 8 + rnd() * 60,
  c: [rnd() * 200 + 25, rnd() * 200 + 25, rnd() * 200 + 25],
  sq: rnd() < 0.5,
}));
for (let y = 0; y < GH; y++)
  for (let x = 0; x < GW; x++) {
    let c = [70 + (90 * x) / GW, 90 + (50 * y) / GH, 150 - (50 * x) / GW];
    for (const s of shapes) {
      const dx = x - s.x,
        dy = y - s.y;
      if (s.sq ? Math.abs(dx) < s.r && Math.abs(dy) < s.r * 0.6 : dx * dx + dy * dy < s.r * s.r) c = s.c;
    }
    const t = 10 * Math.sin(x * 0.19) * Math.sin(y * 0.15),
      i = (y * GW + x) * 3;
    gt[i] = c[0] + t;
    gt[i + 1] = c[1] + t;
    gt[i + 2] = c[2] + t;
  }
const W = 1200,
  H = 800,
  cx = (W - 1) / 2,
  cy = (H - 1) / 2,
  GCX = (GW - 1) / 2,
  GCY = (GH - 1) / 2,
  SIG = 9;
const POSES = [
  [0, 0, 0, 1],
  [18, -12, 0.5, 1.003],
  [-25, 8, -0.4, 0.998],
  [10, 22, 0.7, 1],
  [-6, -26, -0.6, 1.002],
];
const MOVER = { k: 3, x: 500, y: 360, r: 60 }; // a yellow square in frame 4 only
function frame(pose, o) {
  const [ox, oy, deg, s] = pose,
    a = (deg * Math.PI) / 180,
    A = s * Math.cos(a),
    B = -s * Math.sin(a),
    C = s * Math.sin(a),
    D = s * Math.cos(a),
    px = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const X = x - cx,
        Y = y - cy,
        u = A * X + B * Y + GCX + ox,
        v = C * X + D * Y + GCY + oy,
        x0 = u | 0,
        y0 = v | 0,
        fx = u - x0,
        fy = v - y0,
        i = (y0 * GW + x0) * 3,
        j = i + GW * 3,
        q = (y * W + x) * 3;
      for (let c = 0; c < 3; c++) {
        let val = (gt[i + c] + (gt[i + 3 + c] - gt[i + c]) * fx) * (1 - fy) + (gt[j + c] + (gt[j + 3 + c] - gt[j + c]) * fx) * fy;
        if (o.mover && Math.abs(x - MOVER.x) < MOVER.r && Math.abs(y - MOVER.y) < MOVER.r) val = [250, 235, 50][c];
        px[q + c] = Math.max(0, Math.min(255, Math.round(val + (o.noise ? SIG * gauss() : 0))));
      }
    }
  return px;
}
const TMP = tmpDir('vignette-stack-'),
  PHOTOS = TMP + '/photos';
fs.mkdirSync(PHOTOS + '/burst', { recursive: true });
const FRAMES = POSES.map((p, k) => frame(p, { noise: true, mover: k === MOVER.k }));
FRAMES.forEach((px, k) => fs.writeFileSync(PHOTOS + '/burst/f' + (k + 1) + '.png', png(W, H, px)));
const TRUTH = frame(POSES[0], {}); // the scene as frame 1 sees it, without noise: frame 1 is the reference below
// RMS against the truth over the middle, away from the mover and the edges (where fewer frames overlap)
const nearMover = (x, y) => Math.abs(x - (MOVER.x + 10)) < MOVER.r + 40 && Math.abs(y - (MOVER.y + 22)) < MOVER.r + 40; // frame 4 sits about (10, 22) px off frame 1
function rms(px) {
  let s = 0,
    n = 0;
  for (let y = 80; y < H - 80; y += 2)
    for (let x = 80; x < W - 80; x += 2) {
      if (nearMover(x, y)) continue;
      for (let c = 0; c < 3; c++) {
        const i = (y * W + x) * 3 + c,
          d = px[i] - TRUTH[i];
        s += d * d;
        n++;
      }
    }
  return Math.sqrt(s / n);
}
function moverErr(px) {
  let s = 0,
    n = 0;
  for (let y = MOVER.y + 22 - 40; y < MOVER.y + 22 + 40; y++)
    for (let x = MOVER.x + 10 - 40; x < MOVER.x + 10 + 40; x++)
      for (let c = 0; c < 3; c++) {
        const i = (y * W + x) * 3 + c;
        s += Math.abs(px[i] - TRUTH[i]);
        n++;
      }
  return s / n;
}
const E1 = rms(FRAMES[0]);

async function run(name) {
  current = name;
  const EXPORTS = TMP + '/exports-' + name;
  fs.mkdirSync(EXPORTS);
  let srv = null;
  await relayPortFree(RELAY);
  const transport = new StdioClientTransport({
    command: APP + '/node_modules/.bin/webmcp-local-relay',
    args: ['--port', String(RELAY), '--widget-origin', `${ORIGIN},http://127.0.0.1:${PORT}`],
    stderr: 'pipe',
  });
  const client = new Client({ name: 'stack-e2e', version: '1.0.0' });
  let browser = null;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    await client.connect(transport);
    browser = await launch(name);
    const page = await (await browser.newContext()).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    await exposeHooks(page);
    await page.goto(ORIGIN + (RELAY !== 9333 ? '/?relay=' + RELAY : '/'), { waitUntil: 'load' });
    let names = [];
    for (let i = 0; i < 60; i++) {
      names = (await client.listTools()).tools.map(t => t.name);
      if (names.includes('stack_photos')) break;
      await sleep(500);
    }
    check('the relay lists stack_photos', names.includes('stack_photos'), names.join(','));
    const call = async (n, a) => {
      const r = await client.callTool({ name: n, arguments: a || {} }, undefined, { timeout: 300000 });
      return {
        r,
        t: (r.content || [])
          .filter(c => c.type === 'text')
          .map(c => c.text)
          .join(' '),
      };
    };
    const exported = async base => {
      const x = await call('export_photo', { name: base, format: 'png' });
      const j = JSON.parse(x.t);
      return unpng(fs.readFileSync(EXPORTS + '/' + path.basename(j.saved)));
    };

    // ---- by an agent, robust, lined up on frame 1 ----
    let t0 = Date.now(),
      x = await call('stack_photos', { paths: [1, 2, 3, 4, 5].map(k => 'burst/f' + k + '.png'), reference: 'burst/f1.png' });
    let j = x.r.isError ? null : JSON.parse(x.t);
    check(
      'stack_photos stacks the burst',
      j && j.used === 5 && j.opened && j.opened.name === 'f1 (stack of 5)',
      x.t.slice(0, 300) + '  ' + (Date.now() - t0) + ' ms',
    );
    // frame 2 sees the scene moved by (18, -12) px and turned 0.5°: lining it up on frame 1 takes the inverse
    if (j)
      check(
        'it reports the shift and rotation it found',
        Math.abs(j.frames[1].shift_px[0] + 18) < 0.5 && Math.abs(j.frames[1].shift_px[1] - 12) < 0.5 && Math.abs(j.frames[1].rotation_deg + 0.5) < 0.05,
        JSON.stringify(j.frames[1]),
      );
    let out = await exported('robust');
    check("the stack keeps the frames' size", out.w === W && out.h === H, out.w + ' x ' + out.h);
    let e = rms(out.px);
    check(
      'robust: closer to the truth than one frame by most of √5 (2.24x)',
      E1 / e > 1.8,
      'RMS error ' + E1.toFixed(2) + ' -> ' + e.toFixed(2) + ' (' + (E1 / e).toFixed(2) + 'x)',
    );
    check(
      'robust: no ghost of the subject that moved',
      moverErr(out.px) < 8,
      'mean error there ' + moverErr(out.px).toFixed(2) + ' (frame 4 alone: ' + moverErr(FRAMES[3]).toFixed(1) + ')',
    );
    x = await call('stack_photos', { paths: ['burst/f1.png', 'nope.png'] });
    check('stack_photos refuses a missing photo', x.r.isError && /no such photo/.test(x.t), x.t.slice(0, 120));
    x = await call('stack_photos', { paths: ['burst/f1.png'] });
    check('stack_photos needs two or more', x.r.isError, x.t.slice(0, 120));

    // ---- by hand, in the Library: median, lined up on the sharpest ----
    await page.evaluate(() => document.querySelector('#b-lib').click());
    const tiles = () => page.evaluate(() => [...document.querySelectorAll('.ltile')].map(t => t.getAttribute('aria-label')));
    await until(async () => (await tiles()).filter(n => /^f\d$/.test(n)).length === 5);
    await page.evaluate(() => document.querySelector('#lib-select').click());
    for (const n of ['f1', 'f2', 'f3', 'f4', 'f5'])
      await page.evaluate(n => [...document.querySelectorAll('.ltile')].find(t => t.getAttribute('aria-label') === n).click(), n);
    const can = await page.evaluate(() => {
      const b = document.querySelector('#lib-stack');
      return b && !b.disabled;
    });
    check('the Library offers Stack for the selection', can);
    await page.evaluate(() => document.querySelector('#lib-stack').click());
    await page.evaluate(() => [...document.querySelectorAll('#lib-stack-method .lchip')].find(c => c.dataset.m === 'median').click());
    const label = await page.evaluate(() => document.querySelector('#lib-stack-go').textContent);
    check('the dialog offers to stack 5 photos', label === 'Stack 5 photos', label);
    await page.evaluate(() => {
      document.querySelector('#toast').textContent = '';
    });
    t0 = Date.now();
    await page.evaluate(() => document.querySelector('#lib-stack-go').click());
    await until(() => page.evaluate(() => /Stacked|Could not/.test(document.querySelector('#toast').textContent)), 180000);
    const cur = await page.evaluate(() => {
      const c = window.__vignetteAgent.current();
      return c && / \(stack of 5\)$/.test(c.name) && c.name;
    });
    const toastT = await page.evaluate(() => document.querySelector('#toast').textContent);
    check('Stack opens the result as a new photo', !!cur, String(cur) + '  ' + (Date.now() - t0) + ' ms');
    check('and says what it did', /Stacked 5 photos: noise down/.test(toastT), toastT);
    out = await exported('median');
    // the median stack is lined up on the sharpest frame: with the seeded noise that is frame 1 (the scene's truth), so the comparison always runs
    check('median: lined up on the sharpest frame, frame 1', cur === 'f1 (stack of 5)', cur);
    e = rms(out.px);
    check('median: closer to the truth than one frame', E1 / e > 1.5, (E1 / e).toFixed(2) + 'x');
    check('median: no ghost', moverErr(out.px) < 8, moverErr(out.px).toFixed(2));
    const kept = await page.evaluate(
      () => [...document.querySelectorAll('.ltile')].map(t => t.getAttribute('aria-label')).filter(n => /stack of 5/.test(n)).length,
    );
    await page.evaluate(() => document.querySelector('#b-lib').click());
    const kept2 = await until(
      () => page.evaluate(() => [...document.querySelectorAll('.ltile')].map(t => t.getAttribute('aria-label')).filter(n => /stack of 5/.test(n)).length >= 2),
      5000,
    );
    check('both stacks are in the library', kept >= 2 || !!kept2);
    check('no page errors', !errs.length, errs.join(' | '));
  } finally {
    if (browser) await browser.close();
    await client.close().catch(() => {});
    if (srv) await srv.stop();
  }
}
try {
  for (const b of which.length ? which : ['chromium', 'firefox']) {
    try {
      await run(b);
    } catch (e) {
      check('suite ran', false, String((e && e.stack) || e));
    }
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
const bad = results.filter(r => !r).length;
console.log(bad ? bad + ' of ' + results.length + ' checks failed' : 'All ' + results.length + ' checks passed');
process.exit(bad ? 1 : 0);
