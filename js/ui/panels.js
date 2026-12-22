// The panels: Light, Colour, Detail, Effects, the tone curve, the colour mixer, the grading wheels, looks, presets,
// history and snapshots, and the filmstrip (docs/es-modules-migration.md, step 4.7). Moved out of vignette.js without changes.
import { $, el, icon, clamp, sub, ctx2d } from '../core/util.js';
import { insertPoint, movePoint, parseLevel } from '../core/curve-edit.js';
import { APP_NAME, LOOK_AMT0 } from '../core/constants.js';
import { store, S, state, __last, curPhoto } from '../core/state.js';
import {
  DEVELOP_KEYS,
  HSL_BANDS,
  HSL_HUES,
  LOOKS,
  NAMES,
  b62dec,
  b62enc,
  cloneP,
  hueCss,
  isIdentCurve,
  newP,
  outSize,
  paramCurve,
  recipeDiff,
  sanitizeRecipe,
  splineEval,
} from '../core/model.js';
import { exifLine } from '../core/analysis.js';
import { E, GL } from '../app/gl.js';
import { coarse, DPR, syncers, syncAll, invalidate, HDR_KEYS, HDR_ONE_CLICK, tweenTo, cancelTweens, queueThumb } from '../app/render.js';
import { closeImage, selectImage } from '../app/photos.js';
import { commit, setP, goHist, persist } from '../app/history.js';
import { histReady } from '../app/hist-store.js';
import { slider, pslider, seg, ibtn, section, resetKeys, SEC, lumHist } from './components.js';
import { setTool, zoom100 } from './masks.js';
import { LEAK_NAMES } from './simple.js';
import { openVibe, wireVibeDrop } from './vibe.js';
import { moreBtn } from './photo-menu.js';
import { openDialog } from './actions.js';
import { openInfo } from './onboarding.js';
import { libLoad, libUnload, libTrimOpen } from './library.js';
import { toast, busy } from './toast.js';
import { hint } from './intro.js';
import { hooks } from '../core/hooks.js';
import { AI } from '../core/ai.js';
// ---- Light / Colour / Detail / Effects ------------------------------------------------------
export function buildDevelop() {
  let b = section('light', 'Light', {
    home: 'r:develop',
    keys: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'fade'],
    reset: () => resetKeys(SEC.light.keys, 'Light'),
  });
  ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'fade'].forEach(k => b.appendChild(pslider(k)));

  // HDR look: one photo with blown highlights and blocked shadows, tone-mapped with the fast local Laplacian filter
  b = section('hdr', 'HDR look', {
    home: 'r:develop',
    short: 'HDR',
    glOnly: true,
    shut: true,
    keys: HDR_KEYS.slice(),
    reset: () => resetKeys(SEC.hdr.keys, 'HDR look'),
  });
  {
    const r = el('div', 'row');
    r.style.margin = '2px 0 4px';
    const one = el('button', 'chip');
    one.type = 'button';
    one.id = 'b-hdr';
    one.append(icon('sparkle'), el('span', null, 'One-click HDR'));
    one.title = 'Brings detail back into the bright and dark parts of the photo, without halos';
    one.onclick = () => {
      Object.assign(state.P, HDR_ONE_CLICK);
      syncAll();
      invalidate(0);
      commit('HDR look');
    };
    r.appendChild(one);
    b.appendChild(r);
  }
  b.appendChild(pslider('hdr', { label: 'Strength', name: 'HDR strength' }));
  b.appendChild(pslider('hdrDetail', { label: 'Detail' }));
  b.appendChild(sub('S-curves'));
  b.appendChild(pslider('hdrBright', { label: 'Brightness' }));
  b.appendChild(pslider('hdrContrast', { label: 'Contrast' }));
  b.appendChild(pslider('hdrColor', { label: 'Colour' }));
  if (!E || !E.float) b.appendChild(el('p', 'note', 'Needs float rendering, which this browser’s graphics do not offer.'));

  b = section('color', 'Colour', { home: 'r:develop', keys: ['temp', 'tint', 'vibrance', 'saturation'], reset: () => resetKeys(SEC.color.keys, 'Colour') });
  const wbRow = el('div', 'row');
  wbRow.style.margin = '2px 0 4px';
  const wbB = el('button', 'chip');
  wbB.type = 'button';
  wbB.append(icon('drop'), el('span', null, 'Pick a neutral'));
  wbB.onclick = () => setTool(S.tool === 'wb' ? 'view' : 'wb');
  syncers.push(() => wbB.classList.toggle('on', S.tool === 'wb'));
  const wbA = el('button', 'chip', 'As shot');
  wbA.type = 'button';
  wbA.onclick = () => {
    if (state.P.temp || state.P.tint) {
      tweenTo({ temp: 0, tint: 0 }, 250, () => commit('White balance as shot'));
    }
  };
  wbRow.append(wbB, wbA);
  b.appendChild(wbRow);
  b.appendChild(pslider('temp', { grad: 'linear-gradient(90deg,#3c66b0,#8a8a8a 50%,#c79a3a)' }));
  b.appendChild(pslider('tint', { grad: 'linear-gradient(90deg,#3f9a4c,#8a8a8a 50%,#b44aa6)' }));
  b.appendChild(pslider('vibrance'));
  b.appendChild(pslider('saturation'));

  buildCurve();
  buildHSL();
  buildGrade();

  b = section('detail', 'Detail', {
    home: 'r:develop',
    glOnly: true,
    shut: false,
    keys: [
      'texture',
      'clarity',
      'dehaze',
      'sharpen',
      'sharpRadius',
      'sharpDetail',
      'sharpMask',
      'nr',
      'nrColor',
      'deblock',
      'mottle',
      'moire',
      'halo',
      'impulse',
      'impulseWin',
      'stripes',
      'stripeDir',
      'deband',
      'descreen',
    ],
    reset: () => resetKeys(SEC.detail.keys, 'Detail'),
  });
  ['texture', 'clarity', 'dehaze'].forEach(k => b.appendChild(pslider(k)));
  b.appendChild(sub('Sharpening'));
  ['sharpen', 'sharpRadius', 'sharpDetail', 'sharpMask'].forEach(k =>
    b.appendChild(pslider(k, k === 'sharpen' ? { label: 'Amount', name: 'Sharpening' } : { name: 'Sharpening ' + NAMES[k].toLowerCase() })),
  );
  {
    const r = el('div', 'frow sm');
    const t = el('span', 'note', 'Judge sharpening and noise at 100%: at fit size they are scaled to the screen.');
    const z = el('button', 'chip', 'View 100%');
    z.type = 'button';
    z.id = 'b-det100';
    z.onclick = () => zoom100();
    r.append(t, z);
    r.style.alignItems = 'center';
    r.style.gap = '8px';
    b.appendChild(r);
  }
  b.appendChild(sub('Noise reduction'));
  b.appendChild(pslider('nr', { label: 'Luminance', name: 'Noise reduction' }));
  b.appendChild(pslider('nrColor', { label: 'Colour', name: 'Colour noise reduction' }));
  b.appendChild(pslider('mottle', { label: 'Mottling', name: 'Brightness mottling' }));
  b.appendChild(pslider('moire', { label: 'Moiré', name: 'Moiré removal' }));
  b.appendChild(sub('Clean-up'));
  {
    const d = pslider('descreen', { label: 'Descreen', name: 'Descreen' });
    d.title =
      'Scans of printed pictures (magazines, books, newspapers): removes the halftone dot screen and the moiré it makes. Type and photo prints are left as they are';
    b.appendChild(d);
  }
  b.appendChild(pslider('deblock', { label: 'JPEG artefacts', name: 'JPEG clean-up' }));
  b.appendChild(pslider('halo', { label: 'Halos', name: 'Halo reduction' }));
  b.appendChild(pslider('impulse', { label: 'Salt & pepper', name: 'Impulse noise removal' }));
  {
    const r = el('div', 'frow sm');
    r.id = 'impulse-win';
    r.append(
      el('span', null, 'Window'),
      seg(
        [
          [3, '3×3'],
          [5, '5×5'],
        ],
        () => state.P.impulseWin,
        v => {
          if (state.P.impulseWin === v) return;
          state.P.impulseWin = v;
          invalidate(0);
          commit('Impulse window ' + v + '×' + v);
        },
      ),
    );
    r.title = '5×5 removes denser noise, 3×3 keeps finer detail';
    b.appendChild(r);
  }
  b.appendChild(pslider('stripes', { label: 'Stripes', name: 'Stripe and banding removal' }));
  {
    const r = el('div', 'frow sm');
    r.id = 'stripe-dir';
    r.append(
      el('span', null, 'Lines'),
      seg(
        [
          [0, 'Both'],
          [1, 'Rows'],
          [2, 'Columns'],
        ],
        () => state.P.stripeDir,
        v => {
          if (state.P.stripeDir === v) return;
          state.P.stripeDir = v;
          invalidate(0);
          commit('Stripes: ' + ['rows and columns', 'rows', 'columns'][v]);
        },
      ),
    );
    r.title = 'Rows removes horizontal lines, Columns vertical ones';
    b.appendChild(r);
  }
  {
    const d = pslider('deband', { label: 'Gradient banding', name: 'Gradient debanding' });
    d.title = 'Smooths the visible steps (posterisation) in skies, walls and other smooth gradients. Edges, texture and fine detail are left as they are';
    b.appendChild(d);
  }

  b = section('lens', 'Lens corrections', {
    home: 'r:develop',
    short: 'Lens',
    glOnly: true,
    shut: true,
    keys: ['lensDist', 'lensVig', 'defringeP', 'defringeG'],
    reset: () => resetKeys(SEC.lens.keys, 'Lens corrections'),
  });
  b.appendChild(sub('Profile, by hand'));
  b.appendChild(pslider('lensDist', { name: 'Lens distortion' }));
  b.appendChild(pslider('lensVig', { name: 'Lens vignetting' }));
  b.appendChild(sub('Defringe'));
  b.appendChild(pslider('defringeP'));
  b.appendChild(pslider('defringeG'));
  b.appendChild(
    el(
      'p',
      'note',
      'Distortion: positive corrects barrel, negative corrects pincushion. Vignetting brightens the corners before any crop; the Effects vignette is applied after.',
    ),
  );
  b = section('fx', 'Effects', {
    home: 'r:develop',
    short: 'Effects',
    keys: ['vignette', 'vigMid', 'vigRound', 'vigFeather', 'grain', 'grainSize', 'grainRough', 'ca', 'halation', 'bloom'],
    reset: () => resetKeys(SEC.fx.keys, 'Effects'),
  });
  b.appendChild(sub('Lens vignette'));
  ['vignette', 'vigMid', 'vigRound', 'vigFeather'].forEach(k =>
    b.appendChild(pslider(k, k === 'vignette' ? { label: 'Amount' } : { name: 'Vignette ' + NAMES[k].toLowerCase() })),
  );
  b.appendChild(sub('Grain'));
  ['grain', 'grainSize', 'grainRough'].forEach(k =>
    b.appendChild(pslider(k, k === 'grain' ? { label: 'Amount', name: 'Grain' } : { name: 'Grain ' + NAMES[k].toLowerCase() })),
  );
  const g = el('div');
  g.dataset.gl = '1';
  g.appendChild(sub('Optics'));
  ['ca', 'halation', 'bloom', 'diffuse', 'glow'].forEach(k => g.appendChild(pslider(k)));
  b.appendChild(g);
  const fx = el('div');
  fx.dataset.gl = '1';
  fx.appendChild(sub('Film damage'));
  ['dust', 'scratches'].forEach(k => fx.appendChild(pslider(k)));
  fx.appendChild(sub('Light leak'));
  fx.appendChild(pslider('leak', { label: 'Amount', name: 'Light leak' }));
  const lr = el('div', 'frow sm');
  lr.append(
    el('span', null, 'Shape'),
    seg(
      LEAK_NAMES.map((n, i) => [i, n.split(' ')[0]]),
      () => state.P.leakType,
      v => {
        state.P.leakType = v;
        if (!state.P.leak) state.P.leak = 60;
        invalidate(2);
        syncAll();
        commit('Leak: ' + LEAK_NAMES[v]);
      },
    ),
  );
  fx.appendChild(lr);
  fx.appendChild(pslider('leakRot', { name: 'Leak angle' }));
  const lm = el('div', 'frow sm');
  lm.append(
    el('span', null, 'Blend'),
    seg(
      [
        [0, 'Screen'],
        [1, 'Add'],
        [2, 'Soft light'],
      ],
      () => state.P.leakMode,
      v => {
        state.P.leakMode = v;
        invalidate(2);
        commit('Leak blend');
      },
    ),
  );
  fx.appendChild(lm);
  fx.appendChild(sub('Blur'));
  ['tilt', 'tiltPos', 'tiltWidth', 'tiltAngle', 'motion', 'motionAngle'].forEach(k => fx.appendChild(pslider(k)));
  const vr = el('div', 'frow sm');
  const vb = el('button', 'chip');
  vb.type = 'button';
  vb.append(icon('dice'), el('span', null, 'Vary the dust, leaks and grain'));
  vb.onclick = () => {
    state.P.fxSeed = 1 + Math.floor(Math.random() * 997);
    invalidate(2);
    commit('Vary effects');
  };
  vr.append(el('span'), vb);
  fx.appendChild(vr);
  b.appendChild(fx);
  SEC.fx.keys.push(
    'ca',
    'halation',
    'bloom',
    'diffuse',
    'glow',
    'dust',
    'scratches',
    'leak',
    'leakType',
    'leakRot',
    'leakMode',
    'tilt',
    'tiltPos',
    'tiltWidth',
    'tiltAngle',
    'motion',
    'motionAngle',
  );
}

