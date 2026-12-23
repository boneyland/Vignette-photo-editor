// The outlines of a drawn selection, as geometry: the shapes the tools draw, taken from the frame to the photo, combined, moved,
// simplified and hit. A selection is { parts, invert, feather }, the fields of a mask of type `area`, and is never changed in place.
import { clamp } from './util.js';
import { AREA_PARTS, AREA_PTS, AREA_ALL_PTS } from './constants.js';

/** @typedef {{ op: string, pts: number[][] }} Part @typedef {{ parts: Part[], invert: boolean, feather: number }} Region */

// the box a drag from a to b draws: square keeps its sides equal, centre draws it out from a
/** @param {number[]} a @param {number[]} b */
export function dragBox(a, b, square = false, centre = false) {
  let w = b[0] - a[0],
    h = b[1] - a[1];
  if (square) {
    const s = Math.max(Math.abs(w), Math.abs(h));
    w = w < 0 ? -s : s;
    h = h < 0 ? -s : s;
  }
  const [x, y] = centre ? [a[0] - w, a[1] - h] : a;
  return [Math.min(x, a[0] + w), Math.min(y, a[1] + h), Math.max(x, a[0] + w), Math.max(y, a[1] + h)];
}
export const rectPts = ([x0, y0, x1, y1]) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
// an ellipse in a box, with as many corners as keep it within a quarter of a pixel of the curve; long: its longer radius in the photo's pixels
export function ellipsePts([x0, y0, x1, y1], long) {
  const n = clamp(Math.ceil(Math.PI / Math.sqrt(0.5 / Math.max(1, long))), 32, 720);
  return Array.from({ length: n }, (_, i) => {
    const t = (i / n) * 2 * Math.PI;
    return [(x0 + x1 + (x1 - x0) * Math.cos(t)) / 2, (y0 + y1 + (y1 - y0) * Math.sin(t)) / 2];
  });
}
// points of the frame (0..1) on the photo (0..1), cut off at its edges; M: geoMatrix()'s, by rows. The cut is made before the
// division by the perspective, as a drag far outside the frame can reach past its horizon. [] when nothing is on the photo
/** @param {number[][]} pts @param {ArrayLike<number>} M */
export function toPhoto(pts, M) {
  let q = pts.map(([x, y]) => [0, 3, 6].map(r => M[r] * x + M[r + 1] * y + M[r + 2]));
  for (const side of [p => p[2] - 1e-6, p => p[0], p => p[2] - p[0], p => p[1], p => p[2] - p[1]]) {
    const out = [];
    q.forEach((p, i) => {
      const n = q[(i + 1) % q.length],
        a = side(p),
        b = side(n);
      if (a >= 0) out.push(p);
      if (a >= 0 !== b >= 0) out.push(p.map((v, c) => v + ((n[c] - v) * a) / (a - b)));
    });
    q = out;
  }
  const out = q.map(p => [clamp(p[0] / p[2], 0, 1), clamp(p[1] / p[2], 0, 1)]);
  return Math.abs(areaOf(out)) > 1e-12 || out.length > 4 ? out : [];
}
const areaOf = pts => pts.reduce((s, [x, y], i) => s + x * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * y, 0) / 2;
// a freehand outline with fewer points: none it loses was further from it than tol, in the units of size, unless more than max stay.
// It is gone over once, whatever max is, and one with very many points is thinned out first: the time grows with their square at worst
/** @param {number[][]} pts @param {number[]} size @param {number} tol */
export function simplify(pts, size, tol, max = AREA_PTS) {
  if (pts.length < 4) return pts;
  const every = Math.ceil(pts.length / (max * 8));
  if (every > 1) pts = pts.filter((_, i) => i % every === 0);
  const n = pts.length,
    X = Float64Array.from([...pts, pts[0]], p => p[0] * size[0]),
    Y = Float64Array.from([...pts, pts[0]], p => p[1] * size[1]),
    worth = new Float64Array(n); // how far off the outline would be without the point, squared
  let far = 1;
  const from0 = i => (X[i] - X[0]) ** 2 + (Y[i] - Y[0]) ** 2;
  for (let i = 2; i < n; i++) if (from0(i) > from0(far)) far = i;
  worth[0] = worth[far] = Infinity;
  const todo = [
    [0, far, Infinity],
    [far, n, Infinity],
  ];
  for (let s; (s = todo.pop());) {
    const [a, b, up] = s,
      dx = X[b] - X[a],
      dy = Y[b] - Y[a],
      l = dx * dx + dy * dy;
    let at = -1,
      d = tol * tol;
    for (let i = a + 1; i < b; i++) {
      const px = X[i] - X[a],
        py = Y[i] - Y[a],
        t = l ? Math.min(1, Math.max(0, (px * dx + py * dy) / l)) : 0,
        e = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      if (e > d) {
        d = e;
        at = i;
      }
    }
    if (at < 0) continue;
    worth[at] = Math.min(up, d); // never more than the point it hangs from
    todo.push([a, at, worth[at]], [at, b, worth[at]]);
  }
  const keep = pts.map((_, i) => i).filter(i => worth[i] > 0);
  if (keep.length > max) keep.sort((i, j) => worth[j] - worth[i] || i - j).length = max;
  return keep.sort((i, j) => i - j).map(i => pts[i]);
}
export const countPts = parts => parts.reduce((n, p) => n + p.pts.length, 0);
// is a point of the photo selected: the last part it is in decides, as in drawOutlines()
/** @param {Region} r @param {number[]} at */
export function inRegion(r, [x, y]) {
  let on = false;
  for (const { op, pts } of r.parts) {
    let w = 0;
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length];
      if (p[1] <= y === q[1] <= y) return;
      const side = (q[0] - p[0]) * (y - p[1]) - (x - p[0]) * (q[1] - p[1]);
      if (q[1] > p[1] ? side > 0 : side < 0) w += q[1] > p[1] ? 1 : -1;
    });
    if (op === 'int') on = on && w !== 0;
    else if (w) on = op === 'add';
  }
  return on !== r.invert;
}
// a selection with one more shape. An inverted one is everything but its parts, so what adds to it takes from them.
// Returns { region }, or { why } it cannot be: the limits are those a saved recipe is held to (sanitizeMask)
/** @param {Region} r @param {string} op 'add', 'sub' or 'int' @param {number[][]} pts @returns {{ region?: Region, why?: string }} */
export function combine(r, op, pts) {
  const swap = { add: 'sub', sub: 'add' };
  let { parts, invert } = r;
  if (invert && op === 'int') {
    // inside the shape and not in the parts: the shape, with each part taken from it instead of added, and nothing beyond it
    if (parts.some(p => p.op === 'int')) return { why: 'An intersected and then inverted selection cannot be intersected again. Subtract from it instead.' };
    parts = [{ op: 'add', pts }, ...parts.map(p => ({ op: swap[p.op], pts: p.pts }))];
    if (parts.some((p, i) => i && p.op === 'add')) parts.push({ op, pts });
    invert = false;
  } else parts = [...parts, { op: invert ? swap[op] : op, pts }];
  if (parts.length > AREA_PARTS) return { why: 'A selection can have ' + AREA_PARTS + ' shapes. Make a mask or a layer of it, and go on with a new one.' };
  if (countPts(parts) > AREA_ALL_PTS) return { why: 'This selection has too many points. Make a mask or a layer of it, and go on with a new one.' };
  return { region: { parts, invert, feather: r.feather } };
}
// the parts moved by d in the frame (0..1); M: the frame to the photo, inv: back. What leaves the photo is cut off
/** @param {Region} r @param {number[]} d @param {ArrayLike<number>} M @param {ArrayLike<number>} inv @returns {Region} */
export function moveRegion(r, d, M, inv) {
  const parts = [];
  for (const { op, pts } of r.parts) {
    const to = toPhoto(
      pts.map(([x, y]) => {
        const z = inv[6] * x + inv[7] * y + inv[8];
        return [(inv[0] * x + inv[1] * y + inv[2]) / z + d[0], (inv[3] * x + inv[4] * y + inv[5]) / z + d[1]];
      }),
      M,
    );
    if (to.length > 2) parts.push({ op, pts: to.length > AREA_PTS ? simplify(to, [1, 1], 1e-6) : to });
    else if (op === 'int') parts.push({ op, pts: [] }); // nothing is inside of it any more
  }
  return { ...r, parts };
}
// The outlines around what is inside (at least half) in a drawing, as runs of corners [x, y, …] in its pixels. open: the drawing's
// sides (left, top, right, bottom) beyond which it goes on, so that no line is drawn there
/** @param {Uint8Array} px @param {boolean[]} open @returns {number[][]} */
export function traceEdges(px, w, h, invert = false, open = [false, false, false, false]) {
  const V = w + 1,
    out = new Uint8Array(V * (h + 1)), // for each corner, the edges that leave it, inside on their right: 1 right, 2 down, 4 left, 8 up
    on = i => px[i] > 127 !== invert,
    runs = [];
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      if (!on(i)) continue;
      const v = y * V + x;
      if (y ? !on(i - w) : !open[1]) out[v] |= 1;
      if (x < w - 1 ? !on(i + 1) : !open[2]) out[v + 1] |= 2;
      if (y < h - 1 ? !on(i + w) : !open[3]) out[v + V + 1] |= 4;
      if (x ? !on(i - 1) : !open[0]) out[v + V] |= 8;
    }
  const step = [1, V, -1, -V];
  for (let s = 0; s < out.length; s++)
    while (out[s]) {
      const run = [s % V, Math.floor(s / V)];
      let v = s,
        dir = -1;
      while (out[v]) {
        // where two corners touch, turn right: they stay two outlines
        const d = [dir + 1, dir, dir + 3, dir + 2].map(k => (k + 4) % 4).find(k => out[v] & (1 << k)) ?? 0;
        if (dir >= 0 && d !== dir) run.push(v % V, Math.floor(v / V));
        out[v] &= ~(1 << d);
        dir = d;
        v += step[d];
      }
      run.push(v % V, Math.floor(v / V));
      runs.push(run);
    }
  return runs;
}
