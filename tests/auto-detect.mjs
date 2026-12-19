// Auto's detectors (impulseEst, stripeEst, printPeaks and printLevels, taken from js/core/model.js) on synthetic photos: they must find impulse noise
// and stripes when present, measure their direction and size, and stay quiet on clean, noisy and blocky photos.
// usage: npm run test:auto   (node only, no browser)
import fs from 'node:fs';
// one-line constants and helpers that have moved into modules (export is dropped when they are copied out)
const moved = ['../js/core/util.js', '../js/core/constants.js', '../js/core/model.js']
  .map(f => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/^export /gm, ''))
  .join('\n');
const grab = name => {
  const a = moved.indexOf('function ' + name + '('),
    b = moved.indexOf('\n}\n', a) + 2;
  if (a < 0) {
    console.error(name + ' not found in js/core/model.js');
    process.exit(1);
  }
  return moved.slice(a, b);
};
const { impulseEst, stripeEst, printPeaks, printLevels } = new Function(
  grab('impulseEst') + grab('stripeEst') + grab('printPeaks') + grab('printLevels') + '\nreturn { impulseEst, stripeEst, printPeaks, printLevels };',
)();

let seed = 7;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const W = 2400,
  H = 1600;
// sky with a sun disc, hills with texture, a striped wall, horizontal blinds, sensor noise of sd ns
function scene(ns) {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const u = x / W,
        v = y / H,
        i = (y * W + x) * 4;
      let r, g, b;
      const hill = 0.55 + 0.08 * Math.sin(u * 9) + 0.04 * Math.sin(u * 23 + 1);
      if (v < hill) {
        r = 90 + 80 * v;
        g = 140 + 70 * v;
        b = 220 - 30 * v;
        if (Math.hypot(u - 0.75, v - 0.2) < 0.06) r = g = b = 255;
      } else {
        const t = Math.sin(x * 0.9) * Math.sin(y * 0.7);
        r = 60 + 30 * t + 40 * u;
        g = 90 + 25 * t;
        b = 40 + 20 * t;
      }
      if (u > 0.1 && u < 0.35 && v > 0.62 && v < 0.95) {
        const s = Math.floor(x / 6) & 1 ? 170 : 110;
        r = s;
        g = s * 0.8;
        b = s * 0.6;
      }
      if (u > 0.5 && u < 0.6) r = g = b = Math.floor(y / 3) & 1 ? 150 : 60;
      const n = gauss() * ns;
      px[i] = r + n;
      px[i + 1] = g + n;
      px[i + 2] = b + n;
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
const str = (px, ar, ac) => {
  const ro = Float32Array.from({ length: H }, () => ar * gauss()),
    co = Float32Array.from({ length: W }, () => ac * gauss()),
    o = px.slice();
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) o[i + c] = px[i + c] + ro[y] + co[x];
    }
  return o;
};

const results = [];
const check = (name, ok, info) => {
  results.push(ok);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : ''));
};
const show = (a, s) => `impulse ${(a.r * 100).toFixed(3)}% (extremes ${(a.x * 100).toFixed(1)}%), stripes rows ${s.r.toFixed(2)} columns ${s.c.toFixed(2)}`;
const clean = scene(2),
  noisy = scene(8);
const blocky = clean.slice();
for (let y = 0; y < H; y++)
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4,
      d = (((x >> 3) * 7 + (y >> 3) * 13) % 5) - 2;
    for (let c = 0; c < 3; c++) blocky[i + c] += d;
  }
