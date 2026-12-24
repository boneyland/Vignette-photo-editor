// Direct interactions on the photo: the pointer handlers, the overlay, hold to compare, touch to adjust, painting light and shadow, the 100% loupe,
// pan inertia, the develop-in animation and the shimmer, and the steerable looks of Simple mode (docs/es-modules-migration.md, step 3.5).
import { MAXM, MASK_RES, LOOK_AMT0 } from '../core/constants.js';
import { clamp, $, el, ctx2d } from '../core/util.js';
import { store, S, state, curPhoto } from '../core/state.js';
import { HSL_BANDS, HSL_HUES, NAMES, frameSize, lookById, m3ap, moodOf, newMask, oklab, outSize, toLin, wbFromColor } from '../core/model.js';
import { E, GL } from '../app/gl.js';
import { applyCov } from '../app/formats.js';
import {
  ovc,
  viewEl,
  appEl,
  coarse,
  DPR,
  syncers,
  syncAll,
  cropMode,
  invalidate,
  schedule,
  viewSize,
  fullOut,
  curZoom,
  viewRect,
  clampPan,
  syncMasks,
  syncDab,
  renderWith,
  showOverlayNow,
  tweenTo,
  cancelTweens,
} from '../app/render.js';
import { rrect, MONO_STACK, frameOnScreen, drawFrameOverlay } from './frames.js';
import {
  selMask,
  dropTool,
  Hcur,
  scr2out,
  out2scr,
  scr2src,
  src2scr,
  proxyColorAt,
  setZoom,
  zoomFit,
  zoom100,
  brushRadiusSrc,
  stamp,
  gizmoHit,
  radialHandles,
  cropHit,
  dragCrop,
} from './masks.js';
import { snapStroke } from './refine.js';
import { selCancel, selDown, selHover, selMove, selUp } from './selection.js';
import { drawLayerBox, layerDown, layerMove } from './layers-panel.js';
import { commit } from '../app/history.js';
import { repainted } from '../app/mask-px.js';
import { toast } from './toast.js';
import { hooks } from '../core/hooks.js';
// ---- pointer handling on the photo ------------------------------------------------------------------------
const ptrs = new Map();
/** @type {any} the gesture in progress: pinch, pan, split, crop, gizmo, brush or draw (its kind), with that gesture's own fields */
let gest = null,
  /** @type {number[] | null} */
  hover = null,
  byMouse = false, // is hover the mouse's, and not a finger's
  lastTapT = 0,
  lastTapP = [0, 0];
// the heal tool takes its presses before the handlers here (ui/heal.js). When a second finger lands it hands the first one
// over, so that the two pinch; while a gesture here has a pointer down, it leaves new ones alone
export const adoptPtr = (id, p) => ptrs.set(id, p);
export const ptrsDown = () => ptrs.size;
export const hoverAt = () => hover;
const vpos = e => {
  const r = viewEl.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};
