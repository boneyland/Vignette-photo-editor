// The unlocked Background in the browser: the photo's own eye, opacity, exposure, contrast and saturation (P.bg), under its layers.
// Unlocked and untouched it must change no pixel; its tone is checked against the same tone on a layer, its opacity against the
// exported alpha, and a RAW must keep what is above white. Then the panel, with real clicks and keys, undo, reload and the agent's tool.
// usage: node tests/background-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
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
  console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (info !== undefined ? '  ' + JSON.stringify(info) : ''));
};
const launch = name =>
  name === 'chromium'
    ? chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] })
    : firefox.launch({
        headless: !HEADED,
        firefoxUserPrefs: { 'webgl.force-enabled': true },
        ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}),
      });

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-bg-'),
    EXPORTS = tmpDir('vignette-bg-exports-');
  let srv, browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    await exposeHooks(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    });
    await page.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await page.waitForFunction(() => window.__app.libReady() && window.__app.S.cur, null, { timeout: 30000 });
    const helpers = () =>
      page.evaluate(async () => {
        const a = window.__app,
          [model, { VL }, render, { E }, panel] = await Promise.all(
            ['core/model.js', 'layers.js', 'app/render.js', 'app/gl.js', 'ui/layers-panel.js'].map(f => import('/js/' + f)),
          );
        window.__b = {
          model,
          VL,
          panel,
          // stripes over a colour gradient; alpha(u): a transparent photo; flat: one colour instead
          async photo(name, alpha, flat) {
            const W = 600,
              H = 400,
              c = new OffscreenCanvas(W, H),
              x = c.getContext('2d'),
              im = x.createImageData(W, H);
            for (let y = 0; y < H; y++)
              for (let i = 0; i < W; i++)
                im.data.set(
                  flat
                    ? flat
                    : [60 + (180 * i) / W + ((i >> 3) & 1) * 10, 40 + (180 * y) / H, 200 - (150 * i) / W, alpha ? Math.round(255 * alpha(i / W)) : 255],
                  (y * W + i) * 4,
                );
            x.putImageData(im, 0, 0);
            await a.openFiles([new File([await c.convertToBlob({ type: 'image/png' })], name + '.png', { type: 'image/png' })]);
            await this.opened(name);
          },
          async opened(name) {
            for (let i = 0; i < 200 && !(a.S.cur.name.startsWith(name) && a.S.cur.src); i++) await new Promise(r => setTimeout(r, 100));
            a.setMode('pro');
            document.querySelector('#rtabs [data-tab="layers"]').click();
            await a.idle();
          },
          async set(o) {
            Object.assign(a.P, { masks: [], layers: [], bg: null, bloom: 0, glow: 0, clarity: 0, exposure: 0, contrast: 0, highlights: 0 }, o);
            if (a.P.bg) a.P.bg = VL.photo(a.P.bg);
            render.syncAll();
            render.invalidate(0);
            await a.idle();
          },
          shape: o => VL.make({ kind: 'shape', id: 1, name: 'Block', fill: '#c08040', w: 0.4, h: 0.4, ...o }),
          async out(o) {
            const e = await a.renderExport({ fmt: 'png', sharp: 0, frame: false, keepCanvas: true, ...o }),
              c = e.canvas,
              d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            return { w: c.width, d, at: (u, v) => [...d.subarray((Math.round(v * (c.height - 1)) * c.width + Math.round(u * (c.width - 1))) * 4)].slice(0, 4) };
          },
          view: () => ({ px: E.readFinal(render.mainPipe), before: E.readBefore(render.mainPipe), clear: render.mainPipe.clear }),
          // the largest difference between two runs of bytes
          diff: (x, y) => (x.length === y.length ? x.reduce((m, v, i) => Math.max(m, Math.abs(v - y[i])), 0) : -1),
          label: () => a.S.cur.hist[a.S.cur.hi].label,
        };
      });
    await helpers();
    const on = (body, arg) => page.evaluate(`(async (arg) => { const a = window.__app, b = window.__b, S = a.S; ${body} })(${JSON.stringify(arg ?? null)})`),
      near = (p, q, e = 2) => p.every((v, i) => Math.abs(v - q[i]) <= e);
    let r;

    // ---- pixels ----
    const lin = c => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4),
      srgb = c => 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
    await on(`await b.photo('ramp')`);
    r = await on(`
      const L = [b.shape({ blend: 'multiply' })], res = [];
      for (const o of [{}, { layers: L }, { layers: L, exposure: 0.4, contrast: 20 }, { masks: [b.model.newMask('radial', { cut: true })], layers: L }]) {
        await b.set(o);
        const e0 = await b.out(), v0 = b.view();
        await b.set({ ...o, bg: {} });
        const e1 = await b.out(), v1 = b.view();
        res.push(b.diff(e0.d, e1.d), b.diff(v0.px, v1.px), +(v0.clear !== v1.clear));
      }
      return res`);
    check('unlocked and untouched, it changes no pixel, with layers, Develop and a cut', r.join() === Array(12).fill(0).join(), r);
    r = await on(`
      const tone = { exposure: 0.7, contrast: 30, saturation: -40 };
      await b.set({});
      const plain = await b.out();
      await b.set({ bg: tone, layers: [b.shape({ x: 0.8 })] });
      const t = await b.out(), v = b.view();
      await b.set({ layers: [b.shape({ x: 0.8 })] });
      const s = await b.out(), was = b.view();
      const L = await b.panel.addLayer(new File([(await a.renderExport({ fmt: 'png', sharp: 0, frame: false })).blob], 'x.png', { type: 'image/png' }));
      await b.set({ layers: [] });
      const file = new File([(await a.renderExport({ fmt: 'png', sharp: 0, frame: false })).blob], 'same.png', { type: 'image/png' });
      const M = await b.panel.addLayer(file);
      Object.assign(M, tone);
      await b.set({ layers: [M] });
      const m = await b.out();
      let worst = 0;
      for (let u = 0.02; u < 0.55; u += 0.03) for (const y of [0.1, 0.5, 0.9]) worst = Math.max(worst, b.diff(t.at(u, y), m.at(u, y)));
      return { worst, changed: b.diff(plain.at(0.3, 0.5), t.at(0.3, 0.5)), shape: b.diff(s.at(0.8, 0.5), t.at(0.8, 0.5)), clear: v.clear, before: b.diff(v.before, was.before) }`);
    check('its tone is a layer’s, on the photo alone, and Before stays', r.worst <= 3 && r.changed > 15 && r.shape <= 1 && !r.clear && r.before === 0, r);
    r = await on(`
      await b.set({});
      const p = await b.out();
      await b.set({ bg: { opacity: 40 }, layers: [b.shape({ x: 0.2 }), b.shape({ id: 2, x: 0.8, blend: 'behind', fill: '#ffffff' })] });
      const o = await b.out(), j = await b.out({ fmt: 'jpg', q: 100 }), v = b.view();
      a.exportTile(150);
      const t = await b.out();
      a.exportTile(1536);
      return { p: p.at(0.5, 0.5), o: o.at(0.5, 0.5), j: j.at(0.5, 0.5), over: o.at(0.2, 0.5), under: [p.at(0.8, 0.5), o.at(0.8, 0.5)], clear: v.clear, tiles: b.diff(o.d, t.d) }`);
    check('opacity is the photo’s alpha, and its colours stay', r.o[3] === 102 && near(r.o.slice(0, 3), r.p, 3) && r.clear && r.tiles <= 4, r); // the dither, divided by the alpha
    check(
      'a JPEG puts it on white',
      near(
        r.j.slice(0, 3),
        r.p.slice(0, 3).map(c => 255 + (c - 255) * 0.4),
        4,
      ),
      r.j,
    );
    check(
      'layers over it are whole, and one behind shows through',
      near(r.over, [192, 128, 64, 255], 4) &&
        r.under[1][3] === 255 &&
        near(
          r.under[1].slice(0, 3),
          r.under[0].slice(0, 3).map(c => srgb(1 + (lin(c) - 1) * 0.4)),
          4,
        ),
      [r.over, r.under],
    );
    r = await on(`
      const o = { masks: [b.model.newMask('linear', { cut: true, p0: [0.3, 0.5], p1: [0.7, 0.5] })] };
      await b.set(o);
      const c = await b.out();
      await b.set({ ...o, bg: { opacity: 50 } });
      const h = await b.out();
      return [0.1, 0.5, 0.6, 0.9].map(u => Math.abs(h.at(u, 0.5)[3] - c.at(u, 0.5)[3] / 2))`);
    check(
      'with a cut, both count',
      r.every(v => v <= 1),
      r,
    );
    r = await on(`
      const got = [];
      for (const [name, tint] of [['night', 0], ['snow', 255]]) {
        await b.photo(name, null, [tint, tint, tint, 255]);
        await b.set({ bg: { on: false }, layers: [b.shape()], bloom: 100, glow: 100, clarity: 60 });
        got.push(await b.out());
      }
      await b.set({ bg: { on: false }, layers: [b.shape()] });
      const o = await b.out();
      return { mid: o.at(0.5, 0.5), out: o.at(0.05, 0.05)[3], ghost: b.diff(got[0].d, got[1].d) }`);
    check('hidden, only the layers are left', near(r.mid, [192, 128, 64, 255], 1) && r.out === 0, r);
    check('and Bloom, Glow and Clarity bring nothing of the photo back', r.ghost <= 1, r.ghost);
    r = await on(`
      await b.photo('glass', u => (u < 0.5 ? 1 : 0.5));
      await b.set({ exposure: 0 });
      const p = await b.out();
      await b.set({ bg: { exposure: -1 } });
      const t = await b.out();
      await b.set({ bg: { opacity: 50 } });
      const h = await b.out();
      return { p: p.at(0.75, 0.5), t: t.at(0.75, 0.5), h: h.at(0.75, 0.5), solid: h.at(0.2, 0.5)[3] }`);
    check(
      'a transparent photo takes both, its alpha counted once',
      Math.abs(r.t[3] - r.p[3]) <= 1 &&
        near(
          r.t.slice(0, 3),
          r.p.slice(0, 3).map(c => srgb(lin(c) / 2)),
          4,
        ) &&
        Math.abs(r.h[3] - 64) <= 1 &&
        Math.abs(r.solid - 128) <= 1,
      r,
    );

    // ---- a RAW keeps its range ----
    r = await on(`
      const { E } = await import('/js/app/gl.js');
      if (!E.float) return null;
      await b.photo('raw');
      // a float source as a RAW's: a ramp of light from 0 to 4 times white, with a straight base curve
      const W = 600, H = 400, lo = -10, hi = 3, px = new Uint16Array(W * H * 3), buf = new DataView(new ArrayBuffer(4)),
        half = v => { if (v < 1e-4) return 0; buf.setFloat32(0, v); const n = buf.getUint32(0); return (((n >> 23) & 255) - 112 << 10) | ((n >> 13) & 1023); };
      for (let i = 0; i < px.length; i++) px[i] = half((4 * (Math.floor(i / 3) % W)) / W);
      E.freeTex(S.cur.src.tex);
      S.cur.src = E.sourceFromRaw(px, W, H, Float32Array.from({ length: 256 }, (_, i) => lo + ((hi - lo) * i) / 255), [lo, hi], W, H, 1);
      const at = async bg => { await b.set({ bg }); const o = await b.out(); return [0.2, 0.5, 0.9].map(u => o.at(u, 0.5)[1]); };
      return { plain: await at(null), down: await at({ exposure: -2 }) }`);
    check(
      'a RAW keeps what is above white: less exposure brings it back',
      r && r.plain.slice(1).every(v => v === 255) && near(r.down, [0.2, 0.5, 0.9].map(srgb), 4),
      r,
    );

    // ---- the panel ----
    await on(`await b.photo('panel')`);
    const st = () =>
      on(`const q = s => document.querySelector(s), v = s => !!(q(s) && q(s).offsetParent);
        return { bg: a.P.bg, label: b.label(), hi: S.cur.hi, eye: v('.li.base .ib:not(.lock)'), lock: q('.li.base .lock').title.split(' ')[0], blend: q('#layer-blend').disabled, op: q('#sl-layer-opacity').disabled,
          tone: v('#sl-layer-exposure'), rest: ['#sl-layer-rot', '#layer-mask', '#layer-fill', '#layer-preset-double', '#layer-text'].filter(v).length, text: (q('.li.base .lay-bl') || {}).textContent, off: q('.li.base').classList.contains('off'), focus: document.activeElement.className }`);
    r = await st();
    check('locked by default: a lock, no eye, nothing to set', r.bg === null && !r.eye && r.lock === 'Unlock' && r.op && !r.tone, r);
    await page.locator('.li.base .lock').focus();
    await page.keyboard.press('Enter');
    await on('await a.idle()');
    r = await st();
    check(
      'the lock opens it: an eye, Opacity and the tone, not what only a layer has',
      r.bg && r.eye && r.lock === 'Lock' && r.blend && !r.op && r.tone && !r.rest && r.label === 'Background unlocked' && /lock/.test(r.focus),
      r,
    );
    const type = async (id, v) => {
      await page.locator(id).focus(); // which selects what it holds
      await page.keyboard.type(v);
      await page.keyboard.press('Enter');
      await on('await a.idle()');
    };
    await type('#sl-layer-opacity', '60');
    r = await st();
    check('Opacity is a step, and is on the row', r.bg.opacity === 60 && r.label === 'Background opacity 60' && r.text === '60%', r);
    await type('#sl-layer-exposure', '-1');
    await page.locator('.li.base .ib:not(.lock)').click();
    await on('await a.idle()');
    r = await st();
    check('so are its tone and its eye', r.bg.exposure === -1 && !r.bg.on && r.off && r.label === 'Background hidden', r);
    r = await on(`
      const out = { link: b.model.sanitizeRecipe(b.model.decodeRecipe(b.model.encodeRecipe(a.P))).bg, keys: b.model.DEVELOP_KEYS.includes('bg'), bad: ['x', [], 5].map(v => b.model.sanitizeRecipe({ bg: v }).bg), far: b.model.sanitizeRecipe({ bg: { opacity: 900, exposure: 'x' } }).bg };
      a.undo(); await a.idle();
      return { ...out, on: a.P.bg.on }`);
    check(
      'a recipe code carries it, a copied look does not, and odd values are put right',
      r.link.opacity === 60 && r.link.on === false && !r.keys && r.bad.every(v => v === null) && r.far.opacity === 100 && r.far.exposure === 0 && r.on === true,
      r,
    );
    // Copy to layer keeps what the photo looks like
    r = await on(`
      await b.set({ bg: { exposure: -1, contrast: 20, saturation: 30 }, masks: [b.model.newMask('radial', { c: [0.5, 0.5], r: [0.2, 0.2] })] });
      const x = await b.out(), { layer } = await b.panel.selectionToLayer(0);
      await a.idle();
      return { d: b.diff(x.d, (await b.out()).d), e: layer.exposure }`);
    check('a piece copied to a layer has its tone, so nothing changes', r.e === -1 && r.d <= 4, r);
    await on(`await b.set({ bg: { opacity: 30 }, layers: [b.shape()] }); a.commit('test'); document.querySelector('.li.base .nm').click(); await a.idle()`);
    await page.locator('.li.base .lock').click();
    await on('await a.idle()');
    r = [await st(), await on('return (await b.out()).at(0.1, 0.5)[3]')];
    check(
      'locked again, the photo keeps its settings, which show and cannot be changed',
      r[0].bg.opacity === 30 &&
        r[0].bg.lock === true &&
        r[0].label === 'Background locked' &&
        r[0].lock === 'Unlock' &&
        r[0].text === '30%' &&
        r[0].op &&
        r[0].tone &&
        Math.abs(r[1] - 76.5) <= 1,
      r,
    );
    r = await on(`
      const q = s => document.querySelector(s), out = [q('#sl-layer-opacity').value, q('#sl-layer-exposure').disabled, q('#layer-tone .tr').tabIndex, b.model.sanitizeRecipe(b.model.decodeRecipe(b.model.encodeRecipe(a.P))).bg.lock];
      q('.li.base .ib:not(.lock)').click(); await a.idle();
      out.push(a.P.bg.on, a.P.bg.lock); a.undo(); await a.idle();
      return out`);
    check('its eye still works, and a recipe code keeps the lock', r.join() === '30,true,-1,true,false,true', r);
    await page.locator('.li.base .lock').click();
    await on('await a.idle()');
    r = await st();
    check('unlocked, they are there to change', r.bg.opacity === 30 && !r.bg.lock && !r.op && r.label === 'Background unlocked', r);
    r = await on(`
      await b.set({ bg: {}, layers: [b.shape()] }); a.commit('test');
      document.querySelector('.li.base .lock').click(); await a.idle();
      return a.P.bg`);
    check('with nothing set, locking leaves nothing in the recipe', r === null, r);
    await page.locator('.li[data-layer="1"] .nm').click();
    r = await on(
      `return [document.querySelector('#layer-blend').disabled, !!document.querySelector('#sl-layer-rot').offsetParent, document.querySelector('#sl-layer-opacity').value]`,
    );
    check('a layer still has all of its own', r[0] === false && r[1] && r[2] === '100', r);

    // ---- the agent ----
    r = await on(`
      const T = Object.fromEntries(window.__vignetteAgent.tools().map(t => [t.name, i => t.execute(i).catch(e => ({ error: e.message }))])), out = {};
      await b.set({}); a.commit('test');
      out.locked = (await T.get_photo_state({})).edit?.photo_itself ?? JSON.stringify(await T.get_photo_state({})).match(/"photo_itself":("locked"|\\{[^}]*\\})/)?.[1];
      out.set = await T.update_layer({ index: -1, opacity: 55, exposure: 0.5 });
      out.state = JSON.stringify(await T.get_photo_state({})).match(/"photo_itself":("locked"|\\{[^}]*\\})/)?.[1];
      const hi = S.cur.hi;
      out.no = await T.update_layer({ index: -1, blend: 'multiply', opacity: 5 });
      out.same = S.cur.hi === hi && a.P.bg.opacity === 55;
      out.off = await T.update_layer({ index: -1, remove: true });
      out.bg = a.P.bg;
      return out`);
    check(
      'the agent reads and sets it as layer -1',
      /locked/.test(r.locked) &&
        r.set.applied.opacity === 55 &&
        r.set.applied.exposure === 0.5 &&
        /"opacity":55/.test(r.state) &&
        /blend/.test(r.no.error) &&
        r.same,
      r,
    );
    check('and locks it again', r.off.applied === 'locked' && r.bg === null, r.off);

    // ---- kept with the photo ----
    await on(`await b.set({ bg: { opacity: 45, saturation: -20 } }); a.commit('keep'); await new Promise(r => setTimeout(r, 1800))`);
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.__app.libReady() && window.__app.S.cur && window.__app.S.cur.name === 'panel', null, { timeout: 30000 });
    r = await on(`return a.P.bg`);
    check('a reload keeps it', r && r.opacity === 45 && r.saturation === -20, r);
    check('no page errors', !errs.length, [...new Set(errs)].slice(0, 10));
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
