// Sidecar files next to the photos of a linked folder: never over an open or edited photo, the newer edits win whichever computer
// made them, they are read before a reload can lose them, a paused or failing folder says so, and an unreadable one is left alone.
// The folders are real ones in the page's own file system (OPFS): real files, dates and writes, and handles that survive a reload.
// Only the permission calls are stubbed, as that file system has none to ask for. "Another computer" is the test writing the file.
// usage: node tests/library-sidecars.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
import { startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const PORT = +process.env.PORT || 8080,
  ORIGIN = `http://localhost:${PORT}`,
  HEADED = !!process.env.HEADED;
const HOUR = 36e5;
const which = process.argv.slice(2).filter(a => /^(chromium|firefox)$/.test(a));
const results = [];
let current = '';
const check = (name, ok, info) => {
  results.push(!!ok);
  console.log(
    (ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (info === undefined ? '' : '  ' + (typeof info === 'string' ? info : JSON.stringify(info))),
  );
};
const launch = name =>
  name === 'chromium'
    ? chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] })
    : firefox.launch({
        headless: !HEADED,
        firefoxUserPrefs: { 'webgl.force-enabled': true },
        ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}),
      });

// runs in the page before its own scripts: the stubs, and window.T with what the checks share
function inPage() {
  if (!/^https?:/.test(location.href)) return;
  const EXT = '.vignette.json',
    isSide = n => n.endsWith('.json'),
    log = { reads: [], writes: [], toasts: [], asked: 0 },
    sleep = ms => new Promise(r => setTimeout(r, ms));
  // permissions: what localStorage says, so that a reload can find another answer than the page before it
  const H = window.FileSystemHandle && FileSystemHandle.prototype;
  if (!H) return;
  H.queryPermission = async ({ mode }) => localStorage.getItem('t.' + mode) || 'granted';
  H.requestPermission = async ({ mode }) => {
    log.asked++;
    const a = localStorage.getItem('t.answer') || 'granted';
    if (a === 'granted') localStorage.setItem('t.' + mode, a);
    return a;
  };
  // sidecar reads and writes are counted; T.holdPhotos and T.holdSide make reading a photo or a sidecar wait, T.failWrites fails the writes
  const F = FileSystemFileHandle.prototype,
    getFile = F.getFile,
    createWritable = F.createWritable,
    text = Blob.prototype.text;
  F.getFile = async function () {
    if (T.holdPhotos && !isSide(this.name)) await T.holdPhotos;
    const f = await getFile.call(this);
    if (T.holdSide && isSide(this.name)) await T.holdSide;
    return f;
  };
  F.createWritable = async function (...a) {
    if (isSide(this.name) && !T.other) {
      if (T.failWrites) throw new DOMException('the disk is full', 'QuotaExceededError');
      log.writes.push(this.name);
    }
    return createWritable.apply(this, a);
  };
  Blob.prototype.text = function () {
    if (this instanceof File && isSide(this.name)) log.reads.push(this.name);
    return text.call(this);
  };
  const dirOf = async name => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  const T = (window.T = {
    log,
    sleep,
    async put(dir, name, data) {
      T.other = true;
      try {
        const w = await (await (await dirOf(dir)).getFileHandle(name, { create: true })).createWritable();
        await w.write(data);
        await w.close();
      } finally {
        T.other = false;
      }
    },
    // a sidecar as another computer writes it: `ago` ms before now
    side: (dir, name, ago, o) =>
      T.put(
        dir,
        name + '.png' + EXT,
        JSON.stringify({ app: 'Vignette', v: 1, rating: 0, flag: 0, label: '', saved: new Date(Date.now() - ago).toISOString(), ...o }),
      ),
    async read(dir, name) {
      try {
        const f = await getFile.call(await (await dirOf(dir)).getFileHandle(name + '.png' + EXT));
        return JSON.parse(await text.call(f));
      } catch (e) {
        return null;
      }
    },
    async photos(dir, names) {
      const c = document.createElement('canvas');
      c.width = 96;
      c.height = 64;
      const x = c.getContext('2d');
      for (const n of names) {
        x.fillStyle = 'hsl(' + n.charCodeAt(0) * 40 + ' 30% 35%)';
        x.fillRect(0, 0, 96, 64);
        await T.put(dir, n + '.png', await new Promise(r => c.toBlob(r)));
      }
    },
    root: dir => window.__app.FOLD.roots.find(r => r.name === dir),
    img: (dir, name) => window.__app.lib().find(i => i.name === name && i.lib.fsrc && i.lib.fsrc.root === T.root(dir).id && !i.lib.vcOf),
    async until(fn, ms = 10000) {
      const t = performance.now();
      while (performance.now() - t < ms) {
        const v = await fn();
        if (v) return v;
        await sleep(50);
      }
      return null;
    },
    // every thumbnail made, every record stored and every sidecar that is due written
    async settle() {
      const A = window.__app;
      await T.until(() => !A.FOLD.pumping && !A.FOLD.q.length);
      await T.until(() => !A.LIB.jobs.length && !A.LIB.pumping);
      await T.until(() => !A.LIB.saveT.size);
      await sleep(1700);
      await A.FOLD.sideRun;
      await T.until(() => !A.LIB.saveT.size);
      await sleep(150);
    },
    async link(dir, sidecars) {
      const A = window.__app;
      await A.linkHandle(await dirOf(dir));
      if (sidecars) {
        T.root(dir).sidecars = true;
        await A.rescanRoot(T.root(dir)); // which stores the folder with them on
      }
    },
    scan: dir => window.__app.rescanRoot(T.root(dir)),
    // an edit, as a slider makes it on the open photo
    async edit(img, exposure) {
      const A = window.__app;
      if (A.S.cur !== img) await A.libOpen(img);
      A.set('exposure', exposure);
    },
    rate: (img, n) => window.__app.libSetMeta([img], m => (m.rating = n)),
    // open another photo, and let go of this one
    async close(img, other) {
      await window.__app.libOpen(other);
      window.__app.libUnload(img);
      await sleep(400);
    },
    look: img => ({
      exp: img.P.exposure,
      rating: img.lib.rating,
      flag: img.lib.flag,
      label: img.lib.label,
      steps: img.hist.map(h => h.label),
    }),
  });
  addEventListener('DOMContentLoaded', () => {
    const t = document.querySelector('#toast');
    if (t) new MutationObserver(() => log.toasts.push(t.textContent)).observe(t, { childList: true });
  });
}

