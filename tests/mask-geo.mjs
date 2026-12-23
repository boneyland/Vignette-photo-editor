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
} from '../js/core/model.js';
import { hooks } from '../js/core/hooks.js';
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
