// Drawn selections (masks of type `area`): their outlines drawn at the size being rendered, so that an edge is as sharp in a
// full-size export as in the view. The geometry's matrix takes straight lines to straight lines, so the outlines are moved into
// the frame (or the export tile) and filled there, one texel for each pixel of it: the shaders read them at vUv, not at the
// source position the other masks go by.

const BEHIND = 1e-3; // the smallest perspective divisor drawn: less is at or behind the horizon of a perspective correction
const TAPS = 16; // the blur's reach in texels, each way: a wider feather is drawn smaller

// H: the output uv -> source uv matrix as buildUniforms() gives it, by columns (WebGL's order); returns its inverse by rows
function toOut(H) {
  const [a, d, g, b, e, h, c, f, i] = H,
    A = e * i - f * h,
    B = f * g - d * i,
    C = d * h - e * g,
    det = a * A + b * B + c * C;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(v => v / det);
}
// an outline (points in source uv) as [x, y] in the output's uv, cut off where a perspective correction would turn it inside out
/** @param {number[][]} pts @param {ArrayLike<number>} H @returns {number[][]} */
export function placeOutline(pts, H) {
  const M = toOut(H),
    q = pts.map(([x, y]) => [M[0] * x + M[1] * y + M[2], M[3] * x + M[4] * y + M[5], M[6] * x + M[7] * y + M[8]]),
    out = [];
  q.forEach((p, k) => {
    const n = q[(k + 1) % q.length],
      seen = p[2] >= BEHIND;
    if (seen) out.push([p[0] / p[2], p[1] / p[2]]);
    if (seen !== n[2] >= BEHIND) {
      const t = (BEHIND - p[2]) / (n[2] - p[2]);
      out.push([(p[0] + (n[0] - p[0]) * t) / BEHIND, (p[1] + (n[1] - p[1]) * t) / BEHIND]);
    }
  });
  return out;
}
// how a w x h frame's outlines are drawn for a feather that reaches `reach` pixels each way: k output pixels to a texel, m pixels
// of margin around the frame (so that export tiles meet), and the size of the drawing
/** @param {number} w @param {number} h @param {number} reach */
export function areaPlan(w, h, reach) {
  if (!(reach >= 0.5)) return { k: 1, m: 0, w, h, reach: 0 };
  const k = Math.max(1, reach / TAPS),
    m = Math.ceil(reach + 2 * k);
  return { k, m, w: Math.ceil((w + 2 * m) / k), h: Math.ceil((h + 2 * m) / k), reach: reach / k };
}
// The parts, in order, as one byte a texel: each texel's value is the exact share of it that is inside. A 2D canvas is not exact:
// it rounds a long edge by where the canvas begins, so an outline would jump by a sixth of a pixel where two export tiles meet.
// Winding is nonzero: a loop where a freehand outline crosses itself is inside
/** @param {{ op: string, pts: number[][] }[]} parts points in texels @param {number} w @param {number} h */
export function drawOutlines(parts, w, h) {
  const out = new Uint8Array(w * h),
    row = new Float64Array(w + 2); // how much the cover changes at each texel of the row, from the left
  for (const { op, pts } of parts) {
    const segs = segments(pts, w, h);
    /** @type {typeof segs} */
    let live = [];
    for (let y = 0, next = 0; y < h; y++) {
      while (next < segs.length && segs[next].y0 < y + 1) live.push(segs[next++]);
      live = live.filter(s => s.y1 > y);
      const at = y * w;
      if (!live.length) {
        if (op === 'int') out.fill(0, at, at + w);
        else if (next === segs.length) break;
        continue;
      }
      let lo = w,
        hi = 0;
      for (const s of live) {
        const ya = Math.max(y, s.y0),
          yb = Math.min(y + 1, s.y1),
          xa = s.x + (ya - s.y0) * s.k,
          xb = s.x + (yb - s.y0) * s.k;
        lo = Math.min(lo, Math.floor(Math.min(xa, xb)));
        hi = Math.max(hi, Math.ceil(Math.max(xa, xb)));
        cross(row, Math.max(0, Math.min(xa, xb)), Math.min(w, Math.max(xa, xb)), (yb - ya) * s.dir);
      }
      lo = Math.max(0, lo);
      hi = Math.min(w, hi + 1);
      if (op === 'int') out.fill(0, at, at + lo);
      let sum = 0;
      for (let x = lo; x < w; x++) {
        if (x >= hi && Math.abs(sum) < 1e-6) {
          if (op === 'int') out.fill(0, at + x, at + w);
          break;
        }
        sum += row[x]; // past the last edge it stays: the outline goes on beyond the frame
        const c = Math.min(1, Math.abs(sum)),
          o = out[at + x];
        out[at + x] = Math.round(op === 'sub' ? o * (1 - c) : op === 'int' ? o * c : o + (255 - o) * c);
      }
      row.fill(0, lo, hi + 2);
    }
  }
  return out;
}
// an outline's edges, each downwards, by where they begin. What is left of the drawing runs along its side, as it still counts for
// the rows it crosses; what is right of it counts for nothing
function segments(pts, w, h) {
  /** @type {{ x: number, y0: number, y1: number, k: number, dir: number }[]} */
  const out = [];
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length],
      dir = p[1] < q[1] ? 1 : -1,
      [[x0, y0], [x1, y1]] = dir > 0 ? [p, q] : [q, p];
    if (y0 === y1 || y1 <= 0 || y0 >= h) return;
    const k = (x1 - x0) / (y1 - y0),
      cuts = [y0, y1];
    for (const side of [0, w]) if (x0 < side !== x1 < side) cuts.push(Math.min(y1, Math.max(y0, y0 + (side - x0) / k)));
    cuts.sort((a, b) => a - b);
    for (let j = 1; j < cuts.length; j++) {
      const a = cuts[j - 1],
        b = cuts[j],
        mid = x0 + ((a + b) / 2 - y0) * k;
      if (b > a && mid < w) out.push(mid < 0 ? { x: 0, y0: a, y1: b, k: 0, dir } : { x: x0 + (a - y0) * k, y0: a, y1: b, k, dir });
    }
  });
  return out.sort((a, b) => a.y0 - b.y0);
}
// an edge that crosses a row from x = a to b (a <= b), over the part d of its height: all to its right is covered by d more
function cross(row, a, b, d) {
  const i = Math.floor(a),
    n = Math.ceil(b) - i; // the texels it passes
  if (n <= 1) {
    const m = (a + b) / 2 - i;
    row[i] += d * (1 - m);
    row[i + 1] += d * m;
    return;
  }
  // the share of its height passed by x is (x - a) / (b - a); its mean over each texel is that texel's cover
  let was = 0;
  for (let j = 0; j < n; j++) {
    const l = Math.max(a, i + j) - a,
      r = Math.min(b, i + j + 1) - a,
      cover = (r * r - l * l) / 2 / (b - a) + (i + j + 1 - a - r);
    row[i + j] += d * (cover - was);
    was = cover;
  }
  row[i + n] += d * (1 - was);
}

