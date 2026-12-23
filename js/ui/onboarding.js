// The first thirty seconds, and the parts people share: captions on the photo, "Develop it for me", three versions,
// the edit replay, auto level, the heal tool's brush size and bar, soft proof, and photo info.
// Moved out of vignette.js without changes. The heal tool's pointer handling and the Q and P keys stay in vignette.js
// (their listener order matters).
import { clamp, lerp, $, el, ctx2d } from '../core/util.js';
import { S, state, __last, curPhoto } from '../core/state.js';
import { MAXM, APP_NAME } from '../core/constants.js';
import {
  DEF,
  DEVELOP_KEYS,
  LOOKS,
  autoParams,
  cloneP,
  fitCrop,
  lookById,
  newMask,
  newP,
  outSize,
  printRange,
  printTone,
  sanitizeRecipe,
  subjectMask,
  toLin,
} from '../core/model.js';
import { exifNum, findHorizon, skyMask } from '../core/analysis.js';
import { E, GL } from '../app/gl.js';
import { appEl, cancelTweens, invalidate, isPhone, renderWith, schedule, syncAll, syncMasks, syncers, thumbPipe } from '../app/render.js';
import { commit, setP } from '../app/history.js';
import { dbGet } from '../app/library.js';
import { RAW_RX, headBytes } from '../app/raw.js';
import { capHonoured, cornerMark, exportOutDims, fileBase, fullOutSize, rawOf } from '../app/export.js';
import { sampleCredit, sampleURL } from '../app/photos.js';
import { ibtn, seg, slider } from './components.js';
import { manualCrop, maxCrop, refitCrop, setTool } from './masks.js';
import { bez, edgeGlow, shimmer } from './interactions.js';
import { ADJ_DOC, askClaude, renditionBlob, showAsk } from './claude.js';
import { EXP, autoTilt, closeDialog, fmtBytes, openDialog, renderCanvas } from './actions.js';
import { folderFile } from '../app/folders.js';
import { toast } from './toast.js';
import { hooks } from '../core/hooks.js';
import { AI } from '../core/ai.js';

