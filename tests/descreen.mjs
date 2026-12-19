// Descreen (the editor's own screenEst and descreenRows, taken from js/app/cleanup.js) on synthetic scans of printed pictures:
// it must find the halftone screen (one screen or four, resolved or undersampled, a whole picture or a picture on a page
// of type) and measure its pitch, find none on photo prints, type, tables or textures, remove the screen, leave the
// type beside it as it was, and give the same result in strips (as the workers run it) as in one piece. Speed is shown.
// usage: npm run test:descreen   (node only, no browser)
import fs from 'node:fs';
const js = fs.readFileSync(new URL('../js/app/cleanup.js', import.meta.url), 'utf8');
const grab = name => {
  const a = js.indexOf('function ' + name + '('),
    b = js.indexOf('\n}\n', a) + 2;
  if (a < 0) {
    console.error(name + ' not found in js/app/cleanup.js');
    process.exit(1);
  }
  return js.slice(a, b);
};
const one = name => {
  const a = js.indexOf('function ' + name + '(');
  if (a < 0) {
    console.error(name + ' not found');
    process.exit(1);
  }
  return js.slice(a, js.indexOf('\n', a) + 1);
};
// descreenRun as the editor runs it, with a stand-in for the worker pool (setPool)
const { screenEst, descreenRows, dsSpan, descreenRun, setPool } = new Function(
  grab('dsFFT') +
    grab('dsLoad') +
    one('dsWin') +
    grab('dsSpan') +
    one('dsPow') +
    grab('screenEst') +
    grab('dsBox') +
    grab('dsMask') +
    one('dsLinF') +
    one('dsEncF') +
    one('dsTab') +
    grab('descreenRows') +
    'const IMP = { seq: 0, failed: false, pool: null }; const impulsePool = () => IMP.pool;\nasync ' +
    grab('descreenRun') +
    '\nreturn { screenEst, descreenRows, dsSpan, descreenRun, setPool: p => { IMP.pool = p; IMP.failed = false; } };',
)();
// workers that run descreenRows on the message they are sent, a turn later, as real ones do; the one numbered bad fails
const fakePool = (n, bad = -1) =>
  Array.from({ length: n }, (_, j) => {
    const L = { message: [], error: [] };
    return {
      addEventListener: (t, f) => L[t].push(f),
      removeEventListener: (t, f) => {
        L[t] = L[t].filter(g => g !== f);
      },
      terminate() {},
      postMessage(d) {
        setTimeout(
          () => {
            if (j === bad) {
              [...L.error].forEach(f => f(new Error('out of memory')));
              return;
            }
            const n = descreenRows(new Uint8Array(d.buf), d.w, d.H, d.oy, d.r0, d.r1, d.N, d.peaks, d.fund, d.s, d.f0);
            [...L.message].forEach(f => f({ data: { id: d.id, buf: d.buf, n } }));
          },
          5 * (n - j),
        );
      },
    };
  });
const f0 = r => (r.pitch >= 2.6 && r.pitch <= 12 ? r.N / r.pitch : 0); // as screenF0 in the editor

let seed = 7;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
// a continuous-tone picture in 0..1 coordinates: sky, a face, hair, foliage, a striped shirt
function picture(u, v) {
  let r = 120 + 100 * (1 - v),
    g = 160 + 70 * (1 - v),
    b = 230 - 40 * v;
  if (v > 0.65) {
    r = 50 + 40 * Math.sin(u * 20);
    g = 110 + 30 * Math.sin(u * 13 + v * 9);
    b = 40;
  }
  const f = Math.hypot((u - 0.5) / 0.22, (v - 0.45) / 0.3);
  if (f < 1) {
    r = 225 - 50 * f;
    g = 175 - 50 * f;
    b = 145 - 40 * f;
  }
  if (f > 0.9 && f < 1.35 && v < 0.5) {
    r = 35;
    g = 25;
    b = 20;
  }
  if (u > 0.05 && u < 0.3 && v > 0.1 && v < 0.5) {
    const s = Math.sin(u * 600) > 0 ? 1 : 0.4;
    r = 200 * s;
    g = 60 * s;
    b = 60 * s;
  }
  return [r, g, b];
}
const ss = (a, c, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (c - a)));
  return t * t * (3 - 2 * t);
};
const INK = [
    [0, 160, 235],
    [235, 0, 140],
    [255, 240, 0],
    [25, 22, 25],
  ],
  CMYK = [15, 75, 0, 45];
