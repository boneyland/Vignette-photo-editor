// Rendering: scheduling and the view's geometry, the CPU-cleaned source passes, tweens and the thumbnail queue (docs/es-modules-migration.md, step 2.1).
import { MAXM } from '../core/constants.js';
import { clamp, $ } from '../core/util.js';
import { S, state, curPhoto } from '../core/state.js';
import {
  LOOKS,
  blockScale,
  buildLut,
  darkKeep,
  buildUniforms,
  cpuReadable,
  bgActs,
  cutsOut,
  guided,
  isCut,
  lookById,
  maskGroupEnd,
  outSize,
  toLin,
} from '../core/model.js';
import { frameLayout } from '../core/frame-layout.js';
import { E, GL } from './gl.js';
import { maskInHand } from './layer-stack.js';
import { VL } from '../layers.js';
import { impulseOpts, impulseRun, descreenRun, screenFor, screenF0, descreenOpts } from './cleanup.js';
import { hooks } from '../core/hooks.js';
export const ovc = $('#ov'),
  viewEl = $('#view'),
  appEl = $('#app');
export const phoneMQ = matchMedia('(max-width:820px), (pointer:coarse) and (max-height:500px)'); // a phone held sideways is still a phone
export const isPhone = () => phoneMQ.matches;
export const coarse = matchMedia('(pointer:coarse)').matches;
export const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
export const PROXY_MAX = coarse ? 1280 : 1680;
export const mainPipe = GL ? E.pipe() : null,
  thumbPipe = GL ? E.pipe() : null,
  pipeB = GL ? E.pipe() : null,
  snapPipe = GL ? E.pipe() : null;
export const syncers = [];
export const syncAll = () => {
  for (const f of syncers) f();
};
export const cropMode = () => S.tool === 'crop';
// ---- render scheduling ----------------------------------------------------------------
const STAGE0 = new Set([
    'ca',
    'nr',
    'nrColor',
    'deblock',
    'mottle',
    'halo',
    'impulse',
    'impulseWin',
    'descreen',
    'moire',
    'stripes',
    'stripeDir',
    'deband',
    'hdr',
    'hdrDetail',
    'hdrBright',
    'hdrContrast',
    'hdrColor',
    'lensDist',
    'lensVig',
    'defringeP',
    'defringeG',
  ]),
  STAGE2 = new Set([
    'vignette',
    'vigMid',
    'vigRound',
    'vigFeather',
    'grain',
    'grainSize',
    'grainRough',
    'dust',
    'scratches',
    'leak',
    'leakType',
    'leakRot',
    'leakMode',
    'diffuse',
    'glow',
    'tilt',
    'tiltPos',
    'tiltWidth',
    'tiltAngle',
    'motion',
    'motionAngle',
    'fxSeed',
  ]);
