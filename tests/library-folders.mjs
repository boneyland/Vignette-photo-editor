// Linking folders in the Library: a picked or dropped folder is told from another of its name by its photos (path and file
// size), Re-link takes only the folder it is for, a listing that fails changes nothing, a folder unlinked while it is
// scanned stays unlinked, and a live folder added twice is scanned again.
// Live folders are real directories of the browser's private file system (OPFS), or fakes where a listing has to wait or fail.
// usage: node tests/library-folders.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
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
  results.push(!!ok);
  console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (info ? '  ' + info : ''));
};
const same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
const launch = name =>
  name === 'chromium'
    ? chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] })
    : firefox.launch({
        headless: !HEADED,
        firefoxUserPrefs: { 'webgl.force-enabled': true },
        ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}),
      });

/* global T */ // window.T in the page: helpers() puts it there
// in the page before its own scripts: window.T, what the checks build folders from
function helpers() {
  // directories of the private file system need no permission, and some browsers leave these two out there
  const H = window.FileSystemHandle && FileSystemHandle.prototype;
  if (H && !H.queryPermission) H.queryPermission = async () => 'granted';
  if (H && !H.requestPermission) H.requestPermission = async () => 'granted';
  // a test sets this before a reload: listing a real directory then fails, as with a card taken out
  const D = window.FileSystemDirectoryHandle && FileSystemDirectoryHandle.prototype;
  if (D && sessionStorage.getItem('noCard'))
    D.values = () => ({
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new DOMException('gone', 'NotFoundError')) }),
    });
  const app = () => window.__app;
  let png;
  const T = (window.T = {
    // a small PNG that is n bytes longer than the plain one: what follows a PNG's end is ignored
    async blob(n) {
      png =
        png ||
        (await new Promise(res => {
          const c = document.createElement('canvas');
          c.width = 48;
          c.height = 32;
          c.getContext('2d').fillRect(0, 0, 20, 20);
          c.toBlob(res, 'image/png');
        }));
      return new Blob([png, new Uint8Array(n)], { type: 'image/png' });
    },
    // { 'sub/name.png': extra bytes } as the files of a folder chosen with <input webkitdirectory>
    async picked(folder, files) {
      const out = [];
      for (const [path, n] of Object.entries(files)) {
        const f = new File([await T.blob(n)], path.split('/').pop(), { type: 'image/png' });
        Object.defineProperty(f, 'webkitRelativePath', { value: folder + '/' + path });
        out.push(f);
      }
      return out;
    },
    // a dropped folder's entry; bad: names of files that cannot be opened; fail: reading the folder ends in an error, after its files
    dropped(name, files, { bad = [], fail = false } = {}) {
      const entry = ([name, size]) => ({
        name,
        isFile: true,
        isDirectory: false,
        file: (ok, no) =>
          bad.includes(name) ? no(new DOMException('no', 'NotReadableError')) : T.blob(size).then(b => ok(new File([b], name, { type: 'image/png' }))),
      });
      return {
        name,
        isFile: false,
        isDirectory: true,
        createReader() {
          let n = 0;
          return {
            readEntries(ok, no) {
              if (!n++) ok(Object.entries(files).map(entry));
              else if (fail) no(new DOMException('gone', 'NotFoundError'));
              else ok([]);
            },
          };
        },
      };
    },
    // a live folder's handle that is no real directory; before(i) runs before file i is listed, and may wait or throw
    handle(name, files, before) {
      const file = ([name, n]) => ({ kind: 'file', name, getFile: async () => new File([await T.blob(n)], name, { type: 'image/png' }) });
      return {
        kind: 'directory',
        name,
        async *values() {
          const all = Object.entries(files);
          for (let i = 0; i <= all.length; i++) {
            if (before) await before(i);
            if (i < all.length) yield file(all[i]);
          }
        },
        queryPermission: async () => 'granted',
        requestPermission: async () => 'granted',
      };
    },
    // a real directory
    async dir(name, files) {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
      for (const [n, size] of Object.entries(files)) {
        const w = await (await d.getFileHandle(n, { create: true })).createWritable();
        await w.write(await T.blob(size));
        await w.close();
      }
      return d;
    },
    many: n => Object.fromEntries(Array.from({ length: n }, (_, i) => ['p' + i + '.png', i])),
    // the linked folders, without the server's: 'name mode: photo photo*2! …', where *n is a rating and ! means missing
    roots: () =>
      app()
        .FOLD.roots.filter(r => r.mode !== 'server')
        .map(r => {
          const photos = T.photos(r).map(i => i.name + (i.lib.rating ? '*' + i.lib.rating : '') + (i.lib.missing ? '!' : ''));
          return r.name + ' ' + r.mode + ': ' + photos.sort().join(' ');
        }),
    rate(root, n) {
      for (const i of T.photos(root)) {
        i.lib.rating = n;
        app().libSave(i, true);
      }
    },
    root: i => app().FOLD.roots.filter(r => r.mode !== 'server')[i],
    photos: root =>
      app()
        .lib()
        .filter(i => i.lib.fsrc && i.lib.fsrc.root === root.id),
    // how many bytes longer than the plain PNG the original of a root's photo is, as opened from its folder
    async extra(root, name) {
      const img = T.photos(root).find(i => i.name === name),
        f = await app().libOriginal(img, true);
      return f ? f.size - (await T.blob(0)).size : null;
    },
    tx(store, mode, fn) {
      return new Promise((res, rej) => {
        const t = app().LIB.db.transaction(store, mode),
          rq = fn(t.objectStore(store));
        t.oncomplete = () => res(rq && rq.result);
        t.onerror = t.onabort = () => rej(t.error);
      });
    },
    records: id => T.tx('photos', 'readonly', s => s.getAll()).then(a => a.filter(r => r.fsrc && r.fsrc.root === id)),
    // the stored sizes of a root's photos (extra bytes), '-' for none
    async sizes(id) {
      const base = (await T.blob(0)).size;
      return (await T.records(id))
        .map(r => r.name + ':' + (r.fsrc.size === undefined ? '-' : r.fsrc.size - base))
        .sort()
        .join(' ');
    },
    // as records were before sizes were kept
    async forgetSizes() {
      const all = await T.tx('photos', 'readonly', s => s.getAll());
      await T.tx('photos', 'readwrite', s => {
        for (const r of all) {
          if (r.fsrc) delete r.fsrc.size;
          s.put(r);
        }
      });
    },
    // what is left anywhere of a folder's id
    async traces(id) {
      const keys = m => [...m.keys()].filter(k => k.startsWith(id + '/')).length,
        F = app().FOLD;
      return {
        roots: F.roots.filter(r => r.id === id).length,
        photos: T.photos({ id }).length,
        files: keys(F.files),
        handles: keys(F.handles),
        records: (await T.records(id)).length,
        folder: (await T.tx('folders', 'readonly', s => s.getAllKeys())).filter(k => k === id || k === id + ':h').length,
      };
    },
    toast: () => document.querySelector('#toast').textContent,
    clearToast: () => (document.querySelector('#toast').textContent = ''),
    picker: () => !!document.querySelector('#folder-input'),
    busy: () =>
      app()
        .FOLD.roots.map(r => r.busy)
        .filter(Boolean),
    async until(fn, ms = 15000) {
      for (const t = Date.now(); Date.now() - t < ms; await new Promise(r => setTimeout(r, 0))) if (await fn()) return true;
      return false;
    },
  });
}
const NOTHING = { roots: 0, photos: 0, files: 0, handles: 0, records: 0, folder: 0 };