viewEl.addEventListener('pointerdown', e => {
  if (e.target.closest('#ask,#toolbar2,#scope,#cullhud')) return; // capturing the pointer would take their clicks
  if (e.pointerType === 'mouse' && e.button > 1) return;
  e.preventDefault();
  hooks.endIntro();
  hooks.hideInvite(true);
  if (document.activeElement && document.activeElement !== document.body) /** @type {HTMLElement} */ (document.activeElement).blur();
  viewEl.setPointerCapture(e.pointerId);
  const p = vpos(e);
  ptrs.set(e.pointerId, p);
  if (ptrs.size === 2) {
    // pinch: end what one finger had started, keeping what it already changed as a History step
    if (gest && !selCancel(gest) && !directUp(gest)) endEdit(gest);
    S.panV = null;
    const [a, b] = [...ptrs.values()];
    gest = { kind: 'pinch', d0: Math.hypot(a[0] - b[0], a[1] - b[1]), z0: curZoom(), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
    // two fingers held still compare with the original, whatever tool is active; moving them apart pinches instead
    const g2 = gest;
    g2.cmp = setTimeout(() => {
      if (gest === g2 && !g2.moved && S.tool !== 'crop') {
        g2.kind = 'wipe2';
        wipeStart(g2.mid[0], g2.mid[1], true);
      }
    }, 200);
    return;
  }
  if (ptrs.size > 2) return;
  const [x, y] = p,
    now = performance.now();
  const panNow = e.button === 1 || hooks.hHeld();
  if (panNow) hooks.hPanNote();
  if (panNow) {
    gest = { kind: 'pan', p0: p, pan0: S.pan.slice(), lt: performance.now(), lp: p, v: [0, 0] };
    viewEl.classList.add('panning');
    return;
  }
  // double click / tap: fit <-> 100%
  if (S.tool === 'view' && now - lastTapT < 320 && Math.hypot(x - lastTapP[0], y - lastTapP[1]) < 24) {
    lastTapT = 0;
    if (steerResetTap()) {
      gest = null;
      return;
    }
    if (S.zoom == null) zoom100(x, y);
    else zoomFit();
    gest = null;
    return;
  }
  lastTapT = now;
  lastTapP = p;
  if (S.splitOn && !S.before && S.tool !== 'crop') {
    const r = viewRect(),
      sx = r[0] + r[2] * S.split;
    if (Math.abs(x - sx) < (coarse ? 26 : 14)) {
      gest = { kind: 'split' };
      return;
    }
  }
  if (S.devIn) S.devIn = null;
  S.panV = null;
  {
    const dg = directDown(e, x, y);
    if (dg) {
      gest = dg;
      return;
    }
  }
  if (S.tool === 'crop') {
    const h = cropHit(x, y);
    if (h) gest = { kind: 'crop', handle: h, start: state.P.geo.crop.slice(), o0: scr2out(x, y) };
    return;
  }
  const gh = gizmoHit(x, y);
  if (gh) {
    const m = selMask();
    gest = { kind: 'gizmo', h: gh, s0: scr2src(x, y), m0: JSON.parse(JSON.stringify(m, (k, v) => (k === 'raster' ? undefined : v))) };
    return;
  }
  if (S.tool === 'wb') {
    const c = proxyColorAt(scr2src(x, y));
    if (!c) return;
    const [t, ti] = wbFromColor(c[0], c[1], c[2]);
    tweenTo({ temp: t, tint: ti }, 320, () => commit('White balance from picked neutral'));
    dropTool();
    return;
  }
  if (S.tool === 'pick') {
    const m = selMask(),
      c = proxyColorAt(scr2src(x, y));
    if (!m || m.type !== 'color' || !c) return;
    m.lab = oklab(toLin(c[0] / 255), toLin(c[1] / 255), toLin(c[2] / 255));
    invalidate(1);
    commit('Colour range picked');
    dropTool();
    return;
  }
  if (S.tool === 'brush') {
    const m = selMask();
    if (!m || m.type !== 'brush') return;
    const pre = m.raster;
    m.raster = new Uint8Array(m.raster);
    state.uploaded[S.sel] = null;
    syncMasks(S.cur, state.P);
    const s = scr2src(x, y);
    gest = { kind: 'brush', last: s, moved: true, alt: e.altKey, pre, path: [s] };
    if (e.altKey) S.brush.erase = !S.brush.erase;
    stamp(m, S.sel, s);
    invalidate(1);
    return;
  }
  if (S.tool === 'linear' || S.tool === 'radial') {
    const m = selMask();
    if (!m || m.type !== S.tool) return;
    gest = { kind: 'draw', s0: scr2src(x, y), moved: false };
    return;
  }
  if (S.zoom != null) {
    gest = { kind: 'pan', p0: p, pan0: S.pan.slice(), lt: performance.now(), lp: p, v: [0, 0] };
    viewEl.classList.add('panning');
  }
});
viewEl.addEventListener('pointermove', e => {
  const p = vpos(e);
  hover = p;
  byMouse = e.pointerType === 'mouse';
  if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, p);
  if (!gest) {
    if (e.pointerType === 'mouse' && S.cur) {
      selHover(p[0], p[1], e);
      const o = scr2out(p[0], p[1]);
      hooks.readoutAt(cropMode() ? null : o[0], o[1]);
      if (S.tool === 'brush' || S.tool === 'crop' || S.tool === 'layer' || selMask()) schedule();
    }
    return;
  }
  const [x, y] = p;
  if (gest.kind === 'wipe2') return;
  if (gest.kind === 'pinch') {
    if (ptrs.size < 2) return;
    const [a, b] = [...ptrs.values()];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]),
      mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (!gest.moved && (Math.abs(d - gest.d0) > 12 || Math.hypot(mid[0] - gest.mid[0], mid[1] - gest.mid[1]) > 12)) {
      gest.moved = true;
      clearTimeout(gest.cmp);
    }
    if (!gest.moved) return;
    if (S.tool !== 'crop') {
      let z = (gest.z0 * d) / gest.d0;
      const one = 1 / DPR();
      if (Math.abs(z / one - 1) < 0.07) {
        z = one;
        if (!gest.det) {
          gest.det = true;
          hooks.sfx('detent');
          badge('100%');
        }
      } else gest.det = false;
      setZoom(z, mid[0], mid[1]);
      if (S.zoom != null) {
        S.pan[0] += mid[0] - gest.mid[0];
        S.pan[1] += mid[1] - gest.mid[1];
        clampPan();
      }
      gest.mid = mid;
      schedule();
    }
    return;
  }
  if (gest.kind === 'pan') {
    S.pan = [gest.pan0[0] + x - gest.p0[0], gest.pan0[1] + y - gest.p0[1]];
    clampPan();
    const now = performance.now(),
      dt = Math.max(1, now - gest.lt);
    gest.v = [gest.v[0] * 0.5 + ((x - gest.lp[0]) / dt) * 0.5, gest.v[1] * 0.5 + ((y - gest.lp[1]) / dt) * 0.5];
    gest.lt = now;
    gest.lp = p;
    schedule();
    return;
  }
  if (directMove(gest, x, y, e)) return;
  if (gest.kind === 'split') {
    const r = viewRect();
    S.split = clamp((x - r[0]) / r[2], 0, 1);
    schedule();
    return;
  }
  if (gest.kind === 'crop') {
    dragCrop(gest, x, y);
    return;
  }
  if (gest.kind === 'brush') {
    const m = selMask(),
      s = scr2src(x, y),
      l = gest.last,
      rp = brushRadiusSrc(),
      dx = (s[0] - l[0]) * curPhoto().w,
      dy = (s[1] - l[1]) * curPhoto().h,
      dist = Math.hypot(dx, dy),
      stepLen = Math.max(1, rp * 0.3);
    if (dist < stepLen) return;
    const n = Math.floor(dist / stepLen);
    for (let i = 1; i <= n; i++) {
      const t = (i * stepLen) / dist,
        q = [l[0] + (s[0] - l[0]) * t, l[1] + (s[1] - l[1]) * t];
      stamp(m, S.sel, q);
      if (gest.path && gest.path.length < 4000) gest.path.push(q);
    }
    gest.last = [l[0] + ((s[0] - l[0]) * n * stepLen) / dist, l[1] + ((s[1] - l[1]) * n * stepLen) / dist];
    invalidate(1);
    return;
  }
  const m = selMask();
  if (!m) return;
  const s = scr2src(x, y),
    asp = curPhoto().w / curPhoto().h;
  if (gest.kind === 'draw') {
    if (!gest.moved && Math.hypot((s[0] - gest.s0[0]) * asp, s[1] - gest.s0[1]) < 0.01) return;
    gest.moved = true;
    if (m.type === 'linear') {
      m.p0 = gest.s0;
      m.p1 = s;
    } else {
      m.c = gest.s0;
      m.r = [Math.max(0.02, Math.abs(s[0] - gest.s0[0]) * asp), Math.max(0.02, Math.abs(s[1] - gest.s0[1]))];
      m.rot = 0;
    }
    syncAll();
    invalidate(1);
    return;
  }
  if (gest.kind === 'gizmo') {
    const d = [s[0] - gest.s0[0], s[1] - gest.s0[1]],
      m0 = gest.m0;
    gest.moved = true;
    if (gest.h === 'p0') m.p0 = [m0.p0[0] + d[0], m0.p0[1] + d[1]];
    else if (gest.h === 'p1') m.p1 = [m0.p1[0] + d[0], m0.p1[1] + d[1]];
    else if (gest.h === 'mid') {
      m.p0 = [m0.p0[0] + d[0], m0.p0[1] + d[1]];
      m.p1 = [m0.p1[0] + d[0], m0.p1[1] + d[1]];
    } else if (gest.h === 'c') m.c = [m0.c[0] + d[0], m0.c[1] + d[1]];
    else {
      const t = (m.rot * Math.PI) / 180,
        q = [(s[0] - m.c[0]) * asp, s[1] - m.c[1]];
      if (gest.h === 'rx') m.r[0] = Math.max(0.02, Math.abs(q[0] * Math.cos(t) + q[1] * Math.sin(t)));
      else m.r[1] = Math.max(0.02, Math.abs(-q[0] * Math.sin(t) + q[1] * Math.cos(t)));
    }
    invalidate(1);
  }
});
function endPtr(e) {
  ptrs.delete(e.pointerId);
  viewEl.classList.remove('panning');
  const g = gest;
  if (!g) return;
  if (g.kind === 'pinch') {
    clearTimeout(g.cmp);
    if (ptrs.size < 2) gest = null;
    return;
  }
  if (g.kind === 'wipe2') {
    wipeEnd();
    gest = null;
    schedule();
    return;
  }
  gest = null;
  if (e.type === 'pointercancel' && selCancel(g)) return;
  if (directUp(g)) {
    schedule();
    return;
  }
  if (g.kind === 'pan' && performance.now() - g.lt < 60 && Math.hypot(g.v[0], g.v[1]) > 0.15 && !state.reduceMotion) {
    S.panV = g.v.slice();
    schedule();
  }
  endEdit(g);
  schedule();
}
// a gesture that edits, over: its History step
function endEdit(g) {
  if (g.kind === 'crop' && g.moved) {
    commit('Crop');
    hooks.renderStrip();
  }
  if (g.kind === 'brush') {
    if (g.alt) S.brush.erase = !S.brush.erase;
    const m = selMask();
    if (S.brush.snap && m) snapStroke(m, g.pre, g.path);
    else if (m && m.base) {
      m.base = m.raster;
      m.edgeShift = 0;
      m.edgeFeather = 0;
    }
    commit((S.brush.erase ? 'Brush erase' : 'Brush stroke') + (S.brush.snap ? ', snapped' : ''));
  }
  if (g.kind === 'draw' && g.moved) commit(selMask().name + ' placed');
  if (g.kind === 'gizmo' && g.moved) commit(selMask().name + ' moved');
}
viewEl.addEventListener('pointerup', endPtr);
viewEl.addEventListener('pointercancel', endPtr);
viewEl.addEventListener('pointerleave', () => {
  hover = null;
  hooks.readoutAt(null);
  schedule();
});
viewEl.addEventListener(
  'wheel',
  e => {
    if (e.target.closest('#ask')) return;
    e.preventDefault();
    hooks.endIntro();
    if (S.tool === 'crop') return;
    const p = vpos(e);
    const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0018));
    setZoom(curZoom() * k, p[0], p[1]);
  },
  { passive: false },
);

