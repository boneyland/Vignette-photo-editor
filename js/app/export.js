// Export: tiled rendering of the original, the encoders and file names (docs/es-modules-migration.md, step 2.6). The pixel
// conversion and the metadata writers are in export-data.js.
import { E, GL } from './gl.js';
import { store, S, state, curPhoto } from '../core/state.js';
import { cloneP, isClear, newP, outSize } from '../core/model.js';
import { frameLayout, fitFramed } from '../core/frame-layout.js';
import {
  syncMasks,
  settleAnims,
  floatReady,
  impulseReady,
  impulseFailed,
  freeImpulse,
  freeStripes,
  freeDeblock,
  freeTone,
  renderWith,
  withoutImpulse,
} from './render.js';
import { cpuRender, cpuFlat } from './fallback2d.js';
import { smallCanvas } from './library.js';
import { sourceOfDecoded } from './raw.js';
import { decodeOriginal, applyCov, svgOpts } from './formats.js';
import { ICC_ROOM, exifSegment, exifTags, pngMeta, samples16, widen16, withExif } from './export-data.js';
import { encodePng16 } from './png16.js';
import { APP_NAME, APP_SLUG } from '../core/constants.js';
import { layerTex, sharpLayersAt, layersReady } from './layer-tex.js';
import { libOriginal } from './folders.js';
import { sendZips } from './zip.js';
import { hooks } from '../core/hooks.js';
import { ctx2d } from '../core/util.js';

export const canvasBlob = (cv, type, q) => new Promise(res => cv.toBlob(res, type, q));
export function rawOf(p) {
  const r = newP();
  r.geo = JSON.parse(JSON.stringify(p.geo));
  r.spots = JSON.parse(JSON.stringify(p.spots || []));
  return r;
}
export function cornerMark(x, W, H) {
  const fs = Math.max(11, Math.round(Math.min(W, H) * 0.022));
  x.save();
  x.font = '500 ' + fs + 'px Inter, system-ui, sans-serif';
  x.textAlign = 'right';
  x.textBaseline = 'alphabetic';
  x.shadowColor = 'rgba(0,0,0,.6)';
  x.shadowBlur = fs * 0.5;
  x.fillStyle = 'rgba(255,255,255,.86)';
  x.fillText('edited in ' + APP_NAME, W - fs * 0.9, H - fs * 0.8);
  x.restore();
}
export function composePair(after, before, layout, mark) {
  const w = after.width,
    h = after.height,
    cv = document.createElement('canvas'),
    fs = Math.max(10, Math.round(Math.min(w, h) * 0.02));
  const tag = (x, t, px, py) => {
    x.save();
    x.font = '600 ' + fs + 'px Inter, system-ui, sans-serif';
    x.textBaseline = 'top';
    const tw = x.measureText(t).width;
    x.fillStyle = 'rgba(0,0,0,.55)';
    x.fillRect(px, py, tw + fs * 1.2, fs * 1.9);
    x.fillStyle = '#fff';
    x.fillText(t, px + fs * 0.6, py + fs * 0.45);
    x.restore();
  };
  let x;
  if (layout === 'pair') {
    const gap = Math.max(2, Math.round(w * 0.012));
    cv.width = w * 2 + gap;
    cv.height = h;
    x = ctx2d(cv);
    x.fillStyle = '#0c0c0c';
    x.fillRect(0, 0, cv.width, cv.height);
    x.drawImage(before, 0, 0);
    x.drawImage(after, w + gap, 0);
    tag(x, 'BEFORE', fs, fs);
    tag(x, 'AFTER', w + gap + fs, fs);
  } else {
    cv.width = w;
    cv.height = h;
    x = ctx2d(cv);
    x.drawImage(after, 0, 0);
    x.drawImage(before, 0, 0, w >> 1, h, 0, 0, w >> 1, h);
    x.fillStyle = '#fff';
    x.fillRect((w >> 1) - 1, 0, Math.max(2, Math.round(w / 600)), h);
    tag(x, 'BEFORE', fs, fs);
    tag(x, 'AFTER', (w >> 1) + fs, fs);
  }
  if (mark) cornerMark(x, cv.width, cv.height);
  return cv;
}
// the one file-name rule: letters and digits of any script (café, 東京), '_' and '-' kept, spaces become '-', lower case,
// at most 120 characters, 'photo' when nothing is left
export const safeBase = name =>
  [
    ...String(name == null ? '' : name)
      .normalize('NFC')
      .replace(/[^\p{L}\p{M}\p{N}_\- ]+/gu, '')
      .trim()
      .replace(/\s+/g, '-')
      .toLowerCase(),
  ]
    .slice(0, 120) // characters, not UTF-16 units, so a pair is never cut in half
    .join('')
    .replace(/-+$/, '') || 'photo';