// a page of its own, whose library starts empty
async function open(browser) {
  const page = await (await browser.newContext()).newPage(),
    errs = [];
  page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 6).join(' < ')));
  await exposeHooks(page);
  await page.addInitScript(helpers);
  const o = {
    page,
    errs,
    async load() {
      await page.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
      await page.evaluate(async () => {
        await window.__app.libReady();
        await window.__app.linkServer();
        window.__app.openLibrary();
      });
      await o.settle();
    },
    // every scan has ended, every thumbnail is made and drawn, and the records are stored, 0.6 s later. A redraw still to come
    // would store its photo in the middle of a check, and does without a GPU
    async settle() {
      const quiet = () =>
        page.evaluate(() =>
          T.until(() => {
            const { FOLD, LIB } = window.__app;
            return !FOLD.pumping && !FOLD.q.length && !T.busy().length && !LIB.pumping && !LIB.jobs.length && !LIB.saveT.size;
          }, 30000),
        );
      const done = await quiet();
      await sleep(300); // the last write, and anything it set off
      if (!done || !(await quiet())) throw new Error('the library did not settle');
    },
    pick: (name, files) =>
      page.evaluate(
        async ([name, files]) => {
          await window.__app.linkFiles(await T.picked(name, files));
          return T.roots();
        },
        [name, files],
      ),
  };
  await o.load();
  return o;
}

