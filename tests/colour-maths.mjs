// The colour maths in js/core/model.js, in node: splineEval, paramCurve, effective, wbGain/wbFromColor, OKLab, computeStats
// on degenerate images, buildLut (its dk and look inputs and its cache), and a static check that js/gpu/shaders.js uses the
// same constants as model.js ("mirrors the GLSL" in the comments there).
// usage: npm run test:colour   (node only, no browser)
import fs from 'node:fs';
import { sourceDecls } from './source-decl.mjs';
import {
  splineEval,
  paramCurve,
  effective,
  newP,
  DEF,
  LOOKS,
  lookById,
  wbGain,
  wbFromColor,
  oklab,
  toLin,
  toSRGB,
  film,
  invFilm,
  computeStats,
  buildLut,
  darkKeep,
  HSL_HUES,
  rangeOf,
} from '../js/core/model.js';
import { state } from '../js/core/state.js';
import { LUT_N, FILM_W } from '../js/core/constants.js';

let bad = 0;
const check = (name, ok, extra = '') => {
  if (!ok) bad++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' ' + extra));
};
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
const grid = (n = 101) => Array.from({ length: n }, (_, i) => i / (n - 1));

// ---- splineEval
const pts = [
  [0, 0],
  [0.25, 0.4],
  [0.6, 0.55],
  [1, 1],
];
const f = splineEval(pts);
check(
  'splineEval passes through its points',
  pts.every(([x, y]) => near(f(x), y, 1e-9)),
  pts.map(([x]) => f(x)).join(),
);
check('splineEval clamps left and right of the points', f(-1) === 0 && f(2) === 1 && f(-1e9) === 0);
const ys = grid(401).map(f);
check(
  'splineEval of monotone points stays monotone (no overshoot)',
  ys.every((y, i) => !i || (y >= ys[i - 1] - 1e-12 && y >= 0 && y <= 1)),
);
const id = splineEval([
  [0, 0],
  [1, 1],
]);
check(
  'splineEval of the identity points is the identity',
  grid().every(x => near(id(x), x, 1e-12)),
);
check('splineEval of one point is constant', splineEval([[0.5, 0.3]])(0.9) === 0.3);
const flat = splineEval([
  [0, 0.2],
  [0.5, 0.2],
  [1, 0.8],
]);
check('splineEval flat segment stays flat', near(flat(0.25), 0.2, 1e-9));
const steep = splineEval([
  [0, 0],
  [0.5, 0],
  [0.5001, 1],
  [1, 1],
]);
check(
  'splineEval with a near-vertical step stays finite and in 0..1',
  grid(201).every(x => Number.isFinite(steep(x)) && steep(x) >= -1e-9 && steep(x) <= 1 + 1e-9),
);

// ---- paramCurve
const P0 = newP();
const pc0 = paramCurve(P0);
check(
  'paramCurve with zero parameters is the identity',
  grid().every(x => pc0(x) === x),
);
const regions = [
  ['pcSh', 0.1],
  ['pcDa', 0.35],
  ['pcLi', 0.62],
  ['pcHi', 0.9],
];
for (const [k, x] of regions) {
  const up = paramCurve({ ...P0, [k]: 60 }),
    dn = paramCurve({ ...P0, [k]: -60 });
  check(`paramCurve ${k} > 0 lifts x=${x}, < 0 lowers it`, up(x) > x + 0.01 && dn(x) < x - 0.01, `${up(x)} ${dn(x)}`);
  check(`paramCurve ${k} leaves 0 and 1 where they are`, up(0) === 0 && up(1) === 1 && dn(0) === 0 && dn(1) === 1);
}
check(
  'paramCurve Shadows does not move the highlights, Highlights does not move the shadows',
  paramCurve({ ...P0, pcSh: 80 })(0.9) === 0.9 && paramCurve({ ...P0, pcHi: 80 })(0.1) === 0.1,
);
const bigUp = paramCurve({ ...P0, pcSh: 100, pcDa: 100, pcLi: 100, pcHi: 100 });
check(
  'paramCurve stays inside 0..1 at the extremes',
  grid().every(x => bigUp(x) >= 0 && bigUp(x) <= 1),
);
check('paramCurve with the splits left undefined uses 25/50/75', paramCurve({ pcSh: 50 })(0.1) === paramCurve({ ...P0, pcSh: 50 })(0.1));

