// Impulse noise removal (the editor's own impulseDenoise, taken from js/app/cleanup.js) on a synthetic photo-like image with
// salt-and-pepper and random-valued impulse noise: quality (PSNR against the clean image) and speed, single thread.
// usage: npm run test:impulse   (node only, no browser)
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../js/app/cleanup.js', import.meta.url), 'utf8');
const a = html.indexOf('function impulseDenoise('),
  b = html.indexOf('\n}\n', a) + 2;
if (a < 0) {
  console.error('impulseDenoise not found in js/app/cleanup.js');
  process.exit(1);
}
const impulseDenoise = new Function(html.slice(a, b) + '\nreturn impulseDenoise;')();
// impulseRun as the editor runs it, with a stand-in for the worker pool (setPool)
const c = html.indexOf('async function impulseRun('),
  d = html.indexOf('\n}\n', c) + 2,
  e = html.indexOf('const IMP_HALO');
if (c < 0 || e < 0) {
  console.error('impulseRun not found in js/app/cleanup.js');
  process.exit(1);
}
const { impulseRun, setPool } = new Function(
  html.slice(a, b) +
    html.slice(e, html.indexOf('\n', e) + 1) +
    'const IMP = { seq: 0, failed: false, pool: null }; const impulsePool = () => IMP.pool;\n' +
    html.slice(c, d) +
    '\nreturn { impulseRun, setPool: p => { IMP.pool = p; IMP.failed = false; } };',
)();
// workers that run impulseDenoise on the message they are sent, a turn later, as real ones do; the one numbered bad fails
const fakePool = (n, bad = -1) =>
  Array.from({ length: n }, (_, j) => {
    const L = { message: [], error: [] };
    return {
      addEventListener: (t, f) => L[t].push(f),
      removeEventListener: (t, f) => {
        L[t] = L[t].filter(g => g !== f);
      },
      terminate() {},
      postMessage(m) {
        setTimeout(
          () => {
            if (j === bad) {
              [...L.error].forEach(f => f(new Error('out of memory')));
              return;
            }
            const n = impulseDenoise(new Uint8Array(m.buf), m.w, m.h, m.k, m.R, m.r0, m.r1);
            [...L.message].forEach(f => f({ data: { id: m.id, buf: m.buf, n } }));
          },
          5 * (n - j),
        );
      },
    };
  });
const K = s => +(7 - (5 * s) / 100).toFixed(2); // strength to threshold, as the editor maps it

let seed = 7;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
// smooth sky gradient, a sun disc, hills, a striped wall with fine texture, a bright clipped window, mild sensor noise
function scene(w, h) {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = x / w,
        v = y / h,
        i = (y * w + x) * 4;
      let r, g, bl;
      const hill = 0.55 + 0.08 * Math.sin(u * 9) + 0.04 * Math.sin(u * 23 + 1);
      if (v < hill) {
        r = 90 + 80 * v;
        g = 140 + 70 * v;
        bl = 220 - 30 * v;
        const d = Math.hypot(u - 0.75, v - 0.2);
        if (d < 0.06) r = g = bl = 255;
      } else {
        const t = Math.sin(x * 0.9) * Math.sin(y * 0.7);
        r = 60 + 30 * t + 40 * u;
        g = 90 + 25 * t;
        bl = 40 + 20 * t;
      }
      if (u > 0.1 && u < 0.35 && v > 0.62 && v < 0.95) {
        const s = Math.floor(x / 6) & 1 ? 170 : 110;
        r = s;
        g = s * 0.8;
        bl = s * 0.6;
        if (u > 0.18 && u < 0.26 && v > 0.7 && v < 0.8) r = g = bl = 255;
      }
      const n = gauss() * 2;
      px[i] = Math.max(0, Math.min(255, Math.round(r + n)));
      px[i + 1] = Math.max(0, Math.min(255, Math.round(g + n)));
      px[i + 2] = Math.max(0, Math.min(255, Math.round(bl + n)));
      px[i + 3] = 255;
    }
  return px;
}
const spn = (px, p) => {
  const o = px.slice();
  for (let i = 0; i < o.length; i += 4) if (rnd() < p) o[i] = o[i + 1] = o[i + 2] = rnd() < 0.5 ? 0 : 255;
  return o;
};
const rvin = (px, p) => {
  const o = px.slice();
  for (let i = 0; i < o.length; i += 4)
    if (rnd() < p) {
      o[i] = rnd() * 256;
      o[i + 1] = rnd() * 256;
      o[i + 2] = rnd() * 256;
    }
  return o;
};
const psnr = (x, y) => {
  let s = 0,
    n = 0;
  for (let i = 0; i < x.length; i++)
    if ((i & 3) !== 3) {
      const d = x[i] - y[i];
      s += d * d;
      n++;
    }
  return 10 * Math.log10(65025 / (s / n || 1e-9));
};

