// Comparisons in the view. A compared snapshot is drawn once, so its side must be drawn again when what it was drawn without
// arrives (its clean-up of the source, a picture layer, a font), and it must settle when the edit asks for another clean-up of the
// same photo; the base shot of a super-resolution gets its clean-up too; an export made meanwhile keeps its own. The waveform
// leaves transparent pixels out. Without WebGL2, Before shows the original while it is held.
// usage: node tests/compare-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
import fs from 'node:fs';
import { startServer, tmpDir } from './serve-helper.mjs';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const PORT = +process.env.PORT || 8080,
  ORIGIN = `http://localhost:${PORT}`,
  HEADED = !!process.env.HEADED;
const which = process.argv.slice(2).filter(a => /^(chromium|firefox)$/.test(a));
const results = [];
let current = '';
const check = (name, ok, info) => {
  results.push(!!ok);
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
const J = JSON.stringify;

// what the page side of every check needs
async function helpers(page) {
  await page.evaluate(async () => {
    const a = window.__app,
      { state } = await import('/js/core/state.js'),
      R = await import('/js/app/render.js'),
      V = await import('/js/ui/view.js'),
      T = await import('/js/app/layer-tex.js'),
      { dbPut } = await import('/js/app/library.js'),
      { makeImage } = await import('/js/app/photos.js'),
      { VL } = await import('/js/layers.js'),
      { setBefore } = await import('/js/ui/keyboard.js'),
      wait = ms => new Promise(r => setTimeout(r, ms));
    const png = async (w, h, draw) => {
      const cv = new OffscreenCanvas(w, h);
      draw(cv.getContext('2d'));
      return cv.convertToBlob({ type: 'image/png' });
    };
    window.__c = {
      a,
      S: a.S,
      E: a.E,
      R,
      V,
      T,
      VL,
      state,
      dbPut,
      makeImage,
      setBefore,
      wait,
      png,
      // a grey ramp with specks from faint to strong, so that each setting cleans it differently
      specks: (w, h) =>
        png(w, h, x => {
          const g = x.createLinearGradient(0, 0, w, 0);
          g.addColorStop(0, '#444');
          g.addColorStop(1, '#bbb');
          x.fillStyle = g;
          x.fillRect(0, 0, w, h);
          let s = 7;
          const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647;
          for (let i = 0; i < (w * h) / 60; i++) {
            x.fillStyle = (i % 2 ? 'rgba(255, 255, 255, ' : 'rgba(0, 0, 0, ') + (0.05 + 0.95 * rnd()) + ')';
            x.fillRect(Math.floor(rnd() * w), Math.floor(rnd() * h), 1, 1);
          }
        }),
      async open(name, blob) {
        await a.openFiles([new File([blob], name + '.png', { type: 'image/png' })]);
        for (let i = 0; i < 150 && !(a.S.cur && a.S.cur.name === name && a.S.cur.bitmap); i++) await wait(100);
        await a.idle();
        return a.S.cur;
      },
      // no clean-up is being made and nothing is left to draw, for 300 ms on end
      async settled(...photos) {
        let quiet = 0;
        for (let i = 0; i < 300 && quiet < 6; i++) {
          await wait(50);
          quiet = photos.some(p => p.impQ && p.impQ.busy) || state.dirtyStage < 3 || state.raf ? 0 : quiet + 1;
        }
        return quiet >= 6;
      },
      differ: (p, q) => (p.length === q.length ? p.reduce((n, v, i) => n + (Math.abs(v - q[i]) > 2 ? 1 : 0), 0) : -1),
      // a recipe drawn afresh at the size of the view, once all it needs is there
      async truth(img, p) {
        const m = R.mainPipe,
          own = a.E.pipe(),
          s = R.previewSize()[2];
        await T.layersReady(p);
        await R.impulseReady(img, p);
        R.syncMasks(img, p);
        R.renderWith(own, img, p, m.w, m.h, 0, { scale: s, sel: -1, seed: 0 });
        const px = a.E.readFinal(own).slice();
        a.E.freePipe(own);
        state.lutKey = '';
        return px;
      },
      snapshot(name, change) {
        const snap = { name, P: structuredClone(a.P) };
        Object.assign(snap.P, change);
        a.S.cur.snaps.push(snap);
        return snap;
      },
      left: () => a.E.readFinal(R.snapPipe).slice(),
      after: () => a.E.readFinal(R.mainPipe).slice(),
    };
  });
}

async function withGL(page) {
  // ---- a snapshot's clean-up
  let r = await page.evaluate(async () => {
    const c = window.__c,
      img = await c.open('specks', await c.specks(600, 400)),
      want = await c.truth(img, { ...structuredClone(c.a.P), impulse: 60 }),
      raw = await c.truth(img, c.a.P);
    c.R.freeImpulse(img);
    c.V.compareSnap(c.snapshot('Clean', { impulse: 60 }));
    const settled = await c.settled(img);
    return { settled, effect: c.differ(want, raw), left: c.differ(want, c.left()), after: c.differ(raw, c.after()) };
  });
  check('a compared snapshot is drawn again once its clean-up is made', r.settled && r.effect > 1000 && r.left === 0, J(r));
  check('and After stays without it', r.after === 0, J(r));

  // ---- the edit asks for another setting: a photo keeps one result, so they must not chase each other
  r = await page.evaluate(async () => {
    const c = window.__c,
      { S, E } = c,
      img = S.cur,
      other = { ...structuredClone(c.a.P), impulse: 25 },
      wantL = await c.truth(img, { ...structuredClone(c.a.P), impulse: 60 }),
      wantA = await c.truth(img, other);
    let made = 0;
    const from = E.sourceFrom;
    E.sourceFrom = (...x) => (made++, from(...x));
    const out = { apart: c.differ(wantL, wantA) };
    // the edit changes with the comparison open, then a comparison opens with neither made
    c.a.P.impulse = 25;
    c.R.invalidate(0);
    out.settled = await c.settled(img);
    out.left = c.differ(wantL, c.left());
    out.after = c.differ(wantA, c.after());
    const snap = S.cmpSnap.snap;
    c.V.compareSnap(null);
    await c.settled(img);
    c.R.freeImpulse(img);
    made = 0;
    c.V.compareSnap(snap);
    out.settled2 = await c.settled(img);
    out.left2 = c.differ(wantL, c.left());
    out.after2 = c.differ(wantA, c.after());
    out.made = made;
    await c.wait(500);
    out.later = made - out.made;
    E.sourceFrom = from;
    return out;
  });
  check('with another clean-up in the edit, both sides come out right', r.apart > 100 && r.settled && r.left === 0 && r.after === 0, J(r));
  check('also when neither was made before', r.settled2 && r.left2 === 0 && r.after2 === 0, J(r));
  check('and then nothing is made again', r.made <= 6 && r.later === 0, J(r));

  // ---- the snapshot's clean-up fails once: the edit's, asked for in the same frame, is still made
  r = await page.evaluate(async () => {
    const c = window.__c,
      { S, E } = c,
      img = S.cur,
      snap = S.cmpSnap.snap,
      wantA = await c.truth(img, c.a.P),
      from = E.sourceFrom;
    c.V.compareSnap(null);
    await c.settled(img);
    c.R.freeImpulse(img);
    let failed = 0;
    E.sourceFrom = (...x) => {
      if (failed++) return from(...x);
      throw new Error('made to fail by the test');
    };
    c.V.compareSnap(snap);
    const settled = await c.settled(img);
    E.sourceFrom = from;
    return { settled, failed, after: c.differ(wantA, c.after()), left: c.differ(await c.truth(img, snap.P), c.left()) };
  });
  check("a clean-up that fails does not drop the other side's", r.settled && r.failed > 1 && r.after === 0 && r.left === 0, J(r));

  // ---- an export in tiles while the snapshot's side asks for its own clean-up
  r = await page.evaluate(async () => {
    const c = window.__c,
      img = c.S.cur,
      snap = c.S.cmpSnap.snap,
      tile = c.state.EXPORT_TILE,
      px = async onProgress => {
        const e = await c.a.renderExport({ fmt: 'png', layout: 'edit', exif: false, onProgress }),
          bmp = await createImageBitmap(e.blob),
          x = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
        x.drawImage(bmp, 0, 0);
        return x.getImageData(0, 0, bmp.width, bmp.height).data;
      };
    c.state.EXPORT_TILE = 90;
    try {
      c.V.compareSnap(null);
      await c.settled(img);
      const alone = await px();
      c.R.freeImpulse(img);
      c.V.compareSnap(snap);
      // the snapshot's is asked for again after every tile, as its side does when it is drawn anew
      let made = 0;
      const from = c.E.sourceFrom;
      c.E.sourceFrom = (...x) => (made++, from(...x));
      const during = await px(() => void c.R.impulseReady(img, snap.P));
      c.E.sourceFrom = from;
      await c.settled(img);
      return { differ: c.differ(alone, during), made };
    } finally {
      c.state.EXPORT_TILE = tile;
      c.V.compareSnap(null);
      c.a.P.impulse = 0;
      c.R.invalidate(0);
    }
  });
  check('an export made meanwhile has its own clean-up in every tile', r.differ === 0 && r.made >= 3, J(r));

  // ---- a snapshot's picture layer, and its text when a font arrives
  r = await page.evaluate(async () => {
    const c = window.__c,
      img = c.S.cur,
      blob = await c.png(80, 80, x => {
        x.fillStyle = '#e02020';
        x.fillRect(0, 0, 80, 80);
      });
    await c.dbPut('blobs', blob, 'layer:compare-test');
    const L = c.VL.make({ id: 1, src: 'layer:compare-test', name: 'red', w: 80, h: 80 }),
      raw = await c.truth(img, c.a.P);
    c.V.compareSnap(c.snapshot('Layer', { layers: [L] }));
    await c.wait(300);
    await c.T.layersReady(c.S.cmpSnap.snap.P); // a slow machine may still be reading it
    const settled = await c.settled(img),
      left = c.left(),
      want = await c.truth(img, c.S.cmpSnap.snap.P),
      out = { settled, effect: c.differ(want, raw), left: c.differ(want, left), kept: false, font: false };
    // ten more layers than are kept: those of the snapshot stay
    for (let i = 0; i < 10; i++) c.T.layerTexes.set('layer:other-' + i, { src: c.E.sourceFrom(img.bitmap, 8, 8), t: performance.now() + 1e6 });
    c.T.trimLayerTex();
    out.kept = !!c.T.layerTexes.get('layer:compare-test')?.src;
    c.V.compareSnap(null);
    const text = c.snapshot('Text', { layers: [c.VL.make({ id: 1, kind: 'text', text: 'Hello', name: 'Text' })] });
    c.V.compareSnap(text);
    await c.settled(img);
    const key = c.state.snapKey;
    document.fonts.dispatchEvent(new Event('loadingdone'));
    out.font = !!key && c.state.snapKey === '';
    await c.settled(img);
    out.again = c.state.snapKey === key;
    c.V.compareSnap(null);
    return out;
  });
  check('a compared snapshot is drawn again once its layer is loaded', r.settled && r.effect > 500 && r.left === 0, J(r));
  check('its layers are kept while it is compared', r.kept, J(r));
  check('a font that arrives draws its text again', r.font && r.again, J(r));

  // ---- the base shot of a super-resolution: another photo object, with a clean-up of its own
  r = await page.evaluate(async () => {
    const c = window.__c,
      { S } = c,
      img = S.cur,
      up = document.createElement('canvas');
    up.width = 600;
    up.height = 400;
    up.getContext('2d').drawImage(await createImageBitmap(await c.specks(600, 400)), 0, 0);
    img.lib.base = { name: 'base', scale: 2 };
    const b = c.makeImage({ name: 'base', kind: 'base', w: 600, h: 400, stats: img.stats, bitmap: up, src: c.E.sourceFrom(up, 600, 400) });
    c.a.P.impulse = 60;
    c.R.invalidate(0);
    await c.settled(img); // the edit's own is there, so its landing cannot draw the base again
    S.baseCmp = { for: img, b };
    c.V.compareBase(true);
    await c.settled(img, b);
    const left = c.left(),
      out = { left: c.differ(await c.truth(b, c.a.P), left), raw: c.differ(await c.truth(b, { ...structuredClone(c.a.P), impulse: 0 }), left) };
    c.V.compareBase(false);
    delete img.lib.base;
    c.a.P.impulse = 0;
    c.R.invalidate(0);
    await c.settled(img);
    return out;
  });
  check('the base shot of a super-resolution is drawn again once its clean-up is made', r.left === 0 && r.raw > 1000, J(r));

  // ---- the waveform of a picture whose right half is transparent
  r = await page.evaluate(async () => {
    const c = window.__c;
    await c.open(
      'half',
      await c.png(600, 400, x => {
        x.fillStyle = '#808080';
        x.fillRect(0, 0, 300, 400);
      }),
    );
    c.V.setScope('wave');
    c.V.updateScope();
    const cv = document.querySelector('#scope-c'),
      w = cv.width,
      h = cv.height,
      d = cv.getContext('2d').getImageData(0, 0, w, h).data,
      most = (x0, x1, y0, y1) => {
        let m = 0;
        for (let y = Math.round(y0 * h); y < y1 * h; y++) for (let x = Math.round(x0 * w); x < x1 * w; x++) m = Math.max(m, d[(y * w + x) * 4]);
        return m;
      },
      out = { grey: most(0.1, 0.4, 0.3, 0.7), clear: most(0.6, 0.95, 0.95, 1), under: most(0.1, 0.4, 0.95, 1) };
    c.V.setScope('hist');
    return out;
  });
  check('the waveform leaves transparent pixels out', r.grey > 150 && r.clear < 60 && Math.abs(r.clear - r.under) < 5, J(r));
}

async function without(page) {
  await page.evaluate(() => window.__app.force('2d'));
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__app.S.cur && window.__app.S.cur.bitmap);
  await helpers(page);
  const r = await page.evaluate(async () => {
    const c = window.__c,
      { S } = c,
      cv = document.querySelector('#gl'),
      out = { gl: window.__app.gl(), calm: c.state.reduceMotion };
    await c.open(
      'blue',
      await c.png(600, 400, x => {
        x.fillStyle = 'rgba(40, 80, 160, 0.5)'; // half transparent: After must not show through Before
        x.fillRect(0, 0, 600, 400);
      }),
    );
    // the view at a place in the photo
    const at = (u, v) => {
        const k = c.R.DPR(),
          q = c.R.viewRect();
        return Array.from(cv.getContext('2d').getImageData(Math.round((q[0] + q[2] * u) * k), Math.round((q[1] + q[3] * v) * k), 1, 1).data).slice(0, 3);
      },
      spots = () => [at(0.5, 0.5), at(0.004, 0.006), at(0.996, 0.994)];
    out.before = spots();
    c.a.P.exposure = 2;
    c.R.invalidate(1);
    await c.a.idle();
    out.after = spots();
    c.setBefore(true);
    await c.wait(250);
    out.opening = at(0.5, 0.5);
    out.corner = at(0.004, 0.006);
    await c.wait(2000);
    out.held = spots();
    c.setBefore(false);
    for (let i = 0; i < 100 && S.wipe; i++) await c.wait(50);
    await c.a.idle();
    out.released = spots();
    return out;
  });
  const near = (p, q) => p.flat().every((v, i) => Math.abs(v - q.flat()[i]) <= 2);
  check('without WebGL2: the page runs so, with motion', r.gl === false && !r.calm, J(r));
  check(
    'without WebGL2: Before opens as a pool and fills the photo',
    !near(r.before, r.after) && near([r.opening, r.corner], [r.before[0], r.after[1]]) && near(r.held, r.before),
    J(r),
  );
  check('without WebGL2: the edit is back on release', near(r.released, r.after), J(r));
}

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-cmp-'),
    EXPORTS = tmpDir('vignette-cmp-out-');
  let srv, browser;
  const errs = [];
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference' })).newPage();
    await exposeHooks(page);
    // an installed Firefox (over WebDriver BiDi) reports the relay script's failed connections as page errors; no relay runs here
    page.on('pageerror', e => /establish a connection to the server at ws:/.test(String(e)) || errs.push(String(e)));
    await page.goto(ORIGIN + '/?relay=1', { waitUntil: 'load' });
    await page.waitForFunction(() => window.__app.S.cur && window.__app.S.cur.src);
    await helpers(page);
    await withGL(page);
    await without(page);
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