// ---- effective / moodInto
const e0 = effective(newP());
const numKeys = Object.keys(DEF).filter(k => typeof DEF[k] === 'number');
const devKeys = numKeys.filter(k => k !== 'lookMood' && k !== 'lookAmt'); // the sliders a look can move (the two look sliders are the inputs)
check(
  'effective: defaults give no change to any number',
  numKeys.every(k => e0[k] === DEF[k]),
  numKeys.filter(k => e0[k] !== DEF[k]).join(),
);
check('effective: default look is none, strength 0', e0._look.id === 'none' && e0._a === 0);
const withMood = effective({ ...newP(), lookMood: 80 });
check(
  'effective: mood without a look changes nothing',
  devKeys.every(k => withMood[k] === DEF[k]),
);
const lk = LOOKS.find(l => l.id !== 'none');
const zeroAmt = effective({ ...newP(), look: lk.id, lookAmt: 0, lookMood: 100 });
check(
  'effective: a look at strength 0 changes nothing, mood included',
  devKeys.every(k => zeroAmt[k] === DEF[k]),
);
check('effective: unknown look id falls back to the first look', effective({ ...newP(), look: 'ghost' })._look === LOOKS[0]);
let inRange = true;
for (const L of LOOKS) {
  const e = effective({ ...newP(), look: L.id, lookAmt: 100, lookMood: 100 });
  for (const k of numKeys) {
    const r = rangeOf(k);
    if (!(e[k] >= r[0] - 1e-9 && e[k] <= r[1] + 1e-9) && DEF[k] >= r[0] && DEF[k] <= r[1]) inRange = false;
  }
}
check('effective: every look at 100% with full mood keeps each slider inside its range', inRange);
const mood = LOOKS.find(l => l.fam && l.fam !== 'Classic' && l.id !== 'none');
const m1 = effective({ ...newP(), look: mood.id, lookAmt: 70, lookMood: 0 }),
  m2 = effective({ ...newP(), look: mood.id, lookAmt: 70, lookMood: 100 });
check(
  'effective: mood moves at least one slider for a family look',
  devKeys.some(k => m1[k] !== m2[k]),
);

// ---- white balance
const g0 = wbGain(0, 0);
check(
  'wbGain(0,0) is neutral (1,1,1)',
  g0.every(v => near(v, 1, 1e-12)),
);
for (const [t, ti] of [
  [0.4, 0],
  [-0.6, 0.3],
  [0, -0.5],
  [1, 1],
]) {
  const g = wbGain(t, ti);
  check(
    `wbGain(${t},${ti}) keeps luminance 1 and warm raises red over blue`,
    near(g[0] * 0.2126 + g[1] * 0.7152 + g[2] * 0.0722, 1, 1e-12) && (t === 0 || t > 0 === g[0] > g[2]),
  );
}
check(
  'wbFromColor of neutral greys is 0/0',
  [0, 18, 128, 255].every(v => wbFromColor(v, v, v).join() === '0,0'),
  [18, 128, 255].map(v => wbFromColor(v, v, v)).join(' | '),
);
// round trip: a pixel that the gain (t, ti) turns neutral, as an 8-bit display colour, gives back (t, ti) in slider units
const castPick = (t, ti, level = 0.25) => {
  const g = wbGain(t, ti);
  return g.map(v => Math.round(toSRGB(film(level / v)) * 255));
};
let worst = 0;
for (const [t, ti] of [
  [0.3, 0],
  [-0.3, 0],
  [0, 0.25],
  [0.2, -0.2],
  [-0.4, 0.3],
  [0.5, 0.1],
]) {
  const [rt, rti] = wbFromColor(...castPick(t, ti));
  worst = Math.max(worst, Math.abs(rt - t * 100), Math.abs(rti - ti * 100));
}
check('wbFromColor round trips moderate casts within 3 slider units', worst <= 3, `worst error ${worst}`);
const outs = [
  [255, 255, 255],
  [0, 0, 0],
  [255, 0, 0],
  [0, 0, 255],
  [0, 255, 0],
  [2, 0, 6],
  [1, 1, 0],
].map(c => wbFromColor(...c));
check(
  'wbFromColor is always an integer pair inside -100..100',
  outs.every(o => o.every(v => Number.isInteger(v) && v >= -100 && v <= 100)),
);
// L6 (audit 2026-12-20): a near-black pick has no colour information; the 1e-4 floor in wbFromColor lets 8-bit noise swing it to the limits.
// Pinned as it is today, not as it should be: if a guard is added, change this line on purpose.
check('wbFromColor near-black pick (2,0,6) pinned: [100,-100] today (L6)', wbFromColor(2, 0, 6).join() === '100,-100', String(wbFromColor(2, 0, 6)));

