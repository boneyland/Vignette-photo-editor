// Installable and offline: the manifest and icons, a service worker that precaches every file the editor needs, and a
// page that reloads and edits (HEIC decode included) after the server has been stopped.
// usage: node tests/pwa-e2e.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
import { startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
import path from 'node:path';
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
let current = 'static';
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
async function until(fn, ms = 20000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) {
    v = await fn();
    if (v) return v;
    await sleep(250);
  }
  return v;
}
const exists = f => fs.existsSync(path.join(APP, f));

// ---- files, no browser ----
const sw = fs.readFileSync(APP + '/sw.js', 'utf8');
const PRECACHE = eval(/const PRECACHE = (\[[\s\S]*?\n\]);/.exec(sw)[1]);
const man = JSON.parse(fs.readFileSync(APP + '/manifest.webmanifest', 'utf8'));
const html = fs.readFileSync(APP + '/index.html', 'utf8');
check('manifest has name, start_url, standalone display', !!man.name && man.start_url === './' && man.display === 'standalone');
const pngSize = f => {
  const b = fs.readFileSync(path.join(APP, f));
  return b.readUInt32BE(16) + 'x' + b.readUInt32BE(20);
};
check(
  'manifest icons exist at their declared sizes, with a maskable one',
  man.icons.every(i => exists(i.src) && (i.type !== 'image/png' || pngSize(i.src) === i.sizes)) &&
    man.icons.some(i => i.purpose === 'maskable') &&
    man.icons.some(i => i.sizes === '512x512' && i.purpose === 'any'),
);
check('page links the manifest and an apple touch icon', /rel="manifest" href="manifest\.webmanifest"/.test(html) && /rel="apple-touch-icon"/.test(html));
check('page loads no stylesheet or script from another site', !/(?:href|src)="https?:\/\//.test(html));
check(
  'every precached file exists',
  PRECACHE.every(f => f === './' || exists(f)),
  PRECACHE.filter(f => f !== './' && !exists(f)).join(', '),
);
const walk = d => fs.readdirSync(path.join(APP, d), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]));
const shipped = ['css', 'js', 'agent', 'lib', 'samples', 'icons']
  .flatMap(walk)
  .filter(f => !/(LICENSE|VERSIONS)[^/]*$|\.md$|icons\/icon\.svg$/.test(f) || f === 'icons/icon.svg');
check(
  'every shipped file is precached',
  shipped.every(f => PRECACHE.includes(f)),
  shipped.filter(f => !PRECACHE.includes(f)).join(', '),
);
check(
  'render.yaml copies the worker, manifest and icons',
  /cp -R [^&]*manifest\.webmanifest[^&]*sw\.js[^&]*icons/.test(fs.readFileSync(APP + '/render.yaml', 'utf8')),
);

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-pwa-'),
    EXPORTS = tmpDir('vignette-pwa-exports-');
  let srv;
  let browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } }),
      page = await ctx.newPage();
    const errs = [];
    await exposeHooks(page);
    page.on('pageerror', e => errs.push(String(e)));
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lumens.inviteOff', 'true');
      } catch (e) {}
    });
    await page.goto(ORIGIN + '/?sw=1', { waitUntil: 'load' });
    const ready = () =>
      until(() =>
        page.evaluate(() => {
          const c = window.__vignetteAgent && window.__vignetteAgent.current();
          return !!(c && c.name);
        }),
      );
    check('the editor starts', !!(await ready()));
    const active = await until(() =>
      page.evaluate(async () => {
        const r = await navigator.serviceWorker.getRegistration();
        return !!(r && r.active && r.active.state === 'activated');
      }),
    );
    check('the service worker is active', !!active);
    const cached = await page.evaluate(async () => (await (await caches.open('vignette-app')).keys()).map(r => new URL(r.url).pathname));
    check(
      'install precached the whole app',
      PRECACHE.every(f => cached.includes(f === './' ? '/' : '/' + f)),
      PRECACHE.filter(f => !cached.includes(f === './' ? '/' : '/' + f)).join(', '),
    );
    const live = await page.evaluate(async () => {
      const r = await fetch('api/photos');
      return r.ok && /json/.test(r.headers.get('content-type'));
    });
    check('the server API passes through the worker', live);
    const own = await page.evaluate(async () => (await (await caches.open('vignette-app')).keys()).some(r => /\/api\/|relay\.json/.test(r.url)));
    check('the API and relay.json are never cached', !own);
    await page.reload({ waitUntil: 'load' });
    await ready();
    check('the page is controlled by the worker after a reload', await page.evaluate(() => !!navigator.serviceWorker.controller));

    // ---- offline: the server is gone ----
    await srv.stop();
    srv = null;
    await page.reload({ waitUntil: 'load' });
    check('offline: the editor reloads and opens its sample', !!(await ready()));
    check(
      'offline: Inter and Playfair Display load from the app',
      await page.evaluate(async () => {
        await document.fonts.load('400 14px Inter');
        await document.fonts.load('italic 400 20px "Playfair Display"');
        return document.fonts.check('400 14px Inter') && [...document.fonts].filter(f => f.status === 'loaded').length >= 2;
      }),
    );
    // a HEIC picked from disk decodes with the cached libheif.wasm
    const heic = fs.readFileSync(APP + '/tests/fixtures/lossy.heic');
    await page.evaluate(async b64 => {
      const u = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      await window.__app.openFiles([new File([u], 'offline.heic', { type: 'image/heic' })]);
    }, heic.toString('base64'));
    check(
      'offline: a HEIC photo decodes',
      !!(await until(
        () =>
          page.evaluate(() => {
            const c = window.__app.S.cur;
            return !!(c && c.name === 'offline' && c.src);
          }),
        30000,
      )),
    );
    check(
      'offline: edits and exports still work',
      await page.evaluate(async () => {
        const a = window.__app;
        a.S.cur.P.exposure = 0.4;
        const o = await a.renderExport({ fmt: 'jpg', q: 90, size: { mode: 'long', long: 200 }, layout: 'edit' });
        return o.blob.size > 500;
      }),
    );
    const st = await page.evaluate(() => window.__vignetteRelay && window.__vignetteRelay.status().state);
    check('offline: the relay code stays quiet (off or waiting, no error)', st !== 'error', String(st));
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
console.log(bad ? bad + ' of ' + results.length + ' checks failed' : 'all ' + results.length + ' checks passed');
process.exit(bad ? 1 : 0);
