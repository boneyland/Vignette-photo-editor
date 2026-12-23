// A large library stays light: masks are stored deflated and read when a photo is opened, a rescan or a key changes only the tiles that
// differ, Compare lets go of its previews, and an edit of many photos of their histories. A mask must never be lost on the way.
// usage: node tests/library-scale.mjs [chromium|firefox]   (PORT=… picks another port; CHROME=/FIREFOX= as in agent-e2e)
import { startServer, tmpDir } from './serve-helper.mjs';
import { chromium, firefox } from 'playwright';
import { CHROME_GL } from './chrome-gl.mjs';
import { exposeHooks } from './hooks.mjs';

const PORT = +process.env.PORT || 8080,
  ORIGIN = `http://localhost:${PORT}`,
  HEADED = !!process.env.HEADED;
const which = process.argv.slice(2).filter(a => /^(chromium|firefox)$/.test(a));
const results = [];
let current = '';
const check = (name, ok, info) => {
  results.push(!!ok);
  console.log((ok ? 'PASS ' : 'FAIL ') + '[' + current + '] ' + name + (info === undefined ? '' : '  ' + JSON.stringify(info)));
};
const launch = name =>
  name === 'chromium'
    ? chromium.launch({ headless: !HEADED, executablePath: process.env.CHROME || undefined, args: [...CHROME_GL] })
    : firefox.launch({
        headless: !HEADED,
        firefoxUserPrefs: { 'webgl.force-enabled': true },
        ...(process.env.FIREFOX ? { channel: 'moz-firefox', executablePath: process.env.FIREFOX } : {}),
      });

// in the page
function tools() {
  const T = (window.T = {
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    async until(fn, ms = 10000) {
      const t = performance.now();
      let v;
      while (!(v = await fn()) && performance.now() - t < ms) await T.sleep(50);
      return v;
    },
    mod: n => import('/js/' + n + '.js'),
    // On code from before masks were deflated these two do nothing, so that each check below passes or fails there by itself
    packOld: async () => (await T.mod('app/hist-store')).packOldMasks?.(),
    async wake(P) {
      const M = await T.mod('app/mask-px').catch(() => null);
      return M ? M.drawableP(P, async () => []) : P;
    },
    img: n => window.__app.lib().find(i => i.name === n),
    cur: n => (n === undefined ? window.__app.S.cur : T.img(n)),
    // a painted mask, another for each seed
    px(seed) {
      const N = window.__app.MASK_RES,
        a = new Uint8Array(N * N);
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) a[y * N + x] = Math.max(0, 255 - Math.hypot(x - 300 - seed * 9, y - 350) * 1.2);
      a[0] = seed;
      return a;
    },
    same: (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((v, i) => v === b[i]),
    async png(k, w = 64, h = 48) {
      const c = Object.assign(document.createElement('canvas'), { width: w, height: h }),
        x = c.getContext('2d');
      x.fillStyle = 'hsl(' + ((k * 47) % 360) + ' 60% 40%)';
      x.fillRect(0, 0, w, h);
      x.fillStyle = '#888';
      x.fillRect(4 + (k % 20), 8, 24, 24);
      return new Promise(r => c.toBlob(r, 'image/png'));
    },
    brush: (id, raster, more) => ({ id, type: 'brush', on: true, invert: false, opacity: 100, adj: { exposure: 1 }, raster, ...more }),
    // stored records, as the app reads them at the next start; `recipe(k)` with masks as they were stored before they were deflated
    async seed(n, recipe, more) {
      const L = await T.mod('app/library'),
        blobs = [];
      for (let k = 0; k < n; k++) blobs.push(await T.png(k));
      await L.libTx('blobs', 'readwrite', st => blobs.forEach((b, k) => st.put(b, 'seed' + k)));
      await L.libTx('photos', 'readwrite', st =>
        blobs.forEach((b, k) =>
          st.put({
            ...{ id: 'seed' + k, name: 'p' + k, w: 64, h: 48, rating: 0, flag: 0, label: '', albums: [], added: 1e12 - k, blob: 'seed' + k },
            ...{ thumb: b, thumb0: b, P: recipe ? recipe(k) : {}, snaps: [], v: 3, ...(more && more(k)) },
          }),
        ),
      );
    },
    rec: async n => (await T.mod('app/library')).libTx('photos', 'readonly', st => st.get(T.img(n).dbid)),
    // where the grid is once the tiles there are drawn
    async scroll(g, y) {
      g.scrollTop = y;
      await T.sleep(300);
      return g.scrollTop;
    },
    kinds: P => (P.masks || []).map(m => (m.raster instanceof Blob ? 'z' : m.raster instanceof Uint8Array ? 'a' : '-')).join(''),
    async leave(img, other) {
      await window.__app.libOpen(other);
      window.__app.libUnload(img);
    },
  });
}

async function fresh(browser, seed) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage(),
    errs = [];
  page.on('pageerror', e => errs.push(String((e && e.stack) || e)));
  await exposeHooks(page);
  await page.addInitScript(tools);
  const load = async () => {
    await page.goto(ORIGIN + '/?instant=1', { waitUntil: 'load' });
    await page.evaluate(() => window.__app.libReady());
  };
  await load();
  await page.evaluate(seed);
  await load();
  return { page, load, errs };
}

