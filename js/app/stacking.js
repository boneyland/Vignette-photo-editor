import { E, GL } from './gl.js';
import { S, state } from '../core/state.js';
import { readExif } from '../core/analysis.js';
import { dbPut, dbGet, libSave } from './library.js';
import { invalidate, freeImpulse, freeStripes, freeDeblock, freeTone } from './render.js';
import { SRC_MAX, makeImage, openFiles } from './photos.js';
import { decodeOriginal } from './formats.js';
import { hooks } from '../core/hooks.js';
import { ctx2d } from '../core/util.js';

// ============================================================================
// Stacking: several shots of the same scene, lined up on one of them and merged pixel by pixel, so noise falls by about
// the square root of the number of shots. The work is js/stack.js, run in js/stack-worker.js (on the page if workers
// are unavailable). The result is a new 16-bit TIFF photo in the library; the originals are not touched.
// ============================================================================
// MEM: what the worker may hold at once (every frame, the alignment planes, the merged picture and its TIFF); IDLE: how
// long a call may go without a reply or progress before the worker is taken for dead (killed for memory, say) and replaced
export const STACK = {
  worker: /** @type {Worker | null} */ (null),
  broken: false,
  seq: 0,
  wait: new Map(),
  MAX: 16,
  MEM: 480e6,
  ALIGN_MEM: 12e6,
  IDLE: 180000,
  busy: false,
};
function stackKill(w, why) {
  try {
    w.terminate();
  } catch (x) {}
  if (STACK.worker === w) STACK.worker = null;
  for (const p of STACK.wait.values()) {
    clearTimeout(p.timer);
    p.rej(new Error(why));
  }
  STACK.wait.clear();
}
// Super-resolution (js/superres.js): the same burst merged onto a grid 1.5 or 2 times finer, using the hand's sub-pixel
// shifts between shots. SR_MEM: what the worker may hold (every frame, the alignment's planes, the TIFF as it is
// written, about 3 bytes an output pixel); SR_OUT: the most output pixels, so the result still opens and exports.
export const STACK_SCALES = [
    [1, 'Same size'],
    [1.5, '1.5×'],
    [2, '2×'],
  ],
  SR_MEM = 640e6,
  SR_OUT = 48e6;
