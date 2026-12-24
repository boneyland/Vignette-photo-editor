// The selection tools (Rectangle, Ellipse, Lasso), their options bar, the marching edge and what a selection can be made into:
// docs/selections-and-layers.md, step 2. The selection itself is in app/selection.js, its geometry in core/outline.js.
import { AREA_ALL_PTS, AREA_PTS, MAXM } from '../core/constants.js';
import { $, ctx2d, el, icon } from '../core/util.js';
import { S, state, curPhoto } from '../core/state.js';
import { areaPts, freeName, isCut, m3inv, maskGroupEnd, newMask } from '../core/model.js';
import { combine, countPts, dragBox, ellipsePts, inRegion, moveRegion, rectPts, simplify, toPhoto, traceEdges } from '../core/outline.js';
import { drawOutlines, placeOutline } from '../gpu/area.js';
import { GL } from '../app/gl.js';
import { appEl, cropMode, DPR, fullOut, invalidate, ovc, schedule, settleAnims, syncAll, syncers, viewEl, viewRect, viewSize } from '../app/render.js';
import { commit } from '../app/history.js';
import { isSelTool, SEL_TOOLS, lastRegion, previewRegion, selectsNothing, setRegion, spendRegion } from '../app/selection.js';
import { seg, slider } from './components.js';
import { buildToolbar2, dropTool, gizmoHit, Hcur, scr2out, scr2src } from './masks.js';
import { toast } from './toast.js';
import { selLayer } from '../app/layer-stack.js';
import { hooks } from '../core/hooks.js';

S.selOp = 'new';
S.selFeather = 0;

// ---- drawing on the photo --------------------------------------------------------------------------------
/** @type {any} the drag in progress. Where it began and a lasso's points are places in the frame (0..1), as the view can zoom
 * under it; b, the pointer, is in the view's pixels */
