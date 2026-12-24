// The photos: making an image record, its 320 px proxy, the built-in demo photographs and the sample photographs,
// opening files, closing a photo and selecting one (docs/es-modules-migration.md, step 4.5). Moved out of vignette.js
// without changes.
import { DEMO } from '../core/demo.js';
import { $, ctx2d } from '../core/util.js';
import { store, S, state } from '../core/state.js';
import { dropRegion } from './selection.js';
import { newP, computeStats, statsImg, sanitizeRecipe, cloneP } from '../core/model.js';
import { readExif } from '../core/analysis.js';
import { E, GL } from './gl.js';
import { appEl, isPhone, coarse, syncAll, invalidate, settleAnims, queueThumb, queueLooks, freeImpulse, freeStripes, freeDeblock, freeTone } from './render.js';
import { smallCanvas, libAdd, libQueue } from './library.js';
import { isRawName, sourceOfDecoded } from './raw.js';
import { decodeOriginal, setAlpha, freeAlpha, isSvgFile, whyNot } from './formats.js';
import { paintDemo2D } from './fallback2d.js';
import { hooks } from '../core/hooks.js';

export const SRC_MAX = GL ? Math.min(E.maxTex, coarse ? 3072 : 4096) : 1600;
// ---- photos ---------------------------------------------------------------------
let imgSeq = 1;
/**
 * A photo the editor has open (S.cur, S.imgs) or lists in the library (S.lib).
 * @typedef {object} Photo
 * @property {number} id @property {string} name @property {string} kind @property {number} w @property {number} h
 * @property {any} src @property {any} proxy @property {any} stats @property {import('../core/model.js').Recipe} P
 * @property {any[]} hist @property {number} hi @property {any[]} snaps @property {any} thumb @property {boolean} full
 * Set later:
 * @property {any} [lib] its library record (app/library.js) @property {string} [dbid] its library id (uid()) @property {string} [key] a built-in photo's DEMO key
 * @property {ImageBitmap | (HTMLCanvasElement & { close?: () => void }) | null} [bitmap] the decoded original (2D fallback; a canvas for a built-in photo) @property {number} [origW] @property {number} [origH] the original's size, when src is smaller
 * @property {any} [exif] @property {any[]} [claudeLooks] looks Claude made for this photo (ui/vibe.js) @property {any} [alphaTex] a transparent original's alpha, with its bytes to make it again after a lost context @property {boolean} [seeThrough] a transparent original without WebGL2
 * @property {any} [imp] @property {any} [dbk] @property {any} [stp] @property {any} [tmo] cached clean-up and tone passes (app/render.js)
 * @property {Promise<void> | null} [redev] after a lost context: its float source is being made again (app/restore.js)
 * @property {boolean} [fresh] just opened (app/photos.js) @property {boolean} [upgrading] the full-size source is loading @property {boolean} [ghosted] the idle suggestion ran (ui/assist.js)
 */
