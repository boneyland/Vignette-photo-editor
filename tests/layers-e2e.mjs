// Image layers in the browser: an agent adds a picture as a layer over a photo through the relay (add_layer) and changes
// it (update_layer); the exports are checked against the blend maths (multiply, screen, opacity, placement, a mask),
// Before is checked to show the photo alone, and the Layers panel, undo, snapshots and the library are checked to carry
// the layer like any other edit.
// usage: node tests/layers-e2e.mjs [chromium|firefox]   (PORT=… RELAY_PORT=… pick other ports; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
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

// ---- the pictures: a light photo with a dark figure, and a colour ramp to lay over it -------------------------------
const W = 600,
  H = 400,
  LW = 300,
  LH = 200,
  BG = 200,
  FIG = 40;
const inFig = (x, y) => ((x - 300) / 70) ** 2 + ((y - 150) / 70) ** 2 < 1 || (Math.abs(x - 300) < 110 && y > 220); // a head and shoulders
const base = new Uint8Array(W * H * 3);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) base.fill(inFig(x, y) ? FIG : BG, (y * W + x) * 3, (y * W + x) * 3 + 3);
const ramp = (u, v) => [Math.round(40 + 200 * u), Math.round(60 + 150 * v), Math.round(230 - 180 * u)]; // u, v in 0..1 across the layer
const lay = new Uint8Array(LW * LH * 3);
for (let y = 0; y < LH; y++) for (let x = 0; x < LW; x++) lay.set(ramp((x + 0.5) / LW, (y + 0.5) / LH), (y * LW + x) * 3);
const TMP = tmpDir('vignette-layers-'),
  PHOTOS = TMP + '/photos';
fs.mkdirSync(PHOTOS);
fs.writeFileSync(PHOTOS + '/portrait.png', png(W, H, base));
fs.writeFileSync(PHOTOS + '/forest.png', png(LW, LH, lay));
const at = (img, x, y) => [...img.px.subarray((y * img.w + x) * 3, (y * img.w + x) * 3 + 3)];
const off = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const mul = (b, l) => l.map(c => Math.round((b * c) / 255)),
  scr = (b, l) => l.map(c => Math.round(255 - ((255 - b) * (255 - c)) / 255));