export const stageFor = k => (STAGE0.has(k) ? 0 : STAGE2.has(k) ? 2 : 1);
export function invalidate(stage) {
  state.dirtyStage = Math.min(state.dirtyStage, stage == null ? 1 : stage);
  schedule();
}
export function schedule() {
  if (!state.raf) state.raf = requestAnimationFrame(hooks.frame);
}
export const viewSize = () => [viewEl.clientWidth, viewEl.clientHeight];
export function fullOut() {
  return outSize(S.cur, state.P.geo, cropMode());
}
function framedLayout() {
  if (cropMode() || !S.cur) return null;
  const [ow, oh] = fullOut();
  return frameLayout(ow, oh, state.P.frame);
}
export function fitZoom() {
  const [vw, vh] = viewSize(),
    [ow, oh] = fullOut(),
    L = framedLayout(),
    W = L ? L.W : ow,
    H = L ? L.H : oh,
    pad = cropMode() ? (isPhone() ? 22 : 44) : L ? (isPhone() ? 14 : 34) : isPhone() ? (appEl.dataset.mode === 'simple' ? 0 : 8) : 26;
  return Math.min((vw - pad * 2) / W, (vh - pad * 2) / H);
}
export const curZoom = () => (S.zoom == null ? fitZoom() : S.zoom);
export function viewRect() {
  // image rectangle in CSS px inside #view
  const [vw, vh] = viewSize(),
    [ow, oh] = fullOut(),
    z = curZoom(),
    w = ow * z,
    h = oh * z,
    L = framedLayout();
  // on a phone in Simple the top bar floats over the photo: a wide photo that has room is centred in the space below the bar
  const oy = isPhone() && appEl.dataset.mode === 'simple' && S.zoom == null && vh - (L ? L.H * z : h) >= 56 ? 28 : 0;
  if (L) {
    const W = L.W * z,
      H = L.H * z,
      x0 = (vw - W) / 2 + S.pan[0],
      y0 = (vh - H) / 2 + S.pan[1] + oy;
    return [Math.round(x0 + L.x * z), Math.round(y0 + L.y * z), w, h];
  }
  return [Math.round((vw - w) / 2 + S.pan[0]), Math.round((vh - h) / 2 + S.pan[1] + oy), w, h];
}
export function clampPan() {
  const [vw, vh] = viewSize(),
    [ow, oh] = fullOut(),
    z = curZoom(),
    mx = Math.max(0, (ow * z - vw) / 2 + 40),
    my = Math.max(0, (oh * z - vh) / 2 + 40);
  S.pan[0] = clamp(S.pan[0], -mx, mx);
  S.pan[1] = clamp(S.pan[1], -my, my);
}
export function previewSize() {
  const [ow, oh] = fullOut(),
    full = Math.max(ow, oh),
    shown = full * curZoom() * DPR();
  const fitShown = full * fitZoom() * DPR();
  // three working sizes only, so zooming never thrashes the render targets: fit, proxy, full
  let long = S.zoom == null || shown <= fitShown * 1.05 ? clamp(fitShown, 360, PROXY_MAX) : shown <= PROXY_MAX * 1.1 ? PROXY_MAX : full;
  if (S.draft && long > PROXY_MAX) long = PROXY_MAX;
  long = Math.min(full, Math.ceil(long / 16) * 16);
  const I = curPhoto();
  if (!I.full) long = Math.min(long, Math.max(I.src.w, I.src.h) * 2);
  const s = long / full;
  return [Math.max(8, Math.round(ow * s)), Math.max(8, Math.round(oh * s)), s];
}
export function syncMasks(img, p) {
  for (let i = 0; i < Math.min(MAXM, p.masks.length); i++) {
    const r = p.masks[i].raster;
    if (r && state.uploaded[i] !== r) {
      E.setMaskLayer(i, r);
      state.uploaded[i] = r;
    }
  }
}
// a brush dab: only the part of the raster it changed goes up, and only over that raster. When an export has put another one
// there between two tiles, the dab would land in the export's mask; the next syncMasks() for the view sends the whole raster
export function syncDab(layer, raster, x, y, w, h) {
  if (state.uploaded[layer] === raster) E.setMaskLayer(layer, raster, x, y, w, h);
}
// dehaze transmission: dark channel of the source against its airlight, refined by a guided filter so it
// follows edges (the land under a hazy sky keeps its own, high transmission), at about 480 px
function ensureTrans(img) {
  if (!GL || !img.src || E.lost) return;
  if (!img.trans) {
    const long = 480,
      sc = long / Math.max(img.w, img.h),
      w = Math.max(16, Math.round(img.w * sc)),
      h = Math.max(16, Math.round(img.h * sc));
    const px = E.readSource(img.src, w, h),
      n = w * h,
      A = (img.stats && img.stats.air) || [0.9, 0.9, 0.9];
    const dk = new Float32Array(n),
      Y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const r = toLin(px[i * 4] / 255),
        g = toLin(px[i * 4 + 1] / 255),
        b = toLin(px[i * 4 + 2] / 255);
      dk[i] = Math.min(r / A[0], g / A[1], b / A[2]);
      Y[i] = Math.sqrt(0.2126 * r + 0.7152 * g + 0.0722 * b);
    }
    const R = 4,
      mn = new Float32Array(n),
      m2 = new Float32Array(n); // min filter, separable
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let v = 9;
        for (let k = -R; k <= R; k++) v = Math.min(v, dk[y * w + clamp(x + k, 0, w - 1)]);
        mn[y * w + x] = v;
      }
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let v = 9;
        for (let k = -R; k <= R; k++) v = Math.min(v, mn[clamp(y + k, 0, h - 1) * w + x]);
        m2[y * w + x] = 1 - 0.92 * clamp(v, 0, 1);
      }
    const t = guided(Y, m2, w, h, 10, 0.0015),
      out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = Math.round(clamp(t[i], 0.05, 1) * 255);
    img.trans = { k: ++transSeq, data: out, w, h };
  }
  const key = img.id + ':' + img.trans.k;
  if (E.transFor !== key) E.setTrans(img.trans.data, img.trans.w, img.trans.h, key);
}
let transSeq = 0;
const needsTrans = p => p.dehaze !== 0 || p.masks.some(m => m.adj && m.adj.dehaze) || (lookById(p.look).adj || {}).dehaze;
// the CPU clean-ups of the source, as one job: descreen, then impulse noise
const cpuOpts = p => {
  const im = impulseOpts(p),
    ds = descreenOpts(p);
  return im || ds ? { key: (im ? impulseKey(im) : '-') + '|' + (ds ? ds.s : '-'), im, ds } : null;
};
const impulseKey = o => o.k + ':' + o.R;
const impulseUsable = img => GL && img && img.id && cpuReadable(img.src) && !E.lost;
const impulseDone = (img, key) => img.imp && img.imp.src === img.src && img.imp.key === key;
// one job at a time per photo; a slider drag asks many times and only the latest setting is made next
async function impulsePump(img) {
  const q = img.impQ;
  if (q.busy) return;
  q.busy = true;
  /** @type {{ key: string, im: any, ds: any } | null} */
  let job = null;
  try {
    while (q.want && impulseUsable(img) && !impulseDone(img, q.want.key)) {
      const now = (job = q.want);
      const { key, im, ds } = now,
        src = img.src,
        w = src.w,
        h = src.h;
      const show = S.cur === img && w * h > (ds ? 5e5 : 2e6);
      if (show) hooks.busy(true, ds ? 'Removing the halftone screen' : 'Removing impulse noise', 0.5);
      const px = E.readSource(src, w, h),
        px0 = src.hdr ? px.slice() : null,
        t0 = performance.now();
      let n = 0,
        /** @type {{ tiles?: any, pitch?: number, screens?: number, ms?: number, none?: boolean } | null} */
        dsr = null;
      try {
        if (ds) {
          const sc = screenFor(img, src, px, w, h),
            t1 = performance.now();
          dsr = sc
            ? { tiles: await descreenRun(px, w, h, Object.assign({ s: ds.s, f0: screenF0(sc) }, sc)), pitch: sc.pitch, screens: sc.fund.length / 2, ms: 0 }
            : { none: true };
          dsr.ms = Math.round(performance.now() - t1);
        }
        if (im) n = await impulseRun(px, w, h, im.k, im.R);
      } finally {
        if (show) hooks.busy(false);
      }
      const ms = Math.round(performance.now() - t0);
      if (img.src !== src || E.lost) continue;
      // a float source keeps its own pixels, and takes only what the clean-up changed
      const out = px0 ? E.sourceDelta(src, px0, px) : E.sourceFrom(new ImageData(new Uint8ClampedArray(px.buffer), w, h), w, h);
      if (img.imp) E.freeTex(img.imp.out.tex);
      img.imp = { src, key, out, n, ds: dsr, w, h, ms };
      if (S.cur === img) {
        // the compared snapshot asks again, for its own setting too when this one was the current edit's
        if (snapWaits) state.snapKey = '';
        invalidate(0);
      } else if (S.baseCmp && S.baseCmp.b === img) invalidate(0);
      q.waiters.splice(0).forEach(r => r());
    }
  } catch (e) {
    console.warn('source clean-up (descreen, impulse noise) failed', e);
    if (q.want && job && q.want.key === job.key) q.want = null; // another setting, asked for meanwhile, is still made below
  } finally {
    q.busy = false;
    q.waiters.splice(0).forEach(r => r());
  }
  if (q.want && impulseUsable(img) && !impulseDone(img, q.want.key)) impulsePump(img);
}
// the compared snapshot's side was drawn before its clean-up was made. A photo keeps one result, so when the snapshot and the
// edit ask for different ones each takes the place of the other; a side that has been drawn with its own does not ask again
let snapWaits = false;
const impQ = img => img.impQ || (img.impQ = { busy: false, want: null, waiters: [] });
function impulseAsk(img, o) {
  const q = impQ(img);
  q.want = o;
  impulsePump(img);
}
// the photo's source with impulse noise removed when the setting asks for it; until the worker is done, the last result
// made from this source (or the photo itself), and the view renders again when it lands
function impulseSrc(img, p) {
  const o = cpuOpts(p);
  if (!o || !impulseUsable(img)) return img && img.src;
  const key = o.key;
  if (impulseDone(img, key)) return img.imp.out;
  impulseAsk(img, o);
  return img.imp && img.imp.src === img.src ? img.imp.out : img.src;
}
// resolves once the source for p is ready (export, previews and agent tools wait for it); returns img.imp or null
export async function impulseReady(img, p) {
  const o = cpuOpts(p);
  if (!o || !impulseUsable(img)) return null;
  const key = o.key;
  for (let tries = 0; tries < 4 && !impulseDone(img, key); tries++) {
    await new Promise(r => {
      impQ(img).waiters.push(r);
      impulseAsk(img, o);
    });
  }
  return impulseDone(img, key) ? img.imp : null;
}
// after impulseReady(): p asks for a clean-up that this source can have, and it could not be made. Not true when nothing is
// asked for, nor for a source these clean-ups never apply to (a camera RAW)
export function impulseFailed(img, p) {
  const o = cpuOpts(p);
  return !!o && impulseUsable(img) && !impulseDone(img, o.key);
}
// the recipe without them, for a picture made in tiles once they failed: every tile would ask again, and one that then got its
// clean-up would not match its neighbours
export const withoutImpulse = p => Object.assign({}, p, { impulse: 0, descreen: 0 });
export function freeImpulse(img) {
  if (img && img.imp) {
    if (GL) E.freeTex(img.imp.out.tex);
    img.imp = null;
  }
  if (img && img.impQ) img.impQ.want = null;
}
// the source the pipeline starts from: the photo itself, or its cleaned copy (impulse noise, JPEG blocks and ringing, sharpening halos),
// made once per setting and kept on the photo
// stripes and banding (row and column offsets), on the source; made once per setting and kept on the photo
const stripeOpts = p =>
  !(p.stripes > 0) ? null : { T: (2 + 16 * Math.pow(Math.min(100, p.stripes) / 100, 2)) / 255, rows: p.stripeDir !== 2, cols: p.stripeDir !== 1 };
