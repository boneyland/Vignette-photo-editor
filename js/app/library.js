// The library's storage: IndexedDB (photos, originals, saved looks, folders), the records, and the grid thumbnails.
// The grid itself, and opening and decoding a photo, stay in vignette.js until the UI moves.
import { clamp, ctx2d } from '../core/util.js';
import { MAXM, MASK_RES } from '../core/constants.js';
import { S, state, LIB, __last, STORE_SLUG, OLD_SLUG } from '../core/state.js';
import { cloneP, newP, cutsOut, sanitizeRecipe, sanitizeMask, outSize } from '../core/model.js';
import { E, GL } from './gl.js';
import { thumbPipe, invalidate, renderWith, syncMasks } from './render.js';
import { cpuFlat } from './fallback2d.js';
import { applyCov, splitAlpha } from './formats.js';
import { Z, pxId, isPx, small, samePx, pack, packAll, packedP, eachPx, arraysOf, asleep, drawableP } from './mask-px.js';
import { hooks } from '../core/hooks.js';

export const LABELS = [
  ['', 'None'],
  ['red', '#d8584c'],
  ['amber', '#d9a441'],
  ['green', '#5fae6a'],
  ['blue', '#5a8fe0'],
  ['purple', '#9d74d6'],
];
export const labelCol = id => (LABELS.find(l => l[0] === id) || LABELS[0])[1];
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function libOpenDB() {
  return new Promise(res => {
    let r,
      done = false,
      fresh = false;
    const fin = v => {
      if (!done) {
        done = true;
        res(v);
      }
    };
    try {
      r = indexedDB.open(STORE_SLUG + '-library', 3);
    } catch (e) {
      fin(null);
      return;
    }
    r.onupgradeneeded = e => {
      fresh = !e.oldVersion;
      const d = r.result;
      if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
      if (!d.objectStoreNames.contains('looks')) d.createObjectStore('looks', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('folders')) d.createObjectStore('folders', { keyPath: 'id' });
    };
    r.onsuccess = () => {
      const db = r.result;
      if (!fresh) {
        fin(db);
        return;
      }
      libMigrate(db).then(
        () => fin(db),
        () => fin(db),
      );
    };
    r.onerror = () => fin(null);
    r.onblocked = () => fin(null);
    setTimeout(() => fin(null), 8000);
  });
}
// a library made under the old name: copy its photos and originals into the new database once, so a returning viewer keeps everything.
// The old database is opened without being created (an upgrade from version 0 is aborted) and is left in place.
function libMigrate(db) {
  return new Promise(res => {
    let o;
    try {
      o = indexedDB.open(OLD_SLUG + '-library');
    } catch (e) {
      res(0);
      return;
    }
    o.onupgradeneeded = () => {
      try {
        o.transaction.abort();
      } catch (e) {}
    };
    o.onerror = () => res(0);
    o.onblocked = () => res(0);
    o.onsuccess = () => {
      const od = o.result;
      const names = ['photos', 'blobs'].filter(n => od.objectStoreNames.contains(n));
      if (!names.length) {
        od.close();
        res(0);
        return;
      }
      const rt = od.transaction(names, 'readonly'),
        got = {};
      for (const nm of names) {
        const st = rt.objectStore(nm);
        got[nm] = {};
        st.getAll().onsuccess = ev => {
          got[nm].v = ev.target.result;
        };
        st.getAllKeys().onsuccess = ev => {
          got[nm].k = ev.target.result;
        };
      }
      rt.onerror = rt.onabort = () => {
        od.close();
        res(0);
      };
      rt.oncomplete = () => {
        od.close();
        let n = 0;
        try {
          const wt = db.transaction(names, 'readwrite');
          for (const nm of names) {
            const dst = wt.objectStore(nm),
              g = got[nm];
            (g.v || []).forEach((v, i) => {
              nm === 'photos' ? dst.put(v) : dst.put(v, g.k[i]);
              n++;
            });
          }
          wt.oncomplete = () => {
            __last.libMigrated = n;
            res(n);
          };
          wt.onerror = wt.onabort = () => res(0);
        } catch (e) {
          res(0);
        }
      };
    };
  });
}
export function libTx(store, mode, fn) {
  return new Promise((res, rej) => {
    let out;
    try {
      if (!LIB.db) throw new Error('the library is not open');
      const tx = LIB.db.transaction(store, mode),
        rq = fn(tx.objectStore(store));
      if (rq)
        rq.onsuccess = () => {
          out = rq.result;
        };
      tx.oncomplete = () => res(out);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error || new Error('aborted'));
    } catch (e) {
      rej(e);
    }
  });
}
function libFail(e) {
  if (LIB.full) return;
  LIB.full = true;
  const quota = e && (e.name === 'QuotaExceededError' || /quota/i.test(String(e.message || '')));
  LIB.note = quota
    ? 'Storage for this page is full: new photos and edits are kept until you close the page. Delete a few photos to make room.'
    : 'This browser is not letting the page store photos: they are kept until you close the page.';
  hooks.toast(LIB.note, 5200);
  hooks.syncLibNote();
}
const memOf = store => (store === 'blobs' ? LIB.memBlobs : store === 'looks' ? LIB.memLooks : store === 'folders' ? LIB.memFolders : LIB.memRecs);
export async function dbPut(store, val, key) {
  if (LIB.db && !LIB.full) {
    try {
      await libTx(store, 'readwrite', st => (key == null ? st.put(val) : st.put(val, key)));
      return true;
    } catch (e) {
      console.warn('library write', e);
      libFail(e);
    }
  }
  memOf(store).set(key == null ? val.id : key, val);
  return false;
}
export async function dbGet(store, key) {
  const m = memOf(store);
  if (m.has(key)) return m.get(key);
  if (!LIB.db) return null;
  try {
    return await libTx(store, 'readonly', st => st.get(key));
  } catch (e) {
    return null;
  }
}
export async function dbDel(store, key) {
  memOf(store).delete(key);
  if (!LIB.db) return;
  try {
    await libTx(store, 'readwrite', st => st.delete(key));
  } catch (e) {}
}
// each(value) for these keys, or for every record until it returns false: one transaction, one value in memory at a time
export function dbEach(store, each, keys) {
  return libTx(store, 'readonly', st => {
    if (!keys) {
      const rq = st.openCursor();
      rq.onsuccess = () => {
        const c = rq.result;
        if (c && each(c.value) !== false) c.continue();
      };
      return;
    }
    let i = 0;
    const next = () => {
      if (i >= keys.length) return;
      const rq = st.get(keys[i++]);
      rq.onsuccess = () => {
        each(rq.result);
        next();
      };
    };
    next();
  });
}
export async function dbAll() {
  if (!LIB.db) return [];
  try {
    return await libTx('photos', 'readonly', st => st.getAll());
  } catch (e) {
    return [];
  }
}
export async function libUsage() {
  try {
    const e = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
    return e && e.quota ? e : null;
  } catch (e) {
    return null;
  }
}