async function run(name) {
  current = name;
  const EMPTY = tmpDir('vignette-side-'),
    EXPORTS = tmpDir('vignette-side-exports-'),
    errs = [];
  let browser, srv;
  try {
    srv = await startServer({ port: PORT, photos: EMPTY, exports: EXPORTS });
    browser = await launch(name);
    const page = await (await browser.newContext()).newPage();
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 6).join(' < ')));
    await page.addInitScript(inPage);
    await exposeHooks(page);
    const load = async () => {
      await page.goto(ORIGIN + '/', { waitUntil: 'load' });
      await page.evaluate(() => window.__app.libReady());
    };
    await load();
    // a folder can be made, written to, and its handle stored
    const unable = await page.evaluate(async () => {
      try {
        await window.T.photos('probe', ['a']);
        const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('probe');
        await new Promise((res, rej) => {
          const tx = window.__app.LIB.db.transaction('blobs', 'readwrite'),
            st = tx.objectStore('blobs');
          st.put(d, 'probe');
          st.delete('probe');
          tx.oncomplete = () => res(true);
          tx.onerror = tx.onabort = () => rej(tx.error);
        });
        return '';
      } catch (e) {
        return String(e);
      }
    });
    if (unable) {
      console.log('SKIP [' + name + '] every sidecar check: this browser gives the page no folder to write to and keep  ' + unable);
      return;
    }
    const part = async (title, fn) => {
      try {
        await fn();
      } catch (e) {
        check(title + ': ran', false, String((e && e.stack) || e));
      }
    };
    await part('open photo', () => openPhoto(page));
    await part('newer', () => newer(page));
    await part('writes', () => writes(page));
    await part('masks', () => masks(page, load));
    await part('legacy', () => legacy(page, load));
    await part('reload', () => reload(page, load));
    await part('paused', () => paused(page, load));
    await part('failing', () => failing(page));
    await part('unreadable', () => unreadable(page));
    check('no page errors', !errs.length, errs.join(' | '));
  } finally {
    if (browser) await browser.close();
    if (srv) await srv.stop();
    fs.rmSync(EMPTY, { recursive: true, force: true });
    fs.rmSync(EXPORTS, { recursive: true, force: true });
  }
}