const CARD = { 'DCIM/a.png': 1, 'DCIM/b.png': 2, 'DCIM/c.png': 3, 'DCIM/d.png': 4 },
  CARD2 = { 'DCIM/a.png': 11, 'DCIM/b.png': 12, 'DCIM/c.png': 13, 'DCIM/d.png': 14, 'DCIM/e.png': 15 };

async function snapshots(o) {
  const { page, pick } = o;
  await pick('CARD', CARD);
  await page.evaluate(() => T.rate(T.root(0), 5));
  same('a second card of the same name and paths is a folder of its own', await pick('CARD', CARD2), [
    'CARD snapshot: a*5 b*5 c*5 d*5',
    'CARD snapshot: a b c d e',
  ]);
  same('and each photo opens from its own card', await page.evaluate(async () => [await T.extra(T.root(0), 'a'), await T.extra(T.root(1), 'a')]), [1, 11]);
  await o.settle();
  same('a photo is stored with its file size', await page.evaluate(() => T.sizes(T.root(1).id)), 'a:11 b:12 c:13 d:14 e:15');
  await o.load();
  same('after a reload the second card is found again by its photos', await pick('CARD', { ...CARD2, 'DCIM/f.png': 16 }), [
    'CARD snapshot: a*5 b*5 c*5 d*5',
    'CARD snapshot: a b c d e f',
  ]);
  same('a folder with half of the photos is the same one, the rest are missing', await pick('CARD', { 'DCIM/a.png': 1, 'DCIM/b.png': 2 }), [
    'CARD snapshot: a*5 b*5 c*5! d*5!',
    'CARD snapshot: a b c d e f',
  ]);
  same('one with fewer than half is another', await pick('CARD', { 'DCIM/a.png': 1, 'DCIM/x.png': 7, 'DCIM/y.png': 8, 'DCIM/z.png': 9 }), [
    'CARD snapshot: a*5 b*5 c*5! d*5!',
    'CARD snapshot: a b c d e f',
    'CARD snapshot: a x y z',
  ]);
  same(
    'of two that match, the one with more of its photos in it is taken',
    await pick('CARD', { 'DCIM/a.png': 1, 'DCIM/b.png': 2, 'DCIM/y.png': 8, 'DCIM/z.png': 9 }),
    ['CARD snapshot: a*5 b*5 c*5! d*5!', 'CARD snapshot: a b c d e f', 'CARD snapshot: a b x! y z'],
  );
  same(
    'a drop is matched in the same way',
    await page.evaluate(async () => {
      const A = window.__app;
      await A.linkDropped([T.dropped('Day', { 'a.png': 1, 'b.png': 2 })]);
      await A.linkDropped([T.dropped('Day', { 'a.png': 21, 'b.png': 22 })]);
      await A.linkDropped([T.dropped('Day', { 'a.png': 1, 'b.png': 2, 'c.png': 3 })]);
      return T.roots().slice(3);
    }),
    ['Day snapshot: a b c', 'Day snapshot: a b'],
  );
  same(
    'a linked folder without photos is matched by its name',
    await page.evaluate(async () => {
      const A = window.__app;
      await A.linkDropped([T.dropped('Empty', { 'notes.txt': 1 })]);
      await A.linkDropped([T.dropped('Empty', { 'a.png': 1 })]);
      return T.roots().slice(5);
    }),
    ['Empty snapshot: a'],
  );
  same(
    'two picks of one folder at once give one folder',
    await page.evaluate(async () => {
      const A = window.__app,
        f = await T.picked('Twice', T.many(900)),
        roots = () => A.FOLD.roots.filter(r => r.name === 'Twice');
      await Promise.all([A.linkFiles(f), A.linkFiles(f)]);
      const n = roots().map(r => T.photos(r).length);
      for (const r of roots()) await A.removeRoot(r);
      return n;
    }),
    [900],
  );
}

