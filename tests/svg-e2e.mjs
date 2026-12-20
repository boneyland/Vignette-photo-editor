// SVG: opened from the file picker at the size asked for (and not at all when that dialog is closed), transparent where it is
// (grey checks in the view, alpha in PNG exports, white in JPEG), at its default size
// otherwise (from width/height in any unit, or the viewBox), known by its bytes, listed by the Library's photos folder,
// and added as a layer that keeps its transparency and is drawn again at the export's size, so its edges stay sharp.
// usage: node tests/svg-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
import { startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const PORT = +process.env.PORT || 8080,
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
async function until(fn, ms = 20000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) {
    v = await fn();
    if (v) return v;
    await sleep(200);
  }
  return v;
}

// a red bar across the middle on a transparent ground, 200 x 100
const LOGO =
  '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect x="50" y="25" width="100" height="50" fill="#f00"/></svg>';
const SVGS = {
  'viewbox.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="10" height="10" fill="#00f"/></svg>',
  'mm.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="3000mm" height="1500mm" viewBox="0 0 2 1"><rect width="2" height="1" fill="#0f0"/></svg>',
  'grey.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="#808080"/></svg>',
  // black left of x = 10.37 of 20, transparent to the right of it
  'edge.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="10.37" height="10" fill="#000"/></svg>',
};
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
const pick = (name, text) => ({ name, mimeType: 'image/svg+xml', buffer: Buffer.from(text) });

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-svg-'),
    EXPORTS = tmpDir('vignette-svg-exports-');
  fs.writeFileSync(PHOTOS + '/folder-logo.svg', LOGO);
  let srv;
  let browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext()).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    await exposeHooks(page);
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await page.evaluate(SVGS => {
      window.__t = {
        file: (n, type) => new File([SVGS[n]], n, { type: type == null ? 'image/svg+xml' : type }),
        async opened(stem) {
          const a = window.__app;
          for (let i = 0; i < 150; i++) {
            const c = a.S.cur;
            if (c && c.name === stem && c.src) {
              await a.idle();
              return true;
            }
            await new Promise(r => setTimeout(r, 200));
          }
          return false;
        },
        cur() {
          const c = window.__app.S.cur;
          return c && { name: c.name, origW: c.origW, origH: c.origH, w: c.w, h: c.h };
        },
        rgb(x, y) {
          const a = window.__app,
            I = a.S.cur,
            w = 120,
            h = Math.round((120 * I.h) / I.w),
            s = a.readSource(I, w, h),
            i = (Math.round(y * (h - 1)) * w + Math.round(x * (w - 1))) * 4;
          return [s[i], s[i + 1], s[i + 2]];
        },
        svgMax() {
          const E = window.__app.E;
          return Math.min(E.maxTex || 4096, 8192);
        },
      };
    }, SVGS);
    const max = await page.evaluate(() => window.__t.svgMax());

    // the file picker asks the size
    await page.setInputFiles('#file', pick('logo.svg', LOGO));
    let ok = await until(() => page.evaluate(() => !!document.querySelector('#svg-long')));
    const def = ok && (await page.evaluate(() => +document.querySelector('#svg-long').value));
    check('the file picker asks the size to open an SVG at, 4000 px by default', ok && def === 4000, 'default ' + def);
    await page.fill('#svg-long', '1200');
    await page.click('#svg-go');
    let r = await page.evaluate(async () => (await window.__t.opened('logo')) && window.__t.cur());
    check('it opens at the size chosen', r && r.origW === 1200 && r.origH === 600 && r.w === 1200, JSON.stringify(r));
    r = await page.evaluate(async () => {
      const a = window.__app,
        I = a.S.cur,
        px = (e, x, y) => {
          const c = e.canvas,
            d = c.getContext('2d').getImageData(Math.round(x * (c.width - 1)), Math.round(y * (c.height - 1)), 1, 1).data;
          return [...d];
        };
      const png = await a.renderExport({ fmt: 'png', keepCanvas: true }),
        jpg = await a.renderExport({ fmt: 'jpg', keepCanvas: true });
      // the view: grey checks where it is transparent
      await a.idle();
      return { alpha: !!I.alphaTex, pngMid: px(png, 0.5, 0.5), pngCorner: px(png, 0.05, 0.05), jpgCorner: px(jpg, 0.05, 0.05), jpgMid: px(jpg, 0.5, 0.5) };
    });
    check(
      'it keeps its transparency: PNG exports keep the alpha, JPEG puts it on white',
      r.alpha &&
        r.pngMid[0] > 230 &&
        r.pngMid[1] < 25 &&
        r.pngMid[3] === 255 &&
        r.pngCorner[3] === 0 &&
        r.jpgCorner.slice(0, 3).every(v => v > 240) &&
        r.jpgMid[0] > 230 &&
        r.jpgMid[1] < 25,
      JSON.stringify(r),
    );
    await page.evaluate(() => window.__app.idle());
    const rect = await page.evaluate(() => {
      const v = document.querySelector('#view').getBoundingClientRect(),
        r = window.__app.viewRect();
      return { x: v.left + r[0], y: v.top + r[1], w: r[2], h: r[3] };
    });
    const sh = unpng(await page.screenshot()),
      at = (u, v) => {
        const x = Math.round(rect.x + u * rect.w),
          y = Math.round(rect.y + v * rect.h),
          i = (y * sh.w + x) * 3;
        return [...sh.px.subarray(i, i + 3)];
      };
    const grid = [];
    for (let k = 0; k < 24; k++) grid.push(at(0.01 + 0.002 * k * 2, 0.08)); // along a row in the transparent corner
    r = {
      mid: at(0.5, 0.5),
      lo: Math.min(...grid.map(p => p[0])),
      hi: Math.max(...grid.map(p => p[0])),
      grey: grid.every(p => Math.abs(p[0] - p[1]) < 6 && Math.abs(p[1] - p[2]) < 6),
      rect,
    };
    check('the view shows the transparent part as grey checks', r.mid[0] > 200 && r.mid[1] < 60 && r.grey && r.lo > 120 && r.hi - r.lo > 20, JSON.stringify(r));
    // thumbnails and Look previews show grey checks there too
    r =
      (await until(
        () =>
          page.evaluate(() => {
            const greyAt = (cv, u, v) => {
              if (!cv || !cv.width) return null;
              const d = cv.getContext('2d').getImageData(Math.round(u * (cv.width - 1)), Math.round(v * (cv.height - 1)), 1, 1).data;
              return [d[0], d[1], d[2]];
            };
            const row = cv => {
              const out = [];
              for (let k = 0; k < 20; k++) out.push(greyAt(cv, 0.01 + k * 0.01, 0.1));
              return out;
            };
            const ok = ps =>
              ps.every(p => p && Math.abs(p[0] - p[1]) < 8 && Math.abs(p[1] - p[2]) < 8 && p[0] > 120) &&
              Math.max(...ps.map(p => p[0])) - Math.min(...ps.map(p => p[0])) > 20;
            const strip = window.__app.S.cur.thumb,
              look = document.querySelector('button.look[data-look] canvas');
            const res = { strip: ok(row(strip)), look: ok(row(look)), stripMid: greyAt(strip, 0.5, 0.5), lookRow: row(look).slice(0, 4) };
            return res.strip && res.look ? res : null;
          }),
        30000,
      )) || (await page.evaluate(() => 'timed out'));
    check(
      'the filmstrip thumbnail and the Look previews show grey checks where it is transparent',
      r && r.strip && r.look && r.stripMid[0] > 200 && r.stripMid[1] < 60,
      JSON.stringify(r),
    );

    // a transparent PNG keeps its alpha too
    r = await page.evaluate(async () => {
      const c = new OffscreenCanvas(200, 100),
        x = c.getContext('2d');
      x.fillStyle = '#00f';
      x.fillRect(0, 0, 100, 100);
      const a = window.__app;
      await a.openFiles([new File([await c.convertToBlob({ type: 'image/png' })], 'half.png', { type: 'image/png' })]);
      if (!(await window.__t.opened('half'))) return null;
      const e = await a.renderExport({ fmt: 'png', keepCanvas: true }),
        d = e.canvas.getContext('2d'),
        L = [...d.getImageData(50, 50, 1, 1).data],
        R = [...d.getImageData(150, 50, 1, 1).data];
      return { L, R };
    });
    check('a transparent PNG keeps its alpha as well', r && r.L[2] > 240 && r.L[3] === 255 && r.R[3] === 0, JSON.stringify(r));
    // a transparent PNG added as an image layer keeps its transparency: the photo shows through, not black
    r = await page.evaluate(async () => {
      const a = window.__app;
      await a.openFiles([window.__t.file('grey.svg')]);
      if (!(await window.__t.opened('grey'))) return null;
      const c = new OffscreenCanvas(200, 100),
        x = c.getContext('2d');
      x.fillStyle = '#f00';
      x.fillRect(0, 0, 100, 100);
      const lay = await window.__vignetteAgent.addLayer(new File([await c.convertToBlob({ type: 'image/png' })], 'mark.png', { type: 'image/png' }));
      await a.idle();
      const e = await a.renderExport({ fmt: 'png', size: { mode: 'long', long: 400 }, keepCanvas: true }),
        d = e.canvas.getContext('2d'),
        px = (u, v) => [...d.getImageData(Math.round(u * (e.canvas.width - 1)), Math.round(v * (e.canvas.height - 1)), 1, 1).data];
      return { layer: !!lay, solid: px(0.25, 0.5), clear: px(0.75, 0.5) };
    });
    check(
      'a transparent PNG layer shows the photo under its transparent part, not black',
      r && r.layer && r.solid[0] > 200 && r.solid[1] < 60 && Math.abs(r.clear[0] - 128) < 12 && Math.abs(r.clear[2] - 128) < 12,
      JSON.stringify(r),
    );
    await page.evaluate(() => window.__app.selectImage(window.__app.S.imgs.findIndex(i => i.name === 'logo')));

    // a transparent raster larger than the working size remembers its real size, and exports at it with its alpha
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = new OffscreenCanvas(5000, 2500),
        x = c.getContext('2d');
      x.fillStyle = '#00f';
      x.fillRect(0, 0, 2500, 2500);
      const blob = await c.convertToBlob({ type: 'image/png' });
      c.width = c.height = 0;
      await a.openFiles([new File([blob], 'huge.png', { type: 'image/png' })]);
      if (!(await window.__t.opened('huge'))) return null;
      const cur = window.__t.cur(),
        e = await a.renderExport({ fmt: 'png', keepCanvas: true }),
        d = e.canvas.getContext('2d'),
        L = [...d.getImageData(1250, 1250, 1, 1).data],
        R = [...d.getImageData(3750, 1250, 1, 1).data];
      const out = { cur, w: e.canvas.width, h: e.canvas.height, L, R };
      e.canvas.width = e.canvas.height = 0;
      return out;
    });
    check(
      'a transparent PNG larger than the working size records its real size and exports at it',
      r && r.cur.origW === 5000 && r.cur.origH === 2500 && r.w === 5000 && r.h === 2500,
      JSON.stringify(r),
    );
    check('… with its alpha kept at that size', r && r.L[2] > 240 && r.L[3] === 255 && r.R[3] === 0, JSON.stringify(r && { L: r.L, R: r.R }));
    await page.evaluate(() => window.__app.selectImage(window.__app.S.imgs.findIndex(i => i.name === 'logo')));

    // closing the dialog opens nothing
    await page.setInputFiles('#file', pick('other.svg', LOGO));
    await until(() => page.evaluate(() => !!document.querySelector('#svg-long')));
    await page.keyboard.press('Escape');
    if (await page.evaluate(() => !!document.querySelector('#svg-long'))) await page.evaluate(() => document.querySelector('.dlg h2 button').click());
    await sleep(800);
    r = await page.evaluate(() => ({ cur: window.__t.cur().name, n: window.__app.S.imgs.filter(i => i.name === 'other').length }));
    check('closing the size dialog opens nothing', r.cur === 'logo' && r.n === 0, JSON.stringify(r));

    // default sizes, without the dialog
    for (const [f, want] of [
      ['viewbox.svg', [4000, 2000]],
      ['mm.svg', [max, max / 2]],
    ]) {
      r = await page.evaluate(async f => {
        await window.__app.openFiles([window.__t.file(f)]);
        return (await window.__t.opened(f.replace('.svg', ''))) && window.__t.cur();
      }, f);
      check(f + ' opens at its default size ' + want.join(' × '), r && r.origW === want[0] && r.origH === want[1], JSON.stringify(r));
    }
    r = await page.evaluate(() => window.__t.rgb(0.25, 0.5).concat(window.__t.rgb(0.75, 0.5)));
    check('an SVG sized by its units is scaled into its viewBox', r[1] > 230 && r[0] < 25 && r[4] > 230, JSON.stringify(r));

    // known by its bytes
    r = await page.evaluate(async () => {
      const d = await window.__app.decodeOriginal(new Blob([await window.__t.file('viewbox.svg').text()]), 500);
      return d.bmp.width + 'x' + d.bmp.height;
    });
    check('an SVG without a name or type decodes by its bytes', r === '500x250', r);

    // the Library's photos folder
    await page.evaluate(() => document.querySelector('#b-lib').click());
    const tile = () =>
      page.evaluate(() => {
        const t = [...document.querySelectorAll('.ltile')].find(t => t.getAttribute('aria-label') === 'folder-logo');
        const im = t && t.querySelector('img');
        return !!(im && im.naturalWidth);
      });
    check('the Library lists an SVG in the photos folder, with a thumbnail', await until(tile), '');
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const b = document.querySelector('#b-lib');
      if (document.querySelector('.ltile')) b.click();
    });

    // a layer: transparent, and drawn again at the export's size
    const L = Math.min(max, 6000);
    r = await page.evaluate(async L => {
      await window.__app.openFiles([window.__t.file('grey.svg')]);
      if (!(await window.__t.opened('grey'))) return null;
      // reopen at the larger size: the grey photo exports L px wide
      const a = window.__app;
      a.S.cur.origW = L;
      a.S.cur.origH = L / 2;
      const lay = await window.__vignetteAgent.addLayer(window.__t.file('edge.svg'));
      await a.idle();
      const e = await a.renderExport({ fmt: 'png', keepCanvas: true }),
        c = e.canvas,
        d = c.getContext('2d').getImageData(0, c.height >> 1, c.width, 1).data;
      let mid = 0,
        first = -1;
      for (let x = 0; x < c.width; x++) {
        const v = d[x * 4];
        if (v > 12 && v < 115) mid++;
        if (first < 0 && v >= 64) first = x;
      }
      return { layer: !!lay, w: c.width, h: c.height, left: d[40], right: d[(c.width - 40) * 4], mid, first, edge: Math.round((c.width * 10.37) / 20) };
    }, L);
    check('an SVG layer keeps its transparency', r && r.layer && r.left < 12 && r.right > 100, JSON.stringify(r));
    check(
      'an SVG layer is drawn again at the export size (' + L + ' px), so its edge stays sharp',
      r && r.w === L && r.mid <= 1 && Math.abs(r.first - r.edge) <= 2,
      JSON.stringify(r),
    );
    check('no page errors', !errs.length, errs.join(' | '));
  } finally {
    if (browser) await browser.close();
    if (srv) await srv.stop();
    fs.rmSync(PHOTOS, { recursive: true, force: true });
    fs.rmSync(EXPORTS, { recursive: true, force: true });
  }
}
for (const b of which.length ? which : ['chromium', 'firefox']) {
  try {
    await run(b);
  } catch (e) {
    check('suite ran', false, String((e && e.stack) || e));
  }
}
const bad = results.filter(r => !r).length;
console.log(bad ? bad + ' of ' + results.length + ' checks failed' : 'All ' + results.length + ' checks passed');
process.exit(bad ? 1 : 0);