async function masks(browser) {
  // p0 to p3 hold two masks each; the second shares its pixels with a snapshot
  const { page, load, errs } = await fresh(browser, () =>
    window.T.seed(
      6,
      k => (k < 4 ? { exposure: 0.1, masks: [window.T.brush(1, window.T.px(k)), window.T.brush(2, window.T.px(k + 50), { op: 'add' })] } : {}),
      k => (k < 4 ? { snaps: [{ name: 'S', P: { masks: [window.T.brush(2, window.T.px(k + 50))] } }] } : {}),
    ),
  );
  const old = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app,
      L = await T.mod('app/library'),
      out = { read: T.kinds(T.img('p0').P) };
    // another tab rates p1 meanwhile
    await L.libTx('photos', 'readwrite', st => {
      const q = st.get('seed1');
      q.onsuccess = () => st.put({ ...q.result, rating: 5 });
    });
    await T.packOld();
    const r = await T.rec('p0');
    out.stored = T.kinds(r.P) + T.kinds(r.snaps[0].P);
    out.bytes = r.P.masks.reduce((n, m) => n + (m.raster.size || m.raster.length), 0);
    out.rated = (await T.rec('p1')).rating;
    out.memory = A.lib()
      .map(i => T.kinds(i.P))
      .join();
    // one array painted now, saved at once, as when the page is hidden: whole at first, deflated soon after, and not an edit
    await A.libOpen(T.img('p1'));
    A.P.masks[0].raster = T.px(90);
    await A.libSave(A.S.cur, true);
    out.now = T.same((await T.rec('p1')).P.masks[0].raster, T.px(90)) || T.kinds((await T.rec('p1')).P)[0] === 'z';
    out.soon = !!(await T.until(async () => T.kinds((await T.rec('p1')).P) === 'zz'));
    A.P.masks[0].raster = T.px(1);
    await A.libSave(A.S.cur, true);
    await T.until(async () => T.kinds((await T.rec('p1')).P) === 'zz');
    await A.libOpen(T.img('p4')); // the next start opens this one again
    return out;
  });
  check('records from before are read, and made small later', old.read === 'aa' && old.stored === 'zzz' && old.bytes < 200000, old);
  check('without writing over what another tab stored', old.rated === 5, old.rated);
  check('and the photos in memory hold the small ones too', old.memory === 'zz,zz,zz,zz,,', old.memory);
  check('a mask saved the moment it is painted is stored, and deflated soon after', old.now && old.soon, old);

  await load();
  const used = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app,
      H = await T.mod('app/hist-store'),
      out = {
        start: A.lib()
          .map(i => T.kinds(i.P))
          .join(),
      },
      [a, b, c, d, e, f] = [0, 1, 2, 3, 4, 5].map(k => T.img('p' + k)),
      holds = async (P, k, n = 2) => {
        const m = (await T.wake(P)).masks;
        return m.length === n && T.same(m[0].raster, T.px(k)) && (n < 2 || T.same(m[1].raster, T.px(k + 50)));
      };
    // everything that touches a photo that is not open
    A.libSetMeta([a], m => (m.rating = 3));
    A.applySync(e, [a, b], ['light', 'masks'], 'Synced');
    A.copySettings(['light', 'masks'], a);
    A.applySync({ P: A.S.clipP, name: 'copy' }, [f], ['light', 'masks'], 'Paste');
    out.notCarried = f.P.masks.length === 0; // painted masks belong to one photo
    A.openLibrary();
    A.setLibSelecting(true);
    A.LV.sel.add(b);
    A.renderLibFoot();
    document.querySelector('#lib-vc').click();
    A.setLibSelecting(false);
    const rows = await A.batchPreview(A.batchValidate({ ops: [{ op: 'adjust', photos: [1, 2], values: { exposure: 0.5 } }] }, 2), [c, d]);
    await A.batchApply(rows, 'batch');
    await A.batchUndo(); // at once, while the histories are being let go of
    out.undone = [c, d].map(i => i.P.exposure).join();
    await H.histFreeAll?.([]);
    await T.until(() => !A.LIB.jobs.length && !A.LIB.pumping);
    await T.sleep(900);
    out.closed = A.lib()
      .map(i => T.kinds(i.P))
      .join();
    out.px = [];
    for (const [i, k] of [
      [a, 0],
      [b, 1],
      [T.img('p1 (copy)'), 1],
      [c, 2],
      [d, 3],
    ])
      out.px.push(await holds(i.P, k));
    // the small picture of a cut-out, drawn from the deflated mask, is the one drawn from the open photo
    const P = structuredClone({ ...d.P, masks: [] });
    P.masks = [{ ...d.P.masks[0], adj: { ...d.P.masks[0].adj }, cut: true }];
    const pic = async () => (await A.libCanvas(d, P, 48)).getContext('2d').getImageData(0, 0, 48, 36).data;
    out.kind = T.kinds(P);
    const shut = await pic();
    out.cut = new Set(shut).size > 8;
    return out;
  });
  check('at the start no mask is inflated', used.start === 'zz,zz,zz,zz,,', used.start);
  check('Sync, Paste, a rating, a virtual copy, a batch and its undo keep the masks of photos that are not open', used.px.every(Boolean), used.px);
  check('a painted mask is not pasted onto another photo', used.notCarried);
  check('a batch is undone while its histories are let go of', used.undone === '0.1,0.1', used.undone);
  check('and afterwards the masks are small again', used.closed === 'zz,zz,zz,zz,zz,,', used.closed);
  check('a cut-out is drawn from its deflated mask', used.kind === 'z' && used.cut, used);

  await load();
  const opened = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app,
      out = { open: [], snap: [], hist: [], steps: [] };
    for (const [n, k] of [
      ['p0', 0],
      ['p1', 1],
      ['p1 (copy)', 1],
      ['p2', 2],
      ['p3', 3],
    ]) {
      await A.libOpen(T.img(n));
      const m = A.P.masks;
      out.open.push(m.length === 2 && T.same(m[0].raster, T.px(k)) && T.same(m[1].raster, T.px(k + 50)));
      const s = A.S.cur.snaps[0];
      if (s) out.snap.push(T.same(s.P.masks[0].raster, T.px(k + 50)));
      out.hist.push(A.S.cur.hist.every(h => h.P.masks.every(q => q.raster instanceof Uint8Array)));
      out.steps.push(A.S.cur.hist.map(h => h.label).join('+') + '@' + A.S.cur.hi);
    }
    A.undo();
    out.undo = T.kinds(A.P);
    // painted, closed at once and opened again
    A.P.masks[0].raster = T.px(77);
    A.commit('Painted');
    const d = A.S.cur;
    await T.leave(d, T.img('p4'));
    await T.until(() => T.kinds(d.P) === 'zz');
    out.rest = T.kinds(d.P) + d.hist.length;
    await A.libOpen(d);
    out.again = T.same(A.P.masks[0].raster, T.px(77)) && d.hist.at(-1).label === 'Painted' && d.hist.filter(h => h.label === 'Painted').length === 1;
    return out;
  });
  check(
    'after a reload each opens with its pixels, its snapshot too',
    opened.open.every(Boolean) && opened.snap.length === 4 && opened.snap.every(Boolean),
    opened,
  );
  check(
    'and so do the steps of its history, none of them twice',
    opened.hist.every(Boolean) && opened.steps[3].startsWith('From your library+batch') && opened.steps[3].endsWith('@0'),
    opened.steps,
  );
  check('a mask painted, closed and opened again is the painted one', opened.rest === 'zz1' && opened.again, opened);

  // a damaged mask costs that mask only
  await page.evaluate(async () => {
    const L = await window.T.mod('app/library');
    await window.T.sleep(900);
    await L.libTx('photos', 'readwrite', st => {
      const q = st.get('seed2');
      q.onsuccess = () => {
        q.result.P.masks[0].raster = new Blob([new Uint8Array(500).fill(255)]);
        st.put(q.result);
      };
    });
    await L.libTx('blobs', 'readwrite', st => st.delete('seed2.hist'));
  });
  await load();
  const bad = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app;
    const c = T.img('p2');
    await A.libOpen(c);
    const m = A.P.masks;
    return {
      n: A.lib().length,
      cur: A.S.cur === c,
      empty: m[0].raster.every(v => v === 0),
      other: T.same(m[1].raster, T.px(52)),
      said: document.querySelector('#toast').textContent,
    };
  });
  check(
    'a damaged mask is empty, and the photo, its other mask and the library are there',
    bad.n === 7 && bad.cur && bad.empty && bad.other && /mask/.test(bad.said),
    bad,
  );
  check('masks: no page errors', !errs.length, errs);
  await page.context().close();
}

