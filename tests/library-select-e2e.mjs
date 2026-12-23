// Library selection: the Select menu (all, none, invert, by flag, rating, label), the quick All / None / Invert in the
// selection bar, the keys, and dragging a box with the mouse (replace, add with Shift/Ctrl, take away with Alt), which
// must not open a photo and must leave file drops alone. Also deleting photos, zip exports in which a photo fails or leaves, and Undo batch.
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