// ---- OKLab
const lab = (r, g, b) => oklab(r, g, b);
// unoklab is not exported: take it from the source
const grab = sourceDecls(new URL('../js/core/model.js', import.meta.url));
const unoklab = new Function(grab('unoklab') + '\nreturn unoklab;')();
let worstLab = 0;
for (const c of [
  [0, 0, 0],
  [1, 1, 1],
  [0.5, 0.5, 0.5],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
  [0.2, 0.6, 0.1],
  [0.9, 0.3, 0.7],
  [0.01, 0.02, 0.5],
]) {
  const back = unoklab(...lab(...c));
  worstLab = Math.max(worstLab, ...back.map((v, i) => Math.abs(v - c[i])));
}
check('OKLab to and back round trips within 1e-6', worstLab < 1e-6, String(worstLab));
const w = lab(1, 1, 1),
  k = lab(0, 0, 0),
  grey = lab(0.3, 0.3, 0.3);
check(
  'OKLab: white L=1 with no chroma, black all zero, grey has no chroma',
  near(w[0], 1, 1e-4) && Math.hypot(w[1], w[2]) < 1e-4 && k.every(v => v === 0) && Math.hypot(grey[1], grey[2]) < 1e-4,
);
check('OKLab of negative linear values is finite (clamped)', lab(-1, -0.5, -2).every(Number.isFinite));
check(
  'sRGB transfer round trip',
  grid(256).every(x => near(toSRGB(toLin(x)), x, 1e-9)),
);
check('film and invFilm are inverses and film(FILM_W) is display white', grid(51).every(d => near(film(invFilm(d)), d, 1e-9)) && near(film(FILM_W), 1, 1e-9));

// ---- computeStats on degenerate images
const flatPx = (w, h, r, g, b) => {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set([r, g, b, 255], i * 4);
  return px;
};
const finiteAll = o => {
  const bad = [];
  const walk = (v, path) => {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) bad.push(path);
    } else if (v && typeof v === 'object') for (const kk in v) walk(v[kk], path + '.' + kk);
  };
  walk(o, 'stats');
  return bad;
};
for (const [name, w_, h_, c] of [
  ['all black', 64, 48, [0, 0, 0]],
  ['all white', 64, 48, [255, 255, 255]],
  ['1x1', 1, 1, [120, 60, 30]],
  ['constant grey', 40, 30, [128, 128, 128]],
  ['pure red', 20, 20, [255, 0, 0]],
]) {
  let st,
    err = '';
  try {
    st = computeStats(flatPx(w_, h_, ...c), w_, h_);
  } catch (e) {
    err = String(e);
  }
  const nonFinite = st ? finiteAll(st) : [err];
  check(`computeStats ${name}: no throw, every number finite`, st && nonFinite.length === 0, nonFinite.join());
  if (st) {
    check(
      `computeStats ${name}: percentiles in order and 0..1`,
      st.p01 <= st.p10 && st.p10 <= st.p50 && st.p50 <= st.p90 && st.p90 <= st.p99 && st.p01 >= 0 && st.p99 <= 1,
    );
  }
}
const sb = computeStats(flatPx(10, 10, 0, 0, 0), 10, 10),
  sw = computeStats(flatPx(10, 10, 255, 255, 255), 10, 10);
