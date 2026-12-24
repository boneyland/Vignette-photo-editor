// Camera RAW decoding and the float RAW path (docs/es-modules-migration.md, step 2.4). The RAW developer's glue lives here.
import { E, GL } from './gl.js';
import { RAW } from '../core/state.js';
import { ctx2d } from '../core/util.js';

// ============================================================================
// Camera RAW. Canon, Nikon, Sony, Fujifilm, Panasonic, OM System / Olympus,
// Pentax, Leica, Hasselblad, Phase One, Samsung, Sigma and DNG files are
// developed by FlashRaw (a RAW decoder compiled to WebAssembly, MIT licence),
// shipped next to the page in lib/flashraw/ and loaded only when a RAW file
// is opened. It runs in a worker so the page stays responsive; if workers are
// blocked it runs on the page; if WebAssembly is blocked too, the camera's own
// full-size JPEG preview is pulled out of the file in plain JavaScript.
// ============================================================================
export const RAW_RX = /\.(cr2|cr3|crw|nef|nrw|arw|srf|sr2|arq|dng|raf|orf|ori|rw2|rwl|pef|srw|x3f|3fr|fff|iiq|mos|erf|kdc|dcr|dcs|mrw|mef|gpr|raw)$/i;
export const RAW_ACCEPT = '.cr2,.cr3,.crw,.nef,.nrw,.arw,.srf,.sr2,.dng,.raf,.orf,.rw2,.rwl,.pef,.srw,.x3f,.3fr,.fff,.iiq,.mos,.erf,.kdc,.dcr,.mrw,.mef,.gpr';
export const isRawName = n => RAW_RX.test(n || '');
// a file is RAW by its name, or (for a stored original without one) by its first bytes
export async function isRawFile(b) {
  if (!b) return false;
  if (b.name && isRawName(b.name)) return true;
  if (b.name && /\.(jpe?g|png|webp|gif|avif|bmp|heic|heif|hif|tiff?|svg)$/i.test(b.name)) return false;
  if (b.type && /^image\/(jpeg|png|webp|gif|avif|bmp|heic|heif|tiff|svg)/.test(b.type)) return false;
  try {
    const u = await headBytes(b, 65536),
      s = String.fromCharCode(...u.subarray(0, 16));
    if ((u[0] === 0xff && u[1] === 0xd8) || plainTiff(u)) return false;
    return /^(II\*\0|MM\0\*|IIRO|IIU\0|IIRS|FUJIFILM|FOVb|\0MRM)/.test(s) || /^....ftypcrx/.test(s);
  } catch (e) {
    return false;
  }
}
function rawLib() {
  if (RAW.lib) return RAW.lib;
  RAW.lib = (async () => {
    const base = new URL('lib/flashraw/', document.baseURI).href;
    try {
      const m = await import(base + 'worker.browser.js');
      const pool = m.createWorkerPool({ size: 1 });
      await pool.getCapabilities();
      RAW.how = 'worker';
      return { open: b => pool.open(b) };
    } catch (e) {
      console.warn('RAW worker unavailable', e);
      RAW.err = String((e && e.message) || e);
    }
    try {
      const m = await import(base + 'browser.js');
      await m.FlashRaw.init({ threads: false });
      RAW.how = 'page';
      return { open: b => m.FlashRaw.open(b) };
    } catch (e) {
      console.warn('RAW decoder unavailable', e);
      RAW.err = String((e && e.message) || e);
    }
    RAW.how = 'preview';
    return null;
  })();
  return RAW.lib;
}
function exifFromRaw(m) {
  if (!m) return null;
  const c = m.camera || {},
    l = m.lens || {},
    x = m.exposure || {},
    o = {};
  if (c.make) o.make = c.canonicalMake || c.make;
  if (c.model) o.model = c.canonicalModel || c.model;
  if (l.model) o.lens = String(l.model).slice(0, 60);
  if (x.exposureTime) o.exposureTime = x.exposureTime;
  if (x.fNumber) o.fNumber = x.fNumber;
  if (x.iso) o.iso = x.iso;
  if (x.focalLength) o.focalLength = x.focalLength;
  if (x.focalLength35mm) o.focal35 = x.focalLength35mm;
  if (x.exposureBias != null) o.bias = x.exposureBias;
  if (m.captureTime)
    o.taken = String(m.captureTime)
      .replace(/^(\d{4})-(\d\d)-(\d\d)T?/, '$1:$2:$3 ')
      .slice(0, 19);
  o.raw = String(m.format || 'RAW').toUpperCase();
  return o;
}
// rotate or mirror a bitmap by an EXIF orientation code
export async function orientBitmap(b, o) {
  if (!o || o === 1) return b;
  const sw = o >= 5,
    c = document.createElement('canvas');
  c.width = sw ? b.height : b.width;
  c.height = sw ? b.width : b.height;
  const x = ctx2d(c),
    W = b.width,
    H = b.height;
  const T = {
    2: [-1, 0, 0, 1, W, 0],
    3: [-1, 0, 0, -1, W, H],
    4: [1, 0, 0, -1, 0, H],
    5: [0, 1, 1, 0, 0, 0],
    6: [0, 1, -1, 0, H, 0],
    7: [0, -1, -1, 0, H, W],
    8: [0, -1, 1, 0, 0, W],
  }[o];
  if (!T) return b;
  x.setTransform(...T);
  x.drawImage(b, 0, 0);
  if (b.close) b.close();
  return createImageBitmap(c);
}
// the largest JPEG the camera embedded in the file, found by walking JPEG markers (no decoder needed)
export function embeddedJpegs(u8) {
  const out = [],
    n = u8.length;
  let seen = 0,
    dead = n - 1;
  for (let i = 0; i < n - 4 && seen < 400; i++) {
    if (u8[i] !== 0xff || u8[i + 1] !== 0xd8 || u8[i + 2] !== 0xff) continue;
    seen++;
    let p = i + 2,
      w = 0,
      h = 0,
      end = 0;
    while (p + 4 < n) {
      if (u8[p] !== 0xff) break;
      const mk = u8[p + 1];
      if (mk === 0xff) {
        p++;
        continue;
      }
      const len = (u8[p + 2] << 8) | u8[p + 3];
      if (len < 2) break;
      if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) {
        h = (u8[p + 5] << 8) | u8[p + 6];
        w = (u8[p + 7] << 8) | u8[p + 8];
      }
      if (mk === 0xda) {
        // a scan that ran to the end of the file without an EOI is not repeated from a later start: nothing past
        // `dead` holds an EOI, so each byte is scanned once in all, however many SOIs the file has
        const q0 = p + 2 + len;
        let q = q0;
        while (q < dead) {
          if (u8[q] === 0xff && u8[q + 1] === 0xd9) {
            end = q + 2;
            break;
          }
          q++;
        }
        if (!end && q0 < dead) dead = q0;
        break;
      }
      p += 2 + len;
    }
    if (end && w >= 160 && h >= 120) {
      out.push({ start: i, end, w, h });
      i = end - 1;
    }
  }
  return out.sort((a, b) => b.w * b.h - a.w * a.h);
}
// TIFF orientation tag of a TIFF-based RAW (CR2, NEF, ARW, ORF, RW2, PEF, DNG...)
function tiffOrientation(u8) {
  try {
    const v = new DataView(u8.buffer, u8.byteOffset, Math.min(u8.length, 1 << 20)),
      le = v.getUint16(0) === 0x4949;
    if (!le && v.getUint16(0) !== 0x4d4d) return 1;
    const o = v.getUint32(4, le),
      cnt = v.getUint16(o, le);
    for (let k = 0; k < cnt; k++) {
      const e = o + 2 + k * 12;
      if (v.getUint16(e, le) === 0x0112) {
        const r = v.getUint16(e + 8, le);
        return r >= 1 && r <= 8 ? r : 1;
      }
    }
  } catch (e) {}
  return 1;
}
async function previewFromBytes(u8) {
  for (const j of embeddedJpegs(u8).slice(0, 3)) {
    try {
      const b = await createImageBitmap(new Blob([u8.subarray(j.start, j.end)], { type: 'image/jpeg' }), { imageOrientation: 'from-image' });
      return { bmp: await orientBitmap(b, tiffOrientation(u8)), preview: true };
    } catch (e) {}
  }
  return null;
}
// ---- float RAW ---------------------------------------------------------------
// The developer's camera look only exists in its 8-bit output, so the app fits that look per file: a reference
// 8-bit rendering is compared with the scene-linear one, pixel by pixel, and a base curve on each channel
// is fitted to it (that model matches the developer to about 1.5 8-bit levels). Above the brightest point the
// reference could show, the curve keeps rising instead of clipping, so blown highlights keep their detail
// above display white, where Highlights, Whites and Exposure can bring it back.
export const RAW_CR = [-16, 3],
  RAW_BINS = 72;
