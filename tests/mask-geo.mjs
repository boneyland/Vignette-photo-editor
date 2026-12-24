// Mask groups and quarter turns in js/core/model.js, without a browser: what the shader is told about a hidden mask and one
// that makes the photo transparent,
// where a piece copied to a layer goes, what a delete takes along and where the selection goes, which masks Paste and Sync copy and keep, and which way a turn goes on a flipped photo.
// usage: npm run test:mask-geo   (node only)
import {
  buildUniforms,
  cutsOut,
  frameOverPhoto,
  geoMatrix,
  isClear,
  isCut,
  m3ap,
  maskGroupEnd,
  mergeMasks,
  newMask,
  newP,
  outSize,
  removeMask,
  turnGeo,
  flipGeo,
  cloneP,
} from '../js/core/model.js';
import { hooks } from '../js/core/hooks.js';
import { areaPlan, drawOutlines, placeOutline } from '../js/gpu/area.js';
import { VL } from '../js/layers.js';

Object.defineProperty(hooks, 'GL', { value: false }); // js/wiring.js fills it in the page; the masks do not depend on it

let bad = 0;
const check = (name, ok, info) => {
  if (!ok) bad++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || info === undefined ? '' : '  ' + JSON.stringify(info)));
};

// the group weights as the develop shader works them out (js/gpu/shaders.js), with every shown mask at the weight ws[i]
const img = { w: 300, h: 200 };
function weights(masks, ws) {
  const P = newP();
  P.masks = masks;
  const u = buildUniforms(img, P, { scale: 1 }),
    out = {};
  let head = -1;
  masks.forEach((m, i) => {
    const w = u.MA[i * 4] ? ws[i] * u.MA[i * 4 + 3] : 0,
      op = u.MC[i * 4 + 3];
    if (!op || head < 0) out[(head = i)] = w;
    else out[head] = op === 1 ? Math.max(out[head], w) : op === 2 ? out[head] * (1 - w) : out[head] * w;
  });
  return out;
}
const mk = (op, on = true) => Object.assign(newMask('radial', {}), { on }, op ? { op } : {});
const near = (a, b) => Math.abs(a - b) < 1e-6;
for (const [op, shown] of [
  ['add', 0.8],
  ['sub', 0.1],
  ['int', 0.4],
]) {
  check(`${op}: both shown`, near(weights([mk(), mk(op)], [0.5, 0.8])[0], shown));
  check(`${op}: hidden, the group is its first mask alone`, near(weights([mk(), mk(op, false)], [0.5, 0.8])[0], 0.5));
  check(`${op}: the first mask hidden, the group is off`, weights([mk(null, false), mk(op)], [0.5, 0.8])[0] === 0);
}
{
  const w = weights([mk(null, false), mk('add'), mk(), mk('add')], [0.5, 0.8, 0.3, 0.6]);
  check('a hidden group leaves the next one alone', w[0] === 0 && near(w[2], 0.6), w);
}

// Make transparent: the first mask of a group of the photo carries it, and only while it is shown
{
  const cut = (o, op) => Object.assign(mk(op), { cut: true }, o),
    told = masks => {
      const P = newP();
      P.masks = masks;
      const u = buildUniforms(img, P, { scale: 1 });
      return masks.map((m, i) => (isCut(masks, i) ? 1 : 0) + ':' + u.M5[i * 4 + 1]).join(' ');
    };
  for (const [name, masks, want] of [
    ['a mask of its own', [mk(), cut()], '0:0 1:1'],
    ['the first mask of a group', [cut(), mk('sub')], '1:1 0:0'],
    ['not a combined mask', [mk(), cut({}, 'add')], '0:0 0:0'],
    ['a first mask marked as combined heads its group', [cut({}, 'add')], '1:1'],
    ['not a hidden mask', [cut({ on: false }), mk('add')], '0:0 0:0'],
    ["not a layer's mask", [cut({ layer: 1 })], '0:0'],
  ])
    check('make transparent: ' + name, told(masks) === want, told(masks));
  const P = Object.assign(newP(), { masks: [cut()] });
  check('make transparent: nothing without WebGL2, but a transparent original still is', !cutsOut(P) && !isClear({}, P) && isClear({ alphaTex: {} }, newP()));
  const c = mergeMasks([], [cut(), mk('sub')]);
  check('make transparent: Paste and Sync copy it', c[0].cut === true && !('cut' in c[1]) && !('cut' in mk()));
}

