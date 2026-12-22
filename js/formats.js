// TIFF and HEIF/HEIC decoding for Vignette. A module: js/formats-worker.js runs it off the page, and the page
// imports it itself when workers are unavailable. The decoders it drives are vendored and loaded on first use:
// lib/utif (UTIF.js with pako) for TIFF, lib/libheif (libheif compiled to WebAssembly) for HEIF/HEIC.
//
// tiff(buffer, o) and heif(buffer, o) resolve { w, h, rgba, lin, orient, size, bits, binned, transparent }, tiff also { alpha }:
//   rgba    Uint8ClampedArray, w x h, unpremultiplied (what an ImageData takes)
//   lin     for a 16-bit TIFF when o.hdr: Uint16Array of half floats, 3 per pixel, w x h, scene-linear (sRGB primaries),
//           so the editor keeps the precision that 8 bits would throw away; otherwise null. A transparent TIFF's are
//           matted on black in sRGB-encoded space (colour x alpha, then linearised), as the editor's 8-bit path mats them
//   transparent  a TIFF or HEIF with an alpha sample that is not 255 everywhere. rgba then carries it, with straight colours
//   alpha   for a transparent TIFF with lin: Uint8Array of w x h, the float frame's alpha; otherwise null
//   orient  TIFF orientation code still to apply (1 = none). libheif applies HEIF's own rotation and mirroring itself
//   size    the stored image's own width and height, before any binning
//   binned  the integer factor the image was box-averaged by: files more than twice o.long, or larger than o.maxTex,
//           are binned, which is quicker and cleaner than decoding at full size and shrinking later
export const VignetteFormats = (function (G) {
  'use strict';
  const F = {};
  // an error whose message is for the person (whyNot() in js/app/formats.js shows it); any other is only logged
  const told = m => Object.assign(new Error(m), { told: true });

  // ---- loading ---------------------------------------------------------------------------------------------------
  const loaded = {};
  function script(url) {
    // a module worker has no importScripts: the vendored decoders are classic scripts, so run them as one would, in global scope
    if (typeof document === 'undefined')
      return fetch(url)
        .then(r => {
          if (!r.ok) throw new Error('Could not load ' + url + ' (HTTP ' + r.status + ')');
          return r.text();
        })
        .then(t => {
          (0, eval)(t + '\n//# sourceURL=' + url);
        });
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = url;
      s.onload = res;
      s.onerror = () => rej(new Error('Could not load ' + url));
      document.head.appendChild(s);
    });
  }
  F.load = function (kind, base) {
    if (loaded[kind]) return loaded[kind];
    const p =
      kind === 'tiff'
        ? G.UTIF
          ? Promise.resolve()
          : script(base + 'lib/utif/pako_inflate.min.js').then(() => script(base + 'lib/utif/UTIF.js'))
        : (async () => {
            if (!G.libheif) await script(base + 'lib/libheif/libheif.js');
            const r = await fetch(base + 'lib/libheif/libheif.wasm');
            if (!r.ok) throw new Error('Could not load libheif.wasm (HTTP ' + r.status + ')');
            const wasmBinary = await r.arrayBuffer();
            // libheif.js instantiates its WebAssembly synchronously once it has the bytes, then calls onRuntimeInitialized
            return new Promise((res, rej) => {
              try {
                G.libheif({
                  wasmBinary,
                  onRuntimeInitialized() {
                    res(this);
                  },
                  onAbort: e => rej(new Error('libheif: ' + e)),
                  print() {},
                  printErr() {},
                });
              } catch (e) {
                rej(e);
              }
            });
          })();
    loaded[kind] = p.catch(e => {
      loaded[kind] = null;
      throw e;
    });
    return loaded[kind];
  };

  // ---- shared ----------------------------------------------------------------------------------------------------
  const f32 = new Float32Array(1),
    u32 = new Uint32Array(f32.buffer);
  function half(v) {
    // float to IEEE half, round to nearest
    f32[0] = v;
    const x = u32[0],
      s = (x >>> 16) & 0x8000,
      e = ((x >>> 23) & 0xff) - 112;
    let m = x & 0x7fffff;
    if (e >= 31) return s | 0x7c00;
    if (e <= 0) {
      if (e < -10) return s;
      m = (m | 0x800000) >> (1 - e);
      return s | ((m + 0x1000) >> 13);
    }
    return s | ((e << 10) + ((m + 0x1000) >> 13));
  }
  /** @type {Float32Array | null} */
  let LIN16 = null; // sRGB-encoded 16-bit value to linear light
  function lin16() {
    if (LIN16) return LIN16;
    LIN16 = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) {
      const v = i / 65535;
      LIN16[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return LIN16;
  }
  // The most decoded bytes a file may ask for, checked from its header before anything is allocated. A TIFF is
  // counted as stored (width x height x samples x bits), 1 GiB at most. A HEIF is counted as the RGBA libheif fills
  // (w x h x 4), 512 MiB at most (about 134 MP), as libheif's own copy is in memory beside it. docs/limits.md says the same.
  const MAX_TIFF_BYTES = 2 ** 30,
    MAX_HEIF_BYTES = 2 ** 29;
  function binning(w, h, o) {
    const big = Math.max(w, h),
      lim = o.maxTex || 16384;
    let f = 1;
    if (o.long && big >= o.long * 2) f = Math.floor(big / o.long);
    while (Math.floor(big / f) > lim) f++;
    return f;
  }

  // box averages of libheif's RGBA by f, colours weighted by alpha so that hidden ones do not bleed into edges.
  // premultiplied: the colours arrive multiplied by their alpha, and leave straight. A side shorter than f becomes 1 px
  F.binRGBA = function (rgba, w, h, f, premultiplied) {
    const fx = Math.min(f, w),
      fy = Math.min(f, h),
      ow = Math.floor(w / fx),
      oh = Math.floor(h / fy);
    let out = rgba;
    if (f > 1 || premultiplied) {
      out = new Uint8ClampedArray(ow * oh * 4);
      for (let y = 0; y < oh; y++)
        for (let x = 0; x < ow; x++) {
          let r = 0,
            g = 0,
            b = 0,
            sum = 0;
          for (let j = 0; j < fy; j++)
            for (let i = 0, q = ((y * fy + j) * w + x * fx) * 4; i < fx; i++, q += 4) {
              const a = rgba[q + 3];
              r += premultiplied ? Math.min(rgba[q], a) * 255 : rgba[q] * a;
              g += premultiplied ? Math.min(rgba[q + 1], a) * 255 : rgba[q + 1] * a;
              b += premultiplied ? Math.min(rgba[q + 2], a) * 255 : rgba[q + 2] * a;
              sum += a;
            }
          const d = (y * ow + x) * 4;
          if (sum) {
            out[d] = Math.round(r / sum);
            out[d + 1] = Math.round(g / sum);
            out[d + 2] = Math.round(b / sum);
          }
          out[d + 3] = Math.round(sum / (fx * fy));
        }
    }
    let transparent = false;
    for (let i = 3; i < out.length && !transparent; i += 4) transparent = out[i] < 255;
    return { rgba: out, w: ow, h: oh, transparent };
  };

  // ---- colour profiles -------------------------------------------------------------------------------------------
  // The app works in sRGB. A file in another colour space is converted on load: a tone curve per channel (65536-entry
  // tables) to linear light, then a 3x3 matrix to linear sRGB. That covers matrix/TRC ICC profiles (RGB and grey:
  // Adobe RGB, ProPhoto, Display P3, camera-neutral working spaces...) and HEIF's nclx colour descriptions. A profile
  // built on lookup tables (A2B0) or for CMYK is not converted: the pixels are taken as sRGB, as without a profile.
  // Colours outside sRGB are clipped in the 8-bit frame; the float frame keeps values above 1 and clips below 0.
  const D50 = [0.9642, 1, 0.8249];
  const inv3 = m => {
    const [a, b, c, d, e, f, g, h, i] = m,
      det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    return [
      (e * i - f * h) / det,
      (c * h - b * i) / det,
      (b * f - c * e) / det,
      (f * g - d * i) / det,
      (a * i - c * g) / det,
      (c * d - a * f) / det,
      (d * h - e * g) / det,
      (b * g - a * h) / det,
      (a * e - b * d) / det,
    ];
  };
  const mul3 = (a, b) => {
    const o = new Array(9);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    return o;
  };
  const mv3 = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
  // sRGB's colorants as ICC profiles state them (D50-adapted): linear sRGB to XYZ D50, and back
  const SRGB_XYZ = [0.4360747, 0.3850649, 0.1430804, 0.2225045, 0.7168786, 0.0606169, 0.0139322, 0.0971045, 0.7141733],
    XYZ_SRGB = inv3(SRGB_XYZ);
  const srgbDecode = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  /** @type {Float32Array | null} */
  let ENC = null; // linear 0..1 (65536 steps) to sRGB-encoded 0..1
  function enc() {
    if (ENC) return ENC;
    ENC = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) {
      const v = i / 65535;
      ENC[i] = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    }
    return ENC;
  }
  // RGB to XYZ D50 from chromaticities (x, y of red, green, blue and white), adapted by Bradford
  function primariesToXYZ(p) {
    const xyz = (x, y) => [x / y, 1, (1 - x - y) / y],
      R = xyz(p[0], p[1]),
      Gn = xyz(p[2], p[3]),
      B = xyz(p[4], p[5]),
      W = xyz(p[6], p[7]);
    let M = [R[0], Gn[0], B[0], R[1], Gn[1], B[1], R[2], Gn[2], B[2]];
    const S = mv3(inv3(M), W);
    M = M.map((v, i) => v * S[i % 3]);
    const BR = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296],
      sw = mv3(BR, W),
      dw = mv3(BR, D50);
    return mul3(mul3(inv3(BR), mul3([dw[0] / sw[0], 0, 0, 0, dw[1] / sw[1], 0, 0, 0, dw[2] / sw[2]], BR)), M);
  }
  // a colour transform: curves[c](v) gives linear light for an encoded v in 0..1; toXYZ is the device's matrix to XYZ D50
  function transform(curves, toXYZ, gray, name) {
    const T = gray ? null : mul3(XYZ_SRGB, toXYZ),
      lut = [],
      seen = new Map();
    for (let c = 0; c < (gray ? 1 : 3); c++) {
      const fn = curves[c];
      if (seen.has(fn)) {
        lut.push(seen.get(fn));
        continue;
      }
      const t = new Float32Array(65536);
      for (let i = 0; i < 65536; i++) t[i] = fn(i / 65535);
      seen.set(fn, t);
      lut.push(t);
    }
    // the same as sRGB, give or take rounding: no conversion, so such files keep their exact pixels
    let same = true;
    for (let i = 0; i < 65536 && same; i += 97)
      for (const t of lut)
        if (Math.abs(t[i] - srgbDecode(i / 65535)) > 4e-4) {
          same = false;
          break;
        }
    if (same && T)
      for (let i = 0; i < 9; i++)
        if (Math.abs(T[i] - (i % 4 === 0 ? 1 : 0)) > 2e-3) {
          same = false;
          break;
        }
    if (same) return null;
    const E8 = enc(),
      L0 = lut[0],
      L1 = lut[gray ? 0 : 1],
      L2 = lut[gray ? 0 : 2];
    // C: encoded device colour in, encoded sRGB out (clipped to 0..1); CL: linear sRGB out (clipped below 0 only)
    const apply = (C, CL) => {
      const r = L0[Math.round(C[0] * 65535)],
        g = L1[Math.round(C[1] * 65535)],
        b = L2[Math.round(C[2] * 65535)];
      let x, y, z;
      // T is null for a gray image
      if (!T) x = y = z = r;
      else {
        x = T[0] * r + T[1] * g + T[2] * b;
        y = T[3] * r + T[4] * g + T[5] * b;
        z = T[6] * r + T[7] * g + T[8] * b;
      }
      CL[0] = x > 0 ? x : 0;
      CL[1] = y > 0 ? y : 0;
      CL[2] = z > 0 ? z : 0;
      C[0] = E8[Math.round(Math.min(1, CL[0]) * 65535)];
      C[1] = E8[Math.round(Math.min(1, CL[1]) * 65535)];
      C[2] = E8[Math.round(Math.min(1, CL[2]) * 65535)];
    };
    return { name: name || '', gray: !!gray, apply };
  }
  const iccName = (v, o) => {
    try {
      const ty = String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
      if (ty === 'desc') {
        const n = Math.min(v.getUint32(o + 8), 120);
        let s = '';
        for (let i = 0; i < n; i++) {
          const c = v.getUint8(o + 12 + i);
          if (!c) break;
          s += String.fromCharCode(c);
        }
        return s;
      }
      if (ty === 'mluc') {
        const len = v.getUint32(o + 20),
          off = v.getUint32(o + 24);
        let s = '';
        for (let i = 0; i + 1 < Math.min(len, 240); i += 2) s += String.fromCharCode(v.getUint16(o + off + i));
        return s;
      }
    } catch (e) {}
    return '';
  };
  function iccCurve(v, o) {
    const ty = String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3)),
      s15 = p => v.getInt32(p) / 65536;
    if (ty === 'curv') {
      const n = v.getUint32(o + 8);
      // a count the data cannot hold is refused before the table is allocated
      if (n > (v.byteLength - o - 12) / 2) return null;
      if (n === 0) return x => x;
      if (n === 1) {
        const g = v.getUint16(o + 12) / 256;
        return x => Math.pow(x, g);
      }
      const t = new Float32Array(n);
      for (let i = 0; i < n; i++) t[i] = v.getUint16(o + 12 + 2 * i) / 65535;
      return x => {
        const f = x * (n - 1),
          i = Math.min(n - 2, Math.floor(f)),
          k = f - i;
        return t[i] + (t[i + 1] - t[i]) * k;
      };
    }
    if (ty === 'para') {
      const fn = v.getUint16(o + 8),
        np = [1, 3, 4, 5, 7][fn];
      if (np == null) return null;
      const [g, a, b, c, d, e, f] = Array.from({ length: 7 }, (_, i) => (i < np ? s15(o + 12 + 4 * i) : 0));
      const pw = u => (u > 0 ? Math.pow(u, g) : 0);
      if (fn === 0) return x => pw(x);
      if (fn === 1) return x => (x >= -b / a ? pw(a * x + b) : 0);
      if (fn === 2) return x => (x >= -b / a ? pw(a * x + b) + c : c);
      if (fn === 3) return x => (x >= d ? pw(a * x + b) : c * x);
      return x => (x >= d ? pw(a * x + b) + e : c * x + f);
    }
    return null;
  }
  // an ICC profile (bytes) to a transform; null when it is sRGB already, or not a kind this converts
  F.icc = function (u8) {
    try {
      if (!u8 || u8.length < 132) return null;
      const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      const four = o => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]),
        space = four(16),
        pcs = four(20);
      if (four(36) !== 'acsp' || pcs !== 'XYZ ' || (space !== 'RGB ' && space !== 'GRAY')) return null;
      const tags = {},
        n = Math.min(v.getUint32(128), 100);
      for (let i = 0; i < n; i++) {
        const e = 132 + 12 * i;
        if (e + 12 > u8.length) break;
        const off = v.getUint32(e + 4);
        if (off + 12 <= u8.length) tags[four(e)] = off;
      }
      const name = tags.desc != null ? iccName(v, tags.desc) : '';
      if (space === 'GRAY') {
        const k = tags.kTRC != null && iccCurve(v, tags.kTRC);
        return k ? transform([k], null, true, name) : null;
      }
      const need = ['rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC'];
      if (need.some(t => tags[t] == null)) return null; // a LUT-based profile
      const col = t => [0, 1, 2].map(i => v.getInt32(tags[t] + 8 + 4 * i) / 65536),
        R = col('rXYZ'),
        Gn = col('gXYZ'),
        B = col('bXYZ');
      const curves = ['rTRC', 'gTRC', 'bTRC'].map(t => iccCurve(v, tags[t]));
      if (curves.some(c => !c)) return null;
      // channels whose curve tags point at the same data share one table
      if (tags.gTRC === tags.rTRC) curves[1] = curves[0];
      if (tags.bTRC === tags.rTRC) curves[2] = curves[0];
      else if (tags.bTRC === tags.gTRC) curves[2] = curves[1];
      return transform(curves, [R[0], Gn[0], B[0], R[1], Gn[1], B[1], R[2], Gn[2], B[2]], false, name);
    } catch (e) {
      return null;
    }
  };
  // HEIF's nclx description: primaries as chromaticities, and an H.273 transfer code
  F.nclx = function (prim, transfer, code) {
    // BT.709-family curves are shown as sRGB, as browsers show such HEIF and AVIF files
    const fn = {
      1: srgbDecode,
      2: srgbDecode,
      6: srgbDecode,
      13: srgbDecode,
      14: srgbDecode,
      15: srgbDecode,
      4: x => Math.pow(x, 2.2),
      5: x => Math.pow(x, 2.8),
      8: x => x,
    }[transfer];
    if (!fn || !prim || prim.some(p => !(p > 0 && p < 1))) return null; // PQ, HLG and the like are not handled
    return transform(
      [fn, fn, fn],
      primariesToXYZ(prim),
      false,
      ({ 9: 'BT.2020', 11: 'DCI-P3', 12: 'Display P3', 4: 'BT.470M', 5: 'BT.601 PAL', 6: 'BT.601 NTSC' }[code] || 'primaries ' + code) + ' (nclx)',
    );
  };

  // ---- TIFF ------------------------------------------------------------------------------------------------------
  // UTIF parses the tags and supplies the codecs (none, LZW, Deflate, PackBits, CCITT); the strips or tiles are walked
  // here so that tiles with a predictor and planar (one plane per channel) files come out right too
  const tag = (d, t, def) => (d['t' + t] ? d['t' + t][0] : def);
  // UTIF's _decompress takes data exactly as long as its target for uncompressed and copies it, whatever the compression
  // tag says; compressed data of that length is decoded into a longer copy instead (with a buffer of its own: PackBits
  // writes from the start of the buffer)
  function unpack(U, one, ifds, data, off, n, code, tgt, at, fo) {
    const same = code !== 1 && n === tgt.length,
      t = same ? new Uint8Array(n + 1) : tgt;
    if (same) t.set(tgt);
    U.decode._decompress(one, ifds, data, off, n, code, t, at, fo);
    if (same) tgt.set(t.subarray(0, n));
  }
  // returns { px, le }: the samples, plane after plane when planar, rows packed; le: 16-bit samples are little-endian
  function chunks(U, data, page, ifds, w, h, spp, bps, planar) {
    const cmpr = tag(page, 259, 1),
      fo = tag(page, 266, 1),
      cs = planar === 2 ? 1 : spp,
      planes = planar === 2 ? spp : 1;
    const tiled = !!page.t322,
      cw = tiled ? page.t322[0] : w,
      ch = tiled ? tag(page, 323, 0) : Math.min(h, tag(page, 278, h) || h);
    if (!(Number.isInteger(cw) && Number.isInteger(ch) && cw > 0 && ch > 0))
      throw told('This TIFF has an invalid ' + (tiled ? 'tile' : 'strip') + ' size (' + cw + ' x ' + ch + ')');
    const offs = page.t273 || page.t324,
      cnts = page.t279 || page.t325;
    if (!offs) throw told('This TIFF has no image data');
    const rowB = Math.ceil((w * cs * bps) / 8),
      cRowB = Math.ceil((cw * cs * bps) / 8),
      across = Math.ceil(w / cw),
      down = Math.ceil(h / ch),
      per = across * down;
    const isLE = data[0] === 0x49,
      total = rowB * h * planes;
    // planes round their rows up to whole bytes one by one, and a tile may be far larger than its image
    if (total > MAX_TIFF_BYTES) throw told('This TIFF is too large (' + w + ' x ' + h + ')');
    if (tiled && cRowB * ch > MAX_TIFF_BYTES) throw told("This TIFF's tiles are too large (" + cw + ' x ' + ch + ')');
    // uncompressed strips stored one after another are read where they lie, with no copy
    if (cmpr === 1 && !tiled && tag(page, 317, 1) === 1 && offs[0] + total <= data.length && offs.every((v, i) => v === offs[0] + i * rowB * ch))
      return { px: data.subarray(offs[0], offs[0] + total), le: isLE };
    // strips of a chunky image decode one at a time into a single strip's buffer, and rows(y) hands back the row
    // wanted, so that the peak follows one strip and not the whole frame (a file with one strip is still whole)
    if (!tiled && planes === 1) {
      const buf = new Uint8Array(rowB * ch),
        one = { t258: [bps], t277: [cs], t278: [ch], t262: page.t262, t317: page.t317, isLE, width: w, height: ch },
        code = cmpr === 32946 ? 8 : cmpr;
      let cur = -1;
      return {
        px: buf,
        le: true,
        rows: y => {
          const i = Math.floor(y / ch);
          if (i !== cur) {
            cur = i;
            buf.fill(0);
            const n = i < offs.length && offs[i] < data.length ? Math.min(cnts ? cnts[i] : rowB * ch, data.length - offs[i]) : 0;
            if (n > 0) unpack(U, one, ifds, data, offs[i], n, code, buf, 0, fo);
          }
          return (y - i * ch) * rowB;
        },
      };
    }
    // strips decode straight into place (they span the full width, in order); tiles go through a scratch tile
    const out = new Uint8Array(total),
      tmp = tiled ? new Uint8Array(cRowB * ch) : null;
    // what UTIF's codec needs to know about one strip or tile; it also undoes the predictor and puts 16-bit samples
    // in little-endian order
    const one = { t258: [bps], t277: [cs], t278: [ch], t262: page.t262, t317: page.t317, isLE, width: cw, height: ch };
    const code = cmpr === 32946 ? 8 : cmpr; // the old Deflate code is the same stream
    for (let i = 0; i < offs.length && i < per * planes; i++) {
      const p = Math.floor(i / per),
        k = i % per,
        cx = (k % across) * cw,
        cy = Math.floor(k / across) * ch;
      const len = cnts ? cnts[i] : cRowB * ch,
        n = Math.min(len, data.length - offs[i]);
      if (!(offs[i] < data.length) || !(n > 0)) continue;
      const base = p * rowB * h;
      if (!tmp) {
        // strips (tmp is there for tiles only)
        unpack(U, one, ifds, data, offs[i], n, code, out, base + cy * rowB, fo);
        continue;
      }
      tmp.fill(0);
      unpack(U, one, ifds, data, offs[i], n, code, tmp, 0, fo);
      const xb = (cx * cs * bps) / 8,
        nb = Math.min(cRowB, rowB - xb),
        rows = Math.min(ch, h - cy);
      for (let r = 0; r < rows; r++) out.set(tmp.subarray(r * cRowB, r * cRowB + nb), base + (cy + r) * rowB + xb);
    }
    return { px: out, le: true };
  }
  F.tiff = function (buf, o) {
    o = o || {};
    const U = G.UTIF;
    if (!U) throw new Error('The TIFF decoder is not loaded');
    const data = new Uint8Array(buf);
    if (!(data[0] === 0x49 && data[1] === 0x49 && data[2] === 42) && !(data[0] === 0x4d && data[1] === 0x4d && data[3] === 42))
      throw told(data[2] === 43 || data[3] === 43 ? 'BigTIFF files are not supported' : 'This is not a TIFF file');
    const ifds = U.decode(buf);
    // the image: the first full-resolution page (some writers put a reduced-size preview first)
    const page = ifds.find(d => d.t256 && d.t257 && !(tag(d, 254, 0) & 1)) || ifds.find(d => d.t256 && d.t257);
    if (!page) throw told('This TIFF holds no image');
    const w = page.t256[0],
      h = page.t257[0],
      bps = tag(page, 258, 1),
      spp = tag(page, 277, page.t258 ? page.t258.length : 1),
      planar = tag(page, 284, 1);
    const photo = tag(page, 262, spp >= 3 ? 2 : 1),
      cmpr = tag(page, 259, 1),
      sfmt = tag(page, 339, 1),
      // alpha is the first extra sample marked associated (1) or unassociated (2); 0 is data of no stated meaning
      extras = Array.from(page.t338 || []),
      ei = extras.findIndex(v => v === 1 || v === 2);
    // (a row is also held as floats, 4 bytes a sample, however few rows there are)
    if (!(w > 0 && h > 0 && spp > 0) || Math.ceil((w * spp * bps) / 8) * h > MAX_TIFF_BYTES || w * spp * 4 > MAX_TIFF_BYTES)
      throw told('This TIFF is too large (' + w + ' x ' + h + ')');
    if (sfmt === 3 || tag(page, 317, 1) === 3) throw told('Floating-point TIFFs are not supported');
    if (![1, 2, 4, 8, 16].includes(bps)) throw told(bps + '-bit TIFFs are not supported');
    if (![1, 2, 3, 4, 5, 8, 32773, 32946].includes(cmpr))
      throw told(
        "This TIFF's compression (" +
          ({ 6: 'old JPEG', 7: 'JPEG', 34712: 'JPEG 2000', 34925: 'LZMA', 50000: 'Zstandard', 50001: 'WebP' }[cmpr] || 'code ' + cmpr) +
          ') is not supported',
      );
    if (![0, 1, 2, 3, 5].includes(photo) || (photo === 2 && spp < 3) || (photo === 5 && spp < 4) || (photo === 3 && (bps > 8 || !page.t320)))
      throw told("This TIFF's colour model is not supported");
    const { px, le, rows } = chunks(U, data, page, ifds, w, h, spp, bps, planar);

    // f: the float frame's binning. When there is one, the 8-bit frame beside it is only for thumbnails and statistics
    // (as with a RAW), so it is binned further, to about 2048 px, by g
    const hdr = !!o.hdr && bps === 16,
      L = hdr ? lin16() : null,
      f = binning(w, h, o);
    const g = hdr ? f * Math.max(1, Math.ceil(Math.max(w, h) / f / 2048)) : f;
    const ow = Math.max(1, Math.floor(w / f)),
      oh = Math.max(1, Math.floor(h / f)),
      w8 = Math.max(1, Math.floor(w / g)),
      h8 = Math.max(1, Math.floor(h / g));
    // a bin takes only the columns and rows there are, for an image narrower or lower than the factor
    const fx = Math.min(f, w),
      fy = Math.min(f, h),
      gx = Math.min(g, w),
      gy = Math.min(g, h);
    const rgba = new Uint8ClampedArray(w8 * h8 * 4),
      lin = hdr ? new Uint16Array(ow * oh * 3) : null;
    const rowB = Math.ceil((w * (planar === 2 ? 1 : spp) * bps) / 8),
      plane = rowB * h,
      max = 2 ** bps - 1,
      S = new Float32Array(w * spp);
    const readRow = y => {
      const at = rows ? rows(y) : -1;
      for (let p = 0, ps = planar === 2 ? spp : 1; p < ps; p++) {
        const b = rows ? at : p * plane + y * rowB,
          ns = planar === 2 ? w : w * spp,
          st = planar === 2 ? spp : 1;
        if (bps === 8) for (let i = 0, j = p; i < ns; i++, j += st) S[j] = px[b + i] / 255;
        else if (bps === 16 && le) for (let i = 0, j = p; i < ns; i++, j += st) S[j] = (px[b + 2 * i] | (px[b + 2 * i + 1] << 8)) / 65535;
        else if (bps === 16) for (let i = 0, j = p; i < ns; i++, j += st) S[j] = ((px[b + 2 * i] << 8) | px[b + 2 * i + 1]) / 65535;
        else
          for (let i = 0, j = p; i < ns; i++, j += st) {
            const bit = i * bps;
            S[j] = ((px[b + (bit >> 3)] >> (8 - bps - (bit & 7))) & max) / max;
          }
      }
    };
    // a pixel's colour, sRGB-encoded in 0..1, alpha unassociated
    const map = page.t320,
      nmap = 1 << bps,
      ai = (photo === 2 ? 3 : photo === 5 ? 4 : 1) + ei,
      hasA = ei >= 0 && spp > ai,
      assoc = hasA && extras[ei] === 1;
    const C = new Float32Array(4),
      CL = new Float32Array(3);
    let X = page.t34675 && photo !== 5 ? F.icc(page.t34675) : null;
    if (X && X.gray !== photo <= 1) X = null; // a profile for the wrong kind of image is ignored
    const color = x => {
      const s = x * spp;
      let r, gr, b;
      if (photo <= 1) {
        r = gr = b = photo === 0 ? 1 - S[s] : S[s];
      } else if (photo === 2) {
        r = S[s];
        gr = S[s + 1];
        b = S[s + 2];
      } else if (photo === 3) {
        const k = Math.round(S[s] * max);
        r = map[k] / 65535;
        gr = map[nmap + k] / 65535;
        b = map[2 * nmap + k] / 65535;
      } else {
        const k = 1 - S[s + 3];
        r = (1 - S[s]) * k;
        gr = (1 - S[s + 1]) * k;
        b = (1 - S[s + 2]) * k;
      }
      const a = hasA ? S[s + ai] : 1;
      if (assoc && a > 0 && a < 1) {
        r = Math.min(1, r / a);
        gr = Math.min(1, gr / a);
        b = Math.min(1, b / a);
      }
      C[0] = r;
      C[1] = gr;
      C[2] = b;
      C[3] = a;
      if (X) X.apply(C, CL);
      else if (L) {
        // L is there for hdr only
        CL[0] = L[Math.round(r * 65535)];
        CL[1] = L[Math.round(gr * 65535)];
        CL[2] = L[Math.round(b * 65535)];
      }
    };
    // box averages, one source row at a time: sRGB-encoded for the 8-bit frame, linear light for the float one.
    // Colours are weighted by their alpha, so what is hidden under transparent pixels does not bleed into edges. A float
    // bin that is not fully opaque is averaged sRGB-encoded instead (AE, with the alpha sums AA): matted as the 8-bit path is
    const A8 = new Float64Array(w8 * 4),
      AL = hdr ? new Float64Array(ow * 3) : null,
      AE = hdr && hasA ? new Float64Array(ow * 3) : null,
      AA = AE ? new Float64Array(ow) : null,
      alpha = AE ? new Uint8Array(ow * oh) : null,
      n8 = 1 / (gx * gy),
      nL = 1 / (fx * fy);
    const yEnd = Math.max(oh * fy, h8 * gy),
      xL = ow * fx,
      x8 = w8 * gx;
    for (let y = 0; y < yEnd; y++) {
      readRow(y);
      const in8 = y < h8 * gy,
        inL = AL !== null && lin !== null && y < oh * fy; // both are there for hdr only
      for (let x = 0, xe = Math.max(inL ? xL : 0, in8 ? x8 : 0); x < xe; x++) {
        color(x);
        if (in8 && x < x8) {
          const q = Math.floor(x / gx) * 4;
          const a = C[3];
          A8[q] += C[0] * a;
          A8[q + 1] += C[1] * a;
          A8[q + 2] += C[2] * a;
          A8[q + 3] += a;
        }
        if (inL && x < xL) {
          const q = Math.floor(x / fx) * 3;
          AL[q] += CL[0];
          AL[q + 1] += CL[1];
          AL[q + 2] += CL[2];
          if (AE && AA) {
            const a = C[3];
            // C is clipped at 1 by a colour profile; the float frame keeps what is above it
            for (let c = 0; c < 3; c++) AE[q + c] += (X && CL[c] > 1 ? 1.055 * Math.pow(CL[c], 1 / 2.4) - 0.055 : C[c]) * a;
            AA[q / 3] += a;
          }
        }
      }
      if (in8 && (y + 1) % gy === 0) {
        const d = (y + 1) / gy - 1;
        for (let i = 0, o = d * w8 * 4; i < w8 * 4; i += 4) {
          const sum = A8[i + 3],
            k = sum === gx * gy ? n8 : sum ? 1 / sum : 0;
          for (let c = 0; c < 3; c++) rgba[o + i + c] = Math.round(A8[i + c] * k * 255);
          rgba[o + i + 3] = Math.round(sum * n8 * 255);
        }
        A8.fill(0);
      }
      if (inL && (y + 1) % fy === 0) {
        const d = ((y + 1) / fy - 1) * ow * 3;
        for (let i = 0; i < ow * 3; i++) lin[d + i] = half(AL[i] * nL);
        if (AE && AA && alpha) {
          for (let x = 0; x < ow; x++) {
            alpha[d / 3 + x] = Math.round(AA[x] * nL * 255);
            if (AA[x] !== fx * fy) for (let c = 0; c < 3; c++) lin[d + x * 3 + c] = half(srgbDecode(AE[x * 3 + c] * nL));
          }
          AE.fill(0);
          AA.fill(0);
        }
        AL.fill(0);
      }
    }
    const ori = tag(page, 274, 1),
      transparent = hasA && (alpha ? alpha.some(v => v < 255) : rgba.some((v, i) => i % 4 === 3 && v < 255));
    return {
      w: ow,
      h: oh,
      rgba,
      w8,
      h8,
      lin,
      transparent,
      alpha: transparent ? alpha : null,
      profile: X ? X.name || 'embedded' : null,
      orient: ori >= 1 && ori <= 8 ? ori : 1,
      size: [w, h],
      bits: bps,
      binned: f,
    };
  };

  // ---- HEIF / HEIC -----------------------------------------------------------------------------------------------
  // the image's ICC profile or nclx description, read through libheif's C API; null when absent, sRGB, or unreadable
  function heifProfile(lh, handle) {
    // the handle is an embind object; the C functions take the pointer inside it
    const h = typeof handle === 'number' ? handle : handle && handle.$$ && handle.$$.ptr;
    if (typeof h !== 'number' || !h || !lh._malloc) return null;
    const cc = s => ((s.charCodeAt(0) << 24) | (s.charCodeAt(1) << 16) | (s.charCodeAt(2) << 8) | s.charCodeAt(3)) >>> 0,
      ptrs = [];
    const alloc = n => {
      const p = lh._malloc(n);
      ptrs.push(p);
      return p;
    };
    try {
      const type = lh._heif_image_handle_get_color_profile_type(h) >>> 0;
      if (type === cc('prof') || type === cc('rICC')) {
        const n = lh._heif_image_handle_get_raw_color_profile_size(h) >>> 0;
        if (!n || n > 4e6) return null;
        const err = alloc(16),
          p = alloc(n);
        lh._heif_image_handle_get_raw_color_profile(err, h, p);
        if (lh.HEAP32[err >> 2] !== 0) return null;
        return F.icc(lh.HEAPU8.slice(p, p + n));
      }
      if (type === cc('nclx')) {
        const err = alloc(16),
          pp = alloc(4);
        lh.HEAP32[pp >> 2] = 0;
        lh._heif_image_handle_get_nclx_color_profile(err, h, pp);
        const q = lh.HEAP32[pp >> 2];
        if (lh.HEAP32[err >> 2] !== 0 || !q) return null;
        // struct heif_color_profile_nclx: version (u8), primaries, transfer, matrix (enums), full range (u8), then red x y, green, blue, white (floats)
        const H32 = lh.HEAP32,
          HF = new Float32Array(lh.HEAPU8.buffer),
          transfer = H32[(q + 8) >> 2],
          prim = [],
          primCode = H32[(q + 4) >> 2];
        for (let i = 0; i < 8; i++) prim.push(HF[(q + 20 + 4 * i) >> 2]);
        if (lh._heif_nclx_color_profile_free) lh._heif_nclx_color_profile_free(q);
        if ((primCode === 1 || primCode === 2) && [1, 2, 6, 13, 14, 15].includes(transfer)) return null; // sRGB primaries, an sRGB-like curve: nothing to do
        return F.nclx(prim, transfer, primCode);
      }
    } catch (e) {
      console.warn('HEIF colour profile not read', e);
    } finally {
      for (const p of ptrs)
        try {
          lh._free(p);
        } catch (e) {}
    }
    return null;
  }
  F.heif = async function (buf, o) {
    o = o || {};
    const lh = await F.load('heif', o.base || '');
    const d = new lh.HeifDecoder();
    let imgs = [];
    try {
      imgs = d.decode(new Uint8Array(buf));
      if (!imgs.length) throw told('This HEIF file holds no image libheif can read');
      const im = imgs.find(i => i.is_primary()) || imgs[0],
        w = im.get_width(),
        h = im.get_height();
      if (!(w > 0 && h > 0) || w * h * 4 > MAX_HEIF_BYTES) throw told('This HEIF image is too large (' + w + ' x ' + h + ')');
      let rgba = new Uint8ClampedArray(w * h * 4);
      await /** @type {Promise<void>} */ (
        new Promise((res, rej) =>
          im.display({ data: rgba, width: w, height: h }, r =>
            r ? res() : rej(new Error('This HEIF image could not be decoded (its codec may not be HEVC)')),
          ),
        )
      );
      // binned to the size asked for (o.long: a thumbnail or the working size) here in the worker, so that a thumbnail
      // does not carry the whole frame over to the page and into a bitmap. libheif writes the alpha as stored, and the
      // colours of a file that says they are premultiplied are divided by it
      const f = binning(w, h, o),
        ptr = im.handle && im.handle.$$ && im.handle.$$.ptr,
        premultiplied = !!(ptr && lh._heif_image_handle_is_premultiplied_alpha && lh._heif_image_handle_is_premultiplied_alpha(ptr));
      const { rgba: px, w: ow, h: oh, transparent } = F.binRGBA(rgba, w, h, f, premultiplied);
      rgba = px;
      // libheif hands back the stored RGB; its colour profile is applied here
      const X = heifProfile(lh, im.handle);
      if (X) {
        const C = new Float32Array(4),
          CL = new Float32Array(3);
        for (let i = 0; i < rgba.length; i += 4) {
          C[0] = rgba[i] / 255;
          C[1] = rgba[i + 1] / 255;
          C[2] = rgba[i + 2] / 255;
          X.apply(C, CL);
          rgba[i] = Math.round(C[0] * 255);
          rgba[i + 1] = Math.round(C[1] * 255);
          rgba[i + 2] = Math.round(C[2] * 255);
        }
      }
      const profile = X ? X.name || 'embedded' : null;
      return { w: ow, h: oh, rgba, w8: ow, h8: oh, lin: null, transparent, orient: 1, size: [w, h], bits: 8, binned: f, profile };
    } finally {
      for (const i of imgs) {
        try {
          i.free();
        } catch (e) {}
      }
      try {
        if (d.decoder) {
          lh.heif_context_free(d.decoder);
          d.decoder = null;
        }
      } catch (e) {}
    }
  };

  return F;
})(globalThis);