async function oldRecords(o) {
  const { page } = o;
  await o.pick('Old', CARD);
  await o.settle();
  await page.evaluate(() => T.forgetSizes());
  await o.load();
  const before = await page.evaluate(() => T.sizes(T.root(0).id)),
    roots = await o.pick('Old', CARD);
  await sleep(300);
  same(
    'photos stored without a size are matched by path, and get their size then',
    [before, ...roots, await page.evaluate(() => T.sizes(T.root(0).id))],
    ['a:- b:- c:- d:-', 'Old snapshot: a b c d', 'a:1 b:2 c:3 d:4'],
  );
}

async function relink(o) {
  const { page } = o;
  const again = (name, files) =>
    page.evaluate(
      async ([name, files]) => {
        T.clearToast();
        await window.__app.linkFiles(await T.picked(name, files), T.root(0));
        return [T.roots(), T.toast()];
      },
      [name, files],
    );
  await o.pick('Trip', CARD);
  await page.evaluate(() => T.rate(T.root(0), 4));
  same('Re-link takes the folder under a new name', await again('Trip 2026', CARD), [['Trip 2026 snapshot: a*4 b*4 c*4 d*4'], '']);
  const [roots, said] = await again('Trip 2026', CARD2);
  same('Re-link with another folder links it on its own and leaves the first alone', roots, [
    'Trip 2026 snapshot: a*4 b*4 c*4 d*4',
    'Trip 2026 snapshot: a b c d e',
  ]);
  check('and says so', /another folder/.test(said), said);
  same('or finds the one it was linked as', (await again('Trip 2026', CARD2))[0], roots);
  // a live link whose handle the browser could not keep
  const live = await page.evaluate(async () => {
    const A = window.__app;
    await A.linkHandle(T.handle('Lost', { 'a.png': 1, 'b.png': 2 }));
    const r = T.root(2);
    T.rate(r, 3);
    await T.until(() => T.photos(r).every(i => i.lib.fsrc.size), 5000); // known once a thumbnail is made
    r.handle = null;
    await A.linkFiles(await T.picked('Else', { 'a.png': 31, 'b.png': 32 }), r);
    const other = T.roots().slice(2);
    await A.linkFiles(await T.picked('Lost', { 'a.png': 1, 'b.png': 2 }), r);
    return [other, T.roots().slice(2)];
  });
  same('a live folder that lost its link is matched in the same way', live, [
    ['Lost live: a*3 b*3', 'Else snapshot: a b'],
    ['Lost snapshot: a*3 b*3', 'Else snapshot: a b'],
  ]);
}

