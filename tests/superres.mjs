// Multi-frame super-resolution (js/superres.js) without a browser. A scene with detail finer than one frame can hold
// (stripes past its Nyquist limit, thin lines, sharp edges) is photographed eight times by a "handheld" camera: each
// frame shifted by a random sub-pixel amount and slightly rotated, each pixel the average of the scene over its own
// footprint, with noise, in 8 bits. Checks that the 2x and 1.5x results are closer to the scene at that resolution
// than the reference frame upscaled, and than the ordinary stack upscaled; that the stripes come back at their true
// frequency instead of as aliases; that the local alignment finds the true shifts; that a subject in one frame leaves
// no ghost; that the TIFF reads back; and, where a WebGL2 context is offered (it is not in Node), nothing else.
// usage: node tests/superres.mjs   (SR_CACHE=file keeps the frames between runs; SR_P=sigma=0.25,kStretch=2 overrides parameters)
import fs from 'node:fs';

const APP = new URL('..', import.meta.url).pathname;
globalThis.self = globalThis;
const { VignetteStack } = await import('../js/stack.js');
await import('../js/superres.js');
for (const f of ['lib/utif/pako_inflate.min.js', 'lib/utif/UTIF.js']) (0, eval)(fs.readFileSync(APP + f, 'utf8'));
const S = VignetteStack,
  UTIF = globalThis.UTIF;

let fails = 0;
const check = (name, ok, info) => {
  if (!ok) fails++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : ''));
};
let seed = 5;
const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
const gauss = () => {
  let u = 0;
  while (!u) u = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
};

// ---- the scene, in reference-frame pixel coordinates ---------------------------------------------------------------
const W = 360,
  H = 260,
  cx = (W - 1) / 2,
  cy = (H - 1) / 2;
