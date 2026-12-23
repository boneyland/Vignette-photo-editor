// Canvas-2D fallback (no WebGL2): a reduced pipeline, honest about what is missing (docs/es-modules-migration.md, step 2.8).
import { clamp, lerp, $, ctx2d } from '../core/util.js';
import { LUT_N, PIVOT } from '../core/constants.js';
import { S, state } from '../core/state.js';
import { frameSize, effective, buildLut, darkKeep, wbGain, invFilm, film, toSRGB, toLin, I3 } from '../core/model.js';
import { glc } from './gl.js';
import { devIdentity, fullOut, cropMode, DPR, curZoom } from './render.js';

export function paintDemo2D(key, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = ctx2d(c);
  const g = x.createLinearGradient(0, 0, 0, h * 0.72);
  g.addColorStop(0, '#39486a');
  g.addColorStop(0.6, '#8f8c98');
  g.addColorStop(1, '#c9a78c');
  x.fillStyle = g;
  x.fillRect(0, 0, w, h);
  const sg = x.createRadialGradient(w * 0.63, h * 0.26, 0, w * 0.63, h * 0.26, h * 0.5);
  sg.addColorStop(0, 'rgba(255,236,200,.95)');
  sg.addColorStop(0.06, 'rgba(255,215,160,.55)');
  sg.addColorStop(1, 'rgba(255,200,150,0)');
  x.fillStyle = sg;
  x.fillRect(0, 0, w, h);
  const hz = h * 0.715;
  for (let i = 0; i < 7; i++) {
    const t = i / 6,
      base = hz - h * (0.3 - 0.27 * t),
      amp = h * (0.16 - 0.1 * t),
      v = Math.round(lerp(150, 28, Math.pow(t, 0.6)));
    x.fillStyle = 'rgb(' + Math.round(v * 0.92) + ',' + Math.round(v * 0.97) + ',' + Math.round(v * 1.08 + 8) + ')';
    x.beginPath();
    x.moveTo(0, hz);
    for (let px = 0; px <= w; px += 3) {
      const u = (px / w) * (2 + i * 1.3) + i * 7.1;
      const y = Math.abs(Math.sin(u * 1.7) * 0.5 + Math.sin(u * 4.3 + 1) * 0.28 + Math.sin(u * 9.1 + 2) * 0.12 + Math.sin(u * 23 + i) * 0.04);
      x.lineTo(px, base - y * amp);
    }
    x.lineTo(w, hz);
    x.fill();
  }
  x.save();
  x.translate(0, hz * 2);
  x.scale(1, -1);
  x.globalAlpha = 0.8;
  x.drawImage(c, 0, hz - (h - hz), w, h - hz, 0, hz - (h - hz), w, h - hz);
  x.restore();
  x.fillStyle = 'rgba(40,50,62,.35)';
  x.fillRect(0, hz, w, h - hz);
  const id = x.getImageData(0, 0, w, h),
    d = id.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 9;
    d[i] = d[i] * 0.72 + 14 + n;
    d[i + 1] = d[i + 1] * 0.72 + 15 + n;
    d[i + 2] = d[i + 2] * 0.74 + 18 + n;
  }
  x.putImageData(id, 0, 0);
  return c;
}
function geo2D(img, geo, w, h, full) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = ctx2d(c),
    [fw, fh] = frameSize(img, geo),
    cr = full ? [0, 0, 1, 1] : geo.crop,
    s = w / (cr[2] * fw);
  x.imageSmoothingQuality = 'high';
  x.scale(s, s);
  x.translate(-cr[0] * fw, -cr[1] * fh);
  x.translate(fw / 2, fh / 2);
  x.rotate((-geo.angle * Math.PI) / 180);
  x.scale(geo.flipH ? -1 : 1, geo.flipV ? -1 : 1);
  x.rotate((geo.rot * Math.PI) / 2);
  x.drawImage(img.bitmap, -img.w / 2, -img.h / 2, img.w, img.h);
  return c;
}
const LIN8 = new Float32Array(256);
for (let i = 0; i < 256; i++) LIN8[i] = toLin(i / 255);
export function cpuRender(img, p, w, h, full) {
  const before = geo2D(img, p.geo, w, h, full),
    after = document.createElement('canvas');
  after.width = w;
  after.height = h;
  const x = ctx2d(before, { willReadFrequently: true }),
    id = x.getImageData(0, 0, w, h),
    d = id.data;
  const e = effective(p),
    L = e._look,
    a = e._a;
  if (devIdentity(p, e)) {
    ctx2d(after).drawImage(before, 0, 0);
    return { before: geo2D(img, p.geo, w, h, full), after };
  } // nothing to develop: the same pixels as Before
  state.lutKey = '';
  const lut = /** @type {Float32Array} */ (buildLut(p, e, darkKeep(img.stats))); // not null: buildLut returns null only for an unchanged key, and lutKey was just cleared
  const wb = wbGain(e.temp / 100, e.tint / 100),
    ev = Math.pow(2, e.exposure),
    ce = Math.pow(2, (e.contrast / 100) * 0.72),
    hi = e.highlights / 100,
    sh = e.shadows / 100;
  const M = L.mtx || I3,
    mono = L.mono,
    sat = (1 + e.saturation / 100) * (1 + (L.sat || 0) * a),
    vib = e.vibrance / 100,
    vg = e.vignette / 100,
    vmid = 0.15 + (e.vigMid / 100) * 0.7,
    vf = 0.04 + (e.vigFeather / 100) * 0.5,
    gr = (e.grain / 100) * 0.2;
  const lutAt = (v, row, c) => lut[(row * LUT_N + Math.round(clamp(v, 0, 1) * (LUT_N - 1))) * 4 + c];
  const LP = Math.log2(PIVOT);
  for (let y = 0, i = 0; y < h; y++)
    for (let xx = 0; xx < w; xx++, i += 4) {
      let r = invFilm(LIN8[d[i]]) * wb[0] * ev,
        g = invFilm(LIN8[d[i + 1]]) * wb[1] * ev,
        b = invFilm(LIN8[d[i + 2]]) * wb[2] * ev;
      const Lb = Math.log2(0.2126 * r + 0.7152 * g + 0.0722 * b + 1e-3) - LP;
      const wS = (1 - clamp((Lb + 5) / 5.6, 0, 1)) * clamp((Lb + 12) / 4.5, 0, 1),
        wH = clamp((Lb + 0.4) / 4, 0, 1);
      const k = Math.pow(2, sh * 1.7 * wS + hi * 0.7 * wH * Math.max(4.52 - Lb, 0) + Math.min(hi, 0) * 0.9 * Math.max(Lb - 4.52, 0));
      r = PIVOT * Math.pow(Math.max(r * k, 0) / PIVOT, ce);
      g = PIVOT * Math.pow(Math.max(g * k, 0) / PIVOT, ce);
      b = PIVOT * Math.pow(Math.max(b * k, 0) / PIVOT, ce);
      if (a > 0) {
        const r2 = M[0] * r + M[1] * g + M[2] * b,
          g2 = M[3] * r + M[4] * g + M[5] * b,
          b2 = M[6] * r + M[7] * g + M[8] * b;
        r += (Math.max(r2, 0) - r) * a;
        g += (Math.max(g2, 0) - g) * a;
        b += (Math.max(b2, 0) - b) * a;
      }
      let R = lutAt(toSRGB(film(r)), 0, 0),
        G = lutAt(toSRGB(film(g)), 0, 1),
        B = lutAt(toSRGB(film(b)), 0, 2);
      if (a > 0) {
        R += (lutAt(R, 1, 0) - R) * a;
        G += (lutAt(G, 1, 1) - G) * a;
        B += (lutAt(B, 1, 2) - B) * a;
      }
      let Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
      if (mono && a > 0) {
        const ym = mono[0] * R + mono[1] * G + mono[2] * B;
        R += (ym - R) * a;
        G += (ym - G) * a;
        B += (ym - B) * a;
        Y = ym;
      }
      const ch = Math.max(R, G, B) - Math.min(R, G, B),
        s2 = sat * (1 + vib * (1 - clamp(ch / 0.5, 0, 1)));
      R = Y + (R - Y) * s2;
      G = Y + (G - Y) * s2;
      B = Y + (B - Y) * s2;
      if (vg) {
        const qx = (xx / w - 0.5) * 2,
          qy = (y / h - 0.5) * 2,
          dist = Math.hypot(qx, qy) / 1.4142,
          t = clamp((dist - vmid + vf) / (2 * vf), 0, 1),
          v = t * t * (3 - 2 * t),
          m = vg < 0 ? Math.pow(2, vg * 1.3 * v) : 1 + vg * 0.6 * v;
        R *= m;
        G *= m;
        B *= m;
      }
      if (gr) {
        const n = (Math.random() + Math.random() + Math.random() - 1.5) * gr;
        R += n;
        G += n;
        B += n;
      }
      d[i] = clamp(R, 0, 1) * 255 + 0.5;
      d[i + 1] = clamp(G, 0, 1) * 255 + 0.5;
      d[i + 2] = clamp(B, 0, 1) * 255 + 0.5;
    }
  ctx2d(after).putImageData(id, 0, 0);
  return { before: geo2D(img, p.geo, w, h, full), after };
}
// cpuRender's picture for a JPEG: one that is transparent goes on white (toBlob alone would put it on black)
export function cpuFlat(img, p, w, h) {
  const c = cpuRender(img, p, w, h, false).after;
  if (img.seeThrough) {
    const x = ctx2d(c);
    x.globalCompositeOperation = 'destination-over';
    x.fillStyle = '#fff';
    x.fillRect(0, 0, w, h);
    x.globalCompositeOperation = 'source-over';
  }
  return c;
}
state.r2d = null;
/** @type {CanvasRenderingContext2D | null} */
let x2d = null;
export function render2D() {
  const [ow, oh] = fullOut(),
    s = Math.min(1, 900 / Math.max(ow, oh));
  state.r2d = cpuRender(S.cur, state.P, Math.round(ow * s), Math.round(oh * s), cropMode());
}
// adds the pool of the original that hold-to-compare opens to the path, outlined as in FS_VIEW. w: wipeUniform()
function poolPath(x, r, w) {
  const [u, v, rad, t] = w;
  for (let i = 0; i < 180; i++) {
    const an = (i / 90) * Math.PI,
      e = rad * r[3] * (1 + 0.055 * Math.sin(an * 5 + t * 2.6) + 0.035 * Math.sin(an * 9 - t * 3.9) + 0.02 * Math.sin(an * 14 + t * 5.3));
    x[i ? 'lineTo' : 'moveTo'](r[0] + u * r[2] + e * Math.cos(an), r[1] + v * r[3] + e * Math.sin(an));
  }
  x.closePath();
}
/** @param {number[]} r the photo's place @param {number} split Before is shown left of it (0 to 1; 2: all of it) @param {number[] | null} [wipe] wipeUniform() */
export function view2D(r, split, wipe) {
  if (!x2d) x2d = ctx2d(glc);
  const d = DPR(),
    x = x2d;
  x.setTransform(d, 0, 0, d, 0, 0);
  x.fillStyle = '#101010';
  x.fillRect(0, 0, glc.width, glc.height);
  if (!state.r2d) return;
  x.imageSmoothingQuality = 'high';
  x.drawImage(state.r2d.after, r[0], r[1], r[2], r[3]);
  const pool = wipe && wipe[2] > 0 ? wipe : null;
  if (split > 0 || pool) {
    x.save();
    x.beginPath();
    if (split > 0) x.rect(r[0], r[1], Math.min(1, split) * r[2], r[3]);
    if (pool) poolPath(x, r, pool); // both turn clockwise, so where they overlap is still inside
    x.clip();
    x.fillRect(r[0], r[1], r[2], r[3]); // or After would show through a transparent photo
    x.drawImage(state.r2d.before, r[0], r[1], r[2], r[3]);
    x.restore();
  }
  const zt = S.zoom == null ? 'Fit' : Math.round(curZoom() * DPR() * 100) + '%';
  $('#zoomv').textContent = zt;
}
export function small2D() {
  if (!state.r2d) return null;
  const c = small2D.c || (small2D.c = document.createElement('canvas'));
  c.width = 320;
  c.height = 214;
  const x = ctx2d(c, { willReadFrequently: true });
  x.drawImage(state.r2d.after, 0, 0, 320, 214);
  return { px: x.getImageData(0, 0, 320, 214).data, w: 320, h: 214 };
}
/** @type {HTMLCanvasElement | undefined} small2D's canvas, made on first use */
small2D.c = undefined;
