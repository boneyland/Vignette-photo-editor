// TIFF and HEIF/HEIC: every way in (file picker, drag and drop, the Library's photos folder) decodes the files in
// tests/fixtures to the same pixels as their PNG references, and a 16-bit TIFF keeps more than 8 bits of precision.
// A camera RAW goes through js/app/raw.js and lib/flashraw (tests/fixtures/mini.dng, made by tests/fixtures/make-dng.mjs), and the
// decoders' limits hold: a header that declares more than the byte cap is refused before anything is allocated, a HEIF is binned in
// the worker, a colour curve or a JPEG hunt cannot be turned on the page by a lying file.
// usage: node tests/formats.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
import { startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, ''),
  FIX = APP + '/tests/fixtures';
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
// handed over as bytes: a sandboxed browser (a Flatpak, say) may not be able to read the repository's files itself
const pick = f => ({ name: f, mimeType: /\.heic$/.test(f) ? 'image/heic' : 'image/tiff', buffer: fs.readFileSync(FIX + '/' + f) });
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

// file -> [reference PNG, how to map the reference onto it, the largest per-channel difference allowed]
const CASES = {
  'rgb8-lzw.tif': ['ref.png', null, 0],
  'rgb8-planar.tif': ['ref.png', null, 0],
  'rgb8-tiled.tif': ['ref.png', null, 0],
  'rgb16-le.tif': ['ref.png', null, 1],
  'rgb16-zip-be.tif': ['ref.png', null, 1],
  'gray8-packbits.tif': ['gray8-ref.png', null, 0],
  'palette.tif': ['palette-ref.png', null, 0],
  'orient6.tif': ['ref.png', 'cw', 0],
  'rgb-lossless.heic': ['ref.png', null, 3],
  // colour profiles (tests/fixtures/icc): converted to sRGB on load; the references are lcms's conversions of the same files
  'srgb-tagged.tif': ['ref.png', null, 0],
  'p3-8.tif': ['p3-8-ref.png', null, 2, true],
  'adobergb-16.tif': ['adobergb-16-ref.png', null, 1, true],
  'prophoto-16.tif': ['prophoto-16-ref.png', null, 2, true],
  'gray22.tif': ['gray22-ref.png', null, 1, true],
  'p3-icc.heic': ['p3-8-ref.png', null, 2, true],
  'p3-nclx.heic': ['p3-8-ref.png', null, 2, true],
};