// A save in the middle of a brush stroke stores the mask as it is then, and the next one the rest of the stroke
async function strokes(browser) {
  const { page, load, errs } = await fresh(browser, () => window.T.seed(2, () => ({ masks: [window.T.brush(1, window.T.px(1))] })));
  for (const [k, tool] of ['brush', 'paint'].entries()) {
    const at = await page.evaluate(
      async ([k, tool]) => {
        const T = window.T,
          A = window.__app;
        await A.libOpen(T.img('p' + k));
        A.S.sel = 0;
        (await T.mod('ui/masks')).setTool(tool);
        T.sum = P => P.masks.map(m => (m.raster instanceof Uint8Array ? m.raster.reduce((n, v) => n + v, 0) : 0)).join();
        T.stored = async () => T.wake((await T.rec('p' + k)).P);
        const r = document.querySelector('#view').getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      },
      [k, tool],
    );
    // saved, and the small copy made of what is there by then
    const save = () =>
      page.evaluate(async () => {
        const T = window.T,
          A = window.__app;
        await A.libSave(A.S.cur, true);
        await T.until(async () => !/a/.test(T.kinds((await T.rec(A.S.cur.name)).P)), 5000);
        return [T.sum(A.P), T.sum(await T.stored())];
      });
    const none = await page.evaluate(() => window.T.sum(window.__app.P));
    await page.mouse.move(at[0] - 90, at[1]);
    await page.mouse.down();
    await page.mouse.move(at[0] - 30, at[1] + 40, { steps: 6 });
    const half = await save();
    await page.mouse.move(at[0] + 90, at[1] - 60, { steps: 12 });
    await page.mouse.up();
    const whole = await save();
    check(tool + ': a save during a stroke stores it so far', half[0] !== none && half[1] === half[0], { none, half });
    check(tool + ': and one after it stores all of it', whole[0] !== half[0] && whole[1] === whole[0], { half, whole });
    await page.evaluate(async () => (await window.T.mod('app/hist-store')).histSave(window.__app.S.cur, true));
    await load();
    const back = await page.evaluate(async k => {
      const T = window.T,
        A = window.__app;
      T.sum = P => P.masks.map(m => m.raster.reduce((n, v) => n + v, 0)).join();
      await A.libOpen(T.img('p' + k));
      const now = T.sum(A.P);
      A.undo();
      const undone = T.sum(A.P);
      A.redo();
      return { now, undone, redone: T.sum(A.P) };
    }, k);
    check(tool + ': it is there after a reload, and undo and redo take all of it', back.now === whole[0] && back.undone === none && back.redone === back.now, {
      whole: whole[0],
      none,
      back,
    });
  }
  check('strokes: no page errors', !errs.length, errs);
  await page.context().close();
}

