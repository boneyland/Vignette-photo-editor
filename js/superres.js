// Multi-frame super-resolution for Vignette: a handheld burst merged onto a finer grid than any one frame has.
// A port, to RGB photos and the browser, of "Handheld Multi-Frame Super-Resolution" (Wronski et al., SIGGRAPH 2019,
// arXiv:1905.03277) as reimplemented by Lafenetre, Nguyen, Facciolo and Eboli (IPOL 2023, ipol.im/pub/art/2023/460;
// github.com/Jamy-L/Handheld-Multi-Frame-Super-Resolution, MIT licence). The structure-tensor kernels, the robustness
// test and the reference fallback follow that code's shaders; the alignment is js/stack.js's, refined per tile.
//
// Imports js/stack.js and adds to its VignetteStack.Job (import this module for that):
//   const r = await job.superres({ scale, ref, gpu }, progress)
//   r.tif, r.w, r.h        the result as a 16-bit RGB TIFF, written a band at a time (r.px too with { keepPx: true })
//   r.report               the stack's per-frame report plus the scale, the local alignment and how much of each frame was kept
//
// How it works. A hand never holds still, so each frame of a burst samples the scene at slightly different sub-pixel
// positions. Every frame is lined up on the reference twice: globally (an affine, from js/stack.js) and then per 32 px
// tile at full resolution (block matching and three inverse-compositional Lucas-Kanade steps), which follows lens
// distortion, rolling shutter and parallax to a tenth of a pixel or so. Then each pixel of the bigger output looks up
// where it falls in every frame and takes the 3 x 3 frame pixels around that point, each weighed by
//   - an anisotropic Gaussian kernel shaped by the local structure tensor of that frame: narrow across an edge and long
//     along it, so edges stay sharp; wide where the picture is flat, so noise averages out; and
//   - the frame's robustness there: how well its 3 x 3 local colour agrees with the reference's, against the measured
//     noise and the local texture, so whatever moved is left to the reference (no ghosts). Where few frames agree, the
//     reference's own kernel is widened so that it is not left noisy.
// The sum of weighted samples over the sum of weights is the output pixel. Nothing is demosaicked: an RGB photo gives
// every channel at every pixel, so the kernels are built and applied on the full-colour pixel grid.
//
// The accumulation is the heavy part (every output pixel, every frame, nine taps). It runs in WebGL2 where the
// worker or page can get a float-blending context, else in plain JavaScript (the same arithmetic, slower).
import { VignetteStack } from './stack.js';
(function () {
  'use strict';
  const K = VignetteStack;
  const P = {
    tile: 32, // local alignment tile, px
    search: 2, // block-matching radius around the affine's prediction, px
    ica: 3, // Lucas-Kanade iterations per tile
    sigma: 0.22, // the kernel's base standard deviation, in input pixels (sigma_detail), for 8 frames; wider for fewer
    kDenoise: 3.5, // how much wider the kernel is where the picture is flat
    kStretch: 1.5, // along an edge
    kShrink: 1.5, // across an edge
    Dth: 0.004, // gradient strength (luma 0..1 per pixel) where a kernel starts to narrow ...
    Dtr: 0.03, // ... and over how much more it gets to its narrowest
    rMult: 0.1, // robustness: how fast a frame is turned away as its local colour departs from the reference's
    rNoise: 3, // ... once the difference is past this many times its noise variance
    refBoost: 2, // the reference kernel's precision is divided by this where fewer than frameT frames agree
    band: 64, // output rows a band
  };
  K.SR_PARAMS = P;
  K._sr = {}; // internals, for tests
  const LN2H = 0.5 * Math.LN2; // exp2(-q/2) = exp(-LN2H q)

  // ---- local alignment -------------------------------------------------------------------------------------------
  function lumaPlane(rgb, n, g) {
    // 0..1, with the frame's gain
    const L = new Float32Array(n),
      a = (0.299 * g[0]) / 255,
      b = (0.587 * g[1]) / 255,
      c = (0.114 * g[2]) / 255;
    for (let i = 0, j = 0; i < n; i++, j += 3) L[i] = a * rgb[j] + b * rgb[j + 1] + c * rgb[j + 2];
    return L;
  }
  function blur5(L, w, h) {
    // [1 4 6 4 1] / 16 both ways (sigma about 1 px), clamped at the edges, in place
    const t = new Float32Array(Math.max(w, h));
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) {
        const a = L[o + Math.max(0, x - 2)],
          b = L[o + Math.max(0, x - 1)],
          c = L[o + x],
          d = L[o + Math.min(w - 1, x + 1)],
          e = L[o + Math.min(w - 1, x + 2)];
        t[x] = (a + e + 4 * (b + d) + 6 * c) * 0.0625;
      }
      L.set(t.subarray(0, w), o);
    }
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) {
        const a = L[Math.max(0, y - 2) * w + x],
          b = L[Math.max(0, y - 1) * w + x],
          c = L[y * w + x],
          d = L[Math.min(h - 1, y + 1) * w + x],
          e = L[Math.min(h - 1, y + 2) * w + x];
        t[y] = (a + e + 4 * (b + d) + 6 * c) * 0.0625;
      }
      for (let y = 0; y < h; y++) L[y * w + x] = t[y];
    }
    return L;
  }
  function bilc(I, w, h, u, v) {
    // bilinear, clamped to the picture
    if (u < 0) u = 0;
    else if (u > w - 1.001) u = w - 1.001;
    if (v < 0) v = 0;
    else if (v > h - 1.001) v = h - 1.001;
    const x0 = u | 0,
      y0 = v | 0,
      fx = u - x0,
      fy = v - y0,
      i = y0 * w + x0;
    const a = I[i] + (I[i + 1] - I[i]) * fx,
      b = I[i + w] + (I[i + w + 1] - I[i + w]) * fx;
    return a + (b - a) * fy;
  }
  // Per tile of the reference: the residual shift, in frame pixels, on top of the affine t. Returns the tile grid
  // { nx, ny, f: Float32Array(2 nx ny), max, med }.
  function localFlow(Lr, Lf, w, h, t, cx, cy) {
    const TS = P.tile,
      nx = Math.ceil(w / TS),
      ny = Math.ceil(h / TS),
      f = new Float32Array(nx * ny * 2),
      weak = new Uint8Array(nx * ny),
      wt = new Float32Array(nx * ny),
      R = P.search;
    const xs = [],
      ys = [],
      jx = [],
      jy = [],
      lr = [],
      au = [],
      av = [];
    let bi = new Int32Array(0),
      bw4 = new Float32Array(0);
    for (let ty = 0; ty < ny; ty++)
      for (let tx = 0; tx < nx; tx++) {
        const x0 = tx * TS,
          y0 = ty * TS,
          x1 = Math.min(w - 1, x0 + TS),
          y1 = Math.min(h - 1, y0 + TS);
        let n = 0,
          hxx = 0,
          hxy = 0,
          hyy = 0;
        xs.length = ys.length = jx.length = jy.length = lr.length = au.length = av.length = 0;
        for (let y = Math.max(1, y0); y < y1; y += 2)
          for (let x = Math.max(1, x0) + ((y >> 1) & 1); x < x1; x += 2) {
            const i = y * w + x,
              gx = (Lr[i + 1] - Lr[i - 1]) * 0.5,
              gy = (Lr[i + w] - Lr[i - w]) * 0.5,
              X = x - cx,
              Y = y - cy;
            const u = t.a00 * X + t.a01 * Y + t.tx + cx,
              v = t.a10 * X + t.a11 * Y + t.ty + cy;
            if (u < R + 1 || v < R + 1 || u > w - R - 2 || v > h - R - 2) continue;
            xs.push(x);
            ys.push(y);
            jx.push(gx);
            jy.push(gy);
            lr.push(Lr[i]);
            au.push(u);
            av.push(v);
            n++;
            hxx += gx * gx;
            hxy += gx * gy;
            hyy += gy * gy;
          }
        const k = ty * nx + tx,
          tr = hxx + hyy,
          det = hxx * hyy - hxy * hxy;
        // too few pixels, or too flat to say where it is: the affine stands here
        if (n < 24 || !(tr > n * 2e-5) || det < tr * tr * 0.02) {
          weak[k] = 1;
          continue;
        }
        // block matching: the integer shift with the least mean absolute difference
        // (an integer shift keeps each sample's bilinear weights, so they are worked out once)
        if (bi.length < n) {
          bi = new Int32Array(n * 2);
          bw4 = new Float32Array(n * 8);
        }
        for (let q = 0; q < n; q++) {
          const x0 = au[q] | 0,
            y0 = av[q] | 0,
            fx = au[q] - x0,
            fy = av[q] - y0;
          bi[q] = y0 * w + x0;
          bw4[q * 4] = (1 - fx) * (1 - fy);
          bw4[q * 4 + 1] = fx * (1 - fy);
          bw4[q * 4 + 2] = (1 - fx) * fy;
          bw4[q * 4 + 3] = fx * fy;
        }
        let best = Infinity,
          bx = 0,
          by = 0;
        for (let dy = -R; dy <= R; dy++)
          for (let dx = -R; dx <= R; dx++) {
            let s = 0;
            const off = dy * w + dx;
            for (let q = 0; q < n; q++) {
              const i = bi[q] + off,
                o = q * 4;
              s += Math.abs(Lf[i] * bw4[o] + Lf[i + 1] * bw4[o + 1] + Lf[i + w] * bw4[o + 2] + Lf[i + w + 1] * bw4[o + 3] - lr[q]);
            }
            s *= 1 + 0.02 * (dx * dx + dy * dy); // a slight pull toward the affine on repetitive texture
            if (s < best) {
              best = s;
              bx = dx;
              by = dy;
            }
          }
        // inverse-compositional Lucas-Kanade: the Hessian is the reference's, so it is built once
        let ux = bx,
          uy = by;
        const id = 1 / det;
        for (let it = 0; it < P.ica; it++) {
          let bxs = 0,
            bys = 0;
          for (let q = 0; q < n; q++) {
            const e = bilc(Lf, w, h, au[q] + ux, av[q] + uy) - lr[q];
            bxs += jx[q] * e;
            bys += jy[q] * e;
          }
          const dx = (hyy * bxs - hxy * bys) * id,
            dy = (hxx * bys - hxy * bxs) * id;
          ux -= dx;
          uy -= dy;
          if (Math.abs(dx) < 0.005 && Math.abs(dy) < 0.005) break;
        }
        if (!(Math.abs(ux - bx) <= 1 && Math.abs(uy - by) <= 1)) {
          ux = bx;
          uy = by;
        } // diverged: keep the block match
        let e2 = 0;
        for (let q = 0; q < n; q++) {
          const e = bilc(Lf, w, h, au[q] + ux, av[q] + uy) - lr[q];
          e2 += e * e;
        }
        // confidence: how well the tile pins a shift down (the Hessian's smaller eigenvalue) over how badly it still matches
        const lmin = 0.5 * (tr - Math.sqrt(Math.max(0, (hxx - hyy) * (hxx - hyy) + 4 * hxy * hxy)));
        f[k * 2] = ux;
        f[k * 2 + 1] = uy;
        wt[k] = lmin / n / (e2 / n + 1e-6);
      }
    // The tiles measure the motion; a robust affine through them (iteratively reweighted least squares, Cauchy weights)
    // is far more precise than any one tile, as most of a handheld burst's motion is global. What a tile departs from
    // it by is kept only where its neighbours agree (a 3 x 3 weighted median) and by more than the tiles' own scatter, so
    // that parallax and rolling shutter are followed but noise is not.
    const TSh = TS / 2 - 0.5,
      X = [],
      Y = [],
      U = [],
      V = [],
      Wt = [];
    for (let ty = 0; ty < ny; ty++)
      for (let tx = 0; tx < nx; tx++) {
        const k = ty * nx + tx;
        if (weak[k]) continue;
        const x = Math.min(w - 1, tx * TS + TSh) - cx,
          y = Math.min(h - 1, ty * TS + TSh) - cy;
        X.push(x);
        Y.push(y);
        U.push(f[k * 2]);
        V.push(f[k * 2 + 1]);
        Wt.push(wt[k]);
      }
    const m = X.length;
    let A = [0, 0, 0, 0, 0, 0],
      scat = 0.1; // the residual affine (on top of t): du = A0 x + A1 y + A2, dv = A3 x + A4 y + A5
    if (m >= 6) {
      const rw = new Float64Array(m).fill(1);
      for (let it = 0; it < 8; it++) {
        const M = new Float64Array(9),
          bu = new Float64Array(3),
          bv = new Float64Array(3);
        for (let q = 0; q < m; q++) {
          const c = Wt[q] * rw[q],
            r = [X[q], Y[q], 1];
          for (let i = 0; i < 3; i++) {
            bu[i] += c * r[i] * U[q];
            bv[i] += c * r[i] * V[q];
            for (let j = 0; j < 3; j++) M[i * 3 + j] += c * r[i] * r[j];
          }
        }
        for (let i = 0; i < 3; i++) M[i * 4] += 1e-9;
        const su = K.solve(M, bu, 3),
          sv = K.solve(M, bv, 3);
        if (!su || !sv) break;
        A = [su[0], su[1], su[2], sv[0], sv[1], sv[2]];
        const res = [];
        for (let q = 0; q < m; q++) res.push(Math.hypot(U[q] - (A[0] * X[q] + A[1] * Y[q] + A[2]), V[q] - (A[3] * X[q] + A[4] * Y[q] + A[5])));
        scat = Math.max(0.02, 1.4826 * K.median(Float64Array.from(res), m));
        for (let q = 0; q < m; q++) {
          const z = res[q] / (2.4 * scat);
          rw[q] = 1 / (1 + z * z);
        }
      }
    }
    const g = new Float32Array(f.length),
      rs = new Float32Array(f.length);
    for (let ty = 0; ty < ny; ty++)
      for (let tx = 0; tx < nx; tx++) {
        const k = ty * nx + tx,
          x = Math.min(w - 1, tx * TS + TSh) - cx,
          y = Math.min(h - 1, ty * TS + TSh) - cy;
        g[k * 2] = A[0] * x + A[1] * y + A[2];
        g[k * 2 + 1] = A[3] * x + A[4] * y + A[5];
        if (!weak[k]) {
          rs[k * 2] = f[k * 2] - g[k * 2];
          rs[k * 2 + 1] = f[k * 2 + 1] - g[k * 2 + 1];
        }
      }
    const tau = 2.5 * scat,
      cand = [];
    let local = 0;
    for (let ty = 0; ty < ny; ty++)
      for (let tx = 0; tx < nx; tx++) {
        cand.length = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const x = tx + dx,
              y = ty + dy;
            if (x < 0 || y < 0 || x >= nx || y >= ny || weak[y * nx + x]) continue;
            const q = y * nx + x;
            cand.push([rs[q * 2], rs[q * 2 + 1], wt[q]]);
          }
        if (cand.length < 3) continue;
        const k = ty * nx + tx,
          wmed = c => {
            const o = cand.map(z => [z[c], z[2]]).sort((p, q) => p[0] - q[0]);
            let tot = 0;
            for (const z of o) tot += z[1];
            let acc = 0;
            for (const z of o) {
              acc += z[1];
              if (acc >= tot / 2) return z[0];
            }
            return 0;
          };
        let ru = wmed(0),
          rv = wmed(1);
        const mg = Math.hypot(ru, rv);
        if (mg <= tau) {
          ru = rv = 0;
        } else {
          const sh = (mg - tau) / mg;
          ru *= sh;
          rv *= sh;
          local++;
        }
        g[k * 2] += ru;
        g[k * 2 + 1] += rv;
      }
    let max = 0;
    const mags = [];
    for (let k = 0; k < nx * ny; k++) {
      const mm = Math.hypot(g[k * 2], g[k * 2 + 1]);
      mags.push(mm);
      if (mm > max) max = mm;
    }
    mags.sort((p, q) => p - q);
    return { nx, ny, f: g, max, med: mags[mags.length >> 1] || 0, weak: weak.reduce((s, v) => s + v, 0) / (nx * ny), scatter: scat, local: local / (nx * ny) };
  }
  // where reference pixel (x, y) is in the frame: the affine plus the tile shift (bilinear between tile centres)
  function makeMap(t, fl, cx, cy) {
    const TS = P.tile,
      nx = fl ? fl.nx : 1,
      ny = fl ? fl.ny : 1,
      F = fl ? fl.f : new Float32Array(2);
    return function (x, y, out) {
      const X = x - cx,
        Y = y - cy;
      let u = t.a00 * X + t.a01 * Y + t.tx + cx,
        v = t.a10 * X + t.a11 * Y + t.ty + cy;
      let gx = (x + 0.5) / TS - 0.5,
        gy = (y + 0.5) / TS - 0.5;
      if (gx < 0) gx = 0;
      else if (gx > nx - 1) gx = nx - 1;
      if (gy < 0) gy = 0;
      else if (gy > ny - 1) gy = ny - 1;
      let x0 = gx | 0,
        y0 = gy | 0;
      if (x0 > nx - 2) x0 = Math.max(0, nx - 2);
      if (y0 > ny - 2) y0 = Math.max(0, ny - 2);
      const fx = nx > 1 ? gx - x0 : 0,
        fy = ny > 1 ? gy - y0 : 0,
        x1 = Math.min(nx - 1, x0 + 1),
        y1 = Math.min(ny - 1, y0 + 1);
      const i00 = (y0 * nx + x0) * 2,
        i01 = (y0 * nx + x1) * 2,
        i10 = (y1 * nx + x0) * 2,
        i11 = (y1 * nx + x1) * 2;
      u += (F[i00] * (1 - fx) + F[i01] * fx) * (1 - fy) + (F[i10] * (1 - fx) + F[i11] * fx) * fy;
      v += (F[i00 + 1] * (1 - fx) + F[i01 + 1] * fx) * (1 - fy) + (F[i10 + 1] * (1 - fx) + F[i11 + 1] * fx) * fy;
      out[0] = u;
      out[1] = v;
    };
  }

  // ---- kernels ---------------------------------------------------------------------------------------------------
  // The precision matrix (inverse covariance) of the kernel at frame pixel (x, y), packed (xx, yy, xy), from the
  // structure tensor of the 3 x 3 luma around it (four diagonal gradient pairs, as the reference's gray mode), with a
  // Wiener shrinkage of its strength against the luma noise nv (variance, 0..1 units).
  function kernelRow(L, w, h, y, nv, out) {
    const ra = Math.max(0, y - 1) * w,
      rb = y * w,
      rc = Math.min(h - 1, y + 1) * w;
    const invShrink = P.kShrink / P.sigma,
      invStretch = 1 / (P.kStretch * P.sigma),
      invBase = 1 / P.sigma,
      invBlur = 1 / (P.sigma * P.kDenoise),
      Dth = P.Dth,
      iDtr = 1 / P.Dtr;
    const tnv = 2 * nv; // a difference of two pixels
    for (let x = 0; x < w; x++) {
      const xa = x > 0 ? x - 1 : 0,
        xc = x < w - 1 ? x + 1 : w - 1;
      const l00 = L[ra + xa],
        l01 = L[ra + x],
        l02 = L[ra + xc],
        l10 = L[rb + xa],
        l11 = L[rb + x],
        l12 = L[rb + xc],
        l20 = L[rc + xa],
        l21 = L[rc + x],
        l22 = L[rc + xc];
      let a = l01 - l10,
        b = l11 - l00,
        nn = a * a,
        ss = b * b,
        ns = a * b;
      a = l02 - l11;
      b = l12 - l01;
      nn += a * a;
      ss += b * b;
      ns += a * b;
      a = l11 - l20;
      b = l21 - l10;
      nn += a * a;
      ss += b * b;
      ns += a * b;
      a = l12 - l21;
      b = l22 - l11;
      nn += a * a;
      ss += b * b;
      ns += a * b;
      nn *= 0.25;
      ss *= 0.25;
      ns *= 0.25;
      const tr = nn + ss,
        txx = 0.5 * tr + ns,
        tyy = 0.5 * tr - ns,
        txy = 0.5 * (ss - nn);
      const del = txx - tyy,
        gap = Math.sqrt(del * del + 4 * txy * txy);
      let l1 = Math.max(0, 0.5 * (tr + gap));
      const l2 = Math.max(0, 0.5 * (tr - gap));
      let e1x = 1,
        e1y = 0;
      if (gap > 0) {
        let dx, dy;
        if (del >= 0) {
          dx = gap + del;
          dy = 2 * txy;
        } else {
          dx = 2 * txy;
          dy = gap - del;
        }
        const m = Math.sqrt(dx * dx + dy * dy);
        e1x = dx / m;
        e1y = dy / m;
      }
      const s1 = Math.sqrt(l1),
        s2 = Math.sqrt(l2),
        coh = (s1 - s2) / (s1 + s2 + 1e-6);
      if (l1 > 0) l1 *= l1 / (l1 + tnv);
      const str = Math.sqrt(l1);
      // the floor on strength: the local standard deviation, shrunk against the noise
      const m9 = (l00 + l01 + l02 + l10 + l11 + l12 + l20 + l21 + l22) / 9;
      const v9 = Math.max(0, (l00 * l00 + l01 * l01 + l02 * l02 + l10 * l10 + l11 * l11 + l12 * l12 + l20 * l20 + l21 * l21 + l22 * l22) / 9 - m9 * m9);
      const sig = v9 > 0 ? Math.sqrt((v9 * v9) / (v9 + nv)) : 0,
        bs = Math.max(str, sig);
      let tb = 1 - iDtr * (bs - Dth);
      tb = tb < 0 ? 0 : tb > 1 ? 1 : tb;
      const tsh = Math.min(coh, 5 * str),
        k1a = invBase + (invShrink - invBase) * tsh,
        k2a = invBase + (invStretch - invBase) * coh;
      const k1 = k1a + (invBlur - k1a) * tb,
        k2 = k2a + (invBlur - k2a) * tb,
        q1 = k1 * k1,
        q2 = k2 * k2,
        e2x = -e1y,
        e2y = e1x;
      const o = x * 3;
      out[o] = q1 * e1x * e1x + q2 * e2x * e2x;
      out[o + 1] = q1 * e1y * e1y + q2 * e2y * e2y;
      out[o + 2] = q1 * e1x * e1y + q2 * e2x * e2y;
    }
  }
  // the kernel rows of one frame, computed as the bands come to them and dropped once passed
  function KernelCache(fr, w, h, nv) {
    this.fr = fr;
    this.w = w;
    this.h = h;
    this.nv = nv;
    this.rows = new Map();
    this.L = new Map();
  }
  KernelCache.prototype.luma = function (y) {
    let r = this.L.get(y);
    if (r) return r;
    const w = this.w,
      rgb = this.fr.rgb,
      o = y * w * 3;
    r = new Float32Array(w);
    for (let x = 0, j = o; x < w; x++, j += 3) r[x] = (0.299 * rgb[j] + 0.587 * rgb[j + 1] + 0.114 * rgb[j + 2]) / 255;
    this.L.set(y, r);
    return r;
  };
  KernelCache.prototype.span = function (y0, y1) {
    // make rows y0 .. y1 - 1 ready; drop those above y0
    for (const k of this.rows.keys()) if (k < y0) this.rows.delete(k);
    for (const k of this.L.keys()) if (k < y0 - 1) this.L.delete(k);
    const w = this.w,
      h = this.h,
      tmp = new Float32Array(w * 3);
    for (let y = y0; y < y1; y++) {
      if (this.rows.has(y)) continue;
      const a = this.luma(Math.max(0, y - 1)),
        b = this.luma(y),
        c = this.luma(Math.min(h - 1, y + 1));
      tmp.set(a, 0);
      tmp.set(b, w);
      tmp.set(c, 2 * w);
      const out = new Float32Array(w * 3);
      kernelRow(tmp, w, 3, 1, this.nv, out);
      this.rows.set(y, out);
    }
  };

  // ---- robustness ------------------------------------------------------------------------------------------------
  // 3 x 3 local statistics of a frame on its own grid, a row at a time: per pixel the mean of each channel (with the
  // frame's gain) and the mean of the three channel variances. As in the reference code, a frame's statistics are
  // computed where it was sampled and then interpolated to where the reference needs them: warping the pixels first
  // would average away fine (aliased) texture and make the frame look flat where it is not.
  function StatCache(rgb, w, h, g) {
    this.rgb = rgb;
    this.w = w;
    this.h = h;
    this.g = g || [1, 1, 1];
    this.rows = new Map();
  }
  StatCache.prototype.row = function (y) {
    let o = this.rows.get(y);
    if (o) return o;
    const w = this.w,
      h = this.h,
      rgb = this.rgb,
      g = this.g,
      gm = (g[0] * g[0] + g[1] * g[1] + g[2] * g[2]) / 3,
      ys = [Math.max(0, y - 1) * w, y * w, Math.min(h - 1, y + 1) * w];
    o = new Float32Array(w * 4);
    for (let x = 0; x < w; x++) {
      const xs = [x > 0 ? x - 1 : 0, x, x < w - 1 ? x + 1 : w - 1];
      let m0 = 0,
        m1 = 0,
        m2 = 0,
        q = 0;
      for (let j = 0; j < 3; j++)
        for (let i = 0; i < 3; i++) {
          const k = (ys[j] + xs[i]) * 3,
            r = rgb[k],
            gg = rgb[k + 1],
            b = rgb[k + 2];
          m0 += r;
          m1 += gg;
          m2 += b;
          q += r * r + gg * gg + b * b;
        }
      m0 /= 9;
      m1 /= 9;
      m2 /= 9;
      o[x * 4] = m0 * g[0];
      o[x * 4 + 1] = m1 * g[1];
      o[x * 4 + 2] = m2 * g[2];
      o[x * 4 + 3] = Math.max(0, q / 27 - (m0 * m0 + m1 * m1 + m2 * m2) / 3) * gm;
    }
    this.rows.set(y, o);
    return o;
  };
  StatCache.prototype.drop = function (y0) {
    for (const k of this.rows.keys()) if (k < y0) this.rows.delete(k);
  };
  // the statistics at frame position (u, v), bilinear; false outside the frame
  StatCache.prototype.at = function (u, v, out) {
    const w = this.w,
      h = this.h;
    if (u < 0 || v < 0 || u > w - 1 || v > h - 1) return false;
    let x0 = u | 0,
      y0 = v | 0;
    if (x0 > w - 2) x0 = w - 2;
    if (y0 > h - 2) y0 = h - 2;
    if (x0 < 0) x0 = 0;
    if (y0 < 0) y0 = 0;
    const fx = u - x0,
      fy = v - y0,
      A = this.row(y0),
      B = h > 1 ? this.row(y0 + 1) : A,
      i = x0 * 4,
      j = w > 1 ? i + 4 : i;
    for (let c = 0; c < 4; c++) {
      const p = A[i + c] + (A[j + c] - A[i + c]) * fx,
        q = B[i + c] + (B[j + c] - B[i + c]) * fx;
      out[c] = p + (q - p) * fy;
    }
    return true;
  };
  // the noise of the 3 x 3-mean difference between this frame and the reference, per channel and brightness bin of
  // the reference, as a variance (8-bit units squared): from the median absolute difference over a sample of rows, so
  // that moving things and edges barely count
  // Also corrects the frame's gain (fs.g) first: js/stack.js takes it from mean colours, which a bright subject in one
  // frame pulls; here it is the median ratio of local means over pixels that are flat in both.
  function diffNoise(rs, fs, map, w, h) {
    const NB = K.NB,
      st = new Float32Array(4),
      pt = [0, 0],
      bins = Array.from({ length: NB * 3 }, () => /** @type {number[]} */ ([])),
      all = /** @type {number[][]} */ ([[], [], []]);
    const step = Math.max(2, Math.round(Math.sqrt((w * h) / 60000))),
      rat = /** @type {number[][]} */ ([[], [], []]); // about 60000 samples
    for (let y = 1; y < h - 1; y += step) {
      const R = rs.row(y);
      for (let x = 1 + (y % step); x < w - 1; x += step) {
        map(x, y, pt);
        if (!fs.at(pt[0], pt[1], st) || R[x * 4 + 3] > 400 || st[3] > 400) continue;
        for (let c = 0; c < 3; c++) if (R[x * 4 + c] > 12 && st[c] > 12 && R[x * 4 + c] < 245 && st[c] < 245) rat[c].push(R[x * 4 + c] / st[c]);
      }
      rs.drop(y - 2);
      fs.drop(pt[1] - 40);
    }
    rs.rows.clear();
    fs.rows.clear();
    const g = fs.g.slice();
    for (let c = 0; c < 3; c++)
      if (rat[c].length > 500) {
        const z = Float64Array.from(rat[c]).sort(),
          k = z[z.length >> 1];
        if (k > 0.8 && k < 1.25) g[c] *= k;
      }
    fs.g = g;
    for (let y = 1; y < h - 1; y += step) {
      const R = rs.row(y);
      for (let x = 1 + (y % step); x < w - 1; x += step) {
        map(x, y, pt);
        if (!fs.at(pt[0], pt[1], st)) continue;
        const b = Math.min(NB - 1, (((0.299 * R[x * 4] + 0.587 * R[x * 4 + 1] + 0.114 * R[x * 4 + 2]) * NB) / 256) | 0);
        for (let c = 0; c < 3; c++) {
          const d = Math.abs(R[x * 4 + c] - st[c]);
          bins[b * 3 + c].push(d);
          all[c].push(d);
        }
      }
      rs.drop(y - 2);
      fs.drop(pt[1] - 40);
    }
    rs.rows.clear();
    fs.rows.clear();
    const med = a => {
      if (!a.length) return 0;
      const z = Float64Array.from(a).sort();
      return z[z.length >> 1];
    };
    const gl = all.map(a => Math.max(0.25, 1.4826 * med(a))),
      out = new Float32Array(NB * 3);
    for (let b = 0; b < NB; b++)
      for (let c = 0; c < 3; c++) {
        const a = bins[b * 3 + c],
          s = a.length >= 150 ? Math.max(0.25, 1.4826 * med(a)) : gl[c];
        out[b * 3 + c] = s * s;
      }
    return out;
  }
  // r for reference rows a .. b - 1 (w x (b - a), 0..1): how far the frame may be trusted there. nvb: diffNoise's.
  function robustBand(rs, fs, map, w, h, a, b, nvb, out) {
    const NB = K.NB,
      st = new Float32Array(4),
      pt = [0, 0];
    // raw r over rows a - 2 .. b + 1 (what the 5 x 5 dilation needs)
    const ra = Math.max(0, a - 2),
      rb = Math.min(h, b + 2),
      raw = new Float32Array((rb - ra) * w),
      T = P.rNoise,
      M = (P.rMult * Math.LN2) / 3;
    for (let y = ra; y < rb; y++) {
      const R = rs.row(y);
      for (let x = 0; x < w; x++) {
        map(x, y, pt);
        if (!fs.at(pt[0], pt[1], st)) continue; // 0: not covered
        const q = x * 4,
          bo = Math.min(NB - 1, (((0.299 * R[q] + 0.587 * R[q + 1] + 0.114 * R[q + 2]) * NB) / 256) | 0) * 3,
          lt = (2 / 9) * Math.min(R[q + 3], st[3]);
        let d = 0;
        for (let c = 0; c < 3; c++) {
          const nv = nvb[bo + c],
            e = R[q + c] - st[c];
          d += Math.max(0, e * e - T * nv) / Math.max(nv, lt);
        }
        raw[(y - ra) * w + x] = Math.exp(-M * d);
      }
    }
    // soft 5 x 5 dilation of the rejection (as the reference's soft_dilation)
    for (let y = a; y < b; y++)
      for (let x = 0; x < w; x++) {
        let rej = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const yy = Math.min(rb - 1, Math.max(ra, y + dy)) - ra;
          for (let dx = -2; dx <= 2; dx++) rej += 1 - raw[yy * w + Math.min(w - 1, Math.max(0, x + dx))];
        }
        const v = 1 - (rej - 0.2) * 0.5;
        out[(y - a) * w + x] = v < 0 ? 0 : v > 1 ? 1 : v;
      }
  }

  // ---- accumulation, in JavaScript ---------------------------------------------------------------------------------
  // band: { Y0, Y1, a, b } output rows Y0 .. Y1 - 1, reference rows a .. b - 1; F: per frame { fr, map, kc, r (rows a .. b - 1), boost }
  function accumulateCPU(F, w, h, s, OW, band, num, den) {
    const { Y0, Y1, a, b } = band,
      pt = [0, 0];
    for (let k = 0; k < F.length; k++) {
      const { fr, map, kc, r, pm } = F[k],
        rgb = fr.rgb,
        g = fr._g,
        g0 = g[0],
        g1 = g[1],
        g2 = g[2],
        rows = kc.rows;
      for (let Y = Y0; Y < Y1; Y++) {
        const v = (Y + 0.5) / s - 0.5,
          vy = Math.min(h - 1, Math.max(0, v));
        let ry = Math.min(b - 2, Math.max(a, vy | 0));
        const fy = Math.min(1, Math.max(0, vy - ry));
        if (b - a < 2) ry = a;
        for (let X = 0; X < OW; X++) {
          const u = (X + 0.5) / s - 0.5,
            ux = Math.min(w - 1, Math.max(0, u));
          let rx = Math.min(w - 2, ux | 0);
          const fx = ux - rx;
          let rob = 1,
            pmul = 1;
          if (r) {
            // bilinear robustness (reference rows a .. b - 1)
            const i = (ry - a) * w + rx,
              j = b - a > 1 ? i + w : i;
            rob = (r[i] * (1 - fx) + r[i + 1] * fx) * (1 - fy) + (r[j] * (1 - fx) + r[j + 1] * fx) * fy;
            if (rob < 0.02) continue;
          } else if (pm) pmul = pm[(Math.min(b - 1, Math.max(a, Math.round(vy))) - a) * w + Math.min(w - 1, Math.round(ux))];
          map(u, v, pt);
          const pu = pt[0],
            pv = pt[1];
          if (pu < -0.5 || pv < -0.5 || pu > w - 0.5 || pv > h - 0.5) continue;
          const cx = Math.round(pu),
            cy = Math.round(pv),
            kr = rows.get(Math.min(h - 1, Math.max(0, cy)));
          if (!kr) continue;
          const ko = Math.min(w - 1, Math.max(0, cx)) * 3,
            pxx = kr[ko] * pmul,
            pyy = kr[ko + 1] * pmul,
            pxy = kr[ko + 2] * pmul;
          let n0 = 0,
            n1 = 0,
            n2 = 0,
            dn = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const jy = cy + dy;
            if (jy < 0 || jy >= h) continue;
            const ey = jy - pv,
              ro = jy * w;
            for (let dx = -1; dx <= 1; dx++) {
              const jx = cx + dx;
              if (jx < 0 || jx >= w) continue;
              const ex = jx - pu;
              const q = pxx * ex * ex + 2 * pxy * ex * ey + pyy * ey * ey;
              if (q > 40) continue;
              const wt = rob * Math.exp(-LN2H * q),
                i = (ro + jx) * 3;
              n0 += wt * rgb[i];
              n1 += wt * rgb[i + 1];
              n2 += wt * rgb[i + 2];
              dn += wt;
            }
          }
          const o = (Y - Y0) * OW + X;
          num[o * 3] += n0 * g0;
          num[o * 3 + 1] += n1 * g1;
          num[o * 3 + 2] += n2 * g2;
          den[o] += dn;
        }
      }
    }
  }

  Object.assign(K._sr, { blur5, localFlow, makeMap, lumaPlane, kernelRow, robustBand, diffNoise, StatCache });
  // ---- the job -----------------------------------------------------------------------------------------------------
  K.Job.prototype.superres = async function (o, prog) {
    o = o || {};
    prog = prog || (() => {});
    const s = Math.min(3, Math.max(1, +o.scale || 2)),
      w = this.w,
      h = this.h,
      Fr = this.frames;
    const { ri, ref, T, use, cx, cy, report, t0 } = this.prepare(o, prog, 'superres');
    const OW = Math.max(1, Math.floor(w * s)),
      OH = Math.max(1, Math.floor(h * s)),
      N = use.length;
    report.scale = s;
    report.out_width = OW;
    report.out_height = OH;
    const tm = { align: Date.now() - t0 };
    // the noise: per pixel (for the kernels) and of the 3 x 3-mean difference against each frame (for robustness)
    const n8 = K.noiseOf(
        (x, y) => {
          const i = (y * w + x) * 3,
            r = ref.rgb;
          return 0.299 * r[i] + 0.587 * r[i + 1] + 0.114 * r[i + 2];
        },
        w,
        h,
      ),
      nv = (n8 / 255) * (n8 / 255);
    report.noise_before = +n8.toFixed(3);
    // local alignment, one frame at a time against the reference's luma
    let t1 = Date.now();
    const refS = new StatCache(ref.rgb, w, h),
      Lr = blur5(lumaPlane(ref.rgb, w * h, [1, 1, 1]), w, h),
      F = [];
    for (let k = 0; k < N; k++) {
      const i = use[k],
        fr = Fr[i],
        t = T[i];
      fr._g = t.g;
      if (i === ri) {
        F.push({ i, fr, t, map: makeMap(t, null, cx, cy), fl: null });
        continue;
      }
      const Lf = blur5(lumaPlane(fr.rgb, w * h, t.g), w, h),
        fl = localFlow(Lr, Lf, w, h, t, cx, cy);
      F.push({ i, fr, t, map: makeMap(t, fl, cx, cy), fl, keep: 0, n: 0, sc: new StatCache(fr.rgb, w, h, t.g) });
      const f = F[F.length - 1];
      f.nvb = diffNoise(refS, f.sc, f.map, w, h);
      fr._g = f.sc.g;
      report.frames[i].gain = f.sc.g.map(v => +v.toFixed(4));
      Object.assign(report.frames[i], { local_shift_px_median: +fl.med.toFixed(3), local_shift_px_max: +fl.max.toFixed(3), flat_tiles: +fl.weak.toFixed(3) });
      prog({ stage: 'refine', done: k, of: N - 1 });
    }
    tm.refine = Date.now() - t1;
    const frameT = Math.min(4, 0.5 * (N - 1)),
      sigma0 = P.sigma;
    P.sigma = sigma0 * Math.min(1.4, Math.max(1, Math.pow(8 / N, 0.25)));
    report.kernel_sigma = +P.sigma.toFixed(3);
    for (const f of F) f.kc = new KernelCache(f.fr, w, h, nv);
    /** @type {any} */
    let backend = null;
    if (o.gpu !== false && K.srGPU)
      try {
        backend = K.srGPU({ w, h, OW, N, cx, cy, nv });
      } catch (e) {
        report.gpu_error = String((e && e.message) || e);
      }
    const tif = new K.TiffWriter(OW, OH, { software: 'Vignette (super-resolution ' + s + 'x)' }),
      keep = o.keepPx ? new Uint16Array(OW * OH * 3) : null;
    const BH = backend ? backend.band : P.band,
      num = new Float32Array(BH * OW * 3),
      den = new Float32Array(BH * OW),
      o16 = new Uint16Array(BH * OW * 3),
      pt = [0, 0];
    let tAcc = 0,
      tPrep = 0,
      low = 0;
    try {
      for (let Y0 = 0; Y0 < OH; Y0 += BH) {
        const Y1 = Math.min(OH, Y0 + BH),
          v0 = (Y0 + 0.5) / s - 0.5,
          v1 = (Y1 - 0.5) / s - 0.5;
        const a = Math.max(0, Math.floor(v0)),
          b = Math.min(h, Math.max(a + 1, Math.ceil(v1) + 1)),
          band = { Y0, Y1, a, b };
        t1 = Date.now();
        let done = false;
        for (const f of F) {
          // the frame rows the band reaches: map its corners, allow for the local shifts
          let lo = Infinity,
            hi = -Infinity;
          for (const yy of [Math.max(0, v0), Math.min(h - 1, v1)])
            for (const xx of [0, (w - 1) / 2, w - 1]) {
              f.map(xx, yy, pt);
              lo = Math.min(lo, pt[1]);
              hi = Math.max(hi, pt[1]);
            }
          const m = (f.fl ? f.fl.max : 0) + 2;
          f.span = [Math.max(0, Math.floor(lo - m)), Math.min(h, Math.ceil(hi + m) + 1)];
        }
        num.fill(0);
        den.fill(0);
        if (backend) {
          try {
            const g = backend.run(F, s, band, num, den, frameT);
            for (let k = 1; k < F.length; k++) {
              F[k].keep += g.keep[k];
              F[k].n += (b - a) * w;
            }
            low += g.low;
            done = true;
          } catch (e) {
            report.gpu_error = String((e && e.message) || e);
            backend.free();
            backend = null;
          }
        }
        if (!done) {
          const acc = new Float32Array((b - a) * w);
          refS.drop(a - 4);
          for (const f of F)
            if (f.i !== ri) {
              f.sc.drop(f.span[0] - 6);
              f.r = new Float32Array((b - a) * w);
              robustBand(refS, f.sc, f.map, w, h, a, b, f.nvb, f.r);
              for (let j = 0; j < acc.length; j++) {
                acc[j] += f.r[j];
                f.keep += f.r[j];
              }
              f.n += acc.length;
            }
          // the reference's kernel is widened where fewer than frameT other frames agree
          const pm = new Float32Array(acc.length);
          for (let j = 0; j < acc.length; j++) {
            const lo = acc[j] < frameT;
            pm[j] = lo ? 1 / P.refBoost : 1;
            if (lo) low++;
          }
          F[0].pm = pm;
          for (const f of F) f.kc.span(f.span[0], f.span[1]);
          tPrep += Date.now() - t1;
          t1 = Date.now();
          accumulateCPU(F, w, h, s, OW, band, num, den);
        }
        tAcc += Date.now() - t1;
        const n = (Y1 - Y0) * OW;
        for (let i = 0; i < n; i++) {
          let r0, g0, b0;
          if (den[i] > 1e-8) {
            const k = 257 / den[i];
            r0 = num[i * 3] * k;
            g0 = num[i * 3 + 1] * k;
            b0 = num[i * 3 + 2] * k;
          } else {
            const X = i % OW,
              Y = Y0 + ((i / OW) | 0),
              u = Math.min(w - 1.001, Math.max(0, (X + 0.5) / s - 0.5)),
              v = Math.min(h - 1.001, Math.max(0, (Y + 0.5) / s - 0.5)),
              x0 = u | 0,
              y0 = v | 0,
              fx = u - x0,
              fy = v - y0,
              q = (y0 * w + x0) * 3,
              R = ref.rgb;
            const c3 = c => {
              const p = R[q + c] + (R[q + 3 + c] - R[q + c]) * fx,
                z = R[q + w * 3 + c] + (R[q + w * 3 + 3 + c] - R[q + w * 3 + c]) * fx;
              return (p + (z - p) * fy) * 257;
            };
            r0 = c3(0);
            g0 = c3(1);
            b0 = c3(2);
          }
          o16[i * 3] = r0 < 0 ? 0 : r0 > 65535 ? 65535 : (r0 + 0.5) | 0;
          o16[i * 3 + 1] = g0 < 0 ? 0 : g0 > 65535 ? 65535 : (g0 + 0.5) | 0;
          o16[i * 3 + 2] = b0 < 0 ? 0 : b0 > 65535 ? 65535 : (b0 + 0.5) | 0;
        }
        if (keep) keep.set(o16.subarray(0, n * 3), Y0 * OW * 3);
        await tif.add(o16, Y1 - Y0);
        prog({ stage: 'merge', done: Y1, of: OH });
      }
    } finally {
      if (backend) backend.free();
      P.sigma = sigma0;
    }
    report.backend = backend ? 'webgl2' : 'js';
    for (const f of F) if (f.i !== ri) report.frames[f.i].kept = +(f.keep / Math.max(1, f.n)).toFixed(3);
    report.reference_only = +(low / (w * h)).toFixed(3);
    prog({ stage: 'save' });
    const out = tif.finish();
    tm.prepare = tPrep;
    tm.accumulate = tAcc;
    report.timing_ms = tm;
    report.ms = Date.now() - t0;
    for (const fr of Fr) fr._g = null;
    return { tif: out, w: OW, h: OH, report, px: keep, maps: o.keepPx ? F.map(f => ({ i: f.i, map: f.map })) : undefined };
  };

  // ---- robustness and accumulation, in WebGL2 ----------------------------------------------------------------------
  // The same arithmetic as robustBand and accumulateCPU, a band at a time: each frame's rows that the band reaches go up
  // as layers of an RGB8 array texture (layer 0 the reference), with their tile shifts (RG32F) and a small RGBA32F table
  // of per-frame numbers (affine, gain, rows, noise per brightness). Four passes: raw robustness per frame (local
  // statistics of reference and frame, the frame's taken on its own grid and interpolated), its soft dilation, 8 x 8
  // block sums of it for the report, and the accumulation (kernels built from the 3 x 3 luma around the nearest frame
  // pixel; every frame in one draw). Needs EXT_color_buffer_float; null where there is no such context.
  const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray; precision highp sampler2D;