// ---- overlay ------------------------------------------------------------------------------------------------
const ovx = ctx2d(ovc);
export function drawOverlay() {
  const d = DPR(),
    x = ovx,
    [vw, vh] = viewSize();
  x.setTransform(d, 0, 0, d, 0, 0);
  x.clearRect(0, 0, vw, vh);
  if (!S.cur) return;
  const r = viewRect();
  x.lineWidth = 1;
  x.lineCap = 'round';
  if (S.tool === 'crop') {
    const c = state.P.geo.crop,
      a = out2scr(c[0], c[1]),
      b = out2scr(c[0] + c[2], c[1] + c[3]),
      w = b[0] - a[0],
      h = b[1] - a[1];
    x.fillStyle = 'rgba(8,8,8,.68)';
    x.beginPath();
    x.rect(0, 0, vw, vh);
    x.rect(a[0], a[1], w, h);
    x.fill('evenodd');
    x.strokeStyle = 'rgba(255,255,255,.28)';
    x.beginPath();
    const div = (gest && gest.kind === 'crop') || S.dragging ? (S.dragging ? 6 : 3) : 3;
    for (let i = 1; i < div; i++) {
      const px = Math.round(a[0] + (w * i) / div) + 0.5,
        py = Math.round(a[1] + (h * i) / div) + 0.5;
      x.moveTo(px, a[1]);
      x.lineTo(px, b[1]);
      x.moveTo(a[0], py);
      x.lineTo(b[0], py);
    }
    x.stroke();
    x.strokeStyle = 'rgba(255,255,255,.9)';
    x.strokeRect(Math.round(a[0]) + 0.5, Math.round(a[1]) + 0.5, Math.round(w), Math.round(h));
    x.strokeStyle = '#fff';
    x.lineWidth = 3;
    x.lineCap = 'square';
    const L = Math.min(22, w / 4, h / 4);
    x.beginPath();
    for (const [cx, cy, sx, sy] of [
      [a[0], a[1], 1, 1],
      [b[0], a[1], -1, 1],
      [a[0], b[1], 1, -1],
      [b[0], b[1], -1, -1],
    ]) {
      x.moveTo(cx + sx * L, cy);
      x.lineTo(cx, cy);
      x.lineTo(cx, cy + sy * L);
    }
    for (const [cx, cy, hz] of [
      [(a[0] + b[0]) / 2, a[1], 1],
      [(a[0] + b[0]) / 2, b[1], 1],
      [a[0], (a[1] + b[1]) / 2, 0],
      [b[0], (a[1] + b[1]) / 2, 0],
    ]) {
      if (hz) {
        x.moveTo(cx - L / 2, cy);
        x.lineTo(cx + L / 2, cy);
      } else {
        x.moveTo(cx, cy - L / 2);
        x.lineTo(cx, cy + L / 2);
      }
    }
    x.stroke();
    x.lineWidth = 1;
    const [ow, oh] = outSize(S.cur, state.P.geo);
    const lab = ow + ' × ' + oh + (state.P.geo.angle ? '   ' + (state.P.geo.angle > 0 ? '+' : '') + state.P.geo.angle.toFixed(1) + '°' : '');
    x.font = '500 11px ui-monospace,Menlo,Consolas,monospace';
    const tw = x.measureText(lab).width + 12,
      tx = clamp((a[0] + b[0]) / 2 - tw / 2, 4, vw - tw - 4),
      ty = a[1] > 30 ? a[1] - 24 : a[1] + 8;
    x.fillStyle = 'rgba(0,0,0,.7)';
    x.fillRect(tx, ty, tw, 18);
    x.fillStyle = '#eee';
    x.textBaseline = 'middle';
    x.fillText(lab, tx + 6, ty + 9.5);
    return;
  }
  if (S.splitOn && !S.before) {
    const sx = Math.round(r[0] + r[2] * S.split) + 0.5,
      y0 = Math.max(0, r[1]),
      y1 = Math.min(vh, r[1] + r[3]);
    x.strokeStyle = 'rgba(0,0,0,.5)';
    x.lineWidth = 3;
    x.beginPath();
    x.moveTo(sx, y0);
    x.lineTo(sx, y1);
    x.stroke();
    x.strokeStyle = '#fff';
    x.lineWidth = 1;
    x.beginPath();
    x.moveTo(sx, y0);
    x.lineTo(sx, y1);
    x.stroke();
    const cy = (y0 + y1) / 2;
    x.fillStyle = '#fff';
    x.beginPath();
    x.arc(sx, cy, 13, 0, 7);
    x.fill();
    x.strokeStyle = '#111';
    x.lineWidth = 1.5;
    x.beginPath();
    x.moveTo(sx - 3, cy - 4);
    x.lineTo(sx - 7, cy);
    x.lineTo(sx - 3, cy + 4);
    x.moveTo(sx + 3, cy - 4);
    x.lineTo(sx + 7, cy);
    x.lineTo(sx + 3, cy + 4);
    x.stroke();
    x.lineWidth = 1;
  }
  const m = selMask();
  if (m && m.on && GL && (showOverlayNow() || S.tool === 'linear' || S.tool === 'radial') && !S.adjusting) {
    const line = (p, q, dash) => {
      x.setLineDash(dash ? [5, 4] : []);
      x.strokeStyle = 'rgba(0,0,0,.55)';
      x.lineWidth = 3;
      x.beginPath();
      x.moveTo(p[0], p[1]);
      x.lineTo(q[0], q[1]);
      x.stroke();
      x.strokeStyle = '#fff';
      x.lineWidth = 1;
      x.beginPath();
      x.moveTo(p[0], p[1]);
      x.lineTo(q[0], q[1]);
      x.stroke();
      x.setLineDash([]);
    };
    const dot = (p, big) => {
      x.fillStyle = '#fff';
      x.strokeStyle = 'rgba(0,0,0,.7)';
      x.lineWidth = 1.5;
      x.beginPath();
      x.arc(p[0], p[1], big ? 6 : 4.5, 0, 7);
      x.fill();
      x.stroke();
    };
    if (m.type === 'linear') {
      const a = src2scr(m.p0),
        b = src2scr(m.p1),
        dx = b[0] - a[0],
        dy = b[1] - a[1],
        len = Math.hypot(dx, dy) || 1,
        nx = -dy / len,
        ny = dx / len,
        ext = Math.max(vw, vh) * 2;
      line([a[0] - nx * ext, a[1] - ny * ext], [a[0] + nx * ext, a[1] + ny * ext]);
      line([b[0] - nx * ext, b[1] - ny * ext], [b[0] + nx * ext, b[1] + ny * ext], true);
      line(a, b, true);
      dot(a, true);
      dot(b);
      dot([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    } else if (m.type === 'radial') {
      const h = radialHandles(m);
      const ell = (k, dash) => {
        x.setLineDash(dash ? [5, 4] : []);
        for (const [col, lw] of /** @type {[string, number][]} */ ([
          ['rgba(0,0,0,.55)', 3],
          ['#fff', 1],
        ])) {
          x.strokeStyle = col;
          x.lineWidth = lw;
          x.beginPath();
          for (let i = 0; i <= 72; i++) {
            const t = (i / 72) * Math.PI * 2,
              p = h.at(Math.cos(t) * m.r[0] * k, Math.sin(t) * m.r[1] * k);
            i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1]);
          }
          x.stroke();
        }
        x.setLineDash([]);
      };
      ell(1);
      if (m.feather > 2) ell(1 - m.feather / 100, true);
      dot(h.c, true);
      dot(h.x0);
      dot(h.x1);
      dot(h.y0);
      dot(h.y1);
    }
  }
  if (S.tool === 'layer') drawLayerBox(x, byMouse ? hover : null, gest && gest.kind === 'layer' ? gest : null);
  if (S.tool === 'brush' && hover && !coarse) {
    const rr = brushRadiusSrc() * curZoom() * (r[2] / (fullOut()[0] * curZoom()));
    x.strokeStyle = 'rgba(0,0,0,.6)';
    x.lineWidth = 3;
    x.beginPath();
    x.arc(hover[0], hover[1], rr, 0, 7);
    x.stroke();
    x.strokeStyle = '#fff';
    x.lineWidth = 1;
    x.beginPath();
    x.arc(hover[0], hover[1], rr, 0, 7);
    x.stroke();
    x.setLineDash([3, 3]);
    x.beginPath();
    x.arc(hover[0], hover[1], Math.max(1, rr * (1 - S.brush.feather / 100)), 0, 7);
    x.stroke();
    x.setLineDash([]);
    if (S.brush.erase) {
      x.beginPath();
      x.moveTo(hover[0] - 4, hover[1]);
      x.lineTo(hover[0] + 4, hover[1]);
      x.stroke();
    } else {
      x.beginPath();
      x.moveTo(hover[0] - 4, hover[1]);
      x.lineTo(hover[0] + 4, hover[1]);
      x.moveTo(hover[0], hover[1] - 4);
      x.lineTo(hover[0], hover[1] + 4);
      x.stroke();
    }
  }
}
// ============================================================================
// Direct interactions on the photo: hold to compare (a liquid wipe), touch to
// adjust a tone or a colour, paint light and shadow, a 100% loupe, pan inertia,
// the develop-in animation and the shimmer when a look lands.
// ============================================================================
const spring = (s, target, dt, k, c) => {
  const a = k * (target - s.x) - c * s.v;
  s.v += a * dt;
  s.x += s.v * dt;
  return Math.abs(target - s.x) < 1e-3 && Math.abs(s.v) < 1e-3;
};

