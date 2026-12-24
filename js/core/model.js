// The edit recipe, looks, colour maths, geometry, curves, image statistics and automatic masks (docs/es-modules-migration.md, step 1.7).
import { MAXM, MASK_RES, AREA_PARTS, AREA_PTS, AREA_ALL_PTS, AREA_LINK_PTS, LUT_N, FILM_W } from './constants.js';
import { clamp, ctx2d } from './util.js';
import { state, __last } from './state.js';
import { VL } from '../layers.js';
import { hooks } from './hooks.js';

// ============================================================================
// Model: the edit recipe, looks, colour maths shared with the shaders,
// geometry, curves, image statistics, automatic masks, share links.
// ============================================================================

export const HSL_BANDS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
export const HSL_HUES = [28, 58, 100, 142, 196, 256, 304, 340]; // OKLab hue centres, same table as the shader
export const MASK_ADJ = [
  'exposure',
  'contrast',
  'highlights',
  'shadows',
  'whites',
  'blacks',
  'temp',
  'tint',
  'hue',
  'saturation',
  'texture',
  'clarity',
  'dehaze',
  'sharpen',
  'noise',
  'moire',
  'blur',
];
export const DEF = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  fade: 0,
  temp: 0,
  tint: 0,
  vibrance: 0,
  saturation: 0,
  texture: 0,
  clarity: 0,
  dehaze: 0,
  sharpen: 0,
  sharpRadius: 1,
  sharpDetail: 25,
  sharpMask: 0,
  nr: 0,
  nrColor: 0,
  deblock: 0,
  mottle: 0,
  halo: 0,
  impulse: 0,
  impulseWin: 3,
  moire: 0,
  stripes: 0,
  stripeDir: 0,
  descreen: 0,
  deband: 0,
  hdr: 0,
  hdrDetail: 0,
  hdrBright: 0,
  hdrContrast: 0,
  hdrColor: 0,
  lensDist: 0,
  lensVig: 0,
  defringeP: 0,
  defringeG: 0,
  pcHi: 0,
  pcLi: 0,
  pcDa: 0,
  pcSh: 0,
  pcS1: 25,
  pcS2: 50,
  pcS3: 75,
  vignette: 0,
  vigMid: 50,
  vigRound: 0,
  vigFeather: 50,
  grain: 0,
  grainSize: 25,
  grainRough: 50,
  ca: 0,
  halation: 0,
  bloom: 0,
  dust: 0,
  scratches: 0,
  leak: 0,
  leakType: 0,
  leakRot: 0,
  leakMode: 0,
  diffuse: 0,
  glow: 0,
  tilt: 0,
  tiltPos: 50,
  tiltWidth: 30,
  tiltAngle: 0,
  motion: 0,
  motionAngle: 0,
  fxSeed: 7,
  curve: {
    rgb: [
      [0, 0],
      [1, 1],
    ],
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
  },
  hsl: [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ],
  grade: { sh: [0, 0, 0], mid: [0, 0, 0], hi: [0, 0, 0], blend: 50, balance: 0 },
  look: 'none',
  lookAmt: 70,
  lookMood: 0,
  geo: { crop: [0, 0, 1, 1], angle: 0, rot: 0, flipH: false, flipV: false, perspV: 0, perspH: 0, aspect: 'orig' },
  masks: /** @type {any[]} */ ([]),
  spots: /** @type {any[]} */ ([]), // heal spots: {x, y, r, dx, dy, g} in source coordinates
  frame: { style: 'none', size: 5, color: '#f3efe6', aspect: 'fit', date: false, dateText: '' },
  text: /** @type {any[]} */ ([]), // text layers: {t, font, size, x, y, color, align, hide}
  layers: /** @type {any[]} */ ([]), // layers, bottom to top (js/layers.js): {id, name, on, blend, opacity, x, y, scale, rot, flipH, flipV, exposure, contrast, saturation} and, for a picture,
  // {src, w, h}; for text {kind: 'text', text, font, color, align, ls, lh, outline, outlineW}; for a shape {kind: 'shape', shape, fill, stroke, strokeW, radius, w, h}
  bg: /** @type {{ on: boolean, opacity: number, exposure: number, contrast: number, saturation: number, lock?: boolean } | null} */ (null), // the Background: what the photo itself takes, under its layers, and with lock, that it is locked again; null until it is unlocked
};
// slider ranges: [min, max, step, decimals]
const RANGE = {
  exposure: [-5, 5, 0.01, 2],
  sharpRadius: [0.5, 3, 0.1, 1],
  sharpDetail: [0, 100, 1, 0],
  defringeP: [0, 100, 1, 0],
  defringeG: [0, 100, 1, 0],
  pcS1: [5, 45, 1, 0],
  pcS2: [30, 70, 1, 0],
  pcS3: [55, 95, 1, 0],
  sharpen: [0, 150, 1, 0],
  sharpMask: [0, 100, 1, 0],
  nr: [0, 100, 1, 0],
  nrColor: [0, 100, 1, 0],
  deblock: [0, 100, 1, 0],
  mottle: [0, 100, 1, 0],
  halo: [0, 100, 1, 0],
  impulse: [0, 100, 1, 0],
  impulseWin: [3, 5, 2, 0],
  descreen: [0, 100, 1, 0],
  moire: [0, 100, 1, 0],
  stripes: [0, 100, 1, 0],
  stripeDir: [0, 2, 1, 0],
  deband: [0, 100, 1, 0],
  hdr: [0, 100, 1, 0],
  fade: [0, 100, 1, 0],
  vigMid: [0, 100, 1, 0],
  vigFeather: [0, 100, 1, 0],
  grain: [0, 100, 1, 0],
  grainSize: [0, 100, 1, 0],
  grainRough: [0, 100, 1, 0],
  halation: [0, 100, 1, 0],
  bloom: [0, 100, 1, 0],
  lookAmt: [0, 100, 1, 0],
  dust: [0, 100, 1, 0],
  scratches: [0, 100, 1, 0],
  leak: [0, 100, 1, 0],
  leakType: [0, 5, 1, 0],
  leakRot: [0, 360, 1, 0],
  leakMode: [0, 2, 1, 0],
  diffuse: [0, 100, 1, 0],
  glow: [0, 100, 1, 0],
  tilt: [0, 100, 1, 0],
  tiltPos: [0, 100, 1, 0],
  tiltWidth: [0, 100, 1, 0],
  tiltAngle: [-90, 90, 1, 0],
  motion: [0, 100, 1, 0],
  motionAngle: [0, 180, 1, 0],
  fxSeed: [0, 999, 1, 0],
  _: [-100, 100, 1, 0],
};
export const rangeOf = k => RANGE[k] || RANGE._;
export const NAMES = {
  exposure: 'Exposure',
  contrast: 'Contrast',
  highlights: 'Highlights',
  shadows: 'Shadows',
  whites: 'Whites',
  blacks: 'Blacks',
  fade: 'Fade',
  temp: 'Temp',
  tint: 'Tint',
  vibrance: 'Vibrance',
  saturation: 'Saturation',
  texture: 'Texture',
  clarity: 'Clarity',
  dehaze: 'Dehaze',
  sharpen: 'Sharpening',
  sharpRadius: 'Radius',
  sharpDetail: 'Detail',
  sharpMask: 'Masking',
  lensDist: 'Distortion',
  lensVig: 'Vignetting',
  defringeP: 'Purple fringe',
  defringeG: 'Green fringe',
  pcHi: 'Highlights',
  pcLi: 'Lights',
  pcDa: 'Darks',
  pcSh: 'Shadows',
  pcS1: 'Shadow split',
  pcS2: 'Middle split',
  pcS3: 'Highlight split',
  nr: 'Noise reduction',
  nrColor: 'Colour noise',
  deblock: 'JPEG clean-up',
  mottle: 'Mottling',
  halo: 'Halo reduction',
  impulse: 'Impulse noise',
  impulseWin: 'Impulse window',
  descreen: 'Descreen',
  moire: 'Moiré',
  stripes: 'Stripes',
  stripeDir: 'Stripe direction',
  deband: 'Gradient debanding',
  hdr: 'HDR',
  hdrDetail: 'HDR detail',
  hdrBright: 'HDR brightness',
  hdrContrast: 'HDR contrast',
  hdrColor: 'HDR colour',
  vignette: 'Vignette',
  vigMid: 'Midpoint',
  vigRound: 'Roundness',
  vigFeather: 'Feather',
  grain: 'Grain',
  grainSize: 'Size',
  grainRough: 'Roughness',
  ca: 'Fringing',
  halation: 'Halation',
  bloom: 'Bloom',
  lookAmt: 'Strength',
  lookMood: 'Mood',
  blur: 'Lens blur',
  dust: 'Dust',
  scratches: 'Scratches',
  leak: 'Light leak',
  leakType: 'Leak shape',
  leakRot: 'Leak angle',
  leakMode: 'Leak blend',
  diffuse: 'Diffusion',
  glow: 'Glow',
  tilt: 'Tilt-shift',
  tiltPos: 'Focus line',
  tiltWidth: 'Focus band',
  tiltAngle: 'Band angle',
  motion: 'Motion blur',
  motionAngle: 'Motion angle',
  fxSeed: 'Variation',
};
/** @typedef {import('./util.js').Closed<typeof DEF>} Recipe the editing recipe: state.P, a photo's P, history entries */
/** @param {Recipe} p @returns {Recipe} */
export function cloneP(p) {
  const rs = p.masks.map(m => m.raster),
    bs = p.masks.map(m => m.base),
    ps = p.masks.map(m => m.parts); // shared like the pixels: a drawn selection's outlines are replaced, never changed in place
  const c = JSON.parse(JSON.stringify(p, (k, v) => (k === 'raster' || k === 'base' || k === 'parts' ? undefined : v)));
  c.masks.forEach((m, i) => {
    if (rs[i]) m.raster = rs[i];
    if (bs[i]) m.base = bs[i];
    if (ps[i]) m.parts = ps[i];
  });
  return c;
}
/** @returns {Recipe} */
export const newP = () => cloneP(DEF);

// ---- colour maths (mirrors the GLSL) -----------------------------------------
export const toLin = c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
export const toSRGB = c => {
  c = clamp(c, 0, 1);
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
};
const W2 = FILM_W * FILM_W;
export const film = s => (s * (1 + s / W2)) / (1 + s);
export const invFilm = d => {
  const b = 1 - d;
  return 0.5 * W2 * (-b + Math.sqrt(b * b + (4 * d) / W2));
};
export function oklab(r, g, b) {
  const l = Math.cbrt(Math.max(0, 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)),
    m = Math.cbrt(Math.max(0, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)),
    s = Math.cbrt(Math.max(0, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b));
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function unoklab(L, a, b) {
  let l = L + 0.3963377774 * a + 0.2158037573 * b,
    m = L - 0.1055613458 * a - 0.0638541728 * b,
    s = L - 0.0894841775 * a - 1.291485548 * b;
  l = l * l * l;
  m = m * m * m;
  s = s * s * s;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}
export function wbGain(t, ti) {
  const g = [Math.pow(2, 0.5 * t), Math.pow(2, -0.5 * ti), Math.pow(2, -0.7 * t)];
  const n = g[0] * 0.2126 + g[1] * 0.7152 + g[2] * 0.0722;
  return [g[0] / n, g[1] / n, g[2] / n];
}
// temp/tint (slider units) that make an sRGB colour neutral
export function wbFromColor(r8, g8, b8) {
  const R = invFilm(toLin(r8 / 255)) + 1e-4,
    G = invFilm(toLin(g8 / 255)) + 1e-4,
    B = invFilm(toLin(b8 / 255)) + 1e-4;
  const t = (Math.log2(B) - Math.log2(R)) / 1.2,
    ti = 2 * (Math.log2(G) - Math.log2(R) - 0.5 * t);
  return [clamp(Math.round(t * 100), -100, 100), clamp(Math.round(ti * 100), -100, 100)];
}
export const hueCss = (deg, L, C) => {
  const a = (deg * Math.PI) / 180;
  const c = unoklab(L == null ? 0.72 : L, (C == null ? 0.13 : C) * Math.cos(a), (C == null ? 0.13 : C) * Math.sin(a));
  return 'rgb(' + c.map(v => Math.round(toSRGB(v) * 255)).join(',') + ')';
};

// ---- curves -------------------------------------------------------------------
export function splineEval(pts) {
  // monotone cubic through sorted points, returns f(x)
  const n = pts.length;
  if (n === 1) return () => pts[0][1];
  const xs = pts.map(p => p[0]),
    ys = pts.map(p => p[1]),
    d = [],
    m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i],
      b = m[i + 1] / d[i],
      s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return x => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i],
      t = (x - xs[i]) / h,
      t2 = t * t,
      t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}
export const isIdentCurve = c => c.length === 2 && c[0][0] === 0 && c[0][1] === 0 && c[1][0] === 1 && c[1][1] === 1;

// ---- looks: a parameter recipe plus a colour response (dye crosstalk matrix,
// per-channel characteristic curves, split tone) --------------------------------
export const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
export const MAX_SPOTS = 48;
const xt = (a, b, c) => {
  // crosstalk helper: off-diagonal leak per channel, rows normalised
  const m = [1, a[0], a[1], b[0], 1, b[1], c[0], c[1], 1];
  for (let r = 0; r < 3; r++) {
    const s = m[r * 3] + m[r * 3 + 1] + m[r * 3 + 2];
    for (let k = 0; k < 3; k++) m[r * 3 + k] /= s;
  }
  return m;
};
/**
 * A look: the built-in ones below, and the saved, Claude and per-photo looks added to LOOKS at run time.
 * @typedef {{ id: string, name: string, tag?: string, fam?: string, adj?: Record<string, number>, fx?: Record<string, number>, mtx?: number[], [k: string]: any }} Look
 */
