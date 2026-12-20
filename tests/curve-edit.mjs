// The tone curve's point editing (js/core/curve-edit.js): an insert keeps the points in order (a click left of a moved
// black point is the case that did not), a drag cannot pass a neighbour, and an empty or invalid typed value is ignored.
// usage: npm run test:curve-edit   (node only, no browser)
import { insertPoint, movePoint, parseLevel, CURVE_GAP, CURVE_MAX } from '../js/core/curve-edit.js';

let bad = 0;
const check = (name, ok, extra = '') => {
  if (!ok) bad++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' ' + extra));
};
const sorted = p => p.every((q, i) => !i || q[0] > p[i - 1][0]);
const xs = p => JSON.stringify(p.map(q => +q[0].toFixed(3)));

// M3: black point dragged to 0.3, click at 0.1
let p = [
  [0.3, 0],
  [1, 1],
];
let k = insertPoint(p, 0.1, 0.2);
check('click left of the black point: new first point', k === 0 && p[0][0] === 0.1 && sorted(p), xs(p));
p = [
  [0, 0],
  [0.7, 1],
];
k = insertPoint(p, 0.9, 0.5);
check('click right of the white point: new last point', k === 2 && sorted(p), xs(p));
p = [
  [0, 0],
  [1, 1],
];
k = insertPoint(p, 0.5, 0.4);
check('click between: index 1', k === 1 && sorted(p), xs(p));

// many random inserts and drags keep the order and the gaps
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
p = [
  [0, 0],
  [1, 1],
];
let ok = true;
for (let n = 0; n < 2000 && ok; n++) {
  if (rnd() < 0.3) {
    movePoint(p, 0, rnd() * 0.5, rnd());
  } else if (rnd() < 0.5) insertPoint(p, rnd(), rnd());
  else {
    const i = Math.floor(rnd() * p.length);
    movePoint(p, i, rnd() * 1.4 - 0.2, rnd() * 1.4 - 0.2);
  }
  ok = ok && sorted(p) && p.length <= CURVE_MAX && p.every(q => q[1] >= 0 && q[1] <= 1 && q[0] >= 0 && q[0] <= 1);
  if (!ok) check('random edits keep order', false, xs(p));
}
check('random inserts and drags keep the points in order and in range', ok);

// a drag cannot pass a neighbour
p = [
  [0, 0],
  [0.3, 0.3],
  [0.6, 0.6],
  [1, 1],
];
movePoint(p, 1, 0.9, 0.5);
check('drag right stops short of the next point', Math.abs(p[1][0] - (0.6 - CURVE_GAP)) < 1e-9, xs(p));
movePoint(p, 1, -1, 0.5);
check('drag left stops short of the previous point', Math.abs(p[1][0] - CURVE_GAP) < 1e-9, xs(p));
movePoint(p, 0, 0.9, 5);
check('the black point stays in the left half, left of its neighbour, y clamped', p[0][0] <= 0.5 && p[0][0] < p[1][0] && p[0][1] === 1, xs(p));
movePoint(p, 3, 0, -3);
check('the white point stays in the right half, right of its neighbour', p[3][0] >= 0.5 && p[3][0] > p[2][0] && p[3][1] === 0, xs(p));

// the cap
p = Array.from({ length: CURVE_MAX }, (_, i) => [i / CURVE_MAX, 0]);
check('a full curve takes no more points', insertPoint(p, 0.55, 0) === -1 && p.length === CURVE_MAX);

// L18: typed values
check('empty input is ignored', parseLevel('') === null && parseLevel('  ') === null);
check(
  'non-numeric input is ignored',
  parseLevel('abc') === null && parseLevel('NaN') === null && parseLevel('Infinity') === null && parseLevel(undefined) === null,
);
check('a number is read and clamped to 0..255', parseLevel('51') === 0.2 && parseLevel('0') === 0 && parseLevel('999') === 1 && parseLevel('-4') === 0);

if (bad) {
  console.error(bad + ' check(s) failed');
  process.exit(1);
}
console.log('curve-edit: all checks passed');
