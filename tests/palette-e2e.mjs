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
const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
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
  for (let i = 0; i < 3; i++) fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/p' + i + '.png'); // photos for Compare and Survey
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

    // ---- keyboard: a control reached with Tab keeps Enter, Space and the arrows; a mouse click leaves Space on before/after
    const probe = () =>
      page.evaluate(() => {
        const p = (window.__probe = window.__probe || { n: 0 });
        return p.n;
      });
    await page.evaluate(() => {
      // a Pro-mode toolbar button that counts its clicks, focused as Tab would: :focus-visible is set by the keyboard
      const b = document.createElement('button');
      b.id = 'kb-probe';
      b.textContent = 'probe';
      window.__probe = { n: 0, ev: [] };
      b.addEventListener('click', () => window.__probe.n++);
      document.querySelector('#top').appendChild(b);
    });
    // Space or an arrow left to the button is not defaultPrevented; taken for before/after or the next photo, it is
    const spaceDefault = () =>
      page.evaluate(() => {
        const b = document.querySelector('#kb-probe');
        const e = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
        b.dispatchEvent(e);
        return e.defaultPrevented;
      });
    const arrowDefault = () =>
      page.evaluate(() => {
        const b = document.querySelector('#kb-probe');
        const e = new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true });
        b.dispatchEvent(e);
        return e.defaultPrevented;
      });
    // focus the probe, then reach it again with real keys (Shift+Tab from the first stop would leave the page in Firefox)
    await page.evaluate(() => document.querySelector('#kb-probe').focus());
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const onProbe = await page.evaluate(() => document.activeElement && document.activeElement.id === 'kb-probe');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    check('a keyboard-focused toolbar button is activated by Enter and Space', onProbe && (await probe()) === 2, JSON.stringify({ onProbe, n: await probe() }));
    check('Space on a keyboard-focused button is not taken for before/after', (await spaceDefault()) === false);
    check('arrows on a keyboard-focused button are not taken for the next photo', (await arrowDefault()) === false);
    // after a mouse click the button keeps focus, but Space is before/after again
    await page.evaluate(() => document.activeElement.blur());
    await page.click('#kb-probe');
    const mouseState = await page.evaluate(() => ({ on: document.activeElement.id, fv: document.activeElement.matches(':focus-visible') }));
    check('after a mouse click Space still toggles before/after', mouseState.on === 'kb-probe' && (await spaceDefault()) === true, JSON.stringify(mouseState));
    await page.evaluate(() => document.querySelector('#kb-probe').remove());
    await page.evaluate(() => document.activeElement && document.activeElement.blur());

    // Ctrl+. matches the physical key: on a German layout Shift+. types ':' (code stays Period)
    const hid = () =>
      page.evaluate(() => ({
        l: document.querySelector('#app').classList.contains('hide-l'),
        r: document.querySelector('#app').classList.contains('hide-r'),
        s: document.querySelector('#app').classList.contains('hide-strip'),
      }));
    if ((await hid()).l) await page.keyboard.press('Control+.'); // the Tab check above left them hidden
    const h0 = await hid();
    await page.evaluate(() =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ':', code: 'Period', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })),
    );
    const h1 = await hid();
    check('Ctrl+Shift+Period (key ":") hides the panels and the filmstrip', !h0.l && h1.l && h1.r && h1.s, JSON.stringify({ h0, h1 }));
    await page.evaluate(() =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ':', code: 'Period', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })),
    );
    check('and again shows them', JSON.stringify(await hid()) === JSON.stringify(h0), JSON.stringify(await hid()));
    await page.evaluate(() => {
      const i = document.createElement('input');
      i.id = 'kb-text';
      document.querySelector('#app').appendChild(i);
      i.focus();
      i.dispatchEvent(new KeyboardEvent('keydown', { key: '.', code: 'Period', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    check('Ctrl+. does nothing while typing in a text field', JSON.stringify(await hid()) === JSON.stringify(h0));
    await page.evaluate(() => document.querySelector('#kb-text').remove());

    // the toast stays live (never inert) under a dialog; an overlay added after the trap keeps Tab; a dialog body that
    // fills later gets a keyboard stop only while it scrolls with nothing to focus
    await page.evaluate(() => window.__app.openKeys());
    await until(() => page.evaluate(() => !!document.querySelector('.dlg')));
    const toastLive = await page.evaluate(() => {
      const t = document.querySelector('#toast');
      return !!t && !t.closest('[inert]') && !!document.querySelector('#top').closest('[inert]');
    });
    check('a dialog leaves #toast live and makes the rest of the app inert', toastLive);
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const d = document.createElement('div');
      d.id = 'late-a';
      d.innerHTML = '<button id="late-b1">one</button>';
      document.querySelector('#app').appendChild(d);
      window.__lateTrap = window.__app.trapFocus(d);
      const o = document.createElement('div');
      o.id = 'late-o';
      o.innerHTML = '<button id="late-o1">x</button><button id="late-o2">y</button>';
      document.querySelector('#app').appendChild(o); // added after the trap opened, like the palette
      document.querySelector('#late-o1').focus();
    });
    await page.keyboard.press('Tab');
    const late = await page.evaluate(() => document.activeElement && document.activeElement.id);
    check('an overlay added after a trap opened keeps its own Tab', late === 'late-o2', String(late));
    await page.evaluate(() => {
      window.__lateTrap();
      document.querySelector('#late-a').remove();
      document.querySelector('#late-o').remove();
    });
    await page.evaluate(() => {
      const d = window.__app.openDialog('Late body', document.createElement('div'), null);
      const bd = d.querySelector('.bd');
      window.__lateBd = bd;
      bd.style.maxHeight = '80px';
      bd.style.overflow = 'auto';
      const p = document.createElement('div');
      p.style.height = '400px';
      p.textContent = 'tall';
      bd.appendChild(p);
    });
    const stop1 = await until(() => page.evaluate(() => window.__lateBd.getAttribute('tabindex') === '0'), 4000);
    await page.evaluate(() => {
      window.__lateBd.appendChild(Object.assign(document.createElement('button'), { textContent: 'later' }));
    });
    const stop2 = await until(() => page.evaluate(() => !window.__lateBd.hasAttribute('tabindex')), 4000);
    check(
      'a body filled after openDialog that scrolls with nothing to focus gets a tab stop, and loses it with a button',
      !!stop1 && !!stop2,
      JSON.stringify({ stop1, stop2 }),
    );
    await page.keyboard.press('Escape');

    // ---- Compare and Survey: focus goes in, comes back; Enter on a button is the button's
    await page.evaluate(() => window.__app.openLibrary());
    await until(() => page.evaluate(() => window.__app.lib().length >= 3));
    await page.evaluate(() => window.__app.closeLibrary && window.__app.closeLibrary());
    for (const kind of ['Compare', 'Survey', 'Survey buttons']) {
      await page.focus('#b-lib');
      await page.evaluate(k => (k === 'Compare' ? window.__app.openCompare : window.__app.openSurvey)(window.__app.lib().slice(0, 3)), kind);
      await until(() => page.evaluate(() => !!document.querySelector('#cmpv')));
      await sleep(400);
      const f = await page.evaluate(() => ({
        cls: document.activeElement.className,
        inV: !!document.activeElement.closest('#cmpv'),
        x: document.activeElement.classList.contains('cmp-x'),
      }));
      if (kind !== 'Survey buttons') check(kind + ' moves focus to its close button', f.inV && f.x, JSON.stringify(f));
      if (kind === 'Survey buttons') {
        // Enter on a tile's × and on a footer button is that button's, not "compare the last two"
        const nest = await page.evaluate(
          () =>
            [...document.querySelectorAll('.srv-t')].filter(
              t => t.matches('button,[tabindex],[role="button"]') || t.querySelector('button button,[role="button"],[tabindex] button'),
            ).length,
        );
        check('Survey: no tile is a control containing another button', nest === 0, String(nest));
        const srvNames = await page.evaluate(() =>
          [...document.querySelectorAll('.srv-t')].map(t => [
            t.getAttribute('aria-label'),
            t.querySelector('.srv-stop')?.getAttribute('aria-label'),
            t.querySelector('.srv-stop')?.getAttribute('role'),
            t.querySelector('.srv-stop')?.tabIndex,
          ]),
        );
        check(
          'Survey: each tile’s keyboard stop is a focusable image named after its photo',
          srvNames.length > 0 && srvNames.every(([g, b, r, ti]) => g && b === g && r === 'img' && ti === 0),
          JSON.stringify(srvNames),
        );
        await page.focus('.srv-t .srv-stop');
        await page.keyboard.press('Enter');
        await until(() => page.evaluate(() => !!document.querySelector('#cmpv.compare')), 3000);
        check('Survey: Enter on a focused tile compares the last two', await page.evaluate(() => !!document.querySelector('#cmpv.compare')));
        await page.evaluate(() => window.__app.closeCmp());
        await until(() => page.evaluate(() => !document.querySelector('#cmpv')), 3000);
        await page.evaluate(() => window.__app.openSurvey(window.__app.lib().slice(0, 3)));
        await until(() => page.evaluate(() => document.querySelectorAll('#cmpv.survey .srv-t').length === 3), 3000);
        const n0 = await page.evaluate(() => document.querySelectorAll('.srv-t').length);
        await page.focus('.srv-t .srv-x');
        await page.keyboard.press('Enter'); // Compare would open within this keydown, before the drop lands
        await until(() => page.evaluate(n => document.querySelectorAll('.srv-t').length < n, n0), 3000);
        const st = await page.evaluate(() => ({
          survey: !!document.querySelector('#cmpv.survey'),
          cmp: !!document.querySelector('#cmpv.compare'),
          n: document.querySelectorAll('.srv-t').length,
          focus: !!document.activeElement?.matches('.srv-t:not(.gone) .srv-stop'),
        }));
        check('Survey: Enter on a tile × drops it and does not open Compare', st.survey && !st.cmp && st.n === n0 - 1, JSON.stringify({ n0, st }));
        check('Survey: focus moves to the next photo, not the page', st.focus, JSON.stringify(st));
        const n1 = await page.evaluate(() => document.querySelectorAll('.srv-t').length);
        await page.focus('.srv-t .srv-stop');
        const inTile = await page.evaluate(() => !!document.activeElement.closest('.srv-t'));
        await page.keyboard.press('Delete');
        await until(() => page.evaluate(n => document.querySelectorAll('.srv-t').length < n, n1), 3000);
        const n2 = await page.evaluate(() => document.querySelectorAll('.srv-t').length);
        check('Survey: Delete on a focused tile drops it', inTile && n2 === n1 - 1, JSON.stringify({ n1, n2 }));
        await page.focus('#srv-pick');
        await page.keyboard.press('Enter'); // "Pick the remaining" picks them and closes the survey
        await until(() => page.evaluate(() => !document.querySelector('#cmpv.survey')), 3000);
        const afterPick = await page.evaluate(() => ({ closed: !document.querySelector('#cmpv.survey'), cmp: !!document.querySelector('#cmpv.compare') }));
        check('Survey: Enter on a footer button activates it and does not open Compare', afterPick.closed && !afterPick.cmp, JSON.stringify(afterPick));
        await page.evaluate(() => window.__app.closeCmp());
        await until(() => page.evaluate(() => !document.querySelector('#cmpv')), 3000);
        await page.focus('#b-lib');
        continue;
      }
      await page.keyboard.press('Escape');
      await until(() => page.evaluate(() => !document.querySelector('#cmpv')), 3000);
      const back = await page.evaluate(() => document.activeElement && document.activeElement.id);
      check(kind + ' closing with Escape returns focus to the opener', back === 'b-lib', String(back));
    }

    // About: the links to the repository and to the commit the page was served from
    const about = await page.evaluate(() => {
      const meta = /** @type {HTMLMetaElement} */ (document.querySelector('meta[name="commit"]'));
      const read = () => {
        document.getElementById('b-about').click();
        const links = [...document.querySelectorAll('#about-src a')].map(a => a.textContent + ' ' + a.getAttribute('href'));
        document.querySelector('.dlg h2 .ib').click();
        return links;
      };
      const was = meta.content;
      meta.content = '0123456789abcdef0123456789abcdef01234567';
      const known = read();
      meta.content = '';
      const unknown = read();
      meta.content = was;
      return { known, unknown };
    });
    const repo = 'https://github.com/boneyland/Vignette-photo-editor';
    check(
      'About links to GitHub and to the commit by its short hash',
      about.known.join() === `GitHub ${repo},0123456 ${repo}/commit/0123456789abcdef0123456789abcdef01234567`,
      JSON.stringify(about.known),
    );
    check('About leaves the version out when the commit is not known', about.unknown.join() === 'GitHub ' + repo, JSON.stringify(about.unknown));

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