let live = null;
export function selDown(e, x, y) {
  if (!isSelTool(S.tool) || !canSelect() || gizmoHit(x, y)) return null; // a mask's handle, when they show, is for that mask
  settleAnims(); // as in need(): the drag is dropped if the selection changes under it
  const r = S.region,
    inside = !!r && inRegion(r, scr2src(x, y)),
    lift = r && lifts(e) ? (e.shiftKey ? 'copy' : 'cut') : '';
  if (lift && !inside) return { kind: 'none' };
  const held = r && !lift && (e.shiftKey || e.altKey) ? (e.shiftKey && e.altKey ? 'int' : e.shiftKey ? 'add' : 'sub') : '',
    op = r && !lift ? held || S.selOp : 'new',
    move = !!lift || (op === 'new' && inside && r.parts.length > 0); // all of the photo, with no shapes, has nothing to move
  // a key that chose the operation does not also shape the drag, until it is pressed again
  live = {
    kind: 'select',
    move,
    lift,
    inside,
    tool: S.tool,
    img: S.cur,
    r,
    op,
    a: scr2out(x, y),
    b: [x, y],
    pts: [scr2out(x, y)],
    used: { shift: !!held && e.shiftKey, alt: !!held && e.altKey },
  };
  modifiers(live, e);
  schedule();
  return live;
}
// Ctrl (⌘) and Alt: the drag takes the pixels along, on a layer of their own; with Shift too, a copy of them
const lifts = e => (e.ctrlKey || e.metaKey) && e.altKey;
function modifiers(g, e) {
  if (!e.shiftKey) g.used.shift = false;
  if (!e.altKey) g.used.alt = false;
  g.shift = e.shiftKey && !g.used.shift;
  g.alt = e.altKey && !g.used.alt;
}
export function selMove(g, x, y, e) {
  if (g !== live) return;
  g.b = [x, y];
  if (over) over.at = g.b;
  modifiers(g, e);
  if (g.tool === 'lasso' && !g.move) {
    const v = viewEl.getBoundingClientRect(),
      all = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    const at = all.length ? all.map(c => [c.clientX - v.left, c.clientY - v.top]) : [g.b],
      far = [];
    let [l] = inView([g.pts[g.pts.length - 1]]);
    for (const q of at) if (Math.hypot(q[0] - l[0], q[1] - l[1]) >= 1) far.push((l = q));
    g.pts.push(...inFrame(far));
  }
  schedule();
}
// the drag was taken away: a second finger, Esc, the system
export function selCancel(g) {
  if (!g || g.kind !== 'select') return false;
  if (g === live) live = null;
  schedule();
  return true;
}
// how many pixels of the original photo one of the frame's is
const origScale = () => (curPhoto().origW || curPhoto().w) / curPhoto().w;
// points of the frame in the view's pixels, and back: out2scr() and scr2out() for many, as a lasso can have thousands
const inView = ps => {
  const [x, y, w, h] = viewRect();
  return ps.map(p => [x + p[0] * w, y + p[1] * h]);
};
const inFrame = ps => {
  const [x, y, w, h] = viewRect();
  return ps.map(p => [(p[0] - x) / w, (p[1] - y) / h]);
};
// the shape of a drag, in the view's pixels
function shapeOf(g) {
  if (g.tool === 'lasso') return inView(g.pts);
  const box = /** @type {[number, number, number, number]} */ (dragBox(inView([g.a])[0], g.b, g.shift, g.alt)),
    [vx, vy, w, h] = viewRect(),
    [W, H] = fullOut().map(v => Math.round(v * origScale()));
  if (g.tool === 'ellipse') return ellipsePts(box, (Math.max(box[2] - box[0], box[3] - box[1]) / 2 / w) * W);
  // a rectangle's sides are on whole pixels, so that they are sharp
  const snap = (v, o, s, n) => o + (Math.round(((v - o) / s) * n) / n) * s;
  return rectPts([snap(box[0], vx, w, W), snap(box[1], vy, h, H), snap(box[2], vx, w, W), snap(box[3], vy, h, H)]);
}
export function selUp(g) {
  if (g !== live) return;
  live = null;
  schedule();
  if (S.cur !== g.img || S.region !== g.r || !canSelect()) return;
  const pts = g.tool === 'lasso' && !g.move ? inView(g.pts) : [...inView([g.a]), g.b],
    far = [0, 1].some(c => Math.max(...pts.map(p => p[c])) - Math.min(...pts.map(p => p[c])) >= 3);
  if (!far) {
    if (g.op === 'new' && g.r && !g.inside) deselect(); // a click beside it; one inside keeps it
    return;
  }
  if (g.lift) {
    const [ax, ay] = inView([g.a])[0],
      from = scr2src(ax, ay),
      to = scr2src(g.b[0], g.b[1]);
    liftRegion(g.lift === 'cut', [to[0] - from[0], to[1] - from[1]]);
    return;
  }
  if (g.move) {
    const to = scr2out(g.b[0], g.b[1]);
    nudge([to[0] - g.a[0], to[1] - g.a[1]]);
    return;
  }
  const img = curPhoto(),
    size = [img.w * origScale(), img.h * origScale()];
  let to = toPhoto(inFrame(shapeOf(g)), Hcur());
  if (g.tool === 'lasso' || to.length > AREA_PTS) to = simplify(to, size, 0.5);
  if (to.length < 3) {
    if (g.op === 'add' || g.op === 'sub') return; // beside the photo
    to = [];
  }
  const fresh = { parts: [], invert: false, feather: g.r ? g.r.feather : S.selFeather || 0 },
    { region, why } = g.op === 'new' ? combine(fresh, 'add', to) : combine(g.r, g.op, to);
  if (!region) toast(why, 4200);
  else put(region, { new: '', add: 'Add to selection: ', sub: 'Subtract from selection: ', int: 'Intersect selection: ' }[g.op] + SEL_TOOLS[g.tool]);
}
// one that holds nothing is no selection
function put(r, label, key) {
  if (!r || !selectsNothing(r)) return setRegion(r, label, key);
  if (S.region) setRegion(null, label);
  toast('Nothing is selected', 1600);
}
function nudge(d, key) {
  const M = Hcur();
  // all of the photo, with no shapes, has nothing to move
  if (S.region && S.region.parts.length) put(moveRegion(S.region, d, M, m3inv(M)), 'Move selection', key);
}
/** @type {{ at: number[], held: boolean, lift: boolean } | null} where the mouse last was over the photo, and whether it was with Shift or Alt, or would take the pixels */
let over = null;
// the pointer over the photo with no button down
export function selHover(x, y, e) {
  over = { at: [x, y], held: e.shiftKey || e.altKey, lift: lifts(e) };
  moveCursor();
}
// inside the selection a drag would move it. Also looked at with each frame, as the selection can change under a mouse at rest
function moveCursor() {
  const r = S.region,
    can = !!(over && r && isSelTool(S.tool) && canSelect()) && (over.lift || (r.parts.length > 0 && S.selOp === 'new' && !over.held));
  viewEl.classList.toggle('selmove', live ? live.move : can && inRegion(r, scr2src(over?.at[0], over?.at[1])));
}
for (const t of ['keydown', 'keyup'])
  window.addEventListener(t, ev => {
    const e = /** @type {KeyboardEvent} */ (ev);
    if (!/^(Shift|Alt|Control|Meta)$/.test(e.key)) return;
    if (over) {
      over.held = e.shiftKey || e.altKey;
      over.lift = lifts(e);
      moveCursor();
    }
    if (!live) return;
    e.preventDefault(); // Alt would open the browser's menu
    modifiers(live, e);
    schedule();
  });