// Copy to layer: the placement puts the piece's pixels back where they were, survives validation, and is never too small to keep
{
  let off = 0,
    kept = true;
  for (const [W, H, w, h] of [
    [6000, 4000, 4096, 2731],
    [3000, 4001, 3000, 4001],
    [900, 900, 900, 900],
  ])
    for (const box of [
      [0, 0, W, H],
      [100, 200, 300, 50],
      [W - 40, 3, 40, 500],
      [W - 1, H - 1, 1, 1],
      [0, 0, 1, 1],
      [17, 33, W - 60, 9],
    ]) {
      const A = w / h,
        { box: b, place } = VL.pieceAt(box, W, H, A),
        L = VL.sanitize([{ ...place, id: 1, src: 'layer:x', piece: true }])[0];
      kept &&= L.piece === true && ['x', 'y', 'scale', 'w', 'h'].every(k => L[k] === place[k]);
      kept &&= b[0] >= 0 && b[1] >= 0 && b[0] + b[2] <= W && b[1] + b[3] <= H && b.every(Number.isInteger);
      kept &&= b[0] <= box[0] && b[1] <= box[1] && b[0] + b[2] >= box[0] + box[2] && b[1] + b[3] >= box[1] + box[3];
      for (const [u, v] of [
        [0, 0],
        [1, 1],
      ]) {
        const p = VL.toSrc(L, A, u, v);
        off = Math.max(off, Math.abs(p[0] * W - b[0] - u * b[2]), Math.abs(p[1] * H - b[1] - v * b[3]));
      }
    }
  check('a piece keeps its place through validation, inside the photo and around the selection', kept);
  check('a piece goes back to the pixel', off < 0.02, off);
  const there = [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ].map(([flipH, flipV]) => {
    const L = VL.sanitize([{ id: 1, src: 'layer:x', w: 4, h: 3, x: 0.4, y: 0.6, scale: 0.5, rot: 0, flipH, flipV }])[0],
      p = VL.toSrc(L, 1.5, 0.1, 0.2),
      q = VL.fromSrc({ ...L, rot: 33 }, 1.5, ...VL.toSrc({ ...L, rot: 33 }, 1.5, 0.1, 0.2));
    return p[0] > L.x === flipH && p[1] > L.y === flipV && Math.hypot(q[0] - 0.1, q[1] - 0.2) < 1e-9;
  });
  check('a flipped layer has its corners the other way round, and finds a point of the photo again', there.every(Boolean), there);
  const least = o => VL.sanitize([{ id: 1, src: 'layer:x', w: 4, h: 3, scale: 0, ...o }])[0].scale;
  check('a piece can be made smaller than other layers', least({ piece: true }) === 0.01 && least({}) === 0.05, [least({ piece: true }), least({})]);
  // the lens correction of the framed photo, worked out on the whole photo: the same distance from the frame's middle
  let worst = 0;
  for (const geo of [
    {},
    { angle: 7, crop: [0.1, 0.2, 0.5, 0.6] },
    { rot: 1, flipH: true, crop: [0, 0.1, 0.7, 0.4] },
    { rot: 2, angle: -12, crop: [0.3, 0.3, 0.4, 0.4] },
  ]) {
    const g = { ...newP().geo, ...geo },
      I = { w: 3000, h: 2000 },
      { tile, size } = frameOverPhoto(I, g),
      out = outSize(I, g),
      // the shader's r2 (FS_GEOM): from the frame's middle, 1 at its corners
      r2 = (u, v, A) => (((u - 0.5) * A) ** 2 + (v - 0.5) ** 2) / (0.25 * (A * A + 1));
    check("the frame over the photo has the output's size, in the photo's axes", size.join() === (g.rot % 2 ? out.reverse() : out).join());
    for (const [u, v] of [
      [0.5, 0.5],
      [0, 0],
      [0.9, 0.2],
      [0.3, 1],
    ]) {
      const [x, y] = m3ap(geoMatrix(I, g), u, v);
      const [ow, oh] = outSize(I, g);
      worst = Math.max(worst, Math.abs(r2(tile[0] + x * tile[2], tile[1] + y * tile[3], size[0] / size[1]) - r2(u, v, ow / oh)));
    }
  }
  check('the lens correction is centred on the frame, however it is turned', worst < 1e-3, worst);
}

