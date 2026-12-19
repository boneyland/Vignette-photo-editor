// Picture analysis on the 320 px proxy: the sky mask, horizon, heal sources and EXIF (docs/es-modules-migration.md, step 1.8).
import { MASK_RES } from './constants.js';
import { clamp } from './util.js';
import { __last } from './state.js';
import { boxBlur, finishMask, guided, proxyPlanes, toLin, upsampleMask } from './model.js';

// ============================================================================
// Picture analysis that runs on the 320 px proxy: masks, horizon, heal sources, EXIF.
// ============================================================================
// Sky: grow from the top edge through smooth, similar pixels; thresholds follow the photo's own noise; clouds
// (holes that do not reach the ground) are filled; the result must look like sky (bright or blue) to count.
export function skyMask(img, o) {
  o = o || {};
  const { Y, L, A, B, w, h } = proxyPlanes(img),
    n = w * h;
  const Ls = boxBlur(L, w, h, 1),
    As = boxBlur(A, w, h, 1),
    Bs = boxBlur(B, w, h, 1),
    grad = new Float32Array(n);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      grad[i] = Math.abs(Ls[i + 1] - Ls[i - 1]) + Math.abs(Ls[i + w] - Ls[i - w]);
    }
  const tex = boxBlur(grad, w, h, 2);
  const top = [];
  for (let y = 1; y < Math.max(3, h * 0.1); y++) for (let x = 1; x < w - 1; x += 2) top.push(grad[y * w + x]);
  top.sort((a, b) => a - b);
  const nf = top[top.length >> 1] || 0,
    eT = o.e || Math.max(0.02, nf * 3.4),
    tT = Math.max(0.055, nf * 4.5),
    dT = o.d || Math.max(0.017, nf * 2.6);
  // an underexposed frame still has a sky: brightness tests are relative to the frame's own near-white
  const srt = Float32Array.from(L).sort(),
    sc = clamp(srt[(n * 0.98) | 0] / 0.9, 0.3, 1);
  const m = new Float32Array(n),
    q = new Int32Array(n);
  let qh = 0,
    qt = 0;
  for (let x = 0; x < w; x++) {
    const i = w + x;
    if (tex[i] < tT && Ls[i] > 0.25 * sc) {
      m[i] = 1;
      m[x] = 1;
      q[qt++] = i;
    }
  }
  while (qh < qt) {
    const i = q[qh++],
      x = i % w,
      y = (i / w) | 0;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
      if (j < 0 || m[j]) continue;
      const d = Math.abs(Ls[j] - Ls[i]) * 1.2 + Math.hypot(As[j] - As[i], Bs[j] - Bs[i]) * 2;
      if (d < dT && grad[j] < eT && tex[j] < tT && Ls[j] > 0.22 * sc) {
        m[j] = 1;
        q[qt++] = j;
      }
    }
  }
  // second, looser pass for soft-edged clouds that touch the skyline: only above the horizon the strict pass found,
  // only across soft edges (a roofline or a ridge is a hard step and still stops it)
  {
    const bot = [];
    for (let x = 0; x < w; x++) {
      let b = -1;
      for (let y = 0; y < h; y++) if (m[y * w + x]) b = y;
      if (b >= 0) bot.push(b);
    }
    bot.sort((a, b) => a - b);
    const hz = bot.length > w * 0.3 ? bot[(bot.length * 0.9) | 0] : -1;
    qh = qt = 0;
    if (hz > 0) {
      for (let i = 0; i < n; i++) if (m[i]) q[qt++] = i;
      while (qh < qt) {
        const i = q[qh++],
          x = i % w,
          y = (i / w) | 0;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < hz ? i + w : -1]) {
          if (j < 0 || m[j]) continue;
          const d = Math.abs(Ls[j] - Ls[i]) * 1.2 + Math.hypot(As[j] - As[i], Bs[j] - Bs[i]) * 2;
          if (d < dT * 3.2 && grad[j] < eT * 2.6 && tex[j] < tT * 1.8 && Ls[j] > 0.22 * sc) {
            m[j] = 1;
            q[qt++] = j;
          }
        }
      }
    }
  }
  // anything that is not sky and cannot reach the bottom edge is a cloud: fill it
  const gnd = new Uint8Array(n);
  qh = qt = 0;
  for (let x = 0; x < w; x++) {
    const i = (h - 1) * w + x;
    if (!m[i]) {
      gnd[i] = 1;
      q[qt++] = i;
    }
  }
  while (qh < qt) {
    const i = q[qh++],
      x = i % w,
      y = (i / w) | 0;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1])
      if (j >= 0 && !m[j] && !gnd[j]) {
        gnd[j] = 1;
        q[qt++] = j;
      }
  }
  const pre = m.slice();
  let cover = 0,
    sl = 0,
    sb = 0;
  for (let i = 0; i < n; i++) {
    if (!gnd[i]) m[i] = 1;
    if (m[i]) {
      cover++;
      sl += L[i];
      sb += B[i];
    }
  }
  // a warm, mid-toned, even area at the top of the frame is a wall or a ceiling, not sky: a real warm sky varies a lot
  let warmFlat = false;
  if (cover && sb / cover > 0.015 && sl / cover < 0.88) {
    let c = 0,
      ml = 0,
      ma = 0,
      mb = 0,
      vl = 0,
      vc = 0; // measured on the grown area, before clouds were filled in
    for (let i = 0; i < n; i++)
      if (pre[i]) {
        c++;
        ml += L[i];
        ma += A[i];
        mb += B[i];
      }
    ml /= c;
    ma /= c;
    mb /= c;
    for (let i = 0; i < n; i++)
      if (pre[i]) {
        vl += (L[i] - ml) * (L[i] - ml);
        vc += (A[i] - ma) * (A[i] - ma) + (B[i] - mb) * (B[i] - mb);
      }
    warmFlat = Math.sqrt(vl / c) + Math.sqrt(vc / c) * 2 < 0.06 * sc;
    __last.skyVar = Math.sqrt(vl / c) + Math.sqrt(vc / c) * 2;
  }
  __last.sky = { cover: cover / n, L: cover ? sl / cover : 0, b: cover ? sb / cover : 0, warmFlat, sc };
  if (!cover || cover > n * 0.97 || (sl / cover < 0.42 * sc && sb / cover > -0.02) || warmFlat)
    return { raster: new Uint8Array(MASK_RES * MASK_RES), cover: 0 };
  let g = guided(Y, boxBlur(m, w, h, 1), w, h, Math.max(3, Math.round(w / 48)), 0.0008);
  for (let i = 0; i < n; i++) g[i] = clamp((g[i] - 0.25) / 0.5, 0, 1);
  g = finishMask(Y, g, w, h, o);
  return { raster: upsampleMask(g, w, h), cover: cover / n };
}
// Horizon: the tilt (within ±12°) at which horizontal edges line up best. Returns degrees to straighten by, or null.
export function findHorizon(img, info) {
  // info, if given, gets { conf }: how far the best angle's line energy beats level (1 = no better)
  const { L, w, h } = proxyPlanes(img),
    Ls = boxBlur(L, w, h, 1);
  const pts = [];
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x,
        gy = Ls[i + w] - Ls[i - w],
        gx = Ls[i + 1] - Ls[i - 1];
      const mag = Math.abs(gy);
      if (mag > 0.035 && mag > Math.abs(gx) * 1.6) pts.push(x - w / 2, y - h / 2, mag);
    }
  if (pts.length < 150) return null;
  let best = -1,
    ba = 0,
    flat = 0;
  const bins = new Float32Array(h * 2 + 8);
  for (let a = -12; a <= 12.001; a += 0.25) {
    const t = Math.tan((a * Math.PI) / 180);
    bins.fill(0);
    for (let k = 0; k < pts.length; k += 3) {
      const r = pts[k + 1] - pts[k] * t + h;
      bins[clamp(Math.round(r), 0, bins.length - 1)] += pts[k + 2];
    }
    let s = 0;
    for (let i = 0; i < bins.length; i++) s += bins[i] * bins[i];
    if (s > best) {
      best = s;
      ba = a;
    }
    if (Math.abs(a) < 0.01) flat = s;
  }
  if (info) info.conf = flat > 0 ? best / flat : 0;
  if (best < flat * 1.04 && Math.abs(ba) > 0.01) return 0; // no clear winner: leave it level
  return ba;
}
// Heal: choose where to copy from. Try a ring of offsets around the spot and take the smoothest patch whose
// surroundings match the spot's surroundings; return the offset and the brightness ratio to blend it in.
export function healSource(img, x, y, r) {
  const { px, w, h } = img.proxy,
    asp = img.w / img.h;
  const lum = (u, v) => {
    const X = clamp(Math.round(u * (w - 1)), 0, w - 1),
      Yy = clamp(Math.round(v * (h - 1)), 0, h - 1),
      i = (Yy * w + X) * 4;
    return toLin(px[i] / 255) * 0.2126 + toLin(px[i + 1] / 255) * 0.7152 + toLin(px[i + 2] / 255) * 0.0722;
  };
  const ring = (cx, cy, rr) => {
    let s = 0,
      s2 = 0,
      n = 0;
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * 6.2832,
        v = lum(cx + (Math.cos(a) * rr) / asp, cy + Math.sin(a) * rr);
      s += v;
      s2 += v * v;
      n++;
    }
    return [s / n, Math.sqrt(Math.max(0, s2 / n - (s * s) / n / n))];
  };
  const patch = (cx, cy) => {
    let s = 0,
      s2 = 0,
      n = 0;
    for (let k = 0; k < 9; k++) {
      const v = lum(cx + (((k % 3) - 1) * r * 0.5) / asp, cy + (((k / 3) | 0) - 1) * r * 0.5);
      s += v;
      s2 += v * v;
      n++;
    }
    return [s / n, Math.sqrt(Math.max(0, s2 / n - (s * s) / n / n))];
  };
  const around = ring(x, y, r * 1.5);
  /** @type {{ cost: number, dx: number, dy: number, m: number } | null} */
  let best = null;
  for (const d of [2.4, 3.4])
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * 6.2832,
        dx = (Math.cos(a) * r * d) / asp,
        dy = Math.sin(a) * r * d,
        sx = x + dx,
        sy = y + dy;
      if (sx < 0.01 || sx > 0.99 || sy < 0.01 || sy > 0.99) continue;
      const p = patch(sx, sy),
        cost = p[1] * 3 + Math.abs(p[0] - around[0]) + d * 0.002;
      if (!best || cost < best.cost) best = { cost, dx, dy, m: p[0] };
    }
  const b = best || { dx: (r * 2.4) / asp, dy: 0, m: around[0] };
  return { dx: b.dx, dy: b.dy, g: clamp(around[0] / Math.max(b.m, 1e-4), 0.7, 1.4) };
}
// EXIF, read from the JPEG's APP1 segment here in the page. Returns {} when there is none.
export function readExif(buf) {
  const out = {};
  try {
    const v = new DataView(buf),
      m0 = v.getUint16(0);
    if (m0 === 0x4949 || m0 === 0x4d4d) {
      parse(0);
      return out;
    } // a TIFF is its own EXIF block
    if (m0 !== 0xffd8) return out;
    let o = 2;
    while (o + 4 < v.byteLength) {
      const mk = v.getUint16(o),
        len = v.getUint16(o + 2);
      if ((mk & 0xff00) !== 0xff00) break;
      if (mk === 0xffe1 && v.getUint32(o + 4) === 0x45786966) {
        parse(o + 10);
        break;
      }
      if (mk === 0xffda) break;
      o += 2 + len;
    }
    function parse(t) {
      const le = v.getUint16(t) === 0x4949,
        u16 = p => v.getUint16(p, le),
        u32 = p => v.getUint32(p, le);
      const str = (p, n) => {
        let s = '';
        for (let i = 0; i < n && p + i < v.byteLength; i++) {
          const c = v.getUint8(p + i);
          if (!c) break;
          s += String.fromCharCode(c);
        }
        return s
          .replace(/[^\x20-\x7e]/g, '')
          .trim()
          .slice(0, 60);
      };
      const rat = (p, sg) => {
        const a = sg ? v.getInt32(p, le) : u32(p),
          b = sg ? v.getInt32(p + 4, le) : u32(p + 4);
        return b ? a / b : 0;
      };
      const ifd = (p, tags) => {
        if (p + 2 > v.byteLength) return;
        const n = Math.min(u16(p), 200);
        for (let i = 0; i < n; i++) {
          const e = p + 2 + i * 12;
          if (e + 12 > v.byteLength) return;
          const tag = u16(e),
            type = u16(e + 2),
            cnt = u32(e + 4),
            name = tags[tag];
          if (!name) continue;
          const sz = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8][type] || 1,
            vp = cnt * sz > 4 ? t + u32(e + 8) : e + 8;
          if (vp + cnt * sz > v.byteLength) continue;
          out[name] =
            type === 2 ? str(vp, cnt) : type === 3 ? u16(vp) : type === 4 ? u32(vp) : type === 5 ? rat(vp) : type === 10 ? rat(vp, true) : v.getUint8(vp);
        }
      };
      ifd(t + u32(t + 4), { 0x010f: 'make', 0x0110: 'model', 0x0112: 'orientation', 0x8769: 'exifIFD', 0x0131: 'software' });
      if (out.exifIFD)
        ifd(t + out.exifIFD, {
          0x829a: 'exposureTime',
          0x829d: 'fNumber',
          0x8827: 'iso',
          0x9003: 'taken',
          0x920a: 'focalLength',
          0xa434: 'lens',
          0xa405: 'focal35',
          0x9204: 'bias',
        });
      delete out.exifIFD;
    }
  } catch (e) {}
  return out;
}
export function exifLine(x) {
  // "Camera · lens · 1/250 s · f/2.8 · ISO 400 · 35 mm"
  if (!x) return '';
  const a = [];
  const cam = [x.make, x.model]
    .filter(Boolean)
    .join(' ')
    .replace(/^(\S+) \1/i, '$1');
  if (cam) a.push(cam);
  if (x.lens) a.push(x.lens);
  if (x.exposureTime) a.push((x.exposureTime >= 0.4 ? +x.exposureTime.toFixed(1) : '1/' + Math.round(1 / x.exposureTime)) + ' s');
  if (x.fNumber) a.push('f/' + +x.fNumber.toFixed(1));
  if (x.iso) a.push('ISO ' + x.iso);
  if (x.focalLength) a.push(Math.round(x.focalLength) + ' mm');
  return a.join('  ·  ');
}
