// The library lists the photos folder that serve.mjs shares, and picks up photos added to it or removed from it.
// usage: node tests/library-photos.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const APP = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PORT = +process.env.PORT || 8080, ORIGIN = `http://localhost:${PORT}`, HEADED = !!process.env.HEADED;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const which = process.argv.slice(2).filter(a => /^(chromium|firefox)$/.test(a));
const results = []; let current = '';
const check = (name, ok, info) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (info ? '  ' + info : '')); };
const launch = name => name === 'chromium'
  ? chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] })
  : firefox.launch({ headless: !HEADED, firefoxUserPrefs: { 'webgl.force-enabled': true }, ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}) });
async function until(fn, ms = 15000) { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await fn(); if (v) return v; await sleep(250); } return v; }

async function run(name) {
  current = name;
  const PHOTOS = fs.mkdtempSync(path.join(os.tmpdir(), 'vignette-lib-')), EXPORTS = PHOTOS + '-exports';
  fs.mkdirSync(PHOTOS + '/trip'); fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/trip/field.png');
  const srv = spawn('node', [APP + '/serve.mjs', '--port', String(PORT), '--photos', PHOTOS, '--exports', EXPORTS], { stdio: 'ignore' });
  await sleep(800);
  const browser = await launch(name);
  try {
    const page = await (await browser.newContext()).newPage(); const errs = []; page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    await exposeHooks(page);
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await page.evaluate(() => document.querySelector('#b-lib').click());
    const tiles = () => page.evaluate(() => [...document.querySelectorAll('.ltile')].map(t => t.getAttribute('aria-label') + (t.classList.contains('miss') ? ' (missing)' : '')).sort().join(','));
    let t = await until(async () => (await tiles()).includes('field') && (await tiles()));
    check('the photos folder is listed in the library', t === 'field', t);
    const side = await page.evaluate(() => document.querySelector('#lib-side') && document.querySelector('#lib-side').textContent);
    check('the sidebar names the folder and says the server shares it', side && side.includes(path.basename(PHOTOS)) && side.includes('Shared by the local server'), (side || '').slice(0, 160));
    const thumb = await until(() => page.evaluate(() => { const i = document.querySelector('.ltile img'); return !!(i && i.src && i.naturalWidth); }));
    check('it gets a thumbnail', thumb);

    fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/new photo.png');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    t = await until(async () => (await tiles()).includes('new photo') && (await tiles()));
    check('a photo added to the folder appears when the tab comes back into view', t === 'field,new photo', t);

    fs.unlinkSync(PHOTOS + '/trip/field.png');
    await page.evaluate(() => document.querySelector('[id^="folder-rescan-"]').click());
    t = await until(async () => { const v = await tiles(); return v === 'new photo' && v; }) || await tiles();
    check('Rescan takes a removed photo out of the library', t === 'new photo', t);

    await page.reload({ waitUntil: 'load' }); await page.evaluate(() => document.querySelector('#b-lib').click());
    await until(async () => (await tiles()).length > 0); await sleep(1500); t = await tiles();   // a slow machine (CI) may take more than 1.5 s to list the folder again
    check('a reload does not add the folder twice', t === 'new photo', t);

    await page.evaluate(() => [...document.querySelectorAll('.ltile')].find(t => t.getAttribute('aria-label') === 'new photo').click());
    const cur = await until(() => page.evaluate(() => { const c = window.__vignetteAgent.current(); return c && c.name === 'new photo' && c.name; })) || await page.evaluate(() => { const c = window.__vignetteAgent.current(); return c && c.name; });
    check('a photo from the folder opens in the editor', cur === 'new photo', String(cur));
    check('no page errors', !errs.length, errs.join(' | '));
  } finally { await browser.close(); srv.kill(); fs.rmSync(PHOTOS, { recursive: true, force: true }); fs.rmSync(EXPORTS, { recursive: true, force: true }); }
}
for (const b of which.length ? which : ['chromium', 'firefox']) { try { await run(b); } catch (e) { check('suite ran', false, String(e && e.stack || e)); } }
const bad = results.filter(r => !r).length; console.log(bad ? bad + ' of ' + results.length + ' checks failed' : 'All ' + results.length + ' checks passed'); process.exit(bad ? 1 : 0);
