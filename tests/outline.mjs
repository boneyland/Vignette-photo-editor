// The geometry of the selection tools (js/core/outline.js) without a browser: shapes, clipping to the photo, simplifying, moving,
// what one more shape does to a selection, and the traced edge. Combining is checked against the same rule applied point by point.
// usage: npm run test:outline   (node only)
import { combine, countPts, dragBox, ellipsePts, inRegion, moveRegion, rectPts, simplify, toPhoto, traceEdges } from '../js/core/outline.js';
import { geoMatrix, m3ap, m3inv, newP } from '../js/core/model.js';
import { AREA_ALL_PTS, AREA_PARTS, AREA_PTS } from '../js/core/constants.js';
import { drawOutlines } from '../js/gpu/area.js';

let bad = 0;
const check = (name, ok, info) => {
  if (!ok) bad++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || info === undefined ? '' : '  ' + JSON.stringify(info)));
};
const I = [1, 0, 0, 0, 1, 0, 0, 0, 1],
  none = { parts: [], invert: false, feather: 7 },
  box = (...b) => rectPts(b),
  grid = [...Array(400)].map((_, i) => [((i % 20) + 0.513) / 20, (Math.floor(i / 20) + 0.487) / 20]);

check('a drag to any side gives a box', dragBox([5, 6], [2, 9]).join() === '2,6,5,9');
check('square takes the longer side and keeps the direction', dragBox([5, 5], [2, 6], true).join() === '2,5,5,8');
check('from the centre', dragBox([5, 5], [7, 6], false, true).join() === '3,4,7,6' && dragBox([5, 5], [7, 6], true, true).join() === '3,3,7,7');
for (const long of [20, 400, 4000]) {
  const p = ellipsePts([-long, -long, long, long], long),
    mid = Math.hypot(p[0][0] + p[1][0], p[0][1] + p[1][1]) / 2;
  check('an ellipse is within a quarter of a pixel of its curve, radius ' + long, long - mid <= 0.25 && p.length <= 720, [p.length, long - mid]);
}
{
  const c = toPhoto(box(-0.5, 0.25, 0.5, 2), I);
  check('a shape is cut off at the photo', c.every(p => p.every(v => v >= 0 && v <= 1)) && c.some(p => p[0] === 0) && c.some(p => p[1] === 1), c);
  check('a shape beside the photo is nothing', toPhoto(box(-0.5, 0.2, -0.1, 0.8), I).length === 0);
  const img = { w: 1500, h: 1000 },
    geo = Object.assign(newP().geo, { perspV: 90, perspH: 60, angle: 12, crop: [0.3, 0.3, 0.3, 0.3] }),
    M = geoMatrix(img, geo),
    far = { parts: [{ op: 'add', pts: toPhoto(box(-30, -30, 30, 30), M) }], invert: false, feather: 0 };
  check(
    'a drag far past a strong perspective correction selects the photo, not its mirror image',
    [
      [0.2, 0.2],
      [0.5, 0.5],
      [0.9, 0.9],
    ].every(p => inRegion(far, m3ap(M, p[0], p[1]))) && far.parts[0].pts.every(p => p.every(v => v >= 0 && v <= 1)),
    far.parts[0].pts,
  );
  const r = { parts: [{ op: 'add', pts: toPhoto(box(0.2, 0.2, 0.5, 0.5), M) }], invert: false, feather: 3 },
    to = moveRegion(r, [0.2, 0.1], M, m3inv(M)),
    seen = to.parts[0].pts.map(p => m3ap(m3inv(M), p[0], p[1]));
  check(
    'moving keeps the shape in the frame, whatever the perspective',
    seen.every((p, i) => Math.hypot(p[0] - [0.4, 0.7, 0.7, 0.4][i], p[1] - [0.3, 0.3, 0.6, 0.6][i]) < 1e-6) && to.feather === 3,
    seen,
  );
  const gone = moveRegion(
    {
      parts: [
        { op: 'add', pts: box(0.1, 0.1, 0.9, 0.9) },
        { op: 'int', pts: box(0.1, 0.1, 0.2, 0.2) },
      ],
      invert: false,
      feather: 0,
    },
    [-0.5, 0],
    I,
    I,
  );
  check('a shape to intersect with, moved off the photo, still leaves nothing', gone.parts.length === 2 && !grid.some(p => inRegion(gone, p)));
}
{
  const noisy = Array.from({ length: 6000 }, (_, i) => {
      const t = (i / 6000) * 2 * Math.PI,
        r = 0.3 + 0.00004 * Math.sin(i);
      return [0.5 + r * Math.cos(t), 0.5 + r * Math.sin(t)];
    }),
    s = simplify(noisy, [4000, 4000], 0.5),
    off = Math.max(...s.map(p => Math.abs(Math.hypot(p[0] - 0.5, p[1] - 0.5) - 0.3) * 4000));
  check('a lasso is simplified', s.length > 30 && s.length < 1000 && off < 1, [s.length, off]);
  const wild = Array.from({ length: 9000 }, (_, i) => [i % 2 ? 0.9 : 0.1, i / 9000]);
  const t0 = performance.now(),
    few = simplify(wild, [4000, 4000], 0.5).length,
    ms = Math.round(performance.now() - t0);
  check('a scribble never has more points than a saved recipe may, and does not hold the page up', few <= AREA_PTS && few > 1000 && ms < 1500, { few, ms });
}
// every order of up to four shapes, with an inversion anywhere between them
{
  const shapes = [box(0.1, 0.1, 0.6, 0.6), box(0.4, 0.3, 0.9, 0.8), box(0.3, 0.05, 0.5, 0.95), box(0.2, 0.4, 0.8, 0.55)],
    ops = ['add', 'sub', 'int', 'inv'],
    within = shapes.map(pts => grid.map(p => inRegion({ parts: [{ op: 'add', pts }], invert: false, feather: 0 }, p)));
  let wrong = 0,
    refused = 0,
    n = 0;
  for (let code = 0; code < 4 ** 5; code++) {
    let r = { ...none, parts: [{ op: 'add', pts: shapes[0] }] },
      want = grid.map(p => inRegion(r, p)),
      cut = false;
    for (let i = 0; i < 5; i++) {
      const op = ops[Math.floor(code / 4 ** i) % 4];
      if (op === 'inv') {
        r = { ...r, invert: !r.invert };
        want = want.map(v => !v);
        continue;
      }
      const pts = shapes[(i % 3) + 1],
        q = combine(r, op, pts),
        one = within[(i % 3) + 1];
      if (!q.region) {
        cut = true;
        break;
      }
      r = q.region;
      want = want.map((v, k) => (op === 'add' ? v || one[k] : op === 'sub' ? v && !one[k] : v && one[k]));
    }
    if (cut) {
      refused++;
      continue;
    }
    n++;
    const px = drawOutlines(
      r.parts.map(p => ({ op: p.op, pts: p.pts.map(q => [q[0] * 40, q[1] * 40]) })),
      40,
      40,
    );
    if (
      r.feather !== 7 ||
      grid.some((p, k) => inRegion(r, p) !== want[k] || (px[Math.floor(p[1] * 40) * 40 + Math.floor(p[0] * 40)] > 127 !== r.invert) !== want[k])
    )
      wrong++;
  }
  check('add, subtract, intersect and invert in any order select what they say', !wrong && n > 700, { wrong, n, refused });
}
{
  let r = none;
  for (let i = 0; i < AREA_PARTS; i++) r = combine(r, 'add', box(0, 0, 0.1, 0.1)).region;
  check('no more shapes than a saved recipe may have', r.parts.length === AREA_PARTS && !!combine(r, 'add', box(0, 0, 1, 1)).why);
  const big = Array(AREA_PTS).fill([0, 0]);
  r = none;
  while (countPts(r.parts) + AREA_PTS <= AREA_ALL_PTS) r = combine(r, 'add', big).region;
  check('nor more points', !!combine(r, 'add', big).why);
}
// the edge
{
  const px = (w, rows) =>
      Uint8Array.from(
        rows
          .join('')
          .split('')
          .map(c => (c === '#' ? 255 : 0)),
      ),
    len = runs => runs.reduce((n, r) => n + r.reduce((s, v, i) => (i > 1 ? s + Math.abs(v - r[i - 2]) : s), 0), 0);
  const ring = px(5, ['#####', '#...#', '#...#', '#####', '.....']),
    e = traceEdges(ring, 5, 5);
  check('the edge goes round the outside and the hole', e.length === 2 && len(e) === 18 + 10 && e.every(r => r.length === 10), e);
  const two = traceEdges(px(2, ['#.', '.#']), 2, 2);
  check('two that touch at a corner are two', two.length === 2 && len(two) === 8, two);
  check('inverted, it also follows the border', len(traceEdges(px(3, ['...', '.#.', '...']), 3, 3, true)) === 12 + 4);
  check('no edge where the picture goes on', len(traceEdges(px(2, ['##', '##']), 2, 2, false, [true, false, true, false])) === 4);
}
console.log(bad ? bad + ' failed' : 'all passed');
process.exit(bad ? 1 : 0);
