// The automatic sky mask on the sample photos' 320 px proxies (tests/fixtures/sky/*.rgb.gz: width, height as two
// big-endian uint16, then RGB), without a browser: skyMask() reads only img.proxy.
// usage: node tests/sky-mask.mjs   (each check prints the value it measured)
import fs from 'node:fs';
import zlib from 'node:zlib';
import { skyMask } from '../js/core/analysis.js';
import { MASK_RES } from '../js/core/constants.js';

const FIX = new URL('./fixtures/sky/', import.meta.url).pathname;
let fails = 0;
const check = (name, ok, info) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : ''));
  if (!ok) fails++;
};
function load(name) {
  const f = FIX + name + '.rgb.gz';
  if (!fs.existsSync(f)) throw new Error('missing fixture ' + f + ' (see docs/testing.md, test:sky)');
  const b = zlib.gunzipSync(fs.readFileSync(f));
  if (b.length < 4) throw new Error('fixture ' + f + ' is truncated');
  const w = b.readUInt16BE(0),
    h = b.readUInt16BE(2),
    px = new Uint8Array(w * h * 4);
  if (b.length !== 4 + w * h * 3) throw new Error(`fixture ${f} holds ${b.length - 4} bytes of RGB, not ${w}x${h}x3`);
  for (let i = 0; i < w * h; i++) {
    px[i * 4] = b[4 + i * 3];
    px[i * 4 + 1] = b[5 + i * 3];
    px[i * 4 + 2] = b[6 + i * 3];
    px[i * 4 + 3] = 255;
  }
  return { proxy: { px, w, h }, w, h, name };
}
// the mask's value (0..255) at u, v in 0..1 of the photo
const at = (r, u, v) => r.raster[Math.min(MASK_RES - 1, Math.floor(v * MASK_RES)) * MASK_RES + Math.min(MASK_RES - 1, Math.floor(u * MASK_RES))];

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
    ],
    [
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
