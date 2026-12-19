// Super-resolution in the browser: a synthetic handheld burst (eight shots a fraction of a pixel apart, with detail
// finer than one shot can hold and a subject in one shot only) in the photos folder. Checks that the WebGL2 merge gives
// the same picture as the JavaScript one; that stack_photos with scale 2 opens a photo twice the size whose full-size
// export is closer to the scene than one shot enlarged, with no ghost; and that the Library's Stack dialog offers 2×
// and makes it.
// usage: node tests/superres-e2e.mjs [chromium|firefox]   (PORT=… RELAY_PORT=… CHROME=/FIREFOX=/HEADED= as in agent-e2e)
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

// ---- the burst: the scene in frame 1's pixel coordinates; frame k sees it moved and turned a little ---------------
let seed = 23;
const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
const gauss = () => {
  let u = 0;
  while (!u) u = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
};
const W = 320,
  H = 224,
  cx = (W - 1) / 2,
  cy = (H - 1) / 2;
const shapes = Array.from({ length: 30 }, () => ({
  x: rnd() * W,
  y: rnd() * H,
  r: 4 + rnd() * 20,
  c: [rnd() * 180 + 40, rnd() * 180 + 40, rnd() * 180 + 40],
  sq: rnd() < 0.5,
}));
const PATCH = [
  { x: 30, y: 30, p: 1.6, a: 0.15 },
  { x: 130, y: 30, p: 1.7, a: 1.4 },
  { x: 230, y: 130, p: 1.55, a: 0.5 },
].map(q => Object.assign(q, { s: 56 }));
const MOVER = { k: 3, x: 90, y: 160, r: 14 };
function scene(X, Y, c, mover) {
  let v = [70 + (90 * X) / W, 90 + (50 * Y) / H, 150 - (60 * X) / W][c];
  for (const s of shapes) {
    const dx = X - s.x,
      dy = Y - s.y;
    if (s.sq ? Math.abs(dx) < s.r && Math.abs(dy) < s.r * 0.6 : dx * dx + dy * dy < s.r * s.r) v = s.c[c];
  }
  for (const q of PATCH)
    if (X >= q.x && X < q.x + q.s && Y >= q.y && Y < q.y + q.s) v = 128 + 90 * Math.sin((2 * Math.PI * (X * Math.cos(q.a) + Y * Math.sin(q.a))) / q.p);
  if (mover && Math.abs(X - MOVER.x) < MOVER.r && Math.abs(Y - MOVER.y) < MOVER.r) v = [250, 235, 40][c];
  return v;
}
const POSES = [[0, 0, 0]];
for (let k = 1; k < 8; k++) POSES.push([(rnd() - 0.5) * 6, (rnd() - 0.5) * 6, (rnd() - 0.5) * 0.6]);
function frame([ox, oy, deg], o) {
  // each pixel the scene averaged over its footprint (4 x 4 samples), with noise
  const a = (deg * Math.PI) / 180,
    ca = Math.cos(a),
    sa = Math.sin(a),
    px = new Uint8Array(W * H * 3),
    acc = [0, 0, 0];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      acc[0] = acc[1] = acc[2] = 0;
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++) {
          const X = x - 0.375 + 0.25 * i - cx,
            Y = y - 0.375 + 0.25 * j - cy,
            u = ca * X - sa * Y + cx + ox,
            v = sa * X + ca * Y + cy + oy;
          for (let c = 0; c < 3; c++) acc[c] += scene(u, v, c, o.mover);
        }
      for (let c = 0; c < 3; c++) px[(y * W + x) * 3 + c] = Math.max(0, Math.min(255, Math.round(acc[c] / 16 + 2.5 * gauss())));
    }
  return px;
}
const TMP = tmpDir('vignette-sr-'),
  PHOTOS = TMP + '/photos';