/** @type {Look[]} */
export const LOOKS = [
  { id: 'none', name: 'None', tag: '' },
  {
    id: 'marigold',
    legacy: true,
    fam: 'Classic',
    name: 'Marigold 64',
    tag: 'slide',
    adj: { contrast: 16, vibrance: 8 },
    mtx: xt([-0.06, -0.02], [-0.04, -0.03], [-0.02, -0.08]),
    sat: 0.05,
    cm: [
      [0, 0],
      [0.22, 0.17],
      [0.5, 0.5],
      [0.8, 0.86],
      [1, 1],
    ],
    cr: [
      [0, 0.0],
      [0.5, 0.52],
      [1, 1],
    ],
    cb: [
      [0, 0.012],
      [0.5, 0.47],
      [1, 0.965],
    ],
    ts: [0.004, -0.012],
    th: [0.008, 0.018],
    fx: { grain: 10, grainSize: 14, grainRough: 30, vignette: -10 },
  },
  {
    id: 'verde',
    fam: 'Classic',
    name: 'Verde 400',
    tag: 'fresh greens',
    adj: { contrast: 4, highlights: -18, shadows: 10 },
    mtx: xt([0.06, 0], [0.02, 0.04], [0, 0.1]),
    sat: -0.06,
    cm: [
      [0, 0.025],
      [0.25, 0.24],
      [0.75, 0.78],
      [1, 0.975],
    ],
    cg: [
      [0, 0],
      [0.4, 0.425],
      [1, 1],
    ],
    cb: [
      [0, 0.02],
      [0.5, 0.47],
      [1, 0.95],
    ],
    ts: [-0.012, 0.004],
    th: [0.004, 0.014],
    fx: { grain: 24, grainSize: 30, grainRough: 45 },
  },
  {
    id: 'pacific',
    fam: 'Classic',
    name: 'Pacific 160',
    tag: 'portrait',
    adj: { contrast: -8, highlights: -22, shadows: 16, vibrance: 6 },
    mtx: xt([0.05, 0.02], [0.05, 0.03], [0.03, 0.07]),
    sat: -0.1,
    cm: [
      [0, 0.04],
      [0.3, 0.31],
      [0.7, 0.74],
      [1, 0.97],
    ],
    cr: [
      [0, 0],
      [0.6, 0.625],
      [1, 1],
    ],
    ts: [-0.006, -0.014],
    th: [0.01, 0.012],
    fx: { grain: 12, grainSize: 22, grainRough: 35 },
  },
  {
    id: 'lamplight',
    fam: 'Night',
    name: 'Lamplight 800',
    tag: 'blue night',
    adj: { contrast: 8, shadows: 8, temp: -2, exposure: -0.15 },
    mtx: xt([0.04, -0.02], [0.02, 0.06], [-0.02, 0.1]),
    sat: 0.04,
    cm: [
      [0, 0.03],
      [0.2, 0.17],
      [0.7, 0.74],
      [1, 0.945],
    ],
    cb: [
      [0, 0.035],
      [0.4, 0.43],
      [1, 0.94],
    ],
    cr: [
      [0, 0],
      [0.7, 0.735],
      [1, 0.965],
    ],
    ts: [-0.022, -0.018],
    th: [0.008, 0.012],
    fx: { grain: 34, grainSize: 40, grainRough: 55, halation: 30, bloom: 8 },
  },
  {
    id: 'postcard',
    legacy: true,
    fam: 'Faded',
    name: 'Postcard 74',
    tag: 'faded',
    adj: { contrast: -16, highlights: -14, vibrance: -8, temp: 10 },
    mtx: xt([0.1, 0.03], [0.08, 0.04], [0.05, 0.12]),
    sat: -0.18,
    cm: [
      [0, 0.105],
      [0.3, 0.33],
      [0.75, 0.76],
      [1, 0.925],
    ],
    cb: [
      [0, 0.03],
      [0.5, 0.45],
      [1, 0.88],
    ],
    cg: [
      [0, 0.012],
      [1, 0.97],
    ],
    ts: [0.01, 0.01],
    th: [0.006, 0.03],
    fx: { grain: 30, grainSize: 46, grainRough: 60, vignette: -16, bloom: 10 },
  },
  {
    id: 'cyanite',
    legacy: true,
    fam: 'Cinematic',
    name: 'Cyanite',
    tag: 'bleach bypass',
    adj: { contrast: 34, highlights: -10, clarity: 14 },
    mtx: I3,
    sat: -0.52,
    cm: [
      [0, 0],
      [0.2, 0.13],
      [0.8, 0.88],
      [1, 1],
    ],
    ts: [-0.01, -0.012],
    th: [0, 0.004],
    fx: { grain: 26, grainSize: 30, grainRough: 50 },
  },
  {
    id: 'rosewater',
    legacy: true,
    fam: 'Faded',
    name: 'Rosewater',
    tag: 'pastel',
    adj: { contrast: -10, shadows: 20, highlights: -10, exposure: 0.15 },
    mtx: xt([0.04, 0.06], [0.08, 0.06], [0.06, 0.02]),
    sat: -0.14,
    cm: [
      [0, 0.06],
      [0.5, 0.54],
      [1, 0.985],
    ],
    cr: [
      [0, 0.01],
      [0.5, 0.525],
      [1, 1],
    ],
    cg: [
      [0, 0],
      [0.5, 0.49],
      [1, 0.985],
    ],
    ts: [0.014, -0.006],
    th: [0.012, 0.008],
    fx: { grain: 8, grainSize: 18, grainRough: 30, bloom: 12 },
  },
  {
    id: 'crossbath',
    legacy: true,
    fam: 'Classic',
    name: 'Cross Bath',
    tag: 'cross process',
    adj: { contrast: 26, vibrance: 10 },
    mtx: xt([-0.06, 0.02], [0.04, -0.08], [0.1, 0.02]),
    sat: 0.12,
    cm: [
      [0, 0],
      [0.25, 0.19],
      [0.75, 0.83],
      [1, 1],
    ],
    cr: [
      [0, 0],
      [0.35, 0.28],
      [0.7, 0.78],
      [1, 1],
    ],
    cg: [
      [0, 0.02],
      [0.5, 0.56],
      [1, 1],
    ],
    cb: [
      [0, 0.09],
      [0.5, 0.44],
      [1, 0.82],
    ],
    ts: [-0.016, 0.004],
    th: [-0.004, 0.034],
    fx: { grain: 18, grainSize: 26, grainRough: 50, vignette: -14 },
  },
  {
    id: 'peelapart',
    legacy: true,
    fam: 'Faded',
    name: 'Peel-Apart',
    tag: 'instant',
    adj: { contrast: 6, highlights: -26, shadows: 6 },
    mtx: xt([0.07, 0.05], [0.06, 0.07], [0.02, 0.12]),
    sat: -0.12,
    cm: [
      [0, 0.07],
      [0.25, 0.245],
      [0.7, 0.78],
      [1, 0.955],
    ],
    cb: [
      [0, 0.05],
      [0.5, 0.47],
      [1, 0.9],
    ],
    cr: [
      [0, 0],
      [0.5, 0.51],
      [1, 0.985],
    ],
    ts: [-0.008, -0.02],
    th: [0.012, 0.026],
    fx: { grain: 14, grainSize: 34, grainRough: 40, vignette: -22, bloom: 20, halation: 12 },
  },
  {
    id: 'ashgrove',
    fam: 'Mono',
    name: 'Ashgrove 100',
    tag: 'soft mono',
    adj: { contrast: 10 },
    mtx: I3,
    sat: 0,
    mono: [0.3, 0.56, 0.14],
    cm: [
      [0, 0.012],
      [0.25, 0.22],
      [0.75, 0.79],
      [1, 0.99],
    ],
    ts: [0, 0],
    th: [0, 0],
    fx: { grain: 14, grainSize: 16, grainRough: 30 },
  },
  {
    id: 'cinder',
    legacy: true,
    fam: 'Mono',
    name: 'Cinder 400',
    tag: 'B&W punchy',
    adj: { contrast: 36, clarity: 12, blacks: -8 },
    mtx: I3,
    sat: 0,
    mono: [0.48, 0.44, 0.08],
    cm: [
      [0, 0],
      [0.2, 0.12],
      [0.5, 0.5],
      [0.8, 0.89],
      [1, 1],
    ],
    ts: [0, 0],
    th: [0, 0],
    fx: { grain: 52, grainSize: 44, grainRough: 70, vignette: -12 },
  },
  {
    id: 'selenium',
    legacy: true,
    fam: 'Mono',
    name: 'Selenium',
    tag: 'B&W toned',
    adj: { contrast: 16, shadows: 6 },
    mtx: I3,
    sat: 0,
    mono: [0.25, 0.6, 0.15],
    cm: [
      [0, 0.02],
      [0.3, 0.27],
      [0.75, 0.79],
      [1, 0.975],
    ],
    ts: [0.006, -0.022],
    th: [0.006, 0.02],
    fx: { grain: 22, grainSize: 26, grainRough: 45 },
  },
  {
    id: 'amber',
    legacy: true,
    fam: 'Warm',
    name: 'Amberline',
    tag: 'warm print',
    adj: { contrast: 8, highlights: -12, shadows: 8, temp: 14, vibrance: 6 },
    mtx: xt([0.06, -0.02], [0.03, 0.02], [-0.02, 0.08]),
    sat: 0.02,
    cm: [
      [0, 0.02],
      [0.3, 0.29],
      [0.75, 0.79],
      [1, 0.98],
    ],
    cr: [
      [0, 0.01],
      [0.5, 0.53],
      [1, 1],
    ],
    cb: [
      [0, 0],
      [0.5, 0.46],
      [1, 0.93],
    ],
    ts: [0.01, 0.004],
    th: [0.004, 0.026],
    fx: { grain: 12, grainSize: 22, grainRough: 35, bloom: 8 },
  },
  // round 5: looks with a distinct sky and foliage response each (hsl bands: red, orange, yellow, green, aqua, blue, purple, magenta)
  {
    id: 'saturday',
    fam: 'Classic',
    name: 'Saturday 64',
    tag: 'rich colour',
    adj: { contrast: 14, highlights: -12, shadows: 4, vibrance: 6 },
    mtx: xt([-0.03, -0.01], [-0.02, -0.02], [-0.01, -0.04]),
    sat: 0.02,
    hsl: [
      [2, 10, -4],
      [0, 0, 0],
      [-4, 6, -2],
      [-8, 10, -8],
      [0, 6, -4],
      [-4, 16, -8],
      [0, 0, 0],
      [0, 6, 0],
    ],
    cm: [
      [0, 0],
      [0.22, 0.19],
      [0.5, 0.5],
      [0.8, 0.84],
      [1, 1],
    ],
    cb: [
      [0, 0.01],
      [0.5, 0.49],
      [1, 0.98],
    ],
    ts: [-0.004, -0.01],
    th: [0.004, 0.01],
    fx: { grain: 10, grainSize: 14, grainRough: 30, vignette: -12 },
  },
  {
    id: 'apricot',
    fam: 'Warm',
    name: 'Apricot 200',
    tag: 'soft warm',
    adj: { contrast: -4, highlights: -18, shadows: 12, exposure: 0.08, temp: 6 },
    mtx: xt([0.03, 0.0], [0.02, 0.01], [0.0, 0.05]),
    sat: -0.04,
    hsl: [
      [0, 0, 0],
      [0, 4, 4],
      [-10, 8, 4],
      [-6, 8, 0],
      [-10, 10, 0],
      [-8, 10, -2],
      [0, 0, 0],
      [0, 0, 0],
    ],
    cm: [
      [0, 0.03],
      [0.3, 0.32],
      [0.75, 0.78],
      [1, 0.975],
    ],
    cr: [
      [0, 0.01],
      [0.5, 0.52],
      [1, 1],
    ],
    cb: [
      [0, 0.02],
      [0.5, 0.47],
      [1, 0.94],
    ],
    ts: [0.004, 0.002],
    th: [0.012, 0.016],
    fx: { grain: 10, grainSize: 22, grainRough: 30, bloom: 10 },
  },
  {
    id: 'nordlys',
    fam: 'Cool',
    name: 'Nordlys',
    tag: 'crisp cool',
    adj: { contrast: 10, highlights: -14, shadows: 6, temp: -8, vibrance: 6 },
    mtx: I3,
    sat: 0,
    hsl: [
      [0, -4, 0],
      [0, 0, 0],
      [8, -14, 0],
      [14, 4, -6],
      [-6, 10, -4],
      [-8, 12, -8],
      [0, -6, 0],
      [0, -10, 0],
    ],
    cm: [
      [0, 0.01],
      [0.25, 0.22],
      [0.75, 0.79],
      [1, 1],
    ],
    cb: [
      [0, 0.02],
      [0.5, 0.51],
      [1, 1],
    ],
    ts: [-0.01, -0.014],
    th: [-0.002, -0.002],
    fx: { grain: 6, grainSize: 14, grainRough: 25 },
  },
  {
    id: 'paper',
    fam: 'Faded',
    name: 'Paper Moon',
    tag: 'pastel matte',
    adj: { contrast: -10, highlights: -16, shadows: 14, exposure: 0.06 },
    mtx: xt([0.03, 0.02], [0.02, 0.02], [0.02, 0.04]),
    sat: -0.1,
    hsl: [
      [-4, -6, 2],
      [0, 0, 2],
      [6, -8, 2],
      [16, -18, 4],
      [0, -4, 2],
      [-6, -4, 6],
      [0, 0, 0],
      [-6, 0, 2],
    ],
    cm: [
      [0, 0.08],
      [0.3, 0.34],
      [0.75, 0.78],
      [1, 0.965],
    ],
    cr: [
      [0, 0],
      [0.5, 0.51],
      [1, 1],
    ],
    cg: [
      [0, 0.012],
      [0.5, 0.5],
      [1, 0.985],
    ],
    cb: [
      [0, 0.04],
      [0.5, 0.5],
      [1, 0.97],
    ],
    ts: [-0.016, -0.01],
    th: [0.01, 0.004],
    fx: { grain: 12, grainSize: 26, grainRough: 35, bloom: 8 },
  },
  {
    id: 'goldenhr',
    fam: 'Warm',
    name: 'Golden Hour',
    tag: 'late sun',
    adj: { contrast: 6, highlights: -20, shadows: 14, temp: 5, tint: 1, vibrance: 8 },
    mtx: xt([0.03, 0.0], [0.02, 0.01], [0.0, 0.04]),
    sat: 0.04,
    hsl: [
      [0, 4, 0],
      [0, 6, 2],
      [-6, 10, 2],
      [2, 6, -6],
      [-6, 12, -4],
      [-6, 24, -12],
      [0, 0, 0],
      [0, 0, 0],
    ],
    cm: [
      [0, 0.03],
      [0.25, 0.26],
      [0.7, 0.75],
      [1, 0.975],
    ],
    cr: [
      [0, 0.015],
      [0.5, 0.54],
      [1, 1],
    ],
    cb: [
      [0, 0],
      [0.5, 0.465],
      [1, 0.93],
    ],
    ts: [0.01, 0.008],
    th: [0.004, 0.014],
    fx: { grain: 8, grainSize: 18, grainRough: 30, bloom: 8, halation: 8 },
  },
  {
    id: 'sienna',
    fam: 'Warm',
    name: 'Sienna',
    tag: 'terracotta',
    adj: { contrast: 14, highlights: -10, temp: 4, vibrance: 2 },
    mtx: xt([0.06, 0.0], [0.04, 0.01], [0.01, 0.06]),
    sat: -0.04,
    hsl: [
      [4, 12, -4],
      [0, 4, 0],
      [-6, 0, -4],
      [4, 6, -10],
      [0, 4, -6],
      [-4, 10, -10],
      [0, 0, 0],
      [0, 0, 0],
    ],
    cm: [
      [0, 0.025],
      [0.25, 0.22],
      [0.75, 0.8],
      [1, 0.97],
    ],
    cr: [
      [0, 0.02],
      [0.45, 0.49],
      [1, 1],
    ],
    cg: [
      [0, 0],
      [0.5, 0.49],
      [1, 0.98],
    ],
    cb: [
      [0, 0.01],
      [0.5, 0.44],
      [1, 0.9],
    ],
    ts: [0.018, 0.012],
    th: [0.006, 0.022],
    fx: { grain: 16, grainSize: 26, grainRough: 40, vignette: -10 },
  },
  {
    id: 'glacier',
    legacy: true,
    fam: 'Cool',
    name: 'Glacier',
    tag: 'clean cool',
    adj: { contrast: 10, highlights: -10, temp: -16, vibrance: 4, exposure: 0.05 },
    mtx: xt([0.02, 0.04], [0.02, 0.02], [0.04, 0.02]),
    sat: -0.06,
    cm: [
      [0, 0.015],
      [0.3, 0.29],
      [0.75, 0.8],
      [1, 1],
    ],
    cb: [
      [0, 0.025],
      [0.5, 0.53],
      [1, 1],
    ],
    cr: [
      [0, 0],
      [0.5, 0.48],
      [1, 0.98],
    ],
    ts: [-0.012, -0.01],
    th: [-0.006, -0.004],
    fx: { grain: 6, grainSize: 14, grainRough: 25 },
  },
  {
    id: 'nordic',
    legacy: true,
    fam: 'Cool',
    name: 'Fjord',
    tag: 'muted blue-green',
    adj: { contrast: -4, highlights: -18, shadows: 12, temp: -8, vibrance: -10 },
    mtx: xt([0.06, 0.04], [0.03, 0.05], [0.04, 0.06]),
    sat: -0.22,
    cm: [
      [0, 0.05],
      [0.3, 0.32],
      [0.75, 0.77],
      [1, 0.96],
    ],
    cg: [
      [0, 0.01],
      [0.5, 0.51],
      [1, 0.99],
    ],
    cb: [
      [0, 0.04],
      [0.5, 0.51],
      [1, 0.97],
    ],
    ts: [-0.016, -0.004],
    th: [-0.002, 0.006],
    fx: { grain: 14, grainSize: 24, grainRough: 40 },
  },
  {
    id: 'haze',
    legacy: true,
    fam: 'Cool',
    name: 'Overcast',
    tag: 'soft cool',
    adj: { contrast: -14, highlights: -16, shadows: 18, temp: -6, exposure: 0.1 },
    mtx: xt([0.05, 0.05], [0.05, 0.05], [0.05, 0.05]),
    sat: -0.16,
    cm: [
      [0, 0.07],
      [0.4, 0.43],
      [1, 0.96],
    ],
    cb: [
      [0, 0.03],
      [1, 0.99],
    ],
    ts: [-0.01, -0.008],
    th: [-0.002, 0.004],
    fx: { grain: 10, grainSize: 20, grainRough: 30, bloom: 10 },
  },
  {
    id: 'linen',
    legacy: true,
    fam: 'Faded',
    name: 'Linen',
    tag: 'airy matte',
    adj: { contrast: -18, highlights: -8, shadows: 22, exposure: 0.18, vibrance: -12, temp: 6 },
    mtx: xt([0.06, 0.05], [0.05, 0.05], [0.05, 0.07]),
    sat: -0.2,
    cm: [
      [0, 0.11],
      [0.35, 0.4],
      [0.8, 0.83],
      [1, 0.97],
    ],
    cr: [
      [0, 0.01],
      [1, 1],
    ],
    cb: [
      [0, 0],
      [1, 0.95],
    ],
    ts: [0.008, 0.004],
    th: [0.004, 0.014],
    fx: { grain: 10, grainSize: 22, grainRough: 30, bloom: 8 },
  },
  {
    id: 'tealhour',
    fam: 'Cinematic',
    name: 'Teal Hour',
    tag: 'teal and orange',
    adj: { contrast: 16, highlights: -14, shadows: 4, vibrance: 4 },
    mtx: I3,
    sat: 0,
    hsl: [
      [8, 6, 0],
      [0, 4, 2],
      [-30, -30, -10],
      [40, -36, -12],
      [10, 14, -6],
      [-24, 6, -4],
      [0, -20, 0],
      [0, -10, 0],
    ],
    cm: [
      [0, 0.015],
      [0.25, 0.2],
      [0.75, 0.8],
      [1, 0.98],
    ],
    cb: [
      [0, 0.035],
      [0.3, 0.32],
      [0.7, 0.69],
      [1, 0.96],
    ],
    ts: [-0.036, -0.022],
    th: [0.01, 0.024],
    fx: { grain: 12, grainSize: 24, grainRough: 40, vignette: -14, halation: 8 },
  },
  {
    id: 'dusk',
    legacy: true,
    fam: 'Night',
    name: 'Dusk Reel',
    tag: 'tungsten night',
    adj: { contrast: 12, highlights: -20, shadows: -4, temp: -18, tint: 6 },
    mtx: xt([0.04, 0.02], [0.03, 0.05], [0.02, 0.1]),
    sat: -0.04,
    cm: [
      [0, 0.03],
      [0.25, 0.2],
      [0.7, 0.74],
      [1, 0.96],
    ],
    cb: [
      [0, 0.06],
      [0.4, 0.44],
      [1, 0.96],
    ],
    cr: [
      [0, 0],
      [0.6, 0.62],
      [1, 1],
    ],
    ts: [-0.02, -0.026],
    th: [0.014, 0.02],
    fx: { grain: 30, grainSize: 36, grainRough: 50, halation: 40, bloom: 14, vignette: -18 },
  },
  {
    id: 'neon',
    fam: 'Night',
    name: 'Neon Rain',
    tag: 'night city',
    adj: { contrast: 22, highlights: -16, shadows: -6, blacks: -14, vibrance: 14 },
    mtx: xt([0.02, -0.03], [0.0, 0.03], [-0.04, 0.04]),
    sat: 0.06,
    hsl: [
      [10, 10, 0],
      [-6, 0, 0],
      [0, -40, -10],
      [30, -30, -10],
      [0, 14, 0],
      [-10, 16, 4],
      [10, 18, 4],
      [8, 10, 0],
    ],
    cm: [
      [0, 0],
      [0.18, 0.1],
      [0.6, 0.63],
      [1, 0.965],
    ],
    cg: [
      [0, 0.012],
      [0.35, 0.34],
      [1, 0.985],
    ],
    cb: [
      [0, 0.045],
      [0.3, 0.31],
      [1, 0.97],
    ],
    ts: [-0.026, -0.016],
    th: [0.004, 0.004],
    fx: { grain: 18, grainSize: 30, grainRough: 45, halation: 35, bloom: 14, glow: 4, vignette: -16 },
  },
  {
    id: 'sodium',
    fam: 'Night',
    name: 'Sodium',
    tag: 'street light',
    adj: { contrast: 14, highlights: -22, blacks: -10, temp: 1 },
    mtx: xt([0.03, -0.02], [0.02, 0.02], [-0.03, 0.04]),
    sat: -0.02,
    hsl: [
      [0, 6, 0],
      [0, 8, 0],
      [-8, 10, 0],
      [20, -8, -14],
      [-10, 12, -8],
      [-10, 18, -14],
      [0, 0, 0],
      [0, 0, 0],
    ],
    cm: [
      [0, 0],
      [0.2, 0.14],
      [0.7, 0.74],
      [1, 0.985],
    ],
    cr: [
      [0, 0],
      [0.5, 0.53],
      [1, 1],
    ],
    cb: [
      [0, 0.03],
      [0.4, 0.395],
      [1, 0.94],
    ],
    ts: [-0.018, -0.02],
    th: [0.006, 0.01],
    fx: { grain: 26, grainSize: 36, grainRough: 55, halation: 25, bloom: 10, vignette: -20 },
  },
  {
    id: 'noir',
    fam: 'Mono',
    name: 'Noir',
    tag: 'hard mono',
    adj: { contrast: 48, clarity: 18, blacks: -16, highlights: -12 },
    mtx: I3,
    sat: 0,
    mono: [0.4, 0.5, 0.1],
    cm: [
      [0, 0],
      [0.2, 0.08],
      [0.5, 0.5],
      [0.8, 0.92],
      [1, 1],
    ],
    ts: [0, 0],
    th: [0, 0],
    fx: { grain: 30, grainSize: 30, grainRough: 60, vignette: -26 },
  },
];
export const lookById = id => LOOKS.find(l => l.id === id) || LOOKS[0];
// each family's own signature, on top of each look's recipe, so that at full strength a Warm look is plainly warm, a Cool
// one plainly cool, Faded plainly lifted, Night plainly night, whatever the photo
const FAM_ADJ = {
  Warm: { temp: 10, tint: 2 },
  Cool: { temp: -12, tint: -1, vibrance: 4 },
  Faded: { blacks: 20, contrast: -12, saturation: -3 },
  Cinematic: { contrast: 8, clarity: 4 },
  Night: { exposure: -0.6, blacks: -8 },
};
// and its colour: OKLab a/b added to the look's shadow and highlight tints (warm amber, cool blue, teal shadows with
// amber highlights, blue night shadows)
const FAM_TONE = { Warm: [0.012, 0.036], Cool: [-0.01, -0.036], Cinematic: [-0.042, -0.02], Night: [-0.004, -0.03] };
const lookTone = L => {
  const t = !L.mine && FAM_TONE[L.fam],
    s = L.ts || [0, 0],
    h = L.th || [0, 0];
  return [[s[0], s[1], 0], [h[0], h[1], 0], t ? [t[0], t[1], 0] : [0, 0, 0]];
};

