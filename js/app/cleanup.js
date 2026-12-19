// The CPU source clean-ups (descreen, impulse noise) and their worker pool (docs/es-modules-migration.md, step 2.1).
// Impulse (salt-and-pepper / random-valued) noise removal: a local median + MAD detector, then only the flagged
// pixels are restored from the median of their clean neighbours (the window grows when it has none).
// After "Impulse noise removal via local statistical analysis and vectorized matrix processing" (Frontiers in
// Applied Mathematics and Statistics, 2026), detection path C (MAD). Self-contained: it also runs in a worker.
// px: RGBA bytes, changed in place. k: threshold in robust sigmas (1.4826 * MAD). R: window radius, 1 (3x3) or 2 (5x5).
// Only rows r0..r1 are restored (a strip with a halo, for parallel workers). Returns the number of pixels restored.
function impulseDenoise(px, w, h, k, R, r0, r1) {
  if (r0 == null) {
    r0 = 0;
    r1 = h;
  }
  const n = w * h,
    side = 2 * R + 1,
    cap = side * side;
  const flag = new Uint8Array(n);
  const v = new Int32Array(cap),
    d = new Int32Array(cap);
  const S0 = 4; // sigma floor in 8-bit levels: flat areas measure MAD 0
  // the median of a[0..m) (lower middle when m is even), by Wirth's selection; reorders a
  const med = (a, m) => {
    const kk = (m - 1) >> 1;
    let l = 0,
      r = m - 1;
    while (l < r) {
      const x = a[kk];
      let i = l,
        j = r;
      do {
        while (a[i] < x) i++;
        while (x < a[j]) j--;
        if (i <= j) {
          const t = a[i];
          a[i] = a[j];
          a[j] = t;
          i++;
          j--;
        }
      } while (i <= j);
      if (j < kk) l = i;
      if (kk < i) r = j;
    }
    return a[kk];
  };
  const xs = new Int32Array(w + 2 * R),
    ys = new Int32Array(h + 2 * R); // clamped coordinates, offset by R
  for (let i = -R; i < w + R; i++) xs[i + R] = (i < 0 ? 0 : i >= w ? w - 1 : i) * 4;
  for (let i = -R; i < h + R; i++) ys[i + R] = (i < 0 ? 0 : i >= h ? h - 1 : i) * w * 4;
  const xs2 = new Int32Array(w + 4),
    ys2 = new Int32Array(h + 4);
  for (let i = -2; i < w + 2; i++) xs2[i + 2] = (i < 0 ? 0 : i >= w ? w - 1 : i) * 4;
  for (let i = -2; i < h + 2; i++) ys2[i + 2] = (i < 0 ? 0 : i >= h ? h - 1 : i) * w * 4;
  const w4 = w * 4,
    kExt = 0.5 * k,
    QT = Math.max(3, Math.round(k * 1.5));
  // 1. detection, channel by channel; a pixel is noise when any of its channels is
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < h; y++) {
      const row = y * w * 4;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (flag[i]) continue;
        const cx = px[row + x * 4 + c],
          ext = cx === 0 || cx === 255;
        // quick accept: at least two of the 4 nearest neighbours agree with the centre; an impulse rarely has even one
        if (!ext) {
          const o = row + x * 4 + c,
            inner = x > 0 && x < w - 1 && y > 0 && y < h - 1;
          let t = (inner ? px[o - 4] : px[row + xs[x - 1 + R] + c]) - cx,
            a = t <= QT && t >= -QT ? 1 : 0;
          t = (inner ? px[o + 4] : px[row + xs[x + 1 + R] + c]) - cx;
          if (t <= QT && t >= -QT) a++;
          t = (inner ? px[o - w4] : px[ys[y - 1 + R] + x * 4 + c]) - cx;
          if (t <= QT && t >= -QT) a++;
          if (a < 2) {
            t = (inner ? px[o + w4] : px[ys[y + 1 + R] + x * 4 + c]) - cx;
            if (t <= QT && t >= -QT) a++;
          }
          if (a >= 2) continue;
        }
        // statistics from the window's non-extreme values: salt and pepper must not drag the median
        let m = 0,
          same = 0;
        if (ext) {
          // a clipped area (blown sky, black shadow), not an impulse?
          for (let dy = -2; dy <= 2; dy++) {
            const ro = ys2[y + dy + 2];
            for (let dx = -2; dx <= 2; dx++) if ((dx || dy) && px[ro + xs2[x + dx + 2] + c] === cx) same++;
          }
          if (same >= 12) continue;
        }
        for (let dy = -R; dy <= R; dy++) {
          const ro = ys[y + dy + R];
          for (let dx = -R; dx <= R; dx++) {
            const t = px[ro + xs[x + dx + R] + c];
            if (t !== 0 && t !== 255) v[m++] = t;
          }
        }
        if (ext) {
          if (!m) {
            flag[i] = 1;
            continue;
          }
        } else if (m < 3) continue; // too little to judge
        const md = med(v, m),
          dev = cx > md ? cx - md : md - cx,
          kt = ext ? kExt : k;
        if (dev <= kt * S0) continue; // within the floor: never noise
        for (let j = 0; j < m; j++) {
          const t = v[j] - md;
          d[j] = t < 0 ? -t : t;
        }
        let s = 1.4826 * med(d, m);
        if (s < S0) s = S0;
        if (dev > kt * s) flag[i] = 1;
      }
    }
  }
  // 2. restoration: each flagged pixel takes the per-channel median of its unflagged neighbours
  const RMAX = 6,
    big = new Int32Array((2 * RMAX + 1) ** 2),
    gb = new Int32Array((2 * RMAX + 1) ** 2),
    bb = new Int32Array((2 * RMAX + 1) ** 2);
  const out = new Uint8Array((r1 - r0) * w * 3),
    fixed = new Int32Array((r1 - r0) * w);
  let nf = 0;
  for (let y = r0; y < r1; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!flag[i]) continue;
      for (let r = R; r <= RMAX; r++) {
        let m = 0;
        const y0 = y - r < 0 ? 0 : y - r,
          y1 = y + r >= h ? h - 1 : y + r,
          x0 = x - r < 0 ? 0 : x - r,
          x1 = x + r >= w ? w - 1 : x + r;
        for (let yy = y0; yy <= y1; yy++)
          for (let xx = x0; xx <= x1; xx++) {
            const j = yy * w + xx;
            if (flag[j]) continue;
            const o = j * 4;
            big[m] = px[o];
            gb[m] = px[o + 1];
            bb[m] = px[o + 2];
            m++;
          }
        if (m) {
          out[nf * 3] = med(big, m);
          out[nf * 3 + 1] = med(gb, m);
          out[nf * 3 + 2] = med(bb, m);
          fixed[nf++] = i;
          break;
        }
      }
    }
  for (let f = 0; f < nf; f++) {
    const o = fixed[f] * 4;
    px[o] = out[f * 3];
    px[o + 1] = out[f * 3 + 1];
    px[o + 2] = out[f * 3 + 2];
  }
  return nf;
}
// ---- descreen: a printed halftone screen (the dot grid of a magazine, book or newspaper picture) and the moiré it makes
// when scanned or shown smaller, removed in the frequency domain. The screen is a lattice of sharp peaks in the spectrum
// (its two base frequencies, their harmonics and sums, folded back when the scan undersamples it); the picture's own
// content is spread out. In overlapping tiles, only those peaks are pulled down to the level of the spectrum around them,
// so text, edges and detail at every other frequency stay as they are. Self-contained: these also run in workers.
// a 2-D FFT of N x N complex values (N a power of two), in place on re and im, row-major; inv: the unscaled inverse.
// Butterflies run on whole rows (a constant twiddle along each, which is fast), then the arrays are transposed and it is
// done again. So the spectrum comes out transposed: bin (a, b) is at a * N + b, a across and b down. The inverse takes it
// that way and gives the picture back the right way round
function dsFFT(N) {
  const L = Math.round(Math.log2(N)),
    rev = new Uint32Array(N),
    cs = new Float64Array(N / 2),
    sn = new Float64Array(N / 2);
  for (let i = 0; i < N; i++) {
    let r = 0;
    for (let b = 0; b < L; b++) r |= ((i >> b) & 1) << (L - 1 - b);
    rev[i] = r;
  }
  for (let i = 0; i < N / 2; i++) {
    cs[i] = Math.cos((2 * Math.PI * i) / N);
    sn[i] = -Math.sin((2 * Math.PI * i) / N);
  }
  const cols = (re, im, inv) => {
    // a 1-D FFT down every column at once: radix-2 stages taken two at a time
    for (let i = 0; i < N; i++) {
      const j = rev[i];
      if (j > i)
        for (let x = 0, a = i * N, b = j * N; x < N; x++, a++, b++) {
          let t = re[a];
          re[a] = re[b];
          re[b] = t;
          t = im[a];
          im[a] = im[b];
          im[b] = t;
        }
    }
    let s = 1;
    if (L & 1) {
      for (let a = 0; a < N; a += 2) {
        const oa = a * N,
          ob = oa + N;
        for (let x = 0; x < N; x++) {
          const p = ob + x,
            q = oa + x,
            xr = re[p],
            xi = im[p];
          re[p] = re[q] - xr;
          im[p] = im[q] - xi;
          re[q] += xr;
          im[q] += xi;
        }
      }
      s = 2;
    }
    const sg = inv ? -1 : 1;
    for (; s < N; s <<= 2) {
      const t1 = N / (2 * s),
        t2 = N / (4 * s);
      for (let j = 0; j < s; j++) {
        const w1r = cs[j * t1],
          w1i = sg * sn[j * t1],
          w2r = cs[j * t2],
          w2i = sg * sn[j * t2],
          w3r = sg * w2i,
          w3i = -sg * w2r; // w3 = w2 times -i (forward) or +i (inverse)
        for (let k = j; k < N; k += 4 * s) {
          const o0 = k * N,
            o1 = (k + s) * N,
            o2 = (k + 2 * s) * N,
            o3 = (k + 3 * s) * N;
          for (let x = 0; x < N; x++) {
            const a0r = re[o0 + x],
              a0i = im[o0 + x],
              b1r = re[o1 + x],
              b1i = im[o1 + x],
              a2r = re[o2 + x],
              a2i = im[o2 + x],
              b3r = re[o3 + x],
              b3i = im[o3 + x];
            const m1r = b1r * w1r - b1i * w1i,
              m1i = b1r * w1i + b1i * w1r,
              m3r = b3r * w1r - b3i * w1i,
              m3i = b3r * w1i + b3i * w1r;
            const y0r = a0r + m1r,
              y0i = a0i + m1i,
              y1r = a0r - m1r,
              y1i = a0i - m1i,
              y2r = a2r + m3r,
              y2i = a2i + m3i,
              y3r = a2r - m3r,
              y3i = a2i - m3i;
            const n2r = y2r * w2r - y2i * w2i,
              n2i = y2r * w2i + y2i * w2r,
              n3r = y3r * w3r - y3i * w3i,
              n3i = y3r * w3i + y3i * w3r;
            re[o0 + x] = y0r + n2r;
            im[o0 + x] = y0i + n2i;
            re[o2 + x] = y0r - n2r;
            im[o2 + x] = y0i - n2i;
            re[o1 + x] = y1r + n3r;
            im[o1 + x] = y1i + n3i;
            re[o3 + x] = y1r - n3r;
            im[o3 + x] = y1i - n3i;
          }
        }
      }
    }
  };
  const B = Math.min(16, N),
    tr = a => {
      for (let by = 0; by < N; by += B)
        for (let bx = by; bx < N; bx += B)
          for (let y = by; y < by + B; y++)
            for (let x = bx === by ? y + 1 : bx; x < bx + B; x++) {
              const p = y * N + x,
                q = x * N + y,
                t = a[p];
              a[p] = a[q];
              a[q] = t;
            }
    };
  return (re, im, inv) => {
    cols(re, im, inv);
    tr(re);
    tr(im);
    cols(re, im, inv);
  };
}
// one tile's spectrum: red + i green in (ar, ai), blue in (br, bi), each channel less its mean when demean, times a
// periodic Hann window (which sums to 1 over tiles half a tile apart). Rows and columns outside the image are mirrored.
// px holds rows oy.. of a w x H image (RGBA bytes)
function dsLoad(px, w, H, oy, x0, y0, N, win, ar, ai, br, bi, demean) {
  const m = [0, 0, 0];
  for (let y = 0; y < N; y++) {
    let yy = y0 + y;
    yy = yy < 0 ? -yy - 1 : yy >= H ? 2 * H - yy - 1 : yy;
    const ro = (yy - oy) * w;
    for (let x = 0; x < N; x++) {
      let xx = x0 + x;
      xx = xx < 0 ? -xx - 1 : xx >= w ? 2 * w - xx - 1 : xx;
      const k = (ro + xx) * 4,
        i = y * N + x;
      ar[i] = px[k];
      ai[i] = px[k + 1];
      br[i] = px[k + 2];
      bi[i] = 0;
    }
  }
  if (demean) {
    const n = N * N;
    for (let i = 0; i < n; i++) {
      m[0] += ar[i];
      m[1] += ai[i];
      m[2] += br[i];
    }
    m[0] /= n;
    m[1] /= n;
    m[2] /= n;
  }
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const i = y * N + x,
        g = win[y] * win[x];
      ar[i] = (ar[i] - m[0]) * g;
      ai[i] = (ai[i] - m[1]) * g;
      br[i] = (br[i] - m[2]) * g;
    }
  return m;
}
function dsWin(N) {
  return Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
} // periodic Hann
// the rows a strip r0..r1 of the filter reads: its tiles start at -N/2 + k N/2, and a tile that hangs past the top or
// bottom edge reads the rows mirrored back in, as far in as it hangs over (a thin last strip's tiles reach well above it)
function dsSpan(r0, r1, N, H) {
  const S = N / 2,
    k0 = Math.floor((r0 - S) / S) + 1,
    k1 = Math.ceil((r1 + S) / S) - 1,
    lo = -S + k0 * S,
    hi = -S + k1 * S + N;
  return [Math.max(0, Math.min(lo, 2 * H - hi)), Math.min(H, Math.max(hi, -lo)), k0, k1];
}
// the summed power of the three channels at bin i (and its mirror j = -i): the red-green pair is untangled from the packed spectrum
function dsPow(ar, ai, br, bi, i, j) {
  return (ar[i] * ar[i] + ai[i] * ai[i] + ar[j] * ar[j] + ai[j] * ai[j]) / 2 + br[i] * br[i] + bi[i] * bi[i];
}
// Detection, on up to 64 tiles of the full-size image. A peak in a tile stands 10 times above the spectrum around it;
// the screen's peaks sit at the same place in most tiles with picture in them (flat paper has none), a picture's texture
// only in some. And a screen is a 2-D lattice of dots, not sine waves: two peaks off the axes and not in line, and a
// third off the axes at their sum, difference or double (folded back past the sampling rate when the scan undersamples
// the screen), with no peak halfway (then the lattice is finer and lies on the axes: lines of type, a table, a tiled
// floor). The 8-pixel JPEG grid's peaks are left out when grid is set. Returns { N, peaks: [[u, v], ...] in cycles per
// tile, one of each mirrored pair, strongest first, share (of the tiles with picture that show the strongest), pitch
// (of the screen, in pixels), tiles } or null
export function screenEst(px, w, h, grid) {
  // tiles of 256, or of 128 when the picture holds fewer than 6 of those (a scan shrunk for the web); in a small
  // picture they overlap by half, so that enough of them can agree
  let N = Math.min(w, h) >= 384 ? 256 : Math.min(w, h) >= 128 ? 128 : 0;
  if (!N) return null;
  if (N === 256 && Math.floor(w / N) * Math.floor(h / N) < 6) N = 128;
  const S = Math.floor(w / N) * Math.floor(h / N) < 6 ? N / 2 : N,
    nx = Math.floor((w - N) / S) + 1,
    ny = Math.floor((h - N) / S) + 1,
    all = nx * ny,
    want = Math.min(all, 64),
    fft = dsFFT(N),
    win = dsWin(N),
    n2 = N * N;
  const ar = new Float64Array(n2),
    ai = new Float64Array(n2),
    br = new Float64Array(n2),
    bi = new Float64Array(n2),
    lp = new Float64Array(n2),
    I = new Float64Array((N + 1) * (N + 1));
  const votes = new Float32Array(n2),
    prom = new Float32Array(n2),
    mark = new Int32Array(n2).fill(-1),
    lo = new Uint32Array(n2),
    hi = new Uint32Array(n2),
    rmin = N / 32,
    R = 4,
    H0 = N / 2;
  const at = (u, v) => (((v % N) + N) % N) * N + (((u % N) + N) % N);
  let tiles = 0;
  for (let t = 0; t < want; t++) {
    const q = Math.floor(((t + 0.5) * all) / want),
      tx = q % nx,
      ty = (q / nx) | 0;
    dsLoad(px, w, h, 0, tx * S, ty * S, N, win, ar, ai, br, bi, true);
    let e = 0;
    for (let i = 0; i < n2; i++) e += ar[i] * ar[i] + ai[i] * ai[i] + br[i] * br[i];
    if (e / n2 / 3 < 4 * 0.375) continue; // flat (paper, sky): an sd under about 2 levels, once windowed
    fft(ar, ai, false);
    fft(br, bi, false);
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const i = y * N + x,
          j = ((N - y) % N) * N + ((N - x) % N);
        lp[i] = Math.log(dsPow(ar, ai, br, bi, i, j) + 1e-6);
      }
    // the spectrum around each bin: the mean log power over a 9 x 9 square (wrapped) less the 3 x 3 at its centre
    for (let y = 0; y < N; y++) {
      let s = 0;
      for (let x = 0; x < N; x++) {
        s += lp[y * N + x];
        I[(y + 1) * (N + 1) + x + 1] = I[y * (N + 1) + x + 1] + s;
      }
    }
    const rect = (xa, ya, xb, yb) => I[(yb + 1) * (N + 1) + xb + 1] - I[ya * (N + 1) + xb + 1] - I[(yb + 1) * (N + 1) + xa] + I[ya * (N + 1) + xa];
    const box = (x0, y0, x1, y1) => {
      let s = 0; // inclusive, wrapped
      for (const [ya, yb] of y0 < 0
        ? [
            [y0 + N, N - 1],
            [0, y1],
          ]
        : y1 >= N
          ? [
              [y0, N - 1],
              [0, y1 - N],
            ]
          : [[y0, y1]])
        for (const [xa, xb] of x0 < 0
          ? [
              [x0 + N, N - 1],
              [0, x1],
            ]
          : x1 >= N
            ? [
                [x0, N - 1],
                [0, x1 - N],
              ]
            : [[x0, x1]])
          s += rect(xa, ya, xb, yb);
      return s;
    };
    tiles++;
    for (let v = 0; v <= H0; v++)
      for (let u = -H0 + 1; u <= H0; u++) {
        if ((v === 0 && u <= 0) || u * u + v * v < rmin * rmin) continue;
        const x = (u + N) % N,
          i = v * N + x,
          c = lp[i];
        let mx = true;
        for (let dy = -1; dy <= 1 && mx; dy++)
          for (let dx = -1; dx <= 1; dx++)
            if ((dx || dy) && lp[at(u + dx, v + dy)] > c) {
              mx = false;
              break;
            }
        if (!mx) continue;
        const p = c - (box(x - R, v - R, x + R, v + R) - box(x - 1, v - 1, x + 1, v + 1)) / ((2 * R + 1) ** 2 - 9);
        if (p > Math.log(10))
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const k = at(u + dx, v + dy);
              if (mark[k] !== t) {
                mark[k] = t;
                votes[k]++;
                if (tiles - 1 < 32) lo[k] |= 1 << (tiles - 1);
                else hi[k] |= 1 << (tiles - 33);
              }
              if (!dx && !dy) prom[k] += p;
            }
      }
  }
  if (tiles < 3) return null;
  // the peaks most tiles agree on (within a bin), centred on their prominence
  const need = Math.max(3, Math.ceil(0.1 * tiles)),
    cand = [];
  for (let v = 0; v <= H0; v++)
    for (let u = -H0 + 1; u <= H0; u++) {
      if ((v === 0 && u <= 0) || u * u + v * v < rmin * rmin) continue;
      const s = votes[at(u, v)];
      if (s < need) continue;
      let mx = true,
        cu = 0,
        cv = 0,
        cw = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const k = at(u + dx, v + dy),
            s2 = votes[k];
          if ((dx || dy) && (s2 > s || (s2 === s && prom[k] > prom[at(u, v)]))) mx = false;
          cu += prom[k] * (u + dx);
          cv += prom[k] * (v + dy);
          cw += prom[k];
        }
      if (!mx || !cw) continue;
      const g =
        grid &&
        [u, v].every(a => {
          const m = Math.abs(a) % (N / 8);
          return m <= 1 || m >= N / 8 - 1;
        });
      if (!g) cand.push({ u: cu / cw, v: cv / cw, s: s / tiles, p: cw, lo: lo[at(u, v)], hi: hi[at(u, v)] });
    }
  if (cand.length < 3) return null;
  cand.sort((a, b) => b.p - a.p);
  cand.length = Math.min(cand.length, 1200);
  // the lattice: a frequency folded into [-N/2, N/2) on both axes, as sampling does, and into the half plane
  const fold = (u, v) => {
    u = ((((u + H0) % N) + N) % N) - H0;
    v = ((((v + H0) % N) + N) % N) - H0;
    return v < 0 || (v === 0 && u < 0) ? [-u, -v] : [u, v];
  };
  const near = (f, c, tol = 1.6) => Math.hypot(f[0] - c.u, f[1] - c.v) <= tol || (Math.abs(f[1]) < tol + 1 && Math.hypot(-f[0] - c.u, -f[1] - c.v) <= tol);
  const has = (f, list, but) => list.some(c => !but.includes(c) && near(f, c));
  const axis = c => Math.abs(c.u) <= 1.5 || Math.abs(c.v) <= 1.5,
    off = cand.filter(c => !axis(c)),
    top = [];
  // the strongest overall, and the strongest where they show (so a small picture on a page of type counts too)
  for (const list of [off, off.slice().sort((a, b) => b.p / b.s - a.p / a.s)]) {
    let n = 0;
    for (const c of list) {
      if (n >= 16) break;
      if (!top.some(d => Math.hypot(d.u - c.u, d.v - c.v) < 2.5)) top.push(c);
      n++;
    }
  }
  // a screen: a square lattice of dots, so two of the strongest peaks off the axes at the same distance and at right
  // angles (its base), with two more at their sum, difference or doubles, and none stronger halfway (then the lattice is
  // finer: lines of type, a table, a tiled floor). Each of the up to four screens of a colour print gives a base
  const pc = x => {
    x -= (x >>> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
  };
  const with_ = (b0, c) => pc(c.lo & b0.lo) + pc(c.hi & b0.hi) >= 0.8 * (pc(c.lo) + pc(c.hi));
  const in_ = (b0, c) => pc(c.lo & b0.lo) + pc(c.hi & b0.hi) >= 0.6 * (pc(b0.lo) + pc(b0.hi));
  const fund = [],
    lone = [],
    bare = c => c.s >= 0.7 && c.p / c.s / tiles >= Math.log(40); // lone: pairs short only of their mates
  for (let i = 0; i < top.length; i++)
    for (let j = i + 1; j < top.length; j++) {
      const a = top[i],
        b = top[j],
        ra = Math.hypot(a.u, a.v),
        rb = Math.hypot(b.u, b.v);
      if (Math.abs(ra - rb) > 0.02 * Math.max(ra, rb) + 1 || Math.abs(a.u * b.u + a.v * b.v) / ra / rb > 0.06) continue; // not the same pitch at right angles
      // a point of a lattice that lies on the axes (type set in a grid, a table): its projections on the axes are peaks too,
      // and about as strong (a screen folded back by a resize has weaker ones there, where its folded harmonics land)
      if (
        [a, b].some(c =>
          [fold(c.u, 0), fold(0, c.v)].every(f =>
            has(
              f,
              cand.filter(d => axis(d) && with_(c, d) && d.p / d.s >= (0.5 * c.p) / c.s),
              [],
            ),
          ),
        )
      )
        continue;
      const strong = cand.filter(c => c.p / c.s >= 0.5 * Math.min(a.p / a.s, b.p / b.s) && in_(a, c));
      if (has(fold((a.u + b.u) / 2, (a.v + b.v) / 2), strong, [a, b]) || has(fold((a.u - b.u) / 2, (a.v - b.v) / 2), strong, [a, b])) continue;
      const mates = cand.filter(c => in_(a, c));
      if (
        [fold(a.u + b.u, a.v + b.v), fold(a.u - b.u, a.v - b.v), fold(2 * a.u, 2 * a.v), fold(2 * b.u, 2 * b.v)].filter(f => has(f, mates, [a, b])).length < 2
      ) {
        if (bare(a) && bare(b)) lone.push([a, b]);
        continue;
      }
      for (const c of [a, b]) if (!fund.includes(c)) fund.push(c);
    }
  // a print in colour has up to four screens, each at its own angle. Making the scan smaller can wipe out the screens'
  // harmonics, sums and doubles (the check above), but not their base frequencies. A texture rarely makes two such
  // square lattices at different angles over most of the frame: so two or more pairs, at angles 5 degrees or more
  // apart, with no peak in common, all four peaks in 70% of the tiles with picture and 40 times above the spectrum
  // around them on average, are screens too
  if (!fund.length) {
    const pick = [],
      ang = c => ((((Math.atan2(c.v, c.u) * 180) / Math.PI) % 90) + 90) % 90,
      apart = (x, y) => {
        const d = Math.abs(x - y);
        return Math.min(d, 90 - d) >= 5;
      };
    for (const [a, b] of lone) if (!pick.some(([c, d]) => c === a || c === b || d === a || d === b || !apart(ang(c), ang(a)))) pick.push([a, b]);
    if (pick.length >= 2) for (const [a, b] of pick) fund.push(a, b);
  }
  if (!fund.length) return null;
  // the peaks to remove: those that show in the same tiles as the screen's strongest (at least 80% of theirs do), so the
  // screen's harmonics and sums, and not a texture elsewhere, nor lines of type beside the picture
  const b0 = fund[0],
    with0 = c => with_(b0, c);
  const keep = cand.filter(with0).sort((a, b) => b.p / b.s - a.p / a.s),
    pr = c => [+c.u.toFixed(2), +c.v.toFixed(2)];
  return { N, peaks: keep.map(pr), fund: fund.map(pr), share: +b0.s.toFixed(3), pitch: +(N / Math.hypot(b0.u, b0.v)).toFixed(2), tiles };
}
// a (2r+1) square box mean of a, in place (t: scratch), edges clamped
function dsBox(a, t, N, r) {
  for (let y = 0; y < N; y++) {
    const o = y * N;
    let s = 0;
    for (let x = -r; x <= r; x++) s += a[o + Math.min(N - 1, Math.max(0, x))];
    for (let x = 0; x < N; x++) {
      t[o + x] = s / (2 * r + 1);
      s += a[o + Math.min(N - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < N; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += t[Math.min(N - 1, Math.max(0, y)) * N + x];
    for (let y = 0; y < N; y++) {
      a[y * N + x] = s / (2 * r + 1);
      s += t[Math.min(N - 1, y + r + 1) * N + x] - t[Math.max(0, y - r) * N + x];
    }
  }
}
// the bins the filter may touch: within r of a peak or its mirror, away from the picture's own broad shapes
function dsMask(N, peaks, r) {
  const m = new Uint8Array(N * N),
    E = Math.ceil(r);
  for (const [pu, pv] of peaks)
    for (let dv = -E; dv <= E; dv++)
      for (let du = -E; du <= E; du++) {
        const u = Math.round(pu) + du,
          v = Math.round(pv) + dv;
        if (Math.hypot(u - pu, v - pv) > r || u * u + v * v < (N / 40) ** 2) continue;
        const x = ((u % N) + N) % N,
          y = ((v % N) + N) % N;
        m[y * N + x] = 1;
        m[((N - y) % N) * N + ((N - x) % N)] = 1;
      }
  return m;
}
// the filter, on rows r0..r1 of a w x H image whose rows oy.. are in px (RGBA bytes; those rows are changed in place),
// px reaching the rows dsSpan gives. Tiles of N, half a tile apart, Hann windowed (so they sum to 1). The picture's own
// spectrum near a bin is the mean power of the bins around it that are not near a screen peak. A tile in which the
// screen's main peaks do not stand 20 times above that (paper, type, a picture that is not screened) is left as it is.
// In the others, the bins near the strongest 48 peaks up to a little past the screen's frequency f0 (the moiré, the
// screens' own frequencies) that stand more than twice above it are pulled down to that: all the way at strength s = 1,
// half way (in log power) at 0.5; and above 0.8 f0, where a halftone holds no picture, only more of the screen, a
// smooth roll-off (f0 = 0: none, for a screen the scan undersamples). Returns the number of tiles changed
// sRGB to linear light and back, on the scale 0..255, carried on past both ends (so that one undoes the other)
// (tables over 0..256 in steps of 1/16, read with linear interpolation; the formula past them)
function dsLinF(v) {
  const c = v / 255;
  return c <= 0.04045 ? v / 12.92 : 255 * ((c + 0.055) / 1.055) ** 2.4;
}
function dsEncF(l) {
  const c = l / 255;
  return c <= 0.0031308 ? l * 12.92 : 255 * (1.055 * c ** (1 / 2.4) - 0.055);
}
function dsTab(f) {
  const t = new Float64Array(4098);
  for (let i = 0; i < 4098; i++) t[i] = f(i / 16);
  return t;
}
export function descreenRows(px, w, H, oy, r0, r1, N, peaks, fund, s, f0) {
  const Rb = f0 > 0 ? Math.ceil(N / f0) : 3,
    TL = dsTab(dsLinF),
    TE = dsTab(dsEncF);
  const fft = dsFFT(N),
    win = dsWin(N),
    n2 = N * N,
    S = N / 2,
    [, , k0, k1] = dsSpan(r0, r1, N, H);
  const ar = new Float64Array(n2),
    ai = new Float64Array(n2),
    br = new Float64Array(n2),
    bi = new Float64Array(n2),
    P = new Float64Array(n2);
  const cr = new Float64Array(n2),
    ci = new Float64Array(n2),
    e = new Float64Array(n2),
    e2 = new Float64Array(n2),
    w2 = new Float64Array(n2),
    sc2 = new Float64Array(n2),
    ar0 = new Float64Array(n2),
    ai0 = new Float64Array(n2),
    br0 = new Float64Array(n2),
    bi0 = new Float64Array(n2);
  const acc = new Float32Array((r1 - r0) * w * 3);
  const lpOn = f0 > 0,
    mask = dsMask(N, peaks.filter(([a, b]) => !lpOn || Math.hypot(a, b) < 1.25 * f0).slice(0, lpOn ? 48 : 96), 1.5 + 2 * s),
    bins = [];
  for (let i = 0; i < n2; i++) if (mask[i]) bins.push(i);
  const R = 8,
    M = N + 2 * R + 1,
    IQ = new Float64Array(M * M),
    IM = new Float64Array(M * M),
    wrap = Int32Array.from({ length: M }, (_, x) => (((x - R) % N) + N) % N);
  const fr = a => (a < N / 2 ? a : a - N),
    mir = Int32Array.from({ length: n2 }, (_, i) => ((N - ((i / N) | 0)) % N) * N + ((N - (i % N)) % N));
  // the ring the screen's own peaks lie in, searched in each tile too: peaks the page as a whole was too busy to show.
  // A screen the scan or a resize undersampled (f0 = 0) is folded all over the spectrum: then all of it but the
  // lowest frequencies (the picture's own broad shapes)
  const ring = [],
    hit = new Uint8Array(n2),
    D = [
      [-1, -1],
      [0, -1],
      [1, -1],
      [-1, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
    ],
    RA = f0 > 0 ? 0.6 * f0 : N / 16,
    RB = f0 > 0 ? 1.25 * f0 : N;
  for (let i = 0; i < n2; i++) {
    const y = (i / N) | 0,
      x = i % N,
      r = Math.hypot(fr(y), fr(x));
    if (r >= RA && r <= RB) ring.push(i, ...D.map(([dx, dy]) => ((y + dy + N) % N) * N + ((x + dx + N) % N)));
  }
  const lpI = [],
    lpG = [];
  if (f0 > 0) {
    const ra = 0.7 * f0,
      wd = 0.25 * f0;
    for (let i = 0; i < n2; i++) {
      const r = Math.hypot(fr((i / N) | 0), fr(i % N));
      if (r > ra) {
        lpI.push(i);
        lpG.push(1 - s * (1 - Math.exp(-(((r - ra) / wd) ** 2))));
      }
    }
  }
  const key = fund.concat(peaks.filter(([u, v]) => Math.abs(u) > 1.5 && Math.abs(v) > 1.5).slice(0, 16)); // the screens' own frequencies and their strongest kin
  const main = key.map(([u, v]) => (((Math.round(v) % N) + N) % N) * N + (((Math.round(u) % N) + N) % N));
  const fm = dsMask(N, key, 2.5),
    fbins = [];
  for (let i = 0; i < n2; i++) if (fm[i]) fbins.push(i);
  let changedTiles = 0;
  for (let ky = k0; ky <= k1; ky++) {
    const ys = -S + ky * S;
    for (let xs = -S; xs < w; xs += S) {
      dsLoad(px, w, H, oy, xs, ys, N, win, ar, ai, br, bi, false);
      let m0 = 0,
        m1 = 0;
      for (let i = 0; i < n2; i += 7) {
        const v = ar[i] + ai[i] + br[i];
        m0 += v;
        m1 += v * v;
      }
      const cnt = Math.ceil(n2 / 7),
        flat = m1 / cnt - (m0 / cnt) ** 2 < 9 * 2.5; // a sd under about 1.5 levels per channel: paper
      let changed = false;
      if (!flat && bins.length) {
        fft(ar, ai, false);
        fft(br, bi, false);
        ar0.set(ar);
        ai0.set(ai);
        br0.set(br);
        bi0.set(bi);
        for (let i = 0; i < n2; i++) {
          const j = mir[i];
          P[i] = (ar[i] * ar[i] + ai[i] * ai[i] + ar[j] * ar[j] + ai[j] * ai[j]) / 2 + br[i] * br[i] + bi[i] * bi[i];
        }
        // the unmasked power near each bin: integral images over the spectrum wrapped R bins past each edge
        for (let y = 0; y < M - 1; y++) {
          let q = 0,
            c = 0;
          const sy = wrap[y] * N;
          for (let x = 0; x < M - 1; x++) {
            const i = sy + wrap[x];
            if (!mask[i]) {
              q += P[i];
              c++;
            }
            const o = (y + 1) * M + x + 1;
            IQ[o] = IQ[o - M] + q;
            IM[o] = IM[o - M] + c;
          }
        }
        const box = (I, a, b, r) => {
          const y0 = a + R - r,
            y1 = a + R + r + 1,
            x0 = b + R - r,
            x1 = b + R + r + 1;
          return I[y1 * M + x1] - I[y0 * M + x1] - I[y1 * M + x0] + I[y0 * M + x0];
        };
        const near = i => {
          const a = (i / N) | 0,
            b = i % N;
          let c = box(IM, a, b, 4);
          if (c >= 16) return box(IQ, a, b, 4) / c;
          c = box(IM, a, b, R);
          return c >= 16 ? box(IQ, a, b, R) / c : -1;
        };
        let on = false;
        for (const i of main) {
          const bg = near(i);
          if (bg > 0 && P[i] > 20 * bg) {
            on = true;
            break;
          }
        }
        if (on)
          for (const i of bins) {
            const bg = 2 * near(i);
            if (bg <= 0 || P[i] <= bg) continue;
            const g = Math.pow(bg / P[i], s / 2);
            ar[i] *= g;
            ai[i] *= g;
            br[i] *= g;
            bi[i] *= g;
            changed = true;
          }
        if (on && ring.length) {
          const extra = [];
          for (let q = 0; q < ring.length; q += 9) {
            const i = ring[q];
            if (mask[i]) continue;
            const p = P[i];
            let mx = true;
            for (let d = 1; d < 9; d++)
              if (P[ring[q + d]] > p) {
                mx = false;
                break;
              }
            if (!mx) continue;
            const bg = near(i);
            if (bg > 0 && p > 20 * bg)
              for (let d = 0; d < 9; d++) {
                const k = ring[q + d];
                if (!mask[k] && !hit[k]) {
                  hit[k] = 1;
                  extra.push(k);
                }
              }
          }
          for (const i of extra) {
            hit[i] = 0;
            const bg = 2 * near(i);
            if (bg <= 0 || P[i] <= bg) continue;
            const g = Math.pow(bg / P[i], s / 2);
            ar[i] *= g;
            ai[i] *= g;
            br[i] *= g;
            bi[i] *= g;
            changed = true;
          }
        }
        // above the screen's own frequency a halftone carries no picture, only more of the screen: a smooth roll-off there
        if (on && lpI.length) {
          for (let k = 0; k < lpI.length; k++) {
            const i = lpI[k],
              g = lpG[k];
            ar[i] *= g;
            ai[i] *= g;
            br[i] *= g;
            bi[i] *= g;
          }
          changed = true;
        }
        if (changed) {
          // where the screen is: the local strength of its own frequencies (red + green + blue), so type or a picture
          // beside it in the same tile is left as it was. cr, ci: those bins of the spectrum as it came, the rest 0
          cr.fill(0);
          ci.fill(0);
          for (const i of fbins) {
            const j = mir[i],
              rr = (ar0[i] + ar0[j]) / 2,
              ri = (ai0[i] - ai0[j]) / 2,
              gr = (ai0[i] + ai0[j]) / 2,
              gi = (ar0[j] - ar0[i]) / 2;
            cr[i] = rr + gr + br0[i];
            ci[i] = ri + gi + bi0[i];
          }
          fft(ar, ai, true);
          fft(br, bi, true);
          fft(cr, ci, true);
          changedTiles++;
          dsLoad(px, w, H, oy, xs, ys, N, win, P, e2, w2, e, false); // P, e2, w2: the windowed tile as it was
          for (let i = 0; i < n2; i++) {
            const g = win[(i / N) | 0] * win[i % N],
              v = cr[i] / n2;
            e[i] = (v * v) / Math.max(g * g, 0.02);
          }
          dsBox(e, sc2, N, 8);
          for (let i = 0; i < n2; i++) {
            const t = Math.min(1, Math.max(0, (Math.sqrt(e[i]) - 8) / 16)),
              m = t * t * (3 - 2 * t),
              k = 1 - m;
            ar[i] = (m * ar[i]) / n2 + k * P[i];
            ai[i] = (m * ai[i]) / n2 + k * e2[i];
            br[i] = (m * br[i]) / n2 + k * w2[i];
            e[i] = m;
          }
          // the light kept: smoothing a dot pattern in stored (gamma-encoded) values darkens it, as a pattern's tone is the
          // light its dots and paper reflect together. So in linear light the local mean (over about a screen period) is
          // brought back to the original's; where nothing was removed nothing changes
          let mm = 0;
          for (let i = 0; i < n2; i++) if (e[i] > mm) mm = e[i];
          if (mm > 0.01)
            for (const [o, f] of [
              [P, ar],
              [e2, ai],
              [w2, br],
            ]) {
              for (let i = 0; i < n2; i++) {
                if (!(e[i] > 0)) {
                  ar0[i] = 0;
                  continue;
                }
                const g = Math.max(1e-3, win[(i / N) | 0] * win[i % N]);
                let v = f[i] / g,
                  l;
                if (v >= 0 && v < 256) {
                  const x = v * 16,
                    j = x | 0;
                  l = TL[j] + (x - j) * (TL[j + 1] - TL[j]);
                } else l = dsLinF(v);
                ai0[i] = l;
                v = o[i] / g;
                if (v >= 0 && v < 256) {
                  const x = v * 16,
                    j = x | 0;
                  ar0[i] = TL[j] + (x - j) * (TL[j + 1] - TL[j]) - l;
                } else ar0[i] = dsLinF(v) - l;
              }
              dsBox(ar0, sc2, N, Rb);
              for (let i = 0; i < n2; i++) {
                const m = e[i];
                if (!(m > 0)) continue;
                const g = win[(i / N) | 0] * win[i % N],
                  wt = m * Math.min(1, g / 0.1),
                  gg = Math.max(1e-3, g);
                if (!(wt > 0)) continue;
                const l = ai0[i] + wt * ar0[i];
                let v;
                if (l >= 0 && l < 256) {
                  const x = l * 16,
                    j = x | 0;
                  v = TE[j] + (x - j) * (TE[j + 1] - TE[j]);
                } else v = dsEncF(l);
                f[i] = v * gg;
              }
            }
        } else dsLoad(px, w, H, oy, xs, ys, N, win, ar, ai, br, bi, false); // nothing to remove: the windowed tile as it was
      }
      const sc = 1;
      for (let y = Math.max(0, r0 - ys); y < Math.min(N, r1 - ys); y++) {
        const o = (ys + y - r0) * w;
        for (let x = Math.max(0, -xs); x < Math.min(N, w - xs); x++) {
          const i = y * N + x,
            k = (o + xs + x) * 3;
          acc[k] += ar[i] * sc;
          acc[k + 1] += ai[i] * sc;
          acc[k + 2] += br[i] * sc;
        }
      }
    }
  }
  for (let y = r0; y < r1; y++)
    for (let x = 0; x < w; x++) {
      const k = ((y - r0) * w + x) * 3,
        o = ((y - oy) * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const v = Math.round(acc[k + c]);
        px[o + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
  return changedTiles;
}
// ---- impulse noise (salt and pepper, dead and hot pixels) ------------------------------
// Made on the CPU, in workers (one strip each), once per setting, and kept on the photo as a cleaned source.
// strength 1..100 sets the detector threshold (7 robust sigmas down to 2); window 3 or 5 is the detection window.
export const impulseOpts = p => (!(p.impulse > 0) ? null : { k: +(7 - (5 * Math.min(100, p.impulse)) / 100).toFixed(2), R: p.impulseWin === 5 ? 2 : 1 });
const IMP_HALO = 8; // rows a strip needs around it: restoration looks up to 6 rows away, at flags that look 2 further
const IMP = { pool: /** @type {Worker[] | null} */ (null), failed: false };
function impulsePool() {
  if (IMP.pool || IMP.failed) return IMP.pool;
  try {
    const code =
      [impulseDenoise, dsFFT, dsLoad, dsWin, dsSpan, dsBox, dsMask, dsLinF, dsEncF, dsTab, descreenRows].map(f => f.toString()).join('\n') +
      '\nonmessage = e => { const d = e.data, px = new Uint8Array(d.buf); const n = d.op === "ds" ? descreenRows(px, d.w, d.H, d.oy, d.r0, d.r1, d.N, d.peaks, d.fund, d.s, d.f0) : impulseDenoise(px, d.w, d.h, d.k, d.R, d.r0, d.r1); postMessage({ id: d.id, buf: d.buf, n }, [d.buf]); };';
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
    IMP.pool = Array.from({ length: n }, () => new Worker(url));
    IMP.seq = 0;
  } catch (e) {
    IMP.failed = true;
    IMP.pool = null;
  }
  return IMP.pool;
}
// cleans RGBA bytes in place; resolves the number of pixels restored. In workers, one strip of rows each, with the
// IMP_HALO rows around it that it reads. Every strip is worked on its own copy, and px is written only once all are
// done: a strip reads the rows of the strips beside it as they were. If a worker fails, the pool is stopped, and the
// strips not yet back are done here one at a time, so no strip is cleaned twice
export async function impulseRun(px, w, h, k, R) {
  const pool = h >= 256 ? impulsePool() : null;
  if (!pool) return impulseDenoise(px, w, h, k, R);
  const rows = Math.ceil(h / pool.length),
    row = w * 4,
    strips = [];
  for (let y0 = 0; y0 < h; y0 += rows) strips.push([y0, Math.min(h, y0 + rows)]);
  const span = (y0, y1) => [Math.max(0, y0 - IMP_HALO), Math.min(h, y1 + IMP_HALO)];
  const here = (y0, y1) => {
    const [a, b] = span(y0, y1),
      q = px.slice(a * row, b * row);
    return { buf: q.buffer, a, n: impulseDenoise(q, w, b - a, k, R, y0 - a, y1 - a) };
  };
  const stops = [];
  let dead = false;
  const kill = () => {
    if (dead) return;
    dead = true;
    IMP.failed = true;
    if (IMP.pool) IMP.pool.forEach(wk => wk.terminate());
    IMP.pool = null;
    stops.forEach(f => f());
  };
  const jobs = strips.map(
    ([y0, y1], j) =>
      new Promise(res => {
        // null: the strip is to be done here
        const wk = pool[j],
          [a, b] = span(y0, y1),
          id = ++IMP.seq,
          buf = px.slice(a * row, b * row).buffer;
        const off = () => {
          wk.removeEventListener('message', on);
          wk.removeEventListener('error', err);
        };
        const on = e => {
          if (e.data.id !== id) return;
          off();
          res({ buf: e.data.buf, a, n: e.data.n });
        };
        const err = () => {
          off();
          res(null);
          kill();
        };
        stops.push(() => {
          off();
          res(null);
        });
        wk.addEventListener('message', on);
        wk.addEventListener('error', err);
        try {
          wk.postMessage({ id, buf, w, h: b - a, k, R, r0: y0 - a, r1: y1 - a }, [buf]);
        } catch (e) {
          err();
        }
      }),
  );
  const out = await Promise.all(jobs);
  for (let j = 0; j < strips.length; j++) if (!out[j]) out[j] = here(...strips[j]);
  strips.forEach(([y0, y1], j) => px.set(new Uint8Array(out[j].buf, (y0 - out[j].a) * row, (y1 - y0) * row), y0 * row));
  return out.reduce((n, r) => n + r.n, 0);
}
// descreen in workers, one strip of rows each (on multiples of half a tile, with the rows around it that its tiles
// read); resolves the number of tiles changed. o: the screen (screenEst) with s (strength 0..1) and f0 (roll-off, bins).
// Every strip is worked on its own copy, and px is written only once all are done: a strip reads the rows of the strips
// beside it as they were. If a worker fails, the pool is stopped, and the strips not yet back are done here one at a
// time, so the main thread holds one strip's working memory, not the whole frame's
export async function descreenRun(px, w, h, o) {
  const pool = h >= 512 && w * h >= 1e6 ? impulsePool() : null,
    S = o.N / 2,
    row = w * 4;
  if (!pool) return descreenRows(px, w, h, 0, 0, h, o.N, o.peaks, o.fund, o.s, o.f0);
  const rows = Math.ceil(h / pool.length / S) * S,
    strips = [];
  for (let r0 = 0; r0 < h; r0 += rows) strips.push([r0, Math.min(h, r0 + rows)]);
  const here = (r0, r1) => {
    const [a, b] = dsSpan(r0, r1, o.N, h),
      q = px.slice(a * row, b * row);
    return { buf: q.buffer, a, n: descreenRows(q, w, h, a, r0, r1, o.N, o.peaks, o.fund, o.s, o.f0) };
  };
  const stops = [];
  let dead = false;
  const kill = () => {
    if (dead) return;
    dead = true;
    IMP.failed = true;
    if (IMP.pool) IMP.pool.forEach(wk => wk.terminate());
    IMP.pool = null;
    stops.forEach(f => f());
  };
  const jobs = strips.map(
    ([r0, r1], j) =>
      new Promise(res => {
        // null: the strip is to be done here
        const wk = pool[j],
          [a, b] = dsSpan(r0, r1, o.N, h),
          id = ++IMP.seq,
          buf = px.slice(a * row, b * row).buffer;
        const off = () => {
          wk.removeEventListener('message', on);
          wk.removeEventListener('error', err);
        };
        const on = e => {
          if (e.data.id !== id) return;
          off();
          res({ buf: e.data.buf, a, n: e.data.n });
        };
        const err = () => {
          off();
          res(null);
          kill();
        };
        stops.push(() => {
          off();
          res(null);
        });
        wk.addEventListener('message', on);
        wk.addEventListener('error', err);
        try {
          wk.postMessage({ op: 'ds', id, buf, w, H: h, oy: a, r0, r1, N: o.N, peaks: o.peaks, fund: o.fund, s: o.s, f0: o.f0 }, [buf]);
        } catch (e) {
          err();
        }
      }),
  );
  const out = await Promise.all(jobs);
  for (let j = 0; j < strips.length; j++) if (!out[j]) out[j] = here(...strips[j]);
  strips.forEach(([r0, r1], j) => px.set(new Uint8Array(out[j].buf, (r0 - out[j].a) * row, (r1 - r0) * row), r0 * row));
  return out.reduce((n, r) => n + r.n, 0);
}
// the halftone screen of a source, found once per source (Auto's statistics find it for the working copy). The 8-pixel
// JPEG grid is only where the file was saved: at its own size, not after a resize
export function screenFor(img, src, px, w, h) {
  const c = img.scr;
  if (c && c.src === src) return c.r;
  /** @type {ReturnType<typeof screenEst>} */
  let r = null;
  try {
    r = screenEst(px, w, h, !src.hdr && Math.abs((img.origW || img.w) - w) <= 1);
  } catch (e) {
    console.warn('halftone detection failed', e);
  }
  img.scr = { src, r };
  return r;
}
// the screen's own frequency, where the roll-off starts; none when the scan undersamples the screen (under 2.6 px: what
// lies above it is folded back over the picture) or for a coarse one (over 12 px, a poster seen close)
export const screenF0 = r => (r.pitch >= 2.6 && r.pitch <= 12 ? r.N / r.pitch : 0);
export const descreenOpts = p => (!(p.descreen > 0) ? null : { s: +(Math.min(100, p.descreen) / 100).toFixed(2) });
