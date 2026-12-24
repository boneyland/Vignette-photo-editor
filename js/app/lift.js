// New layer from selection: the part of a photo that one mask group selects, as a picture of its own (Copy to layer, Cut to layer).
// Layers go under the develop, so the piece is the undeveloped photo, at the original's own size: healed, cleaned and lens
// corrected as the edit has it, and cut to the selection by its alpha. A layer's mask stays where it is on the photo when the
// layer is moved, so the selection is in the picture's own alpha, which moves with it.
import { E, GL } from './gl.js';
import { state } from '../core/state.js';
import { buildUniforms, cloneP, frameOverPhoto, maskGroupEnd, newP, outSize } from '../core/model.js';
import { ctx2d } from '../core/util.js';
import { VL } from '../layers.js';
import { freeDeblock, freeImpulse, freeStripes, freeTone, impulseFailed, impulseReady, sourceFor, syncMasks, withoutImpulse } from './render.js';
import { canvasBlob, originalSource } from './export.js';

const MAX_PX = 50e6, // the whole photo at the size the piece is cut from: more is cut from a smaller copy
  MARGIN = 64; // what the masks' blurred picture reaches past a tile, and a multiple of its coarsest step

// the group's own copy of everything that a brush or another edit changes in place while the tiles are drawn
export function liftRecipe(P) {
  const p = cloneP(P);
  p.layers = [];
  p.bg = null; // the piece takes the unlocked Background's tone and opacity as its layer's own (photoLook)
  for (const m of p.masks) if (m.raster) m.raster = m.raster.slice();
  return p;
}
// p: liftRecipe()'s; head: the first mask of the group; alive(): false when the photo went meanwhile. Resolves null when nothing
// is selected (or the photo went), else { blob: a PNG, place: where it goes (VL.pieceAt), small: the original was not to be had, uncleaned: a clean-up of the source failed }
export async function liftSelection(img, p, head, alive) {
  if (!GL || !img.src) return null;
  const gen = E.gen;
  const k = Math.max(1, (img.origW || img.w) / img.w),
    big = k > 1.001 ? await originalSource(img) : null,
    srcImg = big ? Object.assign({}, img, { src: big, alphaTex: big.alpha || img.alphaTex, dbk: null, stp: null, imp: null, impQ: null, tmo: null }) : img,
    full = big ? Math.min(k, (E.maxTex || 4096) / Math.max(img.w, img.h)) : 1,
    s = Math.min(full, Math.max(1, Math.sqrt(MAX_PX / (img.w * img.h)))),
    W = Math.round(img.w * s),
    H = Math.round(img.h * s),
    T = state.EXPORT_TILE,
    pipe = E.pipe();
  /** @type {{ x: number, y: number, w: number, h: number, px: Uint8ClampedArray<ArrayBuffer> }[]} */
  const parts = [];
  let uncleaned = false;
  try {
    if (!alive()) return null;
    await impulseReady(srcImg, p);
    uncleaned = impulseFailed(srcImg, p);
    if (uncleaned) p = withoutImpulse(p);
    const lens = frameOverPhoto(img, p.geo),
      flat = Object.assign({}, p, { geo: newP().geo });
    for (let y0 = 0; y0 < H; y0 += T)
      for (let x0 = 0; x0 < W; x0 += T) {
        if (!alive()) return null;
        const tw = Math.min(T, W - x0),
          th = Math.min(T, H - y0),
          rx = Math.max(0, x0 - MARGIN),
          ry = Math.max(0, y0 - MARGIN),
          rw = Math.min(W, x0 + tw + MARGIN) - rx,
          rh = Math.min(H, y0 + th + MARGIN) - ry,
          r = [rx / W, ry / H, rw / W, rh / H];
        await impulseReady(srcImg, p); // the view, or a snapshot compared in it, may have put another clean-up in its place
        if (!alive()) return null;
        if (impulseFailed(srcImg, p)) {
          uncleaned = true;
          p = withoutImpulse(p);
        }
        syncMasks(img, p); // the view may have put its own masks there between two tiles
        const u = buildUniforms(srcImg, flat, { scale: s, sel: -1, seed: 0, tile: r }),
          [fx, fy, fw, fh] = lens.tile;
        u.tile = [fx + r[0] * fw, fy + r[1] * fh, r[2] * fw, r[3] * fh];
        [u.fullW, u.fullH] = lens.size;
        u.M5[head * 4 + 1] = 2;
        if (E.gen !== gen) throw new Error('the graphics context was lost');
        const got = cropped(E.lift(pipe, sourceFor(srcImg, p), u, rw, rh), rw, x0 - rx, y0 - ry, tw, th);
        if (got) parts.push({ ...got, x: x0 + got.x, y: y0 + got.y });
        await new Promise(res => setTimeout(res, 0)); // keep the page responsive between tiles
      }
  } finally {
    E.freePipe(pipe);
    if (big) {
      freeDeblock(srcImg);
      freeStripes(srcImg);
      freeImpulse(srcImg);
      freeTone(srcImg);
      E.freeTex(big.tex);
      if (big.alpha) E.freeTex(big.alpha.tex);
    }
    state.lastPipeKey = '';
  }
  if (!parts.length) return null;
  const x = Math.min(...parts.map(q => q.x)),
    y = Math.min(...parts.map(q => q.y)),
    at = VL.pieceAt([x, y, Math.max(...parts.map(q => q.x + q.w)) - x, Math.max(...parts.map(q => q.y + q.h)) - y], W, H, img.w / img.h),
    cv = document.createElement('canvas');
  [cv.width, cv.height] = at.box.slice(2);
  const c = ctx2d(cv);
  for (const q of parts.splice(0)) c.putImageData(new ImageData(q.px, q.w, q.h), q.x - at.box[0], q.y - at.box[1]);
  const blob = await canvasBlob(cv, 'image/png');
  cv.width = cv.height = 0;
  if (!blob) throw new Error('the piece could not be encoded');
  return { blob, place: at.place, small: k > 1.001 && !big, uncleaned };
}
let layerPipe = /** @type {any} */ (null); // the thumbnails' own: the filmstrip's keeps its size
// A thumbnail for the Layers panel, framed as the photo is, `long` pixels on its long edge. head >= 0: the mask group it starts, as
// white on black, also when it is hidden; -1: the undeveloped photo, clear where masks make it transparent
export function liftThumb(img, P, head, long) {
  if (!GL || !img || !img.src) return null;
  const mask = head >= 0,
    [ow, oh] = outSize(img, P.geo),
    s = long / Math.max(ow, oh),
    w = Math.max(2, Math.round(ow * s)),
    h = Math.max(2, Math.round(oh * s)),
    p = Object.assign({}, P, { layers: [], bg: null, masks: P.masks.map((m, i) => (i === head ? Object.assign({}, m, { on: true }) : m)) });
  syncMasks(img, p);
  const u = buildUniforms(mask ? Object.assign({}, img, { alphaTex: null }) : img, p, { scale: s, sel: -1, seed: 0 });
  if (mask) for (let i = 0; i < u.nm; i++) u.M5[i * 4 + 1] = i === head ? 2 : 0;
  const px = E.lift((layerPipe = layerPipe || E.pipe()), img.src, u, w, h);
  if (mask)
    for (let i = 0; i < px.length; i += 4) {
      px[i] = px[i + 1] = px[i + 2] = px[i + 3];
      px[i + 3] = 255;
    }
  return new ImageData(new Uint8ClampedArray(px.buffer), w, h);
}
// the part of a tile (tw x th at tx, ty of px, which is w wide) that is not clear, or null
function cropped(px, w, tx, ty, tw, th) {
  let x0 = tw,
    x1 = -1,
    y0 = th,
    y1 = -1;
  for (let y = 0; y < th; y++)
    for (let x = 0, i = ((ty + y) * w + tx) * 4 + 3; x < tw; x++, i += 4)
      if (px[i]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
  if (x1 < 0) return null;
  const n = x1 - x0 + 1,
    out = new Uint8ClampedArray(n * (y1 - y0 + 1) * 4);
  for (let y = y0; y <= y1; y++) {
    const o = ((ty + y) * w + tx + x0) * 4;
    out.set(px.subarray(o, o + n * 4), (y - y0) * n * 4);
  }
  return { x: x0, y: y0, w: n, h: y1 - y0 + 1, px: out };
}
// the first mask of the group that mask h is in
export function groupHead(masks, h) {
  while (h > 0 && masks[h] && masks[h].op) h--;
  return h;
}
// the same, or why the group cannot be copied to a layer
export function liftHead(masks, i) {
  const h = groupHead(masks, i),
    m = masks[h];
  if (!m) return { head: -1, why: 'Select a mask first' };
  if (m.layer != null) return { head: h, why: 'This mask shapes a layer: select a mask of the photo' };
  if (!m.on) return { head: h, why: 'This mask is hidden: show it first' };
  return { head: h, why: '' };
}
// tells later whether the group headed by masks[h] is still as it is now: gives its first mask in the masks of that time, or null
export function watchGroup(masks, h) {
  const at = ms => {
      const i = ms.findIndex(m => m.id === masks[h].id);
      return i < 0 ? [] : ms.slice(i, maskGroupEnd(ms, i));
    },
    key = g => JSON.stringify([state.stampGen, g.map(m => ({ ...m, adj: 0, raster: 0, base: 0 }))]),
    was = at(masks),
    pixels = was.map(m => m.raster),
    before = key(was);
  return now => {
    const g = at(now);
    return g.length && key(g) === before && g.every((m, i) => m.raster === pixels[i]) ? g[0] : null;
  };
}
