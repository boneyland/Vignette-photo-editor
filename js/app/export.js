// Export: tiled rendering of the original, the encoders, EXIF and file names (docs/es-modules-migration.md, step 2.6).
import { E, GL } from './gl.js';
import { store, S, state, curPhoto } from '../core/state.js';
import { newP, outSize } from '../core/model.js';
import { syncMasks, impulseReady, freeImpulse, freeStripes, freeDeblock, freeTone, renderWith } from './render.js';
import { cpuRender } from './fallback2d.js';
import { smallCanvas } from './library.js';
import { sourceOfDecoded } from './raw.js';
import { decodeOriginal, applyCov, svgOpts } from './formats.js';
import { crc32 } from './zip.js';
import { exifNum } from '../core/analysis.js';
import { encodePng16 } from './png16.js';
import { APP_NAME, APP_SLUG } from '../core/constants.js';
import { layerTex, sharpLayersAt, layersReady } from './layer-tex.js';
import { libOriginal } from './folders.js';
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
    const c = cpuRender(img, p, w, h, false).after;
    if (!deep) return c;
    const d = ctx2d(c).getImageData(0, 0, c.width, c.height).data,
      px = new Uint16Array(c.width * c.height * 3);
    for (let i = 0, j = 0; i < d.length; i += 4, j += 3) {
      px[j] = d[i] * 257;
      px[j + 1] = d[i + 1] * 257;
      px[j + 2] = d[i + 2] * 257;
    }
    return { w: c.width, h: c.height, ch: 3, px };
  }
  if (deep && w * h > 100e6) throw new Error('a 16-bit export of more than 100 megapixels does not fit in memory');
  const dch = keepAlpha && img.alphaTex ? 4 : 3,
    D = deep ? { w, h, ch: dch, px: new Uint16Array(w * h * dch) } : null;
  const [ow] = outSize(img, p.geo),
    long = Math.max(w, h);
  const s = w / ow; // output px per working-copy px, what the pipeline calls scale
  const big = s > 1.001 ? await originalSource(img) : null; // more pixels than the working copy has: read the original
  // the full-size copy gets its own cleaned sources, so the working copy's are neither used nor freed here
  const srcImg = big
    ? Object.assign({}, img, { src: big, alphaTex: big.alpha || img.alphaTex, trans: img.trans, dbk: null, stp: null, imp: null, impQ: null, tmo: null })
    : img;
  await impulseReady(srcImg, p);
  await layersReady(p);
  const sharpL = await sharpLayersAt(img, p, s),
    lt = sharpL.size ? L => sharpL.get(L) || layerTex(L, srcImg) : undefined;
  const cv = D ? null : document.createElement('canvas');
  if (cv) {
    cv.width = w;
    cv.height = h;
  }
  const x = cv ? ctx2d(cv) : null;
  if (!D && !x) throw new Error('canvas');
  syncMasks(img, p);
  // the margin covers what the passes reach; debanding reaches 1% to 4% of the long edge, past 512 px on a very large export
  const db = (p.deband || 0) / 100,
    T = state.EXPORT_TILE,
    M = Math.max(Math.min(512, Math.max(48, Math.round(long * 0.06))), db > 0 ? Math.ceil(long * (0.01 + 0.03 * db)) + 8 : 0),
    pipe = E.pipe();
  pipe.deep = !!D;
  const one = w <= T + 2 * M && h <= T + 2 * M;
  const nx = one ? 1 : Math.ceil(w / T),
    ny = one ? 1 : Math.ceil(h / T);
  let done = 0;
  try {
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
        renderWith(pipe, srcImg, p, rw, rh, 0, {
          scale: s,
          sel: -1,
          outSharp: [0, 0.4, 0.8, 1.3][sharp || 0],
          seed: 0,
          tile: [rx / w, ry / h, rw / w, rh / h],
          longPx: long,
          layerTex: lt,
        });
        if (E.lost || pipe.w !== rw || pipe.h !== rh) throw new Error('the graphics context was lost (out of GPU memory?) while exporting');
        if (D) {
          const t = tile16(pipe, srcImg, D.ch === 4, rw, rh);
          for (let y = 0; y < th; y++) {
            const so = ((y0 - ry + y) * rw + (x0 - rx)) * D.ch;
            D.px.set(t.subarray(so, so + tw * D.ch), ((y0 + y) * w + x0) * D.ch);
          }
        } else {
          const px = applyCov(E.readFinal(pipe), pipe, srcImg, keepAlpha);
          x?.putImageData(new ImageData(new Uint8ClampedArray(px.buffer), rw, rh), rx, ry, x0 - rx, y0 - ry, tw, th);
        }
        done++;
        if (onProgress) onProgress(done / (nx * ny));
        if (nx * ny > 1) await new Promise(r => setTimeout(r, 0)); // keep the page responsive between tiles
      }
  } finally {
    E.freePipe(pipe);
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
  return D || cv;
}
// the finished frame of a deep pipe as 16-bit samples, RGB or RGBA (alpha: a transparent original keeps its coverage,
// else it is put on white, as the 8-bit export does). Without float targets it is the 8-bit frame widened.
function tile16(pipe, img, alpha, rw, rh) {
  const n = rw * rh,
    ch = alpha ? 4 : 3,
    out = new Uint16Array(n * ch);
  if (!E.float) {
    const b = applyCov(E.readFinal(pipe), pipe, img, alpha);
    for (let i = 0, j = 0; i < n; i++, j += ch) {
      out[j] = b[i * 4] * 257;
      out[j + 1] = b[i * 4 + 1] * 257;
      out[j + 2] = b[i * 4 + 2] * 257;
      if (alpha) out[j + 3] = b[i * 4 + 3] * 257;
    }
    return out;
  }
  const f = E.readFinalF(pipe),
    cov = img.alphaTex ? E.readCov(pipe) : null,
    q = v => (v <= 0 ? 0 : v >= 1 ? 65535 : Math.round(v * 65535));
  for (let i = 0, j = 0; i < n; i++, j += ch) {
    let r = f[i * 4],
      g = f[i * 4 + 1],
      b = f[i * 4 + 2];
    if (cov && cov[i] !== 255) {
      const v = cov[i] / 255;
      if (alpha) {
        const k = v ? 1 / v : 0;
        r *= k;
        g *= k;
        b *= k;
      } else {
        // the readback colours are already premultiplied (matted on black), so no second multiply: as applyCov and FS_VIEW
        r = r + 1 - v;
        g = g + 1 - v;
        b = b + 1 - v;
      }
    }
    out[j] = q(r);
    out[j + 1] = q(g);
    out[j + 2] = q(b);
    if (alpha) out[j + 3] = cov ? cov[i] * 257 : 65535;
  }
  return out;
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
    const px = E.readFinal(pipe);
    for (let i = 3; i < px.length; i += 4) px[i] = 255;
    x.putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
  } finally {
    E.freePipe(pipe);
    state.lastPipeKey = '';
    state.lutKey = '';
  }
  return cv;
}
// ---- EXIF: a fresh little-endian APP1 with the camera fields we read, orientation reset, and your credit ----
// The tags, as {ifd0, exif} lists of {tag, type, val}; a TIFF export writes the same ones into its own IFDs.
export function exifTags(x, o) {
  x = x || {};
  o = o || {};
  const asc = s => {
    const b = [
      ...new TextEncoder().encode(
        String(s)
          .replace(/[\x00-\x1f\x7f]/g, '')
          .slice(0, 120),
      ),
    ];
    b.push(0);
    return b;
  }; // UTF-8, as most writers do, so © survives
  const rat = (v, den) => {
    den = den || 10000;
    return [Math.round(v * den), den];
  };
  const ifd0 = [],
    exif = [];
  const add = (list, tag, type, val) => list.push({ tag, type, val });
  if (x.make) add(ifd0, 0x010f, 2, asc(x.make));
  if (x.model) add(ifd0, 0x0110, 2, asc(x.model));
  add(ifd0, 0x0112, 3, [1]);
  add(ifd0, 0x0131, 2, asc(APP_NAME));
  if (o.artist) add(ifd0, 0x013b, 2, asc(o.artist));
  if (o.copyright) add(ifd0, 0x8298, 2, asc(o.copyright));
  // numbers only: a record saved in the library earlier may hold a string
  const et = exifNum(x.exposureTime),
    fn = exifNum(x.fNumber),
    iso = exifNum(x.iso),
    bias = exifNum(x.bias),
    fl = exifNum(x.focalLength),
    f35 = exifNum(x.focal35);
  if (et) add(exif, 0x829a, 5, [rat(et, et < 1 ? 1000000 : 100)]);
  if (fn) add(exif, 0x829d, 5, [rat(fn, 100)]);
  if (iso) add(exif, 0x8827, 3, [Math.min(65535, Math.round(iso))]);
  if (x.taken) add(exif, 0x9003, 2, asc(x.taken));
  if (bias) add(exif, 0x9204, 10, [rat(bias, 100)]);
  if (fl) add(exif, 0x920a, 5, [rat(fl, 100)]);
  if (o.w) add(exif, 0xa002, 4, [o.w]);
  if (o.h) add(exif, 0xa003, 4, [o.h]);
  if (f35) add(exif, 0xa405, 3, [Math.round(f35)]);
  if (x.lens) add(exif, 0xa434, 2, asc(x.lens));
  return { ifd0, exif };
}
export function exifSegment(x, o) {
  const { ifd0, exif } = exifTags(x, o);
  ifd0.push({ tag: 0x8769, type: 4, val: [0] }); // pointer, patched below
  ifd0.sort((a, b) => a.tag - b.tag);
  exif.sort((a, b) => a.tag - b.tag);
  const size = e => (e.type === 2 ? e.val.length : e.type === 3 ? 2 * e.val.length : e.type === 4 ? 4 * e.val.length : 8 * e.val.length);
  const ifdLen = l => 2 + l.length * 12 + 4 + l.reduce((a, e) => a + (size(e) > 4 ? size(e) + (size(e) & 1) : 0), 0);
  const off0 = 8,
    offE = off0 + ifdLen(ifd0),
    total = offE + ifdLen(exif);
  const buf = new ArrayBuffer(total),
    v = new DataView(buf),
    u8 = new Uint8Array(buf);
  v.setUint16(0, 0x4949);
  v.setUint16(2, 42, true);
  v.setUint32(4, off0, true);
  ifd0.find(e => e.tag === 0x8769).val = [offE];
  const write = (list, at) => {
    v.setUint16(at, list.length, true);
    let data = at + 2 + list.length * 12 + 4;
    list.forEach((e, i) => {
      const p = at + 2 + i * 12,
        n = e.type === 2 ? e.val.length : e.val.length,
        sz = size(e);
      v.setUint16(p, e.tag, true);
      v.setUint16(p + 2, e.type, true);
      v.setUint32(p + 4, n, true);
      const put = q => {
        if (e.type === 2)
          e.val.forEach((c, k) => {
            u8[q + k] = c;
          });
        else if (e.type === 3) e.val.forEach((c, k) => v.setUint16(q + k * 2, c, true));
        else if (e.type === 4) e.val.forEach((c, k) => v.setUint32(q + k * 4, c, true));
        else
          e.val.forEach((r, k) => {
            if (e.type === 10) {
              v.setInt32(q + k * 8, r[0], true);
              v.setInt32(q + k * 8 + 4, r[1], true);
            } else {
              v.setUint32(q + k * 8, Math.max(0, r[0]), true);
              v.setUint32(q + k * 8 + 4, r[1], true);
            }
          });
      };
      if (sz <= 4) put(p + 8);
      else {
        v.setUint32(p + 8, data, true);
        put(data);
        data += sz + (sz & 1);
      }
    });
    v.setUint32(at + 2 + list.length * 12, 0, true);
  };
  write(ifd0, off0);
  write(exif, offE);
  const seg = new Uint8Array(4 + 6 + total);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  const L = 2 + 6 + total;
  seg[2] = L >> 8;
  seg[3] = L & 255;
  seg.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4);
  seg.set(u8, 10);
  return seg;
}
// metadata for an export, in JPEG (an APP1 segment), PNG (an eXIf chunk, plus tEXt for the copyright and author) and WebP
// (an EXIF chunk in a VP8X container). o: {camera, artist, copyright, w, h}; without camera, only the copyright, author
// and software are written, never the camera, lens, exposure or date.
export async function withExif(blob, img, o) {
  if (!blob) return blob;
  o = o || {};
  const a = new Uint8Array(await blob.arrayBuffer()),
    seg = exifSegment(o.camera === false ? null : img.exif, o),
    tiff = seg.subarray(10);
  try {
    if (blob.type === 'image/jpeg' && a[0] === 0xff && a[1] === 0xd8) {
      // after the JFIF APP0 where there is one: Firefox's createImageBitmap refuses an APP1 before it
      const at = a[2] === 0xff && a[3] === 0xe0 ? 4 + ((a[4] << 8) | a[5]) : 2;
      return new Blob([a.subarray(0, at), seg, a.subarray(at)], { type: 'image/jpeg' });
    }
    if (blob.type === 'image/png' && a[1] === 0x50 && a[12] === 0x49 && a[15] === 0x52) {
      // after IHDR, which is always first
      const latin = s =>
        Uint8Array.from(String(s).slice(0, 200), c => {
          const n = c.charCodeAt(0);
          return n >= 32 && n < 256 && n !== 127 ? n : 63;
        });
      const chunk = (type, data) => {
        const out = new Uint8Array(12 + data.length),
          v = new DataView(out.buffer);
        v.setUint32(0, data.length);
        for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
        out.set(data, 8);
        v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
        return out;
      };
      const text = (k, val) => {
        const kk = latin(k),
          vv = latin(val),
          d = new Uint8Array(kk.length + 1 + vv.length);
        d.set(kk);
        d.set(vv, kk.length + 1);
        return chunk('tEXt', d);
      };
      const parts = [a.subarray(0, 33), chunk('eXIf', tiff)];
      if (o.copyright) parts.push(text('Copyright', o.copyright));
      if (o.artist) parts.push(text('Author', o.artist));
      parts.push(text('Software', APP_NAME));
      return new Blob([...parts, a.subarray(33)], { type: 'image/png' });
    }
    if (blob.type === 'image/webp' && String.fromCharCode(...a.subarray(8, 12)) === 'WEBP') {
      const v = new DataView(a.buffer),
        id = String.fromCharCode(...a.subarray(12, 16)),
        body = a.subarray(12),
        pad = tiff.length & 1;
      const ex = new Uint8Array(8 + tiff.length + pad);
      ex.set([0x45, 0x58, 0x49, 0x46]);
      new DataView(ex.buffer).setUint32(4, tiff.length, true);
      ex.set(tiff, 8);
      let head;
      if (id === 'VP8X') {
        head = new Uint8Array(0);
        a[20] |= 0x08;
      } // a container already: flag the EXIF chunk
      else {
        // a simple file: wrap it in VP8X, with the canvas size from the bitstream
        let w,
          h,
          alpha = 0;
        const d = 20;
        if (id === 'VP8 ') {
          w = v.getUint16(d + 6, true) & 0x3fff;
          h = v.getUint16(d + 8, true) & 0x3fff;
        } else if (id === 'VP8L') {
          const bits = v.getUint32(d + 1, true);
          w = (bits & 0x3fff) + 1;
          h = ((bits >>> 14) & 0x3fff) + 1;
          alpha = (bits >>> 28) & 1;
        } else return blob;
        head = new Uint8Array(18);
        const hv = new DataView(head.buffer);
        head.set([0x56, 0x50, 0x38, 0x58]);
        hv.setUint32(4, 10, true);
        head[8] = 0x08 | (alpha ? 0x10 : 0);
        head[12] = (w - 1) & 255;
        head[13] = ((w - 1) >> 8) & 255;
        head[14] = (w - 1) >> 16;
        head[15] = (h - 1) & 255;
        head[16] = ((h - 1) >> 8) & 255;
        head[17] = (h - 1) >> 16;
      }
      const size = 4 + head.length + body.length + ex.length,
        riff = new Uint8Array(12);
      riff.set(a.subarray(0, 12));
      new DataView(riff.buffer).setUint32(4, size, true);
      return new Blob([riff, head, body, ex], { type: 'image/webp' });
    }
  } catch (e) {
    console.warn('export metadata', e);
  }
  return blob;
}

