import { VL } from '../layers.js';
import { S } from '../core/state.js';
import { E, GL } from './gl.js';
import { invalidate, syncAll, queueThumb } from './render.js';
import { dbGet, smallCanvas } from './library.js';
import { sourceOfDecoded } from './raw.js';
import { decodeOriginal, isSvgFile, svgMax } from './formats.js';
import { SRC_MAX } from './photos.js';
// ============================================================================
// Image layers: pictures over the photo with blend modes, opacity, placement and a mask (see js/layers.js). The
// originals are kept in the library's blob store; the recipe holds only their keys, so undo, snapshots and the library
// carry layers like any other setting.
// ============================================================================
const LAYER_MAX = Math.min(SRC_MAX, 3072); // a layer's working size (long edge); kept smaller than a photo to spare GPU memory
export const layerTexes = new Map(); // blob key -> { src: {tex, w, h}, t } once decoded, { loading } meanwhile, { missing } if it is gone
// vector layers (text, shapes): drawn at the resolution they cover in the working copy (twice it, so zooming in past
// 100% stays sharp), and drawn again at an export's size by sharpLayersAt
const vecTexes = new Map(); // vecKey + size -> { src: {tex, w, h}, t }
const VEC_KEEP = 16;
function vecMax() {
  return Math.min(E.maxTex || 4096, 4096);
}
function vecTexAt(L, ppu, maxPx, cache) {
  const [w, h] = VL.texSize(L, ppu, maxPx, !cache),
    key = VL.vecKey(L) + '@' + w + 'x' + h;
  if (cache) {
    const e = vecTexes.get(key);
    if (e) {
      e.t = performance.now();
      return e.src;
    }
  }
  let src;
  try {
    src = E.sourceFrom(VL.draw(L, w, h), w, h);
  } catch (e) {
    console.warn('vector layer', e);
    return null;
  }
  if (!cache) return src;
  vecTexes.set(key, { src, t: performance.now() });
  if (vecTexes.size > VEC_KEEP) {
    const old = [...vecTexes].sort((a, b) => a[1].t - b[1].t);
    for (const [k, e] of old.slice(0, vecTexes.size - VEC_KEEP)) {
      E.freeTex(e.src.tex);
      vecTexes.delete(k);
    }
  }
  return src;
}
// after a lost context is restored: every texture here belonged to the dead one, so forget them without freeing; they load again on demand
export function resetLayerTexes() {
  layerTexes.clear();
  vecTexes.clear();
}
function dropVecTexes() {
  for (const e of vecTexes.values()) E.freeTex(e.src.tex);
  vecTexes.clear();
}
if (document.fonts && document.fonts.addEventListener)
  document.fonts.addEventListener('loadingdone', () => {
    if (!GL) return;
    VL.clearMetrics();
    dropVecTexes();
    if (S.cur && S.cur.P.layers.some(VL.isVec)) {
      invalidate(0);
      queueThumb(S.cur);
      syncAll();
    }
  });
export function layerTex(L, img) {
  if (VL.isVec(L)) {
    if (!GL) return null;
    const I = img || S.cur;
    return I ? vecTexAt(L, I.h * 2, vecMax(), true) : null;
  }
  const e = layerTexes.get(L.src);
  if (e && e.src) {
    e.t = performance.now();
    return e.src;
  }
  if (!e) loadLayer(L.src);
  return null;
}
function loadLayer(key) {
  const had = layerTexes.get(key);
  if (had) return had.loading || Promise.resolve();
  /** @type {{ loading?: Promise<void> | null, src?: any, missing?: boolean, t?: number }} */
  const ent = {};
  layerTexes.set(key, ent);
  ent.loading = (async () => {
    try {
      const blob = await dbGet('blobs', key);
      if (!blob) ent.missing = true;
      else ent.src = await layerSource(blob);
    } catch (e) {
      console.warn('layer', e);
      ent.missing = true;
    }
    ent.loading = null;
    if (ent.src) {
      ent.t = performance.now();
      trimLayerTex();
      invalidate(0);
      if (S.cur) queueThumb(S.cur);
      syncAll();
    }
  })();
  return ent.loading;
}
// long: the long edge to decode at, LAYER_MAX unless an export asks for an SVG layer larger (sharpLayersAt); o.alpha keeps the bitmap's own transparency (straight alpha, which the layer shader multiplies by L.a), not matted on black
export async function layerSource(blob, long) {
  if (!GL) throw new Error('needs WebGL2');
  const lim = long || LAYER_MAX,
    svg = await isSvgFile(blob);
  const dec = await decodeOriginal(blob, lim, svg ? { alpha: true, svgLong: lim } : { alpha: true }),
    fsrc = sourceOfDecoded(dec, lim);
  if (fsrc) {
    if (dec.bmp && dec.bmp.close) dec.bmp.close();
    return fsrc.src;
  }
  const bmp = dec.bmp;
  let w = bmp.width,
    h = bmp.height,
    src = bmp;
  if (Math.max(w, h) > lim) {
    src = smallCanvas(bmp, w, h, lim);
    w = src.width;
    h = src.height;
  }
  const t = E.sourceFrom(src, w, h);
  if (bmp.close) bmp.close();
  return t;
}
// at most eight decoded layers stay on the GPU; the least recently drawn that neither the open photo nor one being rendered uses go first
export function trimLayerTex() {
  const used = new Set([S.cur, S.rendering].flatMap(i => (i ? i.P.layers.map(l => l.src) : []))),
    ready = [...layerTexes].filter(([k, e]) => e.src && !used.has(k)).sort((a, b) => a[1].t - b[1].t);
  let n = [...layerTexes.values()].filter(e => e.src).length;
  for (const [k, e] of ready) {
    if (n <= 8) break;
    E.freeTex(e.src.tex);
    layerTexes.delete(k);
    n--;
  }
}
// An export draws each SVG layer again at the size it covers there (layers otherwise stop at LAYER_MAX), so a logo or
// watermark stays sharp. s: output px per working-copy px. Gives blob key -> texture, for renderWith's o.layerTex.
// Vector layers are drawn again too, at the export's own resolution. Gives layer -> texture, all to be freed after.
export async function sharpLayersAt(img, p, s) {
  const want = new Map(),
    out = new Map();
  if (!GL) return out;
  for (const L of p.layers || []) {
    if (!L.on || L.opacity <= 0) continue;
    if (VL.isVec(L)) {
      await VL.fontsReady(L);
      const t = vecTexAt(L, img.h * s, svgMax(), false);
      if (t) out.set(L, t);
      continue;
    }
    const e = layerTexes.get(L.src);
    if (!e || !e.src) continue;
    const px = Math.ceil(Math.max(...VL.size(L, img.w / img.h)) * img.h * s);
    if (px > Math.max(e.src.w, e.src.h) * 1.05) want.set(L.src, Math.max(want.get(L.src) || 0, Math.min(svgMax(), px)));
  }
  for (const [key, px] of want) {
    try {
      const blob = await dbGet('blobs', key);
      if (blob && (await isSvgFile(blob))) {
        const t = await layerSource(blob, px);
        for (const L of p.layers) if (L.src === key && !out.has(L)) out.set(L, t);
      }
    } catch (e) {
      console.warn('svg layer', e);
    }
  }
  return out;
}
export async function layersReady(p) {
  await Promise.all(
    (p.layers || [])
      .filter(l => l.on)
      .map(l => {
        if (VL.isVec(l)) return VL.fontsReady(l);
        layerTex(l);
        const e = layerTexes.get(l.src);
        return e && e.loading;
      }),
  );
}
