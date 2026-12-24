// Multi-shot stacking for Vignette: several frames of the same scene, lined up on one of them and merged pixel by pixel.
// Random noise is independent from frame to frame, so averaging N frames divides it by about √N (4 frames: half).
// A module: js/stack-worker.js runs it off the page, and the page imports it itself when workers are unavailable.
//
//   const job = new VignetteStack.Job();
//   job.add(rgba, w, h, name)            every frame the same size (RGBA or RGB bytes, sRGB-encoded)
//   const r = job.run({ method, ref }, progress)
//   r.px                                 Uint16Array, w x h x 3, the merged picture (0..65535, sRGB-encoded)
//   r.report                             per frame: how it was lined up, how well, whether it was used; the noise before and after
//   await VignetteStack.tiff16(r.px, r.w, r.h)   a 16-bit RGB or RGBA TIFF (Deflate with a predictor where CompressionStream exists)
//
// Lining up: each frame is matched to the reference by an affine transform (shift, rotation, scale, shear: enough for a
// handheld burst), found coarse to fine on a luminance pyramid no bigger than 1024 px: a search for the best shift at the
// coarsest level, then Gauss-Newton (Lucas-Kanade) with Huber weights, so a moving subject does not pull the fit.
// The reference is the sharpest frame unless one is named.
//
// Merging, by method:
//   robust (default)  each frame's pixel is weighed by how well it agrees with the reference there, judged on 3x3 mean
//                     luminance against that frame's own measured noise at that brightness: agreeing pixels are averaged,
//                     pixels where something moved (a person, a branch) or the alignment failed fall back to the reference,
//                     so there are no ghosts. Noise falls by √N wherever the scene held still.
//   median            the per-pixel median of all frames: removes anything that appears in fewer than half of them
//                     (passers-by), at about 80 % of the averaging's noise reduction. Best with 5 or more frames.
//   mean              a plain average of every frame: the most noise reduction, for a tripod and a still scene.
import { SRGB_ICC } from './srgb-icc.js';
import { stored } from './zlib-stored.js';