// a drawn selection: its outline is moved into the frame by the inverse of the matrix the shaders go by
{
  const u = (geo, o) => {
    const P = newP();
    Object.assign(P.geo, geo);
    P.masks = [
      newMask('radial'),
      newMask('area', { on: false }),
      newMask('area', { feather: 10, parts: [{ op: 'add', pts: [[0.4, 0.4], [0.6, 0.4], [0.5, 0.6]] }] }),
    ]; // prettier-ignore
    return { u: buildUniforms({ w: 3000, h: 2000 }, P, { scale: 1, ...o }), P };
  };
  let off = 0;
  for (const geo of [{}, { angle: 11, rot: 1, flipH: true, crop: [0.1, 0.2, 0.5, 0.6] }, { perspV: 80, perspH: -60, rot: 3 }]) {
    const { u: q, P } = u(geo),
      pts = P.masks[2].parts[0].pts;
    placeOutline(pts, q.H).forEach(([x, y], i) => {
      const s = m3ap(geoMatrix({ w: 3000, h: 2000 }, P.geo), x, y);
      off = Math.max(off, Math.abs(s[0] - pts[i][0]), Math.abs(s[1] - pts[i][1]));
    });
  }
  check('a drawn selection lies where it was drawn, in any framing', off < 1e-5, off);
  const { u: q } = u({});
  check('only a drawn selection in use is drawn, in the layer its mask names', q.areas.length === 1 && q.MA[4] === 0 && q.MA[8] === 6 && q.MA[9] === 0);
  const area = (geo, o) => u(geo, o).u.areas[0],
    persp = { perspV: 70, angle: 5 };
  check(
    'its feather is a part of the photo, whatever the framing or the size rendered',
    [area({}), area({}, { scale: 0.5 }), area({ crop: [0.3, 0.1, 0.4, 0.5] }), area(persp)].every(a => near(a.reach, 30)),
  );
  check('a render at half the size takes two pixels of the photo to one', near(area({}).px, 1) && near(area({}, { scale: 0.5 }).px, 2), area({}).px);
  // tiles of one export share their texels
  {
    const plan = tile => {
        const q = u(persp, { tile }).u;
        return areaPlan(q.areas[0], q.H, 4096);
      },
      all = plan(),
      part = plan([0.5, 0.5, 0.5, 0.5]);
    check('every tile of an export feathers alike', part.t === all.t && [part.x, part.y].every(Number.isInteger) && part.w < all.w, [all, part]);
  }
  // a corner past the horizon is cut off, not turned inside out: x stays on its side and every point is finite
  const past = placeOutline([[0.5, 0], [1, 1], [0, 1]], [1, 0, 0, 0, 1, 1.2, 0, 0, 1]); // prettier-ignore
  check('an outline past the horizon stays finite', past.length >= 3 && past.flat().every(Number.isFinite), past);
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1],
    plan = (reach, max, size = [1000, 500], H = I) => areaPlan({ reach, px: 1, size }, H, max),
    pl = plan(160, 4096);
  check('a wide feather is drawn small, with its reach as margin', pl.t === 10 && pl.x <= -16 && pl.w < 200 && pl.reach === 16 && plan(0.2, 4096) === null, pl);
  const tight = plan(8, 4096, [4096, 2700]);
  check('a feathered drawing fits the largest texture', tight.w <= 4096 && tight.h <= 4096 && tight.x < 0 && tight.x + tight.w > 4096 / tight.t, tight);
  const sky = plan(20, 4096, [1000, 500], [1, 0, 0, 0, 1, 1.2, 0, 0, -0.5]);
  check('a frame that looks past the horizon takes in the whole photo', sky.x < 0 && sky.x + sky.w > 1000 / sky.t && sky.y + sky.h > 500 / sky.t, sky);
  const c = mergeMasks([], [newMask('area', { parts: [{ op: 'add', pts: [[0, 0], [1, 0], [1, 1]] }] })]); // prettier-ignore
  check('Paste and Sync copy a drawn selection', c.length === 1 && c[0].parts[0].pts.length === 3);
  const many = () => newMask('area', { parts: [...Array(5)].map(() => ({ op: 'add', pts: Array.from({ length: 2000 }, (_, i) => [i / 2000, (i % 7) / 7]) })) });
  check('but not past the points one photo may have', mergeMasks([], [many(), many(), newMask('linear')]).map(m => m.type).join() === 'area,linear'); // prettier-ignore
  const P = newP();
  P.masks = [many()];
  check('a history step shares the outlines instead of copying them', cloneP(P).masks[0].parts === P.masks[0].parts && cloneP(P).masks[0] !== P.masks[0]);
}