// ============================================================================
// The first thirty seconds, and the parts people share: captions on the photo, "Develop it for me",
// three versions, the edit replay, heal spots, auto level, soft proof, photo info.
// ============================================================================
const wait = ms => new Promise(r => setTimeout(r, state.reduceMotion ? Math.min(ms, 60) : ms));
export function cap(text, why, done) {
  // a quiet line on the photo saying what is happening
  const c = $('#cap');
  clearTimeout(cap.t);
  if (!text) {
    c.hidden = true;
    return;
  }
  c.textContent = String(text).slice(0, 90);
  if (why) {
    const s = document.createElement('small');
    s.textContent = String(why).slice(0, 160);
    c.appendChild(s);
  }
  c.classList.toggle('done', !!done);
  c.hidden = false;
  if (done)
    cap.t = setTimeout(() => {
      c.hidden = true;
    }, 3200);
}
/** @type {number | undefined} its timer */
cap.t = undefined;
state.showBusy = false;
let showStop = false;
export function ctaChips(host) {
  // the two performing buttons, as chips in the ask bar
  const mk = (label, fn, id) => {
    const c = el('button', 'chip on', label);
    c.type = 'button';
    c.id = id;
    c.onpointerdown = e => e.preventDefault();
    c.onclick = fn;
    host.appendChild(c);
  };
  mk('Fix it', developShow, 'chip-develop');
  mk('Three versions', threeVersions, 'chip-three');
  mk('Ideas', ideas, 'chip-ideas');
}
function ideas() {
  if (appEl.dataset.mode === 'simple') {
    hooks.claudeLooks();
    return;
  }
  const c = $('#crit');
  if (!c.hidden && !hooks.CL.busy) {
    c.hidden = true;
    return;
  }
  hooks.critique(c);
}
/* eslint-disable no-unreachable -- syncCta returns early since round 5; the code after the return is kept */
export function syncCta() {
  const c = $('#cta');
  if (!c) return;
  c.hidden = true;
  c.textContent = '';
  return; // retired in round 5: everything Claude offers is behind the one Claude button
  const askOn = !$('#ask').hidden,
    show =
      !askOn &&
      !S.intro &&
      !state.showBusy &&
      S.tool === 'view' &&
      !S.ctaOff &&
      !!S.cur &&
      appEl.dataset.mode !== 'simple' &&
      $('#invite').hidden &&
      // @ts-ignore -- unreachable (see the eslint comment above), so TypeScript does not narrow S.cur here
      !(S.cur.kind === 'user' && S.cur.hi > 0) &&
      !S.cull &&
      !$('#reward'); // once your own photo has an edit, the prompts get out of the way
  if (show && !c.firstChild) {
    const b = (cls, label, fn, id) => {
      const x = el('button', 'btn ' + cls, label);
      x.type = 'button';
      x.id = id;
      x.onclick = fn;
      c.appendChild(x);
      return x;
    };
    if (!isPhone()) b('pri', 'Open your photo', () => $('#file').click(), 'cta-open');
    b(isPhone() ? 'pri' : 'ln', 'Develop it for me', developShow, 'cta-develop');
    b('ln', isPhone() ? '3 versions' : 'Three versions', threeVersions, 'cta-three');
    const x = ibtn('x', 'Hide', () => {
      S.ctaOff = true;
      syncCta();
    });
    c.appendChild(x);
  }
  c.hidden = !show;
}
/* eslint-enable no-unreachable */
syncers.push(syncCta);
['#cta', '#cap'].forEach(q => $(q).addEventListener('pointerdown', e => e.stopPropagation()));
const pick = (o, keys) => {
  const r = {};
  for (const k of keys) if (k in o && typeof o[k] === 'number') r[k] = o[k];
  return r;
};
// what the rule-based engine thinks this picture is, from its statistics
export function sceneGuess(st) {
  const backlit = (st.p99 > 0.85 && st.p50 < 0.3 && st.p10 < 0.1) || ((st.fracClip || 0) > 0.06 && st.p50 < 0.45 && st.p10 < 0.3),
    night = st.p50 < 0.13 && st.p90 < 0.5,
    hazy = st.p99 - st.p01 < 0.6;
  return { backlit, night, hazy };
}
// "Fix it" / "Develop it for me": the whole edit worked out at once, revealed by one before/after sweep,
// any mask shown by a brief edge glow, one caption saying what changed. Under two seconds.
export async function developShow() {
  if (!S.cur) return;
  if (state.showBusy) {
    showStop = true;
    if (!S.sample) return;
    await /** @type {Promise<void>} */ (
      new Promise(r => {
        const t = () => (state.showBusy ? setTimeout(t, 30) : r());
        t();
      })
    );
  }
  try {
    await developShow2();
  } catch (e) {
    console.error('develop', (e && e.stack) || e);
    state.showBusy = false;
    S.show = false;
  }
}
/** @returns {Promise<void>} */
function sweepSplit(ms) {
  // after wipes in over before, right to left
  return new Promise(res => {
    const t0 = performance.now();
    S.splitOn = true;
    S.split = 1;
    schedule();
    const step = ts => {
      const t = clamp((ts - t0) / ms, 0, 1);
      S.split = 1 - bez(0.65, 0, 0.35, 1, t);
      schedule();
      if (t < 1 && !showStop) requestAnimationFrame(step);
      else {
        S.splitOn = false;
        S.split = 0.5;
        schedule();
        res();
      }
    };
    requestAnimationFrame(step);
  });
}
// the subject is lifted toward a mid-tone (about 0.45 display luminance on a backlit face), never by less than a visible amount
export function subjectLift(r, sc) {
  const ym = clamp(r.ym || 0.4, 0.02, 0.95),
    tgt = sc.backlit ? 0.52 : 0.5;
  const ev = clamp(Math.log2(toLin(tgt) / toLin(ym)), sc.backlit ? 0.6 : 0.15, sc.backlit ? 1.5 : 0.6);
  return sc.backlit ? { exposure: Math.round(ev * 20) / 20, shadows: 22, contrast: 8 } : { exposure: Math.round(ev * 20) / 20, contrast: 6, clarity: 6 };
}
// mean absolute luminance difference (0-255) between two small renders
function smallLumaP(I, p) {
  // the same measure from a 128 px render of a recipe on the thumbnail pipe: no full-size render needed
  const [ow, oh] = outSize(I, p.geo),
    s = 128 / Math.max(ow, oh),
    w = Math.max(8, Math.round(ow * s)),
    h = Math.max(8, Math.round(oh * s));
  syncMasks(I, p);
  renderWith(thumbPipe, I, p, w, h, 0, { scale: s, sel: -1 });
  const px = E.readFinal(thumbPipe);
  state.lutKey = '';
  const n = w * h,
    y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = 0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2];
  return y;
}
function meanDiff(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / a.length;
}
export function fixRecipe(I) {
  // the rule engine's finished edit for this photo
  const st = I.stats,
    sc = sceneGuess(st),
    t = autoParams(st),
    p = rawOf(state.P);
  Object.assign(p, pick(t, ['exposure', 'whites', 'blacks', 'contrast', 'vibrance', 'clarity', 'texture', 'dehaze']));
  p.temp = clamp(t.temp || 0, -30, 30);
  p.tint = clamp(t.tint || 0, -12, 12);
  p.highlights = Math.min(t.highlights || 0, st.p99 > 0.92 ? -45 : -15);
  p.shadows = Math.max(t.shadows || 0, sc.backlit ? 45 : st.p10 < 0.08 ? 25 : 10);
  p.vignette = -10;
  p.masks = [];
  // a print gets Auto's full range and its clean-up as they are: no highlight or shadow recovery, vignette, masks or
  // look, which would grey the paper, lift the ink or tint the page
  const prt = printRange(st);
  if (prt) {
    Object.assign(
      p,
      { highlights: 0, shadows: 0, vignette: 0, look: 'none', temp: t.temp || 0, tint: t.tint || 0 },
      pick(t, ['nr', 'nrColor', 'deblock', 'impulse', 'impulseWin', 'stripes', 'stripeDir', 'descreen', 'sharpen', 'sharpMask']),
    );
    const lev = autoTilt(I, p.geo);
    if (lev != null) {
      p.geo.angle = lev;
      p.geo.crop = fitCrop(I, p.geo, maxCrop(I, p.geo));
    }
    return {
      p,
      print: true,
      caption:
        'A print: paper set to white, ink ' +
        (printTone(prt).black ? 'to black' : 'as dark as Blacks goes') +
        (p.descreen > 0 ? ', halftone screen removed' : '') +
        (lev != null ? ', levelled' : '') +
        '.',
      maskIx: -1,
    };
  }
  /** @type {ReturnType<typeof newMask> | null} */
  let sky = null,
    /** @type {ReturnType<typeof newMask> | null} */
    subj = null;
  // what the masks would hold: a sky has to look like sky (not warmer than it is blue: a cream wall is not a sky)
  const meanIn = ras => {
    const pr = I.proxy;
    if (!pr || !ras) return null;
    let r = 0,
      g = 0,
      b = 0,
      n = 0;
    const R = Math.sqrt(ras.length) | 0;
    for (let y = 0; y < R; y += 2)
      for (let x = 0; x < R; x += 2) {
        const w = ras[y * R + x] / 255;
        if (w < 0.5) continue;
        const i = (Math.floor((y / R) * pr.h) * pr.w + Math.floor((x / R) * pr.w)) * 4;
        r += pr.px[i] * w;
        g += pr.px[i + 1] * w;
        b += pr.px[i + 2] * w;
        n += w;
      }
    return n ? [r / n, g / n, b / n] : null;
  };
  if (GL) {
    const r = skyMask(I),
      m = r.cover > 0.1 && r.cover < 0.72 ? meanIn(r.raster) : null;
    if (m && m[0] <= m[2] * 1.04) {
      sky = newMask('sky', { raster: r.raster });
      Object.assign(sky.adj, { exposure: -0.3, dehaze: 15, saturation: 8 });
      p.masks.push(sky);
    }
  }
  if (GL && (sc.backlit || !sky)) {
    const r = subjectMask(I);
    if (r.cover > 0.06 && r.cover < 0.6) {
      subj = newMask('subject', { raster: r.raster });
      Object.assign(subj.adj, subjectLift(r, sc));
      p.masks.push(subj);
    }
  }
  // the look follows the subject: a portrait look for people, a green-friendly one for foliage, a rich one for sky and city
  const pr = I.proxy;
  let gr = 0,
    nn = 0;
  if (pr)
    for (let i = 0; i < pr.px.length; i += 64) {
      const R = pr.px[i],
        G = pr.px[i + 1],
        B = pr.px[i + 2];
      nn++;
      if (G > R * 1.08 && G > B * 1.05 && G > 40) gr++;
    }
  const green = nn ? gr / nn : 0;
  const look = sc.night ? 'lamplight' : sc.backlit || (subj && !sky) ? 'pacific' : green > 0.25 ? 'verde' : sky ? 'saturday' : 'pacific';
  // a rich slide on a blue sky is dense already: keep the blacks and the warming in check, so glass and shadows keep detail
  if (look === 'saturday') {
    p.blacks = Math.max(p.blacks, -12);
    p.whites = Math.min(p.whites, 20);
    if (sky) sky.adj.exposure = -0.15;
  }
  if (sky && p.temp > 0) p.temp = Math.round(p.temp / 2);
  p.look = look;
  p.lookAmt = 70;
  // the same clean-up Auto finds (noise, JPEG blocks, halftone screen, impulse noise, stripes, RAW sharpening), and its straightening
  Object.assign(p, pick(t, ['nr', 'nrColor', 'deblock', 'impulse', 'impulseWin', 'stripes', 'stripeDir', 'descreen', 'sharpen', 'sharpMask']));
  if (sc.night) {
    p.nr = Math.max(p.nr, 35);
    p.nrColor = Math.max(p.nrColor, 50);
  }
  const lev = autoTilt(I, p.geo);
  if (lev != null) {
    p.geo.angle = lev;
    p.geo.crop = fitCrop(I, p.geo, maxCrop(I, p.geo));
  }
  const words = [];
  if (subj && subj.adj.exposure > 0) words.push(sc.backlit ? 'Subject lifted out of the shadow' : 'Brighter subject');
  else if (p.exposure > 0.12) words.push('Brighter');
  else if (p.exposure < -0.12) words.push('Richer, darker');
  if (p.shadows >= 25 && !sc.backlit) words.push('shadows opened');
  else if (p.highlights <= -40 && !sky) words.push('highlights held');
  if (sky) words.push('sky held back');
  if (p.temp > 4) words.push('warmer light');
  else if (p.temp < -4) words.push('cooler light');
  if (!words.length) words.push('Balanced light and colour');
  if (p.descreen > 0) words.push('halftone screen removed');
  if (p.impulse > 0) words.push('specks removed');
  if (p.stripes > 0) words.push('stripes removed');
  if (lev != null) words.push('levelled');
  const L = lookById(look);
  words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  return { p, caption: words.join(', ') + '. ' + L.name + ' at 70%.', maskIx: subj ? p.masks.indexOf(subj) : sky ? 0 : -1 };
}
async function developShow2() {
  if (S.sample) {
    $('#ask-in').value = '';
    askClaude(
      'Edit this photo for me: a finished, natural grade. Recover what is under- or over-exposed, use a sky or subject mask if one helps, and finish with a look that suits it.',
    );
    return;
  }
  state.showBusy = true;
  S.show = true;
  showStop = false;
  hooks.endIntro();
  if (S.tool !== 'view' && appEl.dataset.mode !== 'simple') setTool('view');
  syncCta();
  cancelTweens();
  const I = curPhoto(), // developShow() checked there is one
    t0 = performance.now();
  try {
    cap('Working out the edit…');
    await new Promise(r => requestAnimationFrame(r));
    const f = fixRecipe(I);
    if (S.cur !== I) return;
    let dv = 0;
    // a minimum visible difference: if the edit moves the picture by less than 8 levels on average, push it harder once
    // (measured on small renders of both recipes, so the photo itself is rendered once)
    if (GL) {
      const y0 = smallLumaP(I, state.P);
      dv = meanDiff(y0, smallLumaP(I, f.p));
      if (dv < 8 && !f.print) {
        const q = cloneP(f.p);
        q.lookAmt = 100;
        q.exposure = clamp(q.exposure + (I.stats.p50 < 0.5 ? 0.2 : 0), -5, 5);
        q.masks.forEach(m => {
          if (m.type === 'subject') m.adj.exposure = clamp(m.adj.exposure + 0.35, -4, 4);
        });
        q.vibrance = clamp(q.vibrance + 10, -100, 100);
        f.p = q;
        dv = meanDiff(y0, smallLumaP(I, q));
        f.caption = f.caption.replace(/ at 70%\./, ' at 100%.');
      }
    }
    setP(f.p);
    commit('Fix it: ' + (f.print ? 'full range' : lookById(f.p.look).name));
    __last.fix = {
      caption: f.caption,
      look: f.p.look,
      masks: f.p.masks.map(m => m.type),
      subjEv: (f.p.masks.find(m => m.type === 'subject') || { adj: {} }).adj.exposure,
      diff: Math.round(dv * 10) / 10,
      ms: 0,
      compute: Math.round(performance.now() - t0),
    };
    cap(f.caption);
    await sweepSplit(state.reduceMotion ? 1 : 700);
    if (f.maskIx >= 0 && S.cur === I) edgeGlow(f.maskIx, 250);
    shimmer();
    __last.fix.ms = Math.round(performance.now() - t0);
    cap(f.caption, null, true);
  } finally {
    S.flash = false;
    state.showBusy = false;
    S.show = false;
    if (S.splitOn && !S.intro) {
      S.splitOn = false;
      schedule();
    }
    invalidate(1);
    syncCta();
  }
}
// Claude's tools, slowed to the pace of an eye and narrated on the photo
const TOOL_SAY = {
  set_adjustments: 'Moving the sliders',
  update_layer: 'Setting a layer',
  add_text_layer: 'Setting type',
  add_shape_layer: 'Drawing a shape',
  set_tone_curve: 'Shaping the tone curve',
  set_color_mixer: 'Adjusting one colour',
  set_color_grading: 'Tinting shadows and highlights',
  apply_look: 'Applying a look',
  add_mask: 'Drawing a mask',
  update_mask: 'Refining a mask',
  copy_to_layer: 'Lifting a layer off the photo',
  set_geometry: 'Reframing',
  undo: 'Taking a step back',
  redo: 'Putting a step back',
  reset_edits: 'Starting again from the photo',
};
export function showTools(tools) {
  return tools.map(t => {
    if (t.name === 'get_photo_state') return t;
    const schema = Object.assign({}, t.inputSchema, {
      properties: Object.assign({}, t.inputSchema.properties, {
        why: { type: 'string', description: 'One short sentence shown to the viewer while this step runs: what you are doing and why.' },
      }),
    });
    return Object.assign({}, t, {
      inputSchema: schema,
      execute: async (input, ctx) => {
        const t0 = performance.now(),
          mask = t.name === 'add_mask' || t.name === 'update_mask' || t.name === 'select_region';
        cap(input && typeof input.why === 'string' && input.why ? input.why : TOOL_SAY[t.name] || 'Working');
        const i2 = Object.assign({}, input);
        delete i2.why;
        const r = await t.execute(i2, ctx);
        if ((mask || t.name === 'select_region') && S.sel >= 0) edgeGlow(S.sel, 700); // the touched area glows, briefly
        if (!state.reduceMotion) await wait(Math.max(0, 1250 - (performance.now() - t0)));
        return r;
      },
    });
  });
}
// ---- three versions --------------------------------------------------------------------
export function ruleVersions() {
  const st = curPhoto().stats,
    t = autoParams(st),
    sc = sceneGuess(st),
    hs = { highlights: Math.min(t.highlights || 0, st.p99 > 0.92 ? -50 : -15), shadows: Math.max(t.shadows || 0, sc.backlit ? 55 : 14) };
  const b = Object.assign({}, t, hs);
  return [
    { name: 'Natural', note: 'Balanced exposure and true colour, nothing added.', d: Object.assign({}, b, { vignette: -8 }) },
    {
      name: 'Warm light',
      note: 'Golden highlights, soft blacks, a little grain.',
      d: Object.assign({}, b, {
        look: 'apricot',
        lookAmt: 70,
        temp: (b.temp || 0) + 6,
        vignette: -20,
        grain: 16,
        curve: {
          rgb: [
            [0, 0.04],
            [0.3, 0.3],
            [0.75, 0.78],
            [1, 0.97],
          ],
        },
        grade: { sh: [240, 10, 0], mid: [0, 0, 0], hi: [62, 16, 0], blend: 55, balance: 0 },
      }),
    },
    {
      name: 'Moody',
      note: 'Darker, cooler, deeper contrast and a heavy vignette.',
      d: Object.assign({}, b, {
        exposure: (b.exposure || 0) - 0.4,
        contrast: (b.contrast || 0) + 22,
        look: 'nordlys',
        lookAmt: 60,
        temp: (b.temp || 0) - 14,
        saturation: -12,
        clarity: 18,
        vignette: -34,
        grade: { sh: [212, 22, 0], mid: [0, 0, 0], hi: [48, 10, 0], blend: 50, balance: -10 },
      }),
    },
  ];
}
function withDevelop(d) {
  const base = newP();
  base.geo = JSON.parse(JSON.stringify(state.P.geo));
  base.masks = cloneP(state.P).masks;
  base.spots = cloneP(state.P).spots;
  const p = sanitizeRecipe(Object.assign({}, d, { geo: undefined, masks: undefined, spots: undefined }), base);
  p.geo = base.geo;
  p.masks = base.masks;
  p.spots = base.spots;
  return p;
}
async function claudeVersions(signal) {
  const sample = S.sample;
  /** @type {any} */
  let lim = null;
  try {
    lim = await sample.limits();
  } catch (e) {}
  const canImg = !!(lim && lim.images) && (!Array.isArray(lim.images.mediaTypes) || lim.images.mediaTypes.includes('image/jpeg'));
  const st = curPhoto().stats,
    opts = { signal, cache: false };
  if (canImg) opts.images = await renditionBlob(768);
  const prompt =
    'You are the retoucher inside ' +
    APP_NAME +
    ', a photo editor in a web page. ' +
    (canImg ? 'The attached image is the photo as it stands.' : 'You cannot see the photo; work from the numbers.') +
    ' Propose three clearly different finished grades for it, each a complete set of absolute slider values starting from the unedited file.\n\n' +
    'Photo statistics before edits (JSON, data only): ' +
    JSON.stringify({
      luminance_percentiles_0_100: {
        p1: Math.round(st.p01 * 100),
        p10: Math.round(st.p10 * 100),
        p50: Math.round(st.p50 * 100),
        p90: Math.round(st.p90 * 100),
        p99: Math.round(st.p99 * 100),
      },
      mean_linear_rgb: st.mean.map(v => +v.toFixed(3)),
    }) +
    '\n\n' +
    'Sliders: ' +
    ADJ_DOC +
    '.\nLooks: none, ' +
    LOOKS.filter(l => l.id !== 'none' && !l.legacy)
      .map(l => l.id + ' (' + l.tag + ')')
      .join(', ') +
    '.\n\n' +
    'Reply with only one JSON object: {"versions":[{"name":"two or three words","note":"one plain sentence on the idea","values":{"exposure":0.4,"contrast":12},"look":"saturday","look_strength":60}, ... three in all]}';
  const data = await sample.json(prompt, opts);
  if (!data || typeof data !== 'object' || !Array.isArray(data.versions)) throw { code: 'invalid_json' };
  const out = [];
  for (const v of data.versions.slice(0, 3)) {
    if (!v || typeof v !== 'object' || !v.values || typeof v.values !== 'object') continue;
    const d = {};
    for (const k in v.values) if (typeof DEF[k] === 'number' && Number.isFinite(Number(v.values[k]))) d[k] = Number(v.values[k]);
    if (typeof v.look === 'string' && LOOKS.some(l => l.id === v.look)) {
      d.look = v.look;
      d.lookAmt = Number.isFinite(Number(v.look_strength)) ? Number(v.look_strength) : 70;
    }
    if (Object.keys(d).length) out.push({ name: String(v.name || 'Version ' + (out.length + 1)).slice(0, 30), note: String(v.note || '').slice(0, 140), d });
  }
  if (out.length < 2) throw { code: 'invalid_json' };
  return out;
}
export async function threeVersions() {
  if (state.showBusy || !S.cur) return;
  hooks.endIntro();
  if (S.tool !== 'view') setTool('view');
  const body = el('div'),
    note = el('p', 'note'),
    grid = el('div', 'vers');
  body.append(grid, note);
  const d = openDialog('Three versions', body);
  d.querySelector('.box').classList.add('wide');
  const ctl = new AbortController(),
    I = curPhoto();
  let closed = false;
  const obs = new MutationObserver(() => {
    if (!d.isConnected) {
      closed = true;
      ctl.abort();
      obs.disconnect();
    }
  });
  obs.observe(appEl, { childList: true });
  /** @type {any[] | null} */
  let vers = null,
    by = 'engine';
  if (S.sample) {
    note.textContent = 'Asking ' + AI() + ' for three takes on this photo…';
    try {
      vers = await claudeVersions(ctl.signal);
      by = 'claude';
    } catch (e) {
      if (closed) return;
      const c = e && e.code;
      if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'].includes(c)) {
        S.sample = null;
        showAsk(false);
      }
    }
  }
  if (closed || S.cur !== I) return;
  if (!vers) vers = ruleVersions();
  __last.versions = { by, names: vers.map(v => v.name) };
  note.textContent =
    (by === 'claude'
      ? 'Proposed by ' + AI() + ' from a small copy of the photo.'
      : S.sample
        ? AI() + ' did not return usable versions, so these come from the built-in engine.'
        : 'Worked out here from the photo’s histogram and colour.') + ' Pick one to apply it as a single History step.';
  const [ow, oh] = outSize(I, state.P.geo),
    long = isPhone() ? 520 : 640,
    s = Math.min(1, long / Math.max(ow, oh)),
    w = Math.round(ow * s),
    h = Math.round(oh * s);
  for (const v of vers) {
    const bt = el('button', 'ver');
    bt.type = 'button';
    const cv = el('canvas');
    cv.width = w;
    cv.height = h;
    bt.append(cv, el('b', null, v.name), el('span', null, v.note));
    bt.onclick = () => {
      closeDialog();
      hooks.applyDevelop(v.d, 'Version: ' + v.name);
    };
    grid.appendChild(bt);
    v.cv = cv;
  }
  for (const v of vers) {
    await new Promise(r => requestAnimationFrame(r));
    if (closed || S.cur !== I) break;
    try {
      ctx2d(v.cv).drawImage(renderCanvas(withDevelop(v.d), w, h, s, 0), 0, 0);
    } catch (e) {}
  }
  state.uploaded = [];
  invalidate(0);
}
// ---- edit replay: the grade building up, as a short WebM --------------------------------
export function canReplay() {
  try {
    return !!(window.MediaRecorder && typeof HTMLCanvasElement.prototype.captureStream === 'function' && MediaRecorder.isTypeSupported('video/webm'));
  } catch (e) {
    return false;
  }
}
function lerpP(a, b, t) {
  const p = cloneP(b);
  for (const k of DEVELOP_KEYS) if (typeof DEF[k] === 'number') p[k] = lerp(a[k], b[k], t);
  if (a.look !== b.look) p.lookAmt = b.lookAmt * t;
  for (let i = 0; i < 8; i++) for (let j = 0; j < 3; j++) p.hsl[i][j] = lerp(a.hsl[i][j], b.hsl[i][j], t);
  for (const z of ['sh', 'mid', 'hi']) {
    p.grade[z][1] = lerp(a.grade[z][1], b.grade[z][1], t);
    p.grade[z][2] = lerp(a.grade[z][2], b.grade[z][2], t);
  }
  p.masks.forEach(m => {
    const o = a.masks.find(x => x.id === m.id);
    for (const k in m.adj) m.adj[k] = lerp(o ? o.adj[k] || 0 : 0, m.adj[k], t);
  });
  return p;
}
export async function exportReplay(btn, msg, body) {
  const I = curPhoto();
  let steps = I.hist.slice(0, I.hi + 1).map(h => ({ label: h.label, P: h.P }));
  if (steps.length < 2) {
    msg.textContent = 'Make an edit first: the replay plays your History.';
    return;
  }
  while (steps.length > 12) steps = steps.filter((s, i) => i === 0 || i === steps.length - 1 || i % 2 === 0);
  btn.disabled = true;
  msg.textContent = 'Recording the replay…';
  /** @type {MediaStream | null} */
  let stream = null;
  try {
    const [ow, oh] = outSize(I, state.P.geo),
      s = Math.min(1, 960 / Math.max(ow, oh)),
      w = Math.round((ow * s) / 2) * 2,
      h = Math.round((oh * s) / 2) * 2,
      geo = JSON.stringify(state.P.geo),
      spots = JSON.stringify(state.P.spots || []);
    const fix = p => {
      const q = cloneP(p);
      q.geo = JSON.parse(geo);
      q.spots = JSON.parse(spots);
      return q;
    };
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const x = ctx2d(cv),
      fs = Math.max(11, Math.round(Math.min(w, h) * 0.026));
    const paint = (p, label) => {
      x.drawImage(renderCanvas(p, w, h, s, 0), 0, 0);
      x.save();
      x.font = '500 ' + fs + 'px Inter, system-ui, sans-serif';
      x.textBaseline = 'alphabetic';
      const tw = x.measureText(label).width;
      x.fillStyle = 'rgba(0,0,0,.55)';
      x.fillRect(fs * 0.8, h - fs * 2.7, tw + fs * 1.2, fs * 1.9);
      x.fillStyle = '#fff';
      x.fillText(label, fs * 1.4, h - fs * 1.4);
      x.restore();
      if (EXP.mark !== false) cornerMark(x, w, h);
    };
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
    stream = cv.captureStream(30);
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5e6 }),
      chunks = [];
    rec.ondataavailable = e => {
      if (e.data && e.data.size) chunks.push(e.data);
    };
    const stopped = new Promise(r => {
      rec.onstop = r;
    });
    const hold = async (p, label, ms) => {
      const t0 = performance.now();
      do {
        paint(p, label);
        await new Promise(r => setTimeout(r, 80));
      } while (performance.now() - t0 < ms);
    };
    const raw = rawOf(state.P);
    paint(raw, 'As shot');
    rec.start();
    await hold(raw, 'As shot', 800);
    let prev = raw;
    for (let i = 0; i < steps.length; i++) {
      const cur = fix(steps[i].P),
        label = steps[i].label.replace(/^(Claude|Develop|Fix it): /, '');
      for (let k = 1; k <= 5; k++) {
        paint(lerpP(prev, cur, k / 5), label);
        await new Promise(r => setTimeout(r, 70));
      }
      await hold(cur, label, 380);
      prev = cur;
      msg.textContent = 'Recording the replay… ' + Math.round(((i + 1) / steps.length) * 100) + '%';
    }
    await hold(prev, 'Edited in ' + APP_NAME, 1100);
    rec.stop();
    await stopped;
    stream.getTracks().forEach(t => t.stop());
    const blob = new Blob(chunks, { type: 'video/webm' }),
      name = fileBase() + '-replay.webm',
      info = w + ' × ' + h + ', ' + fmtBytes(blob.size);
    __last.replay = { name, size: blob.size, w, h, steps: steps.length };
    const inline = why => {
      let v = body.querySelector('#exp-vid');
      if (!v) {
        v = document.createElement('video');
        v.id = 'exp-vid';
        v.controls = true;
        v.loop = true;
        v.muted = true;
        v.playsInline = true;
        body.appendChild(v);
      }
      if (exportReplay.url) URL.revokeObjectURL(exportReplay.url);
      exportReplay.url = URL.createObjectURL(blob);
      v.src = exportReplay.url;
      msg.textContent = why + ' ' + info;
    };
    if (S.downloads) {
      try {
        const res = await S.downloads.save({ filename: name, data: blob });
        msg.textContent = (res && res.status === 'delivered' ? 'Sent: ' : 'Saved: ') + name + ', ' + info;
      } catch (e) {
        inline(e && e.code === 'declined' ? 'Not saved.' : 'Saving video is not available in this view; it plays here.');
      }
    } else inline('Recorded. It plays here.');
  } catch (e) {
    console.warn(e);
    msg.textContent = 'This browser could not record the replay.';
  } finally {
    if (stream) stream.getTracks().forEach(t => t.stop());
  }
  state.uploaded = [];
  state.lutKey = '';
  invalidate(0);
  btn.disabled = false;
}
/** @type {string | undefined} the last replay's object URL, revoked by the next */
exportReplay.url = undefined;
// ---- heal spots (S.healSize and S.healMode start in core/state.js) ----------------------------------------
function healBar() {
  const tb = $('#toolbar2');
  if (S.tool !== 'heal') {
    if (tb.dataset.k === 'heal') {
      tb.dataset.k = '';
    }
    return;
  }
  if (tb.dataset.k === 'heal' && !tb.hidden) return;
  tb.dataset.k = 'heal';
  tb.textContent = '';
  tb.hidden = false;
  const md = seg(
    [
      ['heal', 'Heal'],
      ['clone', 'Clone'],
    ],
    () => S.healMode,
    v => {
      S.healMode = v;
    },
  );
  md.id = 'heal-mode';
  const sz = slider({
    id: 'heal-size',
    label: 'Size',
    min: 0.6,
    max: 8,
    step: 0.1,
    dec: 1,
    def: -1,
    get: () => S.healSize,
    set: v => {
      S.healSize = v;
      schedule();
    },
  });
  const cl = el('button', 'btn ln', 'Clear all');
  cl.type = 'button';
  cl.onclick = () => {
    if (state.P.spots.length) {
      state.P.spots = [];
      invalidate(0);
      commit('Heal spots cleared');
    }
  };
  const dn = el('button', 'btn ln', 'Done');
  dn.type = 'button';
  dn.onclick = () => setTool('view');
  tb.append(md, sz, cl, dn);
  sz.sync();
}
syncers.push(healBar);
// ---- lens blur behind the subject ------------------------------------------------------------
export function blurBackground() {
  if (!GL || !S.cur) return;
  if (state.P.masks.length >= MAXM) {
    toast('A photo can carry ' + MAXM + ' masks. Delete one to add another.');
    return;
  }
  const r = subjectMask(S.cur);
  if (r.cover < 0.03) {
    toast('No clear subject found to keep sharp');
    return;
  }
  const m = newMask('subject', { raster: r.raster, name: 'Background blur', invert: true });
  m.adj.blur = 55;
  state.P.masks.push(m);
  S.sel = state.P.masks.length - 1;
  S.overlay = false;
  syncAll();
  invalidate(1);
  commit('Lens blur behind the subject');
  toast('Background blurred: the subject mask is the depth. Adjust Lens blur in the mask.', 3200);
}
// ---- auto level ------------------------------------------------------------------------------
export function autoLevel() {
  if (!S.cur) return;
  const g = state.P.geo;
  if (g.rot || g.flipH || g.flipV) {
    toast('Auto level works before rotating or flipping');
    return;
  }
  const a = findHorizon(S.cur);
  if (a == null) {
    toast('No clear horizon or level line found');
    return;
  }
  if (Math.abs(a) < 0.13) {
    toast('It already looks level');
    return;
  }
  const manual = manualCrop();
  g.angle = clamp(Math.round(a * 10) / 10, -45, 45);
  refitCrop(manual);
  syncAll();
  invalidate(0);
  commit('Auto level ' + (g.angle > 0 ? '+' : '') + g.angle.toFixed(1) + '°');
  toast('Levelled by ' + Math.abs(g.angle).toFixed(1) + '°');
}
// ---- soft proof ------------------------------------------------------------------------------
export function setProof(on) {
  S.proof = on;
  $('#b-proof').classList.toggle('on', on);
  schedule();
  if (on) hooks.hint('Soft proof, matte paper: paper white and black, hatching on colours a print cannot hold', 4200);
}
$('#b-proof').onclick = () => setProof(!S.proof);
// ---- photo info ------------------------------------------------------------------------------
// what the original file says about itself, from its first bytes: format, bit depth, channels and any stored DPI
export async function fileFacts(blob, name) {
  const f = { bytes: blob.size, ext: '', fmt: '', bits: 0, ch: 0, dpi: 0 };
  const m = /\.([a-z0-9]+)$/i.exec(name || blob.name || '');
  if (m) f.ext = m[1].toLowerCase();
  const u = await headBytes(blob, 262144),
    n = u.length,
    v = new DataView(u.buffer, u.byteOffset, n),
    s4 = o => String.fromCharCode(...u.subarray(o, o + 4));
  // a TIFF block's first IFD: BitsPerSample, SamplesPerPixel, XResolution and ResolutionUnit (2 inch, 3 cm)
  const tiff = t => {
    const le = v.getUint16(t) === 0x4949,
      u16 = p => v.getUint16(p, le),
      u32 = p => v.getUint32(p, le),
      r = {};
    let res = 0,
      unit = 2;
    const o = t + u32(t + 4);
    if (o + 2 > n) return r;
    const c = Math.min(u16(o), 300);
    for (let i = 0; i < c; i++) {
      const e = o + 2 + i * 12;
      if (e + 12 > n) break;
      const tag = u16(e),
        ty = u16(e + 2),
        cnt = u32(e + 4);
      if (tag === 258) r.bits = cnt > 2 ? (t + u32(e + 8) + 2 <= n ? u16(t + u32(e + 8)) : 0) : u16(e + 8);
      else if (tag === 277) r.ch = u16(e + 8);
      else if (tag === 282 && ty === 5) {
        const p = t + u32(e + 8);
        if (p + 8 <= n && u32(p + 4)) res = u32(p) / u32(p + 4);
      } else if (tag === 296) unit = u16(e + 8);
    }
    if (res > 0 && unit !== 1) r.dpi = unit === 3 ? res * 2.54 : res;
    return r;
  };
  try {
    if (u[0] === 0xff && u[1] === 0xd8) {
      f.fmt = 'JPEG';
      let o = 2;
      while (o + 4 <= n && u[o] === 0xff) {
        const mk = u[o + 1];
        if (mk === 0xff) {
          o++;
          continue;
        }
        const len = v.getUint16(o + 2);
        if (mk === 0xe0 && s4(o + 4) === 'JFIF' && !f.dpi && o + 16 <= n) {
          const unit = u[o + 11],
            d = v.getUint16(o + 12);
          if (d && unit) f.dpi = unit === 2 ? d * 2.54 : d;
        } else if (mk === 0xe1 && s4(o + 4) === 'Exif') {
          const r = tiff(o + 10);
          if (r.dpi) f.dpi = r.dpi;
        } else if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) {
          f.bits = u[o + 4];
          f.ch = u[o + 9];
          break;
        }
        if (mk === 0xda) break;
        o += 2 + len;
      }
    } else if (u[0] === 0x89 && s4(1).slice(0, 3) === 'PNG') {
      f.fmt = 'PNG';
      const ct = u[25];
      f.bits = ct === 3 ? 8 : u[24];
      f.ch = { 0: 1, 2: 3, 3: 3, 4: 2, 6: 4 }[ct] || 3;
      for (let o = 8; o + 12 <= n;) {
        const len = v.getUint32(o),
          ty = s4(o + 4);
        if (ty === 'pHYs' && o + 17 <= n) {
          if (u[o + 16] === 1) f.dpi = v.getUint32(o + 8) * 0.0254;
          break;
        }
        if (ty === 'IDAT') break;
        o += 12 + len;
      }
    } else if (((u[0] === 0x49 && u[1] === 0x49) || (u[0] === 0x4d && u[1] === 0x4d)) && !RAW_RX.test('.' + f.ext)) {
      f.fmt = 'TIFF';
      Object.assign(f, tiff(0));
    } else if (s4(0) === 'RIFF' && s4(8) === 'WEBP') {
      f.fmt = 'WebP';
      f.bits = 8;
    } else if (s4(4) === 'ftyp') f.fmt = /avi[fs]/.test(String.fromCharCode(...u.subarray(8, 40))) ? 'AVIF' : 'HEIF';
    else if (s4(0) === 'GIF8') {
      f.fmt = 'GIF';
      f.bits = 8;
      f.ch = 3;
    } else if (u[0] === 0x42 && u[1] === 0x4d) f.fmt = 'BMP';
    else if (/<svg[\s>]/i.test(new TextDecoder().decode(u.subarray(0, 4096)))) {
      f.fmt = 'SVG (vector)';
      f.bits = 8;
      f.ch = 4;
    }
  } catch (e) {}
  if (RAW_RX.test('.' + f.ext)) {
    f.fmt = f.ext.toUpperCase() + ' (camera RAW)';
    f.bits = 0;
    f.ch = 0;
    f.dpi = 0;
  }
  if (!f.fmt && f.ext) f.fmt = f.ext.toUpperCase();
  if (f.dpi) f.dpi = Math.round(f.dpi * 10) / 10;
  return f;
}
// the photo's original file, without decoding it, or null (a rendered scene has none)
async function infoFile(I) {
  try {
    if (I.kind === 'sample') {
      const url = sampleURL(I.key),
        r = await fetch(url);
      return r.ok ? { blob: await r.blob(), name: url.startsWith('data:') ? I.key + '.jpg' : url } : null;
    }
    if (I.kind !== 'user' || !I.lib) return null;
    const blob = I.lib.fsrc ? await folderFile(I.lib.fsrc, true) : await dbGet('blobs', I.lib.blob);
    return blob ? { blob, name: blob.name || (I.lib.fsrc ? I.lib.fsrc.path : '') } : null;
  } catch (e) {
    return null;
  }
}
// a rough size for an export: bytes per pixel by format and quality, for a typical photo
function estExportBytes(w, h, fmt, q, depth) {
  if (fmt === 'png') return w * h * (depth === 16 ? 4.2 : 1.9);
  if (fmt === 'tif') return w * h * 4.2;
  const Q = [
      [30, 0.07],
      [50, 0.1],
      [70, 0.15],
      [80, 0.2],
      [90, 0.32],
      [95, 0.5],
      [100, 1.1],
    ],
    t = clamp(q || 90, 30, 100);
  let bpp = Q[Q.length - 1][1];
  for (let i = 1; i < Q.length; i++)
    if (t <= Q[i][0]) {
      const a = Q[i - 1],
        b = Q[i];
      bpp = a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0]);
      break;
    }
  return w * h * bpp * (fmt === 'webp' ? 0.7 : 1);
}
export async function openInfo() {
  const I = S.cur;
  if (!I) return;
  const file = await infoFile(I);
  if (S.cur !== I) return;
  const F = file ? await fileFacts(file.blob, file.name) : null;
  if (S.cur !== I) return;
  const b = el('div'),
    kv = el('div', 'kv');
  b.appendChild(kv);
  __last.info = {};
  const row = (k, v) => {
    if (v == null || v === '') return;
    kv.append(el('span', null, k), el('b', null, String(v)));
    __last.info[k] = String(v);
  };
  const mp = (w, h) => ((w * h) / 1e6).toFixed(w * h < 1e5 ? 2 : w * h < 1e7 ? 1 : 0) + ' MP',
    x = I.exif || {};
  const W0 = I.origW || I.w,
    H0 = I.origH || I.h,
    [cw, ch] = fullOutSize(I, state.P);
  const raw = !!(x.raw || (F && /camera RAW/.test(F.fmt))),
    hdr = !!(I.src && I.src.hdr);
  row('Name', I.name);
  row('Format', F && F.fmt ? F.fmt + (F.ext ? ' (.' + F.ext + ')' : ', no file extension') : I.kind === 'demo' ? 'None: a scene rendered in this page' : '');
  row('Original', W0 + ' × ' + H0 + ' px, ' + mp(W0, H0) + (F ? ', ' + fmtBytes(F.bytes) + ' on disk' : ''));
  if (I.w < W0) row('Working size', I.w + ' × ' + I.h + ' px (the smaller copy edits are previewed on; exports use the original)');
  row('Cropped', cw + ' × ' + ch + ' px, ' + mp(cw, ch));
  const eo = {
    fmt: EXP.fmt,
    depth: EXP.fmt === 'tif' ? 16 : EXP.depth,
    size: EXP.target === 'file' ? EXP.size : { mode: 'full' },
    layout: EXP.target === 'file' ? EXP.layout : 'edit',
    target: EXP.target === 'file' ? null : EXP.target,
  };
  const [ew, eh] = exportOutDims(I, state.P, eo),
    cap = EXP.target === 'file' && EXP.size.mode === 'bytes' && capHonoured(EXP) ? EXP.size.mb * 1048576 : 0,
    // a Post, Story or before/after is an 8-bit picture: a TIFF or 16-bit PNG comes out as an 8-bit PNG
    eight = EXP.target !== 'file' || EXP.layout === 'pair' || EXP.layout === 'split',
    est = eight ? estExportBytes(ew, eh, EXP.fmt === 'tif' ? 'png' : EXP.fmt, EXP.q, 8) : estExportBytes(ew, eh, EXP.fmt, EXP.q, EXP.depth);
  row(
    'Export size',
    ew +
      ' × ' +
      eh +
      ' px ' +
      (eight
        ? EXP.fmt === 'png' || EXP.fmt === 'tif'
          ? 'PNG'
          : EXP.fmt === 'webp'
            ? 'WebP'
            : 'JPEG'
        : EXP.fmt === 'png'
          ? EXP.depth === 16
            ? '16-bit PNG'
            : 'PNG'
          : EXP.fmt === 'tif'
            ? '16-bit TIFF'
            : EXP.fmt === 'webp'
              ? 'WebP'
              : 'JPEG') +
      ', about ' +
      fmtBytes(cap ? Math.min(est, cap) : est) +
      (cap ? ' (at most ' + EXP.size.mb + ' MB)' : '') +
      (EXP.target === 'post' ? ', as a post' : EXP.target === 'story' ? ', as a story' : ''),
  );
  row(
    'Print size',
    (cw / 300).toFixed(1) +
      ' × ' +
      (ch / 300).toFixed(1) +
      ' in (' +
      ((cw / 300) * 2.54).toFixed(1) +
      ' × ' +
      ((ch / 300) * 2.54).toFixed(1) +
      ' cm) at 300 dpi',
  );
  if (F && F.dpi) row('Stored DPI', F.dpi + ' (a print label only, it changes no pixels)');
  const bits = F && F.bits ? F.bits : raw || hdr ? 16 : 8,
    depth = bits > 8 ? 2 : 1,
    chans = F && F.ch ? F.ch : 3;
  if (I.kind !== 'demo')
    row(
      'Bit depth',
      raw
        ? hdr
          ? 'RAW sensor data, developed to 16-bit float'
          : 'RAW sensor data, developed to 8-bit'
        : bits + '-bit' + (bits > 8 ? (hdr ? ', edited in float' : ', edited as 8-bit') : ''),
    );
  if (I.kind !== 'demo')
    row(
      'In memory',
      fmtBytes(W0 * H0 * chans * depth) +
        ' uncompressed (' +
        W0 +
        ' × ' +
        H0 +
        ' × ' +
        chans +
        ' channel' +
        (chans > 1 ? 's' : '') +
        ' × ' +
        depth +
        ' byte' +
        (depth > 1 ? 's' : '') +
        ')',
    );
  if (I.kind === 'sample') row('Source', sampleCredit(I.key) + ', bundled with the editor');
  if (I.kind === 'demo') {
    row('Source', 'Procedural scene, rendered by a shader in this page');
    row('Data', GL && E.float ? 'Scene-linear, half-float: highlights are kept above white' : '8-bit');
  } else if (Object.keys(x).length) {
    row('Camera', [x.make, x.model].filter(Boolean).join(' '));
    row('Lens', x.lens);
    const et = exifNum(x.exposureTime),
      fn = exifNum(x.fNumber),
      fl = exifNum(x.focalLength),
      f35 = exifNum(x.focal35),
      bias = exifNum(x.bias);
    row('Exposure', et > 0 ? (et >= 0.4 ? +et.toFixed(1) : '1/' + Math.round(1 / et)) + ' s' : '');
    row('Aperture', fn > 0 ? 'f/' + +fn.toFixed(1) : '');
    row('ISO', exifNum(x.iso) || '');
    row('Focal length', fl > 0 ? Math.round(fl) + ' mm' + (f35 ? ' (' + f35 + ' mm equiv.)' : '') : '');
    row('Compensation', bias ? (bias > 0 ? '+' : '') + bias.toFixed(1) + ' EV' : '');
    row('Taken', x.taken);
    row('Orientation tag', x.orientation ? x.orientation + (x.orientation > 1 ? ' (applied on open)' : '') : '');
    row('Software', x.software);
  } else row('EXIF', 'None in this file');
  b.appendChild(
    el(
      'p',
      'note',
      I.kind === 'demo'
        ? ''
        : 'Read from the file here in the page. Exports keep the camera, lens, exposure and date when Camera details is set to Keep; your copyright is written either way.',
    ),
  );
  openDialog('Photo info', b);
}
// ---- picker readout: swatch, hue/saturation/lightness and a marker on the histogram -----------
export function readoutExtra(r, g, b) {
  const sw = $('#scope-sw'),
    mk = $('#scope-mk'),
    hs = $('#scope-hsl');
  if (r == null) {
    sw.style.background = 'transparent';
    mk.hidden = true;
    hs.textContent = '';
    return;
  }
  sw.style.background = 'rgb(' + r + ',' + g + ',' + b + ')';
  const mx = Math.max(r, g, b) / 255,
    mn = Math.min(r, g, b) / 255,
    l = (mx + mn) / 2,
    d = mx - mn;
  let h = 0;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  if (d) {
    const R = r / 255,
      G = g / 255,
      B = b / 255;
    h = mx === R ? ((G - B) / d) % 6 : mx === G ? (B - R) / d + 2 : (R - G) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  hs.textContent =
    '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('') + '   H ' + Math.round(h) + '°  S ' + Math.round(s * 100) + '  L ' + Math.round(l * 100);
  const y = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255;
  mk.hidden = S.scope !== 'hist';
  mk.style.left = 'calc(9px + (100% - 18px) * ' + y.toFixed(3) + ')';
}
if (isPhone()) {
  $('#scope').classList.add('min');
  $('#scope').addEventListener('click', () => $('#scope').classList.toggle('min'));
} // on a phone the histogram starts folded so it does not sit on the photo
