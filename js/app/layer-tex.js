import { VL } from '../layers.js';
import { S, state } from '../core/state.js';
import { ctx2d } from '../core/util.js';
import { E, GL } from './gl.js';
import { invalidate, syncAll, queueThumb } from './render.js';
import { dbGet } from './library.js';
import { sourceOfDecoded } from './raw.js';
import { decodeOriginal, isSvgFile, mayHaveAlpha, svgMax } from './formats.js';
import { SRC_MAX } from './photos.js';
// ============================================================================
// Image layers: pictures over the photo with blend modes, opacity, placement and a mask (see js/layers.js). The
// originals are kept in the library's blob store; the recipe holds only their keys, so undo, snapshots and the library
// carry layers like any other setting.
// ============================================================================
const LAYER_MAX = Math.min(SRC_MAX, 3072); // a layer's working size (long edge); kept smaller than a photo to spare GPU memory
// a piece of the photo is decoded as large as the photo beside it, or it would look softer in place
export const layerMax = piece => (piece ? SRC_MAX : LAYER_MAX);
export const layerTexes = new Map(); // blob key -> { src: {tex, w, h}, t } once decoded, { loading } meanwhile, { missing } if it is gone
// vector layers (text, shapes): drawn at the resolution they cover in the working copy (twice it, so zooming in past
// 100% stays sharp), and drawn again at an export's size by sharpLayersAt
const vecTexes = new Map(); // vecKey + size -> { src: {tex, w, h}, t, by: the layer, when drawn after an edit of it }
const VEC_KEEP = 16;
function vecMax() {
  return Math.min(E.maxTex || 4096, 4096);
}
function drawVec(L, w, h) {
  try {
    return E.sourceFrom(VL.draw(L, w, h), w, h);
  } catch (e) {
    console.warn('vector layer', e);
    return null;
  }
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
  const src = drawVec(L, w, h);
  if (!src || !cache) return src;
  vecTexes.set(key, { src, t: performance.now(), by: edit.last === L ? L : null });
  if (vecTexes.size > VEC_KEEP) {
    const old = [...vecTexes].sort((a, b) => a[1].t - b[1].t);
    for (const [k, e] of old.slice(0, vecTexes.size - VEC_KEEP)) {
      E.freeTex(e.src.tex);
      vecTexes.delete(k);
    }
  }
  return src;
}
// While a slider, a colour or typing changes a text or shape layer, the view draws it at the size it is shown at (one draft at
// a time, never in the cache), and in full once the changes pause. Only renderMain() asks for drafts: thumbnails, previews
// and exports always draw in full.
const DRAFT_MAX = 2048, // a draft's long edge: zoomed in, a large layer is a little soft until the changes pause
  SETTLE_MS = 250;
/** @type {{ L: any, last: any, key: string, src: any, timer: any }} L: the layer being changed; last: the one changed last */
const edit = { L: null, last: null, key: '', src: null, timer: 0 };
function dropDraft() {
  if (edit.src) E.freeTex(edit.src.tex);
  edit.src = null;
  edit.key = '';
}
// call after each change of a layer's drawing that more changes may follow
export function vecEditing(L) {
  if (!GL) return;
  clearTimeout(edit.timer);
  edit.L = edit.last = L;
  // what an earlier pause drew in full is out of date
  const now = VL.vecKey(L) + '@';
  for (const [k, e] of vecTexes)
    if (e.by === L && !k.startsWith(now)) {
      E.freeTex(e.src.tex);
      vecTexes.delete(k);
    }
  edit.timer = setTimeout(() => {
    edit.L = null;
    dropDraft();
    invalidate(0);
  }, SETTLE_MS);
}
function draftTex(L, ppu) {
  const [w, h] = VL.texSize(L, ppu, Math.min(DRAFT_MAX, vecMax())),
    key = VL.vecKey(L) + '@' + w + 'x' + h;
  if (edit.key === key) return edit.src;
  const src = drawVec(L, w, h);
  dropDraft();
  if (src) Object.assign(edit, { src, key });
  return src;
}
// after a lost context is restored: every texture here belonged to the dead one, so forget them without freeing; they load again on demand
export function resetLayerTexes() {
  layerTexes.clear();
  vecTexes.clear();
  edit.src = null;
  edit.key = '';
}
function dropVecTexes() {
  dropDraft();
  for (const e of vecTexes.values()) E.freeTex(e.src.tex);
  vecTexes.clear();
}
if (document.fonts && document.fonts.addEventListener)
  document.fonts.addEventListener('loadingdone', () => {
    if (!GL) return;
    VL.clearMetrics();
    dropVecTexes();
    const inSnap = snapLayers().some(VL.isVec);
    if (inSnap) state.snapKey = '';
    if (S.cur && (inSnap || S.cur.P.layers.some(VL.isVec))) {
      invalidate(0);
      queueThumb(S.cur);
      syncAll();
    }
  });