const h2f = (() => {
  const t = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const e = (h >> 10) & 31,
      f = h & 1023,
      sg = h & 0x8000 ? -1 : 1;
    t[h] = e === 0 ? sg * f * 5.960464477539063e-8 : e === 31 ? (f ? NaN : sg * Infinity) : sg * Math.pow(2, e - 15) * (1 + f / 1024);
  }
  return t;
})();
const s2l = v => {
  v /= 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};
function oriUV(o, x, y) {
  switch (o) {
    case 2:
      return [1 - x, y];
    case 3:
      return [1 - x, 1 - y];
    case 4:
      return [x, 1 - y];
    case 5:
      return [y, x];
    case 6:
      return [y, 1 - x];
    case 7:
      return [1 - y, 1 - x];
    case 8:
      return [1 - y, x];
    default:
      return [x, y];
  }
}
// ref: oriented rgba8 frame; lin: sensor-oriented scene-linear f16 frame (3 channels); o: orientation still to apply to lin.
// The curve is per channel, one curve for all three (that model matches the developer's look to about 2 levels in
// 8-bit on Canon, Nikon and Sony files). Half the samples fit it, the other half check it: a file whose look the
// curve cannot reproduce closely is not given the float path at all, so the look of a RAW never changes.
export function fitRawCurve(ref, lin, o) {
  const RW = ref.width,
    RH = ref.height,
    LW = lin.width,
    LH = lin.height,
    rd = ref.data,
    ld = lin.data,
    ch = lin.channels || 3;
  const block = Math.max(LW, LH) > Math.max(RW, RH) * 1.5 ? 2 : 1;
  const [a, b] = RAW_CR,
    bw = (b - a) / RAW_BINS,
    bins = Array.from({ length: RAW_BINS }, () => /** @type {number[]} */ ([])),
    clipX = /** @type {number[]} */ ([]),
    check = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 40000; k++) {
    const x = Math.floor(rnd() * RW),
      y = Math.floor(rnd() * RH),
      ri = (y * RW + x) * 4;
    const [u, v] = oriUV(o, (x + 0.5) / RW, (y + 0.5) / RH);
    const lx = Math.min(LW - block, Math.max(0, Math.floor(u * LW - (block - 1) / 2))),
      ly = Math.min(LH - block, Math.max(0, Math.floor(v * LH - (block - 1) / 2)));
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let j = 0; j < block; j++) for (let i = 0; i < block; i++) sum += h2f[ld[((ly + j) * LW + lx + i) * ch + c]];
      const sv = sum / (block * block),
        r8 = rd[ri + c];
      if (!(sv > 1e-6) || r8 <= 2) continue;
      const ls = Math.log2(sv);
      if (k & 1) {
        check.push(ls, r8);
        continue;
      }
      if (r8 >= 254) clipX.push(ls);
      const bi = Math.floor((ls - a) / bw);
      if (bi >= 0 && bi < RAW_BINS) bins[bi].push(r8 >= 254 ? 0 : Math.log2(s2l(r8)));
    }
  }
  const med = arr => {
    arr.sort((p, q) => p - q);
    return arr[arr.length >> 1];
  };
  const X = [],
    Y = [];
  let n = 0;
  for (let i = 0; i < RAW_BINS; i++) {
    const B = bins[i];
    if (B.length < 12) continue;
    const nc = B.filter(v => v === 0).length;
    if (nc > B.length * 0.45) continue;
    X.push(a + (i + 0.5) * bw);
    Y.push(med(B));
    n += B.length;
  }
  if (X.length < 6 || n < 3000) return null;
  for (let i = 1; i < Y.length; i++) Y[i] = Math.max(Y[i], Y[i - 1] + 0.002); // monotone
  // slope over the brightest 1.5 EV the reference could show, kept between 0.35 and 1
  const xe = X[X.length - 1];
  let sx = 0,
    sy = 0,
    sxx = 0,
    sxy = 0,
    m = 0;
  for (let i = 0; i < X.length; i++)
    if (X[i] >= xe - 1.5) {
      sx += X[i];
      sy += Y[i];
      sxx += X[i] * X[i];
      sxy += X[i] * Y[i];
      m++;
    }
  let slope = m >= 2 ? (m * sxy - sx * sy) / Math.max(1e-6, m * sxx - sx * sx) : 1;
  slope = Math.min(1, Math.max(0.35, slope));
  // where the reference blew out, the curve must already be at display white, so an untouched edit clips the same
  /** @type {number | null} */
  let xc = null;
  if (clipX.length >= 20) {
    clipX.sort((p, q) => p - q);
    xc = clipX[Math.floor(clipX.length * 0.1)];
    if (xc > xe && Y[Y.length - 1] + slope * (xc - xe) < 0) slope = Math.max(slope, -Y[Y.length - 1] / (xc - xe));
  }
  const out = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const x = a + ((b - a) * i) / 255;
    let y;
    if (x <= X[0])
      y = Y[0] + (x - X[0]); // shadows: a constant gain below the darkest bin
    else if (x >= xe) y = Y[Y.length - 1] + slope * (x - xe);
    else {
      let j = 1;
      while (X[j] < x) j++;
      const t = (x - X[j - 1]) / (X[j] - X[j - 1]);
      y = Y[j - 1] + (Y[j] - Y[j - 1]) * t;
    }
    out[i] = y;
  }
  // check on the other half: mean error in 8-bit levels where the reference is not blown out
  const enc = v => {
    v = Math.min(1, Math.max(0, v));
    return 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  };
  // noise makes single pixels disagree in a high-ISO frame, so what is judged is the systematic error: the mean
  // error at each brightness level, weighted by how much of the picture sits at that level
  let err = 0,
    ne = 0,
    clipOk = 0,
    clipN = 0;
  const lv = new Float64Array(32),
    lc = new Float64Array(32);
  for (let q = 0; q < check.length; q += 2) {
    const t = Math.min(1, Math.max(0, (check[q] - a) / (b - a))) * 255,
      i = Math.floor(t),
      fr = t - i,
      pv = enc(Math.pow(2, out[i] * (1 - fr) + out[Math.min(255, i + 1)] * fr)),
      r8 = check[q + 1];
    if (r8 >= 254) {
      clipN++;
      if (pv >= 250) clipOk++;
    } else {
      err += Math.abs(pv - r8);
      ne++;
      const L = r8 >> 3;
      lv[L] += pv - r8;
      lc[L]++;
    }
  }
  let bias = 0;
  for (let L = 0; L < 32; L++) if (lc[L]) bias += Math.abs(lv[L] / lc[L]) * lc[L];
  bias = ne ? bias / ne : 99;
  const mad = ne ? err / ne : 99;
  return {
    curve: out,
    range: RAW_CR,
    slope,
    clipAt: xc,
    samples: n,
    mad,
    bias,
    clipOk: clipN ? clipOk / clipN : 1,
    ok: bias < 2.5 && (!clipN || clipOk / clipN > 0.8),
  };
}
export const rawFloatOK = () => typeof GL !== 'undefined' && GL && E.float && !!E.sourceFromRaw;
// Develop a RAW file at least `long` pixels on its long side (when the sensor has them). Files twice that size are
// binned 2x2, which is both faster and cleaner than demosaicing and then shrinking. Returns an oriented 8-bit bitmap
// (always) and, where the GPU renders in float, `hdr`: the scene-linear frame and its fitted base curve.
export async function decodeRaw(file, long, o) {
  o = o || {};
  const t0 = performance.now();
  /** @type {any} */
  let lib = null;
  try {
    lib = await rawLib();
  } catch (e) {}
  if (lib) {
    /** @type {any} the open RAW file */
    let r = null;
    try {
      r = await lib.open(file);
      const m = r.metadata,
        big = Math.max(m.width || 0, m.height || 0);
      const exif = exifFromRaw(m),
        size = m.width && m.height ? ((m.orientation || 1) >= 5 ? [m.height, m.width] : [m.width, m.height]) : null;
      if (o.thumb) {
        const p = await r.preview();
        if (p && p.data && /jpeg/.test(p.mimeType || '')) {
          const b = await createImageBitmap(new Blob([p.data], { type: 'image/jpeg' }));
          const bmp = await orientBitmap(b, p.orientation || 1);
          return { bmp, exif, size, preview: true, ms: performance.now() - t0 };
        }
      }
      const half = (!!long && big / 2 >= long * 0.7) || big > (E.maxTex || 4096);
      /** @type {any} */
      let hdr = null,
        f;
      if (rawFloatOK() && !o.eightBit && !RAW.force8) {
        f = await r.decode({ output: 'rgba8', demosaic: 'half-size', highlights: 'blend', previewFallback: true });
        if (f.source !== 'preview') {
          const lin = await r.decode({ output: 'linear-rgb', sampleType: 'f16', demosaic: half ? 'half-size' : 'auto', highlights: 'reconstruct' });
          const fit = fitRawCurve(f, lin, lin.orientation || 1);
          RAW.fit = fit && { bias: +fit.bias.toFixed(2), mad: +fit.mad.toFixed(2), clipOk: +fit.clipOk.toFixed(2), ok: fit.ok };
          if (fit && fit.ok) {
            const lo = lin.orientation || 1;
            hdr = {
              data: lin.data,
              w: lin.width,
              h: lin.height,
              orient: lo,
              ow: lo >= 5 ? lin.height : lin.width,
              oh: lo >= 5 ? lin.width : lin.height,
              curve: fit.curve,
              range: fit.range,
              fit,
            };
          } else if (!half) f = await r.decode({ output: 'rgba8', demosaic: 'auto', highlights: 'blend', previewFallback: true });
        }
      } else f = await r.decode({ output: 'rgba8', demosaic: half ? 'half-size' : 'auto', highlights: 'blend', previewFallback: true });
      const bmp = await createImageBitmap(new ImageData(new Uint8ClampedArray(f.data.buffer, f.data.byteOffset, f.width * f.height * 4), f.width, f.height));
      RAW.last = {
        format: m.format,
        camera: m.camera && m.camera.name,
        w: hdr ? hdr.ow : f.width,
        h: hdr ? hdr.oh : f.height,
        half,
        source: f.source || 'raw',
        float: !!hdr,
        how: RAW.how,
        ms: Math.round(performance.now() - t0),
        fit: RAW.fit || null,
      };
      // the file's own preview is all there is of it, at its own size and not the sensor's
      const preview = f.source === 'preview';
      return { bmp, exif, size: preview ? [bmp.width, bmp.height] : size, hdr, preview, ms: performance.now() - t0 };
    } catch (e) {
      console.warn('RAW decode failed, trying the embedded preview', e);
      RAW.err = String((e && e.message) || e);
    } finally {
      try {
        r && r.close();
      } catch (e) {}
    }
  }
  const u8 = new Uint8Array(await file.arrayBuffer()),
    p = await previewFromBytes(u8);
  if (p) {
    RAW.last = { source: 'embedded-jpeg', how: RAW.how, w: p.bmp.width, h: p.bmp.height, ms: Math.round(performance.now() - t0) };
    return { bmp: p.bmp, exif: null, size: [p.bmp.width, p.bmp.height], preview: true };
  }
  throw Object.assign(new Error('This RAW file could not be read' + (RAW.err ? ': ' + RAW.err : '')), { told: true });
}
// the GPU source of a decoded original no bigger than `lim` on its long side: float for a RAW with `hdr`, else from the bitmap
export function sourceOfDecoded(dec, lim) {
  const H = dec.hdr;
  if (H && rawFloatOK()) {
    const k = Math.min(1, lim / Math.max(H.ow, H.oh)),
      w = Math.round(H.ow * k),
      h = Math.round(H.oh * k);
    try {
      const src = E.sourceFromRaw(H.data, H.w, H.h, H.curve, H.range, w, h, H.orient);
      if (src) {
        if (H.fmt) src.fmt = H.fmt;
        if (H.alpha) dec.alpha = H.alpha; // at this frame's size, finer than the alpha split from the 8-bit bitmap
        dec.hdr = null;
        return { src, w, h, scaled: k < 1 };
      }
    } catch (e) {
      console.warn('float RAW source failed', e);
    }
  }
  return null;
}
export async function headBytes(b, n) {
  try {
    return new Uint8Array(await b.slice(0, n).arrayBuffer());
  } catch (e) {
    return new Uint8Array(0);
  }
}
// a TIFF that is a picture, not a TIFF-based RAW: judged by its first IFD
export function plainTiff(u) {
  if (u.length < 16) return false;
  const le = u[0] === 0x49 && u[1] === 0x49;
  if (!le && !(u[0] === 0x4d && u[1] === 0x4d)) return false;
  const v = new DataView(u.buffer, u.byteOffset, u.length);
  if (v.getUint16(2, le) !== 42 || (u[8] === 0x43 && u[9] === 0x52)) return false; // CR2 says "CR" here
  const o = v.getUint32(4, le);
  if (o + 2 > u.length) return false;
  const n = v.getUint16(o, le),
    t = {};
  for (let k = 0; k < n && o + 14 + k * 12 <= u.length; k++) {
    const e = o + 2 + k * 12,
      ty = v.getUint16(e + 2, le);
    t[v.getUint16(e, le)] = ty === 3 ? v.getUint16(e + 8, le) : v.getUint32(e + 8, le);
  }
  if (t[50706] != null || t[330] != null || (t[254] || 0) & 1) return false; // DNGVersion, SubIFDs or a preview first: a RAW's layout
  return [1, 5, 8, 32773, 32946].includes(t[259] == null ? 1 : t[259]) && [0, 1, 2, 3, 5].includes(t[262] == null ? 2 : t[262]);
}
