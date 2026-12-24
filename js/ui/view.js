// The view loop (frame, drawView, thumbnails), the scopes and the before/after comparisons (moved out of js/vignette.js, step 4.11).
import { LOOK_AMT0 } from '../core/constants.js';
import { clamp, $, el, ctx2d } from '../core/util.js';
import { S, state } from '../core/state.js';
import { cloneP, cutsOut, newP, outSize } from '../core/model.js';
import { glc, E, GL } from '../app/gl.js';
import {
  ovc,
  appEl,
  coarse,
  DPR,
  PROXY_MAX,
  mainPipe,
  thumbPipe,
  pipeB,
  snapPipe,
  invalidate,
  schedule,
  viewSize,
  fullOut,
  curZoom,
  viewRect,
  previewSize,
  syncMasks,
  renderWith,
  cmpSnapP,
  renderMain,
  showOverlayNow,
  stepTweens,
} from '../app/render.js';
import { applyCov } from '../app/formats.js';
import { demoPlaceholder } from '../app/photos.js';
import { cpuRender, view2D, small2D } from '../app/fallback2d.js';
import { lumHist } from './components.js';
import { refreshTemplateTiles } from './frames.js';
import { drawOverlay, stepWipe, wipeUniform, stepFx, stepInertia, drawDirect } from './interactions.js';
import { lookThumbDone, inviteThumbs } from './simple.js';
import { readoutExtra } from './onboarding.js';
import { setSplit } from './keyboard.js';
import { drawCurve, lookCanvas, renderSnaps } from './panels.js';
import { stepIntro } from './intro.js';
import { drawExtra } from './heal.js';
import { drawSelection } from './selection.js';
import { syncLayerList } from './layer-list.js';
import { runLayerThumb } from '../app/layer-thumbs.js';

export const REDUCE_MOTION0 = matchMedia('(prefers-reduced-motion:reduce)').matches;
// instant mode: no animations and no pauses at the pace of an eye, for agents (often in a headless browser). On with
// ?instant=1 in the address, the set_instant agent tool or the OS's reduced-motion setting; a hidden tab is instant while an agent works
state.instantMode = REDUCE_MOTION0 || /^(1|true|on|yes)?$/i.test(new URLSearchParams(location.search).get('instant') ?? 'no');
state.reduceMotion = state.instantMode;

state.P = newP();
state.uploaded = []; // raster refs currently in each GPU mask layer
let slowN = 0,
  lastFrameTs = 0;
state.dirtyStage = 3;
state.raf = 0;
let scopeDirty = false,
  lastScope = 0;