// ---- hold to compare: the original flows in from under the finger --------------------------------
S.wipe = null;
// A press first opens a pool of the original (radius 0.28) that follows the finger; held for 700 ms it floods the frame.
function wipeFar(w) {
  const r = viewRect(),
    asp = r[2] / r[3],
    u = w.u,
    v = w.v;
  // the pool's outline wavers (FS_VIEW): it can come in by up to 10.5% of the radius, and must still reach the furthest corner
  return (Math.max(Math.hypot(u * asp, v), Math.hypot((1 - u) * asp, v), Math.hypot(u * asp, 1 - v), Math.hypot((1 - u) * asp, 1 - v)) + 0.04) / 0.895;
}
export function wipeStart(x, y, full) {
  // x, y: CSS px inside #view
  const r = viewRect(),
    u = (x - r[0]) / r[2],
    v = (y - r[1]) / r[3];
  if (!S.wipe) S.wipe = { s: { x: 0, v: 0 }, t0: performance.now() };
  Object.assign(S.wipe, { u, v, on: true, held: performance.now() });
  S.wipe.target = full ? wipeFar(S.wipe) : 0.28;
  clearTimeout(S.wipe.ft);
  if (!full)
    S.wipe.ft = setTimeout(() => {
      if (S.wipe && S.wipe.on) {
        S.wipe.target = wipeFar(S.wipe);
        schedule();
      }
    }, 700);
  if (state.reduceMotion) S.wipe.s.x = S.wipe.target;
  schedule();
}
function wipeMove(x, y) {
  if (!S.wipe) return;
  const r = viewRect();
  S.wipe.u = (x - r[0]) / r[2];
  S.wipe.v = (y - r[1]) / r[3];
  schedule();
}
export function wipeEnd() {
  if (!S.wipe) return;
  clearTimeout(S.wipe.ft);
  S.wipe.on = false;
  S.wipe.target = 0;
  if (state.reduceMotion) S.wipe = null;
  schedule();
}
export function stepWipe(dt) {
  const w = S.wipe;
  if (!w) return false;
  const done = spring(w.s, w.target, dt, 220, 26);
  if (!w.on && (done || w.s.x <= 0.002)) {
    S.wipe = null;
    return false;
  }
  return !done || w.on;
}
export const wipeUniform = () => (S.wipe ? [S.wipe.u, S.wipe.v, Math.max(0, S.wipe.s.x), (performance.now() - S.wipe.t0) / 1000] : null);