// one direction of the feather; the second reads only the frame's part of the drawing (uO, uS)
const FS_FEATHER = `
uniform sampler2D uT; uniform vec2 uDir,uO,uS; uniform float uReach;
void main(){ vec2 q=uO+vUv*uS; float acc=0.,ws=0.,sig=uReach/2.5;
  for(int i=-${TAPS};i<=${TAPS};i++){ float f=float(i); if(abs(f)>uReach) continue; float g=exp(-.5*f*f/(sig*sig)); acc+=texture(uT,q+uDir*f).r*g; ws+=g; }
  o=vec4(vec3(acc/ws),1.); }`;

// Gives E.areas(p, u) and E.freeAreas(p). A pipe keeps the drawings of its own frame (p.area), each until its outlines, its feather
// or the framing changes. `parts` is therefore replaced when it is edited, never changed in place.
export function areaDrawer(E) {
  const gl = E.gl,
    U = E.U;
  /** @type {any} made for the first feathered selection, again after a lost context */
  let feather = null,
    gen = -1;
  E.freeAreas = p => {
    if (p.area && !p.shared) {
      gl.deleteTexture(p.area.tex);
      gl.deleteFramebuffer(p.area.fbo);
    }
    p.area = null;
  };
  function make(w, h, n) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, w, h, n);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, gl.CLAMP_TO_EDGE);
    return { tex, fbo: gl.createFramebuffer(), w, h, n, was: /** @type {any[]} */ ([]) };
  }
  function blurInto(area, slot, plan, px) {
    if (gen !== E.gen || !feather) {
      feather = E.prog(FS_FEATHER);
      gen = E.gen;
    }
    const src = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, src);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, plan.w, plan.h, 0, gl.RED, gl.UNSIGNED_BYTE, px);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    const T = E.target(plan.w, plan.h, 'f');
    E.use(feather);
    U.f('uReach', plan.reach);
    E.bind(T);
    U.t('uT', 0, src);
    U.v2('uDir', 1 / plan.w, 0);
    U.v2('uO', 0, 0);
    U.v2('uS', 1, 1);
    E.draw();
    gl.bindFramebuffer(gl.FRAMEBUFFER, area.fbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, area.tex, 0, slot);
    gl.viewport(0, 0, area.w, area.h);
    U.t('uT', 0, T.tex);
    U.v2('uDir', 0, 1 / plan.h);
    U.v2('uO', plan.m / plan.k / plan.w, plan.m / plan.k / plan.h);
    U.v2('uS', area.w / plan.k / plan.w, area.h / plan.k / plan.h);
    E.draw();
    E.freeTarget(T);
    gl.deleteTexture(src);
  }
  // draw what has changed of u.areas (buildUniforms) for the pipe's frame
  E.areas = (p, u) => {
    const list = u.areas || [];
    if (!list.length) return E.freeAreas(p);
    if (!p.area || p.area.w !== p.w || p.area.h !== p.h || p.area.n < list.length) {
      E.freeAreas(p);
      p.area = make(p.w, p.h, list.length);
    }
    list.forEach((a, slot) => {
      const key = a.reach + ':' + u.H.join(),
        was = p.area.was[slot];
      if (was && was.parts === a.parts && was.key === key) return;
      const plan = areaPlan(p.w, p.h, a.reach),
        texel = ([x, y]) => [(x * p.w + plan.m) / plan.k, (y * p.h + plan.m) / plan.k],
        px = drawOutlines(
          a.parts.map(q => ({ op: q.op, pts: placeOutline(q.pts, u.H).map(texel) })),
          plan.w,
          plan.h,
        );
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      if (plan.reach) blurInto(p.area, slot, plan, px);
      else {
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, p.area.tex);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, slot, p.w, p.h, 1, gl.RED, gl.UNSIGNED_BYTE, px);
      }
      p.area.was[slot] = { parts: a.parts, key };
    });
  };
}
