// The library lists the photos folder that serve.mjs shares, and picks up photos added to it or removed from it.
// Virtual copies of its photos open and come and go with the file. The server started with another folder leaves the first
// one's photos and edits alone, and never gives a photo of one for a photo of the other.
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

// a page of its own (its library starts empty) on a server that open() starts again with another folder
async function open(browser) {
  const EXPORTS = tmpDir('vignette-lib-exports-'),
    page = await (await browser.newContext()).newPage(),
    errs = [];
  let srv;
  page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 8).join(' < ')));
  await exposeHooks(page);
  return {
    page,
    errs,
    async serve(photos) {
      if (srv) await srv.stop();
      srv = await startServer({ port: PORT, photos, exports: EXPORTS });
    },
    async load() {
      await page.goto(ORIGIN + '/', { waitUntil: 'load' });
      await page.evaluate(() => window.__app.libReady());
      await page.evaluate(() => window.__app.linkServer());
      // every photo that can be reached has its thumbnail
      await until(() => page.evaluate(() => !window.__app.FOLD.pumping && !window.__app.FOLD.q.length));
      await sleep(800); // and is stored, 0.6 s later
    },
    async close() {
      await page.context().close();
      if (srv) await srv.stop();
    },
  };
}

async function copies(browser) {
  const PHOTOS = tmpDir('vignette-vc-'),
    o = await open(browser),
    { page, errs } = o;
  fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/one.png');
  fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/two.png');
  try {
    await o.serve(PHOTOS);
    await o.load();
    const names = () =>
      page.evaluate(() =>
        window.__app
          .lib()
          .map(i => i.name + (i.lib.missing ? '!' : ''))
          .sort()
          .join(),
      );
    // the library's own button, on the photo named
    const copy = n =>
      page.evaluate(n => {
        const A = window.__app;
        A.openLibrary();
        A.setLibSelecting(true);
        A.LV.sel.add(A.lib().find(i => i.name === n));
        A.renderLibFoot();
        document.querySelector('#lib-vc').click();
        A.setLibSelecting(false);
      }, n);
    const opens = n =>
      page.evaluate(async n => {
        const A = window.__app;
        await A.libOpen(A.lib().find(i => i.name === n));
        return A.S.cur.name === n && !!(A.S.cur.src || A.S.cur.bitmap) && A.S.cur.w === 1200;
      }, n);
    await copy('one');
    check('a virtual copy of a folder photo opens', await opens('one (copy)'));
    await o.load();
    check('and after a reload, listed once', (await names()) === 'one,one (copy),two' && (await opens('one (copy)')), await names());

    // a copy stored before the file was kept with it, and a copy of that one
    await copy('one (copy)');
    await page.evaluate(async () => {
      const A = window.__app;
      for (const i of A.lib().filter(i => i.lib.vcOf)) {
        i.lib.fsrc = i.lib.blob = null;
        await A.libSave(i, true);
      }
    });
    await o.load();
    check(
      'copies stored without their file are repaired',
      (await opens('one (copy)')) && (await opens('one (copy) (copy)')) && (await names()) === 'one,one (copy),one (copy) (copy),two',
      await names(),
    );

    // a sidecar next to the photo belongs to the original
    const side = await page.evaluate(async () => {
      const A = window.__app,
        wrote = [],
        blob = await (await fetch('thumb.png')).blob();
      const file = name => ({
        kind: 'file',
        name,
        getFile: async () => new File([blob], name, { type: 'image/png' }),
        createWritable: async () => ({ write: async t => wrote.push(JSON.parse(t).rating), close: async () => {} }),
      });
      const dir = {
        kind: 'directory',
        name: 'fake',
        values: async function* () {
          yield file('s.png');
        },
        // as in a real folder, there is no sidecar until one is made
        getFileHandle: async (n, o) => {
          if (n !== 's.png' && !(o && o.create)) throw new DOMException('no such file', 'NotFoundError');
          return file(n);
        },
        queryPermission: async () => 'granted',
      };
      await A.linkHandle(dir);
      const root = A.FOLD.roots.find(r => r.name === 'fake');
      root.sidecars = true;
      const img = A.lib().find(i => i.name === 's');
      A.openLibrary();
      A.setLibSelecting(true);
      A.LV.sel.add(img);
      A.renderLibFoot();
      document.querySelector('#lib-vc').click();
      const vc = A.lib().find(i => i.name === 's (copy)');
      img.lib.rating = 5;
      A.libSave(img, true);
      vc.lib.rating = 2;
      A.libSave(vc, true);
      await new Promise(r => setTimeout(r, 1800));
      await A.removeRoot(root);
      return { wrote, left: A.lib().filter(i => /^s/.test(i.name)).length };
    });
    check('a virtual copy does not write over the sidecar of its original', side.wrote.join() === '5' && side.left === 0, JSON.stringify(side));

    const away = tmpDir('vignette-vc-away-');
    for (const n of ['one.png', 'two.png']) fs.renameSync(PHOTOS + '/' + n, away + '/' + n);
    await page.evaluate(() => window.__app.linkServer());
    const gone = await names();
    for (const n of ['one.png', 'two.png']) fs.renameSync(away + '/' + n, PHOTOS + '/' + n);
    await page.evaluate(() => window.__app.linkServer());
    check(
      'a photo and its copies go missing and come back together',
      gone === 'one (copy) (copy)!,one (copy)!,one!,two!' && (await names()) === 'one,one (copy),one (copy) (copy),two',
      gone + ' then ' + (await names()),
    );
    fs.unlinkSync(PHOTOS + '/one.png');
    await page.evaluate(() => window.__app.linkServer());
    check('and leave together when the file is deleted', (await names()) === 'two', await names());
    check('copies: no page errors', !errs.length, errs.join(' | '));
  } finally {
    await o.close();
  }
}

