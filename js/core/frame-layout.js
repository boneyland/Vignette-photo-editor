// Where a frame puts the photo and how large the paper around it is, without the DOM, so a node test can reach it
// (tests/frame-size.mjs). The drawing is in js/ui/frames.js; the view (js/app/render.js) and the export's size
// (js/app/export.js) go by the same numbers.

// frame geometry in photo pixels: outer W x H, photo at x,y (size ow x oh), corner radius r
export function frameLayout(ow, oh, F) {
  if (!F || (F.style === 'none' && F.aspect === 'fit')) return null;
  const sh = Math.min(ow, oh),
    b = (F.size / 100) * sh;
  let l = b,
    r = b,
    t = b,
    bt = b,
    rad = 0,
    orad = 0;
  if (F.style === 'none') l = r = t = bt = 0;
  if (F.style === 'film') {
    const v = Math.max(sh * 0.11, b);
    t = bt = v;
    l = r = Math.max(sh * 0.035, b * 0.4);
  }
  if (F.style === 'instant') {
    const s = Math.max(sh * 0.05, b);
    l = r = t = s;
    bt = s * 3.6;
  }
  if (F.style === 'rounded') {
    rad = sh * 0.035;
    orad = b > 0 ? sh * 0.045 : rad;
  }
  if (F.style === 'ticket') {
    const s = Math.max(sh * 0.04, b);
    l = t = bt = s;
    r = Math.max(sh * 0.36, s * 4);
    orad = sh * 0.03;
  } // a stub on the right
  if (F.style === 'scrap') {
    const s = Math.max(sh * 0.035, b);
    l = r = t = s;
    bt = s * 1.6;
  }
  if (F.style === 'gallery') {
    const s = Math.max(sh * 0.13, b * 2.2);
    l = r = t = s;
    bt = s * 1.35;
  } // a wide mat, a caption under
  let W = ow + l + r,
    H = oh + t + bt,
    x = l,
    y = t;
  if (F.aspect !== 'fit') {
    const [a, c] = F.aspect.split(':').map(Number),
      A = a / c;
    if (W / H < A) {
      const nW = H * A;
      x += (nW - W) / 2;
      W = nW;
    } else {
      const nH = W / A;
      y += (nH - H) / 2;
      H = nH;
    }
  }
  return { W, H, x, y, w: ow, h: oh, r: rad, or: orad };
}
// The largest canvas an export is composed on: the area Chrome allows (Firefox allows more), and the side both do. A photo
// alone is at most 16384 px on its long edge, which always fits; the paper around it may not.
export const CANVAS_AREA = 16384 * 16384,
  CANVAS_SIDE = 32767;
// the size to render a w x h photo at so that it fits on such a canvas with its frame: its own unless the paper is too large
export function fitFramed(w, h, F) {
  const over = (a, b) => {
    const L = frameLayout(a, b, F),
      W = L ? Math.round(L.W) : a, // the rounding of composeFrame()
      H = L ? Math.round(L.H) : b;
    return Math.max(Math.sqrt((W * H) / CANVAS_AREA), Math.max(W, H) / CANVAS_SIDE);
  };
  const k = over(w, h),
    full = Math.max(w, h);
  if (k <= 1) return [w, h];
  // the paper grows in step with the photo, so this is within a pixel or two of the largest size that fits
  for (let long = Math.floor(full / k); ; long--) {
    const a = Math.max(8, Math.round((w * long) / full)),
      b = Math.max(8, Math.round((h * long) / full));
    if (long <= 8 || over(a, b) <= 1) return [a, b];
  }
}
