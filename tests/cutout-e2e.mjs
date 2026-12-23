// "Make transparent" in the browser: a mask that erases the photo to alpha. The exported pixels are checked against the mask's
// own maths (alpha inside, outside and along a soft edge) and against the same photo uncut (its colours are kept at half
// alpha), then JPEG on white, 16-bit PNG, a tiled export, the view against the export, Before, layers over and behind the
// gap, groups, hidden and layer masks, a transparent original, undo, a reload, tiles and thumbnails, and the agent's tools.
// Then Copy to layer and Cut to layer: nothing changes in place (view and export, with every kind of mask group, geometry and
// correction), and a moved piece carries its shape and leaves the photo whole, or a hole.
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
      // the largest difference in alpha and, where alpha is at least a quarter, in colour; seen: the colour's times its alpha, as
      // it shows, since dividing by a low alpha makes more of a rounding
      diff(x, y) {
        let al = 0,
          col = 0,
          seen = 0,
          sum = 0;
        for (let i = 0; i < x.d.length; i += 4) {
          for (let c = 0; c < 4; c++) sum += Math.abs(x.d[i + c] - y.d[i + c]);
          al = Math.max(al, Math.abs(x.d[i + 3] - y.d[i + 3]));
          if (x.d[i + 3] >= 64)
            for (let c = 0; c < 3; c++) {
              const d = Math.abs(x.d[i + c] - y.d[i + c]);
              col = Math.max(col, d);
              seen = Math.max(seen, (d * x.d[i + 3]) / 255);
            }
        }
        return { al, col, seen: +seen.toFixed(2), mean: +(sum / x.d.length).toFixed(3), same: x.d.length === y.d.length };
      },
      // how far a copy in place changes the export and the view, with these masks on the open photo
      async inPlace(masks, size) {
        const c = this;
        await c.set(masks);
        const e0 = await c.out(size),
          v0 = c.view(),
          r = await (await import('/js/ui/layers-panel.js')).selectionToLayer(0);
        await c.draw();
        const e1 = await c.out(size),
          v1 = c.view(),
          d = c.diff(e0, e1);
        let view = 0,
          hard = 0; // in alpha, where the photo is whole or gone: a half-erased pixel is thicker under its own copy
        for (let i = 3; i < e0.d.length; i += 4) if (e0.d[i] === 0 || e0.d[i] === 255) hard = Math.max(hard, Math.abs(e0.d[i] - e1.d[i]));
        // a transparent view is matted, so there the export alone tells
        if (!v0.clear) for (let i = 0; i < v0.px.length; i++) view = Math.max(view, Math.abs(v0.px[i] - v1.px[i]));
        return { ok: !!r.layer, why: r.why, al: hard, col: d.col, same: d.same, view, seen: d.seen, mean: d.mean, layers: a.P.layers.length };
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

    // ---- a balanced set, a frame, and the Before side ----
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        { setMeasure } = await import('/js/ui/set.js'),
        o = {};
      await c.photo('set');
      // what is kept, measured on its own: from the uncut picture, each column by how much of it the mask leaves
      await c.set([c.linear()]);
      const ref = await c.out({ size: { mode: 'long', long: 96 } });
      let y = 0,
        w = 0,
        n = 0;
      for (let i = 0; i < ref.d.length; i += 4) {
        const k = 1 - c.w((((i / 4) % ref.w) + 0.5) / ref.w);
        y += k * (0.2126 * ref.d[i] + 0.7152 * ref.d[i + 1] + 0.0722 * ref.d[i + 2]);
        w += k * (ref.d[i] - ref.d[i + 2]);
        n += k;
      }
      o.want = [y / n, w / n];
      await c.set([c.linear({ cut: true })]);
      o.got = await setMeasure(a.S.cur, a.P);
      await c.set([c.linear({ cut: true, p0: [2, 0.5], p1: [3, 0.5] })]); // all of it erased
      o.none = await setMeasure(a.S.cur, a.P);
      return o;
    });
    check('balancing a set measures only what is kept', r.got.every((v, i) => Math.abs(v - r.want[i]) <= 3) && r.none.every(v => Number.isFinite(v)), J(r));
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        { frameLayout } = await import('/js/core/frame-layout.js'),
        o = {};
      await c.set([c.linear({ cut: true })]);
      const was = { ...a.P.frame };
      for (const style of ['white', 'rounded', 'ticket']) {
        Object.assign(a.P.frame, { style, size: 8 });
        await c.draw();
        const L = frameLayout(1200, 900, a.P.frame),
          png = await c.out({ frame: true }),
          jpg = await c.out({ frame: true, fmt: 'jpg', q: 100 }),
          at = (e, u, v) => e.at((L.x + u * L.w) / L.W, (L.y + v * L.h) / L.H);
        // the kept side's corner: the paper meets the photo there with no see-through line
        let seam = 255;
        for (let y = -6; y < 60; y++)
          for (let x = -60; x < 6; x++) seam = Math.min(seam, png.d[(Math.round(L.y + y) * png.w + Math.round(L.x + L.w + x)) * 4 + 3]);
        o[style] = { gone: at(png, 0.1, 0.5), kept: at(png, 0.9, 0.5), paper: png.at(0.5, (L.y * 0.5) / L.H), jpg: at(jpg, 0.1, 0.5), seam };
      }
      Object.assign(a.P.frame, was);
      await c.draw();
      return o;
    });
    for (const k in r)
      check(
        'a framed PNG is transparent where the photo is, not paper: ' + k,
        r[k].gone[3] === 0 && r[k].kept[3] === 255 && r[k].paper[3] === 255 && r[k].seam === 255 && r[k].jpg.slice(0, 3).every(v => v >= 254),
        J(r[k]),
      );
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        { mainPipe: p, invalidate } = await import('/js/app/render.js'),
        { E } = await import('/js/app/gl.js'),
        gl = E.gl,
        before = () => {
          const px = new Uint8Array(p.w * p.h * 4);
          gl.bindFramebuffer(gl.FRAMEBUFFER, p.bfin.fbo);
          gl.readPixels(0, 0, p.w, p.h, gl.RGBA, gl.UNSIGNED_BYTE, px);
          return px;
        },
        far = (x, y) => x.reduce((m, v, i) => Math.max(m, Math.abs(v - y[i])), 0);
      await c.set([]);
      a.P.exposure = 0.5;
      // the histogram is read, a frame is shown, then the framing changes: the order a drag of the straighten slider gives.
      // A few times, as a thumbnail made in between hides the fault (its LUT upload takes the texture unit)
      const o = { moved: 255, errs: 0 };
      await new Promise(r => setTimeout(r, 1500));
      invalidate(0);
      await a.idle();
      for (let k = 0; k < 4; k++) {
        const was = before();
        while (gl.getError());
        E.readSmall(p);
        E.view(p, [0, 0, 1, 1], { split: 0.5, bg: 0 });
        a.P.geo.flipH = !a.P.geo.flipH;
        invalidate(0);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        o.moved = Math.min(o.moved, far(was, before()));
        if (gl.getError()) o.errs++;
        await a.idle();
      }
      a.P.exposure = 0;
      await c.draw();
      return o;
    });
    check('Before follows the framing after the histogram was read', r.moved > 20 && !r.errs, J(r));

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

    // nearly clear pixels beside opaque ones, with the colours shifted by the fringe correction: a bright red lands on an
    // alpha of 1/255, and dividing by it must not give more than white (a half float overflows, and a blur spreads that)
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        { mainPipe: p } = await import('/js/app/render.js'),
        { E } = await import('/js/app/gl.js'),
        gl = E.gl,
        top = t => {
          const px = new Float32Array(t.w * t.h * 4);
          gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
          gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.FLOAT, px);
          let m = 0;
          for (let i = 0; i < px.length; i++) if (i % 4 < 3 && !(px[i] <= m)) m = Number.isFinite(px[i]) ? px[i] : 1e9;
          return m;
        };
      await c.photo('fringe', u => ((u * 40) & 1 ? 255 : 1));
      if (!E.float) return { cut: 0, behind: 0, skipped: true };
      a.P.ca = 100;
      await c.set([c.linear({ cut: true })]);
      const cut = top(p.LC);
      await c.set([], [c.shape({ blend: 'behind' })]);
      const behind = top(p.LY0);
      a.P.ca = 0;
      await c.set([]);
      return { cut, behind };
    });
    check('a nearly clear pixel is never brighter than white under a cut', r.cut <= 1.001, J(r));
    check('nor over a layer behind the photo', r.behind <= 1.001, J(r));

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
        stats = window.__vignetteAgent.state().rendered_result,
        edge = part(m.raster); // while it cuts: turned off, the soft edge comes back
      const off = await T.update_mask({ index: 0, make_transparent: false }),
        whole = (await window.__c.out()).at(0.05, 0.05)[3];
      a.P.masks.push(window.__c.linear({ op: 'add' }), window.__c.linear({ layer: 1 }));
      const comb = await T.update_mask({ index: 1, make_transparent: true }),
        lay = await T.update_mask({ index: 2, make_transparent: true });
      return {
        added,
        soft: part(soft),
        edge,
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
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        { setCut } = await import('/js/ui/masks.js'),
        { refineSel } = await import('/js/ui/refine.js'),
        { sanitizeMask } = await import('/js/core/model.js'),
        same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]),
        T = Object.fromEntries(window.__vignetteAgent.tools().map(t => [t.name, i => t.execute(i)])),
        ras = a.subjectMask(a.S.cur).raster,
        fresh = async () => {
          await c.set([c.newMask('subject', { raster: ras })]);
          return a.P.masks[0];
        },
        back = m => m.feather === 15 && same(m.raster, ras) && !m.cut,
        o = {};
      let m = await fresh();
      setCut(m, true);
      o.hard = m.feather === 0 && !same(m.raster, ras);
      o.kept = sanitizeMask(JSON.parse(JSON.stringify(m, (k, v) => (k === 'raster' ? undefined : v)))).softFeather;
      setCut(m, false);
      o.chip = back(m);
      m = await fresh();
      await T.update_mask({ index: 0, make_transparent: true });
      await T.update_mask({ index: 0, make_transparent: false });
      o.tool = back(a.P.masks[0]);
      m = await fresh();
      await (await import('/js/ui/layers-panel.js')).selectionToLayer(0, { cut: true });
      o.lifted = m.cut === true && m.feather === 0;
      setCut(m, false);
      o.toLayer = back(m);
      m = await fresh();
      setCut(m, true);
      refineSel();
      const mine = m.raster;
      setCut(m, false);
      o.mine = m.raster === mine && m.feather === 0;
      return o;
    });
    check('turned off again, an untouched mask gets its soft edge back', r.hard && r.kept === 15 && r.chip && r.tool && r.lifted && r.toLayer, J(r));
    check('and one refined while it was transparent keeps the refined edge', r.mine, J(r));

    // ---- pointing at something and asking for it to be erased ----
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        { pointDone } = await import('/js/ui/assist.js'),
        point = async o => {
          await c.set([c.newMask('radial', { c: [0.2, 0.2], r: [0.1, 0.1], name: 'Where you pointed', ...o })]);
          a.S.pointMask = a.P.masks[0];
          return a.P.masks[0];
        },
        o = {};
      await point();
      pointDone();
      o.unused = a.P.masks.length;
      let m = await point({ cut: true });
      pointDone();
      o.cut = a.P.masks.includes(m);
      m = await point({ cut: true });
      a.S.pointArm = true;
      return o;
    });
    const face = await page.evaluate(() => {
      const v = document.querySelector('#view').getBoundingClientRect(),
        q = window.__app.viewRect();
      return [v.left + q[0] + 0.52 * q[2], v.top + q[1] + 0.27 * q[3]];
    });
    await page.mouse.click(face[0], face[1]);
    await until(() => page.evaluate(() => window.__app.P.masks.some(m => m.grown && m.refined)), 10000);
    r.next = await page.evaluate(() => window.__app.P.masks.map(m => !!m.cut));
    check('a pointed mask made transparent is kept, an unused one is dropped', r.unused === 0 && r.cut, J(r));
    check('pointing at something else keeps it too', r.next.length === 2 && r.next[0] && !r.next[1], J(r));

    // ---- Copy to layer and Cut to layer ----
    await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        { selectionToLayer } = await import('/js/ui/layers-panel.js');
      Object.assign(c, {
        ring: o => c.newMask('radial', { c: [0.3, 0.4], r: [0.25, 0.25], feather: 40, ...o }),
        lift: (o, i = 0) => selectionToLayer(i, o),
      });
      await c.photo('piece');
      Object.assign(a.P, { exposure: 0.5, contrast: 25, saturation: 20, clarity: 20, sharpen: 40 });
      a.S.mode = 'pro';
    });
    // 8 bits a channel in the piece, then the develop: a few levels at worst along a soft edge, a fraction of one over all
    // al: one level for alpha beside another cutout, where a value can sit right on the rounding edge between 254 and 255, and the
    // layer pass keeps it as a half float (an eighth of a level there): four pixels of the picture tip over on Mesa's llvmpipe
    const still = (what, q, al = 0) =>
      check('a copy in place changes nothing: ' + what, q.ok && q.same && q.al <= al && q.seen <= 5 && q.view <= 5 && q.mean <= 0.5, J(q));
    still('a soft mask, over a developed photo', await page.evaluate(() => window.__c.inPlace([window.__c.ring()])));
    r = await page.evaluate(async () => {
      const c = window.__c,
        a = window.__app,
        box = (u, op, o) => c.newMask('radial', { c: [u, 0.5], r: [0.15, 0.2], feather: 5, ...(op ? { op } : {}), ...o }),
        q = {};
      q['add, subtract and a hidden part'] = await c.inPlace([c.ring(), box(0.5, 'add'), box(0.2, 'sub'), box(0.8, 'add', { on: false })]);
      q['intersect'] = await c.inPlace([c.ring(), box(0.35, 'int')]);
      q['inverted, at half its amount'] = await c.inPlace([c.ring({ invert: true, opacity: 50 })]);
      q['a luminance range'] = await c.inPlace([c.newMask('lum', { lo: 55, hi: 100, smooth: 20 })]);
      q['a colour range'] = await c.inPlace([c.newMask('color', { lab: [0.65, 0.03, 0.06], tol: 25 })]);
      q['beside another cutout'] = await c.inPlace([c.ring(), box(0.45, '', { cut: true })]);
      a.P.spots = [{ x: 0.3, y: 0.4, r: 0.05, dx: 0.3, dy: 0.2, g: 1 }];
      Object.assign(a.P, { deblock: 60, halo: 40, lensVig: 30, defringeP: 30 });
      q['heal, clean-ups and lens vignetting'] = await c.inPlace([c.ring()]);
      return q;
    });
    for (const k in r) still(k, r[k], k === 'beside another cutout' ? 1 : 0);
    r = await page.evaluate(async () => {
      const c = window.__c,
        g = window.__app.P.geo,
        was = JSON.parse(J(g)),
        q = {};
      function J(v) {
        return JSON.stringify(v);
      }
      const crop = [0.1, 0.15, 0.6, 0.55];
      Object.assign(g, { angle: 6, crop, aspect: 'free' });
      q['cropped and straightened'] = await c.inPlace([c.ring()]);
      window.__app.P.lensDist = 60;
      q['cropped and straightened, with lens distortion'] = await c.inPlace([c.ring()]);
      Object.assign(g, { rot: 1, flipH: true });
      q['turned and flipped too'] = await c.inPlace([c.ring()]);
      Object.assign(window.__app.P, { lensDist: 0, ca: 60 });
      q['turned, with a colour fringing correction'] = await c.inPlace([c.ring()]);
      // out to the corners, where the fringing correction is largest
      Object.assign(window.__app.P, { lensDist: 30, ca: 100 });
      q['turned, with lens distortion and a colour fringing correction'] = await c.inPlace([c.newMask('lum', { lo: 0, hi: 100, smooth: 0 })]);
      Object.assign(window.__app.P, { lensDist: 0, ca: 0 });
      Object.assign(g, was, { perspV: 30, perspH: -20 });
      q['perspective'] = await c.inPlace([c.ring()]);
      Object.assign(g, was);
      return q;
    });
    for (const k in r) still(k, r[k]);

    // far outside a tight crop the lens correction must not turn back and mirror the photo: its blue only grows to the right
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        g = a.P.geo,
        was = JSON.parse(JSON.stringify(g)),
        { dbGet } = await import('/js/app/library.js');
      Object.assign(g, { crop: [0.35, 0.35, 0.3, 0.3], aspect: 'free' });
      const row = async () => {
        await c.set([c.newMask('lum', { lo: 0, hi: 100, smooth: 0 })]);
        const { layer: L } = await c.lift(),
          b = await createImageBitmap(await dbGet('blobs', L.src)),
          x = new OffscreenCanvas(b.width, b.height).getContext('2d');
        x.drawImage(b, 0, 0);
        const d = x.getImageData(0, b.height >> 1, b.width, 1).data;
        let back = 0,
          top = 0;
        for (let i = 0; i < d.length; i += 4) {
          back = Math.max(back, top - d[i + 2]);
          top = Math.max(top, d[i + 2]);
        }
        return { w: b.width, back, range: top - d[2] };
      };
      a.P.lensDist = 0;
      const plain = await row();
      a.P.lensDist = 100;
      const bent = await row();
      a.P.lensDist = 0;
      Object.assign(g, was);
      return { plain, bent };
    });
    check('lens distortion mirrors nothing outside a tight crop', r.plain.back <= 2 && r.bent.back <= 2 && r.bent.w > 1100 && r.bent.range > 40, J(r));

    // a moved copy, on the photo as it was
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c;
      a.applyCode(a.recipeCode({ ...a.DEF }));
      await c.set([c.ring({ feather: 10 })]);
      const ref = await c.out(),
        steps = a.S.cur.hist.length,
        { layer: L } = await c.lift(),
        added = a.S.cur.hist.length - steps,
        sel = a.S.layerSel === L.id;
      L.x += 0.35;
      L.y += 0.2;
      await c.draw();
      const o = await c.out(),
        far = (p, q) => Math.max(...p.map((v, i) => Math.abs(v - q[i])));
      let inside = 0,
        beside = 0;
      // round the circle: in photo heights from its middle
      for (let t = 0; t < 6.28; t += 0.4) {
        const at = (k, du, dv) => [0.3 + du + (Math.cos(t) * k * 0.25 * 900) / 1200, 0.4 + dv + Math.sin(t) * k * 0.25];
        for (const k of [0.2, 0.5, 0.8]) inside = Math.max(inside, far(o.at(...at(k, 0.35, 0.2)), ref.at(...at(k, 0, 0))));
        beside = Math.max(beside, far(o.at(...at(1.08, 0.35, 0.2)), ref.at(...at(1.08, 0.35, 0.2))));
      }
      return { inside, beside, was: far(o.at(0.3, 0.4), ref.at(0.3, 0.4)), added, sel, masks: a.P.masks.length, label: a.S.cur.hist[a.S.cur.hi].label };
    });
    check('a moved copy carries its own shape and leaves the photo whole', r.inside <= 11 && r.beside <= 2 && r.was === 0, J(r));
    check('a copy is one step, and the new layer is selected', r.added === 1 && r.sel && r.masks === 1 && /^Copy to layer/.test(r.label), J(r));

    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c;
      await c.set([c.ring()], [c.shape({ x: 0.9, y: 0.9, w: 0.1, h: 0.1 })]);
      const ref = await c.out(),
        steps = a.S.cur.hist.length;
      const { layer: L } = await c.lift({ cut: true });
      await c.draw();
      const put = await c.out(),
        first = a.P.layers.indexOf(L) === 0,
        cut = a.P.masks[0].cut,
        added = a.S.cur.hist.length - steps;
      L.on = false;
      await c.draw();
      const hole = await c.out();
      L.on = true;
      let soft = 0,
        col = 0;
      for (let i = 0; i < ref.d.length; i += 4) {
        const k = hole.d[i + 3] / 255;
        soft = Math.max(soft, Math.abs(put.d[i + 3] - 255 * (k + (1 - k) ** 2)));
        if (put.d[i + 3] > 64) for (let j = 0; j < 3; j++) col = Math.max(col, Math.abs(put.d[i + j] - ref.d[i + j]));
      }
      L.x += 0.4;
      await c.draw();
      const moved = await c.out();
      a.commit('moved');
      a.undo();
      const back = a.P.layers.length;
      a.undo();
      await a.idle();
      const un = c.diff(ref, await c.out()),
        state = [a.P.layers.length, !!a.P.masks[0].cut];
      a.redo();
      await a.idle();
      const re = c.diff(put, await c.out());
      a.redo();
      await a.idle();
      window.__moved = moved;
      return { first, cut, added, soft, col, mid: put.at(0.3, 0.4), hole: moved.at(0.3, 0.4)[3], there: moved.at(0.7, 0.4)[3], back, un, state, re };
    });
    check(
      'a cut makes the photo transparent there, under the other layers and as one step',
      r.first && r.cut === true && r.added === 1 && r.mid[3] === 255,
      J(r),
    );
    check('a cut in place keeps the colours, and only the soft edge is thinner', r.soft <= 3 && r.col <= 5, J(r));
    check('a moved cut leaves a hole', r.hole === 0 && r.there === 255, J(r));
    check(
      'undo takes a cut back whole, redo does it again',
      r.back === 2 && r.state.join() === '1,false' && r.un.al === 0 && r.un.col === 0 && r.re.al === 0 && r.re.col === 0,
      J(r),
    );
    const kept = await page.evaluate(() => [...window.__moved.at(0.7, 0.4), window.__moved.at(0.3, 0.4)[3]]);
    await sleep(1500);
    await page.reload({ waitUntil: 'load' });
    await until(() => page.evaluate(() => !!(window.__app.libReady() && window.__app.S.cur && window.__app.S.cur.name === 'piece' && window.__app.S.cur.src)));
    await helpers(page);
    r = await page.evaluate(async () => {
      await window.__app.idle();
      const o = await window.__c.out(),
        L = window.__app.P.layers[0];
      return { px: [...o.at(0.7, 0.4), o.at(0.3, 0.4)[3]], piece: L.piece, x: L.x };
    });
    check('a moved cut is the same after a reload', r.piece === true && r.px.join() === kept.join(), J(r) + ' was ' + J(kept));

    // ---- what gives no layer, and what happens meanwhile ----
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        { selectionToLayer } = await import('/js/ui/layers-panel.js'),
        ring = o => c.newMask('radial', { c: [0.3, 0.4], r: [0.25, 0.25], ...o }),
        none = async (masks, layers, cut) => {
          await c.set(masks, layers);
          const n = a.S.cur.hist.length,
            l = a.P.layers.length,
            q = await selectionToLayer(0, { cut });
          return !q.layer && a.P.layers.length === l && a.S.cur.hist.length === n && !a.P.masks[0]?.cut ? q.why : 'made a layer or a step';
        },
        empty = await none([c.newMask('brush', { raster: new Uint8Array(a.MASK_RES ** 2) })], [], true),
        hidden = await none([ring({ on: false })]),
        layers = await none([ring({ layer: 1 })], [c.shape()]),
        nothing = await none([]);
      await c.set([ring()]);
      const two = await Promise.all([selectionToLayer(0), selectionToLayer(0)]),
        twice = [two.filter(q => q.layer).length, a.P.layers.length];
      await c.set([ring()]);
      const edit = selectionToLayer(0, { cut: true });
      a.P.masks[0].invert = true;
      const edited = [(await edit).why, a.P.layers.length, !!a.P.masks[0].cut];
      const was = a.S.cur;
      await c.photo('next');
      const next = a.S.imgs.indexOf(a.S.cur);
      a.selectImage(a.S.imgs.indexOf(was));
      await c.set([ring()]);
      const going = selectionToLayer(0, { cut: true });
      a.selectImage(next);
      const gone = await going;
      return {
        empty,
        hidden,
        layers,
        nothing,
        twice,
        edited,
        gone: gone.why,
        next: [a.S.cur.name, a.P.layers.length, a.P.masks.length],
        left: [was.P.layers.length, !!was.P.masks[0].cut],
      };
    });
    check(
      'an empty, hidden or layer mask gives a message and no layer',
      /empty/.test(r.empty) && /hidden/.test(r.hidden) && /shapes a layer/.test(r.layers) && /Select a mask/.test(r.nothing),
      J(r),
    );
    check('a double click makes one layer', r.twice.join() === '1,1', J(r.twice));
    check('a mask changed meanwhile is not cut', /changed/.test(r.edited[0]) && r.edited[1] === 0 && !r.edited[2], J(r.edited));
    check('opening another photo meanwhile changes neither', /another photo/.test(r.gone) && r.next.join() === 'next,0,0' && r.left.join() === '0,false', J(r));

    // the mask goes while the piece is made: a copy does not need it, a cut does
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        { selectionToLayer } = await import('/js/ui/layers-panel.js'),
        go = async cut => {
          await c.set([c.newMask('radial', { c: [0.3, 0.4], r: [0.25, 0.25], name: 'Ring' })]);
          const p = selectionToLayer(0, { cut });
          a.P.masks.splice(0);
          const q = await p;
          return [!!q.layer, a.P.layers.length, q.why, a.S.cur.hist[a.S.cur.hi].label];
        };
      return { copy: await go(false), cut: await go(true) };
    });
    check(
      'a mask deleted meanwhile: the copy is still made, the cut is not',
      r.copy[0] && r.copy[1] === 1 && r.copy[3] === 'Copy to layer: Ring' && !r.cut[0] && r.cut[1] === 0 && /changed/.test(r.cut[2]),
      J(r),
    );

    // ---- the buttons, then an agent, on photos of other kinds ----
    await page.evaluate(async () => {
      const c = window.__c;
      await c.photo('faint2', (u, v) => (v < 0.4 ? 255 : 128));
      window.__app.setMode('pro');
      (await import('/js/ui/layout.js')).showMasksPanel();
      await c.set([c.newMask('radial', { c: [0.3, 0.4], r: [0.25, 0.25], feather: 40 })]);
      window.__a0 = await c.out();
    });
    const copyB = page.locator('#mask-copy');
    check('the Masks panel offers both', (await copyB.isVisible()) && (await page.locator('#mask-cut-layer').isVisible()));
    await copyB.click();
    await until(() => page.evaluate(() => window.__app.P.layers.length === 1));
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c;
      await a.idle();
      const o = await c.out();
      let more = 0,
        col = 0;
      for (let i = 0; i < o.d.length; i += 4) {
        more = Math.max(more, window.__a0.d[i + 3] - o.d[i + 3]);
        for (let j = 0; j < 3; j++) col = Math.max(col, Math.abs(o.d[i + j] - window.__a0.d[i + j]));
      }
      return {
        more,
        col,
        thick: o.at(0.3, 0.42)[3],
        tool: a.S.tool,
        name: a.P.layers[0].name,
        shown: !!document.querySelector('#layer-list .li.on[data-layer="1"]')?.offsetParent,
      };
    });
    check('Copy to layer shows the new layer, ready to move', r.tool === 'layer' && r.shown && / copy$/.test(r.name), J(r));
    check('a copy of a half-transparent photo keeps its colours', r.more <= 0 && r.col <= 8 && Math.abs(r.thick - 192) <= 2, J(r));
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        i = a.S.imgs.findIndex(q => q.kind === 'sample' || q.kind === 'demo');
      a.selectImage(i);
      for (let n = 0; n < 100 && (a.S.cur.upgrading || !a.S.cur.src); n++) await new Promise(q => setTimeout(q, 100));
      await a.idle();
      a.P.layers = [];
      a.P.masks = [];
      const T = Object.fromEntries(window.__vignetteAgent.tools().map(t => [t.name, q => t.execute(q).catch(e => ({ error: e.message }))])),
        m = await T.add_mask({ type: 'radial', center: [0.5, 0.5], radius: [0.2, 0.2] }),
        small = { size: { mode: 'long', long: 900 } },
        before = await c.out(),
        before2 = await c.out(small),
        made = await T.copy_to_layer({ index: m.index, name: 'Twin' }),
        after = await c.out(),
        after2 = await c.out(small),
        cut = await T.copy_to_layer({ index: m.index, cut: true }),
        state = await T.get_photo_state(),
        moved = await T.update_layer({ index: 0, center: [0.2, 0.2] }),
        bad = await T.copy_to_layer({ index: 9 });
      a.P.masks = [];
      a.P.layers = [];
      a.commit('clean');
      return {
        kind: a.S.cur.kind,
        made,
        d: c.diff(before, after),
        small: c.diff(before2, after2),
        cut,
        masks: state.masks,
        n: state.layers.map(l => l.name),
        moved: moved.applied,
        bad,
      };
    });
    check(
      'an agent copies and cuts with copy_to_layer, on a built-in photo too',
      r.made.applied?.index === 0 &&
        r.made.applied.name === 'Twin' &&
        r.d.col <= 3 &&
        r.small.mean <= 0.5 && // drawn smaller, fine detail comes from smaller copies of each, which do not line up to the pixel
        r.cut.photo_transparent_there &&
        r.masks[0].make_transparent &&
        r.n.length === 2 &&
        r.n[1] === 'Twin' &&
        r.moved.center[0] === 0.2 &&
        /no mask/.test(r.bad.error),
      J(r),
    );

    // ---- a photo larger than the working copy, at export size: the copy is as sharp as the photo ----
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        W = 5000,
        H = 2400,
        cv = new OffscreenCanvas(W, H),
        x = cv.getContext('2d'),
        im = x.createImageData(W, 200);
      for (let y = 0; y < 200; y++)
        for (let i = 0; i < W; i++) {
          const o = (y * W + i) * 4;
          im.data[o] = 60 + ((i ^ y) & 1) * 120;
          im.data[o + 1] = 90 + (i % 3) * 40;
          im.data[o + 2] = 40 + (160 * i) / W;
          im.data[o + 3] = 255;
        }
      for (let y = 0; y < H; y += 200) x.putImageData(im, 0, y);
      await a.openFiles([new File([await cv.convertToBlob({ type: 'image/png' })], 'large.png', { type: 'image/png' })]);
      for (let i = 0; i < 300 && a.S.cur.name !== 'large'; i++) await new Promise(q => setTimeout(q, 100));
      await a.idle();
      const wide = c.newMask('radial', { c: [0.5, 0.5], r: [0.95, 0.4], feather: 30 }),
        size = { size: { mode: 'full' } };
      await c.set([wide]);
      const e0 = await c.out(size),
        { selectionToLayer } = await import('/js/ui/layers-panel.js'),
        { layer: L } = await selectionToLayer(0),
        e1 = await c.out(size),
        d = c.diff(e0, e1),
        { dbGet } = await import('/js/app/library.js'),
        piece = await createImageBitmap(await dbGet('blobs', L.src)),
        { layerTexes } = await import('/js/app/layer-tex.js');
      return { shown: layerTexes.get(L.src).src.w, d, w: e1.w, h: e1.h, work: a.S.cur.w, piece: [piece.width, piece.height] };
    });
    // its one-pixel checks differ by 120 levels, so a piece resampled or half a pixel off would show at once; 3 is rounding
    check(
      'a large photo: the copy is pixel for pixel at full size',
      r.w === 5000 && r.work < 5000 && r.piece[0] > 3072 && r.d.al === 0 && r.d.col <= 3 && r.d.mean <= 0.3,
      J(r),
    );
    check('and the view decodes it as large as the photo beside it', r.shown === Math.min(r.work, r.piece[0]), J(r));

    // ---- pictures added as layers: their size, their edges and how they blend ----
    r = await page.evaluate(async () => {
      const a = window.__app,
        c = window.__c,
        { VL } = await import('/js/layers.js'),
        { E } = await import('/js/app/gl.js'),
        { layerSource, sharpLayersAt } = await import('/js/app/layer-tex.js'),
        { selectionToLayer } = await import('/js/ui/layers-panel.js'),
        png = async (w, h, f, name) => {
          const cv = new OffscreenCanvas(w, h),
            x = cv.getContext('2d');
          f(x);
          return new File([await cv.convertToBlob({ type: 'image/png' })], name, { type: 'image/png' });
        },
        // an uncompressed 8-bit RGBA TIFF with straight alpha, all of one colour
        tiff = (w, h, px) => {
          const tags = [
              [256, 3, 1, w],
              [257, 3, 1, h],
              [258, 3, 4, 0],
              [259, 3, 1, 1],
              [262, 3, 1, 2],
              [273, 4, 1, 0],
              [277, 3, 1, 4],
              [278, 4, 1, h],
              [279, 4, 1, w * h * 4],
              [338, 3, 1, 2],
            ],
            bits = 8 + 2 + tags.length * 12 + 4,
            data = bits + 8,
            u = new Uint8Array(data + w * h * 4),
            v = new DataView(u.buffer);
          tags[2][3] = bits;
          tags[5][3] = data;
          u.set([0x49, 0x49, 42, 0, 8]);
          v.setUint16(8, tags.length, true);
          tags.forEach(([t, k, n, val], i) => {
            v.setUint16(10 + i * 12, t, true);
            v.setUint16(12 + i * 12, k, true);
            v.setUint32(14 + i * 12, n, true);
            v.setUint32(18 + i * 12, val, true);
          });
          for (let i = 0; i < 4; i++) v.setUint16(bits + i * 2, 8, true);
          for (let i = 0; i < w * h; i++) u.set(px, data + i * 4);
          return new File([u], 'half.tif', { type: 'image/tiff' });
        },
        line = await layerSource(
          await png(
            1000,
            2,
            x => {
              x.fillStyle = '#fff';
              x.fillRect(0, 0, 1000, 2);
            },
            'line.png',
          ),
        ),
        tif = await layerSource(tiff(64, 48, [200, 100, 50, 128])),
        // the texture's own colour and alpha, as the layer shader reads them
        fb = E.gl.createFramebuffer(),
        got = new Uint8Array(4),
        out = { line: [line.w, line.h], tif: [tif.w, tif.h, tif.premul] };
      E.gl.bindFramebuffer(E.gl.FRAMEBUFFER, fb);
      E.gl.framebufferTexture2D(E.gl.FRAMEBUFFER, E.gl.COLOR_ATTACHMENT0, E.gl.TEXTURE_2D, tif.tex, 0);
      E.gl.readPixels(5, 5, 1, 1, E.gl.RGBA, E.gl.UNSIGNED_BYTE, got);
      E.gl.bindFramebuffer(E.gl.FRAMEBUFFER, null);
      E.gl.deleteFramebuffer(fb);
      const lin = x => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4),
        enc = x => (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);
      out.want = [200, 100, 50].map(x => Math.round(255 * enc((lin(x / 255) * 128) / 255)));
      out.got = [...got];
      E.freeTex(line.tex);
      E.freeTex(tif.tex);
      // bold checks, on their side, with lens distortion and a fringing correction, which moves red and blue apart: a copy moves
      // them by as much, along the same axes
      await a.openFiles([
        await png(
          1200,
          900,
          x => {
            for (let j = 0; j < 900; j += 10)
              for (let i = 0; i < 1200; i += 10) {
                x.fillStyle = (i + j) % 20 ? '#c8c8c8' : '#303030';
                x.fillRect(i, j, 10, 10);
              }
          },
          'checks.png',
        ),
      ]);
      for (let i = 0; i < 150 && !(a.S.cur.name === 'checks' && a.S.cur.src); i++) await new Promise(q => setTimeout(q, 100));
      await a.idle();
      Object.assign(a.P.geo, { rot: 1, crop: [0.1, 0.1, 0.6, 0.5], aspect: 'free' });
      Object.assign(a.P, { lensDist: 30, ca: 100 });
      out.fringe = await c.inPlace([c.newMask('lum', { lo: 0, hi: 100, smooth: 0 })]);
      // white at half alpha under white in Multiply is white
      await a.openFiles([
        await png(
          400,
          300,
          x => {
            x.fillStyle = 'rgba(255,255,255,0.5)';
            x.fillRect(0, 0, 400, 300);
          },
          'veil.png',
        ),
      ]);
      for (let i = 0; i < 150 && !(a.S.cur.name === 'veil' && a.S.cur.src); i++) await new Promise(q => setTimeout(q, 100));
      await a.idle();
      await c.set([], [VL.make({ kind: 'shape', id: 1, name: 'Block', fill: '#ffffff', w: 4, h: 4, blend: 'multiply' })]);
      out.white = (await c.out()).at(0.5, 0.5);
      // a piece the view already has whole is not decoded again for an export, however large it is drawn
      await c.photo('again');
      await c.set([c.newMask('radial', { c: [0.3, 0.4], r: [0.1, 0.1] })]);
      const { layer: L } = await selectionToLayer(0);
      L.scale *= 4;
      const again = await sharpLayersAt(a.S.cur, a.P, 1);
      out.again = again.size;
      for (const t of new Set(again.values())) E.freeTex(t.tex);
      return out;
    });
    still('bold checks on their side, with lens distortion and a colour fringing correction', r.fringe);
    check('a thin picture keeps its size as a layer', r.line.join() === '1000,2', J(r.line));
    check(
      'a transparent TIFF layer is readied for filtering, its alpha counted once',
      r.tif[2] === true && r.want.every((v, i) => Math.abs(v - r.got[i]) <= 3) && Math.abs(r.got[3] - 128) <= 1,
      J(r),
    );
    check(
      'Multiply over a half-transparent white photo: white stays white',
      r.white.every(v => v >= 254),
      J(r.white),
    );
    check('an export does not decode again a piece that is whole already', r.again === 0, J(r.again));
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