function stripeSrc(img, p, base) {
  const o = stripeOpts(p);
  if (!o || !GL || !E.float || !img || !img.id || !base || E.lost) return base;
  const key = o.T.toFixed(5) + ':' + o.rows + ':' + o.cols,
    d = img.stp;
  if (d && d.src === base && d.key === key) return d.out;
  if (d) freeStripes(img);
  const t0 = performance.now(),
    out = E.destripe(base, o);
  img.stp = { src: base, key, out, ms: Math.round(performance.now() - t0) };
  return out;
}
export function freeStripes(img) {
  if (img && img.stp) {
    if (GL && img.stp.out !== img.stp.src) E.freeTex(img.stp.out.tex);
    img.stp = null;
  }
}
export function deblockSrc(img, p) {
  const base = stripeSrc(img, p, impulseSrc(img, p));
  if (!GL || !img || !img.id || !img.src || img.src.hdr || base.hdr) return base;
  const { B, blocks, k } = blockScale(base.w, img.origW); // of the source cleaned here: img.w is the working copy's, also when src is the original
  const blk = blocks && p.deblock > 0 ? Math.round(p.deblock) / 100 : 0; // shrunk so far that the blocks are gone: nothing to do
  const halo = p.halo > 0 ? Math.round(p.halo) / 100 : 0;
  if (!blk && !halo) return base;
  const key = blk + ':' + halo,
    d = img.dbk;
  if (d && d.src === base && d.key === key) return d.out;
  if (d) E.freeTex(d.out.tex);
  img.dbk = { src: base, key, out: E.cleanSrc(base, { block: blk, B, ring: blk, halo, k }) };
  return img.dbk.out;
}
export function freeDeblock(img) {
  if (img && img.dbk) {
    if (GL) E.freeTex(img.dbk.out.tex);
    img.dbk = null;
  }
}
// the HDR look (fast local Laplacian tone mapping), last of the source passes: on the cleaned source, made once per setting
export const HDR_KEYS = ['hdr', 'hdrDetail', 'hdrBright', 'hdrContrast', 'hdrColor'];
export const HDR_ONE_CLICK = { hdr: 65, hdrDetail: 30, hdrBright: 0, hdrContrast: 10, hdrColor: 15 };
export const hdrOpts = p =>
  !p.hdr
    ? null
    : {
        a: (p.hdr || 0) / 100,
        detail: (p.hdrDetail || 0) / 100,
        bright: (p.hdrBright || 0) / 100,
        contrast: (p.hdrContrast || 0) / 100,
        color: (p.hdrColor || 0) / 100,
      };