// the layers of the snapshot compared in the split: its side is drawn once, so what lands late clears its key
const snapLayers = () => (S.cmpSnap && S.cmpSnap.snap && S.cmpSnap.snap.P.layers) || [];
// shown: the photo's height in the pixels of the view being drawn, when a draft will do
export function layerTex(L, img, shown) {
  if (VL.isVec(L)) {
    if (!GL) return null;
    const I = img || S.cur;
    if (!I) return null;
    if (shown && edit.L === L) {
      const [w, h] = VL.texSize(L, I.h * 2, vecMax());
      if (!vecTexes.has(VL.vecKey(L) + '@' + w + 'x' + h)) return draftTex(L, Math.min(shown, I.h * 2));
    }
    return vecTexAt(L, I.h * 2, vecMax(), true);
  }
  const e = layerTexes.get(L.src);
  if (e && e.src) {
    e.t = performance.now();
    return e.src;
  }
  if (!e) loadLayer(L.src, L.piece);
  return null;
}
function loadLayer(key, piece) {
  const had = layerTexes.get(key);
  if (had) return had.loading || Promise.resolve();
  /** @type {{ loading?: Promise<void> | null, src?: any, missing?: boolean, t?: number }} */
  const ent = {};
  layerTexes.set(key, ent);
  ent.loading = (async () => {
    try {
      const blob = await dbGet('blobs', key);
      if (!blob) ent.missing = true;
      else ent.src = await layerSource(blob, layerMax(piece), piece);
    } catch (e) {
      console.warn('layer', e);
      ent.missing = true;
    }
    ent.loading = null;
    if (ent.src) {
      ent.t = performance.now();
      trimLayerTex();
      if (snapLayers().some(l => l.src === key)) state.snapKey = '';
      invalidate(0);
      if (S.cur) queueThumb(S.cur);
      syncAll();
    }
  })();
  return ent.loading;
}
// long: the long edge to decode at, LAYER_MAX unless it is a piece of the photo (layerMax) or an export asks for one or an SVG layer larger (sharpLayersAt); alpha: true keeps the bitmap's own transparency, not matted on black, and E.premul() readies it for filtering
// piece: it was cut from the photo; `see` on the result is then the part of it that shows (layerSee)
export async function layerSource(blob, long, piece = false) {
  if (!GL) throw new Error('needs WebGL2');
  const lim = long || LAYER_MAX,
    svg = await isSvgFile(blob);
  const dec = await decodeOriginal(blob, lim, svg ? { alpha: true, svgLong: lim } : { alpha: true }),
    fsrc = sourceOfDecoded(dec, lim);
  if (fsrc) {
    if (dec.bmp && dec.bmp.close) dec.bmp.close();
    return fsrc.src;
  }
  const bmp = dec.bmp,
    k = Math.min(1, lim / Math.max(bmp.width, bmp.height)),
    w = Math.max(1, Math.round(bmp.width * k)),
    h = Math.max(1, Math.round(bmp.height * k));
  let src = bmp,
    see = /** @type {number[] | null} */ (null);
  // a transparent picture goes through a canvas: WebGL takes a bitmap's colours as they are kept, already times the alpha, but
  // gives a canvas's straight, as E.premul() needs them
  const clear = svg || dec.transparent || (await mayHaveAlpha(blob));
  if (clear || k < 1) {
    src = document.createElement('canvas');
    src.width = w;
    src.height = h;
    const x = ctx2d(src);
    x.imageSmoothingQuality = 'high';
    x.drawImage(bmp, 0, 0, w, h);
    if (piece && clear) see = shows(x, w, h);
  }
  const t = E.sourceFrom(src, w, h);
  if (bmp.close) bmp.close();
  return Object.assign(clear ? E.premul(t) : t, { whole: k === 1 && !svg, see }); // whole: all the pixels it has
}
// The part of a picture that is not clear, [left, top, right, bottom] in 0..1; null when all of it is clear. A piece has only a
// narrow clear margin (VL.pieceAt), so it is read in strips from each edge until something shows
const STRIP = 32;
function shows(x, w, h) {
  // how many clear lines there are at one edge; across: rows, else columns
  const margin = (across, end) => {
    const all = across ? h : w;
    for (let from = 0; from < all; from += STRIP) {
      const n = Math.min(STRIP, all - from),
        o = end ? all - from - n : from,
        d = (across ? x.getImageData(0, o, w, n) : x.getImageData(o, 0, n, h)).data;
      let first = n;
      for (let i = 3, p = 0; i < d.length; i += 4, p++) {
        if (!d[i]) continue;
        const line = across ? Math.floor(p / w) : p % n;
        first = Math.min(first, end ? n - 1 - line : line);
      }
      if (first < n) return from + first;
    }
    return all;
  };
  const top = margin(true, false);
  if (top === h) return null;
  return [margin(false, false) / w, top / h, 1 - margin(false, true) / w, 1 - margin(true, true) / h];
}
// the part that shows of a piece cut from the photo, which has a clear margin round it: its box and Fit inside go by this. Null for
// any other layer, and until the piece is decoded: then it is all of it
export const layerSee = L => (L.piece && layerTexes.get(L.src)?.src?.see) || null;
// at most eight decoded layers stay on the GPU; the least recently drawn that neither the open photo, the snapshot compared with it nor one being rendered uses go first
export function trimLayerTex() {
  const used = new Set(
      [S.cur, S.rendering]
        .flatMap(i => (i ? i.P.layers : []))
        .concat(snapLayers())
        .map(l => l.src),
    ),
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
// watermark stays sharp, and so does a piece copied out of the photo, which is as sharp as the photo beside it. s: output px per working-copy px. Gives blob key -> texture, for renderWith's o.layerTex.
// Vector layers are drawn again too, at the export's own resolution. Gives layer -> texture, all to be freed after; when it
// throws, it has freed them itself. They are all held at once, as each of the export's tiles draws every layer.
export async function sharpLayersAt(img, p, s) {
  const want = new Map(),
    out = new Map();
  if (!GL) return out;
  try {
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
      if (L.piece && e.src.whole) continue;
      const px = Math.ceil(Math.max(...VL.size(L, img.w / img.h)) * img.h * s);
      // a piece: a little over, so one that fits the export pixel for pixel is not resampled for a rounding
      const lim = L.piece ? Math.min(E.maxTex || 4096, Math.ceil(px * 1.02)) : Math.min(svgMax(), px);
      if (px > Math.max(e.src.w, e.src.h) * (L.piece ? 1 : 1.05)) want.set(L.src, Math.max(want.get(L.src) || 0, lim));
    }
    for (const [key, px] of want) {
      try {
        const blob = await dbGet('blobs', key),
          users = p.layers.filter(L => L.src === key);
        if (blob && users.length && (users[0].piece || (await isSvgFile(blob)))) {
          const t = await layerSource(blob, px);
          for (const L of users) out.set(L, t);
        }
      } catch (e) {
        console.warn('layer at export size', e);
      }
    }
  } catch (e) {
    for (const t of new Set(out.values())) E.freeTex(t.tex);
    throw e;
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