// Stored bytes that cannot be read now, but may be the next time: nothing is written over them. All of it is about deflated
// masks, so on code from before those there is nothing to judge, and the section fails as a whole
async function unread(browser) {
  const { page, load, errs } = await fresh(browser, () =>
    window.T.seed(8, k => (k < 7 ? { exposure: 0.1, masks: [window.T.brush(1, window.T.px(k)), window.T.brush(2, window.T.px(k + 50), { op: 'add' })] } : {})),
  );
  await page.evaluate(async () => {
    const T = window.T,
      A = window.__app;
    await T.packOld();
    await A.libOpen(T.img('p7')); // the next start opens this one
    // each has a stored history
    (await T.mod('ui/library-bar')).libQuick(
      [0, 1, 2, 3, 4, 5, 6].map(k => T.img('p' + k)),
      t => (t.contrast = 10),
      'Before',
    );
    await (await T.mod('app/hist-store')).histFreeAll([]);
    await T.until(() => !A.LIB.saveT.size);
    await T.sleep(300);
  });
  await load();
  const r = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app,
      L = await T.mod('app/library'),
      H = await T.mod('app/hist-store'),
      B = await T.mod('ui/library-bar'),
      [a, b, c, d, e, f, g] = [0, 1, 2, 3, 4, 5, 6].map(k => T.img('p' + k)),
      out = {},
      fault = () => {
        throw new DOMException('The requested file could not be read', 'NotReadableError');
      },
      said = () => document.querySelector('#toast').textContent,
      whole = (P, k) => T.kinds(P) === 'aa' && T.same(P.masks[0].raster, T.px(k)) && T.same(P.masks[1].raster, T.px(k + 50)),
      labels = async i => JSON.parse(await H.histText(await A.dbGet('blobs', i.dbid + '.hist'))).map(h => h.label),
      steps = i => i.hist.map(h => h.label);
    // a Blob that fails once: the record has another of the same pixels
    const sig = L.recipeSig(a.P);
    let n = 0;
    a.P.masks[0].raster.stream = function () {
      return n++ ? Blob.prototype.stream.call(this) : fault();
    };
    await A.libOpen(a);
    out.once = { n, cur: A.S.cur === a, px: whole(A.P, 0), same: L.recipeSig(A.P) === sig, steps: steps(a) };
    await A.libSave(a, true);
    await A.libOpen(T.img('p7'));

    // one whose record was painted on in another tab: those pixels are not taken for these
    await L.libTx('photos', 'readwrite', st => {
      const q = st.get(g.dbid);
      q.onsuccess = () => {
        q.result.P.masks[0].raster = new Blob([new Uint8Array(g.P.masks[0].raster.size + 1)]);
        st.put(q.result);
      };
    });
    g.P.masks[0].raster.stream = fault;
    await A.libOpen(g);
    out.other = { cur: A.S.cur === g, kinds: T.kinds(g.P) };

    // and Blobs that fail always, in the record too
    const real = Blob.prototype.stream,
      broken = new Set();
    for (const i of [b, c, d, e]) for (const m of i.P.masks) broken.add(m.raster.size);
    Blob.prototype.stream = function () {
      return broken.has(this.size) ? fault() : real.call(this);
    };
    await A.libOpen(b);
    out.shut = { cur: A.S.cur === b, loaded: !!(b.src || b.bitmap), said: said(), kinds: T.kinds(b.P) };
    // a rating, a bulk edit, a batch and its undo, and Reset, meanwhile
    A.libSetMeta([b, c], m => (m.rating = 4));
    B.libQuick([b, c], t => (t.contrast = 20), 'Meanwhile');
    const rows = await A.batchPreview(A.batchValidate({ ops: [{ op: 'set', photos: [1], values: { exposure: 0.5 } }] }, 1), [d]);
    await A.batchApply(rows, 'batch');
    out.undo = await Promise.race([A.batchUndo().then(() => said()), T.sleep(5000).then(() => 'stuck')]);
    (await T.mod('ui/photo-menu')).resetMany([e]);
    document.querySelector('#lib-reset-go').click();
    await T.until(() => !document.querySelector('#lib-reset-go'), 5000);
    out.reset = { said: said(), masks: e.P.masks.length };
    await H.histFreeAll([]);
    for (const i of [b, c, d, e]) await A.libSave(i, true);
    out.kept = [b, c, d, e].map(i => T.kinds(i.P)).join();
    out.stored = [];
    for (const i of [b, c, d, e]) out.stored.push(T.kinds((await T.rec(i.name)).P) + (await A.dbGet('blobs', i.dbid + '.hist')).ras.length);
    out.steps = steps(b);
    // the fault is gone, with no reload between
    Blob.prototype.stream = real;
    out.disk = await labels(b);
    await A.libOpen(b);
    out.after = { cur: A.S.cur === b, px: whole(A.P, 1), steps: steps(b) };

    // a history that cannot be read: the photo opens, and the stored steps are not written over
    const h = await A.dbGet('blobs', f.dbid + '.hist');
    Blob.prototype.stream = function () {
      return this.size === h.steps.size ? fault() : real.call(this);
    };
    await A.libOpen(f);
    out.hist = { cur: A.S.cur === f, px: whole(A.P, 5) };
    A.P.exposure = 1;
    A.commit('New');
    await H.histSave(f, true);
    Blob.prototype.stream = real;
    out.hist.disk = await labels(f);
    await H.histSave(f, true);
    out.hist.then = await labels(f);
    await A.libOpen(T.img('p7'));
    await T.until(() => !A.LIB.saveT.size);
    await T.sleep(900);
    return out;
  });
  check(
    'a mask that could not be read once comes from the record, and is no edit',
    r.once.n && r.once.cur && r.once.px && r.once.same && r.once.steps.includes('Before'),
    r.once,
  );
  check('but not from one painted on since', !r.other.cur && r.other.kinds === 'zz', r.other);
  check(
    'a photo whose masks cannot be read is not opened, with a message, and keeps them',
    !r.shut.cur && !r.shut.loaded && /could not be read/.test(r.shut.said) && r.shut.kinds === 'zz',
    r.shut,
  );
  check('a bulk edit, a batch, its undo and Reset leave the masks too, here and stored', r.kept === 'zz,zz,zz,zz' && r.stored.every(s => s === 'zz2'), r);
  check(
    'the undo and Reset say what they left',
    /Could not be read just now.*p3/.test(r.undo) && /Could not be read just now.*p4/.test(r.reset.said) && r.reset.masks === 2,
    [r.undo, r.reset],
  );
  check(
    'the stored steps are not written over, and the new ones join them once they can be read',
    r.steps.includes('Meanwhile') && r.disk.includes('Before') && r.after.cur && r.after.px && ['Before', 'Meanwhile'].every(l => r.after.steps.includes(l)),
    [r.steps, r.disk, r.after],
  );
  check(
    'with only the history out of reach the photo opens, and its steps join the stored ones later',
    r.hist.cur && r.hist.px && r.hist.disk.join() === r.hist.then.slice(0, -1).join() && r.hist.disk.includes('Before') && r.hist.then.at(-1) === 'New',
    r.hist,
  );
  await load();
  const later = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app,
      out = [];
    for (const k of [0, 1, 2, 3, 4, 5]) {
      await A.libOpen(T.img('p' + k));
      const m = A.P.masks;
      out.push(A.S.cur === T.img('p' + k) && m.length === 2 && T.same(m[0].raster, T.px(k)) && T.same(m[1].raster, T.px(k + 50)));
    }
    return { px: out, rating: T.img('p2').lib.rating, contrast: T.img('p2').P.contrast };
  });
  check('after a reload with the fault gone every mask is there, and the edits', later.px.every(Boolean) && later.rating === 4 && later.contrast === 20, later);
  check('unread: no page errors', !errs.length, errs);
  await page.context().close();
}

