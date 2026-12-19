// TIFF and HEIF/HEIC: every way in (file picker, drag and drop, the Library's photos folder) decodes the files in
// tests/fixtures to the same pixels as their PNG references, and a 16-bit TIFF keeps more than 8 bits of precision.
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