// in the page: open a File the given way, wait for it, and compare the unedited source with a reference
const PAGE_HELPERS = () => {
  window.__t = {
    async file(url, name) {
      const b = await (await fetch(url)).blob();
      return new File([b], name || url.split('/').pop(), { type: b.type === 'application/octet-stream' ? '' : b.type });
    },
    async ref(url, rot) {
      const bm = await createImageBitmap(await (await fetch(url)).blob()),
        c = new OffscreenCanvas(bm.width, bm.height),
        g = c.getContext('2d');
      g.drawImage(bm, 0, 0);
      const d = g.getImageData(0, 0, bm.width, bm.height).data,
        W = bm.width,
        H = bm.height;
      if (!rot) return { w: W, h: H, d };
      const o = new Uint8ClampedArray(d.length); // orientation 6: the stored picture turned a quarter clockwise
      for (let y = 0; y < W; y++)
        for (let x = 0; x < H; x++) {
          const s = ((H - 1 - x) * W + y) * 4,
            t = (y * H + x) * 4;
          for (let c = 0; c < 4; c++) o[t + c] = d[s + c];
        }
      return { w: H, h: W, d: o };
    },
    async opened(name) {
      const a = window.__app,
        stem = name.replace(/\.[a-z0-9]+$/i, '');
      for (let i = 0; i < 150; i++) {
        const c = a.S.cur;
        if (c && c.name === stem && c.src) {
          await a.idle();
          return true;
        }
        await new Promise(r => setTimeout(r, 100));
      }
      return false;
    },
    compare(r) {
      const a = window.__app,
        I = a.S.cur;
      if (I.src.w !== r.w || I.src.h !== r.h) return { size: I.src.w + 'x' + I.src.h + ' (reference ' + r.w + 'x' + r.h + ')' };
      const s = a.readSource(I, r.w, r.h);
      let max = 0,
        sum = 0;
      for (let i = 0; i < r.w * r.h; i++)
        for (let c = 0; c < 3; c++) {
          const e = Math.abs(s[i * 4 + c] - r.d[i * 4 + c]);
          max = Math.max(max, e);
          sum += e;
        }
      return { max, mean: +(sum / (r.w * r.h * 3)).toFixed(3), float: !!I.src.hdr };
    },
  };
};

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-fmt-'),
    EXPORTS = tmpDir('vignette-fmt-exports-');
  fs.mkdirSync(PHOTOS + '/formats');
  for (const [f, to] of [
    ['rgb8-lzw.tif', 'folder-8.tif'],
    ['rgb16-zip-be.tif', 'folder-16.tiff'],
    ['rgb-lossless.heic', 'folder.heic'],
  ])
    fs.copyFileSync(FIX + '/' + f, PHOTOS + '/formats/' + to);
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
    await page.evaluate(PAGE_HELPERS);
    const gl = await page.evaluate(() => ({ float: !!window.__app.E.float, mode: window.__app.E.mode }));
    console.log('  [' + name + '] renderer ' + gl.mode);

    // the file picker
    for (const [f, [ref, rot, tol, prof]] of Object.entries(CASES)) {
      await page.setInputFiles('#file', pick(f));
      const ok = await page.evaluate(n => window.__t.opened(n), f);
      if (!ok) {
        check(
          f + ' opens from the file picker',
          false,
          await page.evaluate(() => {
            const c = window.__app.S.cur;
            return 'current: ' + (c && c.name) + '; ' + [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ');
          }),
        );
        continue;
      }
      const r = await page.evaluate(async ([ref, rot]) => window.__t.compare(await window.__t.ref('/tests/fixtures/' + ref, rot)), [ref, rot]);
      const fl = /16/.test(f) && gl.float ? r.float : !r.float,
        pr = await page.evaluate(() => window.__app.formats().last.profile);
      check(
        f +
          " opens from the file picker with the reference's pixels" +
          (/16/.test(f) && gl.float ? ', in float' : '') +
          (prof ? ', converted from its profile' : ''),
        r.max <= tol && fl && !!pr === !!prof,
        JSON.stringify({ ...r, profile: pr }),
      );
    }
    let r = await page.evaluate(() => window.__app.formats().last);
    check('TIFF and HEIF decode in the worker', r && r.how === 'worker', JSON.stringify(r));

    // a lossy HEIC is close to its source
    await page.setInputFiles('#file', pick('lossy.heic'));
    r = await page.evaluate(async () => (await window.__t.opened('lossy.heic')) && window.__t.compare(await window.__t.ref('/tests/fixtures/ref.png')));
    check('a lossy HEIC opens close to its source', r && r.mean < 6, JSON.stringify(r));

    // 16 bits: four stops up, a dark ramp still has many steps where the 8-bit copy of it has only a few
    const steps = f =>
      page.evaluate(async f => {
        const a = window.__app;
        await a.openFiles([await window.__t.file('/tests/fixtures/' + f)]);
        await window.__t.opened(f);
        a.set('exposure', 4);
        await a.idle();
        const seen = new Set();
        for (let i = 0; i < 400; i++) {
          const p = a.pixel(0.02 + (0.96 * i) / 399, 0.5);
          seen.add(p[1]);
        }
        return seen.size;
      }, f);
    const s8 = await steps('ramp8.tif'),
      s16 = await steps('ramp16.tif');
    check(
      'a 16-bit TIFF keeps its precision through an edit' + (gl.float ? '' : ' (skipped: no float rendering here)'),
      !gl.float || s16 >= 3 * s8,
      '8-bit: ' + s8 + ' levels, 16-bit: ' + s16,
    );

    // drag and drop
    r = await page.evaluate(async () => {
      const dt = new DataTransfer();
      dt.items.add(await window.__t.file('/tests/fixtures/rgb-lossless.heic', 'dropped.heic'));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      return (await window.__t.opened('dropped.heic')) && window.__t.compare(await window.__t.ref('/tests/fixtures/ref.png'));
    });
    check('a HEIC opens by drag and drop', r && r.max <= 3, JSON.stringify(r));
    r = await page.evaluate(async () => {
      const dt = new DataTransfer();
      dt.items.add(await window.__t.file('/tests/fixtures/rgb8-tiled.tif', 'dropped-tiff.tiff'));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      return (await window.__t.opened('dropped-tiff.tiff')) && window.__t.compare(await window.__t.ref('/tests/fixtures/ref.png'));
    });
    check('a TIFF opens by drag and drop', r && r.max === 0, JSON.stringify(r));

    // a stored original without a name or type is still known by its bytes
    r = await page.evaluate(async () => {
      const a = window.__app,
        f = await window.__t.file('/tests/fixtures/rgb8-lzw.tif'),
        b = new Blob([await f.arrayBuffer()]),
        d = await a.decodeOriginal(b, 4096);
      return d.bmp.width + 'x' + d.bmp.height;
    });
    check('a TIFF without a name decodes by its bytes', r === '100x70', r);

    // the Library's photos folder: listed, with thumbnails, and opens
    await page.evaluate(() => document.querySelector('#b-lib').click());
    const tiles = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.ltile')]
          .filter(t => /^folder/.test(t.getAttribute('aria-label')))
          .map(t => t.getAttribute('aria-label') + (t.querySelector('img') && t.querySelector('img').naturalWidth ? '+thumb' : ''))
          .sort()
          .join(','),
      );
    const want = 'folder+thumb,folder-16+thumb,folder-8+thumb';
    let t =
      (await until(async () => {
        const v = await tiles();
        return v === want && v;
      })) || (await tiles());
    check('the Library lists TIFF and HEIC files from the photos folder, with thumbnails', t === want, t);
    await page.evaluate(() => [...document.querySelectorAll('.ltile')].find(t => t.getAttribute('aria-label') === 'folder-16').click());
    r = await page.evaluate(async () => (await window.__t.opened('folder-16.tiff')) && window.__t.compare(await window.__t.ref('/tests/fixtures/ref.png')));
    check('a 16-bit TIFF from the photos folder opens in the editor', r && r.max <= 1, JSON.stringify(r));

    // a camera RAW: decoded by lib/flashraw through js/app/raw.js, not by its embedded preview
    await page.setInputFiles('#file', { name: 'mini.dng', mimeType: 'image/x-adobe-dng', buffer: fs.readFileSync(FIX + '/mini.dng') });
    const dng = await page.evaluate(async () => {
      if (!(await window.__t.opened('mini.dng'))) return null;
      const a = window.__app,
        I = a.S.cur,
        W = I.src.w,
        H = I.src.h,
        d = a.readSource(I, W, H),
        at = (fx, fy) => {
          const i = (Math.floor(fy * H) * W + Math.floor(fx * W)) * 4;
          return [d[i], d[i + 1], d[i + 2]];
        };
      return { last: a.raw().last, w: W, h: H, left: at(0.1, 0.25), right: at(0.6, 0.25), top: at(0.3, 0.2), bottom: at(0.3, 0.8) };
    });
    check(
      'a RAW file (a generated DNG) decodes through flashraw, not its preview',
      !!dng && dng.last && dng.last.source === 'sensor' && dng.last.camera && /Mini DNG/.test(dng.last.camera) && dng.w === 128 && dng.h === 96,
      JSON.stringify(dng && { ...dng, left: undefined, right: undefined, top: undefined, bottom: undefined }),
    );
    // the scene is a ramp left to right, and its lower half has less green and blue: demosaicing and the colour matrix ran
    check(
      'the decoded RAW has the scene in it: a ramp across (green), a colour split down (blue)',
      !!dng && dng.right[1] > dng.left[1] + 30 && dng.bottom[2] < dng.top[2] - 20,
      dng && JSON.stringify({ left: dng.left, right: dng.right, top: dng.top, bottom: dng.bottom }),
    );

    // limits: the page's own modules, handed crafted bytes
    r = await page.evaluate(async () => {
      const out = {},
        { VignetteFormats: V } = await import('/js/formats.js'),
        { embeddedJpegs } = await import('/js/app/raw.js');
      await V.load('tiff', location.origin + '/');
      // a one-strip TIFF whose header declares w x h of 8-bit RGB
      const tiff = (w, h) => {
        const tags = [
            [256, 4, w],
            [257, 4, h],
            [258, 3, 8],
            [259, 3, 1],
            [262, 3, 2],
            [273, 4, 8 + 2 + 9 * 12 + 4 + 6],
            [277, 3, 3],
            [278, 4, h],
            [279, 4, 16],
          ],
          b = new Uint8Array(8 + 2 + tags.length * 12 + 4 + 6 + 16),
          v = new DataView(b.buffer);
        b.set([0x49, 0x49, 42, 0]);
        v.setUint32(4, 8, true);
        v.setUint16(8, tags.length, true);
        tags.forEach(([t, ty, x], i) => {
          const e = 10 + i * 12;
          v.setUint16(e, t, true);
          v.setUint16(e + 2, ty, true);
          v.setUint32(e + 4, 1, true);
          if (ty === 3) v.setUint16(e + 8, x, true);
          else v.setUint32(e + 8, x, true);
        });
        return b.buffer;
      };
      const tryTiff = (w, h) => {
        try {
          const r = V.tiff(tiff(w, h), {});
          return 'decoded ' + r.w + 'x' + r.h;
        } catch (e) {
          return String(e.message);
        }
      };
      out.huge = tryTiff(40000, 40000); // 4.8 GB of RGB
      out.edge = tryTiff(40000, 9000); // 1.08 GB: over the 1 GiB cap
      // a 5 x 5 RGB TIFF in strips of 2 rows (the last strip is 1 row), stored last strip first so that the strips are not
      // read where they lie; fix(offs, cnts) may lie about them, cut drops bytes off the end of the file
      const stripTiff = (fix, cut) => {
        const w = 5,
          h = 5,
          rps = 2,
          ns = Math.ceil(h / rps),
          px = (x, y, c) => (x * 40 + y * 23 + c * 70 + 9) & 255,
          rowB = w * 3,
          tags = [
            [256, 4, 1, w],
            [257, 4, 1, h],
            [258, 3, 1, 8],
            [259, 3, 1, 1],
            [262, 3, 1, 2],
            [273, 4, ns, 0],
            [277, 3, 1, 3],
            [278, 4, 1, rps],
            [279, 4, ns, 0],
          ],
          ifdEnd = 8 + 2 + tags.length * 12 + 4,
          arrOff = ifdEnd,
          arrCnt = ifdEnd + ns * 4,
          dataAt = arrCnt + ns * 4,
          lens = [...Array(ns)].map((_, i) => Math.min(rps, h - i * rps) * rowB),
          offs = [],
          cnts = lens.slice();
        let at = dataAt;
        for (let i = ns - 1; i >= 0; i--) {
          offs[i] = at;
          at += lens[i];
        }
        const b = new Uint8Array(at),
          v = new DataView(b.buffer);
        for (let i = 0; i < ns; i++)
          for (let r = 0; r < lens[i] / rowB; r++)
            for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) b[offs[i] + r * rowB + x * 3 + c] = px(x, i * rps + r, c);
        if (fix) fix(offs, cnts);
        b.set([0x49, 0x49, 42, 0]);
        v.setUint32(4, 8, true);
        v.setUint16(8, tags.length, true);
        tags.forEach(([t, ty, n, x], i) => {
          const e = 10 + i * 12;
          v.setUint16(e, t, true);
          v.setUint16(e + 2, ty, true);
          v.setUint32(e + 4, n, true);
          if (t === 273 || t === 279) v.setUint32(e + 8, t === 273 ? arrOff : arrCnt, true);
          else if (ty === 3) v.setUint16(e + 8, x, true);
          else v.setUint32(e + 8, x, true);
        });
        for (let i = 0; i < ns; i++) {
          v.setUint32(arrOff + i * 4, offs[i], true);
          v.setUint32(arrCnt + i * 4, cnts[i], true);
        }
        let r;
        try {
          r = V.tiff((cut ? b.slice(0, b.length - cut) : b).buffer, {});
        } catch (e) {
          return { error: String(e.message) };
        }
        // per row: 'ok' when every sample matches, 'zero' when all are 0, else 'bad'
        const rows = [];
        for (let y = 0; y < h; y++) {
          let ok = true,
            zero = true;
          for (let x = 0; x < w; x++)
            for (let c = 0; c < 3; c++) {
              const got = r.rgba[(y * r.w8 + x) * 4 + c];
              if (got !== px(x, y, c)) ok = false;
              if (got !== 0) zero = false;
            }
          rows.push(ok ? 'ok' : zero ? 'zero' : 'bad');
        }
        return { w: r.w8, h: r.h8, rows: rows.join(' ') };
      };
      out.strips = stripTiff();
      out.longCount = stripTiff((o, c) => (c[2] = 1e6)); // a byte count past the end of the file
      out.farOffset = stripTiff(o => (o[1] = 1e6)); // the middle strip's offset past the end
      out.truncated = stripTiff(null, 10); // the file ends 10 bytes into the strip stored last (rows 0 and 1)
      // a gray ICC profile whose 'curv' claims more entries than the profile has bytes
      const icc = n => {
        const b = new Uint8Array(132 + 12 + 12 + 4),
          v = new DataView(b.buffer);
        b.set(
          [...'GRAY'].map(c => c.charCodeAt(0)),
          16,
        );
        b.set(
          [...'XYZ '].map(c => c.charCodeAt(0)),
          20,
        );
        b.set(
          [...'acsp'].map(c => c.charCodeAt(0)),
          36,
        );
        v.setUint32(128, 1);
        b.set(
          [...'kTRC'].map(c => c.charCodeAt(0)),
          132,
        );
        v.setUint32(136, 144);
        v.setUint32(140, 16);
        b.set(
          [...'curv'].map(c => c.charCodeAt(0)),
          144,
        );
        v.setUint32(152, n);
        v.setUint16(156, 65535);
        return b;
      };
      let t0 = performance.now();
      out.lyingCurve = V.icc(icc(0x40000000)) === null;
      out.lyingMs = performance.now() - t0;
      out.goodCurve = V.icc(icc(1)) !== undefined;
      // 400 SOIs and no EOI: the hunt for an end must not start over each time
      const n = 8e6,
        u = new Uint8Array(n);
      for (let i = 0; i < 400; i++) {
        const at = 100 + i * 1000;
        u.set(
          [0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x04, 0, 0x06, 0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0],
          at,
        );
      }
      t0 = performance.now();
      out.none = embeddedJpegs(u).length;
      out.scanMs = performance.now() - t0;
      // and a real one is still found, after a dead start
      const ok = new Uint8Array(4000);
      ok.set(
        [0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x04, 0, 0x06, 0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0],
        0,
      );
      ok.set([0xff, 0xd9], 3000);
      const found = embeddedJpegs(ok);
      out.found = found.length === 1 && found[0].end === 3002 && found[0].w === 1536;
      // a binned HEIF: 100 x 70 asked at 20 px long comes out 5 times smaller, as a size and as a frame
      await V.load('heif', location.origin + '/');
      const hb = await (await fetch('/tests/fixtures/rgb-lossless.heic')).arrayBuffer(),
        h = await V.heif(hb, { long: 20, base: location.origin + '/' });
      out.heif = { w: h.w, h: h.h, bytes: h.rgba.length, size: h.size, binned: h.binned };
      return out;
    });
    check('a TIFF declaring 4.8 GB of pixels is refused from its header', /too large/.test(r.huge), r.huge);
    check('a TIFF just over the 1 GiB byte cap is refused, though under 4e8 pixels', /too large/.test(r.edge), r.edge);
    check('a TIFF in strips, the last one short, decodes strip by strip to the right rows', r.strips.rows === 'ok ok ok ok ok', JSON.stringify(r.strips));
    check('a TIFF strip whose byte count runs past the file still decodes', r.longCount.rows === 'ok ok ok ok ok', JSON.stringify(r.longCount));
    check(
      'a TIFF strip whose offset is past the file comes out empty, the rest intact',
      r.farOffset.rows === 'ok ok zero zero ok',
      JSON.stringify(r.farOffset),
    );
    check(
      'a truncated TIFF keeps the rows it has and decodes without an error',
      r.truncated.w === 5 && /^ok \w+ ok ok ok$/.test(r.truncated.rows || '') && r.truncated.rows !== 'ok ok ok ok ok',
      JSON.stringify(r.truncated),
    );
    check('an ICC curve claiming more entries than the profile holds is refused at once', r.lyingCurve && r.lyingMs < 500, r.lyingMs + ' ms');
    check('an ICC curve that fits is still read', r.goodCurve === true);
    check('a file of 400 JPEG starts and no end is scanned in a blink', r.none === 0 && r.scanMs < 500, r.none + ' found, ' + Math.round(r.scanMs) + ' ms');
    check('a JPEG with an end is still found', r.found === true);
    check(
      'a HEIF is binned to the size asked for in the decoder',
      r.heif.binned === 5 && r.heif.w === 20 && r.heif.h === 14 && r.heif.bytes === 20 * 14 * 4 && r.heif.size[0] === 100,
      JSON.stringify(r.heif),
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
