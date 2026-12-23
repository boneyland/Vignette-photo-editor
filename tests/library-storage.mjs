// The Library's storage when things go wrong: a full disk, failed writes, reads and deletions, a page closed in the middle of an edit,
// a second tab, a database that is blocked, lost or changed by a newer version, and the copy from the old database.
// Faults are made in the page, by replacing IndexedDB's own methods; Chromium's real storage limit is tried too.
// usage: node tests/library-storage.mjs [chromium|firefox] [part of a case's name]   (PORT=…, CHROME=/FIREFOX= as in agent-e2e)
import { startServer, tmpDir } from './serve-helper.mjs';
import fs from 'node:fs';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const PORT = +process.env.PORT || 8080,
  ORIGIN = `http://localhost:${PORT}`,
  HEADED = !!process.env.HEADED;
const isBrowser = a => /^(chromium|firefox)$/.test(a),
  which = process.argv.slice(2).filter(isBrowser),
  only = process.argv.slice(2).find(a => !isBrowser(a));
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

/* global T */ // window.T in the page: helpers() puts it there
// in the page: T.*, the helpers of the checks. The modules are the page's own instances
function helpers() {
  const real = {},
    app = () => window.__app;
  const T = (window.T = {
    async mods() {
      const [L, B, F] = await Promise.all(['library', 'layer-blobs', 'photos'].map(n => import('/js/app/' + n + '.js')));
      return { L, B, F, A: app(), LIB: app().LIB, S: app().S };
    },
    wait: ms => new Promise(r => setTimeout(r, ms)),
    async until(fn, ms = 15000) {
      for (const t = Date.now(); Date.now() - t < ms; await T.wait(30)) if (await fn()) return true;
      return false;
    },
    // a picture of its own per name, opened as a person's file is, or only stored (then with `more` random bytes)
    async add(name, open = true, more = 0) {
      const c = Object.assign(document.createElement('canvas'), { width: 320, height: 200 }),
        x = c.getContext('2d');
      x.fillStyle = 'hsl(' + ((name.charCodeAt(0) * 37) % 360) + ' 60% 50%)';
      x.fillRect(0, 0, 320, 200);
      x.fillText(name, 20, 20);
      const rest = new Uint8Array(more);
      for (let i = 0; i < more; i += 65536) crypto.getRandomValues(rest.subarray(i, i + 65536));
      const f = new File([await new Promise(r => c.toBlob(r)), rest], name + '.png', { type: 'image/png' }),
        { F, L } = await T.mods();
      if (open) await F.openFiles([f]);
      else {
        const img = F.makeImage({ name, kind: 'user', w: 320, h: 200, bitmap: c });
        await L.libAdd(img, f);
        img.bitmap = null;
      }
      return T.img(name).dbid;
    },
    img: name =>
      app()
        .lib()
        .find(i => i.name === name),
    // on disk, whatever waits in memory
    disk: async (store, key) => (await T.mods()).L.libTx(store, 'readonly', st => st.get(key)),
    keys: async store => (await T.mods()).L.libTx(store, 'readonly', st => st.getAllKeys()),
    put: async (store, val, key) => (await T.mods()).L.libTx(store, 'readwrite', st => (key ? st.put(val, key) : st.put(val))),
    // make put, delete, getAll… of the stores fail: fn(store's name, then what the method is given) returns the error's name, 'abort'
    // for a write that starts and is then aborted, or nothing to let it through
    fail(method, fn) {
      const P = IDBObjectStore.prototype;
      real[method] = real[method] || P[method];
      P[method] = function (...a) {
        const e = fn(this.name, ...a);
        if (e && e !== 'abort') throw new DOMException('made to fail', e);
        const r = real[method].apply(this, a);
        if (e) this.transaction.abort();
        return r;
      };
    },
    mend() {
      for (const m in real) IDBObjectStore.prototype[m] = real[m];
    },
    edit(name, v) {
      if (app().S.cur !== T.img(name)) throw new Error(name + ' is not open');
      app().P.exposure = v;
      app().commit('Exposure ' + v);
    },
    async idle() {
      const { LIB } = await T.mods();
      return T.until(() => !LIB.saveT.size && !LIB.memRecs.size && !LIB.memBlobs.size);
    },
    toasts: [],
    // the page is hidden, or shown again, as when another tab is chosen
    hide(on) {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => on });
      document.dispatchEvent(new Event('visibilitychange'));
      delete (/** @type {any} */ (document).hidden); // the browser's own answer again, for when the page is really closed
    },
    // the delete dialog, up to its end
    async remove(...names) {
      app().libDeleteDialog(names.map(T.img));
      document.querySelector('#lib-del-go').click();
      return T.until(() => !document.querySelector('#lib-del-go'));
    },
    async copy(name) {
      const A = app();
      A.openLibrary();
      A.setLibSelecting(true);
      A.LV.sel.clear();
      A.LV.sel.add(T.img(name));
      A.renderLibFoot();
      document.querySelector('#lib-vc').click();
      A.setLibSelecting(false);
      A.closeLibrary();
    },
  });
  addEventListener('DOMContentLoaded', () => {
    const el = document.querySelector('#toast');
    if (el) new MutationObserver(() => el.textContent && T.toasts.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
  });
}

let browser;
const load = async page => {
  await page.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
  await page.evaluate(() => window.__app.libReady());
};
// a context of its own per case, so an empty library; tab() opens the editor in it, plain() a page that is not the editor
async function fresh(fn) {
  const ctx = await browser.newContext(),
    errs = [];
  const tab = async init => {
    const page = await ctx.newPage();
    page.on('pageerror', e => errs.push(String(e) + ' @ ' + String(e.stack).split('\n').slice(0, 4).join(' < ')));
    await exposeHooks(page);
    await page.addInitScript(helpers);
    if (init) await page.addInitScript(init);
    await load(page);
    return page;
  };
  const plain = async () => {
    const p = await ctx.newPage();
    await p.goto(ORIGIN + '/thumb.png');
    return p;
  };
  try {
    await fn({ ctx, tab, plain });
    check('no page errors', !errs.length, errs.join(' | '));
  } finally {
    await ctx.close();
  }
}