// ---- sizing ------------------------------------------------------------------------------------------
// EXP.size: {mode: 'full' | 'long' | 'mp' | 'bytes', long, mp, mb}
export function exportDims(img, p, o) {
  const [fw, fh] = fullOutSize(img, p),
    full = Math.max(fw, fh);
  let long = full;
  const sz = o.size || { mode: o.long ? 'long' : 'full', long: o.long };
  if (sz.mode === 'long' && sz.long) long = Math.min(full, sz.long);
  if (sz.mode === 'mp' && sz.mp) long = Math.min(full, Math.round(Math.sqrt((sz.mp * 1e6 * Math.max(fw, fh)) / Math.min(fw, fh))));
  long = Math.min(long, GL ? 16384 : 4096);
  const s = long / full;
  return [Math.max(8, Math.round(fw * s)), Math.max(8, Math.round(fh * s))];
}
// the size of the file that comes out, frame and destination included
export function exportOutDims(img, p, o) {
  if (o.target === 'post') return [1080, 1350];
  if (o.target === 'story') return [1080, 1920];
  const [w, h] = exportDims(img, p, o);
  if (deep16(o) && o.layout !== 'pair' && o.layout !== 'split') return [w, h]; // a 16-bit file has no frame
  if (o.layout === 'pair') return [w * 2 + Math.max(2, Math.round(w * 0.012)), h];
  if (o.frame === false || o.layout === 'split') return [w, h];
  const L = hooks.frameLayout(w, h, p.frame);
  return L ? [Math.round(L.W), Math.round(L.H)] : [w, h];
}
// Encode the canvas as JPEG or WebP. With maxBytes: bisect the quality between 0.35 and the asked-for one; if even the lowest is
// too big, shrink the picture (always encoded at that lowest quality, which is where the size estimate comes from) until it fits,
// in at most 5 rounds. PNG has no quality to trade, so the cap does not apply to it (capHonoured says which formats it applies to).
export async function encodeTo(cv, fmt, q, maxBytes) {
  const type = fmt === 'png' ? 'image/png' : fmt === 'webp' ? 'image/webp' : 'image/jpeg';
  if (!maxBytes || fmt === 'png') return canvasBlob(cv, type, fmt === 'png' ? undefined : (q || 90) / 100);
  let lo = 0.35,
    hi = Math.min(0.98, (q || 92) / 100),
    best = null; // a few rounds of bisection on quality
  let b = await canvasBlob(cv, type, hi);
  if (!b || b.type !== type || b.size <= maxBytes) return b; // (a browser without the encoder gives a PNG: nothing to search)
  for (let i = 0; i < 6; i++) {
    const m = (lo + hi) / 2;
    b = await canvasBlob(cv, type, m);
    if (!b) break;
    if (b.size <= maxBytes) {
      best = b;
      lo = m;
    } else hi = m;
  }
  if (best) return best;
  // nothing fitted down to the lowest quality: scale the picture down, at that quality, until the file fits
  const q0 = 0.35;
  b = await canvasBlob(cv, type, q0);
  let scale = 1;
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
  }
  return b;
}
// the formats the "File size" limit applies to: those with a quality to trade (not PNG, nor the 16-bit PNG and TIFF)
export const capHonoured = o => !deep16(o) && (o.fmt === 'jpg' || o.fmt === 'jpeg' || o.fmt === 'webp');
// an upper bound on what withExif adds to a file, so the size limit can leave room for it
export function metaReserve(img, o) {
  const seg = exifSegment(o.camera === false || !img ? null : img.exif, o),
    txt = (s, k) => (s ? 12 + k + 1 + Math.min(String(s).length, 200) : 0);
  return seg.length + 18 + 12 + txt(o.copyright, 9) + txt(o.artist, 6) + txt(APP_NAME, 8);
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
  const img = S.cur,
    pair = o.layout === 'pair' || o.layout === 'split';
  let [w, h] = exportDims(img, state.P, o);
  if (o.target) {
    // just enough pixels to fill the destination
    const W = 1080,
      H = o.target === 'post' ? 1350 : 1920,
      [fw, fh] = fullOutSize(img, state.P),
      s = Math.min(1, Math.max(W / fw, H / fh) * 1.02);
    w = Math.max(8, Math.round(fw * s));
    h = Math.max(8, Math.round(fh * s));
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
      framed = o.frame !== false && (state.P.frame.style !== 'none' || state.P.frame.date || state.P.text.length > 0),
      D = await renderTiled(img, state.P, w, h, o.sharp, o.onProgress, true, true);
    let blob;
    if (tif) {
      // the same tags as the other formats' EXIF: the copyright and author always, the camera fields when kept
      const { VignetteStack } = await import('../stack.js'),
        t = exifTags(o.exif !== false && img ? img.exif : null, { artist: o.artist, copyright: o.copyright, w: D.w, h: D.h }),
        arr = (/** @type {{tag: number, type: number, val: any[]}[]} */ l) => l.map(e => [e.tag, e.type, e.val]);
      blob = new Blob([await VignetteStack.tiff16(D.px, D.w, D.h, { spp: D.ch, software: APP_NAME, ifd0: arr(t.ifd0), exif: arr(t.exif) })], {
        type: 'image/tiff',
      });
    } else {
      blob = await withExif(await encodePng16(D.px, D.w, D.h, D.ch), img, {
        camera: o.exif !== false,
        artist: o.artist,
        copyright: o.copyright,
        w: D.w,
        h: D.h,
      });
    }
    return {
      blob,
      w: D.w,
      h: D.h,
      fmt: tif ? 'tif' : 'png',
      depth: 16,
      precision: !GL || !E.float ? 8 : E.float32 ? 16 : 11,
      frameSkipped: framed,
      canvas: o.keepCanvas ? preview16(D, 640) : null,
    };
  }
  const wanted16 = deep16(o); // here only for a Post, Story or before/after, which are 8-bit pictures: a TIFF becomes a PNG, and the result says so
  if (o.fmt === 'tif' || o.fmt === 'tiff') o = Object.assign({}, o, { fmt: 'png' });
  let cv = await renderTiled(img, state.P, w, h, o.sharp, o.onProgress, (o.fmt === 'png' || o.fmt === 'webp') && !o.target && !pair); // only PNG and WebP keep alpha; 'jpeg' or anything else goes on white
  if (o.target === 'post' || o.target === 'story') {
    const W = 1080,
      H = o.target === 'post' ? 1350 : 1920;
    if (state.P.frame.style !== 'none' && o.frame !== false) {
      const F = Object.assign({}, state.P.frame, { aspect: o.target === 'post' ? '4:5' : '9:16' });
      cv = await hooks.composeFrame(cv, Object.assign({}, state.P, { frame: F }), img);
      cv = coverInto(cv, W, H, null);
    } else {
      if (o.frame !== false && (state.P.frame.date || state.P.text.length)) cv = await hooks.composeFrame(cv, state.P, img);
      cv = coverInto(cv, W, H, o.fill || (o.target === 'story' ? 'blur' : null));
    }
  } else if (o.frame !== false && !pair) cv = await hooks.composeFrame(cv, state.P, img);
  if (pair) cv = composePair(cv, await renderTiled(img, rawOf(state.P), w, h, 0), o.layout, o.mark === true);
  else if (o.mark === true) cornerMark(ctx2d(cv), cv.width, cv.height);
  const meta = { camera: o.exif !== false, artist: o.artist, copyright: o.copyright, w: cv.width, h: cv.height };
  let fmt = o.fmt || 'jpg',
    cap = o.maxBytes && capHonoured({ fmt }) ? Math.max(2048, o.maxBytes - metaReserve(img, meta)) : 0, // the EXIF is added after the search
    blob = await encodeTo(cv, fmt, o.q, cap);
  let type = fmt === 'png' ? 'image/png' : fmt === 'webp' ? 'image/webp' : 'image/jpeg';
  if (cap && fmt === 'webp' && blob && blob.type !== type) {
    // this browser has no WebP encoder (it gave a PNG): a JPEG keeps the size limit
    fmt = 'jpg';
    type = 'image/jpeg';
    blob = await encodeTo(cv, fmt, o.q, cap);
  }
  if (!blob || (blob.type && blob.type !== type)) {
    blob = await canvasBlob(cv, 'image/png');
    fmt = 'png';
  }
  blob = await withExif(blob, img, meta);
  return { blob, w: cv.width, h: cv.height, fmt, depth8: wanted16, canvas: o.keepCanvas ? cv : null };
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