uniform sampler2DArray uFr, uFl, uR; uniform sampler2D uPar;
uniform int uN, uW, uH; uniform float uCx, uCy, uTS;
out vec4 o;
// per frame k: 0 affine (a00 a01 a10 a11), 1 (tx ty tiles-x tiles-y), 2 gain, 3 (first row, rows), 4..9 noise variance per brightness bin and channel
vec4 par(int k, int i) { return texelFetch(uPar, ivec2(i, k), 0); }
vec3 px(int k, int x, int y) { vec4 r = par(k, 3); return texelFetch(uFr, ivec3(clamp(x, 0, uW - 1), clamp(y - int(r.x), 0, int(r.y) - 1), k), 0).rgb * 255.0; }
vec2 mapTo(int k, float u, float v) {
  vec4 A = par(k, 0), B = par(k, 1); float X = u - uCx, Y = v - uCy;
  vec2 p = vec2(A.x * X + A.y * Y + B.x + uCx, A.z * X + A.w * Y + B.y + uCy);
  int nx = int(B.z), ny = int(B.w);
  float gx = clamp((u + 0.5) / uTS - 0.5, 0.0, float(nx - 1)), gy = clamp((v + 0.5) / uTS - 0.5, 0.0, float(ny - 1));
  int x0 = min(int(gx), max(0, nx - 2)), y0 = min(int(gy), max(0, ny - 2)), x1 = min(nx - 1, x0 + 1), y1 = min(ny - 1, y0 + 1);
  float tx = nx > 1 ? gx - float(x0) : 0.0, ty = ny > 1 ? gy - float(y0) : 0.0;
  return p + mix(mix(texelFetch(uFl, ivec3(x0, y0, k), 0).rg, texelFetch(uFl, ivec3(x1, y0, k), 0).rg, tx), mix(texelFetch(uFl, ivec3(x0, y1, k), 0).rg, texelFetch(uFl, ivec3(x1, y1, k), 0).rg, tx), ty);
}
`;
  const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
  // raw robustness of frame uK at reference rows uRa + fragment row
  const FS_ROBUST =
    HEAD +
    `
