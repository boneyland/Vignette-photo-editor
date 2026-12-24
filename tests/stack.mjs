// Multi-shot stacking (js/stack.js) without a browser: synthetic handheld bursts of a known scene, each frame shifted,
// rotated and scaled by a known amount and given its own noise. Checks the alignment against the truth, that noise falls
// by about √N, that a subject moving through one frame leaves no ghost (robust and median), that a blurred frame is not
// picked as the reference, that a frame of another scene is left out, and that the 16-bit TIFF reads back exactly.
// usage: node tests/stack.mjs
import fs from 'node:fs';
import crypto from 'node:crypto';
import { SRGB_ICC } from '../js/srgb-icc.js';
import { profilesIn } from './icc-parse.mjs';

const APP = new URL('..', import.meta.url).pathname;
// evaluated in this realm: typed arrays passed into a vm context from outside run several times slower
globalThis.self = globalThis;
const { VignetteStack } = await import('../js/stack.js');
for (const f of ['lib/utif/pako_inflate.min.js', 'lib/utif/UTIF.js']) (0, eval)(fs.readFileSync(APP + f, 'utf8'));
const ctx = globalThis;
const S = VignetteStack,
  UTIF = ctx.UTIF;

let fails = 0;
const check = (name, ok, info) => {
  if (!ok) fails++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : ''));
};

// ---- a scene with detail at every scale --------------------------------------------------------------------------
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
let nseed = 3;
const nrnd = () => {
  let t = (nseed += 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}; // mulberry32, for the pure-noise frames
const gauss = () => {
  let u = 0,
    v = 0;
  while (!u) u = rnd();
  v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
const GW = 1400,
  GH = 1000,
  gt = new Float32Array(GW * GH * 3);
const shapes = Array.from({ length: 140 }, () => ({
  x: rnd() * GW,
  y: rnd() * GH,
  r: 6 + rnd() * 60,
  c: [rnd() * 200 + 20, rnd() * 200 + 20, rnd() * 200 + 20],
  sq: rnd() < 0.5,
}));
for (let y = 0; y < GH; y++)
  for (let x = 0; x < GW; x++) {
    const i = (y * GW + x) * 3;
    let c = [60 + (100 * x) / GW, 80 + (60 * y) / GH, 140 - (50 * x) / GW];
    for (const s of shapes) {
      const dx = x - s.x,
        dy = y - s.y;
      if (s.sq ? Math.abs(dx) < s.r && Math.abs(dy) < s.r * 0.6 : dx * dx + dy * dy < s.r * s.r) c = s.c;
    }
    const t = 12 * Math.sin(x * 0.21) * Math.sin(y * 0.17) + 8 * Math.sin((x + 2 * y) * 0.05);
    gt[i] = c[0] + t;
    gt[i + 1] = c[1] + t;
    gt[i + 2] = c[2] + t;
  }
const sampleGT = (u, v, c) => {
  if (u < 0 || v < 0 || u > GW - 1.001 || v > GH - 1.001) return 0;
  const x0 = u | 0,
    y0 = v | 0,
    fx = u - x0,
    fy = v - y0,
    i = (y0 * GW + x0) * 3 + c,
    j = i + GW * 3;
  const a = gt[i] + (gt[i + 3] - gt[i]) * fx,
    b = gt[j] + (gt[j + 3] - gt[j]) * fx;
  return a + (b - a) * fy;
};

// frame k shows the scene through M_k: frame pixel (x, y) = GT(M_k (x - cx, y - cy) + (GCX + ox, GCY + oy))
const W = 1200,
  H = 800,
  cx = (W - 1) / 2,
  cy = (H - 1) / 2,
  GCX = (GW - 1) / 2,
  GCY = (GH - 1) / 2,
  SIG = 10;
const poses = [
  [0, 0, 0, 1],
  [23, -14, 0.6, 1.004],
  [-31, 9, -0.4, 0.997],
  [12, 27, 0.9, 1.0],
  [-8, -33, -0.8, 1.003],
  [36, 4, 0.2, 0.996],
];
const M = ([ox, oy, deg, s]) => {
  const a = (deg * Math.PI) / 180;
  return { a: s * Math.cos(a), b: -s * Math.sin(a), c: s * Math.sin(a), d: s * Math.cos(a), ox, oy };
};
const mover = { k: 3, x: 520, y: 380, r: 70 }; // a bright square that is in frame 3 only, at these frame coordinates
function render(pose, o) {
  const m = M(pose),
    px = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const X = x - cx,
        Y = y - cy,
        u = m.a * X + m.b * Y + GCX + m.ox,
        v = m.c * X + m.d * Y + GCY + m.oy,
        i = (y * W + x) * 3;
      for (let c = 0; c < 3; c++) {
        let val = sampleGT(u, v, c);
        if (o.mover && Math.abs(x - mover.x) < mover.r && Math.abs(y - mover.y) < mover.r) val = [250, 240, 60][c];
        px[i + c] = Math.max(0, Math.min(255, Math.round(val + (o.noise ? SIG * gauss() : 0))));
      }
    }
  if (o.blur) {
    // a soft frame: 7 x 7 box blur
    const src = px.slice(),
      r = 3;
    for (let y = r; y < H - r; y++)
      for (let x = r; x < W - r; x++)
        for (let c = 0; c < 3; c++) {
          let s = 0;
          for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) s += src[((y + dy) * W + x + dx) * 3 + c];
          px[(y * W + x) * 3 + c] = Math.round(s / 49);
        }
  }
  return px;
}
const t0 = Date.now();
const frames = poses.map((p, k) => render(p, { noise: true, mover: k === mover.k, blur: k === 0 }));
console.log('scene and ' + frames.length + ' frames in ' + (Date.now() - t0) + ' ms');