// A photo rendered through a stand-in with no id (Library thumbnails, compare and Sync previews of photos not open) gets
// its own uncached result, which renderWith frees after the render.
function toneSrc(img, p, base) {
  const o = hdrOpts(p);
  if (!o || !GL || !E.float || !img || !base || E.lost) {
    if (img && img.tmo) freeTone(img);
    return base;
  }
  if (!img.id) return E.toneMap(base, o);
  const key = HDR_KEYS.map(k => p[k] || 0).join(':'),
    d = img.tmo;
  if (d && d.src === base && d.key === key) return d.out;
  if (d) freeTone(img);
  const out = E.toneMap(base, o);
  img.tmo = { src: base, key, out };
  return out;
}
export function freeTone(img) {
  if (img && img.tmo) {
    if (GL && img.tmo.out !== img.tmo.src) E.freeTex(img.tmo.out.tex);
    img.tmo = null;
  }
}
// after a lost context a RAW or 16-bit TIFF shows at 8 bits until its float source is made again (restore.js): what leaves the
// editor waits for that, and stops if the photo was closed meanwhile
export async function floatReady(img) {
  if (!img || !img.redev) return;
  while (img.redev) await img.redev;
  if (!img.src) throw new Error('the photo was closed meanwhile');
}
// every source pass, in order: impulse noise and descreen, stripes, JPEG blocks and halos, then the HDR look
export const sourceFor = (img, p) => toneSrc(img, p, deblockSrc(img, p));
// true when the develop and finish passes would change nothing: no look, every tone, colour, detail and effect setting
// at rest, the curves straight and no masks (the source clean-ups and lens corrections are checked by the pipeline)
const DEV_KEYS = [
  'exposure',
  'contrast',
  'highlights',
  'shadows',
  'whites',
  'blacks',
  'fade',
  'temp',
  'tint',
  'vibrance',
  'saturation',
  'texture',
  'clarity',
  'dehaze',
  'sharpen',
  'nr',
  'nrColor',
  'mottle',
  'moire',
  'deband',
  'pcHi',
  'pcLi',
  'pcDa',
  'pcSh',
  'vignette',
  'grain',
  'halation',
  'bloom',
  'dust',
  'scratches',
  'leak',
  'diffuse',
  'glow',
  'tilt',
  'motion',
];
export function devIdentity(p, e) {
  return (
    !e._a &&
    DEV_KEYS.every(k => !e[k]) &&
    !p.masks.length &&
    !(p.layers || []).some(l => l.on) &&
    !bgActs(p) &&
    p.hsl.every(b => !b[0] && !b[1] && !b[2]) &&
    ['sh', 'mid', 'hi'].every(k => !p.grade[k][1] && !p.grade[k][2]) &&
    ['rgb', 'r', 'g', 'b'].every(k => JSON.stringify(p.curve[k]) === '[[0,0],[1,1]]')
  );
}
export function renderWith(pipe, img, p, w, h, stage, o) {
  if (GL && needsTrans(p)) ensureTrans(img);
  const u = buildUniforms(img, p, o);
  const lut = buildLut(p, u._e, darkKeep(img.stats));
  if (lut) E.setLut(lut);
  u.rawSrc = img.src;
  u.ident = !u.outSharp && devIdentity(p, u._e);
  const base = deblockSrc(img, p),
    src = toneSrc(img, p, base);
  E.render(pipe, src, u, w, h, stage, o.share);
  if (!img.id && src !== base) E.freeTex(src.tex);
  return u;
}
// what the masks of the first stage look like now, those of layers and those that make the photo transparent (their shapes,
// which raster or outlines, and every brush dab), and the unlocked Background's settings, so a change re-runs it
const rasterIds = new WeakMap();
state.stampGen = 0;
let rasterSeq = 0,
  firstStageKey = '',
  lastCut = false;
