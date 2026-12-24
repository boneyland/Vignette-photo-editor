import { S, state, __last, store, curPhoto } from '../core/state.js';
import { $, clamp, el, icon, ctx2d } from '../core/util.js';
import { showAsk, renditionBlob, stateForClaude, ADJ_DOC, askIsBusy, placeFix } from './claude.js';
import { GL, E } from '../app/gl.js';
import {
  geoMatrix,
  m3ap,
  newMask,
  upsampleMask,
  outSize,
  toLin,
  oklab,
  HSL_HUES,
  DEVELOP_KEYS,
  DEF,
  sanitizeRecipe,
  recipeDiff,
  LOOKS,
  NAMES,
  rangeOf,
  lookById,
  fitCrop,
  maskGroupEnd,
  I3,
} from '../core/model.js';
import { MAXM, MASK_RES, APP_NAME } from '../core/constants.js';
import { syncAll, invalidate, cancelTweens, appEl, tweenTo, schedule, isPhone, viewEl, settlers } from '../app/render.js';
import { refineRaster } from './refine.js';
import { commit, goHist, fmtVal } from '../app/history.js';
import { growRegion } from '../core/region.js';
import { dropMask, maxCrop, scr2src, dropTool } from './masks.js';
import { bandWeights, shimmer } from './interactions.js';
import { smallCanvas, blobOf, libSave, uid, dbDel, thumbUrl } from '../app/library.js';
import { lookTransfer } from '../core/look-transfer.js';
import { openDialog, closeDialog } from './actions.js';
import { renderPresets } from './panels.js';
import { libRefilter, libStill, libTile } from './library.js';
import { hideInvite, setSTool, buildCells, glideTo } from './simple.js';
import { cap, sceneGuess } from './onboarding.js';
import { persistPhotoLooks } from './vibe.js';
import { toast } from './toast.js';
import { endIntro, hint } from './intro.js';
import { AI } from '../core/ai.js';

// ============================================================================
// Claude where a human editor would want a second pair of eyes, and the
// classical machinery under it that works without Claude:
//  - growRegion: edge-aware selection grown from seed points (geodesic
//    distance in OKLab, guided-filter edges). Claude supplies the seeds from a
//    small rendition ("the red car"), or you tap the object yourself.
//  - lookTransfer: the grade of a reference photo, measured statistically and
//    written into the recipe (curve, grading wheels, colour mixer, grain).
//  - critique cards, culling, alt text and captions, preset names.
// Every call: an explicit tap, said on screen when an image goes, no retries.
// ============================================================================
export const CL = { cool: 0, busy: false };
export const claudeOK = () => !!S.sample;
export function syncClaudeUI() {
  document.querySelectorAll('[data-claude]').forEach((/** @type {HTMLElement} */ e) => {
    e.hidden = !S.sample;
  });
  const b = $('#b-claude');
  if (b) {
    b.querySelector('span').textContent = S.sample ? AI() : 'Fix it';
    b.title = S.sample ? AI() + ': fix it, versions, ideas, or ask (/)' : 'Fix it: an automatic edit worked out here, without ' + AI();
    b.setAttribute('aria-label', S.sample ? AI() : 'Fix it (automatic, without ' + AI() + ')');
  }
  // text made once at load that names the AI
  const pa = $('#preset-ai');
  if (pa) {
    pa.title = 'Let ' + AI() + ' name it';
    pa.setAttribute('aria-label', pa.title);
  }
  const ai = $('#ask-in');
  if (ai && /^Ask \S.* to retouch this photo$/.test(/** @type {HTMLInputElement} */ (ai).placeholder))
    /** @type {HTMLInputElement} */ (ai).placeholder = 'Ask ' + AI() + ' to retouch this photo';
}
const clErr = () => ({
  rate_limited: AI() + ' is busy for this view. Give it a moment, then try again.',
  refused: AI() + ' would not do that one.',
  prompt_too_large: 'That was too much to send in one go.',
  image_rejected: 'That image could not be sent.',
  images_unavailable: 'This view cannot send images to ' + AI() + '.',
  invalid_json: AI() + '’s answer was not usable. Try again.',
  session_expired: 'Your ' + AI() + ' session has expired. Reload to sign in again.',
  empty_completion: AI() + ' sent an empty answer. Try again.',
  upstream_error: AI() + ' is not answering right now. Try again in a moment.',
  key_rejected: 'The API refused the key.',
  key_forbidden: 'That API key is not allowed to use this model.',
  model_missing: 'The provider does not have that model.',
  no_credit: 'The API key’s account is out of credit.',
});
// one guarded call: limits check for images, a cool-down after rate limits, absence handled once
export async function claudeJSON(prompt, o) {
  o = o || {};
  if (!S.sample) throw { code: 'not_granted' };
  if (Date.now() < CL.cool) throw { code: 'rate_limited', soft: true };
  const sample = S.sample,
    opts = { signal: o.signal };
  if (o.tier) opts.modelTier = o.tier;
  if (o.images) {
    /** @type {any} */
    let lim = null;
    try {
      lim = await sample.limits();
    } catch (e) {}
    if (!lim || !lim.images) throw { code: 'images_unavailable' };
    const n = Math.max(1, lim.images.maxCount || 1);
    opts.images = Array.isArray(o.images) ? o.images.slice(0, n) : o.images;
  }
  if (o.onText) opts.onText = o.onText;
  try {
    return await sample.json(prompt, opts);
  } catch (e) {
    const code = e && e.code;
    if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'].includes(code)) {
      S.sample = null;
      showAsk(false);
      syncClaudeUI();
      toast(AI() + ' is not available here. Everything else still works.', 3400);
    }
    if (code === 'rate_limited') CL.cool = Date.now() + 20000;
    throw e;
  }
}
export const clMsg = e => (e && e.code === 'cancelled' ? 'Stopped.' : clErr()[e && e.code] || clErr().upstream_error);
const sendNote = long => 'A ' + long + ' px copy of this photo is sent to ' + AI() + '. The original stays on this device.';
export const P1000 = v => clamp(Number(v) / 1000, 0, 1);