/** @returns {Photo} */
export function makeImage(o) {
  return Object.assign(
    {
      id: imgSeq++,
      name: 'Photo',
      kind: 'user',
      w: 1,
      h: 1,
      src: null,
      proxy: null,
      stats: null,
      P: newP(),
      hist: [],
      hi: -1,
      snaps: [],
      thumb: null,
      full: true,
    },
    o,
  );
}
export function setProxy(img) {
  const long = 320,
    s = long / Math.max(img.w, img.h),
    w = Math.max(8, Math.round(img.w * s)),
    h = Math.max(8, Math.round(img.h * s));
  let px;
  if (GL) px = E.readSource(img.src, w, h);
  else {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = ctx2d(c, { willReadFrequently: true });
    x.drawImage(img.bitmap, 0, 0, w, h);
    px = x.getImageData(0, 0, w, h).data;
  }
  img.proxy = { px, w, h };
  img.stats = computeStats(px, w, h);
  statsImg.set(img.stats, img);
}
// The starting grade each built-in photo opens with: deliberately half finished.
const DEMO_GRADE = {
  ridge: {
    exposure: 0.45,
    contrast: 16,
    highlights: -62,
    shadows: 44,
    whites: 8,
    blacks: -22,
    dehaze: 40,
    temp: 8,
    tint: 4,
    vibrance: 30,
    clarity: 14,
    texture: 6,
    vignette: -12,
    look: 'saturday',
    lookAmt: 45,
    masks: [{ type: 'linear', name: 'Sky', p0: [0.5, 0.05], p1: [0.5, 0.5], adj: { exposure: -0.35, dehaze: 18, contrast: 10 } }],
  },
  bust: {
    exposure: 1.25,
    contrast: 4,
    highlights: -88,
    shadows: 62,
    whites: -24,
    blacks: -6,
    temp: 6,
    vibrance: 14,
    nr: 20,
    nrColor: 30,
    look: 'pacific',
    lookAmt: 55,
    masks: [{ type: 'radial', name: 'Figure', c: [0.5, 0.5], r: [0.42, 0.5], feather: 80, adj: { exposure: 0.7, contrast: 8, clarity: 8 } }],
  },
  still: {
    exposure: 0.75,
    contrast: 14,
    temp: 16,
    tint: 3,
    shadows: 16,
    highlights: -14,
    vibrance: 20,
    texture: 14,
    vignette: -20,
    look: 'verde',
    lookAmt: 40,
  },
};
// A small placeholder of a built-in photo: quick to render, enough for the filmstrip and a first view.
export function demoPlaceholder(img, long) {
  if (img.src || !GL) return;
  const d = DEMO[img.key],
    s = (long || 384) / Math.max(d.w, d.h),
    w = Math.round(d.w * s),
    h = Math.round(d.h * s);
  E.freeTex(E.renderScene(img.key, d.fs, 8, 8, true).tex);
  E.gl.finish(); // compile outside the timing
  const t0 = performance.now();
  img.src = E.renderScene(img.key, d.fs, w, h, true);
  E.readSource(img.src, 1, 1); // forces the GPU to finish
  img.cost = (performance.now() - t0) / (w * h);
  setProxy(img);
}
// ---- the sample photographs (real JPEGs from Unsplash, in samples/) ---------------------------------------
export const SAMPLE_ORDER = ['portrait', 'skyline', 'waterfall', 'beach', 'camera'];
const SAMPLE_META = {
  portrait: { name: 'Portrait', about: 'a woman in a red patterned blouse, soft beige room' },
  skyline: {
    name: 'Manhattan',
    about:
      'a Manhattan street looking toward One World Trade Center: red-brick walk-ups, a glass tower, the Manhattan Bridge overpass, a yellow cab and two cyclists, under a pale cloudy sky',
  },
  waterfall: { name: 'Waterfall', about: 'a twin waterfall in rainforest, from the air' },
  beach: {
    name: 'Beach',
    about:
      'a Caribbean beach framed by two leaning palms: a tan umbrella over two wicker loungers and a small table, turquoise sea, pale blue sky, sea-grape leaves in the foreground',
  },
  camera: {
    name: 'Camera',
    about: 'flash-lit portrait of a person in a grey suit jacket hiding their face behind a cream compact film camera with a red lens ring, white wall',
  },
};
export const sampleName = key => SAMPLE_META[key].name;
// a sample whose photo was swapped gets a new storage name, so a recipe saved for the old photo is not laid on the new one
export const SAMPLE_REV = { skyline: '.nyc2', beach: '.v2' },
  sampleStore = key => 'img2.' + key + (SAMPLE_REV[key] || '');