state.lastPipeKey = '';
state.snapKey = '';
let snapSeq = 0;
export function compareSnap(snap) {
  if (!snap || (S.cmpSnap && S.cmpSnap.snap === snap && S.splitOn)) {
    S.cmpSnap = null;
    state.snapKey = '';
    if (S.splitOn) setSplit(false);
  } else {
    S.cmpSnap = { snap, seq: ++snapSeq };
    state.snapKey = '';
    if (!S.splitOn) setSplit(true);
  }
  renderSnaps();
  invalidate(0);
}
let viewGen = 0;
// renders what invalidate() marked
function renderDirty() {
  if (GL) {
    const [w, h] = previewSize();
    if (w !== mainPipe.w || h !== mainPipe.h) state.dirtyStage = 0;
  }
  S.fstat = { stage: state.dirtyStage };
  renderMain(state.dirtyStage);
  viewGen++;
  state.dirtyStage = 3;
  scopeDirty = true;
}
export function frame(ts) {
  state.raf = 0;
  if (document.hidden || !S.cur) return;
  const [vw, vh] = viewSize(),
    dpr = DPR();
  const cw = Math.max(2, Math.round(vw * dpr)),
    ch = Math.max(2, Math.round(vh * dpr));
  if (glc.width !== cw || glc.height !== ch) {
    glc.width = cw;
    glc.height = ch;
    ovc.width = cw;
    ovc.height = ch;
    state.dirtyStage = Math.min(state.dirtyStage, 2);
    if (GL && mainPipe.w) {
      const [w, h] = previewSize();
      if (w !== mainPipe.w || h !== mainPipe.h) state.dirtyStage = 0;
    }
  }
  let again = stepTweens(ts);
  const dt = clamp((ts - (frame.lt || ts)) / 1000, 0, 0.05);
  if (frame.lt && ts - frame.lt < 1500) S.frameMs = (S.frameMs || 16) * 0.7 + (ts - frame.lt) * 0.3;
  frame.lt = ts; // how long frames really take here
  if (S.intro) again = stepIntro(ts) || again;
  if (stepWipe(dt)) again = true;
  if (stepInertia(dt)) again = true;
  const fx = stepFx(ts);
  if (fx.again) again = true;
  S.fxu = fx;
  if (state.dirtyStage < 3) {
    const tr = performance.now();
    renderDirty();
    S.fstat.render = Math.round(performance.now() - tr);
    // a slider drag that cannot keep up at full resolution drops to the proxy until release
    if (S.dragging && GL && Math.max(mainPipe.w, mainPipe.h) > PROXY_MAX) {
      slowN = ts - lastFrameTs > 85 ? slowN + 1 : 0;
      if (slowN >= 3) {
        S.draft = true;
        slowN = 0;
      }
    }
    lastFrameTs = ts;
  } else if (state.thumbJobs.length) {
    const tt = performance.now();
    runThumbJob();
    again = true;
    S.fstat = { thumb: Math.round(performance.now() - tt) };
  }
  const tv = performance.now();
  drawView();
  drawOver();
  S.fview = Math.round(performance.now() - tv);
  if (S.wipe || S.touch || S.loupe || S.trail) again = true;
  // the scope readback stalls the GPU pipeline, so it runs only while something on screen shows it (histogram, curve,
  // a slider's drag histogram, a picker readout), and less often during a drag on a phone; anything else asks scopeFresh()
  if (scopeDirty && scopeLive()) {
    const busy = S.dragging || state.tweens.length || S.scrub || S.wipe;
    if (ts - lastScope > (busy && coarse ? 200 : 110)) {
      updateScope();
      lastScope = ts;
      scopeDirty = false;
    } else again = true;
  }
  if (again || state.thumbJobs.length) schedule();
}
// what is drawn over the photo, on its own canvas
export function drawOver() {
  if (!S.cur) return;
  drawOverlay();
  drawSelection();
  drawDirect();
  drawExtra();
}
/** @type {number | undefined} the last frame's time */
frame.lt = undefined;
export function drawView() {
  const r = viewRect(),
    [vw, vh] = viewSize();
  const split = S.before && !S.wipe && (state.reduceMotion || !S.cur) ? 2 : S.splitOn && !S.before ? S.split : -1;
  $('#lab-b').hidden = !(S.splitOn || S.before);
  $('#lab-a').hidden = !S.splitOn || S.before;
  const cs = S.splitOn && !S.before && GL && cmpSnapP() ? S.cmpSnap : null,
    bs = cs && cs.base && S.cur && S.cur.lib.base;
  const lb = bs ? 'Base photo, bicubic ' + bs.scale + '×' : cs ? cs.snap.name : 'Before',
    la = bs ? 'Super-resolution' : cs ? 'Current' : 'After';
  if ($('#lab-b').textContent !== lb) $('#lab-b').textContent = lb;
  if ($('#lab-a').textContent !== la) $('#lab-a').textContent = la;
  $('#lab-b').style.top = $('#lab-a').style.top = Math.max(12, r[1] + 10) + 'px';
  if (S.splitOn && !S.before) {
    const sx = r[0] + r[2] * S.split;
    $('#lab-b').style.left = Math.max(12, r[0] + 10) + 'px';
    $('#lab-a').style.right = Math.max(12, vw - r[0] - r[2] + 10) + 'px';
    $('#lab-a').style.left = 'auto';
    $('#lab-a').style.transform = 'none';
    $('#lab-b').style.opacity = sx - r[0] < 70 ? 0 : 1;
    $('#lab-a').style.opacity = r[0] + r[2] - sx < 60 ? 0 : 1;
  } else {
    $('#lab-b').style.left = Math.max(12, r[0] + 10) + 'px';
    $('#lab-b').style.opacity = 1;
  }
  if (!GL) {
    view2D(r, split, wipeUniform());
    return;
  }
  const z = curZoom() * DPR(),
    pz = mainPipe.w / fullOut()[0];
  const pulse = 0.55 + 0.25 * Math.sin(performance.now() / 170),
    fxu = S.fxu || {};
  const ov = fxu.glow ? -fxu.glow : S.touchOv ? pulse : S.paintOv ? 0.45 : (S.overlay && showOverlayNow()) || S.flash ? 1 : 0,
    ovCol = S.touchOv ? [1, 0.97, 0.9] : S.paintOv ? (S.paint.mode === 'light' ? [1, 0.82, 0.5] : [0.4, 0.55, 1]) : null;
  const bk = fxu.breath || 1,
    rb = bk === 1 ? r : [r[0] - (r[2] * (bk - 1)) / 2, r[1] - (r[3] * (bk - 1)) / 2, r[2] * bk, r[3] * bk];
  const ovMode = !ovCol && ov > 0 && S.overlay ? { bw: 1, edge: 2 }[S.ovMode] || 0 : 0;
  const vo = {
    split,
    clip: S.clip || 0,
    overlay: ov,
    ovCol,
    ovMode,
    ovT: ovMode === 2 ? (Math.round(performance.now() / 50) % 1000) / 20 : 0,
    proof: S.proof,
    nearest: z / pz > 2.5,
    minify: z / pz < 0.6,
    bg: appEl.dataset.theme === 'light' ? 0.42 : 0.062,
    mixB: S.scrub && S.scrub.b !== S.scrub.a ? S.scrub.t : 0,
    pipeB,
    left: cs ? snapPipe : null,
    wipe: wipeUniform(),
    devIn: fxu.devIn,
    shim: fxu.shim,
  };
  // the GPU view pass is skipped when nothing it draws has changed (a tool switch or a panel change does not need it)
  const vr4 = [rb[0] / vw, rb[1] / vh, rb[2] / vw, rb[3] / vh],
    vkey = JSON.stringify([vr4, glc.width, glc.height, viewGen, Object.assign({}, vo, { pipeB: 0, left: cs ? state.snapKey : 0 })]);
  if (vkey !== drawView.key) {
    drawView.key = vkey;
    E.view(mainPipe, vr4, vo);
  }
  if (vo.ovMode === 2 && !state.reduceMotion) {
    clearTimeout(drawView.ant);
    drawView.ant = setTimeout(schedule, 60);
  } // the marching edge marches
  const zt = S.zoom == null ? 'Fit' : Math.round(curZoom() * DPR() * 100) + '%';
  const zv = $('#zoomv');
  if (zv.textContent !== zt) zv.textContent = zt;
}
/** @type {string | undefined} the last view drawn, to skip a redraw */
drawView.key = undefined;
/** @type {number | undefined} the marching ants' timer */
drawView.ant = undefined;

