// The automatic subject mask on the sample photos' 320 px proxies (tests/fixtures/proxy.mjs), without a browser:
// subjectMask() reads only img.proxy.
// usage: node tests/subject-mask.mjs   (each check prints the value it measured)
import { subjectMask } from '../js/core/model.js';
import { at, load } from './fixtures/proxy.mjs';

let fails = 0;
const check = (name, ok, info) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : ''));
  if (!ok) fails++;
};

// [photo, coverage range, points on the subject, points that are not]
const CASES = [
  // Known miss, not checked: the black sofa on the right (0.8, 0.65) is taken with the person, by its colour.
  [
    'portrait',
    [0.4, 0.46],
    [
      [0.53, 0.18, 'the hair above the forehead'],
      [0.42, 0.33, 'the hair on the left'],
      [0.52, 0.3, 'the face'],
      [0.25, 0.5, 'the left shoulder'],
      [0.72, 0.55, 'the right sleeve'],
      [0.5, 0.9, 'the notebook and trousers'],
    ],
    [
      [0.5, 0.08, 'the wall above the head'],
      [0.15, 0.3, 'the wall on the left'],
      [0.85, 0.45, 'the wall on the right'],
      [0.95, 0.24, 'the clock'],
    ],
  ],
  [
    'camera',
    [0.4, 0.46],
    [
      [0.53, 0.22, 'the top of the hair'],
      [0.58, 0.36, 'the face beside the camera'],
      [0.51, 0.5, 'the camera'],
      [0.2, 0.65, 'the left sleeve'],
      [0.79, 0.62, 'the right shoulder'],
      [0.88, 0.8, 'the right side of the jacket'],
    ],
    [
      [0.2, 0.2, 'the wall on the left'],
      [0.8, 0.3, 'the wall on the right'],
      [0.62, 0.05, 'the door knob'],
    ],
  ],
];
for (const [name, [lo, hi], yes, no] of CASES) {
  const r = subjectMask(load(name));
  check(`${name}: the subject covers ${lo * 100}-${hi * 100}%`, r.cover >= lo && r.cover <= hi, (r.cover * 100).toFixed(1) + '%');
  for (const [u, v, what] of yes) check(`${name}: ${what} is in it`, at(r, u, v) > 200, String(at(r, u, v)));
  for (const [u, v, what] of no) check(`${name}: ${what} is not`, at(r, u, v) < 60, String(at(r, u, v)));
}

// no subject: an empty mask and cover 0, which every caller reads as "none found".
// Known miss, not checked: Waterfall has no subject either, but its mask rises in the middle as a person's does.
for (const name of ['beach', 'skyline']) {
  const img = load(name),
    r = subjectMask(img);
  check(`${name}: no subject`, r.cover === 0 && r.raster.every(v => v === 0) && Number.isFinite(r.ym), (r.cover * 100).toFixed(1) + '%');
  // a mask made before the check existed can still have its feather moved
  const again = subjectMask(img, { feather: 40, redraw: true });
  check(`${name}: a mask that is there already is redrawn`, again.cover > 0.1, (again.cover * 100).toFixed(1) + '%');
}

// people who run off both sides of the frame, in front of scenes: also not "no subject". Each case is kept by one sign
// alone (isGround() in js/core/model.js), so it fails if that sign is dropped; grey: a black and white photo, without skin
const SIZE = 240;
/** @param {string} who @param {string} scene @param {number[][]} spots each [centre x, top y, height], in frame heights
 * @param {boolean} grey */
function people(who, scene, spots, grey) {
  const F = load(who).proxy,
    m = subjectMask(load(who)),
    B = load(scene).proxy,
    w = Math.round(SIZE * 1.5),
    px = new Uint8Array(w * SIZE * 4),
    s = Math.min(B.w / w, B.h / SIZE);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4,
        j = (Math.floor((B.h - SIZE * s) / 2 + y * s) * B.w + Math.floor((B.w - w * s) / 2 + x * s)) * 4;
      for (let c = 0; c < 4; c++) px[i + c] = B.px[j + c];
      for (const [cx, ty, ht] of spots) {
        const v = (y / SIZE - ty) / ht,
          u = 0.5 + ((x / SIZE - cx) / ht) * (F.h / F.w);
        if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
        const a = at(m, u, v) / 255,
          k = (Math.floor(v * F.h) * F.w + Math.floor(u * F.w)) * 4;
        for (let c = 0; c < 3; c++) px[i + c] = px[i + c] * (1 - a) + F.px[k + c] * a;
      }
      if (grey) px[i] = px[i + 1] = px[i + 2] = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    }
  return { proxy: { px, w, h: SIZE }, w, h: SIZE };
}
const ROW = [
  [0.15, 0.1, 1.1],
  [0.75, 0.15, 1.1],
  [1.35, 0.05, 1.1],
];
for (const [what, img] of /** @type {[string, any][]} */ ([
  ['a row of people on the beach (their skin)', people('camera', 'beach', ROW, false)],
  ['a row of people in a street, in black and white (their tones)', people('portrait', 'skyline', ROW, true)],
  ['a close-up in black and white (the head above the shoulders)', people('portrait', 'waterfall', [[0.75, -0.3, 1.6]], true)],
  ['a close-up in a street, in black and white (it meets one side)', people('portrait', 'skyline', [[0.75, -0.2, 1.7]], true)],
])) {
  const r = subjectMask(img);
  check(what + ' is a subject', r.cover > 0.1, (r.cover * 100).toFixed(1) + '%');
}
console.log(fails ? fails + ' failed' : 'All subject-mask checks passed');
process.exit(fails ? 1 : 0);
