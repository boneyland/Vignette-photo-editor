// Library selection: the Select menu (all, none, invert, by flag, rating, label), the quick All / None / Invert in the
// selection bar, the keys, and dragging a box with the mouse (replace, add with Shift/Ctrl, take away with Alt), which
// must not open a photo and must leave file drops alone. Also deleting photos, zip exports in which a photo fails or leaves, and Undo batch.
// Then (choosing) what filters, keys and a missed release do to the selection, filters whose target is gone, and opening one photo at a time.
// usage: node tests/library-select-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
import { startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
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
const N = 8;

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-sel-'),
    EXPORTS = tmpDir('vignette-sel-exports-');
  for (let i = 0; i < N; i++) fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/p' + i + '.png');
  fs.copyFileSync(APP + '/samples/portrait.jpg', PHOTOS + '/zz-portrait.jpg'); // a tall thumb for the filmstrip check
  let srv;
  let browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    await exposeHooks(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    }); // also runs on about:blank, where Firefox refuses storage
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await until(() =>
      page.evaluate(() => {
        const c = window.__vignetteAgent && window.__vignetteAgent.current();
        return !!(c && c.name && document.querySelector('#b-lib'));
      }),
    );
    await page.evaluate(() => document.querySelector('#b-lib').click());
    await until(() => page.evaluate(n => document.querySelectorAll('.ltile').length >= n, N));
    const nTiles = await page.evaluate(() => document.querySelectorAll('.ltile').length);
    const sel = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.ltile.sel')]
          .map(t => t.getAttribute('aria-label'))
          .sort()
          .join(','),
      );
    const nSel = () => page.evaluate(() => document.querySelectorAll('.ltile.sel').length);
    const cur = () =>
      page.evaluate(() => {
        const c = window.__vignetteAgent.current();
        return c && c.name;
      });
    const libOn = () => page.evaluate(() => !document.querySelector('#lib').hidden);

    check('there is a menu button beside Select', await page.evaluate(() => !!document.querySelector('#lib-selmenu')?.getClientRects().length));
    await page.click('#lib-selmenu');
    const items = await page.evaluate(() => [...document.querySelectorAll('#menu button')].map(b => b.textContent));
    check(
      'the menu offers all, none, invert and select-by',
      ['Select all', 'Select none', 'Invert selection', 'Picks', 'Rejected', 'Unflagged', '3 stars or more', 'Unrated', 'Edited', 'Red label'].every(s =>
        items.some(t => t.startsWith(s)),
      ),
      JSON.stringify(items),
    );
    await page.click('#ls-all');
    check('Select all selects every photo shown', (await nSel()) === nTiles, String(await nSel()));
    check(
      'the selection bar shows the count and quick buttons',
      await page.evaluate(
        n =>
          /^\d+ selected$/.test(document.querySelector('.lcount').textContent) &&
          !!document.querySelector('#lib-sel-none') &&
          !!document.querySelector('#lib-sel-inv') &&
          document.querySelector('#lib-sel-all').disabled,
        nTiles,
      ),
    );
    await page.click('#lib-sel-none');
    check(
      'None clears it, select mode stays on',
      (await nSel()) === 0 && (await page.evaluate(() => document.querySelector('#lib').classList.contains('selecting'))),
    );

    // rate and flag two photos, then select by them
    await page.evaluate(() => {
      const L = window.__app.lib();
      const by = n => L.find(i => i.name === n);
      window.__app.libSetMeta([by('p1'), by('p2')], m => {
        m.rating = 4;
      });
      window.__app.libSetMeta([by('p3')], m => {
        m.flag = 1;
        m.label = 'red';
      });
    });
    await page.click('#lib-selmenu');
    await page.click('#menu button:has-text("4 stars or more")');
    check('select by rating', (await sel()) === 'p1,p2', await sel());
    await page.click('#lib-selmenu');
    await page.click('#menu button:has-text("Picks")', { modifiers: ['Shift'] });
    check('Shift-click in the menu adds', (await sel()) === 'p1,p2,p3', await sel());
    await page.click('#lib-selmenu');
    await page.click('#menu button:has-text("Red label")');
    check('select by label replaces', (await sel()) === 'p3', await sel());
    await page.click('#lib-sel-inv');
    check('Invert', (await nSel()) === nTiles - 1 && !(await sel()).split(',').includes('p3'), await sel());

    // keys
    await page.locator('.ltile').first().hover();
    await page.keyboard.press('Control+d');
    check('Ctrl+D selects none', (await nSel()) === 0);
    await page.keyboard.press('Control+a');
    check('Ctrl+A selects all', (await nSel()) === nTiles);
    await page.keyboard.press('Control+i');
    check('Ctrl+I inverts', (await nSel()) === 0);
    await page.keyboard.press('Escape');
    check('Escape leaves select mode', (await page.evaluate(() => !document.querySelector('#lib').classList.contains('selecting'))) && (await libOn()));

    // drag a box: from the empty grid padding across the first row
    const box = await page.evaluate(() => {
      const t = [...document.querySelectorAll('.ltile')].slice(0, 3).map(x => x.getBoundingClientRect());
      const g = document.querySelector('#lib-grid').getBoundingClientRect();
      return {
        x0: t[0].left - 4,
        y0: Math.max(g.top + 4, t[0].top - 6),
        x1: t[1].left + 20,
        y1: t[1].top + 30,
        t2: [t[2].left + t[2].width / 2, t[2].top + t[2].height / 2],
      };
    });
    const first2 = await page.evaluate(() =>
      [...document.querySelectorAll('.ltile')]
        .slice(0, 2)
        .map(t => t.getAttribute('aria-label'))
        .sort()
        .join(','),
    );
    await page.mouse.move(box.x0, box.y0);
    await page.mouse.down();
    await page.mouse.move((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, { steps: 4 });
    check(
      'a box is drawn while dragging',
      await page.evaluate(() => {
        const m = document.querySelector('.lmarq');
        return !!m && !m.hidden && m.offsetWidth > 10;
      }),
    );
    await page.mouse.move(box.x1, box.y1, { steps: 6 });
    await page.mouse.up();
    check('dragging selects the photos the box touches', (await sel()) === first2, (await sel()) + ' vs ' + first2);
    check('the box is gone after', await page.evaluate(() => document.querySelector('.lmarq').hidden));
    check('the drag did not open a photo', await libOn());

    // a plain drag starting on a tile replaces the selection and does not open it
    const third = await page.evaluate(() => document.querySelectorAll('.ltile')[2].getAttribute('aria-label'));
    await page.mouse.move(box.t2[0], box.t2[1]);
    await page.mouse.down();
    await page.mouse.move(box.t2[0] + 30, box.t2[1] + 20, { steps: 5 });
    await page.mouse.up();
    check('a drag from a tile replaces the selection, without opening it', (await sel()) === third && (await libOn()), await sel());

    // Shift-drag adds, Alt-drag takes away
    await page.keyboard.down('Shift');
    await page.mouse.move(box.x0, box.y0);
    await page.mouse.down();
    await page.mouse.move(box.x1, box.y1, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    check('Shift-drag adds', (await sel()) === [first2, third].join(',').split(',').sort().join(','), await sel());
    await page.keyboard.down('Alt');
    await page.mouse.move(box.x0, box.y0);
    await page.mouse.down();
    await page.mouse.move(box.x1, box.y1, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    check('Alt-drag takes away', (await sel()) === third, await sel());

    // a short click on a tile in select mode toggles it; a click on the empty grid clears
    await page.mouse.click(box.t2[0], box.t2[1]);
    check('a click still toggles a tile', (await nSel()) === 0, String(await nSel()));
    await page.mouse.click(box.t2[0], box.t2[1]);
    const gEmpty = await page.evaluate(() => {
      const g = document.querySelector('#lib-grid').getBoundingClientRect();
      const t = [...document.querySelectorAll('.ltile')].pop().getBoundingClientRect();
      return [g.left + g.width / 2, Math.min(t.bottom + 40, g.bottom - 120)];
    });
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, gEmpty);
    await page.mouse.click(gEmpty[0], gEmpty[1]);
    check('a click on the empty grid clears the selection', hit === 'lib-grid' && (await nSel()) === 0, hit);

    // the selection bar fits the window: what does not fit goes into More, and stars and labels are one button each
    await page.keyboard.press('Control+a');
    const fit = () =>
      page.evaluate(() => {
        const f = document.querySelector('#lib-foot'),
          r = f.getBoundingClientRect(),
          L = document.querySelector('#lib').getBoundingClientRect();
        return {
          inside: r.left >= L.left - 1 && r.right <= L.right + 1,
          noScroll: f.scrollWidth <= f.clientWidth + 1,
          more: !document.querySelector('#lib-more').hidden,
          folded: [...f.querySelectorAll('.lact[hidden]:not(#lib-more)')].map(b => b.id),
          stars: f.querySelectorAll('.lstar').length,
          dots: f.querySelectorAll('.ldot').length,
        };
      });
    let ft = await fit();
    check('the bar is inside the library and nothing is cut off', ft.inside && ft.noScroll, JSON.stringify(ft));
    check(
      'stars and labels fold into Rate and Label',
      !ft.stars && !ft.dots && (await page.evaluate(() => !!document.querySelector('#lib-rate') && !!document.querySelector('#lib-label'))),
    );
    await page.setViewportSize({ width: 820, height: 800 });
    await sleep(300);
    ft = await fit();
    check('at a narrow width, the rest goes into More', ft.inside && ft.noScroll && ft.more && ft.folded.length > 3, JSON.stringify(ft));
    await page.click('#lib-more');
    const moreItems = await page.evaluate(() => [...document.querySelectorAll('#menu button')].map(b => b.textContent));
    check('More lists the folded actions', moreItems.length === ft.folded.length && moreItems.includes('Info'), JSON.stringify(moreItems));
    await page.click('#menu button:has-text("Info")');
    check(
      'an action in More runs',
      await until(() =>
        page.evaluate(() => !!document.querySelector('#dlg:not([hidden]), .dlg:not([hidden]), dialog[open]') || !!document.querySelector('[role="dialog"]')),
      ),
      '',
    );
    await page.keyboard.press('Escape');
    await sleep(200);
    if (!(await page.evaluate(() => document.querySelector('#lib').classList.contains('selecting')))) await page.keyboard.press('Control+a');
    await page.setViewportSize({ width: 1400, height: 900 });
    await sleep(300);
    check('wide again, More goes away if all fit, or holds fewer', (await fit()).folded.length < ft.folded.length);
    await page.click('#lib-rate');
    await page.click('#menu button:has-text("No rating")');
    await page.click('#lib-rate');
    await page.click('#menu button >> nth=1');
    const rated = await page.evaluate(() => window.__app.lib().map(i => i.lib.rating));
    check(
      'Rate sets the stars on the selection',
      rated.every(r => r === 4),
      JSON.stringify(rated),
    );
    await page.click('#lib-label');
    await page.click('#menu button:has-text("Blue")');
    const labs = await page.evaluate(() => window.__app.lib().map(i => i.lib.label));
    check(
      'Label sets the colour label',
      labs.every(l => l === 'blue'),
      JSON.stringify(labs),
    );
    check('the Label button shows the label in use', await page.evaluate(() => !!document.querySelector('#lib-label .ldoti').style.background));

    // no focusable control sits inside another control (4.1.2): the open button and the ⋯ button are siblings in a group
    check(
      'a photo card nests no control inside a button',
      await page.evaluate(() => {
        const t = document.querySelector('.ltile');
        return (
          t.getAttribute('role') === 'group' &&
          !t.closest('[role=button]') &&
          !t.querySelector('[role=button] button, button button') &&
          t.querySelectorAll('button').length === 2
        );
      }),
    );
    // out of select mode a click on a tile still opens it
    await page.keyboard.press('Escape');
    // the keyboard reaches the same two actions through the card's open button: Space toggles the selection, Enter opens
    const n0 = await nSel();
    await page.focus('.ltile .lopen');
    await page.keyboard.press('Space');
    await sleep(300);
    const n1 = await nSel(),
      stayed = await libOn();
    await page.keyboard.press('Space');
    await sleep(300);
    check(
      'Space on a card toggles its selection without opening it',
      n1 === n0 + 1 && stayed && (await nSel()) === n0 && (await libOn()),
      [n0, n1, stayed].join(),
    );
    // the selection is spoken, not pressed: the Open button is described by "Selected" while selected, with no aria-pressed
    await page.focus('.ltile .lopen');
    const sd = async () =>
      page.evaluate(() => {
        const o = document.querySelector('.ltile .lopen'),
          id = o.getAttribute('aria-describedby');
        return { id, text: id ? document.getElementById(id)?.textContent : null, pressed: o.hasAttribute('aria-pressed') };
      });
    const d0 = await sd();
    await page.keyboard.press('Space');
    await sleep(300);
    const d1 = await sd();
    await page.keyboard.press('Space');
    await sleep(300);
    const d2 = await sd();
    check(
      'a selected card\'s Open button is described as "Selected"; deselected it has no description; never aria-pressed',
      !d0.id && d1.text === 'Selected' && !d2.id && !d0.pressed && !d1.pressed && !d2.pressed,
      JSON.stringify({ d0, d1, d2 }),
    );
    await page.keyboard.press('Escape');
    await page.locator('.ltile').first().click();
    check('a click opens the photo as before', (await until(async () => !(await libOn()))) && !!(await cur()));
    await page.evaluate(() => window.__app.openLibrary());
    await until(libOn);
    await page.focus('.ltile .lopen');
    await page.keyboard.press('Enter');
    check('Enter on a card opens the photo', (await until(async () => !(await libOn()))) && !!(await cur()));
    // filmstrip: on a tall thumb the × and ⋯ buttons are each at least 24 px and do not overlap
    await page.evaluate(() => window.__app.openLibrary());
    await until(libOn);
    const opened = await page.evaluate(() => {
      const i = window.__app.lib().find(x => x.name === 'zz-portrait');
      if (!i) return false;
      window.__app.libOpen(i);
      return true;
    });
    await until(async () => !(await libOn()));
    const geo = await until(() =>
      page.evaluate(() => {
        const t = document.querySelector('#strip .th-i.on');
        if (!t) return null;
        const r = q => {
          const e = t.querySelector(q);
          if (!e) return null;
          const b = e.getBoundingClientRect();
          return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height };
        };
        const x = r('.x'),
          m = r('.more');
        return x && m && x.w && m.w ? { x, m, ph: t.getBoundingClientRect().height > t.getBoundingClientRect().width } : null;
      }),
    );
    const overlap = !!geo && !(geo.x.r <= geo.m.l || geo.m.r <= geo.x.l || geo.x.b <= geo.m.t || geo.m.b <= geo.x.t);
    const nested = await page.evaluate(
      () =>
        [...document.querySelectorAll('#strip .th-i')].filter(
          t => t.matches('button,[tabindex],[role="button"]') || t.querySelector('button button,[role="button"],[tabindex] button'),
        ).length,
    );
    check('filmstrip: no thumb is a control containing another button', nested === 0, String(nested));
    // the open buttons carry the photo's name themselves: a list of buttons, or voice control, does not see the group
    const names = await page.evaluate(() => {
      const bad = sel =>
        [...document.querySelectorAll(sel)].filter(t => {
          const n = t.getAttribute('aria-label'),
            b = t.querySelector('.th-open,.lopen');
          return !n || !b || b.getAttribute('aria-label') !== 'Open ' + n;
        }).length;
      return {
        strip: document.querySelectorAll('#strip .th-i').length,
        badStrip: bad('#strip .th-i'),
        lib: document.querySelectorAll('.ltile').length,
        badLib: bad('.ltile'),
      };
    });
    check(
      'filmstrip and library: each open button is named "Open <photo>"',
      names.strip > 0 && names.lib > 0 && !names.badStrip && !names.badLib,
      JSON.stringify(names),
    );
    // Tab reaches a thumb's open button, and Enter opens that photo
    const other = await page.evaluate(() => {
      const t = [...document.querySelectorAll('#strip .th-i:not(.on)')][0];
      if (!t) return null;
      const b = t.querySelector('.th-open');
      b.focus();
      return { name: t.getAttribute('aria-label'), focused: document.activeElement === b };
    });
    if (other) {
      await page.keyboard.press('Enter');
      await until(() => page.evaluate(n => document.querySelector('#strip .th-i.on')?.getAttribute('aria-label') === n, other.name));
      const cur2 = await page.evaluate(() => ({
        n: document.querySelector('#strip .th-i.on')?.getAttribute('aria-label'),
        ac: !!document.querySelector('#strip .th-i.on .th-open[aria-current="true"]'),
      }));
      check('filmstrip: Enter on a thumb’s open button opens that photo', other.focused && cur2.n === other.name && cur2.ac, JSON.stringify({ other, cur2 }));
    } else check('filmstrip: a second thumb exists to open', false);
    check(
      'filmstrip portrait thumb: × and ⋯ are each at least 24 px and do not overlap',
      opened && !!geo && !overlap && geo.x.w >= 24 && geo.x.h >= 24 && geo.m.w >= 24 && geo.m.h >= 24,
      JSON.stringify(geo),
    );
    // Sync settings: picking another source photo rebuilds the dialog and keeps the groups ticked so far; the chosen
    // photo's ring (2 px outline, 2 px offset) stays clear of the All / None / Develop only chips below the picker
    await page.evaluate(() => window.__app.openLibrary());
    await until(libOn);
    await page.evaluate(() => {
      const A = window.__app;
      A.setLibSelecting(true);
      A.LV.sel.clear();
      A.lib()
        .slice(0, 3)
        .forEach(i => A.LV.sel.add(i));
      A.renderLibFoot();
    });
    await page.click('#lib-sync');
    await until(() => page.evaluate(() => !!document.querySelector('.lgroups input')));
    const ticks = () => page.evaluate(() => [...document.querySelectorAll('.lgroups input')].map(c => c.dataset.g + ':' + c.checked).join(','));
    const t00 = await ticks();
    await page.evaluate(() => {
      const c = [...document.querySelectorAll('.lgroups input')],
        on = c.find(x => x.checked),
        off = c.find(x => !x.checked);
      if (on) on.click();
      if (off) off.click();
    });
    const t0 = await ticks(),
      src0 = await page.evaluate(() => document.querySelector('.lrefs .lref.on')?.title);
    await page.click('.lrefs .lref:not(.on)');
    await until(() => page.evaluate(s => document.querySelector('.lrefs .lref.on')?.title !== s, src0));
    const t1 = await ticks();
    check('Sync: picking another source photo keeps the ticked groups', t0 !== t00 && t1 === t0, JSON.stringify({ t00, t0, t1 }));
    const gap = await page.evaluate(() => {
      const r = document.querySelector('.lrefs .lref.on')?.getBoundingClientRect(),
        c = document.querySelector('.lrefs + .lchips')?.getBoundingClientRect();
      return r && c ? Math.round(c.top - r.bottom) : null;
    });
    check('Sync: the chips sit clear of the chosen photo’s ring', gap !== null && gap > 4, String(gap));
    await page.keyboard.press('Escape');
    // Opening from the filmstrip: the same photo twice decodes once, and the photo opened last is the one shown even when
    // an earlier, bigger photo finishes later
    await page.evaluate(() => window.__app.closeLibrary());
    const opened2 = await page.evaluate(async () => {
      const A = window.__app,
        L = A.lib(),
        big = L.find(i => /zz-portrait/.test(i.name)),
        small = L.find(i => i !== big && !i.src && !i.bitmap && i.dbid);
      if (!big || !small) return null;
      const cur = A.S.cur;
      let sets = 0;
      for (const i of [big, small]) {
        let v = null;
        Object.defineProperty(i, 'src', {
          configurable: true,
          get: () => v,
          set: x => {
            if (x) sets++;
            v = x;
          },
        });
      }
      await Promise.all([A.openImg(small), A.openImg(small)]);
      const twice = { sets, cur: A.S.cur === small };
      sets = 0;
      await A.openImg(cur);
      A.libUnload(small);
      A.libUnload(big);
      sets = 0;
      await Promise.all([A.openImg(big), A.openImg(big), A.openImg(small)]);
      const last = A.S.cur === small && !!big.src; // big still finished loading, but did not take the view
      const bigOnce = sets;
      return { twice, bigOnce, last, busyHidden: document.querySelector('#busy').hidden };
    });
    check(
      'Opening a photo twice decodes it once',
      !!opened2 && opened2.twice.sets === 1 && opened2.twice.cur && opened2.bigOnce === 2,
      JSON.stringify(opened2),
    );
    check('Opening photo A then B quickly ends on B, and the busy bar clears', !!opened2 && opened2.last && opened2.busyHidden, JSON.stringify(opened2));
    // Deleting the open photo while a tween runs: the tween lands on it before its records go, so no ghost record or
    // history is written back afterwards (audit 2026-12-21 io, M9)
    await page.evaluate(() => window.__app.closeLibrary());
    const ghost = await page.evaluate(async () => {
      const A = window.__app,
        L = A.lib(),
        other = L.find(i => i !== A.S.cur && i.dbid);
      if (!other) return null;
      await A.openImg(other);
      const I = A.S.cur;
      A.runAuto();
      const tweening = A.tweening();
      A.deletePhoto(I);
      document.querySelector('#lib-del-go').click();
      await new Promise(r => setTimeout(r, 1500));
      return {
        tweening,
        gone: !A.lib().includes(I),
        rec: !!(await A.dbGet('photos', I.dbid)),
        hist: !!(await A.dbGet('blobs', I.dbid + '.hist')),
        cur: !!A.S.cur && A.S.cur !== I,
      };
    });
    check(
      'Deleting the open photo mid-tween writes no record or history back',
      !!ghost && ghost.tweening > 0 && ghost.gone && !ghost.rec && !ghost.hist && ghost.cur,
      JSON.stringify(ghost),
    );
    // the same with several photos at once: the open one and the photo it would move to are both deleted, mid-tween
    const ghosts = await page.evaluate(async () => {
      const A = window.__app,
        L = A.lib().filter(i => i.dbid);
      if (L.length < 3) return null;
      for (const i of L.slice(0, 3).reverse()) await A.openImg(i);
      for (const i of A.S.imgs.filter(q => !q.dbid)) A.deletePhoto(i); // the samples: only library photos stay open
      const I = A.S.cur,
        J = A.S.imgs.find(q => q !== I), // where deleting I alone would go
        K = L.slice(0, 3).find(q => q !== I && q !== J);
      A.runAuto();
      const tweening = A.tweening();
      A.libDeleteDialog([I, J]);
      document.querySelector('#lib-del-go').click();
      await new Promise(r => setTimeout(r, 1500));
      const left = [];
      for (const x of [I, J]) {
        if (A.lib().includes(x)) left.push(x.name + ' listed');
        if (await A.dbGet('photos', x.dbid)) left.push(x.name + ' record');
        if (await A.dbGet('blobs', x.dbid + '.hist')) left.push(x.name + ' history');
      }
      return { tweening, jLib: !!J.dbid, left, cur: !!A.S.cur && A.S.cur !== I && A.S.cur !== J, kept: A.lib().includes(K) };
    });
    check(
      'Deleting the open photo and the next one together mid-tween leaves no record or history',
      !!ghosts && ghosts.tweening > 0 && ghosts.jLib && !ghosts.left.length && ghosts.cur && ghosts.kept,
      JSON.stringify(ghosts),
    );
    // a photo clicked while it is being deleted (its thumbnail is still there for a moment) does not come back into view
    const late = await page.evaluate(async () => {
      const A = window.__app,
        [I, J] = A.lib().filter(i => i.dbid);
      await A.openImg(J);
      await A.openImg(I);
      const thumb = [...document.querySelectorAll('#strip .th-i')].find(t => t.getAttribute('aria-label') === I.name).querySelector('.th-open');
      A.libDeleteDialog([I]);
      const go = document.querySelector('#lib-del-go');
      go.click();
      let tries = 0;
      for (; tries < 500 && go.isConnected && go.offsetParent; tries++) {
        thumb.click();
        A.openImg(I);
        await new Promise(r => setTimeout(r, 0));
      }
      A.histSave(I, true);
      await new Promise(r => setTimeout(r, 1000));
      return {
        tries,
        cur: A.S.cur !== I && !!(A.S.cur.src || A.S.cur.bitmap),
        open: A.S.imgs.includes(I),
        rec: !!(await A.dbGet('photos', I.dbid)),
        hist: !!(await A.dbGet('blobs', I.dbid + '.hist')),
      };
    });
    check(
      'A photo clicked while it is being deleted stays out of view, and no history is written back',
      late.tries > 0 && late.cur && !late.open && !late.rec && !late.hist,
      JSON.stringify(late),
    );
    // one photo failing in a zip export: the others are still packed, and the button works again
    const zip = await page.evaluate(async () => {
      const A = window.__app,
        L = A.lib()
          .filter(i => i !== A.S.cur)
          .slice(0, 2),
        bad = L[1],
        P = bad.P;
      A.last.zip = null;
      A.libExportDialog(L);
      bad.P = { ...P, geo: null }; // rendering it throws
      const go = document.querySelector('#lib-exp-go');
      go.click();
      for (let i = 0; i < 100 && (go.disabled || !A.last.zip); i++) await new Promise(r => setTimeout(r, 100));
      bad.P = P;
      return { disabled: go.disabled, files: A.last.zip && A.last.zip.files.length, msg: go.parentElement.textContent };
    });
    check(
      'A photo that fails to render does not lose the rest of the zip',
      !zip.disabled && zip.files === 1 && /[^.]\. Could not export /.test(zip.msg),
      JSON.stringify(zip),
    );
    await page.keyboard.press('Escape');
    // a photo whose original cannot be opened is named, and an export with no photo left makes no zip
    const lost = await page.evaluate(async () => {
      const A = window.__app,
        L = A.lib()
          .filter(i => i !== A.S.cur && i.lib.fsrc)
          .slice(0, 2),
        was = L.map(i => i.lib.fsrc),
        out = [];
      L.forEach(i => A.libUnload(i));
      for (const n of [1, 0]) {
        L.forEach((i, k) => (i.lib.fsrc = k < n ? was[k] : { ...was[k], path: 'not-there-' + k + '.png' }));
        A.last.zip = null;
        A.libExportDialog(L);
        const go = document.querySelector('#lib-exp-go');
        go.click();
        for (let i = 0; i < 100 && go.disabled; i++) await new Promise(r => setTimeout(r, 100));
        out.push({ disabled: go.disabled, files: A.last.zip && A.last.zip.files, msg: go.parentElement.textContent });
      }
      A.last.setZip = null;
      const set = await A.setExport({ items: L.map(img => ({ img, p: img.P })) }, null, document.createElement('div'));
      L.forEach((i, k) => (i.lib.fsrc = was[k]));
      return { names: L.map(i => i.name), out, set, setZip: A.last.setZip };
    });
    const why = ': the original could not be opened';
    check(
      'An export names the photos whose original cannot be opened, and makes no empty zip',
      lost.out.every(o => !o.disabled) &&
        lost.out[0].files?.length === 1 &&
        lost.out[0].msg.includes('Could not export ' + lost.names[1] + why) &&
        !lost.out[1].files &&
        lost.out[1].msg.includes('Could not export ' + lost.names.join(', ') + why),
      JSON.stringify(lost.out),
    );
    check(
      'So does the export of a set',
      !lost.setZip && lost.set === 'Could not export ' + lost.names.join(', ') + why,
      JSON.stringify([lost.set, lost.setZip]),
    );
    await page.keyboard.press('Escape');
    // the same in a batch from the ask box: the edits stay applied and undoable, the rest is packed, the dialog closes
    const batch = await page.evaluate(async () => {
      const A = window.__app,
        L = A.lib()
          .filter(i => i !== A.S.cur)
          .slice(0, 3),
        was = L.map(i => i.lib.rating),
        undos = A.LIBU.length;
      A.openLibrary();
      A.setLibSelecting(true);
      L.forEach(i => A.LV.sel.add(i));
      A.last.batchZip = null;
      await A.openBatch('rate these 2 stars, export at 320');
      const rows = A.batchScope(), // in the order shown
        [thrown, lost] = rows,
        P = thrown.P,
        src = lost.lib.fsrc,
        go = document.querySelector('#batch-go');
      A.libUnload(lost);
      thrown.P = { ...P, geo: null }; // rendering it throws
      lost.lib.fsrc = { ...src, path: 'not-there.png' };
      go.click();
      const text = () => [...document.querySelectorAll('.toast, #toast')].map(t => t.textContent).join(' ');
      for (let i = 0; i < 150 && !/Applied to/.test(text()); i++) await new Promise(r => setTimeout(r, 100));
      const r = {
        open: !!go.isConnected && !!go.offsetParent,
        toast: text(),
        zip: A.last.batchZip,
        rated: L.map(i => i.lib.rating),
        undos: A.LIBU.length - undos,
      };
      thrown.P = P;
      lost.lib.fsrc = src;
      if (A.LIBU.length > undos) A.batchUndo();
      A.setLibSelecting(false);
      return { ...r, names: rows.map(i => i.name), undone: L.every((i, k) => i.lib.rating === was[k]) };
    });
    check(
      'A batch with photos that cannot be exported still packs the others, names the failures and closes its dialog',
      batch.names.length === 3 &&
        !batch.open &&
        batch.zip?.files.length === 1 &&
        batch.zip.dims.length === 1 &&
        batch.toast.includes('Could not export ' + batch.names[0] + ': ') &&
        batch.toast.includes(batch.names[1] + why),
      JSON.stringify(batch),
    );
    check('Its edits are one undo', batch.rated.every(r => r === 2) && batch.undos === 1 && batch.undone, JSON.stringify(batch));
    // the zip outlives the dialog: its link is under the ask box, and opens as a zip
    const link = await page.evaluate(async () => {
      const as = [...document.querySelectorAll('#lib-ask-out a')].filter(a => a.getClientRects().length),
        b = as.length ? new Uint8Array(await (await fetch(as[0].href)).arrayBuffer()) : [];
      return { n: as.length, name: as[0]?.download, magic: String.fromCharCode(...b.slice(0, 2)) };
    });
    check(
      'The zip a batch exports is offered under the ask box',
      link.n === 1 && link.name === batch.zip?.name && link.magic === 'PK',
      JSON.stringify([link, batch.zip]),
    );
    // photos with no thumbnail yet: the review and Survey still open
    const bare = await page.evaluate(async () => {
      const A = window.__app,
        L = A.lib().slice(0, 3),
        was = L.map(i => ({ thumb: i.lib.thumb, thumb0: i.lib.thumb0, url: i.lib.url }));
      A.setLibSelecting(true);
      A.LV.sel.clear();
      L.forEach(i => A.LV.sel.add(i));
      Object.assign(L[0].lib, { thumb: null, thumb0: null, url: null });
      Object.assign(L[1].lib, { thumb: new Blob(['no picture']), thumb0: new Blob(['no picture']), url: null });
      const r = { threw: '' };
      try {
        await A.openBatch('warmer');
        r.go = document.querySelector('#batch-go').textContent + (document.querySelector('#batch-go').disabled ? ' off' : '');
        document.querySelector('.dlg [aria-label="Close"]').click();
        await A.openSurvey(L);
        r.tiles = document.querySelectorAll('.srv-t').length;
      } catch (e) {
        r.threw = String(e);
      }
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      r.closed = !document.querySelector('#cmpv');
      A.closeCmp();
      L.forEach((i, k) => Object.assign(i.lib, was[k]));
      A.setLibSelecting(false);
      return r;
    });
    check(
      'Photos with no thumbnail, or one that cannot be read, do not stop the batch review or Survey',
      !bare.threw && bare.go === 'Apply to 3 photos' && bare.tiles === 3 && bare.closed,
      JSON.stringify(bare),
    );
    const flags = await page.evaluate(() =>
      window.__app
        .batchValidate({ ops: ['pick', 'reject', 'none', 'star', undefined, null, 'constructor'].map(flag => ({ op: 'flag', photos: [1], flag })) }, 2)
        .ops.map(o => o.flag),
    );
    check('An unknown flag in a plan is dropped, not read as clear', flags.join() === '1,-1,0', flags.join());
    await page.keyboard.press('Escape');
    // The open photo's file goes while another photo is being rendered: it leaves once that render is over, before the next
    // photo's, and something loaded is shown. Then the same for the photo being rendered, which is not loaded again.
    await page.evaluate(() => window.__app.linkServer());
    const file = await page.evaluate(async () => {
      const A = window.__app,
        [X, Y, Z] = A.lib().filter(i => i.lib.fsrc && i.lib.thumb0);
      await A.openImg(X);
      A.libUnload(Y);
      window.__leave = { X, Y, Z, order: [] };
      return X.lib.fsrc.path;
    });
    fs.unlinkSync(PHOTOS + '/' + file);
    const left = await page.evaluate(async () => {
      const A = window.__app,
        { X, Y, Z, order } = window.__leave,
        wait = ms => new Promise(r => setTimeout(r, ms)),
        ok = () => !!(A.S.cur.src || A.S.cur.bitmap) && !A.S.cur.lib?.gone;
      // resolves whether the photo stayed loaded, and S.cur was left alone, while it was rendered
      const slow = (img, name) =>
        A.withPhoto(img, async () => {
          const cur = A.S.cur;
          const mark = at => order.push(name + ' ' + at + (X.lib.gone ? ', X gone' : ''));
          mark('starts');
          for (let i = 0; i < 15; i++) {
            await wait(100);
            if (A.S.cur !== cur || !(img.src || img.bitmap)) return false;
          }
          mark('ends');
          return true;
        });
      const out = {};
      let r = slow(Y, 'Y');
      while (!order.length) await wait(20);
      const scan = A.linkServer();
      await wait(700); // the scan has read the folder and reached the removal
      const next = slow(Z, 'Z');
      out.first = { steady: await r, next: await next };
      await scan;
      await wait(500); // a frame of the photo now shown
      out.first = { ...out.first, order: order.join('; '), ok: ok(), gone: !!X.lib.gone && A.S.cur !== X && !A.S.imgs.includes(X) };
      // the photo being rendered is the open one, and is deleted
      await A.openImg(Y);
      order.length = 0;
      r = slow(Y, 'Y');
      while (!order.length) await wait(20);
      A.libDeleteDialog([Y]);
      const go = document.querySelector('#lib-del-go');
      go.click();
      out.second = { steady: await r };
      for (let i = 0; i < 100 && A.lib().includes(Y); i++) await wait(50);
      await wait(500);
      const again = await A.withPhoto(Y, async () => 'rendered');
      out.second = { ...out.second, ok: ok(), again, freed: !Y.src && !Y.bitmap, gone: A.S.cur !== Y };
      return out;
    });
    check(
      'The open photo leaves the library between two renders of an export, and a loaded one is shown',
      left.first.steady && left.first.next && left.first.ok && left.first.gone && left.first.order === 'Y starts; Y ends; Z starts, X gone; Z ends, X gone',
      JSON.stringify(left.first),
    );
    check(
      'A photo deleted while it is rendered leaves after the render, and is not rendered or loaded again',
      left.second.steady && left.second.ok && left.second.gone && left.second.again === null && left.second.freed,
      JSON.stringify(left.second),
    );
    // while a library photo is rendered, the person goes on: an edit lands on the open photo, another photo can be opened
    // (the one being rendered too), and what the render makes does not change
    const meanwhile = await page.evaluate(async () => {
      const A = window.__app,
        wait = ms => new Promise(r => setTimeout(r, ms)),
        [I, J, K] = A.lib().filter(i => i.dbid && !i.lib.gone),
        bytes = async r => [...new Uint8Array(await crypto.subtle.digest('SHA-1', await r.blob.arrayBuffer()))].join(),
        out = {};
      await A.openImg(I);
      if (A.S.imgs.includes(J)) A.libUnload(J);
      const opts = { long: 600, fmt: 'png', layout: 'edit' },
        alone = await bytes(await A.withPhoto(J, (img, P) => A.renderExport({ img, P, ...opts }))),
        hist = J.hist.length,
        own = JSON.stringify(J.P),
        at = I.hist.length;
      const busy = A.withPhoto(J, async (img, P) => {
        A.P.exposure = 1.5;
        A.commit('test: edit during a render');
        await wait(100);
        const r = await bytes(await A.renderExport({ img, P, ...opts }));
        await A.openImg(K);
        await wait(100);
        return r;
      });
      const r = await busy;
      out.edit = { onOpen: I.P.exposure === 1.5 && I.hist.length === at + 1, other: J.hist.length === hist && JSON.stringify(J.P) === own, same: r === alone };
      out.stays = A.S.cur === K && !!(K.src || K.bitmap);
      out.freed = !J.src && !J.bitmap;
      await A.withPhoto(J, () => A.openImg(J));
      out.opened = A.S.cur === J && !!(J.src || J.bitmap);
      // an original with more pixels than the working copy, that cannot be read
      const w = J.origW,
        real = window.createImageBitmap;
      J.origW = J.w * 2;
      window.createImageBitmap = () => Promise.reject(new Error('test: not a picture'));
      let big;
      try {
        big = await A.renderExport({ fmt: 'png' });
      } finally {
        window.createImageBitmap = real;
        J.origW = w;
      }
      out.fromCopy = [big.w === J.w * 2, big.fromCopy, (await A.renderExport({ fmt: 'png' })).fromCopy].join();
      await A.openImg(I);
      A.P.exposure = 0;
      A.commit('test: back');
      return out;
    });
    check(
      'An edit made while another photo is rendered stays on the open one, and the render is unchanged',
      meanwhile.edit.onOpen && meanwhile.edit.other && meanwhile.edit.same,
      JSON.stringify(meanwhile.edit),
    );
    check(
      'A photo opened during a render stays open, and the rendered one is let go unless it was opened',
      meanwhile.stays && meanwhile.freed && meanwhile.opened,
      JSON.stringify(meanwhile),
    );
    // Undo batch: a photo edited since keeps that edit, one opened and closed since is taken back, and so is one the person went back to
    // the batch's step on; ratings the batch did not set, and those changed since, stay
    const undo = await page.evaluate(async () => {
      const A = window.__app,
        four = A.lib()
          .filter(i => i !== A.S.cur && i.lib.fsrc && i.lib.thumb0)
          .slice(0, 4),
        [X, Y, Z, W] = four,
        exp = i => (i === A.S.cur ? A.P : i.P).exposure,
        wait = ms => new Promise(r => setTimeout(r, ms)),
        text = () => [...document.querySelectorAll('.toast, #toast')].map(t => t.textContent).join(' ');
      const apply = async (ops, label) => A.batchApply(await A.batchPreview(A.batchValidate({ ops }, 4), four), label);
      const rated = four.map(i => i.lib.rating);
      four.forEach(i => (i.lib.rating = 1));
      const e0 = four.map(exp);
      await apply(
        [
          { op: 'adjust', photos: [1, 2, 3, 4], values: { exposure: 0.5 } },
          { op: 'rate', photos: [1, 2], rating: 5 },
        ],
        'one',
      );
      const e1 = four.map(exp);
      // X: edited since. Y: opened and closed, which lets go of its steps. Z: a rating the batch never touched. W: a second batch on top
      await A.libOpen(X);
      A.set('contrast', 33);
      await A.libOpen(Y);
      await A.openImg(X);
      A.libUnload(Y);
      for (let i = 0; i < 40 && Y.hist.length > 1; i++) await wait(100);
      const freed = Y.hist.length === 1;
      Y.lib.rating = 3;
      Z.lib.rating = 4;
      await apply([{ op: 'adjust', photos: [4], values: { exposure: 0.25 } }], 'two');
      const e2 = exp(W);
      const both = [A.batchUndo(), A.batchUndo()]; // pressed twice in a row
      await Promise.all(both);
      const r = {
        freed,
        e0,
        e1,
        e2,
        e3: four.map(exp),
        contrast: A.P.contrast,
        labels: X.hist.slice(-2).map(h => h.label),
        ratings: four.map(i => i.lib.rating),
        redo: Z.hist[Z.hi + 1]?.label,
        toast: text(),
        x: X.name,
        z: Z.name,
        none: A.batchUndo(),
      };
      // a throw part-way: what was changed can still be taken back
      const rows = await A.batchPreview(A.batchValidate({ ops: [{ op: 'adjust', photos: [3, 4], values: { exposure: 0.5 } }] }, 4), four);
      rows[1].meta.albums = null;
      let threw = false;
      try {
        await A.batchApply(rows, 'three');
      } catch (e) {
        threw = true;
      }
      const mid = exp(Z);
      await A.batchUndo();
      r.part = { threw, mid, end: exp(Z) };
      four.forEach((i, k) => (i.lib.rating = rated[k]));
      A.openLibrary();
      return r;
    });
    check(
      'Undo batch keeps an edit made after the batch, and says which photo',
      undo.e3[0] === undo.e1[0] && undo.contrast === 33 && undo.labels[0] === 'one' && undo.toast.includes(undo.x) && !undo.toast.includes(undo.z),
      JSON.stringify(undo),
    );
    check(
      'It takes back the others, also one opened and closed since, and two batches pressed in a row',
      undo.freed && undo.e1.every((v, k) => v > undo.e0[k]) && undo.e2 > undo.e1[3] && [1, 2, 3].every(k => undo.e3[k] === undo.e0[k]) && undo.redo === 'one',
      JSON.stringify(undo),
    );
    check(
      'It leaves the ratings changed since, and those the batch did not set',
      undo.ratings.join() === '1,3,4,1' && undo.none === false,
      JSON.stringify(undo),
    );
    check(
      'A batch that throws part-way can be undone',
      undo.part.threw && undo.part.mid > undo.part.end && undo.part.end === undo.e0[2],
      JSON.stringify(undo.part),
    );
    check('An export made from the working copy, as the original cannot be read, says so', meanwhile.fromCopy === 'true,true,false', meanwhile.fromCopy);
    // a brush dab while an export has its own mask in the same slot stays out of the export's mask
    const dab = await page.evaluate(async () => {
      const [{ state }, { E }, { stamp }] = await Promise.all(['core/state', 'app/gl', 'ui/masks'].map(m => import('/js/' + m + '.js'))),
        real = E.setMaskLayer,
        own = new Uint8Array(768 * 768),
        sent = [];
      E.setMaskLayer = (...a) => sent.push(a.length);
      try {
        state.uploaded[0] = new Uint8Array(1); // the export's
        stamp({ raster: own }, 0, [0.5, 0.5]);
        const other = sent.length;
        state.uploaded[0] = own;
        stamp({ raster: own }, 0, [0.5, 0.5]);
        return [other, sent.length, own.some(v => v > 0)].join();
      } finally {
        E.setMaskLayer = real;
        state.uploaded = [];
      }
    });
    check("A brush dab during an export stays out of the export's mask", dab === '0,1,true', dab);
    // Deleting a photo removes its layers' originals, unless another photo, its stored history or the copied edits use
    // them; not while a second tab is open
    const second = await page.context().newPage();
    await second.goto(ORIGIN + '/', { waitUntil: 'load' });
    const setup = await page.evaluate(async () => {
      const A = window.__app,
        blob = await (await fetch('thumb.png')).blob(),
        [I, J, K] = A.lib().filter(i => i.dbid),
        add = async () => {
          await window.__vignetteAgent.addLayer(new File([blob], 'mark.png', { type: 'image/png' }));
          return A.S.cur.P.layers.at(-1).src;
        };
      await A.openImg(K);
      const spare = await add(); // for the two-tab case
      await A.openImg(I);
      const own = await add(),
        inHist = await add(),
        copied = await add();
      A.S.clipP = { layers: [{ src: copied }] };
      // J had the second one, and removed it: only J's stored history still has it
      await A.openImg(J);
      const layer = I.P.layers.find(l => l.src === inHist);
      A.S.cur.P.layers.push({ ...layer });
      A.commit('add');
      A.S.cur.P.layers.pop();
      A.commit('remove');
      await A.histSave(J, true);
      await A.openImg(K);
      A.libUnload(J);
      window.__ids = { I, K };
      return { spare, own, inHist, copied };
    });
    const have = keys =>
      page.evaluate(
        async keys => Object.fromEntries(await Promise.all(Object.entries(keys).map(async ([n, k]) => [n, !!(await window.__app.dbGet('blobs', k))]))),
        keys,
      );
    const remove = name =>
      page.evaluate(async n => {
        const A = window.__app,
          img = window.__ids[n];
        A.last.layerClean = null;
        A.libDeleteDialog([img]);
        document.querySelector('#lib-del-go').click();
        // the clean-up runs on after the dialog has closed
        for (let i = 0; i < 300 && !A.last.layerClean; i++) await new Promise(r => setTimeout(r, 100));
      }, name);
    await remove('K');
    const two = await have(setup);
    check('With a second tab open, no layer original is deleted', Object.values(two).every(Boolean), JSON.stringify(two));
    await second.close();
    await remove('I');
    const one = await have(setup);
    check(
      'An unused layer original goes, and so does the one left while two tabs were open; one in another history or in the copied edits stays',
      !one.own && !one.spare && one.inHist && one.copied,
      JSON.stringify(one),
    );
    // A selected photo whose file goes from the folder leaves the selection too, and the bar counts what is left
    const picked = async names => {
      await page.evaluate(names => {
        const A = window.__app;
        A.openLibrary();
        A.setLibSelecting(true);
        for (const i of A.lib()) if (names.includes(i.name)) A.LV.sel.add(i);
        A.renderLibFoot();
      }, names);
    };
    const bar = async () => {
      await page.evaluate(() => window.__app.linkServer());
      return page.evaluate(() => ({
        n: window.__app.LV.sel.size,
        text: document.querySelector('.lcount').textContent,
        none: document.querySelector('#lib-sel-none').disabled,
        on: document.querySelector('#lib').classList.contains('selecting'),
      }));
    };
    await picked(['p5', 'p6']);
    fs.unlinkSync(PHOTOS + '/p5.png');
    const some = await bar();
    fs.unlinkSync(PHOTOS + '/p6.png');
    const none = await bar();
    check(
      'a photo gone from the folder leaves the selection and its count',
      some.n === 1 && some.text === '1 selected' && none.n === 0 && !/\d/.test(none.text) && none.none && none.on,
      JSON.stringify({ some, none }),
    );
    await page.evaluate(() => {
      window.__app.setLibSelecting(false);
      window.__app.closeLibrary();
    });
    // Deleting the only open photo, and then every photo: something else is shown each time
    const lone = await page.evaluate(async () => {
      const A = window.__app,
        out = [];
      for (const all of [false, true]) {
        await A.openImg(A.lib()[0]);
        const I = A.S.cur;
        for (const q of [...A.S.imgs]) if (q !== I) q.dbid ? A.libUnload(q) : A.deletePhoto(q);
        const list = all ? [...A.lib()] : [I];
        A.openLibrary();
        A.libDeleteDialog(list);
        document.querySelector('#lib-del-go').click();
        for (let i = 0; i < 100 && list.some(x => A.lib().includes(x)); i++) await new Promise(r => setTimeout(r, 100));
        await new Promise(r => setTimeout(r, 500));
        A.closeLibrary();
        await new Promise(r => setTimeout(r, 500));
        out.push({ gone: !list.includes(A.S.cur), shown: !!(A.S.cur.src || A.S.cur.bitmap), kind: A.S.cur.kind });
      }
      return out;
    });
    check(
      'Deleting the only open photo opens another, and the last one of all a sample',
      lone.every(o => o.gone && o.shown) && lone[0].kind === 'user' && lone[1].kind === 'sample',
      JSON.stringify(lone),
    );
    check('no page errors', !errs.length, errs.join(' | '));
  } finally {
    if (browser) await browser.close();
    if (srv) await srv.stop();
    fs.rmSync(PHOTOS, { recursive: true, force: true });
    fs.rmSync(EXPORTS, { recursive: true, force: true });
  }
}
// What the filters hide leaves the selection; the keys; the box; albums and folders that are gone; one photo opened at a time
async function choosing(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-choose-'),
    EXPORTS = tmpDir('vignette-choose-exports-');
  for (let i = 0; i < 8; i++) fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/p' + i + '.png');
  fs.mkdirSync(PHOTOS + '/sub/deep', { recursive: true });
  fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/sub/s0.png');
  fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/sub/deep/s1.png');
  let srv, browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    await exposeHooks(page);
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
      window.img = n => window.__app.lib().find(i => i.name === n);
      window.pause = ms => new Promise(r => setTimeout(r, ms));
      window.busyOn = () => !document.querySelector('#busy').hidden;
      window.said = () => (document.querySelector('#toast').classList.contains('show') ? document.querySelector('#toast').textContent : '');
    });
    await page.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await page.evaluate(() => window.__app.libReady());
    await page.evaluate(() => window.__app.linkServer());
    await until(() => page.evaluate(() => !window.__app.FOLD.pumping && !window.__app.FOLD.q.length));
    // every check starts from the same library: no ratings, flags, labels, albums or filters, sorted by name, nothing selected
    const fresh = () =>
      page.evaluate(() => {
        const A = window.__app;
        A.closeLibrary();
        for (const i of A.lib()) Object.assign(i.lib, { rating: 0, flag: 0, label: '', albums: [] });
        Object.assign(A.LV, { filter: 'all', label: '', album: '', folder: null, sort: 'name' });
        A.openLibrary();
        A.syncFolders();
        document.querySelector('#toast').classList.remove('show');
      });
    const st = () =>
      page.evaluate(() => ({
        sel: [...window.__app.LV.sel]
          .map(i => i.name)
          .sort()
          .join(),
        shown: [...document.querySelectorAll('.ltile')].map(t => t._img.name).join(),
        bar: document.querySelector('.lcount')?.textContent || '',
      }));
    const meta = () =>
      page.evaluate(() =>
        window.__app
          .lib()
          .filter(i => i.lib.rating || i.lib.flag || i.lib.label)
          .map(i => i.name + ':' + i.lib.rating + ':' + i.lib.flag + ':' + i.lib.label)
          .sort()
          .join(),
      );
    const set = (names, m) => page.evaluate(([names, m]) => names.forEach(n => Object.assign(window.img(n).lib, m)), [names, m]);
    const draw = () => page.evaluate(() => window.__app.renderLibrary());
    const tile = n => page.locator('.ltile[aria-label="' + n + '"]');
    const mid = async n => {
      const b = await tile(n).boundingBox();
      return [b.x + b.width / 2, b.y + b.height / 2];
    };
    const pick = async (...names) => {
      for (const n of names) await tile(n).click({ modifiers: ['Control'] });
    };
    let a, b;

    // --- the selection is of photos that can be seen
    await fresh();
    await set(['p1'], { flag: 1 });
    await pick('p0', 'p1', 'p2');
    await page.click('.lchip[data-f="picks"]');
    a = await st();
    await page.click('.lchip[data-f="all"]');
    b = await st();
    check(
      'photos a filter hides leave the selection, and do not come back with it off',
      a.sel === 'p1' && a.bar === '1 selected' && b.sel === 'p1',
      JSON.stringify([a, b]),
    );
    await fresh();
    await set(['p0', 'p1'], { label: 'red' });
    await pick('p0', 'p2');
    await page.click('.ldot[title="Only red"]');
    a = await st();
    await fresh();
    await set(['p0', 'p1'], { albums: ['Trip'] });
    await draw();
    await pick('p1', 'p2');
    await page.selectOption('select[aria-label="Album"]', 'Trip');
    b = await st();
    await fresh();
    await pick('p1', 's0');
    await page.click('.ls-sub:has-text("sub")');
    const inSub = await st();
    check('so with a label, an album and a folder', a.sel === 'p0' && b.sel === 'p1' && inSub.sel === 's0', JSON.stringify([a, b, inSub]));

    // five photos rated out of the filter with a key: the next key has nothing to act on, wherever the pointer is
    await fresh();
    await set(['p0', 'p1', 'p2', 'p3', 'p4'], { rating: 5 });
    await set(['p5', 'p6'], { rating: 4 });
    await page.click('.lchip[data-f="rated"]');
    await pick('p0', 'p1', 'p2', 'p3', 'p4');
    await page.keyboard.press('2');
    await sleep(300);
    a = await st();
    await tile('p5').hover();
    await page.keyboard.press('x');
    const m5 = await meta(),
      s5 = await page.evaluate(() => window.said());
    check(
      'photos rated out of the filter leave the selection, and the next key does not fall to the photo under the pointer',
      a.sel === '' && a.shown === 'p5,p6' && !m5.includes(':-1:') && s5 === 'No photos selected',
      JSON.stringify([a, m5, s5]),
    );

    // a menu and the dialogs left open while a photo leaves
    const hide = n =>
      page.evaluate(n => {
        window.img(n).lib.rating = 0; // as from a sidecar
        window.__app.renderLibrary();
      }, n);
    await fresh();
    await set(['p0', 'p1', 'p2'], { rating: 5 });
    await page.click('.lchip[data-f="rated"]');
    await pick('p0', 'p1', 'p2');
    await page.click('#lib-rate');
    await hide('p0');
    await page.click('#menu button >> nth=1');
    const m1 = await meta();
    await page.click('#lib-album');
    await hide('p1');
    await page.fill('#lib-album-in', 'Kept');
    await page.click('#lib-album-go');
    const alb = await page.evaluate(() =>
      window.__app
        .lib()
        .filter(i => i.lib.albums.length)
        .map(i => i.name)
        .join(),
    );
    check('a menu or dialog of the bar acts on what is still selected', m1 === 'p1:4:0:,p2:4:0:' && alb === 'p2', JSON.stringify([m1, alb]));
    // photos that leave the library under an open dialog: marked as leaveNow() does, and put back after
    await fresh();
    const held = await page.evaluate(async () => {
      const A = window.__app,
        L = ['p0', 'p1', 'p2'].map(window.img),
        out = {},
        $ = q => document.querySelector(q),
        shut = () => $('.dlg [aria-label="Close"]')?.click(),
        steps = () => L.map(i => i.hist.length).join(),
        until = async f => {
          for (let i = 0; i < 100 && !f(); i++) await window.pause(100);
        };
      A.setLibSelecting(true);
      const bar = async id => {
        shut();
        L.forEach(i => ((i.lib.gone = false), A.LV.sel.add(i)));
        A.renderLibFoot();
        $('#toast').classList.remove('show');
        $(id).click();
        await window.pause(50);
      };
      const h0 = steps();
      await bar('#lib-sync');
      L[0].lib.gone = true;
      $('#lib-sync-go').click();
      out.sync = [steps() === h0, window.said()];
      await bar('#lib-match');
      L[0].lib.gone = true;
      $('#lib-match-go').click();
      await window.pause(300);
      out.match = [steps() === h0, window.said()];
      await bar('#lib-stack');
      L[0].lib.gone = L[1].lib.gone = true;
      $('#lib-stack-go').click();
      out.stack = window.said();
      await bar('#lib-set');
      await until(() => !$('#set-accept').disabled && /Matched/.test($('.dlg .msg').textContent));
      L[1].lib.gone = true;
      const before = L.map(i => i.hist.length);
      $('#set-accept').click();
      out.set = [L.map((i, k) => i.hist.length - before[k]).join(), window.said()];
      A.setLibSelecting(true);
      await bar('#lib-story');
      await until(() => /3 photos/.test($('.dlg .msg').textContent));
      L[2].lib.gone = true;
      $('#story-go').click();
      await until(() => /2 photos/.test($('.dlg .msg').textContent));
      out.story = [$('.dlg .msg').textContent, window.said()];
      L[1].lib.gone = true;
      $('#story-go').click();
      await window.pause(100);
      out.story1 = [$('.dlg .msg').textContent, $('#story-go').disabled];
      shut();
      L.forEach(i => ((i.lib.gone = false), (i.lib.flag = 0)));
      await A.openCompare(L);
      L[0].lib.gone = true;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', cancelable: true }));
      out.cmp = [L[0].lib.flag, window.said(), /no longer/.test($('.cmp-lab').textContent)];
      A.closeCmp();
      await A.openSurvey(L);
      $('#srv-pick').click();
      out.srv = [L.map(i => i.lib.flag).join(), window.said()];
      L.forEach(i => (i.lib.gone = false));
      A.setLibSelecting(false);
      return out;
    });
    const gone0 = 'p0 is no longer in the library';
    check(
      'Sync and Match change nothing when their source has left the library',
      [held.sync, held.match].every(o => o[0] && o[1] === gone0 + ', so nothing was changed'),
      JSON.stringify([held.sync, held.match]),
    );
    check(
      'Stack, Edit as a set and Story leave out photos that have left the library',
      held.stack === 'Select two or more photos to stack' &&
        held.set[0] === '1,0,1' &&
        /^Edited 2 photos/.test(held.set[1]) &&
        held.story.join() === '2 photos,p2 is no longer in the library' &&
        held.story1.join() === 'Choose at least two photos,true',
      JSON.stringify([held.stack, held.set, held.story, held.story1]),
    );
    check(
      'Compare and Survey flag none that have left it, and say so',
      held.cmp.join() === '0,' + gone0 + ',true' && held.srv.join() === '0,1,1,Picked 2',
      JSON.stringify([held.cmp, held.srv]),
    );
    await fresh();
    await set(['p2'], { rating: 5 });
    await page.evaluate(() => {
      window.__app.LV.filter = 'rated';
      window.__app.renderLibrary();
      window.__app.setLibSelecting(true);
    });
    const n0 = await page.evaluate(() => {
      const A = window.__app;
      A.LV.sel.add(window.img('p2'));
      A.renderLibFoot();
      return A.lib().length;
    });
    await page.click('#lib-del');
    await hide('p2');
    await page.click('#lib-del-go');
    await sleep(300);
    const del = await page.evaluate(() => ({ n: window.__app.lib().length, open: !!document.querySelector('.dlg'), said: window.said() }));
    check('Delete spares a photo hidden since the question', del.n === n0 && !del.open && /no longer shown/.test(del.said), JSON.stringify([n0, del]));

    // --- the box
    await fresh();
    await set(['p1', 'p2', 'p4', 'p5'], { rating: 4 });
    await pick('p0', 'p1');
    const from = await mid('p4');
    await page.keyboard.down('Shift');
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(from[0] + 20, from[1] + 10, { steps: 3 });
    await page.evaluate(() => {
      window.__app.LV.filter = 'rated';
      window.__app.renderLibrary();
    });
    await page.mouse.move(from[0] + 30, from[1] + 14, { steps: 3 });
    await sleep(80);
    const boxOn = await page.evaluate(() => !!document.querySelector('#lib-grid .lmarq:not([hidden])'));
    await page.mouse.up();
    await page.keyboard.up('Shift');
    a = await st();
    check(
      'a box being dragged does not bring a hidden photo back, and stays drawn',
      boxOn && !a.sel.includes('p0') && a.sel.includes('p1'),
      JSON.stringify([boxOn, a]),
    );
    await fresh();
    const p2 = await mid('p2'),
      p3 = await mid('p3');
    const pointer = (type, [x, y], buttons) =>
      page.evaluate(
        ([type, x, y, buttons]) =>
          document.elementFromPoint(x, y).dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerType: 'mouse',
              pointerId: 1,
              button: type === 'pointermove' ? -1 : 0,
              clientX: x,
              clientY: y,
              buttons,
            }),
          ),
        [type, x, y, buttons],
      );
    await pointer('pointerdown', p2, 1);
    await pointer('pointermove', p3, 0); // let go outside the window
    await sleep(80);
    a = await page.evaluate(() => window.__app.LV.selecting);
    // while it is drawn: let go unseen, and the pointer comes back somewhere else
    await page.evaluate(() => window.__app.setLibSelecting(false));
    await pointer('pointerdown', p2, 1);
    await pointer('pointermove', [p2[0] + 12, p2[1]], 1);
    await sleep(80);
    await pointer('pointermove', p3, 0);
    await sleep(80);
    b = await st();
    const over = await page.evaluate(() => document.querySelector('.lmarq').hidden);
    check('the box needs the button held, and a release that was missed ends it', !a && b.sel === 'p2' && over, JSON.stringify([a, b, over]));
    await page.evaluate(() => window.__app.setLibSelecting(false));
    await pointer('pointerdown', p2, 1);
    await pointer('pointermove', [p2[0] + 12, p2[1]], 1);
    await sleep(80);
    await page.keyboard.press('Escape');
    await pointer('pointermove', [p2[0] + 40, p2[1]], 1);
    await sleep(80);
    const esc = await page.evaluate(() => ({ n: window.__app.LV.sel.size, on: window.__app.LV.selecting, box: !document.querySelector('.lmarq').hidden }));
    await pointer('pointerup', [p2[0] + 40, p2[1]], 0);
    check('Escape during a drag drops the box and the selection', !esc.n && !esc.on && !esc.box, JSON.stringify(esc));

    // --- Shift + click without a visible start
    await fresh();
    await set(['p3', 'p4', 'p5', 'p6'], { rating: 4 });
    await pick('p0');
    await page.click('.lchip[data-f="rated"]');
    await tile('p4').click({ modifiers: ['Shift'] });
    a = await st();
    await tile('p6').click({ modifiers: ['Shift'] });
    b = await st();
    check(
      'Shift + click with the last photo hidden selects this one, and the next range starts there',
      a.sel === 'p4' && b.sel === 'p4,p5,p6',
      JSON.stringify([a, b]),
    );

    // --- keys
    await fresh();
    await tile('p0').hover();
    const press = (key, init) =>
      page.evaluate(
        ([key, init]) => {
          const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
          document.body.dispatchEvent(e);
          return e.defaultPrevented;
        },
        [key, init || {}],
      );
    await set(['p0'], { rating: 3 });
    const taken = [];
    for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { modifierAltGraph: true }])
      for (const k of ['0', '5', '7', 'p', 'x', 'u']) if (await press(k, mod)) taken.push(k + JSON.stringify(mod));
    a = await meta();
    check('with Ctrl, ⌘, Alt or AltGr the rating keys are left to the browser', a === 'p0:3:0:' && !taken.length, JSON.stringify([a, taken]));
    const seen = [];
    for (const k of ['P', 'X', 'U']) {
      await page.keyboard.press('Shift+' + k);
      seen.push(await meta());
    }
    const az = await press('é', { code: 'Digit2' });
    seen.push(await meta());
    await press('4', { repeat: true });
    seen.push(await meta());
    check(
      'Shift + P, X and U work, and so do digits that need Shift (AZERTY); a key held down does not repeat',
      az && seen.join() === 'p0:3:1:,p0:3:-1:,p0:3:0:,p0:2:0:,p0:2:0:',
      JSON.stringify([az, seen]),
    );
    await set(['p0'], { rating: 2, flag: 0 });
    const typed = await page.evaluate(() => {
      const L = document.querySelector('#lib'),
        out = [];
      for (const tag of ['textarea', 'input', 'select', 'div']) {
        const e = document.createElement(tag);
        if (tag === 'div') Object.assign(e, { contentEditable: 'true', tabIndex: 0 });
        L.append(e);
        e.focus();
        for (const key of ['5', 'x', 'g']) e.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        if (!window.__app.libVisible() || window.img('p0').lib.rating !== 2 || window.img('p0').lib.flag) out.push(tag);
        e.remove();
        if (!window.__app.libVisible()) window.__app.openLibrary();
      }
      return out.join();
    });
    check('keys typed in a field or a list are not the Library’s', typed === '', typed);
    await fresh();
    const cmp = await page.evaluate(async () => {
      const A = window.__app,
        L = [window.img('p0'), window.img('p1')],
        key = (t, key, m) => {
          const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...m });
          t.dispatchEvent(e);
          return e.defaultPrevented;
        },
        flags = () => L.map(i => i.lib.flag).join(),
        out = [];
      await A.openCompare(L);
      out.push(key(document.body, 'p', { ctrlKey: true }), key(document.body, 'ArrowLeft', { altKey: true }), flags(), key(document.body, 'p'), flags());
      A.closeCmp();
      L.forEach(i => (i.lib.flag = 0));
      await A.openSurvey(L);
      const s = document.querySelector('.srv-stop');
      out.push(key(s, 'p', { ctrlKey: true }), flags());
      key(s, 'p');
      out.push(flags());
      A.closeCmp();
      return out.join(' ');
    });
    check('Compare and Survey leave the browser its shortcuts too', cmp === 'false false 0,0 true 1,0 false 0,0 1,0', cmp);

    // --- the photo a key acts on is the one that is marked
    await fresh();
    await tile('p0').hover();
    await page.mouse.move(700, 20); // the header
    await page.keyboard.press('4');
    a = await meta();
    await tile('p1').hover();
    await page.keyboard.press('4');
    b = await meta();
    check('a key rates the photo under the pointer, and none once it has left', a === '' && b === 'p1:4:0:', JSON.stringify([a, b]));
    await fresh();
    await page.mouse.move(700, 20);
    await tile('p1').locator('.lmore').focus();
    await page.keyboard.press('Tab'); // as a person gets there: a script's focus() is not marked in Firefox
    await page.keyboard.press('3');
    a = await meta();
    await tile('p4').hover();
    await page.mouse.move(700, 20); // the keyboard's mark is still on p2
    await page.keyboard.press('5');
    b = await meta();
    await page.setViewportSize({ width: 1000, height: 420 });
    const away = await page.evaluate(() => {
      const g = document.querySelector('#lib-grid');
      g.scrollTop = 1e6;
      return document.querySelector('.ltile[aria-label="p2"]').getBoundingClientRect().bottom < g.getBoundingClientRect().top;
    });
    await page.keyboard.press('1');
    const c = await meta();
    await page.setViewportSize({ width: 1400, height: 900 });
    check(
      'or the one with the keyboard’s focus, unless it is scrolled out of sight',
      a === 'p2:3:0:' && b === 'p2:5:0:' && away && c === b,
      JSON.stringify([a, b, away, c]),
    );
    // a tile focused with a press is not marked, also after a script has focused it again or its neighbour; Tab marks one
    await fresh();
    await page.evaluate(() => window.__app.libOpen(window.__app.S.cur)); // closed: the press below only moves the focus
    await page.evaluate(() => window.__app.openLibrary());
    const [x6, y6] = await mid('p6');
    await page.mouse.move(x6, y6);
    await page.mouse.down();
    await page.mouse.move(700, 20);
    await page.mouse.up();
    await page.evaluate(() => {
      window.__app.setLibSelecting(false);
      const o = n => document.querySelector('.ltile[aria-label="' + n + '"] .lopen');
      o('p6').blur();
      o('p6').focus();
      o('p5').focus();
    });
    await page.keyboard.press('4');
    a = await meta();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('4');
    b = await meta();
    check(
      'a press on a tile is not the keyboard’s mark, wherever a script moves its focus, until Tab moves it',
      a === '' && b === 'p6:4:0:',
      JSON.stringify([a, b]),
    );
    await fresh();
    await set(['p0', 'p1'], { rating: 4 });
    await page.click('.lchip[data-f="rated"]');
    await tile('p1').hover();
    await page.keyboard.press('2'); // it leaves, and nothing is under the pointer
    await sleep(300);
    await page.keyboard.press('x');
    a = await meta();
    check('a photo that has left the grid takes no more keys', a === 'p0:4:0:,p1:2:0:', a);

    // --- filters whose target is gone
    await fresh();
    await set(['p7'], { albums: ['Only'] });
    await draw();
    await page.selectOption('select[aria-label="Album"]', 'Only');
    await pick('p7');
    fs.unlinkSync(PHOTOS + '/p7.png');
    await page.evaluate(() => window.__app.linkServer());
    a = await st();
    b = await page.evaluate(() => [window.__app.LV.album, document.querySelectorAll('select[aria-label="Album"]').length].join());
    check('an album whose last photo is gone no longer filters', a.shown.startsWith('p0,p1') && a.sel === '' && b === ',0', JSON.stringify([a, b]));
    await fresh();
    await set(['p0'], { albums: ['Out'] });
    await set(['p1'], { albums: ['Stays'] });
    await draw();
    await page.selectOption('select[aria-label="Album"]', 'Out');
    await set(['p0'], { albums: [] });
    await draw();
    a = await st();
    b = await page.inputValue('select[aria-label="Album"]');
    check('nor does one its last photo was taken out of', a.shown.includes('p1') && b === '', JSON.stringify([a.shown, b]));
    await fresh();
    await page.click('.ls-sub:has-text("deep")');
    const deep = (await st()).shown;
    fs.rmSync(PHOTOS + '/sub/deep', { recursive: true });
    await page.evaluate(() => window.__app.linkServer());
    a = await st();
    b = await page.evaluate(() => [window.__app.LV.folder?.path, document.querySelector('#lib-side .ls-i.on')?.textContent].join());
    check(
      'a folder that is gone gives way to the one above it',
      deep === 's1' && a.shown === 's0' && b.startsWith('sub,sub'),
      JSON.stringify([deep, a.shown, b]),
    );

    // --- opening a photo from the Library: one decode, the last one asked for, the busy bar
    await fresh();
    const opens = await page.evaluate(async () => {
      const A = window.__app,
        { libLoad } = await import('/js/ui/library.js'),
        { closeImage } = await import('/js/app/photos.js'),
        out = {},
        real = window.fetch,
        slow = {},
        src = A.gl() && A.E.sourceFrom;
      let made = 0;
      if (src)
        A.E.sourceFrom = (...a) => {
          made++;
          return src.apply(A.E, a);
        };
      window.fetch = async (u, o) => {
        const n = String((u && u.url) || u).match(/photos\/(\w+)\.png/)?.[1];
        if (n && slow[n]) await window.pause(slow[n]);
        return real(u, o);
      };
      const reset = async () => {
        await window.pause(50);
        await A.openImg(window.img('p6'));
        for (const i of [...A.S.imgs]) if (i.dbid && i !== A.S.cur) A.libUnload(i);
        for (const k in slow) delete slow[k];
        A.openLibrary();
        await window.pause(50);
        document.querySelector('#toast').classList.remove('show');
        made = 0;
      };
      const [p0, p1, p2, p3] = ['p0', 'p1', 'p2', 'p3'].map(window.img),
        cur = () => A.S.cur.name,
        loaded = i => !!(i.src || i.bitmap);
      let o,
        code = '';
      try {
        // several times at once, one of them for an export
        await reset();
        slow.p0 = 200;
        await Promise.all([A.openImg(p0), A.libOpen(p0), A.libOpen(p0), A.withPhoto(p0, async () => {})]);
        out.twice = [cur(), src ? made : 1, A.S.imgs.filter(i => i === p0).length, window.busyOn(), A.libVisible()].join();
        // a slow one, then another
        await reset();
        slow.p0 = 500;
        o = A.libOpen(p0);
        await window.pause(50);
        await A.libOpen(p1);
        out.fast = [cur(), window.busyOn(), A.libVisible()].join();
        await o;
        out.later = [cur(), A.S.imgs.includes(p0), loaded(p0), window.busyOn()].join();
        // the bar stays for the one still wanted
        await reset();
        slow.p0 = 150;
        slow.p1 = 600;
        o = A.libOpen(p0);
        const second = A.libOpen(p1);
        await o;
        out.bar = [cur(), window.busyOn(), document.querySelector('#busy-t').textContent].join();
        await second;
        out.barEnd = [cur(), window.busyOn()].join();
        // closing the Library, and picking the open photo, are choices too
        await reset();
        slow.p0 = 300;
        o = A.libOpen(p0);
        await window.pause(50);
        A.closeLibrary();
        const off = window.busyOn();
        await o;
        out.closed = [cur(), off].join();
        await reset();
        slow.p2 = 300;
        o = A.libOpen(p2);
        await window.pause(50);
        await A.libOpen(A.S.cur);
        await o;
        out.back = [cur(), A.libVisible()].join();
        // a picture opened from the computer
        await reset();
        slow.p2 = 1500;
        o = A.openImg(p2);
        await window.pause(20);
        await A.openFiles([new File([await (await real('thumb.png')).blob()], 'mine.png', { type: 'image/png' })]);
        await o;
        out.file = cur();
        // one asked for in the filmstrip outlives a look into the Library
        await reset();
        A.closeLibrary();
        slow.p2 = 300;
        o = A.openImg(p2);
        await window.pause(30);
        A.openLibrary();
        A.closeLibrary();
        out.strip = [window.busyOn()];
        await o;
        out.strip = [...out.strip, cur(), window.busyOn()].join();
        // a sample tile, and a recipe link that names its photo, are choices; closing the photo in view is not one
        const sample = A.S.imgs.find(i => i.kind === 'sample');
        for (const how of ['tile', 'link', 'close']) {
          await reset();
          await A.openImg(p1);
          slow.p2 = 300;
          o = A.openImg(p2);
          await window.pause(30);
          if (how === 'tile') {
            A.showInvite();
            document.querySelector('.itile[data-key="' + sample.key + '"]').click();
          } else if (how === 'link') A.applyCode(code);
          else closeImage(p1);
          await o;
          out[how] = [A.S.cur === sample, A.S.cur === p2, window.busyOn()].join();
          if (how === 'tile') code = A.recipeCode();
        }
        A.hideInvite();
        // failures: said only for the one still wanted
        await reset();
        const path = p3.lib.fsrc;
        p3.lib.fsrc = { ...path, path: 'not-there.png' };
        o = A.libOpen(p3);
        await Promise.all([o, A.libOpen(p1)]);
        out.quiet = [cur(), window.said()].join();
        await reset();
        await A.libOpen(p3);
        out.loud = [cur(), /not reachable/.test(window.said()), window.busyOn(), A.libVisible()].join();
        // a quiet load that fails does not answer for one the person asked for
        document.querySelector('#toast').classList.remove('show');
        out.both = [...(await Promise.all([libLoad(p3, true), libLoad(p3)])), /not reachable/.test(window.said())].join();
        p3.lib.fsrc = path;
        // closed in the filmstrip while it loads
        await reset();
        slow.p2 = 250;
        o = A.openImg(p2);
        await window.pause(30);
        closeImage(p2);
        await o;
        out.shut = [cur(), A.S.imgs.includes(p2), loaded(p2), window.busyOn()].join();
        // deleted while it loads
        await reset();
        slow.p3 = 700;
        o = A.libOpen(p3);
        await window.pause(30);
        A.libDeleteDialog([p3]);
        document.querySelector('#lib-del-go').click();
        await o;
        await window.pause(200);
        out.gone = [cur(), A.S.imgs.includes(p3), A.lib().includes(p3), loaded(p3), window.busyOn()].join();
        // many at once: no more stay open than the filmstrip keeps
        await reset();
        await Promise.all(
          A.lib()
            .filter(i => i !== A.S.cur)
            .map(i => A.libOpen(i)),
        );
        out.many = [A.S.imgs.filter(i => i.dbid).length, A.lib().filter(loaded).length];
      } finally {
        window.fetch = real;
        if (src) A.E.sourceFrom = src;
      }
      return out;
    });
    const J = JSON.stringify(opens);
    check('a photo asked for several times at once is decoded once', opens.twice === 'p0,1,1,false,false', J);
    check(
      'a slow photo does not take the view from one opened after it, but stays open',
      opens.fast === 'p1,false,false' && opens.later === 'p1,true,true,false',
      opens.fast + ' ' + opens.later,
    );
    check('the busy bar is about the photo still wanted', opens.bar === 'p6,true,Opening p1' && opens.barEnd === 'p1,false', opens.bar + ' ' + opens.barEnd);
    check(
      'closing the Library, the open photo and a file from the computer count as newer',
      opens.closed === 'p6,false' && opens.back === 'p6,false' && opens.file === 'mine',
      [opens.closed, opens.back, opens.file].join(' '),
    );
    check('a look into the Library does not cancel a photo asked for in the filmstrip', opens.strip === 'true,p2,false', opens.strip);
    check(
      'a sample tile and a recipe link are newer than a photo still loading; closing the one in view is not',
      opens.tile === 'true,false,false' && opens.link === 'true,false,false' && opens.close === 'false,true,false',
      [opens.tile, opens.link, opens.close].join(' '),
    );
    check(
      'only the photo still wanted says why it cannot be opened',
      opens.quiet === 'p1,' && opens.loud === 'p6,true,false,true' && opens.both === 'false,false,true',
      [opens.quiet, opens.loud, opens.both].join(' '),
    );
    check(
      'a photo closed or deleted while it loads does not come back, and is let go of',
      opens.shut === 'p6,false,false,false' && opens.gone === 'p6,false,false,false,false',
      opens.shut + ' ' + opens.gone,
    );
    check(
      'opening many at once keeps no more than the filmstrip does',
      opens.many.every(n => n <= 6),
      String(opens.many),
    );

    // after a reload: the last photo is slow to load and another is opened meanwhile; a stored filter that does not exist
    await page.evaluate(() => {
      window.__app.closeLibrary();
      return window.__app.openImg(window.img('p0'));
    });
    await sleep(900); // stored
    await page.evaluate(() => localStorage.setItem('lumens.libFilter', '"gone"'));
    await page.route(/photos\/p0\.png/, async r => {
      await sleep(1500);
      await r.continue();
    });
    await page.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await until(() => page.evaluate(() => window.busyOn() && !!window.img('p1')));
    const boot = await page.evaluate(async () => {
      const A = window.__app;
      A.openLibrary();
      await A.openImg(window.img('p1'));
      const early = A.S.cur.name;
      await A.libReady();
      await window.pause(300);
      return [early, A.S.cur.name, A.libVisible(), A.LV.filter, document.querySelector('.lchip.on')?.dataset.f].join();
    });
    check(
      'the photo reopened at the start does not replace one opened meanwhile, nor close the Library; an unknown stored filter is All',
      boot === 'p1,p1,true,all,all',
      boot,
    );
    // the photo reopened at the start is still reopened after a look into the Library
    await page.evaluate(() => window.__app.openImg(window.img('p0')));
    await page.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await until(() => page.evaluate(() => window.busyOn() && !!window.img('p1')));
    const look = await page.evaluate(async () => {
      const A = window.__app;
      A.openLibrary();
      A.closeLibrary();
      const during = A.S.cur.name;
      await A.libReady();
      return [during !== 'p0', A.S.cur.name].join();
    });
    check('a look into the Library while it loads does not cancel it', look === 'true,p0', look);
    check('no page errors', !errs.length, errs.join(' | '));
  } finally {
    if (browser) await browser.close();
    if (srv) await srv.stop();
    fs.rmSync(PHOTOS, { recursive: true, force: true });
    fs.rmSync(EXPORTS, { recursive: true, force: true });
  }
}
for (const b of which.length ? which : ['chromium', 'firefox']) {
  for (const suite of [run, choosing])
    try {
      await suite(b);
    } catch (e) {
      check('suite ran', false, String((e && e.stack) || e));
    }
}
const bad = results.filter(r => !r).length;
console.log(bad ? bad + ' of ' + results.length + ' checks failed' : 'All ' + results.length + ' checks passed');
process.exit(bad ? 1 : 0);