export function runThumbJob() {
  const j = state.thumbJobs.shift();
  if (!j) return;
  const img = j.kind === 'strip' ? j.img : S.cur;
  if (!img || S.imgs.indexOf(img) < 0) return;
  if (GL && img.kind === 'demo') demoPlaceholder(img);
  if (GL ? !img.src : !img.bitmap) return;
  if (j.kind === 'layers') return runLayerThumb();
  let p = img.P,
    cv;
  if (j.kind === 'look') {
    p = cloneP(state.P);
    p.look = j.look;
    p.lookAmt = LOOK_AMT0;
    cv = lookCanvas[j.look] || (lookCanvas[j.look] = el('canvas'));
  } else cv = img.thumb;
  if (!cv) return;
  const [ow, oh] = outSize(img, p.geo),
    long = j.kind === 'look' ? 168 : 180,
    s = long / Math.max(ow, oh),
    w = Math.max(8, Math.round(ow * s)),
    h = Math.max(8, Math.round(oh * s));
  if (!GL) {
    const r = cpuRender(img, p, w, h, false);
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }
    ctx2d(cv).drawImage(r.after, 0, 0);
    return;
  }
  // another photo's painted, sky and subject masks are sent only when one makes it transparent: that must show
  const ras = img === S.cur || cutsOut(p);
  if (ras) syncMasks(img, p);
  renderWith(thumbPipe, img, p, w, h, 0, { scale: s, noRaster: !ras, sel: -1 });
  if (E.lost) return; // nothing was drawn: the thumbnail stays as it was
  const px = applyCov(E.readFinal(thumbPipe), thumbPipe, 'checks');
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  const id = new ImageData(new Uint8ClampedArray(px.buffer), w, h);
  ctx2d(cv).putImageData(id, 0, 0);
  state.lutKey = '';
  if (j.kind === 'look') lookThumbDone(j.look);
  else {
    inviteThumbs();
    if (img === S.cur) {
      refreshTemplateTiles();
      syncLayerList(); // a brush stroke or a crop changes its thumbnails
    }
  }
}

