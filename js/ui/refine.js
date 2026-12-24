// Refined masks: guided filter and band solve against the full-resolution picture, feather and edge shift, the snapping brush, overlay modes and the detected masks (skin, sky, subject). Moved out of vignette.js without changes.

import { MAXM, MASK_RES } from '../core/constants.js';
import { clamp, el, icon } from '../core/util.js';
import { store, S, state, __last } from '../core/state.js';
import { boxBlur, upsampleMask, skinMask, subjectMask, SCENERY, newMask } from '../core/model.js';
import { skyMask } from '../core/analysis.js';
import { GL } from '../app/gl.js';
import { syncAll, syncers, invalidate, schedule, isPhone } from '../app/render.js';
import { commit } from '../app/history.js';
import { slider, seg } from './components.js';
import { selMask } from './masks.js';
import { toast, busy } from './toast.js';
import { geodesic } from '../core/region.js';
import { hooks } from '../core/hooks.js';

// ---- masks, refined: edges against the full-resolution picture, feather and edge shift, a refine brush that snaps,
// overlay modes, and a skin detector. A rough mask (Claude's boxes and points grown in the page, a detector, a brush)
// becomes a mask whose edge follows the hair, the leaves and the roofline.
const REFINE_LONG = 1280; // the guide is read from the full-resolution source at this long edge (the raster is 768^2)
function refinePlanes(img) {
  if (img._rp && img._rp.src === img.src && img._rp.w) return img._rp;
  const sp = hooks.sourcePixels(img, Math.min(REFINE_LONG, Math.max(img.w, img.h)));
  if (!sp || !(sp.w > 0 && sp.h > 0)) return null; // no source to read the guide from: callers leave the mask as it is
  const { px, w, h } = sp,
    n = w * h,
    R = new Float32Array(n),
    G = new Float32Array(n),
    B = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    R[i] = px[i * 4] / 255;
    G[i] = px[i * 4 + 1] / 255;
    B[i] = px[i * 4 + 2] / 255;
  }
  img._rp = { src: img.src, R, G, B, w, h };
  return img._rp;
}
// colour guided filter (He, Sun, Tang): the output is locally a linear function of the RGB guide, so the mask takes
// the guide's edges. Solves a 3x3 system per pixel.
function guidedRGB(R, G, B, p, w, h, r, eps) {
  const n = w * h,
    bb = a => boxBlur(a, w, h, r),
    mul = (a, b) => {
      const o = new Float32Array(n);
      for (let i = 0; i < n; i++) o[i] = a[i] * b[i];
      return o;
    };
  const mR = bb(R),
    mG = bb(G),
    mB = bb(B),
    mp = bb(p),
    mRp = bb(mul(R, p)),
    mGp = bb(mul(G, p)),
    mBp = bb(mul(B, p));
  const vRR = bb(mul(R, R)),
    vRG = bb(mul(R, G)),
    vRB = bb(mul(R, B)),
    vGG = bb(mul(G, G)),
    vGB = bb(mul(G, B)),
    vBB = bb(mul(B, B));
  const aR = new Float32Array(n),
    aG = new Float32Array(n),
    aB = new Float32Array(n),
    b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const rr = vRR[i] - mR[i] * mR[i] + eps,
      rg = vRG[i] - mR[i] * mG[i],
      rb = vRB[i] - mR[i] * mB[i],
      gg = vGG[i] - mG[i] * mG[i] + eps,
      gb = vGB[i] - mG[i] * mB[i],
      bb2 = vBB[i] - mB[i] * mB[i] + eps;
    const cR = mRp[i] - mR[i] * mp[i],
      cG = mGp[i] - mG[i] * mp[i],
      cB = mBp[i] - mB[i] * mp[i];
    const i00 = gg * bb2 - gb * gb,
      i01 = gb * rb - rg * bb2,
      i02 = rg * gb - gg * rb,
      i11 = rr * bb2 - rb * rb,
      i12 = rb * rg - rr * gb,
      i22 = rr * gg - rg * rg,
      det = rr * i00 + rg * i01 + rb * i02;
    const k = Math.abs(det) > 1e-12 ? 1 / det : 0;
    aR[i] = (i00 * cR + i01 * cG + i02 * cB) * k;
    aG[i] = (i01 * cR + i11 * cG + i12 * cB) * k;
    aB[i] = (i02 * cR + i12 * cG + i22 * cB) * k;
    b[i] = mp[i] - aR[i] * mR[i] - aG[i] * mG[i] - aB[i] * mB[i];
  }
  const maR = bb(aR),
    maG = bb(aG),
    maB = bb(aB),
    mb = bb(b),
    q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = clamp(maR[i] * R[i] + maG[i] * G[i] + maB[i] * B[i] + mb[i], 0, 1);
  return q;
}
// a MASK_RES raster <-> a float grid of any size
export function rasterToGrid(ras, w, h) {
  const q = new Float32Array(w * h),
    M = MASK_RES;
  for (let y = 0; y < h; y++) {
    const fy = ((y + 0.5) / h) * M - 0.5,
      y0 = clamp(Math.floor(fy), 0, M - 1),
      y1 = Math.min(M - 1, y0 + 1),
      ty = clamp(fy - y0, 0, 1);
    for (let x = 0; x < w; x++) {
      const fx = ((x + 0.5) / w) * M - 0.5,
        x0 = clamp(Math.floor(fx), 0, M - 1),
        x1 = Math.min(M - 1, x0 + 1),
        tx = clamp(fx - x0, 0, 1);
      q[y * w + x] = ((ras[y0 * M + x0] * (1 - tx) + ras[y0 * M + x1] * tx) * (1 - ty) + (ras[y1 * M + x0] * (1 - tx) + ras[y1 * M + x1] * tx) * ty) / 255;
    }
  }
  return q;
}
function gridToRaster(q, w, h) {
  // area average when the grid is finer than the raster, bilinear when coarser
  if (w <= MASK_RES && h <= MASK_RES) return upsampleMask(q, w, h);
  const M = MASK_RES,
    out = new Uint8Array(M * M),
    sx = w / M,
    sy = h / M;
  for (let y = 0; y < M; y++) {
    const ya = Math.floor(y * sy),
      yb = Math.max(ya + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < M; x++) {
      const xa = Math.floor(x * sx),
        xb = Math.max(xa + 1, Math.floor((x + 1) * sx));
      let s = 0,
        c = 0;
      for (let yy = ya; yy < Math.min(h, yb); yy++)
        for (let xx = xa; xx < Math.min(w, xb); xx++) {
          s += q[yy * w + xx];
          c++;
        }
      out[y * M + x] = Math.round(clamp(c ? s / c : 0, 0, 1) * 255);
    }
  }
  return out;
}
// refine a rough raster: only the band around its edge is re-solved, against the full-resolution colours
// a wide band: re-decide every pixel near the edge by which side reaches it more cheaply, travel being dear across
// the picture's edges (a roofline, a sleeve); fixes a rough mask that is tens of pixels out, not just its anti-aliasing
function bandSolve(R, G, B, w, h, hard, W) {
  const n = w * h,
    near = boxBlur(hard, w, h, W),
    band = new Uint8Array(n),
    cost = new Float32Array(n),
    fgS = [],
    bgS = [],
    block = new Uint8Array(n).fill(1);
  for (let i = 0; i < n; i++) band[i] = near[i] > 0.002 && near[i] < 0.998 ? 1 : 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (band[i]) {
        block[i] = 0;
        continue;
      }
      const nb = (x > 0 && band[i - 1]) || (x < w - 1 && band[i + 1]) || (y > 0 && band[i - w]) || (y < h - 1 && band[i + w]);
      if (nb) {
        block[i] = 0;
        (hard[i] ? fgS : bgS).push(i);
      }
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (block[i]) continue;
      const r = x < w - 1 ? i + 1 : i,
        d = y < h - 1 ? i + w : i;
      const g =
        Math.max(Math.abs(R[r] - R[i]) + Math.abs(G[r] - G[i]) + Math.abs(B[r] - B[i]), Math.abs(R[d] - R[i]) + Math.abs(G[d] - G[i]) + Math.abs(B[d] - B[i])) *
        0.6;
      cost[i] = 0.004 + g * 1.2 + g * g * 60;
    }
  if (!fgS.length || !bgS.length) return hard;
  const Df = geodesic(cost, w, h, fgS, block),
    Db = geodesic(cost, w, h, bgS, block),
    out = hard.slice();
  for (let i = 0; i < n; i++) if (band[i]) out[i] = Df[i] < Db[i] ? 1 : 0;
  return out;
}
export function refineRaster(img, ras, o) {
  o = o || {};
  const T = performance.now(),
    pl = refinePlanes(img);
  if (!pl) return ras;
  const { R, G, B, w, h } = pl,
    n = w * h,
    m = rasterToGrid(ras, w, h);
  let hard = new Float32Array(n);
  for (let i = 0; i < n; i++) hard[i] = m[i] > 0.5 ? 1 : 0;
  if (o.wide) hard = bandSolve(R, G, B, w, h, hard, Math.max(3, Math.round(o.wide * Math.max(w, h))));
  const band = Math.max(2, Math.round(((o.band || 1) * Math.max(w, h)) / 160)),
    near = boxBlur(hard, w, h, band);
  const q = guidedRGB(R, G, B, hard, w, h, Math.max(2, Math.round(Math.max(w, h) / 320)), o.eps || 0.0012);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const edge = near[i] > 0.01 && near[i] < 0.99;
    out[i] = edge ? clamp((q[i] - 0.5) * 1.8 + 0.5, 0, 1) : hard[i];
  }
  __last.refine = { w, h, band, wide: o.wide || 0, ms: Math.round(performance.now() - T) };
  return gridToRaster(out, w, h);
}
// feather and edge shift, always from the mask's refined base so they can be moved back and forth
export function applyEdge(m) {
  if (!m.base) m.base = m.raster;
  const M = MASK_RES,
    n = M * M,
    s = m.edgeShift || 0,
    f = m.edgeFeather || 0;
  if (!s && !f) {
    m.raster = m.base;
    state.uploaded = [];
    return;
  }
  let g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = m.base[i] / 255;
  if (s) {
    const r = Math.max(1, Math.round(((Math.abs(s) / 50) * M) / 48));
    g = boxBlur(g, M, M, r);
    const t = 0.5 - (s / 100) * 0.9,
      k = 1 / 0.18;
    for (let i = 0; i < n; i++) g[i] = clamp((g[i] - t) * k + 0.5, 0, 1);
  }
  if (f) {
    const r = Math.max(1, Math.round(((f / 100) * M) / 30));
    g = boxBlur(boxBlur(g, M, M, r), M, M, r);
  }
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(g[i] * 255);
  m.raster = out;
  state.uploaded = [];
}
export function refineSel() {
  const m = selMask();
  if (!m || !m.raster || !GL) return false;
  busy(true, 'Refining the edge', 0.5);
  try {
    m.base = refineRaster(S.cur, m.base || m.raster);
    applyEdge(m);
    m.refined = true;
  } finally {
    busy(false);
  }
  invalidate(1);
  syncAll();
  commit('Refine edge: ' + m.name);
  return true;
}
// a rough mask becomes a refined, editable mask
export function placeRefined(ras, name, adj) {
  if (state.P.masks.length >= MAXM) {
    toast('A photo can carry ' + MAXM + ' masks. Delete one to add another.');
    return null;
  }
  const m = newMask('brush', { name: String(name || 'Selection').slice(0, 40), raster: ras });
  m.base = ras;
  m.refined = true;
  m.edgeShift = 0;
  m.edgeFeather = 0;
  if (adj) Object.assign(m.adj, adj);
  state.P.masks.push(m);
  S.sel = state.P.masks.length - 1;
  S.overlay = true;
  state.uploaded = [];
  hooks.showMasksPanel();
  syncAll();
  invalidate(1);
  commit('Select: ' + m.name);
  return m;
}
export function addDetected(kind) {
  if (!S.cur || !GL) return null;
  /** @type {{ raster: Uint8Array, cover: number } | null} */
  let r = null,
    name = kind;
  if (kind === 'skin') {
    r = skinMask(S.cur);
    name = 'Skin';
    if (r.cover < 0.003) {
      toast('No skin tones found in this photo');
      return null;
    }
  } else if (kind === 'sky') {
    r = skyMask(S.cur);
    name = 'Sky';
    if (r.cover < 0.01) {
      toast('No sky found in this photo');
      return null;
    }
  } else if (kind === 'subject') {
    r = subjectMask(S.cur);
    name = 'Subject';
    if (r.cover < 0.01) {
      toast('No clear subject found');
      return null;
    }
  }
  if (!r) return null; // a kind it does not know
  busy(true, 'Refining the edge', 0.5);
  let ras;
  try {
    ras = refineRaster(S.cur, r.raster, { wide: kind === 'skin' ? 0 : 0.01 });
  } finally {
    busy(false);
  }
  const wide = 'scenery' in r && r.scenery;
  const m = placeRefined(ras, name);
  if (m)
    toast(
      name +
        ': ' +
        Math.round(maskCover(ras) * 100) +
        '% of the frame, edges refined. ' +
        (wide ? SCENERY + ' ' : '') +
        (isPhone() ? 'Paint or Erase to fix it.' : 'Paint to add, Alt-paint to remove.'),
      wide ? 4200 : 2800,
    );
  return m;
}
export const maskCover = ras => {
  let s = 0;
  for (let i = 0; i < ras.length; i++) s += ras[i];
  return s / ras.length / 255;
};
// ---- the refine brush: paint roughly, the stroke's area snaps to the picture's edges when you lift ----------------
export function snapStroke(m, pre, path) {
  if (!m || !pre || !m.raster || !GL) return;
  const M = MASK_RES,
    cur = m.raster;
  let x0 = M,
    y0 = M,
    x1 = -1,
    y1 = -1,
    any = 0;
  for (let y = 0; y < M; y++)
    for (let x = 0; x < M; x++) {
      const i = y * M + x;
      if (Math.abs(cur[i] - pre[i]) > 8) {
        any++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  if (!any) return;
  // work in the stroke's box: the brush path is the seed, travel is cheap in smooth tones and dear across an edge,
  // and what the stroke covered beyond a real edge is given back
  x0 = Math.max(0, x0 - 2);
  y0 = Math.max(0, y0 - 2);
  x1 = Math.min(M - 1, x1 + 2);
  y1 = Math.min(M - 1, y1 + 2);
  const pl = refinePlanes(S.cur);
  if (!pl) return;
  const w = x1 - x0 + 1,
    h = y1 - y0 + 1,
    n = w * h,
    { R, G, B, w: pw, h: ph } = pl,
    col = new Float32Array(n * 3),
    foot = new Uint8Array(n);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = Math.min(pw - 1, Math.floor(((x + x0 + 0.5) / M) * pw)),
        sy = Math.min(ph - 1, Math.floor(((y + y0 + 0.5) / M) * ph)),
        j = sy * pw + sx,
        i = y * w + x;
      col[i * 3] = R[j];
      col[i * 3 + 1] = G[j];
      col[i * 3 + 2] = B[j];
      foot[i] = Math.abs(cur[(y + y0) * M + x + x0] - pre[(y + y0) * M + x + x0]) > 8 ? 1 : 0;
    }
  const cost = new Float32Array(n);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        r = x < w - 1 ? i + 1 : i,
        d = y < h - 1 ? i + w : i;
      const g = Math.max(
        Math.hypot(col[r * 3] - col[i * 3], col[r * 3 + 1] - col[i * 3 + 1], col[r * 3 + 2] - col[i * 3 + 2]),
        Math.hypot(col[d * 3] - col[i * 3], col[d * 3 + 1] - col[i * 3 + 1], col[d * 3 + 2] - col[i * 3 + 2]),
      );
      cost[i] = 0.004 + g * 1.2 + g * g * 60;
    }
  const seeds = [];
  for (const [u, v] of path || []) {
    const x = Math.round(u * M) - x0,
      y = Math.round(v * M) - y0;
    if (x >= 0 && y >= 0 && x < w && y < h && foot[y * w + x]) seeds.push(y * w + x);
  }
  if (!seeds.length) for (let i = 0; i < n; i += 7) if (foot[i]) seeds.push(i);
  const block = new Uint8Array(n);
  for (let i = 0; i < n; i++) block[i] = foot[i] ? 0 : 1;
  const D = geodesic(cost, w, h, seeds, block),
    T = 0.5,
    out = new Uint8Array(cur);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!foot[i]) continue;
      const k = clamp((T * 1.4 - D[i]) / (T * 0.8), 0, 1),
        j = (y + y0) * M + x + x0;
      out[j] = Math.round(pre[j] + (cur[j] - pre[j]) * k);
    }
  // and a light guided pass along what is left, so the new edge is smooth
  const ref = refineRaster(S.cur, out, { band: 0.8 });
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const j = (y + y0) * M + x + x0;
      if (foot[y * w + x]) out[j] = ref[j];
    }
  m.raster = out;
  m.base = out;
  m.edgeShift = 0;
  m.edgeFeather = 0;
  state.uploaded = [];
  invalidate(1);
  __last.snap = { changed: any, box: [w, h], seeds: seeds.length };
}
// ---- overlay modes ----------------------------------------------------------------------------------------------
const OV_MODES = [
  ['red', 'Red'],
  ['bw', 'Mask'],
  ['edge', 'Edge'],
];
export function setOvMode(v) {
  S.ovMode = v;
  store.set('ovMode', v);
  S.overlay = true;
  hooks.showMasksPanel();
  syncAll();
  invalidate(1);
  schedule();
}
// the editor rows for raster masks: refine, feather, shift; the overlay modes for every mask
export function buildMaskEdge(ed) {
  const wrap = el('div', 'medge');
  wrap.id = 'mask-edge';
  const r1 = el('div', 'row');
  r1.style.cssText = 'margin:6px 0 4px;flex-wrap:wrap;gap:6px';
  const rf = el('button', 'chip');
  rf.type = 'button';
  rf.id = 'mask-refine';
  rf.append(icon('wand'), el('span', null, 'Refine edge'));
  rf.title = 'Snap the edge to the picture, using the full-resolution colours';
  rf.onclick = refineSel;
  const sn = el('button', 'chip');
  sn.type = 'button';
  sn.id = 'mask-snap';
  sn.append(icon('snap'), el('span', null, 'Snap strokes'));
  sn.title = 'Brush strokes snap to edges when you lift';
  sn.onclick = () => {
    S.brush.snap = !S.brush.snap;
    store.set('brushSnap', S.brush.snap);
    syncAll();
  };
  syncers.push(() => sn.classList.toggle('on', !!S.brush.snap));
  r1.append(rf, sn);
  wrap.appendChild(r1);
  const es = (k, label, min, max) =>
    slider({
      id: 'mask-' + k,
      label,
      name: 'Mask ' + label.toLowerCase(),
      min,
      max,
      def: 0,
      get: () => (selMask() ? selMask()[k] || 0 : 0),
      set: v => {
        const m = selMask();
        if (!m || !m.raster) return;
        m[k] = v;
        applyEdge(m);
        invalidate(1);
      },
    });
  wrap.append(es('edgeFeather', 'Feather', 0, 100), es('edgeShift', 'Shift edge', -50, 50));
  ed.insertBefore(wrap, ed.querySelector('#mask-op') ? ed.querySelector('#mask-op').nextSibling : ed.firstChild);
  const ov = el('div', 'frow sm');
  ov.id = 'ov-mode';
  ov.append(
    el('span', null, 'Overlay'),
    seg(OV_MODES, () => S.ovMode || 'red', setOvMode),
  );
  ed.insertBefore(ov, wrap);
  syncers.push(() => {
    const m = selMask();
    wrap.hidden = !(m && m.type === 'brush' && m.raster);
  });
}