async function failures(o) {
  const { page } = o;
  const add = await page.evaluate(async () => {
    const A = window.__app;
    T.clearToast();
    window.showDirectoryPicker = async () =>
      T.handle('Broken', { 'a.png': 1, 'b.png': 2 }, i => {
        if (i === 1) throw new DOMException('gone', 'NotFoundError');
      });
    const r = await A.addFolder().catch(e => 'threw ' + e);
    return { r, roots: T.roots(), busy: T.busy(), picker: T.picker(), toast: T.toast() };
  });
  check(
    'a new folder whose listing fails part-way is not added, and no second picker opens',
    add.r === null && !add.roots.length && !add.busy.length && !add.picker && /Could not read all of Broken/.test(add.toast),
    JSON.stringify(add),
  );
  const pickers = await page.evaluate(async () => {
    const A = window.__app;
    window.showDirectoryPicker = async () => {
      throw new DOMException('closed', 'AbortError');
    };
    const r = await A.addFolder(),
      closed = T.picker();
    window.showDirectoryPicker = async () => {
      throw new DOMException('framed', 'SecurityError');
    };
    A.addFolder(); // ends when its picker does
    await T.until(() => T.picker(), 3000);
    const framed = T.picker();
    if (framed) document.querySelector('#folder-input').remove();
    return { r, closed, framed };
  });
  same('a picker closed gives nothing, one refused by the frame gives the other picker', pickers, { r: null, closed: false, framed: true });
  const rescan = await page.evaluate(async () => {
    const A = window.__app;
    let fail = null;
    await A.linkHandle(
      T.handle('Card', { 'a.png': 1, 'b.png': 2 }, i => {
        if (fail && i === 1) throw new DOMException('gone', fail);
      }),
    );
    const r = A.FOLD.roots.find(r => r.name === 'Card'),
      out = [];
    T.rate(r, 2);
    for (fail of ['NotFoundError', 'NotAllowedError']) {
      T.clearToast();
      await A.rescanRoot(r).catch(e => out.push('threw ' + e));
      out.push(
        ...T.roots(),
        T.busy().length,
        /left as they are\. (Check that its drive|This page may not read it any more: press Reconnect)/.exec(T.toast())?.[1],
        r.perm,
      );
    }
    fail = null;
    await A.rescanRoot(r);
    return [...out, r.perm];
  });
  const row = 'Card live: a*2 b*2';
  same('a rescan that fails marks nothing missing, says what to do, and works again later', rescan, [
    ...[row, 0, 'Check that its drive', 'granted'],
    ...[row, 0, 'This page may not read it any more: press Reconnect', 'prompt'],
    'granted',
  ]);
  const drop = await page.evaluate(async () => {
    const A = window.__app,
      ab = { 'a.png': 1, 'b.png': 2 },
      out = [],
      drop = async (files, o) => {
        T.clearToast();
        await A.linkDropped([T.dropped('Drop', files, o)]).catch(e => out.push('threw ' + e));
        out.push(
          T.roots()
            .filter(r => /^Drop/.test(r))
            .join(),
          /not added/.test(T.toast()),
        );
      };
    await drop(ab, { fail: true });
    await drop(ab);
    await drop({ 'a.png': 1 }, { fail: true });
    return [...out, T.busy().length];
  });
  same('a dropped folder that cannot be read in full changes nothing', drop, ['', true, 'Drop snapshot: a b', false, 'Drop snapshot: a b', true, 0]);
  const file = await page.evaluate(async () => {
    const A = window.__app,
      roots = () => T.roots().filter(r => /^Drop/.test(r));
    T.clearToast();
    await A.linkDropped([T.dropped('Drop', { 'a.png': 1, 'b.png': 2, 'c.png': 3, 'd.png': 4 }, { bad: ['b.png', 'd.png'] })]);
    const one = [...roots(), T.toast()];
    await A.linkDropped([T.dropped('Drop', { 'a.png': 1, 'b.png': 2 }, { bad: ['a.png', 'b.png'] })]);
    return [...one, ...roots()];
  });
  same('a file in it that cannot be opened is not taken for missing, and is told', file, [
    'Drop snapshot: a b c',
    '2 photos in Drop could not be read.',
    'Drop snapshot: a b c',
  ]);
}