// the outlines' cover: exact at an edge, and the same whichever part of the picture is drawn
{
  const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], // prettier-ignore
    ring = (x, y, r, n = 90) => Array.from({ length: n }, (_, i) => [x + r * Math.cos((i / n) * 2 * Math.PI), y + r * Math.sin((i / n) * 2 * Math.PI)]),
    draw = (parts, w = 40, h = 30) =>
      drawOutlines(
        parts.map(([op, pts]) => ({ op, pts })),
        w,
        h,
      ),
    at = (d, x, y, w = 40) => d[y * w + x];
  let d = draw([['add', box(5.25, 4, 10, 8.5)]]);
  check('an edge part of the way through a pixel covers that part of it', [at(d, 4, 5), at(d, 5, 5), at(d, 6, 5), at(d, 9, 8), at(d, 10, 5), at(d, 5, 8)].join() === '0,191,255,128,0,96'); // prettier-ignore
  const poly = [[3.3, 2.1], [36.2, 9.4], [20.7, 27.9], [8.1, 17.6]], // prettier-ignore
    shoe = Math.abs(poly.reduce((s, [x, y], i) => s + x * poly[(i + 1) % 4][1] - poly[(i + 1) % 4][0] * y, 0)) / 2,
    sum = q => q.reduce((s, v) => s + v, 0) / 255;
  check('the cover adds up to the area of the outline', Math.abs(sum(draw([['add', poly]])) - shoe) < 0.3, [sum(draw([['add', poly]])), shoe]);
  check('whichever way round it is drawn', draw([['add', poly]]).join() === draw([['add', [...poly].reverse()]]).join());
  const A = box(2, 2, 20, 20),
    B = box(10, 10, 30, 28);
  const four = parts => ((d = draw(parts)), [at(d, 5, 5), at(d, 15, 15), at(d, 25, 25), at(d, 35, 5)].map(v => v / 255).join(''));
  check('add, subtract and intersect', [['add'], ['sub'], ['int']].map(([op]) => four([['add', A], [op, B]])).join() === '1110,1000,0100', four([['add', A], ['int', B]])); // prettier-ignore
  check('an intersection with something outside the frame leaves nothing', sum(draw([['add', A], ['int', box(50, 50, 60, 60)]])) === 0); // prettier-ignore
  const star = [0, 2, 4, 1, 3].map(i => [20 + 12 * Math.sin(i * 1.2566), 15 - 12 * Math.cos(i * 1.2566)]);
  check('a loop where an outline crosses itself is inside', at(draw([['add', star]]), 20, 15) === 255);
  // a tile of a larger drawing, with edges that leave it on every side
  const big = [['add', ring(200.3, 150.7, 140)], ['add', [[-900, 40.2], [1500, 71.9], [300, 260]]], ['sub', ring(170, 120, 60)], ['int', [[-50, -70], [390, 8], [420, 900], [10, 280]]]], // prettier-ignore
    whole = draw(big, 400, 300);
  let worst = 0;
  for (const [tx, ty] of [
    [0, 0],
    [90, 60],
    [201, 133],
    [310, 219],
  ]) {
    const t = draw(big.map(([op, pts]) => [op, pts.map(([x, y]) => [x - tx, y - ty])]), 81, 71); // prettier-ignore
    for (let y = 0; y < 71; y++) for (let x = 0; x < 81; x++) worst = Math.max(worst, Math.abs(t[y * 81 + x] - whole[(y + ty) * 400 + x + tx]));
  }
  check('tiles agree to one level in 255', worst <= 1, worst);
  // against 16 x 16 points a pixel
  const hit = (pts, x, y) => {
    let n = 0;
    pts.forEach(([x0, y0], i) => {
      const [x1, y1] = pts[(i + 1) % pts.length];
      if (y0 <= y !== y1 <= y && x < x0 + ((y - y0) * (x1 - x0)) / (y1 - y0)) n += y1 > y0 ? 1 : -1;
    });
    return n !== 0;
  };
  let off = 0;
  const one = [[-20, 3], [70, 14.3], [31, 35], [12.2, -9]], // prettier-ignore
    got = draw([['add', one]]);
  for (let y = 0; y < 30; y++)
    for (let x = 0; x < 40; x++) {
      let n = 0;
      for (let j = 0; j < 256; j++) n += hit(one, x + ((j & 15) + 0.5) / 16, y + ((j >> 4) + 0.5) / 16) ? 1 : 0;
      off = Math.max(off, Math.abs(got[y * 40 + x] - (n / 256) * 255));
    }
  check('and with counting points inside, for edges that leave the frame', off < 16, off);
  // shapes with an edge in common, and an outline that crosses itself: no line, no hole
  d = draw([['add', box(2.5, 2.5, 20.3, 20)], ['sub', box(2.5, 2.5, 20.3, 20)]]); // prettier-ignore
  check(
    'a shape taken from itself leaves nothing',
    d.every(v => v === 0),
    Math.max(...d),
  );
  d = draw([['add', box(2, 2, 4.5, 20)], ['add', box(4.5, 2, 9, 20)]]); // prettier-ignore
  check('two shapes that meet leave no line between them', at(d, 4, 10) === 255, at(d, 4, 10));
  d = draw([['add', [[1, 1], [8, 8], [8, 1], [1, 8]]]]); // prettier-ignore
  check('an outline that crosses itself has no hole there', Math.abs(at(d, 4, 4) - 128) <= 1, at(d, 4, 4));
  check('an empty outline selects nothing: an intersection with it is empty', draw([['add', A], ['int', []]]).every(v => v === 0)); // prettier-ignore
  // the work is bounded, not timed: outlines no person draws end, and still select about the right part
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647,
    comb = (n, f) => Array.from({ length: n }, (_, i) => f(i)),
    share = q => sum(q) / q.length;
  const teeth = draw([['add', comb(1999, i => [(i / 1998) * 400, i % 2 ? 300 : 0])], ['add', box(0, 0, 200, 300)]], 400, 300); // prettier-ignore
  check('thousands of tall edges are drawn', Math.abs(share(teeth) - 0.75) < 0.02, share(teeth));
  const tangle = [...Array(8)].map(() => ['add', comb(2000, () => [rand() * 400, rand() * 300])]),
    parts = tangle.map(([op, pts]) => ({ op, pts }));
  check('and so is a tangle, also with little work allowed', share(drawOutlines(parts, 400, 300, 1e5)) > 0.8 && share(drawOutlines(parts, 400, 300)) > 0.8);
}