async function grid(browser) {
  const { page, errs } = await fresh(browser, () => window.T.seed(300, null, k => ({ flag: 1, rating: k % 5 })));
  const keys = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app,
      out = {};
    A.LV.filter = 'picks';
    A.openLibrary();
    const g = A.LIB.grid,
      tiles = () => [...g.querySelectorAll('.ltile')],
      order = async () =>
        (await T.mod('ui/library'))
          .libFiltered()
          .map(i => i.name)
          .join() ===
        tiles()
          .map(t => t._img.name)
          .join();
    T.key = k => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    await T.until(() => tiles().length === 300);
    out.first = await order();
    out.y1 = await T.scroll(g, 1500);
    const all = tiles();
    all.forEach((t, i) => (t._n = i));
    const kept = () => tiles().filter(t => t._n >= 0).length,
      at = i => all[i].querySelector('.lopen').focus({ preventScroll: true });
    // the first that is wholly in sight: a key is for a photo that can be seen
    const seen = () => tiles().findIndex(t => t.getBoundingClientRect().top >= g.getBoundingClientRect().top),
      n = seen();
    at(n);
    T.key('x');
    out.reject = { n: tiles().length, kept: kept(), top: g.scrollTop, focus: document.activeElement === all[n + 1].querySelector('.lopen') };
    const end = await T.scroll(g, 1e6);
    at(299);
    T.key('x');
    out.last = { n: tiles().length, kept: kept(), moved: Math.abs(g.scrollTop - end), focus: document.activeElement === all[298].querySelector('.lopen') };
    // ordered by rating, a rated photo moves, and the others stay
    A.LV.sort = 'rating';
    A.renderLibrary();
    out.sorted = { ok: await order(), kept: kept(), top: g.scrollTop };
    out.y2 = await T.scroll(g, 1200);
    const box = tiles().map(t => t.getBoundingClientRect());
    out.square = box.every(b => Math.abs(b.width - b.height) < 0.1 && Math.abs(b.width - box[0].width) < 0.1) && box[0].width > 170; // also those not drawn yet
    const moves = [],
      ob = new MutationObserver(l => moves.push(...l.flatMap(r => [...r.addedNodes]))),
      t = tiles()[seen()];
    const keep = g.scrollTop;
    ob.observe(g, { childList: true });
    t.querySelector('.lopen').focus({ preventScroll: true });
    T.key('5');
    await T.sleep(50);
    out.up = {
      i: tiles().indexOf(t) === 0,
      moved: moves.length,
      focus: document.activeElement === t.querySelector('.lopen'),
      top: g.scrollTop - keep,
      ok: await order(),
    };
    moves.length = 0;
    // it is the first one now, out of sight: scrolled to
    const up = await T.scroll(g, t.offsetTop - 100);
    T.key('0');
    await T.sleep(50);
    out.down = {
      i: tiles().indexOf(t) > 230,
      moved: moves.length,
      focus: document.activeElement === t.querySelector('.lopen'),
      top: g.scrollTop - up,
      ok: await order(),
    };
    ob.disconnect();
    // a photo again: the tiles come back in order, in slices
    A.LV.filter = 'rejected';
    A.renderLibrary();
    out.two = tiles().length;
    A.LV.filter = 'all';
    A.renderLibrary();
    await T.until(() => tiles().length === 298);
    out.back = await order();
    // the first of two goes behind 296 others that are not there yet: put back some slices later, it has the focus again, also if the
    // library is drawn again meanwhile, but not if the person went elsewhere
    out.wait = [];
    for (const then of ['', 'draw', 'leave']) {
      A.LV.filter = 'rejected';
      A.LV.sort = 'name';
      A.renderLibrary();
      const two = tiles();
      if (two.length < 2) {
        out.wait.push(false); // on older code the keys above lost the focus, and rejected fewer
        continue;
      }
      const [x, y] = [two[0]._img, two[1]._img],
        was = [x, y].map(i => [i.name, i.lib.added]);
      two[0].querySelector('.lopen').focus({ preventScroll: true });
      x.lib.added = 0;
      y.lib.added = 2e12;
      A.LV.filter = 'all';
      A.LV.sort = 'added';
      A.renderLibrary();
      const lost = !two[0].isConnected;
      if (then === 'draw') A.renderLibrary();
      if (then === 'leave') A.LIB.filEl.querySelector('button').focus();
      await T.until(() => tiles().length === 298 && two[0].isConnected);
      await T.sleep(60);
      out.wait.push(lost && document.activeElement === (then === 'leave' ? A.LIB.filEl.querySelector('button') : two[0].querySelector('.lopen')));
      x.lib.added = was[0][1];
      y.lib.added = was[1][1];
    }
    A.LV.sort = 'rating';
    A.LV.filter = 'rejected';
    A.renderLibrary();
    tiles()[0].querySelector('.lopen').focus({ preventScroll: true });
    T.key('u');
    T.key('u');
    out.none = { n: tiles().length, on: document.activeElement.className, note: A.LIB.emptyEl.textContent };
    A.LV.filter = 'all';
    A.LV.sort = 'added';
    A.renderLibrary();
    await T.until(() => tiles().length === 300);
    return out;
  });
  check('300 photos are drawn in order', keys.first && keys.back && keys.two === 2, keys);
  check(
    'a key that takes a photo out of the filter leaves the other tiles, the scroll and the focus',
    keys.reject.n === 299 && keys.reject.kept === 299 && keys.reject.top === keys.y1 && keys.reject.focus,
    keys.reject,
  );
  check(
    'from the last tile the focus goes to the one before',
    keys.last.n === 298 && keys.last.kept === 298 && keys.last.moved < 250 && keys.last.focus,
    keys.last,
  );
  check('another order moves the tiles and is seen from its top', keys.sorted.ok && keys.sorted.kept === 298 && keys.sorted.top === 0, keys.sorted);
  check('a tile has its size before it is drawn', keys.square && keys.y1 === 1500 && keys.y2 === 1200, [keys.square, keys.y1, keys.y2]);
  check(
    'a new rating moves one tile, up or down, with its focus',
    [keys.up, keys.down].every(u => u.i && u.moved === 1 && u.focus && u.top === 0 && u.ok),
    [keys.up, keys.down],
  );
  check('a tile put back some slices later has its focus again, unless something else was focused', keys.wait.every(Boolean), keys.wait);
  check(
    'with the last one gone the focus is on the filter',
    keys.none.n === 0 && /lchip on/.test(keys.none.on) && /Nothing matches/.test(keys.none.note),
    keys.none,
  );

  // the drag box measures the tiles again when they change under it
  const box = await page.evaluate(() => {
    window.__app.LIB.grid.scrollTop = 0;
    const r = [...document.querySelectorAll('.ltile')].slice(0, 2).map(t => t.getBoundingClientRect());
    return { x: r[0].x + 30, y: r[0].y + 30, x2: r[1].x + 40, y2: r[1].y + 60 };
  });
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x2, box.y2, { steps: 4 });
  await page.evaluate(async () => {
    const T = window.T,
      A = window.__app;
    T.img('p0').lib.added = 1; // to the end: p1 and p2 are first now, and there are as many tiles
    A.renderLibrary();
    await T.sleep(50);
  });
  await page.mouse.move(box.x2 + 2, box.y2 + 2);
  await page.mouse.up();
  const sel = await page.evaluate(() =>
    [...window.__app.LV.sel]
      .map(i => i.name)
      .sort()
      .join(),
  );
  check('a drag selects what is under the box now', sel === 'p1,p2', sel);

  const scan = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app,
      out = {},
      small = await T.png(1),
      names = Array.from({ length: 240 }, (_, i) => 'f' + String(i).padStart(3, '0') + '.png'),
      side = new Map(),
      entry = name => ({
        kind: 'file',
        name,
        getFile: async () => (side.has(name) ? new File([side.get(name)], name) : new File([small], name, { type: 'image/png' })),
      }),
      dir = {
        kind: 'directory',
        name: 'many',
        values: async function* () {
          for (const n of [...names, ...side.keys()]) yield entry(n);
        },
        getFileHandle: async n => entry(n),
        queryPermission: async () => 'granted',
      };
    A.setLibSelecting(false);
    // the handle cannot be stored, as it has functions: not what this is about
    await A.linkHandle(dir);
    const root = A.FOLD.roots.find(r => r.name === 'many'),
      g = A.LIB.grid,
      tiles = () => [...g.querySelectorAll('.ltile')];
    A.LV.folder = { root: root.id, path: '' };
    A.LV.sort = 'name';
    A.renderLibrary();
    out.linked = await T.until(() => tiles().length === 240 && !A.FOLD.pumping && !A.FOLD.q.length);
    await T.sleep(1500);
    await T.until(() => !A.LIB.saveT.size);
    out.y = await T.scroll(g, 2000);
    const all = tiles();
    all.forEach((t, i) => (t._n = i));
    const open = all[90].querySelector('.lopen');
    open.focus({ preventScroll: true });
    const seen = [],
      writes = [],
      ob = new MutationObserver(l => seen.push(...l)),
      real = A.LIB.db.transaction,
      state = () => ({ top: g.scrollTop, focus: document.activeElement === open, kept: tiles().filter(t => t._n >= 0).length, n: tiles().length });
    ob.observe(g, { childList: true, subtree: true, attributes: true });
    A.LIB.db.transaction = function (s, mode, ...r) {
      if (mode === 'readwrite') writes.push(s);
      return real.call(this, s, mode, ...r);
    };
    await A.rescanRoot(root);
    await A.rescanRoot(root);
    await T.sleep(900);
    out.idle = { ...state(), changed: seen.filter(r => r.target !== g || r.type !== 'attributes').length, writes: writes.join() };
    delete A.LIB.db.transaction;
    ob.disconnect();
    // the sidebar's button keeps the focus too
    const row = [...document.querySelectorAll('.ls-root')].find(r => r.dataset.root === root.id);
    row.querySelector('.root').focus();
    await A.rescanRoot(root);
    out.side = document.activeElement.classList.contains('root') && document.activeElement.isConnected;
    open.focus({ preventScroll: true });
    // one gone, one new, one with a sidecar
    const gone = names.splice(5, 1);
    names.push('g.png');
    side.set('f090.png.vignette.json', JSON.stringify({ rating: 4, label: 'red', saved: new Date().toISOString() }));
    A.FOLD.side = 0;
    await A.rescanRoot(root);
    await T.sleep(300);
    out.some = { ...state(), miss: all[5].classList.contains('miss'), stars: all[90].querySelector('.lst')?.textContent, dot: !!all[90].querySelector('.llb') };
    names.push(...gone);
    await A.rescanRoot(root);
    out.again = { ...state(), miss: all[5].classList.contains('miss') };
    const { removeRoot } = await T.mod('ui/folders');
    await removeRoot(root);
    await T.until(() => tiles().length >= 300, 4000);
    out.unlinked = tiles().length;
    return out;
  });
  check(
    'a rescan that found nothing new changes no tile, writes nothing, and leaves the scroll and the focus',
    scan.idle.changed === 0 && !scan.idle.writes && scan.idle.top === scan.y && scan.idle.focus && scan.idle.kept === 240,
    scan.idle,
  );
  check('nor does it take the focus from the sidebar', scan.side);
  check(
    'one that did shows it, and leaves the rest',
    scan.some.top === scan.y && scan.some.focus && scan.some.kept === 240 && scan.some.n === 241 && scan.some.miss,
    scan.some,
  );
  check('a rating and a label from a sidecar show', scan.some.stars === '★★★★' && scan.some.dot, scan.some);
  check('a photo that came back shows as before', scan.again.n === 241 && !scan.again.miss && scan.again.focus, scan.again);
  check('an unlinked folder leaves the grid', scan.unlinked === 300, scan.unlinked);
  check('grid: no page errors', !errs.length, errs);
  await page.context().close();
}