// the printed colour at a point: round dots of pitch p (px) at the screen angles, cyan, magenta, yellow and black, or black only
function print(x, y, rgb, p, ang, mono) {
  const [r, g, b] = rgb.map(c => Math.max(0, Math.min(255, c)) / 255),
    o = [250, 249, 246];
  const k = mono ? 1 - (0.2126 * r + 0.7152 * g + 0.0722 * b) : 1 - Math.max(r, g, b),
    cov = mono ? [0, 0, 0, k] : k > 0.999 ? [0, 0, 0, 1] : [(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k];
  for (let i = mono ? 3 : 0; i < 4; i++) {
    const A = ((mono ? ang[0] : ang[i]) * Math.PI) / 180,
      ca = Math.cos(A),
      sa = Math.sin(A),
      px = (x * ca + y * sa) / p,
      py = (-x * sa + y * ca) / p;
    const rr = Math.sqrt(cov[i] / Math.PI),
      a = 1 - ss(rr - 0.06, rr + 0.06, Math.hypot(px - Math.round(px), py - Math.round(py)));
    for (let c = 0; c < 3; c++) o[c] *= 1 - a * (1 - INK[i][c] / 255);
  }
  return o;
}
// a scan: each pixel the mean of S x S points (the sensor's area), and noise
function scan(w, h, fn, S = 2, ns = 1.5) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const s = [0, 0, 0];
      for (let j = 0; j < S; j++)
        for (let i = 0; i < S; i++) {
          const c = fn(x + (i + 0.5) / S, y + (j + 0.5) / S);
          s[0] += c[0];
          s[1] += c[1];
          s[2] += c[2];
        }
      const n = gauss() * ns,
        k = (y * w + x) * 4;
      px[k] = s[0] / S / S + n;
      px[k + 1] = s[1] / S / S + n;
      px[k + 2] = s[2] / S / S + n;
      px[k + 3] = 255;
    }
  return px;
}
// type: lines 30 px apart, words of 2 to 9 letters 6 to 11 px wide, each letter a random 4 x 6 glyph
const hsh = (a, b) => {
  let t = (a * 374761393 + b * 668265263) >>> 0;
  t = ((t ^ (t >>> 13)) * 1274126177) >>> 0;
  return (t ^ (t >>> 16)) >>> 0;
};
const lines = new Map();
function ink(x, y, x0, x1, y0, y1) {
  x = Math.floor(x);
  y = Math.floor(y);
  if (x < x0 || x >= x1 || y < y0 || y >= y1) return false;
  const ln = Math.floor((y - y0) / 30),
    yy = (y - y0) % 30;
  if (yy >= 18) return false;
  let L = lines.get(ln);
  if (!L) {
    L = [];
    let p = x0,
      k = 0;
    while (p < x1) {
      const n = 2 + (hsh(ln, k++) % 8);
      for (let c = 0; c < n; c++) {
        const cw = 6 + (hsh(ln, k++) % 6);
        L.push([p, cw, hsh(ln, k++)]);
        p += cw;
      }
      p += 7 + (hsh(ln, k++) % 4);
    }
    lines.set(ln, L);
  }
  let lo = 0,
    hi = L.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (L[m][0] <= x) lo = m;
    else hi = m - 1;
  }
  const [p, cw, g] = L[lo];
  if (x >= p + cw - 1) return false;
  const gx = Math.floor(((x - p) * 4) / (cw - 1)),
    gy = Math.floor(yy / 3);
  return ((g >>> ((gy * 4 + gx) % 31)) & 1) === 1;
}
const W = 1600,
  H = 1200,
  PAPER = [250, 249, 246],
  TYPE = [14, 13, 15];
