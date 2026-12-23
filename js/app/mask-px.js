// A mask's pixels, kept small (docs/architecture.md, "Mask pixels at rest"). In an open photo `raster` and `base` are Uint8Arrays of
// MASK_RES² (590 KB each); in a photo that is not open, and in what is stored, they are those bytes deflated: a Blob, which stays on
// disk until it is read. Either can be copied, saved and told from another without the pixels; drawing and painting need the array,
// so libLoad() and histReady() call wakeMasks() first. Without CompressionStream there are only arrays.
import { MASK_RES } from '../core/constants.js';
import { cloneP } from '../core/model.js';

export const Z = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
export const deflate = u8 => new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'))).blob();
// read chunk by chunk: with Response.arrayBuffer() Firefox also reports damaged data as an error of the page, though it is caught
export async function inflate(blob) {
  const rd = blob.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(),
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

const SIZE = MASK_RES * MASK_RES,
  KEYS = ['raster', 'base'];
export const isPx = r => r instanceof Uint8Array && r.length === SIZE;

// Painting copies a mask's pixels first, so an array stands for one state of them, and so does the Blob it was packed to or read from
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
      packed.set(r, b);
      return b;
    });
    packing.set(r, p);
    p.catch(() => packing.delete(r)); // the next save tries again
  }
  return p;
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

/** Blobs to arrays; one that cannot be read is left out @param {Blob[]} blobs @returns {Promise<Map<Blob, Uint8Array>>} */
async function unpack(blobs) {
  const got = new Map();
  await Promise.all(
    blobs.map(async b => {
      try {
        const r = await inflate(b);
        if (!isPx(r)) throw new Error('wrong size');
        markPacked(r, b);
        got.set(b, r);
      } catch (e) {
        console.warn('mask pixels', e);
      }
    }),
  );
  return got;
}
/** The recipes with every mask's pixels as an array, in place; resolves how many could not be read. Such a mask is empty: only it is lost.
 * @param {() => any[]} recipes read again after each wait, as they may be replaced meanwhile */
export async function wakeMasks(recipes) {
  let lost = 0;
  for (;;) {
    const blobs = /** @type {Blob[]} */ (pxOf(recipes(), Blob));
    if (!blobs.length) return lost;
    const got = await unpack(blobs),
      bad = new Set(blobs.filter(b => !got.has(b)));
    lost += bad.size;
    eachPx(recipes(), (m, k, r) => {
      if (got.has(r)) m[k] = got.get(r);
      else if (!bad.has(r)) return;
      else if (k === 'raster' && m.type === 'brush') m[k] = new Uint8Array(SIZE);
      else delete m[k];
    });
  }
}
export const asleep = P => pxOf([P], Blob).length > 0;
/** A recipe to draw or to take back: with mask pixels in it a copy, where they are arrays. A photo that is not open keeps its deflated
 * ones, and the copy keeps its arrays if the photo's are let go of during a wait. @param {any} P */
export async function drawableP(P) {
  if (!pxOf([P], Object).length) return P;
  const c = cloneP(P);
  await wakeMasks(() => [c]);
  return c;
}
