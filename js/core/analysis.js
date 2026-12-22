// Picture analysis on the 320 px proxy: the sky mask, horizon, heal sources and EXIF (docs/es-modules-migration.md, step 1.8).
import { MASK_RES } from './constants.js';
import { clamp } from './util.js';
import { __last } from './state.js';
import { boxBlur, finishMask, guided, proxyPlanes, toLin, upsampleMask } from './model.js';

// ============================================================================
// Picture analysis that runs on the 320 px proxy: masks, horizon, heal sources, EXIF.
// ============================================================================
// Sky: grow from the top edge through smooth, similar pixels; thresholds follow the photo's own noise (the quietest
// part of the top band); sky boxed in by leaves is added where it matches; the sky stops at a sea horizon; clouds
// (holes that do not reach the ground) are filled; the result must look like sky (bright or blue) and must not run
// down to the bottom of the frame like a wall behind a person to count (tests/sky-mask.mjs).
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
  // the quietest quarter: leaves or a roofline along the top edge would otherwise set the noise floor
  const nf = top[(top.length * 0.25) | 0] || 0,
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
  // sky boxed in by trees or a frame of leaves (patches the top edge cannot reach through): smooth patches of the same
  // colour as the sky found so far, above the lowest of it, grown with the same tests. end: the row of a sea horizon
  // once one is found, or 0; nothing under it is grown into
  const boxedIn = end => {
    let c = 0,
      ml = 0,
      ma = 0,
      mb = 0,
      lo = 0;
    for (let i = 0; i < n; i++)
      if (m[i]) {
        c++;
        ml += Ls[i];
        ma += As[i];
        mb += Bs[i];
        lo = Math.max(lo, (i / w) | 0);
      }
    if (c > n * 0.01) {
      ml /= c;
      ma /= c;
      mb /= c;
      const seen = new Uint8Array(n),
        lab = new Int32Array(n);
      for (let s0 = 0; s0 < n; s0++) {
        if (m[s0] || seen[s0] || tex[s0] >= tT * 0.4 || Ls[s0] <= 0.22 * sc || ((s0 / w) | 0) > (end ? end - 1 : lo)) continue;
        // grow one patch
        qh = qt = 0;
        q[qt++] = s0;
        seen[s0] = 1;
        let pl = 0,
          pa = 0,
          pb = 0,
          py = 0;
        while (qh < qt) {
          const i = q[qh++],
            x = i % w,
            y = (i / w) | 0;
          pl += Ls[i];
          pa += As[i];
          pb += Bs[i];
          py += y;
          for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < (end || h) - 1 ? i + w : -1]) {
            if (j < 0 || m[j] || seen[j]) continue;
            const d = Math.abs(Ls[j] - Ls[i]) * 1.2 + Math.hypot(As[j] - As[i], Bs[j] - Bs[i]) * 2;
            // stricter on texture than the pass from the top: glittering water is smooth enough for that one
            if (d < dT && grad[j] < eT && tex[j] < tT * 0.4 && Ls[j] > 0.22 * sc) {
              seen[j] = 1;
              q[qt++] = j;
            }
          }
        }
        const k = qt;
        if (k < n * 0.004) continue; // under 0.4% of the frame: a gap between leaves, too small to judge
        const dc = Math.abs(pl / k - ml) * 1.2 + Math.hypot(pa / k - ma, pb / k - mb) * 2;
        // a sky patch sits high in the frame; water below the horizon matches its colour but not its place, so without
        // a horizon to go by the patch's middle has to be in the upper part.
        // 0.12 in the step distance's units: Beach's sky under the fronds is 0.07 from the sky above them
        if (dc < 0.12 && (end || py / k < h * 0.55)) for (let t = 0; t < k; t++) lab[q[t]] = 1;
      }
      for (let i = 0; i < n; i++) if (lab[i]) m[i] = 1;
    }
  };
  boxedIn(0);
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
    // and no darker than most of the sky: a hazy far ridge is as soft and as blue, but darker
    let sl0 = 0,
      c0 = 0;
    for (let i = 0; i < n; i++)
      if (m[i]) {
        sl0 += Ls[i];
        c0++;
      }
    const lf = c0 ? (sl0 / c0) * 0.8 : 0;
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
          if (d < dT * 3.2 && grad[j] < eT * 2.6 && tex[j] < tT * 1.8 && Ls[j] > Math.max(0.22 * sc, lf)) {
            m[j] = 1;
            q[qt++] = j;
          }
        }
      }
    }
  }
  // a sea or plain horizon: a row below which most sky columns turn darker, or change colour, by a clear step; calm water just under it
  // is as smooth as the sky and can be grown into, so cut the sky there
  const grown = m.slice(); // before the cut, for the wall test below
  for (let y = Math.max(3, Math.floor(h * 0.3)); y < h - 3; y++) {
    let cols = 0,
      dark = 0;
    for (let x = 0; x < w; x++) {
      if (!m[(y - 3) * w + x]) continue;
      cols++;
      const i = (y + 2) * w + x,
        j = (y - 2) * w + x;
      // a sky gradient darkens by under 0.01 in OKLab L over four rows. Pale water may not darken at all: at Beach's
      // horizon the colour (a, b) moves by over 0.01 in 95% of the columns, and in the rows of sky above it in 1%
      if (Ls[i] - Ls[j] < -0.025 || Math.hypot(As[i] - As[j], Bs[i] - Bs[j]) > 0.01) dark++;
    }
    if (cols > w * 0.3 && dark > cols * 0.5) {
      for (let i = y * w; i < n; i++) m[i] = 0;
      boxedIn(y); // the horizon tells sky from water: a pocket low in the frame (under Beach's umbrella) can join now
      break;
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
  // a wall around a subject runs down to the bottom of the frame; a sky stops at the horizon (unless it is blue: a
  // photo taken looking up)
  // the bottom 8% of rows, in more than 15% of the columns: walls reached it in 35-44% of them, skies in none
  let low = 0;
  for (let x = 0; x < w; x++)
    for (let y = Math.floor(h * 0.92); y < h; y++)
      if (grown[y * w + x]) {
        low++;
        break;
      }
  const wall = low > w * 0.15 && cover > 0 && sb / cover > -0.03;
  __last.sky = { cover: cover / n, L: cover ? sl / cover : 0, b: cover ? sb / cover : 0, warmFlat, wall, sc };
  if (!cover || cover > n * 0.97 || (sl / cover < 0.42 * sc && sb / cover > -0.02) || warmFlat || wall)
    return { raster: new Uint8Array(MASK_RES * MASK_RES), cover: 0 };
  let g = guided(Y, boxBlur(m, w, h, 1), w, h, Math.max(3, Math.round(w / 48)), 0.0008);
  for (let i = 0; i < n; i++) g[i] = clamp((g[i] - 0.25) / 0.5, 0, 1);
  // leaves as light as the sky: filled in as a cloud, or smoothed over, as the edges follow the lightness alone. Leaves
  // are finely textured, yellower than the sky and yellow in themselves (b), where a white cloud is grey, not red (a), as
  // clouds at sunset are, and not much lighter than the sky, as a golden cloud is. Beach's fronds: b up to 0.05, 0.03-0.08
  // above the sky's; a -0.01 to 0.003
  let ml = 0,
    mb = 0,
    c = 0;
  for (let i = 0; i < n; i++)
    if (pre[i]) {
      ml += L[i];
      mb += B[i];
      c++;
    }
  ml /= c || 1;
  mb /= c || 1;
  const ramp = (v, lo, hi) => clamp((v - lo) / (hi - lo), 0, 1),
    leaf = new Float32Array(n);
  for (let i = 0; i < n; i++)
    leaf[i] = ramp(B[i] - mb, 0.02, 0.04) * ramp(B[i], 0.003, 0.015) * ramp(A[i], 0.02, 0.01) * ramp(L[i] - ml, 0.07, 0.04) * ramp(tex[i], tT * 0.5, tT);
  g = finishMask(Y, g, w, h, o);
  for (let i = 0; i < n; i++) g[i] *= 1 - leaf[i];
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
const EXIF_TEXT = new Set(['make', 'model', 'software', 'taken', 'lens']);
// A number from an EXIF record, or 0 when it is not a finite number (a record saved in the library before readExif checked the types may hold a string).
export const exifNum = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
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
          // a tag keeps only the type it is meant to have: text from ASCII, numbers from the numeric types (anything else is dropped, not coerced)
          if (EXIF_TEXT.has(name)) {
            if (type === 2) out[name] = str(vp, cnt);
            continue;
          }
          if (!cnt) continue;
          const val = type === 1 ? v.getUint8(vp) : type === 3 ? u16(vp) : type === 4 ? u32(vp) : type === 5 ? rat(vp) : type === 10 ? rat(vp, true) : NaN;
          if (Number.isFinite(val)) out[name] = val;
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
  const a = [],
    text = t => (typeof t === 'string' ? t : ''),
    et = exifNum(x.exposureTime),
    fn = exifNum(x.fNumber),
    iso = exifNum(x.iso),
    fl = exifNum(x.focalLength);
  const cam = [text(x.make), text(x.model)]
    .filter(Boolean)
    .join(' ')
    .replace(/^(\S+) \1/i, '$1');
  if (cam) a.push(cam);
  if (text(x.lens)) a.push(text(x.lens));
  if (et > 0) a.push((et >= 0.4 ? +et.toFixed(1) : '1/' + Math.round(1 / et)) + ' s');
  if (fn > 0) a.push('f/' + +fn.toFixed(1));
  if (iso > 0) a.push('ISO ' + iso);
  if (fl > 0) a.push(Math.round(fl) + ' mm');
  return a.join('  ·  ');
}