export const fileBase = () => safeBase(curPhoto().name);

// ============================================================================
// Export. The edit is made on a working copy (at most SRC_MAX px); an export
// renders the original file at its own size, in tiles, so a 24 MP photo comes
// out at 24 MP. Camera metadata is written back into every format. The dialog
// leads with three destinations (Post, Story, Carousel) and keeps the file
// settings under More.
// ============================================================================
state.EXPORT_TILE = 1536;
// the size the edit renders at when nothing limits it: the original's pixels through the crop
export function fullOutSize(img, p) {
  const [ow, oh] = outSize(img, (p || state.P).geo),
    k = img.origW && img.origW > img.w ? img.origW / img.w : 1;
  return [Math.round(ow * k), Math.round(oh * k)];
}
// decode the original file at full size for this export (library photos keep it in IndexedDB)
export async function originalSource(img) {
  if (!GL || !img.dbid || !(img.origW > img.w)) return null;
  const blob = img.lib ? await libOriginal(img) : null;
  if (!blob) return null;
  let bmp, dec;
  try {
    dec = await decodeOriginal(blob, E.maxTex || 4096, svgOpts(img));
    bmp = dec.bmp;
  } catch (e) {
    console.warn('original', e);
    return null;
  }
  const fsrc = sourceOfDecoded(dec, E.maxTex || 4096);
  if (fsrc) {
    if (bmp.close) bmp.close();
    if (dec.alpha && img.alphaTex) fsrc.src.alpha = E.alphaFrom(dec.alpha);
    return fsrc.src;
  }
  let w = bmp.width,
    h = bmp.height,
    src = bmp;
  const lim = E.maxTex || 4096;
  if (Math.max(w, h) > lim) {
    const k = lim / Math.max(w, h);
    w = Math.round(w * k);
    h = Math.round(h * k);
    src = smallCanvas(bmp, bmp.width, bmp.height, Math.max(w, h));
  }
  const t = E.sourceFrom(src, w, h);
  if (bmp.close) bmp.close();
  if (dec.alpha && img.alphaTex) t.alpha = E.alphaFrom(dec.alpha); // a transparent original's alpha at the same size
  return t;
}
// render p at w x h through the full pipeline, in overlapping tiles; returns a 2-D canvas
// keepAlpha: a transparent picture keeps its alpha (PNG, WebP, TIFF); otherwise it is put on white
/** @returns {Promise<any>} a canvas, or with deep a {w, h, ch, px} */
// deep: read the finished frame back as floats and return {w, h, ch, px} (px: Uint16Array, ch 3 or 4 with alpha) instead of a canvas
export async function renderTiled(img, p, w, h, sharp, onProgress, keepAlpha, deep) {
  if (!GL) {
    const c = keepAlpha ? cpuRender(img, p, w, h, false).after : cpuFlat(img, p, w, h);
    if (!deep) return c;
    const d = ctx2d(c).getImageData(0, 0, c.width, c.height).data,
      alpha = !!(keepAlpha && img.seeThrough);
    return { w: c.width, h: c.height, ch: alpha ? 4 : 3, px: widen16(d, alpha, c.width * c.height) };
  }
  await floatReady(img);
  const gen = E.gen;
  if (deep && w * h > 100e6) throw new Error('a 16-bit export of more than 100 megapixels does not fit in memory');
  const dch = keepAlpha && isClear(img, p) ? 4 : 3,
    D = deep ? { w, h, ch: dch, px: new Uint16Array(w * h * dch) } : null;
  const [ow] = outSize(img, p.geo),
    long = Math.max(w, h);
  const s = w / ow; // output px per working-copy px, what the pipeline calls scale
  const big = s > 1.001 ? await originalSource(img) : null; // more pixels than the working copy has: read the original
  // the full-size copy gets its own cleaned sources, so the working copy's are neither used nor freed here
  const srcImg = big
    ? Object.assign({}, img, { src: big, alphaTex: big.alpha || img.alphaTex, trans: img.trans, dbk: null, stp: null, imp: null, impQ: null, tmo: null })
    : img;
  /** @type {HTMLCanvasElement | null} */
  let cv = null,
    /** @type {any} */
    pipe = null,
    uncleaned = false,
    /** @type {Map<any, any>} */
    sharpL = new Map();
  // from here on everything made for this export is freed, whatever fails
  try {
    await impulseReady(srcImg, p);
    uncleaned = impulseFailed(srcImg, p);
    if (uncleaned) p = withoutImpulse(p);
    await layersReady(p);
    sharpL = await sharpLayersAt(img, p, s);
    const lt = sharpL.size ? L => sharpL.get(L) || layerTex(L, srcImg) : undefined;
    if (!D) {
      cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
    }
    const x = cv ? ctx2d(cv) : null;
    if (!D && !x) throw new Error('canvas');
    // the margin covers what the passes reach; debanding reaches 1% to 4% of the long edge, past 512 px on a very large export
    const db = (p.deband || 0) / 100,
      T = state.EXPORT_TILE,
      M = Math.max(Math.min(512, Math.max(48, Math.round(long * 0.06))), db > 0 ? Math.ceil(long * (0.01 + 0.03 * db)) + 8 : 0);
    pipe = E.pipe();
    pipe.deep = !!D;
    const one = w <= T + 2 * M && h <= T + 2 * M;
    const nx = one ? 1 : Math.ceil(w / T),
      ny = one ? 1 : Math.ceil(h / T);
    let done = 0;
    for (let ty = 0; ty < ny; ty++)
      for (let tx = 0; tx < nx; tx++) {
        const x0 = one ? 0 : tx * T,
          y0 = one ? 0 : ty * T,
          tw = one ? w : Math.min(T, w - x0),
          th = one ? h : Math.min(T, h - y0);
        const rx = Math.max(0, x0 - M),
          ry = Math.max(0, y0 - M),
          rw = Math.min(w, x0 + tw + M) - rx,
          rh = Math.min(h, y0 + th + M) - ry;
        // the view, or a snapshot compared in it, may have put another setting's clean-up in the place of this one
        await impulseReady(srcImg, p);
        if (impulseFailed(srcImg, p)) {
          uncleaned = true;
          p = withoutImpulse(p);
        }
        syncMasks(img, p); // the view may have put the open photo's masks there between two tiles
        renderWith(pipe, srcImg, p, rw, rh, 0, {
          scale: s,
          sel: -1,
          outSharp: [0, 0.4, 0.8, 1.3][sharp || 0],
          seed: 0,
          tile: [rx / w, ry / h, rw / w, rh / h],
          longPx: long,
          layerTex: lt,
        });
        if (E.lost || E.gen !== gen || pipe.w !== rw || pipe.h !== rh) throw new Error('the graphics context was lost (out of GPU memory?) while exporting');
        if (D) {
          const t = tile16(pipe, D.ch === 4, rw, rh);
          for (let y = 0; y < th; y++) {
            const so = ((y0 - ry + y) * rw + (x0 - rx)) * D.ch;
            D.px.set(t.subarray(so, so + tw * D.ch), ((y0 + y) * w + x0) * D.ch);
          }
        } else {
          const px = applyCov(E.readFinal(pipe), pipe, keepAlpha);
          x?.putImageData(new ImageData(new Uint8ClampedArray(px.buffer), rw, rh), rx, ry, x0 - rx, y0 - ry, tw, th);
        }
        done++;
        if (onProgress) onProgress(done / (nx * ny));
        if (nx * ny > 1) await new Promise(r => setTimeout(r, 0)); // keep the page responsive between tiles
      }
  } finally {
    if (pipe) E.freePipe(pipe);
    for (const t of new Set(sharpL.values())) E.freeTex(t.tex);
    if (big) {
      freeDeblock(srcImg);
      freeStripes(srcImg);
      freeImpulse(srcImg);
      freeTone(srcImg);
      E.freeTex(big.tex);
      if (big.alpha) E.freeTex(big.alpha.tex);
    }
    state.lastPipeKey = '';
    state.lutKey = '';
  }
  // the original has more pixels but could not be read, or a clean-up of the source failed: the caller says so
  const out = /** @type {any} */ (D || cv);
  if (!big && s > 1.001 && img.origW > img.w) out.fromCopy = true;
  if (uncleaned) out.uncleaned = true;
  return out;
}
// the finished frame of a deep pipe as 16-bit samples, RGB or RGBA; without float targets it is the 8-bit frame widened
function tile16(pipe, alpha, rw, rh) {
  const n = rw * rh;
  if (!E.float) return widen16(applyCov(E.readFinal(pipe), pipe, alpha), alpha, n);
  const f = E.readFinalF(pipe);
  return samples16(f, pipe.clear ? E.readCov(pipe) : null, alpha, n);
}
// a small canvas of a deep render, for the dialog's thumbnail
function preview16(D, long) {
  const k = Math.min(1, long / Math.max(D.w, D.h)),
    w = Math.max(1, Math.round(D.w * k)),
    h = Math.max(1, Math.round(D.h * k)),
    cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const x = ctx2d(cv),
    im = x.createImageData(w, h);
  for (let y = 0; y < h; y++)
    for (let xx = 0; xx < w; xx++) {
      const s = (Math.min(D.h - 1, Math.floor(y / k)) * D.w + Math.min(D.w - 1, Math.floor(xx / k))) * D.ch,
        d = (y * w + xx) * 4;
      im.data[d] = D.px[s] >> 8;
      im.data[d + 1] = D.px[s + 1] >> 8;
      im.data[d + 2] = D.px[s + 2] >> 8;
      im.data[d + 3] = D.ch === 4 ? D.px[s + 3] >> 8 : 255;
    }
  x.putImageData(im, 0, 0);
  return cv;
}

