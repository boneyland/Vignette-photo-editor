// Mask groups and quarter turns in js/core/model.js, without a browser: what the shader is told about a hidden mask,
// what a delete takes along and where the selection goes, and which way a turn goes on a flipped photo.
// usage: npm run test:mask-geo   (node only)
import { buildUniforms, geoMatrix, m3ap, maskGroupEnd, newMask, newP, removeMask, turnGeo } from '../js/core/model.js';
import { hooks } from '../js/core/hooks.js';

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
if (bad) {
  console.log(bad + ' failed');
  process.exit(1);
}
