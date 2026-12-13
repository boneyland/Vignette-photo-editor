// TIFF and HEIF/HEIC decoding for Vignette. A classic script: js/formats-worker.js runs it off the page, and the page
// runs it itself when workers are unavailable. The decoders it drives are vendored and loaded on first use:
// lib/utif (UTIF.js with pako) for TIFF, lib/libheif (libheif compiled to WebAssembly) for HEIF/HEIC.
//
// tiff(buffer, o) and heif(buffer, o) resolve { w, h, rgba, lin, orient, size, bits, binned }:
//   rgba    Uint8ClampedArray, w x h, unpremultiplied (what an ImageData takes)
//   lin     for a 16-bit TIFF when o.hdr: Uint16Array of half floats, 3 per pixel, w x h, scene-linear (sRGB primaries),
//           so the editor keeps the precision that 8 bits would throw away; otherwise null
//   orient  TIFF orientation code still to apply (1 = none). libheif applies HEIF's own rotation and mirroring itself
//   size    the stored image's own width and height, before any binning
//   binned  the integer factor the image was box-averaged by: files more than twice o.long, or larger than o.maxTex,
//           are binned, which is quicker and cleaner than decoding at full size and shrinking later
(function (G) {
  'use strict';
  const F = {};

  // ---- loading ---------------------------------------------------------------------------------------------------
  const loaded = {};
  function script(url) {
    if (typeof importScripts === 'function') { importScripts(url); return Promise.resolve(); }
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = url; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + url)); document.head.appendChild(s); });
  }
  F.load = function (kind, base) {
    if (loaded[kind]) return loaded[kind];
    const p = kind === 'tiff'
      ? (G.UTIF ? Promise.resolve() : script(base + 'lib/utif/pako_inflate.min.js').then(() => script(base + 'lib/utif/UTIF.js')))
      : (async () => {
        if (!G.libheif) await script(base + 'lib/libheif/libheif.js');
        const r = await fetch(base + 'lib/libheif/libheif.wasm'); if (!r.ok) throw new Error('Could not load libheif.wasm (HTTP ' + r.status + ')');
        const wasmBinary = await r.arrayBuffer();
        // libheif.js instantiates its WebAssembly synchronously once it has the bytes, then calls onRuntimeInitialized
        return new Promise((res, rej) => { try { G.libheif({ wasmBinary, onRuntimeInitialized() { res(this); }, onAbort: e => rej(new Error('libheif: ' + e)), print() {}, printErr() {} }); } catch (e) { rej(e); } });
      })();
    loaded[kind] = p.catch(e => { loaded[kind] = null; throw e; });
    return loaded[kind];
  };

  // ---- shared ----------------------------------------------------------------------------------------------------
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  function half(v) {   // float to IEEE half, round to nearest
    f32[0] = v; const x = u32[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 112; let m = x & 0x7fffff;
    if (e >= 31) return s | 0x7c00;
    if (e <= 0) { if (e < -10) return s; m = (m | 0x800000) >> (1 - e); return s | ((m + 0x1000) >> 13); }
    return s | ((e << 10) + ((m + 0x1000) >> 13));
  }
  let LIN16 = null;   // sRGB-encoded 16-bit value to linear light
  function lin16() {
    if (LIN16) return LIN16; LIN16 = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) { const v = i / 65535; LIN16[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return LIN16;
  }
  function binning(w, h, o) {
    const big = Math.max(w, h), lim = o.maxTex || 16384; let f = 1;
    if (o.long && big >= o.long * 2) f = Math.floor(big / o.long);
    while (Math.floor(big / f) > lim) f++;
    return f;
  }

  // ---- TIFF ------------------------------------------------------------------------------------------------------
  // UTIF parses the tags and supplies the codecs (none, LZW, Deflate, PackBits, CCITT); the strips or tiles are walked
  // here so that tiles with a predictor and planar (one plane per channel) files come out right too
  const tag = (d, t, def) => d['t' + t] ? d['t' + t][0] : def;
  // returns { px, le }: the samples, plane after plane when planar, rows packed; le: 16-bit samples are little-endian
  function chunks(U, data, page, ifds, w, h, spp, bps, planar) {
    const cmpr = tag(page, 259, 1), fo = tag(page, 266, 1), cs = planar === 2 ? 1 : spp, planes = planar === 2 ? spp : 1;
    const tiled = !!page.t322, cw = tiled ? page.t322[0] : w, ch = tiled ? page.t323[0] : Math.min(h, tag(page, 278, h) || h);
    const offs = page.t273 || page.t324, cnts = page.t279 || page.t325; if (!offs) throw new Error('This TIFF has no image data');
    const rowB = Math.ceil(w * cs * bps / 8), cRowB = Math.ceil(cw * cs * bps / 8), across = Math.ceil(w / cw), down = Math.ceil(h / ch), per = across * down;
    const isLE = data[0] === 0x49, total = rowB * h * planes;
    // uncompressed strips stored one after another are read where they lie, with no copy
    if (cmpr === 1 && !tiled && tag(page, 317, 1) === 1 && offs[0] + total <= data.length && offs.every((v, i) => v === offs[0] + i * rowB * ch)) return { px: data.subarray(offs[0], offs[0] + total), le: isLE };
    // strips decode straight into place (they span the full width, in order); tiles go through a scratch tile
    const out = new Uint8Array(total), tmp = tiled ? new Uint8Array(cRowB * ch) : null;
    // what UTIF's codec needs to know about one strip or tile; it also undoes the predictor and puts 16-bit samples
    // in little-endian order
    const one = { t258: [bps], t277: [cs], t278: [ch], t262: page.t262, t317: page.t317, isLE, width: cw, height: ch };
    const code = cmpr === 32946 ? 8 : cmpr;   // the old Deflate code is the same stream
    for (let i = 0; i < offs.length && i < per * planes; i++) {
      const p = Math.floor(i / per), k = i % per, cx = (k % across) * cw, cy = Math.floor(k / across) * ch;
      const len = cnts ? cnts[i] : cRowB * ch, n = Math.min(len, data.length - offs[i]);
      if (!(offs[i] < data.length) || !(n > 0)) continue;
      const base = p * rowB * h;
      if (!tiled) { U.decode._decompress(one, ifds, data, offs[i], n, code, out, base + cy * rowB, fo); continue; }
      tmp.fill(0); U.decode._decompress(one, ifds, data, offs[i], n, code, tmp, 0, fo);
      const xb = cx * cs * bps / 8, nb = Math.min(cRowB, rowB - xb), rows = Math.min(ch, h - cy);
      for (let r = 0; r < rows; r++) out.set(tmp.subarray(r * cRowB, r * cRowB + nb), base + (cy + r) * rowB + xb);
    }
    return { px: out, le: true };
  }
  F.tiff = function (buf, o) {
    o = o || {}; const U = G.UTIF; if (!U) throw new Error('The TIFF decoder is not loaded');
    const data = new Uint8Array(buf);
    if (!(data[0] === 0x49 && data[1] === 0x49 && data[2] === 42) && !(data[0] === 0x4D && data[1] === 0x4D && data[3] === 42)) throw new Error(data[2] === 43 || data[3] === 43 ? 'BigTIFF files are not supported' : 'This is not a TIFF file');
    const ifds = U.decode(buf);
    // the image: the first full-resolution page (some writers put a reduced-size preview first)
    const page = ifds.find(d => d.t256 && d.t257 && !(tag(d, 254, 0) & 1)) || ifds.find(d => d.t256 && d.t257);
    if (!page) throw new Error('This TIFF holds no image');
    const w = page.t256[0], h = page.t257[0], bps = tag(page, 258, 1), spp = tag(page, 277, page.t258 ? page.t258.length : 1), planar = tag(page, 284, 1);
    const photo = tag(page, 262, spp >= 3 ? 2 : 1), cmpr = tag(page, 259, 1), sfmt = tag(page, 339, 1), extra = page.t338 ? page.t338[0] : -1;
    if (!(w > 0 && h > 0) || w * h > 4e8) throw new Error('This TIFF is too large (' + w + ' x ' + h + ')');
    if (sfmt === 3 || tag(page, 317, 1) === 3) throw new Error('Floating-point TIFFs are not supported');
    if (![1, 2, 4, 8, 16].includes(bps)) throw new Error(bps + '-bit TIFFs are not supported');
    if (![1, 2, 3, 4, 5, 8, 32773, 32946].includes(cmpr)) throw new Error('This TIFF\'s compression (' + ({ 6: 'old JPEG', 7: 'JPEG', 34712: 'JPEG 2000', 34925: 'LZMA', 50000: 'Zstandard', 50001: 'WebP' }[cmpr] || 'code ' + cmpr) + ') is not supported');
    if (![0, 1, 2, 3, 5].includes(photo) || photo === 2 && spp < 3 || photo === 5 && spp < 4 || photo === 3 && (bps > 8 || !page.t320)) throw new Error('This TIFF\'s colour model is not supported');
    const { px, le } = chunks(U, data, page, ifds, w, h, spp, bps, planar);

    // f: the float frame's binning. When there is one, the 8-bit frame beside it is only for thumbnails and statistics
    // (as with a RAW), so it is binned further, to about 2048 px, by g
    const hdr = !!o.hdr && bps === 16, L = hdr ? lin16() : null, f = binning(w, h, o);
    const g = hdr ? f * Math.max(1, Math.ceil(Math.max(w, h) / f / 2048)) : f;
    const ow = Math.max(1, Math.floor(w / f)), oh = Math.max(1, Math.floor(h / f)), w8 = Math.max(1, Math.floor(w / g)), h8 = Math.max(1, Math.floor(h / g));
    const rgba = new Uint8ClampedArray(w8 * h8 * 4), lin = hdr ? new Uint16Array(ow * oh * 3) : null;
    const rowB = Math.ceil(w * (planar === 2 ? 1 : spp) * bps / 8), plane = rowB * h, max = 2 ** bps - 1, S = new Float32Array(w * spp);
    const readRow = y => {
      for (let p = 0, ps = planar === 2 ? spp : 1; p < ps; p++) {
        const b = p * plane + y * rowB, ns = planar === 2 ? w : w * spp, st = planar === 2 ? spp : 1;
        if (bps === 8) for (let i = 0, j = p; i < ns; i++, j += st) S[j] = px[b + i] / 255;
        else if (bps === 16 && le) for (let i = 0, j = p; i < ns; i++, j += st) S[j] = (px[b + 2 * i] | px[b + 2 * i + 1] << 8) / 65535;
        else if (bps === 16) for (let i = 0, j = p; i < ns; i++, j += st) S[j] = (px[b + 2 * i] << 8 | px[b + 2 * i + 1]) / 65535;
        else for (let i = 0, j = p; i < ns; i++, j += st) { const bit = i * bps; S[j] = ((px[b + (bit >> 3)] >> (8 - bps - (bit & 7))) & max) / max; }
      }
    };
    // a pixel's colour, sRGB-encoded in 0..1, alpha unassociated
    const map = page.t320, nmap = 1 << bps, ai = photo === 2 ? 3 : photo === 5 ? 4 : 1, hasA = extra >= 0 && spp > ai, assoc = extra === 1;
    const C = new Float32Array(4);
    const color = x => {
      const s = x * spp; let r, gr, b;
      if (photo <= 1) { r = gr = b = photo === 0 ? 1 - S[s] : S[s]; }
      else if (photo === 2) { r = S[s]; gr = S[s + 1]; b = S[s + 2]; }
      else if (photo === 3) { const k = Math.round(S[s] * max); r = map[k] / 65535; gr = map[nmap + k] / 65535; b = map[2 * nmap + k] / 65535; }
      else { const k = 1 - S[s + 3]; r = (1 - S[s]) * k; gr = (1 - S[s + 1]) * k; b = (1 - S[s + 2]) * k; }
      const a = hasA ? S[s + ai] : 1;
      if (assoc && a > 0 && a < 1) { r = Math.min(1, r / a); gr = Math.min(1, gr / a); b = Math.min(1, b / a); }
      C[0] = r; C[1] = gr; C[2] = b; C[3] = a;
    };
    // box averages, one source row at a time: sRGB-encoded for the 8-bit frame, linear light for the float one
    const A8 = new Float64Array(w8 * 4), AL = hdr ? new Float64Array(ow * 3) : null, n8 = 1 / (g * g), nL = 1 / (f * f);
    const yEnd = Math.max(oh * f, h8 * g), xL = ow * f, x8 = w8 * g;
    for (let y = 0; y < yEnd; y++) {
      readRow(y); const in8 = y < h8 * g, inL = hdr && y < oh * f;
      for (let x = 0, xe = Math.max(inL ? xL : 0, in8 ? x8 : 0); x < xe; x++) {
        color(x);
        if (in8 && x < x8) { const q = Math.floor(x / g) * 4; A8[q] += C[0]; A8[q + 1] += C[1]; A8[q + 2] += C[2]; A8[q + 3] += C[3]; }
        if (inL && x < xL) { const q = Math.floor(x / f) * 3; AL[q] += L[Math.round(C[0] * 65535)]; AL[q + 1] += L[Math.round(C[1] * 65535)]; AL[q + 2] += L[Math.round(C[2] * 65535)]; }
      }
      if (in8 && (y + 1) % g === 0) { const d = (y + 1) / g - 1; for (let i = 0; i < w8 * 4; i++) rgba[d * w8 * 4 + i] = Math.round(A8[i] * n8 * 255); A8.fill(0); }
      if (inL && (y + 1) % f === 0) { const d = ((y + 1) / f - 1) * ow * 3; for (let i = 0; i < ow * 3; i++) lin[d + i] = half(AL[i] * nL); AL.fill(0); }
    }
    const ori = tag(page, 274, 1);
    return { w: ow, h: oh, rgba, w8, h8, lin, orient: ori >= 1 && ori <= 8 ? ori : 1, size: [w, h], bits: bps, binned: f };
  };

  // ---- HEIF / HEIC -----------------------------------------------------------------------------------------------
  F.heif = async function (buf, o) {
    o = o || {}; const lh = await F.load('heif', o.base || ''); const d = new lh.HeifDecoder();
    let imgs = [];
    try {
      imgs = d.decode(new Uint8Array(buf)); if (!imgs.length) throw new Error('This HEIF file holds no image libheif can read');
      const im = imgs.find(i => i.is_primary()) || imgs[0], w = im.get_width(), h = im.get_height();
      if (!(w > 0 && h > 0) || w * h > 4e8) throw new Error('This HEIF image is too large (' + w + ' x ' + h + ')');
      const rgba = new Uint8ClampedArray(w * h * 4);
      await new Promise((res, rej) => im.display({ data: rgba, width: w, height: h }, r => r ? res() : rej(new Error('This HEIF image could not be decoded (its codec may not be HEVC)'))));
      return { w, h, rgba, w8: w, h8: h, lin: null, orient: 1, size: [w, h], bits: 8, binned: 1 };
    } finally {
      for (const i of imgs) { try { i.free(); } catch (e) {} }
      try { if (d.decoder) { lh.heif_context_free(d.decoder); d.decoder = null; } } catch (e) {}
    }
  };

  G.VignetteFormats = F;
})(typeof self !== 'undefined' ? self : this);
