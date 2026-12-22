// Writes tests/fixtures/mini.dng: a minimal valid DNG made here, so it carries no one else's licence.
// 128 x 96, 12-bit samples stored in 16 bits, uncompressed, an RGGB colour filter array over a synthetic scene
// (a horizontal ramp, a vertical colour split, one bright patch). About 25 KB.
// usage: node tests/fixtures/make-dng.mjs [out.dng]
import fs from 'node:fs';

const W = 128,
  H = 96,
  WHITE = 4095,
  BLACK = 64;
// the scene in linear light, 0..1 per channel
function scene(x, y) {
  const u = x / (W - 1),
    v = y / (H - 1);
  let r = 0.1 + 0.8 * u,
    g = 0.1 + 0.8 * u,
    b = 0.1 + 0.8 * u;
  if (v > 0.5) {
    r *= 1.0;
    g *= 0.6;
    b *= 0.3;
  }
  if (x > 80 && x < 100 && y > 20 && y < 40) r = g = b = 0.95;
  return [r, g, b];
}
// RGGB: the row's even samples are red (even rows) or green, its odd samples green or blue
const strip = new Uint8Array(W * H * 2),
  sv = new DataView(strip.buffer);
for (let y = 0; y < H; y++)
  for (let x = 0; x < W; x++) {
    const c = scene(x, y),
      ch = y % 2 === 0 ? (x % 2 === 0 ? 0 : 1) : x % 2 === 0 ? 1 : 2;
    sv.setUint16((y * W + x) * 2, Math.round(BLACK + c[ch] * (WHITE - BLACK)), true);
  }

const BYTE = 1,
  ASCII = 2,
  SHORT = 3,
  LONG = 4,
  RATIONAL = 5,
  SRATIONAL = 10;
const SIZE = { [BYTE]: 1, [ASCII]: 1, [SHORT]: 2, [LONG]: 4, [RATIONAL]: 8, [SRATIONAL]: 8 };
const rat = (a, d = 10000) => [Math.round(a * d), d];
// [tag, type, values]; sorted by tag, as TIFF requires
const tags = [
  [254, LONG, [0]],
  [256, LONG, [W]],
  [257, LONG, [H]],
  [258, SHORT, [16]],
  [259, SHORT, [1]],
  [262, SHORT, [32803]], // CFA
  [271, ASCII, 'Vignette test\0'],
  [272, ASCII, 'Mini DNG\0'],
  [273, LONG, ['STRIP']],
  [274, SHORT, [1]],
  [277, SHORT, [1]],
  [278, LONG, [H]],
  [279, LONG, [strip.length]],
  [284, SHORT, [1]],
  [33421, SHORT, [2, 2]], // CFARepeatPatternDim
  [33422, BYTE, [0, 1, 1, 2]], // CFAPattern: RGGB
  [50706, BYTE, [1, 4, 0, 0]], // DNGVersion
  [50707, BYTE, [1, 1, 0, 0]], // DNGBackwardVersion
  [50708, ASCII, 'Vignette Mini DNG\0'],
  [50711, SHORT, [1]], // CFALayout
  [50714, SHORT, [BLACK]], // BlackLevel
  [50717, SHORT, [WHITE]], // WhiteLevel
  [50721, SRATIONAL, [[0.9, 0.1, -0.1, -0.3, 1.2, 0.1, -0.1, 0.2, 0.6].flatMap(v => rat(v))].flat()], // ColorMatrix1 (XYZ to camera)
  [50728, RATIONAL, [[0.5, 1, 0.7].flatMap(v => rat(v))].flat()], // AsShotNeutral
  [50778, SHORT, [21]], // CalibrationIlluminant1: D65
];
const count = (ty, v) => (ty === RATIONAL || ty === SRATIONAL ? v.length / 2 : v.length);
const ifdLen = 2 + tags.length * 12 + 4;
let extra = 8 + ifdLen; // where out-of-line values start
const place = new Map();
for (const [t, ty, v] of tags) {
  const bytes = count(ty, v) * SIZE[ty];
  if (bytes > 4 && v[0] !== 'STRIP') {
    place.set(t, extra);
    extra += bytes + (bytes & 1);
  }
}
const stripAt = extra;
const out = new Uint8Array(stripAt + strip.length),
  dv = new DataView(out.buffer);
out.set([0x49, 0x49, 42, 0]);
dv.setUint32(4, 8, true);
dv.setUint16(8, tags.length, true);
const put = (p, ty, v) => {
  for (let i = 0; i < v.length; i++) {
    const q = p + i * (ty === RATIONAL || ty === SRATIONAL ? 4 : SIZE[ty]);
    if (ty === ASCII) out[q] = v.charCodeAt(i);
    else if (ty === BYTE) out[q] = v[i];
    else if (ty === SHORT) dv.setUint16(q, v[i], true);
    else if (ty === LONG) dv.setUint32(q, v[i], true);
    else if (ty === RATIONAL) dv.setUint32(q, v[i], true);
    else dv.setInt32(q, v[i], true);
  }
};
tags.forEach(([t, ty, v], i) => {
  const e = 10 + i * 12;
  if (v[0] === 'STRIP') v = [stripAt];
  const n = count(ty, v);
  dv.setUint16(e, t, true);
  dv.setUint16(e + 2, ty, true);
  dv.setUint32(e + 4, n, true);
  const bytes = n * SIZE[ty];
  put(bytes > 4 ? place.get(t) : e + 8, ty, v);
  if (bytes > 4) dv.setUint32(e + 8, place.get(t), true);
});
out.set(strip, stripAt);
const to = process.argv[2] || new URL('./mini.dng', import.meta.url).pathname;
fs.writeFileSync(to, out);
console.log('wrote ' + to + ' (' + out.length + ' bytes)');
