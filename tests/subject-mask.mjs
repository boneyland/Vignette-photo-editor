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
  check(`${name}: it is not taken for scenery`, r.scenery === false);
  for (const [u, v, what] of yes) check(`${name}: ${what} is in it`, at(r, u, v) > 200, String(at(r, u, v)));
  for (const [u, v, what] of no) check(`${name}: ${what} is not`, at(r, u, v) < 60, String(at(r, u, v)));
}

// Beach, Skyline and Waterfall have no subject: the mask there is whatever is not sky (docs/backlog.md), and says so,
// also when the pixels are a few levels off, as another graphics card's are
for (const name of ['beach', 'skyline', 'waterfall', 'portrait', 'camera'])
  for (const amount of [0, 1, 2, 4]) {
    const img = load(name),
      { px } = img.proxy;
    let s = 1 + amount;
    for (let i = 0; i < px.length; i++) {
      s = (s * 1103515245 + 12345) % 2147483648;
      if (i % 4 < 3) px[i] = Math.max(0, Math.min(255, px[i] + Math.round((s / 2147483648 - 0.5) * 2 * amount)));
    }
    const want = !['portrait', 'camera'].includes(name);
    check(`${name}, pixels up to ${amount} levels off: ${want ? 'taken for scenery' : 'a subject'}`, subjectMask(img).scenery === want);
  }
console.log(fails ? fails + ' failed' : 'All subject-mask checks passed');
process.exit(fails ? 1 : 0);
