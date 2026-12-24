// The GPU engine (docs/es-modules-migration.md, step 1.6). It takes everything it needs as arguments and imports only
// gpu/ and the leaf helpers; the editor's instance is in js/app/gl.js.
import { MAXM, MASK_RES, LUT_N } from '../core/constants.js';
import { clamp } from '../core/util.js';
import { VL } from '../layers.js';
import { areaDrawer } from './area.js';
import {
  GLSL_COMMON,
  VS,
  VS_VIEW,
  FS_CUT,
  FS_GEOM,
  FS_NR,
  FS_DEBAND,
  FS_CNR,
  FS_DEBLOCK,
  FS_SRCFIX,
  FS_MOIRE,
  STRIPE_TILE,
  FS_STRIPE_EST,
  FS_STRIPE_APPLY,
  FS_LLF_DOWN0,
  FS_LLF_DOWN,
  FS_LLF_TOP,
  FS_LLF_COLLAPSE,
  FS_LLF_OUT,
  FS_GAUSS,
  FS_DOWN,
  FS_BRIGHT,
  FS_UP,
  FS_DEV,
  FS_FIN,
  FS_VIEW,
  FS_RAWDEV,
  FS_SRCDELTA,
  FS_COVA,
  FS_COPY,
  FS_PREMUL,
} from './shaders.js';
// ============================================================================
// GPU engine: non-destructive develop pipeline on half-float render targets.
// Convention: texture v=0 is the TOP image row in every offscreen pass, so
// readPixels row 0 is the top row. Only the on-screen view pass flips.
// ============================================================================
export function Engine(canvas, force) {
  const E = { ok: false, mode: '2d', float: false, lost: false };
  if (force === '2d') return E;
  /** @type {WebGL2RenderingContext | null} */
  let gl0 = null;
  try {
    gl0 = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
  } catch (e) {}
  if (!gl0) return E;
  const gl = gl0; // a const, so the closures below know it is not null
  E.gl = gl;
  const progs = {};
  let vao,
    hdrDefs = '';
  const MAXTEX = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  E.maxTex = MAXTEX;

  function sh(type, src) {
    const s = /** @type {WebGLShader} */ (gl.createShader(type)); // null only when the context is lost
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const m = gl.getShaderInfoLog(s);
      console.error('shader compile', m, src.split('\n').slice(0, 4).join('\n'));
      throw new Error('shader: ' + m);
    }
    return s;
  }
  function prog(fs, vs, raw) {
    const p = /** @type {WebGLProgram} */ (gl.createProgram()); // null only when the context is lost
    const src = raw
      ? fs
      : '#version 300 es\nprecision highp float;precision highp sampler2DArray;\n' + hdrDefs + 'in vec2 vUv; out vec4 o;\n' + GLSL_COMMON + fs;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs || VS));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, src));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
    const P = { p, u: {} };
    P.loc = n => (n in P.u ? P.u[n] : (P.u[n] = gl.getUniformLocation(p, n)));
    return P;
  }
  E.prog = prog;
  /** @type {any} the program in use: use() sets it before a uniform is set */
  let cur = null;
  function use(P) {
    if (cur !== P) {
      gl.useProgram(P.p);
      cur = P;
    }
    return P;
  }
  const U = {
    f: (n, v) => gl.uniform1f(cur.loc(n), v),
    i: (n, v) => gl.uniform1i(cur.loc(n), v),
    v2: (n, a, b) => gl.uniform2f(cur.loc(n), a, b),
    v3: (n, v) => gl.uniform3f(cur.loc(n), v[0], v[1], v[2]),
    v4: (n, v) => gl.uniform4f(cur.loc(n), v[0], v[1], v[2], v[3]),
    m3: (n, m) => gl.uniformMatrix3fv(cur.loc(n), false, m),
    a3: (n, a) => gl.uniform3fv(cur.loc(n), a),
    a4: (n, a) => gl.uniform4fv(cur.loc(n), a),
    t: (n, unit, tex, target) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(target || gl.TEXTURE_2D, tex);
      gl.uniform1i(cur.loc(n), unit);
    },
  };
  E.use = use;
  E.U = U;

  function tex2d(w, h, ifmt, fmt, type, filter, data) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data || null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  function target(w, h, kind) {
    w = Math.max(1, w | 0);
    h = Math.max(1, h | 0);
    // 'F': full-float (RGBA32F where it renders, else half), for a 16-bit export's finished frame; sampled by nothing
    const f32 = kind === 'F' && E.float32,
      fl = (kind === 'f' || kind === 'F') && E.float;
    const ifmt = kind === 's' ? gl.SRGB8_ALPHA8 : f32 ? gl.RGBA32F : fl ? gl.RGBA16F : gl.RGBA8;
    // made mid-pass (Before's LB on the first render at a new size): tex2d binds the new texture to the active unit, which
    // may hold a sampler of the pass about to draw into it (uAlpha on unit 5). That draw would read its own target, which
    // WebGL refuses as a feedback loop and Before stayed black; so the unit gets back what it held
    const was = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const tex = tex2d(w, h, ifmt, gl.RGBA, f32 ? gl.FLOAT : fl ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, kind === 'F' ? gl.NEAREST : gl.LINEAR);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindTexture(gl.TEXTURE_2D, was);
    return { tex, fbo, w, h, ok };
  }
  function freeTarget(t) {
    if (t) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
  }
  E.target = target;
  E.freeTarget = freeTarget;
  function bind(t) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null);
    if (t) gl.viewport(0, 0, t.w, t.h);
  }
  function draw() {
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  E.bind = bind;
  E.draw = draw;

  function init() {
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); // for good: the one-byte uploads (masks, alpha, dehaze maps) have rows of any length
    vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    // float render-target support, tested by actually completing a framebuffer
    E.float = false;
    if (force !== '8bit') {
      gl.getExtension('EXT_color_buffer_float');
      gl.getExtension('EXT_color_buffer_half_float');
      const probe = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, probe);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
      const f = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, probe, 0);
      E.float = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(f);
      gl.deleteTexture(probe);
      // full float too (a 16-bit export reads the finished frame back at more than half-float precision)
      E.float32 = false;
      if (E.float) {
        const p32 = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, p32);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, 4, 0, gl.RGBA, gl.FLOAT, null);
        const f2 = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, f2);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, p32, 0);
        E.float32 = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(f2);
        gl.deleteTexture(p32);
        while (gl.getError()) {}
      }
      while (gl.getError()) {}
    }
    hdrDefs = E.float ? '' : '#define ENC8\n';
    E.mode = E.float ? 'gl16' : 'gl8';
    cur = null;
    progs.geom = prog(FS_GEOM);
    progs.cut = prog(FS_CUT);
    progs.nr = prog(FS_NR);
    progs.deband = prog(FS_DEBAND);
    progs.cnr = prog(FS_CNR);
    progs.deblock = prog(FS_DEBLOCK);
    progs.srcfix = prog(FS_SRCFIX);
    progs.down = prog(FS_DOWN);
    progs.bright = prog(FS_BRIGHT);
    progs.up = prog(FS_UP);
    progs.dev = prog(FS_DEV);
    progs.fin = prog(FS_FIN);
    progs.view = prog(FS_VIEW, VS_VIEW);
    progs.copy = prog(FS_COPY);
    progs.cova = prog(FS_COVA);
    progs.premul = prog(FS_PREMUL);
    progs.rawdev = prog(FS_RAWDEV);
    progs.gauss = prog(FS_GAUSS);
    progs.srcdelta = prog(FS_SRCDELTA);
    progs.moire = prog(FS_MOIRE);
    progs.stest = prog(FS_STRIPE_EST);
    progs.sapply = prog(FS_STRIPE_APPLY);
    progs.llf0 = prog(FS_LLF_DOWN0);
    progs.llfd = prog(FS_LLF_DOWN);
    progs.llft = prog(FS_LLF_TOP);
    progs.llfc = prog(FS_LLF_COLLAPSE);
    progs.llfo = prog(FS_LLF_OUT);
    E.transTex = tex2d(4, 4, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR);
    E.transFor = null;
    // LUT: row 0 user curves, row 1 look curves
    E.lut = tex2d(LUT_N, 2, E.float ? gl.RGBA16F : gl.RGBA8, gl.RGBA, E.float ? gl.FLOAT : gl.UNSIGNED_BYTE, gl.LINEAR);
    E.maskTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, E.maskTex);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, MASK_RES, MASK_RES, MAXM, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    E.small = target(320, 214, '8');
    E.ok = true;
  }
  try {
    init();
  } catch (e) {
    console.warn('GL init failed, using canvas fallback', e);
    E.ok = false;
    E.mode = '2d';
    return E;
  }
  E.reinit = init;
  areaDrawer(E);

  // ---- sources ------------------------------------------------------------
  E.sourceFrom = function (bmp, w, h) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    srcParams();
    return { tex: t, w, h };
  };
  // a transparent layer picture made ready for filtering: colours times alpha, so what is clear adds nothing to its
  // neighbours, where straight colours let the black of a clear pixel into the edge beside it. src is freed
  E.premul = function (src) {
    const T = target(src.w, src.h, 's');
    use(progs.premul);
    bind(T);
    U.t('uT', 0, src.tex);
    draw();
    gl.deleteTexture(src.tex);
    gl.bindTexture(gl.TEXTURE_2D, T.tex);
    srcParams();
    gl.deleteFramebuffer(T.fbo);
    return { tex: T.tex, w: src.w, h: src.h, premul: true };
  };
  // RAW: rgb = Uint16Array of half floats (3 per pixel, scene-linear), sw x sh; curve = Float32Array(256) of log2
  // display values over log2 of each channel value in [range[0], range[1]]; developed into a w x h float source
  E.sourceFromRaw = function (rgb, sw, sh, curve, range, w, h, orient) {
    if (!E.float) return null;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const rt = tex2d(sw, sh, gl.RGB16F, gl.RGB, gl.HALF_FLOAT, gl.LINEAR, rgb);
    const ct = tex2d(256, 1, gl.R16F, gl.RED, gl.FLOAT, gl.LINEAR, curve);
    const T = target(w, h, 'f');
    use(progs.rawdev);
    bind(T);
    U.t('uRaw', 0, rt);
    U.t('uCurve', 1, ct);
    U.v2('uCR', range[0], range[1]);
    U.v2('uRPx', 1 / sw, 1 / sh);
    U.f('uTaps', Math.max(sw, sh) > Math.max(w, h) * 1.25 ? 1 : 0);
    U.i('uOri', orient || 1);
    draw();
    gl.deleteTexture(rt);
    gl.deleteTexture(ct);
    gl.bindTexture(gl.TEXTURE_2D, T.tex);
    srcParams();
    gl.deleteFramebuffer(T.fbo);
    return { tex: T.tex, w, h, hdr: true };
  };
  function srcParams() {
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    aniso(ANISO);
  }
  // anisotropic filtering of the bound source texture (keeps oblique downscales sharp when straightening)
  const ANISO = 4;
  function aniso(n) {
    const af = gl.getExtension('EXT_texture_filter_anisotropic');
    if (af) gl.texParameterf(gl.TEXTURE_2D, af.TEXTURE_MAX_ANISOTROPY_EXT, n);
  }
  // for the texture just bound, drawn at so many of its pixels per output pixel: near 1:1, anisotropic filtering only blurs (Mesa)
  E.sharpAt = ratio => aniso(ratio > 1.25 ? ANISO : 1);
  // a cleaned copy of a source texture: JPEG blocks (across vertical, then horizontal block edges), then ringing and halos
  // o: { block, B (block size in px), ring, halo, k (ring scale) }, amounts 0..1
  E.cleanSrc = function (src, o) {
    const w = src.w,
      h = src.h,
      kind = E.float ? 'f' : 's',
      made = [];
    let tex = src.tex;
    const next = () => {
      const T = target(w, h, kind);
      made.push(T);
      bind(T);
      return T;
    };
    if (o.block > 0) {
      use(progs.deblock);
      next();
      U.t('uSrc', 0, tex);
      U.v2('uDir', 1, 0);
      U.f('uB', o.B);
      U.f('uAmt', o.block);
      U.v2('uSize', w, h);
      draw();
      tex = made[made.length - 1].tex;
      next();
      U.t('uSrc', 0, tex);
      U.v2('uDir', 0, 1);
      U.f('uB', o.B);
      U.f('uAmt', o.block);
      U.v2('uSize', w, h);
      draw();
      tex = made[made.length - 1].tex;
    }
    if (o.ring > 0 || o.halo > 0) {
      use(progs.srcfix);
      next();
      U.t('uSrc', 0, tex);
      U.v2('uSize', w, h);
      U.f('uRing', o.ring);
      U.f('uHalo', o.halo);
      U.f('uK', o.k || 1);
      draw();
    }
    if (!made.length) return src;
    const last = made.pop();
    made.forEach(freeTarget);
    gl.bindTexture(gl.TEXTURE_2D, last.tex);
    srcParams();
    gl.deleteFramebuffer(last.fbo);
    return { tex: last.tex, w, h };
  };
  E.freeTex = t => {
    if (t) gl.deleteTexture(t);
  };
  // a float source changed by what a CPU clean-up did to its readback: a, b are w x h sRGB RGBA bytes as read
  // (E.readSource) and as cleaned. Returns a new float source; src is kept (Before shows it)
  E.sourceDelta = function (src, a, b) {
    const w = src.w,
      h = src.h;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const ta = tex2d(w, h, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST, a),
      tb = tex2d(w, h, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST, b);
    const T = target(w, h, 'f');
    use(progs.srcdelta);
    bind(T);
    U.t('uSrc', 0, src.tex);
    U.t('uA', 1, ta);
    U.t('uB', 2, tb);
    draw();
    gl.deleteTexture(ta);
    gl.deleteTexture(tb);
    gl.bindTexture(gl.TEXTURE_2D, T.tex);
    srcParams();
    gl.deleteFramebuffer(T.fbo);
    return { tex: T.tex, w, h, hdr: src.hdr, fmt: src.fmt };
  };
  // Render a procedural scene (a fragment shader that writes linear light) into an sRGB texture, in strips
  // so a slow GPU never blocks the page. Resolves {tex,w,h}.
  const demoProgs = {};
  E.renderScene = function (key, fs, w, h, sync, onProgress) {
    let P = demoProgs[key];
    if (!P) P = demoProgs[key] = prog(fs);
    const T = target(w, h, E.float ? 'f' : 's'); // half-float keeps the highlights the shader wrote above display white
    const step = (y0, y1) => {
      use(P);
      bind(T);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, y0, w, y1 - y0);
      U.v2('uRes', w, h);
      draw();
      gl.disable(gl.SCISSOR_TEST);
    };
    const finish = () => {
      gl.bindTexture(gl.TEXTURE_2D, T.tex);
      srcParams();
      gl.deleteFramebuffer(T.fbo);
      return { tex: T.tex, w, h };
    };
    if (sync) {
      step(0, h);
      return finish();
    }
    const gen = E.gen;
    return new Promise(res => {
      let y = 0,
        rows = 24;
      const tick = () => {
        if (E.lost || E.gen !== gen) return;
        const t0 = performance.now();
        while (y < h && performance.now() - t0 < 14) {
          const y1 = Math.min(h, y + rows);
          const s0 = performance.now();
          step(y, y1);
          gl.finish();
          const dt = performance.now() - s0;
          y = y1;
          rows = Math.max(4, Math.min(h, Math.round(rows * (dt > 10 ? 0.5 : dt < 3 ? 2 : 1))));
        }
        onProgress && onProgress(y / h);
        if (y < h) requestAnimationFrame(tick);
        else res(finish());
      };
      requestAnimationFrame(tick);
    });
  };
  // small sRGB readback of a source texture (stats, masks, eyedropper, thumbnails)
  E.readSource = function (src, w, h) {
    const T = target(w, h, '8');
    use(progs.copy);
    bind(T);
    U.t('uT', 0, src.tex);
    U.f('uEnc', 1);
    // exact texels: some drivers (Mesa, which Firefox uses on Linux) blur with anisotropic filtering even at 1:1
    aniso(1);
    draw();
    aniso(ANISO);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    freeTarget(T);
    return px;
  };

  // a layer's picture, small, with its transparency: straight sRGB RGBA bytes (soft edges are a little off: E.premul()'s
  // colours are divided out after encoding, which is near enough for a thumbnail)
  E.readPicture = function (src, w, h) {
    const T = target(w, h, '8');
    use(progs.copy);
    bind(T);
    U.t('uT', 0, src.tex);
    U.f('uEnc', 1);
    U.f('uHasA', 1); // the coverage is the picture's own alpha: uCov is on uT's unit (see readSmall)
    draw();
    U.f('uHasA', 0);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    freeTarget(T);
    return px;
  };

  // ---- pipeline targets ---------------------------------------------------
  E.gen = 0; // goes up with each restored context: what was made under another number belongs to a dead one
  E.pipe = function () {
    return { w: 0, h: 0, D: [], B: [], Uc: [], gen: E.gen };
  };
  // after a lost context: what the pipe holds went with it, so it starts empty (p.deep, set by an export, stays)
  E.forgetPipe = function (p) {
    for (const k of Object.keys(p)) if (k !== 'deep') delete p[k];
    Object.assign(p, E.pipe());
  };
  E.freePipe = function (p) {
    if (!p.shared) [p.L0, p.L1, p.LDb, p.L2, p.LMo, p.LB, p.bfin, p.LC, p.LY0, p.LY1].forEach(freeTarget);
    freeTarget(p.LMl);
    E.freeAreas(p); // before p.shared is cleared: a borrowed one is its owner's
    p.LC = p.LY0 = p.LY1 = p.cov = null;
    p.cut = p.clear = p.clearB = false;
    [p.dev, p.fin, p.S1, p.S2].forEach(freeTarget);
    p.S1 = p.S2 = null;
    if (!p.shared) p.D.forEach(freeTarget);
    p.B.forEach(freeTarget);
    p.Uc.forEach(freeTarget);
    (p.G || []).forEach(freeTarget);
    p.L0 = p.L1 = p.LDb = p.L2 = p.LMo = p.LMl = p.LB = p.bfin = p.before = p.dev = p.fin = null;
    p.D = [];
    p.B = [];
    p.Uc = [];
    p.G = [];
    p.w = p.h = 0;
    p.shared = false;
    p.devOk = p.Gok = false;
    p.base = null;
  };
  function ensure(p, w, h) {
    if (p.w === w && p.h === h && !p.shared) return false;
    E.freePipe(p);
    p.w = w;
    p.h = h;
    p.L0 = target(w, h, 'f');
    p.dev = target(w, h, 'f');
    p.fin = target(w, h, p.deep ? 'F' : '8');
    let cw = w,
      ch = h;
    for (let i = 0; i < 7; i++) {
      cw = Math.ceil(cw / 2);
      ch = Math.ceil(ch / 2);
      p.D.push(target(cw, ch, 'f'));
      if (Math.min(cw, ch) <= 6) break;
    }
    return true;
  }
  // a pipe that borrows another pipe's geometry pass and pyramid (the second look while scrubbing)
  function ensureShared(p, sh) {
    if (!(p.shared && p.w === sh.w && p.h === sh.h)) {
      E.freePipe(p);
      p.w = sh.w;
      p.h = sh.h;
      p.dev = target(p.w, p.h, 'f');
      p.fin = target(p.w, p.h, '8');
      p.shared = true;
    }
    p.L0 = sh.L0;
    p.cov = sh.cov;
    p.clear = sh.clear;
    p.base = sh.base;
    p.D = sh.D;
    p.area = sh.area;
  }
  // the framed photo with what its "Make transparent" masks select taken out of its alpha, and the unlocked Background's tone and
  // opacity (FS_CUT), into p.LC
  function cutPass(p, u) {
    if (!p.LC) p.LC = target(p.w, p.h, 'f');
    // luminance and colour range masks measure a slightly blurred picture, as in the develop pass at its default radius;
    // the pyramid is made again from the finished composite after this
    const n = Math.max(0, Math.min(p.D.length - 1, Math.round(Math.log2(Math.max(1.6, 1.5 * u.scale))) - 1));
    use(progs.down);
    let prev = p.L0;
    for (let i = 0; i <= n; i++) {
      bind(p.D[i]);
      U.t('uT', 0, prev.tex);
      U.v2('uPx', 1 / prev.w, 1 / prev.h);
      draw();
      prev = p.D[i];
    }
    use(progs.cut);
    bind(p.LC);
    U.t('uBase', 0, p.L0.tex);
    U.t('uBf', 1, prev.tex);
    U.t('uMaskTex', 2, E.maskTex, gl.TEXTURE_2D_ARRAY);
    U.t('uAreaTex', 3, p.area ? p.area.tex : E.maskTex, gl.TEXTURE_2D_ARRAY); // without a drawn selection nothing reads it
    U.v2('uPxF', 1 / prev.w, 1 / prev.h);
    U.m3('uH', u.H);
    U.f('uSrcAspect', u.srcAspect);
    U.f('uHasA', u.alphaTex ? 1 : 0);
    U.f('uOpac', u.bg ? u.bg.opac : 1);
    U.v3('uTone', u.bg ? u.bg.tone : [0, 0, 0]);
    U.f('uTop', p.hdr ? 64 : 1); // as uHi of the develop pass
    U.i('uNM', u.nm);
    U.a4('uMA[0]', u.MA);
    U.a4('uMB[0]', u.MB);
    U.a4('uMC[0]', u.MC);
    U.a4('uM5[0]', u.M5);
    draw();
    return p.LC;
  }
  function ensureBloom(p) {
    if (p.B.length) return;
    let cw = p.w,
      ch = p.h;
    for (let i = 0; i < 6; i++) {
      cw = Math.ceil(cw / 2);
      ch = Math.ceil(ch / 2);
      p.B.push(target(cw, ch, 'f'));
      p.Uc.push(target(cw, ch, 'f'));
      if (Math.min(cw, ch) <= 8) break;
    }
  }
  function ensureG(p) {
    // blur pyramid of the developed frame: diffusion, glow, tilt-shift and motion blur
    if (!p.G) p.G = [];
    if (!p.G.length) {
      let cw = p.w,
        ch = p.h;
      for (let i = 0; i < 5; i++) {
        cw = Math.max(1, Math.ceil(cw / 2));
        ch = Math.max(1, Math.ceil(ch / 2));
        p.G.push(target(cw, ch, 'f'));
      }
    }
    use(progs.down);
    let prev = p.dev;
    for (const d of p.G) {
      bind(d);
      U.t('uT', 0, prev.tex);
      U.v2('uPx', 1 / prev.w, 1 / prev.h);
      draw();
      prev = d;
    }
    p.Gok = true;
  }
  E.setLut = function (data) {
    // Float32Array LUT_N*2*4
    gl.bindTexture(gl.TEXTURE_2D, E.lut);
    if (E.float) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LUT_N, 2, gl.RGBA, gl.FLOAT, data);
    else {
      const b = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i++) b[i] = Math.max(0, Math.min(255, Math.round(data[i] * 255)));
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LUT_N, 2, gl.RGBA, gl.UNSIGNED_BYTE, b);
    }
  };
  E.setMaskLayer = function (layer, data, x, y, w, h) {
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, E.maskTex);
    if (x == null) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, MASK_RES, MASK_RES, 1, gl.RED, gl.UNSIGNED_BYTE, data);
    else {
      const sub = new Uint8Array(w * h);
      for (let j = 0; j < h; j++) sub.set(data.subarray((y + j) * MASK_RES + x, (y + j) * MASK_RES + x + w), j * w);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, x, y, layer, w, h, 1, gl.RED, gl.UNSIGNED_BYTE, sub);
    }
  };

  // colour moiré pass into T, from p.base and its pyramid. The windows are in photo pixels (about 8 and 30), so they
  // keep their true size at any zoom: a level whose taps are 2^(k+1) render pixels apart covers 3 taps each way
  function moirePass(p, T, u, local) {
    const sc = Math.max(1e-3, u.scale || 1),
      lv = s => Math.max(0, Math.min(p.D.length - 1, Math.round(Math.log2(Math.max(1, s))) - 1));
    const kA = lv((8 * sc) / 3),
      A = p.D[kA],
      B = p.D[Math.max(lv((30 * sc) / 3), Math.min(p.D.length - 1, kA + 1))];
    use(progs.moire);
    bind(T);
    U.t('uT', 0, p.base.tex);
    U.t('uA', 1, A.tex);
    U.t('uB', 2, B.tex);
    U.v2('uPxA', 1 / A.w, 1 / A.h);
    U.v2('uPxB', 1 / B.w, 1 / B.h);
    U.f('uAmt', u.moire || 0);
    U.f('uLocal', local ? 1 : 0);
    draw();
  }
  // stripes and banding removed from a source texture; o: { T (residual scale, sRGB 0..1), rows, cols }.
  // Returns { tex, w, h, stats } or the source itself when there is nothing to do (no float targets: the signed
  // offsets need them). stats: per direction, the rms and largest offset in 8-bit levels and the share of lines moved
  // by more than half a level.
  E.destripe = function (src, o) {
    if (!E.float || !(o.rows || o.cols)) return src;
    const w = src.w,
      h = src.h,
      stats = {};
    // two targets at most, written in turn: a pass reads only the one before it (the first reads src, which is kept)
    let tex = src.tex,
      last = /** @type {any} */ (null),
      spare = /** @type {any} */ (null);
    const axes = [o.rows ? 0 : -1, o.cols ? 1 : -1].filter(a => a >= 0);
    const acc = { 0: null, 1: null };
    for (const span of [1, 1, 4])
      for (const ax of axes) {
        const nt = Math.ceil((ax === 0 ? w : h) / STRIPE_TILE),
          ow = ax === 0 ? nt : w,
          oh = ax === 0 ? h : nt;
        const off = target(ow, oh, 'f');
        use(progs.stest);
        bind(off);
        U.t('uSrc', 0, tex);
        U.v2('uSize', w, h);
        U.i('uAxis', ax);
        U.f('uT', o.T);
        U.f('uSpan', span);
        draw();
        while (gl.getError()) {}
        const buf = new Float32Array(ow * oh * 4);
        gl.readPixels(0, 0, ow, oh, gl.RGBA, gl.FLOAT, buf);
        let offTex = off.tex,
          /** @type {Float32Array | null} */
          hp = null;
        if (!gl.getError()) {
          // the high-pass across lines, then the offsets go back up for the apply pass
          const lines = ax === 0 ? h : w,
            at = (l, t) => (ax === 0 ? l * nt + t : t * w + l) * 4,
            R = 3;
          hp = new Float32Array(buf.length);
          const wk = [];
          for (let k = -2 * R; k <= 2 * R; k++) wk.push(Math.exp((-k * k) / (2 * R * R)));
          for (let t = 0; t < nt; t++)
            for (let l = 0; l < lines; l++)
              for (let c = 0; c < 3; c++) {
                let s = 0,
                  ws = 0;
                for (let k = -2 * R; k <= 2 * R; k++) {
                  const q = l + k * span;
                  if (q < 0 || q >= lines) continue;
                  const v = buf[at(q, t) + c];
                  if (v !== v) continue;
                  s += wk[k + 2 * R] * v;
                  ws += wk[k + 2 * R];
                }
                const v = buf[at(l, t) + c];
                hp[at(l, t) + c] = v === v && ws ? v - s / ws : 0;
              }
          offTex = tex2d(ow, oh, gl.RGBA16F, gl.RGBA, gl.FLOAT, gl.NEAREST, hp);
          if (!acc[ax]) acc[ax] = new Float32Array(ow * oh * 3);
          for (let i = 0, n = ow * oh; i < n; i++) for (let c = 0; c < 3; c++) acc[ax][i * 3 + c] += hp[i * 4 + c];
        }
        const T = spare || target(w, h, 'f');
        use(progs.sapply);
        bind(T);
        U.t('uSrc', 0, tex);
        U.t('uOff', 1, offTex);
        U.i('uAxis', ax);
        U.f('uNT', nt);
        draw();
        if (offTex !== off.tex) gl.deleteTexture(offTex);
        freeTarget(off);
        spare = last;
        last = T;
        tex = T.tex;
      }
    for (const ax of axes)
      if (acc[ax]) {
        // the total offset of each line, averaged over its tiles and channels
        const a = acc[ax],
          nt = Math.ceil((ax === 0 ? w : h) / STRIPE_TILE),
          lines = ax === 0 ? h : w;
        let s2 = 0,
          mx = 0,
          moved = 0;
        for (let l = 0; l < lines; l++) {
          let v = 0;
          for (let t = 0; t < nt; t++) {
            const i = (ax === 0 ? l * nt + t : t * w + l) * 3;
            v += (a[i] + a[i + 1] + a[i + 2]) / 3;
          }
          v = (v / nt) * 255;
          s2 += v * v;
          mx = Math.max(mx, Math.abs(v));
          if (Math.abs(v) > 0.5) moved++;
        }
        stats[ax === 0 ? 'rows' : 'columns'] = {
          rms_levels: +Math.sqrt(s2 / lines).toFixed(3),
          max_levels: +mx.toFixed(2),
          percent_moved: +((moved / lines) * 100).toFixed(2),
        };
      }
    freeTarget(spare);
    gl.bindTexture(gl.TEXTURE_2D, last.tex);
    srcParams();
    gl.deleteFramebuffer(last.fbo);
    return { tex: last.tex, w, h, hdr: src.hdr, fmt: src.fmt, stats };
  };

  // HDR look on a source texture (see GLSL_LLF); o: { a (strength 0..1), detail (-1..1), bright, contrast, color (-1..1) }.
  // Returns a new float source (src is kept: Before shows it) or src itself without float targets.
  function targetR(w, h, ifmt) {
    // one channel, exact texels; RGBA16F where the format cannot be rendered to
    const tex = tex2d(w, h, ifmt, gl.RED, gl.FLOAT, gl.NEAREST),
      fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) return { tex, fbo, w, h };
    gl.deleteTexture(tex);
    gl.deleteFramebuffer(fbo);
    return target(w, h, 'f');
  }
  E.toneMap = function (src, o) {
    if (!E.float || E.lost) return src;
    const t0 = performance.now(),
      w = src.w,
      h = src.h,
      made = [],
      mk = T => {
        made.push(T);
        return T;
      };
    const eps = 1 / 1024,
      lo = Math.log2(eps),
      hi = Math.log2((src.hdr && !src.fmt ? 64 : 1) + eps),
      rng = hi - lo;
    const a = clamp(o.a, 0, 1),
      d = clamp(o.detail, -1, 1);
    // the remapping's slope, uBeta + (1 - uBeta + uLam) e^(-u/2) (1 - u) with u = (d/sigma)^2, dips to
    // uBeta - 0.446 (1 - uBeta + uLam) at u = 3: near or past 0 it flattens or reverses edges about 2 stops tall (a
    // halo), so the detail boost is capped where the edge compression is strong, keeping that dip at 0.2 uBeta or more
    // (the one-click look is under the cap)
    const beta = 1 - 0.7 * a,
      lam = Math.min(clamp(0.4 * a + 0.8 * d, -0.9, 1.5), 2.8 * beta - 1);
    const set = () => {
      U.f('uLo', lo);
      U.f('uRng', rng);
      U.f('uEps', eps);
      U.f('uSig', 1.3 / rng);
      U.f('uLam', lam);
      U.f('uBeta', beta);
    };
    // the pyramid goes down to about 8 to 16 px on the short side, so its coarsest level covers the same share of the
    // photo at any size (the working copy and the full-size export agree)
    const nl = Math.max(1, Math.floor(Math.log2(Math.min(w, h) / 8)));
    const sz = [[w, h]];
    for (let l = 1; l <= nl; l++) {
      const [pw, ph] = sz[l - 1];
      sz.push([Math.ceil(pw / 2), Math.ceil(ph / 2)]);
    }
    const G = /** @type {any[]} */ ([null]),
      R = /** @type {any[]} */ ([null]); // per level 1..nl: the input's Gaussian, and the three textures of remapped levels
    try {
      for (let l = 1; l <= nl; l++) {
        const [lw, lh] = sz[l],
          [pw, ph] = sz[l - 1];
        G[l] = mk(targetR(lw, lh, gl.R16F));
        R[l] = [0, 1, 2].map(() => mk(target(lw, lh, 'f')));
        if (l === 1) {
          use(progs.llf0);
          set();
          U.t('uSrc', 0, src.tex);
          gl.uniform2i(cur.loc('uS'), w, h);
          bind(G[1]);
          U.i('uMode', 0);
          draw();
          for (let k = 0; k < 3; k++) {
            bind(R[1][k]);
            U.i('uMode', 1);
            U.i('uJ0', k * 4);
            draw();
          }
        } else {
          use(progs.llfd);
          gl.uniform2i(cur.loc('uS'), pw, ph);
          bind(G[l]);
          U.t('uT', 0, G[l - 1].tex);
          draw();
          for (let k = 0; k < 3; k++) {
            bind(R[l][k]);
            U.t('uT', 0, R[l - 1][k].tex);
            draw();
          }
        }
      }
      // the anchor the residual is compressed about and the S-curves turn on: from the coarsest level, halfway between its
      // mean and its brightest, so a photo that is mostly shadow has its shadows lifted, not only its highlights lowered
      const [cw, ch] = sz[nl];
      let mean = 0.6;
      bind(G[nl]);
      while (gl.getError()) {}
      const buf = new Float32Array(cw * ch * 4);
      gl.readPixels(0, 0, cw, ch, gl.RGBA, gl.FLOAT, buf);
      if (!gl.getError()) {
        let s = 0,
          mn = 1,
          mx = 0;
        for (let i = 0; i < cw * ch; i++) {
          const v = buf[i * 4];
          s += v;
          mn = Math.min(mn, v);
          mx = Math.max(mx, v);
        }
        mean = (0.5 * s) / (cw * ch) + 0.5 * mx;
      }
      let D = mk(targetR(cw, ch, gl.R32F));
      use(progs.llft);
      bind(D);
      U.t('uG', 0, G[nl].tex);
      U.f('uBres', 1 - 0.5 * a);
      U.f('uMean', mean);
      draw();
      for (let l = nl - 1; l >= 1; l--) {
        const [lw, lh] = sz[l],
          Dn = mk(targetR(lw, lh, gl.R32F));
        use(progs.llfc);
        set();
        bind(Dn);
        gl.uniform2i(cur.loc('uS'), lw, lh);
        gl.uniform2i(cur.loc('uSc'), sz[l + 1][0], sz[l + 1][1]);
        for (let k = 0; k < 3; k++) {
          U.t('uR' + k, k, R[l][k].tex);
          U.t('uQ' + k, 3 + k, R[l + 1][k].tex);
        }
        U.t('uG', 6, G[l].tex);
        U.t('uD', 7, D.tex);
        draw();
        D = Dn;
      }
      const T = target(w, h, 'f');
      use(progs.llfo);
      set();
      bind(T);
      gl.uniform2i(cur.loc('uSc'), sz[1][0], sz[1][1]);
      U.t('uSrc', 0, src.tex);
      for (let k = 0; k < 3; k++) U.t('uQ' + k, 1 + k, R[1][k].tex);
      U.t('uD', 4, D.tex);
      U.f('uA', lo + mean * rng);
      U.f('uBr', clamp(o.bright, -1, 1));
      U.f('uCt', 0.6 * clamp(o.contrast, -1, 1));
      U.f('uSat', clamp((1 - 0.15 * a) * (1 + 0.7 * clamp(o.color, -1, 1)), 0, 3));
      U.f('uTop', src.hdr && !src.fmt ? 1e3 : Math.log2(1 + eps));
      draw();
      gl.bindTexture(gl.TEXTURE_2D, T.tex);
      srcParams();
      gl.deleteFramebuffer(T.fbo);
      return {
        tex: T.tex,
        w,
        h,
        hdr: src.hdr,
        fmt: src.fmt,
        stats: { levels: nl + 1, mean_stops: +(lo + mean * rng).toFixed(2), ms: Math.round(performance.now() - t0) },
      };
    } finally {
      made.forEach(freeTarget);
    }
  };

  // ---- the pipeline -------------------------------------------------------
  // u: uniform bundle from buildUniforms(); stage: 0 = everything, 1 = develop onward, 2 = finish only
  // share: render the develop and finish passes on top of another pipe's geometry pass (same size)
  // it leaves on the pipe what every reader of the frame goes by: p.clear, the finished frame is transparent somewhere
  // (a transparent original, or a mask that makes the photo transparent), and p.clearB, the Before frame is
  E.render = function (p, src, u, w, h, stage, share) {
    if (E.lost) return;
    if (p.gen !== E.gen) E.forgetPipe(p);
    if (share) {
      if (!share.base) return;
      ensureShared(p, share);
      stage = Math.max(1, stage);
      if (!p.devOk) stage = 1;
    } else if (ensure(p, w, h) || !!u.cut !== !!p.cut) stage = 0;
    w = p.w;
    h = p.h;
    const long = Math.max(w, h);
    if (stage <= 0) p.hdr = !!(src && src.hdr);
    if (!share) {
      p.cut = !!u.cut;
      p.clearB = !!u.alphaTex;
      p.clear = p.cut || p.clearB;
    }
    if (share) p.hdr = !!share.hdr;
    else E.areas(p, u); // the outlines of drawn selections, for the passes below
    if (stage <= 0) {
      use(progs.geom);
      bind(p.L0);
      U.t('uSrc', 0, src.tex);
      U.t('uAlpha', 5, (u.alphaTex || src).tex);
      U.f('uHasA', u.alphaTex ? 1 : 0);
      E.sharpAt((u.fullW * (u.tile ? u.tile[2] : 1)) / w);
      U.m3('uH', u.H);
      U.f('uCA', u.ca);
      U.v4('uTile', u.tile || [0, 0, 1, 1]);
      U.v4('uLens', u.lens || [0, 0, 0, 0]);
      U.f('uOutAsp', u.fullW / u.fullH);
      U.i('uNS', u.ns || 0);
      if (u.ns) {
        U.a4('uSP[0]', u.SP);
        U.a4('uSS[0]', u.SS);
      }
      U.f('uSA', u.srcAspect);
      draw();
      // Before: the same framing of the untouched photo, without the source clean-ups (salt and pepper, stripes, JPEG
      // artefacts, halos) and pixel corrections (heal, fringing, lens vignetting and defringe) the edit made
      const lz = u.lens || [0, 0, 0, 0],
        raw = u.rawSrc && u.rawSrc !== src ? u.rawSrc : null;
      if (!share && (raw || u.ca || u.ns || lz[1] || lz[2] || lz[3])) {
        if (!p.LB) p.LB = target(w, h, 'f');
        bind(p.LB);
        U.t('uSrc', 0, (raw || src).tex);
        U.f('uCA', 0);
        U.v4('uLens', [lz[0], 0, 0, 0]);
        U.i('uNS', 0);
        draw();
        p.before = p.LB;
      } else p.before = p.L0;
      // and encoded for display exactly as the finished frame is, so both sides are filtered (zoomed in or out) alike
      if (!share) {
        if (!p.bfin) p.bfin = target(w, h, '8');
        use(progs.copy);
        bind(p.bfin);
        U.t('uT', 0, p.before.tex);
        U.f('uEnc', -1);
        aniso(1);
        draw();
        p.bmip = false;
        use(progs.geom);
      }
      const l0 = (u.cut || u.bg) && !share ? cutPass(p, u) : p.L0;
      if (u.lift) {
        p.cov = l0;
        return;
      }
      // image layers over the framed photo (js/layers.js): everything after this develops the composite; Before stays the photo
      const g0 = u.layers && u.layers.length && !share ? VL.passes(E, p, u, l0, MAXM) : l0;
      p.cov = g0; // its alpha: the coverage of a transparent picture (and its layers), for the view and exports
      const nrOn = u.nr[0] > 0 || u.nr[1] > 0;
      if (nrOn) {
        if (!p.L1) p.L1 = target(w, h, 'f');
        use(progs.nr);
        bind(p.L1);
        U.t('uT', 0, g0.tex);
        U.v2('uPx', 1 / w, 1 / h);
        U.v2('uNR', u.nr[0], u.nr[1]);
        draw();
        p.base = p.L1;
      } else p.base = g0;
      if (u.deband > 0) {
        // gradient banding: the rings reach about 1% to 4% of the frame's long edge
        if (!p.LDb) p.LDb = target(w, h, 'f');
        const a = u.deband,
          R = Math.max(3, (u.longPx || long) * (0.01 + 0.03 * a));
        use(progs.deband);
        bind(p.LDb);
        U.t('uT', 0, p.base.tex);
        U.v2('uPx', 1 / w, 1 / h);
        U.f('uR', R);
        U.f('uTh', (1.4 + 2.6 * a) / 255);
        U.f('uAmt', Math.min(1, a * 4));
        draw();
        p.base = p.LDb;
      }
      use(progs.down);
      let prev = p.base;
      for (const d of p.D) {
        bind(d);
        U.t('uT', 0, prev.tex);
        U.v2('uPx', 1 / prev.w, 1 / prev.h);
        draw();
        prev = d;
      }
      if ((u.nr[1] > 0 || u.mot > 0) && p.D.length > 2) {
        // wide colour noise and brightness mottling, from the pyramid just built; then the pyramid again, from the cleaned frame
        if (!p.L2) p.L2 = target(w, h, 'f');
        const LG = u.longPx || long,
          lv = s => Math.max(0, Math.min(p.D.length - 1, Math.round(Math.log2(Math.max(1, s))) - 1));
        const A = p.D[lv(LG * 0.004)],
          B = p.D[lv(LG * 0.012)],
          F = p.D[lv(LG * 0.002)],
          G = p.D[lv(LG * 0.02)];
        use(progs.cnr);
        bind(p.L2);
        U.t('uT', 0, p.base.tex);
        U.t('uA', 1, A.tex);
        U.t('uB', 2, B.tex);
        U.t('uF', 3, F.tex);
        U.t('uG', 4, G.tex);
        U.v2('uPxA', 1 / A.w, 1 / A.h);
        U.v2('uPxB', 1 / B.w, 1 / B.h);
        U.v2('uPxF2', 1 / F.w, 1 / F.h);
        U.v2('uPxG', 1 / G.w, 1 / G.h);
        U.f('uAmt', u.nr[1]);
        U.f('uMot', u.mot || 0);
        draw();
        p.base = p.L2;
        use(progs.down);
        prev = p.base;
        for (const d of p.D) {
          bind(d);
          U.t('uT', 0, prev.tex);
          U.v2('uPx', 1 / prev.w, 1 / prev.h);
          draw();
          prev = d;
        }
      }
      if (u.moire > 0 && p.D.length > 2) {
        // colour moiré, from the pyramid just built; then the pyramid again
        if (!p.LMo) p.LMo = target(w, h, 'f');
        moirePass(p, p.LMo, u, false);
        p.base = p.LMo;
        use(progs.down);
        prev = p.base;
        for (const d of p.D) {
          bind(d);
          U.t('uT', 0, prev.tex);
          U.v2('uPx', 1 / prev.w, 1 / prev.h);
          draw();
          prev = d;
        }
      }
    }
    if (stage <= 1) {
      const lvl = s => Math.max(0, Math.min(p.D.length - 1, Math.round(Math.log2(Math.max(1, s))) - 1));
      const LG = u.longPx || long; // level choice follows the whole frame, not the tile
      const f = p.D[lvl(Math.max(1.6, u.sharpRadius * 1.5 * u.scale))],
        m = p.D[lvl(LG * 0.007)],
        c = p.D[lvl(LG * 0.035)];
      const gs = u.sharpSig >= 0.3 && u.sharpOn;
      if (gs) {
        // a true gaussian at the sharpening radius
        if (!p.S1 || p.S1.w !== w || p.S1.h !== h) {
          freeTarget(p.S1);
          freeTarget(p.S2);
          p.S1 = target(w, h, 'f');
          p.S2 = target(w, h, 'f');
        }
        use(progs.gauss);
        bind(p.S1);
        U.t('uT', 0, p.base.tex);
        U.v2('uDir', 1 / w, 0);
        U.f('uSig', u.sharpSig);
        U.f('uFirst', 1);
        draw();
        bind(p.S2);
        U.t('uT', 0, p.S1.tex);
        U.v2('uDir', 0, 1 / h);
        U.f('uSig', u.sharpSig);
        U.f('uFirst', 0);
        draw();
      }
      if (u.moLocal && p.D.length > 2) {
        if (!p.LMl) p.LMl = target(w, h, 'f');
        moirePass(p, p.LMl, u, true);
      } // the copy masks paint in
      use(progs.dev);
      bind(p.dev);
      U.t('uBase', 0, p.base.tex);
      U.t('uMoT', 8, u.moLocal && p.LMl ? p.LMl.tex : p.base.tex);
      U.t('uBf', 1, f.tex);
      U.t('uBm', 2, m.tex);
      U.t('uBc', 3, c.tex);
      U.t('uLut', 4, E.lut);
      U.t('uMaskTex', 5, E.maskTex, gl.TEXTURE_2D_ARRAY);
      U.t('uAreaTex', 9, p.area ? p.area.tex : E.maskTex, gl.TEXTURE_2D_ARRAY);
      U.t('uSharpB', 6, gs ? p.S2.tex : p.base.tex);
      U.v2('uSharpD', u.sharpDetail == null ? 0.25 : u.sharpDetail, gs ? 1 : 0);
      U.t('uTrans', 7, E.transTex);
      U.f('uHasT', u.hasTrans ? 1 : 0);
      U.v2('uPxF', 1 / f.w, 1 / f.h);
      U.v2('uPxM', 1 / m.w, 1 / m.h);
      U.v2('uPxC', 1 / c.w, 1 / c.h);
      U.m3('uH', u.H);
      U.f('uSrcAspect', u.srcAspect);
      U.f('uHi', p.hdr ? 64 : 1);
      U.f('uCut', u.cut ? 1 : 0);
      U.v4('uLight', u.light);
      U.v3('uWB', u.wb);
      U.v4('uDetail', u.detail);
      U.f('uSharpMask', u.sharpMask);
      U.v3('uAir', u.air);
      U.v2('uSatVib', u.sat, u.vib);
      U.a3('uHsl[0]', u.hsl);
      U.v3('uGrS', u.grS);
      U.v3('uGrM', u.grM);
      U.v3('uGrH', u.grH);
      U.v2('uGrBB', u.grBlend, u.grBal);
      U.m3('uLookM', u.lookM);
      U.f('uLookAmt', u.lookAmt);
      U.v4('uLookMono', u.lookMono);
      U.f('uLookSat', u.lookSat);
      U.v3('uLookTS', u.lookTS);
      U.v3('uLookTH', u.lookTH);
      U.v3('uLookTM', u.lookTM || [0, 0, 0]);
      U.i('uNM', u.nm);
      U.i('uSel', u.sel);
      U.a4('uMA[0]', u.MA);
      U.a4('uMB[0]', u.MB);
      U.a4('uMC[0]', u.MC);
      U.a4('uM1[0]', u.M1);
      U.a4('uM2[0]', u.M2);
      U.a4('uM3[0]', u.M3);
      U.a4('uM4[0]', u.M4);
      U.a4('uM5[0]', u.M5);
      draw();
      p.devOk = true;
      p.Gok = false;
      p.glow = (u.halation > 0 || u.bloom > 0) && Math.min(w, h) >= 48;
      if (p.glow) {
        ensureBloom(p);
        use(progs.bright);
        bind(p.B[0]);
        U.t('uT', 0, p.dev.tex);
        U.v2('uPx', 1 / w, 1 / h);
        draw();
        use(progs.down);
        for (let i = 1; i < p.B.length; i++) {
          bind(p.B[i]);
          U.t('uT', 0, p.B[i - 1].tex);
          U.v2('uPx', 1 / p.B[i - 1].w, 1 / p.B[i - 1].h);
          draw();
        }
        use(progs.up);
        let prev = p.B[p.B.length - 1];
        for (let i = p.B.length - 2; i >= 0; i--) {
          bind(p.Uc[i]);
          U.t('uT', 0, prev.tex);
          U.t('uAdd', 1, p.B[i].tex);
          U.v2('uPx', 1 / prev.w, 1 / prev.h);
          U.f('uMix', 0.62);
          draw();
          prev = p.Uc[i];
        }
      }
    }
    // nothing to develop (no edits beyond the framing): the finished frame is the Before frame, made by the same pass,
    // so the two sides are the same pixels instead of a round trip through the develop maths, a level apart here and there
    if (u.ident && !share && p.before === p.L0) {
      use(progs.copy);
      bind(p.fin);
      U.t('uT', 0, p.before.tex);
      U.f('uEnc', -1);
      aniso(1);
      draw();
      p.mip = false;
      return;
    }
    const needG = (u.diffuse > 0 || u.glowFx > 0 || u.tilt[0] > 0 || u.motion[0] > 0) && Math.min(w, h) >= 32;
    if (needG && !p.Gok) ensureG(p);
    use(progs.fin);
    bind(p.fin);
    U.t('uDev', 0, p.dev.tex);
    const hi = p.glow ? Math.min(p.B.length - 1, Math.max(0, Math.round(Math.log2(Math.max(2, (u.longPx || long) * 0.006))) - 1)) : 0;
    U.t('uBloom', 1, p.glow ? p.Uc[Math.min(1, p.Uc.length - 2)].tex : p.dev.tex);
    U.t('uHal', 2, p.glow ? p.B[hi].tex : p.dev.tex);
    const G = needG ? p.G : null,
      pg = new Float32Array(10);
    for (let i = 0; i < 5; i++) {
      const t = G ? G[i] : p.dev;
      U.t('uG' + i, 6 + i, t.tex);
      pg[i * 2] = 1 / t.w;
      pg[i * 2 + 1] = 1 / t.h;
    }
    gl.uniform2fv(cur.loc('uPG[0]'), pg);
    U.v2('uPxD', 1 / w, 1 / h);
    if (p.glow) U.v2('uPxH', 1 / p.B[hi].w, 1 / p.B[hi].h);
    U.v4('uVig', u.vig);
    U.f('uAspect', u.tile ? u.fullW / u.fullH : w / h);
    U.v4('uTile', u.tile || [0, 0, 1, 1]);
    U.v3('uGrain', u.grain);
    U.v2('uFull', u.fullW, u.fullH);
    U.f('uScale', u.scale);
    U.v2('uGlow', p.glow ? u.halation : 0, p.glow ? u.bloom : 0);
    U.f('uOutSharp', u.outSharp || 0);
    U.f('uSeed', u.seed || 0);
    U.f('uDither', p.deep ? 0 : E.float ? 1 : 0.5); // a 16-bit export is not dithered at 8 bits
    U.v4('uDust', u.dust);
    U.v4('uLeak', u.leak);
    U.v2('uDiff', G ? u.diffuse : 0, G ? u.glowFx : 0);
    U.v4('uTilt', G ? u.tilt : [0, 0, 0, 0]);
    U.v2('uMotion', G ? u.motion[0] : 0, u.motion[1]);
    U.f('uFxSeed', u.fxSeed);
    U.t('uCov', 3, (u.cut && p.cov ? p.cov : p.dev).tex);
    U.f('uCut', u.cut && p.cov ? 1 : 0);
    draw();
    p.mip = false;
  };
  E.setTrans = function (data, w, h, key) {
    gl.bindTexture(gl.TEXTURE_2D, E.transTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, data);
    E.transFor = key;
  };
  // the Before frame, read back like readFinal (tests: an unedited photo must give the same pixels on both sides)
  E.readBefore = function (p) {
    if (!p.bfin) return null;
    bind(p.bfin);
    const px = new Uint8Array(p.w * p.h * 4);
    gl.readPixels(0, 0, p.w, p.h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px;
  };
  // the coverage of the finished frame (see p.cov), one byte a pixel, rows as readFinal gives them
  E.readCov = function (p) {
    const T = target(p.w, p.h, '8');
    use(progs.cova);
    bind(T);
    U.t('uT', 0, (p.cov || p.L0).tex);
    draw();
    const px = new Uint8Array(p.w * p.h * 4);
    gl.readPixels(0, 0, p.w, p.h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    freeTarget(T);
    const a = new Uint8Array(p.w * p.h);
    for (let i = 0; i < a.length; i++) a[i] = px[i * 4];
    return a;
  };
  // The part of the photo one mask group selects, as straight sRGB RGBA bytes (rows as readFinal gives them): the undeveloped
  // photo of u's geometry pass, whole colours, its alpha the group's weight (FS_CUT; u.M5 marks the group with 2)
  E.lift = function (p, src, u, w, h) {
    E.render(p, src, Object.assign({}, u, { cut: true, lift: true }), w, h, 0);
    if (E.lost || p.w !== w || p.h !== h) throw new Error('the graphics context was lost');
    const T = target(w, h, '8');
    use(progs.copy);
    bind(T);
    U.t('uT', 0, p.cov.tex);
    U.f('uEnc', -1);
    draw();
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    freeTarget(T);
    const a = E.readCov(p);
    for (let i = 0; i < a.length; i++) px[i * 4 + 3] = a[i];
    return px;
  };
  // a transparent original's alpha ({ data: one byte a pixel, w, h }) as a one-channel texture
  E.alphaFrom = function (al) {
    return { tex: tex2d(al.w, al.h, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR, al.data), w: al.w, h: al.h, data: al.data };
  };
  E.readFinal = function (p) {
    bind(p.fin);
    const px = new Uint8Array(p.w * p.h * 4);
    gl.readPixels(0, 0, p.w, p.h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px;
  };
  // the finished frame of a pipe made with p.deep = true, as floats 0..1 (RGBA, rows as readFinal gives them)
  E.readFinalF = function (p) {
    bind(p.fin);
    const px = new Float32Array(p.w * p.h * 4);
    while (gl.getError()) {}
    gl.readPixels(0, 0, p.w, p.h, gl.RGBA, gl.FLOAT, px);
    if (gl.getError()) throw new Error('this graphics driver cannot read the frame back as floats'); // the export says so instead of writing zeros
    return px;
  };
  // downsampled copy of the finished frame for the scopes, a transparent one with straight colours and its coverage as alpha
  E.readSmall = function (p) {
    const T = E.small;
    use(progs.copy);
    bind(T);
    if (!p.mip && p.w > T.w * 2) {
      gl.bindTexture(gl.TEXTURE_2D, p.fin.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      p.mip = true;
    }
    gl.bindTexture(gl.TEXTURE_2D, p.fin.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, p.mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    U.t('uT', 0, p.fin.tex);
    U.f('uEnc', 0);
    U.t('uCov', 1, (p.clear ? p.cov || p.L0 : p.fin).tex);
    U.f('uHasA', p.clear ? 1 : 0);
    draw();
    // the other uses of this program copy opaque pictures. Its coverage sampler goes back to uT's unit: left on unit 1, where
    // the view puts p.bfin, the next draw into p.bfin with this program would be a feedback loop, and Before stayed as it was
    U.f('uHasA', 0);
    U.i('uCov', 0);
    if (!E.smallPx) E.smallPx = new Uint8Array(T.w * T.h * 4);
    gl.readPixels(0, 0, T.w, T.h, gl.RGBA, gl.UNSIGNED_BYTE, E.smallPx);
    return { px: E.smallPx, w: T.w, h: T.h };
  };
  // ---- screen ---------------------------------------------------------------
  // rect: image rectangle in 0..1 canvas coords (y down). v: {split, clip, overlay, nearest, bg}
  E.view = function (p, rect, v) {
    if (E.lost) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    const bg = v.bg;
    gl.clearColor(bg, bg, bg, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!p || !p.fin) return;
    use(progs.view);
    const filt = t => {
      gl.bindTexture(gl.TEXTURE_2D, t.fin.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, v.nearest ? gl.NEAREST : gl.LINEAR);
      if (v.minify && !t.mip) {
        gl.generateMipmap(gl.TEXTURE_2D);
        t.mip = true;
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, v.minify && t.mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    }; // as the Before side below: mipmaps made for the scopes must not soften After alone
    gl.activeTexture(gl.TEXTURE0);
    filt(p);
    gl.uniform1i(cur.loc('uAfter'), 0);
    const b2 = v.mixB > 0 && v.pipeB && v.pipeB.fin && v.pipeB.w === p.w ? v.pipeB : null;
    gl.activeTexture(gl.TEXTURE2);
    if (b2) filt(b2);
    else gl.bindTexture(gl.TEXTURE_2D, p.fin.tex);
    gl.uniform1i(cur.loc('uAfter2'), 2);
    // the before image is display-encoded and filtered exactly like the after image: crisp pixels when zoomed in, the
    // same mipmaps when zoomed out, so an unedited photo looks the same on both sides (the mipmaps of the linear-light
    // copy used to average fine specks brighter than the after side did)
    const bt = (p.bfin || p.fin).tex;
    U.t('uBefore', 1, bt);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, bt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, v.nearest ? gl.NEAREST : gl.LINEAR);
    if (v.minify && !p.bmip) {
      gl.generateMipmap(gl.TEXTURE_2D);
      p.bmip = true;
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, v.minify && p.bmip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    // left of the split: a snapshot's finished frame (v.left, rendered at the same size and filtered as After is), else Before
    const lp = v.left && v.left.fin && v.left.w === p.w && v.left.h === p.h ? v.left : null;
    gl.activeTexture(gl.TEXTURE3);
    if (lp) filt(lp);
    else gl.bindTexture(gl.TEXTURE_2D, bt);
    gl.uniform1i(cur.loc('uLeft'), 3);
    const cw = canvas.width,
      ch = canvas.height;
    gl.viewport(Math.round(rect[0] * cw), Math.round(ch - (rect[1] + rect[3]) * ch), Math.round(rect[2] * cw), Math.round(rect[3] * ch));
    U.f('uSplit', v.split);
    U.f('uClip', v.clip === true ? 3 : +v.clip || 0);
    U.f('uOverlay', v.overlay || 0);
    U.f('uProof', v.proof ? 1 : 0);
    U.f('uDim', v.dim == null ? 1 : v.dim);
    U.f('uMixB', b2 ? v.mixB : 0);
    U.v4('uWipe', v.wipe || [0, 0, 0, 0]);
    U.f('uAsp', p.w / p.h);
    U.v2('uDevIn', v.devIn == null ? 1 : v.devIn, 3.1);
    U.f('uShim', v.shim == null ? -9 : v.shim);
    U.v3('uOvCol', v.ovCol || [0.93, 0.16, 0.13]);
    U.f('uOvMode', v.ovMode || 0);
    U.f('uOvT', v.ovT || 0);
    // what is transparent of each side: After what the edit left, Before the photo's own alpha (or the snapshot's edit)
    const ca = p.clear ? p.cov || p.L0 : null,
      cb = p.clearB ? p.before || p.L0 : null,
      cl = lp ? (lp.clear ? lp.cov || lp.L0 : null) : cb;
    U.t('uCovA', 4, (ca || p.fin).tex);
    U.t('uCovB', 5, (cb || p.fin).tex);
    U.t('uCovL', 6, (cl || p.fin).tex);
    U.v3('uHasA', [ca ? 1 : 0, cb ? 1 : 0, cl ? 1 : 0]);
    draw();
    // the develop passes read the same texture pixel for pixel: give it back its plain linear filtering
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, bt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  };
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    E.lost = true;
    E.onlost && E.onlost();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    E.lost = false;
    E.gen++;
    for (const k in demoProgs) delete demoProgs[k];
    try {
      init();
      E.onrestored && E.onrestored();
    } catch (err) {
      console.warn(err);
      E.lost = true; // nothing here can draw; should the context be lost and restored once more, this runs again
      if (!gl.isContextLost()) E.onrestorefail && E.onrestorefail(err);
    }
  });
  return E;
}