uniform int uK, uRa; uniform float uM, uT;
vec4 st(int k, int x, int y) {   // 3 x 3 means (with the frame's gain) and the mean channel variance
  vec3 m = vec3(0.0); float q = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { vec3 c = px(k, clamp(x + i, 0, uW - 1), clamp(y + j, 0, uH - 1)); m += c; q += dot(c, c); }
  m /= 9.0; vec3 g = par(k, 2).rgb;
  return vec4(m * g, max(0.0, q / 27.0 - dot(m, m) / 3.0) * dot(g, g) / 3.0);
}
void main() {
  int x = int(gl_FragCoord.x), y = uRa + int(gl_FragCoord.y);
  float w = float(uW), h = float(uH);
  vec2 p = mapTo(uK, float(x), float(y));
  if (p.x < 0.0 || p.y < 0.0 || p.x > w - 1.0 || p.y > h - 1.0) { o = vec4(0.0); return; }
  int x0 = min(int(p.x), uW - 2), y0 = min(int(p.y), uH - 2); x0 = max(x0, 0); y0 = max(y0, 0);
  float fx = p.x - float(x0), fy = p.y - float(y0);
  vec4 F = mix(mix(st(uK, x0, y0), st(uK, x0 + 1, y0), fx), mix(st(uK, x0, y0 + 1), st(uK, x0 + 1, y0 + 1), fx), fy);
  vec4 R = st(0, x, y);
  int bin = min(7, max(0, int((0.299 * R.r + 0.587 * R.g + 0.114 * R.b) * 8.0 / 256.0)));
  float lt = (2.0 / 9.0) * min(R.a, F.a), d = 0.0;
  for (int c = 0; c < 3; c++) { int i = bin * 3 + c; float nv = par(uK, 4 + i / 4)[i % 4], e = R[c] - F[c]; d += max(0.0, e * e - uT * nv) / max(nv, lt); }
  o = vec4(exp(-uM * d), 0.0, 0.0, 1.0);
}`;
  // soft 5 x 5 dilation of the rejection of frame uK (raw rows uRa .. uRb - 1) for reference rows uA + fragment row
  const FS_DILATE =
    HEAD +
    `