// the key can come up in another window (Alt Tab), which tells this one nothing
window.addEventListener('blur', () => {
  if (!over) return;
  over.held = over.lift = false;
  moveCursor();
});

// ---- the marching edge ---------------------------------------------------------------------------------------
const edge = { r: /** @type {any} */ (null), key: '', path: /** @type {Path2D | null} */ (null) };
let ants = /** @type {ReturnType<typeof setTimeout> | undefined} */ (undefined);
// the selection's outlines in the view's pixels: what its shapes come to together, not each of them
function edgePath(r) {
  const [vx, vy, w, h] = viewRect(),
    [vw, vh] = viewSize(),
    M = Hcur(),
    key = [vx, vy, w, h, vw, vh, ...M].join();
  if (edge.r === r && edge.key === key && edge.path) return edge.path;
  const H = [0, 3, 6, 1, 4, 7, 2, 5, 8].map(i => M[i]), // by columns, as the engine has it
    parts = r.parts.map(p => ({ op: p.op, pts: placeOutline(p.pts, H).map(q => [vx + q[0] * w, vy + q[1] * h]) })),
    // the part of the view that is drawn: the photo's, and of an ordinary selection only what its shapes cover
    box = [Math.round(vx), Math.round(vy), Math.round(vx + w), Math.round(vy + h)],
    view = [0, 0, vw, vh],
    from = parts.filter(p => p.op === 'add').flatMap(p => p.pts),
    lim = [0, 1, 2, 3].map(i => {
      const f = i < 2 ? Math.max : Math.min,
        own = r.invert ? box[i] : from.reduce((v, p) => (i < 2 ? Math.min : Math.max)(v, p[i % 2]), i < 2 ? Infinity : -Infinity);
      return f(box[i], view[i], i < 2 ? Math.floor(own) - 1 : Math.ceil(own) + 1);
    }),
    W = lim[2] - lim[0],
    T = lim[3] - lim[1],
    path = new Path2D();
  if (W > 0 && T > 0) {
    const px = drawOutlines(
        parts.map(p => ({ op: p.op, pts: p.pts.map(q => [q[0] - lim[0], q[1] - lim[1]]) })),
        W,
        T,
      ),
      open = lim.map((v, i) => v === view[i] && v !== box[i]); // it goes on beyond the view
    for (const run of traceEdges(px, W, T, r.invert, open)) {
      path.moveTo(run[0] + lim[0], run[1] + lim[1]);
      for (let i = 2; i < run.length; i += 2) path.lineTo(run[i] + lim[0], run[i + 1] + lim[1]);
    }
  }
  Object.assign(edge, { r, key, path });
  return path;
}
// what the status line needs to know (ui/status.js); null when no selection tool is in use
export function selState() {
  if (!isSelTool(S.tool) || !canSelect()) return null;
  const r = S.region;
  return { region: r, live, inside: !!(r && over && inRegion(r, scr2src(over.at[0], over.at[1]))) };
}
export function drawSelection() {
  clearTimeout(ants);
  moveCursor();
  if (!canSelect() || (!S.region && !live)) return; // when it can be seen again, a frame is drawn
  const x = ctx2d(ovc),
    d = DPR(),
    still = state.reduceMotion,
    g = live;
  x.save();
  x.setTransform(d, 0, 0, d, 0, 0);
  const march = path => {
    x.lineWidth = 1;
    x.setLineDash([]);
    x.strokeStyle = 'rgba(0,0,0,.85)';
    x.stroke(path);
    x.setLineDash([4, 4]);
    x.lineDashOffset = still ? 0 : -(Math.floor(performance.now() / 120) % 8);
    x.strokeStyle = '#fff';
    x.stroke(path);
  };
  if (S.region && !(g && g.op === 'new' && !g.move)) {
    x.save();
    if (g && g.move) {
      const [a] = inView([g.a]);
      x.translate(g.b[0] - a[0], g.b[1] - a[1]);
    }
    march(edgePath(S.region));
    x.restore();
  }
  if (g && !g.move) {
    const path = new Path2D();
    shapeOf(g).forEach((p, i) => (i ? path.lineTo(p[0], p[1]) : path.moveTo(p[0], p[1])));
    path.closePath();
    march(path);
  }
  x.restore();
  // only the overlay is drawn again for it, not the photo; a frame that is due draws both
  if (!still) ants = setTimeout(() => requestAnimationFrame(() => !state.raf && hooks.drawOver()), 120);
}