export const STACK_METHODS = [
  ['robust', 'Average', 'Averages wherever the shots agree. Where something moved, it keeps the reference shot, so there are no ghosts.'],
  [
    'median',
    'Median',
    'Keeps what most shots agree on, so people or cars that pass through fewer than half of them disappear. Best with 5 or more shots; a little less smoothing than Average.',
  ],
  ['mean', 'Plain average', 'Averages everything: the cleanest result for a tripod and a still scene, but anything that moved becomes a ghost.'],
];
function stackWorker() {
  if (STACK.worker || STACK.broken) return STACK.worker;
  try {
    const w = new Worker(new URL('js/stack-worker.js', document.baseURI), { type: 'module' });
    w.onmessage = e => {
      const m = e.data || {},
        p = STACK.wait.get(m.id);
      if (!p) return;
      p.alive();
      if (m.progress) {
        if (p.prog) p.prog(m.progress);
        return;
      }
      clearTimeout(p.timer);
      STACK.wait.delete(m.id);
      if (m.ok) p.res(m.r);
      else p.rej(Object.assign(new Error(m.err), { report: m.report }));
    };
    w.onerror = e => {
      if (e.preventDefault) e.preventDefault();
      console.warn('stack worker failed', e.message || e);
      STACK.broken = true;
      STACK.worker = null;
      try {
        w.terminate();
      } catch (x) {}
      for (const p of STACK.wait.values()) {
        clearTimeout(p.timer);
        p.rej(Object.assign(new Error('the stacking worker stopped'), { load: true }));
      }
      STACK.wait.clear();
    };
    STACK.worker = w;
  } catch (e) {
    console.warn('stack worker unavailable', e);
    STACK.broken = true;
  }
  return STACK.worker;
}
// a stacking job: add(rgba, w, h, name), run(o, progress) -> { report, w, h, tif }, free()
async function stackJob() {
  const w = stackWorker();
  if (w) {
    const call = (cmd, o, transfer, prog) =>
      new Promise((res, rej) => {
        const id = ++STACK.seq,
          p = { res, rej, prog, timer: 0 };
        p.alive = () => {
          clearTimeout(p.timer);
          p.timer = setTimeout(() => stackKill(w, 'the stacking worker stopped responding (out of memory?); try fewer or smaller photos'), STACK.IDLE);
        };
        p.alive();
        STACK.wait.set(id, p);
        w.postMessage(Object.assign({ id, cmd }, o), transfer || []);
      });
    try {
      await call('new', { o: {} });
      return {
        add: (px, pw, ph, name) => call('add', { buf: px.buffer, w: pw, h: ph, name }, [px.buffer]),
        run: (o, prog) => call('run', { o }, null, prog),
        free: () => call('free', {}).catch(() => {}),
      };
    } catch (e) {
      if (!e.load) throw e;
    }
  }
  const { VignetteStack } = await import('../stack.js');
  await import('../superres.js');
  const job = new VignetteStack.Job();
  return {
    add: async (px, pw, ph, name) => job.add(px, pw, ph, name),
    free: async () => {},
    run: async (o, prog) => {
      await new Promise(r => setTimeout(r, 30));
      if (o.scale > 1) {
        const r = await job.superres(o, prog);
        return { report: r.report, w: r.w, h: r.h, tif: r.tif };
      }
      const r = job.run(o, prog);
      return { report: r.report, w: r.w, h: r.h, tif: await VignetteStack.tiff16(r.px, r.w, r.h) };
    },
  };
}
// srcs: [{ name, blob } or { name, get: async () => blob, exif }]; o: { method: robust | median | mean, ref: index into srcs
// (else the sharpest), scale: 1 (default), 1.5 or 2 for super-resolution (which has its own merge, so method is ignored) }
// resolves { report, skipped, photo }, with the stacked photo added to the library and open
export async function stackPhotos(srcs, o) {
  o = o || {};
  if (STACK.busy) throw new Error('a stack is already being made');
  if (srcs.length < 2) throw new Error('select at least two photos of the same scene');
  if (srcs.length > STACK.MAX) throw new Error('stack at most ' + STACK.MAX + ' photos at a time');
  STACK.busy = true;
  const N = srcs.length,
    skipped = [],
    used = [],
    SR = STACK_SCALES.some(z => z[0] === +o.scale && z[0] > 1) ? +o.scale : 0;
  /** @type {Awaited<ReturnType<typeof stackJob>> | null} */
  let job = null,
    W = 0,
    H = 0,
    aspect = 0,
    refAt = -1;
  try {
    job = await stackJob();
    for (let i = 0; i < N; i++) {
      const s = srcs[i];
      hooks.busy(true, 'Reading ' + (i + 1) + ' of ' + N, (0.4 * i) / N);
      /** @type {any} */
      let dec = null,
        /** @type {Blob | null} */
        blob = null;
      try {
        blob = s.blob || (await s.get());
        if (blob) dec = await decodeOriginal(blob, SRC_MAX, { eightBit: true });
      } catch (e) {
        console.warn(e);
      }
      if (!dec || !blob) {
        // (dec is there only when blob is)
        if (i === o.ref) throw new Error('the reference photo, ' + s.name + ', could not be read');
        skipped.push(s.name + ' (could not be read)');
        continue;
      }
      if (!s.exif) {
        s.exif = dec.exif || null;
        if (!s.exif && (/jpe?g$/i.test(blob.type || '') || /\.jpe?g$/i.test(s.name || ''))) {
          try {
            s.exif = readExif(await blob.slice(0, 393216).arrayBuffer());
          } catch (e) {}
        }
      }
      blob = null;
      const bmp = dec.bmp,
        bw = bmp.width,
        bh = bmp.height;
      // the working size: the first photo's, within the editor's limit, and small enough that the worker's peak fits in
      // STACK.MEM: 3 bytes a pixel for each frame and its alignment planes (up to ALIGN_MEM each, whatever the size), then the
      // merged picture (6 bytes a pixel) and its TIFF (about 12 while it is written)
      // For super-resolution, frames are not shrunk unless they must be (what is between their pixels is the point): its
      // peak is the frames, two float planes while lining up, and the TIFF as it is written (about 3 bytes an output pixel)
      if (!W) {
        const k = Math.min(
          1,
          SRC_MAX / Math.max(bw, bh),
          SR
            ? Math.min(Math.sqrt(SR_MEM / (bw * bh * (3 * N + 8 + 3 * SR * SR))), Math.sqrt(SR_OUT / (bw * bh * SR * SR)))
            : Math.sqrt(Math.max(1e6, STACK.MEM - N * STACK.ALIGN_MEM) / (bw * bh * (3 * N + 18))),
        );
        W = Math.max(16, Math.round(bw * k));
        H = Math.max(16, Math.round(bh * k));
        aspect = bw / bh;
      } else if (Math.abs(bw / bh / aspect - 1) > 0.01) {
        if (bmp.close) bmp.close();
        if (i === o.ref) throw new Error('the reference photo, ' + s.name + ', is a different shape from the first');
        skipped.push(s.name + ' (a different shape, ' + bw + ' × ' + bh + ')');
        continue;
      }
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const x = ctx2d(c, { willReadFrequently: true });
      x.imageSmoothingQuality = 'high';
      x.drawImage(bmp, 0, 0, W, H);
      if (bmp.close) bmp.close();
      const px = x.getImageData(0, 0, W, H).data;
      c.width = c.height = 1;
      if (i === o.ref) refAt = used.length;
      used.push(s);
      await job.add(px, W, H, s.name);
    }
    if (used.length < 2) throw new Error('fewer than two of the photos could be read' + (skipped.length ? ': ' + skipped.join(', ') : ''));
    const method = STACK_METHODS.some(m => m[0] === o.method) ? o.method : 'robust';
    const r = await job.run({ method, ref: refAt >= 0 ? refAt : undefined, scale: SR || undefined }, p =>
      hooks.busy(
        true,
        p.stage === 'align'
          ? 'Lining up ' + p.done + ' of ' + p.of
          : p.stage === 'refine'
            ? 'Lining up ' + (p.done + 1) + ' of ' + p.of + ' to a fraction of a pixel'
            : p.stage === 'merge'
              ? SR
                ? 'Building the ' + SR + '× picture'
                : 'Merging ' + used.length + ' shots'
              : 'Saving the stack',
        SR
          ? p.stage === 'align'
            ? 0.4 + (0.1 * p.done) / p.of
            : p.stage === 'refine'
              ? 0.5 + (0.1 * (p.done + 1)) / p.of
              : p.stage === 'merge'
                ? 0.6 + (0.37 * p.done) / p.of
                : 0.97
          : p.stage === 'align'
            ? 0.4 + (0.2 * p.done) / p.of
            : p.stage === 'merge'
              ? 0.6 + (0.35 * p.done) / p.of
              : 0.97,
      ),
    );
    const ref = used[r.report.reference],
      name = ref.name + (SR ? ' (' + SR + '× from ' + r.report.used + ')' : ' (stack of ' + r.report.used + ')');
    hooks.busy(true, SR ? 'Opening the ' + SR + '× picture' : 'Opening the stack', 0.99);
    // the reference shot as the merge saw it (W x H), kept with a super-resolution so it can be compared with it
    let base = null;
    if (SR) {
      try {
        base = await stackBase(ref, W, H);
      } catch (e) {
        console.warn('base photo', e);
      }
    }
    const img = await openFiles([new File([r.tif], name + '.tif', { type: 'image/tiff' })]);
    if (!img) throw new Error('the stacked photo was made but could not be opened');
    if (base && img.dbid) {
      await dbPut('blobs', base, img.dbid + '.base');
      img.lib.base = { w: W, h: H, scale: SR, name: ref.name };
      hooks.renderSnaps();
    }
    // the reference's camera, lens, exposure and date; not its orientation (already applied) or RAW format (this is a TIFF)
    if (ref.exif) {
      const e = Object.assign({}, ref.exif);
      delete e.orientation;
      delete e.raw;
      img.exif = Object.assign({}, img.exif, e);
    }
    img.hist[0].label = (SR ? 'Super-resolution ' + SR + '× from ' : 'Stacked from ') + r.report.used + ' photos';
    libSave(img);
    hooks.renderHistory();
    return { report: r.report, skipped, photo: { name: img.name, width: img.w, height: img.h } };
  } finally {
    STACK.busy = false;
    hooks.busy(false);
    if (job) job.free();
  }
}
async function stackBase(s, W, H) {
  const blob = s.blob || (await s.get()),
    dec = await decodeOriginal(blob, SRC_MAX, { eightBit: true }),
    bmp = dec.bmp;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const x = ctx2d(c);
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, 0, 0, W, H);
  if (bmp.close) bmp.close();
  return await new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('PNG'))), 'image/png')); // lossless: the comparison is with the shot itself
}
// Catmull-Rom bicubic from w x h to OW x OH, pixel centres lined up as the super-resolution grid is ((X + 0.5) / s - 0.5);
// a source row is interpolated across once and kept while four output rows need it
function bicubicUp(src, w, h, OW, OH) {
  const out = new Uint8ClampedArray(OW * OH * 4),
    sx = w / OW,
    sy = h / OH;
  const cub = t => {
    const a = Math.abs(t);
    return a < 1 ? (1.5 * a - 2.5) * a * a + 1 : a < 2 ? ((-0.5 * a + 2.5) * a - 4) * a + 2 : 0;
  };
  const XI = new Int32Array(OW * 4),
    XW = new Float32Array(OW * 4);
  for (let X = 0; X < OW; X++) {
    const u = (X + 0.5) * sx - 0.5,
      x0 = Math.floor(u);
    for (let k = 0; k < 4; k++) {
      const xi = x0 - 1 + k;
      XI[X * 4 + k] = Math.min(w - 1, Math.max(0, xi)) * 4;
      XW[X * 4 + k] = cub(u - xi);
    }
  }
  const rows = new Map(),
    row = y => {
      let r = rows.get(y);
      if (r) return r;
      r = new Float32Array(OW * 3);
      const o = y * w * 4;
      for (let X = 0; X < OW; X++) {
        let a = 0,
          b = 0,
          c = 0;
        for (let k = 0; k < 4; k++) {
          const q = o + XI[X * 4 + k],
            t = XW[X * 4 + k];
          a += src[q] * t;
          b += src[q + 1] * t;
          c += src[q + 2] * t;
        }
        r[X * 3] = a;
        r[X * 3 + 1] = b;
        r[X * 3 + 2] = c;
      }
      rows.set(y, r);
      return r;
    };
  for (let Y = 0; Y < OH; Y++) {
    const v = (Y + 0.5) * sy - 0.5,
      y0 = Math.floor(v),
      R = [],
      T = [];
    for (let k = 0; k < 4; k++) {
      const yi = y0 - 1 + k;
      R.push(row(Math.min(h - 1, Math.max(0, yi))));
      T.push(cub(v - yi));
    }
    for (const y of rows.keys()) if (y < Math.max(0, y0 - 1)) rows.delete(y);
    const o = Y * OW * 4;
    for (let X = 0; X < OW; X++) {
      const i = X * 3;
      for (let ch = 0; ch < 3; ch++) out[o + X * 4 + ch] = R[0][i + ch] * T[0] + R[1][i + ch] * T[1] + R[2][i + ch] * T[2] + R[3][i + ch] * T[3];
      out[o + X * 4 + 3] = 255;
    }
  }
  return out;
}
// the base shot of a super-resolution, enlarged by bicubic to the picture's working size: a stand-in photo the split view
// renders with the current edit, made when a comparison asks for it and freed when it ends
export function baseFor(img) {
  const B = S.baseCmp;
  if (B && B.for === img) return B.b;
  if (B) freeBase();
  if (!GL || !img || !img.lib || !img.lib.base) return null;
  const me = (S.baseCmp = { for: img, b: /** @type {import('./photos.js').Photo | null} */ (null) });
  (async () => {
    const blob = await dbGet('blobs', img.dbid + '.base');
    if (!blob) throw new Error('the base photo is missing');
    const bmp = await createImageBitmap(blob),
      w = bmp.width,
      h = bmp.height,
      c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = ctx2d(c, { willReadFrequently: true });
    x.drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    const up = bicubicUp(x.getImageData(0, 0, w, h).data, w, h, img.w, img.h);
    c.width = img.w;
    c.height = img.h;
    ctx2d(c).putImageData(new ImageData(up, img.w, img.h), 0, 0);
    if (S.baseCmp !== me) return;
    me.b = makeImage({
      name: img.lib.base.name,
      kind: 'base',
      w: img.w,
      h: img.h,
      origW: img.origW,
      origH: img.origH,
      stats: img.stats,
      exif: img.exif,
      bitmap: c,
      src: E.sourceFrom(c, img.w, img.h),
    });
    state.snapKey = '';
    invalidate(0);
  })().catch(e => {
    console.warn(e);
    if (S.baseCmp === me) {
      hooks.toast('Could not show the base photo: ' + e.message, 4000);
      hooks.compareBase(false);
    }
  });
  return null;
}
export function freeBase() {
  const B = S.baseCmp;
  S.baseCmp = null;
  if (!B || !B.b) return;
  const b = B.b;
  freeDeblock(b);
  freeStripes(b);
  freeImpulse(b);
  freeTone(b);
  if (b.src) E.freeTex(b.src.tex);
  b.src = null;
  b.bitmap = null;
}