// opened or edited while the sidecar is being read, or before
async function openPhoto(page) {
  const r = await page.evaluate(async HOUR => {
    const T = window.T,
      A = window.__app,
      out = {};
    await T.photos('open', ['a', 'b', 'c', 'd']);
    for (const n of ['a', 'b', 'c']) await T.side('open', n, HOUR, { recipe: { exposure: 2 }, rating: 1 });
    // the read waits; meanwhile a is opened and edited, b is rated, c is left alone
    let go;
    T.holdSide = new Promise(r => (go = r));
    const link = T.link('open');
    await T.until(() => T.root('open') && T.img('open', 'd'));
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(n => T.img('open', n));
    await T.edit(a, 0.7);
    T.rate(b, 4);
    T.holdSide = null;
    go();
    await link;
    await T.settle();
    out.a = T.look(a);
    out.live = A.P.exposure;
    out.b = T.look(b);
    out.c = T.look(c);
    // newer edits from elsewhere, for the photo that is open
    await T.side('open', 'a', -HOUR, { recipe: { exposure: -1 }, rating: 2 });
    await T.scan('open');
    out.held = { ...T.look(a), live: A.P.exposure };
    await T.close(a, d);
    out.closed = T.look(a);
    await A.libOpen(a);
    A.undo();
    out.undone = A.P.exposure;
    await T.settle();
    return out;
  }, HOUR);
  check('a photo opened and edited while its sidecar is read keeps the edit', r.a.exp === 0.7 && r.live === 0.7 && r.a.rating === 0, r.a);
  check('one rated meanwhile keeps the rating', r.b.rating === 4 && r.b.exp === 0, r.b);
  check('one left alone takes the sidecar', r.c.exp === 2 && r.c.rating === 1, r.c);
  check('a newer sidecar does not touch the open photo', r.held.exp === 0.7 && r.held.live === 0.7 && r.held.rating === 0, r.held);
  check('and is taken once it is closed', r.closed.exp === -1 && r.closed.rating === 2, r.closed);
  check('as a step that Undo takes back', r.undone === 0.7, String(r.undone));
}

async function newer(page) {
  const r = await page.evaluate(async HOUR => {
    const T = window.T,
      A = window.__app,
      out = {};
    await T.photos('newer', ['a', 'b', 'c', 'z']);
    await T.link('newer');
    await T.settle();
    const [a, b, c, z] = ['a', 'b', 'c', 'z'].map(n => T.img('newer', n));
    await T.edit(a, 0.3);
    await T.edit(b, 0.4);
    await T.close(a, z);
    await T.close(b, z);
    const mine = b.lib.changed;
    await T.side('newer', 'a', 0, { recipe: { exposure: 1.5 }, rating: 3, flag: 1, label: 'red' });
    await T.side('newer', 'b', HOUR, { recipe: { exposure: 1.5 }, rating: 3 });
    await T.side('newer', 'c', 0, { recipe: { exposure: 0.6 }, saved: 'yesterday' });
    await T.scan('newer');
    await T.settle();
    out.a = T.look(a);
    out.b = T.look(b);
    out.c = T.look(c);
    // the same files again
    T.log.reads.length = 0;
    await T.scan('newer');
    out.reads = T.log.reads.length;
    // no change by the person: a plain save, the photo opened and closed, its thumbnail redrawn
    A.libSave(b, true);
    await A.libOpen(b);
    await T.close(b, z);
    const thumb = b.lib.thumb;
    b.lib.stale = true;
    A.openLibrary();
    await T.settle();
    A.closeLibrary();
    out.same = { redrawn: b.lib.thumb !== thumb, same: mine > 0 && b.lib.changed === mine };
    // a time years ahead is a wrong clock, not a newer edit
    await T.side('newer', 'b', 0, { recipe: { exposure: 3 }, saved: '2099-01-01T00:00:00.000Z' });
    await T.sleep(20);
    await T.edit(b, 0.5);
    await T.close(b, z);
    await T.scan('newer');
    out.future = T.look(b);
    // an edit on top of a sidecar from a clock that is ahead is still the later of the two
    await T.side('newer', 'c', -HOUR, { recipe: { exposure: 0.9 } });
    await T.scan('newer');
    T.rate(c, 5);
    out.ahead = c.P.exposure === 0.9 && c.lib.changed > c.lib.side.t;
    return out;
  }, HOUR);
  check('a newer sidecar is taken for a photo already in the library', r.a.exp === 1.5 && r.a.rating === 3 && r.a.flag === 1 && r.a.label === 'red', r.a);
  check('as a step in its history', r.a.steps.at(-1) === 'From sidecar' && r.a.steps.length > 1);
  check('an older one is not', r.b.exp === 0.4 && r.b.rating === 0, r.b);
  check('one with no usable time goes by the date of its file', r.c.exp === 0.6, r.c);
  check('a file that has not changed is not read again', r.reads === 0, String(r.reads));
  check('a redraw, a plain save, a rescan or opening it is not a change', r.same.redrawn && r.same.same, r.same);
  check('a time years ahead does not beat a later edit', r.future.exp === 0.5, r.future);
  check('an edit on top of a sidecar from a fast clock counts as later', r.ahead);
}

