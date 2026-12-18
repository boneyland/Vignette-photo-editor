#!/usr/bin/env node
// Accessibility and UI scan of Vignette for the audit's a11y and ui areas: serves one checkout, opens the editor in one
// headless browser and, for each state (the main view, the Library, a dialog ...), writes a screenshot and checks:
//   - axe-core's WCAG 2.1 A/AA rules, if axe-core is installed (npm i --no-save axe-core; it is not a dependency);
//   - a keyboard walk: Tab up to --tabs times, recording what takes focus, whether the focus is visible (an outline or
//     a box-shadow that the element does not have unfocused), and, with a modal open, whether focus leaves it;
//   - layout: horizontal scrolling and controls cut off at the viewport's edge (run with --zoom 2 for 200% zoom).
// It changes nothing in the repo. Results: <out>/report.json, <out>/<state>.png, and a summary on stdout.
//
// usage (from the repo, so that playwright resolves):
//   node .claude/skills/audit-vignette/a11y-scan.mjs --out <dir> [--browser chromium|firefox] [--size 1400x900]
//     [--zoom 1|2] [--photo samples/beach.jpg] [--tabs 40] [--port 8180] [--only view,library]
//     [--state "<name>=<js run in the page, may await>"] ...   (adds states; repeat the flag)
//   CHROME=/path or FIREFOX=/path use an installed browser, as in the tests; HEADED=1 shows it.
//   Default states: view, library, info, palette, keys. Port <port> is used (default 8180, clear of the maintainer's editor on 8080).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { exposeHooks } = await import('../../../tests/hooks.mjs').catch(() => ({ exposeHooks: async () => {} }));   // absent on an older checkout

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const opts = n => argv.flatMap((a, i) => a === '--' + n && argv[i + 1] !== undefined ? [argv[i + 1]] : []);
if (!opt('out')) { console.error('need --out <dir>; see the header of this file'); process.exit(2); }
const ROOT = process.cwd(), OUT = path.resolve(opt('out'));
if (!fs.existsSync(ROOT + '/serve.mjs')) { console.error('run from the repo (no serve.mjs in ' + ROOT + ')'); process.exit(2); }
const BROWSER = opt('browser', 'chromium'), ZOOM = +opt('zoom', 1), TABS = +opt('tabs', 40), PORT = +opt('port', 8180);
const [W0, H0] = opt('size', '1400x900').split('x').map(Number), W = Math.round(W0 / ZOOM), H = Math.round(H0 / ZOOM);
const PHOTO = opt('photo', '');

const STATES = [
  ['view', ''],
  ['library', '__app.openLibrary()'],
  ['info', 'await __app.openInfo()'],
  ['palette', '__app.openPalette()'],
  ['keys', '__app.openKeys()'],
  ...opts('state').map(s => { const i = s.indexOf('='); return [s.slice(0, i), s.slice(i + 1)]; }),
].filter(([n]) => !opt('only') || opt('only').split(',').includes(n));