// ---- edge-aware region growing ---------------------------------------------------------------------
export function sourcePixels(img, long) {
  const s = long / Math.max(img.w, img.h),
    w = Math.max(16, Math.round(img.w * s)),
    h = Math.max(16, Math.round(img.h * s));
  if (GL && img.src) return { px: E.readSource(img.src, w, h), w, h };
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = ctx2d(c, { willReadFrequently: true });
  x.drawImage(img.bitmap, 0, 0, w, h);
  return { px: x.getImageData(0, 0, w, h).data, w, h };
}
// output uv (what you see) -> source uv (what the mask grid covers)
export function outToSrc(u, v) {
  const M = geoMatrix(S.cur, state.P.geo);
  const s = m3ap(M, u, v);
  return [clamp(s[0], 0, 1), clamp(s[1], 0, 1)];
}
// show it growing out from the seeds, then settle; the mask is a brush mask so it can be refined by hand.
// Resolves to null when the mask left the recipe meanwhile (Undo, Reset, another History step): no step is made of it
export function placeGrown(r, name, adj) {
  if (state.P.masks.length >= MAXM) {
    toast('A photo can carry ' + MAXM + ' masks. Delete one to add another.');
    return null;
  }
  const m = newMask('brush', { name: String(name || 'Selection').slice(0, 40), raster: new Uint8Array(MASK_RES * MASK_RES) });
  m.grown = true;
  if (adj) Object.assign(m.adj, adj);
  state.P.masks.push(m);
  const ix = state.P.masks.length - 1;
  S.sel = ix;
  S.overlay = true;
  syncAll();
  const frames = state.reduceMotion || document.hidden ? [1] : [0.12, 0.26, 0.42, 0.6, 0.8, 1],
    q = r.q,
    D = r.Df,
    tmp = new Float32Array(q.length);
  return new Promise(res => {
    let k = 0,
      timer = 0;
    const draw = t => {
      const lim = r.maxD * t * 1.02,
        soft = r.maxD * 0.08;
      for (let i = 0; i < q.length; i++) tmp[i] = t >= 1 ? q[i] : q[i] * clamp((lim - D[i]) / soft + 1, 0, 1);
      m.raster = upsampleMask(tmp, r.w, r.h);
      state.uploaded[ix] = null;
      invalidate(1);
      S.glowSel = null;
      S.sel = ix;
      S.glow = { t0: 0, ms: 520 }; // the selection grows as a glowing edge
    };
    // a photo switch or a hidden tab lands it early, on the photo it began on
    const land = () => {
      settlers.delete(land);
      clearTimeout(timer);
      if (!state.P.masks.includes(m)) return res(null);
      draw(1);
      if (GL && typeof refineRaster === 'function') {
        m.raster = refineRaster(S.cur, m.raster);
        m.base = m.raster;
        m.refined = true;
        m.edgeShift = 0;
        m.edgeFeather = 0;
        state.uploaded[ix] = null;
        invalidate(1);
      }
      commit('Select: ' + m.name);
      res(m);
    };
    const step = () => {
      if (frames[k] >= 1 || !state.P.masks.includes(m)) return land();
      draw(frames[k++]);
      timer = window.setTimeout(step, 70);
    };
    settlers.add(land);
    step();
  });
}
// tap an object (no Claude): one seed where you tap, the border as background
export function objectAt(u, v) {
  if (!GL) return;
  const s = outToSrc(u, v),
    r = growRegion(S.cur, [s], [], null);
  if (r.cover < 0.004 || r.cover > 0.92) {
    toast('Could not find a clear object there. Try the middle of it.');
    return;
  }
  const placed = placeGrown(r, 'Object'); // null when the photo has no room for another mask (placeGrown said so)
  if (placed)
    placed.then(m => m && state.P.masks.includes(m) && toast('Selected ' + Math.round(r.cover * 100) + '% of the frame. Paint or erase to refine it.', 2800));
  dropTool();
}
// select by description: Claude looks at a 512 px rendition and returns boxes and points on it
export async function selectByDescription(desc, ui) {
  desc = String(desc || '')
    .trim()
    .slice(0, 120);
  if (!desc || !S.cur || !GL) return null;
  const say = t => {
    if (ui) ui(t);
  };
  say('Looking for ' + desc + '…  ' + sendNote(512));
  let data;
  const [ow, oh] = outSize(S.cur, state.P.geo);
  try {
    const blob = await renditionBlob(512);
    data = await claudeJSON(
      'You help a photo editor make a selection mask. The attached image is a ' +
        ow +
        ' x ' +
        oh +
        ' photo. Select: "' +
        desc +
        '".\n' +
        'Reply with only JSON: {"found": true or false, "label": "two or three words naming what you selected", "boxes": [[x0, y0, x1, y1]], "inside": [[x, y]], "outside": [[x, y]], "polygon": [[x, y]]}. polygon is optional: an outline of the main instance, 6 to 24 points.\n' +
        'Coordinates are 0..1000 across the width and down the height, origin top-left. boxes: a tight box around each instance (at most 4). inside: 3 to 8 points clearly on the thing, spread over its parts. outside: 2 to 6 points just beside it that are NOT part of it. If it is not in the photo, found is false and the lists are empty.',
      { images: blob },
    );
  } catch (e) {
    say(clMsg(e));
    return null;
  }
  if (!data || typeof data !== 'object' || data.found === false) {
    say(AI() + ' did not find ' + desc + ' in this photo.');
    return null;
  }
  const pts = a =>
    (Array.isArray(a) ? a : [])
      .filter(p => Array.isArray(p) && p.length >= 2 && p.every(v => Number.isFinite(Number(v))))
      .slice(0, 10)
      .map(p => outToSrc(P1000(p[0]), P1000(p[1])));
  const boxes = (Array.isArray(data.boxes) ? data.boxes : [])
    .filter(b => Array.isArray(b) && b.length >= 4 && b.every(v => Number.isFinite(Number(v))))
    .slice(0, 4)
    .map(b => {
      const a = outToSrc(P1000(Math.min(b[0], b[2])), P1000(Math.min(b[1], b[3]))),
        c = outToSrc(P1000(Math.max(b[0], b[2])), P1000(Math.max(b[1], b[3])));
      return [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[0], c[0]), Math.max(a[1], c[1])];
    })
    .filter(b => b[2] - b[0] > 0.004 && b[3] - b[1] > 0.004);
  const fg = pts(data.inside),
    bg = pts(data.outside);
  // an outline, when given: its box bounds the growth and points well inside it seed it
  const poly = (Array.isArray(data.polygon) ? data.polygon : [])
    .filter(p => Array.isArray(p) && p.length >= 2 && p.every(v => Number.isFinite(Number(v))))
    .slice(0, 40)
    .map(p => outToSrc(P1000(p[0]), P1000(p[1])));
  if (poly.length >= 3) {
    const xs = poly.map(p => p[0]),
      ys = poly.map(p => p[1]),
      bx = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    if (bx[2] - bx[0] > 0.004 && bx[3] - bx[1] > 0.004 && boxes.length < 4) boxes.push(bx);
    const inside = (u, v) => {
      let c = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i],
          [xj, yj] = poly[j];
        if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi + 1e-9) + xi) c = !c;
      }
      return c;
    };
    for (let k = 0; k < 64 && fg.length < 12; k++) {
      const u = bx[0] + ((bx[2] - bx[0]) * ((k % 8) + 0.5)) / 8,
        v = bx[1] + ((bx[3] - bx[1]) * (Math.floor(k / 8) + 0.5)) / 8;
      if (
        inside(u, v) &&
        [
          [0.02, 0],
          [-0.02, 0],
          [0, 0.02],
          [0, -0.02],
        ].every(([du, dv]) => inside(u + du, v + dv))
      )
        fg.push([u, v]);
    }
  }
  if (!fg.length && !boxes.length) {
    say(AI() + '’s answer had no usable points.');
    return null;
  }
  const r = growRegion(S.cur, fg, bg, boxes);
  if (r.cover < 0.002) {
    say('The selection came out empty. Try describing it differently.');
    return null;
  }
  const label = typeof data.label === 'string' && data.label.trim() ? data.label.trim().slice(0, 32) : desc.slice(0, 32);
  const m = await placeGrown(r, label.charAt(0).toUpperCase() + label.slice(1));
  if (!m || !state.P.masks.includes(m)) {
    say('');
    return null;
  }
  say('Selected ' + label + ' (' + Math.round(r.cover * 100) + '% of the frame). Its sliders are below; paint or erase to refine.');
  __last.select = {
    desc,
    label,
    cover: r.cover,
    boxes: boxes.length,
    inside: fg.length,
    outside: bg.length,
    polygon: poly.length,
    refined: !!m.refined,
  };
  return m;
}

