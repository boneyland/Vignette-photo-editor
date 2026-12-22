// "Make transparent" in the browser: a mask that erases the photo to alpha. The exported pixels are checked against the mask's
// own maths (alpha inside, outside and along a soft edge) and against the same photo uncut (its colours are kept at half
// alpha), then JPEG on white, 16-bit PNG, a tiled export, the view against the export, Before, layers over and behind the
// gap, groups, hidden and layer masks, a transparent original, undo, a reload, tiles and thumbnails, and the agent's tools.
// usage: node tests/cutout-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
import { startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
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
async function until(fn, ms = 30000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) {
    v = await fn();
    if (v) return v;
    await sleep(200);
  }
  return v;
}
const J = JSON.stringify;

// what the page side of every check needs
async function helpers(page) {
  await page.evaluate(async () => {
    const a = window.__app,
      [{ newMask }, { VL }, render, { E }] = await Promise.all(['core/model.js', 'layers.js', 'app/render.js', 'app/gl.js'].map(f => import('/js/' + f)));
    const W = 1200,
      H = 900,
      ss = (lo, hi, x) => {
        const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
        return t * t * (3 - 2 * t);
      };
    window.__c = {
      newMask,
      // a warm to cool gradient with fine stripes, so a wrong colour or a shifted pixel shows
      async photo(name, alpha) {
        const c = new OffscreenCanvas(W, H),
          x = c.getContext('2d'),
          im = x.createImageData(W, H);
        for (let y = 0; y < H; y++)
          for (let i = 0; i < W; i++) {
            const o = (y * W + i) * 4;
            im.data[o] = 210 - (90 * i) / W + ((i >> 3) & 1) * 10;
            im.data[o + 1] = 120 + (60 * y) / H;
            im.data[o + 2] = 90 + (90 * i) / W;
            im.data[o + 3] = alpha ? alpha(i / W, y / H) : 255;
          }
        x.putImageData(im, 0, 0);
        await a.openFiles([new File([await c.convertToBlob({ type: 'image/png' })], name + '.png', { type: 'image/png' })]);
        for (let i = 0; i < 150 && !(a.S.cur && a.S.cur.name === name && a.S.cur.src); i++) await new Promise(r => setTimeout(r, 100));
        await a.idle();
        return a.S.cur.name === name;
      },
      // a gradient across the middle: all of it left of u 0.3, nothing right of u 0.7
      linear: o => newMask('linear', { p0: [0.3, 0.5], p1: [0.7, 0.5], ...o }),
      w: u => 1 - ss(0, 1, (u - 0.3) / 0.4),
      async set(masks, layers) {
        a.P.masks = masks;
        a.P.layers = layers || [];
        a.S.sel = masks.length ? 0 : -1;
        await this.draw();
        a.commit('test');
      },
      async draw() {
        render.syncAll();
        render.invalidate(0);
        await a.idle();
      },
      shape: o => VL.make({ kind: 'shape', id: 1, name: 'Block', fill: '#c03020', w: 4, h: 4, ...o }),
      async out(o) {
        const e = await a.renderExport({ fmt: 'png', sharp: 0, frame: false, keepCanvas: true, ...o }),
          c = e.canvas,
          d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        return {
          w: c.width,
          h: c.height,
          d,
          blob: e.blob,
          fmt: e.fmt,
          at: (u, v) => [...d.subarray((Math.round(v * (c.height - 1)) * c.width + Math.round(u * (c.width - 1))) * 4)].slice(0, 4),
        };
      },
      // the view's own finished frame and its coverage, as straight colours and alpha
      view() {
        const p = render.mainPipe,
          px = E.readFinal(p),
          cov = E.readCov(p);
        return { w: p.w, h: p.h, px, cov, clear: p.clear };
      },
      // the largest difference in alpha and, where alpha is at least a quarter, in colour
      diff(x, y) {
        let al = 0,
          col = 0;
        for (let i = 0; i < x.d.length; i += 4) {
          al = Math.max(al, Math.abs(x.d[i + 3] - y.d[i + 3]));
          if (x.d[i + 3] >= 64) for (let c = 0; c < 3; c++) col = Math.max(col, Math.abs(x.d[i + c] - y.d[i + c]));
        }
        return { al, col, same: x.d.length === y.d.length };
      },
      // is a run of a small canvas grey checks
      checks(cv, u0, u1, v) {
        const d = cv.getContext('2d').getImageData(0, Math.round(v * (cv.height - 1)), cv.width, 1).data,
          p = [];
        for (let x = Math.round(u0 * cv.width); x < u1 * cv.width; x++) p.push([d[x * 4], d[x * 4 + 1], d[x * 4 + 2]]);
        const g = p.map(q => q[0]);
        return p.every(q => Math.abs(q[0] - q[1]) < 8 && Math.abs(q[1] - q[2]) < 8) && Math.max(...g) - Math.min(...g) > 20;
      },
    };
  });
}

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-cut-'),
    EXPORTS = tmpDir('vignette-cut-exports-');
  let srv, browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1300, height: 860 } })).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    await exposeHooks(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    });
    await page.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await until(() => page.evaluate(() => !!(window.__app.libReady() && window.__app.S.cur)));
    await helpers(page);
    check('the test photo opens', await page.evaluate(() => window.__c.photo('ramp')));

    // ---- an opaque photo stays as it was; then the chip in the Masks panel ----
    let r = await page.evaluate(async () => {
      const c = window.__c;
      window.__plain = await c.out();
      await c.set([c.linear()]);
      window.__ref = await c.out(); // a mask that does nothing: the colours every cutout must keep
      const v = c.view();
      window.__app.setMode('pro');
      (await import('/js/ui/layout.js')).showMasksPanel();
      await window.__app.idle();
      let clear = 0;
      for (let i = 3; i < window.__plain.d.length; i += 4) if (window.__plain.d[i] !== 255 || window.__ref.d[i] !== 255) clear++;
      return { clear, pipe: v.clear, key: 'cut' in window.__app.P.masks[0] };
    });
    check('a mask makes nothing transparent until it is told to', r.clear === 0 && !r.pipe && !r.key, J(r));
    const chip = page.locator('#mask-cut');
    check('the Masks panel has the switch, off', (await chip.isVisible()) && (await chip.getAttribute('aria-pressed')) === 'false');
    await chip.click();
    r = await page.evaluate(async () => {
      const a = window.__app;
      await a.idle();
      return { cut: a.P.masks[0].cut, label: a.S.cur.hist[a.S.cur.hi].label, overlay: a.S.overlay, clear: window.__c.view().clear };
    });
    check(
      'the switch turns it on, as a step in the History',
      r.cut === true && /made transparent/.test(r.label) && r.clear && !r.overlay && (await chip.getAttribute('aria-pressed')) === 'true',
      J(r),
    );

    // ---- the exported pixels ----
    r = await page.evaluate(async () => {
      const c = window.__c,
        o = (window.__cut = await c.out()),
        ref = window.__ref;
      let al = 0,
        col = 0,
        inside = 0,
        outside = 0;
      for (let y = 0; y < o.h; y += 7)
        for (let x = 0; x < o.w; x++) {
          const i = (y * o.w + x) * 4,
            u = (x + 0.5) / o.w,
            want = 255 * (1 - c.w(u));
          al = Math.max(al, Math.abs(o.d[i + 3] - want));
          if (u < 0.3) inside = Math.max(inside, o.d[i + 3]);
          if (u > 0.7) outside = Math.max(outside, 255 - o.d[i + 3]);
          if (o.d[i + 3] >= 64) for (let k = 0; k < 3; k++) col = Math.max(col, Math.abs(o.d[i + k] - ref.d[i + k]));
        }
      return { al, col, inside, outside, half: o.at(0.5, 0.5), was: ref.at(0.5, 0.5) };
    });
    check('PNG: transparent where the mask selects, opaque where it does not', r.inside === 0 && r.outside === 0, J(r));
    check('PNG: the alpha follows the soft edge', r.al <= 2, J(r));
    check('PNG: half-erased pixels keep their colour, no dark or light rim', r.col <= 5, J(r));
    r = await page.evaluate(async () => {
      const c = window.__c,
        j = await c.out({ fmt: 'jpg', q: 100 }),
        o = window.__cut;
      let worst = 0;
      for (let u = 0.02; u < 1; u += 0.03) {
        const p = o.at(u, 0.4),
          q = j.at(u, 0.4);
        for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(q[k] - (255 + ((p[k] - 255) * p[3]) / 255)));
      }
      return { worst, white: j.at(0.1, 0.5), fmt: j.fmt };
    });
    check('JPEG: on white, blended along the edge', r.worst <= 4 && r.white.slice(0, 3).every(v => v >= 254), J(r));
    r = await page.evaluate(async () => {
      const c = window.__c,
        p = await c.out({ depth: 16 }),
        head = new Uint8Array(await p.blob.slice(0, 32).arrayBuffer()),
        back = await createImageBitmap(p.blob),
        k = new OffscreenCanvas(back.width, back.height),
        x = k.getContext('2d');
      x.drawImage(back, 0, 0);
      const at = u => [...x.getImageData(Math.round(u * (k.width - 1)), 450, 1, 1).data],
        o = window.__cut;
      return { bits: head[24], type: head[25], a: [0.1, 0.5, 0.9].map(at), b: [0.1, 0.5, 0.9].map(u => o.at(u, 450 / 899)) };
    });
    check(
      '16-bit PNG: the same alpha and colours',
      r.bits === 16 && r.type === 6 && r.a.every((p, i) => Math.abs(p[3] - r.b[i][3]) <= 1 && (p[3] < 64 || p.every((v, k) => Math.abs(v - r.b[i][k]) <= 4))),
      J(r),
    );
    r = await page.evaluate(async () => {
      window.__app.exportTile(300);
      const t = await window.__c.out();
      window.__app.exportTile(1536);
      return window.__c.diff(window.__cut, t);
    });
    check('a tiled export has no seams', r.same && r.al <= 1 && r.col <= 4, J(r));

    // ---- the view ----
    r = await page.evaluate(async () => {
      const c = window.__c,
        v = c.view(),
        o = await c.out({ size: { mode: 'long', long: v.w } });
      let al = 0,
        col = 0;
      if (o.w === v.w && o.h === v.h)
        for (let i = 0; i < v.cov.length; i++) {
          al = Math.max(al, Math.abs(v.cov[i] - o.d[i * 4 + 3]));
          if (v.cov[i] >= 64) for (let k = 0; k < 3; k++) col = Math.max(col, Math.abs((v.px[i * 4 + k] * 255) / v.cov[i] - o.d[i * 4 + k]));
        }
      return { al, col, view: [v.w, v.h], out: [o.w, o.h] };
    });
    check('the view and an export of its size agree', r.view.join() === r.out.join() && r.al <= 1 && r.col <= 6, J(r));
    const shot = async () => {
      await page.evaluate(() => window.__app.idle());
      const png = (await page.screenshot()).toString('base64');
      return page.evaluate(async b64 => {
        const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob()),
          c = new OffscreenCanvas(im.width, im.height),
          x = c.getContext('2d'),
          v = document.querySelector('#view').getBoundingClientRect(),
          q = window.__app.viewRect(),
          k = im.width / innerWidth;
        x.drawImage(im, 0, 0);
        const row = (u0, u1) => {
          const d = x.getImageData(
              Math.round((v.left + q[0] + u0 * q[2]) * k),
              Math.round((v.top + q[1] + 0.3 * q[3]) * k),
              Math.round((u1 - u0) * q[2] * k),
              1,
            ).data,
            p = [];
          for (let i = 0; i < d.length; i += 4) p.push([d[i], d[i + 1], d[i + 2]]);
          const spread = Math.max(...p.map(e => Math.max(...e) - Math.min(...e))),
            g = p.map(e => e[0]);
          return { grey: spread < 8, checks: spread < 8 && Math.max(...g) - Math.min(...g) > 20 };
        };
        return { cut: row(0.05, 0.25), kept: row(0.75, 0.95) };
      }, png);
    };
    r = await shot();
    check('the view shows checks where it is transparent', r.cut.checks && !r.kept.grey, J(r));
    await page.evaluate(() => {
      window.__app.S.before = true;
      return window.__c.draw();
    });
    r = await shot();
    check('Before shows the photo whole', !r.cut.grey && !r.kept.grey, J(r));
    r = await page.evaluate(async () => {
      window.__app.S.before = false;
      window.__app.S.overlay = true;
      await window.__c.draw();
      const strip = await new Promise(res => {
          const t0 = Date.now(),
            t = () => {
              const cv = window.__app.S.cur.thumb,
                look = document.querySelector('button.look[data-look] canvas'),
                ok = [cv, look].map(k => !!k && !!k.width && window.__c.checks(k, 0.02, 0.28, 0.5));
              if ((ok[0] && ok[1]) || Date.now() - t0 > 15000) res(ok);
              else setTimeout(t, 200);
            };
          t();
        }),
        lib = await window.__app.libCanvas(window.__app.S.cur, window.__app.P, 360);
      return { strip, lib: window.__c.checks(lib, 0.02, 0.28, 0.5) };
    });
    check('the filmstrip, the Look previews and the library tile show checks too', r.strip[0] && r.strip[1] && r.lib, J(r));
    r = await shot();
    check('the red overlay still shows over what is transparent', !r.cut.grey, J(r));
    await page.evaluate(() => {
      window.__app.S.overlay = false;
      return window.__c.draw();
    });

    // ---- the mask's own settings and its group ----
    r = await page.evaluate(async () => {
      const c = window.__c,
        A = async (masks, layers) => {
          await c.set(masks, layers);
          const o = await c.out({ size: { mode: 'long', long: 600 } });
          return [0.1, 0.9].map(u => o.at(u, 0.5)[3]);
        },
        box = (u, op) => c.newMask('radial', { c: [u, 0.5], r: [0.2, 0.2], feather: 5, ...(op ? { op } : {}) });
      return {
        invert: await A([c.linear({ cut: true, invert: true })]),
        amount: await A([c.linear({ cut: true, opacity: 40 })]),
        hidden: await A([c.linear({ cut: true, on: false })]),
        sub: await A([c.linear({ cut: true }), box(0.1, 'sub')]),
        add: await A([c.linear({ cut: true }), box(0.9, 'add')]),
        int: await A([c.linear({ cut: true }), box(0.9, 'int')]),
        combined: await A([c.linear(), Object.assign(box(0.9, 'add'), { cut: true })]),
        two: await A([c.linear({ cut: true }), Object.assign(box(0.9), { cut: true })]),
        layer: await A([c.linear({ cut: true, layer: 1 })], [c.shape({ w: 0.01, h: 0.01 })]),
      };
    });
    const want = {
      invert: [255, 0],
      amount: [153, 255],
      hidden: [255, 255],
      sub: [255, 255],
      add: [0, 0],
      int: [255, 255],
      combined: [255, 255],
      two: [0, 0],
      layer: [255, 255],
    };
    for (const k in want)
      check(
        'mask settings: ' + k,
        r[k].every((v, i) => Math.abs(v - want[k][i]) <= 2),
        J(r[k]) + ' want ' + J(want[k]),
      );

    // ---- layers ----
    r = await page.evaluate(async () => {
      const c = window.__c,
        S = [0xc0, 0x30, 0x20],
        lin = v => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4),
        enc = v => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
      await c.set([c.linear({ cut: true })], [c.shape({ blend: 'behind' })]);
      const o = await c.out();
      let worst = 0,
        al = 255;
      for (let u = 0.02; u < 1; u += 0.02) {
        const p = o.at(u, 0.5),
          f = window.__ref.at(u, 0.5),
          k = window.__cut.at(u, 0.5)[3] / 255;
        al = Math.min(al, p[3]);
        for (let i = 0; i < 3; i++) worst = Math.max(worst, Math.abs(p[i] - enc(lin(f[i]) * k + lin(S[i]) * (1 - k))));
      }
      await c.set([c.linear({ cut: true })], [c.shape({ x: 0.1, w: 0.1, h: 0.1 }), c.shape({ id: 2, x: 0.9, w: 0.1, h: 0.1, opacity: 50 })]);
      const over = await c.out();
      return {
        worst,
        al,
        behind: o.at(0.1, 0.5),
        over: over.at(0.1, 0.5),
        beside: over.at(0.1, 0.1),
        photo: over.at(0.9, 0.5),
        opaque: await (async () => {
          await c.set([], [c.shape({ blend: 'behind' })]);
          return c.diff(window.__plain, await c.out());
        })(),
      };
    });
    check('a layer behind fills the gap, and blends along the soft edge', r.al === 255 && r.worst <= 6, J(r));
    check(
      'a layer over the gap is opaque, and beside it the photo stays transparent',
      r.over[3] === 255 && r.over[0] > 180 && r.over[1] < 60 && r.beside[3] === 0,
      J(r),
    );
    check('a layer behind an opaque photo does not show', r.opaque.al === 0 && r.opaque.col <= 2, J(r.opaque));

    // ---- undo, copies, and the library ----
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        A = async () => (await c.out({ size: { mode: 'long', long: 300 } })).at(0.1, 0.5)[3];
      await c.set([c.linear()]);
      const m = await import('/js/ui/masks.js');
      m.setCut(a.P.masks[0], true);
      const on = await A();
      a.undo();
      const un = await A();
      await a.idle();
      const view = c.view().clear;
      a.redo();
      const re = await A(),
        code = a.recipeCode(a.P);
      a.undo();
      a.applyCode(code);
      return { on, un, view, re, code: await A(), saved: !!a.S.cur.dbid };
    });
    check(
      'undo brings the photo back, redo and a recipe code make it transparent again',
      r.on === 0 && r.un === 255 && !r.view && r.re === 0 && r.code === 0,
      J(r),
    );
    await sleep(1500);
    await page.reload({ waitUntil: 'load' });
    await until(() => page.evaluate(() => !!(window.__app.libReady() && window.__app.S.cur && window.__app.S.cur.name === 'ramp' && window.__app.S.cur.src)));
    await helpers(page);
    r = await page.evaluate(async () => {
      await window.__app.idle();
      const o = await window.__c.out();
      return { name: window.__app.S.cur.name, masks: window.__app.P.masks.map(m => [m.type, m.cut]), a: [0.1, 0.9].map(u => o.at(u, 0.5)[3]) };
    });
    check('it is still transparent after a reload', r.name === 'ramp' && r.a[0] === 0 && r.a[1] === 255, J(r));

    // ---- a painted mask, on a photo that is not the open one ----
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        was = a.S.cur,
        ras = new Uint8Array(a.MASK_RES ** 2);
      for (let i = 0; i < ras.length; i++) if (i % a.MASK_RES < a.MASK_RES * 0.4) ras[i] = 255;
      await c.set([c.newMask('brush', { raster: ras, cut: true })]);
      await c.photo('other');
      const lib = await a.libCanvas(was, was.P, 360);
      return { lib: c.checks(lib, 0.02, 0.35, 0.5), cur: a.S.cur.name, clear: c.view().clear };
    });
    check('the library tile of a photo that is not open shows its painted cutout', r.lib && r.cur === 'other' && !r.clear, J(r));

    // ---- a transparent original, cut further ----
    r = await page.evaluate(async () => {
      const c = window.__c;
      await c.photo('faint', (u, v) => (v < 0.5 ? 255 : 128));
      await c.set([c.linear()]);
      const ref = await c.out();
      await c.set([c.linear({ cut: true })]);
      const o = await c.out(),
        p = [0.45, 0.5, 0.6, 0.9].map(u => [o.at(u, 0.75), ref.at(u, 0.75), 255 * (1 - c.w(u))]);
      return { p, gone: o.at(0.1, 0.75)[3] };
    });
    check(
      'a transparent original keeps its own alpha and colour under the cut',
      r.gone === 0 && r.p.every(([o, f, k]) => Math.abs(o[3] - (k * 128) / 255) <= 2 && (o[3] < 40 || [0, 1, 2].every(i => Math.abs(o[i] - f[i]) <= 8))),
      J(r),
    );

    // ---- Sky and Subject, and the agent's tools ----
    r = await page.evaluate(async () => {
      const a = window.__app;
      await a.openFiles([new File([await (await fetch('/samples/portrait.jpg')).blob()], 'person.jpg', { type: 'image/jpeg' })]);
      for (let i = 0; i < 100 && a.S.cur.name !== 'person'; i++) await new Promise(r => setTimeout(r, 100));
      await a.idle();
      const T = Object.fromEntries(window.__vignetteAgent.tools().map(t => [t.name, i => t.execute(i).catch(e => ({ error: e.message }))])),
        added = await T.add_mask({ type: 'subject', invert: true, make_transparent: true }),
        m = a.P.masks[0],
        soft = a.subjectMask(a.S.cur, { feather: 15 }).raster,
        part = ras => ras.reduce((n, v) => n + (v > 12 && v < 243 ? 1 : 0), 0),
        o = await window.__c.out(),
        state = (await T.get_photo_state()).masks[0],
        stats = window.__vignetteAgent.state().rendered_result;
      const off = await T.update_mask({ index: 0, make_transparent: false }),
        whole = (await window.__c.out()).at(0.05, 0.05)[3];
      a.P.masks.push(window.__c.linear({ op: 'add' }), window.__c.linear({ layer: 1 }));
      const comb = await T.update_mask({ index: 1, make_transparent: true }),
        lay = await T.update_mask({ index: 2, make_transparent: true });
      return {
        added,
        soft: part(soft),
        edge: part(m.raster),
        face: o.at(0.52, 0.27),
        corner: o.at(0.05, 0.05),
        state: state.make_transparent,
        dark: stats.clipped_shadows_percent,
        off,
        whole,
        comb,
        lay,
      };
    });
    check('an agent removes a background with add_mask', r.added.make_transparent && r.face[3] === 255 && r.corner[3] === 0 && r.state === true, J(r));
    check('the cutout follows the edge more closely than the soft mask', r.edge < r.soft * 0.7, r.edge + ' of ' + r.soft + ' part-selected pixels');
    check('the tone statistics leave out what is transparent', r.dark < 20, J(r.dark));
    check(
      'update_mask turns it off again, and refuses combined and layer masks',
      r.off.make_transparent === false && r.whole === 255 && /combined/.test(r.comb.error) && /layer/.test(r.lay.error),
      J(r),
    );
    r = await page.evaluate(async () => {
      const c = window.__c,
        { setCut } = await import('/js/ui/masks.js'),
        { refineSel } = await import('/js/ui/refine.js'),
        soft = () => c.newMask('subject', { raster: window.__app.subjectMask(window.__app.S.cur, { feather: 15 }).raster, feather: 15 });
      await c.set([soft()]);
      refineSel();
      const m = window.__app.P.masks[0],
        mine = m.raster;
      setCut(m, true);
      const kept = m.raster === mine && m.feather === 15;
      await c.set([soft()]);
      const n = window.__app.P.masks[0],
        was = n.raster;
      setCut(n, true);
      return { kept, other: n.raster !== was && n.feather === 0 };
    });
    check('an edge refined by hand is left alone, an untouched one is tightened', r.kept && r.other, J(r));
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