check(
  'computeStats: black has zero clipping and p50 0, white is fully clipped with p50 1',
  sb.fracClip === 0 && sb.p50 === 0 && sw.fracClip === 1 && sw.p50 === 1,
);
check('computeStats: a constant grey has no chroma', computeStats(flatPx(10, 10, 128, 128, 128), 10, 10).chroma < 1e-4);

// ---- buildLut: dk and the resolved look are inputs, and the cache honours both
const lifted = LOOKS.find(l => l.id !== 'none' && l.cm && splineEval(l.cm)(0) > 0.01);
check('some look lifts its black point (needed for the dk test)', !!lifted);
const copy = a => (a ? Float32Array.from(a) : a);
const lutFor = (P, dk) => {
  const e = effective(P);
  return copy(buildLut(P, e, dk));
};
const Pl = { ...newP(), look: lifted.id, lookAmt: 100 };
state.lutKey = '';
const a1 = lutFor(Pl, 1);
check('buildLut: first call builds a LUT of 2 rows x LUT_N x RGBA', a1 && a1.length === LUT_N * 2 * 4);
check('buildLut: same inputs again return null (cached)', buildLut(Pl, effective(Pl), 1) === null);
const a2 = lutFor(Pl, 0.2);
check('buildLut: a different dk rebuilds, and the look row differs', a2 && a2.some((v, i) => v !== a1[i]));
check('buildLut: dk only changes the look row (row 1), not row 0', a2 && a2.slice(0, LUT_N * 4).every((v, i) => v === a1[i]));
check(
  'buildLut: dk 1 again rebuilds to the first LUT',
  (() => {
    const a3 = lutFor(Pl, 1);
    return a3 && a3.every((v, i) => v === a1[i]);
  })(),
);
check(
  'buildLut: dk defaults to 1',
  (() => {
    state.lutKey = '';
    const d = copy(buildLut(Pl, effective(Pl)));
    return d.every((v, i) => v === a1[i]);
  })(),
);
// L2: the look in use is deleted, P.look names nothing, the resolved look falls back to LOOKS[0]
const Pg = { ...Pl, look: 'deleted-look-id' };
const ag = lutFor(Pg, 1);
check('buildLut: a look that no longer exists rebuilds with the fallback look (L2)', ag && lookById(Pg.look) === LOOKS[0] && ag.some((v, i) => v !== a1[i]));
check(
  'buildLut: the fallback look is cached under its own id, same as "none"',
  buildLut({ ...Pl, look: 'none' }, effective({ ...Pl, look: 'none' }), 1) === null,
);
// L1: darkKeep comes from the photo's own stats
check(
  'darkKeep: no stats = 1; a dark photo is lower; a bright one is 1; stays within 0.2..1',
  darkKeep(null) === 1 && darkKeep({ p50: 0.05 }) === 0.2 && darkKeep({ p50: 0.5 }) === 1 && darkKeep({ p50: 0.17 }) > 0.2 && darkKeep({ p50: 0.17 }) < 1,
);
const e1 = effective({ ...Pl });
check(
  'buildLut: the cache key does not depend on the open photo (S.cur)',
  (() => {
    state.lutKey = '';
    buildLut(Pl, e1, 0.5);
    return buildLut(Pl, e1, 0.5) === null && buildLut(Pl, e1, 0.9) !== null;
  })(),
);

// ---- the shader mirrors model.js (static: both read as text)
const here = p => new URL(p, import.meta.url);
const sh = fs.readFileSync(here('../js/gpu/shaders.js'), 'utf8'),
  mdl = fs.readFileSync(here('../js/core/model.js'), 'utf8');