export const VignetteStack = (function () {
  'use strict';
  const K = {};
  const ALIGN_LONG = 1024; // the long side of the luminance the alignment works on
  const MIN_NCC = 0.5,
    MIN_COVER = 0.6; // a frame that matches worse than this, or overlaps less, is left out

  // ---- small helpers ---------------------------------------------------------------------------------------------
  function solve(A, b, n) {
    // Gaussian elimination with partial pivoting; A is n x n, row-major
    const M = Float64Array.from(A),
      x = Float64Array.from(b);
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r * n + c]) > Math.abs(M[p * n + c])) p = r;
      if (!(Math.abs(M[p * n + c]) > 1e-12)) return null;
      if (p !== c) {
        for (let k = 0; k < n; k++) {
          const t = M[c * n + k];
          M[c * n + k] = M[p * n + k];
          M[p * n + k] = t;
        }
        const t = x[c];
        x[c] = x[p];
        x[p] = t;
      }
      for (let r = c + 1; r < n; r++) {
        const f = M[r * n + c] / M[c * n + c];
        if (!f) continue;
        for (let k = c; k < n; k++) M[r * n + k] -= f * M[c * n + k];
        x[r] -= f * x[c];
      }
    }
    for (let c = n - 1; c >= 0; c--) {
      let s = x[c];
      for (let k = c + 1; k < n; k++) s -= M[c * n + k] * x[k];
      x[c] = s / M[c * n + c];
    }
    return x;
  }
  function median(a, n) {
    if (!n) return 0;
    const s = a.slice(0, n).sort();
    return n & 1 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2;
  }
  function bil(I, w, u, v) {
    // bilinear sample; 0 <= u < w-1, 0 <= v < h-1
    const x0 = u | 0,
      y0 = v | 0,
      fx = u - x0,
      fy = v - y0,
      i = y0 * w + x0;
    const a = I[i] + (I[i + 1] - I[i]) * fx,
      b = I[i + w] + (I[i + w + 1] - I[i + w]) * fx;
    return a + (b - a) * fy;
  }

  // ---- the alignment pyramid ---------------------------------------------------------------------------------------
  function binRGB(rgb, w, h, f) {
    // f x f box average: three float planes
    const sw = Math.floor(w / f),
      sh = Math.floor(h / f),
      n = sw * sh,
      R = new Float32Array(n),
      Gp = new Float32Array(n),
      B = new Float32Array(n),
      inv = 1 / (f * f);
    for (let y = 0; y < sh; y++)
      for (let yy = 0; yy < f; yy++) {
        let o = (y * f + yy) * w * 3,
          i = y * sw;
        for (let x = 0; x < sw; x++, i++) {
          let r = 0,
            g = 0,
            b = 0;
          for (let xx = 0; xx < f; xx++, o += 3) {
            r += rgb[o];
            g += rgb[o + 1];
            b += rgb[o + 2];
          }
          R[i] += r;
          Gp[i] += g;
          B[i] += b;
        }
      }
    for (let i = 0; i < n; i++) {
      R[i] *= inv;
      Gp[i] *= inv;
      B[i] *= inv;
    }
    return { R, G: Gp, B, w: sw, h: sh };
  }
  const lumaOf = p => {
    const n = p.w * p.h,
      L = new Float32Array(n);
    for (let i = 0; i < n; i++) L[i] = 0.299 * p.R[i] + 0.587 * p.G[i] + 0.114 * p.B[i];
    return L;
  };
  function halve(t) {
    const w = t.w,
      sw = w >> 1,
      sh = t.h >> 1,
      L = t.L,
      o = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++)
      for (let x = 0; x < sw; x++) {
        const i = 2 * y * w + 2 * x;
        o[y * sw + x] = (L[i] + L[i + 1] + L[i + w] + L[i + w + 1]) * 0.25;
      }
    return { L: o, w: sw, h: sh };
  }
  function pyramid(L, w, h, grads) {
    const lv = [{ L, w, h }];
    while (Math.max(lv[lv.length - 1].w, lv[lv.length - 1].h) >= 160) lv.push(halve(lv[lv.length - 1]));
    if (grads)
      for (const t of lv) {
        const { L: I, w: W, h: H } = t,
          gx = new Float32Array(W * H),
          gy = new Float32Array(W * H);
        for (let y = 1; y < H - 1; y++)
          for (let x = 1, i = y * W + 1; x < W - 1; x++, i++) {
            gx[i] = (I[i + 1] - I[i - 1]) * 0.5;
            gy[i] = (I[i + W] - I[i - W]) * 0.5;
          }
        t.gx = gx;
        t.gy = gy;
      }
    return lv;
  }
  function stats(L) {
    let s = 0,
      q = 0;
    const n = L.length;
    for (let i = 0; i < n; i++) {
      s += L[i];
      q += L[i] * L[i];
    }
    const m = s / n;
    return { m, sd: Math.sqrt(Math.max(1e-6, q / n - m * m)) };
  }
  function sharpness(t) {
    // gradient energy over variance, at half the alignment size (where noise counts less)
    const { L, w, h } = t;
    let e = 0,
      n = 0;
    for (let y = 1; y < h - 1; y++)
      for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
        const a = L[i + 1] - L[i - 1],
          b = L[i + w] - L[i - w];
        e += a * a + b * b;
        n++;
      }
    const s = stats(L);
    return e / Math.max(1, n) / (s.sd * s.sd);
  }
  // the integer shift of F against R with the best normalised cross-correlation over their overlap
  function coarseShift(R, F, w, h) {
    const rad = Math.round(Math.max(w, h) * 0.2);
    let best = -2,
      bx = 0,
      by = 0;
    for (let dy = -rad; dy <= rad; dy++)
      for (let dx = -rad; dx <= rad; dx++) {
        const x0 = Math.max(0, -dx),
          x1 = Math.min(w, w - dx),
          y0 = Math.max(0, -dy),
          y1 = Math.min(h, h - dy),
          n = (x1 - x0) * (y1 - y0);
        if (n < w * h * 0.4) continue;
        let sr = 0,
          sf = 0,
          srr = 0,
          sff = 0,
          srf = 0;
        for (let y = y0; y < y1; y++) {
          let ir = y * w + x0,
            jf = (y + dy) * w + x0 + dx;
          for (let x = x0; x < x1; x++, ir++, jf++) {
            const a = R[ir],
              b = F[jf];
            sr += a;
            sf += b;
            srr += a * a;
            sff += b * b;
            srf += a * b;
          }
        }
        const c = (srf - (sr * sf) / n) / Math.sqrt(Math.max(1e-9, (srr - (sr * sr) / n) * (sff - (sf * sf) / n)));
        if (c > best) {
          best = c;
          bx = dx;
          by = dy;
        }
      }
    return { dx: bx, dy: by, ncc: best };
  }
  // Gauss-Newton on the affine p = [a, b, c, d, tx, ty]: frame(X, Y) = ((1+a)X + bY + tx, cX + (1+d)Y + ty), in coordinates
  // centred on the picture, so a level up only doubles the shift. Huber weights keep moving things from pulling the fit.
  function lk(ref, frm, p, iters) {
    const w = ref.w,
      h = ref.h,
      cx = (w - 1) / 2,
      cy = (h - 1) / 2,
      R = ref.L,
      F = frm.L,
      GX = frm.gx,
      GY = frm.gy;
    const step = w * h > 300000 ? 2 : 1,
      H = new Float64Array(36),
      g = new Float64Array(6),
      J = new Float64Array(6);
    const res = new Float32Array(Math.ceil(w / step) * Math.ceil(h / step));
    let sig = 1e9;
    for (let it = 0; it < iters; it++) {
      H.fill(0);
      g.fill(0);
      let nr = 0;
      const k = 1.345 * sig;
      for (let y = 2; y < h - 2; y += step) {
        const Y = y - cy;
        for (let x = 2; x < w - 2; x += step) {
          const X = x - cx,
            u = (1 + p[0]) * X + p[1] * Y + p[4] + cx,
            v = p[2] * X + (1 + p[3]) * Y + p[5] + cy;
          if (u < 1 || v < 1 || u >= w - 2 || v >= h - 2) continue;
          const r = bil(F, w, u, v) - R[y * w + x],
            ex = bil(GX, w, u, v),
            ey = bil(GY, w, u, v),
            a = Math.abs(r),
            wt = a <= k ? 1 : k / a;
          res[nr++] = a;
          J[0] = ex * X;
          J[1] = ex * Y;
          J[2] = ey * X;
          J[3] = ey * Y;
          J[4] = ex;
          J[5] = ey;
          for (let i = 0; i < 6; i++) {
            const ji = wt * J[i];
            g[i] += ji * r;
            for (let j = i; j < 6; j++) H[i * 6 + j] += ji * J[j];
          }
        }
      }
      if (nr < Math.min(200, ((w - 4) * (h - 4)) / (2 * step * step))) return false; // too little overlap (fewer on a tiny picture)
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < i; j++) H[i * 6 + j] = H[j * 6 + i];
        H[i * 6 + i] = H[i * 6 + i] * 1.000001 + 1e-6;
      }
      const d = solve(H, g, 6);
      if (!d) return false;
      for (let i = 0; i < 6; i++) p[i] -= d[i];
      sig = Math.max(0.5, 1.4826 * median(res, nr));
      if (Math.abs(p[0]) > 0.3 || Math.abs(p[1]) > 0.3 || Math.abs(p[2]) > 0.3 || Math.abs(p[3]) > 0.3) return false; // ran away
      if (Math.abs(d[4]) < 0.003 && Math.abs(d[5]) < 0.003 && Math.max(Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2]), Math.abs(d[3])) < 2e-6) break;
    }
    return true;
  }
  function align(refLv, lv) {
    const top = refLv.length - 1,
      c = coarseShift(refLv[top].L, lv[top].L, refLv[top].w, refLv[top].h),
      p = [0, 0, 0, 0, c.dx, c.dy];
    for (let l = top; l >= 0; l--) {
      if (l < top) {
        p[4] *= 2;
        p[5] *= 2;
      }
      if (!lk(refLv[l], lv[l], p, l === 0 ? 10 : 20)) return null;
    }
    return p;
  }
  // how well the aligned frame matches (NCC over the overlap), how much of the reference it covers, and its gain per channel
  function quality(ref, fr, p) {
    const w = ref.small.w,
      h = ref.small.h,
      cx = (w - 1) / 2,
      cy = (h - 1) / 2,
      R = ref.L,
      F = fr.Ln;
    let n = 0,
      sr = 0,
      sf = 0,
      srr = 0,
      sff = 0,
      srf = 0;
    const cr = [0, 0, 0],
      cf = [0, 0, 0],
      PR = [ref.small.R, ref.small.G, ref.small.B],
      PF = [fr.small.R, fr.small.G, fr.small.B];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const X = x - cx,
          Y = y - cy,
          u = (1 + p[0]) * X + p[1] * Y + p[4] + cx,
          v = p[2] * X + (1 + p[3]) * Y + p[5] + cy;
        if (u < 0 || v < 0 || u >= w - 1 || v >= h - 1) continue;
        const a = R[y * w + x],
          b = bil(F, w, u, v);
        n++;
        sr += a;
        sf += b;
        srr += a * a;
        sff += b * b;
        srf += a * b;
        for (let c = 0; c < 3; c++) {
          cr[c] += PR[c][y * w + x];
          cf[c] += bil(PF[c], w, u, v);
        }
      }
    const ncc = n ? (srf - (sr * sf) / n) / Math.sqrt(Math.max(1e-9, (srr - (sr * sr) / n) * (sff - (sf * sf) / n))) : 0;
    return { ncc, cover: n / (w * h), gain: cr.map((s, c) => Math.min(2, Math.max(0.5, (s + 1) / (cf[c] + 1)))) };
  }

  // ---- the job -----------------------------------------------------------------------------------------------------
  function Job(o) {
    this.frames = [];
    this.w = 0;
    this.h = 0;
    this.long = (o && o.alignLong) || ALIGN_LONG;
  }
  Job.prototype.add = function (px, w, h, name) {
    if (this.frames.length && (w !== this.w || h !== this.h))
      throw new Error('every frame must be ' + this.w + ' x ' + this.h + ' (' + (name || 'a frame') + ' is ' + w + ' x ' + h + ')');
    if (!this.frames.length) {
      this.w = w;
      this.h = h;
    }
    const n = w * h,
      ch = px.length === n * 4 ? 4 : px.length === n * 3 ? 3 : 0;
    if (!ch) throw new Error('frame data does not match its size');
    let rgb;
    if (ch === 3) rgb = px instanceof Uint8Array ? px : new Uint8Array(px.buffer, px.byteOffset, px.length);
    else {
      rgb = new Uint8Array(n * 3);
      for (let i = 0, j = 0, k = 0; i < n; i++, j += 4, k += 3) {
        rgb[k] = px[j];
        rgb[k + 1] = px[j + 1];
        rgb[k + 2] = px[j + 2];
      }
    }
    const f = Math.max(1, Math.round(Math.max(w, h) / this.long)),
      small = binRGB(rgb, w, h, f);
    this.frames.push({ rgb, name: name || 'frame ' + (this.frames.length + 1), small, L: lumaOf(small), f });
    return this.frames.length;
  };
  // lines every frame up on the reference: { ri, ref, T (per frame, null where it could not be lined up), use (the
  // reference first, then every frame that lined up), cx, cy, report, t0 }. The alignment planes are freed afterwards.
  Job.prototype.prepare = function (o, prog, method) {
    o = o || {};
    prog = prog || (() => {});
    const Fr = this.frames,
      N = Fr.length,
      w = this.w,
      h = this.h,
      t0 = Date.now();
    if (N < 2) throw new Error('stacking needs at least two frames');
    for (const fr of Fr) {
      const lv = pyramid(fr.L, fr.small.w, fr.small.h, false);
      fr.sharp = sharpness(lv[Math.min(1, lv.length - 1)]);
    }
    const auto = !(Number.isInteger(o.ref) && o.ref >= 0 && o.ref < N),
      ri = auto ? Fr.reduce((b, fr, i) => (fr.sharp > Fr[b].sharp ? i : b), 0) : o.ref,
      ref = Fr[ri];
    ref.lv = pyramid(ref.L, ref.small.w, ref.small.h, false);
    const rs = stats(ref.L),
      f = ref.f,
      cx = (ref.small.w * f - 1) / 2,
      cy = (ref.small.h * f - 1) / 2;
    const T = [],
      report = { method, reference: ri, reference_chosen: auto ? 'sharpest' : 'given', width: w, height: h, frames: /** @type {any[]} */ ([]) };
    let done = 0;
    for (let i = 0; i < N; i++) {
      const fr = Fr[i];
      if (i === ri) {
        T[i] = { a00: 1, a01: 0, a10: 0, a11: 1, tx: 0, ty: 0, g: [1, 1, 1], id: true };
        report.frames[i] = { name: fr.name, used: true, reference: true, sharpness: +fr.sharp.toFixed(4) };
        continue;
      }
      const s = stats(fr.L),
        k = rs.sd / s.sd,
        Ln = new Float32Array(fr.L.length);
      for (let j = 0; j < Ln.length; j++) Ln[j] = (fr.L[j] - s.m) * k + rs.m;
      fr.Ln = Ln;
      const lv = pyramid(Ln, fr.small.w, fr.small.h, true),
        p = align(ref.lv, lv);
      const q = p ? quality(ref, fr, p) : { ncc: 0, cover: 0, gain: [1, 1, 1] },
        used = !!p && q.ncc >= MIN_NCC && q.cover >= MIN_COVER;
      if (p) T[i] = { a00: 1 + p[0], a01: p[1], a10: p[2], a11: 1 + p[3], tx: p[4] * f, ty: p[5] * f, g: q.gain };
      report.frames[i] = {
        name: fr.name,
        used,
        sharpness: +fr.sharp.toFixed(4),
        match: +q.ncc.toFixed(3),
        overlap: +q.cover.toFixed(3),
        shift_px: p ? [+(p[4] * f).toFixed(2), +(p[5] * f).toFixed(2)] : null,
        rotation_deg: p ? +((Math.atan2(p[2] - p[1], 2 + p[0] + p[3]) * 180) / Math.PI).toFixed(3) : null,
        scale: p ? +Math.sqrt((1 + p[0]) * (1 + p[3]) - p[1] * p[2]).toFixed(4) : null,
        affine: p ? [1 + p[0], p[1], p[2], 1 + p[3], p[4] * f, p[5] * f] : null,
        gain: q.gain.map(g => +g.toFixed(3)),
        why_left_out: used
          ? undefined
          : !p
            ? 'could not be lined up'
            : q.cover < MIN_COVER
              ? 'overlaps the reference too little'
              : 'does not match the reference (a different scene, or too much changed)',
      };
      fr.Ln = null;
      prog({ stage: 'align', done: ++done, of: N - 1 });
    }
    for (const fr of Fr) {
      fr.small = fr.L = fr.lv = null;
    } // the alignment planes are done with: free them before the merge
    const use = [ri].concat(Fr.map((_, i) => i).filter(i => i !== ri && report.frames[i].used));
    report.used = use.length;
    report.left_out = N - use.length;
    if (use.length < 2) {
      report.ms = Date.now() - t0;
      const e = /** @type {Error & { report?: any }} */ (new Error('none of the other frames lined up with the reference'));
      e.report = report;
      throw e;
    }
    return { ri, ref, T, use, cx, cy, report, t0 };
  };
  Job.prototype.run = function (o, prog) {
    o = o || {};
    prog = prog || (() => {});
    const w = this.w,
      h = this.h,
      method = o.method === 'median' || o.method === 'mean' ? o.method : 'robust';
    const { ref, T, use, cx, cy, report, t0 } = this.prepare(o, prog, method);
    const px = this.merge(use, T, method, cx, cy, report, prog);
    report.noise_before = +noiseOf(
      (x, y) => {
        const i = (y * w + x) * 3,
          r = ref.rgb;
        return 0.299 * r[i] + 0.587 * r[i + 1] + 0.114 * r[i + 2];
      },
      w,
      h,
    ).toFixed(3);
    report.noise_after = +noiseOf(
      (x, y) => {
        const i = (y * w + x) * 3;
        return (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 257;
      },
      w,
      h,
    ).toFixed(3);
    report.noise_reduction = +(report.noise_before / Math.max(1e-3, report.noise_after)).toFixed(2);
    report.ms = Date.now() - t0;
    return { px, w, h, report };
  };
  // a robust noise level (8-bit units): the median deviation of a pixel from its four neighbours, sampled over the picture
  function noiseOf(get, w, h) {
    const st = Math.max(1, Math.round(Math.sqrt((w * h) / 250000))),
      a = new Float32Array(Math.ceil(w / st) * Math.ceil(h / st));
    let n = 0;
    for (let y = 1; y < h - 1; y += st)
      for (let x = 1; x < w - 1; x += st) a[n++] = Math.abs(get(x, y) - (get(x - 1, y) + get(x + 1, y) + get(x, y - 1) + get(x, y + 1)) / 4);
    return (1.4826 * median(a, n)) / Math.sqrt(1.25);
  }

  // warp one row of a frame into out (w x 3 floats, gain applied) and cov (1 where the frame covers the pixel)
  function warpRow(fr, t, y, w, h, cx, cy, out, cov) {
    const rgb = fr.rgb;
    if (t.id) {
      const o = y * w * 3;
      for (let i = 0; i < w * 3; i++) out[i] = rgb[o + i];
      cov.fill(1);
      return;
    }
    const Y = y - cy,
      g0 = t.g[0],
      g1 = t.g[1],
      g2 = t.g[2];
    let u = -t.a00 * cx + t.a01 * Y + t.tx + cx,
      v = -t.a10 * cx + t.a11 * Y + t.ty + cy;
    for (let x = 0; x < w; x++, u += t.a00, v += t.a10) {
      if (u < 0 || v < 0 || u > w - 1 || v > h - 1) {
        cov[x] = 0;
        continue;
      }
      let x0 = u | 0,
        y0 = v | 0;
      if (x0 > w - 2) x0 = w - 2;
      if (y0 > h - 2) y0 = h - 2;
      const fx = u - x0,
        fy = v - y0,
        i = (y0 * w + x0) * 3,
        j = i + w * 3,
        o = x * 3;
      let a = rgb[i] + (rgb[i + 3] - rgb[i]) * fx,
        b = rgb[j] + (rgb[j + 3] - rgb[j]) * fx;
      out[o] = (a + (b - a) * fy) * g0;
      a = rgb[i + 1] + (rgb[i + 4] - rgb[i + 1]) * fx;
      b = rgb[j + 1] + (rgb[j + 4] - rgb[j + 1]) * fx;
      out[o + 1] = (a + (b - a) * fy) * g1;
      a = rgb[i + 2] + (rgb[i + 5] - rgb[i + 2]) * fx;
      b = rgb[j + 2] + (rgb[j + 5] - rgb[j + 2]) * fx;
      out[o + 2] = (a + (b - a) * fy) * g2;
      cov[x] = 1;
    }
  }
  const NB = 8; // brightness bins for the noise level each frame is judged against
  Job.prototype.merge = function (use, T, method, cx, cy, report, prog) {
    const w = this.w,
      h = this.h,
      Fr = this.frames,
      M = use.length,
      out = new Uint16Array(w * h * 3),
      BH = 32;
    const band = (n, rows) => Array.from({ length: n }, () => ({ c: new Float32Array(rows * w * 3), v: new Uint8Array(rows * w) }));
    const fill = (b, fi, y0, rows) => {
      for (let r = 0; r < rows; r++) {
        const y = Math.min(h - 1, Math.max(0, y0 + r));
        warpRow(Fr[fi], T[fi], y, w, h, cx, cy, b.c.subarray(r * w * 3, (r + 1) * w * 3), b.v.subarray(r * w, (r + 1) * w));
      }
    };
    let rows = 0;
    const tick = () => {
      rows += BH;
      if (rows % (BH * 8) === 0 || rows >= h) prog({ stage: 'merge', done: Math.min(h, rows), of: h });
    };
    if (method === 'median') {
      const B = band(M, BH),
        vals = new Float32Array(M);
      for (let y0 = 0; y0 < h; y0 += BH) {
        const rh = Math.min(BH, h - y0);
        for (let k = 0; k < M; k++) fill(B[k], use[k], y0, rh);
        for (let i = 0, n = rh * w; i < n; i++)
          for (let c = 0; c < 3; c++) {
            let m = 0;
            for (let k = 0; k < M; k++)
              if (B[k].v[i]) {
                const x = B[k].c[i * 3 + c];
                let j = m++;
                while (j > 0 && vals[j - 1] > x) {
                  vals[j] = vals[j - 1];
                  j--;
                }
                vals[j] = x;
              }
            const md = m & 1 ? vals[m >> 1] : (vals[m / 2 - 1] + vals[m / 2]) / 2;
            out[(y0 * w + i) * 3 + c] = Math.min(65535, Math.max(0, Math.round(md * 257)));
          }
        tick();
      }
      return out;
    }
    // robust and mean: a weighted average. For robust, each frame's noise is measured first, per brightness bin.
    const sig = method === 'robust' ? use.map(fi => (fi === use[0] ? null : this.noiseBins(Fr[use[0]], T[use[0]], Fr[fi], T[fi], cx, cy))) : null;
    if (sig) report.agreement_noise = sig.slice(1).map(s => Array.from(s, v => +v.toFixed(2)));
    const R = band(1, BH + 2)[0],
      Fb = band(1, BH + 2)[0],
      sum = new Float32Array(BH * w * 3),
      wsum = new Float32Array(BH * w);
    const lumR = new Float32Array((BH + 2) * w),
      lumF = new Float32Array((BH + 2) * w),
      boxR = new Float32Array(BH * w),
      okR = new Uint8Array(BH * w);
    const luma = (b, L, n) => {
      for (let i = 0; i < n; i++) L[i] = b.v[i] ? 0.299 * b.c[i * 3] + 0.587 * b.c[i * 3 + 1] + 0.114 * b.c[i * 3 + 2] : -1;
    };
    // the 3x3 mean luminance of row r (1..rh) of a band, or -1 where any of the nine is not covered
    // (clamped at the left and right edges, as rows are at the top and bottom, so the edge columns are denoised too)
    const box = (L, r, x) => {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const o = (r + dy) * w;
        for (let dx = -1; dx <= 1; dx++) {
          const v = L[o + Math.min(w - 1, Math.max(0, x + dx))];
          if (v < 0) return -1;
          s += v;
        }
      }
      return s / 9;
    };
    for (let y0 = 0; y0 < h; y0 += BH) {
      const rh = Math.min(BH, h - y0),
        n = rh * w;
      sum.fill(0);
      wsum.fill(0);
      fill(R, use[0], y0 - 1, rh + 2);
      for (let i = 0; i < n; i++) {
        const j = i + w;
        wsum[i] = 1;
        sum[i * 3] = R.c[j * 3];
        sum[i * 3 + 1] = R.c[j * 3 + 1];
        sum[i * 3 + 2] = R.c[j * 3 + 2];
      }
      if (sig) {
        luma(R, lumR, (rh + 2) * w);
        for (let r = 0; r < rh; r++)
          for (let x = 0; x < w; x++) {
            const b = box(lumR, r + 1, x);
            boxR[r * w + x] = b;
            okR[r * w + x] = Number(b >= 0);
          }
      }
      for (let k = 1; k < M; k++) {
        fill(Fb, use[k], y0 - 1, rh + 2);
        if (sig) luma(Fb, lumF, (rh + 2) * w);
        const s = sig && sig[k];
        for (let r = 0; r < rh; r++)
          for (let x = 0; x < w; x++) {
            const i = r * w + x,
              j = i + w;
            if (!Fb.v[j]) continue;
            let wt = 1;
            if (s) {
              if (!okR[i]) wt = 0;
              else {
                const bf = box(lumF, r + 1, x);
                if (bf < 0) wt = 0;
                else {
                  const br = boxR[i],
                    t = Math.abs(bf - br) / s[Math.min(NB - 1, ((br * NB) / 256) | 0)];
                  wt = t <= 2 ? 1 : t >= 4 ? 0 : (4 - t) / 2;
                }
              }
              if (!wt) continue;
            }
            wsum[i] += wt;
            sum[i * 3] += wt * Fb.c[j * 3];
            sum[i * 3 + 1] += wt * Fb.c[j * 3 + 1];
            sum[i * 3 + 2] += wt * Fb.c[j * 3 + 2];
          }
      }
      const o = y0 * w * 3;
      for (let i = 0; i < n; i++) {
        const k = 257 / wsum[i];
        for (let c = 0; c < 3; c++) out[o + i * 3 + c] = Math.min(65535, Math.max(0, Math.round(sum[i * 3 + c] * k)));
      }
      tick();
    }
    return out;
  };
  // the spread (as one standard deviation) of the 3x3-mean luminance difference between a frame and the reference,
  // per brightness bin of the reference, from the median absolute difference over a sample: the frame's own noise plus
  // the reference's, as the merge will see it
  Job.prototype.noiseBins = function (rf, rt, fr, ft, cx, cy) {
    const w = this.w,
      h = this.h,
      st = Math.max(4, Math.round(Math.sqrt((w * h) / 60000))),
      bins = Array.from({ length: NB }, () => /** @type {number[]} */ ([])),
      all = [];
    const rowsR = [0, 1, 2].map(() => ({ c: new Float32Array(w * 3), v: new Uint8Array(w) })),
      rowsF = [0, 1, 2].map(() => ({ c: new Float32Array(w * 3), v: new Uint8Array(w) }));
    const lum = (b, x) => (b.v[x] ? 0.299 * b.c[x * 3] + 0.587 * b.c[x * 3 + 1] + 0.114 * b.c[x * 3 + 2] : -1);
    const box = (rs, x) => {
      let s = 0;
      for (const b of rs)
        for (let dx = -1; dx <= 1; dx++) {
          const v = lum(b, x + dx);
          if (v < 0) return -1;
          s += v;
        }
      return s / 9;
    };
    for (let y = 1; y < h - 1; y += st) {
      for (let k = 0; k < 3; k++) {
        warpRow(rf, rt, y - 1 + k, w, h, cx, cy, rowsR[k].c, rowsR[k].v);
        warpRow(fr, ft, y - 1 + k, w, h, cx, cy, rowsF[k].c, rowsF[k].v);
      }
      for (let x = 1 + (y % st); x < w - 1; x += st) {
        const a = box(rowsR, x),
          b = a < 0 ? -1 : box(rowsF, x);
        if (b < 0) continue;
        const d = Math.abs(b - a);
        bins[Math.min(NB - 1, ((a * NB) / 256) | 0)].push(d);
        all.push(d);
      }
    }
    const med = a => {
      a.sort((p, q) => p - q);
      return a.length ? a[a.length >> 1] : 0;
    };
    const g = Math.max(0.35, 1.4826 * med(all.slice()));
    return Float32Array.from(bins, b => (b.length >= 200 ? Math.max(0.35, 1.4826 * med(b)) : g));
  };
  K.Job = Job;

  // ---- 16-bit TIFF -------------------------------------------------------------------------------------------------
  async function deflate(u8) {
    const s = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate'));
    return new Response(s).blob();
  }
  // the same without compressing: one tag names the compression of every strip, so a strip that fails must still be zlib
  function wrapped(u8) {
    /** @type {Uint8Array<ArrayBuffer>[]} */
    const out = [];
    stored([u8], u8.length, p => out.push(p));
    return new Blob(out);
  }
  // A 16-bit RGB TIFF (o.spp 4: RGB with unassociated alpha, straight colours) written a band of rows at a time, so a big
  // picture never has to be held whole: little-endian,
  // chunky, strips of about 1 MB, Deflate (zlib) with the horizontal predictor where CompressionStream exists, else
  // uncompressed. The samples are sRGB-encoded (a stack's, a super-resolution's and an export's all are), and tagged with
  // the sRGB profile.  const t = new TiffWriter(w, h); await t.add(rows, n) ... (n rows of w x spp Uint16 each); t.finish()
  const LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  function TiffWriter(w, h, o) {
    o = o || {};
    this.w = w;
    this.h = h;
    this.zip = !o.raw && typeof CompressionStream === 'function';
    this.failed = false; // compressing failed once: the strips after it are not tried
    this.sw = o.software || 'Vignette (stacked)';
    // more tags, as [tag, type, values]: o.ifd0 beside the image's own (one the writer sets itself is left out, so an ICC
    // profile, 34675, gives way to the sRGB one), o.exif in an Exif IFD. Types 2 (a string, written as UTF-8, or bytes
    // ending in 0), 3, 4, 5 and 10 (values as [num, den] pairs), and 7 (undefined: bytes, written as they are).
    this.ifd0 = o.ifd0 || [];
    this.exif = o.exif || [];
    this.spp = o.spp || 3; // samples a pixel
    this.rowB = w * this.spp * 2;
    this.rps = Math.max(1, Math.min(h, Math.floor((1 << 20) / this.rowB)));
    this.strips = [];
    this.y = 0;
    this.cur = null;
    this.cy = 0;
  }
  TiffWriter.prototype.add = async function (px, n) {
    const w = this.w,
      spp = this.spp,
      rowB = this.rowB,
      zip = this.zip;
    for (let r = 0; r < n; r++) {
      if (this.y >= this.h) throw new Error('more rows than the picture has');
      if (!this.cur) {
        this.cur = new Uint8Array(Math.min(this.rps, this.h - this.y) * rowB);
        this.cy = 0;
        this.dv = new DataView(this.cur.buffer);
        this.u16 = LE ? new Uint16Array(this.cur.buffer) : null;
      }
      const ro = this.cy * rowB,
        po = r * w * spp,
        dv = this.dv,
        n = w * spp;
      if (this.u16) {
        // little-endian, as TIFF's "II": straight into the strip
        const o = ro >> 1,
          u = this.u16;
        if (zip) {
          for (let i = 0; i < spp; i++) u[o + i] = px[po + i];
          for (let i = spp; i < n; i++) u[o + i] = px[po + i] - px[po + i - spp];
        } else for (let i = 0; i < n; i++) u[o + i] = px[po + i];
      } else for (let i = 0; i < n; i++) dv.setUint16(ro + i * 2, zip && i >= spp ? (px[po + i] - px[po + i - spp]) & 0xffff : px[po + i], true);
      this.y++;
      this.cy++;
      if (this.cy * rowB === this.cur.length) {
        const raw = this.cur;
        this.cur = null;
        /** @type {Blob | null} */
        let strip = zip ? null : new Blob([raw]);
        if (zip && !this.failed)
          try {
            strip = await deflate(raw);
          } catch (e) {
            console.warn('tiff compression', e); // a larger file is still a valid one
            this.failed = true;
          }
        this.strips.push(strip || wrapped(raw)); // Blobs: not held in the heap, nor copied by finish()
      }
    }
  };
  TiffWriter.prototype.finish = function () {
    if (this.y !== this.h) throw new Error('the picture has ' + this.h + ' rows, ' + this.y + ' were written');
    const w = this.w,
      h = this.h,
      zip = this.zip,
      rps = this.rps,
      spp = this.spp,
      strips = this.strips;
    this.strips = [];
    const so = strips.map(() => 0); // the strip offsets, filled in below
    const E = [
      [256, 4, [w]],
      [257, 4, [h]],
      [258, 3, Array(spp).fill(16)],
      [259, 3, [zip ? 8 : 1]],
      [262, 3, [2]],
      [273, 4, so],
      [274, 3, [1]],
      [277, 3, [spp]],
      [278, 4, [rps]],
      [279, 4, strips.map(b => b.size)],
      [284, 3, [1]],
      [305, 2, this.sw],
      ...(zip ? [[317, 3, [2]]] : []),
      ...(spp === 4 ? [[338, 3, [2]]] : []), // the fourth sample is unassociated alpha
      [339, 3, Array(spp).fill(1)],
      [34675, 7, SRGB_ICC],
    ];
    const own = new Set(E.map(e => e[0]));
    for (const e of this.ifd0) if (!own.has(e[0]) && e[0] !== 34665) E.push(e);
    const X = this.exif.slice().sort((a, b) => a[0] - b[0]),
      xp = [0]; // the Exif IFD's offset, filled in below
    if (X.length) E.push([34665, 4, xp]);
    E.sort((a, b) => a[0] - b[0]); // TIFF wants each IFD's tags in ascending order
    // a string becomes UTF-8 bytes ending in 0, as exiftool and most writers do, so © and other letters survive
    const bytes = (/** @type {any[]} */ e) => (typeof e[2] === 'string' ? [e[0], e[1], [...new TextEncoder().encode(e[2]), 0]] : e);
    E.forEach((e, k) => (E[k] = bytes(e)));
    X.forEach((e, k) => (X[k] = bytes(e)));
    const size = t => (t === 3 ? 2 : t === 4 ? 4 : t === 5 || t === 10 ? 8 : 1),
      cnt = e => e[2].length;
    let off = 8;
    // where each IFD starts and each value too long for its entry goes
    const place = list => {
      const at = [],
        start = off;
      off += 2 + list.length * 12 + 4;
      for (const e of list) {
        const b = cnt(e) * size(e[1]);
        if (b > 4) {
          at.push(off);
          off += b + (b & 1);
        } else at.push(-1);
      }
      return { start, at };
    };
    const L0 = place(E),
      L1 = X.length ? place(X) : null;
    if (L1) xp[0] = L1.start;
    let data = off;
    for (let i = 0; i < strips.length; i++) {
      so[i] = data;
      data += strips[i].size;
    }
    const buf = new Uint8Array(off), // the header: everything before the first strip
      dv = new DataView(buf.buffer);
    buf.set([0x49, 0x49, 42, 0]);
    dv.setUint32(4, 8, true);
    const write = (list, { start, at }) => {
      dv.setUint16(start, list.length, true);
      list.forEach((e, k) => {
        const p = start + 2 + k * 12,
          t = e[1],
          z = size(t);
        dv.setUint16(p, e[0], true);
        dv.setUint16(p + 2, t, true);
        dv.setUint32(p + 4, cnt(e), true);
        let q = at[k] < 0 ? p + 8 : at[k];
        if (at[k] >= 0) dv.setUint32(p + 8, at[k], true);
        for (const v of e[2]) {
          if (t === 2 || t === 7) buf[q] = v;
          else if (t === 3) dv.setUint16(q, v, true);
          else if (t === 4) dv.setUint32(q, v, true);
          else if (t === 5) {
            dv.setUint32(q, Math.max(0, v[0]), true);
            dv.setUint32(q + 4, v[1], true);
          } else {
            dv.setInt32(q, v[0], true);
            dv.setInt32(q + 4, v[1], true);
          }
          q += z;
        }
      });
      dv.setUint32(start + 2 + list.length * 12, 0, true); // no next IFD
    };
    write(E, L0);
    if (L1) write(X, L1);
    return new Blob([buf, ...strips], { type: 'image/tiff' });
  };
  K.TiffWriter = TiffWriter;
  // px: Uint16Array of RGB (RGBA with o.spp 4), w x h
  K.tiff16 = async function (px, w, h, o) {
    const t = new TiffWriter(w, h, o);
    await t.add(px, h);
    return t.finish();
  };
  // shared with js/superres.js
  Object.assign(K, { noiseOf, warpRow, median, solve, NB });

  return K;
})();