fs.mkdirSync(PHOTOS + '/burst', { recursive: true });
const FRAMES = POSES.map((p, k) => frame(p, { mover: k === MOVER.k }));
FRAMES.forEach((px, k) => fs.writeFileSync(PHOTOS + '/burst/s' + (k + 1) + '.png', png(W, H, px)));
const TRUTH = new Float32Array(4 * W * H * 3); // the scene at 2x: each output pixel averaged over its own footprint
for (let Y = 0; Y < 2 * H; Y++)
  for (let X = 0; X < 2 * W; X++) {
    const u = (X + 0.5) / 2 - 0.5,
      v = (Y + 0.5) / 2 - 0.5;
    for (let c = 0; c < 3; c++) {
      let a = 0;
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) a += scene(u + (i - 1) / 6, v + (j - 1) / 6, c);
      TRUTH[(Y * 2 * W + X) * 3 + c] = a / 9;
    }
  }
const nearMover = (u, v) => Math.abs(u - MOVER.x) < MOVER.r + 8 && Math.abs(v - MOVER.y) < MOVER.r + 8;
function rms(px) {
  let s = 0,
    n = 0;
  for (let Y = 30; Y < 2 * H - 30; Y++)
    for (let X = 30; X < 2 * W - 30; X++) {
      if (nearMover(X / 2, Y / 2)) continue;
      for (let c = 0; c < 3; c++) {
        const i = (Y * 2 * W + X) * 3 + c,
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
  for (let Y = 2 * (MOVER.y - MOVER.r + 4); Y < 2 * (MOVER.y + MOVER.r - 4); Y++)
    for (let X = 2 * (MOVER.x - MOVER.r + 4); X < 2 * (MOVER.x + MOVER.r - 4); X++)
      for (let c = 0; c < 3; c++) {
        const i = (Y * 2 * W + X) * 3 + c;
        s += Math.abs(px[i] - TRUTH[i]);
        n++;
      }
  return s / n;
}
function bicubic2(px) {
  const out = new Float32Array(4 * W * H * 3),
    cr = t => {
      t = Math.abs(t);
      return t < 1 ? 1.5 * t * t * t - 2.5 * t * t + 1 : t < 2 ? -0.5 * t * t * t + 2.5 * t * t - 4 * t + 2 : 0;
    };
  for (let Y = 0; Y < 2 * H; Y++)
    for (let X = 0; X < 2 * W; X++) {
      const u = (X + 0.5) / 2 - 0.5,
        v = (Y + 0.5) / 2 - 0.5,
        x0 = Math.floor(u),
        y0 = Math.floor(v);
      for (let c = 0; c < 3; c++) {
        let a = 0,
          ws = 0;
        for (let j = -1; j <= 2; j++)
          for (let i = -1; i <= 2; i++) {
            const wt = cr(u - x0 - i) * cr(v - y0 - j);
            a += wt * px[(Math.min(H - 1, Math.max(0, y0 + j)) * W + Math.min(W - 1, Math.max(0, x0 + i))) * 3 + c];
            ws += wt;
          }
        out[(Y * 2 * W + X) * 3 + c] = a / ws;
      }
    }
  return out;
}
const E1 = rms(bicubic2(FRAMES[0]));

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
  const client = new Client({ name: 'superres-e2e', version: '1.0.0' });
  let browser = null;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    await client.connect(transport);
    browser = await launch(name);
    const page = await (await browser.newContext()).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    page.on('response', r => {
      if (r.status() >= 400 && !/favicon/.test(r.url())) console.log('  HTTP ' + r.status() + ' ' + r.url());
    });
    await exposeHooks(page);
    await page.goto(ORIGIN + (RELAY !== 9333 ? '/?relay=' + RELAY : '/'), { waitUntil: 'load' });
    let names = [];
    for (let i = 0; i < 60; i++) {
      names = (await client.listTools()).tools.map(t => t.name);
      if (names.includes('stack_photos')) break;
      await sleep(500);
    }
    check('the relay lists stack_photos', names.includes('stack_photos'));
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

    // ---- the WebGL2 merge against the JavaScript one, on the page ----
    const cmp = await page.evaluate(async n => {
      const { VignetteStack } = await import(new URL('js/stack.js', document.baseURI).href);
      await import(new URL('js/superres.js', document.baseURI).href);
      const frames = [];
      for (let k = 1; k <= n; k++) {
        const b = await (await fetch('photos/burst/s' + k + '.png')).blob(),
          bmp = await createImageBitmap(b),
          c = document.createElement('canvas');
        c.width = bmp.width;
        c.height = bmp.height;
        const x = c.getContext('2d');
        x.drawImage(bmp, 0, 0);
        frames.push({ px: x.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height });
      }
      const go = async gpu => {
        const j = new VignetteStack.Job();
        for (const f of frames) j.add(f.px, f.w, f.h);
        const t = performance.now();
        const r = await j.superres({ scale: 2, ref: 0, gpu, keepPx: true });
        r.ms = performance.now() - t;
        return r;
      };
      const a = await go(true),
        b = await go(false);
      let max = 0,
        sum = 0;
      for (let i = 0; i < a.px.length; i++) {
        const d = Math.abs(a.px[i] - b.px[i]) / 257;
        sum += d;
        if (d > max) max = d;
      }
      return {
        backend: a.report.backend,
        gpuError: a.report.gpu_error,
        cpu: b.report.backend,
        max,
        mean: sum / a.px.length,
        msGPU: Math.round(a.ms),
        msJS: Math.round(b.ms),
        accGPU: a.report.timing_ms.accumulate,
        accJS: b.report.timing_ms.accumulate,
      };
    }, POSES.length);
    check('the merge runs in WebGL2', cmp.backend === 'webgl2', JSON.stringify(cmp));
    check(
      'WebGL2 and JavaScript give the same picture (within an 8-bit level on average, 6 at most)',
      cmp.mean < 0.05 && cmp.max < 6,
      'mean ' + cmp.mean.toFixed(4) + ', max ' + cmp.max.toFixed(2) + ' levels; accumulation ' + cmp.accGPU + ' ms vs ' + cmp.accJS + ' ms',
    );

    // ---- by an agent ----
    let t0 = Date.now(),
      x = await call('stack_photos', { paths: POSES.map((_, k) => 'burst/s' + (k + 1) + '.png'), reference: 'burst/s1.png', scale: 2 });
    const j = x.r.isError ? null : JSON.parse(x.t);
    check(
      'stack_photos with scale 2 opens a picture twice the size',
      j && j.scale === 2 && j.opened && j.opened.name === 's1 (2× from 8)' && j.size[0] === 2 * W && j.size[1] === 2 * H,
      x.t.slice(0, 260) + '  ' + (Date.now() - t0) + ' ms',
    );
    if (j)
      check(
        'it says how it merged and how much of each shot it kept',
        j.backend && j.frames.every(f => f.reference || f.kept > 0.5),
        'backend ' + j.backend + ', kept ' + j.frames.map(f => f.kept).join(' '),
      );
    const out = await exported('sr2');
    check('the export is full size', out.w === 2 * W && out.h === 2 * H, out.w + ' x ' + out.h);
    const e = rms(out.px);
    check('closer to the scene than one shot enlarged (bicubic)', e < 0.85 * E1, 'RMS error ' + e.toFixed(2) + ' vs ' + E1.toFixed(2));
    check('no ghost of the subject in one shot', moverErr(out.px) < 8, 'mean error there ' + moverErr(out.px).toFixed(2));
    x = await call('stack_photos', { paths: ['burst/s1.png', 'burst/s2.png'], scale: 3 });
    check('stack_photos refuses another scale', x.r.isError && /scale/.test(x.t), x.t.slice(0, 120));

    // ---- by hand, in the Library ----
    await page.evaluate(() => document.querySelector('#b-lib').click());
    await until(() => page.evaluate(() => [...document.querySelectorAll('.ltile')].filter(t => /^s\d$/.test(t.getAttribute('aria-label'))).length === 8));
    await page.evaluate(() => document.querySelector('#lib-select').click());
    for (let k = 1; k <= 8; k++)
      await page.evaluate(n => [...document.querySelectorAll('.ltile')].find(t => t.getAttribute('aria-label') === n).click(), 's' + k);
    await page.evaluate(() => document.querySelector('#lib-stack').click());
    await page.evaluate(() => [...document.querySelectorAll('#lib-stack-scale .lchip')].find(c => c.dataset.s === '1.5').click());
    const st = await page.evaluate(() => ({
      label: document.querySelector('#lib-stack-go').textContent,
      off: [...document.querySelectorAll('#lib-stack-method .lchip')].every(c => c.disabled),
    }));
    check('the dialog offers 1.5× and sets the merge aside', st.label === 'Make 1.5× from 8 photos' && st.off, JSON.stringify(st));
    await page.evaluate(() => {
      document.querySelector('#toast').textContent = '';
    });
    t0 = Date.now();
    await page.evaluate(() => document.querySelector('#lib-stack-go').click());
    await until(() => page.evaluate(() => /Super-resolution|Could not/.test(document.querySelector('#toast').textContent)), 240000);
    const toastT = await page.evaluate(() => document.querySelector('#toast').textContent),
      cur = await page.evaluate(() => window.__vignetteAgent.current());
    check(
      'it makes the 1.5× picture and says so',
      /Super-resolution 1\.5× from 8 photos: 480 × 336/.test(toastT) && cur && / \(1\.5× from 8\)$/.test(cur.name),
      toastT + '  ' + JSON.stringify(cur) + '  ' + (Date.now() - t0) + ' ms',
    );
    // ---- compared with its base shot, enlarged by bicubic, in the split view ----
    const bs = await page.evaluate(() => window.__app.S.cur.lib.base);
    check('the base shot is kept with it', bs && bs.w === 320 && bs.h === 224 && bs.scale === 1.5, JSON.stringify(bs));
    await page.evaluate(() => document.querySelector('.snap-base .snap-cmp').click());
    await until(
      () => page.evaluate(() => document.querySelector('#lab-b').textContent === 'Base photo, bicubic 1.5×' && !document.querySelector('#lab-b').hidden),
      20000,
    );
    await page.evaluate(() => window.__app.idle());
    const sp = await page.evaluate(() => {
      const f = window.__app.splitFrames();
      if (!f || f.lw !== f.w || f.lh !== f.h) return f && { w: f.w, h: f.h, lw: f.lw, lh: f.lh };
      // the two halves line up: the difference is least with no shift, and small (the merge adds detail, it does not move it)
      const rms = (dx, dy) => {
        let e = 0,
          n = 0;
        for (let y = 8; y < f.h - 8; y++)
          for (let x = 8; x < f.w - 8; x++) {
            const i = (y * f.w + x) * 4,
              j = ((y + dy) * f.w + x + dx) * 4;
            for (let c = 0; c < 3; c++) {
              const d = f.left[i + c] - f.right[j + c];
              e += d * d;
              n++;
            }
          }
        return Math.sqrt(e / n);
      };
      return { w: f.w, h: f.h, r0: rms(0, 0), rs: Math.min(rms(1, 0), rms(-1, 0), rms(0, 1), rms(0, -1)), labA: document.querySelector('#lab-a').textContent };
    });
    check(
      'Snapshots compares it with the base shot, lined up, in the split view',
      sp && sp.r0 > 0.3 && sp.r0 < 20 && sp.r0 < 0.8 * sp.rs && sp.labA === 'Super-resolution',
      JSON.stringify(sp),
    );
    if (process.env.SHOT) {
      await page.evaluate(() => document.querySelector('#b-one') && document.querySelector('#b-one').click());
      await page.evaluate(() => window.__app.idle());
      await page.screenshot({ path: process.env.SHOT.replace(/(\.png)?$/, '-' + name + '.png') });
    }
    await page.evaluate(() => document.querySelector('.snap-base .snap-cmp').click());
    const off = await page.evaluate(() => ({ split: window.__app.S.splitOn, base: !!window.__app.S.baseCmp }));
    check('the comparison ends and frees the base shot', !off.split, JSON.stringify(off));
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