const PHOTO = [W * 0.5, 280, W - 60, H * 0.65]; // the picture on the page
function page(p) {
  lines.clear();
  return scan(W, H, (x, y) => {
    if (y > 60 && y < 200 && x > 60 && x < W - 60 && Math.floor((x - 60) / 110) % 4 !== 3 && (y < 170 || Math.floor((x - 60) / 55) % 2)) return TYPE;
    const [a, b, c, d] = PHOTO;
    if (x > a && x < c && y > b && y < d) return print(x, y, picture((x - a) / (c - a), (y - b) / (d - b)), p, CMYK);
    return ink(x, y, 60, W - 60, 260, H - 60) ? TYPE : PAPER;
  });
}
const results = [];
const check = (name, ok, info) => {
  results.push(ok);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : ''));
};
// the screen's strength: the power at its own frequencies (r.fund), summed over the frame's tiles, as found in px
function screenPower(px, r) {
  let s = 0;
  const N = r.N;
  for (let ty = 0; ty + N <= H; ty += N)
    for (let tx = 0; tx + N <= W; tx += N)
      for (const [u, v] of r.fund) {
        for (let c = 0; c < 3; c++) {
          let re = 0,
            im = 0;
          for (let y = 0; y < N; y++)
            for (let x = 0; x < N; x++) {
              const ph = (-2 * Math.PI * (u * y + v * x)) / N,
                val = px[((ty + y) * W + tx + x) * 4 + c];
              re += val * Math.cos(ph);
              im += val * Math.sin(ph);
            }
          s += re * re + im * im;
        }
      }
  return s;
}
const cases = [
  ['four-colour screens, 6 px', () => scan(W, H, (x, y) => print(x, y, picture(x / W, y / H), 6, CMYK)), 6],
  ['four-colour screens, 3.3 px', () => scan(W, H, (x, y) => print(x, y, picture(x / W, y / H), 3.3, CMYK)), 3.3],
  [
    'four-colour screens, 2.4 px (undersampled)',
    () =>
      scan(W, H, (x, y) =>
        print(
          x,
          y,
          picture(x / W, y / H),
          2.4,
          CMYK.map(a => a + 2),
        ),
      ),
    2.4,
  ],
  ['black screen at 45 degrees, 4.2 px (newspaper)', () => scan(W, H, (x, y) => print(x, y, picture(x / W, y / H), 4.2, [45], true)), 4.2],
  ['magazine page: type and a four-colour picture, 5 px', () => page(5), 5],
];
let px0 = 0,
  ms0 = 0;