// ---- tone curve ------------------------------------------------------------------------------
let curveCv,
  curveX,
  curveSel = -1;
function buildCurve() {
  const b = section('curve', 'Tone curve', {
    home: 'r:develop',
    short: 'Curve',
    keys: ['curve', 'pcHi', 'pcLi', 'pcDa', 'pcSh', 'pcS1', 'pcS2', 'pcS3'],
    reset: () => resetKeys(SEC.curve.keys, 'Tone curve'),
  });
  const row = el('div', 'row');
  row.style.margin = '2px 0 8px';
  const sg = seg(
    [
      ['rgb', 'RGB'],
      ['r', 'Red'],
      ['g', 'Green'],
      ['b', 'Blue'],
    ],
    () => S.curveCh,
    v => {
      S.curveCh = v;
      curveSel = -1;
      drawCurve();
    },
  );
  sg.style.flex = '1';
  row.appendChild(sg);
  b.appendChild(row);
  curveCv = el('canvas');
  curveCv.id = 'curve';
  b.appendChild(curveCv);
  curveX = ctx2d(curveCv);
  const note = el(
    'p',
    'note',
    coarse ? 'Tap to add a point, drag to shape. Double-tap a point to remove it.' : 'Click to add a point, drag to shape. Double-click a point to remove it.',
  );
  b.appendChild(note);
  // the selected point, by number
  const cpt = el('div', 'cpt');
  const inI = el('input'),
    inO = el('input');
  for (const n of [inI, inO]) {
    n.type = 'number';
    n.min = 0;
    n.max = 255;
    n.step = 1;
    n.inputMode = 'numeric';
  }
  inI.id = 'curve-in';
  inO.id = 'curve-out';
  inI.setAttribute('aria-label', 'Input');
  inO.setAttribute('aria-label', 'Output');
  const tg = el('button', 'chip');
  tg.type = 'button';
  tg.id = 'curve-target';
  tg.append(icon('target'), el('span', null, 'Drag on photo'));
  tg.title = 'Drag up or down on the photo: the region of the curve under your finger moves';
  tg.onclick = () => {
    if (S.tool === 'target' && S.targetMode === 'curve') setTool('view');
    else {
      S.targetMode = 'curve';
      setTool('target');
      hint('Drag up or down on a tone in the photo to move that part of the curve', 3600);
    }
  };
  cpt.append(el('span', null, 'In'), inI, el('span', null, 'Out'), inO, el('span', 'sp'), tg);
  b.appendChild(cpt);
  const setPt = () => {
    const p = state.P.curve[S.curveCh],
      i = curveSel;
    if (i < 0 || !p[i]) return;
    const [ox, oy] = p[i];
    // an emptied or invalid box keeps the point's value; nothing commits when the value did not change
    // and a box still showing its rounded value keeps the exact one, so typing in Out does not nudge In
    const keep = (/** @type {number|null} */ v, /** @type {number} */ o) => (v === null || Math.round(v * 255) === Math.round(o * 255) ? o : v);
    const [x, y] = movePoint(p, i, keep(parseLevel(inI.value), ox), keep(parseLevel(inO.value), oy));
    inI.value = Math.round(x * 255);
    inO.value = Math.round(y * 255);
    if (x === ox && y === oy) return;
    invalidate(1);
    drawCurve();
    commit('Curve point ' + Math.round(x * 255) + ' / ' + Math.round(y * 255));
  };
  for (const n of [inI, inO]) {
    n.addEventListener('change', setPt);
    n.addEventListener('keydown', e => e.stopPropagation());
  }
  syncers.push(() => {
    const p = state.P.curve[S.curveCh] || [],
      q = p[curveSel];
    inI.disabled = inO.disabled = !q;
    if (document.activeElement !== inI) inI.value = q ? Math.round(q[0] * 255) : '';
    if (document.activeElement !== inO) inO.value = q ? Math.round(q[1] * 255) : '';
    tg.classList.toggle('on', S.tool === 'target' && S.targetMode === 'curve');
  });
  curveCv.addEventListener('pointerup', () => syncAll());
  // the parametric curve: four regions, three movable splits
  b.appendChild(sub('Parametric'));
  [
    ['pcHi', 'Highlights'],
    ['pcLi', 'Lights'],
    ['pcDa', 'Darks'],
    ['pcSh', 'Shadows'],
  ].forEach(([k, n]) =>
    b.appendChild(
      pslider(k, {
        label: n,
        name: 'Curve ' + n.toLowerCase(),
        set: v => {
          state.P[k] = v;
          invalidate(1);
          drawCurve();
        },
      }),
    ),
  );
  [
    ['pcS1', 'Split 1'],
    ['pcS2', 'Split 2'],
    ['pcS3', 'Split 3'],
  ].forEach(([k, n]) =>
    b.appendChild(
      pslider(k, {
        label: n,
        name: 'Curve ' + n.toLowerCase(),
        set: v => {
          state.P[k] = v;
          invalidate(1);
          drawCurve();
        },
      }),
    ),
  );
  const pts = () => state.P.curve[S.curveCh];
  const pos = e => {
    const r = curveCv.getBoundingClientRect(),
      pad = 8;
    return [clamp((e.clientX - r.left - pad) / (r.width - pad * 2), 0, 1), clamp(1 - (e.clientY - r.top - pad) / (r.height - pad * 2), 0, 1), r];
  };
  const near = (x, y, r) => {
    let bi = -1,
      bd = 1e9;
    pts().forEach((p, i) => {
      const d = Math.hypot((p[0] - x) * r.width, (p[1] - y) * r.height);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    });
    return bd < (coarse ? 26 : 13) ? bi : -1;
  };
  /** @type {{ moved: boolean } | null} */
  let drag = null,
    lastTap = 0;
  curveCv.addEventListener('pointerdown', e => {
    if (e.button) return;
    e.preventDefault();
    curveCv.setPointerCapture(e.pointerId);
    const [x, y, r] = pos(e);
    let i = near(x, y, r);
    const now = performance.now();
    if (i >= 0 && now - lastTap < 350 && i === curveSel) {
      if (i > 0 && i < pts().length - 1) {
        pts().splice(i, 1);
        curveSel = -1;
        invalidate(1);
        drawCurve();
        commit('Curve point removed');
      }
      lastTap = 0;
      return;
    }
    lastTap = now;
    if (i < 0) {
      const k = insertPoint(pts(), x, y);
      if (k < 0) return;
      i = k;
      invalidate(1);
      drag = { moved: true };
    } else drag = { moved: false };
    curveSel = i;
    drawCurve();
  });
  curveCv.addEventListener('pointermove', e => {
    if (!drag || curveSel < 0) return;
    const [x, y] = pos(e),
      p = pts(),
      i = curveSel;
    movePoint(p, i, x, y);
    drag.moved = true;
    invalidate(1);
    drawCurve();
  });
  const up = () => {
    if (drag && drag.moved) commit('Tone curve ' + { rgb: 'RGB', r: 'red', g: 'green', b: 'blue' }[S.curveCh]);
    drag = null;
  };
  curveCv.addEventListener('pointerup', up);
  curveCv.addEventListener('pointercancel', up);
  syncers.push(drawCurve);
  // a canvas in a collapsed section has no size and is not drawn; nothing else redraws it when the section opens
  if (window.ResizeObserver) new ResizeObserver(drawCurve).observe(curveCv);
}
export function drawCurve() {
  if (!curveCv || !curveCv.offsetParent) return;
  const r = curveCv.getBoundingClientRect(),
    d = DPR(),
    W = Math.round(r.width * d),
    H = Math.round(r.height * d);
  if (!W || !H) return;
  if (curveCv.width !== W || curveCv.height !== H) {
    curveCv.width = W;
    curveCv.height = H;
  }
  const x = curveX,
    pad = 8 * d,
    w = W - pad * 2,
    h = H - pad * 2;
  x.clearRect(0, 0, W, H);
  x.lineWidth = 1;
  // luminance histogram behind
  let mx = 1;
  for (let i = 2; i < 254; i++) mx = Math.max(mx, lumHist[i]);
  x.fillStyle = '#1b1b1b';
  x.beginPath();
  x.moveTo(pad, pad + h);
  for (let i = 0; i < 256; i++) x.lineTo(pad + (i / 255) * w, pad + h - Math.min(1, Math.sqrt(lumHist[i] / mx)) * h * 0.9);
  x.lineTo(pad + w, pad + h);
  x.fill();
  x.strokeStyle = '#262626';
  x.beginPath();
  for (let i = 0; i <= 4; i++) {
    const p = Math.round(pad + (w * i) / 4) + 0.5,
      q = Math.round(pad + (h * i) / 4) + 0.5;
    x.moveTo(p, pad);
    x.lineTo(p, pad + h);
    x.moveTo(pad, q);
    x.lineTo(pad + w, q);
  }
  x.stroke();
  x.strokeStyle = '#333';
  x.beginPath();
  x.moveTo(pad, pad + h);
  x.lineTo(pad + w, pad);
  x.stroke();
  const cols = { rgb: '#f0f0f0', r: '#e2564a', g: '#58b368', b: '#5a8fe0' };
  const pc = paramCurve(state.P);
  const plot = (ch, a, lw) => {
    const f0 = splineEval(state.P.curve[ch]),
      f = ch === 'rgb' ? t => f0(pc(t)) : f0;
    x.strokeStyle = cols[ch];
    x.globalAlpha = a;
    x.lineWidth = lw * d;
    x.beginPath();
    for (let i = 0; i <= 128; i++) {
      const t = i / 128,
        y = clamp(f(t), 0, 1);
      i ? x.lineTo(pad + t * w, pad + h - y * h) : x.moveTo(pad, pad + h - y * h);
    }
    x.stroke();
    x.globalAlpha = 1;
  };
  for (const ch of ['r', 'g', 'b', 'rgb']) if (ch !== S.curveCh && !isIdentCurve(state.P.curve[ch])) plot(ch, 0.38, 1);
  plot(S.curveCh, 1, 1.5);
  state.P.curve[S.curveCh].forEach((p, i) => {
    const px = pad + p[0] * w,
      py = pad + h - p[1] * h,
      s = (i === curveSel ? 4.5 : 3.5) * d;
    x.fillStyle = i === curveSel ? '#fff' : '#0a0a0a';
    x.strokeStyle = cols[S.curveCh];
    x.lineWidth = 1.5 * d;
    x.beginPath();
    x.rect(px - s, py - s, s * 2, s * 2);
    x.fill();
    x.stroke();
  });
}

