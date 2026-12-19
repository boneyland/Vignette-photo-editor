// Look transfer: the grade of a reference photo, measured statistically and written into a recipe (moved from vignette.js, step 4.9).
import { clamp } from './util.js';
import { HSL_HUES } from './model.js';

// turn the difference between two photos' statistics into a recipe (develop keys only)
export function lookTransfer(ref, tgt) {
  const d = {},
    k = 0.85,
    rp = ref.pct,
    tp = tgt.pct;
  // tone: map the photo's luminance percentiles onto the reference's
  const pts = [[0, clamp((rp[0] - tp[0]) * k, 0, 0.22)]];
  for (const j of [2, 3, 4]) {
    const x = clamp(tp[j], 0.06, 0.94),
      y = clamp(x + (rp[j] - tp[j]) * k, 0.03, 0.97);
    if (x - pts[pts.length - 1][0] > 0.08) pts.push([+x.toFixed(3), +y.toFixed(3)]);
  }
  pts.push([1, clamp(1 - (tp[6] - rp[6]) * k, 0.78, 1)]);
  for (let i = 1; i < pts.length; i++) pts[i][1] = Math.max(pts[i][1], pts[i - 1][1] + 0.02);
  d.curve = {
    rgb: pts.map(p => [+p[0].toFixed(3), +clamp(p[1], 0, 1).toFixed(3)]),
    r: [
      [0, 0],
      [1, 1],
    ],
    g: [
      [0, 0],
      [1, 1],
    ],
    b: [
      [0, 0],
      [1, 1],
    ],
  };
  // colour: per-zone shift in OKLab a/b becomes the three grading wheels
  const z = ['sh', 'mid', 'hi'],
    grade = { sh: [0, 0, 0], mid: [0, 0, 0], hi: [0, 0, 0], blend: 55, balance: 0 };
  z.forEach((zz, i) => {
    const da = ref.zones[i][0] - tgt.zones[i][0],
      db = ref.zones[i][1] - tgt.zones[i][1],
      m = Math.hypot(da, db);
    if (m < 0.002) return;
    grade[zz] = [Math.round(((Math.atan2(db, da) * 180) / Math.PI + 360) % 360), Math.round(clamp((m / 0.085) * 100 * 1.25, 0, 60)), 0];
  });
  d.grade = grade;
  // saturation, and full mono when the reference has no colour at all
  const ratio = ref.chroma / Math.max(0.004, tgt.chroma);
  d.saturation = ref.chroma < 0.012 ? -100 : Math.round(clamp((ratio - 1) * 70, -80, 45));
  d.vibrance = 0;
  // colour mixer: where both photos have a band, bend its hue and saturation towards the reference
  d.hsl = HSL_HUES.map((_, i) => {
    const a = ref.bands[i],
      b = tgt.bands[i];
    if (!a || !b || d.saturation === -100) return [0, 0, 0];
    const dh = ((a.hue - b.hue + 540) % 360) - 180;
    return [Math.round(clamp((dh / 36) * 100 * 0.6, -45, 45)), Math.round(clamp((a.c / b.c / Math.max(0.3, ratio) - 1) * 50, -50, 40)), 0];
  });
  d.grain = Math.round(clamp(((ref.noise - tgt.noise - 0.004) / 0.018) * 55, 0, 60));
  d.grainSize = 30;
  d.grainRough = 50;
  d.vignette = Math.round(clamp((ref.vig - tgt.vig) * 140, -45, 10));
  d.look = 'none';
  d.lookAmt = 100;
  return d;
}