// a number for an object that is replaced rather than changed (mask pixels, outlines, a source)
export const objId = r => (r ? rasterIds.get(r) || (rasterIds.set(r, ++rasterSeq), rasterSeq) : 0);
// what these masks (indices) of a recipe look like: another string whenever a pixel of them may differ
export const maskStamp = (p, ix) =>
  JSON.stringify([
    [...ix].map(i => {
      const m = p.masks[i];
      return [JSON.stringify(m, (k, v) => (k === 'raster' || k === 'base' || k === 'adj' || k === 'parts' ? undefined : v)), objId(m.raster), objId(m.parts)];
    }),
    state.stampGen,
  ]);
function firstStageState(p) {
  const ix = p.layers && p.layers.some(l => l.on) ? VL.maskIndices(p.masks) : new Set();
  p.masks.forEach((m, i) => {
    if (isCut(p.masks, i)) for (let k = i, e = maskGroupEnd(p.masks, i); k < e; k++) ix.add(k);
  });
  return (ix.size ? maskStamp(p, ix) : '') + (p.bg ? JSON.stringify(p.bg) : '');
}
// the snapshot shown left of the split, if any: its recipe with the current framing, so both halves line up
export function cmpSnapP() {
  const c = S.cmpSnap,
    I = S.cur;
  if (!c || !I || !S.splitOn) return null;
  if (c.base) return S.baseCmp && S.baseCmp.for === I && S.baseCmp.b ? state.P : null;
  if (I.snaps.indexOf(c.snap) < 0) return null;
  return Object.assign({}, c.snap.P, { geo: state.P.geo });
}
export function renderMain(stage) {
  const img = S.cur;
  if (!img) return;
  if (!GL) {
    hooks.render2D();
    return;
  }
  const [w, h, s] = previewSize(),
    lt = I => L => hooks.layerTex(L, I, img.h * s); // the view may show a text or shape layer's draft while it is edited (layer-tex.js)
  const key = img.id + ':' + img.src.w + ':' + cropMode();
  if (key !== state.lastPipeKey) {
    stage = 0;
    state.lastPipeKey = key;
  }
  const mk = firstStageState(state.P);
  if (mk !== firstStageKey) {
    firstStageKey = mk;
    stage = 0;
    if (cutsOut(state.P) !== lastCut) queueLooks(); // the Look previews show the photo transparent too
    lastCut = cutsOut(state.P);
  }
  // a snapshot compared in the split: its own full render, at the same size and in the current framing, made again only
  // when the snapshot, the size or the framing changes, or when a clean-up or a layer it was drawn without lands; it may
  // evict the source clean-up caches, so After then starts over
  if (S.cmpSnap && S.cmpSnap.base && S.splitOn) hooks.baseFor(img);
  else if (S.baseCmp) hooks.freeBase();
  const sp = cmpSnapP();
  // the base shot of a super-resolution: the current edit, so it renders whenever After does
  const cs = S.cmpSnap; // cmpSnapP() returns a recipe only when there is one
  if (sp && cs && cs.base) {
    const sk = JSON.stringify(['base', img.id, w, h, s, cropMode(), cs.seq]),
      st = sk === state.snapKey ? stage : 0;
    syncMasks(img, state.P);
    renderWith(snapPipe, S.baseCmp.b, state.P, w, h, st, { full: cropMode(), sel: -1, scale: s, seed: 0, layerTex: lt(S.baseCmp.b) });
    state.snapKey = sk;
    stage = Math.min(stage, st);
  } else if (sp && cs) {
    const sk = JSON.stringify([img.id, w, h, s, cropMode(), cs.seq, state.P.geo]);
    if (sk !== state.snapKey) {
      syncMasks(img, sp);
      renderWith(snapPipe, img, sp, w, h, 0, { full: cropMode(), sel: -1, scale: s, seed: 0 });
      snapWaits = impulseFailed(img, sp); // not made yet
      state.lutKey = '';
      state.snapKey = sk;
      stage = 0;
    }
  }
  syncMasks(img, state.P);
  const sel = (S.overlay && showOverlayNow()) || S.flash || S.glow || S.touchOv || S.paintOv ? S.sel : -1;
  const sc = S.scrub,
    pa = sc ? Object.assign({}, state.P, { look: sc.a, lookAmt: sc.a === 'none' ? 0 : sc.amt }) : state.P;
  renderWith(mainPipe, img, pa, w, h, stage, { full: cropMode(), sel, scale: s, seed: 0, layerTex: lt(img) });
  if (sc && sc.b !== sc.a)
    renderWith(pipeB, img, Object.assign({}, state.P, { look: sc.b, lookAmt: sc.b === 'none' ? 0 : sc.amt }), w, h, 1, {
      full: cropMode(),
      sel,
      scale: s,
      seed: 0,
      share: mainPipe,
      layerTex: lt(img),
    });
}
export const showOverlayNow = () =>
  S.sel >= 0 && (S.tool === 'brush' || S.tool === 'linear' || S.tool === 'radial' || S.tool === 'pick' || S.maskPanel || maskInHand());
