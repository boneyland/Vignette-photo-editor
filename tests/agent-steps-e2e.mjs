// The agent's editing steps when the page changes under them: another photo opened, or the tab hidden, while a step waits or
// animates. A step must land and commit on the photo it began on, say so when another one is open by then, and finish in a
// hidden tab, whose get_photo_state must describe the edit just made.
// Then the tools that undo, redo, reset and reframe, what get_photo_state says of masks and framing, and arguments that are refused.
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
    // undo, redo, reset, framing, and strict arguments: each call on the second photo, with no animation
    const call = (tool, args) =>
      page.evaluate(
        async ([t, a]) => {
          const s = window.__s,
            I = s.B,
            n = I.hist.length,
            hi = I.hi,
            before = JSON.stringify(I.P),
            { r, error } = await s.settled(s.run(t, a), 20000);
          return {
            r,
            error,
            steps: I.hi - hi,
            grown: I.hist.length - n,
            label: I.hist[I.hi].label,
            geo: I.P.geo,
            n: I.P.masks.length,
            P: I.P,
            same: JSON.stringify(I.P) === before,
          };
        },
        [tool, args],
      );
    await page.evaluate(() => {
      window.__s.show(window.__s.B);
      window.__vignetteAgent.instantMode(true);
    });
    const near = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 2e-3);
    r = await call('reset_edits', {});
    check(
      'reset_edits puts the photo back in one step',
      r.r && r.r.reset && r.grown === 1 && r.label === 'Claude: Reset edits' && !r.n && r.P.exposure === 0,
      J([r.error, r.label]),
    );
    r = await call('reset_edits', {});
    check('reset_edits on a photo without edits adds no step', r.r && r.r.reset === false && r.grown === 0, J([r.r, r.error]));
    r = await call('undo', {});
    check(
      'undo takes the reset back and names it',
      r.steps === -1 && J(r.r.undone) === '["Claude: Reset edits"]' && r.n > 0 && r.r.redo_steps_left === 1,
      J([r.r, r.error]),
    );
    r = await call('redo', { steps: 5 });
    check('redo puts back as many steps as there are', r.steps === 1 && r.r.redone.length === 1 && r.n === 0, J([r.r, r.error]));
    r = await call('redo', {});
    check('redo with nothing to put back is refused', /nothing to redo/.test(r.error), r.error);
    await call('set_adjustments', { values: { exposure: 1 } });
    await call('set_adjustments', { values: { contrast: 10 } });
    r = await call('undo', { steps: 2 });
    check(
      'undo takes back several steps, the last one first',
      r.steps === -2 && /Contrast/.test(r.r.undone[0]) && /Exposure/.test(r.r.undone[1]) && r.P.exposure === 0 && r.P.contrast === 0,
      J([r.r, r.error]),
    );
    for (const steps of [0, -1, 1.5]) {
      r = await call('undo', { steps });
      check('undo refuses steps: ' + steps, !!r.error && r.steps === 0, r.error);
    }

    r = await call('set_geometry', { crop: [0.1, 0.2, 0.5, 0.4] });
    check(
      'set_geometry places a free crop',
      near(r.geo.crop, [0.1, 0.2, 0.5, 0.4]) && r.geo.aspect === 'free' && r.label === 'Claude: Crop',
      J([r.geo, r.error]),
    );
    r = await call('set_geometry', { flip: 'horizontal' });
    check('a flip mirrors the crop with the photo', r.geo.flipH && near(r.geo.crop, [0.4, 0.2, 0.5, 0.4]), J([r.geo, r.error]));
    r = await call('get_photo_state', {});
    check(
      'get_photo_state gives the framing',
      near(r.r.crop, [0.4, 0.2, 0.5, 0.4]) && r.r.flipped_horizontal === true && r.r.rotated_clockwise_degrees === 0 && r.r.perspective_vertical === 0,
      J([r.r.crop, r.r.flipped_horizontal]),
    );
    r = await call('set_geometry', { flip: 'horizontal', rotate: 'right' });
    check(
      'a turn right as the photo is seen and a flip back are one step, and net a turn left',
      r.grown === 1 && r.geo.rot === 3 && !r.geo.flipH && near(r.geo.crop, [0, 0, 1, 1]),
      J([r.geo, r.label, r.error]),
    );
    r = await call('set_geometry', { rotate: 'right' });
    check('turning right takes that back', r.geo.rot === 0, J(r.geo));
    r = await call('set_geometry', { rotate: 180 });
    check('rotate: 180, as a number too', r.geo.rot === 2, J([r.geo, r.error]));
    r = await call('set_geometry', { rotate: '180', straighten: 20, crop: [0, 0, 0.9, 0.9] });
    check(
      'a crop past the edges of a straightened picture is made smaller, with a note',
      r.geo.rot === 0 && r.geo.crop[2] < 0.9 && /smaller/.test(r.r.note),
      J([r.geo, r.r, r.error]),
    );
    for (const [what, args] of [
      ['a crop outside the straightened picture', { crop: [0, 0, 0.03, 0.03] }],
      ['a crop of which only a sliver is inside', { crop: [0, 0.1, 0.2, 0.2] }],
      ['a crop past the frame', { crop: [0.5, 0, 0.6, 1] }],
      ['a crop of three numbers', { crop: [0, 0, 1] }],
      ['a crop and an aspect', { crop: [0, 0, 0.5, 0.5], aspect: '1:1' }],
      ['an unknown flip', { flip: 'sideways' }],
      ['nothing to do', {}],
    ]) {
      r = await call('set_geometry', args);
      check('set_geometry refuses ' + what + ', and changes nothing', !!r.error && r.same && r.grown === 0, r.error);
    }
    await call('reset_edits', {});

    await call('add_mask', { type: 'radial', center: [0.4, 0.6], radius: [0.2, 0.1], feather: 30, adjustments: { blur: 40, nonsense: 3 } });
    await call('update_mask', { index: 0, amount: 70 });
    r = await call('get_photo_state', {});
    check(
      "get_photo_state gives a mask's place and amount",
      J([r.r.masks[0].center, r.r.masks[0].radius, r.r.masks[0].feather, r.r.masks[0].amount]) === '[[0.4,0.6],[0.2,0.1],30,70]' &&
        !('combined' in r.r.masks[0]),
      J(r.r.masks),
    );
    await call('add_mask', { type: 'linear', from: [0, 0], to: [0, 1] });
    await page.evaluate(() => (window.__s.B.P.masks[1].op = 'sub'));
    r = await call('get_photo_state', {});
    check('get_photo_state says how a mask is combined', r.r.masks[1].combined === 'subtract' && J(r.r.masks[1].to) === '[0,1]', J(r.r.masks[1]));
    for (const index of [null, '', 0.4, true, [0], undefined])
      for (const tool of ['update_mask', 'update_layer', 'copy_to_layer']) {
        r = await call(tool, tool === 'copy_to_layer' ? { index } : { index, remove: true });
        check(tool + ' refuses the index ' + J(index), /^index /.test(r.error) && r.same && r.grown === 0, r.error);
      }
    r = await call('update_mask', { index: 0, remove: 'false' });
    check('a boolean as text is refused', /^remove must be true or false/.test(r.error) && r.n === 2, r.error);
    await call('set_adjustments', { values: { exposure: 1 } });
    r = await call('set_adjustments', { values: { exposure: null, contrast: 5 } });
    check('a slider given as null keeps its value', r.P.exposure === 1 && r.P.contrast === 5, J([r.r, r.error]));
    r = await call('set_adjustments', { values: { exposure: '' } });
    check('a slider that is not a number is refused', /^values\.exposure must be a number/.test(r.error) && r.same, r.error);
    r = await call('set_adjustments', { values: { contrast: 6, sparkle: 3 } });
    check('set_adjustments names the sliders it does not know', J(r.r.ignored) === '["sparkle"]' && r.P.contrast === 6, J([r.r, r.error]));
    r = await call('set_adjustments', { contrast: 8 });
    check('set_adjustments still takes the sliders without values', r.P.contrast === 8, J([r.r, r.error]));
    await call('set_tone_curve', {
      channel: 'rgb',
      points: [
        [0, 0.1],
        [1, 0.9],
      ],
    });
    for (const points of [
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
      [null, null],
      [
        [0, 0],
        [255, 255],
      ],
      [
        [0, 0],
        [0, 1],
      ],
      [[0], [1]],
    ]) {
      r = await call('set_tone_curve', { channel: 'rgb', points });
      check('set_tone_curve refuses ' + J(points) + ', and keeps the curve', !!r.error && r.same && r.P.curve.rgb[0][1] === 0.1, r.error);
    }
    r = await page.evaluate(async () => {
      const { DEF, MASK_ADJ } = await import('/js/core/model.js'),
        d = Object.fromEntries(window.__vignetteAgent.tools().map(t => [t.name, t.description])),
        // an entry starts the list or follows a comma, a full stop, "and", "with", "its splits" or a colon; not a word inside a remark
        has = (text, k) => new RegExp('(?:^|[,:.] |\\band |\\bwith |\\bits splits |\\bcurve )' + k + '\\b').test(text.replace(/\([^)]*\)/g, ''));
      return [
        ...Object.keys(DEF).filter(k => typeof DEF[k] === 'number' && !has(d.set_adjustments, k)),
        ...MASK_ADJ.filter(k => !has(d.add_mask, k)).map(k => 'mask ' + k),
      ];
    });
    check('the tools list every slider they take', !r.length, r.join(', '));
    // the ask bar's Undo all, when the AI itself undid something
    const ask = script =>
      page.evaluate(async list => {
        const a = window.__app,
          I = window.__s.B;
        await window.__s.run('reset_edits', {});
        await window.__s.run('set_adjustments', { values: { exposure: 1 } });
        await window.__s.run('set_adjustments', { values: { contrast: 30 } });
        const rec = a.mock({ script: list, maxTools: 64, text: 'Done.' });
        await a.ask('take that back');
        const btn = document.querySelector('#ask-btn'),
          out = {
            asked: [I.P.exposure, I.P.contrast, I.P.temp],
            errors: rec.results.filter(r => /^Error/.test(r)),
            btn: btn.hidden ? '' : btn.textContent,
            checked: !!a.last.ask.checked,
          };
        out.steps = document.querySelector('#ask-steps').textContent;
        if (out.btn === 'Undo') btn.click();
        return { ...out, after: [I.P.exposure, I.P.contrast, I.P.temp] };
      }, script);
    r = await ask([{ tool: 'undo', args: {} }]);
    check('Undo all after an undo by the AI puts the step back', J(r.asked) === '[1,0,0]' && r.btn === 'Undo' && J(r.after) === '[1,30,0]', J(r));
    r = await ask([
      { tool: 'undo', args: {} },
      { tool: 'set_adjustments', args: { values: { temp: 20 } } },
    ]);
    check(
      'an undo and an edit: checked, with no Undo all to a step that is gone',
      J(r.asked) === '[1,0,20]' && r.btn !== 'Undo' && r.checked && !/history step/.test(r.steps),
      J(r),
    );

    // ---- update_layer: arguments that are refused change nothing ----
    r = await page.evaluate(async () => {
      const a = window.__app,
        s = window.__s,
        out = [];
      await s.run('reset_edits', {});
      await s.run('add_shape_layer', { shape: 'rect' });
      await s.run('add_text_layer', { text: 'Hello' });
      for (const args of [
        { index: 0, from: [0.1, 0.1], to: [0.9, 0.9] },
        { index: 0, fill: 'red' },
        { index: 1, color: 'red' },
        { index: 1, font: 'nope' },
        { index: 1, blend: 'nope' },
        { index: 1, preset: 'nope' },
      ]) {
        const was = JSON.stringify(a.P.layers),
          n = s.B.hist.length,
          e = await s.settled(s.run('update_layer', { duplicate: true, opacity: 40, center: [0.2, 0.2], ...args }), 5000);
        out.push([Object.keys(args)[1], !!e.error && e.error !== 'timeout', JSON.stringify(a.P.layers) === was, s.B.hist.length === n].join());
      }
      const ln = await s.run('update_layer', { index: 0, shape: 'line', from: [0.1, 0.5], to: [0.9, 0.5] });
      return { out, line: ln.applied.shape + ln.applied.from + ln.applied.to };
    });
    check(
      'update_layer: a refused argument leaves no copy and no half of the change',
      r.out.length === 6 && r.out.every(v => /,true,true,true$/.test(v)),
      J(r),
    );
    check('update_layer: a rectangle still becomes a line with from and to', r.line === 'line0.1,0.50.9,0.5', r.line);

    // ---- a selection still growing ----
    r = await page.evaluate(async () => {
      const a = window.__app,
        s = window.__s,
        { makeTools } = await import('/js/ui/tools.js'),
        { objectAt } = await import('/js/ui/assist.js'),
        logs = [],
        still = s.state.reduceMotion,
        sel = makeTools(l => logs.push(l)).find(t => t.name === 'select_region');
      await s.run('reset_edits', {});
      await sel.execute({ inside: [[500, 500]], outside: [[100, 100]] }, {});
      const out = { log: logs[0], name: a.P.masks[0].name };
      s.state.reduceMotion = false; // it grows only then
      // Undo while it grows stops it, as it does a moving slider: no step is made of it, and what was undone can be redone
      const now = () => [a.P.exposure, a.P.masks.length, s.B.hist.length, s.B.hist.length - 1 - s.B.hi].join();
      await s.run('reset_edits', {});
      await s.run('set_adjustments', { values: { exposure: 1 } });
      const n = s.B.hist.length;
      objectAt(0.5, 0.5);
      await s.wait(100);
      out.growing = now() === [1, 1, n, 0].join();
      a.undo();
      await s.wait(700);
      out.undone = now() === [0, 0, n, 1].join();
      a.redo();
      out.redone = now() === [1, 0, n, 0].join();
      out.now = now();
      objectAt(0.5, 0.5);
      await s.wait(700);
      out.whole = [a.P.masks.length, a.P.masks[0]?.refined, s.B.hist[s.B.hi].label].join();
      a.undo();
      // an agent is told
      const p = s.settled(s.run('select_region', { inside: [[500, 500]], outside: [[100, 100]], adjustments: { exposure: 1 } }), 5000);
      await s.wait(100);
      a.undo();
      out.told = (await p).error;
      out.masks = a.P.masks.length;
      s.state.reduceMotion = still;
      return out;
    });
    check('select_region without a name says "Selection" in the steps', r.log === 'Select: Selection' && r.name === 'Selection', J([r.log, r.name]));
    check('Undo while a selection grows stops it, with no empty History step, and Redo still works', r.growing && r.undone && r.redone, J(r));
    check('left alone, it lands as one step', r.whole === '1,true,Select: Object', r.whole);
    check('select_region undone while it grows: the agent is told', /undone/.test(r.told) && r.masks === 0, J([r.told, r.masks]));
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
