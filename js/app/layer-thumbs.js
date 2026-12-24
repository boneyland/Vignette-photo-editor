// The Layers panel's thumbnails: a layer's picture, its mask as white on black, and the photo with what has been erased. Each is
// drawn again only when what it shows changes, one at a time between renders like the other thumbnails (runThumbJob).
import { S, state } from '../core/state.js';
import { ctx2d } from '../core/util.js';
import { MAXM } from '../core/constants.js';
import { isCut, maskGroupEnd } from '../core/model.js';
import { VL } from '../layers.js';
import { E, GL } from './gl.js';
import { layerTex, layerTexes } from './layer-tex.js';
import { layerById, layerMaskHead } from './layer-stack.js';
import { liftThumb } from './lift.js';
import { maskStamp, objId, schedule, syncAll } from './render.js';

const LONG = 64; // twice the size it is shown at
/** @type {Map<string, { cv: HTMLCanvasElement, key: string, done: string, draw: () => ImageData | null }>} */
const kept = new Map();
let photo = /** @type {any} */ (null);
function ask() {
  if (!GL || state.thumbJobs.some(j => j.kind === 'layers')) return;
  state.thumbJobs.push({ kind: 'layers' });
  schedule();
}
function want(slot, key, draw) {
  if (photo !== S.cur) {
    photo = S.cur;
    kept.clear();
  }
  let t = kept.get(slot);
  if (!t) kept.set(slot, (t = { cv: document.createElement('canvas'), key: '', done: '', draw }));
  Object.assign(t, { key, draw });
  if (t.done !== key) ask();
  return t.cv;
}
// draws one that is out of date
export function runLayerThumb() {
  if (!GL || E.lost || photo !== S.cur) return;
  const late = [...kept.values()].filter(t => t.done !== t.key),
    t = late[0];
  if (!t) return;
  t.done = t.key;
  try {
    const d = t.draw();
    if (d) {
      t.cv.width = d.width;
      t.cv.height = d.height;
      ctx2d(t.cv).putImageData(d, 0, 0);
    }
  } catch (e) {
    console.warn('layer thumbnail', e);
  }
  if (late.length > 1) ask();
}
// forget those of rows that are gone
export function keepThumbs(slots) {
  for (const k of kept.keys()) if (!slots.has(k)) kept.delete(k);
}
const fit = (w, h) => {
  const k = LONG / Math.max(w, h);
  return [Math.max(2, Math.round(w * k)), Math.max(2, Math.round(h * k))];
};
export function layerThumb(L) {
  const { id } = L;
  if (VL.isVec(L))
    return want('l' + id, VL.vecKey(L) + fonts, () => {
      const V = layerById(id);
      if (!V) return null;
      const b = VL.box(V),
        [w, h] = fit(b.w, b.h);
      return VL.draw(V, w, h);
    });
  const e = layerTexes.get(L.src);
  return want('l' + id, L.src + (e && e.src ? ':' + objId(e.src) : ''), () => {
    const V = layerById(id),
      src = V && layerTex(V, S.cur); // a hidden layer's picture is loaded for it; the panel is synced when it lands
    if (!src) return null;
    const [w, h] = fit(src.w, src.h);
    return new ImageData(new Uint8ClampedArray(E.readPicture(src, w, h).buffer), w, h);
  });
}
// what every picture made by the geometry pass depends on
const framing = () => {
  const P = state.P;
  return [objId(S.cur && S.cur.src), P.geo, P.spots, P.lensDist];
};
const range = (i, e) => Array.from({ length: Math.max(0, Math.min(e, MAXM) - i) }, (_, k) => i + k);
export function maskThumb(L) {
  const { id } = L,
    { masks } = state.P,
    h = layerMaskHead(L);
  return want('m' + id, JSON.stringify([framing(), maskStamp(state.P, range(h, maskGroupEnd(masks, h)))]), () => {
    const V = layerById(id),
      at = V ? layerMaskHead(V) : -1;
    return at < 0 ? null : liftThumb(S.cur, state.P, at, LONG);
  });
}
export function photoThumb() {
  const { masks } = state.P,
    cuts = masks.flatMap((_, i) => (isCut(masks, i) ? range(i, maskGroupEnd(masks, i)) : []));
  return want('photo', JSON.stringify([framing(), cuts.length ? maskStamp(state.P, cuts) : '']), () => liftThumb(S.cur, state.P, -1, LONG));
}
// a typeface that has loaded draws other letters
let fonts = 0;
if (document.fonts && document.fonts.addEventListener)
  document.fonts.addEventListener('loadingdone', () => {
    fonts++;
    if (S.cur && S.cur.P.layers.some(VL.isVec)) syncAll();
  });
