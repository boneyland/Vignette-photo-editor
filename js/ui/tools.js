// The editing tools offered to Claude (makeTools()), shared by the in-app Claude panel and agents (agentHooks.tools() in agent-hooks.js), with the helpers they use: vecState, vecFromTool, lineFrom and tweenMask. Moved out of vignette.js without changes.

import { MAXM } from '../core/constants.js';
import { clamp } from '../core/util.js';
import { S, state, curPhoto } from '../core/state.js';
import {
  ASPECTS,
  DEF,
  HSL_BANDS,
  LOOKS,
  MASK_ADJ,
  NAMES,
  cropInside,
  fitCrop,
  flipGeo,
  newAdj,
  newP,
  oklab,
  rangeOf,
  sanitizeMask,
  sanitizeRecipe,
  subjectMask,
  SCENERY,
  toLin,
  turnGeo,
} from '../core/model.js';
import { skyMask } from '../core/analysis.js';
import { checkArgs, cropRect, curvePoints, numberArg } from '../core/tool-args.js';
import { VL } from '../layers.js';
import { E, GL } from '../app/gl.js';
import {
  syncAll,
  invalidate,
  schedule,
  impulseReady,
  deblockSrc,
  hdrOpts,
  sourceFor,
  tweenTo,
  cancelTweens,
  settleAnims,
  settlers,
  queueThumb,
} from '../app/render.js';
import { commit, goHist, setP } from '../app/history.js';
import { histReady } from '../app/hist-store.js';
import { cutEdge, uncutEdge, dropMask, manualCrop, maxCrop } from './masks.js';
import { addVectorLayer, applyLayerPreset, removeLayer, selectionToLayer, setLayerMask } from './layers-panel.js';
import { BACKGROUND, duplicateLayer, layerMaskHead, moveLayer, renameLayer, textName } from '../app/layer-stack.js';
import { layerSee } from '../app/layer-tex.js';
import { stateForClaude, geoForClaude, photoState, ADJ_DOC, ADJ_MORE } from './claude.js';
import { P1000, outToSrc, placeGrown } from './assist.js';
import { growRegion } from '../core/region.js';
import { renderStrip } from './panels.js';
import { edited } from './photo-menu.js';

// the editor's own functions, offered to Claude. Every call is validated, animated and lands in History.
// a text or shape layer's drawing as the agent tools name it (sizes in the photo's 0..1 coordinates where they can be)
export function vecState(L) {
  if (L.kind === 'text')
    return {
      text: L.text,
      font: L.font,
      size: +(L.scale * 100).toFixed(2),
      color: L.color,
      align: L.align,
      letter_spacing: L.ls,
      line_height: L.lh,
      outline: L.outline || 'none',
      outline_width: L.outline ? L.outlineW : 0,
    };
  if (L.kind !== 'shape') return {};
  const A = S.cur ? S.cur.w / S.cur.h : 1,
    o = { shape: L.shape, fill: L.fill || 'none', stroke: L.stroke || 'none', stroke_width: +((L.strokeW * L.scale) / 100).toFixed(4) };
  if (L.shape === 'line') {
    const a = (L.rot * Math.PI) / 180,
      d = (L.w * L.scale) / 2,
      dx = (Math.cos(a) * d) / A,
      dy = Math.sin(a) * d;
    return Object.assign(o, { from: [+(L.x - dx).toFixed(4), +(L.y - dy).toFixed(4)], to: [+(L.x + dx).toFixed(4), +(L.y + dy).toFixed(4)] });
  }
  return Object.assign(o, { width: +((L.w * L.scale) / A).toFixed(4), height: +(L.h * L.scale).toFixed(4), corner_radius: L.radius });
}
// agent input -> a vector layer's own fields (as js/layers.js validates them); L: the layer being changed, if any
function vecFromTool(i, kind, L) {
  const A = curPhoto().w / curPhoto().h,
    o = { kind },
    col = v => (v === 'none' || v === '' || v === null ? '' : v),
    sc = L ? L.scale : 1;
  if (kind === 'text') {
    if (i.text != null) o.text = String(i.text);
    if (i.font != null) {
      if (!VL.FONTS.some(f => f[0] === i.font)) throw new Error('unknown font; use one of ' + VL.FONTS.map(f => f[0]).join(', '));
      o.font = i.font;
    }
    if (i.color != null) o.color = i.color;
    if (i.align != null) o.align = i.align;
    if (i.letter_spacing != null) o.ls = i.letter_spacing;
    if (i.line_height != null) o.lh = i.line_height;
    if (i.outline != null) {
      o.outline = col(i.outline);
      if (o.outline && !(L && L.outlineW) && i.outline_width == null) o.outlineW = 6;
    }
    if (i.outline_width != null) o.outlineW = i.outline_width;
    for (const k of ['color', 'outline'])
      if (o[k] && !/^#[0-9a-f]{6}$/i.test(o[k])) throw new Error(k + ' must be "#rrggbb"' + (k === 'outline' ? ' or "none"' : ''));
    return o;
  }
  if (i.shape != null) {
    if (!VL.SHAPES.some(x => x[0] === i.shape)) throw new Error('unknown shape; use rect, ellipse or line');
    o.shape = i.shape;
  }
  if (i.fill != null) o.fill = col(i.fill);
  if (i.stroke != null) o.stroke = col(i.stroke);
  for (const k of ['fill', 'stroke']) if (o[k] && !/^#[0-9a-f]{6}$/i.test(o[k])) throw new Error(k + ' must be "#rrggbb" or "none"');
  if (i.stroke_width != null) o.strokeW = (Number(i.stroke_width) * 100) / sc;
  if (i.corner_radius != null) o.radius = i.corner_radius;
  if (i.width != null) o.w = (Number(i.width) * A) / sc;
  if (i.height != null) o.h = Number(i.height) / sc;
  return o;
}
// a line from a to b (0..1 photo coordinates): its centre, length (photo heights) and angle
function lineFrom(a, b) {
  const num = (v, lo, hi, d) => {
      v = Number(v);
      return Number.isFinite(v) ? clamp(v, lo, hi) : d;
    },
    A = curPhoto().w / curPhoto().h,
    P0 = [num(a[0], -1, 2, 0.3), num(a[1], -1, 2, 0.5)],
    P1 = [num(b[0], -1, 2, 0.7), num(b[1], -1, 2, 0.5)];
  return {
    x: (P0[0] + P1[0]) / 2,
    y: (P0[1] + P1[1]) / 2,
    w: Math.max(0.002, Math.hypot((P1[0] - P0[0]) * A, P1[1] - P0[1])),
    rot: (Math.atan2(P1[1] - P0[1], (P1[0] - P0[0]) * A) * 180) / Math.PI,
  };
}
// a point or a size in an inputSchema
const PAIR = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 };
const POINTS = { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2 } };
// a zone of the colour grading
const ZONE = { type: 'object', properties: { hue: { type: 'number' }, saturation: { type: 'number' }, luminance: { type: 'number' } } };
const MASK_ADJ_DOC =
  'exposure (-4..4), contrast, highlights, shadows, whites, blacks, temp, tint, hue, saturation, texture, clarity, dehaze, sharpen (all -100..100), noise (0..100 local noise reduction), moire (0..100 local colour moiré removal: paint it over the fabric or screen that shows it), blur (0..100 lens blur: on type subject with invert true it blurs the background)';