async function unlinking(o) {
  const { page } = o;
  same(
    'a folder unlinked while it is listed stays unlinked',
    await page.evaluate(async () => {
      const A = window.__app;
      let go;
      const gate = new Promise(r => (go = r)),
        p = A.linkHandle(T.handle('Slow', { 'a.png': 1, 'b.png': 2 }, i => (i === 1 ? gate : null)));
      await T.until(() => T.busy().length);
      const id = T.root(0).id;
      await A.removeRoot(T.root(0));
      go();
      await p;
      await new Promise(r => setTimeout(r, 900));
      return T.traces(id);
    }),
    NOTHING,
  );
  same(
    'and one unlinked while a rescan lists it, with its photos',
    await page.evaluate(async () => {
      const A = window.__app;
      let gate = null,
        go;
      await A.linkHandle(T.handle('Slow2', { 'a.png': 1, 'b.png': 2 }, i => (i === 1 ? gate : null)));
      const r = A.FOLD.roots.find(r => r.name === 'Slow2');
      T.rate(r, 5);
      gate = new Promise(r => (go = r));
      const p = A.rescanRoot(r);
      await T.until(() => r.busy);
      const gone = A.removeRoot(r);
      go();
      await Promise.all([p, gone]);
      await new Promise(r => setTimeout(r, 900));
      return T.traces(r.id);
    }),
    NOTHING,
  );
  for (const [how, link] of [
    ['a live folder', 'live'],
    ['a snapshot', 'picked'],
  ])
    same(
      how + ' unlinked while its photos are added keeps none of them',
      await page.evaluate(async link => {
        const A = window.__app,
          name = 'Many ' + link,
          files = link === 'picked' && (await T.picked(name, T.many(1000))),
          p = files ? A.linkFiles(files) : A.linkHandle(T.handle(name, T.many(1000))),
          root = () => A.FOLD.roots.find(r => r.name === name);
        await T.until(() => root() && T.photos(root()).length >= 400);
        const r = root(),
          n = T.photos(r).length;
        await A.removeRoot(r);
        await p;
        await new Promise(r => setTimeout(r, 900));
        return { part: n < 1000, ...(await T.traces(r.id)) };
      }, link),
      { part: true, ...NOTHING },
    );

  // the folder the server shares, listed here with 1000 photos
  const server = await page.evaluate(async () => {
    const A = window.__app,
      real = window.fetch,
      root = () => A.FOLD.roots.find(r => r.mode === 'server'),
      dir = root().dir,
      photos = Object.keys(T.many(1000)).map(path => ({ path }));
    window.fetch = async (u, x) => (/api\/photos$/.test(String(u)) ? new Response(JSON.stringify({ folder: dir, photos })) : real(u, x));
    const p = A.linkServer();
    await T.until(() => T.photos(root()).length >= 400);
    const r = root(),
      part = T.photos(r).length < 1000;
    await A.removeRoot(r);
    await p;
    window.fetch = real;
    await A.linkServer();
    await new Promise(r => setTimeout(r, 900));
    const left = await T.traces(r.id);
    document.querySelector('#folder-server-show').click();
    const back = await T.until(() => root() && T.photos(root()).length === 3, 5000);
    return { part, back, ...left };
  });
  same("the server's folder unlinked while it is scanned stays hidden until it is shown again", server, { part: true, back: true, ...NOTHING });
  // a folder from before paths were kept, unlinked while the photos that are not in the server's folder now move to one of their own
  const old = await page.evaluate(async () => {
    const A = window.__app,
      roots = A.FOLD.roots,
      r = roots.find(r => r.mode === 'server');
    delete r.dir;
    T.photos(r)[0].lib.fsrc.path = 'elsewhere.png';
    await A.linkFiles(await T.picked('Other', { 'a.png': 1 })); // last in the list: a root taken out twice would take this one with it
    const push = roots.push;
    let gone = null;
    roots.push = (...a) => {
      const n = push.apply(roots, a);
      gone = gone || A.removeRoot(r);
      return n;
    };
    await A.linkServer();
    delete roots.push;
    await gone;
    await A.linkServer();
    await new Promise(r => setTimeout(r, 900));
    const others = T.roots().filter(r => /^Other/.test(r));
    return { during: !!gone, servers: roots.filter(r => r.mode === 'server').length, others, ...(await T.traces(r.id)) };
  });
  same('also while an old folder is matched to it', old, { during: true, servers: 0, others: ['Other snapshot: a'], ...NOTHING });
}

async function twice(o) {
  const { page } = o;
  const why = await page.evaluate(async () => {
    try {
      const d = await T.dir('probe', { 'a.png': 1 });
      if (!d.isSameEntry || !d.values) return 'no isSameEntry() or values()';
      await T.tx('folders', 'readwrite', s => s.put({ id: 'probe:h', handle: d }));
      await T.tx('folders', 'readwrite', s => s.delete('probe:h'));
      return '';
    } catch (e) {
      return String(e);
    }
  });
  if (why) console.log('SKIP [' + current + '] live folders on real directories: ' + why);
  else await realFolders(o);
  const cannot = await page.evaluate(async () => {
    const A = window.__app,
      h = () => T.handle('NoTell', { 'a.png': 1 }),
      throws = h();
    throws.isSameEntry = async () => {
      throw new TypeError('no');
    };
    await A.linkHandle(h()); // has no isSameEntry()
    await A.linkHandle(throws);
    await A.linkHandle(throws);
    return T.roots().filter(r => /^NoTell/.test(r));
  });
  same('where the browser cannot tell, only the same handle is the same folder', cannot, ['NoTell live: a', 'NoTell live: a']);
  const order = await page.evaluate(async () => {
    const A = window.__app,
      log = [];
    const h = T.handle('Turns', { 'a.png': 1, 'b.png': 2 }, async i => {
      log.push(i);
      await new Promise(r => setTimeout(r, 5));
    });
    await Promise.all([A.linkHandle(h), A.linkHandle(h)]);
    return [log.join(''), ...T.roots().filter(r => /^Turns/.test(r))];
  });
  same('two scans of one folder run one after the other', order, ['012012', 'Turns live: a b']);
}