// ---- touch to adjust ---------------------------------------------------------------------------------
export function bandWeights(hd) {
  // same table and blend as the shader's colour mixer
  const w = new Array(8).fill(0);
  for (let i = 0; i < 8; i++) {
    const dd = ((hd - HSL_HUES[i] + 540) % 360) - 180,
      span = dd >= 0 ? (HSL_HUES[(i + 1) % 8] - HSL_HUES[i] + 360) % 360 : (HSL_HUES[i] - HSL_HUES[(i + 7) % 8] + 360) % 360;
    let t = clamp(1 - Math.abs(dd) / span, 0, 1);
    w[i] = t * t * (3 - 2 * t);
  }
  return w;
}
const isTouchMask = m => m.type === 'lum' && (m.touch || /^Tones near/.test(m.name));
export function targetStart(x, y) {
  if (!S.cur || !S.cur.proxy) return null;
  const s = scr2src(x, y);
  if (s[0] < 0 || s[0] > 1 || s[1] < 0 || s[1] > 1) return null;
  const c = proxyColorAt(s);
  if (!c) return null;
  const lin = c.map(v => toLin(v / 255));
  if (S.targetMode === 'color') {
    const lab = oklab(lin[0], lin[1], lin[2]),
      C = Math.hypot(lab[1], lab[2]);
    let hd = (Math.atan2(lab[2], lab[1]) * 180) / Math.PI;
    if (hd < 0) hd += 360;
    if (C < 0.022) {
      toast('That spot is nearly grey. Touch something with colour in it.', 2200);
      return null;
    }
    const w = bandWeights(hd),
      mx = Math.max(...w),
      bi = w.indexOf(mx);
    const g = {
      kind: 'target',
      mode: 'color',
      x0: x,
      y0: y,
      x,
      y,
      w: w.map(v => v / mx),
      h0: state.P.hsl.map(b => b.slice()),
      rgb: c,
      band: bi,
      hd,
      moved: false,
    };
    g.ov = colorOverlay(w.map(v => v / mx));
    S.touch = g;
    return g;
  }
  const Y = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2],
    lg = Math.pow(Y, 1 / 2.2) * 100;
  if (S.targetMode === 'curve') {
    // the parametric region under the finger: shadows, darks, lights or highlights
    const ks = ['pcSh', 'pcDa', 'pcLi', 'pcHi'],
      ri = lg < state.P.pcS1 ? 0 : lg < state.P.pcS2 ? 1 : lg < state.P.pcS3 ? 2 : 3;
    const g = { kind: 'target', mode: 'curve', x0: x, y0: y, x, y, k: ks[ri], v0: state.P[ks[ri]], lg, moved: false };
    S.touch = g;
    return g;
  }
  let i = state.P.masks.findIndex(m => isTouchMask(m) && Math.abs((m.lo + m.hi) / 2 - lg) < 9),
    created = false;
  if (i < 0) {
    if (state.P.masks.length >= MAXM - 1) {
      const g = { kind: 'target', mode: 'global', x0: x, y0: y, x, y, e0: state.P.exposure, t0: state.P.temp, lg, moved: false };
      S.touch = g;
      return g;
    }
    // a narrow band of tones, intersected with a soft circle around the press: the wall across the room is not the face under the finger
    const m = newMask('lum', { name: 'Tones near ' + Math.round(lg) + '%', lo: clamp(lg - 7, 0, 100), hi: clamp(lg + 7, 0, 100), smooth: 24, touch: true });
    const near = newMask('radial', { name: 'Near the press', c: [s[0], s[1]], r: [0.3, 0.3], feather: 85, op: 'int', touchPart: true });
    state.P.masks.push(m, near);
    i = state.P.masks.length - 2;
    created = true;
  }
  const m = state.P.masks[i];
  S.sel = i;
  S.touchOv = true;
  syncAll();
  invalidate(1);
  const g = { kind: 'target', mode: 'lum', m, x0: x, y0: y, x, y, e0: m.adj.exposure, t0: m.adj.temp, created, lg, moved: false };
  S.touch = g;
  return g;
}
function targetMove(g, x, y) {
  const [vw, vh] = viewSize();
  g.x = x;
  g.y = y;
  let dx = x - g.x0,
    dy = y - g.y0;
  if (!g.moved && Math.hypot(dx, dy) < 5) {
    schedule();
    return;
  }
  g.moved = true;
  dx = Math.sign(dx) * Math.max(0, Math.abs(dx) - 4);
  dy = Math.sign(dy) * Math.max(0, Math.abs(dy) - 4);
  const ky = -dy / Math.max(220, vh * 0.42),
    kx = dx / Math.max(220, vw * 0.42);
  if (g.mode === 'color') {
    for (let i = 0; i < 8; i++) {
      const w = g.w[i];
      if (w < 0.02) continue;
      const h = g.h0[i];
      if (S.colorTouch === 'l') state.P.hsl[i] = [h[0], h[1], clamp(Math.round(h[2] + ky * 90 * w), -100, 100)];
      else state.P.hsl[i] = [clamp(Math.round(h[0] + kx * 70 * w), -100, 100), clamp(Math.round(h[1] + ky * 90 * w), -100, 100), h[2]];
    }
    invalidate(1);
  } else if (g.mode === 'curve') {
    state.P[g.k] = clamp(Math.round(g.v0 + ky * 120), -100, 100);
    invalidate(1);
  } else if (g.mode === 'lum') {
    g.m.adj.exposure = clamp(Math.round((g.e0 + ky * 1.8) * 100) / 100, -4, 4);
    g.m.adj.temp = clamp(Math.round(g.t0 + kx * 55), -100, 100);
    invalidate(1);
  } else {
    state.P.exposure = clamp(Math.round((g.e0 + ky * 1.5) * 100) / 100, -5, 5);
    state.P.temp = clamp(Math.round(g.t0 + kx * 50), -100, 100);
    invalidate(1);
  }
  syncAll();
  schedule();
}
function targetEnd(g) {
  S.touch = null;
  S.touchOv = false;
  $('#readout').hidden = true;
  if (!g.moved) {
    if (g.mode === 'lum' && g.created) {
      state.P.masks.splice(state.P.masks.indexOf(g.m), 2);
      S.sel = state.P.masks.length - 1;
      syncAll();
    }
    invalidate(1);
    return;
  }
  const lab =
    g.mode === 'color'
      ? HSL_BANDS[g.band] + 's ' + (S.colorTouch === 'l' ? 'luminance' : 'hue and saturation')
      : g.mode === 'curve'
        ? 'curve ' + NAMES[g.k].toLowerCase()
        : g.mode === 'lum'
          ? g.m.name
          : 'Exposure and warmth';
  invalidate(1);
  commit('Touch: ' + lab);
}
function readoutFor(g) {
  const ro = $('#readout');
  ro.textContent = '';
  if (g.mode === 'color') {
    const i = el('i');
    i.style.background = 'rgb(' + g.rgb.map(Math.round).join(',') + ')';
    const b = el('span', null, HSL_BANDS[g.band] + 's');
    ro.append(i, b);
    const h = state.P.hsl[g.band];
    ro.appendChild(el('small', null, S.colorTouch === 'l' ? 'luminance ' + fmtS(h[2]) : 'hue ' + fmtS(h[0]) + '   sat ' + fmtS(h[1])));
  } else if (g.mode === 'curve') {
    ro.append(el('span', null, 'Curve: ' + NAMES[g.k]));
    ro.appendChild(el('small', null, 'tone ' + Math.round(g.lg) + '%   ' + fmtS(state.P[g.k])));
  } else if (g.mode === 'lum') {
    ro.append(el('span', null, g.m.name));
    const e = g.m.adj.exposure,
      t = g.m.adj.temp;
    ro.appendChild(el('small', null, (e >= 0 ? '+' : '') + e.toFixed(2) + ' EV   ' + (t ? (t > 0 ? 'warmer ' : 'cooler ') + Math.abs(t) : 'neutral')));
  } else {
    ro.append(el('span', null, 'Whole photo (' + MAXM + ' masks in use)'));
    ro.appendChild(el('small', null, (state.P.exposure >= 0 ? '+' : '') + state.P.exposure.toFixed(2) + ' EV   warmth ' + fmtS(state.P.temp)));
  }
  // beside the finger (not under it), and never under the top bar
  const [vw, vh] = viewSize(),
    vt = $('#view').getBoundingClientRect().top,
    tb = Math.max(8, $('#top').getBoundingClientRect().bottom - vt + 8);
  ro.hidden = false;
  const rw = ro.offsetWidth || 160,
    rh = ro.offsetHeight || 40,
    side = g.x + 56 + rw <= vw - 8 ? 1 : -1;
  ro.style.left = clamp(side > 0 ? g.x + 56 + rw / 2 : g.x - 56 - rw / 2, rw / 2 + 8, vw - rw / 2 - 8) + 'px';
  ro.style.top = clamp(g.y - rh / 2, tb, vh - rh - 8) + rh + 'px'; // the box is drawn translate(-50%,-100%)
}
const fmtS = v => (v > 0 ? '+' : '') + Math.round(v);
// which pixels a colour touch moves: a small canvas in output space, drawn over the photo while held
function colorOverlay(w) {
  const img = curPhoto(),
    { px, w: pw, h: ph } = img.proxy,
    [ow, oh] = fullOut(),
    k = 220 / Math.max(ow, oh),
    W = Math.max(8, Math.round(ow * k)),
    H = Math.max(8, Math.round(oh * k));
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const x = ctx2d(cv),
    id = x.createImageData(W, H),
    M = Hcur();
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const s = m3ap(M, (i + 0.5) / W, (j + 0.5) / H);
      if (s[0] < 0 || s[0] > 1 || s[1] < 0 || s[1] > 1) continue;
      const q = (clamp(Math.floor(s[1] * ph), 0, ph - 1) * pw + clamp(Math.floor(s[0] * pw), 0, pw - 1)) * 4,
        l = oklab(toLin(px[q] / 255), toLin(px[q + 1] / 255), toLin(px[q + 2] / 255)),
        C = Math.hypot(l[1], l[2]);
      let hd = (Math.atan2(l[2], l[1]) * 180) / Math.PI;
      if (hd < 0) hd += 360;
      const bw = bandWeights(hd);
      let a = 0;
      for (let b = 0; b < 8; b++) a += bw[b] * w[b];
      a *= clamp((C - 0.012) / 0.05, 0, 1);
      const o = (j * W + i) * 4;
      id.data[o] = 255;
      id.data[o + 1] = 250;
      id.data[o + 2] = 238;
      id.data[o + 3] = Math.round(clamp(a, 0, 1) * 255);
    }
  x.putImageData(id, 0, 0);
  return cv;
}
// ---- paint light and shadow ------------------------------------------------------------------------
function paintMask(mode) {
  let i = state.P.masks.findIndex(m => m.type === 'brush' && m.paint === mode);
  if (i < 0) {
    if (state.P.masks.length >= MAXM) {
      toast('A photo can carry ' + MAXM + ' masks. Delete one to paint.');
      return -1;
    }
    const m = newMask('brush', { raster: new Uint8Array(MASK_RES * MASK_RES), name: mode === 'light' ? 'Painted light' : 'Painted shadow', paint: mode });
    if (mode === 'light') {
      m.adj.exposure = 0.6;
      m.adj.shadows = 10;
    } else {
      m.adj.exposure = -0.6;
      m.adj.highlights = -10;
    }
    state.P.masks.push(m);
    i = state.P.masks.length - 1;
  }
  return i;
}
function paintStamp(m, layer, s, pr) {
  const img = curPhoto(),
    rp = (S.paint.size / 100) * Math.max(img.w, img.h) * 0.25,
    rx = (rp / img.w) * MASK_RES,
    ry = (rp / img.h) * MASK_RES,
    cx = s[0] * MASK_RES,
    cy = s[1] * MASK_RES;
  const x0 = clamp(Math.floor(cx - rx - 1), 0, MASK_RES - 1),
    x1 = clamp(Math.ceil(cx + rx + 1), 0, MASK_RES - 1),
    y0 = clamp(Math.floor(cy - ry - 1), 0, MASK_RES - 1),
    y1 = clamp(Math.ceil(cy + ry + 1), 0, MASK_RES - 1);
  if (x1 < x0 || y1 < y0) return;
  const flow = (S.paint.flow / 100) * 0.32 * clamp(pr, 0.15, 1.4),
    d = m.raster,
    er = S.paint.erase;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const dd = Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry);
      if (dd >= 1) continue;
      let a = 1 - dd;
      a = a * a * (3 - 2 * a) * flow;
      const i = y * MASK_RES + x;
      d[i] = er ? d[i] * (1 - a) : d[i] + (255 - d[i]) * a;
    }
  repainted(d);
  syncDab(layer, d, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
}
const pressureOf = e =>
  e.pointerType === 'pen' ? (e.pressure || 0.5) * 1.2 : e.pointerType === 'touch' && e.pressure > 0 && e.pressure < 1 ? e.pressure * 1.3 : 0.75;
function paintStart(x, y, e) {
  if (!GL) return null;
  const i = paintMask(S.paint.mode);
  if (i < 0) return null;
  const m = state.P.masks[i];
  m.raster = new Uint8Array(m.raster);
  state.uploaded[i] = null;
  syncMasks(S.cur, state.P);
  S.sel = i;
  S.paintOv = true;
  const s = scr2src(x, y);
  paintStamp(m, i, s, pressureOf(e));
  invalidate(1);
  return { kind: 'paint', m, i, last: s, trail: [[x, y, performance.now()]] };
}
function paintMove(g, x, y, e) {
  const s = scr2src(x, y),
    l = g.last,
    I = curPhoto(),
    rp = (S.paint.size / 100) * Math.max(I.w, I.h) * 0.25,
    dx = (s[0] - l[0]) * I.w,
    dy = (s[1] - l[1]) * I.h,
    dist = Math.hypot(dx, dy),
    st = Math.max(1, rp * 0.25);
  g.trail.push([x, y, performance.now()]);
  if (g.trail.length > 60) g.trail.shift();
  hover = [x, y];
  if (dist < st) {
    schedule();
    return;
  }
  const n = Math.floor(dist / st),
    pr = pressureOf(e);
  for (let k = 1; k <= n; k++) {
    const t = (k * st) / dist;
    paintStamp(g.m, g.i, [l[0] + (s[0] - l[0]) * t, l[1] + (s[1] - l[1]) * t], pr);
  }
  g.last = [l[0] + ((s[0] - l[0]) * n * st) / dist, l[1] + ((s[1] - l[1]) * n * st) / dist];
  invalidate(1);
}
function paintEnd(g) {
  S.paintOv = false;
  g.fade = performance.now();
  S.trail = g;
  invalidate(1);
  commit(S.paint.erase ? 'Paint erased' : S.paint.mode === 'light' ? 'Painted light' : 'Painted shadow');
}

