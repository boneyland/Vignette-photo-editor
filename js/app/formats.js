// Decoding of every original but camera RAW: browser formats, alpha, SVG, TIFF and HEIF/HEIC (docs/es-modules-migration.md, step 2.5).
import { E, GL } from './gl.js';
import { FMT } from '../core/state.js';
import { readExif } from '../core/analysis.js';
import { decodeRaw, isRawFile, orientBitmap, rawFloatOK, RAW_CR, headBytes, plainTiff } from './raw.js';
import { ctx2d } from '../core/util.js';
import { coverPixels } from './export-data.js';

// a decoder's error whose message is for the person; whyNot() gives it to put after "Could not decode x", or '' for any other error
const told = m => Object.assign(new Error(m), { told: true });
export const whyNot = e => (e && e.told ? ': ' + e.message : '');

// one door for every original the app decodes: RAW through the developer above, everything else through the browser
// TIFF through UTIF, and HEIF/HEIC through libheif when the browser cannot read it (both below)
export async function decodeOriginal(file, long, o) {
  if (await isSvgFile(file)) return splitAlpha(await decodeSvg(file, long, o), long, o);
  if (await isRawFile(file)) return decodeRaw(file, long, o);
  if (await isTiffFile(file)) return decodeFormat('tiff', file, long, o);
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (e) {
    try {
      bmp = await createImageBitmap(file);
    } catch (e2) {
      if (await isHeifFile(file)) return decodeFormat('heif', file, long, o);
      throw e2;
    }
  }
  return splitAlpha({ bmp, exif: null, preview: false }, long, o, await mayHaveAlpha(file));
}
// A transparent picture (PNG, WebP, GIF, AVIF, SVG, TIFF) is edited as its colours matted on black, which is what the develop
// passes expect, with its alpha beside it (dec.alpha: one byte a pixel, at the bitmap's size, which is then at most long).
// The geometry pass carries the alpha, the view shows it over grey checks, and PNG, WebP and TIFF exports keep it. Layers
// (o.alpha) and thumbnails (o.thumb) keep the bitmap as it is. Without WebGL2 there is no alpha pass: the bitmap stays as
// it is, for the 2-D canvas to carry its alpha, and dec.seeThrough says that it has some.
export async function mayHaveAlpha(b) {
  if ((b.type && /^image\/(png|webp|gif|avif|svg)/.test(b.type)) || (b.name && /\.(png|webp|gif|avif|svg)$/i.test(b.name))) return true;
  const u = await headBytes(b, 16),
    s = String.fromCharCode(...u);
  return s.startsWith('\x89PNG') || s.startsWith('GIF8') || (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') || /^....ftypavi/.test(s);
}
export async function splitAlpha(dec, long, o, may) {
  if ((o && (o.alpha || o.thumb)) || may === false || !dec.bmp) return dec;
  const b = dec.bmp,
    k = Math.min(1, long / Math.max(b.width, b.height)),
    w = Math.max(1, Math.round(b.width * k)),
    h = Math.max(1, Math.round(b.height * k));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = ctx2d(c, { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(b, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data,
    a = new Uint8Array(w * h);
  let clear = true;
  for (let i = 0; i < a.length; i++) {
    const v = d[i * 4 + 3];
    a[i] = v;
    if (v < 255) clear = false;
  }
  if (clear) {
    c.width = c.height = 0;
    return dec;
  } // opaque after all
  if (!GL) {
    c.width = c.height = 0;
    return Object.assign({}, dec, { seeThrough: true });
  }
  x.globalCompositeOperation = 'destination-over';
  x.fillStyle = '#000';
  x.fillRect(0, 0, w, h);
  const bmp = await createImageBitmap(c),
    size = dec.size || [b.width, b.height]; // the original's size, read before close() makes it 0 × 0
  c.width = c.height = 0;
  if (b.close) b.close();
  return Object.assign({}, dec, { bmp, alpha: { data: a, w, h }, size });
}
// give img the alpha of what decodeOriginal returned (or none)
export function setAlpha(img, dec) {
  freeAlpha(img);
  if (GL && dec && dec.alpha) img.alphaTex = E.alphaFrom(dec.alpha);
}
export function freeAlpha(img) {
  if (img.alphaTex) {
    E.freeTex(img.alphaTex.tex);
    img.alphaTex = null;
  }
}
// coverPixels() on a finished frame read back from pipe, which knows whether it is transparent (pipe.clear, from E.render)
// the RGBA of a finished frame read back (premultiplied colours, alpha 255) for a transparent picture. mode: true keeps
// straight colours and the alpha (PNG, WebP, TIFF), 'checks' puts the picture over grey checks as the view does (thumbnails,
// Look previews), anything else over white
export function applyCov(px, pipe, mode) {
  return coverPixels(px, pipe.clear ? E.readCov(pipe) : null, pipe.w, pipe.h, mode);
}
// ============================================================================
// TIFF and HEIF/HEIC (with their colour profiles, see js/formats.js). TIFF is decoded by UTIF.js (8- and 16-bit; uncompressed, LZW, Deflate or PackBits; RGB, grey,
// palette or CMYK). A 16-bit TIFF keeps its precision: it reaches the GPU as half floats through the RAW path, with a
// curve that changes nothing. HEIF/HEIC is decoded by the browser where it can (Safari), else by libheif compiled to
// WebAssembly. Both libraries are vendored (lib/utif, lib/libheif), load only when such a file is opened, and run in
// js/formats-worker.js, or on the page if workers are blocked.
// ============================================================================
export const TIFF_RX = /\.tiff?$/i,
  HEIF_RX = /\.(heic|heif|hif)$/i;
// ---- SVG ---------------------------------------------------------------------------------------------------------------
// A vector picture is drawn by the browser through an image element (which runs no scripts and fetches nothing, so an
// SVG that links to outside images or fonts shows without them), at whatever size it is needed, so it stays sharp. It has
// no pixels of its own: its size as a photo is SVG_LONG px on the long edge (or the size it names, if larger), or the
// size chosen when it was opened (o.svgLong, which callers take from img.origW). It keeps its transparency (splitAlpha).
export const SVG_RX = /\.svg$/i,
  SVG_LONG = 4000,
  SVG_UNITS = { '': 1, px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, em: 16, ex: 8 };
export const svgMax = () => Math.min(E.maxTex || 4096, 8192);
export async function isSvgFile(b) {
  if (!b) return false;
  if (b.type === 'image/svg+xml' || (b.name && SVG_RX.test(b.name))) return true;
  if ((b.type && !/xml|text|octet-stream/.test(b.type)) || (b.name && /\.[a-z0-9]{2,5}$/i.test(b.name))) return false;
  const s = new TextDecoder().decode(await headBytes(b, 4096)).replace(/^\uFEFF/, '');
  return /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(s);
}
// the parsed file and its size in CSS px: width and height (in any absolute unit), else from the viewBox
export async function svgDoc(file) {
  const doc = new DOMParser().parseFromString(await file.text(), 'image/svg+xml'),
    root = doc.documentElement;
  if (!root || root.localName !== 'svg' || doc.getElementsByTagName('parsererror').length) throw told('This is not a readable SVG');
  const vb = (root.getAttribute('viewBox') || '')
      .trim()
      .split(/[\s,]+/)
      .map(Number),
    hasVB = vb.length === 4 && vb[2] > 0 && vb[3] > 0;
  const len = a => {
    const m = /^\s*([\d.]+(?:e[-+]?\d+)?)\s*([a-z]*)\s*$/i.exec(root.getAttribute(a) || ''),
      k = m && SVG_UNITS[m[2].toLowerCase()];
    return k && +m[1] > 0 ? +m[1] * k : 0;
  };
  let w = len('width'),
    h = len('height');
  if (hasVB) {
    const ar = vb[2] / vb[3];
    if (w && !h) h = w / ar;
    else if (h && !w) w = h * ar;
    else if (!w && !h) {
      w = vb[2];
      h = vb[3];
    }
  }
  if (!(w > 0 && h > 0)) {
    w = 300;
    h = 150;
  } // what browsers use for an SVG that gives no size at all
  if (!hasVB) root.setAttribute('viewBox', '0 0 ' + w + ' ' + h); // so it scales with the width and height set below
  return { doc, root, w, h };
}
// its size as a photo, [w, h], for a long edge of svgLong (or the default)
export function svgSize(d, svgLong) {
  const L = Math.max(16, Math.min(svgMax(), Math.round(svgLong || Math.max(SVG_LONG, d.w, d.h)))),
    k = L / Math.max(d.w, d.h);
  return [Math.max(1, Math.round(d.w * k)), Math.max(1, Math.round(d.h * k))];
}
export async function decodeSvg(file, long, o) {
  o = o || {};
  const d = await svgDoc(file),
    size = svgSize(d, o.svgLong);
  const k = Math.min(1, long / Math.max(size[0], size[1])),
    w = Math.max(1, Math.round(size[0] * k)),
    h = Math.max(1, Math.round(size[1] * k));
  d.root.setAttribute('width', String(w));
  d.root.setAttribute('height', String(h));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(d.doc)], { type: 'image/svg+xml' }));
  try {
    const im = new Image();
    im.src = url;
    await im.decode();
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = ctx2d(c);
    x.drawImage(im, 0, 0, w, h);
    const bmp = await createImageBitmap(c);
    c.width = c.height = 0;
    return { bmp, exif: null, preview: false, size, svg: true };
  } finally {
    URL.revokeObjectURL(url);
  }
}
// an SVG photo decodes at the size it was opened at (other formats ignore this)
export const svgOpts = img => (img && img.origW ? { svgLong: Math.max(img.origW, img.origH || 0) } : null);
const IDENT_CURVE = (() => {
  const c = new Float32Array(256);
  for (let i = 0; i < 256; i++) c[i] = RAW_CR[0] + ((RAW_CR[1] - RAW_CR[0]) * i) / 255;
  return c;
})();
// by name or type, or, for a stored original without them, by its first bytes
export async function isTiffFile(b) {
  if (!b) return false;
  if ((b.name && TIFF_RX.test(b.name)) || b.type === 'image/tiff') return true;
  if ((b.name && /\.[a-z0-9]+$/i.test(b.name)) || (b.type && b.type !== 'application/octet-stream')) return false;
  return plainTiff(await headBytes(b, 65536));
}
export async function isHeifFile(b) {
  if (!b) return false;
  if ((b.name && HEIF_RX.test(b.name)) || /^image\/hei[cf]/.test(b.type || '')) return true;
  const u = await headBytes(b, 64),
    s = String.fromCharCode(...u);
  if (s.slice(4, 8) !== 'ftyp') return false;
  const end = Math.min(u.length, ((u[0] << 24) | (u[1] << 16) | (u[2] << 8) | u[3]) >>> 0),
    brands = [];
  for (let i = 8; i + 4 <= end; i += 4) if (i !== 12) brands.push(s.slice(i, i + 4));
  return brands.some(x => /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs)$/.test(x)) || (brands.includes('mif1') && !brands.some(x => /^avi[fs]$/.test(x)));
}
function fmtWorker() {
  if (FMT.worker || FMT.broken) return FMT.worker;
  try {
    const w = new Worker(new URL('js/formats-worker.js', document.baseURI), { type: 'module' });
    w.onmessage = e => {
      const m = e.data || {},
        p = FMT.wait.get(m.id);
      if (!p) return;
      FMT.wait.delete(m.id);
      if (m.ok) p.res(m.r);
      else p.rej(Object.assign(new Error(m.err), { load: m.load, told: m.told }));
    };
    w.onerror = e => {
      if (e.preventDefault) e.preventDefault();
      console.warn('format worker failed', e.message || e);
      FMT.broken = true;
      FMT.worker = null;
      try {
        w.terminate();
      } catch (x) {}
      for (const p of FMT.wait.values()) p.rej(Object.assign(new Error('the decoder worker failed'), { load: true }));
      FMT.wait.clear();
    };
    FMT.worker = w;
  } catch (e) {
    console.warn('format worker unavailable', e);
    FMT.broken = true;
  }
  return FMT.worker;
}
async function fmtPage() {
  return (await import('../formats.js')).VignetteFormats;
}
// decode in the worker; if it cannot start or load its library, on the page
async function fmtDecode(kind, file, o) {
  const w = fmtWorker();
  if (w) {
    const buf = await file.arrayBuffer(),
      exif = kind === 'tiff' ? readExif(buf) : null;
    // a damaged file can send a decoder round in circles: past a generous time, the worker is replaced
    const ms = 30000 + buf.byteLength / 2e5;
    let timer = 0;
    try {
      const r = await new Promise((res, rej) => {
        const id = ++FMT.seq;
        FMT.wait.set(id, { res, rej });
        w.postMessage({ id, kind, buf, o }, [buf]);
        timer = setTimeout(() => {
          if (!FMT.wait.delete(id)) return;
          try {
            w.terminate();
          } catch (e) {}
          if (FMT.worker === w) FMT.worker = null;
          for (const p of FMT.wait.values()) p.rej(told('Another file stopped the decoder; try this one again'));
          FMT.wait.clear();
          rej(told('Decoding took too long; the file may be damaged'));
        }, ms);
      });
      FMT.how = 'worker';
      r.exif = exif;
      return r;
    } catch (e) {
      if (!e.load) throw e;
      console.warn('decoding ' + kind + ' on the page', e);
      FMT.broken = true;
    } finally {
      clearTimeout(timer);
    }
  }
  const V = await fmtPage(),
    base = new URL('.', document.baseURI).href;
  await V.load(kind, base);
  const buf = await file.arrayBuffer(),
    exif = kind === 'tiff' ? readExif(buf) : null,
    r = kind === 'tiff' ? V.tiff(buf, o) : await V.heif(buf, { ...o, base });
  FMT.how = 'page';
  r.exif = exif;
  return r;
}
// an alpha plane in the stored frame's layout (w x h) turned as TIFF orientation o says, like orientBitmap
function orientPlane(a, w, h, o) {
  if (!o || o === 1) return { data: a, w, h };
  const W = o >= 5 ? h : w,
    H = o >= 5 ? w : h,
    out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      // the stored pixel that shows at (x, y)
      const sx = o === 2 || o === 3 ? w - 1 - x : o === 4 ? x : o === 5 || o === 6 ? y : w - 1 - y,
        sy = o === 2 ? y : o === 3 || o === 4 ? h - 1 - y : o === 5 || o === 8 ? x : h - 1 - x;
      out[y * W + x] = a[sy * w + sx];
    }
  return { data: out, w: W, h: H };
}
// same shape as decodeRaw's result: an oriented 8-bit bitmap, and for a 16-bit TIFF, `hdr` for the float source.
// A transparent TIFF is split like a transparent PNG; its float source has its own alpha plane, at its own size (hdr.alpha)
export async function decodeFormat(kind, file, long, o) {
  o = o || {};
  const t0 = performance.now();
  const r = await fmtDecode(kind, file, { long: long || 0, maxTex: (GL && E.maxTex) || 4096, hdr: kind === 'tiff' && rawFloatOK() && !o.eightBit && !o.thumb });
  // a float source has no alpha of its own, so a transparent layer is read again at 8 bits, which also keeps its full size
  if (o.alpha && r.transparent && r.lin) return decodeFormat(kind, file, long, { ...o, eightBit: true });
  const bmp = await orientBitmap(await createImageBitmap(new ImageData(r.rgba, r.w8, r.h8)), r.orient);
  const sw = r.orient >= 5,
    size = sw ? [r.size[1], r.size[0]] : r.size;
  const hdr = r.lin
    ? {
        data: r.lin,
        w: r.w,
        h: r.h,
        orient: r.orient,
        ow: sw ? r.h : r.w,
        oh: sw ? r.w : r.h,
        curve: IDENT_CURVE,
        range: RAW_CR,
        fmt: kind,
        alpha: r.alpha ? orientPlane(r.alpha, r.w, r.h, r.orient) : null,
      }
    : null;
  const x = r.exif || {};
  delete x.orientation;
  const exif = Object.keys(x).length ? x : null;
  FMT.last = {
    kind,
    w: r.w,
    h: r.h,
    size,
    bits: r.bits,
    binned: r.binned,
    float: !!hdr,
    profile: r.profile || null,
    how: FMT.how,
    ms: Math.round(performance.now() - t0),
  };
  const transparent = !!r.transparent;
  return splitAlpha({ bmp, exif, size, hdr, preview: false, binned: r.binned > 1, profile: r.profile || null, transparent }, long, o, transparent);
}