/** who: the History label's prefix, the name of the AI in the panel (agents keep the default) */
export function makeTools(log, who = 'Claude') {
  let chain = Promise.resolve();
  const q = fn => (input, ctx) => {
    const run = chain.then(async () => {
      if (ctx && ctx.signal && ctx.signal.aborted) throw new Error('stopped');
      return fn(input || {});
    });
    chain = run.catch(() => {});
    return run;
  };
  // A step belongs to the photo it began on. It commits there before anything it waits for can open another one, or in the
  // tween's own callback, which a photo switch runs first; after a wait, stay() ends it when another photo is open.
  const stay = (img, what) => {
    if (S.cur !== img)
      throw new Error(
        'another photo was opened meanwhile: ' +
          (what || 'this step was applied to "' + (img ? img.name : '') + '"') +
          ', and the photo open now was not changed',
      );
  };
  // waits for a mask's or a slider's animation, which is given a callback that commits; one that never landed was cancelled
  const landing = async (img, run) => {
    let landed = false;
    await run(() => (landed = true));
    if (!landed) throw new Error('the step was stopped: the edits were undone, reset or replaced meanwhile');
    stay(img);
  };
  const done = async (label, target, ms) => {
    log(label);
    const land = () => {
      syncAll();
      invalidate(0);
      commit(who + ': ' + label);
    };
    if (!target) return land();
    await landing(S.cur, ok =>
      tweenTo(target, ms || 520, () => {
        ok();
        land();
      }),
    );
  };
  // a source clean-up, whose settings are in the recipe already: committed at once, drawn when the cleaned source is ready
  const doneReady = async label => {
    const img = S.cur;
    log(label);
    syncAll();
    commit(who + ': ' + label);
    const r = await impulseReady(img, state.P);
    queueThumb(img); // the one commit() asked for may have been drawn from the source as it was
    stay(img);
    invalidate(0);
    return r;
  };
  // a pause before something that writes: a photo switch or a hidden tab ends it, and then() runs at once, on the photo it is for
  const pause = (ms, then) =>
    /** @type {Promise<void>} */ (
      new Promise((res, rej) => {
        let timer = 0;
        const end = cut => {
          settlers.delete(settle);
          clearTimeout(timer);
          new Promise(r => r(then(cut))).then(res, rej); // an error thrown at once rejects too
        };
        const settle = () => end(true);
        if (still()) return end(true);
        settlers.add(settle);
        timer = window.setTimeout(end, ms, false);
      })
    );
  // update_layer on the Background: unlocks it, or with remove takes its settings off and locks it
  const photoItself = async i => {
    const takes = ['index', 'visible', 'opacity', 'exposure', 'contrast', 'saturation', 'remove'],
      other = Object.keys(i).filter(k => i[k] != null && !takes.includes(k));
    if (other.length) throw new Error('the photo itself takes only ' + takes.slice(1).join(', ') + '; not ' + other.join(', '));
    if (!GL) throw new Error('this needs WebGL2');
    if (i.remove) {
      state.P.bg = null;
      S.layerSel = BACKGROUND;
      await done('Background reset');
      return { applied: 'locked' };
    }
    const b = state.P.bg || VL.PHOTO;
    state.P.bg = VL.photo({
      on: typeof i.visible === 'boolean' ? i.visible : b.on,
      opacity: num(i.opacity, 0, 100, b.opacity),
      exposure: num(i.exposure, -3, 3, b.exposure),
      contrast: num(i.contrast, -100, 100, b.contrast),
      saturation: num(i.saturation, -100, 100, b.saturation),
    });
    S.layerSel = BACKGROUND;
    await done('Background');
    return { applied: photoState() };
  };
  // a new layer's result, after a moment to see it: read first, as another photo may be open afterwards
  const shownLayer = async L => {
    const img = S.cur,
      applied = stateForClaude().layers.find(l => l.index === state.P.layers.indexOf(L));
    await new Promise(r => setTimeout(r, still() ? 0 : 450));
    stay(img);
    return { applied };
  };
  const adjIn = (src, lim) => {
    const out = {};
    for (const k in src) {
      if (!Object.hasOwn(lim, k)) continue;
      const v = Number(src[k]);
      if (!Number.isFinite(v)) continue;
      out[k] = clamp(v, lim[k][0], lim[k][1]);
    }
    return out;
  };
  // the names that are no slider, for the agent to hear of
  const strays = (src, lim) => {
    const ignored = Object.keys(src || {}).filter(k => !Object.hasOwn(lim, k));
    return ignored.length ? { ignored } : {};
  };
  const scal = {};
  for (const k in DEF) if (typeof DEF[k] === 'number') scal[k] = rangeOf(k);
  const madj = {};
  MASK_ADJ.forEach(k => {
    madj[k] = k === 'exposure' ? [-4, 4] : k === 'moire' || k === 'noise' || k === 'blur' ? [0, 100] : [-100, 100];
  });
  const num = (v, lo, hi, d) => {
    v = Number(v);
    return Number.isFinite(v) ? clamp(v, lo, hi) : d;
  };
  const short = o =>
    Object.entries(o)
      .slice(0, 5)
      .map(([k, v]) => (NAMES[k] || k) + ' ' + (v > 0 ? '+' : '') + (Math.abs(v) < 10 && v % 1 ? v.toFixed(2) : Math.round(v)))
      .join(', ') + (Object.keys(o).length > 5 ? ' …' : '');
  // undo and redo: dir -1 or 1. A slider still moving lands first, as its own step
  const travel = async (steps, dir) => {
    const img = curPhoto(),
      what = dir < 0 ? 'undo' : 'redo';
    if (steps != null && steps < 1) throw new Error('steps must be 1 or more');
    await histReady(img); // a library photo's steps from earlier visits
    stay(img, 'nothing was changed');
    settleAnims();
    const have = dir < 0 ? img.hi : img.hist.length - 1 - img.hi,
      n = Math.min(steps ?? 1, have);
    if (!n) throw new Error('nothing to ' + what);
    const to = img.hi + dir * n,
      labels = (dir < 0 ? img.hist.slice(to + 1, img.hi + 1).reverse() : img.hist.slice(img.hi + 1, to + 1)).map(h => h.label);
    log((dir < 0 ? 'Undo: ' : 'Redo: ') + labels[0] + (n > 1 ? ' and ' + (n - 1) + ' more' : ''));
    goHist(to);
    await impulseReady(img, state.P); // so that the next look at the photo shows its clean-up
    stay(img);
    invalidate(0);
    return { [dir < 0 ? 'undone' : 'redone']: labels, undo_steps_left: img.hi, redo_steps_left: img.hist.length - 1 - img.hi };
  };
  /** @type {{ name: string, description: string, inputSchema: any, alias?: (i: any) => any, execute: (input: any, ctx?: any) => Promise<any> }[]} */
  const tools = [
    {
      name: 'get_photo_state',
      description:
        'Returns the current settings, the framing (crop, straightening with positive as anticlockwise, turns, then the flips made after them, perspective), the masks with their place, amount and how they combine, the layers, and tonal statistics of the rendered result (luminance percentiles, mean colour, clipping). Use it to check your work after changes.',
      inputSchema: { type: 'object', properties: {} },
      execute: q(async () => {
        await new Promise(r => setTimeout(r, 260));
        return stateForClaude();
      }),
    },
    {
      name: 'set_adjustments',
      description:
        'Sets global sliders. Pass only the ones you want to change, as absolute values. Returns the values applied. Sliders: ' +
        ADJ_DOC +
        '. Finer controls and effects: ' +
        ADJ_MORE +
        '.',
      inputSchema: {
        type: 'object',
        properties: { values: { type: 'object', description: 'slider name to number', additionalProperties: { type: 'number' } } },
        required: ['values'],
      },
      alias: i => (i.values == null ? { values: i } : i), // the sliders themselves, without values around them
      execute: q(async i => {
        const v = adjIn(i.values, scal),
          no = strays(i.values, scal);
        if (!Object.keys(v).length) throw new Error(no.ignored ? 'no known slider names in values: ' + no.ignored.join(', ') : 'values has no slider values');
        await done(short(v), v);
        return { applied: v, ...no };
      }),
    },
    {
      name: 'remove_impulse_noise',
      description:
        'Removes impulse noise: salt-and-pepper specks, dead or hot pixels, isolated random-valued pixels. Each pixel is compared with the median and median absolute deviation (MAD) of its window and only outliers are replaced, by the median of their clean neighbours, so detail elsewhere is untouched. strength 0..100 (0 turns it off; 50 is a sound start; higher catches fainter specks but may take fine points like stars), window 3 (default, keeps finer detail) or 5 (denser noise). Returns how many pixels were restored.',
      inputSchema: { type: 'object', properties: { strength: { type: 'number' }, window: { type: 'number', enum: [3, 5] } }, required: ['strength'] },
      execute: q(async i => {
        const s = num(i.strength, 0, 100, 50),
          win = i.window ?? state.P.impulseWin;
        state.P.impulse = Math.round(s);
        state.P.impulseWin = win;
        const r = await doneReady(s > 0 ? 'Impulse noise ' + state.P.impulse + ', ' + win + '×' + win : 'Impulse noise off');
        if (!(s > 0)) return { applied: { strength: 0 } };
        if (!r)
          return {
            applied: { strength: state.P.impulse, window: win },
            note: GL ? 'set; this photo (camera RAW, float source) is not cleaned by this tool' : 'needs WebGL2',
          };
        return {
          applied: { strength: state.P.impulse, window: win },
          pixels_restored: r.n,
          percent_of_pixels: +((r.n / (r.w * r.h)) * 100).toFixed(3),
          size: [r.w, r.h],
          ms: r.ms,
        };
      }),
    },
    {
      name: 'remove_moire',
      description:
        'Removes colour moiré: rainbow bands, waves and blotches of false colour where a fine pattern (fabric, a screen, a fence, feathers) beats against the sensor. Colour is refitted to follow lightness, so colour that swings without a matching change in lightness is replaced; lightness and detail are untouched. strength 0..100 (0 turns it off; 40 to 60 suits most moiré; high values also flatten fine colour texture). Moiré is usually local: for one area, add a mask (add_mask or select_region) with adjustments { moire: 80 } instead, which works at full strength inside the mask.',
      inputSchema: { type: 'object', properties: { strength: { type: 'number' } }, required: ['strength'] },
      execute: q(async i => {
        const s = Math.round(num(i.strength, 0, 100, 50));
        await done(s > 0 ? 'Moiré ' + s : 'Moiré off', { moire: s });
        return { applied: { strength: s }, note: s > 0 ? 'check with get_preview, zoomed into the patterned area (crop or a large long_edge)' : undefined };
      }),
    },
    {
      name: 'remove_banding',
      description:
        'Removes gradient banding (posterisation): the visible steps of colour or brightness in smooth gradients such as skies, walls, studio backdrops and vignettes, left by 8-bit JPEGs, heavy compression or strong edits. Each pixel in a smooth place takes the mean of point pairs mirrored around it, which follows a ramp exactly, so the steps become a smooth ramp; edges, wires, texture and noise are left alone. strength 0..100 (0 turns it off; 40 to 60 suits most skies; higher reaches wider and accepts steps of several levels). Not for fine horizontal or vertical sensor lines: that is remove_stripe_noise.',
      inputSchema: { type: 'object', properties: { strength: { type: 'number' } }, required: ['strength'] },
      execute: q(async i => {
        const s = Math.round(num(i.strength, 0, 100, 50));
        await done(s > 0 ? 'Gradient debanding ' + s : 'Gradient debanding off', { deband: s });
        return { applied: { strength: s }, note: GL ? (s > 0 ? 'check with get_preview' : undefined) : 'needs WebGL2' };
      }),
    },
    {
      name: 'remove_stripe_noise',
      description:
        'Removes stripe and banding noise: fine horizontal and/or vertical lines (fixed-pattern noise) that show in dark, high-ISO or long-exposure shots once they are brightened. Each row (or column) offset is estimated robustly from the pixels beside it, ignoring edges and texture, then subtracted; the estimate is shrunk by its own uncertainty, so a clean photo is left as it is. strength 0..100 (0 turns it off; 50 is a sound start; higher accepts stronger lines and more textured areas as evidence), direction both (default), rows (horizontal lines) or columns (vertical lines). Returns the offsets found, in 8-bit levels.',
      inputSchema: {
        type: 'object',
        properties: { strength: { type: 'number' }, direction: { type: 'string', enum: ['both', 'rows', 'columns'] } },
        required: ['strength'],
      },
      execute: q(async i => {
        const s = Math.round(num(i.strength, 0, 100, 50)),
          dir = i.direction === 'rows' ? 1 : i.direction === 'columns' ? 2 : i.direction === 'both' ? 0 : state.P.stripeDir;
        state.P.stripes = s;
        state.P.stripeDir = dir;
        const dname = ['both', 'rows', 'columns'][dir];
        await doneReady(s > 0 ? 'Stripes ' + s + ', ' + dname : 'Stripes off');
        if (!(s > 0)) return { applied: { strength: 0 } };
        deblockSrc(S.cur, state.P);
        const st = curPhoto().stp;
        if (!st || !st.out.stats)
          return { applied: { strength: s, direction: dname }, note: GL ? 'set; needs float render targets, which this browser lacks' : 'needs WebGL2' };
        return Object.assign({ applied: { strength: s, direction: dname }, size: [st.out.w, st.out.h], ms: st.ms }, st.out.stats);
      }),
    },
    {
      name: 'apply_hdr_look',
      description:
        'Gives one photo an HDR look: local tone mapping with the fast local Laplacian filter, which compresses the range between large bright and dark areas (a bright sky and a shaded foreground) while keeping, or boosting, the detail inside each, without the halos of a plain local contrast boost. Use it for a single exposure with blown-looking highlights and blocked shadows. strength 0..100 (0 turns it off; 40 is natural, 65 the one-click look, 90 strong); detail -100..100 (positive boosts fine detail, negative smooths it); brightness, contrast and colour -100..100 are S-curves applied after the mapping (brightness lifts the midtones, contrast steepens the middle of the tonal range, colour sets how much colour the remapped tones keep). Omitted values keep their current setting. Returns the values applied and how long the mapping took.',
      inputSchema: {
        type: 'object',
        properties: {
          strength: { type: 'number' },
          detail: { type: 'number' },
          brightness: { type: 'number' },
          contrast: { type: 'number' },
          colour: { type: 'number' },
        },
        required: ['strength'],
      },
      alias: i => (i.colour == null ? { ...i, colour: i.color } : i),
      execute: q(async i => {
        const v = {
          hdr: Math.round(num(i.strength, 0, 100, 65)),
          hdrDetail: Math.round(num(i.detail, -100, 100, state.P.hdrDetail)),
          hdrBright: Math.round(num(i.brightness, -100, 100, state.P.hdrBright)),
          hdrContrast: Math.round(num(i.contrast, -100, 100, state.P.hdrContrast)),
          hdrColor: Math.round(num(i.colour, -100, 100, state.P.hdrColor)),
        };
        Object.assign(state.P, v); // a source pass, made once per setting: set at once, not tweened
        await doneReady(v.hdr > 0 ? 'HDR look ' + v.hdr : 'HDR look off'); // map the cleaned source, not the one it replaces
        const out = GL && E.float && S.cur && hdrOpts(state.P) ? sourceFor(S.cur, state.P) : null;
        const applied = { strength: v.hdr, detail: v.hdrDetail, brightness: v.hdrBright, contrast: v.hdrContrast, colour: v.hdrColor };
        if (!out || !S.cur || !S.cur.tmo || out !== S.cur.tmo.out || !out.stats)
          return { applied, note: v.hdr > 0 ? (GL ? 'set; needs float render targets, which this browser lacks' : 'needs WebGL2') : undefined };
        return { applied, size: [out.w, out.h], pyramid_levels: out.stats.levels, ms: out.stats.ms, note: 'check with get_preview' };
      }),
    },
    {
      name: 'remove_halftone',
      description:
        'Descreens a scan of a printed picture (a magazine, book or newspaper page, a printed photo cut from one): removes the halftone dot screen and the moiré it makes. The screen is found from the regular peaks it leaves in the frequency domain, and only those (and, above the screen frequency, where a halftone holds no picture, a smooth roll-off) are removed, only where the screen is, so type, line art and the rest of the page stay sharp. A scan made smaller after scanning folds the screen back as a coarser moiré; that is found and reduced too, though less completely (most where a plain resize kept every dot edge). A photo print, a screen grab or an ordinary photo has no screen and is left as it is. strength 0..100 (0 turns it off; 60 suits most scans; higher removes more of the dots, lower keeps more fine texture). Returns whether a screen was found, its pitch in pixels and whether the pixels undersample it (then the pitch is where it folds to). Auto turns it on when it finds a screen.',
      inputSchema: { type: 'object', properties: { strength: { type: 'number' } }, required: ['strength'] },
      execute: q(async i => {
        const s = Math.round(num(i.strength, 0, 100, 60));
        state.P.descreen = s;
        const r = await doneReady(s > 0 ? 'Descreen ' + s : 'Descreen off');
        if (!(s > 0)) return { applied: { strength: 0 } };
        if (!r || !r.ds)
          return { applied: { strength: s }, note: GL ? 'set; this photo (camera RAW, float source) is not descreened by this tool' : 'needs WebGL2' };
        if (r.ds.none) return { applied: { strength: s }, screen_found: false, note: 'no halftone screen found in this photo, so nothing was changed' };
        return {
          applied: { strength: s },
          screen_found: true,
          screen_pitch_px: r.ds.pitch,
          undersampled: r.ds.pitch < 2.6,
          screens: r.ds.screens,
          tiles_changed: r.ds.tiles,
          size: [r.w, r.h],
          ms: r.ds.ms,
          note: 'check with get_preview, zoomed into a picture on the page (crop or a large long_edge)',
        };
      }),
    },
    {
      name: 'set_tone_curve',
      description:
        'Sets the tone curve for one channel as 2 to 8 points [input, output], each 0..1, input ascending. channel is rgb, r, g or b. A matte look lifts the first point, e.g. [[0,0.08],[0.5,0.5],[1,0.96]].',
      inputSchema: {
        type: 'object',
        properties: {
          channel: { type: 'string', enum: ['rgb', 'r', 'g', 'b'] },
          points: { type: 'array', items: PAIR, minItems: 2, maxItems: 8 },
        },
        required: ['channel', 'points'],
      },
      execute: q(async i => {
        const ch = i.channel,
          t = sanitizeRecipe({ curve: { [ch]: curvePoints(i.points) } });
        state.P.curve[ch] = t.curve[ch];
        S.curveCh = ch;
        await done('Tone curve ' + ch.toUpperCase());
        return { applied: state.P.curve[ch] };
      }),
    },
    {
      name: 'set_color_mixer',
      description:
        'Adjusts one colour band: hue shift, saturation and luminance, each -100..100. band is one of red, orange, yellow, green, aqua, blue, purple, magenta. Skin lives mostly in orange.',
      inputSchema: {
        type: 'object',
        properties: { band: { type: 'string' }, hue: { type: 'number' }, saturation: { type: 'number' }, luminance: { type: 'number' } },
        required: ['band'],
      },
      execute: q(async i => {
        const bi = HSL_BANDS.findIndex(b => b.toLowerCase() === String(i.band).toLowerCase());
        if (bi < 0) throw new Error('unknown band');
        const cur = state.P.hsl[bi],
          v = [num(i.hue, -100, 100, cur[0]), num(i.saturation, -100, 100, cur[1]), num(i.luminance, -100, 100, cur[2])];
        const hs = state.P.hsl.map(b => b.slice());
        hs[bi] = v;
        await done(HSL_BANDS[bi] + ' H' + Math.round(v[0]) + ' S' + Math.round(v[1]) + ' L' + Math.round(v[2]), { hsl: hs });
        return { applied: v };
      }),
    },
    {
      name: 'set_color_grading',
      description:
        'Tints the shadows, midtones and highlights. Each zone takes hue (degrees: 30 red, 60 orange, 100 yellow, 142 green, 196 aqua, 256 blue, 304 purple, 340 magenta), saturation 0..100 (20 is already clear) and luminance -100..100. blending 0..100, balance -100..100.',
      inputSchema: {
        type: 'object',
        properties: {
          shadows: ZONE,
          midtones: ZONE,
          highlights: ZONE,
          blending: { type: 'number' },
          balance: { type: 'number' },
        },
      },
      execute: q(async i => {
        const g = JSON.parse(JSON.stringify(state.P.grade));
        for (const [a, z] of [
          ['shadows', 'sh'],
          ['midtones', 'mid'],
          ['highlights', 'hi'],
        ])
          if (i[a] && typeof i[a] === 'object')
            g[z] = [((num(i[a].hue, -720, 720, g[z][0]) % 360) + 360) % 360, num(i[a].saturation, 0, 100, g[z][1]), num(i[a].luminance, -100, 100, g[z][2])];
        g.blend = num(i.blending, 0, 100, g.blend);
        g.balance = num(i.balance, -100, 100, g.balance);
        await done('Colour grading', { grade: g });
        return { applied: g };
      }),
    },
    {
      name: 'apply_look',
      description:
        'Applies a look (a recipe plus colour response) at a strength 0..100. Looks: ' +
        LOOKS.filter(l => !l.legacy)
          .map(l => l.id + (l.tag ? ' (' + l.tag + ')' : ''))
          .join(', ') +
        '.',
      inputSchema: { type: 'object', properties: { look: { type: 'string' }, strength: { type: 'number' } }, required: ['look'] },
      execute: q(async i => {
        const L = LOOKS.find(l => l.id === String(i.look).toLowerCase() || l.name.toLowerCase() === String(i.look).toLowerCase());
        if (!L)
          throw new Error(
            'unknown look; use one of ' +
              LOOKS.filter(l => !l.legacy)
                .map(l => l.id)
                .join(', '),
          );
        state.P.look = L.id;
        const a = num(i.strength, 0, 100, 100);
        await done('Look ' + L.name + ' ' + Math.round(a) + '%', { lookAmt: a });
        return { applied: { look: L.id, strength: a } };
      }),
    },
    {
      name: 'add_mask',
      description:
        'Adds a local mask with its own adjustments and returns its index and how much of the frame it covers. type: sky, subject (both computed from the photo), linear (from: [x,y] full effect, to: [x,y] no effect, in 0..1 image coordinates with y down), radial (center [x,y], radius [rx,ry] as fractions of image height, feather 0..100), luminance (range_from, range_to 0..100), color (color "#rrggbb", tolerance 1..100). invert flips it. adjustments: ' +
        MASK_ADJ_DOC +
        '. make_transparent: true erases the photo to transparency where the mask selects it: background removal is type subject with invert true, and sky replacement is type sky plus a layer (add_layer) with blend behind, which shows only where the picture is transparent. A PNG, WebP or TIFF export keeps the transparency, a JPEG puts it on white.',
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['sky', 'subject', 'linear', 'radial', 'luminance', 'color'] },
          name: { type: 'string' },
          from: PAIR,
          to: PAIR,
          center: PAIR,
          radius: PAIR,
          feather: { type: 'number' },
          range_from: { type: 'number' },
          range_to: { type: 'number' },
          color: { type: 'string' },
          tolerance: { type: 'number' },
          invert: { type: 'boolean' },
          make_transparent: { type: 'boolean' },
          adjustments: { type: 'object', additionalProperties: { type: 'number' } },
        },
        required: ['type'],
      },
      alias: i => ({ ...i, type: { lum: 'luminance', colour: 'color' }[i.type] || i.type }),
      execute: q(async i => {
        if (!GL) throw new Error('masks are unavailable in this browser');
        if (state.P.masks.length >= MAXM) throw new Error('this photo already has ' + MAXM + ' masks; update or remove one');
        const type = i.type === 'luminance' ? 'lum' : i.type;
        const spec = {
          type,
          name: i.name,
          invert: !!i.invert,
          p0: i.from,
          p1: i.to,
          c: i.center,
          r: i.radius,
          feather: i.feather,
          lo: i.range_from,
          hi: i.range_to,
          tol: i.tolerance,
          cut: i.make_transparent,
          adj: adjIn(i.adjustments || {}, madj),
        };
        if (type === 'color') {
          const m = /^#?([0-9a-f]{6})$/i.exec(String(i.color || ''));
          if (!m) throw new Error('color must be "#rrggbb"');
          const n = parseInt(m[1], 16);
          spec.lab = oklab(toLin((n >> 16) / 255), toLin(((n >> 8) & 255) / 255), toLin((n & 255) / 255));
        }
        const m = sanitizeMask(spec);
        /** @type {number | null} */
        let cover = null,
          scenery = false;
        if (type === 'sky' || type === 'subject') {
          const r = type === 'sky' ? skyMask(S.cur) : subjectMask(S.cur);
          if (r.cover < 0.01) throw new Error('no ' + type + ' found in this photo');
          m.raster = r.raster;
          if (m.cut) cutEdge(m);
          cover = Math.round(r.cover * 100);
          scenery = 'scenery' in r && !!r.scenery;
        }
        const adj = m.adj;
        m.adj = newAdj();
        state.P.masks.push(m);
        S.sel = state.P.masks.length - 1;
        syncAll();
        invalidate(1);
        log('Mask: ' + m.name);
        await landing(S.cur, ok =>
          pause(450, cut => {
            if (!state.P.masks.includes(m)) return; // undone during the pause
            cancelTweens(true);
            return tweenMask(m, { ...adj }, cut ? 0 : 520, () => {
              ok();
              commit(who + ': mask ' + m.name);
            });
          }),
        );
        return {
          index: state.P.masks.indexOf(m),
          coverage_percent: cover,
          applied: adj,
          ...strays(i.adjustments, madj),
          ...(m.cut ? { make_transparent: true } : {}),
          ...(scenery ? { note: SCENERY + ' Check it with get_preview; select_region can pick one thing.' } : {}),
        };
      }),
    },
    {
      name: 'select_region',
      description:
        'Selects one thing you can see in the photo (a person, the red car, a lamp) as a mask with its own adjustments: you give where it is, the page grows an edge-aware selection from your points. name: a word or two for it. Coordinates are 0..1000 across the width and down the height of the image you were shown, origin top-left. boxes: tight boxes around it [[x0,y0,x1,y1]]; inside: 3 to 8 points on it; outside: 2 to 6 points just beside it. adjustments: same names as add_mask. Returns the coverage.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          boxes: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 4 } },
          inside: POINTS,
          outside: POINTS,
          adjustments: { type: 'object', additionalProperties: { type: 'number' } },
        },
      },
      execute: q(async i => {
        if (!GL) throw new Error('masks are unavailable in this browser');
        if (state.P.masks.length >= MAXM) throw new Error('this photo already has ' + MAXM + ' masks');
        const pts = a =>
          (Array.isArray(a) ? a : [])
            .filter(p => Array.isArray(p) && p.length >= 2)
            .slice(0, 10)
            .map(p => outToSrc(P1000(p[0]), P1000(p[1])));
        const boxes = (Array.isArray(i.boxes) ? i.boxes : [])
          .filter(b => Array.isArray(b) && b.length >= 4)
          .slice(0, 4)
          .map(b => {
            const a = outToSrc(P1000(Math.min(b[0], b[2])), P1000(Math.min(b[1], b[3]))),
              c = outToSrc(P1000(Math.max(b[0], b[2])), P1000(Math.max(b[1], b[3])));
            return [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[0], c[0]), Math.max(a[1], c[1])];
          });
        const fg = pts(i.inside),
          bg = pts(i.outside);
        if (!fg.length && !boxes.length) throw new Error('give inside points or a box');
        const r = growRegion(S.cur, fg, bg, boxes);
        if (r.cover < 0.002) throw new Error('the selection came out empty; give points closer to the middle of it');
        if (state.P.masks.length >= MAXM) throw new Error('no room for another mask');
        const name = String(i.name || 'Selection');
        log('Select: ' + name.slice(0, 30));
        const img = S.cur,
          m = await placeGrown(r, name);
        const adj = adjIn(i.adjustments || {}, madj);
        stay(img, 'the selection was added to "' + (img ? img.name : '') + '"' + (Object.keys(adj).length ? ' without its adjustments' : ''));
        if (!m || !state.P.masks.includes(m)) throw new Error('the step was stopped: the edits were undone, reset or replaced meanwhile');
        if (Object.keys(adj).length) {
          cancelTweens(true);
          await landing(img, ok =>
            tweenMask(m, adj, 520, () => {
              ok();
              commit(who + ': ' + m.name);
            }),
          );
        }
        return { index: state.P.masks.indexOf(m), coverage_percent: Math.round(r.cover * 100), applied: adj, ...strays(i.adjustments, madj) };
      }),
    },
    {
      name: 'update_mask',
      description:
        'Changes an existing mask by index: adjustments (same names as add_mask), amount 0..100, invert, make_transparent (true erases the photo to transparency where the mask and the masks combined with it select it, amount sets how much; false brings it back; not for a mask that shapes a layer or is combined with another), or remove: true (which also removes the masks combined with it, listed after it).',
      inputSchema: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          adjustments: { type: 'object', additionalProperties: { type: 'number' } },
          amount: { type: 'number' },
          invert: { type: 'boolean' },
          make_transparent: { type: 'boolean' },
          remove: { type: 'boolean' },
        },
        required: ['index'],
      },
      execute: q(async i => {
        const ix = i.index,
          m = state.P.masks[ix];
        if (!m) throw new Error('no mask at that index');
        if (i.remove) {
          dropMask(ix);
          await done('Remove mask ' + m.name);
          return { removed: true };
        }
        const cut = i.make_transparent;
        if (cut === true && m.layer != null) throw new Error('this mask shapes a layer; make_transparent is for masks of the photo');
        if (cut === true && ix > 0 && m.op) throw new Error('this mask is combined with the one above it; set make_transparent on the first mask of its group');
        if (typeof i.invert === 'boolean') m.invert = i.invert;
        if (cut === true && !m.cut) {
          m.cut = true;
          cutEdge(m);
        } else if (cut === false && m.cut) {
          delete m.cut;
          uncutEdge(m);
        }
        if (i.amount != null) m.opacity = num(i.amount, 0, 100, m.opacity);
        S.sel = ix;
        const a = adjIn(i.adjustments || {}, madj);
        log('Mask ' + m.name + ': ' + (short(a) || 'updated'));
        await landing(S.cur, ok =>
          tweenMask(m, a, 480, () => {
            ok();
            syncAll();
            commit(who + ': mask ' + m.name + (cut === true ? ' made transparent' : cut === false ? ' no longer transparent' : ''));
          }),
        );
        return { applied: a, ...strays(i.adjustments, madj), ...(typeof cut === 'boolean' ? { make_transparent: cut } : {}) };
      }),
    },
    {
      name: 'copy_to_layer',
      description:
        'Copies what a mask selects in the photo (the mask at index with the masks combined with it) to a new image layer, exactly in place, so nothing looks different until the layer is moved, scaled or changed with update_layer: duplicate a thing, move it, or put it over a text layer. cut: true moves it instead: the photo becomes transparent where it was (as make_transparent does), which a layer with blend behind can fill. The layer goes right above the photo, at index 0 under the other layers, whose indexes each go up by one; use order in update_layer to raise it. It holds the photo without the develop settings, which apply to the photo and its layers together. Needs no file: make the mask first with add_mask or select_region. Returns the layer with its index.',
      inputSchema: {
        type: 'object',
        properties: { index: { type: 'integer' }, cut: { type: 'boolean' }, name: { type: 'string' } },
        required: ['index'],
      },
      execute: q(async i => {
        const ix = i.index,
          m = state.P.masks[ix];
        if (!m) throw new Error('no mask at that index');
        log((i.cut === true ? 'Cut to layer: ' : 'Copy to layer: ') + m.name);
        const r = await selectionToLayer(ix, { cut: i.cut === true, name: typeof i.name === 'string' && i.name.trim() ? i.name.trim() : '', who });
        if (!r.layer) throw new Error(r.why);
        return {
          applied: stateForClaude().layers.find(l => l.index === state.P.layers.indexOf(r.layer)),
          ...(i.cut === true ? { photo_transparent_there: true } : {}),
        };
      }),
    },
    {
      name: 'add_text_layer',
      description:
        'Adds a text layer on top of the layers: vector type that stays sharp at any size, with a blend mode and opacity like any layer, editable later with update_layer. text (\\n for new lines), font: ' +
        VL.FONTS.map(f => f[0] + ' (' + f[1] + ')').join(', ') +
        '. size: type size in percent of the photo height (default 8). color "#rrggbb" (default white), align left, center or right, letter_spacing in ems (-0.1..1), line_height (0.7..3, default 1.2), outline "#rrggbb" or none, outline_width in percent of the type size (0..30). center [x,y] in 0..1 photo coordinates (y down, before the crop; default the middle), rotation degrees, blend, opacity 0..100. Returns the layer with its index.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          font: { type: 'string', enum: VL.FONTS.map(f => f[0]) },
          size: { type: 'number' },
          color: { type: 'string' },
          align: { type: 'string', enum: ['left', 'center', 'right'] },
          letter_spacing: { type: 'number' },
          line_height: { type: 'number' },
          outline: { type: 'string' },
          outline_width: { type: 'number' },
          name: { type: 'string' },
          center: PAIR,
          rotation: { type: 'number' },
          blend: { type: 'string', enum: VL.BLENDS.map(b => b[0]) },
          opacity: { type: 'number' },
        },
        required: ['text'],
      },
      execute: q(async i => {
        if (typeof i.text !== 'string' || !i.text.trim()) throw new Error('text is required');
        const o = vecFromTool(i, 'text');
        if (i.size != null) o.scale = num(i.size, 0.5, 150, 8) / 100;
        else o.scale = 0.08;
        if (Array.isArray(i.center)) {
          o.x = i.center[0];
          o.y = i.center[1];
        }
        if (i.rotation != null) o.rot = i.rotation;
        if (i.blend != null) o.blend = i.blend;
        if (i.opacity != null) o.opacity = i.opacity;
        if (typeof i.name === 'string') o.name = i.name;
        const img = S.cur;
        await VL.fontsReady(Object.assign(VL.make({ kind: 'text' }), o));
        stay(img, 'the text layer was not added');
        const L = addVectorLayer(o, 'Claude: text layer');
        if (!L) throw new Error(state.P.layers.length >= VL.MAX ? 'this photo already has ' + VL.MAX + ' layers' : 'could not add the layer (needs WebGL2)');
        log('Text layer: ' + L.name);
        return shownLayer(L);
      }),
    },
    {
      name: 'add_shape_layer',
      description:
        'Adds a shape layer on top of the layers: a vector rectangle, ellipse or line that stays sharp at any size, with a blend mode and opacity like any layer (an overlay band, a vignette ellipse in multiply, a rule under a title), editable later with update_layer. shape rect, ellipse or line. rect and ellipse: center [x,y], width (fraction of the photo width), height (fraction of the photo height), corner_radius (rect, 0..50 percent of the short side). line: from [x,y] and to [x,y]. All coordinates in 0..1 photo coordinates, y down, before the crop. fill and stroke: "#rrggbb" or none (defaults: rect and ellipse white fill and no stroke; line white). stroke_width in fractions of the photo height (e.g. 0.005). rotation degrees, blend, opacity 0..100. Returns the layer with its index.',
      inputSchema: {
        type: 'object',
        properties: {
          shape: { type: 'string', enum: VL.SHAPES.map(x => x[0]) },
          width: { type: 'number' },
          height: { type: 'number' },
          from: PAIR,
          to: PAIR,
          fill: { type: 'string' },
          stroke: { type: 'string' },
          stroke_width: { type: 'number' },
          corner_radius: { type: 'number' },
          name: { type: 'string' },
          center: PAIR,
          rotation: { type: 'number' },
          blend: { type: 'string', enum: VL.BLENDS.map(b => b[0]) },
          opacity: { type: 'number' },
        },
        required: ['shape'],
      },
      execute: q(async i => {
        const o = vecFromTool(i, 'shape');
        if (o.shape === 'line') {
          const ln = lineFrom(Array.isArray(i.from) ? i.from : [0.3, 0.5], Array.isArray(i.to) ? i.to : [0.7, 0.5]);
          Object.assign(o, { x: ln.x, y: ln.y, w: ln.w, rot: ln.rot });
          if (o.stroke == null) o.stroke = o.fill || '#ffffff';
          if (o.strokeW == null) o.strokeW = 0.5;
          o.fill = '';
        } else {
          if (Array.isArray(i.center)) {
            o.x = i.center[0];
            o.y = i.center[1];
          }
          if (i.rotation != null) o.rot = i.rotation;
          if (o.stroke == null) o.stroke = '';
          if (o.fill == null) o.fill = o.stroke ? '' : '#ffffff';
        }
        if (o.strokeW == null) o.strokeW = 0.5;
        if (i.blend != null) o.blend = i.blend;
        if (i.opacity != null) o.opacity = i.opacity;
        if (typeof i.name === 'string') o.name = i.name;
        const L = addVectorLayer(o, 'Claude: shape layer');
        if (!L) throw new Error(state.P.layers.length >= VL.MAX ? 'this photo already has ' + VL.MAX + ' layers' : 'could not add the layer (needs WebGL2)');
        log('Shape layer: ' + L.name);
        return shownLayer(L);
      }),
    },
    {
      name: 'update_layer',
      description:
        'Changes a layer (a picture, text or shape over the photo; get_photo_state lists them, bottom first) by index. Text layers also take the drawing fields of add_text_layer (text, font, size, color, align, letter_spacing, line_height, outline, outline_width) and shape layers those of add_shape_layer (shape, width, height, from, to, fill, stroke, stroke_width, corner_radius). blend: ' +
        VL.BLENDS.map(b => b[0]).join(', ') +
        ' (behind puts it under the picture: it shows only where that is transparent). opacity 0..100, visible, center [x,y] in 0..1 photo coordinates (y down, before the crop), scale (1 covers the photo; "fit" fits it inside), rotation degrees -180..180, flip (left to right) and flip_vertical (upside down), exposure -3..3, contrast and saturation -100..100 (of the layer alone). mask: none, subject, sky, linear, radial, luminance, color (a new mask the layer shows through; refine it with update_mask on its index), mask_invert. preset: ' +
        VL.PRESETS.map(p => p.id + ' (' + p.name + ')').join(', ') +
        '. order: up, down, top, bottom. duplicate: true copies the layer with its mask, in the same place and right above it, and makes the other changes to the copy, whose index it returns. remove: true deletes it. Index -1 is the photo itself (photo_itself in get_photo_state): it takes only visible, opacity, exposure, contrast and saturation, applied to the photo alone before the layers are added, which unlock it, or remove: true, which takes these settings off again, locks it and leaves the photo.',
      inputSchema: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          blend: { type: 'string', enum: VL.BLENDS.map(b => b[0]) },
          opacity: { type: 'number' },
          visible: { type: 'boolean' },
          center: PAIR,
          scale: {},
          rotation: { type: 'number' },
          flip: { type: 'boolean' },
          flip_vertical: { type: 'boolean' },
          exposure: { type: 'number' },
          contrast: { type: 'number' },
          saturation: { type: 'number' },
          mask: { type: 'string', enum: ['none', 'subject', 'sky', 'linear', 'radial', 'luminance', 'color'] },
          mask_invert: { type: 'boolean' },
          preset: { type: 'string', enum: VL.PRESETS.map(p => p.id) },
          order: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] },
          duplicate: { type: 'boolean' },
          remove: { type: 'boolean' },
          name: { type: 'string' },
          text: { type: 'string' },
          font: { type: 'string', enum: VL.FONTS.map(f => f[0]) },
          size: { type: 'number' },
          color: { type: 'string' },
          align: { type: 'string', enum: ['left', 'center', 'right'] },
          letter_spacing: { type: 'number' },
          line_height: { type: 'number' },
          outline: { type: 'string' },
          outline_width: { type: 'number' },
          shape: { type: 'string', enum: VL.SHAPES.map(x => x[0]) },
          width: { type: 'number' },
          height: { type: 'number' },
          from: PAIR,
          to: PAIR,
          fill: { type: 'string' },
          stroke: { type: 'string' },
          stroke_width: { type: 'number' },
          corner_radius: { type: 'number' },
        },
        required: ['index'],
      },
      execute: q(async i => {
        if (i.index === -1) return photoItself(i);
        let L = state.P.layers[i.index];
        if (!L) throw new Error('no layer at that index (' + state.P.layers.length + ' layers)');
        if (i.remove) {
          removeLayer(L);
          await done('Remove layer ' + L.name);
          return { removed: true };
        }
        // every argument that can be refused is checked before anything is changed
        const scale = i.scale == null || i.scale === 'fit' ? 0 : numberArg(i.scale, 'scale');
        if (i.preset != null && !VL.PRESETS.some(p => p.id === i.preset)) throw new Error('unknown preset');
        if (i.blend != null && !VL.BLENDS.some(b => b[0] === i.blend)) throw new Error('unknown blend');
        const own = VL.isVec(L) ? vecFromTool(i, L.kind, L) : null,
          ends = L.kind === 'shape' && (Array.isArray(i.from) || Array.isArray(i.to));
        if (ends && (own?.shape || L.shape) !== 'line') throw new Error('from and to are for lines');
        if (i.duplicate) {
          const { layer, why } = duplicateLayer(L);
          if (!layer) throw new Error(why);
          L = layer;
        }
        S.layerSel = L.id;
        const notes = [];
        if (i.preset != null) {
          applyLayerPreset(L, i.preset);
          const want = (VL.PRESETS.find(p => p.id === i.preset) || { mask: 'none' }).mask,
            h = layerMaskHead(L);
          if (want && want !== 'none' && !(h >= 0 && state.P.masks[h].type === want))
            notes.push('the preset’s ' + want + ' mask could not be made (none found, or no room for another mask); its other settings are applied');
        }
        if (i.blend != null) L.blend = i.blend;
        if (i.opacity != null) L.opacity = num(i.opacity, 0, 100, L.opacity);
        if (typeof i.visible === 'boolean') L.on = i.visible;
        if (typeof i.flip === 'boolean') L.flipH = i.flip;
        if (typeof i.flip_vertical === 'boolean') L.flipV = i.flip_vertical;
        if (Array.isArray(i.center)) {
          L.x = num(i.center[0], -1, 2, L.x);
          L.y = num(i.center[1], -1, 2, L.y);
        }
        if (own) {
          if (ends) {
            const v = vecState(L),
              ln = lineFrom(Array.isArray(i.from) ? i.from : v.from || [0.3, 0.5], Array.isArray(i.to) ? i.to : v.to || [0.7, 0.5]);
            L.x = ln.x;
            L.y = ln.y;
            L.rot = Math.round(ln.rot * 10) / 10;
            own.w = ln.w / L.scale;
          }
          const follows = L.kind === 'text' && L.name === textName(L.text);
          Object.assign(L, VL.vecProps(Object.assign({}, L, own), L));
          if (L.kind === 'text' && i.size != null) L.scale = num(i.size, 0.5, 150, L.scale * 100) / 100;
          if (follows) L.name = textName(L.text); // a name it was given stays
        }
        if (typeof i.name === 'string') renameLayer(L, i.name);
        {
          const r = VL.scaleRange(L);
          if (i.scale === 'fit') L.scale = VL.fitScale(L, curPhoto().w / curPhoto().h, layerSee(L));
          else if (i.scale != null) L.scale = clamp(scale, r[0], r[1]);
        }
        if (i.rotation != null) L.rot = num(i.rotation, -180, 180, L.rot);
        for (const k of ['exposure', 'contrast', 'saturation']) if (i[k] != null) L[k] = k === 'exposure' ? num(i[k], -3, 3, L[k]) : num(i[k], -100, 100, L[k]);
        if (i.mask != null && !setLayerMask(L, i.mask))
          notes.push('the ' + i.mask + ' mask could not be made (none found, or no room for another mask); the layer keeps no mask');
        if (typeof i.mask_invert === 'boolean') {
          const h = layerMaskHead(L);
          if (h >= 0) state.P.masks[h].invert = i.mask_invert;
          else notes.push('mask_invert ignored: the layer has no mask');
        }
        const ix = state.P.layers.indexOf(L);
        if (i.order) moveLayer(L, { up: ix + 1, down: ix - 1, top: state.P.layers.length - 1, bottom: 0 }[i.order]);
        await done((i.duplicate ? 'Duplicate layer ' : 'Layer ') + L.name);
        const st = stateForClaude().layers.find(l => l.index === state.P.layers.indexOf(L));
        return Object.assign({ applied: st }, notes.length ? { note: notes.join('; ') } : {});
      }),
    },
    {
      name: 'set_geometry',
      description:
        'Reframes the photo: one call is one History step, and what it changes is done in this order. rotate: left or right a quarter turn, or 180, from how the photo is now; it takes off a crop. flip: horizontal (mirrored left to right) or vertical, as the photo is seen; the same flip again takes it back. straighten: degrees -45..45, absolute (positive turns the picture anticlockwise, negative clockwise). Then either aspect: one of ' +
        ASPECTS.map(a => a[0]).join(', ') +
        ' (the largest centred crop; orig and free take a crop off), or crop: [x, y, width, height], a free crop in fractions 0..1 of the whole frame (y down) as it is after the turn, flip and straightening, not of the current crop. A crop that reaches past the edges of a straightened picture is made smaller about its middle. Returns the framing now in force.',
      inputSchema: {
        type: 'object',
        properties: {
          rotate: { type: 'string', enum: ['left', 'right', '180'] },
          flip: { type: 'string', enum: ['horizontal', 'vertical'] },
          straighten: { type: 'number' },
          aspect: { type: 'string', enum: ASPECTS.map(a => a[0]) },
          crop: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 },
        },
      },
      alias: i => (typeof i.rotate === 'number' ? { ...i, rotate: String(i.rotate) } : i),
      execute: q(async i => {
        const names = [];
        if (i.crop && i.aspect && i.aspect !== 'free') throw new Error('give crop or aspect, not both');
        const crop = i.crop && cropRect(i.crop),
          img = curPhoto(),
          g = JSON.parse(JSON.stringify(state.P.geo)); // the recipe changes only once all of it is known to work
        let placed = manualCrop(); // straightening and a flip keep a crop someone placed; a turn or an aspect asks for a new one
        if (i.rotate) {
          for (let n = i.rotate === '180' ? 2 : 1; n > 0; n--) turnGeo(g, i.rotate === 'left' ? -1 : 1);
          placed = null;
          names.push(i.rotate === '180' ? 'Rotate 180°' : 'Rotate ' + i.rotate);
        }
        if (i.flip) {
          flipGeo(g, i.flip === 'vertical' ? 'v' : 'h');
          if (placed) placed = g.crop.slice();
          names.push('Flip ' + i.flip);
        }
        if (i.straighten != null) {
          g.angle = clamp(i.straighten, -45, 45);
          names.push('Straighten ' + g.angle.toFixed(1) + '°');
        }
        if (crop) {
          g.aspect = 'free';
          placed = crop;
          names.push('Crop');
        } else if (i.aspect) {
          g.aspect = i.aspect;
          placed = null;
          names.push('Aspect ' + i.aspect);
        }
        if (!names.length) throw new Error('give at least one of rotate, flip, straighten, aspect and crop');
        g.crop = fitCrop(img, g, placed || maxCrop(img, g));
        if (crop && (!cropInside(img, g, g.crop) || Math.min(g.crop[2], g.crop[3]) < Math.min(0.02, crop[2], crop[3])))
          throw new Error('that crop is outside the straightened picture, or only a sliver of it is inside; crop nearer the middle');
        state.P.geo = g;
        await done(names.join(', '));
        renderStrip();
        return {
          applied: { straighten: g.angle, aspect: g.aspect, ...geoForClaude() },
          ...(crop && g.crop[2] < crop[2] - 1e-3 ? { note: 'the crop was made smaller to stay inside the straightened picture' } : {}),
        };
      }),
    },
    {
      name: 'undo',
      description:
        'Takes back the last steps in the History of the photo, as the Undo button does: steps (default 1) is how many. The person editing makes steps too, and theirs are taken back like yours, so check the labels it returns (steps made with these tools start with "' +
        who +
        ':"). redo puts them back, until a new edit is made.',
      inputSchema: { type: 'object', properties: { steps: { type: 'integer' } } },
      execute: q(i => travel(i.steps, -1)),
    },
    {
      name: 'redo',
      description: 'Puts back steps that undo took back: steps (default 1) is how many. Only until a new edit is made. Returns their labels.',
      inputSchema: { type: 'object', properties: { steps: { type: 'integer' } } },
      execute: q(i => travel(i.steps, 1)),
    },
    {
      name: 'reset_edits',
      description:
        'Puts the photo back the way it came in, as one History step that undo takes back: every slider, look, mask, layer, heal spot, crop, frame and text goes, the edits of the person included. To take back only your last steps, use undo.',
      inputSchema: { type: 'object', properties: {} },
      execute: q(async () => {
        const img = curPhoto();
        await histReady(img);
        stay(img, 'nothing was reset');
        settleAnims();
        if (!edited(img)) return { reset: false, note: 'this photo has no edits' };
        setP(newP());
        S.textSel = -1;
        await done('Reset edits');
        renderStrip();
        return { reset: true };
      }),
    },
  ];
  // every call is held to the tool's own schema first; alias: other spellings that are taken too
  return tools.map(({ alias, ...t }) => ({
    ...t,
    execute: async (input, ctx) => t.execute(checkArgs(t.inputSchema, alias && input ? alias(input) : input), ctx),
  }));
}
// no animation: instant mode or reduced motion, or a hidden tab, which gets no frames
const still = () => state.reduceMotion || document.hidden;
/**
 * animate one mask's adjustment sliders; done as in tweenTo()
 * @param {number} ms
 * @param {() => void} done
 * @returns {Promise<void>}
 */
function tweenMask(m, adj, ms, done) {
  return new Promise(res => {
    const items = [];
    for (const k in adj) if (m.adj[k] !== adj[k]) items.push({ o: m.adj, k, a: m.adj[k], b: adj[k] });
    if (!items.length || !ms || still()) {
      for (const it of items) it.o[it.k] = it.b;
      syncAll();
      invalidate(1);
      done();
      res();
      return;
    }
    state.tweens.push({ items, t0: 0, ms, res, done });
    schedule();
  });
}