// deletes: A, B with C added and D cut out, E
const list = () => [{ n: 'A' }, { n: 'B' }, { n: 'C', op: 'add' }, { n: 'D', op: 'sub' }, { n: 'E' }];
const del = (i, sel) => {
  const m = list(),
    s = removeMask(m, i, sel);
  return m.map(x => x.n).join('') + ' ' + (s < 0 ? '-' : m[s].n);
};
check('a group ends before the next mask of its own', maskGroupEnd(list(), 1) === 4 && maskGroupEnd(list(), 0) === 1 && maskGroupEnd(list(), 2) === 3);
for (const [name, i, sel, want] of [
  ["a group's first mask takes its group", 1, 4, 'AE E'],
  ['with the selection inside the group', 1, 2, 'AE E'],
  ['a combined mask goes alone', 2, 4, 'ABDE E'],
  ['a mask above the selected one', 0, 3, 'BCDE D'],
  ['a mask below the selected one', 4, 1, 'ABCD B'],
  ['the selected last mask', 4, 4, 'ABCD D'],
  ['with nothing selected', 0, -1, 'BCDE -'],
])
  check('delete: ' + name, del(i, sel) === want, del(i, sel));
{
  const m = [{ op: 'add' }, { op: 'add' }];
  check('delete: a first mask marked as combined is still the first of its group', removeMask(m, 0, 0) === -1 && m.length === 0);
}