// effective scalar parameters = the viewer's sliders + look recipe * strength
export function effective(P) {
  const L = lookById(P.look),
    a = P.look === 'none' ? 0 : P.lookAmt / 100,
    e = {};
  for (const k in DEF) if (typeof DEF[k] === 'number') e[k] = P[k];
  if (a > 0) {
    if (L.adj)
      for (const k in L.adj) {
        const r = rangeOf(k);
        e[k] = clamp(e[k] + L.adj[k] * a, r[0], r[1]);
      }
    const fa = !L.mine && FAM_ADJ[L.fam];
    if (fa)
      for (const k in fa) {
        const r = rangeOf(k);
        e[k] = clamp(e[k] + fa[k] * a, r[0], r[1]);
      }
    if (L.fx)
      for (const k in L.fx) {
        if (k === 'grainSize' || k === 'grainRough') {
          if (P.grain === 0) e[k] = L.fx[k];
        } else {
          const r = rangeOf(k);
          e[k] = clamp(e[k] + L.fx[k] * a, r[0], r[1]);
        }
      }
  }
  if (a > 0 && P.lookMood) moodInto(e, L, P.lookMood / 100);
  e._look = L;
  e._a = a;
  return e;
}
// steerable looks: a second axis per family, up = the first word, down = the second (the strength is the other axis)
export const MOODS = {
  Classic: { up: 'Punchier', down: 'Softer', d: { contrast: 26, clarity: 10, vibrance: 10, highlights: -6, blacks: -8 } },
  Warm: { up: 'Warmer', down: 'Cooler', d: { temp: 20, tint: 3, vibrance: 4 } },
  Cool: { up: 'Colder', down: 'Milder', d: { temp: -18, tint: -2, contrast: 6 } },
  Faded: { up: 'More faded', down: 'Less faded', d: { blacks: 26, contrast: -16, saturation: -10 } },
  Cinematic: { up: 'Bolder', down: 'Subtler', d: { contrast: 16, vibrance: 16, clarity: 6 } },
  Night: { up: 'Brighter', down: 'Darker', d: { exposure: 0.35, shadows: 16, bloom: 14 } },
  Mono: { up: 'Harder', down: 'Softer', d: { contrast: 32, clarity: 14, blacks: -12 } },
  Mine: { up: 'Punchier', down: 'Softer', d: { contrast: 24, vibrance: 10, clarity: 8 } },
};
export const moodOf = L => MOODS[L && L.fam] || MOODS.Mine;
function moodInto(e, L, m) {
  const M = moodOf(L).d;
  for (const k in M) {
    const r = rangeOf(k);
    e[k] = clamp(e[k] + M[k] * m, r[0], r[1]);
  }
}

// ---- LUT: row 0 = whites/blacks + the viewer's curves, row 1 = the look's curves
const lutBuf = new Float32Array(LUT_N * 2 * 4);
state.lutKey = '';
// the parametric tone curve: four regions bounded by three splits, each a smooth bump (Lightroom's model)
export function paramCurve(P) {
  const a = [P.pcSh, P.pcDa, P.pcLi, P.pcHi].map(v => (v || 0) / 100);
  if (!a.some(v => v)) return x => x;
  const s1 = (P.pcS1 == null ? 25 : P.pcS1) / 100,
    s2 = (P.pcS2 == null ? 50 : P.pcS2) / 100,
    s3 = (P.pcS3 == null ? 75 : P.pcS3) / 100;
  const ed = [0, s1, s2, s3, 1];
  const bump = (x, l, r) => {
    if (x <= l || x >= r) return 0;
    const t = (x - l) / (r - l);
    return Math.sin(Math.PI * t) ** 1.5;
  };
  return x => {
    let y = x;
    for (let i = 0; i < 4; i++) {
      const l = i ? ed[i] - (ed[i] - ed[i - 1]) * 0.5 : 0,
        r = i < 3 ? ed[i + 1] + (ed[i + 2] - ed[i + 1]) * 0.5 : 1;
      y += a[i] * 0.16 * bump(x, l, r);
    }
    return clamp(y, 0, 1);
  };
}
// how much of the look's black lift a night photo keeps: 1 for a normal photo, down to 0.2 for a very dark one (stats = the photo's own)
export const darkKeep = st => (st ? clamp((st.p50 - 0.06) / 0.22, 0.2, 1) : 1); // night: a faded look keeps its blacks, so it does not turn to grey mud
// dk is darkKeep() of the photo being rendered (not the open one: filmstrip thumbnails render other photos); the key holds the
// resolved look (P.look may name a deleted look that falls back to the first), so a change of either rebuilds the LUT
export function buildLut(P, e, dk = 1) {
  const key = JSON.stringify([P.curve, e.whites, e.blacks, e.fade, e._look.id, dk, P.pcHi, P.pcLi, P.pcDa, P.pcSh, P.pcS1, P.pcS2, P.pcS3]);
  const pc = paramCurve(P);
  if (key === state.lutKey) return null;
  state.lutKey = key;
  const fm = splineEval(P.curve.rgb),
    fc = [splineEval(P.curve.r), splineEval(P.curve.g), splineEval(P.curve.b)];
  const wh = e.whites / 100,
    bl = e.blacks / 100,
    fd = (e.fade || 0) / 100,
    L = e._look;
  const one = [
    [0, 0],
    [1, 1],
  ];
  const lm = splineEval(L.cm || one),
    lm0 = Math.max(0, splineEval(L.cm || one)(0)),
    lc = [splineEval(L.cr || one), splineEval(L.cg || one), splineEval(L.cb || one)];
  for (let i = 0; i < LUT_N; i++) {
    const x = i / (LUT_N - 1);
    let y = x + 0.25 * wh * x * x + 0.25 * bl * (1 - x) * (1 - x);
    y = fm(clamp(pc(clamp(y, 0, 1)), 0, 1));
    const fy = c => (fd ? 0.22 * fd + c * (1 - 0.22 * fd - 0.04 * fd) : c); // Fade: lifts the blacks and softens the whites, like faded film
    const ly = lm(x) - lm0 * (1 - dk) * (1 - x) * (1 - x);
    for (let c = 0; c < 3; c++) {
      lutBuf[i * 4 + c] = clamp(fy(fc[c](clamp(y, 0, 1))), 0, 1);
      lutBuf[(LUT_N + i) * 4 + c] = clamp(lc[c](clamp(ly, 0, 1)), 0, 1);
    }
    lutBuf[i * 4 + 3] = 1;
    lutBuf[(LUT_N + i) * 4 + 3] = 1;
  }
  return lutBuf;
}

// ---- geometry --------------------------------------------------------------------
const m3mul = (a, b) => {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};
export const m3inv = m => {
  const [a, b, c, d, e, f, g, h, i] = m,
    A = e * i - f * h,
    B = -(d * i - f * g),
    C = d * h - e * g,
    det = a * A + b * B + c * C;
  return [
    A / det,
    (c * h - b * i) / det,
    (b * f - c * e) / det,
    B / det,
    (a * i - c * g) / det,
    (c * d - a * f) / det,
    C / det,
    (b * g - a * h) / det,
    (a * e - b * d) / det,
  ];
};
export const m3ap = (m, x, y) => {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
};
const m3gl = m => new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
export const frameSize = (img, geo) => (geo.rot % 2 ? [img.h, img.w] : [img.w, img.h]);
// output uv (0..1, y down) -> source uv
export function geoMatrix(img, geo, full) {
  const [fw, fh] = frameSize(img, geo),
    A = fw / fh,
    c = full ? [0, 0, 1, 1] : geo.crop;
  const th = (geo.angle * Math.PI) / 180,
    cs = Math.cos(th),
    sn = Math.sin(th);
  let M = [c[2], 0, c[0], 0, c[3], c[1], 0, 0, 1];
  M = m3mul([A, 0, -A / 2, 0, 1, -0.5, 0, 0, 1], M);
  M = m3mul([cs, -sn, 0, sn, cs, 0, 0, 0, 1], M);
  M = m3mul([1, 0, 0, 0, 1, 0, ((geo.perspH / 100) * 0.55) / A, (geo.perspV / 100) * 0.55, 1], M);
  M = m3mul([1 / A, 0, 0.5, 0, 1, 0.5, 0, 0, 1], M);
  if (geo.flipH) M = m3mul([-1, 0, 1, 0, 1, 0, 0, 0, 1], M);
  if (geo.flipV) M = m3mul([1, 0, 0, 0, -1, 1, 0, 0, 1], M);
  const R = [
    [1, 0, 0, 0, 1, 0, 0, 0, 1],
    [0, 1, 0, -1, 0, 1, 0, 0, 1],
    [-1, 0, 1, 0, -1, 1, 0, 0, 1],
    [0, -1, 1, 1, 0, 0, 0, 0, 1],
  ][((geo.rot % 4) + 4) % 4];
  return m3mul(R, M);
}
export function outSize(img, geo, full) {
  const [fw, fh] = frameSize(img, geo);
  const c = full ? [0, 0, 1, 1] : geo.crop;
  return [Math.max(8, Math.round(fw * c[2])), Math.max(8, Math.round(fh * c[3]))];
}
// The output frame of geo laid over the whole photo: [x, y, w, h] such that x + u * w, y + v * h is the frame's 0..1 position
// of the source uv (u, v), and the frame's size [fw, fh] in the photo's own axes. The lens correction and the colour fringing
// are worked out from the frame's middle, so a render of the whole photo (app/lift.js) gives this to the geometry pass as its
// tile. A frame on its side is measured in the photo's axes, for the fringing, which differs in x and y; the lens correction
// depends only on the distance from the middle, so it holds for any turn. Only a perspective correction is left out.
export function frameOverPhoto(img, geo) {
  const [ow, oh] = outSize(img, geo),
    [fw, fh] = geo.rot % 2 ? [oh, ow] : [ow, oh],
    [cx, cy] = m3ap(geoMatrix(img, geo), 0.5, 0.5),
    kx = img.w / fw,
    ky = img.h / fh;
  return { tile: [0.5 - cx * kx, 0.5 - cy * ky, kx, ky], size: [fw, fh] };
}
export function cropInside(img, geo, crop) {
  const g = Object.assign({}, geo, { crop });
  const M = geoMatrix(img, g),
    e = 1e-4;
  for (const [x, y] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ]) {
    const s = m3ap(M, x, y);
    if (s[0] < -e || s[0] > 1 + e || s[1] < -e || s[1] > 1 + e) return false;
  }
  return true;
}
// a quarter turn on the photo as it is seen: d 1 clockwise, -1 the other way. A single flip is applied after the turn
// (see geoMatrix), so it reverses the direction of geo.rot. A fixed aspect turns with the picture; the crop is the caller's
export function turnGeo(geo, d) {
  geo.rot = (geo.rot + (!!geo.flipH !== !!geo.flipV ? -d : d) + 4) % 4;
  const sw = geo.aspect.split(':').reverse().join(':');
  if (ASPECTS.some(x => x[0] === sw)) geo.aspect = sw;
}
// a mirror image of the photo as it is seen, across ('h') or down ('v'), with its crop, angle and perspective
export function flipGeo(geo, axis) {
  const v = axis === 'v',
    k = v ? 1 : 0;
  if (v) geo.flipV = !geo.flipV;
  else geo.flipH = !geo.flipH;
  geo.crop[k] = 1 - geo.crop[k] - geo.crop[k + 2];
  geo.angle = -geo.angle;
  if (v) geo.perspV = -geo.perspV;
  else geo.perspH = -geo.perspH;
}
// shrink a crop about its centre until it sits inside the picture
export function fitCrop(img, geo, base) {
  if (cropInside(img, geo, base)) return base.slice();
  const cx = base[0] + base[2] / 2,
    cy = base[1] + base[3] / 2;
  let lo = 0.02,
    hi = 1;
  for (let i = 0; i < 22; i++) {
    const k = (lo + hi) / 2;
    const c = [cx - (base[2] * k) / 2, cy - (base[3] * k) / 2, base[2] * k, base[3] * k];
    if (cropInside(img, geo, c)) lo = k;
    else hi = k;
  }
  return [cx - (base[2] * lo) / 2, cy - (base[3] * lo) / 2, base[2] * lo, base[3] * lo];
}
export const ASPECTS = [
  ['orig', 'Original'],
  ['free', 'Free'],
  ['1:1', '1:1'],
  ['4:5', '4:5'],
  ['5:4', '5:4'],
  ['3:2', '3:2'],
  ['2:3', '2:3'],
  ['16:9', '16:9'],
  ['9:16', '9:16'],
];
export function aspectValue(img, geo) {
  // desired crop width/height in pixels, or 0 for free
  const a = geo.aspect;
  if (a === 'free') return 0;
  const [fw, fh] = frameSize(img, geo);
  if (a === 'orig') return fw / fh;
  const [x, y] = a.split(':').map(Number);
  return x / y;
}