const cases = {
  async 'full storage'({ tab }) {
    const page = await tab();
    const r = await page.evaluate(async () => {
      const { A, LIB, L } = await T.mods(),
        out = {};
      await T.add('spare', false);
      const a = await T.add('kept');
      await T.idle();
      T.toasts.length = 0;
      T.fail('put', () => 'QuotaExceededError');
      T.edit('kept', 1);
      await A.histSave(A.S.cur, true);
      await T.until(() => LIB.failed && LIB.failed.size, 3000);
      const b = await T.add('late');
      T.edit('late', 0.5);
      await T.until(() => !LIB.saveT.size);
      await A.libOpen(T.img('kept'));
      T.edit('kept', 2);
      await T.until(() => !LIB.saveT.size);
      await T.wait(1000);
      out.note = LIB.note;
      out.said = T.toasts.filter(t => /^Storage/.test(t)).length;
      out.newest = (await L.dbGet('photos', a)).P.exposure;
      out.disk = [(await T.disk('photos', a)).P.exposure, !!(await T.disk('photos', b)), !!(await T.disk('blobs', b))];
      // room for records only, which is not enough for the new photo: its record alone must not look like a stored photo
      T.fail('put', (s, v) => s === 'blobs' && v instanceof Blob && 'QuotaExceededError');
      await L.libRetry();
      out.part = [(await T.disk('photos', a)).P.exposure, !!(await T.disk('photos', b)), LIB.full, !!LIB.note];
      T.mend();
      await T.remove('spare');
      out.cleared = await T.until(() => !LIB.note && !LIB.memRecs.size && !LIB.memBlobs.size && !LIB.failed.size);
      out.full = LIB.full;
      await T.until(async () => (await T.disk('blobs', a + '.hist')) && (await T.disk('blobs', b + '.hist')));
      return out;
    });
    check('a full disk is said once, and the newest edit is the one read', /^Storage for this page is full/.test(r.note) && r.said === 1 && r.newest === 2, r);
    check('nothing of what did not fit is on disk', r.disk[0] === 0 && !r.disk[1] && !r.disk[2], r.disk);
    check('with room for the small ones, edits are stored, and a photo whose original is not is held back', r.part.join() === '2,false,true,true', r.part);
    check('deleting a photo stores the rest, and the note clears itself', r.cleared && !r.full);
    await load(page);
    const back = await page.evaluate(async () => {
      const { A, S } = await T.mods(),
        o = [];
      for (const n of ['kept', 'late']) {
        await A.libOpen(T.img(n));
        o.push([S.cur.name, A.P.exposure, S.cur.hist.filter(h => /^Exposure/.test(h.label)).length]);
      }
      return o;
    });
    check('after a reload both photos open with their edits and histories', JSON.stringify(back) === '[["kept",2,2],["late",0.5,1]]', back);
  },
  async 'full storage, as the browser reports it'({ ctx, tab }) {
    if (current !== 'chromium') return console.log('SKIP [' + current + '] the storage limit can only be set in Chromium');
    const cdp = await ctx.newCDPSession(await ctx.newPage()),
      quota = quotaSize => cdp.send('Storage.overrideQuotaForOrigin', { origin: ORIGIN, ...(quotaSize && { quotaSize }) });
    await quota(2e6); // before the database is opened: Chromium keeps the figure for a while
    const page = await tab();
    await page.evaluate(() => T.add('first').then(T.idle));
    const full = await page.evaluate(async () => {
      const { LIB } = await T.mods();
      await T.add('second', false, 3e6);
      return { note: LIB.note, why: [...LIB.failed.values()].map(f => f.why).sort() };
    });
    check('a write over the real limit counts as full', /^Storage for this page is full/.test(full.note) && full.why.join() === 'full,held', full);
    await quota();
    const ok = await page.evaluate(async () => {
      const { L, LIB } = await T.mods();
      await L.libRetry();
      return !LIB.note && !!(await T.disk('blobs', T.img('second').dbid)) && !!(await T.disk('photos', T.img('second').dbid));
    });
    check('and is stored once there is room', ok);
  },
  async 'one bad record, and a write that fails once'({ tab }) {
    const page = await tab();
    const r = await page.evaluate(async () => {
      const { L, LIB } = await T.mods(),
        out = {};
      const a = await T.add('a', false),
        b = await T.add('b', false),
        A = T.img('a'),
        B = T.img('b');
      T.fail('put', (s, v) => v.id === a && 'DataCloneError');
      A.lib.rating = B.lib.rating = 3;
      await L.libSave(A, true);
      await L.libSave(B, true);
      out.bad = [LIB.full, LIB.failed.size, (await T.disk('photos', b)).rating, (await L.dbGet('photos', a)).rating, /could not be stored/.test(LIB.note)];
      T.mend();
      await L.libSave(A, true);
      out.fixed = [(await T.disk('photos', a)).rating, LIB.note, LIB.memRecs.size];
      // aborted by the browser, once
      let n = 0;
      T.fail('put', () => !n++ && 'abort');
      A.lib.rating = 4;
      await L.libSave(A, true);
      out.once = [LIB.full, LIB.memRecs.size, (await T.disk('photos', a)).rating];
      out.later = (await T.until(() => !LIB.memRecs.size, 9000)) && (await T.disk('photos', a)).rating;
      // a write that fails after a newer one is under way does not leave its older value behind
      let m = 0;
      T.fail('put', () => !m++ && 'abort');
      A.lib.rating = 1;
      const p = L.libSave(A, true);
      A.lib.rating = 5;
      await Promise.all([p, L.libSave(A, true)]);
      T.mend();
      await L.libRetry();
      out.order = [(await T.disk('photos', a)).rating, (await L.dbGet('photos', a)).rating, LIB.memRecs.size, LIB.failed.size];
      // deleted while its edit waits: no ghost
      T.fail('put', () => 'QuotaExceededError');
      A.lib.rating = 2;
      await L.libSave(A, true);
      await T.remove('a');
      T.mend();
      await L.libRetry(true);
      out.ghost = [!!(await T.disk('photos', a)), LIB.failed.size, LIB.note];
      return out;
    });
    check('one record that cannot be stored does not mark the storage full, and others are stored', r.bad.join() === 'false,1,3,3,true', r.bad);
    check('saved anew, it is stored and the note goes', r.fixed.join() === '3,,0', r.fixed);
    check('a write that fails once is tried again by itself', r.once.join() === 'false,1,3' && r.later === 4, [r.once, r.later]);
    check('an older write that fails does not come back over a newer one', r.order.join() === '5,5,0,0', r.order);
    check('a photo deleted while its edit waits is not written back', r.ghost.join() === 'false,0,', r.ghost);
  },
  async 'histories that cannot be stored'({ tab }) {
    const page = await tab();
    const r = await page.evaluate(async () => {
      const { A, L, S } = await T.mods(),
        out = {},
        ids = {};
      const hist = async (n, steps) => {
        ids[n] = await T.add(n);
        for (let i = 1; i <= steps; i++) T.edit(n, i / 10);
        await A.histSave(S.cur, true);
        await T.idle();
      };
      const has = async () => {
        const k = await T.keys('blobs');
        return Object.keys(ids)
          .filter(n => k.includes(ids[n] + '.hist'))
          .join();
      };
      T.fail('put', (s, v, k) => String(k).endsWith('.hist') && 'QuotaExceededError');
      await hist('big', 40);
      await hist('broken', 1);
      await hist('small', 2);
      out.none = await has();
      // room for the small ones, and one that is refused for itself
      let n = 0;
      T.fail('put', (s, v, k) => {
        if (k === ids.big + '.hist') return 'QuotaExceededError';
        if (k === ids.broken + '.hist') return (n++, 'DataCloneError');
      });
      await L.libRetry();
      out.some = await has();
      await L.libRetry();
      out.tries = n;
      T.mend();
      await L.libRetry();
      out.room = await has();
      await A.libOpen(T.img('broken'));
      T.edit('broken', 1);
      await A.histSave(S.cur, true);
      out.anew = await has();
      return out;
    });
    check('histories that do not fit are left out', r.none === '', r);
    check('one that cannot be stored, or is too big, does not keep the others from it', r.some === 'small' && r.room === 'big,small', r);
    check('and the former is not tried again until it is saved anew', r.tries === 1 && r.anew === 'big,broken,small', r);
  },
  async 'a library deleted meanwhile'({ tab, plain }) {
    const other = await plain(),
      old = () =>
        other.evaluate(
          () =>
            new Promise((res, rej) => {
              const r = indexedDB.open('safelight-library', 1);
              r.onupgradeneeded = () => {
                r.result.createObjectStore('photos', { keyPath: 'id' }).put({ id: 'k0old0first', name: 'first', w: 30, h: 20, added: 5, P: {} });
                r.result.createObjectStore('blobs').put(new Blob(['x']), 'k0old0first');
              };
              r.onsuccess = () => res(r.result.close());
              r.onerror = () => rej(r.error);
            }),
        ),
      drop = () =>
        other.evaluate(
          () =>
            new Promise((res, rej) => {
              const r = indexedDB.deleteDatabase('lumens-library');
              r.onsuccess = () => res(0);
              r.onblocked = () => rej(new Error('blocked'));
            }),
        ),
      stored = () => other.evaluate(async () => (await indexedDB.databases()).some(d => d.name === 'lumens-library'));
    await old();
    const page = await tab();
    const names = () =>
      page.evaluate(() =>
        window.__app
          .lib()
          .map(i => i.name)
          .sort()
          .join(),
      );
    await page.evaluate(() => T.add('a').then(T.idle));
    const before = await names();
    await page.evaluate(() => T.edit('a', 1));
    await drop();
    // `what` this page makes of it, with an edit and a deletion after it
    const state = () =>
      page.evaluate(async () => {
        const { L, LIB } = await T.mods();
        await T.until(() => LIB.shut === 'cleared', 5000);
        await T.until(() => !LIB.saveT.size);
        await L.libRetry(true);
        return { shut: LIB.shut, note: LIB.note, waits: LIB.memRecs.size, n: window.__app.lib().length };
      });
    const one = await state();
    check(
      'a deleted library is told of, and nothing is written into a new one',
      before === 'a,first' && /was deleted/.test(one.note) && one.waits === 1 && one.n === 2 && !(await stored()),
      one,
    );
    await page.evaluate(() => {
      T.toasts.length = 0;
      return T.remove('first');
    });
    check('a photo can still be taken out of view', await page.evaluate(() => T.toasts.includes('Deleted')));
    await load(page);
    check('after a reload the library is new, and the old copy is not made again', (await names()) === '', await names());
    // the browser closes the connection, and by the time this page connects again another tab has made a new library
    await page.evaluate(async () => {
      const { L, LIB } = await T.mods();
      await T.add('b');
      await T.idle();
      T.fail('put', () => 'QuotaExceededError');
      T.edit('b', 1);
      await L.libSave(T.img('b'), true);
      T.mend();
      window.db = LIB.db;
      window.db.onversionchange = () => window.db.close();
    });
    await drop();
    const two = await tab();
    await page.evaluate(() => window.db.onclose(new Event('close')));
    const r = await state();
    const n = await two.evaluate(async () => (await T.keys('photos')).length);
    check('connected to a new library, edits that waited are not reported as stored', /was deleted/.test(r.note) && r.waits === 1 && r.n === 1 && !n, [r, n]);
  },
  async 'a retry and another tab'({ tab }) {
    const one = await tab();
    await one.evaluate(async () => {
      for (const n of ['a', 'b', 'c']) await T.add(n, false);
      await T.idle();
    });
    const two = await tab();
    const rate = (page, name, v) =>
      page.evaluate(
        async ([name, v]) => {
          T.img(name).lib.rating = v;
          return (await T.mods()).L.libSave(T.img(name), true);
        },
        [name, v],
      );
    await one.evaluate(() => T.fail('put', () => 'QuotaExceededError'));
    await rate(two, 'c', 1); // before the edit that waits
    await two.waitForTimeout(20);
    for (const n of ['a', 'b', 'c']) await rate(one, n, 2);
    await two.waitForTimeout(20);
    await rate(two, 'a', 5); // after it
    await two.evaluate(() => T.remove('b'));
    const r = await one.evaluate(async () => {
      const { L, LIB } = await T.mods(),
        at = async n => (await T.disk('photos', T.img(n).dbid))?.rating;
      T.mend();
      await L.libRetry(true);
      const r = { a: await at('a'), b: (await at('b')) === undefined, c: await at('c'), note: LIB.note };
      await T.remove('b');
      return { ...r, left: LIB.memRecs.size + LIB.failed.size, after: LIB.note };
    });
    const ok = r.a === 5 && r.b && r.c === 2 && /deleted in another tab/.test(r.note) && !r.left && !r.after;
    check('a retry leaves a newer record and a deletion of another tab alone, says the latter, and replaces an older record', ok, r);
  },
  async 'closing the page'({ tab }) {
    let page = await tab();
    const r = await page.evaluate(async () => {
      const { A, LIB, S } = await T.mods(),
        out = {};
      await T.add('a');
      await T.idle();
      // how many records are being written by the time the event has been handled
      let n = 0;
      T.fail('put', (s, v) => void (s === 'photos' && (n++, (out.last = v.P.exposure))));
      const hide = () => {
        n = 0;
        T.hide(true);
        const now = n;
        T.hide(false);
        return now;
      };
      T.edit('a', 1);
      out.waiting = [hide(), out.last];
      await T.idle();
      out.nothing = hide();
      A.P.exposure = 2; // a slider that is still held: no step, and no save, yet
      out.held = [hide(), out.last, S.cur.hist[S.cur.hi].P.exposure];
      A.commit('Exposure');
      await T.idle();
      // half-way through an animation
      const R = await import('/js/app/render.js'),
        { state } = await import('/js/core/state.js');
      state.reduceMotion = false;
      R.tweenTo({ exposure: 4 }, 5000, () => A.commit('Moved'));
      out.moving = state.tweens.length;
      out.landed = [hide(), out.last, S.cur.hist[S.cur.hi].label];
      await T.idle();
      T.mend();
      T.edit('a', 3);
      window.dispatchEvent(new Event('pagehide'));
      out.pagehide = LIB.saveT.size;
      await T.idle();
      T.edit('a', 3.5);
      window.dispatchEvent(new Event('beforeunload'));
      out.beforeunload = LIB.saveT.size;
      await T.idle();
      return out;
    });
    check('hiding the page starts the waiting saves before the event is over', r.waiting.join() === '1,1' && r.pagehide === 0 && r.beforeunload === 0, r);
    check('and writes nothing when nothing changed', r.nothing === 0, r.nothing);
    check('a slider still held is saved as it is', r.held.join() === '1,2,1', r.held);
    check('a running animation lands, and is saved', r.moving === 1 && r.landed.join() === '1,4,Moved', [r.moving, r.landed]);
    // for real: the tab is closed right after the edit, on a computer so busy that the save takes a while. Firefox breaks off a
    // pagehide or visibilitychange handler that is still running as the tab closes
    await page.evaluate(() => {
      T.fail('put', store => {
        if (store === 'photos') for (const t = performance.now(); performance.now() - t < 300;);
      });
      T.edit('a', -1.5);
    });
    await Promise.all([page.waitForEvent('close'), page.close({ runBeforeUnload: true })]); // as a person closes it, which does not wait
    page = await tab(() => {
      window.puts = 0; // records this tab writes itself: one could replace the closed tab's
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...a) {
        if (this.name === 'photos') window.puts++;
        return put.apply(this, a);
      };
    });
    const v = await page.evaluate(() => T.img('a').P.exposure);
    // a failure either way, but was the write only late (this tab read before it landed) or lost?
    const why =
      v === -1.5
        ? ''
        : await page.evaluate(async () => {
            const id = T.img('a').dbid,
              t = Date.now(),
              stored = async () => (await T.disk('photos', id)).P.exposure,
              late = await T.until(async () => (await stored()) === -1.5, 5000);
            return (late ? ', late: stored ' : ', lost: still not stored ') + (Date.now() - t) + ' ms later (' + window.puts + ' records written by this tab)';
          });
    check('an edit made just before the tab is closed is there the next time', v === -1.5, v + why);
    await page.evaluate(async () => {
      await window.__app.libOpen(T.img('a'));
      T.edit('a', 2.5);
    });
    await load(page);
    const w = await page.evaluate(() => T.img('a').P.exposure);
    check('and one made just before a reload', w === 2.5, String(w));
    // a photo with a history and a mask, opened and not changed
    const again = await page.evaluate(async () => {
      const { A } = await T.mods();
      await A.libOpen(T.img('a'));
      await T.idle();
      let n = 0;
      T.fail('put', s => void (s === 'photos' && n++));
      T.hide(true);
      T.mend();
      return n;
    });
    check('a photo only looked at is not written when the page is hidden', again === 0, String(again));
  },
  async 'a tab without its lock'({ tab }) {
    // refused its own, it sees one lock: the other tab's
    const one = await tab(() => {
      if (!window.LockManager) return; // Firefox runs this on the blank page before it too, which has no locks
      LockManager.prototype.request = () => Promise.reject(new DOMException('made to fail', 'InvalidStateError'));
    });
    const id = await one.evaluate(async () => {
      const id = await T.add('a', false);
      await T.idle();
      return id;
    });
    const two = await tab();
    await two.evaluate(async () => {
      T.fail('put', () => 'QuotaExceededError');
      await T.copy('a'); // held in that tab only
    });
    const r = await one.evaluate(async id => {
      const { A } = await T.mods(),
        locks = (await navigator.locks.query()).held.length;
      A.last.layerClean = null;
      await T.remove('a');
      await T.until(() => A.last.layerClean, 5000);
      return { locks, kept: (await T.keys('blobs')).includes(id) };
    }, id);
    check('a tab that could not get its lock deletes no original', r.locks === 1 && r.kept, r);
  },
  async 'originals and other tabs'({ tab }) {
    const one = await tab();
    const ids = await one.evaluate(async () => {
      const o = {};
      for (const n of ['stored', 'unsaved', 'plain']) o[n] = await T.add(n, false);
      await T.add('room', false);
      await T.idle();
      return o;
    });
    const two = await tab();
    // resolves once the clean-up after it is over too
    const remove = (...names) =>
      one.evaluate(async names => {
        const { A } = await T.mods();
        A.last.layerClean = null;
        await T.remove(...names);
        await T.until(() => A.last.layerClean, 5000);
      }, names);
    const have = () =>
      one.evaluate(async ids => {
        const all = await T.keys('blobs');
        return Object.keys(ids)
          .filter(n => all.includes(ids[n]))
          .join();
      }, ids);
    await two.evaluate(async () => {
      await T.copy('stored');
      await T.idle();
      T.fail('put', () => 'QuotaExceededError');
      await T.copy('unsaved');
    });
    await remove('stored', 'unsaved', 'plain');
    check('with a second tab open no original is deleted', (await have()) === 'stored,unsaved,plain', await have());
    const opens = await two.evaluate(async () => {
      const { A, S } = await T.mods(),
        o = [];
      for (const n of ['stored (copy)', 'unsaved (copy)']) {
        await A.libOpen(T.img(n));
        o.push(S.cur.name);
      }
      return o.join();
    });
    check('the copies made there open, the one it could not save too', opens === 'stored (copy),unsaved (copy)', opens);
    const told = await one.evaluate(async () => {
      T.fail('put', () => 'QuotaExceededError');
      await T.add('too much', false);
      await T.remove('room');
      const ok = await T.until(() => T.toasts.some(t => /Close the other tabs/.test(t)), 5000);
      T.mend();
      await T.remove('too much');
      return ok;
    });
    check('on a full disk it says that the other tab keeps the room of deleted photos', told);
    // the second tab is closed without having saved that copy; this tab never heard of the other one
    await two.close();
    const next = await one.evaluate(async () => {
      const { B, A } = await T.mods();
      await T.until(() => B.dropLayerBlobs(), 5000); // its lock is let go a moment later
      return A.last.layerClean;
    });
    check('once it is closed, those no stored photo uses go, and the copy’s stays', (await have()) === 'stored' && next.done, [await have(), next]);
    await load(one);
    const still = await one.evaluate(async () => {
      const { A, S } = await T.mods();
      await A.libOpen(T.img('stored (copy)'));
      return S.cur.name === 'stored (copy)' && !!(S.cur.src || S.cur.bitmap);
    });
    check('the copy opens after a reload', still);
    await one.evaluate(() => T.copy('stored (copy)').then(T.idle));
    await remove('stored (copy)');
    check('the original stays while a copy of the copy is left', (await have()) === 'stored', await have());
    await remove('stored (copy) (copy)');
    check('and goes with the last one', (await have()) === '', await have());
  },
  async 'orphaned originals'({ tab }) {
    const page = await tab();
    const r = await page.evaluate(async () => {
      const { B, L, S, LIB } = await T.mods(),
        blob = new Blob(['x']),
        key = (days, tail) => (Date.now() - days * 864e5).toString(36) + tail,
        old = key(3, 'orphan'),
        own = await T.add('mine', false),
        out = {};
      await T.idle();
      // a virtual copy that only storage knows of, whose first photo is gone
      const shared = key(9, 'shared'),
        rec = await T.disk('photos', own);
      await T.put('photos', { ...rec, id: key(8, 'copyof'), blob: shared, vcOf: shared });
      // a damaged record, which the Library does not show
      const broken = key(7, 'broken');
      await T.put('photos', { id: broken });
      const adding = key(5, 'adding');
      L.addingBlobs.add(adding);
      // a photo whose record is in memory only
      const waits = key(6, 'waiter');
      S.lib.push(Object.assign({}, T.img('mine'), { dbid: waits, lib: { ...T.img('mine').lib, blob: waits } }));
      const all = [old, old + '.hist', old + '.base', key(0.5, 'recent'), shared, broken, adding, waits, 'something-else', 'meta:other'];
      for (const k of all) await T.put('blobs', blob, k);
      const gone = async () => {
        const k = await T.keys('blobs');
        return all.filter(x => !k.includes(x));
      };
      T.fail('openCursor', () => 'UnknownError');
      out.unread = [await B.sweepLayerBlobs(true), (await gone()).length];
      T.mend();
      LIB.unread = true;
      out.early = [await B.sweepLayerBlobs(true), (await gone()).length];
      LIB.unread = false;
      out.n = await B.sweepLayerBlobs(true);
      out.gone = (await gone()).join() === [old, old + '.hist', old + '.base'].join();
      out.mine = (await T.keys('blobs')).includes(own);
      S.lib.pop();
      return out;
    });
    check('nothing is swept while the records cannot be read', r.unread[0] === null && !r.unread[1] && r.early[0] === null && !r.early[1], r);
    check('an old orphan goes with its history and base photo, and nothing else does', r.n === 3 && r.gone && r.mine, r);
    // the sweep runs between a new photo's original and its record
    const cut = await page.evaluate(async () => {
      const { B } = await T.mods(),
        now = Date.now;
      /** @type {Promise<any> | null} */
      let sweep = null;
      Date.now = () => now() - 5 * 864e5; // an id old enough for it to go
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...a) {
        const q = put.apply(this, a);
        if (this.name === 'blobs' && !sweep) {
          Date.now = now;
          sweep = B.sweepLayerBlobs(true); // reads after this write
        }
        return q;
      };
      const id = await T.add('during', false);
      IDBObjectStore.prototype.put = put;
      const n = await sweep;
      return { n, old: parseInt(id.slice(0, 8), 36) < now() - 4 * 864e5, blob: !!(await T.disk('blobs', id)), rec: !!(await T.disk('photos', id)) };
    });
    check('the original of a photo being added stays', cut.old && cut.n !== null && cut.blob && cut.rec, cut);
  },
  async 'a deletion that fails'({ tab }) {
    const page = await tab();
    const del = name =>
      page.evaluate(async name => {
        const { LIB } = await T.mods(),
          id = T.img(name).dbid;
        T.toasts.length = 0;
        await T.remove(name);
        await T.until(() => T.toasts.length, 3000);
        return { said: T.toasts.join('|'), note: LIB.note, id, rec: !!(await T.disk('photos', id)), blob: !!(await T.disk('blobs', id)) };
      }, name);
    await page.evaluate(async () => {
      await T.add('a', false);
      await T.add('b', false);
      await T.idle();
      T.fail('delete', () => 'UnknownError');
    });
    const r = await del('a');
    check('it does not say Deleted, and says the photo may be back', !/Deleted/.test(r.said) && /may be back/.test(r.said) && /may be back/.test(r.note), r);
    check('the photo is still whole on disk', r.rec && r.blob, r);
    await load(page);
    const back = await page.evaluate(() => window.__app.libOpen(T.img('a')).then(() => window.__app.S.cur.name));
    check('it is back after a reload, and opens', back === 'a', back);
    await page.evaluate(() => T.fail('delete', () => 'UnknownError'));
    const { id } = await del('b');
    const later = await page.evaluate(async id => {
      const { L, LIB } = await T.mods();
      T.mend();
      await L.libRetry(true);
      return { gone: !(await T.disk('photos', id)) && !LIB.note, blob: await T.until(async () => !(await T.disk('blobs', id)), 3000) };
    }, id);
    check('while the page is open it is tried again, and then the original goes too', later.gone && later.blob, later);
  },
  async 'a database that opens late'({ tab, plain }) {
    const old = await plain();
    // a tab with an older version of the page, which does not let go
    await old.evaluate(
      () =>
        new Promise((res, rej) => {
          const r = indexedDB.open('lumens-library', 2);
          r.onupgradeneeded = () => {
            r.result.createObjectStore('photos', { keyPath: 'id' }).put({ id: 'l0stored0old', name: 'stored', w: 30, h: 20, added: 5, P: {} });
            r.result.createObjectStore('blobs').put(new Blob(['x']), 'l0stored0old');
          };
          r.onsuccess = () => res(void (window.db = r.result));
          r.onerror = () => rej(r.error);
        }),
    );
    const page = await tab();
    const b = await page.evaluate(async () => {
      const { A, LIB } = await T.mods();
      A.openLibrary();
      const text = LIB.emptyEl.textContent;
      return { note: LIB.note, db: !!LIB.db, says: /cannot be shown/.test(text) && !/is empty/.test(text), toast: T.toasts.join('|') };
    });
    check('a blocked library says why, and does not look empty', !b.db && b.says && /Close that tab/.test(b.note) && /Close that tab/.test(b.toast), b);
    await page.evaluate(async () => {
      await T.add('meanwhile');
      T.edit('meanwhile', 1);
    });
    await old.evaluate(() => window.db.close());
    const r = await page.evaluate(async () => {
      const { A, LIB } = await T.mods(),
        ok = await T.until(() => LIB.db && !LIB.note && !LIB.failed.size && !LIB.saveT.size);
      const id = T.img('meanwhile').dbid;
      return {
        ok,
        names: A.lib()
          .map(i => i.name)
          .join(),
        stored: (await T.disk('photos', id))?.P.exposure === 1 && !!(await T.disk('blobs', id)),
        records: (await T.keys('photos')).length,
        cur: A.S.cur.name,
      };
    });
    const ok = r.ok && r.names === 'meanwhile,stored' && r.stored && r.records === 2 && r.cur === 'meanwhile';
    check('when it opens, its photos appear and the one added meanwhile is stored', ok, r);
  },
  async 'a database that opens after the time limit'({ tab }) {
    const page = await tab();
    await page.evaluate(() => T.add('a', false).then(T.idle));
    await page.addInitScript(() => {
      // its answer is held back until window.go()
      const d = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess');
      Object.defineProperty(IDBRequest.prototype, 'onsuccess', {
        configurable: true,
        get: d.get,
        set(fn) {
          const hold = this instanceof IDBOpenDBRequest && !window.go;
          d.set.call(this, hold ? e => (window.go = () => fn.call(this, e)) : fn);
        },
      });
    });
    await load(page);
    const r = await page.evaluate(async () => {
      const { A, LIB } = await T.mods(),
        slow = [LIB.shut, A.lib().length, /taking long/.test(LIB.note)];
      window.go();
      return { slow, late: await T.until(() => T.img('a') && !LIB.note && LIB.db) };
    });
    check('a slow library says so, and is used when it opens', r.slow.join() === 'slow,0,true' && r.late, r);
  },
  async 'a database that cannot be opened'({ tab }) {
    const page = await tab();
    await page.evaluate(() => T.add('a', false).then(T.idle));
    await page.addInitScript(() => {
      const open = IDBFactory.prototype.open;
      window.failing = true;
      IDBFactory.prototype.open = function (...a) {
        if (window.failing) throw new DOMException('made to fail', 'UnknownError');
        return open.apply(this, a);
      };
    });
    await load(page);
    const r = await page.evaluate(async () => {
      const { A, L, LIB } = await T.mods(),
        out = { first: [LIB.shut, LIB.note, A.lib().length, A.FOLD.roots.length] };
      await T.add('b', false);
      window.failing = false;
      await L.libRetry();
      out.ok = await T.until(() => !LIB.note && T.img('a') && !LIB.failed.size, 5000);
      out.stored = (await T.keys('photos')).length;
      return out;
    });
    check('it says so, and is tried again', r.first[0] === 'error' && /could not be opened/.test(r.first[1]) && !r.first[2] && !r.first[3] && r.ok, r);
    check('a photo added meanwhile is stored', r.stored === 2, r.stored);
    await load(page);
    const gone = await page.evaluate(async () => {
      const { A, L, LIB } = await T.mods();
      for (let i = 0; i < 2; i++) await L.libRetry();
      await A.linkServer();
      return [LIB.shut, LIB.unread, A.FOLD.roots.length, LIB.note];
    });
    check('after three times the page goes on in memory, with the folders', gone.slice(0, 3).join() === 'gone,false,1', gone);
  },
  async 'no database at all'({ tab }) {
    const page = await tab(() => Object.defineProperty(window, 'indexedDB', { value: undefined }));
    const r = await page.evaluate(async () => {
      const { A, LIB } = await T.mods(),
        out = { said: T.toasts.join('|') };
      await T.add('a');
      T.edit('a', 1);
      await T.until(() => !LIB.saveT.size);
      const I = A.S.cur;
      out.note = LIB.note;
      A.selectImage(0);
      A.libUnload(I);
      await A.libOpen(I);
      out.opens = [A.S.cur === I, A.P.exposure];
      T.toasts.length = 0;
      await T.remove('a');
      out.del = [A.lib().length, T.toasts.includes('Deleted'), LIB.memRecs.size, LIB.memBlobs.size];
      return out;
    });
    check(
      'the Library works in memory and says so, without a message',
      /kept until you close the page/.test(r.note) && !r.said && r.opens.join() === 'true,1',
      r,
    );
    check('and a photo can be deleted', r.del.join() === '0,true,0,0', r.del);
  },
  async 'a connection that ends'({ tab, plain }) {
    const page = await tab();
    const r = await page.evaluate(async () => {
      const { L, LIB } = await T.mods(),
        id = await T.add('a');
      await T.idle();
      LIB.db.close(); // no event says so
      T.edit('a', 1);
      const back = await T.until(async () => LIB.db && !LIB.saveT.size && !LIB.failed.size && (await T.disk('photos', id)).P.exposure === 1);
      LIB.db.onclose(new Event('close'));
      return { back, got: [!!LIB.db, !!(await L.dbGet('blobs', id)), LIB.note] };
    });
    check('it is opened again, and the edit made meanwhile is stored', r.back && r.got.join() === 'false,true,', r);
    const other = await plain();
    await page.evaluate(() => T.edit('a', 2)); // not saved yet
    const v = await other.evaluate(
      () =>
        new Promise((res, rej) => {
          const r = indexedDB.open('lumens-library', 9);
          r.onblocked = () => rej(new Error('blocked'));
          r.onerror = () => rej(r.error);
          r.onsuccess = () => {
            const q = r.result.transaction('photos').objectStore('photos').getAll();
            q.onsuccess = () => res(q.result[0].P.exposure);
          };
        }),
    );
    check('a newer version is not blocked, and finds the edit that was waiting', v === 2, String(v));
    const n = await page.evaluate(async () => {
      const { LIB } = await T.mods();
      await T.until(() => LIB.shut);
      return [LIB.shut, LIB.note];
    });
    check('and this tab says to reload', n[0] === 'newer' && /Reload/.test(n[1]), n);
  },
  async 'a history asked for while the connection is away'({ tab }) {
    const page = await tab();
    const id = await page.evaluate(async () => {
      const { A } = await T.mods(),
        H = await import('/js/app/hist-store.js'),
        id = await T.add('a');
      A.P.exposure = 1;
      A.commit('Before');
      await H.histSave(T.img('a'), true);
      await T.add('b'); // the next start opens this one
      await T.idle();
      return id;
    });
    await load(page);
    const r = await page.evaluate(async id => {
      const { LIB } = await T.mods(),
        H = await import('/js/app/hist-store.js'),
        { pushStep } = await import('/js/app/history.js'),
        img = T.img('a');
      LIB.db.onclose(new Event('close'));
      const away = !LIB.db,
        loaded = H.histIn(img),
        ready = await H.histReady(img); // as an edit of many photos does, for one that is not open
      pushStep(img, 'New');
      await H.histSave(img, true);
      await T.until(() => LIB.db && !LIB.failed.size);
      await H.histSave(img, true);
      return { away, loaded, ready, steps: JSON.parse(await H.histText(await T.disk('blobs', id + '.hist'))).map(h => h.label) };
    }, id);
    check(
      'the stored steps are read once it is back, and a new one goes on top of them',
      r.away && !r.loaded && r.ready && r.steps.includes('Before') && r.steps.at(-1) === 'New',
      r,
    );
  },
  async 'a library that cannot be read'({ tab }) {
    const page = await tab();
    await page.evaluate(async () => {
      await T.add('a', false);
      await T.add('b', false);
      await T.idle();
    });
    await page.addInitScript(() => {
      window.failing = true;
      for (const m of ['getAll', 'getAllKeys']) T.fail(m, s => window.failing && s === 'photos' && 'UnknownError');
    });
    await load(page);
    const r = await page.evaluate(async () => {
      const { A, L, LIB } = await T.mods();
      const out = { note: LIB.note, n: A.lib().length, unread: LIB.unread, roots: A.FOLD.roots.length };
      window.failing = false;
      await L.libRetry();
      out.names = A.lib()
        .map(i => i.name)
        .sort()
        .join();
      out.after = [LIB.note, LIB.unread];
      return out;
    });
    check('it says so instead of looking empty, and lists no folder yet', /could not be read/.test(r.note) && !r.n && r.unread && !r.roots, r);
    check('and is read when it can be', r.names === 'a,b' && r.after.join() === ',false', r);
    // too much for one answer, and one of them damaged
    await page.addInitScript(() => {
      window.failing = false;
      T.fail('getAll', s => s === 'photos' && 'UnknownError');
      let n = 0;
      T.fail('get', s => s === 'photos' && !n++ && 'UnknownError');
    });
    await load(page);
    const one = await page.evaluate(async () => {
      const { A, LIB } = await T.mods();
      return [A.lib().length, LIB.unread, LIB.note];
    });
    check('one unreadable photo is told of, and the others are shown', one[0] === 1 && one[1] === false && /^One of your stored/.test(one[2]), one);
  },
  async 'the old database'({ tab, plain }) {
    const p = await plain();
    await p.evaluate(
      () =>
        new Promise((res, rej) => {
          const r = indexedDB.open('safelight-library', 1);
          r.onupgradeneeded = () => {
            const ph = r.result.createObjectStore('photos', { keyPath: 'id' }),
              bl = r.result.createObjectStore('blobs');
            for (const id of ['k0old0first', 'k0old0second']) {
              ph.put({ id, name: id.slice(6), w: 30, h: 20, added: 5, rating: 1, P: {} });
              bl.put(new Blob([id]), id);
            }
          };
          r.onsuccess = () => {
            r.result.close();
            res(0);
          };
          r.onerror = () => rej(r.error);
        }),
    );
    // the copy is aborted the first time
    const page = await tab(() => {
      if (!/^http/.test(location.href) || localStorage.getItem('test.tried')) return;
      localStorage.setItem('test.tried', '1');
      T.fail('put', (s, v) => v && v.id === 'k0old0second' && 'abort');
    });
    const names = () =>
      page.evaluate(() =>
        window.__app
          .lib()
          .map(i => i.name + i.lib.rating)
          .sort()
          .join(),
      );
    const said = await page.evaluate(() => T.toasts.join('|'));
    check('a copy that fails is all or nothing, and is said', (await names()) === '' && /earlier version/.test(said), [await names(), said]);
    await page.evaluate(() => T.add('new', false).then(T.idle));
    await load(page);
    check('it is made at the next start', (await names()) === 'first1,new0,second1', await names());
    await page.evaluate(async () => {
      const { L } = await T.mods();
      T.img('second').lib.rating = 4;
      await L.libSave(T.img('second'), true);
      await T.remove('first');
    });
    await load(page);
    check('and only once: a deleted photo stays away, and an edit stays', (await names()) === 'new0,second4', await names());
  },
  async 'keeping the library'({ tab }) {
    const page = await tab(() => {
      window.asked = 0;
      if (!/^http/.test(location.href)) return;
      StorageManager.prototype.persisted = async () => false;
      StorageManager.prototype.persist = async () => (window.asked++, Promise.reject(new Error('no')));
    });
    const asked = () => page.evaluate(() => window.asked);
    const n = [await asked()];
    await page.evaluate(async () => {
      await T.add('a', false);
      await T.add('b', false);
    });
    n.push(await asked());
    await load(page);
    await page.evaluate(() => T.add('c', false));
    n.push(await asked());
    check('the browser is asked to keep it once, after the first photo is added', n.join() === '0,1,0', n);
  },
};

const PHOTOS = tmpDir('vignette-storage-'),
  EXPORTS = tmpDir('vignette-storage-out-');
const srv = await startServer({ port: PORT, photos: PHOTOS, exports: EXPORTS });
try {
  for (const b of which.length ? which : ['chromium', 'firefox']) {
    current = b;
    browser = await launch(b);
    try {
      for (const [name, fn] of Object.entries(cases)) {
        if (only && !name.includes(only)) continue;
        console.log('-- ' + name);
        try {
          await fresh(fn);
        } catch (e) {
          check(name + ' ran', false, String((e && e.stack) || e));
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await srv.stop();
  fs.rmSync(PHOTOS, { recursive: true, force: true });
  fs.rmSync(EXPORTS, { recursive: true, force: true });
}
const bad = results.filter(r => !r).length;
console.log(bad ? bad + ' of ' + results.length + ' checks failed' : 'All ' + results.length + ' checks passed');
process.exit(bad ? 1 : 0);