// one small tile, synchronously (the first-screen hero prints)
export function renderTiledSync(img, p, w, h) {
  if (!GL || Math.max(w, h) > state.EXPORT_TILE) return null;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const x = ctx2d(cv);
  if (!x) return null;
  const [ow] = outSize(img, p.geo),
    pipe = E.pipe();
  syncMasks(img, p);
  try {
    renderWith(pipe, img, p, w, h, 0, { scale: w / ow, sel: -1, outSharp: 0.4, seed: 0, longPx: Math.max(w, h) });
    const px = applyCov(E.readFinal(pipe), pipe, false);
    x.putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
  } finally {
    E.freePipe(pipe);
    state.lastPipeKey = '';
    state.lutKey = '';
  }
  return cv;
}
// ---- sizing ------------------------------------------------------------------------------------------
// the photo comes out in its frame: not in a before/after pair or split, nor in a 16-bit file (a Post or Story has its own size)
const inFrame = o => o.frame !== false && !o.target && o.layout !== 'pair' && o.layout !== 'split' && !deep16(o);
// EXP.size: {mode: 'full' | 'long' | 'mp' | 'bytes', long, mp, mb}. The photo's own size, without its frame, but small enough that both fit on a canvas
export function exportDims(img, p, o) {
  const [fw, fh] = fullOutSize(img, p),
    full = Math.max(fw, fh);
  let long = full;
  const sz = o.size || { mode: o.long ? 'long' : 'full', long: o.long };
  if (sz.mode === 'long' && sz.long) long = Math.min(full, sz.long);
  if (sz.mode === 'mp' && sz.mp) long = Math.min(full, Math.round(Math.sqrt((sz.mp * 1e6 * Math.max(fw, fh)) / Math.min(fw, fh))));
  long = Math.min(long, GL ? 16384 : 4096);
  const s = long / full,
    w = Math.max(8, Math.round(fw * s)),
    h = Math.max(8, Math.round(fh * s));
  return inFrame(o) ? fitFramed(w, h, p.frame) : [w, h];
}
// the size of the file that comes out, frame and destination included
export function exportOutDims(img, p, o) {
  if (o.target === 'post') return [1080, 1350];
  if (o.target === 'story') return [1080, 1920];
  const [w, h] = exportDims(img, p, o);
  if (o.layout === 'pair') return [w * 2 + Math.max(2, Math.round(w * 0.012)), h];
  const L = inFrame(o) ? frameLayout(w, h, p.frame) : null;
  return L ? [Math.round(L.W), Math.round(L.H)] : [w, h];
}
// Encode the canvas as JPEG or WebP. With maxBytes: bisect the quality between 0.35 and the asked-for one; if even the lowest is
// too big, shrink the picture (always encoded at that lowest quality, which is where the size estimate comes from) until it fits,
// in at most 5 rounds. PNG has no quality to trade, so the cap does not apply to it (capHonoured says which formats it applies to).
// -> {blob, w, h}: the size of the picture in the file, smaller than the canvas's when it had to shrink.
export async function encodeTo(cv, fmt, q, maxBytes) {
  const type = fmt === 'png' ? 'image/png' : fmt === 'webp' ? 'image/webp' : 'image/jpeg';
  const whole = blob => ({ blob, w: cv.width, h: cv.height });
  if (!maxBytes || fmt === 'png') return whole(await canvasBlob(cv, type, fmt === 'png' ? undefined : (q || 90) / 100));
  let lo = 0.35,
    hi = Math.min(0.98, (q || 92) / 100),
    best = null; // a few rounds of bisection on quality
  let b = await canvasBlob(cv, type, hi);
  if (!b || b.type !== type || b.size <= maxBytes) return whole(b); // (a browser without the encoder gives a PNG: nothing to search)
  for (let i = 0; i < 6; i++) {
    const m = (lo + hi) / 2;
    b = await canvasBlob(cv, type, m);
    if (!b) break;
    if (b.size <= maxBytes) {
      best = b;
      lo = m;
    } else hi = m;
  }
  if (best) return whole(best);
  // nothing fitted down to the lowest quality: scale the picture down, at that quality, until the file fits
  const q0 = 0.35;
  b = await canvasBlob(cv, type, q0);
  let scale = 1,
    w = cv.width,
    h = cv.height;
  for (let i = 0; i < 5 && b && b.size > maxBytes; i++) {
    const k = Math.sqrt(maxBytes / b.size) * 0.95,
      s2 = Math.max(scale * k, 64 / Math.min(cv.width, cv.height));
    if (s2 >= scale) break; // already at the smallest size
    scale = s2;
    const c2 = document.createElement('canvas');
    c2.width = Math.max(1, Math.round(cv.width * scale));
    c2.height = Math.max(1, Math.round(cv.height * scale));
    const x = ctx2d(c2);
    x.imageSmoothingQuality = 'high';
    x.drawImage(cv, 0, 0, c2.width, c2.height);
    b = await canvasBlob(c2, type, q0);
    w = c2.width;
    h = c2.height;
  }
  return { blob: b, w, h };
}
// the formats the "File size" limit applies to: those with a quality to trade (not PNG, nor the 16-bit PNG and TIFF)
export const capHonoured = o => !deep16(o) && (o.fmt === 'jpg' || o.fmt === 'jpeg' || o.fmt === 'webp');
// an upper bound on what withExif adds to a file, so the size limit can leave room for it. Deliberately generous: ICC_ROOM is
// always in it, though Chromium's encoder writes a profile of its own and withExif then adds none, which leaves about 1 KB unused
export function metaReserve(img, o) {
  const seg = exifSegment(o.camera === false || !img ? null : img.exif, o),
    txt = (s, k) => (s ? 12 + k + 1 + Math.min(String(s).length, 200) : 0);
  return seg.length + ICC_ROOM + 18 + 12 + txt(o.copyright, 9) + txt(o.artist, 6) + txt(APP_NAME, 8);
}
// the Export dialog's saved Camera details, Author and Copyright, for an export that does not pass its own
export function savedMeta() {
  const v = store.get('export2', {}) || {};
  return { camera: v.exif !== false, artist: typeof v.artist === 'string' ? v.artist : '', copyright: typeof v.copyright === 'string' ? v.copyright : '' };
}
export function coverInto(src, W, H, fill) {
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const x = ctx2d(cv);
  x.imageSmoothingQuality = 'high';
  if (fill === 'blur') {
    const s = Math.max(W / src.width, H / src.height) * 1.15;
    x.filter = 'blur(' + Math.round(W * 0.04) + 'px) brightness(.72) saturate(1.1)';
    x.drawImage(src, (W - src.width * s) / 2, (H - src.height * s) / 2, src.width * s, src.height * s);
    x.filter = 'none';
    const k = Math.min((W * 0.9) / src.width, (H * 0.8) / src.height),
      w = src.width * k,
      h = src.height * k;
    x.shadowColor = 'rgba(0,0,0,.45)';
    x.shadowBlur = W * 0.03;
    x.shadowOffsetY = W * 0.01;
    x.drawImage(src, (W - w) / 2, (H - h) / 2, w, h);
    return cv;
  }
  if (fill && fill[0] === '#') {
    x.fillStyle = fill;
    x.fillRect(0, 0, W, H);
    const k = Math.min((W * 0.92) / src.width, (H * 0.92) / src.height),
      w = src.width * k,
      h = src.height * k;
    x.drawImage(src, (W - w) / 2, (H - h) / 2, w, h);
    return cv;
  }
  const s = Math.max(W / src.width, H / src.height);
  x.drawImage(src, (W - src.width * s) / 2, (H - src.height * s) * 0.42, src.width * s, src.height * s);
  return cv;
}
// 16 bits a channel: a PNG with o.depth 16, or a TIFF (always 16)
export const deep16 = o => o.fmt === 'tif' || o.fmt === 'tiff' || (o.fmt === 'png' && o.depth === 16);
// a Post or Story puts a framed photo on paper of its own shape
const targetFrame = (F, target) => (F.style === 'none' ? F : Object.assign({}, F, { aspect: target === 'post' ? '4:5' : '9:16' }));
// o: {size | long, fmt, depth, q, sharp, layout, mark, frame, target, fill, exif, maxBytes, onProgress} -> {blob, w, h, fmt}
export async function renderExport(o) {
  o = o || {};
  // what the caller leaves out (an agent, the library, a batch) comes from the saved Export settings; a value it sets, even exif:false or '', wins
  const sv = savedMeta();
  o = Object.assign({}, o, {
    exif: o.exif === undefined ? sv.camera : o.exif,
    artist: o.artist === undefined ? sv.artist : o.artist,
    copyright: o.copyright === undefined ? sv.copyright : o.copyright,
  });
  // the photo and recipe: the open ones, or those withPhoto() hands over. A copy, so an edit made meanwhile does not show in half the tiles
  if (!o.img) settleAnims();
  const img = o.img || S.cur,
    P = cloneP(o.P || state.P),
    pair = o.layout === 'pair' || o.layout === 'split';
  let [w, h] = exportDims(img, P, o);
  if (o.target) {
    // just enough pixels to fill the destination
    const W = 1080,
      H = o.target === 'post' ? 1350 : 1920,
      [fw, fh] = fullOutSize(img, P),
      s = Math.min(1, Math.max(W / fw, H / fh) * 1.02);
    w = Math.max(8, Math.round(fw * s));
    h = Math.max(8, Math.round(fh * s));
    if (o.frame !== false) [w, h] = fitFramed(w, h, targetFrame(P.frame, o.target)); // a long panorama, on paper of the destination's shape
  }
  if (pair) {
    const lim = Math.min(E.maxTex || 4096, 4096) / Math.max(w, h);
    if (lim < 1) {
      w = Math.round(w * lim);
      h = Math.round(h * lim);
    }
  }
  if (deep16(o) && !o.target && !pair) {
    // 16-bit PNG or TIFF: no canvas on the way (a canvas holds 8 bits), so no frame, date or text either
    const tif = o.fmt === 'tif' || o.fmt === 'tiff',
      framed = o.frame !== false && (P.frame.style !== 'none' || P.frame.date || P.text.length > 0),
      D = await renderTiled(img, P, w, h, o.sharp, o.onProgress, true, true);
    let blob;
    if (tif) {
      // the same tags as the other formats' EXIF: the copyright and author always, the camera fields when kept
      const { VignetteStack } = await import('../stack.js'),
        t = exifTags(o.exif !== false && img ? img.exif : null, { artist: o.artist, copyright: o.copyright, w: D.w, h: D.h }),
        arr = (/** @type {{tag: number, type: number, val: any[]}[]} */ l) => l.map(e => [e.tag, e.type, e.val]);
      blob = await VignetteStack.tiff16(D.px, D.w, D.h, { spp: D.ch, software: APP_NAME, ifd0: arr(t.ifd0), exif: arr(t.exif) });
    } else {
      // the metadata goes in as the file is written, so the finished PNG is not read back
      const m = { camera: o.exif !== false, artist: o.artist, copyright: o.copyright, w: D.w, h: D.h };
      let meta;
      try {
        meta = pngMeta(exifSegment(m.camera && img ? img.exif : null, m).subarray(10), m);
      } catch (e) {
        console.warn('export metadata', e);
      }
      blob = await encodePng16(D.px, D.w, D.h, D.ch, { meta });
    }
    return {
      blob,
      w: D.w,
      h: D.h,
      fmt: tif ? 'tif' : 'png',
      depth: 16,
      precision: !GL || !E.float ? 8 : E.float32 ? 16 : 11,
      frameSkipped: framed,
      fromCopy: !!D.fromCopy,
      uncleaned: !!D.uncleaned,
      canvas: o.keepCanvas ? preview16(D, 640) : null,
    };
  }
  const wanted16 = deep16(o); // here only for a Post, Story or before/after, which are 8-bit pictures: a TIFF becomes a PNG, and the result says so
  if (o.fmt === 'tif' || o.fmt === 'tiff') o = Object.assign({}, o, { fmt: 'png' });
  const keepAlpha = (o.fmt === 'png' || o.fmt === 'webp') && !o.target && !pair; // only PNG and WebP keep alpha; 'jpeg' or anything else goes on white
  let cv = await renderTiled(img, P, w, h, o.sharp, o.onProgress, keepAlpha);
  const fromCopy = !!cv.fromCopy,
    uncleaned = !!cv.uncleaned;
  if (o.target === 'post' || o.target === 'story') {
    const W = 1080,
      H = o.target === 'post' ? 1350 : 1920;
    if (P.frame.style !== 'none' && o.frame !== false) {
      cv = await hooks.composeFrame(cv, Object.assign({}, P, { frame: targetFrame(P.frame, o.target) }), img);
      cv = coverInto(cv, W, H, null);
    } else {
      if (o.frame !== false && (P.frame.date || P.text.length)) cv = await hooks.composeFrame(cv, P, img);
      cv = coverInto(cv, W, H, o.fill || (o.target === 'story' ? 'blur' : null));
    }
  } else if (o.frame !== false && !pair) cv = await hooks.composeFrame(cv, P, img, keepAlpha && isClear(img, P));
  if (pair) cv = composePair(cv, await renderTiled(img, rawOf(P), w, h, 0), o.layout, o.mark === true);
  else if (o.mark === true) cornerMark(ctx2d(cv), cv.width, cv.height);
  const meta = { camera: o.exif !== false, artist: o.artist, copyright: o.copyright, w: cv.width, h: cv.height };
  let fmt = o.fmt || 'jpg',
    cap = o.maxBytes && capHonoured({ fmt }) ? Math.max(1024, o.maxBytes - metaReserve(img, meta)) : 0, // the EXIF and the profile are added after the search
    out = await encodeTo(cv, fmt, o.q, cap);
  let blob = out.blob,
    type = fmt === 'png' ? 'image/png' : fmt === 'webp' ? 'image/webp' : 'image/jpeg';
  if (cap && fmt === 'webp' && blob && blob.type !== type) {
    // this browser has no WebP encoder (it gave a PNG): a JPEG keeps the size limit. The canvas kept its alpha for the
    // WebP, so it goes on white first, as in any other JPEG
    const x = ctx2d(cv);
    x.save();
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalCompositeOperation = 'destination-over';
    x.globalAlpha = 1;
    x.fillStyle = '#fff';
    x.fillRect(0, 0, cv.width, cv.height);
    x.restore();
    fmt = 'jpg';
    type = 'image/jpeg';
    out = await encodeTo(cv, fmt, o.q, cap);
    blob = out.blob;
  }
  if (!blob || (blob.type && blob.type !== type)) {
    out = { blob: await canvasBlob(cv, 'image/png'), w: cv.width, h: cv.height };
    blob = out.blob;
    fmt = 'png';
  }
  meta.w = out.w; // a size limit may have scaled the picture down
  meta.h = out.h;
  blob = await withExif(blob, img, meta);
  return { blob, w: out.w, h: out.h, fmt, depth8: wanted16, fromCopy, uncleaned, canvas: o.keepCanvas ? cv : null };
}
// file names from a template: {name} {date} {n} {w} {h} {look}
state.expSeq = store.get('expSeq', 0);
export function exportName(tpl, r, img, extra) {
  const d = new Date(),
    pad = n => String(n).padStart(2, '0');
  const t = (tpl || '{name}-' + APP_SLUG).replace(/\{(\w+)\}/g, (m, k) =>
    k === 'name'
      ? safeBase(img ? img.name : curPhoto().name)
      : k === 'date'
        ? d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
        : k === 'n'
          ? String(state.expSeq).padStart(3, '0')
          : k === 'w'
            ? r.w
            : k === 'h'
              ? r.h
              : k === 'look'
                ? state.P.look === 'none'
                  ? 'original'
                  : state.P.look
                : m,
  );
  return (
    (t
      .normalize('NFC')
      .replace(/[^\p{L}\p{M}\p{N}_\- .]+/gu, '')
      .trim()
      .replace(/\s+/g, '-') || 'photo') +
    (extra || '') +
    '.' +
    r.fmt
  );
}
// Renders library photos one after another and hands them on as a zip. jobs: [{ img, render, name }], name the file's
// without its ending (the photo's own by default); render gets the photo and its recipe (withPhoto). A photo that fails, or
// whose original cannot be opened, does not lose the rest; with none left there is no zip. before(i) is awaited before each photo, zipName(n) names the zip of n files,
// send and made are sendZips()'s, made with the files and the zip's name in front.
// Resolves { msg, bad }: what to tell the user, and the part of it about photos that failed ('' for none).
export async function exportZip(jobs, { before = /** @type {(i: number) => any} */ (() => {}), zipName, send, made }) {
  const files = /** @type {{ name: string, data: Blob, w: number, h: number }[]} */ ([]),
    names = new Set(),
    failed = new Map(), // the names, by what went wrong
    soft = /** @type {string[]} */ ([]), // made from the working copy
    dirty = /** @type {string[]} */ ([]); // made without the clean-up they ask for
  for (let i = 0; i < jobs.length; i++) {
    const { img, render, name } = jobs[i];
    let r = /** @type {Awaited<ReturnType<typeof renderExport>> | null} */ (null),
      why = '';
    await before(i);
    try {
      r = await hooks.withPhoto(img, render);
      if (!r) why = img.lib && img.lib.gone ? 'no longer in the library' : 'the original could not be opened';
    } catch (e) {
      console.warn(e);
      why = String((e && e.message) || e).replace(/\.$/, '');
    }
    if (!r) {
      failed.set(why, [...(failed.get(why) || []), img.name]);
      continue;
    }
    const base = name || safeBase(img.name);
    let nm = base,
      k = 2;
    while (names.has(nm)) nm = base + '-' + k++;
    names.add(nm);
    if (r.fromCopy) soft.push(img.name);
    if (r.uncleaned) dirty.push(img.name);
    files.push({ name: nm + '.' + r.fmt, data: r.blob, w: r.w, h: r.h });
  }
  const bad = [
    failed.size && 'Could not export ' + [...failed].map(([why, n]) => n.join(', ') + ': ' + why).join('; '),
    soft.length && 'Enlarged from the working copy, as the original could not be read: ' + soft.join(', '),
    dirty.length && 'Exported without the salt & pepper or halftone clean-up, which failed: ' + dirty.join(', '),
  ]
    .filter(Boolean)
    .join('. ');
  if (!files.length) return { msg: bad || 'Nothing to export', bad };
  const zip = zipName(files.length),
    said = await sendZips(files, zip, send, o => made(files, zip, o));
  return { msg: bad ? said.replace(/\.$/, '') + '. ' + bad : said, bad };
}