uniform int uK, uA, uRa, uRb;
void main() {
  int x = int(gl_FragCoord.x), y = uA + int(gl_FragCoord.y); float rej = 0.0;
  for (int dy = -2; dy <= 2; dy++) { int yy = clamp(y + dy, uRa, uRb - 1) - uRa; for (int dx = -2; dx <= 2; dx++) rej += 1.0 - texelFetch(uR, ivec3(clamp(x + dx, 0, uW - 1), yy, uK), 0).r; }
  o = vec4(clamp(1.0 - (rej - 0.2) * 0.5, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;
  // 8 x 8 block sums of each frame's robustness (layer 0: how many pixels have fewer than uFT frames agreeing)
  const FS_SUMS =
    HEAD +
    `
uniform int uBW, uRows; uniform float uFT;
void main() {
  int fx = int(gl_FragCoord.x), k = fx / uBW, bx = (fx - k * uBW) * 8, by = int(gl_FragCoord.y) * 8; float s = 0.0;
  for (int j = 0; j < 8; j++) for (int i = 0; i < 8; i++) {
    int x = bx + i, y = by + j; if (x >= uW || y >= uRows) continue;
    if (k > 0) s += texelFetch(uR, ivec3(x, y, k), 0).r;
    else { float a = 0.0; for (int q = 1; q < 16; q++) { if (q >= uN) break; a += texelFetch(uR, ivec3(x, y, q), 0).r; } if (a < uFT) s += 1.0; }
  }
  o = vec4(s, 0.0, 0.0, 1.0);
}`;
  const FS_ACC =
    HEAD +
    `
uniform int uA, uB, uY0, uX0; uniform float uS, uFT, uBoost;
uniform vec4 uK1;   // 1/sigma_shrink, 1/sigma_stretch, 1/sigma_base, 1/sigma_blur
uniform vec3 uK2;   // D_th, 1/D_tr, luma noise variance
float lu(int k, int x, int y) { vec3 c = px(k, clamp(x, 0, uW - 1), clamp(y, 0, uH - 1)); return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255.0; }
vec3 kern(int k, int x, int y) {
  float l00 = lu(k, x - 1, y - 1), l01 = lu(k, x, y - 1), l02 = lu(k, x + 1, y - 1), l10 = lu(k, x - 1, y), l11 = lu(k, x, y), l12 = lu(k, x + 1, y), l20 = lu(k, x - 1, y + 1), l21 = lu(k, x, y + 1), l22 = lu(k, x + 1, y + 1);
  float a = l01 - l10, b = l11 - l00, nn = a * a, ss = b * b, ns = a * b;
  a = l02 - l11; b = l12 - l01; nn += a * a; ss += b * b; ns += a * b;
  a = l11 - l20; b = l21 - l10; nn += a * a; ss += b * b; ns += a * b;
  a = l12 - l21; b = l22 - l11; nn += a * a; ss += b * b; ns += a * b;
  nn *= 0.25; ss *= 0.25; ns *= 0.25;
  float tr = nn + ss, txx = 0.5 * tr + ns, tyy = 0.5 * tr - ns, txy = 0.5 * (ss - nn), del = txx - tyy, gap = sqrt(del * del + 4.0 * txy * txy);
  float l1 = max(0.0, 0.5 * (tr + gap)), l2 = max(0.0, 0.5 * (tr - gap));
  vec2 e1 = vec2(1.0, 0.0);
  if (gap > 0.0) e1 = normalize(del >= 0.0 ? vec2(gap + del, 2.0 * txy) : vec2(2.0 * txy, gap - del));
  float s1 = sqrt(l1), s2 = sqrt(l2), coh = (s1 - s2) / (s1 + s2 + 1e-6);
  if (l1 > 0.0) l1 *= l1 / (l1 + 2.0 * uK2.z);
  float str = sqrt(l1);
  float m9 = (l00 + l01 + l02 + l10 + l11 + l12 + l20 + l21 + l22) / 9.0;
  float v9 = max(0.0, (l00 * l00 + l01 * l01 + l02 * l02 + l10 * l10 + l11 * l11 + l12 * l12 + l20 * l20 + l21 * l21 + l22 * l22) / 9.0 - m9 * m9);
  float sg = v9 > 0.0 ? sqrt(v9 * v9 / (v9 + uK2.z)) : 0.0, bs = max(str, sg);
  float tb = clamp(1.0 - uK2.y * (bs - uK2.x), 0.0, 1.0), tsh = min(coh, 5.0 * str);
  float k1a = uK1.z + (uK1.x - uK1.z) * tsh, k2a = uK1.z + (uK1.y - uK1.z) * coh;
  float k1 = k1a + (uK1.w - k1a) * tb, k2 = k2a + (uK1.w - k2a) * tb, q1 = k1 * k1, q2 = k2 * k2;
  vec2 e2 = vec2(-e1.y, e1.x);
  return vec3(q1 * e1.x * e1.x + q2 * e2.x * e2.x, q1 * e1.y * e1.y + q2 * e2.y * e2.y, q1 * e1.x * e1.y + q2 * e2.x * e2.y);
}
void main() {
  int X = int(gl_FragCoord.x) + uX0, Y = int(gl_FragCoord.y) + uY0;
  float w = float(uW), h = float(uH), u = (float(X) + 0.5) / uS - 0.5, v = (float(Y) + 0.5) / uS - 0.5;
  float vy = clamp(v, 0.0, h - 1.0); int ry = min(uB - 2, max(uA, int(floor(vy)))); float fy = clamp(vy - float(ry), 0.0, 1.0);
  if (uB - uA < 2) ry = uA;
  float ux = clamp(u, 0.0, w - 1.0); int rx = min(uW - 2, int(floor(ux))); float fx = ux - float(rx);
  vec4 acc = vec4(0.0);
  for (int k = 0; k < 16; k++) {
    if (k >= uN) break;
    float rob = 1.0, pm = 1.0;
    if (k > 0) {
      int y1 = uB - uA > 1 ? ry + 1 - uA : ry - uA;
      float r00 = texelFetch(uR, ivec3(rx, ry - uA, k), 0).r, r01 = texelFetch(uR, ivec3(rx + 1, ry - uA, k), 0).r, r10 = texelFetch(uR, ivec3(rx, y1, k), 0).r, r11 = texelFetch(uR, ivec3(rx + 1, y1, k), 0).r;
      rob = (r00 * (1.0 - fx) + r01 * fx) * (1.0 - fy) + (r10 * (1.0 - fx) + r11 * fx) * fy;
      if (rob < 0.02) continue;
    } else {   // the reference: its kernel widened where fewer than uFT other frames agree
      int nx = min(uW - 1, int(floor(ux + 0.5))), ny = clamp(int(floor(vy + 0.5)), uA, uB - 1) - uA; float a = 0.0;
      for (int q = 1; q < 16; q++) { if (q >= uN) break; a += texelFetch(uR, ivec3(nx, ny, q), 0).r; }
      if (a < uFT) pm = 1.0 / uBoost;
    }
    vec2 p = mapTo(k, u, v); float pu = p.x, pv = p.y;
    if (pu < -0.5 || pv < -0.5 || pu > w - 0.5 || pv > h - 0.5) continue;
    int cx = int(floor(pu + 0.5)), cy = int(floor(pv + 0.5));
    vec3 P = kern(k, clamp(cx, 0, uW - 1), clamp(cy, 0, uH - 1)) * pm;
    vec4 a = vec4(0.0);
    for (int dy = -1; dy <= 1; dy++) {
      int jy = cy + dy; if (jy < 0 || jy >= uH) continue; float ey = float(jy) - pv;
      for (int dx = -1; dx <= 1; dx++) {
        int jx = cx + dx; if (jx < 0 || jx >= uW) continue; float ex = float(jx) - pu;
        float qq = P.x * ex * ex + 2.0 * P.z * ex * ey + P.y * ey * ey; if (qq > 40.0) continue;
        float wt = rob * exp(-0.34657359 * qq);
        a += vec4(wt * px(k, jx, jy), wt);
      }
    }
    acc += vec4(a.rgb * par(k, 2).rgb, a.a);
  }
  o = acc;
}`;
  K.srGPU = function (c) {
    const { w, h, OW, N, cx, cy, nv } = c;
    if (N > 16 || typeof OffscreenCanvas === 'undefined') return null;
    const cv = new OffscreenCanvas(1, 1),
      gl = cv.getContext('webgl2', { antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;
    const maxT = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (w > maxT || gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) < N) return null;
    const sh = (t, src) => {
      const x = /** @type {WebGLShader} */ (gl.createShader(t)); // null only when the context is lost
      gl.shaderSource(x, src);
      gl.compileShader(x);
      if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error('super-resolution shader: ' + gl.getShaderInfoLog(x));
      return x;
    };
    const vs = sh(gl.VERTEX_SHADER, VS);
    const prog = fs => {
      const pr = gl.createProgram();
      gl.attachShader(pr, vs);
      gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs));
      gl.bindAttribLocation(pr, 0, 'p');
      gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error('super-resolution shader: ' + gl.getProgramInfoLog(pr));
      const loc = {},
        U = n => (n in loc ? loc[n] : (loc[n] = gl.getUniformLocation(pr, n)));
      gl.useProgram(pr);
      gl.uniform1i(U('uFr'), 0);
      gl.uniform1i(U('uFl'), 1);
      gl.uniform1i(U('uR'), 2);
      gl.uniform1i(U('uPar'), 3);
      gl.uniform1i(U('uW'), w);
      gl.uniform1i(U('uH'), h);
      gl.uniform1i(U('uN'), N);
      gl.uniform1f(U('uCx'), cx);
      gl.uniform1f(U('uCy'), cy);
      gl.uniform1f(U('uTS'), P.tile);
      return { pr, U };
    };
    const pRob = prog(FS_ROBUST),
      pDil = prog(FS_DILATE),
      pSum = prog(FS_SUMS),
      pAcc = prog(FS_ACC);
    gl.useProgram(pRob.pr);
    gl.uniform1f(pRob.U('uM'), (P.rMult * Math.LN2) / 3);
    gl.uniform1f(pRob.U('uT'), P.rNoise);
    gl.useProgram(pAcc.pr);
    gl.uniform1f(pAcc.U('uBoost'), P.refBoost);
    gl.uniform4f(pAcc.U('uK1'), P.kShrink / P.sigma, 1 / (P.kStretch * P.sigma), 1 / P.sigma, 1 / (P.sigma * P.kDenoise));
    gl.uniform3f(pAcc.U('uK2'), P.Dth, 1 / P.Dtr, nv);
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const T2 = gl.TEXTURE_2D_ARRAY,
      tex = (unit, kind) => {
        const t = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(kind || T2, t);
        for (const [k, v] of [
          [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
          [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
          [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
          [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
        ])
          gl.texParameteri(kind || T2, k, v);
        return t;
      };
    const BAND = 128,
      CW = Math.min(4096, maxT),
      BW = Math.ceil(w / 8),
      RMAX = Math.ceil(BAND / 1) + 8; // reference rows a band can reach, at scale 1 or more
    const tFl = tex(1),
      tPar = tex(3, gl.TEXTURE_2D);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 10, N);
    const tRaw = tex(4);
    gl.texStorage3D(T2, 1, gl.R32F, w, RMAX + 4, N);
    const tR = tex(2);
    gl.texStorage3D(T2, 1, gl.R32F, w, RMAX, N);
    const tOut = tex(5, gl.TEXTURE_2D);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, Math.max(Math.min(CW, OW), BW * N), BAND);
    /** @type {WebGLTexture | null} */
    let tFr = null,
      frRows = 0;
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    const target = (t, layer) => {
      if (layer == null) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      else gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, layer);
    };
    target(tOut);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    target(tR, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const rb = new Float32Array(Math.max(Math.min(CW, OW), BW * N) * BAND * 4),
      par = new Float32Array(10 * 4 * N);
    let flDone = false;
    return {
      band: BAND,
      // one band: fills num and den; returns { keep: per frame sum of robustness, low: pixels where the reference stood alone }
      run(F, s, band, num, den, frameT) {
        const { Y0, Y1, a, b } = band,
          rows = Y1 - Y0,
          ra = Math.max(0, a - 2),
          rbb = Math.min(h, b + 2);
        if (b - a > RMAX) throw new Error('band too tall');
        if (!flDone) {
          // the tile shifts, once
          let nx = 1,
            ny = 1;
          for (const f of F)
            if (f.fl) {
              nx = Math.max(nx, f.fl.nx);
              ny = Math.max(ny, f.fl.ny);
            }
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(T2, tFl);
          gl.texStorage3D(T2, 1, gl.RG32F, nx, ny, N);
          const z = new Float32Array(nx * ny * 2);
          F.forEach((f, k) => {
            z.fill(0);
            if (f.fl) for (let y = 0; y < f.fl.ny; y++) z.set(f.fl.f.subarray(y * f.fl.nx * 2, (y + 1) * f.fl.nx * 2), y * nx * 2);
            gl.texSubImage3D(T2, 0, 0, 0, k, nx, ny, 1, gl.RG, gl.FLOAT, z);
          });
          flDone = true;
        }
        // each frame's rows: what the band reaches, with room for the robustness's 3 x 3 statistics and 5 x 5 dilation
        const r0 = [],
          rn = [];
        let need = 1;
        F.forEach((f, k) => {
          r0[k] = Math.max(0, f.span[0] - 6);
          rn[k] = Math.max(1, Math.min(h, f.span[1] + 6) - r0[k]);
          need = Math.max(need, rn[k]);
        });
        if (need > frRows) {
          if (tFr) gl.deleteTexture(tFr);
          tFr = tex(0);
          frRows = need + 32;
          gl.texStorage3D(T2, 1, gl.RGB8, w, frRows, N);
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(T2, tFr);
        F.forEach((f, k) => gl.texSubImage3D(T2, 0, 0, 0, k, w, rn[k], 1, gl.RGB, gl.UNSIGNED_BYTE, f.fr.rgb.subarray(r0[k] * w * 3, (r0[k] + rn[k]) * w * 3)));
        par.fill(0);
        F.forEach((f, k) => {
          const t = f.t,
            g = f.fr._g || [1, 1, 1],
            o = k * 40;
          par.set([t.a00, t.a01, t.a10, t.a11, t.tx, t.ty, f.fl ? f.fl.nx : 1, f.fl ? f.fl.ny : 1, g[0], g[1], g[2], 0, r0[k], rn[k], 0, 0], o);
          if (f.nvb) par.set(f.nvb, o + 16);
        });
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, tPar);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 10, N, gl.RGBA, gl.FLOAT, par);
        // robustness: raw, then dilated (layer 0, the reference, is not used)
        gl.useProgram(pRob.pr);
        gl.uniform1i(pRob.U('uRa'), ra);
        gl.viewport(0, 0, w, rbb - ra);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(T2, null);
        for (let k = 1; k < N; k++) {
          target(tRaw, k);
          gl.uniform1i(pRob.U('uK'), k);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        gl.useProgram(pDil.pr);
        gl.uniform1i(pDil.U('uA'), a);
        gl.uniform1i(pDil.U('uRa'), ra);
        gl.uniform1i(pDil.U('uRb'), rbb);
        gl.viewport(0, 0, w, b - a);
        gl.bindTexture(T2, tRaw);
        for (let k = 1; k < N; k++) {
          target(tR, k);
          gl.uniform1i(pDil.U('uK'), k);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        gl.bindTexture(T2, tR);
        // the report's sums
        const bh = Math.ceil((b - a) / 8);
        target(tOut);
        gl.useProgram(pSum.pr);
        gl.uniform1i(pSum.U('uBW'), BW);
        gl.uniform1i(pSum.U('uRows'), b - a);
        gl.uniform1f(pSum.U('uFT'), frameT);
        gl.viewport(0, 0, BW * N, bh);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.readPixels(0, 0, BW * N, bh, gl.RGBA, gl.FLOAT, rb);
        const keep = new Float64Array(N);
        let low = 0;
        for (let y = 0; y < bh; y++)
          for (let x = 0; x < BW * N; x++) {
            const k = (x / BW) | 0,
              v = rb[(y * BW * N + x) * 4];
            if (k) keep[k] += v;
            else low += v;
          }
        // the accumulation
        gl.useProgram(pAcc.pr);
        gl.uniform1f(pAcc.U('uS'), s);
        gl.uniform1i(pAcc.U('uA'), a);
        gl.uniform1i(pAcc.U('uB'), b);
        gl.uniform1i(pAcc.U('uY0'), Y0);
        gl.uniform1f(pAcc.U('uFT'), frameT);
        for (let X0 = 0; X0 < OW; X0 += CW) {
          const cw = Math.min(CW, OW - X0);
          gl.uniform1i(pAcc.U('uX0'), X0);
          gl.viewport(0, 0, cw, rows);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.readPixels(0, 0, cw, rows, gl.RGBA, gl.FLOAT, rb);
          for (let r = 0; r < rows; r++)
            for (let x = 0; x < cw; x++) {
              const i = (r * cw + x) * 4,
                o = r * OW + X0 + x;
              num[o * 3] = rb[i];
              num[o * 3 + 1] = rb[i + 1];
              num[o * 3 + 2] = rb[i + 2];
              den[o] = rb[i + 3];
            }
        }
        const err = gl.getError();
        if (err) throw new Error('WebGL error ' + err);
        return { keep, low };
      },
      free() {
        try {
          const e = gl.getExtension('WEBGL_lose_context');
          if (e) e.loseContext();
        } catch (x) {}
      },
    };
  };
})();