async function writes(page) {
  const r = await page.evaluate(async HOUR => {
    const T = window.T,
      A = window.__app,
      out = {};
    await T.photos('write', ['a', 'b', 'c', 'z']);
    T.log.writes.length = 0;
    await T.link('write', true);
    await T.settle();
    out.none = T.log.writes.length;
    const [a, b, c, z] = ['a', 'b', 'c', 'z'].map(n => T.img('write', n));
    T.rate(a, 2);
    const at = a.lib.changed;
    await T.settle();
    const f = await T.read('write', 'a');
    out.wrote = { rating: f && f.rating, when: !!f && Date.parse(f.saved) === at, n: T.log.writes.length };
    // saved and scanned: not written again, and read back by its own writer without a step
    A.libSave(a, true);
    await T.scan('write');
    a.lib.side = null; // as if the page closed before the write was noted
    await T.scan('write');
    await T.settle();
    out.again = { n: T.log.writes.length, steps: a.hist.length, same: a.lib.changed === at };
    // another computer's newer edits, not scanned yet, against a star given here
    await T.side('write', 'a', -HOUR, { recipe: { exposure: 1 }, rating: 4 });
    T.rate(a, 1);
    await T.settle();
    out.theirs = { file: await T.read('write', 'a'), here: T.look(a) };
    // the same for the open photo
    await T.edit(b, 0.2);
    await T.settle();
    await T.side('write', 'b', -HOUR, { recipe: { exposure: 1 }, rating: 4 });
    A.set('exposure', 0.25);
    await T.settle();
    out.open = { file: (await T.read('write', 'b')).recipe.exposure, here: T.look(b), live: A.P.exposure };
    await T.close(b, z);
    out.after = T.look(b);
    // an older file from elsewhere is written over by a change made here
    await T.side('write', 'c', HOUR, { recipe: { exposure: 1 }, rating: 4 });
    T.rate(c, 3);
    await T.settle();
    out.older = (await T.read('write', 'c')).rating;
    return out;
  }, HOUR);
  check('photos nobody changed get no sidecar', r.none === 0, String(r.none));
  check('a change is written, with the time it was made', r.wrote.rating === 2 && r.wrote.when && r.wrote.n === 1, r.wrote);
  check('and not again on a save or a scan, nor taken as news by the computer that wrote it', r.again.n === 1 && r.again.steps === 1 && r.again.same, r.again);
  check('a newer sidecar from another computer is not written over', r.theirs.file.rating === 4 && r.theirs.file.recipe.exposure === 1);
  check('but taken', r.theirs.here.rating === 4 && r.theirs.here.exp === 1, r.theirs.here);
  check('for the open photo neither is touched', r.open.file === 1 && r.open.here.exp === 0.25 && r.open.live === 0.25, r.open);
  check('until it is closed', r.after.exp === 1 && r.after.rating === 4, r.after);
  check('an older one is written over by a later change', r.older === 3, String(r.older));
}

