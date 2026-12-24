// Text and shape layers in the browser: an agent adds vector layers through the relay (add_text_layer, add_shape_layer)
// and changes them (update_layer); the exports are checked for placement, colour, blend modes and opacity, text is checked
// to be drawn sharp, and the Layers panel, undo and a reload are checked to carry the layers like any other edit.
// usage: node tests/vector-layers-e2e.mjs [chromium|firefox]   (PORT=… RELAY_PORT=… pick other ports; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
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

// ---- the photo: flat mid grey, so every layer pixel can be predicted ------------------------------------------------
const W = 600,
  H = 400,
  BG = 128;
const base = new Uint8Array(W * H * 3).fill(BG);
const TMP = tmpDir('vignette-vector-'),
  PHOTOS = TMP + '/photos';
fs.mkdirSync(PHOTOS);
fs.writeFileSync(PHOTOS + '/grey.png', png(W, H, base));
const at = (img, x, y) => [...img.px.subarray((y * img.w + x) * 3, (y * img.w + x) * 3 + 3)];
const off = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const G = [BG, BG, BG];
const lin = c => (c / 255) ** 2.2,
  enc = v => Math.round(255 * v ** (1 / 2.2));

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
  const client = new Client({ name: 'vector-layers-e2e', version: '1.0.0' });
  let browser = null;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    await client.connect(transport);
    browser = await launch(name);
    const page = await (await browser.newContext()).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    await exposeHooks(page);
    await page.goto(ORIGIN + '/?instant=1' + (RELAY !== 9333 ? '&relay=' + RELAY : ''), { waitUntil: 'load' });
    let names = [];
    for (let i = 0; i < 60; i++) {
      names = (await client.listTools()).tools.map(t => t.name);
      if (names.includes('add_text_layer')) break;
      await sleep(500);
    }
    check('the relay lists add_text_layer and add_shape_layer', names.includes('add_text_layer') && names.includes('add_shape_layer'), names.join(','));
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

    let x = await call('open_photo', { path: 'grey.png' });
    check('open_photo', !x.r.isError, x.t.slice(0, 120));

    // ---- a rectangle: placement and colour ----
    x = await call('add_shape_layer', { shape: 'rect', center: [0.5, 0.5], width: 0.5, height: 0.5, fill: '#ff0000' });
    let j = jp(x.t);
    check(
      'add_shape_layer adds a rectangle',
      j && j.applied && j.applied.index === 0 && j.applied.kind === 'shape' && j.applied.shape === 'rect' && Math.abs(j.applied.width - 0.5) < 1e-3,
      x.t.slice(0, 300),
    );
    let out = await exported();
    check(
      'the rectangle covers the middle half, in red',
      off(at(out, 300, 200), [255, 0, 0]) <= 2 && off(at(out, 160, 110), [255, 0, 0]) <= 2 && off(at(out, 140, 200), G) <= 2 && off(at(out, 300, 90), G) <= 2,
      JSON.stringify([at(out, 300, 200), at(out, 160, 110), at(out, 140, 200), at(out, 300, 90)]),
    );
    const edge = at(out, 150, 200); // the left edge sits on the pixel boundary at x = 150
    check('its edge is sharp', off(edge, [255, 0, 0]) <= 3 && off(at(out, 149, 200), G) <= 3, JSON.stringify([at(out, 149, 200), edge]));

    x = await call('update_layer', { index: 0, blend: 'multiply' });
    out = await exported();
    check('multiply: grey × red', off(at(out, 300, 200), [BG, 0, 0]) <= 3 && off(at(out, 100, 100), G) <= 2, JSON.stringify(at(out, 300, 200)));
    x = await call('update_layer', { index: 0, blend: 'normal', opacity: 50 });
    out = await exported();
    const half = [enc(0.5 * lin(BG) + 0.5), enc(0.5 * lin(BG)), enc(0.5 * lin(BG))];
    check('normal at 50% opacity mixes in linear light', off(at(out, 300, 200), half) <= 4, JSON.stringify([at(out, 300, 200), half]));

    // ---- an ellipse with a stroke, then turned ----
    x = await call('update_layer', { index: 0, opacity: 100, shape: 'ellipse', fill: 'none', stroke: '#0000ff', stroke_width: 0.05 });
    j = jp(x.t);
    check(
      'update_layer turns it into a stroked ellipse',
      j &&
        j.applied &&
        j.applied.shape === 'ellipse' &&
        j.applied.fill === 'none' &&
        j.applied.stroke === '#0000ff' &&
        Math.abs(j.applied.stroke_width - 0.05) < 1e-3,
      x.t.slice(0, 300),
    );
    out = await exported();
    // the ellipse's box is 300 x 200 px; its ring is 20 px wide just inside the box
    check(
      'the ring is blue, its middle and the corners of its box are the photo',
      off(at(out, 160, 200), [0, 0, 255]) <= 3 && off(at(out, 300, 110), [0, 0, 255]) <= 3 && off(at(out, 300, 200), G) <= 2 && off(at(out, 160, 110), G) <= 2,
      JSON.stringify([at(out, 160, 200), at(out, 300, 110), at(out, 300, 200), at(out, 160, 110)]),
    );

    // ---- a line ----
    x = await call('add_shape_layer', { shape: 'line', from: [0.1, 0.9], to: [0.9, 0.9], stroke: '#00ff00', stroke_width: 0.02 });
    j = jp(x.t);
    check(
      'add_shape_layer draws a line between two points',
      j && j.applied && j.applied.index === 1 && Math.abs(j.applied.from[0] - 0.1) < 1e-3 && Math.abs(j.applied.to[1] - 0.9) < 1e-3,
      x.t.slice(0, 300),
    );
    out = await exported();
    check(
      'the line is green and 8 px thick',
      off(at(out, 300, 360), [0, 255, 0]) <= 3 &&
        off(at(out, 300, 356), [0, 255, 0]) <= 3 &&
        off(at(out, 300, 350), G) <= 2 &&
        off(at(out, 300, 370), G) <= 2 &&
        off(at(out, 30, 360), G) <= 2,
      JSON.stringify([at(out, 300, 356), at(out, 300, 360), at(out, 300, 350), at(out, 300, 370), at(out, 30, 360)]),
    );
    x = await call('update_layer', { index: 1, from: [0.5, 0.05], to: [0.5, 0.95] });
    out = await exported();
    check(
      'moving its ends makes it vertical',
      off(at(out, 300, 30), [0, 255, 0]) <= 3 && off(at(out, 300, 370), [0, 255, 0]) <= 3 && off(at(out, 100, 360), G) <= 2,
      JSON.stringify([at(out, 300, 30), at(out, 300, 370), at(out, 100, 360)]),
    );

    // ---- text ----
    x = await call('add_text_layer', { text: 'IIII', font: 'sans', size: 40, color: '#ffffff', center: [0.5, 0.5] });
    j = jp(x.t);
    check(
      'add_text_layer adds text',
      j && j.applied && j.applied.index === 2 && j.applied.kind === 'text' && j.applied.text === 'IIII' && j.applied.size === 40,
      x.t.slice(0, 300),
    );
    out = await exported();
    // along the middle row, count white, grey and in-between pixels inside the text's span: sharp type has few in-between
    const row = y => {
      let wh = 0,
        mid = 0;
      for (let px = 100; px < 500; px++) {
        const v = at(out, px, y);
        if (v[0] > 245 && v[2] > 245) wh++;
        else if (!(off(v, G) <= 6 || off(v, [0, 0, 255]) <= 6 || off(v, [0, 255, 0]) <= 6)) mid++;
      }
      return { wh, mid };
    };
    const r0 = row(200);
    check('the text is drawn, white', r0.wh > 30, JSON.stringify(r0));
    check('and sharp: one or two in-between pixels per edge', r0.mid <= 8 * 2 + 6, JSON.stringify(r0));
    x = await call('update_layer', { index: 2, text: 'Hi', color: '#ffff00', font: 'serif', outline: '#000000', outline_width: 10 });
    j = jp(x.t);
    check(
      'update_layer edits the text, font, colour and outline',
      j &&
        j.applied &&
        j.applied.text === 'Hi' &&
        j.applied.name === 'Hi' &&
        j.applied.font === 'serif' &&
        j.applied.color === '#ffff00' &&
        j.applied.outline === '#000000',
      x.t.slice(0, 300),
    );
    out = await exported();
    let yel = 0,
      blk = 0;
    for (let py = 100; py < 300; py++)
      for (let px = 150; px < 450; px++) {
        const v = at(out, px, py);
        if (v[0] > 240 && v[1] > 240 && v[2] < 30) yel++;
        else if (v[0] < 20 && v[1] < 20 && v[2] < 20) blk++;
      }
    check('the new text is yellow with a black outline', yel > 200 && blk > 100, JSON.stringify({ yel, blk }));
    x = await call('update_layer', { index: 2, blend: 'difference' });
    out = await exported();
    const dif = at(out, 20, 20);
    check('blend modes apply to text too (difference leaves the grey where there is no text)', off(dif, G) <= 2, JSON.stringify(dif));
    x = await call('update_layer', { index: 2, blend: 'normal', text: 'bad', color: 'red' });
    check('a bad colour is refused', x.r.isError && /#rrggbb/.test(x.t), x.t.slice(0, 200));

    const ba = await page.evaluate(() => {
      const r = window.__vignetteAgent.beforeAfter();
      if (!r) return null;
      const c = ((r.h >> 1) * r.w + (r.w >> 2) + 4) * 4;
      return { b: [...r.before.slice(c, c + 3)], a: [...r.after.slice(c, c + 3)] };
    });
    check('Before shows the photo alone', ba && off(ba.b, G) <= 3 && off(ba.a, G) > 40, JSON.stringify(ba));

    // ---- the Layers panel ----
    await page.evaluate(() => document.querySelector('#rtabs [data-tab="layers"]').click());
    const rows = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('#layer-list .li')].map(l => l.className.replace(/\s+on\b/, '') + ':' + l.querySelector('.nm').textContent),
      );
    let rs = await rows();
    check(
      'the Layers tab lists text, line and ellipse over the photo',
      rs.length === 5 && /Develop/.test(rs[0]) && /text:Hi/.test(rs[1]) && /shape/.test(rs[2]) && /shape/.test(rs[3]) && /Background/.test(rs[4]),
      JSON.stringify(rs),
    );
    await page.evaluate(() => document.querySelectorAll('#layer-list .li[data-layer]')[0].click());
    const vis = await page.evaluate(() => ({
      text: !document.querySelector('#layer-text').closest('[hidden]'),
      val: document.querySelector('#layer-text').value,
    }));
    check('selecting the text layer shows its text to edit', vis.text && vis.val === 'Hi', JSON.stringify(vis));
    // while it is typed the view draws a smaller draft, and the full one when typing pauses; an export never uses the draft
    const typed = await page.evaluate(async () => {
      const A = window.__app,
        { E } = await import('/js/app/gl.js'),
        { renderExport } = await import('/js/app/export.js'),
        { invalidate } = await import('/js/app/render.js'),
        tx = document.querySelector('#layer-text'),
        real = E.sourceFrom,
        wait = ms => new Promise(r => setTimeout(r, ms)),
        pixels = async () => {
          const c = (await renderExport({ fmt: 'png', keepCanvas: true })).canvas;
          return c.getContext('2d').getImageData(0, 0, c.width, c.height).data.join();
        },
        put = v => {
          tx.value = v;
          tx.dispatchEvent(new Event('input', { bubbles: true }));
        };
      let drawn = [];
      await A.idle();
      E.sourceFrom = (b, w, h) => {
        drawn.push(h);
        return real(b, w, h);
      };
      try {
        for (const v of ['Hip', 'Hipp', 'Hippo']) {
          put(v);
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        }
        const during = drawn;
        drawn = [];
        await wait(700);
        const after = drawn;
        put('Hippos');
        const early = await pixels();
        await wait(700);
        const late = await pixels();
        // an export that fails half-way frees what it drew
        await A.idle();
        const made = [],
          freed = [],
          free = E.freeTex,
          pipe = E.pipe;
        E.sourceFrom = (b, w, h) => {
          const t = real(b, w, h);
          made.push(t.tex);
          return t;
        };
        E.freeTex = t => {
          freed.push(t);
          free(t);
        };
        E.pipe = () => {
          throw new Error('no pipe');
        };
        let threw = false;
        try {
          await renderExport({ fmt: 'png' });
        } catch (e) {
          threw = /no pipe/.test(e.message);
        } finally {
          E.freeTex = free;
          E.pipe = pipe;
        }
        put('Hi');
        await wait(700);
        // moved, not changed: nothing is drawn again
        await A.idle();
        drawn = [];
        E.sourceFrom = (b, w, h) => {
          drawn.push(h);
          return real(b, w, h);
        };
        const L = A.S.cur.P.layers[2],
          x0 = L.x;
        for (const x of [0.4, 0.45, x0]) {
          L.x = x;
          invalidate(0);
          await A.idle();
        }
        return {
          during,
          after,
          same: early === late,
          leak: { threw, made: made.length, left: made.filter(t => !freed.includes(t)).length },
          moved: drawn.length,
        };
      } finally {
        E.sourceFrom = real;
      }
    });
    check(
      'typing draws a smaller text at once and the full one when it pauses',
      typed.during.length >= 1 && typed.during[0] < Math.max(...typed.during, ...typed.after) * 0.8, // thumbnails and looks draw their own sizes too, and a slow machine may pause long enough to draw in full between two letters
      JSON.stringify([typed.during, typed.after]),
    );
    check('an export made while typing is the same as one made after', typed.same);
    check('an export that fails frees the layers it drew', typed.leak.threw && typed.leak.made >= 1 && typed.leak.left === 0, JSON.stringify(typed.leak));
    check('moving a text layer does not draw it again', typed.moved === 0, String(typed.moved));
    // typed, not fill(): over WebDriver BiDi a stock Firefox does not count fill() as an edit, so blur fires no change event
    await page.click('#layer-text');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Hello\nworld');
    await page.evaluate(() => document.querySelector('#layer-text').blur()); // as a click elsewhere: the change lands in History
    await page.evaluate(() => {
      const s = document.querySelector('#layer-font');
      s.value = 'mono';
      s.dispatchEvent(new Event('change'));
    });
    x = await call('get_photo_state');
    j = jp(x.t);
    check(
      'the panel edits text and typeface',
      j && j.layers[2].text === 'Hello\nworld' && j.layers[2].font === 'mono' && j.layers[2].name === 'Hello',
      JSON.stringify(j && j.layers[2]),
    );
    await page.keyboard.press('Control+z');
    x = await call('get_photo_state');
    j = jp(x.t);
    check('undo takes the typeface back', j && j.layers[2].font === 'serif' && j.layers[2].text === 'Hello\nworld', JSON.stringify(j && j.layers[2]));
    await page.evaluate(() => document.querySelectorAll('#layer-list .li[data-layer]')[2].click());
    const sv = await page.evaluate(() => ({
      shape: !document.querySelector('#layer-stroke').closest('[hidden]'),
      text: !document.querySelector('#layer-text').closest('[hidden]'),
    }));
    check('selecting a shape shows the shape controls', sv.shape && !sv.text, JSON.stringify(sv));
    await page.evaluate(() => document.querySelector('#layer-add-text').click());
    await page.evaluate(() => document.querySelector('#layer-add-shape').click());
    x = await call('get_photo_state');
    j = jp(x.t);
    check(
      'the panel adds text and shape layers',
      j && j.layers.length === 5 && j.layers[3].kind === 'text' && j.layers[4].kind === 'shape',
      JSON.stringify(j && j.layers.map(l => l.kind)),
    );
    const before = await exported();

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
      return c && c.name === 'grey';
    }, 30000);
    x = await call('get_photo_state');
    j = jp(x.t);
    check(
      'after a reload the photo has its five layers',
      j && j.layers && j.layers.length === 5 && j.layers[2].text === 'Hello\nworld',
      JSON.stringify(j && j.layers.map(l => [l.kind, l.name])),
    );
    out = await exported();
    let dd = 0;
    for (let py = 0; py < H; py += 3) for (let px = 0; px < W; px += 3) dd = Math.max(dd, off(at(out, px, py), at(before, px, py)));
    check('and renders as before', dd <= 3, 'worst ' + dd);
    for (let k = 0; k < 5; k++) await call('update_layer', { index: 0, remove: true });
    x = await call('get_photo_state');
    j = jp(x.t);
    check('remove deletes them', j && j.layers.length === 0, x.t.slice(0, 200));
    out = await exported();
    check('and the photo is as it was', off(at(out, 300, 200), G) <= 2 && off(at(out, 300, 360), G) <= 2);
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