// ---- mask groups: a mask, then the masks combined with it (op add, sub or int) -------------------------------------
// where the group that starts at i ends (the index after its last mask); i + 1 for a mask that is combined with another
export function maskGroupEnd(masks, i) {
  let e = i + 1;
  if (i > 0 && masks[i].op) return e;
  while (e < masks.length && masks[e].op) e++;
  return e;
}
// take mask i out, and with a group's first mask the masks combined with it, which would otherwise join the group above.
// Returns where the selection goes: it stays on its mask, or moves to the one that takes a deleted mask's place
export function removeMask(masks, i, sel) {
  const n = maskGroupEnd(masks, i) - i;
  masks.splice(i, n);
  return sel < i ? sel : Math.min(sel < i + n ? i : sel - n, masks.length - 1);
}

// "Make transparent": does mask i make what its group selects transparent. The first mask of a group that belongs to no
// layer carries it (cut), and it stops with the mask hidden
export const isCut = (masks, i) => {
  const m = masks[i];
  return !!(m && m.cut && m.on && m.layer == null && !(i > 0 && m.op) && i < MAXM);
};
// the Background's own settings (P.bg), locked or not: do they change the photo at all, and do they let what is behind it through
export const bgActs = P => !!P.bg && (bgClear(P) || !!(P.bg.exposure || P.bg.contrast || P.bg.saturation));
const bgClear = P => !!P.bg && (!P.bg.on || P.bg.opacity < 100);
// does the recipe make part of the photo transparent (it needs the GPU: without WebGL2 there are no masks)
export const cutsOut = P => !!hooks.GL && (bgClear(P) || P.masks.some((m, i) => isCut(P.masks, i)));
// will the photo with this recipe be transparent anywhere: a transparent original, or a mask that makes it so. A frame
// that is already rendered says so itself (pipe.clear)
export const isClear = (img, P) => !!img.alphaTex || cutsOut(P);

const isRaster = m => m && (m.type === 'brush' || m.type === 'sky' || m.type === 'subject');
// a mask that fits one photo only: its pixels, or the layer it shapes, belong to that photo
const isOwnMask = m => isRaster(m) || m.layer != null;
function maskGroups(masks) {
  const out = [];
  for (let i = 0, e; i < masks.length; i = e) out.push(masks.slice(i, (e = maskGroupEnd(masks, i))));
  return out;
}
// Paste and Sync: the masks a photo has after taking those of another. Groups stay whole, as part of one selects something else:
// the photo keeps each group with a mask of its own in it, the rest give way to copies of the source's groups that have none.
// A copied group that would pass MAXM, or AREA_ALL_PTS, is left out. The kept masks are the same objects, so a selection can follow them
export function mergeMasks(masks, from) {
  const out = maskGroups(masks)
    .filter(g => g.some(isOwnMask))
    .flat();
  let room = AREA_ALL_PTS - areaPts(out);
  for (const g of maskGroups(from)) {
    if (g.some(isOwnMask) || out.length + g.length > MAXM || areaPts(g) > room) continue;
    room -= areaPts(g);
    const c = JSON.parse(JSON.stringify(g));
    delete c[0].op; // a list's first mask starts a group even when marked as combined; here it would join the group above
    for (const m of c) m.id = state.maskSeq++;
    out.push(...c);
  }
  return out;
}
// how many pixels of the photo one pixel of the render takes, in the middle of the frame
function srcPerOut(img, geo, o, M) {
  const [ow, oh] = outSize(img, geo, o.full),
    [x, y] = m3ap(M, 0.5, 0.5),
    z = M[6] * 0.5 + M[7] * 0.5 + M[8],
    d = (r, c) => (M[r * 3 + c] - [x, y][r] * M[6 + c]) / z,
    area = Math.abs(d(0, 0) * d(1, 1) - d(0, 1) * d(1, 0)) * img.w * img.h; // of the photo, under the frame
  return Math.sqrt(Math.max(area, 1e-9) / (ow * oh)) / (o.scale || 1);
}
// ---- uniforms for one render ------------------------------------------------------
// o: {full (ignore crop), sel (mask index for overlay), scale, outSharp, seed}
export function buildUniforms(img, P, o) {
  const e = effective(P),
    L = e._look,
    a = e._a,
    u = {};
  const geo = P.geo;
  let srcPx = 1;
  {
    let GM = geoMatrix(img, geo, o.full);
    srcPx = srcPerOut(img, geo, o, GM); // of the whole frame, so that every tile of an export is drawn alike
    if (o.tile) GM = m3mul(GM, [o.tile[2], 0, o.tile[0], 0, o.tile[3], o.tile[1], 0, 0, 1]);
    u.H = m3gl(GM);
  }
  const [ow, oh] = outSize(img, geo, o.full);
  u.fullW = ow;
  u.fullH = oh;
  u.scale = o.scale;
  u.srcAspect = img.w / img.h;
  u.srcH = img.h;
  u.alphaTex = (hooks.GL && img.alphaTex) || null;
  u.ca = (e.ca / 100) * 0.014;
  u.nr = [e.nr / 100, e.nrColor / 100];
  u.deband = (e.deband || 0) / 100;
  u.mot = (e.mottle || 0) / 100;
  u.moire = (e.moire || 0) / 100;
  // the photo's own tone and opacity (FS_CUT). The tone of a transparent original needs its colours whole, as a cut does
  u.bg = hooks.GL && P.bg && bgActs(P) ? { opac: P.bg.on ? P.bg.opacity / 100 : 0, tone: [P.bg.exposure, P.bg.contrast / 100, P.bg.saturation / 100] } : null;
  u.cut = cutsOut(P) || !!(u.bg && u.alphaTex);
  u.moLocal = P.masks.some(m => m.on && m.adj && m.adj.moire > 0);
  u.light = [e.exposure, e.contrast / 100, e.highlights / 100, e.shadows / 100];
  u.wb = wbGain(e.temp / 100, e.tint / 100);
  u.detail = [(e.texture / 100) * 0.9, (e.clarity / 100) * 0.8, e.dehaze / 100, (e.sharpen / 100) * 1.5];
  u.sharpRadius = e.sharpRadius;
  u.sharpMask = (e.sharpMask / 100) * 0.5;
  u.sharpDetail = (e.sharpDetail == null ? 25 : e.sharpDetail) / 100;
  // the radius is in pixels of the original photo, so it has its true size in a full-resolution export
  u.sharpSig = Math.max(0.5, e.sharpRadius * o.scale * (img.w / Math.max(1, img.origW || img.w)) * (o.srcScale || 1));
  u.sharpOn = e.sharpen > 0 || P.masks.some(m => m.on !== false && m.adj && m.adj.sharpen);
  u.lens = [(e.lensDist || 0) / 100, (e.lensVig || 0) / 100, (e.defringeP || 0) / 100, (e.defringeG || 0) / 100];
  u.tile = o.tile || null;
  u.longPx = o.longPx || 0;
  u.hasTrans = !!(img.trans && hooks.GL && hooks.E.transFor === img.id + ':' + img.trans.k);
  u.air = img.stats ? img.stats.air : [0.9, 0.9, 0.9];
  u.sat = e.saturation / 100;
  u.vib = e.vibrance / 100;
  u.hsl = new Float32Array(24);
  {
    const Lh = e._a > 0 && e._look.hsl;
    P.hsl.forEach((b, i) => {
      for (let j = 0; j < 3; j++) u.hsl[i * 3 + j] = clamp(b[j] + (Lh ? Lh[i][j] * e._a : 0), -100, 100) / 100;
    });
  }
  const gz = z => {
    const h = (z[0] * Math.PI) / 180,
      s = (z[1] / 100) * 0.085;
    return [s * Math.cos(h), s * Math.sin(h), z[2] / 100];
  };
  u.grS = gz(P.grade.sh);
  u.grM = gz(P.grade.mid);
  u.grH = gz(P.grade.hi);
  u.grBlend = P.grade.blend / 100;
  u.grBal = P.grade.balance / 100;
  u.lookM = m3gl(L.mtx || I3);
  u.lookAmt = a;
  u.lookMono = L.mono ? [L.mono[0], L.mono[1], L.mono[2], 1] : [0, 0, 0, 0];
  u.lookSat = L.sat || 0;
  {
    const t = lookTone(L);
    u.lookTS = t[0];
    u.lookTH = t[1];
    u.lookTM = t[2];
  }
  u.vig = [e.vignette / 100, 0.15 + (e.vigMid / 100) * 0.7, e.vigRound / 100, 0.04 + (e.vigFeather / 100) * 0.5];
  u.grain = [e.grain / 100, 0.7 + (e.grainSize / 100) * 2.8, e.grainRough / 100];
  u.halation = e.halation / 100;
  u.bloom = e.bloom / 100;
  u.dust = [e.dust / 100, 0, e.scratches / 100, 0];
  u.leak = [e.leak / 100, e.leakType, (e.leakRot * Math.PI) / 180, e.leakMode];
  u.fxSeed = e.fxSeed;
  u.diffuse = e.diffuse / 100;
  u.glowFx = e.glow / 100;
  u.tilt = [e.tilt / 100, e.tiltPos / 100, 0.04 + (e.tiltWidth / 100) * 0.6, (e.tiltAngle * Math.PI) / 180];
  u.motion = [e.motion / 100, (e.motionAngle * Math.PI) / 180];
  u.outSharp = o.outSharp || 0;
  u.seed = o.seed || 0;
  const n = Math.min(MAXM, P.masks.length);
  u.MA = new Float32Array(MAXM * 4);
  u.MB = new Float32Array(MAXM * 4);
  u.MC = new Float32Array(MAXM * 4);
  u.M1 = new Float32Array(MAXM * 4);
  u.M2 = new Float32Array(MAXM * 4);
  u.M3 = new Float32Array(MAXM * 4);
  u.M4 = new Float32Array(MAXM * 4);
  u.M5 = new Float32Array(MAXM * 4);
  u.nm = n;
  u.areas = []; // the drawn selections in use, each in its own layer of the pipe's drawings (js/gpu/area.js)
  u.sel = o.sel == null ? -1 : o.sel;
  let headOff = false; // the group's first mask is hidden: its adjustments are the group's, so the whole group is off
  for (let i = 0; i < n; i++) {
    const m = P.masks[i],
      k = i * 4,
      op = i > 0 ? { add: 1, sub: 2, int: 3 }[m.op] || 0 : 0,
      raster = m.type === 'brush' || m.type === 'sky' || m.type === 'subject';
    const ty = raster ? 1 : m.type === 'linear' ? 2 : m.type === 'radial' ? 3 : m.type === 'lum' ? 4 : m.type === 'area' ? 6 : 5;
    if (!op) headOff = !m.on;
    const dead = !m.on || headOff || (raster && (!m.raster || o.noRaster));
    u.MA.set([dead ? 0 : ty, i, m.invert ? 1 : 0, m.opacity / 100], k);
    if (dead) {
      u.MA[k + 2] = 0;
      u.MA[k + 3] = 0;
    }
    if (ty === 2) u.MB.set([m.p0[0], m.p0[1], m.p1[0], m.p1[1]], k);
    else if (ty === 3) {
      u.MB.set([m.c[0], m.c[1], m.r[0], m.r[1]], k);
      u.MC.set([(m.rot * Math.PI) / 180, m.feather / 100, 0, 0], k);
    } else if (ty === 4) u.MB.set([m.lo / 100, m.hi / 100, 0.01 + (m.smooth / 100) * 0.3, 0], k);
    else if (ty === 5) {
      u.MB.set([m.lab[0], m.lab[1], m.lab[2], 0], k);
      u.MC.set([0.03 + (m.tol / 100) * 0.3, 0, 0, 0], k);
    } else if (ty === 6 && !dead) {
      u.MA[k + 1] = u.areas.length;
      u.areas.push({ parts: m.parts, reach: (m.feather / 1000) * Math.max(img.w, img.h), px: srcPx, size: [img.w, img.h] }); // in the photo's pixels
    }
    const A = m.layer != null ? ZERO_ADJ : m.adj; // a layer's mask shapes the layer (js/layers.js), not the develop
    u.M1.set([A.exposure, A.contrast / 100, A.highlights / 100, A.shadows / 100], k);
    u.M2.set([A.temp / 100, A.tint / 100, A.saturation / 100, (A.clarity / 100) * 0.8], k);
    u.M3.set([A.dehaze / 100, (A.sharpen / 100) * 1.5, Math.max(0, A.blur || 0) / 100, (A.texture || 0) / 100], k);
    u.M4.set([(A.whites || 0) / 100, (A.blacks || 0) / 100, (A.hue || 0) / 100, Math.max(0, A.noise || 0) / 100], k);
    u.M5.set([Math.max(0, A.moire || 0) / 100, isCut(P.masks, i) ? 1 : 0, 0, 0], k);
    u.MC[k + 3] = op && !m.on ? 1 : op; // a hidden mask adds nothing; as an intersection its 0 would empty the group
  }
  const sp = P.spots || [];
  u.ns = Math.min(MAX_SPOTS, sp.length);
  u.SP = new Float32Array(MAX_SPOTS * 4);
  u.SS = new Float32Array(MAX_SPOTS * 4);
  for (let i = 0; i < u.ns; i++) {
    u.SP.set([sp[i].x, sp[i].y, sp[i].r, sp[i].c ? 1 : sp[i].g], i * 4);
    u.SS.set([sp[i].dx, sp[i].dy, sp[i].c ? 1 : 0, 0], i * 4);
  }
  u.layers =
    hooks.GL && P.layers && P.layers.length
      ? VL.uniforms(P.layers, P.masks, u.srcAspect, o.layerTex || (L => hooks.layerTex(L, img)), m => !(isRaster(m) && (!m.raster || o.noRaster)))
      : [];
  u._e = e;
  return u;
}

// ---- image statistics on the small sRGB proxy -----------------------------------
export function computeStats(px, w, h) {
  const n = w * h,
    hist = new Uint32Array(256);
  let sr = 0,
    sg = 0,
    sb = 0,
    sc = 0,
    nr = 0,
    ng = 0,
    nb = 0,
    nn = 0,
    nsky = 0,
    clip = 0;
  const dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = px[i * 4],
      g = px[i * 4 + 1],
      b = px[i * 4 + 2];
    const y = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    hist[y]++;
    dark[i] = Math.min(r, g, b);
    const lr = toLin(r / 255),
      lg = toLin(g / 255),
      lb = toLin(b / 255);
    sr += lr;
    sg += lg;
    sb += lb;
    const lab = oklab(lr, lg, lb),
      C = Math.hypot(lab[1], lab[2]);
    sc += C;
    // white balance evidence: only nearly grey pixels, mid tones, and never skin (skin is low chroma, warm and wrong to neutralise)
    if (C < 0.042 && y > 45 && y < 236) {
      let hd = (Math.atan2(lab[2], lab[1]) * 180) / Math.PI;
      if (hd < 0) hd += 360;
      const skin = C > 0.016 && hd > 18 && hd < 88;
      if (!skin) {
        const w = 1 - C / 0.042;
        nr += invFilm(lr) * w;
        ng += invFilm(lg) * w;
        nb += invFilm(lb) * w;
        nn += w;
        if (i < n / 2 && lb > lr * 1.06) nsky += w;
      }
    }
    if (y >= 250) clip++;
  }
  const pct = p => {
    let acc = 0,
      t = n * p;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= t) return i / 255;
    }
    return 1;
  };
  // airlight: mean colour of the haziest 0.5% (highest dark channel)
  const dh = new Uint32Array(256);
  for (let i = 0; i < n; i++) dh[dark[i]]++;
  let thr = 255,
    acc = 0;
  for (; thr > 0; thr--) {
    acc += dh[thr];
    if (acc > n * 0.005) break;
  }
  let ar = 0,
    ag = 0,
    ab = 0,
    an = 0;
  for (let i = 0; i < n; i++) {
    if (dark[i] >= thr) {
      ar += toLin(px[i * 4] / 255);
      ag += toLin(px[i * 4 + 1] / 255);
      ab += toLin(px[i * 4 + 2] / 255);
      an++;
    }
  }
  const air = an ? [ar / an, ag / an, ab / an].map(v => clamp(v, 0.35, 1)) : [0.9, 0.9, 0.9];
  let lo = 0,
    hi = 0;
  for (let i = 0; i < 40; i++) lo += hist[i];
  for (let i = 216; i < 256; i++) hi += hist[i];
  let dmed = 0;
  acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += dh[i];
    if (acc >= n * 0.3) {
      dmed = i / 255;
      break;
    }
  }
  return {
    p01: pct(0.01),
    p10: pct(0.1),
    p50: pct(0.5),
    p90: pct(0.9),
    p99: pct(0.99),
    mean: [sr / n, sg / n, sb / n],
    chroma: sc / n,
    neutral: nn > n * 0.035 ? [nr / nn, ng / nn, nb / nn] : null,
    neutralFrac: nn / n,
    neutralSky: nn ? nsky / nn : 0,
    fracClip: clip / n,
    pCap: clip / n < 0.02 ? pct(Math.max(0.9, 0.985 - clip / n)) : pct(0.99),
    air,
    fracLo: lo / n,
    fracHi: hi / n,
    darkLow: dmed,
    hist,
  };
}
// Full-resolution tails for Auto. The 320 px proxy averages a small blown highlight (a reflection, a lamp) or a
// small crushed black into its neighbours, so the proxy's brightest and darkest 1% and its clipped fraction can be
// wrong. Read once from the full source when Auto first needs them, then cached until the source changes.
export const statsImg = new WeakMap(),
  tailCache = new WeakMap();