// ---- colour mixer (HSL per band) --------------------------------------------------------------------
function buildHSL() {
  const b = section('hsl', 'Colour mixer', {
    home: 'r:develop',
    short: 'Mixer',
    glOnly: true,
    shut: true,
    keys: ['hsl'],
    reset: () => resetKeys(['hsl'], 'Colour mixer'),
  });
  const row = el('div', 'row');
  row.style.margin = '2px 0 6px';
  const sg = seg(
    [
      [0, 'Hue'],
      [1, 'Saturation'],
      [2, 'Luminance'],
    ],
    () => S.hsl,
    v => {
      S.hsl = v;
      rebuild();
    },
  );
  sg.style.flex = '1';
  row.appendChild(sg);
  const tg = el('button', 'ib');
  tg.type = 'button';
  tg.id = 'hsl-target';
  tg.appendChild(icon('target'));
  tg.dataset.tip = 'Drag on a colour in the photo';
  tg.setAttribute('aria-label', 'Targeted adjustment: drag on a colour in the photo');
  tg.onclick = () => {
    if (S.tool === 'target' && S.targetMode === 'color') setTool('view');
    else {
      S.targetMode = 'color';
      S.colorTouch = S.hsl === 2 ? 'l' : 'hs';
      setTool('target');
      hint(S.hsl === 2 ? 'Drag up or down on a colour to change its luminance' : 'Drag on a colour: sideways for hue, up and down for saturation', 3600);
    }
  };
  syncers.push(() => tg.classList.toggle('on', S.tool === 'target' && S.targetMode === 'color'));
  row.appendChild(tg);
  b.appendChild(row);
  const list = el('div');
  b.appendChild(list);
  const sls = [];
  function rebuild() {
    for (const s of sls) {
      const i = syncers.indexOf(s.sync);
      if (i >= 0) syncers.splice(i, 1);
    }
    sls.length = 0;
    list.textContent = '';
    HSL_BANDS.forEach((name, i) => {
      const h = HSL_HUES[i];
      const grad =
        S.hsl === 0
          ? `linear-gradient(90deg,${hueCss(h - 36)},${hueCss(h)},${hueCss(h + 36)})`
          : S.hsl === 1
            ? `linear-gradient(90deg,#777,${hueCss(h, 0.7, 0.19)})`
            : `linear-gradient(90deg,${hueCss(h, 0.3, 0.1)},${hueCss(h, 0.9, 0.1)})`;
      const m = S.hsl;
      const s = slider({
        id: 'hsl-' + m + '-' + i,
        label: name,
        name: name + ' ' + ['hue', 'saturation', 'luminance'][m],
        min: -100,
        max: 100,
        grad,
        get: () => state.P.hsl[i][m],
        set: v => {
          state.P.hsl[i][m] = v;
          invalidate(1);
        },
      });
      sls.push(s);
      list.appendChild(s);
      s.sync();
    });
  }
  rebuild();
}