const results = [];
const check = (name, ok, info) => {
  results.push(ok);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : ''));
};
const W = 1600,
  H = 1200,
  clean = scene(W, H);
{
  const o = clean.slice(),
    n = impulseDenoise(o, W, H, K(50), 1);
  check(
    'a clean image is left almost untouched (strength 50)',
    n / (W * H) < 0.005 && psnr(clean, o) > 40,
    `${((n / W / H) * 100).toFixed(2)}% changed, ${psnr(clean, o).toFixed(1)} dB`,
  );
}
const cases = [
  ['salt and pepper', spn, 0.1, 1, 34],
  ['salt and pepper', spn, 0.3, 1, 28],
  ['salt and pepper', spn, 0.5, 2, 24],
  ['random-valued', rvin, 0.1, 1, 28],
];
for (const [name, fn, p, R, min] of cases) {
  const noisy = fn(clean, p),
    o = noisy.slice(),
    t0 = performance.now(),
    n = impulseDenoise(o, W, H, K(50), R),
    ms = performance.now() - t0;
  check(
    `${name} ${p * 100}%, ${2 * R + 1}x${2 * R + 1}`,
    psnr(clean, o) >= min,
    `${psnr(clean, noisy).toFixed(1)} -> ${psnr(clean, o).toFixed(1)} dB (need ${min}), ${n} px restored, ${ms.toFixed(0)} ms`,
  );
}
// in workers, as the editor runs it: 4 strips with the rows around them; and when one worker fails, the strips not yet
// back are done on the main thread from the original, not over a frame the others have already cleaned. Either way, the
// same result as in one piece
{
  const noisy = spn(clean, 0.1),
    ref = noisy.slice(),
    n0 = impulseDenoise(ref, W, H, K(50), 1);
  for (const [name, bad] of [
    ['4 workers', -1],
    ['4 workers, one of them fails', 1],
  ]) {
    const q = noisy.slice();
    setPool(fakePool(4, bad));
    let err = null,
      n = 0;
    try {
      n = await impulseRun(q, W, H, K(50), 1);
    } catch (e) {
      err = e;
    }
    let d = 0,
      y0 = -1;
    for (let i = 0; i < q.length; i++) {
      const e = Math.abs(q[i] - ref[i]);
      if (e > d) d = e;
      if (e > 0 && y0 < 0) y0 = Math.floor(i / 4 / W);
    }
    check(
      `impulse noise in workers (${W} x ${H}), ${name}: the same as in one piece`,
      !err && d === 0 && n === n0,
      err ? String(err) : `largest difference ${d}` + (y0 >= 0 ? `, first off from row ${y0}` : '') + `, ${n} px restored (in one piece ${n0})`,
    );
  }
  setPool(null);
}
for (const [w, h] of [
  [1024, 1024],
  [4096, 3072],
])
  for (const R of [1, 2]) {
    const img = spn(w === W ? clean : scene(w, h), 0.1),
      t0 = performance.now();
    impulseDenoise(img, w, h, K(50), R);
    console.log(
      `time  ${w}x${h} (${((w * h) / 1e6).toFixed(1)} MP), 10% salt and pepper, ${2 * R + 1}x${2 * R + 1}: ${(performance.now() - t0).toFixed(0)} ms on one thread`,
    );
  }
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
