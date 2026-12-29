#!/usr/bin/env node
// Accessibility and UI scan of Vignette for the audit's a11y and ui areas: serves one checkout, opens the editor in one
// headless browser and, for each state (the main view, the Library, a dialog ...), writes a screenshot and checks:
//   - axe-core's WCAG 2.1 A/AA rules, if axe-core is installed (npm i --no-save axe-core; it is not a dependency);
//   - a keyboard walk: Tab up to --tabs times, recording what takes focus, whether the focus is visible (an outline or
//     a box-shadow that the element does not have unfocused), and, with a modal open, whether focus leaves it;
//   - layout: horizontal scrolling and controls cut off at the viewport's edge (run with --zoom 2 for 200% zoom);
//     controls partly clipped by a box that hides its overflow (a bar too short for its buttons); controls covered by
//     another element, sampled with elementFromPoint, inside the open modal if any (not those under a whole layer such
//     as the Library); pairs of controls whose boxes, outline included, overlap (a selected thumbnail's ring over chips);
//   - a probe, when a state's js returns { probe: '<what it checks>', ok, detail }: a behaviour the screenshot cannot
//     show (sync-switch: the Sync dialog keeps its ticked groups when another source photo is picked).
// It changes nothing in the repo. Results: <out>/report.json, <out>/<state>.png, and a summary on stdout.
//
// usage (from the repo, so that playwright resolves):
//   node .claude/skills/audit-vignette/a11y-scan.mjs --out <dir> [--browser chromium|firefox] [--size 1400x900]
//     [--zoom 1|2] [--photo samples/beach.jpg] [--tabs 40] [--port 8180] [--only view,library]
//     [--state "<name>=<js run in the page, may await>"] ...   (adds states; repeat the flag)
//   CHROME=/path or FIREFOX=/path use an installed browser, as in the tests; HEADED=1 shows it.
//   Default states: view, library, info, palette, keys, ask (the Ask bar with its hint and suggestions), sync (the
//   Library's Sync settings dialog over three photos), sync-switch (the same after unticking groups and picking another
//   source photo; a probe). Port <port> is used (default 8180, clear of the maintainer's editor on 8080).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { exposeHooks } = await import('../../../tests/hooks.mjs').catch(() => ({ exposeHooks: async () => {} }));   // absent on an older checkout
const { CHROME_GL } = await import('../../../tests/chrome-gl.mjs').catch(() => ({ CHROME_GL: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }));   // the GPU where there is one

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const opts = n => argv.flatMap((a, i) => a === '--' + n && argv[i + 1] !== undefined ? [argv[i + 1]] : []);
if (!opt('out')) { console.error('need --out <dir>; see the header of this file'); process.exit(2); }
const ROOT = process.cwd(), OUT = path.resolve(opt('out'));
if (!fs.existsSync(ROOT + '/serve.mjs')) { console.error('run from the repo (no serve.mjs in ' + ROOT + ')'); process.exit(2); }
const BROWSER = opt('browser', 'chromium'), ZOOM = +opt('zoom', 1), TABS = +opt('tabs', 40), PORT = +opt('port', 8180);
const [W0, H0] = opt('size', '1400x900').split('x').map(Number), W = Math.round(W0 / ZOOM), H = Math.round(H0 / ZOOM);
const PHOTO = opt('photo', '');

// the Library's Sync dialog needs several photos selected: open two more samples, select all, press Sync settings
const SYNC_OPEN = `const wait = ms => new Promise(r => setTimeout(r, ms));
  for (const p of ['samples/skyline.jpg', 'samples/waterfall.jpg']) {
    const b = await (await fetch('/' + p)).blob();
    await window.__vignetteAgent.open([new File([b], p.split('/').pop(), { type: b.type })]);
    await wait(400);
  }
  __app.openLibrary();
  for (let t = 0; t < 40 && __app.lib().length < 3; t++) await wait(250);
  await wait(400);
  __app.setLibSelecting(true);
  __app.lib().forEach(i => __app.LV.sel.add(i));
  __app.renderLibFoot();
  await wait(200);
  const go = document.querySelector('#lib-sync');
  if (!go || go.disabled) throw new Error('no enabled Sync settings button (' + __app.lib().length + ' photos in the Library)');
  go.click();
  await wait(400);`;