// ---- colour grading wheels -----------------------------------------------------------------------------
export const wheelDraws = [];
function buildGrade() {
  const b = section('grade', 'Colour grading', {
    home: 'r:develop',
    short: 'Grading',
    glOnly: true,
    shut: true,
    keys: ['grade'],
    reset: () => resetKeys(['grade'], 'Colour grading'),
  });
  const ws = el('div', 'wheels');
  b.appendChild(ws);
  [
    ['sh', 'Shadows'],
    ['mid', 'Midtones'],
    ['hi', 'Highlights'],
  ].forEach(([z, name]) => {
    const wr = el('div', 'wheel'),
      cv = el('canvas'),
      x = ctx2d(cv);
    wr.append(cv, el('div', 'lb', name));
    wr.appendChild(
      slider({
        id: 'grade-' + z,
        label: name + ' luminance',
        min: -100,
        max: 100,
        get: () => state.P.grade[z][2],
        set: v => {
          state.P.grade[z][2] = v;
          invalidate(1);
        },
      }),
    );
    ws.appendChild(wr);
    const draw = () => {
      const r = cv.getBoundingClientRect(),
        d = DPR(),
        W = Math.round(r.width * d);
      if (!W) return;
      if (cv.width !== W) {
        cv.width = W;
        cv.height = W;
      }
      const c = W / 2,
        R = c - 2 * d;
      x.clearRect(0, 0, W, W);
      for (let a = 0; a < 360; a += 3) {
        x.strokeStyle = hueCss(a, 0.68, 0.14);
        x.lineWidth = 3.2 * d;
        x.beginPath();
        x.arc(c, c, R - 1.6 * d, (-(a + 1.8) * Math.PI) / 180, (-(a - 1.8) * Math.PI) / 180);
        x.stroke();
      }
      x.fillStyle = '#111';
      x.beginPath();
      x.arc(c, c, R - 4.5 * d, 0, 7);
      x.fill();
      x.strokeStyle = '#272727';
      x.lineWidth = 1;
      x.beginPath();
      x.moveTo(c - R + 6 * d, c);
      x.lineTo(c + R - 6 * d, c);
      x.moveTo(c, c - R + 6 * d);
      x.lineTo(c, c + R - 6 * d);
      x.stroke();
      x.beginPath();
      x.arc(c, c, (R - 6 * d) / 2, 0, 7);
      x.stroke();
      const [h, s] = state.P.grade[z];
      cv.setAttribute('aria-valuenow', String(h));
      cv.setAttribute('aria-valuetext', 'Hue ' + h + '°, saturation ' + s + '%');
      const rr = (s / 100) * (R - 9 * d),
        px = c + Math.cos((h * Math.PI) / 180) * rr,
        py = c - Math.sin((h * Math.PI) / 180) * rr;
      if (s > 0) {
        x.strokeStyle = hueCss(h, 0.7, 0.16);
        x.lineWidth = 1.5 * d;
        x.beginPath();
        x.moveTo(c, c);
        x.lineTo(px, py);
        x.stroke();
      }
      x.fillStyle = s > 0 ? hueCss(h, 0.72, 0.05 + (s / 100) * 0.14) : '#888';
      x.strokeStyle = '#fff';
      x.lineWidth = 1.5 * d;
      x.beginPath();
      x.arc(px, py, 4.5 * d, 0, 7);
      x.fill();
      x.stroke();
    };
    wheelDraws.push(draw);
    syncers.push(draw);
    // a wheel in a collapsed section has no size and is not drawn; nothing else redraws it when the section opens
    if (window.ResizeObserver) new ResizeObserver(draw).observe(cv);
    let drag = false,
      moved = false,
      last = 0;
    const set = e => {
      const r = cv.getBoundingClientRect(),
        c = r.width / 2,
        dx = e.clientX - r.left - c,
        dy = -(e.clientY - r.top - c),
        R = c - 11;
      let h = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (h < 0) h += 360;
      state.P.grade[z][0] = Math.round(h);
      state.P.grade[z][1] = Math.round(clamp(Math.hypot(dx, dy) / R, 0, 1) * 100);
      moved = true;
      invalidate(1);
      draw();
    };
    cv.addEventListener('pointerdown', e => {
      if (e.button) return;
      e.preventDefault();
      const now = performance.now();
      if (now - last < 320) {
        state.P.grade[z][0] = 0;
        state.P.grade[z][1] = 0;
        invalidate(1);
        draw();
        commit(name + ' tint reset');
        last = 0;
        return;
      }
      last = now;
      cv.setPointerCapture(e.pointerId);
      drag = true;
      moved = false;
      set(e);
    });
    cv.addEventListener('pointermove', e => {
      if (drag) set(e);
    });
    const up = () => {
      if (drag && moved) commit(name + ' tint');
      drag = false;
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    // the keyboard: Left and Right turn the hue, Up and Down change the saturation (Shift: bigger steps), Home or Delete reset
    cv.tabIndex = 0;
    cv.setAttribute('role', 'slider');
    cv.setAttribute('aria-roledescription', 'colour wheel');
    cv.setAttribute('aria-label', name + ' tint');
    cv.setAttribute('aria-valuemin', '0');
    cv.setAttribute('aria-valuemax', '360');
    cv.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const g = state.P.grade[z],
        dh = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0,
        ds = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0,
        rs = e.key === 'Home' || e.key === 'Delete';
      if (!dh && !ds && !rs) return;
      e.preventDefault();
      e.stopPropagation();
      const h = rs ? 0 : (((g[0] + dh * (e.shiftKey ? 15 : 1)) % 360) + 360) % 360,
        sa = rs ? 0 : clamp(g[1] + ds * (e.shiftKey ? 10 : 1), 0, 100);
      if (h === g[0] && sa === g[1]) return;
      g[0] = h;
      g[1] = sa;
      invalidate(1);
      draw();
      commit(name + (rs ? ' tint reset' : ' tint'), 'k:grade-' + z);
    });
  });
  const g2 = el('div');
  g2.style.marginTop = '8px';
  g2.appendChild(
    slider({
      id: 'grade-blend',
      label: 'Blending',
      min: 0,
      max: 100,
      def: 50,
      get: () => state.P.grade.blend,
      set: v => {
        state.P.grade.blend = v;
        invalidate(1);
      },
    }),
  );
  g2.appendChild(
    slider({
      id: 'grade-balance',
      label: 'Balance',
      min: -100,
      max: 100,
      get: () => state.P.grade.balance,
      set: v => {
        state.P.grade.balance = v;
        invalidate(1);
      },
    }),
  );
  b.appendChild(g2);
}