// ---- commands ------------------------------------------------------------------------------------------------
const inEditor = () => !!(S.cur && GL && appEl.dataset.mode === 'pro' && !hooks.libVisible() && !S.cull);
// not while cropping, where the selection is not shown
export const canSelect = () => inEditor() && !cropMode();
export const hasRegion = () => canSelect() && !!S.region;
export const selectAll = () => canSelect() && setRegion({ parts: [], invert: true, feather: S.selFeather || 0 }, 'Select all');
export const deselect = () => {
  settleAnims(); // as in need(), here and in invertRegion()
  if (S.region) setRegion(null, 'Deselect');
};
export const canReselect = () => canSelect() && !S.region && !!lastRegion();
export const reselect = () => canReselect() && setRegion(lastRegion(), 'Reselect');
export const invertRegion = () => {
  settleAnims();
  if (S.region) put({ ...S.region, invert: !S.region.invert }, 'Invert selection');
};
const need = () => {
  settleAnims(); // the Feather slider's reset may still be on its way: it changes the selection
  if (S.region) return S.region;
  toast('Select part of the photo first', 2200);
  return null;
};
// why the photo cannot take the selection as one more mask, or ''
export function noRoomFor(r) {
  if (state.P.masks.length >= MAXM) return 'A photo can carry ' + MAXM + ' masks. Delete one to add another.';
  if (areaPts(state.P.masks) + countPts(r.parts) > AREA_ALL_PTS)
    return 'The drawn selections in this photo have too many points together. Delete a mask made from one first.';
  return '';
}
function addArea(r, extra) {
  const why = noRoomFor(r);
  if (why) {
    toast(why, 4200);
    return null;
  }
  return pushRegion(r, extra);
}
// the selection as the photo's last mask, under a name no other has; the caller knows there is room, and commits
export function pushRegion(r, extra) {
  const m = regionMask(r, extra),
    { masks } = state.P;
  m.name = freeName(masks, m.name);
  S.sel = masks.push(m) - 1;
  return m;
}
export const regionMask = (r, extra) => newMask('area', { parts: r.parts, invert: r.invert, feather: r.feather, ...extra });
// the selection as a mask with its own adjustments
export function adjustRegion() {
  const r = need();
  if (!r) return;
  const m = addArea(r),
    { tool } = S;
  if (!m) return;
  S.overlay = true;
  dropTool();
  hooks.showMasksPanel();
  syncAll();
  invalidate(1);
  commit('Add mask: ' + m.name);
  spendRegion(tool);
}
// the photo made transparent there; the selection stays, as in other editors
export function eraseRegion() {
  const r = need();
  if (!r) return;
  const { masks } = state.P,
    done = (m, i) =>
      m.parts === r.parts && m.invert === r.invert && m.feather === r.feather && m.opacity === 100 && isCut(masks, i) && maskGroupEnd(masks, i) === i + 1;
  if (masks.some(done)) return toast('This is already erased', 1600);
  if (!addArea(r, { cut: true })) return;
  S.overlay = false; // the red overlay would cover what was just erased
  syncAll();
  invalidate(0);
  commit('Erase selection');
}
// by: how far the layer is moved from where it was cut, on the photo (0..1)
export async function liftRegion(cut, by) {
  const r = need();
  if (!r) return;
  const { tool } = S,
    { layer } = await hooks.selectionToLayer(-1, { cut, region: r, by });
  if (layer && S.region === r) spendRegion(tool);
}
// the keys of the selection, before the editor's plain ones; true when it took the key. onControl: a control has the keyboard
export function selKey(e, k, onControl) {
  if (e.key === 'Escape' && live) return selCancel(live);
  if (!inEditor() || e.altKey) return false;
  if (e.metaKey || e.ctrlKey) {
    const run = { a: selectAll, d: deselect, i: invertRegion, j: () => liftRegion(false), D: reselect, J: () => liftRegion(true) }[
      e.shiftKey ? k.toUpperCase() : k
    ];
    if (!run) return false;
    if (!e.repeat && canSelect()) run();
    return true; // also when there is nothing to do: the browser's own Ctrl D and Ctrl J would be a surprise
  }
  if (!hasRegion()) return false;
  if (k === 'Delete' || k === 'Backspace') {
    if (e.repeat) return true;
    // with a layer in hand, it would be a surprise to lose part of the photo under it
    if (S.tool === 'layer' && selLayer()) toast('Erase takes from the photo, not from a layer. Choose a selection tool first.', 3200);
    else eraseRegion();
    return true;
  }
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k];
  if (!d || onControl || live || !isSelTool(S.tool)) return false;
  const n = (e.shiftKey ? 10 : 1) / origScale(),
    [w, h] = fullOut();
  nudge([(d[0] * n) / w, (d[1] * n) / h], 'nudge');
  return true;
}