const req = createRequire(ROOT + '/package.json');
const { chromium, firefox } = req('playwright');
let axeSrc = null;
try { axeSrc = fs.readFileSync(req.resolve('axe-core/axe.min.js'), 'utf8'); }
catch (e) { console.log('axe-core not installed: skipping the automated WCAG rules (npm i --no-save axe-core to add them)'); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vignette-a11y-'));
fs.mkdirSync(TMP + '/photos'); fs.mkdirSync(TMP + '/exports');
const server = spawn('node', [ROOT + '/serve.mjs', '--port', String(PORT), '--photos', TMP + '/photos', '--exports', TMP + '/exports'], { stdio: 'ignore' });
const stop = () => { try { server.kill(); } catch (e) {} try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {} };
process.on('exit', stop); process.on('SIGINT', () => process.exit(130)); process.on('SIGTERM', () => process.exit(143));
async function until(fn, ms = 20000) { const t = Date.now(); let v; while (Date.now() - t < ms) { try { v = await fn(); } catch (e) { v = null; } if (v) return v; await sleep(250); } return v; }

// in the page: a short name for an element, the open modal (if any), and the layout checks
const PAGE_HELPERS = () => {
  window.__a11yName = e => {
    if (!e || e === document.body) return 'body';
    const lab = e.getAttribute('aria-label') || e.getAttribute('title') || (e.labels && e.labels[0] && e.labels[0].textContent) || e.placeholder || (e.textContent || '').trim();
    return e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '') + (lab ? ' "' + lab.replace(/\s+/g, ' ').slice(0, 40) + '"' : ' (no name)');
  };
  window.__a11yModal = () => [...document.querySelectorAll('[aria-modal="true"], #pal')].filter(e => e.getClientRects().length).pop() || null;
  window.__a11yRing = e => { const s = getComputedStyle(e); return { outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 ? s.outlineWidth + ' ' + s.outlineStyle : '', shadow: s.boxShadow !== 'none' ? s.boxShadow : '' }; };
  window.__a11yLayout = () => {
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight, cut = [];
    for (const e of document.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="slider"], [tabindex]:not([tabindex="-1"])')) {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      if (!r.width || !r.height || s.visibility === 'hidden' || s.display === 'none') continue;
      if (r.right <= vw + 1 && r.left >= -1 && r.bottom <= vh + 1) continue;
      let sc = false; for (let a = e.parentElement; a && a !== document.body && !sc; a = a.parentElement) { const o = getComputedStyle(a); sc = /auto|scroll/.test(o.overflowX + o.overflowY) && (a.scrollHeight > a.clientHeight || a.scrollWidth > a.clientWidth); }
      if (!sc) cut.push(window.__a11yName(e) + ` at ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    const small = [...document.querySelectorAll('button, [role="button"], input[type="checkbox"], input[type="radio"]')]
      .map(e => [e, e.getBoundingClientRect()]).filter(([e, r]) => r.width && r.height && (r.width < 24 || r.height < 24) && getComputedStyle(e).visibility !== 'hidden')
      .map(([e, r]) => window.__a11yName(e) + ` ${Math.round(r.width)}x${Math.round(r.height)}`);
    return { scrollX: document.documentElement.scrollWidth > vw + 1 ? document.documentElement.scrollWidth - vw : 0, cut: cut.slice(0, 30), cutCount: cut.length, smallTargets: small.slice(0, 30), smallCount: small.length };
  };
};

let browser, code = 0;
const report = { browser: BROWSER, viewport: `${W}x${H}`, zoom: ZOOM, axe: !!axeSrc, states: {} };
try {
  await sleep(800);
  browser = BROWSER === 'firefox'
    ? await firefox.launch({ headless: !process.env.HEADED, firefoxUserPrefs: { 'webgl.force-enabled': true }, ...(process.env.FIREFOX ? { executablePath: process.env.FIREFOX } : {}) })
    : await chromium.launch({ headless: !process.env.HEADED, executablePath: process.env.CHROME || undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const [name, js] of STATES) {
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: ZOOM });
    const page = await ctx.newPage(), errors = [];
    await exposeHooks(page);   // the editor has no window globals any more (step 4.12); on an older checkout its own are used
    page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(() => { try { localStorage.setItem('lumens.inviteOff', 'true'); } catch (e) {} });
    await page.addInitScript(PAGE_HELPERS);
    await page.goto(`http://localhost:${PORT}/?instant=1`, { waitUntil: 'load' });
    if (!await until(() => page.evaluate(() => { const c = window.__vignetteAgent && window.__vignetteAgent.current(); return !!(c && c.name); })))
      throw new Error(name + ': the editor did not open a photo within 20 s');
    if (PHOTO) {
      await page.evaluate(async p => { const b = await (await fetch('/' + p)).blob(); await window.__vignetteAgent.open([new File([b], p.split('/').pop(), { type: b.type })]); }, PHOTO);
      const base = path.basename(PHOTO).replace(/\.[^.]+$/, '');
      if (!await until(() => page.evaluate(n => window.__vignetteAgent.current().name.startsWith(n), base))) throw new Error(name + ': ' + PHOTO + ' did not open');
    }
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    if (js) await page.evaluate(`(async () => { ${js} })()`);
    await sleep(800);
    const R = { errors };
    await page.screenshot({ path: `${OUT}/${name}.png` });
    if (axeSrc) {
      await page.addScriptTag({ content: axeSrc });
      R.axe = await page.evaluate(async () => {
        const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] });
        return r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, wcag: v.tags.filter(t => /^wcag\d{3,}$/.test(t)), count: v.nodes.length,
          nodes: v.nodes.slice(0, 8).map(n => ({ target: n.target.join(' '), summary: (n.failureSummary || '').split('\n').slice(1, 2).join('').trim().slice(0, 160) })) }));
      });
    }
    R.layout = await page.evaluate(() => window.__a11yLayout());
    // keyboard walk; from the page body, or from inside the modal the state opened
    const modalAtStart = await page.evaluate(() => !!window.__a11yModal());
    const walk = [], seen = new Map();
    for (let i = 0; i < TABS; i++) {
      await page.keyboard.press('Tab'); await sleep(60);
      const f = await page.evaluate(() => {
        const e = document.activeElement, m = window.__a11yModal();
        if (!e || e === document.body) return { name: 'body', visible: false, inModal: !m };
        const ring = window.__a11yRing(e), r = e.getBoundingClientRect();
        return { name: window.__a11yName(e), ring: ring.outline || ring.shadow, onScreen: r.width > 0 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight, inModal: !m || m.contains(e) };
      });
      walk.push(f);
      seen.set(f.name, (seen.get(f.name) || 0) + 1);
      if (seen.get(f.name) > 1 && walk.length > 3 && f.name === walk[0].name) break; // came round to the start
    }
    R.keyboard = {
      modal: modalAtStart, steps: walk.length, distinct: seen.size,
      noVisibleRing: [...new Set(walk.filter(f => f.name !== 'body' && !f.ring).map(f => f.name))],
      offScreen: [...new Set(walk.filter(f => f.name !== 'body' && f.onScreen === false).map(f => f.name))],
      escapedModal: modalAtStart ? [...new Set(walk.filter(f => !f.inModal).map(f => f.name))] : [],
      order: walk.map(f => f.name),
    };
    if (modalAtStart) { // Escape should close it and put focus back somewhere sensible
      await page.keyboard.press('Escape'); await sleep(300);
      R.keyboard.afterEscape = await page.evaluate(() => ({ closed: !window.__a11yModal(), focus: window.__a11yName(document.activeElement) }));
    }
    report.states[name] = R;
    const ax = R.axe ? R.axe.map(v => `${v.id}(${v.count})`).join(' ') || 'none' : 'not run';
    R.keyboard.tabTaken = walk.every(f => f.name === 'body');
    console.log(`${name}: axe ${ax}; ` + (R.keyboard.tabTaken ? 'Tab never moved focus (the page takes the key)' : `tab ${R.keyboard.distinct} stops`) + `, ${R.keyboard.noVisibleRing.length} without a visible ring, ${R.keyboard.offScreen.length} off screen` +
      (modalAtStart ? `, ${R.keyboard.escapedModal.length} outside the modal, Escape ${R.keyboard.afterEscape.closed ? 'closes it, focus on ' + R.keyboard.afterEscape.focus : 'does not close it'}` : '') +
      `; scrollX ${R.layout.scrollX}px, ${R.layout.cutCount} controls cut off, ${R.layout.smallCount} targets under 24px` + (errors.length ? `; ${errors.length} page errors` : ''));
    if (errors.length) code = 1;
    await ctx.close();
  }
} catch (e) { console.error(String(e && e.stack || e)); code = 1; }
finally {
  fs.writeFileSync(OUT + '/report.json', JSON.stringify(report, null, 1));
  console.log('wrote ' + OUT + '/report.json and one screenshot per state');
  if (browser) await browser.close();
  process.exit(code);
}