// ---- looks, presets, history, snapshots -----------------------------------------------------------------------
export const lookCanvas = {};
export function buildLeft() {
  let b = section('looks', 'Looks', { home: 'l:looks', plain: true });
  b.appendChild(pslider('lookAmt'));
  b.appendChild(pslider('lookMood'));
  const grid = el('div', 'looks');
  grid.id = 'look-grid';
  grid.style.marginTop = '8px';
  b.appendChild(grid);
  {
    const vb = el('button', 'btn ln', 'Match a vibe…');
    vb.type = 'button';
    vb.id = 'pro-vibe';
    vb.title = 'Make a look from any picture: a film still, a screenshot';
    vb.onclick = () => openVibe();
    vb.style.marginTop = '8px';
    b.insertBefore(vb, grid);
    wireVibeDrop(grid);
  }
  for (const L of LOOKS) {
    if (L.legacy) continue;
    const t = el('button', 'look');
    t.type = 'button';
    t.dataset.look = L.id;
    const cv = el('canvas');
    cv.width = 168;
    cv.height = 112;
    lookCanvas[L.id] = cv;
    const sp = el('span', null, L.name);
    sp.appendChild(el('em', null, L.tag));
    t.append(cv, sp);
    t.onclick = () => {
      if (state.P.look === L.id) return;
      state.P.look = L.id;
      if (L.id !== 'none') state.P.lookAmt = L.mine ? 100 : LOOK_AMT0;
      syncAll();
      invalidate(1);
      commit('Look: ' + L.name);
    };
    grid.appendChild(t);
  }
  syncers.push(() => grid.querySelectorAll('.look').forEach(t => t.classList.toggle('on', t.dataset.look === state.P.look)));
  b.appendChild(
    el('p', 'note', 'Each look is a recipe of adjustments plus a colour response: dye crosstalk, per-channel curves and a split tone. Names are invented.'),
  );

  b = section('presets', 'Presets', { home: 'l:presets', plain: true });
  const pl = el('div', 'list');
  pl.id = 'preset-list';
  b.appendChild(pl);
  const f = el('div', 'field'),
    pin = el('input');
  pin.type = 'text';
  pin.id = 'preset-name';
  pin.placeholder = 'Name this preset';
  pin.maxLength = 40;
  const pb = el('button', 'btn ln', 'Save');
  pb.type = 'button';
  const save = () => {
    const name = pin.value.trim() || 'Preset ' + (S.presets.length + 1);
    const d = recipeDiff(state.P);
    delete d.geo;
    delete d.masks;
    delete d.spots;
    delete d.frame;
    delete d.text;
    delete d.layers;
    S.presets.push({ name, P: d, group: (pgrp.value || '').trim().slice(0, 24) });
    store.set('presets', S.presets);
    pin.value = '';
    renderPresets();
    toast('Preset saved');
  };
  pb.onclick = save;
  pin.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') save();
  });
  const nmB = ibtn('sparkle', 'Let ' + AI() + ' name it', () => hooks.suggestPresetName(pin));
  nmB.dataset.claude = '1';
  nmB.hidden = !S.sample;
  nmB.id = 'preset-ai';
  f.append(pin, nmB, pb);
  b.appendChild(f);
  const fg2 = el('div', 'field'),
    pgrp = el('input');
  pgrp.type = 'text';
  pgrp.id = 'preset-group';
  pgrp.placeholder = 'Group (optional)';
  pgrp.maxLength = 24;
  pgrp.addEventListener('keydown', e => e.stopPropagation());
  fg2.appendChild(pgrp);
  b.appendChild(fg2);
  const fg3 = el('div', 'field'),
    pimp = el('input');
  pimp.type = 'text';
  pimp.id = 'preset-import';
  pimp.placeholder = 'Paste a preset link to import it';
  pimp.maxLength = 4000;
  const ib = el('button', 'btn ln', 'Import');
  ib.type = 'button';
  ib.id = 'preset-import-go';
  const imp = () => {
    if (importPresetCode(pimp.value)) pimp.value = '';
    else toast('That is not a ' + APP_NAME + ' preset link');
  };
  ib.onclick = imp;
  pimp.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') imp();
  });
  fg3.append(pimp, ib);
  b.appendChild(fg3);
  const refB = el('button', 'btn ln');
  refB.type = 'button';
  refB.id = 'b-reference';
  refB.append(icon('sparkle'), el('span', null, 'Look from a reference photo'));
  refB.title = 'Pick a photo whose look you love: its grade is measured and copied onto this one';
  refB.onclick = () => hooks.openReference();
  refB.style.marginTop = '4px';
  b.appendChild(refB);
  b.appendChild(
    el(
      'p',
      'note',
      'A preset stores the develop settings (not crop, masks or frames). Saved in this browser; the link button copies one as a link anyone can import.',
    ),
  );

  b = section('history', 'History', { home: 'l:history', plain: true });
  const hl = el('div', 'list');
  hl.id = 'hist-list';
  b.appendChild(hl);
  const rr = el('div', 'field');
  const rb = el('button', 'btn ln', 'Reset all adjustments');
  rb.type = 'button';
  rb.onclick = () => {
    setP(newP());
    commit('Reset all');
  };
  rr.appendChild(rb);
  b.appendChild(rr);

  b = section('snaps', 'Snapshots', { home: 'l:snaps', plain: true });
  const sl = el('div', 'list');
  sl.id = 'snap-list';
  b.appendChild(sl);
  const f2 = el('div', 'field'),
    sin = el('input');
  sin.type = 'text';
  sin.id = 'snap-name';
  sin.placeholder = 'Name this state';
  sin.maxLength = 40;
  const sb = el('button', 'btn ln', 'Take');
  sb.type = 'button';
  const take = () => {
    const I = curPhoto();
    I.snaps.push({ name: sin.value.trim() || 'Snapshot ' + (I.snaps.length + 1), P: cloneP(state.P) });
    sin.value = '';
    renderSnaps();
    persist();
    toast('Snapshot taken');
  };
  sb.onclick = take;
  sin.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') take();
  });
  f2.append(sin, sb);
  b.appendChild(f2);
  b.appendChild(
    el(
      'p',
      'note',
      'A snapshot keeps the whole edit, masks included. The split button on a snapshot shows it beside the current edit; drag the line to compare.',
    ),
  );
}
const BUILTIN_PRESETS = [
  { name: 'Clear day', P: { contrast: 16, highlights: -30, shadows: 22, whites: 10, blacks: -12, dehaze: 22, vibrance: 26, clarity: 12 } },
  {
    name: 'Soft window light',
    P: {
      exposure: 0.2,
      contrast: -10,
      highlights: -26,
      shadows: 24,
      clarity: -14,
      vibrance: 8,
      grade: { sh: [250, 10, 0], mid: [0, 0, 0], hi: [70, 12, 0], blend: 60, balance: 0 },
    },
  },
  { name: 'Night clean-up', P: { shadows: 30, highlights: -40, nr: 45, nrColor: 60, clarity: 8, sharpen: 30, sharpMask: 45, halation: 24 } },
  {
    name: 'Matte fade',
    P: {
      contrast: -8,
      saturation: -14,
      curve: {
        rgb: [
          [0, 0.08],
          [0.28, 0.27],
          [0.75, 0.78],
          [1, 0.95],
        ],
        r: [
          [0, 0],
          [1, 1],
        ],
        g: [
          [0, 0],
          [1, 1],
        ],
        b: [
          [0, 0.03],
          [1, 0.96],
        ],
      },
      grain: 22,
      vignette: -12,
    },
  },
  {
    name: 'Teal and amber',
    P: {
      contrast: 12,
      vibrance: 14,
      hsl: [
        [0, 0, 0],
        [-6, 12, 0],
        [-14, -10, 0],
        [30, -30, -8],
        [8, 10, -6],
        [-12, 6, -8],
        [0, -30, 0],
        [0, -20, 0],
      ],
      grade: { sh: [215, 22, 0], mid: [0, 0, 0], hi: [72, 18, 0], blend: 55, balance: 6 },
    },
  },
];
export function applyDevelop(d, label) {
  // replace the develop settings, keep framing and masks, as one undoable step
  cancelTweens();
  const base = newP();
  base.geo = JSON.parse(JSON.stringify(state.P.geo));
  base.masks = cloneP(state.P).masks;
  base.spots = cloneP(state.P).spots;
  const t = sanitizeRecipe(Object.assign({}, d, { geo: undefined, masks: undefined }), base);
  t.geo = base.geo;
  t.masks = base.masks;
  const tgt = {};
  for (const k of DEVELOP_KEYS) tgt[k] = t[k];
  return tweenTo(tgt, 420, () => {
    syncAll();
    commit(label);
  });
}
export function presetCode(p) {
  return 'p-' + b62enc(new TextEncoder().encode(JSON.stringify({ n: p.name, g: p.group || '', P: p.P })));
}
export function importPresetCode(code) {
  const m = /#?p-([0-9A-Za-z]+)/.exec(String(code || '').trim());
  if (!m) return false;
  let d;
  try {
    d = JSON.parse(new TextDecoder().decode(b62dec(m[1])));
  } catch (e) {
    return false;
  }
  if (!d || typeof d !== 'object' || typeof d.n !== 'string') return false;
  const clean = recipeDiff(sanitizeRecipe(d.P));
  delete clean.geo;
  delete clean.masks;
  delete clean.spots;
  delete clean.frame;
  delete clean.text;
  delete clean.layers;
  const name = d.n.replace(/[<>]/g, '').trim().slice(0, 40) || 'Imported preset';
  S.presets.push({ name, P: clean, group: typeof d.g === 'string' ? d.g.slice(0, 24) : 'Imported' });
  store.set('presets', S.presets);
  renderPresets();
  toast('Preset imported: ' + name);
  return true;
}
function sharePreset(p) {
  const code = presetCode(p),
    url = location.href.split('#')[0] + '#' + code;
  const b = el('div'),
    inp = el('input', 'tin');
  inp.value = url;
  inp.readOnly = true;
  inp.id = 'preset-link';
  inp.style.width = '100%';
  inp.onfocus = () => inp.select();
  b.append(el('p', 'note', 'Anyone who opens this link, or pastes it into Presets, gets "' + p.name + '". It carries settings only, no photo.'), inp);
  const ft = el('div', 'ft'),
    cp = el('button', 'btn pri', 'Copy link');
  cp.type = 'button';
  cp.onclick = async () => {
    try {
      await navigator.clipboard.writeText(url);
      cp.textContent = 'Copied';
    } catch (e) {
      inp.focus();
      inp.select();
      cp.textContent = 'Select and copy';
    }
  };
  ft.appendChild(cp);
  openDialog('Share preset', b, ft);
  __last.presetLink = url;
}
/** The row's label as a real button, so Tab reaches the row and Enter or Space does what a click on the row does (the click bubbles to the row). */
function nmBtn(text) {
  const b = el('button', 'nm', text);
  b.type = 'button';
  return b;
}
export function renderPresets() {
  const pl = $('#preset-list');
  if (!pl) return;
  pl.textContent = '';
  const row = (p, user, i) => {
    const li = el('div', 'li');
    li.append(nmBtn(p.name));
    if (user) {
      li.appendChild(ibtn('link', 'Share as a link', () => sharePreset(p)));
      li.appendChild(
        ibtn('trash', 'Delete preset', () => {
          S.presets.splice(i, 1);
          store.set('presets', S.presets);
          renderPresets();
        }),
      );
    } else li.appendChild(el('span', 'tm', 'built in'));
    if (p.note) li.title = p.note;
    li.onclick = () => applyDevelop(p.P, 'Preset: ' + p.name);
    pl.appendChild(li);
  };
  const groups = new Map();
  S.presets.forEach((p, i) => {
    const g = p.group || 'Yours';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push([p, i]);
  });
  for (const [g, items] of groups) {
    pl.appendChild(el('div', 'pgh', g));
    items.forEach(([p, i]) => row(p, true, i));
  }
  pl.appendChild(el('div', 'pgh', 'Built in'));
  BUILTIN_PRESETS.forEach(p => row(p, false));
}
export function renderHistory() {
  const hl = $('#hist-list');
  if (!hl || !S.cur) return;
  hl.textContent = '';
  const I = S.cur;
  for (let i = I.hist.length - 1; i >= 0; i--) {
    const h = I.hist[i],
      li = el('div', 'li' + (i === I.hi ? ' on' : i > I.hi ? ' fut' : ''));
    li.append(nmBtn(h.label), el('span', 'tm num', String(i)));
    li.onclick = () => goHist(i);
    hl.appendChild(li);
  }
  $('#b-undo').disabled = I.hi <= 0;
  $('#b-redo').disabled = I.hi >= I.hist.length - 1;
}
export function renderSnaps() {
  const sl = $('#snap-list');
  if (!sl || !S.cur) return;
  sl.textContent = '';
  const I = S.cur;
  const bs = GL && I.lib && I.lib.base;
  if (bs) {
    const on = !!(S.cmpSnap && S.cmpSnap.base && S.splitOn),
      li = el('div', 'li snap-base' + (on ? ' cmp' : ''));
    li.append(nmBtn('Base photo, bicubic ' + bs.scale + '×'));
    const cb = ibtn('split', on ? 'Stop comparing' : 'Compare with the base photo, enlarged by bicubic, in a split view', () => hooks.compareBase());
    cb.classList.add('snap-cmp');
    cb.classList.toggle('on', on);
    cb.setAttribute('aria-pressed', on ? 'true' : 'false');
    li.appendChild(cb);
    li.onclick = e => {
      if (e.target === li || e.target.classList.contains('nm')) hooks.compareBase();
    };
    sl.appendChild(li);
  }
  if (!I.snaps.length && !bs) sl.appendChild(el('p', 'note', 'No snapshots of this photo yet.'));
  I.snaps.forEach((s, i) => {
    const on = !!(S.cmpSnap && S.cmpSnap.snap === s && S.splitOn),
      li = el('div', 'li' + (on ? ' cmp' : ''));
    li.append(nmBtn(s.name));
    if (GL) {
      const cb = ibtn('split', on ? 'Stop comparing' : 'Compare with the current edit in a split view', () => hooks.compareSnap(s));
      cb.classList.add('snap-cmp');
      cb.classList.toggle('on', on);
      cb.setAttribute('aria-pressed', on ? 'true' : 'false');
      li.appendChild(cb);
    }
    li.appendChild(
      ibtn('trash', 'Delete snapshot', () => {
        I.snaps.splice(i, 1);
        if (S.cmpSnap && S.cmpSnap.snap === s) hooks.compareSnap(null);
        renderSnaps();
        persist();
      }),
    );
    li.onclick = () => {
      cancelTweens();
      setP(cloneP(s.P));
      commit('Snapshot: ' + s.name);
    };
    sl.appendChild(li);
  });
}