// the truth seen from the reference: GT through the reference's pose, without noise
function truthFor(ri) {
  return render(poses[ri], {});
}
// RMS error against the truth over the middle of the picture, outside the mover's area (in reference coordinates: its area there is checked separately)
function rms(px, truth, scale, skip) {
  let s = 0,
    n = 0;
  for (let y = 120; y < H - 120; y += 2)
    for (let x = 120; x < W - 120; x += 2) {
      if (skip && skip(x, y)) continue;
      for (let c = 0; c < 3; c++) {
        const i = (y * W + x) * 3 + c,
          d = px[i] / scale - truth[i];
        s += d * d;
        n++;
      }
    }
  return Math.sqrt(s / n);
}
// where frame k's pixel (fx, fy) lands in reference coordinates, from the known poses
function toRef(k, ri, fx, fy) {
  const mk = M(poses[k]),
    mr = M(poses[ri]),
    X = fx - cx,
    Y = fy - cy;
  const gx = mk.a * X + mk.b * Y + mk.ox - mr.ox,
    gy = mk.c * X + mk.d * Y + mk.oy - mr.oy,
    det = mr.a * mr.d - mr.b * mr.c;
  return [(mr.d * gx - mr.b * gy) / det + cx, (-mr.c * gx + mr.a * gy) / det + cy];
}

function stack(method, list, ref) {
  const job = new S.Job();
  for (const k of list) job.add(frames[k], W, H, 'f' + k);
  const t = Date.now(),
    r = job.run({ method, ref });
  r.ms = Date.now() - t;
  return r;
}

// ---- robust (the default) ----------------------------------------------------------------------------------------
const all = poses.map((_, k) => k);
let r = stack('robust', all);
const ri = r.report.reference,
  truth = truthFor(ri);
check('the blurred frame is not chosen as the reference', ri !== 0, 'reference f' + ri);
check('every frame is used', r.report.used === 6, JSON.stringify(r.report.frames.map(f => f.used)));
// alignment: the affine found maps reference pixels (centred) to frame pixels; map a grid of reference points into
// the frame through it, then back to the reference through the true poses: they must come back where they started
{
  let worst = 0;
  for (let k = 0; k < 6; k++) {
    if (k === ri) continue;
    const A = r.report.frames[k].affine;
    if (!A) {
      worst = Infinity;
      continue;
    }
    for (let y = 100; y < H; y += 150)
      for (let x = 100; x < W; x += 200) {
        const X = x - cx,
          Y = y - cy,
          [bx, by] = toRef(k, ri, A[0] * X + A[1] * Y + A[4] + cx, A[2] * X + A[3] * Y + A[5] + cy);
        worst = Math.max(worst, Math.hypot(bx - x, by - y));
      }
  }
  check('alignment within 0.25 px of the truth everywhere', worst < 0.25, 'worst ' + worst.toFixed(3) + ' px');
}
const ghost = (x, y) => {
  const [rx, ry] = toRef(mover.k, ri, mover.x, mover.y);
  return Math.abs(x - rx) < mover.r + 30 && Math.abs(y - ry) < mover.r + 30;
};
const eRef = rms(frames[ri], truth, 1, ghost),
  eOut = rms(r.px, truth, 257, ghost);
