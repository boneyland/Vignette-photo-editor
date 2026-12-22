// The size a framed photo is exported at (js/core/frame-layout.js): the paper around it must fit on a canvas too, and a frame
// that fits changes nothing.
// usage: npm run test:frame-size   (node only, no browser)
import { frameLayout, fitFramed, CANVAS_AREA, CANVAS_SIDE } from '../js/core/frame-layout.js';

const errors = [];
let n = 0;
const check = (ok, m) => {
  n++;
  if (!ok) errors.push(m);
};
const STYLES = ['none', 'white', 'black', 'color', 'film', 'instant', 'rounded', 'ticket', 'scrap', 'gallery'],
  ASPECTS = ['fit', '1:1', '4:5', '9:16', '16:9'],
  SIZES = [0, 6, 25],
  PHOTOS = [
    [16384, 10923],
    [10923, 16384],
    [16384, 16384],
    [16384, 1200],
    [16384, 8],
    [30720, 1920], // a panorama rendered to fill a Story
    [6000, 4000],
    [8, 8],
  ];
// the canvas composeFrame() makes for a w x h photo
const paper = (w, h, F) => {
  const L = frameLayout(w, h, F);
  return L ? [Math.round(L.W), Math.round(L.H)] : [w, h];
};
const fits = ([W, H]) => W * H <= CANVAS_AREA && Math.max(W, H) <= CANVAS_SIDE;
let capped = 0;
for (const style of STYLES)
  for (const aspect of ASPECTS)
    for (const size of SIZES)
      for (const [w, h] of PHOTOS) {
        const F = { style, aspect, size },
          [a, b] = fitFramed(w, h, F),
          name = [style, aspect, size, w + 'x' + h].join(' ') + ' -> ' + a + 'x' + b;
        check(fits(paper(a, b, F)), name + ': the paper is too large, ' + paper(a, b, F).join('x'));
        if (fits(paper(w, h, F))) check(a === w && b === h, name + ': changed, though it fitted');
        else {
          capped++;
          const [W, H] = paper(a, b, F);
          check(a <= w && b <= h && a >= 8 && b >= 8, name + ': not smaller');
          // (no side goes under 8 px, which a strip that thin cannot keep its shape through)
          if (Math.min(a, b) > 8) check(Math.abs(a / w - Math.max(a, b) / Math.max(w, h)) < 1e-3 && Math.abs(b - (h * a) / w) <= 1, name + ': another shape');
          check(W * H > CANVAS_AREA * 0.995 || Math.max(W, H) > CANVAS_SIDE * 0.995, name + ': smaller than it need be, ' + W + 'x' + H);
        }
      }
check(capped > 50, 'only ' + capped + ' cases were over the limit');

// the audit's case: Gallery at 6% on a 16384 px export was about 276 megapixels
const gallery = { style: 'gallery', size: 6, aspect: 'fit' },
  was = paper(16384, 10923, gallery);
check(was[0] * was[1] > CANVAS_AREA, 'Gallery at 6% on 16384 px: expected to be over the limit, ' + was.join('x'));

if (errors.length) {
  console.error(errors.slice(0, 20).join('\n'));
  console.error(errors.length + ' of ' + n + ' checks failed');
  process.exit(1);
}
console.log('frame-size: ok, ' + n + ' checks, ' + capped + ' sizes capped');