// ---- records ---------------------------------------------------------------------------------------
export function libMeta(o) {
  return Object.assign(
    { rating: 0, flag: 0, label: '', albums: [], added: Date.now(), blob: null, vcOf: null, thumb: null, thumb0: null, stale: true, url: null, url0: null },
    o,
  );
}
// ---- when a linked photo was last changed here ---------------------------------------------------------------------
// A linked photo's sidecar may be written by another computer too, and the newer of the two wins (app/folders.js), so its record keeps
//   changed  when its recipe, rating, flag or label last changed (ms; 0: never), or the time of the sidecar they were taken from
//   side     the sidecar as last read or written: { m, s: the file's date and size, t: the time of its edits, bad: it could not be read }
//   legacy   it was edited before these times were kept, so whether its edits or its sidecar's are the newer is not known
// Every edit ends in libSave(), and so do a redrawn thumbnail and a rescan. A signature of the four tells an edit from those.
export const DAY = 864e5;
function sigOf(P, m) {
  const s = JSON.stringify([P, m.rating, m.flag, m.label], (k, v) => (v instanceof Uint8Array || v instanceof Blob ? pxId(v) : v));
  let a = 5381,
    b = 52711; // two 32-bit hashes: the text itself would be megabytes for a large library
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = (Math.imul(a, 33) ^ c) | 0;
    b = (Math.imul(b, 31) + c) | 0;
  }
  return a + '.' + b + '.' + s.length;
}
// a recipe by itself, mask pixels included (Compare's previews)
export const recipeSig = P => sigOf(P, {});
let blankSig = '';
const blank = () => blankSig || (blankSig = sigOf(newP(), { rating: 0, flag: 0, label: '' }));
// take the photo as it is now as known, so that the next save does not count it as changed here
export const markSeen = img => {
  img.lib.sig = sigOf(img.P, img.lib);
};
function noteChange(img) {
  const m = img.lib;
  if (!m.fsrc || m.vcOf) return; // the only photos with a sidecar
  const sig = sigOf(img.P, m);
  if (sig === (m.sig || blank())) return;
  m.sig = sig;
  m.legacy = false;
  // later than the sidecar it was made on top of, even if that computer's clock is ahead of this one's
  m.changed = Math.max(Date.now(), (m.changed || 0) + 1, m.side ? m.side.t + 1 : 0);
}
const sideOf = s => (s && [s.m, s.s, s.t].every(Number.isFinite) ? { m: s.m, s: s.s, t: Math.min(s.t, Date.now() + DAY), ...(s.bad && { bad: true }) } : null);
function recOf(img) {
  const m = img.lib;
  return {
    id: img.dbid,
    name: img.name,
    w: img.w,
    h: img.h,
    origW: img.origW || img.w,
    origH: img.origH || img.h,
    exif: img.exif || null,
    stats: img.stats || null,
    rating: m.rating,
    flag: m.flag,
    label: m.label,
    albums: m.albums.slice(0, 20),
    added: m.added,
    blob: m.blob,
    vcOf: m.vcOf,
    thumb: m.thumb,
    thumb0: m.thumb0,
    fsrc: m.fsrc || null,
    ...(m.fsrc && !m.vcOf && { changed: m.changed || 0, side: m.side || null, legacy: !!m.legacy }),
    missing: !!m.missing,
    base: m.base || null,
    // the masks' pixels deflated, or as they are where that is not done yet (packRecord). Masks and snapshots that share an array share
    // one Blob too, which a record holds once
    P: packedP(img.P),
    snaps: img.snaps.map(s => ({ name: s.name, P: packedP(s.P) })),
    v: 3,
  };
}
const recipesIn = r => [r.P, ...(Array.isArray(r.snaps) ? r.snaps.map(s => s && s.P) : [])];
// the photo's recipes as they are stored now, for mask pixels that could not be read (wakeMasks() in mask-px.js)
export const storedRecipes = img => async () => {
  const r = img.dbid && (await dbGet('photos', img.dbid));
  return r ? recipesIn(r) : [];
};
// A record that holds pixels as they are, from before they were deflated or because that was not done yet, gets those deflated. In the
// record there is, like saveSizes() (folders.js), and only where its pixels are these: no edit, here or in another tab, is written over.
/** @param {string} id @param {Uint8Array[]} arrays */
export async function packRecord(id, arrays) {
  if (!Z || !LIB.db || LIB.full || !arrays.length) return;
  try {
    await Promise.all(arrays.map(pack));
    await libTx('photos', 'readwrite', st => {
      const rq = st.get(id);
      rq.onsuccess = () => {
        const r = rq.result;
        if (!r) return; // deleted since
        let n = 0;
        eachPx(recipesIn(r), (m, k, v) => {
          const a = v instanceof Uint8Array && arrays.find(a => samePx(a, v));
          if (a) {
            m[k] = small(a);
            n++;
          }
        });
        if (n) st.put(r);
      };
    });
  } catch (e) {
    console.warn('mask pixels not packed', e); // the record is whole as it is
  }
}
// a recipe kept in this browser's library: the masks come back with their painted and detected pixels, brush masks included
// (a link or a sidecar cannot carry those, so sanitizeRecipe leaves brush masks out)
export function restoreP(raw) {
  const p = sanitizeRecipe(raw);
  if (!raw || !Array.isArray(raw.masks)) return p;
  const px = r => isPx(r) || (r instanceof Blob && r.size > 0); // deflated: read when the photo is opened (mask-px.js)
  p.masks = [];
  for (const s of raw.masks.slice(0, MAXM)) {
    const m = sanitizeMask(s, true);
    if (!m) continue;
    // the same id as before: the history's steps and the edit replay match a mask across steps by it
    if (Number.isInteger(s.id) && s.id > 0 && s.id < 1e9 && !p.masks.some(o => o.id === s.id)) {
      m.id = s.id;
      state.maskSeq = Math.max(state.maskSeq, s.id + 1);
    }
    if (px(s.raster)) m.raster = s.raster;
    else if (m.type === 'brush') m.raster = new Uint8Array(MASK_RES * MASK_RES);
    if (px(s.base)) m.base = s.base;
    if (s.refined) m.refined = true;
    for (const k of ['edgeShift', 'edgeFeather']) if (Number.isFinite(s[k])) m[k] = s[k];
    p.masks.push(m);
  }
  return p;
}
export function imgFromRec(r) {
  const img = hooks.makeImage({
    name: String(r.name || 'Photo').slice(0, 80),
    kind: 'user',
    w: r.w,
    h: r.h,
    origW: r.origW,
    origH: r.origH,
    exif: r.exif,
    stats: r.stats,
  });
  img.dbid = r.id;
  img.P = restoreP(r.P);
  img.snaps = Array.isArray(r.snaps) ? r.snaps.slice(0, 20).map(s => ({ name: String(s.name).slice(0, 40), P: restoreP(s.P) })) : [];
  img.hist = [{ label: 'From your library', P: cloneP(img.P), t: Date.now() }];
  img.hi = 0;
  img.lib = libMeta({
    rating: clamp(r.rating | 0, 0, 5),
    flag: clamp(r.flag | 0, -1, 1),
    label: LABELS.some(l => l[0] === r.label) ? r.label : '',
    albums: Array.isArray(r.albums) ? r.albums.map(String) : [],
    added: r.added || Date.now(),
    blob: r.fsrc ? null : r.blob || r.id,
    // the size tells a folder from another with the same file names (rootHits() in folders.js); absent in older records
    fsrc:
      r.fsrc && typeof r.fsrc.root === 'string' && typeof r.fsrc.path === 'string'
        ? { root: r.fsrc.root, path: r.fsrc.path, ...(Number.isFinite(r.fsrc.size) && { size: r.fsrc.size }) }
        : null,
    missing: !!r.missing,
    pending: !!r.fsrc && !r.thumb0,
    vcOf: r.vcOf || null,
    thumb: r.thumb || null,
    thumb0: r.thumb0 || null,
    stale: !r.thumb,
    base:
      r.base && r.base.w > 0 && r.base.h > 0 && r.base.scale > 1
        ? { w: r.base.w, h: r.base.h, scale: r.base.scale, name: String(r.base.name || '').slice(0, 80) }
        : null,
  });
  if (img.lib.fsrc && !img.lib.vcOf) {
    const m = img.lib,
      now = Date.now();
    markSeen(img);
    m.side = sideOf(r.side);
    if (Number.isFinite(r.changed)) {
      // a time more than a day ahead is from a clock that was wrong then: kept, it would beat every later sidecar
      m.changed = r.changed > now + DAY ? now : r.changed;
      m.legacy = !!r.legacy;
    } else {
      // a record from before these times were kept: its edits count as made now, so no sidecar already there replaces them
      m.legacy = m.sig !== blank();
      m.changed = m.legacy ? now : 0;
    }
  }
  return img;
}
export function libSave(img, now) {
  if (!img || !img.dbid) return;
  noteChange(img);
  packAll([img.P, ...img.snaps.map(s => s.P)]); // ready, most often, by the time the record is written
  clearTimeout(LIB.saveT.get(img.dbid));
  const go = () => {
    LIB.saveT.delete(img.dbid);
    if (!S.lib.includes(img)) return; // deleted since: a late save would write a ghost record back
    if (img.lib.fsrc) hooks.sidecarQueue(img);
    const rec = recOf(img),
      raw = arraysOf(recipesIn(rec)),
      put = dbPut('photos', rec);
    if (raw.length) put.then(() => packRecord(rec.id, raw));
    return put;
  };
  if (now) return go();
  LIB.saveT.set(img.dbid, setTimeout(go, 600));
}
// the object URL of a photo's tile, made once; '' while there is none (a linked photo not read yet, or one that cannot be)
export const thumbUrl = img => {
  const b = img.lib.thumb || img.lib.thumb0;
  return img.lib.url || (b ? (img.lib.url = URL.createObjectURL(b)) : '');
};
export const smallCanvas = (src, sw, sh, long) => {
  const s = long / Math.max(sw, sh),
    c = document.createElement('canvas');
  c.width = Math.max(8, Math.round(sw * s));
  c.height = Math.max(8, Math.round(sh * s));
  const x = ctx2d(c);
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, c.width, c.height);
  return c;
};
export const blobOf = (cv, q, type) =>
  new Promise(res => {
    try {
      cv.toBlob(b => res(b), type || 'image/jpeg', q || 0.86);
    } catch (e) {
      res(null);
    }
  });