check(
  'robust: noise falls by most of √6 (2.45x)',
  eRef / eOut > 2.0,
  'error vs truth ' + eRef.toFixed(2) + ' -> ' + eOut.toFixed(2) + ' (' + (eRef / eOut).toFixed(2) + 'x), ' + r.ms + ' ms',
);
check('robust: the report sees the noise fall', r.report.noise_reduction > 1.6, 'noise ' + r.report.noise_before + ' -> ' + r.report.noise_after);
// the mover, in reference coordinates: the robust result there must look like the scene, not a yellow ghost
function moverErr(px) {
  const [rx, ry] = toRef(mover.k, ri, mover.x, mover.y);
  let s = 0,
    n = 0;
  for (let y = Math.round(ry - mover.r + 8); y < ry + mover.r - 8; y++)
    for (let x = Math.round(rx - mover.r + 8); x < rx + mover.r - 8; x++)
      for (let c = 0; c < 3; c++) {
        const i = (y * W + x) * 3 + c;
        s += Math.abs(px[i] / 257 - truth[i]);
        n++;
      }
  return s / n;
}
const gRobust = moverErr(r.px);
check('robust: no ghost where a subject moved through one frame', gRobust < 8, 'mean error there ' + gRobust.toFixed(2));

// ---- mean ---------------------------------------------------------------------------------------------------------
r = stack('mean', all, ri);
const gMean = moverErr(r.px),
  eMean = rms(r.px, truth, 257, ghost);
check('mean: noise falls by about √6', eRef / eMean > 2.1, (eRef / eMean).toFixed(2) + 'x');
check('mean: the moving subject leaves a ghost (as it should, the control)', gMean > gRobust + 5, 'mean error there ' + gMean.toFixed(2));

// ---- median -------------------------------------------------------------------------------------------------------
r = stack('median', all, ri);
const gMed = moverErr(r.px),
  eMed = rms(r.px, truth, 257, ghost);
check('median: noise falls', eRef / eMed > 1.6, (eRef / eMed).toFixed(2) + 'x');
check('median: no ghost', gMed < 8, 'mean error there ' + gMed.toFixed(2));