// what a sidecar cannot carry
async function masks(page, load) {
  const r = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app,
      out = {};
    const { drawableP } = await import('/js/app/mask-px.js');
    await T.photos('masks', ['a', 'z']);
    await T.link('masks');
    await T.settle();
    const a = T.img('masks', 'a'),
      z = T.img('masks', 'z');
    await A.libOpen(a);
    A.addMask('brush');
    const m = A.P.masks[0];
    m.raster = new Uint8Array(m.raster.length).fill(200);
    m.adj.exposure = 1;
    A.commit('Painted');
    await T.close(a, z);
    await T.settle();
    // a star from elsewhere, with the recipe as this photo's own sidecar would have it: without the brush mask
    await T.side('masks', 'a', 0, { recipe: {}, rating: 3 });
    await T.scan('masks');
    out.star = { rating: a.lib.rating, masks: a.P.masks.length, px: a.P.masks[0] && (await drawableP(a.P)).masks[0].raster[5] }; // closed: its pixels are deflated
    await T.side('masks', 'a', 0, { recipe: { exposure: 1 }, rating: 3 });
    await T.scan('masks');
    out.took = { exp: a.P.exposure, masks: a.P.masks.length };
    await T.settle();
    return out;
  });
  check('a sidecar with only a new star leaves the brush mask', r.star.rating === 3 && r.star.masks === 1 && r.star.px === 200, r.star);
  check('one with other edits is taken', r.took.exp === 1 && r.took.masks === 0, r.took);
  await load();
  const back = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app;
    await A.libOpen(T.img('masks', 'a'));
    const kept = typeof CompressionStream === 'function';
    A.undo();
    const m = A.P.masks[0];
    return { kept, masks: A.P.masks.length, px: m && m.raster && m.raster[5] };
  });
  check('and after a reload Undo brings the brush mask back, pixels included', !back.kept || (back.masks === 1 && back.px === 200), back);
}

// records from before the times were kept
async function legacy(page, load) {
  await page.evaluate(async HOUR => {
    const T = window.T;
    await T.photos('legacy', ['a', 'b', 'c', 'z']);
    await T.link('legacy', true);
    await T.settle();
    const [a, b, c, z] = ['a', 'b', 'c', 'z'].map(n => T.img('legacy', n));
    await T.edit(a, 0.8);
    await T.edit(c, 0.9);
    await T.close(a, z);
    await T.close(c, z);
    await T.settle();
    await new Promise(res => {
      const tx = window.__app.LIB.db.transaction('photos', 'readwrite'),
        st = tx.objectStore('photos');
      for (const i of [a, b, c])
        st.get(i.dbid).onsuccess = e => {
          const r = e.target.result;
          for (const k of ['changed', 'side', 'legacy']) delete r[k];
          st.put(r);
        };
      tx.oncomplete = () => res(true);
    });
    await T.side('legacy', 'a', HOUR, { recipe: { exposure: -2 }, rating: 1 });
    await T.side('legacy', 'b', HOUR, { recipe: { exposure: -2 }, rating: 1 });
  }, HOUR);
  await load();
  const r = await page.evaluate(async () => {
    const T = window.T,
      out = {};
    await T.scan('legacy');
    await T.settle();
    const [a, b, c] = ['a', 'b', 'c'].map(n => T.img('legacy', n));
    out.a = T.look(a);
    out.file = (await T.read('legacy', 'a')).recipe.exposure;
    out.b = T.look(b);
    out.c = c.P.exposure === 0.9 && !c.lib.legacy;
    T.rate(a, 5);
    await T.settle();
    out.later = await T.read('legacy', 'a');
    return out;
  });
  check('an old record’s edits are not replaced by a sidecar of unknown age', r.a.exp === 0.8 && r.a.rating === 0, r.a);
  check('nor is that sidecar written over', r.file === -2, String(r.file));
  check('an old record without edits takes it', r.b.exp === -2 && r.b.rating === 1, r.b);
  check('one whose sidecar says the same is settled', r.c);
  check('the next change here is written', r.later.rating === 5 && r.later.recipe.exposure === 0.8);
}

