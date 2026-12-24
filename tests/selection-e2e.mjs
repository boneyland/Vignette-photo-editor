// The selection tools in the browser, with real pointer and key events: Rectangle, Ellipse and Lasso, the operations by button and by
// key, shaping keys, moving and nudging, the marching edge, the selection's own undo among edits, Adjust, Copy, Cut and Erase
// against exported alpha, touch and pinch, and what drops a selection (another photo, Simple mode).
// usage: node tests/selection-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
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
  const PHOTOS = tmpDir('vignette-sel-'),
    EXPORTS = tmpDir('vignette-sel-exports-');
  let srv, browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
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
    await page.evaluate(async () => {
      const a = window.__app,
        [outline, { newMask }, render, masks] = await Promise.all(
          ['core/outline.js', 'core/model.js', 'app/render.js', 'ui/masks.js'].map(f => import('/js/' + f)),
        );
      const GEO = JSON.stringify(a.P.geo);
      window.__s = {
        async photo(name, w, h) {
          const cv = new OffscreenCanvas(w, h),
            x = cv.getContext('2d');
          x.fillStyle = '#7a8a94';
          x.fillRect(0, 0, w, h);
          await a.openFiles([new File([await cv.convertToBlob({ type: 'image/png' })], name + '.png', { type: 'image/png' })]);
          for (let i = 0; i < 200 && !(a.S.cur.name === name && a.S.cur.src); i++) await new Promise(r => setTimeout(r, 100));
          a.setMode('pro');
          await a.idle();
        },
        // a clean photo with no selection
        async fresh(geo) {
          a.setTool('view', true);
          a.S.selOp = 'new';
          a.S.selFeather = 0;
          a.S.region = null;
          a.P.masks = [];
          a.P.layers = [];
          Object.assign(a.P.geo, JSON.parse(GEO), geo);
          a.zoomFit();
          render.syncAll();
          render.invalidate(0);
          a.commit('fresh');
          await a.idle();
        },
        // is each of these points of the frame (0..1) selected
        at: ps => (a.S.region ? ps.map(p => (outline.inRegion(a.S.region, masks.scr2src(...masks.out2scr(p[0], p[1]))) ? 1 : 0)).join('') : null),
        // the selection's bounds in the frame
        box() {
          const ps = a.S.region.parts
              .flatMap(p => p.pts)
              .map(p => masks.src2scr(p))
              .map(p => masks.scr2out(p[0], p[1])),
            c = i => ps.map(p => p[i]);
          return [Math.min(...c(0)), Math.min(...c(1)), Math.max(...c(0)), Math.max(...c(1))].map(v => +v.toFixed(4));
        },
        // where the marching edge is drawn: white or black pixels of the overlay in a box of the frame
        ink(x0, y0, x1, y1) {
          const cv = document.querySelector('#ov'),
            d = cv.width / cv.clientWidth,
            p = masks.out2scr(x0, y0).map(v => v * d),
            q = masks.out2scr(x1, y1).map(v => v * d),
            px = cv.getContext('2d').getImageData(p[0], p[1], Math.max(1, q[0] - p[0]), Math.max(1, q[1] - p[1])).data;
          let n = 0;
          for (let i = 3; i < px.length; i += 4) if (px[i] > 60) n++;
          return n;
        },
        async alpha(ps) {
          const e = await a.renderExport({ fmt: 'png', sharp: 0, frame: false, keepCanvas: true, size: { mode: 'full' } }),
            k = e.canvas,
            d = k.getContext('2d').getImageData(0, 0, k.width, k.height).data;
          if (ps) return ps.map(([x, y]) => d[(Math.floor(y * k.height) * k.width + Math.floor(x * k.width)) * 4 + 3]);
          const all = {};
          for (let i = 3; i < d.length; i += 4) all[d[i]] = (all[d[i]] || 0) + 1;
          return all;
        },
        newMask,
      };
    });
    const on = (body, arg) => page.evaluate(`(async (arg) => { const a = window.__app, s = window.__s, S = a.S; ${body} })(${JSON.stringify(arg ?? null)})`),
      idle = () => on('await a.idle()'),
      m = page.mouse,
      key = k => page.keyboard.press(k);
    // the photo's rectangle on the page, and points of the frame in it
    let R;
    const place = async () => {
        R = await page.evaluate(() => {
          const v = document.querySelector('#view').getBoundingClientRect(),
            r = window.__app.viewRect();
          return [v.left + r[0], v.top + r[1], r[2], r[3]];
        });
      },
      pt = (x, y) => [R[0] + x * R[2], R[1] + y * R[3]];
    const drag = async (from, to, held = [], during = []) => {
      for (const k of held) await page.keyboard.down(k);
      await m.move(...pt(...from));
      await m.down();
      for (const k of held) if (during !== 'keep') await page.keyboard.up(k);
      for (const k of during === 'keep' ? [] : during) await page.keyboard.down(k);
      const via = Array.isArray(to[0]) ? to : [to];
      for (const p of via) await m.move(...pt(...p), { steps: 3 });
      await m.up();
      for (const k of during === 'keep' ? held : during) await page.keyboard.up(k);
    };
    const fresh = async (geo, tool = 'rect') => {
      await on('await s.fresh(arg)', geo);
      await place();
      await on('a.setTool(arg, true)', tool);
    };
    const at = ps => on('return s.at(arg)', ps),
      state = () =>
        on(
          `return { hi: S.cur.hi, n: S.cur.hist.length, masks: a.P.masks.map(q => q.type + (q.cut ? ':cut' : '')).join(), layers: a.P.layers.length, sel: !!S.region }`,
        );
    const close = (p, q, e = 0.004) => p.length === q.length && p.every((v, i) => Math.abs(v - q[i]) <= e);

    await on(`await s.photo('one', 1500, 1000)`);
    await fresh();

    // ---- the shapes and the operations ----
    await on(`a.setTool('view', true)`);
    await key('s');
    let r = await on(`const v = document.querySelector('#toolbar2'); return [S.tool, !v.hidden, document.querySelector('#sel-erase').disabled]`);
    check('S takes the Rectangle, with its options bar and nothing to act on yet', r.join() === 'rect,true,true', r);
    const h0 = await state();
    await drag([0.2, 0.2], [0.5, 0.6]);
    r = await on('return s.box()');
    check('a drag selects a rectangle', close(r, [0.2, 0.2, 0.5, 0.6]), r);
    r = await on(`const p = S.region.parts[0].pts.flatMap(q => [q[0] * 1500, q[1] * 1000]); return p.map(v => Math.abs(v - Math.round(v)))`);
    check('its sides are on whole pixels of the photo', Math.max(...r) < 1e-6, r);
    r = await on(`await a.idle(); return [s.ink(0.19, 0.3, 0.21, 0.5), s.ink(0.3, 0.19, 0.4, 0.21), s.ink(0.25, 0.25, 0.45, 0.55), s.ink(0.6, 0.1, 0.9, 0.9)]`);
    check('the marching edge is on its outline only', r[0] > 40 && r[1] > 40 && !r[2] && !r[3], r);
    await drag([0.4, 0.4], [0.8, 0.8], ['Shift']);
    const P = [
      [0.3, 0.3],
      [0.45, 0.5],
      [0.7, 0.7],
      [0.6, 0.3],
    ];
    check('Shift adds', (await at(P)) === '1110', await at(P));
    r = await on(`await a.idle(); return [s.ink(0.42, 0.42, 0.48, 0.58), s.ink(0.79, 0.5, 0.81, 0.7)]`);
    check('two shapes that overlap have one edge', !r[0] && r[1] > 40, r);
    await drag([0.42, 0.45], [0.48, 0.55], ['Alt']);
    check('Alt subtracts', (await at(P)) === '1010', await at(P));
    await drag([0.1, 0.1], [0.35, 0.9], ['Shift', 'Alt']);
    check('Shift and Alt intersect', (await at(P)) === '1000', await at(P));
    r = await on(
      `const o = document.querySelector('#sel-ops'); return [[...o.children].map(b => [b.getAttribute('aria-label'), b.textContent, b.title.startsWith(b.getAttribute('aria-label')), !!document.querySelector(b.querySelector('use').getAttribute('href'))].join()).join('|'), o.offsetWidth]`,
    );
    check('the operations are icons, each with its name', r[0] === 'New,,true,true|Add,,true,true|Subtract,,true,true|Intersect,,true,true' && r[1] < 140, r);
    for (const [i, op, want] of [
      [1, 'Add', '1011'],
      [2, 'Subtract', '1010'],
      [3, 'Intersect', '1000'],
    ]) {
      await on(`document.querySelectorAll('#sel-ops button')[arg].click()`, i);
      await drag(
        ...(i === 1
          ? [
              [0.55, 0.2],
              [0.75, 0.75],
            ]
          : i === 2
            ? [
                [0.55, 0.2],
                [0.65, 0.4],
              ]
            : [
                [0.1, 0.1],
                [0.35, 0.9],
              ]),
      );
      check(op + ' by its button', (await at(P)) === want, await at(P));
    }
    await on(`document.querySelectorAll('#sel-ops button')[0].click()`);
    const h1 = await state();
    check('none of it is an edit', h1.hi === h0.hi && h1.n === h0.n && !h1.masks, [h0, h1]);

    await fresh();
    await drag([0.2, 0.2], [0.5, 0.3], ['Shift'], 'keep');
    r = await on('return s.box()');
    check('with nothing selected, Shift keeps it square', close([(r[2] - r[0]) * 1500, r[0], r[1]], [(r[3] - r[1]) * 1000, 0.2, 0.2], 2), r);
    await fresh({}, 'ellipse');
    await drag([0.5, 0.5], [0.6, 0.7], [], ['Alt']);
    r = await on('return s.box()');
    check('Alt draws an ellipse from its centre', close(r, [0.4, 0.3, 0.6, 0.7]), r);
    const E = [
      [0.5, 0.31],
      [0.41, 0.31],
      [0.59, 0.69],
    ];
    check('and it is one', (await at(E)) === '100');
    await fresh({}, 'lasso');
    await drag(
      [0.2, 0.2],
      [
        [0.8, 0.2],
        [0.5, 0.8],
      ],
    );
    const L = [
      [0.5, 0.4],
      [0.25, 0.6],
      [0.75, 0.6],
    ];
    check('a lasso closes when it is let go', (await at(L)) === '100', await at(L));
    await fresh();
    await drag([0.7, 0.7], [1.2, 1.2]);
    r = await on('return s.box()');
    check('a drag past the photo ends at its edge', close(r, [0.7, 0.7, 1, 1]), r);
    for (const [what, geo] of [
      ['turned and straightened', { rot: 1, flipH: true, angle: 9, crop: [0.25, 0.25, 0.5, 0.5] }],
      ['perspective-corrected', { perspV: 60, perspH: -30, crop: [0.2, 0.2, 0.6, 0.6] }],
    ]) {
      await fresh(geo);
      await drag([0.2, 0.3], [0.6, 0.7]);
      const got = await at([
        [0.21, 0.31],
        [0.59, 0.31],
        [0.59, 0.69],
        [0.19, 0.5],
        [0.4, 0.71],
      ]);
      check('on a photo that is ' + what + ' it is a rectangle where it was drawn', got === '11100', got);
    }

    // ---- moving it ----
    await fresh();
    await drag([0.2, 0.2], [0.4, 0.4]);
    await m.move(...pt(0.3, 0.3));
    r = await on(`return getComputedStyle(document.querySelector('#view')).cursor`);
    check('inside it the pointer says it moves', r === 'move', r);
    await drag([0.3, 0.3], [0.5, 0.4]);
    r = await on('return s.box()');
    check('a drag inside it moves it', close(r, [0.4, 0.3, 0.6, 0.5]), r);
    const cur = await on('return S.cur.name');
    const corner = () => on(`const q = S.region.parts[0].pts[0]; return [q[0] * 1500, q[1] * 1000, S.cur.name]`),
      from = await corner();
    await key('ArrowRight');
    await key('Shift+ArrowDown');
    r = await corner();
    check('the arrows move it by a pixel, with Shift by ten, and keep the photo', close([r[0] - from[0], r[1] - from[1]], [1, 10], 0.01) && r[2] === cur, [
      from,
      r,
    ]);
    await key('Control+z');
    r = await on('return s.box()');
    check('and are taken back as one', close(r, [0.4, 0.3, 0.6, 0.5]), r);
    await m.click(...pt(0.5, 0.4));
    check('a click inside keeps it', close(await on('return s.box()'), [0.4, 0.3, 0.6, 0.5]));
    await m.click(...pt(0.8, 0.8));
    check('a click beside it deselects', !(await state()).sel);
    await key('Control+Shift+d');
    check('Ctrl Shift D brings it back', close(await on('return s.box()'), [0.4, 0.3, 0.6, 0.5]));

    // ---- commands and keys: Ctrl D, I, J and A are the browser's too ----
    await on(
      `window.__taken = []; window.addEventListener('keydown', e => e.ctrlKey && e.key.length === 1 && window.__taken.push(e.key + (e.defaultPrevented ? 1 : 0)))`,
    );
    await key('Control+i');
    check(
      'Ctrl I selects everything else',
      (await at([
        [0.5, 0.4],
        [0.1, 0.1],
      ])) === '01',
    );
    await drag([0.1, 0.1], [0.2, 0.2], ['Alt']);
    check(
      'which can be drawn on too',
      (await at([
        [0.5, 0.4],
        [0.15, 0.15],
        [0.05, 0.05],
      ])) === '001',
    );
    await key('Control+d');
    check('Ctrl D deselects', !(await state()).sel);
    await key('Control+a');
    r = await on(`await a.idle(); return [s.at([[0.001, 0.001], [0.999, 0.999]]), s.ink(0, 0.2, 0.004, 0.8)]`);
    check('Ctrl A selects the photo, to its edge', r[0] === '11' && r[1] > 40, r);
    await key('Control+i');
    check('and nothing is left when that is inverted', !(await state()).sel);
    r = await on('return window.__taken.join()');
    check('the browser does not get these keys', r === 'i1,d1,a1,i1', r);
    await drag([0.2, 0.2], [0.4, 0.4]);
    await drag([0.1, 0.1], [0.5, 0.5], ['Alt']);
    check('subtracting all of it leaves no selection', !(await state()).sel);

    // zoomed with the wheel half-way: what was drawn stays on its part of the photo
    await fresh({}, 'lasso');
    await m.move(...pt(0.2, 0.2));
    await m.down();
    await m.move(...pt(0.6, 0.2), { steps: 3 });
    await m.wheel(0, -300);
    await idle();
    const R0 = R;
    await place();
    r = R[2] / R0[2];
    await m.move(...pt(0.6, 0.35), { steps: 3 });
    await m.up();
    const Z = await on('return s.box()');
    check('zooming during a drag leaves what was drawn in its place', r > 1.2 && close(Z, [0.2, 0.2, 0.6, 0.35]), [r, Z]);
    await fresh();
    await drag([0.2, 0.2], [0.4, 0.4]);
    await m.move(...pt(0.3, 0.3));
    await key('Control+d');
    await idle();
    r = [await on(`return document.querySelector('#view').classList.contains('selmove')`)];
    await key('Control+z');
    await idle();
    r.push(await on(`return document.querySelector('#view').classList.contains('selmove')`));
    await page.keyboard.down('Shift');
    r.push(await on(`return document.querySelector('#view').classList.contains('selmove')`));
    await page.keyboard.up('Shift');
    check('the move pointer goes with the selection, or a key, under a mouse at rest', r.join() === 'false,true,false', r);
    await key('Control+a');
    await key('ArrowRight');
    r = await on(`return document.querySelector('#b-undo').getAttribute('aria-label')`);
    check('the arrows make no step of moving the whole photo', r === 'Undo: Select all', r);
    r = await on(`const { selectsNothing } = await import('/js/app/selection.js'),
        box = (op, x, y, w, h) => ({ op, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] }),
        none = (parts, invert = false) => selectsNothing({ parts, invert, feather: 0 });
      return [
        none([box('add', 0, 0, 1, 1), box('int', 0.5, 0.5, 3 / 6000, 3 / 4000)]),
        none([box('add', 0, 0, 1, 1), box('sub', 3 / 6000, 0, 1, 1)]),
        none([box('add', 0.1, 0.1, 0.2, 0.2), box('int', 0.5, 0.5, 0.1, 0.1)]),
        none([box('add', 0.1, 0.1, 0.2, 0.2), box('sub', 0.1, 0.1, 0.2, 0.2)]),
        none([box('add', 0, 0, 1, 1)], true),
        none([], true),
      ]`);
    check('a few pixels are a selection, and only nothing is nothing', r.join() === 'false,false,true,true,true,false', r);

    // ---- undo: the selection's changes, then the edits ----
    await fresh();
    await on(`a.set('exposure', 0.5)`);
    await drag([0.2, 0.2], [0.4, 0.4]);
    await drag([0.6, 0.6], [0.8, 0.8], ['Shift']);
    r = [await on(`return document.querySelector('#b-undo').getAttribute('aria-label')`)];
    const Q = [
        [0.3, 0.3],
        [0.7, 0.7],
      ],
      now = async () => ((await at(Q)) || 'none') + ':' + (await on('return a.P.exposure'));
    for (const k of ['z', 'z', 'z', 'Shift+z']) {
      await key('Control+' + k);
      r.push(await now());
    }
    check('Undo takes back the selection first, then the edit', r.slice(1).join() === '10:0.5,none:0.5,none:0,none:0.5' && /Add to selection/.test(r[0]), r);
    // hidden while cropping and culling: Undo and Redo, and their buttons, pass over its changes
    const tips = () => on(`return ['#b-undo', '#b-redo'].map(q => document.querySelector(q).getAttribute('aria-label')).join('|')`);
    for (const [mode, enter, leave] of [
      ['cropping', 'r', 'Enter'],
      ['culling', 'c', 'c'],
    ]) {
      await fresh();
      await on(`a.set('exposure', 0); a.set('exposure', 0.5)`);
      await drag([0.2, 0.2], [0.4, 0.4]);
      await key(enter);
      r = [await tips()];
      await key('Control+z');
      r.push(await on('return !!S.region + ":" + a.P.exposure'));
      await key('Control+Shift+z');
      r.push(await on('return !!S.region + ":" + a.P.exposure'));
      await key(leave);
      check(mode + ', Undo and Redo pass over the hidden selection', !/Rectangle/.test(r[0]) && r.slice(1).join() === 'true:0,true:0.5', r);

      await fresh();
      await drag([0.2, 0.2], [0.4, 0.4]);
      await key('v');
      r = [await tips()];
      await key(enter);
      r.push(await tips());
      await key(leave);
      r.push(await tips());
      await key('Control+z');
      r.push(await on('return !!S.region'));
      check(
        mode + ', the buttons follow, and with no edit made the selection can be undone afterwards',
        /Undo: Rectangle/.test(r[0]) && !/Rectangle/.test(r[1]) && r[2] === r[0] && r[3] === false,
        r,
      );
    }
    await fresh();
    await on(`a.set('exposure', 0.5)`);
    await drag([0.2, 0.2], [0.4, 0.4]);
    await key('Control+z');
    await key('Control+Shift+z');
    check('Redo puts a selection back', (await now()) === '10:0.5');
    await on(`a.set('contrast', 20)`);
    await key('Control+z');
    check('an edit after it is taken back alone', (await now()) === '10:0.5' && (await on('return a.P.contrast')) === 0);
    const n0 = await state();
    await on(`const f = document.querySelector('#sl-sel-feather'); f.value = '12'; f.dispatchEvent(new Event('change'))`);
    r = [await on('return S.region.feather'), (await state()).n === n0.n];
    await key('Control+z');
    r.push(await on('return S.region.feather'));
    check('Feather changes the selection, with no History step, and is undone', r.join() === '12,true,0', r);

    await on(`document.querySelector('#sl-sel-feather').closest('.sl').querySelector('.tr').focus()`);
    for (let i = 0; i < 5; i++) await key('ArrowRight');
    r = [await on('return S.region.feather')];
    await key('Control+z');
    r.push(await on('return S.region.feather'));
    check('quick arrow keys on Feather are one step', r.join() === '5,0', r);

    // ---- what it becomes ----
    await fresh();
    await drag([0.2, 0.2], [0.4, 0.4]);
    // its pixels as drawn: a browser that rounds the pointer to whole pixels can be one or two of the photo's off
    const pixels = () => on('const [x0, y0, x1, y1] = s.box(); return Math.round((x1 - x0) * 1500) * Math.round((y1 - y0) * 1000)');
    let drawn = await pixels();
    const e0 = await state();
    await key('Delete');
    await idle();
    let e1 = await state();
    r = await on('return s.alpha()');
    check(
      'Delete makes the photo transparent there, to the pixel, in one step',
      e1.masks === 'area:cut' && e1.n === e0.n + 1 && r[0] === drawn && r[255] === 1500 * 1000 - drawn,
      [e1, r],
    );
    check('and the selection stays', e1.sel);
    await key('Delete');
    r = await state();
    check('Delete again adds nothing', r.masks === 'area:cut' && r.n === e1.n, r);
    await key('Control+z');
    check('which Undo takes back', !(await state()).masks);
    await page.click('#sel-adjust');
    await idle();
    e1 = await state();
    r = await on(`return [S.sel, document.querySelector('#mask-edit').offsetParent !== null, S.tool]`);
    check('Adjust makes a mask, opens Masks, spends the selection and keeps the tool', e1.masks === 'area' && !e1.sel && r.join() === '0,true,rect', [e1, r]);

    await fresh();
    await drag([0.2, 0.2], [0.4, 0.4]);
    drawn = await pixels();
    const b = await on('return s.box()');
    await key('Control+j');
    await page.waitForFunction(() => window.__app.P.layers.length === 1, null, { timeout: 20000 });
    await idle();
    e1 = await state();
    const tool = await on('return S.tool');
    // the photo erased whole, so that the layer alone is left
    await key('Control+a');
    await key('Delete');
    r = await state();
    check('Delete leaves the photo alone while a layer is being moved', !r.masks && r.n === e1.n && r.sel, r);
    // but with the Background active in the Layers panel, the photo is what it acts on
    await on(`document.querySelector('#layer-list .li.base').click()`);
    await key('Delete');
    await idle();
    r = await on('return [await s.alpha(), await s.alpha(arg)]', [
      [b[0] + 0.002, b[1] + 0.002],
      [b[2] - 0.002, b[3] - 0.002],
      [b[0] - 0.002, 0.3],
      [b[2] + 0.002, 0.3],
    ]);
    check(
      'Ctrl J copies it to a layer in its place, to the pixel, with no mask',
      !e1.masks && !e1.sel && tool === 'layer' && r[0][255] === drawn && r[0][0] === 1500 * 1000 - drawn && r[1].join() === '255,255,0,0',
      [e1, tool, r],
    );
    await fresh();
    for (const [x, del] of [
      [0.1, false],
      [0.4, true],
      [0.7, false],
    ]) {
      await on(`a.setTool('rect', true)`);
      await drag([x, 0.2], [x + 0.2, 0.4]);
      await page.click('#sel-adjust');
      if (del) await on(`a.P.masks.shift(); a.commit('one less')`);
    }
    r = await on('return a.P.masks.map(q => q.name)');
    check('masks made from selections have names of their own', r.length === 2 && r[0] !== r[1], r);
    await fresh();
    await on(`a.P.masks = Array.from({ length: 9 }, () => s.newMask('radial')); a.commit('nine masks')`);
    await drag([0.2, 0.2], [0.4, 0.4]);
    const c0 = await state();
    await key('Control+Shift+j');
    await page.waitForFunction(() => window.__app.P.layers.length === 1, null, { timeout: 20000 });
    await idle();
    e1 = await state();
    r = await on(`a.P.layers[0].on = false; return s.alpha([[0.3, 0.3], [0.1, 0.1], [0.41, 0.3]])`);
    check('Ctrl Shift J cuts it to a layer, in one step', e1.n === c0.n + 1 && /area:cut$/.test(e1.masks) && r.join() === '0,255,255', [e1, r]);
    await on(`a.P.layers = []; a.commit('no layer'); a.setTool('rect', true)`);
    await drag([0.5, 0.5], [0.7, 0.7]);
    const f0 = await state();
    await key('Delete');
    await key('Control+Shift+j');
    await page.waitForTimeout(300);
    r = [await state(), await on(`return document.querySelector('#toast').textContent`)];
    check(
      'with ten masks it says why it cannot erase or cut, and keeps the selection',
      r[0].n === f0.n && !r[0].layers && r[0].sel && /10 masks/.test(r[1]),
      r,
    );
    await key('Control+j');
    await page.waitForFunction(() => window.__app.P.layers.length === 1, null, { timeout: 20000 });
    check('but can still copy', (await state()).layers === 1);

    // ---- Ctrl Alt drags the pixels, with Shift a copy of them ----
    for (const [keys, what] of [
      [['Control', 'Alt'], 'cut'],
      [['Control', 'Shift', 'Alt'], 'copy'],
    ]) {
      await fresh({ rot: 1, crop: [0.1, 0.1, 0.8, 0.8] });
      await drag([0.2, 0.2], [0.4, 0.4]);
      const q0 = await state(),
        from = await on(
          `const { scr2src } = await import('/js/ui/masks.js'), v = document.querySelector('#view').getBoundingClientRect();
          return arg.map(p => scr2src(p[0] - v.left, p[1] - v.top))`,
          [pt(0.3, 0.3), pt(0.6, 0.5)],
        );
      for (const k of keys) await page.keyboard.down(k);
      await m.move(...pt(0.8, 0.8));
      await m.down();
      await m.move(...pt(0.9, 0.9), { steps: 3 });
      await m.up();
      const beside = await state();
      await m.move(...pt(0.3, 0.3));
      await idle();
      const cursor = await on(`return document.querySelector('#view').classList.contains('selmove')`);
      await m.click(...pt(0.3, 0.3));
      const clicked = await state();
      await m.move(...pt(0.3, 0.3));
      await m.down();
      await m.move(...pt(0.6, 0.5), { steps: 3 });
      await m.up();
      for (const k of keys) await page.keyboard.up(k);
      await page.waitForFunction(() => window.__app.P.layers.length === 1, null, { timeout: 20000 });
      await idle();
      const q1 = await state();
      r = await on(`const L = a.P.layers[0]; return [L.x, L.y, S.tool]`);
      check(
        'Ctrl ' + (what === 'copy' ? 'Shift ' : '') + 'Alt drag moves ' + (what === 'copy' ? 'a copy of the pixels' : 'the pixels') + ' in one step',
        cursor && q1.n === q0.n + 1 && q1.masks === (what === 'cut' ? 'area:cut' : '') && !q1.sel && r[2] === 'layer',
        [q0, q1, r],
      );
      // the piece has a margin on a grid of 16, so its centre is near the selection's, not on it
      check('to where they were dropped', close([r[0], r[1]], from[1], 0.03), [r, from]);
      check(
        'and beside the selection, or without a drag, those keys do nothing',
        [beside, clicked].every(z => z.sel && z.n === q0.n && !z.layers),
        [beside, clicked],
      );
      await key('Control+z');
      check('which one Undo takes back', !(await state()).layers && !(await state()).masks);
    }

    // ---- touch, a second finger, Esc ----
    await fresh();
    await page.evaluate(() => {
      const v = document.querySelector('#view');
      v.setPointerCapture = () => {};
      v.releasePointerCapture = () => {};
    });
    const ptr = (type, id, x, y) =>
      page.evaluate(
        ([type, id, x, y]) =>
          document.querySelector('#view').dispatchEvent(
            new PointerEvent(type, {
              pointerId: id,
              pointerType: 'touch',
              isPrimary: id === 1,
              clientX: x,
              clientY: y,
              button: 0,
              buttons: 1,
              bubbles: true,
              cancelable: true,
            }),
          ),
        [type, id, x, y],
      );
    await ptr('pointerdown', 1, ...pt(0.2, 0.2));
    await ptr('pointermove', 1, ...pt(0.5, 0.5));
    await ptr('pointerup', 1, ...pt(0.5, 0.5));
    check('a finger draws one', close(await on('return s.box()'), [0.2, 0.2, 0.5, 0.5]));
    await ptr('pointerdown', 1, ...pt(0.6, 0.6));
    await ptr('pointermove', 1, ...pt(0.7, 0.7));
    await ptr('pointerdown', 2, ...pt(0.8, 0.8));
    await ptr('pointerup', 2, ...pt(0.8, 0.8));
    await ptr('pointerup', 1, ...pt(0.7, 0.7));
    check('a second finger drops the shape and keeps the selection', close(await on('return s.box()'), [0.2, 0.2, 0.5, 0.5]));
    await on('a.zoomFit(); await a.idle()');
    await m.move(...pt(0.6, 0.6));
    await m.down();
    await m.move(...pt(0.8, 0.8), { steps: 3 });
    await key('Escape');
    await m.up();
    r = [await on('return S.tool'), close(await on('return s.box()'), [0.2, 0.2, 0.5, 0.5])];
    check('so does Esc, and the tool stays', r.join() === 'rect,true', r);

    // the photo itself is not drawn again for the marching edge, nor anything behind the Library
    r =
      await on(`const v = await import('/js/ui/view.js'), { state } = await import('/js/core/state.js'), wait = ms => new Promise(f => setTimeout(f, ms)), ov = document.querySelector('#ov').getContext('2d');
      state.reduceMotion = false; // ?instant=1 holds the edge still
      (await import('/js/app/render.js')).schedule();
      let n = 0;
      const clear = ov.clearRect;
      ov.clearRect = function (...q) { n++; return clear.apply(this, q); };
      const out = [], count = async () => { await wait(300); n = 0; const t = v.frame.lt; await wait(700); out.push(n > 1, v.frame.lt === t); };
      await count();
      document.querySelector('#b-lib').click();
      await count();
      document.querySelector('#b-lib').click();
      await count();
      delete ov.clearRect;
      state.reduceMotion = true;
      return out`);
    check('the marching edge redraws only itself, and rests behind the Library', r.join() === 'true,true,false,true,true,true', r);

    // ---- what drops it, and where it does nothing ----
    await on(`a.setTool('crop', true); await a.idle()`);
    r = await state();
    for (const k of ['Delete', 'Control+j', 'Control+i', 'Control+d', 'Control+a']) await key(k);
    await page.waitForTimeout(200);
    const c1 = await state();
    check('no key changes it, or the photo, while it is hidden', c1.n === r.n && !c1.layers && close(await on('return s.box()'), [0.2, 0.2, 0.5, 0.5]), [
      r,
      c1,
    ]);
    const seen = () => on(`a.setTool('view', true); await a.idle(); return s.ink(0.19, 0.25, 0.21, 0.45)`);
    check('it is there again after the crop tool', (await seen()) > 20);
    await on(`await s.photo('two', 1200, 900)`);
    check('another photo has none', !(await state()).sel);
    await place();
    await on(`a.setTool('rect', true)`);
    await key('Control+Shift+d');
    check('nor one to bring back', !(await state()).sel);
    await drag([0.2, 0.2], [0.5, 0.5]);
    await on(`a.setTool('view', true); a.setMode('simple')`); // the tool stays the same: nothing else syncs the buttons
    await key('Control+a');
    check('Simple mode has none', !(await state()).sel);
    r = [await on(`return document.querySelector('#b-undo').getAttribute('aria-label')`), await on('return a.P.masks.length')];
    for (const k of ['s', 'Shift+s', 'l', 'm', 'Shift+m']) {
      await key(k);
      r.push(await on('return S.tool'));
    }
    r.push(await on('return a.P.masks.length'));
    check('nor its tools by their keys, nor a mask by M, nor its steps to undo', r.join() === 'Nothing to undo,0,view,view,view,view,view,0', r);
    await page.setViewportSize({ width: 1280, height: 900 });
    const brand = () => on(`return document.querySelector('#top .brand span').offsetParent !== null`);
    r = [await brand()];
    await on(`a.setMode('pro')`);
    r.push(await brand());
    check('its bar keeps the name that Pro has no room for', r.join() === 'true,false', r);
    await page.setViewportSize({ width: 1400, height: 900 });

    // ---- the hint, and a Feather reset still on its way ----
    await fresh({}, 'view');
    const hint = () => page.evaluate(() => document.body.innerText.match(/Drag to select\.[^\n]*/)?.[0] || '');
    await key('s');
    r = [await hint()];
    await drag([0.2, 0.2], [0.4, 0.4]);
    await key('Shift+s');
    r.push(await hint());
    check('the hint says what Shift and Alt do now', /round|square/.test(r[0]) && /Shift adds.*Alt subtracts/.test(r[1]), r);
    r = await on(`const { state } = await import('/js/core/state.js'), f = document.querySelector('#sl-sel-feather');
      f.value = '40'; f.dispatchEvent(new Event('change'));
      state.reduceMotion = false;
      f.closest('.sl').querySelector('.tr').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await new Promise(q => setTimeout(q, 80));
      const mid = S.region.feather;
      document.querySelector('#sel-erase').click();
      state.reduceMotion = true;
      return [mid, a.P.masks[0].feather, S.region.feather]`);
    check('Erase during a Feather reset takes where it ends', r[0] !== 0 && r[0] !== 40 && r[1] === 0 && r[2] === 0, r);
    // each of these comes 80 ms into the reset
    const midReset = body =>
      on(`const { state } = await import('/js/core/state.js'), f = document.querySelector('#sl-sel-feather'), v = document.querySelector('#view'), b = v.getBoundingClientRect(), r = a.viewRect(),
        send = (type, x, y) => v.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true, shiftKey: true, button: 0, buttons: 1, bubbles: true, cancelable: true, clientX: b.left + r[0] + x * r[2], clientY: b.top + r[1] + y * r[3] }));
      f.value = '40'; f.dispatchEvent(new Event('change'));
      state.reduceMotion = false;
      f.closest('.sl').querySelector('.tr').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await new Promise(q => setTimeout(q, 80));
      const mid = S.region.feather;
      ${body}
      await new Promise(q => setTimeout(q, 500));
      state.reduceMotion = true;
      return [mid > 0 && mid < 40, S.region?.parts.length, S.region?.feather, S.region?.invert]`);
    const one = async () => {
      await fresh();
      await drag([0.2, 0.2], [0.4, 0.4]);
    };
    await one();
    r = await midReset(`send('pointerdown', 0.6, 0.6); await new Promise(q => setTimeout(q, 60)); send('pointermove', 0.8, 0.8); send('pointerup', 0.8, 0.8);`);
    check('a shape begun during a Feather reset is kept', r.join() === 'true,2,0,false', r);
    await one();
    r = await midReset(`document.querySelector('#sel-invert').click();`);
    check('Invert during one takes where it ends', r.join() === 'true,1,0,true', r);
    await key('Control+z');
    r = await on('return [S.region?.invert, S.region?.feather]');
    check('and is a step of its own', r.join() === 'false,0', r);
    await one();
    await midReset(`document.querySelector('#sel-none').click();`);
    await key('Control+Shift+d');
    r = await on('return S.region?.feather');
    check('Deselect during one, then Reselect, too', r === 0, r);

    // ---- the move pointer after Alt went up in another window ----
    await one();
    await m.move(...pt(0.3, 0.3));
    const moves = () => on(`return document.querySelector('#view').classList.contains('selmove')`);
    r = [await moves()];
    await page.keyboard.down('Alt');
    r.push(await moves());
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    r.push(await moves());
    await page.keyboard.up('Alt');
    check('the move pointer is back after another window took the Alt key', r.join() === 'true,false,true', r);

    // ---- keys while culling, and in Simple mode ----
    await fresh({}, 'view');
    await key('c');
    r = [await on('return S.cull')];
    for (const k of ['s', 'Shift+s', 'l']) {
      await key(k);
      r.push(await on('return S.tool'));
    }
    await key('c');
    await key('s');
    r.push(await on('return S.tool'));
    check('culling, the selection keys take no tool', r.join() === 'true,view,view,view,rect', r);
    await on(`a.setTool('view', true); a.setMode('simple')`);
    await key('q');
    r = [await on('return S.tool')];
    await on(`a.setMode('pro')`);
    await key('q');
    r.push(await on('return S.tool'));
    check('Q takes the Heal tool in Pro only', r.join() === 'view,heal', r);

    // ---- names of masks from the Masks panel ----
    await fresh({}, 'view');
    r = await on(`const { addMask } = await import('/js/ui/masks.js');
      addMask('radial', true); addMask('radial', true);
      const two = a.P.masks.map(q => q.name);
      a.P.masks.shift();
      addMask('radial', true);
      return [two[1] === two[0] + ' 2', ...a.P.masks.map(q => q.name)]`);
    check('a mask added after one was deleted has a name of its own', r[0] && r.length === 3 && r[1] !== r[2], r);

    // ---- undo gives back a selection that a mask or a layer was made from ----
    await fresh();
    const box = async () => ((await state()).sel ? (await on('return s.box()')).map(v => v.toFixed(1)).join() : 'none'),
      A = '0.2,0.2,0.4,0.4',
      B = '0.6,0.6,0.8,0.8',
      layers = n => page.waitForFunction(n => window.__app.P.layers.length === n, n, { timeout: 20000 });
    await drag([0.2, 0.2], [0.4, 0.4]);
    await page.click('#sel-adjust');
    r = [await box()];
    await key('Control+z');
    r.push(await box(), (await state()).masks);
    const tool1 = await on('return S.tool');
    await key('Control+Shift+z');
    r.push(await box(), (await state()).masks);
    check('Undo of Adjust brings back the tool too', tool1 === 'rect', tool1);
    check('Undo of Adjust gives the selection back, and Redo uses it again', r.join(' ') === `none ${A}  none area`, r);
    await fresh();
    await drag([0.2, 0.2], [0.4, 0.4]);
    await key('Control+Shift+j');
    await layers(1);
    await on(`await a.idle(); a.setTool('ellipse', true)`);
    await drag([0.6, 0.6], [0.8, 0.8]);
    await key('Control+j');
    await layers(2);
    await idle();
    r = [];
    const tools = [await on('return S.tool')];
    for (const k of ['z', 'z', 'Shift+z', 'Shift+z']) {
      await key('Control+' + k);
      r.push(await box());
      if (k === 'z') tools.push(await on('return S.tool'));
    }
    check('each with the tool it was made with', tools.join() === 'layer,ellipse,rect', tools);
    check('of two layers made one after the other, each step has its own', r.join(' ') === `${B} ${A} none none`, r);
    const top = await on('return S.cur.hi');
    await on(`document.querySelectorAll('#sec-history .li')[2].click()`);
    r = [top - (await on('return S.cur.hi')), await box()];
    check('and a step chosen in the History list gives back the one it had', r.join(' ') === `2 ${A}`, r);
    await on(`const { goHist } = await import('/js/app/history.js'); goHist(arg)`, top);
    await on(`a.setTool('rect', true)`);
    await drag([0.1, 0.1], [0.5, 0.3]);
    await on(`a.set('contrast', 20)`);
    await key('Control+z');
    await key('Control+z');
    r = [(await state()).layers, await box()];
    check('a selection drawn since then is not taken away for it', r.join(' ') === '1 0.1,0.1,0.5,0.3', r);
    await key('Control+d');
    await on(`a.setMode('simple')`);
    await key('Control+z');
    r = [(await state()).layers, await box()];
    await on(`a.setMode('pro')`);
    check('nor does Simple mode get one', r.join(' ') === '0 none', r);

    // ---- the status line ----
    await fresh();
    const line = async () => {
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      return on(`return [...document.querySelectorAll('#status span')].map(t => t.textContent).join(' | ')`);
    };
    r = [await line()];
    await m.move(...pt(0.2, 0.2));
    await m.down();
    await m.move(...pt(0.5, 0.5), { steps: 3 });
    r.push(await line());
    await m.up();
    await m.move(...pt(0.8, 0.8));
    r.push(await line());
    await m.move(...pt(0.3, 0.3));
    r.push(await line());
    check(
      'the status line says what a drag does: before, during, beside and inside a selection',
      /^Drag select a rectangle \| Shift square/.test(r[0]) &&
        /^Release select this .*Esc cancel/.test(r[1]) &&
        /^Drag new selection \| Click deselect/.test(r[2]) &&
        /^Drag move the outline .*Ctrl Alt drag move the pixels .*Ctrl Shift Alt drag move a copy/.test(r[3]),
      r,
    );
    r = [];
    for (const held of [['Shift'], ['Alt'], ['Shift', 'Alt'], ['Control', 'Alt'], ['Control', 'Shift', 'Alt']]) {
      for (const k of held) await page.keyboard.down(k);
      r.push(await line());
      for (const k of held) await page.keyboard.up(k);
    }
    check(
      'and follows the keys that are held, with the mouse at rest',
      r.join(' / ') ===
        'Drag add to the selection / Drag subtract from the selection / Drag keep only what is in both / Drag cut the pixels and move them, on a new layer / Drag move a copy of the pixels, on a new layer',
      r,
    );
    r = await on(`const out = [], wait = () => new Promise(f => requestAnimationFrame(() => requestAnimationFrame(f)));
      for (const b of document.querySelectorAll('#g-tools [data-tool]')) {
        a.setTool(b.dataset.tool, true);
        await wait();
        if (!document.querySelector('#status').textContent) out.push(b.dataset.tool);
      }
      a.setTool('view', true);
      await wait();
      const e = document.querySelector('#status');
      return [out.join(), e.scrollWidth <= e.clientWidth, e.getBoundingClientRect().bottom <= innerHeight];`);
    check('every tool has a line, and it fits the window', r.join() === ',true,true', r);
    await on(`a.setMode('simple')`);
    r = [await on(`return document.querySelector('#status').offsetHeight`)];
    await on(`a.setMode('pro')`);
    r.push(await on(`return document.querySelector('#status').offsetHeight`));
    check('Simple mode has none', r[0] === 0 && r[1] > 0, r);

    // ---- the options bar, whatever the tool ----
    await fresh({}, 'view');
    const bar = () =>
      on(`const v = id => { const e = document.querySelector(id); return !!e && !!e.offsetParent && !e.disabled; };
        return [v('#toolbar2') && v('#sel-adjust'), v('#sel-ops'), v('#sel-all'), v('#sel-again')].map(Number).join('')`);
    r = [await bar()];
    await key('Control+a');
    r.push(await bar());
    check('Ctrl A with another tool shows the options bar, without what only a selection tool uses', r.join() === '0000,1010', r);
    await on(`document.querySelector('#sel-none').click()`);
    r = [await bar(), (await state()).sel];
    await key('Control+Shift+d');
    r.push(await bar());
    check('Deselect puts it away and Reselect brings it back', r.join() === '0000,false,1010', r);
    r = [];
    for (const t of ['brush', 'view', 'heal', 'layer', 'crop', 'view']) {
      await on('a.setTool(arg, true)', t);
      r.push(await on(`return document.querySelector('#toolbar2').offsetParent ? (document.querySelector('#toolbar2 #sel-adjust') ? 'sel' : 'own') : 'none'`));
    }
    check('a tool with options of its own keeps its bar, and cropping has none', r.join() === 'own,sel,own,sel,none,sel', r);
    await on(`await s.fresh({}); a.setTool('rect', true)`);
    r = [await bar()];
    await on(`document.querySelector('#sel-all').click()`);
    r.push(await at([[0.01, 0.01]]));
    await on(`document.querySelector('#sel-none').click()`);
    r.push(await bar());
    await on(`document.querySelector('#sel-again').click()`);
    r.push(await at([[0.99, 0.99]]));
    check('Select all and Reselect are buttons in it', /^001[01],1,0011,1$/.test(r.join()), r);
    await on(`a.setTool('view', true)`);
    await on(`document.querySelector('#sel-adjust').click()`);
    r = await on(
      `return [S.tool, a.P.masks.length, !!document.querySelector('#toolbar2').offsetParent, document.querySelectorAll('#sec-masks [data-add="rect"],#sec-masks [data-add="lasso"]').length]`,
    );
    check('Adjust leaves no bar behind, and the Masks panel has no selection tools', r.join() === 'view,1,false,0', r);

    // ---- the Tools tab on a phone (clicked: Playwright's tap() sends nothing to an installed Firefox) ----
    const tall = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, ...(name === 'chromium' ? { isMobile: true } : {}) });
    const tp = await tall.newPage();
    tp.on('pageerror', e => errs.push(String(e)));
    await exposeHooks(tp);
    await tp.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    });
    await tp.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await tp.waitForFunction(() => window.__app.libReady() && window.__app.S.cur, null, { timeout: 30000 });
    await tp.evaluate(() => window.__app.setMode('pro'));
    await tp.locator('#mtabs [data-tab="tools"]').click();
    r = await tp.evaluate(() => {
      const ids = q => [...document.querySelectorAll(q)].filter(b => q[1] === 'g' || b.offsetParent).map(b => b.dataset.tool);
      return [ids('#g-tools [data-tool]').join(), ids('#sec-tools [data-tool]').join()];
    });
    check('on a phone the Tools tab has every tool of the desktop toolbar', r[0].length > 40 && r[0] === r[1], r);
    r = [];
    for (const t of ['heal', 'paint', 'lasso']) {
      await tp.locator('#sec-tools [data-tool="' + t + '"]').click();
      r.push(
        await tp.evaluate(
          () =>
            window.__app.S.tool + ':' + [...document.querySelectorAll('#sec-tools .on')].map(b => b.dataset.tool + b.getAttribute('aria-pressed')).join('+'),
        ),
      );
    }
    check('its buttons take the tools and show which is on', r.join() === 'heal:healtrue,paint:painttrue,lasso:lassotrue', r);
    await tp.locator('#sel-all').click();
    r = await tp.evaluate(() => {
      const v = document.querySelector('#view').getBoundingClientRect(),
        b = document.querySelector('#toolbar2').getBoundingClientRect();
      return [
        !!window.__app.S.region,
        b.left >= v.left && b.right <= v.right && b.top >= v.top && b.bottom <= v.bottom,
        Math.round((100 * b.height) / v.height),
      ];
    });
    check('the options bar fits over the photo there', r[0] && r[1] && r[2] < 40, r);
    await tp.locator('#sec-tools [data-tool="view"]').click();
    r = await tp.evaluate(() => [window.__app.S.tool, !!document.querySelector('#sel-adjust')?.offsetParent]);
    check('with Move the selection keeps its bar', r.join() === 'view,true', r);
    await tp.locator('#sec-tools [data-tool="crop"]').click();
    r = await tp.evaluate(() => [window.__app.S.tool, document.querySelector('#mtabs .on').dataset.tab]);
    check('Crop goes to its own tab', r.join() === 'crop,geo', r);
    // its histogram and its waveform are the same size, and let the photo show through
    await tp.locator('#mtabs [data-tab="tools"]').click();
    await tp.locator('#sec-tools [data-tool="view"]').click();
    r = [];
    for (let i = 0; i < 3; i++) {
      if (i) await tp.locator('#scope-c').click();
      r.push(
        await tp.evaluate(() => {
          const c = document.querySelector('#scope-c');
          return [window.__app.S.scope, c.offsetHeight, getComputedStyle(c).opacity].join(':');
        }),
      );
    }
    check('a tap on the phone histogram swaps it with the waveform, same height and translucent', r.join() === 'hist:56:0.55,wave:56:0.55,hist:56:0.55', r);
    await tall.close();

    // ---- Rectangle is the tool in hand by default, and the one that others go back to ----
    const dp = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    dp.on('pageerror', e => errs.push(String(e)));
    await exposeHooks(dp);
    await dp.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    });
    await dp.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await dp.waitForFunction(() => window.__app.libReady() && window.__app.S.cur, null, { timeout: 30000 });
    r = await dp.evaluate(() => {
      const a = window.__app,
        S = a.S,
        press = k => () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })),
        tab = t => document.querySelector('#rtabs [data-tab="' + t + '"]').click(),
        out = [S.tool + (document.querySelector('#toolbar2').offsetParent ? '+bar' : '')];
      for (const f of [
        ...['r', 'Enter', 'w', 'Escape', 's'].map(press),
        () => tab('layers'), // with no layer to move
        () => tab('develop'),
        () => a.selectImage(S.imgs.find(i => i !== S.cur)),
        ...['c', 'c'].map(press),
        () => a.setMode('simple'),
        () => a.setMode('pro'),
        ...['v', 'r', 'Enter'].map(press),
      ]) {
        f();
        out.push(S.tool);
      }
      return out;
    });
    check(
      'Rectangle is in hand from the start and after other tools, until another is picked',
      r.join() === 'rect+bar,crop,rect,wb,rect,rect,rect,rect,rect,view,rect,view,rect,view,crop,view',
      r,
    );
    r = await dp.evaluate(async () => {
      const a = window.__app,
        { addMask, src2scr } = await import('/js/ui/masks.js');
      document.querySelector('#rtabs [data-tab="masks"]').click(); // the handles show with the Masks panel
      const mk = addMask('linear', true);
      a.setTool('rect', true);
      await a.idle();
      const v = document.querySelector('#view').getBoundingClientRect(),
        p = src2scr(mk.p0);
      return [v.left + p[0], v.top + p[1], mk.p0[1]];
    });
    await dp.mouse.move(r[0], r[1]);
    await dp.mouse.down();
    await dp.mouse.move(r[0], r[1] + 40, { steps: 3 });
    await dp.mouse.up();
    r = await dp.evaluate(y => [window.__app.P.masks[0].p0[1] > y + 0.01, !!window.__app.S.region], r[2]);
    check('with it, a handle of a mask still moves the mask', r.join() === 'true,false', r);
    await dp.close();

    // ---- the top bar on a phone held sideways ----
    const phone = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, ...(name === 'chromium' ? { isMobile: true } : {}) });
    const pp = await phone.newPage();
    await exposeHooks(pp);
    await pp.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await pp.waitForFunction(() => window.__app.libReady() && window.__app.S.cur, null, { timeout: 30000 });
    r = await pp.evaluate(() => {
      window.__app.setMode('pro');
      return [
        matchMedia('(pointer:coarse) and (max-height:500px)').matches,
        [...new Set([...document.querySelectorAll('#top .ib')].filter(b => b.offsetParent).map(b => getComputedStyle(b).width))].join(),
      ];
    });
    await phone.close();
    // a browser that does not call this pointer coarse shows the desktop bar
    check('on a phone held sideways the bar has its wide buttons', r[1] === (r[0] ? '34px' : '27px'), r);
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