// ---- the options bar -----------------------------------------------------------------------------------------
/** @type {HTMLElement[] | null} */
let bar = null,
  shown = false;
// tools that fill the bar with options of their own; the selection is not shown while cropping
const OWN_BAR = /^(brush|target|paint|heal|crop)$/;
const barWanted = () => !!GL && appEl.dataset.mode !== 'simple' && (isSelTool(S.tool) || (!!S.region && !OWN_BAR.test(S.tool)));
function buildBar() {
  const ops = seg(
      [
        ['new', 'New', 'selnew'],
        ['add', 'Add', 'seladd'],
        ['sub', 'Subtract', 'selsub'],
        ['int', 'Intersect', 'selint'],
      ],
      () => S.selOp,
      v => {
        S.selOp = v;
      },
    ),
    feather = slider({
      id: 'sel-feather',
      label: 'Feather',
      min: 0,
      max: 100,
      get: () => (S.region ? S.region.feather : S.selFeather),
      set: v => {
        S.selFeather = v;
        if (S.region) previewRegion({ ...S.region, feather: v });
      },
      commit: (label, key) => S.region && setRegion(S.region, 'Feather selection', key),
    });
  ops.id = 'sel-ops';
  ops.setAttribute('role', 'group');
  ops.setAttribute('aria-label', 'What the next shape does');
  [
    'New: drag inside the selection to move it, with Ctrl Alt to move its pixels, with Ctrl Shift Alt to move a copy of them',
    'Add to the selection, or hold Shift when a drag starts',
    'Subtract from the selection, or hold Alt when a drag starts',
    'Intersect: keep only what is in both, or hold Shift and Alt when a drag starts',
  ].forEach((t, i) => {
    /** @type {HTMLElement} */ (ops.children[i]).title = t;
  });
  const acts = [
    ['adjust', 'overlay', 'Adjust', 'a mask with its own adjustments', adjustRegion],
    ['copy', 'copy', 'Copy to layer', 'in the same place  (Ctrl J)', () => liftRegion(false)],
    ['cut', 'layers', 'Cut to layer', 'the photo becomes transparent there  (Ctrl Shift J)', () => liftRegion(true)],
    ['erase', 'erase', 'Erase', 'make the photo transparent there  (Delete)', eraseRegion],
    ['all', 'select', 'Select all', 'the whole photo  (Ctrl A)', selectAll, () => true],
    ['invert', 'invert', 'Invert', 'select everything else  (Ctrl I)', invertRegion],
    ['none', 'x', 'Deselect', 'back to no selection  (Ctrl D)', deselect],
    ['again', 'reset', 'Reselect', 'bring back the last selection  (Ctrl Shift D)', reselect, () => !S.region && !!lastRegion()],
  ].map(([id, ic, name, tip, run, can = () => !!S.region]) => {
    const b = /** @type {HTMLButtonElement} */ (el('button', id === 'adjust' ? 'chip' : 'ib'));
    b.type = 'button';
    b.id = 'sel-' + id;
    b.title = name + ': ' + tip;
    b.setAttribute('aria-label', /** @type {string} */ (name));
    b.append(icon(ic));
    if (id === 'adjust') b.append(el('span', null, /** @type {string} */ (name)));
    b.onclick = /** @type {() => void} */ (run);
    const sync = () => (b.disabled = !(/** @type {() => boolean} */ (can)()));
    syncers.push(sync);
    sync();
    return b;
  });
  // the bar is small until something is selected: a selection tool is in hand by default
  const [again] = acts.slice(-1),
    fit = () => {
      const none = !S.region;
      ops.hidden = none || !isSelTool(S.tool);
      for (const b of acts) if (b.id !== 'sel-all') b.hidden = none !== (b === again);
      again.hidden = again.hidden || !lastRegion();
      appEl.classList.toggle('selnone', none);
    };
  syncers.push(fit);
  fit();
  return [ops, feather, ...acts];
}
// fills the bar under the photo (buildToolbar2 in ui/masks.js); false when there is neither a selection nor a tool to make one
export function selBar() {
  shown = barWanted();
  appEl.classList.toggle('selbar', shown);
  if (!shown) return false;
  bar = bar || buildBar();
  $('#toolbar2').append(...bar);
  syncAll();
  return true;
}
// something was selected, or deselected, with another tool in hand
syncers.push(() => {
  if (barWanted() !== shown) buildToolbar2();
});
