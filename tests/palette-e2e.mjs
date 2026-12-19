// The search (command palette): the top-bar button opens it, results show where each lives and its key, the
// highlighted result lights up its control on screen, panels are searchable, and what you ran comes back as Recent.
// usage: node tests/palette-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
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
  const PHOTOS = tmpDir('vignette-pal-'),
    EXPORTS = tmpDir('vignette-pal-exports-');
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
    }); // also runs on about:blank, where Firefox refuses storage   // no first-run invite over the page
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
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

    // names for assistive tech: the page language, every visible button, the curve inputs
    const names = await page.evaluate(() => {
      const named = b =>
        !!(
          (b.getAttribute('aria-label') || '').trim() ||
          b.getAttribute('aria-labelledby') ||
          (b.getAttribute('title') || '').trim() ||
          (b.textContent || '').trim()
        );
      return {
        lang: document.documentElement.lang,
        unnamed: [...document.querySelectorAll('button')]
          .filter(b => b.getClientRects().length && !named(b))
          .map(b => b.id || b.className || b.outerHTML.slice(0, 60)),
        curve: ['#curve-in', '#curve-out'].map(q => {
          const e = document.querySelector(q);
          return e ? e.getAttribute('aria-label') : 'absent';
        }),
      };
    });
    check('the page declares its language', names.lang === 'en', names.lang);
    check('every visible button has an accessible name', names.unnamed.length === 0, JSON.stringify(names.unnamed));
    check(
      'the curve inputs are labelled',
      names.curve.every(l => l === 'absent' || !!l),
      JSON.stringify(names.curve),
    );

    // WCAG 1.4.3: secondary text (group labels, inactive tabs) is at least 4.5:1 on the surface it sits on
    const contrast = await page.evaluate(() => {
      const lum = c => {
        const [r, g, b] = c.map(v => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const rgb = s => (s.match(/[\d.]+/g) || []).map(Number);
      const ratio = sel => {
        const el = document.querySelector(sel);
        if (!el) return 0;
        // the first fully opaque background up the tree; with none (text over a translucent layer or the photo) the
        // measure would be a guess, so it reports 0 and the check fails rather than assuming black
        let bg = null;
        for (let n = el; n && !bg; n = n.parentElement) {
          const c = rgb(getComputedStyle(n).backgroundColor);
          if (c.length === 3 || (c.length === 4 && c[3] === 1)) bg = c;
        }
        if (!bg) return 0;
        const f = lum(rgb(getComputedStyle(el).color)),
          b = lum(bg);
        return (Math.max(f, b) + 0.05) / (Math.min(f, b) + 0.05);
      };
      return { glab: ratio('.glab'), tab: ratio('#ltabs .tab:not(.on)') };
    });
    check('group label contrast >= 4.5', contrast.glab >= 4.5, contrast.glab.toFixed(2));
    check('inactive tab contrast >= 4.5', contrast.tab >= 4.5, contrast.tab.toFixed(2));

    const btn = await page.evaluate(() => {
      const b = document.querySelector('#b-search');
      return b && b.getClientRects().length ? b.dataset.tip : null;
    });
    check('a search button sits in the top bar', !!btn && /Search commands, tools and panels/.test(btn), String(btn));
    await page.click('#b-search');
    const opened = await page.evaluate(() => {
      const i = document.querySelector('#pal .pal-in');
      return !!i && document.activeElement === i && i.placeholder;
    });
    check('it opens the search with the box focused', opened === 'Search commands, tools and panels…', String(opened));

    await page.keyboard.type('undo');
    const top = await page.evaluate(() => {
      const o = document.querySelector('#pal .pal-i.on');
      return (
        o && {
          n: o.querySelector('.pal-n').textContent,
          p: o.querySelector('.pal-p').textContent,
          k: o.querySelector('.pal-k') && o.querySelector('.pal-k').textContent,
          ic: !!o.querySelector('.pal-ic svg'),
        }
      );
    });
    check(
      'a result shows its name, where it lives, its icon and its key',
      top && top.n === 'Undo' && top.p === 'Edit' && /Z/.test(top.k || '') && top.ic,
      JSON.stringify(top),
    );
    const lit = await page.evaluate(() => [...document.querySelectorAll('.pal-hl')].map(e => e.id));
    check('the highlighted result lights up its button', lit.length === 1 && lit[0] === 'b-undo', JSON.stringify(lit));

    await page.fill('#pal .pal-in', 'brush');
    const brush = await page.evaluate(() => {
      const o = document.querySelector('#pal .pal-i.on');
      const h = document.querySelector('.pal-hl');
      return o && { n: o.querySelector('.pal-n').textContent, p: o.querySelector('.pal-p').textContent, hl: h && h.dataset.tool };
    });
    check(
      'tools are found, with their group, and light up',
      brush && brush.n === 'Brush mask' && brush.p === 'Tools › Mask' && brush.hl === 'brush',
      JSON.stringify(brush),
    );

    await page.fill('#pal .pal-in', 'snapshots');
    const snap = await page.evaluate(() => {
      const o = document.querySelector('#pal .pal-i.on');
      return o && { n: o.querySelector('.pal-n').textContent, p: o.querySelector('.pal-p').textContent };
    });
    check('panels are found', snap && snap.n === 'Snapshots' && snap.p === 'Panels › Left', JSON.stringify(snap));
    await page.keyboard.press('Enter');
    const tab = await page.evaluate(() => ({
      open: !!document.querySelector('#pal'),
      on: (document.querySelector('#ltabs .tab.on') || {}).textContent,
      lit: document.querySelectorAll('.pal-hl').length,
    }));
    check('running a panel opens its tab and closes the search, nothing left lit', !tab.open && tab.on === 'Snapshots' && tab.lit === 0, JSON.stringify(tab));

    await page.click('#b-search');
    await page.keyboard.type('tone curve');
    const sec = await page.evaluate(() => {
      const o = document.querySelector('#pal .pal-i.on');
      return o && o.querySelector('.pal-p').textContent;
    });
    check('Develop sections are found as panels', sec === 'Panels › Develop', String(sec));
    await page.fill('#pal .pal-in', 'adjust exposure');
    const sl = await page.evaluate(() => {
      const o = document.querySelector('#pal .pal-i.on');
      return o && { n: o.querySelector('.pal-n').textContent, p: o.querySelector('.pal-p').textContent };
    });
    check('sliders show their section', sl && sl.n === 'Adjust Exposure' && sl.p === 'Sliders › Light', JSON.stringify(sl));
    await page.keyboard.press('Escape');

    await page.keyboard.press('Control+k');
    const rec = await page.evaluate(() => {
      const l = document.querySelector('#pal-l');
      const g = l.querySelector('.pal-g');
      const first = l.querySelector('.pal-i .pal-n');
      return { g: g && g.textContent, first: first && first.textContent };
    });
    check('what you ran comes back first, as Recent', rec.g === 'Recent' && rec.first === 'Snapshots', JSON.stringify(rec));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    check('Escape closes it and clears the light', await page.evaluate(() => !document.querySelector('#pal') && !document.querySelector('.pal-hl')));

    await page.click('#b-search');
    await page.mouse.click(1300, 800);
    check('a click outside closes it', await page.evaluate(() => !document.querySelector('#pal')));

    // sliders announce the shown value (units and all) and answer the arrow keys
    const slv = () =>
      page.evaluate(() => {
        const tr = document.querySelector('.sl:has(#sl-exposure) .tr');
        return tr && { now: tr.getAttribute('aria-valuenow'), text: tr.getAttribute('aria-valuetext'), shown: document.querySelector('#sl-exposure').value };
      });
    const s0 = await slv();
    check('a slider has aria-valuetext matching its readout', !!s0 && !!s0.text && s0.text === s0.shown, JSON.stringify(s0));
    await page.focus('.sl:has(#sl-exposure) .tr');
    await page.keyboard.press('ArrowRight');
    const s1 = await slv();
    check('ArrowRight moves the slider and its valuetext follows', !!s1 && s1.now !== s0.now && s1.text === s1.shown, JSON.stringify(s1));
    await page.keyboard.press('Home');

    // Tab belongs to the browser: it moves focus and leaves the panels alone; Ctrl+. hides them
    const panels = () => page.evaluate(() => document.querySelector('#app').classList.contains('hide-l'));
    await page.focus('#b-lib');
    const before = await panels();
    await page.keyboard.press('Tab');
    const moved = await page.evaluate(() => document.activeElement && document.activeElement.id !== 'b-lib');
    check('Tab moves focus and does not toggle the panels', moved && (await panels()) === before);
    await page.keyboard.press('Control+.');
    check('Ctrl+. toggles the panels', (await panels()) === !before);
    // dialogs are modal for the keyboard: Tab and Shift+Tab wrap inside, Escape closes and gives the focus back
    await page.focus('#b-lib');
    await page.evaluate(() => window.__app.openKeys());
    check('the shortcuts dialog opens', await until(() => page.evaluate(() => !!document.querySelector('.dlg'))));
    const trapped = async (key, n) => {
      for (let i = 0; i < n; i++) {
        await page.keyboard.press(key);
        if (!(await page.evaluate(() => !!document.activeElement && !!document.activeElement.closest('.dlg')))) return false;
      }
      return true;
    };
    check('Tab stays inside the open dialog', await trapped('Tab', 12));
    check('Shift+Tab stays inside the open dialog', await trapped('Shift+Tab', 13));
    await page.keyboard.press('Escape');
    check(
      'Escape closes the dialog and focus returns',
      await page.evaluate(
        () => !document.querySelector('.dlg') && document.activeElement && document.activeElement.id === 'b-lib' && !document.querySelector('[inert]'),
      ),
    );
    // overlays can stack (a dialog over the compare view) and close in any order: the newest holds Tab, the page stays inert
    // until the last one closes
    await page.evaluate(() => {
      const mk = id => {
        const d = document.createElement('div');
        d.id = id;
        d.innerHTML = '<button>one</button><button>two</button>';
        document.querySelector('#app').appendChild(d);
        return d;
      };
      // each is appended, then trapped, as openDialog and the compare view do
      window.__traps = [window.__app.trapFocus(mk('trap-a'))];
      const b = mk('trap-b');
      window.__traps.push(window.__app.trapFocus(b));
      b.querySelector('button').focus();
    });
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    const inB = await page.evaluate(() => document.activeElement?.parentElement?.id);
    const stacked = await page.evaluate(() => {
      window.__traps[0]();
      return { lib: document.querySelector('#b-lib').closest('[inert]') !== null, b: !document.querySelector('#trap-b').closest('[inert]') };
    });
    await page.keyboard.press('Tab');
    const stillB = await page.evaluate(() => document.activeElement?.parentElement?.id);
    const clean = await page.evaluate(() => {
      window.__traps[1]();
      document.querySelector('#trap-a').remove();
      document.querySelector('#trap-b').remove();
      return !document.querySelector('[inert]');
    });
    check(
      'stacked overlays: the newest holds Tab and the page stays inert until the last closes',
      inB === 'trap-b' && stacked.lib && stacked.b && stillB === 'trap-b' && clean,
      JSON.stringify({ inB, stacked, stillB, clean }),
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
