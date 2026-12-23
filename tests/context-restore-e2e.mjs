// A lost graphics context that the browser restores (a GPU reset, a driver update, sleep), played with WEBGL_lose_context: the
// open photos must come back as they were. A transparent picture keeps its alpha; a 16-bit TIFF (and so a RAW, by the same path) is decoded again into its
// float source, which an export waits for; a compared snapshot, the base shot of a super-resolution and the second Look of a
// scrub are drawn again; and a restore that fails takes the "Restoring" bar away and says so.
// usage: node tests/context-restore-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
import fs from 'node:fs';
import { startServer, tmpDir } from './serve-helper.mjs';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';
import { makeTiff } from './fixtures/make-tiff.mjs';

const PORT = +process.env.PORT || 8080,
  ORIGIN = `http://localhost:${PORT}`,
  HEADED = !!process.env.HEADED;
const FIX = new URL('./fixtures/', import.meta.url);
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
      { makeImage } = await import('/js/app/photos.js'),
      { setSplit } = await import('/js/ui/keyboard.js'),
      wait = ms => new Promise(r => setTimeout(r, ms)),
      ext = a.E.gl.getExtension('WEBGL_lose_context'),
      seen = [],
      T = document.querySelector('#toast');
    new MutationObserver(() => seen.push(T.textContent)).observe(T, { childList: true, characterData: true, subtree: true });
    const event = name => new Promise(r => a.E.gl.canvas.addEventListener(name, () => r(), { once: true }));
    const open = async (name, file) => {
      await a.openFiles([file]);
      for (let i = 0; i < 150 && !(a.S.cur && a.S.cur.name === name && a.S.cur.src); i++) await wait(100);
      await a.idle();
      return a.S.cur;
    };
    window.__c = {
      a,
      S: a.S,
      E: a.E,
      R,
      state,
      makeImage,
      setSplit,
      wait,
      open,
      seen,
      busy: () => !document.querySelector('#busy').hidden,
      async lose() {
        const gone = event('webglcontextlost');
        ext.loseContext();
        await gone;
        await wait(50); // a context can be restored only once its lost event is over
      },
      async restore() {
        const back = event('webglcontextrestored');
        ext.restoreContext();
        await back; // the editor's own listener came first
      },
      async again() {
        while (a.S.cur.redev) await a.S.cur.redev;
        await a.idle();
      },
      // a finished frame, drawn anew
      async frame(pipe) {
        R.invalidate(0);
        await a.idle();
        return a.E.readFinal(pipe || R.mainPipe);
      },
      differ: (p, q) => (p.length === q.length ? p.reduce((n, v, i) => n + (Math.abs(v - q[i]) > 2 ? 1 : 0), 0) : -1),
      async exported() {
        const e = await a.renderExport({ fmt: 'png', layout: 'edit', exif: false }),
          bmp = await createImageBitmap(e.blob),
          x = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
        x.drawImage(bmp, 0, 0);
        return x.getImageData(0, 0, bmp.width, bmp.height).data;
      },
    };
  });
}

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-ctx-'),
    EXPORTS = tmpDir('vignette-ctx-out-');
  let srv, browser;
  const errs = [];
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await exposeHooks(page);
    // an installed Firefox (over WebDriver BiDi) reports the relay script's failed connections as page errors; no relay runs here
    page.on('pageerror', e => /establish a connection to the server at ws:/.test(String(e)) || errs.push(String(e)));
    await page.goto(ORIGIN + '/?relay=1&instant=1', { waitUntil: 'load' });
    await page.waitForFunction(() => window.__app.S.cur && window.__app.S.cur.src);
    await helpers(page);
    const float = await page.evaluate(() => window.__c.E.float);

    // ---- a transparent picture: odd width, as its alpha has one byte a pixel
    let r = await page.evaluate(async () => {
      const c = window.__c,
        cv = new OffscreenCanvas(401, 300),
        x = cv.getContext('2d');
      x.fillStyle = 'rgba(200, 100, 50, 0.5)';
      x.fillRect(0, 0, 401, 150);
      await c.open('half', new File([await cv.convertToBlob({ type: 'image/png' })], 'half.png', { type: 'image/png' }));
      const alpha = d => d.reduce((n, v, i) => n + (i % 4 === 3 ? v : 0), 0) / (d.length / 4),
        d0 = await c.exported();
      await c.lose();
      const during = c.busy();
      await c.restore();
      const after = c.busy();
      await c.again();
      const d1 = await c.exported();
      return { before: alpha(d0), after: alpha(d1), differ: c.differ(d0, d1), bar: [during, after] };
    });
    check('a transparent picture exports with the same alpha and colours', Math.abs(r.before - 63.75) < 1 && r.differ === 0, J(r));
    check('the busy bar shows while the context is lost, and goes', r.bar[0] && !r.bar[1], J(r.bar));

    // ---- float sources. The dark ramp, brought up by 5 stops, bands at 8 bits, so its frames tell the two apart; half of it is
    // see-through. The generated DNG is too small for its curve to be fitted, so it opens at 8 bits, and must stay as it was
    const ramp = makeTiff({ w: 401, h: 90, bits: 16, pixel: (x, y) => [x / 6000, x / 7000, x / 8000, y < 45 ? 1 : 0.5] });
    for (const [file, stem, bytes, isFloat] of [
      ['rgb16-le.tif', 'sixteen', fs.readFileSync(new URL('rgb16-le.tif', FIX)), float],
      ['mini.dng', 'raw', fs.readFileSync(new URL('mini.dng', FIX)), false],
      ['ramp.tif', 'ramp', ramp, float],
    ]) {
      const b64 = bytes.toString('base64');
      r = await page.evaluate(
        async ([b64, stem, ext]) => {
          const c = window.__c;
          await c.open(stem, new File([Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))], stem + ext));
          c.a.P.exposure = stem === 'ramp' ? 5 : -2;
          const hdr = !!c.S.cur.src.hdr,
            size = [c.S.cur.src.w, c.S.cur.src.h],
            f0 = await c.frame(),
            d0 = await c.exported();
          await c.lose();
          await c.restore();
          const standIn = !c.S.cur.src.hdr,
            d1 = await c.exported(); // asked for at once: it waits for the float source
          await c.again();
          const f1 = await c.frame();
          return {
            hdr,
            standIn,
            back: !!c.S.cur.src.hdr,
            size,
            size1: [c.S.cur.src.w, c.S.cur.src.h],
            exported: c.differ(d0, d1),
            view: c.differ(f0, f1),
            busy: c.busy(),
          };
        },
        [b64, stem, file.slice(file.lastIndexOf('.'))],
      );
      check(file + (isFloat ? ' opens as a float source' : ' opens at 8 bits'), r.hdr === isFloat, J(r));
      check(file + ' has the same kind of source again, at its size', r.back === isFloat && J(r.size) === J(r.size1) && !r.busy, J(r));
      check(file + ' looks the same in the view', r.view === 0, J(r));
      check(file + ' exported straight after the restore comes out the same', r.exported === 0, J(r));
    }
    if (float) {
      r = await page.evaluate(async () => {
        const c = window.__c,
          other = c.S.imgs.find(i => i.name === 'sixteen');
        await c.lose();
        await c.restore();
        await c.lose(); // while the first original is decoded
        await c.restore();
        await c.again();
        while (other.redev) await other.redev;
        return { cur: !!c.S.cur.src.hdr, other: !!other.src.hdr, name: c.S.cur.name, seen: c.seen.filter(t => /8 bits|Could not restore/.test(t)) };
      });
      check('lost again during the decode, every open float photo still comes back', r.cur && r.other && !r.seen.length, J(r));
      // the first decode ends while the context is lost again: the bar must go on saying so
      r = await page.evaluate(async () => {
        const c = window.__c,
          text = () => document.querySelector('#busy-t').textContent;
        await c.lose();
        await c.restore();
        const label = text(),
          p = c.S.cur.redev;
        await c.lose();
        await p;
        await c.wait(50);
        const during = c.busy() && text();
        await c.restore();
        await c.again();
        return { label, during, busy: c.busy() };
      });
      check('lost again, the bar says so until the restore', /^Developing/.test(r.label) && /was lost/.test(r.during) && !r.busy, J(r));
      r = await page.evaluate(async () => {
        const c = window.__c,
          { selectionToLayer } = await import('/js/ui/layers-panel.js'),
          bytes = async b => {
            const bmp = await createImageBitmap(b),
              x = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
            x.drawImage(bmp, 0, 0);
            return x.getImageData(0, 0, bmp.width, bmp.height).data;
          },
          preview = async () => bytes(await window.__vignetteAgent.preview(401)),
          before = await preview();
        await c.lose();
        await c.restore();
        const after = await preview();
        const m = c.a.addMask('linear', true);
        await c.lose();
        await c.restore();
        const waiting = !!c.S.cur.redev,
          got = await selectionToLayer(c.a.P.masks.indexOf(m));
        return { preview: c.differ(before, after), waiting, layer: !!got.layer, why: got.why, hdr: !!c.S.cur.src.hdr, busy: c.busy() };
      });
      check("an agent's preview asked for at once waits for the float source", r.preview === 0, J(r));
      check('Copy to layer asked for at once waits, and makes the layer', r.waiting && r.layer && r.hdr && !r.busy, J(r));
      r = await page.evaluate(async () => {
        const c = window.__c,
          lib = c.S.cur.lib,
          blob = lib.blob;
        lib.blob = 'gone';
        await c.lose();
        await c.restore();
        await c.again();
        const out = { hdr: !!c.S.cur.src.hdr, seen: c.seen.some(t => /could not be developed again/.test(t)), busy: c.busy() };
        const f = await c.frame();
        out.lit = f.some((v, i) => i % 4 !== 3 && v > 8);
        lib.blob = blob;
        await c.lose();
        await c.restore();
        await c.again();
        out.later = !!c.S.cur.src.hdr;
        return out;
      });
      check('with its original out of reach, a 16-bit TIFF shows at 8 bits and says so', !r.hdr && r.seen && !r.busy && r.lit, J(r));
      check('and is developed in float after the next loss, once it is back', r.later, J(r));
    }

    // ---- the other pipes: nothing asks for them by hand, so a stale key or target shows
    r = await page.evaluate(async () => {
      const c = window.__c,
        { S, R } = c,
        cv = new OffscreenCanvas(600, 400),
        x = cv.getContext('2d'),
        g = x.createLinearGradient(0, 0, 600, 0);
      g.addColorStop(0, '#222');
      g.addColorStop(1, '#ddd');
      x.fillStyle = g;
      x.fillRect(0, 0, 600, 400);
      const img = await c.open('plain', new File([await cv.convertToBlob({ type: 'image/png' })], 'plain.png', { type: 'image/png' })),
        out = {},
        lit = f => f.some((v, i) => i % 4 !== 3 && v > 60),
        cycle = async (key, pipe) => {
          const f0 = await c.frame(pipe);
          await c.lose();
          await c.restore();
          await c.again();
          const f1 = c.E.readFinal(pipe);
          out[key] = { lit: lit(f0), differ: c.differ(f0, f1), gl: c.E.gl.getError() };
        };
      const snap = { name: 'Bright', P: structuredClone(c.a.P) };
      snap.P.exposure = 1;
      img.snaps.push(snap);
      c.setSplit(true);
      S.cmpSnap = { snap, seq: 9001 };
      await cycle('snapshot', R.snapPipe);
      // the base shot of a super-resolution, as baseFor() makes it
      const up = document.createElement('canvas');
      up.width = 600;
      up.height = 400;
      const ux = up.getContext('2d');
      ux.fillStyle = '#8a6';
      ux.fillRect(0, 0, 600, 400);
      img.lib.base = { name: 'base', scale: 2 };
      S.baseCmp = { for: img, b: c.makeImage({ name: 'base', kind: 'base', w: 600, h: 400, stats: img.stats, bitmap: up, src: c.E.sourceFrom(up, 600, 400) }) };
      S.cmpSnap = { base: true, seq: 9002 };
      await cycle('base', R.snapPipe);
      delete img.lib.base;
      S.cmpSnap = null;
      c.setSplit(false);
      const looks = c.a.LOOKS.filter(l => l.id !== 'none');
      S.scrub = { a: looks[0].id, b: looks[1].id, amt: 100, t: 0.5 };
      await cycle('scrub', R.pipeB);
      S.scrub = null;
      // a pipe that some other module keeps, as the loupe does
      const own = c.E.pipe(),
        shot = () => {
          R.renderWith(own, img, c.a.P, 120, 80, 0, { scale: 0.2, sel: -1, seed: 0 });
          return c.E.readFinal(own);
        },
        o0 = shot();
      await c.lose();
      await c.restore();
      const o1 = shot();
      out.own = { lit: lit(o0), differ: c.differ(o0, o1), gl: c.E.gl.getError() };
      return out;
    });
    for (const [k, label] of [
      ['snapshot', 'a compared snapshot'],
      ['base', 'the base shot of a super-resolution'],
      ['scrub', 'the second Look of a scrub'],
      ['own', 'a pipe kept elsewhere (the loupe)'],
    ])
      check(label + ' is drawn again', r[k].lit && r[k].differ === 0 && r[k].gl === 0, J(r[k]));

    // ---- a restore that fails, then one that works
    r = await page.evaluate(async () => {
      const c = window.__c,
        gl = c.E.gl,
        f0 = await c.frame();
      await c.lose();
      gl.getProgramParameter = () => false; // no program links
      await c.restore();
      delete gl.getProgramParameter;
      const out = { busy: c.busy(), said: c.seen.some(t => /could not be restored\. Reload/.test(t)) };
      await c.lose();
      await c.restore();
      await c.again();
      out.differ = c.differ(f0, await c.frame());
      out.busy2 = c.busy();
      return out;
    });
    check('a restore that fails takes the bar away and says to reload', !r.busy && r.said, J(r));
    check('a later restore still works', r.differ === 0 && !r.busy2, J(r));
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