// Noise, measured on the full image (shrinking averages it away): Immerkær's 3x3 Laplacian estimator, robust (median)
// form, on 64 tiles spread over the frame, using only the flatter half of the pixels so edges and texture do not count.
// Returns the noise sigma in 8-bit levels for brightness and for colour, or null.
function noiseEst(px, w, h) {
  const T = Math.min(128, Math.floor(w / 8), Math.floor(h / 8));
  if (T < 16) return null;
  const N = T * T,
    Y = new Float32Array(N),
    U = new Float32Array(N),
    V = new Float32Array(N);
  const M = 64 * (T - 4) * (T - 4),
    G = new Float32Array(M),
    CY = new Float32Array(M),
    CC = new Float32Array(M);
  let m = 0;
  const lp = (A, i) => A[i - T - 1] - 2 * A[i - T] + A[i - T + 1] - 2 * A[i - 1] + 4 * A[i] - 2 * A[i + 1] + A[i + T - 1] - 2 * A[i + T] + A[i + T + 1];
  const mean = j => (Y[j - T - 1] + Y[j - T] + Y[j - T + 1] + Y[j - 1] + Y[j] + Y[j + 1] + Y[j + T - 1] + Y[j + T] + Y[j + T + 1]) / 9;
  for (let ty = 0; ty < 8; ty++)
    for (let tx = 0; tx < 8; tx++) {
      const x0 = clamp(Math.floor(((tx + 0.5) * w) / 8 - T / 2), 0, w - T),
        y0 = clamp(Math.floor(((ty + 0.5) * h) / 8 - T / 2), 0, h - T);
      for (let y = 0; y < T; y++)
        for (let x = 0; x < T; x++) {
          const k = ((y0 + y) * w + x0 + x) * 4,
            r = px[k],
            g = px[k + 1],
            b = px[k + 2],
            l = 0.2126 * r + 0.7152 * g + 0.0722 * b,
            i = y * T + x;
          Y[i] = l;
          U[i] = r - l;
          V[i] = b - l;
        }
      for (let y = 2; y < T - 2; y++)
        for (let x = 2; x < T - 2; x++) {
          const i = y * T + x;
          // structure from a difference of 3x3 means two pixels apart, so the flatness test does not pick out the quiet noise
          G[m] = Y[i] < 10 || Y[i] > 245 ? 1e9 : Math.abs(mean(i + 2) - mean(i - 2)) + Math.abs(mean(i + 2 * T) - mean(i - 2 * T));
          CY[m] = Math.abs(lp(Y, i));
          const a = lp(U, i),
            c = lp(V, i);
          CC[m] = Math.sqrt((a * a + c * c) / 2);
          m++;
        }
    }
  const gh = new Uint32Array(1024);
  let cnt = 0;
  for (let i = 0; i < m; i++)
    if (G[i] < 1e8) {
      gh[Math.min(1023, (G[i] * 4) | 0)]++;
      cnt++;
    }
  if (cnt < 2000) return null;
  let acc = 0,
    thr = 0;
  for (; thr < 1023; thr++) {
    acc += gh[thr];
    if (acc >= cnt * 0.5) break;
  }
  const hy = new Uint32Array(2048),
    hc = new Uint32Array(2048);
  let k2 = 0;
  for (let i = 0; i < m; i++)
    if (G[i] < (thr + 1) / 4) {
      hy[Math.min(2047, (CY[i] * 8) | 0)]++;
      hc[Math.min(2047, (CC[i] * 8) | 0)]++;
      k2++;
    }
  const med = hh => {
    let a = 0;
    for (let j = 0; j < 2048; j++) {
      a += hh[j];
      if (a >= k2 / 2) return (j + 0.5) / 8;
    }
    return 256;
  };
  const K = 1 / (0.6745 * 6);
  return { y: med(hy) * K, c: med(hc) * K };
}
// Colour blotches: the wide, soft purple and green patches a camera leaves after its own noise reduction and JPEG
// compression. Pixel-to-pixel noise measures miss them, so this looks at colour at the blotch scale instead: chroma
// band-passed between about 0.4% and 1.2% of the long edge (on a copy near 1024 px), in the flattest 40% of the frame
// so real colour edges do not count. Returns the median blotch strength in 8-bit levels, or null.
function blotchEst(px, w, h) {
  const f = Math.max(1, Math.round(Math.max(w, h) / 1024)),
    sw = Math.floor(w / f),
    sh = Math.floor(h / f);
  if (sw < 64 || sh < 64) return null;
  const n = sw * sh,
    Y = new Float32Array(n),
    U = new Float32Array(n),
    V = new Float32Array(n),
    YY = new Float32Array(n),
    k = 1 / (f * f);
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      let r = 0,
        g = 0,
        b = 0;
      for (let j = 0; j < f; j++) {
        let q = ((y * f + j) * w + x * f) * 4;
        for (let i = 0; i < f; i++, q += 4) {
          r += px[q];
          g += px[q + 1];
          b += px[q + 2];
        }
      }
      r *= k;
      g *= k;
      b *= k;
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b,
        o = y * sw + x;
      Y[o] = l;
      YY[o] = l * l;
      U[o] = r - l;
      V[o] = b - l;
    }
  const L = Math.max(sw, sh),
    r1 = Math.max(1, Math.round(L * 0.004)),
    r2 = Math.max(2, Math.round(L * 0.012));
  const u1 = boxBlur(U, sw, sh, r1),
    u2 = boxBlur(U, sw, sh, r2),
    v1 = boxBlur(V, sw, sh, r1),
    v2 = boxBlur(V, sw, sh, r2),
    my = boxBlur(Y, sw, sh, r2),
    myy = boxBlur(YY, sw, sh, r2);
  const sd = new Float32Array(n),
    ok = new Uint8Array(n),
    sh2 = new Uint32Array(512);
  let cnt = 0;
  for (let i = 0; i < n; i++)
    if (my[i] > 12 && my[i] < 235) {
      ok[i] = 1;
      sd[i] = Math.sqrt(Math.max(0, myy[i] - my[i] * my[i]));
      sh2[Math.min(511, (sd[i] * 8) | 0)]++;
      cnt++;
    }
  if (cnt < 1000) return null;
  let acc = 0,
    t = 0;
  for (; t < 511; t++) {
    acc += sh2[t];
    if (acc >= cnt * 0.4) break;
  }
  const lim = (t + 1) / 8,
    mh = new Uint32Array(1024);
  let m = 0;
  for (let i = 0; i < n; i++)
    if (ok[i] && sd[i] < lim) {
      const a = u1[i] - u2[i],
        b = v1[i] - v2[i];
      mh[Math.min(1023, (Math.sqrt(a * a + b * b) * 64) | 0)]++;
      m++;
    }
  if (m < 500) return null;
  let a2 = 0;
  for (let j = 0; j < 1024; j++) {
    a2 += mh[j];
    if (a2 >= m / 2) return (j + 0.5) / 64;
  }
  return 16;
}
// the 8-pixel JPEG grid in a source w px wide (the working copy, or the original in a full-size export) of a photo saved at
// origW: B, the size of a block in the source's own pixels; blocks, false when it was shrunk so far that they are gone; and k,
// the scale of the rings and halos
export function blockScale(w, origW) {
  const B = (8 * w) / (origW || w);
  return { B, blocks: B >= 4, k: clamp(B / 8, 0.5, 1) };
}
// JPEG blockiness: the average brightness step across the 8-pixel grid against the steps inside the blocks, in flat-ish
// places. About 1.0 for a photo without visible blocks; 1.4 and up for a heavily compressed JPEG. Null without enough data.
function blockEst(px, w, h) {
  const sH = new Float64Array(8),
    nH = new Float64Array(8),
    sV = new Float64Array(8),
    nV = new Float64Array(8);
  const Y = k => 0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2];
  for (let y = 0; y < h; y += 2) {
    let k = y * w * 4,
      a = Y(k);
    for (let x = 0; x < w - 1; x++) {
      const b = Y(k + 4),
        d = Math.abs(b - a);
      if (d < 12) {
        sH[x & 7] += d;
        nH[x & 7]++;
      }
      a = b;
      k += 4;
    }
  }
  for (let y = 0; y < h - 1; y++)
    for (let x = 0; x < w; x += 2) {
      const k = (y * w + x) * 4,
        d = Math.abs(Y(k + w * 4) - Y(k));
      if (d < 12) {
        sV[y & 7] += d;
        nV[y & 7]++;
      }
    }
  const r = (s, n) => {
    if (n[7] < 500) return null;
    let o = 0,
      c = 0;
    for (let i = 0; i < 7; i++)
      if (n[i]) {
        o += s[i] / n[i];
        c++;
      }
    return c ? s[7] / n[7] / Math.max(1e-3, o / c) : null;
  };
  const a = r(sH, nH),
    b = r(sV, nV);
  return a == null || b == null ? null : (a + b) / 2;
}
// Impulse (salt-and-pepper) noise, on a sparse grid. r: the share of pixels that stand alone in some channel, with no
// 3x3 neighbour within 12 levels and far (5 robust sigmas, at least 40 levels) from the neighbours' median: about 0 to
// 0.05% on a clean photo, 0.2% and up with real impulse noise. Impulse noise is as often dark as bright, while spray,
// stars, glints and hot pixels are bright only, so r counts the rarer sign twice. It saturates near 7% because dense
// noise has noisy neighbours, so x adds the share of pure black or white pixels with at most 3 of 8 neighbours alike
// (a clipped sky or shadow has most of them alike): about the salt-and-pepper density. Null without enough data.
function impulseEst(px, w, h) {
  if (w < 16 || h < 16) return null;
  const st = Math.max(1, Math.round(Math.sqrt((w * h) / 1.5e6))),
    v = new Int32Array(8),
    d = new Float64Array(8),
    w4 = w * 4;
  const OFF = [-w4 - 4, -w4, -w4 + 4, -4, 4, w4 - 4, w4, w4 + 4];
  let n = 0,
    hi = 0,
    lo = 0,
    ext = 0;
  for (let y = 1; y < h - 1; y += st)
    for (let x = 1 + (y % st); x < w - 1; x += st) {
      const k = (y * w + x) * 4;
      n++;
      let hit = 0,
        ex = false;
      for (let c = 0; c < 3; c++) {
        const cv = px[k + c];
        let near = false,
          same = 0;
        if (cv === 0 || cv === 255) {
          for (let j = 0; j < 8; j++) if (px[k + OFF[j] + c] === cv) same++;
          if (same <= 3) ex = true;
        }
        if (hit) continue;
        for (let j = 0; j < 8; j++) {
          const t = px[k + OFF[j] + c] - cv;
          if (t <= 12 && t >= -12) {
            near = true;
            break;
          }
          v[j] = px[k + OFF[j] + c];
        }
        if (near) continue;
        v.sort();
        const md = (v[3] + v[4]) / 2;
        for (let j = 0; j < 8; j++) d[j] = Math.abs(v[j] - md);
        d.sort();
        if (Math.abs(cv - md) > Math.max(40, ((1.4826 * (d[3] + d[4])) / 2) * 5)) hit = cv > md ? 1 : -1;
      }
      if (hit > 0) hi++;
      else if (hit < 0) lo++;
      if (ex) ext++;
    }
  return n < 2000 ? null : { r: (2 * Math.min(hi, lo)) / n, x: ext / n }; // twice the rarer sign: spray, stars and glints are all bright
}
// Stripes (row and column offsets, fixed-pattern noise): each line's mean step against the two lines beside it, in
// flat places, measured separately in eight segments along the line. A real stripe runs the whole line, so the
// segments agree; image content and random noise do not, so each segment's product with the others' average estimates
// the stripe variance alone, and a texture in only part of the frame leaves the segments outside it near nil. The 8-line JPEG grid is taken out first. Returns the offset spread in 8-bit levels for rows and for
// columns ({ r, c }): about 0 to 0.2 on a clean photo, 1 and up for visible banding. Null without enough data.
function stripeEst(px, w, h) {
  if (w < 64 || h < 64) return null;
  const Y = k => 0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2];
  const S = 8,
    acc = (lines, along) => ({ lines, along, sum: new Float64Array(lines * S), cnt: new Float64Array(lines * S) });
  const add = (o, l, a, y0, y1, y2) => {
    if (y1 < 6 || y1 > 249 || Math.abs(y2 - y0) > 24) return;
    const d = y1 - (y0 + y2) / 2;
    if (d > 24 || d < -24) return;
    const i = l * S + Math.min(S - 1, ((a * S) / o.along) | 0);
    o.sum[i] += d;
    o.cnt[i]++;
  };
  const R = acc(h, w),
    C = acc(w, h),
    sx = Math.max(1, Math.round(w / 1024)),
    sy = Math.max(1, Math.round(h / 1024)),
    w4 = w * 4;
  for (let y = 1; y < h - 1; y++)
    for (let x = 0; x < w; x += sx) {
      const k = (y * w + x) * 4;
      add(R, y, x, Y(k - w4), Y(k), Y(k + w4));
    } // rows: every row, a sample along it
  for (let y = 0; y < h; y += sy) {
    let k = (y * w + 1) * 4,
      a = Y(k - 4),
      b = Y(k);
    for (let x = 1; x < w - 1; x++, k += 4) {
      const c = Y(k + 4);
      add(C, x, y, a, b, c);
      a = b;
      b = c;
    }
  } // columns, row by row
  const fin = o => {
    const { lines, sum, cnt } = o,
      m = new Float64Array(lines * S),
      ok = new Uint8Array(lines * S),
      ph = new Float64Array(8 * S),
      pn = new Float64Array(8 * S);
    for (let i = 0; i < lines * S; i++)
      if (cnt[i] >= 24) {
        ok[i] = 1;
        m[i] = sum[i] / cnt[i];
        const q = (((i / S) | 0) % 8) * S + (i % S);
        ph[q] += m[i];
        pn[q]++;
      }
    for (let i = 0; i < lines * S; i++)
      if (ok[i]) {
        const q = (((i / S) | 0) % 8) * S + (i % S);
        m[i] -= ph[q] / pn[q];
      }
    // each segment's agreement with the others' average: a stripe runs the whole line, so every segment agrees; a
    // texture (grass, a fence) fills only part of the frame, so the segments outside it do not. The second lowest counts
    // and line to line: offsets are independent from one line to the next, so a line's step d = o - (o1 + o2) / 2
    // has 1.5 times their variance and minus 1 times it with the next line's step; a soft texture (rows of a crop, a
    // fence in fog) changes smoothly between lines and fails that second test. The smaller of the two counts
    const oth = new Float64Array(lines),
      oh = new Uint8Array(lines),
      cv = [];
    for (let a = 0; a < S; a++) {
      let p0 = 0,
        n0 = 0,
        p1 = 0,
        n1 = 0;
      for (let l = 0; l < lines; l++) {
        let o = 0,
          no = 0;
        for (let b = 0; b < S; b++)
          if (b !== a && ok[l * S + b]) {
            o += m[l * S + b];
            no++;
          }
        oh[l] = no ? 1 : 0;
        oth[l] = no ? o / no : 0;
      }
      for (let l = 0; l < lines; l++) {
        const i = l * S + a;
        if (!ok[i]) continue;
        if (oh[l]) {
          p0 += m[i] * oth[l];
          n0++;
        }
        if (l + 1 < lines && oh[l + 1]) {
          p1 += m[i] * oth[l + 1];
          n1++;
        }
      }
      if (n0 >= 50 && n1 >= 50) cv.push(Math.min(p0 / n0 / 1.5, -p1 / n1));
    }
    if (cv.length < 3) return null;
    cv.sort((a, b) => a - b);
    return Math.sqrt(Math.max(0, cv[1]));
  };
  const r = fin(R),
    c = fin(C);
  return r == null && c == null ? null : { r: r || 0, c: c || 0 };
}
// a source the CPU clean-ups can read back as 8-bit sRGB and clean: an 8-bit one, or the float one of a 16-bit TIFF
// (display-referred, so its readback is the picture as shown); not a camera RAW's, whose float source keeps highlights
// above white for Highlights and Whites to bring back
export const cpuReadable = src => !!src && (!src.hdr || !!src.fmt);
function fullTails(st) {
  const img = statsImg.get(st);
  if (!img) return null;
  const key = hooks.GL ? img.src : img.bitmap;
  if (!key) return null;
  const c = tailCache.get(st);
  if (c && c.k === key) return c.t;
  let px, w, h;
  try {
    if (hooks.GL) {
      w = img.src.w;
      h = img.src.h || Math.round((img.src.w * img.h) / img.w);
      px = hooks.E.readSource(img.src, w, h);
    } else {
      w = img.bitmap.width;
      h = img.bitmap.height;
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      const x = ctx2d(cv, { willReadFrequently: true });
      x.drawImage(img.bitmap, 0, 0);
      px = x.getImageData(0, 0, w, h).data;
    }
  } catch (e) {
    return null;
  }
  if (!px || !w || !h || px.length < w * h * 4) return null;
  const n = w * h,
    hist = new Uint32Array(256);
  let clip = 0;
  for (let i = 0; i < n; i++) {
    const k = i * 4,
      y = Math.round(0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2]);
    hist[y]++;
    if (y >= 250) clip++;
  }
  const pct = p => {
    let acc = 0,
      t = n * p;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= t) return i / 255;
    }
    return 1;
  };
  const fc = clip / n;
  const t = { p01: pct(0.01), p99: pct(0.99), fracClip: fc, pCap: fc < 0.02 ? pct(Math.max(0.9, 0.985 - fc)) : pct(0.99) };
  Object.assign(t, printPeaks(hist, n));
  try {
    const ns = noiseEst(px, w, h);
    if (ns) {
      t.noiseY = ns.y;
      t.noiseC = ns.c;
    }
  } catch (e) {}
  try {
    const bl = blotchEst(px, w, h);
    if (bl != null) t.blotch = bl;
  } catch (e) {}
  try {
    if (!(img.src && img.src.hdr) && Math.abs((img.origW || img.w) - img.w) <= 1) {
      const bk = blockEst(px, w, h);
      if (bk != null) t.block = bk;
    }
  } catch (e) {} // the grid is only where it was saved: not after a resize, not in a RAW
  try {
    const im = impulseEst(px, w, h);
    if (im) {
      t.imp = im.r;
      t.impX = im.x;
    }
  } catch (e) {}
  if (hooks.GL && cpuReadable(img.src)) {
    const sc = hooks.screenFor(img, img.src, px, w, h);
    if (sc) t.screen = { pitch: sc.pitch, screens: sc.fund.length / 2, share: sc.share };
  }
  try {
    const sp = stripeEst(px, w, h);
    if (sp) {
      t.stripeR = sp.r;
      t.stripeC = sp.c;
    }
  } catch (e) {}
  if (img.exif && img.exif.iso) t.iso = img.exif.iso;
  if (img.exif && img.exif.raw) t.raw = true;
  tailCache.set(st, { k: key, t });
  return t;
}
// A print (a scanned page, magazine page, poster, a product on white): white paper and black ink are its full range,
// with no detail to recover in either, so Auto maps the paper to white and the ink to black instead of keeping the
// photo's highlight headroom. Seen as two narrow peaks, white and black. On test pages the paper peak is 0.63 to 1
// narrow and a dark ink peak (under 64) holds 63 to 89% of everything under 80. A photo as shot has a spread bright
// end (0.4 to 0.75), and one pushed a stop or two over piles its clipped sky or skin at 255 just as narrowly, but its
// darks spread: 11 to 47% of them sit at its darkest peak, so the ink decides. And the paper is the page: its peak outweighs the ink's (a dark frame or UI background with a clipped highlight is not a page). Returns the paper and ink levels to
// stretch to, or null for a photo
export function printRange(st) {
  const ft = fullTails(st);
  return printLevels(ft ? Object.assign({}, st, ft) : st);
}
// a print's two peaks in a 256-bin luminance histogram of n pixels. paper: the brightest peak (from 200 up), its share
// within 4 levels and how narrow it is (that share over the share within 12 levels). ink: the darkest peak (under 80),
// its share within 6 levels, and how much of everything under 80 that is. mid: the share from 64 to just under the paper
export function printPeaks(hist, n) {
  let m = 200;
  for (let i = 201; i < 256; i++) if (hist[i] > hist[m]) m = i;
  let a = 0,
    b = 0;
  for (let i = m - 12; i <= Math.min(255, m + 12); i++) {
    b += hist[i];
    if (i >= m - 4 && i <= m + 4) a += hist[i];
  }
  let k = 0;
  for (let i = 1; i < 80; i++) if (hist[i] > hist[k]) k = i;
  let d = 0,
    kp = 0,
    mid = 0;
  for (let i = 0; i < 80; i++) {
    d += hist[i];
    if (i >= k - 6 && i <= k + 6) kp += hist[i];
  }
  for (let i = 64; i < m - 24; i++) mid += hist[i];
  return { paperY: m / 255, paper: a / n, paperFlat: b ? a / b : 0, inkY: k / 255, ink: kp / n, inkFlat: d ? kp / d : 0, mid: mid / n };
}
export function printLevels(st) {
  if (st.paper == null || st.inkY == null) return null;
  const ok =
    st.paperY >= 0.82 &&
    st.paper >= 0.15 &&
    st.paperFlat >= 0.6 &&
    st.inkY <= 0.25 &&
    st.ink >= 0.03 &&
    st.inkFlat >= 0.55 &&
    st.mid <= 0.4 &&
    st.paper >= st.ink;
  // the peaks' centres, two levels in, so the paper's grain lands on white and the ink's on black
  return ok ? { white: Math.max(st.paperY - 2 / 255, 0.5), black: Math.min(st.inkY + 2 / 255, 0.3) } : null;
}
// Whites and Blacks for a print's levels (printLevels). They bend the display curve as y = x + a x^2 + b (1 - x)^2
// (a = whites / 400, 0 to 0.25; b = blacks / 400, -0.25 to 0): the a and b that put the paper at 1 and the ink at 0,
// with the other tone sliders at 0. Greyish ink needs more than Blacks has (with the paper near white, ink over about
// 0.17 cannot reach 0): Blacks then stops at its end and Whites is solved again with it there, so the paper still lands
// on white (and the same the other way, for a grey paper). black: whether the ink reaches black
export function printTone(pr) {
  const W = pr.white,
    K = pr.black,
    det = W * W * (1 - K) * (1 - K) - K * K * (1 - W) * (1 - W);
  let a = ((1 - W) * (1 - K) * (1 - K) + K * (1 - W) * (1 - W)) / det,
    b = (-K * W * W - K * K * (1 - W)) / det;
  if (b < -0.25) {
    b = -0.25;
    a = (1 - W - b * (1 - W) * (1 - W)) / (W * W);
  }
  if (a > 0.25) {
    a = 0.25;
    b = Math.max(-0.25, -(K + a * K * K) / ((1 - K) * (1 - K)));
  }
  const whites = Math.round(clamp(a * 400, 0, 100)),
    blacks = Math.round(clamp(b * 400, -100, 0));
  return { whites, blacks, black: K + (whites / 400) * K * K + (blacks / 400) * (1 - K) * (1 - K) <= 1.5 / 255 };
}
// Auto: a tone and colour starting point from the statistics alone
export function autoParams(st) {
  /** @type {Record<string, number>} */
  const o = {};
  {
    const ft = fullTails(st);
    if (ft) st = Object.assign({}, st, ft);
  } // the tails from the full image, the rest from the proxy
  const sh = (v, e) => toSRGB(film(invFilm(toLin(v)) * Math.pow(2, e)));
  // exposure: put the middle near 47%, but never push the brightest 1% past about 93% (a window, a sky)
  // a veiled (hazy) frame is bright because of the veil: dehaze and blacks fix it, exposure should barely drop
  const hazy = st.p90 - st.p10 < 0.42 && st.darkLow > 0.24;
  let ev = clamp(Math.log2(toLin(0.47) / Math.max(1e-3, toLin(st.p50))) * 0.6, hazy ? -0.2 : -1.5, 1.5);
  // the cap ignores a small clipped specular (the sun, a lamp): under 2% of the frame it uses the brightest tone below it
  const cap = st.pCap != null ? st.pCap : st.p99;
  for (let k = 0; k < 24 && ev > 0 && sh(cap, ev) > 0.93; k++) ev -= 0.05;
  // a bright frame whose highlights hold is high key by choice (a pale wall, snow, a white studio): pull it down only
  // as far as the brightest tones need, plus a touch, instead of dragging the middle to 47%
  if (ev < 0 && !hazy) {
    let need = 0;
    for (let k = 0; k < 30 && sh(cap, need) > 0.95; k++) need -= 0.05;
    ev = Math.max(ev, need - 0.15);
  }
  // a print: the photo rules (keep the brightest tones under 95%, recover highlights and shadows, soften a wide range)
  // would only grey the paper and lift the ink. Exposure stays at 0 so the tones reach Whites and Blacks unchanged
  const pr = printRange(st),
    print = !!pr;
  if (print) ev = 0;
  ev = Math.round(ev * 20) / 20;
  o.exposure = ev;
  const p99 = sh(st.p99, ev),
    p01 = sh(st.p01, ev),
    p10 = sh(st.p10, ev),
    p90 = sh(st.p90, ev);
  const lowKeyLift = Math.max(0, Math.log2(toLin(0.47) / Math.max(1e-3, toLin(st.p50))) * 0.6 - ev); // light the exposure could not give
  o.whites = Math.round(clamp(((0.955 - p99) / 0.25) * 70, -30, 40));
  o.blacks = Math.round(clamp((-(p01 - 0.025) / 0.25) * 80, hazy ? -18 : -30, 20)); // dehaze does the heavy lifting on a veiled frame; blacks never crush foliage
  o.highlights = Math.round(-clamp((p99 - 0.88) * 300 + st.fracHi * 160 + Math.max(0, ev) * 18, 0, 70));
  o.shadows = Math.round(clamp(st.fracLo * 80 + (0.2 - p10) * 110 + lowKeyLift * 40, 0, 65));
  o.contrast = Math.round(clamp((0.56 - (p90 - p10)) * 80, -5, 28));
  // Whites and Blacks put the paper on white and the ink on black (as far as they reach: printTone)
  if (print) {
    const tn = printTone(pr);
    o.whites = tn.whites;
    o.blacks = tn.blacks;
    o.highlights = 0;
    o.shadows = 0;
    o.contrast = 0;
  }
  o.vibrance = Math.round(clamp((0.075 - st.chroma) * 400, 0, 24));
  // dehaze only for a frame that is really flat and veiled: a lifted dark channel and a narrow tonal range
  const flat = st.p90 - st.p10 < 0.42 && st.darkLow > 0.24;
  o.dehaze = flat ? Math.round(clamp((st.darkLow - 0.22) * 150, 0, 30)) : 0;
  o.temp = 0;
  o.tint = 0;
  if (st.neutral) {
    const [R, G, B] = st.neutral,
      t = (Math.log2(B) - Math.log2(R)) / 1.2,
      ti = 2 * (Math.log2(G) - Math.log2(R) - 0.5 * t);
    const conf = clamp((st.neutralFrac - 0.035) / 0.12, 0.3, 1) * 0.85; // more grey evidence, more correction
    let T = t * 100 * conf,
      Ti = ti * 100 * conf;
    if (Math.hypot(T, Ti) < 2.5) T = Ti = 0; // dead zone: a neutral photo stays untouched
    if (st.neutralSky > 0.5 || (hazy && T > 0)) T = Ti = 0; // the grey evidence is blue haze or sky in the top half: that blue is the light, not a cast
    o.temp = Math.round(clamp(T, -40, 40));
    o.tint = Math.round(clamp(Ti, -25, 25));
  }
  // noise reduction, only when the full image shows real noise. Brightening (exposure, shadows) makes noise more
  // visible, so it counts; a low ISO says that apparent "noise" is more likely fine texture. Colour noise is removed
  // more firmly than brightness noise, which turns plastic when overdone.
  const lift = Math.pow(2, 0.45 * Math.max(0, ev)) * (1 + o.shadows / 250);
  if (st.noiseY != null) {
    let sy = st.noiseY * lift,
      sc = st.noiseC * lift;
    if (st.iso && st.iso <= 200) {
      sy *= 0.6;
      sc *= 0.7;
    }
    o.nr = sy < 1.6 ? 0 : Math.round(clamp((((2.5 * sy) / 255 - 0.012) / 0.1) * 100, 0, 45));
    o.nrColor = sc < 1.2 ? 0 : Math.round(clamp((sc - 1.2) * 14, 0, 60));
  }
  // wide colour blotches drive the same Colour slider (it runs the wide filter too); the stronger of the two wins.
  // A clean photo measures about 0.0 to 0.3, heavy fine noise about 0.5, a blotchy phone JPEG about 1.0
  if (st.blotch != null) {
    const nb = Math.round(clamp((st.blotch * lift - 0.45) * 70, 0, 60));
    o.nrColor = Math.max(o.nrColor || 0, nb);
  }
  // JPEG blocks: clean-up in proportion to how much stronger the steps on the 8-pixel grid are than those inside the blocks
  if (st.block != null) o.deblock = Math.round(clamp((st.block - 1.1) * 100, 0, 60));
  // impulse (salt and pepper): only when the photo really has it, since a clean photo measures about 0.02% isolated
  // pixels; dense noise (a fifth of the pixels and more) needs the 5x5 window, whose median outvotes noisy neighbours
  // a print's halftone screen is full of lone dots, so impulse noise is not looked for there (the tool is there by hand)
  // a halftone screen (a printed picture, scanned): descreen. Its dots also read as noise, specks and JPEG blocks, which
  // are not looked for then (the tools are there by hand)
  const screen = !!st.screen;
  if (screen) {
    o.descreen = 60;
    delete o.nr;
    delete o.nrColor;
    delete o.deblock;
  }
  if (!print && !screen && st.imp != null && st.imp >= 0.0015) {
    const D = Math.max(st.imp, st.imp > 0.01 ? st.impX : 0);
    o.impulse = D < 0.02 ? 45 : 55;
    o.impulseWin = D > 0.2 ? 5 : 3;
  }
  // stripes and banding: line offsets as they will look after the brightening; a clean photo measures under about 0.1
  // levels, banding starts to show near 0.5. Both directions when the weaker is at least 60% of the stronger
  if (st.stripeR != null) {
    const r = st.stripeR * lift,
      c = st.stripeC * lift,
      A = Math.max(r, c);
    if (A >= 0.5) {
      o.stripes = Math.round(clamp(25 + 20 * A, 30, 70));
      o.stripeDir = Math.min(r, c) >= 0.6 * A ? 0 : r > c ? 1 : 2;
    }
  }
  // a RAW file has had no sharpening in the camera: a modest capture sharpen, masked off the flat areas so noise stays put
  if (st.raw) {
    o.sharpen = 30;
    o.sharpMask = 25;
  }
  o.clarity = 0;
  o.texture = 0;
  return o;
}
// ---- automatic masks, computed on the proxy --------------------------------------
// second, tighter guided pass so the edge hugs the picture, then the user's feather
export function finishMask(Y, g, w, h, o) {
  const n = w * h,
    hard = new Float32Array(n);
  for (let i = 0; i < n; i++) hard[i] = g[i] > 0.5 ? 1 : 0;
  let q = guided(Y, hard, w, h, 2, 0.0002);
  for (let i = 0; i < n; i++) q[i] = clamp((q[i] - 0.15) / 0.7, 0, 1) * 0.6 + g[i] * 0.4;
  const f = (o && o.feather != null ? o.feather : 15) / 100,
    r = Math.round((f * w) / 36);
  if (r > 0) q = boxBlur(q, w, h, r);
  return q;
}
export function keepLargest(m, w, h) {
  // drop stray islands: keep the biggest connected blob (and any at least a third its size)
  const n = w * h,
    lab = new Int32Array(n),
    sizes = [0],
    q = new Int32Array(n);
  let L = 0;
  for (let s = 0; s < n; s++) {
    if (!m[s] || lab[s]) continue;
    L++;
    let qh = 0,
      qt = 0,
      c = 0;
    q[qt++] = s;
    lab[s] = L;
    while (qh < qt) {
      const i = q[qh++],
        x = i % w;
      c++;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
        if (j >= 0 && j < n && m[j] && !lab[j]) {
          lab[j] = L;
          q[qt++] = j;
        }
    }
    sizes.push(c);
  }
  const mx = Math.max.apply(null, sizes);
  for (let i = 0; i < n; i++) if (m[i] && sizes[lab[i]] < mx / 3) m[i] = 0;
}
export function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h),
    out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    const o = y * w;
    for (let x = -r; x <= r; x++) s += src[o + clamp(x, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[o + x] = s / (2 * r + 1);
      s += src[o + clamp(x + r + 1, 0, w - 1)] - src[o + clamp(x - r, 0, w - 1)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[clamp(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / (2 * r + 1);
      s += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x];
    }
  }
  return out;
}
// guided filter (He et al.): refine a rough mask so its edges follow the image's
export function guided(I, p, w, h, r, eps) {
  const n = w * h,
    Ip = new Float32Array(n),
    II = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    Ip[i] = I[i] * p[i];
    II[i] = I[i] * I[i];
  }
  const mI = boxBlur(I, w, h, r),
    mp = boxBlur(p, w, h, r),
    mIp = boxBlur(Ip, w, h, r),
    mII = boxBlur(II, w, h, r);
  const a = new Float32Array(n),
    b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = mII[i] - mI[i] * mI[i];
    a[i] = (mIp[i] - mI[i] * mp[i]) / (v + eps);
    b[i] = mp[i] - a[i] * mI[i];
  }
  const ma = boxBlur(a, w, h, r),
    mb = boxBlur(b, w, h, r),
    q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = clamp(ma[i] * I[i] + mb[i], 0, 1);
  return q;
}
export function proxyPlanes(img) {
  const { px, w, h } = img.proxy,
    n = w * h,
    Y = new Float32Array(n),
    A = new Float32Array(n),
    B = new Float32Array(n),
    L = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lab = oklab(toLin(px[i * 4] / 255), toLin(px[i * 4 + 1] / 255), toLin(px[i * 4 + 2] / 255));
    L[i] = lab[0];
    A[i] = lab[1];
    B[i] = lab[2];
    Y[i] = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255;
  }
  return { Y, L, A, B, w, h };
}
export function upsampleMask(q, w, h) {
  const out = new Uint8Array(MASK_RES * MASK_RES);
  for (let y = 0; y < MASK_RES; y++) {
    const fy = ((y + 0.5) / MASK_RES) * h - 0.5,
      y0 = clamp(Math.floor(fy), 0, h - 1),
      y1 = Math.min(h - 1, y0 + 1),
      ty = clamp(fy - y0, 0, 1);
    for (let x = 0; x < MASK_RES; x++) {
      const fx = ((x + 0.5) / MASK_RES) * w - 0.5,
        x0 = clamp(Math.floor(fx), 0, w - 1),
        x1 = Math.min(w - 1, x0 + 1),
        tx = clamp(fx - x0, 0, 1);
      const v = (q[y0 * w + x0] * (1 - tx) + q[y0 * w + x1] * tx) * (1 - ty) + (q[y1 * w + x0] * (1 - tx) + q[y1 * w + x1] * tx) * ty;
      out[y * MASK_RES + x] = Math.round(clamp(v, 0, 1) * 255);
    }
  }
  return out;
}
// Sky: grow from the top edge through smooth, similar-coloured, low-texture pixels
// Subject: colour contrast against the frame's border + centre prior + local sharpness. It always finds
// something: on a photo with no subject, that is whatever is not sky. scenery: it probably did, see isScenery()
export function subjectMask(img, o) {
  const { Y, L, A, B, w, h } = proxyPlanes(img),
    n = w * h;
  // three border colour clusters (k-means on the outer 8%)
  const bw = Math.max(2, Math.round(Math.min(w, h) * 0.08)),
    bs = [];
  // not the bottom edge, nor the sides below 0.6 of the height: a body usually runs off the frame there
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (y < bw || (y < h * 0.6 && (x < bw || x >= w - bw))) bs.push(y * w + x);
  let cen = [bs[0], bs[(bs.length / 3) | 0], bs[((2 * bs.length) / 3) | 0]].map(i => [L[i], A[i], B[i]]);
  for (let it = 0; it < 8; it++) {
    const acc = cen.map(() => [0, 0, 0, 0]);
    for (const i of bs) {
      let bk = 0,
        bd = 1e9;
      for (let k = 0; k < 3; k++) {
        const d = (L[i] - cen[k][0]) ** 2 + (A[i] - cen[k][1]) ** 2 * 4 + (B[i] - cen[k][2]) ** 2 * 4;
        if (d < bd) {
          bd = d;
          bk = k;
        }
      }
      acc[bk][0] += L[i];
      acc[bk][1] += A[i];
      acc[bk][2] += B[i];
      acc[bk][3]++;
    }
    cen = acc.map((a, k) => (a[3] ? [a[0] / a[3], a[1] / a[3], a[2] / a[3]] : cen[k]));
  }
  const grad = new Float32Array(n);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      grad[i] = Math.abs(Y[i + 1] - Y[i - 1]) + Math.abs(Y[i + w] - Y[i - w]);
    }
  const focus = boxBlur(grad, w, h, Math.max(3, Math.round(w / 40)));
  let fmax = 1e-6;
  for (let i = 0; i < n; i++) fmax = Math.max(fmax, focus[i]);
  const s = new Float32Array(n);
  let smax = 1e-6;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let bd = 1e9;
      for (let k = 0; k < 3; k++) bd = Math.min(bd, Math.sqrt((L[i] - cen[k][0]) ** 2 * 0.6 + (A[i] - cen[k][1]) ** 2 * 4 + (B[i] - cen[k][2]) ** 2 * 4));
      const dx = (x / w - 0.5) / 0.42,
        dy = (y / h - 0.55) / 0.5,
        prior = Math.exp(-(dx * dx + dy * dy) * 0.9);
      s[i] = (bd * 0.75 + (focus[i] / fmax) * 0.12) * (0.35 + 0.65 * prior) * (1 - 0.92 * clamp((Y[i] - 0.88) / 0.09, 0, 1));
      smax = Math.max(smax, s[i]);
    } // a blown window or sky is light, not a subject
  // Otsu threshold on the saliency
  const hs = new Float32Array(64);
  for (let i = 0; i < n; i++) hs[Math.min(63, ((s[i] / smax) * 64) | 0)]++;
  let best = 0,
    bt = 20,
    sumAll = 0;
  for (let i = 0; i < 64; i++) sumAll += i * hs[i];
  let wB = 0,
    sumB = 0;
  for (let t = 0; t < 64; t++) {
    wB += hs[t];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sumB += t * hs[t];
    const mB = sumB / wB,
      mF = (sumAll - sumB) / wF,
      v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) {
      best = v;
      bt = t;
    }
  }
  const thr = ((bt + 0.5) / 64) * smax * 0.9,
    bin = new Float32Array(n);
  for (let i = 0; i < n; i++) bin[i] = s[i] > thr ? 1 : 0;
  const sm = boxBlur(boxBlur(bin, w, h, 2), w, h, 2);
  for (let i = 0; i < n; i++) sm[i] = sm[i] > 0.45 ? 1 : 0;
  keepLargest(sm, w, h);
  if (!(o && o.raw)) subjectRefine(sm, { Y, L, A, B, w, h }, img);
  let g = guided(Y, boxBlur(sm, w, h, 1), w, h, Math.max(3, Math.round(w / 56)), 0.0006);
  for (let i = 0; i < n; i++) g[i] = clamp((g[i] - 0.3) / 0.4, 0, 1);
  g = finishMask(Y, g, w, h, o);
  let cover = 0,
    ys = 0;
  for (let i = 0; i < n; i++) {
    cover += g[i];
    ys += g[i] * Y[i];
  }
  return { raster: upsampleMask(g, w, h), cover: cover / n, ym: cover > 0 ? ys / cover : 0.5, scenery: isScenery(g, w, h) };
}
// Ground, a street or a wood runs off both sides of the frame; a person seldom does. The share of the height that the mask
// meets on its lesser side is 0.4 or more on Beach, Skyline and Waterfall (0.18 at the least with noise added) and 0 on the
// portraits. A group or a close-up can fill the frame too, so this is only a reason to say so, never to refuse the mask.
function isScenery(g, w, h) {
  let left = 0,
    right = 0;
  for (let y = 0; y < h; y++) {
    left += g[y * w + 2] > 0.5 ? 1 : 0;
    right += g[y * w + w - 3] > 0.5 ? 1 : 0;
  }
  return Math.min(left, right) > h * 0.1;
}
export const SCENERY = 'It reaches both sides of the photo, so it may be the scenery and not a subject.';
// The first guess above (colour against the border) misses whatever is coloured like the background: a pale face
// against a pale wall, a grey jacket that also runs off the frame's sides. A GrabCut-style pass mends it: colour models
// of the subject (the guess) and of the background (the top and the upper sides, which a subject seldom fills), and each
// pixel joins the model it is closer to, smoothed; then skin (faces, hands) joins the subject, the largest blob is kept
// and holes inside it (eyes, a mouth, a neck between hair and collar) are filled. sm: 0/1 on the proxy grid, changed in place.
function subjectRefine(sm, pl, img) {
  const { L, A, B, w, h } = pl,
    n = w * h,
    d2 = (i, c) => (L[i] - c[0]) ** 2 * 0.6 + (A[i] - c[1]) ** 2 * 4 + (B[i] - c[2]) ** 2 * 4;
  const kmeans = (idx, k) => {
    if (idx.length < k * 4) return null;
    let cen = Array.from({ length: k }, (_, j) => {
      const i = idx[Math.floor(((j + 0.5) / k) * idx.length)];
      return [L[i], A[i], B[i]];
    });
    for (let it = 0; it < 8; it++) {
      const acc = cen.map(() => [0, 0, 0, 0]);
      for (const i of idx) {
        let bk = 0,
          bd = 1e9;
        for (let j = 0; j < k; j++) {
          const d = d2(i, cen[j]);
          if (d < bd) {
            bd = d;
            bk = j;
          }
        }
        const a = acc[bk];
        a[0] += L[i];
        a[1] += A[i];
        a[2] += B[i];
        a[3]++;
      }
      cen = acc.map((a, j) => (a[3] ? [a[0] / a[3], a[1] / a[3], a[2] / a[3]] : cen[j]));
    }
    return cen;
  };
  const near = (i, cen) => {
    let bd = 1e9;
    for (const c of cen) bd = Math.min(bd, d2(i, c));
    return Math.sqrt(bd);
  };
  const bw = Math.max(2, Math.round(Math.min(w, h) * 0.06)),
    bgIdx = [];
  for (let y = 0; y < h * 0.6; y++) for (let x = 0; x < w; x++) if ((y < bw || x < bw || x >= w - bw) && !sm[y * w + x]) bgIdx.push(y * w + x);
  // the subject may only grow to about a tenth of the frame beyond the first guess
  const reach = boxBlur(boxBlur(sm, w, h, Math.max(2, Math.round(Math.max(w, h) / 20))), w, h, Math.max(2, Math.round(Math.max(w, h) / 20)));
  for (let i = 0; i < n; i += 3) if (reach[i] < 0.005) bgIdx.push(i); // and whatever lies well away from it
  const bgC = kmeans(bgIdx, 6);
  if (!bgC) return;
  const before = sm.slice();
  let cover0 = 0;
  for (let i = 0; i < n; i++) cover0 += sm[i];
  for (let pass = 0; pass < 2; pass++) {
    const fgIdx = [];
    for (let i = 0; i < n; i += 2) if (sm[i]) fgIdx.push(i);
    const fgC = kmeans(fgIdx, 6);
    if (!fgC) return;
    const p = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const f = near(i, fgC),
        b = near(i, bgC);
      p[i] = b / (f + b + 1e-6);
    }
    const ps = boxBlur(p, w, h, 2);
    for (let i = 0; i < n; i++) sm[i] = ps[i] > 0.5 && reach[i] > 0.02 ? 1 : 0;
  }
  // skin: the face and hands of a person, whatever the background
  const sk = skinMask(img).raster;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (reach[y * w + x] > 0.02 && sk[Math.floor(((y + 0.5) / h) * MASK_RES) * MASK_RES + Math.floor(((x + 0.5) / w) * MASK_RES)] > 127) sm[y * w + x] = 1;
  const cl = boxBlur(boxBlur(sm, w, h, 1), w, h, 1);
  for (let i = 0; i < n; i++) sm[i] = cl[i] > 0.5 ? 1 : 0;
  keepLargest(sm, w, h);
  // fill holes: background that cannot be reached from the frame's edges
  const seen = new Uint8Array(n),
    q = new Int32Array(n);
  let qt = 0;
  for (let x = 0; x < w; x++)
    for (const i of [x, (h - 1) * w + x])
      if (!sm[i] && !seen[i]) {
        seen[i] = 1;
        q[qt++] = i;
      }
  for (let y = 0; y < h; y++)
    for (const i of [y * w, y * w + w - 1])
      if (!sm[i] && !seen[i]) {
        seen[i] = 1;
        q[qt++] = i;
      }
  for (let qh = 0; qh < qt; qh++) {
    const i = q[qh],
      x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
      if (j >= 0 && j < n && !sm[j] && !seen[j]) {
        seen[j] = 1;
        q[qt++] = j;
      }
  }
  let cover = 0;
  for (let i = 0; i < n; i++) {
    if (!sm[i] && !seen[i]) sm[i] = 1;
    cover += sm[i];
  }
  // a refinement that swallows most of the frame has lost the subject: keep the first guess
  if (cover > n * 0.85 || cover < cover0 * 0.4) sm.set(before);
}
// ---- skin: warm, low-chroma, smooth tones, soft membership, then refined ----------------------------------------
export function skinMask(img) {
  const { Y, L, A, B, w, h } = proxyPlanes(img),
    n = w * h,
    s = new Float32Array(n);
  const tri = (v, a, b, c, d) => (v <= a || v >= d ? 0 : v < b ? (v - a) / (b - a) : v <= c ? 1 : (d - v) / (d - c));
  for (let i = 0; i < n; i++) {
    const C = Math.hypot(A[i], B[i]);
    let hd = (Math.atan2(B[i], A[i]) * 180) / Math.PI;
    if (hd < 0) hd += 360;
    s[i] = tri(hd, 28, 34, 50, 56) * tri(C, 0.025, 0.04, 0.1, 0.125) * tri(L[i], 0.5, 0.62, 0.92, 0.97);
  }
  // second pass: learn this person's skin from the surest pixels (a, b mean and spread), and keep what is close to it
  let sw = 0,
    ma = 0,
    mb = 0;
  for (let i = 0; i < n; i++)
    if (s[i] > 0.8) {
      sw += s[i];
      ma += A[i] * s[i];
      mb += B[i] * s[i];
    }
  if (sw > n * 0.002) {
    ma /= sw;
    mb /= sw;
    let vaa = 0,
      vab = 0,
      vbb = 0;
    for (let i = 0; i < n; i++)
      if (s[i] > 0.8) {
        const da = A[i] - ma,
          db = B[i] - mb;
        vaa += da * da * s[i];
        vab += da * db * s[i];
        vbb += db * db * s[i];
      }
    vaa = vaa / sw + 2e-5;
    vab /= sw;
    vbb = vbb / sw + 2e-5;
    const det = vaa * vbb - vab * vab,
      k2 = 2.4 * 2.4;
    for (let i = 0; i < n; i++) {
      if (!s[i]) continue;
      const da = A[i] - ma,
        db = B[i] - mb,
        d2 = (vbb * da * da - 2 * vab * da * db + vaa * db * db) / det;
      s[i] *= Math.exp((-0.5 * d2) / k2) > 0.35 ? 1 : 0;
    }
    __last.skinModel = { a: +ma.toFixed(3), b: +mb.toFixed(3), sa: +Math.sqrt(vaa).toFixed(4), sb: +Math.sqrt(vbb).toFixed(4) };
  }
  const sm = boxBlur(s, w, h, 1),
    bin = new Uint8Array(n);
  for (let i = 0; i < n; i++) bin[i] = sm[i] > 0.4 ? 1 : 0;
  // smooth areas only: skin has little fine texture at this scale
  const grad = new Float32Array(n);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      grad[i] = Math.abs(Y[i + 1] - Y[i - 1]) + Math.abs(Y[i + w] - Y[i - w]);
    }
  const tex = boxBlur(grad, w, h, 2);
  for (let i = 0; i < n; i++) if (tex[i] > 0.35) bin[i] = 0;
  // keep the blobs that matter (a face and hands): at least a sixth of the biggest, and not specks
  const lab = new Int32Array(n),
    sizes = [0],
    q = new Int32Array(n);
  let Ln = 0;
  for (let st = 0; st < n; st++) {
    if (!bin[st] || lab[st]) continue;
    Ln++;
    let qh = 0,
      qt = 0,
      c = 0;
    q[qt++] = st;
    lab[st] = Ln;
    while (qh < qt) {
      const i = q[qh++],
        x = i % w;
      c++;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
        if (j >= 0 && j < n && bin[j] && !lab[j]) {
          lab[j] = Ln;
          q[qt++] = j;
        }
    }
    sizes.push(c);
  }
  const mx = Math.max(1, ...sizes),
    g = new Float32Array(n);
  let cover = 0;
  for (let i = 0; i < n; i++) {
    g[i] = bin[i] && sizes[lab[i]] >= Math.max(mx / 14, n * 0.0008) ? 1 : 0;
    cover += g[i];
  }
  const fill = boxBlur(boxBlur(g, w, h, 2), w, h, 2);
  for (let i = 0; i < n; i++) g[i] = fill[i] > 0.42 ? 1 : 0; // close small holes (eyes, lips stay out only if large)
  return { raster: upsampleMask(g, w, h), cover: cover / n };
}
const ZERO_ADJ = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temp: 0,
  tint: 0,
  hue: 0,
  saturation: 0,
  texture: 0,
  clarity: 0,
  dehaze: 0,
  sharpen: 0,
  noise: 0,
  moire: 0,
  blur: 0,
};
export const newAdj = () => ({
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temp: 0,
  tint: 0,
  hue: 0,
  saturation: 0,
  texture: 0,
  clarity: 0,
  dehaze: 0,
  sharpen: 0,
  noise: 0,
  moire: 0,
  blur: 0,
});
export const MASK_TYPES = {
  brush: 'Brush',
  linear: 'Linear gradient',
  radial: 'Radial gradient',
  sky: 'Sky',
  subject: 'Subject',
  lum: 'Luminance range',
  color: 'Colour range',
  area: 'Selection',
};
state.maskSeq = 1;
// a name for one more mask that none of these has: the one given, or that and a number
/** @param {{ name: string }[]} masks @param {string} base */
export function freeName(masks, base) {
  let name = base;
  for (let n = 2; masks.some(m => m.name === name); n++) name = base + ' ' + n;
  return name;
}
export function newMask(type, extra) {
  const m = { id: state.maskSeq++, type, name: MASK_TYPES[type], on: true, invert: false, opacity: 100, adj: newAdj() };
  if (type === 'linear') {
    m.p0 = [0.5, 0.2];
    m.p1 = [0.5, 0.55];
  }
  if (type === 'radial') {
    m.c = [0.5, 0.5];
    m.r = [0.3, 0.3];
    m.rot = 0;
    m.feather = 55;
  }
  if (type === 'sky' || type === 'subject') m.feather = 15;
  if (type === 'lum') {
    m.lo = 60;
    m.hi = 100;
    m.smooth = 30;
  }
  if (type === 'color') {
    m.lab = [0.6, 0, 0];
    m.tol = 30;
  }
  if (type === 'area') {
    // a drawn selection: closed outlines in source uv, each { op: 'add' | 'sub' | 'int', pts: [[x, y], …] }, combined in order.
    // The list is replaced when it is edited, never changed in place: what was drawn from it is kept by it (js/gpu/area.js)
    m.parts = [];
    m.feather = 0; // how far the edge fades to each side of the outline, in thousandths of the photo's long edge
  }
  return Object.assign(m, extra || {});
}

