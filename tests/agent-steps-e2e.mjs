// The agent's editing steps when the page changes under them: another photo opened, or the tab hidden, while a step waits or
// animates. A step must land and commit on the photo it began on, say so when another one is open by then, and finish in a
// hidden tab, whose get_photo_state must describe the edit just made.
// usage: node tests/agent-steps-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX=/HEADED= as in agent-e2e)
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
      tools = window.__vignetteAgent.tools(),
      wait = ms => new Promise(r => setTimeout(r, ms));
    const photo = async (name, dark) => {
      const c = new OffscreenCanvas(900, 600),
        x = c.getContext('2d'),
        g = x.createLinearGradient(0, 0, 900, 0);
      g.addColorStop(0, dark ? '#333' : '#999');
      g.addColorStop(1, dark ? '#777' : '#ddd');
      x.fillStyle = g;
      x.fillRect(0, 0, 900, 600);
      x.fillStyle = '#c33';
      x.beginPath();
      x.arc(450, 300, 130, 0, 7);
      x.fill();
      await a.openFiles([new File([await c.convertToBlob({ type: 'image/png' })], name + '.png', { type: 'image/png' })]);
      for (let i = 0; i < 150 && !(a.S.cur && a.S.cur.name === name && a.S.cur.src); i++) await wait(100);
      return a.S.cur;
    };
    const A = await photo('first', false),
      B = await photo('second', true);
    const show = img => a.S.cur !== img && a.selectImage(a.S.imgs.indexOf(img));
    const hide = on => {
      if (on)
        for (const [k, v] of [
          ['hidden', true],
          ['visibilityState', 'hidden'],
        ])
          Object.defineProperty(document, k, { configurable: true, get: () => v });
      else {
        delete document.hidden;
        delete document.visibilityState;
      }
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const run = (name, args) => tools.find(t => t.name === name).execute(args, {});
    const settled = (p, ms) =>
      Promise.race([
        p.then(
          r => ({ r, error: '' }),
          e => ({ r: null, error: String(e.message) }),
        ),
        wait(ms).then(() => ({ r: null, error: 'timeout' })),
      ]);
    const steps = img => img.hist.slice(0, img.hi + 1).map(h => h.label);
    window.__s = {
      state,
      A,
      B,
      wait,
      show,
      hide,
      run,
      settled,
      steps,
      // runs a tool on the first photo and opens the second `after` ms into it (at once, in the same task, when null)
      async switched(name, args, after) {
        show(A);
        await wait(200);
        const a0 = A.hist.length,
          b0 = B.hist.length,
          p0 = JSON.stringify(B.P),
          p = settled(run(name, args), 20000);
        if (after == null) await null;
        else await wait(after);
        const open = a.S.cur === A && !A.hist.slice(a0).length;
        show(B);
        const { r, error } = await p;
        return {
          midway: open,
          r,
          error,
          added: A.hist.slice(a0).map(h => h.label),
          stored: A.hist[A.hi].P,
          live: A.P,
          other: B.hist.length - b0,
          same: JSON.stringify(B.P) === p0,
        };
      },
    };
  });
}

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-steps-'),
    EXPORTS = tmpDir('vignette-steps-out-');
  let srv, browser;
  const errs = [];
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await exposeHooks(page);
    // an installed Firefox (over WebDriver BiDi) reports the relay script's failed connections as page errors; no relay runs here
    page.on('pageerror', e => /establish a connection to the server at ws:/.test(String(e)) || errs.push(String(e)));
    await page.goto(ORIGIN + '/?relay=1', { waitUntil: 'load' });
    await helpers(page);

    // another photo opened during a step
    const sw = (tool, args, after) => page.evaluate(([t, a, ms]) => window.__s.switched(t, a, ms), [tool, args, after]);
    const landed = (what, r, label, kept) => {
      const one = r.added.length === 1 && r.added[0].startsWith('Claude: ') && r.added[0].includes(label);
      check(what + ': one History step on the photo it began on', one && kept(r.stored) && kept(r.live), J([r.added, r.error]));
      check(what + ': the photo opened meanwhile is not touched', r.other === 0 && r.same, J([r.other, r.same]));
      check(what + ': the agent is told', /another photo was opened meanwhile/.test(r.error) && r.error.includes('"first"'), r.error);
    };
    let r = await sw('set_adjustments', { values: { contrast: 44 } }, 150);
    check('the photo is switched while the sliders move', r.midway, J(r.added));
    landed('set_adjustments', r, 'Contrast', P => P.contrast === 44);
    r = await sw('add_mask', { type: 'linear', from: [0.5, 0], to: [0.5, 1], adjustments: { exposure: -1 } }, 150);
    landed('add_mask, before its sliders move', r, 'mask', P => P.masks.length === 1 && P.masks[0].adj.exposure === -1);
    r = await sw('add_mask', { type: 'radial', center: [0.5, 0.5], radius: [0.2, 0.2], adjustments: { exposure: 1 } }, 650);
    landed('add_mask, while they move', r, 'mask', P => P.masks.length === 2 && P.masks[1].adj.exposure === 1);
    r = await sw('update_mask', { index: 0, adjustments: { contrast: 30 } }, 150);
    landed('update_mask', r, 'mask', P => P.masks[0].adj.contrast === 30);
    r = await sw('remove_impulse_noise', { strength: 50 }, null);
    landed('remove_impulse_noise, during the clean-up', r, 'Impulse noise', P => P.impulse === 50);
    r = await sw('select_region', { name: 'Disc', inside: [[500, 500]], outside: [[100, 100]], adjustments: { exposure: 1 } }, 150);
    check(
      'select_region: the selection lands whole on the photo it began on',
      J(r.added) === '["Select: Disc"]' && r.live.masks.length === 3 && r.live.masks[2].refined === true && r.other === 0 && r.same,
      J([r.added, r.other, r.same]),
    );
    check('select_region: the agent is told that its adjustments are missing', /without its adjustments/.test(r.error), r.error);
    r = await sw('add_text_layer', { text: 'Hello' }, null);
    check('add_text_layer: nothing is added to the photo opened meanwhile', r.other === 0 && r.same, J([r.added, r.other, r.error]));

    r = await page.evaluate(async () => {
      const s = window.__s,
        a = window.__app;
      s.show(s.A);
      await s.wait(200);
      const n = s.A.hist.length,
        p = s.settled(s.run('set_adjustments', { values: { exposure: 2 } }), 10000);
      await s.wait(150);
      a.undo();
      const { error } = await p;
      return { error, n, now: s.A.hist.length, hi: s.A.hi, exposure: a.S.cur.P.exposure };
    });
    check('Undo during a step stops it, with no empty History step', /undone/.test(r.error) && r.now === r.n && r.hi === r.n - 2 && r.exposure === 0, J(r));

    r = await page.evaluate(async () => {
      const s = window.__s,
        hooks = window.__vignetteAgent;
      s.show(s.A);
      await s.wait(200);
      const mean = async blob => {
        const b = await createImageBitmap(blob),
          x = new OffscreenCanvas(b.width, b.height).getContext('2d');
        x.drawImage(b, 0, 0);
        const d = x.getImageData(0, 0, b.width, b.height).data;
        let t = 0;
        for (let i = 0; i < d.length; i += 4) t += d[i + 1];
        return t / (d.length / 4);
      };
      const want = await mean(await hooks.preview(256)),
        p = hooks.preview(256);
      s.B.P.exposure = -3; // a recipe that would show
      s.show(s.B);
      const got = await mean(await p);
      s.B.P.exposure = 0;
      return { want, got };
    });
    check('a preview keeps the recipe of the photo it began on', Math.abs(r.want - r.got) < 1, J(r));

    // the tab hidden during a step (headless browsers never hide one, so the page is made to report it)
    const hid = (tool, args, after) =>
      page.evaluate(
        async ([t, a, ms]) => {
          const s = window.__s;
          s.hide(false);
          s.show(s.B);
          await s.wait(200);
          const n = s.B.hist.length,
            t0 = performance.now(),
            p = s.settled(s.run(t, a), 6000);
          if (ms != null) await s.wait(ms);
          s.hide(true);
          const { error } = await p;
          const out = { error, ms: Math.round(performance.now() - t0), added: s.B.hist.slice(n).map(h => h.label), P: s.B.P };
          s.hide(false);
          return out;
        },
        [tool, args, after],
      );
    r = await hid('set_adjustments', { values: { contrast: 20 } }, 150);
    check('hidden while its sliders move, a step lands', !r.error && r.added.length === 1 && r.P.contrast === 20, J([r.error, r.ms, r.added]));
    r = await hid('add_mask', { type: 'linear', from: [0.5, 0], to: [0.5, 1], adjustments: { exposure: -1 } }, 150);
    check('hidden before its sliders move, add_mask lands', !r.error && r.added.length === 1 && r.P.masks[0].adj.exposure === -1, J([r.error, r.ms, r.added]));
    r = await hid('select_region', { name: 'Disc', inside: [[500, 500]], outside: [[100, 100]], adjustments: { exposure: 1 } }, 150);
    check(
      'hidden while its selection grows, select_region lands',
      !r.error && r.added.length === 2 && r.P.masks[1].adj.exposure === 1,
      J([r.error, r.ms, r.added]),
    );
    r = await hid('remove_impulse_noise', { strength: 50 }, null);
    check('hidden as it starts, remove_impulse_noise lands', !r.error && r.added.length === 1 && r.P.impulse === 50, J([r.error, r.ms, r.added]));

    r = await page.evaluate(async () => {
      const s = window.__s,
        med = async () => (await s.run('get_photo_state', {})).rendered_result.luminance_percentiles_0_100.p50;
      s.show(s.B);
      await s.wait(500);
      const before = await med();
      s.hide(true);
      await s.settled(s.run('set_adjustments', { values: { exposure: -3 } }), 6000);
      const hidden = await med();
      s.hide(false);
      await s.wait(500);
      return { before, hidden, shown: await med() };
    });
    check('get_photo_state describes the edit just made in a hidden tab', r.hidden < r.before - 5 && r.hidden === r.shown, J(r));
    check('no page errors', !errs.length, errs.join(' | '));
  } finally {
    if (browser) await browser.close();
    if (srv) await srv.stop();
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