// Paste and Sync. A mask is written as its type's letter, after its op (+ - &) and before @ when it shapes a layer
{
  const TYPES = { b: 'brush', s: 'sky', j: 'subject', l: 'linear', r: 'radial', u: 'lum', c: 'color' },
    OPS = { '+': 'add', '-': 'sub', '&': 'int' };
  const parse = (str, from) =>
    (str.match(/[-+&]?[a-z]@?/g) || []).map(x => {
      const op = OPS[x[0]],
        type = TYPES[op ? x[1] : x[0]];
      return newMask(type, { name: from, ...(op ? { op } : {}), ...(x.endsWith('@') ? { layer: 7 } : {}) });
    });
  const letter = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [v, k])),
    sign = Object.fromEntries(Object.entries(OPS).map(([k, v]) => [v, k]));
  // the merged list, a bar between the masks the photo kept and the copied ones
  const show = ms => {
    const s = n =>
      ms
        .filter(m => m.name === n)
        .map(m => (m.op ? sign[m.op] : '') + letter[m.type] + (m.layer != null ? '@' : ''))
        .join('');
    return s('own') + '|' + s('src');
  };
  for (const [name, own, src, want] of [
    ['a plain gradient is copied', '', 'l', '|l'],
    ['a group is copied whole and in order', '', 'l-r&u', '|l-r&u'],
    ['a group with a painted head is left out whole', '', 'b-lr', '|r'],
    ['a group with a sky mask further on is left out whole', '', 'l-s+rc', '|c'],
    ["a layer's mask is left out with its group", '', 'l@-ru', '|u'],
    ["the photo's gradients are replaced", 'l+ru', 'c', '|c'],
    ['a group with a painted head is kept whole', 'b-l&ur', 'c', 'b-l&u|c'],
    ['a group with a subject mask further on is kept whole', 'l+jr', 'c', 'l+j|c'],
    ["a layer's mask is kept with its group", 'l@-rl', 'c', 'l@-r|c'],
    ['nothing to copy still clears the gradients', 'bl', '', 'b|'],
    ['a first mask marked as combined does not join the group above', 'b', '-l+r', 'b|l+r'],
    ["the photo's first mask marked as combined heads its group", '-l+bu', 'c', '-l+b|c'],
    ['a group that does not fit is left out whole, one that does is copied', 'bbbbbbbb', 'l-r+uc', 'bbbbbbbb|c'],
    ['a group that just fits is copied', 'bbbbbbb', 'l-r+uc', 'bbbbbbb|l-r+u'],
    ["the limit never cuts the photo's own group", 'b+l+l+l+l+l+l+l+l+l+l', 'c', 'b+l+l+l+l+l+l+l+l+l+l|'],
  ]) {
    const got = show(mergeMasks(parse(own, 'own'), parse(src, 'src')));
    check('merge: ' + name, got === want, got);
  }
  const own = parse('bl', 'own'),
    src = parse('l-r', 'src'),
    before = JSON.stringify(src),
    out = mergeMasks(own, src);
  check('merge: a kept mask is the same object, so the selection can follow it', out[0] === own[0]);
  check('merge: copies have ids of their own', new Set([...own, ...src, ...out.slice(1)].map(m => m.id)).size === 6 && out.length === 3);
  out[1].adj.exposure = out[1].p0[0] = 3;
  check('merge: the source is not changed, nor shared with the copy', JSON.stringify(src) === before);
}