// untick every group that is ticked and tick one that is not, pick another source photo, then compare
const SYNC_SWITCH = SYNC_OPEN + `
  const boxes = () => [...document.querySelectorAll('.lgroups input[type="checkbox"]')].map(c => c.dataset.g + ':' + c.checked);
  const cbs = [...document.querySelectorAll('.lgroups input[type="checkbox"]')];
  const firstOff = cbs.find(c => !c.checked);
  cbs.forEach(c => { if (c.checked || c === firstOff) c.click(); });
  const before = boxes();
  const other = document.querySelector('.lrefs .lref:not(.on)');
  if (!other) return { probe: 'Sync keeps its ticked groups after picking another source photo', ok: false, detail: 'no other photo to pick' };
  other.click();
  await wait(400);
  const after = boxes();
  return { probe: 'Sync keeps its ticked groups after picking another source photo', ok: before.join() === after.join(),
    detail: before.join() === after.join() ? '' : 'before ' + before.filter(x => !after.includes(x)).join(' ') + '; after ' + after.filter(x => !before.includes(x)).join(' ') };`;

const STATES = [
  ['view', ''],
  ['library', '__app.openLibrary()'],
  ['info', 'await __app.openInfo()'],
  ['palette', '__app.openPalette()'],
  ['keys', '__app.openKeys()'],
  ['ask', '__app.mock()'],   // a stub provider, so the Ask bar shows as it does with a key: hint, suggestions, buttons
  ['sync', SYNC_OPEN],
  ['sync-switch', SYNC_SWITCH],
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
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight, cut = [], clipped = [], covered = [];
    const boxes = [], overlaps = [];
    const modal = window.__a11yModal(), at = r => `at ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
    for (const e of document.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="slider"], [tabindex]:not([tabindex="-1"])')) {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      if (!r.width || !r.height || s.visibility === 'hidden' || s.display === 'none') continue;
      if (r.right <= vw + 1 && r.left >= -1 && r.bottom <= vh + 1) {
        if (r.width <= 2 || r.height <= 2) continue;   // visually hidden on purpose
        let scrolledOut = false;
        // partly clipped by an ancestor that hides its overflow; wholly hidden is a collapsed section, on purpose
        for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) {
          const o = getComputedStyle(a), hx = /hidden|clip/.test(o.overflowX), hy = /hidden|clip/.test(o.overflowY);
          const q = a.getBoundingClientRect();
          // scrolled out of a scroller (a chip strip that scrolls sideways): reachable, not clipped
          const sx = /auto|scroll/.test(o.overflowX) && (r.left < q.left - 1 || r.right > q.right + 1), sy = /auto|scroll/.test(o.overflowY) && (r.top < q.top - 1 || r.bottom > q.bottom + 1);
          if (sx || sy) { scrolledOut = true; break; }
          if (!hx && !hy) continue;
          const outX = hx && (r.left < q.left - 1 || r.right > q.right + 1), outY = hy && (r.top < q.top - 1 || r.bottom > q.bottom + 1);
          const meets = r.right > q.left && r.left < q.right && r.bottom > q.top && r.top < q.bottom;
          if ((outX || outY) && meets) {
            const vis = (Math.min(r.right, q.right) - Math.max(r.left, q.left)) * (Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top));
            clipped.push(window.__a11yName(e) + ` ${at(r)}, ${Math.round(100 * vis / (r.width * r.height))}% shown, clipped by ` + window.__a11yName(a));
            break;
          }
          if (!meets) break;
        }
        // covered: another element on top at two or more of five points (centre and four inset), inside the modal if one is open
        if (scrolledOut || (modal && !modal.contains(e)) || s.pointerEvents === 'none') continue;
        const pts = [[.5, .5], [.25, .25], [.75, .25], [.25, .75], [.75, .75]], over = new Map();
        for (const [fx, fy] of pts) {
          const h = document.elementFromPoint(r.left + fx * r.width, r.top + fy * r.height);
          if (h && !e.contains(h) && !h.contains(e) && !(e.labels && [...e.labels].some(l => l.contains(h)))) over.set(h, (over.get(h) || 0) + 1);
        }
        const top = [...over].sort((a, b) => b[1] - a[1])[0], hits = [...over.values()].reduce((a, b) => a + b, 0);
        // wholly under a layer much larger than itself (the Library over the editor, a drawer): hidden, not overlapped
        let layer = false;
        if (top && hits === pts.length)
          for (let a = top[0]; a && a !== document.body && !layer; a = a.parentElement) {
            const q = a.getBoundingClientRect();
            layer = q.left <= r.left && q.right >= r.right && q.top <= r.top && q.bottom >= r.bottom && q.width * q.height >= 4 * r.width * r.height;
          }
        if (top && hits >= 2 && !layer) covered.push(window.__a11yName(e) + ` ${at(r)} under ` + window.__a11yName(top[0]));
        if (!layer) boxes.push([e, r, s]);
        continue;
      }
      let sc = false; for (let a = e.parentElement; a && a !== document.body && !sc; a = a.parentElement) { const o = getComputedStyle(a); sc = /auto|scroll/.test(o.overflowX + o.overflowY) && (a.scrollHeight > a.clientHeight || a.scrollWidth > a.clientWidth); }
      if (!sc) cut.push(window.__a11yName(e) + ' ' + at(r));
    }
    // overlapping boxes: two controls, neither inside the other, whose boxes (with the outline a selected or focused one
    // draws: outline width + offset) cross by more than 1 px each way; elementFromPoint cannot see an outline
    const grow = (r, s) => { const g = s.outlineStyle !== 'none' ? Math.max(0, parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset || 0)) : 0; return [r.left - g, r.top - g, r.right + g, r.bottom + g]; };
    const bx = boxes.slice(0, 600).map(([e, r, s]) => [e, grow(r, s)]);
    for (let i = 0; i < bx.length && overlaps.length < 60; i++)
      for (let j = i + 1; j < bx.length; j++) {
        const [a, p] = bx[i], [b, q] = bx[j];
        if (a.contains(b) || b.contains(a)) continue;
        const ox = Math.min(p[2], q[2]) - Math.max(p[0], q[0]), oy = Math.min(p[3], q[3]) - Math.max(p[1], q[1]);
        if (ox > 1 && oy > 1) overlaps.push(window.__a11yName(a) + ' and ' + window.__a11yName(b) + ` overlap ${Math.round(ox)}x${Math.round(oy)}px`);
      }
    const small = [...document.querySelectorAll('button, [role="button"], input[type="checkbox"], input[type="radio"]')]
      .map(e => [e, e.getBoundingClientRect()]).filter(([e, r]) => r.width && r.height && (r.width < 24 || r.height < 24) && getComputedStyle(e).visibility !== 'hidden')
      .map(([e, r]) => window.__a11yName(e) + ` ${Math.round(r.width)}x${Math.round(r.height)}`);
    return { scrollX: document.documentElement.scrollWidth > vw + 1 ? document.documentElement.scrollWidth - vw : 0, cut: cut.slice(0, 30), cutCount: cut.length,
      clipped: clipped.slice(0, 30), clippedCount: clipped.length, covered: covered.slice(0, 30), coveredCount: covered.length,
      overlaps: overlaps.slice(0, 30), overlapCount: overlaps.length, smallTargets: small.slice(0, 30), smallCount: small.length };
  };
};

let browser, code = 0;
const report = { browser: BROWSER, viewport: `${W}x${H}`, zoom: ZOOM, axe: !!axeSrc, states: {} };
try {
  await sleep(800);
  browser = BROWSER === 'firefox'
    ? await firefox.launch({ headless: !process.env.HEADED, firefoxUserPrefs: { 'webgl.force-enabled': true }, ...(process.env.FIREFOX ? { executablePath: process.env.FIREFOX } : {}) })
    : await chromium.launch({ headless: !process.env.HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] });
  for (const [name, js] of STATES) {
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: ZOOM });
    const page = await ctx.newPage(), errors = [];
    await exposeHooks(page);   // the editor has no window globals any more; on an older checkout its own are used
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
    const ret = js ? await page.evaluate(`(async () => { ${js} })()`) : null;
    await sleep(800);
    const R = { errors };
    if (ret && ret.probe) R.probe = ret;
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
      `; scrollX ${R.layout.scrollX}px, ${R.layout.cutCount} controls cut off, ${R.layout.clippedCount} clipped, ${R.layout.coveredCount} covered, ${R.layout.overlapCount} overlapping, ${R.layout.smallCount} targets under 24px` +
      (R.probe ? `; probe "${R.probe.probe}": ${R.probe.ok ? 'ok' : 'FAILED' + (R.probe.detail ? ' (' + R.probe.detail + ')' : '')}` : '') + (errors.length ? `; ${errors.length} page errors` : ''));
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