// ---- 100% loupe ------------------------------------------------------------------------------------------
const loupePipe = GL ? E.pipe() : null;
/** @type {HTMLCanvasElement | null} */
let loupeCv = null;
function loupeAt(x, y) {
  if (!GL || !S.cur) return;
  const o = scr2out(x, y);
  if (o[0] < 0 || o[0] > 1 || o[1] < 0 || o[1] > 1) {
    S.loupe = null;
    return;
  }
  const R = Math.round(84 * DPR()) * 2,
    c = state.P.geo.crop,
    [fw, fh] = frameSize(S.cur, state.P.geo),
    fx = c[0] + o[0] * c[2],
    fy = c[1] + o[1] * c[3];
  const hw = R / 2 / fw,
    hh = R / 2 / fh,
    Pl = Object.assign({}, state.P, { geo: Object.assign({}, state.P.geo, { crop: [fx - hw, fy - hh, hw * 2, hh * 2] }), vignette: 0 });
  // longPx: the whole frame's long edge at this scale, so passes that reach a share of the frame (debanding) reach as far as in the view
  syncMasks(S.cur, state.P);
  renderWith(loupePipe, S.cur, Pl, R, R, 0, { scale: 1, sel: -1, seed: 0, longPx: Math.max(fw, fh) });
  const px = applyCov(E.readFinal(loupePipe), loupePipe, 'checks');
  state.lastPipeKey = '';
  state.lutKey = '';
  if (!loupeCv) loupeCv = document.createElement('canvas');
  loupeCv.width = R;
  loupeCv.height = R;
  const id = new ImageData(new Uint8ClampedArray(px.buffer), R, R);
  ctx2d(loupeCv).putImageData(id, 0, 0);
  S.loupe = { x, y };
  invalidate(1);
}
// ---- light-up and shimmer -------------------------------------------------------------------------------
export function lightUp() {
  if (state.reduceMotion) return;
  S.devIn = { t0: 0 };
  schedule();
}
export function shimmer() {
  if (state.reduceMotion) return;
  S.shim = { t0: 0 };
  schedule();
}
export function edgeGlow(maskIx, ms) {
  if (state.reduceMotion) return;
  S.glowSel = S.sel;
  S.sel = maskIx;
  S.glow = { t0: 0, ms: ms || 250 };
  invalidate(1);
}
// cubic-bezier(x1,y1,x2,y2) at time t, solved for x by Newton steps
export function bez(x1, y1, x2, y2, t) {
  const cx = 3 * x1,
    bx = 3 * (x2 - x1) - cx,
    ax = 1 - cx - bx,
    cy = 3 * y1,
    by = 3 * (y2 - y1) - cy,
    ay = 1 - cy - by;
  let u = t;
  for (let i = 0; i < 6; i++) {
    const x = ((ax * u + bx) * u + cx) * u - t,
      d = (3 * ax * u + 2 * bx) * u + cx;
    if (Math.abs(d) < 1e-6) break;
    u = clamp(u - x / d, 0, 1);
  }
  return ((ay * u + by) * u + cy) * u;
}
export function stepFx(ts) {
  // returns uniforms for the view pass and whether to keep animating
  const o = { again: false };
  // light-up: 700 ms, ease-in-out-quart; the frame brightens from black, highlights first and shadows last (the shader staggers by tone)
  if (S.devIn) {
    if (!S.devIn.t0) S.devIn.t0 = ts;
    const t = (ts - S.devIn.t0) / 700;
    if (t >= 1) S.devIn = null;
    else {
      o.devIn = t < 0.5 ? 8 * t ** 4 : 1 - Math.pow(-2 * t + 2, 4) / 2;
      o.again = true;
    }
  }
  // shimmer when a look lands: 380 ms, cubic-bezier(.2,.7,.2,1), with a 1.2 % "breath" of the print
  if (S.shim) {
    if (!S.shim.t0) S.shim.t0 = ts;
    const t = (ts - S.shim.t0) / 380;
    if (t >= 1) S.shim = null;
    else {
      const e = bez(0.2, 0.7, 0.2, 1, t);
      o.shim = -0.5 + e * 2.1;
      o.breath = 1 + 0.012 * Math.sin(Math.PI * Math.min(1, t * 1.1));
      o.again = true;
    }
  }
  // edge glow of a mask that was just found: 250 ms of white along its outline
  if (S.glow) {
    if (!S.glow.t0) S.glow.t0 = ts;
    const t = (ts - S.glow.t0) / (S.glow.ms || 250);
    if (t >= 1) {
      S.glow = null;
      S.sel = S.glowSel == null ? S.sel : S.glowSel;
    } else {
      o.glow = Math.sin(Math.PI * t);
      o.again = true;
    }
  }
  return o;
}
// ---- pan and zoom inertia -----------------------------------------------------------------------------------
S.panV = null;
export function stepInertia(dt) {
  const v = S.panV;
  if (!v || S.zoom == null) {
    S.panV = null;
    return false;
  }
  S.pan[0] += v[0] * dt * 1000;
  S.pan[1] += v[1] * dt * 1000;
  clampPan();
  const k = Math.exp(-dt / 0.28);
  v[0] *= k;
  v[1] *= k;
  if (Math.hypot(v[0], v[1]) < 0.02) {
    S.panV = null;
    return false;
  }
  invalidate(2);
  return true;
}
function badge(t, ms) {
  const b = $('#badge');
  b.textContent = t;
  b.classList.add('show');
  clearTimeout(badge.t);
  badge.t = setTimeout(() => b.classList.remove('show'), ms || 700);
}
/** @type {number | undefined} its timer */
badge.t = undefined;