// thumb0, the stored small copy of the picture before any edit: a JPEG, or for a transparent one a format that keeps
// its alpha (WebP; a browser that cannot write it gives a PNG)
export function thumb0Of(cv) {
  const d = ctx2d(cv).getImageData(0, 0, cv.width, cv.height).data;
  let type = 'image/jpeg';
  for (let i = 3; i < d.length && type === 'image/jpeg'; i += 4) if (d[i] < 255) type = 'image/webp';
  return blobOf(cv, 0.84, type);
}
// give cv, holding a transparent picture's colours matted on black, its transparency back: al is its alpha, at any size
function unmatte(cv, al) {
  const c = document.createElement('canvas');
  c.width = al.w;
  c.height = al.h;
  const im = ctx2d(c).createImageData(al.w, al.h);
  for (let i = 0; i < al.data.length; i++) im.data[i * 4 + 3] = al.data[i];
  ctx2d(c).putImageData(im, 0, 0);
  // drawn at exactly cv's size: smallCanvas would round its own from al's, and a pixel's difference would skew every row
  const s = document.createElement('canvas');
  s.width = cv.width;
  s.height = cv.height;
  const sx = ctx2d(s);
  sx.imageSmoothingQuality = 'high';
  sx.drawImage(c, 0, 0, s.width, s.height);
  const a = sx.getImageData(0, 0, s.width, s.height).data,
    x = ctx2d(cv),
    px = x.getImageData(0, 0, cv.width, cv.height);
  c.width = c.height = 0;
  for (let i = 0; i < px.data.length; i += 4) {
    const v = a[i + 3];
    for (let k = 0; k < 3; k++) px.data[i + k] = v ? (px.data[i + k] * 255) / v : 0;
    px.data[i + 3] = v;
  }
  x.putImageData(px, 0, 0);
}
// called by openFiles for every new photo: store the original and make it a library record
export async function libAdd(img, file, alpha) {
  img.dbid = uid();
  img.lib = libMeta({ blob: img.dbid });
  const t0 = smallCanvas(img.bitmap, img.w, img.h, 360);
  if (alpha) unmatte(t0, alpha);
  img.lib.thumb0 = await thumb0Of(t0);
  await dbPut('blobs', file, img.dbid);
  S.lib.unshift(img);
  await libSave(img, true);
  libDirty(img);
}
export function libDirty(img) {
  if (!img || !img.lib) return;
  img.lib.stale = true;
  if (LIB.el && !LIB.el.hidden) libQueue(img);
}