// ---- tweens: sliders that move by themselves (Auto, Claude, paste, looks) ----------------
state.tweens = [];
// Animations that would write or commit on the open photo (dial coasts, springs, the look glide) list a function
// here while they run; a photo switch calls them first, so each lands on the photo it began on.
/** @type {Set<() => void>} */
export const settlers = new Set();
export function settleAnims() {
  cancelTweens(true);
  for (const f of [...settlers]) f();
}
/**
 * @param {number} ms
 * @param {() => void} [done] runs once the tween has landed, synchronously: also when a photo switch finishes it early,
 *   so its commit goes to the photo it began on (a `.then` would run after S.cur changed). Not run when it is cancelled.
 * @returns {Promise<void>}
 */
export function tweenTo(target, ms, done) {
  // target: partial recipe of numeric leaves; resolves when done
  cancelTweens(true);
  if (state.reduceMotion || document.hidden) ms = 0; // a hidden tab gets no frames
  const items = [];
  // the HDR look is a full-size source pass, made once per setting: its keys jump to their value instead of tweening
  const walk = (dst, src, t) => {
    for (const k in t) {
      const v = t[k];
      if (typeof v === 'number') {
        if (typeof src[k] === 'number' && src[k] !== v && !(dst === state.P && HDR_KEYS.includes(k))) items.push({ o: dst, k, a: src[k], b: v });
        else dst[k] = v;
      } else if (v && typeof v === 'object' && !Array.isArray(v) && dst[k]) walk(dst[k], src[k], v);
      else if (Array.isArray(v) && Array.isArray(dst[k]) && dst[k].length === v.length && v.every(x => typeof x === 'number')) {
        v.forEach((x, i) => {
          if (dst[k][i] !== x) items.push({ o: dst[k], k: i, a: dst[k][i], b: x });
        });
      } else dst[k] = JSON.parse(JSON.stringify(v));
    }
  };
  walk(state.P, state.P, target);
  return new Promise(res => {
    if (!items.length || !ms) {
      for (const it of items) it.o[it.k] = it.b;
      syncAll();
      invalidate(0);
      done && done();
      res();
      return;
    }
    state.tweens.push({ items, t0: 0, ms, res, done });
    schedule();
  });
}
export function stepTweens(ts) {
  if (!state.tweens.length) return false;
  for (const tw of state.tweens) {
    if (!tw.t0) tw.t0 = ts;
    const t = clamp((ts - tw.t0) / tw.ms, 0, 1),
      e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    for (const it of tw.items) it.o[it.k] = t >= 1 ? it.b : it.a + (it.b - it.a) * e;
    if (t >= 1) {
      tw.over = true;
      tw.done && tw.done();
      tw.res();
    }
  }
  state.tweens = state.tweens.filter(t => !t.over);
  syncAll();
  state.dirtyStage = 0;
  return state.tweens.length > 0;
}
export function cancelTweens(finish) {
  const all = state.tweens;
  state.tweens = [];
  for (const tw of all) {
    if (finish) {
      for (const it of tw.items) it.o[it.k] = it.b;
      tw.done && tw.done();
    }
    tw.res();
  }
}

// ---- thumbnails (filmstrip and looks) through the same pipeline ---------------------------
state.thumbJobs = [];
export function queueThumb(img) {
  if (!img) return;
  state.thumbJobs = state.thumbJobs.filter(j => !(j.kind === 'strip' && j.img === img));
  state.thumbJobs.push({ kind: 'strip', img });
  schedule();
}
export function queueLooks() {
  state.thumbJobs = state.thumbJobs.filter(j => j.kind !== 'look');
  for (const L of LOOKS) if (!L.legacy) state.thumbJobs.push({ kind: 'look', look: L.id });
  schedule();
}
