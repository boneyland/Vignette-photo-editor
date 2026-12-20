// The tone curve's point editing, without the DOM: insert, move, and read a typed value. Points are [x, y] in 0..1, sorted by x.
import { clamp } from './util.js';

/** The least gap between two neighbouring points, so the spline never gets a zero-width span. */
export const CURVE_GAP = 0.012;
/** The most points a curve holds. */
export const CURVE_MAX = 12;

/**
 * Insert [x, y] at its sorted place and return its index (-1 when the curve is full). A click left of the black point
 * becomes the new first point and one right of the white point the new last, so the points stay in order.
 * @param {number[][]} p
 */
export function insertPoint(p, x, y) {
  if (p.length >= CURVE_MAX) return -1;
  let k = p.findIndex(q => q[0] > x);
  if (k < 0) k = p.length;
  p.splice(k, 0, [x, y]);
  return k;
}

/**
 * Move point i to (x, y), kept between its neighbours. The ends may only travel to the middle, so the black point
 * stays in the left half and the white point in the right.
 * @param {number[][]} p
 */
export function movePoint(p, i, x, y) {
  const last = p.length - 1,
    lo = i === 0 ? 0 : p[i - 1][0] + CURVE_GAP,
    hi = i === last ? 1 : p[i + 1][0] - CURVE_GAP;
  let nx = i === 0 ? clamp(x, 0, 0.5) : i === last ? clamp(x, 0.5, 1) : x;
  nx = clamp(nx, Math.min(lo, hi), hi);
  if (i === last) nx = Math.max(nx, lo);
  p[i] = [nx, clamp(y, 0, 1)];
  return p[i];
}

/** A typed 0..255 value as 0..1, or null when it is empty or not a finite number (the point then keeps its value). */
export function parseLevel(s) {
  if (typeof s !== 'string' || !s.trim()) return null;
  const v = +s;
  return Number.isFinite(v) ? clamp(v, 0, 255) / 255 : null;
}
