// Auto's detectors (impulseEst, stripeEst, taken from js/vignette.js) on synthetic photos: they must find impulse noise
// and stripes when present, measure their direction and size, and stay quiet on clean, noisy and blocky photos.
// usage: npm run test:auto   (node only, no browser)
import fs from 'node:fs';
const js = fs.readFileSync(new URL('../js/vignette.js', import.meta.url), 'utf8');
const grab = name => { const a = js.indexOf('function ' + name + '('), b = js.indexOf('\n}\n', a) + 2; if (a < 0) { console.error(name + ' not found in js/vignette.js'); process.exit(1); } return js.slice(a, b); };
const { impulseEst, stripeEst } = new Function(grab('impulseEst') + grab('stripeEst') + '\nreturn { impulseEst, stripeEst };')();

let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const W = 2400, H = 1600;
// sky with a sun disc, hills with texture, a striped wall, horizontal blinds, sensor noise of sd ns
function scene(ns) { const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const u = x / W, v = y / H, i = (y * W + x) * 4; let r, g, b;
    const hill = 0.55 + 0.08 * Math.sin(u * 9) + 0.04 * Math.sin(u * 23 + 1);
    if (v < hill) { r = 90 + 80 * v; g = 140 + 70 * v; b = 220 - 30 * v; if (Math.hypot(u - 0.75, v - 0.2) < 0.06) r = g = b = 255; }
    else { const t = Math.sin(x * 0.9) * Math.sin(y * 0.7); r = 60 + 30 * t + 40 * u; g = 90 + 25 * t; b = 40 + 20 * t; }
    if (u > 0.1 && u < 0.35 && v > 0.62 && v < 0.95) { const s = (Math.floor(x / 6) & 1) ? 170 : 110; r = s; g = s * 0.8; b = s * 0.6; }
    if (u > 0.5 && u < 0.6) r = g = b = (Math.floor(y / 3) & 1) ? 150 : 60;
    const n = gauss() * ns; px[i] = r + n; px[i + 1] = g + n; px[i + 2] = b + n; px[i + 3] = 255; }
  return px; }
const spn = (px, p) => { const o = px.slice(); for (let i = 0; i < o.length; i += 4) if (rnd() < p) o[i] = o[i + 1] = o[i + 2] = rnd() < 0.5 ? 0 : 255; return o; };
const rvin = (px, p) => { const o = px.slice(); for (let i = 0; i < o.length; i += 4) if (rnd() < p) { o[i] = rnd() * 256; o[i + 1] = rnd() * 256; o[i + 2] = rnd() * 256; } return o; };
const str = (px, ar, ac) => { const ro = Float32Array.from({ length: H }, () => ar * gauss()), co = Float32Array.from({ length: W }, () => ac * gauss()), o = px.slice();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; for (let c = 0; c < 3; c++) o[i + c] = px[i + c] + ro[y] + co[x]; } return o; };

const results = []; const check = (name, ok, info) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : '')); };
const show = (a, s) => `impulse ${(a.r * 100).toFixed(3)}% (extremes ${(a.x * 100).toFixed(1)}%), stripes rows ${s.r.toFixed(2)} columns ${s.c.toFixed(2)}`;
const clean = scene(2), noisy = scene(8);
const blocky = clean.slice(); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, d = ((x >> 3) * 7 + (y >> 3) * 13) % 5 - 2; for (let c = 0; c < 3; c++) blocky[i + c] += d; }
for (const [name, px] of [['clean', clean], ['noisy (sd 8)', noisy], ['JPEG-like 8x8 blocks', blocky]]) {
  const t0 = performance.now(), a = impulseEst(px, W, H), s = (stripeEst(px, W, H) || { r: 0, c: 0 }), ms = performance.now() - t0;
  check(name + ": nothing found", a.r < 0.0015 && s.r < 0.25 && s.c < 0.25, show(a, s) + `, ${ms.toFixed(0)} ms for ${(W * H / 1e6).toFixed(1)} MP`);
}
for (const [name, px, lo, dense] of [['salt and pepper 0.5%', spn(clean, 0.005), 0.003, false], ['salt and pepper 10%', spn(clean, 0.1), 0.02, false], ['salt and pepper 30%', spn(clean, 0.3), 0.02, true], ['salt and pepper 50%', spn(noisy, 0.5), 0.02, true], ['random-valued 5%', rvin(clean, 0.05), 0.02, false]]) {
  const a = impulseEst(px, W, H), D = Math.max(a.r, a.r > 0.01 ? a.x : 0);
  check(name + ': found' + (dense ? ', dense' : ''), a.r >= lo && (D > 0.2) === dense, show(a, (stripeEst(px, W, H) || { r: 0, c: 0 })));
}
for (const [name, ar, ac, base] of [['rows 1 level', 1, 0, noisy], ['columns 1 level', 0, 1, noisy], ['rows and columns 2 levels', 2, 2, noisy], ['rows 0.5 level, clean', 0.5, 0, clean]]) {
  const px = str(base, ar, ac), s = (stripeEst(px, W, H) || { r: 0, c: 0 }), a = impulseEst(px, W, H);
  check('stripes ' + name + ': measured', Math.abs(s.r - ar) < 0.25 + 0.15 * ar && Math.abs(s.c - ac) < 0.25 + 0.15 * ac && a.r < 0.0015, show(a, s));
}
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