// found, but the page is reloaded before the thumbnail is made
async function reload(page, load) {
  await page.evaluate(async HOUR => {
    const T = window.T,
      A = window.__app;
    await T.photos('early', ['a', 'b']);
    await T.side('early', 'a', HOUR, { recipe: { exposure: 1.2 }, rating: 4 });
    T.holdPhotos = new Promise(() => {}); // no thumbnail is ever made
    await T.link('early');
    A.libSave(T.img('early', 'a'), true); // it has a record, as after a virtual copy
    await T.sleep(1200);
  }, HOUR);
  await load();
  const r = await page.evaluate(async () => {
    const T = window.T,
      a = await T.until(() => T.root('early') && T.img('early', 'a'));
    await T.until(() => a.lib.thumb0);
    await T.settle();
    window.__app.openLibrary();
    await T.settle();
    window.__app.closeLibrary();
    const lum = async b => {
      if (!b) return 0;
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      const x = c.getContext('2d');
      x.drawImage(await createImageBitmap(b), 0, 0, 1, 1);
      return x.getImageData(0, 0, 1, 1).data[0];
    };
    return { ...T.look(a), before: await lum(a.lib.thumb0), after: await lum(a.lib.thumb) };
  });
  check('a sidecar found before the thumbnails survives a reload', r.exp === 1.2 && r.rating === 4, r);
  check('and the tile shows its edits', r.after > r.before + 10, r.before + ' then ' + r.after);
}

// the permission is gone after a reload
async function paused(page, load) {
  const button = () =>
    page.evaluate(() => {
      window.__app.openLibrary();
      window.__app.syncFolders();
      const id = window.T.root('paused').id,
        box = document.querySelector('.ls-root[data-root="' + id + '"]');
      return {
        text: document.querySelector('#folder-side-' + id).textContent,
        off: !!document.querySelector('#folder-side-off-' + id),
        note: [...box.querySelectorAll('.ls-note')].map(n => n.textContent).join(' '),
      };
    });
  const press = id =>
    page.evaluate(async id => {
      const T = window.T,
        b = document.querySelector('#' + id + '-' + T.root('paused').id);
      if (b) b.click();
      await T.settle();
    }, id);
  const set = (k, v) => page.evaluate(([k, v]) => localStorage.setItem('t.' + k, v), [k, v]);
  const rate = (name, n) =>
    page.evaluate(
      async ([name, n]) => {
        window.T.rate(window.T.img('paused', name), n);
        await window.T.settle();
      },
      [name, n],
    );
  const files = () =>
    page.evaluate(async () => [((await window.T.read('paused', 'a')) || {}).rating, ((await window.T.read('paused', 'b')) || {}).rating].join());
  await page.evaluate(async () => {
    const T = window.T;
    await T.photos('paused', ['a', 'b', 'c']);
    await T.link('paused', true);
    await T.settle();
  });
  const on = await button();
  await set('readwrite', 'prompt');
  await rate('a', 3); // changed before the reload
  const seen = await button();
  await load();
  const boot = await button(),
    asked = await page.evaluate(() => window.T.log.asked);
  await rate('b', 2); // and after it
  const before = await files();
  await set('answer', 'denied');
  await press('folder-side');
  const denied = await button();
  await set('answer', 'granted');
  await press('folder-side');
  const after = await files(),
    again = await button();
  check('sidecars on', on.text === 'Sidecars on' && !on.off, on.text);
  check('a write that finds no permission says they are paused', seen.text === 'Sidecars paused', seen.text);
  check('and so does the next start, without asking', boot.text === 'Sidecars paused' && /paused/.test(boot.note) && boot.off && asked === 0, {
    ...boot,
    asked,
  });
  check('refused: still paused', denied.text === 'Sidecars paused', denied.text);
  check('one click writes what changed, before the reload too', before === ',' && after === '3,2', before + ' then ' + after);
  check('and they are on again', again.text === 'Sidecars on' && !/paused/.test(again.note), again);
  await set('readwrite', 'prompt');
  await load();
  await button();
  await press('folder-side-off');
  const off = await button(),
    isOff = await page.evaluate(() => !window.T.root('paused').sidecars);
  check('paused ones can be turned off', off.text === 'Sidecars' && !off.off && isOff, off);
  await page.evaluate(() => {
    localStorage.removeItem('t.readwrite');
    window.__app.closeLibrary();
  });
}

