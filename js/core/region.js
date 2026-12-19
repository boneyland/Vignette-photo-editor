// Edge-aware region growing: geodesic distance in OKLab from seed points, guided-filter edges (moved from vignette.js, step 4.9).
import { clamp } from './util.js';
import { finishMask, keepLargest, oklab, toLin } from './model.js';
import { hooks } from './hooks.js';

export function geodesic(cost, w, h, seeds, block) {
  // Dijkstra with an indexed binary heap (decrease-key), so the heap never holds more than one entry per pixel
  const n = w * h,
    D = new Float32Array(n).fill(1e9),
    H = new Int32Array(n),
    pos = new Int32Array(n).fill(-1);
  let hn = 0;
  const sw = (a, b) => {
    const t = H[a];
    H[a] = H[b];
    H[b] = t;
    pos[H[a]] = a;
    pos[H[b]] = b;
  };
  const up = k => {
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (D[H[p]] <= D[H[k]]) break;
      sw(p, k);
      k = p;
    }
  };
  const down = k => {
    for (;;) {
      const l = 2 * k + 1,
        r = l + 1;
      let m = k;
      if (l < hn && D[H[l]] < D[H[m]]) m = l;
      if (r < hn && D[H[r]] < D[H[m]]) m = r;
      if (m === k) break;
      sw(m, k);
      k = m;
    }
  };
  const set = (i, d) => {
    D[i] = d;
    if (pos[i] < 0) {
      H[hn] = i;
      pos[i] = hn;
      up(hn++);
    } else up(pos[i]);
  };
  for (const i of seeds) if (i >= 0 && i < n && !(block && block[i]) && D[i] > 0) set(i, 0);
  while (hn > 0) {
    const i = H[0];
    hn--;
    pos[i] = -2;
    if (hn > 0) {
      H[0] = H[hn];
      pos[H[0]] = 0;
      down(0);
    }
    const d = D[i],
      x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i + w < n ? i + w : -1]) {
      if (j < 0 || pos[j] === -2 || (block && block[j])) continue;
      const nd = d + 0.5 * (cost[i] + cost[j]);
      if (nd < D[j]) set(j, nd);
    }
  }
  return D;
}
// fg / bg: [[u,v]] source uv; boxes: [[u0,v0,u1,v1]] source uv. Returns {q (soft 0..1 grid), Df, w, h, cover}
export function growRegion(img, fg, bg, boxes) {
  const { px, w, h } = hooks.sourcePixels(img, 420),
    n = w * h;
  const L = new Float32Array(n),
    A = new Float32Array(n),
    B = new Float32Array(n),
    Y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = toLin(px[i * 4] / 255),
      g = toLin(px[i * 4 + 1] / 255),
      b = toLin(px[i * 4 + 2] / 255),
      o = oklab(r, g, b);
    L[i] = o[0];
    A[i] = o[1] * 1.6;
    B[i] = o[2] * 1.6;
    Y[i] = px[i * 4 + 1] / 255;
  }
  // a local edge strength per pixel: big colour steps are expensive to cross
  const cost = new Float32Array(n);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        r = x < w - 1 ? i + 1 : i,
        d = y < h - 1 ? i + w : i;
      const g1 = Math.hypot(L[r] - L[i], A[r] - A[i], B[r] - B[i]),
        g2 = Math.hypot(L[d] - L[i], A[d] - A[i], B[d] - B[i]),
        g = Math.max(g1, g2);
      cost[i] = 0.004 + g * 1.2 + g * g * 60;
    }
  const idx = ([u, v]) => clamp(Math.round(v * (h - 1)), 0, h - 1) * w + clamp(Math.round(u * (w - 1)), 0, w - 1);
  /** @type {Uint8Array | null} */
  let block = null;
  const fgS = fg.map(idx),
    bgS = bg.map(idx);
  if (boxes && boxes.length) {
    // everything well outside the boxes is background; the ring just outside them seeds it
    block = new Uint8Array(n).fill(1);
    for (const [u0, v0, u1, v1] of boxes) {
      const mx = (u1 - u0) * 0.06 + 0.01,
        my = (v1 - v0) * 0.06 + 0.01,
        x0 = clamp(Math.floor((u0 - mx) * w), 0, w - 1),
        x1 = clamp(Math.ceil((u1 + mx) * w), 0, w - 1),
        y0 = clamp(Math.floor((v0 - my) * h), 0, h - 1),
        y1 = clamp(Math.ceil((v1 + my) * h), 0, h - 1);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) block[y * w + x] = 0;
      for (const [cu, cv] of [
        [(u0 + u1) / 2, (v0 + v1) / 2],
        [u0 + (u1 - u0) * 0.35, (v0 + v1) / 2],
        [u0 + (u1 - u0) * 0.65, (v0 + v1) / 2],
        [(u0 + u1) / 2, v0 + (v1 - v0) * 0.35],
        [(u0 + u1) / 2, v0 + (v1 - v0) * 0.65],
      ])
        if (!fg.length) fgS.push(idx([cu, cv]));
    }
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (block[i]) continue;
        const edge =
          (x > 0 && block[i - 1]) ||
          (x < w - 1 && block[i + 1]) ||
          (y > 0 && block[i - w]) ||
          (y < h - 1 && block[i + w]) ||
          x === 0 ||
          y === 0 ||
          x === w - 1 ||
          y === h - 1;
        if (edge) bgS.push(i);
      }
  }
  if (!bgS.length) {
    // no background hint: the frame's border, away from the seeds
    const far = i => fg.every(([u, v]) => Math.hypot((i % w) / w - u, Math.floor(i / w) / h - v) > 0.18);
    for (let x = 0; x < w; x += 3) {
      if (far(x)) bgS.push(x);
      if (far((h - 1) * w + x)) bgS.push((h - 1) * w + x);
    }
    for (let y = 0; y < h; y += 3) {
      if (far(y * w)) bgS.push(y * w);
      if (far(y * w + w - 1)) bgS.push(y * w + w - 1);
    }
  }
  const Df = geodesic(cost, w, h, fgS, block),
    Db = geodesic(cost, w, h, bgS, null);
  const g = new Float32Array(n);
  let cov = 0;
  for (let i = 0; i < n; i++) {
    const a = Df[i],
      b = Db[i];
    const p = block && block[i] ? 0 : b / (a + b + 1e-6);
    g[i] = clamp((p - 0.42) / 0.16, 0, 1);
  }
  const hard = new Uint8Array(n);
  for (let i = 0; i < n; i++) hard[i] = g[i] > 0.5 ? 1 : 0;
  keepLargest(hard, w, h);
  for (let i = 0; i < n; i++) if (!hard[i]) g[i] *= 0.15;
  const q = finishMask(Y, g, w, h, { feather: 8 });
  for (let i = 0; i < n; i++) cov += q[i];
  let mx = 0;
  for (let i = 0; i < n; i++) if (q[i] > 0.5 && Df[i] < 1e8 && Df[i] > mx) mx = Df[i];
  return { q, Df, w, h, cover: cov / n, maxD: mx || 1 };
}