// ---- recipe <-> share hash ---------------------------------------------------------
const B62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function b62enc(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 4) {
    const n = Math.min(4, bytes.length - i);
    let v = 0;
    for (let k = 0; k < n; k++) v = v * 256 + bytes[i + k];
    const len = [0, 2, 3, 5, 6][n];
    let s = '';
    for (let k = 0; k < len; k++) {
      s = B62[v % 62] + s;
      v = Math.floor(v / 62);
    }
    out += s;
  }
  return out;
}
export function b62dec(str) {
  const out = [];
  for (let i = 0; i < str.length; i += 6) {
    const chunk = str.slice(i, i + 6);
    const n = [0, 0, 1, 2, 0, 3, 4][chunk.length];
    if (!n) throw new Error('bad length');
    let v = 0;
    for (const ch of chunk) {
      const d = B62.indexOf(ch);
      if (d < 0) throw new Error('bad char');
      v = v * 62 + d;
    }
    const b = [];
    for (let k = 0; k < n; k++) {
      b.unshift(v % 256);
      v = Math.floor(v / 256);
    }
    out.push(...b);
  }
  return new Uint8Array(out);
}
const rnd = v => Math.round(v * 1000) / 1000;
const AREA_UNIT = 1e5; // a stored recipe holds an outline's points as whole numbers of this part of the photo: three decimals would be 6 px of 6000
// how many points the drawn selections among these masks have
export const areaPts = masks => masks.reduce((n, m) => n + (m.type === 'area' ? m.parts.reduce((k, p) => k + p.pts.length, 0) : 0), 0);
// the mask groups whose drawn selections fit in so many points, each whole or not at all
function fitAreas(groups, room) {
  return groups.filter(g => {
    const n = areaPts(g);
    if (n > room) return false;
    room -= n;
    return true;
  });
}
// an outline as one short text, "x y dx dy dx dy …": each point as its distance from the one before
function packPts(pts) {
  let x = 0,
    y = 0;
  return pts
    .map(p => {
      const [u, v] = p.map(c => Math.round(c * AREA_UNIT)),
        s = u - x + ' ' + (v - y);
      [x, y] = [u, v];
      return s;
    })
    .join(' ');
}
function unpackPts(s) {
  const v = s.split(' ', AREA_PTS * 2),
    out = [];
  for (let i = 0, x = 0, y = 0; i + 1 < v.length; i += 2) out.push([(x += +v[i]) / AREA_UNIT, (y += +v[i + 1]) / AREA_UNIT]);
  return out;
}
// link: for a share link, which leaves out drawn selections with more points than one can carry, each with its whole group
export function recipeDiff(P, link) {
  // only what differs from the defaults; painted masks and image layers are left out (a link cannot carry the pictures), and the masks of a
  // layer that is left out; text and shape layers stay, with their masks unless those need pixels. A mask group with one of those masks in it goes whole, as its other masks would join the group above. Sky and Subject masks stay,
  // without their pixels (raster, and base, the refined ones the edge sliders start from): Recompute finds them again
  const d = {};
  for (const k in DEF) {
    if (k === 'masks' || k === 'layers') continue;
    if (JSON.stringify(P[k]) !== JSON.stringify(DEF[k])) d[k] = P[k];
  }
  const vl = (P.layers || []).filter(L => L.kind === 'text' || L.kind === 'shape'),
    kept = new Set(vl.map(L => L.id));
  const ms = fitAreas(
    maskGroups(P.masks).filter(g => !g.some(m => m.type === 'brush' || (m.layer != null && (!kept.has(m.layer) || isRaster(m))))),
    link ? AREA_LINK_PTS : Infinity,
  )
    .flat()
    .map(m => {
      const c = JSON.parse(
        JSON.stringify(m, (k, v) => (k === 'raster' || k === 'base' ? undefined : k === 'pts' ? packPts(v) : typeof v === 'number' ? rnd(v) : v)),
      );
      delete c.id;
      return c;
    });
  if (ms.length) d.masks = ms;
  if (vl.length) d.layers = vl;
  return JSON.parse(JSON.stringify(d, (k, v) => (typeof v === 'number' ? rnd(v) : v)));
}
// which settings of a recipe differ from the defaults, with what recipeDiff() leaves out as a link cannot carry it: painted masks, and
// picture layers with their masks
export const editedKeys = P =>
  Object.keys(DEF).filter(k => (k === 'masks' || k === 'layers' ? (P[k] || []).length > 0 : JSON.stringify(P[k]) !== JSON.stringify(DEF[k])));