async function bulk(browser) {
  const { page, load, errs } = await fresh(browser, () => window.T.seed(12));
  const r = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app,
      H = await T.mod('app/hist-store'),
      B = await T.mod('ui/library-bar'),
      out = {},
      list = Array.from({ length: 10 }, (_, k) => T.img('p' + k)),
      src = T.img('p11'),
      free = i => i.hist.length === 1 && !(H.histIn && H.histIn(i)),
      freed = () => T.until(() => list.every(free), 6000),
      labels = async i => {
        const v = await A.dbGet('blobs', i.dbid + '.hist');
        return v ? JSON.parse(await H.histText(v)).map(h => h.label) : [];
      };
    // how many histories are written at once
    let busy = 0,
      most = 0;
    const real = A.LIB.db.transaction;
    A.LIB.db.transaction = function (s, mode, ...a) {
      const tx = real.call(this, s, mode, ...a);
      if (s === 'blobs' && mode === 'readwrite') {
        most = Math.max(most, ++busy);
        tx.addEventListener('complete', () => busy--);
      }
      return tx;
    };
    src.P.exposure = 1;
    // a photo edited in this visit, with a mask whose keys are not in the order they are stored in
    await A.libOpen(list[0]);
    A.addMask('radial');
    A.commit('Mask');
    await T.leave(list[0], src);
    A.applySync(src, list, ['light'], 'Synced');
    out.sync = !!(await freed());
    await A.matchLook(src, list);
    out.match = !!(await freed());
    B.libQuick(list, t => (t.contrast = 10), 'Quick');
    out.quick = !!(await freed());
    out.steps = await Promise.all([list[0], list[5]].map(labels));
    out.most = most;
    delete A.LIB.db.transaction;
    const batch = async (v, name) =>
        A.batchApply(await A.batchPreview(A.batchValidate({ ops: [{ op: 'set', photos: [1, 2, 3], values: { exposure: v } }] }, 3), list.slice(0, 3)), name),
      exp = () =>
        list
          .slice(0, 3)
          .map(i => i.P.exposure)
          .join();
    out.before = exp();
    // near the cap of 80 steps
    for (let i = 0; i < 85; i++) A.applySync(src, [list[1]], ['light'], 'S' + i);
    await batch(2, 'one');
    out.batch = !!(await freed());
    out.cap = (await labels(list[1])).length;
    await batch(3, 'two');
    await freed();
    await A.libOpen(list[2]); // and one reopened meanwhile
    await T.leave(list[2], src);
    await A.batchUndo();
    out.mid = exp();
    out.undoFreed = !!(await freed());
    await A.batchUndo();
    out.after = exp();
    await freed();
    await A.libOpen(list[1]);
    out.open = A.S.cur.hist.length + '@' + A.S.cur.hi;
    await T.until(() => !A.LIB.saveT.size); // the records are written 0.6 s later
    return out;
  });
  check('Sync, Match look and Quick develop let go of the histories', r.sync && r.match && r.quick, r);
  // the next one, 'two batches are still undone in turn' and 'after a reload' hold on the old code too, by keeping every history in memory:
  // they are there for what letting go of them could break, not as a proof of the fix
  check(
    'once each step is stored',
    r.steps.every(s => ['Synced', 'Matched to p11', 'Quick'].every(l => s.filter(x => x === l).length === 1)) &&
      !r.steps[0].slice(1).includes('From your library'),
    r.steps,
  );
  check('one after another', r.most === 1, r.most);
  check('a batch and its undo do so too, at the most steps kept as well', r.batch && r.undoFreed && r.cap === 80, r);
  check('and two batches are still undone in turn', r.mid === '2,2,2' && r.after === r.before && r.before.split(',').length === 3, r);
  await load();
  const later = await page.evaluate(async () => {
    const A = window.__app;
    await A.libOpen(window.T.img('p0'));
    return { m: A.P.masks.length, labels: A.S.cur.hist.map(h => h.label) };
  });
  check('after a reload the steps are there to undo', later.m === 1 && later.labels.includes('Mask') && later.labels.includes('Quick'), later);
  check('bulk: no page errors', !errs.length, errs);
  await page.context().close();
}