const shapes = Array.from({ length: 40 }, () => ({
  x: rnd() * W,
  y: rnd() * H,
  r: 4 + rnd() * 22,
  c: [rnd() * 180 + 40, rnd() * 180 + 40, rnd() * 180 + 40],
  sq: rnd() < 0.5,
}));
const lines = Array.from({ length: 30 }, () => ({
  x: 20 + rnd() * (W - 40),
  y: 20 + rnd() * (H - 40),
  l: 10 + rnd() * 30,
  th: 0.6 + rnd() * 0.5,
  a: rnd() * Math.PI,
}));
// stripe patches: period 1.5 - 1.75 px, mostly along one axis, so a frame cannot hold them (they alias)
const PATCH = [
  { x: 40, y: 40, p: 1.6, a: 0.2 },
  { x: 150, y: 40, p: 1.75, a: 1.3 },
  { x: 260, y: 40, p: 1.5, a: 0.6 },
  { x: 40, y: 170, p: 1.7, a: 1.45 },
  { x: 260, y: 170, p: 1.65, a: 0.05 },
].map(q => Object.assign(q, { s: 56 }));
const MOVER = { x: 170, y: 175, r: 16 };
function scene(X, Y, c, mover) {
  let v = [70 + (90 * X) / W, 90 + (50 * Y) / H, 150 - (60 * X) / W][c];
  for (const s of shapes) {
    const dx = X - s.x,
      dy = Y - s.y;
    if (s.sq ? Math.abs(dx) < s.r && Math.abs(dy) < s.r * 0.6 : dx * dx + dy * dy < s.r * s.r) v = s.c[c];
  }
  for (const l of lines) {
    const dx = X - l.x,
      dy = Y - l.y,
      along = dx * Math.cos(l.a) + dy * Math.sin(l.a),
      across = -dx * Math.sin(l.a) + dy * Math.cos(l.a);
    if (Math.abs(along) < l.l && Math.abs(across) < l.th / 2) v = 25;
  }
  for (const q of PATCH)
    if (X >= q.x && X < q.x + q.s && Y >= q.y && Y < q.y + q.s) v = 128 + 90 * Math.sin((2 * Math.PI * (X * Math.cos(q.a) + Y * Math.sin(q.a))) / q.p);
  if (mover && Math.abs(X - MOVER.x) < MOVER.r && Math.abs(Y - MOVER.y) < MOVER.r) v = [250, 235, 40][c];
  return v;
}
// frame k: its pixel (x, y) sees the scene at A_k (x, y), averaged over the pixel's footprint (5 x 5 samples)
const POSES = [[0, 0, 0]];
for (let k = 1; k < 8; k++) POSES.push([(rnd() - 0.5) * 7, (rnd() - 0.5) * 7, (rnd() - 0.5) * 0.8]);
const SIG = 2.5;
function frame(pose, o) {
  const [ox, oy, deg] = pose,
    a = (deg * Math.PI) / 180,
    ca = Math.cos(a),
    sa = Math.sin(a),
    px = new Uint8Array(W * H * 3),
    acc = [0, 0, 0];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      acc[0] = acc[1] = acc[2] = 0;
      for (let j = 0; j < 5; j++)
        for (let i = 0; i < 5; i++) {
          const X = x - 0.4 + 0.2 * i - cx,
            Y = y - 0.4 + 0.2 * j - cy,
            u = ca * X - sa * Y + cx + ox,
            v = sa * X + ca * Y + cy + oy;
          for (let c = 0; c < 3; c++) acc[c] += scene(u, v, c, o.mover);
        }
      for (let c = 0; c < 3; c++) px[(y * W + x) * 3 + c] = Math.max(0, Math.min(255, Math.round(acc[c] / 25 + (o.noise ? SIG * gauss() : 0))));
    }
  return px;
}
// the truth at scale s: each output pixel the scene averaged over the footprint a frame pixel would have there, but
// at the output's spacing (what a sensor with s x s times the pixels would see)
function truth(s) {
  const OW = Math.floor(W * s),
    OH = Math.floor(H * s),
    out = new Float32Array(OW * OH * 3),
    d = 1 / s;
  for (let Y = 0; Y < OH; Y++)
    for (let X = 0; X < OW; X++)
      for (let c = 0; c < 3; c++) {
        let a = 0;
        const u = (X + 0.5) / s - 0.5,
          v = (Y + 0.5) / s - 0.5;
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) a += scene(u + d * (-0.375 + 0.25 * i), v + d * (-0.375 + 0.25 * j), c);
        out[(Y * OW + X) * 3 + c] = a / 16;
      }
  return { px: out, w: OW, h: OH };
}
function upscale(px, w, h, s, scale16) {
  // bicubic (Catmull-Rom), the usual way to enlarge one photo
  const OW = Math.floor(w * s),
    OH = Math.floor(h * s),
    out = new Float32Array(OW * OH * 3),
    k = scale16 ? 1 / 257 : 1;
  const cr = t => {
    t = Math.abs(t);
    return t < 1 ? 1.5 * t * t * t - 2.5 * t * t + 1 : t < 2 ? -0.5 * t * t * t + 2.5 * t * t - 4 * t + 2 : 0;
  };
  for (let Y = 0; Y < OH; Y++)
    for (let X = 0; X < OW; X++) {
      const u = (X + 0.5) / s - 0.5,
        v = (Y + 0.5) / s - 0.5,
        x0 = Math.floor(u),
        y0 = Math.floor(v);
      for (let c = 0; c < 3; c++) {
        let a = 0,
          ws = 0;
        for (let j = -1; j <= 2; j++)
          for (let i = -1; i <= 2; i++) {
            const xx = Math.min(w - 1, Math.max(0, x0 + i)),
              yy = Math.min(h - 1, Math.max(0, y0 + j)),
              wt = cr(u - x0 - i) * cr(v - y0 - j);
            a += wt * px[(yy * w + xx) * 3 + c] * k;
            ws += wt;
          }
        out[(Y * OW + X) * 3 + c] = a / ws;
      }
    }
  return out;
}
const inMover = (u, v) => Math.abs(u - MOVER.x) < MOVER.r + 8 && Math.abs(v - MOVER.y) < MOVER.r + 8;
function rmse(a, T, s, region, k16) {
  // over the middle (or a patch), outside the mover
  let e = 0,
    n = 0;
  const k = k16 ? 1 / 257 : 1;
  for (let Y = 0; Y < T.h; Y++)
    for (let X = 0; X < T.w; X++) {
      const u = (X + 0.5) / s - 0.5,
        v = (Y + 0.5) / s - 0.5;
      if (
        region
          ? !(u >= region.x + 2 && u < region.x + region.s - 2 && v >= region.y + 2 && v < region.y + region.s - 2)
          : u < 16 || v < 16 || u > W - 16 || v > H - 16 || inMover(u, v)
      )
        continue;
      for (let c = 0; c < 3; c++) {
        const i = (Y * T.w + X) * 3 + c,
          d = a[i] * k - T.px[i];
        e += d * d;
        n++;
      }
    }
  return Math.sqrt(e / n);
}
// the energy of a patch at frequency (fx, fy) cycles per input pixel, relative to the truth's at the stripes' own
function powerAt(a, T, s, q, fx, fy, k16) {
  let ss = 0,
    cc = 0,
    ts = 0,
    tc = 0;
  const k = k16 ? 1 / 257 : 1,
    tfx = Math.cos(q.a) / q.p,
    tfy = Math.sin(q.a) / q.p;
  for (let Y = 0; Y < T.h; Y++)
    for (let X = 0; X < T.w; X++) {
      const u = (X + 0.5) / s - 0.5,
        v = (Y + 0.5) / s - 0.5;
      if (!(u >= q.x + 3 && u < q.x + q.s - 3 && v >= q.y + 3 && v < q.y + q.s - 3)) continue;
      const ph = 2 * Math.PI * (u * fx + v * fy),
        pt = 2 * Math.PI * (u * tfx + v * tfy),
        i = (Y * T.w + X) * 3 + 1,
        val = a[i] * k - 128,
        tv = T.px[i] - 128;
      ss += val * Math.sin(ph);
      cc += val * Math.cos(ph);
      ts += tv * Math.sin(pt);
      tc += tv * Math.cos(pt);
    }
  return Math.hypot(ss, cc) / Math.max(1e-9, Math.hypot(ts, tc));
}
const alias = q => {
  const fx = Math.cos(q.a) / q.p,
    fy = Math.sin(q.a) / q.p;
  return [fx - Math.round(fx), fy - Math.round(fy)];
};
// the energy of a patch at the stripes' true frequency (a projection on sin and cos), relative to the truth's
function stripePower(a, T, s, q, k16) {
  let ss = 0,
    cc = 0,
    ts = 0,
    tc = 0;
  const k = k16 ? 1 / 257 : 1;
  for (let Y = 0; Y < T.h; Y++)
    for (let X = 0; X < T.w; X++) {
      const u = (X + 0.5) / s - 0.5,
        v = (Y + 0.5) / s - 0.5;
      if (!(u >= q.x + 3 && u < q.x + q.s - 3 && v >= q.y + 3 && v < q.y + q.s - 3)) continue;
      const ph = (2 * Math.PI * (u * Math.cos(q.a) + v * Math.sin(q.a))) / q.p,
        i = (Y * T.w + X) * 3 + 1,
        val = a[i] * k - 128,
        tv = T.px[i] - 128;
      ss += val * Math.sin(ph);
      cc += val * Math.cos(ph);
      ts += tv * Math.sin(ph);
      tc += tv * Math.cos(ph);
    }
  return Math.hypot(ss, cc) / Math.max(1e-9, Math.hypot(ts, tc));
}