async function twoFolders(browser) {
  // two folders of the same name, each with a trip/a.jpg of its own: 3000 pixels wide in A and 1279 in B
  const DA = tmpDir('vignette-a-') + '/photos',
    DB = tmpDir('vignette-b-') + '/photos',
    o = await open(browser),
    { page, errs } = o;
  for (const d of [DA, DB]) fs.mkdirSync(d + '/trip', { recursive: true });
  fs.copyFileSync(APP + '/samples/camera.jpg', DA + '/trip/a.jpg');
  for (const n of ['only-a', 'more-a']) fs.copyFileSync(APP + '/thumb.png', DA + '/' + n + '.png');
  fs.copyFileSync(APP + '/samples/waterfall.jpg', DB + '/trip/a.jpg');
  fs.copyFileSync(APP + '/thumb.png', DB + '/only-b.png');
  // the photos as listed; of the trip/a.jpg ones also the original's width and the exposure
  const lib = () =>
    page.evaluate(() =>
      window.__app
        .lib()
        .map(i => (i.name === 'a' ? 'a:' + i.origW + ':' + i.P.exposure : i.name) + (i.lib.missing ? '!' : ''))
        .sort()
        .join(),
    );
  // opens the 'a' that is edited, or the other; the width of what was opened, or null
  const openA = edited =>
    page.evaluate(async edited => {
      const A = window.__app,
        img = A.lib().find(i => i.name === 'a' && (i.P.exposure === 0.7) === edited);
      if (!img) return 'not listed';
      await A.libOpen(img);
      return A.S.cur === img ? img.origW + ':' + img.w : null;
    }, edited);
  const roots = () =>
    page.evaluate(() => {
      window.__app.openLibrary();
      return [...document.querySelectorAll('.ls-root')].map(r => r.querySelector('.root i').textContent + ' ' + r.querySelector('.ls-st').textContent);
    });
  const scan = () => page.evaluate(() => window.__app.linkServer());
  try {
    await o.serve(DA);
    await o.load();
    await page.evaluate(async () => {
      const A = window.__app,
        img = A.lib().find(i => i.name === 'a');
      img.P.exposure = 0.7;
      await A.libSave(img, true);
    });
    check('folder A is listed, with an edited photo', (await lib()) === 'a:3000:0.7,more-a,only-a', await lib());

    await o.serve(DB);
    const stale = await page.evaluate(async () => {
      const A = window.__app;
      return !!(await A.libOriginal(A.lib().find(i => i.name === 'a')));
    });
    check('a page still open does not take a photo of the same name from the new folder', !stale);
    await scan();
    await until(() => page.evaluate(() => !window.__app.FOLD.pumping && window.__app.lib().every(i => i.lib.thumb0)));
    const both = 'a:1279:0,a:3000:0.7,more-a,only-a,only-b';
    check('folder B is added, and nothing of folder A goes', (await lib()) === both, await lib());
    await o.load();
    check('nor after a reload', (await lib()) === both, await lib());
    const r = await roots();
    check(
      'the sidebar lists both, B first and A as offline',
      r.length === 2 && /^2 Shared by/.test(r[0]) && /^3 Offline: .*another folder/.test(r[1]),
      JSON.stringify(r),
    );
    const no = await openA(true),
      yes = await openA(false);
    check("A's photo does not open while B is shared, and B's own does", no === null && yes === '1279:1279', no + ', ' + yes);

    await o.serve(DA);
    await o.load();
    const again = await openA(true);
    check('with A shared again its photo opens, with its edit', (await lib()) === both && again === '3000:3000', (await lib()) + ' ' + again);

    // a serve.mjs still running from before its answers named the folder
    const plain = await page.context().newPage();
    let old;
    try {
      await plain.route('**/photos/**', async route => {
        const res = await route.fetch(),
          headers = res.headers();
        delete headers['x-photos-folder'];
        await route.fulfill({ response: res, headers });
      });
      await exposeHooks(plain);
      await plain.goto(ORIGIN + '/', { waitUntil: 'load' });
      old = await plain.evaluate(async () => {
        const A = window.__app;
        await A.libReady();
        await A.linkServer();
        const f = await A.libOriginal(A.lib().find(i => i.name === 'only-a'));
        return !!f && f.size > 0 && !(await fetch('photos/only-a.png', { cache: 'no-store' })).headers.has('x-photos-folder');
      });
    } finally {
      await plain.close();
    }
    check('photos still open from a server that does not name its folder', old);

    // unlinking the folder that is not shared leaves the other on
    const unlink = perm =>
      page.evaluate(async perm => {
        const A = window.__app;
        await A.removeRoot(A.FOLD.roots.find(r => r.mode === 'server' && r.perm === perm));
        await A.linkServer();
        return !!document.querySelector('#folder-server-show');
      }, perm);
    const inactive = await unlink('offline');
    const l1 = await lib();
    fs.copyFileSync(APP + '/thumb.png', DA + '/new-a.png');
    await scan();
    check(
      'unlinking B leaves A in place and scanned',
      !inactive && l1 === 'a:3000:0.7,more-a,only-a' && (await lib()) === 'a:3000:0.7,more-a,new-a,only-a',
      l1 + ' then ' + (await lib()),
    );
    fs.unlinkSync(DA + '/new-a.png');
    await scan();

    // a library from before paths were kept: the root has only its name
    const forget = () =>
      page.evaluate(async () => {
        const A = window.__app;
        for (const r of A.FOLD.roots) delete r.dir;
        await A.syncRoot(A.FOLD.roots[0], [], { unread: [''] }); // stores the root
        localStorage.clear();
      });
    await forget();
    await o.serve(DB);
    await o.load();
    const other = await lib();
    check('an older library: another folder of the same name does not take its photos', other === both, other);
    await o.serve(DA);
    fs.renameSync(DA + '/more-a.png', DA + '/moved-a.png');
    await o.load();
    const r2 = await roots(),
      own = await openA(true);
    check(
      'and its own folder does, keeping the photos not found there',
      own === '3000:3000' && (await lib()) === 'a:1279:0,a:3000:0.7,more-a,moved-a,only-a,only-b' && r2.length === 3 && r2.some(t => /^3 Shared by/.test(t)),
      own + ' ' + (await lib()) + ' ' + JSON.stringify(r2),
    );

    const shown = await unlink('granted'),
      l2 = await lib();
    await page.evaluate(() => document.querySelector('#folder-server-show')?.click());
    const back = await until(async () => (await lib()).includes('only-a') && (await lib()));
    check('unlinking the shared folder hides it until asked for', shown && l2 === 'a:1279:0,more-a,only-b' && !!back, l2 + ' then ' + back);
    check('two folders: no page errors', !errs.length, errs.join(' | '));
  } finally {
    await o.close();
  }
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
      await A.libSave(I, true); // its record is otherwise stored 0.6 s after the last edit, which the checks below may not wait for
      const key = I.P.layers[0] && I.P.layers[0].src;
      window.__gone = { id: I.dbid, key };
      return { key, rec: !!(await A.dbGet('photos', I.dbid)), blob: !!(await A.dbGet('blobs', key)), hist: !!(await A.dbGet('blobs', I.dbid + '.hist')) };
    });
    check('a folder photo has a stored record, layer and history', !!own.key && own.rec && own.blob && own.hist, JSON.stringify(own));
    // a layer whose photo is left while its picture is decoded, or while it is stored, lands on neither photo and leaves nothing behind
    const moved = await page.evaluate(async () => {
      const A = window.__app,
        I = A.S.cur,
        L = await import('/js/app/library.js'),
        { LIB } = await import('/js/core/state.js'),
        keys = async () => (await L.libTx('blobs', 'readonly', st => st.getAllKeys())).filter(k => String(k).startsWith('layer:')).join(),
        other = A.S.imgs.findIndex(i => i !== I),
        O = A.S.imgs[other],
        f = new File([await (await fetch('thumb.png')).blob()], 'late.png', { type: 'image/png' }),
        shape = () => [I, O].map(i => i.P.layers.length + '/' + i.hist.length).join(),
        out = [];
      for (const when of ['decode', 'store']) {
        const was = { keys: await keys(), shape: shape() };
        const real = LIB.db.transaction;
        if (when === 'store')
          LIB.db.transaction = function (name, mode, ...rest) {
            if (name === 'blobs' && mode === 'readwrite') {
              delete LIB.db.transaction;
              A.selectImage(other);
            }
            return real.call(LIB.db, name, mode, ...rest);
          };
        const adding = window.__vignetteAgent.addLayer(f);
        if (when === 'decode') A.selectImage(other);
        const got = await adding;
        delete LIB.db.transaction;
        out.push({
          when,
          left: A.S.cur === O,
          none: got === null,
          same: was.shape === shape(),
          clean: was.keys === (await keys()),
          idle: document.querySelector('#busy').hidden,
          said: /another photo was opened/.test(document.querySelector('#toast').textContent),
        });
        A.selectImage(A.S.imgs.indexOf(I));
      }
      return out;
    });
    check(
      'a layer added while another photo is opened is dropped cleanly, with a message',
      moved.every(m => m.left && m.none && m.same && m.clean && m.idle && m.said),
      JSON.stringify(moved),
    );
    // several added at once stop at the image layer limit; undone, their originals stay for redo, and once the redo steps
    // are cut the sweep deletes those and only those
    const swept = await page.evaluate(async () => {
      const A = window.__app,
        I = A.S.cur,
        B = await import('/js/app/layer-blobs.js'),
        L = await import('/js/app/library.js'),
        keys = async () => (await L.libTx('blobs', 'readonly', st => st.getAllKeys())).filter(k => String(k).startsWith('layer:')),
        f = new File([await (await fetch('thumb.png')).blob()], 'more.png', { type: 'image/png' }),
        n0 = I.P.layers.length,
        during = B.sweepLayerBlobs(true),
        got = await Promise.all(Array.from({ length: 7 }, () => window.__vignetteAgent.addLayer(f)));
      await during;
      const srcs = I.P.layers.map(l => l.src),
        full = { n0, n: srcs.length, added: got.filter(Boolean).length, stored: (await keys()).length, all: true };
      for (const k of srcs) full.all = full.all && !!(await A.dbGet('blobs', k));
      for (let i = 0; i < full.added; i++) A.undo();
      await A.histSave(I, true);
      const redo = { gone: await B.sweepLayerBlobs(true), stored: (await keys()).length };
      A.commit('Redo steps cut');
      await A.histSave(I, true);
      const daily = await B.sweepLayerBlobs(), // the last one was moments ago
        cut = { gone: await B.sweepLayerBlobs(true), stored: await keys() };
      return { full, redo, daily, cut, kept: srcs[0] };
    });
    check(
      'image layers added at once stop at six, each with its original stored',
      swept.full.n0 === 1 && swept.full.n === 6 && swept.full.added === 5 && swept.full.stored === 6 && swept.full.all,
      JSON.stringify(swept.full),
    );
    check('the sweep keeps originals that redo can bring back', swept.redo.gone === 0 && swept.redo.stored === 6, JSON.stringify(swept.redo));
    check(
      'and deletes them once nothing refers to them, at most once a day by itself',
      swept.daily === null && swept.cut.gone === 5 && swept.cut.stored.join() === swept.kept,
      JSON.stringify([swept.daily, swept.cut]),
    );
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
    await srv.stop();
    await copies(browser);
    await twoFolders(browser);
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