// a clockwise turn: what was at the left of the bottom edge is now at the left of the top edge
for (const flipH of [false, true])
  for (const flipV of [false, true])
    for (const rot of [0, 1, 2, 3])
      for (const d of [1, -1]) {
        const g = Object.assign(newP().geo, { flipH, flipV, rot }),
          before = geoMatrix(img, g);
        turnGeo(g, d);
        const after = geoMatrix(img, g),
          ok = [
            [0.2, 0.1],
            [0.7, 0.4],
          ].every(([u, v]) => {
            const a = m3ap(after, u, v),
              b = d > 0 ? m3ap(before, v, 1 - u) : m3ap(before, 1 - v, u);
            return near(a[0], b[0]) && near(a[1], b[1]);
          });
        check(`turn ${d > 0 ? 'right' : 'left'} from ${rot}${flipH ? ', flipped across' : ''}${flipV ? ', flipped down' : ''}`, ok);
      }
{
  const g = Object.assign(newP().geo, { aspect: '4:5' });
  turnGeo(g, 1);
  const a = g.aspect;
  g.aspect = 'orig';
  turnGeo(g, 1);
  check('a fixed aspect turns with the picture, Original stays', a === '5:4' && g.aspect === 'orig', [a, g.aspect]);
}
// straightening: a positive angle turns the picture anticlockwise (set_geometry tells agents so), and rot 1 clockwise
{
  const seen = (geo, u, v) => {
    // where in the frame the photo's own point (u, v) is seen, by search
    const M = geoMatrix(img, Object.assign(newP().geo, geo));
    let best = [0, 0, 9];
    for (let y = 0; y <= 100; y++)
      for (let x = 0; x <= 100; x++) {
        const s = m3ap(M, x / 100, y / 100),
          d = Math.hypot(s[0] - u, s[1] - v);
        if (d < best[2]) best = [x / 100, y / 100, d];
      }
    return best;
  };
  check('a positive angle lifts the right side: anticlockwise', seen({ angle: 10 }, 0.7, 0.5)[1] < 0.48, seen({ angle: 10 }, 0.7, 0.5));
  check('a turn right takes the right side down: clockwise', seen({ rot: 1 }, 0.7, 0.5)[1] > 0.6, seen({ rot: 1 }, 0.7, 0.5));
}
// a flip mirrors what is seen, crop, angle and perspective included, and the same flip again takes it back
for (const axis of ['h', 'v'])
  for (const rot of [0, 1]) {
    const g = Object.assign(newP().geo, { rot, angle: 7, perspV: 20, perspH: -30, crop: [0.1, 0.2, 0.5, 0.4] }),
      start = JSON.stringify(g),
      before = geoMatrix(img, g);
    flipGeo(g, axis);
    const after = geoMatrix(img, g),
      ok = [
        [0.2, 0.1],
        [0.7, 0.4],
      ].every(([u, v]) => {
        const a = m3ap(after, u, v),
          b = axis === 'h' ? m3ap(before, 1 - u, v) : m3ap(before, u, 1 - v);
        return near(a[0], b[0]) && near(a[1], b[1]);
      });
    flipGeo(g, axis);
    g.crop = g.crop.map(v => +v.toFixed(9));
    check(`flip ${axis === 'h' ? 'across' : 'down'}, turned ${rot}`, ok && JSON.stringify(g) === start, JSON.stringify(g));
  }
if (bad) {
  console.log(bad + ' failed');
  process.exit(1);
}
