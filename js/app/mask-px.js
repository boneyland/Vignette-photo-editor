// A mask's pixels, kept small (docs/architecture.md, "Mask pixels at rest"). In an open photo `raster` and `base` are Uint8Arrays of
// MASK_RES² (590 KB each); in a photo that is not open, and in what is stored, they are those bytes deflated: a Blob, which stays on
// disk until it is read. Either can be copied, saved and told from another without the pixels; drawing and painting need the array,
// so libLoad() and histReady() call wakeMasks() first. Without CompressionStream there are only arrays.
import { MASK_RES } from '../core/constants.js';
import { cloneP } from '../core/model.js';

export const Z = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
export const deflate = u8 => new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'))).blob();
// Two ways to fail. Stored bytes that could not be read (the disk, a handle, no memory) may be there the next time: `unread` is set on
// the error, and nothing may be written over them. Bytes that were read and make no sense are damaged for good.
export const unread = e => Object.assign(new Error('could not be read: ' + ((e && e.message) || e)), { unread: true });
// read chunk by chunk: with Response.arrayBuffer() Firefox also reports damaged data as an error of the page, though it is caught
async function bytesOf(stream) {
  const rd = stream.getReader(),
    parts = [];
  for (let c; !(c = await rd.read()).done;) parts.push(c.value);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
/** @param {Blob} blob @returns {Promise<Uint8Array>} */
export async function inflate(blob) {
  let z;
  try {
    z = await bytesOf(blob.stream()); // first on its own, to tell the two failures apart
    if (z.length !== blob.size) throw new Error('cut short');
  } catch (e) {
    throw unread(e);
  }
  try {
    return await bytesOf(new Blob([z]).stream().pipeThrough(new DecompressionStream('deflate-raw')));
  } catch (e) {
    throw e instanceof TypeError ? e : unread(e); // damaged data is a TypeError
  }
}

const SIZE = MASK_RES * MASK_RES,
  KEYS = ['raster', 'base'];
export const isPx = r => r instanceof Uint8Array && r.length === SIZE;

// Painting copies a mask's pixels first, so an array stands for one state of them, and so does the Blob it was packed to or read from.
// Only the array of a stroke under way changes, and a save can come in the middle of one: each dab calls repainted()
let seq = 0;
/** @type {WeakMap<Uint8Array | Blob, number>} */
const ids = new WeakMap();
export const pxId = r => ids.get(r) || (ids.set(r, ++seq), seq);

/** @type {WeakMap<Uint8Array, Promise<Blob>>} each array is deflated once, whichever save or photo asks */
const packing = new WeakMap();
/** @type {WeakMap<Uint8Array, Blob>} */
const packed = new WeakMap();
// these two are the same pixels
export function markPacked(r, b) {
  packing.set(r, Promise.resolve(b));
  packed.set(r, b);
  ids.set(r, pxId(b));
}
/** @param {Uint8Array | Blob} r @returns {Promise<Blob>} */
export function pack(r) {
  if (r instanceof Blob) return Promise.resolve(r);
  let p = packing.get(r);
  if (!p) {
    const id = pxId(r);
    p = deflate(r).then(b => {
      ids.set(b, id);
      if (packing.get(r) === p) packed.set(r, b); // else it was painted on since: these are its pixels from before
      return b;
    });
    packing.set(r, p);
    p.catch(() => packing.get(r) === p && packing.delete(r)); // the next save tries again
  }
  return p;
}
// this array was painted on in place: what was deflated of it is out of date, and to a save it is another mask state
/** @param {Uint8Array} r */
export function repainted(r) {
  packing.delete(r);
  packed.delete(r);
  ids.delete(r);
}
/** the Blob of these pixels if there is one yet, else what was given @param {Uint8Array | Blob} r */
export const small = r => (r instanceof Blob ? r : packed.get(r) || r);

export function samePx(a, b) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** fn(mask, 'raster' or 'base', its pixels) for each mask of these recipes that has them @param {any[]} recipes @param {(m: any, k: string, r: any) => void} fn */
export function eachPx(recipes, fn) {
  for (const P of recipes) for (const m of (P && Array.isArray(P.masks) && P.masks) || []) if (m) for (const k of KEYS) if (m[k]) fn(m, k, m[k]);
}
/** every recipe a photo holds: its own, its snapshots' and its history's @param {any} img */
export const recipesOf = img => [img.P, ...img.snaps.map(s => s.P), ...img.hist.map(h => h.P)];
/** the arrays, or the Blobs, among these recipes' mask pixels, each once @param {any[]} recipes @param {Function} type */
function pxOf(recipes, type) {
  const out = new Set();
  eachPx(recipes, (m, k, r) => r instanceof type && out.add(r));
  return [...out];
}
export const arraysOf = recipes => /** @type {Uint8Array[]} */ (pxOf(recipes, Uint8Array));

// start deflating these recipes' masks, so that a save a moment later finds them ready; resolves when all are, or could not be
export const packAll = recipes => (Z ? Promise.all(arraysOf(recipes).map(r => pack(r).catch(e => console.warn('mask not packed', e)))) : Promise.resolve([]));
// a copy of a recipe to store: the deflated pixels where they are ready, the array itself where not (the caller stores it again later)
export function packedP(P) {
  const c = cloneP(P);
  eachPx([c], (m, k, r) => (m[k] = small(r)));
  return c;
}
// the arrays give way to their Blobs, in place, wherever those are ready
export const restMasks = recipes => eachPx(recipes, (m, k, r) => (m[k] = small(r)));

/** The pixels, or null if they are damaged; throws if they could not be read @param {Blob} b @returns {Promise<Uint8Array | null>} */
async function readPx(b) {
  try {
    const r = await inflate(b);
    if (isPx(r)) return r;
    throw new Error('wrong size');
  } catch (e) {
    if (e.unread) throw e;
    console.warn('mask pixels', e);
    return null;
  }
}
// The same pixels from the photo's stored recipes, read afresh: the mask with the same id, and as many bytes deflated, since another tab
// may have painted on it. Undefined if there are none
async function readStored(b, recipes, stored) {
  const at = new Set();
  eachPx(recipes, (m, k, r) => r === b && at.add(m.id + k));
  const found = [];
  eachPx(stored, (m, k, r) => at.has(m.id + k) && found.push(r));
  for (const r of found) {
    const c = await pack(r);
    if (c.size !== b.size) continue;
    const px = await readPx(c);
    ids.set(c, pxId(b)); // no edit
    if (px) markPacked(px, c);
    return px;
  }
}
/** The recipes with every mask's pixels as an array, in place; resolves how many were damaged. Such a mask is empty: only it is lost.
 * Throws, with nothing changed, if some could not be read, not from the stored recipes either: their Blobs stay, to be saved as they are.
 * @param {() => any[]} recipes read again after each wait, as they may be replaced meanwhile
 * @param {() => Promise<any[]>} stored the photo's recipes from the database (storedRecipes() in library.js) */
export async function wakeMasks(recipes, stored) {
  let lost = 0;
  for (;;) {
    const blobs = /** @type {Blob[]} */ (pxOf(recipes(), Blob));
    if (!blobs.length) return lost;
    /** @type {Map<Blob, Uint8Array | null>} */
    const got = new Map(),
      /** @type {Map<Blob, any>} */
      failed = new Map();
    await Promise.all(
      blobs.map(async b => {
        try {
          const r = await readPx(b);
          if (r) markPacked(r, b);
          got.set(b, r);
        } catch (e) {
          failed.set(b, e);
        }
      }),
    );
    if (failed.size) {
      const kept = await stored();
      for (const [b, e] of failed) {
        const r = await readStored(b, recipes(), kept);
        if (r !== undefined) got.set(b, r);
        else if (pxOf(recipes(), Blob).includes(b)) throw e;
      }
    }
    for (const r of got.values()) if (!r) lost++;
    eachPx(recipes(), (m, k, b) => {
      if (!got.has(b)) return;
      const r = got.get(b);
      if (r) m[k] = r;
      else if (k === 'raster' && m.type === 'brush') m[k] = new Uint8Array(SIZE);
      else delete m[k];
    });
  }
}
export const asleep = P => pxOf([P], Blob).length > 0;
/** A recipe to draw or to take back: with mask pixels in it a copy, where they are arrays. A photo that is not open keeps its deflated
 * ones, and the copy keeps its arrays if the photo's are let go of during a wait. Throws as wakeMasks() does.
 * @param {any} P @param {() => Promise<any[]>} stored */
export async function drawableP(P, stored) {
  if (!pxOf([P], Object).length) return P;
  const c = cloneP(P);
  await wakeMasks(() => [c], stored);
  return c;
}
