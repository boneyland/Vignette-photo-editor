// A library photo's undo history, kept between visits (docs/architecture.md).
// It is stored apart from the photo's record, in the 'blobs' store under `<dbid>.hist`, and written a moment after each change.
// Small: each step keeps only the settings that differ from the defaults, the steps are deflated together, and a mask's pixels
// (MASK_RES², 590 KB) are kept once however many steps share them (painting copies the pixels first, so a step's never change),
// each deflated on its own and only once. A browser without CompressionStream keeps no history between visits:
// its masks would be stored whole, up to HIST_MAX of them.
import { clamp } from '../core/util.js';
import { MASK_RES } from '../core/constants.js';
import { S, LIB } from '../core/state.js';
import { DEF, cloneP } from '../core/model.js';
import { dbGet, dbWaits, libTx, restoreP, retryHooks, retryLater, whyOf } from './library.js';
import { hooks } from '../core/hooks.js';

export const HIST_MAX = 80;
const VERSION = 1,
  SAVE_MS = 800,
  Z = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
const keyOf = img => img.dbid + '.hist';

const deflate = u8 => new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'))).blob();
const inflate = async blob => new Uint8Array(await new Response(blob.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());

// a mask's pixels, deflated: once per array, whichever save or photo asks
/** @type {WeakMap<Uint8Array, Promise<Blob>>} */
const packed = new WeakMap();
const pack = r => {
  let p = packed.get(r);
  if (!p) {
    packed.set(r, (p = deflate(r)));
    // a failed deflate is not kept: the next save tries again
    const q = p;
    q.catch(() => packed.get(r) === q && packed.delete(r));
  }
  return p;
};

// a step's recipe with only what differs from the defaults (masks and layers always): sanitizeRecipe fills the rest back in.
// A step's recipe is never changed once it is in the history, so the slim copy is kept with it.
const DEFJ = Object.fromEntries(Object.keys(DEF).map(k => [k, JSON.stringify(DEF[k])]));
/** @type {WeakMap<object, object>} */
const slims = new WeakMap();
function slim(P) {
  let s = slims.get(P);
  if (s) return s;
  s = {};
  for (const k in P) if (k === 'masks' || k === 'layers' || !(k in DEFJ) || JSON.stringify(P[k]) !== DEFJ[k]) s[k] = P[k];
  slims.set(P, s);
  return s;
}

// two recipes the same, mask pixels included
function sameP(a, b) {
  const sig = P => {
    const rs = [];
    return { s: JSON.stringify(P, (k, v) => (v instanceof Uint8Array ? (rs.push(v), '#') : v)), rs };
  };
  const x = sig(a),
    y = sig(b);
  if (x.s !== y.s || x.rs.length !== y.rs.length) return false;
  for (let i = 0; i < x.rs.length; i++) {
    const p = x.rs[i],
      q = y.rs[i];
    if (p === q) continue;
    if (p.length !== q.length) return false;
    for (let j = 0; j < p.length; j++) if (p[j] !== q[j]) return false;
  }
  return true;
}

/** @typedef {{ ready?: Promise<void>, busy?: Promise<void> | null, again?: boolean, dropped?: boolean, saved?: boolean, tries?: number, why?: string, t?: any }} HistState */
/** @type {WeakMap<object, HistState>} */
const states = new WeakMap();
const stOf = img => {
  let s = states.get(img);
  if (!s) states.set(img, (s = {}));
  return s;
};

// read a photo's stored history once, and put it under the steps it has now
export function histReady(img) {
  if (!img || !img.dbid) return Promise.resolve();
  const s = stOf(img);
  if (!s.ready)
    s.ready = histLoad(img).catch(e => {
      console.warn('history read', e);
    });
  return s.ready;
}
// a stored history's steps as their JSON; '' for none, and it throws for one this version cannot read (app/layer-blobs.js)
export async function histText(v) {
  if (!v) return '';
  if (!Z || v.v !== VERSION || v.z !== 1 || !(v.steps instanceof Blob)) throw new Error('unreadable history');
  return new TextDecoder().decode(await inflate(v.steps));
}
async function histLoad(img) {
  const v = await dbGet('blobs', keyOf(img));
  if (!Z || !v || v.v !== VERSION || v.z !== 1 || !(v.steps instanceof Blob)) return;
  const ras = await Promise.all((Array.isArray(v.ras) ? v.ras : []).map(inflate));
  ras.forEach((r, i) => packed.set(r, Promise.resolve(v.ras[i])));
  const json = new TextDecoder().decode(await inflate(v.steps));
  const raw = JSON.parse(json, (k, x) =>
    x && typeof x === 'object' && typeof x.$r === 'number' && Object.keys(x).length === 1
      ? ras[x.$r] instanceof Uint8Array && ras[x.$r].length === MASK_RES * MASK_RES
        ? ras[x.$r]
        : undefined
      : x,
  );
  if (!Array.isArray(raw) || !raw.length) return;
  const keep = raw.slice(-HIST_MAX),
    stored = keep.map(h => ({
      label: String((h && h.label) || 'Edit').slice(0, 200),
      P: restoreP(h && h.P),
      t: Number.isFinite(h && h.t) ? h.t : 0,
      key: h && typeof h.key === 'string' ? h.key : undefined,
    }));
  const hi = clamp((v.hi | 0) - (raw.length - keep.length), 0, stored.length - 1);
  mergeInto(img, stored, hi);
  if (S.cur === img) hooks.renderHistory();
}
// The photo's own steps begin with its saved recipe (img.hist[0]); any after it were made before the read finished.
// The stored steps go first. Their current step should be that same recipe: if it is not (the last save never landed), the recipe is a step of its own.
// With no new steps the redo steps stay.
function mergeInto(img, stored, hi) {
  const cur = img.hist;
  if (!cur.length) {
    cur.push(...stored);
    img.hi = hi;
    return;
  }
  const base = stored.slice(0, hi + 1);
  if (!sameP(base[hi].P, cur[0].P)) base.push(cur[0]);
  else base[hi].P = cur[0].P; // the same pixels as one array, which is how libFlush() tells that nothing changed
  let all, at;
  if (cur.length === 1 && base.length === hi + 1) {
    all = stored;
    at = hi;
  } else {
    all = base.concat(cur.slice(1));
    at = base.length - 1 + Math.max(0, img.hi);
  }
  const drop = Math.max(0, all.length - HIST_MAX);
  cur.splice(0, cur.length, ...all.slice(drop));
  img.hi = clamp(at - drop, 0, cur.length - 1);
}

// write the history a moment after the last change (now: at once); one write at a time, and one more if it changed meanwhile
export function histSave(img, now, again = false) {
  if (!img || !img.dbid || (img.lib && img.lib.gone)) return; // a deleted photo's history is not written back
  const s = stOf(img);
  if (!again) s.tries = 0;
  clearTimeout(s.t);
  s.t = null;
  if (!now) {
    s.t = setTimeout(() => histSave(img, true), SAVE_MS);
    return;
  }
  if (s.busy) {
    s.again = true;
    return s.busy;
  }
  s.busy = (async () => {
    try {
      do {
        s.again = false;
        await histReady(img);
        if (s.dropped) break;
        await histWrite(img);
      } while (s.again && !s.dropped);
    } catch (e) {
      console.warn('history save', e);
    } finally {
      s.busy = null;
    }
  })();
  return s.busy;
}
// Histories that were not stored: they are again once their photos' records are, which come first (libRetry() in library.js).
// Only to disk: in memory one would not outlive the page. Not through dbPut either: one that does not fit is no trouble to tell of.
// With its size, as far as known: the small ones are tried first, up to the first that finds no room. One that fails for a reason of
// its own is passed over, and given up after a few times until it is saved anew.
/** @type {Map<any, number>} */
const left = new Map();
const TRIES = 3;
retryHooks.left = async () => {
  for (const [img] of [...left].sort((a, b) => a[1] - b[1])) {
    if ((img.lib && img.lib.gone) || !S.lib.includes(img)) left.delete(img);
    else if (!dbWaits('photos', img.dbid)) {
      await histSave(img, true, true);
      if (!LIB.db || stOf(img).why === 'full') break;
    }
  }
  return [...left.keys()].some(img => !dbWaits('photos', img.dbid)); // the others come after their records
};
async function histWrite(img) {
  const s = stOf(img);
  s.saved = false;
  s.why = '';
  if (!Z || !img.hist.length) return;
  if (!LIB.db || dbWaits('photos', img.dbid)) {
    left.set(img, left.get(img) || 0);
    return;
  }
  /** @type {Uint8Array[]} */
  const ras = [],
    idx = new Map();
  const ref = r => {
    let i = idx.get(r);
    if (i == null) {
      idx.set(r, (i = ras.length));
      ras.push(r);
    }
    return { $r: i };
  };
  const steps = img.hist.map(h => ({ label: h.label, t: h.t, key: h.key, P: slim(h.P) }));
  const json = JSON.stringify(steps, (k, v) => (v instanceof Uint8Array ? ref(v) : v));
  let size = 0;
  try {
    const val = { v: VERSION, z: 1, hi: img.hi, steps: await deflate(new TextEncoder().encode(json)), ras: await Promise.all(ras.map(pack)) };
    if (!img.dbid) return;
    size = val.ras.reduce((n, b) => n + b.size, val.steps.size);
    await libTx('blobs', 'readwrite', st => st.put(val, keyOf(img)));
    s.saved = true;
    left.delete(img);
  } catch (e) {
    console.warn('history not saved', e);
    s.why = whyOf(e);
    if (s.why === 'bad' || (s.why === 'other' && (s.tries = (s.tries || 0) + 1) >= TRIES)) left.delete(img);
    else {
      left.set(img, size);
      retryLater();
    }
  }
}
// A photo that is not open lets go of its loaded steps (a history can hold tens of MB of mask pixels): what is waiting is written first,
// then the photo is left with the one step it starts with, and the next histReady reads and merges the stored ones again.
// Nothing is freed where the history is not stored (no CompressionStream, no database, no room), or if the photo changed or was opened meanwhile.
export async function histFree(img) {
  const s = img && img.dbid ? states.get(img) : null;
  if (!s || !s.ready || !Z || !LIB.db) return;
  await histSave(img, true);
  if (states.get(img) !== s || !s.saved || s.t || s.busy || S.cur === img || S.imgs.includes(img)) return; // a failed write keeps the steps in memory
  s.ready = undefined;
  img.hist = [{ label: 'From your library', P: cloneP(img.P), t: Date.now() }];
  img.hi = 0;
}
// deleted photos' histories are not written any more; what is stored goes with their records, right after this (dbDropPhotos() in library.js)
export async function histDrop(gone) {
  const busy = [];
  for (const img of gone) {
    left.delete(img);
    const s = states.get(img);
    if (!s) continue;
    clearTimeout(s.t);
    s.t = null;
    s.dropped = true; // a write in flight is the last one; wait for it, or it would put the history back after the delete
    states.delete(img);
    if (s.busy) busy.push(s.busy);
  }
  await Promise.all(busy);
}
// a hidden page may be closed: write what is waiting now
if (typeof document !== 'undefined') {
  const flush = () => {
    for (const img of S.lib) {
      const s = states.get(img);
      if (s && s.t) histSave(img, true);
    }
  };
  document.addEventListener('visibilitychange', () => document.hidden && flush());
  window.addEventListener('pagehide', flush);
}
