// Drawn selections (masks of type `area`) in the browser. Exported alpha is checked against the outlines themselves, each pixel
// split into 8 x 8 points taken back to the photo by the framing's own matrix: sharp at full size on a photo larger than the
// working copy, turned, straightened and perspective-corrected; add, subtract and intersect; the feather; tiles against one piece.
// Then the view against an export, develop and layer masks, the Masks panel, undo, a lost graphics context and a reload.
// usage: node tests/area-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
import { startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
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
  console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (info ? '  ' + JSON.stringify(info) : ''));
};
const launch = name =>
  name === 'chromium'
    ? chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] })
    : firefox.launch({
        headless: !HEADED,
        firefoxUserPrefs: { 'webgl.force-enabled': true },
        ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}),
      });

// what the page side of every check needs
async function helpers(page) {
  await page.waitForFunction(() => window.__app.libReady() && window.__app.S.cur, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const a = window.__app,
      [model, { VL }, render, { E }, { state }] = await Promise.all(
        ['core/model.js', 'layers.js', 'app/render.js', 'app/gl.js', 'core/state.js'].map(f => import('/js/' + f)),
      );
    const GEO = JSON.stringify(a.P.geo);
    const inside = (pts, x, y) => {
      let w = 0;
      for (let i = 0; i < pts.length; i++) {
        const [x0, y0] = pts[i],
          [x1, y1] = pts[(i + 1) % pts.length];
        if (y0 <= y !== y1 <= y && x < x0 + ((y - y0) * (x1 - x0)) / (y1 - y0)) w += y1 > y0 ? 1 : -1;
      }
      return w !== 0;
    };
    const c = (window.__c = {
      VL,
      state,
      ring: (x, y, rx, ry, n = 48) => Array.from({ length: n }, (_, i) => [x + rx * Math.cos((i / n) * 2 * Math.PI), y + ry * Math.sin((i / n) * 2 * Math.PI)]),
      area: (parts, o) => model.newMask('area', { parts: parts.map(([op, pts]) => ({ op, pts })), ...o }),
      async photo(name, w, h) {
        const cv = new OffscreenCanvas(w, h),
          x = cv.getContext('2d');
        x.fillStyle = '#7a8a94';
        x.fillRect(0, 0, w, h);
        await a.openFiles([new File([await cv.convertToBlob({ type: 'image/png' })], name + '.png', { type: 'image/png' })]);
        for (let i = 0; i < 200 && !(a.S.cur.name === name && a.S.cur.src); i++) await new Promise(r => setTimeout(r, 100));
        await a.idle();
        return a.S.cur.name === name;
      },
      async set(masks, geo, layers) {
        a.P.masks = masks;
        a.P.layers = layers || [];
        Object.assign(a.P.geo, JSON.parse(GEO), geo);
        a.S.sel = masks.length ? 0 : -1;
        await this.draw();
        a.commit('test');
      },
      async draw() {
        render.syncAll();
        render.invalidate(1);
        await a.idle();
      },
      async out(long) {
        const e = await a.renderExport({ fmt: 'png', sharp: 0, frame: false, keepCanvas: true, size: long ? { mode: 'long', long } : { mode: 'full' } }),
          k = e.canvas;
        return { w: k.width, h: k.height, d: k.getContext('2d').getImageData(0, 0, k.width, k.height).data };
      },
      view() {
        const p = render.mainPipe;
        return { w: p.w, h: p.h, px: E.readFinal(p), cov: E.readCov(p), areas: p.area && p.area.n };
      },
      // alpha of an export whose mask cuts, on every step-th row, against the share of 8 x 8 points of each pixel that is not selected
      exact(o, parts, step) {
        const M = model.geoMatrix(a.S.cur, a.P.geo);
        let worst = 0,
          edge = 0,
          sum = 0,
          part = 0;
        const sel = (x, y) => {
          const [u, v] = model.m3ap(M, x / o.w, y / o.h);
          let s = false;
          for (const [op, pts] of parts) {
            if (op === 'add' ? s : !s) continue;
            const q = inside(pts, u, v);
            s = op === 'add' ? q : op === 'sub' ? !q : q;
          }
          return s && u >= 0 && v >= 0 && u <= 1 && v <= 1;
        };
        for (let y = 3; y < o.h; y += step)
          for (let x = 0; x < o.w; x++) {
            const got = 255 - o.d[(y * o.w + x) * 4 + 3],
              // far from an edge the corners and a pixel around them agree
              near = [sel(x - 1, y - 1), sel(x + 2, y - 1), sel(x - 1, y + 2), sel(x + 2, y + 2), sel(x + 0.5, y + 0.5)];
            if (near.every(v => v === near[0])) {
              worst = Math.max(worst, Math.abs(got - (near[0] ? 255 : 0)));
              continue;
            }
            let n = 0;
            for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) n += sel(x + (i + 0.5) / 8, y + (j + 0.5) / 8) ? 1 : 0;
            const d = Math.abs(got - (n / 64) * 255);
            edge = Math.max(edge, d);
            sum += d;
            part++;
          }
        return { w: o.w, h: o.h, flat: worst, edge: Math.round(edge), mean: +(sum / Math.max(1, part)).toFixed(1), edges: part };
      },
      differ(x, y) {
        let m = 0;
        for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - y[i]));
        return x.length === y.length ? m : -1;
      },
    });
    return !!c;
  });
}
const SHAPES = `[['add', c.ring(0.42, 0.45, 0.22, 0.3)], ['add', [[0.5, 0.2], [0.83, 0.31], [0.6, 0.6]]], ['sub', c.ring(0.4, 0.5, 0.08, 0.1)], ['int', [[0.21, 0.1], [0.8, 0.12], [0.77, 0.86], [0.25, 0.9]]]]`;

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-area-'),
    EXPORTS = tmpDir('vignette-area-exports-');
  let srv, browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1300, height: 860 } })).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    // Firefox also warns of what is no error: a texture it clears before its first use, and the context this test loses itself, once
    let lost = 0;
    page.on('console', m => {
      const t = m.text();
      if (m.type() === 'log' || !/GL_|WebGL|INVALID/.test(t)) return;
      if (/WebGL warning: \w+: Tex image \w+ level \d+ is incurring lazy initialization\./.test(t)) return;
      if (/"WebGL context was lost\."/.test(t) && !lost++) return;
      errs.push(t);
    });
    await exposeHooks(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    });
    await page.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await helpers(page);
    const on = (body, arg) => page.evaluate(`(async (arg) => { const a = window.__app, c = window.__c, SHAPES = ${SHAPES}; ${body} })(${JSON.stringify(arg)})`);

    // ---- a built-in photo's edits are kept in localStorage: full, it says so, once ----
    const full = await on(
      `const real = Storage.prototype.setItem, told = [], said = () => /lost on reload/.test(document.querySelector('#toast').textContent);
       Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
       try { a.commit('one'); told.push(said()); document.querySelector('#toast').textContent = ''; a.commit('two'); told.push(said()); } finally { Storage.prototype.setItem = real; }
       a.commit('three'); told.push(said());
       return { kind: a.S.cur.kind, told: told.join() }`,
    );
    check('edits that cannot be kept are not lost in silence', ['sample', 'demo'].includes(full.kind) && full.told === 'true,false,false', full);

    // ---- sharp at any size and in any framing ----
    check('a photo larger than the working copy opens', await on(`return (await c.photo('large', 4600, 2600)) && a.S.cur.origW > a.S.cur.w`));
    let r = await on(`await c.set([c.area(SHAPES, { cut: true })]); return c.exact(await c.out(), SHAPES, 41)`);
    const sharp = q => q.edges > 50 && q.flat === 0 && q.mean < 8 && q.edge < 64;
    check('a full-size export has the outline to the pixel: add, subtract and intersect', r.w === 4600 && sharp(r), r);
    check('the test photo opens', await on(`return c.photo('plain', 1500, 1000)`));
    for (const [what, geo] of [
      ['cropped', { crop: [0.13, 0.21, 0.61, 0.57] }],
      ['turned, flipped and straightened', { rot: 1, flipH: true, angle: 7, crop: [0.2, 0.2, 0.55, 0.6] }],
      ['perspective-corrected', { perspV: 70, perspH: -40, angle: -4, crop: [0.15, 0.15, 0.7, 0.7] }],
    ]) {
      r = await on(`await c.set([c.area(SHAPES, { cut: true })], arg); return c.exact(await c.out(), SHAPES, 17)`, geo);
      check(what + ', the outline stays where it was drawn', sharp(r), r);
    }

    // ---- tiles ----
    for (const feather of [0, 6, 60]) {
      r = await on(
        `await c.set([c.area(SHAPES, { cut: true, feather: arg })], { perspV: 50, angle: 6, crop: [0.15, 0.15, 0.7, 0.7] });
         const one = await c.out(), was = c.state.EXPORT_TILE;
         c.state.EXPORT_TILE = 301;
         try { const t = await c.out(); const al = q => q.d.filter((v, i) => i % 4 === 3); return { d: c.differ(al(one), al(t)), w: t.w }; } finally { c.state.EXPORT_TILE = was; }`,
        feather,
      );
      check('tiles meet without a seam, feather ' + feather, r.d >= 0 && r.d <= 1 && r.w > 904, r);
    }

    // ---- the feather: half on the outline, nothing at its reach (30 px of 1500) ----
    r = await on(
      `const box = [['add', [[0.5, -0.5], [1.5, -0.5], [1.5, 1.5], [0.5, 1.5]]]];
       await c.set([c.area(box, { cut: true, feather: 20 })]);
       const o = await c.out(), s = 255 - 0, at = x => s - o.d[(500 * o.w + x) * 4 + 3], row = Array.from({ length: 100 }, (_, i) => at(700 + i));
       return { far: [at(718), at(781)], mid: (at(749) + at(750)) / 2, quarter: at(738), up: row.every((v, i) => !i || v >= row[i - 1]), some: row.filter(v => v > 0 && v < 255).length, edge: at(1499) }`,
    );
    // sigma is reach / 2.5 = 12 px, so 11.5 px outside the outline is 17% of it
    check(
      'a feather fades evenly to both sides of the outline, over its reach',
      r.far[0] === 0 && r.far[1] === 255 && Math.abs(r.mid - 127.5) <= 1.5 && Math.abs(r.quarter - 43) <= 4 && r.up && r.some > 45 && r.some <= 62,
      r,
    );
    check('an outline that goes past the photo does not fade at its border', r.edge === 255, r.edge);

    // ---- the same feather in any framing: across an edge that a strong perspective correction shows large at one end and small at the other,
    // each pixel is compared with the flat export's at the same place on the photo ----
    r = await on(
      `const box = [['add', [[0.3, 0.12], [0.7, 0.12], [0.7, 0.88], [0.3, 0.88]]]], model = await import('/js/core/model.js');
       await c.set([c.area(box, { cut: true, feather: 40 })]);
       const flat = await c.out(), al = (o, x, y) => o.d[(y * o.w + x) * 4 + 3];
       await c.set(a.P.masks, { perspV: 70, crop: [0.15, 0.15, 0.7, 0.7] });
       const o = await c.out(), M = model.geoMatrix(a.S.cur, a.P.geo);
       let d = 0, soft = 0;
       for (let y = 2; y < o.h; y += 9) for (let x = 2; x < o.w; x += 9) {
         const [u, v] = model.m3ap(M, (x + 0.5) / o.w, (y + 0.5) / o.h), fx = Math.round(u * flat.w - 0.5), fy = Math.round(v * flat.h - 0.5);
         if (fx < 0 || fy < 0 || fx >= flat.w || fy >= flat.h) continue;
         const q = al(flat, fx, fy); if (q > 5 && q < 250) soft++;
         d = Math.max(d, Math.abs(q - al(o, x, y)));
       }
       return { d, soft }`,
    );
    check('a feather is as wide on the photo in a perspective correction as without', r.soft > 300 && r.d <= 5, r);
    r = await on(
      `const E = (await import('/js/app/gl.js')).E, was = E.maxTex;
       await c.set([c.area(SHAPES, { cut: true, feather: 2 })]);
       E.maxTex = c.view().w + 4; try { await c.set([c.area(SHAPES, { cut: true, feather: 2 })]); const v = c.view(); let s = 0; for (const q of v.cov) s += q < 128; return { gone: s / v.cov.length }; } finally { E.maxTex = was; }`,
    );
    check('a feathered selection whose margin would pass the largest texture is drawn a little smaller, not lost', r.gone > 0.05, r);
    r = await on(
      `const n = 64, tri = i => ['add', [[-0.5, -0.5], [2, -0.5 + i / 1e4], [-0.5, 2]]];
       const t0 = performance.now(); await c.set(Array.from({ length: 10 }, () => c.area(Array.from({ length: n }, (_, i) => tri(i))))); return Math.round(performance.now() - t0)`,
    );
    console.log('INFO [' + current + '] ten selections of 64 shapes that cover the frame: ' + r + ' ms');

    // ---- the view, adjustments, groups ----
    r = await on(
      `await c.set([c.area(SHAPES, { cut: true, feather: 4 })], { angle: 3, crop: [0.1, 0.1, 0.8, 0.8] });
       const v = c.view(), o = await c.out(Math.max(v.w, v.h));
       let d = 0; if (o.w === v.w && o.h === v.h) for (let i = 0; i < v.cov.length; i++) d = Math.max(d, Math.abs(v.cov[i] - o.d[i * 4 + 3])); else d = -1;
       return { d, w: v.w, o: o.w }`,
    );
    check('the view shows what an export of its size has', r.d >= 0 && r.d <= 1, r);
    r = await on(
      `const m = c.area([['add', [[0.2, 0.2], [0.6, 0.2], [0.6, 0.7], [0.2, 0.7]]]]);
       await c.set([]); const o0 = c.view();
       m.adj.exposure = 1; await c.set([m]); const o1 = c.view();
       const at = (v, x, y) => v.px[(Math.round(y * v.h) * v.w + Math.round(x * v.w)) * 4];
       const lit = v => [[0.4, 0.4], [0.1, 0.4], [0.7, 0.4]].map(([x, y]) => at(v, x, y) - at(o0, x, y));
       const out = { own: lit(o1) };
       m.invert = true; await c.draw(); out.invert = lit(c.view()); m.invert = false;
       m.parts = [{ op: 'add', pts: c.ring(0.7, 0.4, 0.05, 0.05) }]; await c.draw(); out.edited = lit(c.view());
       m.on = false; await c.draw(); out.off = lit(c.view()); out.kept = c.view().areas; m.on = true;
       const lin = (await import('/js/core/model.js')).newMask('linear', { p0: [0.55, 0], p1: [0.56, 0] });
       lin.adj.exposure = 1; m.op = 'add'; await c.set([lin, m]); out.group = lit(c.view());
       return out`,
    );
    const pat = q => q.map(v => (v > 20 ? 1 : Math.abs(v) <= 1 ? 0 : 'x')).join('');
    check(
      'it carries adjustments, inverts, is drawn again when edited, hides, and joins a group',
      [r.own, r.invert, r.edited, r.off, r.group].map(pat).join() === '100,011,001,000,111' && !r.kept,
      r,
    );
    r = await on(
      `const m = c.area(SHAPES, { layer: 1 }), L = c.VL.make({ kind: 'shape', id: 1, name: 'Block', fill: '#ff0000', w: 4, h: 4 });
       await c.set([m], {}, [L]);
       const red = v => [[0.6, 0.4], [0.4, 0.5], [0.1, 0.1]].map(([x, y]) => { const i = (Math.round(y * v.h) * v.w + Math.round(x * v.w)) * 4; return v.px[i] - v.px[i + 1] > 150 ? 1 : 0; }).join('');
       const out = [red(c.view())];
       m.parts = [{ op: 'add', pts: [[0, 0], [0.2, 0], [0.2, 0.2], [0, 0.2]] }]; await c.draw(); out.push(red(c.view()));
       return out`,
    );
    check('it shapes a layer, and the layer follows an edit of it', r.join() === '100,001', r);
    r = await on(
      `await c.set([c.area(SHAPES)]);
       const { selectionToLayer } = await import('/js/ui/layers-panel.js'), before = c.view(), q = await selectionToLayer(0);
       await c.draw(); return { ok: !!q.layer, why: q.why, d: c.differ(before.px, c.view().px) }`,
    );
    check('Copy to layer copies it in place', r.ok && r.d >= 0 && r.d <= 1, r);

    // ---- the panels, on what a newer version made ----
    r = await on(
      `await c.set([c.area(SHAPES, { feather: 12 })]);
       a.setMode('pro'); (await import('/js/ui/layout.js')).showMasksPanel(); await a.idle();
       const f = document.querySelector('#sl-mask-area-feather'), row = document.querySelector('.li.mask'), use = row && row.querySelector('use');
       return { shown: !!f && f.offsetParent !== null, name: row && row.textContent, icon: !!use && !!document.querySelector(use.getAttribute('href')) }`,
    );
    check('the Masks panel lists it, with its feather', r.shown && /Selection/.test(r.name) && r.icon, r);

    // ---- history, a lost context, a reload ----
    r = await on(
      `await c.set([c.area(SHAPES, { cut: true, feather: 3 })]); const was = c.view();
       a.P.masks[0].parts = [SHAPES[0]].map(([op, pts]) => ({ op, pts })); await c.draw(); a.commit('edit'); const now = c.view();
       a.undo(); await a.idle(); const back = c.view();
       const E = (await import('/js/app/gl.js')).E, x = E.gl.getExtension('WEBGL_lose_context'), cv = E.gl.canvas, ev = n => new Promise(q => cv.addEventListener(n, q, { once: true }));
       let gone = ev('webglcontextlost'); x.loseContext(); await gone; await new Promise(q => setTimeout(q, 50));
       gone = ev('webglcontextrestored'); x.restoreContext(); await gone; await a.idle(); await c.draw();
       const lost = c.view();
       return { edit: c.differ(was.cov, now.cov), undo: c.differ(was.cov, back.cov), lost: c.differ(was.cov, lost.cov) }`,
    );
    check('an edit of it can be undone', r.edit > 200 && r.undo === 0, r);
    check('it comes back after a lost graphics context', r.lost === 0, r.lost);
    const cov = `const v = c.view(); let s = 0; for (const q of v.cov) s += q; return { s, w: v.w, m: a.P.masks.map(m => m.type + m.parts.length + ':' + m.feather).join() }`;
    const before = await on(`a.libSave(a.S.cur); await a.idle(); ${cov}`);
    await page.waitForTimeout(1500);
    await page.reload({ waitUntil: 'load' });
    await helpers(page);
    await page.waitForFunction(() => window.__app.S.cur.name === 'plain' && window.__app.S.cur.src, null, { timeout: 30000 });
    r = await on(`await a.idle(); ${cov}`);
    // a fresh GPU process may round a few feathered pixels one level apart (Firefox)
    check('it is the same after a reload', before.m === 'area4:3' && r.m === before.m && r.w === before.w && Math.abs(r.s - before.s) < before.s * 1e-5, {
      before,
      r,
    });
    check('no page or WebGL errors', !errs.length, [...new Set(errs)].slice(0, 10));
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
