// Export's pixel conversion and metadata writers: pure functions of typed arrays and Blobs, with no DOM, GL or state, so
// node tests reach them (tests/export-data.mjs).
import { APP_NAME } from '../core/constants.js';
import { exifNum } from '../core/analysis.js';
import { iccpChunk, pngChunk } from './png16.js';
import { SRGB_ICC } from '../srgb-icc.js';

// ---- pixels: a finished frame read back holds premultiplied colours (matted on black), its coverage beside it ----
// The 8-bit rule, in place: px is RGBA bytes, cov one byte a pixel, or null for an opaque picture. mode: true keeps
// straight colours and the alpha (PNG, WebP, TIFF), 'checks' puts the picture over grey checks as the view does (thumbnails,
// Look previews), anything else over white
export function coverPixels(px, cov, w, h, mode) {
  if (!cov) {
    for (let i = 3; i < px.length; i += 4) px[i] = 255;
    return px;
  }
  const W = w,
    sq = Math.max(4, Math.round(Math.max(w, h) / 24));
  for (let i = 0, j = 0; j < cov.length; i += 4, j++) {
    const v = cov[j];
    if (v === 255) {
      px[i + 3] = 255;
      continue;
    }
    const bg = mode === 'checks' ? ((Math.floor((j % W) / sq) + Math.floor(Math.floor(j / W) / sq)) % 2 ? 153 : 204) : 255;
    for (let c = 0; c < 3; c++) {
      const u = v ? Math.min(255, (px[i + c] * 255) / v) : 0;
      px[i + c] = mode === true ? u : Math.round((u * v + bg * (255 - v)) / 255);
    }
    px[i + 3] = mode === true ? v : 255;
  }
  return px;
}
// the 16-bit rule: f is RGBA floats 0..1; n pixels come back as RGB or RGBA (alpha: a transparent original keeps its
// coverage, else it is put on white, as the 8-bit export does)
export function samples16(f, cov, alpha, n) {
  const ch = alpha ? 4 : 3,
    out = new Uint16Array(n * ch),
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
        // the readback colours are already premultiplied (matted on black), so no second multiply: as coverPixels and FS_VIEW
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
// without float targets: the 8-bit frame, after coverPixels, widened
export function widen16(b, alpha, n) {
  const ch = alpha ? 4 : 3,
    out = new Uint16Array(n * ch);
  for (let i = 0, j = 0; i < n; i++, j += ch) {
    out[j] = b[i * 4] * 257;
    out[j + 1] = b[i * 4 + 1] * 257;
    out[j + 2] = b[i * 4 + 2] * 257;
    if (alpha) out[j + 3] = b[i * 4 + 3] * 257;
  }
  return out;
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
// the chunks of a PNG's metadata: eXIf, then the copyright and author, as tEXt when Latin-1 can hold them, else as iTXt (UTF-8). They go straight after IHDR.
export function pngMeta(tiff, o) {
  const latin = s =>
    Uint8Array.from(String(s).slice(0, 200), c => {
      const n = c.charCodeAt(0);
      return n >= 32 && n < 256 && n !== 127 ? n : 63;
    });
  const text = (k, val) => {
    const v = [...String(val)].slice(0, 200).join('');
    if (/[^\x00-\xff]/.test(v)) {
      // keyword, 0, not compressed (two bytes), no language, no translated keyword, the text
      const kw = latin(k),
        u = new TextEncoder().encode(v.replace(/[\x00-\x1f\x7f]/g, '?')),
        d = new Uint8Array(kw.length + 5 + u.length);
      d.set(kw);
      d.set(u, kw.length + 5);
      return pngChunk('iTXt', d);
    }
    const kk = latin(k),
      vv = latin(val),
      d = new Uint8Array(kk.length + 1 + vv.length);
    d.set(kk);
    d.set(vv, kk.length + 1);
    return pngChunk('tEXt', d);
  };
  const parts = [pngChunk('eXIf', tiff)];
  if (o.copyright) parts.push(text('Copyright', o.copyright));
  if (o.artist) parts.push(text('Author', o.artist));
  parts.push(text('Software', APP_NAME));
  return parts;
}
// ---- the finished file: metadata and the sRGB profile ----
const ascii = (a, at, n) => String.fromCharCode(...a.subarray(at, at + n));
// what SRGB_ICC takes in a JPEG or WebP at most, with its headers
export const ICC_ROOM = 18 + SRGB_ICC.length;
// a JPEG's profile: one APP2, numbered 1 of 1
function iccSegment() {
  const seg = new Uint8Array(18 + SRGB_ICC.length),
    L = seg.length - 2;
  seg.set([0xff, 0xe2, L >> 8, L & 255]);
  seg.set(new TextEncoder().encode('ICC_PROFILE\0'), 4);
  seg.set([1, 1], 16);
  seg.set(SRGB_ICC, 18);
  return seg;
}
// does a JPEG have a profile already? Reads the segments up to the scan
function jpegHasIcc(a) {
  for (let at = 2; at + 4 <= a.length && a[at] === 0xff && a[at + 1] !== 0xda; at += 2 + ((a[at + 2] << 8) | a[at + 3]))
    if (a[at + 1] === 0xe2 && ascii(a, at + 4, 12) === 'ICC_PROFILE\0') return true;
  return false;
}
// a PNG after its IHDR, as parts, with one iCCP before the picture and no sRGB chunk, as a file should not have both
function pngWithIcc(a) {
  const v = new DataView(a.buffer),
    parts = [];
  let at = 33,
    has = false;
  while (at + 12 <= a.length) {
    const type = ascii(a, at + 4, 4),
      end = at + 12 + v.getUint32(at);
    if (type === 'IDAT') break;
    if (type === 'iCCP') has = true;
    if (type !== 'sRGB') parts.push(a.subarray(at, end));
    at = end;
  }
  return [...(has ? [] : [iccpChunk()]), ...parts, a.subarray(at)];
}
// a RIFF chunk, padded to an even length
function riffChunk(id, data) {
  const out = new Uint8Array(8 + data.length + (data.length & 1));
  out.set(new TextEncoder().encode(id));
  new DataView(out.buffer).setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}
// finishes a picture the browser encoded, in JPEG (APP1 and APP2 segments), PNG (eXIf, text and iCCP chunks) and WebP (ICCP
// and EXIF chunks in a VP8X container): its metadata, and the sRGB profile unless the encoder wrote one.
// o: {camera, artist, copyright, w, h}; without camera, only the copyright, author, software and profile are written, never
// the camera, lens, exposure or date.
export async function withExif(blob, img, o) {
  if (!blob) return blob;
  o = o || {};
  const a = new Uint8Array(await blob.arrayBuffer());
  try {
    const seg = exifSegment(o.camera === false ? null : img.exif, o),
      tiff = seg.subarray(10);
    if (blob.type === 'image/jpeg' && a[0] === 0xff && a[1] === 0xd8) {
      // after the JFIF APP0 where there is one: Firefox's createImageBitmap refuses an APP1 before it
      const at = a[2] === 0xff && a[3] === 0xe0 ? 4 + ((a[4] << 8) | a[5]) : 2;
      return new Blob([a.subarray(0, at), seg, ...(jpegHasIcc(a) ? [] : [iccSegment()]), a.subarray(at)], { type: 'image/jpeg' });
    }
    if (blob.type === 'image/png' && a[1] === 0x50 && a[12] === 0x49 && a[15] === 0x52) {
      // after IHDR, which is always first
      return new Blob([a.subarray(0, 33), ...pngMeta(tiff, o), ...pngWithIcc(a)], { type: 'image/png' });
    }
    if (blob.type === 'image/webp' && ascii(a, 8, 4) === 'WEBP') {
      const v = new DataView(a.buffer),
        id = ascii(a, 12, 4),
        ex = riffChunk('EXIF', tiff);
      let head,
        body = a.subarray(12);
      if (id === 'VP8X') {
        // a container already
        head = a.slice(12, 30);
        body = a.subarray(30);
      } else {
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
        head = riffChunk('VP8X', new Uint8Array(10));
        head[8] = alpha ? 0x10 : 0;
        head[12] = (w - 1) & 255;
        head[13] = ((w - 1) >> 8) & 255;
        head[14] = (w - 1) >> 16;
        head[15] = (h - 1) & 255;
        head[16] = ((h - 1) >> 8) & 255;
        head[17] = (h - 1) >> 16;
      }
      // the profile goes straight after VP8X, where the encoder's own would be; the flags say that both are there
      const icc = ascii(body, 0, 4) === 'ICCP' ? new Uint8Array(0) : riffChunk('ICCP', SRGB_ICC);
      head[8] |= 0x28;
      const size = 4 + head.length + icc.length + body.length + ex.length,
        riff = a.slice(0, 12);
      new DataView(riff.buffer).setUint32(4, size, true);
      return new Blob([riff, head, icc, body, ex], { type: 'image/webp' });
    }
  } catch (e) {
    console.warn('export metadata', e);
  }
  return blob;
}