for (const [name, make, pitch] of cases) {
  const px = make(),
    r = screenEst(px, W, H, false);
  check(
    name + ': screen found, pitch measured',
    r && Math.abs(r.pitch - pitch) < 0.06 * pitch,
    r
      ? `pitch ${r.pitch} px (printed ${pitch}), ${r.fund.length / 2} screen(s), ${r.peaks.length} peaks, in ${(r.share * 100).toFixed(0)}% of ${r.tiles} tiles`
      : 'none found',
  );
  if (!r) continue;
  const o = px.slice(),
    t1 = performance.now();
  descreenRows(o, W, H, 0, 0, H, r.N, r.peaks, r.fund, 0.6, f0(r));
  const ms = performance.now() - t1;
  px0 += W * H;
  ms0 += ms;
  if (name.startsWith('four-colour screens, 6')) {
    // the screen itself, measured where it was found
    const a = screenPower(px, r),
      b = screenPower(o, r);
    check(
      name + ': screen removed',
      b < a * 0.02,
      `power at the screen frequencies ${((b / a) * 100).toFixed(2)}% of before; ${ms.toFixed(0)} ms for ${((W * H) / 1e6).toFixed(1)} MP`,
    );
    // the light is kept: a dot screen's tone is the light its dots and paper reflect together (sRGB decoded, averaged, re-encoded)
    const lin = v => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      },
      enc = l => 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);
    const light = q => {
      let s = 0,
        m = 0,
        n = 0;
      for (let i = 0; i < W * H * 4; i += 4)
        for (let c = 0; c < 3; c++) {
          s += lin(q[i + c]);
          m += q[i + c];
          n++;
        }
      return [enc(s / n), m / n];
    };
    const [l0, m0] = light(px),
      [l1, m1] = light(o);
    check(
      name + ': brightness kept',
      Math.abs(l1 - l0) <= 1.5,
      `light ${l0.toFixed(1)} before, ${l1.toFixed(1)} after (mean stored value ${m0.toFixed(1)} -> ${m1.toFixed(1)})`,
    );
  }
  if (name.startsWith('magazine')) {
    const st = (x0, y0, x1, y1) => {
      let s = 0,
        n = 0,
        mx = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++)
          for (let c = 0; c < 3; c++) {
            const i = (y * W + x) * 4 + c,
              d = o[i] - px[i];
            s += d * d;
            n++;
            mx = Math.max(mx, Math.abs(d));
          }
      return { psnr: 10 * Math.log10(65025 / Math.max(1e-9, s / n)), mx };
    };
    const tc = st(70, 280, W * 0.5 - 140, H - 70),
      hd = st(60, 60, W - 60, 200);
    check(
      name + ': the type beside the picture is untouched',
      tc.psnr > 45 && hd.psnr > 40,
      `column of type ${tc.psnr.toFixed(1)} dB (largest change ${tc.mx}), headline ${hd.psnr.toFixed(1)} dB`,
    );
    // and in the picture, the fine dot pattern is gone: the difference from a 7 x 7 mean, before and after
    const hf = q => {
      let s = 0,
        n = 0;
      const [a, b, c, d] = PHOTO.map(Math.round);
      for (let y = b + 20; y < d - 20; y += 3)
        for (let x = a + 20; x < c - 20; x += 3) {
          let m = 0;
          for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) m += q[((y + j) * W + x + i) * 4 + 1];
          const dd = q[(y * W + x) * 4 + 1] - m / 49;
          s += dd * dd;
          n++;
        }
      return Math.sqrt(s / n);
    };
    const h0 = hf(px),
      h1 = hf(o);
    check(
      name + ': the dots in the picture are gone',
      h1 < h0 * 0.3,
      `fine detail (rms from a 7x7 mean) ${h0.toFixed(1)} before, ${h1.toFixed(1)} levels after`,
    );
    // in strips, as the workers run it: the same result
    const b = px.slice(),
      S = r.N / 2,
      row = W * 4,
      rows = Math.ceil(H / 3 / S) * S;
    for (let r0 = 0; r0 < H; r0 += rows) {
      const r1 = Math.min(H, r0 + rows),
        [lo, hi] = dsSpan(r0, r1, r.N, H),
        sl = px.slice(lo * row, hi * row);
      descreenRows(sl, W, H, lo, r0, r1, r.N, r.peaks, r.fund, 0.6, f0(r));
      b.set(sl.subarray((r0 - lo) * row, (r1 - lo) * row), r0 * row);
    }
    let d = 0;
    for (let i = 0; i < b.length; i++) d = Math.max(d, Math.abs(b[i] - o[i]));
    check(name + ': in strips the same as in one piece', d === 0, `largest difference ${d}`);
  }
}
// in workers, as the editor runs it: 1000 x 1540 in 4 workers leaves a last strip of 4 rows (1536 to 1540), whose tiles
// read rows mirrored back up past the bottom edge; and when one worker fails, the rest are thrown away and the frame is
// done once, on the main thread, from the original. Either way, the same result as in one piece
{
  const w = 1000,
    h = 1540,
    px = scan(w, h, (x, y) => print(x, y, picture(x / w, y / h), 6, CMYK)),
    r = screenEst(px, w, h, false);
  const o = { N: r.N, peaks: r.peaks, fund: r.fund, s: 0.6, f0: f0(r) },
    ref = px.slice();
  descreenRows(ref, w, h, 0, 0, h, r.N, r.peaks, r.fund, 0.6, f0(r));
  const cmp = q => {
    let d = 0,
      y0 = -1;
    for (let i = 0; i < q.length; i++) {
      const e = Math.abs(q[i] - ref[i]);
      if (e > d) d = e;
      if (e > 0 && y0 < 0) y0 = Math.floor(i / 4 / w);
    }
    return { d, y0 };
  };
  for (const [name, bad] of [
    ['4 workers, a last strip of 4 rows', -1],
    ['4 workers, one of them fails', 1],
  ]) {
    const q = px.slice();
    setPool(fakePool(4, bad));
    let err = null;
    try {
      await descreenRun(q, w, h, o);
    } catch (e) {
      err = e;
    }
    const { d, y0 } = cmp(q);
    check(
      `descreen in workers (${w} x ${h}), ${name}: the same as in one piece`,
      !err && d === 0,
      err ? String(err) : `largest difference ${d}` + (y0 >= 0 ? `, first off from row ${y0}` : ''),
    );
  }
  setPool(null);
}
// a scan made smaller after scanning (for the web, an email, a phone): a 4 px screen at 1/2 down to 1/4 of the size, so
// 2 px down to 1 px, at or past the sampling rate: the screen folds back over the picture as moiré. Made by an editor's
// resize (Lanczos or bicubic, widened to the scale), a plain canvas draw (bilinear from the nearest 2 x 2) and nearest neighbour
// (the worst: every dot edge kept, all folded back). The pattern: the difference from the picture resized without its
// screen, less its own local mean (so a tone shift does not count)
const kern = {
  lanczos: [
    3,
    x => {
      x = Math.abs(x);
      if (x < 1e-9) return 1;
      if (x >= 3) return 0;
      const p = Math.PI * x;
      return (3 * Math.sin(p) * Math.sin(p / 3)) / (p * p);
    },
  ],
  bicubic: [
    2,
    x => {
      x = Math.abs(x);
      return x < 1 ? 1.5 * x ** 3 - 2.5 * x * x + 1 : x < 2 ? -0.5 * x ** 3 + 2.5 * x * x - 4 * x + 2 : 0;
    },
  ],
  bilinear: [1, x => Math.max(0, 1 - Math.abs(x))],
  nearest: [0.5, x => (x >= -0.5 && x < 0.5 ? 1 : 0)],
};
function resize(src, w, h, w2, h2, kind, wide) {
  const [sup, f] = kern[kind];
  const pass = (s, n, m, lines, horiz) => {
    const sc = n / m,
      st = wide ? Math.max(1, sc) : 1,
      out = new Float32Array(m * lines * 3);
    for (let o = 0; o < m; o++) {
      const c = (o + 0.5) * sc - 0.5,
        a = Math.ceil(c - sup * st),
        b = Math.floor(c + sup * st),
        ws = [];
      let t = 0;
      for (let i = a; i <= b; i++) {
        const v = f((i - c) / st);
        ws.push(v);
        t += v;
      }
      for (let l = 0; l < lines; l++)
        for (let ch = 0; ch < 3; ch++) {
          let v = 0;
          for (let i = a; i <= b; i++) {
            const ii = Math.min(n - 1, Math.max(0, i));
            v += ws[i - a] * s[(horiz ? l * n + ii : ii * lines + l) * 3 + ch];
          }
          out[(horiz ? l * m + o : o * lines + l) * 3 + ch] = v / t;
        }
    }
    return out;
  };
  const s0 = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) s0[i * 3 + c] = src[i * 4 + c];
  const b = pass(pass(s0, w, w2, h, true), h, h2, w2, false),
    px = new Uint8ClampedArray(w2 * h2 * 4);
  for (let i = 0; i < w2 * h2; i++) {
    for (let c = 0; c < 3; c++) px[i * 4 + c] = Math.round(b[i * 3 + c]);
    px[i * 4 + 3] = 255;
  }
  return px;
}
function pattern(px, tr, w, h) {
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = px[i * 4 + 1] - tr[i * 4 + 1];
  let s = 0,
    n = 0;
  for (let y = 10; y < h - 10; y += 2)
    for (let x = 10; x < w - 10; x += 2) {
      let m = 0;
      for (let j = -7; j <= 7; j++) for (let i = -7; i <= 7; i += 7) m += d[(y + j) * w + x + i];
      const e = d[y * w + x] - m / 45;
      s += e * e;
      n++;
    }
  return Math.sqrt(s / n);
}
{
  const BW = 2400,
    BH = 1800,
    big = scan(BW, BH, (x, y) => print(x, y, picture(x / BW, y / BH), 4, CMYK)),
    truth = scan(BW, BH, (x, y) => picture(x / BW, y / BH), 1, 0);
  for (const [k, kind, wide, most] of [
    [0.5, 'lanczos', true, 0.3],
    [0.5, 'bicubic', true, 0.3],
    [0.5, 'nearest', false, 0.35],
    [0.4, 'bilinear', false, 0.45],
    [0.4, 'lanczos', true, 0.45],
    [0.3, 'nearest', false, 0.6],
    [0.25, 'bilinear', false, 0.6],
  ]) {
    const w = Math.round(BW * k),
      h = Math.round(BH * k),
      px = resize(big, BW, BH, w, h, kind, wide),
      tr = resize(truth, BW, BH, w, h, 'lanczos', true);
    const name = `a 4 px screen resized to ${k} (${w} x ${h}, ${kind}${wide ? '' : ', no prefilter'})`,
      r = screenEst(px, w, h, false);
    check(name + ': screen found', !!r, r ? `as ${r.pitch} px (folded), ${r.fund.length / 2} screen(s), tiles of ${r.N}` : 'none found');
    if (!r) continue;
    const o = px.slice();
    descreenRows(o, w, h, 0, 0, h, r.N, r.peaks, r.fund, 0.6, f0(r));
    const a = pattern(px, tr, w, h),
      b = pattern(o, tr, w, h);
    check(name + ': moiré reduced', b < a * most, `pattern ${a.toFixed(1)} levels before, ${b.toFixed(1)} after (at most ${most * 100}% asked)`);
  }
}
const quiet = [
  ['a photo print (continuous tone, grain)', () => scan(W, H, (x, y) => picture(x / W, y / H), 1, 2.5)],
  [
    'a page of type',
    () => {
      lines.clear();
      return scan(W, H, (x, y) => (ink(x, y, 60, W - 60, 100, H - 60) ? TYPE : PAPER));
    },
  ],
  [
    'type set in a grid (a table, monospace)',
    () =>
      scan(W, H, (x, y) => {
        const cx = Math.floor(x / 10),
          cy = Math.floor(y / 24),
          gx = Math.floor((x % 10) / 2),
          gy = Math.floor((y % 24) / 3);
        return y > 60 && x > 40 && x < W - 40 && gx < 4 && gy < 6 && (cx * 7919 + cy * 104729 + gx * 31 + gy * 17) % 5 < 2 ? TYPE : PAPER;
      }),
  ],
  [
    'a woven texture over half the frame',
    () =>
      scan(
        W,
        H,
        (x, y) => {
          const v = y / H;
          if (v < 0.55) return [90 + 80 * v, 140, 220];
          const t = Math.sin(x * 0.9) * Math.sin(y * 0.7);
          return [60 + 30 * t, 90 + 25 * t, 40 + 20 * t];
        },
        1,
        2,
      ),
  ],
  [
    'a photo with a striped wall and blinds',
    () =>
      scan(
        W,
        H,
        (x, y) => {
          const u = x / W,
            v = y / H;
          if (u > 0.1 && u < 0.35 && v > 0.62) {
            const s = Math.floor(x / 6) & 1 ? 170 : 110;
            return [s, s * 0.8, s * 0.6];
          }
          if (u > 0.5 && u < 0.6) {
            const s = Math.floor(y / 3) & 1 ? 150 : 60;
            return [s, s, s];
          }
          return picture(u, v);
        },
        1,
        2,
      ),
  ],
  [
    'JPEG-like 8x8 blocks',
    () => {
      const px = scan(W, H, (x, y) => picture(x / W, y / H), 1, 2);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4,
            d = (((x >> 3) * 7 + (y >> 3) * 13) % 5) - 2;
          for (let c = 0; c < 3; c++) px[i + c] += 2 * d;
        }
      return px;
    },
    true,
  ],
];
for (const [name, make, grid] of quiet) {
  const px = make(),
    t1 = performance.now(),
    r = screenEst(px, W, H, !!grid);
  check(name + ': no screen', !r, (r ? `taken for a screen of ${r.pitch} px` : 'none') + `, ${(performance.now() - t1).toFixed(0)} ms`);
}
// and the same, made smaller: a resize folds a fine texture back too, and a small copy is read in tiles of 128
for (const [name, make] of quiet.slice(0, 5))
  for (const [k, kind, wide] of [
    [0.5, 'nearest', false],
    [0.35, 'lanczos', true],
  ]) {
    const w = Math.round(W * k),
      h = Math.round(H * k),
      px = resize(make(), W, H, w, h, kind, wide),
      r = screenEst(px, w, h, false);
    check(`${name}, resized to ${k} (${kind}): no screen`, !r, r ? `taken for a screen of ${r.pitch} px` : 'none');
  }
console.log(`\nspeed: ${(ms0 / (px0 / 1e6)).toFixed(0)} ms per megapixel on one core (the editor runs it in up to 4 workers)`);
const failed = results.filter(x => !x).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
