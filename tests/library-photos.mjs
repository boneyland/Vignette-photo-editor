// The library lists the photos folder that serve.mjs shares, and picks up photos added to it or removed from it.
// usage: node tests/library-photos.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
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
  const PHOTOS = tmpDir('vignette-lib-'),
    EXPORTS = tmpDir('vignette-lib-exports-');
  fs.mkdirSync(PHOTOS + '/trip');
  fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/trip/field.png');
  let srv;
  let browser;
  try {
    srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext()).newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
    await exposeHooks(page);
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await page.evaluate(() => document.querySelector('#b-lib').click());
    const tiles = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.ltile')]
          .map(t => t.getAttribute('aria-label') + (t.classList.contains('miss') ? ' (missing)' : ''))
          .sort()
          .join(','),
      );
    let t = await until(async () => (await tiles()).includes('field') && (await tiles()));
    check('the photos folder is listed in the library', t === 'field', t);
    const side = await page.evaluate(() => document.querySelector('#lib-side') && document.querySelector('#lib-side').textContent);
    check(
      'the sidebar names the folder and says the server shares it',
      side && side.includes(path.basename(PHOTOS)) && side.includes('Shared by the local server'),
      (side || '').slice(0, 160),
    );
    const thumb = await until(() =>
      page.evaluate(() => {
        const i = document.querySelector('.ltile img');
        return !!(i && i.src && i.naturalWidth);
      }),
    );
    check('it gets a thumbnail', thumb);

    fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/new photo.png');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    t = await until(async () => (await tiles()).includes('new photo') && (await tiles()));
    check('a photo added to the folder appears when the tab comes back into view', t === 'field,new photo', t);

    // the photo about to vanish gets a history and an image layer of its own; they go with it
    await page.evaluate(() => [...document.querySelectorAll('.ltile')].find(t => t.getAttribute('aria-label') === 'field').click());
    await until(() => page.evaluate(() => window.__app.S.cur && window.__app.S.cur.name === 'field'));
    const own = await page.evaluate(async () => {
      const A = window.__app,
        I = A.S.cur,
        f = new File([await (await fetch('thumb.png')).blob()], 'mark.png', { type: 'image/png' });
      await window.__vignetteAgent.addLayer(f);
      await A.histSave(I, true);
      const key = I.P.layers[0] && I.P.layers[0].src;
      window.__gone = { id: I.dbid, key };
      return { key, blob: !!(await A.dbGet('blobs', key)), hist: !!(await A.dbGet('blobs', I.dbid + '.hist')) };
    });
    check('a folder photo has a stored layer and history', !!own.key && own.blob && own.hist, JSON.stringify(own));
    // a folder the server cannot read just now takes none of its photos out (as root it stays readable, and nothing changes),
    // while a photo removed elsewhere still leaves
    fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/brief.png');
    await page.evaluate(() => window.__app.linkServer());
    const three = await page.evaluate(() => window.__app.lib().length);
    fs.unlinkSync(PHOTOS + '/brief.png');
    let kept;
    fs.chmodSync(PHOTOS + '/trip', 0);
    try {
      await page.evaluate(() => window.__app.linkServer());
      kept = await page.evaluate(async () => {
        const A = window.__app;
        return {
          names: A.lib()
            .map(i => i.name)
            .sort()
            .join(','),
          rec: !!(await A.dbGet('photos', window.__gone.id)),
          blob: !!(await A.dbGet('blobs', window.__gone.key)),
        };
      });
    } finally {
      fs.chmodSync(PHOTOS + '/trip', 0o755); // or the clean-up below could not remove it
    }
    check(
      'an unreadable folder keeps its photos and their edits, and a photo removed elsewhere still leaves',
      three === 3 && kept.names === 'field,new photo' && kept.rec && kept.blob,
      JSON.stringify({ three, ...kept }),
    );
    await page.evaluate(() => window.__app.linkServer());

    // an empty folder may be a drive that is not mounted: everything is kept, marked missing, until it is back
    const state = () =>
      page.evaluate(async () => {
        const A = window.__app,
          { id, key } = window.__gone;
        await A.linkServer();
        return {
          missing: A.lib().map(i => !!i.lib.missing),
          kept: !!((await A.dbGet('photos', id)) && (await A.dbGet('blobs', key)) && (await A.dbGet('blobs', id + '.hist'))),
          layers: A.lib().find(i => i.dbid === id)?.P.layers.length,
        };
      });
    const away = fs.mkdtempSync(PHOTOS + '-away-'),
      names = fs.readdirSync(PHOTOS);
    let empty;
    try {
      for (const n of names) fs.renameSync(PHOTOS + '/' + n, away + '/' + n);
      empty = await state();
    } finally {
      for (const n of fs.readdirSync(away)) fs.renameSync(away + '/' + n, PHOTOS + '/' + n);
      fs.rmdirSync(away);
    }
    const back = await state();
    check(
      'an empty photos folder keeps its photos as missing, and they come back with their edits',
      empty.missing.join() === 'true,true' && empty.kept && back.missing.join() === 'false,false' && back.kept && back.layers === 1,
      JSON.stringify({ empty, back }),
    );
    await page.evaluate(() => window.__app.openLibrary());

    fs.unlinkSync(PHOTOS + '/trip/field.png');
    await page.evaluate(() => document.querySelector('[id^="folder-rescan-"]').click());
    t =
      (await until(async () => {
        const v = await tiles();
        return v === 'new photo' && v;
      })) || (await tiles());
    check('Rescan takes a removed photo out of the library', t === 'new photo', t);
    const left = await until(() =>
      page.evaluate(async () => {
        const A = window.__app,
          { id, key } = window.__gone;
        if ((await A.dbGet('blobs', key)) || (await A.dbGet('blobs', id + '.hist'))) return null;
        return { cur: !!A.S.cur && A.S.cur.dbid !== id && !!(A.S.cur.src || A.S.cur.bitmap) };
      }),
    );
    check('its history and layer go too, and another photo is shown', !!left && left.cur, JSON.stringify(left));

    await page.reload({ waitUntil: 'load' });
    await page.evaluate(() => document.querySelector('#b-lib').click());
    await until(async () => (await tiles()).length > 0);
    await sleep(1500);
    t = await tiles(); // a slow machine (CI) may take more than 1.5 s to list the folder again
    check('a reload does not add the folder twice', t === 'new photo', t);

    await page.evaluate(() => [...document.querySelectorAll('.ltile')].find(t => t.getAttribute('aria-label') === 'new photo').click());
    const cur =
      (await until(() =>
        page.evaluate(() => {
          const c = window.__vignetteAgent.current();
          return c && c.name === 'new photo' && c.name;
        }),
      )) ||
      (await page.evaluate(() => {
        const c = window.__vignetteAgent.current();
        return c && c.name;
      }));
    check('a photo from the folder opens in the editor', cur === 'new photo', String(cur));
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