async function realFolders(o) {
  const { page } = o;
  same(
    'a live folder added twice is scanned again, with the new handle',
    await page.evaluate(async () => {
      const A = window.__app;
      window.showDirectoryPicker = () => T.dir('Live', { 'a.png': 1 });
      await A.addFolder();
      T.rate(T.root(0), 5);
      const h = await T.dir('Live', { 'b.png': 2 });
      window.showDirectoryPicker = async () => h;
      await A.addFolder();
      return [...T.roots(), T.root(0).handle === h];
    }),
    ['Live live: a*5 b', true],
  );
  same(
    'added twice at once, it is one folder with each photo once',
    await page.evaluate(async () => {
      const A = window.__app,
        h = [await T.dir('Both', { 'a.png': 1, 'b.png': 2 }), await T.dir('Both', {})];
      await Promise.all(h.map(h => A.linkHandle(h)));
      return T.roots().filter(r => /^Both/.test(r));
    }),
    ['Both live: a b'],
  );
  await o.settle();
  same('a live photo is stored with its size once it is read', await page.evaluate(() => T.sizes(T.root(0).id)), 'a:1 b:2');
  await o.load();
  const back = await page.evaluate(async () => {
    await window.__app.linkHandle(await T.dir('Live', {}));
    return T.roots();
  });
  const both = ['Live live: a*5 b', 'Both live: a b'];
  same('it is found again after a reload', back.sort(), [...both].sort());
  await o.settle();
  // photos stored without a size get it from a scan, which must not write a sidecar for each (nobody has edited these)
  const sized = await page.evaluate(async () => {
    const A = window.__app,
      r = A.FOLD.roots.find(r => r.name === 'Both');
    await T.forgetSizes();
    for (const i of T.photos(r)) delete i.lib.fsrc.size;
    r.sidecars = true;
    await A.rescanRoot(r);
    await new Promise(r => setTimeout(r, 2000));
    r.sidecars = false;
    const names = [];
    for await (const h of r.handle.values()) names.push(h.name);
    return [await T.sizes(r.id), ...names.sort()];
  });
  same('a live photo stored without a size gets it from a scan, and no sidecar', sized, ['a:1 b:2', 'a.png', 'b.png']);
  await page.evaluate(() => sessionStorage.setItem('noCard', '1'));
  await o.load();
  const start = await page.evaluate(() => {
    sessionStorage.removeItem('noCard');
    return { roots: T.roots().sort(), busy: T.busy().length, told: window.__app.last.folderListError };
  });
  same('a folder that cannot be listed at the start keeps its photos', start, { roots: [...both].sort(), busy: 0, told: 'NotFoundError' });
}

async function run(name) {
  current = name;
  const PHOTOS = tmpDir('vignette-folders-'),
    EXPORTS = tmpDir('vignette-folders-exports-');
  for (const n of ['one', 'two', 'three']) fs.copyFileSync(APP + '/thumb.png', PHOTOS + '/' + n + '.png');
  const srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
  let browser;
  try {
    browser = await launch(name);
    for (const part of [snapshots, oldRecords, relink, failures, unlinking, twice]) {
      const o = await open(browser);
      try {
        await part(o);
      } catch (e) {
        check(part.name + ' ran', false, String((e && e.stack) || e));
      }
      check(part.name + ': no page errors', !o.errs.length, o.errs.join(' | '));
      await o.page.context().close();
    }
  } finally {
    if (browser) await browser.close();
    await srv.stop();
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
