// The heal tool: its pointer handling, the circles drawn over the photo, and the Q and P keys (moved out of js/vignette.js, step 4.11).
// Listener order matters: wiring.js imports this module after every other one.
import { clamp, ctx2d } from '../core/util.js';
import { S, state, curPhoto } from '../core/state.js';
import { MAX_SPOTS } from '../core/model.js';
import { healSource } from '../core/analysis.js';
import { GL } from '../app/gl.js';
import { appEl, ovc, viewEl, DPR, invalidate, schedule } from '../app/render.js';
import { setTool, scr2src, src2scr } from './masks.js';
import { adoptPtr, ptrsDown } from './interactions.js';
import { commit } from '../app/history.js';
import { setProof } from './onboarding.js';
import { libVisible } from './library.js';
import { toast } from './toast.js';

/** @type {number[] | null} */
let healHover = null,
  /** @type {any} the spot or source being dragged */
  healDrag = null;
viewEl.addEventListener('pointermove', e => {
  if (S.tool !== 'heal') return;
  const r = viewEl.getBoundingClientRect();
  healHover = [e.clientX - r.left, e.clientY - r.top];
  if (healDrag && healDrag.id === e.pointerId) {
    healDrag.at = healHover;
    const s = scr2src(healHover[0], healHover[1]),
      o = healDrag.o,
      d = [s[0] - healDrag.s0[0], s[1] - healDrag.s0[1]];
    if (Math.hypot(d[0], d[1]) > 0.002) healDrag.moved = true;
    if (healDrag.what === 'src') {
      o.dx = clamp(healDrag.d0[0] + d[0], -0.5, 0.5);
      o.dy = clamp(healDrag.d0[1] + d[1], -0.5, 0.5);
    } else if (healDrag.what === 'spot') {
      o.x = clamp(healDrag.p0[0] + d[0], 0, 1);
      o.y = clamp(healDrag.p0[1] + d[1], 0, 1);
    }
    invalidate(0);
  }
  schedule();
});
viewEl.addEventListener('pointerleave', () => {
  healHover = null;
  schedule();
});
viewEl.addEventListener('pointerup', e => {
  if (!healDrag || healDrag.id !== e.pointerId) return;
  const h = healDrag;
  healDrag = null;
  if (h.what === 'new') {
    if (S.tool === 'heal') addSpot(h.s0);
    return;
  }
  if (!h.moved && h.what === 'spot') {
    state.P.spots.splice(state.P.spots.indexOf(h.o), 1);
    invalidate(0);
    commit('Heal spot removed');
    return;
  } // a click on a spot, without moving, removes it
  if (h.moved) commit(h.what === 'src' ? 'Heal source moved' : 'Heal spot moved');
});
// the press was taken away (the system cancelled it, or a second finger landed): nothing happened
function healCancel() {
  const h = healDrag;
  healDrag = null;
  if (h.what === 'src') [h.o.dx, h.o.dy] = h.d0;
  else if (h.what === 'spot') [h.o.x, h.o.y] = h.p0;
  invalidate(0);
}
for (const t of ['pointercancel', 'lostpointercapture'])
  viewEl.addEventListener(t, e => {
    if (healDrag && healDrag.id === /** @type {PointerEvent} */ (e).pointerId) healCancel();
  });
viewEl.addEventListener(
  'pointerdown',
  e => {
    if (S.tool !== 'heal' || e.button || e.target.closest('#toolbar2,#ask,#cta,#scope')) return;
    if (healDrag) {
      const h = healDrag;
      healCancel();
      adoptPtr(h.id, h.at);
    }
    if (ptrsDown()) return; // a pinch: interactions.js takes it
    e.stopImmediatePropagation();
    e.preventDefault();
    const r = viewEl.getBoundingClientRect(),
      at = [e.clientX - r.left, e.clientY - r.top],
      s = scr2src(at[0], at[1]),
      id = e.pointerId;
    try {
      viewEl.setPointerCapture(id);
    } catch (er) {}
    const asp = curPhoto().w / curPhoto().h,
      hs = state.P.spots.findIndex(o => Math.hypot((o.x + o.dx - s[0]) * asp, o.y + o.dy - s[1]) < o.r),
      hit = state.P.spots.findIndex(o => Math.hypot((o.x - s[0]) * asp, o.y - s[1]) < o.r);
    if (hit >= 0) {
      const o = state.P.spots[hit];
      healDrag = { what: 'spot', id, at, o, s0: s, p0: [o.x, o.y] };
    } else if (hs >= 0) {
      const o = state.P.spots[hs];
      healDrag = { what: 'src', id, at, o, s0: s, d0: [o.dx, o.dy] };
    } else if (e.pointerType === 'touch')
      healDrag = { what: 'new', id, at, s0: s }; // placed when the finger lifts: it may be the first of a pinch
    else addSpot(s);
  },
  true,
);
function addSpot(s) {
  if (s[0] < 0 || s[0] > 1 || s[1] < 0 || s[1] > 1) return;
  if (state.P.spots.length >= MAX_SPOTS) {
    toast('That is ' + MAX_SPOTS + ' spots, the limit. Remove one to add another.');
    return;
  }
  const rr = S.healSize / 100,
    src = healSource(S.cur, s[0], s[1], rr),
    o = { x: s[0], y: s[1], r: rr, dx: src.dx, dy: src.dy, g: src.g };
  if (S.healMode === 'clone') {
    o.c = 1;
    o.g = 1;
  }
  state.P.spots.push(o);
  invalidate(0);
  commit(S.healMode === 'clone' ? 'Clone spot' : 'Heal spot');
}
export function drawExtra() {
  // heal circles, drawn over the overlay canvas
  if (S.tool !== 'heal' || !S.cur) return;
  const x = ctx2d(ovc),
    d = DPR();
  x.save();
  x.setTransform(d, 0, 0, d, 0, 0);
  const rad = r => {
    const a = src2scr([0.5, 0.5]),
      b = src2scr([0.5, 0.5 + r]);
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  };
  x.lineWidth = 1.2;
  for (const o of state.P.spots) {
    const a = src2scr([o.x, o.y]),
      b = src2scr([o.x + o.dx, o.y + o.dy]),
      R = rad(o.r);
    x.strokeStyle = 'rgba(0,0,0,.6)';
    x.beginPath();
    x.arc(a[0], a[1], R + 1, 0, 6.2832);
    x.stroke();
    x.strokeStyle = o.c ? '#ffd58a' : '#fff';
    x.beginPath();
    x.arc(a[0], a[1], R, 0, 6.2832);
    x.stroke();
    x.setLineDash([3, 3]);
    x.beginPath();
    x.arc(b[0], b[1], R, 0, 6.2832);
    x.moveTo(a[0], a[1]);
    x.lineTo(b[0], b[1]);
    x.stroke();
    x.setLineDash([]);
  }
  if (healHover) {
    x.strokeStyle = 'rgba(255,255,255,.85)';
    x.beginPath();
    x.arc(healHover[0], healHover[1], rad(S.healSize / 100), 0, 6.2832);
    x.stroke();
  }
  x.restore();
}
// Q heal (Simple mode has no controls for it), P soft proof
window.addEventListener('keydown', e => {
  if (
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && /** @type {HTMLElement} */ (e.target).tagName) || '') ||
    state.dlgEl ||
    libVisible()
  )
    return;
  const k = e.key.toLowerCase();
  if (k === 'q' && appEl.dataset.mode === 'pro') setTool(S.tool === 'heal' ? 'view' : 'heal');
  else if (k === 'p' && GL) setProof(!S.proof);
});