// who took each sample (from Robert's Unsplash file names); the two older ones are credited to Unsplash until their names are known
const SAMPLE_BY = { skyline: 'Getty Images', beach: 'Luigi Comba', camera: 'Natalia Blauth' };
export const sampleCredit = key => (SAMPLE_BY[key] ? 'Photo by ' + SAMPLE_BY[key] + ' on Unsplash' : 'Photo from Unsplash');
export const SAMPLE_SWAP = {}; // swapSample(key, base64) puts another JPEG in place of a sample's file
export const sampleURL = key => (SAMPLE_SWAP[key] ? 'data:image/jpeg;base64,' + SAMPLE_SWAP[key] : 'samples/' + key + '.jpg');
// a sample as a file, for what takes one (an image layer)
export async function sampleFile(key) {
  const r = await fetch(sampleURL(key));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return new File([await r.blob()], sampleName(key) + '.jpg', { type: 'image/jpeg' });
}
async function decodeSample(key) {
  try {
    const r = await fetch(sampleURL(key));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await createImageBitmap(await r.blob());
  } catch (e) {
    return await new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = sampleURL(key);
    });
  } // an older browser: an Image element
}
export async function addSample(key) {
  const bmp = await decodeSample(key),
    bw = bmp.naturalWidth || bmp.width,
    bh = bmp.naturalHeight || bmp.height;
  let w = bw,
    h = bh,
    src = bmp;
  if (Math.max(w, h) > SRC_MAX || !(bmp instanceof ImageBitmap)) {
    const k = Math.min(1, SRC_MAX / Math.max(w, h));
    w = Math.round(w * k);
    h = Math.round(h * k);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    ctx2d(c).drawImage(bmp, 0, 0, w, h);
    src = c;
  }
  const img = makeImage({ key, name: SAMPLE_META[key].name, kind: 'sample', w, h, bitmap: src, origW: bw, origH: bh });
  if (GL) {
    img.src = E.sourceFrom(src, w, h);
    setProxy(img);
  } else {
    const c = smallCanvas(src, w, h, 320),
      x = ctx2d(c, { willReadFrequently: true });
    img.stats = computeStats(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
  }
  const saved = store.get(sampleStore(key), null);
  img.P = sanitizeRecipe(saved && saved.P ? saved.P : {});
  if (saved && Array.isArray(saved.snaps)) img.snaps = saved.snaps.slice(0, 20).map(s => ({ name: String(s.name).slice(0, 40), P: sanitizeRecipe(s.P) }));
  img.hist = [{ label: saved && saved.P ? 'Restored from last visit' : 'Opened', P: cloneP(img.P), t: Date.now() }];
  img.hi = 0;
  return img;
}
export async function addSamples() {
  const got = await Promise.all(
    SAMPLE_ORDER.map(k =>
      addSample(k).catch(e => {
        console.warn(e);
        return null;
      }),
    ),
  );
  for (const img of got) if (img) S.imgs.push(img);
  return got.filter(Boolean).length;
}
export function addDemo(key, lazy) {
  const d = DEMO[key];
  const img = makeImage({ key, name: d.name, kind: 'demo', w: d.w, h: d.h, full: false });
  if (GL) {
    if (!lazy) demoPlaceholder(img, 200);
  } else {
    img.bitmap = paintDemo2D(key, d.w / 2, d.h / 2);
    img.w = img.bitmap.width;
    img.h = img.bitmap.height;
    img.full = true;
    setProxy(img);
  }
  const saved = store.get('img2.' + key, null);
  img.P = sanitizeRecipe(saved && saved.P ? saved.P : DEMO_GRADE[key]);
  if (saved && Array.isArray(saved.snaps)) img.snaps = saved.snaps.slice(0, 20).map(s => ({ name: String(s.name).slice(0, 40), P: sanitizeRecipe(s.P) }));
  img.hist = [{ label: saved && saved.P ? 'Restored from last visit' : 'Opening grade', P: cloneP(img.P), t: Date.now() }];
  img.hi = 0;
  S.imgs.push(img);
  return img;
}
// Render the full-size version of a built-in photo, in strips, then swap it in.
export function upgradeDemo(img) {
  if (!GL || img.full || img.upgrading) return;
  img.upgrading = true;
  const d = DEMO[img.key];
  let w = d.w,
    h = d.h;
  const est = img.cost * w * h; // ms, from the placeholder render
  if (est > 7000) {
    const k = Math.max(Math.sqrt(7000 / est), 960 / Math.max(w, h));
    w = Math.round((w * k) / 2) * 2;
    h = Math.round((h * k) / 2) * 2;
  }
  const show = () => S.cur === img;
  E.renderScene(img.key, d.fs, w, h, false, f => {
    if (show() && est > 400) hooks.busy(true, 'Rendering the full-size frame', f);
  }).then(src => {
    E.freeTex(img.src.tex);
    img.src = src;
    img.trans = null;
    img.w = w;
    img.h = h;
    img.full = true;
    img.upgrading = false;
    setProxy(img);
    if (show()) {
      hooks.busy(false);
      invalidate(0);
      queueLooks();
      hooks.renderStrip();
    }
    queueThumb(img);
  });
}
// resolves the first photo opened (undefined if none could be: errors are toasted, not thrown)
// o.ask: a single SVG asks the size to open it at (the file picker, drop and paste); otherwise it opens at its default size
export async function openFiles(files, o) {
  /** @type {Photo | null} */
  let first = null,
    n = 0;
  files = [...files];
  o = o || {};
  const many = files.length > 1;
  for (let fi = 0; fi < files.length; fi++) {
    const f = files[fi];
    const isRaw = f && isRawName(f.name);
    if (!f || (!isRaw && !/^image\//.test(f.type || '') && !/\.(jpe?g|png|webp|gif|avif|bmp|heic|heif|hif|tiff?|svg)$/i.test(f.name || ''))) {
      hooks.toast('That file is not an image this browser can read');
      continue;
    }
    try {
      const svg = !isRaw && (await isSvgFile(f));
      let svgLong = 0;
      if (svg && !many && o.ask) {
        svgLong = await hooks.svgSizeDialog(f);
        if (!svgLong) continue;
      }
      hooks.busy(
        true,
        many ? 'Importing ' + (fi + 1) + ' of ' + files.length : (isRaw ? 'Developing ' : 'Opening ') + (f.name || 'photo'),
        many ? (fi + 0.5) / files.length : 0.3,
      );
      const dec = await decodeOriginal(f, SRC_MAX, first || svgLong ? Object.assign(first ? { eightBit: true } : {}, svgLong ? { svgLong } : null) : null);
      let bmp = dec.bmp;
      const fsrc = GL && !first ? sourceOfDecoded(dec, SRC_MAX) : null; // a RAW or 16-bit TIFF, developed in float on the GPU
      let w = fsrc ? fsrc.w : bmp.width,
        h = fsrc ? fsrc.h : bmp.height,
        src = bmp,
        scaled = (fsrc ? fsrc.scaled : false) || !!dec.binned;
      if (!fsrc && Math.max(w, h) > SRC_MAX) {
        const k = SRC_MAX / Math.max(w, h);
        w = Math.round(w * k);
        h = Math.round(h * k);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const x = ctx2d(c);
        x.imageSmoothingQuality = 'high';
        x.drawImage(bmp, 0, 0, w, h);
        src = c;
        scaled = true;
      }
      const name = (f.name || 'Pasted photo').replace(/\.[a-z0-9]+$/i, '');
      const img = makeImage({ name, kind: 'user', w, h, bitmap: src, origW: dec.size ? dec.size[0] : bmp.width, origH: dec.size ? dec.size[1] : bmp.height });
      if (dec.seeThrough) img.seeThrough = true;
      if (dec.exif) img.exif = dec.exif;
      else if (/jpe?g$/i.test(f.type || '') || /\.jpe?g$/i.test(f.name || '')) {
        try {
          img.exif = readExif(await f.slice(0, 393216).arrayBuffer());
        } catch (e) {}
      }

      if (GL && !first) {
        img.src = fsrc ? fsrc.src : E.sourceFrom(src, w, h);
        setAlpha(img, dec);
      }
      if (GL && !first) setProxy(img);
      else {
        const c = smallCanvas(src, w, h, 320),
          x = ctx2d(c, { willReadFrequently: true });
        img.stats = computeStats(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      }
      img.hist = [{ label: 'Opened', P: cloneP(img.P), t: Date.now() }];
      img.hi = 0;
      await libAdd(img, f, dec.alpha);
      if (!first) {
        first = img;
        img.fresh = true;
        S.imgs.push(img);
      } else {
        if (img.bitmap && img.bitmap.close) img.bitmap.close();
        img.bitmap = null;
      }
      n++;
      if (isRaw && dec.preview && !many)
        hooks.toast("Opened the camera's built-in preview of this RAW file: its sensor data could not be developed here", 4200);
      else if (isRaw && !many)
        hooks.toast(
          'Developed the ' +
            ((dec.exif && dec.exif.raw) || 'RAW') +
            ' file' +
            (dec.exif && dec.exif.model
              ? ' from the ' +
                [dec.exif.make, dec.exif.model]
                  .filter(Boolean)
                  .join(' ')
                  .replace(/^(\S+) \1/i, '$1')
              : '') +
            (scaled || (dec.size && dec.size[0] > w) ? ', working at ' + w + ' × ' + h : ''),
          3200,
        );
      else if (svg && !many)
        hooks.toast('Opened the SVG at ' + img.origW + ' × ' + img.origH + ' px' + ((img.origW ?? 0) > w ? ', working at ' + w + ' × ' + h : ''), 3200);
      else if (dec.profile && !many)
        hooks.toast('Converted from its colour profile (' + dec.profile.slice(0, 40) + ') to sRGB' + (scaled ? ', working at ' + w + ' × ' + h : ''), 3200);
      else if (scaled && !many) hooks.toast('Opened at ' + w + ' × ' + h + ' (working limit ' + SRC_MAX + ' px)', 3200);
    } catch (e) {
      console.warn(e);
      hooks.toast('Could not decode ' + (f.name || 'that image') + whyNot(e), 4200);
    }
  }
  hooks.busy(false);
  hooks.syncLibButton();
  if (!first) return;
  hooks.hideInvite(true);
  if (many && hooks.libVisible()) {
    hooks.renderLibrary();
    for (const i of S.lib) if (i.lib.stale) libQueue(i);
    hooks.toast(n + ' photos added to your library');
    hooks.libTrimOpen(S.cur);
    return first;
  }
  hooks.libTrimOpen(first);
  askFor(null); // newer than a photo still loading
  selectImage(first);
  hooks.renderStrip();
  store.set('lastPhoto', first.dbid);
  if (many) hooks.toast(n + ' photos added to your library. Press the grid to see them all.', 3600);
  else if (isPhone() && appEl.dataset.mode !== 'simple') hooks.setMobileTab('light');
  hooks.openedHint(many ? 3600 : 0);
  if (hooks.libVisible()) hooks.closeLibrary();
  return first; // the photo now open, or undefined when none could be
}
// The photo last asked for, by whatever opens one: a photo that has loaded is shown only if it still is. bar: the busy bar is
// about it; fromLib: asked for in the Library. Null only until the first request, so that what opens by itself at the start can tell.
/** @typedef {{ img: any, bar?: boolean, fromLib?: boolean }} Ask */
/** @type {Ask | null} */
export let asked = null;
/** @returns {Ask} */
export function askFor(img) {
  if (asked && asked.bar) hooks.busy(false);
  return (asked = { img });
}
export function closeImage(img, quiet) {
  const i = S.imgs.indexOf(img);
  if (i < 0 && asked && asked.img === img) askFor(null); // closed while it was loading
  if (img.dbid) {
    // one of your photos: it leaves the filmstrip (it stays in the library with its edits)
    S.closed.add(img);
    if (i >= 0) {
      if (S.cur === img) {
        const o = S.imgs[i - 1] || S.imgs[i + 1];
        if (o) {
          selectImage(o);
          hooks.libUnload(img);
        } else {
          if (!quiet) hooks.renderStrip();
          if (!hooks.libVisible()) $('#b-lib').click();
          return;
        }
      } // the last open photo: go to the library to pick the next
      else hooks.libUnload(img);
    }
    if (!quiet) hooks.renderStrip();
    return;
  }
  if (i < 0) return;
  S.imgs.splice(i, 1);
  freeDeblock(img);
  freeStripes(img);
  freeImpulse(img);
  freeTone(img);
  freeAlpha(img);
  if (GL && img.src) E.freeTex(img.src.tex);
  if (img.bitmap && img.bitmap.close) img.bitmap.close();
  if (S.cur === img) selectImage(S.imgs[Math.max(0, i - 1)]);
  if (!quiet) hooks.renderStrip();
}
export function selectImage(img) {
  if (!img) return;
  hooks.endIntro();
  if (S.cur !== img) dropRegion();
  if (S.cur && S.cur !== img) settleAnims(); // tweens, coasts and glides land (and commit) on the photo they began on
  demoPlaceholder(img);
  hooks.dropTool();
  hooks.attachPhotoLooks(img);
  S.closed.delete(img);
  S.cur = img;
  hooks.fillAutoMasks(img, [img.P, ...img.snaps.map(s => s.P)]);
  state.P = img.P;
  S.cmpSnap = null;
  state.snapKey = '';
  S.sel = state.P.masks.length ? 0 : -1;
  S.zoom = null;
  S.pan = [0, 0];
  state.uploaded = [];
  state.maskSeq = Math.max(state.maskSeq, ...state.P.masks.map(m => m.id + 1), 1);
  syncAll();
  hooks.renderStrip();
  hooks.renderHistory();
  hooks.renderSnaps();
  invalidate(0);
  queueLooks();
  if (img.kind === 'demo' && !img.full) upgradeDemo(img);
  if (img.fresh) {
    img.fresh = false;
    hooks.lightUp();
  }
  S.scrub = null;
  S.textSel = -1;
  S.layerSel = S.layerMask = null;
  store.set('lastPhoto', img.dbid || null);
  if (S.cull) hooks.syncCullBadge();
  hooks.ghostArm();
  if (S.pointMask) {
    S.pointMask = null;
  }
  if (S.sample) hooks.showAsk(true);
}
// the recipe of a photo, live for the open one (state.P) and stored for the others
export const curP = img => (img === S.cur ? state.P : img.P);