const t0 = Date.now();
const CACHE = process.env.SR_CACHE; // a file to keep the frames in between runs, while working on the code
const FR =
  CACHE && fs.existsSync(CACHE)
    ? (b => POSES.map((_, k) => new Uint8Array(b.buffer, b.byteOffset + k * W * H * 3, W * H * 3)))(fs.readFileSync(CACHE))
    : POSES.map((p, k) => frame(p, { noise: true, mover: k === 3 }));
if (CACHE && !fs.existsSync(CACHE)) fs.writeFileSync(CACHE, Buffer.concat(FR.map(f => Buffer.from(f))));
for (const k of (process.env.SR_P || '').split(',').filter(Boolean)) {
  const [a, b] = k.split('=');
  S.SR_PARAMS[a] = b === undefined ? true : +b;
} // parameter overrides, while tuning
console.log('8 frames of ' + W + ' x ' + H + ' in ' + (Date.now() - t0) + ' ms');

async function sr(scale, o) {
  const job = new S.Job();
  FR.forEach((px, k) => job.add(px, W, H, 'f' + (k + 1)));
  return job.superres(Object.assign({ scale, ref: 0, keepPx: true, gpu: false }, o));
}
// ---- 2x ------------------------------------------------------------------------------------------------------------
{
  const T = truth(2),
    r = await sr(2),
    R = r.report;
  console.log('2x in ' + R.ms + ' ms ' + JSON.stringify(R.timing_ms) + ', backend ' + R.backend);
  check('2x: the output is twice the size', r.w === 2 * W && r.h === 2 * H, r.w + ' x ' + r.h);
  // the alignment (affine and per-tile shifts) against the truth: reference pixel (x, y) is at A_k^-1 (x, y) in frame k
  let worst = 0,
    errs = [];
  for (const { i, map } of r.maps) {
    if (!i) continue;
    const [ox, oy, deg] = POSES[i],
      a = (-deg * Math.PI) / 180,
      ca = Math.cos(a),
      sa = Math.sin(a),
      pt = [0, 0];
    for (let y = 8; y < H - 8; y += 4)
      for (let x = 8; x < W - 8; x += 4) {
        map(x, y, pt);
        const X = x - cx,
          Y = y - cy,
          d = Math.hypot(pt[0] - (ca * (X - ox) - sa * (Y - oy) + cx), pt[1] - (sa * (X - ox) + ca * (Y - oy) + cy));
        errs.push(d);
        worst = Math.max(worst, d);
      }
  }
  errs.sort((p, q) => p - q);
  check(
    'alignment within 0.05 px (median), 0.15 px (worst)',
    errs[errs.length >> 1] < 0.05 && worst < 0.15,
    'median ' + errs[errs.length >> 1].toFixed(3) + ', worst ' + worst.toFixed(3) + ' px',
  );
  check(
    'every frame but the one with the mover is mostly kept',
    R.frames.every((f, k) => k === 0 || k === 3 || f.kept > 0.85),
    R.frames.map(f => f.kept).join(' '),
  );
  const eSR = rmse(r.px, T, 2, null, true),
    eUp = rmse(upscale(FR[0], W, H, 2), T, 2),
    job = new S.Job();
  FR.forEach((px, k) => job.add(px, W, H));
  const st = job.run({ ref: 0 });
  const eSt = rmse(upscale(st.px, W, H, 2, true), T, 2);
  check('2x: closer to the scene than the reference frame enlarged (bicubic)', eSR < eUp * 0.8, 'RMS error ' + eSR.toFixed(2) + ' vs ' + eUp.toFixed(2));
  check('2x: closer to the scene than the ordinary stack enlarged', eSR < eSt * 0.92, eSR.toFixed(2) + ' vs ' + eSt.toFixed(2));
  const one = upscale(FR[0], W, H, 2),
    stu = upscale(st.px, W, H, 2, true);
  const pw = PATCH.map(q => [stripePower(r.px, T, 2, q, true), stripePower(one, T, 2, q), stripePower(stu, T, 2, q)]);
  const al = PATCH.map(q => {
    const [fx, fy] = alias(q);
    return [powerAt(r.px, T, 2, q, fx, fy, true), powerAt(one, T, 2, q, fx, fy), powerAt(stu, T, 2, q, fx, fy)];
  });
  check(
    "2x: stripes past one frame's resolution come back at their true frequency",
    (m => m(0) > 1.6 * m(1) && m(0) > 2.5 * m(2))(c => pw.reduce((t, p) => t + p[c], 0) / pw.length),
    pw.map(p => 'SR ' + p[0].toFixed(2) + ' / one ' + p[1].toFixed(2) + ' / stack ' + p[2].toFixed(2)).join(', '),
  );
  check(
    '2x: ... and not as their aliases (moiré)',
    al.every(p => p[0] < 0.5 * p[1]),
    al.map(p => 'SR ' + p[0].toFixed(2) + ' / one ' + p[1].toFixed(2) + ' / stack ' + p[2].toFixed(2)).join(', '),
  );
  let ge = 0,
    gn = 0; // where the mover was in frame 4: the output should be the scene without it
  for (let Y = 0; Y < T.h; Y++)
    for (let X = 0; X < T.w; X++) {
      const u = (X + 0.5) / 2 - 0.5,
        v = (Y + 0.5) / 2 - 0.5;
      if (Math.abs(u - MOVER.x) < MOVER.r - 4 && Math.abs(v - MOVER.y) < MOVER.r - 4)
        for (let c = 0; c < 3; c++) {
          const i = (Y * T.w + X) * 3 + c;
          ge += Math.abs(r.px[i] / 257 - T.px[i]);
          gn++;
        }
    }
  check('2x: no ghost of the subject that moved through one frame', ge / gn < 8, 'mean error there ' + (ge / gn).toFixed(2));
  const tif = await r.tif.arrayBuffer(),
    ifd = UTIF.decode(tif)[0];
  UTIF.decodeImage(tif, ifd);
  const back = new Uint16Array(ifd.data.buffer, ifd.data.byteOffset, ifd.data.length / 2);
  check('2x: the 16-bit TIFF reads back exactly', ifd.width === r.w && ifd.height === r.h && back.every((v, i) => v === r.px[i]), r.tif.size + ' bytes');
}
// ---- 1.5x ----------------------------------------------------------------------------------------------------------
{
  const T = truth(1.5),
    r = await sr(1.5),
    eSR = rmse(r.px, T, 1.5, null, true),
    eUp = rmse(upscale(FR[0], W, H, 1.5), T, 1.5);
  check('1.5x: the output is 1.5 times the size', r.w === Math.floor(1.5 * W) && r.h === Math.floor(1.5 * H), r.w + ' x ' + r.h);
  check('1.5x: closer to the scene than the reference frame enlarged', eSR < eUp * 0.85, eSR.toFixed(2) + ' vs ' + eUp.toFixed(2) + ', ' + r.report.ms + ' ms');
}
// ---- two frames is enough to run -----------------------------------------------------------------------------------
{
  const job = new S.Job();
  job.add(FR[0], W, H);
  job.add(FR[1], W, H);
  const r = await job.superres({ scale: 2, gpu: false });
  check('two frames make a 2x picture', r.w === 2 * W && r.tif.size > 1000);
}
console.log(fails ? fails + ' failed' : 'all passed');
process.exit(fails ? 1 : 0);