const nums = (text, minDigits = 1) => (text.replace(/\s+/g, '').match(new RegExp(`[+-]?\\d*\\.\\d{${minDigits},}`, 'g')) || []).map(Number);
const same = (name, a, b, tol = 1e-9) => {
  const ok = a.length > 0 && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);
  check(`shader mirrors model.js: ${name}`, ok, `model [${a}] vs shader [${b}]`);
};
// OKLab, forward and back: every copy in the shader against model.js
const modelFwd = nums(grab('oklab'), 6),
  modelBack = nums(grab('unoklab'), 6);
const fwdRe = /float l=0\.4122[^]*?return vec3\([^;]*;/g,
  backRe = /float l=c\.x\+0\.3963[^]*?return vec3\([^;]*;/g;
const fwds = sh.match(fwdRe) || [],
  backs = sh.match(backRe) || [];
check('shader has OKLab copies to compare', fwds.length >= 2 && backs.length >= 2, `${fwds.length} forward, ${backs.length} back`);
fwds.forEach((t, i) => same(`oklab matrix, copy ${i + 1} of ${fwds.length}`, modelFwd, nums(t, 6)));
backs.forEach((t, i) => same(`unoklab matrix, copy ${i + 1} of ${backs.length}`, modelBack, nums(t, 6)));
// luma weights: LW and the 0.2126/0.7152/0.0722 in model.js (computeStats, wbGain)
const lw = /LW=vec3\(([^)]*)\)/.exec(sh);
same('luma weights LW', [0.2126, 0.7152, 0.0722], lw ? lw[1].split(',').map(Number) : []);
const mlw = /const n = g\[0\] \* ([\d.]+) \+ g\[1\] \* ([\d.]+) \+ g\[2\] \* ([\d.]+)/.exec(grab('wbGain'));
same('luma weights in wbGain (model) vs LW (shader)', mlw ? mlw.slice(1).map(Number) : [], lw ? lw[1].split(',').map(Number) : []);
const mst = /Math\.round\(([\d.]+) \* r \+ ([\d.]+) \* g \+ ([\d.]+) \* b\)/.exec(grab('computeStats'));
same('luma weights in computeStats (model) vs LW (shader)', mst ? mst.slice(1).map(Number) : [], lw ? lw[1].split(',').map(Number) : []);
// HSL hue centres
const hc = /const float HC\[8\]=float\[8\]\(([^)]*)\)/.exec(sh);
same('HSL hue centres HC vs HSL_HUES', HSL_HUES, hc ? hc[1].split(',').map(Number) : []);
// heal spots: the shader's uSP and uSS arrays and its loop bound against MAX_SPOTS
const maxSpots = Number((/export const MAX_SPOTS = (\d+);/.exec(mdl) || [])[1]);
const spotNums = [...sh.matchAll(/uSP\[(\d+)\]|uSS\[(\d+)\]|i<(\d+);i\+\+\)\{ if\(i>=uNS\)/g)].map(m => Number(m[1] || m[2] || m[3]));
check(
  'shader mirrors model.js: heal spot arrays and loop bound equal MAX_SPOTS',
  maxSpots > 0 && spotNums.length === 3 && spotNums.every(n => n === maxSpots),
  `MAX_SPOTS ${maxSpots}, shader [${spotNums}]`,
);
// white balance exponents: model Math.pow(2, 0.5 * t) ... against exp2(.5*t) ...
const mw = [...grab('wbGain').matchAll(/Math\.pow\(2, (-?[\d.]+) \* (t|ti)\)/g)].map(m => [m[2], Number(m[1])]);
const sw2 = /vec3 wbGain\(float t,float ti\)\{vec3 g=vec3\(([^;]*)\);/.exec(sh);
const swv = sw2 ? [...sw2[1].matchAll(/exp2\((-?[\d.]*)\*(t|ti)\)/g)].map(m => [m[2], Number(m[1] === '-' ? -1 : m[1])]) : [];
same(
  'wbGain exponents (temp, tint, temp)',
  mw.flatMap(([, v]) => v),
  swv.flatMap(([, v]) => v),
);
check(
  'shader mirrors model.js: wbGain uses t, ti, t in the same order',
  mw.map(m => m[0]).join() === swv.map(m => m[0]).join() && mw.length === 3,
  `${mw.map(m => m[0])} vs ${swv.map(m => m[0])}`,
);
// wbFromColor's 1.2 is the sum of the two temp exponents
const m12 = /\/ ([\d.]+),/.exec(grab('wbFromColor'));
check(
  'wbFromColor divides by the sum of the temp exponents (0.5 + 0.7)',
  m12 && near(Number(m12[1]), Math.abs(mw[0][1]) + Math.abs(mw[2][1]), 1e-12),
  m12 && m12[1],
);
// whites and blacks: model's LUT (0.25 * wh * x^2 + 0.25 * bl * (1-x)^2) and the shader's local whites/blacks
const mwb = /y = x \+ ([\d.]+) \* wh \* x \* x \+ ([\d.]+) \* bl \* \(1 - x\) \* \(1 - x\)/.exec(mdl);
const swb = /g=clamp\(g\+([\d.]*)\*l4\.x\*g\*g\+([\d.]*)\*l4\.y\*\(1\.-g\)\*\(1\.-g\),0\.,1\.\)/.exec(sh.replace(/\s+/g, ''));
same('whites/blacks factor (model LUT) vs the shader local whites/blacks', mwb ? mwb.slice(1).map(Number) : [], swb ? swb.slice(1).map(Number) : []);
// the shader's whites/blacks LUT row is sampled with the same 0.25 row centre? (row 0 of 2 = v 0.25)
check('shader samples the viewer LUT at row v=.25 (row 0 of 2)', /texture\(uLut,vec2\(gi\.r,\.25\)\)/.test(sh));
// sRGB transfer and the filmic shoulder
const tsrgb = nums(grab('toSRGB') + grab('toLin'));
const ssrgb = nums((/vec3 toSRGB[^\n]*\n/.exec(sh) || [''])[0] + (/vec3 toLin[^\n]*\n/.exec(sh) || [''])[0]);
// model: toLin 0.04045 12.92 0.055 1.055 2.4 ; toSRGB 0.0031308 12.92 1.055 0.055 ; shader: 12.92 1.055 1/2.4 .055 .0031308, 12.92 .055 1.055 2.4 .04045
const bag = a => [...new Set(a)].sort((x, y) => x - y);
same('sRGB transfer constants (set of numbers) toSRGB/toLin', bag(tsrgb.filter(v => v !== 0)), bag(ssrgb.filter(v => v !== 0 && !near(v, 1 / 2.4, 1e-6))));
// the filmic shoulder: W2 comes from FILM_W, and the two formulas are the same text
check('shader W2 is built from FILM_W * FILM_W', /const float W2=\$\{\(FILM_W \* FILM_W\)\.toFixed\(1\)\}/.test(sh));
check(
  'shader film() is s*(1+s/W2)/(1+s) as in model.js',
  /vec3 film\(vec3 s\)\{return s\*\(1\.\+s\/W2\)\/\(1\.\+s\);\}/.test(sh) && /s \* \(1 \+ s \/ W2\)\) \/ \(1 \+ s\)/.test(mdl),
);
check(
  'shader invFilm() is .5*W2*(-b+sqrt(b*b+4*d/W2)) as in model.js',
  /vec3 invFilm\(vec3 d\)\{vec3 b=1\.-d;return \.5\*W2\*\(-b\+sqrt\(b\*b\+4\.\*d\/W2\)\);\}/.test(sh) &&
    /0\.5 \* W2 \* \(-b \+ Math\.sqrt\(b \* b \+ \(4 \* d\) \/ W2\)\)/.test(mdl),
);

console.log(bad ? `\n${bad} check(s) failed` : '\nall colour-maths checks passed');
process.exit(bad ? 1 : 0);