// ---- filmstrip ------------------------------------------------------------------------------------------
// the filmstrip: the photos that are open, then the rest of your library (newest first), opened on demand
export function stripList() {
  const out = S.imgs.filter(i => i === S.cur || !S.closed.has(i));
  const rest = S.lib
    .filter(i => S.imgs.indexOf(i) < 0 && !S.closed.has(i))
    .sort((a, b) => (b.lib.added || 0) - (a.lib.added || 0))
    .slice(0, 40);
  return out.concat(rest);
}
function stripLibThumb(img) {
  const b = img.lib && (img.lib.thumb || img.lib.thumb0);
  if (!b) return;
  createImageBitmap(b).then(
    bm => {
      const c = img.thumb;
      if (!c) return;
      c.width = Math.round((60 * bm.width) / bm.height);
      ctx2d(c).drawImage(bm, 0, 0, c.width, 60);
      bm.close && bm.close();
    },
    () => {},
  );
}
/** @type {Map<any, Promise<boolean>>} photos being decoded from the library right now: a second open waits for the first */
const opening = new Map();
let openSeq = 0; // the latest open request: an earlier one that finishes later loads its photo but leaves the view alone
export async function openImg(img) {
  if (!img || (img.lib && img.lib.gone)) return;
  const mine = ++openSeq;
  if (S.cur === img) return;
  if (img.dbid && (GL ? !img.src : !img.bitmap)) {
    let p = opening.get(img);
    if (!p) {
      busy(true, 'Opening ' + img.name, 0.4);
      p = libLoad(img).finally(() => {
        opening.delete(img);
        if (!opening.size) busy(false);
      });
      opening.set(img, p);
    }
    if (!(await p)) return;
    img.thumb = null;
  }
  await histReady(img); // the steps from earlier visits, as libOpen does
  if (img.dbid) while (!img.src && !img.bitmap) if (!(await libLoad(img))) return; // an export that had it loaded has just let go of it
  if (img.lib && img.lib.gone) {
    libUnload(img); // deleted while it was loading
    return;
  }
  if (S.imgs.indexOf(img) < 0) S.imgs.push(img);
  if (img.dbid) libTrimOpen(img);
  if (mine === openSeq) selectImage(img);
  renderStrip();
}
export function renderStrip() {
  const st = $('#strip');
  st.textContent = '';
  for (const img of stripList()) {
    const t = el('div', 'th-i' + (img === S.cur ? ' on' : ''));
    // a group, not a button: the open control is the inner button, so the ⋯ and × buttons are not nested in another control
    t.setAttribute('role', 'group');
    t.setAttribute('aria-label', img.name);
    const open = el('button', 'th-open');
    open.type = 'button';
    open.setAttribute('aria-label', 'Open ' + img.name); // the name too: lists of buttons and voice control see only the button
    if (img === S.cur) open.setAttribute('aria-current', 'true');
    open.onclick = () => {
      if (S.cur !== img) openImg(img);
    };
    if (!img.thumb) {
      img.thumb = el('canvas');
      img.thumb.width = Math.round((60 * img.w) / img.h);
      img.thumb.height = 60;
      if (S.imgs.indexOf(img) >= 0) queueThumb(img);
      else stripLibThumb(img);
    }
    t.append(img.thumb, el('span', 'nm', img.name), open);
    t.appendChild(moreBtn(img, 'more'));
    if (img.kind === 'user') {
      const x = el('button', 'x');
      x.type = 'button';
      x.appendChild(icon('x'));
      x.setAttribute('aria-label', 'Close ' + img.name);
      x.onclick = e => {
        e.stopPropagation();
        closeImage(img);
      };
      t.appendChild(x);
    }
    st.appendChild(t);
  }
  const add = el('button', 'th-add');
  add.type = 'button';
  add.append(icon('plus'), el('span', null, 'Open'));
  add.onclick = () => $('#file').click();
  st.appendChild(add);
  const info = el('div', 'info');
  const I = S.cur;
  if (I) {
    const [ow, oh] = outSize(I, state.P.geo);
    info.append(
      el('b', null, I.name),
      el(
        'span',
        'num',
        (I.origW && I.origW > I.w ? Math.round((ow * I.origW) / I.w) + ' × ' + Math.round((oh * I.origW) / I.w) : ow + ' × ' + oh) +
          ' px  ·  ' +
          (I.kind === 'demo'
            ? 'rendered scene'
            : I.exif && I.exif.raw
              ? I.exif.raw + ' RAW, ' + (I.src && I.src.hdr ? 'developed in float' : 'developed to 8-bit')
              : I.src && I.src.hdr
                ? '16-bit source'
                : '8-bit source') +
          ', ' +
          (E.mode === 'gl16' ? 'float pipeline' : E.mode === 'gl8' ? '8-bit pipeline' : 'canvas mode'),
      ),
    );
  }
  if (I) {
    const xl = exifLine(I.exif);
    if (xl) info.appendChild(el('span', 'num', xl));
    info.onclick = openInfo;
    info.style.cursor = 'pointer';
    info.title = 'Photo info';
  }
  st.appendChild(info);
}