for (const [name, px] of [
  ['clean', clean],
  ['noisy (sd 8)', noisy],
  ['JPEG-like 8x8 blocks', blocky],
]) {
  const t0 = performance.now(),
    a = impulseEst(px, W, H),
    s = stripeEst(px, W, H) || { r: 0, c: 0 },
    ms = performance.now() - t0;
  check(name + ': nothing found', a.r < 0.0015 && s.r < 0.25 && s.c < 0.25, show(a, s) + `, ${ms.toFixed(0)} ms for ${((W * H) / 1e6).toFixed(1)} MP`);
}
for (const [name, px, lo, dense] of [
  ['salt and pepper 0.5%', spn(clean, 0.005), 0.003, false],
  ['salt and pepper 10%', spn(clean, 0.1), 0.02, false],
  ['salt and pepper 30%', spn(clean, 0.3), 0.02, true],
  ['salt and pepper 50%', spn(noisy, 0.5), 0.02, true],
  ['random-valued 5%', rvin(clean, 0.05), 0.02, false],
]) {
  const a = impulseEst(px, W, H),
    D = Math.max(a.r, a.r > 0.01 ? a.x : 0);
  check(name + ': found' + (dense ? ', dense' : ''), a.r >= lo && D > 0.2 === dense, show(a, stripeEst(px, W, H) || { r: 0, c: 0 }));
}
for (const [name, ar, ac, base] of [
  ['rows 1 level', 1, 0, noisy],
  ['columns 1 level', 0, 1, noisy],
  ['rows and columns 2 levels', 2, 2, noisy],
  ['rows 0.5 level, clean', 0.5, 0, clean],
]) {
  const px = str(base, ar, ac),
    s = stripeEst(px, W, H) || { r: 0, c: 0 },
    a = impulseEst(px, W, H);
  check('stripes ' + name + ': measured', Math.abs(s.r - ar) < 0.25 + 0.15 * ar && Math.abs(s.c - ac) < 0.25 + 0.15 * ac && a.r < 0.0015, show(a, s));
}
// prints: a page (paper, a headline, lines of type, a photo from the scene above) must be taken for a print, with its
// paper and ink levels; the scene, as shot and pushed one and two stops over, must not
const hist = (px, ev = 0) => {
  const hs = new Uint32Array(256),
    k = 2 ** ev,
    f = v => {
      v = Math.max(0, Math.min(255, v)) / 255;
      const l = Math.min(1, (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * k);
      return l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;
    };
  for (let i = 0; i < px.length; i += 4) hs[Math.round(255 * (0.2126 * f(px[i]) + 0.7152 * f(px[i + 1]) + 0.0722 * f(px[i + 2])))]++;
  return hs;
};
function page(paper, ns) {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let v = [paper, paper - 1, paper - 4];
      const head = y > 60 && y < 220 && x > 80 && x < W - 80 && Math.floor(x / 120) % 5 !== 4,
        text = y > 280 && y < H - 60 && x > 80 && x < W / 2 - 40 && (y - 280) % 30 < 14 && (Math.floor(x / 37) * 5 + Math.floor(y / 30) * 3) % 9 !== 0;
      if (head || text) v = [15, 14, 16];
      else if (x >= W / 2 && x < W - 80 && y > 280 && y < H - 60) {
        const j = (((y - 280) * 2 * W + (x - W / 2) * 2) * 4) % clean.length;
        v = [clean[j], clean[j + 1], clean[j + 2]];
      }
      const n = gauss() * ns;
      px[i] = v[0] + n;
      px[i + 1] = v[1] + n;
      px[i + 2] = v[2] + n;
      px[i + 3] = 255;
    }
  return px;
}
for (const [name, px] of [
  ['page, white paper', page(250, 1.6)],
  ['page, grey paper (224)', page(224, 1.6)],
  ['page, clipped paper', page(262, 1.6)],
  ['page, noisy paper', page(244, 5)],
]) {
  const f = printPeaks(hist(px), W * H),
    r = printLevels(f);
  check(
    name + ': a print',
    r && r.white > 0.85 && r.black < 0.1,
    `paper ${(f.paperY * 255).toFixed(0)} (${(f.paper * 100).toFixed(0)}%, narrow ${f.paperFlat.toFixed(2)}), ink ${(f.inkY * 255).toFixed(0)} (${(f.ink * 100).toFixed(0)}%, ${(f.inkFlat * 100).toFixed(0)}% of the darks), mid ${(f.mid * 100).toFixed(0)}%`,
  );
}
for (const ev of [0, 1, 2]) {
  const f = printPeaks(hist(noisy, ev), W * H);
  check(
    'scene' + (ev ? ' +' + ev + ' EV' : '') + ': not a print',
    !printLevels(f),
    `paper ${(f.paperY * 255).toFixed(0)} (${(f.paper * 100).toFixed(0)}%, narrow ${f.paperFlat.toFixed(2)}), ink ${(f.inkY * 255).toFixed(0)} (${(f.inkFlat * 100).toFixed(0)}% of the darks), mid ${(f.mid * 100).toFixed(0)}%`,
  );
}
// Auto on a print: Whites and Blacks bend the curve as y = x + whites/400 x^2 + blacks/400 (1 - x)^2, both sliders
// within their ranges. The paper has to land on white, and where the sliders cannot take the ink to black (greyish
// ink), Auto and Fix it must not say they did (printTone's black is what they say)
{
  const all = moved;
  const line = s => {
    const a = all.indexOf(s);
    if (a < 0) {
      console.error(s + ' not found');
      process.exit(1);
    }
    return all.slice(a, all.indexOf('\n', a) + 1);
  };
  const has = n => moved.includes('function ' + n + '(');
  const { autoParams, printTone } = new Function(
    ['const clamp =', 'const FILM_W =', 'const W2 =', 'const toLin =', 'const toSRGB =', 'const film =', 'const invFilm ='].map(line).join('') +
      'const fullTails = () => null;\n' +
      line('function printRange(') +
      grab('printLevels') +
      (has('printTone') ? grab('printTone') : 'const printTone = null;\n') +
      grab('autoParams') +
      '\nreturn { autoParams, printTone };',
  )();
  const curve = (o, x) => Math.min(1, Math.max(0, x + (o.whites / 400) * x * x + (o.blacks / 400) * (1 - x) * (1 - x)));
  for (const [pY, kY] of [
    [0.99, 0.02],
    [0.98, 0.06],
    [0.95, 0.12],
    [0.92, 0.17],
    [0.9, 0.25],
    [0.86, 0.2],
    [0.83, 0.1],
    [0.83, 0.25],
  ]) {
    const st = {
      paperY: pY,
      paper: 0.5,
      paperFlat: 0.8,
      inkY: kY,
      ink: 0.1,
      inkFlat: 0.7,
      mid: 0.1,
      p01: kY,
      p10: kY + 0.05,
      p50: 0.8,
      p90: pY,
      p99: pY + 0.01,
      pCap: pY,
      fracHi: 0,
      fracLo: 0.1,
      chroma: 0.02,
      darkLow: 0.1,
    };
    const lv = printLevels(st),
      o = autoParams(st),
      said = printTone ? printTone(lv).black : true; // before printTone, Auto always said black
    const over = (lv.white + (o.whites / 400) * lv.white ** 2 + (o.blacks / 400) * (1 - lv.white) ** 2) * 255; // past white, the light tones next to the paper clip too
    const pw = curve(o, lv.white) * 255,
      kb = curve(o, lv.black) * 255,
      reach = o.whites <= 100 && o.whites >= 0 && o.blacks >= -100 && o.blacks <= 0;
    check(
      `print, paper ${(pY * 255).toFixed(0)} ink ${(kY * 255).toFixed(0)}: paper on white` + (said ? ', ink on black' : ', ink not said to be black'),
      reach && (pw >= 254 || o.whites === 100) && over <= 256.5 && (said ? kb <= 1.5 : kb > 1.5),
      `whites ${o.whites}, blacks ${o.blacks}: paper to ${over.toFixed(1)}, ink to ${kb.toFixed(1)}`,
    );
  }
}
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