// has the photo with this recipe been touched at all
export const isEdited = P => !!P && editedKeys(P).length > 0;
// does a link carry every drawn selection a sidecar would
export const areasFitLink = P => (recipeDiff(P, true).masks || []).length === (recipeDiff(P).masks || []).length;
// does a text or shape layer go in a recipe without its mask, which needs pixels
export const layerMaskLost = P => {
  const own = new Set((recipeDiff(P).masks || []).map(m => m.layer));
  return (P.layers || []).some(L => (L.kind === 'text' || L.kind === 'shape') && !own.has(L.id) && P.masks.some(m => m.layer === L.id));
};
export function encodeRecipe(P) {
  return b62enc(new TextEncoder().encode(JSON.stringify(recipeDiff(P, true))));
}
// Validate anything that arrives from outside (a link, Claude, storage) against the schema; unknown keys are dropped.
export function sanitizeRecipe(d, base) {
  const P = base ? cloneP(base) : newP();
  if (!d || typeof d !== 'object') return P;
  const num = (v, lo, hi, def) => {
    v = Number(v);
    return Number.isFinite(v) ? clamp(v, lo, hi) : def;
  };
  for (const k in DEF)
    if (typeof DEF[k] === 'number' && k in d) {
      const r = rangeOf(k);
      P[k] = num(d[k], r[0], r[1], P[k]);
    }
  const curve = (c, def) => {
    if (!Array.isArray(c) || c.length < 2 || c.length > 12) return def;
    const o = [];
    for (const p of c) {
      if (!Array.isArray(p)) return def;
      o.push([num(p[0], 0, 1, 0), num(p[1], 0, 1, 0)]);
    }
    o.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < o.length; i++) if (o[i][0] - o[i - 1][0] < 0.004) o[i][0] = Math.min(1, o[i - 1][0] + 0.004);
    return o;
  };
  if (d.curve && typeof d.curve === 'object') for (const ch of ['rgb', 'r', 'g', 'b']) if (d.curve[ch]) P.curve[ch] = curve(d.curve[ch], P.curve[ch]);
  if (Array.isArray(d.hsl)) for (let i = 0; i < 8; i++) if (Array.isArray(d.hsl[i])) P.hsl[i] = [0, 1, 2].map(j => num(d.hsl[i][j], -100, 100, 0));
  if (d.grade && typeof d.grade === 'object') {
    for (const z of ['sh', 'mid', 'hi'])
      if (Array.isArray(d.grade[z]))
        P.grade[z] = [((num(d.grade[z][0], -3600, 3600, 0) % 360) + 360) % 360, num(d.grade[z][1], 0, 100, 0), num(d.grade[z][2], -100, 100, 0)];
    if ('blend' in d.grade) P.grade.blend = num(d.grade.blend, 0, 100, 50);
    if ('balance' in d.grade) P.grade.balance = num(d.grade.balance, -100, 100, 0);
  }
  if (typeof d.look === 'string' && (LOOKS.some(l => l.id === d.look) || /^(my|cl)-[\w-]{1,60}$/.test(d.look))) P.look = d.look; // a kept look may load from IndexedDB a moment later
  if (d.geo && typeof d.geo === 'object') {
    const g = d.geo,
      G = P.geo;
    if (Array.isArray(g.crop) && g.crop.length === 4) {
      const x = num(g.crop[0], 0, 0.98, 0),
        y = num(g.crop[1], 0, 0.98, 0);
      G.crop = [x, y, num(g.crop[2], 0.02, 1 - x, 1 - x), num(g.crop[3], 0.02, 1 - y, 1 - y)];
    }
    G.angle = num(g.angle, -45, 45, G.angle);
    G.rot = ((Math.round(num(g.rot, -8, 8, G.rot)) % 4) + 4) % 4;
    G.flipH = !!g.flipH;
    G.flipV = !!g.flipV;
    G.perspV = num(g.perspV, -100, 100, G.perspV);
    G.perspH = num(g.perspH, -100, 100, G.perspH);
    if (ASPECTS.some(a => a[0] === g.aspect)) G.aspect = g.aspect;
  }
  if (Array.isArray(d.spots))
    P.spots = d.spots
      .slice(0, MAX_SPOTS)
      .filter(o => o && typeof o === 'object')
      .map(o => {
        const q = {
          x: num(o.x, 0, 1, 0.5),
          y: num(o.y, 0, 1, 0.5),
          r: num(o.r, 0.003, 0.2, 0.02),
          dx: num(o.dx, -0.5, 0.5, 0.05),
          dy: num(o.dy, -0.5, 0.5, 0),
          g: num(o.g, 0.5, 2, 1),
        };
        if (o.c) q.c = 1;
        return q;
      });
  if (d.frame && typeof d.frame === 'object') {
    const f = d.frame,
      F = P.frame;
    if (FRAME_STYLES.some(x => x[0] === f.style)) F.style = f.style;
    F.size = num(f.size, 0, 30, F.size);
    if (typeof f.color === 'string' && /^#[0-9a-f]{6}$/i.test(f.color)) F.color = f.color.toLowerCase();
    if (FRAME_ASPECTS.some(x => x[0] === f.aspect)) F.aspect = f.aspect;
    F.date = !!f.date;
    if (typeof f.dateText === 'string') F.dateText = f.dateText.replace(/[^0-9 '.\/-]/g, '').slice(0, 12);
  }
  if (Array.isArray(d.text))
    P.text = d.text
      .slice(0, 4)
      .filter(t => t && typeof t === 'object' && typeof t.t === 'string')
      .map(t => ({
        t: t.t.slice(0, 80),
        font: TEXT_FONTS.some(f => f[0] === t.font) ? t.font : 'sans',
        size: num(t.size, 2, 30, 7),
        x: num(t.x, 0, 1, 0.5),
        y: num(t.y, 0, 1, 0.85),
        color: typeof t.color === 'string' && /^#[0-9a-f]{6}$/i.test(t.color) ? t.color.toLowerCase() : '#ffffff',
        align: ['left', 'center', 'right'].includes(t.align) ? t.align : 'center',
        ls: num(t.ls, 0, 0.6, 0),
        up: !!t.up,
        ...(t.hide ? { hide: true } : {}),
      }));
  if (Array.isArray(d.layers)) P.layers = VL.sanitize(d.layers);
  if ('bg' in d) P.bg = VL.photo(d.bg);
  if (Array.isArray(d.masks)) {
    P.masks = [];
    for (const s of d.masks.slice(0, MAXM)) {
      const m = sanitizeMask(s);
      if (m) P.masks.push(m);
    }
    P.masks = fitAreas(maskGroups(P.masks), AREA_ALL_PTS).flat();
  }
  return P;
}
export function sanitizeMask(s, brush) {
  // brush: keep brush masks (their pixels are restored by the caller)
  if (!s || typeof s !== 'object' || !Object.hasOwn(MASK_TYPES, s.type) || (s.type === 'brush' && !brush)) return null;
  const num = (v, lo, hi, def) => {
    v = Number(v);
    return Number.isFinite(v) ? clamp(v, lo, hi) : def;
  };
  const pt = (p, def) => (Array.isArray(p) ? [num(p[0], -1, 2, def[0]), num(p[1], -1, 2, def[1])] : def);
  const m = newMask(s.type);
  if (typeof s.name === 'string') m.name = s.name.slice(0, 40);
  if (Number.isInteger(s.layer) && s.layer > 0) m.layer = s.layer; // this mask shapes an image layer, not adjustments
  m.on = s.on !== false;
  m.invert = !!s.invert;
  m.opacity = num(s.opacity, 0, 100, 100);
  if (s.touch) m.touch = true;
  if (s.cut === true && m.layer == null) m.cut = true; // Make transparent
  if (['add', 'sub', 'int'].includes(s.op)) m.op = s.op;
  if (m.type === 'linear') {
    m.p0 = pt(s.p0, m.p0);
    m.p1 = pt(s.p1, m.p1);
  }
  if (m.type === 'radial') {
    m.c = pt(s.c, m.c);
    m.r = Array.isArray(s.r) ? [num(s.r[0], 0.01, 3, 0.3), num(s.r[1], 0.01, 3, 0.3)] : m.r;
    m.rot = num(s.rot, -180, 180, 0);
    m.feather = num(s.feather, 0, 100, 55);
  }
  if (m.type === 'sky' || m.type === 'subject') {
    m.feather = num(s.feather, 0, 100, 15);
    if (m.cut && s.softFeather != null) m.softFeather = num(s.softFeather, 0, 100, 15); // the feather it had before it was made transparent
  }
  if (m.type === 'lum') {
    m.lo = num(s.lo, 0, 100, 60);
    m.hi = num(s.hi, 0, 100, 100);
    if (m.hi < m.lo) m.hi = m.lo;
    m.smooth = num(s.smooth, 0, 100, 30);
  }
  if (m.type === 'color') {
    if (Array.isArray(s.lab)) m.lab = [num(s.lab[0], 0, 1, 0.6), num(s.lab[1], -0.5, 0.5, 0), num(s.lab[2], -0.5, 0.5, 0)];
    m.tol = num(s.tol, 1, 100, 30);
  }
  if (m.type === 'area') {
    m.feather = num(s.feather, 0, 100, 0);
    m.parts = areaParts(s.parts);
  }
  if (s.adj && typeof s.adj === 'object')
    for (const k of MASK_ADJ)
      if (k in s.adj)
        m.adj[k] = num(s.adj[k], k === 'exposure' ? -4 : k === 'noise' || k === 'moire' || k === 'blur' ? 0 : -100, k === 'exposure' ? 4 : 100, 0);
  return m;
}
// the outlines of a drawn selection, checked: points as pairs, or as the text recipeDiff() writes
function areaParts(parts) {
  const out = [];
  for (const p of Array.isArray(parts) ? parts.slice(0, AREA_PARTS) : []) {
    const list = p && (typeof p.pts === 'string' ? unpackPts(p.pts) : p.pts);
    if (!Array.isArray(list)) continue;
    const op = ['sub', 'int'].includes(p.op) ? p.op : 'add',
      pts = [];
    for (const q of list.slice(0, AREA_PTS))
      if (Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1])) pts.push([clamp(q[0], -1, 2), clamp(q[1], -1, 2)]);
    if (pts.length > 2) out.push({ op, pts });
    else if (op === 'int') out.push({ op, pts: [] }); // no outline to be inside of: it still leaves nothing selected
  }
  return out;
}
export function decodeRecipe(str) {
  try {
    return JSON.parse(new TextDecoder().decode(b62dec(str)));
  } catch (e) {
    return null;
  }
}
// what "copy settings" carries: the look of the picture, not its framing or painted masks
export const DEVELOP_KEYS = Object.keys(DEF).filter(
  k => k !== 'geo' && k !== 'masks' && k !== 'spots' && k !== 'frame' && k !== 'text' && k !== 'layers' && k !== 'bg',
);
export const FRAME_STYLES = [
  ['none', 'None'],
  ['white', 'White'],
  ['black', 'Black'],
  ['color', 'Colour'],
  ['film', 'Strip'],
  ['instant', 'Instant'],
  ['rounded', 'Rounded'],
  ['ticket', 'Ticket'],
  ['scrap', 'Scrapbook'],
  ['gallery', 'Gallery'],
];
export const FRAME_ASPECTS = [
  ['fit', 'Fit'],
  ['1:1', '1:1'],
  ['4:5', '4:5'],
  ['9:16', '9:16'],
  ['3:2', '3:2'],
];
export const TEXT_FONTS = VL.FONTS; // the typefaces, shared with text layers (js/layers.js)