// ---- drawn on the overlay ---------------------------------------------------------------------------------
export function drawDirect() {
  const x = ovx,
    d = DPR();
  x.save();
  x.setTransform(d, 0, 0, d, 0, 0);
  drawFrameOverlay(x);
  const g = S.touch;
  if (g) {
    if (g.mode === 'color' && g.ov) {
      const r = viewRect(),
        pulse = 0.42 + 0.18 * Math.sin(performance.now() / 180);
      x.save();
      x.globalAlpha = pulse;
      x.imageSmoothingEnabled = true;
      x.drawImage(g.ov, r[0], r[1], r[2], r[3]);
      x.restore();
    }
    const t = performance.now(),
      rr = 30 + 6 * Math.sin(t / 220);
    x.lineWidth = 3;
    x.strokeStyle = 'rgba(0,0,0,.45)';
    x.beginPath();
    x.arc(g.x0, g.y0, rr, 0, 7);
    x.stroke();
    x.lineWidth = 1.5;
    x.strokeStyle = '#fff';
    x.beginPath();
    x.arc(g.x0, g.y0, rr, 0, 7);
    x.stroke();
    x.fillStyle = '#fff';
    x.beginPath();
    x.arc(g.x0, g.y0, 2.5, 0, 7);
    x.fill();
    if (g.moved) {
      x.setLineDash([3, 4]);
      x.strokeStyle = 'rgba(255,255,255,.7)';
      x.lineWidth = 1;
      x.beginPath();
      x.moveTo(g.x0, g.y0);
      x.lineTo(g.x, g.y);
      x.stroke();
      x.setLineDash([]);
      x.beginPath();
      x.arc(g.x, g.y, 5, 0, 7);
      x.stroke();
    }
    readoutFor(g);
    schedule();
  }
  if (S.tool === 'paint' && hover && !(gest && gest.kind === 'paint' && coarse)) {
    const rp = (S.paint.size / 100) * Math.max(curPhoto().w, curPhoto().h) * 0.25,
      r = viewRect();
    const R = Math.max(3, (rp * r[2]) / fullOut()[0]);
    x.strokeStyle = 'rgba(0,0,0,.55)';
    x.lineWidth = 3;
    x.beginPath();
    x.arc(hover[0], hover[1], R, 0, 7);
    x.stroke();
    x.strokeStyle = S.paint.mode === 'light' ? '#fff3dc' : '#bcd0ff';
    x.lineWidth = 1.2;
    x.beginPath();
    x.arc(hover[0], hover[1], R, 0, 7);
    x.stroke();
  }
  const tr = S.trail || (gest && gest.kind === 'paint' ? gest : null);
  if (tr && tr.trail && tr.trail.length > 1) {
    const now = performance.now(),
      fade = tr.fade ? clamp(1 - (now - tr.fade) / 500, 0, 1) : 1;
    if (fade <= 0) S.trail = null;
    else {
      x.save();
      x.globalCompositeOperation = 'lighter';
      x.lineCap = 'round';
      x.lineJoin = 'round';
      for (let i = 1; i < tr.trail.length; i++) {
        const a = tr.trail[i - 1],
          b = tr.trail[i],
          age = clamp(1 - (now - b[2]) / 700, 0, 1) * fade;
        if (age <= 0) continue;
        x.strokeStyle = S.paint.mode === 'light' ? 'rgba(255,226,170,' + (0.5 * age).toFixed(3) + ')' : 'rgba(120,160,255,' + (0.45 * age).toFixed(3) + ')';
        x.lineWidth = 2 + 6 * age;
        x.beginPath();
        x.moveTo(a[0], a[1]);
        x.lineTo(b[0], b[1]);
        x.stroke();
      }
      x.restore();
      schedule();
    }
  }
  if (S.loupe && loupeCv) {
    const R = 84,
      lx = clamp(S.loupe.x - 70, R + 6, viewSize()[0] - R - 6),
      ly = clamp(S.loupe.y - 110, R + 6, viewSize()[1] - R - 6);
    x.save();
    x.shadowColor = 'rgba(0,0,0,.6)';
    x.shadowBlur = 18;
    x.fillStyle = '#000';
    x.beginPath();
    x.arc(lx, ly, R + 2, 0, 7);
    x.fill();
    x.restore();
    x.save();
    x.beginPath();
    x.arc(lx, ly, R, 0, 7);
    x.clip();
    x.imageSmoothingEnabled = false;
    x.drawImage(loupeCv, lx - R, ly - R, R * 2, R * 2);
    x.restore();
    x.strokeStyle = '#fff';
    x.lineWidth = 2;
    x.beginPath();
    x.arc(lx, ly, R, 0, 7);
    x.stroke();
    x.font = '600 10px ' + MONO_STACK;
    x.fillStyle = 'rgba(0,0,0,.65)';
    x.fillRect(lx - 18, ly + R - 22, 36, 15);
    x.fillStyle = '#fff';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText('100%', lx, ly + R - 14.5);
  }
  drawTiltGuide(x);
  drawSteer(x);
  x.restore();
}
function drawTiltGuide(x) {
  if (!(S.stool === 'fx' && S.sctl.fx === 'tilt' && state.P.tilt > 0)) return;
  const r = viewRect(),
    cy = r[1] + (r[3] * state.P.tiltPos) / 100,
    a = (state.P.tiltAngle * Math.PI) / 180,
    half = ((0.04 + (state.P.tiltWidth / 100) * 0.6) / 2) * r[3];
  x.save();
  x.translate(r[0] + r[2] / 2, cy);
  x.rotate(a);
  x.setLineDash([6, 5]);
  x.strokeStyle = 'rgba(255,255,255,.7)';
  x.lineWidth = 1;
  for (const s of [-1, 1]) {
    x.beginPath();
    x.moveTo(-r[2], s * half);
    x.lineTo(r[2], s * half);
    x.stroke();
  }
  x.setLineDash([]);
  x.fillStyle = '#fff';
  x.beginPath();
  x.arc(0, 0, 5, 0, 7);
  x.fill();
  x.restore();
}

