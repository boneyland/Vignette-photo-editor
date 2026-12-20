// The film frame's number (js/core/util.js frameNo): the screen and the export use the one rule, so a photo prints the
// same number in both, and a photo that is not open gets 12.
// usage: npm run test:frame-no   (node only, no browser)
import { frameNo } from '../js/core/util.js';

let bad = 0;
const check = (name, ok) => {
  if (!ok) bad++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name);
};
const a = {},
  b = {},
  c = {};
const imgs = [a, b, c];
check('first photo is 11', frameNo(imgs, a) === 11);
check('third photo is 13', frameNo(imgs, c) === 13);
check('a photo that is not open is 12', frameNo(imgs, {}) === 12);
check('no photos open is 12', frameNo([], a) === 12);
if (bad) process.exit(1);
