// The Layers panel's list in the browser, with real pointer and key events: its rows and their order, thumbnails against what they
// show, dragging and Alt with the arrows (behind the Background too), renaming, duplicating with a mask, picking a layer or its
// mask, and Undo. Old edits must render the same: the order and blend modes change only when a layer is moved.
// usage: node tests/layers-panel-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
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
  const PHOTOS = tmpDir('vignette-lp-'),
    EXPORTS = tmpDir('vignette-lp-exports-');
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
    await page.evaluate(async () => {
      const a = window.__app,
        [{ newMask }, { VL }, render, panel] = await Promise.all(
          ['core/model.js', 'layers.js', 'app/render.js', 'ui/layers-panel.js'].map(f => import('/js/' + f)),
        );
      const file = async (name, w, h, paint) => {
        const cv = new OffscreenCanvas(w, h),
          x = cv.getContext('2d');
        paint(x);
        return new File([await cv.convertToBlob({ type: 'image/png' })], name + '.png', { type: 'image/png' });
      };
      window.__l = {
        newMask,
        VL,
        // left half red, right half blue
        async photo(name) {
          await a.openFiles([
            await file(name, 600, 400, x => {
              x.fillStyle = '#c02020';
              x.fillRect(0, 0, 300, 400);
              x.fillStyle = '#2020c0';
              x.fillRect(300, 0, 300, 400);
            }),
          ]);
          for (let i = 0; i < 200 && !(a.S.cur.name === name && a.S.cur.src); i++) await new Promise(r => setTimeout(r, 100));
          a.setMode('pro');
          document.querySelector('#rtabs [data-tab="layers"]').click();
          await a.idle();
        },
        async image(name) {
          await panel.addLayer(
            await file(name, 200, 200, x => {
              x.fillStyle = '#20c020';
              x.fillRect(0, 0, 200, 100);
            }),
          );
          await a.idle();
        },
        async set(masks, layers) {
          a.P.masks = masks;
          a.P.layers = VL.sanitize(layers);
          a.S.layerSel = null;
          render.syncAll();
          render.invalidate(0);
          a.commit('set');
          await a.idle();
        },
        // the colour of a thumbnail at a point (0..1) of it: q picks the canvas
        thumb(q, x, y) {
          const c = document.querySelector('#layer-list ' + q + ' canvas');
          return [...c.getContext('2d').getImageData(Math.floor(x * c.width), Math.floor(y * c.height), 1, 1).data];
        },
        rows: () =>
          [...document.querySelectorAll('#layer-list .li')].map(l =>
            l.classList.contains('dev') ? '#develop' : l.classList.contains('base') ? '#background' : l.querySelector('.nm').textContent,
          ),
        view: () => [0.1, 0.35, 0.65, 0.9].flatMap(u => a.pixel(u, 0.5)),
      };
    });
    const on = (body, arg) => page.evaluate(`(async (arg) => { const a = window.__app, s = window.__l, S = a.S; ${body} })(${JSON.stringify(arg ?? null)})`),
      idle = () => on('await a.idle()'),
      rows = async () => (await on('return s.rows()')).join(),
      st = () => on(`return { hi: S.cur.hi, label: S.cur.hist[S.cur.hi].label, layers: a.P.layers.map(l => l.name + ':' + l.blend).join() }`),
      key = k => page.keyboard.press(k),
      near = (p, q, e = 12) => p.slice(0, q.length).every((v, i) => Math.abs(v - q[i]) <= e),
      box = q => page.locator('#layer-list ' + q).boundingBox(),
      nm = n => page.locator('#layer-list .li .nm', { hasText: new RegExp('^' + n + '$') });
    // drag the row of a layer to the upper or lower half of another row
    const drag = async (n, q, low, up = true) => {
      const f = await nm(n).boundingBox(),
        t = await box(q);
      await page.mouse.move(f.x + 10, f.y + f.height / 2);
      await page.mouse.down();
      await page.mouse.move(f.x + 12, f.y + f.height / 2 + 8, { steps: 2 });
      await page.mouse.move(t.x + 60, t.y + t.height * (low ? 0.8 : 0.2), { steps: 4 });
      if (up) await page.mouse.up();
      await idle();
    };
    const shape = (id, name, o) => ({ id, kind: 'shape', shape: 'rect', name, fill: '#ffffff', w: 0.2, h: 0.2, ...o });
    const three = o => on(`await s.set([], arg)`, [shape(1, 'A'), shape(2, 'B', { fill: '#ffff00' }), shape(3, 'C', { ...o })]);

    // ---- rows and thumbnails ----
    await on(`await s.photo('one')`);
    let r = await on(
      `return [s.rows().join(), document.querySelector('#layer-list .li.base').classList.contains('on'), document.querySelector('#layer-dup').disabled]`,
    );
    const head = await on(`return [document.querySelector('#layer-blend').disabled, document.querySelector('#layer-head .tr').tabIndex]`);
    check('with nothing for Blend and Opacity to act on', head.join() === 'true,-1', head);
    check('a photo without layers lists Develop and the Background, which is active', r.join() === '#develop,#background,true,true', r);
    r = await on(`return [s.thumb('.li.base', 0.2, 0.5), s.thumb('.li.base', 0.8, 0.5)]`);
    check('the Background shows the photo', near(r[0], [192, 32, 32, 255]) && near(r[1], [32, 32, 192, 255]), r);
    await on(`await s.set([s.newMask('linear', { cut: true, p0: [0.45, 0.5], p1: [0.55, 0.5] })], [])`);
    r = await on(`return [s.thumb('.li.base', 0.2, 0.5), s.thumb('.li.base', 0.8, 0.5)]`);
    check('and what has been erased from it', r[0][3] < 12 && near(r[1], [32, 32, 192, 255]), r);
    await on(`a.undo(); await a.idle()`);
    r = await on(`return s.thumb('.li.base', 0.2, 0.5)`);
    check('undo brings its thumbnail back', near(r, [192, 32, 32, 255]), r);
    await on(`await s.image('leaf')`);
    r = await on(`return [s.rows().join(), s.thumb('.li.img', 0.5, 0.2), s.thumb('.li.img', 0.5, 0.8)]`);
    check('a picture has its own thumbnail, with its transparency', r[0] === '#develop,leaf,#background' && near(r[1], [32, 192, 32, 255]) && r[2][3] < 12, r);

    // ---- order ----
    await three();
    check('layers are listed from the top', (await rows()) === '#develop,C,B,A,#background', await rows());
    r = await on(`return s.thumb('.li[data-layer="2"]', 0.5, 0.5)`);
    check('a shape shows its colour', near(r, [255, 255, 0, 255]), r);
    const v0 = await on('return s.view()'),
      h0 = await st();
    await drag('C', '.li[data-layer="1"]', true);
    r = await st();
    check(
      'dragging a row moves the layer, as one step',
      (await rows()) === '#develop,B,A,C,#background' && r.hi === h0.hi + 1 && /^Move layer: C/.test(r.label),
      r,
    );
    check(
      'and makes it the active one',
      await on(`const n = document.querySelector('#layer-list .li.on .nm'); return n.textContent === 'C' && n.getAttribute('aria-current') === 'true'`),
    );
    await drag('C', '.li.dev', false);
    check('a drop above everything puts it on top', (await rows()) === '#develop,C,B,A,#background', await rows());
    await drag('B', '.li.base', true);
    r = await st();
    check(
      'under the Background a layer becomes Behind, and is drawn first',
      (await rows()) === '#develop,C,A,#background,B' && r.layers === 'B:behind,A:normal,C:normal',
      r,
    );
    await drag('A', '.li[data-layer="2"]', true);
    r = await st();
    check('two behind keep the order they are listed in', (await rows()) === '#develop,C,#background,B,A' && r.layers === 'B:behind,A:behind,C:normal', r);
    await drag('B', '.li[data-layer="3"]', false);
    r = await st();
    check('back over it, it is Normal again', (await rows()) === '#develop,B,C,#background,A' && /B:normal/.test(r.layers), r);
    const h1 = await st();
    await drag('B', '.li[data-layer="3"]', false);
    check('a drop where it was is no step', (await st()).hi === h1.hi);
    await drag('B', '.li.base', true, false);
    r = await on(`return document.querySelectorAll('.dropa,.dropb').length`);
    await key('Escape');
    await page.mouse.up();
    await idle();
    check(
      'a line shows where it would land, and Esc leaves it',
      r === 1 && (await st()).hi === h1.hi && !(await on(`return document.querySelectorAll('.dropa,.dropb,.drag').length`)),
      r,
    );
    await on(`while (S.cur.hi > arg) a.undo(); await a.idle()`, h0.hi);
    r = await on('return s.view()');
    check('undo puts the order back', (await rows()) === '#develop,C,B,A,#background' && near(r, v0, 0), await st());

    // ---- keyboard ----
    await nm('A').focus();
    await key('Alt+ArrowUp');
    const said = () => on(`const e = document.querySelector('#layer-said'); return e.getAttribute('aria-live') + ': ' + e.textContent`);
    r = [await said()];
    await key('Alt+ArrowUp');
    r.push(await said());
    await idle();
    check(
      'Alt and Up move the layer, which keeps the focus',
      (await rows()) === '#develop,A,C,B,#background' && (await on('return document.activeElement.textContent')) === 'A',
    );
    for (let i = 0; i < 3; i++) await key('Alt+ArrowDown');
    r.push(await said());
    check('and a screen reader hears its new place', r.join(' | ') === 'polite: A, 2 of 3 | polite: A, 1 of 3 | polite: A, behind the photo, 1 of 1', r);
    await idle();
    check('Alt and Down pass the Background', (await rows()) === '#develop,C,B,#background,A' && /A:behind/.test((await st()).layers), await st());
    await key('ArrowUp');
    check('the arrows alone go from row to row', (await on('return document.activeElement.textContent')) === 'Background');
    await key('Enter');
    r = await on(
      `return [document.querySelector('#layer-list .li.on .nm').textContent, document.querySelector('#layer-edit').hidden, document.querySelector('#layer-del').disabled, S.layerSel]`,
    );
    check('Enter picks a row: with the Background no layer is active', r.join() === 'Background,true,true,0', r);

    // ---- the same from the command palette ----
    await three();
    const command = async t => {
      await key('Control+k');
      await page.keyboard.type(t);
      await key('Enter');
      await idle();
    };
    await command('Move layer down');
    r = await rows();
    await command('Move layer up');
    check('the palette moves the active layer', r === '#develop,B,C,A,#background' && (await rows()) === '#develop,C,B,A,#background', [r, await rows()]);
    await on(`document.querySelector('#rtabs [data-tab="develop"]').click()`);
    await command('Rename layer');
    await page.keyboard.type('Top');
    await key('Enter');
    check('and renames it, in the Layers panel', (await rows()) === '#develop,Top,B,A,#background', await rows());

    // ---- a selection, from the panel ----
    await on('await s.set([], [])');
    const lifts = () => on(`return [...document.querySelectorAll('#layer-sel button')].filter(b => b.offsetParent).length`);
    r = [await lifts()];
    await key('Control+a');
    await idle();
    r.push(await lifts());
    await page.locator('#layer-sel-cut').click();
    await page.waitForFunction(() => window.__app.P.layers.length === 1, null, { timeout: 20000 });
    await idle();
    r.push(await lifts(), await on(`return s.thumb('.li.base', 0.2, 0.5)[3]`));
    check('Copy and Cut to layer are in the panel while something is selected, and a cut empties the photo', r.join() === '0,2,0,0', r);

    // ---- names ----
    await three();
    await nm('B').dblclick();
    await page.keyboard.type('Sun & sea');
    await key('Enter');
    r = await st();
    check('a double-click renames', (await rows()) === '#develop,C,Sun & sea,A,#background' && r.label === 'Rename layer: Sun & sea', r);
    await key('F2');
    await page.keyboard.type('never');
    await key('Escape');
    check(
      'F2 does too, and Esc keeps the old name',
      /Sun & sea/.test(await rows()) && (await st()).hi === r.hi && (await on('return document.activeElement.textContent')) === 'Sun & sea',
      await rows(),
    );
    await key('F2');
    await page.keyboard.type('   ');
    await key('Enter');
    check('an empty name changes nothing', (await st()).hi === r.hi && /Sun & sea/.test(await rows()));
    await on(`await s.set([], [{ id: 1, kind: 'text', text: 'Hi', name: 'Hi' }])`);
    const type = t =>
      on(
        `const x = document.querySelector('#layer-text'); x.value = arg; x.dispatchEvent(new Event('input')); x.dispatchEvent(new Event('change')); await a.idle()`,
        t,
      );
    await type('Hello');
    r = await rows();
    await nm('Hello').dblclick();
    await page.keyboard.type('Title');
    await key('Enter');
    await type('Bye');
    check('a text layer is named after its text until it is renamed', r === '#develop,Hello,#background' && (await rows()) === '#develop,Title,#background', [
      r,
      await rows(),
    ]);

    // ---- the tool in hand once no layer is active ----
    const tool = () => on('return S.tool'),
      photoDrag = async () => {
        const q = await on(
          `const v = document.querySelector('#view').getBoundingClientRect(), q = a.viewRect(); return [v.left + q[0], v.top + q[1], q[2], q[3]]`,
        );
        await page.mouse.move(q[0] + q[2] * 0.3, q[1] + q[3] * 0.3);
        await page.mouse.down();
        await page.mouse.move(q[0] + q[2] * 0.6, q[1] + q[3] * 0.6, { steps: 4 });
        await page.mouse.up();
        await idle();
        const out = await on(`return !!S.region + ':' + document.querySelector('#g-tools [data-tool="rect"]').classList.contains('on')`);
        await key('Control+d');
        return out;
      };
    await on(`a.setTool('rect', true); await s.set([], arg)`, [shape(1, 'A')]);
    await nm('A').click();
    r = [await tool()];
    await page.locator('#layer-del').click();
    await idle();
    r.push(await tool(), await photoDrag());
    check('deleting the last layer puts Rectangle back in hand, and a drag on the photo selects', r.join() === 'layer,rect,true:true', r);
    await three();
    await nm('A').click();
    r = [await tool()];
    await page.locator('#layer-del').click();
    await idle();
    r.push(await tool(), await rows());
    check('so does deleting the one above the Background', r.join() === 'layer,rect,#develop,C,B,#background', r);
    await nm('B').click();
    r = [await tool()];
    await nm('Background').click();
    r.push(await tool());
    check('and picking the Background', r.join() === 'layer,rect', r);
    await nm('C').click();
    await page.locator('#layer-del').click();
    await idle();
    check('with another layer active next, that one is ready to move', (await tool()) === 'layer', await tool());
    await on('await s.set([], [])');
    await on(`const L = await import('/js/ui/layers-panel.js'); L.addVectorLayer({ kind: 'shape' }); await a.idle()`);
    r = [await tool()];
    await key('Control+z');
    await idle();
    r.push(await tool());
    check('undoing the only layer puts Rectangle back too', r.join() === 'layer,rect', r);

    // ---- masks, and a copy with one ----
    await on(
      `await s.set([s.newMask('linear', { layer: 1, name: 'Layer mask: A', p0: [0.45, 0.5], p1: [0.55, 0.5] }), s.newMask('radial', { layer: 1, op: 'add', on: false })], arg)`,
      [shape(1, 'A', { w: 1.2, h: 0.8 }), shape(2, 'B')],
    );
    r = await on(
      `return [s.thumb('.li[data-layer="1"] .lmk', 0.1, 0.5), s.thumb('.li[data-layer="1"] .lmk', 0.9, 0.5), document.querySelectorAll('.lmk').length]`,
    );
    check('a mask has its thumbnail, white where the layer shows', near(r[0], [255, 255, 255, 255], 3) && near(r[1], [0, 0, 0, 255], 3) && r[2] === 1, r);
    await page.locator('.li[data-layer="1"] .lmk').click();
    await idle();
    const ed = () =>
      on(
        `return [S.tool, S.layerSel, [...document.querySelectorAll('.lth.ed')].map(t => t.closest('.li').dataset.layer + (t.classList.contains('lmk') ? 'mask' : '')).join(), a.P.masks[S.sel].layer]`,
      );
    check('clicking it takes the mask in hand, with a frame around it', (await ed()).join() === 'linear,1,1mask,1', await ed());
    await page.locator('.li[data-layer="1"] span.lth').click();
    await idle();
    check('clicking the layer goes back', (await ed()).slice(0, 3).join() === 'layer,1,1', await ed());
    // a mask with no tool of its own puts Pan in hand for now, and the tool that others go back to stays Rectangle
    await on(`a.setTool('rect');
      s.kept = a.P.masks[0];
      a.P.masks[0] = s.newMask('lum', { layer: 1, name: 'Layer mask: A' });
      (await import('/js/app/render.js')).syncAll();
      await a.idle()`);
    await page.locator('.li[data-layer="1"] .lmk').click();
    await idle();
    r = [await on('return S.tool')];
    await key('r');
    await key('Enter');
    r.push(await on('return S.tool'));
    check('the thumbnail of a mask with no tool leaves Rectangle as the tool to go back to', r.join() === 'view,rect', r);
    // Sync, Copy and Paste agree that a layer's own masks are not masks to copy
    r = await on(`
      const { libSyncDialog } = await import('/js/ui/library-bar.js'),
        set = () => [...document.querySelectorAll('.dlg .lgrp')].find(l => l.querySelector('input').dataset.g === 'masks').classList.contains('used'),
        out = [];
      libSyncDialog([S.imgs.find(i => i !== S.cur)], S.cur);
      out.push(set());
      (await import('/js/ui/actions.js')).closeDialog();
      return out`);
    check('the Sync dialog does not count a layer’s masks', r.join() === 'false', r);
    await on(
      `a.P.masks[0] = s.kept; (await import('/js/app/render.js')).syncAll(); document.querySelector('#rtabs [data-tab="layers"]').click(); await a.idle()`,
    );
    const v1 = await on('return s.view()');
    await page.locator('#layer-dup').click();
    await idle();
    r = await on(
      `return { m: a.P.masks.map(m => [m.type, m.layer, m.op || '', m.name].join()), ids: new Set(a.P.masks.map(m => m.id)).size, sel: S.layerSel }`,
    );
    check(
      'Duplicate copies the layer above it, with its whole mask',
      (await rows()) === '#develop,B,A copy,A,#background' &&
        r.m.length === 4 &&
        r.ids === 4 &&
        r.m[2] === 'linear,3,,Layer mask: A copy' &&
        /^radial,3,add/.test(r.m[3]) &&
        r.sel === 3,
      r,
    );
    r = await on('return s.view()');
    check('in the same place', near(r, v1, 2), [v1, r]);
    await page.locator('#layer-del').click();
    await idle();
    r = await on('return [a.P.masks.length, S.layerSel]');
    check('Delete takes its mask along, and the row under it is active next', (await rows()) === '#develop,B,A,#background' && r.join() === '2,1', r);
    await page.locator('#layer-list .li[data-layer="2"] .nm').click();
    await page.locator('#layer-add-mask').click();
    await idle();
    r = await on(`const m = a.P.masks[S.sel]; return [S.tool, m.type, m.layer, m.raster.every(v => v === 255)]`);
    check('Mask adds one that hides nothing yet, with the brush', r.join() === 'brush,brush,2,true', r);
    r = await on(`return s.thumb('.li[data-layer="2"] .lmk', 0.5, 0.5)`);
    const R = await on(`const v = document.querySelector('#view').getBoundingClientRect(), q = a.viewRect(); return [v.left + q[0], v.top + q[1], q[2], q[3]]`);
    await page.keyboard.down('Alt');
    await page.mouse.move(R[0] + R[2] * 0.45, R[1] + R[3] / 2);
    await page.mouse.down();
    for (let i = 0; i < 4; i++) await page.mouse.move(R[0] + R[2] * (i % 2 ? 0.45 : 0.55), R[1] + R[3] / 2, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await idle();
    const after = await on(`return s.thumb('.li[data-layer="2"] .lmk', 0.5, 0.5)`);
    check('and its thumbnail follows the brush', r[0] === 255 && after[0] < 60, [r, after]);
    await on(`await s.set(Array.from({ length: 10 }, (_, i) => s.newMask('linear', i ? {} : { layer: 1 })), arg)`, [shape(1, 'A')]);
    const h2 = (await st()).hi;
    await page.locator('#layer-dup').click();
    check('without room for the mask nothing is copied', (await rows()) === '#develop,A,#background' && (await st()).hi === h2);

    // ---- old edits ----
    const old = [shape(1, 'A', { blend: 'multiply' }), shape(2, 'B', { blend: 'behind' }), shape(3, 'C')];
    await on(`await s.set([], arg)`, old);
    await nm('C').click();
    await nm('B').click();
    r = await st();
    check(
      'an edit with a layer behind in the middle is listed, not reordered',
      (await rows()) === '#develop,C,A,#background,B' && r.layers === 'A:multiply,B:behind,C:normal',
      r,
    );

    // ---- another photo, and touch ----
    await three();
    await nm('B').dblclick();
    await page.keyboard.type('lost');
    await on(`await s.photo('two')`);
    r = await on(`return [s.rows().join(), S.cur.hist.length, a.P.layers.length]`);
    check('a photo opened while renaming has its own rows', r[0] === '#develop,#background' && r[2] === 0, r);
    await three();
    r = await on(`
      const li = document.querySelector('.li[data-layer="3"]'), to = document.querySelector('.li.base').getBoundingClientRect(), hi = S.cur.hi,
        go = async el => {
          const b = el.getBoundingClientRect(), ev = (t, y, buttons) => el.dispatchEvent(new PointerEvent(t, { bubbles: true, pointerType: 'touch', pointerId: 7, button: 0, buttons, clientX: b.left + 4, clientY: y }));
          ev('pointerdown', b.top + 4, 1); ev('pointermove', b.top + 20, 1); ev('pointermove', to.top + 4, 1); ev('pointerup', to.top + 4, 0);
          await a.idle();
          return s.rows().join();
        };
      return [await go(li.querySelector('.nm')), await go(li.querySelector('.lth'))]`);
    check('a finger drags by the picture, and scrolls elsewhere', r[0] === '#develop,C,B,A,#background' && r[1] === '#develop,B,A,C,#background', r);

    // ---- Add image…: a file, or a sample photo ----
    await on(`await s.photo('three')`);
    await page.locator('#layer-add').click();
    r = await on(
      `await Promise.all([...document.querySelectorAll('#menu img')].map(i => i.decode())); return [...document.querySelectorAll('#menu button')].map(b => b.textContent)`,
    );
    check('Add image… offers a file and every sample photo', r.join() === 'Choose a file…,Portrait,Manhattan,Waterfall,Beach,Camera', r);
    await page.locator('#layer-add').click();
    check('a second click closes the menu', (await page.locator('#menu').count()) === 0);
    await page.locator('#layer-add').click();
    await page.keyboard.press('Escape');
    check('Escape closes it and goes back to the button', await on(`return !document.querySelector('#menu') && document.activeElement.id === 'layer-add'`));
    await page.locator('#layer-add').click();
    r = [];
    for (const k of ['ArrowDown', 'ArrowUp', 'ArrowUp', 'Tab']) {
      await page.keyboard.press(k);
      r.push(await on(`const f = document.activeElement; return (document.querySelector('#menu') ? 'open:' : 'closed:') + (f.dataset.sample || f.id)`));
    }
    check(
      'the arrows move through the menu and round its ends, and Tab closes it and goes on',
      r.join() === 'open:portrait,open:la-file,open:camera,closed:layer-add-text',
      r,
    );
    await page.locator('#layer-add').click();
    const chooser = page.waitForEvent('filechooser', { timeout: 10000 });
    await page.locator('#la-file').click();
    check('Choose a file… opens the file picker', !!(await chooser));
    await page.locator('#layer-add').click();
    await page.locator('#menu [data-sample="beach"]').click();
    await page.waitForFunction(() => window.__app.P.layers.length === 1, null, { timeout: 15000 });
    await idle();
    r = await on(`const L = a.P.layers[0]; return [L.name, L.w > 500, S.layerSel === L.id, S.cur.name, S.cur.hist[S.cur.hi].label]`);
    check('a sample photo becomes a layer of the open photo', (await rows()) === '#develop,Beach,#background' && r[1] && r[2] && r[3] === 'three', r);
    await on(`await s.photo('four')`);
    await page.locator('#layer-double').click();
    r = await on(`return [document.querySelectorAll('#menu').length, document.querySelector('#menu').getAttribute('aria-label')]`);
    check('Double exposure… opens the same menu', r.join() === '1,Double exposure…', r);
    await page.locator('#menu [data-sample="portrait"]').click();
    await page.waitForFunction(() => window.__app.P.layers.length === 1, null, { timeout: 15000 });
    await idle();
    r = await on(`const L = a.P.layers[0]; return [L.name, L.blend, a.P.masks.filter(m => m.layer === L.id).length]`);
    check('a sample photo there gets the preset', r[0] === 'Portrait' && r[1] !== 'normal', r);
    await on(`await s.photo('five')`);
    await page.locator('#layer-add').click();
    await page.route('**/samples/camera.jpg', q => q.abort());
    await page.locator('#menu [data-sample="camera"]').click();
    await page.waitForFunction(() => /Could not load the sample photo Camera/.test(document.querySelector('#toast').textContent), null, { timeout: 10000 });
    check('one that does not load says so and adds nothing', (await rows()) === '#develop,#background');

    // ---- the box on the photo ----
    await on(`await s.photo('six')`);
    // a hard-edged piece from 0.3 to 0.6 across and 0.3 to 0.55 down, whose picture has a clear margin
    await on(`const { selectionToLayer } = await import('/js/ui/layers-panel.js');
      await s.set([s.newMask('area', { feather: 0, parts: [{ op: 'add', pts: [[0.3, 0.3], [0.6, 0.3], [0.6, 0.55], [0.3, 0.55]] }] })], []);
      await selectionToLayer(0); await a.idle();
      Object.assign(s, { m: await import('/js/ui/masks.js'), t: await import('/js/app/layer-tex.js') });
      // the corners of what shows, in the photo's 0..1; and where a point of the photo is on the page
      s.shown = () => {
        const L = a.P.layers[0], [u0, v0, u1, v1] = s.t.layerSee(L) || [0, 0, 1, 1];
        return [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(p => s.VL.toSrc(L, S.cur.w / S.cur.h, ...p));
      };
      s.at = (u, v) => { const r = document.querySelector('#view').getBoundingClientRect(), p = s.m.src2scr([u, v]); return [r.left + p[0], r.top + p[1]]; }`);
    const pt = (u, v) => on('return s.at(...arg)', [u, v]),
      grip = async (u, v) => {
        await page.mouse.move(...(await pt(u, v)));
        await idle();
        return on(`const v = document.querySelector('#view'); return v.dataset.grip + ' ' + getComputedStyle(v).cursor.split(' ').pop()`);
      },
      span = q => [q[0][0], q[0][1], q[2][0], q[2][1]];
    r = span(await on('return s.shown()'));
    check('a piece’s box follows what shows of it', near(r, [0.3, 0.3, 0.6, 0.55], 0.003), r);
    r = [await grip(0.6, 0.55), await grip(0.6, 0.3), await grip(0.45, 0.42), await grip(0.9, 0.9)];
    check('the cursor says what a drag does', r.join() === 'nwse nwse-resize,nesw nesw-resize,move move, auto', r);
    const top = await pt(0.45, 0.3);
    await page.mouse.move(top[0], top[1] - 26);
    await idle();
    r = await on(`const v = document.querySelector('#view'); return [v.dataset.grip, getComputedStyle(v).cursor]`);
    check('and the round handle has one for turning', r[0] === 'rot' && /^url\(.*grab$/.test(r[1]), r);
    await page.mouse.down();
    await page.mouse.move(top[0] + 60, top[1], { steps: 5 });
    await page.mouse.up();
    await idle();
    r = await on('const q = s.shown(); return [a.P.layers[0].rot, (q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2]');
    check('turning goes round the middle of what shows', r[0] > 10 && near(r.slice(1), [0.45, 0.425], 0.002), r);
    await on('a.undo(); await a.idle()');
    await page.mouse.move(...(await pt(0.6, 0.55)));
    await page.mouse.down();
    await page.mouse.move(...(await pt(0.75, 0.675)), { steps: 5 });
    await page.mouse.up();
    await idle();
    r = span(await on('return s.shown()'));
    check('a corner follows the mouse, about the middle of what shows', near(r, [0.15, 0.175, 0.75, 0.675], 0.006), r);
    await page.locator('#layer-fit').click();
    await idle();
    r = span(await on('return s.shown()')); // 0.3 x 0.25 of a 3:2 photo: the width reaches the edges
    check('Fit inside takes what shows to the photo’s edges', near(r, [0, 0.0833, 1, 0.9167], 0.003), r);
    // flipped, the piece's margin is on the other side: the box and the round handle above it must follow
    await on('a.P.layers[0].scale /= 2; await s.set([], [a.P.layers[0]])');
    await page.locator('#layer-flipv').click();
    await idle();
    r = await on('const q = s.shown(); return [a.P.layers[0].flipV, a.P.layers[0].flipH, q[0][1] > q[2][1], (q[0][0] + q[2][0]) / 2, q[2][1], q[0][1]]');
    check('Flip vertical turns the layer upside down', r.slice(0, 3).join() === 'true,false,true', r);
    const up = await pt(r[3], r[4]),
      low = await pt(r[3], r[5]);
    const holds = [];
    for (const [px, py] of [
      [up[0], up[1] - 26],
      [low[0], low[1] + 26],
    ]) {
      await page.mouse.move(px, py);
      await idle();
      holds.push(await on(`return document.querySelector('#view').dataset.grip || 'none'`));
    }
    check('and its round handle stays on top', holds.join() === 'rot,none', holds);
    for (const [kind, L] of [
      ['a shape', shape(1, 'A', { w: 0.6, h: 0.2 })],
      ['a text', { id: 1, kind: 'text', text: 'Hello', name: 'Hello' }],
    ]) {
      await on(`await s.set([], [arg])`, L);
      await page.locator('#layer-fit').click();
      await idle();
      r = await on('return s.VL.size(a.P.layers[0], 1.5)');
      check('Fit inside takes ' + kind + ' to them too', Math.abs(Math.max(r[0] / 1.5, r[1]) - 1) < 1e-6 && r[0] <= 1.500001 && r[1] <= 1.000001, r);
    }

    // ---- photos edited with nothing but a painted mask or a picture ----
    r = await on(`const { newP, isEdited } = await import('/js/core/model.js'), { LIB_SEL_BY } = await import('/js/ui/library.js'),
        by = n => LIB_SEL_BY.find(q => q[0] === n)[1],
        out = [];
      for (const o of [{}, { masks: [s.newMask('brush')] }, { layers: s.VL.sanitize([{ id: 1, src: 'layer:x', w: 4, h: 3 }]) }, { exposure: 1 }]) {
        const i = { P: { ...newP(), ...o } };
        out.push([isEdited(i.P), by('Edited')(i), by('Not edited')(i)].map(Number).join(''));
      }
      return out`);
    check('a photo with only a painted mask or a picture layer counts as edited', r.join() === '001,110,110,110', r);

    // ---- Sky and Subject masks that come without their pixels ----
    r =
      await on(`const beach = S.imgs.find(i => i.key === 'beach'), { selectImage } = await import('/js/app/photos.js'), { addMask } = await import('/js/ui/masks.js');
      selectImage(beach); await a.idle();
      a.P.masks = []; a.commit('none');
      const m = addMask('sky', true);
      m.adj.exposure = -3; a.commit('dark');
      (await import('/js/app/render.js')).invalidate(0); await a.idle();
      const was = m.raster.slice(), px = a.pixel(0.5, 0.05), code = a.recipeCode(a.P);
      a.undo(); a.undo(); await a.idle();
      const none = a.pixel(0.5, 0.05), ok = a.applyCode(code);
      await a.idle();
      const n = a.P.masks[0].raster;
      return { ok, off: n ? n.reduce((q, v, i) => Math.max(q, Math.abs(v - was[i])), 0) : 'no pixels', px, none, now: a.pixel(0.5, 0.05), kept: !!S.cur.hist[S.cur.hi].P.masks[0].raster }`);
    check(
      'a Sky mask from a link is found again in the photo',
      r.ok && r.off === 0 && r.kept && near(r.now, r.px.slice(0, 3), 2) && !near(r.now, r.none.slice(0, 3), 12),
      r,
    );
    const sky = r.px;
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.__app.libReady() && window.__app.S.cur && window.__app.S.imgs.some(i => i.key === 'beach'), null, {
      timeout: 30000,
    });
    r = await page.evaluate(async () => {
      const a = window.__app,
        { selectImage } = await import('/js/app/photos.js');
      selectImage(a.S.imgs.find(i => i.key === 'beach'));
      await a.idle();
      return { raster: !!a.P.masks[0].raster, now: a.pixel(0.5, 0.05) };
    });
    check('and so is one in a sample photo’s saved edits', r.raster && near(r.now, sky.slice(0, 3), 2), r);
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