// ---- gesture dispatch, called from the photo's pointer handlers --------------------------------------
function directDown(e, x, y) {
  const simple = appEl.dataset.mode === 'simple',
    sel = selDown(e, x, y);
  if (sel) return sel;
  if (S.tool === 'layer') return layerDown(x, y);
  if (S.tool === 'target') {
    if (!GL) return { kind: 'none' };
    return targetStart(x, y) || { kind: 'none' };
  }
  if (S.tool === 'paint') return paintStart(x, y, e) || { kind: 'none' };
  if (S.tool === 'object') {
    const r = viewRect(),
      u = (x - r[0]) / r[2],
      v = (y - r[1]) / r[3];
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) hooks.objectAt(u, v);
    return { kind: 'none' };
  }
  if (S.tool === 'frame') {
    const h = [...state.textHits].reverse().find(t => x >= t.r[0] && x <= t.r[0] + t.r[2] && y >= t.r[1] && y <= t.r[1] + t.r[3]);
    if (h) {
      const f = frameOnScreen(),
        o = f ? f.o : viewRect();
      S.textSel = h.i;
      S.fsub = 'text';
      S.syncFrameSub && S.syncFrameSub();
      syncAll();
      return { kind: 'text', i: h.i, x0: x, y0: y, p0: [state.P.text[h.i].x, state.P.text[h.i].y], o, moved: false };
    }
    if (S.textSel >= 0 && S.fsub === 'text') {
      S.textSel = -1;
      S.fsub = 'style';
      S.syncFrameSub && S.syncFrameSub();
      syncAll();
      schedule();
    }
  }
  if (S.tool === 'view' || S.tool === 'frame') {
    if (simple && S.stool === 'fx' && S.sctl.fx === 'tilt' && state.P.tilt > 0) return { kind: 'tilt', y0: y, x0: x, p0: state.P.tiltPos, moved: false };
    // a look is on: a drag steers it (sideways strength, up and down its mood); a still hold of 180 ms still compares
    if (simple && S.zoom == null && S.stool === 'looks' && state.P.look !== 'none' && !(S.cur && S.cur.kind === 'demo' && S.intro)) {
      const g = { kind: 'steerwait', x0: x, y0: y, x, y, t0: performance.now() };
      g.t = setTimeout(() => {
        if (gest === g && Math.hypot(g.x - g.x0, g.y - g.y0) <= 8) {
          g.kind = 'wipe';
          wipeStart(g.x, g.y);
        }
      }, 180);
      return g;
    }
    if (simple && S.zoom == null) {
      const g = { kind: 'wipewait', x0: x, y0: y, x, y };
      g.t = setTimeout(() => {
        if (gest === g) {
          g.kind = 'wipe';
          wipeStart(g.x, g.y);
        }
      }, 180);
      return g;
    }
    if (!simple && S.zoom == null && S.tool === 'view' && GL) {
      const g = { kind: 'hold', x0: x, y0: y, loupe: false };
      g.t = setTimeout(() => {
        if (gest === g) {
          g.loupe = true;
          loupeAt(g.x0, g.y0);
        }
      }, 380);
      return g;
    }
  }
  return null;
}
function directMove(g, x, y, e) {
  if (!g) return false;
  if (g.kind === 'layer') {
    layerMove(g, x, y, e);
    return true;
  }
  switch (g.kind) {
    case 'select':
      selMove(g, x, y, e);
      return true;
    case 'wipe':
      wipeMove(x, y);
      return true;
    case 'wipewait':
      g.x = x;
      g.y = y;
      if (Math.hypot(x - g.x0, y - g.y0) > 10) {
        clearTimeout(g.t);
        g.kind = 'none';
      }
      return true;
    case 'steerwait':
      g.x = x;
      g.y = y;
      if (Math.hypot(x - g.x0, y - g.y0) > 8) {
        clearTimeout(g.t);
        steerBegin(g);
        steerMove(g, x, y);
      }
      return true;
    case 'steer':
      steerMove(g, x, y);
      return true;
    case 'wipe2':
      return true;
    case 'target':
      targetMove(g, x, y);
      return true;
    case 'paint':
      paintMove(g, x, y, e);
      return true;
    case 'none':
      return true;
    case 'text': {
      const t = state.P.text[g.i];
      if (!t) return true;
      g.moved = true;
      t.x = clamp(g.p0[0] + (x - g.x0) / g.o[2], 0.02, 0.98);
      t.y = clamp(g.p0[1] + (y - g.y0) / g.o[3], 0.03, 0.97);
      if (Math.abs(t.x - 0.5) < 0.012) t.x = 0.5;
      schedule();
      return true;
    }
    case 'tilt': {
      const r = viewRect();
      g.moved = true;
      state.P.tiltPos = clamp(Math.round(g.p0 + ((y - g.y0) / r[3]) * 100), 0, 100);
      invalidate(2);
      syncAll();
      return true;
    }
    case 'hold':
      if (g.loupe) {
        loupeAt(x, y);
        g.x0 = x;
        g.y0 = y;
      } else if (Math.hypot(x - g.x0, y - g.y0) > 6) {
        clearTimeout(g.t);
        g.kind = 'none';
      }
      return true;
  }
  return false;
}
function directUp(g) {
  if (!g) return false;
  if (g.kind === 'layer') {
    if (g.moved) commit('Layer ' + { move: 'moved', scale: 'scaled', rot: 'turned' }[g.h] + ': ' + g.L.name);
    return true;
  }
  switch (g.kind) {
    case 'select':
      selUp(g);
      return true;
    case 'wipe':
    case 'wipe2':
      wipeEnd();
      return true;
    case 'wipewait':
      clearTimeout(g.t);
      return true;
    case 'steerwait':
      clearTimeout(g.t);
      steerTap(g);
      return true;
    case 'steer':
      steerEnd(g);
      return true;
    case 'target':
      targetEnd(g);
      return true;
    case 'paint':
      paintEnd(g);
      return true;
    case 'text':
      if (g.moved) commit('Text moved');
      return true;
    case 'tilt':
      if (g.moved) commit('Focus line moved');
      return true;
    case 'hold':
      clearTimeout(g.t);
      if (g.loupe) {
        S.loupe = null;
        invalidate(1);
      }
      return true;
    case 'none':
      return true;
  }
  return false;
}
// ============================================================================
// S1. Steerable looks. With a look on, a drag on the photo steers it: sideways is the strength, up and down is the
// look's mood (a second axis per family, MOODS in the model). A small pad follows the finger; a double tap resets.
// A still hold (180 ms) still compares with the original, and two fingers still pinch. The values are P.lookAmt and
// P.lookMood, so they travel in the recipe, share links and presets.
// ============================================================================
function steerBegin(g) {
  const [vw, vh] = viewSize();
  g.kind = 'steer';
  g.img = S.cur;
  g.a0 = state.P.lookAmt;
  g.m0 = state.P.lookMood || 0;
  g.sx = Math.max(220, vw * 0.7);
  g.sy = Math.max(200, vh * 0.55);
  g.x0 = g.x;
  g.y0 = g.y; // no jump: start from where the drag was recognised
  S.steer = { x: g.x, y: g.y, show: 1 };
  cancelTweens && cancelTweens(true); // a preset or paste still gliding lands and commits before the steer
}
function steerMove(g, x, y) {
  if (S.cur !== g.img) return; // the photo changed under the finger
  const dx = x - g.x0,
    dy = y - g.y0;
  const a = clamp(Math.round(g.a0 + (dx / g.sx) * 100), 0, 100),
    m = clamp(Math.round(g.m0 - (dy / g.sy) * 200), -100, 100);
  // a soft detent at 70% strength and at mood 0
  state.P.lookAmt = Math.abs(a - LOOK_AMT0) <= 2 ? LOOK_AMT0 : a;
  state.P.lookMood = Math.abs(m) <= 4 ? 0 : m;
  S.steer = { x, y, show: 1 };
  invalidate(1);
  syncAll();
  schedule();
}
function steerEnd(g) {
  S.steer = null;
  schedule();
  if (S.cur !== g.img) return;
  if (state.P.lookAmt !== g.a0 || (state.P.lookMood || 0) !== g.m0)
    commit('Steer ' + lookById(state.P.look).name + ': ' + state.P.lookAmt + '%, ' + moodWord());
}
function moodWord() {
  const M = moodOf(lookById(state.P.look)),
    m = state.P.lookMood || 0;
  return m === 0 ? 'mood 0' : (m > 0 ? M.up : M.down).toLowerCase() + ' ' + Math.abs(m);
}
function steerable() {
  return appEl.dataset.mode === 'simple' && S.zoom == null && S.stool === 'looks' && state.P.look !== 'none' && S.tool === 'view';
}
// a double tap on a steered look resets strength and mood (on an unsteered look it still zooms, as everywhere else)
function steerResetTap() {
  if (!steerable() || (state.P.lookAmt === LOOK_AMT0 && !state.P.lookMood)) return false;
  state.P.lookAmt = LOOK_AMT0;
  state.P.lookMood = 0;
  invalidate(1);
  syncAll();
  commit('Steer reset');
  hooks.hint('Back to ' + LOOK_AMT0 + '%, mood 0', 1200);
  return true;
}
function steerTap(g) {}
function topClear() {
  const t = $('#top'),
    v = viewEl.getBoundingClientRect();
  if (!t) return 0;
  const r = t.getBoundingClientRect();
  return Math.max(0, r.bottom - v.top);
}
function drawSteer(x) {
  const st = S.steer;
  if (!st) return;
  const L = lookById(state.P.look),
    M = moodOf(L),
    [vw, vh] = viewSize();
  const W = 136,
    H = 140,
    top = topClear() + 8,
    px = clamp(st.x - W / 2, 8, vw - W - 8);
  let py = st.y - H - 26 - 46;
  if (py < top) py = st.y + 46;
  py = clamp(py, top, vh - H - 34); // above the finger, or below it near the top bar
  x.save();
  x.shadowColor = 'rgba(0,0,0,.45)';
  x.shadowBlur = 18;
  x.fillStyle = 'rgba(14,14,14,.74)';
  x.beginPath();
  rrect(x, px, py, W, H + 26, 16);
  x.fill();
  x.restore();
  x.save();
  x.strokeStyle = 'rgba(255,255,255,.14)';
  x.lineWidth = 1;
  const ix = px + 14,
    iy = py + 20,
    iw = W - 28,
    ih = H - 40;
  x.beginPath();
  x.moveTo(ix + (iw * LOOK_AMT0) / 100 + 0.5, iy);
  x.lineTo(ix + (iw * LOOK_AMT0) / 100 + 0.5, iy + ih);
  x.moveTo(ix, iy + ih / 2 + 0.5);
  x.lineTo(ix + iw, iy + ih / 2 + 0.5);
  x.stroke();
  x.strokeStyle = 'rgba(255,255,255,.3)';
  x.beginPath();
  rrect(x, ix, iy, iw, ih, 8);
  x.stroke();
  const dx = ix + (iw * state.P.lookAmt) / 100,
    dy = iy + ih * (0.5 - (state.P.lookMood || 0) / 200);
  const gr = x.createRadialGradient(dx, dy, 0, dx, dy, 22);
  gr.addColorStop(0, 'rgba(255,255,255,.35)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = gr;
  x.beginPath();
  x.arc(dx, dy, 22, 0, 7);
  x.fill();
  x.fillStyle = '#fff';
  x.beginPath();
  x.arc(dx, dy, 6, 0, 7);
  x.fill();
  x.font = '500 10px Inter, system-ui, sans-serif';
  x.fillStyle = 'rgba(255,255,255,.62)';
  x.textAlign = 'center';
  x.textBaseline = 'top';
  x.fillText(M.up, px + W / 2, py + 5);
  x.fillText(M.down, px + W / 2, iy + ih + 5);
  x.font = '600 12px Inter, system-ui, sans-serif';
  x.fillStyle = '#fff';
  x.textBaseline = 'middle';
  x.fillText(L.name + '  ' + state.P.lookAmt + '%', px + W / 2, py + H + 12);
  x.restore();
}
// the first time a look is on in Simple, say once that the photo itself steers it
syncers.push(() => {
  if (
    state.P.look !== 'none' &&
    appEl.dataset.mode === 'simple' &&
    S.stool === 'looks' &&
    !S.intro &&
    !$('#invite:not([hidden])') &&
    !store.get('steerHint', false)
  ) {
    store.set('steerHint', true);
    setTimeout(
      () =>
        hooks.hint(
          'Drag on the photo to steer the look: sideways strength, up and down ' +
            moodOf(lookById(state.P.look)).up.toLowerCase() +
            ' or ' +
            moodOf(lookById(state.P.look)).down.toLowerCase(),
          3600,
        ),
      900,
    );
  }
});