async function compare(browser) {
  const { page, errs } = await fresh(browser, () => window.T.seed(9));
  const r = await page.evaluate(async () => {
    const T = window.T,
      A = window.__app,
      out = {},
      list = Array.from({ length: 8 }, (_, k) => T.img('p' + k)),
      cvs = new Set(), // every preview the page made
      made = document.createElement,
      held = () => [...cvs].filter(c => !c.isConnected && c.width >= 800).length,
      light = () => {
        const c = document.querySelector('.cmp-pane.sel canvas'),
          d = c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data;
        return d[0] + d[1] + d[2];
      },
      drawn = () => T.until(() => document.querySelector('.cmp-pane.sel canvas') && light() > 60 && light());
    await A.libOpen(T.img('p8'));
    document.createElement = function (n, ...a) {
      const e = made.call(document, n, ...a);
      if (n === 'canvas') cvs.add(e);
      return e;
    };
    // the same length of recipe, at the same place in the history
    list[0].P.exposure = 0.5;
    A.openCompare(list.slice(0, 2));
    const was = await drawn();
    A.closeCmp();
    list[0].P.exposure = 1.5;
    A.openCompare(list.slice(0, 2));
    out.light = [was, await drawn()];
    A.closeCmp();
    await T.sleep(600);
    out.closed = held();
    list.forEach(i => (i._sharp = undefined));
    A.openCompare(list);
    await drawn();
    for (let i = 0; i < 6; i++) {
      A.CVs().step(1);
      await T.sleep(250);
    }
    out.bound = held();
    out.shown = await T.until(() => A.CVs().st.badges, 8000).then(b => !!b);
    A.closeCmp();
    await T.sleep(300);
    out.after = held();
    // closed while the first preview is made, and while sharpness is measured, which takes a while for real originals
    const bitmap = window.createImageBitmap;
    window.createImageBitmap = async (...a) => {
      await T.sleep(150);
      return bitmap(...a);
    };
    for (const f of ['openCompare', 'openSurvey']) {
      list.forEach(i => (i._sharp = undefined));
      A[f](list);
      await T.sleep(0);
      A.closeCmp();
      await T.sleep(1200);
      A[f](list);
      await T.until(() => list.some(i => i._sharp));
      A.closeCmp();
      const n = list.filter(i => i._sharp).length;
      await T.sleep(1500);
      out[f] = { held: held(), more: list.filter(i => i._sharp).length - n };
    }
    window.createImageBitmap = bitmap;
    // a photo dropped while the sharpness is measured: the badges are of those left
    list.forEach(i => (i._sharp = undefined));
    A.openSurvey(list.slice(0, 4));
    A.CVs().drop(list[0]);
    await T.until(() => A.CVs().st.badges);
    await T.sleep(500);
    out.left = [...A.CVs().st.badges.keys()].map(i => i.name).join();
    A.closeCmp();
    // Claude's contact sheet: its small canvases go once it is made, and when it is given up half-way (there is no key here to send it with)
    const C = await T.mod('ui/cull'),
      small = () => [...cvs].filter(c => c.width === 300 && c.height === 225).length;
    let most = 0;
    const seen = () => {
      most = Math.max(most, small());
      return true;
    };
    await C.claudeCull(list.slice(0, 4), seen).catch(() => {});
    out.sheet = [most, small()];
    let asked = 0;
    out.sheet.push(await C.claudeCull(list.slice(0, 4), () => ++asked < 3).catch(() => 'went on'), small());
    document.createElement = made;
    return out;
  });
  check('Compare shows an edit whose recipe is as long as the one before', r.light[1] > r.light[0] + 30, r.light);
  check('its previews go when it closes', r.closed === 0 && r.after === 0, r);
  check('and are few while it is open', r.bound > 0 && r.bound <= 4 && r.shown, r);
  for (const f of ['openCompare', 'openSurvey'])
    check(f.slice(4) + ' closed early keeps no preview and measures no more photos', r[f].held === 0 && r[f].more <= 1, r[f]);
  check('Survey rates those left', r.left === 'p1,p2,p3', r.left);
  check('Claude’s contact sheet keeps no canvases', r.sheet[0] === 4 && r.sheet[1] === 0 && r.sheet[2] === null && r.sheet[3] === 0, r.sheet);
  check('compare: no page errors', !errs.length, errs);
  await page.context().close();
}

async function run(name) {
  current = name;
  const srv = await startServer({ port: PORT, photos: tmpDir('vignette-scale-'), exports: tmpDir('vignette-scale-exports-') }),
    browser = await launch(name);
  try {
    for (const part of [masks, strokes, unread, grid, bulk, compare])
      try {
        await part(browser);
      } catch (e) {
        check(part.name + ' ran', false, String((e && e.stack) || e));
      }
  } finally {
    await browser.close();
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