// ---- look from a reference photo --------------------------------------------------------------------
export function zoneStats(px, w, h) {
  const n = w * h,
    Ls = new Float32Array(n),
    As = new Float32Array(n),
    Bs = new Float32Array(n),
    Ys = new Float32Array(n);
  let C = 0;
  for (let i = 0; i < n; i++) {
    const r = toLin(px[i * 4] / 255),
      g = toLin(px[i * 4 + 1] / 255),
      b = toLin(px[i * 4 + 2] / 255),
      o = oklab(r, g, b);
    Ls[i] = o[0];
    As[i] = o[1];
    Bs[i] = o[2];
    C += Math.hypot(o[1], o[2]);
    Ys[i] = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255;
  }
  const ys = Float32Array.from(Ys).sort(),
    pc = q => ys[Math.min(n - 1, Math.floor(q * n))];
  const ls = Float32Array.from(Ls).sort(),
    t1 = ls[Math.floor(n / 3)],
    t2 = ls[Math.floor((2 * n) / 3)];
  const z = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < n; i++) {
    const k = Ls[i] < t1 ? 0 : Ls[i] < t2 ? 1 : 2;
    z[k][0] += As[i];
    z[k][1] += Bs[i];
    z[k][2]++;
  }
  const zones = z.map(v => [v[0] / Math.max(1, v[2]), v[1] / Math.max(1, v[2])]);
  // hue bands: mean hue and chroma of the clearly coloured pixels in each band
  const bands = HSL_HUES.map(() => ({ x: 0, y: 0, c: 0, n: 0 }));
  for (let i = 0; i < n; i++) {
    const c = Math.hypot(As[i], Bs[i]);
    if (c < 0.035) continue;
    const hd = ((Math.atan2(Bs[i], As[i]) * 180) / Math.PI + 360) % 360,
      wts = bandWeights(hd);
    let bi = 0;
    for (let k = 1; k < 8; k++) if (wts[k] > wts[bi]) bi = k;
    const b = bands[bi];
    b.x += As[i] / c;
    b.y += Bs[i] / c;
    b.c += c;
    b.n++;
  }
  // noise: residual against a 3x3 mean on flat areas
  let ns = 0,
    nn = 0;
  for (let y = 1; y < h - 1; y += 2)
    for (let x = 1; x < w - 1; x += 2) {
      const i = y * w + x;
      let m = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) m += Ys[i + dy * w + dx];
      m /= 9;
      const gx = Math.abs(Ys[i + 1] - Ys[i - 1]) + Math.abs(Ys[i + w] - Ys[i - w]);
      if (gx < 0.05) {
        ns += Math.abs(Ys[i] - m);
        nn++;
      }
    }
  // vignette: corners against the centre
  let cc = 0,
    cn = 0,
    ce = 0,
    cen = 0;
  for (let y = 0; y < h; y += 2)
    for (let x = 0; x < w; x += 2) {
      const dx = (x / w - 0.5) * 2,
        dy = (y / h - 0.5) * 2,
        r = Math.hypot(dx, dy);
      const v = Ys[y * w + x];
      if (r > 1.15) {
        cc += v;
        cn++;
      } else if (r < 0.5) {
        ce += v;
        cen++;
      }
    }
  return {
    pct: [0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99].map(pc),
    zones,
    chroma: C / n,
    bands: bands.map(b => (b.n > n * 0.015 ? { hue: ((Math.atan2(b.y, b.x) * 180) / Math.PI + 360) % 360, c: b.c / b.n } : null)),
    noise: nn ? ns / nn : 0,
    vig: cn && cen ? cc / cn / Math.max(0.02, ce / cen) : 1,
  };
}
export async function statsOfBlob(blob, long) {
  const b = await createImageBitmap(blob),
    c = smallCanvas(b, b.width, b.height, long || 320),
    x = ctx2d(c, { willReadFrequently: true });
  if (b.close) b.close();
  return { st: zoneStats(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height), canvas: c };
}
export async function applyReference(file, ui) {
  const say = t => {
    if (ui) ui(t);
  };
  if (!S.cur || (!S.cur.proxy && !S.cur.stats)) return null;
  let ref;
  try {
    ref = await statsOfBlob(file, 360);
  } catch (e) {
    say('That file could not be read as a photo.');
    return null;
  }
  const pr = S.cur.proxy;
  if (!pr) {
    say('Open the photo first.');
    return null;
  }
  const tgt = zoneStats(pr.px, pr.w, pr.h),
    d = lookTransfer(ref.st, tgt);
  const base = {};
  for (const k of DEVELOP_KEYS) base[k] = typeof DEF[k] === 'object' ? JSON.parse(JSON.stringify(DEF[k])) : DEF[k];
  cancelTweens();
  const t = sanitizeRecipe(Object.assign(base, d), state.P);
  for (const k of DEVELOP_KEYS) state.P[k] = typeof t[k] === 'object' ? JSON.parse(JSON.stringify(t[k])) : t[k];
  syncAll();
  invalidate(0);
  commit('Look from a reference');
  shimmer();
  __last.reference = { recipe: d };
  return { recipe: d, refCanvas: ref.canvas, ref: ref.st };
}
// Claude names and describes the look (or a plain fallback name without Claude)
async function nameLook(refCanvas, d) {
  const fallback = () => {
    const warm = d.grade.mid[1] > 6 && (d.grade.mid[0] < 110 || d.grade.mid[0] > 320),
      cool = d.grade.mid[1] > 6 && d.grade.mid[0] > 160 && d.grade.mid[0] < 290,
      faded = d.curve.rgb[0][1] > 0.05;
    return { name: (d.saturation === -100 ? 'Mono' : warm ? 'Warm' : cool ? 'Cool' : 'Matched') + (faded ? ' matte' : '') + ' look', description: '' };
  };
  if (!S.sample) return fallback();
  try {
    const blob = await blobOf(refCanvas, 0.85),
      sum = JSON.stringify({ tone_curve: d.curve.rgb, grading: d.grade, saturation: d.saturation, grain: d.grain, vignette: d.vignette });
    const r = await claudeJSON(
      'The attached image is a reference photo whose colour grade a person wants to save as a preset. The editor measured this grade from it: ' +
        sum +
        '.\nName the look like a colour grade (2 to 3 words, evocative, no brand names, no quotes) and describe it in one sentence of at most 18 words, about light and colour, not the subject.\nReply with only JSON: {"name": "...", "description": "..."}',
      { images: blob, tier: 'quick' },
    );
    const name = r && typeof r.name === 'string' ? r.name.replace(/["<>]/g, '').trim().slice(0, 32) : '';
    const desc = r && typeof r.description === 'string' ? r.description.trim().slice(0, 160) : '';
    return name ? { name, description: desc, byClaude: true } : fallback();
  } catch (e) {
    return Object.assign(fallback(), { err: clMsg(e) });
  }
}
export function pickFile(cb) {
  const i = el('input');
  i.type = 'file';
  i.accept = 'image/*';
  i.hidden = true;
  i.onchange = () => {
    const f = i.files && i.files[0];
    i.remove();
    if (f) cb(f);
  };
  appEl.appendChild(i);
  i.click();
}
export function openReference() {
  if (!S.cur) return;
  pickFile(async f => {
    const b = el('div', 'refd'),
      msg = el('p', 'note', 'Measuring the reference…'),
      row = el('div', 'refrow'),
      cvHost = el('div', 'refimg');
    const nm = el('input', 'tin');
    nm.maxLength = 32;
    nm.placeholder = 'Name this look';
    nm.id = 'ref-name';
    const desc = el('p', 'refdesc');
    b.append(row, msg, nm, desc);
    row.append(cvHost, el('div', 'refarrow', '→'), el('div', 'refme', 'your photo, now graded the same way'));
    const ft = el('div', 'ft'),
      save = el('button', 'btn pri', 'Save as preset');
    save.type = 'button';
    save.id = 'ref-save';
    save.disabled = true;
    const undoB = el('button', 'btn ln', 'Undo');
    undoB.type = 'button';
    ft.append(undoB, save);
    openDialog('Look from a reference', b, ft);
    const hi0 = curPhoto().hi,
      r = await applyReference(f, t => {
        msg.textContent = t;
      });
    if (!r) return;
    r.refCanvas.style.cssText = 'width:100%;height:auto;display:block;border-radius:4px';
    cvHost.appendChild(r.refCanvas);
    msg.textContent =
      'Tone curve, grading wheels, colour mixer, grain and vignette were measured from the reference and set here.' +
      (S.sample ? ' Asking ' + AI() + ' to name it… (the small reference image is sent; your photo is not)' : '');
    undoB.onclick = () => {
      goHist(hi0);
      closeDialog();
    };
    const n = await nameLook(r.refCanvas, r.recipe);
    nm.value = n.name;
    desc.textContent = n.description || '';
    save.disabled = false;
    msg.textContent =
      'Tone curve, grading wheels, colour mixer, grain and vignette were measured from the reference and set here.' +
      (n.byClaude ? ' Named by ' + AI() + '.' : n.err ? ' ' + n.err : '');
    save.onclick = () => {
      const d = recipeDiff(state.P);
      delete d.geo;
      delete d.masks;
      delete d.spots;
      delete d.frame;
      delete d.text;
      delete d.layers;
      delete d.bg;
      S.presets.push({ name: nm.value.trim() || n.name, P: d, group: 'From references', note: n.description || '' });
      store.set('presets', S.presets);
      renderPresets();
      closeDialog();
      toast('Saved: ' + (nm.value.trim() || n.name));
    };
  });
}

// ---- critique: two or three concrete suggestions, each a one-tap card ----------------------------------
export async function critique(host) {
  if (!S.sample || CL.busy) return;
  CL.busy = true;
  host.hidden = false;
  host.textContent = '';
  const st = el('div', 'crit-st', AI() + ' is looking…');
  const pv = el('div', 'crit-pv', sendNote(640));
  host.append(st, pv);
  const ctl = new AbortController();
  const stop = el('button', 'chip', 'Stop');
  stop.type = 'button';
  stop.onclick = () => ctl.abort();
  host.appendChild(stop);
  try {
    const blob = await renditionBlob(640);
    const data = await claudeJSON(
      'You are a picky photo editor giving notes on the attached photo as it is edited now. Current settings: ' +
        JSON.stringify(stateForClaude()) +
        '.\n' +
        'Give 2 or 3 concrete suggestions that would make it a better photograph, each one fixable with these sliders: ' +
        ADJ_DOC +
        ', plus look (one of ' +
        LOOKS.filter(l => !l.legacy)
          .map(l => l.id)
          .join(', ') +
        ').\n' +
        'Reply with only JSON: [{"title": "at most 5 words", "why": "one sentence about this photo", "change": {"slider": absolute value, ...}}]. Use 1 to 4 sliders per suggestion.',
      { images: blob, signal: ctl.signal },
    );
    const list = (Array.isArray(data) ? data : data && Array.isArray(data.suggestions) ? data.suggestions : []).slice(0, 3);
    host.textContent = '';
    if (!list.length) {
      host.appendChild(el('div', 'crit-st', AI() + ' had no suggestions this time.'));
    }
    list.forEach((s, i) => {
      const ch = sanitizeChange(s && s.change);
      const keys = Object.keys(ch);
      if (!keys.length) return;
      const c = el('button', 'crit');
      c.type = 'button';
      c.dataset.i = i;
      const t = el('b', null, String(s.title || 'Suggestion').slice(0, 48)),
        w = el('span', null, String(s.why || '').slice(0, 180)),
        k = el('i', null, keys.map(x => (NAMES[x] || x) + ' ' + fmtChange(x, ch[x])).join(', '));
      c.append(t, w, k);
      c.onclick = async () => {
        c.disabled = true;
        c.classList.add('done');
        const tw = {},
          lk = ch.look;
        for (const x of keys) if (x !== 'look') tw[x] = ch[x];
        if (lk) {
          state.P.look = lk;
          if (state.P.lookAmt < 30) state.P.lookAmt = 70;
          invalidate(1);
        }
        await tweenTo(tw, 520);
        syncAll();
        commit('Suggestion: ' + t.textContent);
        shimmer();
      };
      host.appendChild(c);
    });
    const x = el('button', 'chip', 'Close');
    x.type = 'button';
    x.onclick = () => {
      host.hidden = true;
    };
    host.appendChild(x);
    __last.critique = list;
  } catch (e) {
    host.textContent = '';
    host.appendChild(el('div', 'crit-st', clMsg(e)));
    const x = el('button', 'chip', 'Close');
    x.type = 'button';
    x.onclick = () => {
      host.hidden = true;
    };
    host.appendChild(x);
  }
  CL.busy = false;
}
function sanitizeChange(c) {
  const out = {};
  if (!c || typeof c !== 'object') return out;
  for (const k in c) {
    if (k === 'look') {
      if (LOOKS.some(l => l.id === c.look)) out.look = c.look;
      continue;
    }
    if (typeof DEF[k] !== 'number' || k === 'fxSeed') continue;
    const v = Number(c[k]);
    if (!Number.isFinite(v)) continue;
    const r = rangeOf(k);
    out[k] = clamp(v, r[0], r[1]);
  }
  return out;
}
const fmtChange = (k, v) => (k === 'look' ? lookById(v).name : fmtVal(k, v));

// ---- culling: the page measures sharpness and exposure, Claude judges moments and composition ------------
export const cullAvailable = () => !!S.sample;
export async function sharpExpo(img) {
  const blob = img.lib.thumb0;
  if (!blob) return { sharp: 0, expo: 0 };
  const b = await createImageBitmap(blob),
    c = smallCanvas(b, b.width, b.height, 320),
    x = ctx2d(c, { willReadFrequently: true }),
    w = c.width,
    h = c.height,
    d = x.getImageData(0, 0, w, h).data;
  if (b.close) b.close();
  const Y = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) Y[i] = (d[i * 4] * 0.2126 + d[i * 4 + 1] * 0.7152 + d[i * 4 + 2] * 0.0722) / 255;
  let s = 0,
    s2 = 0,
    n = 0,
    clip = 0,
    mean = 0;
  for (let y = 1; y < h - 1; y++)
    for (let xx = 1; xx < w - 1; xx++) {
      const i = y * w + xx,
        l = 4 * Y[i] - Y[i - 1] - Y[i + 1] - Y[i - w] - Y[i + w];
      s += l;
      s2 += l * l;
      n++;
    }
  for (let i = 0; i < w * h; i++) {
    mean += Y[i];
    if (Y[i] > 0.985 || Y[i] < 0.01) clip++;
  }
  const lapVar = s2 / n - (s / n) * (s / n);
  mean /= w * h;
  return { sharp: lapVar, expo: clamp(1 - Math.abs(mean - 0.46) * 2.2 - (clip / (w * h)) * 4, 0, 1) };
}
export async function cullDialog(list) {
  list = list.filter(img => img.lib && (img.lib.thumb || img.lib.thumb0)).slice(0, 12);
  const still = libStill(list);
  const b = el('div'),
    msg = el('p', 'note', 'Measuring sharpness and exposure here…'),
    out = el('div', 'cullist');
  b.append(msg, out);
  const ft = el('div', 'ft'),
    go = el('button', 'btn pri', 'Flag the suggested picks');
  go.type = 'button';
  go.id = 'cull-go';
  go.disabled = true;
  ft.appendChild(go);
  openDialog('Suggest picks', b, ft);
  const m = [];
  for (const img of list) m.push(await sharpExpo(img).catch(() => ({ sharp: 0, expo: 0 })));
  const smax = Math.max(1e-6, ...m.map(v => v.sharp));
  msg.textContent = 'Sending ' + list.length + ' tiny copies (256 px) to ' + AI() + ' to judge expression and composition. The originals stay on this device.';
  /** @type {any} */
  let judged = null;
  try {
    const blobs = [];
    for (const img of list) {
      const bm = await createImageBitmap(img.lib.thumb || img.lib.thumb0);
      const c = smallCanvas(bm, bm.width, bm.height, 256);
      if (bm.close) bm.close();
      blobs.push(await blobOf(c, 0.8));
    }
    /** @type {any} */
    let lim = null;
    try {
      lim = await S.sample.limits();
    } catch (e) {}
    const maxN = lim && lim.images ? lim.images.maxCount || 1 : 0;
    const nSend = Math.min(blobs.length, maxN);
    if (!nSend) throw { code: 'images_unavailable' };
    judged = await claudeJSON(
      'These ' +
        nSend +
        ' images are similar shots from one shoot, in order (image 1 is the first). Measured in the page (0..1, higher is better): ' +
        JSON.stringify(list.slice(0, nSend).map((img, i) => ({ image: i + 1, sharpness: +(m[i].sharp / smax).toFixed(2), exposure: +m[i].expo.toFixed(2) }))) +
        '.\n' +
        'Judge each for expression, moment and composition, as a photo editor culling. Reply with only JSON: [{"image": 1, "score": 0..10, "note": "at most 8 words"}] covering every image, then nothing else.',
      { images: blobs.slice(0, nSend) },
    );
  } catch (e) {
    msg.textContent = clMsg(e) + ' Ranking by the page’s own measurements only.';
  }
  const rows = list
    .map((img, i) => {
      const j = Array.isArray(judged) ? judged.find(x => x && Number(x.image) === i + 1) : null;
      const cs = j ? clamp(Number(j.score) / 10, 0, 1) : null;
      const tech = 0.5 * (m[i].sharp / smax) + 0.5 * m[i].expo;
      return { img, tech, cs, note: j && typeof j.note === 'string' ? j.note.slice(0, 80) : '', score: cs == null ? tech : 0.6 * cs + 0.4 * tech };
    })
    .sort((a, b) => b.score - a.score);
  const nPick = Math.max(1, Math.round(rows.length / 3));
  if (judged) msg.textContent = 'Ranked by ' + AI() + '’s judgement (60%) and the measured sharpness and exposure (40%). The top ' + nPick + ' are suggested.';
  rows.forEach((r, i) => {
    const row = el('div', 'cullr' + (i < nPick ? ' pick' : '')),
      im = el('img');
    im.alt = r.img.name;
    const u = thumbUrl(r.img);
    if (u) im.src = u;
    const tx = el('div');
    tx.append(
      el('b', null, r.img.name),
      el(
        'span',
        null,
        (r.note ? r.note + '  ·  ' : '') + 'sharp ' + Math.round(r.tech * 100) + (r.cs != null ? '  ·  ' + AI() + ' ' + Math.round(r.cs * 10) + '/10' : ''),
      ),
    );
    row.append(el('span', 'num', String(i + 1)), im, tx);
    out.appendChild(row);
  });
  go.disabled = false;
  go.onclick = () => {
    const now = new Set(still());
    rows.forEach((r, i) => {
      if (!now.has(r.img)) return;
      r.img.lib.flag = i < nPick ? 1 : r.img.lib.flag === 1 ? 0 : r.img.lib.flag;
      libSave(r.img);
      libTile(r.img);
    });
    libRefilter();
    closeDialog();
    if (now.size) toast('Flagged ' + rows.slice(0, nPick).filter(r => now.has(r.img)).length + ' as picks');
  };
  __last.cull = rows.map(r => ({ name: r.img.name, score: +r.score.toFixed(3), claude: r.cs }));
}

// ---- alt text and a caption, for export ------------------------------------------------------------------
export async function writeAlt(host, kit) {
  // alt text and a caption; as a post kit, also the best 4:5 crop
  if (!S.sample) return;
  host.textContent = '';
  host.hidden = false;
  const st = el('p', 'note', AI() + ' is writing… ' + sendNote(640));
  host.appendChild(st);
  const I = S.cur;
  try {
    const blob = await renditionBlob(640);
    const r = await claudeJSON(
      'Write for the attached photo: "alt": alt text for a screen reader (one sentence, at most 25 words, what is in the picture and its light, no "image of"), and "caption": a short social caption (at most 12 words, no hashtags, no emoji).' +
        (kit
          ? ' Also "crop": where the centre of the best 4:5 portrait crop for a feed post would be, as [x, y] from 0 to 1000 across and down the image.'
          : '') +
        '\nReply with only JSON: {"alt": "...", "caption": "..."' +
        (kit ? ', "crop": [500, 450]' : '') +
        '}',
      { images: blob, tier: 'quick' },
    );
    host.textContent = '';
    for (const [k, label] of [
      ['caption', 'Caption'],
      ['alt', 'Alt text'],
    ]) {
      const v = r && typeof r[k] === 'string' ? r[k].trim().slice(0, 300) : '';
      if (!v) continue;
      const row = el('div', 'altr'),
        ta = el('textarea', 'tin');
      ta.value = v;
      ta.rows = 2;
      ta.id = 'alt-' + k;
      ta.setAttribute('aria-label', label);
      const cp = el('button', 'chip', 'Copy');
      cp.type = 'button';
      cp.onclick = async () => {
        try {
          await navigator.clipboard.writeText(ta.value);
          cp.textContent = 'Copied';
        } catch (e) {
          ta.select();
          cp.textContent = 'Selected';
        }
      };
      const hd = el('div', 'altr-h');
      hd.append(el('span', null, label), cp);
      row.append(hd, ta);
      host.appendChild(row);
    }
    const c = r && Array.isArray(r.crop) && r.crop.length >= 2 ? r.crop.map(Number) : null;
    if (kit && c && c.every(Number.isFinite) && S.cur === I) {
      const b = el('button', 'chip');
      b.type = 'button';
      b.id = 'kit-crop';
      b.append(icon('crop'), el('span', null, 'Use ' + AI() + '’s 4:5 crop'));
      b.onclick = () => {
        const g = state.P.geo;
        g.aspect = '4:5';
        const m = maxCrop(I, g),
          cx = clamp(c[0] / 1000, 0, 1),
          cy = clamp(c[1] / 1000, 0, 1);
        g.crop = fitCrop(I, g, [clamp(cx - m[2] / 2, 0, 1 - m[2]), clamp(cy - m[3] / 2, 0, 1 - m[3]), m[2], m[3]]);
        syncAll();
        invalidate(0);
        commit(AI() + ': 4:5 crop');
        b.disabled = true;
        b.lastChild.textContent = 'Cropped to 4:5';
      };
      host.appendChild(b);
    }
    __last.alt = r;
  } catch (e) {
    st.textContent = clMsg(e);
  }
}
// ---- a preset name from the settings alone (quick tier, text only) ---------------------------------------
export async function suggestPresetName(inp) {
  if (!S.sample) return;
  const d = recipeDiff(state.P);
  delete d.geo;
  delete d.masks;
  delete d.spots;
  inp.placeholder = AI() + ' is naming it…';
  try {
    const r = await claudeJSON(
      'Name a photo editing preset with these settings (2 or 3 words, evocative, like a mood or a place, no quotes, no brand names): ' +
        JSON.stringify(d).slice(0, 3000) +
        '\nReply with only JSON: {"name": "..."}',
      { tier: 'quick' },
    );
    if (r && typeof r.name === 'string' && !inp.value) inp.value = r.name.replace(/["<>]/g, '').trim().slice(0, 32);
  } catch (e) {
    toast(clMsg(e));
  }
  inp.placeholder = 'Preset name';
}
// ---- looks Claude makes for this photo: the first cells of the strip, named after what is in it ----------
function claudeLookEntry(I, i, v) {
  const base = v.base && LOOKS.find(l => l.id === v.base && !l.mine && l.id !== 'none'),
    adj = {};
  if (v.values && typeof v.values === 'object')
    for (const k in v.values) {
      if (typeof DEF[k] !== 'number' || k === 'fxSeed' || k === 'lookAmt') continue;
      const n = Number(v.values[k]);
      if (!Number.isFinite(n)) continue;
      const r = rangeOf(k);
      adj[k] = clamp(n, r[0], r[1]);
    }
  const e = {
    id: 'cl-' + uid() + '-' + i,
    fam: 'For this photo',
    mine: true,
    name: String(v.name || 'Look ' + (i + 1))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 18),
    tag: String(v.why || '').slice(0, 90),
    mtx: I3,
    sat: 0,
  };
  if (base) for (const k of ['mtx', 'sat', 'mono', 'cm', 'cr', 'cg', 'cb', 'ts', 'th', 'hsl']) if (base[k] != null) e[k] = base[k];
  const fx = {},
    ad = {};
  for (const k in adj) (['grain', 'vignette', 'halation', 'bloom', 'glow', 'leak', 'dust', 'diffuse'].includes(k) ? fx : ad)[k] = adj[k];
  if (base && base.fx) for (const k in base.fx) if (!(k in fx)) fx[k] = base.fx[k];
  e.adj = ad;
  e.fx = fx;
  return e;
}
export function registerClaudeLooks(I) {
  for (const L of (I && I.claudeLooks) || []) if (!LOOKS.includes(L)) LOOKS.push(L);
}
export async function claudeLooks() {
  if (!S.sample || CL.busy || !S.cur) return;
  CL.busy = true;
  const I = S.cur,
    ctl = new AbortController();
  CL.lookCtl = ctl;
  const b = $('#chip-ideas') || $('#b-claude');
  b.classList.add('busy');
  endIntro();
  hideInvite(true);
  if (S.stool !== 'looks') setSTool('looks');
  cap(AI() + ' is looking at this photo…');
  try {
    const blob = await renditionBlob(640);
    const data = await claudeJSON(
      'You are the colourist inside ' +
        APP_NAME +
        ', a photo editor. The attached image is the photo as it is now. Make three looks for this particular photo, each named after something in it (two or three words, like "Harbour Dusk" or "Her Red Coat"), each clearly different in mood.\n' +
        'A look is a base look plus absolute slider values that finish it. Base looks: ' +
        LOOKS.filter(l => !l.legacy && !l.mine && l.id !== 'none')
          .map(l => l.id + ' (' + l.tag + ')')
          .join(', ') +
        '.\nSliders: ' +
        ADJ_DOC +
        '.\n' +
        'Keep skin natural. Reply with only JSON: {"looks":[{"name":"...","why":"one short sentence","base":"pacific","values":{"exposure":0.2,"temp":8}}, ... three in all]}',
      { images: blob, signal: ctl.signal },
    );
    const arr = (data && Array.isArray(data.looks) ? data.looks : Array.isArray(data) ? data : []).slice(0, 3).filter(v => v && typeof v === 'object');
    if (S.cur !== I) return;
    if (!arr.length) {
      cap(AI() + ' had no looks for this one.', null, true);
      return;
    }
    for (const L of I.claudeLooks || []) {
      const k = LOOKS.indexOf(L);
      if (k > 0 && state.P.look !== L.id) {
        LOOKS.splice(k, 1);
        dbDel('looks', L.id);
      }
    }
    const looks = (I.claudeLooks = arr.map((v, i) => claudeLookEntry(I, i, v)));
    registerClaudeLooks(I);
    persistPhotoLooks(I); // kept in IndexedDB with the photo
    __last.claudeLooks = looks.map(l => l.name);
    buildCells();
    for (const L of looks) state.thumbJobs.push({ kind: 'look', look: L.id });
    schedule();
    glideTo(1, false);
    cap('Three looks made for this photo', 'They are first in the strip. Tap one to try it.', true);
  } catch (e) {
    if (S.cur === I) cap(clMsg(e), null, true);
  } finally {
    CL.busy = false;
    b.classList.remove('busy');
  }
}

// ---- point and say: tap the photo, then ask ("this, but warmer"); the tapped thing becomes a mask Claude can edit ----
// a pointed mask that nothing was done with: no adjustment, and it does not make the photo transparent
const unused = m => !m.cut && !Object.values(m.adj).some(v => v);
export function armPoint() {
  if (!S.sample || !S.cur || !GL) return;
  S.pointArm = !S.pointArm;
  $('#ask-point').classList.toggle('on', S.pointArm);
  if (S.pointArm) hint(isPhone() ? 'Tap the part of the photo you mean' : 'Click the part of the photo you mean', 3000);
}
viewEl.addEventListener(
  'pointerdown',
  async e => {
    if (!S.pointArm || e.button || e.target.closest('#ask,#toolbar2,#b-claude,#ghosttip,#crit,#cap')) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    S.pointArm = false;
    $('#ask-point').classList.remove('on');
    const r0 = viewEl.getBoundingClientRect(),
      s = scr2src(e.clientX - r0.left, e.clientY - r0.top);
    if (s[0] < 0 || s[0] > 1 || s[1] < 0 || s[1] > 1) return;
    const I = S.cur,
      d = 0.03,
      fg = [s, [s[0] + d * 0.5, s[1]], [s[0] - d * 0.5, s[1]], [s[0], s[1] + d * 0.5], [s[0], s[1] - d * 0.5]];
    const g = growRegion(I, fg, [], []);
    if (!g || g.cover < 0.002) {
      toast('Could not find a clear shape there. Try the middle of it.');
      return;
    }
    const old = S.pointMask && state.P.masks.indexOf(S.pointMask);
    if (old >= 0 && maskGroupEnd(state.P.masks, old) === old + 1 && unused(S.pointMask)) {
      dropMask(old);
    }
    const m = await placeGrown(g, 'Where you pointed');
    if (!m || S.cur !== I || !state.P.masks.includes(m)) return;
    S.pointMask = m;
    cap('Got it. Now say what to do with it', 'For example: "this, but warmer" or "make it pop".', true);
    const ai = $('#ask-in');
    ai.placeholder = 'What should change there?';
    ai.focus();
  },
  true,
);
export function pointNote() {
  // for the prompt
  const m = S.pointMask,
    i = m ? state.P.masks.indexOf(m) : -1;
  if (i < 0) return '';
  return (
    '\nThe viewer pointed at something in the photo before asking. Mask index ' +
    i +
    ' ("Where you pointed") now covers it, with no adjustments yet. When the request says "this", "here" or "it", it means that thing: edit it with update_mask on index ' +
    i +
    ' rather than global sliders.\n'
  );
}
export function pointDone() {
  const m = S.pointMask;
  S.pointMask = null;
  $('#ask-in').placeholder = 'Ask ' + AI() + ' to retouch this photo';
  if (!m) return;
  const i = state.P.masks.indexOf(m);
  if (i >= 0 && maskGroupEnd(state.P.masks, i) === i + 1 && unused(m)) {
    dropMask(i);
    syncAll();
    invalidate(1);
  }
}
// ---- one gentle suggestion when nothing has happened for a while (rule-based: it never calls Claude by itself) ----
state.ghostT = 0;
export function ghostClear() {
  clearTimeout(state.ghostT);
  const g = $('#ghosttip');
  if (g) {
    g.hidden = true;
    g.classList.remove('out');
  }
  const d = /** @type {HTMLElement} */ (document.querySelector('#b-claude .gdot'));
  if (d) d.hidden = true;
}
// the suggestion sits on the Claude button: a small dot, and one line just above it that fades after 8 s
export function ghostArm() {
  ghostClear();
  if (!S.cur || appEl.dataset.mode !== 'simple') return;
  const I = S.cur;
  if (I.ghosted || I.kind === 'demo') return;
  state.ghostT = setTimeout(() => {
    if (
      S.cur !== I ||
      I.hi > 0 ||
      appEl.dataset.mode !== 'simple' ||
      S.stool !== 'looks' ||
      state.showBusy ||
      askIsBusy() ||
      S.claudeOpen ||
      !$('#invite').hidden ||
      document.hidden ||
      !I.stats
    )
      return;
    I.ghosted = true;
    const sc = sceneGuess(I.stats),
      id = sc.night ? 'neon' : sc.backlit ? 'pacific' : I.stats.chroma > 0.06 ? 'goldenhr' : 'verde',
      L = lookById(id);
    const g = $('#ghosttip'),
      d = /** @type {HTMLElement} */ (document.querySelector('#b-claude .gdot'));
    g.textContent = 'Try ' + L.name + ': ' + (sc.night ? 'made for night light' : sc.backlit ? 'soft on backlit skin' : 'suits this light');
    g.hidden = false;
    g.classList.remove('out');
    if (d) d.hidden = false;
    placeFix();
    g.onclick = e => {
      e.stopPropagation();
      ghostClear();
      const i = state.SL.looks.findIndex(x => x.id === id);
      if (i >= 0) glideTo(i, true);
    };
    setTimeout(() => {
      if (!g.hidden) {
        g.classList.add('out');
        setTimeout(() => {
          g.hidden = true;
          g.classList.remove('out');
        }, 300);
      }
    }, 8000);
  }, 10000);
}
