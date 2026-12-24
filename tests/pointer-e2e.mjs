// Pointer handling on the photo: every tool and gesture (drag, hold, wheel, double click, touch, pinch, cancel, H-held pan,
// steering a look in Simple) is driven with real pointer events, and the page must raise no error. The agent suites call
// the editing tools directly and never press on the photo, so a handler that reads a name it cannot see (as in a module
// move) would pass them all and break on the first click.
// usage: node tests/pointer-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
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
async function until(fn, ms = 15000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) {
    v = await fn();
    if (v) return v;
    await sleep(250);
  }
  return v;
}

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-ptr-'),
    EXPORTS = tmpDir('vignette-ptr-exports-');
  let srv;
  let browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errs = [];
    await exposeHooks(page);
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n')[1]));
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    });
    await page.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await until(() =>
      page.evaluate(() => {
        const c = window.__vignetteAgent && window.__vignetteAgent.current();
        return !!(c && c.name);
      }),
    );
    await page.evaluate(() => {
      if (document.querySelector('#app').dataset.mode !== 'pro') document.querySelector('#mode-seg [data-m="pro"]').click();
    });
    await sleep(300);
    const r = await page.locator('#view').boundingBox();
    const cx = r.x + r.width / 2,
      cy = r.y + r.height / 2,
      m = page.mouse;
    // a pointer event sent straight to the photo, for touch and pen, which the mouse API cannot make
    // synthetic pointers are not active ones, so the browser refuses to capture them
    await page.evaluate(() => {
      const v = document.querySelector('#view');
      v.setPointerCapture = () => {};
      v.releasePointerCapture = () => {};
    });
    const ptr = (type, id, x, y, kind = 'touch', extra = {}) =>
      page.evaluate(
        ([type, id, x, y, kind, extra]) =>
          document.querySelector('#view').dispatchEvent(
            new PointerEvent(type, {
              pointerId: id,
              pointerType: kind,
              isPrimary: id === 1,
              clientX: x,
              clientY: y,
              button: 0,
              buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
              pressure: 0.5,
              bubbles: true,
              cancelable: true,
              ...extra,
            }),
          ),
        [type, id, x, y, kind, extra],
      );
    const drag = async (dx = 70, dy = 40, hold = 0) => {
      await m.move(cx, cy);
      await m.down();
      if (hold) await sleep(hold);
      await m.move(cx + dx, cy + dy, { steps: 6 });
      await m.move(cx - dx / 2, cy + dy, { steps: 4 });
      await m.up();
      await sleep(60);
    };
    const clean = label => {
      check(label, !errs.length, errs.join(' | '));
      errs.length = 0;
    };

    // Colour grading starts collapsed, so its wheels could not be drawn at load: opening it must draw them
    const inked = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('#sec-grade .wheel canvas')].map(c => {
          const r = c.getBoundingClientRect();
          if (!r.width || !c.width) return 0;
          const a = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          let n = 0;
          for (let i = 3; i < a.length; i += 4) if (a[i]) n++;
          return n;
        }),
      );
    await page.evaluate(() => {
      const s = document.querySelector('#sec-grade');
      if (!s.classList.contains('shut')) s.querySelector('h3').click();
    });
    await page.click('#sec-grade > h3');
    await sleep(300);
    const ink = await inked();
    check('Colour grading opened: its three wheels are drawn', ink.length === 3 && ink.every(n => n > 100), JSON.stringify(ink));
    await page.click('#sec-grade > h3');
    clean('Colour grading opened and closed');

    // the same for the tone curve's canvas: it must not be blank when its section opens
    const curveInk = () =>
      page.evaluate(() => {
        const c = document.querySelector('#curve'),
          r = c.getBoundingClientRect();
        if (!r.width || !c.width) return 0;
        const a = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < a.length; i += 4) if (a[i]) n++;
        return n;
      });
    await page.evaluate(() => {
      const s = document.querySelector('#sec-curve');
      if (!s.classList.contains('shut')) s.querySelector('h3').click();
      // wipe what an earlier draw left, as at a start-up with the section shut
      const c = document.querySelector('#curve');
      c.width = c.height = 0;
    });
    await page.click('#sec-curve > h3');
    await sleep(300);
    const cInk = await curveInk();
    check('Tone curve opened: its canvas is drawn', cInk > 100, String(cInk));
    await page.click('#sec-curve > h3');
    clean('Tone curve opened and closed');

    // keyboard reach: a shut section header is a button that Enter opens; presets, History and the grading wheels work from keys
    await page.evaluate(() => {
      const s = document.querySelector('#sec-grade');
      if (!s.classList.contains('shut')) s.querySelector('h3').click();
      document.querySelector('#sec-grade > h3 .hd').focus();
    });
    const hdr = () =>
      page.evaluate(() => {
        const b = document.querySelector('#sec-grade > h3 .hd');
        return { exp: b.getAttribute('aria-expanded'), shut: b.closest('.sec').classList.contains('shut'), focus: document.activeElement === b };
      });
    const h0 = await hdr();
    await page.keyboard.press('Enter');
    await sleep(100);
    const h1 = await hdr();
    check('Section header: a shut header is a focused button, aria-expanded=false', h0.focus && h0.shut && h0.exp === 'false', JSON.stringify(h0));
    check('Section header: Enter opens it and aria-expanded flips to true', !h1.shut && h1.exp === 'true', JSON.stringify(h1));
    await page.keyboard.press('Space');
    await sleep(100);
    const h2 = await hdr();
    check('Section header: Space shuts it again, aria-expanded=false', h2.shut && h2.exp === 'false', JSON.stringify(h2));
    await page.evaluate(() => document.querySelector('#sec-grade > h3').click());
    const h3x = await hdr();
    check('Section header: opened programmatically (as the palette does), aria-expanded follows', h3x.exp === 'true', JSON.stringify(h3x));

    const histLen = () => page.evaluate(() => window.__app.S.cur.hist.length);
    const gradeNow = () => page.evaluate(() => window.__app.P.grade.sh.slice(0, 2));
    await page.evaluate(() => document.querySelector('#sec-grade .wheel canvas').focus());
    const n0 = await histLen(),
      g0 = await gradeNow();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowUp');
    await sleep(100);
    const n1 = await histLen(),
      g1 = await gradeNow();
    check('Grading wheel: ArrowRight turns the hue and ArrowUp adds saturation', g1[0] === g0[0] + 1 && g1[1] === g0[1] + 1, JSON.stringify([g0, g1]));
    check('Grading wheel: the key actions add History entries (one per action, merged within a moment)', n1 === n0 + 1, n0 + ' -> ' + n1);
    await page.keyboard.press('Shift+ArrowLeft');
    const g2 = await gradeNow();
    check('Grading wheel: Shift+ArrowLeft turns the hue 15 degrees', g2[0] === (g1[0] - 15 + 360) % 360, JSON.stringify([g1, g2]));
    await page.keyboard.press('Home');
    const g3 = await gradeNow();
    const n3 = await histLen();
    await page.keyboard.press('Home');
    check('Grading wheel: Home resets, and a repeated Home adds no entry', g3[0] === 0 && g3[1] === 0 && (await histLen()) === n3, JSON.stringify(g3));
    const wl = await page.evaluate(() => {
      const c = document.querySelector('#sec-grade .wheel canvas');
      return ['role', 'aria-label', 'aria-valuetext'].map(a => c.getAttribute(a)).join('|');
    });
    check('Grading wheel: has a slider role, a label and a value text', /^slider\|Shadows tint\|Hue \d+°, saturation \d+%$/.test(wl), wl);
    await page.evaluate(() => document.querySelector('#sec-grade > h3').click());

    // presets and History: the row's name is a button, so Tab reaches it and Enter acts
    const tabs = await page.evaluate(() => [...document.querySelectorAll('#ltabs .tab')].map(b => b.textContent));
    const openLtab = async re => {
      await page.evaluate(re => {
        for (const b of document.querySelectorAll('#ltabs .tab')) if (new RegExp(re, 'i').test(b.textContent)) b.click();
      }, re.source);
      await sleep(150);
    };
    await openLtab(/presets/);
    await page.evaluate(() => {
      const s = document.querySelector('#sec-presets');
      if (s.classList.contains('shut')) s.querySelector('h3').click();
    });
    const row = await page.evaluate(() => {
      const b = document.querySelector('#preset-list .li button.nm');
      b.focus();
      return b.textContent;
    });
    const hn = await histLen();
    await page.keyboard.press('Enter');
    await sleep(200);
    const hn1 = await histLen();
    check(
      'Preset row: its name is a focusable button and Enter applies the preset (one History entry)',
      hn1 === hn + 1,
      row + ' ' + hn + ' -> ' + hn1 + ' tabs ' + tabs,
    );
    await openLtab(/history/);
    await page.evaluate(() => {
      const s = document.querySelector('#sec-history');
      if (s.classList.contains('shut')) s.querySelector('h3').click();
    });
    const hi0 = await page.evaluate(() => window.__app.S.cur.hi);
    await page.evaluate(() => {
      const bs = document.querySelectorAll('#hist-list .li button.nm');
      bs[1].focus();
    });
    await page.keyboard.press('Enter');
    await sleep(200);
    const hi1 = await page.evaluate(() => window.__app.S.cur.hi);
    check('History row: Enter on the second newest row jumps back to that step', hi1 === hi0 - 1, hi0 + ' -> ' + hi1);

    const dial = await page.evaluate(() => {
      return [...document.querySelectorAll('canvas[role=slider]')].map(c => [c.getAttribute('aria-valuemin'), c.getAttribute('aria-valuemax')]);
    });
    check(
      'Simple dial: aria-valuemin and aria-valuemax are set once it is bound',
      dial.some(([a, b]) => a !== null && b !== null),
      JSON.stringify(dial),
    );
    clean('Keyboard reach: section header and grading wheel');

    // pro mode: the view tool
    await drag();
    clean('a plain drag on the photo');
    await drag(60, 20, 450);
    clean('a press held for the 100% loupe, then dragged');
    await m.move(cx, cy);
    await m.wheel(0, -400);
    await sleep(120);
    await m.wheel(0, 400);
    await sleep(120);
    clean('the wheel zooms in and out');
    await m.dblclick(cx, cy);
    await sleep(150);
    await drag(50, 30);
    await m.dblclick(cx, cy);
    await sleep(150);
    clean('a double click toggles 100%, and a drag pans while zoomed');
    await page.keyboard.down('h');
    await drag(60, 30);
    await page.keyboard.up('h');
    clean('H held and dragged pans');

    // every tool that takes presses on the photo
    for (const t of ['crop', 'wb', 'heal', 'brush', 'linear', 'radial', 'paint', 'frame']) {
      await page.evaluate(t => window.__app.setTool(t, true), t);
      await sleep(120);
      await drag(60, 30);
      await m.click(cx + 20, cy + 20);
      await sleep(60);
      clean('the ' + t + ' tool: drag and click');
    }
    for (const mode of ['lum', 'color', 'curve']) {
      await page.evaluate(mode => {
        window.__app.setTool('view', true);
        window.__app.S.targetMode = mode;
        window.__app.setTool('target', true);
      }, mode);
      await sleep(120);
      await drag(40, 50);
      clean('touch to adjust, ' + mode);
    }
    await page.evaluate(() => window.__app.setTool('view', true));
    await sleep(100);

    // touch: one finger, a long hold, two fingers pinching, a cancelled press, a pen
    await ptr('pointerdown', 1, cx, cy);
    for (let i = 1; i <= 5; i++) await ptr('pointermove', 1, cx + i * 12, cy + i * 6);
    await ptr('pointerup', 1, cx + 60, cy + 30);
    await sleep(60);
    clean('one finger drags');
    await ptr('pointerdown', 1, cx, cy);
    await sleep(500);
    await ptr('pointerup', 1, cx, cy);
    await sleep(60);
    clean('one finger held');
    await ptr('pointerdown', 1, cx - 40, cy);
    await ptr('pointerdown', 2, cx + 40, cy);
    for (let i = 1; i <= 5; i++) {
      await ptr('pointermove', 1, cx - 40 - i * 10, cy);
      await ptr('pointermove', 2, cx + 40 + i * 10, cy);
    }
    await ptr('pointerup', 2, cx + 90, cy);
    await ptr('pointerup', 1, cx - 90, cy);
    await sleep(60);
    clean('two fingers pinch');
    await ptr('pointerdown', 1, cx - 40, cy);
    await ptr('pointerdown', 2, cx + 40, cy);
    await sleep(300);
    await ptr('pointercancel', 2, cx + 40, cy);
    await ptr('pointercancel', 1, cx - 40, cy);
    await sleep(300);
    clean('two fingers held, then cancelled');
    // a second finger landing in the middle of a crop: what the first one did stays, as a History step
    {
      const st = () =>
        page.evaluate(() => {
          const A = window.__app,
            I = A.S.cur;
          return { crop: A.P.geo.crop.slice(), hist: I.hist.length, label: I.hist[I.hi].label, kept: I.hist[I.hi].P.geo.crop.slice() };
        });
      await page.evaluate(() => {
        const A = window.__app;
        A.zoomFit();
        A.P.geo.crop = [0.2, 0.2, 0.5, 0.5];
        A.setTool('crop', true);
      });
      await sleep(200);
      const c0 = await st();
      await ptr('pointerdown', 1, cx - 30, cy - 30);
      await ptr('pointermove', 1, cx + 10, cy);
      await ptr('pointerdown', 2, cx + 120, cy + 60);
      await ptr('pointerup', 2, cx + 120, cy + 60);
      await ptr('pointerup', 1, cx + 10, cy);
      const c1 = await st();
      check(
        'crop: a second finger ends the drag, and its History step holds the crop',
        c1.hist === c0.hist + 1 && c1.label === 'Crop' && c1.crop.join() !== c0.crop.join() && c1.kept.join() === c1.crop.join(),
        JSON.stringify([c0, c1]),
      );
      await page.evaluate(() => {
        const A = window.__app;
        A.P.geo.crop = [0, 0, 1, 1];
        A.setTool('view', true);
        A.commit('test: whole picture');
      });
      clean('a second finger in the middle of a crop');
    }
    // heal by touch: a tap places a spot, a pinch zooms and places none, a cancelled drag puts the spot back and lets go of it
    {
      const st = () =>
        page.evaluate(() => {
          const A = window.__app;
          return { n: A.P.spots.length, xy: A.P.spots.map(o => [o.x, o.y]), zoom: A.S.zoom, hist: A.S.cur.hist.length, hi: A.S.cur.hi };
        });
      await page.evaluate(() => {
        const A = window.__app;
        A.zoomFit();
        A.P.spots.length = 0;
        A.setTool('heal', true);
      });
      await sleep(150);
      await ptr('pointerdown', 1, cx, cy);
      const h0 = await st();
      await ptr('pointerup', 1, cx, cy);
      const h1 = await st();
      check('heal: a tap places one spot, when the finger lifts', h0.n === 0 && h1.n === 1, JSON.stringify([h0.n, h1.n]));
      await ptr('pointerdown', 1, cx, cy);
      await ptr('pointermove', 1, cx + 50, cy + 30);
      const moved = await st();
      await ptr('pointercancel', 1, cx + 50, cy + 30);
      await ptr('pointermove', 1, cx + 90, cy + 60);
      const h2 = await st();
      check(
        'heal: a cancelled drag puts the spot back and adds no History step',
        JSON.stringify(moved.xy) !== JSON.stringify(h1.xy) && JSON.stringify(h2.xy) === JSON.stringify(h1.xy) && h2.hi === h1.hi,
        JSON.stringify([h1, moved, h2]),
      );
      await ptr('pointerdown', 1, cx - 120, cy - 60);
      await ptr('pointerdown', 2, cx - 40, cy - 60);
      for (let i = 1; i <= 5; i++) {
        await ptr('pointermove', 1, cx - 120 - i * 20, cy - 60);
        await ptr('pointermove', 2, cx - 40 + i * 20, cy - 60);
      }
      await ptr('pointerup', 2, cx + 60, cy - 60);
      await ptr('pointerup', 1, cx - 220, cy - 60);
      await sleep(60);
      const h3 = await st();
      check('heal: a pinch zooms and places no spot', h3.n === 1 && h3.hi === h1.hi && h3.zoom !== h1.zoom, JSON.stringify([h1, h3]));
      await page.evaluate(() => {
        const A = window.__app;
        A.P.spots.length = 0;
        A.zoomFit();
        A.setTool('view', true);
      });
      clean('heal by touch: tap, cancelled drag, pinch');
    }
    await ptr('pointerdown', 1, cx, cy, 'pen', { pressure: 0.8 });
    await ptr('pointermove', 1, cx + 30, cy + 10, 'pen', { pressure: 0.3 });
    await ptr('pointerup', 1, cx + 30, cy + 10, 'pen');
    await sleep(60);
    clean('a pen press');
    await page.evaluate(() => document.querySelector('#view').dispatchEvent(new PointerEvent('pointerleave', { bubbles: false })));
    clean('the pointer leaves the photo');

    // an edit whose Before has its own pass (Auto), the split on, then the wheel zooms past the proxy size: the Before
    // target made at the new size used to land on the texture unit its own pass samples, and that draw was refused (black)
    await page.evaluate(() => {
      const A = window.__app;
      A.zoomFit();
      document.querySelector('#b-auto').click();
      if (!A.S.splitOn) document.querySelector('#b-split').click();
    });
    await sleep(1200);
    const b0 = await page.evaluate(() => window.__app.beforeMean());
    await m.move(cx, cy);
    for (let i = 0; i < 4; i++) {
      await m.wheel(0, -300);
      await sleep(250);
    }
    await sleep(800);
    const b1 = await page.evaluate(() => window.__app.beforeMean());
    check(
      'Before is not black after the wheel zooms the split in',
      !!(b0 && b1 && b1.w > b0.w && b1.mean > 20 && Math.abs(b1.mean - b0.mean) < 15),
      JSON.stringify({ b0, b1 }),
    );
    clean('the split while zooming');
    await page.evaluate(() => {
      const A = window.__app;
      if (A.S.splitOn) document.querySelector('#b-split').click();
      A.zoomFit();
    });

    // Simple mode: a look is on, and a drag steers it; a still hold compares; a double tap resets
    await page.evaluate(() => {
      document.querySelector('#mode-seg [data-m="simple"]').click();
    });
    await sleep(400);
    await page.evaluate(() => {
      const A = window.__app;
      A.S.stool = 'looks';
      const L = A.LOOKS.find(l => l.id !== 'none');
      A.set('look', L.id);
    });
    await sleep(500);
    await drag(90, 40);
    clean('Simple: a drag steers the look');
    await drag(0, 0, 450);
    clean('Simple: a still hold compares with the original');
    await m.dblclick(cx, cy);
    await sleep(150);
    clean('Simple: a double tap');
    await ptr('pointerdown', 1, cx, cy);
    await sleep(300);
    await ptr('pointermove', 1, cx + 50, cy + 20);
    await ptr('pointerup', 1, cx + 50, cy + 20);
    await sleep(60);
    clean('Simple: a finger hold, then a drag');

    // animations in flight when the control or the photo changes (no ?instant=1: the coasts and tweens are the subject).
    // A dial of its own, on two develop keys, driven by pointer events; a flick leaves it coasting
    const pg = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await exposeHooks(pg);
    pg.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n')[1]));
    await pg.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    });
    await pg.goto(ORIGIN + '/', { waitUntil: 'load' });
    await until(() => pg.evaluate(() => !!(window.__app && window.__app.S.imgs.length > 1 && window.__app.S.cur)));
    await pg.evaluate(() => {
      const A = window.__app,
        host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:0;top:0;width:300px;z-index:99999';
      document.body.append(host);
      const cfg = k => ({ label: k, name: k, min: -100, max: 100, def: 0, get: () => A.P[k], set: v => (A.P[k] = v) });
      const dl = A.dial(cfg('exposure'));
      host.append(dl);
      const cv = dl.querySelector('canvas');
      cv.setPointerCapture = () => {};
      const ev = (t, x) =>
        cv.dispatchEvent(new PointerEvent(t, { pointerId: 1, pointerType: 'mouse', clientX: x, clientY: 20, button: 0, bubbles: true, cancelable: true }));
      const raf = () => new Promise(r => requestAnimationFrame(() => r()));
      window.__dl = {
        cfg,
        dl,
        ev,
        async flick() {
          ev('pointerdown', 250);
          for (let i = 1; i <= 6; i++) {
            await raf();
            ev('pointermove', 250 - i * 10);
          }
          ev('pointerup', 190);
        },
        hist: () => A.S.cur.hist.map(h => h.label),
      };
    });
    const dlg = await pg.evaluate(async () => {
      const A = window.__app,
        D = window.__dl,
        h0 = D.hist().length;
      // M1: flick Exposure, then bind the dial to Contrast while it coasts: Contrast is not written, Exposure lands in History
      await D.flick();
      const mid = A.P.exposure;
      D.dl.bind(D.cfg('contrast'));
      await new Promise(r => setTimeout(r, 700));
      const m1 = { mid, exposure: A.P.exposure, contrast: A.P.contrast, labels: D.hist().slice(h0) };
      // M2: flick again, catch it with a still tap: the flick keeps its History entry
      D.dl.bind(D.cfg('exposure'));
      const h1 = D.hist().length;
      await D.flick();
      await new Promise(r => setTimeout(r, 80));
      const a = A.P.exposure;
      await new Promise(r => setTimeout(r, 60));
      const coasting = A.P.exposure !== a;
      D.ev('pointerdown', 150);
      D.ev('pointerup', 150);
      await new Promise(r => setTimeout(r, 400));
      const m2 = { coasting, labels: D.hist().slice(h1), top: A.S.cur.hist.at(-1).P.exposure, now: A.P.exposure };
      return { m1, m2 };
    });
    check(
      'a dial rebound mid-coast lands on its old control: the new one is untouched',
      dlg.m1.mid > 0 && dlg.m1.contrast === 0 && dlg.m1.exposure >= dlg.m1.mid && dlg.m1.labels.length === 1 && /^exposure /.test(dlg.m1.labels[0]),
      JSON.stringify(dlg.m1),
    );
    check(
      'catching a coasting dial keeps the flick as a History entry',
      dlg.m2.coasting && dlg.m2.labels.length === 1 && /^exposure /.test(dlg.m2.labels[0]) && dlg.m2.top === dlg.m2.now,
      JSON.stringify(dlg.m2),
    );
    // a preset tween (420 ms) then another photo: the old photo gets the preset, the new one nothing
    const sw = await pg.evaluate(async () => {
      const A = window.__app,
        I0 = A.S.cur,
        i1 = A.S.imgs.findIndex(x => x !== I0),
        I1 = A.S.imgs[i1],
        p1 = JSON.stringify(I1.P),
        n1 = I1.hist.length,
        n0 = I0.hist.length;
      A.applyDevelop({ saturation: 37 }, 'Preset: test');
      await new Promise(r => setTimeout(r, 100));
      A.selectImage(i1);
      await new Promise(r => setTimeout(r, 800));
      return {
        cur: A.S.cur === I1,
        newHist: I1.hist.length - n1,
        newSame: JSON.stringify(I1.P) === p1 && JSON.stringify(A.P) === p1,
        oldLabels: I0.hist.slice(n0).map(h => h.label),
        oldSat: I0.P.saturation,
      };
    });
    check(
      'a preset tween cut off by a photo switch is committed on the old photo, nothing on the new one',
      sw.cur && sw.newHist === 0 && sw.newSame && sw.oldLabels.join() === 'Preset: test' && sw.oldSat === 37,
      JSON.stringify(sw),
    );
    // Sky on a photo without one (Portrait): no mask is added, and Recompute keeps a mask that is there, with no History step
    const ns = await pg.evaluate(async () => {
      const A = window.__app,
        toast = () => document.querySelector('#toast').textContent,
        i = A.S.imgs.findIndex(x => x.key === 'portrait');
      if (i < 0) return { missing: A.S.imgs.map(x => x.key) };
      A.selectImage(i);
      for (let k = 0; k < 100 && !(A.S.cur === A.S.imgs[i] && A.S.cur.proxy); k++) await new Promise(r => setTimeout(r, 50));
      const I = A.S.cur,
        none = A.addMask('sky', true),
        said = toast(),
        masks = A.P.masks.length;
      A.addMask('brush', true);
      const raster = A.P.masks[0].raster.fill(200);
      Object.assign(A.P.masks[0], { type: 'sky', name: 'Sky', feather: 0 });
      (await import('/js/app/render.js')).syncAll();
      const n = I.hist.length,
        re = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Recompute');
      if (!re) return { said, noButton: true };
      re.click();
      return { none: none === null, said, masks, again: toast(), kept: A.P.masks[0].raster === raster && raster[0] === 200, steps: I.hist.length - n };
    });
    check(
      'a photo with no sky gets no Sky mask, and Recompute keeps the mask it has',
      ns.none && /No sky found/.test(ns.said) && ns.masks === 0 && /No sky found/.test(ns.again) && ns.kept && ns.steps === 0,
      JSON.stringify(ns),
    );
    await pg.context().close();
    clean('animations across a rebind and a photo switch');

    // the cull bar: its buttons lie on the photo, whose own press handler must leave them alone
    const cp = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await exposeHooks(cp);
    cp.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n')[1]));
    await cp.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    });
    cp.setDefaultTimeout(5000);
    await cp.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await cp.waitForFunction(() => window.__app.libReady() && window.__app.S.cur, null, { timeout: 30000 });
    await cp.evaluate(() => window.__app.setMode('pro'));
    const bar = () =>
      cp.evaluate(() => {
        const S = window.__app.S,
          q = s => document.querySelector(s);
        return {
          cull: !!S.cull,
          rating: S.cur.lib ? S.cur.lib.rating : null,
          advance: S.cullAdvance,
          stars: document.querySelectorAll('#cullhud .cst').length,
          text: q('#cullhud').textContent,
          size: [q('#view').clientWidth / innerWidth, q('#app').clientHeight / innerHeight],
        };
      });
    await cp.keyboard.press('c');
    const sb = await bar();
    check('the cull bar of a sample photo has no stars, and says why', sb.cull && sb.stars === 0 && /can’t be rated/.test(sb.text), JSON.stringify(sb));
    const kept = () => cp.evaluate(() => JSON.stringify([window.__app.S.cur.name, window.__app.S.cur.lib || null, window.__app.S.brush.erase]));
    const k0 = await kept();
    const moved = [];
    for (const k of ['1', '5', '0', 'p', 'x', 'u', '6']) {
      await cp.keyboard.press(k);
      await sleep(300); // auto-advance waits 260 ms
      if ((await kept()) !== k0) moved.push(k + ' ' + (await kept()));
    }
    check('the rating keys do nothing to a sample photo, nor to the brush', moved.length === 0, JSON.stringify([k0, moved]));
    await cp.click('#cull-done');
    check('Done leaves cull', !(await bar()).cull);
    await cp.evaluate(async () => {
      const a = window.__app,
        cv = new OffscreenCanvas(90, 60);
      cv.getContext('2d').fillRect(0, 0, 90, 60);
      await a.openFiles([new File([await cv.convertToBlob()], 'cullme.png', { type: 'image/png' })]);
    });
    await cp.waitForFunction(() => window.__app.S.cur.name === 'cullme' && window.__app.S.cur.lib, null, { timeout: 15000 });
    for (const mode of ['pro', 'simple']) {
      await cp.evaluate(m => window.__app.setMode(m), mode);
      await cp.keyboard.press('c');
      await cp.click('#cull-adv');
      const b0 = await bar();
      await cp.click('#cullhud .cst:nth-child(' + (mode === 'pro' ? 3 : 4) + ')');
      const b1 = await bar();
      await cp.click('#cull-adv');
      await cp.click('#cull-done');
      const b2 = await bar();
      check(
        mode + ': a click on the cull bar rates the photo, turns auto-advance off and on, and leaves',
        b0.cull && !b0.advance && b1.rating === (mode === 'pro' ? 3 : 4) && b2.advance && !b2.cull,
        JSON.stringify([b0, b1, b2]),
      );
    }
    await cp.evaluate(() => window.__app.setMode('pro'));
    const sizes = [];
    for (const c of ['', 'hide-l', 'hide-r', 'hide-l hide-r']) {
      await cp.evaluate(k => k && document.querySelector('#app').classList.add(...k.split(' ')), c);
      await cp.keyboard.press('c');
      sizes.push(...(await bar()).size);
      await cp.keyboard.press('c');
      await cp.evaluate(() => document.querySelector('#app').classList.remove('hide-l', 'hide-r'));
    }
    check(
      'culling in Pro fills the window, with either panel hidden or not',
      sizes.every(v => v === 1),
      JSON.stringify(sizes),
    );
    await cp.context().close();
    clean('the cull bar');

    // the hint line shows at the top of the photo, clear of the bars at its bottom and of a toast
    for (const [w, h] of [
      [1400, 900],
      [390, 844],
    ]) {
      const hp = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
      await exposeHooks(hp);
      hp.on('pageerror', e => errs.push(String(e)));
      await hp.addInitScript(() => {
        try {
          localStorage.setItem('lumens.inviteOff', 'true');
        } catch (e) {}
      });
      await hp.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
      await until(() => hp.evaluate(() => !!window.__vignetteAgent?.current()?.name));
      for (const mode of ['pro', 'simple']) {
        const got = await hp.evaluate(async mode => {
          const a = window.__app,
            { hint } = await import('/js/ui/intro.js'),
            { toast } = await import('/js/ui/toast.js'),
            $ = q => document.querySelector(q),
            out = [];
          a.setMode(mode);
          for (const tool of mode === 'pro' ? ['brush', 'heal', 'rect', 'linear'] : ['view']) {
            a.setTool(tool);
            $('#cta').hidden = $('#cap').hidden = true;
            $('#toast').classList.remove('show');
            $('#lookname').classList.remove('show');
            hint('Drag to paint. Hold Alt to erase.', 4000);
            await new Promise(requestAnimationFrame);
            const v = $('#view').getBoundingClientRect(),
              b = $('#hint').getBoundingClientRect(),
              bar = $('#toolbar2').getBoundingClientRect();
            toast('Undo: Exposure', 4000);
            const moved = $('#hint').getBoundingClientRect(),
              t = $('#toast').getBoundingClientRect();
            const ok =
              b.height > 0 &&
              b.top >= v.top &&
              b.bottom < v.top + v.height / 3 &&
              b.left >= v.left &&
              b.right <= v.right &&
              (!bar.height || b.bottom <= bar.top) &&
              moved.top >= t.bottom;
            out.push({ tool, ok, hint: [b.top, b.bottom], bar: bar.top, moved: moved.top, toast: t.bottom });
          }
          return out;
        }, mode);
        check(
          w + ' px wide, ' + mode + ': hints show at the top, clear of the tool bar and a toast',
          got.every(g => g.ok),
          JSON.stringify(got),
        );
      }
      await hp.context().close();
    }
    clean('the hint line');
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
