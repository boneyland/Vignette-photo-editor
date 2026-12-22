// The automatic sky mask on the sample photos' 320 px proxies (tests/fixtures/proxy.mjs), without a browser:
// skyMask() reads only img.proxy.
// usage: node tests/sky-mask.mjs   (each check prints the value it measured)
import { skyMask } from '../js/core/analysis.js';
import { at, load } from './fixtures/proxy.mjs';

let fails = 0;
const check = (name, ok, info) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : ''));
  if (!ok) fails++;
};

// [photo, coverage range, points that are sky, points that are not]
const CASES = [
  // sky boxed in by palm fronds, a sea horizon, calm water under it as smooth as the sky
  [
    'beach',
    [0.35, 0.7],
    [
      [0.85, 0.45, 'sky right of the palm'],
      [0.3, 0.5, 'sky between the trunks, under the fronds'],
      [0.9, 0.05, 'sky at the top'],
      [0.75, 0.655, 'sky just over the horizon'],
      [0.52, 0.65, 'the pocket under the umbrella'],
    ],
    [
      [0.2, 0.681, 'sea just under the horizon, on the left'],
      [0.55, 0.681, 'sea just under the horizon, under the umbrella'],
      [0.75, 0.681, 'sea just under the horizon, on the right'],
      [0.24, 0.28, 'the tip of the hanging frond'],
      [0.88, 0.155, 'the frond on the right'],
      [0.85, 0.235, 'the low frond on the right'],
      [0.9, 0.74, 'sea under the horizon'],
      [0.2, 0.74, 'sea on the left'],
      [0.5, 0.95, 'sand'],
    ],
  ],
  // a white wall around a person: no sky at all
  ['camera', [0, 0], [], []],
  ['portrait', [0, 0], [], []],
  // a city street: sky between the buildings, down to the skyline
  [
    'skyline',
    [0.25, 0.42],
    [
      [0.5, 0.1, 'sky at the top'],
      [0.3, 0.3, 'sky left of the tower'],
    ],
    [
      [0.5, 0.8, 'the street'],
      [0.85, 0.4, 'the glass tower'],
    ],
  ],
  // clouds over a ridge: the far mountain is hazy and blue but not sky
  [
    'waterfall',
    [0.15, 0.25],
    [
      [0.5, 0.08, 'cloud'],
      [0.2, 0.15, 'cloud near the ridge'],
    ],
    [
      [0.47, 0.215, 'the far mountain'],
      [0.5, 0.6, 'the forest'],
    ],
  ],
];
for (const [name, [lo, hi], yes, no] of CASES) {
  const r = skyMask(load(name));
  check(`${name}: sky covers ${lo * 100}-${hi * 100}%`, r.cover >= lo && r.cover <= hi, (r.cover * 100).toFixed(1) + '%');
  for (const [u, v, what] of yes) check(`${name}: ${what} is sky`, at(r, u, v) > 200, String(at(r, u, v)));
  for (const [u, v, what] of no) check(`${name}: ${what} is not sky`, at(r, u, v) < 60, String(at(r, u, v)));
}
console.log(fails ? fails + ' failed' : 'All sky-mask checks passed');
process.exit(fails ? 1 : 0);