// ---- a frame of another scene is left out -------------------------------------------------------------------------
{
  const other = new Uint8Array(W * H * 3);
  for (let i = 0; i < other.length; i++) other[i] = nrnd() * 256;
  const job = new S.Job();
  job.add(frames[1], W, H, 'a');
  job.add(frames[2], W, H, 'b');
  job.add(other, W, H, 'noise');
  const rr = job.run({ method: 'robust', ref: 0 });
  check('a frame of a different scene is left out', rr.report.used === 2 && !rr.report.frames[2].used, rr.report.frames[2].why_left_out || '');
}
// ---- two frames of nothing in common: an error, not a picture -----------------------------------------------------
{
  const a = new Uint8Array(W * H * 3),
    b = new Uint8Array(W * H * 3);
  for (let i = 0; i < a.length; i++) {
    a[i] = nrnd() * 256;
    b[i] = nrnd() * 256;
  }
  const job = new S.Job();
  job.add(a, W, H);
  job.add(b, W, H);
  let err = null;
  try {
    job.run({});
  } catch (e) {
    err = e;
  }
  check('frames that do not line up give an error', !!err && /lined up/.test(err.message), err && err.message);
}
// ---- the left and right edge columns are denoised like the rest (robust) ------------------------------------------
{
  const job = new S.Job();
  for (let k = 0; k < 4; k++) job.add(render(poses[1], { noise: true }), W, H, 't' + k);
  const rr = job.run({ method: 'robust', ref: 0 }),
    tr = render(poses[1], {});
  const colErr = x => {
    let s = 0,
      n = 0;
    for (let y = 120; y < H - 120; y++)
      for (let c = 0; c < 3; c++) {
        const i = (y * W + x) * 3 + c,
          d = rr.px[i] / 257 - tr[i];
        s += d * d;
        n++;
      }
    return Math.sqrt(s / n);
  };
  const edge = (colErr(0) + colErr(W - 1)) / 2,
    mid = (colErr(W >> 1) + colErr((W >> 1) + 1)) / 2;
  check(
    'robust: the edge columns are denoised too (about as much as the middle; before, not at all: 2.3x worse)',
    edge < mid * 1.4,
    'error at the edges ' + edge.toFixed(2) + ', in the middle ' + mid.toFixed(2),
  );
}
// ---- tiny frames still line up ----------------------------------------------------------------------------------------
{
  const w = 16,
    h = 16,
    a = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) a[(y * w + x) * 3 + c] = (x * 13 + y * 7 + c * 40) & 255;
  const job = new S.Job();
  job.add(a, w, h, 'a');
  job.add(a.slice(), w, h, 'b');
  let err = null,
    rr = null;
  try {
    rr = job.run({ method: 'robust', ref: 0 });
  } catch (e) {
    err = e;
  }
  check('two identical 16 x 16 frames stack', !err && rr.report.used === 2, err ? err.message : '');
}
// ---- 16-bit TIFF round trip -----------------------------------------------------------------------------------------
for (const [raw, w, h] of [
  [false, 333, 211],
  [true, 333, 211],
  [false, 500, 500], // 1.5 MB: two strips after the header
  [true, 500, 500],
]) {
  const px = new Uint16Array(w * h * 3);
  for (let i = 0; i < px.length; i++) px[i] = ((i * 2654435761) >>> 7) & 0xffff;
  const blob = await S.tiff16(px, w, h, { raw }),
    tif = new Uint8Array(await blob.arrayBuffer());
  check('16-bit TIFF is an image/tiff Blob', blob instanceof Blob && blob.type === 'image/tiff', blob.constructor.name);
  const ifds = UTIF.decode(tif.buffer);
  UTIF.decodeImage(tif.buffer, ifds[0]);
  const d = ifds[0];
  const got = new Uint16Array(d.data.buffer, d.data.byteOffset, w * h * 3);
  let same = d.width === w && d.height === h;
  for (let i = 0; same && i < px.length; i++) if (got[i] !== px[i]) same = false;
  check('16-bit TIFF (' + (raw ? 'uncompressed' : 'Deflate + predictor') + ', ' + w + ' x ' + h + ') reads back exactly', same, tif.length + ' bytes');
}
// ---- compressing that fails, at once or after some strips: the file is larger, and still whole ----------------------------
for (const good of [0, 2]) {
  const Real = globalThis.CompressionStream,
    warn = console.warn,
    w = 1500,
    h = 400,
    px = new Uint16Array(w * h * 3);
  for (let i = 0; i < px.length; i++) px[i] = (i * 2654435761) >>> 16;
  let made = 0,
    warned = 0;
  globalThis.CompressionStream = /** @type {any} */ (
    function (f) {
      if (made++ >= good) throw new Error('compression failed');
      return new Real(f);
    }
  );
  console.warn = () => warned++;
  let tif = null,
    why = '';
  try {
    const t = new S.TiffWriter(w, h);
    await t.add(px, h);
    tif = new Uint8Array(await t.finish().arrayBuffer());
  } catch (e) {
    why = String(e);
  } finally {
    globalThis.CompressionStream = Real;
    console.warn = warn;
  }
  let same = !!tif;
  if (tif) {
    const ifd = UTIF.decode(tif.buffer)[0];
    UTIF.decodeImage(tif.buffer, ifd);
    const v = new DataView(ifd.data.buffer, ifd.data.byteOffset);
    for (let i = 0; i < px.length && same; i++) same = v.getUint16(i * 2, true) === px[i];
  }
  check(
    'a 16-bit TIFF whose compression fails after ' + good + ' strips is written without it',
    same && made === good + 1 && warned === 1,
    why || String(made),
  );
}
// ---- 16-bit TIFF with alpha: four samples, the fourth unassociated alpha; three samples are written as they always were -----
const bytesOf = async t => new Uint8Array(await new Blob([t]).arrayBuffer());
for (const raw of [false, true]) {
  const w = 333,
    h = 211,
    px = new Uint16Array(w * h * 4).map((_, i) => ((i * 2654435761) >>> 7) & 0xffff);
  const tif = await bytesOf(await S.tiff16(px, w, h, { raw, spp: 4 }));
  const ifds = UTIF.decode(tif.buffer),
    d = /** @type {any} */ (ifds[0]);
  UTIF.decodeImage(tif.buffer, d);
  const got = new Uint16Array(d.data.buffer, d.data.byteOffset, d.data.byteLength / 2),
    tags = JSON.stringify([d.t258, d.t277, d.t338, d.t339].map(t => t && Array.from(t)));
  check(
    '16-bit RGBA TIFF (' + (raw ? 'uncompressed' : 'Deflate + predictor') + ') reads back exactly, its alpha marked unassociated',
    d.width === w && d.height === h && got.length === px.length && px.every((v, i) => got[i] === v) && tags === '[[16,16,16,16],[4],[2],[1,1,1,1]]',
    tags,
  );
}
{
  const w = 333,
    h = 211,
    px = new Uint16Array(w * h * 3).map((_, i) => ((i * 2654435761) >>> 7) & 0xffff),
    tif = await bytesOf(await S.tiff16(px, w, h, { raw: true })),
    { profiles, faults } = profilesIn(tif);
  check('a 16-bit TIFF has one sRGB profile', profiles.length === 1 && Buffer.compare(profiles[0], SRGB_ICC) === 0 && !faults.length, faults.join());
  // the same file with the profile taken out: its tag is the last of the IFD and its bytes the last before the strip
  const v = new DataView(tif.buffer),
    n = v.getUint16(8, true),
    end = 10 + n * 12, // of the entries
    strip = tif.length - w * h * 6;
  v.setUint16(8, n - 1, true);
  for (let p = 10; p < end - 12; p += 12) {
    const [tag, type, count] = [v.getUint16(p, true), v.getUint16(p + 2, true), v.getUint32(p + 4, true)];
    if (tag === 273) v.setUint32(p + 8, strip - 12 - SRGB_ICC.length, true);
    else if (count * { 2: 1, 3: 2, 4: 4 }[type] > 4) v.setUint32(p + 8, v.getUint32(p + 8, true) - 12, true);
  }
  const sha = crypto
    .createHash('sha256')
    .update(tif.subarray(0, end - 12))
    .update(tif.subarray(end, strip - SRGB_ICC.length))
    .update(tif.subarray(strip))
    .digest('hex');
  // the bytes the writer gave before it could write alpha or a profile
  check('a 16-bit RGB TIFF is otherwise unchanged, byte for byte', sha === 'ab551f363dab34a10f252f6543389b1ee6bebd95e423de45360e4929030cd565', sha);
}
// ---- 16-bit TIFF with metadata: extra IFD0 tags and an Exif IFD, as the export writes them ----------------------------
for (const raw of [false, true]) {
  const w = 40,
    h = 30,
    px = new Uint16Array(w * h * 3).map((_, i) => (i * 977) & 0xffff),
    utf = s => [...new TextEncoder().encode(s), 0];
  const blob = await S.tiff16(px, w, h, {
    raw,
    software: 'Test',
    ifd0: [
      [0x8298, 2, utf('© Test Person')],
      [0x013b, 2, utf('Test Person')],
      [0x010f, 2, 'TestCam é'], // a plain string: written as UTF-8 too
      [0x0112, 3, [6]], // the writer's own orientation wins
      [0x0131, 2, 'Other'], // and its own software
    ],
    exif: [
      [0xa434, 2, utf('Lens 35')],
      [0x8827, 3, [400]],
      [0x829d, 5, [[280, 100]]],
      [0x9204, 10, [[-70, 100]]],
    ],
  });
  const tif = new Uint8Array(await blob.arrayBuffer()),
    ifds = UTIF.decode(tif.buffer),
    d = /** @type {any} */ (ifds[0]);
  UTIF.decodeImage(tif.buffer, d);
  const got = new Uint16Array(d.data.buffer, d.data.byteOffset, w * h * 3);
  let same = true;
  for (let i = 0; same && i < px.length; i++) if (got[i] !== px[i]) same = false;
  const s = v => (v == null ? v : String(Array.isArray(v) ? v[0] : v)),
    x = d.exifIFD || {},
    // UTIF gives a string with bytes over 127 as a list of its bytes, or as a Latin-1 string
    utf8 = v =>
      v == null
        ? v
        : Buffer.from(/^\d+(,\d+)*$/.test(v) ? v.split(',').map(Number) : [...v].map(c => c.charCodeAt(0)))
            .toString('utf8')
            .replace(/\0+$/, '');
  const tags = {
    copyright: utf8(s(d.t33432)),
    artist: s(d.t315),
    make: utf8(s(d.t271)),
    orientation: d.t274 && d.t274[0],
    software: s(d.t305),
    lens: s(x.t42036),
    iso: x.t34855 && x.t34855[0],
    f: x.t33437 && x.t33437[0],
    bias: x.t37380 && x.t37380[0],
  };
  check(
    '16-bit TIFF with metadata (' + (raw ? 'uncompressed' : 'Deflate') + '): pixels, IFD0 and Exif tags read back',
    same &&
      tags.copyright === '© Test Person' &&
      tags.artist === 'Test Person' &&
      tags.make === 'TestCam é' &&
      tags.orientation === 1 &&
      tags.software === 'Test' &&
      tags.lens === 'Lens 35' &&
      tags.iso === 400 &&
      Math.abs(tags.f - 2.8) < 1e-9 &&
      Math.abs(tags.bias + 0.7) < 1e-9,
    JSON.stringify(tags),
  );
}

console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
