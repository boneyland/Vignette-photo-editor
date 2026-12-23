// Drawn selections (masks of type `area`): their outlines drawn at the size being rendered, so that an edge is as sharp in a
// full-size export as in the view. The geometry's matrix takes straight lines to straight lines, so the outlines are moved into
// the frame (or the export tile) and filled there, one texel for each pixel of it: the shaders read them at vUv, not at the
// source position the other masks go by. Those with a feather are blurred on the photo first (areaPlan).

const BEHIND = 1e-3; // the smallest perspective divisor drawn: less is at or behind the horizon of a perspective correction
const TAPS = 16, // the blur's reach in texels, each way: a wider feather is drawn smaller
  MAX_TEXELS = 24e6; // the largest drawing that is blurred
const BUDGET = 2e6, // see drawOutlines(): shared by the selections of one frame
  LINES = 32;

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
// How a feathered selection is drawn. The feather is a distance on the photo, so the outlines are drawn and blurred
// there, flat, and the frame then reads the result through its own matrix: the edge is as soft in every crop, turn, perspective
// correction, tile, loupe or piece cut to a layer. Returns null for an edge too narrow to blur (it is drawn sharp, in the frame),
// or t: photo pixels to a texel, and the part of the photo the frame shows, with the feather's reach around it: x, y (in texels from
// the photo's corner, whole numbers, so that export tiles share their texels), w and h
/** @param {{ reach: number, px: number, size: number[] }} a @param {ArrayLike<number>} H @param {number} max the largest texture */
export function areaPlan(a, H, max) {
  if (!(a.reach >= 0.5 * a.px)) return null;
  const at = [0, 1, 2, 3].map(i => {
      const x = i & 1,
        y = i >> 1,
        z = H[2] * x + H[5] * y + H[8];
      return [(H[0] * x + H[3] * y + H[6]) / z, (H[1] * x + H[4] * y + H[7]) / z, z];
    }),
    all = at.some(q => q[2] < BEHIND), // it looks past the horizon: any part of the photo may be in it
    span = [0, 1].map(c => {
      const v = at.map(q => q[c]);
      return (all ? [0, 1] : [Math.min(...v), Math.max(...v)]).map(x => Math.min(1, Math.max(0, x)) * a.size[c]);
    });
  for (let t = Math.max(a.reach / TAPS, a.px); ; t *= 1.1) {
    const m = a.reach / t + 2,
      [x, y] = span.map(q => Math.floor(q[0] / t - m)),
      [r, b] = span.map(q => Math.ceil(q[1] / t + m)),
      plan = { t, x, y, w: r - x, h: b - y, reach: a.reach / t };
    if (Math.max(plan.w, plan.h) <= max && plan.w * plan.h <= MAX_TEXELS) return plan;
  }
}
// The parts, combined in order, as one byte a texel: each texel's value is the share of it that is inside. A 2D canvas is not exact:
// it rounds a long edge by where the canvas begins, so an outline would jump by a sixth of a pixel where two export tiles meet.
// Winding is nonzero: a loop where a freehand outline crosses itself is inside.
// Each row is cut into bands where no edge ends or crosses another. Across a band the edges keep their order, so what is inside is
// decided once for all parts together, and only the edges that bound the result count: two shapes that share an edge leave no line.
// budget: about how many times an edge may be looked at. Outlines no person draws (thousands of edges down the whole frame, or
// crossing everywhere) go past it, and are drawn coarser from there on instead of holding the page up
/** @param {{ op: string, pts: number[][] }[]} parts points in texels @param {number} w @param {number} h @param {number} [budget] */
export function drawOutlines(parts, w, h, budget = BUDGET) {
  const out = new Uint8Array(w * h),
    row = new Float64Array(w + 2), // how much the cover changes at each texel of the row, from the left
    wind = new Int32Array(parts.length),
    edges = outlineEdges(parts, h),
    every = Math.max(1, Math.ceil(edges.reduce((n, e) => n + Math.min(h, e.y1) - Math.max(0, e.y0) + 1, 0) / budget)); // rows drawn as one
  let live = /** @type {typeof edges} */ ([]),
    left = budget,
    lo = w,
    hi = 0;
  const inside = () => {
    for (let i = parts.length - 1; i >= 0; i--) {
      const { op } = parts[i];
      if (op === 'int' ? !wind[i] : wind[i]) return op === 'add';
    }
    return false;
  };
  // the result begins (d > 0) or ends along an edge from x = a to b, over the part |d| of the row's height
  const bound = (a, b, d) => {
    if (a > b) [a, b] = [b, a];
    if (a >= w) return;
    if (a < 0) {
      const off = b <= 0 ? d : (d * a) / (a - b); // left of the drawing it still counts for all of the row
      row[0] += off;
      lo = 0;
      hi = Math.max(hi, 1);
      if (b <= 0) return;
      d -= off;
      a = 0;
    }
    if (b > w) {
      d *= (w - a) / (b - a);
      b = w;
    }
    lo = Math.min(lo, Math.floor(a));
    hi = Math.max(hi, Math.ceil(b) + 1);
    cross(row, a, b, d);
  };
  // from y = a to b, or for a = b the line at a, which stands for the part `tall` of the row
  const band = (a, b, tall, depth) => {
    const es = live.filter(e => e.y0 <= a && e.y1 > a && e.y1 >= b);
    left -= live.length;
    for (const e of es) {
      e.a = e.x + (a - e.y0) * e.k;
      e.b = e.x + (b - e.y0) * e.k;
    }
    es.sort((p, q) => p.a + p.b - q.a - q.b);
    if (b > a && depth < 16 && left > 0) {
      let cut = -1; // where two neighbours cross, the nearest to the middle
      for (let i = 1; i < es.length; i++) {
        const da = es[i].a - es[i - 1].a,
          db = es[i].b - es[i - 1].b;
        if (da >= -1e-6 && db >= -1e-6) continue;
        const t = da / (da - db);
        if (t > 1e-6 && t < 1 - 1e-6 && Math.abs(t - 0.5) < Math.abs(cut - 0.5)) cut = t;
      }
      const y = a + (b - a) * cut;
      if (y > a && y < b) {
        band(a, y, y - a, depth + 1);
        band(y, b, b - y, depth + 1);
        return;
      }
    }
    wind.fill(0);
    let on = false;
    for (const e of es) {
      const was = wind[e.part];
      wind[e.part] += e.dir;
      if (was && wind[e.part]) continue;
      const now = inside();
      if (now !== on) bound(e.a, e.b, now ? tall : -tall);
      on = now;
    }
  };
  for (let y = 0, next = 0; y < h; y += every) {
    while (next < edges.length && edges[next].y0 < y + every) live.push(edges[next++]);
    live = live.filter(e => e.y1 > y);
    if (!live.length) continue;
    lo = w;
    hi = 0;
    if (every > 1 || left <= 0) band(y + every / 2, y + every / 2, 1, 0);
    else {
      const cuts = [y, y + 1];
      for (const e of live) {
        if (e.y0 > y) cuts.push(e.y0);
        if (e.y1 < y + 1) cuts.push(e.y1);
      }
      // a row full of tiny edges is drawn from lines across it
      if (cuts.length > 160) for (let i = 0; i < LINES; i++) band(y + (i + 0.5) / LINES, y + (i + 0.5) / LINES, 1 / LINES, 0);
      else {
        cuts.sort((a, b) => a - b);
        for (let i = 1; i < cuts.length; i++) if (cuts[i] > cuts[i - 1]) band(cuts[i - 1], cuts[i], cuts[i] - cuts[i - 1], 0);
      }
    }
    if (lo >= w) continue;
    const at = y * w,
      end = Math.min(w, hi);
    let sum = 0;
    for (let x = lo; x < end; x++) {
      sum += row[x];
      out[at + x] = Math.round(255 * Math.min(1, Math.max(0, sum)));
    }
    if (end < w && sum > 1e-6) out.fill(Math.round(255 * Math.min(1, sum)), at + end, at + w); // the result goes on beyond the frame
    row.fill(0, lo, hi + 1);
    for (let j = 1; j < every && y + j < h; j++) out.copyWithin(at + j * w, at, at + w);
  }
  return out;
}
// the edges of all parts that reach the drawing's rows, each downwards, by where they begin
function outlineEdges(parts, h) {
  /** @type {{ part: number, x: number, y0: number, y1: number, k: number, dir: number, a: number, b: number }[]} */
  const out = [];
  parts.forEach(({ pts }, part) =>
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length],
        dir = p[1] < q[1] ? 1 : -1,
        [[x0, y0], [x1, y1]] = dir > 0 ? [p, q] : [q, p];
      if (y0 < y1 && y1 > 0 && y0 < h) out.push({ part, x: x0, y0, y1, k: (x1 - x0) / (y1 - y0), dir, a: 0, b: 0 });
    }),
  );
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