const POINTS = [
  [60, 50],
  [540, 60],
  [300, 150],
  [450, 330],
  [150, 300],
]; // background and figure, across the ramp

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
  const client = new Client({ name: 'layers-e2e', version: '1.0.0' });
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
      if (names.includes('add_layer')) break;
      await sleep(500);
    }
    check('the relay lists add_layer and update_layer', names.includes('add_layer') && names.includes('update_layer'), names.join(','));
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
    const jp = t => {
      try {
        return JSON.parse(t);
      } catch (e) {
        return null;
      }
    };
    let nExp = 0;
    const exported = async () => {
      const x = await call('export_photo', { name: 'e' + ++nExp, format: 'png' });
      const j = jp(x.t);
      if (!j) throw new Error('export failed: ' + x.t);
      return unpng(fs.readFileSync(EXPORTS + '/' + path.basename(j.saved)));
    };
    const worst = (img, f) => Math.max(...POINTS.map(([x, y]) => off(at(img, x, y), f(x, y))));
    const lay0 = (x, y) => ramp(x / W, y / H); // the layer as it covers the photo (same 3:2 shape)

    let x = await call('open_photo', { path: 'portrait.png' });
    check('open_photo', !x.r.isError, x.t.slice(0, 120));
    const plain = await exported();
    check('the photo exports as it is', worst(plain, (px, py) => [base[(py * W + px) * 3], base[(py * W + px) * 3], base[(py * W + px) * 3]]) <= 2);

    x = await call('add_layer', { path: 'nope.png' });
    check('add_layer refuses a missing photo', x.r.isError && /no such photo/.test(x.t), x.t.slice(0, 120));
    x = await call('add_layer', { path: 'forest.png', blend: 'multiply' });
    let j = jp(x.t);
    check('add_layer adds a multiply layer', j && j.layer && j.layer.index === 0 && j.layer.blend === 'multiply', x.t.slice(0, 300));
    let out = await exported();
    check(
      'multiply: photo × layer',
      worst(out, (px, py) => mul(inFig(px, py) ? FIG : BG, lay0(px, py))) <= 4,
      'worst ' + worst(out, (px, py) => mul(inFig(px, py) ? FIG : BG, lay0(px, py))),
    );
    const ba = await page.evaluate(() => {
      const r = window.__vignetteAgent.beforeAfter();
      if (!r) return null;
      let d = 0;
      for (let i = 0; i < r.before.length; i += 4) d = Math.max(d, Math.abs(r.before[i] - r.after[i]));
      const c = ((r.h >> 1) * r.w + (r.w >> 3)) * 4;
      return { d, b: r.before[c] };
    });
    check('Before shows the photo alone', ba && ba.d > 40 && Math.abs(ba.b - BG) <= 3, JSON.stringify(ba));

    x = await call('update_layer', { index: 0, blend: 'screen' });
    out = await exported();
    check(
      'screen: 1 − (1 − photo)(1 − layer)',
      worst(out, (px, py) => scr(inFig(px, py) ? FIG : BG, lay0(px, py))) <= 4,
      'worst ' + worst(out, (px, py) => scr(inFig(px, py) ? FIG : BG, lay0(px, py))),
    );

    x = await call('update_layer', { index: 0, blend: 'normal', opacity: 50 });
    out = await exported();
    const halfS = (px, py) => {
      const b = inFig(px, py) ? FIG : BG;
      return lay0(px, py).map(c => Math.round(255 * (0.5 * (b / 255) ** 2.2 + 0.5 * (c / 255) ** 2.2) ** (1 / 2.2)));
    };
    const mixG = (px, py) => {
      const b = inFig(px, py) ? FIG : BG;
      return lay0(px, py).map(c => (b + c) / 2);
    };
    // opacity mixes in linear light (as the composite does), not on encoded values
    check('normal at 50% opacity', worst(out, halfS) <= 5, 'worst ' + worst(out, halfS) + ' (vs an encoded mix ' + worst(out, mixG) + ')');

    x = await call('update_layer', { index: 0, opacity: 100, scale: 0.5, center: [0.5, 0.5] });
    out = await exported();
    const inner = (px, py) => Math.abs(px - 300) < 150 && Math.abs(py - 200) < 100;
    const placed = (px, py) =>
      inner(px, py) ? ramp((px - 150) / 300, (py - 100) / 200) : [inFig(px, py) ? FIG : BG, inFig(px, py) ? FIG : BG, inFig(px, py) ? FIG : BG];
    check(
      'scale 0.5, centred: the layer covers the middle only',
      worst(out, placed) <= 4 && off(at(out, 300, 150), ramp(0.5, 0.25)) <= 4,
      'worst ' + worst(out, placed),
    );
    const flips = [];
    for (const [flip, flip_vertical] of [
      [false, true],
      [true, true],
      [true, false],
    ]) {
      j = jp((await call('update_layer', { index: 0, flip, flip_vertical })).t);
      out = await exported();
      flips.push([
        j.applied.flip === flip && j.applied.flip_vertical === flip_vertical,
        // layer pixels only, off the edge: at its rim a turned-over texel mixes with the photo
        worst(out, (px, py) => {
          if (Math.abs(px - 300) > 145 || Math.abs(py - 200) > 95) return at(out, px, py);
          const u = (px - 150) / 300,
            v = (py - 100) / 200;
          return ramp(flip ? 1 - u : u, flip_vertical ? 1 - v : v);
        }),
      ]);
    }
    check(
      'a layer flips top to bottom, left to right, or both',
      flips.every(f => f[0] && f[1] <= 5),
      JSON.stringify(flips),
    );
    await call('update_layer', { index: 0, flip: false, flip_vertical: false });

    x = await call('update_layer', { index: 0, scale: 1, mask: 'linear' });
    j = jp(x.t);
    check('update_layer gives the layer a mask', j && j.applied && j.applied.mask && j.applied.mask.type === 'linear', x.t.slice(0, 300));
    out = await exported();
    const top = at(out, 60, 20),
      bot = at(out, 60, 390);
    check(
      'a linear mask shows the layer at the top and the photo at the bottom',
      off(top, ramp(0.1, 0.05)) <= 12 && off(bot, [BG, BG, BG]) <= 6,
      JSON.stringify([top, bot]),
    );
    x = await call('get_photo_state');
    j = jp(x.t);
    check('get_photo_state lists the layer and its mask', j && j.layers && j.layers.length === 1 && j.masks.some(m => m.shapes_layer === 0), x.t.slice(0, 400));
    x = await call('update_layer', { index: 0, mask_invert: true });
    out = await exported();
    check(
      'inverting the mask swaps them',
      off(at(out, 60, 20), [BG, BG, BG]) <= 12 && off(at(out, 60, 390), ramp(0.1, 0.975)) <= 12,
      JSON.stringify([at(out, 60, 20), at(out, 60, 390)]),
    );
    x = await call('update_layer', { index: 0, mask: 'none', visible: false });
    out = await exported();
    check(
      'a hidden layer leaves the photo as it was',
      worst(out, (px, py) => [inFig(px, py) ? FIG : BG, inFig(px, py) ? FIG : BG, inFig(px, py) ? FIG : BG]) <= 3,
    );

    // ---- the Layers panel ----
    await page.evaluate(() => document.querySelector('#rtabs [data-tab="layers"]').click());
    const panel = () =>
      page.evaluate(() => ({
        rows: [...document.querySelectorAll('#layer-list .li')].map(l => l.className + ':' + l.textContent),
        tool: document.querySelector('#app') ? document.querySelector('#app').dataset.tool : null,
        blend: document.querySelector('#layer-blend') && document.querySelector('#layer-blend').value,
      }));
    let pn = await panel();
    check(
      'the Layers tab lists the layer over the photo and picks the layer tool',
      pn.rows.length === 3 && /Develop/.test(pn.rows[0]) && /forest/.test(pn.rows[1]) && /Background/.test(pn.rows[2]) && pn.blend === 'normal',
      JSON.stringify(pn),
    );
    await page.evaluate(() => document.querySelector('#layer-list .li.img [aria-label="Show layer"]').click());
    await page.evaluate(() => {
      const s = document.querySelector('#layer-blend');
      s.value = 'difference';
      s.dispatchEvent(new Event('change'));
    });
    x = await call('get_photo_state');
    j = jp(x.t);
    check('the panel shows the layer and sets its blend', j && j.layers[0].visible && j.layers[0].blend === 'difference', JSON.stringify(j && j.layers));
    await page.keyboard.press('Control+z');
    x = await call('get_photo_state');
    j = jp(x.t);
    check('undo takes the blend back', j && j.layers[0].blend === 'normal', JSON.stringify(j && j.layers[0]));

    // ---- double exposure preset: subject mask, screen ----
    x = await call('update_layer', { index: 0, preset: 'double' });
    j = jp(x.t);
    check(
      'the double exposure preset sets screen and a subject mask (or says why not)',
      j && j.applied && j.applied.blend === 'screen' && (j.applied.mask ? j.applied.mask.type === 'subject' : /subject/.test(j.note || '')),
      x.t.slice(0, 300),
    );
    if (j && j.applied && j.applied.mask) {
      out = await exported();
      const fig = at(out, 300, 300),
        bg = at(out, 40, 40);
      check('double exposure: the layer fills the figure, the background stays', off(bg, [BG, BG, BG]) <= 12 && fig[0] - FIG > 30, JSON.stringify({ fig, bg }));
    }
    // ---- a second layer from the panel's file picker, ordering ----
    x = await call('add_layer', { path: 'forest.png', preset: 'texture' });
    j = jp(x.t);
    check('a second layer goes on top', j && j.layer && j.layer.index === 1 && j.layer.blend === 'overlay', x.t.slice(0, 200));
    x = await call('update_layer', { index: 1, order: 'bottom' });
    j = jp(x.t);
    check('update_layer reorders', j && j.applied && j.applied.index === 0 && j.applied.blend === 'overlay', x.t.slice(0, 200));
    // a brush mask painted on the top layer (the double exposure, which has the subject mask: replace it)
    await page.evaluate(() => {
      const r = document.querySelector('#layer-list .li.img');
      r.click();
      const s = document.querySelector('#layer-mask');
      s.value = 'brush';
      s.dispatchEvent(new Event('change'));
    });
    const vr = await page.evaluate(() => {
      const r = document.querySelector('#view').getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    });
    await page.mouse.move(vr[0] - 60, vr[1]);
    await page.mouse.down();
    await page.mouse.move(vr[0] + 60, vr[1], { steps: 12 });
    await page.mouse.up();
    await page.evaluate(() => window.__app.setTool && window.__app.setTool('layer'));
    const painted = () =>
      page.evaluate(() => {
        const m = window.__app.P.masks.find(m => m.type === 'brush' && m.layer != null);
        if (!m) return -1;
        let s = 0;
        for (const v of m.raster) s += v;
        return s;
      });
    const sum0 = await painted();
    check('a brush layer mask can be painted from the Layers tab', sum0 > 0, 'raster sum ' + sum0);
    const before = await exported();
    const histOf = () => page.evaluate(() => ({ labels: window.__app.S.cur.hist.map(h => h.label), hi: window.__app.S.cur.hi }));
    const h0 = await histOf();
    const kept = await page.evaluate(() => window.__app.histStored());
    const R = await page.evaluate(() => window.__app.MASK_RES * window.__app.MASK_RES);
    check(
      'the history is stored small: each mask once, deflated',
      kept && kept.ras.length >= 1 && kept.ras.length < h0.labels.length && kept.ras.every(b => b < R / 4) && kept.steps < 64 * 1024,
      JSON.stringify(kept) + ' for ' + h0.labels.length + ' steps',
    );

    // ---- kept: the library reopens the photo with its layers ----
    await page.waitForTimeout(1500);
    await page.reload({ waitUntil: 'load' });
    for (let i = 0; i < 60; i++) {
      names = (await client.listTools()).tools.map(t => t.name);
      if (names.includes('update_layer')) break;
      await sleep(500);
    }
    await until(async () => {
      const c = await page.evaluate(() => window.__vignetteAgent && window.__vignetteAgent.current());
      return c && c.name === 'portrait';
    }, 30000);
    x = await call('get_photo_state');
    j = jp(x.t);
    check('after a reload the photo has both layers', j && j.layers && j.layers.length === 2, x.t.slice(0, 300));
    const sum1 = await painted();
    check('the painted brush mask survives the reload', sum1 === sum0, sum0 + ' -> ' + sum1);
    out = await exported();
    const dd = Math.max(...POINTS.map(([px, py]) => off(at(out, px, py), at(before, px, py))));
    check('and renders as before', dd <= 3, 'worst ' + dd);
    // ---- kept: the history comes back, and undo takes the brush stroke back ----
    const h1 = await histOf();
    check('after a reload the history has every step', JSON.stringify(h1) === JSON.stringify(h0), JSON.stringify({ h0, h1 }));
    const bi = h1.labels.findLastIndex(l => /^Brush/.test(l));
    check('the brush stroke is a step', bi > 0, JSON.stringify(h1.labels));
    if (bi > 0) {
      await page.evaluate(
        n => {
          for (let i = 0; i < n; i++) window.__app.undo();
        },
        h1.hi - bi + 1,
      );
      const sumU = await painted();
      check('undo after a reload takes the stroke back', sumU !== sum0, sum0 + ' -> ' + sumU);
      await page.evaluate(
        n => {
          for (let i = 0; i < n; i++) window.__app.redo();
        },
        h1.hi - bi + 1,
      );
      check('and redo puts it back', (await painted()) === sum0);
    }
    x = await call('get_photo_state');
    const was = jp(x.t);
    x = await call('update_layer', { index: 1, duplicate: true, opacity: 40, name: 'Second' });
    const dup = jp(x.t);
    x = await call('get_photo_state');
    j = jp(x.t);
    check(
      'update_layer duplicates a layer with its mask, and changes only the copy',
      dup &&
        dup.applied &&
        dup.applied.index === 2 &&
        dup.applied.name === 'Second' &&
        dup.applied.opacity === 40 &&
        j.layers.length === 3 &&
        JSON.stringify(j.layers.slice(0, 2)) === JSON.stringify(was.layers) &&
        j.masks.length === was.masks.length + was.masks.filter(m => m.shapes_layer === 1).length &&
        j.masks.some(m => m.shapes_layer === 2),
      JSON.stringify(dup),
    );
    for (let n = 0; n < 3; n++) x = await call('update_layer', { index: 0, remove: true });
    x = await call('get_photo_state');
    j = jp(x.t);
    check('remove deletes layers and their masks', j && j.layers.length === 0 && !j.masks.some(m => m.shapes_layer != null), x.t.slice(0, 300));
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