// ---- scopes -------------------------------------------------------------------------------
const scopeC = $('#scope-c'),
  scopeX = ctx2d(scopeC);
/** @type {{ px: any, w: number, h: number } | null} the last small read of the render, for the scopes and readouts */
let scopeData = null;
// does anything visible need the scope live right now: the histogram, a slider's drag histogram, a picker readout
const shown = e => !!(e && e.offsetWidth && e.offsetHeight && !e.closest('[hidden]'));
const scopeLive = () => {
  const inv = $('#invite');
  if (inv && !inv.hidden) return false;
  return shown($('#scope')) || shown($('#curve')) || !!document.querySelector('.sl.drag .shist') || !!S.touch || S.tool === 'pick' || S.tool === 'wb';
};
export function scopeFresh() {
  if (document.hidden && S.cur && state.dirtyStage < 3) renderDirty(); // frame() draws nothing in a hidden tab
  if (scopeDirty && S.cur && (!GL || mainPipe.fin)) {
    updateScope();
    scopeDirty = false;
  }
  return scopeData;
}
// when the histogram or the curve comes into view, bring it up to date
if (window.IntersectionObserver) {
  const io = new IntersectionObserver(es => {
    if (es.some(e => e.isIntersecting)) schedule();
  });
  requestAnimationFrame(() =>
    ['#scope', '#curve'].forEach(q => {
      const e = $(q);
      if (e) io.observe(e);
    }),
  );
}
export function updateScope() {
  let d;
  if (GL) {
    if (!mainPipe.fin) return;
    d = E.readSmall(mainPipe);
  } else d = small2D();
  if (!d) return;
  scopeData = d;
  const { px, w, h } = d,
    W = scopeC.width,
    H = scopeC.height;
  scopeX.globalCompositeOperation = 'source-over';
  scopeX.fillStyle = '#0a0a0a';
  scopeX.fillRect(0, 0, W, H);
  scopeX.strokeStyle = '#1e1e1e';
  scopeX.lineWidth = 1;
  scopeX.beginPath();
  for (let i = 1; i < 4; i++) {
    scopeX.moveTo(Math.round((W * i) / 4) + 0.5, 0);
    scopeX.lineTo(Math.round((W * i) / 4) + 0.5, H);
  }
  scopeX.stroke();
  const hr = new Uint32Array(256),
    hg = new Uint32Array(256),
    hb = new Uint32Array(256),
    hl = new Uint32Array(256);
  let cl = 0,
    chh = 0,
    n = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue; // transparent: not a tone of the picture
    const r = px[i],
      g = px[i + 1],
      b = px[i + 2];
    hr[r]++;
    hg[g]++;
    hb[b]++;
    hl[(r * 54 + g * 183 + b * 19) >> 8]++;
    n++;
    if (r >= 254 || g >= 254 || b >= 254) chh++;
    if (r <= 1 && g <= 1 && b <= 1) cl++;
  }
  for (let i = 0; i < 256; i++) lumHist[i] = hl[i];
  $('#clip-l').classList.toggle('hot', cl / n > 0.002);
  $('#clip-h').classList.toggle('hot', chh / n > 0.002);
  {
    const c = S.clip || 0;
    $('#clip-l').classList.toggle('on', !!(c & 2));
    $('#clip-h').classList.toggle('on', !!(c & 1));
  }
  if (S.scope === 'hist') {
    let mx = 1;
    for (let i = 2; i < 254; i++) mx = Math.max(mx, hr[i], hg[i], hb[i]);
    mx *= 1.08;
    scopeX.globalCompositeOperation = 'lighter';
    const drawH = (hh, col) => {
      scopeX.fillStyle = col;
      scopeX.beginPath();
      scopeX.moveTo(0, H);
      for (let i = 0; i < 256; i++) scopeX.lineTo((i / 255) * W, H - Math.min(1, Math.sqrt(hh[i] / mx)) * (H - 6));
      scopeX.lineTo(W, H);
      scopeX.fill();
    };
    drawH(hr, 'rgb(128,52,48)');
    drawH(hg, 'rgb(46,110,58)');
    drawH(hb, 'rgb(50,70,138)');
    scopeX.globalCompositeOperation = 'source-over';
    scopeX.strokeStyle = 'rgba(255,255,255,.55)';
    scopeX.lineWidth = 1.5;
    scopeX.beginPath();
    for (let i = 0; i < 256; i++) {
      const y = H - Math.min(1, Math.sqrt(hl[i] / mx)) * (H - 6);
      i ? scopeX.lineTo((i / 255) * W, y) : scopeX.moveTo(0, y);
    }
    scopeX.stroke();
  } else {
    const WW = 300,
      HH = 112;
    if (!updateScope.id || !updateScope.acc || !updateScope.cv) {
      // (made together, on first use)
      updateScope.id = new ImageData(WW, HH);
      updateScope.acc = new Uint16Array(WW * HH * 3);
      updateScope.cv = document.createElement('canvas');
      updateScope.cv.width = WW;
      updateScope.cv.height = HH;
    }
    const acc = updateScope.acc,
      id = updateScope.id;
    acc.fill(0);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4,
          cx = ((x * WW) / w) | 0;
        if (px[i + 3] < 128) continue; // transparent, as above
        for (let c = 0; c < 3; c++) {
          const yy = HH - 1 - (((px[i + c] * (HH - 1)) / 255) | 0);
          acc[(yy * WW + cx) * 3 + c]++;
        }
      }
    const k = 255 / Math.max(6, h * 0.11);
    for (let i = 0; i < WW * HH; i++) {
      id.data[i * 4] = Math.min(255, 12 + acc[i * 3] * k);
      id.data[i * 4 + 1] = Math.min(255, 12 + acc[i * 3 + 1] * k);
      id.data[i * 4 + 2] = Math.min(255, 12 + acc[i * 3 + 2] * k);
      id.data[i * 4 + 3] = 255;
    }
    ctx2d(updateScope.cv).putImageData(id, 0, 0);
    scopeX.imageSmoothingEnabled = true;
    scopeX.drawImage(updateScope.cv, 0, 0, W, H);
    scopeX.strokeStyle = 'rgba(255,255,255,.12)';
    scopeX.beginPath();
    for (const v of [0.25, 0.5, 0.75]) {
      scopeX.moveTo(0, Math.round(H * v) + 0.5);
      scopeX.lineTo(W, Math.round(H * v) + 0.5);
    }
    scopeX.stroke();
  }
  if (typeof drawCurve === 'function') drawCurve();
}
/** @type {Uint16Array | undefined} */
updateScope.acc = undefined;
/** @type {HTMLCanvasElement | undefined} */
updateScope.cv = undefined;
/** @type {ImageData | undefined} the scope's buffers, made on first use */
updateScope.id = undefined;
// RGB under the pointer, from the scope's downsampled frame
export function readoutAt(u, v) {
  const sp = $('#scope-rd').querySelectorAll('b');
  if (u != null) scopeFresh();
  if (!scopeData || u == null || u < 0 || u > 1 || v < 0 || v > 1) {
    sp.forEach(b => (b.textContent = '--'));
    readoutExtra(null);
    return null;
  }
  const { px, w, h } = scopeData,
    i = (clamp(Math.floor(v * h), 0, h - 1) * w + clamp(Math.floor(u * w), 0, w - 1)) * 4;
  sp[0].textContent = (px[i] / 2.55).toFixed(0);
  sp[1].textContent = (px[i + 1] / 2.55).toFixed(0);
  sp[2].textContent = (px[i + 2] / 2.55).toFixed(0);
  readoutExtra(px[i], px[i + 1], px[i + 2]);
  return [px[i], px[i + 1], px[i + 2]];
}

// compare a super-resolution with its base shot (enlarged by bicubic) in the split view, the current edit on both
export function compareBase(on) {
  const now = !!(S.cmpSnap && S.cmpSnap.base && S.splitOn);
  if (on == null) on = !now;
  if (!on) {
    if (S.cmpSnap && S.cmpSnap.base) {
      S.cmpSnap = null;
      state.snapKey = '';
      if (S.splitOn) setSplit(false);
    }
  } else if (S.cur && S.cur.lib && S.cur.lib.base && GL) {
    S.cmpSnap = { base: true, seq: ++snapSeq };
    state.snapKey = '';
    if (!S.splitOn) setSplit(true);
  }
  renderSnaps();
  invalidate(0);
}

export function setScope(m) {
  S.scope = m;
  $('#scope-mode')
    .querySelectorAll('button')
    .forEach(b => b.classList.toggle('on', b.dataset.m === m));
  scopeDirty = true;
  schedule();
}