// ---- grid thumbnails: rendered through the same pipeline, from the stored small original when the photo is not open ----
export function libQueue(img) {
  if (LIB.jobs.indexOf(img) < 0) LIB.jobs.push(img);
  libPump();
}
function libPump() {
  if (LIB.pumping) return;
  LIB.pumping = true;
  const step = async () => {
    const img = LIB.jobs.shift();
    if (!img) {
      LIB.pumping = false;
      return;
    }
    try {
      await libRenderThumb(img);
    } catch (e) {
      console.warn('thumb', e);
    }
    requestAnimationFrame(() => setTimeout(step, 0));
  };
  requestAnimationFrame(step);
}
// any library photo through the pipeline with any recipe, at a small size (thumbnails, set previews). Painted, sky and subject
// masks show for the open photo, and with rasters, for a loaded one whose own recipe p is. A transparent picture is put over
// grey checks, or with alpha, keeps its transparency
export async function libCanvas(img, p, long, rasters = false, alpha = false) {
  if (rasters || img === S.cur || cutsOut(p))
    try {
      p = await drawableP(p, storedRecipes(img)); // before the rest, which reads p without a wait
    } catch (e) {
      console.warn('mask pixels', e); // no picture rather than one without the mask
      return null;
    }
  const [ow, oh] = outSize(img, p.geo),
    s = long / Math.max(ow, oh),
    w = Math.max(8, Math.round(ow * s)),
    h = Math.max(8, Math.round(oh * s));
  /** @type {HTMLCanvasElement | null} */
  let cv = null,
    /** @type {any} */
    tmp = null;
  if (GL) {
    let src = img.src,
      /** @type {any} a transparent thumb0's alpha */
      tmpA = null;
    if (!src) {
      if (!img.lib.thumb0) return null;
      const b = await createImageBitmap(img.lib.thumb0);
      // one that kept its transparency is matted on black with its alpha beside it, as an open photo is
      const d = await splitAlpha({ bmp: b }, Infinity, null, img.lib.thumb0.type !== 'image/jpeg');
      src = tmp = E.sourceFrom(d.bmp, d.bmp.width, d.bmp.height);
      if (d.alpha) tmpA = E.alphaFrom(d.alpha);
      d.bmp.close && d.bmp.close();
    }
    const proxy = { w: img.w, h: img.h, src, stats: img.stats, alphaTex: img.src ? img.alphaTex : tmpA };
    const own = (img === S.cur || (rasters && !!img.src)) && !asleep(p); // asleep: opened during a wait above
    const ras = own || cutsOut(p); // a mask that makes the photo transparent must show, whichever photo is open
    if (ras) syncMasks(img, p);
    renderWith(thumbPipe, own ? img : proxy, p, w, h, 0, { scale: s, noRaster: !ras, sel: -1, seed: 0 });
    const px = applyCov(E.readFinal(thumbPipe), thumbPipe, alpha || 'checks');
    cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    ctx2d(cv).putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
    if (tmp) E.freeTex(tmp.tex);
    if (tmpA) E.freeTex(tmpA.tex);
    state.lutKey = '';
    invalidate(1);
  } else if (img.bitmap) {
    cv = cpuFlat(img, p, w, h);
  } else if (img.lib.thumb0) {
    const b = await createImageBitmap(img.lib.thumb0);
    cv = smallCanvas(b, b.width, b.height, long);
  }
  return cv;
}
async function libRenderThumb(img) {
  if (!img.lib || S.lib.indexOf(img) < 0) return;
  const cv = await libCanvas(img, img.P, 360);
  if (!cv) return;
  img.lib.thumb = await blobOf(cv, 0.86);
  img.lib.stale = false;
  if (img.lib.url) URL.revokeObjectURL(img.lib.url);
  img.lib.url = null;
  libSave(img);
  hooks.libTile(img);
}