// one direction of the feather. The second (uWarp) is drawn in the frame, each pixel at its place on the photo: uWin takes a source uv
// into the drawing
const FS_FEATHER = `
uniform sampler2D uT; uniform vec2 uDir; uniform float uReach,uWarp; uniform mat3 uH; uniform vec4 uWin;
void main(){ vec2 q=vUv; if(uWarp>.5){ vec3 s=uH*vec3(vUv,1.); q=s.xy/s.z*uWin.xy+uWin.zw; }
  float acc=0.,ws=0.,sig=uReach/2.5;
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
  function blurInto(area, slot, plan, px, size, H) {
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
    U.f('uWarp', 0);
    E.draw();
    gl.bindFramebuffer(gl.FRAMEBUFFER, area.fbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, area.tex, 0, slot);
    gl.viewport(0, 0, area.w, area.h);
    U.t('uT', 0, T.tex);
    U.v2('uDir', 0, 1 / plan.h);
    U.f('uWarp', 1);
    U.m3('uH', H);
    U.v4('uWin', [size[0] / plan.t / plan.w, size[1] / plan.t / plan.h, -plan.x / plan.w, -plan.y / plan.h]);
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
      const key = a.reach + ':' + a.px + ':' + u.H.join(),
        was = p.area.was[slot];
      if (was && was.parts === a.parts && was.key === key) return;
      const plan = areaPlan(a, u.H, E.maxTex),
        w = plan ? plan.w : p.w,
        h = plan ? plan.h : p.h,
        place = plan
          ? pts => pts.map(([x, y]) => [(x * a.size[0]) / plan.t - plan.x, (y * a.size[1]) / plan.t - plan.y])
          : pts => placeOutline(pts, u.H).map(([x, y]) => [x * w, y * h]),
        px = drawOutlines(
          a.parts.map(q => ({ op: q.op, pts: place(q.pts) })),
          w,
          h,
          BUDGET / list.length,
        );
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      if (plan) blurInto(p.area, slot, plan, px, a.size, u.H);
      else {
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, p.area.tex);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, slot, p.w, p.h, 1, gl.RED, gl.UNSIGNED_BYTE, px);
      }
      p.area.was[slot] = { parts: a.parts, key };
    });
  };
}