// writes that fail
async function failing(page) {
  const r = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app,
      out = {};
    await T.photos('failing', ['a', 'b', 'c']);
    await T.link('failing', true);
    await T.settle();
    A.openLibrary();
    const id = T.root('failing').id,
      text = () => document.querySelector('#folder-side-' + id).textContent,
      note = () => [...document.querySelectorAll('.ls-root[data-root="' + id + '"] .ls-note')].map(n => n.textContent).join(' ');
    T.failWrites = true;
    T.log.toasts.length = 0;
    for (const n of ['a', 'b', 'c']) T.rate(T.img('failing', n), 3);
    await T.settle();
    out.said = T.log.toasts.filter(t => /could not be written/.test(t)).length;
    out.text = text();
    out.note = note();
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('failing');
    out.files = [];
    for await (const k of d.keys()) out.files.push(k);
    T.failWrites = false;
    document.querySelector('#folder-side-' + id).click();
    await T.settle();
    out.wrote = [];
    for (const n of ['a', 'b', 'c']) out.wrote.push(((await T.read('failing', n)) || {}).rating);
    out.after = text();
    out.left = note();
    A.closeLibrary();
    return out;
  });
  check('failed writes are said once, not per photo', r.said === 1, String(r.said));
  check('and shown on the folder', r.text === 'Retry sidecars' && /disk is full/.test(r.note), r.text + ': ' + r.note);
  check('no empty files are left', r.files.length === 3, r.files.join());
  check('a click writes them all and clears it', r.wrote.join() === '3,3,3' && r.after === 'Sidecars on' && !r.left, r);
}

// damaged, oversized, or with odd values
async function unreadable(page) {
  const r = await page.evaluate(async HOUR => {
    const T = window.T,
      out = {},
      EXT = '.png.vignette.json';
    await T.photos('bad', ['a', 'b', 'c', 'd', 'e']);
    await T.link('bad', true);
    await T.settle();
    const img = n => T.img('bad', n);
    T.rate(img('a'), 2); // written, then damaged by something else
    await T.settle();
    await T.put('bad', 'a' + EXT, '{"app": "Vignette", "recipe": {"expo');
    await T.put('bad', 'b' + EXT, '[1, 2]');
    const padded = mb => new Blob(['{"rating": 5, "pad": "', 'x'.repeat(mb << 20), '"}']);
    await T.put('bad', 'c' + EXT, padded(17));
    await T.put('bad', 'd' + EXT, padded(9));
    await T.side('bad', 'e', HOUR, { recipe: { exposure: 99, look: 'nope' }, rating: 77, flag: 5, label: 'mauve' });
    T.log.toasts.length = T.log.reads.length = 0;
    await T.scan('bad');
    out.said = T.log.toasts.filter(t => /could not be read/.test(t));
    out.reads = [...T.log.reads].sort().join();
    out.ratings = ['a', 'b', 'c', 'd'].map(n => img(n).lib.rating).join();
    out.e = T.look(img('e'));
    await T.settle();
    const size = async n => {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('bad');
      return (await (await d.getFileHandle(n + EXT)).getFile()).size;
    };
    out.left = [await size('a'), await size('b')].join();
    T.rate(img('b'), 4);
    await T.settle();
    out.later = ((await T.read('bad', 'b')) || {}).rating;
    return out;
  }, HOUR);
  check('damaged and oversized sidecars are skipped with one message', r.said.length === 1 && /^3 sidecar files in bad/.test(r.said[0]), r.said);
  check('one over 16 MB is not read, one of 9 MB is', !/c\.png/.test(r.reads) && /d\.png/.test(r.reads) && r.ratings === '2,0,0,5', r.reads + ' ' + r.ratings);
  check('values out of range are clamped or left out', r.e.exp <= 5 && r.e.rating === 5 && r.e.flag === 0 && r.e.label === '', r.e);
  check('a damaged one is not written over by an older change', r.left === '36,6', r.left);
  check('but by a later one', r.later === 4, String(r.later));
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
